// ===== src/modules/workbench/workbenchUiHelpers.js =====
// 策划页通用 UI/生命周期/视口/滚动/提示辅助（重构批次3自 workbench/ui.js 拆出）

let toastTimer = null;
let vpResizeHandler = null;
let workbenchPersonaUnsub = null;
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
    const topDoc = getTopWin().document;
    const cacheKey = [topDoc.documentElement.clientWidth, topDoc.documentElement.clientHeight, getTopWin().screen?.orientation?.angle].join('/');
    if (insetCache?.key === cacheKey) return insetCache.value;
    const probe = topDoc.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);visibility:hidden;pointer-events:none;';
    topDoc.body.appendChild(probe);
    const cs = getTopWin().getComputedStyle(probe);
    const safeTop = parseFloat(cs.paddingTop) || 0;
    const safeBottom = parseFloat(cs.paddingBottom) || 0;
    const safeLeft = parseFloat(cs.paddingLeft) || 0;
    const safeRight = parseFloat(cs.paddingRight) || 0;
    probe.remove();
    const value = { safeTop: Math.min(64, safeTop), safeBottom: Math.min(48, safeBottom), safeLeft, safeRight };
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
