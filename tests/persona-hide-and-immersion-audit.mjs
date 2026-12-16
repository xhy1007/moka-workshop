import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

if (!fs.existsSync('/usr/bin/chromium')) { console.log('⏭ 跳过：当前环境未检测到 /usr/bin/chromium（需要真实浏览器/CDP 环境）'); process.exit(0); }

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_PATH = path.join(ROOT, 'dist', 'moka-workshop.json');

const bundle = JSON.parse(fs.readFileSync(BUNDLE_PATH, 'utf8'));
const scriptCode = bundle.content;

// ===== Part 1: Static + Prompt Immersion & Fuzzy-Time Audit =====
assert.equal(scriptCode.includes('此前早期对话压缩备忘录'), false, '策划页不应再含系统黑话「压缩备忘录」');
assert.equal(scriptCode.includes('<历史对话压缩摘要>'), false, '统筹页不应再含系统黑话「压缩摘要」');
assert.equal(scriptCode.includes('此前早期诊断压缩备忘录'), false, '质检页不应再含系统黑话「压缩备忘录」');
assert.equal(scriptCode.includes('近期封存的回忆卡（不可变长期记忆）'), false, '个人记忆不应再含「封存回忆卡/不可变长期记忆」');
assert.equal(scriptCode.includes('被勾起的更早封存回忆卡'), false, '个人记忆不应再含「更早封存回忆卡」');
assert.ok(scriptCode.includes('绝不能精确报出几点几分'), '必须包含严禁精确报几点几分的真人化时间约束');
assert.ok(scriptCode.includes('大概早上八点多'), '必须给出自然口语时间示例');
assert.ok(scriptCode.includes('严禁在台词中说出这些词'), '必须包含严禁说系统词的防破壁约束');

// ===== Part 2: Real Chromium Extreme Hide + Persistence Reload + Topbar/About Audit =====
function startStubServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function launchChrome(userDataDir) {
  const chrome = spawn('/usr/bin/chromium', [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-proxy-server',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let wsUrl = '';
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !wsUrl) {
    await new Promise((r) => setTimeout(r, 150));
    const portFile = path.join(userDataDir, 'DevToolsActivePort');
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      const port = Number(lines[0]);
      if (port) {
        const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) wsUrl = page.webSocketDebuggerUrl;
      }
    }
  }
  if (!wsUrl) throw new Error('Chrome CDP launch failed');
  return { chrome, wsUrl };
}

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


async function connectCdp(wsUrl) {
  const ws = new MiniWS(wsUrl);
  await ws.connect();
  let seq = 0;
  const pending = new Map();
  ws.onMessage = (raw) => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, returnByValue = true) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval error');
    }
    return r.result?.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

const userDataDir = `/tmp/mkw_hide_audit_${Date.now()}`;
fs.mkdirSync(userDataDir, { recursive: true });
const { server } = await startStubServer();
const { chrome, wsUrl } = await launchChrome(userDataDir);
let cdp;

try {
  cdp = await connectCdp(wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  const frameTree = await cdp.send('Page.getFrameTree');
  await cdp.send('Page.setDocumentContent', {
    frameId: frameTree.frameTree.frame.id,
    html: '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;}</style></head><body><div id="extensionsMenu"></div></body></html>',
  });

  // Bootstrap mock SillyTavern host
  await cdp.evaluate(`(() => {
        const _lsMap = new Map();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k) => (_lsMap.has(String(k)) ? _lsMap.get(String(k)) : null),
        setItem: (k, v) => _lsMap.set(String(k), String(v)),
        removeItem: (k) => _lsMap.delete(String(k)),
        clear: () => _lsMap.clear(),
      },
    });
    const _idbDbs = new Map();
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: {
        open: (name) => {
          const req = {};
          setTimeout(() => {
            if (!_idbDbs.has(name)) {
              const stores = new Map();
              const db = {
                objectStoreNames: { contains: (s) => stores.has(s) },
                createObjectStore: (s, opts) => { stores.set(s, { keyPath: opts?.keyPath || 'key', data: new Map() }); },
                transaction: (names) => {
                  const tx = { oncomplete: null, onerror: null };
                  tx.objectStore = (s) => {
                    if (!stores.has(s)) stores.set(s, { keyPath: 'key', data: new Map() });
                    const st = stores.get(s);
                    return {
                      put: (val) => {
                        const cloned = structuredClone(val);
                        st.data.set(cloned[st.keyPath], cloned);
                        const r = {}; setTimeout(() => r.onsuccess?.(), 0); return r;
                      },
                      get: (k) => {
                        const r = {};
                        setTimeout(() => { r.result = st.data.has(k) ? structuredClone(st.data.get(k)) : undefined; r.onsuccess?.(); }, 0);
                        return r;
                      },
                      getAll: () => {
                        const r = {};
                        setTimeout(() => { r.result = Array.from(st.data.values()).map((v) => structuredClone(v)); r.onsuccess?.(); }, 0);
                        return r;
                      },
                      count: (k) => {
                        const r = {};
                        setTimeout(() => { r.result = k !== undefined ? (st.data.has(k) ? 1 : 0) : st.data.size; r.onsuccess?.(); }, 0);
                        return r;
                      },
                      delete: (k) => { st.data.delete(k); const r = {}; setTimeout(() => r.onsuccess?.(), 0); return r; },
                    };
                  };
                  setTimeout(() => tx.oncomplete?.(), 5);
                  return tx;
                },
                close: () => {},
              };
              _idbDbs.set(name, db);
              req.result = db;
              req.onupgradeneeded?.({ target: { result: db } });
            } else {
              req.result = _idbDbs.get(name);
            }
            req.onsuccess?.();
          }, 0);
          return req;
        },
      },
    });
    const cards = [
      { name: '林晚', avatar: 'linwan.png', data: { extensions: { world: '林晚_主书' } } },
      { name: '苏青', avatar: 'suqing.png', data: { extensions: { world: '苏青_主书' } } },
    ];
    let curIdx = 0;
    window.__SWITCH_CARD__ = (idx) => { curIdx = idx; };
    window.SillyTavern = {
      getContext: () => ({
        characterId: curIdx,
        characters: cards,
        chat: [{ is_user: false, mes: '开场白' }],
        eventSource: { on() {}, off() {}, emit() {} },
        event_types: { CHAT_CHANGED: 'chat_id_changed' },
      }),
    };
    window.TavernHelper = {
      getWorldbookNames: async () => ['林晚_主书', '苏青_主书'],
      getWorldbook: async () => ({ entries: {} }),
    };
    window.$ = (sel) => {
      if (typeof sel === 'function') { sel(); return; }
      if (typeof sel === 'string') {
        const el = document.querySelector(sel);
        return {
          length: el ? 1 : 0,
          0: el,
          append: (c) => {
            if (!el) return;
            if (typeof c === 'string') el.insertAdjacentHTML('beforeend', c);
            else if (c instanceof Node) el.appendChild(c);
          },
          find: (s) => window.$(s),
          on: () => {},
        };
      }
      return { length: 0, append() {}, on() {} };
    };
    window.jQuery = window.$;
  })()`, false);

  // Inject compiled v1.8.14 script with exposed internal probe hook for persistence/persona verification
  const instrumented = scriptCode.replace(
    "if (typeof jQuery === 'function') {",
    `window.__AUDIT_PROBE__ = {
      saveCardChatSession, loadCardChatSession,
      saveDiagChatSession, loadDiagChatSession,
      MKW_Personas,
      getChatHistory: () => chatHistory,
      setChatHistory: (h) => { chatHistory = h; },
      renderChatLog,
      syncCardChatSession,
      openModal, closeModal,
    };
    if (typeof jQuery === 'function') {`
  );
  await cdp.evaluate(instrumented, false);

  // Run extreme tests inside real Chromium
  const report = await cdp.evaluate(`(async () => {
    const P = window.__AUDIT_PROBE__;
    P.MKW_Personas.setEnabled(true);

    // === TEST 1: Mobile 390x844 Topbar flat buttons + About Popover ===
    P.openModal();
    await new Promise(r => setTimeout(r, 120));
    const modal = document.querySelector('#trtp_wn_modal');
    const mRect = modal.getBoundingClientRect();
    const aboutBtn = modal.querySelector('#tr_about_btn');
    const resetBtn = modal.querySelector('#tr_reset_rect_btn');
    const themeBtn = modal.querySelector('#tr_theme_btn');
    const closeBtn = modal.querySelector('#tr_close_btn');
    const moreBtn = modal.querySelector('#tr_hd_more_btn');
    const aboutPop = modal.querySelector('#tr_about_pop');

    const mobileTopbar = {
      aboutVisible: getComputedStyle(aboutBtn).display !== 'none',
      resetVisible: getComputedStyle(resetBtn).display !== 'none',
      themeVisible: getComputedStyle(themeBtn).display !== 'none',
      moreHidden: getComputedStyle(moreBtn).display === 'none',
      closeNotOverflow: closeBtn.getBoundingClientRect().right <= mRect.right + 1,
    };
    aboutBtn.click();
    await new Promise(r => setTimeout(r, 20));
    mobileTopbar.aboutOpensOnClick = aboutPop.classList.contains('open');
    modal.querySelector('#tr_about_close')?.click();

    // === TEST 2: Narrow 290px window -> '...' menu -> '📖 使用说明' opens (no bubbling instant close!) ===
    modal.classList.add('tr-narrow-win');
    await new Promise(r => setTimeout(r, 20));
    const narrowMoreVisible = getComputedStyle(moreBtn).display !== 'none';
    moreBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const moreMenuOpened = modal.querySelector('#tr_hd_more_pop')?.classList.contains('open');
    modal.querySelector('#tr_more_about_btn')?.click();
    await new Promise(r => setTimeout(r, 30));
    const narrowAboutOpened = aboutPop.classList.contains('open');
    modal.querySelector('#tr_about_close')?.click();
    modal.classList.remove('tr-narrow-win');

    // === TEST 3: Extreme Persistence Reload Hide Test (Card Chat & Diag Chat) ===
    const t0 = Date.now() - 86400000;
    const mixedCardMsgs = [
      { id: 'u1', role: 'user', content: 'W1_CASUAL_USER_SECRET_1', ts: t0 + 1000 },
      { id: 'a1', role: 'assistant', content: 'W1_CASUAL_REPLY_SECRET_1', _isPureChat: true, routeKind: 'casual', speaker: { id: 'W1', name: '温辞' }, ts: t0 + 2000 },
      { id: 'u2', role: 'user', content: 'W2_WORK_USER_PUBLIC', ts: t0 + 3000 },
      { id: 'a2', role: 'assistant', content: 'W2_WORK_REPLY_PUBLIC', _isPureChat: false, routeKind: 'work', speaker: { id: 'W2', name: '陆烬' }, ts: t0 + 4000 },
      { id: 'n1', role: 'notice', isMemNotice: true, memNoticeType: 'persona', targetPersonaId: 'W1', content: '个人记忆已压缩 · 温辞' },
      { id: 'n2', role: 'notice', isMemNotice: true, memNoticeType: 'work', content: '工作记忆已压缩' },
      { id: 'u3', role: 'user', content: 'W3_CASUAL_USER_SECRET_3', ts: t0 + 5000 },
      { id: 'a3', role: 'assistant', content: 'W3_CASUAL_REPLY_SECRET_3', _isPureChat: true, routeKind: 'casual', speaker: { id: 'W3', name: '白雾眠' }, ts: t0 + 6000 },
      { id: 'e1', role: 'assistant', isError: true, content: '网络超时错误消息', ts: t0 + 7000 },
      { id: 'u4', role: 'user', content: 'W2_CASUAL_USER_SECRET_2', ts: t0 + 8000 },
      { id: 'a4', role: 'assistant', content: 'W2_CASUAL_REPLY_SECRET_2', _isPureChat: true, routeKind: 'casual', speaker: { id: 'W2', name: '陆烬' }, ts: t0 + 9000 },
      { id: 'n3', role: 'notice', isMemNotice: true, memNoticeType: 'persona', targetPersonaId: 'W2', content: '个人记忆已压缩 · 陆烬' },
    ];
    await P.saveCardChatSession('linwan.png', mixedCardMsgs, 'old_sum');
    // Simulate full page reload by loading back from IDB/LS fresh!
    const reloadedCard = await P.loadCardChatSession('linwan.png');
    const h = reloadedCard.history;

    const checkView = (pid) => {
      P.MKW_Personas.setActivePersona('chat', pid, 'linwan.png');
      const flags = P.MKW_Personas.computeVisibleMessageFlags(h, 'chat', 'linwan.png');
      const visible = h.filter((_, idx) => flags[idx]).map((m) => m.content);
      return visible;
    };
    const w1Vis = checkView('W1');
    const w2Vis = checkView('W2');
    const w4Vis = checkView('W4');
    const workCountAfterReload = P.MKW_Personas.extractWorkMessagesForCompression(h).length;

    // Same persistence reload test for Diag
    const mixedDiagMsgs = [
      { id: 'du1', role: 'user', content: 'D1_CASUAL_Q', timestamp: t0 + 1000 },
      { id: 'da1', role: 'assistant', content: 'D1_CASUAL_A', _isPureChat: true, routeKind: 'casual', speaker: { id: 'D1', name: '季明' }, timestamp: t0 + 2000 },
      { id: 'dn1', role: 'notice', isMemNotice: true, memNoticeType: 'persona', targetPersonaId: 'D1', content: '个人记忆已压缩 · 季明' },
      { id: 'du2', role: 'user', content: 'D2_WORK_Q', timestamp: t0 + 3000 },
      { id: 'da2', role: 'assistant', content: 'D2_WORK_A', _isPureChat: false, routeKind: 'work', speaker: { id: 'D2', name: '谢知微' }, timestamp: t0 + 4000 },
    ];
    await P.saveDiagChatSession('diag_linwan', mixedDiagMsgs, '');
    const reloadedDiag = await P.loadDiagChatSession('diag_linwan');
    P.MKW_Personas.setActivePersona('diag', 'D2', '');
    const d2Flags = P.MKW_Personas.computeVisibleMessageFlags(reloadedDiag.history, 'diag', '');
    const d2Vis = reloadedDiag.history.filter((_, idx) => d2Flags[idx]).map((m) => m.content);

    // === TEST 4: 70-msg Windowed Pagination + Load More + Switch Persona (0 Leak in Real DOM!) ===
    const bigHist = [];
    for (let i = 0; i < 15; i++) {
      bigHist.push({ id: 'bw1u'+i, role: 'user', content: 'BIG_W1_CASUAL_U_' + i, ts: t0 + i * 100 });
      bigHist.push({ id: 'bw1a'+i, role: 'assistant', content: 'BIG_W1_CASUAL_A_' + i, _isPureChat: true, routeKind: 'casual', speaker: { id: 'W1', name: '温辞' }, ts: t0 + i * 100 + 10 });
    }
    for (let i = 0; i < 10; i++) {
      bigHist.push({ id: 'bw2u'+i, role: 'user', content: 'BIG_W2_CASUAL_U_' + i, ts: t0 + 2000 + i * 100 });
      bigHist.push({ id: 'bw2a'+i, role: 'assistant', content: 'BIG_W2_CASUAL_A_' + i, _isPureChat: true, routeKind: 'casual', speaker: { id: 'W2', name: '陆烬' }, ts: t0 + 2000 + i * 100 + 10 });
    }
    for (let i = 0; i < 10; i++) {
      bigHist.push({ id: 'bwku'+i, role: 'user', content: 'BIG_WORK_U_' + i, ts: t0 + 4000 + i * 100 });
      bigHist.push({ id: 'bwka'+i, role: 'assistant', content: 'BIG_WORK_A_' + i, _isPureChat: false, routeKind: 'work', speaker: { id: 'W2', name: '陆烬' }, ts: t0 + 4000 + i * 100 + 10 });
    }
    document.querySelector('.tr-tab[data-tab="chat"]')?.click();
    await new Promise(r => setTimeout(r, 80));
    P.setChatHistory(bigHist);
    P.MKW_Personas.setActivePersona('chat', 'W1', 'linwan.png');
    P.renderChatLog(modal);
    const chatBox = modal.querySelector('#tr_chat_log');
    const domBeforeExpand = chatBox.textContent || '';
    const loadMoreBtn = chatBox.querySelector('#tr_wb_load_more_btn');
    const hasLoadMoreBefore = Boolean(loadMoreBtn);
    const loadMoreText = loadMoreBtn?.textContent || '';
    const w2LeakedBeforeExpand = domBeforeExpand.includes('BIG_W2_CASUAL');
    loadMoreBtn?.click();
    const domAfterExpand = chatBox.textContent || '';
    const w2LeakedAfterExpand = domAfterExpand.includes('BIG_W2_CASUAL');
    const w1FirstVisibleAfterExpand = domAfterExpand.includes('BIG_W1_CASUAL_U_0');

    // Switch to W2 in real DOM
    P.MKW_Personas.setActivePersona('chat', 'W2', 'linwan.png');
    P.renderChatLog(modal);
    const domW2 = chatBox.textContent || '';
    const w1LeakedInW2 = domW2.includes('BIG_W1_CASUAL');
    const w2PresentInW2 = domW2.includes('BIG_W2_CASUAL_A_9');

    return {
      mobileTopbar,
      narrowMenu: { narrowMoreVisible, moreMenuOpened, narrowAboutOpened },
      reloadedCardHide: {
        w1HasOwnCasual: w1Vis.includes('W1_CASUAL_REPLY_SECRET_1') && w1Vis.includes('个人记忆已压缩 · 温辞'),
        w1HidesW2W3: !w1Vis.some(x => x.includes('W2_CASUAL') || x.includes('W3_CASUAL') || x.includes('个人记忆已压缩 · 陆烬')),
        w1SeesWork: w1Vis.includes('W2_WORK_REPLY_PUBLIC') && w1Vis.includes('工作记忆已压缩'),
        w2HasOwnCasual: w2Vis.includes('W2_CASUAL_REPLY_SECRET_2') && w2Vis.includes('个人记忆已压缩 · 陆烬'),
        w2HidesW1W3: !w2Vis.some(x => x.includes('W1_CASUAL') || x.includes('W3_CASUAL') || x.includes('个人记忆已压缩 · 温辞')),
        w4SeesZeroCasual: !w4Vis.some(x => x.includes('CASUAL') || x.includes('个人记忆已压缩')),
        w4SeesWork: w4Vis.includes('W2_WORK_REPLY_PUBLIC') && w4Vis.includes('工作记忆已压缩'),
        workCountAfterReload,
        tsPreserved: h.some(m => Number(m.ts) > 0),
      },
      reloadedDiagHide: {
        d2HidesD1CasualAndNotice: !d2Vis.some(x => x.includes('D1_CASUAL') || x.includes('个人记忆已压缩 · 季明')),
        d2SeesWork: d2Vis.includes('D2_WORK_A'),
      },
      windowedPaginationHide: {
        hasLoadMoreBefore,
        loadMoreText,
        w2LeakedBeforeExpand,
        w2LeakedAfterExpand,
        w1FirstVisibleAfterExpand,
        w1LeakedInW2,
        w2PresentInW2,
      },
    };
  })()`);

  console.log(JSON.stringify(report, null, 2));

  // Strict assertions
  assert.equal(report.mobileTopbar.aboutVisible, true);
  assert.equal(report.mobileTopbar.resetVisible, true);
  assert.equal(report.mobileTopbar.themeVisible, true);
  assert.equal(report.mobileTopbar.moreHidden, true);
  assert.equal(report.mobileTopbar.closeNotOverflow, true);
  assert.equal(report.mobileTopbar.aboutOpensOnClick, true);

  assert.equal(report.narrowMenu.narrowMoreVisible, true);
  assert.equal(report.narrowMenu.moreMenuOpened, true);
  assert.equal(report.narrowMenu.narrowAboutOpened, true);

  assert.equal(report.reloadedCardHide.w1HasOwnCasual, true);
  assert.equal(report.reloadedCardHide.w1HidesW2W3, true);
  assert.equal(report.reloadedCardHide.w1SeesWork, true);
  assert.equal(report.reloadedCardHide.w2HasOwnCasual, true);
  assert.equal(report.reloadedCardHide.w2HidesW1W3, true);
  assert.equal(report.reloadedCardHide.w4SeesZeroCasual, true);
  assert.equal(report.reloadedCardHide.w4SeesWork, true);
  assert.equal(report.reloadedCardHide.workCountAfterReload, 2, '只有 1 轮(2条)真正的工作消息应被计入工作轮数，重载后的闲聊绝不能混入');
  assert.equal(report.reloadedCardHide.tsPreserved, true);

  assert.equal(report.reloadedDiagHide.d2HidesD1CasualAndNotice, true);
  assert.equal(report.reloadedDiagHide.d2SeesWork, true);

  assert.equal(report.windowedPaginationHide.hasLoadMoreBefore, true);
  assert.equal(report.windowedPaginationHide.w2LeakedBeforeExpand, false);
  assert.equal(report.windowedPaginationHide.w2LeakedAfterExpand, false);
  assert.equal(report.windowedPaginationHide.w1FirstVisibleAfterExpand, true);
  assert.equal(report.windowedPaginationHide.w1LeakedInW2, false);
  assert.equal(report.windowedPaginationHide.w2PresentInW2, true);

  console.log('EXTREME HIDE + IMMERSION + TOPBAR AUDIT: 100% PASSED!');
} finally {
  try { cdp?.close(); } catch {}
  try { chrome.kill('SIGKILL'); } catch {}
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
