import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
const CUR_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'version.json'), 'utf8')).version;

console.log('\n========== 《幕后工坊》v2.0.8 顺时针科学排班与跨班次热重开刷新专项测试 ==========');

// S01: 产物完整性校验
const rawBundle = JSON.parse(fs.readFileSync(DIST_JSON, 'utf-8'));
assert.equal(rawBundle.id, 'st-waneng-assistant-137', '固定脚本 ID 必须保持 st-waneng-assistant-137');
assert.ok(String(rawBundle.name || '').includes(CUR_VERSION), '脚本名必须包含当前版本号');
const scriptCode = String(rawBundle.content || '');
new vm.Script(scriptCode, { filename: 'moka-workshop.json' });
assert.ok(!/\(\?<[=!]/.test(scriptCode), '严禁出现正则后行断言 (?<= / (?<!');
console.log('  ✅ S01: 构建产物 moka-workshop.json 语法、固定 ID、版本号与零后行断言校验通过');

// S02: 跨班次热重开与切页签缓存签名校验
const wbUiSrc = readWorkbenchUiSource(ROOT);
const diagIdxSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/index.js'), 'utf-8');
assert.ok(wbUiSrc.includes('function getLiveShiftSigForTab(tab)'), 'ui.js 必须定义 getLiveShiftSigForTab');
assert.ok(wbUiSrc.includes('${curCardKey}|${activeTabPane}|${_modalDirtyRev}|${openShiftSig}'), 'openModal 热重开签名必须包含实时班次键');
assert.ok(wbUiSrc.includes('${curCardKeyNow}|${_modalDirtyRev}|${tabShiftSig}'), 'switchTab 秒切签名必须包含实时班次键');
assert.ok(diagIdxSrc.includes('const diagShiftSig =') && diagIdxSrc.includes('::${diagShiftSig}'), '质检 refreshOnCardChange 签名必须包含实时班次键');
console.log('  ✅ S02: 三部门（策划/统筹/质检）跨班次热重开与切页签自动刷新签名校验通过');

// 动态加载 personas.js 进行 60 天 × 12 种子全量穷举校验
const ctx = {
  window: {},
  document: {},
  console,
  Date,
  Math,
  JSON,
  RegExp,
  Array,
  Object,
  String,
  Number,
  Boolean,
  Map,
  Set,
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf-8'), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf-8'), ctx);
const P = vm.runInContext('MKW_Personas', ctx);

const SLOTS = [
  { key: 'night', hour: 4 },   // 00:00-08:00
  { key: 'early', hour: 12 },  // 08:00-16:00
  { key: 'evening', hour: 20 }, // 16:00-24:00
];

// T01: 60 天 × 12 个排班种子全量遍历，严格禁止任何 16 小时连续上班
let totalTransitions = 0;
let chatMinRestHours = Infinity;
for (let seed = 0; seed < 12; seed++) {
  const prevOnDuty = { preset: '', diag: '', chat: '' };
  const lastEndHourByPerson = Object.create(null);
  const prevRest = { preset: '', diag: '', chat: '' };

  for (let day = 0; day < 60; day++) {
    const daySched = P.getShiftSchedule(new Date(2026, 11, 1 + day, 12, 0, 0).getTime(), seed);
    const nextDaySched = P.getShiftSchedule(new Date(2026, 11, 2 + day, 12, 0, 0).getTime(), seed);

    for (const dept of ['preset', 'diag', 'chat']) {
      const di = daySched.depts[dept];
      assert.ok(di.rest, `[seed=${seed} day=${day} ${dept}] 必须有轮休同事`);
      if (prevRest[dept]) {
        assert.notEqual(di.rest, prevRest[dept], `[seed=${seed} day=${day} ${dept}] 严禁同一人连休两天`);
      }
      prevRest[dept] = di.rest;

      // 统筹/质检：晚班(16-24)后次日必须公休（彻底消除晚接早，保证连休32小时）
      if (dept === 'preset' || dept === 'diag') {
        assert.equal(
          nextDaySched.depts[dept].rest,
          di.evening,
          `[seed=${seed} day=${day} ${dept}] 晚班(${di.evening})结束后次日必须公休，实际次日休=${nextDaySched.depts[dept].rest}`
        );
      }

      // 逐 8 小时班次遍历：严禁相邻两班同一个人（零 16 小时连班）
      for (let sIdx = 0; sIdx < SLOTS.length; sIdx++) {
        const slot = SLOTS[sIdx];
        const onDuty = di[slot.key];
        assert.ok(onDuty, `[seed=${seed} day=${day} ${dept} ${slot.key}] 必须有在岗同事`);
        if (prevOnDuty[dept]) {
          assert.notEqual(
            onDuty,
            prevOnDuty[dept],
            `[seed=${seed} day=${day} ${dept} ${slot.key}] 严禁连续上两个 8 小时班(16h): ${onDuty}`
          );
          totalTransitions++;
        }
        prevOnDuty[dept] = onDuty;

        // 计算同一人两次上班之间的休息小时数
        const blockStartHour = day * 24 + sIdx * 8;
        const blockEndHour = blockStartHour + 8;
        if (lastEndHourByPerson[onDuty] !== undefined) {
          const restHours = blockStartHour - lastEndHourByPerson[onDuty];
          assert.ok(restHours >= 8, `[${dept}] ${onDuty} 两次上班间隔必须 >= 8h，实际 ${restHours}h`);
          if (dept === 'chat') {
            chatMinRestHours = Math.min(chatMinRestHours, restHours);
            assert.ok(restHours >= 24, `[chat] ${onDuty} 策划组两次上班间隔必须 >= 24h，实际 ${restHours}h`);
          }
        }
        lastEndHourByPerson[onDuty] = blockEndHour;
      }
    }
  }
}
console.log(`  ✅ T01: 60天×12种子全量穷举通过（共 ${totalTransitions} 次换班，0次16h连班，策划最小间隔=${chatMinRestHours}h，统筹/质检晚班后100%必休32h）`);

// T02: 验证 2026-12-15 凌晨 04:55 与下午 14:04 策划部班次键与在岗同事确实切换
const tNight = new Date(2026, 11, 15, 4, 55, 0).getTime();
const tDay = new Date(2026, 11, 15, 14, 4, 0).getTime();
const slotNight = P.getCurrentShiftSlotKey(tNight, 'chat');
const slotDay = P.getCurrentShiftSlotKey(tDay, 'chat');
assert.notEqual(slotNight, slotDay, '凌晨 04:55 与下午 14:04 必须处于不同班次键');
assert.notEqual(P.getOnDutyId('chat', tNight), P.getOnDutyId('chat', tDay), '凌晨 04:55 与下午 14:04 策划在岗同事必须不同');
console.log(`  ✅ T02: 跨班次时间切换校验通过 (${slotNight} → ${slotDay}，在岗同事自动交接)`);

console.log('\n========== v2.0.8 专项测试汇总: 4 通过 / 0 失败 ==========\n');
