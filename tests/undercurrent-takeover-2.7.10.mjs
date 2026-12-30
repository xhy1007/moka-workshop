import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let src = fs.readFileSync(path.join(ROOT, 'src/modules/undercurrent/undercurrentEngine.js'), 'utf8');
src += '\nglobalThis.__UC__ = MKW_Undercurrent;\n';

const storage = new Map();
const topWin = {
  __MKW_CARD_MANIFEST__: {
    protocol: 'mkw-card-bridge/v1',
    card_id: 'qiongming_openworld_v1',
    undercurrent_takeover: true,
  },
  CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
  dispatchEvent() {},
};
let helperScripts = [{ content: "const CARD_ID = 'qiongming_openworld_v1'; const P = 'mkw-card-bridge/v1'; undercurrent_takeover: true" }];
let meta = {
  protocol: 'mkw-card-bridge/v1',
  card_id: 'qiongming_openworld_v1',
  undercurrent_takeover: true,
};
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  JSON,
  Math,
  Date,
  String,
  Boolean,
  Number,
  Object,
  Array,
  Map,
  Set,
  Symbol,
  Promise,
  Error,
  window: {},
  localStorage: {
    getItem: (k) => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
  MKW_EventBus: { emit() {} },
  MKW_VariableBridge: {
    peekVariables() {
      return { messageVars: { stat_data: { _mkw_card_meta: meta } }, helperVars: {}, chatVars: {} };
    },
  },
  getCurrentCharInfo() {
    return { name: '琼明神女录', char: { avatar: 'qiongming' }, boundBook: '琼明神女录 · 开放世界 v3' };
  },
  getChatSessionCardKey() { return 'qiongming'; },
  getSTContext() { return { chatId: 'chat-a' }; },
  getTopWin() { return topWin; },
  inspectCurrentCharacterCard() { return { helperScripts }; },
  loadWorldbookData: async () => ({ entries: {} }),
  getStChatArray() { return []; },
  showToast() {},
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'undercurrentEngine.js' });
const UC = sandbox.__UC__;
assert.ok(UC, 'should expose MKW_Undercurrent for test');

const cfg = UC.getConfig();
cfg.enabled = true;
cfg.cardTakeoverPrefs = {};
UC.invalidateCardBridgeCache();
let st = UC.getCardTakeoverState();
assert.equal(st.detected, true, 'should detect dedicated card');
assert.equal(st.allowsTakeover, true, 'card allows takeover');
assert.equal(st.playerTakeover, false, 'default player choice must be unchecked');
assert.equal(st.effective, false, 'unchecked must not take effect');
assert.equal(st.reason, 'player_unchecked');

cfg.cardTakeoverPrefs[st.prefKey] = true;
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.playerTakeover, true);
assert.equal(st.effective, true, 'checked + enabled must take effect');
assert.equal(st.reason, 'effective');

cfg.enabled = false;
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.effective, false, 'disabled workshop must not take effect');
assert.equal(st.reason, 'workshop_disabled');

cfg.enabled = true;
meta.undercurrent_takeover = false;
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.allowsTakeover, false);
assert.equal(st.effective, false);
assert.equal(st.reason, 'card_disallows');

meta.undercurrent_takeover = true;
cfg.cardTakeoverPrefs[st.prefKey] = true;
UC.invalidateCardBridgeCache();
UC._installCardBridge();
assert.equal(typeof topWin.MKW_WorkshopBridge.isUndercurrentActive, 'function');
assert.equal(topWin.MKW_WorkshopBridge.isUndercurrentActive(), true, 'bridge exposes effective takeover');
cfg.cardTakeoverPrefs[st.prefKey] = false;
assert.equal(topWin.MKW_WorkshopBridge.isUndercurrentActive(), false, 'bridge follows checkbox');

// 切到普通卡：即使全局还残留上一张卡的 __MKW_CARD_MANIFEST__，也不能误识别
meta = null;
helperScripts = [];
topWin.__MKW_CARD_MANIFEST__ = {
  protocol: 'mkw-card-bridge/v1',
  card_id: 'qiongming_openworld_v1',
  undercurrent_takeover: true,
};
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.detected, false, 'stale global manifest must not mark a normal card as dedicated');
assert.equal(st.effective, false);
assert.equal(st.reason, 'no_interface');

// 当前卡自己的 helperScripts 里有桥接协议时才识别
helperScripts = [{ content: "const CARD_ID = 'qiongming_openworld_v1'; const P = 'mkw-card-bridge/v1'; undercurrent_takeover: true" }];
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.detected, true, 'current card script bridge must be detected');
assert.equal(st.cardId, 'qiongming_openworld_v1');

// 再切回无接口
meta = null;
helperScripts = [];
topWin.__MKW_CARD_MANIFEST__ = null;
UC.invalidateCardBridgeCache();
st = UC.getCardTakeoverState();
assert.equal(st.detected, false);
assert.equal(st.effective, false);
assert.equal(st.reason, 'no_interface');

// 交接档案生成
const archive = UC.buildHandoffArchive({
  ledger: {
    activeThreads: [{ status: 'active', title: '测试线', summary: '有人在暗中行动', anchor: '密信' }],
    milestones: [{ title: '旧卷', summary: '已完结的旧暗流' }],
  },
  arcHistory: [{ beatIndex: 2, title: '夜幕', summary: '本卷已写第二幕' }],
  queue: { beats: [{ status: 'pending', title: '未演出计划' }] },
});
assert.match(archive, /测试线/);
assert.match(archive, /旧卷/);
assert.match(archive, /夜幕/);
assert.ok(!archive.includes('未演出计划'), 'handoff should not include unrealized queue');
assert.match(archive, /进行中\/待揭晓/);
assert.match(archive, /边界/);
assert.match(archive, /world\.diverged_nodes/);

// 空账本且无已拆暗流 → 不生成空档案
assert.equal(UC.buildHandoffArchive({ ledger: { activeThreads: [], milestones: [] }, arcHistory: [] }), '');

console.log('PASS 2.7.10 undercurrent takeover state + bridge + handoff archive');
