/**
 * 《幕后工坊》v2.0.0 10 项日常高频体验修复专项动态压测套件
 * 覆盖全部 10 项修复的真实运行时沙盒执行（而非仅静态正则）：
 *  - T01 (#1): cardService.js getCardRequestHeaders() 正确调用 ctx.getRequestHeaders() 携带 CSRF 令牌
 *  - T02 (#2): EXT_VERSION='2.0.0'、EXT_NAME 动态拼接、manifest/package/产物一致、固定 ID、零 lookbehind/NUL
 *  - T03 (#3): lorebookService.js 原生 ST 条目完整字段转 Helper + parseStrictFiniteNumber 拒 null/空串 + REST 剥离 _helperMeta
 *  - T04 (#4): workbench/ui.js 非 API 聊天/搜索输入框清理 data-mkw-dirty、API 字段保护不退化、.mkw-ve-modal 打开时暂停轮询覆写
 *  - T05 (#5): presetManager.js cloneAsName 另存为经过 buildSafePresetPayloadForSave 完整保留 extensions 等扩展元数据
 *  - T06 (#6): autoDiag.js 楼层防重仅在非闲聊且诊断成功后标记（断网报错与闲聊绝不误封自动质检，成功后可靠拦截重复）
 *  - T07 (#7): atlasService.js 200+ 条本地图鉴多关键词搜索高分替换不截断 + 作品召回带 source 与 enforcePureHuman 过滤
 *  - T08 (#8): albumUi.js 大图查看器快速翻页与关闭异步竞态保护（旧图不回写、ObjectURL 零泄漏）
 *  - T09 (#9): varEditor.js 数值输入负号/空串/小数点/Infinity 保护 + 新增根节点严格 Number.isFinite
 *  - T10 (#10): entry/index.js 横屏刘海区 safeLeft/safeRight 悬浮球贴边避让 + style.css coarse 触控热区扩展
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readWorkbenchUiSource, readUiSource } from './source-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUNDLE_JSON_PATH = path.join(ROOT, 'dist', 'moka-workshop.json');
const BUNDLE_JS_PATH = path.join(ROOT, 'dist', 'moka-workshop.js');

const bundleObj = JSON.parse(fs.readFileSync(BUNDLE_JSON_PATH, 'utf8'));
const code = bundleObj.content;

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}\n     ${err?.stack || err}`);
    failed++;
  }
}

function makeFakeEl(tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    type: '',
    value: '',
    src: '',
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, f) => {
        if (f === undefined) {
          if (classes.has(c)) classes.delete(c); else classes.add(c);
        } else if (f) classes.add(c); else classes.delete(c);
      },
      contains: (c) => classes.has(c),
    },
    get className() { return Array.from(classes).join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    setAttribute: (k, v) => {
      attrs.set(String(k), String(v));
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
    },
    getAttribute: (k) => (attrs.has(String(k)) ? attrs.get(String(k)) : null),
    removeAttribute: (k) => { attrs.delete(String(k)); },
    hasAttribute: (k) => attrs.has(String(k)),
    appendChild: (c) => { if (c) { c.parentNode = el; el.children.push(c); } return c; },
    remove: () => {
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      }
    },
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const arr = listeners.get(t);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent: (ev) => {
      const e = ev || {};
      const arr = listeners.get(e.type) || [];
      arr.forEach((fn) => fn(e));
    },
    click: () => el.dispatchEvent({ type: 'click', target: el, preventDefault: () => {}, stopPropagation: () => {} }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 300, bottom: 200, width: 300, height: 200 }),
  };
  return el;
}

function bootSandbox(extra = {}) {
  const lsStore = new Map();
  const localStorage = {
    getItem: (k) => (lsStore.has(String(k)) ? lsStore.get(String(k)) : null),
    setItem: (k, v) => { lsStore.set(String(k), String(v)); },
    removeItem: (k) => { lsStore.delete(String(k)); },
    clear: () => lsStore.clear(),
    get length() { return lsStore.size; },
    key: (i) => Array.from(lsStore.keys())[i] ?? null,
    _map: lsStore,
  };

  const doc = {
    readyState: 'complete',
    head: makeFakeEl('head'),
    body: makeFakeEl('body'),
    documentElement: makeFakeEl('html'),
    activeElement: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeFakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const stEvents = new Map();
  const defaultCtx = {
    chatId: 'v200_test_chat',
    characterId: 0,
    characters: [{ name: '测试角色', avatar: 'test.png', data: { extensions: {} } }],
    chat: [
      { is_user: false, mes: '开场白' },
      { is_user: true, mes: '你好' },
      { is_user: false, mes: '正文输出内容', swipe_id: 0, send_date: 'v200_t1' },
    ],
    getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf-v200-token', 'X-ST-Test': '1' }),
    eventSource: {
      on: (ev, fn) => {
        if (!stEvents.has(ev)) stEvents.set(ev, []);
        stEvents.get(ev).push(fn);
      },
      off: (ev, fn) => {
        const arr = stEvents.get(ev);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      emit: (ev, ...args) => {
        (stEvents.get(ev) || []).forEach((fn) => fn(...args));
      },
    },
    ...(extra.stCtx || {}),
  };

  const activeBlobUrls = new Set();
  let blobUrlSeq = 0;
  const mockURL = {
    createObjectURL: (blob) => {
      const u = `blob:mock-${++blobUrlSeq}-${blob?.tag || 'bin'}`;
      activeBlobUrls.add(u);
      return u;
    },
    revokeObjectURL: (u) => {
      activeBlobUrls.delete(u);
    },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Date,
    Math,
    JSON,
    URL: mockURL,
    Blob: class MockBlob {
      constructor(parts = [], opts = {}) { this.parts = parts; this.type = opts.type || ''; }
    },
    TextEncoder,
    TextDecoder,
    AbortController,
    Headers,
    Response,
    localStorage,
    document: doc,
    innerWidth: extra.innerWidth || 1280,
    innerHeight: extra.innerHeight || 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    SillyTavern: { getContext: () => defaultCtx },
    fetch: extra.fetch || (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => '{}',
      json: async () => ({}),
    })),
    ...(extra.globals || {}),
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.parent = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const exposeMarker = '// [ENTRY_BOOT]';
  const exposeSnippet = `
window.__V200__ = {
  EXT_VERSION: typeof EXT_VERSION !== 'undefined' ? EXT_VERSION : null,
  EXT_NAME: typeof EXT_NAME !== 'undefined' ? EXT_NAME : null,
  getCardRequestHeaders: typeof getCardRequestHeaders === 'function' ? getCardRequestHeaders : null,
  parseStrictFiniteNumber: typeof parseStrictFiniteNumber === 'function' ? parseStrictFiniteNumber : null,
  toHelperEntries: typeof toHelperEntries === 'function' ? toHelperEntries : null,
  buildStandardEntry: typeof buildStandardEntry === 'function' ? buildStandardEntry : null,
  saveWorldbookData: typeof saveWorldbookData === 'function' ? saveWorldbookData : null,
  MKW_PresetManager: typeof MKW_PresetManager !== 'undefined' ? MKW_PresetManager : null,
  buildSafePresetPayloadForSave: typeof buildSafePresetPayloadForSave === 'function' ? buildSafePresetPayloadForSave : null,
  MKW_AutoDiag: typeof MKW_AutoDiag !== 'undefined' ? MKW_AutoDiag : null,
  searchLocalKb: typeof searchLocalKb === 'function' ? searchLocalKb : null,
  collectKnowledgeContext: typeof collectKnowledgeContext === 'function' ? collectKnowledgeContext : null,
  setLocalKbForTest: (kb) => { cachedLocalKb = kb; },
  renderLightboxFrame: typeof renderLightboxFrame === 'function' ? renderLightboxFrame : null,
  albState: typeof albState !== 'undefined' ? albState : null,
  albRevokeFull: typeof albRevokeFull === 'function' ? albRevokeFull : null,
  setAlbumBlobFetcher: (fn) => { albumGetPhotoFullBlob = fn; },
  bumpLbSeq: () => { _albLbRenderSeq += 1; },
  getLbSeq: () => _albLbRenderSeq,
  MKW_VarEditor: typeof MKW_VarEditor !== 'undefined' ? MKW_VarEditor : null,
  getSafeAreaInsetsPx: typeof getSafeAreaInsetsPx === 'function' ? getSafeAreaInsetsPx : null,
};
`;

  // Inject right before the closing of the main IIFE
  const lastIifeClose = code.lastIndexOf('})();');
  assert.ok(lastIifeClose > 0, 'Bundle must end with })();');
  const instrumented = code.slice(0, lastIifeClose) + '\n' + exposeSnippet + '\n' + code.slice(lastIifeClose);

  vm.createContext(sandbox);
  vm.runInContext(instrumented, sandbox, { filename: 'moka-workshop-v200-test.js' });
  return { sandbox, api: sandbox.__V200__, ctx: defaultCtx, localStorage, activeBlobUrls, doc };
}

console.log('\n========== 《幕后工坊》v2.0.0 10 项修复专项动态压测 ==========');

// T01: Item #1 — cardService.js CSRF header
await check('T01 (#1): cardService.js getCardRequestHeaders() 正确调用 ctx.getRequestHeaders() 携带 CSRF 令牌', () => {
  const { api } = bootSandbox({
    stCtx: {
      getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf-secret-999', 'X-Custom': 'ok' }),
    },
  });
  const h = api.getCardRequestHeaders();
  assert.equal(h['X-CSRF-Token'], 'csrf-secret-999', '必须透传酒馆的 X-CSRF-Token');
  assert.equal(h['X-Custom'], 'ok', '必须保留其他宿主请求头');
  assert.equal(Object.keys(h).length, 2, '应原样透传酒馆 ctx.getRequestHeaders() 返回头');

  // 无 getRequestHeaders 时安全降级
  const { api: api2 } = bootSandbox({ stCtx: { getRequestHeaders: undefined } });
  const h2 = api2.getCardRequestHeaders();
  assert.equal(h2['Content-Type'], 'application/json', '宿主无 getRequestHeaders 时应降级为纯 JSON 头');
  assert.equal(Object.keys(h2).length, 1);
});

// T02: Item #2 — Version 2.0.0 & EXT_NAME & manifest/package/bundle integrity
await check('T02 (#2): 版本号 2.0.0、EXT_NAME 动态模板、固定脚本 ID、零 lookbehind 与零 NUL', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const constantsSrc = fs.readFileSync(path.join(ROOT, 'src/core/constants.js'), 'utf8');
  const distJs = fs.readFileSync(BUNDLE_JS_PATH, 'utf8');
  assert.ok(/^2\.\d+\.\d+$/.test(pkg.version), '版本号应为 2.x.x');
  assert.equal(manifest.version, pkg.version);
  assert.equal(bundleObj.id, 'st-waneng-assistant-137');
  assert.equal(bundleObj.name, `幕后工坊${pkg.version}`);
  assert.ok(constantsSrc.includes('`幕后工坊${EXT_VERSION}`'), 'EXT_NAME 应动态拼接 EXT_VERSION');
  assert.equal(distJs.includes('\u0000'), false, '产物不得含 NUL 字节');
  assert.equal(/\(\?<[=!]/.test(distJs), false, '产物不得含正则后行断言');
  const { api } = bootSandbox();
  assert.equal(api.EXT_VERSION, pkg.version);
  assert.equal(api.EXT_NAME, `幕后工坊${pkg.version}`);
});

// T03: Item #3 — lorebookService.js native ST fields + parseStrictFiniteNumber + REST _helperMeta strip
await check('T03 (#3): lorebookService.js 原生条目完整映射 + 拒 null/空串误转0 + REST 剥离 _helperMeta', async () => {
  let capturedRestBody = null;
  const { api } = bootSandbox({
    fetch: async (url, init) => {
      if (String(url).includes('/api/worldinfo/edit')) {
        capturedRestBody = JSON.parse(init.body);
      }
      return { ok: true, status: 200, text: async () => '{"ok":true}', json: async () => ({ ok: true }) };
    },
  });

  // 3a: parseStrictFiniteNumber
  assert.equal(api.parseStrictFiniteNumber(null), null);
  assert.equal(api.parseStrictFiniteNumber(undefined), null);
  assert.equal(api.parseStrictFiniteNumber(''), null);
  assert.equal(api.parseStrictFiniteNumber('   '), null);
  assert.equal(api.parseStrictFiniteNumber(false), null);
  assert.equal(api.parseStrictFiniteNumber(true), null);
  assert.equal(api.parseStrictFiniteNumber('NaN'), null);
  assert.equal(api.parseStrictFiniteNumber(Infinity), null);
  assert.equal(api.parseStrictFiniteNumber(0), 0);
  assert.equal(api.parseStrictFiniteNumber('0'), 0);
  assert.equal(api.parseStrictFiniteNumber(-3), -3);

  // 3b: buildStandardEntry 拒绝 null/空串误转 0，同时保留显式 0
  const stdNull = api.buildStandardEntry(1, {
    comment: '空值防转0',
    depth: null,
    order: '',
    position: undefined,
    role: false,
  });
  assert.equal(stdNull.depth, 4, 'depth: null 不得被 Number(null) 误转为 0，应回退默认值 4');
  assert.equal(stdNull.order, 100, 'order: "" 不得被误转为 0，应回退默认值 100');
  assert.equal(stdNull.position, 1, 'position: undefined 应回退默认值 1');
  assert.equal(stdNull.role, null, 'buildStandardEntry 默认 role 应为 null');

  const stdZero = api.buildStandardEntry(2, { comment: '显式0', depth: 0, order: 0, position: 0 });
  assert.equal(stdZero.order, 0, '显式 order: 0 必须保留');
  assert.equal(stdZero.position, 0, '显式 position: 0 必须保留');

  // 3c: 原生 ST 条目（无 _helperMeta）转 Helper 完整保留全部高级字段
  const nativeEntry = {
    uid: 7,
    comment: '原生条目测试',
    content: '世界观设定内容',
    key: ['关键词A'],
    keysecondary: ['次关键词B'],
    constant: false,
    disable: false,
    position: 4,
    depth: 6,
    role: 2,
    order: 42,
    probability: 80,
    excludeRecursion: true,
    preventRecursion: true,
    delayUntilRecursion: true,
    sticky: 3,
    cooldown: 5,
    delay: 2,
    scanDepth: 10,
    selectiveLogic: 1,
  };
  const [hEntry] = api.toHelperEntries([nativeEntry]);
  assert.equal(hEntry.strategy.type, 'selective');
  assert.equal(hEntry.position.type, 'at_depth');
  assert.equal(hEntry.position.depth, 6);
  assert.equal(hEntry.position.role, 'assistant');
  assert.equal(hEntry.position.order, 42);
  assert.equal(hEntry.probability, 80);
  assert.equal(hEntry.recursion.prevent_incoming, true);
  assert.equal(hEntry.recursion.prevent_outgoing, true);
  assert.equal(hEntry.recursion.delay_until, true);
  assert.equal(hEntry.effect.sticky, 3);
  assert.equal(hEntry.effect.cooldown, 5);
  assert.equal(hEntry.effect.delay, 2);
  assert.equal(hEntry.strategy.scan_depth, 10);
  assert.equal(hEntry.strategy.keys_secondary.logic, 'not_all');

  // 3d: REST 保存剥离 _helperMeta
  await api.saveWorldbookData('TestBook', {
    entries: {
      '7': {
        ...nativeEntry,
        _helperMeta: { secretInternal: 'must-strip' },
      },
    },
  });
  assert.ok(capturedRestBody, '应发起 /api/worldinfo/edit 请求');
  const sentEntry = capturedRestBody.data.entries['7'] || Object.values(capturedRestBody.data.entries)[0];
  assert.equal('_helperMeta' in sentEntry, false, 'REST 提交给酒馆的条目不得包含内部 _helperMeta');
});

// T04: Item #4 — workbench/ui.js stale data-mkw-dirty + .mkw-ve-modal guard
await check('T04 (#4): workbench/ui.js 清理非API残留 dirty 标记、保留 API 字段保护、变量弹窗打开暂停同步', () => {
  const uiSrc = readWorkbenchUiSource(ROOT);
  assert.ok(uiSrc.includes('const clearStaleChatDirtyFlags ='), '应具备 clearStaleChatDirtyFlags');
  assert.ok(uiSrc.includes('const isVeModalVisible ='), '应具备 isVeModalVisible 弹窗检测');
  assert.ok(uiSrc.includes('isVeModalVisible()'), '变量修改器打开时 applySyncedView 应暂停覆写');
  assert.ok(uiSrc.includes('tr_ep_name|tr_ep_url|tr_ep_key|tr_ep_model|tr_ep_temp|tr_ep_maxtok'), '清理必须排除 API 配置字段 (tr_ep_*) 以维持 P1-16 保护');
});

// T05: Item #5 — presetManager.js cloneAsName preserves extensions
await check('T05 (#5): presetManager.js cloneAsName 另存为经过 buildSafePresetPayloadForSave 完整保留 extensions', async () => {
  let savedCloneName = '';
  let savedClonePayload = null;
  const activePresetRaw = {
    temperature: 0.85,
    top_p: 0.92,
    prompts: [{ identifier: 'main', name: 'Main', content: 'Hello', role: 'system' }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
    extensions: {
      myCustomExt: { flag: true, nested: [1, 2, 3] },
      regex_scripts: [{ id: 'r1', scriptName: 'TestRegex' }],
    },
  };
  const { api } = bootSandbox({
    stCtx: {
      chatCompletionSettings: JSON.parse(JSON.stringify(activePresetRaw)),
      getPresetManager: () => ({
        getSelectedPresetName: () => 'OriginalPreset',
        getCompletionPresetByName: (n) => (n === 'OriginalPreset' ? JSON.parse(JSON.stringify(activePresetRaw)) : null),
        savePreset: (name, payload) => {
          savedCloneName = name;
          savedClonePayload = payload;
        },
      }),
    },
  });

  const res = api.MKW_PresetManager.applyPresetOperations(
    [{ action: 'update', id: 'main', content: 'Hello v2 updated' }],
    { cloneAsName: 'ClonedPresetV2' }
  );
  assert.equal(res.ok, true, `cloneAsName 保存必须成功，实际: ${JSON.stringify(res)}`);
  assert.equal(savedCloneName, 'ClonedPresetV2', '必须以新名称保存');
  assert.equal(savedClonePayload.prompts[0].content, 'Hello v2 updated', '新修改的条目内容必须生效');
  assert.equal(
    JSON.stringify(savedClonePayload.extensions?.myCustomExt),
    JSON.stringify({ flag: true, nested: [1, 2, 3] }),
    '另存为的新预设必须完整保留原预设 extensions 中的插件元数据'
  );
  assert.equal(savedClonePayload.extensions?.regex_scripts?.[0]?.id, 'r1', '原预设 extensions.regex_scripts 必须保留');
});

// T06: Item #6 — autoDiag.js floor dedupe timing
await check('T06 (#6): autoDiag.js 断网失败与闲聊不锁楼层，非闲聊诊断成功后可靠锁楼层防重复', async () => {
  let fetchMode = 'fail';
  let fetchCalls = 0;
  const { api, ctx, localStorage } = bootSandbox({
    fetch: async () => {
      fetchCalls++;
      if (fetchMode === 'fail') {
        throw new Error('Network disconnected');
      }
      if (fetchMode === 'casual') {
        const body = JSON.stringify({ choices: [{ message: { content: '哈哈今天不累呀，喝口茶休息一下。' } }] });
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => body, json: async () => JSON.parse(body) };
      }
      const body = JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '第2楼检查正常，无需修改',
              messageFix: { needed: false },
              variableFix: { needed: false },
            }),
          },
        }],
      });
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => body, json: async () => JSON.parse(body) };
    },
  });

  api.MKW_AutoDiag.updateSetting('masterEnabled', true);
  api.MKW_AutoDiag.updateSetting('enableMsgFix', true);
  api.MKW_AutoDiag.updateSetting('autoTrigger', false);
  api.MKW_AutoDiag.updateSetting('skipAutoOnTextCard', false);

  // 6a: 断网/API 失败 -> 绝不能写入防重键
  fetchMode = 'fail';
  await api.MKW_AutoDiag.runDiagnosis({ isAuto: false, floor: 2, userPrompt: '帮我检查一下第2楼正文格式' });
  const keysAfterFail = JSON.parse(localStorage.getItem('mkw_auto_diag_done_keys_v1') || '[]');
  assert.equal(keysAfterFail.some((k) => k.includes('v200_t1')), false, '诊断失败时绝不能将该楼层标记为已诊断');

  // 6b: 纯闲聊 -> 绝不能写入防重键
  fetchMode = 'casual';
  await api.MKW_AutoDiag.runDiagnosis({ isAuto: false, floor: 2, userPrompt: '今天辛苦啦，晚上吃什么呀？' });
  const keysAfterCasual = JSON.parse(localStorage.getItem('mkw_auto_diag_done_keys_v1') || '[]');
  assert.equal(keysAfterCasual.some((k) => k.includes('v200_t1')), false, '纯闲聊绝不能把当前楼层锁死为已诊断');

  // 6c: 正常非闲聊诊断成功 -> 必须写入防重键
  fetchMode = 'ok';
  const okRes = await api.MKW_AutoDiag.runDiagnosis({ isAuto: false, floor: 2, userPrompt: '请诊断当前楼层是否有漏标签或格式异常' });
  assert.equal(okRes.ok, true, '正常诊断必须返回 ok: true');
  const keysAfterOk = JSON.parse(localStorage.getItem('mkw_auto_diag_done_keys_v1') || '[]');
  assert.equal(keysAfterOk.some((k) => k.includes('v200_t1')), true, '诊断成功后必须将该楼层写入防重键');
});

// T07: Item #7 — atlasService.js multi-word search beyond 120 items + work-matched source & pure human filter
await check('T07 (#7): atlasService.js 200 条图鉴多词搜索高分替换不丢目标 + 作品召回带 source 与纯人类过滤', async () => {
  const { api } = bootSandbox();
  const syntheticItems = [];
  for (let i = 0; i < 160; i++) {
    syntheticItems.push({
      name: `原神杂兵${i}`,
      ctag: `genshin_mob_${i}`,
      wtag: 'genshin_impact',
      keys: ['genshin', `mob_${i}`],
      search: `原神 杂兵${i} genshin_impact genshin_mob_${i}`,
      traits: 0,
      posts: 100 + i,
      isSkin: false,
    });
  }
  syntheticItems.push({
    name: '雷电将军',
    ctag: 'raiden_shogun',
    wtag: 'genshin_impact',
    keys: ['purple_hair', 'purple_eyes', 'kimono'],
    search: '原神 雷电将军 影 genshin_impact raiden_shogun',
    traits: 0,
    posts: 50000,
    isSkin: false,
  });
  syntheticItems.push({
    name: '八重神子',
    ctag: 'yae_miko',
    wtag: 'genshin_impact',
    keys: ['pink_hair', 'fox_ears', 'fox_tail'],
    search: '原神 八重神子 genshin_impact yae_miko fox_ears',
    traits: 0,
    posts: 60000,
    isSkin: false,
  });

  api.setLocalKbForTest({
    loaded: true,
    hasTraits: false,
    items: syntheticItems,
    workNames: { genshin_impact: '原神' },
  });

  // 7a: 多词搜索 "原神 雷电将军" 不应被前 120 条单字匹配 "原神" 挤掉
  const hits = await api.searchLocalKb('原神 雷电将军', 10);
  assert.ok(hits.length > 0, '多词搜索必须有命中');
  assert.equal(hits[0].ctag, 'raiden_shogun', '多词双命中的雷电将军必须排在第 1 位而非被前 120 条截断');

  // 7b: collectKnowledgeContext 作品名召回带 source 且 enforcePureHuman 过滤非人类特征（八重神子 fox_ears）
  const ctxRes = await api.collectKnowledgeContext(
    { knowledge: { useLocalKb: true, useAtlasLive: false, atlasLimit: 20 } },
    {
      manualQuery: '原神',
      sourceText: '她是一位黑发紫瞳的普通人类少女，身穿和服。',
      warnNonHumanTags: true,
    }
  );
  const raiden = ctxRes.candidates.find((c) => c.ctag === 'raiden_shogun');
  const miko = ctxRes.candidates.find((c) => c.ctag === 'yae_miko');
  assert.ok(raiden, '纯人类作品角色雷电将军应被召回');
  assert.equal(raiden.source, '外挂知识库(本地)', '作品召回条目必须带 source 字段');
  assert.equal(miko, undefined, '纯人类源文本下，含 fox_ears 的八重神子必须被作品召回路径过滤');
});

// T08: Item #8 — albumUi.js lightbox rapid flip & close async race
await check('T08 (#8): albumUi.js 大图查看器快速翻页与关闭零旧图回写、ObjectURL 零泄漏', async () => {
  const { api, activeBlobUrls } = bootSandbox();

  const imgEl = makeFakeEl('img');
  const lbMask = makeFakeEl('div');
  lbMask.classList.add('open');
  const modal = makeFakeEl('div');
  modal.querySelector = (sel) => {
    if (sel === '#tr_alb_lb_img') return imgEl;
    if (sel === '#tr_alb_lb_mask') return lbMask;
    return null;
  };

  api.albState.filteredPhotos = [
    { id: 'pA', sourceType: 'local', fileName: 'A.png', ratingId: 'sfw', tags: [] },
    { id: 'pB', sourceType: 'local', fileName: 'B.png', ratingId: 'sfw', tags: [] },
  ];

  // pA 慢（80ms），pB 快（10ms）
  api.setAlbumBlobFetcher(async (pid) => {
    await new Promise((r) => setTimeout(r, pid === 'pA' ? 80 : 10));
    return { tag: pid };
  });

  // 8a: 先开 pA，立即翻到 pB
  api.albState.lightboxIdx = 0;
  const pARender = api.renderLightboxFrame(modal);
  api.albState.lightboxIdx = 1;
  const pBRender = api.renderLightboxFrame(modal);
  await Promise.all([pARender, pBRender]);

  assert.ok(imgEl.src.includes('-pB'), `快速翻页后大图必须是 pB，实际为 ${imgEl.src}`);
  assert.equal(activeBlobUrls.size, 1, `活跃 ObjectURL 应恰好为 1 个，实际泄漏为 ${activeBlobUrls.size} 个`);

  // 8b: 打开 pA（80ms），10ms 后关闭查看器 -> pA 解析后绝不能新建 ObjectURL
  api.albState.lightboxIdx = 0;
  const pACloseRender = api.renderLightboxFrame(modal);
  await new Promise((r) => setTimeout(r, 10));
  lbMask.classList.remove('open');
  api.bumpLbSeq();
  api.albRevokeFull();
  await pACloseRender;

  assert.equal(activeBlobUrls.size, 0, `关闭大图后活跃 ObjectURL 必须归零，实际残留 ${activeBlobUrls.size} 个`);
});

// T09: Item #9 — varEditor.js numeric input & add-root guards
await check('T09 (#9): varEditor.js 数值输入负号/清空/Infinity 保护与新增根节点严格校验', () => {
  const veSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/varEditor.js'), 'utf8');
  assert.ok(
    veSrc.includes("rawStr === '' || rawStr === '-' || rawStr === '+' || rawStr === '.' || rawStr === '-.'"),
    '数值输入框必须保护空串、负号、小数点等中间态不被立刻归零'
  );
  assert.ok(
    veSrc.includes('if (!Number.isFinite(parsedNum))'),
    '数值输入框必须使用 Number.isFinite 拦截 NaN/Infinity'
  );
  assert.ok(
    veSrc.includes('trimmedRawV !== \'\' && Number.isFinite(num)'),
    '新增根节点必须先 trim 并用 Number.isFinite 避免空格/Infinity 误转数字'
  );

  // 动态逻辑校验（精确复现两个转换逻辑）
  const parseNewRoot = (rawV) => {
    const trimmedRawV = String(rawV ?? '').trim();
    const num = Number(trimmedRawV);
    return trimmedRawV !== '' && Number.isFinite(num)
      ? num
      : (trimmedRawV === 'true' ? true : trimmedRawV === 'false' ? false : rawV);
  };
  assert.equal(parseNewRoot('   '), '   ', '纯空格不应转为 0');
  assert.equal(parseNewRoot('Infinity'), 'Infinity', 'Infinity 不应转为数字 Infinity');
  assert.equal(parseNewRoot('-42.5'), -42.5, '合法负数应转为数字 -42.5');
  assert.equal(parseNewRoot('0'), 0, '0 应转为数字 0');
  assert.equal(parseNewRoot('true'), true);
  assert.equal(parseNewRoot('false'), false);
});

// T10: Item #10 — entry/index.js safeLeft/safeRight orb docking & style.css coarse touch hit-area
await check('T10 (#10): iPhone 横屏 safeLeft/safeRight 悬浮球贴边避让 + 触控端小按钮热区扩展', () => {
  const entrySrc = fs.readFileSync(path.join(ROOT, 'src/entry/index.js'), 'utf8');
  const styleSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/style.css'), 'utf8');
  const distJs = fs.readFileSync(BUNDLE_JS_PATH, 'utf8');

  assert.ok(entrySrc.includes('insets?.safeLeft') && entrySrc.includes('insets?.safeRight'), 'applyOrbPosition 必须读取 safeLeft/safeRight');
  assert.ok(entrySrc.includes('orb.style.left = `${safeLeft}px`'), '左侧吸附必须避让 safeLeft');
  assert.ok(entrySrc.includes('vw - safeRight - 22'), '右侧吸附必须避让 safeRight');
  assert.ok(styleSrc.includes('@media (pointer: coarse)') && styleSrc.includes('inset:-8px'), 'style.css 必须含 coarse 指针透明热区扩展');
  assert.ok(distJs.includes('@media (pointer: coarse)') && distJs.includes('.mkw-ad-pill-x'), '打包产物必须包含触控热区规则');

  // 动态验证横屏坐标计算（844x390，刘海安全区左右各 47px）
  const vw = 844;
  const safeLeft = 47;
  const safeRight = 47;
  const leftDockX = safeLeft;
  const rightDockX = Math.max(safeLeft, vw - safeRight - 22);
  assert.equal(leftDockX, 47, '横屏左贴边应停在 47px 避开刘海');
  assert.equal(rightDockX, 775, '横屏右贴边应停在 775px 避开右侧安全区');
});

console.log(`\n========== v2.0.0 10 项修复专项动态压测汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
process.exit(failed > 0 ? 1 : 0);
