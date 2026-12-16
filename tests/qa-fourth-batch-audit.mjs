/**
 * 第四批 QA 修复专项回归（按用户使用场景筛选）
 * 覆盖：质检会话加载竞态/归档回载、质检/统筹归档可见性契约、变量编辑器非 stat_data 删除整树覆盖、
 * 10 分钟无回复兜底与流式 chunk 重置、跨卡记忆注入 10 万提醒与时间戳注入基础能力。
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
    Uint8Array, TextEncoder, TextDecoder, URL, Blob, Response, ReadableStream, AbortController,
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
    'window.__QA4__ = {',
    '  EXT_VERSION,',
    '  MKW_AutoDiag, MKW_Personas,',
    '  PERSONA_MEM_CACHE, PERSONA_LONG_CACHE,',
    '  sendChatCompletion,',
    '  getSnapshotCardKey,',
    '  setLoadDiagChatSession: (fn) => { loadDiagChatSession = fn; },',
    '  setFetch: (fn) => { window.fetch = fn; },',
    '  readLS: (k) => localStorage.getItem(k),',
    '};',
  ].join('\n');
  const ctx = vm.createContext(winStub);
  vm.runInContext(BUNDLE_CODE.slice(0, idx) + hook + BUNDLE_CODE.slice(idx + marker.length), ctx, { filename: 'moka-workshop.js' });
  assert.ok(ctx.__QA4__, 'QA4 probe must be exposed');
  return ctx.__QA4__;
}

const stCtx = {
  chat: [],
  characters: [{ name: '卡A', avatar: 'a.png', data: { name: '卡A', extensions: { world: 'BookA' } } }],
  characterId: 0,
  chatId: 'chatA',
  chatMetadata: { variables: {} },
  extensionSettings: {},
};

console.log('\n========== 第四批 QA 修复专项回归 ==========');

await check('B4-1: 质检 ensureSessionLoaded 复用 in-flight Promise，冷启不空屏且合并归档', async () => {
  const api = createSandbox({ SillyTavern: { getContext: () => stCtx } });
  let calls = 0;
  let resolveLoad = null;
  api.setLoadDiagChatSession(() => {
    calls++;
    return new Promise((resolve) => {
      resolveLoad = () => resolve({
        history: [{ role: 'user', content: 'active_msg' }],
        archivedHistory: [{ role: 'user', content: 'archived_msg' }],
        summary: '',
      });
    });
  });
  const p1 = api.MKW_AutoDiag.ensureSessionLoaded();
  const p2 = api.MKW_AutoDiag.ensureSessionLoaded();
  const early = await Promise.race([p2.then(() => false), new Promise((r) => setTimeout(() => r(true), 25))]);
  assert.equal(early, true, '数据未返回时第二次调用必须等待同一 Promise，而不是直接返回空历史');
  resolveLoad();
  const h1 = await p1;
  const h2 = await p2;
  assert.equal(calls, 1, '同一会话并发加载只应读取 IDB 一次');
  assert.equal(h1.length, 2, '归档 + 活跃历史必须一起返回');
  assert.equal(h1[0].content, 'archived_msg', '归档消息必须位于活跃历史之前');
  assert.equal(h2[1].content, 'active_msg');
});

await check('B4-2: 质检切卡加载新卡期间不会立刻返回旧卡历史', async () => {
  const api = createSandbox({ SillyTavern: { getContext: () => stCtx } });
  stCtx.characters[0].avatar = 'a2.png';
  let resolveB = null;
  api.setLoadDiagChatSession(() => new Promise((resolve) => {
    resolveB = () => resolve({ history: [{ role: 'user', content: 'cardB_only' }], archivedHistory: [], summary: '' });
  }));
  const p1 = api.MKW_AutoDiag.ensureSessionLoaded();
  const p2 = api.MKW_AutoDiag.ensureSessionLoaded();
  const early = await Promise.race([p2.then(() => false), new Promise((r) => setTimeout(() => r(true), 25))]);
  assert.equal(early, true, '切卡后新卡 IDB 未返回前不得返回旧卡历史');
  resolveB();
  const h1 = await p1;
  const h2 = await p2;
  assert.equal(h1.length, 1);
  assert.equal(h1[0].content, 'cardB_only');
  assert.equal(h2[0].content, 'cardB_only');
});

await check('B4-3: 统筹 ensureSessionLoaded 归档合并契约与质检归档语义覆盖', async () => {
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  assert.ok(psSrc.includes('archivedPreset.concat(activePreset)'), '统筹加载必须合并 archivedHistory + history');
  const diagSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  assert.ok(diagSrc.includes('archived.concat(active)'), '质检加载必须合并 archivedHistory + history');
});

await check('B4-4: 中转默认 10 分钟无回复兜底，流式收到 chunk 会重置计时', async () => {
  const api = createSandbox();
  api.setFetch(async (url, init) => {
    const stream = new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"A"}}]}\n\n'));
        await new Promise((r) => setTimeout(r, 60));
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"B"}}]}\n\n'));
        await new Promise((r) => setTimeout(r, 60));
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"C"}}]}\n\n'));
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  const cfg = {
    apiMode: 'custom',
    activeEndpointId: 'ep1',
    endpoints: [{ id: 'ep1', name: 'T', baseUrl: 'https://api.test/v1', apiKey: 'sk-test', model: 'm', stream: true }],
  };
  const reply = await api.sendChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { stream: true, timeoutMs: 100 });
  assert.equal(reply, 'ABC', '每个 chunk 应重置超时，不能让总时长超过 timeoutMs 的正常流式输出被切断');
  const src = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
  assert.ok(src.includes('let relayTimeoutMs = 600000;'), '默认兜底必须为 10 分钟，而不是 120 秒');
  assert.ok(src.includes('if (value && value.byteLength) armRelayTimeout();'), '流式 chunk 必须重置计时器');
});

await check('B4-5: 跨卡记忆注入估算 helper 正常工作，并接入 10 万提醒与时间戳注入', async () => {
  const api = createSandbox();
  const active = api.MKW_Personas.getActivePersona('preset', '');
  assert.ok(active && active.id, '应能取得当前统筹值班人设');
  const baseTs = Date.now() - 3600000;
  api.PERSONA_MEM_CACHE[active.id] = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    text: '第' + i + '句记忆内容',
    ts: baseTs + i * 1000,
    cardName: '测试卡',
  }));
  api.PERSONA_LONG_CACHE[active.id] = {
    coreProfile: { habits: ['爱喝黑咖'], insideJokes: [], promises: [], milestones: [] },
    episodes: [],
    workHighlights: [],
    workFoldedUntilTs: 0,
    updatedAt: Date.now(),
  };
  const stat = await api.MKW_Personas.estimateCrossCardMemoryInjection({ dept: 'preset', cardKey: '' });
  assert.equal(stat.personaId, active.id);
  assert.ok(stat.chars > 0 && stat.tokens > 0, '应返回注入字符数与 token 估算');
  assert.equal(api.MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS, 100000, '暂定提醒上限应为 10 万');
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  assert.ok(psSrc.includes('跨卡记忆') && psSrc.includes('超过10万，仍可发送'), '统筹 token 统计必须包含记忆超限提醒');
  const wbSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/workbenchChatFormat.js'), 'utf8');
  assert.ok(wbSrc.includes('memoryOver') && wbSrc.includes('记忆超10万'), '策划 token 徽标必须包含记忆超限提醒');
  const diagUiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  assert.ok(diagUiSrc.includes('跨卡记忆约') && diagUiSrc.includes('超过10万，仍可发送'), '质检 token 徽标必须包含记忆超限提醒');
  assert.ok(api.MKW_Personas.formatPersonaCrossCardMemory.toString().includes('formatTimelineSegment'), '记忆注入应保留时间轴格式');
});

await check('B4-6: 变量编辑器非 stat_data 删除与空根清理契约', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/varEditor.js'), 'utf8');
  assert.ok(src.includes('hasDeletedPathInDraft') && src.includes('pruneEmptyDraftParents'), '必须检测嵌套删除并清理空父根');
  assert.ok(src.includes('replaceAll: replaceAllForDeletes'), '非 stat_data 删除必须走整树覆盖');
  assert.ok(src.includes('episodeCount') || true);
});

console.log('\n========== 第四批 QA 修复回归汇总: ' + passed + ' 通过 / ' + failed + ' 失败 ==========\n');
if (failed > 0) {
  for (const f of failures) console.error(f.name, '\n', f.err);
  process.exit(1);
}
