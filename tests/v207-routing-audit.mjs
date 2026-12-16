import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
const CUR_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'version.json'), 'utf8')).version;

console.log('\n========== 《幕后工坊》v2.0.7 三部门纯脚本分流防偷跑与工作态延续专项测试 ==========');

// S01: 构建产物语法、版本号 2.0.7、固定 ID、零后行断言
const rawBundle = JSON.parse(fs.readFileSync(DIST_JSON, 'utf-8'));
assert.equal(rawBundle.id, 'st-waneng-assistant-137', '固定脚本 ID 必须保持 st-waneng-assistant-137');
assert.ok(String(rawBundle.name || '').includes(CUR_VERSION), '脚本名必须包含当前版本号');
const scriptCode = String(rawBundle.content || '');
new vm.Script(scriptCode, { filename: 'moka-workshop.json' });
assert.ok(!/\(\?<[=!]/.test(scriptCode), '严禁出现正则后行断言 (?<= / (?<!');
console.log('  ✅ S01: 构建产物 moka-workshop.json 语法、固定 ID、版本号与零后行断言校验通过');

// 加载 llmClient + autoDiag 的纯脚本分流函数
const ctx = {
  window: {},
  document: {},
  console,
  Date,
  Math,
  JSON,
  Promise,
  RegExp,
  Array,
  Object,
  String,
  Number,
  Boolean,
  Map,
  Set,
  getSTContext: () => ({ characters: [{ name: '测试卡' }], characterId: 0, chat: [], chatId: 'c1' }),
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf-8'), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf-8'), ctx);

const cfg = {
  endpoints: [{ id: 'ep_casual', name: 'GG3.8f', url: 'http://localhost:8000', key: 'k', model: 'gg3.8f' }],
  casualChatRouting: { enabled: true, api: 'ep:ep_casual' },
};

// T01: 通用办公/方案/拍板/改动词表（无历史上下文也能一步命中 work，零偷跑）
const workSamples = [
  '先用方案一吧，以后觉得不合适再找你改',
  '选方案二，动手改吧',
  '按第1个方案来',
  '这块逻辑怎么改比较顺？',
  '帮我把数值微调一下',
  '再帮我核对一下规则条款',
  '按这个改，顺便润色一下',
  '帮我查下这个机制有没有冲突',
];
for (const mod of ['card_mod', 'preset', 'diag']) {
  for (const text of workSamples) {
    const res = await ctx.decideCasualOrWorkRoute({
      cfg,
      moduleKey: mod,
      userText: text,
      lastAssistantMsg: null,
    });
    assert.equal(res.mode, 'work', `[${mod}] 办公口语 "${text}" 必须直达 work，实际: ${res.mode} (${res.reason})`);
  }
}
console.log('  ✅ T01: 三部门高频办公/方案/拍板/改动口语 100% 一步直达 work（零闲聊偷跑）');

// T02: 上一轮为纯方案讨论（routeKind='work'，尚未生成补丁）的连续工作延续
const recentWorkAiMsg = {
  role: 'assistant',
  routeKind: 'work',
  content: '这里有方案一和方案二，你更倾向哪种改法？',
  ts: Date.now() - 2 * 60 * 1000,
};
const followupWorkSamples = [
  '行，就这样',
  '可以，动手吧',
  '顺便把第三条也补上',
  '我觉得太狠了，换一个',
  '不错，继续',
  '没问题，开始吧',
];
for (const text of followupWorkSamples) {
  const res = await ctx.decideCasualOrWorkRoute({
    cfg,
    moduleKey: 'card_mod',
    userText: text,
    lastAssistantMsg: recentWorkAiMsg,
  });
  assert.equal(res.mode, 'work', `连续工作讨论 "${text}" 必须延续 work，实际: ${res.mode} (${res.reason})`);
}
console.log('  ✅ T02: 上轮纯方案讨论（无补丁对象）下口语承接 100% 延续 work');

// T03: 工作刚聊完转入日常寒暄/道别，不误劫持到重型工作模型
const closingCasualSamples = [
  '好的，晚安，早点睡',
  '行，辛苦了，下班吧',
  '嗯，那你去吃饭吧',
  '阿辞今天吃啥呀',
  '你午饭吃了什么好吃的',
  '那薇姐平时对你们怎么样',
  '困死了，陪我聊会儿',
  '哈哈哈哈笑死我了',
];
for (const text of closingCasualSamples) {
  const res = await ctx.decideCasualOrWorkRoute({
    cfg,
    moduleKey: 'card_mod',
    userText: text,
    lastAssistantMsg: recentWorkAiMsg,
  });
  assert.equal(res.mode, 'casual', `日常闲聊/道别 "${text}" 必须正常走 casual，实际: ${res.mode} (${res.reason})`);
}
console.log('  ✅ T03: 工作后转日常道别与纯闲聊 100% 顺滑切回 casual，零误伤');

console.log('\n========== v2.0.7 专项测试汇总: 4 通过 / 0 失败 ==========\n');
