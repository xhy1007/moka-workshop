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
assert.match(constantsSrc, /EXT_VERSION\s*=\s*'2\.4\.6'/);
const builtJs = fs.readFileSync(path.join(ROOT, 'dist/backstage-workshop-2.4.6.js'), 'utf8');
assert.ok(builtJs.split('\n')[1].includes('幕后工坊 2.4.6'), '构建产物头部版本必须为 2.4.6');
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
  assert.equal(ADT.canAutoApplyVariableFix({ isAuto: true, settings: { autoApply: true }, parsed: { ...autoParsed, ruleCoverageMissing: ['漏规则'] } }), false, '规则审计缺项时不得自动应用变量');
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
  assert.ok(autoDiagUiSrc.includes('ruleAudit') && autoDiagUiSrc.includes('规则审计未覆盖'), '质检卡片应展示规则审计和缺项警告');
  assert.ok(!uiHelpersSrc.includes('body.length > 16000 ? body.slice(0, 16000)'), '文件篮抽屉不得再按 16k 截断');
  assert.ok(!uiHelpersSrc.includes('activeFiles.slice(0, 12)'), '文件篮抽屉不得只统计前 12 份');
  assert.ok(lorebookSrc.indexOf('../../../../scripts/world-info.js') >= 0
    && lorebookSrc.indexOf('../../../../scripts/world-info.js') < lorebookSrc.indexOf('../../../world-info.js'), '世界书探测应优先 scripts/world-info.js');
}

console.log('PASS 2.4.6 regression: sourceFromFile + QA rules/coverage/status + budget key + existing regressions');
