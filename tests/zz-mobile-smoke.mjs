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
  innerWidth: 390,
  innerHeight: 844,
  visualViewport: { width: 390, height: 760, offsetTop: 0, offsetLeft: 0, scale: 1, addEventListener() {}, removeEventListener() {} },
  matchMedia: (q) => ({ matches: /pointer:\s*coarse/.test(String(q)) || /max-width:\s*(?:640|768)px/.test(String(q)), addEventListener() {}, removeEventListener() {} }),
  navigator: { clipboard: { writeText: async () => {} }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)", maxTouchPoints: 5 },
  location: { href: `http://127.0.0.1:${port}/`, origin: `http://127.0.0.1:${port}` },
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



await tick(300);
const api = sandbox.__MKW_E2E__;
const errsStart = uncaughtErrors.length;
await runCheck('M01: 手机视口 390x844 + coarse pointer 挂载与打开弹窗', async () => {
  const menu = doc.querySelector('#trtp_wn_ext_menu_item');
  assert.ok(menu, 'menu missing');
  menu.click();
  const modal = await (async () => { for (let i=0;i<50;i++) { const m=doc.querySelector('#trtp_wn_modal'); if (m) return m; await tick(50); } return null; })();
  assert.ok(modal, 'modal missing');
  const backdrop = doc.querySelector('#trtp_wn_backdrop');
  assert.ok(backdrop && backdrop.classList.contains('open'), 'backdrop not open');
  console.log('[MOBILE] open', JSON.stringify({ modalClass: modal.className, styleW: modal.style.width, styleH: modal.style.height, left: modal.style.left, top: modal.style.top, htmlNodes: (() => { let n=0; const w=(el)=>{for(const c of el.children||[]){n++;w(c);}}; w(modal); return n; })(), errs: uncaughtErrors.length }));
  assert.ok(uncaughtErrors.length === errsStart, 'errors on mobile open: ' + JSON.stringify(uncaughtErrors.slice(0,2)));
});
await runCheck('M02: 手机视口下依次切换 6 个页签', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  for (const t of ['preset', 'chat', 'diag', 'taopi', 'album', 'settings']) {
    const btn = modal.querySelector('.tr-tab[data-tab="' + t + '"]');
    assert.ok(btn, 'tab missing ' + t);
    btn.click();
    await tick(120);
    const active = modal.querySelector('.tr-pane.active');
    assert.equal(active && active.getAttribute('data-pane'), t, 'tab not active ' + t);
  }
  console.log('[MOBILE] tabsOk', JSON.stringify({ errs: uncaughtErrors.length, modalClass: modal.className }));
  assert.ok(uncaughtErrors.length === errsStart, 'errors after tabs: ' + JSON.stringify(uncaughtErrors.slice(0,3)));
});
await runCheck('M03: 手机视口下发送/输入框/草稿基础交互', async () => {
  const modal = doc.querySelector('#trtp_wn_modal');
  modal.querySelector('.tr-tab[data-tab="chat"]').click();
  await tick(150);
  const inp = modal.querySelector('#tr_user_input');
  assert.ok(inp, 'user input missing');
  inp.value = '帮我看一下当前世界书的第一条设定';
  inp.dispatchEvent({ type: 'input', bubbles: true });
  await tick(50);
  console.log('[MOBILE] inputOk', JSON.stringify({ errs: uncaughtErrors.length }));
  assert.ok(uncaughtErrors.length === errsStart, 'errors after input: ' + JSON.stringify(uncaughtErrors.slice(0,3)));
});
try { api.disposeWorkshop && api.disposeWorkshop(); } catch {}
server.close();
console.log('========== 手机端冒烟: ' + passed + ' 通过 / ' + failed + ' 失败 ==========');
process.exit(failed > 0 ? 1 : 0);
