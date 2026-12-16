// 重构基线契约审计：冻结旧数据兼容、提示词、世界书写入/回滚与存储协议的行为基线。
// 后续结构重构（拆模块/抽公共层）必须保持本测试通过；只有确认是有意行为变更时才允许更新 golden fixture。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
const BUNDLE_JS = path.join(ROOT, 'dist', 'moka-workshop.js');
const FIXTURE = path.join(ROOT, 'tests', 'golden', 'refactor-baseline.json');
const UPDATE_FIXTURE = process.argv.includes('--update');

const pkg = JSON.parse(fs.readFileSync(BUNDLE_JSON, 'utf8'));
const jsCode = fs.readFileSync(BUNDLE_JS, 'utf8');
assert.equal(pkg.id, 'st-waneng-assistant-137', '脚本 id 必须保持稳定');
assert.ok(/^幕后工坊/.test(String(pkg.name || '')), '脚本名称前缀必须保持幕后工坊');
assert.ok(!jsCode.includes('\u0000'), '产物不得含 NUL');
assert.ok(!/\(\?<[=!]/.test(jsCode), '产物不得含后行断言');

const sha = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
function canonical(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(canonical);
  const out = {};
  for (const k of Object.keys(v).sort()) {
    if (v[k] === undefined) continue;
    out[k] = canonical(v[k]);
  }
  return out;
}
const hashValue = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(canonical(v));
  return { length: s.length, sha256: sha(s) };
};

class MockClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  toggle(c, force) {
    if (force === true) { this.set.add(c); return true; }
    if (force === false) { this.set.delete(c); return false; }
    if (this.set.has(c)) { this.set.delete(c); return false; }
    this.set.add(c); return true;
  }
  contains(c) { return this.set.has(c); }
}
class El {
  constructor(tag, doc) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this._id = '';
    this._className = '';
    this.classList = new MockClassList(this);
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.listeners = new Map();
    this._innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 200;
    this.clientHeight = 200;
    this.attributes = new Map();
  }
  get id() { return this._id; }
  set id(v) { this._id = String(v); }
  get className() { return this._className; }
  set className(v) { this._className = String(v); this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) { this.children.splice(i, 1); c.parentNode = null; } return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = this.children.indexOf(ref); if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c); c.parentNode = this; return c; }
  replaceChildren(...nodes) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; nodes.forEach((n) => this.appendChild(n)); }
  replaceWith(...nodes) { const p = this.parentNode; if (!p) return; const i = p.children.indexOf(this); if (i < 0) return; p.children.splice(i, 1, ...nodes); nodes.forEach((n) => { n.parentNode = p; }); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get childNodes() { return this.children; }
  get childElementCount() { return this.children.length; }
  addEventListener(ev, fn) { if (!this.listeners.has(ev)) this.listeners.set(ev, []); this.listeners.get(ev).push(fn); }
  removeEventListener() {}
  dispatchEvent(ev) { for (const fn of (this.listeners.get(ev?.type || ev) || [])) fn(ev); }
  click() { this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} }); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') this.id = v; if (k === 'class') this.className = v; }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  removeAttribute(k) { this.attributes.delete(k); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  closest() { return null; }
  contains() { return false; }
}
const mockDoc = {
  readyState: 'complete',
  hidden: false,
  head: null, body: null, documentElement: null, defaultView: null,
  createElement(tag) { return new El(tag, mockDoc); },
  createDocumentFragment() { const f = new El('#DOCUMENT-FRAGMENT', mockDoc); f.nodeType = 11; return f; },
  getElementById() { return null; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  addEventListener() {},
  removeEventListener() {},
};
mockDoc.documentElement = new El('html', mockDoc);
mockDoc.head = new El('head', mockDoc);
mockDoc.body = new El('body', mockDoc);
mockDoc.documentElement.appendChild(mockDoc.head);
mockDoc.documentElement.appendChild(mockDoc.body);

const lsStore = new Map();
const localStorageMock = {
  getItem: (k) => lsStore.get(k) ?? null,
  setItem: (k, v) => lsStore.set(k, String(v)),
  removeItem: (k) => lsStore.delete(k),
};
const kvMap = new Map();
const idbStores = new Map([['local', new Map([['kv_config', kvMap]])]]);
const mockIndexedDB = {
  open() {
    if (!idbStores.has('local')) idbStores.set('local', new Map());
    const stores = idbStores.get('local');
    if (!stores.has('kv_config')) stores.set('kv_config', new Map());
    const db = {
      close() {},
      objectStoreNames: { contains: (n) => stores.has(n) },
      createObjectStore: (n) => { if (!stores.has(n)) stores.set(n, new Map()); return {}; },
      transaction(names) {
        const tx = {
          oncomplete: null, onerror: null, onabort: null,
          objectStore(n) {
            if (!stores.has(n)) stores.set(n, new Map());
            const m = stores.get(n);
            const makeReq = (res) => {
              const req = { result: res, onsuccess: null, onerror: null };
              queueMicrotask(() => { req.onsuccess?.({ target: req }); });
              return req;
            };
            return {
              get: (k) => makeReq(m.get(k)),
              put: (v, k) => {
                m.set(k ?? v?.id ?? v?.key ?? String(m.size), v);
                const req = { result: v, onsuccess: null, onerror: null };
                queueMicrotask(() => { req.onsuccess?.({ target: req }); tx.oncomplete?.(); });
                return req;
              },
              delete: (k) => {
                m.delete(k);
                const req = { result: undefined, onsuccess: null, onerror: null };
                queueMicrotask(() => { req.onsuccess?.({ target: req }); tx.oncomplete?.(); });
                return req;
              },
              getAll: () => makeReq(Array.from(m.values())),
              clear: () => { m.clear(); return makeReq(undefined); },
            };
          },
        };
        return tx;
      },
    };
    const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => { req.onupgradeneeded?.({ target: req }); req.onsuccess?.({ target: req }); });
    return req;
  },
};

// 旧版本配置/旧存储记录样本：用于验证覆盖升级后旧数据仍可读取
lsStore.set('st_tongren_taopi_cfg_v1', JSON.stringify({
  workMode: 'card_mod',
  activeEndpointId: 'ep_legacy',
  endpoints: [{ id: 'ep_legacy', name: '旧版接口', baseUrl: 'https://legacy.invalid/v1', model: 'legacy-model', apiKey: 'sk-test', maxTokens: 65536, stream: false }],
}));
const legacyCardHist = [
  { id: 'lc1', role: 'user', content: '旧版用户消息', timestamp: 1000 },
  { id: 'lc2', role: 'assistant', content: '旧版回复消息', timestamp: 2000 },
];
lsStore.set('st_moka_chat_last_v1::legacy_card', JSON.stringify({ history: legacyCardHist, summary: '旧版策划摘要', updatedAt: 100 }));
lsStore.set('st_moka_diag_last_v1::legacy_diag', JSON.stringify({ history: [{ id: 'ld1', role: 'assistant', content: '旧版质检回复', timestamp: 3000 }], summary: '旧版质检摘要', updatedAt: 100 }));
lsStore.set('st_moka_scoped_card_mod_v1::legacy_scope', JSON.stringify({ history: [{ id: 'ls1', role: 'assistant', content: '旧版范围会话', timestamp: 4000 }], summary: '旧版范围摘要', updatedAt: 100 }));
kvMap.set('chat_session::legacy_idb_card', { key: 'chat_session::legacy_idb_card', value: { history: legacyCardHist, summary: '旧IDB策划摘要', updatedAt: 50 } });
kvMap.set('diag_session::legacy_idb_diag', { key: 'diag_session::legacy_idb_diag', value: { history: [{ id: 'lid1', role: 'assistant', content: '旧IDB质检回复', timestamp: 3100 }], summary: '旧IDB质检摘要', updatedAt: 50 } });
kvMap.set('scoped_session::card_mod::legacy_idb_scope', { key: 'scoped_session::card_mod::legacy_idb_scope', value: { history: [{ id: 'lis1', role: 'assistant', content: '旧IDB范围会话', timestamp: 4100 }], summary: '旧IDB范围摘要', updatedAt: 50 } });

const mockBooks = {
  '测试世界书': [
    { uid: 101, comment: '生命规则', key: ['生命'], content: '受伤扣hp', disable: false, order: 100, position: 0 },
    { uid: 102, comment: '核心世界铁则', key: ['铁则'], content: '境界体系规则', disable: false, constant: true, order: 90, position: 1 },
  ],
};
const hostStats = { writes: [] };
const persistentCtx = {
  characters: [{ name: '测试角色', avatar: 'test.png', description: '测试设定', personality: '冷静', scenario: '测试场景', first_mes: '你好', mes_example: '', data: { name: '测试角色', description: '测试设定', personality: '冷静', scenario: '测试场景', first_mes: '你好', alternate_greetings: ['备用开场白'], extensions: { world: '测试世界书', regex_scripts: [], tavern_helper: { scripts: [] } } } }],
  characterId: 0,
  chat: [{ name: '测试角色', is_user: false, mes: '你好', message: '你好' }],
  chatId: 'chat_test_001',
  name1: '玩家', name2: '测试角色',
  chatCompletionSettings: { preset_name: '默认预设', prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'You are a roleplay narrator.', enabled: true }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }] },
  extensionSettings: { regex: [], tavern_helper: { scripts: [] } },
  chatMetadata: { variables: { hp: 100 } },
  getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
  saveSettingsDebounced() {},
  saveMetadataDebounced() {},
  eventSource: (() => { const m = new Map(); return { on(e, f) { if (!m.has(e)) m.set(e, []); m.get(e).push(f); }, off() {}, removeListener() {}, emit(e, ...a) { for (const f of (m.get(e) || [])) f(...a); } }; })(),
  event_types: {},
  getPresetManager: () => null,
};
const sandboxErrors = [];
const sandbox = {
  console: { log() {}, info() {}, warn() {}, error: (...a) => { sandboxErrors.push(a.map(String).join(' ')); } },
  document: mockDoc,
  window: null, self: null, top: null, parent: null, globalThis: null,
  localStorage: localStorageMock,
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  indexedDB: mockIndexedDB,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
  requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
  requestIdleCallback: (fn) => setTimeout(() => fn({ timeRemaining: () => 0 }), 0), cancelIdleCallback: clearTimeout,
  performance: { now: () => 1700000000000 },
  structuredClone, URL, Blob, TextEncoder, TextDecoder, AbortController, AbortSignal, ReadableStream,
  CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
  Event: class { constructor(t) { this.type = t; } },
  navigator: { clipboard: { writeText: async () => {} }, userAgent: 'test' },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  MutationObserver: class { observe() {} disconnect() {} },
  ResizeObserver: class { observe() {} disconnect() {} },
  fetch: async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) }),
  __MKW_TEST_MODE__: true,
  SillyTavern: { getContext: () => persistentCtx },
  TavernHelper: {
    getWorldbookNames: () => Object.keys(mockBooks),
    getWorldbook: async (name) => structuredClone(mockBooks[name] || []),
    createOrReplaceWorldbook: async (name, entries, opts) => {
      hostStats.writes.push({ api: 'createOrReplaceWorldbook', name, entries: Array.isArray(entries) ? entries.length : 0, render: opts?.render || '' });
      mockBooks[name] = structuredClone(entries);
    },
    replaceWorldbook: async (name, entries) => { hostStats.writes.push({ api: 'replaceWorldbook', name, entries: Array.isArray(entries) ? entries.length : 0 }); mockBooks[name] = structuredClone(entries); },
    createWorldbook: async (name, entries = []) => { hostStats.writes.push({ api: 'createWorldbook', name, entries: Array.isArray(entries) ? entries.length : 0 }); mockBooks[name] = structuredClone(entries); },
    getCharWorldbookNames: () => ({ primary: '测试世界书', additional: [] }),
    getCharData: () => ({ name: '测试角色', description: '测试设定' }),
    getChatMessages: () => [{ message_id: 0, message: '你好', name: '测试角色', role: 'assistant' }],
    getLastMessageId: () => 0,
    getVariables: () => ({ hp: 100 }),
    getPresetNames: () => ['默认预设'],
    getPreset: () => ({ name: '默认预设', prompts: [{ id: 'main', name: 'Main Prompt', role: 'system', content: 'You are a roleplay narrator.', enabled: true }] }),
  },
  EjsTemplate: { evalTemplate: async (t) => t },
};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox; sandbox.parent = sandbox; sandbox.globalThis = sandbox;
mockDoc.defaultView = sandbox;

const PROBE = [
  '  Math.random = () => 0.424242;',
  '  globalThis.__MKW_PROBE__ = {',
  '    loadConfig, saveConfig, loadCardChatSession, saveCardChatSession, loadDiagChatSession, saveDiagChatSession,',
  '    loadScopedChatSession, saveScopedChatSession,',
  '    applyOperationsWithSnapshot, rollbackSnapshot, loadWorldbookData, listWorldbookNames, getLastWorldbookWriteMeta,',
  '    DEFAULT_CARDMOD_NORMAL_WORKFLOW, DEFAULT_CARDMOD_EXPERT_WORKFLOW, DEFAULT_CARDMOD_NORMAL_TEMPLATE, DEFAULT_CARDMOD_EXPERT_TEMPLATE, EXPERT_PROTOCOL_PROMPT,',
  '    jbBridge, jbBuildMessages, buildCasualSystemPrompt, stripAiThinkingAndWrappers, cleanAssistantDisplayText, parseOperationsFromReply,',
  '    validateCardOperations, validateGlobalOperations, MKW_PresetAi, MKW_Personas, collectFullContext,',
  '    resolveModuleRoute, normalizeModuleRouting, clearApiDiagLogs, getApiDiagLogs, getLiveCfg: () => cfg',
  '  };',
].join('\n');
const lastIdx = jsCode.lastIndexOf('})();');
assert.ok(lastIdx > 0, 'bundle IIFE 结尾必须存在');
vm.runInNewContext(jsCode.slice(0, lastIdx) + PROBE + jsCode.slice(lastIdx), sandbox, { filename: 'moka-workshop-dev.js' });
const api = sandbox.__MKW_PROBE__;
assert.ok(api, '基线探针必须成功挂载');

function makeMsgs(n, prefix) {
  return Array.from({ length: n }, (_, i) => ({
    id: prefix + '_' + i,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: '内容' + i + ' 用于存储基线验证',
    timestamp: 1700000000000 + i,
  }));
}
const results = {};
const errors = [];

// 1) 旧配置和旧格式记录兼容
try {
  const cfg = api.loadConfig();
  const legacyCard = await api.loadCardChatSession('legacy_card');
  const legacyScoped = await api.loadScopedChatSession('card_mod', 'legacy_scope');
  const legacyDiag = await api.loadDiagChatSession('legacy_diag');
  const legacyIdbCard = await api.loadCardChatSession('legacy_idb_card');
  const legacyIdbScoped = await api.loadScopedChatSession('card_mod', 'legacy_idb_scope');
  const legacyIdbDiag = await api.loadDiagChatSession('legacy_idb_diag');
  results.legacy = hashValue({
    config: {
      activeEndpointId: cfg.activeEndpointId,
      workMode: cfg.workMode,
      legacyEndpoint: (cfg.endpoints || []).find((e) => e.id === 'ep_legacy') || null,
    },
    cardLs: { history: legacyCard.history, summary: legacyCard.summary, archivedHistory: legacyCard.archivedHistory },
    scopedLs: { history: legacyScoped.history, summary: legacyScoped.summary, archivedHistory: legacyScoped.archivedHistory },
    diagLs: { history: legacyDiag.history, summary: legacyDiag.summary, archivedHistory: legacyDiag.archivedHistory },
    cardIdb: { history: legacyIdbCard.history, summary: legacyIdbCard.summary, archivedHistory: legacyIdbCard.archivedHistory },
    scopedIdb: { history: legacyIdbScoped.history, summary: legacyIdbScoped.summary, archivedHistory: legacyIdbScoped.archivedHistory },
    diagIdb: { history: legacyIdbDiag.history, summary: legacyIdbDiag.summary, archivedHistory: legacyIdbDiag.archivedHistory },
  });
  assert.equal(legacyCard.history.length, 2);
  assert.equal(legacyCard.summary, '旧版策划摘要');
  assert.deepEqual([...legacyCard.archivedHistory], []);
  assert.equal(legacyScoped.summary, '旧版范围摘要');
  assert.equal(legacyDiag.summary, '旧版质检摘要');
  assert.equal(legacyIdbCard.summary, '旧IDB策划摘要');
  assert.equal(legacyIdbScoped.summary, '旧IDB范围摘要');
  assert.equal(legacyIdbDiag.summary, '旧IDB质检摘要');
  assert.equal(cfg.activeEndpointId, 'ep_legacy');
} catch (err) { errors.push('legacyStorage: ' + (err?.stack || err)); }

// 2) 存储协议：上限、归档、localStorage 兜底与清空
try {
  const cardMsgs = makeMsgs(150, 'card');
  await api.saveCardChatSession('cap_card', cardMsgs, '卡片摘要');
  const card1 = await api.loadCardChatSession('cap_card');
  const lsCard1 = JSON.parse(lsStore.get('st_moka_chat_last_v1::cap_card') || '{}');
  const cardLsBefore = lsCard1.history?.length;
  await api.saveCardChatSession('cap_card', card1.history, '卡片摘要');
  const card2 = await api.loadCardChatSession('cap_card');
  await api.saveCardChatSession('cap_card', [...card1.history, { id: 'card_new', role: 'user', content: '新消息', timestamp: 1700000009999 }], '卡片摘要');
  const card3 = await api.loadCardChatSession('cap_card');

  const scopedMsgs = makeMsgs(150, 'scope');
  await api.saveScopedChatSession('preset_chat', 'cap_scope', scopedMsgs, '范围摘要');
  const s1 = await api.loadScopedChatSession('preset_chat', 'cap_scope');
  const lsScoped = JSON.parse(lsStore.get('st_moka_scoped_preset_chat_v1::cap_scope') || '{}');
  const scopedLsBefore = lsScoped.history?.length;
  await api.saveScopedChatSession('preset_chat', 'cap_scope', s1.history, '范围摘要');
  const s2 = await api.loadScopedChatSession('preset_chat', 'cap_scope');
  await api.saveScopedChatSession('preset_chat', 'cap_scope', [...s1.history, { id: 'scope_new', role: 'user', content: '新消息', timestamp: 1700000009999 }], '范围摘要');
  const s3 = await api.loadScopedChatSession('preset_chat', 'cap_scope');

  const diagMsgs = makeMsgs(150, 'diag');
  await api.saveDiagChatSession('cap_diag', diagMsgs, '质检摘要');
  const d1 = await api.loadDiagChatSession('cap_diag');

  await api.saveScopedChatSession('preset_chat', 'cap_clear', [], '');
  const cleared = await api.loadScopedChatSession('preset_chat', 'cap_clear');

  const rich = [{
    id: 'rich1', role: 'assistant', content: '保留字段往返', rawReply: 'raw', isError: false,
    archivedInSummary: false, isMemNotice: false, memNoticeType: '', targetPersonaId: '', _isPureChat: false, routeKind: 'work',
    ts: 123456, timestamp: 123456, parsedOps: { summary: '测试', operations: [] }, appliedSnapshot: { id: 'snapA', globalSnapshotId: 'g1' },
    speaker: { mode: 'persona', id: 'p1', name: '苏砚' }, targetBook: '测试世界书',
    attachments: [{ name: 'a.txt', kind: 'text', kbStr: '1KB' }],
  }];
  await api.saveCardChatSession('rich_card', rich, '富字段摘要');
  const richLoaded = await api.loadCardChatSession('rich_card');

  results.storage = hashValue({
    card: { hist: card1.history.length, arch: card1.archivedHistory.length, oldestArch: card1.archivedHistory[0]?.id || '', noDropArch: card2.archivedHistory.length, oneDropArch: card3.archivedHistory.length, lsFallback: cardLsBefore ?? -1 },
    scoped: { hist: s1.history.length, arch: s1.archivedHistory.length, oldestArch: s1.archivedHistory[0]?.id || '', noDropArch: s2.archivedHistory.length, oneDropArch: s3.archivedHistory.length, lsFallback: scopedLsBefore ?? -1 },
    diag: { hist: d1.history.length, arch: d1.archivedHistory.length, oldestArch: d1.archivedHistory[0]?.id || '' },
    clear: { hist: cleared.history.length, arch: cleared.archivedHistory.length },
    rich: richLoaded.history,
  });
  assert.equal(card1.history.length, 60);
  assert.equal(card1.archivedHistory.length, 90);
  assert.equal(card2.archivedHistory.length, 90);
  assert.equal(card3.archivedHistory.length, 91);
  assert.equal(cardLsBefore, 24);
  assert.equal(s1.history.length, 120);
  assert.equal(s1.archivedHistory.length, 30);
  assert.equal(s2.archivedHistory.length, 30);
  assert.equal(s3.archivedHistory.length, 31);
  assert.equal(scopedLsBefore, 24);
  assert.equal(d1.history.length, 60);
  assert.equal(d1.archivedHistory.length, 90);
  assert.equal(cleared.history.length, 0);
  assert.equal(cleared.archivedHistory.length, 0);
} catch (err) { errors.push('storage: ' + (err?.stack || err)); }

// 3) 提示词黄金基线
try {
  const cfg = api.loadConfig();
  const promptMap = {
    cardmodNormalWorkflow: api.DEFAULT_CARDMOD_NORMAL_WORKFLOW,
    cardmodExpertWorkflow: api.DEFAULT_CARDMOD_EXPERT_WORKFLOW,
    cardmodNormalTemplate: api.DEFAULT_CARDMOD_NORMAL_TEMPLATE,
    cardmodExpertTemplate: api.DEFAULT_CARDMOD_EXPERT_TEMPLATE,
    expertProtocolPrompt: api.EXPERT_PROTOCOL_PROMPT,
    casualPresetPrompt: api.buildCasualSystemPrompt({ dept: 'preset', staticPersonaBlock: '测试人设块', summary: '测试摘要' }),
    casualChatPrompt: api.buildCasualSystemPrompt({ dept: 'chat', staticPersonaBlock: '策划人设块', summary: '' }),
    jbBridgeCardText: api.jbBridge('card_mod', 'text'),
    jbBridgePresetTool: api.jbBridge('preset', 'tool'),
    jbBuildMessagesPreset: api.jbBuildMessages('preset', 'preset'),
    jbBuildMessagesCardMod: api.jbBuildMessages('card_mod', 'card_mod'),
  };
  results.prompts = {};
  for (const [k, v] of Object.entries(promptMap)) {
    assert.ok(v !== undefined && v !== null && String(v).length > 0, '提示词基线不能为空: ' + k);
    results.prompts[k] = hashValue(typeof v === 'string' ? v : v);
  }
  results.routing = hashValue({
    routePreset: api.resolveModuleRoute(cfg, 'preset'),
    routeChat: api.resolveModuleRoute(cfg, 'card_mod'),
    normalized: api.normalizeModuleRouting(cfg.moduleRouting || {}),
  });
} catch (err) { errors.push('prompts: ' + (err?.stack || err)); }

// 4) 上下文提示词与文本清洗基线
try {
  const cfg = api.loadConfig();
  const ctxCfg = {
    ...cfg,
    workMode: 'card_mod',
    context: {
      includeCharCard: true,
      includeSourceBooks: true,
      worldbookSelections: { '测试世界书': { all: true, uids: [] } },
      floorMode: 'none',
    },
    ui: { ...(cfg.ui || {}), targetBookOverride: '' },
  };
  const ctx = await api.collectFullContext(ctxCfg);
  assert.ok(typeof ctx.text === 'string' && ctx.text.length === ctx.totalChars, 'collectFullContext 正文必须完整');
  assert.equal(Object.prototype.propertyIsEnumerable.call(ctx, 'text'), false, 'collectFullContext.text 应为非枚举大字段');
  results.context = hashValue({
    targetBook: ctx.targetBook,
    targetExists: ctx.targetExists,
    loadedSourceBooks: ctx.loadedSourceBooks,
    totalEnabledEntries: ctx.totalEnabledEntries,
    scannedSourceEntriesCount: ctx.scannedSourceEntriesCount,
    sourceEntryNames: ctx.sourceEntryNames,
    sourceEntries: ctx.sourceEntries,
    existingTargetNames: ctx.existingTargetNames,
    floorData: ctx.floorData,
    text: ctx.text,
    totalChars: ctx.totalChars,
  });
  const rawSamples = [
    '<think>思考过程</think>最终答案',
    '说明文本\n\n\n\n下一段',
    '输出中有\u0000空字节',
  ];
  const fence = String.fromCharCode(96).repeat(3);
  results.text = {
    strip: rawSamples.map((s) => hashValue(api.stripAiThinkingAndWrappers(s))),
    clean: rawSamples.map((s) => hashValue(api.cleanAssistantDisplayText(s, () => true))),
    parseOps: hashValue(api.parseOperationsFromReply('已处理\n' + fence + 'json\n{"summary":"测试","operations":[{"action":"update","book":"测试世界书","uid":101,"content":"x"}]}\n' + fence)),
  };
} catch (err) { errors.push('context: ' + (err?.stack || err)); }

// 5) 世界书写入/回滚黄金基线
try {
  hostStats.writes.length = 0;
  const ops = [
    { book: '测试世界书', action: 'update', uid: 101, comment: '生命规则', key: ['生命', '血量'], content: '受伤扣hp_v2' },
    { book: '测试世界书', action: 'patch', uid: 102, comment: '核心世界铁则', patches: [{ find: '境界体系规则', replace: '境界体系规则(修订)' }] },
    { book: '测试世界书', action: 'create', comment: '新增设定', key: ['新增'], content: '新增设定内容' },
  ];
  const applyRes = await api.applyOperationsWithSnapshot(ops, {}, '基线写入');
  const appliedBook = await api.loadWorldbookData('测试世界书', true);
  const rollbackRes = await api.rollbackSnapshot(applyRes.snapshot);
  const restoredBook = await api.loadWorldbookData('测试世界书', true);
  results.worldbook = hashValue({
    stats: applyRes.stats,
    snapshot: {
      summary: applyRes.snapshot.summary,
      deltas: applyRes.snapshot.deltas,
    },
    writtenBooks: applyRes.writtenBooks,
    writeHostManaged: applyRes.writeHostManaged,
    hostWrites: hostStats.writes,
    appliedEntries: appliedBook.entries,
    rollback: rollbackRes,
    restoredEntries: restoredBook.entries,
  });
  assert.equal(applyRes.stats.updated, 1);
  assert.equal(applyRes.stats.patched, 1);
  assert.equal(applyRes.stats.created, 1);
  assert.ok(applyRes.snapshot.deltas['测试世界书']);
  assert.equal(appliedBook.entries['101'].content, '受伤扣hp_v2');
  assert.equal(appliedBook.entries['102'].content, '境界体系规则(修订)');
  assert.equal(restoredBook.entries['101'].content, '受伤扣hp');
  assert.equal(restoredBook.entries['102'].content, '境界体系规则');
  assert.ok(!restoredBook.entries['103']);
  assert.deepEqual(Array.from(rollbackRes), ['测试世界书']);
} catch (err) { errors.push('worldbook: ' + (err?.stack || err)); }

try { sandbox.__trtpWanengDispose?.(); } catch {}
if (errors.length > 0) {
  console.error('❌ 重构基线契约审计失败');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}

if (UPDATE_FIXTURE) {
  fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
  fs.writeFileSync(FIXTURE, JSON.stringify(results, null, 2) + '\n', 'utf8');
  console.log('✅ 已生成/更新基线 fixture: tests/golden/refactor-baseline.json');
  process.exit(0);
}
assert.ok(fs.existsSync(FIXTURE), '缺少 tests/golden/refactor-baseline.json，请先运行 node tests/refactor-baseline-audit.mjs --update');
const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const diffKeys = [];
function diff(pathKey, a, b) {
  if (a === b) return;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff(pathKey ? pathKey + '.' + k : k, a[k], b[k]);
    return;
  }
  if (JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b))) diffKeys.push(pathKey);
}
diff('', expected, results);
if (diffKeys.length > 0) {
  console.error('❌ 重构基线契约审计失败，以下契约发生变化：');
  for (const k of diffKeys) console.error('  - ' + k);
  console.error('如确认是有意行为变更，请审查后执行: node tests/refactor-baseline-audit.mjs --update');
  process.exit(1);
}
console.log('✅ 重构基线契约审计通过（旧数据兼容/存储协议/提示词/上下文/世界书写入回滚）');
process.exit(0);
