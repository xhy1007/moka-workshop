/**
 * 第一批 QA 修复专项回归测试（幕后工坊重构版）
 * 覆盖：清空缓存引用错误、世界书缓存 epoch/事件失效/逐书写入元信息/多书回滚、
 * 会话归档去重与回载、saveConfig 远端分组合并、闲聊并发发送锁、特征冲突 XSS 转义。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_PATH = path.join(ROOT, 'dist', 'moka-workshop.json');
const bundleObj = JSON.parse(fs.readFileSync(BUNDLE_PATH, 'utf8'));
const code = bundleObj.content;

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    console.log('  ✅ ' + name);
    passed++;
  } catch (err) {
    console.error('  ❌ ' + name + '\n     ' + (err?.stack || err));
    failures.push({ name, err });
    failed++;
  }
}

function createStrictIndexedDB() {
  const dbs = new Map();
  return {
    open(name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      setTimeout(() => {
        let state = dbs.get(name);
        const isNew = !state || state.version < version;
        if (!state) {
          state = { name, version, stores: new Map() };
          dbs.set(name, state);
        } else {
          state.version = Math.max(state.version, version);
        }
        const dbApi = {
          name,
          version: state.version,
          objectStoreNames: {
            contains: (s) => state.stores.has(s),
            get length() { return state.stores.size; },
          },
          createObjectStore(storeName, opts = {}) {
            if (!state.stores.has(storeName)) {
              state.stores.set(storeName, { keyPath: opts.keyPath || 'id', rows: new Map() });
            }
            return {};
          },
          transaction(storeName) {
            if (!state.stores.has(storeName)) {
              const err = new Error('IDBDatabase: store not found: ' + storeName);
              err.name = 'NotFoundError';
              throw err;
            }
            const store = state.stores.get(storeName);
            const tx = {
              oncomplete: null,
              onerror: null,
              error: null,
              objectStore() {
                return {
                  put(val) {
                    const k = val[store.keyPath];
                    store.rows.set(k, structuredClone(val));
                    const r = { onsuccess: null, onerror: null, result: k };
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                    return r;
                  },
                  get(k) {
                    const r = { onsuccess: null, onerror: null, result: store.rows.has(k) ? structuredClone(store.rows.get(k)) : undefined };
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                    return r;
                  },
                  getAll() {
                    const r = { onsuccess: null, onerror: null, result: Array.from(store.rows.values()).map((v) => structuredClone(v)) };
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                    return r;
                  },
                  delete(k) {
                    store.rows.delete(k);
                    const r = { onsuccess: null, onerror: null, result: undefined };
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                    return r;
                  },
                };
              },
            };
            return tx;
          },
          close() {},
          deleteDatabase(n) { dbs.delete(n); return { onsuccess: null, onerror: null, onblocked: null }; },
        };
        req.result = dbApi;
        if (isNew && typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        req.onsuccess?.({ target: req });
      }, 0);
      return req;
    },
    deleteDatabase(name) {
      dbs.delete(name);
      const req = { onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => req.onsuccess?.(), 0);
      return req;
    },
  };
}

function bootBundleSandbox(extraCtx = {}) {
  const lsStore = new Map();
  const localStorage = {
    getItem: (k) => (lsStore.has(String(k)) ? lsStore.get(String(k)) : null),
    setItem: (k, v) => { lsStore.set(String(k), String(v)); },
    removeItem: (k) => { lsStore.delete(String(k)); },
    clear: () => lsStore.clear(),
    get length() { return lsStore.size; },
    key: (i) => Array.from(lsStore.keys())[i] ?? null,
  };
  const noop = () => {};
  const fakeEl = () => ({
    id: '', className: '', innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, disabled: false,
    children: [],
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, getAttribute: () => null,
    appendChild: noop, remove: noop,
    addEventListener: noop, removeEventListener: noop,
    querySelector: () => null, querySelectorAll: () => [],
    getClientRects: () => [],
    tagName: 'DIV',
  });
  const doc = {
    readyState: 'complete',
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: fakeEl,
    addEventListener: noop,
    removeEventListener: noop,
  };
  const ctx = {
    console, Date, Math, JSON, Object, Array, Map, Set, RegExp, Error, Promise,
    Uint8Array, DataView, ArrayBuffer, TextDecoder, TextEncoder, Blob, Response, structuredClone,
    URL: globalThis.URL,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop, queueMicrotask,
    localStorage, sessionStorage: localStorage,
    indexedDB: createStrictIndexedDB(),
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000' },
    document: doc,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' }),
    SillyTavern: { getContext: () => ({ chat: [], characters: [], characterId: 0 }) },
    ...extraCtx,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.top = ctx;
  ctx.parent = ctx;
  vm.createContext(ctx);

  const probe = [
    'globalThis.__QA__ = {',
    '  saveConfig, loadConfig,',
    '  wipeAllWorkshopLocalData,',
    '  loadWorldbookData, saveWorldbookData, handleHostWorldbookUpdatedEvent, getLastWorldbookWriteMeta,',
    '  applyOperationsWithSnapshot, rollbackSnapshot,',
    '  _appendSessionArchive, saveCardChatSession, loadCardChatSession,',
    '  syncCardChatSession, prepareChatTurnStart, finishChatTurnUi,',
    '  getChatHistory: () => chatHistory,',
    '  setChatSessionLoaded: (v) => { chatSessionLoaded = Boolean(v); },',
    '  setActiveChatCardKey: (v) => { activeChatCardKey = String(v || \'\'); },',
    '  setChatTurnSending: (v) => { chatTurnSending = Boolean(v); },',
    '  getChatTurnSending: () => chatTurnSending,',
    '  setLoadCardChatSession: (fn) => { loadCardChatSession = fn; },',
    '  setSyncCardChatSession: (fn) => { syncCardChatSession = fn; },',
    '  hasWbCache: (n) => _wbDataCache.has(n),',
    '  getOriginMeta: () => _originBackupsMetaCache,',
    '  setOriginMeta: (v) => { _originBackupsMetaCache = v; },',
    '  getCloudCache: () => _cloudStateCache,',
    '  setCloudCache: (v) => { _cloudStateCache = v; },',
    '  getExternalKbEpoch: () => _externalKbEpoch,',
    '};',
  ].join('\n');
  const lastIdx = code.lastIndexOf('})();');
  assert.ok(lastIdx > 0);
  vm.runInContext(code.slice(0, lastIdx) + probe + code.slice(lastIdx), ctx, { filename: 'moka-workshop.json' });
  return { ctx, api: ctx.__QA__, localStorage };
}

function makeWbArray(uid, comment, content) {
  return [{ uid, name: comment, key: ['k'], content, enabled: true, position: 0, order: 100 }];
}

console.log('\n========== 第一批 QA 修复专项回归 ==========');

await check('QA-1: 清空本地数据不再 ReferenceError，并清空真实缓存引用', async () => {
  const { api } = bootBundleSandbox();
  api.setOriginMeta({ stale: 1 });
  api.setCloudCache({ stale: 1 });
  const epochBefore = api.getExternalKbEpoch();
  const res = await api.wipeAllWorkshopLocalData({ keepApi: true });
  assert.equal(res.ok, true);
  assert.equal(api.getOriginMeta(), null, '原始备份元数据缓存必须清空');
  assert.deepEqual(Object.keys(api.getCloudCache()), [], '云端轻状态缓存必须清空');
  assert.ok(api.getExternalKbEpoch() > epochBefore, '外部知识库 epoch 必须递增');
});

await check('QA-2: 世界书慢读不会覆盖新写入的缓存（epoch 守卫 + in-flight 复用）', async () => {
  const store = { Slow: makeWbArray(1, 'old', 'old-content') };
  let slowReadStarted = false;
  let release = null;
  const ctxExtras = {
    getWorldbook: (name) => {
      if (name === 'Slow' && !slowReadStarted) {
        slowReadStarted = true;
        return new Promise((resolve) => { release = () => resolve(JSON.parse(JSON.stringify(store[name] || []))); });
      }
      return Promise.resolve(JSON.parse(JSON.stringify(store[name] || [])));
    },
    getWorldbookNames: () => Object.keys(store),
    createOrReplaceWorldbook: async (name, entries) => { store[name] = JSON.parse(JSON.stringify(entries)); },
  };
  const { api } = bootBundleSandbox(ctxExtras);
  const slowP = api.loadWorldbookData('Slow');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(slowReadStarted, true, '慢读应已开始');
  await api.saveWorldbookData('Slow', { entries: { '1': { uid: 1, comment: 'new', key: ['k'], content: 'new-content' } } });
  release();
  const loaded = await slowP;
  assert.equal(loaded.entries['1'].content, 'new-content', '迟到的旧读结果不得覆盖新写入');
  const loaded2 = await api.loadWorldbookData('Slow');
  assert.equal(loaded2.entries['1'].content, 'new-content', '后续读取应命中新缓存');
});

await check('QA-3: 写入后的 WORLDINFO_UPDATED 空负载事件不再被 2 秒窗口吞掉', async () => {
  const store = { EventBook: makeWbArray(1, 'old', 'old-event') };
  const { api } = bootBundleSandbox({
    getWorldbook: (name) => Promise.resolve(JSON.parse(JSON.stringify(store[name] || []))),
    getWorldbookNames: () => Object.keys(store),
    createOrReplaceWorldbook: async (name, entries) => { store[name] = JSON.parse(JSON.stringify(entries)); },
  });
  await api.saveWorldbookData('EventBook', { entries: { '1': { uid: 1, comment: 'old', key: ['k'], content: 'old-event' } } });
  assert.equal(api.hasWbCache('EventBook'), true);
  store.EventBook = makeWbArray(1, 'ext', 'external-update');
  api.handleHostWorldbookUpdatedEvent('EventBook');
  assert.equal(api.hasWbCache('EventBook'), false, '事件必须立即失效缓存');
  const loaded = await api.loadWorldbookData('EventBook');
  assert.equal(loaded.entries['1'].content, 'external-update', '失效后应读到外部新内容');
});

await check('QA-4: 逐书写入元信息不被其他书目的写入/失败重置', async () => {
  const store = { A: makeWbArray(1, 'a', 'a'), B: makeWbArray(1, 'b', 'b') };
  const { api } = bootBundleSandbox({
    getWorldbook: (name) => Promise.resolve(JSON.parse(JSON.stringify(store[name] || []))),
    getWorldbookNames: () => Object.keys(store),
    createOrReplaceWorldbook: async (name, entries) => {
      if (name === 'B') throw new Error('B write failed');
      store[name] = JSON.parse(JSON.stringify(entries));
    },
  });
  await api.saveWorldbookData('A', { entries: { '1': { uid: 1, comment: 'a2', key: ['k'], content: 'a2' } } });
  const metaA = api.getLastWorldbookWriteMeta('A');
  assert.equal(metaA.hostManaged, true);
  assert.equal(metaA.editorHandledByHost, true);
  await assert.rejects(() => api.saveWorldbookData('B', { entries: { '1': { uid: 1, comment: 'b2', key: ['k'], content: 'b2' } } }));
  const metaAAfterFail = api.getLastWorldbookWriteMeta('A');
  assert.equal(metaAAfterFail.hostManaged, true, 'A 的元信息不得被 B 的失败写入重置');
  assert.equal(metaAAfterFail.editorHandledByHost, true);
});

await check('QA-5: 多世界书写入中途失败时自动回滚已写书目', async () => {
  let failB = true;
  const store = {
    A: makeWbArray(1, 'oldA', 'oldA'),
    B: makeWbArray(1, 'oldB', 'oldB'),
  };
  const { api } = bootBundleSandbox({
    getWorldbook: (name) => Promise.resolve(JSON.parse(JSON.stringify(store[name] || []))),
    getWorldbookNames: () => Object.keys(store),
    createOrReplaceWorldbook: async (name, entries) => {
      if (name === 'B' && failB) throw new Error('disk full on B');
      store[name] = JSON.parse(JSON.stringify(entries));
    },
  });
  const ops = [
    { book: 'A', action: 'update', uid: 1, comment: 'newA', content: 'newA' },
    { book: 'B', action: 'update', uid: 1, comment: 'newB', content: 'newB' },
  ];
  await assert.rejects(() => api.applyOperationsWithSnapshot(ops, {}, 'QA rollback'));
  assert.equal(store.A?.[0]?.content, 'oldA', 'A 必须回滚到旧内容');
  assert.equal(store.B?.[0]?.content, 'oldB', 'B 未写入应保持旧内容');
});

await check('QA-6: 归档不重复追加，且会话读取返回 archivedHistory 供 UI 合并', async () => {
  const { api } = bootBundleSandbox();
  const msgs = [];
  for (let i = 0; i < 90; i++) {
    msgs.push({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'msg-' + i, ts: 1000 + i });
  }
  await api.saveCardChatSession('cardA', msgs, 'sum');
  await new Promise((r) => setTimeout(r, 20));
  const loaded1 = await api.loadCardChatSession('cardA');
  assert.equal(loaded1.history.length, 60, '主会话应保留最近 60 条');
  assert.equal(loaded1.archivedHistory.length, 30, '最早 30 条应进入归档');
  assert.equal(loaded1.archivedHistory[0].content, 'msg-0', '归档应按 oldest-first 保存');
  await api.saveCardChatSession('cardA', msgs, 'sum');
  await new Promise((r) => setTimeout(r, 20));
  const loaded2 = await api.loadCardChatSession('cardA');
  assert.equal(loaded2.archivedHistory.length, 30, '重复保存不得追加重复归档');

  const { api: api2 } = bootBundleSandbox();
  api2.setChatSessionLoaded(false);
  api2.setActiveChatCardKey('');
  api2.setLoadCardChatSession(async () => ({
    history: loaded2.history,
    archivedHistory: loaded2.archivedHistory,
    summary: loaded2.summary,
  }));
  await api2.syncCardChatSession(null, { skipRender: true });
  const merged = api2.getChatHistory();
  assert.equal(merged.length, 90, 'UI 会话应合并归档 + 主历史');
  assert.equal(merged[0].content, 'msg-0', '合并后应能回看到第 1 条消息');
  assert.equal(merged[89].content, 'msg-89');
});

await check('QA-7: saveConfig 合并远端配置分组，保留远端主题同时保存本地通道', async () => {
  const ext = {
    _syncSchema: 2,
    _deviceId: 'dev_remote',
    _updatedAt: 2000,
    cfgMeta: { updatedAt: 2000, fieldTimestamps: { ui: 2000 } },
    cfg: { ui: { theme: 'dark' } },
    cloudState: {},
  };
  const stCtx = {
    extensionSettings: { 'st-waneng-assistant': ext },
    saveSettingsDebounced: () => {},
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
  };
  const { api } = bootBundleSandbox({
    SillyTavern: { getContext: () => stCtx },
  });
  const localCfg = api.loadConfig();
  localCfg.ui = { ...(localCfg.ui || {}), theme: 'auto' };
  localCfg.activeEndpointId = 'ep_phone';
  localCfg.endpoints = [{ id: 'ep_phone', name: '手机通道', baseUrl: 'https://phone.example/v1', model: 'gpt-4o-mini', apiKey: 'sk-phone' }];
  localCfg._updatedAt = 3000;
  localCfg._fieldTimestamps = { endpoints: 3000 };
  api.saveConfig(localCfg, { sync: false });
  const saved = stCtx.extensionSettings['st-waneng-assistant'];
  assert.equal(saved.cfg.ui?.theme, 'dark', '远端较新的 ui 分组必须保留');
  assert.equal(saved.cfg.activeEndpointId, 'ep_phone', '本地较新的通道分组必须保存');
  assert.equal(saved.cfg.endpoints?.[0]?.id, 'ep_phone');
});

await check('QA-8: 同一轮并发发送只允许一个回合进入（同步加锁 + 异常释放）', async () => {
  const { api } = bootBundleSandbox();
  api.setChatSessionLoaded(false);
  let releaseSync;
  api.setSyncCardChatSession(() => new Promise((resolve) => { releaseSync = resolve; }));
  const p1 = api.prepareChatTurnStart(null, 'hello', { reuseUserIdx: 0 });
  const p2 = api.prepareChatTurnStart(null, 'hello', { reuseUserIdx: 0 });
  const r2 = await p2;
  assert.equal(r2, null, '第二次并发发送必须被直接拒绝');
  assert.equal(api.getChatTurnSending(), true, '首个回合进行中时锁必须保持');
  releaseSync();
  await assert.rejects(() => p1);
  assert.equal(api.getChatTurnSending(), false, '异常退出后锁必须释放');
  api.setChatTurnSending(true);
  api.finishChatTurnUi({ reqAbortCtrl: null, sendBtn: { disabled: true }, diagBtn: null, stopBtn: { style: {} }, statusEl: null });
  assert.equal(api.getChatTurnSending(), false, 'finishChatTurnUi 必须释放锁');
});

await check('QA-9: 特征存疑文本在统筹面板中经过 HTML 转义', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchTaopiPanels.js'), 'utf8');
  assert.ok(src.includes("esc(op._traitConflicts.join('/'))"), '特征冲突文本必须使用 esc 转义');
  assert.equal(src.includes("${op._traitConflicts.join('/')}"), false, '不得保留未转义的特征冲突插值');
});

console.log('\n========== 第一批 QA 修复回归汇总: ' + passed + ' 通过 / ' + failed + ' 失败 ==========\n');
if (failed > 0) {
  for (const f of failures) console.error(f.name, '\n', f.err);
  process.exit(1);
}
