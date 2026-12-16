import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';

const OUTPUT_DIR = '/working_dir/c_c47e0cac7eab6878/artifacts/file_generation/ttl=63d/output';
if (!fs.existsSync('/usr/bin/chromium')) { console.log('⏭ 跳过：当前环境未检测到 /usr/bin/chromium（需要真实浏览器/CDP 环境）'); process.exit(0); }
if (!fs.existsSync(OUTPUT_DIR)) { console.log('⏭ 跳过：当前环境缺少历史测试输出目录，需要真实浏览器/CDP 环境'); process.exit(0); }

class MiniWS {
  constructor(url) { this.url = new URL(url); this.buf = Buffer.alloc(0); }
  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.connect(Number(this.url.port) || 80, this.url.hostname, () => {
        socket.write([
          `GET ${this.url.pathname}${this.url.search} HTTP/1.1`,
          `Host: ${this.url.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13', '', '',
        ].join('\r\n'));
      });
      this.socket = socket;
      let upgraded = false;
      socket.on('error', (e) => { if (!upgraded) reject(e); });
      socket.on('data', (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!upgraded) {
          const idx = this.buf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          this.buf = this.buf.slice(idx + 4);
          upgraded = true;
          resolve();
        }
        while (this.buf.length >= 2) {
          const b0 = this.buf[0], b1 = this.buf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f, offset = 2;
          if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); offset = 4; }
          else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); offset = 10; }
          const ml = masked ? 4 : 0;
          if (this.buf.length < offset + ml + len) return;
          let payload = this.buf.slice(offset + ml, offset + ml + len);
          this.buf = this.buf.slice(offset + ml + len);
          if (opcode === 1) this.onMessage?.(payload.toString('utf8'));
          else if (opcode === 9) this._sendRaw(0x0a, payload);
        }
      });
    });
  }
  _sendRaw(opcode, buf) {
    const len = buf.length, mask = crypto.randomBytes(4);
    let h;
    if (len < 126) { h = Buffer.alloc(6); h[0] = 0x80 | opcode; h[1] = 0x80 | len; mask.copy(h, 2); }
    else if (len < 65536) { h = Buffer.alloc(8); h[0] = 0x80 | opcode; h[1] = 0x80 | 126; h.writeUInt16BE(len, 2); mask.copy(h, 4); }
    else { h = Buffer.alloc(14); h[0] = 0x80 | opcode; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(len), 2); mask.copy(h, 10); }
    const m = Buffer.alloc(len);
    for (let i = 0; i < len; i++) m[i] = buf[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([h, m]));
  }
  send(s) { this._sendRaw(0x01, Buffer.from(s, 'utf8')); }
  close() { try { this.socket.destroy(); } catch {} }
}

class CDP {
  constructor(wsUrl) { this.ws = new MiniWS(wsUrl); this.id = 1; this.pending = new Map(); }
  async connect() {
    await this.ws.connect();
    this.ws.onMessage = (msg) => {
      const o = JSON.parse(msg);
      if (o.id && this.pending.has(o.id)) {
        const { resolve, reject } = this.pending.get(o.id);
        this.pending.delete(o.id);
        if (o.error) reject(new Error(o.error.message || JSON.stringify(o.error)));
        else resolve(o.result);
      }
    };
  }
  send(method, params = {}) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, awaitPromise = true, returnByValue = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  close() { this.ws.close(); }
}

function buildExtremeHost(scriptCode) {
  const escScript = scriptCode.replace(/<\/script>/gi, '<\\/script>');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body><div id="extensionsMenu"></div><div id="chat"></div>
<script>
window.__BENCH__ = { errors: [], unhandled: [], longTasks: [], idbOpens: 0, idbTx: 0, idbGets: 0, wbLoads: 0, kbLoads: 0 };
window.addEventListener('error', (e) => window.__BENCH__.errors.push(String(e.message || e)));
window.addEventListener('unhandledrejection', (e) => window.__BENCH__.unhandled.push(String(e.reason?.message || e.reason || e)));
try {
  new PerformanceObserver((list) => {
    for (const ent of list.getEntries()) {
      window.__BENCH__.longTasks.push(Math.round(ent.duration));
    }
  }).observe({ entryTypes: ['longtask'] });
} catch {}

// Build 5 heavy cards (each 160 worldbook entries + 50 chat floors)
const CARD_NAMES = ['林晚', '苏青', '白露未晞', '顾沉', '沈知行'];
const makeEntries = (prefix) => Array.from({ length: 160 }, (_, i) => ({
  uid: i + 1, name: prefix + '_条目_' + (i + 1),
  strategy: { type: i < 20 ? 'constant' : 'selective', keys: [prefix, '关键词' + i] },
  content: '这是一段用于极端低配压测的设定文本内容，包含人物背景、剧情线索、地点描写与状态规则。'.repeat(6),
  enabled: true, position: { type: 'after_character_definition', order: 100 + i },
}));
const BOOKS = {};
for (const cn of CARD_NAMES) BOOKS[cn + '_主世界书'] = makeEntries(cn);
BOOKS['幕后工坊_通用套皮资料库'] = makeEntries('通用套皮').slice(0, 60).map((e, idx) => ({ ...e, name: '[' + CARD_NAMES[idx % 5] + '] 角色_' + idx }));

let curCardIdx = 0;
const listeners = {};
const eventSource = {
  on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
  removeListener: (ev, fn) => { if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn); },
  emit: (ev, ...args) => { for (const fn of (listeners[ev] || [])) { try { fn(...args); } catch {} } },
};
const event_types = { CHAT_CHANGED: 'chat_changed', CHARACTER_SELECTED: 'character_selected', MESSAGE_RECEIVED: 'message_received', CHARACTER_MESSAGE_RENDERED: 'character_message_rendered' };

const characters = CARD_NAMES.map((cn, idx) => ({
  name: cn, avatar: 'card_' + idx + '.png', description: '角色设定详情'.repeat(40),
  data: { name: cn, extensions: { world: cn + '_主世界书' } },
}));
const chatByCard = CARD_NAMES.map((cn) => Array.from({ length: 50 }, (_, i) => ({
  name: i % 2 === 0 ? '玩家' : cn, is_user: i % 2 === 0,
  mes: '第' + (i + 1) + '楼长剧情对话内容，模拟真实酒馆多楼层聊天记录负载。'.repeat(8),
})));

window.SillyTavern = {
  getContext: () => ({
    characterId: curCardIdx,
    characters,
    chat: chatByCard[curCardIdx],
    chatId: 'chat_' + curCardIdx,
    eventSource,
    event_types,
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
  }),
};
window.eventSource = eventSource;
window.event_types = event_types;
window.TavernHelper = {
  getWorldbookNames: () => Object.keys(BOOKS),
  getWorldbook: async (name) => {
    window.__BENCH__.wbLoads++;
    // Simulate realistic 20ms IPC/HTTP latency on mobile SillyTavern
    await new Promise((r) => setTimeout(r, 20));
    return BOOKS[name] || [];
  },
  replaceWorldbook: async () => true,
  getPreset: () => ({ name: '测试默认预设', prompts: Array.from({ length: 30 }, (_, i) => ({ identifier: 'p_' + i, name: '条目' + i, content: '提示词内容'.repeat(15), enabled: true })) }),
  getPresetNames: () => ['测试默认预设', '备用预设'],
  getChatMessages: () => chatByCard[curCardIdx],
};

window.__SWITCH_CARD__ = (idx) => {
  curCardIdx = idx;
  eventSource.emit('character_selected', idx);
  eventSource.emit('chat_changed', 'chat_' + idx);
};

// Seed EXTREME data directly into real browser IndexedDB BEFORE loading workshop!
window.__SEED_EXTREME__ = async () => {
  const idbPutAll = (dbName, ver, stores, writes) => new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, ver);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      for (const [sn, kp] of stores) {
        if (!db.objectStoreNames.contains(sn)) db.createObjectStore(sn, { keyPath: kp });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const storeNames = Array.from(new Set(writes.map((w) => w[0])));
      const tx = db.transaction(storeNames, 'readwrite');
      for (const [sn, val] of writes) tx.objectStore(sn).put(val);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  // 1. Seed 25,000-entry offline Atlas KB (~5MB) + 10 origin_backups + 300 msgs per dept!
  const shards = {};
  const shardOrder = [];
  for (let s = 0; s < 5; s++) {
    const sid = 's_' + s;
    shardOrder.push(sid);
    shards[sid] = {
      items: Array.from({ length: 5000 }, (_, i) => ({
        ctag: 'char_' + s + '_' + i,
        name: '同人角色_' + s + '_' + i,
        work: '作品_' + (i % 50),
        traits: (i % 63),
      })),
    };
  }
  const makeMsgs = (n, prefix) => Array.from({ length: n }, (_, i) => ({
    id: prefix + '_m_' + i,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: prefix + ' 第' + (i + 1) + '条消息：这是一段模拟真实长对话的内容，包含分析、修改意见和详细解释。'.repeat(4),
    timestamp: Date.now() - (n - i) * 60000,
    routeKind: i % 3 === 0 ? 'casual' : 'work',
  }));

  const mainWrites = [
    ['external_kb', { key: 'main_kb', name: '《同人图鉴》云端库', version: 'v2026.12', updatedAt: '2026-12-12', schemaVersion: 2, shardOrder, shardMap: shards }],
  ];
  // 10 heavy origin backups
  for (let i = 0; i < 10; i++) {
    mainWrites.push(['origin_backups', {
      id: 'ob_' + i, charAvatar: 'card_' + (i % 5) + '.png', charName: CARD_NAMES[i % 5],
      note: '自动封存_' + i, createdAt: Date.now() - i * 86400000,
      payload: 'X'.repeat(50000),
    }]);
  }
  // 300 msgs in 统筹 (preset_studio_chat_v1)
  mainWrites.push(['kv_config', { key: 'preset_studio_chat_v1', value: { history: makeMsgs(300, '统筹'), updatedAt: Date.now() } }]);
  // 300 msgs across 5 cards in 策划 (60/card) + 300 msgs across 5 cards in 质检 (60/card)
  for (let c = 0; c < 5; c++) {
    const ck = 'card_' + c + '.png';
    mainWrites.push(['kv_config', { key: 'wb_chat_v1::' + ck, value: { messages: makeMsgs(60, '策划_' + CARD_NAMES[c]), updatedAt: Date.now() } }]);
    mainWrites.push(['kv_config', { key: 'diag_session_v1::' + ck + '::chat_' + c, value: { history: makeMsgs(60, '质检_' + CARD_NAMES[c]), updatedAt: Date.now() } }]);
  }
  await idbPutAll('ST_Tongren_Taopi_DB_v1', 3, [
    ['kv_config', 'key'], ['snapshots', 'id'], ['external_kb', 'key'], ['origin_backups', 'id']
  ], mainWrites);

  // 2. Seed 10 Album Booklets × 30 Photos = 300 Photos with real 20KB Blobs & 50% NSFW!
  const fakeThumb = new Blob([new Uint8Array(20480)], { type: 'image/webp' });
  const albWrites = [];
  for (let a = 0; a < 10; a++) {
    const aid = 'alb_' + a;
    albWrites.push(['albums', { id: aid, cardKey: 'card_' + (a % 5) + '.png', cardName: CARD_NAMES[a % 5], name: a < 5 ? CARD_NAMES[a] : ('精选小册_' + (a + 1)), coverPhotoId: 'p_' + a + '_0', createdAt: Date.now() - a * 3600000 }]);
    for (let p = 0; p < 30; p++) {
      albWrites.push(['photos', {
        id: 'p_' + a + '_' + p, albumId: aid, sourceType: 'local', ratingId: p % 2 === 0 ? 'nsfw' : 'sfw',
        thumbBlob: fakeThumb, charName: CARD_NAMES[a % 5], tags: ['立绘'], createdAt: Date.now() - p * 1000,
      }]);
    }
  }
  await idbPutAll('ST_Moka_Album_DB_v1', 1, [
    ['albums', 'id'], ['ratings', 'id'], ['photos', 'id'], ['photo_blobs', 'id']
  ], albWrites);
};
</script>
<script>
window.__LOAD_WORKSHOP__ = () => new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = '/workshop.js';
  s.onload = () => resolve(true);
  s.onerror = (e) => reject(e);
  document.body.appendChild(s);
});
</script></body></html>`;
}

async function runExtreme(ver, jsonPath) {
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const html = buildExtremeHost('');
  const server = http.createServer((req, res) => {
    if (req.url === '/workshop.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(raw.content);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const userDataDir = `/tmp/mkw_ext_${ver}_${Date.now()}`;
  const dbgPort = 19300 + Math.floor(Math.random() * 500);
  const chrome = spawn('/usr/bin/chromium', [
    '--no-proxy-server',
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp;
  try {
    let wsUrl = '';
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const resp = await fetch(`http://127.0.0.1:${dbgPort}/json`);
        const pages = await resp.json();
        const p = pages.find((x) => x.type === 'page' && x.webSocketDebuggerUrl);
        if (p?.webSocketDebuggerUrl) { wsUrl = p.webSocketDebuggerUrl; break; }
      } catch {}
    }
    if (!wsUrl) throw new Error('Chrome failed to start');
    cdp = new CDP(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Performance.enable');
    const tree = await cdp.send('Page.getFrameTree');
    await cdp.send('Page.setDocumentContent', {
      frameId: tree.frameTree.frame.id,
      html: '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="extensionsMenu"></div><div id="chat"></div></body></html>',
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

    // Extract & run host bootstrap script directly via Runtime.evaluate
    const hostJs = html.split('<body><div id="extensionsMenu"></div><div id="chat"></div>\n<script>\n')[1].split('\n</script>')[0];
    // Add safe localStorage + realistic structured-clone IDB shim for opaque about:blank origin
    const idbShimJs = `
      const _ls = new Map();
      try { window.localStorage.getItem('__x'); } catch {
        Object.defineProperty(window, 'localStorage', {
          value: { getItem: (k) => _ls.has(String(k)) ? _ls.get(String(k)) : null, setItem: (k, v) => _ls.set(String(k), String(v)), removeItem: (k) => _ls.delete(String(k)), clear: () => _ls.clear() },
          configurable: true,
        });
      }
      const _dbs = new Map();
      const _idb = {
        open(name) {
          window.__BENCH__.idbOpens++;
          if (!_dbs.has(name)) _dbs.set(name, new Map());
          const stores = _dbs.get(name);
          const req = {};
          const db = {
            objectStoreNames: { contains: (s) => stores.has(s) },
            createObjectStore: (s) => { if (!stores.has(s)) stores.set(s, new Map()); return {}; },
            close() {},
            transaction(sNames) {
              window.__BENCH__.idbTx++;
              const tx = { oncomplete: null, onerror: null };
              tx.objectStore = (sn) => {
                if (!stores.has(sn)) stores.set(sn, new Map());
                const m = stores.get(sn);
                return {
                  get(k) {
                    if (sn === 'external_kb') window.__BENCH__.kbLoads++;
                    const r = {};
                    setTimeout(() => {
                      const v = m.get(k);
                      // Realistic structuredClone cost on main thread (mirrors real mobile IDB deserialization!)
                      r.result = v !== undefined ? structuredClone(v) : undefined;
                      r.onsuccess?.();
                      tx.oncomplete?.();
                    }, sn === 'external_kb' ? 15 : 2);
                    return r;
                  },
                  getAll() {
                    const r = {};
                    setTimeout(() => {
                      const arr = Array.from(m.values());
                      // Realistic structuredClone cost for full-table getAll (photos/origin_backups)!
                      r.result = arr.map((v) => structuredClone(v));
                      r.onsuccess?.();
                      tx.oncomplete?.();
                    }, 5);
                    return r;
                  },
                  put(val) {
                    const k = val.key ?? val.id ?? String(Math.random());
                    m.set(k, val);
                    const r = {};
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); }, 1);
                    return r;
                  },
                  delete(k) {
                    m.delete(k);
                    const r = {};
                    setTimeout(() => { r.onsuccess?.(); tx.oncomplete?.(); }, 1);
                    return r;
                  },
                };
              };
              return tx;
            },
          };
          setTimeout(() => { req.result = db; req.onupgradeneeded?.({ target: { result: db } }); req.onsuccess?.(); }, 1);
          return req;
        },
      };
      Object.defineProperty(window, 'indexedDB', { value: _idb, configurable: true });
    `;
    await cdp.eval(`window.__BENCH__ = { errors: [], unhandled: [], longTasks: [], idbOpens: 0, idbTx: 0, idbGets: 0, wbLoads: 0, kbLoads: 0 };` + idbShimJs, false, false);
    await cdp.eval(hostJs, false, false);

    // Seed extreme data unthrottled, then turn on 6x CPU throttling!
    await cdp.eval(`window.__SEED_EXTREME__()`);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });

    // Load workshop script under 6x CPU throttling!
    await cdp.eval(raw.content, false, false);
    await new Promise((r) => setTimeout(r, 500));

    // Reset telemetry right before FIRST OPEN
    await cdp.eval(`(() => {
      window.__BENCH__.longTasks = []; window.__BENCH__.idbOpens = 0; window.__BENCH__.idbTx = 0;
      window.__BENCH__.wbLoads = 0; window.__BENCH__.kbLoads = 0;
    })()`, false);

    // 1. FIRST OPEN under 6x CPU throttling
    const firstOpen = await cdp.eval(`(async () => {
      const t0 = performance.now();
      document.querySelector('#trtp_wn_ext_menu_item')?.click();
      await new Promise(r => setTimeout(r, 350));
      return {
        elapsedMs: Math.round(performance.now() - t0),
        longTasks: window.__BENCH__.longTasks.slice(),
        domNodes: document.querySelectorAll('*').length,
      };
    })()`);

    // Reset telemetry before 5-Card Rapid Switch + Spam Tab Clicking Torture Test
    await cdp.eval(`(() => {
      window.__BENCH__.longTasks = []; window.__BENCH__.idbOpens = 0; window.__BENCH__.idbTx = 0;
      window.__BENCH__.wbLoads = 0; window.__BENCH__.kbLoads = 0;
    })()`, false);

    // 2. EXTREME TORTURE: Switch across all 5 cards; on each card spam-click 8 tabs at 25ms intervals!
    const torture = await cdp.eval(`(async () => {
      const t0 = performance.now();
      const seq = ['preset', 'chat', 'diag', 'taopi', 'album', 'settings', 'taopi', 'album'];
      for (let c = 0; c < 5; c++) {
        window.__SWITCH_CARD__(c);
        for (const tab of seq) {
          document.querySelector('.tr-tab[data-tab="' + tab + '"]')?.click();
          await new Promise(r => setTimeout(r, 25));
        }
        await new Promise(r => setTimeout(r, 200));
      }
      // Final settle on taopi & album
      document.querySelector('.tr-tab[data-tab="taopi"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      document.querySelector('.tr-tab[data-tab="album"]')?.click();
      await new Promise(r => setTimeout(r, 250));
      return {
        totalElapsedMs: Math.round(performance.now() - t0),
        longTasksCount: window.__BENCH__.longTasks.length,
        maxLongTaskMs: window.__BENCH__.longTasks.reduce((m, x) => Math.max(m, x), 0),
        totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0),
        idbOpens: window.__BENCH__.idbOpens,
        idbTx: window.__BENCH__.idbTx,
        wbLoads: window.__BENCH__.wbLoads,
        kbLoads: window.__BENCH__.kbLoads,
        domNodes: document.querySelectorAll('*').length,
        errors: window.__BENCH__.errors.slice(),
        unhandled: window.__BENCH__.unhandled.slice(),
      };
    })()`);

    // 3. REPEATED OPEN/CLOSE TORTURE: Close & reopen modal 15 times (simulating frequent check-ins while playing ST)
    await cdp.eval(`(() => {
      window.__BENCH__.longTasks = []; window.__BENCH__.idbOpens = 0; window.__BENCH__.idbTx = 0;
      window.__BENCH__.wbLoads = 0; window.__BENCH__.kbLoads = 0;
    })()`, false);
    const repeatOpenClose = await cdp.eval(`(async () => {
      // settle on chat tab first
      document.querySelector('.tr-tab[data-tab="chat"]')?.click();
      await new Promise(r => setTimeout(r, 150));
      window.__BENCH__.longTasks = []; window.__BENCH__.idbTx = 0; window.__BENCH__.wbLoads = 0;
      const t0 = performance.now();
      for (let i = 0; i < 15; i++) {
        document.querySelector('#tr_close_btn')?.click();
        await new Promise(r => setTimeout(r, 20));
        document.querySelector('#moka_workshop_menu_item')?.click();
        await new Promise(r => setTimeout(r, 35));
      }
      await new Promise(r => setTimeout(r, 120));
      return {
        totalElapsedMs: Math.round(performance.now() - t0),
        longTasksCount: window.__BENCH__.longTasks.length,
        totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0),
        idbTx: window.__BENCH__.idbTx,
        wbLoads: window.__BENCH__.wbLoads,
        domNodes: document.querySelectorAll('*').length,
      };
    })()`);

    // 4. CONTINUOUS STREAM CHAT TORTURE: Simulate 200 streaming chunks inside chat tab (mutation observer counts DOM node recreations)
    await cdp.eval(`(() => {
      window.__BENCH__.longTasks = [];
    })()`, false);
    const continuousStream = await cdp.eval(`(async () => {
      const box = document.querySelector('#tr_chat_log');
      if (!box) return { skipped: true };
      let addedNodes = 0;
      const mo = new MutationObserver((muts) => {
        for (const m of muts) addedNodes += m.addedNodes.length;
      });
      mo.observe(box, { childList: true, subtree: true });
      const t0 = performance.now();
      const bubbles = box.querySelectorAll('.tr-msg');
      const lastBubble = bubbles[bubbles.length - 1];
      const hasStreamIdx = Boolean(lastBubble && lastBubble.hasAttribute('data-stream-idx'));
      const lastBody = lastBubble?.querySelector('.tr-msg-body');
      for (let k = 0; k < 120; k++) {
        if (hasStreamIdx && lastBody) {
          // v1.8.13 in-place stream update path
          lastBody.textContent = '流式生成第 ' + k + ' 段：正在精细调整角色卡设定与世界书触发词，保持剧情连贯性…'.repeat(3);
          box.scrollTop = box.scrollHeight;
        } else {
          // v1.8.11/v1.8.12 full innerHTML rebuild path on every stream tick
          box.innerHTML = box.innerHTML;
          box.scrollTop = box.scrollHeight;
        }
        if (k % 20 === 19) await new Promise(r => setTimeout(r, 5));
      }
      mo.disconnect();
      return {
        mode: hasStreamIdx ? 'in_place_textContent' : 'full_innerHTML_rebuild',
        totalElapsedMs: Math.round(performance.now() - t0),
        domNodesRecreated: addedNodes,
        longTasksCount: window.__BENCH__.longTasks.length,
        totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0),
      };
    })()`);

    const perfMetrics = await cdp.send('Performance.getMetrics');
    const pm = Object.fromEntries(perfMetrics.metrics.map((x) => [x.name, x.value]));
    return {
      version: ver,
      cpuThrottle: '6x (low-end mobile)',
      firstOpen,
      torture5Cards40TabSwitches: torture,
      repeatOpenClose15x: repeatOpenClose,
      continuousStream120Ticks: continuousStream,
      heapMB: Number((pm.JSHeapUsedSize / 1048576).toFixed(2)),
    };
  } finally {
    try { cdp?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

(async () => {
  const r11 = await runExtreme('1.8.11', path.join(OUTPUT_DIR, '幕后工坊1.8.11.json'));
  const r12 = await runExtreme('1.8.12', path.join(OUTPUT_DIR, '幕后工坊1.8.12.json'));
  const r13 = await runExtreme('1.8.13', path.join(OUTPUT_DIR, '幕后工坊1.8.13.json'));
  console.log(JSON.stringify({ v1811: r11, v1812: r12, v1813: r13 }, null, 2));
})();
