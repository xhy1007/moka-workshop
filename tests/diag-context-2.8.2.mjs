// 2.8.2 质检上下文增强回归测试
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let src = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
src += '\nglobalThis.__AD__ = MKW_AutoDiag;\n';

const storage = new Map();
const topWin = {
  localStorage: {
    getItem: (k) => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  document: { querySelector: () => null, querySelectorAll: () => [] },
  TavernHelper: { setChatMessages: async () => [] },
};
const sandbox = {
  console, setTimeout, clearTimeout, structuredClone,
  window: {},
  document: { querySelector: () => null, querySelectorAll: () => [] },
  storageWarning() {},
  getTopWin() { return topWin; },
  getSTContext() { return { chat: [], chatId: 'chat-a', saveChat() {} }; },
  getSnapshotCardKey() { return 'card-a'; },
  MKW_VariableBridge: {
    peekVariables: () => ({ messageVars: { stat_data: {} }, helperVars: {}, chatVars: {} }),
    readVariables: () => ({ messageVars: { stat_data: {} }, helperVars: {}, chatVars: {} }),
    readMessageVarsAtFloor: () => ({}),
    patchVariables: () => ({ ok: true }),
    rollback: () => true,
    detectCardVariableProfile: () => ({ isVariableCard: true, kind: 'mvu' }),
    resolveInitialStatData: () => ({}),
    ensureFloorStatData: () => false,
  },
  loadDiagChatSession: async () => ({ history: [], summary: '', archivedHistory: [] }),
  saveDiagChatSession: async () => {},
  sendModuleChatCompletion: async () => { throw new Error('unused'); },
  MKW_AutoDiagPill: { show() {} },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'autoDiag.js' });
const AD = sandbox.__AD__;
assert.ok(AD, 'should expose MKW_AutoDiag');

// 默认设置与旧配置迁移
const st = AD.getSettings();
assert.equal(st.wbMode, 'smart', 'wbMode 默认 smart');
assert.equal(st.renderEjsInDiag, true, 'EJS 预渲染默认开启');
assert.equal(st.cleanHistoryFloors, true, '历史楼层去噪默认开启');

// 纯零输出 EJS 底座判定
assert.equal(AD.isPureEjsCodeEntry('<% const a = 1; %>'), true);
assert.equal(AD.isPureEjsCodeEntry('<% const a = 1; %>正文'), false);
assert.equal(AD.isPureEjsCodeEntry('<%= x %>'), false, '输出型 EJS 不是零输出底座');

// 真变量规则白名单：规则 vs 只读 EJS 剧情
assert.equal(AD.isTrueVariableRuleEntry({ comment: '变量更新规则', content: '规则正文' }), true);
assert.equal(AD.isTrueVariableRuleEntry({ comment: '剧情档案', content: '<% if (getvar("a")) { %>当前值<% } %>' }), false);
assert.equal(AD.isTrueVariableRuleEntry({ comment: '剧情', content: '<UpdateVariable>{}</UpdateVariable>' }), true);

// 关键词正则与 selectiveLogic
assert.equal(AD.matchWbEntryKeywords({ key: ['/龙族/i'], keysecondary: [], selective: false }, '这里有龙族', '这里有龙族'), true);
assert.equal(AD.matchWbEntryKeywords({ key: ['城堡'], keysecondary: ['夜晚'], selective: true, selectiveLogic: 0 }, '城堡 夜晚', '城堡 夜晚'), true);
assert.equal(AD.matchWbEntryKeywords({ key: ['城堡'], keysecondary: ['夜晚'], selective: true, selectiveLogic: 0 }, '城堡 白天', '城堡 白天'), false);
assert.equal(AD.matchWbEntryKeywords({ key: ['城堡'], keysecondary: ['夜晚', '雨'], selective: true, selectiveLogic: 1 }, '城堡 夜晚', '城堡 夜晚'), true);
assert.equal(AD.matchWbEntryKeywords({ key: ['城堡'], keysecondary: ['夜晚', '雨'], selective: true, selectiveLogic: 3 }, '城堡 夜晚', '城堡 夜晚'), false);
assert.equal(AD.matchWbEntryKeywords({ key: ['城堡'], keysecondary: ['夜晚', '雨'], selective: true, selectiveLogic: 3 }, '城堡 夜晚 雨', '城堡 夜晚 雨'), true);

// 本楼变量更新块探针
assert.equal(AD.probeFloorVariableUpdateBlock('<UpdateVariable>{"a":1}</UpdateVariable>').hasUpdateVar, true);
assert.equal(AD.probeFloorVariableUpdateBlock('<UpdateVariable>').hasOpenOnlyUpdate, true);
assert.equal(AD.probeFloorVariableUpdateBlock('<JSONPatch>{}</JSONPatch>').hasJsonPatch, true);
assert.equal(AD.probeFloorVariableUpdateBlock('普通正文').hasAny, false);

// 前情楼层去噪（思考块、变量块与样式壳），正文保留
const cleaned = AD.cleanHistoryFloorForDiag('<think>隐藏</think><UpdateVariable>{"a":1}</UpdateVariable><style>.x{}</style>正文保留');
assert.ok(!cleaned.includes('<think'), '应剥离思考块');
assert.ok(!cleaned.includes('<UpdateVariable>'), '应剥离变量更新块');
assert.ok(cleaned.includes('正文保留'), '正文应保留');

// 变量修改器锁定字段保护
storage.set('mkw_ve_locks_v1::card-a', JSON.stringify(['角色.好感度']));
const locked = AD.getVarEditorLockedPaths();
assert.deepEqual(Array.from(locked), ['角色.好感度']);
assert.equal(AD.isPathLockedByVarEditor('角色.好感度', locked), true);
assert.equal(AD.isPathLockedByVarEditor('角色.好感度.等级', locked), true);
assert.equal(AD.isPathLockedByVarEditor('角色.金币', locked), false);

console.log('PASS 2.8.2 diag context: ejs filter + keyword logic + var probe + history clean + lock paths');
