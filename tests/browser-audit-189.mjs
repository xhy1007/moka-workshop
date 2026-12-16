import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const OUTPUT_DIR = '/working_dir/c_c47e0cac7eab6878/artifacts/file_generation/ttl=63d/output';
const WORK_DIR = '/working_dir/c_c47e0cac7eab6878/artifacts/file_generation/ttl=63d/intermediate/moka-workshop-dev';
if (!fs.existsSync('/usr/bin/chromium')) { console.log('⏭ 跳过：当前环境未检测到 /usr/bin/chromium（需要真实浏览器/CDP 环境）'); process.exit(0); }
if (!fs.existsSync(OUTPUT_DIR)) { console.log('⏭ 跳过：当前环境缺少历史测试输出目录，需要真实浏览器/CDP 环境'); process.exit(0); }

// Minimal RFC6455 WebSocket client for CDP (zero dependencies)
class MiniWS {
  constructor(url) {
    this.url = new URL(url);
    this.buf = Buffer.alloc(0);
    this.onMessage = null;
    this.onClose = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.connect(Number(this.url.port) || 80, this.url.hostname, () => {
        const req = [
          `GET ${this.url.pathname}${this.url.search} HTTP/1.1`,
          `Host: ${this.url.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n');
        socket.write(req);
      });
      this.socket = socket;
      let upgraded = false;
      socket.on('error', (err) => { if (!upgraded) reject(err); });
      socket.on('close', () => { this.onClose?.(); });
      socket.on('data', (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!upgraded) {
          const idx = this.buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const header = this.buf.slice(0, idx).toString('utf8');
          this.buf = this.buf.slice(idx + 4);
          if (!header.includes('101')) return reject(new Error('WS upgrade failed: ' + header));
          upgraded = true;
          resolve();
        }
        this._drainFrames();
      });
    });
  }
  _drainFrames() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) return;
      let payload = this.buf.slice(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = this.buf.slice(offset, offset + 4);
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      }
      this.buf = this.buf.slice(offset + maskLen + len);
      if (opcode === 1) {
        this.onMessage?.(payload.toString('utf8'));
      } else if (opcode === 8) {
        this.socket.end();
      } else if (opcode === 9) {
        // ping -> pong
        this._sendRaw(0x0a, payload);
      }
    }
  }
  _sendRaw(opcode, payloadBuf) {
    const len = payloadBuf.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, masked]));
  }
  send(str) {
    this._sendRaw(0x01, Buffer.from(str, 'utf8'));
  }
  close() {
    try { this.socket.destroy(); } catch {}
  }
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new MiniWS(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    await this.ws.connect();
    this.ws.onMessage = (msg) => {
      const obj = JSON.parse(msg);
      if (obj.id && this.pending.has(obj.id)) {
        const { resolve, reject } = this.pending.get(obj.id);
        this.pending.delete(obj.id);
        if (obj.error) reject(new Error(obj.error.message || JSON.stringify(obj.error)));
        else resolve(obj.result);
      } else if (obj.method) {
        this.events.push(obj);
      }
    };
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval exception');
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

function buildHostHtml(scriptCode) {
  const escapedScript = scriptCode.replace(/<\/script>/gi, '<\\/script>');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>SillyTavern Real-Browser Audit Host</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; background: #1a1c20; color: #eee; }
  #chat { padding: 12px; }
  #extensionsMenu { position: fixed; top: 8px; right: 8px; z-index: 10; }
</style>
</head>
<body>
<div id="extensionsMenu"></div>
<div id="chat"></div>
<script>
// === Telemetry & Performance Instrumentation ===
window.__AUDIT__ = {
  errors: [],
  unhandled: [],
  longTasks: [],
  idbOpens: 0,
  idbTx: 0,
  idbGets: 0,
  idbPuts: 0,
  lsGets: 0,
  lsSets: 0,
  lsSetBytes: 0,
  mutations: 0,
  fetchCalls: [],
};
window.addEventListener('error', (e) => window.__AUDIT__.errors.push(String(e.message || e.error || e)));
window.addEventListener('unhandledrejection', (e) => window.__AUDIT__.unhandled.push(String(e.reason?.message || e.reason || e)));

try {
  const po = new PerformanceObserver((list) => {
    for (const ent of list.getEntries()) {
      window.__AUDIT__.longTasks.push({ name: ent.name, start: Math.round(ent.startTime), duration: Math.round(ent.duration) });
    }
  });
  po.observe({ entryTypes: ['longtask'] });
} catch {}

// Safe localStorage + IndexedDB instrumentation (handles about:blank opaque origin in headless Blink)
const _memLS = new Map();
const _memSS = new Map();
const makeMemStorage = (map, track) => ({
  getItem(k) { if (track) window.__AUDIT__.lsGets++; return map.has(String(k)) ? map.get(String(k)) : null; },
  setItem(k, v) { if (track) { window.__AUDIT__.lsSets++; window.__AUDIT__.lsSetBytes += String(v || '').length; } map.set(String(k), String(v)); },
  removeItem(k) { map.delete(String(k)); },
  clear() { map.clear(); },
  key(i) { return Array.from(map.keys())[i] || null; },
  get length() { return map.size; },
});
try { window.localStorage.getItem('__t'); } catch {
  Object.defineProperty(window, 'localStorage', { value: makeMemStorage(_memLS, true), configurable: true });
  Object.defineProperty(window, 'sessionStorage', { value: makeMemStorage(_memSS, false), configurable: true });
}
const _idbStores = new Map();
const _idbShim = {
  open(name) {
    window.__AUDIT__.idbOpens++;
    const req = {};
    if (!_idbStores.has(name)) _idbStores.set(name, new Map());
    const stores = _idbStores.get(name);
    const db = {
      objectStoreNames: { contains: (s) => stores.has(s) },
      createObjectStore: (s) => { if (!stores.has(s)) stores.set(s, new Map()); return {}; },
      close() {},
      transaction(sName) {
        window.__AUDIT__.idbTx++;
        if (!stores.has(sName)) stores.set(sName, new Map());
        const stMap = stores.get(sName);
        const tx = {
          oncomplete: null,
          onerror: null,
          objectStore() {
            return {
              get(k) {
                window.__AUDIT__.idbGets++;
                const r = { result: stMap.get(k), onsuccess: null, onerror: null };
                queueMicrotask(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                return r;
              },
              put(v) {
                window.__AUDIT__.idbPuts++;
                const key = v && (v.key ?? v.id);
                stMap.set(key, JSON.parse(JSON.stringify(v)));
                const r = { result: key, onsuccess: null, onerror: null };
                queueMicrotask(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                return r;
              },
              getAll() {
                const r = { result: Array.from(stMap.values()), onsuccess: null, onerror: null };
                queueMicrotask(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                return r;
              },
              delete(k) {
                stMap.delete(k);
                const r = { onsuccess: null, onerror: null };
                queueMicrotask(() => { r.onsuccess?.(); tx.oncomplete?.(); });
                return r;
              },
            };
          },
        };
        return tx;
      },
    };
    setTimeout(() => { req.onupgradeneeded?.({ target: { result: db } }); req.result = db; req.onsuccess?.({ target: { result: db } }); }, 0);
    return req;
  },
};
try { window.indexedDB.open('__probe'); } catch {
  Object.defineProperty(window, 'indexedDB', { value: _idbShim, configurable: true });
}

// === Heavy Stress SillyTavern Host Environment ===
const makeHeavyBookEntries = (prefix, count) => {
  const arr = [];
  for (let i = 0; i < count; i++) {
    arr.push({
      uid: i + 1,
      name: prefix + '_设定条目_' + (i + 1),
      comment: prefix + '_设定条目_' + (i + 1),
      enabled: true,
      strategy: { type: 'selective', keys: [prefix + '_kw_' + i] },
      keys: [prefix + '_kw_' + i],
      position: { type: 'before_character_definition', order: 100 + i },
      order: 100 + i,
      content: '这是重型测试世界书条目内容 ' + i + '。'.repeat(280),
    });
  }
  return arr;
};

const makeHeavyChat = (cardName, floors) => {
  const arr = [];
  for (let i = 0; i < floors; i++) {
    const isUser = i % 2 === 1;
    const statObj = {};
    for (let k = 0; k < 40; k++) statObj['attr_' + k] = (i + 1) * 10 + k;
    arr.push({
      is_user: isUser,
      name: isUser ? '玩家' : cardName,
      mes: isUser
        ? ('第' + i + '楼玩家行动输入')
        : ('第' + i + '楼剧情正文。'.repeat(120) + '\\n<div class="status-card">HP:100</div>'),
      variables: [{ stat_data: statObj }],
    });
  }
  return arr;
};

const BOOKS = {
  '林晚_世界书': makeHeavyBookEntries('林晚', 160),
  '苏青_世界书': makeHeavyBookEntries('苏青', 40),
};

const CARDS = [
  {
    name: '林晚',
    avatar: 'linwan.png',
    description: '林晚重型压力卡设定。'.repeat(180),
    personality: '理性冷静',
    scenario: '港城雨夜',
    first_mes: '雨落下来的时候，林晚站在港口。',
    data: {
      name: '林晚',
      character_book: { name: '林晚_世界书' },
      extensions: {
        world: '林晚_世界书',
        regex_scripts: [
          { id: 'rx_1', scriptName: '林晚状态栏渲染', findRegex: '/<status>/g', replaceString: '<iframe></iframe>', disabled: false, placement: [2] },
        ],
      },
    },
    chat: makeHeavyChat('林晚', 36),
  },
  {
    name: '苏青',
    avatar: 'suqing.png',
    description: '苏青测试卡设定。'.repeat(40),
    personality: '温柔细腻',
    scenario: '老街书店',
    first_mes: '书店的铃铛轻轻响了一声。',
    data: {
      name: '苏青',
      character_book: { name: '苏青_世界书' },
      extensions: { world: '苏青_世界书', regex_scripts: [] },
    },
    chat: makeHeavyChat('苏青', 8),
  },
];

let currentCharIdx = 0;
const eventHandlers = new Map();
const emitHostEvent = (ev, payload) => {
  (eventHandlers.get(ev) || []).forEach((fn) => { try { fn(payload); } catch {} });
};

window.eventSource = {
  on(ev, fn) {
    if (!eventHandlers.has(ev)) eventHandlers.set(ev, []);
    eventHandlers.get(ev).push(fn);
  },
  off(ev, fn) {
    const arr = eventHandlers.get(ev) || [];
    eventHandlers.set(ev, arr.filter((x) => x !== fn));
  },
  emit: emitHostEvent,
};
window.event_types = { CHAT_CHANGED: 'chat_id_changed', MESSAGE_RECEIVED: 'message_received', GENERATION_ENDED: 'generation_ended' };

window.SillyTavern = {
  getContext() {
    const c = CARDS[currentCharIdx];
    return {
      characterId: currentCharIdx,
      characters: CARDS,
      chat: c.chat,
      chatId: c.name + '_chat_1',
      name1: '玩家',
      name2: c.name,
      eventSource: window.eventSource,
      event_types: window.event_types,
      chatCompletionSettings: {
        prompts: [
          { identifier: 'main', name: 'Main Prompt', role: 'system', content: '主预设提示词内容。'.repeat(80), enabled: true },
          { identifier: 'nsfw', name: 'Auxiliary', role: 'system', content: '辅助规则。'.repeat(40), enabled: true },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'nsfw', enabled: true }] }],
      },
      extensionSettings: { regex: [], connectionManager: { profiles: [] } },
      saveSettingsDebounced() {},
      saveChat() { return Promise.resolve(); },
    };
  },
};

window.TavernHelper = {
  getWorldbookNames() { return Object.keys(BOOKS); },
  async getWorldbook(name) { return JSON.parse(JSON.stringify(BOOKS[name] || [])); },
  getCharWorldbookNames() {
    const c = CARDS[currentCharIdx];
    return { primary: c.data.extensions.world, additional: [] };
  },
  getPresetNames() { return ['默认预设A', '测试预设B']; },
  getLoadedPresetName() { return '默认预设A'; },
  getPreset(name) {
    return {
      name,
      prompts: window.SillyTavern.getContext().chatCompletionSettings.prompts,
      prompt_order: window.SillyTavern.getContext().chatCompletionSettings.prompt_order,
    };
  },
  getChatMessages(range) { return CARDS[currentCharIdx].chat; },
  getVariables() { return { stat_data: CARDS[currentCharIdx].chat.slice(-1)[0]?.variables?.[0]?.stat_data || {} }; },
};

window.__SWITCH_CARD__ = (idx) => {
  currentCharIdx = idx;
  emitHostEvent('chat_id_changed', CARDS[idx].name + '_chat_1');
};

// Controllable mock fetch for streaming/non-streaming
window.__MOCK_FETCH_MODE__ = 'nonstream';
window.__MOCK_FETCH_DELAY__ = 350;
window.__MOCK_FETCH_REPLY__ = '甲卡林晚的后台回复内容_UNIQUE_MARKER';
window.fetch = async (url, init) => {
  const body = init?.body ? JSON.parse(init.body) : {};
  window.__AUDIT__.fetchCalls.push({ url: String(url), stream: Boolean(body.stream), ts: Date.now() });
  const delay = window.__MOCK_FETCH_DELAY__;
  const replyText = window.__MOCK_FETCH_REPLY__;
  if (window.__MOCK_FETCH_MODE__ === 'stream' && body.stream) {
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        await new Promise((r) => setTimeout(r, Math.floor(delay / 2)));
        controller.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: replyText.slice(0, 10) } }] }) + '\\n\\n'));
        await new Promise((r) => setTimeout(r, Math.floor(delay / 2)));
        controller.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: replyText.slice(10) }, finish_reason: 'stop' }] }) + '\\n\\n'));
        controller.enqueue(enc.encode('data: [DONE]\\n\\n'));
        controller.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  await new Promise((r) => setTimeout(r, delay));
  return new Response(JSON.stringify({
    choices: [{ message: { content: replyText }, finish_reason: 'stop' }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

// Minimal jQuery shim if needed by script host mount
window.$ = window.jQuery = (sel) => {
  if (typeof sel === 'function') { setTimeout(sel, 0); return; }
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
  return {
    length: el ? 1 : 0,
    0: el,
    append(child) {
      if (!el) return this;
      if (typeof child === 'string') el.insertAdjacentHTML('beforeend', child);
      else if (child?.[0]) el.appendChild(child[0]);
      else if (child instanceof Node) el.appendChild(child);
      return this;
    },
    on(ev, fn) { if (el) el.addEventListener(ev, fn); return this; },
    off() { return this; },
    remove() { if (el) el.remove(); return this; },
    find(s) { return window.$(el ? el.querySelector(s) : null); },
  };
};
</script>

</body>
</html>`;
}

async function waitForJson(url, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const data = await new Promise((resolve, reject) => {
        http.get(url, (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
          });
        }).on('error', reject);
      });
      return data;
    } catch {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw new Error('Timed out waiting for ' + url);
}

async function runAuditForVersion(verLabel, jsonPath, runExtras = false) {
  const scriptObj = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const html = buildHostHtml(scriptObj.content);

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const debugPort = 19222 + Math.floor(Math.random() * 1000);
  const userDataDir = `/tmp/mkw-chrome-audit-${verLabel}-${Date.now()}`;

  const chrome = spawn('/usr/bin/chromium', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-proxy-server',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${debugPort}/json`);
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Performance.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
    const ft = await cdp.send('Page.getFrameTree');
    const frameId = ft.frameTree.frame.id;
    await cdp.send('Page.setDocumentContent', { frameId, html });
    await new Promise((r) => setTimeout(r, 200));
    // Execute host bootstrap script via Runtime.evaluate (setDocumentContent parses HTML without executing inline scripts on about:blank)
    await cdp.eval(scriptObj.content, false);
    await new Promise((r) => setTimeout(r, 500));

    // Seed 10 personas in real IndexedDB + configure valid mock endpoint
    await cdp.eval(`(async () => {
      // Seed real IndexedDB with 10 personas * 40 msgs + 5 episodes each
      const db = await new Promise((res, rej) => {
        const req = indexedDB.open('TR_TaopiWorkbench_DB', 2);
        req.onupgradeneeded = (e) => {
          const d = e.target.result;
          for (const s of ['snapshots', 'external_kb', 'origin_backups', 'kv_config']) {
            if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: s === 'kv_config' ? 'key' : 'id' });
          }
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
      const pids = ['P1','P2','P3','W1','W2','W3','W4','D1','D2','D3'];
      const tx = db.transaction('kv_config', 'readwrite');
      const st = tx.objectStore('kv_config');
      for (const pid of pids) {
        const msgs = [];
        for (let i = 0; i < 40; i++) {
          msgs.push({ ts: Date.now() - (40 - i) * 60000, role: i % 2 === 0 ? 'user' : 'assistant', text: pid + '私聊记录' + i + '内容'.repeat(20), cardName: '林晚', dept: 'chat' });
        }
        st.put({ key: 'persona_chat_v1::' + pid, value: { messages: msgs, updatedAt: Date.now() } });
        st.put({
          key: 'persona_long_v1::' + pid,
          value: {
            coreProfile: { habits: ['微辣火锅'], insideJokes: ['暗号'], promises: ['看电影'], milestones: ['50轮'] },
            episodes: Array.from({ length: 5 }, (_, k) => ({ id: 'ep_' + k, rangeLabel: '26/12/01', cards: ['林晚'], summary: '回忆卡内容'.repeat(40), keywords: ['火锅'], createdAt: Date.now() })),
            workHighlights: Array.from({ length: 10 }, (_, k) => ({ ts: Date.now(), cardName: '林晚', dept: 'chat', text: '工作高光' + k })),
            updatedAt: Date.now(),
          },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
      db.close();
      // Configure mock API endpoint in localStorage
      const cfgRaw = localStorage.getItem('trtp_wn_cfg_v1');
      if (cfgRaw) {
        const c = JSON.parse(cfgRaw);
        if (c.endpoints && c.endpoints[0]) {
          c.endpoints[0].baseUrl = 'https://mock.local/v1';
          c.endpoints[0].apiKey = 'sk-mock';
          c.endpoints[0].model = 'mock-model';
        }
        localStorage.setItem('trtp_wn_cfg_v1', JSON.stringify(c));
      }
    })()`);

    // Reset audit counters right after seeding
    await cdp.eval(`(() => {
      window.__AUDIT__.idbOpens = 0; window.__AUDIT__.idbTx = 0; window.__AUDIT__.idbGets = 0; window.__AUDIT__.idbPuts = 0;
      window.__AUDIT__.lsGets = 0; window.__AUDIT__.lsSets = 0; window.__AUDIT__.lsSetBytes = 0;
      window.__AUDIT__.longTasks = [];
    })()`, false);

    const snapMetrics = async () => {
      const m = await cdp.send('Performance.getMetrics');
      const map = Object.fromEntries(m.metrics.map((x) => [x.name, x.value]));
      const audit = await cdp.eval(`(() => ({
        errors: window.__AUDIT__.errors.slice(),
        unhandled: window.__AUDIT__.unhandled.slice(),
        longTasks: window.__AUDIT__.longTasks.slice(),
        idbOpens: window.__AUDIT__.idbOpens,
        idbTx: window.__AUDIT__.idbTx,
        idbGets: window.__AUDIT__.idbGets,
        idbPuts: window.__AUDIT__.idbPuts,
        lsGets: window.__AUDIT__.lsGets,
        lsSets: window.__AUDIT__.lsSets,
        lsSetBytes: window.__AUDIT__.lsSetBytes,
        domNodes: document.querySelectorAll('*').length,
      }))()`, false);
      return {
        heapMB: Number((map.JSHeapUsedSize / 1048576).toFixed(2)),
        nodes: map.Nodes,
        layouts: map.LayoutCount,
        recalcStyles: map.RecalcStyleCount,
        scriptDurMs: Math.round((map.ScriptDuration || 0) * 1000),
        ...audit,
      };
    };

    console.error(verLabel, 'BOOT:', await cdp.eval(`({ menu: !!document.querySelector('#trtp_wn_ext_menu_item'), errs: window.__AUDIT__.errors, unh: window.__AUDIT__.unhandled })`, false));
    const beforeOpen = await snapMetrics();

    // Open modal & measure
    const openElapsed = await cdp.eval(`(async () => {
      const t0 = performance.now();
      const btn = document.querySelector('#trtp_wn_ext_menu_item, [id*="moka"], #extensionsMenu > div, #extensionsMenu button');
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 500));
      return Math.round(performance.now() - t0);
    })()`);
    const afterOpen = await snapMetrics();

    // Switch through all 6 tabs and measure
    const tabTimings = await cdp.eval(`(async () => {
      const out = {};
      const tabs = Array.from(document.querySelectorAll('.tr-tab[data-tab]'));
      for (const tab of tabs) {
        const key = tab.getAttribute('data-tab');
        const t0 = performance.now();
        tab.click();
        await new Promise((r) => setTimeout(r, 200));
        out[key] = Math.round(performance.now() - t0);
      }
      return out;
    })()`);
    const afterTabs = await snapMetrics();

    // Switch card 3 times rapidly while modal is open
    const cardSwitchMs = await cdp.eval(`(async () => {
      const t0 = performance.now();
      window.__SWITCH_CARD__(1);
      await new Promise((r) => setTimeout(r, 150));
      window.__SWITCH_CARD__(0);
      await new Promise((r) => setTimeout(r, 150));
      window.__SWITCH_CARD__(1);
      await new Promise((r) => setTimeout(r, 150));
      window.__SWITCH_CARD__(0);
      await new Promise((r) => setTimeout(r, 150));
      return Math.round(performance.now() - t0);
    })()`);
    const afterCardSwitch = await snapMetrics();

    const report = {
      version: verLabel,
      openElapsedMs: openElapsed,
      deltaOpen: {
        idbTx: afterOpen.idbTx - beforeOpen.idbTx,
        idbGets: afterOpen.idbGets - beforeOpen.idbGets,
        lsGets: afterOpen.lsGets - beforeOpen.lsGets,
        lsSets: afterOpen.lsSets - beforeOpen.lsSets,
        lsSetBytes: afterOpen.lsSetBytes - beforeOpen.lsSetBytes,
        layouts: afterOpen.layouts - beforeOpen.layouts,
        recalcStyles: afterOpen.recalcStyles - beforeOpen.recalcStyles,
        scriptDurMs: afterOpen.scriptDurMs - beforeOpen.scriptDurMs,
        heapMB: afterOpen.heapMB,
        domNodes: afterOpen.domNodes,
        longTasksCount: afterOpen.longTasks.length - beforeOpen.longTasks.length,
        longTasks: afterOpen.longTasks.slice(beforeOpen.longTasks.length),
      },
      tabTimings,
      afterTabsDelta: {
        lsGets: afterTabs.lsGets - afterOpen.lsGets,
        lsSets: afterTabs.lsSets - afterOpen.lsSets,
        idbTx: afterTabs.idbTx - afterOpen.idbTx,
        layouts: afterTabs.layouts - afterOpen.layouts,
        scriptDurMs: afterTabs.scriptDurMs - afterOpen.scriptDurMs,
        heapMB: afterTabs.heapMB,
        domNodes: afterTabs.domNodes,
        longTasks: afterTabs.longTasks.slice(afterOpen.longTasks.length),
      },
      cardSwitchMs,
      afterCardSwitchDelta: {
        lsGets: afterCardSwitch.lsGets - afterTabs.lsGets,
        lsSets: afterCardSwitch.lsSets - afterTabs.lsSets,
        idbTx: afterCardSwitch.idbTx - afterTabs.idbTx,
        layouts: afterCardSwitch.layouts - afterTabs.layouts,
        scriptDurMs: afterCardSwitch.scriptDurMs - afterTabs.scriptDurMs,
        heapMB: afterCardSwitch.heapMB,
      },
      errors: afterCardSwitch.errors,
      unhandled: afterCardSwitch.unhandled,
    };

    if (runExtras) {
      // === Reproduce Image Bug 01-A (Background Reply Cross-Card) & 01-B (Clear Confirm Cross-Card) ===
      report.imageRepro = {};

      // Ensure on 策划 tab and seed Card B with 2 messages first
      const bug01b = await cdp.eval(`(async () => {
        const chatTab = document.querySelector('.tr-tab[data-tab="chat"]');
        if (chatTab) chatTab.click();
        await new Promise((r) => setTimeout(r, 150));

        // Switch to Card B (苏青) and send 1 message so Card B has 2 messages (user + assistant)
        window.__SWITCH_CARD__(1);
        await new Promise((r) => setTimeout(r, 250));
        window.__MOCK_FETCH_MODE__ = 'nonstream';
        window.__MOCK_FETCH_DELAY__ = 30;
        window.__MOCK_FETCH_REPLY__ = '乙卡苏青原有回复';
        const inp = document.querySelector('#tr_user_input');
        const sendBtn = document.querySelector('#tr_send_btn');
        inp.value = '乙卡苏青原有提问';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 300));
        const cardBCountBefore = document.querySelectorAll('#tr_chat_log .tr-msg').length;

        // Switch to Card A (林晚), click clear ONCE (arms 4s confirm), close modal, switch to Card B, reopen, click clear ONCE
        window.__SWITCH_CARD__(0);
        await new Promise((r) => setTimeout(r, 250));
        const clearBtn = document.querySelector('#tr_clear_chat_btn');
        clearBtn.click(); // 1st click on Card A
        const txtAfter1 = clearBtn.textContent;
        const closeBtn = document.querySelector('#tr_close_btn');
        if (closeBtn) closeBtn.click();
        await new Promise((r) => setTimeout(r, 100));
        const txtAfterClose = clearBtn.textContent;
        window.__SWITCH_CARD__(1); // switch to Card B within 4s
        await new Promise((r) => setTimeout(r, 150));
        const fab = document.querySelector('#trtp_wn_ext_menu_item');
        if (fab) fab.click();
        await new Promise((r) => setTimeout(r, 200));
        const countAfterReopen = document.querySelectorAll('#tr_chat_log .tr-msg').length;
        clearBtn.click(); // 1st click on Card B!
        const txtAfterCardBClick = clearBtn.textContent;
        await new Promise((r) => setTimeout(r, 200));
        const cardBCountAfter = document.querySelectorAll('#tr_chat_log .tr-msg').length;
        return { cardBCountBefore, countAfterReopen, cardBCountAfter, txtAfter1, txtAfterClose, txtAfterCardBClick, leakedClear: cardBCountBefore > 0 && cardBCountAfter === 0 };
      })()`);
      report.imageRepro.bug01B_clearConfirmCrossCard = bug01b;

      // Bug 01-A: Background reply cross-card (non-stream & stream)
      const bug01a = await cdp.eval(`(async () => {
        // Re-seed Card B with 1 round
        window.__SWITCH_CARD__(1);
        await new Promise((r) => setTimeout(r, 200));
        window.__MOCK_FETCH_MODE__ = 'nonstream';
        window.__MOCK_FETCH_DELAY__ = 30;
        window.__MOCK_FETCH_REPLY__ = '乙卡原本的回复_KEEP_ME';
        const inp = document.querySelector('#tr_user_input');
        const sendBtn = document.querySelector('#tr_send_btn');
        inp.value = '乙卡原本提问';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 300));

        // Switch to Card A, start slow STREAM generation, close modal, switch to Card B, reopen modal before stream finishes
        window.__SWITCH_CARD__(0);
        await new Promise((r) => setTimeout(r, 250));
        window.__MOCK_FETCH_MODE__ = 'stream';
        window.__MOCK_FETCH_DELAY__ = 500;
        window.__MOCK_FETCH_REPLY__ = '甲卡林晚流式串卡回复_LEAKED_FROM_A';
        inp.value = '甲卡流式提问';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        document.querySelector('#tr_close_btn')?.click();
        await new Promise((r) => setTimeout(r, 50));
        window.__SWITCH_CARD__(1);
        await new Promise((r) => setTimeout(r, 50));
        document.querySelector('#trtp_wn_ext_menu_item')?.click();
        await new Promise((r) => setTimeout(r, 700));
        const cardBTextAfterStream = document.querySelector('#tr_chat_log')?.innerText || '';
        return {
          leakedIntoCardB: cardBTextAfterStream.includes('LEAKED_FROM_A'),
          overwroteCardBOriginal: !cardBTextAfterStream.includes('KEEP_ME'),
          cardBExcerpt: cardBTextAfterStream.slice(0, 260),
        };
      })()`);
      report.imageRepro.bug01A_backgroundReplyCrossCard = bug01a;

      // Bug 02: Mobile short screen / keyboard open (390 x 320)
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 320, deviceScaleFactor: 2, mobile: true });
      await new Promise((r) => setTimeout(r, 300));
      const bug02 = await cdp.eval(`(() => {
        window.dispatchEvent(new Event('resize'));
        const modal = document.querySelector('#trtp_wn_modal');
        const inp = document.querySelector('#tr_user_input');
        const send = document.querySelector('#tr_send_btn');
        const mr = modal?.getBoundingClientRect();
        const ir = inp?.getBoundingClientRect();
        const sr = send?.getBoundingClientRect();
        return {
          viewport: { w: window.innerWidth, h: window.innerHeight },
          modalRect: mr ? { top: Math.round(mr.top), bottom: Math.round(mr.bottom), h: Math.round(mr.height) } : null,
          inputRect: ir ? { top: Math.round(ir.top), bottom: Math.round(ir.bottom), h: Math.round(ir.height) } : null,
          sendRect: sr ? { top: Math.round(sr.top), bottom: Math.round(sr.bottom), w: Math.round(sr.width), h: Math.round(sr.height) } : null,
          sendCutOff: sr ? sr.bottom > window.innerHeight : true,
          inputCutOff: ir ? ir.bottom > window.innerHeight : true,
        };
      })()`, false);
      report.imageRepro.bug02_mobileShortScreen390x320 = bug02;

      // Bug 03: Desktop narrow modal (width: 290px)
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 250));
      const bug03 = await cdp.eval(`(() => {
        const modal = document.querySelector('#trtp_wn_modal');
        if (modal) modal.style.width = '290px';
        const mr = modal?.getBoundingClientRect();
        const closeBtn = document.querySelector('#tr_close_btn');
        const resetBtn = document.querySelector('#tr_reset_rect_btn');
        const cr = closeBtn?.getBoundingClientRect();
        const rr = resetBtn?.getBoundingClientRect();
        return {
          modalRight: mr ? Math.round(mr.right) : 0,
          modalWidth: mr ? Math.round(mr.width) : 0,
          closeRect: cr ? { left: Math.round(cr.left), right: Math.round(cr.right) } : null,
          resetRect: rr ? { left: Math.round(rr.left), right: Math.round(rr.right) } : null,
          closeClipped: Boolean(mr && cr && cr.right > mr.right + 1),
          resetClipped: Boolean(mr && rr && rr.right > mr.right + 1),
        };
      })()`, false);
      report.imageRepro.bug03_desktopNarrow290px = bug03;
    }


      // === 6-Department Full & Phase 3 Regression Audit ===
      report.sixDeptAudit = {};

      // Restore desktop width first
      await cdp.eval(`(() => { const m = document.querySelector('#trtp_wn_modal'); if (m) m.style.width = ''; })()`, false);
      await new Promise((r) => setTimeout(r, 150));

      // 1. 统筹 (preset)
      report.sixDeptAudit.preset = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="preset"]')?.click();
        await new Promise((r) => setTimeout(r, 250));
        const panel = document.querySelector('.tr-pane[data-pane="preset"]');
        const basketBtn = panel?.querySelector('#tr_ps_basket_toggle, [id*="basket"]');
        const hasInput = !!panel?.querySelector('textarea');
        const hasSend = !!panel?.querySelector('#tr_ps_send_btn');
        return {
          visible: !!panel && getComputedStyle(panel).display !== 'none',
          hasInput,
          hasSend,
          basketBtnText: basketBtn?.textContent?.trim()?.slice(0, 60) || '',
        };
      })()`);

      // 2. 策划 (chat) — floor 0~0 + draft isolation
      report.sixDeptAudit.chat = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="chat"]')?.click();
        await new Promise((r) => setTimeout(r, 200));
        window.__SWITCH_CARD__(0);
        await new Promise((r) => setTimeout(r, 200));
        const inp = document.querySelector('#tr_user_input');
        inp.value = '甲卡未发送草稿_ONLY_A';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        window.__SWITCH_CARD__(1);
        await new Promise((r) => setTimeout(r, 200));
        const cardBDraft = document.querySelector('#tr_user_input')?.value || '';
        window.__SWITCH_CARD__(0);
        await new Promise((r) => setTimeout(r, 200));
        const cardADraftRestored = document.querySelector('#tr_user_input')?.value || '';
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        return {
          draftIsolatedOnCardB: !cardBDraft.includes('ONLY_A'),
          draftRestoredOnCardA: cardADraftRestored.includes('ONLY_A'),
        };
      })()`);

      // 3. 质检 (diag) — 8 ARIA switches + master-off dimming + 回滚已应用
      report.sixDeptAudit.diag = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="diag"]')?.click();
        await new Promise((r) => setTimeout(r, 250));
        const panel = document.querySelector('.tr-pane[data-pane="diag"]');
        const toggleBtn = panel?.querySelector('#tr_diag_auto_toggle_btn, .mkw-ad-toggle, button[data-action="toggle-auto-diag"], summary, [id*="auto"]');
        if (panel && panel.querySelectorAll('[role="switch"]').length === 0) { const btns = Array.from(panel.querySelectorAll('button, summary')); const hit = btns.find((b) => /自动诊断|诊断设置|自动检查/.test(b.textContent || '')); if (hit) hit.click(); else if (toggleBtn) toggleBtn.click(); }
        await new Promise((r) => setTimeout(r, 200));
        const switches = Array.from(panel?.querySelectorAll('[role="switch"]') || []);
        const ariaComplete = switches.length >= 8 && switches.every((el) => !!el.getAttribute('aria-label') && (el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-checked') === 'false'));
        // Turn master switch off if it's currently on, then check child dimming
        const master = switches[0];
        if (master && master.getAttribute('aria-checked') === 'true') {
          master.click();
          await new Promise((r) => setTimeout(r, 150));
        }
        const switchesAfterOff = Array.from(panel?.querySelectorAll('[role="switch"]') || []);
        const disabledChildren = switchesAfterOff.filter((el) => el.getAttribute('aria-disabled') === 'true').length;
        const dimmedTextPresent = (panel?.innerText || '').includes('总开关已关');
        // Turn master back on
        if (switchesAfterOff[0] && switchesAfterOff[0].getAttribute('aria-checked') === 'false') {
          switchesAfterOff[0].click();
          await new Promise((r) => setTimeout(r, 100));
        }
        return {
          visible: !!panel && getComputedStyle(panel).display !== 'none',
          switchCount: switches.length,
          ariaComplete,
          disabledChildrenWhenMasterOff: disabledChildren,
          dimmedTextPresent,
        };
      })()`);

      // 4. 选角 (taopi)
      report.sixDeptAudit.taopi = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="taopi"]')?.click();
        await new Promise((r) => setTimeout(r, 250));
        const panel = document.querySelector('.tr-pane[data-pane="taopi"]');
        return {
          visible: !!panel && getComputedStyle(panel).display !== 'none',
          hasContent: (panel?.innerText || '').trim().length > 20,
        };
      })()`);

      // 5. 图库 (album)
      report.sixDeptAudit.album = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="album"]')?.click();
        await new Promise((r) => setTimeout(r, 250));
        const panel = document.querySelector('.tr-pane[data-pane="album"]');
        const html = panel?.innerHTML || '';
        return {
          visible: !!panel && getComputedStyle(panel).display !== 'none',
          hasOldPhoneCopy: html.includes('存到手机'),
        };
      })()`);

      // 6. 运维 (settings)
      report.sixDeptAudit.settings = await cdp.eval(`(async () => {
        document.querySelector('.tr-tab[data-tab="settings"]')?.click();
        await new Promise((r) => setTimeout(r, 250));
        const panel = document.querySelector('.tr-pane[data-pane="settings"]');
        const sel = panel?.querySelector('#tr_preset_select, select');
        const hasMemOverview = (panel?.innerText || '').includes('记忆') || (panel?.innerHTML || '').includes('mem');
        return {
          visible: !!panel && getComputedStyle(panel).display !== 'none',
          defaultPresetValue: sel ? sel.value : null,
          defaultPresetOptions: sel ? sel.options.length : 0,
          hasMemOverview,
        };
      })()`);


      // === Heavy Card-Switch -> Album & Taopi Latency Audit ===
      report.cardSwitchAlbumTaopiAudit = await cdp.eval(`(async () => {
        // Seed 300B KB fast meta (simulating 25,000-entry offline Atlas KB already downloaded)
        localStorage.setItem('st_moka_external_kb_meta_v1', JSON.stringify({
          loaded: true, isCloud: true, schemaVersion: 2, hasTraits: true, version: 'v2026.12', count: 25480, name: '《同人图鉴》云端库', updatedAt: '2026-12-12'
        }));
        const beforeOpens = window.__AUDIT__.idbOpens;
        const beforeTx = window.__AUDIT__.idbTx;
        const beforeLong = window.__AUDIT__.longTasks.length;

        const t0 = performance.now();
        window.__SWITCH_CARD__(1);
        document.querySelector('.tr-tab[data-tab="album"]')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const tAlbum1 = Math.round(performance.now() - t0);

        const t1 = performance.now();
        document.querySelector('.tr-tab[data-tab="taopi"]')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const tTaopi1 = Math.round(performance.now() - t1);

        const t2 = performance.now();
        window.__SWITCH_CARD__(0);
        document.querySelector('.tr-tab[data-tab="album"]')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const tAlbum2 = Math.round(performance.now() - t2);

        const t3 = performance.now();
        document.querySelector('.tr-tab[data-tab="taopi"]')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const tTaopi2 = Math.round(performance.now() - t3);

        const kbTxt = document.querySelector('#tr_local_kb_status')?.textContent || '';
        return {
          tAlbum1Ms: tAlbum1,
          tTaopi1Ms: tTaopi1,
          tAlbum2Ms: tAlbum2,
          tTaopi2Ms: tTaopi2,
          deltaIdbOpens: window.__AUDIT__.idbOpens - beforeOpens,
          deltaIdbTx: window.__AUDIT__.idbTx - beforeTx,
          deltaLongTasks: window.__AUDIT__.longTasks.length - beforeLong,
          kbStatusRenderedFast: kbTxt.includes('25,480'),
          errors: window.__AUDIT__.errors.slice(),
        };
      })()`);

    return report;
  } finally {
    try { cdp?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  const r9 = await runAuditForVersion('1.8.11', path.join(OUTPUT_DIR, '幕后工坊1.8.11.json'), true);
  console.log(JSON.stringify({ v189: r9 }, null, 2));
})();
