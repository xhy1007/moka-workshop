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
  fetch: (u, init) => globalThis.fetch(typeof u === "string" && u.startsWith("/") ? `http://127.0.0.1:${port}${u}` : u, init),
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
        eventSource: { on() {}, off() {}, emit() {} },
        event_types: {},
      };
    },
  },
  TavernHelper: {
    getWorldbookNames: () => Object.keys(mockWorldbooks),
    getWorldbook: async (name) => structuredClone(mockWorldbooks[name] || []),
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
  };`
);

const vmCtx = vm.createContext(sandbox);
vm.runInContext(TEST_CODE, vmCtx, { filename: path.basename(BUNDLE_JSON_PATH) });
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 3. Dynamic E2E Tests (T01 - T10)
// ---------------------------------------------------------------------------
await runCheck('T01: 酒馆宿主挂载、#extensionsMenu 注入与 6 部门导航切换', async () => {
  await tick(100);
  const extMenu = doc.getElementById('extensionsMenu');
  if (!extMenu) throw new Error('extensionsMenu itself not found in mock DOM');
  const extBtn = doc.querySelector('#trtp_wn_ext_menu_item');
  if (!extBtn) throw new Error('Missing #trtp_wn_ext_menu_item; extMenu children=' + extMenu.children.length + '; errs=' + JSON.stringify(uncaughtErrors));
  assert.ok(extBtn, 'Missing #trtp_wn_ext_menu_item');
  extBtn.click();
  await tick(100);
  const modal = doc.querySelector('#trtp_wn_modal');
  assert.ok(modal, 'Missing #trtp_wn_modal');
  assert.ok(doc.querySelector('#trtp_wn_backdrop')?.classList.contains('open'), 'Backdrop not open');

  for (const t of ['preset', 'chat', 'diag', 'taopi', 'album', 'settings']) {
    const tabBtn = modal.querySelector(`.tr-tab[data-tab="${t}"]`);
    assert.ok(tabBtn, `Missing tab button for ${t}`);
    tabBtn.click();
    await tick(40);
    const active = modal.querySelector('.tr-pane.active');
    assert.equal(active?.getAttribute('data-pane'), t, `Tab ${t} failed to activate`);
  }
});

await runCheck('T02 (B03): disposeWorkshop() 完整释放 ResizeObserver 与 document.keydown（零泄漏）', async () => {
  assert.ok(activeResizeObservers.size > 0, 'Expected active ResizeObserver before dispose');
  assert.ok(docKeydownListeners.size > 0, 'Expected document keydown listener before dispose');

  sandbox.__MKW_E2E__.disposeWorkshop();
  await tick(40);

  assert.equal(activeResizeObservers.size, 0, `ResizeObserver leaked: ${activeResizeObservers.size}`);
  assert.equal(docKeydownListeners.size, 0, `document keydown leaked: ${docKeydownListeners.size}`);

  // Clean re-mount verification
  vm.runInContext(TEST_CODE, vmCtx, { filename: path.basename(BUNDLE_JSON_PATH) });
  await tick(100);
  doc.querySelector('#trtp_wn_ext_menu_item').click();
  await tick(100);
  assert.ok(doc.querySelector('#trtp_wn_modal'), 'Re-mount failed after dispose');
});

await runCheck('T03 (B06): Escape 键优先关闭子弹窗 (.tr-sub-mask.open / #tr_alb_picker_mask.open) 而非主窗口', async () => {
  const backdrop = doc.querySelector('#trtp_wn_backdrop');
  const modal = doc.querySelector('#trtp_wn_modal');
  assert.ok(backdrop.classList.contains('open'), 'Main modal must be open');

  const subMask = modal.querySelector('#tr_review_mask');
  assert.ok(subMask && subMask.classList.contains('tr-sub-mask'), 'Missing #tr_review_mask');
  subMask.classList.add('open');
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  await tick(20);
  assert.ok(!subMask.classList.contains('open'), 'Escape did not close .tr-sub-mask.open');
  assert.ok(backdrop.classList.contains('open'), 'Escape closed main modal while sub-mask was open');

  const albMask = modal.querySelector('#tr_alb_picker_mask');
  if (albMask) {
    albMask.classList.add('open');
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await tick(20);
    assert.ok(!albMask.classList.contains('open'), 'Escape did not close #tr_alb_picker_mask.open');
    assert.ok(backdrop.classList.contains('open'), 'Escape closed main modal while #tr_alb_picker_mask was open');
  }

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  await tick(20);
  assert.ok(!backdrop.classList.contains('open'), 'Escape did not close main modal when no sub-mask open');
  doc.querySelector('#trtp_wn_ext_menu_item').click();
  await tick(60);
});

await runCheck('T04 (B01): 统筹 applyCardOperations 新建局部正则返回 {stats, prevCardSnapshot} 与撤销还原', async () => {
  const api = sandbox.__MKW_E2E__;
  const beforeLen = mockCharacter.data.extensions.regex_scripts.length;
  const res = await api.applyCardOperations([
    { target: 'regex', action: 'create', scriptName: '测试自动美化', findRegex: '/foo/g', replaceString: 'bar', placement: [2], disabled: false },
  ]);
  assert.equal(res?.stats?.regex, 1, `Expected stats.regex === 1, got ${JSON.stringify(res)}`);
  assert.ok(res.prevCardSnapshot, 'Missing prevCardSnapshot');
  assert.equal(mockCharacter.data.extensions.regex_scripts.length, beforeLen + 1);

  await api.restoreCharacterFromSnapshot(res.prevCardSnapshot);
  assert.equal(mockCharacter.data.extensions.regex_scripts.length, beforeLen);
});

await runCheck('T05 (B07): 全新空白严格 IndexedDB 调用 openSnapDB + 全局快照存取删（无 NotFoundError）', async () => {
  const api = sandbox.__MKW_E2E__;
  const snap = await api.saveGlobalSnapshot('测试全局快照');
  assert.ok(snap && snap.id, 'Missing saved snapshot id');
  const list1 = await api.listGlobalSnapshots();
  assert.ok(list1.some((x) => x.id === snap.id), 'Snapshot not listed');
  await api.restoreGlobalSnapshot(snap.id);
  await api.deleteGlobalSnapshot(snap.id);
  const list2 = await api.listGlobalSnapshots();
  assert.ok(!list2.some((x) => x.id === snap.id), 'Snapshot still present after delete');
});

await runCheck('T06: 真实本地 HTTP 服务器连通 (/v1/models + /v1/chat/completions 非流式与 SSE 流式)', async () => {
  const api = sandbox.__MKW_E2E__;
  const testCfg = api.loadConfig();
  testCfg.apiMode = 'custom';
  const ep = api.getActiveEndpoint(testCfg);
  ep.baseUrl = BASE_URL;
  ep.apiKey = 'sk-test-local';
  ep.model = 'gpt-4o-mini';
  ep.stream = false;
  api.saveConfig(testCfg);

  const models = await api.fetchRelayModels(ep.baseUrl, ep.apiKey);
  assert.ok(Array.isArray(models) && models.includes('gpt-4o-mini'), `fetchModels failed: ${JSON.stringify(models)}`);

  const r1 = await api.sendChatCompletion(testCfg, [{ role: 'user', content: 'ping' }], { source: 'E2E非流式' });
  assert.ok(r1.includes('连通正常'), `Unexpected non-stream reply: ${r1}`);

  ep.stream = true;
  let streamed = '';
  const r2 = await api.sendChatCompletion(testCfg, [{ role: 'user', content: 'ping stream' }], {
    source: 'E2E流式',
    onChunk: (full) => { streamed = full; },
  });
  assert.ok(r2.includes('流式回复') && streamed.length > 0, `Unexpected stream reply: ${r2}`);
});

await runCheck('T07: 全员 3 天轮班 + 8 小时三班倒全自动上班标注与无手动开关验证', async () => {
  const P = sandbox.__MKW_E2E__.MKW_Personas;
  const seen = new Set();
  const base = new Date(2026, 11, 1, 10, 0, 0);
  for (let d = 0; d < 9; d++) {
    const dt = new Date(base.getTime() + d * 86400000);
    const pid = P.getOnDutyId('chat', dt.getTime());
    seen.add(pid);
  }
  assert.ok(seen.size >= 2, `Expected 3-day rotation across 9 days, got ${seen.size}`);
  const html = P.renderSwitcherSelectHtml('chat', 'xiafei', 'tr_chat_persona_sel');
  assert.ok(/\((上班|下班|睡|休)\)/.test(html), `Missing duty status label in switcher: ${html}`);
  assert.equal(doc.querySelector('#tr_auto_duty_toggle'), null, 'Unexpected manual auto-duty switch found');
});

await runCheck('T08 (B08): 图库 #tr_alb_collect_run 元素存在且旧错误 ID 已清除', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="album"]').click();
  await tick(50);
  assert.ok(modal.querySelector('#tr_alb_collect_run'), 'Missing #tr_alb_collect_run');
  assert.equal(modal.querySelector('#tr_alb_collect_go'), null, 'Old #tr_alb_collect_go still present');
});

await runCheck('T09 (B02 + B05): 质检页签挂载与历史加载 (renderChatStream) / 强制补发 (targetFloor) 修复验证', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="diag"]').click();
  await tick(60);
  const diagPane = modal.querySelector('.tr-pane[data-pane="diag"]');
  assert.ok(diagPane && diagPane.classList.contains('active'), 'Diag pane not active');
  assert.ok(SCRIPT_CODE.includes('renderChatStream();'), 'B02 renderChatStream() missing');
  assert.ok(SCRIPT_CODE.includes('targetFloor: item.targetFloor >= 0 ? item.targetFloor : -1'), 'B05 targetFloor missing');
});

await runCheck('T10 (B04 + B09 + B10): 统筹 preset:refresh 总线重绘、策划页签激活与全流程零运行时异常', async () => {
  const api = sandbox.__MKW_E2E__;
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="preset"]').click();
  await tick(50);
  api.MKW_EventBus.emit('preset:refresh');
  await tick(30);

  modal.querySelector('.tr-tab[data-tab="chat"]').click();
  await tick(40);
  assert.equal(modal.querySelector('.tr-pane.active')?.getAttribute('data-pane'), 'chat');
  assert.equal(uncaughtErrors.length, 0, `Uncaught console errors:\n${uncaughtErrors.join('\n')}`);
});


await runCheck('T11: 图二 全员个人记忆重启回显修复（切 AI 模式保存 → 销毁重装 → 运维页正确回显）', async () => {
  const api = sandbox.__MKW_E2E__;
  const c = api.loadConfig();
  c.personaMemory = { mode: 'ai', cycleRounds: 30 };
  api.saveConfig(c);
  api.disposeWorkshop();
  await tick(40);

  vm.runInContext(TEST_CODE, vmCtx, { filename: path.basename(BUNDLE_JSON_PATH) });
  await tick(100);
  doc.querySelector('#trtp_wn_ext_menu_item').click();
  await tick(80);
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="settings"]').click();
  await tick(150);

  assert.equal(modal.querySelector('#tr_pmem_mode_sel')?.value, 'ai', 'Mode did not restore to ai');
  assert.equal(modal.querySelector('#tr_pmem_cycle_sel')?.value, '30', 'Cycle did not restore to 30');
  assert.ok((modal.querySelector('#tr_pmem_status_box')?.textContent || '').includes('AI 三层长期记忆已启用'), 'Status box empty or stale');
  assert.ok(modal.querySelector('#tr_pmem_clear_all_btn'), 'Missing #tr_pmem_clear_all_btn');
});

await runCheck('T12: 真·物理删除验证（清空会话与删除 全员记忆彻底移除 localStorage 键，不留空壳）', async () => {
  const api = sandbox.__MKW_E2E__;
  await api.saveCardChatSession('card_test_hard_del', [{ role: 'user', content: 'hi' }], 'sum');
  assert.ok(localStorageMock.getItem('st_moka_chat_last_v1::card_test_hard_del'), 'Expected session key before clear');
  await api.saveCardChatSession('card_test_hard_del', [], '');
  assert.equal(localStorageMock.getItem('st_moka_chat_last_v1::card_test_hard_del'), null, 'Session key left behind after clear');

  await api.appendPersonaMemory('P1', [{ role: 'user', text: '早安', ts: Date.now() }]);
  assert.ok(localStorageMock.getItem('st_moka_persona_mem_v1::P1'), 'Expected persona mem key before hard clear');
  await api.clearAllPersonaMemoriesHard();
  assert.equal(localStorageMock.getItem('st_moka_persona_mem_v1::P1'), null, 'Persona mem key left behind after hard clear');
  assert.equal(localStorageMock.getItem('mkw_persona_bonds_v1'), null, 'Bonds key left behind after hard clear');
});

await runCheck('T13: 三部门工作记录独立保底（3 轮工作 + 30 轮闲聊在 keepMsgs=10 时仍完整保底 3 轮工作）', async () => {
  const P = sandbox.__MKW_E2E__.MKW_Personas;
  const pool = [];
  for (let i = 1; i <= 3; i++) {
    pool.push({ role: 'user', content: `修改世界书第${i}条` });
    pool.push({ role: 'assistant', content: `已改第${i}条`, routeKind: 'work', _isPureChat: false });
  }
  for (let i = 1; i <= 30; i++) {
    pool.push({ role: 'user', content: `闲聊${i}` });
    pool.push({ role: 'assistant', content: `哈哈${i}`, routeKind: 'casual', _isPureChat: true });
  }
  pool.push({ role: 'user', content: '继续修改刚才那本世界书' });
  const picked = P.selectHistoryWindowWithWorkReserve(pool, 10, { isCasualTurn: false });
  const joined = picked.map((m) => m.content).join(' | ');
  assert.ok(joined.includes('修改世界书第1条') && joined.includes('修改世界书第3条'), 'Work records were pushed out by casual chat!');
  assert.ok(picked.length <= 14, `Expected compact window, got ${picked.length}`);
});

await runCheck('T14: 分功能路由默认选中统筹、默认「仅截断(推荐)」且面板内零“记忆”字眼', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  const card = modal.querySelector('#tr_routing_card');
  const modSel = modal.querySelector('#tr_rt_mod_sel');
  const modeSel = modal.querySelector('#tr_rt_mem_mode');
  assert.equal(modSel?.value, 'preset', `Expected default module preset, got ${modSel?.value}`);
  assert.equal(modeSel?.value, 'disabled', `Expected default memMode disabled, got ${modeSel?.value}`);
  const hint = modal.querySelector('#tr_rt_mem_hint')?.textContent || '';
  assert.ok(hint.includes('对话框工作记录'), `Unexpected hint: ${hint}`);
  // 遍历全部 5 个模块 + 3 种模式，确保分功能路由卡片内绝不出现「记忆」字眼
  for (const mod of ['preset', 'card_mod', 'diag', 'taopi', 'memory']) {
    modSel.value = mod;
    modSel.dispatchEvent({ type: 'change', target: modSel });
    const cardTxt = String(card?.textContent || '');
    assert.ok(!cardTxt.includes('记忆'), `Found forbidden word 记忆 under module=${mod}`);
    if (mod === 'preset' || mod === 'card_mod' || mod === 'diag') {
      for (const m of ['disabled', 'local', 'ai']) {
        modeSel.value = m;
        modeSel.dispatchEvent({ type: 'change', target: modeSel });
        const txtM = String(card?.textContent || '');
        assert.ok(!txtM.includes('记忆'), `Found forbidden word 记忆 under module=${mod}, mode=${m}`);
      }
      modeSel.value = 'disabled';
      modeSel.dispatchEvent({ type: 'change', target: modeSel });
    }
  }
  modSel.value = 'preset';
  modSel.dispatchEvent({ type: 'change', target: modSel });
  const ovTxt = String(modal.querySelector('#tr_rt_overview_body')?.textContent || '');
  assert.ok(ovTxt.includes('统筹') && ovTxt.includes('选角') && !ovTxt.includes('同人套皮'), `Unexpected overview: ${ovTxt}`);
});


await runCheck('T15: 图一点「⭐ 设为全局默认」绑定内置破限后，自愈旧字段 jbToolSink 重启绝不回跳纯直连', async () => {
  const api = sandbox.__MKW_E2E__;
  const c = api.loadConfig();
  c.jbToolSink = false;
  c.activeLlmPresetId = 'none';
  api.saveConfig(c);

  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="settings"]').click();
  await tick(120);
  const sel = modal.querySelector('#tr_jb_preset_sel');
  sel.value = '';
  sel.dispatchEvent({ type: 'change', target: sel });
  modal.querySelector('#tr_jb_set_default').click();
  await tick(40);

  const reloaded = api.loadConfig();
  assert.equal(reloaded.activeLlmPresetId, '__builtin_jb__', 'Expected __builtin_jb__ after setting builtin as global default');
  assert.equal(reloaded.jbToolSink, true, 'Legacy jbToolSink should be healed to true');
});

await runCheck('T16: 图二单人/全员含好感度导出 → 单人删除仅删 1 人不影响他人 → 单人导入完整恢复', async () => {
  const api = sandbox.__MKW_E2E__;
  const P = api.MKW_Personas;
  await api.appendPersonaMemory('P1', [{ role: 'user', text: '微姐早安', ts: Date.now() }]);
  await api.appendPersonaMemory('C1', [{ role: 'user', text: '苏编早安', ts: Date.now() }]);
  P.setBondRecord('P1', { activeDays: 12, countedDates: Array.from({ length: 12 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`), chatTurns: 36, knownPlayerName: '阿明' });
  P.setBondRecord('C1', { activeDays: 5, chatTurns: 15, knownPlayerName: '阿明' });

  const singleBundle = await api.exportAllPersonaMemoryBundle('P1');
  assert.equal(singleBundle.scope, 'P1');
  assert.ok(singleBundle.personas.P1 && !singleBundle.personas.C1, 'Single export should only contain P1');
  assert.equal(singleBundle.personas.P1.bond?.activeDays, 12, 'Single export missing P1 bond');

  await api.clearPersonaMemoriesHard('P1');
  assert.equal(localStorageMock.getItem('st_moka_persona_mem_v1::P1'), null, 'P1 raw mem not deleted');
  assert.equal(P.getBondRecord('P1'), null, 'P1 bond not deleted');
  assert.ok(localStorageMock.getItem('st_moka_persona_mem_v1::C1'), 'C1 raw mem should stay intact');
  assert.equal(P.getBondRecord('C1')?.activeDays, 5, 'C1 bond should stay intact');

  const impRes = await api.importAllPersonaMemoryBundle(singleBundle, 'P1');
  assert.equal(impRes.ok, true);
  assert.equal(impRes.count, 1);
  assert.equal(P.getBondRecord('P1')?.activeDays, 12, 'P1 bond not restored');
  assert.equal(P.getBondRecord('P1')?.knownPlayerName, '阿明', 'P1 knownPlayerName not restored');
});

await runCheck('T17: v1.9.5 重试覆盖个人记忆防重复 + 好感不双计 + 剥离仿写时间戳 + structuredClone 兜底', async () => {
  const api = sandbox.__MKW_E2E__;
  const P = api.MKW_Personas;
  await api.clearPersonaMemoriesHard('P1');
  const tBase = Date.now() - 300000;
  await api.appendPersonaMemory('P1', [
    { ts: tBase, role: 'user', text: '我准备点个外卖', cardName: 'TestCard', dept: 'preset' },
    { ts: tBase + 500, role: 'assistant', text: '旧回复第1版', cardName: 'TestCard', dept: 'preset' },
  ]);
  P.recordPersonaInteraction('P1', { isWork: false, ts: tBase + 500, userText: '我准备点个外卖' });

  // 模拟 1 分钟后连续重试 2 次
  await api.appendPersonaMemory('P1', [
    { ts: tBase + 60000, role: 'user', text: '我准备点个外卖', cardName: 'TestCard', dept: 'preset' },
    { ts: tBase + 60500, role: 'assistant', text: '旧回复第2版', cardName: 'TestCard', dept: 'preset' },
  ]);
  P.recordPersonaInteraction('P1', { isWork: false, ts: tBase + 60500, userText: '我准备点个外卖' });

  await api.appendPersonaMemory('P1', [
    { ts: tBase + 120000, role: 'user', text: '我准备点个外卖', cardName: 'TestCard', dept: 'preset' },
    { ts: tBase + 120500, role: 'assistant', text: '最终满意回复第3版', cardName: 'TestCard', dept: 'preset' },
  ]);
  P.recordPersonaInteraction('P1', { isWork: false, ts: tBase + 120500, userText: '我准备点个外卖' });

  const memAfterRetry = await api.loadPersonaMemory('P1');
  assert.equal(memAfterRetry.length, 2, `连续重试3次后个人记忆应只保留1组[user,assistant]，实际 ${memAfterRetry.length} 条`);
  assert.equal(memAfterRetry[1].text, '最终满意回复第3版', '个人记忆应覆盖为最终满意回复');
  const bondAfterRetry = P.getBondRecord('P1');
  assert.equal(bondAfterRetry.chatTurns, 1, `连续重试3次后好感轮次应只计1次，实际 ${bondAfterRetry.chatTurns}`);

  // 验证模型仿写 [05:00] 时间戳自动剥离
  const cleaned = api.stripAiThinkingAndWrappers('[05:00] 呼……吓死我了！');
  assert.equal(cleaned, '呼……吓死我了！', `应自动剥离模型开头仿写的时间戳，实际: ${cleaned}`);

  // 验证源码包含 structuredClone 全局兜底
  assert.ok(SCRIPT_CODE.includes("typeof globalThis.structuredClone !== 'function'"), '应内置 structuredClone 五端兜底');
});

await runCheck('T18: v1.9.6 顶栏版本号浮层 + 开源仓库原子校验拦截HTML + 三入口至少保留1个校验与悬浮球挂载', async () => {
  const api = sandbox.__MKW_E2E__;
  assert.equal(api.MKW_Updater.REPO_URL, 'https://github.com/xhy1007/moka-workshop');
  assert.equal(api.MKW_Updater.compareSemver('1.9.7', '1.9.6'), 1);
  assert.equal(api.MKW_Updater.compareSemver('1.9.6', '1.9.6'), 0);

  // 校验拦截镜像返回的 HTML 报错页
  let blockedHtml = false;
  try {
    await api.MKW_Updater.validateDownloadedBundle('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>'.repeat(1000), {});
  } catch (err) {
    blockedHtml = String(err.message || '').includes('非有效幕后工坊脚本');
  }
  assert.equal(blockedHtml, true, 'validateDownloadedBundle 应拦截 HTML 报错页');

  // 顶栏版本号入口默认无绿框，点击展开浮层
  const modal = doc.querySelector('#trtp_wn_modal');
  const verBtn = modal.querySelector('#tr_ver_btn');
  const verPop = modal.querySelector('#tr_ver_pop');
  assert.ok(verBtn && verPop, 'Missing #tr_ver_btn or #tr_ver_pop');
  assert.equal(verBtn.classList.contains('has-update'), false, '最新版本不应显示 has-update 状态');
  verBtn.click();
  assert.equal(verPop.classList.contains('open'), true, '点击版本号应展开顶栏浮层');

  // 双入口防失联校验 + 无冗余输入框黄魔法棒 + 松烟竖耳悬浮签挂载
  assert.equal(typeof api.MKW_Updater.downloadLatestJsonPackage, 'function', '应导出 downloadLatestJsonPackage');
  const defEntries = api.getEntryPrefs();
  assert.equal(defEntries.wand, true);
  assert.equal(defEntries.orb, false);
  assert.equal(doc.getElementById('trtp_wn_input_btn'), null, '不应挂载冗余的左下角黄色魔法棒');
  const denyLast = api.setEntryPref('wand', false);
  assert.equal(denyLast.ok, false, '关闭最后一个入口必须被拦截');
  const enableOrb = api.setEntryPref('orb', true);
  assert.equal(enableOrb.ok, true, '开启悬浮球应成功');
  assert.ok(doc.getElementById('trtp_wn_float_orb'), '开启后应挂载悬浮球元素');
  const disableWandNow = api.setEntryPref('wand', false);
  assert.equal(disableWandNow.ok, true, '保留悬浮球后允许关闭魔法棒');
  // 恢复默认
  api.setEntryPref('wand', true);
  api.setEntryPref('orb', false);
  assert.equal(doc.getElementById('trtp_wn_float_orb'), null, '关闭悬浮球后应彻底移除元素');
});

try { sandbox.__MKW_E2E__.disposeWorkshop(); } catch {}
server.close();

console.log(`\n========== SillyTavern 动态 E2E 审计汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
process.exit(failed > 0 ? 1 : 0);
