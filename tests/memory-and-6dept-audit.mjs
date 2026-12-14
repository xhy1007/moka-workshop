import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
assert.equal(fs.existsSync(DIST_JSON), true, 'dist/moka-workshop.json 必须存在');
const pkg = JSON.parse(fs.readFileSync(DIST_JSON, 'utf8'));
const scriptContent = String(pkg.content || '');

// ==================== Build Realistic Multi-Card + IndexedDB + Mock LLM Sandbox ====================
const idbStores = new Map();
function getStoreMap(name) {
  if (!idbStores.has(name)) idbStores.set(name, new Map());
  return idbStores.get(name);
}

function makeFakeIDB() {
  return {
    open(dbName) {
      const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const db = {
        objectStoreNames: { contains: (n) => idbStores.has(n) },
        createObjectStore: (n) => { getStoreMap(n); return { createIndex() {} }; },
        transaction(storeNames) {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore(name) {
              const map = getStoreMap(name);
              return {
                get(key) {
                  const r = { result: map.has(key) ? structuredClone(map.get(key)) : undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.({ target: r }); tx.oncomplete?.(); });
                  return r;
                },
                put(val) {
                  const k = val.key ?? val.id;
                  map.set(k, structuredClone(val));
                  const r = { result: k, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.({ target: r }); tx.oncomplete?.(); });
                  return r;
                },
                delete(key) {
                  map.delete(key);
                  const r = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.({ target: r }); tx.oncomplete?.(); });
                  return r;
                },
                getAll() {
                  const r = { result: Array.from(map.values()).map((v) => structuredClone(v)), onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.({ target: r }); tx.oncomplete?.(); });
                  return r;
                },
              };
            },
          };
          return tx;
        },
        close() {},
      };
      req.result = db;
      queueMicrotask(() => {
        req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
}

const lsMap = new Map();
const ssMap = new Map();
const makeStorage = (m) => ({
  getItem: (k) => (m.has(k) ? m.get(k) : null),
  setItem: (k, v) => m.set(String(k), String(v)),
  removeItem: (k) => m.delete(k),
  clear: () => m.clear(),
  key: (i) => Array.from(m.keys())[i] ?? null,
  get length() { return m.size; },
});

const CARDS = [
  { name: '林晚', avatar: 'linwan.png', data: { extensions: { world: '林晚世界书' } } },
  { name: '苏青', avatar: 'suqing.png', data: { extensions: { world: '苏青世界书' } } },
  { name: '顾沉', avatar: 'guchen.png', data: { extensions: { world: '顾沉世界书' } } },
  { name: '沈知行', avatar: 'shenzhixing.png', data: { extensions: { world: '沈知行世界书' } } },
];
let curCardIdx = 0;

let mockCompressMode = 'ok'; // 'ok' | 'fail500'
const mockApiCalls = [];

function createMockFetch() {
  return async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    mockApiCalls.push({ url, body });
    if (mockCompressMode === 'fail500') {
      return { ok: false, status: 500, headers: { get: () => 'text/plain' }, text: async () => 'Simulated 500 Error', json: async () => ({ error: 'Simulated 500' }) };
    }
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const joined = msgs.map((m) => String(m.content || '')).join('\n');
    // Extract salient Day 1 secret phrase inside 「...」 from the prompt so AI compression behaves like a real LLM
    const secrets = Array.from(joined.matchAll(/「([^」]{4,36})」/g)).map((m) => m[1]);
    const uniqueSecrets = Array.from(new Set(secrets)).slice(0, 6);
    const cardsFound = Array.from(new Set(CARDS.map((c) => c.name).filter((n) => joined.includes(n))));
    const jsonPayload = {
      title: uniqueSecrets[0] ? `回忆：${uniqueSecrets[0].slice(0, 14)}` : '阶段私聊回忆',
      summary: `这7天跨卡闲聊里聊到了${uniqueSecrets.join('、') || '日常与创作心得'}，两人默契加深。`,
      keywords: uniqueSecrets.length > 0 ? uniqueSecrets : ['日常', '闲聊'],
      cards: cardsFound,
      coreProfilePatch: {
        habits: ['喜欢深夜聊灵感'],
        insideJokes: uniqueSecrets.slice(0, 1),
        promises: uniqueSecrets[0] ? [`约定：${uniqueSecrets[0]}`] : [],
        milestones: [`完成跨卡长聊(${cardsFound.join('/') || '多卡'})`],
      },
    };
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(jsonPayload) } }] }),
      json: async () => ({ choices: [{ message: { content: JSON.stringify(jsonPayload) } }] }),
    };
  };
}

// Minimal DOM stub just to allow script boot without touching UI
const noopEl = () => ({
  id: '', className: '', style: {}, innerHTML: '', textContent: '', value: '',
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  setAttribute() {}, getAttribute() { return ''; }, removeAttribute() {},
  appendChild(c) { return c; }, remove() {},
  addEventListener() {}, removeEventListener() {},
  querySelector() { return null; }, querySelectorAll() { return []; },
  closest() { return null; },
});

const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  Promise, Date, Math, JSON, Array, Object, String, Number, Boolean, RegExp, Map, Set, Error, TypeError, URL,
  structuredClone,
  localStorage: makeStorage(lsMap),
  sessionStorage: makeStorage(ssMap),
  indexedDB: makeFakeIDB(),
  fetch: createMockFetch(),
  AbortController,
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  addEventListener() {}, removeEventListener() {},
  matchMedia: () => ({ matches: false }),
  innerWidth: 1280, innerHeight: 800,
  document: {
    readyState: 'complete',
    head: noopEl(),
    body: noopEl(),
    documentElement: noopEl(),
    getElementById: () => null,
    createElement: () => noopEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  },
  SillyTavern: {
    getContext: () => ({
      characterId: curCardIdx,
      characters: CARDS,
      chat: [],
      extensionSettings: {},
      eventSource: { on() {}, off() {}, removeListener() {} },
      event_types: { CHAT_CHANGED: 'chat_changed', CHARACTER_SELECTED: 'character_selected' },
    }),
  },
};
sandbox.window = sandbox;
sandbox.top = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;

// Inject a tiny probe hook right before the end of IIFE so we can call the real memory functions directly
const hookMarker = '})();';
const lastIdx = scriptContent.lastIndexOf(hookMarker);
assert.ok(lastIdx > 0, '找不到 IIFE 结尾');
const instrumented = scriptContent.slice(0, lastIdx) + `
  window.__MEM_PROBE__ = {
    loadConfig, saveConfig,
    loadPersonaMemory, appendPersonaMemory, replacePersonaMemory,
    loadPersonaLongMemory, savePersonaLongMemory, appendPersonaWorkHighlight,
    getPersonaMemProgressSync, hydratePersonaMemory, hydrateAllPersonaMemories,
    exportAllPersonaMemoryBundle, importAllPersonaMemoryBundle,
    compressPersonaMemoryIfNeeded,
    MKW_Personas, MKW_BackstageLedger,
  };
` + scriptContent.slice(lastIdx);

vm.runInNewContext(instrumented, sandbox, { filename: 'moka-1.8.9-mem-audit.js' });
const P = sandbox.__MEM_PROBE__;
assert.ok(P, '__MEM_PROBE__ 必须成功挂载');

// Configure AI endpoint + unified 10-persona AI compression (50 rounds)
const cfg = P.loadConfig();
cfg.endpoints = [{ id: 'ep_test', name: 'TestAPI', baseUrl: 'https://mock.local/v1', apiKey: 'sk-test-123', model: 'mock-1m', models: ['mock-1m'] }];
cfg.activeEndpointId = 'ep_test';
cfg.apiMode = 'custom';
cfg.personaMemory = { mode: 'ai', cycleRounds: 50 };
P.saveConfig(cfg);

// ==================== 6 Personas (2 per Dept) × 52~56 Rounds × 8 Days Span ====================
const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY1_TS = NOW - 8 * DAY_MS;

const TEST_PERSONAS = [
  { id: 'P1', dept: 'preset', name: '沈砚', secret: '手冲耶加雪菲加肉桂', rounds: 54, cards: ['林晚', '苏青', '顾沉'] },
  { id: 'P2', dept: 'preset', name: '顾清淮', secret: '京都鸭川梅雨季伞骨断了', rounds: 52, cards: ['林晚', '苏青'] },
  { id: 'W1', dept: 'chat', name: '温辞', secret: '写完校园篇一起去吃桂花糖藕', rounds: 56, cards: ['林晚', '苏青', '顾沉'] },
  { id: 'W2', dept: 'chat', name: '陆烬', secret: '银轴机械键盘泼了冰美式', rounds: 54, cards: ['林晚', '苏青'] },
  { id: 'D1', dept: 'diag', name: '季明', secret: '家里橘猫团子把鼠标线咬断', rounds: 52, cards: ['林晚', '苏青'] },
  { id: 'D2', dept: 'diag', name: '谢知微', secret: '凌晨三点修好MVU数组越界后吃了碗红烧牛肉面', rounds: 54, cards: ['林晚', '苏青', '顾沉'] },
];


async function buildMemBlock(pid, { userText = '', isWork = false } = {}) {
  const raw = await P.loadPersonaMemory(pid);
  const longMem = await P.loadPersonaLongMemory(pid);
  return P.MKW_Personas.formatPersonaCrossCardMemory(raw, {
    currentUserText: userText,
    longMemory: longMem,
    workModeLite: isWork,
  });
}

const report = {
  personasTested: [],
  antiOmnisciencePairsChecked: 0,
  antiOmniscienceLeaks: [],
  crossCardContinuity: null,
  multiCompression12Episodes: null,
  apiFailureSafety: null,
  localRollingMode: null,
  exportImportRoundTrip: null,
  findings: [],
};

// === Scenario 1: 6 Personas × 52~56 Rounds across 7+ Days (Day 1 -> Day 8) + Day 1 Recall ===
for (const tp of TEST_PERSONAS) {
  const entries = [];
  for (let r = 0; r < tp.rounds; r++) {
    // Spread timestamps monotonically across Day 1 (r=0) to Day 8 (r=tp.rounds-1)
    const tsUser = Math.round(DAY1_TS + (r / Math.max(1, tp.rounds - 1)) * 7.5 * DAY_MS);
    const tsAi = tsUser + 15000;
    const cardName = tp.cards[r % tp.cards.length];
    if (r === 0) {
      entries.push(
        { ts: tsUser, role: 'user', text: `第一天刚认识，跟你约定个事：「${tp.secret}」，别忘了哈！`, cardName, dept: tp.dept },
        { ts: tsAi, role: 'assistant', text: `放心，我记在小本本上了，「${tp.secret}」绝对忘不了。`, cardName, dept: tp.dept },
      );
    } else {
      entries.push(
        { ts: tsUser, role: 'user', text: `第${r + 1}轮日常闲聊，今天在《${cardName}》卡里摸鱼刷剧情。`, cardName, dept: tp.dept },
        { ts: tsAi, role: 'assistant', text: `收到，第${r + 1}轮摸鱼打卡，今天状态挺好。`, cardName, dept: tp.dept },
      );
    }
  }
  await P.appendPersonaMemory(tp.id, entries);
  const statsBefore = P.getPersonaMemProgressSync(tp.id);
  assert.equal(statsBefore.rawRounds, tp.rounds, `${tp.id} 压缩前轮数必须等于 ${tp.rounds}`);

  // Trigger AI compression (threshold 50 rounds)
  const compRes = await P.compressPersonaMemoryIfNeeded(tp.id, tp.name);
  assert.equal(compRes.compressed, true, `${tp.id} 满 ${tp.rounds} 轮必须触发 AI 压缩`);
  assert.equal(compRes.mode, 'ai', `${tp.id} 压缩模式必须为 ai`);

  const statsAfter = P.getPersonaMemProgressSync(tp.id);
  assert.equal(statsAfter.rawRounds, tp.rounds - 50, `${tp.id} 压缩后应精确保留剩余 ${tp.rounds - 50} 轮未压原文`);
  assert.equal(statsAfter.episodeCount, 1, `${tp.id} 应生成 1 张不可变回忆卡`);

  // Day 8: switch to brand new Card D (沈知行) and ask about Day 1 event!
  curCardIdx = 3;
  const queryText = `还记得第一天咱俩说的「${tp.secret}」吗？都过去一周多了`;
  const casualBlock = await buildMemBlock(tp.id, { userText: queryText, isWork: false });
  const workBlock = await buildMemBlock(tp.id, { userText: queryText, isWork: true });
  const hasSecretInCasual = casualBlock.includes(tp.secret);
  const hasSecretInWork = workBlock.includes(tp.secret);
  const longMem = await P.loadPersonaLongMemory(tp.id);
  const ep0 = longMem.episodes[0];
  const hasDateSpan = Boolean(ep0?.rangeLabel && /\d{2}\/\d{2}/.test(ep0.rangeLabel));
  const spansMultipleCards = Array.isArray(ep0?.cards) && ep0.cards.length >= 2;

  assert.equal(hasSecretInCasual, true, `${tp.id}(${tp.name}) 第8天跨卡追问第1天事件必须能回忆起「${tp.secret}」`);
  assert.equal(hasDateSpan, true, `${tp.id} 回忆卡必须保留真实时间跨度(${ep0?.rangeLabel})`);
  assert.equal(spansMultipleCards, true, `${tp.id} 回忆卡必须记录跨卡来源(${JSON.stringify(ep0?.cards)})`);

  report.personasTested.push({
    id: tp.id,
    dept: tp.dept,
    name: tp.name,
    roundsBefore: statsBefore.rawRounds,
    roundsAfter: statsAfter.rawRounds,
    episodes: statsAfter.episodeCount,
    timeRange: ep0.rangeLabel,
    cardsInEpisode: ep0.cards,
    day1RecalledInCasual: hasSecretInCasual,
    day1RecalledInWork: hasSecretInWork,
  });
}

// === Scenario 2: Anti-Omniscience / Zero Cross-Persona Leakage (30 Ordered Pairs) ===
for (const a of TEST_PERSONAS) {
  for (const b of TEST_PERSONAS) {
    if (a.id === b.id) continue;
    report.antiOmnisciencePairsChecked++;
    const blockB = await buildMemBlock(b.id, { userText: `你知道「${a.secret}」吗？`, isWork: false });
    const rawB = (await P.loadPersonaMemory(b.id)).map((m) => m.text).join('\n');
    if (blockB.includes(a.secret) || rawB.includes(a.secret)) {
      report.antiOmniscienceLeaks.push({ from: a.id, to: b.id, secret: a.secret });
    }
  }
}
assert.equal(report.antiOmniscienceLeaks.length, 0, `严禁跨人物全知泄漏，发现泄漏: ${JSON.stringify(report.antiOmniscienceLeaks)}`);

// === Scenario 3: Exact Cross-Card 30 + 20 = 50 Trigger & Work Highlights ===
await P.replacePersonaMemory('W3', []);
await P.savePersonaLongMemory('W3', { coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] }, episodes: [], workHighlights: [], updatedAt: 0 });
const w3CardA = [];
for (let i = 0; i < 30; i++) {
  const t = DAY1_TS + i * 3600000;
  w3CardA.push(
    { ts: t, role: 'user', text: i === 0 ? '林晚卡第1轮：「跨卡暗号青梅酿」' : `林晚卡闲聊${i + 1}`, cardName: '林晚', dept: 'chat' },
    { ts: t + 5000, role: 'assistant', text: i === 0 ? '记住「跨卡暗号青梅酿」了' : `林晚卡回复${i + 1}`, cardName: '林晚', dept: 'chat' },
  );
}
await P.appendPersonaMemory('W3', w3CardA);
const res30 = await P.compressPersonaMemoryIfNeeded('W3', '白露');
assert.equal(res30.compressed, false, '卡A 30轮未满50轮不应触发压缩');

const w3CardB = [];
for (let i = 0; i < 20; i++) {
  const t = DAY1_TS + (30 + i) * 3600000;
  w3CardB.push(
    { ts: t, role: 'user', text: `苏青卡闲聊${i + 1}`, cardName: '苏青', dept: 'chat' },
    { ts: t + 5000, role: 'assistant', text: `苏青卡回复${i + 1}`, cardName: '苏青', dept: 'chat' },
  );
}
await P.appendPersonaMemory('W3', w3CardB);
const res50 = await P.compressPersonaMemoryIfNeeded('W3', '白露');
assert.equal(res50.compressed, true, '卡A 30轮 + 卡B 20轮 = 50轮必须跨卡自动触发压缩');
await P.appendPersonaWorkHighlight('W3', { ts: NOW - 1000, cardName: '林晚', dept: 'chat', text: '重构了林晚世界书的时间线冲突' });
const w3CardCBlock = await buildMemBlock('W3', { userText: '还记得跨卡暗号青梅酿吗', isWork: false });
assert.ok(w3CardCBlock.includes('跨卡暗号青梅酿'), '切到第三张卡仍应连上卡A+卡B压缩的记忆');
assert.ok(w3CardCBlock.includes('重构了林晚世界书的时间线冲突'), '应包含跨卡工作高光');
report.crossCardContinuity = {
  triggeredAt30: res30.compressed,
  triggeredAt50: res50.compressed,
  recalledOnCardC: true,
  workHighlightPresent: true,
};

// === Scenario 4: 12 Episodes (600 Rounds!) Anti-Decay & Out-of-Window Keyword Wakeup ===
const w1Long = await P.loadPersonaLongMemory('W1');
const ep1Snapshot = JSON.stringify(w1Long.episodes[0]);
for (let epNum = 2; epNum <= 12; epNum++) {
  const batch = [];
  const baseTs = DAY1_TS + epNum * 12 * 3600000;
  for (let r = 0; r < 50; r++) {
    batch.push(
      { ts: baseTs + r * 60000, role: 'user', text: `第${epNum}期话题「阶段暗号_${epNum}」第${r + 1}轮`, cardName: '苏青', dept: 'chat' },
      { ts: baseTs + r * 60000 + 5000, role: 'assistant', text: `第${epNum}期回复第${r + 1}轮`, cardName: '苏青', dept: 'chat' },
    );
  }
  await P.appendPersonaMemory('W1', batch);
  const cRes = await P.compressPersonaMemoryIfNeeded('W1', '温辞');
  assert.equal(cRes.compressed, true, `W1 第 ${epNum} 次压缩必须成功`);
}
const w1After12 = await P.loadPersonaLongMemory('W1');
assert.equal(w1After12.episodes.length, 12, 'W1 应精确累计 12 张不可变回忆卡');
assert.equal(JSON.stringify(w1After12.episodes[0]), ep1Snapshot, '经过 11 次后续压缩后，第 1 张回忆卡必须逐字节不可变、零衰减');

// Ask about Day 1 ("桂花糖藕") when Episode #1 is OUTSIDE recent-8 window (episodes #5..#12)!
const wakeupBlock = await buildMemBlock('W1', { userText: '咱们之前说好的桂花糖藕啥时候去吃？', isWork: false });
const ep1WokenUp = wakeupBlock.includes('写完校园篇一起去吃桂花糖藕') && wakeupBlock.includes(w1After12.episodes[0].rangeLabel);
// Also check what happens when user asks with a PARTIAL phrase ("桂花糖藕" vs keyword "写完校园篇一起去吃桂花糖藕")!
const wakeupPartial = await buildMemBlock('W1', { userText: '桂花糖藕', isWork: false });
const partialHit = wakeupPartial.includes(w1After12.episodes[0].rangeLabel);
report.multiCompression12Episodes = {
  totalEpisodes: w1After12.episodes.length,
  ep1Immutable: true,
  ep1WokenByFullSentence: ep1WokenUp,
  ep1WokenByShortKeyword: partialHit,
};
if (!ep1WokenUp || !partialHit) {
  report.findings.push(`⚠️ 发现重要记忆唤醒缺陷：当回忆卡超过 8 张（共 12 张）时，关键词唤醒对短词/子串匹配不够灵敏！(full=${ep1WokenUp}, short=${partialHit})`);
}

// === Scenario 5: API Failure Safety (先落盘后删原话) ===
mockCompressMode = 'fail500';
const d3Batch = [];
for (let r = 0; r < 52; r++) {
  d3Batch.push(
    { ts: DAY1_TS + r * 60000, role: 'user', text: `防丢测试第${r + 1}轮`, cardName: '林晚', dept: 'diag' },
    { ts: DAY1_TS + r * 60000 + 3000, role: 'assistant', text: `防丢回复第${r + 1}轮`, cardName: '林晚', dept: 'diag' },
  );
}
await P.replacePersonaMemory('D3', d3Batch);
const failRes = await P.compressPersonaMemoryIfNeeded('D3', '苏禾');
const d3AfterFail = await P.loadPersonaMemory('D3');
assert.equal(failRes.compressed, false, 'API 500 报错时必须返回 compressed=false');
assert.equal(d3AfterFail.length, 104, 'API 500 报错时必须 0 删除原话，保留全部 104 条消息');
report.apiFailureSafety = { compressed: failRes.compressed, msgsPreserved: d3AfterFail.length };
mockCompressMode = 'ok';

// === Scenario 6: Local Rolling Mode (0 API calls) + Export/Import Round-Trip ===
const cfgLocal = P.loadConfig();
cfgLocal.personaMemory = { mode: 'local', cycleRounds: 30 };
P.saveConfig(cfgLocal);
const callsBeforeLocal = mockApiCalls.length;
const localRes = await P.compressPersonaMemoryIfNeeded('D3', '苏禾');
const d3AfterLocal = await P.loadPersonaMemory('D3');
assert.equal(mockApiCalls.length, callsBeforeLocal, 'local 滚动模式严禁发起任何 API 请求');
assert.equal(localRes.compressed, true, 'local 模式超出 30 轮应滚动裁剪');
assert.equal(d3AfterLocal.length, 60, 'local 模式应精确保留最近 30 轮 (60条)');
report.localRollingMode = { apiCallsAdded: mockApiCalls.length - callsBeforeLocal, msgsAfterTrim: d3AfterLocal.length };

// Export / Import round-trip
const bundle = await P.exportAllPersonaMemoryBundle();
assert.equal(Object.keys(bundle.personas).length, 10, '导出包必须包含全部 全员');
await P.replacePersonaMemory('W1', []);
await P.savePersonaLongMemory('W1', { coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] }, episodes: [], workHighlights: [], updatedAt: 0 });
const impRes = await P.importAllPersonaMemoryBundle(bundle);
const w1Restored = await P.loadPersonaLongMemory('W1');
assert.equal(impRes.ok, true);
assert.equal(w1Restored.episodes.length, 12, '导入后 W1 的 12 张回忆卡必须完整恢复');
report.exportImportRoundTrip = { exportedPersonas: Object.keys(bundle.personas).length, restoredW1Episodes: w1Restored.episodes.length };


// === Scenario 7: 12-Day 200-Round Mixed Work+Casual Fusion & Pure-Work Auto-Fold ===
{
  const cfgAi = P.loadConfig();
  cfgAi.personaMemory = { mode: 'ai', cycleRounds: 50 };
  P.saveConfig(cfgAi);
  const DAY = 24 * 3600 * 1000;
  const baseDay1 = new Date('2026-12-01T10:00:00+09:00').getTime();
  const cardPool = ['林晚', '苏青', '白露未晞', '顾沉', '沈知行', '江叙', '许星河', '程野', '陆昭', '周屿', '谢临', '裴衍'];
  let w4CompressCount = 0;
  const callsBeforeS7 = mockApiCalls.length;
  for (let day = 0; day < 12; day++) {
    const dayStart = baseDay1 + day * DAY;
    const card = cardPool[day];
    await P.appendPersonaWorkHighlight('W4', {
      ts: dayStart + 1 * 3600 * 1000,
      cardName: card,
      dept: 'chat',
      text: day === 2 ? '大修了《白露未晞》的校园篇世界书条目与开场白节奏' : `调整了《${card}》的角色背景设定`,
    });
    await P.appendPersonaWorkHighlight('W4', {
      ts: dayStart + 3 * 3600 * 1000,
      cardName: card,
      dept: 'chat',
      text: `润色了《${card}》的对话语气`,
    });
    const roundsToday = day < 8 ? 15 : 14;
    for (let r = 0; r < roundsToday; r++) {
      const ts = dayStart + (4 + r * 0.5) * 3600 * 1000;
      await P.appendPersonaMemory('W4', [
        { role: 'user', text: `第${day + 1}天闲聊第${r + 1}轮，今天在折腾《${card}》`, cardName: card, ts },
        { role: 'assistant', text: `第${day + 1}天收到，陪你聊聊《${card}》`, cardName: card, ts: ts + 30000 },
      ]);
      const res = await P.compressPersonaMemoryIfNeeded('W4', '夏绯');
      if (res?.compressed) w4CompressCount++;
    }
  }
  const s7Calls = mockApiCalls.slice(callsBeforeS7);
  const w4PromptHadPeriodWork = s7Calls.some((c) => {
    const txt = JSON.stringify(c || '');
    return txt.includes('同期该同事经手的工作记录参考') && txt.includes('白露未晞');
  });
  const w4Raw = await P.loadPersonaMemory('W4');
  const w4Long = await P.loadPersonaLongMemory('W4');
  const day12WorkMem = P.MKW_Personas.formatPersonaCrossCardMemory(w4Raw, {
    currentUserText: '第三天帮我改的那张卡，你还记得吗？',
    longMemory: w4Long,
    workModeLite: true,
  });

  // Pure-work persona P3 (22 card edits, 0 casual rounds)
  for (let i = 0; i < 22; i++) {
    const day = Math.floor(i / 2);
    const card = cardPool[day % cardPool.length];
    await P.appendPersonaWorkHighlight('P3', {
      ts: baseDay1 + day * DAY + (i % 2) * 3600 * 1000,
      cardName: card,
      dept: 'preset',
      text: day === 2 && i % 2 === 0 ? '调整了《白露未晞》的预设破限与文风参数' : `例行优化《${card}》预设`,
    });
  }
  const p3Long = await P.loadPersonaLongMemory('P3');
  const p3Day12Mem = P.MKW_Personas.formatPersonaCrossCardMemory([], {
    currentUserText: '第三天帮我改的那张卡你还记得吗？',
    longMemory: p3Long,
    workModeLite: true,
  });

  report.mixed12Day200Rounds = {
    w4CompressCount,
    w4Episodes: w4Long.episodes.length,
    w4PromptReceivedPeriodWork: w4PromptHadPeriodWork,
    w4Day12WorkModeRecallsBaiLu: day12WorkMem.includes('白露未晞'),
    w4HasAntiHallucinationRule: day12WorkMem.includes('记忆真实性原则'),
    p3PureWorkHighlights: p3Long.workHighlights.length,
    p3AutoFoldedWorkEpisodes: p3Long.episodes.filter((e) => e.isWorkSummary).length,
    p3Day12WorkModeRecallsBaiLu: p3Day12Mem.includes('白露未晞'),
  };
  if (!report.mixed12Day200Rounds.w4PromptReceivedPeriodWork || !report.mixed12Day200Rounds.w4Day12WorkModeRecallsBaiLu || !report.mixed12Day200Rounds.p3Day12WorkModeRecallsBaiLu) {
    report.findings.push('Scenario 7 failed: 12-day 200-round mixed or pure-work Day-3 recall failed');
  }
}

console.log(JSON.stringify(report, null, 2));

process.exit(0);
