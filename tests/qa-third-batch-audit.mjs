/**
 * 第三批 QA 修复专项回归（中转超时/重试策略、用户新增拖放上传、变量锁、albumLastRead、autoDiagPill 等）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_CODE = fs.readFileSync(path.join(ROOT, 'dist', 'moka-workshop.js'), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✅ ' + name);
  } catch (err) {
    failed++;
    failures.push({ name, err: err?.stack || String(err) });
    console.error('  ❌ ' + name + '\n     ' + (err?.message || err));
  }
}

function createSandbox(extraGlobals = {}) {
  const store = new Map();
  const localStorageMock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => store.clear(),
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  };
  const docStub = {
    body: { appendChild() {}, removeChild() {}, querySelector: () => null, querySelectorAll: () => [] },
    head: { appendChild() {}, removeChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, getAttribute: () => null,
      addEventListener() {}, removeEventListener() {},
      appendChild() {}, remove() {},
      querySelector: () => null, querySelectorAll: () => [],
    }),
    addEventListener() {}, removeEventListener() {},
  };
  const winStub = {
    localStorage: localStorageMock,
    sessionStorage: localStorageMock,
    document: docStub,
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000', pathname: '/' },
    innerWidth: 390,
    innerHeight: 844,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    console, Date, Math, JSON, Map, Set, WeakMap, Promise,
    Uint8Array, TextEncoder, TextDecoder, URL, Blob, AbortController,
    Error, TypeError, RegExp, Array, Object, Number, String, Boolean,
  };
  winStub.window = winStub;
  winStub.top = winStub;
  winStub.parent = winStub;
  winStub.self = winStub;
  winStub.globalThis = winStub;
  Object.assign(winStub, extraGlobals);

  const marker = 'boot();';
  const idx = BUNDLE_CODE.lastIndexOf(marker);
  assert.ok(idx > 0, 'boot() marker must exist');
  const hook = [
    'window.__QA3__ = {',
    '  EXT_VERSION,',
    '  MKW_PresetAi, MKW_PresetTools, MKW_AutoDiagPill,',
    '  sendChatCompletion, sendModuleChatCompletion, sendCasualChatCompletion,',
    '  serializeConfigForSync,',
    '  loadConfig, saveConfig,',
    '  getCfg: () => cfg,',
    '  setCfg: (next) => { Object.assign(cfg, next); if (typeof saveConfig === "function") saveConfig(cfg); },',
    '  setSendChatCompletion: (fn) => { sendChatCompletion = fn; },',
    '  setSendModuleChatCompletion: (fn) => { sendModuleChatCompletion = fn; },',
    '  setSendCasualChatCompletion: (fn) => { sendCasualChatCompletion = fn; },',
    '  setFetch: (fn) => { window.fetch = fn; },',
    '  readLS: (k) => localStorage.getItem(k),',
    '};',
  ].join('\n');
  const ctx = vm.createContext(winStub);
  vm.runInContext(BUNDLE_CODE.slice(0, idx) + hook + BUNDLE_CODE.slice(idx + marker.length), ctx, { filename: 'moka-workshop.js' });
  assert.ok(ctx.__QA3__, 'QA3 probe must be exposed');
  return ctx.__QA3__;
}

const baseCfg = {
  apiMode: 'custom',
  activeEndpointId: 'ep_work',
  endpoints: [
    { id: 'ep_work', name: '主力推理模型', model: 'claude-sonnet-4', baseUrl: 'https://work.mock/v1', apiKey: 'sk-work', stream: false },
  ],
  moduleRoutes: {
    preset: { api: 'ep:ep_work', keepRounds: 20, memMode: 'disabled' },
    card_mod: { api: 'ep:ep_work', keepRounds: 20, memMode: 'disabled' },
    diag: { api: 'ep:ep_work', keepRounds: 10, memMode: 'disabled' },
  },
  casualChatRouting: { enabled: false },
  presetTools: {
    enabled: true,
    selected: ['search_presets', 'read_file_basket', 'dry_run_preset_patch'],
    maxRounds: 4,
  },
  personas: { enabled: false },
};

console.log('\n========== 第三批 QA 修复专项回归 ==========');

await check('B3-1: 中转站请求内置超时，超时返回 TimeoutError 且不挂死', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  let fetchCalls = 0;
  api.setFetch((url, init) => {
    fetchCalls++;
    return new Promise((resolve, reject) => {
      const sig = init && init.signal;
      const fail = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
      if (sig?.aborted) { fail(); return; }
      sig?.addEventListener?.('abort', fail, { once: true });
    });
  });
  const t0 = Date.now();
  await assert.rejects(
    () => api.sendChatCompletion(api.getCfg(), [{ role: 'user', content: 'hi' }], { stream: false, timeoutMs: 40 }),
    (err) => err?.name === 'TimeoutError' && err?.code === 'ETIMEDOUT'
  );
  assert.ok(Date.now() - t0 < 800, '超时必须快速返回而不是永久挂起');
  assert.equal(fetchCalls, 1, '超时后不得自动重试');
});

await check('B3-2: 外部 AbortSignal 仍返回 AbortError，与超时区分', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  api.setFetch((url, init) => new Promise((resolve, reject) => {
    const sig = init && init.signal;
    const fail = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
    if (sig?.aborted) { fail(); return; }
    sig?.addEventListener?.('abort', fail, { once: true });
  }));
  const ctrl = new AbortController();
  const p = api.sendChatCompletion(api.getCfg(), [{ role: 'user', content: 'hi' }], { stream: false, timeoutMs: 5000, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 20);
  await assert.rejects(() => p, (err) => err?.name === 'AbortError');
});

await check('B3-3: 统筹开启工具时非超时错误最多自动重试 1 次，成功后可继续', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  const calls = [];
  api.setSendModuleChatCompletion(async (cfg, mod, messages, opts) => {
    calls.push(opts || {});
    if (calls.length === 1) throw new Error('HTTP 503 upstream temporary error');
    return { content: '重试后成功', toolCalls: [] };
  });
  const res = await api.MKW_PresetAi.runPresetAiTurn({
    userText: '帮我修改预设条目',
    targetPresetName: '主测试预设',
    currentEntriesOverride: [{ id: 'p1', identifier: 'p1', name: '文风总纲', role: 'system', enabled: true, content: 'PRESET_BODY' }],
    selectedCurrentIds: new Set(['p1']),
    history: [],
    forceMode: 'direct',
  });
  assert.equal(calls.length, 2, '应先失败 1 次再自动重试 1 次');
  assert.equal(res.apiRequestCount, 2, '请求计数必须包含重试');
  assert.ok(Array.isArray(calls[0].tools) && calls[0].tools.length > 0, '首轮应带业务工具');
  assert.ok(Array.isArray(calls[1].tools) && calls[1].tools.length > 0, '重试仍应保持同一请求工具');
});

await check('B3-4: 统筹开启工具时超时/连续两次报错不重试或立即停止', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  const timeoutCalls = [];
  api.setSendModuleChatCompletion(async () => {
    timeoutCalls.push(1);
    const e = new Error('请求超时，已停止本次请求');
    e.name = 'TimeoutError';
    e.code = 'ETIMEDOUT';
    throw e;
  });
  await assert.rejects(
    () => api.MKW_PresetAi.runPresetAiTurn({
      userText: '帮我修改预设条目',
      targetPresetName: '主测试预设',
      currentEntriesOverride: [{ id: 'p1', identifier: 'p1', name: '文风总纲', role: 'system', enabled: true, content: 'PRESET_BODY' }],
      selectedCurrentIds: new Set(['p1']),
      history: [],
      forceMode: 'direct',
    }),
    (err) => err?.name === 'TimeoutError'
  );
  assert.equal(timeoutCalls.length, 1, '超时一律不得自动重试，即使统筹开启工具');

  const api2 = createSandbox();
  api2.setCfg(baseCfg);
  const twoErrCalls = [];
  api2.setSendModuleChatCompletion(async () => {
    twoErrCalls.push(1);
    throw new Error('HTTP 502 bad gateway');
  });
  await assert.rejects(
    () => api2.MKW_PresetAi.runPresetAiTurn({
      userText: '帮我修改预设条目',
      targetPresetName: '主测试预设',
      currentEntriesOverride: [{ id: 'p1', identifier: 'p1', name: '文风总纲', role: 'system', enabled: true, content: 'PRESET_BODY' }],
      selectedCurrentIds: new Set(['p1']),
      history: [],
      forceMode: 'direct',
    })
  );
  assert.equal(twoErrCalls.length, 2, '连续两次报错必须立即停止（1 次首请求 + 1 次重试）');
});

await check('B3-5: 统筹工具 400 降级失败后不得再发第三次请求', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  const calls = [];
  api.setSendModuleChatCompletion(async (cfg, mod, messages, opts) => {
    calls.push(opts || {});
    if (calls.length === 1) throw new Error('HTTP 400: tools are not supported by this endpoint');
    throw new Error('HTTP 503 fallback failed');
  });
  await assert.rejects(
    () => api.MKW_PresetAi.runPresetAiTurn({
      userText: '帮我修改预设条目',
      targetPresetName: '主测试预设',
      currentEntriesOverride: [{ id: 'p1', identifier: 'p1', name: '文风总纲', role: 'system', enabled: true, content: 'PRESET_BODY' }],
      selectedCurrentIds: new Set(['p1']),
      history: [],
      forceMode: 'direct',
    })
  );
  assert.equal(calls.length, 2, '400 工具降级本身即第二次请求，降级失败后立即停止');
  assert.equal(calls[1].tools, undefined, '降级请求不得携带 tools');
});

await check('B3-6: 普通中转请求默认不自动重试', async () => {
  const api = createSandbox();
  api.setCfg(baseCfg);
  let fetchCalls = 0;
  api.setFetch(async () => {
    fetchCalls++;
    throw new Error('network down');
  });
  await assert.rejects(() => api.sendChatCompletion(api.getCfg(), [{ role: 'user', content: 'hi' }], { stream: false, timeoutMs: 1000 }));
  assert.equal(fetchCalls, 1, '普通请求失败不得自动重试');
});

await check('B3-7: autoDiagPill savePos 对非法坐标进行有限值夹紧', async () => {
  const api = createSandbox();
  api.MKW_AutoDiagPill.savePos(-99999, null, 156, 32);
  const rec1 = JSON.parse(api.readLS(api.MKW_AutoDiagPill.POS_KEY) || '{}');
  assert.ok(Number.isFinite(rec1.left) && Number.isFinite(rec1.top), '落盘 left/top 必须是有限数字');
  assert.ok(rec1.left >= 8 && rec1.left <= 390 - 156 - 8, 'left 必须夹在视口内');
  assert.ok(rec1.top >= 8 && rec1.top <= 844 - 32 - 8, 'top 必须夹在视口内');
  api.MKW_AutoDiagPill.savePos(NaN, undefined, 156, 32);
  const rec2 = JSON.parse(api.readLS(api.MKW_AutoDiagPill.POS_KEY) || '{}');
  assert.ok(Number.isFinite(rec2.left) && Number.isFinite(rec2.top), 'NaN/undefined 不得落盘为 null');
});

await check('B3-8: albumLastRead 进入同步白名单与 album 分组；NSFW 识别覆盖下划线与中文词', async () => {
  const api = createSandbox();
  const syncCfg = api.serializeConfigForSync({
    album: { blurNsfw: true },
    albumSortBy: 'newest',
    albumLastRead: { alb1: { photoId: 'p1', page: 2, updatedAt: 123 } },
  });
  assert.deepEqual(syncCfg.albumLastRead, { alb1: { photoId: 'p1', page: 2, updatedAt: 123 } }, 'albumLastRead 必须被同步序列化保留');
  const syncSrc = fs.readFileSync(path.join(ROOT, 'src/core/storageConfigSync.js'), 'utf8');
  assert.ok(syncSrc.includes("album: ['album', 'albumSortBy', 'albumLastRead']"), 'albumLastRead 必须纳入 album 分组');
  const albumSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumService.js'), 'utf8');
  assert.ok(albumSrc.includes('全裸') && albumSrc.includes('裸体'), 'NSFW 正则必须覆盖纯中文 R18 词');
  assert.ok(albumSrc.includes(".replace(/_/g, ' ')"), 'NSFW 匹配必须把下划线视作分隔符');
});

await check('B3-9: 桌面拖放上传源码契约（统筹文件+图片、策划仅图片、防浏览器打开）', async () => {
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  assert.ok(psSrc.includes('bindPresetDropZone') && psSrc.includes("container.querySelector('#mkw_ps_composer_wrap')"), '统筹输入区必须绑定拖放区');
  assert.ok(psSrc.includes("container.querySelector('#mkw_ps_basket_dropzone')"), '文件篮抽屉必须绑定拖放区');
  assert.ok(psSrc.includes('isPresetImageFile') && psSrc.includes('handleUploadFilesToBasket(others)') && psSrc.includes('handleUploadImagesToPreset(imgs)'), '统筹拖放必须分流图片与文件');
  assert.ok(psSrc.includes('ATT_SINGLE_FILE_MAX_BYTES') && psSrc.includes('ATT_BASKET_TOTAL_MAX_BYTES'), '统筹文件拖放必须沿用单文件/总量限制');
  assert.ok(psSrc.includes("matchMedia?.('(pointer: coarse)')") && psSrc.includes("ev.preventDefault(); ev.stopPropagation();"), '拖放处理必须跳过触屏并阻止浏览器默认打开');
  const tplSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioTemplates.js'), 'utf8');
  assert.ok(tplSrc.includes('id="mkw_ps_basket_dropzone"'), '文件篮抽屉必须有拖放目标节点');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatInputEvents.js'), 'utf8');
  assert.ok(chatSrc.includes('handleChatAttachFiles') && chatSrc.includes('chatHasFileDrag') && chatSrc.includes("addEventListener('drop'"), '策划页必须绑定图片拖放');
  assert.ok(chatSrc.includes('策划工作台仅支持上传图片'), '策划页必须明确拒绝非图片文件');
  assert.ok(chatSrc.includes("matchMedia?.('(pointer: coarse)')"), '策划拖放必须跳过触屏');
});

await check('B3-10: 变量锁持久化与拖放/主题等源码契约', async () => {
  const veSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/varEditor.js'), 'utf8');
  assert.ok(veSrc.includes('mkw_ve_locks_v1::') && veSrc.includes('persistLockedPathsToStorage') && veSrc.includes('loadLockedPathsFromStorage'), '变量锁必须按角色卡持久化并回载');
  assert.ok(veSrc.includes("lockedPaths = new Set();") && veSrc.includes('getSnapshotCardKey'), '变量锁必须按角色卡键隔离');
});

console.log('\n========== 第三批 QA 修复回归汇总: ' + passed + ' 通过 / ' + failed + ' 失败 ==========\n');
if (failed > 0) {
  for (const f of failures) console.error(f.name, '\n', f.err);
  process.exit(1);
}
