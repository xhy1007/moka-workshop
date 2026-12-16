// 重构批次2专项：统筹页渲染模板（helpers/templates）可独立加载，并覆盖所有抽屉/弹窗模式
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const helpersSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioHelpers.js'), 'utf8');
const templatesSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioTemplates.js'), 'utf8');

const sandbox = {
  console,
  esc(s) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
    return String(s ?? '').replace(/[&<>"]/g, (ch) => map[ch]);
  },
  loadConfig() {
    return { presetTools: { enabled: false, maxRounds: 4, selected: ['search_presets'] } };
  },
  MKW_PresetAi: {
    estimateTokens: (txt) => Math.ceil(String(txt || '').length / 2),
    isPresetProfileMode: () => false,
    isSystemAnchor: () => false,
    buildFileDiffSummary: () => ({ kind: 'text', changed: false }),
  },
  MKW_PresetTools: {
    RECOMMENDED_IDS: ['search_presets'],
    getCatalog: () => [
      { id: 'search_presets', label: '搜索预设', desc: '只读搜索', recommended: true },
      { id: 'inspect_regex_scripts', label: '检查正则', desc: '只读检查', recommended: false },
    ],
  },
  MKW_PresetManager: {
    listPresets: () => [
      { name: '当前预设', isActive: true },
      { name: '已有预设', isActive: false },
    ],
  },
  MKW_Personas: {
    pending: null,
    getPendingHandoff() { return this.pending; },
    clearPendingHandoff() {},
  },
};

vm.createContext(sandbox);
vm.runInContext(helpersSrc + '\n' + templatesSrc + '\n;globalThis.__H = MKW_PresetStudioHelpers; globalThis.__T = MKW_PresetStudioTemplates;', sandbox, { filename: 'preset-studio-helpers-templates.js' });
const H = sandbox.__H;
const T = sandbox.__T;
assert.ok(H && T, 'helpers/templates 必须可独立加载并暴露 API');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('  ✅ ' + name);
}

check('H01: 纯工具函数保持原格式与配置读取', () => {
  assert.equal(H.fmtTok(1234), '~1.2k');
  assert.equal(H.fmtWanTok(12345), '~1.2万');
  assert.equal(H.fmtBytes(1536), '1.5 KB');
  assert.equal(H.estTok('abcd'), 2);
  assert.equal(H.sanitizeAssetFilename('a/b c', '.json'), 'a_b_c.json');
  assert.deepEqual([...H.getPresetToolsCfg().selected], ['search_presets']);
});

check('T01: 文件篮抽屉空态与有文件态', () => {
  const empty = T.renderBasketDrawerHtml({ basketFiles: [] });
  assert.ok(empty.includes('id="mkw_ps_basket_list"') && empty.includes('文件篮为空'));
  const filled = T.renderBasketDrawerHtml({ basketFiles: [{ id: 'b1', name: 'a.json', content: '{}', tokens: 3, enabled: true }] });
  assert.ok(filled.includes('mkw-ps-basket-chk') && filled.includes('a.json'));
});

check('T02: 工具抽屉两步确认与折叠分组', () => {
  const base = { getPresetToolsCfg: H.getPresetToolsCfg, drawerFoldState: { tools_rec: true, tools_opt: false } };
  const step1 = T.renderToolsDrawerHtml({ ...base, toolConfirmStep: 1 });
  const step2 = T.renderToolsDrawerHtml({ ...base, toolConfirmStep: 2 });
  assert.ok(step1.includes('mkw_ps_tools_cfm1') && step2.includes('mkw_ps_tools_cfm2'));
  assert.ok(step1.includes('mkw-ps-fold') && step1.includes('推荐默认'));
});

check('T03: 未勾选提示条可见', () => {
  const html = T.buildUnseenTipHtml({
    getPresetToolsCfg: H.getPresetToolsCfg,
    curSelectedIds: new Set(),
    wbSelectedMap: new Map(),
    hostSelectedIds: new Set(),
  });
  assert.ok(html.includes('mkw_ps_unseen_tip') && html.includes('未勾选内容统筹看不到'));
});

check('T04: 参考预设抽屉（含安装列表与分页）', () => {
  const html = T.renderExtDrawerHtml({
    externalPresets: [{ id: 'e1', name: '参考A', entries: [{ id: '1', name: '条目', role: 'system', enabled: true, content: '正文' }], selectedIds: new Set(['1']), search: '' }],
    activeExtId: 'e1',
    extPresetPageLimits: new Map(),
  });
  assert.ok(html.includes('mkw_ps_ext_list') && html.includes('已有预设') && html.includes('mkw-ps-ext-chk'));
});

check('T05: 世界书抽屉（展开条目与勾选）', () => {
  const html = T.renderWbDrawerHtml({
    wbSearch: '',
    wbBooks: [{ name: '测试书', isBound: true }],
    wbEntriesCache: new Map([['测试书', [{ uid: 'u1', index: 1, name: '条目1', content: '正文', keys: ['k'], enabled: true }]]]),
    wbSelectedMap: new Map([['测试书::u1', { book: '测试书', uid: 'u1' }]]),
    wbLoading: false,
    wbExpandedBooks: new Set(['测试书']),
    wbLoadingBooks: new Set(),
    wbBookPageLimits: new Map(),
  });
  assert.ok(html.includes('mkw-ps-wb-chk') && html.includes('[当前卡]') && html.includes('已选 1'));
});

check('T06: 正则/脚本抽屉（分组与按钮）', () => {
  const html = T.renderHostAssetsDrawerHtml({
    hostAssetsSearch: '',
    hostAssetsList: [{ uid: 'h1', group: 'card_regex', groupLabel: '角色卡局部正则', name: '美化', enabled: true, tokens: 20 }],
    hostSelectedIds: new Set(['h1']),
    drawerFoldState: { host_card_regex: true },
    hostAssetsLoading: false,
    getCheckedHostAssets: () => [],
    getPresetToolsCfg: H.getPresetToolsCfg,
  });
  assert.ok(html.includes('mkw-ps-host-chk') && html.includes('mkw-ps-host-copy') && html.includes('角色卡局部正则'));
});

check('T07: 差异对比与交接单模板', () => {
  const diff = T.buildOpDiffHtml({ action: 'patch', patches: [{ find: 'old', replace: 'new' }, { prepend: 'head', append: 'tail' }] }, new Map());
  assert.ok(diff.includes('替换前片段') && diff.includes('开头插入片段') && diff.includes('末尾追加片段'));
  sandbox.MKW_Personas.pending = null;
  assert.equal(T.buildHandoffBannerHtml(), '');
  sandbox.MKW_Personas.pending = { fromDept: 'chat', fromDeptLabel: '策划', fromPersonaName: '程野', summary: '交接说明' };
  const banner = T.buildHandoffBannerHtml();
  assert.ok(banner.includes('mkw_ps_handoff_banner') && banner.includes('交接说明'));
});

check('T08: 查看器全部模式（文件差异/预算/发送保护/应用确认/条目列表/编辑/只读）', () => {
  const budget = {
    level: 'normal', base: 100, presets: 200, worldbook: 300, history: 400, basket: 0,
    directBasketTokens: 0, directBasketBytes: 0, images: 0, imgCount: 0, enabledBasketCount: 0,
    toolsEnabled: false, isIndexLikely: false, catalogCount: 0, isProfileMode: false, toolsSwitchOn: false, total: 1000,
  };
  const common = {
    pendingGuardSend: { directBytes: 2048, directTokens: 1500, fileCount: 0, isProfileMode: false, isToolsOn: true },
    computeGlobalTokenBudget: () => budget,
    getCurPresetName: () => '当前预设',
    stagedOps: [{ action: 'add' }],
    curDraftEntries: [{ id: '1', name: '条目1', role: 'system', enabled: true, content: '正文' }],
    curSelectedIds: new Set(['1']),
  };
  const fileDiff = T.renderViewerModalHtml({
    ...common,
    viewerState: {
      mode: 'file_diff',
      file: {
        outputName: 'x.json', beforeContent: 'a', afterContent: 'b', isJson: false, appliedCount: 1,
        diffSummary: { kind: 'text', changed: true, beforeLen: 1, afterLen: 1, lineDiff: { lines: [{ type: 'del', text: 'a' }, { type: 'add', text: 'b' }], truncated: false, removed: 1, added: 1 } },
      },
    },
  });
  assert.ok(fileDiff.includes('mkw_ps_viewer') && fileDiff.includes('改动对比'));
  const budgetHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'budget_breakdown' } });
  assert.ok(budgetHtml.includes('本轮实时 Token 预算明细'));
  const guardHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'presend_guard' } });
  assert.ok(guardHtml.includes('mkw_ps_guard_index'));
  const confirmHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'confirm_apply' } });
  assert.ok(confirmHtml.includes('mkw_ps_cfm_export'));
  const listHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'current_list', search: '' } });
  assert.ok(listHtml.includes('mkw_ps_v_list') && listHtml.includes('mkw-ps-cur-chk'));
  const editHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'current_edit', entryId: '1' } });
  assert.ok(editHtml.includes('mkw_ps_ed_content'));
  const readHtml = T.renderViewerModalHtml({ ...common, viewerState: { mode: 'view', title: '只读', content: '正文', allowCopy: true, basketFilename: 'f.txt', meta: 'meta' } });
  assert.ok(readHtml.includes('mkw_ps_v_copy') && readHtml.includes('mkw_ps_v_to_basket'));
});

console.log(`\n========== 重构批次2 统筹模板专项: ${passed} 通过 / 0 失败 ==========`);
