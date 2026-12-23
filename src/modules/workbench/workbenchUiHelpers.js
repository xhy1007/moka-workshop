// ===== src/modules/workbench/workbenchUiHelpers.js =====
// 策划页通用 UI/生命周期/视口/滚动/提示辅助（重构批次3自 workbench/ui.js 拆出）

let toastTimer = null;
let vpResizeHandler = null;
let workbenchPersonaUnsub = null;
let workbenchFileLibUnsub = null;
let workbenchConfigSyncedUnsub = null;
const workbenchCleanupFns = [];
const workbenchPendingTimers = new Set();

function scheduleWorkbenchTimer(fn, ms) {
  const tid = setTimeout(() => {
    workbenchPendingTimers.delete(tid);
    try { fn(); } catch {}
  }, ms);
  workbenchPendingTimers.add(tid);
  return tid;
}

function syncFloatOrbA11y() {
  try {
    const topDoc = getTopWin()?.document;
    const orbEl = topDoc?.getElementById?.(FLOAT_ORB_ID);
    if (!orbEl) return;
    if (!orbEl.getAttribute('aria-label')) orbEl.setAttribute('aria-label', `${EXT_NAME}悬浮入口`);
    if (!orbEl.getAttribute('title')) orbEl.setAttribute('title', `${EXT_NAME}（单点呼出，拖动可换侧或调高度）`);
  } catch {}
}

function registerWorkbenchCleanup(fn) {
  if (typeof fn === 'function') workbenchCleanupFns.push(fn);
}

function disposeWorkbenchListeners() {
  for (const tid of workbenchPendingTimers) {
    try { clearTimeout(tid); } catch {}
  }
  workbenchPendingTimers.clear();
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
  if (chatSaveTimer) { clearTimeout(chatSaveTimer); chatSaveTimer = null; }
  if (_diagMountTimerId) { clearTimeout(_diagMountTimerId); _diagMountTimerId = null; }
  if (_diagMountIdleId !== null) {
    try { getTopWin()?.cancelIdleCallback?.(_diagMountIdleId); } catch {}
    _diagMountIdleId = null;
  }
  if (_openIdleTimer) { clearTimeout(_openIdleTimer); _openIdleTimer = null; }
  if (_openIdleRicId !== null) {
    try { getTopWin()?.cancelIdleCallback?.(_openIdleRicId); } catch {}
    _openIdleRicId = null;
  }
  if (_openScrollTimer) { clearTimeout(_openScrollTimer); _openScrollTimer = null; }
  if (_openPerfRafId !== null) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_openPerfRafId);
    _openPerfRafId = null;
  }
  for (const rid of _scrollChatRafIds) {
    try { if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rid); } catch {}
  }
  _scrollChatRafIds.clear();
  if (_modalTabSwitchTimer) { clearTimeout(_modalTabSwitchTimer); _modalTabSwitchTimer = null; }
  while (workbenchCleanupFns.length > 0) {
    const fn = workbenchCleanupFns.pop();
    try { fn(); } catch {}
  }
  try {
    delete window.__mkwOnConfigSaveFailed;
    const topWin = getTopWin();
    if (topWin && topWin.__mkwOnConfigSaveFailed) delete topWin.__mkwOnConfigSaveFailed;
    if (vpResizeHandler && topWin) {
      topWin.removeEventListener('resize', vpResizeHandler);
      if (topWin.visualViewport) {
        topWin.visualViewport.removeEventListener('resize', vpResizeHandler);
        topWin.visualViewport.removeEventListener('scroll', vpResizeHandler);
      }
    }
  } catch {}
  vpResizeHandler = null;
  try { if (typeof workbenchPersonaUnsub === 'function') workbenchPersonaUnsub(); } catch {}
  workbenchPersonaUnsub = null;
  try { if (typeof workbenchFileLibUnsub === 'function') workbenchFileLibUnsub(); } catch {}
  workbenchFileLibUnsub = null;
  try { if (typeof workbenchConfigSyncedUnsub === 'function') workbenchConfigSyncedUnsub(); } catch {}
  workbenchConfigSyncedUnsub = null;
  try { if (typeof MKW_AutoDiagUi !== 'undefined') MKW_AutoDiagUi.dispose?.(); } catch {}
}

function singleClick(handler) {
  return async (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    button.disabled = true;
    try { await handler(event); }
    catch (err) { showToast('操作失败：' + (err?.message || err), true); }
    finally { button.disabled = false; }
  };
}

async function copyTextToClipboard(text) {
  const str = String(text ?? '');
  try {
    const topWin = getTopWin();
    if (topWin.navigator?.clipboard?.writeText) {
      await topWin.navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}
  try {
    const topDoc = getTopWin().document;
    const ta = topDoc.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    topDoc.body.appendChild(ta);
    try {
      ta.select();
      ta.setSelectionRange(0, str.length);
      return Boolean(topDoc.execCommand('copy'));
    } finally { ta.remove(); }
  } catch {
    return false;
  }
}

function showToast(msg, isError = false, opts = {}) {
  const topDoc = getTopWin().document;
  let el = topDoc.getElementById(TOAST_ID);
  if (!el) {
    el = topDoc.createElement('div');
    el.id = TOAST_ID;
    el.setAttribute('data-tt-mobile-surface', 'free-window');
    (topDoc.documentElement || topDoc.body).appendChild(el);
  }
  el.textContent = String(msg || '');
  const hasClick = typeof opts?.onClick === 'function';
  el.className = `${isError ? 'err ' : ''}${hasClick ? 'clickable ' : ''}show`;
  el.onclick = hasClick
    ? () => {
        el.classList.remove('show', 'clickable');
        el.onclick = null;
        try { opts.onClick(); } catch {}
      }
    : null;
  if (toastTimer) clearTimeout(toastTimer);
  const ms = Number(opts?.duration) || (hasClick ? 6800 : (isError ? 4200 : 2600));
  toastTimer = setTimeout(() => {
    el.classList.remove('show', 'clickable');
    el.onclick = null;
  }, ms);
}

function resolveDarkTheme() {
  if (cfg.ui?.theme === 'dark') return true;
  if (cfg.ui?.theme === 'light') return false;
  try {
    const topWin = getTopWin();
    const bg = topWin.getComputedStyle(topWin.document.body).backgroundColor || '';
    const m = bg.match(/\d+/g);
    if (m && m.length >= 3) {
      const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
      return lum < 128;
    }
    return Boolean(topWin.matchMedia && topWin.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return true;
  }
}

function getViewportMetrics() {
  const topWin = getTopWin();
  const vv = topWin.visualViewport;
  const vw = Math.max(280, Math.floor(vv?.width || topWin.innerWidth || 400));
  const vh = Math.max(220, Math.floor(vv?.height || topWin.innerHeight || 720));
  const offLeft = typeof vv?.offsetLeft === 'number' ? Math.max(0, Math.floor(vv.offsetLeft)) : 0;
  const offTop = typeof vv?.offsetTop === 'number' ? Math.max(0, Math.floor(vv.offsetTop)) : 0;
  return { vw, vh, offLeft, offTop };
}

let insetCache;
function getSafeAreaInsetsPx() {
  try {
    const topWin = getTopWin();
    const topDoc = topWin.document;
    const rootCs = topWin.getComputedStyle?.(topDoc.documentElement) || null;
    const readTtInset = (name) => parseFloat(rootCs?.getPropertyValue?.(name)) || 0;
    const ttTop = readTtInset('--tt-inset-top');
    const ttBottom = readTtInset('--tt-inset-bottom');
    const ttLeft = readTtInset('--tt-inset-left');
    const ttRight = readTtInset('--tt-inset-right');
    const cacheKey = [topDoc.documentElement.clientWidth, topDoc.documentElement.clientHeight, topWin.screen?.orientation?.angle, ttTop, ttBottom, ttLeft, ttRight].join('/');
    if (insetCache?.key === cacheKey) return insetCache.value;
    const probe = topDoc.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);visibility:hidden;pointer-events:none;';
    topDoc.body.appendChild(probe);
    const cs = topWin.getComputedStyle(probe);
    const envTop = parseFloat(cs.paddingTop) || 0;
    const envBottom = parseFloat(cs.paddingBottom) || 0;
    const envLeft = parseFloat(cs.paddingLeft) || 0;
    const envRight = parseFloat(cs.paddingRight) || 0;
    probe.remove();
    // TauriTavern 在部分安卓 WebView 下 env(safe-area-inset-*) 为 0，但宿主会提供 --tt-inset-* 变量；
    // 与悬浮球使用同一口径，统一在安全区源里取最大值，保证主弹窗/钳制/悬浮球一致。
    const value = {
      safeTop: Math.min(64, Math.max(envTop, ttTop)),
      safeBottom: Math.min(48, Math.max(envBottom, ttBottom)),
      safeLeft: Math.max(envLeft, ttLeft),
      safeRight: Math.max(envRight, ttRight),
    };
    insetCache = { key: cacheKey, value };
    return value;
  } catch {
    return { safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0 };
  }
}

function clampRect(rect) {
  const { vw, vh, offLeft, offTop } = getViewportMetrics();
  const { safeTop, safeBottom, safeLeft, safeRight } = getSafeAreaInsetsPx();
  const isShort = vh <= 440;
  const padX = vw >= 900 ? 16 : (isShort ? 4 : 8);
  const padTop = isShort ? Math.max(4, safeTop) : Math.max(8, safeTop + 6);
  const padBottom = isShort ? Math.max(4, safeBottom) : Math.max(8, safeBottom + 6);
  const padL = Math.max(padX, safeLeft);
  const padR = Math.max(padX, safeRight);
  const maxW = Math.max(1, vw - padL - padR);
  const maxH = Math.max(200, vh - padTop - padBottom);
  const minW = Math.min(290, maxW);
  const minH = Math.min(isShort ? 200 : 340, maxH);
  const width = Math.min(maxW, Math.max(minW, Math.round(rect.width)));
  const height = Math.min(maxH, Math.max(minH, Math.round(rect.height)));
  const minLeft = offLeft + padL;
  const maxLeft = offLeft + vw - width - padR;
  const minTop = offTop + padTop;
  const maxTop = offTop + vh - height - padBottom;
  const left = Math.min(Math.max(minLeft, Math.round(rect.left)), Math.max(minLeft, maxLeft));
  const top = Math.min(Math.max(minTop, Math.round(rect.top)), Math.max(minTop, maxTop));
  return { left, top, width, height };
}

function getDefaultModalRect() {
  const { vw, vh, offLeft, offTop } = getViewportMetrics();
  const { safeTop, safeBottom } = getSafeAreaInsetsPx();
  const isDesktop = vw >= 1024;
  const isTablet = vw >= 640 && vw < 1024;
  const isShort = vh <= 440;
  const usableH = Math.max(210, vh - safeTop - safeBottom);
  const width = isDesktop
    ? Math.min(Math.round(vw * 0.78), 1180)
    : (isTablet ? Math.min(Math.round(vw * 0.90), 820) : Math.round(vw * (isShort ? 0.98 : 0.95)));
  const height = isShort
    ? Math.max(200, usableH - 8)
    : (isDesktop ? Math.min(Math.round(usableH * 0.88), 880) : Math.min(Math.round(usableH * 0.92), 840));
  const left = offLeft + Math.round((vw - width) / 2);
  const top = offTop + safeTop + Math.round((usableH - height) / 2);
  return clampRect({ left, top, width, height });
}

function syncModalResponsiveClasses(modal, w, h) {
  if (!modal) return;
  modal.style.setProperty("--ws-window", w + "px");
  modal.style.setProperty("--ws-height", h + "px");
  modal.classList.toggle("ws-slim", w < 376);
  modal.classList.toggle("ws-compact", w < 520);
  modal.classList.toggle('tr-narrow-win', w <= 298);
  modal.classList.toggle('tr-short-win', h <= 440);
  modal.classList.toggle('tr-wide-win', w >= 720 && h >= 460);
}

function applyModalRect(modal, rect, persist = false) {
  const safe = clampRect(rect);
  modal.style.left = `${safe.left}px`;
  modal.style.top = `${safe.top}px`;
  modal.style.width = `${safe.width}px`;
  modal.style.height = `${safe.height}px`;
  syncModalResponsiveClasses(modal, safe.width, safe.height);
  if (persist) {
    cfg = updateConfig((draft) => {
      if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
      draft.ui.modalRect = safe;
    }, { fieldGroup: 'ui' });
  }
}

function syncViewportBox() {
  const topDoc = getTopWin().document;
  const bd = topDoc.getElementById(BACKDROP_ID);
  const md = topDoc.getElementById(MODAL_ID);
  if (!bd || !md) return;
  const { vh, offTop } = getViewportMetrics();
  bd.style.top = `${offTop}px`;
  bd.style.height = `${vh}px`;
  const curRect = cfg.ui?.modalRect || getDefaultModalRect();
  applyModalRect(md, curRect, false);
}

function isNearChatBottom(el, threshold = 96) {
  if (!el) return true;
  try {
    return (el.scrollHeight - el.scrollTop - el.clientHeight) <= threshold;
  } catch {
    return true;
  }
}

const _scrollChatRafIds = new Set();

function scrollChatContainerToBottom(el, force = true) {
  if (!el) return;
  if (!force && !isNearChatBottom(el, 96)) return;
  const go = () => {
    try { el.scrollTop = el.scrollHeight; } catch {}
  };
  // v1.8.15 将首帧 scrollHeight 读取延后至 rAF，避免在 openModal 刚改样式的同一帧触发强制同步回流
  if (typeof requestAnimationFrame === 'function') {
    const outerId = requestAnimationFrame(() => {
      _scrollChatRafIds.delete(outerId);
      go();
      const innerId = requestAnimationFrame(() => {
        _scrollChatRafIds.delete(innerId);
        go();
      });
      _scrollChatRafIds.add(innerId);
    });
    _scrollChatRafIds.add(outerId);
  } else {
    go();
  }
  scheduleWorkbenchTimer(go, 80);
}

function scrollActiveDialogChatToBottom(modal, explicitTab = '') {
  if (!modal) return;
  const tab = explicitTab || modal.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
  if (tab === 'chat') {
    scrollChatContainerToBottom(modal.querySelector('#tr_chat_log'));
  } else if (tab === 'preset') {
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:tab_shown'); } catch {}
    scrollChatContainerToBottom(modal.querySelector('#mkw_ps_chat'));
  } else if (tab === 'diag') {
    if (_diagRefreshPending) {
      _diagRefreshPending = false;
      try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
    }
    scrollChatContainerToBottom(modal.querySelector('#mkw_ad_chat_box'));
  }
}

let _diagMounted = false;
let _diagMountIdleId = null;
let _diagMountTimerId = null;
let _openIdleTimer = null;
let _openIdleRicId = null;
let _openScrollTimer = null;
let _openPerfRafId = null;
let _modalTabSwitchTimer = null;
let _modalDirtyRev = 1;
let _lastModalRefreshSig = '';
const _tabRenderedSig = Object.create(null);

function markModalDirty() {
  _modalDirtyRev++;
  for (const k of Object.keys(_tabRenderedSig)) delete _tabRenderedSig[k];
}

function ensureDiagMounted(modal) {
  if (_diagMounted) return;
  const md = modal || getTopWin()?.document?.getElementById(MODAL_ID);
  if (!md || md.isConnected === false) return;
  const diagMount = md?.querySelector?.('#mkw_diag_mount');
  if (!diagMount || typeof MKW_TabRegistry === 'undefined') return;
  _diagMounted = true;
  try {
    MKW_TabRegistry.mountInto('diag_assistant', diagMount);
  } catch (e) {
    _diagMounted = false;
    console.warn('[MKW] diag_assistant lazy mount err:', e);
  }
}

function pruneWorkbenchMemoryHistory(hist) {
  if (!Array.isArray(hist) || hist.length <= 120) return;
  const keepRawFrom = hist.length - 40;
  for (let i = 0; i < keepRawFrom; i++) {
    if (hist[i] && hist[i].rawReply) hist[i].rawReply = '';
  }
}

function updateStreamBubbleFast(modal, msgIdx, partialText) {
  const box = modal?.querySelector?.('#tr_chat_log');
  if (!box) return false;
  const bubble = box.querySelector(`.tr-msg[data-stream-idx="${msgIdx}"]`);
  if (!bubble) return false;
  const bodyEl = bubble.querySelector('.tr-msg-body');
  if (!bodyEl) return false;
  const shown = typeof stripAiThinkingAndWrappers === 'function'
    ? stripAiThinkingAndWrappers(partialText)
    : String(partialText || '').trim();
  const nearBottom = isNearChatBottom(box, 120);
  bodyEl.textContent = shown;
  if (nearBottom) {
    try { box.scrollTop = box.scrollHeight; } catch {}
  }
  return true;
}

let _lastOpenUpdateCheckAt = 0;
let _toastedUpdateVer = '';

function maybeNotifyOrRecheckUpdateOnOpen() {
  if (typeof MKW_Updater === 'undefined') return;
  try {
    const tw = getTopWin();
    if (tw?.__MKW_TEST_MODE__) return;
    const latest = MKW_Updater.getLatestCheck?.();
    const toastIfNew = (info) => {
      if (!info || !info.ok || !info.hasUpdate || !info.remoteVersion) return;
      if (_toastedUpdateVer === info.remoteVersion) return;
      _toastedUpdateVer = info.remoteVersion;
      try { syncVersionBadgeUI(); } catch {}
      showToast(`发现新版本 v${info.remoteVersion}，点击顶栏版本号可更新`, false, { duration: 4800 });
    };
    if (latest && latest.ok && latest.hasUpdate) {
      toastIfNew(latest);
      return;
    }
    const now = Date.now();
    const fetchFn = tw?.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') return;
    if (now - _lastOpenUpdateCheckAt < 10 * 60 * 1000 && latest && latest.ok) return;
    _lastOpenUpdateCheckAt = now;
    MKW_Updater.checkForUpdate({ force: false, timeoutMs: 4500 })
      .then((res) => {
        if (!res) return;
        try { syncVersionBadgeUI(); } catch {}
        if (res.ok && res.hasUpdate) toastIfNew(res);
      })
      .catch(() => {});
  } catch {}
}

function getLiveShiftSigForTab(tab) {
  if (typeof MKW_Personas === 'undefined' || typeof MKW_Personas.getCurrentShiftSlotKey !== 'function') return '';
  try {
    if (tab === 'chat') return MKW_Personas.getCurrentShiftSlotKey(Date.now(), 'chat');
    if (tab === 'preset') return MKW_Personas.getCurrentShiftSlotKey(Date.now(), 'preset');
    if (tab === 'diag') return MKW_Personas.getCurrentShiftSlotKey(Date.now(), 'diag');
    return MKW_Personas.getCurrentShiftSlotKey(Date.now());
  } catch {
    return '';
  }
}

function getCardModToolsCfg() {
  const def = (typeof DEFAULT_CONFIG !== 'undefined' && DEFAULT_CONFIG.cardModTools) ? DEFAULT_CONFIG.cardModTools : { enabled: false, maxRounds: 4, selected: [] };
  const raw = cfg && cfg.cardModTools && typeof cfg.cardModTools === 'object' ? cfg.cardModTools : {};
  const rec = (typeof MKW_PresetTools !== 'undefined' && Array.isArray(MKW_PresetTools.RECOMMENDED_IDS)) ? MKW_PresetTools.RECOMMENDED_IDS : (Array.isArray(def.selected) ? def.selected : []);
  const maxRaw = Number(raw.maxRounds);
  const maxRounds = Number.isFinite(maxRaw) && maxRaw >= 0 && maxRaw <= 99 ? Math.round(maxRaw) : (Number(def.maxRounds) || 4);
  return {
    enabled: Boolean(raw.enabled),
    maxRounds,
    selected: Array.isArray(raw.selected) ? raw.selected.map(String).filter(Boolean) : rec.slice(),
  };
}

function saveCardModToolsCfg(patchObj = {}) {
  const cur = getCardModToolsCfg();
  const next = {
    enabled: patchObj.enabled !== undefined ? Boolean(patchObj.enabled) : cur.enabled,
    maxRounds: patchObj.maxRounds !== undefined ? Math.max(0, Math.min(99, Math.round(Number(patchObj.maxRounds) || 0))) : cur.maxRounds,
    selected: Array.isArray(patchObj.selected) ? Array.from(new Set(patchObj.selected.map(String).filter(Boolean))) : cur.selected,
  };
  if (typeof updateConfig === 'function') {
    const updated = updateConfig((draft) => { draft.cardModTools = next; }, { fieldGroup: 'preset' });
    if (updated && typeof updated === 'object') cfg = updated;
    else cfg.cardModTools = next;
  } else {
    cfg.cardModTools = next;
    if (typeof saveConfig === 'function') saveConfig(cfg);
  }
  return next;
}

function renderWorkbenchToolsDrawerHtml() {
  const pt = getCardModToolsCfg();
  const catalog = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.getCatalog() : [];
  const selSet = new Set(pt.selected);
  const recList = catalog.filter((t) => t.recommended);
  const optList = catalog.filter((t) => !t.recommended);
  const packs = (typeof MKW_PresetTools !== 'undefined' && MKW_PresetTools.TOOL_PACKS) ? MKW_PresetTools.TOOL_PACKS : {};
  const renderItem = (t) => `
    <label style="display:flex;align-items:flex-start;gap:6px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-card);cursor:pointer;font-size:11.5px;line-height:1.4;">
      <input type="checkbox" class="wb-tool-chk" value="${esc(t.id)}" ${selSet.has(t.id) ? 'checked' : ''} style="margin-top:2px;flex-shrink:0;" />
      <span style="flex:1;min-width:0;">
        <strong>${esc(t.label)}</strong> <span class="tr-muted" style="font-size:10px;">(${esc(t.id)})</span>
        <div class="tr-muted" style="font-size:10.5px;">${esc(t.desc)}</div>
      </span>
    </label>`;
  return `
    <div id="tr_wb_tools_drawer" style="padding:8px 9px;border-radius:10px;border:1px solid ${pt.enabled ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:var(--tr-bg);display:flex;flex-direction:column;gap:7px;max-height:300px;overflow-y:auto;flex-shrink:0;margin:4px 0 6px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:6px;">
          <strong style="font-size:12px;">🔧 策划专属「注入工具」</strong>
          <span class="tr-pill ${pt.enabled ? 'ok' : ''}" style="font-size:10px;padding:1px 6px;">${pt.enabled ? '已开启' : '默认关闭'}</span>
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <button type="button" class="tr-btn xs ${pt.enabled ? 'warn' : ''}" id="tr_wb_tools_toggle_btn" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;white-space:nowrap;">${pt.enabled ? '关闭工具' : '开启工具'}</button>
          <button type="button" class="tr-btn xs sec" id="tr_wb_tools_close_btn" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;white-space:nowrap;">收起</button>
        </div>
      </div>
      <div class="tr-muted" style="font-size:10.5px;line-height:1.45;">仅「策划」页签生效，与统筹工具开关、勾选、轮数完全独立；所有工具均为纯只读或内存预演，绝不直接改写酒馆；若接口不支持工具调用会自动降级单轮。</div>
      ${wbToolConfirmStep === 1 ? `
      <div id="tr_wb_tools_cfm1" style="padding:8px 10px;border-radius:8px;border:1.5px solid #dc2626;background:rgba(220,38,38,0.08);color:#b91c1c;font-size:11.5px;line-height:1.55;">
        <div style="font-weight:800;margin-bottom:4px;">⚠️ 风险提醒（第 1/2 次确认）</div>
        <div>开启「策划注入工具」后，AI 在单次对话中可能<strong>自动连续发起多轮 API 请求</strong>。请先确认：</div>
        <div>1. 你的 API 配置正确，且当前模型支持 OpenAI Function Calling；</div>
        <div>2. 你已充分了解接口服务商的<strong>速率限制（RPM/TPM）、按次/按量计费规则与多轮耗时</strong>。</div>
        <div style="display:flex;gap:6px;margin-top:7px;justify-content:flex-end;">
          <button type="button" class="tr-btn xs sec" id="tr_wb_tools_cfm_cancel" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;">取消</button>
          <button type="button" class="tr-btn xs warn" id="tr_wb_tools_cfm1_next" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;background:#dc2626;color:#fff;border-color:#dc2626;">我已知晓，进入二次确认</button>
        </div>
      </div>` : ''}
      ${wbToolConfirmStep === 2 ? `
      <div id="tr_wb_tools_cfm2" style="padding:8px 10px;border-radius:8px;border:1.5px solid #dc2626;background:rgba(220,38,38,0.12);color:#991b1b;font-size:11.5px;line-height:1.55;">
        <div style="font-weight:800;margin-bottom:4px;">🚨 最终确认（第 2/2 次确认）</div>
        <div>再次确认开启「策划注入工具」吗？开启后仅策划页签生效，与统筹配置互不影响，运行中可随时点击「停止」中止后续调用。</div>
        <div style="display:flex;gap:6px;margin-top:7px;justify-content:flex-end;">
          <button type="button" class="tr-btn xs sec" id="tr_wb_tools_cfm_cancel" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;">取消</button>
          <button type="button" class="tr-btn xs warn" id="tr_wb_tools_cfm2_ok" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;background:#b91c1c;color:#fff;border-color:#b91c1c;">确认开启注入工具</button>
        </div>
      </div>` : ''}
      <div style="display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:8px;border:1px solid var(--tr-bd);background:var(--tr-card);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:11px;line-height:1.3;">
          <span style="font-size:11px;font-weight:600;">最多自动调用轮数</span>
          <span class="tr-muted" style="font-size:11px;">${pt.maxRounds === 0 ? '当前：不限制' : `当前：${pt.maxRounds} 轮（共 ≤ ${pt.maxRounds + 1} 次请求）`}</span>
        </div>
        <div class="wb-rounds-bar" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
          <button type="button" class="tr-btn xs ${pt.maxRounds === 2 ? '' : 'sec'} wb-round-preset" data-rounds="2" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;">2 轮</button>
          <button type="button" class="tr-btn xs ${pt.maxRounds === 4 ? '' : 'sec'} wb-round-preset" data-rounds="4" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;">4 轮</button>
          <button type="button" class="tr-btn xs ${pt.maxRounds === 0 ? '' : 'sec'} wb-round-preset" data-rounds="0" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;">不限制</button>
          <input type="number" id="tr_wb_tools_custom_rounds" class="tr-input" min="1" max="99" step="1" placeholder="轮" value="${pt.maxRounds > 0 && pt.maxRounds !== 2 && pt.maxRounds !== 4 ? pt.maxRounds : ''}" style="width:42px;height:24px;min-height:24px;padding:0 4px;font-size:11px;text-align:center;box-sizing:border-box;" />
          <button type="button" class="tr-btn xs sec" id="tr_wb_tools_custom_apply" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;">设轮数</button>
        </div>
      </div>
      ${pt.maxRounds === 0 ? '<div style="font-size:10.5px;color:#dc2626;font-weight:600;">⚠️ 当前已选「不限制」轮数：请留意接口速率限制与费用，调用时可随时点「停止」中止。</div>' : ''}
      <div style="display:flex;flex-direction:column;gap:4px;">
        <span class="tr-muted" style="font-size:10.5px;font-weight:600;">快捷套餐</span>
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;">
          ${Object.entries(packs).map(([pk, pv]) => `<button type="button" class="tr-btn xs sec wb-tool-pack" data-pack="${esc(pk)}" style="height:26px;min-height:26px;font-size:11px;">${esc(pv.label || pk)}</button>`).join('')}
          <button type="button" class="tr-btn xs sec wb-tool-pack" data-pack="all" style="height:26px;min-height:26px;font-size:11px;">全选(${catalog.length})</button>
          <button type="button" class="tr-btn xs sec" id="tr_wb_tools_reset_rec" style="height:26px;min-height:26px;font-size:11px;">恢复推荐</button>
        </div>
      </div>
      <details class="wb-tools-fold" data-fold-key="tools_rec" ${wbToolsDrawerFoldState.tools_rec !== false ? 'open' : ''} style="border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);padding:5px 7px;">
        <summary style="cursor:pointer;font-size:11.5px;font-weight:700;user-select:none;">⭐ 推荐默认 ${recList.length} 件套（已选 ${pt.selected.length}/${catalog.length}）</summary>
        <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">${recList.map(renderItem).join('')}</div>
      </details>
      <details class="wb-tools-fold" data-fold-key="tools_opt" ${wbToolsDrawerFoldState.tools_opt ? 'open' : ''} style="border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);padding:5px 7px;">
        <summary style="cursor:pointer;font-size:11.5px;font-weight:700;user-select:none;">🧰 扩展工具箱 ${optList.length} 件套</summary>
        <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">${optList.map(renderItem).join('')}</div>
      </details>
    </div>`;
}

function refreshWorkbenchToolsDrawerInPlace(modal) {
  const host = modal?.querySelector?.('#tr_wb_tools_drawer_host');
  if (!host) return;
  host.innerHTML = renderWorkbenchToolsDrawerHtml();
  host.style.display = 'block';
  bindWorkbenchToolDrawerEvents(modal);
  const btn = modal.querySelector('#tr_wb_tools_btn');
  if (btn) {
    const pt = getCardModToolsCfg();
    btn.textContent = pt.enabled ? `🔧 工具(${pt.selected.length})` : '🔧 工具';
  }
}

function bindWorkbenchToolDrawerEvents(modal) {
  const host = modal?.querySelector?.('#tr_wb_tools_drawer_host');
  if (!host) return;
  const scope = host;
  scope.querySelector('#tr_wb_tools_close_btn')?.addEventListener('click', () => {
    wbToolsDrawerOpen = false;
    wbToolConfirmStep = 0;
    host.style.display = 'none';
  });
  scope.querySelector('#tr_wb_tools_toggle_btn')?.addEventListener('click', () => {
    const pt = getCardModToolsCfg();
    if (pt.enabled) {
      saveCardModToolsCfg({ enabled: false });
      wbToolConfirmStep = 0;
      showToast('已关闭策划「注入工具」（恢复单次请求）');
      refreshWorkbenchToolsDrawerInPlace(modal);
    } else {
      wbToolConfirmStep = 1;
      refreshWorkbenchToolsDrawerInPlace(modal);
    }
  });
  scope.querySelector('#tr_wb_tools_cfm_cancel')?.addEventListener('click', () => { wbToolConfirmStep = 0; refreshWorkbenchToolsDrawerInPlace(modal); });
  scope.querySelector('#tr_wb_tools_cfm1_next')?.addEventListener('click', () => { wbToolConfirmStep = 2; refreshWorkbenchToolsDrawerInPlace(modal); });
  scope.querySelector('#tr_wb_tools_cfm2_ok')?.addEventListener('click', () => {
    saveCardModToolsCfg({ enabled: true });
    wbToolConfirmStep = 0;
    showToast('🔧 已开启策划「注入工具」（仅策划页签生效，与统筹独立，可随时点停止）');
    refreshWorkbenchToolsDrawerInPlace(modal);
  });
  scope.querySelectorAll('.wb-round-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Math.max(0, Math.round(Number(btn.dataset.rounds) || 0));
      saveCardModToolsCfg({ maxRounds: val });
      showToast(val === 0 ? '已设置策划工具最大轮数：不限制' : `已设置策划工具最多自动调用 ${val} 轮（共 ≤ ${val + 1} 次请求）`);
      refreshWorkbenchToolsDrawerInPlace(modal);
    });
  });
  const applyCustomRounds = () => {
    const inp = scope.querySelector('#tr_wb_tools_custom_rounds');
    const raw = Number(inp?.value);
    if (!Number.isFinite(raw) || raw < 1) { showToast('请输入 1~99 之间的正整数轮数', true); return; }
    const val = Math.min(99, Math.max(1, Math.round(raw)));
    saveCardModToolsCfg({ maxRounds: val });
    showToast(`已自定义策划工具最多自动调用 ${val} 轮（共 ≤ ${val + 1} 次请求）`);
    refreshWorkbenchToolsDrawerInPlace(modal);
  };
  scope.querySelector('#tr_wb_tools_custom_apply')?.addEventListener('click', applyCustomRounds);
  scope.querySelector('#tr_wb_tools_custom_rounds')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyCustomRounds(); } });
  scope.querySelector('#tr_wb_tools_reset_rec')?.addEventListener('click', () => {
    const rec = typeof MKW_PresetTools !== 'undefined' ? [...MKW_PresetTools.RECOMMENDED_IDS] : [];
    saveCardModToolsCfg({ selected: rec });
    showToast(`已恢复策划推荐默认 ${rec.length} 件套工具`);
    refreshWorkbenchToolsDrawerInPlace(modal);
  });
  scope.querySelectorAll('.wb-tool-pack').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pk = String(btn.dataset.pack || '');
      if (pk === 'all') {
        const allIds = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.CATALOG.map((t) => t.id) : [];
        saveCardModToolsCfg({ selected: allIds });
        showToast(`已全选全部 ${allIds.length} 个策划只读工具`);
        refreshWorkbenchToolsDrawerInPlace(modal);
        return;
      }
      const packObj = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.TOOL_PACKS?.[pk] : null;
      if (packObj && Array.isArray(packObj.ids)) {
        saveCardModToolsCfg({ selected: [...packObj.ids] });
        showToast(`已切换至「${packObj.label}」套餐（${packObj.ids.length} 个工具）`);
        refreshWorkbenchToolsDrawerInPlace(modal);
      }
    });
  });
  scope.querySelectorAll('.wb-tools-fold').forEach((det) => {
    det.addEventListener('toggle', () => { const fk = String(det.dataset.foldKey || ''); if (fk) wbToolsDrawerFoldState[fk] = Boolean(det.open); });
  });
  scope.querySelectorAll('.wb-tool-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      const cur = new Set(getCardModToolsCfg().selected);
      if (chk.checked) cur.add(chk.value); else cur.delete(chk.value);
      saveCardModToolsCfg({ selected: Array.from(cur) });
      refreshWorkbenchToolsDrawerInPlace(modal);
    });
  });
}

function bindWorkbenchToolsEvents(modal) {
  const btn = modal.querySelector('#tr_wb_tools_btn');
  btn?.addEventListener('click', () => {
    wbToolsDrawerOpen = !wbToolsDrawerOpen;
    if (wbToolsDrawerOpen) refreshWorkbenchToolsDrawerInPlace(modal);
    else {
      const host = modal.querySelector('#tr_wb_tools_drawer_host');
      if (host) host.style.display = 'none';
    }
  });
  const pt = getCardModToolsCfg();
  if (btn) btn.textContent = pt.enabled ? `🔧 工具(${pt.selected.length})` : '🔧 工具';
  try { bindWorkbenchRefsEvents(modal); } catch {}
}
let wbRefsDrawerOpen = false;
let wbLastOpenedTab = 'lore';

function getPlannerRefCardKey() {
  try {
    if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getCardKey === 'function') return MKW_FileLibrary.getCardKey();
    if (typeof getCurrentCharacterKeyFast === 'function') return String(getCurrentCharacterKeyFast() || '__global__');
  } catch {}
  return '__global__';
}

function _estWbBasketFileTok(f) {
  const body = String(f?.content || '');
  if (typeof estimateAttachmentTokens === 'function') return estimateAttachmentTokens(body);
  if (typeof estimateTokens === 'function') return estimateTokens(body);
  return Math.ceil(body.length / 2);
}

function _fmtWbBasketTok(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return '~' + (v / 10000).toFixed(1) + '万';
  if (v >= 1000) return '~' + (v / 1000).toFixed(1) + 'k';
  return '~' + v;
}

function renderWorkbenchRefsDrawerHtml() {
  const lib = (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getCached === 'function') ? MKW_FileLibrary.getCached() : [];
  const cardKey = getPlannerRefCardKey();
  const basketList = (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getPlannerBasket === 'function')
    ? MKW_FileLibrary.getPlannerBasket(cardKey)
    : [];
  const basketIdSet = new Set(basketList.map((b) => b.id));
  const sharedExtra = lib.filter((f) => f && f.name && !basketIdSet.has(f.id));
  const activeFiles = basketList.filter((b) => b.enabled !== false);
  const activeCnt = activeFiles.length;
  const activeTok = activeFiles.reduce((acc, f) => acc + _estWbBasketFileTok(f), 0);
  const btnStyle = 'height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;';
  const basketRows = basketList.length > 0
    ? basketList.map((bf) => {
      const isOn = bf.enabled !== false;
      const tokStr = _fmtWbBasketTok(_estWbBasketFileTok(bf));
      return `
      <div style="display:flex;align-items:center;gap:6px;padding:5px 7px;border-radius:8px;border:1px solid var(--tr-bd);background:var(--tr-card);${isOn ? '' : 'opacity:0.6;'}">
        <input type="checkbox" class="wb-ref-chk" data-bid="${esc(bf.id)}" value="${esc(bf.id)}" ${isOn ? 'checked' : ''} style="margin:0;flex-shrink:0;cursor:pointer;" />
        <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;${isOn ? 'font-weight:600;' : 'text-decoration:line-through;'}">📎 ${esc(bf.name)}</div>
        <span class="tr-muted" style="font-size:10.5px;flex-shrink:0;white-space:nowrap;">${isOn ? tokStr : '已休眠'}</span>
        <button type="button" class="tr-btn xs sec wb-ref-del" data-bid="${esc(bf.id)}" title="仅从策划文件篮取消引用（共享库保留，不影响统筹）" style="padding:1px 6px;font-size:10.5px;flex-shrink:0;">×</button>
        <button type="button" class="tr-btn xs sec wb-ref-purge" data-fid="${esc(bf.id)}" data-fname="${esc(bf.name)}" title="从共享文件库永久删除该文件（统筹与策划同步移除）" style="padding:1px 5px;font-size:10.5px;flex-shrink:0;color:var(--tr-err,#dc2626);">🗑️</button>
      </div>`;
    }).join('')
    : '<div class="tr-muted" style="font-size:11.5px;padding:6px 2px;">文件篮为空，点击「+ 上传文件」或从下方共享库引用任意文件。</div>';
  return `
    <div id="tr_wb_refs_drawer" style="padding:8px;border-radius:10px;border:1px solid var(--tr-bd);background:var(--tr-bg);display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto;-webkit-overflow-scrolling:touch;flex-shrink:0;margin:4px 0 6px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
        <strong style="font-size:12px;">📎 文件篮（已启用 ${activeCnt}/${basketList.length} · ${_fmtWbBasketTok(activeTok)}）</strong>
        <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
          <label class="tr-btn xs" style="${btnStyle}margin:0;cursor:pointer;">+ 上传文件<input type="file" id="tr_wb_refs_file" multiple accept=".json,.txt,.md,.yaml,.yml,.js,.ts,.css,.html,.htm,.xml,.csv,.py,.jsonl,text/*,application/json" style="display:none;" /></label>
          ${basketList.length > 0 && activeCnt < basketList.length ? `<button type="button" class="tr-btn xs sec" id="tr_wb_refs_select_all" style="${btnStyle}">全选</button>` : ''}
          ${activeCnt > 0 ? `<button type="button" class="tr-btn xs sec" id="tr_wb_refs_mute_all" style="${btnStyle}">全部休眠</button>` : ''}
          ${basketList.length > 0 ? `<button type="button" class="tr-btn xs sec" id="tr_wb_refs_clear_all" style="${btnStyle}">全部取消引用</button>` : ''}
          <button type="button" class="tr-btn xs sec" id="tr_wb_refs_close_btn" style="${btnStyle}">收起</button>
        </div>
      </div>
      <div class="tr-muted" style="font-size:10.5px;line-height:1.4;">上传内容进入共享文件库；× 仅取消策划本卡引用（不影响统筹），🗑️ 从共享库永久删除（单文件上限 25MB）。共享库共 ${lib.length} 份。</div>
      <div id="tr_wb_refs_list" style="display:flex;flex-direction:column;gap:4px;">${basketRows}</div>
      ${sharedExtra.length > 0 ? `
      <div style="border-top:1px dashed var(--tr-bd);padding-top:5px;display:flex;flex-direction:column;gap:4px;">
        <div class="tr-muted" style="font-size:10.5px;font-weight:600;">共享库中其他文件（${sharedExtra.length} 份，可引用到策划文件篮）</div>
        ${sharedExtra.slice(0, 30).map((f) => `
          <div style="display:flex;align-items:center;gap:6px;padding:4px 7px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);">
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;">📎 ${esc(f.name)}</span>
            <button type="button" class="tr-btn xs sec wb-ref-shared-add" data-fid="${esc(f.id)}" style="padding:1px 6px;font-size:10.5px;flex-shrink:0;">引用</button>
            <button type="button" class="tr-btn xs sec wb-ref-purge" data-fid="${esc(f.id)}" data-fname="${esc(f.name)}" title="从共享文件库永久删除该文件（统筹与策划同步移除）" style="padding:1px 5px;font-size:10.5px;flex-shrink:0;color:var(--tr-err,#dc2626);">🗑️</button>
          </div>`).join('')}
      </div>` : ''}
    </div>`;
}

async function refreshWorkbenchRefsDrawer(modal) {
  const host = modal?.querySelector?.('#tr_wb_refs_drawer_host');
  if (!host) return;
  if (!wbRefsDrawerOpen) { host.style.display = 'none'; return; }
  try { if (typeof MKW_FileLibrary !== 'undefined') await MKW_FileLibrary.loadLibrary(false); } catch {}
  host.innerHTML = renderWorkbenchRefsDrawerHtml();
  host.style.display = 'block';
  const syncAfterChange = async () => {
    try { updateWbBudgetBadge(modal); } catch {}
    await refreshWorkbenchRefsDrawer(modal);
    try { renderWorkbenchTechAssets(modal); } catch {}
    try { syncWorkbenchShellSummary(modal); } catch {}
    try { updateWbBudgetBadge(modal); } catch {}
  };
  host.querySelector('#tr_wb_refs_close_btn')?.addEventListener('click', () => {
    wbRefsDrawerOpen = false;
    host.style.display = 'none';
    try { syncWorkbenchShellSummary(modal); } catch {}
  });
  host.querySelector('#tr_wb_refs_select_all')?.addEventListener('click', async () => {
    const cardKey = getPlannerRefCardKey();
    MKW_FileLibrary.setPlannerBasketAllEnabled(cardKey, true);
    await syncAfterChange();
    showToast('已全选启用策划文件篮全部文件（不影响统筹）', false);
  });
  host.querySelector('#tr_wb_refs_mute_all')?.addEventListener('click', async () => {
    const cardKey = getPlannerRefCardKey();
    MKW_FileLibrary.setPlannerBasketAllEnabled(cardKey, false);
    await syncAfterChange();
    showToast('策划文件篮已全部休眠（0 Token，不影响统筹）', false);
  });
  host.querySelector('#tr_wb_refs_clear_all')?.addEventListener('click', async () => {
    const cardKey = getPlannerRefCardKey();
    const curList = MKW_FileLibrary.getPlannerBasket(cardKey);
    if (curList.length === 0) return;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const ok = typeof topWin?.confirm === 'function'
      ? topWin.confirm(`确定取消策划文件篮里的全部 ${curList.length} 个引用吗？
共享文件库内容会保留，之后可从共享库重新引用，也不影响统筹。`)
      : true;
    if (!ok) return;
    MKW_FileLibrary.clearPlannerBasket(cardKey);
    await syncAfterChange();
    showToast('已取消策划文件篮全部引用（共享文件库保留内容，不影响统筹）', false);
  });
  host.querySelectorAll('.wb-ref-chk').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const cardKey = getPlannerRefCardKey();
      MKW_FileLibrary.togglePlannerBasketEnabled(cardKey, chk.value, chk.checked);
      await syncAfterChange();
      showToast(chk.checked ? '已启用该文件（仅策划本卡生效，不影响统筹）' : '已休眠该文件（仅策划本卡生效，不影响统筹）', false);
    });
  });
  host.querySelectorAll('.wb-ref-del').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cardKey = getPlannerRefCardKey();
      const target = MKW_FileLibrary.getPlannerBasket(cardKey).find((x) => x.id === btn.dataset.bid);
      if (!target) return;
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const ok = typeof topWin?.confirm === 'function'
        ? topWin.confirm(`确定从策划文件篮取消引用「${target.name}」吗？
共享文件库会保留该文件，不会删除内容，也不影响统筹。`)
        : true;
      if (!ok) return;
      MKW_FileLibrary.removePlannerBasketRef(cardKey, target.id);
      await syncAfterChange();
      showToast('已从策划文件篮取消引用「' + target.name + '」（共享库保留内容）', false);
    });
  });
  host.querySelectorAll('.wb-ref-purge').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fid = btn.dataset.fid || '';
      const fname = btn.dataset.fname || '';
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const ok = typeof topWin?.confirm === 'function'
        ? topWin.confirm(`确定永久删除「${fname}」吗？\n将从共享文件库彻底移除，统筹与策划都会同步移除且无法恢复。`)
        : true;
      if (!ok) return;
      if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.deleteFile === 'function') {
        await MKW_FileLibrary.deleteFile(fid, fname);
      }
      await syncAfterChange();
      showToast('已永久删除「' + fname + '」', false);
    });
  });
  host.querySelectorAll('.wb-ref-shared-add').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cardKey = getPlannerRefCardKey();
      const f = MKW_FileLibrary.getById(btn.dataset.fid);
      if (!f) return;
      MKW_FileLibrary.addPlannerBasketRef(cardKey, f.id, true);
      await syncAfterChange();
      showToast('已从共享库引用「' + f.name + '」到策划文件篮（不影响统筹）', false);
    });
  });
  host.querySelector('#tr_wb_refs_file')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const inputs = [];
    const basketMaxBytes = typeof ATT_BASKET_TOTAL_MAX_BYTES === 'number' ? ATT_BASKET_TOTAL_MAX_BYTES : 50 * 1024 * 1024;
    const existingLib = (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getCached === 'function') ? (MKW_FileLibrary.getCached() || []) : [];
    const fileBytes = (x) => Number(x?.bytes) > 0 ? Number(x.bytes) : (Number(x?.size) > 0 ? Number(x.size) : String(x?.content || '').length);
    for (const f of files) {
      const singleMaxBytes = typeof ATT_SINGLE_FILE_MAX_BYTES === 'number' ? ATT_SINGLE_FILE_MAX_BYTES : 25 * 1024 * 1024;
      if (f.size > singleMaxBytes) { showToast('文件「' + f.name + '」超过 ' + Math.round(singleMaxBytes / 1024 / 1024) + 'MB 上限，已跳过', true); continue; }
      const usedBytes = existingLib.filter((x) => x && x.name !== f.name).reduce((acc, x) => acc + fileBytes(x), 0)
        + inputs.filter((x) => x.name !== f.name).reduce((acc, x) => acc + fileBytes(x), 0);
      if (usedBytes + f.size > basketMaxBytes) {
        showToast('共享文件库总容量已达 ' + Math.round(basketMaxBytes / 1024 / 1024) + 'MB 上限，已跳过「' + f.name + '」', true);
        continue;
      }
      try { inputs.push({ name: f.name, content: await f.text(), bytes: f.size, enabled: true }); } catch {}
    }
    if (inputs.length === 0) return;
    try {
      await MKW_FileLibrary.addFilesToRefs(getPlannerRefCardKey(), inputs);
      await syncAfterChange();
      showToast('已上传 ' + inputs.length + ' 个文件并在策划文件篮启用（不影响统筹）', false);
    } catch (err) { showToast('上传文件失败：' + (err?.message || err), true); }
  });
}

function getPlannerTechSelection(cardKey) {
  try {
    const raw = getTopWin()?.localStorage?.getItem('mkw_planner_tech_sel_v1::' + String(cardKey || '__global__'));
    const obj = raw ? JSON.parse(raw) : {};
    return {
      preset: Array.isArray(obj.preset) ? obj.preset.map(String) : [],
      regex: Array.isArray(obj.regex) ? obj.regex.map(String) : [],
      scripts: Array.isArray(obj.scripts) ? obj.scripts.map(String) : [],
    };
  } catch { return { preset: [], regex: [], scripts: [] }; }
}
function savePlannerTechSelection(cardKey, sel) {
  try {
    getTopWin()?.localStorage?.setItem(
      'mkw_planner_tech_sel_v1::' + String(cardKey || '__global__'),
      JSON.stringify({
        preset: Array.isArray(sel?.preset) ? sel.preset : [],
        regex: Array.isArray(sel?.regex) ? sel.regex : [],
        scripts: Array.isArray(sel?.scripts) ? sel.scripts : [],
      })
    );
  } catch {}
}
let wbTechCategory = 'preset';
let wbTechSearchQuery = '';

function renderWorkbenchTechAssets(modal) {
  const el = modal?.querySelector?.('#tr_wb_tech_assets_body');
  if (!el) return;
  const summaryEl = modal?.querySelector?.('#tr_wb_tech_summary');
  try {
    const cardKey = getPlannerRefCardKey();
    const sel = getPlannerTechSelection(cardKey);
    const oai = getSTContext()?.chatCompletionSettings || getTopWin()?.oai_settings || null;
    const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
    const orderEnabledMap = new Map();
    try {
      const po = Array.isArray(oai?.prompt_order) ? oai.prompt_order : [];
      const activePo = po.find((x) => x && Number(x.character_id) === 100001) || po[po.length - 1];
      if (activePo && Array.isArray(activePo.order)) {
        for (const row of activePo.order) {
          if (row && row.identifier != null) orderEnabledMap.set(String(row.identifier), row.enabled !== false);
        }
      }
    } catch {}
    const presetItems = prompts
      .filter((p) => p && (p.name || p.identifier))
      .map((p, i) => {
        const id = String(p.identifier || p.id || ('pm_' + i));
        const enabled = orderEnabledMap.has(id) ? orderEnabledMap.get(id) : (p.enabled !== false);
        return {
          id,
          name: String(p.name || p.identifier || '未命名条目'),
          enabled: Boolean(enabled),
          size: String(p.content || '').length,
        };
      });
    const info = typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : null;
    const rxRaw = (info && info.available && Array.isArray(info.regexScripts)) ? info.regexScripts : [];
    const scRaw = (info && info.available)
      ? (Array.isArray(info.rawSnapshot?.tavern_helper?.scripts) ? info.rawSnapshot.tavern_helper.scripts : (Array.isArray(info.rawSnapshot?.tavern_helper) ? info.rawSnapshot.tavern_helper : []))
      : [];
    const regexItems = rxRaw.map((r, i) => {
      const id = String(r.id || r.scriptName || ('rx_' + i));
      return { id, name: String(r.scriptName || r.id || '未命名正则'), enabled: !r.disabled, size: String(r.replaceString || '').length };
    });
    const scriptItems = scRaw.map((s, i) => {
      const id = String(s.id || s.name || ('sc_' + i));
      return { id, name: String(s.name || s.id || '未命名脚本'), enabled: s.enabled !== false, size: String(s.content || '').length };
    });

    const selPr = new Set(Array.isArray(sel.preset) ? sel.preset : []);
    const selRx = new Set(Array.isArray(sel.regex) ? sel.regex : []);
    const selSc = new Set(Array.isArray(sel.scripts) ? sel.scripts : []);
    const selectedTotal = presetItems.filter((x) => selPr.has(x.id)).length
      + regexItems.filter((x) => selRx.has(x.id)).length
      + scriptItems.filter((x) => selSc.has(x.id)).length;

    const cat = ['preset', 'regex', 'script'].includes(wbTechCategory) ? wbTechCategory : 'preset';
    const catItems = cat === 'preset' ? presetItems : (cat === 'regex' ? regexItems : scriptItems);
    const catSelSet = cat === 'preset' ? selPr : (cat === 'regex' ? selRx : selSc);
    const catSelected = catItems.filter((x) => catSelSet.has(x.id)).length;
    const catLabel = cat === 'preset' ? ('当前预设（' + presetItems.length + '）') : (cat === 'regex' ? ('角色卡局部正则（' + regexItems.length + '）') : ('角色卡局部脚本（' + scriptItems.length + '）'));
    if (summaryEl) summaryEl.textContent = selectedTotal > 0 ? ('已选 ' + selectedTotal + ' 项') : catLabel;

    const kw = String(wbTechSearchQuery || '').trim().toLowerCase();
    const visibleItems = kw ? catItems.filter((it) => it.name.toLowerCase().includes(kw) || it.id.toLowerCase().includes(kw)) : catItems;
    const ico = cat === 'preset' ? '📑' : (cat === 'regex' ? '🧩' : '📜');
    const emptyMsg = cat === 'preset'
      ? (kw ? '没有匹配的预设条目。' : '当前未读取到预设条目。')
      : (cat === 'regex' ? (kw ? '没有匹配的局部正则。' : '当前角色卡没有局部正则。') : (kw ? '没有匹配的局部脚本。' : '当前角色卡没有局部脚本。'));

    const rows = visibleItems.length > 0
      ? visibleItems.map((it) => '<label class="mkw-tech-row">'
          + '<input type="checkbox" class="wb-tech-chk" data-kind="' + cat + '" data-tid="' + esc(it.id) + '" ' + (catSelSet.has(it.id) ? 'checked' : '') + ' />'
          + '<span class="mkw-tech-ico">' + ico + '</span>'
          + '<span class="mkw-tech-name" title="' + esc(it.name) + '">' + esc(it.name) + '</span>'
          + '<span class="mkw-tech-meta"><span class="mkw-tech-pill ' + (it.enabled ? 'is-on' : 'is-off') + '">' + (it.enabled ? '启用' : '停用') + '</span><span class="mkw-tech-size">' + it.size + '字</span></span>'
          + '</label>').join('')
      : '<div class="mkw-tech-empty">' + emptyMsg + '</div>';

    const showSearch = catItems.length > 6 || kw.length > 0;
    const searchHtml = showSearch
      ? '<div style="display:flex;align-items:center;gap:4px;"><input type="text" id="tr_wb_tech_q" class="tr-input" value="' + esc(wbTechSearchQuery) + '" placeholder="筛选' + (cat === 'preset' ? '预设条目' : (cat === 'regex' ? '局部正则' : '局部脚本')) + '名称…" style="flex:1;min-width:0;height:24px;min-height:24px;padding:0 7px;font-size:11px;box-sizing:border-box;" /></div>'
      : '';

    el.innerHTML = '<div class="mkw-tech-toolbar">'
      + '<div class="mkw-tech-seg" role="tablist" aria-label="技术资产分类">'
      + '<button type="button" class="mkw-tech-seg-btn' + (cat === 'preset' ? ' active' : '') + '" data-tech-cat="preset">预设(' + presetItems.length + ')</button>'
      + '<button type="button" class="mkw-tech-seg-btn' + (cat === 'regex' ? ' active' : '') + '" data-tech-cat="regex">局部正则(' + regexItems.length + ')</button>'
      + '<button type="button" class="mkw-tech-seg-btn' + (cat === 'script' ? ' active' : '') + '" data-tech-cat="script">局部脚本(' + scriptItems.length + ')</button>'
      + '</div>'
      + '<div class="mkw-tech-ops">'
      + '<span id="tr_wb_tech_count" class="mkw-tech-count">已选 ' + catSelected + '/' + catItems.length + '</span>'
      + '<button type="button" class="mkw-tech-op-link mkw-tech-all" data-act="all">全选</button>'
      + '<button type="button" class="mkw-tech-op-link mkw-tech-all" data-act="enabled">仅选启用</button>'
      + '<button type="button" class="mkw-tech-op-link mkw-tech-all" data-act="clear">清空</button>'
      + '</div>'
      + '</div>'
      + searchHtml
      + '<div class="mkw-tech-list" id="tr_wb_tech_list">' + rows + '</div>'
      + '<div class="mkw-tech-footer">预设条目、局部正则与局部脚本均默认不选；勾选后仅把所选全文带入本轮上下文，全选前请留意 Token 消耗；写入仍需预览确认/禁删。</div>';

    el.querySelectorAll('.mkw-tech-seg-btn').forEach((segBtn) => {
      segBtn.addEventListener('click', () => {
        wbTechCategory = String(segBtn.getAttribute('data-tech-cat') || 'preset');
        wbTechSearchQuery = '';
        renderWorkbenchTechAssets(modal);
      });
    });

    const qInput = el.querySelector('#tr_wb_tech_q');
    qInput?.addEventListener('input', (e) => {
      wbTechSearchQuery = String(e.target?.value || '');
      const pos = typeof e.target?.selectionStart === 'number' ? e.target.selectionStart : wbTechSearchQuery.length;
      renderWorkbenchTechAssets(modal);
      const nextQ = el.querySelector('#tr_wb_tech_q');
      if (nextQ) {
        nextQ.focus();
        try { nextQ.setSelectionRange(pos, pos); } catch {}
      }
    });

    el.querySelectorAll('.mkw-tech-all').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = String(btn.getAttribute('data-act') || '');
        const cur = getPlannerTechSelection(cardKey);
        const prop = cat === 'preset' ? 'preset' : (cat === 'script' ? 'scripts' : 'regex');
        const targetItems = kw ? visibleItems : catItems;
        const allIds = targetItems.map((x) => x.id);
        const enabledIds = targetItems.filter((x) => x.enabled).map((x) => x.id);
        const prev = new Set(Array.isArray(cur[prop]) ? cur[prop] : []);
        if (act === 'all') allIds.forEach((id) => prev.add(id));
        else if (act === 'enabled') { allIds.forEach((id) => prev.delete(id)); enabledIds.forEach((id) => prev.add(id)); }
        else if (act === 'clear') allIds.forEach((id) => prev.delete(id));
        cur[prop] = Array.from(prev);
        savePlannerTechSelection(cardKey, cur);
        renderWorkbenchTechAssets(modal);
        try { updateWbBudgetBadge(modal); } catch {}
      });
    });

    el.querySelectorAll('.wb-tech-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const cur = getPlannerTechSelection(cardKey);
        const kind = String(chk.getAttribute('data-kind') || '');
        const tid = String(chk.getAttribute('data-tid') || '');
        const prop = kind === 'preset' ? 'preset' : (kind === 'script' ? 'scripts' : 'regex');
        const set = new Set(cur[prop] || []);
        if (chk.checked) set.add(tid); else set.delete(tid);
        cur[prop] = Array.from(set);
        savePlannerTechSelection(cardKey, cur);
        const listEl = el.querySelector('#tr_wb_tech_list');
        const st = listEl ? listEl.scrollTop : 0;
        renderWorkbenchTechAssets(modal);
        const newList = el.querySelector('#tr_wb_tech_list');
        if (newList) newList.scrollTop = st;
        try { updateWbBudgetBadge(modal); } catch {}
      });
    });

    if (typeof syncWorkbenchShellSummary === 'function') syncWorkbenchShellSummary(modal);
  } catch (err) {
    el.textContent = '技术资产索引读取失败：' + (err?.message || err);
  }
}
function syncWorkbenchShellSummary(modal) {
  try {
    if (!modal) return;
    const sumEl = modal.querySelector('#tr_wb_slim_summary');
    const lblEl = modal.querySelector('#tr_wb_panel_lbl');
    const toggleBtn = modal.querySelector('#tr_wb_panel_toggle');
    const panelEl = modal.querySelector('#tr_wb_panel');
    const isOpen = Boolean(panelEl?.classList.contains('is-open'));
    let shortName = '策划';
    try {
      const pSel = modal.querySelector('#tr_chat_persona_sel');
      const optTxt = pSel && pSel.selectedIndex >= 0 ? String(pSel.options[pSel.selectedIndex]?.text || '') : '';
      const m = optTxt.match(/·\s*([^(\s]+)/);
      if (m && m[1]) shortName = m[1];
      else if (optTxt) shortName = optTxt.replace(/\s*\(.*$/, '').slice(0, 4);
    } catch {}
    if (lblEl) lblEl.textContent = (isOpen ? '▴ 收起 · ' : '▾ 面板 · ') + shortName;
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-open', isOpen);
      toggleBtn.setAttribute('aria-expanded', String(isOpen));
    }
    const wbExpBtn = modal.querySelector('#tr_wb_panel_expand');
    if (wbExpBtn) wbExpBtn.style.display = isOpen ? 'inline-flex' : 'none';
    const cardKey = getPlannerRefCardKey();
    const sel = getPlannerTechSelection(cardKey);
    const techCnt = (Array.isArray(sel.preset) ? sel.preset.length : 0) + (Array.isArray(sel.regex) ? sel.regex.length : 0) + (Array.isArray(sel.scripts) ? sel.scripts.length : 0);
    const wbBasketList = (() => { try { return (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getPlannerBasket === 'function') ? MKW_FileLibrary.getPlannerBasket(cardKey) : []; } catch { return []; } })();
    const refCnt = wbBasketList.filter((x) => x.enabled !== false).length;
    const refTotal = wbBasketList.length;
    const wbTxt = String(modal.querySelector('#tr_wb_summary')?.textContent || '').replace(/^📚\s*世界书勾选[（(]?/, '').replace(/[）)]$/, '').trim();
    const memTxt = String(modal.querySelector('#tr_ctx_mem_stat')?.textContent || '').trim();
    const loreCntEl = modal.querySelector('#tr_wb_tab_lore_cnt');
    const techCntEl = modal.querySelector('#tr_wb_tab_tech_cnt');
    const refsCntEl = modal.querySelector('#tr_wb_tab_refs_cnt');
    const chatCntEl = modal.querySelector('#tr_wb_tab_chat_cnt');
    const ucCntEl = modal.querySelector('#tr_wb_tab_uc_cnt');
    const ucStat = (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.getStatusSummary === 'function') ? MKW_Undercurrent.getStatusSummary() : null;
    if (ucCntEl) ucCntEl.textContent = ucStat?.badgeText || '';
    if (loreCntEl) {
      const bm = wbTxt.match(/已选\s*(\d+)\s*本/);
      loreCntEl.textContent = bm ? bm[1] : '';
    }
    if (techCntEl) techCntEl.textContent = techCnt > 0 ? String(techCnt) : '';
    if (refsCntEl) refsCntEl.textContent = refTotal > 0 ? `${refCnt}/${refTotal}` : '';
    if (chatCntEl) {
      const fm = String(modal.querySelector('#tr_floor_mode')?.value || 'none');
      chatCntEl.textContent = fm === 'none' ? '' : (fm === 'recent' ? '近' : '区');
    }
    if (sumEl) {
      const parts = [];
      if (wbTxt && !wbTxt.includes('世界书勾选与新建')) parts.push('世界书 ' + wbTxt.split('·')[0].trim());
      if (techCnt > 0) parts.push('技术 ' + techCnt + '项');
      if (ucStat?.enabled) parts.push('暗流 ' + (ucStat.badgeText || '开'));
      if (memTxt) parts.push(memTxt);
      sumEl.textContent = '📊 ' + (parts.length ? parts.join(' | ') : '世界书 · 技术资产');
    }
    const wbCard = modal.querySelector('#tr_wb_card');
    const ctxCard = modal.querySelector('#tr_ctx_opt_card');
    const techCard = modal.querySelector('#tr_wb_tech_assets');
    const ucCard = modal.querySelector('#tr_wb_uc_card');
    modal.querySelectorAll('.mkw-wb-nav-btn[data-wb-tab]').forEach((b) => {
      const tab = b.getAttribute('data-wb-tab');
      const active = (tab === 'lore' && wbCard?.open) || (tab === 'chat' && ctxCard?.open) || (tab === 'tech' && techCard?.open) || (tab === 'undercurrent' && ucCard?.open);
      b.classList.toggle('active', Boolean(active));
    });
    modal.querySelector('#tr_wb_refs_btn')?.classList.toggle('active', Boolean(wbRefsDrawerOpen));
  } catch {}
}

function bindWorkbenchRefsEvents(modal) {
  const wbCard = modal.querySelector('#tr_wb_card');
  const ctxCard = modal.querySelector('#tr_ctx_opt_card');
  const techCard = modal.querySelector('#tr_wb_tech_assets');
  const ucCard = modal.querySelector('#tr_wb_uc_card');
  const panelEl = modal.querySelector('#tr_wb_panel');
  const toggleBtn = modal.querySelector('#tr_wb_panel_toggle');

  const closeAllSubs = (except) => {
    if (except !== 'lore' && wbCard) wbCard.open = false;
    if (except !== 'chat' && ctxCard) ctxCard.open = false;
    if (except !== 'tech' && techCard) techCard.open = false;
    if (except !== 'undercurrent' && ucCard) ucCard.open = false;
    if (except !== 'refs' && wbRefsDrawerOpen) {
      wbRefsDrawerOpen = false;
      const rh = modal.querySelector('#tr_wb_refs_drawer_host');
      if (rh) rh.style.display = 'none';
    }
    if (except !== 'tools' && wbToolsDrawerOpen) {
      wbToolsDrawerOpen = false;
      const th = modal.querySelector('#tr_wb_tools_drawer_host');
      if (th) th.style.display = 'none';
    }
  };

  const openWbSubTab = async (tab) => {
    const validTab = ['lore', 'chat', 'tech', 'refs', 'undercurrent'].includes(tab) ? tab : 'lore';
    wbLastOpenedTab = validTab;
    closeAllSubs(validTab);
    if (validTab === 'refs') {
      wbRefsDrawerOpen = true;
      await refreshWorkbenchRefsDrawer(modal);
      renderWorkbenchTechAssets(modal);
    } else {
      const target = validTab === 'lore' ? wbCard : (validTab === 'chat' ? ctxCard : (validTab === 'undercurrent' ? ucCard : techCard));
      if (target) target.open = true;
      if (validTab === 'tech') renderWorkbenchTechAssets(modal);
      if (validTab === 'undercurrent' && typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.renderPanel(modal);
    }
    syncWorkbenchShellSummary(modal);
  };

  toggleBtn?.addEventListener('click', async () => {
    const next = !panelEl?.classList.contains('is-open');
    panelEl?.classList.toggle('is-open', next);
    if (!next) {
      closeAllSubs(null);
      syncWorkbenchShellSummary(modal);
    } else {
      const anyOpen = Boolean(wbCard?.open || ctxCard?.open || techCard?.open || ucCard?.open || wbRefsDrawerOpen);
      if (!anyOpen) {
        await openWbSubTab(wbLastOpenedTab || 'lore');
      } else {
        syncWorkbenchShellSummary(modal);
      }
    }
  });

  modal.querySelectorAll('.mkw-wb-nav-btn[data-wb-tab]').forEach((navBtn) => {
    navBtn.addEventListener('click', () => {
      const tab = navBtn.getAttribute('data-wb-tab');
      const target = tab === 'lore' ? wbCard : (tab === 'chat' ? ctxCard : (tab === 'undercurrent' ? ucCard : techCard));
      const willOpen = !(target && target.open);
      if (willOpen) wbLastOpenedTab = tab;
      closeAllSubs(willOpen ? tab : null);
      if (target) target.open = willOpen;
      if (willOpen && tab === 'tech') renderWorkbenchTechAssets(modal);
      if (willOpen && tab === 'undercurrent' && typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.renderPanel(modal);
      syncWorkbenchShellSummary(modal);
    });
  });

  const btn = modal.querySelector('#tr_wb_refs_btn');
  btn?.addEventListener('click', async () => {
    const willOpen = !wbRefsDrawerOpen;
    if (willOpen) wbLastOpenedTab = 'refs';
    closeAllSubs(willOpen ? 'refs' : null);
    wbRefsDrawerOpen = willOpen;
    await refreshWorkbenchRefsDrawer(modal);
    renderWorkbenchTechAssets(modal);
    syncWorkbenchShellSummary(modal);
  });

  modal.querySelector('#tr_wb_tools_btn')?.addEventListener('click', () => {
    if (wbToolsDrawerOpen) closeAllSubs('tools');
    syncWorkbenchShellSummary(modal);
  });

  modal.querySelector('#tr_floor_mode')?.addEventListener('change', () => syncWorkbenchShellSummary(modal));
  modal.querySelector('#tr_chat_persona_slot')?.addEventListener('change', () => syncWorkbenchShellSummary(modal));

  // Observe summary / memStat text updates so slimbar stays synced automatically
  try {
    if (workbenchSlimbarObserver) {
      try { workbenchSlimbarObserver.disconnect(); } catch {}
      workbenchSlimbarObserver = null;
    }
    const mo = new MutationObserver(() => syncWorkbenchShellSummary(modal));
    const s1 = modal.querySelector('#tr_wb_summary');
    const s2 = modal.querySelector('#tr_ctx_mem_stat');
    const s3 = modal.querySelector('#tr_chat_persona_slot');
    if (s1) mo.observe(s1, { childList: true, characterData: true, subtree: true });
    if (s2) mo.observe(s2, { childList: true, characterData: true, subtree: true });
    if (s3) mo.observe(s3, { childList: true, subtree: true });
    workbenchSlimbarObserver = mo;
  } catch {}

  renderWorkbenchTechAssets(modal);
  syncWorkbenchShellSummary(modal);
}
