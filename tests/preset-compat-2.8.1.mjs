// 2.8.1 强预设兼容（presetCompatMode）回归测试
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let src = fs.readFileSync(path.join(ROOT, 'src/modules/undercurrent/undercurrentEngine.js'), 'utf8');
src += '\nglobalThis.__UC__ = MKW_Undercurrent;\n';

const storage = new Map();
storage.set('mkw_undercurrent_cfg_v1', JSON.stringify({ enabled: true, tagWhitelistPatchEnabled: true }));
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
  MKW_VariableBridge: { peekVariables() { return { messageVars: {}, helperVars: {}, chatVars: {} }; } },
  getCurrentCharInfo() { return null; },
  getChatSessionCardKey() { return 'preset-compat'; },
  getSTContext() { return { chatId: 'chat-a', chat: [] }; },
  getTopWin() { return {}; },
  inspectCurrentCharacterCard() { return { helperScripts: [] }; },
  loadWorldbookData: async () => ({ entries: {} }),
  getStChatArray() { return []; },
  showToast() {},
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'undercurrentEngine.js' });
const UC = sandbox.__UC__;
assert.ok(UC, 'should expose MKW_Undercurrent for test');

// 1) 旧键清理：tagWhitelistPatchEnabled 不再保留，新开关默认关闭
const cfg = UC.getConfig();
assert.equal(cfg.presetCompatMode, false, 'presetCompatMode 默认关闭');
assert.equal(Object.prototype.hasOwnProperty.call(cfg, 'tagWhitelistPatchEnabled'), false, '旧键应被清理');

// 1.5) 2.8.1 暗流资料来源：合法值保留，非法值回退 auto
const ucNormPlanner = UC._normalizeUcCfg({ contextSource: 'planner' });
assert.equal(ucNormPlanner.contextSource, 'planner', 'contextSource=planner 应保留');
const ucNormAuto = UC._normalizeUcCfg({ contextSource: 'bogus' });
assert.equal(ucNormAuto.contextSource, 'auto', '非法 contextSource 应回退 auto');

// 2) 强预设兼容：识别搬运边界，清理边界前的旧暗流块，并把新注入放到边界之后
cfg.enabled = true;
cfg.presetCompatMode = true;
const st = UC.getScopeState();
st.pendingDirective = {
  id: 'pd-test', status: 'armed', title: '兼容测试', directorText: '【暗流导播 · 仅本轮生效】测试正文', isConvergence: false, isSwipeRetry: false,
};
const messages = [
  { role: 'system', content: 'preset head' },
  { role: 'system', content: '<!-- MKW_UC_BLOCK_START -->\nOLD_UC_BLOCK\n<!-- MKW_UC_BLOCK_END -->' },
  { role: 'user', content: '[[WAVE_BEGIN]]' },
  { role: 'assistant', content: 'transport body' },
  { role: 'user', content: '[[WAVE_END]]' },
  { role: 'system', content: 'tail preset' },
];
UC._handlePromptReady({ messages });
assert.equal(messages.some((m) => String(m.content).includes('OLD_UC_BLOCK')), false, '搬运边界前的旧暗流块应被清理');
const injectedIdx = messages.findIndex((m) => m.role === 'system' && String(m.content).includes('<!-- MKW_UC_BLOCK_START -->'));
assert.ok(injectedIdx >= 0, '应在强预设兼容模式下补注暗流块');
const endIdx = messages.findIndex((m) => String(m.content).includes('[[WAVE_END]]'));
assert.ok(injectedIdx > endIdx, '暗流注入应位于搬运边界之后');
assert.ok(String(messages[injectedIdx].content).includes('【暗流双视角导播'), '注入内容应为本轮导播单');

// 3) 关闭强预设兼容时保持旧行为：追加到消息末尾
cfg.presetCompatMode = false;
const plain = [
  { role: 'system', content: 'preset' },
  { role: 'user', content: 'hello' },
];
UC._handlePromptReady({ messages: plain });
const plainLast = plain[plain.length - 1];
assert.equal(plainLast.role, 'system');
assert.ok(plainLast.content.includes('【暗流双视角导播'), '默认模式仍追加导播单到末尾');

console.log('PASS 2.8.1 preset compat mode: boundary escape + safe insert + legacy behavior');
