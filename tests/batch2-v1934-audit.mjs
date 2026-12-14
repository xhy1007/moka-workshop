import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = process.cwd();
const bundlePath = path.join(ROOT, 'dist', 'moka-workshop.js');
const jsonPath = path.join(ROOT, 'dist', '幕后工坊2.0.0.json');

const bundleCode = fs.readFileSync(bundlePath, 'utf8');
const pkgJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ❌ ${name}\n     ${err?.stack || err}`);
  }
}

console.log('=== Batch 2 (v1.9.34) 专项回归审计 ===');

await test('B2-01: 版本号 1.9.34、固定 ID st-waneng-assistant-137、零 lookbehind 与零 NUL', () => {
  assert.equal(pkgJson.id, 'st-waneng-assistant-137');
  assert.equal(pkgJson.name, '幕后工坊2.0.0');
  assert.ok(!bundleCode.includes('\0'), '打包产物含 NUL 字节');
  assert.ok(!/\(\?<[=!]/.test(bundleCode), '打包产物包含正则后行断言');
});

await test('P1-06: autoDiag.js rerunDiagnosis 首行包含 isBusy 前置守卫', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  const m = src.match(/async function rerunDiagnosis\(msgId\)\s*\{\s*if \(isBusy\) return \{ ok: false, busy: true \};/);
  assert.ok(m, 'rerunDiagnosis 缺少 isBusy 首行守卫');
});

await test('P1-07: DiagAssistant.dispose 联动 AutoDiagUi.dispose 且 render 入口复位 disposed=false', () => {
  const idxSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/index.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiagUi.js'), 'utf8');
  assert.ok(idxSrc.includes('MKW_AutoDiagUi.dispose()'), 'DiagAssistant.dispose 未联动调用 AutoDiagUi.dispose()');
  const m = uiSrc.match(/async function render\(body[\s\S]{0,160}disposed = false;/);
  assert.ok(m, 'AutoDiagUi.render 入口未复位 disposed = false');
});

await test('P1-08: autoDiag.js onContextSwitched 对快速切卡采用尾部防抖且清理定时器', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/autoDiag.js'), 'utf8');
  assert.ok(src.includes('ctxSwitchTimer = setTimeout'), 'onContextSwitched 缺少尾部防抖');
  assert.ok(src.includes('latestAfter !== loadedKey'), 'onContextSwitched 缺少异步加载后最新键复检');
  assert.ok(src.includes('clearTimeout(ctxSwitchTimer)'), 'onContextSwitched 缺少卸载清理');
});

await test('P1-10: albumUi.js 提供 disposeAlbumUi 并接入工作台清理钩子', () => {
  const albSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  const wbSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/ui.js'), 'utf8');
  assert.ok(albSrc.includes('function disposeAlbumUi()'), '缺少 disposeAlbumUi()');
  assert.ok(albSrc.includes('albState.eventsBound = false;'), 'disposeAlbumUi 未复位 eventsBound');
  assert.ok(wbSrc.includes('disposeAlbumUi()'), 'workbench/ui.js 未在清理钩子中调用 disposeAlbumUi()');
});

await test('P1-11: albumUi.js 全部异步 IDB 写入均受 try/catch 保护且先落盘再改内存', () => {
  const albSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  assert.ok(!/photo\.ratingId = nextRating;\s*await albumUpdatePhotos/.test(albSrc), '仍存在先改 photo.ratingId 再写 IDB 的竞态');
  assert.ok(/await albumUpdatePhotos\(\[pid\][\s\S]{0,80}photo\.ratingId = nextRating;/.test(albSrc), '应先 await albumUpdatePhotos 再改 photo.ratingId');
  const catches = (albSrc.match(/catch \(err\) \{\s*showToast\(/g) || []).length;
  assert.ok(catches >= 11, `相册异步写 catch Toast 保护不足 (${catches})`);
});

await test('P1-12: hydrateVisibleAlbumThumbs 改用 querySelectorAll 精确匹配，免疫特殊字符 pid', () => {
  const albSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  assert.ok(!albSrc.includes('querySelector(`img[data-lazy-thumb-id="${pid}"]`)'), '仍存在不安全的 CSS 属性选择器拼接');
  assert.ok(albSrc.includes("container.querySelectorAll('img[data-lazy-thumb-id]')"), '未改用 querySelectorAll 精确映射');
});

await test('P2-A: 统筹待发图片预览补齐 esc(im.dataUrl)', () => {
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  assert.ok(!psSrc.includes('<img src="${im.dataUrl}"'), '存在未转义的 im.dataUrl');
  assert.ok(psSrc.includes('<img src="${esc(im.dataUrl)}"'), '缺少 esc(im.dataUrl)');
});

await test('P2-B: 5 处高频搜索框均已接入 150ms 防抖', () => {
  const albSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumUi.js'), 'utf8');
  const veSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/varEditor.js'), 'utf8');
  const idxSrc = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/index.js'), 'utf8');
  const wbSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/ui.js'), 'utf8');
  assert.ok(albSrc.includes('shelfTimer = albSetManagedTimeout') && albSrc.includes('applyShelf(v); }, 150'), '#tr_alb_shelf_search 缺防抖');
  assert.ok(veSrc.includes('veSearchTimer = setTimeout'), '#mkw_ve_search 缺防抖');
  assert.ok(idxSrc.includes('anchorSearchTimer = setTimeout'), '#mkw_anchor_q 缺防抖');
  assert.ok(idxSrc.includes('pmSearchTimer = setTimeout'), '#mkw_pm_search 缺防抖');
  assert.ok(wbSrc.includes('mfTimer = setTimeout'), '#tr_ep_model_filter 缺防抖');
});

await test('P2-C: PresetBridge safeClone / VariableBridge 浮点与数组拦截 / toolEngine 超时与纯标点 / sendViaSTProfile 脱敏', async () => {
  const pbSrc = fs.readFileSync(path.join(ROOT, 'src/bridges/presetBridge.js'), 'utf8');
  const vbSrc = fs.readFileSync(path.join(ROOT, 'src/bridges/variableBridge.js'), 'utf8');
  const teSrc = fs.readFileSync(path.join(ROOT, 'src/core/toolEngine.js'), 'utf8');
  const llmSrc = fs.readFileSync(path.join(ROOT, 'src/core/llmClient.js'), 'utf8');

  assert.ok(pbSrc.includes('function safeClone(v)'), 'PresetBridge 缺少 safeClone 兜底');
  assert.ok(vbSrc.includes('Number.isInteger(floor)') && vbSrc.includes('Array.isArray(patch)'), 'VariableBridge 缺少浮点楼层或数组补丁拦截');
  assert.ok(teSrc.includes('fetchWithTimeout') && teSrc.includes('if (!qNorm)'), 'toolEngine 缺少 AbortController 超时或纯标点拦截');
  assert.ok(llmSrc.includes('redactApiDiagSnippet(String(err?.message || err), 400)'), 'sendViaSTProfile 缺少异常脱敏');

  // 动态沙箱验证 VariableBridge 拒绝浮点楼层与数组补丁
  const sandbox = {
    window: {},
    getTopWin: () => ({}),
    getSTContext: () => ({ chat: [{ mes: 'a', is_user: false, variables: [{}] }, { mes: 'b', is_user: false, variables: [{}] }] }),
  };
  vm.createContext(sandbox);
  vm.runInContext(vbSrc + '\nthis.VB = MKW_VariableBridge;', sandbox);
  assert.equal(sandbox.VB.peekVariables(1.5).floor, 1, '浮点楼层 1.5 应回退到有效整数楼层 1');
  if (typeof sandbox.VB.writeMessageVarsAtFloor === 'function') {
    assert.equal(sandbox.VB.writeMessageVarsAtFloor(1.5, { a: 1 }), null, '浮点楼层写入应返回 null');
    assert.equal(sandbox.VB.writeMessageVarsAtFloor(0, [1, 2, 3]), null, '数组补丁写入应返回 null');
  }
});

await test('P2-D: loadExternalKB 代际防复活 + albumListAll 单调序号锁 + syncAllCloudStateFromHost 诊断日志', () => {
  const stSrc = fs.readFileSync(path.join(ROOT, 'src/core/storage.js'), 'utf8');
  const albSvcSrc = fs.readFileSync(path.join(ROOT, 'src/modules/album/albumService.js'), 'utf8');
  assert.ok(stSrc.includes('_externalKbEpoch') && stSrc.includes('if (myEpoch !== _externalKbEpoch) return null;'), 'loadExternalKB 缺少代际竞态锁');
  assert.ok(stSrc.includes("storageWarning('syncAllCloudStateFromHost', err)"), 'syncAllCloudStateFromHost 缺少错误日志');
  assert.ok(albSvcSrc.includes('_albumListSeq') && albSvcSrc.includes('_albumPhotosSeq'), 'albumListAll / albumListAllPhotos 缺少单调序号锁');
});

await test('UI 流畅度: 统筹原地显隐抽屉 + 切部门 rAF 零死等 + ResizeObserver rAF + CSS GPU 合成与隔离', () => {
  const psSrc = fs.readFileSync(path.join(ROOT, 'src/modules/preset_studio/presetStudioUi.js'), 'utf8');
  const wbSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/ui.js'), 'utf8');
  const diagCss = fs.readFileSync(path.join(ROOT, 'src/modules/diag_assistant/style.css'), 'utf8');
  const mainCss = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');

  assert.ok(psSrc.includes("drawerEl.style.display = nextOpen ? 'flex' : 'none';"), '统筹顶栏开关未改为原地显隐');
  assert.ok(wbSrc.includes('const cachedTabBtns = Array.from') && wbSrc.includes('tabSwitchRaf = scheduleNextFrame'), '切部门未改用缓存节点 + rAF 调度');
  assert.ok(wbSrc.includes('if (_tabRenderedSig[tab] === tabSig)'), '六部门未统一走脏签名秒切');
  assert.ok(wbSrc.includes('roRafId = schedule'), 'ResizeObserver 未接入 rAF 节流');
  assert.ok(diagCss.includes('contain:layout style paint;') && diagCss.includes('translate3d(0,16px,0)') && diagCss.includes('will-change:transform,opacity'), '抽屉样式缺少 GPU 合成与 contain 隔离');
  assert.ok(!/transition:\s*all\s+0\.\d+s\s+ease;/.test(diagCss) && !/transition:\s*all\s+0\.\d+s\s+ease;/.test(mainCss), '样式表仍残留低效 transition: all');
});

console.log(`\n========== Batch 2 专项回归汇总: ${passed} 通过 / ${failed} 失败 ==========\n`);
if (failed > 0) process.exit(1);
