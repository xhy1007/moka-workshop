import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';

if (!fs.existsSync('/usr/bin/google-chrome') && !fs.existsSync('/usr/bin/chromium')) { console.log('⏭ 跳过：当前环境未检测到 Chrome/Chromium（需要真实浏览器/CDP 环境）'); process.exit(0); }

const scriptPath = process.argv[2];
if (!scriptPath || !fs.existsSync(scriptPath)) {
  console.error('Usage: node tests/heavy-gameplay-reopen-bench.mjs <path-to-dist-js>');
  process.exit(1);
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

function buildHeavyGameplayHost(scriptCode) {
  const escScript = scriptCode.replace(/<\/script>/gi, '<\\/script>');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
  body { margin: 0; font-family: sans-serif; background: #181a20; color: #e2e8f0; }
  #chat { max-width: 100vw; padding: 8px; }
  .mes { display: flex; gap: 8px; margin-bottom: 10px; padding: 10px; border-radius: 12px; background: #222630; box-shadow: 0 2px 6px rgba(0,0,0,.25); }
  .mes_avatar { width: 36px; height: 36px; border-radius: 50%; background: #334155; flex-shrink: 0; }
  .mes_body { flex: 1; min-width: 0; }
  .mes_status { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 8px; margin-top: 6px; border-radius: 8px; background: #1a1e28; }
  .mes_stat_cell { padding: 4px 6px; border-radius: 6px; background: #262c3a; font-size: 11px; }
</style>
</head>
<body><div id="extensionsMenu"></div><div id="chat"></div>
<script>
// In-memory localStorage & IDB shims for about:blank opaque origin
(() => {
  const lsStore = new Map();
  const lsShim = {
    getItem: (k) => (lsStore.has(String(k)) ? lsStore.get(String(k)) : null),
    setItem: (k, v) => { lsStore.set(String(k), String(v)); },
    removeItem: (k) => { lsStore.delete(String(k)); },
    clear: () => { lsStore.clear(); },
    key: (i) => Array.from(lsStore.keys())[i] ?? null,
    get length() { return lsStore.size; }
  };
  try { Object.defineProperty(window, 'localStorage', { value: lsShim, configurable: true }); } catch {}

  const dbs = new Map();
  function makeReq(valFn) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try { req.result = valFn(); req.onsuccess?.({ target: req }); }
      catch (e) { req.error = e; req.onerror?.({ target: req }); }
    });
    return req;
  }
  const idbShim = {
    open(name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        let rec = dbs.get(name);
        const isUpgrade = !rec || version > rec.version;
        if (!rec) { rec = { name, version, stores: new Map() }; dbs.set(name, rec); }
        const db = {
          name, version: rec.version,
          get objectStoreNames() {
            const arr = Array.from(rec.stores.keys());
            arr.contains = (n) => rec.stores.has(n);
            return arr;
          },
          createObjectStore(sn, opts = {}) {
            if (!rec.stores.has(sn)) rec.stores.set(sn, { keyPath: opts.keyPath || null, data: new Map() });
            return { createIndex() {} };
          },
          transaction(names, mode = 'readonly') {
            const tx = { oncomplete: null, onerror: null, onabort: null,
              objectStore(sn) {
                const st = rec.stores.get(sn) || { keyPath: null, data: new Map() };
                return {
                  get: (k) => makeReq(() => { const v = st.data.get(k); return v === undefined ? undefined : window.__RAW_SC(v); }),
                  getAll: () => makeReq(() => Array.from(st.data.values()).map(v => window.__RAW_SC(v))),
                  getAllKeys: () => makeReq(() => Array.from(st.data.keys())),
                  count: () => makeReq(() => st.data.size),
                  put: (v, k) => makeReq(() => { const key = st.keyPath ? v[st.keyPath] : k; st.data.set(key, window.__RAW_SC(v)); return key; }),
                  delete: (k) => makeReq(() => { st.data.delete(k); }),
                  clear: () => makeReq(() => { st.data.clear(); }),
                  index: () => ({ getAll: () => makeReq(() => []), getAllKeys: () => makeReq(() => []) })
                };
              }
            };
            queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
            return tx;
          },
          close() {}
        };
        req.result = db;
        if (isUpgrade) { rec.version = version; req.onupgradeneeded?.({ target: req }); }
        req.onsuccess?.({ target: req });
      });
      return req;
    }
  };
  try { Object.defineProperty(window, 'indexedDB', { value: idbShim, configurable: true }); } catch {}
})();

window.__BENCH__ = {
  errors: [], unhandled: [], longTasks: [],
  heavyVarClones: 0, getVariablesCalls: 0,
  presetLoadsWhileClosed: 0,
  diagRedrawsWhileClosed: 0
};
window.addEventListener('error', (e) => window.__BENCH__.errors.push(String(e.message || e)));
window.addEventListener('unhandledrejection', (e) => window.__BENCH__.unhandled.push(String(e.reason?.message || e.reason || e)));
try {
  new PerformanceObserver((list) => {
    for (const ent of list.getEntries()) window.__BENCH__.longTasks.push(Math.round(ent.duration));
  }).observe({ entryTypes: ['longtask'] });
} catch {}

// Instrument structuredClone to count heavy variable deep clones (> 10KB or containing stat_data)
const _origSC = window.structuredClone.bind(window);
window.__RAW_SC = _origSC;
window.structuredClone = function(v) {
  if (v && typeof v === 'object' && ('stat_data' in v || '背包' in v || '人际关系' in v)) {
    window.__BENCH__.heavyVarClones++;
  }
  return _origSC(v);
};

// Build a realistic heavy MVU stat_data (~1.1 MB JSON when serialized)
function makeHeavyStatData() {
  const inventory = {};
  for (let i = 0; i < 180; i++) {
    inventory['道具_' + i] = {
      名称: '星辉残片_' + i,
      数量: (i % 9) + 1,
      稀有度: i % 3 === 0 ? '史诗' : '精良',
      描述: '这是一段模拟长时间游玩后积累的详细装备与道具设定描述文本，包含词条效果、获取来源与剧情关联。'.repeat(18),
      属性加成: { 攻击: i * 2, 防御: i, 敏捷: i + 3, 精神: i + 5 }
    };
  }
  const npcs = {};
  for (let i = 0; i < 120; i++) {
    npcs['角色_' + i] = {
      姓名: 'NPC_' + i,
      好感度: 40 + (i % 60),
      当前位置: '王都第' + (i % 7 + 1) + '区',
      记忆碎片: Array.from({ length: 12 }, (_, j) => '第' + (j + 1) + '次互动记录：在酒馆大厅发生的详细剧情经过与对话细节。'.repeat(6))
    };
  }
  const quests = {};
  for (let i = 0; i < 80; i++) {
    quests['任务_' + i] = {
      标题: '支线任务_' + i,
      状态: i < 55 ? '已完成' : '进行中',
      日志: '任务进展记录与分支判定详情文本内容。'.repeat(16)
    };
  }
  return {
    stat_data: {
      主角: { 姓名: '林千尺', 等级: 42, HP: 1280, MP: 960, 金币: 38420, 当前章节: '第四幕·暗潮' },
      背包: inventory,
      人际关系: npcs,
      任务日志: quests
    }
  };
}

const heavyVars = makeHeavyStatData();
window.__BENCH__.heavyVarsSizeKB = Math.round(JSON.stringify(heavyVars).length / 1024);

// Build 150 heavy chat floors in DOM & ctx.chat
const chatEl = document.getElementById('chat');
const chatArr = [];
function appendHeavyFloor(idx) {
  const isUser = idx % 2 === 1;
  const mesText = (isUser ? '玩家行动：' : '角色长回复：') +
    '<think>内部思考过程' + idx + '，推演剧情发展与变量变化。' + '推演细节文本。'.repeat(25) + '</think>' +
    '夜色沉沉，雨滴打在石板路上发出细碎的回响。两人并肩穿过长廊，烛火在风里轻轻摇曳。'.repeat(25) +
    '<details><summary>状态栏</summary><table><tr><td>HP</td><td>1280</td><td>好感</td><td>88</td></tr></table></details>';
  chatArr.push({
    name: isUser ? '你' : '林晚',
    is_user: isUser,
    mes: mesText,
    swipe_id: 0,
    variables: isUser ? [] : [heavyVars]
  });
  const div = document.createElement('div');
  div.className = 'mes';
  div.innerHTML = '<div class="mes_avatar"></div><div class="mes_body">'
    + '<div class="mes_name"><b>' + (isUser ? '你' : '林晚') + '</b> #' + idx + '</div>'
    + '<p>' + '夜色沉沉，雨滴打在石板路上发出细碎的回响。两人并肩穿过长廊，烛火在风里轻轻摇曳。'.repeat(5) + '</p>'
    + '<div class="mes_status">'
    + '<div class="mes_stat_cell">HP: 1280/1280</div><div class="mes_stat_cell">MP: 960/960</div><div class="mes_stat_cell">好感: 88</div>'
    + '<div class="mes_stat_cell">位置: 王都长廊</div><div class="mes_stat_cell">时间: 深夜</div><div class="mes_stat_cell">天气: 细雨</div>'
    + '</div></div>';
  chatEl.appendChild(div);
}
for (let i = 0; i < 150; i++) appendHeavyFloor(i);
window.__appendHeavyFloor = appendHeavyFloor;

const listeners = {};
const eventSource = {
  on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
  emit(ev, ...args) { for (const fn of (listeners[ev] || [])) { try { fn(...args); } catch {} } },
  removeListener(ev, fn) { if (listeners[ev]) listeners[ev] = listeners[ev].filter(f => f !== fn); }
};
const event_types = {
  CHAT_CHANGED: 'chat_changed',
  CHARACTER_EDITED: 'character_edited',
  SETTINGS_UPDATED: 'settings_updated',
  PRESET_CHANGED: 'preset_changed',
  MESSAGE_RECEIVED: 'message_received',
  CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
  MESSAGE_UPDATED: 'message_updated'
};

const ctx = {
  characterId: 0,
  chatId: 'heavy_chat_001',
  characters: [
    { name: '林晚', avatar: 'linwan.png', description: '高冷剑修角色卡设定，含 MVU 变量系统。', data: { extensions: { world: '林晚世界书' } } },
    { name: '苏青', avatar: 'suqing.png', description: '医修角色卡设定，含 MVU 变量系统。', data: { extensions: { world: '苏青世界书' } } }
  ],
  chat: chatArr,
  chatMetadata: { variables: heavyVars },
  eventSource,
  event_types,
  saveMetadataDebounced() {}
};
window.SillyTavern = { getContext: () => ctx };
window.eventSource = eventSource;
window.event_types = event_types;

window.TavernHelper = {
  getVariables(opts) {
    window.__BENCH__.getVariablesCalls++;
    return heavyVars;
  },
  getWorldbookNames: () => ['林晚世界书', '苏青世界书'],
  getWorldbook: async () => Array.from({ length: 80 }, (_, i) => ({
    uid: i + 1, name: '条目_' + i, content: '设定内容'.repeat(10), enabled: true, strategy: { type: 'selective', keys: ['k' + i] }
  })),
  getCharWorldbookNames: () => ({ primary: ctx.characters[ctx.characterId].data.extensions.world, additional: [] }),
  getPresetNames: () => ['默认预设', '沉浸剧情预设'],
  getPreset: () => {
    const bd = document.getElementById('trtp_wn_backdrop');
    if (bd && !bd.classList.contains('open')) window.__BENCH__.presetLoadsWhileClosed++;
    return {
      prompts: Array.from({ length: 40 }, (_, i) => ({
        identifier: 'p_' + i, name: '提示词_' + i, enabled: true, role: 'system', content: '预设正文'.repeat(15)
      }))
    };
  }
};
</script>
<script>${escScript}</script>
</body></html>`;
}

async function main() {
  const scriptCode = fs.readFileSync(scriptPath, 'utf8');
  const html = buildHeavyGameplayHost(scriptCode);

  const port = 9300 + Math.floor(Math.random() * 400);
  const chrome = spawn('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    `--remote-debugging-port=${port}`, 'about:blank'
  ], { stdio: 'ignore' });

  let wsUrl = '';
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find(x => x.type === 'page');
      if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  if (!wsUrl) { chrome.kill(); throw new Error('Chrome failed to start'); }

  const cdp = new CDP(wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });

  const { frameTree } = await cdp.send('Page.getFrameTree');
  await cdp.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });

  await new Promise(r => setTimeout(r, 1500));

  const result = await cdp.eval(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const nextPaint = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const menuItem = document.querySelector('#trtp_wn_ext_menu_item');
    if (!menuItem) throw new Error('Menu item not mounted');

    // Step 1: First open -> switch to diag tab -> enable Auto-Diag -> close
    menuItem.click();
    await wait(300);
    const bd = document.getElementById('trtp_wn_backdrop');
    if (!bd || !bd.classList.contains('open')) throw new Error('Modal did not open');

    const diagTabBtn = document.querySelector('.tr-tab[data-tab="diag"]');
    diagTabBtn.click();
    await wait(450);

    // Enable auto-diag toggle if present
    const adToggle = document.querySelector('#mkw_ad_enabled');
    if (adToggle && !adToggle.checked) {
      adToggle.checked = true;
      adToggle.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(100);
    }

    // Observe hidden DOM mutations inside #mkw_diag_mount while closed
    const diagMount = document.getElementById('mkw_diag_mount');
    const obs = new MutationObserver(() => {
      if (!bd.classList.contains('open')) window.__BENCH__.diagRedrawsWhileClosed++;
    });
    if (diagMount) obs.observe(diagMount, { childList: true, subtree: true });

    document.getElementById('tr_close_btn').click();
    await wait(250);

    // Step 2: Simulate playing ST for a while while closed:
    // - 20 more heavy floors
    // - 15 SETTINGS_UPDATED + 10 PRESET_CHANGED + 5 MESSAGE_RECEIVED (AI turns)
    // - 1 chat/card switch while closed
    window.__BENCH__.longTasks = [];
    window.__BENCH__.heavyVarClones = 0;
    window.__BENCH__.getVariablesCalls = 0;
    window.__BENCH__.presetLoadsWhileClosed = 0;
    window.__BENCH__.diagRedrawsWhileClosed = 0;

    const gpStart = performance.now();
    for (let i = 0; i < 20; i++) {
      window.__appendHeavyFloor(150 + i);
      if (i % 2 === 0) window.eventSource.emit('settings_updated', {});
      if (i % 3 === 0) window.eventSource.emit('preset_changed', '沉浸剧情预设');
      if (i % 4 === 0 && (150 + i) % 2 === 0) {
        window.eventSource.emit('message_received', 150 + i);
      }
    }
    // Check if AutoDiag background pill appeared when MESSAGE_RECEIVED fired while closed!
    await wait(300);
    const pillEl = document.getElementById('mkw_ad_float_pill');
    const autoDiagBgActive = Boolean(pillEl && pillEl.style.display !== 'none');

    // Also simulate a card switch while closed
    const stCtx = window.SillyTavern.getContext();
    stCtx.characterId = 1;
    stCtx.chatId = 'heavy_chat_002';
    window.eventSource.emit('chat_changed', 'heavy_chat_002');
    await wait(900);

    const gameplayMs = Math.round(performance.now() - gpStart);
    const gameplaySummary = {
      elapsedMs: gameplayMs,
      heavyVarClones: window.__BENCH__.heavyVarClones,
      getVariablesCalls: window.__BENCH__.getVariablesCalls,
      diagRedrawsWhileClosed: window.__BENCH__.diagRedrawsWhileClosed,
      longTasksCount: window.__BENCH__.longTasks.length,
      maxLongTaskMs: window.__BENCH__.longTasks.length ? Math.max(...window.__BENCH__.longTasks) : 0,
      totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0),
      autoDiagBgActive
    };

    // Step 3: Reopen workshop on diag tab right after playing!
    window.__BENCH__.longTasks = [];
    window.__BENCH__.heavyVarClones = 0;
    window.__BENCH__.getVariablesCalls = 0;
    const t0 = performance.now();
    menuItem.click();
    await nextPaint();
    const reopenDiagMs = Math.round(performance.now() - t0);
    await wait(250);
    const reopenDiagSummary = {
      firstPaintMs: reopenDiagMs,
      heavyVarClones: window.__BENCH__.heavyVarClones,
      getVariablesCalls: window.__BENCH__.getVariablesCalls,
      longTasksCount: window.__BENCH__.longTasks.length,
      maxLongTaskMs: window.__BENCH__.longTasks.length ? Math.max(...window.__BENCH__.longTasks) : 0,
      totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0)
    };

    // Step 4: Switch to chat tab, set floorMode='recent' (20 floors), close, play 6 turns, reopen on chat tab
    document.querySelector('.tr-tab[data-tab="chat"]').click();
    await wait(250);
    const floorModeSel = document.querySelector('#tr_floor_mode');
    if (floorModeSel) {
      floorModeSel.value = 'recent';
      floorModeSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // Collapse #tr_ctx_opt_card (default user state)
    const ctxFold = document.querySelector('#tr_ctx_opt_card');
    if (ctxFold) ctxFold.open = false;
    await wait(150);
    document.getElementById('tr_close_btn').click();
    await wait(200);

    stCtx.characterId = 0;
    stCtx.chatId = 'heavy_chat_001';
    window.eventSource.emit('chat_changed', 'heavy_chat_001');
    await wait(850);

    window.__BENCH__.longTasks = [];
    window.__BENCH__.heavyVarClones = 0;
    const t1 = performance.now();
    menuItem.click();
    await nextPaint();
    const reopenChatMs = Math.round(performance.now() - t1);
    await wait(200);
    const reopenChatSummary = {
      firstPaintMs: reopenChatMs,
      heavyVarClones: window.__BENCH__.heavyVarClones,
      longTasksCount: window.__BENCH__.longTasks.length,
      maxLongTaskMs: window.__BENCH__.longTasks.length ? Math.max(...window.__BENCH__.longTasks) : 0,
      totalLongTaskMs: window.__BENCH__.longTasks.reduce((a, b) => a + b, 0)
    };

    // Step 5: Verify vars subtab still loads & renders variables cleanly when clicked
    diagTabBtn.click();
    await wait(250);
    const varsSubBtn = document.querySelector('.mkw-diag-subtab[data-subtab="vars"]');
    let varsLoadedOk = false;
    if (varsSubBtn) {
      varsSubBtn.click();
      await wait(300);
      varsLoadedOk = Boolean(document.querySelector('#mkw_ve_body') && document.getElementById('mkw_diag_mount').innerText.includes('主角'));
    }

    obs.disconnect();
    return {
      script: ${JSON.stringify(path.basename(scriptPath))},
      heavyVarsSizeKB: window.__BENCH__.heavyVarsSizeKB,
      totalChatFloors: stCtx.chat.length,
      totalDomNodes: document.querySelectorAll('*').length,
      gameplayWhileClosed: gameplaySummary,
      reopenOnDiagTab: reopenDiagSummary,
      reopenOnChatTab: reopenChatSummary,
      varsSubtabWorks: varsLoadedOk,
      errors: window.__BENCH__.errors,
      unhandled: window.__BENCH__.unhandled
    };
  })()`);

  console.log(JSON.stringify(result, null, 2));
  cdp.close();
  chrome.kill();
}

main().catch((e) => { console.error(e); process.exit(1); });
