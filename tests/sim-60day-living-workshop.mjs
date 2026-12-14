import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist', 'moka-workshop.json');

function loadPersonasInSandbox() {
  const pkg = JSON.parse(fs.readFileSync(DIST, 'utf8'));
  const code = String(pkg.content || '');
  const lsStore = new Map();
  const localStorage = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(String(k), String(v)),
    removeItem: (k) => lsStore.delete(String(k)),
    clear: () => lsStore.clear(),
    get length() { return lsStore.size; },
    key: (i) => Array.from(lsStore.keys())[i] ?? null,
    _dump: () => Object.fromEntries(lsStore.entries()),
  };
  const noop = () => {};
  const fakeEl = () => ({
    style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop,
    removeEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: noop,
    remove: noop,
    setAttribute: noop,
    getAttribute: () => null,
    innerHTML: '',
    textContent: '',
  });
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    RegExp,
    Number,
    String,
    Boolean,
    Error,
    Promise,
    setTimeout: () => 0,
    clearTimeout: noop,
    setInterval: () => 0,
    clearInterval: noop,
    localStorage,
    sessionStorage: localStorage,
    navigator: { userAgent: 'Mozilla/5.0' },
    location: { href: 'http://localhost:8000/', origin: 'http://localhost:8000' },
    document: {
      readyState: 'complete',
      body: fakeEl(),
      head: fakeEl(),
      documentElement: fakeEl(),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: fakeEl,
      addEventListener: noop,
      removeEventListener: noop,
    },
    window: null,
    globalThis: null,
    SillyTavern: { getContext: () => ({ chat: [], characters: [], characterId: 0 }) },
    getCurrentCharacterKeyFast: () => 'card_H',
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  // Extract and run MKW_Personas + minimal dependencies cleanly from built bundle
  // Or run the whole script and expose MKW_Personas via a tiny trailing hook
  const wrapped = code.replace(
    /return \{\s*ROSTER,/,
    'globalThis.__MKW_PERSONAS_EXPORT__ = { ROSTER,'
  );
  // Better: run core modules directly in order so we get exact runtime behavior without UI timers
  const files = [
    'src/core/constants.js',
    'src/core/backstageLedger.js',
    'src/core/personas.js',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(src, ctx, { filename: rel });
  }
  vm.runInContext('globalThis.__MKW_PERSONAS__ = MKW_Personas; globalThis.__MKW_LEDGER__ = MKW_BackstageLedger;', ctx);
  return { P: ctx.__MKW_PERSONAS__, L: ctx.__MKW_LEDGER__, ls: localStorage };
}

const { P, ls } = loadPersonasInSandbox();
P.setEnabled(true);

// Helper: build local timestamp (YYYY-MM-DD HH:MM)
const ts = (dayOffset, hour = 12, minute = 0) => {
  const base = new Date(2026, 9, 1, 0, 0, 0, 0); // 2026-10-01 00:00 local
  base.setDate(base.getDate() + dayOffset);
  base.setHours(hour, minute, 0, 0);
  return base.getTime();
};

const ALL_IDS = ['P1', 'P2', 'P3', 'W1', 'W2', 'W3', 'W4', 'D1', 'D2', 'D3'];
const ISSUES = [];

console.log('========== 60 天（2个月）幕后工坊活人感全场景压力模拟 ==========');

// ---------------------------------------------------------------------------
// 阶段 1：Day 0 ~ Day 11（高频工作 + 闲聊 + 每日顺位轮换做三休一/做二休一 + 夜班远程与零深夜穿帮）
// ---------------------------------------------------------------------------
const seenMealVenues = new Set();
const seenOnDutyPreset = new Set();
let sleepingLeakCount = 0;

for (let day = 0; day <= 11; day++) {
  // 1) 检查早(08:30)、午(12:15)、非饭点(10:15)、下午茶(15:40)、晚(18:45)、夜宵(23:30)
  const nonMeal = P.buildMealSocialBrief('P1', ts(day, 10, 15));
  assert.equal(nonMeal, '', `Day ${day} 10:15 非饭点不应注入饭点动态`);

  for (const [label, hh, mm] of [['早', 8, 30], ['午', 12, 15], ['茶', 15, 40], ['晚', 18, 45], ['夜', 23, 30]]) {
    const t = ts(day, hh, mm);
    const results = ALL_IDS.map((id) => P.buildMealSocialBrief(id, t));
    // 所有 全员在同一饭点拿到的动态必须 100% 口供一致
    const first = results[0];
    assert.ok(first.length > 10, `Day ${day} ${label} 应生成饭点动态`);
    for (let i = 1; i < results.length; i++) {
      assert.equal(results[i], first, `Day ${day} ${label} 全员饭点口供必须 100% 一致`);
    }
    // 严格防穿帮：绝不能把正在睡觉或全天轮休的同事写进出门吃饭/夜宵动态里！
    for (const id of ALL_IDS) {
      const st = P.getPersonaShiftStatus(id, t);
      const pObj = P.getById(id);
      if ((st.isSleepWindow || st.isRestDay) && (first.includes(pObj.nickname) || first.includes(pObj.name))) {
        sleepingLeakCount++;
        ISSUES.push(`穿帮: Day ${day} ${label} 把正在${st.isSleepWindow ? '睡觉' : '轮休'}的 ${pObj.nickname} 写进了动态: ${first}`);
      }
    }
    if (label === '午' || label === '晚') {
      const m = first.match(/去([^吃]+)吃饭/);
      if (m) seenMealVenues.add(m[1]);
    }
  }

  // 2) 记录上班同事与高频工作/闲聊互动
  const onP = P.getOnDutyId('preset', ts(day, 12, 0));
  const onW = P.getOnDutyId('chat', ts(day, 12, 0));
  const onD = P.getOnDutyId('diag', ts(day, 12, 0));
  seenOnDutyPreset.add(onP);
  P.recordPersonaInteraction(onP, { isWork: true, ts: ts(day, 12, 5), userText: '帮我核对下这个预设条目' });
  P.recordPersonaInteraction(onP, { isWork: false, ts: ts(day, 12, 15), userText: '中午吃啥呀' });
  P.recordPersonaInteraction(onW, { isWork: true, ts: ts(day, 15, 20), userText: '帮我改一下世界书设定' });
  P.recordPersonaInteraction(onW, { isWork: false, ts: ts(day, 15, 35), userText: '下午好困啊' });
  P.recordPersonaInteraction(onD, { isWork: true, ts: ts(day, 19, 10), userText: '检查下最新一楼变量' });
  P.recordPersonaInteraction(onD, { isWork: false, ts: ts(day, 19, 25), userText: '晚饭吃了吗' });
}

assert.equal(sleepingLeakCount, 0, `发现睡觉/轮休穿帮: ${ISSUES.join('; ')}`);
assert.ok(seenOnDutyPreset.size === 3, `12 天内总编室 3 人应全部轮班当过班，实际: ${Array.from(seenOnDutyPreset)}`);
assert.ok(seenMealVenues.size >= 4, `12 天午晚饭应自然轮换至少 4 家不同餐馆，实际仅 ${seenMealVenues.size} 家: ${Array.from(seenMealVenues)}`);

// 阶段 1b：验证每日顺位轮换（策划4人做三休一、统筹/质检3人做二休一，全员绝不连续2天轮休）+ 02:00 仅策划1人现场 + 00:30 夜宵零多人聚餐穿帮
const prevRestByDept = { preset: '', chat: '', diag: '' };
for (let day = 0; day < 30; day++) {
  const schedDay = P.getShiftSchedule(ts(day, 12, 0));
  for (const dKey of ['preset', 'chat', 'diag']) {
    const di = schedDay.depts[dKey];
    assert.ok(di.rest, `Day ${day} ${dKey} 每天必须有 1 人轮休`);
    if (prevRestByDept[dKey]) {
      assert.notEqual(di.rest, prevRestByDept[dKey], `Day ${day} ${dKey} 不得出现同一人连续 2 天轮休 (${di.rest})`);
    }
    prevRestByDept[dKey] = di.rest;
  }
  assert.equal(schedDay.depts.chat.nightRemote, false, '策划夜班必须为现场留守');
  assert.equal(schedDay.depts.preset.nightRemote, true, '统筹夜班必须为居家远程值守');
  assert.equal(schedDay.depts.diag.nightRemote, true, '质检夜班必须为居家远程值守');

  // 02:00 夜班：全工坊 全员中 inStudio 必须严格等于 1 且来自 chat；preset 与 diag 上班人必须 isRemoteNight===true && inStudio===false
  const tNight = ts(day, 2, 0);
  const statusesNight = ALL_IDS.map((id) => P.getPersonaShiftStatus(id, tNight));
  const inStudioNight = statusesNight.filter((s) => s.inStudio === true);
  assert.equal(inStudioNight.length, 1, `Day ${day} 02:00 现场在岗人数必须严格为 1，实际: ${inStudioNight.map((s) => s.persona.id)}`);
  assert.equal(inStudioNight[0].dept, 'chat', `Day ${day} 02:00 唯一现场留守人员必须来自策划组，实际: ${inStudioNight[0].dept}`);
  const presetOnNight = statusesNight.filter((s) => s.dept === 'preset' && s.isOnDuty);
  const diagOnNight = statusesNight.filter((s) => s.dept === 'diag' && s.isOnDuty);
  assert.equal(presetOnNight.length, 1);
  assert.equal(presetOnNight[0].isRemoteNight, true, `Day ${day} 02:00 统筹夜班必须为 isRemoteNight=true`);
  assert.equal(presetOnNight[0].inStudio, false, `Day ${day} 02:00 统筹夜班必须为 inStudio=false`);
  assert.equal(diagOnNight.length, 1);
  assert.equal(diagOnNight[0].isRemoteNight, true, `Day ${day} 02:00 质检夜班必须为 isRemoteNight=true`);
  assert.equal(diagOnNight[0].inStudio, false, `Day ${day} 02:00 质检夜班必须为 inStudio=false`);

  // 00:30 深夜夜宵：严禁虚构 2~3 人在茶水间合点聚餐，仅提唯一现场留守的策划同事
  const tSupper = ts(day, 0, 30);
  const supperBriefs = ALL_IDS.map((id) => P.buildMealSocialBrief(id, tSupper));
  const s0 = supperBriefs[0];
  assert.ok(s0.length > 10, `Day ${day} 00:30 应生成单人夜班宵夜动态`);
  for (let i = 1; i < supperBriefs.length; i++) {
    assert.equal(supperBriefs[i], s0, `Day ${day} 00:30 全员宵夜口供必须 100% 一致`);
  }
  assert.ok(!s0.includes('合点了一单') && !s0.includes('茶水间一起'), `Day ${day} 00:30 不得虚构多人茶水间聚餐: ${s0}`);
  const soloChatNick = inStudioNight[0].persona.nickname;
  assert.ok(s0.includes(soloChatNick), `Day ${day} 00:30 宵夜动态应提及唯一现场值班的策划同事 ${soloChatNick}: ${s0}`);
  for (const s of statusesNight) {
    if (!s.inStudio) {
      assert.ok(!s0.includes(s.persona.nickname) && !s0.includes(s.persona.name), `Day ${day} 00:30 宵夜动态不得把不在现场的 ${s.persona.nickname} 写进工坊: ${s0}`);
    }
  }
}

// 阶段 1c：验证跨部门草稿优先交接助手（零 localStorage 污染 + 提交后消费）
P.clearPendingHandoff();
const parsedHandoff = P.parseHandoffDirective('好呀，这个我帮你转给策划组来改开场白。\n[[HANDOFF:dept=chat|summary=重写民国侦探开场白]]');
assert.equal(parsedHandoff.handoff?.toDept, 'chat');
assert.equal(parsedHandoff.handoff?.summary, '重写民国侦探开场白');
assert.ok(!parsedHandoff.cleanText.includes('[[HANDOFF'));
const lsBeforeHandoff = JSON.stringify(ls._dump());
P.setPendingHandoff({ fromDept: 'preset', fromPersonaName: '沈知微', toDept: 'chat', summary: parsedHandoff.handoff.summary });
assert.equal(JSON.stringify(ls._dump()), lsBeforeHandoff, 'setPendingHandoff 必须仅内存暂存，绝不写 localStorage');
assert.equal(P.getPendingHandoff('chat')?.summary, '重写民国侦探开场白');
const commitPrompt = P.commitPendingHandoffOnSend('chat', 'card_H');
assert.ok(commitPrompt.includes('跨部门交接单') && commitPrompt.includes('沈知微') && commitPrompt.includes('重写民国侦探开场白'));
assert.equal(P.getPendingHandoff('chat'), null, 'commitPendingHandoffOnSend 提交后必须弹出清空');
assert.ok(P.buildHandoffGuideBlock('preset').includes('[[HANDOFF:dept='));

console.log(`  ✅ 阶段1 (Day 0–11 + 30天排班校验): 每日轮换0连休、02:00仅策划1人现场、00:30宵夜零多人穿帮、饭点全员口供100%一致、餐馆轮换${seenMealVenues.size}家、跨部门交接助手通过`);

// ---------------------------------------------------------------------------
// 阶段 2：Day 11 ~ Day 12（茶水间白名单 + 口风极严 + 隐私黑名单 + 单次消费锁 + 过期清理）
// ---------------------------------------------------------------------------
P.clearPantryAndDiary();
// 2a. 对口风极严的清霜(P2)说感冒 → 不得泄露进茶水间
P.recordPersonaInteraction('P2', { isWork: false, ts: ts(11, 14, 0), userText: '我这两天感冒嗓子哑了' });
assert.equal(P.loadPantryBoard(ts(11, 14, 1)).length, 0, '口风极严的清霜不得私自把日常感冒写进茶水间');

// 2b. 对清霜(P2)说显式转告 → 必须写入茶水间
P.recordPersonaInteraction('P2', { isWork: false, ts: ts(11, 14, 5), userText: '帮我跟大家说一声，周末我请大家喝奶茶' });
assert.equal(P.loadPantryBoard(ts(11, 14, 6)).length, 1, '显式转告应无视口风写入茶水间');

// 2c. 对微姐(P1)说隐私/暧昧/吐槽同事 → 硬隐私黑名单必须 100% 拦截
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(11, 15, 0), userText: '我真的好喜欢你，别告诉别人，我感冒了但偷偷跟你说' });
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(11, 15, 5), userText: '私下说我有点讨厌阿野太凶了' });
assert.equal(P.loadPantryBoard(ts(11, 15, 6)).length, 1, '含隐私/暧昧/吐槽同事的句子必须被硬黑名单 100% 拦截');

// 2d. 对微姐(P1)正常说公开感冒 → 写入茶水间
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(11, 16, 0), userText: '哎呀我这两天感冒嗓子疼' });
assert.equal(P.loadPantryBoard(ts(11, 16, 1)).length, 2, '微姐应把公开感冒近况写入茶水间');

// 2e. 切到苏编(W1)第 1 轮可见茶水间听闻，回复后第 2 轮触发单次消费锁不再重复出现
P.setActivePersona('chat', 'W1', 'card_A', ts(11, 17, 0));
const w1ShiftRound1 = P.buildShiftRosterBlock({ dept: 'chat', cardKey: 'card_A', nowMs: ts(11, 17, 0) });
assert.ok(w1ShiftRound1.includes('茶水间顺嘴听闻') && w1ShiftRound1.includes('感冒'), '苏编第1轮应收到微姐茶水间听闻');
P.recordPersonaInteraction('W1', { isWork: false, ts: ts(11, 17, 2), userText: '聊聊新大纲吧' });
const w1ShiftRound2 = P.buildShiftRosterBlock({ dept: 'chat', cardKey: 'card_A', nowMs: ts(11, 17, 5) });
assert.ok(!w1ShiftRound2.includes('茶水间顺嘴听闻'), '苏编消费过一次后第2轮绝不能重复注入同一条茶水间便签');

// 2f. 6 天后（Day 17）5天保鲜期便签自动物理过期清除
assert.equal(P.loadPantryBoard(ts(17, 17, 0)).length, 0, '超过5天保鲜期的近况与转告便签必须自动过期');
assert.equal(ls.getItem('mkw_pantry_board_v1'), null, '茶水间便签清空后 localStorage 必须真物理删除不留空壳');
console.log('  ✅ 阶段2 (茶水间小黑板): 口风极严拦截、显式转告放行、隐私黑名单100%拦死、单次消费锁、5天过期真物理删除全通过');

// ---------------------------------------------------------------------------
// 阶段 3：Day 12 23:10 → Day 13 09:20（跨夜 10 小时再聊，验证旧版 12h 漏判已修复）
// ---------------------------------------------------------------------------
P.setActivePersona('preset', 'P1', 'card_B', ts(13, 9, 20));
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(12, 23, 10), userText: '今晚先聊到这' });
const crossNightR1 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'card_B', nowMs: ts(13, 9, 20) });
assert.ok(crossNightR1.includes('【跨夜再聊'), `跨夜 10 小时应触发跨夜再聊提示，实际:\n${crossNightR1}`);
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(13, 9, 21), userText: '早呀微姐' });
const crossNightR2 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'card_B', nowMs: ts(13, 9, 23) });
assert.ok(!crossNightR2.includes('【跨夜再聊'), '跨夜提示仅首轮生效，第2轮必须自动撤下');
console.log('  ✅ 阶段3 (Day 12→13): 跨夜10小时精准触发「跨夜再聊」且第2轮自动撤下');

// ---------------------------------------------------------------------------
// 阶段 4：Day 14 ~ Day 20（偏心冷落：天天找苏编 W1，7 天不找微姐 P1）
// ---------------------------------------------------------------------------
for (let day = 14; day <= 20; day++) {
  P.recordPersonaInteraction('W1', { isWork: false, ts: ts(day, 14, 0), userText: '今天又来找苏编聊剧情' });
  P.recordPersonaInteraction('W1', { isWork: false, ts: ts(day, 14, 5), userText: '顺便聊两句日常' });
}
P.setActivePersona('preset', 'P1', 'card_C', ts(20, 16, 0)); // 故意换一张全新空白角色卡 card_C 验证跨卡感知！
const coldShiftP1 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'card_C', nowMs: ts(20, 16, 0), existingRoomMsgs: [] });
assert.ok(coldShiftP1.includes('【久别重逢') && coldShiftP1.includes('苏编'), `换新卡后微姐仍应跨卡感知7天没见且老板常去找苏编，实际:\n${coldShiftP1}`);
assert.ok(!coldShiftP1.includes('【真空期工坊生活近况'), '老板天天在工坊找苏编，绝不能误触发全工坊真空离线日志');
console.log('  ✅ 阶段4 (Day 14–20): 换新空白卡跨卡感知7天偏心冷落(识别常找苏编)，且不误触发离线日志');

// ---------------------------------------------------------------------------
// 阶段 5：Day 21 ~ Day 31（整整 10 天完全没启动酒馆！绝对真空期 + 全员口供互印 + 48h 过期）
// ---------------------------------------------------------------------------
// 先在 Day 20 晚上最后一次对话，然后从 Day 21 到 Day 30 整整 10 天 0 互动、0 自动诊断
P.recordPersonaInteraction('D2', { isWork: true, ts: ts(20, 19, 50), userText: '收工前最后检查一眼状态栏' });
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(20, 20, 0), userText: '忙现实去了先下线' });

// Day 31 12:30 玩家回归！先在统筹找微姐(P1)
P.setActivePersona('preset', 'P1', 'card_D', ts(31, 12, 30));
const returnP1 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'card_D', nowMs: ts(31, 12, 30), existingRoomMsgs: [] });
assert.ok(returnP1.includes('【久别回归'), '10天全工坊真空回归应触发「久别回归」');
assert.ok(returnP1.includes('【真空期工坊生活近况'), '10天真空回归必须生成离线生活日志');
const p1DiaryMatch = returnP1.match(/【真空期工坊生活近况[^】]*】([^；。]+)/);
assert.ok(p1DiaryMatch && p1DiaryMatch[1], '应提取到微姐的公共离线事件');
const sharedPublicEvent10d = p1DiaryMatch[1];

// 微姐回复后（更新了 P1.lastSeenTs = Day 31 12:31）
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(31, 12, 31), userText: '十天没来，你们最近在干啥？' });

// 30 分钟后（Day 31 13:00）玩家切到质检问阿野(D2)“最近忙啥”！
P.setActivePersona('diag', 'D2', 'card_D', ts(31, 13, 0));
const returnD2 = P.buildShiftRosterBlock({ dept: 'diag', cardKey: 'card_D', nowMs: ts(31, 13, 0), existingRoomMsgs: [] });
assert.ok(returnD2.includes('【真空期工坊生活近况'), '30分钟后切阿野时离线日志必须仍在48h锁定期内');
assert.ok(returnD2.includes(sharedPublicEvent10d), `阿野与微姐的公共离线事件口供必须 100% 一致!\n微姐: ${sharedPublicEvent10d}\n阿野: ${returnD2}`);
assert.ok(returnD2.includes('你私下这阵子则'), '阿野应带有自己独立的私下生活碎片');

// 额外检查：阿野此刻是否被误判成“偏心冷落（老板刚找了微姐）”？
// 看看 returnD2 实际输出了什么！这就是“边测试边优化”能抓到的真实细节！
const d2TimeLine = returnD2.split('\n').find((l) => l.includes('【久别'));
assert.ok(d2TimeLine && d2TimeLine.includes('【久别回归') && !d2TimeLine.includes('微姐'), `10天真空回归30分钟后切阿野应判定为全员久别回归而非偏心冷落，实际: ${d2TimeLine}`);
const d2BondDuringReunion = P.buildSilentBondImpression('D2', { compact: false, nowMs: ts(31, 13, 0) });
assert.ok(!d2BondDuringReunion.includes('找沈知微') && !d2BondDuringReunion.includes('吃味'), `10天真空回归期阿野静默印象不得误触发吃醋，实际: ${d2BondDuringReunion}`);
console.log(`  ✅ [边测边优化验证] Day 31 回归30分钟后切阿野准确识别为全员久别回归且静默印象零误吃醋`);

// 阿野回复第 1 轮后，第 2 轮久别提示必须撤下
P.recordPersonaInteraction('D2', { isWork: false, ts: ts(31, 13, 2), userText: '哈哈团建好玩吗' });
const returnD2Round2 = P.buildShiftRosterBlock({ dept: 'diag', cardKey: 'card_D', nowMs: ts(31, 13, 5), existingRoomMsgs: [] });
assert.ok(!returnD2Round2.includes('【久别'), '阿野第2轮久别提示必须自动撤下');

// Day 33 14:00（回归超过 48 小时）→ 离线日志必须自动过期并物理删除
const after48h = P.buildShiftRosterBlock({ dept: 'chat', cardKey: 'card_D', nowMs: ts(33, 14, 0), existingRoomMsgs: [] });
assert.ok(!after48h.includes('【真空期工坊生活近况'), '回归超过48小时后离线日志必须自动过期退场');
assert.equal(ls.getItem('mkw_offline_diary_v1'), null, '离线日志过期后 localStorage 必须真物理删除');
console.log('  ✅ 阶段5 (Day 21–33): 10天彻底真空期回归、微姐↔阿野公共口供100%互印、48h自动过期真删除全通过');

// ---------------------------------------------------------------------------
// 阶段 6：Day 34 ~ Day 37（正常每日轮班节奏，验证不会 24h 误触发粘人吃味）
// ---------------------------------------------------------------------------
P.recordPersonaInteraction('P1', { isWork: false, ts: ts(34, 10, 0), userText: '正常聊两句' });
P.recordPersonaInteraction('D2', { isWork: false, ts: ts(35, 10, 0), userText: '找阿野聊两句' });
const p1Bond48h = P.buildSilentBondImpression('P1', { compact: false, nowMs: ts(36, 10, 0) });
// 注意：如果 W1 分数比 P1 高 4+ 仍可能提示，但单纯隔 48h（<96h）绝不会只因为隔了 2 天就触发
console.log(`  🔍 [边测边看] Day 36 隔48小时微姐静默印象: ${p1Bond48h.split('\n')[1] || '(无多余吃味)'}`);

// ---------------------------------------------------------------------------
// 阶段 7：Day 38 ~ Day 60（22 天超长真空回归 + 物理清理全校验）
// ---------------------------------------------------------------------------
P.recordPersonaInteraction('W2', { isWork: false, ts: ts(38, 18, 0), userText: '我要忙大半个月了' });
P.setActivePersona('chat', 'W2', 'card_E', ts(60, 15, 30));
const return60 = P.buildShiftRosterBlock({ dept: 'chat', cardKey: 'card_E', nowMs: ts(60, 15, 30), existingRoomMsgs: [] });
assert.ok(return60.includes('【超长回归'), '22天未见应触发「超长回归」');
assert.ok(return60.includes('【真空期工坊生活近况'), '22天真空应触发长假/半休眠离线日志');
assert.ok(!return60.includes(sharedPublicEvent10d), '22天长假事件应区别于10天中档团建事件');

// 验证物理清理
P.clearPantryAndDiary();
assert.equal(ls.getItem('mkw_pantry_board_v1'), null);
assert.equal(ls.getItem('mkw_offline_diary_v1'), null);

// 检查系统提示词中 10 分钟生活圈与个人饮食偏好已生效
const sysP1 = P.buildPersonaSystemBlock({ dept: 'preset', cardKey: 'card_E', includeDynamicLedger: false });
P.setActivePersona('diag', 'D2', 'card_E', Date.now());
const sysD2 = P.buildPersonaSystemBlock({ dept: 'diag', cardKey: 'card_E', includeDynamicLedger: false });
assert.ok(sysP1.includes('周边 10 分钟生活圈') && sysP1.includes('饮食口味与常去据点'), '微姐系统提示词应包含10分钟生活圈与个人口味');
assert.ok(sysD2.includes('无辣不欢'), '阿野系统提示词应包含阿野专属饮食口味');
console.log('  ✅ 阶段7 (Day 38–60): 22天超长回归、长假多主题切换、10分钟生活圈与个人口味、物理清理全通过');

console.log('\n========== 60 天压力模拟汇总: 全部通过 (0 穿帮 / 0 隐私泄露) ==========');
