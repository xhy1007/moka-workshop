/**
 * 《幕后工坊》v1.9.33 第一批（Batch 1）专项回归测试套件
 * 覆盖：
 *  - B1-UI: 多段闲聊气泡（方案 A）CSS + 三部门渲染标记
 *  - B1-RM: 策划页环境扫描卡片与冲突预警引擎彻底移除（保留统筹 scanEnvironmentAssets）
 *  - P1-01: presetAi json_set / set_field 原型链污染拦截
 *  - P1-02: getCurrentCharInfo 群聊入口防误绑（Gate 2 C-13）
 *  - P1-03: normalizeHelperEntry <-> toHelperEntries 保留 TavernHelper 高级字段
 *  - P1-04: checkDangerousCode 拦截 6 类 JS 绕过（解构/constructor/Reflect/createElement）
 *  - P1-05: normalizeCardBaseName 2KB 恶意未闭合括号 < 10ms 线性耗时（零 ReDoS）
 *  - P1-09: 图库 isSafeAlbumImageUrl 协议白名单拦截 XSS + savePhotoToDevice 安全打开
 *  - P1-13: 图库 ZIP 解压流式硬上限防御 ZIP 炸弹
 *  - P1-14: mergeRemoteLedger 合并后保持时间升序（oldest -> newest）
 *  - P1-15: SSE reader.read() 中途抛错与 AbortError 清理锁 + 脱敏日志
 *  - P1-16: focusout 不清空 data-mkw-dirty，前台云同步不覆盖未提交表单（Gate 2 C-08）
 *  - P1-17: compressPersonaMemoryIfNeeded 并发追加消息防丢失
 *  - P1-18: hydratePersonaMemory / hydrateAllPersonaMemories IDB 缺失时回退 localStorage
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { TransformStream as NodeTransformStream } from 'node:stream/web';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_PATH = path.join(ROOT, 'dist', 'moka-workshop.json');

const bundleObj = JSON.parse(fs.readFileSync(BUNDLE_PATH, 'utf8'));
const code = bundleObj.content;

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}\n     ${err?.stack || err}`);
    failed++;
  }
}

// 构造精简沙箱，将所有待测内部函数暴露到 __B1__
function bootBundleSandbox(extraCtx = {}) {
  const lsStore = new Map();
  const localStorage = {
    getItem: (k) => (lsStore.has(String(k)) ? lsStore.get(String(k)) : null),
    setItem: (k, v) => { lsStore.set(String(k), String(v)); },
    removeItem: (k) => { lsStore.delete(String(k)); },
    clear: () => lsStore.clear(),
    get length() { return lsStore.size; },
    key: (i) => Array.from(lsStore.keys())[i] ?? null,
    _map: lsStore,
  };
  const noop = () => {};
  const fakeEl = () => ({
    id: '', className: '', innerHTML: '', textContent: '', style: {}, dataset: {},
    children: [],
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, getAttribute: () => null,
    appendChild: noop, remove: noop,
    addEventListener: noop, removeEventListener: noop,
    querySelector: () => null, querySelectorAll: () => [],
  });
  const doc = {
    readyState: 'complete',
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: fakeEl,
    addEventListener: noop,
    removeEventListener: noop,
  };
  const ctx = {
    console, Date, Math, JSON, Object, Array, Map, Set, RegExp, Error, Promise,
    Uint8Array, DataView, ArrayBuffer, TextDecoder, TextEncoder, Blob, Response,
    DecompressionStream: class MockDeflateRawStream {
      constructor(fmt) {
        const inf = fmt === 'deflate-raw' ? zlib.createInflateRaw() : zlib.createInflate();
        const ts = new NodeTransformStream({
          transform(chunk, controller) {
            return new Promise((resolve, reject) => {
              const onData = (d) => { try { controller.enqueue(new Uint8Array(d)); } catch { try { inf.destroy(); } catch {} } };
              const onErr = (e) => { cleanup(); reject(e); };
              const cleanup = () => { inf.off('data', onData); inf.off('error', onErr); };
              inf.on('data', onData);
              inf.once('error', onErr);
              inf.write(Buffer.from(chunk), () => { cleanup(); resolve(); });
            });
          },
          flush(controller) {
            return new Promise((resolve, reject) => {
              const onData = (d) => { try { controller.enqueue(new Uint8Array(d)); } catch { try { inf.destroy(); } catch {} } };
              const onErr = (e) => reject(e);
              inf.on('data', onData);
              inf.once('error', onErr);
              inf.once('end', resolve);
              inf.end();
            });
          },
        });
        this.readable = ts.readable;
        this.writable = ts.writable;
      }
    },
    URL: globalThis.URL,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop, queueMicrotask,
    localStorage, sessionStorage: localStorage,
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000' },
    document: doc,
    fetch: async () => { throw new Error('unexpected fetch'); },
    SillyTavern: { getContext: () => ({ chat: [], characters: [], characterId: 0 }) },
    ...extraCtx,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.top = ctx;
  ctx.parent = ctx;
  vm.createContext(ctx);

  const probe = `
globalThis.__B1__ = {
  MKW_PresetAi,
  getCurrentCharInfo,
  normalizeHelperEntry,
  toHelperEntries,
  normalizeCardBaseName,
  checkDangerousCode,
  scanEnvironmentAssets,
  isSafeAlbumImageUrl,
  extractImagesFromRawMessage,
  albumExtractImagesFromZip,
  MKW_BackstageLedger,
  sendChatCompletion,
  getApiDiagLogs,
  compressPersonaMemoryIfNeeded,
  loadPersonaMemory,
  appendPersonaMemory,
  replacePersonaMemory,
  loadPersonaLongMemory,
  savePersonaLongMemory,
  hydratePersonaMemory,
  hydrateAllPersonaMemories,
  PERSONA_MEM_CACHE,
  PERSONA_LONG_CACHE,
  _hydratedPersonaIds,
  saveConfig,
  loadConfig,
};
`;
  const lastIdx = code.lastIndexOf('})();');
  assert.ok(lastIdx > 0);
  vm.runInContext(code.slice(0, lastIdx) + probe + code.slice(lastIdx), ctx, { filename: 'moka-workshop.json' });
  return { ctx, api: ctx.__B1__, localStorage };
}

// 构造合法 ZIP (Method 0 或 Method 8)
function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const rawBuf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const method = e.method ?? 0;
    const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const uncompSize = e.fakeUncompSize !== undefined ? e.fakeUncompSize : rawBuf.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(uncompSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(uncompSize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBuf, compBuf);
    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

console.log('\n========== 《幕后工坊》v1.9.33 Batch 1 专项回归审计 ==========');

// B1-UI & B1-RM
await check('B1-UI: 多段闲聊气泡（方案 A）CSS + 统筹/策划/质检三部门类标记完整且保留工作无框风格', () => {
  assert.ok(code.includes('#trtp_wn_modal .tr-msg.assistant') && code.includes('#trtp_wn_modal .tr-msg.ai') && code.includes('#trtp_wn_modal .mkw-ad-card'));
  assert.ok(code.includes('#trtp_wn_modal .tr-msg.ai.mkw-casual-seg'));
  assert.ok(code.includes('tr-msg ai mkw-casual-seg'));
  assert.ok(code.includes('tr-msg ${cls} mkw-casual-seg'));
  assert.ok(code.includes('mkw-ad-card${segCls}'));
});

await check('B1-RM: 策划页环境扫描卡片与冲突预警彻底移除，且保留统筹 scanEnvironmentAssets', async () => {
  for (const dead of ['tr_expert_env_card', 'tr_exp_scan_env_btn', 'renderExpertEnvScan', 'detectEnvironmentConflicts', 'buildGlobalAuthorizedContext', 'expertGlobalAuth']) {
    assert.equal(code.includes(dead), false, `不应残留已移除符号: ${dead}`);
  }
  const { api } = bootBundleSandbox();
  const scan = await api.scanEnvironmentAssets();
  assert.ok(scan && scan.globalAssets && scan.cardAssets);
  assert.equal(scan.conflicts, undefined);
});

// P1-01
await check('P1-01: json_set 与 set_field 彻底拦截 __proto__/constructor/prototype 原型链污染', () => {
  const { api } = bootBundleSandbox();
  const beforePolluted = ({}).polluted;
  const att = [{ name: 'test.json', content: JSON.stringify({ name: 'orig', prompts: [] }) }];
  const res1 = api.MKW_PresetAi.applyFileOperations(att, [
    {
      action: 'json_set',
      filename: 'test.json',
      sets: [
        { path: '__proto__.polluted', value: 'yes' },
        { path: 'constructor.prototype.polluted', value: 'yes' },
        { path: 'a.prototype.bad', value: 1 },
        { path: 'safe.nested', value: 'ok' },
      ],
    },
  ]);
  assert.equal(({}).polluted, beforePolluted, 'Object.prototype 绝不能被污染');
  assert.equal(res1[0].appliedCount, 1);
  assert.equal(res1[0].misses.length, 3);
  assert.equal(JSON.parse(res1[0].afterContent).safe.nested, 'ok');

  const res2 = api.MKW_PresetAi.applyFileOperations(att, [
    {
      action: 'preset_ops',
      filename: 'test.json',
      ops: [
        { action: 'set_field', path: '__proto__.polluted2', value: 'bad' },
        { action: 'set_field', path: 'constructor.prototype.polluted2', value: 'bad' },
        { action: 'set_field', path: 'name', value: 'renamed' },
      ],
    },
  ]);
  assert.equal(({}).polluted2, undefined, 'preset_ops set_field 绝不能污染原型链');
  assert.equal(JSON.parse(res2[0].afterContent).name, 'renamed');
  assert.equal(res2[0].misses.length, 2);
});

// P1-02 (Gate 2 C-13)
await check('P1-02 (Gate 2 C-13): 群聊场景 getCurrentCharInfo() 入口拦截 groupId，不误绑单人角色卡', () => {
  const { ctx, api } = bootBundleSandbox({
    this_chid: 0,
    SillyTavern: {
      getContext: () => ({
        groupId: 'grp_999',
        characterId: 0,
        name2: 'Alice',
        characters: [{ name: 'Alice', data: { extensions: { world: 'AliceBook' } } }],
      }),
    },
  });
  const info = api.getCurrentCharInfo();
  assert.equal(info.name, '');
  assert.equal(info.char, null);
  assert.equal(info.boundBook, '');

  // 切回单聊时正常识别
  ctx.SillyTavern.getContext = () => ({
    groupId: null,
    characterId: 0,
    name2: 'Alice',
    characters: [{ name: 'Alice', data: { extensions: { world: 'AliceBook' } } }],
  });
  const solo = api.getCurrentCharInfo();
  assert.equal(solo.name, 'Alice');
  assert.equal(solo.boundBook, 'AliceBook');
});

// P1-03
await check('P1-03: normalizeHelperEntry <-> toHelperEntries 保留 TavernHelper 高级字段不丢失', () => {
  const { api } = bootBundleSandbox();
  const rawEntry = {
    uid: 7,
    name: '高阶规则',
    enabled: true,
    content: '原始内容',
    strategy: {
      type: 'selective',
      keys: ['剑'],
      keys_secondary: { logic: 'not_all', keys: ['盾'] },
      scan_depth: 12,
    },
    position: {
      type: 'at_depth',
      role: 'assistant',
      depth: 2,
      order: 333,
    },
    probability: 65,
    recursion: { prevent_incoming: false, prevent_outgoing: true, delay_until: 3 },
    effect: { sticky: 4, cooldown: 2, delay: 1 },
  };
  const norm = api.normalizeHelperEntry(rawEntry, 0);
  norm.content = '修改后内容';
  const [back] = api.toHelperEntries({ '7': norm });
  assert.equal(back.content, '修改后内容');
  assert.equal(back.position.type, 'at_depth');
  assert.equal(back.position.role, 'assistant');
  assert.equal(back.position.depth, 2);
  assert.equal(back.position.order, 333);
  assert.equal(back.probability, 65);
  assert.equal(back.strategy.keys_secondary.logic, 'not_all');
  assert.equal(back.strategy.scan_depth, 12);
  assert.equal(JSON.stringify(back.recursion), JSON.stringify({ prevent_incoming: false, prevent_outgoing: true, delay_until: 3 }));
  assert.equal(JSON.stringify(back.effect), JSON.stringify({ sticky: 4, cooldown: 2, delay: 1 }));
});

// P1-04
await check('P1-04: checkDangerousCode 拦截解构/constructor赋值/Reflect.get/createElement(script) 等6类绕过', () => {
  const { api } = bootBundleSandbox();
  const attacks = [
    'const { eval: e } = window; e("1+1");',
    'const { localStorage: ls } = globalThis; ls.clear();',
    'const { Function: F } = self; F("return 1")();',
    'const ctor = ({}).constructor; ctor.constructor("alert(1)")();',
    'const fn = Reflect.get(window, "eval"); fn("1");',
    'const s = document.createElement("script"); document.body.appendChild(s);',
  ];
  for (const payload of attacks) {
    const blocked = api.checkDangerousCode(payload);
    assert.ok(blocked, `必须拦截高危载荷: ${payload}`);
  }
  assert.equal(api.checkDangerousCode('const el = document.createElement("div"); el.textContent = "hi";'), null, '普通 DOM 代码不应误杀');
});

// P1-05
await check('P1-05: normalizeCardBaseName 处理 2KB 恶意未闭合括号耗时 < 10ms（零 ReDoS）', () => {
  const { api } = bootBundleSandbox();
  assert.equal(api.normalizeCardBaseName('林晚（重制版 v2.1）'), '林晚');
  assert.equal(api.normalizeCardBaseName('Alice (v1.5) '), 'alice');
  const evil = '(' + 'a'.repeat(2048);
  const t0 = performance.now();
  const out = api.normalizeCardBaseName(evil);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 10, `2KB 未闭合括号耗时过高: ${elapsed.toFixed(2)}ms`);
  assert.equal(out.length, 2049);
});

// P1-09
await check('P1-09: 图库 isSafeAlbumImageUrl 拦截 javascript:/data:text/html/svg，放行安全图片 URL', () => {
  const { api } = bootBundleSandbox();
  assert.equal(api.isSafeAlbumImageUrl('javascript:alert(1)'), false);
  assert.equal(api.isSafeAlbumImageUrl('  JAVASCRIPT:alert(1)'), false);
  assert.equal(api.isSafeAlbumImageUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(api.isSafeAlbumImageUrl('data:image/svg+xml,<svg onload=alert(1)>'), false);
  assert.equal(api.isSafeAlbumImageUrl('//evil.com/x.png'), false);
  assert.equal(api.isSafeAlbumImageUrl('https://cdn.example.com/a.webp'), true);
  assert.equal(api.isSafeAlbumImageUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(api.isSafeAlbumImageUrl('/characters/a.png'), true);
  assert.equal(api.isSafeAlbumImageUrl('blob:https://example.com/123'), true);

  const extracted = api.extractImagesFromRawMessage({
    mes: '![x](javascript:alert(1)) ![y](data:text/html;base64,PHNjcmlwdD4=) ![z](https://ok.test/1.png)',
    extra: { media: [{ url: 'javascript:alert(2)' }, { url: 'data:image/svg+xml,<svg/>' }] },
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].src, 'https://ok.test/1.png');
});

// P1-13
await check('P1-13: albumExtractImagesFromZip 拦截超单图/超总大小 ZIP 炸弹并正常解包合规图片', async () => {
  const { api } = bootBundleSandbox();
  const smallPng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  // 构造 22MB 全零 deflate 数据（极高压缩比，模拟 ZIP 炸弹，且伪造 header uncompSize=100 绕过头部检查）
  const bombRaw = Buffer.alloc(22 * 1024 * 1024, 0);
  const zipBuf = buildZip([
    { name: 'ok_store.png', data: smallPng, method: 0 },
    { name: 'ok.png', data: smallPng, method: 8 },
    { name: 'bomb.png', data: bombRaw, method: 8, fakeUncompSize: 100 },
  ]);
  const fakeZipFile = { arrayBuffer: async () => zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.byteLength) };
  const files = await api.albumExtractImagesFromZip(fakeZipFile);
  const names = files.map((f) => f.name);
  assert.ok(names.includes('ok_store.png') && names.includes('ok.png'), `合规图片应被解包，实际: ${JSON.stringify(names)}`);
  assert.equal(names.includes('bomb.png'), false, 'ZIP 炸弹绝不能被解包');
});

// P1-14
await check('P1-14: mergeRemoteLedger 合并后保持时间升序（oldest -> newest），slice(-limit) 取最新', () => {
  const { api } = bootBundleSandbox();
  api.MKW_BackstageLedger.clear();
  api.MKW_BackstageLedger.record({ dept: 'preset', actor: '小橘', cardName: '卡A', summary: '第2条' });
  const changed = api.MKW_BackstageLedger.mergeRemoteLedger({
    data: [
      { id: 'r1', ts: 1000, dept: 'chat', actor: '苏编', summary: '最早1' },
      { id: 'r3', ts: Date.now() + 50000, dept: 'diag', actor: '微姐', summary: '最新3' },
    ],
  });
  assert.equal(changed, true);
  const recent = api.MKW_BackstageLedger.getRecent(10);
  assert.equal(recent.length, 3);
  assert.ok(recent[0].ts <= recent[1].ts && recent[1].ts <= recent[2].ts, '账本合并后必须保持严格升序');
  assert.equal(recent[recent.length - 1].summary, '最新3');
});

// P1-15
await check('P1-15: SSE reader.read() 中途断流抛错能释放 reader 锁、脱敏密钥并写入诊断日志', async () => {
  let released = false;
  let canceled = false;
  const { ctx, api } = bootBundleSandbox({
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader: () => ({
          read: async () => { throw new Error('socket reset Bearer sk-secret-1234567890abcdef'); },
          cancel: async () => { canceled = true; },
          releaseLock: () => { released = true; },
        }),
      },
    }),
  });
  const cfg = {
    apiMode: 'custom',
    activeEndpointId: 'ep1',
    endpoints: [{ id: 'ep1', name: 'Test', baseUrl: 'https://api.test/v1', apiKey: 'sk-secret-1234567890abcdef', model: 'gpt-4o', stream: true }],
  };
  let caught = null;
  try {
    await api.sendChatCompletion(cfg, [{ role: 'user', content: 'hi' }]);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '断流必须抛出异常');
  assert.equal(canceled, true, 'finally 必须调用 reader.cancel()');
  assert.equal(released, true, 'finally 必须调用 reader.releaseLock()');
  assert.equal(caught.message.includes('sk-secret-1234567890abcdef'), false, '异常信息必须脱敏 API Key');
  const logs = api.getApiDiagLogs();
  assert.ok(logs.some((l) => l.status === 'STREAM_ERR' && !String(l.rawSnippet || '').includes('sk-secret-1234567890abcdef')), '必须写入脱敏 STREAM_ERR 诊断日志');
});

// P1-16 (Gate 2 C-08)
await check('P1-16 (Gate 2 C-08): workbench/ui.js focusout 不清除 data-mkw-dirty，保护未提交输入', () => {
  const uiSrc = readWorkbenchUiSource(ROOT);
  assert.ok(!uiSrc.includes("modal.addEventListener('focusout', finishEdit)"), 'focusout 不得绑定清除 dirty 的 finishEdit');
  assert.ok(uiSrc.includes("t.matches?.('select, input[type=\"checkbox\"], input[type=\"radio\"]')"), '仅即时提交控件在 change 时清 dirty');
  assert.ok(uiSrc.includes("if (f?.dataset) delete f.dataset.mkwDirty;"), '显式保存 saveCurrentApiFields 时应清理已保存字段 dirty');
});

// P1-17
await check('P1-17: compressPersonaMemoryIfNeeded 异步压缩期间新追加消息零丢失', async () => {
  let fetchCalled = false;
  const { ctx, api } = bootBundleSandbox();
  // 写入 20 条消息（cycleRounds=10 => threshold=20），且在 LLM 请求期间并发追加 2 条新消息
  const baseTs = Date.now() - 60000;
  const seed = [];
  for (let i = 0; i < 20; i++) {
    seed.push({ role: i % 2 === 0 ? 'user' : 'assistant', text: `old_${i}`, ts: baseTs + i * 1000, cardName: '卡A' });
  }
  await api.replacePersonaMemory('P1', seed);
  ctx.fetch = async () => {
    fetchCalled = true;
    // 模拟异步压缩期间用户与 P1 又聊了 1 轮（2 条新消息）
    await api.appendPersonaMemory('P1', [
      { role: 'user', text: 'new_during_compress_u', ts: baseTs + 30000, cardName: '卡A' },
      { role: 'assistant', text: 'new_during_compress_a', ts: baseTs + 31000, cardName: '卡A' },
    ]);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              episode: { summary: '压缩摘要', keywords: ['测试'] },
              profilePatch: {},
            }),
          },
        }],
      }),
    };
  };
  const cfg = {
    apiMode: 'custom',
    activeEndpointId: 'ep1',
    endpoints: [{ id: 'ep1', name: 'T', baseUrl: 'https://api.test/v1', apiKey: 'sk-test', model: 'm', stream: false }],
    personaMemory: { mode: 'ai', cycleRounds: 10 },
  };
  const res = await api.compressPersonaMemoryIfNeeded('P1', '林小橘', cfg);
  assert.equal(fetchCalled, true);
  assert.equal(res.compressed, true, `Expected compressed=true, got ${JSON.stringify(res)}`);
  const after = await api.loadPersonaMemory('P1');
  assert.equal(after.length, 2, `压缩期间新追加的 2 条消息必须完整保留，实际 ${after.length}`);
  assert.equal(after[0].text, 'new_during_compress_u');
  assert.equal(after[1].text, 'new_during_compress_a');
});

// P1-18
await check('P1-18: hydrateAllPersonaMemories 在 IndexedDB 无记录时正确回退读取 localStorage（原话 + 长期记忆）', async () => {
  const { api, localStorage } = bootBundleSandbox({
    indexedDB: {
      open: () => {
        const req = {};
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            transaction: () => ({
              objectStore: () => ({
                get: () => {
                  const g = {};
                  queueMicrotask(() => { g.result = undefined; g.onsuccess?.(); });
                  return g;
                },
              }),
            }),
          };
          req.onsuccess?.();
        });
        return req;
      },
    },
  });
  // 预设 localStorage 备份，清空内存缓存与已水合集合
  localStorage.setItem('st_moka_persona_mem_v1::P1', JSON.stringify({
    messages: [{ role: 'user', text: 'ls_backup_msg', ts: 123456 }],
  }));
  localStorage.setItem('st_moka_persona_long_v1::P1', JSON.stringify({
    updatedAt: 987654,
    episodes: [{ id: 'ep1', rangeLabel: '26/12/14', summary: 'ls_long_ep', keywords: ['备份'] }],
  }));
  delete api.PERSONA_MEM_CACHE.P1;
  delete api.PERSONA_LONG_CACHE.P1;
  api._hydratedPersonaIds.clear();

  await api.hydrateAllPersonaMemories(true);
  assert.equal(api.PERSONA_MEM_CACHE.P1?.length, 1, 'IDB 缺失时原话必须回退读取 localStorage');
  assert.equal(api.PERSONA_MEM_CACHE.P1[0].text, 'ls_backup_msg');
  assert.equal(api.PERSONA_LONG_CACHE.P1?.episodes?.length, 1, 'IDB 缺失时长期记忆必须回退读取 localStorage');
  assert.equal(api.PERSONA_LONG_CACHE.P1.episodes[0].summary, 'ls_long_ep');
});

console.log(`\n========== Batch 1 专项回归汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
if (failed > 0) process.exit(1);
