// 2.7.10 构建产物启动冒烟测试（DOM/酒馆上下文模拟）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const _verM = fs.readFileSync(path.join(ROOT, 'src/constants.js'), 'utf8').match(/EXT_VERSION\s*=\s*'([^']+)'/);
const _curVer = _verM ? _verM[1] : '2.7.10';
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
      const allAttrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
      let am;
      while ((am = allAttrRe.exec(attrs)) !== null) child.attributes.set(am[1], am[2]);
      if (/\bdisabled\b/.test(attrs)) child.disabled = true;
      if (/\bchecked\b/.test(attrs)) child.checked = true;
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
    getWorldbookNames: () => ['测试世界书', '额外设定书', '大世界书'],
    getCharWorldbookNames: () => ({ primary: '测试世界书', additional: ['额外设定书'] }),
    getWorldbook: (name) => {
      if (name === '测试世界书') return [
        { uid: 101, comment: '[mvu_update] 生命规则', content: '受伤扣hp', disable: true },
        { uid: 102, comment: '核心世界铁则', content: '境界体系规则', disable: false, constant: true },
        { uid: 103, comment: '紫霄雷池', content: '雷属性秘境', disable: false, constant: false, key: ['紫霄雷池'] },
        { uid: 104, comment: '未出场路人甲', content: '无关内容', disable: false, constant: false, key: ['路人甲'] }
      ];
      if (name === '额外设定书') return [{ uid: 201, comment: '世界观补充', content: '补充设定', disable: false }];
      if (name === '大世界书') return Array.from({ length: 160 }, (_, i) => ({ uid: 1000 + i, comment: '大条目_' + i, content: '内容' + i, disable: i < 4, constant: false, key: ['键' + i] }));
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
  globalThis.__MKW_PROBE__ = { MKW_AutoDiag, MKW_VariableBridge, EXT_VERSION, EXT_NAME, getCfg: () => (typeof cfg !== 'undefined' ? cfg : null) };
`;
const lastIdx = rawCode.lastIndexOf('})();');
assert.ok(lastIdx > 0, 'IIFE 结尾存在');
const code = rawCode.slice(0, lastIdx) + probe + rawCode.slice(lastIdx);
vm.runInNewContext(code, sandbox, { filename: 'moka-workshop-2.7.10.js' });

const probeApi = sandbox.__MKW_PROBE__;
assert.ok(probeApi, '探针挂载成功');
assert.equal(probeApi.EXT_VERSION, _curVer);
assert.ok(probeApi.MKW_AutoDiag, '自动诊断模块应正常导出');
assert.equal(typeof probeApi.MKW_AutoDiag.applyVariableFix, 'function');
const menuItem = mockDoc.getElementById('trtp_wn_ext_menu_item');
assert.ok(menuItem, '菜单项应挂载');
assert.ok(menuItem.innerHTML.includes('幕后工坊'), '菜单应显示名称');
menuItem.click();
const modal = mockDoc.getElementById('trtp_wn_modal');
assert.ok(modal, '点击菜单应渲染主弹窗');
assert.equal(mockDoc.getElementById('trtp_wn_backdrop').classList.contains('open'), true, '背景层应打开');
assert.equal(modal.querySelector('#tr_act_diagnose'), null, '隐藏的一键排雷按钮应已移除');
for (const tabId of ['preset', 'chat', 'diag', 'taopi', 'album', 'settings']) {
  const btn = modal.querySelector(`[data-tab="${tabId}"]`);
  assert.ok(btn, `Tab ${tabId} 按钮存在`);
  btn.click();
}
// 世界书 UI：150 条分页、每本加载更多、全选含禁用
{
  const chatTab = modal.querySelector('[data-tab="chat"]');
  assert.ok(chatTab, 'chat tab 存在');
  chatTab.click();
  const scanBtn = modal.querySelector('#tr_wb_scan_btn');
  assert.ok(scanBtn, '世界书扫描按钮存在');
  scanBtn.click();
  await new Promise((r) => setTimeout(r, 250));
  const listEl = modal.querySelector('#tr_wb_list');
  assert.ok(listEl, '世界书列表存在');
  const expBtn = Array.from(listEl.querySelectorAll('.tr-wb-exp-btn')).find((b) => b.getAttribute('data-book') === '大世界书');
  assert.ok(expBtn, '大世界书展开按钮存在');
  expBtn.click();
  await new Promise((r) => setTimeout(r, 250));
  let rows = listEl.querySelectorAll('.tr-wb-entry-row');
  assert.equal(rows.length, 150, '大世界书初始只渲染 150 条');
  const moreBtn = Array.from(listEl.querySelectorAll('.tr-wb-more-btn')).find((b) => b.getAttribute('data-book') === '大世界书');
  assert.ok(moreBtn, '大世界书独立加载更多按钮存在');
  moreBtn.click();
  await new Promise((r) => setTimeout(r, 100));
  rows = listEl.querySelectorAll('.tr-wb-entry-row');
  assert.equal(rows.length, 160, '点击加载更多后应渲染剩余条目');
  const allDisabledBtn = Array.from(listEl.querySelectorAll('.tr-wb-all-disabled-btn')).find((b) => b.getAttribute('data-book') === '大世界书');
  assert.ok(allDisabledBtn, '全选含禁用按钮存在');
  allDisabledBtn.click();
  await new Promise((r) => setTimeout(r, 50));
  const sel = probeApi.getCfg().context.worldbookSelections['大世界书'];
  assert.ok(sel && sel.all === false && sel.uids.length === 160, '全选含禁用应选中全部 160 条（含禁用）');
  const allBtn = Array.from(listEl.querySelectorAll('.tr-wb-all-btn')).find((b) => b.getAttribute('data-book') === '大世界书');
  assert.ok(allBtn);
  allBtn.click();
  await new Promise((r) => setTimeout(r, 50));
  const sel2 = probeApi.getCfg().context.worldbookSelections['大世界书'];
  assert.ok(sel2 && sel2.all === true && sel2.uids.length === 0, '全选启用应恢复 all=true（仅启用）');
}
console.log('PASS 2.7.10 bundle boot smoke + worldbook UI');
