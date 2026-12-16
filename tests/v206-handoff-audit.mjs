import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIST_JSON = path.join(ROOT, 'dist', 'moka-workshop.json');
const CUR_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', 'version.json'), 'utf8')).version;

console.log('\n========== 《幕后工坊》v2.0.6 跨部门交接单防误判 / 气泡回执 / 防空发送专项测试 ==========');

// 1. 静态与构建完整性校验
const rawBundle = JSON.parse(fs.readFileSync(DIST_JSON, 'utf-8'));
assert.equal(rawBundle.id, 'st-waneng-assistant-137', '固定脚本 ID 必须保持 st-waneng-assistant-137');
assert.ok(String(rawBundle.name || '').includes(CUR_VERSION), '脚本名必须包含当前版本号');
const scriptCode = String(rawBundle.content || '');
assert.ok(scriptCode.length > 50000, '产物内容不能为空');
new vm.Script(scriptCode, { filename: 'moka-workshop.json' });
assert.ok(!/\(\?<[=!]/.test(scriptCode), '严禁出现正则后行断言 (?<= / (?<!');
console.log('  ✅ S01: 构建产物语法、固定 ID (st-waneng-assistant-137)、版本号 2.0.6 与零后行断言校验通过');

// 2. 源码级三部门空发送防御、回执渲染与 [MKW_ESCALATE_WORK] 静态断言
const wbUiSrc = readWorkbenchUiSource(ROOT);
const psUiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf-8');
const psAiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf-8');
const adUiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf-8');
const adSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf-8');

assert.ok(wbUiSrc.includes('!txt && pendingAttachments.length === 0 && !hasPendingHandoffNow'), '策划部必须拦截无交接单/无附件的空发送');
assert.ok(wbUiSrc.includes('hasPendingHandoff: Boolean(chatHandoffCommitBlock)'), '策划部必须向路由传递 hasPendingHandoff');
assert.ok(wbUiSrc.includes('extractEscalateWorkDirective(reply)'), '策划部必须拦截并处理 [MKW_ESCALATE_WORK]');
assert.ok(wbUiSrc.includes('renderHandoffReceiptHtml(m.handoffCard'), '策划部用户气泡必须渲染交接回执');

assert.ok(psUiSrc.includes('!peekText && !history[reuseIdx].handoffBlock'), '统筹部重试必须支持仅携带交接单的消息');
assert.ok(psUiSrc.includes('renderHandoffReceiptHtml(msg.handoffCard'), '统筹部用户气泡必须渲染交接回执');
assert.ok(psAiSrc.includes('hasPendingHandoff: Boolean(committedHandoffBlock)'), '统筹部必须向路由传递 hasPendingHandoff');

assert.ok(adUiSrc.includes('(!val && !hasPendingAdHandoff)'), '质检部必须拦截无交接单的空发送');
assert.ok(adUiSrc.includes('renderHandoffReceiptHtml(m.handoffCard'), '质检部用户气泡必须渲染交接回执');
assert.ok(adSrc.includes('const isCasualMode = diagHandoffCommitBlock ? false : isCasualDiagPrompt'), '质检部有交接单时必须强制非闲聊');
assert.ok(adSrc.includes('hasPendingHandoff: Boolean(diagHandoffCommitBlock)'), '质检部必须向路由传递 hasPendingHandoff');
console.log('  ✅ S02: 三部门（策划/统筹/质检）空发送门禁、强走工作通道、气泡回执渲染与升级标记拦截静态核验通过');

// 3. 动态沙盒加载核心模块（constants + llmClient + personas）
const memStorage = new Map();
const mockStorage = {
  getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
  setItem: (k, v) => memStorage.set(k, String(v)),
  removeItem: (k) => memStorage.delete(k),
};
const mockWindow = {
  localStorage: mockStorage,
  sessionStorage: mockStorage,
  dispatchEvent: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
};
const ctx = {
  window: mockWindow,
  document: {},
  navigator: { userAgent: 'node-test' },
  localStorage: mockStorage,
  sessionStorage: mockStorage,
  CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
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
  Error,
  Map,
  Set,
  URL,
  getTopWin: () => mockWindow,
  SillyTavern: {
    getContext: () => ({
      characters: [{ name: '测试卡' }],
      characterId: 0,
      chat: [{ is_user: false, mes: '开场白' }],
      chatId: 'chat_v206_test',
    }),
  },
  getCardKey: () => 'card_v206_test',
  getCurrentCharacterKeyFast: () => 'card_v206_test',
  getSTContext: () => ({ characters: [{ name: '测试卡' }], characterId: 0, chat: [{ is_user: false, mes: '开场白' }], chatId: 'chat_v206_test' }),
  MKW_BackstageLedger: { record: () => {} },
};
ctx.globalThis = ctx;
ctx.self = ctx;
vm.createContext(ctx);

const constantsSrc = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf-8');
const llmClientSrc = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf-8');
const personasSrc = fs.readFileSync(path.join(ROOT, 'src/core/personas.js'), 'utf-8');

vm.runInContext(constantsSrc, ctx);
vm.runInContext(llmClientSrc, ctx);
vm.runInContext(personasSrc, ctx);

// T01: decideCasualOrWorkRoute 有交接单时，无论多短/多口语化、三部门全部强走 work
for (const dept of ['chat', 'preset', 'diag']) {
  for (const text of ['', '阿辞快帮我看看', '在吗', '哈哈看看这个']) {
    const res = await ctx.decideCasualOrWorkRoute({
      userText: text,
      dept,
      hasPendingHandoff: true,
      hasImages: false,
      recentTurns: [],
      cfg: { endpoints: [{ id: 'ep_casual', name: 'GG3.8f', url: 'http://localhost:8000', key: 'k', model: 'gg3.8f' }], casualChatRouting: { enabled: true, api: 'ep:ep_casual' } },
    });
    assert.equal(res.mode, 'work', `[${dept}] 携带交接单时 "${text}" 必须强走 work，实际: ${res.mode}`);
    assert.equal(res.reason, '携带跨部门交接单', `[${dept}] 原因必须为携带跨部门交接单`);
  }
}
console.log('  ✅ T01: 三部门携带交接单时（含空文本与“阿辞快帮我看看”等口语短句）100% 强走 work 通道');

// T02: 无交接单时，纯口语短句不被误强判为“携带跨部门交接单”
const noHandoffRes = await ctx.decideCasualOrWorkRoute({
  userText: '阿辞今天吃啥呀',
  dept: 'chat',
  hasPendingHandoff: false,
  hasImages: false,
  recentTurns: [],
  cfg: { endpoints: [{ id: 'ep_casual', name: 'GG3.8f', url: 'http://localhost:8000', key: 'k', model: 'gg3.8f' }], casualChatRouting: { enabled: true, api: 'ep:ep_casual' } },
});
assert.notEqual(noHandoffRes.reason, '携带跨部门交接单', '无交接单时绝不能命中交接单规则');
assert.equal(noHandoffRes.mode, 'casual', '无交接单纯闲聊应正常走 casual');
console.log('  ✅ T02: 无交接单时纯闲聊仍正常分流至 casual，零误判');

// T03: [MKW_ESCALATE_WORK] 识别与全局剥离
const esc1 = ctx.extractEscalateWorkDirective('[MKW_ESCALATE_WORK] 接到阿野递过来的需求单啦，我这就帮你改~');
assert.equal(esc1.escalated, true, '必须识别 [MKW_ESCALATE_WORK]');
assert.equal(esc1.cleanText, '接到阿野递过来的需求单啦，我这就帮你改~', '必须干净剥离标记');

const esc2 = ctx.extractEscalateWorkDirective('普通回复不含标记');
assert.equal(esc2.escalated, false, '不含标记时 escalated 必须为 false');
assert.equal(esc2.cleanText, '普通回复不含标记');

const stripped = ctx.stripAiThinkingAndWrappers('[MKW_ESCALATE_WORK]\n已切换到工作模式处理世界书规则。');
assert.ok(!stripped.includes('MKW_ESCALATE_WORK'), 'stripAiThinkingAndWrappers 必须彻底剥离 [MKW_ESCALATE_WORK]');
assert.equal(stripped, '已切换到工作模式处理世界书规则。');
console.log('  ✅ T03: [MKW_ESCALATE_WORK] 精准识别并由 stripAiThinkingAndWrappers 全局兜底剥离');

// T04: 交接单一次性消费与严格防空发送循环验证（模拟三部门发送门禁）
const Personas = vm.runInContext('MKW_Personas', ctx);
for (const dept of ['chat', 'preset', 'diag']) {
  Personas.clearPendingHandoff(dept);
  assert.equal(Personas.getPendingHandoff(dept), null, `[${dept}] 初始无交接单`);

  // 无单子 + 空输入 → 拦截
  const canSendEmptyBefore = Boolean(''.trim() || Personas.getPendingHandoff(dept));
  assert.equal(canSendEmptyBefore, false, `[${dept}] 无交接单时必须严格拦截空发送`);

  // 挂单
  Personas.setPendingHandoff({
    fromDept: dept === 'diag' ? 'chat' : 'diag',
    fromPersonaName: '程野',
    toDept: dept,
    summary: '修改世界书中吸收灵晶导致灵气潮汐上涨的规则设定',
    cardKey: 'card_v206_test',
  });
  const pending = Personas.getPendingHandoff(dept);
  assert.ok(pending, `[${dept}] 挂单后应可读取待交接单`);

  // 有单子 + 空输入 → 放行一次
  const canSendEmptyWithHandoff = Boolean(''.trim() || Personas.getPendingHandoff(dept));
  assert.equal(canSendEmptyWithHandoff, true, `[${dept}] 有交接单时应允许直接点击发送`);

  // 构建气泡回执并消费
  const receipt = Personas.buildHandoffReceipt(pending);
  const chipHtml = Personas.renderHandoffReceiptHtml(receipt);
  assert.ok(chipHtml.includes('mkw-msg-handoff-chip'), `[${dept}] 必须生成 .mkw-msg-handoff-chip`);
  assert.ok(chipHtml.includes('程野转交'), `[${dept}] 回执必须包含来源人名`);
  assert.ok(chipHtml.includes('吸收灵晶导致灵气潮汐上涨'), `[${dept}] 回执必须包含交接摘要`);

  const committed = Personas.commitPendingHandoffOnSend(dept, 'card_v206_test');
  assert.ok(committed.includes('跨部门交接单'), `[${dept}] 消费后应返回交接单提示块`);
  assert.equal(Personas.getPendingHandoff(dept), null, `[${dept}] 消费后待交接单必须立即清空`);

  // 紧接着下一次空发送 → 再次严格拦截！
  const canSendEmptyAfter = Boolean(''.trim() || Personas.getPendingHandoff(dept));
  assert.equal(canSendEmptyAfter, false, `[${dept}] 单子发出后下一次空发送必须立即重新拦截`);
}
console.log('  ✅ T04: 三部门交接单一次性消费 + 回执卡片渲染 + 发完后下一次空发送严格拦截全通过');

// T05: XSS 转义校验
const xssHtml = Personas.renderHandoffReceiptHtml({
  fromDept: 'diag',
  fromDeptLabel: '质检',
  fromPersonaName: '<img src=x onerror=alert(1)>',
  summary: '<script>evil()</script>规则修复',
});
assert.ok(!xssHtml.includes('<script>'), '回执 HTML 必须转义 <script>');
assert.ok(!xssHtml.includes('<img '), '回执 HTML 必须转义 <img');
assert.ok(xssHtml.includes('&lt;script&gt;'), '回执 HTML 必须正确实体转义');
console.log('  ✅ T05: 交接单气泡回执 XSS 实体转义安全校验通过');

console.log('\n========== v2.0.6 专项测试汇总: 7 通过 / 0 失败 ==========\n');
