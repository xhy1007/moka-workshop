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
assert.match(constantsSrc, /EXT_VERSION\s*=\s*'2\.4\.4'/);
const builtJs = fs.readFileSync(path.join(ROOT, 'dist/backstage-workshop-2.4.4.js'), 'utf8');
assert.ok(builtJs.split('\n')[1].includes('幕后工坊 2.4.4'), '构建产物头部版本必须为 2.4.4');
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

console.log('PASS 2.4.4 regression: 2.4.0 fixes + 2.4.1 features + native extension entry + album perf');
