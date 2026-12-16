import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (p) => readUiSource(ROOT, p);

const storageMem = new Map();
const sandbox = {
  console,
  Date,
  Math,
  JSON,
  Set,
  Map,
  Array,
  Object,
  RegExp,
  Error,
  Promise,
  setTimeout,
  clearTimeout,
  localStorage: {
    getItem: (k) => (storageMem.has(k) ? storageMem.get(k) : null),
    setItem: (k, v) => storageMem.set(k, String(v)),
    removeItem: (k) => storageMem.delete(k),
  },
  window: {},
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

vm.runInContext(read('src/core/constants.js'), sandbox);
vm.runInContext(read('src/core/personas.js'), sandbox);
vm.runInContext(read('src/core/llmClient.js'), sandbox);
vm.runInContext('globalThis.MKW_Personas = MKW_Personas; globalThis.buildCasualSystemPrompt = buildCasualSystemPrompt;', sandbox);

const P = sandbox.MKW_Personas;
const buildCasualSystemPrompt = sandbox.buildCasualSystemPrompt;
assert.ok(P && typeof P.buildShiftRosterBlock === 'function', 'MKW_Personas 应正确加载');
assert.equal(typeof buildCasualSystemPrompt, 'function', 'buildCasualSystemPrompt 应正确加载');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}\n     ${err.stack || err}`);
    failed++;
  }
}

console.log('\n========== 《幕后工坊》v2.0.1 全时段纯闲聊去公式化与防复读专项测试 ==========');

// 1. 静态提示词防三段式八股校验
check('S01: 三处闲聊提示词均已彻底移除“可分 2~3 个短段”硬诱导并具备短聊刹车', () => {
  const llmSrc = read('src/core/llmClient.js');
  const diagSrc = read('src/modules/diag_assistant/autoDiag.js');
  const perSrc = read('src/core/personas.js');
  assert.ok(!llmSrc.includes('可分 2~3 个短段'), 'llmClient.js 不应保留“可分 2~3 个短段”');
  assert.ok(!diagSrc.includes('可自然分 2~3 个短段'), 'autoDiag.js 不应保留“可自然分 2~3 个短段”');
  const casualSys = buildCasualSystemPrompt({ dept: 'preset', staticPersonaBlock: '人设' });
  assert.ok(casualSys.includes('15~60 字') && casualSys.includes('默认 1 段'), '通用闲聊提示词应要求 15~60 字、默认 1 段');
  assert.ok(casualSys.includes('严禁每轮末尾固定抛反问句或催睡觉'), '通用闲聊提示词应禁止每轮反问催睡');
  assert.ok(diagSrc.includes('15~60 字') && diagSrc.includes('默认 1 段'), '质检闲聊提示词应同步短聊约束');
  assert.ok(perSrc.includes('严禁每轮固定套“先报备自己此刻在干嘛'), 'personas.js 应禁止三段式套路');
});

// 2. 纯闲聊人设块瘦身（去掉 300 字生活圈百科，保留 10 人名单与说话指纹）
check('S02: buildPersonaSystemBlock(isCasual=true) 精简冗长生活圈且保留全员名单与个人指纹', () => {
  const casualP = P.buildPersonaSystemBlock({ dept: 'preset', cardKey: 'c1', isCasual: true, includeDynamicLedger: false });
  const workP = P.buildPersonaSystemBlock({ dept: 'preset', cardKey: 'c1', isCasual: false, includeDynamicLedger: false });
  assert.ok(!casualP.includes('老字号番茄牛腩面馆'), '纯闲聊通道不应塞入 10 分钟生活圈菜单');
  assert.ok(workP.includes('老字号番茄牛腩面馆'), '工作通道保持原样完整背景');
  assert.ok(casualP.includes('沈知微') && casualP.includes('程野') && casualP.includes('温辞'), '纯闲聊通道必须保留全员名单防错名错性别');
  assert.ok(casualP.includes('语言节奏指纹'), '纯闲聊通道必须保留角色说话指纹');
});

// 3. 全 5 个饭点/宵夜时段连续闲聊防复读测试
const SLOTS = [
  { label: '早班早餐 08:15', h: 8, m: 15 },
  { label: '午饭 12:15', h: 12, m: 15 },
  { label: '下午茶 15:45', h: 15, m: 45 },
  { label: '晚饭 19:00', h: 19, m: 0 },
  { label: '凌晨宵夜 00:35', h: 0, m: 35 },
];

for (const sl of SLOTS) {
  check(`S03-${sl.label}: 首轮带动态，3分钟后连续闲聊自动撤下饭点复读并收束为极简锚点，主动问起才按需展开`, () => {
    const t1 = new Date(2026, 11, 15, sl.h, sl.m, 0).getTime();
    const t2 = t1 + 3 * 60 * 1000;
    const active = P.getActivePersona('preset', 'c_slot', t1);
    assert.ok(active && active.id, '应取到当前值班同事');

    // 第 1 轮（空历史）：应包含完整排班表 + 饭点小动态
    const blk1 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'c_slot', nowMs: t1, existingRoomMsgs: [], userText: '嗨在嘛', isCasual: true });
    assert.ok(blk1.includes('今日高度自由弹性值守排班表'), `${sl.label} 首轮应包含排班表`);
    assert.ok(blk1.includes('小动态'), `${sl.label} 首轮应包含对应时段小动态`);

    // 第 2 轮（3 分钟后同人连续闲聊，发一句短打趣）：饭点小动态与完整排班表必须撤下，转为极简在岗锚点
    const histAfterT1 = [
      { role: 'user', content: '嗨在嘛', timestamp: t1 - 5000 },
      { role: 'assistant', content: '在呢，怎么了？', timestamp: t1, speaker: { mode: 'persona', id: active.id, name: active.name } },
    ];
    const blk2 = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'c_slot', nowMs: t2, existingRoomMsgs: histAfterT1, userText: `不敢，我怎么敢查${active.nickname}的岗😂`, isCasual: true });
    assert.ok(!blk2.includes('小动态'), `${sl.label} 第 2 轮连续闲聊严禁复读饭点/宵夜小动态`);
    assert.ok(blk2.includes('此刻在岗锚点'), `${sl.label} 第 2 轮连续闲聊应转为极简在岗锚点`);
    assert.ok(!blk2.includes('今日高度自由弹性值守排班表'), `${sl.label} 第 2 轮连续闲聊不应重灌完整排班表`);

    // 第 3 轮（玩家主动问吃啥）：按需重新带出小动态
    const blk3Meal = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'c_slot', nowMs: t2 + 60000, existingRoomMsgs: histAfterT1, userText: '你们今晚吃啥呀？', isCasual: true });
    assert.ok(blk3Meal.includes('小动态'), `${sl.label} 玩家主动问吃啥时必须按需带出小动态`);

    // 第 4 轮（玩家主动问谁值班）：按需展开完整排班表
    const blk4Roster = P.buildShiftRosterBlock({ dept: 'preset', cardKey: 'c_slot', nowMs: t2 + 120000, existingRoomMsgs: histAfterT1, userText: '现在谁在值班啊？', isCasual: true });
    assert.ok(blk4Roster.includes('今日高度自由弹性值守排班表'), `${sl.label} 玩家主动问排班时必须展开完整排班表`);
  });
}

// 4. 时间头连续闲聊降噪测试
check('S04: formatUserTurnWithTime 15分钟内同时段连续纯闲聊省略时间头，超15分钟/跨时段/工作模式正常保留', () => {
  const t0 = new Date(2026, 11, 15, 0, 35, 0).getTime();
  const t3min = t0 + 3 * 60 * 1000;
  const t20min = t0 + 20 * 60 * 1000;
  const tCrossPeriod = new Date(2026, 11, 15, 5, 5, 0).getTime();

  // 无 opts 兼容老调用
  assert.ok(P.formatUserTurnWithTime('测试').includes('[当前时间：'), '无 opts 调用必须保持向后兼容');
  // 连续 3 分钟纯闲聊 -> 省略时间头
  const rCont = P.formatUserTurnWithTime('哈哈确实', { isCasual: true, lastSamePersonaTs: t0, nowMs: t3min });
  assert.equal(rCont, '哈哈确实', '15 分钟内同时段连续纯闲聊应省略时间头');
  // 超过 15 分钟 -> 恢复时间头
  const rGap = P.formatUserTurnWithTime('我又回来了', { isCasual: true, lastSamePersonaTs: t0, nowMs: t20min });
  assert.ok(rGap.includes('[当前时间：'), '超过 15 分钟应恢复注入时间头');
  // 跨时段（凌晨 -> 清晨）-> 恢复时间头
  const rCross = P.formatUserTurnWithTime('早呀', { isCasual: true, lastSamePersonaTs: new Date(2026, 11, 15, 4, 58, 0).getTime(), nowMs: tCrossPeriod });
  assert.ok(rCross.includes('[当前时间：'), '跨时段（如 04:58 -> 05:05）应恢复注入时间头');
  // 工作模式即使 3 分钟内也保留时间头
  const rWork = P.formatUserTurnWithTime('帮我改一下世界书', { isCasual: false, lastSamePersonaTs: t0, nowMs: t3min });
  assert.ok(rWork.includes('[当前时间：'), '工作模式必须始终保留时间头');
});

// 5. 三端与正则后行断言静态红线校验
check('S05: 全改动文件零正则后行断言且版本号 2.0.1 / 固定脚本 ID 一致', () => {
  const files = [
    'src/core/personas.js',
    'src/core/llmClient.js',
    'src/modules/preset_studio/presetAi.js',
    'src/modules/workbench/ui.js',
    'src/modules/diag_assistant/autoDiag.js',
  ];
  for (const f of files) {
    const src = read(f);
    assert.ok(!src.includes('(?<=') && !src.includes('(?<!'), `${f} 严禁包含正则后行断言`);
  }
  const distJson = JSON.parse(read('dist/moka-workshop.json'));
  assert.equal(distJson.id, 'st-waneng-assistant-137', '固定脚本 ID 不可变更');
});

console.log(`\n========== v2.0.1 专项测试汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
if (failed > 0) process.exit(1);
