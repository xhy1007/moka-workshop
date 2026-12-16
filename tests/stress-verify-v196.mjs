import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = process.cwd();
const BUNDLE_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
const bundleObj = JSON.parse(fs.readFileSync(BUNDLE_JSON, 'utf8'));
const scriptContent = bundleObj.content;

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
    failures.push({ name, error: err?.message || String(err) });
    console.log(`  ❌ ${name}: ${err?.message || err}`);
  }
}

console.log('\n========== v1.9.7 极端压测缺陷定向回归验证 ==========\n');

// 1. P0: ui.js has zero escapeHtml() calls
await test('P0-1: workbench/ui.js 不再调用未定义的 escapeHtml() 并注册清理', () => {
  const uiSrc = readWorkbenchUiSource(ROOT);
  assert.equal(/\bescapeHtml\s*\(/.test(uiSrc), false, '仍残留 escapeHtml(');
  assert.equal(/registerWorkbenchCleanup/.test(uiSrc), true, '缺少 __MKW_SYNC_VER_UI__ 清理注册');
});

// 2. P0: updater.js pure-JS SHA-256 works without crypto.subtle
await test('P0-2: updater.js 纯 JS SHA-256 兜底在无 crypto.subtle 环境精确匹配标准哈希', async () => {
  const updaterSrc = fs.readFileSync(path.join(ROOT, 'src/core/updater.js'), 'utf8');
  const ctx = vm.createContext({
    EXT_VERSION: '1.9.7',
    TextEncoder,
    Uint8Array,
    crypto: {},
    console,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: {},
    Date,
    Math,
  });
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInContext(updaterSrc + '\n;this.__U = MKW_Updater;', ctx);
  const hEmpty = await ctx.__U.computeSha256Hex('');
  assert.equal(hEmpty, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const hAbc = await ctx.__U.computeSha256Hex('abc');
  assert.equal(hAbc, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const hZh = await ctx.__U.computeSha256Hex('幕后工坊v1.9.6');
  const nodeHash = crypto.createHash('sha256').update('幕后工坊v1.9.6', 'utf8').digest('hex');
  assert.equal(hZh, nodeHash);
});

// 3. P1: updater.js mirror fallback when mirror 1 returns >30KB HTML error page
await test('P1-1: updater.js validateDownloadedBundle 拦截 >30KB HTML 劫持页并切镜像', async () => {
  const updaterSrc = fs.readFileSync(path.join(ROOT, 'src/core/updater.js'), 'utf8');
  const validJs = '// 幕后工坊 bundle\nfunction __trtpWanengDispose(){}\nconst EXT_VERSION = "1.9.7";\n' + 'const __pad = "' + 'a'.repeat(32000) + '";\n';
  const nodeHash = crypto.createHash('sha256').update(validJs, 'utf8').digest('hex');
  const ctx = vm.createContext({
    EXT_VERSION: '1.9.7',
    TextEncoder,
    Uint8Array,
    crypto: {},
    console,
    Function,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: {},
    Date,
    Math,
  });
  ctx.window = ctx;
  ctx.top = ctx;
  vm.runInContext(updaterSrc + '\n;this.__U = MKW_Updater;', ctx);

  const htmlEvil = '<!DOCTYPE html><html><body>' + 'x'.repeat(35000) + '</body></html>';
  await assert.rejects(() => ctx.__U.validateDownloadedBundle(htmlEvil, { sha256: nodeHash }), /非有效幕后工坊脚本|拦截/);
  const rGood = await ctx.__U.validateDownloadedBundle(validJs, { sha256: nodeHash });
  assert.equal(rGood, true, '合法代码应通过纯JS SHA-256与语法预检');
});

// 4. P1: entry/index.js NaN pointer guard & listener cleanup
await test('P1-2: entry/index.js 含 NaN 坐标防御、resize 独立解绑及 dispose 清理 timers/pagehide', () => {
  const entrySrc = fs.readFileSync(path.join(ROOT, 'src/entry/index.js'), 'utf8');
  assert.equal(/Number\.isFinite\(/.test(entrySrc), true, '缺少 Number.isFinite 防御');
  assert.equal(/orbResizeCleanup/.test(entrySrc), true, '缺少 orbResizeCleanup');
  assert.equal(/removeEventListener\(['"]pagehide['"]/.test(entrySrc), true, '缺少 pagehide 移除');
});

// 5. P0/P1: storage.js clearPersonaMemoriesHard covers W1-W4 & importAllPersonaMemoryBundle blocks [] overwrite
await test('P0-3: storage.js clearPersonaMemoriesHard 覆盖全部 全员含 W1~W4，且导入拒绝对非纯对象/数组覆写', async () => {
  const storageSrc = fs.readFileSync(path.join(ROOT, 'src/core/storageConfigSync.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storagePersonaMemory.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storageArtifacts.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storageConfigStore.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storageSessions.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storageMaintenance.js'), 'utf8')
    + '\n' + fs.readFileSync(path.join(ROOT, 'src/core/storage.js'), 'utf8');
  assert.equal(/['"]C1['"]/.test(storageSrc), false, '不应残留旧 ID C1-C4');
  assert.equal(/isPlainObj/.test(storageSrc), true, '缺少 isPlainObj 防护');
  const lsMap = new Map();
  const ctx = vm.createContext({
    console,
    Date,
    Math,
    storageWarning: () => {},
    JSON,
    localStorage: {
      getItem(k) { return lsMap.has(k) ? lsMap.get(k) : null; },
      setItem(k, v) { lsMap.set(k, String(v)); },
      removeItem(k) { lsMap.delete(k); },
    },
    window: {},
  });
  ctx.window = ctx;
  ctx.top = ctx;
  ctx.getTopWin = () => ctx;
  vm.runInContext(storageSrc + '\n;this.__exp = { savePersonaLongMemory, loadPersonaLongMemory, importAllPersonaMemoryBundle };', ctx);
  await ctx.__exp.savePersonaLongMemory('P1', { coreProfile: { habits: ['爱喝手冲咖啡'], milestones: ['一起修过卡'] } });
  const r1 = await ctx.__exp.importAllPersonaMemoryBundle({ personas: { P1: { longMem: ['malicious'] } } });
  assert.equal(r1.count, 0, '非法数组 longMem 不应计入导入数');
  const after = await ctx.__exp.loadPersonaLongMemory('P1');
  assert.equal(after.coreProfile.habits[0], '爱喝手冲咖啡', '非法数组 longMem 不应清空原有长期记忆');
});

// 6. P1: personas.js cross-iframe localStorage & zero lookbehinds
await test('P1-3: personas.js 零裸 localStorage 与零正则后行断言', () => {
  const pSrc = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  assert.equal(/(?:^|[^\w.])localStorage\.(?:get|set|remove)Item\((?:PANTRY_STORAGE_KEY|OFFLINE_DIARY_STORAGE_KEY)/.test(pSrc), false, '仍存在裸 localStorage 调用');
  assert.equal(/\(\?<[=!]/.test(pSrc), false, 'personas.js 严禁使用正则后行断言');
});

// 7. P1: personas.js bond clamping, 15 PII blocks, meal shift copy alignment
await test('P1-4: personas.js 羁绊数值夹紧 + 茶水间 15 类 PII 全拦截 + 饭点班次精准对齐', () => {
  const pSrc = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf8');
  const ls = new Map();
  const topWin = {
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
    },
  };
  const ctx = vm.createContext({
    console, Date, Math, JSON, Set, Map, Array, Object, Number, String, Boolean,
    setTimeout: () => 0,
    clearTimeout: () => {},
    getTopWin: () => topWin,
    window: topWin,
    localStorage: topWin.localStorage,
  });
  vm.runInContext(pSrc + '\n;this.__M = MKW_Personas;', ctx);
  const M = ctx.__M;

  M.setBondRecord('P1', { activeDays: 999999, chatTurns: -50, workTurns: Infinity, lastSeenTs: 999999999999999, confessedTs: -1 });
  const rec = M.getBondRecord('P1');
  assert.equal(rec.activeDays, 3650);
  assert.equal(rec.chatTurns, 0);
  assert.equal(rec.workTurns, 0);
  assert.ok(rec.lastSeenTs > 0 && rec.lastSeenTs <= Date.now(), `future lastSeenTs must be clamped to <= now, got ${rec.lastSeenTs}`);
  assert.equal(rec.confessedTs, 0);

  const piiSamples = [
    '帮我跟大家说一声我手机号是13812345678',
    '帮我跟大家说一声我身份证号11010119900101123X',
    '帮我跟大家说一声我银行卡6222021234567890123',
    '帮我跟大家说一声API key是 sk-proj1234567890abcdef',
    '帮我跟大家说一声密钥 AIzaSyD-1234567890abcdef',
    '帮我跟大家说一声我微信 wxid_abc123456',
    '帮我跟大家说一声我邮箱 test.user@example.com',
    '帮我跟大家说一声我密码是 Abc123456',
    '帮我跟大家说一声我家住朝阳区幸福小区3栋',
    '帮我跟大家说一声我真名叫张三',
    '最近在吃舍曲林，去精神科复诊了',
    '昨天去医院做手术住院了',
    '我月薪3万但欠债50万还房贷',
    '别跟别人说我讨厌小橘',
    '我喜欢你，我们在一起吧',
  ];
  for (const s of piiSamples) {
    const out = M.capturePantryFromUserText('P3', s, Date.now());
    assert.equal(out, null, `隐私样本未被拦截: ${s}`);
  }

  const t2300 = new Date(2026, 11, 13, 23, 0, 0).getTime();
  const supperLate = M.buildMealSocialBrief('P1', t2300);
  assert.ok(supperLate.includes('晚班'), `23:00 宵夜应为晚班，实际: ${supperLate}`);
  assert.ok(!supperLate.includes('夜班'), `23:00 宵夜不应误写夜班，实际: ${supperLate}`);

  const t0030 = new Date(2026, 11, 13, 0, 30, 0).getTime();
  const supperNight = M.buildMealSocialBrief('P1', t0030);
  assert.ok(supperNight.includes('夜班'), `00:30 宵夜应为夜班，实际: ${supperNight}`);

  const t0745 = new Date(2026, 11, 13, 7, 45, 0).getTime();
  const bfNight = M.buildMealSocialBrief('P1', t0745);
  assert.ok(bfNight.includes('快下夜班前'), `07:45 早餐应为快下夜班前，实际: ${bfNight}`);

  const t0830 = new Date(2026, 11, 13, 8, 30, 0).getTime();
  const bfEarly = M.buildMealSocialBrief('P1', t0830);
  assert.ok(bfEarly.includes('刚交接完早班'), `08:30 早餐应为刚交接完早班，实际: ${bfEarly}`);
});

// 8. P0/P1: llmClient.js O(N) CoT stripper ReDoS immunity, nested tags, unclosed tags, multi-timestamp, SSE tail
await test('P0-4: llmClient.js 线性 CoT 剥离免疫 40000 标签 ReDoS + 嵌套/未闭合标签 + 连续时间戳 + SSE 尾字节', () => {
  const lSrc = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
  const ctx = vm.createContext({ console, Date, Math, JSON, Set, Map, Array, Object, Number, String, Boolean });
  vm.runInContext(lSrc + '\n;this.__exp = { stripAiThinkingAndWrappers };', ctx);
  const strip = ctx.__exp.stripAiThinkingAndWrappers;

  const evil = '<think>'.repeat(40000) + 'payload text';
  const t0 = Date.now();
  const rEvil = strip(evil);
  const dt = Date.now() - t0;
  assert.ok(dt < 200, `ReDoS 耗时过长: ${dt}ms`);
  assert.equal(rEvil, '', '未闭合 <think> 尾部不应泄漏思考文本');

  const nested = '<think>outer <think>inner</think> still outer</think>真实正文';
  assert.equal(strip(nested), '真实正文');

  const unclosedJson = '<think>思考未闭合...\n```json\n{"ok":true}\n```';
  assert.equal(strip(unclosedJson), '```json\n{"ok":true}\n```');

  const multiTs = '[05:00] [05:01:02] 正文里的时间 [12:30] 必须保留';
  assert.equal(strip(multiTs), '正文里的时间 [12:30] 必须保留');

  assert.equal(/const tailStr = decoder\.decode\(\);/.test(lSrc), true);
});

// 9. P1: patchValidator.js multiline template literal, unclosed quote, empty patch.find
await test('P1-5: patchValidator.js EJS 多行模板字符串/未闭合引号校验 + 拦截空 patch.find', async () => {
  const pSrc = fs.readFileSync(path.join(ROOT, 'src/core/patchValidator.js'), 'utf8');
  const ctx = vm.createContext({
    console, Date, Math, JSON, Set, Map, Array, Object, Number, String, Boolean,
    sanitizeBookName: (b) => String(b || '').trim(),
    extractCtagFromText: () => '',
  });
  vm.runInContext(pSrc + '\n;this.__exp = { validateEjsSyntax, validateOperations };', ctx);

  const okTpl = '<% const s = `第一行“中文引号”\n第二行`; %>';
  const rOk = ctx.__exp.validateEjsSyntax(okTpl);
  assert.equal(rOk.ok, true, `多行模板字符串误报: ${rOk.error}`);

  const badQuote = '<% const s = "unclosed; %>';
  const rBad = ctx.__exp.validateEjsSyntax(badQuote);
  assert.equal(rBad.ok, false, '未闭合英文引号未被拦截');

  const resOps = await ctx.__exp.validateOperations(
    [{ action: 'patch', book: 'test_wb', comment: 'e1', patches: [{ find: '', replace: 'abc' }] }],
    'test_wb',
    {}
  );
  assert.ok(resOps[0]._errors.some((e) => e.includes('find 不能为空字符串')), `空 find 应报错，实际: ${JSON.stringify(resOps[0]._errors)}`);
});

// 10. P2: main.css every dvh has vh fallback & zero backdrop-filter blur
await test('P2-1: main.css 全部 6 处 dvh 均含 vh 降级回退且零 backdrop-filter blur', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
  const lines = css.split('\n');
  let dvhCount = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('dvh')) {
      dvhCount++;
      const prev = lines[i - 1] || '';
      assert.ok(prev.includes('vh') && !prev.includes('dvh'), `第 ${i + 1} 行 dvh 缺少前一行 vh 回退: ${lines[i].trim()}`);
    }
  }
  assert.equal(dvhCount, 6, `预期 6 处 dvh，实际 ${dvhCount}`);
  assert.equal(/backdrop-filter\s*:\s*blur/i.test(css), false, '严禁使用 backdrop-filter: blur');
});

// 11. P1: Zero regex lookbehinds across entire bundled script (iOS < 16.4 Safari compat)
await test('P1-6: 打包产物全量零正则后行断言 (?<= / (?<! 兼容旧版 iOS Safari', () => {
  assert.equal(/\(\?<[=!]/.test(scriptContent), false, '产物中发现正则后行断言');
});

console.log(`\n========== 定向压测回归汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
if (failed > 0) {
  for (const f of failures) console.error('FAIL:', f.name, '->', f.error);
  process.exit(1);
}
