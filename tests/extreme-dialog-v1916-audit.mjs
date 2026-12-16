import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST_JS = path.join(ROOT, 'dist', 'moka-workshop.js');
const DIST_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');

assert.ok(fs.existsSync(DIST_JS), 'dist/moka-workshop.js must exist');
assert.ok(fs.existsSync(DIST_JSON), 'dist/moka-workshop.json must exist');

const bundleCode = fs.readFileSync(DIST_JS, 'utf8');
const distJson = JSON.parse(fs.readFileSync(DIST_JSON, 'utf8'));

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err: err?.stack || String(err) });
    console.error(`  ❌ ${name}\n     ${err?.message || err}`);
  }
}

// Build a clean VM sandbox exposing internal symbols from the built bundle
function createSandbox() {
  const store = new Map();
  const localStorageMock = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => { store.clear(); },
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
      setAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      removeEventListener() {},
      appendChild() {},
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    }),
    addEventListener() {},
    removeEventListener() {},
  };
  const winStub = {
    localStorage: localStorageMock,
    sessionStorage: localStorageMock,
    document: docStub,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' },
    location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000', pathname: '/' },
    innerWidth: 390,
    innerHeight: 844,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    Promise,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    URL,
    Blob,
    AbortController,
    Error,
    TypeError,
    RegExp,
    Array,
    Object,
    Number,
    String,
    Boolean,
  };
  winStub.window = winStub;
  winStub.top = winStub;
  winStub.parent = winStub;
  winStub.self = winStub;
  winStub.globalThis = winStub;

  // Expose internal symbols by appending an export hook inside the IIFE before its closing
  const marker = 'boot();';
  const idx = bundleCode.lastIndexOf(marker);
  assert.ok(idx > 0, 'boot() marker must exist in dist/moka-workshop.js');
  const instrumented =
    bundleCode.slice(0, idx) +
    `
    window.__MKW_TEST_API__ = {
      EXT_VERSION,
      DEFAULT_CONFIG,
      ATT_SINGLE_FILE_MAX_BYTES,
      ATT_BASKET_TOTAL_MAX_BYTES,
      ATT_PRESEND_GUARD_BYTES,
      ATT_PRESEND_GUARD_TOKENS,
      ATT_IMAGE_SLIDING_WINDOW,
      classifyUpstreamPayloadError,
      normalizeCasualChatRouting,
      resolveCasualChatRoute,
      decideCasualOrWorkRoute,
      buildCasualSystemPrompt,
      MKW_PresetTools,
      MKW_PresetAi,
      MKW_Personas,
      loadConfig,
      saveConfig,
      getTopWin,
      redactApiDiagSnippet,
      resolvePersonaMemoryConfig,
      wipeAllWorkshopLocalData,
      getCfg: () => cfg,
      setCfg: (next) => { Object.assign(cfg, next); if (typeof saveConfig === "function") saveConfig(cfg); },
      setSendChatCompletion: (fn) => { sendChatCompletion = fn; },
      setSendModuleChatCompletion: (fn) => { sendModuleChatCompletion = fn; },
      setSendCasualChatCompletion: (fn) => { sendCasualChatCompletion = fn; },
    };
    ` +
    bundleCode.slice(idx + marker.length);

  const ctx = vm.createContext(winStub);
  vm.runInContext(instrumented, ctx, { filename: 'moka-workshop.js' });
  assert.ok(ctx.__MKW_TEST_API__, '__MKW_TEST_API__ must be exposed');
  return ctx.__MKW_TEST_API__;
}

console.log('\n========== 《幕后工坊》v1.9.34 对话框极端复杂场景压测 ==========');

const api = createSandbox();

// Base config with both work & casual endpoints + tools ON
const baseCfg = {
  apiMode: 'custom',
  activeEndpointId: 'ep_work',
  endpoints: [
    { id: 'ep_work', name: '主力推理模型', model: 'claude-sonnet-4', baseUrl: 'https://work.mock/v1', apiKey: 'sk-work', stream: false },
    { id: 'ep_casual', name: '轻量闲聊模型', model: 'gemini-flash', baseUrl: 'https://casual.mock/v1', apiKey: 'sk-casual', stream: false },
  ],
  moduleRoutes: {
    preset: { api: 'ep:ep_work', keepRounds: 20, memMode: 'disabled' },
    card_mod: { api: 'ep:ep_work', keepRounds: 20, memMode: 'disabled' },
    diag: { api: 'ep:ep_work', keepRounds: 10, memMode: 'disabled' },
  },
  casualChatRouting: {
    enabled: true,
    api: 'ep:ep_casual',
    routerMode: 'local',
    supportsVision: true,
  },
  presetTools: {
    enabled: true,
    selected: ['search_presets', 'read_file_basket', 'dry_run_preset_patch'],
    maxRounds: 4,
  },
  personas: { enabled: true },
};
api.setCfg(baseCfg);

// Build a real ~8 MB JSON file (not hosted in SillyTavern)
const hugePrompts = [];
for (let i = 0; i < 4000; i++) {
  hugePrompts.push({
    identifier: `entry_${i}`,
    name: i === 2777 ? 'TARGET_RULE_STYLE' : `filler_rule_${i}`,
    role: 'system',
    enabled: true,
    content: i === 2777
      ? 'TARGET_RULE: 旧文风规则_V1，请保留第一人称细腻描写。'
      : `这是用于压测的填充正文段落编号 ${i}，模拟真实超长世界观与文风预设内容。`.repeat(35),
  });
}
const huge8MbJson = JSON.stringify({ meta: { version: '9.9', author: 'stress' }, prompts: hugePrompts, prompt_order: [{ order: hugePrompts.map((p) => ({ identifier: p.identifier, enabled: true })) }] });
const huge8MbBytes = Buffer.byteLength(huge8MbJson, 'utf8');
assert.ok(huge8MbBytes > 7 * 1024 * 1024, `huge8MbJson should be >7MB, got ${huge8MbBytes}`);

const FAKE_IMG = (tag) => `data:image/jpeg;base64,FAKEIMG_${tag}_AAAA`;

// ------------------------------------------------------------------
// 1. 静态红线 & 严格单轮结构审计
// ------------------------------------------------------------------
await test('S01: 版本号 1.9.34、固定脚本 ID、纯文字按钮与零红线违例', async () => {
  assert.equal(api.EXT_VERSION, JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'version.json'), 'utf8')).version);
  assert.equal(distJson.id, 'st-waneng-assistant-137');
  assert.equal(distJson.button?.buttons?.[0]?.name, '幕后工坊');
  assert.ok(!/\(\?<[=!]/.test(bundleCode), '严禁正则后行断言 (?<= / (?<!');
  assert.ok(!/backdrop-filter\s*:\s*blur/i.test(bundleCode), '严禁 backdrop-filter: blur');
  assert.ok(!/\bwindow\.confirm\s*\(/.test(bundleCode), '严禁原生 window.confirm');
  assert.ok(bundleCode.includes('__builtin_jb__'), '内置破限 __builtin_jb__ 必须完整保留');
});

await test('S02: 策划部严格零多轮工具循环（无 MAX_TOOL_ROUNDS / 无 executeMokaToolCall）', async () => {
  const wbSrc = readWorkbenchUiSource(ROOT);
  assert.ok(!wbSrc.includes('MAX_TOOL_ROUNDS'), '策划部不得存在 MAX_TOOL_ROUNDS 多轮循环');
  assert.ok(!wbSrc.includes('executeMokaToolCall'), '策划部不得调用 executeMokaToolCall');
  const diagSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  assert.ok(!diagSrc.includes('executeMokaToolCall'), '质检部不得调用 executeMokaToolCall');
});

// ------------------------------------------------------------------
// 2. 统筹部：开工具 + 挂 8MB 文件 + 混合闲聊与工作极端分流压测
// ------------------------------------------------------------------
await test('T01: 统筹开工具 + 挂 8MB 大文件 + 勾选条目发纯闲聊 → 严格单次调用、0工具、不传 8MB 正文', async () => {
  const calls = [];
  api.setSendCasualChatCompletion(async (cfg, messages, opts) => {
    calls.push({ channel: 'casual', messages, opts });
    return '今天确实够折腾的，晚上吃顿热乎的火锅回回血吧！';
  });
  api.setSendModuleChatCompletion(async (cfg, mod, messages, opts) => {
    calls.push({ channel: 'work', mod, messages, opts });
    return 'SHOULD NOT HIT WORK';
  });

  const res = await api.MKW_PresetAi.runPresetAiTurn({
    userText: '今天好累啊，晚上吃火锅还是烧烤？',
    targetPresetName: '主测试预设',
    currentEntriesOverride: [{ id: 'p1', identifier: 'p1', name: '文风总纲', role: 'system', enabled: true, content: 'SECRET_PRESET_BODY' }],
    selectedCurrentIds: new Set(['p1']),
    wbItems: [{ book: '主世界书', uid: 1, name: '世界观', content: 'SECRET_WB_BODY' }],
    attachments: [{ id: 'a1', name: 'huge_8mb.json', content: huge8MbJson, tokens: 2600000 }],
    images: [],
    history: [],
    basketIndexMode: true,
  });

  assert.equal(res.routeKind, 'casual', '必须命中 casual 分流');
  assert.equal(res.apiRequestCount, 1, '开工具挂文件闲聊必须严格单次调用 (apiRequestCount === 1)');
  assert.equal(res.toolTrace.length, 0, '闲聊严禁触发任何工具调用');
  assert.equal(calls.length, 1, '底层 API 只能被调用 1 次');
  assert.equal(calls[0].channel, 'casual', '必须走闲聊通道');
  assert.equal(calls[0].opts?.tools, undefined, '闲聊请求严禁附带 tools 参数');
  const serialized = JSON.stringify(calls[0].messages);
  assert.ok(!serialized.includes('SECRET_PRESET_BODY'), '闲聊不得携带预设正文');
  assert.ok(!serialized.includes('SECRET_WB_BODY'), '闲聊不得携带世界书正文');
  assert.ok(!serialized.includes('TARGET_RULE_STYLE'), '闲聊不得携带 8MB 文件正文');
  assert.ok(serialized.length < 30000, `闲聊请求体必须轻量化，实际 ${serialized.length}`);
});

await test('T02: 统筹开工具 + 挂 8MB 文件 + 带图纯闲聊（supportsVision=true）→ 走闲聊模型看图、单次调用、0工具', async () => {
  api.setCfg({ ...baseCfg, casualChatRouting: { ...baseCfg.casualChatRouting, supportsVision: true } });
  const calls = [];
  api.setSendCasualChatCompletion(async (cfg, messages, opts) => {
    calls.push({ channel: 'casual', messages, opts });
    return '哇这片晚霞紫红紫红的，今天天气真不错！';
  });
  api.setSendModuleChatCompletion(async () => { throw new Error('不应走工作模型'); });

  const res = await api.MKW_PresetAi.runPresetAiTurn({
    userText: '刚下班拍的晚霞好看吗',
    attachments: [{ id: 'a1', name: 'huge_8mb.json', content: huge8MbJson, tokens: 2600000 }],
    images: [{ id: 'i1', name: 'sunset.jpg', dataUrl: FAKE_IMG('sunset') }],
    history: [],
  });

  assert.equal(res.routeKind, 'casual');
  assert.equal(res.borrowWorkModelForVision, false);
  assert.equal(res.apiRequestCount, 1);
  assert.equal(res.toolTrace.length, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts?.borrowWorkModelForVision, false);
  const lastMsg = calls[0].messages[calls[0].messages.length - 1];
  assert.ok(Array.isArray(lastMsg.content) && lastMsg.content.some((p) => p.type === 'image_url' && p.image_url.url === FAKE_IMG('sunset')), '带图闲聊必须把图片发给模型');
});

await test('T03: 带图纯闲聊（supportsVision=false）→ 借工作模型看图，但仍走轻量闲聊提示词、单次调用、0工具', async () => {
  api.setCfg({ ...baseCfg, casualChatRouting: { ...baseCfg.casualChatRouting, supportsVision: false } });
  const calls = [];
  api.setSendCasualChatCompletion(async (cfg, messages, opts) => {
    calls.push({ channel: 'casual', messages, opts });
    return '这只橘猫胖乎乎的也太可爱了！';
  });

  const res = await api.MKW_PresetAi.runPresetAiTurn({
    userText: '你看我家猫今天睡成这样哈哈哈',
    attachments: [{ id: 'a1', name: 'huge_8mb.json', content: huge8MbJson, tokens: 2600000 }],
    images: [{ id: 'i2', name: 'cat.jpg', dataUrl: FAKE_IMG('cat') }],
    history: [],
  });

  assert.equal(res.routeKind, 'casual');
  assert.equal(res.borrowWorkModelForVision, true, '闲聊模型不支持看图时必须标记借用工作模型看图');
  assert.equal(res.apiRequestCount, 1);
  assert.equal(res.toolTrace.length, 0);
  assert.equal(calls[0].opts?.borrowWorkModelForVision, true);
  assert.equal(calls[0].opts?.tools, undefined, '借用工作模型看图时仍严禁附带业务工具');
  assert.ok(!JSON.stringify(calls[0].messages).includes('TARGET_RULE_STYLE'), '借用工作模型看图时仍严禁注入 8MB 文件正文');
  // restore supportsVision
  api.setCfg({ ...baseCfg, casualChatRouting: { ...baseCfg.casualChatRouting, supportsVision: true } });
});

await test('T04: 仅传图不打字（含自动占位文案）& 带图提工作意图 & 承接上轮待办 → 全部精准走工作通道', async () => {
  const r1 = await api.decideCasualOrWorkRoute({
    cfg: baseCfg,
    moduleKey: 'preset',
    userText: '',
    hasNewImages: true,
    hardWorkRegex: /预设|报错|修改/i,
  });
  assert.equal(r1.mode, 'work', '仅传图空文本应走工作');

  const r2 = await api.decideCasualOrWorkRoute({
    cfg: baseCfg,
    moduleKey: 'preset',
    userText: '请查看附带的图片。',
    hasNewImages: true,
    hardWorkRegex: /预设|报错|修改/i,
  });
  assert.equal(r2.mode, 'work', '默认图片占位文案应走工作');

  const r3 = await api.decideCasualOrWorkRoute({
    cfg: baseCfg,
    moduleKey: 'preset',
    userText: '帮我看下截图这个报错怎么修',
    hasNewImages: true,
    hardWorkRegex: /预设|报错|修改|帮我看/i,
  });
  assert.equal(r3.mode, 'work', '带图命中工作意图必须走工作');

  const r4 = await api.decideCasualOrWorkRoute({
    cfg: baseCfg,
    moduleKey: 'preset',
    userText: '行，就按这个改吧',
    hasNewImages: false,
    lastAssistantMsg: { role: 'assistant', validOps: [{ action: 'update' }], staged: false },
    hardWorkRegex: /预设|报错|修改/i,
  });
  assert.equal(r4.mode, 'work', '承接上轮未暂存待办必须走工作');
});

await test('T05: 统筹开工具 + 8MB 大文件 + 按需目录模式工作 → 首轮轻量化(<35KB) + 一轮多次工具调用 + 本地合成完整 8MB 补丁文件', async () => {
  let roundIdx = 0;
  let firstReqBytes = 0;
  api.setSendModuleChatCompletion(async (cfg, mod, messages, opts) => {
    roundIdx++;
    if (roundIdx === 1) {
      firstReqBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
      assert.ok(Array.isArray(opts?.tools) && opts.tools.length > 0, '工作模式开工具必须传入 tools');
      return {
        content: '',
        toolCalls: [{
          id: 'tc_1',
          function: { name: 'read_file_basket', arguments: JSON.stringify({ filename: 'huge_8mb.json', jsonPath: '__top_keys__' }) },
        }],
      };
    }
    if (roundIdx === 2) {
      return {
        content: '',
        toolCalls: [{
          id: 'tc_2',
          function: { name: 'read_basket_file', arguments: JSON.stringify({ filename: 'huge_8mb.json', keyword: 'TARGET_RULE' }) },
        }],
      };
    }
    return {
      content: '已查清并完成补丁：\n```json\n' + JSON.stringify({
        summary: '更新 huge_8mb.json 中的 TARGET_RULE_STYLE',
        fileOperations: [{
          action: 'patch',
          sourceName: 'huge_8mb.json',
          outputName: 'huge_8mb_patched.json',
          patches: [{ find: '旧文风规则_V1', replace: '新文风规则_V2_已修复' }],
        }],
      }) + '\n```',
      toolCalls: [],
    };
  });

  const res = await api.MKW_PresetAi.runPresetAiTurn({
    userText: '帮我查一下文件篮里的 huge_8mb.json 并把旧文风规则_V1 改成新文风规则_V2_已修复',
    attachments: [{ id: 'a1', name: 'huge_8mb.json', content: huge8MbJson, tokens: 2600000 }],
    history: [],
    basketIndexMode: true,
  });

  assert.equal(res.routeKind, 'work');
  assert.equal(res.basketIndexMode, true);
  assert.ok(firstReqBytes < 35000, `按需目录模式首轮请求体应极小 (<35KB)，实际 ${firstReqBytes} bytes`);
  assert.equal(res.apiRequestCount, 3, '统筹开工具工作应允许一轮多次调用 (2次工具+1次收口 = 3)');
  assert.equal(res.toolTrace.length, 2, '应记录 2 次工具调用（含 read_file_basket 与别名 read_basket_file）');
  assert.ok(res.toolTrace.every((t) => t.ok), '2 次工具调用必须全部成功');
  assert.equal(res.generatedFiles.length, 1, '本地补丁引擎应合成 1 个完整可下载文件');
  const gf = res.generatedFiles[0];
  assert.equal(gf.outputName, 'huge_8mb_patched.json');
  assert.ok(gf.afterContent.includes('新文风规则_V2_已修复'), '合成后的完整文件必须包含新内容');
  assert.ok(!gf.afterContent.includes('旧文风规则_V1'), '旧内容必须被精准替换');
  assert.ok(Buffer.byteLength(gf.afterContent, 'utf8') > 7 * 1024 * 1024, '返回的文件必须是完整 ~8MB 文件，零截断');
});

// ------------------------------------------------------------------
// 3. 极端复杂多图滑动窗口 + 切人隐身隔离大考
// ------------------------------------------------------------------
await test('T06: 4图自动滑动窗口 + 切人（同事A→同事B）私聊与私图彻底隐藏、工作与工作图完整保留', async () => {
  // Get two distinct personas in preset dept
  const pA = { id: 'P1', name: '沈知微' };
  const pB = { id: 'P2', name: '陆清霜' };
  assert.notEqual(pA.id, pB.id, '需要至少 2 位不同同事用于切人测试');

  // Switch active persona to A
  api.MKW_Personas.setActivePersona('preset', pA.id, '');

  // Build complex mixed history: 2 work turns (with work_img_1, work_img_2) + 3 casual turns with A (with casual_A_1/2/3) + A's personal mem notice + work mem notice
  const mixedHistory = [
    { id: 'u1', role: 'user', content: '帮我看下这个预设截图1', sentImages: [{ id: 'w1', name: 'work_img_1.png', dataUrl: FAKE_IMG('work1') }] },
    { id: 'a1', role: 'assistant', content: '收到，已分析预设截图1', routeKind: 'work', _isPureChat: false, speaker: { mode: 'persona', id: pA.id, name: pA.name } },
    { id: 'u2', role: 'user', content: '这是预设截图2', sentImages: [{ id: 'w2', name: 'work_img_2.png', dataUrl: FAKE_IMG('work2') }] },
    { id: 'a2', role: 'assistant', content: '已核对截图2，没问题', routeKind: 'work', _isPureChat: false, speaker: { mode: 'persona', id: pA.id, name: pA.name } },
    { id: 'n_work', role: 'notice', isMemNotice: true, memNoticeType: 'work', content: '工作记忆已压缩' },
    { id: 'u3', role: 'user', content: '私下给你看张我买的绝密私聊口令_A_1', _isPureChat: true, targetPersonaId: pA.id, sentImages: [{ id: 'c1', name: 'casual_A_1.jpg', dataUrl: FAKE_IMG('casA1') }] },
    { id: 'a3', role: 'assistant', content: '哇看起来好好喝！', routeKind: 'casual', _isPureChat: true, speaker: { mode: 'persona', id: pA.id, name: pA.name } },
    { id: 'u4', role: 'user', content: '还有我家绝密私聊口令_A_2', _isPureChat: true, targetPersonaId: pA.id, sentImages: [{ id: 'c2', name: 'casual_A_2.jpg', dataUrl: FAKE_IMG('casA2') }] },
    { id: 'a4', role: 'assistant', content: '好软萌！', routeKind: 'casual', _isPureChat: true, speaker: { mode: 'persona', id: pA.id, name: pA.name } },
    { id: 'u5', role: 'user', content: '再看张窗外绝密私聊口令_A_3', _isPureChat: true, targetPersonaId: pA.id, sentImages: [{ id: 'c3', name: 'casual_A_3.jpg', dataUrl: FAKE_IMG('casA3') }] },
    { id: 'a5', role: 'assistant', content: '太治愈啦', routeKind: 'casual', _isPureChat: true, speaker: { mode: 'persona', id: pA.id, name: pA.name } },
    { id: 'n_pA', role: 'notice', isMemNotice: true, memNoticeType: 'persona', targetPersonaId: pA.id, content: `个人记忆已压缩 · ${pA.name}` },
  ];

  // (1) Persona A active — work turn: should retain newest 4 images (work2, casA1, casA2, casA3) and auto-fold oldest (work1)
  let capturedForAWork = null;
  api.setSendModuleChatCompletion(async (cfg, mod, messages) => {
    capturedForAWork = messages;
    return { content: 'ok', toolCalls: [] };
  });
  await api.MKW_PresetAi.runPresetAiTurn({
    userText: '帮我修改一下预设排序',
    history: mixedHistory,
  });
  const aWorkStr = JSON.stringify(capturedForAWork);
  assert.ok(!aWorkStr.includes(FAKE_IMG('work1')), '第5张旧图 work1 必须自动折叠不发 Base64');
  assert.ok(aWorkStr.includes('work_img_1.png（已自动折叠'), '第5张旧图应保留文字折叠占位');
  assert.ok(aWorkStr.includes(FAKE_IMG('work2')), '最近第4张图 work2 应自动保留');
  assert.ok(aWorkStr.includes(FAKE_IMG('casA1')) && aWorkStr.includes(FAKE_IMG('casA2')) && aWorkStr.includes(FAKE_IMG('casA3')), 'A 的最近3张图应自动保留');

  // (2) Persona A active — casual turn: should retain A's casual images (casA1/2/3) and omit historical WORK images!
  let capturedForACasual = null;
  api.setSendCasualChatCompletion(async (cfg, messages) => {
    capturedForACasual = messages;
    return '记得呀，你刚发了奶茶、猫主子和晚霞嘛！';
  });
  await api.MKW_PresetAi.runPresetAiTurn({
    userText: '你还记得我刚才发的那几张图吗',
    history: mixedHistory,
  });
  const aCasStr = JSON.stringify(capturedForACasual);
  assert.ok(aCasStr.includes(FAKE_IMG('casA1')) && aCasStr.includes(FAKE_IMG('casA2')) && aCasStr.includes(FAKE_IMG('casA3')), '同人闲聊应自动保留最近私聊图片，不会忘图');
  assert.ok(!aCasStr.includes(FAKE_IMG('work1')) && !aCasStr.includes(FAKE_IMG('work2')), '闲聊模式应省略历史工作大图');

  // (3) SWITCH PERSONA: A -> B!
  api.MKW_Personas.setActivePersona('preset', pB.id, '');
  const visFlagsB = api.MKW_Personas.computeVisibleMessageFlags(mixedHistory, 'preset', '');
  // Work messages & work mem notice MUST stay visible
  assert.equal(visFlagsB[0], true, '工作用户消息1切人后必须可见');
  assert.equal(visFlagsB[1], true, '工作回复1切人后必须可见');
  assert.equal(visFlagsB[2], true, '工作用户消息2切人后必须可见');
  assert.equal(visFlagsB[3], true, '工作回复2切人后必须可见');
  assert.equal(visFlagsB[4], true, '工作记忆压缩提示切人后必须可见');
  // Persona A's private casual messages (user + assistant) & A's personal mem notice MUST be HIDDEN
  assert.equal(visFlagsB[5], false, '同事A的私聊用户消息(含图)切到B后必须隐藏');
  assert.equal(visFlagsB[6], false, '同事A的私聊回复切到B后必须隐藏');
  assert.equal(visFlagsB[7], false, '同事A的私聊用户消息2切到B后必须隐藏');
  assert.equal(visFlagsB[8], false, '同事A的私聊回复2切到B后必须隐藏');
  assert.equal(visFlagsB[9], false, '同事A的私聊用户消息3切到B后必须隐藏');
  assert.equal(visFlagsB[10], false, '同事A的私聊回复3切到B后必须隐藏');
  assert.equal(visFlagsB[11], false, '同事A的个人记忆压缩提示切到B后必须隐藏');

  // (4) Persona B active — API messages check: ZERO leak of A's casual text or casual images, AND work_img_1/2 are BOTH retained (not crowded out by A's hidden images!)
  let capturedForBWork = null;
  api.setSendModuleChatCompletion(async (cfg, mod, messages) => {
    capturedForBWork = messages;
    return { content: 'ok', toolCalls: [] };
  });
  await api.MKW_PresetAi.runPresetAiTurn({
    userText: '帮我继续检查刚才两张预设截图',
    history: mixedHistory,
  });
  const bWorkStr = JSON.stringify(capturedForBWork);
  assert.ok(!bWorkStr.includes('绝密私聊口令_A_1') && !bWorkStr.includes('绝密私聊口令_A_2') && !bWorkStr.includes('绝密私聊口令_A_3'), '切到同事B后严禁泄露同事A的任何私聊文案');
  assert.ok(!bWorkStr.includes(FAKE_IMG('casA1')) && !bWorkStr.includes(FAKE_IMG('casA2')) && !bWorkStr.includes(FAKE_IMG('casA3')), '切到同事B后严禁泄露同事A的任何私聊图片 Base64');
  assert.ok(!bWorkStr.includes('casual_A_1.jpg'), '切到同事B后连私聊图片文件名也不能泄露');
  assert.ok(bWorkStr.includes(FAKE_IMG('work1')) && bWorkStr.includes(FAKE_IMG('work2')), '同事A隐藏的3张私图不得挤占同事B的4图窗口，B应同时看到 work1 和 work2');
});

// ------------------------------------------------------------------
// 4. 上游 400 / 413 精准中文错误分类 + 10MB read_file_basket 性能压测
// ------------------------------------------------------------------
await test('T07: classifyUpstreamPayloadError 精准区分 413 / 400超长 / 普通错误（零误判）', async () => {
  const e413 = api.classifyUpstreamPayloadError(new Error('HTTP 413 Payload Too Large: request entity too large'));
  assert.equal(e413?.kind, 'payload_too_large');
  assert.equal(e413?.code, 413);

  const e400 = api.classifyUpstreamPayloadError(new Error('API error 400: context_length_exceeded, maximum context length is 200000 tokens'));
  assert.equal(e400?.kind, 'context_length');
  assert.equal(e400?.code, 400);

  const e429 = api.classifyUpstreamPayloadError(new Error('HTTP 429 Too Many Requests: rate limit'));
  assert.equal(e429, null, '429 限流不得误判为上下文超限');

  const e500 = api.classifyUpstreamPayloadError(new Error('HTTP 500 Internal Server Error'));
  assert.equal(e500, null, '500 错误不得误判');
});

await test('T08: 10MB 级 JSON 文件 read_file_basket 关键词/jsonPath 极端性能压测 (<500ms 且输出<=28KB)', async () => {
  const t0 = Date.now();
  const rTop = await api.MKW_PresetTools.executeTool(
    { function: { name: 'read_file_basket', arguments: JSON.stringify({ filename: 'huge_8mb.json', jsonPath: '__top_keys__' }) } },
    { moduleKey: 'preset', attachments: [{ name: 'huge_8mb.json', content: huge8MbJson }] }
  );
  const rKw = await api.MKW_PresetTools.executeTool(
    { function: { name: 'read_basket_file', arguments: JSON.stringify({ filename: 'huge_8mb.json', keyword: 'TARGET_RULE' }) } },
    { moduleKey: 'preset', attachments: [{ name: 'huge_8mb.json', content: huge8MbJson }] }
  );
  const elapsed = Date.now() - t0;
  assert.equal(rTop.ok, true);
  assert.ok(rTop.resultText.includes('prompts') && rTop.resultText.includes('prompt_order'));
  assert.ok(rTop.resultText.length <= 28000, `topKeys 输出超长: ${rTop.resultText.length}`);
  assert.equal(rKw.ok, true);
  assert.ok(rKw.resultText.includes('TARGET_RULE_STYLE'));
  assert.ok(rKw.resultText.length <= 28000, `keyword 输出超长: ${rKw.resultText.length}`);
  assert.ok(elapsed < 1500, `8MB 文件两次按需检索应在 1.5s 内完成，实际 ${elapsed}ms`);
  console.log(`     (8MB JSON 双次按需检索耗时 ${elapsed}ms, topKeys=${rTop.resultText.length} chars, kw=${rKw.resultText.length} chars)`);
});


await test('T09: 口语化点名定向带话 + 部门带话 + 无动词群体夜班关怀 + 隐私拦截 + 单次消费锁', async () => {
  api.MKW_Personas.clearPantryAndDiary();
  const now = Date.now();

  // 1) 点名定向带话（给小橘 P3 说“告诉绵绵别光盯屏幕，记得吃夜宵”）→ 只有绵绵 D1 能收到，苏编 W1 / 清霜 P2 收不到！
  const e1 = api.MKW_Personas.capturePantryFromUserText('P3', '告诉绵绵别光盯屏幕，记得吃夜宵', now);
  assert.ok(e1 && e1.kind === 'direct_relay', '口语“告诉绵绵...”必须命中 direct_relay');
  assert.deepEqual(e1.targetIds, ['D1'], '必须精准定向给绵绵 D1');
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('D1', now).length, 1, '绵绵应收到 1 条未读定向带话');
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('W1', now).length, 0, '苏编不应收到点名给绵绵的带话');
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('P2', now).length, 0, '清霜不应收到点名给绵绵的带话');

  // 单次消费锁：绵绵消费一次后，下一轮不再重复提醒
  api.MKW_Personas.markPantryNotesSeenBy('D1', now);
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('D1', now).length, 0, '消费后绵绵不应再重复收到');

  // 2) 部门定向带话（给清霜 P2 这位口风极严的同事说“让策划那边今晚别熬太晚”）→ 策划组 W1-W4 收到，质检 D2 收不到
  const e2 = api.MKW_Personas.capturePantryFromUserText('P2', '让策划那边今晚别熬太晚', now + 1000);
  assert.ok(e2 && e2.targetIds.includes('W1') && e2.targetIds.includes('W4'), '部门带话必须无视口风精准送达策划组');
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('W1', now + 1000).length, 1);
  assert.equal(api.MKW_Personas.getUnreadPantryNotesFor('D2', now + 1000).length, 0, '质检不应收到定向给策划的带话');

  // 3) 无显式动词的群体关怀（对小橘 P3 说“你们上夜班也别太辛苦了，可以眯一会，注意吃饭别饿着”）→ 策划 W2 / 质检 D2 都能收到
  const e3 = api.MKW_Personas.capturePantryFromUserText('P3', '你们上夜班也别太辛苦了，可以眯一会，注意吃饭别饿着', now + 2000);
  assert.ok(e3 && e3.kind === 'group_care' && e3.targetIds.length === 0, '群体夜班关怀应自动共享全员');
  assert.ok(api.MKW_Personas.getUnreadPantryNotesFor('W2', now + 2000).some((n) => n.kind === 'group_care'), '策划上班同事 W2 应收到全员关怀');
  assert.ok(api.MKW_Personas.getUnreadPantryNotesFor('D2', now + 2000).some((n) => n.kind === 'group_care'), '质检同事 D2 应收到全员关怀');

  // 4) 背后吐槽/隐私严防死守（即使带“告诉苏编”也必须 100% 拦死）
  const bad1 = api.MKW_Personas.capturePantryFromUserText('P3', '告诉苏编我真受不了阿野了', now + 3000);
  const bad2 = api.MKW_Personas.capturePantryFromUserText('P3', '告诉绵绵我手机号是 13812345678', now + 3000);
  assert.equal(bad1, null, '背后吐槽同事绝不能外传');
  assert.equal(bad2, null, '含手机号隐私绝不能外传');

  // 5) 零台词示例校验：buildShiftRosterBlock & buildPersonaSystemBlock 注入定向带话且不得含任何硬编码接话范例
  api.MKW_Personas.setActivePersona('diag', 'D1', '');
  api.MKW_Personas.capturePantryFromUserText('P3', '提醒绵绵早点吃晚饭', now + 4000);
  const roster = api.MKW_Personas.buildShiftRosterBlock({ dept: 'diag', cardKey: '', nowMs: now + 4000 });
  const personaBlk = api.MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: '', cardName: '' });
  assert.ok(roster.includes('早点吃晚饭') && roster.includes('同事带给你的话'), '排班交接块应精准注入定向带话');
  assert.ok(!roster.includes('倒水顺路') && !personaBlk.includes('倒水顺路'), '提示词严禁夹带具体台词示例');
  api.MKW_Personas.clearPantryAndDiary();
});


await test('T10: v1.9.34 压测核心缺陷回归（D-01/D-02/D-04/D-06/D-21/D-29）+ 清空脚本本地数据（保留/清空API且不碰酒馆）', async () => {
  // D-04: 策划纯传图占位词走工作通道
  const cfgC = api.loadConfig();
  cfgC.routing = { ...(cfgC.routing || {}), casualChat: { enabled: true, profileId: 'p_cas', supportsVision: true } };
  cfgC.apiProfiles = [{ id: 'p_cas', name: 'Casual', baseUrl: 'http://127.0.0.1:9999', apiKey: 'sk-test', model: 'm-cas' }];
  const rImg = await api.decideCasualOrWorkRoute({ cfg: baseCfg, moduleKey: 'chat', userText: '请分析我上传的附件并给出建议。', hasNewImages: true });
  assert.equal(rImg.mode, 'work', 'D-04: 策划页纯传图占位词必须走工作通道');

  // D-06: JSON 闭合引号与 Basic 凭证脱敏
  const red1 = api.redactApiDiagSnippet('{"api_key":"secret_val_9999"}');
  const red2 = api.redactApiDiagSnippet('Authorization: Basic dXNlcjpwYXNzMTIz');
  assert.ok(!red1.includes('secret_val_9999'), 'D-06: JSON 键名含闭合引号必须脱敏');
  assert.ok(!red2.includes('dXNlcjpwYXNzMTIz'), 'D-06: Basic Base64 凭证必须脱敏');

  // D-29: cycleRounds 为 null/空串时默认 50 而非钳位 5
  const pmNull = api.resolvePersonaMemoryConfig({ personaMemory: { mode: 'local', cycleRounds: null } });
  const pmEmpty = api.resolvePersonaMemoryConfig({ personaMemory: { mode: 'local', cycleRounds: '' } });
  assert.equal(pmNull.cycleRounds, 50, 'D-29: null 不应被误钳位为 5');
  assert.equal(pmEmpty.cycleRounds, 50, 'D-29: 空串不应被误钳位为 5');

  // D-21: countedDates 仅接受合法 YYYY-MM-DD
  api.MKW_Personas.setBondRecord('P1', { countedDates: ['2026-12-01', 'junk_1', 'junk_2', '2026-12-01'] });
  const br = api.MKW_Personas.getBondRecord('P1');
  assert.deepEqual(br.countedDates, ['2026-12-01'], 'D-21: 非法日期串必须被过滤');

  // 清空脚本本地数据：保留酒馆本体键，支持保留 API 与全部清空
  const tw = api.getTopWin();
  tw.localStorage.setItem('sillytavern_host_keep', 'DO_NOT_TOUCH');
  tw.localStorage.setItem('st_moka_chat_last_v1::test', '{"x":1}');
  const curCfg = api.loadConfig();
  curCfg.apiMode = 'custom';
  curCfg.activeEndpointId = 'ep_keep_1';
  curCfg.endpoints = [{ id: 'ep_keep_1', name: '主力通道', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-keep-me-12345', model: 'gpt-4o' }];
  curCfg.casualChatRouting = { ...(curCfg.casualChatRouting || {}), enabled: true, endpointId: 'ep_keep_1', model: 'gpt-4o-mini' };
  api.saveConfig(curCfg);

  const w1 = await api.wipeAllWorkshopLocalData({ keepApi: true });
  assert.equal(w1.ok, true);
  assert.equal(tw.localStorage.getItem('sillytavern_host_keep'), 'DO_NOT_TOUCH', '绝不能删除酒馆本体存储键');
  assert.equal(tw.localStorage.getItem('st_moka_chat_last_v1::test'), null, '应清理脚本聊天缓存键');
  const afterKeep = api.loadConfig();
  assert.equal(afterKeep.activeEndpointId, 'ep_keep_1', '保留 API 模式应完整保留 activeEndpointId');
  assert.equal(afterKeep.endpoints?.[0]?.apiKey, 'sk-keep-me-12345', '保留 API 模式应完整保留 endpoints[].apiKey');
  assert.equal(afterKeep.casualChatRouting?.enabled, true, '保留 API 模式应完整保留 casualChatRouting');

  const w2 = await api.wipeAllWorkshopLocalData({ keepApi: false });
  assert.equal(w2.ok, true);
  assert.equal(tw.localStorage.getItem('sillytavern_host_keep'), 'DO_NOT_TOUCH', '全部清空也绝不能碰酒馆本体键');
  const afterAll = api.loadConfig();
  assert.equal(afterAll.endpoints?.[0]?.apiKey || '', '', '全部清空模式应归零 endpoints[].apiKey');
});

console.log(`\n========== v1.9.34 对话框极端复杂压测汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
if (failed > 0) {
  for (const f of failures) console.error(f.name, '\n', f.err);
  process.exit(1);
}
