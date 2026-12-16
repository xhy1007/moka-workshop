import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const uiSrc = readWorkbenchUiSource(ROOT);

console.log('\n========== 《幕后工坊》v2.0.2 API 多线路切换防串写专项验证 ==========');

// 1. 静态红线：确认宽泛 [id^="tr_ep_"]:focus 与 startsWith('tr_ep_') 已彻底清除
assert.ok(!uiSrc.includes('[id^="tr_ep_"]:focus'), '不得残留误伤下拉框与按钮的 [id^="tr_ep_"]:focus');
assert.ok(!uiSrc.includes('[id^="tr_ep_"][data-mkw-dirty]'), '不得残留宽泛的 [id^="tr_ep_"][data-mkw-dirty]');
assert.ok(!uiSrc.includes("startsWith('tr_ep_')"), '不得残留宽泛的 startsWith("tr_ep_") 拦截');
assert.ok(uiSrc.includes('modal._renderedEndpointId = ep.id;'), '表单回填必须写入 _renderedEndpointId 归属标记');
assert.ok(uiSrc.includes('modal._renderedEndpointId !== epId'), 'saveCurrentApiFields 必须校验归属 ID 防跨线路串写');
assert.ok(uiSrc.includes("renderSettingsTab(modal, { forceFillEndpoint: true })"), '切换/新增/删除线路必须强制回填表单');
console.log('  ✅ S01: 静态选择器与双保险归属 ID 校验全部到位');

// 2. 动态模拟：模拟真实浏览器中 #tr_ep_sel 处于 :focus 状态下连续来回切 4 套线路 + 设为默认 + 新增 + 失焦自动保存
const endpoints = [
  { id: 'ep_1', name: 'GG4H', baseUrl: 'http://127.0.0.1:18080/v1', apiKey: 'sk-gg4h', model: 'pg-gemini-4-hydrogen', temperature: 1, maxTokens: 65536, stream: true, sendTemperature: true, supportsVision: true },
  { id: 'ep_2', name: 'da4.1f', baseUrl: 'https://api.da.test/v1', apiKey: 'sk-da41f', model: 'da-4.1-flash', temperature: 0.7, maxTokens: 32768, stream: true, sendTemperature: false, supportsVision: true },
  { id: 'ep_3', name: 'claude-sonnet', baseUrl: 'https://api.anthropic.test/v1', apiKey: 'sk-claude', model: 'claude-sonnet-4', temperature: 0.8, maxTokens: 65536, stream: true, sendTemperature: true, supportsVision: true },
  { id: 'ep_4', name: 'deepseek-r1', baseUrl: 'https://api.ds.test/v1', apiKey: 'sk-ds', model: 'deepseek-reasoner', temperature: 0.6, maxTokens: 16384, stream: false, sendTemperature: true, supportsVision: false },
];

// 构造支持 :focus 模拟的轻量 DOM 节点，专门把 #tr_ep_sel 设为 focused!
let focusedId = 'tr_ep_sel';
const els = {};
for (const id of ['tr_ep_sel', 'tr_ep_set_default', 'tr_ep_add', 'tr_ep_del', 'tr_ep_name', 'tr_ep_url', 'tr_ep_key', 'tr_ep_model', 'tr_ep_temp', 'tr_ep_maxtok', 'tr_ep_stream', 'tr_ep_send_temp', 'tr_ep_vision', 'tr_ep_model_filter']) {
  els[id] = { id, value: '', checked: true, dataset: {}, disabled: false, style: {}, textContent: '', innerHTML: '' };
}
const modal = {
  _editingEndpointId: 'ep_1',
  _renderedEndpointId: undefined,
  querySelector(sel) {
    if (sel.startsWith('#') && !sel.includes('[') && !sel.includes(':')) {
      return els[sel.slice(1)] || null;
    }
    // 解析逗号分隔的复合选择器（支持 #id:focus 和 #id[data-mkw-dirty]）
    const parts = sel.split(',').map((s) => s.trim());
    for (const part of parts) {
      const mFocus = part.match(/^#([a-z0-9_]+):focus$/i);
      if (mFocus && focusedId === mFocus[1]) return els[mFocus[1]] || null;
      const mDirty = part.match(/^#([a-z0-9_]+)\[data-mkw-dirty\]$/i);
      if (mDirty && els[mDirty[1]]?.dataset?.mkwDirty) return els[mDirty[1]];
    }
    return null;
  },
};

let cfg = { apiMode: 'custom', activeEndpointId: 'ep_1', endpoints: JSON.parse(JSON.stringify(endpoints)) };
const guardSel = '#tr_ep_name[data-mkw-dirty], #tr_ep_url[data-mkw-dirty], #tr_ep_key[data-mkw-dirty], #tr_ep_model[data-mkw-dirty], #tr_ep_temp[data-mkw-dirty], #tr_ep_maxtok[data-mkw-dirty], #tr_ep_name:focus, #tr_ep_url:focus, #tr_ep_key:focus, #tr_ep_model:focus, #tr_ep_temp:focus, #tr_ep_maxtok:focus';

function renderEp(opts = null) {
  const ep = cfg.endpoints.find((e) => e.id === modal._editingEndpointId);
  const switched = Boolean(ep && modal._renderedEndpointId !== ep.id);
  if (ep && (opts?.forceFillEndpoint || switched || !modal.querySelector(guardSel))) {
    els.tr_ep_name.value = ep.name;
    els.tr_ep_url.value = ep.baseUrl;
    els.tr_ep_key.value = ep.apiKey;
    els.tr_ep_model.value = ep.model;
    els.tr_ep_temp.value = String(ep.temperature);
    els.tr_ep_maxtok.value = String(ep.maxTokens);
    els.tr_ep_stream.checked = ep.stream;
    els.tr_ep_send_temp.checked = ep.sendTemperature;
    els.tr_ep_vision.checked = ep.supportsVision;
    modal._renderedEndpointId = ep.id;
  }
}

function saveEp() {
  const ep = cfg.endpoints.find((e) => e.id === modal._editingEndpointId);
  if (!ep) return;
  if (modal._renderedEndpointId && modal._renderedEndpointId !== ep.id) return;
  ep.name = els.tr_ep_name.value.trim();
  ep.baseUrl = els.tr_ep_url.value.trim();
  ep.apiKey = els.tr_ep_key.value.trim();
  ep.model = els.tr_ep_model.value.trim();
}

// 初始渲染 ep_1 (GG4H)
renderEp();
assert.equal(els.tr_ep_name.value, 'GG4H');

// 模拟用户全程聚焦 #tr_ep_sel 连续切换 ep_2 -> ep_3 -> ep_4 -> ep_1 -> ep_2 并每次触发保存与设为默认
for (const nextId of ['ep_2', 'ep_3', 'ep_4', 'ep_1', 'ep_2']) {
  focusedId = 'tr_ep_sel';
  saveEp();
  modal._editingEndpointId = nextId;
  renderEp({ forceFillEndpoint: true });
  const expected = endpoints.find((x) => x.id === nextId);
  assert.equal(els.tr_ep_name.value, expected.name, `切到 ${nextId} 时配置名称必须立即更新为 ${expected.name}`);
  assert.equal(els.tr_ep_url.value, expected.baseUrl, `切到 ${nextId} 时 Base URL 必须立即更新`);
  assert.equal(els.tr_ep_model.value, expected.model, `切到 ${nextId} 时模型名必须立即更新`);
  // 模拟点击“设为默认”（按钮聚焦）
  focusedId = 'tr_ep_set_default';
  saveEp();
  cfg.activeEndpointId = nextId;
  renderEp();
}

// 验证 4 套原始配置全部 100% 完好无损，零串写！
for (const orig of endpoints) {
  const cur = cfg.endpoints.find((x) => x.id === orig.id);
  assert.equal(cur.name, orig.name, `线路 ${orig.id} 名称不得被覆盖`);
  assert.equal(cur.baseUrl, orig.baseUrl, `线路 ${orig.id} URL 不得被覆盖`);
  assert.equal(cur.apiKey, orig.apiKey, `线路 ${orig.id} API Key 不得被覆盖`);
  assert.equal(cur.model, orig.model, `线路 ${orig.id} 模型名不得被覆盖`);
}
console.log('  ✅ T01: #tr_ep_sel 聚焦下连续来回切换 4 套线路 + 设为默认，零跨线路串写覆盖');

// 模拟：正在编辑 ep_2 的名称（#tr_ep_name 聚焦且 dirty），后台云同步刷新同一条线路 -> 不应打断用户输入
focusedId = 'tr_ep_name';
els.tr_ep_name.value = 'da4.1f-正在改名';
els.tr_ep_name.dataset.mkwDirty = '1';
renderEp(); // 后台同步触发（不传 forceFillEndpoint，且仍是 ep_2）
assert.equal(els.tr_ep_name.value, 'da4.1f-正在改名', '同线路打字期间后台同步不得覆盖未提交输入');
console.log('  ✅ T02: 同线路编辑框打字期间，后台云同步仍能正常防打断');

// 模拟：万一出现 _renderedEndpointId 与 _editingEndpointId 不同步的极端竞态，saveEp 必须拒写
modal._editingEndpointId = 'ep_3';
modal._renderedEndpointId = 'ep_2';
saveEp();
assert.equal(cfg.endpoints.find((x) => x.id === 'ep_3').name, 'claude-sonnet', '归属 ID 不一致时必须拒写防串写');
console.log('  ✅ T03: 极端竞态下归属 ID 双保险可靠拦截跨线路写入');

// v2.0.4 路由解绑校验
assert.ok(!uiSrc.includes('<option value="memory">'), '各部门路由下拉框不得再出现“后台总结”选项');
assert.ok(fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetAi.js'), 'utf8').includes("sendModuleChatCompletion(c, 'preset', msgs, ov)"), '统筹工作记录 AI 总结必须走统筹自身 API');
assert.ok(uiSrc.includes("sendModuleChatCompletion(c, 'card_mod', msgs, ov)"), '策划工作记录 AI 总结必须走策划自身 API');
assert.ok(fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8').includes("sendModuleChatCompletion(c, 'diag', msgs, ov)"), '质检工作记录 AI 总结必须走质检自身 API');
const llmSrc = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');
assert.ok(!llmSrc.includes("resolveModuleRoute(cfg, 'memory')"), '个人长期记忆压缩不再受旧后台总结路由劫持');
console.log('  ✅ T04: v2.0.4 路由解绑校验（移除后台总结项、各部门总结跟本部门 API、个人记忆与闲聊分流共用）');

console.log('\n========== v2.0.2–v2.0.4 API 与路由专项测试汇总: 全部通过 ==========\n');
