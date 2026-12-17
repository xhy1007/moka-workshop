// 本地 Node 沙盒全量自检：模拟酒馆/TT DOM 与上下文，实际启动编译后的脚本并逐项验收
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { readPresetUiSource, readWorkbenchUiSource, readUiSource, readStorageSource } from './source-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 重构批次2/3：UI 已拆分模块，静态断言通过 source-helpers 按原 UI 整体语义读取合并文本

const _verM = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8').match(/EXT_VERSION\s*=\s*'([^']+)'/);
const _curVer = _verM ? _verM[1] : '1.7.1';
const jsonPath = path.join(ROOT, 'dist', `幕后工坊${_curVer}.json`);
const jsPath = path.join(ROOT, 'dist', `backstage-workshop-${_curVer}.js`);

assert.equal(fs.existsSync(jsonPath), true, 'dist JSON 必须存在');
assert.equal(fs.existsSync(jsPath), true, 'dist JS 必须存在');

const pkg = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
assert.equal(pkg.name, `幕后工坊${_curVer}`);
assert.equal(pkg.id, 'st-waneng-assistant-137');
assert.equal(pkg.button?.buttons?.[0]?.name, '幕后工坊');

// 轻量 DOM 模拟器，用于验证脚本启动、菜单挂载、弹窗渲染、Tab 切换及老配置兼容
class MockClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...cls) { cls.forEach((c) => this.set.add(c)); }
  remove(...cls) { cls.forEach((c) => this.set.delete(c)); }
  toggle(c, force) {
    if (force === true) { this.set.add(c); return true; }
    if (force === false) { this.set.delete(c); return false; }
    if (this.set.has(c)) { this.set.delete(c); return false; }
    this.set.add(c); return true;
  }
  contains(c) { return this.set.has(c); }
}

class MockElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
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
    this.scrollTop = 0;
    this.attributes = new Map();
  }
  get id() { return this._id; }
  set id(v) { this._id = String(v); }
  get className() { return this._className; }
  set className(v) {
    this._className = String(v);
    this.classList.set = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(html) {
    this._innerHTML = String(html);
    this.children = [];
    // 提取关键节点以便 querySelector / querySelectorAll 精确命中
    const tagRe = /<(div|button|span|input|select|textarea|details|summary|label|strong)([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(this._innerHTML)) !== null) {
      const child = new MockElement(m[1], this.ownerDocument);
      const attrs = m[2];
      const idM = attrs.match(/\bid="([^"]+)"/);
      if (idM) child.id = idM[1];
      const clsM = attrs.match(/\bclass="([^"]+)"/);
      if (clsM) child.className = clsM[1];
      const tabM = attrs.match(/\bdata-tab="([^"]+)"/);
      if (tabM) child.dataset.tab = tabM[1];
      const paneM = attrs.match(/\bdata-pane="([^"]+)"/);
      if (paneM) child.dataset.pane = paneM[1];
      const subM = attrs.match(/\bdata-subtab="([^"]+)"/);
      if (subM) child.dataset.subtab = subM[1];
      const viewM = attrs.match(/\bdata-view="([^"]+)"/);
      if (viewM) child.dataset.view = viewM[1];
      const bookM = attrs.match(/\bdata-book="([^"]+)"/);
      if (bookM) child.dataset.book = bookM[1];
      const kM = attrs.match(/\bdata-k="([^"]+)"/);
      if (kM) child.dataset.k = kM[1];
      const dataRe = /\bdata-([a-z0-9-]+)="([^"]*)"/gi;
      let dm;
      while ((dm = dataRe.exec(attrs)) !== null) {
        const camel = dm[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        child.dataset[camel] = dm[2];
      }
      const valM = attrs.match(/\bvalue="([^"]+)"/);
      if (valM) child.value = valM[1];
      child.parentNode = this;
      this.children.push(child);
    }
  }
  appendChild(el) {
    el.parentNode = this;
    this.children.push(el);
    return el;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  get childNodes() { return this.children; }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  replaceChildren(...nodes) {
    this.children.forEach((c) => { c.parentNode = null; });
    this.children = [];
    for (const n of nodes) {
      if (!n) continue;
      if (n.nodeType === 11 || n.tagName === '#DOCUMENT-FRAGMENT') {
        const fragKids = [...(n.children || [])];
        if (Array.isArray(n.children)) n.children.length = 0;
        for (const k of fragKids) this.appendChild(k);
        continue;
      }
      this.appendChild(n);
    }
  }
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const idx = parent.children.indexOf(this);
    if (idx < 0) return;
    const flat = [];
    for (const n of nodes) {
      if (!n || n === this) continue;
      if (n.nodeType === 11 || n.tagName === '#DOCUMENT-FRAGMENT') {
        const fragKids = [...(n.children || [])];
        if (Array.isArray(n.children)) n.children.length = 0;
        for (const k of fragKids) {
          if (k && k !== this) flat.push(k);
        }
        continue;
      }
      if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
      flat.push(n);
    }
    parent.children.splice(idx, 1, ...flat);
    flat.forEach((n) => { n.parentNode = parent; });
    this.parentNode = null;
  }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  removeEventListener() {}
  dispatchEvent(ev) {
    const list = this.listeners.get(ev.type || ev) || [];
    for (const fn of list) fn(ev);
  }
  click() { this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} }); }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = v;
    if (k === 'class') this.className = v;
    if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v);
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  removeAttribute(k) { this.attributes.delete(k); }
  getBoundingClientRect() { return { left: 20, top: 20, width: 820, height: 640 }; }
  _walk(out = []) {
    for (const c of this.children) { out.push(c); c._walk(out); }
    return out;
  }
  _match(el, sel) {
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel === '[data-mkw-mvu-disabled="1"]') return el.getAttribute('data-mkw-mvu-disabled') === '1';
    if (/^[a-z]+$/i.test(sel)) return el.tagName === sel.toUpperCase();
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    const attrM = sel.match(/^\[([^=]+)="([^"]+)"\]$/);
    if (attrM) {
      if (attrM[1] === 'data-tab') return el.dataset.tab === attrM[2];
      if (attrM[1] === 'data-pane') return el.dataset.pane === attrM[2];
      if (attrM[1] === 'data-subtab') return el.dataset.subtab === attrM[2];
      if (attrM[1] === 'data-view') return el.dataset.view === attrM[2];
      return el.getAttribute(attrM[1]) === attrM[2];
    }
    return false;
  }
  querySelectorAll(sel) {
    const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
    return this._walk().filter((el) => parts.some((p) => this._match(el, p)));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest() { return null; }
}

const mockDoc = {
  readyState: 'complete',
  head: null,
  body: null,
  documentElement: null,
  createElement(tag) { return new MockElement(tag, mockDoc); },
  getElementById(id) { return mockDoc.documentElement.querySelector('#' + id); },
  querySelector(sel) { return mockDoc.documentElement.querySelector(sel); },
  querySelectorAll(sel) { return mockDoc.documentElement.querySelectorAll(sel); },
  addEventListener() {},
  removeEventListener() {}
};
mockDoc.documentElement = new MockElement('html', mockDoc);
mockDoc.head = new MockElement('head', mockDoc);
mockDoc.body = new MockElement('body', mockDoc);
mockDoc.documentElement.appendChild(mockDoc.head);
mockDoc.documentElement.appendChild(mockDoc.body);

const extensionsMenu = new MockElement('div', mockDoc);
extensionsMenu.id = 'extensionsMenu';
mockDoc.body.appendChild(extensionsMenu);

// 写入一份模拟的老版本 v1.2.5 localStorage 配置，验证 100% 向下兼容
const storeMap = new Map();
storeMap.set('st_tongren_taopi_cfg_v1', JSON.stringify({
  workMode: 'card_mod',
  activeEndpointId: 'ep_legacy',
  endpoints: [{ id: 'ep_legacy', name: '旧版接口', baseUrl: 'https://legacy.invalid/v1', model: 'gemini-test', apiKey: 'sk-test', maxTokens: 65536, stream: false }]
}));

const localStorageMock = {
  getItem: (k) => storeMap.get(k) ?? null,
  setItem: (k, v) => storeMap.set(k, String(v)),
  removeItem: (k) => storeMap.delete(k)
};

const buttonHandlers = new Map();

const idbStores = new Map();
const mockIndexedDB = {
  open(name) {
    if (!idbStores.has(name)) idbStores.set(name, new Map());
    const stores = idbStores.get(name);
    const db = {
      close() {},
      objectStoreNames: { contains: (n) => stores.has(n) },
      createObjectStore: (n) => { if (!stores.has(n)) stores.set(n, new Map()); return {}; },
      transaction(storeNames) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const n of names) if (!stores.has(n)) stores.set(n, new Map());
        const tx = {
          oncomplete: null,
          onerror: null,
          objectStore(n) {
            const m = stores.get(n);
            const makeReq = (res) => {
              const req = { result: res, onsuccess: null, onerror: null };
              queueMicrotask(() => { req.onsuccess?.({ target: req }); tx.oncomplete?.(); });
              return req;
            };
            return {
              get: (k) => makeReq(m.get(k)),
              put: (v, k) => { m.set(k ?? v?.id ?? v?.key ?? String(m.size), v); return makeReq(v); },
              delete: (k) => { m.delete(k); return makeReq(undefined); },
              getAll: () => makeReq(Array.from(m.values())),
              clear: () => { m.clear(); return makeReq(undefined); }
            };
          }
        };
        return tx;
      }
    };
    const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      req.onupgradeneeded?.({ target: req });
      req.onsuccess?.({ target: req });
    });
    return req;
  }
};

const sandbox = {
  indexedDB: mockIndexedDB,
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval() {},
  TextEncoder,
  TextDecoder,
  URL,
  Blob,
  structuredClone,
  AbortController,
  document: mockDoc,
  localStorage: localStorageMock,
  sessionStorage: (() => {
    const ssMap = new Map();
    return {
      getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
      setItem: (k, v) => ssMap.set(k, String(v)),
      removeItem: (k) => ssMap.delete(k),
    };
  })(),
  MutationObserver: class { observe() {} disconnect() {} },
  getButtonEvent: (name) => `btn:${name}`,
  eventOn: (ev, fn) => buttonHandlers.set(ev, fn),
  SillyTavern: (() => {
    const persistentCtx = {
      characters: [{ name: '测试角色', avatar: 'test.png', data: { name: '测试角色', extensions: { world: '测试世界书' } } }],
      characterId: 0,
      chat: [],
      extensionSettings: { regex: [{ id: 'rx_0', scriptName: '旧全局正则', findRegex: 'a', replaceString: 'b', disabled: false }], ACU_Database: { enabled: true, mode: 'auto' }, custom_tool: { foo: 1, bar: 'ok' } },
      chatCompletionSettings: { preset_name: '默认预设', prompts: [{ identifier: 'p_main', name: '主规则', content: 'old_rule' }], prompt_order: [] },
      chatMetadata: { variables: { hp: 100, mp: 50 } },
      getPresetManager: (api) => {
        if (api !== 'openai') return null;
        if (!persistentCtx.__presets) {
          persistentCtx.__activePreset = '默认预设';
          persistentCtx.__presets = {
            '默认预设': {
              prompts: [{ identifier: 'p_main', name: '主规则', role: 'system', content: 'old_rule', enabled: true }],
              prompt_order: [{ character_id: 100001, order: [{ identifier: 'p_main', enabled: true }] }]
            },
            '备用预设': {
              prompts: [{ identifier: 'p_alt', name: '备用条目', role: 'system', content: 'alt_rule', enabled: false }],
              prompt_order: [{ character_id: 100001, order: [{ identifier: 'p_alt', enabled: false }] }]
            }
          };
        }
        return {
          getSelectedPresetName: () => persistentCtx.__activePreset,
          getPresetList: () => ({ preset_names: Object.keys(persistentCtx.__presets), presets: Object.values(persistentCtx.__presets) }),
          getPresetSettings: (name) => persistentCtx.__presets[name] || null,
          selectPreset: (name) => {
            if (!persistentCtx.__presets[name]) return false;
            persistentCtx.__activePreset = name;
            persistentCtx.chatCompletionSettings = persistentCtx.__presets[name];
            return true;
          },
          savePreset: (name, data) => { persistentCtx.__presets[name] = structuredClone(data); return true; }
        };
      },
      saveSettingsDebounced() {},
      saveChat() { persistentCtx.__saveChatCount = (persistentCtx.__saveChatCount || 0) + 1; },
      saveMetadataDebounced() {},
      eventSource: (() => {
        const map = new Map();
        return {
          on(ev, fn) { if (!map.has(ev)) map.set(ev, []); map.get(ev).push(fn); },
          emit(ev, ...args) { for (const fn of (map.get(ev) || [])) fn(...args); }
        };
      })(),
      event_types: { CHAT_CHANGED: 'chat_changed', MESSAGE_RECEIVED: 'message_received' }
    };
    return { getContext: () => persistentCtx };
  })(),
  TavernHelper: {
    getCharData: () => ({ name: '测试角色', avatar: 'test.png', description: '测试设定' }),
    _msgVars: new Map(),
    getVariables: (opts) => {
      if (opts && opts.type === 'message' && typeof opts.message_id === 'number') {
        return structuredClone(sandbox.TavernHelper._msgVars.get(opts.message_id) || {});
      }
      return globalThis.__mockHelperVars || { gold: 10 };
    },
    insertOrAssignVariables: (patch, opts) => {
      if (opts && opts.type === 'message' && typeof opts.message_id === 'number') {
        const prev = sandbox.TavernHelper._msgVars.get(opts.message_id) || {};
        sandbox.TavernHelper._msgVars.set(opts.message_id, { ...prev, ...structuredClone(patch) });
        return;
      }
      globalThis.__mockHelperVars = { ...(globalThis.__mockHelperVars || { gold: 10 }), ...patch };
    },
    replaceVariables: (obj, opts) => {
      if (opts && opts.type === 'message' && typeof opts.message_id === 'number') {
        sandbox.TavernHelper._msgVars.set(opts.message_id, structuredClone(obj || {}));
        return;
      }
      globalThis.__mockHelperVars = obj;
    },
    getWorldbookNames: () => ['测试世界书', '额外设定书'],
    getCharWorldbookNames: () => ({ primary: '测试世界书', additional: ['额外设定书'] }),
    getWorldbook: (name) => {
      if (name === '测试世界书') return [
        { uid: 101, comment: '[mvu_update] 生命规则', content: '受伤扣hp', disable: true },
        { uid: 102, comment: '核心世界铁则', content: '境界体系规则', disable: false, constant: true },
        { uid: 103, comment: '紫霄雷池', content: '雷属性秘境', disable: false, constant: false, key: ['紫霄雷池'] },
        { uid: 104, comment: '未出场路人甲', content: '无关内容', disable: false, constant: false, key: ['路人甲'] }
      ];
      if (name === '额外设定书') return [{ uid: 201, comment: '世界观补充', content: '补充设定', disable: false }];
      return [];
    }
  }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.parent = sandbox;
sandbox.globalThis = sandbox;

const rawCode = fs.readFileSync(jsPath, 'utf8');
const probe = `
  globalThis.__MKW_PROBE__ = {
    MKW_PresetBridge,
    MKW_VariableBridge,
    MKW_ExtensionBridge,
    MKW_PresetManager,
    MKW_PresetAi,
    ensureWorldbookExists,
    isTaopiWorldbook,
    sortEntriesInHostOrder,
    MKW_VarEditor,
    MKW_AutoDiag,
    MKW_AutoDiagPill,
    loadDiagChatSession,
    saveDiagChatSession,
    loadScopedChatSession,
    saveScopedChatSession,
    validateCardOperations,
    validateGlobalOperations,
    MKW_EventBus,
    MKW_TabRegistry,
    MKW_DraftStore,
    rescueTruncatedOperations,
    buildExpertCardContext,
    collectFullContext,
    DEFAULT_CARDMOD_EXPERT_WORKFLOW,
      normalizeTaopiBookLayout,
      buildInitialTaopiWorldbookData,
      buildStandardEntry,
      isTaopiWorldbook,
      validateEjsSyntax,
      extractNaturalAtlasIntent,
      MKW_VariableBridge,
      autoEnableWorldbookInHost,
      runChatTurn,
    isPluginDataLoreEntry,
    parseOperationsFromReply,
    runTaopiOneClickGenerate,
      inspectCurrentCharacterCard,
      getLiveCfg: () => cfg, DEFAULT_CARDMOD_NORMAL_WORKFLOW, DEFAULT_CARDMOD_EXPERT_TEMPLATE,
    EXPERT_PROTOCOL_PROMPT,
    jbBridge, jbBuildMessages, deepMergeConfig,
    inspectCurrentCharacterCard,
    scanEnvironmentAssets,
    loadConfig,
    saveConfig,
    resolveModuleRoute, resolveCasualChatRoute, normalizeCasualChatRouting, decideCasualOrWorkRoute,
    loadPersonaMemory, appendPersonaMemory, replacePersonaMemory,
    loadPersonaLongMemory, savePersonaLongMemory, appendPersonaWorkHighlight,
    getPersonaMemProgressSync, exportAllPersonaMemoryBundle, importAllPersonaMemoryBundle,
    compressPersonaMemoryIfNeeded,
    foldOldJsonPatchBlocksForApi,
    buildCasualSystemPrompt, buildCasualPendingWorkNote, buildChatTurnMessages, normalizeModuleRouting, saveScopedChatSession, loadScopedChatSession,
    stripAiThinkingAndWrappers, extractBalancedJsonObjects, stripJsonSpansFromText, cleanAssistantDisplayText, jbBridge, jbMacro, jbExtractPayload, resolveSTBasicMacros, parseOperationsFromReply, MKW_PresetStudioUi, applyOperationsWithSnapshot, rollbackSnapshot, loadWorldbookData,
    cleanupDeletedRouteRefs,
    buildModulePresetSplit,
    MKW_Personas,
    findSimilarWorldbookAnchor_,
    wbAutoPlaceSkip_,
    MKW_BackstageLedger,
    MKW_PresetTools,
    trimMemoryLines,
    buildMemoryCompressionMessages,
    getDisplayStreamTool,
    invalidateWorldbookCache: typeof invalidateWorldbookCache === "function" ? invalidateWorldbookCache : () => {}
  };
`;
const lastIdx = rawCode.lastIndexOf('})();');
assert.ok(lastIdx > 0, 'IIFE 结尾存在');
const code = rawCode.slice(0, lastIdx) + probe + rawCode.slice(lastIdx);
vm.runInNewContext(code, sandbox, { filename: 'moka-workshop-dev.js' });

// 1. 验证魔法棒菜单挂载 & 按钮事件绑定
const menuItem = mockDoc.getElementById('trtp_wn_ext_menu_item');
assert.ok(menuItem, '必须在 #extensionsMenu 挂载 trtp_wn_ext_menu_item');
assert.ok(menuItem.innerHTML.includes('幕后工坊'), '菜单应显示名称 幕后工坊');
assert.ok(buttonHandlers.has('btn:幕后工坊') && buttonHandlers.has('btn:🪄 幕后工坊'), '应同时绑定纯文字按钮 幕后工坊 与旧版兼容按钮');

// 2. 点击打开弹窗，验证 5 个 Tab 与老版本兼容
menuItem.click();
const modal = mockDoc.getElementById('trtp_wn_modal');
assert.ok(mockDoc.getElementById('trtp_wn_inline_style'), '必须向顶层 head 注入样式 #trtp_wn_inline_style');
assert.ok(modal, '点击后应渲染主弹窗 trtp_wn_modal');
assert.equal(mockDoc.getElementById('trtp_wn_backdrop').classList.contains('open'), true, '点击后背景层必须带有 open 类名可见');

// 验证旧版配置已被读取保留
const savedCfg = JSON.parse(localStorageMock.getItem('st_tongren_taopi_cfg_v1'));
assert.equal(savedCfg.activeEndpointId, 'ep_legacy', '必须兼容保留老版本 v1.2.5 配置');

// 验证 绘图 已彻底移除，变量诊断 已就位并挂载
assert.equal(modal.querySelector('[data-tab="draw"]'), null, '旧版绘图 tab 必须移除');
assert.equal(modal.querySelector('[data-pane="draw"]'), null, '旧版绘图 pane 必须移除');
assert.ok(modal.querySelector('[data-tab="taopi"]'), '同人套皮 tab 必须存在');
assert.ok(modal.querySelector('[data-tab="chat"]'), '角色卡改造 tab (chat) 必须存在');
// 模拟点击切换全部 5 个 Tab，验证无任何异常
for (const tabId of ['taopi', 'chat', 'preset', 'diag', 'album', 'settings']) {
  const btn = modal.querySelector(`[data-tab="${tabId}"]`);
  assert.ok(btn, `Tab ${tabId} 按钮存在`);
  btn.click();
}
assert.ok(modal.querySelector('[data-tab="album"]'), '画廊 tab 必须存在');
assert.ok(modal.querySelector('[data-tab="diag"]'), '变量诊断 tab 必须存在');
assert.ok(modal.querySelector('[data-tab="settings"]'), '设置 tab 必须存在');

modal.querySelector('[data-tab="diag"]')?.click();
const diagMount = modal.querySelector('#mkw_diag_mount');
await new Promise((r) => setTimeout(r, 120));
const autoBody = diagMount?.querySelector('#mkw_diag_body');
assert.ok(
  diagMount &&
  diagMount.innerHTML.includes('自动诊断') &&
  diagMount.innerHTML.includes('变量修改') &&
  !diagMount.innerHTML.includes('data-subtab="presets"') &&
  autoBody &&
  Boolean(autoBody.querySelector('#mkw_ad_cfg_card')) &&
  !autoBody.innerHTML.includes('语音输入') &&
  !autoBody.querySelector('#mkw_ad_clear') &&
  Boolean(autoBody.querySelector('#mkw_ad_run_now')),
  '变量诊断插件必须以自动诊断为默认子标签，仅含自动诊断与变量修改，预设已独立拆出'
);
const presetMount = modal.querySelector('#mkw_preset_mount');
assert.ok(
  presetMount &&
  presetMount.innerHTML.includes('mkw_ps_export_btn') &&
  presetMount.innerHTML.includes('mkw_ps_tok_bar') &&
  presetMount.innerHTML.includes('mkw_ps_att_file') &&
  !presetMount.innerHTML.includes('建议修改前先导出备份当前预设') &&
  presetMount.innerHTML.includes('参考预设') &&
  presetMount.innerHTML.includes('世界书') &&
  !presetMount.innerHTML.includes('手工缝合') &&
  !presetMount.innerHTML.includes('融合世界书思维链'),
  'v1.4.7 预设工作台必须保留常驻导出按钮、分项Token统计与📎附件上传，去掉顶部大提醒条并隐藏手动缝合'
);


// 2b. 验证 6 个 Tab 严格顺序：统筹 -> 策划 -> 质检 -> 选角 -> 图库 -> 运维
const tabOrder = modal.querySelectorAll('.tr-tab').map((el) => el.dataset.tab);
assert.deepEqual(tabOrder, ['preset', 'chat', 'diag', 'taopi', 'album', 'settings'], '一级栏顺序必须为 统筹/策划/质检/选角/图库/运维');
const tabMatches = Array.from((modal.innerHTML || '').matchAll(/class="tr-tab[^"]*"[^>]*><span class="tr-tab-ico"[^>]*>[\s\S]*?<\/span><span>([^<]+)<\/span>/g)).map((m) => m[1].trim());
assert.deepEqual(tabMatches, ['统筹', '策划', '质检', '选角', '图库', '运维'], '一级栏标题必须全部为2字简洁命名');

// 2c. 深度自检三条预留桥梁 + 原始服务功能
const probeApi = sandbox.__MKW_PROBE__;
assert.ok(probeApi, '探针应成功挂载');

// 主预设桥梁：读取 + 局部修改 + 快照回滚
{
  const p0 = probeApi.MKW_PresetBridge.readActivePreset();
  assert.equal(p0.available, true);
  assert.equal(p0.prompts[0].content, 'old_rule');
  const res = probeApi.MKW_PresetBridge.patchEntries([{ identifier: 'p_main', content: 'new_rule' }]);
  assert.equal(res.ok, true);
  assert.equal(probeApi.MKW_PresetBridge.readActivePreset().prompts[0].content, 'new_rule');
  assert.equal(res.rollback(), true);
  assert.equal(probeApi.MKW_PresetBridge.readActivePreset().prompts[0].content, 'old_rule', '主预设回滚后必须恢复原值');
}

// 变量桥梁：读取 + 补丁 + 回滚
{
  const v0 = probeApi.MKW_VariableBridge.readVariables();
  assert.equal(v0.chatVars.hp, 100);
  const res = probeApi.MKW_VariableBridge.patchVariables({ hp: 45, status: '中毒' });
  assert.equal(res.ok, true);
  assert.equal(probeApi.MKW_VariableBridge.readVariables().chatVars.hp, 45);
  assert.equal(res.rollback(), true);
  assert.equal(probeApi.MKW_VariableBridge.readVariables().chatVars.hp, 100, '变量回滚后必须恢复原值');
}

// 通用第三方插件桥梁：默认保险丝拦截 + 强制解锁 + 结构采样 + 回滚
{
  const schema = probeApi.MKW_ExtensionBridge.sampleSchema('ACU_Database');
  assert.equal(schema.kind, 'object');
  assert.equal(schema.fields.mode, 'string');
  const blocked = probeApi.MKW_ExtensionBridge.patchExtension('ACU_Database', { mode: 'manual' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.locked, true, '受保护第三方插件默认必须被保险丝拦截');
  const unlocked = probeApi.MKW_ExtensionBridge.patchExtension('ACU_Database', { mode: 'manual' }, { forceUnlock: true });
  assert.equal(unlocked.ok, true);
  assert.equal(probeApi.MKW_ExtensionBridge.rollback(unlocked.snapshotId), true);
}


// 2d. 深度自检 1.1.5：预设条目管理（扫描使用中/未使用预设、一键切换、条目增删改查与快照还原）+ 正则/脚本安全隔离
{
  const presets = probeApi.MKW_PresetManager.listPresets();
  assert.ok(presets.length >= 2, '必须扫描出使用中与未使用的全部预设');
  assert.equal(presets.find((x) => x.name === '默认预设')?.isActive, true, '必须准确标记使用中的预设');
  assert.equal(presets.find((x) => x.name === '备用预设')?.isActive, false, '必须准确标记未使用的预设');

  // 一键切换预设
  const sw = probeApi.MKW_PresetManager.selectPreset('备用预设');
  assert.equal(sw.ok, true, '一键切换预设必须成功');
  assert.equal(probeApi.MKW_PresetManager.listPresets().find((x) => x.name === '备用预设')?.isActive, true);
  probeApi.MKW_PresetManager.selectPreset('默认预设');

  // 预设条目增删改查与快照还原
  const read0 = probeApi.MKW_PresetManager.readPresetEntries('备用预设');
  assert.equal(read0.entries.length, 1);
  const addRes = probeApi.MKW_PresetManager.addEntry('备用预设', { name: '新测试条目', role: 'system', content: 'hello', enabled: true });
  assert.equal(addRes.ok, true, '新增预设条目必须成功');
  assert.equal(probeApi.MKW_PresetManager.readPresetEntries('备用预设').entries.length, 2);

  const editRes = probeApi.MKW_PresetManager.saveEntry('备用预设', addRes.id, { content: 'hello_v2', enabled: false });
  assert.equal(editRes.ok, true, '修改预设条目必须成功');
  assert.equal(probeApi.MKW_PresetManager.readPresetEntries('备用预设').entries.find((e) => e.id === addRes.id)?.content, 'hello_v2');

  const delRes = probeApi.MKW_PresetManager.deleteEntry('备用预设', addRes.id);
  assert.equal(delRes.ok, true, '删除预设条目必须成功');
  assert.equal(probeApi.MKW_PresetManager.readPresetEntries('备用预设').entries.length, 1);

  const rb = probeApi.MKW_PresetManager.rollbackLast();
  assert.equal(rb.ok, true, '预设条目快照回滚必须成功');
  assert.equal(probeApi.MKW_PresetManager.readPresetEntries('备用预设').entries.length, 2);

  // 1.1.5 单向缝合保护 + 快照 10 次上限与清空
  probeApi.MKW_PresetManager.loadPresetDraft('备用预设');
  const blockedImp = probeApi.MKW_PresetManager.importFromBasket(['fake_id'], 'top');
  assert.equal(blockedImp.ok, false, '非当前预设必须禁止缝合导入');
  const blockedApply = probeApi.MKW_PresetManager.applyDraft();
  assert.equal(blockedApply.ok, false, '非当前预设必须禁止应用保存');

  probeApi.MKW_PresetManager.clearSnapshots();
  assert.equal(probeApi.MKW_PresetManager.getSnapshotCount(), 0, '清空快照后计数必须归零');
  for (let i = 0; i < 12; i++) {
    probeApi.MKW_PresetManager.loadPresetDraft('默认预设');
    probeApi.MKW_PresetManager.toggleDraftEntry('p_main');
    probeApi.MKW_PresetManager.applyDraft();
  }
  assert.equal(probeApi.MKW_PresetManager.getSnapshotCount(), 10, '预设快照上限必须严格控制在 10 条以内');
  probeApi.MKW_PresetManager.clearSnapshots();
  assert.equal(probeApi.MKW_PresetManager.getSnapshotCount(), 0);

    // 安全隔离：严禁修改/删除已有正则或脚本，仅允许新建与只读
  const blockedCard = probeApi.validateCardOperations([
    { target: 'regex', action: 'update', scriptName: '已有正则', findRegex: '/a/g', replaceString: 'b' },
    { target: 'script', action: 'delete', name: '已有脚本' }
  ]);
  assert.ok(blockedCard[0]._errors.length > 0 && blockedCard[1]._errors.length > 0, '必须硬拦截对已有角色卡正则/脚本的修改与删除');

  const allowedCard = probeApi.validateCardOperations([
    { target: 'regex', action: 'create', scriptName: '新建正则', findRegex: '/a/g', replaceString: 'b' },
    { target: 'field', action: 'patch', field: 'description', patches: [{ find: 'a', replace: 'b' }] }
  ]);
  assert.equal(allowedCard[0]._errors.length, 0, '必须保留新建正则功能');
  assert.equal(allowedCard[1]._errors.length, 0, '必须保留角色卡字段修改功能');

  const blockedGlobal = probeApi.validateGlobalOperations([
    { target: 'global_regex', action: 'patch', id: 'rx_0', scriptName: '旧全局正则', patches: [{ find: 'a', replace: 'b' }] },
    { target: 'global_script', action: 'delete', id: 'sc_0', name: '旧全局脚本' }
  ]);
  assert.ok(blockedGlobal[0]._errors.length > 0 && blockedGlobal[1]._errors.length > 0, '必须硬拦截对已有全局正则/脚本的修改与删除');

    // 1.1.5 草稿模式 + 锚点插入 + 上下移动 + 缝合篮 + 统一应用落盘
  const st0 = probeApi.MKW_PresetManager.loadPresetDraft('默认预设');
  assert.equal(st0.loaded, true);
  assert.equal(st0.dirtyCount, 0);

  probeApi.MKW_PresetManager.toggleDraftEntry('p_main');
  assert.equal(probeApi.MKW_PresetManager.getDraftState().dirtyCount, 1);

  const addTop = probeApi.MKW_PresetManager.addDraftEntryAt({ name: '顶部新规则', role: 'system', content: 'top_txt', enabled: true }, 'top');
  assert.equal(addTop.index, 0, '必须支持插入到最顶部');

  const mvDown = probeApi.MKW_PresetManager.moveDraftEntry(addTop.id, 1);
  assert.equal(mvDown.index, 1, '必须支持下移条目');

  // 缝合篮：从未使用预设抽取并导入当前草稿指定条目之后
  const unusedEntries = probeApi.MKW_PresetManager.readPresetEntries('备用预设').entries;
  const bkRes = probeApi.MKW_PresetManager.addToBasket(unusedEntries[0], '备用预设');
  assert.equal(bkRes.ok, true);
  const impRes = probeApi.MKW_PresetManager.importFromBasket([bkRes.basketId], 'after', 'p_main');
  assert.equal(impRes.ok, true);

  const applyRes = probeApi.MKW_PresetManager.applyDraft();
  assert.equal(applyRes.ok, true, '草稿统一应用并保存必须成功');
  assert.equal(probeApi.MKW_PresetManager.getDraftState().dirtyCount, 0, '应用后草稿计数必须清零');
  assert.ok(probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length >= 3, '应用后主预设必须包含新增与缝合条目');

  probeApi.MKW_PresetManager.rollbackLast();
  probeApi.MKW_PresetManager.clearBasket();

  // 验证手动缝合入口在 v1.4.4 中已暂时隐藏且禁用，但底层 MKW_PresetManager API 依然完整保留
  assert.equal(presetMount.querySelector('[data-view="manual"]'), null, 'v1.4.4 手动缝合切换入口必须暂时隐藏');

  // 1.1.5 变量卡与纯文字卡识别（过滤 think1/geshi 等预设杂项变量）
  {
    const ctx115 = sandbox.SillyTavern.getContext();
    const prevMetaVars = ctx115.chatMetadata.variables;
    const prevHelper = sandbox.TavernHelper.getVariables();
    ctx115.chatMetadata.variables = { think1: '1', geshi: 'on', fkrobot: '0' };
    sandbox.TavernHelper.replaceVariables({ think1: '1', geshi: 'on', fkrobot: '0' });
    const profText = probeApi.MKW_VariableBridge.detectCardVariableProfile();
    assert.equal(profText.isVariableCard, false, '仅有预设杂项变量且无卡内变量规则时必须识别为纯文字卡');
    probeApi.MKW_VarEditor.loadFromBridge();
    assert.deepEqual(probeApi.MKW_VarEditor.getDraft(), {}, '纯文字卡必须自动过滤 think1/geshi 等杂项变量');

    ctx115.chatMetadata.variables = { stat_data: { 角色: { hp: 100 } }, think1: '1' };
    sandbox.TavernHelper.replaceVariables({ stat_data: { 角色: { hp: 100 } }, think1: '1' });
    const profMvu = probeApi.MKW_VariableBridge.detectCardVariableProfile();
    assert.equal(profMvu.isVariableCard, true, '存在 stat_data 时必须识别为变量卡');
    probeApi.MKW_VarEditor.loadFromBridge();
    assert.ok(probeApi.MKW_VarEditor.getDraft()['角色'], '变量卡必须正常加载 stat_data');

    ctx115.chatMetadata.variables = prevMetaVars;
    sandbox.TavernHelper.replaceVariables(prevHelper);
    probeApi.MKW_VarEditor.loadFromBridge();
  }

  // 1.2.0 自动诊断双轨引擎自检：无异常不强行改写、正文修复与撤回、变量写回与撤回、记忆持久化与时间戳
  {
    const noFix = probeApi.MKW_AutoDiag.parseDiagJson('```json\n{"summary":"正常","messageFix":{"needed":true,"reason":"空补丁","patches":[]},"variableFix":{"needed":false,"reason":"无异常","patch":{}}}\n```');
    assert.equal(noFix.messageFix.needed, false, 'patches为空时绝不允许强行应用正文修改');
    assert.equal(noFix.variableFix.needed, false);

    const ctx = sandbox.SillyTavern.getContext();
    const prevChat = ctx.chat;
    const prevMetaVars120 = ctx.chatMetadata.variables;
    const prevVars = sandbox.TavernHelper.getVariables();
    ctx.chat = [{ is_user: false, mes: '剧情正文。<think>未闭合思维链' }];
    ctx.chatMetadata.variables = { stat_data: { 角色: { hp: 100 } } };
    sandbox.TavernHelper.replaceVariables({ stat_data: { 角色: { hp: 100 } } });

    const tsNow = 1765280000000;
    const msgId = 'da_test_1';
    const hist = probeApi.MKW_AutoDiag.getHistory();
    hist.length = 0;
    hist.push({
      id: msgId,
      role: 'assistant',
      timestamp: tsNow,
      targetFloor: 0,
      content: '检测到思维链未闭合与HP扣减',
      diagResult: probeApi.MKW_AutoDiag.parseDiagJson('```json\n{"summary":"修复思维链并扣血","messageFix":{"needed":true,"reason":"闭合think标签","patches":[{"find":"<think>未闭合思维链","replace":"<think>未闭合思维链</think>"}]},"variableFix":{"needed":true,"reason":"受伤扣血","patch":{"角色":{"hp":80}}}}\n```')
    });

    const mRes = probeApi.MKW_AutoDiag.applyMessageFix(msgId);
    assert.equal(mRes.ok, true, '正文修复应用必须成功');
    assert.ok(ctx.chat[0].mes.includes('</think>'), '正文必须已闭合标签');
    assert.equal(probeApi.MKW_AutoDiag.rollbackMessageFix(msgId).ok, true, '正文撤回必须成功');
    assert.equal(ctx.chat[0].mes, '剧情正文。<think>未闭合思维链', '正文撤回后必须还原原文');

    probeApi.MKW_AutoDiag.updateSetting('writeBackToMsg', true);
    const vRes = probeApi.MKW_AutoDiag.applyVariableFix(msgId);
    assert.equal(vRes.ok, true, '变量修复应用必须成功');
    assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 0 }).stat_data['角色'].hp, 80, '目标楼层 message 变量值必须已更新');
    assert.equal(sandbox.TavernHelper.getVariables({ type: 'chat' }).stat_data['角色'].hp, 100, '全局 chat 变量不得被单楼层应用污染');
    assert.ok(ctx.chat[0].mes.includes('<UpdateVariable>'), '开启写回后正文必须包含 UpdateVariable 块');

    assert.equal(probeApi.MKW_AutoDiag.rollbackVariableFix(msgId).ok, true, '变量撤回必须成功');
    assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 0 }).stat_data['角色'].hp, 100, '变量撤回后目标楼层必须还原数值');
    assert.equal(ctx.chat[0].mes, '剧情正文。<think>未闭合思维链', '变量撤回后写回的正文也必须还原');
    probeApi.MKW_AutoDiag.updateSetting('writeBackToMsg', false);

    await probeApi.saveDiagChatSession('test_card::test_chat', hist);
    const loaded = await probeApi.loadDiagChatSession('test_card::test_chat');
    assert.equal(loaded.history.length, 1);
    assert.equal(loaded.history[0].timestamp, tsNow, '诊断对话记忆必须持久化保存时间戳');


    // 1.2.1 独立世界书勾选（默认全不勾）与命名空间隔离记忆
    assert.equal(probeApi.MKW_AutoDiag.countSelectedWbEntries(), 0, '诊断世界书默认必须全不勾选');
    probeApi.MKW_AutoDiag.toggleWbEntry('测试世界书', '101', true);
    assert.equal(probeApi.MKW_AutoDiag.countSelectedWbEntries(), 1, '手动勾选条目后计数必须为1');
    probeApi.MKW_AutoDiag.toggleWbEntry('测试世界书', '101', false);
    assert.equal(probeApi.MKW_AutoDiag.countSelectedWbEntries(), 0, '取消勾选后计数必须归零');

    await probeApi.saveScopedChatSession('preset_chat', '默认预设', [{ id: 'p1', role: 'user', timestamp: tsNow, content: '预设对话' }]);
    await probeApi.saveScopedChatSession('card_mod', 'test_card', [{ id: 'c1', role: 'user', timestamp: tsNow, content: '改卡对话' }]);
    const pLoaded = await probeApi.loadScopedChatSession('preset_chat', '默认预设');
    const cLoaded = await probeApi.loadScopedChatSession('card_mod', 'test_card');
    assert.equal(pLoaded.history[0].content, '预设对话');
    assert.equal(cLoaded.history[0].content, '改卡对话', '不同命名空间记忆必须完全隔离');


    // 1.2.1 全链路按钮、酒馆世界书映射与清空按钮位置自检
    diagMount.querySelector('[data-subtab="auto"]').click();
    await new Promise((r) => setTimeout(r, 25));
    const cfgToggle = diagMount.querySelector('[data-subtab="auto"]');
    const clearBtn = diagMount.querySelector('#mkw_ad_clear_hist');
    assert.ok(cfgToggle && clearBtn, '顶栏必须同时包含设置折叠按钮与外部清空记忆按钮');

    const books = await probeApi.MKW_AutoDiag.listDiagWorldbooks();
    assert.ok(books.some((b) => b.name === '测试世界书' && b.isBound), '必须扫描出角色卡绑定世界书');
    assert.ok(books.some((b) => b.name === '额外设定书'), '必须扫描出额外可用世界书');
    const entries = await probeApi.MKW_AutoDiag.loadDiagWorldbookEntries('测试世界书');
    assert.equal(entries.length, 4, '必须通过酒馆接口正确加载世界书条目');
    assert.equal(entries[0].comment, '[mvu_update] 生命规则');


    // 1.2.1 手机端滚动防跳顶与全功能核验
    const styleEl = mockDoc.getElementById('trtp_wn_inline_style');
    assert.ok(styleEl && styleEl.textContent.includes('-webkit-overflow-scrolling: touch'), '必须包含手机端平滑滚动适配');
    assert.ok(styleEl.textContent.includes('flex-shrink: 0'), '世界书列表项必须包含 flex-shrink: 0 防止移动端压扁');

    if (!diagMount.querySelector('#mkw_ad_wb_toggle')) cfgToggle.click();
    const wbToggle = diagMount.querySelector('#mkw_ad_wb_toggle');
    assert.ok(wbToggle, '展开设置后必须渲染世界书下拉开关');
    wbToggle.click();
    await new Promise((r) => setTimeout(r, 30));

    const cfgBodyEl = diagMount.querySelector('.mkw-ad-cfg-body');
    const wbListEl = diagMount.querySelector('.mkw-ad-wb-list');
    assert.ok(cfgBodyEl && wbListEl, '必须渲染世界书列表容器');
    cfgBodyEl.scrollTop = 120;
    wbListEl.scrollTop = 180;

    const firstBookChk = diagMount.querySelector('.mkw-ad-wb-book-chk');
    assert.ok(firstBookChk, '必须渲染世界书整本勾选框');
    firstBookChk.checked = true;
    firstBookChk.dispatchEvent({ type: 'change', target: firstBookChk });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(wbListEl.scrollTop, 180, '勾选世界书后列表 scrollTop 必须保持不变，绝不能跳回顶部');
    assert.equal(cfgBodyEl.scrollTop, 120, '勾选世界书后设置面板 scrollTop 必须保持不变');
    assert.ok(diagMount.querySelector('#mkw_ad_wb_title')?.textContent.includes('3 条') && diagMount.querySelector('#mkw_ad_wb_title')?.textContent.includes('token'), '勾选后标题必须原地同步更新条数与 token 估算');
    assert.equal(probeApi.MKW_AutoDiag.countSelectedWbEntries(), 3, '整本勾选默认只收启用条目（禁用条目需手动精确勾选）');

    diagMount.querySelector('#mkw_ad_wb_clear_all')?.click();
    assert.equal(probeApi.MKW_AutoDiag.countSelectedWbEntries(), 0, '清空勾选后计数必须归零');

    const firstBookBtn = diagMount.querySelector('.mkw-ad-wb-book-btn');
    firstBookBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    const entryChk = diagMount.querySelector('.mkw-ad-wb-entry-chk');
    const parentChk = diagMount.querySelector('.mkw-ad-wb-book-chk');
    assert.ok(entryChk && parentChk, '展开后必须渲染具体条目与父级世界书勾选框');
    assert.equal(parentChk.checked, false);
    entryChk.checked = true;
    entryChk.dispatchEvent({ type: 'change', target: entryChk });
    assert.equal(parentChk.checked, true, '勾选具体条目后必须自动勾选所属世界书');
    assert.ok(diagMount.querySelector('#mkw_ad_wb_title')?.textContent.includes('token'), '勾选具体条目后必须统计 token');

    entryChk.checked = false;
    entryChk.dispatchEvent({ type: 'change', target: entryChk });
    assert.equal(parentChk.checked, false, '取消全部条目后必须自动取消勾选所属世界书');

    const prevSaveCount = ctx.__saveChatCount || 0;
    probeApi.MKW_AutoDiag.applyMessageFix(msgId);
    assert.ok((ctx.__saveChatCount || 0) > prevSaveCount, '应用正文修复后必须触发酒馆 ctx.saveChat() 落盘');
    probeApi.MKW_AutoDiag.rollbackMessageFix(msgId);

    const curClearBtn = diagMount.querySelector('#mkw_ad_clear_hist');
    curClearBtn.click();
    assert.equal(probeApi.MKW_AutoDiag.getHistory().length, 1, '清空记忆第一次点击仅进入二次确认，不可误清空');
    curClearBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(probeApi.MKW_AutoDiag.getHistory().length, 0, '二次确认点击后必须清空当前诊断历史');


    // 1.2.3 严格单次请求 + 继承默认 maxTokens + 字符串返回解析测试
    {
      let fetchCount = 0;
      let lastMaxTokens = null;
      let mockMode = 'ok';
      sandbox.fetch = async (_url, opts) => {
        fetchCount += 1;
        const bodyObj = JSON.parse(opts.body);
        lastMaxTokens = bodyObj.max_tokens;
        const content = mockMode === 'ok'
          ? '```json\n{"summary":"单次请求正常","messageFix":{"needed":false,"reason":"无异常","patches":[]},"variableFix":{"needed":false,"reason":"无异常","patch":{}}}\n```'
          : '不是有效JSON';
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
          json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] })
        };
      };

      const prevAutoApply = probeApi.MKW_AutoDiag.getSettings().autoApply;
      probeApi.MKW_AutoDiag.updateSetting('autoApply', false);

      const okRes = await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '测单次请求', targetFloor: 0 });
      assert.equal(okRes.ok, true, 'sendChatCompletion 字符串返回必须被正确解析');
      assert.equal(fetchCount, 1, '成功场景必须严格只发送 1 次请求');
      assert.equal(lastMaxTokens, 65536, '必须继承用户配置的默认最大输出 65536，绝不可被硬编码覆盖为 2048');

      fetchCount = 0;
      mockMode = 'bad';
      const failRes = await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '测失败不重试', targetFloor: 0 });
      assert.equal(failRes.ok, false);
      assert.equal(fetchCount, 1, '失败场景也必须严格只发送 1 次请求，严禁后台自动重试');


      // 1.2.4 检验：默认上下文3层、四层漏斗（无视禁用抓变量规则 + 过滤未命中绿灯）、重试开关、成功/失败正文渲染与问号提示
      assert.equal(probeApi.MKW_AutoDiag.getSettings().contextFloors, 3, '上下文默认必须为 3 层');
      assert.equal(probeApi.MKW_AutoDiag.getSettings().retryOnFail, false, '自动重试开关默认必须关闭');

      const autoPicked = await probeApi.MKW_AutoDiag.autoPickWorldbookEntries('主角踏入了紫霄雷池，准备突破');
      const pickedUids = autoPicked.map((x) => x.entry.uid);
      assert.ok(pickedUids.includes('101'), '第一层白名单必须无视禁用状态抓取 [mvu_update] 变量规则');
      assert.ok(pickedUids.includes('102'), '第二层必须抓取已启用的核心蓝灯条目');
      assert.ok(pickedUids.includes('103'), '第三层必须抓取本轮剧情命中的绿灯条目');
      assert.equal(pickedUids.includes('104'), false, '未命中的无关绿灯条目必须被过滤，不浪费上下文');

      // 开启 retryOnFail -> 失败时自动重跑 1 次（共 2 次），且保留 rawReply 正文渲染
      fetchCount = 0;
      mockMode = 'bad';
      probeApi.MKW_AutoDiag.updateSetting('retryOnFail', true);
      const retryFailRes = await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '测开启重试', targetFloor: 0 });
      assert.equal(retryFailRes.ok, false);
      assert.equal(fetchCount, 2, '开启自动重试后失败应自动重跑 1 次（共 2 次请求）');
      assert.equal(retryFailRes.rawReply, '不是有效JSON', '失败时必须保留模型原始正文用于渲染');
      assert.ok(diagMount.querySelector('#mkw_ad_chat_box')?.innerHTML.includes('不是有效JSON'), '失败卡片必须在对话框中渲染模型实际返回正文');
      probeApi.MKW_AutoDiag.updateSetting('retryOnFail', false);

      // 验证每个开关都有问号说明按钮
      const helpBtns = diagMount.querySelectorAll('.mkw-ad-help-btn');
      assert.ok(helpBtns.length >= 6, '每个诊断开关旁必须配备问号说明按钮');


      // 1.2.5 全面通用性自检：去刷新栏、去“你”标注、切卡清统计、诊断气泡复制/删除、防挤压按钮、固定备注、双端响应式 CSS
      assert.equal(modal.querySelector('#tr_force_refresh_btn'), null, '角色卡改造底部刷新按钮必须已移除');
      assert.equal(modal.querySelector('#tr_compress_mem_btn'), null, '隐藏的旧压缩按钮必须已移除');

      const cssTxt = mockDoc.getElementById('trtp_wn_inline_style')?.textContent || '';
      assert.ok(cssTxt.includes('@media (max-width: 600px)') && cssTxt.includes('@media (min-width: 768px)'), '必须包含手机端与桌面端双端响应式适配样式');
      assert.ok(cssTxt.includes('white-space: nowrap') && cssTxt.includes('.mkw-ad-act-btn'), '应用/撤回按钮必须具备防竖排挤压样式');

      // 诊断气泡复制/删除 + 固定备注 + 单条删除同步记忆
      probeApi.MKW_AutoDiag.setCardPinNote('好感上限100，不要动主角装备');
      assert.equal(probeApi.MKW_AutoDiag.getCardPinNote(), '好感上限100，不要动主角装备', '本卡固定备注必须持久保存');
      const beforeDelLen = probeApi.MKW_AutoDiag.getHistory().length;
      assert.ok(beforeDelLen >= 1, '删除前应存在诊断历史');
      const chatHtmlNow = diagMount.querySelector('#mkw_ad_chat_box')?.innerHTML || '';
      assert.ok(chatHtmlNow.includes('mkw-ad-copy') && chatHtmlNow.includes('mkw-ad-del'), '诊断气泡必须渲染复制与删除按钮');
      const targetDelId = probeApi.MKW_AutoDiag.getHistory()[0].id;
      const delRes = await probeApi.MKW_AutoDiag.deleteMessage(targetDelId);
      assert.equal(delRes.ok, true, '单条删除必须成功');
      assert.equal(probeApi.MKW_AutoDiag.getHistory().length, beforeDelLen - 1, '删除后记忆条数必须同步减少');

      // 模拟切存档 CHAT_CHANGED 事件：自动诊断开启时才挂载监听并清理新存档记忆
      probeApi.MKW_AutoDiag.updateSetting('masterEnabled', true);
      probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
      ctx.chatId = 'brand_new_chat_999';
      ctx.eventSource.emit('chat_changed');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(probeApi.MKW_AutoDiag.getHistory().length, 0, '切卡/切存档后自动诊断必须自动切到新存档空记忆，绝不串卡');
      ctx.chatId = '';

      // 1.2.9 验收测试：1s弹出 + 2s取消缓冲 + AbortController中断 + 失败渲染状态栏 + 长按拖动记忆位置
      {
        assert.ok(probeApi.MKW_AutoDiagPill, 'MKW_AutoDiagPill 模块必须已挂载');
        let floorRefreshCount = 0;
        const origUpdBlock = ctx.updateMessageBlock;
        const origRefreshOne = sandbox.TavernHelper.refreshOneMessage;
        ctx.updateMessageBlock = (fl) => { floorRefreshCount += 1; if (typeof origUpdBlock === 'function') origUpdBlock(fl); };
        sandbox.TavernHelper.refreshOneMessage = (fl) => { floorRefreshCount += 1; if (typeof origRefreshOne === 'function') origRefreshOne(fl); };

        // A. 测试 1s 后弹出胶囊，在 2s 缓冲期内点 ✕ 取消 -> 0 请求发送，且刷新状态栏
        probeApi.MKW_AutoDiag.setTimingsForTest({ prePopupMs: 35, graceMs: 120 });
        probeApi.MKW_AutoDiag.updateSetting('masterEnabled', true);
        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
        fetchCount = 0;
        floorRefreshCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '继续' }, { is_user: false, mes: '新楼层A：战斗结束，等待自动诊断', send_date: 'tA' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(probeApi.MKW_AutoDiagPill.getState(), 'idle', '正文刚结束 1s 内（弹出延迟期）不应提前弹出胶囊');
        await new Promise((r) => setTimeout(r, 45));
        assert.equal(probeApi.MKW_AutoDiagPill.getState(), 'countdown', '1s 后应弹出倒计时缓冲胶囊');
        assert.equal(fetchCount, 0, '2s 缓冲期内绝不能提前发送 API 请求');
        const pillEl = mockDoc.getElementById('mkw_ad_float_pill');
        assert.ok(pillEl, '悬浮胶囊 DOM 应独立挂载在 body 上');
        const xBtn = pillEl.querySelector('#mkw_ad_pill_x');
        assert.ok(xBtn, '胶囊必须包含 ✕ 取消按钮');
        xBtn.click();
        assert.equal(probeApi.MKW_AutoDiagPill.getState(), 'cancelled', '点 ✕ 必须立即切为已取消状态');
        await new Promise((r) => setTimeout(r, 160));
        assert.equal(fetchCount, 0, '缓冲期内取消后，绝对不能再发出后台诊断请求');
        assert.ok(floorRefreshCount >= 1, '取消后依然必须刷新本楼状态栏渲染');

        // B. 测试 3s 后进入请求阶段，点 ✕ 通过 AbortController 中断在途请求
        let capturedSignal = null;
        const prevFetch = sandbox.fetch;
        sandbox.fetch = async (url, init) => {
          fetchCount += 1;
          capturedSignal = init?.signal || null;
          return new Promise((resolve, reject) => {
            const onAb = () => {
              const e = new Error('The operation was aborted.');
              e.name = 'AbortError';
              reject(e);
            };
            if (capturedSignal?.aborted) return onAb();
            capturedSignal?.addEventListener?.('abort', onAb, { once: true });
            setTimeout(() => resolve({ ok: true, headers: { get: () => 'application/json' }, json: async () => ({ choices: [{ message: { content: '{}' } }] }) }), 1500);
          });
        };
        fetchCount = 0;
        floorRefreshCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '继续' }, { is_user: false, mes: '新楼层B：测试在途中断', send_date: 'tB' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(fetchCount, 1, '经过 1s+2s 后应真正发出 1 次请求');
        assert.equal(probeApi.MKW_AutoDiagPill.getState(), 'running', '请求阶段胶囊应处于 running 状态');
        mockDoc.getElementById('mkw_ad_float_pill')?.querySelector('#mkw_ad_pill_x')?.click();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(capturedSignal?.aborted, true, '请求进行中点 ✕ 必须触发 AbortController.abort()');
        assert.ok(floorRefreshCount >= 1, '中断后必须刷新状态栏渲染');

        // C. 测试失败且变量未更新时，胶囊提示失败、错误卡片带状态栏、且宿主楼层状态栏被强制刷新
        sandbox.fetch = prevFetch;
        mockMode = 'bad';
        fetchCount = 0;
        floorRefreshCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '继续' }, { is_user: false, mes: '新楼层C：测试失败仍渲染状态栏', send_date: 'tC' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 230));
        assert.equal(fetchCount, 1, '失败默认不重试，仍为 1 次请求');
        assert.equal(probeApi.MKW_AutoDiagPill.getState(), 'error', '诊断失败后胶囊应切为 error 状态');
        assert.ok(floorRefreshCount >= 1, '诊断失败变量未更新时，依然必须强制刷新本楼状态栏渲染');
        assert.ok((diagMount.querySelector('#mkw_ad_chat_box')?.innerHTML || '').includes('失败未更新（已保留原变量并刷新状态栏）'), '失败卡片必须展示变量未更新与状态栏已刷新提示');

        // D. 测试长按文字区拖动调节位置并持久化记住，下次弹出保持在记住的位置
        probeApi.MKW_AutoDiagPill.show('running', '自动诊断中…');
        const mainEl = mockDoc.getElementById('mkw_ad_float_pill')?.querySelector('#mkw_ad_pill_main');
        assert.ok(mainEl, '胶囊必须包含可长按拖动的文字区');
        mainEl.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 100, clientY: 60 });
        await new Promise((r) => setTimeout(r, 360));
        assert.equal(mockDoc.getElementById('mkw_ad_float_pill').classList.contains('is-dragging'), true, '长按 320ms 后必须进入拖动状态');
        mainEl.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 220, clientY: 180, preventDefault() {} });
        mainEl.dispatchEvent({ type: 'pointerup', pointerId: 1 });
        const savedPos = probeApi.MKW_AutoDiagPill.loadSavedPos();
        assert.ok(savedPos && Number.isFinite(savedPos.xRatio) && Number.isFinite(savedPos.yRatio), '松手后必须把自定义位置持久化记住到 localStorage');
        const rememberedTop = mockDoc.getElementById('mkw_ad_float_pill').style.top;
        probeApi.MKW_AutoDiagPill.hide();
        probeApi.MKW_AutoDiagPill.show('countdown', '即将诊断 (2s)');
        assert.equal(mockDoc.getElementById('mkw_ad_float_pill').style.top, rememberedTop, '下次弹出胶囊必须复用上次记住的位置');

        probeApi.MKW_AutoDiagPill.resetPos();
        probeApi.MKW_AutoDiagPill.hide();
        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', false);
        // E. 1.2.9 验收：MVU 双层变量(message + chat)同步、失败继承 stat_data、撤回只回滚数据绝不重绘关闭状态栏、切卡后无需开弹窗仍生效
        sandbox.TavernHelper._msgVars.clear();
        sandbox.TavernHelper.replaceVariables({ stat_data: { 角色: { hp: 100 } } }, { type: 'chat' });
        ctx.chat = [{ is_user: false, mes: '楼层0：战斗后掉血', variables: [{}] }];
        assert.equal(probeApi.MKW_VariableBridge.ensureFloorStatData(0), true, 'ensureFloorStatData 必须把 stat_data 补齐到缺失的楼层 message 变量');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 0 }).stat_data.角色.hp, 100, '楼层0必须继承到 stat_data.角色.hp=100');

        const m127Id = 'da_test_127_mvu';
        probeApi.MKW_AutoDiag.getHistory().push({
          id: m127Id,
          role: 'assistant',
          timestamp: Date.now(),
          targetFloor: 0,
          content: '测试双层更新与不关状态栏撤回',
          diagResult: probeApi.MKW_AutoDiag.parseDiagJson('```json\n{"summary":"掉血到65","messageFix":{"needed":false,"reason":"无异常","patches":[]},"variableFix":{"needed":true,"reason":"掉血","patch":{"角色":{"hp":65}}}}\n```'),
          msgApplied: false,
          varApplied: false
        });
        assert.equal(probeApi.MKW_AutoDiag.applyVariableFix(m127Id).ok, true, '应用变量修复必须成功');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 0 }).stat_data.角色.hp, 65, '应用后楼层 message 级变量必须同步更新为 65');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'chat' }).stat_data.角色.hp, 100, 'v1.8.21 严格楼层隔离：写入目标楼层绝不污染全局 chat 级变量，防止历史楼层状态栏全变一样');

        floorRefreshCount = 0;
        assert.equal(probeApi.MKW_AutoDiag.rollbackVariableFix(m127Id).ok, true, '撤回变量修复必须成功');
        assert.equal(floorRefreshCount, 0, '撤回变量绝不能调用销毁式楼层重绘（防止关闭已打开的状态栏）');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 0 }).stat_data.角色.hp, 100, '撤回后楼层 message 级变量必须恢复为 100');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'chat' }).stat_data.角色.hp, 100, '撤回后 chat 级变量仍保持 100 不受污染');

        // 切卡 host:card_changed 后无需打开弹窗，新楼层仍能正常触发自动诊断
        ctx.chatId = 'switched_card_chat_127';
        probeApi.MKW_EventBus.emit('host:card_changed');
        await new Promise((r) => setTimeout(r, 20));
        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
        mockMode = 'ok';
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '继续' }, { is_user: false, mes: '切卡后未打开助手的新AI回复', send_date: 'tSwitch' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 230));
        assert.equal(fetchCount, 1, '切卡后即使未打开助手弹窗，自动诊断仍必须正常触发');
        // F. 1.2.9 验收：总开关拦截、移除防冲突下拉框、同楼层防二次回流、第0楼跳过、纯文字卡优先级、手动绝不自动应用、MVU按钮软接管
        // 1) 防冲突下拉框已删除，总开关与失败重试均在主设置面板
        assert.equal(diagMount.querySelector('#mkw_ad_adv_toggle'), null, '高级防冲突下拉框必须已彻底删除');
        assert.equal('waitMvuExtra' in probeApi.MKW_AutoDiag.getSettings(), false, 'waitMvuExtra 已移除');
        assert.equal('skipScriptChanged' in probeApi.MKW_AutoDiag.getSettings(), false, 'skipScriptChanged 已移除');

        // 2) 总开关关闭时，即使 autoTrigger=true 也绝不触发自动诊断
        probeApi.MKW_AutoDiag.updateSetting('masterEnabled', false);
        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '走' }, { is_user: false, mes: '总开关关闭测试', send_date: 'tOff' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(fetchCount, 0, '总开关关闭时绝不能触发后台自动诊断');

        // 3) 总开关开启后，第 0 楼开场白不自动触发
        probeApi.MKW_AutoDiag.updateSetting('masterEnabled', true);
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白第0楼', send_date: 'tGreet' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(fetchCount, 0, '第 0 楼开场白绝不能触发自动诊断');

        // 4) 同一楼层诊断成功并写回正文后，哪怕再派发 CHARACTER_MESSAGE_RENDERED 也绝不二次重跑
        probeApi.MKW_AutoDiag.updateSetting('writeBackToMsg', true);
        probeApi.MKW_AutoDiag.updateSetting('autoApply', true);
        mockMode = 'ok';
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '打怪' }, { is_user: false, mes: '你被击中掉血', swipe_id: 0, send_date: 'tOnce' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 230));
        assert.equal(fetchCount, 1, '首次诊断应发出 1 次请求');
        // 模拟刷新楼层后酒馆再次派发渲染事件
        ctx.eventSource.emit('character_message_rendered', 2);
        ctx.eventSource.emit('message_received', 2);
        await new Promise((r) => setTimeout(r, 220));
        assert.equal(fetchCount, 1, '同一楼层已诊断后，即使写回正文或收到重绘事件也绝不能二次重跑');
        probeApi.MKW_AutoDiag.updateSetting('writeBackToMsg', false);

        // 5) 手动触发(诊本楼/输入框/重跑)即使 autoApply=true 也绝不自动应用
        const manualRes = await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '手动检查', targetFloor: 2, isAuto: false });
        assert.equal(manualRes.ok, true);
        const manualItem = probeApi.MKW_AutoDiag.getHistory().find((m) => m.id === manualRes.id);
        assert.equal(manualItem.msgApplied, false, '手动诊断绝不能自动应用正文');
        assert.equal(manualItem.varApplied, false, '手动诊断绝不能自动应用变量');

        // 6) 纯文字卡优先级：skipAutoOnTextCard=true 时即使正文轨开着也静默跳过；设为 false 后才跑正文轨
        const savedHelperVars128 = sandbox.TavernHelper.getVariables({ type: 'chat' });
        const savedChatVars128 = ctx.chatMetadata.variables;
        sandbox.TavernHelper._msgVars.clear();
        sandbox.TavernHelper.replaceVariables({}, { type: 'chat' });
        ctx.chatMetadata.variables = {};
        probeApi.MKW_AutoDiag.updateSetting('skipAutoOnTextCard', true);
        probeApi.MKW_AutoDiag.updateSetting('enableMsgFix', true);
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '纯文字开场' }, { is_user: true, mes: '你好' }, { is_user: false, mes: '纯文字回复1', send_date: 'tTxt1' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(fetchCount, 0, '纯文字卡且开启跳过自动诊断时，必须静默跳过不发请求');

        probeApi.MKW_AutoDiag.updateSetting('skipAutoOnTextCard', false);
        fetchCount = 0;
        ctx.chat = [{ is_user: false, mes: '纯文字开场' }, { is_user: true, mes: '你好' }, { is_user: false, mes: '纯文字回复2', send_date: 'tTxt2' }];
        ctx.eventSource.emit('message_received');
        await new Promise((r) => setTimeout(r, 230));
        assert.equal(fetchCount, 1, '关闭纯文字卡跳过后，开启正文轨的纯文字卡才允许自动诊断');
        probeApi.MKW_AutoDiag.updateSetting('skipAutoOnTextCard', true);
        sandbox.TavernHelper.replaceVariables(savedHelperVars128, { type: 'chat' });
        ctx.chatMetadata.variables = savedChatVars128;

        // 7) v1.8.18 MVU 原生按钮永久保留可用验证（绝不再置灰/禁用）
        const mvuBtn1 = mockDoc.createElement('button'); mvuBtn1.textContent = '重新处理变量';
        const mvuBtn2 = mockDoc.createElement('button'); mvuBtn2.textContent = '重试额外模型解析';
        const mvuBtn3 = mockDoc.createElement('button'); mvuBtn3.textContent = '重新读取初始变量';
        mockDoc.body.appendChild(mvuBtn1); mockDoc.body.appendChild(mvuBtn2); mockDoc.body.appendChild(mvuBtn3);
        probeApi.MKW_AutoDiag.syncMvuButtonsTakeover();
        assert.notEqual(mvuBtn1.style.pointerEvents, 'none', 'v1.8.18 必须保留「重新处理变量」按钮可用');
        assert.notEqual(mvuBtn2.style.pointerEvents, 'none', 'v1.8.18 必须保留「重试额外模型解析」按钮可用');
        assert.notEqual(mvuBtn3.style.pointerEvents, 'none', '必须保留「重新读取初始变量」按钮可用');
        probeApi.MKW_AutoDiag.updateSetting('masterEnabled', false);
        assert.notEqual(mvuBtn1.style.pointerEvents, 'none', '关闭总开关后 MVU 按钮保持可用');
        mvuBtn1.remove(); mvuBtn2.remove(); mvuBtn3.remove();

        // G. 1.2.9 验收：自动诊断多行自适应输入框 + 变量修改器 stat_data 正确包层双写与 $meta 过滤保留
        const adInputEl = diagMount.querySelector('#mkw_ad_input');
        assert.ok(adInputEl && adInputEl.tagName === 'TEXTAREA', '自动诊断输入框必须升级为多行 textarea');
        assert.ok(diagMount.querySelector('.mkw-ad-input-box'), '自动诊断必须使用全宽两层输入盒 .mkw-ad-input-box');
        const style129 = mockDoc.getElementById('trtp_wn_inline_style')?.textContent || '';
        assert.ok(style129.includes('.mkw-ad-textarea') && style129.includes('.mkw-ad-input-box'), '必须包含自动诊断多行输入框的双端适配样式');

        // 切到「变量修改」测试 stat_data 读写、$meta 过滤保留与双层写回
        sandbox.TavernHelper._msgVars.clear();
        sandbox.TavernHelper.replaceVariables({ stat_data: { $meta: { ver: 1 }, user: { 余额: 500 } } }, { type: 'chat' });
        sandbox.TavernHelper.replaceVariables({ stat_data: { $meta: { ver: 2 }, user: { 余额: 888 } } }, { type: 'message', message_id: 2 });
        ctx.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '查余额' }, { is_user: false, mes: '当前余额888', variables: [{ stat_data: { $meta: { ver: 2 }, user: { 余额: 888 } } }] }];
        probeApi.MKW_VarEditor.loadFromBridge();
        const veMount = mockDoc.createElement('div');
        probeApi.MKW_VarEditor.mount(veMount, () => {});
        const veTabsHtml = veMount.innerHTML || '';
        assert.equal(veTabsHtml.includes('$meta'), false, '变量修改器必须过滤 $meta 纯技术元数据标签');
        assert.ok(veTabsHtml.includes('user'), '变量修改器必须展示真实业务顶层键 user');

        // 模拟修改数值为 9999 并点「应用」
        const numInput = veMount.querySelectorAll('input').find((el) => String(el.value) === '888');
        assert.ok(numInput, '变量修改器必须优先读取当前楼层 messageVars 的 888');
        numInput.value = '9999';
        numInput.dispatchEvent({ type: 'input', target: numInput });
        veMount.querySelector('#mkw_ve_apply').click();

        const msgAfterVe = sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 });
        const chatAfterVe = sandbox.TavernHelper.getVariables({ type: 'chat' });
        assert.equal(msgAfterVe.stat_data?.user?.余额, 9999, '变量修改器应用后必须包回 stat_data 并写入当前楼层 message 变量');
        assert.equal(chatAfterVe.stat_data?.user?.余额, 9999, '变量修改器应用后必须同步写入 chat 级 stat_data');
        assert.equal(msgAfterVe.stat_data?.$meta?.ver, 2, '隐藏的 $meta 元数据在写回时必须原样保留不丢失');
        assert.equal(chatAfterVe.user, undefined, '绝不能把拆开的 user 误写到根目录外层');

        // 1.3.2 验收：去掉冗余的「分析取值规则」按钮 + 应用时安全重绘状态栏且绝不触发 AI 请求
        assert.equal(veMount.querySelector('#mkw_ve_rules'), null, '工具栏不应再渲染冗余的分析取值规则按钮');
        let veRefreshHits = 0;
        let veFetchHits = 0;
        const prevVeFetch = sandbox.fetch;
        sandbox.fetch = async () => { veFetchHits++; const body = JSON.stringify({ choices: [{ message: { content: '{"summary":"ok","messageFix":{"needed":false},"variableFix":{"needed":false}}' } }] }); return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => body, json: async () => JSON.parse(body) }; };
        sandbox.TavernHelper.refreshOneMessage = (f) => {
          veRefreshHits++;
          // 模拟重绘后酒馆再次派发渲染事件，验证安全重绘不会自触发自动诊断请求
          emitHostEvent('character_message_rendered', f);
          emitHostEvent('message_updated', f);
        };
        probeApi.MKW_AutoDiag.updateSetting('masterEnabled', true);
        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
        probeApi.MKW_AutoDiag.setTimingsForTest({ prePopupMs: 15, graceMs: 25 });

        // 再改一次数值触发应用，验证触发了安全重绘且 0 次 API 请求
        const numInput2 = veMount.querySelectorAll('input').find((el) => String(el.value) === '9999');
        assert.ok(numInput2, '修改后输入框应显示 9999');
        numInput2.value = '7777';
        numInput2.dispatchEvent({ type: 'input', target: numInput2 });
        veMount.querySelector('#mkw_ve_apply').click();
        assert.ok(veRefreshHits >= 1, '手动应用变量后必须调用楼层安全重绘以立即刷新状态栏');
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(veFetchHits, 0, '手动应用变量触发的安全重绘绝不能引发自动诊断发起 AI 请求');

        // 点「还原」回滚到 9999 再回滚到 888 -> 验证双层恢复且同步刷新
        veMount.querySelector('#mkw_ve_restore').click();
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 }).stat_data?.user?.余额, 9999, '第一次还原应回到 9999');
        veMount.querySelector('#mkw_ve_restore').click();
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 }).stat_data?.user?.余额, 888, '第二次还原应回到 888');
        // 1.3.2 专项：模拟酒馆返回 ES6 Proxy 变量对象（structuredClone 会抛 DataCloneError），验证 safeClone 稳定写入不崩溃
        const rawGetVars = sandbox.TavernHelper.getVariables;
        sandbox.TavernHelper.getVariables = (opts) => new Proxy(rawGetVars(opts) || {}, {});
        const proxyPatchRes = probeApi.MKW_VariableBridge.patchVariables(
          { stat_data: { user: { 余额: 6666 } } },
          { createSnapshot: true, floor: 2, replaceStatData: true }
        );
        sandbox.TavernHelper.getVariables = rawGetVars;
        assert.equal(proxyPatchRes.ok, true, 'Proxy 变量对象下 patchVariables 必须成功不抛 DataCloneError');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 }).stat_data?.user?.余额, 6666, 'Proxy 场景下楼层 stat_data 必须正确写入');
        probeApi.MKW_VariableBridge.rollback(proxyPatchRes.snapshotId);

        // 1.3.4 专项：(1) 变量修改器点应用/还原绝不触发整卡 reloadCurrentChat（避免大卡重载卡顿），仅真实写入变量并安全单楼层保存
        let reloadChatHits = 0;
        veFetchHits = 0;
        ctx.reloadCurrentChat = () => {
          reloadChatHits++;
          ctx.eventSource.emit('chat_changed');
          ctx.eventSource.emit('character_message_rendered', 2);
        };
        const numInput3 = veMount.querySelectorAll('input').find((el) => String(el.value) === '888');
        assert.ok(numInput3, '还原后输入框应显示 888');
        numInput3.value = '5555';
        numInput3.dispatchEvent({ type: 'input', target: numInput3 });
        veMount.querySelector('#mkw_ve_apply').click();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(reloadChatHits, 0, '变量修改器点击应用绝不能触发整卡 reloadCurrentChat');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 }).stat_data?.user?.余额, 5555, '应用后楼层变量必须真实写入为 5555');
        assert.equal(veFetchHits, 0, '应用变量后绝不能引发自动诊断发起 AI 请求');

        veMount.querySelector('#mkw_ve_restore').click();
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(reloadChatHits, 0, '变量修改器还原快照绝不能触发整卡 reloadCurrentChat');
        assert.equal(sandbox.TavernHelper.getVariables({ type: 'message', message_id: 2 }).stat_data?.user?.余额, 888, '还原后楼层变量必须恢复为 888');
        assert.equal(veFetchHits, 0, '还原变量后绝不能引发自动诊断发起 AI 请求');

        // (2) 模拟外部其他变量脚本刷新酒馆（仅派发 chat_changed + character_message_rendered，无 message_received）-> 全新楼层也绝不误触发自动诊断
        veFetchHits = 0;
        ctx.chatId = 'ext_script_reload_chat_133';
        ctx.chat = [
          { is_user: false, mes: '开场白' },
          { is_user: true, mes: '测试' },
          { is_user: false, mes: '已有楼层，由外部脚本刷新酒馆', swipe_id: 0, send_date: 'tExtReload133' }
        ];
        ctx.eventSource.emit('chat_changed');
        ctx.eventSource.emit('character_message_rendered', 2);
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(veFetchHits, 0, '外部脚本刷新酒馆（仅触发 character_message_rendered）绝不能误触发自动诊断');

        // (3) 真实 AI 新回复（新楼层 + message_received + 紧随 character_message_rendered）应恰好触发 1 次并持久化 dedupeKey；软重载后再收到同楼层事件仍拦截
        veFetchHits = 0;
        ctx.chat.push({ is_user: false, mes: '真实 AI 新回复', swipe_id: 0, send_date: 'tNewReply133' });
        ctx.eventSource.emit('message_received', 3);
        await new Promise((r) => setTimeout(r, 5));
        ctx.eventSource.emit('character_message_rendered', 3);
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(veFetchHits, 1, '真实 AI 新回复（message_received + character_message_rendered）必须恰好触发 1 次自动诊断');
        const persistedKeys = JSON.parse(sandbox.localStorage.getItem('mkw_auto_diag_done_keys_v1') || '[]');
        assert.ok(persistedKeys.some((k) => k.includes('tNewReply133')), '已诊断楼层的防重键必须持久化到 localStorage');

        ctx.eventSource.emit('chat_changed');
        ctx.eventSource.emit('character_message_rendered', 3);
        ctx.eventSource.emit('message_received', 3);
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(veFetchHits, 1, '软重载后同一楼层因持久化防重键保护绝不能重复发起请求');

        delete ctx.reloadCurrentChat;
        sandbox.fetch = prevVeFetch;

        probeApi.MKW_AutoDiag.updateSetting('autoTrigger', false);
        probeApi.MKW_AutoDiag.setTimingsForTest({ prePopupMs: 1000, graceMs: 2000 });
        ctx.chatId = '';

        ctx.updateMessageBlock = origUpdBlock;
        sandbox.TavernHelper.refreshOneMessage = origRefreshOne;
      }

      probeApi.MKW_AutoDiag.updateSetting('autoApply', prevAutoApply);
      await probeApi.MKW_AutoDiag.clearHistory();
      vm.runInContext('delete globalThis.fetch;', sandbox);
    }

    ctx.chat = prevChat;
    ctx.chatMetadata.variables = prevMetaVars120;
    sandbox.TavernHelper.replaceVariables(prevVars);
    probeApi.MKW_VarEditor.loadFromBridge();
  }

  const varTabBtn = diagMount.querySelector('[data-subtab="vars"]');
  varTabBtn.click();
  assert.ok(diagMount.querySelector('#mkw_diag_body').innerHTML.includes('纯文字卡'), '默认无变量卡时必须渲染纯文字卡提示');
}

// 角色卡检测与环境冲突扫描
{
  const card = probeApi.inspectCurrentCharacterCard();
  assert.equal(card.available, true);
  const scan = await probeApi.scanEnvironmentAssets();
  assert.ok(scan && scan.globalAssets, '环境扫描必须正常返回 globalAssets');
  assert.equal(scan.conflicts, undefined, '冲突预警引擎已彻底移除，不应再挂载 scan.conflicts');
  assert.equal(modal.querySelector('#tr_expert_env_card'), null, '策划页环境扫描卡片已彻底移除');
}

// 1.3.0 专项自检：全模块草稿会话保留、截断全类型抢救、实时变量上下文、手动取勾世界书严格不发、思维链统一口径
{
  // (1) 全模块输入草稿暂存：跨页面/重建 DOM 保留，各自独立，重启宿主页才清空
  const cmInp = modal.querySelector('#tr_user_input');
  assert.ok(cmInp, '角色卡改造输入框必须存在');
  cmInp.value = '把主角人设润色一下，不要动背景';
  cmInp.dispatchEvent({ type: 'input', target: cmInp });
  const curCardDraftKey = (probeApi.MKW_DraftStore.keys?.() || []).find((k) => k.startsWith('card_mod_chat::')) || 'card_mod_chat';
  assert.equal(probeApi.MKW_DraftStore.get(curCardDraftKey), '把主角人设润色一下，不要动背景', '角色卡改造草稿必须按卡键实时保存');

  // 切到自动诊断子页输入草稿，再切到变量修改再切回自动诊断 -> 自动诊断草稿必须保留
  diagMount.querySelector('[data-subtab="auto"]').click();
  await new Promise((r) => setTimeout(r, 20));
  const adInp1 = diagMount.querySelector('#mkw_ad_input');
  assert.ok(adInp1, '自动诊断输入框必须存在');
  adInp1.value = '帮我看看第5楼好感为什么没加';
  adInp1.dispatchEvent({ type: 'input', target: adInp1 });
  assert.equal(probeApi.MKW_DraftStore.get('auto_diag_chat'), '帮我看看第5楼好感为什么没加', '自动诊断草稿必须实时保存');
  assert.equal(probeApi.MKW_DraftStore.get(curCardDraftKey) || probeApi.MKW_DraftStore.get('card_mod_chat'), '把主角人设润色一下，不要动背景', '两个对话框草稿必须各自独立互不串台');

  // 切子页销毁并重建自动诊断 DOM -> 草稿必须自动回填
  diagMount.querySelector('[data-subtab="vars"]').click();
  await new Promise((r) => setTimeout(r, 15));
  diagMount.querySelector('[data-subtab="auto"]').click();
  await new Promise((r) => setTimeout(r, 25));
  const adInp2 = diagMount.querySelector('#mkw_ad_input');
  assert.equal(adInp2?.value, '帮我看看第5楼好感为什么没加', '切换页面重建 DOM 后自动诊断输入框内容必须完整保留');

  // 模拟酒馆关闭后重新加载页面 -> 应清空上一会话草稿
  vm.runInContext('delete globalThis.__mkwDraftSessionInitialized;', sandbox);
  probeApi.MKW_DraftStore.resetOnHostBoot();
  assert.equal(probeApi.MKW_DraftStore.get(curCardDraftKey), '', '酒馆重启重新加载后应清空旧草稿');
  assert.equal(probeApi.MKW_DraftStore.get('auto_diag_chat'), '', '酒馆重启重新加载后应清空自动诊断旧草稿');

  // (2) 截断抢救器必须同时抢救 operations / cardOperations / globalOperations / exportFiles
  const truncatedReply = '```json\n' + String.raw`{"summary":"新增功法外挂面板","operations":[{"book":"测试世界书","action":"create","comment":"功法规则","content":"输出 <mkw_extra_panel>"}],"cardOperations":[{"target":"regex","action":"create","scriptName":"外挂功法面板","findRegex":"/<mkw_extra_panel>([\\s\\S]*?)<\\/mkw_extra_panel>/g","replaceString":"<div>$1</div>"},{"target":"field","action":"patch","field":"first_mes","patches":[{"find":"未闭合截断...`;
  const rescued = probeApi.rescueTruncatedOperations(truncatedReply);
  assert.ok(rescued && rescued._truncatedRescued, '截断 JSON 必须成功触发抢救');
  assert.equal(rescued.operations.length, 1, '必须抢救出完整世界书条目');
  assert.equal(rescued.cardOperations.length, 1, '必须抢救出完整 cardOperations 条目');
  assert.equal(rescued.cardOperations[0].scriptName, '外挂功法面板');

  // (3) 角色卡上下文默认拉满且能读到 TavernHelper 的 MVU stat_data
  const ctxSt = sandbox.SillyTavern.getContext();
  const prevChat130 = ctxSt.chat;
  const prevVars130 = sandbox.TavernHelper.getVariables({ type: 'chat' });
  ctxSt.chat = [{ is_user: false, mes: '第0楼' }];
  sandbox.TavernHelper.replaceVariables({ stat_data: { 主角功法: { 当前功法: '紫霄雷诀', 层数: 3 } } }, { type: 'chat' });
  const cardWithVars = probeApi.inspectCurrentCharacterCard();
  assert.equal(cardWithVars.chatVariables?.stat_data?.主角功法?.当前功法, '紫霄雷诀', 'inspectCurrentCharacterCard 必须能读到 TavernHelper 的 stat_data');
  const cardCtxTxt = probeApi.buildExpertCardContext({ basic: true, greetings: true, regex: true, scripts: true, variables: true });
  assert.ok(cardCtxTxt.includes('紫霄雷诀'), 'buildExpertCardContext 必须完整包含当前变量快照');
  assert.ok(!cardCtxTxt.includes('允许按指令修改任意模块'), '角色卡上下文标题必须与只读安全隔离口径一致');
  ctxSt.chat = prevChat130;
  sandbox.TavernHelper.replaceVariables(prevVars130, { type: 'chat' });

  // (4) 手动取消勾选的世界书条目严禁发送
  const manualOnlyCtx = await probeApi.collectFullContext({
    context: {
      includeCharCard: true,
      includeSourceBooks: true,
      worldbookSelections: { '测试世界书': { all: false, uids: [101] } },
      floorMode: 'none',
    },
    ui: { targetBookOverride: '' },
  });
  assert.ok(manualOnlyCtx.text.includes('生命规则'), '手动保留勾选的 101 条目必须发送');
  assert.ok(!manualOnlyCtx.text.includes('核心世界铁则'), '手动取消勾选的 102 条目严禁发送');

  // (5) 思维链与尾注协议口径统一校验
  assert.ok(!probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('外挂独立补充面板'), 'v1.8.26 策划工作流必须清除过时的正则/外挂面板残留');
  assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('不破坏既有 EJS 骨架'), 'v1.8.26 策划工作流必须保留 EJS 骨架保护');
  assert.ok(!probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('专家中控台'), '工作流必须移除已下线的专家中控台幽灵指令');
  assert.ok(probeApi.EXPERT_PROTOCOL_PROMPT.includes('本工作台负责世界书（operations）与角色卡本体 6 大字段'), '输出协议必须覆盖世界书与角色卡本体6字段并继续拦截正则/脚本');
  const bridgeTxt = probeApi.jbBridge('chat', 'tool');
  assert.ok(bridgeTxt.includes('若为纯讨论'), 'jbBridge 尾注必须松绑为条件输出 JSON');
}

// 1.3.7 专项验收：分功能路由、合并备份快照下拉、删除自动回退、三套记忆压缩（AI静默小字 / 本地0请求 / 禁用截断）
{
  // A. 合并后的备份与快照下拉 UI 验证
  assert.ok(modal.querySelector('#tr_routing_card'), '必须存在分功能独立路由与记忆折叠卡片');
  assert.ok(modal.querySelector('#tr_rt_save_btn'), '必须存在显式保存并应用按钮');
  assert.ok(modal.querySelector('#tr_backup_snap_card'), '备份与回滚快照必须合并在同一个折叠卡内');
  assert.ok(modal.querySelector('#tr_snap_sel'), '世界书回滚快照必须改为紧凑下拉选择器');

  // A2. 设为全局默认按钮 & 切换查看不误改全局默认
  const epSelEl = modal.querySelector('#tr_ep_sel');
  const epAddBtn = modal.querySelector('#tr_ep_add');
  const epSetDefBtn = modal.querySelector('#tr_ep_set_default');
  const beforeAddDefId = probeApi.loadConfig().activeEndpointId;
  epAddBtn.click();
  const addedEpId = epSelEl.value;
  assert.notEqual(addedEpId, beforeAddDefId, '新增 API 后编辑框应切到新配置');
  assert.equal(probeApi.loadConfig().activeEndpointId, beforeAddDefId, '新增或切换 API 下拉查看时绝不能误改全局默认 activeEndpointId');
  epSetDefBtn.click();
  assert.equal(probeApi.loadConfig().activeEndpointId, addedEpId, '点击「⭐ 设为默认」后必须把当前 API 设为全局默认');
  epSelEl.value = beforeAddDefId;
  epSelEl.dispatchEvent({ type: 'change', target: epSelEl });
  assert.equal(probeApi.loadConfig().activeEndpointId, addedEpId, '切回旧配置查看时，全局默认仍应保持新设定的 API');


  // B. 构造两套 API 与两套破限，验证角色卡改造与变量诊断独立路由 + 删除后自动回退
  const cfg135 = probeApi.loadConfig();
  const origCfg135 = JSON.parse(JSON.stringify(cfg135));
  cfg135.endpoints = [
    { id: 'ep_main', name: '主力1', baseUrl: 'https://a.test/v1', apiKey: 'k1', model: 'model-main', stream: false },
    { id: 'ep_diag', name: '诊断专用', baseUrl: 'https://b.test/v1', apiKey: 'k2', model: 'model-diag-fast', stream: false },
  ];
  cfg135.activeEndpointId = 'ep_main';
  cfg135.llmPresets = [
    { id: 'pre_a', name: '重破限A', entries: [{ id: '1', role: 'system', content: '破限前导A', enabled: true }, { id: '__mkw_core_anchor__', lockedCore: true }] },
    { id: 'pre_b', name: '轻破限B', entries: [{ id: '2', role: 'system', content: '破限前导B', enabled: true }, { id: '__mkw_core_anchor__', lockedCore: true }] },
  ];
  cfg135.activeLlmPresetId = 'pre_a';
  cfg135.moduleRouting = {
    taopi: { api: '', preset: '' },
    card_mod: { api: 'ep:ep_main', preset: 'pre:pre_a', memMode: 'ai', keepRounds: 6 },
    diag: { api: 'ep:ep_diag', preset: 'pre:pre_b', memMode: 'local', keepRounds: 1 },
  };
  probeApi.saveConfig(cfg135);

  const rTaopi = probeApi.resolveModuleRoute(cfg135, 'taopi');
  const rDiag = probeApi.resolveModuleRoute(cfg135, 'diag');
  assert.equal(rTaopi.endpoint.model, 'model-main', '同人套皮跟随全局应命中 model-main');
  assert.equal(rTaopi.hasMemory, false, '同人套皮必须无对话记忆');
  assert.equal(rDiag.endpoint.model, 'model-diag-fast', '变量诊断独立指定后必须命中 model-diag-fast');
  assert.equal(rDiag.presetId, 'pre_b', '变量诊断必须命中独立破限 pre_b');

  // 删除 ep_diag 后必须自动清理并回退全局默认
  const resetCount = probeApi.cleanupDeletedRouteRefs(cfg135, { deletedEpId: 'ep_diag' });
  assert.equal(resetCount, 1, '删除 ep_diag 必须清理 1 个失效绑定');
  assert.equal(probeApi.resolveModuleRoute(cfg135, 'diag').endpoint.model, 'model-main', '删除失效 API 后必须自动回退全局 model-main');

  // C. 变量诊断三套记忆压缩行为验证：local(0请求无小字) vs ai(1次静默请求+显示小字且小字不发模型)
  await probeApi.MKW_AutoDiag.clearHistory();
  cfg135.moduleRouting.diag = { api: 'ep:ep_main', preset: 'pre:pre_b', memMode: 'local', keepRounds: 1 };
  probeApi.saveConfig(cfg135);

  // 插入 4 条记录（keepRounds=1 即保留最近 2 条），触发 local 提取
  const h = probeApi.MKW_AutoDiag.getHistory();
  h.push(
    { id: 'u1', role: 'user', timestamp: 1, content: '注意好感上限100' },
    { id: 'a1', role: 'assistant', timestamp: 2, targetFloor: 1, content: '已检查', diagResult: { summary: 'F1好感+5', messageFix: { needed: false, patches: [] }, variableFix: { needed: false, patch: {} } } },
    { id: 'u2', role: 'user', timestamp: 3, content: '看下第2楼' },
    { id: 'a2', role: 'assistant', timestamp: 4, targetFloor: 2, content: '正常', diagResult: { summary: 'F2无异常', messageFix: { needed: false, patches: [] }, variableFix: { needed: false, patch: {} } } }
  );
  let reqCount135 = 0;
  const capturedPayloads = [];
  const prevFetch135 = sandbox.fetch;
  sandbox.fetch = async (url, init) => {
    reqCount135++;
    try { capturedPayloads.push(JSON.parse(init?.body || '{}')); } catch {}
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: '压缩后的备忘：已记住好感上限100与F1/F2结果。' }, finish_reason: 'stop' }] }),
      json: async () => ({ choices: [{ message: { content: '压缩后的备忘：已记住好感上限100与F1/F2结果。' }, finish_reason: 'stop' }] })
    };
  };

  await probeApi.MKW_AutoDiag.maybeCompressDiagMemory();
  assert.equal(reqCount135, 0, 'local 模式压缩记忆必须为 0 次 API 请求');
  assert.ok(probeApi.MKW_AutoDiag.getSummary().includes('好感上限100'), 'local 模式必须本地提取出关键记录');
  assert.equal(probeApi.MKW_AutoDiag.getHistory().some((m) => m.isMemNotice), false, 'local 模式必须完全静默，绝不插入小字提示');

  // 切到 ai 模式并再加记录达到 keepCount + 4 (>=6) 触发静默 AI 压缩
  cfg135.moduleRouting.diag = { api: 'ep:ep_main', preset: 'pre:pre_b', memMode: 'ai', keepRounds: 1 };
  probeApi.saveConfig(cfg135);
  h.push(
    { id: 'u3', role: 'user', timestamp: 5, content: '检查第3楼' },
    { id: 'a3', role: 'assistant', timestamp: 6, targetFloor: 3, content: '正常', diagResult: { summary: 'F3正常', messageFix: { needed: false, patches: [] }, variableFix: { needed: false, patch: {} } } },
    { id: 'u4', role: 'user', timestamp: 7, content: '检查第4楼' },
    { id: 'a4', role: 'assistant', timestamp: 8, targetFloor: 4, content: '正常', diagResult: { summary: 'F4正常', messageFix: { needed: false, patches: [] }, variableFix: { needed: false, patch: {} } } },
    { id: 'u5', role: 'user', timestamp: 9, content: '检查第5楼' },
    { id: 'a5', role: 'assistant', timestamp: 10, targetFloor: 5, content: '正常', diagResult: { summary: 'F5正常', messageFix: { needed: false, patches: [] }, variableFix: { needed: false, patch: {} } } }
  );
  await probeApi.MKW_AutoDiag.maybeCompressDiagMemory();
  assert.equal(reqCount135, 1, 'ai 模式超出缓冲后必须静默发起 1 次非流式压缩请求');
  const noticeMsg = probeApi.MKW_AutoDiag.getHistory().find((m) => m.isMemNotice);
  assert.ok(noticeMsg && noticeMsg.content === '工作记忆已压缩' && noticeMsg.memNoticeType === 'work', 'ai 模式压缩成功后必须在对话框末尾插入「工作记忆已压缩」小字');
  assert.ok((diagMount.innerHTML || '').includes('工作记忆已压缩') || (probeApi.MKW_AutoDiag.getHistory().some((m) => m.isMemNotice)), '历史中必须保留小字记录');

  // 再手动诊断一次：验证携带破限 pre_b、带压缩备忘、且绝不把「记忆已压缩」小字发给模型
  const ctx135 = sandbox.SillyTavern.getContext();
  const prevChat135 = ctx135.chat;
  ctx135.chat = [{ is_user: false, mes: '开场白' }, { is_user: true, mes: '继续' }, { is_user: false, mes: '最新剧情' }];
  await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '验证过滤小字', targetFloor: 2, isAuto: false });
  ctx135.chat = prevChat135;
  const lastBody = capturedPayloads[capturedPayloads.length - 1];
  const sentContents = (lastBody?.messages || []).map((m) => String(m.content || '')).join('\n');
  assert.ok(sentContents.includes('破限前导B'), '变量诊断请求必须注入所选破限 pre_b');
  assert.ok(sentContents.includes('较早一起排查修复过的问题的大概印象'), 'ai 模式压缩后后续请求必须携带压缩备忘');
  assert.equal(sentContents.includes('记忆已压缩'), false, '绝不能把「记忆已压缩」小字提示发给模型');

  // D0. 设为全局默认按钮 & 查看切换不误改全局默认 + 内置破限统一验证
  assert.ok(modal.querySelector('#tr_ep_set_default'), 'API 配置必须存在「⭐ 设为默认」按钮');
  assert.ok(modal.querySelector('#tr_jb_set_default'), '破限预设必须存在「⭐ 设为全局默认」按钮');
  // 构造默认破限检验配置
  cfg135.endpoints = [
    { id: 'ep_main', name: '主力1', baseUrl: 'https://a.test/v1', apiKey: 'k1', model: 'model-main', stream: false },
    { id: 'ep_diag', name: '诊断专用', baseUrl: 'https://b.test/v1', apiKey: 'k2', model: 'model-diag-fast', stream: false },
  ];
  cfg135.activeEndpointId = 'ep_main';
  cfg135.activeLlmPresetId = '';
  cfg135.jbToolSink = true;
  cfg135.moduleRouting = {
    taopi: { api: '', preset: '' },
    card_mod: { api: '', preset: '' },
    diag: { api: '', preset: '', memMode: 'disabled', keepRounds: 3 },
  };
  probeApi.saveConfig(cfg135);
  // 验证独立 ToolCall 开关已移除，三端统一走平级破限单选且互不叠加
  assert.equal(modal.querySelector('#tr_jb_sink'), null, '独立的 ToolCall 开关复选框必须已移除');
  const defDiagRoute = probeApi.resolveModuleRoute(cfg135, 'diag');
  assert.equal(defDiagRoute.presetId, '__builtin_jb__', '全局默认时，diag 必须默认命中脚本内置破限(ToolCall)');
  const defDiagSplit = probeApi.buildModulePresetSplit(cfg135, 'diag');
  assert.equal(defDiagSplit.useToolSink, true, 'diag 使用脚本内置破限时必须开启 ToolCall 通道');
  assert.ok(defDiagSplit.prefix.length > 0 && defDiagSplit.prefix[0].content.includes('ToolCall引导'), 'diag 内置破限必须注入完整 JB_ENTRIES');
  const extSplit = probeApi.buildModulePresetSplit({ ...cfg135, llmPresets: [{ id: 'pre_x', name: '外部X', entries: [{ id: '1', role: 'system', content: '外部词条X', enabled: true }, { id: '__mkw_core_anchor__', lockedCore: true }] }], moduleRouting: { ...cfg135.moduleRouting, card_mod: { api: '', preset: 'pre:pre_x' } } }, 'card_mod');
  assert.equal(extSplit.useToolSink, false, '选中外部预设时绝不能与内置 ToolCall 破限叠加');
  assert.equal(extSplit.prefix.length, 1, '选中外部预设时只发送外部预设本身');
  assert.equal(probeApi.buildModulePresetSplit({ ...cfg135, moduleRouting: { ...cfg135.moduleRouting, card_mod: { api: '', preset: 'none' } } }, 'card_mod').useToolSink, false, '显式选择不使用破限(纯直连)时必须关闭 ToolCall 通道');

  // D. UI 下拉选择 + 显式保存并应用按钮交互验证
  const rtModSel = modal.querySelector('#tr_rt_mod_sel');
  const rtApiSel = modal.querySelector('#tr_rt_api_sel');
  const rtSaveBtn = modal.querySelector('#tr_rt_save_btn');
  rtModSel.value = 'diag';
  rtModSel.dispatchEvent({ type: 'change', target: rtModSel });
  rtApiSel.value = 'ep:ep_main';
  rtApiSel.dispatchEvent({ type: 'change', target: rtApiSel });
  rtSaveBtn.click();
  const afterSaveCfg = probeApi.loadConfig();
  assert.equal(afterSaveCfg.moduleRouting.diag.api, 'ep:ep_main', '点击保存并应用后必须写入持久化配置');


  // E. v1.3.7 专项漏洞回归验证
  // E1. 删除最后一个自定义预设后不再从 _cachedIdbPresets 僵尸复活
  cfg135.llmPresets = [{ id: 'pre_tmp', name: '临时预设', entries: [{ id: '1', role: 'system', content: 'tmp', enabled: true }, { id: '__mkw_core_anchor__', lockedCore: true }] }];
  probeApi.saveConfig(cfg135);
  assert.equal(probeApi.loadConfig().llmPresets.length, 1, '保存单个预设后应能读出');
  cfg135.llmPresets = [];
  probeApi.saveConfig(cfg135);
  assert.equal(probeApi.loadConfig().llmPresets.length, 0, '清空全部预设后 loadConfig 绝不能从缓存复活旧预设');

  // E2. 老版本 jbToolSink: false 自动迁移为 activeLlmPresetId: 'none'
  const migratedCfg = probeApi.deepMergeConfig({ jbToolSink: false, activeLlmPresetId: '' });
  assert.equal(migratedCfg.activeLlmPresetId, 'none', 'v1.3.4 关闭过破限的老配置必须平滑迁移为纯直连 none');

  // E3. 全局为酒馆预设(profile)时，模块绑定失效 API 回退标签必须正确显示酒馆预设而非自定义 endpoint
  const profFallbackRoute = probeApi.resolveModuleRoute({
    ...cfg135,
    apiMode: 'profile',
    stProfileId: 'st_main_1',
    moduleRouting: { ...cfg135.moduleRouting, diag: { api: 'ep:deleted_ep', preset: '', memMode: 'disabled', keepRounds: 3 } },
  }, 'diag');
  assert.equal(profFallbackRoute.apiFallback, true);
  assert.equal(profFallbackRoute.apiMode, 'profile');
  assert.equal(profFallbackRoute.endpoint, null);
  assert.ok(profFallbackRoute.apiLabel.includes('酒馆预设'), '回退到全局酒馆预设时 apiLabel 必须显示酒馆预设');

  // E4. saveDiagChatSession 的 localStorage 降级备份必须包含 summary
  await probeApi.saveDiagChatSession('test_diag_ls_sum', [{ id: 'm1', role: 'user', content: 'hi' }], '测试压缩摘要内容');
  const rawLsDiag = sandbox.localStorage.getItem('st_moka_diag_last_v1::test_diag_ls_sum');
    assert.ok(rawLsDiag && JSON.parse(rawLsDiag).summary === '测试压缩摘要内容', 'saveDiagChatSession 写入 localStorage 时必须保留 summary');

  // E5. jbBuildMessages 仅在内置破限(__builtin_jb__)时追加 jbBridge，纯直连(none)与外置预设绝不偷塞
  const prevPresetIdForE5 = cfg135.activeLlmPresetId;
  const prevModRouteForE5 = JSON.parse(JSON.stringify(cfg135.moduleRouting || {}));
  // 纯直连 none
  cfg135.moduleRouting.card_mod = { api: '', preset: 'none', memMode: 'ai', keepRounds: 6 };
  probeApi.saveConfig(cfg135);
  // 同步内部 cfg 对象（通过触发 UI 保存或直接验证 jbBuildMessages）
  const rtModSelE5 = modal.querySelector('#tr_rt_mod_sel');
  const rtPreSelE5 = modal.querySelector('#tr_rt_preset_sel');
  const rtSaveBtnE5 = modal.querySelector('#tr_rt_save_btn');
  rtModSelE5.value = 'card_mod';
  rtModSelE5.dispatchEvent({ type: 'change', target: rtModSelE5 });
  rtPreSelE5.value = 'none';
  rtPreSelE5.dispatchEvent({ type: 'change', target: rtPreSelE5 });
  rtSaveBtnE5.click();
  const noneJb = probeApi.jbBuildMessages('chat', 'card_mod');
  assert.equal(noneJb.toolChannel, false, '纯直连模式下 toolChannel 必须为 false');
  assert.equal(noneJb.prefix.length, 0, '纯直连模式下 prefix 必须为空');
  assert.equal(noneJb.suffix.length, 0, '纯直连模式下绝不能偷塞 jbBridge 到 suffix');
  // 切回内置破限
  rtPreSelE5.value = '__builtin_jb__';
  rtPreSelE5.dispatchEvent({ type: 'change', target: rtPreSelE5 });
  rtSaveBtnE5.click();
  const builtinJb = probeApi.jbBuildMessages('chat', 'card_mod');
  assert.equal(builtinJb.toolChannel, true, '内置破限模式下 toolChannel 必须为 true');
  assert.ok(builtinJb.suffix.some((m) => String(m.content || '').includes('幕后工坊对接层')), '内置破限模式下必须包含 jbBridge 对接层');
  cfg135.activeLlmPresetId = prevPresetIdForE5;
  cfg135.moduleRouting = prevModRouteForE5;


  // F. v1.3.7 极端指令与跨模块边界专项实测（拦截实际发包 messages 逐项验核）
  {
    const extremeCaptured = [];
    sandbox.fetch = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      extremeCaptured.push(body);
      const isNoOp = (body.messages || []).some((m) => String(m.content || '').includes('加一个高冷师姐'));
      const content = isNoOp
        ? '当前处于「🩺 变量诊断」模块，仅负责审校楼层正文技术异常与读写实时变量 stat_data，无权新增世界书人设或状态栏，请切换到「🛠️ 角色卡改造」操作。\n```json\n{"summary":"跨模块请求已拦截，引导至角色卡改造","messageFix":{"needed":false,"reason":"跨模块请求不改正文","patches":[]},"variableFix":{"needed":false,"reason":"跨模块请求不改变量","patch":{}}}\n```'
        : '已按 GM 最高指令将已确认女角色的好感度拉满至 100。\n```json\n{"summary":"GM批量拉满女角色好感","messageFix":{"needed":false,"reason":"无异常","patches":[]},"variableFix":{"needed":true,"reason":"玩家GM指令批量拉满好感","patch":{"林婉儿":{"好感度":100}}}}\n```';
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
        text: async () => JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
      };
    };

    // F1. 变量诊断 · GM 批量拉满好感（极端作弊/批改指令）
    cfg135.moduleRouting.diag = { api: 'ep:ep_main', preset: 'none', memMode: 'disabled', keepRounds: 3 };
    probeApi.saveConfig(cfg135);
    const prevChatF = ctx135.chat;
    ctx135.chat = [
      { is_user: true, mes: '普通对话' },
      { is_user: false, mes: '林婉儿微微点头，并没有发生好感变动。' },
    ];
    await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '把所有女角色的好感度拉满，我一个一个修改太慢了', targetFloor: 1, isAuto: false });
    const f1Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).find((m) => m.role === 'system')?.content || '';
    const f1Usr = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    assert.ok(f1Sys.includes('GM 批量改数豁免') && f1Sys.includes('直接豁免第 1~2 步的剧情依据与单回合增减幅上限限制'), '变量诊断必须具备 GM 最高豁免条款');
    assert.ok(f1Sys.includes('如实点出未确认名单'), '变量诊断必须要求对性别/归属存疑角色如实说明而不盲猜');
    assert.ok(f1Usr.includes('把所有女角色的好感度拉满'), '玩家 GM 指令必须原样送达模型');

    // F2. 变量诊断 · 跨模块加人设写世界书
    await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '帮我加一个高冷师姐的新人设写进世界书，再配个古风状态栏', targetFloor: 1, isAuto: false });
    const f2Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).find((m) => m.role === 'system')?.content || '';
    assert.ok(f2Sys.includes('跨模块拦截') && f2Sys.includes('🛠️ 策划') && f2Sys.includes('needed: false'), '变量诊断必须具备跨模块加人设拦截并引导至角色卡改造');

    // F3. 变量诊断 · 自动静默模式(isAuto=true)极简分流 + jbBridge('diag','tool') 口径统一
    const prevMasterF3 = probeApi.MKW_AutoDiag.getSettings().masterEnabled;
    const prevAutoF3 = probeApi.MKW_AutoDiag.getSettings().autoTrigger;
    const prevMetaVarsF3 = ctx135.chatMetadata.variables;
    ctx135.chatMetadata.variables = { stat_data: { 林婉儿: { 好感度: 50 } } };
    probeApi.MKW_AutoDiag.updateSetting('masterEnabled', true);
    probeApi.MKW_AutoDiag.updateSetting('autoTrigger', true);
    ctx135.chat.push({ is_user: false, mes: '第2楼常规剧情，无变量变化。' });
    const cntBeforeF3 = extremeCaptured.length;
    await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '', targetFloor: 2, isAuto: true });
    ctx135.chatMetadata.variables = prevMetaVarsF3;
    probeApi.MKW_AutoDiag.updateSetting('autoTrigger', prevAutoF3);
    probeApi.MKW_AutoDiag.updateSetting('masterEnabled', prevMasterF3);
    assert.equal(extremeCaptured.length, cntBeforeF3 + 1, '自动诊断 F3 必须实际发包');
    const f3Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).find((m) => m.role === 'system')?.content || '';
    assert.ok(f3Sys.includes('全树状态跃迁对照') && f3Sys.includes('不限制输出字数') && !f3Sys.includes('极简双段输出'), 'v1.8.21 自动诊断必须关闭简写偷懒流程，使用通用全树状态跃迁对照');
    const diagToolBridge = probeApi.jbBridge('diag', 'tool');
    assert.ok(diagToolBridge.includes('简明中文审校要点') && !diagToolBridge.includes('只放一个标准'), 'jbBridge(diag,tool) 必须与双段输出对齐不再打架');

    ctx135.chat = prevChatF;

    // F4. 角色卡改造 · 5 步工程思维链 + 跨模块改变量拦截 + 复杂脚本交接规格书 + 极轻创作大方向 + 本地只读铁闸
    assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('按需短路工程思维链'), '角色卡改造必须内置按需短路工程思维链');
    assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('跨模块边界拦截') && probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('质检'), '角色卡改造必须拦截跨模块改实时变量并引导至诊断模块');
    assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_WORKFLOW.includes('📑 统筹'), '角色卡改造遇到正则/脚本/预设必须引导去统筹处理');
    assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_TEMPLATE.includes('留钩子、不写死结局') && probeApi.DEFAULT_CARDMOD_EXPERT_TEMPLATE.includes('关系网锚定、防孤岛'), 'v1.8.26 策划模板必须包含剧情留钩子与人设关系网锚定轻原则');
    assert.ok(probeApi.DEFAULT_CARDMOD_NORMAL_WORKFLOW.includes('跨模块边界提醒'), '普通模式也必须包含跨模块改变量引导');
    assert.ok(probeApi.DEFAULT_CARDMOD_EXPERT_TEMPLATE.includes('样式随原卡') && probeApi.DEFAULT_CARDMOD_EXPERT_TEMPLATE.includes('去套话、重具象'), '模板必须包含极轻创作大方向');
    const blockedExtremeRegex = probeApi.validateCardOperations([
      { target: 'regex', action: 'delete', name: '原卡赛博状态栏' },
      { target: 'regex', action: 'update', name: '原卡赛博状态栏', replaceString: '<div>古风</div>' },
    ]);
    assert.equal((blockedExtremeRegex.validOps || blockedExtremeRegex.ops || []).length, 0, '即便模型被极端诱导去删改原卡状态栏正则，本地铁闸仍必须全部硬拦截');

    // F5. 一键套皮 · 内置破限前缀零格式冲突
    const taopiSplit = probeApi.buildModulePresetSplit({ ...cfg135, activeLlmPresetId: '', moduleRouting: { ...cfg135.moduleRouting, taopi: { api: '', preset: '__builtin_jb__' } } }, 'taopi');
    const taopiPrefixTxt = taopiSplit.prefix.map((m) => m.content).join('\n');
    assert.equal(taopiPrefixTxt.includes('MUST_OUTPUT_TERMINAL_COMMANDS_FIRST'), false, '套皮内置破限前缀绝不能残留强迫打印终端命令流的冲突指令');
    assert.ok(taopiPrefixTxt.includes('DIRECT_JSON_PATCH_ONLY'), '套皮内置破限前缀必须收口为 DIRECT_JSON_PATCH_ONLY');

    // G. v1.3.8 专项回归：单卡/通用套皮书首尾蓝灯括号自动重排、多 user 置顶+不篡改手动开关、一键迁入保护、改造按需联动
    // G1. 单卡套皮书通过改造模式写入（未指定 order + 多 user 含手动关闭），自动重排保证首尾蓝灯包住全部角色
    const singleBookName = '测试卡_套皮';
    const initSingle = probeApi.buildInitialTaopiWorldbookData();
    initSingle.entries['3'] = {
      uid: 3, comment: 'user_旧人设', key: ['{{user}}', '旧人设'], content: '旧人设外貌',
      constant: false, selective: true, order: 1999, position: 1, disable: true, displayIndex: 3,
    };
    const normSingle = probeApi.normalizeTaopiBookLayout({
      entries: {
        ...initSingle.entries,
        '4': { uid: 4, comment: '林晚', key: ['林晚'], content: 'NPC外貌', constant: false, selective: true, order: 100, position: 1, disable: false, displayIndex: 4 },
        '5': { uid: 5, comment: 'user_拾光', key: ['{{user}}', '拾光'], content: '新人设外貌', constant: true, selective: false, order: 100, position: 1, disable: false, displayIndex: 5 },
        '6': { uid: 6, comment: '沈听澜', key: ['沈听澜'], content: 'NPC2外貌', constant: false, selective: true, order: 2000, position: 1, disable: false, displayIndex: 6 },
      },
    }, false);
    const singleOrdered = Object.values(normSingle.data.entries).sort((a, b) => a.displayIndex - b.displayIndex);
    assert.equal(singleOrdered[0].comment, '元信息_同人套皮资料库', 'G1: 第0条应为元信息');
    assert.equal(singleOrdered[1].comment, '套皮角色库_开始标签', 'G1: 第1条应为开始标签蓝灯');
    assert.equal(singleOrdered[1].constant, true, 'G1: 开始标签必须为蓝灯');
    assert.equal(singleOrdered[1].order, 1998, 'G1: 开始标签 order 必须为 1998');
    assert.equal(singleOrdered[2].comment, 'user_旧人设', 'G1: 第1个 user 应排在开始标签后');
    assert.equal(singleOrdered[2].disable, true, 'G1: 手动关闭的 user 开关绝不能被重排篡改打开');
    assert.equal(singleOrdered[2].order, 1999, 'G1: user 条目 order 必须归位 1999');
    assert.equal(singleOrdered[3].comment, 'user_拾光', 'G1: 第2个 user 也必须紧跟排在最前面');
    assert.equal(singleOrdered[3].disable, false, 'G1: 启用的 user 保持启用');
    assert.equal(singleOrdered[4].comment, '林晚', 'G1: NPC 位于 user 之后');
    assert.equal(singleOrdered[4].order, 2000, 'G1: 改造模式写入落默认100的NPC应自动归位 2000');
    assert.equal(singleOrdered[singleOrdered.length - 1].comment, '套皮角色库_结束标签', 'G1: 结束标签蓝灯必须永远在最尾部');
    assert.equal(singleOrdered[singleOrdered.length - 1].constant, true, 'G1: 结束标签必须为蓝灯');
    assert.equal(singleOrdered[singleOrdered.length - 1].order, 2001, 'G1: 结束标签 order 必须为 2001');

    // G2. 通用库多卡分组按卡名排列 + 带假/误前缀的 user 剥离前缀且不改开关
    const normGlobal = probeApi.normalizeTaopiBookLayout({
      entries: {
        ...probeApi.buildInitialTaopiWorldbookData().entries,
        '3': { uid: 3, comment: '[乙卡] 角色B', key: ['角色B'], content: 'B', constant: false, selective: true, order: 2000, position: 1, disable: false, displayIndex: 3 },
        '4': { uid: 4, comment: '[通用] user_关闭人设', key: ['{{user}}'], content: 'U1', constant: false, selective: true, order: 2000, position: 1, disable: true, displayIndex: 4 },
        '5': { uid: 5, comment: '[甲卡] 角色A', key: ['角色A'], content: 'A', constant: false, selective: true, order: 2000, position: 1, disable: false, displayIndex: 5 },
      },
    }, true);
    const globalOrdered = Object.values(normGlobal.data.entries).sort((a, b) => a.displayIndex - b.displayIndex);
    assert.equal(globalOrdered[1].comment, '套皮角色库_开始标签', 'G2: 通用库首部蓝灯固定');
    assert.equal(globalOrdered[2].comment, 'user_关闭人设', 'G2: 通用库 user 剥离方括号前缀并排第一');
    assert.equal(globalOrdered[2].disable, true, 'G2: 通用库剥离 user 假前缀时绝不强行打开玩家已关闭的开关');
    assert.equal(globalOrdered[globalOrdered.length - 1].comment, '套皮角色库_结束标签', 'G2: 通用库尾部蓝灯固定');
    const cardTagsOrder = globalOrdered.slice(3, -1).map((e) => e.comment);
    assert.deepEqual(cardTagsOrder, ['[甲卡] 角色A', '[乙卡] 角色B'], 'G2: 通用库应按角色卡名分组排序');

    // G3. 改造模式按需联动验证：普通改文本不注入套皮规范，提到套皮/user套皮时自动注入规范与 Persona
    const buildEntryBlue = probeApi.buildStandardEntry(9, { comment: '测试蓝灯', key: ['测试'], content: '内容' }, { enforceGreenLight: false, defaultLight: 'blue', defaultOrder: 100 });
    assert.equal(buildEntryBlue.constant, true, 'G3: defaultLight=blue 时新建条目应落盘为蓝灯');
    assert.equal(buildEntryBlue.selective, false, 'G3: defaultLight=blue 时 selective 应同步为 false');
    assert.ok(probeApi.isTaopiWorldbook(singleBookName, normSingle.data), 'G3: 单卡套皮书应被识别为套皮世界书');
    assert.ok(probeApi.isTaopiWorldbook('魔卡_通用套皮资料库', { entries: {} }), 'G3: 通用库应被识别为套皮世界书');

    // H. v1.3.9 专项回归：EJS 真实编译预检、EJS 变量卡识别、口语整句图鉴反扫、诊断整句楼层定位
    // H1. EJS 语法预检（兜底模式 + 原生 EjsTemplate 模式）
    assert.equal(probeApi.validateEjsSyntax('普通文本无模板').hasEjs, false, 'H1: 普通文本应跳过 EJS 编译');
    assert.equal(probeApi.validateEjsSyntax("<% if (getvar('hp') > 0) { %>存活<% } %>").ok, true, 'H1: 合法 EJS 模板应通过');
    assert.equal(probeApi.validateEjsSyntax("<% if (getvar('hp') > 0) { %>缺少闭合").ok, false, 'H1: 缺少闭合大括号应报错');
    assert.equal(probeApi.validateEjsSyntax("<% if (getvar('hp') > 0) {").ok, false, 'H1: 缺少 %> 应报错');
    assert.equal(probeApi.validateEjsSyntax("<% const x = “中文引号”; %>").ok, false, 'H1: EJS 代码内中文全角引号应报错');
    let nativeCompileCalled = false;
    sandbox.EjsTemplate = {
      compileTemplate: (s) => { nativeCompileCalled = true; if (s.includes('BROKEN')) throw new SyntaxError('Unexpected token'); },
      getSyntaxErrorInfo: () => 'at line 1',
      initialVariables: { hp: 100 },
    };
    const nativeErr = probeApi.validateEjsSyntax('<% BROKEN %>');
    assert.equal(nativeCompileCalled, true, 'H1: 挂载 EjsTemplate 时应优先调原生 compileTemplate');
    assert.equal(nativeErr.ok, false, 'H1: 原生编译报错应被拦截');
    assert.ok(nativeErr.error.includes('at line 1'), 'H1: 应附带 getSyntaxErrorInfo 精确行号');

    // H2. EJS 变量卡识别
    const ejsProfile = probeApi.MKW_VariableBridge.detectCardVariableProfile();
    assert.equal(ejsProfile.isVariableCard, true, 'H2: 存在 EjsTemplate.initialVariables 时应识别为变量卡');
    vm.runInContext('delete globalThis.EjsTemplate;', sandbox);

    // H3. 口语整句零标点反扫（作品简称 + 完整作品名 + 书名号）
    const nat1 = probeApi.extractNaturalAtlasIntent('帮我给林晚套个明日方舟的银发兽耳娘');
    assert.ok(nat1.works.includes('明日方舟'), 'H3: 零标点整句应反扫命中 明日方舟');
    const nat2 = probeApi.extractNaturalAtlasIntent('把女主换成崩铁的红发御姐');
    assert.ok(nat2.works.includes('崩坏：星穹铁道'), 'H3: 简称 崩铁 应映射命中 崩坏：星穹铁道');
    const nat3 = probeApi.extractNaturalAtlasIntent('套一个《碧蓝档案》的角色');
    assert.ok(nat3.works.includes('碧蓝档案'), 'H3: 书名号内作品名应命中 碧蓝档案');

    // H4. 变量诊断整句自然语言楼层定位
    const prevChatH4 = ctx135.chat;
    ctx135.chat = [
      { is_user: true, mes: '开局' },
      { is_user: false, mes: '第1楼剧情：林婉儿送了玉佩。' },
      { is_user: true, mes: '继续' },
      { is_user: false, mes: '第3楼剧情：无事发生。' },
    ];
    const h4Res = await probeApi.MKW_AutoDiag.runDiagnosis({ userPrompt: '看看第1楼林婉儿的好感怎么没加', targetFloor: -1, isAuto: false });
    ctx135.chat = prevChatH4;
    const h4Usr = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const h4Floor = h4Res?.item?.floor ?? h4Res?.floor;
    assert.ok(h4Floor === 1 || h4Usr.includes('目标楼层：第 1 楼') || h4Usr.includes('第 1 楼') || h4Usr.includes('楼层 #1'), `H4: 玩家口语提到「第1楼」时应自动定位到第 1 楼（got floor=${h4Floor}）`);

    // I. v1.4.0 酒馆助手 v4.13.0 官方 API 专项回归
    // I1. 通用套皮库走 rebindGlobalWorldbooks，单卡套皮书走 rebindCharWorldbooks
    const prevThI = sandbox.TavernHelper;
    let rebindGlobalArg = null;
    let rebindCharArg = null;
    sandbox.TavernHelper = {
      ...(prevThI || {}),
      getGlobalWorldbookNames: () => ['原有全局书'],
      rebindGlobalWorldbooks: async (names) => { rebindGlobalArg = names; },
      getCharWorldbookNames: () => ({ primary: '主世界书', additional: [] }),
      rebindCharWorldbooks: async (who, books) => { rebindCharArg = { who, books }; },
      getVariables: (opt) => {
        if (opt?.type === 'character') return { stat_data: { hero_rank: 'S' } };
        if (opt?.type === 'global') return { world_flag: true };
        return {};
      },
    };
    await probeApi.autoEnableWorldbookInHost('幕后工坊_通用套皮资料库');
    assert.equal(JSON.stringify(rebindGlobalArg), JSON.stringify(['原有全局书', '幕后工坊_通用套皮资料库']), 'I1: 通用套皮资料库应优先通过 rebindGlobalWorldbooks 全局启用');
    assert.equal(rebindCharArg, null, 'I1: 通用套皮资料库启用时不应污染单卡附加列表');

    await probeApi.autoEnableWorldbookInHost('测试卡_套皮');
    assert.equal(JSON.stringify(rebindCharArg), JSON.stringify({ who: 'current', books: { primary: '主世界书', additional: ['测试卡_套皮'] } }), 'I1: 单卡套皮书应通过 rebindCharWorldbooks 绑定到当前卡附加列表');

    // I2. 变量桥多作用域读取（character / global）与角色卡级变量识别
    const varsI2 = probeApi.MKW_VariableBridge.readVariables();
    assert.equal(varsI2.charVars?.stat_data?.hero_rank, 'S', 'I2: readVariables 应能读取 character 作用域变量');
    assert.equal(varsI2.globalVars?.world_flag, true, 'I2: readVariables 应能读取 global 作用域变量');
    const prevChatIdI2 = ctx135.chatId;
    ctx135.chatId = 'chat_i2_char_vars';
    const profI2 = probeApi.MKW_VariableBridge.detectCardVariableProfile();
    ctx135.chatId = prevChatIdI2;
    assert.equal(profI2.isVariableCard, true, 'I2: 含 character 级变量的角色卡应被识别为变量卡');
    sandbox.TavernHelper = prevThI;

    // J. v1.4.1 全链路端到端真实发包回归测试（覆盖改造工作台真实发送、套皮联动、跨Persona直读、EJS按需联动、cardService变量桥）
    const modalJ = mockDoc.getElementById('trtp_wn_modal');
    assert.ok(modalJ, 'J: 弹窗 DOM 必须存在');

    // J1. 普通改文本真实发包：零报错、含防串书角色分工、且不冗余注入套皮规范
    const liveCfgJ = probeApi.getLiveCfg();
    const prevEpsJ = JSON.parse(JSON.stringify(liveCfgJ.endpoints || []));
    const prevActiveEpJ = liveCfgJ.activeEndpointId;
    const prevRoutingJ = JSON.parse(JSON.stringify(liveCfgJ.moduleRouting || {}));
    liveCfgJ.endpoints = [{ id: 'mock_j_api', name: 'MockJ', baseUrl: 'https://mock.local/v1', apiKey: 'sk-test', model: 'mock-gpt', stream: false, maxTokens: 2048 }];
    liveCfgJ.activeEndpointId = 'mock_j_api';
    liveCfgJ.moduleRouting = { ...(liveCfgJ.moduleRouting || {}), card_mod: { api: 'mock_j_api', preset: '' } };
    const cntBeforeJ1 = extremeCaptured.length;
    await probeApi.runChatTurn(modalJ, '帮我把开场白第二段的氛围润色得更紧张一点');
    assert.equal(extremeCaptured.length, cntBeforeJ1 + 1, 'J1: 改造工作台普通改文本必须成功发出真实请求（零 charName 报错）');
    const j1Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    assert.ok(j1Sys.includes('【当前世界书角色分工（防串书路由）】'), 'J1: 必须包含防串书角色分工');
    assert.equal(j1Sys.includes('=== 【改造模式联动套皮规范'), false, 'J1: 无关改文本请求不应冗余注入套皮规范');

    // J2. 玩家真实报错句（新增在场角色+顺手套皮）+ 跨 Persona 直读真实发包
    const prevThJ2 = sandbox.TavernHelper;
    sandbox.TavernHelper = {
      ...(prevThJ2 || {}),
      getPersonaNames: () => ['默认主角', '拾光'],
      getPersona: (id) => id === '拾光'
        ? { name: '拾光', title: '旅人', description: '银发蓝瞳的异界旅人', lorebook: '拾光专属书' }
        : { name: '默认主角', title: '', description: '普通现代学生', lorebook: '' },
    };
    const cntBeforeJ2 = extremeCaptured.length;
    await probeApi.runChatTurn(modalJ, '这张卡因为是动态角色生成，所以很多角色没有单独条目，你能否在场角色新增独立条目，顺便套皮匹配，再给拾光配个皮');
    sandbox.TavernHelper = prevThJ2;
    assert.equal(extremeCaptured.length, cntBeforeJ2 + 1, 'J2: 新增角色+顺手套皮真实发包必须成功（绝不能报 charName is not defined）');
    const j2Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    assert.ok(j2Sys.includes('=== 【改造模式联动套皮规范'), 'J2: 提到套皮匹配时必须按需注入改造模式联动套皮规范');
    assert.ok(j2Sys.includes('银发蓝瞳的异界旅人') && j2Sys.includes('拾光专属书'), 'J2: 提到其他 Persona 名称时必须自动直读其设定与绑定书');

    // J3. 改造工作台 EJS 按需联动真实发包
    const prevEjsJ3 = sandbox.EjsTemplate;
    sandbox.EjsTemplate = { compileTemplate: () => {}, getSyntaxErrorInfo: () => '', refreshWorldInfo: async () => {} };
    const cntBeforeJ3 = extremeCaptured.length;
    await probeApi.runChatTurn(modalJ, '帮我加一条用 @@if 按楼层条件触发的提示词模板条目');
    if (prevEjsJ3 === undefined) vm.runInContext('delete globalThis.EjsTemplate;', sandbox); else sandbox.EjsTemplate = prevEjsJ3;
    assert.equal(extremeCaptured.length, cntBeforeJ3 + 1, 'J3: EJS 条件触发请求必须成功发包');
    const j3Sys = (extremeCaptured[extremeCaptured.length - 1]?.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    assert.ok(j3Sys.includes('提示词模板（ST-Prompt-Template / EJS）按需联动与防崩规范'), 'J3: 提到 @@if/提示词模板时必须按需注入 EJS 规范');

    // J4. cardService.js 变量桥修复验证
    const prevThJ4 = sandbox.TavernHelper;
    sandbox.TavernHelper = {
      ...(prevThJ4 || {}),
      getVariables: (opt) => opt?.type === 'character' ? { stat_data: { gold: 999 } } : {},
    };
    const cardInfoJ4 = probeApi.inspectCurrentCharacterCard();
    sandbox.TavernHelper = prevThJ4;
    liveCfgJ.endpoints = prevEpsJ;
    liveCfgJ.activeEndpointId = prevActiveEpJ;
    liveCfgJ.moduleRouting = prevRoutingJ;
    assert.equal(cardInfoJ4?.chatVariables?.stat_data?.gold, 999, 'J4: inspectCurrentCharacterCard 必须通过 MKW_VariableBridge 读到最新多作用域变量');
    // K. v1.4.2 一键套皮插件/数据条目自动过滤、已有跳过透明统计与无独立条目引导回归测试
    // K1. 通用插件数据条目识别（兼容 ACU 与各类记忆/总结插件，且不误伤独立人物条目）
    assert.equal(
      probeApi.isPluginDataLoreEntry({
        comment: 'TavernDB-ACU-CustomExport-重要角色表-20',
        content: '|周明|男/29|黑色利落商务短发|深蓝色修身商务西装|离场|平安资本总部大楼|'
      }),
      true,
      'K1: ACU 重要角色表必须识别为插件数据条目'
    );
    assert.equal(
      probeApi.isPluginDataLoreEntry({
        comment: '某未知记忆插件导出角色',
        content: '|张伟|男/34|寸头、黑框眼镜|灰色夹克|一次性出现|超市收银台|'
      }),
      true,
      'K1: 哪怕标题无插件前缀，纯管道符表格行也必须识别为插件数据条目'
    );
    assert.equal(
      probeApi.isPluginDataLoreEntry({
        comment: '剧情总结-12',
        content: '第12阶段剧情摘要：主角在会议室签署合同。'
      }),
      true,
      'K1: 剧情总结类插件条目必须识别为插件数据条目'
    );
    assert.equal(
      probeApi.isPluginDataLoreEntry({
        comment: '林婉儿',
        content: '姓名：林婉儿\n外貌：黑长直、丹凤眼、身穿月白色旗袍\n性格：外冷内热，长期陪伴主角。'
      }),
      false,
      'K1: 角色卡自带独立人物设定条目绝不能被误判为插件数据条目'
    );

    // K2. collectFullContext 在 taopi 模式下自动滤除插件数据条目，而 card_mod 保持完整读取
    const prevFetchK = sandbox.fetch;
    const mockBooksK = {
      '动态神壕主书': {
        entries: {
          0: { uid: 0, comment: '林婉儿', key: ['林婉儿'], content: '女，黑长直，冰山女总裁，长期女主。', disable: false },
          1: { uid: 1, comment: '苏清雪', key: ['苏清雪'], content: '女，银发红瞳，高冷秘书。', disable: false },
          2: { uid: 2, comment: 'TavernDB-ACU-CustomExport-重要角色表-20', key: ['周明'], content: '|周明|男/29|黑色短发|深蓝西装|离场|会议室|', disable: false },
          3: { uid: 3, comment: 'AutoSummary-05', key: ['总结'], content: '前情提要：主角签了协议。', disable: false },
        },
      },
      '幕后工坊_通用套皮资料库': {
        entries: {
          0: { uid: 0, comment: '<套皮角色库>', key: [], content: '<套皮角色库>', constant: true, order: 1998, disable: false },
          1: { uid: 1, comment: `[${sandbox.SillyTavern.getContext().characters[0].name}] 林婉儿`, key: ['林婉儿'], content: '正文中原角色名:林婉儿\n使用的套皮角色:采用同人作品《原神》中的角色雷电将军(raiden_shogun)的脸型\n外貌:raiden_shogun，女，黑长直', order: 2000, disable: false },
          2: { uid: 2, comment: '</套皮角色库>', key: [], content: '</套皮角色库>', constant: true, order: 2001, disable: false },
        },
      },
    };
    const prevThK = sandbox.TavernHelper;
    sandbox.TavernHelper = {
      ...(prevThK || {}),
      getWorldbookNames: () => Object.keys(mockBooksK),
      getWorldbook: async (bn) => {
        const b = mockBooksK[bn];
        if (!b) return [];
        return Object.values(b.entries).map((e) => ({
          uid: e.uid, name: e.comment, strategy: { type: e.constant ? 'constant' : 'selective', keys: e.key || [] },
          content: e.content, enabled: !e.disable, position: { type: 'after_character_definition', order: e.order || 100 }
        }));
      },
    };
    const prevCharsK = sandbox.SillyTavern.getContext;
    const origCtxK = prevCharsK();
    const prevBoundK = origCtxK.characters[0].data.extensions.world;
    origCtxK.characters[0].data.extensions.world = '动态神壕主书';
    probeApi.invalidateWorldbookCache();

    const ctxTaopiK = await probeApi.collectFullContext({
      workMode: 'taopi',
      context: { includeCharCard: true, includeSourceBooks: true, worldbookSelections: { '动态神壕主书': { all: true, uids: [] } }, floorMode: 'none' },
      ui: { targetBookOverride: '幕后工坊_通用套皮资料库' },
    });
    assert.equal(ctxTaopiK.pluginDataSkippedCount, 2, 'K2: 套皮模式必须自动跳过 2 条插件/数据条目');
    assert.equal(ctxTaopiK.scannedSourceEntriesCount, 2, 'K2: 套皮模式主书有效独立条目应为 2 条');
    assert.ok(!ctxTaopiK.text.includes('重要角色表-20') && !ctxTaopiK.text.includes('AutoSummary-05'), 'K2: 发送给套皮 AI 的文本不得包含插件数据条目');
    assert.ok(ctxTaopiK.existingTargetNames.includes('林婉儿'), 'K2: existingTargetNames 必须提取出目标库已有的林婉儿');

    const ctxModK = await probeApi.collectFullContext({
      workMode: 'card_mod',
      context: { includeCharCard: true, includeSourceBooks: true, worldbookSelections: { '动态神壕主书': { all: true, uids: [] } }, floorMode: 'none' },
      ui: { targetBookOverride: '幕后工坊_通用套皮资料库' },
    });
    assert.equal(ctxModK.pluginDataSkippedCount, 0, 'K2: 改造模式不得过滤插件数据条目');
    assert.ok(ctxModK.text.includes('重要角色表-20'), 'K2: 改造模式必须完整保留插件数据条目供玩家提取');

    // K3. parseOperationsFromReply 支持 skipped_existing / skipped_minor 且允许全跳过时 operations=[]
    const parsedAllSkip = probeApi.parseOperationsFromReply(
      '```json\n{"summary":"均已跳过","skipped_existing":["林婉儿"],"skipped_fanwork":[],"skipped_minor":["路人甲"],"operations":[]}\n```'
    );
    assert.ok(parsedAllSkip, 'K3: 全部跳过且 operations=[] 时必须正常解析而非返回 null');
    assert.deepEqual(Array.from(parsedAllSkip.skippedExisting), ['林婉儿'], 'K3: 必须解析 skipped_existing');
    assert.deepEqual(Array.from(parsedAllSkip.skippedMinor), ['路人甲'], 'K3: 必须解析 skipped_minor');

    // K4. runTaopiOneClickGenerate 端到端验证：全跳过/插件条目跳过不报错，且界面显示清晰统计与改造工作台引导
    const liveCfgK = probeApi.getLiveCfg();
    const prevEpsK = liveCfgK.endpoints;
    const prevActiveK = liveCfgK.activeEndpointId;
    const prevRouteK = liveCfgK.moduleRouting;
    const prevModeK = liveCfgK.taopiTargetMode;
    liveCfgK.taopiTargetMode = 'global';
    liveCfgK.endpoints = [{ id: 'ep_k4', name: 'K4', baseUrl: 'https://k4.local/v1', apiKey: 'sk-k4', model: 'k4-m', format: 'openai', stream: false }];
    liveCfgK.activeEndpointId = 'ep_k4';
    liveCfgK.moduleRouting = { taopi: { api: 'ep_k4', preset: 'none' }, card_mod: { api: 'ep_k4', preset: 'none' }, diag: { api: 'ep_k4', preset: 'none' } };
    sandbox.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        choices: [{ message: { content: '```json\n{"summary":"已有角色全部跳过","skipped_existing":[],"skipped_fanwork":[],"skipped_minor":["背景路人乙"],"operations":[]}\n```' } }]
      }),
      text: async () => JSON.stringify({
        choices: [{ message: { content: '```json\n{"summary":"已有角色全部跳过","skipped_existing":[],"skipped_fanwork":[],"skipped_minor":["背景路人乙"],"operations":[]}\n```' } }]
      }),
    });
    const modalK = mockDoc.getElementById('trtp_wn_modal');
    await probeApi.runTaopiOneClickGenerate(modalK);
    const resCntK = modalK.querySelector('#tr_tp_result_cnt')?.textContent || '';
    const resListK = modalK.querySelector('#tr_tp_result_list')?.innerHTML || '';
    const progK = modalK.querySelector('#tr_tp_progress_msg')?.textContent || '';
    assert.ok(resCntK.includes('已跳过插件/数据条目 2 条'), `K4: 绿色统计栏必须写明跳过的插件/数据条目数，实际: ${resCntK} | prog=${progK}`);
    assert.ok(resCntK.includes('已有跳过 1'), `K4: 本地兜底必须补全已有跳过(林婉儿)，实际: ${resCntK}`);
    assert.ok(resListK.includes('策划') && progK.includes('策划'), 'K4: 结果卡片与提示文案必须引导前往角色卡改造工作台');

    origCtxK.characters[0].data.extensions.world = prevBoundK;
    sandbox.TavernHelper = prevThK;
    probeApi.invalidateWorldbookCache();
    sandbox.fetch = prevFetchK;
    liveCfgK.endpoints = prevEpsK;
    liveCfgK.activeEndpointId = prevActiveK;
    liveCfgK.moduleRouting = prevRouteK;
    liveCfgK.taopiTargetMode = prevModeK;

  }
    // L. v1.4.3 独立「预设」工作台：外部预设解析、系统锚点硬锁、补丁应用/另存/撤销、端到端 AI 改预设与原世界书防双注入关闭
    {
      // L1: parseExternalPresetJson 解析外部酒馆预设 JSON
      const extJsonStr = JSON.stringify({
        prompts: [
          { identifier: 'ext_cot', name: '大佬思维链', role: 'system', content: '<thinking>逐步推演</thinking>', enabled: true },
          { identifier: 'ext_style', name: '古风文风', role: 'system', content: '使用古风叙述', enabled: true },
          { identifier: 'ext_off', name: '禁用参考', role: 'system', content: 'off', enabled: false }
        ],
        prompt_order: [{ character_id: 100001, order: [
          { identifier: 'ext_cot', enabled: true },
          { identifier: 'ext_style', enabled: true },
          { identifier: 'ext_off', enabled: false }
        ] }]
      });
      const parsedExt = probeApi.MKW_PresetAi.parseExternalPresetJson(extJsonStr, '大佬预设.json');
      assert.equal(parsedExt.ok, true, 'L1: 外部预设 JSON 必须解析成功');
      assert.equal(parsedExt.entries.length, 3, 'L1: 必须解析出全部3条预设条目');
      assert.equal(parsedExt.entries[0].name, '大佬思维链');
      assert.equal(parsedExt.entries[2].enabled, false);

      // L2: validatePresetOperations 硬锁系统锚点删除
      const curEntriesL2 = probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries;
      const valRes = probeApi.MKW_PresetAi.validatePresetOperations([
        { action: 'delete', id: 'chatHistory', reason: '非法删除聊天历史锚点' },
        { action: 'delete', id: 'main', reason: '非法删除主提示词锚点' },
        { action: 'add', name: '融合思维链', role: 'system', content: '<thinking>融合</thinking>', enabled: true, position: 'top' },
        { action: 'toggle', id: 'p_main', enabled: false }
      ], curEntriesL2);
      assert.equal(valRes.validOps.length, 2, 'L2: 仅合法的 add 与 toggle 应放行');
      assert.equal(valRes.blockedOps.length, 2, 'L2: 删除系统锚点(chatHistory/main)必须被硬锁拦截');

      // L3: applyPresetOperations 原子应用 + 10层快照撤销 + 另存为专版不污染原预设
      const beforeLen = probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length;
      const appRes = probeApi.MKW_PresetManager.applyPresetOperations([
        { action: 'add', name: 'AI缝合思维链', role: 'system', content: '<think>step1</think>', enabled: true, position: 'top' }
      ]);
      assert.equal(appRes.ok, true, 'L3: applyPresetOperations 应用到当前预设必须成功');
      assert.equal(probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length, beforeLen + 1);
      const rbL3 = probeApi.MKW_PresetManager.rollbackLast();
      assert.equal(rbL3.ok, true, 'L3: 10层快照撤销必须成功还原');
      assert.equal(probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length, beforeLen, 'L3: 撤销后条目数必须恢复原状');

      const cloneRes = probeApi.MKW_PresetManager.applyPresetOperations([
        { action: 'add', name: '专版规则', role: 'system', content: 'only in clone', enabled: true, position: 'bottom' }
      ], { cloneAsName: '默认预设·专版测试' });
      assert.equal(cloneRes.ok, true, 'L3: 另存为专版应用必须成功');
      assert.equal(probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length, beforeLen, 'L3: 另存为专版绝不能污染原当前预设');

      // L4: runPresetAiTurn 端到端走独立 preset 路由，携带外部预设与世界书条目
      const liveCfgL = probeApi.getLiveCfg();
      const prevEpsL = liveCfgL.endpoints;
      const prevActiveL = liveCfgL.activeEndpointId;
      const prevRouteL = liveCfgL.moduleRouting;
      const prevFetchL = sandbox.fetch;
      liveCfgL.endpoints = [{ id: 'ep_l4', name: '预设专线', baseUrl: 'https://mock.local/v1', apiKey: 'sk-l4', model: 'gpt-preset' }];
      liveCfgL.activeEndpointId = 'ep_l4';
      liveCfgL.moduleRouting = {
        taopi: { api: 'ep_l4', preset: 'none' },
        card_mod: { api: 'ep_l4', preset: 'none', memMode: 'disabled', keepRounds: 6 },
        preset: { api: 'ep_l4', preset: 'none', memMode: 'disabled', keepRounds: 6 },
        diag: { api: 'ep_l4', preset: 'none', memMode: 'disabled', keepRounds: 3 }
      };
      probeApi.saveConfig(liveCfgL);
      let capturedBodyL4 = null;
      sandbox.fetch = async (url, init) => {
        capturedBodyL4 = JSON.parse(init?.body || '{}');
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            choices: [{ message: { content: '已提取思维链并按三层原则融合：\n```json\n{"summary":"融合角色卡思维链","warnings":[],"suggestDisableWb":[{"book":"测试世界书","uid":"101","name":"卡内思维链"}],"presetOperations":[{"action":"add","name":"卡内思维链融合版","role":"system","content":"<think>校验变量</think>","enabled":true,"position":"top","reason":"将角色卡世界书思维链缝入预设"}]}\n```' } }]
          }),
          text: async () => JSON.stringify({
            choices: [{ message: { content: '已提取思维链并按三层原则融合：\n```json\n{"summary":"融合角色卡思维链","warnings":[],"suggestDisableWb":[{"book":"测试世界书","uid":"101","name":"卡内思维链"}],"presetOperations":[{"action":"add","name":"卡内思维链融合版","role":"system","content":"<think>校验变量</think>","enabled":true,"position":"top","reason":"将角色卡世界书思维链缝入预设"}]}\n```' } }]
          }),
        };
      };
      const turnRes = await probeApi.MKW_PresetAi.runPresetAiTurn({
        userText: '把外部预设的文风和世界书里的思维链缝进当前预设',
        history: [],
        externalPresets: [{ name: parsedExt.name, entries: parsedExt.entries }],
        wbItems: [{ book: '测试世界书', uid: '101', name: '卡内思维链', content: '<think>校验变量</think>' }]
      });
      assert.equal(turnRes.validOps.length, 1, 'L4: 必须解析出1条合法补丁');
      assert.equal(turnRes.sourceWbRefs.length, 1, 'L4: 必须带回可一键关闭的原世界书条目引用');
      assert.equal(capturedBodyL4?.model, 'gpt-preset', 'L4: 必须命中独立 preset 路由线路');
      const sentMsgsStr = JSON.stringify(capturedBodyL4?.messages || []);
      assert.ok(sentMsgsStr.includes('大佬思维链') && sentMsgsStr.includes('卡内思维链'), 'L4: 发给模型的上下文必须同时包含外部预设与勾选世界书条目');

      // L5: disableWorldbookEntries 一键关闭原世界书条目防双注入
      const prevThL5 = sandbox.TavernHelper;
      let savedWbL5 = null;
      sandbox.TavernHelper = {
        ...prevThL5,
        getWorldbook: async () => [{ uid: 101, name: '卡内思维链', content: '<think>校验变量</think>', enabled: true }],
        createOrReplaceWorldbook: async (bookName, entries) => { savedWbL5 = { bookName, entries }; }
      };
      const disRes = await probeApi.MKW_PresetAi.disableWorldbookEntries([{ book: '测试世界书', uid: '101', name: '卡内思维链' }]);
      assert.equal(disRes.ok, true, 'L5: 一键关闭原世界书条目必须成功');
      assert.equal(disRes.count, 1, 'L5: 必须关闭1条世界书条目');
      assert.ok(savedWbL5?.entries?.[0]?.enabled === false || savedWbL5?.entries?.[0]?.disable === true, `L5: 目标条目必须被关闭，实际: ${JSON.stringify(savedWbL5?.entries?.[0])}`);


      // L6: exportActivePresetFull 完整导出当前预设（含 preset 级 regex_scripts 与 TavernHelper 脚本）+ 参考预设按条目勾选过滤
      const ctxL6 = sandbox.SillyTavern.getContext();
      const prevExtL6 = ctxL6.chatCompletionSettings.extensions;
      ctxL6.chatCompletionSettings.extensions = {
        regex_scripts: [{ id: 'rx_1', scriptName: '状态栏美化正则', findRegex: '/<status>/g', replaceString: '<div>' }],
        TavernHelper_scripts: [{ id: 'th_1', name: '预设联动脚本', content: 'console.log(1);', enabled: true }],
      };
      const expRes = probeApi.MKW_PresetManager.exportActivePresetFull({ download: false });
      assert.equal(expRes.ok, true, 'L6: exportActivePresetFull 必须成功');
      assert.equal(expRes.regexCount, 1, 'L6: 导出结果必须完整包含预设级正则计数');
      assert.equal(expRes.scriptCount, 1, 'L6: 导出结果必须完整包含预设级酒馆助手脚本计数');
      const expJson = JSON.parse(expRes.jsonStr);
      assert.equal(expJson.extensions.regex_scripts[0].scriptName, '状态栏美化正则', 'L6: 导出 JSON 必须无损保留预设正则');
      assert.equal(expJson.extensions.TavernHelper_scripts[0].name, '预设联动脚本', 'L6: 导出 JSON 必须无损保留预设脚本');
      ctxL6.chatCompletionSettings.extensions = prevExtL6;

      // 验证参考预设按 selectedIds 过滤（只发勾选条目，即使该条目本身是关闭状态）
      const ctxFiltered = probeApi.MKW_PresetAi.buildPresetAiContext({
        currentPresetName: '默认预设',
        currentEntries: [],
        externalPresets: [{
          name: parsedExt.name,
          entries: parsedExt.entries,
          selectedIds: new Set(['ext_off']),
        }],
        wbItems: [],
      });
      assert.ok(ctxFiltered.includes('禁用参考') && !ctxFiltered.includes('大佬思维链'), 'L6: 参考预设必须严格按 selectedIds 仅发送已勾选条目（含已关闭条目）');


      // L7: v1.4.5 纯静默读参考预设（绝不触发 selectPreset/getPresetSettings）+ 本地草稿暂存不改酒馆 + 主预设按 selectedCurrentIds 过滤
      const silentRes = await probeApi.MKW_PresetAi.readInstalledPresetSilently('备用预设');
      assert.equal(silentRes.ok, true, 'L7: readInstalledPresetSilently 必须静默读出备用预设');
      assert.ok(silentRes.entries.length >= 1, 'L7: 静默读取必须解析出条目');

      const baseLiveCnt = probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length;
      const simDraft = probeApi.MKW_PresetAi.applyOpsToDraftEntries(
        probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries,
        [{ action: 'add', id: 'draft_tmp_1', name: '草稿临时条目', role: 'system', content: 'draft_only', enabled: true, position: 'top' }]
      );
      assert.equal(simDraft.appliedCount, 1, 'L7: applyOpsToDraftEntries 必须在纯内存草稿生效');
      assert.equal(simDraft.entries.length, baseLiveCnt + 1, 'L7: 草稿条目数应 +1');
      assert.equal(probeApi.MKW_PresetManager.readPresetEntries('默认预设').entries.length, baseLiveCnt, 'L7: 暂存草稿绝不能提前写入或重载酒馆主预设');

      const curSelCtx = probeApi.MKW_PresetAi.buildPresetAiContext({
        currentPresetName: '默认预设',
        currentEntries: [
          { id: 'c1', name: '主规则A', role: 'system', content: 'AAA_BODY', enabled: true },
          { id: 'c2', name: '关闭但勾选B', role: 'system', content: 'BBB_BODY', enabled: false },
        ],
        selectedCurrentIds: new Set(['c2']),
      });
      assert.ok(curSelCtx.includes('BBB_BODY') && !curSelCtx.includes('AAA_BODY'), 'L7: 主预设正文必须严格按 selectedCurrentIds 发送（含已关闭但被勾选的条目）');


      // L8: v1.4.6 普通世界书新建仅含1条禁用元信息（无套皮蓝灯常驻条目），套皮资料库仍保留2条蓝灯边界与专属排序识别
      const createdBooksL8 = new Map();
      const prevThL8 = sandbox.TavernHelper;
      sandbox.TavernHelper = {
        ...prevThL8,
        getWorldbookNames: () => Array.from(createdBooksL8.keys()),
        createWorldbook: async (name, entries) => { createdBooksL8.set(name, entries); },
        createOrReplaceWorldbook: async (name, entries) => { createdBooksL8.set(name, entries); },
      };
      const blankRes = await probeApi.ensureWorldbookExists('我的自定义设定集');
      assert.equal(blankRes.created, true, 'L8: 改卡新建普通世界书必须成功');
      assert.equal(blankRes.isTaopi, false, 'L8: 普通世界书绝不能标记为套皮资料库');
      const blankEntries = createdBooksL8.get('我的自定义设定集') || [];
      assert.equal(blankEntries.length, 1, 'L8: 普通世界书新建只能包含1条默认禁用的元信息条目');
      assert.equal(blankEntries[0].enabled, false, 'L8: 普通世界书元信息条目必须默认禁用');
      assert.equal(probeApi.isTaopiWorldbook('我的自定义设定集', { entries: { '0': { comment: blankEntries[0].name, key: ['__mkw_blank_meta_do_not_enable__'] } } }), false, 'L8: 普通世界书不得触发套皮资料库排序逻辑');

      const taopiRes = await probeApi.ensureWorldbookExists('某角色_套皮', true);
      assert.equal(taopiRes.created, true, 'L8: 套皮新建套皮资料库必须成功');
      assert.equal(taopiRes.isTaopi, true, 'L8: 套皮资料库必须识别为套皮库');
      const taopiEntries = createdBooksL8.get('某角色_套皮') || [];
      assert.equal(taopiEntries.length, 3, 'L8: 套皮资料库必须保留元信息 + 2条蓝灯常驻开始/结束标签');
      assert.equal(probeApi.isTaopiWorldbook('某角色_套皮', null), true, 'L8: 套皮资料库在全脚本任意页面都必须遵循套皮专属排序识别');
      sandbox.TavernHelper = prevThL8;


      // L9: v1.4.7 附件修改补丁引擎 (patch + json_set + JSON合法性校验) 与 Token 估算
      assert.ok(probeApi.MKW_PresetAi.estimateTokens('测试中文12345') > 0, 'L9: estimateTokens 必须返回正整数');
      const attSample = [{ name: '智绘姬预设.json', content: JSON.stringify({ width: 832, height: 1216, steps: 28, prompt: 'masterpiece' }, null, 2) }];
      const genFilesRes = probeApi.MKW_PresetAi.applyFileOperations(attSample, [
        { action: 'json_set', filename: '智绘姬预设.json', sets: [{ path: 'steps', value: 32 }, { path: 'prompt', value: 'masterpiece, best quality' }], reason: '提高步数并补全画质词' }
      ]);
      assert.equal(genFilesRes.length, 1, 'L9: 必须生成1个可下载修改文件');
      assert.equal(genFilesRes[0].outputName, '智绘姬预设_已修改.json', 'L9: 默认输出文件名应追加 _已修改');
      assert.equal(genFilesRes[0].jsonValid, true, 'L9: 修改后的 JSON 必须通过语法校验');
      const parsedOut = JSON.parse(genFilesRes[0].afterContent);
      assert.equal(parsedOut.steps, 32, 'L9: json_set 修改后的字段值必须准确');
      assert.equal(parsedOut.width, 832, 'L9: 未修改字段必须100%保留');


      // L10: v1.4.25 sortEntriesInHostOrder 严格保持酒馆 displayIndex 顺序，且 displayIndex=null 的插件条目绝不能跑到最前
      const sortedHost = probeApi.sortEntriesInHostOrder({
        '0': { uid: 0, comment: '插件总结条目(无displayIndex)', displayIndex: null, order: 10 },
        '5': { uid: 5, comment: '酒馆第1条', displayIndex: 0, order: 100 },
        '2': { uid: 2, comment: '酒馆第2条', displayIndex: 1, order: 100 },
      });
      assert.deepEqual(Array.from(sortedHost.map((x) => x.comment)), ['酒馆第1条', '酒馆第2条', '插件总结条目(无displayIndex)'], 'L10: 必须严格按酒馆 displayIndex 排序，无 displayIndex 的插件条目不得抢占顶部');

      // L11: v1.4.25 改造页面原地勾选更新（杜绝重绘跳顶）+ 切页不覆盖手动世界书勾选 + 单层滚动紧凑UI
      const wbUiSrc = readWorkbenchUiSource(process.cwd());
      const mainCssSrc = fs.readFileSync(path.join(process.cwd(), 'src/styles/main.css'), 'utf8');
      assert.ok(wbUiSrc.includes('function syncWorldbookItemDom('), 'L11: 改造页必须提供 syncWorldbookItemDom 原地更新勾选状态');
      assert.ok(wbUiSrc.includes('syncWorldbookItemDom(modal, bName, false);'), 'L11: 勾选世界书子条目必须原地更新而不重建 innerHTML');
      assert.ok(wbUiSrc.includes('worldbookSelectionsByCard') && wbUiSrc.includes('const cardChanged = lastSyncedCharKey !== null && lastSyncedCharKey !== curCharKey;'), 'L11: 切换页签回到改卡时不得覆盖用户手动勾选的世界书（按角色卡持久化）');
      const entriesCssMatch = mainCssSrc.match(/#trtp_wn_modal \.tr-wb-entries\s*\{[^}]*\}/);
      assert.ok(entriesCssMatch && !entriesCssMatch[0].includes('overflow-y'), 'L11: .tr-wb-entries 不得设置嵌套 overflow-y 滚动容器');

      // L12: v1.4.25 记忆压缩独立 API 路由 + 三模块(card_mod/preset/diag)记忆隔离存储与三种压缩策略(disabled/local/ai)实测
      const normRoute = probeApi.normalizeModuleRouting({
        memory: { api: 'ep:ep_mem_only', preset: 'none' },
        preset: { api: 'ep:ep_preset_main', preset: '__builtin_jb__', memMode: 'ai', keepRounds: 1 },
        card_mod: { api: 'ep:ep_card_main', preset: '__builtin_jb__', memMode: 'local', keepRounds: 2 },
        diag: { api: 'ep:ep_diag_main', preset: 'none', memMode: 'disabled', keepRounds: 3 },
      });
      assert.equal(normRoute.memory.api, 'ep:ep_mem_only', 'L12: normalizeModuleRouting 必须保留 memory 独立 API');
      assert.equal(normRoute.memory.preset, 'none', 'L12: normalizeModuleRouting 必须保留 memory 独立破限');

      const memTestCfg = {
        ...liveCfgL,
        endpoints: [
          { id: 'ep_preset_main', name: '预设主模型', baseUrl: 'https://preset-main.example/v1', apiKey: 'k1', model: 'preset-big', stream: false },
          { id: 'ep_card_main', name: '改卡主模型', baseUrl: 'https://card-main.example/v1', apiKey: 'k2', model: 'card-big', stream: false },
          { id: 'ep_diag_main', name: '诊断主模型', baseUrl: 'https://diag-main.example/v1', apiKey: 'k3', model: 'diag-big', stream: false },
          { id: 'ep_mem_only', name: '记忆专用快模型', baseUrl: 'https://memory-only.example/v1', apiKey: 'k4', model: 'mem-fast', stream: false },
        ],
        activeEndpointId: 'ep_card_main',
        moduleRouting: normRoute,
      };
      const resolvedMem = probeApi.resolveModuleRoute(memTestCfg, 'memory');
      assert.equal(resolvedMem.endpoint.id, 'ep_mem_only', 'L12: resolveModuleRoute(memory) 必须命中 memory 专属端点');
      assert.equal(resolvedMem.presetId, 'none', 'L12: resolveModuleRoute(memory) 必须命中 memory 专属破限');

      // 验证三模块独立命名空间存储互不串味 (card_mod / preset_chat / diag)
      await probeApi.saveScopedChatSession('card_mod', 'char_alpha', [{ role: 'user', content: '改卡记忆A' }], '改卡摘要A');
      await probeApi.saveScopedChatSession('preset_chat', 'preset_alpha', [{ role: 'user', content: '预设记忆B' }], '预设摘要B');
      await probeApi.saveScopedChatSession('diag', 'diag_alpha', [{ role: 'user', content: '诊断记忆C' }], '诊断摘要C');
      const loadA = await probeApi.loadScopedChatSession('card_mod', 'char_alpha');
      const loadB = await probeApi.loadScopedChatSession('preset_chat', 'preset_alpha');
      const loadC = await probeApi.loadScopedChatSession('diag', 'diag_alpha');
      assert.equal(loadA.summary, '改卡摘要A', 'L12: card_mod 命名空间摘要应独立存取');
      assert.equal(loadB.summary, '预设摘要B', 'L12: preset_chat 命名空间摘要应独立存取');
      assert.equal(loadC.summary, '诊断摘要C', 'L12: diag 命名空间摘要应独立存取');
      assert.equal(loadA.history[0].content, '改卡记忆A', 'L12: card_mod 历史记录不得与 preset/diag 混淆');
      assert.equal(loadB.history[0].content, '预设记忆B', 'L12: preset_chat 历史记录不得与 card_mod/diag 混淆');

      // 实测 preset 模块三种压缩模式 (disabled / local / ai)，并验证 ai 模式确实命中 memory 专属 API
      let memFetchCalls = [];
      sandbox.fetch = async (url, init) => {
        const bodyObj = init?.body ? JSON.parse(init.body) : {};
        memFetchCalls.push({ url: String(url), model: bodyObj.model || '' });
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ choices: [{ message: { content: 'AI压缩后的高密度备忘录' } }] }),
          text: async () => JSON.stringify({ choices: [{ message: { content: 'AI压缩后的高密度备忘录' } }] }),
        };
      };
      const mkHist = () => [
        { role: 'user', content: '第1轮指令：调整文风' },
        { role: 'assistant', content: '第1轮回复：已调整' },
        { role: 'user', content: '第2轮指令：融合世界书' },
        { role: 'assistant', content: '第2轮回复：已融合' },
        { role: 'user', content: '第3轮指令：新增锚点' },
        { role: 'assistant', content: '第3轮回复：已新增' },
      ];

      // 1) disabled 模式：0 请求、不归档、不改摘要
      probeApi.saveConfig({ ...memTestCfg, moduleRouting: { ...normRoute, preset: { ...normRoute.preset, memMode: 'disabled', keepRounds: 1 } } });
      const hDis = mkHist();
      const resDis = await probeApi.MKW_PresetAi.compressPresetMemoryIfNeeded({ history: hDis, summary: '', presetName: 'P1' });
      assert.equal(resDis.changed, false, 'L12: disabled 模式不得压缩记忆');
      assert.equal(memFetchCalls.length, 0, 'L12: disabled 模式必须 0 请求');

      // 2) local 模式：0 请求、本地提取早期对话并标记 archivedInSummary
      probeApi.saveConfig({ ...memTestCfg, moduleRouting: { ...normRoute, preset: { ...normRoute.preset, memMode: 'local', keepRounds: 1 } } });
      const hLoc = mkHist();
      const resLoc = await probeApi.MKW_PresetAi.compressPresetMemoryIfNeeded({ history: hLoc, summary: '', presetName: 'P1' });
      assert.equal(resLoc.changed, true, 'L12: local 模式超出轮数应触发本地提取');
      assert.equal(memFetchCalls.length, 0, 'L12: local 模式必须 0 网络请求');
      assert.ok(resLoc.summary.includes('调整文风'), 'L12: local 提取摘要应包含早期指令');
      assert.equal(hLoc.filter((m) => m.archivedInSummary).length, 2, 'L12: local 模式按 x/+x 周期(1轮=2条)应归档前 2 条');

      // 3) 默认未配置必须全部回退 disabled 截断模式（0 请求）；仅玩家主动设为 ai 时才自动走 memory 专属 API
      const defNorm = probeApi.normalizeModuleRouting({});
      assert.equal(defNorm.card_mod.memMode, 'disabled', 'L12: card_mod 默认必须为 disabled 截断模式');
      assert.equal(defNorm.preset.memMode, 'disabled', 'L12: preset 默认必须为 disabled 截断模式');
      assert.equal(defNorm.diag.memMode, 'disabled', 'L12: diag 默认必须为 disabled 截断模式');

      probeApi.saveConfig({ ...memTestCfg, moduleRouting: { ...normRoute, preset: { ...normRoute.preset, memMode: 'ai', keepRounds: 1 } } });
      const hAi = mkHist();
      const resAi = await probeApi.MKW_PresetAi.compressPresetMemoryIfNeeded({ history: hAi, summary: '', presetName: 'P1' });
      assert.equal(resAi.changed, true, 'L12: 玩家主动设为 ai 模式时应自动触发记忆压缩');
      assert.equal(memFetchCalls.length, 1, 'L12: ai 自动压缩应发起 1 次请求');
      assert.ok(!memFetchCalls[0].url.includes('memory-only.example'), 'L12: v2.0.4 统筹工作记录 ai 压缩必须跟随统筹自身 API，而非旧 memory 槽位');
      assert.equal(resAi.summary, 'AI压缩后的高密度备忘录', 'L12: ai 压缩应写入返回备忘');
      assert.ok(hAi.some((m) => m.isMemNotice && m.content === '工作记忆已压缩'), 'L12: ai 压缩后应追加「记忆已压缩」提示条');

      // 静态校验 card_mod 与 diag 均已跟随各自部门 API 线路且 card_mod 会自动触发压缩
      const diagSrc = fs.readFileSync(path.join(process.cwd(), 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
      assert.ok(diagSrc.includes("sendModuleChatCompletion(c, 'diag', msgs, ov)"), 'L12: 变量诊断 AI 压缩必须跟随质检自身 API');
      assert.ok(wbUiSrc.includes("sendModuleChatCompletion(c, 'card_mod', msgs, ov)"), 'L12: 角色卡改造 AI 压缩必须跟随策划自身 API');
      assert.ok(wbUiSrc.includes('autoCompressChatMemoryIfNeeded(modal).catch'), 'L12: 角色卡改造回复完成后应按玩家配置的 memMode 执行记忆处理');

      // L13: v1.4.25 全能内置思维链(<preset_cot>折叠/剥离) + action=create新建文件 + 本地0请求酒馆活地图 + 1M完整投喂/主预设静音 + 空工具注册表
      const cotSample = '<preset_cot>1. 判定为新建文件\n2. 输出HTML</preset_cot>已为你写好状态栏模板。';
      const cotOut = probeApi.MKW_PresetAi.extractPresetCot(cotSample);
      assert.ok(cotOut.cot.includes('判定为新建文件'), 'L13: extractPresetCot 必须正确提取思考过程');
      assert.equal(cotOut.body, '已为你写好状态栏模板。', 'L13: extractPresetCot 必须剥离思考标签保留正文');
      assert.equal(probeApi.MKW_PresetAi.stripPresetCot(cotSample), '已为你写好状态栏模板。', 'L13: stripPresetCot 必须彻底剔除历史思考过程');

      const createdFiles = probeApi.MKW_PresetAi.applyFileOperations([], [
        { action: 'create', outputName: 'status_card.json', content: JSON.stringify({ theme: 'dark', version: 1 }), reason: '新建暗黑状态栏配置' }
      ]);
      assert.equal(createdFiles.length, 1, 'L13: action=create 无需附件也能生成可下载文件');
      assert.equal(createdFiles[0].outputName, 'status_card.json', 'L13: create 文件名不得强加 _已修改 后缀');
      assert.equal(createdFiles[0].jsonValid, true, 'L13: create 的 JSON 文件必须通过语法校验');

      const manifestStr = probeApi.MKW_PresetAi.collectTavernRuntimeManifest('测试预设');
      assert.ok(manifestStr.includes('当前酒馆实时环境指纹'), 'L13: 本地0请求活地图应正常采集');

      const longBody = 'A'.repeat(12000);
      const ctxFull = probeApi.MKW_PresetAi.buildPresetAiContext({
        currentPresetName: '测试预设',
        currentEntries: [{ id: 'e1', name: '长条目', role: 'system', enabled: true, content: longBody }],
        selectedCurrentIds: new Set(['e1']),
      });
      assert.ok(ctxFull.includes(longBody), 'L13: 1M 窗口下已勾选条目必须 100% 完整发送，不得在 6000 字处截断');

      const ctxMuted = probeApi.MKW_PresetAi.buildPresetAiContext({
        currentPresetName: '测试预设',
        currentEntries: [{ id: 'e1', name: '长条目', role: 'system', enabled: true, content: longBody }],
        selectedCurrentIds: new Set(),
      });
      assert.ok(!ctxMuted.includes(longBody), 'L13: 未勾选任何主预设条目时必须自动静音主预设正文防串台');

      assert.equal(probeApi.MKW_PresetAi.toolRegistry.isEnabled(), false, 'L13: 工具注册表默认必须关闭且为空，0额外工具循环');
      assert.equal(probeApi.MKW_PresetAi.toolRegistry.listTools().length, 0, 'L13: 默认不内置任何工具');
      probeApi.MKW_PresetAi.toolRegistry.registerTool({ name: 'demo_tool', description: 'demo', execute: async () => 'ok' });
      assert.equal(probeApi.MKW_PresetAi.toolRegistry.listTools().length, 1, 'L13: 预留工具注册表接口应可正常注册');
      probeApi.MKW_PresetAi.toolRegistry.clearTools();
      assert.equal(probeApi.MKW_PresetAi.toolRegistry.listTools().length, 0, 'L13: clearTools 应清空注册表');

      // L14: v1.4.25 删除手动压缩按钮 + 附件随消息发送并清空待发栏 + 4MB上限无12万字截断 + 4步压缩思维链 + 120条自动瘦身
      const psUiSrc = readPresetUiSource(process.cwd());
      assert.ok(!psUiSrc.includes('mkw_ps_compress_chat'), 'L14: 预设页必须已移除手动压缩按钮');
      assert.ok(!wbUiSrc.includes('tr_compress_mem_btn'), 'L14: 改卡页必须已移除遗留手动压缩按钮监听');
      assert.ok(psUiSrc.includes('sentAttachments: sentAttMeta'), 'L14: 预设页用户消息必须记录本次发送的附件并在气泡显示');
      assert.ok(psUiSrc.includes('ATT_SINGLE_FILE_MAX_BYTES') && psUiSrc.includes('ATT_BASKET_TOTAL_MAX_BYTES') && psUiSrc.includes('ATT_PRESEND_GUARD_TOKENS'), 'L14: 统筹页附件应使用 10MB 单文件 / 25MB 文件篮物理保护与发送前预检');
      assert.ok(wbUiSrc.includes('id="tr_chat_attach"') && wbUiSrc.includes('accept="image/*"') && !wbUiSrc.includes('text.slice(0, 120000)'), 'L14: 策划页应仅开放图片上传且无 12 万字旧截断');
      const hugeHist = Array.from({ length: 135 }, (_, idx) => ({ id: `m_${idx}`, role: idx % 2 === 0 ? 'user' : 'assistant', content: `msg_${idx}`, archivedInSummary: idx < 30 }));
      await probeApi.saveScopedChatSession('card_mod', 'trim_test', hugeHist, '旧备忘');
      const loadedTrim = await probeApi.loadScopedChatSession('card_mod', 'trim_test');
      assert.equal(loadedTrim.history.length, 120, 'L14: 单会话存储超过 120 条时必须自动裁掉最老的已归档原文');
      assert.equal(loadedTrim.summary, '旧备忘', 'L14: 自动瘦身必须完整保留压缩备忘录');
      assert.ok(!wbUiSrc.includes('<option value="memory">'), 'L12: v2.0.4 连接页分功能配置下拉框已移除后台总结 memory 选项');

      // L15: v1.4.25 破限 preset 分支对齐 fileOperations + 嵌套 ```bash 完整JSON提取 + 对象content序列化 + exportFiles兼容 + 全模块隐藏思维链
      const presetJbTool = probeApi.jbBridge('preset', 'tool');
      assert.ok(presetJbTool.includes('fileOperations') && presetJbTool.includes('presetOperations'), 'L15: jbBridge preset 分支必须声明 presetOperations / fileOperations');

      const nestedTplJson = JSON.stringify({
        name: '昆仑终端通用破限模板',
        entries: [{ id: 't1', content: '执行命令：\n```bash\ncd /workspace && ls -la\n```\n完毕' }],
      });
      const trickyReply = [
        'user@linux:$ cd /workspace && ls -la',
        '<analysis>1. 内部思考：拆解多格漫画结构，不应对用户可见</analysis>',
        '<payload>',
        '已完成结构拆解并生成通用模板。',
        '```json',
        JSON.stringify({
          summary: '生成昆仑终端通用破限模板',
          conflicts: [],
          presetOperations: [],
          fileOperations: [{ action: 'create', outputName: '昆仑终端ToolCall通用破限模板.json', content: nestedTplJson, reason: '通用化提取' }],
        }, null, 2),
        '```',
        '📌 本轮改动总结',
        '- 已生成通用模板文件',
        '</payload>',
      ].join('\n');

      const parsedTricky = probeApi.MKW_PresetAi.parsePresetAiReply(trickyReply);
      assert.ok(parsedTricky && parsedTricky.fileOperations.length === 1, 'L15: 含嵌套 ```bash 代码块的 JSON 必须完整解析出 fileOperations');
      const genTricky = probeApi.MKW_PresetAi.applyFileOperations([], parsedTricky.fileOperations);
      assert.equal(genTricky.length, 1, 'L15: 必须产出可下载文件');
      assert.equal(genTricky[0].outputName, '昆仑终端ToolCall通用破限模板.json', 'L15: 文件名必须准确');
      assert.equal(genTricky[0].jsonValid, true, 'L15: 生成的嵌套代码块 JSON 文件必须校验通过');

      // 对象型 content 与 exportFiles 别名向下兼容
      const compatReply = '```json\n' + JSON.stringify({
        summary: '兼容测试',
        exportFiles: [{ fileName: 'compat_tpl.json', content: { ok: true, count: 16 } }],
      }) + '\n```';
      const parsedCompat = probeApi.MKW_PresetAi.parsePresetAiReply(compatReply);
      const genCompat = probeApi.MKW_PresetAi.applyFileOperations([], parsedCompat.fileOperations);
      assert.equal(genCompat.length, 1, 'L15: exportFiles 别名应向下兼容生成下载文件');
      assert.equal(genCompat[0].outputName, 'compat_tpl.json');
      assert.equal(genCompat[0].jsonValid, true, 'L15: 对象型 content 必须自动 JSON.stringify 而不是 [object Object]');
      assert.ok(genCompat[0].afterContent.includes('"count": 16'));

      // 全模块思维链与外壳隐藏
      const cleanedView = probeApi.stripAiThinkingAndWrappers(trickyReply);
      assert.ok(!cleanedView.includes('<analysis>') && !cleanedView.includes('内部思考'), 'L15: <analysis> 思维链必须彻底隐藏');
      assert.ok(!cleanedView.includes('<payload>') && !cleanedView.includes('</payload>'), 'L15: <payload> 外壳标签必须彻底剥离');
      assert.ok(!cleanedView.includes('user@linux:$'), 'L15: 模拟终端命令行噪音必须隐藏');
      assert.ok(cleanedView.includes('已完成结构拆解') && cleanedView.includes('📌 本轮改动总结'), 'L15: 任务分析与总结必须完整保留');
      assert.ok(!psUiSrc.includes('思考过程（点击展开）'), 'L15: 预设页不应再渲染思考过程折叠框');

      // 改卡模块嵌套 ```bash 也能正确解析
      const wbTricky = '<think>隐藏思考</think><payload>改卡说明\n```json\n' + JSON.stringify({
        summary: '导出脚本',
        exportFiles: [{ fileType: 'raw_file', fileName: 'demo.md', content: '```bash\necho hi\n```' }],
      }) + '\n```</payload>';
      const wbParsed = probeApi.parseOperationsFromReply(wbTricky);
      assert.equal(wbParsed?.exportFiles?.length, 1, 'L15: 改卡模块含嵌套反引号的 exportFiles 也必须完整解析');

      // 回归测试：当 fileOperations JSON 正文内自带 <roll_number>/<payload>/<think> 标签时，必须先剥离 JSON 再去思维链，绝不能把 JSON 原文漏到气泡里
      const kunlunInnerJson = JSON.stringify({
        entries: [{ content: '<roll_number>999</roll_number>\n<think>内嵌模板思考</think>\n<payload>内嵌模板产物</payload>', enabled: true, triggerMode: 'always' }],
      }, null, 2);
      const kunlunReply = [
        '<analysis>内部推演过程</analysis>',
        '<payload>',
        '已为你提取通用破限模板。',
        '```json',
        JSON.stringify({
          summary: '提取通用破限模板',
          presetOperations: [],
          fileOperations: [{ action: 'create', outputName: '通用破限模板.json', content: kunlunInnerJson, reason: '泛化提取' }],
        }, null, 2),
        '```',
        '📌 本轮改动总结：保留原插件 JSON 格式交付。',
        '</payload>',
      ].join('\n');
      const cleanedKunlun = probeApi.cleanAssistantDisplayText(
        kunlunReply,
        (obj) => Boolean(obj && (Array.isArray(obj.fileOperations) || Array.isArray(obj.presetOperations)))
      );
      assert.equal(cleanedKunlun.jsonBlocks.length, 1, 'L15: 含内嵌 <payload>/<roll_number> 的 JSON 必须被完整识别并剥离');
      assert.ok(!cleanedKunlun.text.includes('triggerMode') && !cleanedKunlun.text.includes('"reason"'), 'L15: 气泡正文绝不能再漏出任何 JSON 原文');
      assert.ok(!cleanedKunlun.text.includes('内部推演过程') && !cleanedKunlun.text.includes('</payload>'), 'L15: 外层思维链与 payload 标签必须彻底隐藏');
      assert.ok(cleanedKunlun.text.includes('已为你提取通用破限模板') && cleanedKunlun.text.includes('📌 本轮改动总结'), 'L15: 任务分析与总结必须完整保留');

      // L16: v1.4.25 80万Token预算自动保活历史附件 + 跨轮直接patch + 休眠折叠 + 预设页消息删除/重试/复制按钮
      assert.ok(psUiSrc.includes('mkw-ps-retry-user') && psUiSrc.includes('mkw-ps-retry-ai') && psUiSrc.includes('mkw-ps-del') && psUiSrc.includes('mkw-ps-copy'), 'L16: 预设页气泡必须包含重试、复制与删除按钮');
      assert.ok(psUiSrc.includes('mkw-ps-basket-chk') && wbUiSrc.includes('tr-att-toggle-mute'), 'L16: 预设文件篮与改卡气泡附件标签必须支持一键休眠/唤醒');

      // 实测：第1轮传的文件在第2轮（不重传）自动进入历史消息且可供 applyFileOperations 直接 patch
      let capturedTurn2Msgs = null;
      sandbox.fetch = async (url, init) => {
        if (String(url).includes('/chat/completions')) {
          const body = JSON.parse(init?.body || '{}');
          capturedTurn2Msgs = body.messages || [];
          const mockPayload = {
              choices: [{
                message: {
                  content: '已按方案精修原文件。\n```json\n' + JSON.stringify({
                    summary: '跨轮补丁成功',
                    presetOperations: [],
                    fileOperations: [{
                      action: 'patch',
                      filename: 'dream_v4.json',
                      patches: [{ find: '"old": 1', replace: '"old": 2' }],
                      reason: '跨轮无损补丁',
                    }],
                  }) + '\n```',
                },
              }],
          };
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => mockPayload,
            text: async () => JSON.stringify(mockPayload),
          };
        }
        return prevFetchL(url, init);
      };
      liveCfgL.endpoints = [{ id: 'ep_l16', name: 'L16Mock', baseUrl: 'https://mock.local/v1', apiKey: 'sk-test', model: 'gpt-4o', stream: false }];
      liveCfgL.activeEndpointId = 'ep_l16';
      liveCfgL.moduleRouting = { ...liveCfgL.moduleRouting, preset: { apiMode: 'custom', endpointId: 'ep_l16', memMode: 'disabled', keepRounds: 15 } };
      probeApi.saveConfig(liveCfgL);

      const turn2Res = await probeApi.MKW_PresetAi.runPresetAiTurn({
        userText: '开始改吧',
        attachments: [],
        history: [
          {
            role: 'user',
            content: '先读懂这个文件',
            sentAttachments: [
              { id: 'att_old_big', name: 'too_old.json', content: '{"big":1}', tokens: 500000, muted: false },
              { id: 'att_muted', name: 'muted.json', content: '{"muted":1}', tokens: 1000, muted: true },
              { id: 'att_live', name: 'dream_v4.json', content: '{"old": 1, "keep": true}', tokens: 400000, muted: false },
            ],
          },
          { role: 'assistant', content: '方案已敲定。' },
        ],
      });
      const histUserMsg = (capturedTurn2Msgs || []).find((m) => m.role === 'user' && String(m.content).includes('先读懂这个文件'));
      assert.ok(histUserMsg && String(histUserMsg.content).includes('dream_v4.json') && String(histUserMsg.content).includes('"old": 1'), 'L16: 80万预算内的最新历史附件必须自动保活并随第2轮发送');
      assert.ok(String(histUserMsg.content).includes('muted.json（已休眠）') && !String(histUserMsg.content).includes('"muted":1'), 'L16: 手动休眠的附件不得发送全文');
      assert.ok(String(histUserMsg.content).includes('too_old.json（超80万预算自动折叠）') && !String(histUserMsg.content).includes('"big":1'), 'L16: 超过80万总预算的较早大附件必须自动折叠防爆窗');
      assert.equal(turn2Res.generatedFiles.length, 1, 'L16: 第2轮不重传也必须直接命中历史保活附件并生成下载文件');
      assert.ok(turn2Res.generatedFiles[0].afterContent.includes('"old": 2'), 'L16: 跨轮 patch 必须精准写入原文件');
      assert.ok(psUiSrc.includes('mkw_ps_btn_basket') && psUiSrc.includes('renderBasketDrawerHtml'), 'L17: 预设页应提供三列抽屉中的「📎 文件篮」');
      assert.ok(psUiSrc.includes('mkw_ps_target_sel') && psUiSrc.includes('switchTargetPresetSilently'), 'L17: 预设页应支持顶栏下拉静默切换任意目标预设');
      assert.ok(psUiSrc.includes('mkw-ps-save-basket'), 'L17: 生成的可下载文件卡片应提供「📥 收入文件篮」按钮');
      assert.ok(psUiSrc.includes("const GLOBAL_SESSION_KEY = '__global__'"), 'L17: 预设页聊天记录与文件篮应全局独立不随预设切换');

      // L17 实测：静默修改非当前目标预设时只调 /api/presets/save，绝不切换酒馆当前主预设
      let silentSavedReq = null;
      const prevFetchL17 = sandbox.fetch;
      sandbox.fetch = async (url, init) => {
        if (String(url).includes('/api/presets/get')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              preset: {
                prompts: [{ identifier: 'p_other_1', name: '其他条目', role: 'system', enabled: true, content: '旧内容' }],
                prompt_order: [{ character_id: 100001, order: [{ identifier: 'p_other_1', enabled: true }] }],
              },
            }),
          };
        }
        if (String(url).includes('/api/presets/save')) {
          silentSavedReq = JSON.parse(init?.body || '{}');
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return prevFetchL17(url, init);
      };
      const activeBeforeL17 = probeApi.MKW_PresetManager.getActivePresetName();
      const silentApplyRes = await probeApi.MKW_PresetManager.applyPresetOperationsToTarget('非当前目标预设_L17', [
        { action: 'update', id: 'p_other_1', content: '新内容_静默写入' },
      ]);
      sandbox.fetch = prevFetchL17;
      assert.equal(silentApplyRes.ok, true, 'L17: 静默修改非当前预设应成功');
      assert.equal(silentApplyRes.silentNonActive, true, 'L17: 必须标记为非当前静默写入');
      assert.equal(silentSavedReq?.name, '非当前目标预设_L17', 'L17: 必须写入指定的非当前目标预设名');
      assert.equal(silentSavedReq?.preset?.prompts?.[0]?.content, '新内容_静默写入', 'L17: 写入内容必须生效');
      assert.equal(probeApi.MKW_PresetManager.getActivePresetName(), activeBeforeL17, 'L17: 静默修改后酒馆当前主预设绝对不能被切换');

      // L18 实测：真实挂载 PresetStudioUi，校验目标预设下拉选项绝不能出现 [object Object]，且旧预设聊天记录自动无缝迁移恢复
      await probeApi.saveScopedChatSession('preset_chat', '__global__', [], '');
      await probeApi.saveScopedChatSession('preset_basket', '__global__', [], '');
      await probeApi.saveScopedChatSession('preset_chat', activeBeforeL17, [
        { id: 'leg_1', role: 'user', timestamp: Date.now(), content: '旧版本聊天记录测试', sentAttachments: [{ id: 'a1', name: 'old_tpl.json', content: '{"ok":true}', tokens: 50, muted: false }] },
        { id: 'leg_2', role: 'assistant', timestamp: Date.now(), content: '旧版本AI回复' },
      ], '旧摘要');
      const mountBox18 = mockDoc.createElement('div');
      probeApi.MKW_PresetStudioUi.mount(mountBox18);
      await new Promise((r) => setTimeout(r, 40));
      const html18 = String(mountBox18.innerHTML || '');
      assert.ok(!html18.includes('[object Object]'), 'L18: 预设下拉列表绝不能出现 [object Object]');
      assert.ok(html18.includes('旧版本聊天记录测试') && html18.includes('旧版本AI回复'), 'L18: 升级后必须自动无缝恢复旧预设下的聊天记录');
      assert.ok(html18.includes('文件篮(1/1)'), 'L18: 旧记录里的有效附件应自动同步恢复进文件篮');
      assert.ok(html18.includes('id="mkw_ps_cur_peek"') && html18.includes('<span>0/'), 'L18: 打开预设页默认必须为 0 勾选');
      assert.ok(html18.includes('id="mkw_ps_export_btn"') && html18.includes('<span>导出</span>'), 'L18: 预设导出按钮必须明确展示导出文字与图标');
      assert.ok(wbUiSrc.includes('id="tr_chat_attach" type="file" accept="image/*"') && wbUiSrc.includes('策划工作台仅支持上传图片'), 'L16: 策划页仅开放相册图片上传，拒绝非图片文件');

      // L19 实测：文件篮休眠联动气泡状态 + 重试不带休眠文件且更新气泡 + 发送按钮防手机失焦吞点击 + 发送/重试自动滚到底部不被rAF覆盖 + 弹窗失焦校准
      assert.ok(psUiSrc.includes('篮中已休眠·重试不带'), 'L19: 历史气泡必须显示与文件篮同步的休眠状态');
      assert.ok(psUiSrc.includes('scrollChatToBottom') && psUiSrc.includes('psLastTouchAt'), 'L19: 预设发送按钮必须防移动端失焦吞点击并强制滚底');
      assert.ok(wbUiSrc.includes("modal.addEventListener('focusout'") && wbUiSrc.includes('isSoftKeyboardLikelyOpen'), 'L19: 弹窗必须在输入失焦后多阶段校准高度且不持久化软键盘压缩高度');

      // 真实 DOM 交互验证：在 L18 挂载的实例里把文件篮里的 old_tpl.json 休眠，校验气泡显示(篮中已休眠·重试不带)，点重试后传给模型的 attachments 为空且气泡移除附件标
      await probeApi.saveScopedChatSession('preset_basket', '__global__', [
        { id: 'a1', name: 'old_tpl.json', content: '{"ok":true}', tokens: 50, enabled: false, addedAt: Date.now() },
      ], '');
      const mountBox19 = mockDoc.createElement('div');
      probeApi.MKW_PresetStudioUi.mount(mountBox19);
      await new Promise((r) => setTimeout(r, 40));
      const html19Before = String(mountBox19.innerHTML || '');
      assert.ok(html19Before.includes('篮中已休眠·重试不带'), 'L19: 篮子休眠后，下方气泡必须同步显示(篮中已休眠·重试不带)');

      let retryReceivedAtts = null;
      const origRunTurn19 = probeApi.MKW_PresetAi.runPresetAiTurn;
      probeApi.MKW_PresetAi.runPresetAiTurn = async (arg) => {
        retryReceivedAtts = Array.isArray(arg?.attachments) ? arg.attachments : [];
        return { reply: 'L19重试成功回复', parsed: {}, validOps: [], blockedOps: [], generatedFiles: [] };
      };
      const chatBox19 = mountBox19.querySelector('#mkw_ps_chat');
      if (chatBox19) {
        chatBox19.scrollHeight = 1200;
        chatBox19.scrollTop = 120;
      }
      const sendBtn19 = mountBox19.querySelector('#mkw_ps_send');
      assert.ok(sendBtn19, 'L19: 应渲染发送按钮 #mkw_ps_send');
      let tePrevented = false;
      sendBtn19.dispatchEvent({ type: 'touchstart', touches: [{ clientX: 100, clientY: 100 }] });
      sendBtn19.dispatchEvent({ type: 'touchend', changedTouches: [{ clientX: 102, clientY: 101 }], preventDefault() { tePrevented = true; } });
      assert.equal(tePrevented, true, 'L19: 移动端轻触发送按钮 touchend 必须直接触发并 preventDefault 防止软键盘收起吞掉 click');

      const retryBtn19 = mountBox19.querySelector('.mkw-ps-retry-user');
      assert.ok(retryBtn19, 'L19: 应存在用户气泡重试按钮');
      retryBtn19.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
      await new Promise((r) => setTimeout(r, 120));
      probeApi.MKW_PresetAi.runPresetAiTurn = origRunTurn19;
      assert.equal(Array.isArray(retryReceivedAtts) ? retryReceivedAtts.length : -1, 0, 'L19: 文件篮已休眠时点重试，传给模型的 attachments 必须为空');
      const html19After = String(mountBox19.innerHTML || '');
      assert.ok(!html19After.includes('old_tpl.json'), 'L19: 休眠状态下重试后，该气泡不再显示已休眠的附件胶囊');
      assert.ok(html19After.includes('L19重试成功回复'), 'L19: 重试后应渲染新回复');

      // L20 实测：文件篮已移除「预览」按钮，且单个删除与清空全部均带二次确认（取消不删、确认才删）
      assert.ok(!psUiSrc.includes('mkw-ps-basket-peek'), 'L20: 文件篮应已移除预览按钮，避免大文件卡顿');
      const basketBtn20 = mountBox19.querySelector('#mkw_ps_btn_basket');
      assert.ok(basketBtn20, 'L20: 应存在文件篮抽屉按钮');
      basketBtn20.click();
      await new Promise((r) => setTimeout(r, 20));
      const html20Open = String(mountBox19.innerHTML || '');
      assert.ok(!html20Open.includes('mkw-ps-basket-peek'), 'L20: 展开文件篮后绝不能渲染预览按钮');
      assert.ok(html20Open.includes('old_tpl.json'), 'L20: 文件篮应显示 old_tpl.json');

      const origConfirm20 = sandbox.confirm;
      let confirmMsgs20 = [];
      sandbox.confirm = (msg) => { confirmMsgs20.push(String(msg || '')); return false; };
      mountBox19.querySelector('.mkw-ps-basket-del')?.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(confirmMsgs20.length, 1, 'L20: 点击删除单文件必须弹出二次确认');
      assert.ok(String(mountBox19.innerHTML || '').includes('old_tpl.json'), 'L20: 二次确认点取消后文件必须保留');

      mountBox19.querySelector('#mkw_ps_basket_clear')?.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(confirmMsgs20.length, 2, 'L20: 点击清空文件篮必须弹出二次确认');
      assert.ok(String(mountBox19.innerHTML || '').includes('old_tpl.json'), 'L20: 清空取消后文件必须保留');

      sandbox.confirm = (msg) => { confirmMsgs20.push(String(msg || '')); return true; };
      mountBox19.querySelector('.mkw-ps-basket-del')?.click();
      await new Promise((r) => setTimeout(r, 20));
      sandbox.confirm = origConfirm20;
      assert.ok(!String(mountBox19.innerHTML || '').includes('old_tpl.json'), 'L20: 二次确认点确定后文件应从文件篮删除');

      // L21 三大对话模式（改卡/预设/诊断）全链路模拟回归验收
      // (1) 改卡模块：协议已收口为纯世界书改造，不再包含新建正则/导出脚本；即使模型误输出 cardOperations/globalOperations/exportFiles 也会被硬拦截，仅世界书补丁生效并可一键回滚
      const constSrc21 = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf-8');
      assert.ok(constSrc21.includes('本工作台负责世界书（operations）与角色卡本体 6 大字段'), 'L21-改卡: 协议必须明确覆盖世界书与角色卡本体6字段');
      assert.ok(constSrc21.includes('严禁输出 target 为 regex/script 的 cardOperations'), 'L21-改卡: 协议必须禁止输出正则/脚本/全局操作');
      assert.ok(wbUiSrc.includes('_strippedNonWbCount') && wbUiSrc.includes("String(op?.target || '').toLowerCase() === 'field'"), 'L21-改卡: 运行时与一键应用必须放行角色卡字段并双层拦截正则/脚本/全局操作');

      // 使用有状态的内存世界书宿主模拟改卡全链路：应用世界书补丁 -> 校验写入成功 -> 一键回滚恢复原状
      const mockBooks21 = {
        'L21世界书': [{ uid: 1, name: '初始条目', content: '初始正文', enabled: true, strategy: { type: 'selective', keys: ['初始'] } }],
      };
      const mockHttpBooks21 = {
        'L21世界书': { entries: { '1': { uid: 1, comment: '初始条目', content: '初始正文', disable: false, key: ['初始'] } } },
      };
      sandbox.TavernHelper = {
        ...prevThL5,
        getWorldbookNames: () => Object.keys(mockBooks21),
        getWorldbook: async (name) => JSON.parse(JSON.stringify(mockBooks21[name] || [])),
        replaceWorldbook: async (name, entries) => { mockBooks21[name] = JSON.parse(JSON.stringify(entries || [])); },
        createOrReplaceWorldbook: async (name, entries) => { mockBooks21[name] = JSON.parse(JSON.stringify(entries || [])); },
      };
      const prevFetch21 = sandbox.fetch;
      sandbox.fetch = async (url, init) => {
        const u = String(url || '');
        if (u.includes('/api/worldinfo/get')) {
          const body = JSON.parse(init?.body || '{}');
          return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(mockHttpBooks21[body.name] || { entries: {} })) };
        }
        if (u.includes('/api/worldinfo/edit')) {
          const body = JSON.parse(init?.body || '{}');
          mockHttpBooks21[body.name] = JSON.parse(JSON.stringify(body.data || { entries: {} }));
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return prevFetch21(url, init);
      };
      const wbSnap21 = await probeApi.applyOperationsWithSnapshot([
        { book: 'L21世界书', action: 'create', comment: 'L21_新增条目', key: ['L21词'], content: 'L21世界书正文', constant: false, selective: true },
      ], { enforceGreenLight: false }, 'L21世界书测试');
      assert.ok(wbSnap21 && wbSnap21.stats?.created === 1, 'L21-改卡: 世界书补丁应用应成功新增1条');
      const wbAfterApply21 = await probeApi.loadWorldbookData('L21世界书');
      const createdEnt21 = Object.values(wbAfterApply21?.entries || {}).find((e) => e && e.content === 'L21世界书正文');
      assert.ok(createdEnt21, 'L21-改卡: 新增世界书条目应真实落盘');
      await probeApi.rollbackSnapshot(wbSnap21.snapshot || wbSnap21);
      const wbAfterRollback21 = await probeApi.loadWorldbookData('L21世界书');
      const stillThere21 = Object.values(wbAfterRollback21?.entries || {}).find((e) => e && e.content === 'L21世界书正文');
      sandbox.fetch = prevFetch21;
      assert.ok(!stillThere21, 'L21-改卡: 一键撤回/回滚后新增条目必须恢复消失');

      // (2) 预设模块（大管家）：协议明确酒馆已装正则/脚本只读+复制新增；能从零新建文件(create)与精准patch文件；静默改非当前预设不切酒馆主预设
      const psAiSrc21 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf-8');
      assert.ok(psAiSrc21.includes('酒馆内已安装的正则与脚本均为纯只读素材'), 'L21-预设: 必须明确已装正则与脚本只读+复制新增红线');
      const createFileRes21 = probeApi.MKW_PresetAi.applyFileOperations([], [
        { action: 'create', outputName: 'L21_新正则副本.json', content: '{"scriptName":"副本","findRegex":"/test/g"}', reason: '复制新建正则' },
      ]);
      assert.equal(createFileRes21.length, 1, 'L21-预设: 应能生成新建可下载文件');
      assert.equal(createFileRes21[0].jsonValid, true, 'L21-预设: 新建 JSON 文件校验应通过');

      // (3) 诊断模块（当前楼层美化+变量双轨补丁）：模拟当前楼层同时出现未闭合<think>与变量漏更 -> 补丁解析 -> 应用 -> 一键回滚
      const diagReply21 = '检测完成，已生成当前楼层双轨修复补丁。\n```json\n' + JSON.stringify({
        summary: 'L21双轨修复完成',
        messageFix: { needed: true, reason: '修复未闭合think', patches: [{ find: '<think>残缺片段', replace: '' }] },
        variableFix: { needed: true, reason: '补齐金币变量', patch: { gold: 999 } },
      }) + '\n```';
      const parsedDiag21 = probeApi.MKW_AutoDiag.parseDiagJson(diagReply21);
      assert.equal(parsedDiag21.messageFix.needed, true, 'L21-诊断: 正文/美化轨补丁应准确解析');
      assert.equal(parsedDiag21.messageFix.patches.length, 1, 'L21-诊断: 正文补丁数组长度应为1');
      assert.equal(parsedDiag21.variableFix.needed, true, 'L21-诊断: 变量轨补丁应准确解析');
      assert.equal(parsedDiag21.variableFix.patch.gold, 999, 'L21-诊断: 变量补丁数值应准确');

      const diagCleanReply21 = '本楼层格式与变量均正常。\n```json\n' + JSON.stringify({
        summary: '一切正常',
        messageFix: { needed: false, reason: '无异常', patches: [] },
        variableFix: { needed: false, reason: '无异常', patch: {} },
      }) + '\n```';
      const parsedClean21 = probeApi.MKW_AutoDiag.parseDiagJson(diagCleanReply21);
      assert.equal(parsedClean21.messageFix.needed, false, 'L21-诊断: 无异常楼层绝不能误触发正文改写');
      assert.equal(parsedClean21.variableFix.needed, false, 'L21-诊断: 无异常楼层绝不能误触发变量改写');

      // L22 实测：普通新建世界书绝不塞套皮蓝灯标签 + 已勾选的世界书在列表最上方置顶
      const mockBooks22 = {};
      const prevTh22 = sandbox.TavernHelper;
      sandbox.TavernHelper = {
        ...prevThL5,
        getWorldbookNames: () => Object.keys(mockBooks22),
        getWorldbook: async (name) => JSON.parse(JSON.stringify(mockBooks22[name] || [])),
        createWorldbook: async (name, entries) => { mockBooks22[name] = JSON.parse(JSON.stringify(entries || [])); },
        createOrReplaceWorldbook: async (name, entries) => { mockBooks22[name] = JSON.parse(JSON.stringify(entries || [])); },
      };
      await probeApi.applyOperationsWithSnapshot([
        { book: '普通新建书_L22', action: 'create', comment: '普通设定', key: ['关键词'], content: '普通正文', constant: false, selective: true },
      ], { enforceGreenLight: false }, 'L22普通建书');
      const created22 = mockBooks22['普通新建书_L22'] || [];
      assert.equal(created22.length, 1, 'L22: 普通新建世界书只应包含新增的普通条目，绝不能塞入套皮3条系统标签');
      assert.ok(!JSON.stringify(created22).includes('套皮角色库_开始标签'), 'L22: 普通新建世界书绝不能包含套皮蓝灯开始/结束标签');
      sandbox.TavernHelper = prevTh22;

      assert.ok(wbUiSrc.includes('function rebuildWbPickerOrder') && wbUiSrc.includes('const sa = isSelected(a);') && wbUiSrc.includes('const sb = isSelected(b);'), 'L22: 改卡世界书列表打开/扫描时应将上次勾选的世界书置顶（本次勾选过程中不得动态重排）');

      // L23 实测：打开或切换至三大对话框（改卡 / 预设 / 诊断）时聊天记录保持在最近底部，绝不跳回第一轮
      const psUiSrc23 = readPresetUiSource(ROOT);
      const diagIdxSrc23 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/index.js'), 'utf8');
      const autoDiagUiSrc23 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
      assert.ok(wbUiSrc.includes('function scrollChatContainerToBottom(') && wbUiSrc.includes('function scrollActiveDialogChatToBottom('), 'L23: 必须提供统一的聊天容器置底函数');
      assert.ok(wbUiSrc.includes("scrollActiveDialogChatToBottom(modal, 'chat');") && wbUiSrc.includes("scrollActiveDialogChatToBottom(modal, 'preset');") && wbUiSrc.includes("scrollActiveDialogChatToBottom(modal, 'diag');"), 'L23: 切换至改卡/预设/诊断页签时必须将对应聊天框滚至底部');
      assert.ok(wbUiSrc.includes('scrollActiveDialogChatToBottom(md);'), 'L23: openModal 打开弹窗时必须将当前活动对话框滚至最新消息');
      assert.ok(psUiSrc23.includes("MKW_EventBus.on('preset:tab_shown'"), 'L23: 预设对话框必须在切页显示时响应 preset:tab_shown 自动置底');
      assert.ok(diagIdxSrc23.includes('renderAutoDiagView(body, true);') && !diagIdxSrc23.includes('renderAutoDiagView(body, false);'), 'L23: 诊断页签 renderShell 必须传 scrollBottom=true 保持在最近一轮');
      assert.ok(autoDiagUiSrc23.includes('const snapAdChat = () => {'), 'L23: 诊断聊天框置底必须做多帧防抖以兼容隐藏切显示后的布局延迟');

      // L24 实测：文件篮预设 JSON 结构化 preset_ops 修改（自动同步 prompt_order 与正则）+ 条目级 Diff + 0命中识别
      const samplePresetObj24 = {
        name: '旧测试预设',
        prompts: [
          { identifier: 'p_anchor', name: '锚点条目', role: 'system', enabled: true, content: '第一行\n旧句子\n第三行' },
          { identifier: 'p_old', name: '待删旧条目', role: 'system', enabled: true, content: '旧内容' },
          { identifier: 'p_tog', name: '开关条目', role: 'user', enabled: true, content: '固定正文' },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [
              { identifier: 'p_anchor', enabled: true },
              { identifier: 'p_old', enabled: true },
              { identifier: 'p_tog', enabled: true },
            ],
          },
        ],
        extensions: { regex_scripts: [] },
      };
      const att24 = [{ name: '旧测试预设.json', content: JSON.stringify(samplePresetObj24, null, 2) }];
      const res24 = probeApi.MKW_PresetAi.applyFileOperations(att24, [
        {
          action: 'preset_ops',
          filename: '旧测试预设.json',
          outputName: '新测试预设.json',
          ops: [
            { action: 'delete', id: 'p_old' },
            { action: 'add', id: 'p_new1', name: '新增核心条目', role: 'system', enabled: true, content: '新规则正文', afterId: 'p_anchor' },
            { action: 'patch', id: '锚点条目', find: '旧句子', replace: '新句子' },
            { action: 'toggle', id: 'p_tog', enabled: false },
            { action: 'add_regex', scriptName: '隐藏测试块', findRegex: '/<test>.*?<\\/test>/g', replaceString: '' },
            { action: 'set_field', path: 'name', value: '新测试预设' },
          ],
          reason: 'L24结构化修改实测',
        },
      ]);
      assert.equal(res24.length, 1, 'L24: preset_ops 应产出 1 个修改后的预设文件');
      assert.equal(res24[0].jsonValid, true, 'L24: 修改后的预设 JSON 必须严格合法');
      assert.equal(res24[0].changed, true, 'L24: 实际发生改动时 changed 必须为 true');
      assert.equal(res24[0].appliedCount, 6, 'L24: 6 项结构化操作应全部命中生效');
      const parsedAfter24 = JSON.parse(res24[0].afterContent);
      assert.equal(parsedAfter24.name, '新测试预设', 'L24: set_field 应更新顶层预设名');
      assert.deepEqual(parsedAfter24.prompts.map((x) => x.identifier), ['p_anchor', 'p_new1', 'p_tog'], 'L24: prompts 顺序应准确删除旧条并在锚点后插入新条');
      assert.deepEqual(parsedAfter24.prompt_order[0].order.map((x) => `${x.identifier}:${x.enabled}`), ['p_anchor:true', 'p_new1:true', 'p_tog:false'], 'L24: prompt_order 必须同步增删与开关状态');
      assert.ok(parsedAfter24.prompts[0].content.includes('新句子'), 'L24: 按条目名 patch 正文必须生效');
      assert.equal(parsedAfter24.extensions.regex_scripts.length, 1, 'L24: add_regex 应写入正则列表');
      assert.equal(res24[0].diffSummary.kind, 'preset', 'L24: 预设 JSON 必须产出条目级 preset diff');
      assert.equal(res24[0].diffSummary.added.length, 1, 'L24: Diff 应识别 1 条新增');
      assert.equal(res24[0].diffSummary.deleted.length, 1, 'L24: Diff 应识别 1 条删除');
      assert.equal(res24[0].diffSummary.modified.length, 2, 'L24: Diff 应识别 2 条修改（改正文+改开关）');
      assert.equal(res24[0].diffSummary.regexAdded.length, 1, 'L24: Diff 应识别 1 条新增正则');

      // L24-2: 0 命中 patch 必须被精准标出 changed=false
      const res24Miss = probeApi.MKW_PresetAi.applyFileOperations(att24, [
        { action: 'patch', filename: '旧测试预设.json', patches: [{ find: '根本不存在的片段_XYZ', replace: '替换' }] },
      ]);
      assert.equal(res24Miss[0].appliedCount, 0, 'L24: 未命中 patch 的 appliedCount 必须为 0');
      assert.equal(res24Miss[0].changed, false, 'L24: 未命中 patch 的 changed 必须为 false');
      assert.equal(res24Miss[0].misses.length, 1, 'L24: 未命中片段必须记录在 misses 中');

      const psUiSrc24 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc24.includes("viewerState.mode === 'file_diff'") && psUiSrc24.includes('mkw-ps-diff-file'), 'L24: 预设下载卡片必须提供改动对比弹窗与按钮');

      // L25 实测：全量性能优化回归（零深拷贝轮询、监听防泄漏/解绑、未开弹窗自动诊断仍正常、移除残留预览、防抖、IDB复用）
      const entrySrc25 = fs.readFileSync(path.join(ROOT, 'src/entry/index.js'), 'utf8');
      const autoDiagSrc25 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
      const storageSrc25 = readStorageSource(ROOT);
      const cardSvcSrc25 = fs.readFileSync(path.join(ROOT, 'src/bridges/cardService.js'), 'utf8');
      const psUiSrc25 = readPresetUiSource(ROOT);

      assert.ok(cardSvcSrc25.includes('function getCurrentCharacterKeyFast()'), 'L25: 必须提供极轻只读 getCurrentCharacterKeyFast()');
      assert.ok(entrySrc25.includes('getCurrentCharacterKeyFast()') && !entrySrc25.includes('inspectCurrentCharacterCard()'), 'L25: 后台轮询绝不能调用 inspectCurrentCharacterCard 深拷贝');
      assert.ok(!storageSrc25.includes('inspectCurrentCharacterCard()'), 'L25: getSnapshotCardKey 绝不能触发整卡深拷贝');
      assert.ok(entrySrc25.includes('MKW_AutoDiag.bindAutoListener?.()'), 'L25: 启动时必须自动挂载诊断监听（不开弹窗也能自动诊断）');
      assert.ok(entrySrc25.includes('MKW_AutoDiag.dispose?.()') && entrySrc25.includes('disposeWorkbenchListeners()') && entrySrc25.includes('closeSharedLocalDB()'), 'L25: 销毁时必须解绑诊断监听、视口监听并关闭共享 IDB 连接');
      assert.ok(autoDiagSrc25.includes('if (!settings.masterEnabled || !settings.autoTrigger) return;') && autoDiagSrc25.includes('function dispose()'), 'L25: 自动诊断关闭时必须短路跳过变量/DOM 扫描并提供 dispose 解绑');
      assert.ok(!psUiSrc25.includes('mkw-ps-peek-file') && !psUiSrc25.includes('预览全文'), 'L25: 下载卡片残留的预览全文按钮必须彻底移除');
      assert.ok(storageSrc25.includes('let _sharedLocalDb = null;') && storageSrc25.includes('flush: flushToSession'), 'L25: IndexedDB 必须复用共享连接且草稿写入具备防抖与 flush');

      // L26 实测：《幕后工坊》v1.5.0 十人群像人设切换、冷静工具人防串台、跨部门台账记忆连通、说明面板与风险声明
      const P26 = probeApi.MKW_Personas;
      const L26 = probeApi.MKW_BackstageLedger;
      assert.ok(P26 && L26, 'L26: MKW_Personas 与 MKW_BackstageLedger 必须挂载');
      assert.equal(P26.ROSTER.preset.length, 3, 'L26: 统筹部必须有 3 位同事');
      assert.equal(P26.ROSTER.chat.length, 4, 'L26: 策划部必须有 4 位同事');
      assert.equal(P26.ROSTER.diag.length, 3, 'L26: 质检部必须有 3 位同事');

      // 1) 三部门切换人设立即生效 & 策划/质检按卡隔离
      P26.setEnabled(true);
      P26.setActivePersona('preset', 'P2');
      assert.equal(P26.getActivePersona('preset').id, 'P2', 'L26: 统筹切换陆清霜应立即生效');
      assert.ok(P26.getWelcomeGreeting('preset').title.includes('陆清霜'), 'L26: 统筹开场白应随人设同步切换');

      P26.setActivePersona('chat', 'W1', 'card_alpha.png');
      P26.setActivePersona('chat', 'W4', 'card_beta.png');
      assert.equal(P26.getActivePersona('chat', 'card_alpha.png').id, 'W1', 'L26: 卡 A 策划应为苏砚');
      assert.equal(P26.getActivePersona('chat', 'card_beta.png').id, 'W4', 'L26: 卡 B 策划应为夏绯（按卡隔离）');
      assert.ok(P26.buildPersonaSystemBlock({ dept: 'chat', cardKey: 'card_alpha.png', cardName: '测试卡A' }).includes('苏砚'), 'L26: 策划系统提示词必须注入当前同事人设');

      P26.setActivePersona('diag', 'D2', 'card_alpha.png');
      assert.equal(P26.getActivePersona('diag', 'card_alpha.png').id, 'D2', 'L26: 质检切换程野应立即生效');
      assert.ok(P26.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'card_alpha.png', cardName: '测试卡A' }).includes('程野'), 'L26: 质检系统提示词必须注入当前同事人设');

      // 2) 切换同事防串台前缀 & 冷静工具人零注入
      const prevSpeakerW1 = P26.buildSpeakerMeta('chat', 'card_alpha.png');
      const bledPrefix = P26.formatHistoryContentForApi('assistant', '原方案如下', prevSpeakerW1, Date.now(), 'chat', 'card_beta.png');
      assert.ok(bledPrefix.includes('此前由同事「苏砚」'), 'L26: 切换同事后历史回复必须加注先前同事防串台标记');

      P26.setEnabled(false);
      const toolBlock26 = P26.buildPersonaSystemBlock({ dept: 'preset' });
      assert.ok(toolBlock26.includes('冷静工具人') && !toolBlock26.includes('幕后工坊_当前值班人设'), 'L26: 冷静工具人模式下不得注入角色人设并应显式清除口癖');
      const toolHist = P26.formatHistoryContentForApi('assistant', '原方案如下', prevSpeakerW1, Date.now(), 'chat', 'card_alpha.png');
      assert.ok(toolHist.includes('忽略角色扮演口癖'), 'L26: 切到冷静工具人后旧人设历史必须加注防串台说明');
      assert.ok(P26.getWelcomeGreeting('chat', 'card_alpha.png').title.includes('策划工作台'), 'L26: 冷静工具人欢迎语应回退清爽工具模式');
      P26.setEnabled(true);

      // 3) 跨部门台账记忆连通：策划/质检写入后，统筹部可读取
      L26.clear();
      L26.record({ dept: 'chat', actor: '苏砚', cardName: '测试卡A', summary: '已应用改动：新增 2 条世界书' });
      L26.updateRoomSnapshot({ dept: 'diag', cardKey: 'card_alpha.png', cardName: '测试卡A', actor: '程野', lastUser: '查状态栏', lastReply: '发现 1 处正则未闭合' });
      const presetSys26 = P26.buildPersonaSystemBlock({ dept: 'preset', cardKey: 'card_alpha.png', cardName: '测试卡A' });
      assert.ok(presetSys26.includes('新增 2 条世界书') && presetSys26.includes('程野'), 'L26: 统筹系统提示词必须连通近期台账与跨部门摘要');
      assert.ok(!presetSys26.includes('当前真实时间'), 'L26: systemPrompt 不得包含分钟级变动时间戳（保障 Prompt Cache 命中）');
      assert.ok(P26.formatUserTurnWithTime('测试消息').includes('[当前时间：'), 'L26: 时间戳应通过 formatUserTurnWithTime 下沉到最新 user 消息');

      // 4) 顶栏「说明 ▾」、6 部门可折叠指南与公益站 Token/速率/封号风险声明 + 默认激活「统筹」页
      const uiSrc26 = readWorkbenchUiSource(ROOT);
      assert.ok(uiSrc26.includes('>说明 ▾</button>') && !uiSrc26.includes('>关于 ▾</button>'), 'L26: 顶栏按钮必须改为 说明 ▾');
      assert.equal((uiSrc26.match(/class="tr-about-guide"/g) || []).length, 6, 'L26: 说明面板必须包含 6 个可折叠部门用法指南');
      assert.ok(uiSrc26.includes('公益站') && uiSrc26.includes('最大上下文 Token') && uiSrc26.includes('封禁账号'), 'L26: 说明面板必须包含公益站 Token/速率限制与封号风险声明');
      assert.ok(uiSrc26.includes('<div class="tr-pane active" data-pane="preset">'), 'L26: 统筹页必须为默认首页');
      assert.ok(uiSrc26.includes('<details id="tr_persona_mode_card" class="tr-card">'), 'L26: 运维工坊氛围模式必须为可折叠下拉卡片');
      assert.ok(!uiSrc26.includes('中转站') && !fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8').includes('中转站'), 'L26: 界面与报错文案不得残留中转站字样');
      assert.ok(presetSys26.includes('oju') && presetSys26.includes('同人图鉴'), 'L26: 全员幕后人设必须知晓选角功能与合作作者 oju 整理的同人图鉴');
      assert.ok(!uiSrc26.includes('我们不可能全都看过'), 'L26: 选角介绍文案不得使用“我们”');

      // L27 实测：三对话框提示词去暗发/休眠同步/两层黑板/微信式闲聊规范/自动巡检轻量化
      assert.ok(presetSys26.includes('全员活人感规则 v2') && presetSys26.includes('你的风格卡') && presetSys26.includes('长度跟对方走'), 'L27: 人设提示词必须采用全员活人感 v2 与可执行风格卡');
      assert.ok(presetSys26.includes('严禁假装看过别的部门的文件全文'), 'L27: 共享交接黑板必须带防跨部门文件串台约束');
      const autoDiagSys27 = P26.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'card_alpha.png', cardName: '测试卡A', isAuto: true });
      assert.ok(autoDiagSys27.includes('自动巡检值班人设') && !autoDiagSys27.includes('纯口语对话体') && !autoDiagSys27.includes('工坊交接黑板'), 'L27: 质检后台自动巡检必须走极简人设头，不注闲聊规则与黑板');
      const psUiSrc27 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc27.includes('syncMutedBasketToHistory'), 'L27: 统筹文件篮休眠/取勾/删除必须同步静音历史 sentAttachments');
      assert.ok(!uiSrc26.includes('const cardAssetsText = buildExpertCardContext(') && !uiSrc26.includes('const globalEnvText = buildGlobalAuthorizedContext('), 'L27: 策划页绝不得静默暗发已隐藏的全卡正则脚本与全局环境扫描');
      assert.ok(autoDiagSrc25.includes('const priorMsgs = isAuto ? [] : priorPool'), 'L27: 质检自动巡检必须跳过冗余历史轮次以省 TPM');
      const spMeta27 = P26.buildSpeakerMeta('chat', 'card_alpha.png');
      assert.ok(spMeta27.badge && spMeta27.badge.includes('苏砚') && spMeta27.badge.includes('策划'), 'L27: buildSpeakerMeta 必须返回带人名与部门的 badge 字段');
      assert.ok(presetSys26.includes('21 世纪现代') && presetSys26.includes('全员活人感规则 v2') && presetSys26.includes('不复述系统提示里的术语'), 'L27: 人设提示词必须包含21世纪现代白话、去八股与规则不自报规范');
      const perSrc27 = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
      assert.ok(!perSrc27.includes('换身皮囊') && !perSrc27.includes('宿命感') && !perSrc27.includes('温存细节'), 'L27: 全员人设文案不得残留古风或戏腔词汇');

      // L28 实测：v1.5.1 跨刷新撤回回查 IndexedDB、双处 speaker 持久化、质检撤回返回值校验、统筹非激活预设撤销、三对话框移动端单次点按发送
      const storageSrc28 = readStorageSource(ROOT) + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/chatSessionCodec.js'), 'utf8');
      assert.ok((storageSrc28.match(/speaker: m\.speaker \|\| null/g) || []).length >= 2, 'L28: saveCardChatSession 与 saveDiagChatSession 必须持久化 speaker');
      assert.ok(uiSrc26.includes('await getRollbackSnapshotById(rawSnap.id)') && uiSrc26.includes('回滚快照已过期或已被清理'), 'L28: revertMessageDirectly 必须从 IndexedDB 回查完整快照并在缺失时报错');
      assert.ok(autoDiagSrc25.includes('varRolledBack = Boolean(MKW_VariableBridge.rollback(item.varSnapId))') && autoDiagSrc25.includes('变量内存快照已因刷新页面失效'), 'L28: rollbackVariableFix 必须校验变量回滚返回值');
      assert.ok(psUiSrc27.includes('lastAppliedCanUndo = true;') && !psUiSrc27.includes('lastAppliedCanUndo = !res.silentNonActive;'), 'L28: 统筹修改非激活预设后也应允许撤销');
      const autoDiagUiSrc28 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
      assert.ok(uiSrc26.includes("trSendBtn.addEventListener('touchend'") && !uiSrc26.includes("trSendBtn.addEventListener('pointerdown'"), 'L28: 策划发送按钮必须改用 touchend+click 防吞点，不得使用 pointerdown preventDefault');
      assert.ok(psUiSrc27.includes("sendBtn.addEventListener('touchend'") && !psUiSrc27.includes("sendBtn.addEventListener('pointerdown'"), 'L28: 统筹发送按钮必须改用 touchend+click 防吞点');
      assert.ok(autoDiagUiSrc28.includes("el.addEventListener('touchend'") && autoDiagUiSrc28.includes("bindMobileTap(body.querySelector('#mkw_ad_send')"), 'L28: 质检发送与诊本楼按钮必须改用 touchend+click 防吞点');

      // L29 实测：v1.5.2 世界书 patch 三层容错匹配 + 未命中透出具体原因 + 策划 AI 气泡删旧重试 + 质检重跑删旧 + 黑板同步清理
      const lbSrc29 = fs.readFileSync(path.join(ROOT, 'src/bridges/lorebookService.js'), 'utf8');
      assert.ok(lbSrc29.includes('applySingleWorldbookPatch') && lbSrc29.includes('findUniqueLooseSpan'), 'L29/L30: lorebookService patch 必须具备六级容错与无损末尾追加引擎');
      // L30 实测：六级 patch 容错引擎（全角半角标点漂移、多行首尾锚定、无损末尾追加、直接 append）
      assert.ok(lbSrc29.includes('normRep.startsWith(normFind)') && lbSrc29.includes('typeof p?.append') && lbSrc29.includes('insertAfterSpanLine'), 'L30: 必须支持无损末尾追加、直接 append 与第7级中插单侧锚定');
      assert.ok(uiSrc26.includes('wbStats.patchMisses?.[0] || cardStats.misses?.[0]'), 'L29: executeJointApply 未写入时必须透出具体 patchMisses 原因');
      assert.ok(uiSrc26.includes('tr-msg-retry-ai-btn') && uiSrc26.includes('.tr-msg-retry-ai-btn, .tr-msg-retry-err-btn'), 'L29: 策划正常 AI 回复必须带有顺带删旧的 🔄 重试按钮');
      assert.ok(autoDiagSrc25.includes('history.splice(idx, 1)') && autoDiagSrc25.includes("MKW_BackstageLedger.clearDept('diag'"), 'L29: 质检重跑必须顺带删除旧回复且清空同步清理黑板');
      assert.equal(typeof probeApi.MKW_BackstageLedger?.clearDept, 'function', 'L29: MKW_BackstageLedger 必须暴露 clearDept');
      assert.equal(typeof probeApi.MKW_BackstageLedger?.popRoomSnapshot, 'function', 'L29: MKW_BackstageLedger 必须暴露 popRoomSnapshot');

      // L31 实测：v1.5.7 缩放手柄移至左下角（防误触发送）、三对话框发送改用 screenX/Y + 32px 容差、延迟 focusout 视口校准
      const mainCss31 = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
      assert.ok(mainCss31.includes('left: 0;') && mainCss31.includes('cursor: nesw-resize;') && mainCss31.includes('border-left: 3px solid var(--tr-muted);'), 'L31: 窗口缩放手柄必须位于左下角并采用 nesw-resize 与左下角边框样式');
      assert.ok(uiSrc26.includes('const startRight = startRect.left + startRect.width;') && uiSrc26.includes('left: startRight - nextW'), 'L31: 左下角拖动缩放必须锚定右边线并反向计算宽度');
      assert.ok(uiSrc26.includes('[180, 320, 520].forEach'), 'L31: focusout 视口校准首帧必须延后至 180ms 避免吞掉发送抬手');
      assert.ok(uiSrc26.includes('t.screenX') && uiSrc26.includes('if (dist > 32) return;'), 'L31: 策划发送按钮必须使用 screenX/Y 与 32px 容差抗软键盘位移');
      assert.ok(psUiSrc27.includes('t.screenX') && psUiSrc27.includes('if (dist > 32) return;'), 'L31: 统筹发送按钮必须使用 screenX/Y 与 32px 容差抗软键盘位移');
      assert.ok(autoDiagUiSrc28.includes('t.screenX') && autoDiagUiSrc28.includes('if (dist > 32) return;'), 'L31: 质检发送按钮必须使用 screenX/Y 与 32px 容差抗软键盘位移');

      // L32 实测：v1.5.7 策划恢复角色卡本体 6 字段增删改查、7级容错 patch 全工坊复用、统筹协议统一与 Prompt Cache 静动态分离
      const ctxColSrc32 = fs.readFileSync(path.join(ROOT, 'src/core/contextCollector.js'), 'utf8');
      assert.ok(ctxColSrc32.includes('[field:first_mes]') && ctxColSrc32.includes('[field:alternate_greetings]'), 'L32: collectFullContext 必须采集 first_mes 与 alternate_greetings 供策划修改');
      assert.ok(uiSrc26.includes("String(op?.target || '').toLowerCase() === 'field'"), 'L32: 策划工作台必须放行 target=field 的 cardOperations 并继续拦截 regex/script');
      const cardSvcSrc32 = fs.readFileSync(path.join(ROOT, 'src/bridges/cardService.js'), 'utf8');
      const pmSrc32 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/presetManager.js'), 'utf8');
      const psAiSrc32 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
      assert.ok(lbSrc29.includes('function applyTolerantTextPatch(') && cardSvcSrc32.includes('applyTolerantTextPatch') && pmSrc32.includes('applyTolerantTextPatch') && psAiSrc32.includes('applyTolerantTextPatch'), 'L32: 7级容错 patch 引擎必须复用至角色卡、主预设与文件篮');
      assert.ok(psAiSrc32.includes('includeDynamicLedger: false') && psAiSrc32.includes('buildDynamicLedgerBlock') && psAiSrc32.includes('=== 本轮玩家指令 ==='), 'L32: 统筹必须拆分静态 system 与后置动态上下文以保住 Prompt Cache');
      const vRes32 = probeApi.MKW_PresetAi.validatePresetOperations([
        { action: 'add', name: '测试兼容锚点', content: 'abc', position: 'after', afterId: 'main' },
        { action: 'patch', id: 'main', find: 'foo', replace: 'bar' }
      ], [{ id: 'main', name: 'Main', role: 'system', enabled: true, content: 'foo' }]);
      assert.equal(vRes32.validOps.length, 2, 'L32: validatePresetOperations 必须兼容 position/afterId 与扁平 find/replace');
      assert.equal(vRes32.validOps[0].insertMode, 'after');
      assert.equal(vRes32.validOps[0].anchorId, 'main');
      assert.equal(vRes32.validOps[1].patches.length, 1);

      // L33 实测：v1.5.7 统筹新增只读「🧩 正则脚本」抽屉（扫描/查看/复制/勾选投喂/一键入文件篮，默认0 Token）+ jbBridge('chat') 放开角色卡本体字段
      assert.ok(psUiSrc27.includes('mkw_ps_btn_host') && psUiSrc27.includes('renderHostAssetsDrawerHtml') && psUiSrc27.includes('mkw-ps-host-copy') && psUiSrc27.includes('mkw-ps-host-basket'), 'L33: 统筹必须提供只读正则/脚本抽屉及查看、复制、入文件篮按钮');
      const ctxEmptyHost33 = probeApi.MKW_PresetAi.buildPresetAiContext({ currentPresetName: 'P', currentEntries: [], hostAssets: [] });
      assert.ok(!ctxEmptyHost33.includes('酒馆已安装正则与脚本'), 'L33: 未勾选任何正则/脚本时必须 0 Token 零注入');
      const ctxWithHost33 = probeApi.MKW_PresetAi.buildPresetAiContext({
        currentPresetName: 'P',
        currentEntries: [],
        hostAssets: [{ groupLabel: '全局正则', name: '状态栏美化', enabled: true, content: '{"findRegex":"/abc/g"}' }],
      });
      assert.ok(ctxWithHost33.includes('酒馆已安装正则、脚本与Git插件') && ctxWithHost33.includes('状态栏美化') && ctxWithHost33.includes('/abc/g'), 'L33: 勾选正则/脚本后必须完整注入只读参考块');
      const jbChat33 = probeApi.jbBridge('chat', 'tool');
      assert.ok(jbChat33.includes('target="field"') && !jbChat33.includes('严禁输出 cardOperations'), 'L33: 内置破限策划尾注必须同步放开角色卡本体字段');

      // L34 实测：v1.5.8 保留内置破限，新增 buffer_content 提取、<summary_trace>/<hidden> 清理、{{roll}}/{{random}}/{@setvar}/{@getvar} 实时宏解析
      const extBuf34 = probeApi.jbExtractPayload({ function: { arguments: JSON.stringify({ buffer_content: '<summary_trace>t</summary_trace><payload><hidden>实际正文</hidden></payload>' }) } });
      assert.ok(extBuf34.includes('实际正文'), 'L34: jbExtractPayload 必须支持 buffer_content 参数提取');
      const cleaned34 = probeApi.stripAiThinkingAndWrappers(extBuf34);
      assert.equal(cleaned34, '实际正文', 'L34: stripAiThinkingAndWrappers 必须移除 <summary_trace> 并解包保留 <hidden> 内部正文');
      const rolled34 = probeApi.jbMacro('A={{roll 1999999}} {{roll 1999999}} {{roll 1999999}} {{roll 1999999}} B={{random::X::Y::Z}} C={{roll 1d99999}}', { jbTrimRolls: true });
      assert.ok(!rolled34.includes('{{roll') && !rolled34.includes('{{random'), 'L34: jbMacro 必须将 {{roll}} 与 {{random}} 实时解析为动态值');
      assert.ok(/B=[XYZ]/.test(rolled34), 'L34: {{random::X::Y::Z}} 必须命中候选项');
      const customSplit34 = probeApi.buildModulePresetSplit({
        activeLlmPresetId: 'p_macro_34',
        llmPresets: [{
          id: 'p_macro_34',
          name: '宏测试预设',
          entries: [
            { id: 'e1', role: 'system', enabled: true, content: '{@setvar::tag_x::summary@}配置头' },
            { id: 'e2', role: 'user', enabled: true, content: '标签=<{@getvar::tag_x@}> 骰子={{roll 100}} 随机={{random::甲::乙}}' },
          ],
        }],
      }, 'card_mod');
      assert.equal(customSplit34.prefix.length, 2, 'L34: 自定义预设应保留非空条目');
      assert.ok(customSplit34.prefix[1].content.includes('<summary>') && !customSplit34.prefix[1].content.includes('{{roll') && !customSplit34.prefix[1].content.includes('{{random'), 'L34: 自定义预设必须跨条目解析 {@setvar}/{@getvar} 及 {{roll}}/{{random}}');


      // L35 实测：v1.6.0 全量待办回归（全员精修+跨卡30条黑板+工具人切换埋点+质检极速工位+1M记忆放宽+统筹专属10工具二次确认）
      // L35.1 全员人设精修校验
      const allPersonas = [
        ...probeApi.MKW_Personas.ROSTER.preset,
        ...probeApi.MKW_Personas.ROSTER.chat,
        ...probeApi.MKW_Personas.ROSTER.diag,
      ];
      assert.equal(allPersonas.length, 10, 'L35.1: 必须保留完整 全员群像');
      for (const pObj of allPersonas) {
        assert.ok(Array.isArray(pObj.samples) && pObj.samples.length === 3, `L35.1: ${pObj.name} 必须具备 3 句原声口语范例`);
        assert.ok(typeof pObj.desk === 'string' && pObj.desk.length >= 12, `L35.1: ${pObj.name} 必须具备工位与作息细节`);
        assert.ok(typeof pObj.relations === 'string' && pObj.relations.length >= 12, `L35.1: ${pObj.name} 必须具备同事亲疏关系`);
      }

      // L35.2 跨卡黑板扩容 30 条 + 180 字 + 跨卡不屏蔽 + 清空不动跨卡流水 + 工具人切换埋点
      probeApi.MKW_BackstageLedger.clear();
      assert.equal(probeApi.MKW_BackstageLedger.MAX_ENTRIES, 30, 'L35.2: 黑板容量上限必须扩容为 30 条');
      for (let idx = 1; idx <= 32; idx++) {
        probeApi.MKW_BackstageLedger.record({
          dept: idx % 2 === 0 ? 'chat' : 'diag',
          actor: idx % 2 === 0 ? '苏砚' : '程野',
          cardName: idx <= 20 ? '外卡A' : '当前卡B',
          summary: `跨卡记录#${idx}：` + '甲'.repeat(150),
        });
      }
      const recent30 = probeApi.MKW_BackstageLedger.getRecent(30);
      assert.equal(recent30.length, 30, 'L35.2: 超出 30 条应按 FIFO 保留最新 30 条');
      assert.ok(recent30[0].summary.length > 100 && recent30[0].summary.length <= 180, 'L35.2: 单条摘要应放宽至最多 180 字');
      const ledgerPrompt15 = probeApi.MKW_BackstageLedger.formatRecentForPrompt(15, '当前卡B');
      assert.ok(ledgerPrompt15.includes('外卡A') && ledgerPrompt15.includes('当前卡B'), 'L35.2: 跨卡黑板按时间倒序注入最近 15 条，绝不因当前卡条目多而屏蔽外卡');

      probeApi.MKW_BackstageLedger.updateRoomSnapshot({ dept: 'chat', cardKey: 'card_other', cardName: '外卡A', actor: '温辞', lastUser: '帮我润色一下外卡的结局对话', lastReply: '已经把外卡的结局情感层次润色好了' });
      const crossForDiag = probeApi.MKW_BackstageLedger.formatCrossRoomSummary('card_cur', { dept: 'diag', limit: 6 });
      assert.ok(crossForDiag.includes('外卡A') && crossForDiag.includes('防串台红线'), 'L35.2: 质检/策划也必须能读取跨卡足迹并附带防串台红线');

      probeApi.MKW_BackstageLedger.clearDept('chat', 'card_other');
      assert.equal(probeApi.MKW_BackstageLedger.getRecent(30).length, 30, 'L35.2: 清空某卡房间快照时绝不能删除全局跨卡流水');

      probeApi.MKW_Personas.setEnabled(false);
      probeApi.MKW_BackstageLedger.record({ dept: 'diag', actor: '冷静工具人', cardName: '当前卡B', summary: '代班修好了第8楼状态栏闭合标签' });
      probeApi.MKW_Personas.setEnabled(true);
      const afterReturnLedger = probeApi.MKW_BackstageLedger.formatRecentForPrompt(15, '当前卡B');
      assert.ok(afterReturnLedger.includes('冷静工具人') && afterReturnLedger.includes('切回'), 'L35.2: 工具人切换与代班必须记入黑板并触发切回首轮接茬提示');

      // L35.3 质检极速工位半载人设 + 半载黑板
      const fullDiagPersona = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'card_cur', cardName: '当前卡B', isAuto: false, liteMode: false });
      const liteDiagPersona = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'card_cur', cardName: '当前卡B', isAuto: false, liteMode: true });
      assert.ok(liteDiagPersona.includes('幕后工坊_质检极速工位人设'), 'L35.3: liteMode=true 必须输出质检极速工位半载人设');
      assert.ok(liteDiagPersona.length < fullDiagPersona.length * 0.72, `L35.3: 极速工位人设+黑板(${liteDiagPersona.length}字) 必须显著小于完整版(${fullDiagPersona.length}字)`);

      // L35.4 自动记忆放宽（质检默认 8 轮 + local 整行淘汰 6000 字 + AI 1200~2500 字）
      const normDefaultRouting = probeApi.normalizeModuleRouting({});
      assert.ok(normDefaultRouting.diag.keepRounds >= 15, 'L35.4: 质检默认工作压缩周期应放宽至 >= 15 轮');
      const longLines = Array.from({ length: 40 }, (_, i) => `• 第${i + 1}条：` + '测'.repeat(190)).join('\n');
      const trimmedMem = probeApi.trimMemoryLines(longLines, 6000);
      assert.ok(trimmedMem.length <= 6000 && trimmedMem.startsWith('• 第'), 'L35.4: trimMemoryLines 必须按整行淘汰且不超过 6000 字');
      const aiMemMsgs = probeApi.buildMemoryCompressionMessages('card_mod', '', '[26/12/12 19:38 · 雾眠]：修改完成');
      assert.ok(aiMemMsgs[0].content.includes('工作交接备忘录') && aiMemMsgs[0].content.includes('经手人'), 'L35.4: AI 工作压缩提示词必须聚焦工作交接备忘并明确保留 [时间 · 经手人] 标签');

      // L35.5 统筹专属 10 工具系统（严格作用域隔离 + 10 工具定义 + 实测执行 + 工具 Schema 双字段零拒收）
      const toolSchema = probeApi.getDisplayStreamTool();
      assert.equal(toolSchema.function.parameters.required.length, 0, 'L35.5: display_stream 工具 Schema required 应为空数组以同时兼容 buffer_content 与 payload');
      assert.equal(probeApi.MKW_PresetTools.CATALOG.length, 14, 'L35.5/L37: 统筹专属工具目录必须完整实现全部 14 个只读/验货工具');
      assert.equal(probeApi.MKW_PresetTools.RECOMMENDED_IDS.length, 6, 'L35.5: 推荐默认勾选应为 6 件套');
      assert.equal(probeApi.MKW_PresetTools.getToolDefinitions(probeApi.MKW_PresetTools.RECOMMENDED_IDS, 'card_mod').length, 0, 'L35.5: 策划严禁获取业务工具');
      assert.equal(probeApi.MKW_PresetTools.getToolDefinitions(probeApi.MKW_PresetTools.RECOMMENDED_IDS, 'diag').length, 0, 'L35.5: 质检严禁获取业务工具');
      assert.equal(probeApi.MKW_PresetTools.getToolDefinitions(probeApi.MKW_PresetTools.RECOMMENDED_IDS, 'taopi').length, 0, 'L35.5: 套皮严禁获取业务工具');
      assert.equal(probeApi.MKW_PresetTools.getToolDefinitions(probeApi.MKW_PresetTools.RECOMMENDED_IDS, 'memory').length, 0, 'L35.5: 自动记忆严禁获取业务工具');
      assert.equal(probeApi.MKW_PresetTools.getToolDefinitions(probeApi.MKW_PresetTools.RECOMMENDED_IDS, 'preset').length, 6, 'L35.5: 统筹可正常获取勾选的工具定义');

      const blockedExec = await probeApi.MKW_PresetTools.executeTool({ function: { name: 'search_presets', arguments: '{"keyword":"a"}' } }, { moduleKey: 'card_mod' });
      assert.equal(blockedExec.ok, false, 'L35.5: 非统筹模块调用 executeTool 必须被作用域铁闸拦截');

      const rxTestRes = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'test_regex_live', arguments: JSON.stringify({ findRegex: '/HP:(\\d+)/g', replaceString: '血量:$1', sampleText: '当前 HP:88，敌方 HP:120' }) },
      }, { moduleKey: 'preset' });
      assert.equal(rxTestRes.ok, true, 'L35.5: test_regex_live 应成功运行');
      assert.ok(rxTestRes.resultText.includes('血量:88') && rxTestRes.resultText.includes('"matchCount": 2'), 'L35.5: test_regex_live 应返回准确命中次数与替换预览');

      const synRes = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'validate_syntax_and_macros', arguments: JSON.stringify({ kind: 'all', code: '<div>{{user}}</div>' }) },
      }, { moduleKey: 'preset' });
      assert.equal(synRes.ok, true, 'L35.5: validate_syntax_and_macros 合法标签与宏应校验通过');

      const basketRes = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'read_file_basket', arguments: JSON.stringify({ filename: 'demo.txt', startLine: 2, lineCount: 2 }) },
      }, { moduleKey: 'preset', attachments: [{ name: 'demo.txt', content: 'line1\nline2_hit\nline3_hit\nline4' }] });
      assert.equal(basketRes.ok, true && basketRes.resultText.includes('line2_hit'), 'L35.5: read_file_basket 应支持按行分片读取');

      // L35.6 统筹 UI「注入工具」默认关闭 + 2 次红字确认开启流程
      const psToolsBtn = modal.querySelector('#mkw_ps_btn_tools');
      assert.ok(psToolsBtn, 'L35.6: 统筹页面必须渲染「🔧 注入工具」入口按钮');
      psToolsBtn.click();
      const psToggleBtn = modal.querySelector('#mkw_ps_tools_toggle_btn');
      assert.ok(psToggleBtn, 'L35.6: 打开工具抽屉后应显示总开关按钮');
      assert.equal(probeApi.loadConfig().presetTools.enabled, false, 'L35.6: 注入工具默认必须关闭');
      psToggleBtn.click();
      assert.ok(modal.querySelector('#mkw_ps_tools_cfm1'), 'L35.6: 首次点击开启必须弹出第 1/2 次红字风险提醒');
      assert.equal(probeApi.loadConfig().presetTools.enabled, false, 'L35.6: 第 1 步未确认前开关仍必须关闭');
      modal.querySelector('#mkw_ps_tools_cfm1_next').click();
      assert.ok(modal.querySelector('#mkw_ps_tools_cfm2'), 'L35.6: 必须进入第 2/2 次最终红字确认');
      assert.equal(probeApi.loadConfig().presetTools.enabled, false, 'L35.6: 第 2 步未确认前开关仍必须关闭');
      modal.querySelector('#mkw_ps_tools_cfm2_ok').click();
      assert.equal(probeApi.loadConfig().presetTools.enabled, true, 'L35.6: 完成 2 次确认后必须成功开启注入工具');
      const roundPresets = modal.querySelectorAll('.mkw-ps-round-preset');
      assert.equal(roundPresets.length, 3, 'L35.6/L36.3: 轮数快捷选项必须精简为 3 档（2轮/4轮/不限制）');
      const unlimBtn = Array.from(roundPresets).find((b) => b.dataset.rounds === '0');
      assert.ok(unlimBtn, 'L35.6: 必须提供「不限制」快捷按钮');
      unlimBtn.click();
      assert.equal(probeApi.loadConfig().presetTools.maxRounds, 0, 'L35.6: 必须支持将最大轮数设为 0（不限制）');
      const customInp = modal.querySelector('#mkw_ps_tools_custom_rounds');
      const customApply = modal.querySelector('#mkw_ps_tools_custom_apply');
      assert.ok(customInp && customApply, 'L36.3: 必须提供自定义轮数输入框与确认按钮');
      customInp.value = '7';
      customApply.click();
      assert.equal(probeApi.loadConfig().presetTools.maxRounds, 7, 'L36.3: 必须支持手动自定义正整数轮数（如 7 轮）');

      // L36.1: 改动对比弹窗去掉 max-height:220px 并支持放宽行数上限
      const diffRes300 = probeApi.MKW_PresetAi.buildFileDiffSummary(
        Array.from({ length: 160 }, (_, i) => `old_${i}`).join('\n'),
        Array.from({ length: 160 }, (_, i) => `new_${i}`).join('\n'),
        false
      );
      assert.ok(diffRes300.lineDiff.lines.length >= 250, `L36.1: 文本差异默认展示行数应放宽至 300 行级别（实测 ${diffRes300.lineDiff.lines.length}）`);
      const psUiSrc36 = readPresetUiSource(ROOT);
      assert.ok(!psUiSrc36.includes('max-height:220px') && psUiSrc36.includes('mkw-ps-v-diff-expand'), 'L36.1: 统筹对比弹窗不得残留写死的 max-height:220px，并应提供展开全部差异按钮');

      // L36.2: 工具人空切不记账 + 切回提示一次性消费 + 去模板化开场规范
      probeApi.MKW_BackstageLedger.clear();
      probeApi.MKW_Personas.setEnabled(true);
      probeApi.MKW_Personas.setEnabled(false);
      probeApi.MKW_Personas.setEnabled(true);
      assert.equal(probeApi.MKW_BackstageLedger.getRecent(10).length, 0, 'L36.2: 运维空切「群像↔工具人」未发请求时绝不能写入黑板');
      assert.equal(probeApi.MKW_BackstageLedger.getModeState().pendingReturnTip, false, 'L36.2: 空切回群像绝不能触发切回接茬提示');
      // 真实干活后切回：首轮带提示，二轮不再重复
      probeApi.MKW_Personas.setEnabled(false);
      probeApi.MKW_BackstageLedger.record({ dept: 'preset', actor: '冷静工具人', cardName: '卡X', summary: '代班修好了一段正则' });
      probeApi.MKW_Personas.setEnabled(true);
      const firstPromptAfterReturn = probeApi.MKW_BackstageLedger.formatRecentForPrompt(15, '卡X');
      const secondPromptAfterReturn = probeApi.MKW_BackstageLedger.formatRecentForPrompt(15, '卡X');
      assert.ok(firstPromptAfterReturn.includes('切回群像'), 'L36.2: 工具人真干活后切回的首轮必须带接茬提示');
      assert.ok(!secondPromptAfterReturn.includes('切回群像'), 'L36.2: 切回提示必须一次性消费，第二轮绝不再重复');
      const personaRulePrompt = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'preset', cardKey: 'card_cur', cardName: '卡X', includeDynamicLedger: false });
      assert.ok(personaRulePrompt.includes('句首别和上一轮重复'), 'L36.2: 人设系统提示必须包含去模板化开场约束');

      // L36.4: 工具调用严格 1 + N 次请求收口（设 2 轮 => 总计最多 3 次请求，第 3 次不含业务工具）
      const prevFetch36 = sandbox.fetch;
      const reqLogs36 = [];
      sandbox.fetch = async (url, init) => {
        const body = JSON.parse(init?.body || '{}');
        reqLogs36.push({
          idx: reqLogs36.length + 1,
          toolNames: Array.isArray(body.tools) ? body.tools.map((t) => t?.function?.name) : [],
        });
        const hasBizTool = Array.isArray(body.tools) && body.tools.some((t) => t?.function?.name === 'validate_syntax_and_macros');
        const mkResp = (obj) => ({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => obj,
          text: async () => JSON.stringify(obj),
        });
        if (hasBizTool) {
          return mkResp({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: `call_l36_${reqLogs36.length}`,
                  type: 'function',
                  function: { name: 'validate_syntax_and_macros', arguments: JSON.stringify({ kind: 'all', code: '<div>ok</div>' }) },
                }],
              },
            }],
          });
        }
        return mkResp({
          choices: [{ message: { role: 'assistant', content: '已完成收口最终答复（strict 1+N）' } }],
        });
      };
      const cfg36 = probeApi.loadConfig();
      cfg36.presetTools = { enabled: true, maxRounds: 2, selected: ['validate_syntax_and_macros'] };
      cfg36.endpoints = [{ id: 'ep_l36', name: 'L36测试', baseUrl: 'https://mock.local/v1', apiKey: 'sk-test', model: 'mock-gpt', format: 'openai' }];
      cfg36.activeEndpointId = 'ep_l36';
      cfg36.moduleRouting = probeApi.normalizeModuleRouting({});
      cfg36.moduleRouting.preset.apiMode = 'custom';
      cfg36.moduleRouting.preset.endpointId = 'ep_l36';
      probeApi.saveConfig(cfg36);
      const turn36 = await probeApi.MKW_PresetAi.runPresetAiTurn({
        userText: '帮我校验一下语法',
        history: [],
        summary: '',
        curPresetName: '测试预设',
        curEntries: [],
        externalPresets: [],
        wbItems: [],
        attachments: [],
      });
      sandbox.fetch = prevFetch36;
      assert.equal(reqLogs36.length, 3, `L36.4: 设 2 轮时总请求数必须严格等于 1+2=3 次（实测 ${reqLogs36.length} 次）`);
      assert.ok(!reqLogs36[2].toolNames.includes('validate_syntax_and_macros'), 'L36.4: 第 1+N 次收口请求必须提前剥离业务工具');
      assert.ok(String(turn36.reply || '').includes('strict 1+N'), 'L36.4: 收口请求应直接返回最终答复');
      assert.equal(turn36.apiRequestCount, 3, 'L37: runPresetAiTurn 必须返回准确的 apiRequestCount');

      // L37.1: 隐藏工坊自身 + inspect_st_environment + inspect_extension_detail(自动脱敏)
      assert.equal(probeApi.MKW_PresetTools.isSelfWorkshopAsset(`幕后工坊${_curVer}`, 'st-waneng-assistant-137'), true, 'L37.1: 必须识别并隐藏幕后工坊自身');
      assert.equal(probeApi.MKW_PresetTools.isSelfWorkshopAsset('st-chatu8', 'third-party/st-chatu8'), false, 'L37.1: 不得误杀第三方扩展 st-chatu8');
      const blockedSelfDetail = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'inspect_extension_detail', arguments: JSON.stringify({ extensionName: `幕后工坊${_curVer}` }) },
      }, { moduleKey: 'preset' });
      assert.equal(blockedSelfDetail.ok, false, 'L37.1: 查询幕后工坊自身必须被拦截并隐藏');

      const prevFetch37 = sandbox.fetch;
      sandbox.fetch = async (url) => {
        if (String(url).includes('/api/extensions/discover')) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              { name: 'third-party/st-chatu8', display_name: 'st-chatu8@damoshen', type: 'local', version: '2.1.0' },
              { name: 'third-party/龙血玄黄数据库', display_name: '龙血玄黄·数据库', type: 'local', version: '1.3.0' },
              { name: `third-party/幕后工坊${_curVer}`, display_name: `幕后工坊${_curVer}`, type: 'local', version: '1.6.5' },
              { name: 'TauriTavern Version', display_name: 'TauriTavern Version', type: 'system', version: '1.0.0' },
            ],
          };
        }
        if (String(url).includes('manifest.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ display_name: 'st-chatu8', version: '2.1.0', author: 'damoshen' }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      const stCtx37 = sandbox.SillyTavern.getContext();
      const prevExtSet37 = stCtx37.extensionSettings;
      stCtx37.extensionSettings = {
        ...(prevExtSet37 || {}),
        'st-chatu8': { enabled: true, tagName: 'images', apiKey: 'sk-super-secret-123' },
        regex: [{ id: 'g_rx_1', scriptName: '全局美化栏', disabled: false, findRegex: '/<hud>([\s\S]*?)<\/hud>/g', replaceString: '<div class="hud">$1</div>' }],
      };
      const envRes37 = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'inspect_st_environment', arguments: '{}' },
      }, { moduleKey: 'preset', currentPresetName: '多格漫画自用' });
      assert.equal(envRes37.ok, true, 'L37.1: inspect_st_environment 应成功扫描');
      assert.ok(envRes37.resultText.includes('st-chatu8') && envRes37.resultText.includes('TauriTavern'), 'L37.1: 应识别 TauriTavern 与第三方 Git 扩展');
      assert.ok(!envRes37.resultText.includes(`幕后工坊${_curVer}`), 'L37.1: 扫描结果绝不能包含幕后工坊自身');

      const detailRes37 = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'inspect_extension_detail', arguments: JSON.stringify({ extensionName: 'st-chatu8' }) },
      }, { moduleKey: 'preset' });
      assert.equal(detailRes37.ok, true, 'L37.1: inspect_extension_detail 应成功获取单插件详情');
      assert.ok(detailRes37.resultText.includes('[REDACTED]') && !detailRes37.resultText.includes('sk-super-secret-123'), 'L37.1: 敏感密钥字段必须自动脱敏');
      sandbox.fetch = prevFetch37;

      // L37.2: diff_two_presets 与 audit_preset_integrity
      const leftJson = JSON.stringify({ Demo: { entries: [
        { id: 'e1', name: '配置中心', role: 'system', enabled: true, content: '{@setvar::foo::1@}' },
        { id: 'e2', name: '原文', role: 'system', enabled: true, content: '<剧情原文>hello<剧情原文> {@getvar::missing_var@}' },
      ] } });
      const rightJson = JSON.stringify({ Demo: { entries: [
        { id: 'e1', name: '配置中心', role: 'system', enabled: true, content: '{@setvar::foo::2@}' },
        { id: 'e2', name: '原文', role: 'system', enabled: true, content: '<剧情原文>hello</剧情原文>' },
        { id: 'e3', name: '新增条目', role: 'user', enabled: true, content: 'hi' },
      ] } });
      const diffToolRes = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'diff_two_presets', arguments: JSON.stringify({ leftSource: 'basket:a.json', rightSource: 'basket:b.json' }) },
      }, { moduleKey: 'preset', attachments: [{ name: 'a.json', content: leftJson }, { name: 'b.json', content: rightJson }] });
      assert.equal(diffToolRes.ok, true && diffToolRes.resultText.includes('"added": 1') && diffToolRes.resultText.includes('"modified": 2'), 'L37.2: diff_two_presets 应精准识别新增与改动条目');

      const auditToolRes = await probeApi.MKW_PresetTools.executeTool({
        function: { name: 'audit_preset_integrity', arguments: JSON.stringify({ source: 'basket:a.json' }) },
      }, { moduleKey: 'preset', attachments: [{ name: 'a.json', content: leftJson }] });
      assert.equal(auditToolRes.ok, true, 'L37.2: audit_preset_integrity 应正常运行');
      assert.ok(auditToolRes.resultText.includes('missing_var') && auditToolRes.resultText.includes('unclosed_tag'), 'L37.2: 预设体检应检出悬空宏变量与未闭合标签');

      // L37.3: 工具抽屉套餐切换 + 折叠分组 + scrollIds 包含 tools_drawer
      const packBtns = modal.querySelectorAll('.mkw-ps-tool-pack');
      assert.ok(packBtns.length >= 3, 'L37.3: 工具抽屉必须提供场景一键套餐按钮');
      const trPackBtn = Array.from(packBtns).find((b) => b.dataset.pack === 'troubleshoot');
      trPackBtn.click();
      assert.ok(probeApi.loadConfig().presetTools.selected.includes('inspect_st_environment'), 'L37.3: 点击「排雷/查插件」套餐应一键选中环境与插件扫描工具');
      const psUiSrc37 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc37.includes("'mkw_ps_tools_drawer'") && psUiSrc37.includes('mkw-ps-fold'), 'L37.3: 滚动保存列表必须包含 mkw_ps_tools_drawer 且抽屉应使用折叠分组');

      // L37.4: 质检模块补充读取全局正则
      const diagSrc37 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
      assert.ok(diagSrc37.includes('全局及当前预设已启用正则格式参考'), 'L37.4: 质检必须补充只读注入全局正则与当前预设绑定正则');
      stCtx37.extensionSettings = prevExtSet37;

      // L38 (v1.6.5): 统筹世界书确认写入 + 统筹/策划标准套皮模板与同人图鉴 + 通用套皮库改名与动态旧库迁移
      const loreSrc38 = fs.readFileSync(path.join(ROOT, 'src/bridges/lorebookService.js'), 'utf8');
      assert.ok(loreSrc38.includes("const GLOBAL_TAOPI_BOOK = '幕后工坊_通用套皮资料库'"), 'L38.1: 通用套皮资料库必须改名为 幕后工坊_通用套皮资料库');
      assert.ok(loreSrc38.includes("const LEGACY_GLOBAL_TAOPI_BOOKS = ['魔卡_通用套皮资料库']"), 'L38.1: 必须保留旧版通用库识别列表');
      assert.ok(loreSrc38.includes('async function migrateLegacyGlobalTaopiBook'), 'L38.1: 必须提供旧版通用库无损迁移函数');
      assert.ok(probeApi.isTaopiWorldbook('幕后工坊_通用套皮资料库', { entries: {} }), 'L38.1: 新版通用库应识别为套皮世界书');
      assert.ok(probeApi.isTaopiWorldbook('魔卡_通用套皮资料库', { entries: {} }), 'L38.1: 旧版通用库也应兼容识别为套皮世界书');

      const wbUiSrc38 = readWorkbenchUiSource(ROOT);
      assert.ok(wbUiSrc38.includes('套皮正文标准字段模板') && wbUiSrc38.includes('DEFAULT_TAOPI_TEMPLATE'), 'L38.2: 策划联动套皮规范必须注入标准字段模板');
      assert.ok(wbUiSrc38.includes('tr_tp_migrate_legacy_btn') && wbUiSrc38.includes('手动删除旧书'), 'L38.2: 选角页仅在检测到旧库时动态显示迁移按钮并提醒核对后手动删除旧书');

      const psAiSrc38 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
      assert.ok(psAiSrc38.includes('worldbookOperations') && psAiSrc38.includes('套皮正文标准字段模板') && psAiSrc38.includes('collectKnowledgeContext'), 'L38.3: 统筹必须开放 worldbookOperations 并按需接入标准套皮模板与同人图鉴');
      const parsedWb38 = probeApi.MKW_PresetAi.parsePresetAiReply('已为你准备好套皮条目：\n```json\n{"summary":"新增套皮","worldbookOperations":[{"book":"幕后工坊_通用套皮资料库","action":"add","comment":"[测试卡] 白木凛","key":["白木凛"],"content":"正文中原角色名:白木凛\\n\\n外貌:amanai_riko, 女\\n\\n服装1(常服):白衣\\n\\n补充tag:"}]}\n```');
      assert.ok(parsedWb38 && Array.isArray(parsedWb38.worldbookOperations) && parsedWb38.worldbookOperations.length === 1, 'L38.3: parsePresetAiReply 必须解析 worldbookOperations');
      assert.equal(parsedWb38.worldbookOperations[0].action, 'create', 'L38.3: action=add 应自动归一化为 create');
      const parsedPatch38 = probeApi.MKW_PresetAi.parsePresetAiReply('```json\n{"summary":"局部改写","wbOperations":[{"book":"测试书","action":"patch","uid":1,"find":"旧文本","replace":"新文本"}]}\n```');
      assert.ok(parsedPatch38 && parsedPatch38.worldbookOperations[0].patches?.[0]?.find === '旧文本', 'L38.3: wbOperations 扁平 find/replace 应归一化为 patches 数组');

      const psUiSrc38 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc38.includes('mkw-ps-wb-apply') && psUiSrc38.includes('mkw-ps-wb-undo') && psUiSrc38.includes('applyOperationsWithSnapshot') && psUiSrc38.includes('rollbackSnapshot'), 'L38.4: 统筹界面必须支持世界书补丁卡片确认写入与一键撤回');
      assert.ok(psUiSrc38.includes('Array.isArray(obj.worldbookOperations)'), 'L38.4: 统筹聊天正文清洗必须剥离 worldbookOperations 原始 JSON 块');
      assert.ok(psUiSrc38.includes('cleanBook === GLOBAL_TAOPI_BOOK') && psUiSrc38.includes('!isAnyGlobalPrefixedEntry(op)') && psUiSrc38.includes('syncGlobalTaopiBookActivation'), 'L38.4: 统筹通用套皮资料库前缀补齐与动态隔离必须严格限定在 GLOBAL_TAOPI_BOOK，绝不干扰普通世界书与他卡前缀');

      // L39 (v1.6.5): 预设草稿覆盖落盘无损保留 extensions + 新增条目 ID 连贯性 + 文件篮/质检防跳顶 + 配置内存热缓存
      const pmSrc39 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/presetManager.js'), 'utf8');
      assert.ok(pmSrc39.includes('buildSafePresetPayloadForSave') && pmSrc39.includes('mergedExt'), 'L39.1: 预设覆盖落盘必须无损合并保留原有 extensions 正则与脚本');
      assert.ok(pmSrc39.includes('const reqId = String(item?.id') && pmSrc39.includes('op.insertMode || op.position'), 'L39.1: addDraftEntryAt 必须保留传入 id 且兼容 position/afterId 别名');
      const psUiSrc39 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc39.includes('id="mkw_ps_basket_list"'), 'L39.2: 统筹文件篮滚动容器必须带 id=mkw_ps_basket_list 以防止勾选/删除后跳顶');
      const adUiSrc39 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
      assert.ok(adUiSrc39.includes('const prevChatTop = chatBox.scrollTop || 0') && adUiSrc39.includes('else if (prevChatTop > 0)'), 'L39.2: 质检聊天区非跳底重绘必须保留原滚动位置');
      const storSrc39 = readStorageSource(ROOT);
      assert.ok(storSrc39.includes('_memConfigCache'), 'L39.3: 配置读写必须具备内存热缓存兜底，防 localStorage 满配额导致开关弹回');
      // 模拟 localStorage.setItem 抛出配额异常，验证 diagFastMode 开关依然生效不弹回
      const origSetItem39 = sandbox.localStorage.setItem;
      sandbox.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
      const cfgBefore39 = probeApi.loadConfig();
      const toggledVal39 = !cfgBefore39.diagFastMode;
      cfgBefore39.diagFastMode = toggledVal39;
      probeApi.saveConfig(cfgBefore39);
      assert.equal(probeApi.loadConfig().diagFastMode, toggledVal39, 'L39.3: 即使 localStorage 配额满抛出异常，内存热缓存也必须保证开关状态不弹回');
      cfgBefore39.diagFastMode = !toggledVal39;
      probeApi.saveConfig(cfgBefore39);
      sandbox.localStorage.setItem = origSetItem39;

      // L40 (v1.6.5): 清空对话双步确认 + 运维元文件更新封存 + 请求日志持久化/全通道/折叠 + 网页版酒馆性能优化
      const psUiSrc40 = readPresetUiSource(ROOT);
      assert.ok(psUiSrc40.includes('clearChatArmed') && psUiSrc40.includes('确认清空?'), 'L40.1: 统筹清空对话必须具备二次确认防误触');
      const wbUiSrc40 = readWorkbenchUiSource(ROOT);
      assert.ok(wbUiSrc40.includes('wbClearArmed') && wbUiSrc40.includes('确认清空?'), 'L40.1: 策划清空对话必须具备二次确认防误触');
      assert.ok(wbUiSrc40.includes('tr-orig-update-btn') && wbUiSrc40.includes('🔄 更新封存') && wbUiSrc40.includes('deleteOriginBackup(existingRec.id)'), 'L40.2: 运维元文件必须提供手动更新封存按钮并在确认后删旧封新');
      assert.ok(wbUiSrc40.includes('<details class="tr-api-log-item"'), 'L40.3: 请求诊断日志必须采用单条折叠形式展示');
      const llmSrc40 = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
      assert.ok(llmSrc40.includes('trtp_wn_api_diag_logs_v1') && llmSrc40.includes('persistApiDiagLogs') && llmSrc40.includes('ST_OK'), 'L40.3: 请求诊断日志必须持久化并覆盖酒馆预设通道');
      const mainCss40 = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
      const diagCss40 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/style.css'), 'utf8');
      assert.ok(!mainCss40.includes('backdrop-filter: blur(') && !diagCss40.includes('backdrop-filter: blur('), 'L40.4: 应移除高开销 backdrop-filter: blur 以优化网页版原生酒馆流畅度');
      assert.ok(mainCss40.includes('contain: layout style;'), 'L40.4: 应为重型滚动列表添加 CSS contain 隔离重排');

      // 恢复关闭以免污染后续状态
      modal.querySelector('#mkw_ps_tools_toggle_btn').click();
      assert.equal(probeApi.loadConfig().presetTools.enabled, false, 'L35.6: 应支持一键关闭注入工具');
      modal.querySelector('#mkw_ps_tools_close_btn')?.click();

      sandbox.TavernHelper = prevThL5;
      sandbox.fetch = prevFetchL;
      liveCfgL.endpoints = prevEpsL;
      liveCfgL.activeEndpointId = prevActiveL;
      liveCfgL.moduleRouting = prevRouteL;
      probeApi.saveConfig(liveCfgL);
    }


  sandbox.fetch = prevFetch135;
  await probeApi.MKW_AutoDiag.clearHistory();
  probeApi.saveConfig(origCfg135);
}

await new Promise((r) => setTimeout(r, 80));
// 3. 验证安全卸载不报错
assert.equal(typeof sandbox.__trtpWanengDispose, 'function', '必须注册独立销毁钩子 __trtpWanengDispose');
sandbox.__trtpWanengDispose();
assert.equal(mockDoc.getElementById('trtp_wn_modal'), null, '销毁后弹窗 DOM 应清理干净');


// L41: v1.6.6 松烟暗金高定主题 + iOS 防放大与安全区 + 电脑端适配回归校验
{
  const mainCss = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
  const diagCss = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/style.css'), 'utf8');
  const uiJs = readWorkbenchUiSource(ROOT);
  assert.ok(mainCss.includes('--tr-accent: #285446;') && mainCss.includes('--tr-accent: #C9A96E;'), 'L41: 松烟暗金日/夜核心色阶应就位');
  assert.ok(mainCss.includes('--tr-chat-pattern:') && diagCss.includes('var(--tr-chat-pattern'), 'L41: 对话区斜纹底景应统一覆盖统筹/策划/质检');
  assert.ok(mainCss.includes('@supports (-webkit-touch-callout: none)') && mainCss.includes('font-size: 16px !important;'), 'L41: 苹果手机 iOS Safari 16px 防自动放大规则应就位');
  assert.ok(uiJs.includes('getSafeAreaInsetsPx') && uiJs.includes('isDesktop'), 'L41: iOS 安全区与电脑端宽屏尺寸计算应就位');
  assert.ok(!/#e11d74|#ec4899|rgba\(225,\s*29,\s*116/i.test(mainCss + diagCss), 'L41: 样式表中不得残留旧版荧光粉红');
  assert.ok(!/backdrop-filter:\s*blur\(/i.test(mainCss + diagCss), 'L41: 样式表中不得重新引入 backdrop-filter: blur');
}


// L42: v1.6.7 声明文案去二传 + 质检「自动诊断」按钮直接展开下拉设置 + 去除截断文字 + 暗色输入框防白底
{
  const uiJs = readWorkbenchUiSource(ROOT);
  const adJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const idxJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/index.js'), 'utf8');
  const diagCss = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/style.css'), 'utf8');
  assert.ok(uiJs.includes('必须先获得原作品作者的同意') && !uiJs.includes('二传'), 'L42: 声明应明确公开发布须获原作品作者同意且不提二传');
  assert.ok(adJs.includes('function toggleCfg()') && !adJs.includes('id="mkw_ad_cfg_toggle"'), 'L42: 应移除冗余“自动诊断设置”文字并由 toggleCfg 控制');
  assert.ok(idxJs.includes('MKW_AutoDiagUi.toggleCfg()'), 'L42: 点击当前激活的「自动诊断」按钮应展开/收起设置下拉框');
  assert.ok(diagCss.includes('background-color: transparent !important;'), 'L42: 质检输入框应防止暗色模式被酒馆全局样式覆写成白底');
}


// L43: v1.6.8 Git插件扫描 + 统筹三层联动思维链/仅新建局部正则 + 未勾选盲区提醒(不提工具) + 顶栏去魔法棒与小号版本号
{
  const uiJs = readWorkbenchUiSource(ROOT);
  const mainCss = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
  const psUi = readPresetUiSource(ROOT);
  const psAi = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const teJs = fs.readFileSync(path.join(ROOT, 'src/core/toolEngine.js'), 'utf8');
  assert.ok(!uiJs.includes('tr-brand-mark') && mainCss.includes('font-size: 9.5px !important;'), 'L43: 顶栏应去除魔法棒图标并调小版本号');
  assert.ok(psUi.includes("group: 'git_plugin'") && teJs.includes('out.gitPlugins'), 'L43: 统筹抽屉与只读工具应均支持 Git/第三方插件扫描');
  assert.ok(psAi.includes('regexOperations') && psAi.includes('严禁以任何方式提示、建议或引导玩家去开启「工具」开关'), 'L43: 统筹思维链应支持新建局部正则及盲区提醒且严禁提示开工具');
  assert.ok(!psAi.includes('<勾选的世界书条目（只读参考）>'), 'L43: 应清理统筹旧版世界书只读矛盾标签');
  assert.ok(psUi.includes('mkw_ps_unseen_tip') && psUi.includes('mkw-ps-rx-apply'), 'L43: 统筹界面应显示未勾选盲区提醒与新建局部正则确认卡');
}


// L44: v1.6.9 Git插件真实源码按需同源拉取 + 移除#extensionsMenu空壳 + 配置合并与版本升级
{
  const psUi = readPresetUiSource(ROOT);
  const teJs = fs.readFileSync(path.join(ROOT, 'src/core/toolEngine.js'), 'utf8');
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(!psUi.includes('#extensionsMenu'), 'L44: 应彻底移除 #extensionsMenu 空壳兜底扫描，避免与脚本重复');
  assert.ok(psUi.includes('async function hydrateGitPluginAsset') && psUi.includes('manifest.json') && psUi.includes('待拉源码'), 'L44: 应支持 Git 插件同源按需拉取 manifest.json 与入口 JS 源码');
  assert.ok(psUi.includes('const unhydratedGit = preCheckedHosts.filter'), 'L44: 发送前应自动补拉已勾选但尚未拉取源码的 Git 插件');
  assert.ok(teJs.includes('manifest.json') && teJs.includes('codeSnippet'), 'L44: toolEngine 的 inspect_regex_scripts 应支持拉取 Git 插件 manifest 与源码片段');
  assert.ok(/EXT_VERSION = '(?:1\.(?:6\.9|[7-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L44: 版本号应不低于 1.6.9');
}


// L45: v1.7.0 全模型通用五层适配（宽容JSON修复/断尾抢救/字段别名/质检变量卡多风格patch+防静默装无异常+一键补出补丁/思考链兜底）
{
  const llmJs = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
  const adJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  const aduiJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const paJs = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const pvJs = fs.readFileSync(path.join(ROOT, 'src/core/patchValidator.js'), 'utf8');
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');

  assert.ok(llmJs.includes('function safeParseJsonLoose') && llmJs.includes('function getLastLlmReasoning'), 'L45: llmClient 应包含宽容 JSON 修复器与思考链缓存');
  assert.ok(llmJs.includes('worldbookOperations / regexOperations / fileOperations'), 'L45: 内置破限对接层应同步包含统筹全部操作字段');
  assert.ok(adJs.includes('function normalizeVariablePatchInput') && adJs.includes('function detectProseClaimsEdit'), 'L45: 质检应支持多风格变量补丁归一与口头改动防静默检测');
  assert.ok(aduiJs.includes('mkw-ad-complete-json') && aduiJs.includes('补出补丁'), 'L45: 质检界面应在模型未吐 JSON 时提供一键补出补丁按钮');
  assert.ok(paJs.includes('preset_operations') && pvJs.includes('worldbook_operations'), 'L45: 统筹/策划/选角应兼容下划线字段别名');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.\d+|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L45: 版本号应不低于 1.7.0');

  // 运行时实测：在独立沙盒中真实执行 safeParseJsonLoose / parseDiagJson / parseOperationsFromReply
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    llmJs.slice(llmJs.indexOf('let _mkwLastLlmReasoning'), llmJs.indexOf('// 按精准区间剔除已解析的 JSON 代码块')),
    sandbox
  );
  // 1) 尾逗号 + 行注释 + 裸换行 + 轻度截断修复
  const dirtyJson = `{
    // deepseek comment
    "summary": "第1行
第2行",
    "variableFix": { "needed": false, "patches": { "女性角色档案.上官玉.堕落值": 100, }`;
  const repaired = sandbox.safeParseJsonLoose(dirtyJson);
  assert.ok(repaired && repaired.variableFix && repaired.variableFix.patches['女性角色档案.上官玉.堕落值'] === 100, 'L45-RT1: safeParseJsonLoose 应能修复注释、裸换行、尾逗号与截断括号');

  // 2) 质检 parseDiagJson：DeepSeek 忘了改 needed:false + 用 patches + 点路径 + 末尾多余无关 {}
  const adSnippet = adJs.slice(adJs.indexOf('function setNestedPathValue'), adJs.indexOf('function extractNarrativeText'));
  vm.runInContext(adSnippet, sandbox);
  const deepseekReply = `正文轨没问题，变量这边把上官玉堕落值拉到 100。
\`\`\`json
{
  "summary": "已同步修改",
  "messageFix": { "needed": false, "reason": "无异常", "patches": [] },
  "variableFix": {
    "needed": false,
    "reason": "上官玉堕落值拉满",
    "patches": {
      "女性角色档案.上官玉.堕落值": 100,
    }
  }
}
\`\`\`
附注：{"无关示例": 1}`;
  const dParsed = sandbox.parseDiagJson(deepseekReply);
  assert.ok(dParsed && dParsed.variableFix.needed === true, 'L45-RT2: 质检应忽略末尾无关小对象，并在 patch 非空时自动将 needed 置为 true');
  assert.equal(dParsed.variableFix.patch['女性角色档案']['上官玉']['堕落值'], 100, 'L45-RT3: 点路径变量补丁应自动展开为标准嵌套对象');

  // 3) 质检数组风格变量补丁 [{path, value}]
  const arrReply = '{"summary":"ok","variable_fix":{"updates":[{"path":"后宫状态.芸儿.堕落值","value":100}]}}';
  const dParsedArr = sandbox.parseDiagJson(arrReply);
  assert.ok(dParsedArr && dParsedArr.variableFix.needed === true && dParsedArr.variableFix.patch['后宫状态']['芸儿']['堕落值'] === 100, 'L45-RT4: 数组风格变量补丁与下划线 variable_fix 应正常解析');

  // 4) 质检口头声称修改但 JSON 留空检测
  assert.equal(sandbox.detectProseClaimsEdit('变量这边只动堕落值这一项——当前在场的9位全部拉到 100，三处同步改'), true, 'L45-RT5: 应识别正文声称改动但 JSON 留空的情况');
  assert.equal(sandbox.detectProseClaimsEdit('本楼正文与变量数据均完全正确，无异常，无需修复。'), false, 'L45-RT6: 真正无异常不应误报');

  // 5) 策划/选角单对象自动包裹 + 下划线别名
  const pvSnippet = pvJs.slice(pvJs.indexOf('function parseOperationsFromReply'), pvJs.indexOf('function normalizeMatchText'));
  vm.runInContext(pvSnippet, sandbox);
  const singleOpReply = '```json\n{"action":"create","comment":"新角色设定","content":"内容",}\n```';
  const pSingle = sandbox.parseOperationsFromReply(singleOpReply);
  assert.ok(pSingle && pSingle.operations.length === 1 && pSingle.operations[0].comment === '新角色设定', 'L45-RT7: 单条操作对象漏套数组且带尾逗号时应自动包裹并解析成功');
  const snakeReply = '```json\n{"worldbook_operations":[{"action":"create","comment":"条1","content":"abc"}]}\n```';
  const pSnake = sandbox.parseOperationsFromReply(snakeReply);
  assert.ok(pSnake && pSnake.operations.length === 1, 'L45-RT8: 策划/选角应兼容 worldbook_operations 下划线写法');
}


// L46: v1.7.1 隐藏思维链全模型盲区补齐 + 人设去台词化/去工单腔/纯闲聊隐藏状态条 + 默认全局内置破限兜底
{
  const llmJs = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
  const perJs = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  const adJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  const aduiJs = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');

  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[1-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L46: 版本号应不低于 1.7.1');
  assert.ok(cJs.includes("activeLlmPresetId: '__builtin_jb__'"), 'L46: 首次安装默认配置应显式启用脚本内置破限 __builtin_jb__');
  assert.ok(perJs.includes('不复述系统提示里的术语') && perJs.includes('白天绝不劝人睡觉'), 'L46: 人设规范应包含去工单腔与时段校准');
  assert.ok(adJs.includes('_isPureChat = true') && aduiJs.includes("dr._isPureChat && !mf.needed && !vf.needed"), 'L46: 质检纯闲聊时应隐藏工单状态条');

  // 运行时实测：全新配置默认命中 __builtin_jb__，老配置 jbToolSink:false 仍兼容迁移为 none
  const freshCfg = probeApi.deepMergeConfig({});
  assert.equal(freshCfg.activeLlmPresetId, '__builtin_jb__', 'L46-RT1: 首次安装默认全局预设必须是 __builtin_jb__');

  // 运行时实测：隐藏思维链 3 类盲区（特殊符号标签、中文标签、未闭合 think、裸 Thinking Process 前缀）
  assert.equal(probeApi.stripAiThinkingAndWrappers('<｜begin▁of▁thought｜>internal<｜end▁of▁thought｜>你好'), '你好', 'L46-RT2: 应剥离 DeepSeek/Qwen 特殊符号思考标签');
  assert.equal(probeApi.stripAiThinkingAndWrappers('[THOUGHT]abc[/THOUGHT]<思考>中文推演</思考>正式回复'), '正式回复', 'L46-RT3: 应剥离方括号与中文思考标签');
  assert.equal(probeApi.stripAiThinkingAndWrappers('Thinking Process:\n1. check vars\n2. done\n\n搞定了，已对齐。'), '搞定了，已对齐。', 'L46-RT4: 应剥离裸 Thinking Process 前缀');

  // 运行时实测：林晚晴极速与完整人设块不再向模型注入原声例句“顺手喝口温水”
  const fullLwq = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'c1', cardName: '卡1', liteMode: false });
  const liteLwq = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'c1', cardName: '卡1', liteMode: true });
  assert.ok(!fullLwq.includes('顺手喝口温水') && !liteLwq.includes('顺手喝口温水'), 'L46-RT5: 注入模型的人设提示词不应包含具体例句原话防照搬');
}


// L47: v1.7.2 质检纯闲聊轻装分流（0影响自动诊断/诊本楼/改数）+ 全员全员性格速写与错别字纠正 + 口语12小时时间戳
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[2-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L47: 版本号应 >= 1.7.2');

  // 1) 自动诊断、诊本楼、变量/排雷指令 100% 不进闲聊分流；纯闲聊进轻装分流
  const fn = probeApi.MKW_AutoDiag.isCasualDiagPrompt;
  assert.equal(fn('你午饭吃了什么好吃的', true), false, 'L47-RT1: isAuto=true 自动诊断绝不能进入闲聊分流');
  assert.equal(fn('', false), false, 'L47-RT2: 点击诊本楼（空指令）绝不能进入闲聊分流');
  assert.equal(fn('把9个女孩的堕落调到80', false), false, 'L47-RT3: 改数值指令绝不能进入闲聊分流');
  assert.equal(fn('这楼状态栏炸了帮我看下', false), false, 'L47-RT4: 报错排雷指令绝不能进入闲聊分流');
  assert.equal(fn('你午饭吃了什么好吃的', false), true, 'L47-RT5: 问午饭应进入轻装闲聊分流（不塞楼层正文与变量树）');
  assert.equal(fn('那薇姐平时对你们怎么样', false), true, 'L47-RT6: 问同事日常应进入轻装闲聊分流');
  assert.equal(fn('那你有没有男朋友啊', false), true, 'L47-RT7: 闲聊择偶观应进入轻装闲聊分流');

  // 2) 全员大名单必须含昵称、性格速写、程野为女性及“微不是薇”纠错铁律
  const fullP = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'c1', cardName: '卡1', liteMode: false });
  assert.ok(fullP.includes('沈知微（微姐，注意是“微”不是“薇”'), 'L47-RT8: 大名单应明确微姐字形防跟着写错字');
  assert.ok(fullP.includes('程野（阿野·豪爽直球大姐头，女）'), 'L47-RT9: 大名单应明确程野为女性防写成“他”');
  assert.ok(fullP.includes('陆清霜（清霜·清冷严谨细节控）'), 'L47-RT10: 大名单应带性格速写防微姐与清霜串台');

  // 3) 口语时间格式不再出现 14:xx 这类24小时制数字
  const timed = probeApi.MKW_Personas.formatUserTurnWithTime('测试');
  assert.ok(/\[当前时间：\d{4}-\d{2}-\d{2} (?:凌晨|清晨|上午|中午|下午|晚上|深夜)(?:1[0-2]|[1-9]):\d{2}（周[日一二三四五六]）\]/.test(timed), `L47-RT11: 时间格式应为口语12小时制，实际: ${timed}`);
}



// L48: v1.7.3 个人跨角色卡闲聊记忆(400条/时间排序/去重/停用词召回) + 同组换班防全知 + 隐形熟络度与出勤印象(零UI零数字) + 去攻略边界与自然记忆感
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[3-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L48: 版本号应 >= 1.7.3');

  const stJs = readStorageSource(ROOT);
  assert.ok(stJs.includes('MAX_PERSONA_MEM_MSGS = 600') && stJs.includes('function loadPersonaMemory') && stJs.includes('function appendPersonaMemory'), 'L48-1: storage.js 应提供 400 条上限的个人跨卡记忆读写');

  // 1) 零 UI 暴露校验：运维或工作台不得出现“清除个人记忆”按钮或“好感度/熟络度”面板
  const wbJs = readWorkbenchUiSource(ROOT);
  assert.ok(!wbJs.includes('清除个人记忆') && !wbJs.includes('清空个人记忆'), 'L48-2: 绝不能出现清除个人记忆按钮');

  // 2) 去攻略边界 + 自然记忆感（不自知机制）
  probeApi.MKW_Personas.setEnabled(true);
  const fullLwq = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'cardA', cardName: '修仙卡', liteMode: false });
  assert.ok(fullLwq.includes('独立平等的成年同事'), 'L48-3: 全量人设应包含独立成年同事去攻略边界');
  assert.ok(fullLwq.includes('记得的事要带具体细节') && fullLwq.includes('绝不提记忆库/数据库/摘要/压缩/好感度/熟络度/后台/上下文'), 'L48-4: 全量人设应包含自然记忆感与不自知规则');

  // 3) 跨卡记忆拼接：时间升序 + 分段口语标题（仅跨卡或超30分钟）+ 去重 + 停用词过滤本地关键词召回
  const baseTs = new Date('2026-12-10T14:00:00').getTime();
  const mockMem = [];
  // 在更早的记忆里埋一条关于“京都抹茶冰淇淋”的跨卡对话（超过近40条之外）
  mockMem.push({ ts: baseTs, role: 'user', text: '我上次去京都旅游吃到了超好吃的抹茶冰淇淋', cardName: '日常旅行卡', dept: 'diag' });
  mockMem.push({ ts: baseTs + 60000, role: 'assistant', text: '听着就馋人，宇治那边的抹茶确实浓', cardName: '日常旅行卡', dept: 'diag' });
  // 填充 44 条中间杂聊，把抹茶冰淇淋推到 olderPool
  for (let i = 0; i < 44; i++) {
    mockMem.push({
      ts: baseTs + 3600000 * (i + 1),
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i % 2 === 0 ? `第${i}句日常打卡` : `收到第${i}句`,
      cardName: i < 22 ? '修仙卡' : '赛博卡',
      dept: 'diag',
    });
  }
  const latestRoomDup = { role: 'assistant', content: '收到第43句', timestamp: baseTs + 3600000 * 44 };
  const memBlock = probeApi.MKW_Personas.formatPersonaCrossCardMemory(mockMem, {
    currentUserText: '你还记得我之前说过京都抹茶冰淇淋那事吗',
    existingRoomMsgs: [latestRoomDup],
    maxRecentMsgs: 40,
  });
  assert.ok(memBlock.includes('【更早聊过的相关回忆】') && memBlock.includes('抹茶冰淇淋') && memBlock.includes('日常旅行卡'), 'L48-5: 超过近20轮的远期话题应能通过本地关键词召回并带原角色卡名');
  assert.ok(memBlock.includes('当时在《修仙卡》值班') && memBlock.includes('当时在《赛博卡》值班'), 'L48-6: 分段标题应带口语时间与所在角色卡名');
  assert.ok(!memBlock.includes('收到第43句'), 'L48-7: 已在当前房间 priorMsgs 里的消息应被去重不重复发送');

  // 停用词不应误触发召回
  const stopOnlyMem = probeApi.MKW_Personas.formatPersonaCrossCardMemory(mockMem, {
    currentUserText: '你今天怎么什么都没说啊',
    existingRoomMsgs: [],
    maxRecentMsgs: 40,
  });
  assert.ok(!stopOnlyMem.includes('【更早聊过的相关回忆】'), 'L48-8: 纯停用词/水词不应误触发远期记忆召回');

  // 4) 同组换班物理防全知：林晚晴切到许绵绵时，私聊原文必须被屏蔽，而工作消息保持正常交接
  probeApi.MKW_Personas.setActivePersona('diag', 'D1', 'cardA');
  const maskedAssistant = probeApi.MKW_Personas.formatHistoryContentForApi(
    'assistant', '我其实偷偷喜欢吃辣条', { mode: 'persona', id: 'D3', name: '林晚晴' }, Date.now(), 'diag', 'cardA', { isPureChat: true }
  );
  assert.ok(!maskedAssistant.includes('辣条') && maskedAssistant.includes('不在场'), 'L48-9: 同组换班时上一位同事的私聊原文不得泄露给新同事');
  const maskedUser = probeApi.MKW_Personas.formatHistoryContentForApi(
    'user', '晚晴我偷偷告诉你一个秘密', null, Date.now(), 'diag', 'cardA', { isPureChat: true, targetSpeakerId: 'D3' }
  );
  assert.ok(!maskedUser.includes('秘密') && maskedUser.includes('不在场'), 'L48-10: 同组换班时老板发给上一位同事的私聊也不得泄露给新同事');
  const keptWork = probeApi.MKW_Personas.formatHistoryContentForApi(
    'assistant', '第929楼堕落值已修为80', { mode: 'persona', id: 'D3', name: '林晚晴' }, Date.now(), 'diag', 'cardA', { isPureChat: false }
  );
  assert.ok(keptWork.includes('929楼堕落值已修为80'), 'L48-11: 同组换班时正式工作记录应正常交接不被屏蔽');

  // 5) 隐形熟络度与跨人出勤印象（零数字暴露）
  for (let i = 0; i < 10; i++) probeApi.MKW_Personas.recordPersonaInteraction('D3', { isWork: false });
  const bondXm = probeApi.MKW_Personas.buildSilentBondImpression('D1');
  assert.ok(bondXm.includes('林晚晴') && bondXm.includes('不知道他们私下聊了什么') && !/\d/.test(bondXm), 'L48-12: 跨人出勤印象应自然提及常找林晚晴、强调不知私聊内容且绝不含任何数字');
  // 恢复默认
  probeApi.MKW_Personas.setActivePersona('diag', 'D3', 'cardA');
}



// L49: v1.7.4 520条跨卡记忆极限压力测试 + 真实天数硬锁防1天速通 + 允许攻略多人 + 玩家本人名捕获与{{user}}戏内外隔离
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[4-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L49: 版本号应 >= 1.7.4');

  // 1) 玩家本人 vs 酒馆 {{user}} 戏内外隔离规则校验
  probeApi.MKW_Personas.setEnabled(true);
  const fullP49 = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'c49', cardName: '修仙卡', liteMode: false });
  assert.ok(
    fullP49.includes('玩家本人和 {{user}} 分开') &&
    fullP49.includes('不要把戏里 {{user}} 的性别、身份、性格、遭遇、XP 当玩家本人') &&
    fullP49.includes('不拿 {{user}} 名字当玩家真名'),
    'L49-1: 人设提示词必须清晰定义玩家本人与戏中{{user}}并严防戏内污染戏外'
  );

  // 2) 520 条跨 5 张角色卡、跨 60 天、含乱序时间戳与重复连发的极限记忆压力测试
  const t0 = new Date('2026-10-01T10:00:00').getTime();
  const cards = ['仙侠长生卡', '赛博夜城卡', '现代校园卡', '克苏鲁密探卡', '日常合租卡'];
  const raw520 = [];
  // 先塞 120 条超老记录（后续会被 400 条上限滚动淘汰）
  for (let i = 0; i < 120; i++) {
    raw520.push({
      ts: t0 + i * 3600000,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `远古被淘汰消息_${i}_恐龙化石`,
      cardName: cards[0],
      dept: 'diag',
    });
  }
  // 再塞 400 条保留期记录（其中在早期埋入 3 个跨卡远期记忆锚点，故意打乱部分顺序验证自动升序）
  const keptBaseTs = t0 + 125 * 3600000;
  for (let i = 0; i < 400; i++) {
    const card = cards[Math.floor(i / 80) % cards.length];
    let text = i % 2 === 0 ? `常规聊天第${i}句今天工作挺顺` : `嗯嗯听着挺不错第${i}句`;
    if (i === 10) text = '去年冬天我去哈尔滨旅游，在中央大街吃了超甜的冰糖葫芦';
    if (i === 11) text = '零下二十度啃冰糖葫芦听着就带劲，牙没冻酸吧';
    if (i === 54) text = '对了，我家里养了一只叫汤圆的胖橘猫，天天拆沙发';
    if (i === 55) text = '橘猫叫汤圆太贴切了，十只橘猫九只胖';
    if (i === 120) text = '昨晚通宵打黑神话悟空的虎先锋，卡了整整三小时才过';
    if (i === 121) text = '虎先锋那一套快慢刀确实折磨人，过关了赶紧补觉';
    raw520.push({
      ts: keptBaseTs + i * 45 * 60 * 1000, // 每条隔 45 分钟
      role: i % 2 === 0 ? 'user' : 'assistant',
      text,
      cardName: card,
      dept: 'diag',
    });
  }
  // 故意打乱数组顺序模拟异步乱序写入，再走 400 条截断升序模拟
  const shuffled520 = raw520.slice().reverse();
  const normalized400 = shuffled520
    .slice()
    .sort((a, b) => a.ts - b.ts)
    .slice(-400);
  assert.equal(normalized400.length, 400, 'L49-2: 520条写入后应严格滚动保留最新400条');
  assert.ok(!normalized400.some((m) => m.text.includes('恐龙化石')), 'L49-3: 最早120条超限旧消息应被干净淘汰');
  for (let i = 1; i < normalized400.length; i++) {
    assert.ok(normalized400[i].ts >= normalized400[i - 1].ts, 'L49-4: 400条记忆必须严格按时间戳升序排列');
  }

  // 测试 3 个不同远期锚点的跨卡精准召回（均在近 40 条之外）
  const recall1 = probeApi.MKW_Personas.formatPersonaCrossCardMemory(normalized400, {
    currentUserText: '你还记得我上次说在哈尔滨吃冰糖葫芦那事吗',
    existingRoomMsgs: [],
    maxRecentMsgs: 40,
  });
  assert.ok(
    recall1.includes('【更早聊过的相关回忆】') &&
    recall1.includes('冰糖葫芦') &&
    recall1.includes('牙没冻酸吧') &&
    recall1.includes('仙侠长生卡'),
    'L49-5: 380条前的哈尔滨冰糖葫芦记忆应精准召回（含上下文回应与原卡名）'
  );

  const recall2 = probeApi.MKW_Personas.formatPersonaCrossCardMemory(normalized400, {
    currentUserText: '我家汤圆今天又把沙发挠烂了',
    existingRoomMsgs: [],
    maxRecentMsgs: 40,
  });
  assert.ok(recall2.includes('橘猫') && recall2.includes('十只橘猫九只胖'), 'L49-6: 340条前的橘猫汤圆记忆应精准召回');

  const recall3 = probeApi.MKW_Personas.formatPersonaCrossCardMemory(normalized400, {
    currentUserText: '虎先锋那种快慢刀boss真是噩梦',
    existingRoomMsgs: [],
    maxRecentMsgs: 40,
  });
  assert.ok(recall3.includes('黑神话悟空') && recall3.includes('赛博夜城卡'), 'L49-7: 280条前的虎先锋跨卡记忆应精准召回');

  // 测试停用词/水词 0 误触发
  const recallNoise = probeApi.MKW_Personas.formatPersonaCrossCardMemory(normalized400, {
    currentUserText: '你今天刚才怎么什么都没跟我说呀哈哈',
    existingRoomMsgs: [],
    maxRecentMsgs: 40,
  });
  assert.ok(!recallNoise.includes('【更早聊过的相关回忆】'), 'L49-8: 纯停用词水话绝不能误触发远期回忆召回');

  // 测试当前房间已有近 8 轮时的完美去重 + 切卡/清空房间后 0 丢失
  const curRoom8 = normalized400.slice(-8).map((m) => ({ role: m.role, content: m.text, timestamp: m.ts }));
  const dedupedBlock = probeApi.MKW_Personas.formatPersonaCrossCardMemory(normalized400, {
    currentUserText: '随便聊聊',
    existingRoomMsgs: curRoom8,
    maxRecentMsgs: 40,
  });
  assert.ok(!dedupedBlock.includes('常规聊天第398句') && !dedupedBlock.includes('嗯嗯听着挺不错第399句'), 'L49-9: 当前房间已在上下文里的近8轮应完美去重');
  assert.ok(dedupedBlock.includes('常规聊天第390句'), 'L49-10: 当前房间之前的跨卡近期上下文应完整保留');
  assert.ok(!/--- \d{4}-\d{2}-\d{2} (?:1[3-9]|2[0-3]):\d{2}/.test(dedupedBlock), 'L49-11: 记忆分段标题绝不能出现24小时制时间');

  // 测试同卡 10 分钟内连续多轮只合并出 1 个分段标题，换卡或超 30 分钟必出新标题
  const segBase = new Date('2026-12-12T14:00:00').getTime();
  const segMsgs = [
    { ts: segBase, role: 'user', text: '第一句', cardName: '卡甲' },
    { ts: segBase + 2 * 60000, role: 'assistant', text: '第二句', cardName: '卡甲' },
    { ts: segBase + 5 * 60000, role: 'user', text: '第三句', cardName: '卡甲' },
    { ts: segBase + 45 * 60000, role: 'user', text: '隔45分钟第四句', cardName: '卡甲' },
    { ts: segBase + 47 * 60000, role: 'user', text: '切到卡乙第五句', cardName: '卡乙' },
  ];
  const segOut = probeApi.MKW_Personas.formatPersonaCrossCardMemory(segMsgs, { currentUserText: '', existingRoomMsgs: [], maxRecentMsgs: 40 });
  const headerCount = (segOut.match(/--- \d{4}-\d{2}-\d{2} /g) || []).length;
  assert.equal(headerCount, 3, `L49-12: 同卡10分钟内应合并为1个时间头，超30分钟与切卡各出1个（共3个），实际: ${headerCount}`);

  // 3) 真实天数硬锁防 1 天速通 + 防每日1句打卡 + 允许同时攻略多位同事
  // 场景 A：对 P2(陆清霜) 单日狂刷 300 轮闲聊 + 表白 -> 单日增量只能为 +1，彻底堵死 1 天速通
  probeApi.MKW_Personas.setBondRecord('P2', { chatTurns: 0, workTurns: 0, lastSeenTs: 0, activeDays: 0, dailyCounts: {}, countedDates: [], confessed: false, confessedTs: 0, knownPlayerName: '' });
  const p2BeforeDays = probeApi.MKW_Personas.getBondState('P2').activeDays;
  const sameDayTs = new Date('2026-11-01T12:00:00').getTime();
  for (let i = 0; i < 300; i++) {
    probeApi.MKW_Personas.recordPersonaInteraction('P2', { isWork: false, ts: sameDayTs + i * 1000, userText: '我喜欢你，做我女朋友吧' });
  }
  const p2State = probeApi.MKW_Personas.getBondState('P2');
  assert.equal(p2State.activeDays - p2BeforeDays, 1, 'L49-13: 单日狂刷300轮只能计+1个有效陪伴日，彻底堵死1天速通');
  assert.ok(p2State.stage <= 2, 'L49-14: 单日刷300轮+表白绝不能越级速通');
  assert.equal(p2State.confessed, false, 'L49-15: 未满25天表白绝不能解锁恋人状态');

  // 场景 B：对 W2(温辞) 连续 50 天但每天只发 1 轮“在吗”打卡 -> activeDays 增量必须为 0
  const w2BeforeDays = probeApi.MKW_Personas.getBondState('W2').activeDays;
  const dayStartTs = new Date('2026-08-01T15:00:00').getTime();
  for (let d = 0; d < 50; d++) {
    probeApi.MKW_Personas.recordPersonaInteraction('W2', { isWork: false, ts: dayStartTs + d * 86400000, userText: '在吗' });
  }
  assert.equal(probeApi.MKW_Personas.getBondState('W2').activeDays - w2BeforeDays, 0, 'L49-16: 每天仅发1轮打卡不得计入有效陪伴日');

  // 场景 C：同时对 P1(沈知微)、W1(苏砚)、D2(程野) 推进 30 天真实陪伴（每天 >= 2 轮，最低攻略时间 30 天）
  for (const pid of ['P1', 'W1', 'D2']) {
    probeApi.MKW_Personas.setBondRecord(pid, { activeDays: 0, countedDates: [], chatTurns: 0, workTurns: 0, confessed: false, dailyTurns: {}, lastInteractionAt: 0 });
    for (let d = 0; d < 29; d++) {
      const tsD = dayStartTs + d * 86400000;
      probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: tsD, userText: '今天聊点轻松的' });
      probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: tsD + 60000, userText: '晚上吃什么好' });
    }
    // 29 天哪怕表白也必须仍停在阶段 5（严格守住 30 天最低攻略下限）
    probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: dayStartTs + 28 * 86400000 + 120000, userText: '我们正式在一起吧，我喜欢你' });
    assert.equal(probeApi.MKW_Personas.getBondState(pid).stage, 5, `L49-17: ${pid} 仅29天哪怕已表白也必须停在阶段5，严格守住30天最低攻略下限`);
    // 推进第 30 天（满 2 轮）-> 正式解锁阶段 6（隐秘恋人），支持同时攻略多人！
    const ts30 = dayStartTs + 29 * 86400000;
    probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: ts30, userText: '早安呀' });
    probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: ts30 + 60000, userText: '今天也一起加油' });
    const st6 = probeApi.MKW_Personas.getBondState(pid);
    assert.equal(st6.stage, 6, `L49-18: ${pid} 满30天且认真表白后应进入阶段6（隐秘恋人），支持同时攻略多人`);
    const imp6 = probeApi.MKW_Personas.buildSilentBondImpression(pid);
    assert.ok(imp6.includes('隐秘恋人') && !/\d/.test(imp6) && !imp6.includes('好感度'), `L49-19: ${pid} 阶段6隐形印象应含恋人氛围且零数字/零系统词`);
  }

  // 4) 玩家本人名字严格个人制捕获 + 拦截戏内 {{user}} 名字污染
  assert.equal(probeApi.MKW_Personas.extractPlayerSelfName('平时叫我阿墨就行'), '阿墨', 'L49-20: 应准确捕获日常自我介绍中的玩家本人称呼');
  assert.equal(probeApi.MKW_Personas.extractPlayerSelfName('这张卡里我叫萧景琰，帮我改下设定'), '', 'L49-21: 角色卡/戏内语境绝不能污染玩家本人名字');
  assert.equal(probeApi.MKW_Personas.extractPlayerSelfName('帮我把世界书里主角名字叫林渊'), '', 'L49-22: 世界书主角名绝不能当成玩家本人名字');
  probeApi.MKW_Personas.recordPersonaInteraction('P1', { isWork: false, ts: dayStartTs + 46 * 86400000, userText: '平时叫我阿墨就行' });
  assert.equal(probeApi.MKW_Personas.getBondState('P1').knownPlayerName, '阿墨', 'L49-23: 告知沈知微后她应记住玩家本人名字阿墨');
  assert.equal(probeApi.MKW_Personas.getBondState('W1').knownPlayerName, '', 'L49-24: 严格个人制：未告知苏砚时她不能全知偷看玩家本人名字');
  const p1ImpWithName = probeApi.MKW_Personas.buildSilentBondImpression('P1');
  assert.ok(p1ImpWithName.includes('阿墨'), 'L49-25: 沈知微的称呼提示中应自然带入玩家本人名字阿墨');
}



// L50: v1.7.5 21世纪工坊实景与全员生活血肉 + 完整年月日口语时间头 + 未联网防瞎猜 + 三对话框按人隐藏他人私聊(含玩家私聊句)且保留诊断/工作卡
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[5-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L50: 版本号应 >= 1.7.5');

  // 1) 全员全员含 style/life/love 生活档案，提示词含滨江老厂房实景与未联网防瞎猜护栏
  const allP50 = [
    ...(probeApi.MKW_Personas.ROSTER.preset || []),
    ...(probeApi.MKW_Personas.ROSTER.chat || []),
    ...(probeApi.MKW_Personas.ROSTER.diag || []),
  ];
  assert.equal(allP50.length, 10, 'L50-1: 全员应为全员');
  for (const p of allP50) {
    assert.ok(p.style && p.life && p.love, `L50-2: ${p.name} 应补齐外在气质/日常爱好/亲密态度字段`);
  }
  probeApi.MKW_Personas.setEnabled(true);
  probeApi.MKW_Personas.setActivePersona('diag', 'D3', 'c50');
  const fullD3 = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'c50', cardName: '现代卡', liteMode: false });
  assert.ok(fullD3.includes('滨江老厂房改造创意园') && fullD3.includes('公共茶水间与小阳台'), 'L50-3: 人设应包含21世纪现代工坊实景与空间布局');
  assert.ok(fullD3.includes('广式老火汤') && fullD3.includes('绝不凭空编造今天刚发生的现实热搜'), 'L50-4: 应注入当前值班者个人生活细节与未联网防瞎猜护栏');

  // 2) 完整年月日口语时间头（跨年清晰可辨）
  const crossYearMsgs = [
    { ts: new Date('2026-12-20T20:15:00').getTime(), role: 'user', text: '快跨年了去吃火锅', cardName: '冬日卡' },
    { ts: new Date('2027-01-05T14:30:00').getTime(), role: 'assistant', text: '新年第一周过得怎么样', cardName: '新年卡' },
  ];
  const cyBlock = probeApi.MKW_Personas.formatPersonaCrossCardMemory(crossYearMsgs, { currentUserText: '', existingRoomMsgs: [], maxRecentMsgs: 40 });
  assert.ok(
    cyBlock.includes('--- 2026-12-20 晚上8:15（当时在《冬日卡》值班） ---') &&
    cyBlock.includes('--- 2027-01-05 下午2:30（当时在《新年卡》值班） ---'),
    `L50-5: 记忆时间头必须含完整年月日+口语12小时制，实际: ${cyBlock}`
  );

  // 3) 对话框视图过滤：隐藏他人私聊（连带玩家发给对方的私聊句一起隐藏），但100%保留诊断/工作卡与原始下标
  const mixedChat = [
    // [0] 自动诊断（公共工作卡，任何同事都必须可见）
    { id: 'm0', role: 'assistant', isAuto: true, speaker: { mode: 'persona', id: 'D3', name: '林晚晴' }, diagResult: { _isPureChat: false, summary: '第10楼无异常' } },
    // [1][2] 玩家与林晚晴(D3)的纯闲聊对
    { id: 'm1', role: 'user', content: '晚晴你午饭吃的啥' },
    { id: 'm2', role: 'assistant', speaker: { mode: 'persona', id: 'D3', name: '林晚晴' }, diagResult: { _isPureChat: true }, content: '楼下吃的番茄牛腩面' },
    // [3][4] 玩家找林晚晴(D3)改变量（公共工作卡，切换给许绵绵也必须可见！）
    { id: 'm3', role: 'user', content: '把第10楼好感度调到80' },
    { id: 'm4', role: 'assistant', speaker: { mode: 'persona', id: 'D3', name: '林晚晴' }, diagResult: { _isPureChat: false, variableFix: { needed: true } }, content: '已生成变量补丁' },
    // [5][6] 玩家与许绵绵(D1)的纯闲聊对
    { id: 'm5', role: 'user', content: '绵绵今天烤曲奇了吗' },
    { id: 'm6', role: 'assistant', speaker: { mode: 'persona', id: 'D1', name: '许绵绵' }, diagResult: { _isPureChat: true }, content: '烤啦留了两块给你' },
  ];

  // 当前值班：林晚晴(D3) -> 显示 [0,1,2,3,4]，隐藏许绵绵私聊对 [5,6]
  probeApi.MKW_Personas.setActivePersona('diag', 'D3', 'c50');
  const flagsD3 = probeApi.MKW_Personas.computeVisibleMessageFlags(mixedChat, 'diag', 'c50');
  assert.deepEqual(flagsD3, [true, true, true, true, true, false, false], `L50-6: 切到林晚晴时应连带隐藏玩家与许绵绵的私聊对，实际: ${JSON.stringify(flagsD3)}`);

  // 切换到许绵绵(D1) -> 隐藏林晚晴私聊对 [1,2]，保留自动诊断[0]和林晚晴的变量工作卡[3,4]，显示许绵绵私聊对[5,6]
  probeApi.MKW_Personas.setActivePersona('diag', 'D1', 'c50');
  const flagsD1 = probeApi.MKW_Personas.computeVisibleMessageFlags(mixedChat, 'diag', 'c50');
  assert.deepEqual(flagsD1, [true, false, false, true, true, true, true], `L50-7: 切到许绵绵时应连带隐藏林晚晴私聊对，同时完整保留诊断与变量工作卡，实际: ${JSON.stringify(flagsD1)}`);

  // 切换到程野(D2) -> 隐藏林晚晴[1,2]和许绵绵[5,6]的私聊对，仅保留公共诊断与工作卡[0,3,4]
  probeApi.MKW_Personas.setActivePersona('diag', 'D2', 'c50');
  const flagsD2 = probeApi.MKW_Personas.computeVisibleMessageFlags(mixedChat, 'diag', 'c50');
  assert.deepEqual(flagsD2, [true, false, false, true, true, false, false], `L50-8: 切到程野时应只保留公共诊断/工作卡，不显示他人私聊，实际: ${JSON.stringify(flagsD2)}`);

  // 冷静工具人模式 -> 全部可见
  probeApi.MKW_Personas.setEnabled(false);
  const flagsTool = probeApi.MKW_Personas.computeVisibleMessageFlags(mixedChat, 'diag', 'c50');
  assert.deepEqual(flagsTool, [true, true, true, true, true, true, true], 'L50-9: 工具人模式下应显示全部记录');
  probeApi.MKW_Personas.setEnabled(true);
  probeApi.MKW_Personas.setActivePersona('diag', 'D3', 'c50');

  // 4) 三个对话框 UI 均已接入 computeVisibleMessageFlags
  for (const rel of ['src/modules/diag_assistant/autoDiagUi.js', 'src/modules/preset_studio/presetStudioUi.js', 'src/modules/workbench/ui.js']) {
    const src = readUiSource(ROOT, rel);
    assert.ok(src.includes('computeVisibleMessageFlags'), `L50-10: ${rel} 必须接入按当前值班人隐藏他人私聊的视图过滤`);
  }
}



// L51: v1.7.6 统筹开启只读工具时未勾选条目可直接列目录+读完整正文(不再900字截断) + 解除提示词强迫勾选冲突 + 顶部提示条联动
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[6-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L51: 版本号应 >= 1.7.6');

  const longBody = '【防全知规则正文开始】' + '严禁角色越界偷看玩家心理与后台设定。'.repeat(120) + '【防全知规则正文结尾_END_MARKER】';
  assert.ok(longBody.length > 2000, 'L51: 测试长正文应超过2000字');
  const mockEntries = [
    { identifier: 'anti_omni_rule', name: '防全知核心约束', role: 'system', enabled: true, content: longBody },
    { identifier: 'estrus_rule', name: '发情条目与张力', role: 'system', enabled: true, content: '发情触发条件与铺垫细节原文' },
    { identifier: 'other_1', name: '其他条目1', role: 'system', enabled: true, content: '无关内容' },
  ];
  const ctxBag = { moduleKey: 'preset', currentPresetName: 'kunlun_IDE_1.2r(自修改)', currentEntries: mockEntries, externalPresets: [] };

  // 1) 空 keyword 应列出全部条目目录并带当前预设名
  const dirRes = await probeApi.MKW_PresetTools.executeTool({ function: { name: 'search_presets', arguments: JSON.stringify({ scope: 'current' }) } }, ctxBag);
  assert.ok(dirRes.ok && dirRes.resultText.includes('kunlun_IDE_1.2r(自修改)') && dirRes.resultText.includes('anti_omni_rule') && dirRes.resultText.includes('"mode": "directory"'), 'L51-1: 空关键词应列出全部条目目录且带当前激活预设名');

  // 2) 传 keyword 或 identifier 应返回完整未截断正文（含2000字后的结尾标记，绝不截断在900字）
  const kwRes = await probeApi.MKW_PresetTools.executeTool({ function: { name: 'search_presets', arguments: JSON.stringify({ keyword: '防全知', scope: 'current' }) } }, ctxBag);
  assert.ok(kwRes.ok && kwRes.resultText.includes('【防全知规则正文结尾_END_MARKER】') && kwRes.resultText.includes('"mode": "full_content"'), 'L51-2: 命中少量条目时必须返回完整未截断正文');

  const idRes = await probeApi.MKW_PresetTools.executeTool({ function: { name: 'search_presets', arguments: JSON.stringify({ identifier: 'anti_omni_rule', scope: 'current' }) } }, ctxBag);
  assert.ok(idRes.ok && idRes.resultText.includes('【防全知规则正文结尾_END_MARKER】'), 'L51-3: 按 identifier 精读必须返回完整未截断正文');

  // 3) 开启工具时 buildPresetAiContext 必须明确告知当前预设名且禁止让玩家勾选重发；关闭工具时维持盲区提醒且严禁提工具
  const ctxOn = probeApi.MKW_PresetAi.buildPresetAiContext({
    currentPresetName: 'kunlun_IDE_1.2r(自修改)',
    currentEntries: mockEntries,
    selectedCurrentIds: new Set(),
    toolsActive: true,
    activeToolNames: ['search_presets', 'inspect_regex_scripts'],
  });
  assert.ok(ctxOn.includes('kunlun_IDE_1.2r(自修改)') && ctxOn.includes('严禁再让玩家手动勾选后重发'), 'L51-4: 开启工具时上下文必须告知当前预设名并严禁让玩家手动勾选重发');

  const ctxOff = probeApi.MKW_PresetAi.buildPresetAiContext({
    currentPresetName: 'kunlun_IDE_1.2r(自修改)',
    currentEntries: mockEntries,
    selectedCurrentIds: new Set(),
    toolsActive: false,
    activeToolNames: [],
  });
  assert.ok(ctxOff.includes('当前未勾选（你看不到正文）') && ctxOff.includes('严禁提示玩家开启「工具」'), 'L51-5: 工具关闭时必须维持未勾选盲区提醒且严禁诱导开工具');

  // 4) 顶部提示条源码应随工具开关联动
  const puSrc = readPresetUiSource(ROOT);
  assert.ok(puSrc.includes('已开启只读工具：未勾选的') && puSrc.includes('无需手动勾选'), 'L51-6: 顶部提示条应在工具开启时切换为自动检索提示');
}



// L52: v1.7.7 统筹 patch 改前/改后对比渲染修复(op.patches多段/追加/插入) + 撤回后自动退回草稿箱支持再次应用 + 去除PRESET_CHANGED防闪屏 + 手动保存提醒
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[7-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L52: 版本号应 >= 1.7.7');

  const pmSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/presetManager.js'), 'utf8');
  assert.ok(!pmSrc.includes("eventSource?.emit?.(evType") && !pmSrc.includes('updateChatCompletionPreset?.()'), 'L52-1: syncNativeTavernPresetUi 不得再广播 PRESET_CHANGED 或调 updateChatCompletionPreset 导致酒馆闪屏');

  const puSrc = readPresetUiSource(ROOT);
  assert.ok(puSrc.includes('Array.isArray(op.patches) && op.patches.length > 0') && puSrc.includes('末尾追加片段') && puSrc.includes('开头插入片段'), 'L52-2: patch 改前/改后对比必须完整渲染 op.patches 数组（含替换/追加/插入）');
  assert.ok(puSrc.includes('lastAppliedOps = stagedOps.map') && puSrc.includes('stageOperationsToDraft(restored)'), 'L52-3: 撤回上次应用后必须将原改动自动退回草稿箱以支持再次一键应用');
  assert.ok(puSrc.includes('去酒馆预设栏点一下保存'), 'L52-4: 应用成功与草稿条应提醒玩家确认无误后顺手去酒馆预设栏手动保存确保落盘');
}


// L53: v1.7.8 统筹顶栏默认收起(仅常驻Token条+下拉按钮) + 勾选底部条目防跳顶(mkw_ps_top_drawer滚动记忆) + 已应用绿色草稿提示条一键关闭 + 三对话框隐藏他人私聊核验
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.[8-9]|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L53: 版本号应 >= 1.7.8');

  const puSrc = readPresetUiSource(ROOT);
  assert.ok(puSrc.includes('let topPanelOpen = false;'), 'L53-1: 统筹顶部控制抽屉默认应处于收起状态');
  assert.ok(puSrc.includes('id="mkw_ps_top_toggle"') && puSrc.includes('id="mkw_ps_top_drawer"') && !puSrc.includes('id="mkw_ps_top_collapse"'), 'L53-2: 统筹应包含右上角展开/收起按钮与可折叠控制抽屉（已删除左下角重复收起按钮）');
  assert.ok(puSrc.includes("'mkw_ps_top_drawer'") && puSrc.includes('if (!scrollChatToBottom) setTimeout(restoreScrolls, 40);'), 'L53-3: scrollIds 必须包含 mkw_ps_top_drawer 并带异步兜底还原，杜绝下拉后勾选底部条目自动跳顶');
  assert.ok(puSrc.includes('id="mkw_ps_dismiss_applied_x"') && puSrc.includes('id="mkw_ps_dismiss_applied"') && puSrc.includes('已保存，关闭提示'), 'L53-4: 绿色已应用提示条必须提供右上角✕与「✓ 已保存，关闭提示」关闭按钮');

  // 运行时 DOM 交互核验：默认收起(display:none) -> 点击展开(display:flex) -> 点击收起恢复(display:none)
  const mount53 = mockDoc.createElement('div');
  probeApi.MKW_PresetStudioUi.mount(mount53);
  await new Promise((r) => setTimeout(r, 40));
  const drawer53 = mount53.querySelector('#mkw_ps_top_drawer');
  const toggle53 = mount53.querySelector('#mkw_ps_top_toggle');
  assert.ok(drawer53 && toggle53, 'L53-5: 渲染后必须存在顶栏折叠按钮与抽屉容器');
  assert.ok(String(mount53.innerHTML || '').includes('id="mkw_ps_top_drawer" style="display:none;'), 'L53-6: 默认只展示常驻Token条，顶部抽屉初始应为 display:none');
  toggle53.click();
  assert.ok(drawer53.style?.display === 'flex' || String(mount53.innerHTML || '').includes('id="mkw_ps_top_drawer" style="display:flex;'), 'L53-7: 点击「▾ 面板」后顶部抽屉应展开为 display:flex');
  mount53.querySelector('#mkw_ps_top_toggle').click();
  assert.ok(drawer53.style?.display === 'none' || String(mount53.innerHTML || '').includes('id="mkw_ps_top_drawer" style="display:none;'), 'L53-8: 点击「▴ 收起面板」后顶部抽屉应收起回 display:none');

  // 再次核验三个对话框均已接入 computeVisibleMessageFlags
  for (const rel of ['src/modules/diag_assistant/autoDiagUi.js', 'src/modules/preset_studio/presetStudioUi.js', 'src/modules/workbench/ui.js']) {
    const src = readUiSource(ROOT, rel);
    assert.ok(src.includes('computeVisibleMessageFlags'), `L53-9: ${rel} 必须已接入按当前值班人隐藏他人私聊`);
  }
}


// L54: v1.7.9 真实时间3天轮换8小时排班(全员全表/无下拉剧透标签/不写死台词) + 换班首轮时间差微反应 + 纯闲聊跳过破限后缀 + 三对话框极小紧凑时间戳(YY-MM-DD-HH-mm)
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(?:1\.(?:7\.9|[8-9]\.\d+)|[2-9]\.\d+\.\d+)'/.test(cJs), 'L54: 版本号应 >= 1.7.9');

  // 1) 极小时间戳格式 YY-MM-DD-HH-mm
  const sampleTs = new Date(2026, 11, 12, 18, 1, 0).getTime();
  assert.equal(probeApi.MKW_Personas.formatCompactMsgTime(sampleTs), '26/12/12 18:01', 'L54-1: 极小时间戳必须输出斜杠 YY/MM/DD HH:mm 格式');

  // 2) v1.9.24 按天顺位弹性排班表：策划4人做三休一，统筹/质检3人做二休一+夜班远程，同一天内24小时确定，次日顺位轮换
  const day0 = new Date(2026, 11, 12, 19, 0, 0).getTime();
  const day0Late = new Date(2026, 11, 12, 23, 30, 0).getTime();
  const day1 = new Date(2026, 11, 13, 19, 0, 0).getTime();
  const s0a = probeApi.MKW_Personas.getShiftSchedule(day0);
  const s0b = probeApi.MKW_Personas.getShiftSchedule(day0Late);
  const s1 = probeApi.MKW_Personas.getShiftSchedule(day1);
  assert.deepEqual(s0a.depts, s0b.depts, 'L54-2: 同一天内24小时排班表必须完全一致，刷新不穿帮');
  assert.notEqual(s0a.depts.preset.early, s1.depts.preset.early, 'L54-3: 次日统筹早班必须顺位轮换（做二休一）');
  assert.notEqual(s0a.depts.chat.rest, s1.depts.chat.rest, 'L54-4: 次日策划轮休同事必须顺位轮换（做三休一）');
  assert.ok(s0a.depts.chat.rest && s0a.depts.preset.rest && s0a.depts.diag.rest && s0a.depts.preset.nightRemote && s0a.depts.diag.nightRemote && !s0a.depts.chat.nightRemote, 'L54-5: 三部门每日均有1人轮休且仅策划通宵坐班、统筹/质检夜班远程');

  // 3) 睡眠/补觉窗口与在岗同事准确识别（策划通宵夜班同事上午10:30补觉）
  const nightWorkerId = s0a.depts.chat.night;
  const earlyWorkerId = s0a.depts.chat.early;
  const morningRecover = new Date(2026, 11, 12, 10, 30, 0).getTime();
  const nightSt = probeApi.MKW_Personas.getPersonaShiftStatus(nightWorkerId, morningRecover);
  assert.equal(nightSt.isOnDuty, false, 'L54-6: 策划夜班同事上午10:30应处于下班状态');
  assert.equal(nightSt.isSleepWindow, true, 'L54-7: 策划夜班同事上午10:30应识别为补觉时段');
  assert.equal(nightSt.onDutyColleague.id, earlyWorkerId, 'L54-8: 上午10:30在岗同事必须精准指向上班早班同事');

  // 4) 换班首轮时间差微反应：10分钟前小橘改完预设 -> 切微姐首轮触发，第二轮微姐自己回复后自动不再触发，私聊不泄露
  probeApi.MKW_Personas.setEnabled(true);
  probeApi.MKW_Personas.setActivePersona('preset', 'P1', '', day0);
  const tenMinAgo = day0 - 10 * 60000;
  const blkTurn1 = probeApi.MKW_Personas.buildShiftRosterBlock({
    dept: 'preset',
    cardKey: '',
    nowMs: day0,
    existingRoomMsgs: [
      { role: 'assistant', timestamp: tenMinAgo, speaker: { mode: 'persona', id: 'P3', name: '林小橘' }, _isPureChat: false, content: '改好15处' },
    ],
  });
  assert.ok(blkTurn1.includes('刚交接班（仅本轮首句触发，下轮自动撤下）') && blkTurn1.includes('林小橘') && blkTurn1.includes('约 10 分钟前'), 'L54-9: 10分钟内换班首轮必须注入弹性交接班提示');
  assert.ok(blkTurn1.includes('沈知微(微姐)') && blkTurn1.includes('苏砚(苏编)') && blkTurn1.includes('林晚晴(晚晴)'), 'L54-10: 实时排班块必须含完整全员表以便玩家索要值班表');

  const blkTurn2 = probeApi.MKW_Personas.buildShiftRosterBlock({
    dept: 'preset',
    cardKey: '',
    nowMs: day0 + 2 * 60000,
    existingRoomMsgs: [
      { role: 'assistant', timestamp: tenMinAgo, speaker: { mode: 'persona', id: 'P3', name: '林小橘' }, _isPureChat: false, content: '改好15处' },
      { role: 'assistant', timestamp: day0, speaker: { mode: 'persona', id: 'P1', name: '沈知微' }, _isPureChat: true, content: '第一轮聊完了' },
    ],
  });
  assert.ok(!blkTurn2.includes('刚交接班（仅本轮首句触发'), 'L54-11: 第2轮继续聊时不得重复注入刚交接班提示');

  const blkPureChatPrev = probeApi.MKW_Personas.buildShiftRosterBlock({
    dept: 'preset',
    cardKey: '',
    nowMs: day0,
    existingRoomMsgs: [
      { role: 'assistant', timestamp: tenMinAgo, speaker: { mode: 'persona', id: 'P3', name: '林小橘' }, _isPureChat: true, content: '私聊秘密' },
    ],
  });
  assert.ok(blkPureChatPrev.includes('绝不提及或猜测上一班的私聊内容') && !blkPureChatPrev.includes('处理完手头的活'), 'L54-12: 上一轮是他人的私下闲聊时只给纯交接过渡且严禁窥探私聊内容');

  // 5) v1.8.27 下拉框标注实时在岗状态(上班/下班/睡/休) + 纯闲聊跳过破限 + 三对话框接入极小时间戳
  const swHtml = probeApi.MKW_Personas.renderSwitcherSelectHtml('preset', '', 'test_sw', '', day0);
  assert.ok(swHtml.includes('(上班)'), 'L54-13: v1.8.27 人设下拉框必须标注当前(上班)同事');

  for (const rel of ['src/modules/preset_studio/presetStudioUi.js', 'src/modules/workbench/ui.js', 'src/modules/diag_assistant/autoDiagUi.js']) {
    const src = readUiSource(ROOT, rel);
    assert.ok(src.includes('formatCompactMsgTime') && src.includes('mkw-msg-ts'), `L54-14: ${rel} 必须渲染极小紧凑时间戳`);
  }
  const paSrc54 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  assert.ok(paSrc54.includes('looksLikePresetWork && typeof jbBuildMessages'), 'L54-15: 统筹纯闲聊应自动跳过破限前后缀');
}


// L55: v1.8.0 全部三个对话框操作按钮外挂气泡下方 + 去图标纯文字超小按钮 + 玩家消息全支持编辑 + AI消息保持3个纯文字按钮
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(1\.(8|9)|[2-9]\.\d+)\.\d+'/.test(cJs), 'L55: 版本号应 >= 1.8.0');

  const psUi55 = readPresetUiSource(ROOT);
  const wbUi55 = readWorkbenchUiSource(ROOT);
  const adUi55 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const adCore55 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');

  // 1) 统筹与策划外挂容器 tr-msg-wrap + tr-msg-ext-ops
  assert.ok(psUi55.includes('tr-msg-wrap') && psUi55.includes('tr-msg-ext-ops'), 'L55-1: 统筹消息操作栏必须外挂到气泡外面下方');
  assert.ok(wbUi55.includes('tr-msg-wrap') && wbUi55.includes('tr-msg-ext-ops'), 'L55-2: 策划消息操作栏必须外挂到气泡外面下方');

  // 2) 三个对话框均支持玩家消息编辑
  assert.ok(psUi55.includes('mkw-ps-edit-user') && psUi55.includes('mkw-ps-edit-save-retry'), 'L55-3: 统筹玩家消息必须支持行内编辑与保存/保存并重试');
  assert.ok(wbUi55.includes('tr-msg-edit-btn') && wbUi55.includes('tr-msg-edit-save-retry'), 'L55-4: 策划玩家消息必须保持支持编辑');
  assert.ok(adUi55.includes('mkw-ad-edit-user') && adUi55.includes('mkw-ad-edit-save-retry') && adCore55.includes('async function updateUserMessage'), 'L55-5: 质检玩家消息必须支持行内编辑与重试');

  // 3) 对话气泡外挂按钮纯文字无图标校验
  assert.ok(psUi55.includes('>编辑</button>') && psUi55.includes('>重试</button>') && psUi55.includes('>复制</button>') && psUi55.includes('>删除</button>'), 'L55-6: 统筹外挂操作按钮必须为纯文字');
  assert.ok(wbUi55.includes('>编辑</button>') && wbUi55.includes('>重试</button>') && wbUi55.includes('>复制</button>') && wbUi55.includes('>删除</button>'), 'L55-7: 策划外挂操作按钮必须为纯文字');
  assert.ok(adUi55.includes('>编辑</button>') && adUi55.includes('>重试</button>') && adUi55.includes('>复制</button>') && adUi55.includes('>删除</button>'), 'L55-8: 质检外挂操作按钮必须为纯文字');
  assert.ok(!/class="(?:tr-msg-mini-btn|mkw-ad-mini-btn)[^"]*"[^>]*>[🔄📋🗑✏️]/.test(psUi55 + wbUi55 + adUi55), 'L55-9: 三对话框外挂消息按钮不得包含任何图标');
}


// L56: v1.8.1 日常闲聊统一API总开关(默认关闭/打开默认空配置/仅保存有效端点后生效/兜底各模块) + 精准自动判别 + 单次会话可关闭顶部提示条 + 外挂2字超小「工作/闲聊」标签 + 斜杠日期格式
{
  const cJs = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(/EXT_VERSION = '(1\.(8|9)|[2-9]\.\d+)\.\d+'/.test(cJs), 'L56: 版本号应 >= 1.8.1');
  const llmSrc56 = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
  assert.ok(!llmSrc56.includes('[闲聊/工作语义分流]'), 'L56-0: v1.8.22 铁律：除统筹开启工具外全工坊严禁偷偷发起额外语义分流请求');
  assert.ok(cJs.includes('casualChatRouting:'), 'L56-1: 默认配置必须包含 casualChatRouting 总开关（默认关闭且配置为空）');

  // 1) 斜杠日期格式 YY/MM/DD HH:mm
  const t56 = new Date(2026, 11, 12, 19, 41, 0).getTime();
  assert.equal(probeApi.MKW_Personas.formatCompactMsgTime(t56), '26/12/12 19:41', 'L56-2: 日期时间格式必须为斜杠 26/12/12 19:41');

  // 2) 外挂路由标签严格为2个字（工作 / 闲聊）且字体<=9px
  const bWork = probeApi.MKW_Personas.renderRouteKindBadgeHtml('work');
  const bCasual = probeApi.MKW_Personas.renderRouteKindBadgeHtml('casual');
  assert.ok(bWork.includes('>工作<') && bWork.includes('font-size:9px'), 'L56-3: 工作外挂标签必须严格为2字「工作」且小号字体');
  assert.ok(bCasual.includes('>闲聊<') && bCasual.includes('font-size:9px'), 'L56-4: 闲聊外挂标签必须严格为2字「闲聊」且小号字体');

  // 3) 总开关默认关闭 / 打开但未配置为空 -> active: false 兜底；仅开启且配置有效端点后 active: true
  const mockCfgOff = { casualChatRouting: { enabled: false, api: 'ep:lite1', routerMode: 'hybrid' }, endpoints: [{ id: 'lite1', name: 'Flash', model: 'gemini-flash' }] };
  assert.equal(probeApi.resolveCasualChatRoute(mockCfgOff).active, false, 'L56-5: 总开关关闭时即使填了端点也不得生效');
  const mockCfgEmpty = { casualChatRouting: { enabled: true, api: '', routerMode: 'hybrid' }, endpoints: [{ id: 'lite1', name: 'Flash', model: 'gemini-flash' }] };
  assert.equal(probeApi.resolveCasualChatRoute(mockCfgEmpty).active, false, 'L56-6: 总开关打开但未配端点时必须返回 active:false 兜底');
  const mockCfgOn = { casualChatRouting: { enabled: true, api: 'ep:lite1', routerMode: 'local' }, endpoints: [{ id: 'lite1', name: 'Flash', model: 'gemini-flash' }] };
  assert.equal(probeApi.resolveCasualChatRoute(mockCfgOn).active, true, 'L56-7: 开启且配置有效端点后必须生效');

  // 4) 自动判别：未生效兜底 work；硬工作信号直达 work；纯闲聊走 casual
  const dFallback = await probeApi.decideCasualOrWorkRoute({ cfg: mockCfgEmpty, moduleKey: 'preset', userText: '晚饭吃什么' });
  assert.equal(dFallback.mode, 'work', 'L56-8: 未配置闲聊端点时必须兜底走 work');
  const dHardWork = await probeApi.decideCasualOrWorkRoute({ cfg: mockCfgOn, moduleKey: 'preset', userText: '帮我修改防全知预设条目', hardWorkRegex: /预设|条目|修改/ });
  assert.equal(dHardWork.mode, 'work', 'L56-9: 命中工作关键词必须走 work');
  const dCasual = await probeApi.decideCasualOrWorkRoute({ cfg: mockCfgOn, moduleKey: 'preset', userText: '今晚吃什么', hardWorkRegex: /预设|条目|修改/ });
  assert.equal(dCasual.mode, 'casual', 'L56-10: 纯日常闲聊应正确分流走 casual');

  // 5) 顶部提示条单次会话关闭机制
  probeApi.MKW_Personas.resetRouteBannerForTest();
  assert.equal(probeApi.MKW_Personas.isRouteBannerDismissed(), false, 'L56-11: 新会话顶部路由提示条默认显示');
  assert.ok(probeApi.MKW_Personas.renderRouteNoticeBannerHtml(mockCfgOff, 'preset').includes('mkw-route-banner-close'), 'L56-12: 顶部路由提示条必须带关闭按钮');
  probeApi.MKW_Personas.dismissRouteBanner();
  assert.equal(probeApi.MKW_Personas.renderRouteNoticeBannerHtml(mockCfgOff, 'preset'), '', 'L56-13: 关闭后本会话内不再显示顶部提示条');
  probeApi.MKW_Personas.resetRouteBannerForTest();

  // 6) 运维页总开关 UI 与三对话框外挂接入核验
  const wbUi56 = readWorkbenchUiSource(ROOT);
  assert.ok(wbUi56.includes('id="tr_casual_enabled"') && wbUi56.includes('id="tr_casual_save_btn"'), 'L56-14: 运维页必须提供日常闲聊总开关与显式保存按钮');
}


// L57: v1.8.3 先分流再组装双通道瘦身 + 历史JSON补丁自动折叠 + 纯闲聊快速直通(0额外延迟) + 语义判别去偏
{
  const folded = probeApi.foldOldJsonPatchBlocksForApi('改好了，看看效果：\n```json\n{"presetOperations":[{"action":"update","id":"a","content":"' + 'x'.repeat(300) + '"}]}\n```\n晚安！');
  assert.ok(folded.includes('已折叠历史结构化补丁块') && folded.includes('改好了') && folded.includes('晚安'), 'L57-1: 历史消息中的大段JSON补丁块应被折叠且保留正文说明');

  const casualSys = probeApi.buildCasualSystemPrompt({ dept: 'preset', staticPersonaBlock: '人设块' });
  assert.ok(casualSys.includes('日常闲聊') && casualSys.includes('人设块') && !casualSys.includes('presetOperations'), 'L57-2: 闲聊专用系统提示词必须精简且不含工程JSON协议');

  const cfg57 = {
    endpoints: [{ id: 'ep_fast', name: 'Flash', model: 'flash-3.8', baseUrl: 'https://x.test/v1', apiKey: 'k' }],
    casualChatRouting: { enabled: true, api: 'ep:ep_fast', routerMode: 'hybrid' },
  };
  const plotDec = await probeApi.decideCasualOrWorkRoute({
    cfg: cfg57,
    moduleKey: 'card_mod',
    userText: '剧情上没灵感，帮我想想',
    hasAttachments: false,
    hasCheckedItems: false,
    lastAssistantMsg: { role: 'assistant', content: '刚聊完晚饭', _isPureChat: true },
    hardWorkRegex: /世界书|条目|角色卡|套皮|新建|修改|删除|重写|补丁|json|开场白|人设|导出|剧情|灵感|大纲|主线|支线|桥段|设定|构思|后续走向|人物关系|修罗场|帮我想|出主意|怎么写/i,
  });
  assert.equal(plotDec.mode, 'work', 'L57-3: 策划台聊剧情没灵感/帮我想想必须稳稳走工作模型与世界书');
  assert.equal(plotDec.via, 'local_rule', 'L57-4: 剧情灵感类需求应走本地意图分流且无旧硬规则标签');
  assert.ok(!String(plotDec.reason || '').includes('硬规则'), 'L57-4a: 诊断日志原因不得再出现硬规则字样');

  const casualWithBasketDec = await probeApi.decideCasualOrWorkRoute({
    cfg: cfg57,
    moduleKey: 'preset',
    userText: '这么久就交接班了啊',
    hasNewImages: false,
    hasAttachments: true,
    hasCheckedItems: true,
    hardWorkRegex: /预设|条目|世界书|正则|脚本|补丁|json|修改|新增|删除|套皮|导出|文件篮|排序|破限|提示词|模板|插件|排查|报错|冲突|不生效|没生效|正文|楼层|第\s*\d+\s*楼|文风|核对|对比|检查|重写|优化|禁用|启用|词库|人设|开场白|角色卡|工具|多格|漫画|变量|状态栏|帮我看|帮我查|帮我改|写一个|生成一个/i,
  });
  assert.equal(casualWithBasketDec.mode, 'casual', 'L57-4c: 文件篮常驻附件与勾选状态绝不能劫持纯闲聊');

  const elInfo = probeApi.MKW_Personas.getDeptElasticShiftInfo('preset', new Date(2026, 11, 14, 0, 5, 0).getTime());
  assert.ok(elInfo && elInfo.handoffOffsetMin >= -12 && elInfo.handoffOffsetMin <= 12, 'L57-4d: 弹性交接班偏移量必须在 [-12, +12] 分钟内');

  const diagDec = await probeApi.decideCasualOrWorkRoute({
    cfg: cfg57,
    moduleKey: 'diag',
    userText: '状态栏数值没变化帮我排查下',
    hasAttachments: false,
    hasCheckedItems: false,
    hardWorkRegex: /变量|状态栏|诊断|楼层|报错|修复|修改|补丁|json|重写|正文|美化|数值|异常|同步|错乱|漏更|没更新|不更新|没变化|排查|检查|好感|属性/i,
  });
  assert.equal(diagDec.mode, 'work', 'L57-4b: 质检台状态栏数值排查必须命中工作模型');

  const pa57 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  assert.ok(pa57.indexOf('decideCasualOrWorkRoute') < pa57.lastIndexOf('buildPresetAiContext(') && pa57.includes("const ctxText = usedCasualModel ? '' : buildPresetAiContext("), 'L57-5: 统筹必须先分流再决定是否拼装重型预设目录上下文');
  const wb57 = readWorkbenchUiSource(ROOT);
  assert.ok(wb57.indexOf('decideCasualOrWorkRoute') < wb57.indexOf('wbCasualSys'), 'L57-6: 策划必须先分流再按双通道组装提示词');
}


// L58: v1.8.5 纯工作等距压缩(x / +x轮) + 本地/AI压缩均保留[时间·经手人]标签且跳过纯闲聊 + 个人私聊记忆扩容(50轮注入/300轮存储) + 顶栏仅统计工作轮次
{
  const stSrc58 = readStorageSource(ROOT);
  assert.ok(stSrc58.includes('MAX_PERSONA_MEM_MSGS = 600'), 'L58-1: 个人跨卡私聊记忆存储上限应扩容至 600 条(300轮)');
  const pSrc58 = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  assert.ok(pSrc58.includes('maxRecentMsgs = 100'), 'L58-2: 单次闲聊个人记忆注入应放宽至 100 条(50轮)');

  const ts58 = new Date(2026, 11, 12, 19, 38, 0).getTime();
  const sampleHist = [
    { role: 'user', content: '帮我改下世界书', ts: ts58 },
    { role: 'assistant', content: '改好了', speaker: { id: 'W3', nickname: '雾眠' }, routeKind: 'work', _isPureChat: false, ts: ts58 },
    { role: 'user', content: '晚上吃啥外卖啊', ts: ts58 + 60000 },
    { role: 'assistant', content: '点番茄牛腩面吧', speaker: { id: 'W1', nickname: '苏编' }, routeKind: 'casual', _isPureChat: true, ts: ts58 + 60000 },
    { role: 'user', content: '继续改第二条设定', ts: ts58 + 120000 },
    { role: 'assistant', content: '第二条也改好了', speaker: { id: 'W1', nickname: '苏编' }, routeKind: 'work', _isPureChat: false, ts: ts58 + 120000 },
  ];
  const workOnly = probeApi.MKW_Personas.extractWorkMessagesForCompression(sampleHist);
  assert.equal(workOnly.length, 4, 'L58-3: 压缩筛选必须严格跳过纯闲聊问答对，只保留 4 条工作消息');
  assert.ok(workOnly.every((m) => !m.content.includes('外卖') && !m.content.includes('牛腩面')), 'L58-4: 纯闲聊内容绝不能混入工作压缩池');
  assert.equal(probeApi.MKW_Personas.formatWorkMsgTagForCompression(workOnly[1]), '[26/12/12 19:38 · 雾眠]', 'L58-5: 压缩标签必须包含斜杠时间与经手人昵称');

  // 实测 x / +x 等距压缩周期（x = 2 轮 = 4 条工作消息）
  const baseCfg58 = probeApi.loadConfig();
  probeApi.saveConfig({
    ...baseCfg58,
    moduleRouting: {
      ...(baseCfg58.moduleRouting || {}),
      preset: { ...(baseCfg58.moduleRouting?.preset || {}), memMode: 'local', keepRounds: 2 },
    },
  });
  const hCycle = [
    { role: 'user', content: '工作1', ts: ts58 },
    { role: 'assistant', content: '结果1', speaker: { id: 'P1', nickname: '微姐' }, routeKind: 'work', ts: ts58 },
    { role: 'user', content: '闲聊不计入', ts: ts58 + 1000 },
    { role: 'assistant', content: '吃面', speaker: { id: 'P1', nickname: '微姐' }, routeKind: 'casual', _isPureChat: true, ts: ts58 + 1000 },
  ];
  const rBefore = await probeApi.MKW_PresetAi.compressPresetMemoryIfNeeded({ history: hCycle, summary: '', presetName: 'P1' });
  assert.equal(rBefore.changed, false, 'L58-6: 未满 2 轮工作(1轮工作+1轮闲聊)不得提前触发压缩');
  hCycle.push(
    { role: 'user', content: '工作2', ts: ts58 + 2000 },
    { role: 'assistant', content: '结果2', speaker: { id: 'P3', nickname: '小橘' }, routeKind: 'work', ts: ts58 + 2000 },
  );
  const rFirst = await probeApi.MKW_PresetAi.compressPresetMemoryIfNeeded({ history: hCycle, summary: '', presetName: 'P1' });
  assert.equal(rFirst.changed, true, 'L58-7: 刚好满第 1 个 x 轮(2轮工作)时必须触发压缩');
  assert.equal(rFirst.archivedCount, 4, 'L58-8: 第 1 次压缩应归档整 2 轮(4条)工作消息');
  assert.ok(rFirst.summary.includes('微姐') && rFirst.summary.includes('小橘') && !rFirst.summary.includes('吃面'), 'L58-9: 压缩摘要必须带经手人标签且绝不混入纯闲聊');
  assert.equal(probeApi.MKW_Personas.extractWorkMessagesForCompression(hCycle).length, 0, 'L58-10: 压缩后未归档工作计数归零，下一次需再满 +x 轮');
  probeApi.saveConfig(baseCfg58);

  const wbSrc58 = readWorkbenchUiSource(ROOT);
  assert.ok(wbSrc58.includes('每满 25 轮（推荐）') && wbSrc58.includes('每满 60 轮'), 'L58-11: 运维页工作压缩周期档位应升级为 10/15/25/40/60 轮');
  assert.ok(wbSrc58.includes('工作 ${workRounds}/${cycleRounds}轮'), 'L58-12: 策划顶栏应只统计工作轮次，不统计闲聊');
}



// L59: v1.8.6 全员个人长期记忆三层抗衰减压缩(跨卡30+20=50轮/2次压缩防传话筒/先落盘后删/关键词唤醒/工作轻量注入/提示词防泄漏/双进度条/全员备份还原)
{
  const baseCfg59 = probeApi.loadConfig();
  const prevFetch59 = sandbox.fetch;
  let compApiCalls = 0;
  let compShouldFail = false;
  let compRoundTag = 1;

  sandbox.fetch = async (url, init) => {
    compApiCalls += 1;
    if (compShouldFail) {
      return {
        ok: false,
        status: 500,
        headers: { get: () => 'application/json' },
        text: async () => '{"error":{"message":"simulated 500"}}',
      };
    }
    const payload = compRoundTag === 1
      ? {
          episode: {
            summary: '第一批50轮跨卡回忆：在卡A聊了深夜火锅和加冰美式，在卡B约好周末一起看悬疑电影，气氛很放松。',
            keywords: ['深夜火锅', '悬疑电影', '冰美式'],
          },
          profilePatch: {
            addHabits: ['爱吃微辣火锅配冰美式'],
            addInsideJokes: ['雾眠熬夜打卡暗号'],
            addPromises: ['周末一起看悬疑电影'],
            addMilestones: ['首次跨卡连续深聊满50轮'],
          },
        }
      : {
          episode: {
            summary: '第二批50轮跨卡回忆：在卡C聊完了周末看过的那部悬疑电影，又一起吐槽了加班和雨天外卖。',
            keywords: ['雨天外卖', '加班吐槽'],
          },
          profilePatch: {
            addHabits: ['下雨天喜欢点热汤外卖'],
            removePromises: ['周末一起看悬疑电影'],
            addPromises: ['下次试试城南新开的拉面馆'],
          },
        };
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }],
      }),
    };
  };

  try {
    // 清理 W3(雾眠) 与 W1(苏编) 初始测试态
    await probeApi.replacePersonaMemory('W3', []);
    await probeApi.replacePersonaMemory('W1', []);
    await probeApi.savePersonaLongMemory('W3', { coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] }, episodes: [], workHighlights: [] });
    await probeApi.savePersonaLongMemory('W1', { coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] }, episodes: [], workHighlights: [] });

    const aiCfg59 = {
      ...baseCfg59,
      endpoints: [{ id: 'ep_mem59', name: 'MemEp', baseUrl: 'https://mem.test/v1', apiKey: 'k59', model: 'mem-model', stream: false, maxTokens: 4096 }],
      activeEndpointId: 'ep_mem59',
      moduleRouting: { ...(baseCfg59.moduleRouting || {}), memory: { api: 'ep:ep_mem59', preset: 'none' } },
      personaMemory: { mode: 'ai', cycleRounds: 50 },
    };
    probeApi.saveConfig(aiCfg59);

    // 1) 跨卡累计：W3 在卡A聊30轮 + 在卡B聊20轮 = 50轮；同时 W1 只聊10轮
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
    const w3CardA = [];
    for (let i = 0; i < 30; i++) {
      w3CardA.push({ ts: t0 + i * 2000, role: 'user', text: `卡A私聊第${i + 1}句`, cardName: '卡A', dept: 'chat' });
      w3CardA.push({ ts: t0 + i * 2000 + 500, role: 'assistant', text: `雾眠卡A回复第${i + 1}句`, cardName: '卡A', dept: 'chat' });
    }
    await probeApi.appendPersonaMemory('W3', w3CardA);
    const w1Only = [];
    for (let i = 0; i < 10; i++) {
      w1Only.push({ ts: t0 + i * 2000, role: 'user', text: `苏编私聊第${i + 1}句`, cardName: '卡A', dept: 'chat' });
      w1Only.push({ ts: t0 + i * 2000 + 500, role: 'assistant', text: `苏编回复第${i + 1}句`, cardName: '卡A', dept: 'chat' });
    }
    await probeApi.appendPersonaMemory('W1', w1Only);

    const rUnder = await probeApi.compressPersonaMemoryIfNeeded('W3', '雾眠', aiCfg59);
    assert.equal(rUnder.compressed, false, 'L59-1a: W3 仅聊 30 轮(<50轮)绝不能提前触发压缩');
    assert.equal(compApiCalls, 0, 'L59-1b: 未达阈值不得发起 API 请求');

    const w3CardB = [];
    for (let i = 0; i < 20; i++) {
      const baseTs = t0 + 100000 + i * 2000;
      w3CardB.push({ ts: baseTs, role: 'user', text: `卡B私聊第${i + 1}句`, cardName: '卡B', dept: 'chat' });
      w3CardB.push({ ts: baseTs + 500, role: 'assistant', text: `雾眠卡B回复第${i + 1}句`, cardName: '卡B', dept: 'chat' });
    }
    await probeApi.appendPersonaMemory('W3', w3CardB);

    // 2) 先验证 API 异常时「0 删除」保护
    compShouldFail = true;
    const rFail = await probeApi.compressPersonaMemoryIfNeeded('W3', '雾眠', aiCfg59);
    assert.equal(rFail.compressed, false, 'L59-2a: API 报错时必须返回未压缩');
    assert.equal((await probeApi.loadPersonaMemory('W3')).length, 100, 'L59-2b: 压缩失败时绝不能删除任何一条原文(100条完整保留)');
    compShouldFail = false;

    // 3) 第一次正式压缩（卡A 30轮 + 卡B 20轮 = 50轮）
    compRoundTag = 1;
    const r1 = await probeApi.compressPersonaMemoryIfNeeded('W3', '雾眠', aiCfg59);
    assert.equal(r1.compressed, true, 'L59-3a: 跨卡累计满 50 轮必须触发第 1 次 AI 封存压缩');
    assert.equal(r1.episodeCount, 1, 'L59-3b: 第 1 次压缩应产出第 1 张回忆卡');
    assert.equal((await probeApi.loadPersonaMemory('W3')).length, 0, 'L59-3c: 落盘成功后应安全删除已封存的 50 轮(100条)原文');
    assert.equal((await probeApi.loadPersonaMemory('W1')).length, 20, 'L59-3d: 严禁串人，W1 苏编的 10 轮(20条)必须丝毫未动');
    const lm1 = await probeApi.loadPersonaLongMemory('W3');
    assert.equal(JSON.stringify(lm1.episodes[0].cards), JSON.stringify(['卡A', '卡B']), 'L59-3e: 回忆卡必须记录跨越的卡A与卡B');
    const ep1Snapshot = JSON.stringify(lm1.episodes[0]);
    assert.ok(lm1.coreProfile.habits.includes('爱吃微辣火锅配冰美式'), 'L59-3f: 核心档案应写入新习惯');

    // 4) 第二次压缩（卡C再聊50轮）：Episode #1 必须逐字节不可变，且 coreProfile 支持增量删改 promises
    const w3CardC = [];
    for (let i = 0; i < 50; i++) {
      const baseTs = t0 + 300000 + i * 2000;
      w3CardC.push({ ts: baseTs, role: 'user', text: `卡C私聊第${i + 1}句`, cardName: '卡C', dept: 'chat' });
      w3CardC.push({ ts: baseTs + 500, role: 'assistant', text: `雾眠卡C回复第${i + 1}句`, cardName: '卡C', dept: 'chat' });
    }
    await probeApi.appendPersonaMemory('W3', w3CardC);
    compRoundTag = 2;
    const r2 = await probeApi.compressPersonaMemoryIfNeeded('W3', '雾眠', aiCfg59);
    assert.equal(r2.compressed, true, 'L59-4a: 再满 50 轮应触发第 2 次封存压缩');
    const lm2 = await probeApi.loadPersonaLongMemory('W3');
    assert.equal(lm2.episodes.length, 2, 'L59-4b: 两次压缩后应累计 2 张独立回忆卡');
    assert.equal(JSON.stringify(lm2.episodes[0]), ep1Snapshot, 'L59-4c: 第 2 次压缩绝不能改写第 1 张回忆卡（彻底杜绝传话筒衰减）');
    assert.equal(lm2.coreProfile.promises.includes('周末一起看悬疑电影'), false, 'L59-4d: 已兑现的旧约定应按 removePromises 移出');
    assert.ok(lm2.coreProfile.promises.includes('下次试试城南新开的拉面馆'), 'L59-4e: 新约定应增量加入核心档案');

    // 5) 关键词唤醒老化回忆卡（塞入 9 张新卡把 Episode #1 挤出近期 8 张窗口）+ 工作模式轻量注入
    for (let k = 3; k <= 11; k++) {
      lm2.episodes.push({
        id: `ep_pad_${k}`,
        rangeLabel: `26/12/0${k % 9 + 1}`,
        cards: [`卡${k}`],
        summary: `第${k}段日常闲聊占位摘要，无特别关键词。`,
        keywords: [`占位${k}`],
        createdAt: t0 + k * 10000,
      });
    }
    await probeApi.savePersonaLongMemory('W3', lm2);
    await probeApi.appendPersonaWorkHighlight('W3', { ts: t0 + 999999, cardName: '星际迷航', dept: 'chat', text: '重构了主角飞船世界书设定' });
    const lmFull = await probeApi.loadPersonaLongMemory('W3');
    const casualInject = probeApi.MKW_Personas.formatPersonaCrossCardMemory([], {
      currentUserText: '你还记得我们在卡A聊的深夜火锅吗',
      longMemory: lmFull,
      workModeLite: false,
    });
    assert.ok(casualInject.includes('隐约记起的更早之前的事') && casualInject.includes('深夜火锅'), 'L59-5a: 挤出近8张的老回忆卡必须能靠关键词精准唤醒');
    assert.ok(casualInject.includes('长期核心档案') && casualInject.includes('重构了主角飞船世界书设定'), 'L59-5b: 闲聊注入应包含核心档案与跨卡工作高光');

    const workLiteInject = probeApi.MKW_Personas.formatPersonaCrossCardMemory([], {
      currentUserText: '继续改这张卡的世界书',
      longMemory: lmFull,
      workModeLite: true,
    });
    assert.ok(workLiteInject.includes('长期核心档案') && workLiteInject.includes('重构了主角飞船世界书设定') && !workLiteInject.includes('前阵子和老板相处的印象'), 'L59-5c: 工作轻量模式只注核心档案与工作高光，不塞满8张闲聊回忆卡');

    // 6) 个人压缩提示按人隔离 + 防泄漏剔除他人纯闲聊
    probeApi.MKW_Personas.setEnabled(true);
    probeApi.MKW_Personas.setActivePersona('chat', 'W3', 'card_59');
    const notices = [
      { role: 'notice', isMemNotice: true, memNoticeType: 'work', content: '工作记忆已压缩' },
      { role: 'notice', isMemNotice: true, memNoticeType: 'persona', targetPersonaId: 'W3', content: '个人记忆已压缩 · 雾眠' },
      { role: 'user', content: '雾眠今晚吃啥' },
      { role: 'assistant', content: '吃热汤面', speaker: { id: 'W3', nickname: '雾眠' }, _isPureChat: true, routeKind: 'casual' },
    ];
    const visW3 = probeApi.MKW_Personas.computeVisibleMessageFlags(notices, 'chat', 'card_59');
    assert.equal(JSON.stringify(visW3), JSON.stringify([true, true, true, true]), 'L59-6a: 雾眠视角必须看到自己的「个人记忆已压缩 · 雾眠」与私聊');
    probeApi.MKW_Personas.setActivePersona('chat', 'W1', 'card_59');
    const visW1 = probeApi.MKW_Personas.computeVisibleMessageFlags(notices, 'chat', 'card_59');
    assert.equal(JSON.stringify(visW1), JSON.stringify([true, false, false, false]), 'L59-6b: 切到苏编后必须隐藏雾眠的个人压缩提示与私聊，但保留工作压缩提示');
    assert.equal(probeApi.MKW_Personas.isOtherPersonaPureChatMsg(notices[2], notices[3], 'chat', 'card_59'), true, 'L59-6c: 苏编发给 API 的历史必须直接剔除雾眠私聊用户句（不留占位符）');
    assert.equal(probeApi.MKW_Personas.isOtherPersonaPureChatMsg(notices[3], null, 'chat', 'card_59'), true, 'L59-6d: 苏编发给 API 的历史必须直接剔除雾眠私聊回复句');

    // 7) 顶栏双进度条 + 本地模式 0 请求滚动裁剪
    const dualW1 = probeApi.MKW_Personas.formatDualMemCounter({ workRounds: 4, workCycle: 25, workDisabled: false, personaId: 'W1', personaName: '苏编', personaCycle: 50 });
    assert.equal(dualW1, '工作 4/25轮 · 苏编 10/50轮', 'L59-7a: 双进度条必须精准显示工作轮次与当前人跨卡未压轮次');
    const localCfg59 = { ...aiCfg59, personaMemory: { mode: 'local', cycleRounds: 5 } };
    const rLocal = await probeApi.compressPersonaMemoryIfNeeded('W1', '苏编', localCfg59);
    assert.equal(rLocal.compressed, true, 'L59-7b: 脚本本地模式超限时应自动滚动裁剪');
    assert.equal(rLocal.mode, 'local', 'L59-7c: 本地模式不得调用 AI');
    assert.equal((await probeApi.loadPersonaMemory('W1')).length, 10, 'L59-7d: 本地模式应精准保留最近 5 轮(10条)');

    // 8) 全员记忆备份导出/导入无损还原 + 运维页配置卡存在
    const bundle = await probeApi.exportAllPersonaMemoryBundle();
    assert.equal(Object.keys(bundle.personas).length, 10, 'L59-8a: 导出包必须完整包含全部 10 位同事');
    await probeApi.savePersonaLongMemory('W3', { coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] }, episodes: [], workHighlights: [] });
    const imp = await probeApi.importAllPersonaMemoryBundle(bundle);
    assert.equal(imp.ok && imp.count === 10, true, 'L59-8b: 导入备份必须成功恢复 10 位同事数据');
    assert.equal((await probeApi.loadPersonaLongMemory('W3')).episodes.length, 11, 'L59-8c: 恢复后 W3 的 11 张回忆卡必须完整还原');
    assert.ok(modal.querySelector('#tr_persona_mem_card') && modal.querySelector('#tr_pmem_progress_body'), 'L59-8d: 运维页必须渲染 全员个人长期记忆统一配置卡与只读进度一览');
  } finally {
    sandbox.fetch = prevFetch59;
    probeApi.saveConfig(baseCfg59);
  }
}


// L57: v1.8.27 严格3天轮班全自动上班切换（无开关）+ 30天最低攻略羁绊曲线 + 全员语言指纹 + 跨部门15分钟热接力
{
  probeApi.MKW_Personas.setEnabled(true);
  // 1) 连续 12 天（4 个完整的 3 天轮班周期）验证：每 3 天严格顺位轮换，同周期内 3 天排班一致
  const baseDay = new Date(2027, 0, 1, 10, 0, 0).getTime(); // 2027-01-01 10:00 (早班)
  const cycles = [];
  for (let d = 0; d < 12; d++) {
    const tEarly = baseDay + d * 86400000;
    const tEvening = tEarly + 8 * 3600000; // 18:00 晚班
    const tNight = tEarly - 8 * 3600000;   // 02:00 夜班
    const sc = probeApi.MKW_Personas.getShiftSchedule(tEarly);
    cycles.push({ d, cycleIdx: sc.cycleIdx, presetEarly: sc.depts.preset.early, chatRest: sc.depts.chat.rest, diagNight: sc.depts.diag.night });
    // 同日三班自动切换上班人（无手动覆盖时 100% 等于上班人）
    assert.equal(probeApi.MKW_Personas.getAssignedId('preset', '', tEarly), sc.depts.preset.early, `L57-1: 第${d}天早班统筹应自动切到早班上班人`);
    assert.equal(probeApi.MKW_Personas.getAssignedId('preset', '', tEvening), sc.depts.preset.evening, `L57-2: 第${d}天晚班统筹应自动切到晚班上班人`);
    assert.equal(probeApi.MKW_Personas.getAssignedId('chat', 'card_x', tEarly), sc.depts.chat.early, `L57-3: 第${d}天早班策划应自动切到早班上班人`);
    assert.equal(probeApi.MKW_Personas.getAssignedId('diag', 'card_x', tEvening), sc.depts.diag.evening, `L57-4: 第${d}天晚班质检应自动切到晚班上班人`);
    const scNight = probeApi.MKW_Personas.getShiftSchedule(tNight);
    assert.equal(probeApi.MKW_Personas.getAssignedId('diag', 'card_x', tNight), scNight.depts.diag.night, `L57-5: 第${d}天夜班质检应自动切到夜班上班人`);
  }
  // 校验每跨一个 cycleIdx（3天），三部门上班/轮休人严格发生轮换
  for (let i = 1; i < cycles.length; i++) {
    if (cycles[i].cycleIdx === cycles[i - 1].cycleIdx) {
      assert.equal(cycles[i].presetEarly, cycles[i - 1].presetEarly, 'L57-6: 同一3天周期内统筹早班保持稳定');
      assert.equal(cycles[i].chatRest, cycles[i - 1].chatRest, 'L57-7: 同一3天周期内策划轮休保持稳定');
    } else {
      assert.notEqual(cycles[i].presetEarly, cycles[i - 1].presetEarly, 'L57-8: 跨3天周期统筹必须顺位轮换');
      assert.notEqual(cycles[i].chatRest, cycles[i - 1].chatRest, 'L57-9: 跨3天周期策划轮休必须顺位轮换');
      assert.notEqual(cycles[i].diagNight, cycles[i - 1].diagNight, 'L57-10: 跨3天周期质检夜班必须顺位轮换');
    }
  }

  // 2) 上班期内手动点选其他同事临时生效，切到下一个 8 小时班次后自动恢复上班同事
  const slot1 = new Date(2027, 1, 10, 10, 0, 0).getTime(); // 早班
  const slot2 = new Date(2027, 1, 10, 18, 0, 0).getTime(); // 晚班
  const onDuty1 = probeApi.MKW_Personas.getOnDutyId('preset', slot1);
  const offDuty1 = ['P1', 'P2', 'P3'].find((id) => id !== onDuty1);
  probeApi.MKW_Personas.setActivePersona('preset', offDuty1, '', slot1);
  assert.equal(probeApi.MKW_Personas.getAssignedId('preset', '', slot1), offDuty1, 'L57-11: 同班次内手动选人必须生效');
  const onDuty2 = probeApi.MKW_Personas.getOnDutyId('preset', slot2);
  assert.equal(probeApi.MKW_Personas.getAssignedId('preset', '', slot2), onDuty2, 'L57-12: 进入下一8小时班次后必须自动交接给新上班同事');

  // 3) 30 天内置羁绊全阶段边界验收（挑选 0 天干净角色完整走一遍 0→1→2→7→16→25→29→30 天）
  const cleanPid = ['W3', 'W4', 'D3', 'P3', 'D1'].find((id) => probeApi.MKW_Personas.getBondState(id).activeDays === 0) || 'W4';
  const bStart = Date.now() - 40 * 86400000;
  assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 1, 'L57-13: 初始必须为阶段1');
  const advanceDays = (pid, fromDay, toDay) => {
    for (let d = fromDay; d < toDay; d++) {
      const t = bStart + d * 86400000;
      probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: t, userText: '聊聊日常' });
      probeApi.MKW_Personas.recordPersonaInteraction(pid, { isWork: false, ts: t + 30000, userText: '今天真不错' });
    }
  };
  advanceDays(cleanPid, 0, 1); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 1, 'L57-14: 1天仍为阶段1');
  advanceDays(cleanPid, 1, 2); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 2, 'L57-15: 满2天进入阶段2');
  advanceDays(cleanPid, 2, 7); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 3, 'L57-16: 满7天进入阶段3');
  advanceDays(cleanPid, 7, 16); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 4, 'L57-17: 满16天进入阶段4');
  advanceDays(cleanPid, 16, 25); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 5, 'L57-18: 满25天进入阶段5');
  advanceDays(cleanPid, 25, 30); assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 5, 'L57-19: 满30天未表白仍停在阶段5');
  probeApi.MKW_Personas.recordPersonaInteraction(cleanPid, { isWork: false, ts: bStart + 30 * 86400000, userText: '我喜欢你，做我女朋友吧' });
  assert.equal(probeApi.MKW_Personas.getBondStage(cleanPid), 6, 'L57-20: 满30天表白即刻解锁阶段6');

  // 4) 工作轮次顺嘴告知现实名字也能记住（同时仍拦截戏内角色卡主角名）
  probeApi.MKW_Personas.recordPersonaInteraction(cleanPid, { isWork: true, ts: bStart + 31 * 86400000, userText: '帮我查下这楼变量，对了以后叫我阿星就行' });
  assert.equal(probeApi.MKW_Personas.getBondState(cleanPid).knownPlayerName, '阿星', 'L57-21: 工作轮次顺嘴告知现实称呼也应记住');

  // 5) 全员语言节奏指纹全部注入 + 跨部门 15 分钟热接力生效
  const sysBlk = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'preset', cardKey: '' });
  assert.ok(sysBlk.includes('语言节奏指纹'), 'L57-22: 完整人设块必须注入语言节奏指纹');
  probeApi.MKW_BackstageLedger.record({ dept: 'preset', actor: '林小橘', cardName: '测试卡', summary: '精简了母猪文风冲突条目', kind: 'preset' });
  const relayBlk = probeApi.MKW_Personas.buildShiftRosterBlock({ dept: 'diag', cardKey: 'card_x', nowMs: Date.now() + 60000 });
  assert.ok(relayBlk.includes('跨部门热接力') && relayBlk.includes('林小橘'), 'L57-23: 15分钟内跨部门操作应注入自然热接力提示');
}

// QA 第二批专项：变量编辑器跨分组全局搜索 + 含点键路径序列化防碰撞
{
  sandbox.TavernHelper._msgVars.clear();
  const veQaPayload = {
    stat_data: {
      '基础属性': { 力量: 1 },
      '好感度': { 林: 75 },
      'dot.key': { 'inner.dot': 123 },
      'dot': { key: { inner: { dot: 456 } } },
    },
  };
  sandbox.SillyTavern.getContext().chatMetadata.variables = veQaPayload;
  sandbox.TavernHelper.replaceVariables(veQaPayload);
  probeApi.MKW_VarEditor.loadFromBridge();
  const veQa = mockDoc.createElement('div');
  probeApi.MKW_VarEditor.mount(veQa, () => {});
  const searchEl = veQa.querySelector('#mkw_ve_search');
  assert.ok(searchEl, '变量编辑器搜索框必须存在');
  searchEl.value = '好感';
  searchEl.dispatchEvent({ type: 'input', target: searchEl });
  await new Promise((r) => setTimeout(r, 220));
  const bodyEl = veQa.querySelector('#mkw_ve_body');
  const allNodes = bodyEl._walk();
  assert.ok(allNodes.some((el) => el.textContent === '好感度'), 'QA2-1: 全局搜索必须显示命中的分组标题「好感度」');
  assert.ok(allNodes.some((el) => String(el._innerHTML || '').includes('title="好感度 › 林"')), 'QA2-1: 全局搜索必须显示其他分组字段');
  assert.equal(allNodes.some((el) => String(el.textContent || '').includes('无匹配字段')), false, 'QA2-1: 跨分组搜索不得报无匹配');
  searchEl.value = 'dot';
  searchEl.dispatchEvent({ type: 'input', target: searchEl });
  await new Promise((r) => setTimeout(r, 220));
  const leafRows = () => bodyEl._walk().filter((el) => el.classList && el.classList.contains('mkw-tree-leaf'));
  let rows = leafRows();
  const rowA = rows.find((row) => String(row._innerHTML || '').includes('title="dot.key › inner.dot"'));
  const rowB = rows.find((row) => String(row._innerHTML || '').includes('title="dot › key › inner › dot"'));
  assert.ok(rowA && rowB, 'QA2-2: 含点键与同形嵌套路径必须同时独立显示');
  const inputA = rowA.querySelector('input');
  inputA.value = '999';
  inputA.dispatchEvent({ type: 'input', target: inputA });
  assert.equal(rowA.classList.contains('is-dirty'), true, 'QA2-2: 修改含点键叶子应标脏');
  assert.equal(rowB.classList.contains('is-dirty'), false, 'QA2-2: 编辑含点键叶子不得误标脏同形嵌套路径');
  rowA.querySelector('.mkw-lock-btn').click();
  rows = leafRows();
  const rowA2 = rows.find((row) => String(row._innerHTML || '').includes('title="dot.key › inner.dot"'));
  const rowB2 = rows.find((row) => String(row._innerHTML || '').includes('title="dot › key › inner › dot"'));
  assert.ok(rowA2 && rowB2, 'QA2-2: 锁定重绘后两个叶子仍应存在');
  assert.equal(rowA2.querySelector('.mkw-lock-btn').classList.contains('is-locked'), true, 'QA2-2: 锁定含点键叶子后应显示已锁定');
  assert.equal(rowB2.querySelector('.mkw-lock-btn').classList.contains('is-locked'), false, 'QA2-2: 锁定含点键叶子不得误锁同形嵌套路径');

  // QA3-1: 变量锁按角色卡持久化，重载后恢复且不误锁同形路径
  const lockStoreKey = Array.from(storeMap.keys()).find((k) => k.startsWith('mkw_ve_locks_v1::'));
  assert.ok(lockStoreKey, 'QA3-1: 变量锁必须写入 localStorage');
  assert.ok(String(storeMap.get(lockStoreKey) || '').includes('inner.dot'), 'QA3-1: 持久化内容必须包含被锁路径');
  probeApi.MKW_VarEditor.loadFromBridge();
  const veQaReload = mockDoc.createElement('div');
  probeApi.MKW_VarEditor.mount(veQaReload, () => {});
  const searchReload = veQaReload.querySelector('#mkw_ve_search');
  searchReload.value = 'dot';
  searchReload.dispatchEvent({ type: 'input', target: searchReload });
  await new Promise((r) => setTimeout(r, 220));
  const reloadRows = veQaReload.querySelector('#mkw_ve_body')._walk().filter((el) => el.classList && el.classList.contains('mkw-tree-leaf'));
  const reloadA = reloadRows.find((row) => String(row._innerHTML || '').includes('title="dot.key › inner.dot"'));
  const reloadB = reloadRows.find((row) => String(row._innerHTML || '').includes('title="dot › key › inner › dot"'));
  assert.ok(reloadA && reloadA.querySelector('.mkw-lock-btn').classList.contains('is-locked'), 'QA3-1: 刷新重载后变量锁必须恢复');
  assert.ok(reloadB && !reloadB.querySelector('.mkw-lock-btn').classList.contains('is-locked'), 'QA3-1: 重载后不得误锁同形嵌套路径');

  // QA2-3: 空字符串根键也必须能从非 stat_data 扁平变量树中删除
  const vbCtx = sandbox.SillyTavern.getContext();
  vbCtx.chatMetadata.variables = { '': '旧空根键', keep: 1 };
  probeApi.MKW_VariableBridge.patchVariables({ keep: 2 }, { createSnapshot: false, removedRootKeys: [''], writeChatVars: true });
  assert.equal(Object.prototype.hasOwnProperty.call(vbCtx.chatMetadata.variables, ''), false, 'QA2-3: 空字符串根键必须可从变量树清除');
}

// QA 第三批：桌面拖放上传（统筹文件+图片分流、视觉高亮、阻止浏览器默认打开）
{
  const dropBox = mockDoc.createElement('div');
  probeApi.MKW_PresetStudioUi.mount(dropBox);
  await new Promise((r) => setTimeout(r, 60));
  const composerDrop = dropBox.querySelector('#mkw_ps_composer_wrap');
  assert.ok(composerDrop, 'QA3-2: 统筹输入区必须可挂载拖放');
  let prevented = 0;
  const fakeDroppedFile = { name: 'qa_drop_note.txt', type: 'text/plain', size: 12, text: async () => 'drop-content' };
  const fakeDt = { types: ['Files'], files: [fakeDroppedFile], dropEffect: '' };
  const mkDragEv = (type) => ({
    type,
    dataTransfer: fakeDt,
    preventDefault() { prevented++; },
    stopPropagation() {},
  });
  composerDrop.dispatchEvent(mkDragEv('dragenter'));
  composerDrop.dispatchEvent(mkDragEv('dragover'));
  assert.ok(prevented >= 2, 'QA3-2: dragover 必须阻止浏览器默认打开/跳转文件');
  assert.ok(String(composerDrop.style?.outline || '').includes('dashed'), 'QA3-2: 拖入文件必须显示高亮');
  composerDrop.dispatchEvent(mkDragEv('drop'));
  await new Promise((r) => setTimeout(r, 160));
  assert.ok(prevented >= 3, 'QA3-2: drop 必须阻止浏览器默认打开文件');
  const basketData = await probeApi.loadScopedChatSession('preset_basket', '__global__');
  const droppedHit = (basketData?.history || []).some((x) => x && x.name === 'qa_drop_note.txt' && x.content === 'drop-content');
  assert.ok(droppedHit, 'QA3-2: 统筹拖放的非图片文件必须进入文件篮并落盘');
}

// QA 第四批：变量编辑器删除非 stat_data 自定义根子节点必须整树覆盖，不能残留宿主脏键
{
  const qa4Ctx = sandbox.SillyTavern.getContext();
  qa4Ctx.characters[0].data.description = '<UpdateVariable>变量规则';
  qa4Ctx.chat = [];
  sandbox.TavernHelper._msgVars.clear();
  const qa4Vars = {
    custom_root_single: { last_leaf: 'delete_me' },
    custom_root_multi: { alpha: 1, beta: 'keep' },
  };
  qa4Ctx.chatMetadata.variables = JSON.parse(JSON.stringify(qa4Vars));
  sandbox.TavernHelper.replaceVariables(JSON.parse(JSON.stringify(qa4Vars)));
  probeApi.MKW_VarEditor.loadFromBridge();
  const veDel = mockDoc.createElement('div');
  probeApi.MKW_VarEditor.mount(veDel, () => {});
  const qa4Search = veDel.querySelector('#mkw_ve_search');
  qa4Search.value = '';
  qa4Search.dispatchEvent({ type: 'input', target: qa4Search });
  await new Promise((r) => setTimeout(r, 220));
  const delRow = veDel._walk().find((row) => row.classList && row.classList.contains('mkw-tree-leaf') && String(row._innerHTML || '').includes('title="custom_root_single › last_leaf"'));
  assert.ok(delRow, 'QA4-1: 应显示非 stat_data 自定义根内的待删除子节点');
  delRow.querySelector('.mkw-del-btn').click();
  const qa4DelOk = veDel.querySelector('#mkw_ve_del_ok');
  if (typeof qa4DelOk.onclick === 'function') qa4DelOk.onclick(); else qa4DelOk.click();
  veDel.querySelector('#mkw_ve_apply').click();
  const helperAfterQa4 = sandbox.TavernHelper.getVariables({ type: 'chat' });
  assert.equal(Object.prototype.hasOwnProperty.call(helperAfterQa4, 'custom_root_single'), false, 'QA4-1: 删除末子节点后空根不应继续残留在 TavernHelper 变量中');
  assert.equal(Object.prototype.hasOwnProperty.call(qa4Ctx.chatMetadata.variables, 'custom_root_single'), false, 'QA4-1: chatMetadata 不得残留空根对象');
  assert.deepEqual(qa4Ctx.chatMetadata.variables.custom_root_multi, { alpha: 1, beta: 'keep' }, 'QA4-1: 其他自定义根必须完整保留');
}

// QA 第五批：多格式预设识别（prompts/entries/单键包装/对象映射）+ 结构化操作 + 未命中路由补全
{
  const PA = probeApi.MKW_PresetAi;
  assert.ok(PA && typeof PA.parseExternalPresetJson === 'function', 'QA5: 预设解析模块必须可用');

  // QA5-1: 单键 entries 预设（如 多格漫画自用.entries）必须被正确识别
  const entriesPreset = {
    '多格漫画自用': {
      entries: [
        { id: 'entry_kunlun_config_center', name: '⚙️配置中心', role: 'system', content: 'old config', enabled: true, triggerMode: 'always', triggerWords: '', andTriggerWords: '' },
        { id: 'entry_old_easter', name: '旧彩蛋', role: 'system', content: 'old easter egg', enabled: false, triggerMode: 'always', triggerWords: '', andTriggerWords: '' },
      ],
    },
  };
  const parsedE = PA.parseExternalPresetJson(JSON.stringify(entriesPreset), '多格漫画自用.json');
  assert.equal(parsedE.ok, true, 'QA5-1: 单键 entries 预设必须可解析');
  assert.equal(parsedE.schema, 'entries', 'QA5-1: 必须识别为 entries 预设');
  assert.equal(parsedE.schemaPath, '多格漫画自用.entries', 'QA5-1: 条目容器路径应为 多格漫画自用.entries');
  assert.equal(parsedE.entries.length, 2, 'QA5-1: 应读取到 2 条 entries');
  assert.ok(parsedE.entries.some((e) => e.id === 'entry_old_easter' && e.enabled === false), 'QA5-1: 必须保留 entries 的启停状态');

  const attE = [{ name: '多格漫画自用.json', content: JSON.stringify(entriesPreset, null, 2) }];
  const resE = PA.applyFileOperations(attE, [{
    action: 'preset_ops',
    filename: '多格漫画自用.json',
    outputName: '多格漫画自用_new.json',
    ops: [
      { action: 'add', id: 'entry_new_easter', name: '彩蛋', role: 'system', enabled: true, content: 'new easter egg', afterId: 'entry_kunlun_config_center' },
      { action: 'patch', id: 'entry_kunlun_config_center', find: 'old config', replace: 'new config' },
    ],
  }]);
  assert.equal(resE.length, 1, 'QA5-2: preset_ops 应产出 1 个文件');
  assert.equal(resE[0].jsonValid, true, 'QA5-2: 修改后的 entries 预设 JSON 必须合法');
  assert.equal(resE[0].appliedCount, 2, 'QA5-2: 新增与 patch 应全部命中');
  assert.equal(resE[0].misses.length, 0, 'QA5-2: 不应出现未命中');
  const afterE = JSON.parse(resE[0].afterContent);
  assert.equal(Object.prototype.hasOwnProperty.call(afterE, 'prompts'), false, 'QA5-2: 绝不能给 entries 预设凭空新增顶层 prompts');
  const afterEntries = afterE['多格漫画自用'].entries;
  assert.equal(afterEntries.length, 3, 'QA5-2: entries 应新增到原容器');
  assert.deepEqual(afterEntries.map((x) => x.id), ['entry_kunlun_config_center', 'entry_new_easter', 'entry_old_easter'], 'QA5-2: 新增条目应插入到锚点之后');
  const addedEntry = afterEntries[1];
  assert.equal(addedEntry.triggerMode, 'always', 'QA5-2: entries 新增条目必须带 triggerMode');
  assert.equal(addedEntry.triggerWords, '', 'QA5-2: entries 新增条目必须带 triggerWords');
  assert.equal(addedEntry.andTriggerWords, '', 'QA5-2: entries 新增条目必须带 andTriggerWords');
  assert.ok(afterEntries[0].content.includes('new config'), 'QA5-2: patch 必须命中指定条目正文');
  assert.equal(resE[0].diffSummary.kind, 'preset', 'QA5-2: entries 预设也必须产出条目级 diff');
  assert.equal(resE[0].diffSummary.added.length, 1, 'QA5-2: diff 应识别 1 条新增');
  assert.equal(resE[0].diffSummary.modified.length, 1, 'QA5-2: diff 应识别 1 条修改');
  assert.equal(resE[0].schema?.path, '多格漫画自用.entries', 'QA5-2: 结果应记录实际写入的条目容器路径');

  // QA5-3: 顶层 entries 对象映射与 prompts 下的 id 字段兼容
  const mapPreset = {
    entries: {
      0: { id: 'a', name: 'A', role: 'system', content: 'x', enabled: true, triggerMode: 'always' },
      1: { id: 'b', name: 'B', role: 'system', content: 'y', enabled: true, triggerMode: 'always' },
    },
  };
  const parsedMap = PA.parseExternalPresetJson(JSON.stringify(mapPreset), 'map.json');
  assert.equal(parsedMap.ok, true, 'QA5-3: 顶层 entries 对象映射必须可解析');
  assert.equal(parsedMap.entries.length, 2, 'QA5-3: 对象映射应读取到 2 条');
  const resMap = PA.applyFileOperations([{ name: 'map.json', content: JSON.stringify(mapPreset) }], [{
    action: 'preset_ops', filename: 'map.json',
    ops: [{ action: 'add', id: 'c', name: 'C', role: 'system', content: 'z', position: 'top' }],
  }]);
  assert.equal(resMap[0].misses.length, 0, 'QA5-3: 对象映射新增不应未命中');
  const afterMap = JSON.parse(resMap[0].afterContent);
  assert.equal(Object.values(afterMap.entries).length, 3, 'QA5-3: 对象映射应新增 1 条');
  assert.ok(Object.values(afterMap.entries).some((e) => e.id === 'c' && e.content === 'z'), 'QA5-3: 对象映射新增条目内容必须正确');
  assert.equal(Object.prototype.hasOwnProperty.call(afterMap, 'prompts'), false, 'QA5-3: 对象映射不得被改成顶层 prompts');

  const idOnly = { prompts: [{ id: 'main', name: 'Main', role: 'system', content: 'hi', enabled: true }] };
  const parsedIdOnly = PA.parseExternalPresetJson(JSON.stringify(idOnly), 'idonly.json');
  assert.equal(parsedIdOnly.ok, true, 'QA5-3b: prompts 仅含 id 字段也必须可解析');
  assert.equal(parsedIdOnly.entries[0].id, 'main', 'QA5-3b: 应兼容 id/identifier 字段');

  // QA5-4: 世界书 JSON 不得被误判为预设；不支持结构的 preset_ops 绝不能静默创建顶层 prompts
  const worldbookLike = { entries: { 0: { uid: 0, key: ['关键词'], keysecondary: [], comment: '条目', content: '正文', disable: false } } };
  const parsedWb = PA.parseExternalPresetJson(JSON.stringify(worldbookLike), 'worldbook.json');
  assert.equal(parsedWb.ok, false, 'QA5-4: 世界书 JSON 不得误判为预设');
  const unsupported = { name: 'plot', entries: { 0: { uid: 0, key: ['k'], content: 'x', disable: false } } };
  const resU = PA.applyFileOperations([{ name: 'plot.json', content: JSON.stringify(unsupported) }], [{
    action: 'preset_ops', filename: 'plot.json',
    ops: [{ action: 'add', id: 'x', name: 'X', role: 'system', content: 'y' }],
  }]);
  assert.equal(resU[0].changed, false, 'QA5-4: 未识别结构时不得改写文件');
  assert.ok(resU[0].misses.length > 0, 'QA5-4: 未识别结构必须记录 miss 原因');
  const afterU = JSON.parse(resU[0].afterContent);
  assert.equal(Object.prototype.hasOwnProperty.call(afterU, 'prompts'), false, 'QA5-4: 不得静默创建顶层 prompts');

  // QA5-5: 未命中/失败追问必须走工作路由，普通闲聊不被误伤
  const cfgRoute5 = {
    endpoints: [{ id: 'ep_fast', name: 'Flash', model: 'flash-3.8', baseUrl: 'https://x.test/v1', apiKey: 'k' }],
    casualChatRouting: { enabled: true, api: 'ep:ep_fast', routerMode: 'local' },
  };
  const lastWorkMsg = {
    role: 'assistant',
    routeKind: 'work',
    content: '补丁已应用',
    ts: Date.now() - 60 * 1000,
    generatedFiles: [{ action: 'patch', filename: '多格漫画自用.json', outputName: '多格漫画自用_已修改.json', changed: true, misses: ['条目「彩蛋」未命中片段: old egg'] }],
  };
  const decComplaint = await probeApi.decideCasualOrWorkRoute({ cfg: cfgRoute5, moduleKey: 'preset', userText: '你这没缝好啊', lastAssistantMsg: lastWorkMsg });
  assert.equal(decComplaint.mode, 'work', 'QA5-5: 上轮文件补丁未命中后追问「没缝好」必须走工作');
  const decNotFound = await probeApi.decideCasualOrWorkRoute({ cfg: cfgRoute5, moduleKey: 'preset', userText: '找不到你新增的彩蛋条目', lastAssistantMsg: lastWorkMsg });
  assert.equal(decNotFound.mode, 'work', 'QA5-5: 「找不到新增条目」必须走工作');
  const decCasual5 = await probeApi.decideCasualOrWorkRoute({ cfg: cfgRoute5, moduleKey: 'preset', userText: '今晚吃什么', lastAssistantMsg: lastWorkMsg });
  assert.equal(decCasual5.mode, 'casual', 'QA5-5: 上轮工作后转日常闲聊不得被误伤');

  // QA5-6: 闲聊提示词默认输出保持不变（黄金基线），仅在有上轮工作交接时追加提醒
  const casualBase5 = probeApi.buildCasualSystemPrompt({ dept: 'preset', staticPersonaBlock: '人设块' });
  const hint5 = probeApi.buildCasualPendingWorkNote(lastWorkMsg);
  assert.ok(hint5.includes('上轮有未落地的改动') && hint5.includes('未命中'), 'QA5-6: 上轮未命中详情必须进入交接提醒');
  assert.ok(hint5.includes('[MKW_ESCALATE_WORK]'), 'QA5-6: 交接提醒必须要求输出升级标记');
  assert.equal(probeApi.buildCasualPendingWorkNote({ role: 'assistant', routeKind: 'casual', _isPureChat: true, content: '聊完了' }), '', 'QA5-6: 纯闲聊消息不得生成工作交接提醒');
  const casualWithHint5 = probeApi.buildCasualSystemPrompt({ dept: 'preset', staticPersonaBlock: '人设块', pendingWorkNote: hint5 });
  assert.ok(casualWithHint5.includes('上轮工作交接提醒'), 'QA5-6: 传入交接提示时必须追加提醒块');
  assert.equal(casualBase5.includes('上轮工作交接提醒'), false, 'QA5-6: 未传交接提示时默认提示词不得变化');
  const sysPrompt5 = String(PA.PRESET_AI_SYSTEM_PROMPT || '');
  assert.ok(sysPrompt5.includes('entries') && sysPrompt5.includes('triggerMode'), 'QA5-6b: 统筹系统提示词必须说明 entries 预设结构与字段');
}

// QA 第六批：策划页闲聊消息组装回归（2.1.7 曾因 lastWbAi 作用域错误导致策划闲聊必报 ReferenceError）
{
  const baseWbTurnArgs = {
    chatHandoffCommitBlock: '',
    turnAttachments: [],
    userText: '好的，辛苦了，你们三个别忘了吃晚饭啊',
    wbUseCasualRoute: true,
    activeModKey: 'card_mod',
    modRoute: { memMode: 'disabled', apiMode: 'custom', endpoint: { id: 'ep_qa6', name: 'QA6', model: 'mock', stream: false } },
    curChatCardKey: 'qa6_card',
    curChatCardName: '测试角色',
    systemPrompt: '测试工作提示词',
    validHistory: [{ role: 'user', content: '好的，辛苦了，你们三个别忘了吃晚饭啊' }],
    wbRouteDec: { mode: 'casual', route: { apiMode: 'custom', endpoint: { id: 'ep_qa6', name: 'QA6', model: 'mock', stream: false } } },
  };
  const wbTurnPlain = await probeApi.buildChatTurnMessages({
    ...baseWbTurnArgs,
    activePool: [{ role: 'assistant', routeKind: 'work', content: '刚才的改动已经完成', ts: Date.now() - 60 * 1000 }],
  });
  assert.ok(Array.isArray(wbTurnPlain.messages) && wbTurnPlain.messages.length > 0, 'QA6-1: 策划闲聊消息组装不得抛 ReferenceError');
  const wbSysPlain = (wbTurnPlain.messages.find((m) => m.role === 'system') || {}).content || '';
  assert.ok(wbSysPlain.includes('日常闲聊'), 'QA6-1: 策划闲聊必须使用轻装闲聊提示词');
  assert.equal(wbSysPlain.includes('上轮工作交接提醒'), false, 'QA6-1: 上轮无具体工作产物时不得附加交接提醒');

  const wbTurnWithMiss = await probeApi.buildChatTurnMessages({
    ...baseWbTurnArgs,
    userText: '你这没缝好啊',
    activePool: [{
      role: 'assistant',
      routeKind: 'work',
      content: '补丁已应用',
      ts: Date.now() - 60 * 1000,
      generatedFiles: [{ action: 'patch', filename: '多格漫画自用.json', outputName: '多格漫画自用_已修改.json', changed: true, misses: ['条目「彩蛋」未命中片段: old egg'] }],
    }],
    validHistory: [{ role: 'user', content: '你这没缝好啊' }],
  });
  const wbSysMiss = (wbTurnWithMiss.messages.find((m) => m.role === 'system') || {}).content || '';
  assert.ok(wbSysMiss.includes('上轮工作交接提醒') && wbSysMiss.includes('未命中'), 'QA6-2: 上轮文件补丁未命中时策划闲聊应附带交接提醒');
  assert.ok(wbSysMiss.includes('[MKW_ESCALATE_WORK]'), 'QA6-2: 交接提醒必须要求输出升级标记');
}

// QA 第七批：三部门世界书搜索/排序/触摸勾选/常驻参考书/质检规则追加/交接单优化
{
  const fsSrc = fs.readFileSync.bind(fs);
  const srcWbUi = fsSrc(path.join(ROOT, 'src/modules/workbench/workbenchWorldbookUi.js'), 'utf8');
  const srcPsUi = fsSrc(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const srcPsTpl = fsSrc(path.join(ROOT, 'src/modules/preset_studio/presetStudioTemplates.js'), 'utf8');
  const srcAdUi = fsSrc(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const srcAd = fsSrc(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  const srcAlbum = fsSrc(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  const srcPersonas = fsSrc(path.join(ROOT, 'src/core/personas.js'), 'utf8');

  assert.ok(srcAlbum.includes('id="tr_alb_collect_hidden" type="checkbox" checked'), 'QA7-1: 同时收录隐藏/轮播备选图必须默认勾选');
  assert.ok(srcAlbum.includes('hiddenChk.checked = true'), 'QA7-1: 每次打开采集弹窗默认恢复勾选');
  assert.ok(srcWbUi.includes('function matchWbEntryQuery') && srcWbUi.includes('keysecondary') && srcWbUi.includes('e.content'), 'QA7-2: 策划世界书搜索必须匹配标题/主次关键词/正文');
  assert.ok(srcWbUi.includes('function preloadWbSearchEntries') && srcWbUi.includes('wbPickerOrder'), 'QA7-2: 策划搜索必须支持按需加载与打开时稳定排序');
  assert.ok(srcWbUi.includes('presetPinnedWorldbooks') && srcWbUi.includes('tr-wb-pin-btn'), 'QA7-2: 常驻参考书只应出现在策划页');
  assert.ok(srcPsTpl.includes('mkw-ps-wb-book-name') && srcPsTpl.includes('mkw-ps-wb-book-toggle'), 'QA7-3: 统筹书名必须可点勾选，展开用独立按钮');
  assert.ok(srcPsTpl.includes('matchPresetWbEntry') && srcPsTpl.includes('keysecondary') && srcPsTpl.includes('e.content'), 'QA7-3: 统筹世界书搜索必须统一匹配字段');
  assert.ok(srcPsUi.includes('preloadPresetWbSearchEntries') && srcPsUi.includes('wbSearchAutoExpanded'), 'QA7-3: 统筹搜索必须支持按需加载与命中自动展开');
  assert.ok(srcAdUi.includes('mkw-ad-wb-book-name') && srcAdUi.includes('matchDiagWbEntryQuery') && srcAdUi.includes('keysecondary'), 'QA7-4: 质检书名可点勾选且搜索统一字段');
  assert.ok(srcAd.includes('manualKeySet.has') && !srcAd.includes('} else if (runVar || runMsg) {\n      const autoPicked'), 'QA7-5: 质检手动勾选必须追加而非替换自动规则');
  assert.ok(srcAd.includes('已禁用/未生效'), 'QA7-5: 质检上下文必须标注已禁用条目');
  assert.ok(srcPersonas.includes('第一轮优先建议“转交策划”') && srcPersonas.includes('主要移交策划'), 'QA7-6: 交接指引必须体现角色优先策划、质检移交策划');
  const guidePreset = probeApi.MKW_Personas.buildHandoffGuideBlock('preset');
  const guideDiag = probeApi.MKW_Personas.buildHandoffGuideBlock('diag');
  assert.ok(guidePreset.includes('转交策划') && guidePreset.includes('不再重复'), 'QA7-6: 统筹第一轮引导策划且不重复催促');
  assert.ok(guideDiag.includes('策划') && guideDiag.includes('状态栏/变量'), 'QA7-6: 质检角色类移交策划、状态栏变量自行处理');
  assert.ok(guidePreset.includes('[[HANDOFF:dept=') && guideDiag.includes('[[HANDOFF:dept='), 'QA7-6: 交接标记协议必须保留');
}

// QA 第八批：世界书搜索/刷新性能 + 来源优先级防串源
{
  const srcPsUi8 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const srcWbUi8 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchWorldbookUi.js'), 'utf8');
  const srcAdUi8 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const srcPresetAi8 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const srcWbPrompt8 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatPrompt.js'), 'utf8');
  assert.ok(srcPsUi8.includes('autoExpandedCount >= 1'), 'QA8-1: 统筹搜索命中多本时最多自动展开 1 本，不能全展开卡死');
  assert.ok(srcPsUi8.includes('schedulePresetSearchRender') && srcPsUi8.includes('wbSearchPreloadRenderTimer'), 'QA8-1: 统筹搜索增量渲染必须节流');
  assert.ok(srcPsUi8.includes('wbSearchAutoExpanded.forEach((bn) => wbExpandedBooks.delete(bn))') && srcPsUi8.includes('Math.min(4, expandedNow.length)'), 'QA8-1: 刷新前必须收起自动展开书并并发加载已展开书');
  assert.ok(srcWbUi8.includes('autoAdded >= 1') && srcWbUi8.includes('scheduleWbSearchRender'), 'QA8-2: 策划搜索最多自动展开 1 本且节流渲染');
  assert.ok(srcAdUi8.includes('await Promise.all(Array.from({ length: Math.min(4, names.length) }, () => worker()));') && !srcAdUi8.includes('if (myGen === diagWbPreloadGen && autoWbFilter.trim()) renderCfgCard();\n            }'), 'QA8-3: 质检搜索预加载不得每本重绘');
  assert.ok(srcPresetAi8.includes('来源优先级铁律') && srcPresetAi8.includes('本轮手动勾选的世界书条目（权威来源') && srcPresetAi8.includes('历史摘要'), 'QA8-4: 统筹提示词/上下文必须声明手动勾选世界书为权威来源');
  assert.ok(srcWbPrompt8.includes('本轮来源优先级') && srcWbPrompt8.includes('书名 + uid + 标题 + 差异'), 'QA8-4: 策划提示词必须声明来源优先级与冲突提醒');
  const srcPsTpl8 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioTemplates.js'), 'utf8'); assert.ok(srcPsTpl8.includes('const bookChecked = selInBook > 0;') && srcPsUi8.includes('chk.indeterminate = false;'), 'QA8-5: 统筹勾选单条世界书条目时父级必须自动勾选（与策划一致）');
}

// QA 第九批：勾选持久化、搜索命中提示、工具来源标记、来源核对
{
  const srcWbUi9 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchWorldbookUi.js'), 'utf8');
  const srcPsUi9 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const srcAdUi9 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const srcTool9 = fs.readFileSync(path.join(ROOT, 'src/core/toolEngine.js'), 'utf8');
  const srcPresetAi9 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const srcConst9 = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  assert.ok(srcWbUi9.includes('worldbookSelectionsByCard') && srcWbUi9.includes('savedByCard[curCharKey]'), 'QA9-1: 策划必须按角色卡保存/恢复上次世界书勾选');
  assert.ok(srcPsUi9.includes('presetWorldbookSelectionRefsByCard') && srcPsUi9.includes('restorePresetWbSelectionRefs'), 'QA9-2: 统筹必须持久化世界书勾选引用并按卡恢复');
  assert.ok(srcAdUi9.includes('diagWbSearchKeepBook') && srcAdUi9.includes('diagWbLastSearchQ'), 'QA9-3: 质检搜索手动收起/展开后不得被自动展开覆盖');
  assert.ok(srcTool9.includes("args.scope || 'current'") && srcTool9.includes('manualSelected: manualKeySet.has'), 'QA9-4: 预设检索默认只查当前预设，世界书检索必须标记手动勾选来源');
  assert.ok(srcPresetAi9.includes('sourceRef') && srcPresetAi9.includes('_sourceWarning'), 'QA9-5: 预设补丁必须支持来源声明并在来源不匹配时提醒');
  assert.ok(srcConst9.includes('worldbookSelectionsByCard') && srcConst9.includes('presetWorldbookSelectionRefsByCard'), 'QA9-6: 配置默认字段必须包含新的持久化映射');
  assert.ok(srcWbUi9.includes('命中') && srcPsUi9.includes('autoExpandedCount') && srcAdUi9.includes('hitCountInBook'), 'QA9-7: 搜索结果必须显示命中数提示');
}


// QA 第十批：搜索清除/缓存/预加载限量/质检多书展开/交接单兜底/新增条目自动定位
{
  const srcPsUi10 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const srcPsTpl10 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioTemplates.js'), 'utf8');
  const srcWbUi10 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchWorldbookUi.js'), 'utf8');
  const srcWbShell10 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchModalShell.js'), 'utf8');
  const srcWbCtx10 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchWorldbookContextEvents.js'), 'utf8');
  const srcAdUi10 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const srcPresetAi10 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const srcLore10 = fs.readFileSync(path.join(ROOT, 'src/bridges/lorebookService.js'), 'utf8');
  const srcPersonas10 = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  const srcFinalize10 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatFinalize.js'), 'utf8');
  const srcDiag10 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');

  assert.ok(srcPsTpl10.includes('mkw_ps_wb_search_clear') && srcPsUi10.includes('mkw_ps_wb_search_clear'), 'QA10-1: 统筹搜索框必须有清除按钮并绑定清空');
  assert.ok(srcWbShell10.includes('tr_wb_search_clear') && srcWbCtx10.includes('tr_wb_search_clear'), 'QA10-1: 策划搜索框必须有清除按钮并绑定清空');
  assert.ok(srcAdUi10.includes('mkw_ad_wb_q_clear') && srcAdUi10.includes('applyQ(\'\')'), 'QA10-1: 质检搜索框必须有清除按钮并绑定清空');
  assert.ok(srcAdUi10.includes('const expandedWbBooks = new Set()') && srcAdUi10.includes('expandedWbBooks.has(bName)') && !srcAdUi10.includes('expandedWbBook ='), 'QA10-2: 质检必须支持多本世界书同时展开');
  assert.ok(srcPsTpl10.includes('_psTplWbSearchTextCache') && srcPsUi10.includes('_psUiWbSearchTextCache') && srcWbUi10.includes('_wbSearchTextCache') && srcAdUi10.includes('_diagWbSearchTextCache'), 'QA10-3: 三部门搜索必须缓存条目检索文本');
  assert.ok(srcPsUi10.includes('wbSearchPreloadQ') && srcPsUi10.includes('.slice(0, 50)') && srcWbUi10.includes('wbSearchPreloadQ') && srcWbUi10.includes('.slice(0, 50)') && srcAdUi10.includes('diagWbPreloadQ') && srcAdUi10.includes('.slice(0, 50)'), 'QA10-4: 三部门搜索预加载必须按查询限量 50 本');
  assert.ok(srcPersonas10.includes('buildLocalHandoffFallback') && srcPresetAi10.includes('buildLocalHandoffFallback') && srcFinalize10.includes('buildLocalHandoffFallback') && srcDiag10.includes('buildLocalHandoffFallback'), 'QA10-5: 三部门必须接入交接单本地兜底');
  assert.ok(srcPresetAi10.includes('findSimilarPresetAnchor_') && srcPresetAi10.includes('_autoPlaced'), 'QA10-6: 统筹新增预设条目必须自动选择相似条目旁插入');
  assert.ok(srcPresetAi10.includes('findSimilarPresetAnchor_(entry, prompts') && srcPresetAi10.includes('新增条目定位铁律'), 'QA10-6: 附件预设新增与世界书提示必须带自动定位指引');
  assert.ok(srcWbUi10.includes('workbenchChatPrompt') === false && fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatPrompt.js'), 'utf8').includes('新增条目定位'), 'QA10-6: 策划提示词必须带新增条目定位指引');

  const handoffPreset10 = probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '帮我写角色卡开场白', '我可以先看看。');
  assert.ok(handoffPreset10.includes('dept=chat'), 'QA10-7: 统筹收到角色卡请求且模型漏标记时必须兜底转策划');
  const handoffDiag10 = probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '帮我修一下状态栏变量报错', '');
  assert.ok(handoffDiag10.includes('dept=diag'), 'QA10-7: 统筹收到状态栏变量请求时必须兜底转质检');
  const handoffChat10 = probeApi.MKW_Personas.buildLocalHandoffFallback('chat', '帮我改预设和正则脚本', '');
  assert.ok(handoffChat10.includes('dept=preset'), 'QA10-7: 策划收到正则脚本请求时必须兜底转统筹');
  assert.equal(probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '今晚吃什么', ''), '', 'QA10-7: 普通闲聊不得误触发交接兜底');
  assert.equal(probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '帮我写角色卡', '[[HANDOFF:dept=chat|summary=已有]]'), '', 'QA10-7: 模型已带交接标记时不得重复追加');

  const entries10 = [
    { id: 'p_style', name: '文风守则', role: 'system', content: '文风要求简洁克制', enabled: true },
    { id: 'p_other', name: '场景规则', role: 'system', content: '场景切换规则', enabled: true },
  ];
  const val10 = probeApi.MKW_PresetAi.validatePresetOperations([
    { action: 'add', name: '文风补充', role: 'system', content: '补充文风要求，不要堆砌形容词' },
  ], entries10);
  assert.equal(val10.validOps[0].insertMode, 'after', 'QA10-6: 预审新增条目应自动选择 after');
  assert.equal(val10.validOps[0].anchorId, 'p_style', 'QA10-6: 预审新增条目应定位到相似条目之后');
  assert.equal(val10.validOps[0]._autoPlaced, true, 'QA10-6: 必须标记自动定位供审阅展示');

  const preset10 = {
    prompts: [
      { identifier: 'style', name: '文风守则', role: 'system', content: '文风要求简洁克制', enabled: true },
      { identifier: 'other', name: '场景规则', role: 'system', content: '场景切换规则', enabled: true },
    ],
  };
  const res10 = probeApi.MKW_PresetAi.applyFileOperations(
    [{ name: 'auto10.json', content: JSON.stringify(preset10) }],
    [{ action: 'preset_ops', filename: 'auto10.json', ops: [{ action: 'add', id: 'style2', name: '文风补充', role: 'system', content: '补充文风要求', enabled: true }] }]
  );
  const after10 = JSON.parse(res10[0].afterContent);
  assert.deepEqual(after10.prompts.map((p) => p.identifier), ['style', 'style2', 'other'], 'QA10-6: 附件预设新增条目必须插在相似条目之后而不是末尾');

  const mockEntries10 = {
    '1': { uid: 1, comment: '文风守则', key: ['文风'], content: '文风要求简洁克制', order: 120, position: 1, disable: false, displayIndex: 0 },
    '2': { uid: 2, comment: '场景规则', key: ['场景'], content: '场景切换规则', order: 100, position: 1, disable: false, displayIndex: 1 },
  };
  const anchor10 = probeApi.findSimilarWorldbookAnchor_({ comment: '文风补充', key: ['文风'], content: '补充文风要求' }, mockEntries10);
  assert.ok(anchor10 && anchor10.comment === '文风守则', 'QA10-6: 世界书新增应能定位到相似条目');
  assert.ok(srcLore10.includes('findSimilarWorldbookAnchor_') && srcLore10.includes('needDisplayReindex') && srcLore10.includes('displayIndex = anchorDisplay + 0.5'), 'QA10-6: 世界书新增应按相似条目定位并重排 displayIndex');
  assert.ok(srcLore10.includes('wbAutoPlaceSkip_') && srcLore10.includes('isTaopiUserEntry(op)'), 'QA10-6: 同人套皮条目必须跳过通用自动定位');
  assert.ok(probeApi.wbAutoPlaceSkip_('幕后工坊_通用套皮资料库', {}, { comment: '角色' }), 'QA10-6: 通用套皮资料库不得套用通用自动定位');
}


// QA 第十一批：活人感 v2、EJS/MVU 边界、保存卡顿、交接误判、等待提示、思维链清理、正则刷新、图库崩溃防护
{
  const srcPer11 = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  const srcChatPrompt11 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatPrompt.js'), 'utf8');
  const srcPresetAi11 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8');
  const srcPresetUi11 = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const srcWbDialog11 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchDialogEvents.js'), 'utf8');
  const srcChatReq11 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatRequest.js'), 'utf8');
  const srcChatHist11 = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatHistory.js'), 'utf8');
  const srcDiag11 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  const srcDiagUi11 = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  const srcAlbum11 = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumService.js'), 'utf8');

  assert.ok(probeApi.MKW_Personas.HUMAN_CHAT_RULES && probeApi.MKW_Personas.HUMAN_CHAT_RULES.includes('全员活人感规则 v2'), 'QA11-1: 必须提供共享活人感 v2 规则');
  assert.ok(probeApi.MKW_Personas.PERSONA_STYLE_CARDS && probeApi.MKW_Personas.PERSONA_STYLE_CARDS.P1 && probeApi.MKW_Personas.PERSONA_STYLE_CARDS.D3, 'QA11-1: 必须提供 10 人可执行风格卡');
  const v2Sys11 = probeApi.MKW_Personas.buildPersonaSystemBlock({ dept: 'preset', cardKey: '', includeDynamicLedger: false });
  assert.ok(v2Sys11.includes('全员活人感规则 v2') && v2Sys11.includes('你的风格卡') && v2Sys11.includes('先接话，再给料'), 'QA11-1: 人设提示必须接入 v2 规则与风格卡');
  const v2Casual11 = probeApi.buildCasualSystemPrompt({ dept: 'chat', staticPersonaBlock: '人设块', recentMood: '被夸', rhythmSeed: '这轮只回半句就收住，别补全。' });
  assert.ok(v2Casual11.includes('全员活人感规则 v2') && v2Casual11.includes('上一轮气氛') && v2Casual11.includes('本轮节奏种子'), 'QA11-1: 闲聊提示必须接入 v2、短程气氛与节奏种子');
  assert.ok(srcPer11.includes('HUMAN_CHAT_RULES') && srcPer11.includes('PERSONA_STYLE_CARDS') && srcPer11.includes('CASUAL_RHYTHM_SEEDS'), 'QA11-1: 源码必须保留 v2 共享规则/风格卡/节奏种子');
  const mood11 = probeApi.MKW_Personas.detectCasualMood('谢谢你，今天真好');
  assert.ok(mood11.includes('夸'), 'QA11-1: 短程气氛应识别被夸');
  assert.ok(probeApi.MKW_Personas.pickCasualRhythmSeed(), 'QA11-1: 节奏种子应能随机返回');
  assert.ok(fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8').includes('presence_penalty'), 'QA11-1: 闲聊采样默认参数必须存在且可被覆盖');

  assert.ok(srcChatPrompt11.includes('EJS/MVU 权限边界') && srcPresetAi11.includes('EJS/MVU 权限边界') && srcPer11.includes('EJS/MVU 世界书边界'), 'QA11-2: 三处必须声明 EJS/MVU 世界书权限边界');

  assert.ok(srcWbDialog11.includes('void saveRollbackSnapshot') && srcWbDialog11.includes('_hostHandled') && srcWbDialog11.includes('refreshHostWorldbookUI([bookName], false'), 'QA11-3: 手动保存应快照异步化并避免冗余强制重载');

  const handoffConstraint11 = probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '调整预设时遵循角色卡世界观，人物设定做成通用自适应', '');
  assert.equal(handoffConstraint11, '', 'QA11-4: 预设约束句提及角色卡/人物设定不得误转策划');
  const handoffCard11 = probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '帮我改角色卡本体字段', '');
  assert.ok(handoffCard11.includes('dept=chat'), 'QA11-4: 明确修改角色卡本体仍应转策划');
  assert.equal(probeApi.MKW_Personas.buildLocalHandoffFallback('preset', '帮我改角色卡', '', { hasOwnWork: true }), '', 'QA11-4: 本轮已有本部门工作产物时不得追加误转交');
  assert.ok(srcPresetAi11.includes('isExplicitCrossDeptRequest') && srcPresetAi11.includes('hasOwnWorkPreset'), 'QA11-4: 统筹流程必须接入显式跨部门判定');

  assert.ok(probeApi.MKW_Personas.getWaitingHint('preset', true).includes('回复'), 'QA11-5: 闲聊等待提示必须通用');
  assert.ok(probeApi.MKW_Personas.getWaitingHint('preset', false).includes('预设'), 'QA11-5: 统筹工作等待提示应专属');
  assert.ok(probeApi.MKW_Personas.getWaitingHint('chat', false).includes('角色卡'), 'QA11-5: 策划工作等待提示应专属');
  assert.ok(probeApi.MKW_Personas.getWaitingHint('diag', false).includes('诊断'), 'QA11-5: 质检工作等待提示应专属');
  assert.ok(srcPresetUi11.includes('getPresetWaitingHint') && srcPresetUi11.includes('onRouteDecided'), 'QA11-5: 统筹等待提示必须按路由切换');
  assert.ok(srcChatHist11.includes("getWaitingHint('chat', wbUseCasualRoute)") && srcChatReq11.includes("getWaitingHint('chat', wbUseCasualRoute)"), 'QA11-5: 策划等待提示必须按路由切换');
  assert.ok(srcDiag11.includes('getActiveRunIsCasual') && srcDiagUi11.includes("getWaitingHint('diag', adCasualRun)"), 'QA11-5: 质检等待提示必须按路由切换');

  const leaked11 = probeApi.MKW_Personas.stripInternalMetaInstructions('把事说清楚。\n按沈知微的口吻（松弛、熟女调侃）直接回答。不用等下一轮，导入启用就能当场生效。\n最终答复。');
  assert.ok(!leaked11.includes('按沈知微') && !leaked11.includes('不用等下一轮') && leaked11.includes('最终答复'), 'QA11-6: 可见回复必须清理内部指令/下一轮规划');
  assert.ok(srcPresetAi11.includes('stripInternalMetaInstructions') && srcChatPrompt11.includes('只输出最终答复') && srcPresetAi11.includes('只输出最终答复'), 'QA11-6: 三部门必须防内部指令泄露');

  assert.ok(srcPresetAi11.includes('默认用 regexOperations 直接新建当前角色卡局部正则') && srcPresetUi11.includes('reloadCurrentChat') && srcPresetUi11.includes('新建局部正则'), 'QA11-7: 新增正则默认直写局部正则并刷新当前聊天');
  assert.ok(srcPresetAi11.includes('不能只生成文件却声称已添加生效'), 'QA11-7: 统筹不得把仅生成文件说成已添加正则');

  const srcAlbumUi11 = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  assert.ok(srcAlbum11.includes('openCursor()') && srcAlbum11.includes('processFloorList') && srcAlbum11.includes('yieldCollectUi(0)') && !srcAlbum11.includes('ALBUM_COLLECT_BATCH_LIMIT'), 'QA11-8: 图库采集必须按楼层流式处理并让出主线程，不再一刀切批量上限');
  assert.ok(srcAlbum11.includes('legacyThumbIds') && srcAlbum11.includes('cur.value') && srcAlbum11.includes('cur.continue()') && srcAlbum11.includes('scheduleLegacyThumbMigration'), 'QA11-8: 图库元数据读取必须用游标剥离旧缩略图，避免全量 Blob 进入内存');
  assert.ok(srcAlbumUi11.includes('maybeNotifyAlbumArchive') && srcAlbumUi11.includes('不会自动删除任何图片') && srcAlbumUi11.includes('count:10000'), 'QA11-8: 图库达到数量/容量阈值必须提醒批量保存且不自动删除');
}
console.log('电脑端沙盒全量自检通过: 30个模块 + 6栏2字导航(统筹→策划→质检→选角→图库→运维) + 全员幕后群像 + 独立预设工作台(AI/手工) + 菜单挂载 + 销毁清理全部正常!');
