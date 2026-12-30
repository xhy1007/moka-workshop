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
assert.match(constantsSrc, /EXT_VERSION\s*=\s*'2\.7\.10'/);
const builtJs = fs.readFileSync(path.join(ROOT, 'dist/backstage-workshop-2.7.10.js'), 'utf8');
assert.ok(builtJs.split('\n')[1].includes('幕后工坊 2.7.10'), '构建产物头部版本必须为 2.7.10');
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
const floorMsgVars = new Map();
let lastPatchArg = null;
let lastPatchOpts = null;
let initialStatValue = null;
let snapshotSeq = 0;
let loadedKeys = [];
let loadShouldFail = true;
let savedHistory = null;
let saveCount = 0;
const storageMap = new Map();
const diagSendCalls = [];
let diagSendImpl = null;
const diagPillCalls = [];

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
    assessRuleAuditCoverage,
    canAutoApplyVariableFix,
    getDiagMaxTries,
    isNonSettlementAuditEntry,
    isDiagTruncatedFinishReason,
    runDiagnosisOnce,
    ensureStatusBarForFloor,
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
      TavernHelper: { setChatMessages: async () => [] },
    };
  },
  getSTContext: () => ctx,
  getSnapshotCardKey: () => 'card-a',
  MKW_VariableBridge: {
    peekVariables: () => rawVars,
    readVariables: (floor) => {
      const fm = floorMsgVars.get(floor);
      return { messageVars: fm || rawVars.messageVars || {}, helperVars: rawVars.helperVars || {}, chatVars: rawVars.chatVars || {} };
    },
    readMessageVarsAtFloor: (floor) => floorMsgVars.get(floor) || {},
    patchVariables: (patchArg, opts) => { lastPatchArg = patchArg; lastPatchOpts = opts; return { ok: true, snapshotId: 'snap-' + (++snapshotSeq) }; },
    rollback: () => true,
    detectCardVariableProfile: () => ({ isVariableCard: true, kind: 'mvu' }),
    resolveInitialStatData: () => initialStatValue,
    ensureFloorStatData: () => false,
  },
  loadDiagChatSession: async (key) => {
    loadedKeys.push(key);
    if (loadShouldFail) throw new Error('simulated load failure');
    return { history: [{ id: 'loaded-1', text: '历史恢复' }], summary: '', archivedHistory: [] };
  },
  saveDiagChatSession: async (key, history, summary) => { saveCount += 1; savedHistory = { key, history, summary }; },
  sendModuleChatCompletion: async (...args) => {
    diagSendCalls.push(args);
    if (typeof diagSendImpl !== 'function') throw new Error('sendModuleChatCompletion mock not set');
    return await diagSendImpl(...args);
  },
  MKW_AutoDiagPill: {
    show(state, text) { diagPillCalls.push({ state: String(state || ''), text: String(text || '') }); },
  },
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
const routeStart = llmLines.findIndex((l) => l.includes('const MKW_ESCALATE_WORK_TOKEN'));
const routeEnd = llmLines.findIndex((l) => l.includes('v1.8.6 全员个人长期记忆三层自动压缩引擎'));
assert.ok(routeStart > 0 && routeEnd > routeStart, '分流引擎分段标记应存在');
const routingSrc = llmLines.slice(routeStart, routeEnd).join('\n') + "\nglobalThis.__ROUTE__ = { decideCasualOrWorkRoute, buildCasualSystemPrompt, buildCasualGrayEscalationGuard, extractEscalateWorkDirective, extractRouteCasualDirective, buildWorkRouteSelfCheckGuard };";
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

// 2.7.1：总开关已开但未配端点/端点失效时，纯日常话仍应走闲聊，不得懒判工作
{
  const emptyEndpointCfg = { casualChatRouting: { enabled: true, api: '', supportsVision: true, routerMode: 'local' }, endpoints: [] };
  for (const mk of ['preset', 'card_mod', 'diag']) {
    for (const text of ['在干嘛', '干嘛呢', '在吗', '吃了吗']) {
      const res = await route.decideCasualOrWorkRoute({ cfg: emptyEndpointCfg, moduleKey: mk, userText: text });
      assert.equal(res.mode, 'casual', '总开关开但未配端点仍应判闲聊：' + mk + ' / ' + text);
      assert.equal(res.casualActive, true, '只要总开关开启 casualActive 应为 true：' + mk + ' / ' + text);
    }
    const workRes = await route.decideCasualOrWorkRoute({ cfg: emptyEndpointCfg, moduleKey: mk, userText: '帮我把预设改一下' });
    assert.equal(workRes.mode, 'work', '未配端点时工作指令仍应判工作：' + mk);
  }
  const invalidEndpointCfg = { casualChatRouting: { enabled: true, api: 'ep:missing', supportsVision: true, routerMode: 'local' }, endpoints: [] };
  const invalidRes = await route.decideCasualOrWorkRoute({ cfg: invalidEndpointCfg, moduleKey: 'diag', userText: '在干嘛' });
  assert.equal(invalidRes.mode, 'casual', '端点失效时应兜底本地分流判闲聊');
  const hybridNoEndpointCfg = { casualChatRouting: { enabled: true, api: '', supportsVision: true, routerMode: 'hybrid' }, endpoints: [] };
  const hybridRes = await route.decideCasualOrWorkRoute({ cfg: hybridNoEndpointCfg, moduleKey: 'card_mod', userText: '在干嘛' });
  assert.equal(hybridRes.mode, 'casual', 'hybrid 无可用端点时应直接走闲聊而非判工作');
  assert.equal(hybridRes.via, 'hybrid_gray');
  assert.equal(hybridRes.gray, true);
  const offCfg = { casualChatRouting: { enabled: false, api: '' }, endpoints: [] };
  const offRes = await route.decideCasualOrWorkRoute({ cfg: offCfg, moduleKey: 'preset', userText: '在干嘛' });
  assert.equal(offRes.mode, 'work', '总开关关闭仍按原行为走工作');
  assert.equal(offRes.casualActive, false);
  const handoffRes = await route.decideCasualOrWorkRoute({ cfg: emptyEndpointCfg, moduleKey: 'diag', userText: '在干嘛', hasPendingHandoff: true });
  assert.equal(handoffRes.mode, 'work', '携带跨部门交接单仍应优先走工作');
  const llmSrcNow = fs.readFileSync(path.join(ROOT, 'src/llmClient.js'), 'utf8');
  assert.ok(llmSrcNow.includes('if (!cr.enabled)'), '分流总开关判断不得再用专用端点 active 代替 enabled');
  assert.ok(llmSrcNow.includes("via: 'hybrid_gray'"), '灰区应走单次闲聊判定模式');
}

// 2.7.1：灰区单次调用——不再预发二分类请求，只有模型输出工作标记才静默转工作模型
{
  const hybridCfg = {
    casualChatRouting: { enabled: true, api: 'ep:e1', supportsVision: true, routerMode: 'hybrid' },
    endpoints: [{ id: 'e1', name: '闲聊端点', supportsVision: true }],
  };
  let classifierCalls = 0;
  routeSandbox.sendChatCompletion = async () => {
    classifierCalls += 1;
    throw new Error('灰区不应再预发二分类请求');
  };
  const gray = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '在干嘛' });
  assert.equal(gray.mode, 'casual', '灰区先按闲聊通道执行');
  assert.equal(gray.via, 'hybrid_gray');
  assert.equal(gray.gray, true, '灰区标记必须存在，供调用方检查工作回执');
  assert.equal(classifierCalls, 0, '灰区分流不得预发独立二分类请求');
  // 灰区闲聊提示词必须带工作标记约定；非灰区保持原样
  const grayPrompt = route.buildCasualSystemPrompt({ dept: 'preset', grayEscalation: true });
  assert.ok(grayPrompt.includes('[MKW_ESCALATE_WORK]'), '灰区闲聊提示词应包含工作标记约定');
  assert.ok(!grayPrompt.includes('不要输出任何分流标记'), '灰区不得再禁止输出工作标记');
  const normalPrompt = route.buildCasualSystemPrompt({ dept: 'preset' });
  assert.ok(normalPrompt.includes('不要输出任何分流标记') && !normalPrompt.includes('[MKW_ESCALATE_WORK]'), '非灰区闲聊提示词保持原样');
  const escHit = route.extractEscalateWorkDirective('【灰区】[MKW_ESCALATE_WORK]');
  assert.equal(escHit.escalated, true, '工作标记应能被识别');
  assert.equal(escHit.cleanText, '【灰区】');
  const escMiss = route.extractEscalateWorkDirective('哈哈哈哈');
  assert.equal(escMiss.escalated, false);
  assert.equal(escMiss.cleanText, '哈哈哈哈');
  // 本地明确工作/闲聊都不进入灰区
  const localWork = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '帮我把预设改一下' });
  assert.equal(localWork.mode, 'work');
  assert.ok(!localWork.gray, '本地明确工作不应进入灰区');
  const localCasual = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '今天好累' });
  assert.equal(localCasual.mode, 'casual');
  assert.ok(!localCasual.gray, '本地明确闲聊不应进入灰区');
  // 取消信号立即中止
  const aborted = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '在干嘛', signal: { aborted: true } });
  assert.equal(aborted.mode, 'aborted');
  assert.equal(aborted.aborted, true);
  // 静态接线检查：三部门都支持工作标记静默转工作
  const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const llmSrc263 = readSrc('src/llmClient.js');
  assert.ok(!llmSrc263.includes("source: '[分流] 静默二判'"), '不得再存在独立二分类请求');
  assert.ok(llmSrc263.includes('buildCasualGrayEscalationGuard') && llmSrc263.includes("via: 'hybrid_gray'"), '应存在灰区单次判定与提示词约定');
  const presetSrc = readSrc('src/modules/preset_studio/presetAi.js');
  assert.ok(presetSrc.includes('runPresetAiTurnOnce') && presetSrc.includes('__escalateToWork') && presetSrc.includes('forceWorkRoute: true'), '统筹应支持工作标记静默重试');
  assert.ok(presetSrc.includes('grayEscalation: Boolean(routeDec?.gray)'), '统筹灰区提示词应带约定');
  assert.ok(!presetSrc.includes('本轮命中闲聊分流，已自动关闭统筹工具'), '统筹闲聊回合不得显示多余工具降级提示');
  const wbHistSrc = readSrc('src/modules/workbench/workbenchChatHistory.js');
  const wbReqSrc = readSrc('src/modules/workbench/workbenchChatRequest.js');
  const uiRootSrc = readSrc('src/ui.js');
  assert.ok(wbHistSrc.includes('forceWork') && wbHistSrc.includes('grayEscalation: Boolean(wbRouteDec?.gray)'), '策划应支持强制工作与灰区提示词约定');
  assert.ok(wbReqSrc.includes('extractEscalateWorkDirective') && wbReqSrc.includes('escalatedToWork = true'), '策划应识别工作标记');
  assert.ok(!wbReqSrc.includes('本轮命中闲聊分流，已自动关闭策划工具'), '策划闲聊回合不得显示多余工具降级提示');
  assert.ok(uiRootSrc.includes('chatReq.escalatedToWork && !forceWork') && uiRootSrc.includes('forceWork = true'), '策划应具备工作标记静默重试循环');
  const diagSrc = readSrc('src/modules/diag_assistant/autoDiag.js');
  assert.ok(diagSrc.includes('runDiagnosisOnce') && diagSrc.includes('escalateToWork: true') && diagSrc.includes('forceWorkRoute: true'), '质检应支持工作标记静默重试');
  assert.ok(diagSrc.includes('buildCasualGrayEscalationGuard'), '质检灰区提示词应带约定');
}

// 2.4.1 集成静态检查：策划工具明细持久化、选角校验拦截、后台上下文一次性消费
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const indexSrc = read('index.js');
  assert.match(indexSrc, /import\s+['"]\.\/dist\/moka-workshop\.js(?:\?v=[^'"]+)?['"]\s*;/, '原生第三方扩展入口必须导入 dist/moka-workshop.js');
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

// 2.4.4 图库性能静态检查：相册按需读取、入库不扫全库、收集后不全量回读
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const albumSvc = read('src/albumService.js');
  const albumUi = read('src/albumUi.js');
  const prewarm = read('src/modules/workbench/workbenchPrewarm.js');
  assert.ok(albumSvc.includes("store.index('by_albumId')") && albumSvc.includes('IDBKeyRangeRef.only(albumId)'), '单相册读取应使用 by_albumId 索引');
  assert.ok(albumSvc.includes('await albumListPhotosByAlbum(albumId)'), '入库去重应只查目标相册');
  assert.ok(albumSvc.includes('await albumListPhotosByAlbum(targetAlb.id)'), '聊天图收集去重应只查目标相册');
  assert.ok(albumUi.includes('albumListPhotosByAlbum(activeId)'), '打开相册应只读取当前相册');
  assert.ok(albumUi.includes('albState.albumPhotos = collectedAlbumPhotos'), '收集完成后应只回填目标相册');
  assert.ok(!albumUi.includes('albState.allPhotos = await albumListAllPhotos();'), '收集完成后不得全量读取所有照片');
  assert.ok(!albumUi.includes('primeAlbumPhotosForShelf'), '不得在打开书架时后台全量扫描照片');
  assert.ok(!prewarm.includes('albumListAllPhotos'), '图库预热不得全量读取全部照片');
  assert.ok(albumSvc.includes('_albumMemCache.albums = [];\n  _albumMemCache.photos = [];'), '写入后应释放整库缓存');
  // 2.4.4：data URL 清理与容量/缩略图修复
  const thumbCache = read('src/modules/album/albumThumbCache.js');
  assert.ok(albumSvc.includes('albumEnsureLegacyPhotoMetaCleanup'), '应提供旧元数据清理入口');
  assert.ok(albumSvc.includes('openKeyCursor'), '清理应只按 key 遍历，不一次读出整表');
  assert.ok(albumSvc.includes('albumSanitizePersistedImageUrl'), '应清理 data:/blob: 历史 URL');
  assert.ok(albumSvc.includes('sourceHash') && albumSvc.includes('sourceHash,'), '聊天收集应保存小体积源哈希');
  assert.ok(!albumSvc.includes("url: String(c.src || '')"), '聊天图不得再保存原始 data URL');
  assert.ok(!albumSvc.includes("url: String(opts.sourceUrl || '')"), '本地入库不得保存原始 URL');
  assert.ok(albumSvc.includes('albumRec.totalBytes = Math.max(0'), '写入时应维护相册容量');
  assert.ok(albumSvc.includes('alb.totalBytes = Math.max(0'), '移动/删除时应维护相册容量');
  assert.ok(albumSvc.includes('albumEnsurePhotoThumb'), '应提供缺失缩略图的按需重建');
  assert.ok(albumUi.includes('albumEnsureLegacyPhotoMetaCleanup'), '打开图库应先完成一次旧元数据整理');
  assert.ok(!albumUi.includes('data-fallback-src="${albEsc(p.url)}"'), '网格不得把 data URL 原图塞进 fallback 属性');
  assert.ok(thumbCache.includes('albumEnsurePhotoThumb'), '缩略图缺失时应按需重建');
  assert.ok(thumbCache.includes('data:|blob:'), '缩略图回退必须排除 data:/blob: 原图');
}


// 2.4.4 功能自检：旧照片 data URL 清理、容量重算、完成标记与幂等（fake IndexedDB）
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const albumSvcForTest = read('src/albumService.js');
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(20000);
  const photos = new Map([
    ['p1', { id: 'p1', albumId: 'a1', url: dataUrl, sourceUrl: dataUrl, sizeBytes: 100, thumbBlob: { legacy: true } }],
    ['p2', { id: 'p2', albumId: 'a1', url: 'https://example.invalid/y.png', sourceUrl: 'https://example.invalid/y.png', sizeBytes: 200 }],
    ['p3', { id: 'p3', albumId: 'a2', url: 'blob:legacy', sourceUrl: 'blob:legacy', sizeBytes: 300 }],
    ['p4', { id: 'p4', albumId: 'a2', url: '/user/images/x.png', sourceUrl: '/user/images/x.png', sizeBytes: 400 }],
  ]);
  const albums = new Map([
    ['a1', { id: 'a1', name: 'a1' }],
    ['a2', { id: 'a2', name: 'a2' }],
    ['a3', { id: 'a3', name: 'a3', totalBytes: 9 }],
  ]);
  const photoBlobs = new Map([...photos.keys()].map((id) => [id, { id, blob: { size: 1 } }]));
  const stores = new Map([['photos', photos], ['albums', albums], ['photo_blobs', photoBlobs], ['photo_thumbs', new Map()]]);
  const fakeDb = () => ({
    objectStoreNames: { contains: (n) => stores.has(n) },
    transaction(names, mode) {
      let pending = 0;
      let closed = false;
      const tx = { oncomplete: null, onerror: null, onabort: null };
      tx._end = () => {
        pending -= 1;
        setTimeout(() => {
          if (pending === 0 && !closed) { closed = true; tx.oncomplete?.(); }
        }, 0);
      };
      tx.objectStore = (name) => {
        const map = stores.get(name);
        return {
          get(key) {
            pending += 1;
            const req = { result: undefined, onsuccess: null, onerror: null };
            queueMicrotask(() => { req.result = map.get(key); req.onsuccess?.({ target: req }); tx._end(); });
            return req;
          },
          put(value, key) {
            pending += 1;
            const k = key ?? value?.id;
            map.set(k, value);
            const req = { result: value, onsuccess: null, onerror: null };
            queueMicrotask(() => { req.onsuccess?.({ target: req }); tx._end(); });
            return req;
          },
          openKeyCursor() {
            const keys = Array.from(map.keys());
            let i = 0;
            pending += 1;
            const req = { result: null, onsuccess: null, onerror: null };
            const step = () => {
              if (i >= keys.length) { req.result = null; req.onsuccess?.({ target: req }); tx._end(); return; }
              const key = keys[i++];
              req.result = { primaryKey: key, key, continue: () => queueMicrotask(step) };
              req.onsuccess?.({ target: req });
            };
            queueMicrotask(step);
            return req;
          },
          openCursor() {
            const keys = Array.from(map.keys());
            let i = 0;
            pending += 1;
            const req = { result: null, onsuccess: null, onerror: null };
            const step = () => {
              if (i >= keys.length) { req.result = null; req.onsuccess?.({ target: req }); tx._end(); return; }
              const key = keys[i++];
              req.result = {
                primaryKey: key, key, value: map.get(key),
                update: (v) => { map.set(key, v); return { result: v, onsuccess: null, onerror: null }; },
                continue: () => queueMicrotask(step),
              };
              req.onsuccess?.({ target: req });
            };
            queueMicrotask(step);
            return req;
          },
        };
      };
      return tx;
    },
  });
  const ls = new Map();
  const sandbox = {
    console, setTimeout, clearTimeout, disposed: false, window: {},
    storageWarning() {},
    getTopWin() {
      return { localStorage: { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)) } };
    },
  };
  vm.runInNewContext(albumSvcForTest + '\nglobalThis.__AS__ = { albumEnsureLegacyPhotoMetaCleanup, albumSanitizePersistedImageUrl };', sandbox, { filename: 'albumService-2.4.4.test.js' });
  sandbox.openAlbumDB = async () => fakeDb();
  const AS = sandbox.__AS__;
  assert.equal(AS.albumSanitizePersistedImageUrl(dataUrl), '', 'data URL 不得进入持久化元数据');
  assert.equal(AS.albumSanitizePersistedImageUrl('blob:abc'), '', 'blob URL 不得进入持久化元数据');
  assert.equal(AS.albumSanitizePersistedImageUrl('https://example.invalid/a.png'), 'https://example.invalid/a.png', '外链应保留');
  assert.equal(await AS.albumEnsureLegacyPhotoMetaCleanup(), true, '旧元数据清理应成功');
  assert.equal(photos.get('p1').url, '', 'data URL url 应被清空');
  assert.equal(photos.get('p1').sourceUrl, '', 'data URL sourceUrl 应被清空');
  assert.equal(photos.get('p2').url, 'https://example.invalid/y.png', '外链 url 应保留');
  assert.equal(photos.get('p3').url, '', 'blob url 应被清空');
  assert.equal(photos.get('p4').url, '/user/images/x.png', '相对路径应保留');
  assert.equal(albums.get('a1').totalBytes, 300, 'a1 容量应由照片重算');
  assert.equal(albums.get('a2').totalBytes, 700, 'a2 容量应由照片重算');
  assert.equal(albums.get('a3').totalBytes, 0, '空相册容量应为 0');
  assert.equal(ls.get('st_moka_album_meta_cleanup_v2'), '2', '完成后应写干净化标记');
  assert.equal(await AS.albumEnsureLegacyPhotoMetaCleanup(), true, '已完成时再次调用应直接返回');
  assert.equal(photoBlobs.size, 4, '原图 blob 不得被清理删除');
  assert.equal(photoBlobs.get('p1').blob.size, 1, '原图 blob 内容应保留');
}

// v2.4.5：策划 sourceFromFile 解析 / QA 规则驱动变量 / 状态栏 / 预算
{
  const resolverSrc = fs.readFileSync(path.join(ROOT, 'src/core/fileSourceResolver.js'), 'utf8');
  const entries = [];
  for (let i = 1; i <= 13; i++) {
    entries.push({ id: i, comment: i === 2 ? '蒂法·洛克哈特' : ('补丁条目' + i), content: '第' + i + '条正文' + '甲'.repeat(7000) });
  }
  const patchFile = { id: 'fl_patch', name: '裂隙穿越者补丁.json', content: JSON.stringify({ patch_meta: { total_entries: 13 }, entries }) };
  const objFile = { id: 'fl_obj', name: 'objects.json', content: JSON.stringify({ entries: Object.fromEntries(entries.map((e, i) => [String(i), e])) }) };
  const txtFile = { id: 'fl_txt', name: 'long.txt', content: 'line1\r\nline2\nline3\nline4' };
  const csvFile = { id: 'fl_csv', name: 'table.csv', content: 'a,b\n1,2' };
  const resolverSandbox = {
    console, structuredClone,
    getPlannerRefCardKey: () => 'card-a',
    MKW_FileLibrary: { getPlannerBasket: () => [patchFile, objFile, txtFile, csvFile], getCardKey: () => 'card-a' },
  };
  vm.runInNewContext(resolverSrc + '\nglobalThis.__FSR = MKW_FileSourceResolver;', resolverSandbox, { filename: 'fileSourceResolver.test.js' });
  const FSR = resolverSandbox.__FSR;
  let rr = FSR.resolveOperation({ action: 'create', comment: 'x', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryId: 2 }, patches: [{ find: '甲', replace: '乙', replaceAll: true }] });
  assert.equal(rr.ok, true, 'json_entry 应解析成功');
  assert.ok(rr.content.length > 6000 && rr.content.includes('乙'), 'sourceFromFile 应完整保留正文并应用严格 patch');
  assert.equal(rr.meta.fileName, '裂隙穿越者补丁.json');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryName: '蒂法·洛克哈特' } }).ok, true, '完整 comment 精确匹配应成功');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryName: '蒂法' } }).error.code, 'ENTRY_NOT_FOUND', '条目名只做精确匹配');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_obj', mode: 'json_entry', entryId: 2 } }).ok, true, 'entries 对象型世界书应解析成功');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_txt', mode: 'text', startLine: 2, endLine: 3 } }).content, 'line2\nline3', '文本行区间应正确');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_txt', mode: 'text', startLine: 5, endLine: 6 } }).error.code, 'TEXT_RANGE_INVALID', '越界行号应拦截');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_csv', mode: 'text' } }).error.code, 'SOURCE_TYPE_UNSUPPORTED', '不支持格式不能作为引用源');
  assert.equal(FSR.resolveOperation({ action: 'create', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryId: 2 }, patches: [{ find: '不存在的片段', replace: '' }] }).error.code, 'PATCH_MISS', 'patch 未命中应拦截');
  assert.equal(FSR.resolveOperation({ action: 'create', content: '手写正文', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryId: 2 } }).error.code, 'SOURCE_CONTENT_CONFLICT', 'content 与 sourceFromFile 不能同时写');
  const resolvedList = FSR.resolveOperations([{ action: 'create', sourceFromFile: { fileId: 'fl_patch', mode: 'json_entry', entryId: 999 } }], { cardKey: 'card-a' });
  assert.ok(resolvedList[0]._sourceError, '缺失来源应标记到临时操作');
  const fakeValidated = [{ _errors: [] }].map((o, i) => ({ ...o, _sourceError: resolvedList[0]._sourceError }));
  FSR.applyResolveErrors(fakeValidated);
  assert.equal(fakeValidated[0]._checked, false, '来源错误应阻止应用');
  assert.ok(fakeValidated[0]._errors.length > 0, '来源错误应显示在操作卡');
}

{
  // QA：ruleAudit / variableOps / 严格删除覆盖重置 / JSONPatch 写回 / 状态栏幂等
  history.length = 0;
  rawVars = { messageVars: { stat_data: { 好感度: 10, 金币: 20, 背包: { 药: 1, 旧物: 2 }, 新闻: ['a'] } } };
  initialStatValue = { 好感度: 100, 金币: 0, 背包: { 药: 1 }, 新闻: [] };
  ctx.chat[0].mes = '<p>QA规则测试</p>';
  ADT.setSettings({ writeBackToMsg: true });
  lastPatchArg = null;
  lastPatchOpts = null;
  const parsedOps = ADT.parseDiagJson(JSON.stringify({
    summary: '规则结算测试',
    ruleAudit: [
      { rule: '每日新闻', trigger: '跨夜', status: 'applied', reason: '按规则生成' },
      { rule: '备用规则', trigger: '未发生', status: 'not_triggered', reason: '无触发' },
    ],
    variableOps: [
      { op: 'reset', rule: '阶段重置', reason: '规则要求重置' },
      { op: 'delta', path: '好感度', value: 5, rule: '互动', reason: '+5' },
      { op: 'remove', path: '背包.药', rule: '耗尽', reason: '已消耗' },
      { op: 'replace', path: '新闻', value: ['x', 'y'], rule: '每日新闻', reason: '覆盖' },
      { op: 'set', path: '阶段', value: '二期', rule: '阶段', reason: '进入二期' },
    ],
    messageFix: { needed: false, reason: '无异常', patches: [] },
    variableSuggestions: [],
    messageSuggestions: [],
  }));
  assert.equal(parsedOps.variableFix.needed, true);
  assert.equal(parsedOps.variableFix.ruleDriven, true);
  assert.equal(parsedOps.variableFix.ops.length, 5, 'variableOps 应全部解析');
  assert.equal(Object.keys(parsedOps.variableFix.patch || {}).length, 0, '规则操作不应混入旧 patch');
  assert.equal(parsedOps.ruleAudit.length, 2, 'ruleAudit 应保留');
  assert.equal(ADT.isAutoApplicableDiagFix({ ...parsedOps.variableFix, confidence: 'low' }), true, 'ruleDriven 不受低置信降级');
  const cov = ADT.assessRuleAuditCoverage({ ruleAudit: [{ rule: '变量更新规则.世界.当前时间' }] }, ['[mvu_update]变量更新规则', '[mvu_update]独立规则']);
  assert.equal(cov.missing.length, 1, '规则审计缺项应被识别');
  assert.ok(cov.missing[0].includes('独立规则'), '缺失项应是未覆盖的规则条目');
  const autoParsed = { variableFix: parsedOps.variableFix, ruleCoverageMissing: [] };
  assert.equal(ADT.canAutoApplyVariableFix({ isAuto: true, settings: { autoApply: true }, parsed: autoParsed }), true, '后台自动+自动应用+覆盖完整时应自动应用');
  assert.equal(ADT.canAutoApplyVariableFix({ isAuto: false, settings: { autoApply: true }, parsed: autoParsed }), false, '手动诊断不得自动应用');
  assert.equal(ADT.canAutoApplyVariableFix({ isAuto: true, settings: { autoApply: false }, parsed: autoParsed }), false, '自动应用开关关闭不得自动应用');
  assert.equal(ADT.canAutoApplyVariableFix({ isAuto: true, settings: { autoApply: true }, parsed: { ...autoParsed, ruleCoverageMissing: ['漏规则'] } }), true, '2.7.10：规则审计缺项仅提示，不得阻断自动应用');
  assert.equal(ADT.getDiagMaxTries(true), 2, '失败重试最多两次');
  assert.equal(ADT.getDiagMaxTries(false), 1, '重试关闭只发一次');
  ADT.getHistory().push({ id: 'rule-1', targetFloor: 0, diagResult: { variableFix: parsedOps.variableFix } });
  let r = ADT.applyVariableFix('rule-1');
  assert.equal(r.ok, true, 'rule-driven 变量操作应应用成功');
  assert.equal(lastPatchOpts.replaceStatData, true, '规则操作应整树替换 stat_data');
  assert.deepEqual(JSON.parse(JSON.stringify(lastPatchArg.stat_data)), { 好感度: 105, 金币: 0, 背包: {}, 新闻: ['x', 'y'], 阶段: '二期' }, 'set/delta/replace/remove/reset 结果应正确');
  assert.ok(ctx.chat[0].mes.includes('<JSONPatch>') && ctx.chat[0].mes.includes('"op": "remove"'), '写回应使用可表达删除的 JSONPatch');
  r = ADT.rollbackVariableFix('rule-1');
  assert.equal(r.ok, true, '规则变量操作应可撤回');
  assert.equal(ctx.chat[0].mes, '<p>QA规则测试</p>', '撤回应恢复写回前正文');
  initialStatValue = null;

  // 规则结算应以上一楼有效 stat_data 为基准，不能把本楼已有临时值再次叠加
  floorMsgVars.set(0, { stat_data: { 好感度: 50, 金币: 77 } });
  rawVars = { messageVars: { stat_data: { 好感度: 999, 金币: 999 } } };
  ctx.chat.push({ is_user: false, mes: '<p>第二楼</p>' });
  const baseFloor = ctx.chat.length - 1;
  const parsedBase = ADT.parseDiagJson(JSON.stringify({
    summary: '基准态测试',
    ruleAudit: [{ rule: '好感度', status: 'applied', reason: '互动' }],
    variableOps: [{ op: 'delta', path: '好感度', value: 1, rule: '互动', reason: '+1' }],
    messageFix: { needed: false, patches: [] },
  }));
  ADT.getHistory().push({ id: 'rule-2', targetFloor: baseFloor, diagResult: { variableFix: parsedBase.variableFix } });
  let rb = ADT.applyVariableFix('rule-2');
  assert.equal(rb.ok, true, '上一楼基准变量应可用于结算');
  assert.deepEqual(JSON.parse(JSON.stringify(lastPatchArg.stat_data)), { 好感度: 51, 金币: 77 }, '基准应以上一楼有效状态计算，不叠加本楼临时值');

  // 状态栏：无补丁路径也必须先补占位，且幂等
  ctx.chat.push({ is_user: false, mes: '<p>新正文</p>' });
  const floor = ctx.chat.length - 1;
  const sb1 = ADT.ensureStatusBarForFloor(floor, { save: true, force: false });
  assert.equal(sb1.ok, true, '状态栏保证应执行');
  assert.ok(String(ctx.chat[floor].mes).includes('<StatusPlaceHolderImpl/>'), '缺少占位符时必须补齐');
  const sb2 = ADT.ensureStatusBarForFloor(floor, { save: true, force: false });
  const count = (String(ctx.chat[floor].mes).match(/<StatusPlaceHolderImpl\/>/g) || []).length;
  assert.equal(sb2.ok, true);
  assert.equal(count, 1, '状态栏占位符不能重复添加');
}

{
  // 预算：keepRounds 应改变历史 Token；文件篮正文不得再 16k 截断
  const budgetSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatFormat.js'), 'utf8');
  const budgetMsgs = [];
  for (let i = 0; i < 30; i++) {
    budgetMsgs.push({ role: 'user', content: 'u' + i, attachments: [] });
    budgetMsgs.push({ role: 'assistant', content: 'a'.repeat(300), attachments: [] });
  }
  let keepRounds = 15;
  let refs = [];
  const badge = { textContent: '', title: '', style: {} };
  const modal = { querySelector(sel) { if (sel === '#tr_wb_budget_badge') return badge; if (sel === '#tr_user_input') return { value: '' }; return null; } };
  const budgetSandbox = {
    console, setTimeout, clearTimeout, structuredClone,
    chatHistory: budgetMsgs, chatSummary: '', pendingAttachments: [],
    activeChatCardKey: 'chat-key', getChatSessionCardKey: () => 'chat-key', getPlannerRefCardKey: () => 'planner-key',
    cfg: { context: { includeCharCard: false, includeSourceBooks: false, floorMode: 'none' } },
    window: {}, document: { querySelector: () => null, querySelectorAll: () => [] },
    getCurrentCharInfo: () => null,
    getTopWin: () => ({ localStorage: { getItem: () => null, setItem() {} }, document: { createElement: () => null } }),
    resolveModuleRoute: () => ({ keepRounds, memMode: 'ai' }),
    estimateAttachmentTokens: (s) => Math.ceil(String(s || '').length / 3),
    MKW_Personas: {
      computeVisibleMessageFlags: () => budgetMsgs.map(() => true),
      selectHistoryWindowWithWorkReserve: (arr, limit) => arr.slice(-limit),
      isOtherPersonaPureChatMsg: () => false,
    },
    slimHistoricalReply: (s) => String(s || '').slice(0, 100),
    foldOldJsonPatchBlocksForApi: (s) => String(s || ''),
    MKW_FileLibrary: { getPlannerBasket: (k) => (k === 'planner-key' ? refs : []), resolveRefs: (k) => (k === 'planner-key' ? refs : []) },
    getPlannerTechSelection: () => ({ preset: [], regex: [], scripts: [] }),
    extractChatFloors: () => ({ count: 0, text: '' }),
  };
  vm.runInNewContext(budgetSrc + '\nglobalThis.__BUD = updateWbBudgetBadge;', budgetSandbox, { filename: 'workbenchBudget.test.js' });
  const B = budgetSandbox.__BUD;
  const b15 = B(modal);
  keepRounds = 25;
  const b25 = B(modal);
  assert.equal(b15.histKeepRounds, 15, '预算应读取 keepRounds=15');
  assert.equal(b25.histKeepRounds, 25, '预算应读取 keepRounds=25');
  assert.ok(b25.histTokens > b15.histTokens, '历史 Token 应随工作轮数窗口变化');
  refs = [{ id: 'fl_big', name: 'big.txt', content: '甲'.repeat(200000) }];
  const bBig = B(modal);
  assert.ok(bBig.refsTokens > 50000, '200KB 文件篮正文不得再按 16k 截断');
}

{
  // 文件篮抽屉 Token 摘要也必须全量统计，不能残留 12 份 / 16000 字旧口径
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchUiHelpers.js'), 'utf8');
  const files = Array.from({ length: 13 }, (_, i) => ({ id: 'f' + i, name: 'file' + i + '.txt', content: 'x'.repeat(10000), enabled: true }));
  const uiSandbox = {
    console, setTimeout, clearTimeout, structuredClone,
    esc: (s) => String(s ?? ''),
    estimateAttachmentTokens: (s) => String(s || '').length,
    estimateTokens: (s) => String(s || '').length,
    MKW_FileLibrary: { getCached: () => files, getPlannerBasket: () => files, getCardKey: () => 'k' },
    window: {}, document: {},
  };
  vm.runInNewContext(uiSrc + '\nglobalThis.__WBUI = { renderWorkbenchRefsDrawerHtml, _estWbBasketFileTok };', uiSandbox, { filename: 'workbenchRefsUi.test.js' });
  const WBU = uiSandbox.__WBUI;
  assert.equal(WBU._estWbBasketFileTok(files[0]), 10000, '文件篮单文件 Token 不得再截 16k');
  const drawerHtml = WBU.renderWorkbenchRefsDrawerHtml();
  assert.ok(drawerHtml.includes('已启用 13/13'), '文件篮抽屉应显示全部启用文件');
  assert.ok(drawerHtml.includes('~13.0万'), '文件篮抽屉应合计全部 13 份文件 Token');
}

{
  // 静态护栏
  const promptSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatPrompt.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatUi.js'), 'utf8');
  const applySrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchApplyFlow.js'), 'utf8');
  const reviewSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchReviewEvents.js'), 'utf8');
  const autoDiagUiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const assemblerSrc = fs.readFileSync(path.join(ROOT, 'src/assembler.js'), 'utf8');
  const uiHelpersSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchUiHelpers.js'), 'utf8');
  const lorebookSrc = fs.readFileSync(path.join(ROOT, 'src/lorebookService.js'), 'utf8');
  assert.ok(promptSrc.includes("fileId=' + String(f.id"), '策划文件头应带 fileId');
  assert.ok(!promptSrc.includes('refs.slice(0, 12)'), '策划文件篮不得再限制 12 份');
  assert.ok(promptSrc.includes('sourceFromFile'), '策划提示词应含引用写入协议');
  assert.ok(uiSrc.includes('MKW_FileSourceResolver.resolveOperations'), '详情预览应统一解析引用');
  assert.ok(applySrc.includes('MKW_FileSourceResolver.resolveOperations'), '直接应用应统一解析引用');
  assert.ok(reviewSrc.includes('MKW_FileSourceResolver.resolveOperations'), '复盘应用应重新解析引用');
  assert.ok(assemblerSrc.includes('src/core/fileSourceResolver.js'), '解析模块应进入构建顺序');
  assert.ok(autoDiagSrc.includes('ruleAudit') && autoDiagSrc.includes('variableOps'), '质检提示词与解析应支持 ruleAudit/variableOps');
  assert.ok(autoDiagSrc.includes('function getDiagMaxTries'), '失败重试上限应有独立规则');
  assert.ok(autoDiagSrc.includes('ensureStatusBarForFloor(floor'), '自动触发时应先保证状态栏');
  assert.ok(autoDiagSrc.includes('if (isAuto && settings.autoApply)'), '自动应用必须同时满足后台自动和自动应用开关');
  assert.ok(autoDiagSrc.includes('if (fix.ruleDriven === true) return true;'), '规则驱动更新不受旧阈值降级');
  assert.ok(autoDiagSrc.includes('assessRuleAuditCoverage') && autoDiagSrc.includes('canAutoApplyVariableFix'), '规则审计覆盖与自动应用门控应存在');
  assert.ok(autoDiagUiSrc.includes('ruleAudit') && autoDiagUiSrc.includes('规则审计提示'), '质检卡片应展示规则审计和中性提示');
  assert.ok(!autoDiagUiSrc.includes('自动应用变量已暂停'), '质检卡片不得再显示自动应用变量已暂停');
  assert.ok(!uiHelpersSrc.includes('body.length > 16000 ? body.slice(0, 16000)'), '文件篮抽屉不得再按 16k 截断');
  assert.ok(!uiHelpersSrc.includes('activeFiles.slice(0, 12)'), '文件篮抽屉不得只统计前 12 份');
  assert.ok(lorebookSrc.indexOf('../../../../scripts/world-info.js') >= 0
    && lorebookSrc.indexOf('../../../../scripts/world-info.js') < lorebookSrc.indexOf('../../../world-info.js'), '世界书探测应优先 scripts/world-info.js');
}

// 2.7.1：最近工作追问兜底，不能因为少了“哪里改错了”就误判闲聊
{
  const recentWorkTurn = { role: 'assistant', ts: Date.now(), routeKind: 'work' };
  for (const text of ['怎么比之前还乱了，先解释一下', '怎么比之前还乱了，先解释一下，是哪里改错了']) {
    const r = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: text, lastAssistantMsg: recentWorkTurn });
    assert.equal(r.mode, 'work', '最近工作追问应判工作：' + text);
  }
  const casual = await route.decideCasualOrWorkRoute({ cfg, moduleKey: 'card_mod', userText: '解释一下这个笑话', lastAssistantMsg: recentWorkTurn });
  assert.equal(casual.mode, 'casual', '普通解释请求仍需保持闲聊');
}

// 2.7.1：新增世界书条目定位（数据库尾部排除、显式锚点、相似锚点、兜底）
{
  const lorebookSrc = fs.readFileSync(path.join(ROOT, 'src/lorebookService.js'), 'utf8');
  const sortFn = (lorebookSrc.match(/function sortEntriesInHostOrder[\s\S]*?\n}\n/) || [''])[0];
  const parseFn = (lorebookSrc.match(/function parseStrictFiniteNumber[\s\S]*?\n}\n/) || [''])[0];
  const blockStart = lorebookSrc.indexOf('function wbPlacementText_');
  const blockEnd = lorebookSrc.indexOf('function getNextUid');
  assert.ok(blockStart > 0 && blockEnd > blockStart, '世界书定位辅助函数应存在');
  const placementBlock = lorebookSrc.slice(blockStart, blockEnd);
  const placementSandbox = {
    console, Number, Math, String, Object, Array, Set, Map, JSON,
    GLOBAL_TAOPI_BOOK: '通用套皮库', LEGACY_GLOBAL_TAOPI_BOOKS: [],
    isTaopiWorldbook: () => false, isTaopiUserEntry: () => false,
    isPluginDataLoreEntry: (e) => {
      const t = String(e?.comment || '');
      return /TavernDB|数据库|角色表/.test(t) || String(e?.content || '').startsWith('|');
    },
  };
  vm.createContext(placementSandbox);
  vm.runInContext([sortFn, parseFn, placementBlock, 'globalThis.__P__={computeWorldbookCreatePlacement_,wbApplyNewEntryPlacement_};'].join('\n'), placementSandbox, { filename: 'placement.test.js' });
  const P = placementSandbox.__P__;
  const entries = {
    '0': { uid: 0, comment: '元信息_世界书说明', displayIndex: 0, order: 100, position: 1, content: 'meta', disable: true },
    '1': { uid: 1, comment: '角色_甲', displayIndex: 1, order: 100, position: 1, content: '角色甲 外貌 性格' },
    '2': { uid: 2, comment: '角色_乙', displayIndex: 2, order: 100, position: 1, content: '角色乙 外貌 性格' },
    '3': { uid: 3, comment: 'TavernDB_角色表', displayIndex: 3, order: 1005, position: 1, content: '|a|b|' },
    '4': { uid: 4, comment: '数据库_事件表', displayIndex: 4, order: 10001, position: 1, content: '|event|' },
  };
  const build = (op) => {
    const built = { displayIndex: 99, order: 100, position: 1 };
    const changed = P.wbApplyNewEntryPlacement_(built, op, entries, '测试书', null);
    return { changed, built, plan: P.computeWorldbookCreatePlacement_(op, entries, '测试书') };
  };
  const fb = build({ comment: '角色_丙', content: '角色丙 外貌 性格', key: ['丙'] });
  assert.equal(fb.changed, true);
  assert.equal(fb.built.displayIndex, 2.5, '无锚点新条目应落在最后一条普通条目后，而不是数据库条目后');
  assert.equal(fb.plan.fallback, true, '兜底定位应标记 fallback');
  assert.equal(fb.built.order, 100, '兜底定位不复制数据库高 order');
  const after = build({ comment: '角色_丙', content: '角色丙 外貌 性格', afterUid: 1 });
  assert.equal(after.plan.source, 'explicit');
  assert.equal(after.built.displayIndex, 1.5, '显式 afterUid 应插在锚点后');
  const before = build({ comment: '角色_丙', content: '角色丙 外貌 性格', beforeUid: 1 });
  assert.equal(before.plan.insertMode, 'before');
  assert.equal(before.built.displayIndex, 0.5, '显式 beforeUid 应插在锚点前');
  const dbAnchor = build({ comment: '角色_丙', content: '角色丙 外貌 性格', afterUid: 3 });
  assert.equal(dbAnchor.plan.source, 'fallback', '数据库条目不得作为锚点，应退回安全兜底');
  assert.equal(dbAnchor.built.displayIndex, 2.5);
  const sim = build({ comment: '角色_甲', content: '角色甲 外貌 性格', key: ['甲'] });
  assert.equal(sim.plan.source, 'similar');
  assert.equal(sim.built.displayIndex, 1.5, '相似普通条目应作为锚点');
}

// 2.7.1：元数据 patch 自动改判 update + NAI 权重校验兼容
{
  const pvSrc = fs.readFileSync(path.join(ROOT, 'src/patchValidator.js'), 'utf8');
  const entries = { '1': { uid: 1, comment: '角色甲', content: '旧正文', order: 100, position: 1, displayIndex: 1 } };
  const pvSandbox = {
    console, setTimeout, clearTimeout, Date, Math, JSON, RegExp, String, Number, Array, Object, TextEncoder, TextDecoder,
    sanitizeBookName: (s) => String(s || '').trim(),
    loadWorldbookData: async () => ({ entries }),
    resolveTargetUid: (ents, op) => {
      if (op.uid !== undefined && op.uid !== null && ents[String(op.uid)]) return Number(op.uid);
      for (const e of Object.values(ents)) { if (e.comment === op.comment) return Number(e.uid); }
      return null;
    },
    getCurrentCharInfo: () => ({ name: '测试', avatar: 'x' }),
    filterEntriesForTaopiTarget: (e) => e,
    extractExistingCtagsFromEntries: () => [],
    verifyCtagInAtlas: async () => ({ checked: false, verified: false, suggestions: [] }),
    applySingleWorldbookPatch: (text) => ({ hit: true, text }),
    lookupLocalKbByCtag: async () => null,
    getLiveAtlasCharDetail: async () => null,
    estimateTokens: () => 0,
    extractAtlasTraits: () => 0, formatTraitsSummary: () => '', TRAIT_SPECIAL_MASK: 0,
    getTopWin: () => ({}),
  };
  vm.createContext(pvSandbox);
  vm.runInContext(pvSrc + '\nglobalThis.__PV__={validateOperations,extractCtagFromOp,stripNaiWeightWrapper};', pvSandbox, { filename: 'validator.test.js' });
  const PV = pvSandbox.__PV__;
  const converted = await PV.validateOperations([{ book: '测试书', action: 'patch', uid: 1, order: 200, displayIndex: 5 }], '测试书', {});
  assert.equal(converted[0].action, 'update', '只有元数据的 patch 应自动改判 update');
  assert.equal(converted[0]._autoConvertedFromPatch, true);
  assert.equal(converted[0]._errors.length, 0, '自动改判后不应再报 patch 缺少 patches');
  assert.ok(converted[0]._warnings.some((w) => w.includes('自动改用 update')));
  assert.equal(PV.extractCtagFromOp({ ctag: '0.8::kafka_(honkai:_star_rail)::' }), 'kafka_(honkai:_star_rail)');
  assert.equal(PV.stripNaiWeightWrapper('0.8::kafka_(honkai:_star_rail)::'), 'kafka_(honkai:_star_rail)');
  const naiValid = await PV.validateOperations([{
    book: '测试书', action: 'update', uid: 1, ctag: 'kafka_(honkai:_star_rail)',
    content: '外貌:0.8::kafka_(honkai:_star_rail)::，女，黑色长发，-1::animal_ears, halo::',
  }], '测试书', { enforceTopCtagInAppearance: true, warnNonHumanTags: true });
  assert.ok(!naiValid[0]._warnings.some((w) => w.includes('未以套皮标签')), '外貌开头允许权重包裹的 ctag，不应误报');
  assert.ok(!naiValid[0]._warnings.some((w) => w.includes('触发视觉特征预警')), '负权重中的异形词不应触发异形预警');
  const naiBad = await PV.validateOperations([{ book: '测试书', action: 'update', uid: 1, content: '外貌:0.8::卡芙卡::，-1：：动物耳：：' }], '测试书', {});
  assert.ok(naiBad[0]._warnings.some((w) => w.includes('中文权重')), '中文权重/全角冒号应给出非阻断警告');
}

// 2.7.1：UI、上下文与 NAI 静态护栏
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const wbUi = read('src/modules/workbench/workbenchWorldbookUi.js');
  assert.ok(wbUi.includes('tr-wb-more-btn') && wbUi.includes('tr-wb-allload-btn'), '每本世界书应有独立加载更多/显示全部');
  assert.ok(wbUi.includes('全选含禁用') && wbUi.includes('已显示'), '全选含禁用和已显示计数应存在');
  const ctxSrc = read('src/contextCollector.js');
  assert.ok(ctxSrc.includes('目标世界书结构') && ctxSrc.includes('displayIndex:') && ctxSrc.includes('数据库/插件条目'), '上下文应暴露世界书位置结构与数据库标记');
  const lorebookSrc = read('src/lorebookService.js');
  assert.ok(lorebookSrc.includes('if (explicitDisplay !== null) needDisplayReindex = true;'), '批量 update 修改 displayIndex 后应重排');
  const pvSrc = read('src/patchValidator.js');
  assert.ok(pvSrc.includes('_autoConvertedFromPatch') && pvSrc.includes('请改用 action:"update"'), '元数据 patch 应自动改判并给提示');
  const dsSrc = read('src/defaultStandards.js');
  const wcpSrc = read('src/modules/workbench/workbenchChatPrompt.js');
  const presetAiSrc = read('src/modules/preset_studio/presetAi.js');
  const taopiPanelsSrc = read('src/modules/workbench/workbenchTaopiPanels.js');
  assert.ok(!dsSrc.includes('补充tag') && !wcpSrc.includes('补充tag') && !presetAiSrc.includes('补充tag') && !taopiPanelsSrc.includes('补充tag'), '提示词与模板不应再输出旧补充标签');
  assert.ok(dsSrc.includes('0.8::kafka_(honkai:_star_rail)::') && dsSrc.includes('NovelAI 权重定型与局部纠偏思维链') && dsSrc.includes('单书去重'), '选角工作流/模板应包含 NAI 正负权重与单书去重');
  assert.ok(wcpSrc.includes('NAI 正负权重') && presetAiSrc.includes('NAI 正负权重') && wcpSrc.includes('七维') && presetAiSrc.includes('七维'), '统筹/策划应同步 NAI 正负权重与七维形象锚点');
  assert.ok(taopiPanelsSrc.includes('NAI 正负权重') && taopiPanelsSrc.includes('单书去重'), '一键直出应同步 NAI 正负权重与单书去重');
  assert.ok(pvSrc.includes('contentWithoutNegWeights') && pvSrc.includes('hasBadChineseWeight'), '校验器应兼容负权重并提示中文权重');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : (d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  for (const file of walk(path.join(ROOT, 'src'))) {
    const txt = fs.readFileSync(file, 'utf8');
    assert.ok(!txt.includes('(?<=') && !txt.includes('(?<!'), '禁止使用正则后行断言：' + path.relative(ROOT, file));
  }
}

// 2.7.1：在线更新后无入口修复（入口版本参数、先销毁旧实例再注入样式、热启动兜底、事件补挂）
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const entrySrc = read('index.js');
  assert.ok(entrySrc.includes("import './dist/moka-workshop.js?v=2.7.10';"), '扩展入口必须带版本号防缓存参数');
  const buildSrc = read('scripts/build.mjs');
  assert.ok(buildSrc.includes('v=${VERSION}') && buildSrc.includes('index.js'), '构建脚本应自动重写入口版本参数');
  const idxTopDispose = builtJs.indexOf('topWin.__trtpWanengDispose');
  const idxInject = builtJs.indexOf('injectInlineStyle();');
  assert.ok(idxTopDispose >= 0 && idxInject > idxTopDispose, '必须先销毁旧实例再注入样式表');
  assert.ok(builtJs.includes('热启动后未检测到有效入口/样式，已回退原生版本'), '热启动失败应有健康检查回退');
  assert.ok(builtJs.includes('APP_READY') && builtJs.includes('EXTENSIONS_FIRST_LOAD'), '首屏事件应触发挂载重试');
}


// 2.7.1：P1 备份导入 baseUrl query 密钥 / P2 TauriTavern --tt-inset-* 安全区
{
  const storageSrcP1 = fs.readFileSync(path.join(ROOT, 'src/core/storagePersonaMemory.js'), 'utf8');
  const uiSrcP2 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchUiHelpers.js'), 'utf8');
// ---------- P1: 备份导入 baseUrl query 密钥 ----------
const p1Start = storageSrcP1.indexOf('const BACKUP_SECRET_QUERY_PARAM_RE');
const p1End = storageSrcP1.indexOf('async function exportWorkshopBackup');
const impStart = storageSrcP1.indexOf('function validateWorkshopBackup');
const impEnd = storageSrcP1.indexOf('async function loadPersonaBondsFromIDB');
assert.ok(p1Start >= 0 && p1End > p1Start && impStart >= 0 && impEnd > impStart, 'P1 源码段落应可定位');
const p1Src = storageSrcP1.slice(p1Start, p1End) + '\n' + storageSrcP1.slice(impStart, impEnd);

let storedConfig = {
  llmPresets: [],
  endpoints: [{ id: 'main', baseUrl: 'https://old.example/v1/chat/completions?key=sk-old-secret&group=default', apiKey: 'sk-local-key', model: 'gpt-x' }],
};
let savedConfig = null;
const p1Sandbox = {
  URL,
  URLSearchParams,
  console,
  ALL_PERSONA_IDS_STORAGE: [],
  _lastConfigIdbSavePromise: null,
  _idbConfigHydrated: true,
  _localStorageSaveFailed: false,
  SYNC_FIELD_GROUPS: { workbench: true },
  loadConfig: () => storedConfig,
  loadConfigFromIDB: async () => {},
  deepMergeConfig: (clean) => JSON.parse(JSON.stringify(clean)),
  nextMonotonicUpdatedAt: () => 123456,
  updateConfig: (fn) => { savedConfig = fn(); return savedConfig; },
  importAllPersonaMemoryBundle: async () => ({ count: 0 }),
};
vm.runInNewContext(p1Src + '\nglobalThis.__P1__ = { backupConfigWithoutSecrets, importWorkshopBackup, hasBackupUrlSecret, backupEndpointUrlKey };', p1Sandbox, { filename: 'workshopBackup.test.js' });
const P1 = p1Sandbox.__P1__;

const exported = P1.backupConfigWithoutSecrets(storedConfig);
const exportedUrl = exported.endpoints[0].baseUrl;
assert.ok(!exportedUrl.includes('sk-old-secret'), '导出的 baseUrl 不应包含 query 密钥');
assert.equal(exported.endpoints[0].apiKey, '', '导出的 apiKey 应被清空');
assert.equal(P1.hasBackupUrlSecret(storedConfig.endpoints[0].baseUrl), true);
assert.equal(P1.hasBackupUrlSecret(exportedUrl), false);
assert.equal(P1.backupEndpointUrlKey(storedConfig.endpoints[0].baseUrl), P1.backupEndpointUrlKey(exportedUrl), '脱敏前后的 baseUrl 归一化键必须一致');

const importRes = await P1.importWorkshopBackup({
  type: 'mkw-backup',
  version: 2,
  config: exported,
  memory: undefined,
});
assert.ok(importRes && importRes.cfg, '导入应返回配置');
assert.equal(savedConfig.endpoints.length, 1, '同端点导入不应出现 _local 重复端点');
assert.equal(savedConfig.endpoints[0].id, 'main');
assert.equal(savedConfig.endpoints[0].baseUrl, storedConfig.endpoints[0].baseUrl, '应保留本机原 baseUrl（含 query 密钥）');
assert.equal(savedConfig.endpoints[0].apiKey, 'sk-local-key', '应保留本机 apiKey');
assert.ok(!savedConfig.endpoints.some((ep) => ep.id.endsWith('_local')), '不应生成 _local 端点');

// query 密钥但无 apiKey 时也应保留本机 URL
storedConfig = { llmPresets: [], endpoints: [{ id: 'query-only', baseUrl: 'https://q.example/v1?token=tok-local&x=1', apiKey: '' }] };
const exported2 = P1.backupConfigWithoutSecrets(storedConfig);
await P1.importWorkshopBackup({ type: 'mkw-backup', version: 2, config: exported2, memory: undefined });
assert.equal(savedConfig.endpoints.length, 1, '仅 query 密钥的端点也不应重复');
assert.equal(savedConfig.endpoints[0].baseUrl, 'https://q.example/v1?token=tok-local&x=1');
assert.ok(!savedConfig.endpoints.some((ep) => ep.id.endsWith('_local')));

// 真正不同的端点仍应保留 _local
storedConfig = { llmPresets: [], endpoints: [{ id: 'main', baseUrl: 'https://local-only.example/v1', apiKey: 'sk-local-key' }] };
const remoteDifferent = { llmPresets: [], endpoints: [{ id: 'main', baseUrl: 'https://remote.example/v1', apiKey: '' }] };
await P1.importWorkshopBackup({ type: 'mkw-backup', version: 2, config: remoteDifferent, memory: undefined });
assert.equal(savedConfig.endpoints.length, 2, '不同端点仍应保留本机端点');
assert.ok(savedConfig.endpoints.some((ep) => ep.id === 'main_local'), '不同端点应生成 _local');
assert.ok(!savedConfig.endpoints.find((ep) => ep.id === 'main').apiKey, '不应把本机密钥发往新地址');

// ---------- P2: TauriTavern --tt-inset-* 安全区 ----------
const p2Start = uiSrcP2.indexOf('let insetCache;');
const p2End = uiSrcP2.indexOf('function clampRect');
assert.ok(p2Start >= 0 && p2End > p2Start, 'P2 源码段落应可定位');
const p2Src = uiSrcP2.slice(p2Start, p2End);
const ttVars = { '--tt-inset-top': '0px', '--tt-inset-bottom': '0px', '--tt-inset-left': '0px', '--tt-inset-right': '0px' };
const env = { top: 0, bottom: 0, left: 0, right: 0 };
const rootEl = { clientWidth: 390, clientHeight: 844 };
const fakeDoc = {
  documentElement: rootEl,
  body: { appendChild() {} },
  createElement() {
    return { style: {}, remove() {} };
  },
};
const fakeWin = {
  document: fakeDoc,
  screen: { orientation: { angle: 0 } },
  getComputedStyle(el) {
    if (el === rootEl) return { getPropertyValue: (n) => ttVars[n] || '' };
    return { paddingTop: env.top + 'px', paddingBottom: env.bottom + 'px', paddingLeft: env.left + 'px', paddingRight: env.right + 'px' };
  },
};
const p2Sandbox = { parseFloat, console, getTopWin: () => fakeWin };
vm.runInNewContext(p2Src + '\nglobalThis.__P2__ = { getSafeAreaInsetsPx };', p2Sandbox, { filename: 'safeArea.test.js' });
const getInsets = p2Sandbox.__P2__.getSafeAreaInsetsPx;

ttVars['--tt-inset-top'] = '24px';
ttVars['--tt-inset-bottom'] = '12px';
let ins = getInsets();
assert.equal(ins.safeTop, 24, 'env 为 0 时应读取 --tt-inset-top');
assert.equal(ins.safeBottom, 12, 'env 为 0 时应读取 --tt-inset-bottom');

// 修改 TT 变量后缓存应失效并重新读数
ttVars['--tt-inset-top'] = '36px';
ins = getInsets();
assert.equal(ins.safeTop, 36, 'TT 变量变化后应重新计算');
assert.equal(ins.safeBottom, 12);

// env 与 TT 取最大值，且仍受上限约束
env.top = 10;
env.bottom = 30;
ttVars['--tt-inset-top'] = '60px';
ins = getInsets();
assert.equal(ins.safeTop, 60, 'env 与 TT 应取最大值');
assert.equal(ins.safeBottom, 30);
ttVars['--tt-inset-top'] = '999px';
ttVars['--tt-inset-bottom'] = '999px';
ins = getInsets();
assert.equal(ins.safeTop, 64, 'safeTop 仍应受 64 上限约束');
assert.equal(ins.safeBottom, 48, 'safeBottom 仍应受 48 上限约束');

// 构建产物确实包含修复标记
assert.ok(builtJs.includes('backupEndpointUrlKey'), '构建产物应包含 P1 备份 URL 归一化修复');
assert.ok(builtJs.includes('--tt-inset-top'), '构建产物应包含 P2 TT 安全区读取');
assert.ok(builtJs.includes("EXT_VERSION = '2.7.10'"), '构建产物应为 2.7.10');
  console.log('PASS 2.7.1 fixes: P1 DESK-15b / P2 TT-03');
}


// 2.7.1：1M 上下文 / 60K 输出 / 25MB 单文件 / 50MB 文件篮 / 去除隐性截断
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const llm = read('src/llmClient.js');
  assert.ok(llm.includes('const ATT_WARN_TOKENS = 800000;'), 'ATT_WARN_TOKENS 应为 800000');
  assert.ok(llm.includes('const ATT_HARD_MAX_TOKENS = 1000000;'), 'ATT_HARD_MAX_TOKENS 应为 1000000');
  assert.ok(llm.includes('const ATT_HISTORY_BUDGET_TOKENS = 1000000;'), 'ATT_HISTORY_BUDGET_TOKENS 应为 1000000');
  assert.ok(llm.includes('const ATT_SINGLE_FILE_MAX_BYTES = 25 * 1024 * 1024;'), '单文件上限应为 25MB');
  assert.ok(llm.includes('const ATT_BASKET_TOTAL_MAX_BYTES = 50 * 1024 * 1024;'), '文件篮总上限应为 50MB');
  assert.ok(!llm.includes('ATT_PRESEND_GUARD_BYTES'), '发送前字节拦截常量应已移除');
  assert.ok(llm.includes('if (maxTokens > 0) body.max_tokens = maxTokens;'), '0/空 maxTokens 时不应写 max_tokens');
  assert.ok(llm.includes('maxTokens: 256'), '连通性测试应为 256');
  assert.ok(!llm.includes('maxTokens: 4096'), '个人记忆压缩不应固定 4096');
  const normSrc = 'const MAX_OUTPUT_TOKENS_CAP = 60000; const DEFAULT_OUTPUT_MAX_TOKENS = 60000;\n'
    + (llm.match(/function normalizeMaxTokensValue\([\s\S]*?\n\}/) || [''])[0]
    + '\nglobalThis.__N = { normalizeMaxTokensValue };';
  const normSb = {};
  vm.runInNewContext(normSrc, normSb, { filename: 'normalizeMaxTokens.test.js' });
  const N = normSb.__N.normalizeMaxTokensValue;
  assert.equal(N(undefined), 60000, '未设置 maxTokens 默认 60000');
  assert.equal(N(0), 0, '0 表示不传');
  assert.equal(N(''), 0, '空字符串表示不传');
  assert.equal(N(65536), 60000, '旧值 65536 应钳制 60000');
  assert.equal(N(300), 300);
  assert.equal(N(-1), 0);

  // UI 阈值/标签全部走常量，不再残留 80万/35万/10万旧文案
  const presetUi = read('src/modules/preset_studio/presetStudioUi.js');
  assert.ok(!presetUi.includes('total > 800000') && !presetUi.includes('total >= 350000'), '统筹顶栏不得再硬编码 80万/35万');
  assert.ok(presetUi.includes('ATT_HARD_MAX_TOKENS') && presetUi.includes('ATT_WARN_TOKENS'), '统筹阈值应引用常量');
  assert.ok(presetUi.includes('已超过 1M 参考线'), '超 1M 应改为非阻塞提示');
  assert.ok(!presetUi.includes('ATT_PRESEND_GUARD_'), '不应再引用 presend guard 常量');
  const fmt = read('src/modules/workbench/workbenchChatFormat.js');
  assert.ok(!fmt.includes('total > 800000') && !fmt.includes('total >= 350000'), '策划预算徽章不得再硬编码 80万/35万');
  assert.ok(fmt.includes('记忆超30万') && fmt.includes('超过30万'), '记忆提示文案应改为 30万');
  const inputEv = read('src/modules/workbench/workbenchChatInputEvents.js');
  assert.ok(!inputEv.includes('> 800000') && !inputEv.includes('>= 350000') && !inputEv.includes('>80万'), '策划输入栏不得再硬编码旧阈值');
  assert.ok(inputEv.includes('>100万') && inputEv.includes('≥80万'), '策划输入栏标签应更新');
  const personas = read('src/core/personas.js');
  assert.ok(personas.includes('PERSONA_MEMORY_INJECTION_WARN_TOKENS = 300000'), '跨卡记忆提示线应为 30万');
  const diagUi = read('src/modules/diag_assistant/autoDiagUi.js');
  assert.ok(diagUi.includes('超过30万'), '质检记忆提示文案应改为 30万');

  // 隐性截断移除
  const presetAi = read('src/modules/preset_studio/presetAi.js');
  assert.ok(!presetAi.includes('slice(0, usedCasualModel ? 1600 : 24000)') && !presetAi.includes('plain.slice(0, 24000)'), '统筹工作历史不得再按 24000 字符截断');
  assert.ok(presetAi.includes('usedCasualModel ? foldedNoCot.slice(0, 1600) : foldedNoCot'), '工作历史应完整，闲聊可保留轻装');
  assert.ok(!presetAi.includes('trimMemoryLines(merged, 8000)') && presetAi.includes('trimMemoryLines(merged, 100000)'), '统筹记忆摘要应改 100000');
  const promptSrc = read('src/modules/workbench/workbenchChatPrompt.js');
  assert.ok(!promptSrc.includes('slice(0, 16000)') && !promptSrc.includes('已截断'), '策划技术资产不得再按 16000 字符截断');
  assert.ok(!fmt.includes('16000'), '策划预算估算不应再按 16000 截断');
  const ctxSrc = read('src/contextCollector.js');
  assert.ok(!ctxSrc.includes('MAX_CHAT_FLOOR_CHARS'), '楼层字符硬上限应移除');
  assert.ok(!ctxSrc.includes('slice(0, 6000)') && !ctxSrc.includes('slice(0, 1500)') && !ctxSrc.includes('slice(0, 8000)'), '角色卡字段不得再按旧上限截断');
  assert.ok(!ctxSrc.includes('Math.min(50, Number(ctxCfg.recentFloors)'), '最近楼层不得再硬性限制 50 层');
  assert.ok(!ctxSrc.includes('const maxRows = 600'), '世界书结构清单不得截到 600 条');
  const applyFlow = read('src/modules/workbench/workbenchApplyFlow.js');
  assert.ok(!applyFlow.includes('max="50"') && !applyFlow.includes('Math.min(50'), '楼层输入框不得限制 50 层');
  assert.ok(!autoDiagSrc.includes('e.content.slice(0, 600)'), '质检规则白名单应扫描完整条目内容');
  assert.ok(!autoDiagSrc.includes('cardInfo.fields.description).slice(0, 4000)'), '质检角色卡设定不得按 4000 截断');
  assert.ok(!autoDiagSrc.includes("String(m.content || '')).slice(0, 1200)"), '质检房间历史不得按 1200 截断');
  assert.ok(autoDiagSrc.includes('trimMemoryLines(merged, 100000)'), '质检记忆摘要应改 100000');
  const wsSrc = read('src/core/studioWorkspace.js');
  assert.ok(wsSrc.includes('extractLatestPlan(history, maxChars = 100000)'), '统筹计划提取默认上限应改 100000');
  assert.ok(!wsSrc.includes('slice(0, 4000)'), '项目摘要不得再截到 4000');
  const chatMemSrc = read('src/modules/workbench/workbenchChatMemory.js');
  assert.ok(chatMemSrc.includes('trimMemoryLines(merged, 100000)'), '策划记忆摘要应改 100000');
  assert.ok(!chatMemSrc.includes('.slice(0, 2000)'), '策划记忆压缩 transcript 不得按 2000 截断');

  // 文件大小/上传入口与文案
  const wbUiSrc = read('src/modules/workbench/workbenchUiHelpers.js');
  assert.ok(!wbUiSrc.includes('10 * 1024 * 1024'), '策划上传不得再硬编码 10MB');
  assert.ok(wbUiSrc.includes('ATT_SINGLE_FILE_MAX_BYTES') && wbUiSrc.includes('ATT_BASKET_TOTAL_MAX_BYTES'), '策划上传应使用新常量');
  assert.ok(wbUiSrc.includes('单文件上限 25MB'), '策划文件篮文案应为 25MB');
  assert.ok(!inputEv.includes('10 * 1024 * 1024'), '策划聊天附件不得再硬编码 10MB');
  const tplSrc = read('src/modules/preset_studio/presetStudioTemplates.js');
  assert.ok(tplSrc.includes('单文件上限 25MB / 总上限 50MB'), '统筹文件篮文案应为 25MB/50MB');
  assert.ok(!presetUi.includes('超过 10MB') && !presetUi.includes('25MB 上限'), '统筹上传提示文案不应写死旧值');

  // 输出上限默认/UI/旧配置
  assert.ok(!read('src/constants.js').includes('maxTokens: 65536'), '默认端点 maxTokens 应为 60000');
  assert.ok(!read('src/core/storageConfigSync.js').includes('65536'), '旧配置归一化应使用 60000');
  const settingsEv = read('src/modules/workbench/workbenchSettingsEvents.js');
  assert.ok(!settingsEv.includes('65536'), '端点保存不得再用 65536 默认');
  assert.ok(settingsEv.includes("Math.min(60000") && settingsEv.includes("if (raw === '' || raw === null || raw === undefined) return 0;"), "0/空应允许并钳制 60000");
  assert.ok(read('src/modules/workbench/workbenchModalShell.js').includes('min="0" max="60000"'), 'maxTokens 输入框应支持 0 并封顶 60000');

  // 工具读取不静默截断
  const toolSrc = read('src/core/toolEngine.js');
  assert.ok(!toolSrc.includes('const maxSliceChars = 16000') && !toolSrc.includes('slice.slice(0, maxSliceChars)'), '文件篮文本读取不得按 16000 字符静默截断');
  assert.ok(toolSrc.includes('nextStartLine'), '文件篮文本读取应返回续读行号');
  assert.ok(toolSrc.includes('const MAX_JSON_SLICE = 1000000'), 'JSON 路径读取上限应提高并带提示');
  assert.ok(toolSrc.includes('jsonPath 继续分片读取') || toolSrc.includes('JSON 路径'), 'JSON 截断应提供提示');
  assert.ok(toolSrc.includes('uid: { type:') && toolSrc.includes('wantFullContent') && toolSrc.includes('fullContent: wantFullContent'), '世界书检索应支持 bookName+uid/完整正文');
  assert.ok(!toolSrc.includes("resultText: JSON.stringify({ path: pStr || '(root)', value: safeValue }, null, 2).slice(0, 16000)"), '变量树读取不应截断');
  assert.ok(!toolSrc.includes('.slice(0, 42000)'), '预设检索完整正文不应再按 42000 截断');
}

// 2.7.3：修复 2.7.1 测试报告检出的运行时/死代码/截断问题
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const llm = read('src/llmClient.js');
  assert.ok(llm.includes('const NON_SSE_BODY_CAP = 4 * 1024 * 1024;'), '非 SSE 兜底响应体上限应提升到 4MB');
  assert.ok(!llm.includes('const NON_SSE_BODY_CAP = 200 * 1024;'), '不得保留 200KB 非 SSE 响应截断');

  const pm = read('src/modules/diag_assistant/presetManager.js');
  assert.match(pm, /async function applyPresetExtensionOperations[\s\S]*?const cleanClone = String\(cloneAsName \|\| ''\)\.trim\(\);/, '预设扩展操作应声明 cleanClone');

  const ad = read('src/modules/diag_assistant/autoDiag.js');
  assert.ok(!ad.includes('        isAuto,\n        targetFloor'), 'aiMsgObj 不应重复 isAuto 键');
  assert.ok(!ad.includes('try {\n        const isPureChatTurn'), 'isPureChatTurn 应提升到 try 外');
  assert.ok(ad.indexOf('const isPureChatTurn =') < ad.indexOf('if (!isAuto && !isCasualMode && !isPureChatTurn'), 'isPureChatTurn 必须先声明后使用');

  const pu = read('src/modules/preset_studio/presetStudioUi.js');
  assert.ok(pu.indexOf('const syncMutedBasketToHistory') > -1 && pu.indexOf('const syncMutedBasketToHistory') < pu.indexOf('function render(renderOpts'), 'syncMutedBasketToHistory 应在 render 外层作用域声明');
  assert.ok(!pu.includes('pendingGuardSend') && !pu.includes('presend_guard'), '统筹页不应残留 presend_guard 死代码');
  const pt = read('src/modules/preset_studio/presetStudioTemplates.js');
  assert.ok(!pt.includes('pendingGuardSend') && !pt.includes('presend_guard'), '模板不应残留 presend_guard 死代码');
  const ue = read('src/modules/undercurrent/undercurrentEngine.js');
  assert.ok(!ue.includes('logWarn('), '暗流删楼异常处理不得引用未定义 logWarn');
  assert.ok(ue.includes("console.warn('[幕后工坊·暗流] handleMessageDeleted 异常:'"), '应使用 console.warn 记录删楼异常');

  const wbInput = read('src/modules/workbench/workbenchChatInputEvents.js');
  assert.ok(wbInput.includes('wbBudgetNow') && wbInput.includes('已超过 1M 参考线'), '策划发送入口应提示超 1M');

  const toolSrc = read('src/core/toolEngine.js');
  assert.ok(!toolSrc.includes('.slice(0, 18000)') && !toolSrc.includes('.slice(0, 16000)'), '工具结果不得再做 JSON 字符串切片');
  assert.ok(!toolSrc.includes('.slice(0, 24000)') && !toolSrc.includes('.slice(0, 8192)'), '文件篮/正则工具不得保留过窄截断');
  assert.ok(!toolSrc.includes("sanitizeSensitiveString(String(m.mes || ''), 1800)"), '楼层采样不得每层截 1800 字');
  assert.ok(toolSrc.includes("sanitizeSensitiveString(String(m.mes || ''), 0)"), '楼层采样应去敏但不截断');
  assert.ok(toolSrc.includes('const MAX_JSON_SLICE = 1000000'), 'JSON 路径截断提示阈值应提升到 1M 字符');
  assert.ok(toolSrc.includes('默认 30000，上限 100000'), '资产全文读取分页上限应提高');

  assert.ok(!pu.includes('24000') && !pu.includes('90000') && !pu.includes('12000'), '插件导入不应保留配置/源码/manifest 截断');
  const pai = read('src/modules/preset_studio/presetAi.js');
  assert.ok(!pai.includes('超100万预算自动折叠'), '统筹历史附件不应再按预算自动折叠');
  const wbh = read('src/modules/workbench/workbenchChatHistory.js');
  assert.ok(!wbh.includes('超预算自动折叠'), '策划历史附件不应再按预算自动折叠');

  const sandbox = {
    console, setTimeout, clearTimeout, structuredClone,
    getSTContext: () => ({ chat: [{ is_user: false, mes: 'A'.repeat(9000) + 'TAIL_MARKER' }] }),
    getTopWin: () => ({}),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(toolSrc + '\nglobalThis.__TOOLS__ = MKW_PresetTools;', sandbox, { filename: 'toolEngine-2.7.3.test.js' });
  const T = sandbox.__TOOLS__;
  const callTool = async (name, args, ctxBag = {}) => T.executeTool({ function: { name, arguments: JSON.stringify(args) } }, { moduleKey: 'preset', ...ctxBag });
  const rxRes = await callTool('test_regex_live', { findRegex: 'TAIL_MARKER', sampleText: 'B'.repeat(9000) + 'TAIL_MARKER' });
  assert.equal(rxRes.ok, true, 'test_regex_live 应执行成功');
  assert.ok(rxRes.resultText.includes('"index": 9000') || rxRes.resultText.includes('"index":9000'), 'test_regex_live 应能在 8192 字之后命中');
  const floorRes = await callTool('sample_chat_floors', { startFloor: 0, endFloor: 0 });
  assert.equal(floorRes.ok, true, 'sample_chat_floors 应执行成功');
  const floorObj = JSON.parse(floorRes.resultText);
  assert.equal(floorObj.returned[0].text.length, 9000 + 'TAIL_MARKER'.length, 'sample_chat_floors 应返回完整楼层正文');
  const bigPool = Array.from({ length: 500 }, (_, i) => ({ name: 'file_' + String(i).padStart(4, '0') + '_' + 'x'.repeat(30) + '.json', content: '{}', bytes: 2 }));
  const listRes = await callTool('read_file_basket', {}, { attachments: bigPool });
  assert.equal(listRes.ok, true, 'read_file_basket 应执行成功');
  const listObj = JSON.parse(listRes.resultText);
  assert.equal(listObj.count, 500, 'read_file_basket 目录应返回完整文件数');
  assert.equal(listObj.files.length, 500, 'read_file_basket 目录 JSON 不应被切坏');
}

// 2.7.8：分流双向兜底 A+B（仅 hybrid 生效；工作模型自检标记，闲聊直接回复且标签跟随）
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const hybridCfg = {
    casualChatRouting: { enabled: true, api: 'ep:e1', supportsVision: true, routerMode: 'hybrid' },
    endpoints: [{ id: 'e1', name: '闲聊端点', supportsVision: true }],
  };
  const localCfg = {
    casualChatRouting: { enabled: true, api: 'ep:e1', supportsVision: true, routerMode: 'local' },
    endpoints: [{ id: 'e1', name: '闲聊端点', supportsVision: true }],
  };
  // A：hybrid 下仅命中纯名词的弱工作降级灰区，先由闲聊模型单次判定回复
  const weakHybrid = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '这个角色卡里的张三好可爱' });
  assert.equal(weakHybrid.mode, 'casual', 'hybrid 弱工作命中应降级灰区闲聊判定');
  assert.equal(weakHybrid.via, 'hybrid_work_gray');
  assert.equal(weakHybrid.gray, true);
  assert.equal(weakHybrid.workHint, true);
  assert.equal(weakHybrid.selfCheck, false);
  // 纯脚本模式绝不进入模型判定，仍按原工作路由
  const weakLocal = await route.decideCasualOrWorkRoute({ cfg: localCfg, moduleKey: 'preset', userText: '这个角色卡里的张三好可爱' });
  assert.equal(weakLocal.mode, 'work', '纯脚本模式弱工作命中仍走工作，不得触发模型判定');
  assert.equal(weakLocal.selfCheck, false);
  assert.ok(!weakLocal.gray);
  // B：hybrid 强工作进入工作模型但带自检标记；纯脚本 / 带附件 / 交接单 / 自动诊断不自检
  const strongHybrid = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '帮我把预设改一下' });
  assert.equal(strongHybrid.mode, 'work');
  assert.equal(strongHybrid.selfCheck, true, 'hybrid 强工作应携带工作模型自检标记');
  assert.ok(!strongHybrid.gray);
  const strongLocal = await route.decideCasualOrWorkRoute({ cfg: localCfg, moduleKey: 'preset', userText: '帮我把预设改一下' });
  assert.equal(strongLocal.mode, 'work');
  assert.equal(strongLocal.selfCheck, false, '纯脚本模式不得启用工作模型自检');
  const attachedHybrid = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '帮我把预设改一下', hasAttachments: true });
  assert.equal(attachedHybrid.mode, 'work');
  assert.equal(attachedHybrid.selfCheck, false, '带附件强信号不应自检成闲聊');
  const checkedHybrid = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'preset', userText: '预设这个条目好可爱', hasCheckedItems: true });
  assert.equal(checkedHybrid.mode, 'work');
  assert.equal(checkedHybrid.selfCheck, false, '带勾选条目强信号不应自检成闲聊');
  const autoHybrid = await route.decideCasualOrWorkRoute({ cfg: hybridCfg, moduleKey: 'diag', userText: '预设这个条目好可爱', isAuto: true });
  assert.equal(autoHybrid.mode, 'work');
  assert.equal(autoHybrid.selfCheck, false, '自动诊断不得自检成闲聊');
  // 标记提取与自检提示词
  const guardPrompt = route.buildWorkRouteSelfCheckGuard({ dept: 'preset' });
  assert.ok(guardPrompt.includes('[MKW_ROUTE_CASUAL]'), '工作自检提示应包含隐藏闲聊标记');
  assert.ok(guardPrompt.includes('禁止调用任何工具'), '工作自检提示必须禁止闲聊时调用工具');
  assert.ok(guardPrompt.includes('最高优先级'), '工作自检提示应具备最高优先级');
  const casualHit = route.extractRouteCasualDirective('[MKW_ROUTE_CASUAL]\n哈哈，确实可爱');
  assert.equal(casualHit.casual, true, '应识别工作模型闲聊标记');
  assert.equal(casualHit.cleanText, '哈哈，确实可爱');
  const casualMiss = route.extractRouteCasualDirective('正常回复');
  assert.equal(casualMiss.casual, false);
  assert.equal(casualMiss.cleanText, '正常回复');

  // 三部门接线检查：自检守卫、标记剥离、闲聊标签与消息副作用跳过
  const presetSrc = read('src/modules/preset_studio/presetAi.js');
  assert.ok(presetSrc.includes("buildWorkRouteSelfCheckGuard({ dept: 'preset' })"), '统筹应注入工作自检守卫');
  assert.ok(presetSrc.includes('selfCasualRoute') && presetSrc.includes("routeKind: (usedCasualModel || selfCasualRoute) ? 'casual' : 'work'"), '统筹应支持自检闲聊标签');
  assert.ok(presetSrc.indexOf("if (routeDec?.selfCheck && typeof extractRouteCasualDirective") > -1 && presetSrc.indexOf("if (routeDec?.selfCheck && typeof extractRouteCasualDirective") < presetSrc.indexOf('await MKW_PresetTools.executeTool'), '统筹必须在执行工具前检测闲聊标记并中止');

  const wbHist = read('src/modules/workbench/workbenchChatHistory.js');
  assert.ok(wbHist.includes("buildWorkRouteSelfCheckGuard({ dept: 'chat' })"), '策划应注入工作自检守卫');
  const wbReq = read('src/modules/workbench/workbenchChatRequest.js');
  assert.ok(wbReq.includes('selfCasualRoute') && wbReq.includes('stripRouteMarkerForStream'), '策划请求应处理自检标记并过滤流式标记');
  assert.ok(wbReq.indexOf("if (wbRouteDec?.selfCheck && typeof extractRouteCasualDirective") > -1 && wbReq.indexOf("if (wbRouteDec?.selfCheck && typeof extractRouteCasualDirective") < wbReq.indexOf('await MKW_PresetTools.executeTool'), '策划必须在执行工具前检测闲聊标记并中止');
  const wbFinalize = read('src/modules/workbench/workbenchChatFinalize.js');
  assert.ok(wbFinalize.includes('selfCasualRoute') && wbFinalize.includes("routeKind = effectiveWbCasual ? 'casual' : 'work'"), '策划写入历史时应按自检结果更新气泡标签');
  const uiSrc = read('src/ui.js');
  assert.ok(uiSrc.includes('selfCasualRoute') && uiSrc.includes('escalatedToWork, selfCasualRoute'), '策划 UI 应把自检闲聊结果传入收尾');

  const diagSrc = read('src/modules/diag_assistant/autoDiag.js');
  assert.ok(diagSrc.includes("buildWorkRouteSelfCheckGuard({ dept: 'diag' })"), '质检应注入工作自检守卫');
  assert.ok(diagSrc.includes('selfCasualRoute') && diagSrc.includes("routeKind: (usedDiagCasualRoute || selfCasualRoute) ? 'casual' : 'work'"), '质检应支持自检闲聊标签');
  assert.ok(diagSrc.includes('!isCasualMode && !usedDiagCasualRoute && !selfCasualRoute && diagFloorDedupeKey'), '质检自检闲聊不得标记楼层已诊断');
  assert.ok(diagSrc.includes('!isCasualMode && !usedDiagCasualRoute && !selfCasualRoute) {'), '质检自检闲聊不得触发工作记忆压缩');
}

// 2.7.10：质检规则审计/自动应用/失败重试与红色失败胶囊
{
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const diagSrc = read('src/modules/diag_assistant/autoDiag.js');
  const diagUiSrc = read('src/modules/diag_assistant/autoDiagUi.js');
  const llmSrcNow = read('src/llmClient.js');
  assert.ok(!diagSrc.includes("if (Array.isArray(parsed.ruleCoverageMissing) && parsed.ruleCoverageMissing.length > 0) return false;"), '规则审计覆盖率不得再硬熔断自动应用');
  assert.ok(diagSrc.includes('isNonSettlementAuditEntry') && diagSrc.includes('规则白名单·只读参考（不入必审）'), '非结算条目应保留只读参考但不入必审清单');
  assert.ok(diagSrc.includes('isDiagTruncatedFinishReason') && diagSrc.includes('parsed._truncated'), '自动诊断应识别 finish_reason/未闭合 JSON 截断');
  assert.ok(diagSrc.includes('autoApplyFailed') && diagSrc.includes("MKW_AutoDiagPill.show('error', '诊断失败'"), '自动应用失败与二次失败应显示红色诊断失败胶囊');
  assert.ok(llmSrcNow.includes("finishReason: finishReason || 'stop'"), 'LLM returnFull 应返回 finishReason');
  assert.ok(diagUiSrc.includes('规则审计提示') && !diagUiSrc.includes('自动应用变量已暂停'), 'UI 应改为中性规则审计提示，不再宣称自动应用暂停');
  assert.equal(ADT.isNonSettlementAuditEntry('思维链（必开）'), true, '思维链应被识别为非结算条目');
  assert.equal(ADT.isNonSettlementAuditEntry('输出格式说明'), true, '输出格式说明应被识别为非结算条目');
  assert.equal(ADT.isNonSettlementAuditEntry('COT 规则'), true, 'COT 标题应被识别为非结算条目');
  assert.equal(ADT.isNonSettlementAuditEntry('[initvar]'), true, 'initvar 应被识别为非结算条目');
  assert.equal(ADT.isNonSettlementAuditEntry('变量更新规则'), false, '真实变量规则不得被误排除');
  assert.equal(ADT.isNonSettlementAuditEntry('变量更新说明'), false, '带变量语义的说明条目不得被误排除');
  assert.equal(ADT.isNonSettlementAuditEntry('结算规则指南'), false, '带规则语义的指南条目不得被误排除');
  assert.equal(ADT.isDiagTruncatedFinishReason('length'), true);
  assert.equal(ADT.isDiagTruncatedFinishReason('max_tokens'), true);
  assert.equal(ADT.isDiagTruncatedFinishReason('stop'), false);

  const validDiagJson = JSON.stringify({
    summary: '规则结算',
    ruleAudit: [{ rule: '好感度规则', status: 'applied', reason: '互动' }],
    variableOps: [{ op: 'delta', path: '好感度', value: 5, rule: '好感度规则', reason: '+5' }],
    messageFix: { needed: false, reason: '无异常', patches: [] },
    variableSuggestions: [],
    messageSuggestions: [],
  });
  const makeSender = (items) => async (cfg, moduleKey, messages, opts) => {
    const item = items.length > 1 ? items.shift() : items[0];
    if (item && item.__throw) throw item.__throw;
    const obj = { content: String(item?.content || ''), toolCalls: [], reasoning: '', finishReason: String(item?.finishReason || 'stop') };
    return opts && opts.returnFull ? obj : obj.content;
  };
  const setupAutoDiag = async ({ retryOnFail = true } = {}) => {
    loadShouldFail = false;
    await ADT.ensureSessionLoaded(false);
    ADT.getHistory().length = 0;
    ADT.setSettings({ masterEnabled: true, autoTrigger: true, skipAutoOnTextCard: true, enableMsgFix: true, enableVarFix: true, autoApply: true, retryOnFail });
    ctx.chat.length = 0;
    ctx.chat.push({ is_user: false, mes: '<p>测试楼层</p>', send_date: '2026-12-25 10:00', swipe_id: 0 });
    rawVars = { messageVars: { stat_data: { 好感度: 10, 金币: 20 } } };
    initialStatValue = { 好感度: 10, 金币: 20 };
    floorMsgVars.clear();
    lastPatchArg = null;
    diagSendCalls.length = 0;
    diagPillCalls.length = 0;
  };

  // 1) 第一次截断失败 -> 开关开 -> 第二次成功自动应用
  await setupAutoDiag({ retryOnFail: true });
  diagSendImpl = makeSender([
    { content: '{"summary":"被截断","variableOps":[{"op":"delta"', finishReason: 'length' },
    { content: validDiagJson, finishReason: 'stop' },
  ]);
  const resRetryOk = await ADT.runDiagnosisOnce({ isAuto: true, targetFloor: 0 });
  assert.equal(resRetryOk.ok, true, '第一次截断后第二次成功应返回成功');
  assert.equal(diagSendCalls.length, 2, '开关开启时第一次失败只允许再请求 1 次');
  assert.equal(lastPatchArg?.stat_data?.好感度, 15, '第二次成功后应自动应用变量');
  assert.equal(diagPillCalls.at(-1)?.state, 'success', '成功自动应用后胶囊为成功态');
  assert.equal(diagPillCalls.at(-1)?.text, '诊断完成 · 已应用');

  // 2) 两次都截断失败 -> 不再第三次、不自动应用、红色诊断失败
  await setupAutoDiag({ retryOnFail: true });
  diagSendImpl = makeSender([{ content: '{"summary":"截断失败"', finishReason: 'length' }]);
  const resTwiceFail = await ADT.runDiagnosisOnce({ isAuto: true, targetFloor: 0 });
  assert.equal(resTwiceFail.ok, false, '两次截断后应判定失败');
  assert.equal(diagSendCalls.length, 2, '第二次仍失败绝不尝试第三次');
  assert.equal(lastPatchArg, null, '失败时不得自动应用变量');
  assert.equal(diagPillCalls.at(-1)?.state, 'error', '失败胶囊应为红色 error 态');
  assert.equal(diagPillCalls.at(-1)?.text, '诊断失败', '失败胶囊文案应为诊断失败');
  const histFail = ADT.getHistory();
  assert.ok(String(histFail[histFail.length - 1]?.content || '').startsWith('诊断失败'), '失败记录应写入诊断失败消息');

  // 3) 开关关闭 -> 严格只请求 1 次
  await setupAutoDiag({ retryOnFail: false });
  diagSendImpl = makeSender([{ content: '{"summary":"截断失败"', finishReason: 'length' }]);
  const resNoRetry = await ADT.runDiagnosisOnce({ isAuto: true, targetFloor: 0 });
  assert.equal(resNoRetry.ok, false);
  assert.equal(diagSendCalls.length, 1, '重试开关关闭时只允许请求 1 次');
  assert.equal(lastPatchArg, null);
  assert.equal(diagPillCalls.at(-1)?.state, 'error');
  assert.equal(diagPillCalls.at(-1)?.text, '诊断失败');

  // 4) 超时与上游波动按开关重跑 1 次
  await setupAutoDiag({ retryOnFail: true });
  const timeoutErr = Object.assign(new Error('上游超时'), { name: 'TimeoutError' });
  diagSendImpl = makeSender([
    { __throw: timeoutErr },
    { content: validDiagJson, finishReason: 'stop' },
  ]);
  const resTimeoutRetry = await ADT.runDiagnosisOnce({ isAuto: true, targetFloor: 0 });
  assert.equal(resTimeoutRetry.ok, true, '第一次超时且开关开启应允许第二次成功');
  assert.equal(diagSendCalls.length, 2, '超时后应只重试一次');
  assert.equal(lastPatchArg?.stat_data?.好感度, 15, '第二次成功后仍自动应用');

  // 5) JSON 解析失败同样按开关重试，二次失败不应用
  await setupAutoDiag({ retryOnFail: true });
  diagSendImpl = makeSender([{ content: '这不是 JSON', finishReason: 'stop' }]);
  const resJsonFail = await ADT.runDiagnosisOnce({ isAuto: true, targetFloor: 0 });
  assert.equal(resJsonFail.ok, false);
  assert.equal(diagSendCalls.length, 2, 'JSON 解析失败开关开启应重试一次');
  assert.equal(lastPatchArg, null);
  assert.equal(diagPillCalls.at(-1)?.text, '诊断失败');
}

console.log('PASS 2.7.10 regression: audit filter + auto apply + truncation retry + failure pill');
