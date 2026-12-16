import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');
const _verM = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8').match(/EXT_VERSION\s*=\s*'([^']+)'/);
const _curVer = _verM ? _verM[1] : '1.8.27';
const BUNDLE_JSON_PATH = path.join(DIST_DIR, `幕后工坊${_curVer}.json`);
const pkg = JSON.parse(fs.readFileSync(BUNDLE_JSON_PATH, 'utf8'));
const SCRIPT_CODE = String(pkg.content || '');
assert.ok(SCRIPT_CODE.length > 100000, 'Bundle script content unexpectedly short');

console.log(`\n========== SillyTavern 全量动态 E2E + 静态审计 ==========`);
console.log(`目标产物: ${path.basename(BUNDLE_JSON_PATH)} (${SCRIPT_CODE.split('\n').length} 行)`);

let passed = 0;
let failed = 0;

async function runCheck(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}\n     ${err?.stack || err}`);
  }
}

// ---------------------------------------------------------------------------
// 0. Static Regression & Syntax Audit on Built Bundle
// ---------------------------------------------------------------------------
await runCheck('S01: 产物脚本语法校验 (new vm.Script)', async () => {
  new vm.Script(SCRIPT_CODE, { filename: path.basename(BUNDLE_JSON_PATH) });
});

await runCheck('S02: 10 项已修复 Bug 旧缺陷模式与 4 组旧代码全部归零', async () => {
  assert.ok(!/\brenderBody\s*\(\s*\)/.test(SCRIPT_CODE), 'B02: residual renderBody() found');
  assert.ok(!/\bMKW_PresetStudioUI\.rerender\b/.test(SCRIPT_CODE), 'B10: residual MKW_PresetStudioUI.rerender found');
  assert.ok(!/\bgetWorldbookEntries\b/.test(SCRIPT_CODE), 'B10: residual getWorldbookEntries found');
  assert.ok(!/tr_alb_collect_go\b/.test(SCRIPT_CODE), 'B08: residual tr_alb_collect_go found');
  assert.ok(!/\.tr-submask\.open\b/.test(SCRIPT_CODE), 'B06: residual .tr-submask.open found');
  assert.ok(!/#tr_alb_pk_mask\.open\b/.test(SCRIPT_CODE), 'B06: residual #tr_alb_pk_mask.open found');
  assert.ok(!/runDiagnosis\(\{\s*floorIdx\s*:/.test(SCRIPT_CODE), 'B05: residual runDiagnosis({ floorIdx: }) found');
  assert.ok(!/cfg\?\.ui\?\.activeTab\s*===\s*['"]chat['"]/.test(SCRIPT_CODE), 'B09: residual cfg?.ui?.activeTab check found');
  assert.ok(!/function\s+renderLlmPresetCard\b/.test(SCRIPT_CODE), 'Dead code: renderLlmPresetCard still present');
  assert.ok(!/function\s+renderStandardsTab\b/.test(SCRIPT_CODE), 'Dead code: renderStandardsTab still present');
  assert.ok(!/function\s+runAiModifyStandard\b/.test(SCRIPT_CODE), 'Dead code: runAiModifyStandard still present');
  assert.ok(!/function\s+renderGlobalSnapshotsList\b/.test(SCRIPT_CODE), 'Dead code: renderGlobalSnapshotsList still present');
  assert.ok(/\.mkw-ps-wb-op-chk/.test(SCRIPT_CODE), 'B04: .mkw-ps-wb-op-chk missing');
  assert.ok(/req\.onupgradeneeded/.test(SCRIPT_CODE), 'B07: onupgradeneeded missing');
});

// ---------------------------------------------------------------------------
// 1. Start Real Local HTTP Server (/v1/models, /v1/chat/completions, /api/characters/merge-attributes)
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath.endsWith('/v1/models')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'claude-3-7-sonnet' }] }));
      return;
    }
    if (urlPath.endsWith('/v1/chat/completions')) {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch {}
      if (parsed.stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.end([
          `data: ${JSON.stringify({ choices: [{ delta: { content: '收到，老板！' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: '这是真实本地 HTTP SSE 流式回复。' } }] })}\n\n`,
          'data: [DONE]\n\n',
        ].join(''));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        id: 'chatcmpl-e2e',
        choices: [{ message: { role: 'assistant', content: '收到，老板！本地测试接口连通正常。' } }],
      }));
      return;
    }
    if (urlPath.includes('/api/characters/merge-attributes')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not_found' }));
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE_URL = `http://127.0.0.1:${port}/v1`;

// ---------------------------------------------------------------------------
// 2. Enhanced SillyTavern DOM + Strict IndexedDB + Leak Spies
// ---------------------------------------------------------------------------
class MockClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...cls) { cls.filter(Boolean).forEach((c) => this.set.add(c)); }
  remove(...cls) { cls.filter(Boolean).forEach((c) => this.set.delete(c)); }
  toggle(c, force) {
    if (force === true) { this.set.add(c); return true; }
    if (force === false) { this.set.delete(c); return false; }
    if (this.set.has(c)) { this.set.delete(c); return false; }
    this.set.add(c); return true;
  }
  contains(c) { return this.set.has(c); }
}

function parseSimpleHtml(html, doc) {
  const root = new MockElement('div', doc);
  const stack = [root];
  const voidTags = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'source', 'col', 'area', 'base', 'embed', 'param', 'track', 'wbr']);
  const tagRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>/g;
  let lastIdx = 0;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m.index > lastIdx) {
      const txt = html.slice(lastIdx, m.index);
      if (txt) stack[stack.length - 1]._text += txt;
    }
    lastIdx = tagRe.lastIndex;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName.toLowerCase() === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || '';
    const selfClose = Boolean(m[4]) || voidTags.has(tag);
    const el = new MockElement(tag, doc);
    const attrRe = /([a-zA-Z0-9_:@-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      const k = am[1];
      const v = am[2] ?? am[3] ?? am[4] ?? '';
      el.setAttribute(k, v);
      if (k === 'checked') el.checked = true;
      if (k === 'disabled') el.disabled = true;
      if (k === 'value') el.value = v;
    }
    stack[stack.length - 1].appendChild(el);
    if (!selfClose) stack.push(el);
  }
  if (lastIdx < html.length) stack[stack.length - 1]._text += html.slice(lastIdx);
  return root.children;
}

function matchesSingleSelector(el, sel) {
  sel = sel.trim();
  if (!sel || sel === '*') return true;
  // Parse compound selector: tag, #id, .class1.class2, [attr="val"]
  let rest = sel;
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  const attrs = [];
  rest = rest.replace(attrRe, (_, k, v1, v2, v3) => {
    attrs.push([k, v1 ?? v2 ?? v3 ?? null]);
    return '';
  });
  const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    rest = rest.replace(idMatch[0], '');
  }
  const classes = [];
  rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, c) => { classes.push(c); return ''; });
  const tag = rest.trim();
  if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  for (const c of classes) {
    if (!el.classList.contains(c)) return false;
  }
  for (const [k, v] of attrs) {
    const actual = el.getAttribute(k);
    if (actual === null || actual === undefined) return false;
    if (v !== null && String(actual) !== String(v)) return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  return selector.split(',').some((part) => {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    if (!matchesSingleSelector(el, tokens[tokens.length - 1])) return false;
    let cur = el.parentNode;
    for (let i = tokens.length - 2; i >= 0; i--) {
      let found = false;
      while (cur && cur.tagName) {
        if (matchesSingleSelector(cur, tokens[i])) { found = true; cur = cur.parentNode; break; }
        cur = cur.parentNode;
      }
      if (!found) return false;
    }
    return true;
  });
}

class MockElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this._attrs = new Map();
    this.classList = new MockClassList(this);
    this.style = { setProperty() {}, removeProperty() {} };
    this.dataset = {};
    this.listeners = new Map();
    this._text = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 200;
    this.clientHeight = 200;
    this.offsetWidth = 800;
    this.offsetHeight = 600;
  }
  get id() { return this._attrs.get('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return Array.from(this.classList.set).join(' '); }
  set className(v) {
    this.classList.set.clear();
    String(v || '').split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    this._attrs.set('class', this.className);
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get innerHTML() { return this._rawHtml || this.textContent; }
  set innerHTML(html) {
    this._rawHtml = String(html ?? '');
    this.children = [];
    this._text = '';
    const parsed = parseSimpleHtml(this._rawHtml, this.ownerDocument);
    Array.from(parsed).forEach((c) => this.appendChild(c));
  }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  setAttribute(k, v) {
    this._attrs.set(k, String(v ?? ''));
    if (k === 'class') this.className = v;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(v ?? '');
    }
  }
  getAttribute(k) {
    if (k === 'class') return this.className;
    return this._attrs.has(k) ? this._attrs.get(k) : null;
  }
  removeAttribute(k) { this._attrs.delete(k); }
  hasAttribute(k) { return this._attrs.has(k); }
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
    return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.children.indexOf(ref);
    child.parentNode = this;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }
  get parentElement() { return this.parentNode && this.parentNode.tagName ? this.parentNode : null; }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  after(...nodes) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx < 0) return;
    let offset = 1;
    for (const n of nodes) {
      if (!n) continue;
      if (n.parentNode) n.parentNode.removeChild(n);
      n.parentNode = this.parentNode;
      this.parentNode.children.splice(idx + offset, 0, n);
      offset++;
    }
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
      if (n.parentNode && typeof n.parentNode.removeChild === 'function') n.parentNode.removeChild(n);
      flat.push(n);
    }
    parent.children.splice(idx, 1, ...flat);
    flat.forEach((n) => { n.parentNode = parent; });
    this.parentNode = null;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  closest(sel) {
    let cur = this;
    while (cur && cur.tagName) { if (matchesSelector(cur, sel)) return cur; cur = cur.parentNode; }
    return null;
  }
  matches(sel) { return matchesSelector(this, sel); }
  _walk(out) {
    for (const c of this.children) { out.push(c); c._walk(out); }
  }
  querySelectorAll(sel) {
    const all = [];
    this._walk(all);
    return all.filter((el) => matchesSelector(el, sel));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev) {
    const event = typeof ev === 'string' ? { type: ev } : { ...ev };
    event.target = event.target || this;
    event.preventDefault = event.preventDefault || (() => {});
    event.stopPropagation = event.stopPropagation || (() => { event._stopped = true; });
    let cur = this;
    while (cur) {
      event.currentTarget = cur;
      const set = cur.listeners?.get(event.type);
      if (set) {
        for (const fn of Array.from(set)) fn.call(cur, event);
      }
      if (event._stopped || !event.bubbles) break;
      cur = cur.parentNode;
    }
    return true;
  }
  click() { this.dispatchEvent({ type: 'click', bubbles: true }); }
  focus() {}
  blur() {}
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 100, top: 80, width: 760, height: 640, right: 860, bottom: 720 }; }
}

// Track ResizeObserver & document.keydown leaks!
const activeResizeObservers = new Set();
class SpyResizeObserver {
  constructor(cb) { this._cb = cb; this._targets = new Set(); activeResizeObservers.add(this); }
  observe(el) { this._targets.add(el); }
  unobserve(el) { this._targets.delete(el); }
  disconnect() { this._targets.clear(); activeResizeObservers.delete(this); }
}

const docKeydownListeners = new Set();

class MockDocument {
  constructor() {
    this.documentElement = new MockElement('html', this);
    this.head = new MockElement('head', this);
    this.body = new MockElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.listeners = new Map();
    this.readyState = 'complete';
  }
  createElement(tag) { return new MockElement(tag, this); }
  createTextNode(txt) { const el = new MockElement('#text', this); el._text = String(txt ?? ''); return el; }
  getElementById(id) { return this.documentElement.querySelector(`#${id}`); }
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  addEventListener(type, fn) {
    if (type === 'keydown') docKeydownListeners.add(fn);
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    if (type === 'keydown') docKeydownListeners.delete(fn);
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev) {
    const event = { ...ev, preventDefault: () => {}, stopPropagation: () => {} };
    const set = this.listeners.get(event.type);
    if (set) for (const fn of Array.from(set)) fn.call(this, event);
    return true;
  }
}

// Strict Fake IndexedDB: genuinely enforces onupgradeneeded + throws NotFoundError if store absent!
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
              const err = new Error(`IDBDatabase: store '${storeName}' not found (missing onupgradeneeded?)`);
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
        };
        req.result = dbApi;
        if (isNew && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
        req.onsuccess?.({ target: req });
      }, 0);
      return req;
    },
  };
}

const doc = new MockDocument();
doc.body.innerHTML = `
  <div id="top-settings-holder"></div>
  <div id="extensionsMenu"></div>
  <div id="chat">
    <div class="mes" mesid="0"><div class="mes_text">开场白：欢迎来到星港酒馆。</div></div>
    <div class="mes" mesid="1"><div class="mes_text">老板：你好，帮我看看状态栏。</div></div>
    <div class="mes" mesid="2"><div class="mes_text">林晚：状态栏加载完成！</div></div>
  </div>
  <textarea id="send_textarea"></textarea>
  <div id="send_but"></div>
`;

const mockWorldbooks = {
  '星港设定集': [
    { uid: 1, comment: '星港背景', key: ['星港'], content: '星港是一座漂浮在近地轨道上的自由港。', disable: false, enabled: true, position: 0, order: 100 },
    { uid: 2, comment: '林晚人设', key: ['林晚'], content: '林晚是星港的机械师，性格冷静嘴硬心软。', disable: false, enabled: true, position: 1, order: 90 },
  ],
};

const mockCharacter = {
  name: '林晚',
  avatar: 'linwan.png',
  description: '星港机械师林晚',
  personality: '冷静、嘴硬心软',
  scenario: '星港维修站',
  first_mes: '开场白：欢迎来到星港酒馆。',
  data: {
    name: '林晚',
    description: '星港机械师林晚',
    personality: '冷静、嘴硬心软',
    scenario: '星港维修站',
    first_mes: '开场白：欢迎来到星港酒馆。',
    alternate_greetings: ['备用开场白1'],
    extensions: {
      world: '星港设定集',
      regex_scripts: [
        { id: 'rx_init_1', scriptName: '旧状态栏美化', findRegex: '/<status>/g', replaceString: '<div>', disabled: false, placement: [2] },
      ],
      tavern_helper: { scripts: [] },
    },
  },
};

const mockChat = [
  { name: '林晚', is_user: false, mes: '开场白：欢迎来到星港酒馆。' },
  { name: '老板', is_user: true, mes: '你好，帮我看看状态栏。' },
  { name: '林晚', is_user: false, mes: '状态栏加载完成！<status>HP:100</status>' },
];

const storageMap = new Map();
const localStorageMock = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => { storageMap.set(k, String(v)); },
  removeItem: (k) => { storageMap.delete(k); },
  key: (i) => Array.from(storageMap.keys())[i] ?? null,
  get length() { return storageMap.size; },
};

const uncaughtErrors = [];
const wbHostStats = { getWorldbook: 0, getWorldbookNames: 0, emit: 0, worldInfoUpdatedEvents: 0, apiWorldInfoGet: 0, settingsGet: 0, writeOpts: [] };
const mockEventSource = {
  _handlers: {},
  on(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
  off(ev, fn) { const arr = this._handlers[ev] || []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
  removeListener(ev, fn) { this.off(ev, fn); },
  emit(ev, ...args) {
    wbHostStats.emit++;
    if (ev === 'worldinfo_updated') wbHostStats.worldInfoUpdatedEvents++;
    for (const fn of (this._handlers[ev] || []).slice()) { try { fn(...args); } catch (err) { uncaughtErrors.push('eventHandler:' + String(err && err.message || err)); } }
  },
};
const sandbox = {
  console: {
    ...console,
    log() {},
    info() {},
    warn() {},
    error: (...args) => uncaughtErrors.push(args.map(String).join(' ')),
  },
  document: doc,
  localStorage: localStorageMock,
  sessionStorage: localStorageMock,
  indexedDB: createStrictIndexedDB(),
  ResizeObserver: SpyResizeObserver,
  MutationObserver: class { observe() {} disconnect() {} },
  fetch: (u, init) => {
    const us = String(u || '');
    if (us.includes('/api/worldinfo/get')) wbHostStats.apiWorldInfoGet++;
    if (us.includes('/api/settings/get')) wbHostStats.settingsGet++;
    return globalThis.fetch(typeof u === "string" && u.startsWith("/") ? `http://127.0.0.1:${port}${u}` : u, init);
  },
  AbortController: globalThis.AbortController,
  AbortSignal: globalThis.AbortSignal,
  TextDecoder: globalThis.TextDecoder,
  TextEncoder: globalThis.TextEncoder,
  ReadableStream: globalThis.ReadableStream,
  Blob: globalThis.Blob,
  structuredClone: globalThis.structuredClone,
  URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
  setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
  innerWidth: 1280,
  innerHeight: 900,
  location: { href: `http://127.0.0.1:${port}/`, origin: `http://127.0.0.1:${port}` },
  navigator: { clipboard: { writeText: async () => {} }, userAgent: 'Mozilla/5.0' },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener() {},
  removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  SillyTavern: {
    getContext() {
      return {
        characterId: 0,
        characters: [mockCharacter],
        chat: mockChat,
        chatId: 'chat_linwan_001',
        name1: '老板',
        name2: '林晚',
        extensionSettings: {
          regex: [
            { id: 'grx_1', scriptName: '全局清理正则', findRegex: '/<think>[\\s\\S]*?<\\/think>/g', replaceString: '', disabled: false, placement: [2] },
          ],
          tavern_helper: { scripts: [] },
        },
        chatCompletionSettings: {
          prompts: [
            { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'You are a roleplay narrator.', enabled: true },
            { identifier: 'nsfw', name: 'Auxiliary Prompt', role: 'system', content: 'Keep immersive prose.', enabled: true },
          ],
          prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'nsfw', enabled: true }] }],
        },
        saveSettingsDebounced() {},
        getRequestHeaders() { return { 'Content-Type': 'application/json' }; },
        eventSource: mockEventSource,
        event_types: { WORLDINFO_UPDATED: 'worldinfo_updated' },
      };
    },
  },
  TavernHelper: {
    getWorldbookNames: () => { wbHostStats.getWorldbookNames++; return Object.keys(mockWorldbooks); },
    getWorldbook: async (name) => { wbHostStats.getWorldbook++; return structuredClone(mockWorldbooks[name] || []); },
    replaceWorldbook: async (name, entries) => { mockWorldbooks[name] = structuredClone(entries); },
    createWorldbook: async (name, entries = []) => { mockWorldbooks[name] = structuredClone(entries); },
    getCharWorldbookNames: () => ({ primary: '星港设定集', additional: [] }),
    getChatMessages: (range) => {
      if (typeof range === 'number') return mockChat[range] ? [{ message_id: range, message: mockChat[range].mes, name: mockChat[range].name, role: mockChat[range].is_user ? 'user' : 'assistant' }] : [];
      return mockChat.map((m, i) => ({ message_id: i, message: m.mes, name: m.name, role: m.is_user ? 'user' : 'assistant' }));
    },
    getLastMessageId: () => mockChat.length - 1,
    getVariables: () => ({ hp: 100, mood: 'calm' }),
    getPresetNames: () => ['默认主预设'],
    getPreset: () => ({
      name: '默认主预设',
      prompts: [{ id: 'main', name: 'Main Prompt', role: 'system', content: 'You are a roleplay narrator.', enabled: true }],
    }),
  },
  EjsTemplate: { evalTemplate: async (t) => t },
};
sandbox.window = sandbox;
sandbox.top = sandbox;
sandbox.parent = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

// Expose internal references only inside test VM memory
const hookTarget = 'host.__trtpWanengDispose = disposeWorkshop;';
assert.ok(SCRIPT_CODE.includes(hookTarget), 'Expected disposeWorkshop hook in bundle');
const TEST_CODE = SCRIPT_CODE.replace(
  hookTarget,
  `${hookTarget}
  window.__MKW_E2E__ = {
    applyCardOperations: typeof applyCardOperations !== 'undefined' ? applyCardOperations : null,
    restoreCharacterFromSnapshot: typeof restoreCharacterFromSnapshot !== 'undefined' ? restoreCharacterFromSnapshot : null,
    saveGlobalSnapshot: typeof saveGlobalSnapshot !== 'undefined' ? saveGlobalSnapshot : null,
    listGlobalSnapshots: typeof listGlobalSnapshots !== 'undefined' ? listGlobalSnapshots : null,
    restoreGlobalSnapshot: typeof restoreGlobalSnapshot !== 'undefined' ? restoreGlobalSnapshot : null,
    deleteGlobalSnapshot: typeof deleteGlobalSnapshot !== 'undefined' ? deleteGlobalSnapshot : null,
    loadConfig: typeof loadConfig !== 'undefined' ? loadConfig : null,
    saveConfig: typeof saveConfig !== 'undefined' ? saveConfig : null,
    getActiveEndpoint: typeof getActiveEndpoint !== 'undefined' ? getActiveEndpoint : null,
    fetchRelayModels: typeof fetchRelayModels !== 'undefined' ? fetchRelayModels : null,
    sendChatCompletion: typeof sendChatCompletion !== 'undefined' ? sendChatCompletion : null,
    MKW_Personas: typeof MKW_Personas !== 'undefined' ? MKW_Personas : null,
    MKW_EventBus: typeof MKW_EventBus !== 'undefined' ? MKW_EventBus : null,
    clearPersonaMemoriesHard: typeof clearPersonaMemoriesHard !== 'undefined' ? clearPersonaMemoriesHard : null,
    exportAllPersonaMemoryBundle: typeof exportAllPersonaMemoryBundle !== 'undefined' ? exportAllPersonaMemoryBundle : null,
    importAllPersonaMemoryBundle: typeof importAllPersonaMemoryBundle !== 'undefined' ? importAllPersonaMemoryBundle : null,
    clearAllPersonaMemoriesHard: typeof clearAllPersonaMemoriesHard !== 'undefined' ? clearAllPersonaMemoriesHard : null,
    saveCardChatSession: typeof saveCardChatSession !== 'undefined' ? saveCardChatSession : null,
    appendPersonaMemory: typeof appendPersonaMemory !== 'undefined' ? appendPersonaMemory : null,
    loadPersonaMemory: typeof loadPersonaMemory !== 'undefined' ? loadPersonaMemory : null,
    stripAiThinkingAndWrappers: typeof stripAiThinkingAndWrappers !== 'undefined' ? stripAiThinkingAndWrappers : null,
    MKW_Updater: typeof MKW_Updater !== 'undefined' ? MKW_Updater : null,
    getEntryPrefs: typeof getEntryPrefs !== 'undefined' ? getEntryPrefs : null,
    setEntryPref: typeof setEntryPref !== 'undefined' ? setEntryPref : null,
    disposeWorkshop: typeof disposeWorkshop !== 'undefined' ? disposeWorkshop : null,
    renderChatLog: typeof renderChatLog !== 'undefined' ? renderChatLog : null,
    syncCardChatSession: typeof syncCardChatSession !== 'undefined' ? syncCardChatSession : null,
    renderTaopiTab: typeof renderTaopiTab !== 'undefined' ? renderTaopiTab : null,
    renderKnowledgeStatus: typeof renderKnowledgeStatus !== 'undefined' ? renderKnowledgeStatus : null,
    renderWorldbookPicker: typeof renderWorldbookPicker !== 'undefined' ? renderWorldbookPicker : null,
    scanAllWorldbooks: typeof scanAllWorldbooks !== 'undefined' ? scanAllWorldbooks : null,
    updateWbBudgetBadge: typeof updateWbBudgetBadge !== 'undefined' ? updateWbBudgetBadge : null,
    refreshAllViews: typeof refreshAllViews !== 'undefined' ? refreshAllViews : null,
    renderExpertCardPicker: typeof renderExpertCardPicker !== 'undefined' ? renderExpertCardPicker : null,
    syncGlobalTaopiBookActivation: typeof syncGlobalTaopiBookActivation !== 'undefined' ? syncGlobalTaopiBookActivation : null,
    loadWorldbookData: typeof loadWorldbookData !== 'undefined' ? loadWorldbookData : null,
    saveWorldbookData: typeof saveWorldbookData !== 'undefined' ? saveWorldbookData : null,
    normalizeGlobalTaopiBookLayout: typeof normalizeGlobalTaopiBookLayout !== 'undefined' ? normalizeGlobalTaopiBookLayout : null,
    normalizeTaopiBookLayout: typeof normalizeTaopiBookLayout !== 'undefined' ? normalizeTaopiBookLayout : null,
    buildInitialTaopiWorldbookData: typeof buildInitialTaopiWorldbookData !== 'undefined' ? buildInitialTaopiWorldbookData : null,
    buildStandardEntry: typeof buildStandardEntry !== 'undefined' ? buildStandardEntry : null,
    toHelperEntries: typeof toHelperEntries !== 'undefined' ? toHelperEntries : null,
    normalizeBookObject: typeof normalizeBookObject !== 'undefined' ? normalizeBookObject : null,
    loadCardChatSession: typeof loadCardChatSession !== 'undefined' ? loadCardChatSession : null,
    loadScopedChatSession: typeof loadScopedChatSession !== 'undefined' ? loadScopedChatSession : null,
    saveScopedChatSession: typeof saveScopedChatSession !== 'undefined' ? saveScopedChatSession : null,
    updateConfig: typeof updateConfig !== 'undefined' ? updateConfig : null,
    getCurrentCharInfo: typeof getCurrentCharInfo !== 'undefined' ? getCurrentCharInfo : null,
    getChatHistory: () => chatHistory,
    setChatHistory: (h) => { chatHistory = Array.isArray(h) ? h : []; },
    getChatSummary: () => chatSummary,
    setChatSummary: (s) => { chatSummary = String(s || ''); },
    getActiveChatCardKey: () => activeChatCardKey,
    isChatSessionLoaded: () => chatSessionLoaded,
    renderWorkReplyMarkdown: typeof renderWorkReplyMarkdown !== 'undefined' ? renderWorkReplyMarkdown : null,
    cleanAssistantDisplayText: typeof cleanAssistantDisplayText !== 'undefined' ? cleanAssistantDisplayText : null,
    applyOperationsWithSnapshot: typeof applyOperationsWithSnapshot !== 'undefined' ? applyOperationsWithSnapshot : null,
    rollbackSnapshot: typeof rollbackSnapshot !== 'undefined' ? rollbackSnapshot : null,
    saveRollbackSnapshot: typeof saveRollbackSnapshot !== 'undefined' ? saveRollbackSnapshot : null,
    listRollbackSnapshots: typeof listRollbackSnapshots !== 'undefined' ? listRollbackSnapshots : null,
    estimateAttachmentTokens: typeof estimateAttachmentTokens !== 'undefined' ? estimateAttachmentTokens : null,
    getWbEntriesCache: () => wbEntriesCache,
    getScannedBooks: () => scannedBookNames,
    getExpandedBooks: () => Array.from(expandedBooks),
    getCfg: () => cfg,
    setCfg: (c) => { cfg = c; },
    invalidateWorldbookCache: typeof invalidateWorldbookCache !== 'undefined' ? invalidateWorldbookCache : null,
    buildWbChatMsgHtml: typeof buildWbChatMsgHtml !== 'undefined' ? buildWbChatMsgHtml : null,
    formatAssistantReplyHtml: typeof formatAssistantReplyHtml !== 'undefined' ? formatAssistantReplyHtml : null,
    runChatTurn: typeof runChatTurn !== 'undefined' ? runChatTurn : null,
    collectFullContext: typeof collectFullContext !== 'undefined' ? collectFullContext : null,
    getApiDiagLogs: typeof getApiDiagLogs !== 'undefined' ? getApiDiagLogs : null,
    MKW_PresetManager: typeof MKW_PresetManager !== 'undefined' ? MKW_PresetManager : null,
    MKW_PresetStudioUi: typeof MKW_PresetStudioUi !== 'undefined' ? MKW_PresetStudioUi : null,
    MKW_PresetAi: typeof MKW_PresetAi !== 'undefined' ? MKW_PresetAi : null,
    MKW_AutoDiag: typeof MKW_AutoDiag !== 'undefined' ? MKW_AutoDiag : null,
    executeJointApply: typeof executeJointApply !== 'undefined' ? executeJointApply : null,
    revertMessageDirectly: typeof revertMessageDirectly !== 'undefined' ? revertMessageDirectly : null,
    getWbPostApplyDirty: () => _wbPostApplyDirty,
    setCurrentAbortCtrlForTest: (v) => { currentAbortCtrl = v; },
    getCurrentAbortCtrlForTest: () => currentAbortCtrl,
  };`
);

const vmCtx = vm.createContext(sandbox);
vm.runInContext(TEST_CODE, vmCtx, { filename: path.basename(BUNDLE_JSON_PATH) });
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));


// ===================== zz-big-audit: 大规模/长期使用场景测试 =====================
await tick(300);
const api0 = sandbox.__MKW_E2E__;
const metrics = [];
function rec(name, obj) { metrics.push({ name, ...obj }); console.log('[BIG] ' + name + ' ' + JSON.stringify(obj)); }
const tnow = () => performance.now();
function countNodes(root) { let n = 0; const walk = (el) => { for (const c of el.children || []) { n++; walk(c); } }; walk(root); return n; }
async function waitUntil(fn, timeoutMs = 6000, step = 25) {
  const t0 = tnow();
  while (tnow() - t0 < timeoutMs) {
    try { const v = fn(); if (v) return v; } catch {}
    await tick(step);
  }
  return null;
}
const FENCE = String.fromCharCode(96).repeat(3);
// 补上 mock DOM 缺失的 DocumentFragment / prepend / fragment-aware after（真实浏览器均具备）
if (!doc.createDocumentFragment) {
  doc.createDocumentFragment = function () { const f = new MockElement('#DOCUMENT-FRAGMENT', this); f.nodeType = 11; return f; };
}
if (!MockElement.prototype.prepend) {
  MockElement.prototype.prepend = function (...nodes) {
    const flat = [];
    for (const n of nodes) {
      if (!n) continue;
      if (n.nodeType === 11 || n.tagName === '#DOCUMENT-FRAGMENT') {
        const kids = [...(n.children || [])];
        if (Array.isArray(n.children)) n.children.length = 0;
        for (const k of kids) { k.parentNode = null; flat.push(k); }
      } else { if (n.parentNode && n.parentNode.removeChild) n.parentNode.removeChild(n); flat.push(n); }
    }
    for (let i = flat.length - 1; i >= 0; i--) this.insertBefore(flat[i], this.children[0] || null);
  };
}
MockElement.prototype.after = function (...nodes) {
  if (!this.parentNode) return;
  const parent = this.parentNode;
  const idx = parent.children.indexOf(this);
  if (idx < 0) return;
  const flat = [];
  for (const n of nodes) {
    if (!n || n === this) continue;
    if (n.nodeType === 11 || n.tagName === '#DOCUMENT-FRAGMENT') {
      const kids = [...(n.children || [])];
      if (Array.isArray(n.children)) n.children.length = 0;
      for (const k of kids) { if (k && k !== this) { k.parentNode = parent; flat.push(k); } }
      continue;
    }
    if (n.parentNode && n.parentNode.removeChild) n.parentNode.removeChild(n);
    flat.push(n);
  }
  for (const k of flat) k.parentNode = parent;
  parent.children.splice(idx + 1, 0, ...flat);
};

// ---------- 准备大规模模拟数据 ----------
const MAIN_BOOK = '星港设定集';
const GLOBAL_TAOPI = '幕后工坊_通用套皮资料库';
function makeWorldbookEntries(n, contentLen) {
  const base = '这是一条用于长期使用测试的世界书设定内容，包含人物背景、地点描写、剧情线索与行为规则，供角色扮演时参考。';
  const arr = [];
  for (let i = 1; i <= n; i++) {
    let content = '';
    while (content.length < contentLen) content += base + i + '。';
    arr.push({ uid: i, comment: '条目' + i, key: ['关键词' + i], keysecondary: [], content: content.slice(0, contentLen), disable: i % 7 === 0, enabled: i % 7 !== 0, constant: i % 10 === 0, selective: i % 10 !== 0, order: 100 + i, position: 1, probability: 100 });
  }
  return arr;
}
function makeStChat(n) {
  const arr = [];
  for (let i = 0; i < n; i++) {
    const isUser = i % 2 === 1;
    arr.push({ name: isUser ? '老板' : '林晚', is_user: isUser, mes: (isUser ? '这是第' + Math.floor(i / 2 + 1) + '楼玩家的对话：请继续推进今天的剧情，顺便看看状态栏。' : '这是第' + Math.floor(i / 2 + 1) + '楼角色回复：夜色渐深，星港的霓虹在雨幕里晕开，我把刚才的设定细节整理好放在桌上了。'.repeat(2)) + ' 第' + i + '楼' });
  }
  return arr;
}
function makeOpsMsg(level, idx) {
  const opContent = '<div class="status-bar"><span>HP: ' + (100 - (idx % 50)) + '</span><div class="panel">状态栏美化内容</div></div>' + '状态栏正文'.repeat(40);
  const operations = [{ action: 'update', book: MAIN_BOOK, uid: (idx % 1000) + 1, comment: '条目' + ((idx % 1000) + 1), key: ['关键词' + ((idx % 1000) + 1)], content: opContent, position: 1, order: 2000 }];
  const jsonBlock = JSON.stringify({ summary: '更新世界书条目设定 ' + idx, operations }, null, 2);
  return { content: '已帮你更新对应条目，下面是本次改动说明：\n' + '分析：这条设定主要影响角色在夜间场景的行为，需要保持与主世界书一致。\n'.repeat(2) + '\n' + FENCE + 'json\n' + jsonBlock + '\n' + FENCE, operations };
}
function makeDeptMsgs(n, opts) {
  opts = opts || {};
  const arr = [];
  const baseTs = 1790000000000;
  for (let i = 0; i < n; i++) {
    const isUser = i % 2 === 0;
    let content;
    if (isUser) content = '第' + Math.floor(i / 2 + 1) + '轮：帮我把这个角色卡的世界书再润色一下，保持原有风格，别改设定数量。';
    else content = '收到，第' + Math.floor(i / 2 + 1) + '轮处理完成：我把相关条目做了语气统一和细节补充，主要改动在人物互动描写和场景衔接部分。' + '这里再补充一些说明文字让消息长度更接近真实使用中的回复。'.repeat(3);
    const m = { id: (opts.prefix || 'm') + i, role: isUser ? 'user' : 'assistant', content, timestamp: baseTs + i * 60000, ts: baseTs + i * 60000 };
    if (!isUser) {
      m.routeKind = opts.routeKind || 'work';
      m._isPureChat = false;
      m.speaker = { mode: 'persona', id: 'W1', name: '苏砚', nickname: '苏砚', dept: 'chat', badge: '✨ 苏砚 · 策划' };
    }
    if (opts.withOps && !isUser && i % 30 === 29) {
      const om = makeOpsMsg(1, i);
      m.content = om.content;
      m.parsedOps = { summary: '更新世界书条目设定 ' + i, operations: om.operations };
    }
    arr.push(m);
  }
  return arr;
}

mockWorldbooks[MAIN_BOOK] = makeWorldbookEntries(1000, 420);
for (let b = 1; b <= 12; b++) {
  mockWorldbooks['辅助设定' + b] = makeWorldbookEntries(20 + b, 180);
}
mockChat.splice(0, mockChat.length, ...makeStChat(1000));
mockCharacter.description = ('林晚是一名在星港维修站工作的机械师，性格冷静嘴硬心软。' + '她熟悉港区每一条管线与每一颗螺丝，也记得每个常客的习惯。').repeat(20);
mockCharacter.data.description = mockCharacter.description;
mockCharacter.data.scenario = ('故事发生在近地轨道自由港「星港」的雨夜，港口即将举行百年庆典。' + '维修站里堆满待修设备，窗外霓虹穿过雨幕。').repeat(10);
mockCharacter.data.personality = ('慢热、务实、嘴上嫌弃但总会帮忙；对生病和受伤的人格外心软。').repeat(8);
const greets = ['备用开场白1：星港的雨下了一整夜。'.repeat(5)];
for (let g = 2; g <= 6; g++) greets.push(('备用开场白' + g + '：' + '港区广播响起，提醒所有住户回到舱室。').repeat(6));
mockCharacter.data.alternate_greetings = greets;
const rxs = mockCharacter.data.extensions.regex_scripts;
for (let r = 0; r < 20; r++) {
  rxs.push({ id: 'rx_big_' + r, scriptName: '美化脚本' + r, findRegex: '/<status' + r + '>/g', replaceString: '<div class="status" style="color:#fff">' + '状态栏替换内容'.repeat(10) + '</div>', disabled: r % 3 === 0, placement: [2] });
}
mockCharacter.data.extensions.tavern_helper = { scripts: [
  { name: '角色脚本1', enabled: true, id: 'sc1', content: '// 状态栏脚本\n' + 'console.log("status render");\n'.repeat(30) },
  { name: '角色脚本2', enabled: true, id: 'sc2', content: '// 渲染脚本\n' + 'document.querySelectorAll(".status").forEach(() => {});\n'.repeat(20) },
  { name: '角色脚本3', enabled: false, id: 'sc3', content: '// 备用脚本\n' + 'const x = "测试";\n'.repeat(20) },
] };

{
  const init = api0.buildInitialTaopiWorldbookData().entries;
  const map = { ...init };
  let uid = 3;
  const add = (comment, content, disable) => {
    map[String(uid)] = { ...api0.buildStandardEntry(uid, { comment, key: ['k' + uid], content }, { enforceGreenLight: false }), uid, displayIndex: uid, order: 2000, position: 1, disable: Boolean(disable), constant: false, selective: true };
    uid++;
  };
  for (let u = 0; u < 5; u++) add(u === 0 ? 'user_主角' : 'user_配角' + u, '{{user}} 的套皮描述'.repeat(8), false);
  for (let i = 0; i < 100; i++) add('[林晚] 同人角色' + i, ('外貌：黑发、金色瞳孔，穿着工装外套。\n服装：维修站制服，袖口磨损。').repeat(6), i % 8 === 0);
  for (let i = 0; i < 180; i++) add('[旧角色卡名] 同人角色' + i, ('其他卡套皮描述，平时处于休眠状态。').repeat(6), true);
  mockWorldbooks[GLOBAL_TAOPI] = api0.toHelperEntries(map);
  rec('taopiBookSetup', { totalEntries: Object.keys(map).length, helperEntries: mockWorldbooks[GLOBAL_TAOPI].length, bookBytes: JSON.stringify(mockWorldbooks[GLOBAL_TAOPI]).length });
}

const wbWriteLog = [];
sandbox.TavernHelper.createOrReplaceWorldbook = async (name, entries, opts) => { wbWriteLog.push({ api: 'createOrReplaceWorldbook', name, entries: Array.isArray(entries) ? entries.length : 0, opts: opts || null }); wbHostStats.writeOpts.push(opts || null); mockWorldbooks[name] = structuredClone(entries); };
sandbox.TavernHelper.replaceWorldbook = async (name, entries) => { wbWriteLog.push({ api: 'replaceWorldbook', name, entries: Array.isArray(entries) ? entries.length : 0 }); mockWorldbooks[name] = structuredClone(entries); };

const cfgSetup = api0.loadConfig();
cfgSetup.apiMode = 'custom';
cfgSetup.activeEndpointId = 'ep_local';
cfgSetup.endpoints = [{ id: 'ep_local', name: '本地测试', baseUrl: BASE_URL, apiKey: 'test', model: 'gpt-4o-mini', models: ['gpt-4o-mini'], temperature: 1, maxTokens: 2048, stream: false, sendTemperature: false, supportsVision: true }];
api0.saveConfig(cfgSetup);
{ try { const c = api0.getCfg(); if (c) { c.apiMode = 'custom'; c.activeEndpointId = 'ep_local'; c.endpoints = cfgSetup.endpoints; } } catch {} }
rec('cfgSetup', { endpoint: cfgSetup.endpoints[0].baseUrl });

const presetBig = makeDeptMsgs(150, { prefix: 'ps', routeKind: 'work' });
{
  const opMsg = presetBig[presetBig.length - 1];
  opMsg.validWbOps = [{ action: 'update', book: MAIN_BOOK, uid: 5, comment: '条目5', key: ['关键词5'], content: '统筹页局部更新测试内容' + Date.now(), reason: '测试局部更新', _selected: true }];
  opMsg.parsed = { summary: '统筹页局部更新测试' };
  opMsg.routeKind = 'work';
}
await api0.saveScopedChatSession('preset_chat', '__global__', presetBig, '这是一段较早的统筹工作备忘摘要。');
const presetStored = await api0.loadScopedChatSession('preset_chat', '__global__');
rec('presetStorageCap', { seeded: presetBig.length, storedAfterSave: (presetStored.history || []).length, archivedAfterSave: (presetStored.archivedHistory || []).length, summary: presetStored.summary });

const cardBig = makeDeptMsgs(150, { prefix: 'wb', routeKind: 'work', withOps: true });
await api0.saveCardChatSession('linwan.png', cardBig, '较早的策划工作摘要。');
const cardStored = await api0.loadCardChatSession('linwan.png');
{
  const archHist = makeDeptMsgs(150, { prefix: 'ar', routeKind: 'work' });
  await api0.saveScopedChatSession('archive_test', 'k', archHist, '归档测试');
  const ar1 = await api0.loadScopedChatSession('archive_test', 'k');
  await api0.saveScopedChatSession('archive_test', 'k', ar1.history, '归档测试');
  const ar2 = await api0.loadScopedChatSession('archive_test', 'k');
  await api0.saveScopedChatSession('archive_test', 'k', [...ar1.history, { id: 'ar_new', role: 'user', timestamp: Date.now(), content: '新消息' }], '归档测试');
  const ar3 = await api0.loadScopedChatSession('archive_test', 'k');
  let lsFallbackLen = -1;
  try { const rawLs = localStorageMock.getItem('st_moka_scoped_archive_test_v1::k'); if (rawLs) lsFallbackLen = (JSON.parse(rawLs).history || []).length; } catch {}
  rec('storageArchive', { firstStored: (ar1.history || []).length, firstArchived: (ar1.archivedHistory || []).length, afterNoDropArchived: (ar2.archivedHistory || []).length, afterOneDropArchived: (ar3.archivedHistory || []).length, archivedOldestId: ar1.archivedHistory?.[0]?.id || '', lsFallbackLen });
}
rec('cardStorageCap', { seeded: cardBig.length, storedAfterSave: (cardStored.history || []).length, archivedAfterSave: (cardStored.archivedHistory || []).length, summary: cardStored.summary });

await runCheck('B01: 大规模数据下打开弹窗/统筹页不崩溃', async () => {
  const menu = await waitUntil(() => doc.querySelector('#trtp_wn_ext_menu_item'), 3000);
  assert.ok(menu, 'menu item missing');
  const t0 = tnow();
  menu.click();
  const presetReady = await waitUntil(() => doc.querySelector('#trtp_wn_modal') && doc.querySelector('#mkw_ps_tok_bar'), 8000);
  const openMs = tnow() - t0;
  assert.ok(presetReady, 'modal/preset tab not ready');
  const modal = doc.querySelector('#trtp_wn_modal');
  const tChat = tnow();
  const presetChatReady = await waitUntil(() => { const cb = doc.querySelector('#trtp_wn_modal #mkw_ps_chat'); return cb && (cb.querySelectorAll('.tr-msg').length > 0 || modal.querySelector('#mkw_ps_load_more_btn')); }, 5000);
  rec('B01_openModal_preset', { openMs: Math.round(openMs), presetChatWaitMs: Math.round(tnow() - tChat), presetChatReady: Boolean(presetChatReady), presetChatMsgs: doc.querySelector('#trtp_wn_modal #mkw_ps_chat') ? doc.querySelector('#trtp_wn_modal #mkw_ps_chat').querySelectorAll('.tr-msg').length : -1, modalNodes: countNodes(modal), presetNodes: countNodes(modal.querySelector('#mkw_preset_mount') || modal), htmlBytes: (modal.innerHTML || '').length, errs: uncaughtErrors.length });
  assert.ok(uncaughtErrors.length === 0, 'uncaught errors: ' + JSON.stringify(uncaughtErrors.slice(0, 2)));
});

await runCheck('B02: 统筹页 120 条历史聊天记录渲染 + 加载更早消息逐页耗时', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  const freshChat = () => doc.querySelector('#trtp_wn_modal #mkw_ps_chat');
  assert.ok(freshChat(), 'preset chat box missing');
  const msgCount = () => { const cb = freshChat(); return cb ? cb.querySelectorAll('.tr-msg').length : -1; };
  const loadMore = () => doc.querySelector('#trtp_wn_modal #mkw_ps_load_more_btn');
  rec('B02_initial', { renderedMsgs: msgCount(), nodes: countNodes(freshChat()), hasLoadMore: Boolean(loadMore()), htmlBytes: (freshChat().innerHTML || '').length });
  let page = 1;
  const times = [];
  while (loadMore() && page <= 5) {
    const t0 = tnow();
    loadMore().click();
    await tick(30);
    times.push(Math.round(tnow() - t0));
    page++;
    rec('B02_loadMore_' + page, { renderedMsgs: msgCount(), nodes: countNodes(freshChat()), htmlBytes: (freshChat().innerHTML || '').length, ms: times[times.length - 1] });
    if (!loadMore()) break;
  }
  rec('B02_total', { loadMoreTimesMs: times, finalMsgs: msgCount() });
});

await runCheck('B03: 选角页大资料库同步耗时 & 是否每次重写', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  const taopiBtn = modal.querySelector('.tr-tab[data-tab="taopi"]');
  assert.ok(taopiBtn, 'taopi tab missing');
  const writesBefore = wbWriteLog.length;
  const t0 = tnow();
  taopiBtn.click();
  const ready = await waitUntil(() => {
    const box = doc.querySelector('#trtp_wn_modal #tr_tp_status_box');
    return box && box.textContent && box.textContent.includes('林晚');
  }, 12000);
  const firstOpenMs = tnow() - t0;
  assert.ok(ready, 'taopi status not ready');
  rec('B03_firstOpen', { ms: Math.round(firstOpenMs), wbWrites: wbWriteLog.length - writesBefore, taopiNodes: countNodes(doc.querySelector('#trtp_wn_modal')), errs: uncaughtErrors.length });
  const w1 = wbWriteLog.length;
  const api = sandbox.__MKW_E2E__;
  let t1 = tnow();
  let stats1 = null;
  try { stats1 = await api.syncGlobalTaopiBookActivation(true); } catch (e) { stats1 = { error: String(e && e.message || e) }; }
  const ms1 = tnow() - t1;
  const w2 = wbWriteLog.length;
  let t2 = tnow();
  let stats2 = null;
  try { stats2 = await api.syncGlobalTaopiBookActivation(true); } catch (e) { stats2 = { error: String(e && e.message || e) }; }
  const ms2 = tnow() - t2;
  rec('B03_syncAfterOpen', { firstForceMs: Math.round(ms1), writesFirst: w2 - w1, secondForceMs: Math.round(ms2), writesSecond: wbWriteLog.length - w2, stats1, stats2 });
  const rescan = doc.querySelector('#trtp_wn_modal #tr_tp_rescan_btn');
  if (rescan) {
    const w3 = wbWriteLog.length;
    const t3 = tnow();
    rescan.click();
    await tick(500);
    rec('B03_rescanBtn', { ms: Math.round(tnow() - t3), writes: wbWriteLog.length - w3 });
  }
});

await runCheck('B04: 策划页 1000 条历史渲染与加载更早消息', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  const chatBtn = modal.querySelector('.tr-tab[data-tab="chat"]');
  assert.ok(chatBtn, 'chat tab missing');
  const t0 = tnow();
  chatBtn.click();
  const ready = await waitUntil(() => {
    const box = doc.querySelector('#trtp_wn_modal #tr_chat_log');
    return box && box.querySelectorAll('.tr-msg').length > 0;
  }, 10000);
  const openMs = tnow() - t0;
  assert.ok(ready, 'chat log not ready');
  const api = sandbox.__MKW_E2E__;
  rec('B04_openChat', { ms: Math.round(openMs), histLen: api.getChatHistory().length, renderedMsgs: doc.querySelector('#trtp_wn_modal #tr_chat_log').querySelectorAll('.tr-msg').length, nodes: countNodes(doc.querySelector('#trtp_wn_modal')), errs: uncaughtErrors.length });

  const bigHist = makeDeptMsgs(1000, { prefix: 'bh', routeKind: 'work', withOps: true });
  api.setChatHistory(bigHist);
  api.setChatSummary('较早的策划工作归档摘要。');
  const box = doc.querySelector('#trtp_wn_modal #tr_chat_log');
  const t1 = tnow();
  api.renderChatLog(doc.querySelector('#trtp_wn_modal'));
  const render30Ms = tnow() - t1;
  rec('B04_render1000_last30', {
    ms: Math.round(render30Ms),
    renderedMsgs: box.querySelectorAll('.tr-msg').length,
    chatLogNodes: countNodes(box),
    iframes: box.querySelectorAll('iframe').length,
    jsonFolds: box.querySelectorAll('.tr-json-fold').length,
    htmlBytes: (box.innerHTML || '').length,
    hasLoadMore: Boolean(doc.querySelector('#trtp_wn_modal #tr_wb_load_more_btn')),
  });

  const pageTimes = [];
  let iterations = 0;
  while (doc.querySelector('#trtp_wn_modal #tr_wb_load_more_btn') && iterations < 6) {
    const btn = doc.querySelector('#trtp_wn_modal #tr_wb_load_more_btn');
    const tp = tnow();
    btn.click();
    await tick(40);
    iterations++;
    pageTimes.push(Math.round(tnow() - tp));
    rec('B04_loadMore_page' + (iterations + 1), { renderedMsgs: box.querySelectorAll('.tr-msg').length, nodes: countNodes(box), iframes: box.querySelectorAll('iframe').length, htmlBytes: (box.innerHTML || '').length, ms: pageTimes[pageTimes.length - 1] });
  }
  rec('B04_loadMore_total', { timesMs: pageTimes, finalMsgs: box.querySelectorAll('.tr-msg').length });
  // 模拟长历史下每次状态变化导致的全量重绘（发送中 busy 变化会把全部已加载消息重建成 innerHTML）
  const tR = tnow();
  api.renderChatLog(doc.querySelector('#trtp_wn_modal'));
  const rerenderMs = tnow() - tR;
  const rbox = doc.querySelector('#trtp_wn_modal #tr_chat_log');
  rec('B04_fullRerenderAtLongHistory', { ms: Math.round(rerenderMs), renderedMsgs: rbox.querySelectorAll('.tr-msg').length, nodes: countNodes(rbox) });

  const t2 = tnow();
  api.updateWbBudgetBadge(doc.querySelector('#trtp_wn_modal'));
  rec('B04_budgetBadgeMs', { ms: Math.round(tnow() - t2) });
});

await runCheck('B05: 1000 条世界书应用 1 条 update + 快照体积 + 回滚', async () => {
  const api = sandbox.__MKW_E2E__;
  const origEntry = (await api.loadWorldbookData(MAIN_BOOK, true)).entries['5'];
  assert.ok(origEntry, 'entry 5 missing');
  const newContent = '这是更新后的正文内容：' + '新的设定细节需要同步到角色卡世界书里。'.repeat(30);
  const op = { book: MAIN_BOOK, action: 'update', uid: 5, comment: '条目5', key: ['关键词5'], content: newContent };
  wbHostStats.getWorldbook = 0; wbHostStats.getWorldbookNames = 0; wbHostStats.emit = 0; wbHostStats.worldInfoUpdatedEvents = 0;
  wbHostStats.apiWorldInfoGet = 0; wbHostStats.settingsGet = 0; wbHostStats.writeOpts.length = 0;
  const t0 = tnow();
  let res;
  try { res = await api.applyOperationsWithSnapshot([op], {}, '大世界书更新测试'); } catch (e) { throw new Error('apply failed: ' + (e && e.stack || e)); }
  const applyMs = tnow() - t0;
  const applyHostCalls = {
    getWorldbook: wbHostStats.getWorldbook,
    getWorldbookNames: wbHostStats.getWorldbookNames,
    apiWorldInfoGet: wbHostStats.apiWorldInfoGet,
    settingsGet: wbHostStats.settingsGet,
    manualEvents: wbHostStats.emit,
    writeOpts: wbHostStats.writeOpts.slice(),
  };
  const snap = res && res.snapshot;
  const delta = snap && snap.deltas ? snap.deltas[MAIN_BOOK] : null;
  const modifiedCount = delta && delta.modified ? Object.keys(delta.modified).length : 0;
  const createdCount = delta && delta.createdUids ? delta.createdUids.length : 0;
  const snapBytes = snap ? JSON.stringify(snap).length : 0;
  rec('B05_apply', { applyMs: Math.round(applyMs), stats: res && res.stats, modifiedCount, createdCount, snapBytes, wbWrites: wbWriteLog.length, totalEntriesNow: mockWorldbooks[MAIN_BOOK].length, writtenBooks: res && res.writtenBooks ? Object.keys(res.writtenBooks) : null, hostManaged: res && res.writeHostManaged, applyHostCalls });
  const readBeforeCacheHit = wbHostStats.getWorldbook;
  const cachedAfterApply = await api.loadWorldbookData(MAIN_BOOK);
  const cacheHitReads = wbHostStats.getWorldbook - readBeforeCacheHit;
  rec('B05_cacheAfterWrite', { cacheHitReads, cachedEntryMatches: Boolean(cachedAfterApply?.entries?.['5']?.content === newContent), manualEventsAfterApply: wbHostStats.emit, writeRenderOpts: applyHostCalls.writeOpts.map((o) => o && o.render) });
  const after = (await api.loadWorldbookData(MAIN_BOOK, true)).entries['5'];
  assert.ok(after && after.content === newContent, 'entry 5 not updated in worldbook');
  assert.equal(modifiedCount, 1, 'snapshot should only hold the modified entry (delta), got ' + modifiedCount);
  const t1 = tnow();
  await api.rollbackSnapshot(snap);
  const rollbackMs = tnow() - t1;
  const restored = (await api.loadWorldbookData(MAIN_BOOK, true)).entries['5'];
  rec('B05_rollback', { rollbackMs: Math.round(rollbackMs), restoredContentMatches: Boolean(restored && restored.content === origEntry.content), totalEntriesNow: mockWorldbooks[MAIN_BOOK].length });
  assert.ok(restored && restored.content === origEntry.content, 'rollback did not restore entry content');
  // 外部插件写入后宿主广播 WORLDINFO_UPDATED(name, data)：缓存应直接更新，下一次读取无需整书重读
  {
    const target = mockWorldbooks[MAIN_BOOK].find((e) => Number(e.uid) === 5) || mockWorldbooks[MAIN_BOOK][0];
    target.content = '外部插件更新后的内容EVENT_SYNC';
    const entriesMap = {};
    for (const ent of mockWorldbooks[MAIN_BOOK]) entriesMap[String(ent.uid)] = { ...ent, key: Array.isArray(ent.key) ? ent.key.slice() : [], keysecondary: Array.isArray(ent.keysecondary) ? ent.keysecondary.slice() : [] };
    mockEventSource.emit('worldinfo_updated', MAIN_BOOK, { entries: entriesMap });
    const evReadsBefore = wbHostStats.getWorldbook;
    const evData = await api.loadWorldbookData(MAIN_BOOK);
    rec('B05_eventCacheSync', { eventReads: wbHostStats.getWorldbook - evReadsBefore, contentSynced: Boolean(evData?.entries?.['5']?.content === '外部插件更新后的内容EVENT_SYNC'), worldEvents: wbHostStats.worldInfoUpdatedEvents });
    assert.equal(evData?.entries?.['5']?.content, '外部插件更新后的内容EVENT_SYNC', 'event sync cache content mismatch');
    assert.equal(wbHostStats.getWorldbook - evReadsBefore, 0, 'event sync should not trigger full read');
  }
});

await runCheck('B06: 展开 1000 条世界书条目树及重渲染耗时', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  const api = sandbox.__MKW_E2E__;
  api.scanAllWorldbooks(modal, false);
  await tick(300);
  const expBtn = await waitUntil(() => modal.querySelector('.tr-wb-exp-btn[data-book="' + MAIN_BOOK + '"]'), 3000);
  assert.ok(expBtn, 'expand button missing');
  const t0 = tnow();
  expBtn.click();
  const wbList = modal.querySelector('#tr_wb_list');
  const rowsReady = await waitUntil(() => modal.querySelectorAll('#tr_wb_list .tr-wb-entry-row').length >= 1, 5000);
  const expandMs = tnow() - t0;
  assert.ok(rowsReady, 'worldbook rows did not render');
  const initialRows = wbList.querySelectorAll('.tr-wb-entry-row').length;
  const tBudget = tnow();
  api.updateWbBudgetBadge(modal);
  const initialBudgetMs = Math.round(tnow() - tBudget);
  rec('B06_expand', { ms: Math.round(expandMs), rows: initialRows, totalEntries: 1000, nodes: countNodes(wbList), htmlBytes: (wbList.innerHTML || '').length, expandedBooks: api.getExpandedBooks(), budgetMs: initialBudgetMs });
  const scrollTimes = [];
  let scrollGuard = 0;
  while (wbList.querySelectorAll('.tr-wb-entry-row').length < 1000 && scrollGuard < 12) {
    const prevRows = wbList.querySelectorAll('.tr-wb-entry-row').length;
    const ts = tnow();
    wbList.scrollTop = 10000;
    wbList.dispatchEvent('scroll');
    const grew = await waitUntil(() => wbList.querySelectorAll('.tr-wb-entry-row').length > prevRows, 1500);
    scrollTimes.push(Math.round(tnow() - ts));
    if (!grew) break;
    scrollGuard++;
  }
  const finalRows = wbList.querySelectorAll('.tr-wb-entry-row').length;
  rec('B06_lazyLoad', { scrollTimesMs: scrollTimes, rows: finalRows, nodes: countNodes(wbList), htmlBytes: (wbList.innerHTML || '').length });
  assert.ok(finalRows >= 1000, 'lazy-loaded worldbook rows did not reach 1000, got ' + finalRows);
  const times = [];
  for (let k = 0; k < 3; k++) {
    const t = tnow();
    api.renderWorldbookPicker(modal);
    times.push(Math.round(tnow() - t));
  }
  rec('B06_rerenderPicker', { timesMs: times, nodes: countNodes(modal.querySelector('#tr_wb_list')) });
  const tabTaopi = modal.querySelector('.tr-tab[data-tab="taopi"]');
  const tabChat = modal.querySelector('.tr-tab[data-tab="chat"]');
  tabTaopi.click(); await tick(300);
  const tBack = tnow();
  const wbWritesBefore = wbWriteLog.length;
  tabChat.click();
  await tick(500);
  rec('B06_tabSwitchBack', { ms: Math.round(tnow() - tBack), wbWrites: wbWriteLog.length - wbWritesBefore, expandedStill: api.getExpandedBooks(), nodes: countNodes(modal) });
});

await runCheck('B07: 千楼主卡 + 1000 条世界书下策划发送一轮', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  let t0 = tnow();
  let ctx = null;
  try { ctx = await api.collectFullContext({ ...api.getCfg(), workMode: 'card_mod', cardModSubMode: 'expert' }); } catch (e) { throw new Error('collectFullContext failed: ' + (e && e.message || e)); }
  const ctxMs = tnow() - t0;
  assert.ok(ctx && typeof ctx.text === 'string' && ctx.text.length === ctx.totalChars && ctx.text.length > 400000, 'collectFullContext prompt text must be preserved');
  assert.equal(Object.prototype.propertyIsEnumerable.call(ctx, 'text'), false, 'huge prompt text should stay non-enumerable metadata');
  let ctxTextLen = 0;
  try { ctxTextLen = JSON.stringify(ctx).length; } catch {}
  const ctxParts = {}; try { for (const k of Object.keys(ctx || {})) { try { ctxParts[k] = JSON.stringify(ctx[k]).length; } catch { ctxParts[k] = -1; } } } catch {}
  rec('B07_collectContext', { ms: Math.round(ctxMs), jsonChars: ctxTextLen, targetBook: ctx && ctx.targetBook, parts: ctxParts, errs: uncaughtErrors.length });

  const histBefore = api.getChatHistory().length;
  t0 = tnow();
  try { await api.runChatTurn(modal, '帮我检查一下世界书里的设定条目有没有前后矛盾。'); } catch (e) { rec('B07_sendError', { error: String(e && e.stack || e).slice(0, 400) }); throw e; }
  const sendMs = tnow() - t0;
  const histAfter = api.getChatHistory().length;
  rec('B07_runChatTurn', { ms: Math.round(sendMs), histBefore, histAfter, renderedMsgs: modal.querySelector('#tr_chat_log').querySelectorAll('.tr-msg').length, nodes: countNodes(modal), aiLogs: api.getApiDiagLogs().length, errs: uncaughtErrors.length });
  assert.ok(histAfter >= histBefore + 1, 'chat turn did not append messages');
  assert.ok(uncaughtErrors.length === 0, 'uncaught errors after send: ' + JSON.stringify(uncaughtErrors.slice(0, 3)));
});

await runCheck('B08: 关键文本函数微基准', async () => {
  const api = sandbox.__MKW_E2E__;
  const t = '这是一条世界书设定内容，包含人物背景、地点描写、剧情线索与行为规则。'.repeat(200);
  const big = t.repeat(40);
  const t0 = tnow();
  const tok = api.estimateAttachmentTokens(big);
  const tokMs = tnow() - t0;
  const t1 = tnow();
  const html = api.renderWorkReplyMarkdown('## 标题\n\n' + t + '\n\n- 列表一\n- 列表二', (s) => String(s));
  const mdMs = tnow() - t1;
  const t2 = tnow();
  const html2 = api.renderWorkReplyMarkdown('## 标题\n\n' + t + '\n\n- 列表一\n- 列表二', (s) => String(s));
  const mdCacheMs = tnow() - t2;
  const opsReply = JSON.stringify({ summary: 'x', operations: [{ action: 'update', book: MAIN_BOOK, uid: 1, content: '新设定'.repeat(100) }] }, null, 2);
  const raw = '说明文字'.repeat(50) + '\n' + FENCE + 'json\n' + opsReply + '\n' + FENCE;
  const t3 = tnow();
  let clean = null;
  try { clean = api.cleanAssistantDisplayText(raw, (o) => Boolean(o && Array.isArray(o.operations))); } catch (e) {}
  const cleanMs = tnow() - t3;
  rec('B08_micro', { bigChars: big.length, estimateTokens: tok, tokMs: Math.round(tokMs * 10) / 10, mdMs: Math.round(mdMs * 10) / 10, mdCacheMs: Math.round(mdCacheMs * 100) / 100, mdOutChars: html.length, mdCacheSame: html === html2, cleanMs: Math.round(cleanMs * 10) / 10, cleanJsonBlocks: clean && clean.jsonBlocks ? clean.jsonBlocks.length : null });
});

await runCheck('B09: 应用/撤回只局部替换消息 DOM，隐藏面板按脏标记延迟刷新', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  const chatTab = modal.querySelector('.tr-tab[data-tab="chat"]');
  chatTab.click();
  await tick(250);
  const hist = [
    { id: 'ui0', role: 'user', content: '帮我把条目5更新一下。', timestamp: Date.now() - 2000, ts: Date.now() - 2000 },
    {
      id: 'ui1', role: 'assistant', content: '已更新世界书条目。', timestamp: Date.now() - 1000, ts: Date.now() - 1000,
      routeKind: 'work', _isPureChat: false,
      speaker: { mode: 'persona', id: 'W1', name: '苏砚', nickname: '苏砚', dept: 'chat', badge: '✨ 苏砚 · 策划' },
      parsedOps: { summary: '更新条目5', operations: [{ action: 'update', book: MAIN_BOOK, uid: 5, content: '新内容' }] },
    },
  ];
  api.setChatHistory(hist);
  api.renderChatLog(modal);
  await tick(100);
  const box = modal.querySelector('#tr_chat_log');
  const otherBefore = box.querySelector('.tr-msg[data-stream-idx="0"]');
  assert.ok(otherBefore, 'unrelated chat message node missing before apply');
  const op = { book: MAIN_BOOK, action: 'update', uid: 5, comment: '条目5', key: ['关键词5'], content: 'UI局部更新内容' + Date.now() };
  const t0 = tnow();
  await api.executeJointApply(modal, 1, [op], [], 'UI局部刷新测试', []);
  const uiApplyMs = tnow() - t0;
  await tick(60);
  const otherAfter = box.querySelector('.tr-msg[data-stream-idx="0"]');
  const msg1After = box.querySelector('.tr-msg[data-stream-idx="1"]');
  const dirtyAfterApply = { ...api.getWbPostApplyDirty() };
  const snapOptsBefore = modal.querySelector('#tr_snap_sel') ? modal.querySelector('#tr_snap_sel').children.length : -1;
  assert.ok(otherAfter === otherBefore, 'apply rebuilt unrelated message DOM (full renderChatLog fallback)');
  assert.ok(msg1After, 'applied message DOM missing after local update');
  assert.equal(dirtyAfterApply.snapshots, true, 'hidden snapshot panel should be marked dirty');
  assert.equal(dirtyAfterApply.picker, false, 'visible worldbook picker should be refreshed immediately');
  const settingsTab = modal.querySelector('.tr-tab[data-tab="settings"]');
  settingsTab.click();
  await waitUntil(() => api.getWbPostApplyDirty().snapshots === false, 5000);
  const dirtyAfterSettings = { ...api.getWbPostApplyDirty() };
  const snapOptsAfter = modal.querySelector('#tr_snap_sel') ? modal.querySelector('#tr_snap_sel').children.length : -1;
  assert.equal(dirtyAfterSettings.snapshots, false, 'settings tab switch should flush snapshot dirty flag');
  rec('B09_applyPartialDom', {
    uiApplyMs: Math.round(uiApplyMs),
    unrelatedNodePreserved: otherAfter === otherBefore,
    dirtyAfterApply,
    snapOptsBefore,
    snapOptsAfter,
    dirtyAfterSettings,
    errs: uncaughtErrors.length,
  });
  chatTab.click();
  await tick(250);
  const otherBeforeRevert = box.querySelector('.tr-msg[data-stream-idx="0"]');
  const t1 = tnow();
  await api.revertMessageDirectly(modal, 1);
  const uiRevertMs = tnow() - t1;
  await tick(60);
  const otherAfterRevert = box.querySelector('.tr-msg[data-stream-idx="0"]');
  assert.ok(otherAfterRevert === otherBeforeRevert, 'revert rebuilt unrelated message DOM');
  rec('B09_revertPartialDom', {
    uiRevertMs: Math.round(uiRevertMs),
    unrelatedNodePreserved: otherAfterRevert === otherBeforeRevert,
    dirtyAfterRevert: { ...api.getWbPostApplyDirty() },
    errs: uncaughtErrors.length,
  });
});

await runCheck('B10: 统筹页勾选/应用/撤回只局部更新消息卡片', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  const presetTab = modal.querySelector('.tr-tab[data-tab="preset"]');
  presetTab.click();
  await tick(500);
  const applyReady = await waitUntil(() => modal.querySelector('#mkw_ps_chat .mkw-ps-wb-apply'), 5000);
  assert.ok(applyReady, 'preset wb apply button not ready');
  const chatBox = modal.querySelector('#mkw_ps_chat');
  const applyBtn = chatBox.querySelector('.mkw-ps-wb-apply');
  const midx = applyBtn.dataset.midx;
  const chk = chatBox.querySelector('.mkw-ps-wb-op-chk[data-midx="' + midx + '"]');
  assert.ok(chk, 'preset wb checkbox missing');
  let targetWrap = applyBtn;
  while (targetWrap && !(targetWrap.classList && targetWrap.classList.contains('tr-msg-wrap'))) targetWrap = targetWrap.parentNode;
  let otherWrap = null;
  for (const el of chatBox.querySelectorAll('.tr-msg-wrap')) {
    if (el !== targetWrap) { otherWrap = el; break; }
  }
  assert.ok(targetWrap && otherWrap, 'preset message wrappers missing');
  const t0 = tnow();
  chk.checked = false;
  chk.dispatchEvent('change');
  await tick(60);
  const chatBoxLiveAfterUncheck = modal.querySelector('#mkw_ps_chat');
  assert.ok(chatBoxLiveAfterUncheck === chatBox, 'preset checkbox change recreated chat DOM');
  const rowOpacityUnchecked = chk.parentNode.parentNode.style.opacity;
  const headingUnchecked = targetWrap.querySelector('.mkw-ps-wb-apply').parentNode.parentNode.firstElementChild.querySelector('span').textContent;
  assert.ok(otherWrap.isConnected !== false && chatBox.querySelector('.tr-msg-wrap') === otherWrap, 'preset checkbox change rebuilt chat DOM');
  assert.equal(applyBtn.disabled, true, 'apply should disable when no wb op selected');
  const msUncheck = Math.round(tnow() - t0);
  chk.checked = true;
  chk.dispatchEvent('change');
  await tick(60);
  const headingChecked = applyBtn.parentNode.parentNode.firstElementChild.querySelector('span').textContent;
  assert.equal(applyBtn.disabled, false, 'apply should enable after reselect');
  assert.equal(chatBox.querySelector('.tr-msg-wrap'), otherWrap, 'preset reselect rebuilt chat DOM');
  const t1 = tnow();
  applyBtn.click();
  const undoReady = await waitUntil(() => modal.querySelector('.mkw-ps-wb-undo'), 6000);
  const applyMs = Math.round(tnow() - t1);
  assert.ok(undoReady, 'preset undo button did not appear');
  const chatBoxLiveAfterApply = modal.querySelector('#mkw_ps_chat');
  assert.ok(chatBoxLiveAfterApply === chatBox, 'preset apply recreated chat DOM');
  assert.equal(chatBox.querySelector('.tr-msg-wrap'), otherWrap, 'preset apply rebuilt chat DOM');
  assert.equal(applyBtn.disabled, true, 'apply should stay disabled after apply');
  assert.equal(chk.disabled, true, 'checkbox should disable after apply');
  const headingApplied = applyBtn.parentNode.parentNode.firstElementChild.textContent;
  const t2 = tnow();
  modal.querySelector('.mkw-ps-wb-undo').click();
  const undoGone = await waitUntil(() => !modal.querySelector('.mkw-ps-wb-undo') && !applyBtn.disabled, 6000);
  const undoMs = Math.round(tnow() - t2);
  assert.ok(undoGone, 'preset undo did not finish locally');
  assert.equal(chatBox.querySelector('.tr-msg-wrap'), otherWrap, 'preset undo rebuilt chat DOM');
  assert.equal(chk.disabled, false, 'checkbox should re-enable after undo');
  rec('B10_presetLocalUpdate', {
    msUncheck,
    applyMs,
    undoMs,
    unrelatedNodePreserved: chatBox.querySelector('.tr-msg-wrap') === otherWrap,
    rowOpacityUnchecked,
    headingUnchecked,
    headingChecked,
    headingApplied: headingApplied.slice(0, 80),
    errs: uncaughtErrors.length,
  });
});

await runCheck('B11: 策划页 busy 翻转/单条内容变化只局部更新 DOM', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="chat"]').click();
  await tick(250);
  const hist = [
    { id: 'b110', role: 'user', content: '第一条用户消息', timestamp: Date.now() - 3000, ts: Date.now() - 3000 },
    { id: 'b111', role: 'assistant', content: '第一条回复内容', timestamp: Date.now() - 2000, ts: Date.now() - 2000, routeKind: 'work', _isPureChat: false },
    { id: 'b112', role: 'user', content: '第二条用户消息', timestamp: Date.now() - 1000, ts: Date.now() - 1000 },
  ];
  api.setChatHistory(hist);
  api.renderChatLog(modal);
  await tick(80);
  const box = modal.querySelector('#tr_chat_log');
  const node0 = box.querySelector('.tr-msg[data-stream-idx="0"]');
  assert.ok(node0, 'node0 missing');
  const t0 = tnow();
  api.setCurrentAbortCtrlForTest({ signal: { aborted: false } });
  const ctrlAfterSet = api.getCurrentAbortCtrlForTest();
  api.renderChatLog(modal);
  const busyMs = Math.round(tnow() - t0);
  const node0Busy = box.querySelector('.tr-msg[data-stream-idx="0"]');
  const editBtnBusy = box.querySelector('.tr-msg-edit-btn');
  const busyDisabledNow = Boolean(editBtnBusy && editBtnBusy.disabled);
  assert.ok(ctrlAfterSet, 'abort control setter did not take effect');
  assert.ok(node0Busy === node0, 'busy toggle rebuilt chat DOM');
  assert.equal(editBtnBusy.disabled, true, 'busy toggle should disable edit buttons');
  api.setCurrentAbortCtrlForTest(null);
  api.renderChatLog(modal);
  const node0After = box.querySelector('.tr-msg[data-stream-idx="0"]');
  const editBtnIdle = box.querySelector('.tr-msg-edit-btn');
  assert.ok(node0After === node0, 'idle toggle rebuilt chat DOM');
  assert.equal(editBtnIdle.disabled, false, 'idle toggle should enable edit buttons');
  hist[1] = { ...hist[1], content: '第一条回复内容（已更新）' };
  api.setChatHistory(hist);
  api.renderChatLog(modal);
  const node0Content = box.querySelector('.tr-msg[data-stream-idx="0"]');
  const msg1Body = box.querySelector('.tr-msg[data-stream-idx="1"] .tr-msg-body');
  assert.ok(node0Content === node0, 'single content change rebuilt unrelated chat DOM');
  assert.ok(msg1Body && String(msg1Body.textContent || '').includes('已更新'), 'updated message content not rendered');
  rec('B11_chatPartialRender', {
    busyMs,
    unrelatedNodePreserved: node0Content === node0,
    busyDisabled: busyDisabledNow,
    idleEnabled: !editBtnIdle.disabled,
    errs: uncaughtErrors.length,
  });
});

await runCheck('B12: 统筹页发送开始/结束只局部刷新聊天区', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="preset"]').click();
  await tick(500);
  await waitUntil(() => modal.querySelector('#mkw_ps_chat'), 3000);
  const chatBox = modal.querySelector('#mkw_ps_chat');
  const tokBar = modal.querySelector('#mkw_ps_tok_bar');
  const countBefore = chatBox ? chatBox.querySelectorAll('.tr-msg').length : 0;
  const origRun = api.MKW_PresetAi && api.MKW_PresetAi.runPresetAiTurn;
  let called = 0;
  if (!api.MKW_PresetAi || typeof origRun !== 'function') throw new Error('MKW_PresetAi.runPresetAiTurn missing');
  api.MKW_PresetAi.runPresetAiTurn = async () => {
    called++;
    await new Promise((r) => setTimeout(r, 80));
    return {
      reply: '统筹测试回复内容 B12',
      routeKind: 'work',
      isPureChat: false,
      speaker: null,
      parsed: { summary: '测试' },
      validOps: [],
      blockedOps: [],
      validWbOps: [],
      blockedWbOps: [],
      validRxOps: [],
      blockedRxOps: [],
      generatedFiles: [],
      toolTrace: [],
    };
  };
  try {
    const inp = modal.querySelector('#mkw_ps_input');
    inp.value = 'B12 测试发送';
    const sendBtn = modal.querySelector('#mkw_ps_send');
    const t0 = tnow();
    sendBtn.click();
    const runningSeen = await waitUntil(() => {
      const sb = modal.querySelector('#mkw_ps_send');
      return sb && String(sb.textContent || '').trim() === '停止';
    }, 2500);
    const finished = await waitUntil(() => {
      const sb = modal.querySelector('#mkw_ps_send');
      return called > 0 && sb && String(sb.textContent || '').trim() === '发送';
    }, 5000);
    await tick(100);
    const chatBoxAfter = modal.querySelector('#mkw_ps_chat');
    const tokBarAfter = modal.querySelector('#mkw_ps_tok_bar');
    const countAfter = chatBoxAfter ? chatBoxAfter.querySelectorAll('.tr-msg').length : 0;
    const textAll = chatBoxAfter ? String(chatBoxAfter.textContent || '') : '';
    const statusGone = !chatBoxAfter || !chatBoxAfter.querySelector('#mkw_ps_running_status');
    rec('B12_presetSendFast', {
      called,
      runningSeen: Boolean(runningSeen),
      finished: Boolean(finished),
      ms: Math.round(tnow() - t0),
      chatBoxNodePreserved: chatBoxAfter === chatBox,
      tokBarNodePreserved: tokBarAfter === tokBar,
      countBefore,
      countAfter,
      replyRendered: textAll.includes('统筹测试回复内容 B12'),
      userTextRendered: textAll.includes('B12 测试发送'),
      statusGone,
      sendText: String(modal.querySelector('#mkw_ps_send')?.textContent || '').trim(),
      errs: uncaughtErrors.length,
    });
    assert.ok(called > 0, 'preset AI stub not called');
    assert.ok(finished, 'preset send did not finish');
    assert.ok(chatBoxAfter === chatBox, 'preset send recreated chat container (full page render)');
    assert.ok(tokBarAfter === tokBar, 'preset send recreated top token bar (full page render)');
    assert.ok(textAll.includes('统筹测试回复内容 B12'), 'assistant reply not rendered');
    assert.ok(statusGone, 'running status still present after finish');
    assert.equal(String(modal.querySelector('#mkw_ps_send')?.textContent || '').trim(), '发送', 'send button did not reset');
  } finally {
    if (api.MKW_PresetAi && typeof origRun === 'function') api.MKW_PresetAi.runPresetAiTurn = origRun;
  }
});

rec('mem', { rssMB: Math.round(process.memoryUsage().rss / 1048576), heapMB: Math.round(process.memoryUsage().heapUsed / 1048576), errs: uncaughtErrors.length });
console.log('[BIG_METRICS_JSON]' + JSON.stringify(metrics));

try { sandbox.__MKW_E2E__ && sandbox.__MKW_E2E__.disposeWorkshop && sandbox.__MKW_E2E__.disposeWorkshop(); } catch {}
try { sandbox.__MKW_E2E__ = null; } catch {}
server.close();
console.log('========== 大规模/长期使用专项测试汇总: ' + passed + ' 通过 / ' + failed + ' 失败 ==========');
process.exit(failed > 0 ? 1 : 0);
