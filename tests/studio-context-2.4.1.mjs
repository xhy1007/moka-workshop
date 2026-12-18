import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'src/core/studioWorkspace.js'), 'utf8');
const storage = new Map();
const ctx = { chat: [{ send_date: '2026-12-18 10:00', is_user: true, mes: 'hi' }, { send_date: '2026-12-18 10:01', is_user: false, mes: 'ok' }], chatId: 'chat-1' };
const sandbox = {
  console, setTimeout, clearTimeout, structuredClone,
  storageWarning() {},
  _mkwFastStrHash: (s) => String(s).length + '_' + String(s).slice(-6).replace(/[^a-zA-Z0-9]/g, '_'),
  getCurrentCharacterKeyFast: () => 'card-a',
  getSTContext: () => ctx,
  getTopWin: () => ({ localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) } }),
  MKW_EventBus: { emit() {} },
};
vm.runInNewContext(src + '\nglobalThis.__SW__ = MKW_StudioWorkspace;', sandbox, { filename: 'studioWorkspace.test.js' });
const SW = sandbox.__SW__;
assert.ok(SW, 'StudioWorkspace 测试探针挂载成功');

const brief = SW.createBrief({ fromDept: 'preset', toDept: 'chat', title: '同步方案', goal: '测试交接', summary: '这是一条一次性交接简报' });
SW.addLog({ dept: 'chat', actor: '策划', kind: 'apply', summary: '策划应用世界书改动', detail: 'test' });
let ids = SW.getPromptContextIds('chat');
assert.ok(ids.briefIds.includes(brief.id), '待处理简报应进入策划提示词上下文');
assert.equal(ids.logIds.length, 1, '本部门日志应进入提示词上下文');
let briefBlock = SW.formatBriefsForPrompt('chat');
let logBlock = SW.formatLogsForPrompt('chat', 6);
assert.ok(briefBlock.includes('同步方案'), 'formatBriefsForPrompt 应输出简报内容');
assert.ok(logBlock.includes('策划应用世界书改动'), 'formatLogsForPrompt 应输出工作记录');
let consumed = SW.consumePromptContext(ids);
assert.equal(consumed.ok, true);
assert.equal(consumed.briefCount, 1);
assert.equal(consumed.logCount, 1);
assert.equal(SW.getBrief(brief.id).status, 'done');
assert.equal(SW.getBrief(brief.id).autoConsumedAt > 0, true);
assert.equal(SW.formatBriefsForPrompt('chat'), '', '简报工作完成后不应再次注入');
assert.equal(SW.formatLogsForPrompt('chat', 6), '', '工作记录消费后不应再次注入');
assert.equal(SW.getPromptContextIds('chat').briefIds.length, 0);
assert.equal(SW.getPromptContextIds('chat').logIds.length, 0);
const again = SW.consumePromptContext(ids);
assert.equal(again.briefCount, 0);
assert.equal(again.logCount, 0);

// 跨工作区/跨部门隔离
SW.addLog({ dept: 'diag', actor: '质检', kind: 'diagnose', summary: '质检日志' });
assert.equal(SW.getPromptContextIds('chat').logIds.length, 0, '其他部门日志不应进入策划上下文');
assert.equal(SW.consumePromptContext({ workspaceKey: 'other-workspace', dept: 'chat', briefIds: [brief.id], logIds: [] }).ok, false, '工作区不一致时不得消费');
assert.equal(SW.getPromptContextIds('chat').briefIds.length, 0);

console.log('PASS studio workspace one-shot prompt context');
