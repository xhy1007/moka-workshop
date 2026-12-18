import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const autoDiagSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
const llmSrc = fs.readFileSync(path.join(ROOT, 'src/llmClient.js'), 'utf8');

// ---------- 静态检查 ----------
const constantsSrc = fs.readFileSync(path.join(ROOT, 'src/constants.js'), 'utf8');
assert.match(constantsSrc, /EXT_VERSION\s*=\s*'2\.4\.2'/);
const builtJs = fs.readFileSync(path.join(ROOT, 'dist/backstage-workshop-2.4.2.js'), 'utf8');
assert.ok(builtJs.split('\n')[1].includes('幕后工坊 2.4.2'), '构建产物头部版本必须为 2.4.2');
assert.ok(!builtJs.includes('tr_act_diagnose'), '策划页隐藏诊断按钮应已移除');
assert.ok(!builtJs.includes('syncWorkModeUi'), '隐藏诊断按钮的同步逻辑应已移除');
assert.ok(!llmSrc.includes('tr_act_diagnose'));

// ---------- 运行时：autoDiag 变量修复 / 双轨撤回 / 会话重试 ----------
const ctx = {
  chat: [{ is_user: false, mes: '<p>身体状态有点奇怪。</p>' }],
  chatId: 'chat-a',
  saveChat() {},
};
let rawVars = { messageVars: { stat_data: { 好感度: 10, 金币: 20 } } };
let lastPatchArg = null;
let snapshotSeq = 0;
let loadedKeys = [];
let loadShouldFail = true;
let savedHistory = null;
let saveCount = 0;
const storageMap = new Map();

const instrumented = autoDiagSrc.replace(
  '  return {\n    getSettings,',
  `  globalThis.__ADT__ = {
    getHistory: () => history,
    getSettings: () => settings,
    setSettings: (p) => Object.assign(settings, p),
    applyVariableFix,
    rollbackVariableFix,
    ensureSessionLoaded,
    getLoadedKey: () => loadedKey,
    getDiagSessionKey,
    parseDiagJson,
    isAutoApplicableDiagFix,
  };\n  return {\n    getSettings,`
);
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  structuredClone,
  window: {},
  document: { querySelector: () => null, querySelectorAll: () => [] },
  storageWarning() {},
  getTopWin() {
    return {
      document: { querySelector: () => null, querySelectorAll: () => [] },
      localStorage: {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k),
      },
    };
  },
  getSTContext: () => ctx,
  getSnapshotCardKey: () => 'card-a',
  MKW_VariableBridge: {
    peekVariables: () => rawVars,
    patchVariables: (patchArg) => { lastPatchArg = patchArg; return { ok: true, snapshotId: 'snap-' + (++snapshotSeq) }; },
    rollback: () => true,
    detectCardVariableProfile: () => ({ isVariableCard: true, kind: 'variable' }),
    resolveInitialStatData: () => null,
  },
  loadDiagChatSession: async (key) => {
    loadedKeys.push(key);
    if (loadShouldFail) throw new Error('simulated load failure');
    return { history: [{ id: 'loaded-1', text: '历史恢复' }], summary: '', archivedHistory: [] };
  },
  saveDiagChatSession: async (key, history, summary) => { saveCount += 1; savedHistory = { key, history, summary }; },
};
vm.runInNewContext(instrumented, sandbox, { filename: 'autoDiag.test.js' });
const ADT = sandbox.__ADT__;
assert.ok(ADT, 'autoDiag 测试探针挂载成功');

// P1-1：stat_data.* 裸键先归一化成 stat_data 对象，进入 MVU 时解包为单层
const history = ADT.getHistory();
ADT.setSettings({ writeBackToMsg: true });
history.push({
  id: 'm1',
  targetFloor: 0,
  diagResult: {
    variableFix: {
      needed: true,
      patch: { 'stat_data.好感度': 55, 'stat_data.金币': 200, 'stat_data.心情': '愉悦' },
    },
  },
});
let r = ADT.applyVariableFix('m1');
assert.equal(r.ok, true, '变量修复应成功');
assert.deepEqual(JSON.parse(JSON.stringify(lastPatchArg.stat_data)), { 好感度: 55, 金币: 200, 心情: '愉悦' }, 'stat_data 不能双层嵌套');
assert.equal(Object.prototype.hasOwnProperty.call(lastPatchArg.stat_data, 'stat_data'), false);
assert.ok(ctx.chat[0].mes.includes('<UpdateVariable>'), '写回消息应包含 UpdateVariable');
const written = JSON.parse(ctx.chat[0].mes.match(/<UpdateVariable>\n([\s\S]*?)\n<\/UpdateVariable>/)[1]);
assert.deepEqual(written, { 好感度: 55, 金币: 200, 心情: '愉悦' }, '写回正文也应为解包后的单层补丁');
const nextMes = ctx.chat[0].mes;
const origBeforeVar = '<p>身体状态有点奇怪。</p>';

// P1-2：先撤回正文，再撤回变量，不能把正文重新写回修复后的版本
ctx.chat[0].mes = origBeforeVar;
r = ADT.rollbackVariableFix('m1');
assert.equal(r.ok, true, '变量撤回应成功');
assert.equal(ctx.chat[0].mes, origBeforeVar, '双轨撤回后正文必须保持原样，不能被恢复成修复后的文本');

// 变量写回后若正文还有其他编辑，只撤销变量写回注入的那段，保留其他编辑
ADT.getHistory().length = 0;
ctx.chat[0].mes = '<p>原标题。</p>';
rawVars = { messageVars: { stat_data: { 好感度: 10 } } };
ADT.getHistory().push({
  id: 'm2', targetFloor: 0,
  diagResult: { variableFix: { needed: true, patch: { 好感度: 66 } } },
});
r = ADT.applyVariableFix('m2');
assert.equal(r.ok, true);
const appliedMes = ctx.chat[0].mes;
ctx.chat[0].mes = '【玩家补充】\n' + appliedMes;
r = ADT.rollbackVariableFix('m2');
assert.equal(r.ok, true);
assert.equal(ctx.chat[0].mes, '【玩家补充】\n<p>原标题。</p>', '撤回变量只应去掉 UpdateVariable 段，保留其他正文编辑');

// R01：会话读取失败后不得缓存空历史，下次应重试并恢复
loadShouldFail = true;
loadedKeys = [];
await ADT.ensureSessionLoaded(true);
assert.equal(ADT.getLoadedKey(), '', '读取失败不能记录 loadedKey');
assert.equal(ADT.getHistory().length, 0);
loadShouldFail = false;
await ADT.ensureSessionLoaded(false);
assert.equal(loadedKeys.length, 2, '下次打开/切回时应重新尝试读取');
assert.equal(ADT.getHistory().length, 1, '重试成功后应恢复历史');
assert.equal(ADT.getHistory()[0].id, 'loaded-1');

// 2.4.1 新增：诊断建议与补丁隔离 / 自动应用阈值 / 后台交接上下文持久化字段
{
  const parsedSug = ADT.parseDiagJson(JSON.stringify({
    summary: '有明确错误，也有待确认建议',
    messageFix: { needed: false, reason: '无异常', patches: [] },
    variableFix: { needed: true, reason: '明确漏字段', confidence: 'high', evidence: '原文明确写了数字', patch: { 好感度: 55 } },
    variableSuggestions: [{ key: '金币', suggested: '200', reason: '剧情推算', evidence: '剧情提到战利品分配', whyMust: '可能漏记', confidence: 'medium', needsConfirm: true }],
    messageSuggestions: [],
  }));
  assert.equal(parsedSug.variableFix.needed, true);
  assert.equal(parsedSug.variableFix.patch['好感度'], 55);
  assert.equal(parsedSug.variableSuggestions.length, 1);
  assert.equal(parsedSug.variableSuggestions[0].needsConfirm, true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsedSug.variableFix.patch, '金币'), false, '待确认建议不得混入可应用补丁');
  const parsedLow = ADT.parseDiagJson(JSON.stringify({
    summary: '低置信补丁',
    messageFix: { needed: false, reason: '无异常', patches: [] },
    variableFix: { needed: true, confidence: 'low', patch: { 金币: 200 } },
  }));
  assert.equal(parsedLow.variableFix.needed, false);
  assert.equal(Object.keys(parsedLow.variableFix.patch).length, 0);
  assert.equal(parsedLow.variableSuggestions.length, 1);
  assert.equal(ADT.isAutoApplicableDiagFix({ needed: true, confidence: 'high' }), true);
  assert.equal(ADT.isAutoApplicableDiagFix({ needed: true, needsConfirm: true }), false);
  assert.equal(ADT.isAutoApplicableDiagFix({ needed: true, hardError: false }), false);
}

// P07：工具轮结束后，短弱应答走闲聊；明确继续/有待办时才回工作
const llmLines = llmSrc.split('\n');
const routeStart = llmLines.findIndex((l) => l.includes('function normalizeCasualChatRouting'));
const routeEnd = llmLines.findIndex((l) => l.includes('v1.8.6 全员个人长期记忆三层自动压缩引擎'));
assert.ok(routeStart > 0 && routeEnd > routeStart, '分流引擎分段标记应存在');
const routingSrc = llmLines.slice(routeStart, routeEnd).join('\n') + "\nglobalThis.__ROUTE__ = { decideCasualOrWorkRoute };";
const routeSandbox = {
  console, Date, setTimeout, clearTimeout, structuredClone,
  getSTContext: () => ({ name2: '', characters: [] }),
  inspectCurrentCharacterCard: () => ({ available: false }),
  MKW_VariableBridge: { peekVariables: () => ({ messageVars: {}, helperVars: {}, chatVars: {} }) },
};
vm.runInNewContext(routingSrc, routeSandbox, { filename: 'llmRouting.test.js' });
const route = routeSandbox.__ROUTE__;
const cfg = {
  casualChatRouting: { enabled: true, api: 'ep:e1', supportsVision: true },
  endpoints: [{ id: 'e1', name: '闲聊端点', supportsVision: true }],
};
const recentToolTurn = { role: 'assistant', ts: Date.now(), routeKind: 'work' };
let dec = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: '好', lastAssistantMsg: recentToolTurn });
assert.equal(dec.mode, 'casual', '工具轮结束后的「好」应走闲聊');
dec = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: '可以', lastAssistantMsg: recentToolTurn });
assert.equal(dec.mode, 'casual', '工具轮结束后的「可以」应走闲聊');
dec = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: '继续', lastAssistantMsg: recentToolTurn });
assert.equal(dec.mode, 'work', '明确的「继续」仍应承接上轮工作');
const pendingTurn = { role: 'assistant', ts: Date.now(), routeKind: 'work', validOps: [{ op: 'update' }], staged: false };
dec = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: '好', lastAssistantMsg: pendingTurn });
assert.equal(dec.mode, 'work', '存在待确认补丁时「好」仍应视为确认继续');

// 2.4.1：角色卡人物/数值自然讨论应三部门一致判工作；纯情绪提及仍为闲聊
{
  const workTexts = [
    '那你算算与他们多久没见了，适当给林千尺和薇拉他们等级提升一下，符合升级逻辑就行。',
    '帮我算算林千尺和薇拉多久没见了，顺便把等级提升一下',
    '林千尺和薇拉现在多少级了？',
    '把林千尺和薇拉的等级提升一下，符合升级逻辑',
  ];
  for (const text of workTexts) {
    for (const mk of ['preset', 'card_mod', 'diag']) {
      const res = await route.decideCasualOrWorkRoute({ cfg, moduleKey: mk, userText: text });
      assert.equal(res.mode, 'work', `三部门应一致判工作：${mk} / ${text}`);
    }
  }
  for (const text of ['林千尺今天看起来心情不错，薇拉也挺可爱', '林千尺和薇拉', '薇拉喜欢什么']) {
    for (const mk of ['preset', 'card_mod', 'diag']) {
      const res = await route.decideCasualOrWorkRoute({ cfg, moduleKey: mk, userText: text });
      assert.equal(res.mode, 'casual', `情绪/喜好提及应保持闲聊：${mk} / ${text}`);
    }
  }
  for (const mk of ['preset', 'card_mod', 'diag']) {
    const res = await route.decideCasualOrWorkRoute({ cfg, moduleKey: mk, userText: '设定讨论' });
    assert.equal(res.mode, 'work', '三部门共享工作词表应一致');
  }
  const withCtx = await route.decideCasualOrWorkRoute({
    cfg, moduleKey: 'diag', userText: '那你算算他们多久没见',
    recentMessages: [{ role: 'assistant', content: '林千尺和薇拉刚完成等级提升，等级差已核对。' }],
  });
  assert.equal(withCtx.mode, 'work', '最近对话中的人物/数值上下文应能解析「他们」');
  const noCtx = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'diag', userText: '那你算算他们多久没见' });
  assert.equal(noCtx.mode, 'casual', '没有任何上下文时不应强行判工作');
}

// 2.4.1 集成静态检查：策划工具明细持久化、选角校验拦截、后台上下文一次性消费
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const indexSrc = read('index.js');
  assert.match(indexSrc, /import\s+['"]\.\/dist\/moka-workshop\.js['"]\s*;/, '原生第三方扩展入口必须导入 dist/moka-workshop.js');
  assert.equal(JSON.parse(read('manifest.json')).js, 'index.js', 'manifest.js 必须指向 index.js');
  const reqSrc = read('src/modules/workbench/workbenchChatRequest.js');
  const uiSrc = read('src/modules/workbench/workbenchChatUi.js');
  const codecSrc = read('src/core/chatSessionCodec.js');
  const taopiSrc = read('src/modules/workbench/workbenchTaopiPanels.js');
  const finalizeSrc = read('src/modules/workbench/workbenchChatFinalize.js');
  const promptSrc = read('src/modules/workbench/workbenchChatPrompt.js');
  assert.ok(reqSrc.includes('toolTrace') && reqSrc.includes('apiRequestCount') && reqSrc.includes('toolFallbackNote'), '策划工具请求应产出可查看的工具记录字段');
  assert.ok(uiSrc.includes('buildWbToolTraceHtml'), '策划消息应渲染工具调用明细');
  assert.ok(codecSrc.includes('toolTrace') && codecSrc.includes('toolFallbackNote'), '工具记录应随会话持久化');
  assert.ok(finalizeSrc.includes('promptContext') && finalizeSrc.includes('consumePromptContext'), '策划工作完成后应消费后台交接上下文');
  assert.ok(!promptSrc.includes('MKW_StudioUi'), '不得恢复玩家可见的小黑板 UI');
  assert.ok(taopiSrc.includes('_hardError') && taopiSrc.includes('_errors'), '选角预览应校验并拦截校验错误');
  assert.ok(taopiSrc.includes('校验未通过') && taopiSrc.includes('disabled'), '选角校验错误应阻断应用');
}

console.log('PASS 2.4.2 regression: 2.4.0 fixes + 2.4.1 features + native extension entry');
