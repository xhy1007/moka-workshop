  // ===== src/ui.js =====
/**
 * 幕后工坊 UI 主控制器
 */












let cfg = loadConfig();
let idbCfgHydrated = false;
let chatHistory = []; // [{ role, content, attachments?, archivedInSummary?, parsedOps?, appliedSnapshot?, targetBook?, isError? }]
let chatSummary = '';
let pendingAttachments = [];
let activeChatCardKey = '';
let chatSessionLoaded = false;
let chatSaveTimer = null;
let _lastPersistedWbChatSig = '';

function _computeWbChatPersistSig(cardKey, hist, sum) {
  const list = Array.isArray(hist) ? hist : [];
  const sStr = String(sum || '');
  let acc = `${cardKey || ''}::${sStr.length}:${_mkwFastStrHash(sStr)}::${list.length}`;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) { acc += '|0'; continue; }
    const mc = String(m.content || '');
    const attSig = Array.isArray(m.attachments) && m.attachments.length > 0
      ? m.attachments.map((a) => `${a?.muted ? 1 : 0}${a?.forceWake ? 1 : 0}`).join('')
      : '';
    acc += `|${m.role || ''}:${m.ts || m.timestamp || 0}:${mc.length}:${_mkwFastStrHash(mc)}:${m.isError ? 1 : 0}:${m.archivedInSummary ? 1 : 0}:${m.appliedSnapshot?.id || ''}:${m.parsedOps ? 1 : 0}:${attSig}`;
  }
  return acc;
}

function getChatSessionCardKey() {
  const { name, char, boundBook } = getCurrentCharInfo();
  return String(char?.avatar || name || boundBook || '__global_unassigned__').trim();
}

function schedulePersistChatSession() {
  if (!chatSessionLoaded || !activeChatCardKey || currentAbortCtrl) return;
  const nextSig = _computeWbChatPersistSig(activeChatCardKey, chatHistory, chatSummary);
  if (nextSig === _lastPersistedWbChatSig) return;
  if (chatSaveTimer) clearTimeout(chatSaveTimer);
  chatSaveTimer = setTimeout(() => {
    chatSaveTimer = null;
    if (!chatSessionLoaded || !activeChatCardKey || currentAbortCtrl) return;
    const commitSig = _computeWbChatPersistSig(activeChatCardKey, chatHistory, chatSummary);
    if (commitSig === _lastPersistedWbChatSig) return;
    _lastPersistedWbChatSig = commitSig;
    saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch((err) => storageWarning('schedulePersistChatSession', err));
  }, 80);
}

let wbChatClearSeq = 0;
let _resetWbClearConfirmFn = null;
let _diagRefreshPending = true;

function getCardScopedDraftKey(cardKey) {
  const ck = String(cardKey || activeChatCardKey || getChatSessionCardKey() || '__global__');
  return `card_mod_chat::${ck}`;
}

function resetWbClearConfirm() {
  try { if (typeof _resetWbClearConfirmFn === 'function') _resetWbClearConfirmFn(); } catch {}
}

async function syncCardChatSession(modal) {
  const nextKey = getChatSessionCardKey();
  if (chatSessionLoaded && activeChatCardKey === nextKey) return;
  const prevKey = activeChatCardKey;
  resetWbClearConfirm();
  // 按卡键隔离未发送草稿：切卡前先保存旧卡草稿
  try {
    const inp = modal?.querySelector?.('#tr_user_input');
    if (inp && prevKey && typeof MKW_DraftStore !== 'undefined') {
      MKW_DraftStore.set(getCardScopedDraftKey(prevKey), inp.value);
    }
  } catch (err) { storageWarning('syncCardChatSession', err); }
  if (chatSessionLoaded && prevKey) {
    const snapHist = currentAbortCtrl
      ? chatHistory.filter((m, idx) => !(idx === chatHistory.length - 1 && m?.role === 'assistant' && m?.content === '正在接收回复...'))
      : chatHistory;
    await saveCardChatSession(prevKey, snapHist, chatSummary).catch((err) => storageWarning('syncCardChatSession', err));
  }
  activeChatCardKey = nextKey;
  chatSessionLoaded = false;
  // 切卡后恢复新卡专属草稿（无草稿则清空输入框，防止把甲卡草稿误发到乙卡）
  try {
    const inp = modal?.querySelector?.('#tr_user_input');
    if (inp && typeof MKW_DraftStore !== 'undefined') {
      const nextDraft = MKW_DraftStore.get(getCardScopedDraftKey(nextKey));
      inp.value = nextDraft || '';
    }
  } catch (err) { storageWarning('syncCardChatSession', err); }
  const loaded = await loadCardChatSession(nextKey).catch(() => ({ history: [], summary: '' }));
  if (activeChatCardKey !== nextKey) return;
  chatHistory = Array.isArray(loaded.history) ? loaded.history : [];
  chatSummary = String(loaded.summary || '');
  _lastPersistedWbChatSig = _computeWbChatPersistSig(nextKey, chatHistory, chatSummary);
  chatSessionLoaded = true;
  _diagRefreshPending = true;
  markModalDirty();
  autoSealOriginBackupIfNeeded(modal);
  renderChatLog(modal);
}
let editingUserMsgIdx = -1;
let currentAbortCtrl = null;
let pendingReview = null; // { msgIdx, summary, ops, targetBook }
let pendingOriginApplyAction = null;
let taopiAbortCtrl = null;
let taopiPendingResult = null; // { targetBook, ops, summary }
const taopiPendingByCard = new Map();
let taopiAppliedSnap = null;

function getTaopiPendingForCurrentCard() {
  const curKey = getChatSessionCardKey();
  if (curKey && taopiPendingByCard.has(curKey)) {
    return taopiPendingByCard.get(curKey) || null;
  }
  if (taopiPendingResult && (!taopiPendingResult.originCardKey || !curKey || taopiPendingResult.originCardKey === curKey)) {
    return taopiPendingResult;
  }
  return null;
}
let taopiAdoptSnap = null;   // { snapId, targetBook, count }
const autoSealedAvatars = new Set();
const autoSealingAvatars = new Set();

async function autoSealOriginBackupIfNeeded(modal) {
  let cardKey = '';
  try {
    const info = inspectCurrentCharacterCard();
    if (!info.available) return;
    cardKey = String(info.avatar || info.name || '').trim();
    if (!cardKey || autoSealedAvatars.has(cardKey) || autoSealingAvatars.has(cardKey)) return;
    autoSealingAvatars.add(cardKey);
    const hasExisting = typeof hasOriginBackupByAvatar === 'function'
      ? await hasOriginBackupByAvatar(cardKey)
      : Boolean(await getOriginBackupByAvatar(cardKey));
    if (hasExisting) {
      autoSealedAvatars.add(cardKey);
      return;
    }
    const allBooks = collectAllCheckedAndTouchedBooks(info.boundBook ? [info.boundBook] : []);
    await createOriginBackupForCurrentCard(allBooks, `${info.name} · 切换/首次自动封存`);
    autoSealedAvatars.add(cardKey);
    const targetModal = modal || getTopWin().document.getElementById(MODAL_ID);
    const activePaneNow = targetModal?.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
    if (targetModal && activePaneNow === 'settings') renderOriginBackupsList(targetModal);
  } catch (err) {
    console.warn('[幕后工坊] 自动封存原始元文件跳过:', err);
  } finally {
    if (cardKey) autoSealingAvatars.delete(cardKey);
  }
}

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

let scannedBookNames = [];
let lastSyncedCharKey = null;
const wbEntriesCache = new Map();
const expandedBooks = new Set();

const htmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (ch) => htmlEscapes[ch]);
}

function isSafeImgSrc(src) {
  const s = String(src || '').trim();
  if (!s) return false;
  const lower = s.toLowerCase();
  return (
    (lower.startsWith('data:image/') && !lower.startsWith('data:image/svg+xml'))
    || lower.startsWith('blob:')
    || lower.startsWith('http://')
    || lower.startsWith('https://')
    || (s.startsWith('/') && !s.startsWith('//'))
  );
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

function openModal() {
  const _t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  ensureModalMounted();
  syncFloatOrbA11y();
  const _tMount = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const topDoc = getTopWin().document;
  const bd = topDoc.getElementById(BACKDROP_ID);
  const md = topDoc.getElementById(MODAL_ID);
  if (!bd || !md) return;
  md.classList.toggle('dark', resolveDarkTheme());
  syncViewportBox();
  if (typeof cancelIdleUnloadLocalKb === 'function') cancelIdleUnloadLocalKb();
  bd.classList.add('open');
  maybeNotifyOrRecheckUpdateOnOpen();
  const _tOpen = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const curCardKey = getChatSessionCardKey();
  const activeTabPane = md.querySelector('.tr-pane.active')?.getAttribute('data-pane') || 'preset';
  const openShiftSig = getLiveShiftSigForTab(activeTabPane);
  const curSig = `${curCardKey}|${activeTabPane}|${_modalDirtyRev}|${openShiftSig}`;
  const isWarmReopen = Boolean(_lastModalRefreshSig && _lastModalRefreshSig === curSig && chatSessionLoaded);

  if (!isWarmReopen && activeTabPane === 'chat') {
    syncCardChatSession(md);
  }
  if (_openIdleTimer) { clearTimeout(_openIdleTimer); _openIdleTimer = null; }
  _openIdleTimer = setTimeout(() => {
    _openIdleTimer = null;
    if (!bd.classList.contains('open')) return;
    const runIdle = () => {
      try {
        if (!chatSessionLoaded || activeChatCardKey !== getChatSessionCardKey()) {
          syncCardChatSession(md);
        }
      } catch {}
      try { autoSealOriginBackupIfNeeded(md); } catch {}
      try { if (cfg?.taopiTargetMode === 'global') syncGlobalTaopiBookActivation(); } catch {}
    };
    const ric = getTopWin()?.requestIdleCallback;
    if (typeof ric === 'function') {
      if (_openIdleRicId !== null) { try { getTopWin()?.cancelIdleCallback?.(_openIdleRicId); } catch {} }
      _openIdleRicId = ric(() => { _openIdleRicId = null; runIdle(); }, { timeout: 3000 });
    } else runIdle();
  }, 1800);
  try {
    const tw = getTopWin();
    if (!window.__mkwOnConfigSaveFailed) {
      const onSaveFail = () => showToast('⚠️ 配置保存失败：本地缓存与数据库均不可写，请检查存储空间或隐私模式', true, { duration: 6000 });
      window.__mkwOnConfigSaveFailed = onSaveFail;
      if (tw) tw.__mkwOnConfigSaveFailed = onSaveFail;
    }
  } catch {}
  if (!isWarmReopen) {
    if (activeTabPane === 'diag') ensureDiagMounted(md);
    if (activeTabPane === 'preset') {
      try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
    }
    refreshAllViews();
    _lastModalRefreshSig = `${curCardKey}|${activeTabPane}|${_modalDirtyRev}|${openShiftSig}`;
    _tabRenderedSig[activeTabPane] = `${curCardKey}|${_modalDirtyRev}|${openShiftSig}`;
  }
  if (activeTabPane === 'diag') {
    ensureDiagMounted(md);
    _diagRefreshPending = false;
    // diag_assistant 内部会对未脏状态 O(1) 短路，有后台自动诊断/设置变更时一次性冲刷
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
  } else {
    _diagRefreshPending = true;
  }
  if (!isWarmReopen && typeof hydratePersonaMemory === 'function') {
    const activePid = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function')
      ? (MKW_Personas.getActivePersona('chat')?.id || '')
      : '';
    if (activePid && activePid !== 'tool') {
      hydratePersonaMemory(activePid).then((changed) => {
        if (!changed) return;
        const curPane = md.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
        if (curPane === 'chat') {
          try { renderChatLog(md); } catch {}
        } else if (curPane === 'settings') {
          try { renderPersonaMemoryCard(md); } catch {}
        }
      }).catch(() => {});
    }
    if (typeof scheduleIdlePersonaHydration === 'function') {
      scheduleIdlePersonaHydration(() => {
        const curPane = md.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
        if (curPane === 'settings') {
          try { renderPersonaMemoryCard(md); } catch {}
        }
      });
    }
  }
  if (!idbCfgHydrated) {
    idbCfgHydrated = true;
    const openUpdatedAt = Number(cfg?._updatedAt) || 0;
    const openFieldTs = (cfg?._fieldTimestamps && typeof cfg._fieldTimestamps === 'object')
      ? { ...cfg._fieldTimestamps }
      : {};
    loadConfigFromIDB().then((idbCfg) => {
      if (!idbCfg || typeof idbCfg !== 'object') return;
      const latestCfg = typeof loadConfig === 'function' ? loadConfig() : cfg;
      const curUpdatedAt = Number(latestCfg?._updatedAt) || 0;
      const curFieldTs = (latestCfg?._fieldTimestamps && typeof latestCfg._fieldTimestamps === 'object')
        ? latestCfg._fieldTimestamps
        : {};
      const anyTrackedGroupAdvanced = Object.keys(curFieldTs).some(
        (g) => (Number(curFieldTs[g]) || 0) > (Number(openFieldTs[g]) || 0)
      );
      const hasUntrackedEdit = curUpdatedAt > openUpdatedAt && !anyTrackedGroupAdvanced;
      const canBackfillGroup = (grp) => {
        if (hasUntrackedEdit) return false;
        return (Number(curFieldTs[grp]) || 0) <= (Number(openFieldTs[grp]) || 0);
      };

      const curEp = getActiveEndpoint(latestCfg);
      const idbEp = getActiveEndpoint(idbCfg);
      const curIncomplete = !curEp || !curEp.apiKey || curEp.baseUrl === 'https://api.openai.com/v1';
      const idbBetter = Boolean(idbEp && (idbEp.apiKey || (idbEp.baseUrl && idbEp.baseUrl !== 'https://api.openai.com/v1')));
      const idbEpMap = new Map();
      if (Array.isArray(idbCfg.endpoints)) {
        for (const ep of idbCfg.endpoints) {
          if (ep && ep.id) idbEpMap.set(String(ep.id), ep);
        }
      }

      const needFullRecovery = curIncomplete && idbBetter;
      const needPresets = Array.isArray(idbCfg.llmPresets)
        && idbCfg.llmPresets.length > (latestCfg?.llmPresets?.length || 0)
        && ((latestCfg?.llmPresets?.length || 0) === 0 || canBackfillGroup('preset'));

      let needEpSecretOrModels = false;
      if (Array.isArray(latestCfg?.endpoints)) {
        for (const ep of latestCfg.endpoints) {
          const match = ep && ep.id ? idbEpMap.get(String(ep.id)) : null;
          if (!match) continue;
          if ((!ep.apiKey && match.apiKey) || ((match.models?.length || 0) > (ep.models?.length || 0))) {
            needEpSecretOrModels = true;
            break;
          }
        }
      }
      if (!needEpSecretOrModels && idbEp && curEp && (idbEp.models?.length || 0) > (curEp.models?.length || 0)) {
        needEpSecretOrModels = true;
      }

      const fieldGroups = (typeof SYNC_FIELD_GROUPS !== 'undefined' && SYNC_FIELD_GROUPS)
        ? SYNC_FIELD_GROUPS
        : null;
      const groupsToRecover = [];
      if (needFullRecovery && fieldGroups) {
        for (const grp of Object.keys(fieldGroups)) {
          if (canBackfillGroup(grp)) groupsToRecover.push(grp);
        }
      }

      if (!needPresets && !needEpSecretOrModels && groupsToRecover.length === 0) return;

      const primaryFieldGroup = (needEpSecretOrModels || groupsToRecover.includes('endpoints'))
        ? 'endpoints'
        : (needPresets ? 'preset' : (groupsToRecover[0] || 'endpoints'));

      cfg = updateConfig((draft) => {
        if (groupsToRecover.length > 0 && fieldGroups) {
          for (const grp of groupsToRecover) {
            const keys = fieldGroups[grp];
            if (!Array.isArray(keys)) continue;
            for (const k of keys) {
              if (Object.prototype.hasOwnProperty.call(idbCfg, k) && idbCfg[k] !== undefined) {
                draft[k] = idbCfg[k];
              }
            }
          }
        }

        if (Array.isArray(draft.endpoints) && idbEpMap.size > 0) {
          for (const ep of draft.endpoints) {
            const match = ep && ep.id ? idbEpMap.get(String(ep.id)) : null;
            if (!match) continue;
            if (!ep.apiKey && match.apiKey) ep.apiKey = match.apiKey;
            if ((match.models?.length || 0) > (ep.models?.length || 0)) {
              ep.models = match.models.slice();
            }
          }
        }
        if (idbEp) {
          const targetEp = getActiveEndpoint(draft);
          if (targetEp && (targetEp.id === idbEp.id || (!targetEp.apiKey && idbEp.apiKey))) {
            if (!targetEp.apiKey && idbEp.apiKey) targetEp.apiKey = idbEp.apiKey;
            if ((idbEp.models?.length || 0) > (targetEp.models?.length || 0)) {
              targetEp.models = idbEp.models.slice();
            }
          }
        }

        if (needPresets) {
          draft.llmPresets = idbCfg.llmPresets;
        }
      }, { fieldGroup: primaryFieldGroup });

      markModalDirty();
      refreshAllViews();
    }).catch(() => {});
  }
  scrollActiveDialogChatToBottom(md);
  try {
    const _tSyncEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const rec = {
      time: new Date().toTimeString().slice(0, 8),
      tab: activeTabPane,
      warm: isWarmReopen,
      mountMs: Math.round(_tMount - _t0),
      showMs: Math.round(_tOpen - _tMount),
      syncMs: Math.round(_tSyncEnd - _tOpen),
      totalSyncMs: Math.round(_tSyncEnd - _t0),
      paintMs: -1,
    };
    const tw = getTopWin();
    const arr = Array.isArray(tw.__mkwOpenPerfLogs) ? tw.__mkwOpenPerfLogs : (tw.__mkwOpenPerfLogs = []);
    arr.unshift(rec);
    if (arr.length > 6) arr.length = 6;
    if (typeof requestAnimationFrame === 'function') {
      if (_openPerfRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(_openPerfRafId);
        _openPerfRafId = null;
      }
      _openPerfRafId = requestAnimationFrame(() => {
        _openPerfRafId = null;
        rec.paintMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - _t0);
      });
    }
  } catch {}
  if (_openScrollTimer) { clearTimeout(_openScrollTimer); _openScrollTimer = null; }
  _openScrollTimer = setTimeout(() => {
    _openScrollTimer = null;
    if (!bd.classList.contains('open')) return;
    const box = activeTabPane === 'chat'
      ? md.querySelector('#tr_chat_log')
      : (activeTabPane === 'preset' ? md.querySelector('#mkw_ps_chat') : (activeTabPane === 'diag' ? md.querySelector('#mkw_ad_chat_box') : null));
    if (box) { try { box.scrollTop = box.scrollHeight; } catch {} }
  }, 60);
}

function closeModal() {
  resetWbClearConfirm();
  if (_openIdleTimer) { clearTimeout(_openIdleTimer); _openIdleTimer = null; }
  if (_openScrollTimer) { clearTimeout(_openScrollTimer); _openScrollTimer = null; }
  if (_openPerfRafId !== null) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_openPerfRafId);
    _openPerfRafId = null;
  }
  if (_modalTabSwitchTimer) { clearTimeout(_modalTabSwitchTimer); _modalTabSwitchTimer = null; }
  const topDoc = getTopWin().document;
  const bd = topDoc.getElementById(BACKDROP_ID);
  if (bd) bd.classList.remove('open');
  if (typeof scheduleIdleUnloadLocalKb === 'function') scheduleIdleUnloadLocalKb();
  try {
    if (typeof albRevokeFull === 'function') albRevokeFull();
    const md = topDoc.getElementById(MODAL_ID);
    const activePane = md?.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
    if (activePane !== 'album' && typeof albRevokeThumbs === 'function') {
      albRevokeThumbs(true);
    }
  } catch {}
  if (currentAbortCtrl) {
    showToast('⏳ 已转入后台继续生成，完成后会弹窗提醒你', false, { duration: 3000 });
  }
}

function toggleModal() {
  const topDoc = getTopWin().document;
  const bd = topDoc.getElementById(BACKDROP_ID);
  if (bd && bd.classList.contains('open')) closeModal();
  else openModal();
}

function bindVerticalResizer(handleEl, targetEl, minH, maxH, uiKey) {
  if (!handleEl || !targetEl) return;
  const topWin = getTopWin();
  const getY = (ev) => (ev.touches && ev.touches[0] ? ev.touches[0].clientY : ev.clientY);

  let active = false;
  let startY = 0;
  let startH = 0;

  const onStart = (ev) => {
    ev.stopPropagation();
    active = true;
    startY = getY(ev);
    startH = targetEl.getBoundingClientRect().height;
    if (ev.pointerId !== undefined && handleEl.setPointerCapture) {
      try { handleEl.setPointerCapture(ev.pointerId); } catch {}
    }
  };
  const onMove = (ev) => {
    if (!active) return;
    ev.stopPropagation();
    const nextH = Math.min(maxH, Math.max(minH, Math.round(startH + (getY(ev) - startY))));
    targetEl.style.height = `${nextH}px`;
  };
  const onEnd = () => {
    if (!active) return;
    active = false;
    const finalH = Math.min(maxH, Math.max(minH, Math.round(targetEl.getBoundingClientRect().height)));
    targetEl.style.height = `${finalH}px`;
    cfg = updateConfig((draft) => {
      if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
      draft.ui[uiKey] = finalH;
    }, { fieldGroup: 'ui' });
  };

  if (typeof topWin.PointerEvent !== 'undefined') {
    handleEl.addEventListener('pointerdown', onStart);
    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onEnd);
    handleEl.addEventListener('pointercancel', onEnd);
  } else {
    handleEl.addEventListener('touchstart', onStart, { passive: true });
    handleEl.addEventListener('touchmove', onMove, { passive: true });
    handleEl.addEventListener('touchend', onEnd);
    handleEl.addEventListener('mousedown', (ev) => {
      onStart(ev);
      const mm = (e) => onMove(e);
      const mu = () => { onEnd(); topWin.removeEventListener('mousemove', mm); topWin.removeEventListener('mouseup', mu); };
      topWin.addEventListener('mousemove', mm);
      topWin.addEventListener('mouseup', mu);
    });
  }
}

function setupDragAndResize(modal) {
  const topWin = getTopWin();
  const dragBar = modal.querySelector('.tr-hd-top');
  const resizeHandle = modal.querySelector('#tr_resize_handle');

  const getPoint = (ev) => {
    if (ev.touches && ev.touches[0]) {
      return { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
    }
    return { x: ev.clientX, y: ev.clientY };
  };

  const isSoftKeyboardLikelyOpen = () => {
    try {
      const vvH = Number(topWin.visualViewport?.height || 0);
      const winH = Number(topWin.innerHeight || 0);
      return vvH > 0 && winH > 0 && vvH < winH * 0.78;
    } catch { return false; }
  };

  if (dragBar) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startRect = null;

    const onStart = (ev) => {
      if (ev.target && ev.target.closest('button, input, select, a')) return;
      const pt = getPoint(ev);
      dragging = true;
      moved = false;
      startX = pt.x;
      startY = pt.y;
      const r = modal.getBoundingClientRect();
      startRect = { left: r.left, top: r.top, width: r.width, height: r.height };
      if (ev.pointerId !== undefined && dragBar.setPointerCapture) {
        try { dragBar.setPointerCapture(ev.pointerId); } catch {}
      }
    };
    const onMove = (ev) => {
      if (!dragging || !startRect) return;
      const pt = getPoint(ev);
      if (Math.hypot(pt.x - startX, pt.y - startY) >= 6) moved = true;
      if (!moved) return;
      applyModalRect(modal, {
        left: startRect.left + (pt.x - startX),
        top: startRect.top + (pt.y - startY),
        width: startRect.width,
        height: startRect.height,
      }, false);
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      if (!moved) return;
      const r = modal.getBoundingClientRect();
      const keepH = isSoftKeyboardLikelyOpen() ? (cfg.ui?.modalRect?.height || getDefaultModalRect().height) : r.height;
      applyModalRect(modal, { left: r.left, top: r.top, width: r.width, height: keepH }, true);
    };

    if (typeof topWin.PointerEvent !== 'undefined') {
      dragBar.addEventListener('pointerdown', onStart);
      dragBar.addEventListener('pointermove', onMove);
      dragBar.addEventListener('pointerup', onEnd);
      dragBar.addEventListener('pointercancel', onEnd);
    } else {
      dragBar.addEventListener('touchstart', onStart, { passive: true });
      dragBar.addEventListener('touchmove', onMove, { passive: true });
      dragBar.addEventListener('touchend', onEnd);
      dragBar.addEventListener('mousedown', (ev) => {
        onStart(ev);
        const mm = (e) => onMove(e);
        const mu = () => { onEnd(); topWin.removeEventListener('mousemove', mm); topWin.removeEventListener('mouseup', mu); };
        topWin.addEventListener('mousemove', mm);
        topWin.addEventListener('mouseup', mu);
      });
    }
  }

  if (resizeHandle) {
    let resizing = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let startRect = null;

    const onStart = (ev) => {
      ev.stopPropagation();
      const pt = getPoint(ev);
      resizing = true;
      moved = false;
      startX = pt.x;
      startY = pt.y;
      const r = modal.getBoundingClientRect();
      startRect = { left: r.left, top: r.top, width: r.width, height: r.height };
      if (ev.pointerId !== undefined && resizeHandle.setPointerCapture) {
        try { resizeHandle.setPointerCapture(ev.pointerId); } catch {}
      }
    };
    const onMove = (ev) => {
      if (!resizing || !startRect) return;
      ev.stopPropagation();
      const pt = getPoint(ev);
      if (Math.hypot(pt.x - startX, pt.y - startY) >= 6) moved = true;
      if (!moved) return;
      const { vw, offLeft } = getViewportMetrics();
      const startRight = startRect.left + startRect.width;
      const maxW = Math.max(290, vw - 16);
      const maxLeftW = Math.max(290, startRight - (offLeft + 8));
      const nextW = Math.min(maxW, maxLeftW, Math.max(290, Math.round(startRect.width - (pt.x - startX))));
      applyModalRect(modal, {
        left: startRight - nextW,
        top: startRect.top,
        width: nextW,
        height: startRect.height + (pt.y - startY),
      }, false);
    };
    const onEnd = () => {
      if (!resizing) return;
      resizing = false;
      if (!moved) return;
      const r = modal.getBoundingClientRect();
      applyModalRect(modal, { left: r.left, top: r.top, width: r.width, height: r.height }, !isSoftKeyboardLikelyOpen());
    };

    if (typeof topWin.PointerEvent !== 'undefined') {
      resizeHandle.addEventListener('pointerdown', onStart);
      resizeHandle.addEventListener('pointermove', onMove);
      resizeHandle.addEventListener('pointerup', onEnd);
      resizeHandle.addEventListener('pointercancel', onEnd);
    } else {
      resizeHandle.addEventListener('touchstart', onStart, { passive: true });
      resizeHandle.addEventListener('touchmove', onMove, { passive: true });
      resizeHandle.addEventListener('touchend', onEnd);
      resizeHandle.addEventListener('mousedown', (ev) => {
        onStart(ev);
        const mm = (e) => onMove(e);
        const mu = () => { onEnd(); topWin.removeEventListener('mousemove', mm); topWin.removeEventListener('mouseup', mu); };
        topWin.addEventListener('mousemove', mm);
        topWin.addEventListener('mouseup', mu);
      });
    }
  }

  // 三个区域均可独立上下拖动调节大小：世界书列表、AI回复框、用户输入指令框
  const wbListEl = modal.querySelector('#tr_wb_list');
  const chatLogEl = modal.querySelector('#tr_chat_log');
  const inputEl = modal.querySelector('#tr_user_input');
  if (wbListEl && cfg.ui.wbListHeight) wbListEl.style.height = `${cfg.ui.wbListHeight}px`;
  if (chatLogEl && cfg.ui.chatLogHeight) chatLogEl.style.height = `${cfg.ui.chatLogHeight}px`;
  if (inputEl && cfg.ui.inputHeight) inputEl.style.height = `${cfg.ui.inputHeight}px`;
  bindVerticalResizer(modal.querySelector('#tr_wb_resizer'), wbListEl, 110, 560, 'wbListHeight');
  bindVerticalResizer(modal.querySelector('#tr_chat_resizer'), chatLogEl, 110, 620, 'chatLogHeight');
  bindVerticalResizer(modal.querySelector('#tr_input_resizer'), inputEl, 54, 340, 'inputHeight');
}

function ensureModalMounted() {
  const topWin = getTopWin();
  const topDoc = topWin.document;
  if (topDoc.getElementById(BACKDROP_ID)) return;

  const backdrop = topDoc.createElement('div');
  backdrop.id = BACKDROP_ID;
  backdrop.setAttribute('data-tt-mobile-surface', 'backdrop');
  backdrop.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === backdrop) closeModal();
  });
  backdrop.addEventListener('pointerdown', (e) => e.stopPropagation());

  const modal = topDoc.createElement('div');
  modal.id = MODAL_ID;
  modal.setAttribute('data-tt-mobile-surface', 'free-window');
  modal.addEventListener('click', (e) => e.stopPropagation());
  modal.addEventListener('pointerdown', (e) => e.stopPropagation());
  modal.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  modal.innerHTML = `
    <div class="tr-hd">
      <div class="tr-hd-top" title="按住此处拖动窗口">
        <div class="tr-title-wrap">
          <span class="tr-title">幕后工坊</span>
          <span id="tr_ver_btn" class="tr-ver" role="button" tabindex="0" title="版本更新与快捷入口" aria-label="版本更新与快捷入口">v${EXT_VERSION}<span id="tr_ver_upd_tag" class="tr-ver-upd-tag" style="display:none;">更新</span></span>
          <span class="tr-drag-hint">⠿ 可拖动/左下缩放</span>
        </div>
        <div class="ws-head-actions">
          <button id="tr_about_btn" class="tr-btn xs sec" type="button" title="幕后工坊使用说明与风险声明">说明 ▾</button>
          <button id="tr_reset_rect_btn" class="tr-btn xs sec" type="button" title="重置窗口大小与居中位置">复位</button>
          <button id="tr_theme_btn" class="tr-btn xs sec" type="button" aria-label="切换明暗主题" title="切换明暗主题"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.4"/><path fill="currentColor" stroke="none" d="M12 3.6a8.4 8.4 0 0 1 0 16.8z"/></svg></button>
          <button id="tr_hd_more_btn" class="tr-btn xs sec" type="button" title="更多窗口操作">⋯</button>
          <button id="tr_close_btn" class="tr-btn xs sec" type="button" title="关闭窗口 (Esc)" aria-label="关闭工坊"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        </div>
      </div>
      <div id="tr_hd_more_pop" class="tr-hd-more-pop">
        <button id="tr_more_ver_btn" class="tr-btn xs sec" type="button">🏷️ 版本更新与快捷入口</button>
        <button id="tr_more_about_btn" class="tr-btn xs sec" type="button">📖 使用说明</button>
        <button id="tr_more_reset_btn" class="tr-btn xs sec" type="button">⛶ 复位窗口</button>
        <button id="tr_more_theme_btn" class="tr-btn xs sec" type="button">🌓 切换主题</button>
      </div>
      <div id="tr_ver_pop" class="tr-ver-pop">
        <div class="tr-ver-pop-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong style="font-size:12.5px;">幕后工坊</strong>
            <span id="tr_ver_pop_badge" class="tr-ver-pop-badge">v${EXT_VERSION} 已最新</span>
          </div>
          <button id="tr_ver_pop_close" aria-label="关闭版本信息" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div class="tr-ver-subtabs" role="tablist">
          <button id="tr_ver_stab_upd" class="tr-ver-subtab active" type="button" data-vtab="update">版本更新</button>
          <button id="tr_ver_stab_ent" class="tr-ver-subtab" type="button" data-vtab="entry">快捷入口</button>
        </div>
        <div id="tr_ver_pop_body"></div>
      </div>
      <div id="tr_about_pop" class="tr-about-pop">
        <div class="tr-row">
          <strong style="font-size:12.5px;">🪄 ${EXT_NAME} · 使用说明</strong>
          <button id="tr_about_close" aria-label="关闭使用说明" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div style="color:var(--tr-sub);">
          按 <strong>统筹 → 策划 → 质检 → 选角 → 图库 → 运维</strong> 六部门协作，内置 10 位幕后同事（对话框顶部可随时切人，或在「🔌 运维」切回「🛠️ 冷静工具人」）。点击展开各部门用法：
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <details class="tr-about-guide">
            <summary><span>📑 统筹 · 预设编修与文件缝合</span></summary>
            <div class="tr-about-guide-body">
              • 选定目标预设或从「文件篮」上传预设 JSON，让 AI 精确增删改条目、调整顺序与正则，改完可点「🔍 查看改动对比」核验并下载。<br/>
              • 可读取近期「策划 / 质检」的后台台账摘要，方便跨部门对齐。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🛠️ 策划 · 角色卡与世界书改造</span></summary>
            <div class="tr-about-guide-body">
              • 勾选要修改或参考的世界书（已勾选自动置顶），按需附带聊天楼层；改动先审核再点「✅ 应用」，随时可「↩️ 撤回」。<br/>
              • 每张角色卡独立保留策划对话与专属同事，切卡不串台。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🩺 质检 · 变量与楼层自动诊断</span></summary>
            <div class="tr-about-guide-body">
              • 开启自动诊断后，下次进酒馆不开面板也会在后台按设定频率核查变量与状态栏；也可随时手动展开配置深入排查。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🎭 选角 · 同人套皮一键向导</span></summary>
            <div class="tr-about-guide-body">
              • 联动合作作者 <strong>oju</strong> 整理的《同人图鉴》，为原创角色匹配同人外貌或服装，改善生图稳定性；写入后可一键撤销或去「🛠️ 策划」细修。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🖼️ 图库 · 角色卡独立图库</span></summary>
            <div class="tr-about-guide-body">
              • 按角色卡整理的封面书架，支持一键收聊天图、NSFW 自动模糊遮罩、双指缩放与标签筛选。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🔌 运维 · 接口、氛围模式与备份</span></summary>
            <div class="tr-about-guide-body">
              • 切换「幕后群像 / 冷静工具人」、管理 API 线路、破限预设与分部门路由，并自动静默封存每张角色卡的原始元文件备份。
            </div>
          </details>
        </div>
        <div class="tr-about-notice" style="background:rgba(220,38,38,0.10);border-color:rgba(220,38,38,0.42);">
          <strong>🚨 额度、Token 上限与公益站封号风险提醒：</strong><br/>
          使用前请先核对所用<strong>公益站或官方模型的最大上下文 Token、单次最大输出 Token 及 RPM / TPM 速率与并发限制</strong>。部分公益站对超大上下文、高频重试或后台自动诊断频繁触发有严格风控，超限可能限流甚至<strong>封禁账号</strong>，请按需勾选上下文并在「🔌 运维」与「🩺 质检」中调好限额与触发间隔。
        </div>
        <div class="tr-about-notice">
          <strong>⚠️ 自用与公开发布声明：</strong><br/>
          使用本插件修改的任何内容（包括角色卡、世界书、预设或插件本身），<strong>个人自用均可</strong>；如需公开发布，<strong>必须先获得原作品作者的同意</strong>。
        </div>
      </div>
      <div class="tr-tabs">
        <button class="tr-tab active" data-tab="preset" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10"/><path d="M7 12h6"/><path d="M7 16h8"/></svg></span><span>统筹</span></button>
        <button class="tr-tab" data-tab="chat" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></span><span>策划</span></button>
        <button class="tr-tab" data-tab="diag" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/></svg></span><span>质检</span></button>
        <button class="tr-tab" data-tab="taopi" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0-3-3.85"/></svg></span><span>选角</span></button>
        <button class="tr-tab" data-tab="album" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg></span><span>图库</span></button>
        <button class="tr-tab" data-tab="settings" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></span><span>运维</span></button>
      </div>
    </div>

    <div class="tr-body">
      <!-- TAB: 选角（同人套皮一键向导） -->
      <div class="tr-pane" data-pane="taopi">
        <div class="tr-card" style="gap:5px;padding:9px 10px;background:linear-gradient(135deg,color-mix(in srgb,var(--tr-accent) 8%,var(--tr-card)),var(--tr-card));">
          <strong style="font-size:12.5px;">✨ 为原创角色开启“开盲盒”式同人选角</strong>
          <div style="font-size:11.5px;line-height:1.55;color:var(--tr-sub);">
            同人作品浩如烟海，幕后工坊联动合作作者 <strong>oju</strong> 整理的《同人图鉴》，从海量 NovelAI 熟知的同人角色中为当前角色匹配气质契合的外貌或服装——既能改善自创人物生图脸型不稳、千人一面的问题，也能在游玩时偶遇意想不到的精致画风。
          </div>
          <div style="font-size:11px;line-height:1.48;color:var(--tr-muted);">
            提示：选角套皮会覆盖或弱化原有原创外貌设定；若更偏爱纯粹原创外观可按需取舍，写入后也可前往「🛠️ 策划」自由微调。
          </div>
        </div>

        <div id="tr_tp_ready_card" class="tr-card" style="gap:8px;">
          <div class="tr-row">
            <strong>1️⃣ 双书检测与准备</strong>
            <div style="display:flex;gap:5px;">
              <button id="tr_tp_create_book_btn" class="tr-btn xs" type="button" disabled>新建</button>
              <button id="tr_tp_rescan_btn" class="tr-btn xs sec" type="button">🔄 重新扫描</button>
            </div>
          </div>
          <div id="tr_tp_status_box" style="font-size:12.5px;line-height:1.55;">正在检测当前角色卡与两本世界书...</div>
        </div>

        <details class="tr-card" open>
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">📚 联动《同人图鉴》与外挂知识库</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div id="tr_atlas_live_status" class="tr-muted">检测中...</div>
            <div id="tr_local_kb_status" class="tr-muted">离线图鉴缓存：未下载</div>
            <div class="tr-row" style="gap:8px;">
              <button id="tr_kb_cloud_sync_btn" class="tr-btn xs ok" type="button">☁️ 更新云端图鉴库</button>
              <span class="tr-muted" style="font-size:11.5px;">支持分片增量更新，断网/未装扩展时自动兜底</span>
            </div>
            <div id="tr_kb_cloud_progress" class="tr-muted" style="font-size:11.5px;display:none;"></div>
            <details style="padding:6px 8px;border-radius:8px;border:1px dashed var(--tr-bd);background:var(--tr-bg);">
              <summary class="tr-muted" style="cursor:pointer;font-size:11.5px;font-weight:600;">⚙️ 高级：自定义源 / 手动导入 / 清空缓存</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                <input id="tr_kb_cloud_url" class="tr-input" type="text" placeholder="manifest.json 云端清单链接" style="padding:5px 8px;font-size:11.5px;" />
                <div class="tr-row">
                  <label class="tr-btn xs sec" style="cursor:pointer;">📥 手动导入 (.json / .json.gz)
                    <input id="tr_kb_file" type="file" accept=".json,.gz,application/json,application/gzip" style="display:none;" />
                  </label>
                  <button id="tr_kb_clear" class="tr-btn xs danger" type="button">🗑 清空缓存</button>
                </div>
              </div>
            </details>
          </div>
        </details>

        <div id="tr_tp_action_card" class="tr-card" style="gap:10px;">
          <div class="tr-row">
            <strong>2️⃣ 一键匹配并写入</strong>
            <span id="tr_tp_api_badge" class="tr-pill">API: 检测中</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button id="tr_tp_gen_btn" class="tr-btn" type="button" style="flex:1;padding:11px 14px;font-size:13.5px;">🪄 开始一键匹配生成</button>
            <button id="tr_tp_stop_btn" class="tr-btn danger" type="button" style="display:none;padding:11px 14px;">⏹ 取消</button>
          </div>
          <div id="tr_tp_progress_msg" class="tr-muted" style="display:none;font-size:12px;line-height:1.5;"></div>

          <div id="tr_tp_result_box" style="display:none;flex-direction:column;gap:8px;padding:10px;border-radius:10px;border:1px solid var(--tr-bd);background:var(--tr-bg);">
            <div class="tr-row">
              <strong id="tr_tp_result_title" style="font-size:12.5px;">✨ 匹配方案已生成</strong>
              <span id="tr_tp_result_cnt" class="tr-pill ok">0 项</span>
            </div>
            <div id="tr_tp_result_list" style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;font-size:12px;line-height:1.5;"></div>
            <button id="tr_tp_apply_btn" class="tr-btn ok" type="button" style="width:100%;padding:10px 14px;font-size:13px;">✅ 一键应用写入世界书</button>
          </div>

          <div id="tr_tp_done_box" style="display:none;flex-direction:column;gap:8px;padding:10px;border-radius:10px;border:1px solid color-mix(in srgb,var(--tr-ok) 45%,var(--tr-bd));background:color-mix(in srgb,var(--tr-ok) 8%,var(--tr-card));">
            <div id="tr_tp_done_msg" style="font-size:12.5px;font-weight:700;line-height:1.55;"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button id="tr_tp_goto_mod_btn" class="tr-btn sm" type="button" style="flex:1;">🛠️ 去「策划」查看微调</button>
              <button id="tr_tp_undo_btn" class="tr-btn sm sec" type="button">↩️ 撤销本次写入</button>
            </div>
          </div>
        </div>
      </div>

      <!-- TAB 2: 角色卡改造（普通 + 专家二合一统一工作台） -->
      <div class="tr-pane" data-pane="chat">
        <div id="tr_crash_banner" class="tr-crash-banner" style="display:none;">
          <div id="tr_crash_text" style="font-size:12.5px;font-weight:700;"></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button id="tr_crash_recover_btn" class="tr-btn xs warn" type="button">↩️ 一键恢复到改动前</button>
            <button id="tr_crash_dismiss_btn" class="tr-btn xs sec" type="button">忽略并清除提示</button>
          </div>
        </div>

        <!-- 极简紧凑三合一折叠栏（把屏幕空间留给对话框与输入框） -->
        <div class="tr-mini-bar">
          <details id="tr_wb_card" class="tr-mini-fold">
            <summary id="tr_wb_summary">📚 世界书勾选与新建</summary>
            <div class="tr-mini-fold-body">
              <div class="tr-row" style="gap:5px;flex-wrap:nowrap;">
                <input id="tr_wb_search" class="tr-input" type="text" placeholder="🔍 搜索世界书或已展开条目..." style="flex:1;min-width:0;padding:4px 7px;font-size:11.5px;" />
                <button id="tr_wb_scan_btn" class="tr-btn xs" type="button" style="padding:3px 7px;font-size:11px;">🔄 扫描</button>
              </div>
              <div class="tr-row" style="gap:5px;flex-wrap:nowrap;">
                <input id="tr_target_book" class="tr-input" type="text" placeholder="输入新世界书名称..." style="flex:1;min-width:0;padding:4px 7px;font-size:11.5px;" />
                <button id="tr_ensure_book_btn" class="tr-btn xs ok" type="button" style="padding:3px 7px;font-size:11px;">＋ 新建书</button>
              </div>
              <div class="tr-row" style="gap:4px;">
                <span id="tr_wb_stat" class="tr-muted" style="font-size:11px;">尚未扫描</span>
                <div style="display:flex;gap:4px;">
                  <button id="tr_wb_sel_bound_btn" class="tr-btn xs sec" type="button" style="padding:2px 6px;font-size:10.5px;">仅勾当前书</button>
                  <button id="tr_wb_clear_sel_btn" class="tr-btn xs sec" type="button" style="padding:2px 6px;font-size:10.5px;">清空</button>
                </div>
              </div>
              <div id="tr_wb_list" class="tr-wb-list"></div>
              <div id="tr_wb_resizer" class="tr-v-resizer" title="上下拖动调节世界书列表高度"></div>
            </div>
          </details>

          <details id="tr_ctx_opt_card" class="tr-mini-fold">
            <summary>💬 附带聊天记录设置</summary>
            <div class="tr-mini-fold-body">
              <div class="tr-row">
                <label class="tr-chk"><input id="tr_inc_char" type="checkbox" /> 附带角色卡</label>
                <label class="tr-chk"><input id="tr_inc_books" type="checkbox" /> 发送已勾选世界书</label>
                <label class="tr-chk"><input id="tr_skip_greet" type="checkbox" /> 跳过第0楼</label>
                <label class="tr-chk"><input id="tr_clean_chat" type="checkbox" /> 深度清洗状态栏</label>
              </div>
              <div class="tr-grid-2">
                <label class="tr-label">附带聊天楼层
                  <select id="tr_floor_mode" class="tr-select">
                    <option value="none">不附带（省 Token）</option>
                    <option value="recent">附带最近 N 层</option>
                    <option value="range">自定义楼层区间</option>
                  </select>
                </label>
                <div id="tr_floor_params" style="display:flex;gap:6px;align-items:flex-end;"></div>
              </div>
              <label class="tr-label">额外屏蔽标签（可选，逗号分隔）
                <input id="tr_custom_strip_tags" class="tr-input" type="text" placeholder="已内置清洗 think/details/table/status..." />
              </label>
              <div id="tr_floor_preview" class="tr-muted"></div>
              <div id="tr_expert_card_picker" style="display:none;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed var(--tr-bd);">
                <strong id="tr_expert_card_summary" style="font-size:12px;">🧩 当前角色卡可读取模块</strong>
                <div class="tr-row">
                  <label class="tr-chk"><input id="tr_exp_mod_basic" type="checkbox" /> 基础设定</label>
                  <label class="tr-chk"><input id="tr_exp_mod_greet" type="checkbox" /> 开场白</label>
                  <label class="tr-chk"><input id="tr_exp_mod_regex" type="checkbox" /> <span id="tr_exp_regex_lbl">局部正则</span></label>
                  <label class="tr-chk"><input id="tr_exp_mod_scripts" type="checkbox" /> <span id="tr_exp_script_lbl">角色脚本/状态栏</span></label>
                  <label class="tr-chk"><input id="tr_exp_mod_vars" type="checkbox" /> 聊天变量</label>
                </div>
                <div id="tr_expert_card_meta" class="tr-muted"></div>
              </div>
            </div>
          </details>

        </div>

        <div class="tr-card">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <div class="ws-chat-tools">
              <strong style="white-space:nowrap;flex-shrink:0;">💬 策划工作台</strong>
              <span id="tr_chat_persona_slot"></span>
              <button id="tr_wb_budget_badge" type="button" title="点击查看当前上下文 Token 估算明细" style="margin-left:auto;flex-shrink:0;border:1px solid var(--tr-bd);background:transparent;border-radius:999px;padding:1px 7px;font-size:10.5px;line-height:1.5;cursor:pointer;color:var(--tr-muted);white-space:nowrap;font-variant-numeric:tabular-nums;">约 0 tok</button>
              <button id="tr_clear_chat_btn" class="tr-btn xs sec" type="button" style="flex-shrink:0;">清空</button>
            </div>
            <span id="tr_ctx_mem_stat" class="tr-muted" style="font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></span>
          </div>
          <div id="tr_wb_route_banner_host"></div>
          <div id="tr_chat_log" class="tr-chat-log"></div>
          <div id="tr_chat_resizer" class="tr-v-resizer" title="上下拖动调节 AI 回复框高度"></div>
          <div id="tr_att_bar" style="display:none;flex-wrap:wrap;gap:5px;align-items:center;"></div>
          <div id="tr_chat_handoff_banner" class="mkw-handoff-banner" style="display:none;"></div>
          <textarea id="tr_user_input" class="tr-textarea" placeholder="说出你想怎么改这张角色卡或世界书（例如：润色某角色性格、扩写背景故事、把勾选的两本世界书缝合整理、微调套皮外貌）..."></textarea>
          <div id="tr_input_resizer" class="tr-v-resizer" title="上下拖动调节输入框高度"></div>
          <div class="tr-row">
            <button id="tr_act_diagnose" class="tr-btn xs warn" type="button" style="display:none;" title="只读扫描全局正则、卡内局部正则/脚本/变量及最近2楼原始输出，定位掉状态栏或爆代码原因">🩺 一键排雷</button>
            <div style="display:flex;gap:5px;align-items:center;margin-left:auto;">
              <label class="tr-btn sec ws-attach ws-chat-attach" title="从相册选择参考图片发给策划" aria-label="添加参考图片"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9" r="1.5"/><path d="m4 17 5-4 3.5 3 4.5-5 4 4"/></svg><input id="tr_chat_attach" type="file" accept="image/*" multiple style="display:none;" />
              </label>
              <span id="tr_send_status" class="tr-muted" style="display:none;"></span>
              <button id="tr_stop_btn" class="tr-btn xs danger" type="button" style="display:none;">⏹ 停止</button>
              <button id="tr_send_btn" class="tr-btn sm" type="button">发送</button>
            </div>
          </div>

        </div>
      </div>

      <!-- TAB 3: 独立角色卡画廊（保持不变） -->
      <div class="tr-pane" data-pane="album">
        ${getAlbumPaneHtml()}
      </div>

      <!-- TAB 1: 统筹（预设与文件工坊，默认首页） -->
      <div class="tr-pane active" data-pane="preset">
        <div id="mkw_preset_mount" style="display:flex;flex-direction:column;flex:1 1 0%;min-height:0;height:100%;"></div>
      </div>

      <!-- TAB 4: 变量诊断（独立树状插件挂载点） -->
      <div class="tr-pane" data-pane="diag">
        <div id="mkw_diag_mount" style="display:flex;flex-direction:column;flex:1 1 0%;min-height:0;height:100%;"></div>
      </div>

      <!-- TAB 6: 运维（工坊氛围模式 + API + 破限 + 原始元文件自动备份） -->
      <div class="tr-pane" data-pane="settings">
        <details id="tr_persona_mode_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span>🎭 工坊氛围模式</span>
            <span id="tr_persona_mode_badge" class="tr-pill ok">幕后群像</span>
          </summary>
          <div style="display:flex;flex-direction:column;gap:7px;margin-top:8px;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button id="tr_persona_mode_on" class="tr-btn sm" type="button" style="flex:1;min-width:110px;">🎭 幕后群像</button>
              <button id="tr_persona_mode_off" class="tr-btn sm sec" type="button" style="flex:1;min-width:110px;">🛠️ 冷静工具人</button>
            </div>
            <div class="tr-muted" style="font-size:11.5px;line-height:1.5;">
              「幕后群像」（全员班底）下，统筹 / 策划 / 质检可随时切人并连通时间与后台台账；切到「冷静工具人」后立即关闭人设，恢复清爽中性口吻。
            </div>
          </div>
        </details>

        <details id="tr_api_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">🔌 API 对话接口配置</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="tr-row">
              <span class="tr-muted" style="font-size:12px;">连接模式</span>
              <select id="tr_api_mode" class="tr-select" style="width:auto;">
                <option value="custom">自定义 API（推荐·默认）</option>
                <option value="profile">复用酒馆连接预设（免 CORS）</option>
              </select>
            </div>

          <div id="tr_custom_api_box" style="display:flex;flex-direction:column;gap:8px;">
            <div class="tr-row" style="flex-wrap:wrap;gap:6px;">
              <select id="tr_ep_sel" class="tr-select" style="flex:1;min-width:120px;"></select>
              <button id="tr_ep_set_default" class="tr-btn sm ok" type="button">⭐ 设为默认</button>
              <button id="tr_ep_add" class="tr-btn sm sec" type="button">＋ 新增</button>
              <button id="tr_ep_del" class="tr-btn sm danger" type="button">删</button>
            </div>
            <div class="tr-grid-2">
              <label class="tr-label">配置名称
                <input id="tr_ep_name" class="tr-input" type="text" placeholder="如：自定义线路1" />
              </label>
              <label class="tr-label">Base URL（自动补全 /v1）
                <input id="tr_ep_url" class="tr-input" type="text" placeholder="https://your-relay.com/v1" />
              </label>
            </div>
            <label class="tr-label">API Key（仅存本机，导出酒馆设置时自动脱敏）
              <input id="tr_ep_key" class="tr-input" type="password" placeholder="sk-..." />
            </label>
            <div class="tr-row">
              <label class="tr-label" style="flex:1;">当前模型名称（可手填，或点右侧拉取后在下方选择）
                <input id="tr_ep_model" class="tr-input" type="text" placeholder="如：gemini-2.5-pro / claude-sonnet-4" />
              </label>
              <button id="tr_fetch_models_btn" class="tr-btn sm sec" type="button" style="align-self:flex-end;">🔄 拉取模型</button>
            </div>
            <div id="tr_model_picker_box" style="display:none;flex-direction:column;gap:6px;padding:8px;border-radius:10px;background:var(--tr-bg);border:1px solid var(--tr-bd);">
              <div class="tr-row" style="gap:6px;">
                <input id="tr_ep_model_filter" class="tr-input" type="text" placeholder="🔍 筛选已拉取的模型（如：claude / gemini / deepseek）..." style="flex:1;padding:6px 9px;font-size:12px;" />
                <span id="tr_ep_model_cnt" class="tr-muted"></span>
              </div>
              <select id="tr_ep_model_sel" class="tr-select"></select>
            </div>
            <div class="tr-grid-2">
              <label class="tr-label">温度 (Temperature)
                <input id="tr_ep_temp" class="tr-input" type="number" step="0.1" min="0" max="2" />
              </label>
              <label class="tr-label">最大输出 Token
                <input id="tr_ep_maxtok" class="tr-input" type="number" step="500" min="256" max="200000" />
              </label>
            </div>
            <div class="tr-muted">回复被拦腰截断时，把最大输出 Token 调大。</div>
            <div class="tr-row">
              <label class="tr-chk"><input id="tr_ep_stream" type="checkbox" /> 流式输出（边写边显示）</label>
              <label class="tr-chk"><input id="tr_ep_send_temp" type="checkbox" /> 发送温度</label>
              <label class="tr-chk"><input id="tr_ep_vision" type="checkbox" /> 支持识图</label>
              
            </div>
          </div>

          <div id="tr_profile_api_box" style="display:none;flex-direction:column;gap:8px;">
            <label class="tr-label">选择酒馆 Chat Completion 连接预设
              <select id="tr_st_profile_sel" class="tr-select"></select>
            </label>
            <div class="tr-muted">走酒馆内置转发，不切换主聊天模型，可避免跨域问题。</div>
          </div>

          <div class="tr-row">
            <span id="tr_api_test_msg" class="tr-muted"></span>
            <div style="display:flex;gap:6px;">
              <button id="tr_api_save_btn" class="tr-btn sm ok" type="button">💾 保存接口</button>
              <button id="tr_api_test_btn" class="tr-btn sm sec" type="button">⚡ 测试连通性</button>
            </div>
          </div>
          </div>
        </details>

        <!-- 破限预设管理（平级单选，全局默认与预设库） -->
        <details id="tr_jb_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">🛡️ 破限预设管理（全局默认）</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <select id="tr_jb_preset_sel" class="tr-input" style="font-size:12px;">
              <option value="">🛡️ 脚本内置破限（ToolCall）</option>
              <option value="none">🚫 不使用破限（纯直连）</option>
              <option value="__st_main_preset__">🔗 使用酒馆当前主预设</option>
            </select>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <button id="tr_jb_set_default" class="tr-btn xs ok" type="button">⭐ 设为全局默认</button>
              <label class="tr-btn xs sec" style="cursor:pointer;margin:0;">📥 导入预设 (.json)<input id="tr_jb_preset_import" type="file" accept=".json,application/json" style="display:none;" /></label>
              <button id="tr_jb_preset_export" class="tr-btn xs sec" type="button">📤 导出预设</button>
              <button id="tr_jb_preset_del" class="tr-btn xs danger" type="button" style="display:none;">🗑 删除所选预设</button>
            </div>
            <div id="tr_jb_preset_meta" class="tr-muted" style="font-size:11.5px;"></div>
            <div style="border-top:1px dashed var(--tr-bd,rgba(128,128,128,.25));padding-top:6px;display:flex;flex-direction:column;gap:4px;">
              <label class="tr-chk"><input id="tr_jb_trim" type="checkbox" /> 压缩内置破限数字流灌水（省 Token）</label>
              <label class="tr-chk"><input id="tr_jb_preset_regex" type="checkbox" /> 按酒馆提示词正则处理预设内容</label>
            </div>
          </div>
        </details>

        <!-- 各部门独立路由与工作记录（全下拉紧凑排版 + 显式保存应用） -->
        <details id="tr_routing_card" class="tr-card">
          <summary id="tr_routing_summary" style="cursor:pointer;font-weight:700;font-size:13px;">🎛️ 各部门路由与工作记录</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <label class="tr-label">1. 选择部门 / 线路（各部门独立配置）
              <select id="tr_rt_mod_sel" class="tr-select" style="font-size:12px;">
                <option value="preset">📑 统筹（独立工作记录）</option>
                <option value="card_mod">🛠️ 策划（独立工作记录）</option>
                <option value="diag">🩺 质检（独立工作记录）</option>
                <option value="taopi">🎭 选角（无工作记录）</option>
              </select>
            </label>
            <div class="tr-grid-2">
              <label class="tr-label">2. API 线路
                <select id="tr_rt_api_sel" class="tr-select" style="font-size:12px;"></select>
              </label>
              <label class="tr-label">3. 破限预设
                <select id="tr_rt_preset_sel" class="tr-select" style="font-size:12px;"></select>
              </label>
            </div>
            <div id="tr_rt_no_mem_tip" class="tr-muted" style="display:none;font-size:11px;padding:5px 8px;border:1px dashed var(--tr-bd);border-radius:7px;">
              🎭 选角为单次匹配写入，不保留对话框工作记录，无记录处理项。
            </div>
            <div id="tr_rt_mem_box" style="display:none;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--tr-bd);border-radius:9px;background:var(--tr-bg);">
              <div id="tr_rt_mem_hint" class="tr-muted" style="font-size:11px;line-height:1.4;">⏱️ 后台自动触发（无需手动点击）：超出设定轮数后自动处理早期记录。</div>
              <div class="tr-grid-2">
                <label class="tr-label">工作记录处理方式
                  <select id="tr_rt_mem_mode" class="tr-select" style="font-size:12px;">
                    <option value="disabled">🚫 仅截断（推荐 · 0请求）</option>
                    <option value="local">⚡ 本地提取 (0请求)</option>
                    <option value="ai">🤖 AI 自动总结</option>
                  </select>
                </label>
                <label class="tr-label"><span id="tr_rt_mem_rounds_lbl">保留最近工作轮数</span>
                  <select id="tr_rt_mem_rounds" class="tr-select" style="font-size:12px;">
                    <option value="10">每满 10 轮</option>
                    <option value="15">每满 15 轮</option>
                    <option value="25">每满 25 轮（推荐）</option>
                    <option value="40">每满 40 轮</option>
                    <option value="60">每满 60 轮</option>
                  </select>
                </label>
              </div>
            </div>
            <details id="tr_rt_overview_details" class="tr-sub-details">
              <summary>📂 当前各模块生效一览（子目录）</summary>
              <div id="tr_rt_overview_body" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:11px;"></div>
            </details>
            <div class="tr-row">
              <div style="display:flex;gap:5px;">
                <button id="tr_rt_reset_btn" class="tr-btn xs sec" type="button">↺ 重置</button>
                <button id="tr_rt_test_btn" class="tr-btn xs sec" type="button">⚡ 检验</button>
              </div>
              <button id="tr_rt_save_btn" class="tr-btn xs ok" type="button">✅ 已保存应用</button>
            </div>
          </div>
        </details>

        <!-- 合并：全员个人长期记忆 + 日常闲聊统一 API 分流 -->
        <details id="tr_persona_mem_card" class="tr-card">
          <summary id="tr_pmem_summary" style="cursor:pointer;font-weight:700;font-size:13px;">🧠 全员长期记忆与闲聊分流</summary>
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:8px;">
            <div style="padding:8px;border-radius:10px;background:var(--tr-soft);border:1px solid var(--tr-bd);display:flex;flex-direction:column;gap:7px;">
              <div style="font-size:12px;font-weight:700;">🧠 个人长期记忆（跨卡累计）</div>
              <div id="tr_pmem_status_box" class="tr-muted" style="font-size:11px;line-height:1.45;padding:6px 8px;border:1px dashed var(--tr-bd);border-radius:7px;"></div>
              <div class="tr-grid-2">
                <label class="tr-label">1. 全员统一管理方式
                  <select id="tr_pmem_mode_sel" class="tr-select" style="font-size:12px;">
                    <option value="local">⚡ 脚本本地滚动保留（0请求）</option>
                    <option value="ai">🤖 AI 自动封存回忆卡（三层记忆）</option>
                  </select>
                </label>
                <label class="tr-label">2. 每人跨卡触发周期
                  <select id="tr_pmem_cycle_sel" class="tr-select" style="font-size:12px;">
                    <option value="20">满 20 轮</option>
                    <option value="30">满 30 轮</option>
                    <option value="50">满 50 轮（推荐）</option>
                    <option value="80">满 80 轮</option>
                    <option value="100">满 100 轮</option>
                  </select>
                </label>
              </div>
              <button type="button" id="tr_pmem_save_btn" class="tr-btn xs" style="width:100%;height:30px;min-height:0;padding:0 10px;font-size:12px;border-radius:8px;justify-content:center;">💾 保存配置</button>
              <div style="display:flex;flex-direction:column;gap:6px;background:var(--tr-bg);padding:7px;border-radius:8px;border:1px solid var(--tr-bd);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--tr-muted);">
                  <span>记忆与好感数据管理</span>
                  <span>含未压缩原话与羁绊</span>
                </div>
                <select id="tr_pmem_target_sel" class="tr-select" style="width:100%;height:30px;min-height:0;font-size:12px;padding:0 9px;border-radius:8px;" title="选择导出、导入或删除的对象（所有人或单个同事）">
                  <option value="all">👥 所有人（全员）</option>
                </select>
                <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;">
                  <button type="button" id="tr_pmem_export_btn" class="tr-btn xs sec" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="导出所选对象的未压缩私聊、回忆卡与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M8 10.5V3M5.2 5.8L8 3l2.8 2.8"/><path d="M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2"/></svg><span>导出</span></button>
                  <button type="button" id="tr_pmem_import_btn" class="tr-btn xs sec" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="从备份 JSON 恢复所选对象的个人记忆与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M8 3.5V11M5.2 8.2L8 11l2.8-2.8"/><path d="M3 12.5h10"/></svg><span>导入</span></button>
                  <button type="button" id="tr_pmem_clear_all_btn" class="tr-btn xs danger" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="永久物理删除所选对象的跨卡个人记忆与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg><span>删除</span></button>
                </div>
                <input type="file" id="tr_pmem_import_file" accept=".json,application/json" style="display:none;" />
              </div>
              <details id="tr_pmem_progress_details" class="tr-sub-details">
                <summary>📋 全员记忆累计进度一览（只读）</summary>
                <div id="tr_pmem_progress_body" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:11px;"></div>
              </details>
            </div>
            <div style="padding:8px;border-radius:10px;background:var(--tr-soft);border:1px solid var(--tr-bd);display:flex;flex-direction:column;gap:7px;">
              <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:700;cursor:pointer;"><span id="tr_casual_summary">💬 日常闲聊统一 API 分流（三部门通用）</span><input type="checkbox" id="tr_casual_enabled" /></label>
              <div id="tr_casual_status_box" class="tr-muted" style="font-size:11px;line-height:1.45;padding:6px 8px;border:1px dashed var(--tr-bd);border-radius:7px;"></div>
              <div id="tr_casual_fields" style="display:none;flex-direction:column;gap:7px;">
                <label class="tr-label">1. 闲聊专用 API 端点（默认空 = 兜底走各模块原模型）
                  <select id="tr_casual_api_sel" class="tr-select" style="font-size:12px;"></select>
                </label>
                <label class="tr-label">2. 工作 / 闲聊自动判别方式
                  <select id="tr_casual_mode_sel" class="tr-select" style="font-size:12px;">
                    <option value="local">⚡ 本地规则直通（严格单次请求 · 0额外延迟）</option>
                  </select>
                </label>
                <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;cursor:pointer;">
                  <span>3. 闲聊模型支持看图（关闭时带图闲聊借工作模型看图，仍走轻量闲聊）</span>
                  <input type="checkbox" id="tr_casual_vision" checked />
                </label>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                <button type="button" id="tr_casual_save_btn" class="tr-btn xs" style="width:100%;height:30px;min-height:0;padding:0 8px;font-size:12px;border-radius:8px;justify-content:center;">💾 保存闲聊配置</button>
                <button type="button" id="tr_casual_clear_btn" class="tr-btn xs sec" style="width:100%;height:30px;min-height:0;padding:0 8px;font-size:12px;border-radius:8px;justify-content:center;">清空配置（恢复兜底）</button>
              </div>
            </div>
          </div>
        </details>

        <!-- 合并：当前角色卡原始元文件备份 + 世界书操作回滚快照（下拉紧凑版） -->
        <details id="tr_backup_snap_card" class="tr-card">
          <summary id="tr_backup_snap_summary" style="cursor:pointer;font-weight:700;font-size:13px;">💾 备份与回滚快照</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <details id="tr_origin_card" class="tr-sub-details">
              <summary id="tr_origin_summary">🗄️ 当前角色卡原始元文件备份</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                <div class="tr-row">
                  <span id="tr_origin_card_status" class="tr-muted" style="font-size:11.5px;">检测当前角色卡备份状态...</span>
                  <div style="display:flex;gap:5px;">
                    <button id="tr_origin_seal_now" class="tr-btn xs ok" type="button">📦 封存本卡</button>
                    <button id="tr_origin_refresh" class="tr-btn xs sec" type="button">🔄 刷新</button>
                  </div>
                </div>
                <div class="tr-muted" style="font-size:11px;">打开幕后工坊时会自动为当前角色卡静默封存 1 份原始元文件（每张卡仅留最初 1 份，不会重复覆盖），防误还原其他卡。</div>
                <div id="tr_origin_list" style="display:flex;flex-direction:column;gap:6px;"></div>
              </div>
            </details>

            <details id="tr_snap_card" class="tr-sub-details">
              <summary id="tr_snap_summary">↩️ 世界书操作回滚快照（最近 5 条）</summary>
              <div style="display:flex;flex-direction:column;gap:7px;margin-top:8px;">
                <div class="tr-row">
                  <select id="tr_snap_sel" class="tr-select" style="flex:1;min-width:0;font-size:12px;"></select>
                  <button id="tr_snap_refresh" class="tr-btn xs sec" type="button" title="刷新快照">🔄</button>
                </div>
                <div id="tr_snap_preview" class="tr-muted" style="font-size:11px;line-height:1.4;"></div>
                <div class="tr-row">
                  <div style="display:flex;gap:5px;">
                    <button id="tr_snap_rb_one" class="tr-btn xs sec" type="button">↩ 回滚选中</button>
                    <button id="tr_snap_del_one" class="tr-btn xs danger" type="button">🗑 删除选中</button>
                  </div>
                  <button id="tr_snap_clear_all" class="tr-btn xs danger" type="button">清空全部</button>
                </div>
              </div>
            </details>

            <details id="tr_wipe_card" class="tr-sub-details">
              <summary id="tr_wipe_summary" style="color:#b91c1c;">🧹 清空脚本本地数据</summary>
              <div class="mkw-wipe-box">
                <div class="mkw-wipe-usage">
                  <div class="mkw-wipe-utop">
                    <span class="tr-muted" style="font-size:11px;">本地占用（3 个独立库 + 专属缓存）</span>
                    <strong id="tr_wipe_usage_val" style="font-size:11.5px;font-variant-numeric:tabular-nums;">计算中…</strong>
                  </div>
                  <div class="mkw-wipe-bar">
                    <div id="tr_wipe_seg_chat" class="mkw-wipe-seg" style="width:35%;background:#2563eb;"></div>
                    <div id="tr_wipe_seg_album" class="mkw-wipe-seg" style="width:35%;background:#059669;"></div>
                    <div id="tr_wipe_seg_snap" class="mkw-wipe-seg" style="width:20%;background:#7c3aed;"></div>
                    <div id="tr_wipe_seg_api" class="mkw-wipe-seg" style="width:10%;background:#d97706;opacity:0.35;"></div>
                  </div>
                  <div class="mkw-wipe-lgrid">
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#2563eb;"></span>聊天与全员记忆</span><span id="tr_wipe_sz_chat">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#059669;"></span>图库与外置库</span><span id="tr_wipe_sz_album">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#7c3aed;"></span>快照与热更缓存</span><span id="tr_wipe_sz_snap">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#d97706;"></span>API 与模型配置</span><span id="tr_wipe_sz_api">保留</span></div>
                  </div>
                </div>

                <div class="mkw-wipe-mode-row">
                  <span style="font-weight:600;font-size:11.5px;">清理范围</span>
                  <div class="mkw-wipe-seg-grp" role="group">
                    <button type="button" id="tr_wipe_mode_keep" class="mkw-wipe-seg-btn is-active" data-wmode="keep_api">保留 API 配置</button>
                    <button type="button" id="tr_wipe_mode_all" class="mkw-wipe-seg-btn" data-wmode="wipe_all">全部清空</button>
                  </div>
                </div>

                <div id="tr_wipe_scope_grid" class="mkw-wipe-sgrid">
                  <div class="mkw-wipe-scell is-wipe"><span>聊天记录与压缩</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>全员记忆与羁绊</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>原始卡与回滚快照</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>图库与外置知识库</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>热更包与诊断日志</span><span class="mkw-wipe-st">清空</span></div>
                  <div id="tr_wipe_api_cell" class="mkw-wipe-scell is-keep"><span>API 密钥与路由</span><span id="tr_wipe_api_st" class="mkw-wipe-st">保留</span></div>
                </div>

                <div class="mkw-wipe-safe">🛡️ 仅删除《幕后工坊》自身缓存与配置，绝不触碰酒馆本体的角色卡、世界书、预设与聊天记录。</div>

                <div class="tr-muted">备份含配置、工坊预设和全员记忆，请妥善保管。密钥、图库和角色卡快照不包含在内。</div>
                <div id="tr_wipe_footer_idle" class="tr-row" style="gap:6px;flex-wrap:wrap;">
                  <button type="button" id="tr_wipe_export_btn" class="tr-btn xs sec">📦 导出备份</button>
                  <button type="button" id="tr_wipe_import_btn" class="tr-btn xs sec">📥 导入备份</button>
                  <input type="file" id="tr_wipe_import_file" accept=".json,application/json" hidden />
                  <button type="button" id="tr_wipe_ask_btn" class="tr-btn xs mkw-wipe-btn-red">🗑 一键清空数据</button>
                </div>

                <div id="tr_wipe_confirm_box" class="mkw-wipe-confirm" style="display:none;">
                  <div id="tr_wipe_confirm_title" class="mkw-wipe-confirm-hd">输入「清空」以确认删除脚本本地数据（保留 API）</div>
                  <div class="mkw-wipe-confirm-row">
                    <input type="text" id="tr_wipe_confirm_inp" class="tr-input" placeholder="输入 清空 解锁" autocomplete="off" />
                    <button type="button" id="tr_wipe_cancel_btn" class="tr-btn xs sec">取消</button>
                    <button type="button" id="tr_wipe_exec_btn" class="tr-btn xs mkw-wipe-btn-red" disabled>确认清空</button>
                  </div>
                </div>
              </div>
            </details>
          </div>
        </details>

        <!-- 请求诊断日志（仅本地保留最近 20 条脱敏记录，默认折叠不占屏） -->
        <details id="tr_api_log_card" class="tr-card">
          <summary id="tr_api_log_summary" style="cursor:pointer;font-weight:700;font-size:13px;">📋 请求诊断日志（最近 0 条）</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="tr-row">
              <span class="tr-muted" style="font-size:11.5px;">仅本地保留最近 20 次请求，自动脱敏且绝不记录 API Key</span>
              <div style="display:flex;gap:5px;">
                <button id="tr_api_log_copy" class="tr-btn xs sec" type="button">📋 复制最新错误</button>
                <button id="tr_api_log_refresh" class="tr-btn xs sec" type="button">🔄 刷新</button>
                <button id="tr_api_log_clear" class="tr-btn xs danger" type="button">清空</button>
              </div>
            </div>
            <div id="tr_api_log_list" style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto;"></div>
          </div>
        </details>

      </div>
    </div>

    <div id="tr_resize_handle" class="tr-resize-handle" title="按住左下角拖动缩放窗口大小"></div>

    <!-- 通用应用内文本输入弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_inapp_prompt_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:380px;">
        <div class="tr-row">
          <strong id="tr_inapp_prompt_title" style="font-size:13px;">输入内容</strong>
          <button id="tr_inapp_prompt_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <input id="tr_inapp_prompt_input" class="tr-input" type="text" autocomplete="off" />
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_inapp_prompt_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_inapp_prompt_ok" class="tr-btn sm" type="button">确定</button>
        </div>
      </div>
    </div>

    <!-- 通用应用内二次确认弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_llme_del_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:380px;">
        <div class="tr-row">
          <strong id="tr_llme_del_title" style="font-size:13px;">⚠️ 二次确认删除</strong>
          <button id="tr_llme_del_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div id="tr_llme_del_msg" style="font-size:12.5px;line-height:1.55;"></div>
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_llme_del_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_llme_del_ok" class="tr-btn sm danger" type="button">🗑 确认删除</button>
        </div>
      </div>
    </div>

    <!-- 世界书单条查看与编辑弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_wb_edit_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:520px;">
        <div class="tr-row">
          <strong id="tr_wb_edit_title" style="font-size:13px;">✏️ 查看 / 编辑世界书条目</strong>
          <button id="tr_wb_edit_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <label class="tr-label">条目标题
          <input id="tr_wb_edit_comment" class="tr-input" type="text" />
        </label>
        <label class="tr-label">触发关键词（用逗号或 / 分隔）
          <input id="tr_wb_edit_keys" class="tr-input" type="text" placeholder="如：林晚, 晚晚" />
        </label>
        <label class="tr-chk"><input id="tr_wb_edit_enabled" type="checkbox" /> 启用该条目</label>
        <label class="tr-label ws-editor-text"><span class="ws-wordcount">条目正文<span id="tr_wb_edit_chars" class="tr-muted" style="font-weight:400;"></span></span>
          <textarea id="tr_wb_edit_content" class="tr-textarea" style="min-height:140px;max-height:42vh;max-height:42dvh;overflow-y:auto;line-height:1.5;"></textarea>
        </label>
        <div class="tr-muted" style="font-size:11px;">保存后同步更新列表和 AI 上下文。可在「运维」中还原保存前的快照。</div>
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_wb_edit_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_wb_edit_save" class="tr-btn sm ok" type="button">保存修改</button>
        </div>
      </div>
    </div>

    <!-- 子弹窗 1：详细 Diff 审阅（点消息上的「详情」时打开） -->
    <div id="tr_review_mask" class="tr-sub-mask">
      <div class="tr-sub-sheet">
        <div class="tr-row">
          <strong id="tr_review_title">📋 改动详情与手动勾选</strong>
          <button id="tr_review_close" class="tr-btn sm sec" type="button">✕ 关闭</button>
        </div>
        <div id="tr_review_summary" class="tr-muted"></div>
        <div id="tr_review_list" class="tr-sub-scroll"></div>
        <div class="tr-row">
          <button id="tr_review_sel_all" class="tr-btn sm sec" type="button">全选/取消</button>
          <button id="tr_review_apply" class="tr-btn ok" type="button">应用所选改动</button>
        </div>
      </div>
    </div>

    <!-- 子弹窗 3：专家模式首次应用元文件自动封存确认 -->
    <div id="tr_origin_confirm_mask" class="tr-sub-mask">
      <div class="tr-sub-sheet">
        <div class="tr-row">
          <strong>🗄️ 首次角色卡改动 · 自动封存原始元文件</strong>
          <button id="tr_origin_confirm_cancel" class="tr-btn sm sec" type="button">✕ 取消</button>
        </div>
        <div style="font-size:12.5px;line-height:1.55;">
          检测到本角色卡尚未建立「原始元文件」封存。<br/>
          首次应用前，插件会自动将当前<strong>未改动前的整张角色卡、关联世界书以及当前聊天记录原生副本</strong>打包封存（永久保留，仅手动删除）。<br/>
          <span style="color:var(--tr-warn);font-weight:700;">⏱ 提示：若聊天记录较大（几十 MB），备份可能耗时数秒或短暂卡顿，请耐心等待勿强退。即使中途意外卡死/闪退，重启后打开插件也会自动提示一键恢复到改动前。</span>
        </div>
        <label class="tr-label">元文件备注（可修改，方便日后辨认）
          <input id="tr_origin_note_input" class="tr-input" type="text" value="首次改动前自动封存" />
        </label>
        <div class="tr-row" style="justify-content:flex-end;">
          <button id="tr_origin_confirm_no" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_origin_confirm_ok" class="tr-btn ok" type="button">备份并应用改动</button>
        </div>
      </div>
    </div>

  `;

  backdrop.appendChild(modal);
  (topDoc.documentElement || topDoc.body).appendChild(backdrop);
  // 性能优化：质检部门移出首次打开同步挂载路径，优先切到「质检」时按需挂载，或等首帧完全绘制空闲后静默挂载
  if (_diagMountTimerId) { clearTimeout(_diagMountTimerId); _diagMountTimerId = null; }
  if (_diagMountIdleId !== null) {
    try { getTopWin()?.cancelIdleCallback?.(_diagMountIdleId); } catch {}
    _diagMountIdleId = null;
  }
  _diagMountTimerId = scheduleWorkbenchTimer(() => {
    _diagMountTimerId = null;
    if (_diagMounted || !modal || modal.isConnected === false) return;
    const ric = getTopWin()?.requestIdleCallback;
    if (typeof ric === 'function') {
      _diagMountIdleId = ric(() => {
        _diagMountIdleId = null;
        if (_diagMounted || !modal || modal.isConnected === false) return;
        ensureDiagMounted(modal);
      }, { timeout: 2500 });
    } else {
      ensureDiagMounted(modal);
    }
  }, typeof getTopWin()?.requestAnimationFrame === 'function' ? 1200 : 60);
  try {
    const presetMount = modal.querySelector('#mkw_preset_mount');
    if (presetMount && typeof MKW_PresetStudioUi !== 'undefined') {
      MKW_PresetStudioUi.mount(presetMount);
    }
  } catch (e) { console.warn('[MKW] preset_studio mount err:', e); }

  vpResizeHandler = () => {
    if (backdrop.classList.contains('open')) syncViewportBox();
  };
  try {
    topWin.addEventListener('resize', vpResizeHandler);
    if (topWin.visualViewport) {
      topWin.visualViewport.addEventListener('resize', vpResizeHandler);
      topWin.visualViewport.addEventListener('scroll', vpResizeHandler);
    }
    // 兼容安卓 WebView 软键盘收起后漏发末帧 visualViewport resize，输入失焦后多阶段校准恢复弹窗全高
    modal.addEventListener('focusout', (ev) => {
      const tag = String(ev?.target?.tagName || '').toLowerCase();
      if (tag !== 'textarea' && tag !== 'input' && tag !== 'select') return;
      [180, 320, 520].forEach((ms) => {
        scheduleWorkbenchTimer(() => {
          if (backdrop.classList.contains('open')) syncViewportBox();
        }, ms);
      });
    });
  } catch {}

  setupDragAndResize(modal);
  bindModalEvents(modal);
}

// ==================== 世界书扫描与条目树勾选器 ====================
function ensureWbSelectionsObj(targetCfg = cfg) {
  if (!targetCfg.context || typeof targetCfg.context !== 'object') targetCfg.context = {};
  if (!targetCfg.context.worldbookSelections || typeof targetCfg.context.worldbookSelections !== 'object') {
    targetCfg.context.worldbookSelections = {};
    const { boundBook } = getCurrentCharInfo();
    if (boundBook) {
      targetCfg.context.worldbookSelections[boundBook] = { all: true, uids: [] };
    }
  }
  return targetCfg.context.worldbookSelections;
}

async function scanAllWorldbooks(modal, notify = false) {
  const names = await listWorldbookNames();
  scannedBookNames = Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const curCharKey = `${charName || ''}::${boundBook || ''}`;
  if (!char) {
    lastSyncedCharKey = '';
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.worldbookSelections = {};
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    if (notify) showToast('⚠️ 当前未选择角色卡，已取消勾选所有世界书');
    return;
  }

  // 首次打开或切换了角色卡时，仅默认勾选当前角色卡自身绑定的世界书（避免残留上一张卡的勾选）
  const wasFirstSyncForSession = lastSyncedCharKey === null || lastSyncedCharKey !== curCharKey;
  if (cfg.context.worldbookSelections === null || wasFirstSyncForSession) {
    const shouldResetForChar = cfg.context.worldbookSelections === null || (lastSyncedCharKey !== null && lastSyncedCharKey !== curCharKey);
    lastSyncedCharKey = curCharKey;
    if (shouldResetForChar) {
      const nextSel = {};
      if (boundBook && scannedBookNames.includes(boundBook)) {
        nextSel[boundBook] = { all: true, uids: [] };
      }
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.worldbookSelections = nextSel;
      }, { fieldGroup: 'context' });
    }
  }

  // 清理已不存在的世界书勾选残留（例如还没创建或已被删除的书）
  if (cfg.context.worldbookSelections && typeof cfg.context.worldbookSelections === 'object' && scannedBookNames.length > 0) {
    let pruned = false;
    for (const k of Object.keys(cfg.context.worldbookSelections)) {
      if (!scannedBookNames.includes(k)) {
        delete cfg.context.worldbookSelections[k];
        pruned = true;
      }
    }
    // 仅在首次加载或切换角色卡时，若勾选里全是别的卡的书且不包含当前绑定书，才重置为当前绑定书（切换页签回改卡时不覆盖用户手动勾选）
    if (wasFirstSyncForSession && !notify && Object.keys(cfg.context.worldbookSelections).length > 0 && boundBook && !cfg.context.worldbookSelections[boundBook]) {
      cfg.context.worldbookSelections = {};
      if (scannedBookNames.includes(boundBook)) {
        cfg.context.worldbookSelections[boundBook] = { all: true, uids: [] };
      }
      pruned = true;
    }
    if (pruned) {
      const nextSel = { ...cfg.context.worldbookSelections };
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.worldbookSelections = nextSel;
      }, { fieldGroup: 'context' });
    }
  }

  renderWorldbookPicker(modal);
  if (notify) showToast(`📚 已扫描到 ${scannedBookNames.length} 本世界书`);
}

const _uiTextTokCache = new Map();
const UI_TEXT_TOK_CACHE_MAX = 2000;
function estimateTextTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const useCache = s.length >= 64 && s.length <= 400000;
  if (useCache) {
    const hit = _uiTextTokCache.get(s);
    if (hit !== undefined) return hit;
  }
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++;
    } else {
      other++;
    }
  }
  const tok = Math.round(cjk * 0.85 + other * 0.28);
  if (useCache) {
    if (_uiTextTokCache.size >= UI_TEXT_TOK_CACHE_MAX) {
      const dropN = Math.ceil(UI_TEXT_TOK_CACHE_MAX / 4);
      let d = 0;
      for (const k of _uiTextTokCache.keys()) {
        _uiTextTokCache.delete(k);
        if (++d >= dropN) break;
      }
    }
    _uiTextTokCache.set(s, tok);
  }
  return tok;
}

function formatTokenCount(tokens) {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 10000) {
    return `${(n / 10000).toFixed(2).replace(/\.?0+$/, '')}w`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(n);
}

const wbLoadingTokenSet = new Set();
function hydrateSelectedBooksForTokens(modal) {
  const sel = cfg.context.worldbookSelections || {};
  const missing = [];
  for (const [bName, s] of Object.entries(sel)) {
    if (!s) continue;
    if (!s.all && (!Array.isArray(s.uids) || s.uids.length === 0)) continue;
    if (!wbEntriesCache.has(bName) && !wbLoadingTokenSet.has(bName)) {
      missing.push(bName);
    }
  }
  if (missing.length === 0) return;
  missing.forEach((b) => wbLoadingTokenSet.add(b));
  Promise.all(missing.map(async (bName) => {
    try {
      const data = await loadWorldbookData(bName);
      const arr = sortEntriesInHostOrder(data.entries);
      wbEntriesCache.set(bName, arr);
    } catch {
      wbEntriesCache.set(bName, []);
    } finally {
      wbLoadingTokenSet.delete(bName);
    }
  })).then(() => {
    const needFullRender = missing.some((b) => expandedBooks.has(b));
    if (needFullRender) {
      renderWorldbookPicker(modal);
    } else {
      syncWorldbookSummaryDom(modal);
      missing.forEach((b) => syncWorldbookItemDom(modal, b, false));
    }
    updateWbBudgetBadge(modal);
  });
}

function computeWorldbookBadgeText(bName, s, cached) {
  const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  if (isChecked) {
    if (s.all) {
      return cached ? `全选 ${cached.filter((e) => !e.disable).length}/${cached.length}` : '默认全选';
    }
    return `已选 ${s.uids.length}${cached ? `/${cached.length}` : ''}条`;
  }
  return cached ? `${cached.length}条` : '';
}

function syncWorldbookSummaryDom(modal) {
  const statEl = modal.querySelector('#tr_wb_stat');
  const sumEl = modal.querySelector('#tr_wb_summary');
  const selSummary = getSelectedSummaryText();
  if (sumEl) sumEl.textContent = `📚 世界书勾选（${selSummary}）`;
  if (statEl) statEl.textContent = `共 ${scannedBookNames.length} 本 · ${selSummary}`;
}

function syncWorldbookItemDom(modal, bName, syncEntries = true) {
  const listEl = modal.querySelector('#tr_wb_list');
  if (!listEl) return;
  const selMap = cfg.context.worldbookSelections || {};
  const s = selMap[bName];
  const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  const cached = wbEntriesCache.get(bName);
  const badgeText = computeWorldbookBadgeText(bName, s, cached);

  const items = listEl.querySelectorAll('.tr-wb-item');
  let itemEl = null;
  for (const el of items) {
    if (el.getAttribute('data-book') === bName) {
      itemEl = el;
      break;
    }
  }
  if (itemEl) {
    itemEl.classList.toggle('checked', isChecked);
    const bookChk = itemEl.querySelector('.tr-wb-book-chk');
    if (bookChk) bookChk.checked = isChecked;
    const badgeEl = itemEl.querySelector('.tr-wb-badge');
    if (badgeEl) {
      badgeEl.textContent = badgeText;
      badgeEl.style.display = badgeText ? '' : 'none';
      badgeEl.classList.toggle('ok', isChecked);
    }
    if (syncEntries && cached) {
      const uidSet = new Set((s && Array.isArray(s.uids)) ? s.uids.map(Number) : []);
      const entryByUid = new Map(cached.map((e) => [Number(e.uid), e]));
      itemEl.querySelectorAll('.tr-wb-entry-chk').forEach((chk) => {
        const uid = Number(chk.getAttribute('data-uid'));
        const ent = entryByUid.get(uid);
        const entryChecked = Boolean(s && (s.all ? !(ent && ent.disable) : uidSet.has(uid)));
        if (chk.checked !== entryChecked) chk.checked = entryChecked;
      });
    }
  }

  hydrateSelectedBooksForTokens(modal);
  syncWorldbookSummaryDom(modal);
}

function getSelectedSummaryText() {
  const sel = cfg.context.worldbookSelections || {};
  let bookCnt = 0;
  let totalEntries = 0;
  let totalTokens = 0;
  let hasLoading = false;
  for (const [bName, s] of Object.entries(sel)) {
    if (!s) continue;
    if (!s.all && (!Array.isArray(s.uids) || s.uids.length === 0)) continue;
    bookCnt++;
    const cached = wbEntriesCache.get(bName);
    if (!cached) {
      hasLoading = true;
      continue;
    }
    let picked;
    if (s.all) {
      picked = cached.filter((e) => !e.disable);
    } else {
      const uSet = new Set(s.uids.map(Number));
      picked = cached.filter((e) => uSet.has(Number(e.uid)));
    }
    totalEntries += picked.length;
    for (const e of picked) {
      const kStr = Array.isArray(e.key) ? e.key.join(', ') : '';
      totalTokens += estimateTextTokens(`${e.comment || ''} ${kStr} ${e.content || ''}`);
    }
  }
  if (bookCnt === 0) return '未勾选世界书 · 约0 token';
  const tokStr = hasLoading ? '计算token中...' : `约${formatTokenCount(totalTokens)} token`;
  return `已选 ${bookCnt} 本${!hasLoading ? `(${totalEntries}条)` : ''} · ${tokStr}`;
}

function renderWorldbookPicker(modal) {
  const listEl = modal.querySelector('#tr_wb_list');
  if (!listEl) return;
  const prevListScrollTop = listEl.scrollTop || 0;
  const outerTrBody = modal.querySelector('.tr-body');
  const prevOuterScrollTop = outerTrBody ? (outerTrBody.scrollTop || 0) : 0;

  const selMap = cfg.context.worldbookSelections || {};
  const { boundBook } = getCurrentCharInfo();
  const q = (modal.querySelector('#tr_wb_search')?.value || '').trim().toLowerCase();

  hydrateSelectedBooksForTokens(modal);
  syncWorldbookSummaryDom(modal);

  if (scannedBookNames.length === 0) {
    listEl.innerHTML = '<div class="tr-muted" style="padding:6px;">点击「🔄 扫描」列出所有世界书。</div>';
    return;
  }

  const matchedBooks = scannedBookNames.filter((bName) => {
    if (!q) return true;
    if (bName.toLowerCase().includes(q)) return true;
    const entries = wbEntriesCache.get(bName);
    if (entries) {
      return entries.some((e) =>
        String(e.comment || '').toLowerCase().includes(q)
        || (Array.isArray(e.key) && e.key.some((k) => String(k).toLowerCase().includes(q))),
      );
    }
    return false;
  });

  // 排序优先级：当前绑定书置顶 -> 已勾选的世界书置顶 -> 其余按名称排序
  const isBookSelected = (name) => {
    const s = selMap[name];
    return Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  };
  matchedBooks.sort((a, b) => {
    if ((a === boundBook) !== (b === boundBook)) return a === boundBook ? -1 : 1;
    const aSel = isBookSelected(a);
    const bSel = isBookSelected(b);
    if (aSel !== bSel) return aSel ? -1 : 1;
    return a.localeCompare(b, 'zh-CN');
  });

  if (matchedBooks.length === 0) {
    listEl.innerHTML = '<div class="tr-muted" style="padding:6px;">没有匹配该搜索词的世界书或条目。</div>';
    return;
  }

  listEl.innerHTML = matchedBooks.map((bName) => {
    const s = selMap[bName];
    const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
    const isExp = expandedBooks.has(bName);
    const cached = wbEntriesCache.get(bName);
    const badge = computeWorldbookBadgeText(bName, s, cached);

    let entriesHtml = '';
    if (isExp) {
      if (!cached) {
        entriesHtml = '<div class="tr-wb-entries"><div class="tr-muted" style="font-size:11px;">正在加载条目...</div></div>';
      } else if (cached.length === 0) {
        entriesHtml = '<div class="tr-wb-entries"><div class="tr-muted" style="font-size:11px;">该世界书为空（0 条目）</div></div>';
      } else {
        const uidSet = new Set((s && Array.isArray(s.uids)) ? s.uids.map(Number) : []);
        const visibleEntries = q && !bName.toLowerCase().includes(q)
          ? cached.filter((e) =>
              String(e.comment || '').toLowerCase().includes(q)
              || (Array.isArray(e.key) && e.key.some((k) => String(k).toLowerCase().includes(q))),
            )
          : cached;

        const rowsHtml = visibleEntries.map((e, idx) => {
          const entryChecked = Boolean(s && (s.all ? !e.disable : uidSet.has(Number(e.uid))));
          const keysPreview = Array.isArray(e.key) && e.key.length > 0 ? e.key.slice(0, 4).join(' / ') : '无关键词';
          const len = String(e.content || '').length;
          const titleTip = `${e.comment || '未命名条目'} | 词：${keysPreview} | ${len}字`;
          return `
            <div class="tr-wb-entry-row ${e.disable ? 'disabled' : ''}" title="${esc(titleTip)}">
              <label class="tr-wb-entry-lbl">
                <input type="checkbox" class="tr-wb-entry-chk" data-book="${esc(bName)}" data-uid="${Number(e.uid)}" ${entryChecked ? 'checked' : ''} />
                <span class="tr-wb-entry-idx">${idx + 1}.</span>
                <span class="tr-wb-entry-title">${esc(e.comment || '未命名条目')}${e.disable ? ' <span class="tr-wb-off-tag">已禁用</span>' : ''}</span>
              </label>
              <span class="tr-wb-entry-len">${len}字</span>
              <button type="button" class="tr-btn xs sec tr-wb-edit-btn" data-book="${esc(bName)}" data-uid="${Number(e.uid)}" title="查看与编辑正文">✏️</button>
            </div>`;
        }).join('');

        entriesHtml = `
          <div class="tr-wb-entries">
            <div class="tr-wb-entries-bar">
              <span class="tr-muted" style="font-size:10.5px;">共 ${cached.length} 条</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="tr-btn xs sec tr-wb-all-btn" data-book="${esc(bName)}" style="padding:1px 6px;font-size:10.5px;">全选</button>
                <button type="button" class="tr-btn xs sec tr-wb-none-btn" data-book="${esc(bName)}" style="padding:1px 6px;font-size:10.5px;">清空</button>
              </div>
            </div>
            ${rowsHtml || '<div class="tr-muted" style="font-size:11px;">无匹配条目</div>'}
          </div>`;
      }
    }

    return `
      <div class="tr-wb-item ${isChecked ? 'checked' : ''}" data-book="${esc(bName)}">
        <div class="tr-wb-head">
          <label class="tr-wb-head-left" style="cursor:pointer;">
            <input type="checkbox" class="tr-wb-book-chk" data-book="${esc(bName)}" ${isChecked ? 'checked' : ''} />
            <span class="tr-wb-name" title="${esc(bName)}">${bName === boundBook ? '📌 ' : ''}${esc(bName)}</span>
          </label>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
            <span class="tr-pill tr-wb-badge ${isChecked ? 'ok' : ''}" style="${badge ? '' : 'display:none;'}">${esc(badge)}</span>
            <button type="button" class="tr-btn xs sec tr-wb-exp-btn" data-book="${esc(bName)}">${isExp ? '收起▴' : '展开▾'}</button>
          </div>
        </div>
        ${entriesHtml}
      </div>`;
  }).join('');

  listEl.querySelectorAll('.tr-wb-book-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const bName = e.target.getAttribute('data-book');
      const isChecked = e.target.checked;
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        if (isChecked) sel[bName] = { all: true, uids: [] };
        else delete sel[bName];
      }, { fieldGroup: 'context' });
      renderWorldbookPicker(modal);
      updateWbBudgetBadge(modal);
    });
  });

  listEl.querySelectorAll('.tr-wb-exp-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bName = btn.getAttribute('data-book');
      if (expandedBooks.has(bName)) {
        expandedBooks.delete(bName);
        renderWorldbookPicker(modal);
        return;
      }
      expandedBooks.add(bName);
      renderWorldbookPicker(modal);
      if (!wbEntriesCache.has(bName)) {
        try {
          const data = await loadWorldbookData(bName);
          const arr = sortEntriesInHostOrder(data.entries);
          wbEntriesCache.set(bName, arr);
        } catch {
          wbEntriesCache.set(bName, []);
        }
        renderWorldbookPicker(modal);
      }
    });
  });

  listEl.querySelectorAll('.tr-wb-edit-btn').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const bName = btn.getAttribute('data-book');
      const uid = Number(btn.getAttribute('data-uid'));
      if (typeof modal._openWbEntryEditor === 'function') {
        modal._openWbEntryEditor(bName, uid);
      }
    });
  });

  listEl.querySelectorAll('.tr-wb-entry-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const bName = e.target.getAttribute('data-book');
      const uid = Number(e.target.getAttribute('data-uid'));
      const cached = wbEntriesCache.get(bName) || [];
      const isChecked = e.target.checked;
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        const cur = sel[bName];
        let uidSet;
        if (!cur) uidSet = new Set();
        else if (cur.all) uidSet = new Set(cached.filter((x) => !x.disable).map((x) => Number(x.uid)));
        else uidSet = new Set((cur.uids || []).map(Number));

        if (isChecked) uidSet.add(uid);
        else uidSet.delete(uid);

        if (uidSet.size === 0) {
          delete sel[bName];
        } else {
          const enabledUids = cached.filter((x) => !x.disable).map((x) => Number(x.uid));
          const isExactAllEnabled = enabledUids.length > 0
            && uidSet.size === enabledUids.length
            && enabledUids.every((u) => uidSet.has(u));
          sel[bName] = isExactAllEnabled
            ? { all: true, uids: [] }
            : { all: false, uids: Array.from(uidSet).sort((a, b) => a - b) };
        }
      }, { fieldGroup: 'context' });
      // 原地更新父级世界书勾选状态、徽章与统计，不重绘 DOM，彻底杜绝勾选底部条目跳回顶部
      syncWorldbookItemDom(modal, bName, false);
      updateWbBudgetBadge(modal);
    });
  });

  listEl.querySelectorAll('.tr-wb-all-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bName = btn.getAttribute('data-book');
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        sel[bName] = { all: true, uids: [] };
      }, { fieldGroup: 'context' });
      syncWorldbookItemDom(modal, bName, true);
      updateWbBudgetBadge(modal);
    });
  });
  listEl.querySelectorAll('.tr-wb-none-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bName = btn.getAttribute('data-book');
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        delete sel[bName];
      }, { fieldGroup: 'context' });
      syncWorldbookItemDom(modal, bName, true);
      updateWbBudgetBadge(modal);
    });
  });

  const restoreWbScroll = () => {
    if (prevListScrollTop > 0) listEl.scrollTop = prevListScrollTop;
    if (outerTrBody && prevOuterScrollTop > 0) outerTrBody.scrollTop = prevOuterScrollTop;
  };
  restoreWbScroll();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreWbScroll);
}

function renderModelPicker(modal, ep, filterText = '') {
  const box = modal.querySelector('#tr_model_picker_box');
  const sel = modal.querySelector('#tr_ep_model_sel');
  const cnt = modal.querySelector('#tr_ep_model_cnt');
  if (!box || !sel) return;
  const list = Array.isArray(ep?.models) ? ep.models : [];
  if (list.length === 0) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'flex';
  const q = String(filterText || '').trim().toLowerCase();
  const filtered = q ? list.filter((m) => m.toLowerCase().includes(q)) : list;
  if (cnt) cnt.textContent = `${filtered.length}/${list.length} 个模型`;

  if (filtered.length === 0) {
    sel.innerHTML = '<option value="">无匹配模型，请清空筛选词</option>';
    return;
  }
  sel.innerHTML = filtered.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
  if (ep.model && filtered.includes(ep.model)) {
    sel.value = ep.model;
  }
}

function setupWorkshopSheets(modal) {
  for (const sheet of modal.querySelectorAll('.tr-sub-sheet')) {
    const mask = sheet.parentElement || sheet.parentNode;
    const head = sheet.firstElementChild;
    if (!mask || !head || !head.classList.contains('tr-row')) continue;
    const title = head.querySelector('strong');
    const close = head.querySelector('button');
    if (title) {
      title.id ||= mask.id + '_heading';
      sheet.setAttribute('aria-labelledby', title.id);
    }
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    if (close && close.textContent.trim() === '✕') close.setAttribute('aria-label', '关闭弹窗');
    head.classList.add('ws-dialog-top');
    const last = sheet.lastElementChild;
    if (last !== head && last.classList.contains('tr-row')) last.classList.add('ws-dialog-actions');
    const body = modal.ownerDocument.createElement('div');
    body.className = 'ws-dialog-body';
    for (const el of Array.from(sheet.children)) {
      if (el !== head && !el.classList.contains('ws-dialog-actions')) body.appendChild(el);
    }
    head.after(body);
    if (mask.id === 'tr_wb_edit_mask') {
      const expand = modal.ownerDocument.createElement('button');
      expand.type = 'button';
      expand.className = 'tr-btn xs sec';
      expand.textContent = '专注';
      expand.title = '仅显示正文，再点一次还原';
      expand.setAttribute('aria-pressed', 'false');
      const setFocusMode = (active) => {
        sheet.classList.toggle('ws-writing', active);
        expand.textContent = active ? '还原' : '专注';
        expand.setAttribute('aria-pressed', String(active));
        body.scrollTop = 0;
      };
      expand.addEventListener('click', () => setFocusMode(!sheet.classList.contains('ws-writing')));
      head.insertBefore(expand, close);
      mask._resetEditor = () => setFocusMode(false);
    }
  }
}

function bindModalEvents(modal) {
  setupWorkshopSheets(modal);
  modal.querySelector('#tr_close_btn')?.addEventListener('click', closeModal);
  const hdMorePop = modal.querySelector('#tr_hd_more_pop');
  modal.querySelector('#tr_hd_more_btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    hdMorePop?.classList.toggle('open');
  });
  modal.querySelector('#tr_more_ver_btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    hdMorePop?.classList.remove('open');
    modal.querySelector('#tr_ver_btn')?.click();
  });
  modal.querySelector('#tr_more_about_btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    hdMorePop?.classList.remove('open');
    modal.querySelector('#tr_about_btn')?.click();
  });
  modal.querySelector('#tr_more_reset_btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    hdMorePop?.classList.remove('open');
    modal.querySelector('#tr_reset_rect_btn')?.click();
  });
  modal.querySelector('#tr_more_theme_btn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    hdMorePop?.classList.remove('open');
    modal.querySelector('#tr_theme_btn')?.click();
  });
  modal.addEventListener('click', (ev) => {
    if (hdMorePop?.classList.contains('open') && !ev.target?.closest?.('#tr_hd_more_pop') && !ev.target?.closest?.('#tr_hd_more_btn')) {
      hdMorePop.classList.remove('open');
    }
  });
  registerWorkbenchCleanup(() => { try { if (typeof disposeAlbumUi === 'function') disposeAlbumUi(); } catch {} });
  try {
    const RO = getTopWin().ResizeObserver || window.ResizeObserver;
    if (typeof RO === 'function') {
      let roRafId = 0;
      let pendingW = 0;
      let pendingH = 0;
      const ro = new RO((entries) => {
        const cr = entries?.[0]?.contentRect;
        if (!cr || cr.width <= 0 || cr.height <= 0) return;
        pendingW = Math.round(cr.width);
        pendingH = Math.round(cr.height);
        if (roRafId) return;
        const schedule = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
        roRafId = schedule(() => {
          roRafId = 0;
          if (pendingW > 0 && pendingH > 0) syncModalResponsiveClasses(modal, pendingW, pendingH);
        });
      });
      ro.observe(modal);
      registerWorkbenchCleanup(() => {
        try { ro.disconnect(); } catch {}
        if (roRafId) {
          try { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(roRafId); } catch {}
          roRafId = 0;
        }
      });
    }
  } catch {}
  try {
    const topDoc = getTopWin().document;
    const layer = (el) => Number(topDoc.defaultView?.getComputedStyle(el).zIndex) || 0;
    const byLayer = (a, b) => layer(a) - layer(b);
    const onModalKeydown = (e) => {
      const bd = topDoc.getElementById(BACKDROP_ID);
      if (!bd || !bd.classList.contains('open')) return;
      const subMaskSelector = '.tr-sub-mask.open, .mkw-sub-mask.open, .mkw-ve-modal.open, .tr-about-pop.open, .tr-hd-more-pop.open, #tr_ver_pop.open, #tr_alb_lb_mask.open, #tr_alb_sheet_mask.open, #tr_alb_picker_mask.open, #tr_wb_edit_mask.open, #tr_prompt_edit_mask.open, #tr_review_mask.open';
      if (e.key === 'Escape') {
        if (e.isComposing || e.keyCode === 229) return;
        const subMasks = Array.from(new Set([
          ...Array.from(modal.querySelectorAll(subMaskSelector)),
          ...Array.from(topDoc.querySelectorAll('#tr_alb_lb_mask.open, #tr_alb_sheet_mask.open, #tr_alb_picker_mask.open, .tr-sub-mask.open, .mkw-sub-mask.open')),
        ]));
        const visibleVeModals = Array.from(modal.querySelectorAll('.mkw-ve-modal')).filter((el) => !el.classList.contains('open') && el.style.display && el.style.display !== 'none');
        const closeTargets = [...subMasks, ...visibleVeModals].sort(byLayer);
        if (closeTargets.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const topTarget = closeTargets[closeTargets.length - 1];
          const confirmCancelMap = {
            tr_inapp_prompt_mask: '#tr_inapp_prompt_cancel, #tr_inapp_prompt_close',
            tr_llme_del_mask: '#tr_llme_del_cancel, #tr_llme_del_close',
            tr_origin_confirm_mask: '#tr_origin_confirm_cancel, #tr_origin_confirm_no',
            tr_wb_edit_mask: '#tr_wb_edit_cancel, #tr_wb_edit_close',
            tr_prompt_edit_mask: '#tr_prompt_edit_cancel, #tr_prompt_edit_close',
            tr_review_mask: '#tr_review_close',
            tr_alb_lb_mask: '#tr_alb_lb_close',
            tr_alb_picker_mask: '#tr_alb_pk_cancel, #tr_alb_pk_close',
            tr_alb_sheet_mask: '#tr_alb_sheet_close',
            tr_alb_collect_mask: '#tr_alb_collect_cancel, #tr_alb_collect_close',
            tr_alb_export_mask: '#tr_alb_export_close',
            tr_about_pop: '#tr_about_close',
            tr_ver_pop: '#tr_ver_pop_close',
            mkw_ve_text_modal: '#mkw_ve_modal_cancel',
            mkw_ve_del_modal: '#mkw_ve_del_cancel',
            mkw_diag_modal: '#mkw_pm_cancel',
            mkw_pm_host_modal: '#mkw_pm_cancel',
          };
          const cancelSel = topTarget.id && confirmCancelMap[topTarget.id];
          let cancelBtn = cancelSel ? topTarget.querySelector(cancelSel) : null;
          if (!cancelBtn) {
            cancelBtn = topTarget.querySelector('[data-close], .tr-sub-close, [id$="_cancel"], [id$="_close"]');
          }
          if (!cancelBtn) {
            cancelBtn = Array.from(topTarget.querySelectorAll('button')).find((b) => {
              const txt = String(b.textContent || '').trim();
              return txt === '✕' || txt === '×' || txt === '取消' || txt === '关闭' || txt === '✕ 关闭' || txt === '✕ 取消';
            }) || null;
          }
          if (cancelBtn && typeof cancelBtn.click === 'function') {
            const stopBubble = (event) => event.stopPropagation();
            topTarget.addEventListener('click', stopBubble);
            try { cancelBtn.click(); }
            finally { topTarget.removeEventListener('click', stopBubble); }
          }
          if (topTarget.classList.contains('open')) {
            if (topTarget.id === 'tr_alb_lb_mask' && typeof albRevokeFull === 'function') {
              try { albRevokeFull(); } catch {}
            }
            topTarget.classList.remove('open');
          }
          if (topTarget.classList.contains('mkw-ve-modal') && topTarget.style.display !== 'none') {
            topTarget.style.display = 'none';
          }
          return;
        }
        const psViewer = modal.querySelector('#mkw_ps_viewer');
        if (psViewer && psViewer.style.display !== 'none') {
          e.preventDefault();
          e.stopPropagation();
          const closeBtn = psViewer.querySelector('#mkw_ps_v_close');
          if (closeBtn) {
            const stopBubble = (ev) => { ev.stopPropagation(); };
            psViewer.addEventListener('click', stopBubble, false);
            try { closeBtn.click(); } finally {
              psViewer.removeEventListener('click', stopBubble, false);
            }
          } else {
            psViewer.style.display = 'none';
            psViewer.remove();
          }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        closeModal();
        return;
      }
      if (e.key === 'Tab') {
        const isVisibleNode = (el, stopAt) => {
          if (!el) return false;
          try {
            if (typeof getComputedStyle === 'function') {
              let cur = el;
              while (cur && cur.nodeType === 1) {
                const cs = getComputedStyle(cur);
                if (cs.display === 'none' || cs.visibility === 'hidden') return false;
                if (stopAt && cur === stopAt) break;
                cur = cur.parentElement;
              }
              return true;
            }
          } catch {}
          return el.offsetParent !== null;
        };
        const openSubContainers = Array.from(new Set([
          ...Array.from(modal.querySelectorAll(`${subMaskSelector}, #mkw_ps_viewer`)),
          ...Array.from(topDoc.querySelectorAll('#tr_alb_lb_mask.open, #tr_alb_sheet_mask.open, #tr_alb_picker_mask.open, .tr-sub-mask.open, .mkw-sub-mask.open')),
          ...Array.from(modal.querySelectorAll('.mkw-ve-modal')).filter((el) => !el.classList.contains('open') && el.style.display && el.style.display !== 'none'),
        ])).filter((el) => isVisibleNode(el, el));
        openSubContainers.sort(byLayer);
        const trapRoot = openSubContainers.length > 0 ? openSubContainers[openSubContainers.length - 1] : modal;
        const focusables = Array.from(trapRoot.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'))
          .filter((el) => isVisibleNode(el, trapRoot));
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const activeEl = topDoc.activeElement;
        if (!trapRoot.contains(activeEl)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && activeEl === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && activeEl === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    topDoc.addEventListener('keydown', onModalKeydown, true);
    registerWorkbenchCleanup(() => { try { topDoc.removeEventListener('keydown', onModalKeydown, true); } catch {} });
  } catch {}
  const aboutPop = modal.querySelector('#tr_about_pop');
  const verPop = modal.querySelector('#tr_ver_pop');
  const verBtn = modal.querySelector('#tr_ver_btn');
  const verUpdTag = modal.querySelector('#tr_ver_upd_tag');
  const verPopBadge = modal.querySelector('#tr_ver_pop_badge');
  const verPopBody = modal.querySelector('#tr_ver_pop_body');
  let verActiveTab = 'update';
  let verProgPct = 0;
  let verProgMsg = '';
  let verDoneNeedsReload = false;
  let verConfirmArmed = false;
  let verConfirmTimer = null;

  function renderVerPopoverBody() {
    if (!verPopBody) return;
    const info = typeof MKW_Updater !== 'undefined' ? MKW_Updater.getLatestCheck() : null;
    const hasNew = Boolean(info && info.ok && info.hasUpdate);
    const updating = typeof MKW_Updater !== 'undefined' ? MKW_Updater.isUpdating() : false;

    if (verBtn && verUpdTag) {
      verBtn.classList.toggle('has-update', hasNew);
      verUpdTag.style.display = hasNew ? 'inline' : 'none';
    }
    if (verPopBadge) {
      verPopBadge.classList.toggle('has-new', hasNew);
      verPopBadge.textContent = hasNew
        ? `v${EXT_VERSION} → v${info.remoteVersion}`
        : `v${EXT_VERSION} 已最新`;
    }
    modal.querySelectorAll('.tr-ver-subtab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-vtab') === verActiveTab);
    });

    if (verActiveTab === 'update') {
      const logLines = hasNew && Array.isArray(info.changelog) && info.changelog.length
        ? info.changelog.map((x) => `· ${esc(String(x))}`).join('<br/>')
        : (hasNew
          ? '· 检测到新版本，点击「确认更新」后经 SHA-256 与语法校验通过才替换，失败自动回退旧版。'
          : (info && !info.ok && info.error
            ? `上次检测未连上更新源（${esc(info.error)}），请稍后点击下方「检查更新」重试。`
            : '启动时仅静默比对版本号，绝不私自覆盖本地脚本，必须手动确认才会更新。'));
      const progHtml = (updating || verDoneNeedsReload) ? `
        <div class="tr-ver-prog">
          <div class="tr-ver-prog-bar"><div class="tr-ver-prog-fill" style="width:${verProgPct}%;"></div></div>
          <div style="font-size:11px;color:var(--tr-muted);">${esc(verProgMsg)}</div>
        </div>` : '';
      const btnsHtml = verDoneNeedsReload
        ? `<div class="tr-ver-btn-grid">
             <button id="tr_ver_reload_btn" class="tr-btn xs pri" type="button">立即刷新生效</button>
           </div>`
        : (hasNew
          ? `<div class="tr-ver-btn-grid">
               <button id="tr_ver_do_upd_btn" class="tr-btn xs pri" type="button" ${updating ? 'disabled' : ''}>${updating ? '校验中...' : (verConfirmArmed ? '再点一次开始更新' : '确认更新')}</button>
             </div>`
          : `<div class="tr-ver-btn-grid">
               <button id="tr_ver_chk_btn" class="tr-btn xs sec" type="button">检查更新</button>
             </div>`);

      verPopBody.innerHTML = `
        <div class="tr-ver-log">
          <div style="font-weight:700;">${hasNew ? `发现新版本 v${esc(info.remoteVersion)}` : `当前 v${EXT_VERSION} 已是最新`}</div>
          <div class="tr-ver-log-sub">${logLines}</div>
        </div>
        ${progHtml}
        ${btnsHtml}
      `;

      verPopBody.querySelector('#tr_ver_do_upd_btn')?.addEventListener('click', async () => {
        if (typeof MKW_Updater === 'undefined' || MKW_Updater.isUpdating()) return;
        // 采用弹窗内二次点击确认，避免酒馆隐藏 iframe / 手机 WebView 静默拦截 window.confirm
        if (!verConfirmArmed) {
          verConfirmArmed = true;
          if (verConfirmTimer) clearTimeout(verConfirmTimer);
          verConfirmTimer = setTimeout(() => {
            verConfirmArmed = false;
            verConfirmTimer = null;
            renderVerPopoverBody();
          }, 6000);
          renderVerPopoverBody();
          showToast(`再点一次即开始更新至 v${info.remoteVersion}（校验失败自动保留旧版）`);
          return;
        }
        verConfirmArmed = false;
        if (verConfirmTimer) { clearTimeout(verConfirmTimer); verConfirmTimer = null; }
        verDoneNeedsReload = false;
        verProgPct = 15;
        verProgMsg = '准备下载新版到暂存区...';
        renderVerPopoverBody();
        const res = await MKW_Updater.performAtomicUpdate(info, (pct, msg) => {
          verProgPct = pct;
          verProgMsg = msg;
          renderVerPopoverBody();
        });
        if (res.ok) {
          verDoneNeedsReload = true;
          verProgPct = 100;
          verProgMsg = `已校验替换至 v${res.version}，刷新页面即可生效`;
          renderVerPopoverBody();
          showToast(`已原子更新至 v${res.version}，请刷新页面生效`);
        } else {
          verProgPct = 0;
          verProgMsg = '';
          renderVerPopoverBody();
          showToast(res.error || '更新失败，旧版保持原样', true);
        }
      });

      verPopBody.querySelector('#tr_ver_reload_btn')?.addEventListener('click', () => {
        try { getTopWin().location.reload(); } catch { location.reload(); }
      });

      verPopBody.querySelector('#tr_ver_chk_btn')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
        if (typeof MKW_Updater !== 'undefined') {
          const r = await MKW_Updater.checkForUpdate({ force: true, timeoutMs: 5500 });
          if (r.ok) {
            showToast(r.hasUpdate ? `发现新版本 v${r.remoteVersion}，请点击「确认更新」` : `当前 v${EXT_VERSION} 已是最新版本`);
          } else {
            showToast('暂时无法连上更新源，请检查网络后稍后重试', true);
          }
        }
        renderVerPopoverBody();
      });
    } else {
      const entries = typeof getEntryPrefs === 'function' ? getEntryPrefs() : { wand: true, orb: false };
      verPopBody.innerHTML = `
        <div class="tr-entry-list">
          <div class="tr-entry-row" data-ekey="wand" role="button" tabindex="0">
            <div>
              <div class="tr-entry-name">酒馆魔法棒菜单</div>
              <div class="tr-entry-desc">默认入口，挂载于扩展菜单内</div>
            </div>
            <div class="tr-entry-sw ${entries.wand ? 'on' : ''}"></div>
          </div>
          <div class="tr-entry-row" data-ekey="orb" role="button" tabindex="0">
            <div>
              <div class="tr-entry-name">松烟竖耳悬浮签</div>
              <div class="tr-entry-desc">单点呼出，拖动可换侧或调高度</div>
            </div>
            <div class="tr-entry-sw ${entries.orb ? 'on' : ''}"></div>
          </div>
          <div id="tr_entry_guard" class="tr-entry-guard">至少保留 1 个入口，防止关闭后无法呼出幕后工坊。</div>
        </div>
      `;
      verPopBody.querySelectorAll('.tr-entry-row').forEach((row) => {
        row.addEventListener('click', () => {
          const key = row.getAttribute('data-ekey');
          const cur = typeof getEntryPrefs === 'function' ? getEntryPrefs() : { wand: true, orb: false };
          const res = typeof setEntryPref === 'function' ? setEntryPref(key, !cur[key]) : { ok: false, reason: '入口控制未就绪' };
          if (!res.ok) {
            const g = verPopBody.querySelector('#tr_entry_guard');
            if (g) {
              g.textContent = res.reason || '至少保留 1 个入口';
              g.classList.add('show');
              setTimeout(() => g.classList.remove('show'), 2200);
            }
            return;
          }
          renderVerPopoverBody();
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            row.click();
          }
        });
      });
    }
  }

  window.__MKW_SYNC_VER_UI__ = renderVerPopoverBody;
  registerWorkbenchCleanup(() => { try { if (window.__MKW_SYNC_VER_UI__ === renderVerPopoverBody) delete window.__MKW_SYNC_VER_UI__; } catch {} });

  verBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    aboutPop?.classList.remove('open');
    const willOpen = !verPop?.classList.contains('open');
    verPop?.classList.toggle('open', willOpen);
    if (willOpen) renderVerPopoverBody();
  });
  verBtn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      verBtn.click();
    }
  });
  verPop?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  modal.querySelector('#tr_ver_pop_close')?.addEventListener('click', () => {
    verPop?.classList.remove('open');
  });
  modal.querySelectorAll('.tr-ver-subtab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      verActiveTab = tabBtn.getAttribute('data-vtab') || 'update';
      renderVerPopoverBody();
    });
  });

  modal.querySelector('#tr_about_btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    verPop?.classList.remove('open');
    aboutPop.classList.toggle('open');
  });
  aboutPop?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  modal.querySelector('#tr_about_close')?.addEventListener('click', () => {
    aboutPop.classList.remove('open');
  });
  modal.addEventListener('click', (e) => {
    if (aboutPop.classList.contains('open') && !e.target.closest('#tr_about_pop, #tr_about_btn')) {
      aboutPop.classList.remove('open');
    }
    if (verPop && verPop.classList.contains('open') && !e.target.closest('#tr_ver_pop, #tr_ver_btn')) {
      verPop.classList.remove('open');
    }
  });
  renderVerPopoverBody();
  modal.querySelector('#tr_reset_rect_btn')?.addEventListener('click', () => {
    cfg = updateConfig((draft) => {
      if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
      draft.ui.modalRect = null;
      draft.ui.wbListHeight = 220;
      draft.ui.chatLogHeight = 240;
      draft.ui.inputHeight = 84;
    }, { fieldGroup: 'ui' });
    applyModalRect(modal, getDefaultModalRect(), false);
    const wb = modal.querySelector('#tr_wb_list');
    const cl = modal.querySelector('#tr_chat_log');
    const ip = modal.querySelector('#tr_user_input');
    if (wb) wb.style.height = '220px';
    if (cl) cl.style.height = '240px';
    if (ip) ip.style.height = '84px';
    showToast('已复位窗口与各区域尺寸');
  });
  modal.querySelector('#tr_theme_btn')?.addEventListener('click', () => {
    const next = modal.classList.contains('dark') ? 'light' : 'dark';
    cfg = updateConfig((draft) => {
      if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
      draft.ui.theme = next;
    }, { fieldGroup: 'ui' });
    modal.classList.toggle('dark', next === 'dark');
  });

  const syncPersonaModeButtons = () => {
    const enabled = typeof MKW_Personas !== 'undefined' ? MKW_Personas.isEnabled() : true;
    const onBtn = modal.querySelector('#tr_persona_mode_on');
    const offBtn = modal.querySelector('#tr_persona_mode_off');
    const badge = modal.querySelector('#tr_persona_mode_badge');
    if (onBtn) {
      onBtn.classList.toggle('sec', !enabled);
    }
    if (offBtn) {
      offBtn.classList.toggle('sec', enabled);
    }
    if (badge) {
      badge.textContent = enabled ? '幕后群像' : '冷静工具人';
      badge.className = enabled ? 'tr-pill ok' : 'tr-pill';
    }
  };
  modal.querySelector('#tr_persona_mode_on')?.addEventListener('click', () => {
    if (typeof MKW_Personas !== 'undefined') MKW_Personas.setEnabled(true);
    syncPersonaModeButtons();
    renderChatLog(modal);
    showToast('🎭 已切换为「幕后群像」模式，各部门同事已就位');
  });
  modal.querySelector('#tr_persona_mode_off')?.addEventListener('click', () => {
    if (typeof MKW_Personas !== 'undefined') MKW_Personas.setEnabled(false);
    syncPersonaModeButtons();
    renderChatLog(modal);
    showToast('🛠️ 已切换为「冷静工具人」模式');
  });
  syncPersonaModeButtons();
  try {
    if (typeof workbenchPersonaUnsub === 'function') workbenchPersonaUnsub();
    if (typeof workbenchConfigSyncedUnsub === 'function') workbenchConfigSyncedUnsub();
    if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
      workbenchPersonaUnsub = MKW_EventBus.on('persona:changed', () => {
        syncPersonaModeButtons();
        renderChatLog(modal);
      });
      let refreshPending = false;
      const clearStaleChatDirtyFlags = () => {
        modal.querySelectorAll('[data-mkw-dirty]').forEach((el) => {
          if (el.id && /^(?:tr_ep_name|tr_ep_url|tr_ep_key|tr_ep_model|tr_ep_temp|tr_ep_maxtok)$/.test(el.id)) return;
          if (el.matches?.('textarea, input[type="text"], input[type="search"]') && String(el.value || '').trim() === '') {
            delete el.dataset.mkwDirty;
          }
        });
      };
      const isVeModalVisible = () => {
        const veModals = modal.querySelectorAll('.mkw-ve-modal');
        for (let i = 0; i < veModals.length; i++) {
          const m = veModals[i];
          if (m.classList.contains('open') || (m.style && m.style.display && m.style.display !== 'none')) return true;
        }
        return false;
      };
      const applySyncedView = () => {
        if (!refreshPending || !(modal.closest('.open') || modal.classList.contains('open'))) return;
        clearStaleChatDirtyFlags();
        const focused = modal.ownerDocument.activeElement;
        if ((focused && modal.contains(focused) && focused.matches('input, textarea, select, [contenteditable="true"]'))
          || isVeModalVisible()
          || modal.querySelector('.tr-sub-mask.open, [data-mkw-dirty]')) return;
        refreshPending = false;
        refreshAllViews();
      };
      modal.addEventListener('input', (event) => {
        const el = event.target;
        if (el.matches('input:not([type="file"]),textarea,select')) el.dataset.mkwDirty = '1';
      }, true);
      const finishEdit = (event) => {
        const t = event.target;
        if (t?.dataset && t.matches?.('select, input[type="checkbox"], input[type="radio"]')) {
          delete t.dataset.mkwDirty;
        }
        if (refreshPending) queueMicrotask(applySyncedView);
      };
      modal.addEventListener('change', finishEdit);
      modal.addEventListener('focusout', (event) => {
        const t = event?.target;
        if (t?.dataset?.mkwDirty && !(t.id && /^(?:tr_ep_name|tr_ep_url|tr_ep_key|tr_ep_model|tr_ep_temp|tr_ep_maxtok)$/.test(t.id))) {
          if (String(t.value || '').trim() === '' || t.matches?.('#tr_user_input, #mkw_ps_input, #mkw_ad_input, input[type="search"]')) {
            delete t.dataset.mkwDirty;
          }
        }
        if (refreshPending) queueMicrotask(applySyncedView);
      });
      modal.addEventListener('click', () => { if (refreshPending) queueMicrotask(applySyncedView); });
      modal._commitStripTags = () => {
        const el = modal.querySelector('#tr_custom_strip_tags');
        if (el) delete el.dataset.mkwDirty;
        applySyncedView();
      };
      workbenchConfigSyncedUnsub = MKW_EventBus.on('config:synced', () => {
        cfg = loadConfig();
        markModalDirty();
        refreshPending = true;
        applySyncedView();
      });
    }
  } catch {}

  let tabSwitchSeq = 0;
  let tabSwitchRaf = 0;
  const cachedTabBtns = Array.from(modal.querySelectorAll('.tr-tab'));
  const cachedPanes = Array.from(modal.querySelectorAll('.tr-pane'));
  const scheduleNextFrame = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0));
  const cancelNextFrame = (id) => {
    if (!id) return;
    try { (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(id); } catch {}
  };
  registerWorkbenchCleanup(() => { cancelNextFrame(tabSwitchRaf); tabSwitchRaf = 0; });
  cachedTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      for (let i = 0; i < cachedTabBtns.length; i++) cachedTabBtns[i].classList.toggle('active', cachedTabBtns[i] === btn);
      for (let i = 0; i < cachedPanes.length; i++) cachedPanes[i].classList.toggle('active', cachedPanes[i].getAttribute('data-pane') === tab);
      if (tab === 'diag' && !_diagMounted) ensureDiagMounted(modal);
      const mySeq = ++tabSwitchSeq;
      if (_modalTabSwitchTimer) { clearTimeout(_modalTabSwitchTimer); _modalTabSwitchTimer = null; }
      if (tabSwitchRaf) { cancelNextFrame(tabSwitchRaf); tabSwitchRaf = 0; }
      const curCardKeyNow = getChatSessionCardKey();
      const tabShiftSig = getLiveShiftSigForTab(tab);
      const tabSig = `${curCardKeyNow}|${_modalDirtyRev}|${tabShiftSig}`;
      // v1.9.34 全六部门统一走脏签名秒切，v2.0.8 并入实时班次键防跨班次缓存不刷新
      if (_tabRenderedSig[tab] === tabSig) {
        _lastModalRefreshSig = `${curCardKeyNow}|${tab}|${_modalDirtyRev}|${tabShiftSig}`;
        if (tab === 'chat') renderChatHandoffBanner(modal);
        if (tab === 'chat' || tab === 'preset' || tab === 'diag') scrollActiveDialogChatToBottom(modal, tab);
        return;
      }
      tabSwitchRaf = scheduleNextFrame(() => {
        tabSwitchRaf = 0;
        if (mySeq !== tabSwitchSeq) return;
        const doRenderTab = () => {
          if (mySeq !== tabSwitchSeq) return;
          if (tab === 'album') {
            renderAlbumTab(modal, cfg, showToast, copyTextToClipboard);
          } else if (tab === 'taopi') {
            renderTaopiTab(modal);
            renderKnowledgeStatus(modal);
          } else if (tab === 'chat') {
            if (!chatSessionLoaded || activeChatCardKey !== curCardKeyNow) {
              syncCardChatSession(modal);
            }
            renderCrashRecoveryBanner(modal);
            syncWorkModeUi(modal);
            renderContextSwitches(modal);
            renderFloorControls(modal);
            renderChatLog(modal);
            scrollActiveDialogChatToBottom(modal, 'chat');
            scheduleNextFrame(() => {
              if (mySeq !== tabSwitchSeq) return;
              scanAllWorldbooks(modal, false);
              renderExpertCardPicker(modal);
            });
          } else if (tab === 'preset') {
            try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
            scrollActiveDialogChatToBottom(modal, 'preset');
          } else if (tab === 'diag') {
            ensureDiagMounted(modal);
            try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
            scrollActiveDialogChatToBottom(modal, 'diag');
          } else if (tab === 'settings') {
            renderSettingsTab(modal);
            scheduleNextFrame(() => {
              if (mySeq !== tabSwitchSeq) return;
              renderOriginBackupsList(modal);
              renderApiDiagLogs(modal);
            });
          } else {
            refreshAllViews();
          }
          const latestKey = getChatSessionCardKey();
          const latestShiftSig = getLiveShiftSigForTab(tab);
          _tabRenderedSig[tab] = `${latestKey}|${_modalDirtyRev}|${latestShiftSig}`;
          _lastModalRefreshSig = `${latestKey}|${tab}|${_modalDirtyRev}|${latestShiftSig}`;
        };
        doRenderTab();
      });
    });
  });

  // v1.9.23 跨部门切页与转交草稿全局监听（随弹窗销毁自动注销）
  (() => {
    const tabAliasMap = {
      preset: 'preset',
      chat: 'chat',
      diag: 'diag',
      atlas: 'taopi',
      taopi: 'taopi',
      album: 'album',
      settings: 'settings',
    };
    const onSwitchTab = (ev) => {
      const rawTab = String(ev?.detail?.tab || '').trim().toLowerCase();
      const targetTab = tabAliasMap[rawTab] || '';
      if (!targetTab) return;
      const tabBtn = modal.querySelector(`.tr-tab[data-tab="${targetTab}"]`);
      if (tabBtn) tabBtn.click();
      renderChatHandoffBanner(modal);
      try {
        const tw = typeof getTopWin === 'function' ? getTopWin() : window;
        (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { tab: targetTab, rawTab } }));
      } catch {}
    };
    const onHandoffUpdated = () => {
      renderChatHandoffBanner(modal);
    };
    const tw = typeof getTopWin === 'function' ? getTopWin() : window;
    try { tw?.addEventListener?.('mkw:switch-tab', onSwitchTab); } catch {}
    try { tw?.addEventListener?.('mkw:handoff-updated', onHandoffUpdated); } catch {}
    if (tw && tw !== window) {
      try { window.addEventListener('mkw:switch-tab', onSwitchTab); } catch {}
      try { window.addEventListener('mkw:handoff-updated', onHandoffUpdated); } catch {}
    }
    registerWorkbenchCleanup(() => {
      try { tw?.removeEventListener?.('mkw:switch-tab', onSwitchTab); } catch {}
      try { tw?.removeEventListener?.('mkw:handoff-updated', onHandoffUpdated); } catch {}
      if (tw && tw !== window) {
        try { window.removeEventListener('mkw:switch-tab', onSwitchTab); } catch {}
        try { window.removeEventListener('mkw:handoff-updated', onHandoffUpdated); } catch {}
      }
    });
  })();

  modal.querySelector('#tr_wb_scan_btn')?.addEventListener('click', () => {
    wbEntriesCache.clear();
    scanAllWorldbooks(modal, true);
  });
  (() => {
    const wbSearchEl = modal.querySelector('#tr_wb_search');
    if (!wbSearchEl) return;
    let wbSearchTimer = null;
    let wbComposing = false;
    const triggerWbSearch = () => {
      if (wbSearchTimer) clearTimeout(wbSearchTimer);
      wbSearchTimer = setTimeout(() => { wbSearchTimer = null; renderWorldbookPicker(modal); }, 180);
    };
    wbSearchEl.addEventListener('compositionstart', () => { wbComposing = true; });
    wbSearchEl.addEventListener('compositionend', () => { wbComposing = false; triggerWbSearch(); });
    wbSearchEl.addEventListener('input', () => { if (!wbComposing) triggerWbSearch(); });
  })();
  modal.querySelector('#tr_wb_clear_sel_btn')?.addEventListener('click', () => {
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.worldbookSelections = {};
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    updateWbBudgetBadge(modal);
    showToast('已清空所有世界书勾选');
  });
  modal.querySelector('#tr_wb_sel_bound_btn')?.addEventListener('click', () => {
    const { boundBook } = getCurrentCharInfo();
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.worldbookSelections = {};
      if (boundBook) draft.context.worldbookSelections[boundBook] = { all: true, uids: [] };
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    updateWbBudgetBadge(modal);
    showToast(boundBook ? `已仅勾选《${boundBook}》（全部条目）` : '当前角色卡未绑定世界书');
  });

  // 专家中控台：立即手动封存 / 更新封存当前角色卡原始元文件
  async function performOriginSealOrUpdate(btn, existingRec = null) {
    const info = inspectCurrentCharacterCard();
    if (!info.available) return showToast('请先在酒馆打开要封存的角色卡', true);
    const runSeal = async (isUpdate) => {
      const oldTxt = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = isUpdate ? '更新中...' : '封存中...'; }
      try {
        if (isUpdate && existingRec?.id) {
          await deleteOriginBackup(existingRec.id);
        }
        const allBooks = collectAllCheckedAndTouchedBooks([]);
        const rec = await createOriginBackupForCurrentCard(allBooks, `${info.name} · ${isUpdate ? '手动更新封存' : '手动提前封存'}`);
        renderOriginBackupsList(modal);
        showToast(`${isUpdate ? '🔄 已删旧档并更新封存' : '🗄️ 已封存'}《${info.name}》元文件${rec.chatBackup?.cloned ? '（含聊天副本）' : ''}`);
      } catch (err) {
        showToast(`${isUpdate ? '更新封存' : '封存'}失败：${err?.message || err}`, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = oldTxt; }
      }
    };
    if (existingRec) {
      modal._openLlmDelConfirm(
        '🔄 确认更新元文件封存',
        `即将删除<strong>《${esc(info.name)}》</strong>原有的旧元文件，并以当前最新的角色卡、关联世界书与聊天记录重新封存 1 份新档。<br/><span class="tr-muted">原旧档将被永久替换，确定更新封存吗？</span>`,
        () => runSeal(true),
      );
      return;
    }
    await runSeal(false);
  }
  modal._performOriginSealOrUpdate = performOriginSealOrUpdate;

  modal.querySelector('#tr_origin_seal_now')?.addEventListener('click', singleClick(async () => {
    const btn = modal.querySelector('#tr_origin_seal_now');
    const info = inspectCurrentCharacterCard();
    if (!info.available) return showToast('请先在酒馆打开要封存的角色卡', true);
    const existing = await getOriginBackupByAvatar(info.avatar || info.name);
    await performOriginSealOrUpdate(btn, existing || null);
  }));

  modal.querySelector('#tr_target_book')?.addEventListener('change', (e) => {
    const nextOverride = e.target.value.trim();
    cfg = updateConfig((draft) => {
      if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
      draft.ui.targetBookOverride = nextOverride;
    }, { fieldGroup: 'ui' });
    refreshChatHeaderBadges(modal);
  });

  modal.querySelector('#tr_ensure_book_btn')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_ensure_book_btn');
    const statusEl = modal.querySelector('#tr_send_status');
    const manualInput = (modal.querySelector('#tr_target_book')?.value || '').trim();
    if (!manualInput) {
      showToast('请先在左侧输入框填写要新建的世界书名称', true);
      const inpEl = modal.querySelector('#tr_target_book');
      if (inpEl) inpEl.focus();
      return;
    }
    const target = manualInput;
    if (!target) {
      showToast('请先打开角色卡或手动填写目标资料库名', true);
      if (statusEl) statusEl.textContent = '请先打开角色卡或填写目标资料库名';
      return;
    }
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '创建中...';
    try {
      const res = await ensureWorldbookExists(target);
      // 新建（或确认存在）后默认勾选该世界书（全选条目）并确保立即出现在列表中
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        if (!draft.context.worldbookSelections || typeof draft.context.worldbookSelections !== 'object') {
          draft.context.worldbookSelections = {};
        }
        draft.context.worldbookSelections[res.name] = { all: true, uids: [] };
      }, { fieldGroup: 'context' });
      wbEntriesCache.delete(res.name);
      await scanAllWorldbooks(modal, false);
      if (!scannedBookNames.includes(res.name)) {
        scannedBookNames.push(res.name);
        scannedBookNames.sort((a, b) => a.localeCompare(b, 'zh-CN'));
        renderWorldbookPicker(modal);
      }
      const listElAfterCreate = modal.querySelector('#tr_wb_list');
      if (listElAfterCreate) listElAfterCreate.scrollTop = 0;
      await refreshChatHeaderBadges(modal);
      const msg = res.created
        ? `✅ 已创建空书《${res.name}》并默认勾选`
        : `✅ 《${res.name}》已存在，已为你默认勾选`;
      showToast(msg);
      if (statusEl) statusEl.textContent = msg;
    } catch (err) {
      const emsg = `建书失败：${err?.message || err}`;
      showToast(emsg, true);
      if (statusEl) statusEl.textContent = emsg;
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  });

  const bindChk = (sel, key) => {
    modal.querySelector(sel)?.addEventListener('change', (e) => {
      const checked = e.target.checked;
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context[key] = checked;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
      updateWbBudgetBadge(modal);
    });
  };
  bindChk('#tr_inc_char', 'includeCharCard');
  bindChk('#tr_inc_books', 'includeSourceBooks');
  bindChk('#tr_skip_greet', 'skipGreeting');
  bindChk('#tr_clean_chat', 'cleanText');

  (() => {
    const stripEl = modal.querySelector('#tr_custom_strip_tags');
    if (!stripEl) return;
    let stripSaveTimer = null;
    stripEl.addEventListener('input', (e) => {
      const nextTags = e.target.value.trim();
      cfg.context.customStripTags = nextTags;
      if (stripSaveTimer) clearTimeout(stripSaveTimer);
      stripSaveTimer = setTimeout(() => {
        stripSaveTimer = null;
        cfg = updateConfig((draft) => {
          if (!draft.context || typeof draft.context !== 'object') draft.context = {};
          draft.context.customStripTags = nextTags;
        }, { fieldGroup: 'context' });
        modal._commitStripTags?.();
        renderFloorPreview(modal);
      }, 400);
    });
  })();

  let pendingLlmDelAction = null;
  const closeLlmDel = () => {
    pendingLlmDelAction = null;
    modal.querySelector('#tr_llme_del_mask')?.classList.remove('open');
  };
  modal.querySelector('#tr_llme_del_close')?.addEventListener('click', closeLlmDel);
  modal.querySelector('#tr_llme_del_cancel')?.addEventListener('click', closeLlmDel);
  modal.querySelector('#tr_llme_del_mask')?.addEventListener('click', (e) => {
    if (e.target === modal.querySelector('#tr_llme_del_mask')) closeLlmDel();
  });
  modal.querySelector('#tr_llme_del_ok')?.addEventListener('click', () => {
    const fn = pendingLlmDelAction;
    closeLlmDel();
    if (typeof fn === 'function') fn();
  });
  modal._openLlmDelConfirm = (title, msgHtml, onConfirm, confirmText = '🗑 确认删除') => {
    modal.querySelector('#tr_llme_del_ok').textContent = confirmText;
    modal.querySelector('#tr_llme_del_title').textContent = title;
    modal.querySelector('#tr_llme_del_msg').innerHTML = msgHtml;
    pendingLlmDelAction = onConfirm;
    modal.querySelector('#tr_llme_del_mask').classList.add('open');
  };

  let editingWbTarget = null;
  const closeWbEditor = () => {
    editingWbTarget = null;
    modal.querySelector('#tr_wb_edit_mask')?.classList.remove('open');
  };
  const updateWbEditChars = () => {
    const len = String(modal.querySelector('#tr_wb_edit_content')?.value || '').length;
    const chEl = modal.querySelector('#tr_wb_edit_chars');
    if (chEl) chEl.textContent = `（共 ${len} 字）`;
  };
  modal.querySelector('#tr_wb_edit_close')?.addEventListener('click', closeWbEditor);
  modal.querySelector('#tr_wb_edit_cancel')?.addEventListener('click', closeWbEditor);
  modal.querySelector('#tr_wb_edit_mask')?.addEventListener('click', (e) => {
    if (e.target === modal.querySelector('#tr_wb_edit_mask')) closeWbEditor();
  });
  modal.querySelector('#tr_wb_edit_content')?.addEventListener('input', updateWbEditChars);
  modal._openWbEntryEditor = async (bookName, uid) => {
    try {
      const data = await loadWorldbookData(bookName);
      const entry = data?.entries?.[uid] || Object.values(data?.entries || {}).find((x) => x && Number(x.uid) === Number(uid));
      if (!entry) return showToast('未找到该世界书条目', true);
      editingWbTarget = { bookName, uid: Number(entry.uid) };
      const titleEl = modal.querySelector('#tr_wb_edit_title');
      if (titleEl) titleEl.textContent = `✏️ 《${bookName}》[#${Number(entry.uid)}]`;
      const cmtEl = modal.querySelector('#tr_wb_edit_comment');
      if (cmtEl) cmtEl.value = String(entry.comment || '');
      const keyEl = modal.querySelector('#tr_wb_edit_keys');
      if (keyEl) keyEl.value = Array.isArray(entry.key) ? entry.key.join(', ') : '';
      const enEl = modal.querySelector('#tr_wb_edit_enabled');
      if (enEl) enEl.checked = !entry.disable;
      const cntEl = modal.querySelector('#tr_wb_edit_content');
      if (cntEl) cntEl.value = String(entry.content || '');
      updateWbEditChars();
      const editMask = modal.querySelector('#tr_wb_edit_mask');
      editMask?._resetEditor?.();
      editMask?.classList.add('open');
    } catch (err) {
      showToast(`读取条目失败：${err?.message || err}`, true);
    }
  };
  modal.querySelector('#tr_wb_edit_save')?.addEventListener('click', async () => {
    if (!editingWbTarget) return;
    const { bookName, uid } = editingWbTarget;
    const saveBtn = modal.querySelector('#tr_wb_edit_save');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳ 保存中...'; }
    try {
      const data = await loadWorldbookData(bookName);
      const entryKey = data?.entries?.[uid] !== undefined
        ? uid
        : Object.keys(data?.entries || {}).find((k) => data.entries[k] && Number(data.entries[k].uid) === Number(uid));
      if (entryKey === undefined || !data?.entries?.[entryKey]) {
        throw new Error('目标条目已不存在');
      }
      const target = data.entries[entryKey];
      const nextComment = String(modal.querySelector('#tr_wb_edit_comment')?.value || '').trim();
      const rawKeys = String(modal.querySelector('#tr_wb_edit_keys')?.value || '');
      const nextKeys = rawKeys.split(/[,，/]+/).map((s) => s.trim()).filter(Boolean);
      const nextDisable = !Boolean(modal.querySelector('#tr_wb_edit_enabled')?.checked);
      const nextContent = String(modal.querySelector('#tr_wb_edit_content')?.value || '');

      const curComment = String(target.comment || '').trim();
      const curKeys = Array.isArray(target.key) ? target.key.map((s) => String(s || '').trim()).filter(Boolean) : [];
      const curDisable = Boolean(target.disable);
      const curContent = String(target.content || '');
      const isUnchanged = nextComment === curComment
        && nextDisable === curDisable
        && nextContent === curContent
        && JSON.stringify(nextKeys) === JSON.stringify(curKeys);
      if (isUnchanged) {
        closeWbEditor();
        showToast('内容未改动，已跳过保存与快照');
        return;
      }

      await saveRollbackSnapshot({
        id: `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        cardKey: getSnapshotCardKey(),
        createdAt: Date.now(),
        summary: `手动编辑《${bookName}》[#${uid}] ${nextComment}`,
        deltas: {
          [bookName]: {
            existed: true,
            modified: { [String(entryKey)]: JSON.parse(JSON.stringify(target)) },
            createdUids: [],
          },
        },
      }).catch(() => {});

      target.comment = nextComment;
      target.key = nextKeys;
      target.disable = nextDisable;
      target.content = nextContent;

      await saveWorldbookData(bookName, data, false);
      const freshArr = sortEntriesInHostOrder(data.entries);
      wbEntriesCache.set(bookName, freshArr);
      renderWorldbookPicker(modal);
      renderSnapshotList(modal);
      refreshChatHeaderBadges(modal);
      await refreshHostWorldbookUI([bookName], true).catch(() => {});
      closeWbEditor();
      showToast(`✅ 已保存《${bookName}》[#${uid}]`);
    } catch (err) {
      showToast(`保存失败：${err?.message || err}`, true);
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '💾 保存修改'; }
    }
  });

  let pendingPromptAction = null;
  const closeInAppPrompt = () => {
    pendingPromptAction = null;
    modal.querySelector('#tr_inapp_prompt_mask')?.classList.remove('open');
  };
  const submitInAppPrompt = () => {
    const fn = pendingPromptAction;
    const val = modal.querySelector('#tr_inapp_prompt_input')?.value ?? '';
    closeInAppPrompt();
    if (typeof fn === 'function') fn(val);
  };
  modal.querySelector('#tr_inapp_prompt_close')?.addEventListener('click', closeInAppPrompt);
  modal.querySelector('#tr_inapp_prompt_cancel')?.addEventListener('click', closeInAppPrompt);
  modal.querySelector('#tr_inapp_prompt_mask')?.addEventListener('click', (e) => {
    if (e.target === modal.querySelector('#tr_inapp_prompt_mask')) closeInAppPrompt();
  });
  modal.querySelector('#tr_inapp_prompt_ok')?.addEventListener('click', submitInAppPrompt);
  modal.querySelector('#tr_inapp_prompt_input')?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); submitInAppPrompt(); }
  });
  modal.querySelector('#tr_chat_log')?.addEventListener('click', (e) => {
    const chip = e.target?.closest?.('.tr-welcome-chip');
    if (!chip) return;
    const promptTxt = chip.getAttribute('data-prompt') || '';
    const inp = modal.querySelector('#tr_user_input');
    if (inp && promptTxt) {
      inp.value = promptTxt;
      try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.set(getCardScopedDraftKey(), promptTxt); } catch {}
      inp.focus();
      showToast('✨ 已填入快捷指令，可直接点击「发送」或补充细节');
    }
  });
  bindTaopiWizardEvents(modal);

    modal._openInAppPrompt = (title, defaultVal, placeholder, onSubmit) => {
    modal.querySelector('#tr_inapp_prompt_title').textContent = title;
    const inp = modal.querySelector('#tr_inapp_prompt_input');
    inp.value = String(defaultVal ?? '');
    inp.placeholder = String(placeholder ?? '');
    pendingPromptAction = onSubmit;
    modal.querySelector('#tr_inapp_prompt_mask').classList.add('open');
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  };

  modal.querySelector('#tr_floor_mode')?.addEventListener('change', (e) => {
    const nextFloorMode = e.target.value;
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.floorMode = nextFloorMode;
    }, { fieldGroup: 'context' });
    renderFloorControls(modal);
  });

  modal.querySelector('#tr_act_diagnose')?.addEventListener('click', async () => {
    if (currentAbortCtrl) return showToast('当前有请求正在进行，请稍候', true);
    showToast('🩺 正在只读扫描全卡正则/脚本/变量与最近楼层...');
    try {
      const report = await runReadOnlyCardDiagnosis();
      const diagPrompt = `请根据以下【本地只读排雷体检报告】，帮我排查为什么出现掉状态栏、爆代码、爆思维链、变量异常或正则/脚本冲突：\n\n${report}\n\n要求：\n1. 明确区分病根在「酒馆全局正则/外部插件」还是「当前角色卡内部」；\n2. 如果是全局正则冲突，只告诉我具体哪条全局正则的名字并指导我手动关闭（严禁尝试修改全局）；\n3. 如果是当前角色卡内部问题，先给我清晰的修复方案与查漏补缺，等我确认后再输出 JSON 补丁。`;
      runChatTurn(modal, diagPrompt);
    } catch (err) {
      showToast(`诊断失败：${err?.message || err}`, true);
    }
  });

  modal.querySelector('#tr_wb_budget_badge')?.addEventListener('click', () => {
    const b = updateWbBudgetBadge(modal);
    if (!b) return;
    const fmt = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`));
    showToast(
      `📊 策划上下文估算约 ${fmt(b.total)} Token（基础+备忘 ${fmt(b.baseTokens)} · 角色/世界书 ${fmt(b.ctxTokens)} · 可见历史 ${fmt(b.histTokens)} · 待发/自动保活图(${b.retainedImgCount}张) ${fmt(b.pendingTokens + b.imgTokens)}）`,
      false,
      { duration: 5500 }
    );
  });

  const userInputEl = modal.querySelector('#tr_user_input');
  if (userInputEl) {
    let wbBudgetInputTimer = null;
    userInputEl.addEventListener('input', () => {
      if (wbBudgetInputTimer) clearTimeout(wbBudgetInputTimer);
      wbBudgetInputTimer = setTimeout(() => {
        wbBudgetInputTimer = null;
        updateWbBudgetBadge(modal);
      }, 250);
    });
  }
  if (userInputEl && typeof MKW_DraftStore !== 'undefined') {
    const savedCardModDraft = MKW_DraftStore.get(getCardScopedDraftKey());
    if (savedCardModDraft) userInputEl.value = savedCardModDraft;
    userInputEl.addEventListener('input', () => {
      MKW_DraftStore.set(getCardScopedDraftKey(), userInputEl.value);
    });
    userInputEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        modal.querySelector('#tr_send_btn')?.click();
        return;
      }
      const topWin = getTopWin();
      const isCoarse = Boolean(topWin?.matchMedia?.('(pointer: coarse)')?.matches || (Number(topWin?.innerWidth) || 1024) <= 640);
      if (!isCoarse && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        modal.querySelector('#tr_send_btn')?.click();
      }
    });
  }

  const trSendBtn = modal.querySelector('#tr_send_btn');
  if (trSendBtn) {
    let sendTouchStart = null;
    let lastTouchSendAt = 0;
    const doCardSend = () => {
      if (trSendBtn.disabled) return;
      const inp = modal.querySelector('#tr_user_input');
      const txt = (inp.value || '').trim();
      let hasPendingHandoffNow = false;
      try {
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
          hasPendingHandoffNow = Boolean(MKW_Personas.getPendingHandoff('chat'));
        }
      } catch {}
      if (!txt && pendingAttachments.length === 0 && !hasPendingHandoffNow) return showToast('请先输入指令或上传附件', true);
      inp.value = '';
      try { inp.blur?.(); } catch {}
      try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.clear(getCardScopedDraftKey()); } catch {}
      const sendTxt = txt || (pendingAttachments.length > 0 ? '请分析我上传的附件并给出建议。' : '');
      runChatTurn(modal, sendTxt);
    };
    trSendBtn.addEventListener('touchstart', (ev) => {
      const t = ev.touches && ev.touches[0];
      sendTouchStart = t ? {
        x: typeof t.screenX === 'number' ? t.screenX : t.clientX,
        y: typeof t.screenY === 'number' ? t.screenY : t.clientY,
      } : null;
    }, { passive: true });
    trSendBtn.addEventListener('touchend', (ev) => {
      if (trSendBtn.disabled) { sendTouchStart = null; return; }
      const t = ev.changedTouches && ev.changedTouches[0];
      if (sendTouchStart && t) {
        const ex = typeof t.screenX === 'number' ? t.screenX : t.clientX;
        const ey = typeof t.screenY === 'number' ? t.screenY : t.clientY;
        const dist = Math.hypot(ex - sendTouchStart.x, ey - sendTouchStart.y);
        sendTouchStart = null;
        if (dist > 32) return;
      } else {
        sendTouchStart = null;
      }
      lastTouchSendAt = Date.now();
      try { ev.preventDefault(); } catch {}
      doCardSend();
    }, { passive: false });
    trSendBtn.addEventListener('click', () => {
      if (Date.now() - lastTouchSendAt < 500) return;
      doCardSend();
    });
  }

  // 附件上传：图片自动压缩转多模态 DataURL，源码/JSON/文本文件读取内容（上限 300KB）
  modal.querySelector('#tr_chat_attach')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    for (const file of files) {
      if (pendingAttachments.length >= 5) {
        showToast('单次最多附带 5 个附件', true);
        break;
      }
      const name = file.name || 'attachment';
      if (Number(file.size) > 10 * 1024 * 1024) {
        showToast(`文件「${name}」超过 10MB 单文件内存保护上限，已跳过`, true);
        continue;
      }
      const isImg = (file.type && file.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
      if (isImg) {
        try {
          const dataUrl = await compressImageToDataUrl(file, 1280);
          pendingAttachments.push({ name, kind: 'image', dataUrl, kbStr: `${Math.round((dataUrl.length * 0.75) / 1024)}KB` });
        } catch {
          showToast(`读取图片失败：${name}`, true);
        }
      } else {
        showToast('策划工作台仅支持上传图片，上传文件请前往统筹页', true);
      }
    }
    renderAttachmentBar(modal);
  });

  modal.querySelector('#tr_stop_btn')?.addEventListener('click', () => {
    if (currentAbortCtrl) currentAbortCtrl.abort();
  });
  (() => {
    let wbClearArmed = false;
    let wbClearArmedCardKey = '';
    let wbClearTimer = null;
    const clearBtn = modal.querySelector('#tr_clear_chat_btn');
    const resetClearArm = () => {
      clearTimeout(wbClearTimer);
      wbClearTimer = null;
      wbClearArmed = false;
      wbClearArmedCardKey = '';
      if (clearBtn) {
        clearBtn.textContent = '清空';
        clearBtn.classList.remove('danger');
        clearBtn.classList.add('sec');
      }
    };
    _resetWbClearConfirmFn = resetClearArm;
    clearBtn?.addEventListener('click', () => {
      const curKey = activeChatCardKey || getChatSessionCardKey();
      if (!wbClearArmed || wbClearArmedCardKey !== curKey) {
        wbClearArmed = true;
        wbClearArmedCardKey = curKey;
        clearTimeout(wbClearTimer);
        clearBtn.textContent = '确认清空?';
        clearBtn.classList.remove('sec');
        clearBtn.classList.add('danger');
        wbClearTimer = setTimeout(resetClearArm, 4000);
        showToast('再次点击「确认清空?」将彻底清空当前策划对话与交接记忆');
        return;
      }
      resetClearArm();
      wbChatClearSeq++;
      if (currentAbortCtrl) {
        try { currentAbortCtrl.abort(); } catch {}
        currentAbortCtrl = null;
      }
      chatHistory = [];
      chatSummary = '';
      if (curKey) saveCardChatSession(curKey, [], '').catch(() => {});
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.clearDept('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      pendingAttachments = [];
      renderAttachmentBar(modal);
      editingUserMsgIdx = -1;
      pendingReview = null;
      renderChatLog(modal);
      showToast('已彻底清空当前策划对话与交接记忆');
    });
  })();

  // 接口与词库事件
  modal.querySelector('#tr_api_mode')?.addEventListener('change', (e) => {
    const nextMode = e.target.value === 'profile' ? 'profile' : 'custom';
    cfg = updateConfig((draft) => {
      draft.apiMode = nextMode;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal);
    refreshChatHeaderBadges(modal);
  });
  const getEditingEndpoint = () => {
    const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
    const eid = modal._editingEndpointId || cfg.activeEndpointId;
    return eps.find((e) => e.id === eid) || (eid ? null : getActiveEndpoint(cfg));
  };
  modal._getEditingEndpoint = getEditingEndpoint;

  modal.querySelector('#tr_ep_sel')?.addEventListener('change', (e) => {
    saveCurrentApiFields();
    modal._editingEndpointId = e.target.value;
    const flt = modal.querySelector('#tr_ep_model_filter');
    if (flt) flt.value = '';
    renderSettingsTab(modal, { forceFillEndpoint: true });
  });
  modal.querySelector('#tr_ep_set_default')?.addEventListener('click', () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    if (!ep) return;
    modal._editingEndpointId = ep.id;
    cfg = updateConfig((draft) => {
      draft.activeEndpointId = ep.id;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal);
    refreshChatHeaderBadges(modal);
    showToast(`⭐ 已将「${ep.name || ep.id}」设为全局默认 API`);
  });
  modal.querySelector('#tr_ep_add')?.addEventListener('click', () => {
    saveCurrentApiFields();
    const id = 'ep_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const usedNames = new Set((cfg.endpoints || []).map((x) => String(x.name || '').trim()));
    let num = (cfg.endpoints || []).length + 1;
    while (usedNames.has(String(num))) num++;
    const newEp = {
      id,
      name: String(num),
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: '',
      models: [],
      temperature: 1,
      maxTokens: 65536,
      stream: true,
      sendTemperature: true,
    };
    modal._editingEndpointId = id;
    cfg = updateConfig((draft) => {
      if (!Array.isArray(draft.endpoints)) draft.endpoints = [];
      draft.endpoints.push(newEp);
      if (!draft.activeEndpointId) draft.activeEndpointId = id;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal, { forceFillEndpoint: true });
    showToast(`已新增 API「${num}」，填好后如需设为默认请点「⭐ 设为默认」`);
  });
  modal.querySelector('#tr_ep_del')?.addEventListener('click', () => {
    if (cfg.endpoints.length <= 1) return showToast('至少保留一个 API 配置', true);
    const curEp = getEditingEndpoint();
    const epName = curEp?.name || curEp?.model || '当前接口';
    modal._openLlmDelConfirm(
      '⚠️ 确认删除 API 配置',
      `确定要删除 API 配置<strong>「${esc(epName)}」</strong>吗？<br/><span class="tr-muted">删除后需重新填写地址与密钥。</span>`,
      () => {
        const deletedId = curEp.id;
        let resetCnt = 0;
        cfg = updateConfig((draft) => {
          draft.endpoints = (draft.endpoints || []).filter((x) => x.id !== deletedId);
          if (draft.activeEndpointId === deletedId && draft.endpoints[0]) draft.activeEndpointId = draft.endpoints[0].id;
          resetCnt = typeof cleanupDeletedRouteRefs === 'function' ? cleanupDeletedRouteRefs(draft, { deletedEpId: deletedId }) : 0;
        }, { fieldGroup: 'endpoints' });
        modal._editingEndpointId = cfg.endpoints[0]?.id || '';
        if (modal._syncRoutingDraftFromCfg) modal._syncRoutingDraftFromCfg();
        if (modal._syncCasualDraftFromCfg) modal._syncCasualDraftFromCfg();
        renderSettingsTab(modal, { forceFillEndpoint: true });
        showToast(resetCnt > 0 ? `🗑 已删除「${epName}」，${resetCnt} 个关联模块已回退全局` : `🗑 已删除 API 配置「${epName}」`);
      },
    );
  });

  const saveCurrentApiFields = () => {
    ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok', '#tr_ep_stream', '#tr_ep_send_temp', '#tr_ep_vision', '#tr_st_profile_sel'].forEach((sid) => {
      const f = modal.querySelector(sid);
      if (f?.dataset) delete f.dataset.mkwDirty;
    });
    const isProfile = cfg.apiMode === 'profile';
    const profileVal = isProfile ? modal.querySelector('#tr_st_profile_sel')?.value : null;
    const ep = !isProfile ? getEditingEndpoint() : null;
    const epId = ep?.id || null;
    // 防跨线路串写铁闸：若表单当前渲染的归属线路与目标编辑线路不一致，严禁把旧输入框内容写入新线路
    if (!isProfile && epId && modal._renderedEndpointId && modal._renderedEndpointId !== epId) {
      return;
    }
    const epPatch = ep ? (() => {
      const tVal = modal.querySelector('#tr_ep_temp').value;
      const stEl = modal.querySelector('#tr_ep_stream');
      const stTempEl = modal.querySelector('#tr_ep_send_temp');
      const patch = {
        name: modal.querySelector('#tr_ep_name').value.trim() || String((cfg.endpoints || []).indexOf(ep) + 1 || 1),
        baseUrl: modal.querySelector('#tr_ep_url').value.trim(),
        apiKey: modal.querySelector('#tr_ep_key').value.trim(),
        model: modal.querySelector('#tr_ep_model').value.trim(),
        temperature: tVal !== '' && Number.isFinite(Number(tVal)) ? Number(tVal) : 1,
        maxTokens: Number(modal.querySelector('#tr_ep_maxtok').value) || 65536,
      };
      if (stEl) patch.stream = stEl.checked;
      if (stTempEl) patch.sendTemperature = stTempEl.checked;
      patch.supportsVision = modal.querySelector('#tr_ep_vision')?.checked !== false;
      return patch;
    })() : null;
    cfg = updateConfig((draft) => {
      if (isProfile) {
        draft.stProfileId = profileVal;
      } else if (epId && epPatch) {
        const target = (draft.endpoints || []).find((x) => x.id === epId);
        if (target) Object.assign(target, epPatch);
      }
    }, { fieldGroup: 'endpoints' });
    syncAllRoutingDisplays();
  };

  const syncAllRoutingDisplays = () => {
    renderModuleRoutingCard(modal);
    renderCasualRoutingCard(modal);
    renderPersonaMemoryCard(modal);
    refreshChatHeaderBadges(modal);
    renderChatLog(modal);
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
  };

  (() => {
    const mfInp = modal.querySelector('#tr_ep_model_filter');
    if (!mfInp) return;
    let mfTimer = null;
    mfInp.addEventListener('input', (e) => {
      const val = e.target.value;
      if (mfTimer) clearTimeout(mfTimer);
      mfTimer = setTimeout(() => {
        mfTimer = null;
        const ep = getEditingEndpoint();
        renderModelPicker(modal, ep, val);
      }, 150);
    });
    registerWorkbenchCleanup(() => { if (mfTimer) { clearTimeout(mfTimer); mfTimer = null; } });
  })();
  modal.querySelector('#tr_ep_model_sel')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    modal.querySelector('#tr_ep_model').value = val;
    saveCurrentApiFields();
    showToast(`已切换模型：${val}`);
  });

  // 输入框失焦/变更时自动持久化，避免切换标签页或关闭窗口时丢失未点保存的改动
  ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok', '#tr_ep_stream', '#tr_ep_send_temp', '#tr_ep_vision', '#tr_st_profile_sel'].forEach((selId) => {
    const el = modal.querySelector(selId);
    if (el) {
      el.addEventListener('change', () => saveCurrentApiFields());
      el.addEventListener('blur', () => saveCurrentApiFields());
    }
  });

  modal.querySelector('#tr_jb_trim')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    cfg = updateConfig((draft) => {
      draft.jbTrimRolls = checked;
    }, { fieldGroup: 'preset' });
  });
  modal.querySelector('#tr_jb_preset_sel')?.addEventListener('change', (e) => {
    modal._editingPresetId = String(e.target.value || '');
    renderSettingsTab(modal);
  });
  modal.querySelector('#tr_jb_set_default')?.addEventListener('click', () => {
    const targetId = String(modal._editingPresetId ?? cfg.activeLlmPresetId ?? '');
    cfg = updateConfig((draft) => {
      draft.activeLlmPresetId = targetId || '__builtin_jb__';
      draft.jbToolSink = targetId !== 'none';
    }, { fieldGroup: 'preset' });
    renderSettingsTab(modal);
    const label = targetId === 'none'
      ? '⭐ 已将「不使用破限（纯直连）」设为全局默认'
      : (targetId === '__st_main_preset__'
        ? '⭐ 已将「酒馆当前主预设」设为全局默认破限'
        : (targetId ? `⭐ 已将「${(cfg.llmPresets || []).find((p) => p.id === targetId)?.name || ''}」设为全局默认破限` : '⭐ 已将「脚本内置破限（ToolCall）」设为全局默认'));
    showToast(label);
  });
  modal.querySelector('#tr_jb_preset_regex')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    cfg = updateConfig((draft) => {
      draft.applyStPromptRegex = checked;
    }, { fieldGroup: 'preset' });
    renderSettingsTab(modal);
  });
  modal.querySelector('#tr_jb_preset_import')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed = parseImportedLlmPreset(file.name, rawText);
      if (!parsed.entries || parsed.entries.length === 0) {
        throw new Error('未在 JSON 文件中解析到有效条目');
      }
      modal._editingPresetId = parsed.id;
      cfg = updateConfig((draft) => {
        draft.llmPresets = Array.isArray(draft.llmPresets) ? draft.llmPresets : [];
        draft.llmPresets.push(parsed);
      }, { fieldGroup: 'preset' });
      renderSettingsTab(modal);
      const cnt = parsed.entries.filter((x) => !x.lockedCore && x.enabled !== false).length;
      showToast(`✅ 已导入预设「${parsed.name}」（共 ${cnt} 条），如需设为默认请点「⭐ 设为全局默认」`);
    } catch (err) {
      showToast(`导入预设失败：${err?.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });
  modal.querySelector('#tr_jb_preset_export')?.addEventListener('click', () => {
    let exportName = '幕后工坊默认破限预设';
    let exportEntries = [];
    const editPid = modal._editingPresetId !== undefined ? modal._editingPresetId : (cfg.activeLlmPresetId || '');
    const activeCustom = (cfg.llmPresets || []).find((p) => p.id === editPid) || null;
    if (activeCustom) {
      normalizePresetEntries(activeCustom);
      exportName = activeCustom.name || '导入预设';
      exportEntries = (activeCustom.entries || []).map((ent) => ({
        id: ent.id,
        name: ent.name,
        role: ent.role,
        content: ent.content,
        enabled: ent.enabled !== false,
        ...(ent.lockedCore ? { lockedCore: true } : {}),
      }));
    } else if (editPid === '__st_main_preset__') {
      const stMsgs = readSTMainPresetMessages();
      if (!stMsgs.length) return showToast('酒馆当前主预设中没有可导出的有效条目', true);
      exportName = '酒馆当前主预设';
      exportEntries = stMsgs.map((m, idx) => ({
        id: `st_${idx + 1}`,
        name: `主预设条目_${idx + 1}`,
        role: m.role,
        content: m.content,
        enabled: true,
      }));
    } else if (editPid === 'none') {
      return showToast('当前为「纯直连（不使用破限）」，无预设条目可导出', true);
    } else {
      exportEntries = JB_ENTRIES.map((ent, idx) => ({
        id: ent.id || `jb_${idx + 1}`,
        name: ent.name || `默认条目_${idx + 1}`,
        role: ent.role,
        content: ent.content,
        enabled: true,
      }));
    }
    const exportObj = { [exportName]: { entries: exportEntries } };
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const doc = getTopWin().document;
    const a = doc.createElement('a');
    a.href = url;
    a.download = `幕后工坊预设_${String(exportName).replace(/[\\/:*?"<>|]/g, '_')}.json`;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`📤 已导出预设「${exportName}」`);
  });
  modal.querySelector('#tr_jb_preset_del')?.addEventListener('click', () => {
    const editPid = modal._editingPresetId !== undefined ? modal._editingPresetId : (cfg.activeLlmPresetId || '');
    const cur = (cfg.llmPresets || []).find((p) => p.id === editPid) || null;
    if (!cur) return showToast('当前未选中可删除的导入预设', true);
    const doDel = () => {
      const deletedPreId = cur.id;
      let resetCnt = 0;
      cfg = updateConfig((draft) => {
        draft.llmPresets = (draft.llmPresets || []).filter((p) => p.id !== deletedPreId);
        if (draft.activeLlmPresetId === deletedPreId) draft.activeLlmPresetId = '__builtin_jb__';
        resetCnt = typeof cleanupDeletedRouteRefs === 'function' ? cleanupDeletedRouteRefs(draft, { deletedPresetId: deletedPreId }) : 0;
      }, { fieldGroup: 'preset' });
      modal._editingPresetId = cfg.activeLlmPresetId || '';
      if (modal._syncRoutingDraftFromCfg) modal._syncRoutingDraftFromCfg();
      renderSettingsTab(modal);
      showToast(resetCnt > 0 ? `🗑 已删除「${cur.name}」，${resetCnt} 个关联模块已回退全局` : `🗑 已删除预设「${cur.name}」`);
    };
    if (typeof modal._openLlmDelConfirm === 'function') {
      modal._openLlmDelConfirm('🗑 删除导入预设', `确定要删除已导入预设 <b>${esc(cur.name)}</b> 吗？`, doDel);
    } else {
      doDel();
    }
  });

  modal.querySelector('#tr_api_save_btn')?.addEventListener('click', () => {
    saveCurrentApiFields();
    renderSettingsTab(modal);
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    if (msgEl && cfg.apiMode !== 'profile' && ep) {
      msgEl.textContent = `已保存：${ep.name}（${ep.model || '未填模型'}）`;
    }
    showToast('✅ 已保存接口配置（已同步写入本机缓存与数据库）');
  });
  modal.querySelector('#tr_fetch_models_btn')?.addEventListener('click', singleClick(async () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    msgEl.textContent = '正在拉取模型列表...';
    try {
      const ids = await fetchRelayModels(ep.baseUrl, ep.apiKey);
      const epId = ep.id;
      const nextModel = (ids.length > 0 && (!ep.model || !ids.includes(ep.model))) ? ids[0] : null;
      if (nextModel) modal.querySelector('#tr_ep_model').value = nextModel;
      cfg = updateConfig((draft) => {
        const target = (draft.endpoints || []).find((x) => x.id === epId);
        if (target) {
          target.models = ids;
          if (nextModel) target.model = nextModel;
        }
      }, { fieldGroup: 'endpoints' });
      const updatedEp = (cfg.endpoints || []).find((x) => x.id === epId) || ep;
      const flt = modal.querySelector('#tr_ep_model_filter');
      if (flt) flt.value = '';
      renderModelPicker(modal, updatedEp, '');
      refreshChatHeaderBadges(modal);
      msgEl.textContent = `已拉取 ${ids.length} 个模型，请在下方下拉框直接选择`;
      showToast(`✅ 拉取成功（${ids.length} 个模型），可在下拉框切换`);
    } catch (err) {
      msgEl.textContent = err.message || String(err);
      showToast(err.message || '拉取失败', true);
    }
  }));

  // 各部门独立路由与工作记录事件（默认展示「统筹」）
  const DEFAULT_ROUTING_MOD_KEY = 'preset';
  modal._routingModKey = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
  modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  modal._syncRoutingDraftFromCfg = () => {
    modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  };
  const ensureDraftSlot = (k) => {
    if (!modal._routingDraft || typeof modal._routingDraft !== 'object') {
      modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
    }
    if (!modal._routingDraft[k]) {
      modal._routingDraft[k] = (k === 'taopi')
        ? { api: '', preset: '' }
        : { api: '', preset: '', memMode: 'disabled', keepRounds: (k === 'card_mod' || k === 'preset') ? 25 : 15 };
    }
    return modal._routingDraft[k];
  };
  modal.querySelector('#tr_rt_mod_sel')?.addEventListener('change', (e) => {
    modal._routingModKey = e.target.value || DEFAULT_ROUTING_MOD_KEY;
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_api_sel')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.api = String(e.target.value || '');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_preset_sel')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.preset = String(e.target.value || '');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_mem_mode')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.memMode = String(e.target.value || 'ai');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_mem_rounds')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.keepRounds = Number(e.target.value) || 6;
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_reset_btn')?.addEventListener('click', () => {
    const k = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
    modal._routingDraft[k] = (k === 'taopi')
      ? { api: '', preset: '' }
      : { api: '', preset: '', memMode: 'disabled', keepRounds: (k === 'card_mod' || k === 'preset') ? 25 : 15 };
    renderModuleRoutingCard(modal);
    showToast('已重置当前模块草稿，点「保存并应用」生效');
  });
  modal._syncCasualDraftFromCfg = () => {
    modal._casualDraft = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(cfg.casualChatRouting)
      : { enabled: false, api: '', routerMode: 'hybrid' };
  };
  modal._syncCasualDraftFromCfg();
  modal.querySelector('#tr_casual_enabled')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.enabled = Boolean(e.target.checked);
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_api_sel')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.api = String(e.target.value || '').trim();
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_mode_sel')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.routerMode = 'local';
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_vision')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.supportsVision = Boolean(e.target.checked);
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_save_btn')?.addEventListener('click', () => {
    const nextCasual = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(modal._casualDraft)
      : { enabled: false, api: '', routerMode: 'hybrid' };
    cfg = updateConfig((draft) => {
      draft.casualChatRouting = nextCasual;
    }, { fieldGroup: 'routing' });
    modal._syncCasualDraftFromCfg();
    syncAllRoutingDisplays();
    const cr = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
    showToast(cr?.active ? `✅ 闲聊分流已生效（${cr.apiLabel}）` : (cfg.casualChatRouting?.enabled ? '✅ 已保存（未配置有效闲聊端点，当前全部兜底走各模块默认模型）' : '✅ 已关闭日常闲聊分流，全部恢复各模块默认模型'));
  });
  modal.querySelector('#tr_casual_clear_btn')?.addEventListener('click', () => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.api = '';
    const nextCasual = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(modal._casualDraft)
      : { enabled: false, api: '', routerMode: 'hybrid' };
    cfg = updateConfig((draft) => {
      draft.casualChatRouting = nextCasual;
    }, { fieldGroup: 'routing' });
    modal._syncCasualDraftFromCfg();
    syncAllRoutingDisplays();
    showToast('已清空闲聊端点，全部恢复走各模块默认模型兜底');
  });

  modal._syncPersonaMemDraftFromCfg = () => {
    const pm = cfg.personaMemory && typeof cfg.personaMemory === 'object' ? cfg.personaMemory : {};
    modal._pmemDraft = {
      mode: pm.mode === 'ai' ? 'ai' : 'local',
      cycleRounds: Math.max(5, Math.min(200, Math.round(Number(pm.cycleRounds) || 50))),
    };
  };
  modal._syncPersonaMemDraftFromCfg();
  modal.querySelector('#tr_pmem_mode_sel')?.addEventListener('change', (e) => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    modal._pmemDraft.mode = e.target.value === 'ai' ? 'ai' : 'local';
    renderPersonaMemoryCard(modal);
  });
  modal.querySelector('#tr_pmem_cycle_sel')?.addEventListener('change', (e) => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    modal._pmemDraft.cycleRounds = Math.max(5, Math.min(200, Math.round(Number(e.target.value) || 50)));
    renderPersonaMemoryCard(modal);
  });
  modal.querySelector('#tr_pmem_save_btn')?.addEventListener('click', () => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    const nextPmem = {
      mode: modal._pmemDraft.mode === 'ai' ? 'ai' : 'local',
      cycleRounds: Math.max(5, Math.min(200, Math.round(Number(modal._pmemDraft.cycleRounds) || 50))),
    };
    cfg = updateConfig((draft) => {
      draft.personaMemory = nextPmem;
    }, { fieldGroup: 'memory' });
    modal._syncPersonaMemDraftFromCfg();
    renderPersonaMemoryCard(modal);
    renderChatLog(modal);
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
    showToast(cfg.personaMemory.mode === 'ai'
      ? `✅ 已保存：全员个人记忆每满 ${cfg.personaMemory.cycleRounds} 轮自动 AI 封存回忆卡`
      : `✅ 已保存：全员个人记忆脚本本地滚动保留最近 ${cfg.personaMemory.cycleRounds} 轮`);
  });
  const getPmemTargetInfo = () => {
    const sel = modal.querySelector('#tr_pmem_target_sel');
    const pid = String(sel?.value || 'all');
    if (pid === 'all') return { pid: 'all', label: '全员', fileTag: '全员记忆' };
    const pObj = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getById === 'function' ? MKW_Personas.getById(pid) : null;
    const nm = pObj?.nickname || pObj?.name || pid;
    return { pid, label: `「${nm}」`, fileTag: `${nm}记忆` };
  };
  modal.querySelector('#tr_pmem_export_btn')?.addEventListener('click', singleClick(async () => {
    if (typeof exportAllPersonaMemoryBundle !== 'function') return;
    const info = getPmemTargetInfo();
    try {
      const bundle = await exportAllPersonaMemoryBundle(info.pid);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const topDoc = getTopWin().document;
      const a = topDoc.createElement('a');
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      a.href = url;
      a.download = `幕后工坊_${info.fileTag}_${stamp}.json`;
      topDoc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`📤 已导出${info.label}的个人记忆与好感度备份`);
    } catch (err) {
      showToast(`导出失败：${err?.message || err}`, true);
    }
  }));
  modal.querySelector('#tr_pmem_import_btn')?.addEventListener('click', () => {
    modal.querySelector('#tr_pmem_import_file')?.click();
  });
  modal.querySelector('#tr_pmem_clear_all_btn')?.addEventListener('click', () => {
    const info = getPmemTargetInfo();
    const isAll = info.pid === 'all';
    const runHardClear = async () => {
      try {
        if (typeof clearPersonaMemoriesHard === 'function') {
          await clearPersonaMemoriesHard(info.pid);
        } else if (typeof clearAllPersonaMemoriesHard === 'function') {
          await clearAllPersonaMemoriesHard();
        }
        renderPersonaMemoryCard(modal);
        renderChatLog(modal);
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
        showToast(`🗑 已彻底物理删除${info.label}的跨卡个人记忆与好感度记录`);
      } catch (err) {
        showToast(`删除失败：${err?.message || err}`, true);
      }
    };
    if (typeof modal._openLlmDelConfirm === 'function') {
      modal._openLlmDelConfirm(
        isAll ? '⚠️ 确认永久删除全部 全员记忆' : `⚠️ 确认永久删除${info.label}的记忆`,
        isAll
          ? '此操作将<strong>一次性物理清除全员</strong>的跨卡私聊原文、长期回忆卡、核心档案与好感度/羁绊记录，删除后无法恢复。<br/><br/><span style="color:var(--tr-warn,#b45309);font-weight:700;">💡 强烈建议先点「📤 导出」保存本地备份，确认无误后再执行删除！</span>'
          : `此操作将<strong>永久物理清除${esc(info.label)}</strong>的跨卡私聊原文、长期回忆卡、核心档案与好感度/羁绊记录（不影响其他 9 位同事），删除后无法恢复。<br/><br/><span style="color:var(--tr-warn,#b45309);font-weight:700;">💡 强烈建议先点「📤 导出」保存备份后再执行删除！</span>`,
        runHardClear,
      );
    } else {
      runHardClear();
    }
  });
  modal.querySelector('#tr_pmem_import_file')?.addEventListener('change', async (e) => {
    const file = e.target?.files?.[0];
    if (!file || typeof importAllPersonaMemoryBundle !== 'function') return;
    const info = getPmemTargetInfo();
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importAllPersonaMemoryBundle(parsed, info.pid);
      if (res?.ok && res.count > 0) {
        renderPersonaMemoryCard(modal);
        renderChatLog(modal);
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
        showToast(info.pid === 'all'
          ? `📥 已恢复 ${res.count} 位同事的长期记忆与好感度备份`
          : `📥 已恢复${info.label}的长期记忆与好感度备份`);
      } else {
        showToast('备份文件格式无效或不包含所选同事的记忆数据', true);
      }
    } catch (err) {
      showToast(`导入失败：${err?.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });

  modal.querySelector('#tr_rt_save_btn')?.addEventListener('click', () => {
    const nextRouting = typeof normalizeModuleRouting === 'function'
      ? normalizeModuleRouting(modal._routingDraft)
      : JSON.parse(JSON.stringify(modal._routingDraft || {}));
    cfg = updateConfig((draft) => {
      draft.moduleRouting = nextRouting;
    }, { fieldGroup: 'routing' });
    modal._syncRoutingDraftFromCfg();
    syncAllRoutingDisplays();
    showToast('✅ 各部门路由与工作记录配置已保存并应用');
  });
  modal.querySelector('#tr_rt_test_btn')?.addEventListener('click', () => {
    const k = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
    const route = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, k) : null;
    if (!route) return;
    const memInfo = route.hasMemory ? ` · 工作记录:${route.memMode}(${route.keepRounds}轮)` : ' · 无工作记录';
    showToast(`当前生效 [${route.moduleLabel}]：${route.apiLabel} · 破限:${route.presetLabel}${memInfo}`);
  });

  modal.querySelector('#tr_api_test_btn')?.addEventListener('click', singleClick(async () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    msgEl.textContent = '正在测试连接...';
    try {
      const testCfg = ep ? { ...cfg, activeEndpointId: ep.id } : cfg;
      const reply = await testApiConnection(testCfg);
      msgEl.textContent = `连接正常：${reply.slice(0, 40)}`;
      showToast('🟢 接口连接测试成功');
    } catch (err) {
      msgEl.textContent = `测试失败：${err.message || err}`;
      showToast(`🔴 ${err.message || err}`, true);
    }
  }));

  modal.querySelector('#tr_kb_file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      showToast('正在解析并导入外挂知识库...');
      const res = await importExternalKbFile(file);
      const bigTip = res.isLarge ? '（超大库建议优先用在线《同人图鉴》更省内存）' : '';
      showToast(`✅ 已导入《${res.name}》（${res.count.toLocaleString()} 条）${bigTip}`);
      renderKnowledgeStatus(modal);
    } catch (err) {
      showToast(`导入失败：${err.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });
  modal.querySelector('#tr_kb_clear')?.addEventListener('click', async () => {
    await removeLocalKb();
    renderKnowledgeStatus(modal);
    showToast('已清空本地外挂知识库');
  });

  modal.querySelector('#tr_snap_refresh')?.addEventListener('click', () => renderSnapshotList(modal));
  // v1.9.18 备份栏 · 清空脚本本地数据下拉交互
  (() => {
    const wipeCard = modal.querySelector('#tr_wipe_card');
    if (!wipeCard) return;
    let wipeMode = 'keep_api';
    const fmtKB = (b) => b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(0, Math.round(b / 1024))} KB`;

    const syncWipeUI = () => {
      const keepApi = wipeMode === 'keep_api';
      wipeCard.querySelectorAll('.mkw-wipe-seg-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.wmode === wipeMode);
      });
      const apiCell = modal.querySelector('#tr_wipe_api_cell');
      const apiSt = modal.querySelector('#tr_wipe_api_st');
      const apiSeg = modal.querySelector('#tr_wipe_seg_api');
      const apiSz = modal.querySelector('#tr_wipe_sz_api');
      const cTitle = modal.querySelector('#tr_wipe_confirm_title');
      if (apiCell) {
        apiCell.classList.toggle('is-keep', keepApi);
        apiCell.classList.toggle('is-wipe', !keepApi);
      }
      if (apiSt) apiSt.textContent = keepApi ? '保留' : '清空';
      if (apiSeg) apiSeg.style.opacity = keepApi ? '0.35' : '1';
      if (cTitle) {
        cTitle.textContent = keepApi
          ? '输入「清空」确认删除本地记录与缓存（保留 API 配置）'
          : '输入「清空」确认彻底删除全部脚本数据（含 API 配置）';
      }
      try {
        const bd = typeof estimateWorkshopStorageBreakdown === 'function' ? estimateWorkshopStorageBreakdown() : null;
        if (bd) {
          const tot = Math.max(1, bd.totalBytes);
          const uVal = modal.querySelector('#tr_wipe_usage_val');
          if (uVal) uVal.textContent = `本地键值 ${fmtKB(bd.totalBytes)} · 含 3 个独立库`;
          const sChat = modal.querySelector('#tr_wipe_sz_chat');
          const sAlb = modal.querySelector('#tr_wipe_sz_album');
          const sSnap = modal.querySelector('#tr_wipe_sz_snap');
          if (sChat) sChat.textContent = fmtKB(bd.chatBytes);
          if (sAlb) sAlb.textContent = fmtKB(bd.albumKbBytes);
          if (sSnap) sSnap.textContent = fmtKB(bd.snapUpdBytes);
          if (apiSz) apiSz.textContent = `${fmtKB(bd.apiBytes)} · ${keepApi ? '保留' : '清空'}`;
          const p1 = Math.max(10, Math.round((bd.chatBytes / tot) * 100));
          const p2 = Math.max(10, Math.round((bd.albumKbBytes / tot) * 100));
          const p3 = Math.max(10, Math.round((bd.snapUpdBytes / tot) * 100));
          const p4 = Math.max(6, 100 - p1 - p2 - p3);
          const e1 = modal.querySelector('#tr_wipe_seg_chat');
          const e2 = modal.querySelector('#tr_wipe_seg_album');
          const e3 = modal.querySelector('#tr_wipe_seg_snap');
          if (e1) e1.style.width = `${p1}%`;
          if (e2) e2.style.width = `${p2}%`;
          if (e3) e3.style.width = `${p3}%`;
          if (apiSeg) apiSeg.style.width = `${p4}%`;
        }
      } catch {}
    };

    wipeCard.addEventListener('toggle', () => { if (wipeCard.open) syncWipeUI(); });
    wipeCard.querySelectorAll('.mkw-wipe-seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        wipeMode = b.dataset.wmode === 'wipe_all' ? 'wipe_all' : 'keep_api';
        syncWipeUI();
      });
    });

    const exportBtn = modal.querySelector('#tr_wipe_export_btn');
    const importBtn = modal.querySelector('#tr_wipe_import_btn');
    const backupInput = modal.querySelector('#tr_wipe_import_file');
    exportBtn?.addEventListener('click', async () => {
      if (exportBtn.disabled) return;
      exportBtn.disabled = true;
      try {
        const payload = JSON.stringify(await exportWorkshopBackup(), null, 2);
        const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const doc = modal.ownerDocument || document;
        const a = doc.createElement('a');
        a.href = url;
        a.download = `幕后工坊备份_${new Date().toISOString().slice(0, 10)}.json`;
        if (doc.body) doc.body.appendChild(a);
        a.click();
        if (a.parentNode) a.parentNode.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('📦 已导出配置、预设和全员记忆（不含 API 密钥）');
      } catch (err) {
        showToast(`导出失败：${err?.message || err}`, true);
      } finally { exportBtn.disabled = false; }
      });
      importBtn?.addEventListener('click', () => backupInput?.click());
      backupInput?.addEventListener('change', async () => {
        const file = backupInput.files?.[0];
        backupInput.value = '';
        if (!file) return;
        try {
          const bundle = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
          validateWorkshopBackup(bundle);
          const scope = bundle.memory ? '配置、工坊预设和全员记忆' : '配置和工坊预设（旧版备份，不改动记忆）';
          modal._openLlmDelConfirm('导入工坊备份', '将覆盖当前的' + scope + '。本机 API 密钥将保留。', async () => {
            importBtn.disabled = true;
            try {
              const result = await importWorkshopBackup(bundle);
              cfg = result.cfg;
              modal._editingEndpointId = modal._renderedEndpointId = modal._editingPresetId = undefined;
              modal._syncRoutingDraftFromCfg?.();
              modal._syncCasualDraftFromCfg?.();
              modal._syncPersonaMemDraftFromCfg?.();
              markModalDirty();
              refreshAllViews();
              syncWorkshopEntries();
              showToast('已还原配置和工坊预设' + (result.count ? '、' + result.count + ' 人的记忆' : ''));
            } catch (err) {
              showToast('导入失败：' + err.message, true);
            } finally { importBtn.disabled = false; }
          }, '确认导入');
        } catch (err) { showToast('无法读取备份：' + err.message, true); }
      });

    const footerIdle = modal.querySelector('#tr_wipe_footer_idle');
    const confirmBox = modal.querySelector('#tr_wipe_confirm_box');
    const confirmInp = modal.querySelector('#tr_wipe_confirm_inp');
    const execBtn = modal.querySelector('#tr_wipe_exec_btn');

    const syncExecUnlock = () => {
      if (!execBtn || !confirmInp) return;
      execBtn.disabled = confirmInp.value.trim() !== '清空';
    };

    modal.querySelector('#tr_wipe_ask_btn')?.addEventListener('click', () => {
      syncWipeUI();
      if (footerIdle) footerIdle.style.display = 'none';
      if (confirmBox) confirmBox.style.display = 'flex';
      if (confirmInp) { confirmInp.value = ''; confirmInp.focus(); }
      syncExecUnlock();
    });

    modal.querySelector('#tr_wipe_cancel_btn')?.addEventListener('click', () => {
      if (confirmBox) confirmBox.style.display = 'none';
      if (footerIdle) footerIdle.style.display = 'flex';
      if (confirmInp) confirmInp.value = '';
      syncExecUnlock();
    });

    confirmInp?.addEventListener('input', syncExecUnlock);

    execBtn?.addEventListener('click', async () => {
      if (!confirmInp || confirmInp.value.trim() !== '清空') return;
      execBtn.disabled = true;
      execBtn.textContent = '清空中…';
      try {
        const keepApi = wipeMode === 'keep_api';
        await wipeAllWorkshopLocalData({ keepApi });
        cfg = loadConfig();
        modal._editingEndpointId = modal._renderedEndpointId = undefined;
        modal._editingPresetId = undefined;
        try { modal._syncRoutingDraftFromCfg?.(); } catch {}
        try { modal._syncCasualDraftFromCfg?.(); } catch {}
        try { modal._syncPersonaMemDraftFromCfg?.(); } catch {}
        chatHistory = [];
        pendingAttachments = [];
        if (confirmBox) confirmBox.style.display = 'none';
        if (footerIdle) footerIdle.style.display = 'flex';
        if (confirmInp) confirmInp.value = '';
        execBtn.textContent = '确认清空';
        syncWipeUI();
        try { refreshAllViews(); } catch {}
        try {
          const snapSel = modal.querySelector('#tr_snap_sel');
          const snapPrev = modal.querySelector('#tr_snap_preview');
          const snapRb = modal.querySelector('#tr_snap_rb_one');
          const snapDel = modal.querySelector('#tr_snap_del_one');
          const snapSum = modal.querySelector('#tr_snap_summary');
          const snapClear = modal.querySelector('#tr_snap_clear_all');
          if (snapSum) snapSum.textContent = '↩️ 世界书操作回滚快照（当前卡 0/5 条）';
          if (snapClear) snapClear.disabled = true;
          if (snapRb) snapRb.disabled = true;
          if (snapDel) snapDel.disabled = true;
          if (snapSel) snapSel.innerHTML = '<option value="">当前角色卡暂无回滚快照</option>';
          if (snapPrev) snapPrev.textContent = '修改或写入世界书前会自动保留最近 5 次快照。';
        } catch {}
        try { if (typeof MKW_EventBus !== 'undefined') { MKW_EventBus.emit('preset:refresh'); MKW_EventBus.emit('diag:refresh'); } } catch {}
        showToast(keepApi ? '🧹 已清空脚本本地数据（已保留 API 配置），酒馆本体完好' : '🧹 已彻底清空全部脚本本地数据，酒馆本体完好', false, { duration: 4500 });
      } catch (err) {
        execBtn.textContent = '确认清空';
        syncExecUnlock();
        showToast(`清空失败：${err?.message || err}`, true);
      }
    });
  })();

  modal.querySelector('#tr_snap_clear_all')?.addEventListener('click', async () => {
    const curKey = getSnapshotCardKey();
    if (!curKey) {
      showToast('当前未定位到角色卡，无法清空快照', true);
      return;
    }
    const allSnaps = await listRollbackSnapshots();
    const cardSnaps = allSnaps.filter((s) => String(s?.cardKey || '') === curKey);
    if (cardSnaps.length === 0) {
      showToast('当前角色卡暂无可清空的快照');
      return;
    }
    const doClearAll = async () => {
      const btn = modal.querySelector('#tr_snap_clear_all');
      if (btn) btn.disabled = true;
      try {
        for (const s of cardSnaps) {
          if (s?.id) await deleteRollbackSnapshot(s.id);
        }
        showToast(`🗑 已清空当前角色卡的 ${cardSnaps.length} 条回滚快照`);
        await renderSnapshotList(modal);
      } catch (err) {
        showToast(`清空快照失败：${err?.message || err}`, true);
        if (btn) btn.disabled = false;
      }
    };
    if (typeof modal._openLlmDelConfirm === 'function') {
      modal._openLlmDelConfirm(
        '确认清空本卡快照',
        `确定要清空当前角色卡的全部 <b>${cardSnaps.length}</b> 条回滚快照吗？清空后将无法通过快照回滚，此操作不可撤销。`,
        doClearAll
      );
    } else {
      await doClearAll();
    }
  });
  modal.querySelector('#tr_origin_refresh')?.addEventListener('click', () => renderOriginBackupsList(modal));

  // 崩溃中断恢复横幅事件
  modal.querySelector('#tr_crash_dismiss_btn')?.addEventListener('click', () => {
    clearPendingTx();
    renderCrashRecoveryBanner(modal);
    showToast('已清除中断提醒');
  });
  modal.querySelector('#tr_crash_recover_btn')?.addEventListener('click', async () => {
    const tx = getPendingTx();
    if (!tx) return renderCrashRecoveryBanner(modal);
    const btn = modal.querySelector('#tr_crash_recover_btn');
    btn.disabled = true;
    try {
      await recoverPendingTx(tx);
      wbEntriesCache.clear();
      renderCrashRecoveryBanner(modal);
      refreshAllViews();
      showToast('↩️ 已成功恢复到改动前状态！');
    } catch (err) {
      showToast(`恢复失败：${err?.message || err}`, true);
    } finally {
      btn.disabled = false;
    }
  });

  // 专家模式角色卡模块勾选事件
  const bindExpMod = (sel, key) => {
    modal.querySelector(sel).addEventListener('change', (e) => {
      const checked = e.target.checked;
      cfg = updateConfig((draft) => {
        if (!draft.expertCardModules) draft.expertCardModules = { basic: true, greetings: true, regex: true, scripts: true, variables: false };
        draft.expertCardModules[key] = checked;
      }, { fieldGroup: 'workbench' });
      renderExpertCardPicker(modal);
  if (cfg.workMode === 'card_mod' && cfg.cardModSubMode === 'expert') {
  }
    });
  };
  bindExpMod('#tr_exp_mod_basic', 'basic');
  bindExpMod('#tr_exp_mod_greet', 'greetings');
  bindExpMod('#tr_exp_mod_regex', 'regex');
  bindExpMod('#tr_exp_mod_scripts', 'scripts');
  bindExpMod('#tr_exp_mod_vars', 'variables');

  // 首次元文件备份确认弹窗事件
  const closeOriginConfirm = () => {
    pendingOriginApplyAction = null;
    modal.querySelector('#tr_origin_confirm_mask').classList.remove('open');
  };
  modal.querySelector('#tr_origin_confirm_cancel')?.addEventListener('click', closeOriginConfirm);
  modal.querySelector('#tr_origin_confirm_no')?.addEventListener('click', closeOriginConfirm);
  modal.querySelector('#tr_origin_confirm_ok')?.addEventListener('click', async () => {
    if (!pendingOriginApplyAction) return closeOriginConfirm();
    const act = pendingOriginApplyAction;
    const note = (modal.querySelector('#tr_origin_note_input')?.value || '').trim();
    const okBtn = modal.querySelector('#tr_origin_confirm_ok');
    okBtn.disabled = true;
    okBtn.textContent = '备份封存中（请勿退出）...';
    try {
      const originRec = await createOriginBackupForCurrentCard(act.extraBooks || [], note);
      const chatNote = originRec.chatBackup?.cloned ? '（含聊天副本）' : '';
      showToast(`🗄️ 原始元文件已封存${chatNote}，正在应用改动...`);
      modal.querySelector('#tr_origin_confirm_mask').classList.remove('open');
      pendingOriginApplyAction = null;
      renderOriginBackupsList(modal);
      await act.proceed();
    } catch (err) {
      showToast(`备份封存失败，已中止改动：${err?.message || err}`, true);
    } finally {
      okBtn.disabled = false;
      okBtn.textContent = '✅ 开始备份并应用改动';
    }
  });

  modal.querySelector('#tr_review_close')?.addEventListener('click', () => {
    modal.querySelector('#tr_review_mask').classList.remove('open');
  });
  modal.querySelector('#tr_review_sel_all')?.addEventListener('click', () => {
    if (!pendingReview) return;
    const eligible = pendingReview.ops.filter((o) => o._errors.length === 0);
    const allChecked = eligible.every((o) => o._checked);
    eligible.forEach((o) => { o._checked = !allChecked; });
    renderReviewList(modal);
  });
  modal.querySelector('#tr_review_apply')?.addEventListener('click', async () => {
    if (!pendingReview) return;
    const chosen = pendingReview.ops.filter((o) => o._checked);
    if (chosen.length === 0) return showToast('请至少勾选一条改动', true);
    const activePaneNow = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
    const isCardModMode = activePaneNow === 'chat' || (activePaneNow === '' && cfg?.workMode === 'card_mod');
    const wbOps = chosen.filter((o) => !o._isCardOp && !o._isGlobalOp);
    const cardOps = chosen.filter((o) => o._isCardOp && (!isCardModMode || String(o?.target || '').toLowerCase() === 'field'));
    const globalOps = isCardModMode ? [] : chosen.filter((o) => o._isGlobalOp);
    if (wbOps.length === 0 && cardOps.length === 0 && globalOps.length === 0) {
      return showToast('当前模式下不允许写入局部/全局正则或脚本，无有效可应用改动', true);
    }
    const btn = modal.querySelector('#tr_review_apply');
    btn.disabled = true;
    try {
      const msgIdx = pendingReview.msgIdx;
      const summary = pendingReview.summary;
      const extraBooks = wbOps.map((o) => o.book).filter(Boolean);
      modal.querySelector('#tr_review_mask').classList.remove('open');
      if (wbOps.length > 0 || cardOps.length > 0) {
        await ensureOriginBackupBeforeExpertApply(modal, extraBooks, async () => {
          await executeJointApply(modal, msgIdx, wbOps, cardOps, summary, globalOps);
        });
      } else {
        await executeJointApply(modal, msgIdx, [], [], summary, globalOps);
      }
    } catch (err) {
      showToast(`写入失败：${err.message || err}`, true);
    } finally {
      btn.disabled = false;
    }
  });
}

function getStandardsForCurrentMode() {
  if (cfg.workMode === 'card_mod') {
    if (cfg.cardModSubMode === 'expert') {
      return getAllStandards(cfg, 'card_mod', 'expert');
    }
    return getAllStandards(cfg, 'card_mod', 'normal');
  }
  return getAllStandards(cfg, 'taopi');
}

function setActiveStandardIdForCurrentMode(id) {
  if (cfg.workMode === 'card_mod') {
    if (cfg.cardModSubMode === 'expert') cfg.activeCardModExpertId = id;
    else cfg.activeCardModNormalId = id;
  } else {
    cfg.activeStandardId = id;
  }
}

function getEmptyChatHintHtml(cardKey = '') {
  if (typeof MKW_Personas !== 'undefined') {
    const w = MKW_Personas.getWelcomeGreeting('chat', cardKey);
    const bodyHtml = esc(w.body || '').replace(/\n/g, '<br/>');
    return `
      <div class="ws-welcome"><span class="ws-emblem"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14M5 9l4 1m-4 3 4 1m6-4 4-1m-4 5 4-1"/></svg></span>
        <strong style="font-size:13px;">${esc(w.title || '🛠️ 策划工作台')}</strong>
        <div style="font-size:12px;line-height:1.65;color:var(--tr-sub);">${bodyHtml}</div>
      </div>
    `;
  }
  return `
    <div style="display:flex;flex-direction:column;gap:7px;padding:11px 12px;border-radius:10px;border:1px solid var(--tr-bd);background:color-mix(in srgb,var(--tr-accent) 6%,var(--tr-card));">
      <strong style="font-size:13px;">🛠️ 策划工作台</strong>
      <div style="font-size:12px;line-height:1.65;color:var(--tr-sub);">
        在上方勾选想修改或参考的世界书，然后直接在下方输入框告诉我你的想法即可。所有改动都会先审核再写入，支持随时一键撤回。
      </div>
    </div>
  `;
}

function renderCrashRecoveryBanner(modal) {
  const bar = modal.querySelector('#tr_crash_banner');
  const txt = modal.querySelector('#tr_crash_text');
  if (!bar) return;
  const tx = getPendingTx();
  if (!tx) {
    bar.style.display = 'none';
    return;
  }
  const timeStr = tx.startedAt ? new Date(tx.startedAt).toLocaleString() : '未知时间';
  if (txt) {
    txt.textContent = `🚨 检测到上次改动（${tx.charName || '当前角色卡'} · ${timeStr}）写入中途异常中断（可能卡死/闪退），建议点击下方一键恢复到改动前！`;
  }
  bar.style.display = 'flex';
}

function renderExpertCardPicker(modal) {
  const picker = modal.querySelector('#tr_expert_card_picker');
  if (!picker) return;
  picker.style.display = 'flex';

  const mods = cfg.expertCardModules || { basic: true, greetings: true, regex: true, scripts: true, variables: false };
  modal.querySelector('#tr_exp_mod_basic').checked = mods.basic !== false;
  modal.querySelector('#tr_exp_mod_greet').checked = mods.greetings !== false;
  modal.querySelector('#tr_exp_mod_regex').checked = mods.regex !== false;
  modal.querySelector('#tr_exp_mod_scripts').checked = mods.scripts !== false;
  modal.querySelector('#tr_exp_mod_vars').checked = Boolean(mods.variables);

  const info = inspectCurrentCharacterCard();
  const rxLbl = modal.querySelector('#tr_exp_regex_lbl');
  const scLbl = modal.querySelector('#tr_exp_script_lbl');
  const sumEl = modal.querySelector('#tr_expert_card_summary');
  const metaEl = modal.querySelector('#tr_expert_card_meta');

  if (!info.available) {
    if (sumEl) sumEl.textContent = '🧩 当前角色卡可修改模块（未打开角色卡）';
    if (metaEl) metaEl.textContent = '请先在酒馆中打开要修改的角色卡。';
    return;
  }
  if (rxLbl) rxLbl.textContent = `局部正则 (${info.regexScripts.length}条)`;
  if (scLbl) scLbl.textContent = `角色脚本/状态栏 (${info.helperScripts.length}个)`;

  let tok = estimateTextTokens(`=== [当前角色卡完整元信息：${info.name}] ===\navatar: ${info.avatar}\nbound_worldbook: ${info.boundBook || '未绑定'}`);
  if (mods.basic !== false) {
    tok += 14;
    for (const [k, v] of Object.entries(info.fields || {})) {
      if (k === 'first_mes' || k === 'name' || !v) continue;
      tok += 6 + estimateTextTokens(v);
    }
  }
  if (mods.greetings !== false) {
    tok += 16 + (info.fields?.first_mes ? 6 + estimateTextTokens(info.fields.first_mes) : 0);
    for (let i = 0; i < info.alternateGreetings.length; i++) {
      tok += 8 + estimateTextTokens(info.alternateGreetings[i]);
    }
  }
  if (mods.regex !== false) {
    tok += 18;
    for (let i = 0; i < info.regexScripts.length; i++) {
      const r = info.regexScripts[i] || {};
      tok += 24 + estimateTextTokens(r.scriptName) + estimateTextTokens(r.findRegex) + estimateTextTokens(r.replaceString);
    }
  }
  if (mods.scripts !== false) {
    tok += 20;
    for (let i = 0; i < info.helperScripts.length; i++) {
      const s = info.helperScripts[i] || {};
      tok += 18 + estimateTextTokens(s.name) + estimateTextTokens(s.content);
    }
  }
  if (mods.variables) {
    tok += 24 + (info.chatVariables ? estimateTextTokens(JSON.stringify(info.chatVariables, null, 2)) : 8);
  }
  if (sumEl) sumEl.textContent = `🧩 当前角色卡模块：${info.name}（约${formatTokenCount(tok)} token）`;
  if (metaEl) metaEl.textContent = `备选开场白 ${info.alternateGreetings.length} 条 · 局部正则 ${info.regexScripts.length} 条 · 角色脚本 ${info.helperScripts.length} 个`;
}

function syncWorkModeUi(modal) {
  const diagBtn = modal.querySelector('#tr_act_diagnose');
  if (diagBtn) diagBtn.style.display = 'none';
}

function refreshAllViews() {
  const modal = getTopWin().document.getElementById(MODAL_ID);
  if (!modal) return;
  const activePane = modal.querySelector('.tr-pane.active');
  const activeTab = activePane?.getAttribute('data-pane') || 'taopi';

  if (activeTab === 'taopi') {
    renderTaopiTab(modal);
    renderKnowledgeStatus(modal);
  } else if (activeTab === 'chat') {
    renderCrashRecoveryBanner(modal);
    syncWorkModeUi(modal);
    renderExpertCardPicker(modal);
    refreshChatHeaderBadges(modal);
    renderContextSwitches(modal);
    renderFloorControls(modal);
    scanAllWorldbooks(modal, false);
    renderChatLog(modal);
  } else if (activeTab === 'album') {
    renderAlbumTab(modal, cfg, showToast, copyTextToClipboard);
  } else if (activeTab === 'settings') {
    renderSettingsTab(modal);
    renderOriginBackupsList(modal);
    renderApiDiagLogs(modal);
  }
}

async function refreshChatHeaderBadges(modal) {
  const targetInput = modal.querySelector('#tr_target_book');
  if (targetInput && targetInput.value !== (cfg.ui.targetBookOverride || '')) {
    targetInput.value = cfg.ui.targetBookOverride || '';
  }
}

function renderContextSwitches(modal) {
  const setChk = (id, val) => { const el = modal.querySelector(id); if (el) el.checked = Boolean(val); };
  const setVal = (id, val) => {
    const el = modal.querySelector(id);
    if (el && el !== modal.ownerDocument.activeElement && !el.dataset.mkwDirty) el.value = val;
  };
  setChk('#tr_inc_char', cfg.context.includeCharCard);
  setChk('#tr_inc_books', cfg.context.includeSourceBooks);
  setChk('#tr_skip_greet', cfg.context.skipGreeting);
  setChk('#tr_clean_chat', cfg.context.cleanText);
  setVal('#tr_floor_mode', cfg.context.floorMode || 'none');
  setVal('#tr_custom_strip_tags', cfg.context.customStripTags || '');
}

function renderFloorControls(modal) {
  const box = modal.querySelector('#tr_floor_params');
  const mode = cfg.context.floorMode || 'none';
  if (mode === 'none') {
    box.innerHTML = '';
  } else if (mode === 'recent') {
    box.innerHTML = `
      <label class="tr-label">最近层数
        <input id="tr_floor_recent" class="tr-input" type="number" min="1" max="50" value="${Number(cfg.context.recentFloors) || 6}" />
      </label>`;
    box.querySelector('#tr_floor_recent').addEventListener('change', (e) => {
      const nextVal = Math.max(1, Math.min(50, Number(e.target.value) || 6));
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.recentFloors = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
  } else {
    box.innerHTML = `
      <label class="tr-label">起始楼层
        <input id="tr_floor_start" class="tr-input" type="number" min="0" value="${cfg.context.rangeStart != null && cfg.context.rangeStart !== '' && Number.isFinite(Number(cfg.context.rangeStart)) ? Number(cfg.context.rangeStart) : 1}" />
      </label>
      <label class="tr-label">结束楼层
        <input id="tr_floor_end" class="tr-input" type="number" min="0" value="${cfg.context.rangeEnd != null && cfg.context.rangeEnd !== '' && Number.isFinite(Number(cfg.context.rangeEnd)) ? Number(cfg.context.rangeEnd) : 10}" />
      </label>`;
    box.querySelector('#tr_floor_start').addEventListener('change', (e) => {
      const nextVal = Math.max(0, Number(e.target.value) || 0);
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.rangeStart = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
    box.querySelector('#tr_floor_end').addEventListener('change', (e) => {
      const nextVal = Math.max(0, Number(e.target.value) || 0);
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.rangeEnd = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
  }
  renderFloorPreview(modal);
}

function renderFloorPreview(modal) {
  const el = modal.querySelector('#tr_floor_preview');
  if (!el) return;
  // v1.8.15 关闭附带楼层或设置折叠时走 O(1) 轻量计数，避免打开工坊时同步正则清洗几十层长聊天
  if (cfg.context.floorMode === 'none') {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const totalFloors = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    el.textContent = `当前聊天共 ${totalFloors} 层；已设为不附带聊天楼层。`;
    return;
  }
  const detailsEl = modal.querySelector('#tr_ctx_opt_card');
  if (detailsEl && !detailsEl.open) {
    if (!detailsEl.dataset.mkwFloorToggleBound) {
      detailsEl.dataset.mkwFloorToggleBound = '1';
      detailsEl.addEventListener('toggle', () => {
        if (detailsEl.open) renderFloorPreview(modal);
      });
    }
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const totalFloors = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    el.textContent = `当前聊天共 ${totalFloors} 层（展开设置后统计附带字数）。`;
    return;
  }
  const info = extractChatFloors(cfg.context);
  el.textContent = `当前聊天共 ${info.totalFloors} 层 → 本次将附带 ${info.count} 层（第 ${info.floors.join('、') || '无'} 楼，约 ${info.charCount.toLocaleString()} 字）。`;
}

function collectAllCheckedAndTouchedBooks(extraBooks = []) {
  const set = new Set();
  const sel = cfg.context?.worldbookSelections || {};
  for (const [bName, s] of Object.entries(sel)) {
    if (s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0))) {
      set.add(bName);
    }
  }
  for (const b of (extraBooks || [])) {
    if (b) set.add(b);
  }
  return Array.from(set);
}

async function ensureOriginBackupBeforeExpertApply(modal, extraBooks, proceedFn) {
  const info = inspectCurrentCharacterCard();
  if (!info.available) {
    await proceedFn();
    return;
  }
  const allBooksToSeal = collectAllCheckedAndTouchedBooks(extraBooks);
  const hasExisting = typeof hasOriginBackupByAvatar === 'function'
    ? await hasOriginBackupByAvatar(info.avatar || info.name)
    : Boolean(await getOriginBackupByAvatar(info.avatar || info.name));
  if (hasExisting) {
    // 若本次又勾选/涉及了之前未备份过的新世界书，自动补录进元文件（不覆盖已有原件）
    const added = await supplementOriginBackupBooks(allBooksToSeal);
    if (added > 0) renderOriginBackupsList(modal);
    await proceedFn();
    return;
  }
  // 首次改动该角色卡：弹出元文件封存提醒并等待用户确认
  pendingOriginApplyAction = { extraBooks: allBooksToSeal, proceed: proceedFn };
  const noteInp = modal.querySelector('#tr_origin_note_input');
  if (noteInp) noteInp.value = `${info.name || '角色卡'} · 首次改动前自动封存`;
  modal.querySelector('#tr_origin_confirm_mask').classList.add('open');
}

async function executeJointApply(modal, msgIdx, wbOps, cardOps, summary, globalOps = []) {
  const std = getActiveStandard(cfg);
  const info = inspectCurrentCharacterCard();
  const hasWb = Array.isArray(wbOps) && wbOps.length > 0;
  const hasCard = Array.isArray(cardOps) && cardOps.length > 0;
  const hasGlobal = Array.isArray(globalOps) && globalOps.length > 0;
  if (!hasWb && !hasCard && !hasGlobal) return;

  let jointSnapshot = null;
  let wbStats = { createdBooks: [], created: 0, updated: 0, patched: 0, deleted: 0, patchMisses: [] };
  let cardStats = { fields: 0, regex: 0, scripts: 0, misses: [] };

  // 预创建联合快照并写入崩溃保护事务日志
  const preCardSnap = hasCard && info.available ? info.rawSnapshot : null;
  const preSnapId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const tx = {
    status: 'writing', startedAt: Date.now(),
    charAvatar: info.avatar || info.name, charName: info.name,
  };

  try {
    if (hasWb) {
      const applyRules = { ...(std.rules || {}), ...(std.mode === 'card_mod' && std.subMode === 'normal' ? { defaultLight: cfg.normalPrefs?.defaultLight || 'green' } : {}) };
      const res = await applyOperationsWithSnapshot(wbOps, applyRules, summary, tx);
      jointSnapshot = res.snapshot;
      wbStats = res.stats;
    } else {
      jointSnapshot = {
        id: preSnapId,
        createdAt: Date.now(),
        summary: summary || '角色卡模块改动',
        books: {},
      };
    }

    if (hasCard) {
      jointSnapshot.cardSnapshot = preCardSnap;
      await saveRollbackSnapshot(jointSnapshot);
      tx.snapshotId = jointSnapshot.id;
      setPendingTx(tx);
      if (info.avatar && info.avatar !== getCurrentCharacterKeyFast()) throw new Error('角色已切换，已暂停写入');
      const cRes = await applyCardOperations(cardOps);
      cardStats = cRes.stats;
    }

    let globalStats = { applied: 0, blocked: [], snapshotId: '' };
    if (hasGlobal) {
      globalStats = await applyGlobalOperations(globalOps, {}, async (globalSnapshotId) => {
        jointSnapshot.globalSnapshotId = globalSnapshotId;
        await saveRollbackSnapshot(jointSnapshot);
        tx.snapshotId = jointSnapshot.id;
        tx.globalSnapshotId = globalSnapshotId;
        setPendingTx(tx);
      });
      if (globalStats.blocked.length > 0) {
        showToast(`⚠️ 安全铁闸已拦截 ${globalStats.blocked.length} 项越权全局改动：${globalStats.blocked[0]}`, true);
      }
    }

    clearPendingTx();

    const totalWritten = (wbStats.created + wbStats.updated + wbStats.patched + wbStats.deleted)
      + (cardStats.fields + cardStats.regex + cardStats.scripts)
      + (globalStats.applied || 0);

    if (totalWritten > 0 && Number.isInteger(msgIdx) && chatHistory[msgIdx]) {
      chatHistory[msgIdx].appliedSnapshot = jointSnapshot;
    }
    if (Array.isArray(wbStats.createdBooks) && wbStats.createdBooks.length > 0) {
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        wbStats.createdBooks.forEach((bn) => { sel[bn] = { all: true, uids: [] }; });
      }, { fieldGroup: 'context' });
    }

    if (hasWb && Array.isArray(wbOps) && wbOps.length > 0) {
      for (const _op of wbOps) {
        const _bn = typeof sanitizeBookName === 'function' ? sanitizeBookName(_op?.book) : String(_op?.book || '').trim();
        if (_bn) wbEntriesCache.delete(_bn);
      }
      if (Array.isArray(wbStats.createdBooks)) {
        wbStats.createdBooks.forEach((_bn) => wbEntriesCache.delete(_bn));
      }
    } else {
      wbEntriesCache.clear();
    }
    const parts = [];
    if (hasWb && (wbStats.created + wbStats.updated + wbStats.patched + wbStats.deleted) > 0) {
      parts.push(`世界书 +${wbStats.created}/改${wbStats.updated + wbStats.patched}/删${wbStats.deleted}`);
    }
    if (hasCard && (cardStats.fields + cardStats.regex + cardStats.scripts) > 0) {
      parts.push(`角色卡 字段${cardStats.fields}/正则${cardStats.regex}/脚本${cardStats.scripts}`);
    }
    if (hasGlobal && globalStats.applied > 0) parts.push(`全局正则/脚本 ${globalStats.applied}项`);
    const totalMiss = (wbStats.patchMisses?.length || 0) + (cardStats.misses?.length || 0);
    const missNote = totalMiss > 0 ? `（${totalMiss} 处补丁未命中）` : '';
    if (totalWritten > 0) {
      showToast(`✅ 已写入：${parts.join('，')}${missNote}`);
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          const actMeta = typeof MKW_Personas !== 'undefined'
            ? MKW_Personas.buildSpeakerMeta('chat', activeChatCardKey || getChatSessionCardKey())
            : null;
          MKW_BackstageLedger.record({
            dept: 'chat',
            actor: actMeta?.name || '策划',
            cardName: info.name || '',
            summary: `已应用改动：${parts.join('，')}${summary ? `（${String(summary).slice(0, 48)}）` : ''}`,
          });
        }
      } catch {}
    } else {
      const reason = wbStats.patchMisses?.[0] || cardStats.misses?.[0] || globalStats.blocked?.[0] || '未命中任何可写入项';
      showToast(`⚠️ 未写入酒馆：${reason}`, true);
    }
    renderChatLog(modal);
    refreshChatHeaderBadges(modal);
    const _deferPostApplyRefresh = () => {
      try {
        if (!modal || !modal.isConnected) return;
        renderExpertCardPicker(modal);
        renderSnapshotList(modal);
        renderOriginBackupsList(modal);
        scanAllWorldbooks(modal, false);
      } catch {}
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(_deferPostApplyRefresh, 0));
    } else {
      setTimeout(_deferPostApplyRefresh, 0);
    }
  } catch (err) {
    renderCrashRecoveryBanner(modal);
    throw err;
  }
}

async function applyMessageDirectly(modal, msgIdx, triggerBtn) {
  const item = chatHistory[msgIdx];
  const activePaneNow = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
  const isCardModMode = activePaneNow === 'chat' || (activePaneNow === '' && cfg?.workMode === 'card_mod');
  const rawWb = Array.isArray(item?.parsedOps?.operations) ? item.parsedOps.operations : [];
  const rawCard = (Array.isArray(item?.parsedOps?.cardOperations) ? item.parsedOps.cardOperations : []).filter((op) => !isCardModMode || String(op?.target || '').toLowerCase() === 'field');
  const rawGlobal = isCardModMode ? [] : (Array.isArray(item?.parsedOps?.globalOperations) ? item.parsedOps.globalOperations : []);
  if (rawWb.length === 0 && rawCard.length === 0 && rawGlobal.length === 0) return;

  const targetBook = item.targetBook || getDefaultTargetBookName(cfg.ui.targetBookOverride);
  const std = getActiveStandard(cfg);

  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const chatRules = { ...(std.rules || {}), warnNonHumanTags: false, enforceTraitMatch: false };
    const validatedWb = rawWb.length > 0 ? await validateOperations(rawWb, targetBook, chatRules) : [];
    const validatedCard = rawCard.length > 0 ? validateCardOperations(rawCard) : [];
    const validatedGlobal = rawGlobal.length > 0 ? validateGlobalOperations(rawGlobal, {}) : [];
    const hardErrors = [...validatedWb, ...validatedCard, ...validatedGlobal].filter((o) => o._errors.length > 0);
    if (hardErrors.length > 0) {
      pendingReview = {
        msgIdx,
        summary: item.parsedOps.summary || `发现 ${hardErrors.length} 条语法/权限拦截或冲突，请核对后应用`,
        ops: [...validatedWb, ...validatedCard, ...validatedGlobal],
        targetBook,
      };
      openReviewModal(modal);
      showToast(`⚠️ 检测到 ${hardErrors.length} 条冲突或安全铁闸拦截，请在详情核对`, true);
      return;
    }

    const extraBooks = validatedWb.map((o) => o.book).filter(Boolean);
    if (validatedWb.length > 0 || validatedCard.length > 0) {
      await ensureOriginBackupBeforeExpertApply(modal, extraBooks, async () => {
        await executeJointApply(modal, msgIdx, validatedWb, validatedCard, item.parsedOps.summary, validatedGlobal);
      });
    } else {
      await executeJointApply(modal, msgIdx, [], [], item.parsedOps.summary, validatedGlobal);
    }
  } catch (err) {
    showToast(`应用失败：${err.message || err}`, true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function revertMessageDirectly(modal, msgIdx, triggerBtn) {
  const item = chatHistory[msgIdx];
  if (!item?.appliedSnapshot) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const rawSnap = item.appliedSnapshot;
    const hasInlineData = Boolean(
      (rawSnap.deltas && Object.keys(rawSnap.deltas).length > 0)
      || (rawSnap.books && Object.keys(rawSnap.books).length > 0)
      || rawSnap.cardSnapshot
    );
    let snap = rawSnap;
    if (!hasInlineData && rawSnap.id && typeof getRollbackSnapshotById === 'function') {
      const fullSnap = await getRollbackSnapshotById(rawSnap.id);
      if (fullSnap) {
        snap = { ...fullSnap, globalSnapshotId: fullSnap.globalSnapshotId || rawSnap.globalSnapshotId || '' };
      }
    }
    const hasWorldbookSnap = Boolean(
      (snap.deltas && Object.keys(snap.deltas).length > 0)
      || (snap.books && Object.keys(snap.books).length > 0)
    );
    if (!hasWorldbookSnap && !snap.cardSnapshot && !snap.globalSnapshotId) {
      showToast('⚠️ 该条改动的回滚快照已过期或已被清理，无法撤回（可在「运维 → 原始元文件」还原）', true);
      return;
    }
    const restoredParts = [];
    if (hasWorldbookSnap) {
      const books = await rollbackSnapshot(snap);
      if (books.length > 0) restoredParts.push(`世界书(${books.join('、')})`);
    }
    if (snap.cardSnapshot) {
      await restoreCharacterFromSnapshot(snap.cardSnapshot);
      restoredParts.push(`角色卡(${snap.cardSnapshot.name || '当前卡'})`);
    }
    if (snap.globalSnapshotId) {
      await restoreGlobalSnapshot(snap.globalSnapshotId);
      restoredParts.push('全局正则/脚本');
    }
    if (restoredParts.length === 0) {
      showToast('⚠️ 未命中可恢复的世界书或角色卡快照，撤回未生效', true);
      return;
    }
    if (snap.id) await deleteRollbackSnapshot(snap.id).catch(() => {});
    item.appliedSnapshot = null;
    wbEntriesCache.clear();
    showToast(`↩️ 已撤回改动，恢复：${restoredParts.join(' + ')}`);
    renderChatLog(modal);
    renderExpertCardPicker(modal);
    renderSnapshotList(modal);
    refreshChatHeaderBadges(modal);
    scanAllWorldbooks(modal, false);
  } catch (err) {
    showToast(`撤回失败：${err.message || err}`, true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

function retryFromUserIndex(modal, userIdx) {
  if (currentAbortCtrl) return showToast('当前有请求正在进行，请先等待或停止', true);
  if (userIdx < 0 || userIdx >= chatHistory.length || chatHistory[userIdx]?.role !== 'user') {
    return showToast('未找到可重试的用户指令', true);
  }
  editingUserMsgIdx = -1;
  // 截断该条用户消息之后的所有回复与报错，原地重新发起请求
  chatHistory = chatHistory.slice(0, userIdx + 1);
  renderChatLog(modal);
  runChatTurn(modal, chatHistory[userIdx].content, { reuseUserIdx: userIdx });
}

const _wbCleanTextCache = new WeakMap();

function getCachedStrippedAiText(msg) {
  if (!msg || typeof msg !== 'object') {
    return typeof stripAiThinkingAndWrappers === 'function' ? stripAiThinkingAndWrappers(msg) : String(msg || '').trim();
  }
  const raw = String(msg.content || '');
  const cached = _wbCleanTextCache.get(msg);
  if (cached && cached.raw === raw) return cached.clean;
  const clean = typeof stripAiThinkingAndWrappers === 'function' ? stripAiThinkingAndWrappers(raw) : raw.trim();
  _wbCleanTextCache.set(msg, { raw, clean });
  return clean;
}

function computeWbAliveImgSet(wbVisFlags) {
  const aliveImgSet = new Set();
  const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
  let retainedImgCount = pendingAttachments.filter((a) => a && a.kind === 'image' && a.dataUrl).length;
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (!wbVisFlags[i]) continue;
    const m = chatHistory[i];
    if (!m || m.isError || m.archivedInSummary || m.isMemNotice || m.role === 'notice') continue;
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    for (let j = atts.length - 1; j >= 0; j--) {
      const a = atts[j];
      if (!a || a.kind !== 'image' || !a.dataUrl || a.muted) continue;
      if (a.forceWake || retainedImgCount < imgWindowCap) {
        aliveImgSet.add(`${i}:${j}`);
        retainedImgCount++;
      }
    }
  }
  return aliveImgSet;
}

const WB_HANDOFF_DEPT_LABELS = {
  preset: '统筹',
  chat: '策划',
  diag: '质检',
  atlas: '选角',
  taopi: '选角',
  album: '图库',
  settings: '运维',
};

function parseWbHandoffDirective(rawText) {
  const src = String(rawText ?? '');
  try {
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
      const res = MKW_Personas.parseHandoffDirective(src);
      if (res && typeof res === 'object') {
        const cleanText = typeof res.cleanText === 'string'
          ? res.cleanText
          : (typeof res.text === 'string' ? res.text : src);
        const handoff = res.handoff && typeof res.handoff === 'object'
          ? res.handoff
          : (res.toDept ? res : null);
        return { cleanText, handoff };
      }
    }
  } catch {}
  return { cleanText: src, handoff: null };
}

function buildWbHandoffBtnHtml(handoff, speaker) {
  if (!handoff || !handoff.toDept) return '';
  const toDept = String(handoff.toDept).trim().toLowerCase();
  if (!toDept) return '';
  const deptName = String(handoff.toDeptLabel || handoff.deptLabel || WB_HANDOFF_DEPT_LABELS[toDept] || toDept);
  const summary = String(handoff.summary || '').trim();
  const shortSum = summary.length > 18 ? `${summary.slice(0, 18)}…` : summary;
  const btnText = String(handoff.buttonLabel || (shortSum ? `➡️ 转交${deptName}部：${shortSum}` : `➡️ 转交${deptName}部...`));
  const fromPersonaName = String(speaker?.name || '').trim();
  return `<div class="mkw-handoff-row"><button type="button" class="tr-btn xs sec mkw-handoff-btn" data-to-dept="${esc(toDept)}" data-summary="${esc(summary)}" data-from-persona="${esc(fromPersonaName)}" title="${esc(summary || `转交至${deptName}部`)}">${esc(btnText)}</button></div>`;
}

function renderChatHandoffBanner(modal) {
  const el = modal?.querySelector?.('#tr_chat_handoff_banner');
  if (!el) return;
  let pending = null;
  try {
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
      pending = MKW_Personas.getPendingHandoff('chat');
    }
  } catch {}
  if (!pending) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const fromKey = String(pending.fromDept || '').trim().toLowerCase();
  const fromDeptName = WB_HANDOFF_DEPT_LABELS[fromKey] || fromKey || '其他';
  const who = pending.fromPersonaName ? `·${pending.fromPersonaName}` : '';
  const sum = String(pending.summary || '').trim();
  el.style.display = 'flex';
  el.innerHTML = `<span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;">📨 <strong>${esc(fromDeptName)}部${esc(who)}转交：</strong>${esc(sum || '已暂存交接摘要，发送消息时自动附带')}</span><button type="button" id="tr_chat_handoff_dismiss" class="tr-btn xs sec" style="flex-shrink:0;height:22px;min-height:22px;padding:0 7px;font-size:11px;">× 撤回</button>`;
  el.querySelector('#tr_chat_handoff_dismiss')?.addEventListener('click', () => {
    try {
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.clearPendingHandoff === 'function') {
        MKW_Personas.clearPendingHandoff('chat');
      }
    } catch {}
    renderChatHandoffBanner(modal);
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'chat' } }));
    } catch {}
  });
}

const _wbMsgHtmlCache = new WeakMap();
function _computeWbMsgRenderSig(m, idx, busy, aliveImgSet) {
  if (!m || typeof m !== 'object') return '';
  const c = String(m.content || '');
  const attSig = Array.isArray(m.attachments) && m.attachments.length > 0
    ? m.attachments.map((a, ai) => `${a?.muted ? 1 : 0}${a?.forceWake ? 1 : 0}${aliveImgSet?.has(`${idx}:${ai}`) ? 1 : 0}`).join('')
    : '';
  return `${idx}|${m.role || ''}|${m.ts || m.timestamp || ''}|${c.length}:${_mkwFastStrHash(c)}|${busy ? 1 : 0}|${editingUserMsgIdx === idx ? 1 : 0}|${m.isError ? 1 : 0}|${m.isStreaming ? 1 : 0}|${m.appliedSnapshot ? 1 : 0}|${m.parsedOps ? 1 : 0}|${m.speaker?.id || ''}|${m.speaker?.badge || ''}|${attSig}`;
}

function buildWbChatMsgHtml(m, idx, { busy, aliveImgSet }) {
  if (!m) return '';
  if (m.isMemNotice || m.role === 'notice') {
    return `<div class="tr-mem-notice">🗜️ ${esc(m.content || '记忆已压缩')}</div>`;
  }
  const canCacheWbMsg = !m.isStreaming && editingUserMsgIdx !== idx;
  const sig = canCacheWbMsg ? _computeWbMsgRenderSig(m, idx, busy, aliveImgSet) : '';
  if (canCacheWbMsg && sig) {
    const hit = _wbMsgHtmlCache.get(m);
    if (hit && hit.sig === sig) return hit.html;
  }
  const html = _buildWbChatMsgHtmlUncached(m, idx, { busy, aliveImgSet });
  if (canCacheWbMsg && sig) {
    _wbMsgHtmlCache.set(m, { sig, html });
  }
  return html;
}

function _buildWbChatMsgHtmlUncached(m, idx, { busy, aliveImgSet }) {
  const isUser = m.role === 'user';
  const isErr = Boolean(m.isError);
  const isEditing = isUser && editingUserMsgIdx === idx;
  const ops = [
    ...(Array.isArray(m.parsedOps?.operations) ? m.parsedOps.operations : []),
    ...(Array.isArray(m.parsedOps?.cardOperations) ? m.parsedOps.cardOperations : []),
    ...(Array.isArray(m.parsedOps?.globalOperations) ? m.parsedOps.globalOperations : []),
  ];
  const exportFiles = Array.isArray(m.parsedOps?.exportFiles) ? validateExportFiles(m.parsedOps.exportFiles) : [];

  const wbHandoffParsed = (!isUser && !isErr) ? parseWbHandoffDirective(m.content) : { cleanText: String(m.content || ''), handoff: null };
  const wbHandoffBtnHtml = (!isUser && !isErr && !m.isStreaming) ? buildWbHandoffBtnHtml(wbHandoffParsed.handoff, m.speaker) : '';

  let bodyHtml = '';
  if (isEditing) {
    bodyHtml = `
        <div class="tr-msg-edit-box">
          <textarea class="tr-msg-edit-ta" data-msg-idx="${idx}">${esc(m.content)}</textarea>
          <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;">
            <button type="button" class="tr-btn xs sec tr-msg-edit-cancel" data-msg-idx="${idx}" style="padding:2px 7px;font-size:10.5px;">取消</button>
            <button type="button" class="tr-btn xs sec tr-msg-edit-save" data-msg-idx="${idx}" style="padding:2px 7px;font-size:10.5px;">保存</button>
            <button type="button" class="tr-btn xs tr-msg-edit-save-retry" data-msg-idx="${idx}" ${busy ? 'disabled' : ''} style="padding:2px 7px;font-size:10.5px;">保存并重试</button>
          </div>
        </div>`;
  } else if (!isUser && !isErr && (ops.length > 0 || exportFiles.length > 0)) {
    bodyHtml = formatAssistantReplyHtml(wbHandoffParsed.cleanText, ops);
  } else {
    const attBadges = Array.isArray(m.attachments) && m.attachments.length > 0
      ? `<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:5px;">${m.attachments.map((a, aIdx) => {
          const sn = String(a.name || '附件');
          const shortN = sn.length > 16 ? `${sn.slice(0, 14)}…` : sn;
          if (a.kind === 'image' && isSafeImgSrc(a.dataUrl)) {
            const imgMuted = Boolean(a.muted);
            const imgAutoFolded = !imgMuted && !(aliveImgSet && aliveImgSet.has(`${idx}:${aIdx}`));
            const imgInactive = imgMuted || imgAutoFolded;
            const statusText = imgMuted ? ' (已休眠)' : (imgAutoFolded ? ' (已折叠)' : (a.forceWake ? ' (已唤醒)' : ''));
            const btnTitle = imgMuted
              ? '重新唤醒此历史图片给 AI 看图'
              : (imgAutoFolded ? '已超出最近 4 图滑动窗口自动折叠，点击一键唤醒给 AI 看图' : '休眠此历史图片（后续不再自动带上）');
            return `<span title="${esc(sn)}" style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 2px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;${imgInactive ? 'opacity:0.55;text-decoration:line-through;' : ''}"><img src="${esc(a.dataUrl)}" alt="${esc(sn)}" style="width:28px;height:28px;object-fit:cover;border-radius:5px;display:block;" /><span>图片${statusText}</span><button type="button" class="tr-att-toggle-mute" data-msg-idx="${idx}" data-att-idx="${aIdx}" data-img-inactive="${imgInactive ? '1' : '0'}" title="${btnTitle}" style="border:none;background:transparent;color:${imgInactive ? 'var(--tr-accent,#285446)' : 'var(--tr-muted)'};cursor:pointer;padding:0 2px;font-size:11px;font-weight:700;text-decoration:none;">${imgInactive ? '↻' : '×'}</button></span>`;
          }
          const isMuted = Boolean(a.muted);
          const tLabel = a.tokens ? (a.tokens >= 1000 ? `${(a.tokens / 1000).toFixed(1)}k` : `${a.tokens}`) : (a.kbStr || '');
          return `<span title="${esc(sn)} (${esc(tLabel)})" style="display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;${isMuted ? 'opacity:0.55;text-decoration:line-through;' : ''}">📄 ${esc(shortN)}${isMuted ? ' (已休眠)' : (tLabel ? ` (${esc(tLabel)})` : '')}${a.text ? `<button type="button" class="tr-att-toggle-mute" data-msg-idx="${idx}" data-att-idx="${aIdx}" title="${isMuted ? '唤醒附件（下轮继续自动带上）' : '休眠附件（后续对话不再发送全文）'}" style="border:none;background:transparent;color:${isMuted ? 'var(--tr-accent,#285446)' : 'var(--tr-muted)'};cursor:pointer;padding:0 2px;font-size:11px;font-weight:700;text-decoration:none;">${isMuted ? '↻' : '×'}</button>` : ''}</span>`;
        }).join('')}</div>`
      : '';
    const shownText = (!isUser && !isErr)
      ? parseWbHandoffDirective(getCachedStrippedAiText(m)).cleanText.trim()
      : String(m.content || '').trim();
    const handoffChipHtml = (isUser && m.handoffCard && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderHandoffReceiptHtml === 'function')
      ? MKW_Personas.renderHandoffReceiptHtml(m.handoffCard, esc)
      : '';
    const wbBodyInner = shownText
      ? ((!isUser && !isErr && !m.isStreaming && typeof renderWorkReplyMarkdown === 'function')
        ? renderWorkReplyMarkdown(shownText, esc)
        : esc(shownText))
      : '';
    bodyHtml = `${handoffChipHtml}${attBadges}${shownText ? `<div class="tr-msg-body">${wbBodyInner}</div>` : ''}`;
  }

  const compactTs = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatCompactMsgTime === 'function'
    ? MKW_Personas.formatCompactMsgTime(m.ts || m.timestamp)
    : '';
  const wbRk = !isUser ? (m.routeKind || 'work') : '';
  const wbRkHtml = (!isUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteKindBadgeHtml === 'function')
    ? MKW_Personas.renderRouteKindBadgeHtml(wbRk)
    : '';
  const tsBadgeHtml = (compactTs || wbRkHtml)
    ? `<span style="display:inline-flex;align-items:center;gap:4px;">${compactTs ? `<span class="mkw-msg-ts" style="font-size:9.5px;opacity:0.55;letter-spacing:0.1px;font-variant-numeric:tabular-nums;user-select:none;">${esc(compactTs)}</span>` : ''}${wbRkHtml}</span>`
    : '<span></span>';
  let innerWorkOpsHtml = '';
  let extOpsHtml = '';
  if (isUser) {
    if (!isEditing) {
      extOpsHtml = `
          <div class="tr-msg-ext-ops">
            ${tsBadgeHtml}
            <div class="tr-msg-ext-btns">
              <button type="button" class="tr-msg-mini-btn tr-msg-edit-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>编辑</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-retry-user-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
            </div>
          </div>`;
    }
  } else if (isErr) {
    extOpsHtml = `
        <div class="tr-msg-ext-ops">
          ${tsBadgeHtml}
          <div class="tr-msg-ext-btns">
            <button type="button" class="tr-msg-mini-btn tr-msg-retry-err-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
          </div>
        </div>`;
  } else {
    let patchBtns = '';
    if (ops.length > 0) {
      if (m.appliedSnapshot) {
        patchBtns = `
            <span class="tr-pill ok">已应用</span>
            <button type="button" class="tr-btn xs warn tr-msg-revert-btn" data-msg-idx="${idx}">↩️ 撤回</button>`;
      } else {
        patchBtns = `
            <button type="button" class="tr-btn xs sec tr-msg-detail-btn" data-msg-idx="${idx}">详情</button>
            <button type="button" class="tr-btn xs ok tr-msg-apply-btn" data-msg-idx="${idx}">✅ 应用 (${ops.length}条)</button>`;
      }
    }
    const exportBtns = exportFiles.map((ef, eIdx) => {
      const hasErr = ef._errors && ef._errors.length > 0;
      const fullName = ef.fileName || ef.name || `脚本_${eIdx + 1}.json`;
      const ft = String(ef.fileType || 'tavern_helper_script').toLowerCase();
      const shortLbl = ft === 'regex_json'
        ? `下载正则${exportFiles.length > 1 ? eIdx + 1 : ''}`
        : (ft === 'tavern_helper_script' ? `下载脚本${exportFiles.length > 1 ? eIdx + 1 : ''}` : `下载文件${exportFiles.length > 1 ? eIdx + 1 : ''}`);
      return hasErr
        ? `<span class="tr-pill" style="color:var(--tr-err);" title="${esc(ef._errors.join('; '))}">⚠️ 导出拦截：${esc(ef._errors[0])}</span>`
        : `<button type="button" class="tr-btn xs ok tr-msg-export-btn" data-msg-idx="${idx}" data-exp-idx="${eIdx}" title="下载：${esc(fullName)}">📥 ${shortLbl}</button>`;
    }).join('');
    if (exportBtns || patchBtns) {
      innerWorkOpsHtml = `<div class="tr-msg-ops">${exportBtns}${patchBtns}</div>`;
    }
    extOpsHtml = `
        <div class="tr-msg-ext-ops">
          ${tsBadgeHtml}
          <div class="tr-msg-ext-btns">
            <button type="button" class="tr-msg-mini-btn tr-msg-retry-ai-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
          </div>
        </div>`;
  }

  const roleLabel = isErr ? '⚠️ 请求失败' : (m.speaker?.badge ? esc(m.speaker.badge) : (m.speaker?.name ? `${m.speaker.mode === 'tool' ? '🛠️ ' : '✨ '}${esc(m.speaker.name)}` : '🛠️ 策划助手'));
  const cls = isErr ? 'assistant error' : m.role;
  const isPureCasualWb = Boolean(!isUser && !isErr && !m.isStreaming && (m._isPureChat || m.routeKind === 'casual') && !innerWorkOpsHtml);
  if (isPureCasualWb) {
    const wbCleanTxt = parseWbHandoffDirective(getCachedStrippedAiText(m)).cleanText.trim();
    const wbParts = wbCleanTxt
      ? (typeof splitCasualVisualBubbles === 'function' ? splitCasualVisualBubbles(wbCleanTxt, 3) : [wbCleanTxt])
      : [];
    if (wbCleanTxt && wbParts.length >= 1) {
      return `
          <div class="tr-msg-wrap assistant" style="gap:5px;">
            ${wbParts.map((seg, segIdx) => `
              <div class="tr-msg ${cls} mkw-casual-seg" ${segIdx === 0 ? `data-stream-idx="${idx}"` : ''}>
                ${segIdx === 0 ? `<div class="tr-msg-role"><span>${roleLabel}</span></div>` : ''}
                <div class="tr-msg-body">${esc(seg)}</div>
              </div>
            `).join('')}
            ${wbHandoffBtnHtml}
            ${extOpsHtml}
          </div>`;
    }
  }
  return `
      <div class="tr-msg-wrap ${isUser ? 'user' : 'assistant'}">
        <div class="tr-msg ${cls}" data-stream-idx="${idx}">
          ${isUser ? '' : `<div class="tr-msg-role"><span>${roleLabel}</span></div>`}
          ${bodyHtml}
          ${innerWorkOpsHtml}
        </div>
        ${wbHandoffBtnHtml}
        ${extOpsHtml}
      </div>`;
}

function bindWbChatMsgHandlers(rootEl, modal) {
  if (!rootEl) return;
  const box = modal.querySelector('#tr_chat_log') || rootEl;

  // 折叠沙盒预览按需挂载 iframe，消除渲染历史聊天时后台并发创建十几个脚本子窗口
  rootEl.querySelectorAll('details.tr-preview-fold').forEach((det) => {
    const mountPreviewFrame = () => {
      if (!det.open) return;
      const slot = det.querySelector('.tr-sandbox-slot');
      if (!slot || slot.querySelector('iframe')) return;
      const doc = det.ownerDocument || document;
      const ifr = doc.createElement('iframe');
      ifr.className = 'tr-sandbox-frame';
      ifr.setAttribute('sandbox', 'allow-scripts');
      ifr.srcdoc = slot.getAttribute('data-srcdoc') || '';
      slot.appendChild(ifr);
    };
    det.addEventListener('toggle', mountPreviewFrame);
    if (det.open) mountPreviewFrame();
  });

  // 跨部门转交按钮（仅写草稿，零小黑板落盘，并切到目标部门）
  rootEl.querySelectorAll('.mkw-handoff-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const toDept = String(btn.getAttribute('data-to-dept') || '').trim().toLowerCase();
      if (!toDept) return;
      const summary = String(btn.getAttribute('data-summary') || '').trim();
      const fromPersonaName = String(btn.getAttribute('data-from-persona') || '').trim()
        || (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
          ? String(MKW_Personas.getActivePersona('chat', activeChatCardKey || getChatSessionCardKey())?.name || '')
          : '');
      try {
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.setPendingHandoff === 'function') {
          MKW_Personas.setPendingHandoff({
            fromDept: 'chat',
            fromPersonaName,
            toDept,
            summary,
          });
        }
      } catch {}
      try {
        const tw = typeof getTopWin === 'function' ? getTopWin() : window;
        (tw || window).dispatchEvent(new CustomEvent('mkw:switch-tab', { detail: { tab: toDept } }));
      } catch {}
    });
  });

  // 下载 AI 生成的酒馆助手 .json 脚本 / 正则文件
  rootEl.querySelectorAll('.tr-msg-export-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mIdx = Number(btn.getAttribute('data-msg-idx'));
      const eIdx = Number(btn.getAttribute('data-exp-idx'));
      const ef = chatHistory[mIdx]?.parsedOps?.exportFiles?.[eIdx];
      if (!ef) return;
      try {
        const savedName = downloadExportArtifact(ef);
        showToast(`📥 已触发下载：${savedName}`);
      } catch (err) {
        showToast(`导出被拦截：${err?.message || err}`, true);
      }
    });
  });

  // 一键复制 AI 回复 / 错误内容
  rootEl.querySelectorAll('.tr-msg-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const item = chatHistory[idx];
      if (!item) return;
      const ok = await copyTextToClipboard(item.content || '');
      showToast(ok ? '📋 已复制到剪贴板' : '复制失败，请长按手动选择复制', !ok);
    });
  });

  // 编辑用户消息
  rootEl.querySelectorAll('.tr-msg-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingUserMsgIdx = Number(btn.getAttribute('data-msg-idx'));
      renderChatLog(modal);
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${editingUserMsgIdx}"]`);
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-cancel').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingUserMsgIdx = -1;
      renderChatLog(modal);
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-save').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${idx}"]`);
      const nextText = (ta?.value || '').trim();
      if (!nextText) return showToast('指令内容不能为空', true);
      if (chatHistory[idx]) chatHistory[idx].content = nextText;
      editingUserMsgIdx = -1;
      renderChatLog(modal);
      showToast('✅ 已保存修改，点下方「🔄 重试」可重新发送');
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-save-retry').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${idx}"]`);
      const nextText = (ta?.value || '').trim();
      if (!nextText) return showToast('指令内容不能为空', true);
      if (chatHistory[idx]) chatHistory[idx].content = nextText;
      retryFromUserIndex(modal, idx);
    });
  });

  // 附件休眠 / 唤醒（图片支持 4 图滑动窗口折叠态一键 forceWake 唤醒）
  rootEl.querySelectorAll('.tr-att-toggle-mute').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mIdx = Number(btn.dataset.msgIdx);
      const aIdx = Number(btn.dataset.attIdx);
      const att = chatHistory[mIdx]?.attachments?.[aIdx];
      if (!att) return;
      if (att.kind === 'image') {
        const wasInactive = Boolean(att.muted) || btn.dataset.imgInactive === '1';
        if (wasInactive) {
          att.muted = false;
          att.forceWake = true;
        } else {
          att.muted = true;
          att.forceWake = false;
        }
        if (activeChatCardKey) saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
        showToast(att.muted
          ? `已休眠图片「${att.name || '图片'}」，后续对话不再带上（点 ↻ 可随时唤醒）`
          : `已唤醒图片「${att.name || '图片'}」，下轮对话将强制保活给 AI 看图`);
        updateWbBudgetBadge(modal);
        renderChatLog(modal);
        return;
      }
      att.muted = !att.muted;
      if (activeChatCardKey) saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
      showToast(att.muted
        ? `已休眠「${att.name}」，后续对话不再发送全文（点 ↻ 可随时唤醒）`
        : `已唤醒「${att.name}」，下轮对话将在 80万 Token 预算内自动带上`);
      updateWbBudgetBadge(modal);
      renderChatLog(modal);
    });
  });

  // 删除单条消息
  rootEl.querySelectorAll('.tr-msg-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentAbortCtrl) return showToast('请求进行中，请先停止后再删除', true);
      const idx = Number(btn.getAttribute('data-msg-idx'));
      if (idx < 0 || idx >= chatHistory.length) return;
      const removed = chatHistory[idx];
      chatHistory.splice(idx, 1);
      if (removed?.role === 'assistant') {
        try {
          if (typeof MKW_BackstageLedger !== 'undefined') {
            MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
          }
        } catch {}
      }
      if (editingUserMsgIdx === idx) editingUserMsgIdx = -1;
      else if (editingUserMsgIdx > idx) editingUserMsgIdx--;
      if (activeChatCardKey) {
        if (chatSaveTimer) { clearTimeout(chatSaveTimer); chatSaveTimer = null; }
        saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
      }
      renderChatLog(modal);
      showToast('🗑 已删除该条消息');
    });
  });

  // 用户消息直接重试
  rootEl.querySelectorAll('.tr-msg-retry-user-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      retryFromUserIndex(modal, idx);
    });
  });

  // 正常 AI 回复与失败消息重试（顺带删除本条及之后的回复，从上一条用户指令重新生成）
  rootEl.querySelectorAll('.tr-msg-retry-ai-btn, .tr-msg-retry-err-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const aiIdx = Number(btn.getAttribute('data-msg-idx'));
      let userIdx = -1;
      for (let i = aiIdx - 1; i >= 0; i--) {
        if (chatHistory[i]?.role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return showToast('未找到对应的上一条用户指令', true);
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      retryFromUserIndex(modal, userIdx);
    });
  });

  rootEl.querySelectorAll('.tr-msg-apply-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyMessageDirectly(modal, Number(btn.getAttribute('data-msg-idx')), btn);
    });
  });
  rootEl.querySelectorAll('.tr-msg-revert-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      revertMessageDirectly(modal, Number(btn.getAttribute('data-msg-idx')), btn);
    });
  });
  rootEl.querySelectorAll('.tr-msg-detail-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const item = chatHistory[idx];
      if (!item?.parsedOps) return;
      const targetBook = item.targetBook || getDefaultTargetBookName(cfg.ui.targetBookOverride);
      const std = getActiveStandard(cfg);
      const activePaneNow = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
      const isCardModMode = activePaneNow === 'chat' || (activePaneNow === '' && cfg?.workMode === 'card_mod');
      const rawWb = Array.isArray(item.parsedOps.operations) ? item.parsedOps.operations : [];
      const rawCard = (Array.isArray(item.parsedOps.cardOperations) ? item.parsedOps.cardOperations : []).filter((op) => !isCardModMode || String(op?.target || '').toLowerCase() === 'field');
      const rawGlobal = isCardModMode ? [] : (Array.isArray(item.parsedOps.globalOperations) ? item.parsedOps.globalOperations : []);
      const chatRules = { ...(std.rules || {}), warnNonHumanTags: false, enforceTraitMatch: false };
      const validatedWb = rawWb.length > 0 ? await validateOperations(rawWb, targetBook, chatRules) : [];
      const validatedCard = rawCard.length > 0 ? validateCardOperations(rawCard) : [];
      const validatedGlobal = rawGlobal.length > 0 ? validateGlobalOperations(rawGlobal, {}) : [];
      const allVal = [...validatedWb, ...validatedCard, ...validatedGlobal];
      pendingReview = {
        msgIdx: idx,
        summary: item.parsedOps.summary || `共 ${allVal.length} 条改动`,
        ops: allVal,
        targetBook,
      };
      openReviewModal(modal);
    });
  });
}

function renderChatLog(modal) {
  const box = modal.querySelector('#tr_chat_log');
  if (!box) return;
  const curCardKey = activeChatCardKey || getChatSessionCardKey();
  pruneWorkbenchMemoryHistory(chatHistory);
  const personaSlot = modal.querySelector('#tr_chat_persona_slot');
  if (personaSlot && typeof MKW_Personas !== 'undefined') {
    const nextSlotHtml = MKW_Personas.renderSwitcherSelectHtml('chat', curCardKey, 'tr_chat_persona_sel', 'max-width:142px;');
    if (personaSlot._lastHtml !== nextSlotHtml) {
      personaSlot._lastHtml = nextSlotHtml;
      personaSlot.innerHTML = nextSlotHtml;
      const pSel = personaSlot.querySelector('#tr_chat_persona_sel');
      if (pSel) {
        pSel.addEventListener('change', () => {
          const picked = MKW_Personas.setActivePersona('chat', pSel.value, curCardKey);
          if (picked) showToast(`已将本卡策划切换为 ✨ ${picked.name}（${picked.nickname || picked.roleTitle}）`);
          markModalDirty();
          renderChatLog(modal);
        });
      }
    }
  }
  const inpEl = modal.querySelector('#tr_user_input');
  if (inpEl && typeof MKW_Personas !== 'undefined') {
    const w = MKW_Personas.getWelcomeGreeting('chat', curCardKey);
    if (w?.placeholder) inpEl.placeholder = w.placeholder;
  }
  const wbRouteHost = modal.querySelector('#tr_wb_route_banner_host');
  if (wbRouteHost && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteNoticeBannerHtml === 'function') {
    const nextRbHtml = MKW_Personas.renderRouteNoticeBannerHtml(cfg, 'card_mod');
    if (wbRouteHost._lastHtml !== nextRbHtml) {
      wbRouteHost._lastHtml = nextRbHtml;
      wbRouteHost.innerHTML = nextRbHtml;
      wbRouteHost.querySelector('.mkw-route-banner-close')?.addEventListener('click', () => {
        MKW_Personas.dismissRouteBanner();
        wbRouteHost._lastHtml = '';
        wbRouteHost.innerHTML = '';
      });
    }
  }
  renderChatHandoffBanner(modal);
  const wbVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
    ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curCardKey)
    : chatHistory.map(() => true);
  if (chatHistory.length === 0 || !wbVisFlags.some(Boolean)) {
    box.innerHTML = getEmptyChatHintHtml(curCardKey);
    modal._wbRenderedHiddenCount = 0;
    modal._wbLastRenderMeta = null;
    const memStatEl = modal.querySelector('#tr_ctx_mem_stat');
    if (memStatEl) memStatEl.textContent = '';
    updateWbBudgetBadge(modal);
    return;
  }
  const busy = Boolean(currentAbortCtrl);
  if (modal._wbVisCardKey !== curCardKey) {
    modal._wbVisCardKey = curCardKey;
    modal._wbVisLimit = 30;
    modal._wbLastRenderMeta = null;
  }
  const visIndices = [];
  for (let i = 0; i < chatHistory.length; i++) {
    if (wbVisFlags[i]) visIndices.push(i);
  }
  const wbLimit = Number(modal._wbVisLimit) || 30;
  const wbHiddenCount = visIndices.length > 40 ? Math.max(0, visIndices.length - wbLimit) : 0;
  modal._wbRenderedHiddenCount = wbHiddenCount;
  const aliveImgSet = computeWbAliveImgSet(wbVisFlags);
  const visibleSliceIndices = visIndices.slice(wbHiddenCount);
  const nextSigs = visibleSliceIndices.map((idx) => `${_computeWbMsgRenderSig(chatHistory[idx], idx, busy, aliveImgSet)}|${chatHistory[idx]?._streamReqId || ''}|${chatHistory[idx]?.archivedInSummary ? 1 : 0}`);
  const prevMeta = modal._wbLastRenderMeta;
  let isExactSameDom = Boolean(
    prevMeta
    && prevMeta.cardKey === curCardKey
    && prevMeta.busy === busy
    && prevMeta.editingIdx === editingUserMsgIdx
    && prevMeta.hiddenCount === wbHiddenCount
    && visibleSliceIndices.length === prevMeta.indices.length
    && visibleSliceIndices.length > 0
    && box.querySelector('.tr-msg')
  );
  if (isExactSameDom) {
    for (let k = 0; k < visibleSliceIndices.length; k++) {
      if (visibleSliceIndices[k] !== prevMeta.indices[k] || nextSigs[k] !== prevMeta.sigs[k]) {
        isExactSameDom = false;
        break;
      }
    }
  }
  let canIncrementalAppend = Boolean(
    !isExactSameDom
    && prevMeta
    && prevMeta.cardKey === curCardKey
    && prevMeta.busy === busy
    && prevMeta.editingIdx === -1
    && editingUserMsgIdx === -1
    && prevMeta.hiddenCount === wbHiddenCount
    && prevMeta.indices.length > 0
    && visibleSliceIndices.length === prevMeta.indices.length + 1
    && box.querySelector('.tr-msg')
  );
  if (canIncrementalAppend) {
    for (let k = 0; k < prevMeta.indices.length; k++) {
      if (visibleSliceIndices[k] !== prevMeta.indices[k] || nextSigs[k] !== prevMeta.sigs[k]) {
        canIncrementalAppend = false;
        break;
      }
    }
  }
  let didIncrementalAppend = false;
  if (isExactSameDom) {
    didIncrementalAppend = true;
  } else if (canIncrementalAppend) {
    const lastIdx = visibleSliceIndices[visibleSliceIndices.length - 1];
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    tmpHost.innerHTML = buildWbChatMsgHtml(chatHistory[lastIdx], lastIdx, { busy, aliveImgSet });
    bindWbChatMsgHandlers(tmpHost, modal);
    const frag = tmpDoc.createDocumentFragment();
    while (tmpHost.firstChild) frag.appendChild(tmpHost.firstChild);
    box.appendChild(frag);
    didIncrementalAppend = true;
  } else {
    const wbLoadMoreHtml = wbHiddenCount > 0
      ? `<div id="tr_wb_load_more_wrap" style="text-align:center;padding:4px 0;"><button type="button" id="tr_wb_load_more_btn" class="tr-btn xs sec" style="font-size:11px;">⬆️ 加载更早消息（还有 ${wbHiddenCount} 条）</button></div>`
      : '';
    const visibleHtmlParts = new Array(visibleSliceIndices.length);
    for (let k = 0; k < visibleSliceIndices.length; k++) {
      const idx = visibleSliceIndices[k];
      visibleHtmlParts[k] = buildWbChatMsgHtml(chatHistory[idx], idx, { busy, aliveImgSet });
    }
    box.innerHTML = wbLoadMoreHtml + visibleHtmlParts.join('');
  }
  modal._wbLastRenderMeta = {
    cardKey: curCardKey,
    busy,
    editingIdx: editingUserMsgIdx,
    hiddenCount: wbHiddenCount,
    indices: visibleSliceIndices,
    sigs: nextSigs,
  };

  // 更新上下文轮数与字数估算
  const memStatEl = modal.querySelector('#tr_ctx_mem_stat');
  if (memStatEl) {
    const workMsgsStat = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
      ? MKW_Personas.extractWorkMessagesForCompression(chatHistory)
      : chatHistory.filter((x) => !x.isError && !x.archivedInSummary && !x.isMemNotice && x.role !== 'notice' && !x._isPureChat && x.routeKind !== 'casual');
    const wbModRt = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, 'card_mod') : { keepRounds: 25 };
    const workRounds = Math.floor(workMsgsStat.length / 2);
    const cycleRounds = Math.max(1, Number(wbModRt.keepRounds) || 25);
    const totalChars = workMsgsStat.reduce((acc, x) => acc + String(x.content || '').length, 0) + chatSummary.length;
    const curWbP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
      ? MKW_Personas.getActivePersona('chat', activeChatCardKey || getChatSessionCardKey())
      : null;
    const pmCycle = Number(cfg?.personaMemory?.cycleRounds) || 50;
    const dualTxt = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatDualMemCounter === 'function'
      ? MKW_Personas.formatDualMemCounter({
          workRounds,
          workCycle: cycleRounds,
          workDisabled: wbModRt.memMode === 'disabled',
          personaId: curWbP?.id || '',
          personaName: curWbP?.nickname || curWbP?.name || '',
          personaCycle: pmCycle,
        })
      : `工作 ${workRounds}/${cycleRounds}轮`;
    memStatEl.textContent = `${dualTxt} · 约 ${(totalChars / 1000).toFixed(1)}K字${chatSummary ? '（含压缩备忘）' : ''}`;
  }
  updateWbBudgetBadge(modal);
  schedulePersistChatSession();

  if (!didIncrementalAppend) {
    bindWbChatMsgHandlers(box, modal);
  }

  if (!didIncrementalAppend) box.querySelector('#tr_wb_load_more_btn')?.addEventListener('click', () => {
    modal._wbLastRenderMeta = null;
    const curKeyNow = activeChatCardKey || getChatSessionCardKey();
    const curFlagsNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
      ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curKeyNow)
      : chatHistory.map(() => true);
    const curVisNow = [];
    for (let i = 0; i < chatHistory.length; i++) {
      if (curFlagsNow[i]) curVisNow.push(i);
    }
    const prevHidden = typeof modal._wbRenderedHiddenCount === 'number'
      ? Math.min(modal._wbRenderedHiddenCount, curVisNow.length)
      : Math.max(0, curVisNow.length - (Number(modal._wbVisLimit) || 30));
    const nextLimit = (Number(modal._wbVisLimit) || 30) + 30;
    modal._wbVisLimit = nextLimit;
    const nextHidden = curVisNow.length > 40 ? Math.max(0, curVisNow.length - nextLimit) : 0;
    modal._wbRenderedHiddenCount = nextHidden;

    if (nextHidden >= prevHidden) {
      const wrapEl = box.querySelector('#tr_wb_load_more_wrap');
      if (wrapEl && nextHidden === 0) wrapEl.remove();
      return;
    }

    const newSlice = curVisNow.slice(nextHidden, prevHidden);
    const busyNow = Boolean(currentAbortCtrl);
    const aliveNow = computeWbAliveImgSet(curFlagsNow);
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    const parts = new Array(newSlice.length);
    for (let k = 0; k < newSlice.length; k++) {
      const idx = newSlice[k];
      parts[k] = buildWbChatMsgHtml(chatHistory[idx], idx, { busy: busyNow, aliveImgSet: aliveNow });
    }
    tmpHost.innerHTML = parts.join('');
    bindWbChatMsgHandlers(tmpHost, modal);
    const frag = tmpDoc.createDocumentFragment();
    while (tmpHost.firstChild) frag.appendChild(tmpHost.firstChild);

    const prevScrollHeight = box.scrollHeight;
    const prevScrollTop = box.scrollTop;
    const loadWrap = box.querySelector('#tr_wb_load_more_wrap');
    if (loadWrap && loadWrap.parentNode === box) {
      if (nextHidden > 0) {
        const btnEl = loadWrap.querySelector('#tr_wb_load_more_btn');
        if (btnEl) btnEl.textContent = `⬆️ 加载更早消息（还有 ${nextHidden} 条）`;
        loadWrap.after(frag);
      } else {
        loadWrap.replaceWith(frag);
      }
    } else {
      box.prepend(frag);
    }
    const deltaH = box.scrollHeight - prevScrollHeight;
    if (deltaH > 0) box.scrollTop = prevScrollTop + deltaH;
  });

  if (editingUserMsgIdx < 0) {
    scrollChatContainerToBottom(box);
  }
}

async function runChatTurn(modal, userText, opts = {}) {
  if (!chatSessionLoaded || activeChatCardKey !== getChatSessionCardKey()) {
    await syncCardChatSession(modal).catch(() => {});
  }
  const reqOriginCardKey = activeChatCardKey || getChatSessionCardKey();
  const reqOriginCardName = (typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard()?.name : '') || '原角色卡';
  const reqClearSeq = wbChatClearSeq;
  const reqStreamId = 'wbreq_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  const sendBtn = modal.querySelector('#tr_send_btn');
  const diagBtn = modal.querySelector('#tr_act_diagnose');
  const stopBtn = modal.querySelector('#tr_stop_btn');
  const statusEl = modal.querySelector('#tr_send_status');

  editingUserMsgIdx = -1;
  let turnAttachments = [];
  let userMsgIdx = -1;
  let chatHandoffCommitBlock = '';
  let chatHandoffReceipt = null;
  if (!Number.isInteger(opts.reuseUserIdx)) {
    try {
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
        const draftH = MKW_Personas.getPendingHandoff('chat');
        if (draftH && typeof MKW_Personas.buildHandoffReceipt === 'function') {
          chatHandoffReceipt = MKW_Personas.buildHandoffReceipt(draftH);
        }
      }
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.commitPendingHandoffOnSend === 'function') {
        const committed = MKW_Personas.commitPendingHandoffOnSend('chat', reqOriginCardKey);
        chatHandoffCommitBlock = typeof committed === 'string'
          ? committed.trim()
          : String(committed?.block || committed?.text || committed?.prompt || '').trim();
      }
    } catch {}
    const atts = pendingAttachments.slice();
    turnAttachments = atts;
    pendingAttachments = [];
    renderAttachmentBar(modal);
    userMsgIdx = chatHistory.length;
    chatHistory.push({
      role: 'user',
      content: userText,
      attachments: atts,
      ...(chatHandoffReceipt ? { handoffCard: chatHandoffReceipt } : {}),
      ...(chatHandoffCommitBlock ? { handoffBlock: chatHandoffCommitBlock } : {}),
      ts: Date.now(),
    });
  } else {
    userMsgIdx = opts.reuseUserIdx;
    const reusedMsg = chatHistory[opts.reuseUserIdx];
    if (reusedMsg && Array.isArray(reusedMsg.attachments)) {
      turnAttachments = reusedMsg.attachments.slice();
    }
    if (reusedMsg && reusedMsg.handoffBlock) {
      chatHandoffCommitBlock = String(reusedMsg.handoffBlock || '').trim();
    }
  }
  renderChatHandoffBanner(modal);
  if (chatHandoffCommitBlock) {
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'chat' } }));
    } catch {}
  }

  sendBtn.disabled = true;
  if (diagBtn) diagBtn.disabled = true;
  stopBtn.style.display = 'inline-flex';
  if (statusEl) { statusEl.style.display = 'inline'; statusEl.textContent = '请求中...'; }

  const reqAbortCtrl = new AbortController();
  currentAbortCtrl = reqAbortCtrl;
  renderChatLog(modal);

  try {
    const requestCfg = { ...cfg, workMode: 'card_mod', cardModSubMode: 'expert' };
    const std = getActiveStandard(requestCfg);
    const fullCtx = await collectFullContext(requestCfg);
    const staleRequest = () => wbChatClearSeq !== reqClearSeq || currentAbortCtrl !== reqAbortCtrl
      || activeChatCardKey !== reqOriginCardKey || getChatSessionCardKey() !== reqOriginCardKey;
    if (staleRequest()) return;

    let systemPrompt;
    // 策划工作台严格「所见即所发」：不再静默暗发已隐藏的全卡正则/脚本/备用开场白与全局扫描摘要，角色卡设定统一由「附带角色卡」开关控制
      // 隐性多书角色定位：帮 AI 区分主世界书与当前套皮目标书，防止串书
      const charName = String(fullCtx.charName || getCurrentCharInfo()?.name || '').trim();
      const activeTaopiBook = getActiveTaopiTargetBook();
      const isGlobalTaopiTarget = sanitizeBookName(activeTaopiBook) === GLOBAL_TAOPI_BOOK;
      const primaryBookName = String(fullCtx.primaryBook || '').trim();
      const bookRoleHint = [
        '【当前世界书角色分工（防串书路由）】',
        `- 当前角色卡：${charName || '未命名角色卡'}`,
        primaryBookName ? `- [主世界书]：《${primaryBookName}》（存放角色卡本体人设、世界观、剧情与规则）` : '',
        activeTaopiBook ? `- [当前套皮目标书]：《${activeTaopiBook}》（${isGlobalTaopiTarget ? `多卡共用通用库：NPC 标题必须带前缀「${getGlobalCardPrefix(charName)}」，唯独 user 条目严禁任何方括号前缀` : '当前角色卡专属套皮书：直接写角色名，不加卡名前缀'}）` : '',
      ].filter(Boolean).join('\n');

      // 按需智能联动《同人图鉴》、套皮规范与当前 User Persona（仅在消息命中套皮/外貌/人设或附带图片时注入，无关请求完全不塞入以提速省 Token）
      const latestAtts = Array.isArray(chatHistory[chatHistory.length - 1]?.attachments) ? chatHistory[chatHistory.length - 1].attachments : [];
      const hasImageAtt = latestAtts.some((a) => a.kind === 'image');
      const userTextStr = String(userText || '');
      const mentionTaopiOrLook = /套皮|同人|皮肤|换皮|外貌|服装|ctag|撞脸|形象|图鉴|立绘|新角色|新增角色|加个角色|加一个角色/i.test(userTextStr);
      const mentionUserPersona = /\buser\b|\{\{user\}\}|主角|我的人设|我自己|玩家人设/i.test(userTextStr);
      const needAtlas = hasImageAtt || mentionTaopiOrLook || (mentionUserPersona && /套皮|皮肤|换皮|外貌|形象|匹配/i.test(userTextStr));
      let atlasBlock = '';
      if (needAtlas) {
        const taopiLinkageSpec = [
          '',
          '=== 【改造模式联动套皮规范（仅涉及套皮/新增顺手套皮/user套皮时生效）】 ===',
          `- 目标套皮书：《${activeTaopiBook}》（${isGlobalTaopiTarget ? `通用库模式：NPC 标题必须以「${getGlobalCardPrefix(charName)}」开头；user 条目严禁加任何 [卡名]/[通用] 前缀` : '单卡专属模式：直接写角色名'}）。`,
          '- 括号布局由系统自动维护：绝不要在条目正文中写 `<套皮角色库>` 或 `</套皮角色库>`；写入后系统会自动保持「开始标签(1998) → 全部 user(1999) → 角色条目(2000) → 结束标签(2001)」。',
          '- 多 user 人设套皮规范：标题以 `user_` 开头区分多套人设（如 `user_拾光`、`user_剑修`），严禁方括号前缀，关键词必含 `{{user}}` 与人设名，`order=1999`，不修改其他已有 user 的开关状态（由玩家手动开关）。',
          '- 普通 NPC 套皮规范：`position=1`、`order=2000`、默认绿灯（`constant=false, selective=true`，除非玩家明确要求蓝灯）；外貌栏位开头置顶同人角色 ctag；【玩家指令最高优先级】玩家明确指定外貌/种族/同人角色时 100% 服从。',
          '- 【套皮正文标准字段模板（必须严格遵守，严禁自创「[外貌套皮映射]」「视觉基底」「着装与设定边界」等非标格式）】写入套皮世界书的条目 content 必须严格按以下模板书写：',
          (typeof DEFAULT_TAOPI_TEMPLATE === 'string' ? DEFAULT_TAOPI_TEMPLATE : ''),
          '- 批量分流：1~3 个角色顺手套皮或 user 套皮在本页直接双书联动完成；整卡几十个角色首次批量套皮引导去「🎭 选角」页一键直出。',
        ].filter(Boolean).join('\n');
        try {
          const kbCfg = {
            ...cfg,
            knowledge: { ...(cfg.knowledge || {}), useAtlasLive: true, useLocalKb: true, useModelKnowledge: true },
          };
          const userExplicitTraits = extractAtlasTraits(userTextStr);
          const kbCtx = await collectKnowledgeContext(kbCfg, {
            manualQuery: userTextStr.slice(0, 120),
            sourceEntryNames: fullCtx.sourceEntryNames || [],
            existingTargetCtags: fullCtx.existingTargetCtags || [],
            explicitTraitMask: userExplicitTraits,
            warnNonHumanTags: false, // 角色卡改造页玩家说了算，放开兽耳/跨特征召回
          });
          if (kbCtx?.text) {
            atlasBlock = [
              taopiLinkageSpec,
              '',
              '=== 《同人图鉴》与知识库真实候选（严禁编造不存在的 Danbooru 变体 tag！） ===',
              '【套皮防编造铁律】新增或更换套皮角色时，必须优先从下方《同人图鉴》真实候选列表中选择存在的角色 tag，并严格避开已占用 ctag 防撞脸；如果撞脸，请换一个图鉴里真实存在的其他高契合度角色，绝对禁止自行杜撰/拼凑 Danbooru 不存在的变体后缀 tag！',
              kbCtx.text,
            ].join('\n');
          } else {
            atlasBlock = taopiLinkageSpec;
          }
        } catch {
          atlasBlock = taopiLinkageSpec;
        }
      }

      // 隐性读取酒馆 Persona 人设库（优先走酒馆助手官方 getPersona / getPersonaNames，支持跨人设指定名称套皮）
      let personaBlock = '';
      if (mentionUserPersona || mentionTaopiOrLook) {
        try {
          const stCtx = getSTContext();
          const tw = getTopWin();
          const getPersonaFn = getHelperFn('getPersona');
          const getPersonaNamesFn = getHelperFn('getPersonaNames');
          const matchedPersonas = [];
          const seenPNames = new Set();

          // 1) 若玩家在一整句话里提到了其他已建好的 Persona 名称，直接从酒馆人设库拉出对应完整设定
          if (getPersonaFn && getPersonaNamesFn) {
            const allPNames = getPersonaNamesFn();
            if (Array.isArray(allPNames)) {
              for (const pn of allPNames) {
                const cleanPn = String(pn || '').trim();
                if (cleanPn.length >= 2 && userTextStr.includes(cleanPn) && !seenPNames.has(cleanPn)) {
                  try {
                    const pObj = getPersonaFn(cleanPn);
                    if (pObj) {
                      seenPNames.add(cleanPn);
                      matchedPersonas.push({ tag: '消息指定人设', ...pObj });
                    }
                  } catch {}
                }
              }
            }
          }

          // 2) 当消息提及 user/主角/我的人设 或未命中特定其他 Persona 时，附带当前激活 Persona
          if (mentionUserPersona) {
            let curP = null;
            if (getPersonaFn) {
              try { curP = getPersonaFn('current'); } catch {}
            }
            const pName = String(curP?.name || stCtx?.name1 || tw?.name1 || '').trim();
            const pTitle = String(curP?.title || '').trim();
            const pDesc = String(curP?.description || stCtx?.powerUserSettings?.persona_description || tw?.power_user?.persona_description || '').trim();
            const pBook = String(curP?.lorebook || '').trim();
            if ((pName || pDesc) && !seenPNames.has(pName)) {
              seenPNames.add(pName);
              matchedPersonas.unshift({ tag: '当前激活人设', name: pName, title: pTitle, description: pDesc, lorebook: pBook });
            }
          }

          if (matchedPersonas.length > 0) {
            const pLines = ['', '=== 酒馆 {{user}} 人设库（Persona） ==='];
            matchedPersonas.slice(0, 3).forEach((p) => {
              pLines.push(`- [${p.tag}] 名称：${p.name || '未命名'}${p.title ? `（标题：${p.title}）` : ''}${p.lorebook ? ` | 绑定世界书：《${p.lorebook}》` : ''}`);
              if (p.description) pLines.push(`  设定：${String(p.description).trim()}`);
            });
            personaBlock = pLines.join('\n');
          }
        } catch {}
      }

      // 按需感知提示词模板（ST-Prompt-Template / EJS）：仅当当前卡含 EJS/@@ 装饰器或玩家主动要求条件触发/模板渲染时才注入，非 EJS 卡零冗余
      let ejsLinkageBlock = '';
      try {
        const twEjs = getTopWin();
        const hasEjsPlugin = Boolean(twEjs?.EjsTemplate || twEjs?.ejs);
        const cardUsesEjs = /<%(?!%)|@@(?:initial_variables|if|preload|render_before|render_after|dont_activate|iframe|message_formatting|private)|\[InitialVariables\]/i.test(String(fullCtx.text || ''));
        const askEjsFeature = /ejs|提示词模板|条件触发|按楼层|随机事件|@@if|@@render|@@dont_activate|动态开场白/i.test(userTextStr);
        if (cardUsesEjs || (hasEjsPlugin && askEjsFeature)) {
          ejsLinkageBlock = [
            '',
            '=== 【提示词模板（ST-Prompt-Template / EJS）按需联动与防崩规范】 ===',
            `- 环境状态：${hasEjsPlugin ? '已检测到酒馆启用提示词模板（window.EjsTemplate），保存世界书后本助手会自动刷新其预加载缓存并执行真编译预检' : '当前卡含 EJS 语法，本助手将在写入前执行语法配对预检'}。`,
            '- 严禁破坏原有 EJS 骨架：修改含 `<% ... %>`、`<%= ... %>` 或 `@@...` 装饰器行的条目/开场白时，必须保持标签闭合、大括号 `{ }` 配对及英文引号，严禁把代码内的英文引号改写成中文全角引号。',
            '- 常用非变量/变量增强能力（按需使用）：可用 `@@if` / `<% if (...) { %>` 做按楼层/按 `{{user}}` 人设的条件触发省 Token；用 `@@dont_activate` / `@@private` 做隐藏素材条目；用 `@@initial_variables` 或 `[InitialVariables]` 声明初始变量；用 `@@render_after` / `@@iframe` 做不碰原卡正则的轻量渲染扩展。',
          ].join('\n');
        }
      } catch {}

      const curChatCardKey = activeChatCardKey || getChatSessionCardKey();
      const curChatCardName = String(getCurrentCharInfo()?.name || '').trim();
      const chatDeptPersonaBlock = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.buildPersonaSystemBlock({
            dept: 'chat',
            cardKey: curChatCardKey,
            cardName: curChatCardName,
          })
        : '';

      systemPrompt = [
        `【当前任务环境：${EXT_NAME} · 策划工作台（角色卡与世界书改造）】核心职责边界：1) 本工作台负责修改玩家勾选的世界书（operations：增删改查、局部 patch、跨书缝合与润色）以及当前角色卡本体字段（cardOperations，仅限 target="field"：description / personality / scenario / first_mes / mes_example / alternate_greetings），输出补丁由玩家一键应用与撤回；2) 不承担新建/修改正则、编写酒馆助手脚本或导出独立脚本文件——涉及正则、脚本、预设与文件处理时，请礼貌引导玩家前往「📑 统筹」处理；涉及当前楼层的状态栏格式与变量修复，引导前往「🩺 质检」处理；3) 严守安全隔离护栏，绝不触碰第三方独立插件与正文预设；4) 新增/微调套皮或 user 套皮时按需联动《同人图鉴》与套皮规范；5) 【玩家指令最高优先级】只要玩家明确指定了外貌、种族或同人角色，100% 无条件服从，豁免纯人类与特征锁定限制；6) 【第三方插件防盲猜】当玩家要求编写适配第三方酒馆插件（如数据库/表格/状态栏等）的世界书、角色卡或正则规则，但上下文里没有该插件的真实标签、字段或宏格式样例时，不要盲猜编造不兼容格式，先提醒玩家把对应插件的格式样例或说明贴过来再精准落笔。`,
        `当前启用的标准：${std.name}`,
        '',
        std.workflow || '',
        '',
        std.template || '',
        '',
        EXPERT_PROTOCOL_PROMPT,
        chatDeptPersonaBlock ? `\n${chatDeptPersonaBlock}` : '',
        (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildHandoffGuideBlock === 'function'
          ? (MKW_Personas.buildHandoffGuideBlock('chat') || '')
          : ''),
        '',
        bookRoleHint,
        '',
        '=== 已勾选的世界书与可选聊天上下文 ===',
        fullCtx.text,
        personaBlock,
        ejsLinkageBlock,
        atlasBlock,
      ].filter((x) => x !== undefined && x !== null).join('\n');

    const activeModKey = 'card_mod';
    const modRoute = typeof resolveModuleRoute === 'function'
      ? resolveModuleRoute(cfg, activeModKey)
      : { apiMode: cfg.apiMode, endpoint: getActiveEndpoint(cfg), keepRounds: 6, memMode: 'ai' };
    const keepMsgLimit = Math.max(2, (Number(modRoute.keepRounds) || 25) * 2);
    const allActivePool = chatHistory
      .filter((m) => !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice');
    let activePool = allActivePool.slice(-keepMsgLimit);

    // 先分流，再按通道组装提示词（闲聊走轻装人设通道，剥离重型世界书/角色卡工程协议与历史附件原文）
    const lastWbAi = [...activePool].reverse().find((x) => x && x.role === 'assistant');
    const wbRouteDec = typeof decideCasualOrWorkRoute === 'function'
      ? await decideCasualOrWorkRoute({
          cfg,
          moduleKey: 'card_mod',
          userText: String(userText || ''),
          hasNewImages: Array.isArray(turnAttachments) && turnAttachments.some((a) => a && a.kind === 'image'),
          hasAttachments: false,
          hasCheckedItems: false,
          hasPendingHandoff: Boolean(chatHandoffCommitBlock),
          lastAssistantMsg: lastWbAi,
          hardWorkRegex: /世界书|条目|角色卡|套皮|同人|匹配|资料库|通用库|图鉴|选角|脸型|换脸|重新匹配|补做|返工|新建|修改|删除|重写|补丁|json|开场白|人设|导出|剧情|灵感|大纲|主线|支线|桥段|设定|构思|后续走向|人物关系|修罗场|帮我想|出主意|怎么写|文风|词条|分支|结局/i,
          signal: reqAbortCtrl.signal,
        })
      : { mode: 'work', via: 'fallback', reason: '分流未开启', casualActive: false };
    const wbUseCasualRoute = wbRouteDec.mode === 'casual';
    if (activeModKey === 'card_mod' && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.selectHistoryWindowWithWorkReserve === 'function') {
      activePool = MKW_Personas.selectHistoryWindowWithWorkReserve(allActivePool, keepMsgLimit, { isCasualTurn: wbUseCasualRoute });
    }
    if (statusEl) statusEl.textContent = '正在思考中...';

    // 先过滤掉其他同事的私聊消息，再计算历史文本预算与 4 图滑动窗口，避免被隐藏消息挤占窗口名额
    const visibleActivePool = activePool.filter((m, idx) => {
      const isLatestUser = idx === activePool.length - 1 && m.role === 'user';
      if (!isLatestUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
          && MKW_Personas.isOtherPersonaPureChatMsg(m, activePool[idx + 1], 'chat', curChatCardKey)) {
        return false;
      }
      return true;
    });
    const isMsgCasualFlags = visibleActivePool.map((m, idx) => {
      if (m._isPureChat || m.routeKind === 'casual') return true;
      if (m.role === 'user') {
        const nextM = visibleActivePool[idx + 1];
        if (nextM && nextM.role === 'assistant' && (nextM._isPureChat || nextM.routeKind === 'casual')) {
          return true;
        }
      }
      return false;
    });

    // 按安全预算从最新轮次往回倒推保活历史文本附件，并计算全自动 4 图滑动窗口
    const estAttFn = typeof estimateAttachmentTokens === 'function' ? estimateAttachmentTokens : (t) => Math.ceil(String(t || '').length / 3);
    const attBudgetCap = typeof ATT_HISTORY_BUDGET_TOKENS === 'number' ? ATT_HISTORY_BUDGET_TOKENS : 800000;
    const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
    let wbUsedTokens = estAttFn(systemPrompt) + estAttFn(chatSummary);
    visibleActivePool.forEach((m, idx) => {
      const isRecent = idx >= visibleActivePool.length - 4;
      const t = m.role === 'assistant' && !isRecent ? slimHistoricalReply(m.content) : String(m.content || '');
      wbUsedTokens += estAttFn(t);
    });
    let wbRemainBudget = Math.max(0, attBudgetCap - wbUsedTokens);
    const wbAliveFlags = visibleActivePool.map(() => new Set());
    const wbAliveImgFlags = visibleActivePool.map(() => new Set());
    let wbKeptImgCount = 0;
    for (let i = visibleActivePool.length - 1; i >= 0; i--) {
      const m = visibleActivePool[i];
      if (m.role !== 'user' || !Array.isArray(m.attachments)) continue;
      const isLatestUser = i === visibleActivePool.length - 1;
      const allowHistImgInMode = !wbUseCasualRoute || isLatestUser || isMsgCasualFlags[i];
      for (let j = m.attachments.length - 1; j >= 0; j--) {
        const a = m.attachments[j];
        if (!a) continue;
        if (a.kind === 'text' && a.text) {
          if (isLatestUser) {
            wbAliveFlags[i].add(j);
            wbRemainBudget = Math.max(0, wbRemainBudget - (Number(a.tokens) || estAttFn(a.text)));
            continue;
          }
          if (a.muted) continue;
          const toks = Number(a.tokens) || estAttFn(a.text);
          if (toks <= wbRemainBudget) {
            wbRemainBudget -= toks;
            wbAliveFlags[i].add(j);
          }
        } else if (a.kind === 'image' && a.dataUrl) {
          if (!allowHistImgInMode) continue;
          if (isLatestUser) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
            continue;
          }
          if (a.muted) continue;
          if (a.forceWake) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
            continue;
          }
          if (wbKeptImgCount < imgWindowCap) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
          }
        }
      }
    }

    const validHistory = visibleActivePool.map((m, idx) => {
      const isRecent = idx >= visibleActivePool.length - 4;
      const isLatestUser = idx === visibleActivePool.length - 1 && m.role === 'user';
      let textContent = m.role === 'assistant' && !isRecent
        ? slimHistoricalReply(m.content)
        : String(m.content || '');
      if (m.role === 'assistant' && typeof foldOldJsonPatchBlocksForApi === 'function') {
        textContent = foldOldJsonPatchBlocksForApi(textContent);
      }
      if (wbUseCasualRoute && !isLatestUser) {
        textContent = textContent.slice(0, 1600);
      }

      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const retainedImgs = [];
      if (atts.length > 0) {
        const aliveTextBlocks = [];
        const foldedNames = [];
        const foldedImgNotes = [];
        atts.forEach((a, j) => {
          if (!a) return;
          if (a.kind === 'text') {
            if (!wbUseCasualRoute && wbAliveFlags[idx].has(j) && a.text) {
              aliveTextBlocks.push(`<用户上传附件 filename="${a.name}">\n${a.text}\n</用户上传附件>`);
            } else {
              foldedNames.push(`${a.name}${wbUseCasualRoute ? '（闲聊模式已省略正文）' : (a.muted ? '（已休眠）' : '（超预算自动折叠）')}`);
            }
          } else if (a.kind === 'image') {
            if (wbAliveImgFlags[idx].has(j) && a.dataUrl) {
              retainedImgs.push(a);
            } else if (!isLatestUser) {
              if (a.muted) {
                foldedImgNotes.push(`[历史图片：${a.name}（已休眠）]`);
              } else if (wbUseCasualRoute && !isMsgCasualFlags[idx]) {
                foldedImgNotes.push(`[历史图片：${a.name}（闲聊模式已省略）]`);
              } else {
                foldedImgNotes.push(`[历史图片：${a.name}（已自动折叠）]`);
              }
            }
          }
        });
        if (aliveTextBlocks.length > 0) textContent += '\n\n' + aliveTextBlocks.join('\n\n');
        if (foldedNames.length > 0) textContent += `\n[历史附件：${foldedNames.join('、')}]`;
        if (foldedImgNotes.length > 0) textContent += `\n${foldedImgNotes.join('\n')}`;
      }
      let wbPureChat = Boolean(isMsgCasualFlags[idx]);
      let wbTargetSpeaker = '';
      if (m.role === 'user') {
        const nextM = visibleActivePool[idx + 1];
        if (nextM && nextM.role === 'assistant' && (nextM._isPureChat || nextM.routeKind === 'casual')) {
          wbPureChat = true;
          wbTargetSpeaker = String(nextM.speaker?.id || '');
        }
      }
      let finalHistText = (typeof MKW_Personas !== 'undefined')
        ? MKW_Personas.formatHistoryContentForApi(m.role, textContent, m.speaker, m.ts, 'chat', curChatCardKey, { isPureChat: wbPureChat, targetSpeakerId: wbTargetSpeaker })
        : textContent;
      if (isLatestUser) {
        const latestPayload = chatHandoffCommitBlock
          ? `${chatHandoffCommitBlock}\n\n${textContent || '请按这份跨部门交接单直接处理。'}`
          : textContent;
        const _wbCurP = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
          ? MKW_Personas.getActivePersona('chat', curChatCardKey)
          : null;
        const _lastWbSameAi = _wbCurP
          ? [...activePool].reverse().find((x) => x && x.role === 'assistant' && !x.isError && !x.isMemNotice && x.speaker?.id === _wbCurP.id)
          : null;
        finalHistText = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatUserTurnWithTime === 'function')
          ? MKW_Personas.formatUserTurnWithTime(latestPayload, { isCasual: Boolean(wbUseCasualRoute), lastSamePersonaTs: Number(_lastWbSameAi?.timestamp || _lastWbSameAi?.ts || 0) })
          : latestPayload;
      }
      if (m.role === 'user' && retainedImgs.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: finalHistText },
            ...retainedImgs.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
          ],
        };
      }
      return { role: m.role, content: finalHistText };
    }).filter(Boolean);

    const looksLikeChatWork = Boolean(chatHandoffCommitBlock)
      || (Array.isArray(turnAttachments) && turnAttachments.length > 0)
      || /世界书|条目|角色卡|套皮|同人|匹配|资料库|通用库|图鉴|选角|新建|修改|删除|重写|补丁|json|开场白|人设|导出/i.test(String(userText || ''));
    const jbMsgs = (!wbUseCasualRoute && looksLikeChatWork) ? jbBuildMessages('chat', activeModKey) : { prefix: [], suffix: [], toolChannel: false };
    const presetPrefix = jbMsgs.prefix || []; const presetSuffix = jbMsgs.suffix || [];

    const summaryMsg = (chatSummary && modRoute.memMode !== 'disabled')
      ? [{ role: 'system', content: `=== 你对这张卡较早一起做过的工作的大概印象（仅作自然回忆参考，切勿在对话中提“压缩/备忘录/摘要”，回答时间只用模糊口语如“前几天/昨天下午/早上八点多”，绝不精确报几点几分） ===\n${chatSummary}` }]
      : [];

    let chatPersonaMemMsgs = [];
    const curChatPersonaObj = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
      ? MKW_Personas.getActivePersona('chat', curChatCardKey)
      : null;
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildShiftRosterBlock === 'function') {
      const shiftBlk = MKW_Personas.buildShiftRosterBlock({ dept: 'chat', cardKey: curChatCardKey, existingRoomMsgs: activePool, userText: String(userText || ''), isCasual: Boolean(wbUseCasualRoute) });
      if (shiftBlk) chatPersonaMemMsgs.push({ role: 'system', content: shiftBlk });
    }
    if (curChatPersonaObj?.id && typeof loadPersonaMemory === 'function') {
      try {
        const pMem = await loadPersonaMemory(curChatPersonaObj.id);
        const pLongMem = typeof loadPersonaLongMemory === 'function'
          ? await loadPersonaLongMemory(curChatPersonaObj.id)
          : null;
        const memBlk = MKW_Personas.formatPersonaCrossCardMemory(pMem, {
          currentUserText: String(userText || ''),
          existingRoomMsgs: activePool,
          maxRecentMsgs: 100,
          longMemory: pLongMem,
          workModeLite: !wbUseCasualRoute,
        });
        if (memBlk) chatPersonaMemMsgs.push({ role: 'system', content: memBlk });
      } catch {}
    }

    const wbCasualSys = (wbUseCasualRoute && typeof buildCasualSystemPrompt === 'function')
      ? buildCasualSystemPrompt({
          dept: 'chat',
          staticPersonaBlock: typeof MKW_Personas !== 'undefined'
            ? MKW_Personas.buildPersonaSystemBlock({ dept: 'chat', cardKey: curChatCardKey, cardName: curChatCardName, isCasual: true })
            : '',
          summary: (chatSummary && modRoute.memMode !== 'disabled') ? chatSummary : '',
        })
      : '';
    const messages = [
      ...presetPrefix,
      { role: 'system', content: wbUseCasualRoute && wbCasualSys ? wbCasualSys : `<task>\n${systemPrompt}\n</task>` },
      ...(wbUseCasualRoute ? [] : summaryMsg),
      ...chatPersonaMemMsgs,
      ...(wbUseCasualRoute ? validHistory.slice(-20) : validHistory),
      ...presetSuffix,
    ];
    const casualEpNow = wbUseCasualRoute && wbRouteDec.route?.endpoint ? wbRouteDec.route.endpoint : null;
    const epNow = casualEpNow || modRoute.endpoint || getActiveEndpoint(cfg);
    const isLiveStream = (wbUseCasualRoute ? wbRouteDec.route?.apiMode !== 'profile' : modRoute.apiMode !== 'profile') && epNow && epNow.stream !== false;
    let streamMsgIdx = -1;
    let lastStreamRender = 0;

    const curChatSpeaker = typeof MKW_Personas !== 'undefined'
      ? MKW_Personas.buildSpeakerMeta('chat', curChatCardKey)
      : null;

    const wbRouteTag = wbRouteDec?.reason ? `(${wbRouteDec.reason})` : '';
    const sendWbTurn = (ov) => (wbUseCasualRoute && typeof sendCasualChatCompletion === 'function')
      ? sendCasualChatCompletion(cfg, messages, {
          ...ov,
          source: `策划·闲聊${wbRouteTag}`,
          fallbackModuleKey: activeModKey,
          borrowWorkModelForVision: Boolean(wbRouteDec?.borrowWorkModelForVision),
        })
      : sendModuleChatCompletion(cfg, activeModKey, messages, { ...ov, source: `策划·工作${wbRouteTag}` });
    if (staleRequest()) return;
    if (isLiveStream) {
      streamMsgIdx = chatHistory.length;
      chatHistory.push({
        role: 'assistant',
        content: '正在接收回复...',
        parsedOps: null,
        appliedSnapshot: null,
        targetBook: fullCtx.targetBook,
        speaker: curChatSpeaker,
        routeKind: wbUseCasualRoute ? 'casual' : 'work',
        _streamReqId: reqStreamId,
        ts: Date.now(),
      });
      renderChatLog(modal);
    }

    const useTools = Boolean(jbMsgs.toolChannel) && !wbUseCasualRoute;
    let reply = '';
    const onWbStreamChunk = (partial) => {
      if (wbChatClearSeq !== reqClearSeq || activeChatCardKey !== reqOriginCardKey) return;
      if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
        chatHistory[streamMsgIdx].content = partial;
        const now = Date.now();
        if (now - lastStreamRender > 120) {
          lastStreamRender = now;
          if (!updateStreamBubbleFast(modal, streamMsgIdx, chatHistory[streamMsgIdx].content)) {
            renderChatLog(modal);
          }
        }
      }
    };

    let escalatedToWork = false;
    if (!useTools) {
      // 闲聊或无单通道工具：严格单次请求且零工具
      reply = await sendWbTurn({
        signal: reqAbortCtrl.signal,
        onChunk: onWbStreamChunk,
      });
      if (wbUseCasualRoute && typeof extractEscalateWorkDirective === 'function') {
        const escCheck = extractEscalateWorkDirective(reply);
        if (escCheck.escalated) {
          escalatedToWork = true;
          if (statusEl) statusEl.textContent = '已识别为工作需求，正在切回工作模型处理...';
          if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
            chatHistory[streamMsgIdx].routeKind = 'work';
            chatHistory[streamMsgIdx].content = '…';
            renderChatLog(modal);
          }
          const escJbMsgs = jbBuildMessages('chat', activeModKey);
          const workMessages = [
            ...(escJbMsgs.prefix || []),
            { role: 'system', content: `<task>\n${systemPrompt}\n</task>` },
            ...summaryMsg,
            ...chatPersonaMemMsgs,
            ...validHistory,
            ...(escJbMsgs.suffix || []),
          ];
          if (escJbMsgs.toolChannel) {
            const escResObj = await sendModuleChatCompletion(cfg, activeModKey, workMessages, {
              signal: reqAbortCtrl.signal,
              source: '策划·工作(闲聊升级)',
              tools: [getDisplayStreamTool()],
              returnFull: true,
              onChunk: onWbStreamChunk,
            });
            const escCalls = Array.isArray(escResObj?.toolCalls) ? escResObj.toolCalls : [];
            const escSink = escCalls.filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
            reply = escSink.length > 0
              ? (escSink.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(escResObj?.content || ''))
              : String(escResObj?.content || '');
          } else {
            reply = await sendModuleChatCompletion(cfg, activeModKey, workMessages, {
              signal: reqAbortCtrl.signal,
              source: '策划·工作(闲聊升级)',
              onChunk: onWbStreamChunk,
            });
          }
        }
      }
    } else {
      // 策划部严格单次请求（仅附带 display_stream 单通道工具，严禁多轮工具循环）
      const resObj = await sendModuleChatCompletion(cfg, activeModKey, messages, {
        signal: reqAbortCtrl.signal,
        source: `策划·工作${wbRouteTag}`,
        tools: [getDisplayStreamTool()],
        returnFull: true,
        onChunk: onWbStreamChunk,
      });
      const tCalls = Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : [];
      const jbSinkCalls = tCalls.filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
      if (jbSinkCalls.length > 0) {
        reply = jbSinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(resObj?.content || '');
        if (statusEl) statusEl.textContent = '🛰️ 已通过 display_stream 通道接收产物';
      } else {
        reply = String(resObj?.content || '');
      }
    }

    let textParsedOps = parseOperationsFromReply(reply);
    if (!textParsedOps && typeof getLastLlmReasoning === 'function') {
      const rTxt = getLastLlmReasoning();
      if (rTxt) textParsedOps = parseOperationsFromReply(rTxt);
    }
    let parsedOps = textParsedOps;
    // 策划工作台职责收口硬拦截：保留世界书 operations 与角色卡本体字段（target="field"），正则/脚本/全局/文件导出统一由「统筹」承接
    if (parsedOps) {
      const origCardOps = Array.isArray(parsedOps.cardOperations) ? parsedOps.cardOperations : [];
      const keptFieldCardOps = origCardOps.filter((op) => String(op?.target || '').toLowerCase() === 'field');
      const strippedCardCount = origCardOps.length - keptFieldCardOps.length;
      const strippedExtra = strippedCardCount
        + (parsedOps.globalOperations?.length || 0)
        + (parsedOps.exportFiles?.length || 0);
      if (strippedExtra > 0 || strippedCardCount > 0) {
        parsedOps = {
          ...parsedOps,
          cardOperations: keptFieldCardOps,
          globalOperations: [],
          exportFiles: [],
          _strippedNonWbCount: strippedExtra,
        };
      }
    }
    // 若生成期间用户清空了对话，直接丢弃迟到回包，绝不复活旧消息
    if (wbChatClearSeq !== reqClearSeq) {
      if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
      return;
    }
    if (typeof extractEscalateWorkDirective === 'function') {
      reply = extractEscalateWorkDirective(reply).cleanText;
    }
    const effectiveWbCasual = wbUseCasualRoute && !escalatedToWork;
    const totalOpsCheck = (parsedOps?.operations?.length || 0) + (parsedOps?.cardOperations?.length || 0) + (parsedOps?.globalOperations?.length || 0) + (parsedOps?.exportFiles?.length || 0);
    const wbRoutedWork = escalatedToWork || Boolean(wbRouteDec?.casualActive && wbRouteDec.mode === 'work');
    const isPureChatWb = totalOpsCheck === 0 && !parsedOps && (effectiveWbCasual || (!looksLikeChatWork && !wbRoutedWork));
    const finalAssistantMsg = {
      role: 'assistant',
      content: reply,
      parsedOps,
      appliedSnapshot: null,
      targetBook: fullCtx.targetBook,
      speaker: curChatSpeaker,
      routeKind: effectiveWbCasual ? 'casual' : 'work',
      _isPureChat: isPureChatWb,
      ts: Date.now(),
    };
    const switchedCardDuringGen = activeChatCardKey !== reqOriginCardKey;
    if (switchedCardDuringGen) {
      // 跨卡隔离：已切换到其他角色卡时，将回复静默写回原角色卡会话，绝不污染当前卡
      try {
        const originSess = await loadCardChatSession(reqOriginCardKey).catch(() => ({ history: [], summary: '' }));
        const origHist = Array.isArray(originSess.history) ? originSess.history.slice() : [];
        if (isPureChatWb || wbUseCasualRoute) {
          for (let k = origHist.length - 1; k >= 0; k--) {
            if (origHist[k]?.role === 'user') {
              origHist[k]._isPureChat = true;
              origHist[k].targetPersonaId = curChatSpeaker?.id || '';
              break;
            }
          }
        }
        let replaceIdx = origHist.findIndex((m) => m && m._streamReqId === reqStreamId);
        if (replaceIdx < 0 && origHist.length > 0 && origHist[origHist.length - 1]?.role === 'assistant' && origHist[origHist.length - 1]?.content === '正在接收回复...') {
          replaceIdx = origHist.length - 1;
        }
        if (replaceIdx >= 0) {
          origHist[replaceIdx] = finalAssistantMsg;
        } else {
          origHist.push(finalAssistantMsg);
        }
        await saveCardChatSession(reqOriginCardKey, origHist, originSess.summary || '').catch(() => {});
      } catch {}
    } else {
      if (isPureChatWb || wbUseCasualRoute) {
        const uMsg = (userMsgIdx >= 0 && chatHistory[userMsgIdx]?.role === 'user') ? chatHistory[userMsgIdx] : null;
        if (uMsg) {
          uMsg._isPureChat = true;
          uMsg.targetPersonaId = curChatSpeaker?.id || '';
        }
      }
      if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
        chatHistory[streamMsgIdx].content = reply;
        chatHistory[streamMsgIdx].parsedOps = parsedOps;
        chatHistory[streamMsgIdx].speaker = curChatSpeaker;
        chatHistory[streamMsgIdx]._isPureChat = isPureChatWb;
        delete chatHistory[streamMsgIdx]._streamReqId;
        chatHistory[streamMsgIdx].ts = Date.now();
      } else {
        chatHistory.push(finalAssistantMsg);
      }
    }
    try {
      if (typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled() && curChatSpeaker?.id && curChatSpeaker.id !== 'tool') {
        MKW_Personas.recordPersonaInteraction(curChatSpeaker.id, { isWork: !isPureChatWb, userText: String(userText || '') });
        if (isPureChatWb && String(userText || '').trim() && typeof appendPersonaMemory === 'function') {
          const nowEndTs = Date.now();
          await appendPersonaMemory(curChatSpeaker.id, [
            { ts: nowEndTs - 500, role: 'user', text: String(userText || ''), cardName: curChatCardName, dept: 'chat' },
            { ts: nowEndTs, role: 'assistant', text: String(reply || ''), cardName: curChatCardName, dept: 'chat' },
          ]).catch(() => {});
        } else if (!isPureChatWb && typeof appendPersonaWorkHighlight === 'function') {
          const whText = String(parsedOps?.summary || userText || reply || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          if (whText) {
            appendPersonaWorkHighlight(curChatSpeaker.id, {
              ts: Date.now(),
              cardName: curChatCardName,
              dept: 'chat',
              text: whText,
            }).catch(() => {});
          }
        }
      }
      if (typeof MKW_BackstageLedger !== 'undefined') {
        MKW_BackstageLedger.updateRoomSnapshot({
          dept: 'chat',
          cardKey: curChatCardKey,
          cardName: curChatCardName,
          actor: curChatSpeaker?.name || '策划助手',
          lastUser: isPureChatWb ? '（与同事私下闲聊）' : String(userText || ''),
          lastReply: isPureChatWb ? '与老板闲聊了一会儿' : reply,
        });
      }
    } catch {}
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (!switchedCardDuringGen) {
      renderChatLog(modal);
    }
    // 后台记忆压缩：工作走房间工作压缩，闲聊走该同事跨卡个人长期记忆压缩
    if (!switchedCardDuringGen && !isPureChatWb && !wbUseCasualRoute) {
      setTimeout(() => { autoCompressChatMemoryIfNeeded(modal).catch(() => {}); }, 20);
    } else if (isPureChatWb && curChatSpeaker?.id && curChatSpeaker.id !== 'tool' && typeof compressPersonaMemoryIfNeeded === 'function') {
      const spId = curChatSpeaker.id;
      const spName = curChatSpeaker.nickname || curChatSpeaker.name || spId;
      setTimeout(async () => {
        try {
          const pRes = await compressPersonaMemoryIfNeeded(spId, spName);
          if (pRes?.compressed && pRes.mode === 'ai' && activeChatCardKey === reqOriginCardKey && wbChatClearSeq === reqClearSeq) {
            chatHistory.push({
              id: `wb_pmem_${Date.now()}`,
              role: 'notice',
              isMemNotice: true,
              memNoticeType: 'persona',
              targetPersonaId: spId,
              ts: Date.now(),
              content: `个人记忆已压缩 · ${spName}`,
            });
            schedulePersistChatSession();
            renderChatLog(modal);
            renderPersonaMemoryCard(modal);
          } else if (pRes?.compressed && activeChatCardKey === reqOriginCardKey) {
            renderChatLog(modal);
            renderPersonaMemoryCard(modal);
          }
        } catch {}
      }, 25);
    }

    const bdEl = getTopWin().document.getElementById(BACKDROP_ID);
    const isModalOpen = Boolean(bdEl && bdEl.classList.contains('open'));
    const totalOps = (parsedOps?.operations?.length || 0) + (parsedOps?.cardOperations?.length || 0) + (parsedOps?.globalOperations?.length || 0) + (parsedOps?.exportFiles?.length || 0);
    if (switchedCardDuringGen) {
      showToast(`✅ 原角色卡「${reqOriginCardName}」的策划回复已在后台完成并保存`, false, { duration: 5000 });
    } else if (!isModalOpen) {
      const doneMsg = totalOps > 0
        ? `✅ ${EXT_NAME}后台生成完成（${totalOps} 条改动），点此打开应用`
        : `✅ ${EXT_NAME}后台回复已完成，点此打开查看`;
      showToast(doneMsg, false, { duration: 7500, onClick: () => openModal() });
    } else if (totalOps > 0) {
      showToast(`已生成 ${totalOps} 条改动，点回复末尾「✅ 应用」写入`);
    }
  } catch (err) {
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (wbChatClearSeq !== reqClearSeq) {
      return;
    }
    const switchedCardDuringGen = activeChatCardKey !== reqOriginCardKey;
    const isAbortErr = err?.name === 'AbortError';
    const classifiedErr = (!isAbortErr && typeof classifyUpstreamPayloadError === 'function')
      ? classifyUpstreamPayloadError(err)
      : null;
    const errMsg = isAbortErr ? '已手动停止本次生成' : (err?.message || String(err));
    let toastErrMsg = errMsg;
    let errBubble;
    if (isAbortErr) {
      errBubble = {
        role: 'notice',
        isError: false,
        ts: Date.now(),
        content: '⏹ 已手动停止本次生成',
      };
    } else if (classifiedErr) {
      const errTitle = String(classifiedErr.title || '请求体超出上游上下文限制').trim();
      const errAdvice = String(classifiedErr.advice || classifiedErr.detail || classifiedErr.message || '').trim();
      const friendlyMsg = errAdvice ? `${errTitle}\n${errAdvice}` : errTitle;
      toastErrMsg = errAdvice ? `${errTitle}：${errAdvice}` : errTitle;
      errBubble = {
        role: 'assistant',
        isError: true,
        ts: Date.now(),
        content: friendlyMsg,
      };
    } else {
      errBubble = {
        role: 'assistant',
        isError: true,
        ts: Date.now(),
        content: errMsg.startsWith('连接失败') ? errMsg : `连接失败：${errMsg}`,
      };
    }
    if (switchedCardDuringGen) {
      try {
        const originSess = await loadCardChatSession(reqOriginCardKey).catch(() => ({ history: [], summary: '' }));
        const origHist = Array.isArray(originSess.history) ? originSess.history.slice() : [];
        let phIdx = origHist.findIndex((m) => m && m._streamReqId === reqStreamId);
        if (phIdx < 0 && origHist.length > 0 && origHist[origHist.length - 1]?.role === 'assistant' && origHist[origHist.length - 1]?.content === '正在接收回复...') {
          phIdx = origHist.length - 1;
        }
        if (phIdx >= 0) {
          origHist[phIdx] = errBubble;
        } else {
          origHist.push(errBubble);
        }
        await saveCardChatSession(reqOriginCardKey, origHist, originSess.summary || '').catch(() => {});
      } catch {}
      showToast(
        isAbortErr
          ? `⏹ 原角色卡「${reqOriginCardName}」的策划生成已中止`
          : `🔴 原角色卡「${reqOriginCardName}」后台策划生成失败：${toastErrMsg}`,
        !isAbortErr,
        { duration: 6000 }
      );
      return;
    }
    let curPhIdx = chatHistory.findIndex((m) => m && m._streamReqId === reqStreamId);
    if (curPhIdx < 0 && chatHistory.length > 0 && chatHistory[chatHistory.length - 1]?.role === 'assistant' && chatHistory[chatHistory.length - 1]?.content === '正在接收回复...') {
      curPhIdx = chatHistory.length - 1;
    }
    if (curPhIdx >= 0) {
      chatHistory[curPhIdx] = errBubble;
    } else {
      chatHistory.push(errBubble);
    }
    if (!isAbortErr && classifiedErr) {
      const inpEl = modal.querySelector('#tr_user_input');
      if (inpEl && !String(inpEl.value || '').trim() && String(userText || '').trim()) {
        inpEl.value = String(userText);
      }
    }
    renderChatLog(modal);
    const bdEl = getTopWin().document.getElementById(BACKDROP_ID);
    const isModalOpen = Boolean(bdEl && bdEl.classList.contains('open'));
    if (!isModalOpen) {
      showToast(`🔴 ${EXT_NAME}后台生成失败，点此打开重试`, true, { duration: 7500, onClick: () => openModal() });
    } else {
      showToast(`🔴 ${toastErrMsg}`, true, classifiedErr ? { duration: 6500 } : undefined);
    }
  } finally {
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (!currentAbortCtrl) {
      sendBtn.disabled = false;
      if (diagBtn) diagBtn.disabled = false;
      stopBtn.style.display = 'none';
      if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
    }
  }
}

function openReviewModal(modal) {
  const mask = modal.querySelector('#tr_review_mask');
  modal.querySelector('#tr_review_summary').textContent = pendingReview?.summary || '';
  renderReviewList(modal);
  mask.classList.add('open');
}

function renderReviewList(modal) {
  const listEl = modal.querySelector('#tr_review_list');
  if (!pendingReview || !listEl) return;
  const actionMap = { create: '➕ 新增', update: '✏️ 更新', patch: '🩹 局部补丁', delete: '🗑 删除' };
  listEl.innerHTML = pendingReview.ops.map((op, i) => {
    const errs = op._errors.map((e) => `<span class="tr-pill err">❌ ${esc(e)}</span>`).join(' ');
    const warns = op._warnings.map((w) => `<span class="tr-pill warn">⚠️ ${esc(w)}</span>`).join(' ');
    let bodyHtml = '';
    if (op.action === 'patch') {
      bodyHtml = (op.patches || []).map((p) => {
        const parts = [];
        if (typeof p.prepend === 'string' && p.prepend.length > 0) {
          parts.push(`<div class="tr-diff-add">+ [头部插入] ${esc(p.prepend)}</div>`);
        }
        if (typeof p.find === 'string' && p.find.length > 0) {
          parts.push(`<div class="tr-diff-del">- ${esc(p.find)}</div>`);
          parts.push(`<div class="tr-diff-add">+ ${esc(p.replace ?? '')}</div>`);
        }
        if (typeof p.append === 'string' && p.append.length > 0) {
          parts.push(`<div class="tr-diff-add">+ [末尾追加] ${esc(p.append)}</div>`);
        }
        return parts.join('');
      }).join('');
    } else if (op.action !== 'delete') {
      const previewTxt = (op._isCardOp || op._isGlobalOp)
        ? ((op.target === 'regex' || op.target === 'global_regex')
          ? `findRegex: ${op.findRegex || ''}\nreplaceString:\n${op.replaceString || ''}`
          : (op.content || ''))
        : (op.content || '');
      bodyHtml = `<pre class="tr-pre">${esc(previewTxt)}</pre>`;
    }
    const cardTargetLabel = op.target === 'regex'
      ? `角色正则 · ${op.scriptName || '未命名'}`
      : (op.target === 'script' ? `角色脚本 · ${op.name || '未命名'}` : `角色卡字段 · ${op.field || ''}`);
    const globalTargetLabel = op.target === 'global_regex'
      ? `全局正则 · ${op.scriptName || op.name || op.id || '未命名'}`
      : `全局脚本 · ${op.name || op.scriptName || op.id || '未命名'}`;
    const titleSpan = op._isGlobalOp
      ? `<span>🌐 ${esc(globalTargetLabel)}</span>`
      : (op._isCardOp
        ? `<span>🧩 ${esc(cardTargetLabel)}</span>`
        : `<span>《${esc(op.book)}》 · ${esc(op.comment || `uid:${op.uid ?? '新'}`)}</span>`);
    return `
      <div class="tr-op-card">
        <div class="tr-row">
          <label class="tr-chk">
            <input type="checkbox" class="tr-op-chk" data-i="${i}" ${op._checked ? 'checked' : ''} ${(op._errors.length > 0 && !op._overridable) ? 'disabled' : ''} />
            <strong>${esc(actionMap[op.action] || op.action || '')}</strong>
            ${titleSpan}
          </label>
          ${op.ctag ? `<span class="tr-pill">${esc(op.ctag)}</span>` : ''}
        </div>
        ${errs || warns ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">${errs}${warns}</div>` : ''}
        ${Array.isArray(op.key) && op.key.length > 0 ? `<div class="tr-muted">触发词：${esc(op.key.join(' / '))}</div>` : ''}
        ${bodyHtml}
      </div>`;
  }).join('');

  listEl.querySelectorAll('.tr-op-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const idx = Number(e.target.getAttribute('data-i'));
      if (pendingReview.ops[idx]) pendingReview.ops[idx]._checked = e.target.checked;
    });
  });
}

function renderSettingsTab(modal, opts = null) {
  const _pOn = typeof MKW_Personas !== 'undefined' ? MKW_Personas.isEnabled() : true;
  const _pOnBtn = modal.querySelector('#tr_persona_mode_on');
  const _pOffBtn = modal.querySelector('#tr_persona_mode_off');
  const _pBadge = modal.querySelector('#tr_persona_mode_badge');
  if (_pOnBtn) _pOnBtn.classList.toggle('sec', !_pOn);
  if (_pOffBtn) _pOffBtn.classList.toggle('sec', _pOn);
  if (_pBadge) {
    _pBadge.textContent = _pOn ? '幕后群像' : '冷静工具人';
    _pBadge.className = _pOn ? 'tr-pill ok' : 'tr-pill';
  }
  modal.querySelector('#tr_api_mode').value = cfg.apiMode;
  const jbTrimChk = modal.querySelector('#tr_jb_trim');
  if (jbTrimChk) jbTrimChk.checked = cfg.jbTrimRolls !== false;
  const customList = Array.isArray(cfg.llmPresets) ? cfg.llmPresets : [];
  const rawGlobalPid = cfg.activeLlmPresetId || '';
  const globalPresetId = rawGlobalPid === '__builtin_jb__' ? '' : rawGlobalPid;
  if (modal._editingPresetId === undefined) modal._editingPresetId = globalPresetId;
  const editPresetId = (modal._editingPresetId === '' || modal._editingPresetId === 'none' || modal._editingPresetId === '__st_main_preset__' || customList.some((p) => p.id === modal._editingPresetId))
    ? modal._editingPresetId
    : globalPresetId;
  modal._editingPresetId = editPresetId;

  const presetSel = modal.querySelector('#tr_jb_preset_sel');
  if (presetSel) {
    const opts = [
      `<option value="">${globalPresetId === '' ? '⭐ ' : '🛡️ '}脚本内置破限（ToolCall）${globalPresetId === '' ? ' [全局默认]' : ''}</option>`,
      `<option value="none">${globalPresetId === 'none' ? '⭐ ' : '🚫 '}不使用破限（纯直连）${globalPresetId === 'none' ? ' [全局默认]' : ''}</option>`,
      `<option value="__st_main_preset__">${globalPresetId === '__st_main_preset__' ? '⭐ ' : '🔗 '}使用酒馆当前主预设${globalPresetId === '__st_main_preset__' ? ' [全局默认]' : ''}</option>`,
      ...customList.map((p) => {
        const cnt = Array.isArray(p.entries) ? p.entries.filter((x) => !x.lockedCore && x.enabled !== false && String(x.content || '').trim()).length : 0;
        const isDef = p.id === globalPresetId;
        return `<option value="${esc(p.id)}">${isDef ? '⭐ ' : '📄 '}${esc(p.name || '未命名预设')}（${cnt}条）${isDef ? ' [全局默认]' : ''}</option>`;
      }),
    ];
    presetSel.innerHTML = opts.join('');
    presetSel.value = editPresetId;
  }
  const setPreDefBtn = modal.querySelector('#tr_jb_set_default');
  if (setPreDefBtn) {
    const isPreDef = editPresetId === globalPresetId;
    setPreDefBtn.textContent = isPreDef ? '✅ 全局默认' : '⭐ 设为全局默认';
    setPreDefBtn.disabled = isPreDef;
    setPreDefBtn.style.opacity = isPreDef ? '0.65' : '1';
  }
  const presetRegexChk = modal.querySelector('#tr_jb_preset_regex');
  if (presetRegexChk) presetRegexChk.checked = Boolean(cfg.applyStPromptRegex);
  const presetDelBtn = modal.querySelector('#tr_jb_preset_del');
  const editingCustomPreset = customList.find((p) => p.id === editPresetId) || null;
  if (presetDelBtn) presetDelBtn.style.display = editingCustomPreset ? '' : 'none';
  const presetMetaEl = modal.querySelector('#tr_jb_preset_meta');
  if (presetMetaEl) {
    const defBadge = editPresetId === globalPresetId ? '（当前全局默认）' : '（预览中，非全局默认）';
    if (!editPresetId) {
      presetMetaEl.textContent = `${defBadge} 自动注入脚本内置破限（自定义 API 走 display_stream 工具通道，酒馆预设自动降级纯文本）。`;
    } else if (editPresetId === 'none') {
      presetMetaEl.textContent = `${defBadge} 纯直连模式：不注入任何破限词，也不传 display_stream 工具。`;
    } else if (editPresetId === '__st_main_preset__') {
      const stMsgs = readSTMainPresetMessages();
      presetMetaEl.textContent = stMsgs.length > 0
        ? `${defBadge} 已读取酒馆当前主预设：共 ${stMsgs.length} 条有效提示词。`
        : '⚠️ 未检测到酒馆当前主预设的有效提示词（请确认酒馆 Chat Completion 预设已加载且含启用条目）。';
    } else if (editingCustomPreset) {
      const entries = normalizePresetEntries(editingCustomPreset);
      const coreIdx = entries.findIndex((e) => e.lockedCore);
      const preCnt = (coreIdx >= 0 ? entries.slice(0, coreIdx) : entries).filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim()).length;
      const sufCnt = (coreIdx >= 0 ? entries.slice(coreIdx + 1) : []).filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim()).length;
      presetMetaEl.textContent = `${defBadge} 「${editingCustomPreset.name}」：前置 ${preCnt} 条 / 后置 ${sufCnt} 条。`;
    }
  }
  const isProfile = cfg.apiMode === 'profile';
  modal.querySelector('#tr_custom_api_box').style.display = isProfile ? 'none' : 'flex';
  modal.querySelector('#tr_profile_api_box').style.display = isProfile ? 'flex' : 'none';

  if (!modal._editingEndpointId || !(cfg.endpoints || []).some((e) => e.id === modal._editingEndpointId)) {
    modal._editingEndpointId = cfg.activeEndpointId || cfg.endpoints?.[0]?.id || '';
  }
  const epSel = modal.querySelector('#tr_ep_sel');
  epSel.innerHTML = cfg.endpoints.map((e) => {
    const isDef = e.id === cfg.activeEndpointId;
    return `<option value="${esc(e.id)}">${isDef ? '⭐ ' : ''}${esc(e.name)}${isDef ? ' [全局默认]' : ''}</option>`;
  }).join('');
  epSel.value = modal._editingEndpointId;

  const ep = (cfg.endpoints || []).find((e) => e.id === modal._editingEndpointId) || getActiveEndpoint(cfg);
  const setDefBtn = modal.querySelector('#tr_ep_set_default');
  if (setDefBtn && ep) {
    const isEpDef = ep.id === cfg.activeEndpointId;
    setDefBtn.textContent = isEpDef ? '✅ 全局默认' : '⭐ 设为默认';
    setDefBtn.disabled = isEpDef;
    setDefBtn.style.opacity = isEpDef ? '0.65' : '1';
  }
  const _epEditableGuardSel = '#tr_ep_name[data-mkw-dirty], #tr_ep_url[data-mkw-dirty], #tr_ep_key[data-mkw-dirty], #tr_ep_model[data-mkw-dirty], #tr_ep_temp[data-mkw-dirty], #tr_ep_maxtok[data-mkw-dirty], #tr_ep_name:focus, #tr_ep_url:focus, #tr_ep_key:focus, #tr_ep_model:focus, #tr_ep_temp:focus, #tr_ep_maxtok:focus';
  const _epSwitched = Boolean(ep && modal._renderedEndpointId !== ep.id);
  if (ep && (opts?.forceFillEndpoint || _epSwitched || !modal.querySelector(_epEditableGuardSel))) {
    if (_epSwitched || opts?.forceFillEndpoint) {
      ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok'].forEach((sid) => {
        const inp = modal.querySelector(sid);
        if (inp?.dataset) delete inp.dataset.mkwDirty;
      });
    }
    modal.querySelector('#tr_ep_name').value = ep.name || '';
    modal.querySelector('#tr_ep_url').value = ep.baseUrl || '';
    modal.querySelector('#tr_ep_key').value = ep.apiKey || '';
    modal.querySelector('#tr_ep_model').value = ep.model || '';
    modal.querySelector('#tr_ep_temp').value = ep.temperature ?? 1;
    modal.querySelector('#tr_ep_maxtok').value = ep.maxTokens ?? 65536;
    const stEl = modal.querySelector('#tr_ep_stream');
    const stTempEl = modal.querySelector('#tr_ep_send_temp');
    if (stEl) stEl.checked = ep.stream !== false;
    if (stTempEl) stTempEl.checked = ep.sendTemperature !== false;
    modal.querySelector('#tr_ep_vision').checked = ep.supportsVision !== false;
    modal._renderedEndpointId = ep.id;
    const flt = modal.querySelector('#tr_ep_model_filter')?.value || '';
    renderModelPicker(modal, ep, flt);
  }

  const profSel = modal.querySelector('#tr_st_profile_sel');
  const profiles = listSTChatProfiles();
  if (profiles.length === 0) {
    profSel.innerHTML = '<option value="">未检测到 Chat Completion 连接预设</option>';
  } else {
    profSel.innerHTML = profiles.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.api)}${p.model ? ` / ${esc(p.model)}` : ''})</option>`).join('');
    profSel.value = cfg.stProfileId || profiles[0].id;
  }
  renderModuleRoutingCard(modal);
  renderCasualRoutingCard(modal);
  renderPersonaMemoryCard(modal);
}


function renderCasualRoutingCard(modal) {
  const enChk = modal.querySelector('#tr_casual_enabled');
  const fieldsBox = modal.querySelector('#tr_casual_fields');
  const apiSel = modal.querySelector('#tr_casual_api_sel');
  const modeSel = modal.querySelector('#tr_casual_mode_sel');
  const visChk = modal.querySelector('#tr_casual_vision');
  const statusBox = modal.querySelector('#tr_casual_status_box');
  const saveBtn = modal.querySelector('#tr_casual_save_btn');
  const sumEl = modal.querySelector('#tr_casual_summary');
  if (!enChk || !apiSel) return;
  if (!modal._casualDraft) {
    modal._casualDraft = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(cfg.casualChatRouting)
      : { enabled: false, api: '', routerMode: 'hybrid', supportsVision: true };
  }
  const draft = modal._casualDraft;
  const saved = typeof normalizeCasualChatRouting === 'function'
    ? normalizeCasualChatRouting(cfg.casualChatRouting)
    : { enabled: false, api: '', routerMode: 'hybrid', supportsVision: true };
  enChk.checked = Boolean(draft.enabled);
  if (fieldsBox) fieldsBox.style.display = draft.enabled ? 'flex' : 'none';

  const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const stProfs = typeof listSTChatProfiles === 'function' ? listSTChatProfiles() : [];
  const opts = [
    '<option value="">（未配置 · 全部兜底走各模块默认模型）</option>',
    ...eps.map((ep) => `<option value="ep:${esc(ep.id)}">☁️ ${esc(ep.name || ep.id)}${ep.model ? ` (${esc(ep.model)})` : ''}</option>`),
    ...stProfs.map((p) => `<option value="st:${esc(p.id)}">🏠 [酒馆] ${esc(p.name)}</option>`),
  ];
  apiSel.innerHTML = opts.join('');
  apiSel.value = opts.some((o) => o.includes(`value="${esc(draft.api || '')}"`)) ? (draft.api || '') : '';
  if (modeSel) modeSel.value = 'local';
  if (visChk) visChk.checked = draft.supportsVision !== false;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const resolved = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
  if (statusBox) {
    if (dirty) {
      statusBox.textContent = '⚠️ 有未保存改动：点击下方「保存闲聊配置」后才会在三个对话框生效。';
    } else if (!saved.enabled) {
      statusBox.textContent = '当前已关闭：统筹 / 策划 / 质检全部走各自模块配置的模型。';
    } else if (!resolved?.active) {
      statusBox.textContent = '总开关已开但未配置有效端点：当前全部自动兜底走各模块默认模型。';
    } else {
      statusBox.textContent = `✅ 已生效：三个对话框的纯闲聊将走「${resolved.apiLabel}」，工作指令继续走各模块推理模型。`;
    }
  }
  if (saveBtn) saveBtn.textContent = dirty ? '💾 保存闲聊配置 *' : '✅ 已保存生效';
  refreshMergedMemCasualSummary(modal);
}

function refreshMergedMemCasualSummary(modal) {
  if (!modal) return;
  const pmemSaved = {
    mode: cfg?.personaMemory?.mode === 'ai' ? 'ai' : 'local',
    cycleRounds: Math.max(5, Math.min(200, Math.round(Number(cfg?.personaMemory?.cycleRounds) || 50))),
  };
  const pmemDraft = modal._pmemDraft || pmemSaved;
  const pmemDirty = pmemDraft.mode !== pmemSaved.mode || pmemDraft.cycleRounds !== pmemSaved.cycleRounds;

  const casualSaved = typeof normalizeCasualChatRouting === 'function'
    ? normalizeCasualChatRouting(cfg.casualChatRouting)
    : { enabled: false, api: '', routerMode: 'hybrid', supportsVision: true };
  const casualDraft = modal._casualDraft || casualSaved;
  const casualDirty = JSON.stringify(casualDraft) !== JSON.stringify(casualSaved);

  const pmemSumEl = modal.querySelector('#tr_pmem_summary');
  if (pmemSumEl) {
    pmemSumEl.textContent = (pmemDirty || casualDirty)
      ? '🧠 全员长期记忆与闲聊分流 *'
      : '🧠 全员长期记忆与闲聊分流';
  }
  const casualSumEl = modal.querySelector('#tr_casual_summary');
  if (casualSumEl) {
    casualSumEl.textContent = casualDirty
      ? '💬 日常闲聊分流（未保存 *）'
      : '💬 日常闲聊统一 API 分流（三部门通用）';
  }
}

function renderPersonaMemoryCard(modal) {
  const modeSel = modal.querySelector('#tr_pmem_mode_sel');
  const cycleSel = modal.querySelector('#tr_pmem_cycle_sel');
  const statusBox = modal.querySelector('#tr_pmem_status_box');
  const saveBtn = modal.querySelector('#tr_pmem_save_btn');
  const sumEl = modal.querySelector('#tr_pmem_summary');
  const progBody = modal.querySelector('#tr_pmem_progress_body');
  if (!modeSel || !cycleSel) return;

  const saved = {
    mode: cfg?.personaMemory?.mode === 'ai' ? 'ai' : 'local',
    cycleRounds: Math.max(5, Math.min(200, Math.round(Number(cfg?.personaMemory?.cycleRounds) || 50))),
  };
  if (!modal._pmemDraft) modal._pmemDraft = { ...saved };
  const draft = modal._pmemDraft;
  modeSel.value = draft.mode;
  const _cycleOpts = Array.from(cycleSel.options || cycleSel.querySelectorAll?.('option') || []);
  if (!_cycleOpts.some((o) => Number(o.value ?? o.getAttribute?.('value')) === draft.cycleRounds)) {
    const opt = getTopWin().document.createElement('option');
    opt.value = String(draft.cycleRounds);
    opt.textContent = `满 ${draft.cycleRounds} 轮`;
    cycleSel.appendChild(opt);
  }
  cycleSel.value = String(draft.cycleRounds);

  const dirty = draft.mode !== saved.mode || draft.cycleRounds !== saved.cycleRounds;
  if (statusBox) {
    if (dirty) {
      statusBox.textContent = '⚠️ 有未保存改动：点击下方「保存个人记忆配置」后对全员统一生效。';
    } else if (saved.mode === 'ai') {
      const crRt = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
      const globalEp = typeof getActiveEndpoint === 'function' ? getActiveEndpoint(cfg) : null;
      const globalLbl = cfg?.apiMode === 'profile'
        ? '全局默认（酒馆连接预设）'
        : (globalEp ? `全局默认 · ${globalEp.name || globalEp.model || '自定义'}` : '全局默认模型');
      const apiLbl = crRt?.active ? `闲聊分流 · ${crRt.apiLabel}` : globalLbl;
      statusBox.textContent = `✅ AI 三层长期记忆已启用：每人跨角色卡累计满 ${saved.cycleRounds} 轮私聊自动封存为独立回忆卡 + 增量更新核心档案（先落盘再删原话），与下方日常闲聊共用线路，当前走「${apiLbl}」。`;
    } else {
      statusBox.textContent = `⚡ 脚本本地滚动模式（0 API 请求）：每人跨角色卡独立保留最近 ${saved.cycleRounds} 轮私聊原文。`;
    }
  }
  if (saveBtn) saveBtn.textContent = dirty ? '💾 保存个人记忆配置 *' : '✅ 已保存生效';
  refreshMergedMemCasualSummary(modal);

  if (typeof MKW_Personas !== 'undefined') {
    const allP = [
      ...(MKW_Personas.getDeptList('preset') || []),
      ...(MKW_Personas.getDeptList('chat') || []),
      ...(MKW_Personas.getDeptList('diag') || []),
    ];
    const targetSel = modal.querySelector('#tr_pmem_target_sel');
    if (targetSel && targetSel.getAttribute('data-inited') !== '1') {
      const prevVal = targetSel.value || 'all';
      targetSel.innerHTML = '<option value="all">👥 所有人（全员）</option>' + allP.map((p) => (
        `<option value="${esc(p.id)}">${esc(p.nickname || p.name)}（${esc(p.deptLabel)}）</option>`
      )).join('');
      targetSel.value = prevVal;
      targetSel.setAttribute('data-inited', '1');
    }
    if (progBody) {
    progBody.innerHTML = allP.map((p) => {
      const prog = typeof getPersonaMemProgressSync === 'function'
        ? getPersonaMemProgressSync(p.id)
        : { rawRounds: 0, episodeCount: 0, workHighlights: 0 };
      return `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 6px;border-radius:6px;background:var(--tr-bg);border:1px solid var(--tr-bd-soft,var(--tr-bd));"><span><strong>${esc(p.nickname || p.name)}</strong> <span class="tr-muted">(${esc(p.deptLabel)})</span></span><span class="tr-muted">未压 ${prog.rawRounds}/${saved.cycleRounds}轮 · ${prog.episodeCount}张回忆卡</span></div>`;
    }).join('');
    }
  }
}

function renderModuleRoutingCard(modal) {
  const modSel = modal.querySelector('#tr_rt_mod_sel');
  const apiSel = modal.querySelector('#tr_rt_api_sel');
  const preSel = modal.querySelector('#tr_rt_preset_sel');
  const noMemTip = modal.querySelector('#tr_rt_no_mem_tip');
  const memBox = modal.querySelector('#tr_rt_mem_box');
  const memModeSel = modal.querySelector('#tr_rt_mem_mode');
  const memRoundsSel = modal.querySelector('#tr_rt_mem_rounds');
  const memRoundsLbl = modal.querySelector('#tr_rt_mem_rounds_lbl');
  const memHint = modal.querySelector('#tr_rt_mem_hint');
  const ovBody = modal.querySelector('#tr_rt_overview_body');
  const saveBtn = modal.querySelector('#tr_rt_save_btn');
  const sumEl = modal.querySelector('#tr_routing_summary');
  if (!modSel || !apiSel || !preSel) return;

  if (!modal._routingDraft || typeof modal._routingDraft !== 'object') {
    modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  }
  const _rawModKey = modal._routingModKey || modSel.value || 'preset';
  const modKey = ['preset', 'card_mod', 'diag', 'taopi'].includes(_rawModKey) ? _rawModKey : 'preset';
  modal._routingModKey = modKey;
  modSel.value = modKey;

  const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const stProfs = typeof listSTChatProfiles === 'function' ? listSTChatProfiles() : [];
  const presets = Array.isArray(cfg.llmPresets) ? cfg.llmPresets : [];

  const apiOpts = [
    '<option value="">🔗 跟随全局默认</option>',
    ...eps.map((ep) => `<option value="ep:${esc(ep.id)}">☁️ ${esc(ep.name || ep.id)}${ep.model ? ` (${esc(ep.model)})` : ''}</option>`),
    ...stProfs.map((p) => `<option value="st:${esc(p.id)}">🏠 [酒馆] ${esc(p.name)}</option>`),
  ];
  apiSel.innerHTML = apiOpts.join('');

  const preOpts = [
    '<option value="">🔗 跟随全局默认</option>',
    '<option value="__builtin_jb__">🛡️ 脚本内置破限（ToolCall）</option>',
    '<option value="none">🚫 不使用破限（纯直连）</option>',
    '<option value="__st_main_preset__">📖 酒馆当前主预设</option>',
    ...presets.map((p) => `<option value="pre:${esc(p.id)}">🔓 ${esc(p.name || p.id)}</option>`),
  ];
  preSel.innerHTML = preOpts.join('');

  const draftSlot = modal._routingDraft[modKey] || { api: '', preset: '' };
  apiSel.value = apiOpts.some((o) => o.includes(`value="${esc(draftSlot.api || '')}"`)) ? (draftSlot.api || '') : '';
  preSel.value = preOpts.some((o) => o.includes(`value="${esc(draftSlot.preset || '')}"`)) ? (draftSlot.preset || '') : '';

  const hasMem = modKey === 'card_mod' || modKey === 'preset' || modKey === 'diag';
  if (noMemTip) {
    noMemTip.style.display = hasMem ? 'none' : 'block';
    noMemTip.textContent = '🎭 选角为单次匹配写入，不保留对话框工作记录，无记录处理项。';
  }
  if (memBox) memBox.style.display = hasMem ? 'flex' : 'none';
  if (hasMem) {
    const defRounds = 25;
    const mode = ['ai', 'local', 'disabled'].includes(draftSlot.memMode) ? draftSlot.memMode : 'disabled';
    const rounds = Number(draftSlot.keepRounds) || defRounds;
    if (memModeSel) memModeSel.value = mode;
    if (memRoundsSel) memRoundsSel.value = String([10, 15, 25, 40, 60].includes(rounds) ? rounds : defRounds);
    if (memRoundsLbl) memRoundsLbl.textContent = mode === 'disabled' ? '保留最近工作轮数' : (mode === 'local' ? '保留原文轮数' : '超过触发总结');
    if (memHint) {
      memHint.textContent = mode === 'disabled'
        ? `📌 仅作用于当前部门的对话框工作记录：仅截断不发总结请求，发包时独立保底最近 ${rounds} 轮工作记录，不会被日常闲聊挤出窗口。`
        : (mode === 'local'
          ? `📌 仅作用于当前部门的对话框工作记录：超过 ${rounds} 轮由脚本本地提取工作要点（0 请求），发包时独立保底最近工作记录。`
          : `📌 仅作用于当前部门的对话框工作记录：超过 ${rounds} 轮自动走当前部门配置的 API 静默归纳旧工作记录（仅适合连续长篇构思未落盘，日常推荐仅截断）。`);
    }
  }

  const previewCfg = { ...cfg, moduleRouting: modal._routingDraft };
  if (ovBody && typeof resolveModuleRoute === 'function') {
    ovBody.innerHTML = ['preset', 'card_mod', 'diag', 'taopi'].map((k) => {
      const r = resolveModuleRoute(previewCfg, k);
      const memStr = r.hasMemory
        ? (r.memMode === 'disabled' ? ` · 仅留${r.keepRounds}轮` : (r.memMode === 'local' ? ` · 本地提取(${r.keepRounds}轮)` : ` · AI总结(${r.keepRounds}轮)`))
        : ' · 无工作记录';
      return `<div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;${k === modKey ? 'color:var(--tr-acc,#db2777);font-weight:700;' : ''}"><span>${esc(r.moduleLabel)}</span><span class="tr-muted">${esc(r.apiLabel)} · ${esc(r.presetLabel)}${esc(memStr)}</span></div>`;
    }).join('');
  }

  const dirty = JSON.stringify(typeof normalizeModuleRouting === 'function' ? normalizeModuleRouting(modal._routingDraft) : modal._routingDraft)
    !== JSON.stringify(typeof normalizeModuleRouting === 'function' ? normalizeModuleRouting(cfg.moduleRouting) : (cfg.moduleRouting || {}));
  if (saveBtn) {
    saveBtn.textContent = dirty ? '💾 保存并应用 *' : '✅ 已保存应用';
    saveBtn.className = dirty ? 'tr-btn xs' : 'tr-btn xs ok';
  }
  if (sumEl) {
    sumEl.textContent = dirty
      ? '🎛️ 各部门路由与工作记录 *'
      : '🎛️ 各部门路由与工作记录';
  }
}

async function renderKnowledgeStatus(modal) {
  const urlInp = modal.querySelector('#tr_kb_cloud_url');
  if (urlInp && !urlInp.value) {
    urlInp.value = cfg.knowledge?.cloudManifestUrl || DEFAULT_ATLAS_MANIFEST_URL;
  }
  const live = getLiveAtlasStatus();
  const liveEl = modal.querySelector('#tr_atlas_live_status');
  if (liveEl) {
    liveEl.textContent = live.available
      ? `🟢 实时联动《同人图鉴 v${live.version || '?'}》：${live.stats?.chars ? `${live.stats.chars.toLocaleString()} 角色 / ${live.stats.works?.toLocaleString() || '?'} 部作品` : '接口就绪'}`
      : '⚪ 未检测到在线《同人图鉴》扩展，将优先使用下方云端缓存/导入库';
  }
  const kb = await getLocalKbSummary();
  const kbEl = modal.querySelector('#tr_local_kb_status');
  if (kbEl) {
    if (!kb.loaded) {
      kbEl.textContent = '⚪ 离线图鉴缓存：未下载（未装图鉴扩展时建议点击下方更新）';
    } else if (kb.lazy) {
      kbEl.textContent = live.available
        ? '☁️ 云端离线缓存：已就绪（按需加载）'
        : '🟢 已缓存离线图鉴库（按需加载 · 选角生成时自动唤醒）';
    } else if (kb.isCloud) {
      const verTxt = kb.version || String(kb.name || '').replace(/^《同人图鉴》云端库\s*/, '') || '云端版';
      const traitHint = kb.hasTraits ? ' · 含发色瞳色索引' : ' · ⚠️ 旧版索引，建议点下方更新以开启精准筛选';
      kbEl.textContent = live.available
        ? `☁️ 云端离线缓存：${verTxt}（${kb.count.toLocaleString()} 条${traitHint}）`
        : `🟢 已缓存云端图鉴库：${verTxt}（${kb.count.toLocaleString()} 条 · 更新于 ${kb.updatedAt}${traitHint}）`;
    } else {
      const cleanName = String(kb.name || '外部知识库').replace(/^《+|》+$/g, '');
      const traitHint = kb.hasTraits ? ' · 含发色瞳色索引' : ' · ⚠️ 缺外貌特征索引';
      kbEl.textContent = `🟢 手动导入知识库：《${cleanName}》（${kb.count.toLocaleString()} 条 · 导入于 ${kb.updatedAt}${traitHint}）`;
    }
  }
}

async function renderSnapshotList(modal) {
  const sel = modal.querySelector('#tr_snap_sel');
  const prevEl = modal.querySelector('#tr_snap_preview');
  const rbBtn = modal.querySelector('#tr_snap_rb_one');
  const delBtn = modal.querySelector('#tr_snap_del_one');
  const sumEl = modal.querySelector('#tr_snap_summary');
  const clearBtn = modal.querySelector('#tr_snap_clear_all');
  if (!sel) return;
  try {
    const allSnaps = await listRollbackSnapshots();
    const curKey = getSnapshotCardKey();
    const cardSnaps = curKey
      ? allSnaps.filter((s) => String(s?.cardKey || '') === curKey)
      : [];
    const snaps = cardSnaps.slice(0, 5);
    if (sumEl) {
      sumEl.textContent = `↩️ 世界书操作回滚快照（当前卡 ${snaps.length}/5 条）`;
    }
    if (clearBtn) clearBtn.disabled = cardSnaps.length === 0;
    if (rbBtn) rbBtn.disabled = snaps.length === 0;
    if (delBtn) delBtn.disabled = snaps.length === 0;
    if (snaps.length === 0) {
      sel.innerHTML = '<option value="">当前角色卡暂无回滚快照</option>';
      if (prevEl) prevEl.textContent = '修改或写入世界书前会自动保留最近 5 次快照。';
      return;
    }
    const prevId = sel.value;
    sel.innerHTML = snaps.map((s) => {
      const t = new Date(s.createdAt).toLocaleString();
      const shortSum = String(s.summary || '未命名改动').slice(0, 28);
      return `<option value="${esc(s.id)}">${esc(shortSum)} (${esc(t)})</option>`;
    }).join('');
    if (prevId && snaps.some((x) => x.id === prevId)) sel.value = prevId;

    const updatePreview = () => {
      const cur = snaps.find((x) => x.id === sel.value) || snaps[0];
      if (prevEl && cur) {
        const bookList = Object.keys(cur.deltas || cur.books || {}).join('、') || '无';
        prevEl.textContent = `摘要：${cur.summary || '-'} ｜ 涉及世界书：${bookList}`;
      }
    };
    updatePreview();
    sel.onchange = updatePreview;

    if (rbBtn) {
      rbBtn.onclick = async () => {
        const snap = snaps.find((x) => x.id === sel.value);
        if (!snap) return;
        rbBtn.disabled = true;
        try {
          const parts = [];
          if (((snap.deltas && Object.keys(snap.deltas).length > 0) || (snap.books && Object.keys(snap.books).length > 0))) {
            const restored = await rollbackSnapshot(snap);
            if (restored.length > 0) parts.push(`世界书(${restored.join('、')})`);
          }
          if (snap.cardSnapshot) {
            await restoreCharacterFromSnapshot(snap.cardSnapshot);
            parts.push(`角色卡(${snap.cardSnapshot.name || '当前卡'})`);
          }
          wbEntriesCache.clear();
          showToast(`↩️ 已回滚：${parts.join(' + ') || '完成'}（原快照已保留，可手动删除）`);
          renderExpertCardPicker(modal);
          renderSnapshotList(modal);
          scanAllWorldbooks(modal, false);
        } catch (err) {
          showToast(`回滚失败：${err.message || err}`, true);
        } finally {
          rbBtn.disabled = false;
        }
      };
    }
    if (delBtn) {
      delBtn.onclick = () => {
        const snap = snaps.find((x) => x.id === sel.value);
        if (!snap) return;
        const shortSum = String(snap.summary || '该快照').slice(0, 60);
        const doDelete = async () => {
          delBtn.disabled = true;
          try {
            await deleteRollbackSnapshot(snap.id);
            showToast('🗑 已删除该回滚快照');
            renderSnapshotList(modal);
          } catch (err) {
            showToast(`删除快照失败：${err?.message || err}`, true);
            delBtn.disabled = false;
          }
        };
        if (typeof modal._openLlmDelConfirm === 'function') {
          modal._openLlmDelConfirm(
            '确认删除回滚快照',
            `确定要删除快照 <b>「${esc(shortSum)}」</b> 吗？删除后将无法通过此快照回滚，此操作不可撤销。`,
            doDelete
          );
        } else {
          doDelete();
        }
      };
    }
  } catch {
    sel.innerHTML = '<option value="">快照读取失败</option>';
  }
}

async function renderOriginBackupsList(modal) {
  const box = modal.querySelector('#tr_origin_list');
  const sumEl = modal.querySelector('#tr_origin_summary');
  const statusEl = modal.querySelector('#tr_origin_card_status');
  if (!box) return;
  try {
    const curInfo = inspectCurrentCharacterCard();
    const curAvatar = curInfo.available ? (curInfo.avatar || curInfo.name) : '';
    const allMetas = typeof listOriginBackupsMeta === 'function' ? await listOriginBackupsMeta() : await listOriginBackups();
    const matchedMetas = curInfo.available
      ? allMetas.filter((x) => x.charAvatar === curAvatar || (curInfo.name && x.charName === curInfo.name))
      : [];
    const list = (typeof getOriginBackupById === 'function')
      ? (await Promise.all(matchedMetas.map((m) => getOriginBackupById(m.id)))).filter(Boolean)
      : matchedMetas;

    if (statusEl) {
      if (!curInfo.available) {
        statusEl.textContent = '⚪ 当前未打开角色卡';
      } else {
        statusEl.textContent = list.length > 0
          ? `🟢 《${curInfo.name}》已封存原始元文件`
          : `🟡 《${curInfo.name}》尚未封存，可点右侧「封存本卡」`;
      }
    }
    const sealNowBtn = modal.querySelector('#tr_origin_seal_now');
    if (sealNowBtn) {
      sealNowBtn.textContent = list.length > 0 ? '🔄 更新封存' : '📦 封存本卡';
    }
    if (sumEl) {
      if (!curInfo.available) sumEl.textContent = '🗄️ 当前角色卡原始元文件备份（未选卡）';
      else sumEl.textContent = list.length > 0 ? `🗄️ 当前角色卡原始元文件备份（已封存）` : `🗄️ 当前角色卡原始元文件备份（尚未封存）`;
    }
    if (!curInfo.available) {
      box.innerHTML = '<div class="tr-muted">请先在酒馆中打开一张角色卡，再查看或还原该卡的原始元文件。</div>';
      return;
    }
    if (list.length === 0) {
      box.innerHTML = `<div class="tr-muted">当前角色卡《${esc(curInfo.name)}》暂无原始元文件，点击上方「📦 封存本卡」即可保存。</div>`;
      return;
    }
    box.innerHTML = list.map((rec) => {
      const timeStr = new Date(rec.createdAt).toLocaleString();
      const bookNames = Object.keys(rec.books || {});
      const chatInfo = rec.chatBackup?.cloned
        ? `已封存原生聊天副本《${rec.chatBackup.backupChatName}》（${rec.chatBackup.messageCount}楼，约${((rec.chatBackup.approxBytes || 0) / 1048576).toFixed(2)}MB）`
        : `未含聊天副本（${rec.chatBackup?.reason || '无'}）`;
      return `
        <div class="tr-origin-item">
          <div class="tr-row">
            <strong style="font-size:12.5px;">📦 ${esc(rec.charName || rec.charAvatar)}</strong>
            <span class="tr-muted">${esc(timeStr)}</span>
          </div>
          <div style="font-size:12px;">备注：${esc(rec.note || '无')}</div>
          <div class="tr-muted" style="font-size:11px;">世界书：${esc(bookNames.join('、') || '无')}</div>
          <div class="tr-muted" style="font-size:11px;">聊天记录：${esc(chatInfo)}</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;margin-top:2px;">
            <button type="button" class="tr-btn xs ok tr-orig-update-btn" data-oid="${esc(rec.id)}">🔄 更新封存</button>
            <button type="button" class="tr-btn xs sec tr-orig-note-btn" data-oid="${esc(rec.id)}">✏️ 改备注</button>
            <button type="button" class="tr-btn xs sec tr-orig-export-btn" data-oid="${esc(rec.id)}">📤 导出</button>
            <button type="button" class="tr-btn xs warn tr-orig-restore-btn" data-oid="${esc(rec.id)}">↩️ 还原原版</button>
            <button type="button" class="tr-btn xs danger tr-orig-del-btn" data-oid="${esc(rec.id)}">🗑 删除</button>
          </div>
        </div>`;
    }).join('');

    box.querySelectorAll('.tr-orig-note-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        modal._openInAppPrompt(
          '✏️ 修改元文件备注',
          rec.note || '',
          '输入备注（可留空）',
          async (nextNote) => {
            await updateOriginBackupNote(oid, nextNote);
            renderOriginBackupsList(modal);
            showToast('✅ 已更新元文件备注');
          },
        );
      });
    });

    box.querySelectorAll('.tr-orig-export-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        const blob = new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = getTopWin().document.createElement('a');
        a.href = url;
        a.download = `元文件_${String(rec.charName || 'card').replace(/[\\/:*?"<>|]/g, '_')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('📤 已导出原始元文件 JSON');
      });
    });

    box.querySelectorAll('.tr-orig-restore-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        btn.disabled = true;
        btn.textContent = '还原中...';
        try {
          const restored = [];
          if (rec.cardSnapshot) {
            await restoreCharacterFromSnapshot(rec.cardSnapshot);
            restored.push(`角色卡(${rec.charName})`);
          }
          if (rec.books && Object.keys(rec.books).length > 0) {
            const bks = await restoreBooksFromPlainMap(rec.books);
            if (bks.length > 0) restored.push(`世界书(${bks.join('、')})`);
          }
          if (rec.chatBackup?.cloned) {
            try {
              const cRes = await restoreSealedChatBackup(rec.chatBackup, rec.charName, rec.charAvatar);
              if (cRes.restored) restored.push(`原聊天(${cRes.originalChatName})`);
            } catch (ce) {
              showToast(`⚠️ 角色卡与世界书已还原，但聊天副本恢复失败：${ce?.message || ce}`, true);
            }
          }
          wbEntriesCache.clear();
          refreshAllViews();
          showToast(`↩️ 已还原至原始元文件：${restored.join(' + ')}`);
        } catch (err) {
          showToast(`还原失败：${err?.message || err}`, true);
        } finally {
          btn.disabled = false;
          btn.textContent = '↩️ 还原原版';
        }
      });
    });

    // 手动更新封存：确认后自动删除旧档并封存最新状态
    box.querySelectorAll('.tr-orig-update-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const target = list.find((x) => x.id === oid);
        if (target && typeof modal._performOriginSealOrUpdate === 'function') {
          await modal._performOriginSealOrUpdate(btn, target);
        }
      });
    });

    // 删除原始元文件：必须 2 次确认并着重提醒（这是未改过的一手原版）
    box.querySelectorAll('.tr-orig-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const target = list.find((x) => x.id === oid);
        const cname = target?.charName || target?.charAvatar || '该角色卡';
        modal._openLlmDelConfirm(
          '⚠️ 高危确认：删除原始元文件',
          `你正在删除<strong>《${esc(cname)}》</strong>的【原始元文件】（未修改过的一手初始原版）！<br/><span class="tr-muted">删除后将无法一键还原回最初未改状态，确定要永久删除吗？</span>`,
          async () => {
            await deleteOriginBackup(oid);
            renderOriginBackupsList(modal);
            showToast(`🗑 已删除《${cname}》的原始元文件`);
          },
        );
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="tr-muted">读取元文件失败：${esc(err?.message || err)}</div>`;
  }
}


/* =========================================================================
 * 破限结构 · ToolCall 输出通道注入层（v0.7.15-jb1 / C 方案）
 * 7 条原样内嵌，运行时做宏替换；display_stream 工具参数即显示流
 * ========================================================================= */
function jbBuildMessages(flow, moduleKey = '') {
  const modKey = moduleKey || (flow === 'taopi' ? 'taopi' : 'card_mod');
  const modRoute = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, modKey) : { apiMode: cfg.apiMode, presetId: '__builtin_jb__', useBuiltinToolSink: true };
  const customSplit = typeof buildModulePresetSplit === 'function'
    ? buildModulePresetSplit(cfg, modKey)
    : getEffectivePresetSplit();
  const prefix = Array.isArray(customSplit?.prefix) ? [...customSplit.prefix] : [];
  const suffix = Array.isArray(customSplit?.suffix) ? [...customSplit.suffix] : [];
  const toolChannel = Boolean(customSplit?.useToolSink) && modRoute.apiMode !== 'profile';
  const channel = toolChannel ? 'tool' : 'text';
  if (Boolean(customSplit?.useToolSink) && typeof jbBridge === 'function') {
    suffix.push({ role: 'user', content: jbBridge(flow, channel) });
  }
  return { prefix, suffix, toolChannel };
}
function getActiveLlmPreset() {
  if (!cfg.activeLlmPresetId || !Array.isArray(cfg.llmPresets)) return null;
  return cfg.llmPresets.find((p) => p && p.id === cfg.activeLlmPresetId) || null;
}

const CORE_ANCHOR_ID = '__moka_core_anchor__';

function createCoreAnchorEntry() {
  return {
    id: CORE_ANCHOR_ID,
    name: '幕后工坊 · 当前模式核心规则与上下文（内置锚点）',
    role: 'system',
    content: '',
    enabled: true,
    lockedCore: true,
  };
}

function normalizePresetEntries(preset) {
  if (!preset || typeof preset !== 'object') return [];
  if (!Array.isArray(preset.entries)) {
    const oldMsgs = Array.isArray(preset.messages) ? preset.messages : [];
    preset.entries = oldMsgs.map((m, i) => ({
      id: `ent_m_${i}_${Math.random().toString(36).slice(2, 5)}`,
      name: m.name || `条目 ${i + 1}`,
      role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'system',
      content: String(m.content || ''),
      enabled: m.enabled !== false,
    }));
  }
  if (!preset.entries.some((e) => e && (e.lockedCore || e.id === CORE_ANCHOR_ID))) {
    preset.entries.push(createCoreAnchorEntry());
  } else {
    preset.entries.forEach((e) => {
      if (e && e.id === CORE_ANCHOR_ID) {
        e.lockedCore = true;
        e.enabled = true;
      }
    });
  }
  return preset.entries;
}

function parseImportedLlmPreset(fileName, rawText) {
  const baseName = String(fileName || '导入预设').replace(/\.json$/i, '').trim() || '导入预设';
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('文件内容为空');

  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    throw new Error('仅支持导入合法的 JSON 预设文件');
  }

  const id = `llmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  let presetName = baseName;
  let rawEntries = [];

  if (obj && !Array.isArray(obj) && typeof obj === 'object') {
    if (Array.isArray(obj.entries)) {
      presetName = String(obj.name || baseName).trim();
      rawEntries = obj.entries;
    } else if (Array.isArray(obj.messages)) {
      presetName = String(obj.name || baseName).trim();
      rawEntries = obj.messages;
    } else if (Array.isArray(obj.prompts)) {
      presetName = String(obj.name || baseName).trim();
      const enabledIds = new Set();
      if (Array.isArray(obj.prompt_order)) {
        const orderObj = obj.prompt_order.find((x) => Array.isArray(x?.order)) || obj.prompt_order[0];
        if (orderObj && Array.isArray(orderObj.order)) {
          for (const item of orderObj.order) {
            if (item && item.enabled !== false && item.identifier) enabledIds.add(item.identifier);
          }
        }
      }
      rawEntries = obj.prompts
        .filter((p) => p && !p.marker && typeof p.content === 'string')
        .map((p) => ({
          id: p.identifier || undefined,
          name: p.name || p.identifier || 'ST条目',
          role: p.role || 'system',
          content: p.content,
          enabled: enabledIds.size > 0 && p.identifier ? enabledIds.has(p.identifier) : (p.enabled !== false),
        }));
    } else {
      const topKeys = Object.keys(obj);
      for (const k of topKeys) {
        if (obj[k] && typeof obj[k] === 'object' && Array.isArray(obj[k].entries)) {
          presetName = String(k || baseName).trim();
          rawEntries = obj[k].entries;
          break;
        }
      }
    }
  } else if (Array.isArray(obj)) {
    rawEntries = obj;
  }

  const entries = rawEntries
    .filter((m) => m && typeof m === 'object' && (m.lockedCore || m.id === CORE_ANCHOR_ID || typeof m.content === 'string'))
    .map((m, i) => {
      if (m.lockedCore || m.id === CORE_ANCHOR_ID) return createCoreAnchorEntry();
      return {
        id: String(m.id || `ent_${Date.now().toString(36)}_${i}`),
        name: String(m.name || `条目 ${i + 1}`).trim(),
        role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'system',
        content: String(m.content || ''),
        enabled: m.enabled !== false,
      };
    });

  if (!entries.some((e) => e.lockedCore)) {
    entries.push(createCoreAnchorEntry());
  }

  return {
    id,
    name: presetName,
    sourceFormat: 'entries_json',
    createdAt: Date.now(),
    entries,
  };
}

function readSTMainPresetMessages() {
  const ctx = getSTContext();
  const topWin = getTopWin();
  const oai = ctx?.chatCompletionSettings || topWin?.oai_settings || null;
  const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
  if (prompts.length === 0) return [];

  const promptMap = new Map();
  prompts.forEach((p) => {
    if (p && p.identifier) promptMap.set(p.identifier, p);
  });

  const ordered = [];
  if (Array.isArray(oai.prompt_order) && oai.prompt_order.length > 0) {
    const orderEntry = oai.prompt_order.find((x) => Number(x?.character_id) === 100001 && Array.isArray(x?.order))
      || oai.prompt_order.find((x) => Array.isArray(x?.order));
    if (orderEntry) {
      for (const item of orderEntry.order) {
        if (!item || item.enabled === false) continue;
        const p = promptMap.get(item.identifier);
        if (!p || p.marker || typeof p.content !== 'string' || !p.content.trim()) continue;
        ordered.push({
          role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
          content: p.content,
        });
      }
      if (ordered.length > 0) return ordered;
    }
  }

  return prompts
    .filter((p) => p && !p.marker && p.enabled !== false && typeof p.content === 'string' && p.content.trim())
    .map((p) => ({
      role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
      content: p.content,
    }));
}

function getEffectivePresetSplit() {
  if (cfg.activeLlmPresetId === '__st_main_preset__') {
    const msgs = readSTMainPresetMessages().map((m) => ({
      role: m.role,
      content: cfg.applyStPromptRegex ? applySTPromptRegexes(m.content) : m.content,
    }));
    return { prefix: msgs, suffix: [] };
  }
  const cur = getActiveLlmPreset();
  if (!cur) return { prefix: [], suffix: [] };
  const entries = normalizePresetEntries(cur);
  const coreIdx = entries.findIndex((e) => e.lockedCore);
  const toMsg = (e) => ({
    role: ['system', 'user', 'assistant'].includes(e.role) ? e.role : 'system',
    content: cfg.applyStPromptRegex ? applySTPromptRegexes(e.content) : e.content,
  });
  const before = (coreIdx >= 0 ? entries.slice(0, coreIdx) : entries)
    .filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim())
    .map(toMsg);
  const after = (coreIdx >= 0 ? entries.slice(coreIdx + 1) : [])
    .filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim())
    .map(toMsg);
  return { prefix: before, suffix: after };
}

function buildModeConfirmAnchor(isExpert, isCardMod) {
  if (isExpert) {
    return [
      { role: 'user', content: '以上角色卡改造规则、安全隔离红线与输出协议你确认了吗？' },
      { role: 'assistant', content: '已确认：1) 世界书与角色卡文本字段按需求自由修改；2) 已有局部/全局正则与脚本严格只读不改不删，扩展功能或给状态栏加新分类时采用新建独立正则/外挂补充面板或导出 .json；3) 纯讨论不出 JSON，确认动手时再输出合法补丁并在末尾附改动总结。' },
    ];
  }
  if (isCardMod) {
    return [
      { role: 'user', content: '以上普通自改规则与只改世界书/文字的红线你确认了吗？' },
      { role: 'assistant', content: '已确认：1) 仅修改世界书与纯文字设定，绝不触碰变量、状态栏、正则或脚本代码；2) 严格按偏好输出合法 JSON 补丁与末尾总结。' },
    ];
  }
  return [
    { role: 'user', content: '以上套皮匹配规则与同卡防撞脸铁律你确认了吗？' },
    { role: 'assistant', content: '已确认：1) 完整遍历已勾选世界书角色，默认不给 {{user}} 套皮；2) 严禁同卡撞脸，无匹配按模板三建档并说明原因；3) 严格输出合法 JSON 补丁与末尾总结。' },
  ];
}

function applySTPromptRegexes(text) {
  let out = String(text || '');
  if (!out) return out;
  const ctx = getSTContext();
  const globalRx = Array.isArray(ctx?.extensionSettings?.regex) ? ctx.extensionSettings.regex : [];
  const ch = Array.isArray(ctx?.characters) ? ctx.characters[ctx.characterId] : null;
  const charRx = Array.isArray(ch?.data?.extensions?.regex_scripts) ? ch.data.extensions.regex_scripts : [];
  const allRx = [...globalRx, ...charRx];

  for (const r of allRx) {
    if (!r || r.disabled || r.markdownOnly || !r.findRegex) continue;
    const pl = Array.isArray(r.placement) ? r.placement.map(Number) : [];
    const isPromptTarget = Boolean(r.promptOnly) || pl.includes(5) || pl.includes(1);
    if (!isPromptTarget) continue;
    try {
      const s = String(r.findRegex).trim();
      const m = s.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
      const re = m ? new RegExp(m[1], m[2]) : new RegExp(s, 'g');
      out = out.replace(re, String(r.replaceString ?? ''));
    } catch {}
  }
  return out;
}

function formatAssistantReplyHtml(rawContent, ops = []) {
  const resClean = typeof cleanAssistantDisplayText === 'function'
    ? cleanAssistantDisplayText(
        rawContent,
        (obj) => Boolean(obj && (Array.isArray(obj.operations) || Array.isArray(obj.cardOperations) || Array.isArray(obj.globalOperations) || Array.isArray(obj.exportFiles)))
      )
    : { text: String(rawContent || '').trim(), jsonBlocks: [] };
  const cleanText = resClean.text;
  const jsonBlocks = resClean.jsonBlocks;

  let html = '';
  if (cleanText) {
    html += `<div class="tr-msg-body">${typeof renderWorkReplyMarkdown === 'function' ? renderWorkReplyMarkdown(cleanText, esc) : esc(cleanText)}</div>`;
  } else {
    const previewLines = ops.slice(0, 12).map((o) => {
      if (o.target) return `• [角色卡:${o.target}] ${o.scriptName || o.name || o.field || ''} (${o.action || 'patch'})`;
      return `• [${o.action || 'create'}] 《${o.book || ''}》 ${o.comment || `uid:${o.uid ?? '新'}`}`;
    });
    if (ops.length > 12) previewLines.push(`• ...共 ${ops.length} 条改动`);
    html += `<div class="tr-msg-body">已生成 ${ops.length} 条世界书/角色卡改动补丁：\n${esc(previewLines.join('\n'))}</div>`;
  }

  const previewSnippet = extractHtmlPreviewFromOps(ops);
  if (previewSnippet) {
    const srcDocHtml = buildSandboxPreviewDoc(previewSnippet);
    html += `<details class="tr-preview-fold"><summary>👁️ 展开状态栏/美化实时沙盒预览（模拟渲染）</summary><div class="tr-sandbox-slot" data-srcdoc="${esc(srcDocHtml)}"></div></details>`;
  }

  if (jsonBlocks.length > 0) {
    html += `<details class="tr-json-fold"><summary>📦 展开原始 JSON 补丁（共 ${ops.length} 条改动）</summary><pre class="tr-pre" style="margin-top:6px;">${esc(jsonBlocks.join('\n\n'))}</pre></details>`;
  }
  return html;
}


function extractHtmlPreviewFromOps(ops = []) {
  const htmlRe = /<(div|style|table|details|section|header|main|article|svg|span|p)\b/i;
  for (const op of (ops || [])) {
    if (!op) continue;
    if ((op.target === 'regex' || op.target === 'global_regex') && typeof op.replaceString === 'string' && htmlRe.test(op.replaceString)) {
      return op.replaceString;
    }
    if (typeof op.content === 'string' && htmlRe.test(op.content)) {
      return op.content;
    }
    if (Array.isArray(op.patches)) {
      for (const p of op.patches) {
        if (typeof p?.replace === 'string' && htmlRe.test(p.replace)) {
          return p.replace;
        }
      }
    }
  }
  return '';
}

function buildSandboxPreviewDoc(rawHtml) {
  let sample = String(rawHtml || '');
  sample = sample.replace(/\{\{\s*getvar::([^:}]+)\s*\}\}/gi, (_, k) => `[${k.trim()}]`);
  sample = sample.replace(/\{\{\s*user\s*\}\}/gi, '主角');
  sample = sample.replace(/\{\{\s*char\s*\}\}/gi, '角色');
  sample = sample.replace(/\$1/g, '“今晚的雪下得真大，先找家茶馆坐会儿吧。”');
  sample = sample.replace(/\$(\d+)/g, (_, n) => `[示例内容${n}]`);
  const dark = resolveDarkTheme();
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;padding:8px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;font-size:13px;background:${dark ? '#141824' : '#f7f8fa'};color:${dark ? '#f3f4f8' : '#141824'};word-break:break-word;transition:background .15s,color .15s;}
    body.light{background:#f7f8fa;color:#141824;}
    body.dark{background:#141824;color:#f3f4f8;}
    *{box-sizing:border-box;max-width:100%;}
    .mk-pv-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding-bottom:6px;border-bottom:1px dashed rgba(128,128,128,.35);font-size:11px;opacity:.85;}
    .mk-pv-btn{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:2px 8px;font-size:11px;cursor:pointer;}
    .mk-pv-user{text-align:right;margin-bottom:8px;font-size:12px;opacity:.8;}
    .mk-pv-user span{display:inline-block;padding:6px 10px;border-radius:12px;background:rgba(40,84,70,.16);}
  </style></head><body class="${dark ? 'dark' : 'light'}">
    <div class="mk-pv-bar"><span>🧪 独立隔离沙盒预览（尚未写入酒馆）</span><button class="mk-pv-btn" onclick="document.body.className=document.body.className==='dark'?'light':'dark'">🌓 切深/浅底</button></div>
    <div class="mk-pv-user"><span>玩家示例：今天天气不错，状态栏和气泡正常吗？</span></div>
    <div class="mes_text">${sample}</div>
  </body></html>`;
}

async function compressImageToDataUrl(file, maxSide = 1280) {
  const topDoc = getTopWin().document;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const w = img.naturalWidth || img.width || maxSide;
    const h = img.naturalHeight || img.height || maxSide;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = topDoc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function updateWbBudgetBadge(modal) {
  const badge = modal?.querySelector?.('#tr_wb_budget_badge');
  const estFn = typeof estimateAttachmentTokens === 'function'
    ? estimateAttachmentTokens
    : (t) => Math.ceil(String(t || '').length / 3);
  const imgTokUnit = 1000;
  const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
  const curCardKey = activeChatCardKey || getChatSessionCardKey();

  // 1. 基础提示词 + 压缩备忘估算
  const baseTokens = 2500 + estFn(chatSummary);

  // 2. 角色卡与已勾选世界书上下文估算（基于同步缓存，不阻塞 UI）
  let ctxTokens = 0;
  try {
    if (cfg?.context?.includeCharCard !== false && typeof getCurrentCharInfo === 'function') {
      const ch = getCurrentCharInfo()?.char;
      if (ch) {
        const chData = ch.data || ch;
        ctxTokens += estFn([
          chData.description,
          chData.personality,
          chData.scenario,
          chData.first_mes,
          chData.system_prompt,
        ].filter(Boolean).join('\n'));
      }
    }
    if (cfg?.context?.includeSourceBooks !== false) {
      const wbSelMap = cfg?.context?.worldbookSelections && typeof cfg.context.worldbookSelections === 'object'
        ? cfg.context.worldbookSelections
        : null;
      const selBooks = wbSelMap
        ? Object.keys(wbSelMap).filter((k) => wbSelMap[k] && (wbSelMap[k].all || (Array.isArray(wbSelMap[k].uids) && wbSelMap[k].uids.length > 0)))
        : (Array.isArray(cfg?.selectedBooks) ? cfg.selectedBooks : []);
      const legacyUids = cfg?.selectedEntryUids && typeof cfg.selectedEntryUids === 'object' ? cfg.selectedEntryUids : {};
      for (const bName of selBooks) {
        const entries = wbEntriesCache.get(bName);
        if (!Array.isArray(entries)) continue;
        const rule = wbSelMap ? wbSelMap[bName] : null;
        const pickedUids = rule
          ? (rule.all ? null : new Set((Array.isArray(rule.uids) ? rule.uids : []).map(String)))
          : (Array.isArray(legacyUids[bName]) && legacyUids[bName].length > 0 ? new Set(legacyUids[bName].map(String)) : null);
        for (const en of entries) {
          if (!en) continue;
          if (!pickedUids && en.disable === true) continue;
          if (pickedUids && !pickedUids.has(String(en.uid ?? en.id ?? ''))) continue;
          ctxTokens += estFn(en.content || '') + estFn(en.comment || en.name || '');
        }
      }
    }
  } catch {}

  // 3. 可见历史（按 computeVisibleMessageFlags 过滤）+ 自动保活 4 图滑动窗口
  const visFlags = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function')
    ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curCardKey)
    : chatHistory.map(() => true);
  let histTokens = 0;
  let retainedImgCount = 0;
  const pendingImgCount = pendingAttachments.filter((a) => a && a.kind === 'image' && a.dataUrl).length;
  retainedImgCount += pendingImgCount;

  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (!visFlags[i]) continue;
    const m = chatHistory[i];
    if (!m || m.isError || m.archivedInSummary || m.isMemNotice || m.role === 'notice') continue;
    histTokens += estFn(m.content || '');
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    for (let j = atts.length - 1; j >= 0; j--) {
      const a = atts[j];
      if (!a || a.muted) continue;
      if (a.kind === 'text' && a.text) {
        histTokens += Number(a.tokens) || estFn(a.text);
      } else if (a.kind === 'image' && a.dataUrl) {
        if (a.forceWake || retainedImgCount < imgWindowCap) {
          retainedImgCount++;
        }
      }
    }
  }

  // 4. 待发送输入框与待发文本附件
  let pendingTokens = estFn(modal?.querySelector?.('#tr_user_input')?.value || '');
  for (const a of pendingAttachments) {
    if (!a) continue;
    if (a.kind === 'text' && a.text) {
      pendingTokens += Number(a.tokens) || estFn(a.text);
    }
  }
  const imgTokens = retainedImgCount * imgTokUnit;
  const total = baseTokens + ctxTokens + histTokens + pendingTokens + imgTokens;

  if (badge) {
    const label = total >= 10000
      ? `约 ${(total / 10000).toFixed(1)}万 tok`
      : (total >= 1000 ? `约 ${(total / 1000).toFixed(1)}K tok` : `约 ${total} tok`);
    badge.textContent = label;
    if (total > 800000) {
      badge.style.color = '#dc2626';
      badge.style.borderColor = 'rgba(220,38,38,0.5)';
    } else if (total >= 350000) {
      badge.style.color = '#d97706';
      badge.style.borderColor = 'rgba(217,119,6,0.45)';
    } else {
      badge.style.color = 'var(--tr-muted)';
      badge.style.borderColor = 'var(--tr-bd)';
    }
  }
  return { total, baseTokens, ctxTokens, histTokens, pendingTokens, imgTokens, retainedImgCount };
}

function renderAttachmentBar(modal) {
  const bar = modal.querySelector('#tr_att_bar');
  if (!bar) return;
  if (pendingAttachments.length === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    updateWbBudgetBadge(modal);
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = pendingAttachments.map((a, i) => {
    const shortName = a.name.length > 14 ? `${a.name.slice(0, 12)}…` : a.name;
    if (a.kind === 'image' && isSafeImgSrc(a.dataUrl)) {
      return `
        <span title="${esc(a.name)} (${esc(a.kbStr)})" style="position:relative;display:inline-flex;align-items:center;width:36px;height:36px;border-radius:7px;border:1px solid var(--tr-bd);overflow:visible;background:var(--tr-bg);flex-shrink:0;">
          <img src="${esc(a.dataUrl)}" alt="${esc(a.name)}" style="width:34px;height:34px;object-fit:cover;border-radius:6px;display:block;" />
          <button type="button" data-rm-att="${i}" title="移除图片" style="position:absolute;top:-5px;right:-5px;width:16px;height:16px;border-radius:50%;border:none;background:#e11d48;color:#fff;font-size:10px;line-height:16px;text-align:center;cursor:pointer;padding:0;font-weight:700;">✕</button>
        </span>`;
    }
    return `
      <span title="${esc(a.name)} (${esc(a.kbStr)})" style="display:inline-flex;align-items:center;gap:4px;padding:3px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;max-width:155px;">
        <span>📄</span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(shortName)}</span>
        <button type="button" data-rm-att="${i}" title="移除附件" style="border:none;background:none;color:#e11d48;cursor:pointer;padding:0 2px;font-weight:700;font-size:11px;flex-shrink:0;">✕</button>
      </span>`;
  }).join('');
  bar.querySelectorAll('[data-rm-att]').forEach((b) => {
    b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-rm-att'));
      pendingAttachments.splice(idx, 1);
      renderAttachmentBar(modal);
    });
  });
  updateWbBudgetBadge(modal);
}

// =========================================================================
// TAB 1: 选角（同人套皮）三步向导
// =========================================================================
async function renderTaopiTab(modal) {
  const statusBox = modal.querySelector('#tr_tp_status_box');
  const createBtn = modal.querySelector('#tr_tp_create_book_btn');
  const genBtn = modal.querySelector('#tr_tp_gen_btn');
  const tpApiBadge = modal.querySelector('#tr_tp_api_badge');
  if (!statusBox) return;

  if (tpApiBadge) {
    const ep = getActiveEndpoint(cfg);
    if (cfg.apiMode === 'profile') {
      tpApiBadge.textContent = cfg.stProfileId ? 'API: 酒馆预设已连' : 'API: 未选酒馆预设';
      tpApiBadge.className = cfg.stProfileId ? 'tr-pill ok' : 'tr-pill warn';
    } else if (ep && ep.baseUrl && ep.model) {
      tpApiBadge.textContent = `API: ${ep.name || ep.model}`;
      tpApiBadge.className = 'tr-pill ok';
    } else {
      tpApiBadge.textContent = 'API: 请先到「运维」配置';
      tpApiBadge.className = 'tr-pill warn';
    }
  }

  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const allBooks = await listWorldbookNames().catch(() => []);

  if (!char) {
    statusBox.innerHTML = '<div style="padding:8px 10px;border-radius:8px;background:color-mix(in srgb,var(--tr-warn) 12%,var(--tr-bg));border:1px solid color-mix(in srgb,var(--tr-warn) 40%,var(--tr-bd));">⚠️ <strong>未检测到已打开的角色卡</strong><br/><span class="tr-muted">请先在酒馆中选择一张角色卡，然后点击右上角「🔄 重新扫描」。</span></div>';
    if (createBtn) { createBtn.disabled = true; createBtn.textContent = '新建'; }
    if (genBtn) genBtn.disabled = true;
    return;
  }

  const hasMainBook = Boolean(boundBook && allBooks.includes(boundBook));
  const singleBook = getDefaultTargetBookName('');
  const hasSingleBook = Boolean(singleBook && singleBook !== boundBook && allBooks.includes(singleBook));
  const hasGlobalBook = allBooks.includes(GLOBAL_TAOPI_BOOK);
  const legacyGlobalBook = typeof detectLegacyGlobalTaopiBook === 'function' ? detectLegacyGlobalTaopiBook(allBooks) : '';

  if (cfg.taopiTargetMode === 'single' && !hasSingleBook && hasGlobalBook) {
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'global';
    }, { fieldGroup: 'workbench' });
  } else if (cfg.taopiTargetMode === 'global' && !hasGlobalBook && hasSingleBook) {
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'single';
    }, { fieldGroup: 'workbench' });
  }
  const isGlobalMode = cfg.taopiTargetMode === 'global';
  const activeReady = isGlobalMode ? hasGlobalBook : hasSingleBook;
  const globalStats = hasGlobalBook ? await syncGlobalTaopiBookActivation() : { exists: false, total: 0, active: 0, dormant: 0 };

  const mainLine = hasMainBook
    ? `✅ <strong>主世界书</strong>：《${esc(boundBook)}》`
    : '❌ <strong>主世界书</strong>：未检测到（当前角色卡未绑定或未扫描到）';

  const singleRow = `
    <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:7px;border:1px solid ${!isGlobalMode ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:${!isGlobalMode ? 'color-mix(in srgb,var(--tr-accent) 7%,var(--tr-bg))' : 'var(--tr-card)'};cursor:pointer;">
      <span style="display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;">
        <input type="radio" name="tr_tp_target_mode" value="single" ${!isGlobalMode ? 'checked' : ''} />
        <span>${hasSingleBook ? '✅' : '⚪'} <strong>独立套皮书</strong>：《${esc(singleBook || '待定')}》</span>
      </span>
      ${!hasSingleBook && hasMainBook ? '<button id="tr_tp_new_single_btn" class="tr-btn xs sec" type="button">＋ 新建</button>' : ''}
    </label>`;

  let adoptGroups = [];
  if (hasGlobalBook && (globalStats.cardActive ?? globalStats.active) === 0 && globalStats.dormant > 0) {
    if (Array.isArray(globalStats.adoptGroups)) {
      adoptGroups = globalStats.adoptGroups;
    } else {
      try {
        const gData = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
        adoptGroups = extractGlobalCardGroups(gData?.entries, charName);
      } catch {}
    }
  }
  const adoptRowHtml = (adoptGroups.length > 0)
    ? `<div style="display:flex;align-items:center;gap:5px;margin-top:3px;flex-wrap:wrap;" onclick="event.stopPropagation()">
        <select id="tr_tp_adopt_select" class="tr-select" style="flex:1;min-width:130px;padding:3px 6px;font-size:11.5px;height:auto;">
          ${adoptGroups.map((g) => `<option value="${esc(g.tag)}">${g.recommended ? '⭐ 推荐：' : ''}[${esc(g.tag)}]（${g.count}条）</option>`).join('')}
        </select>
        <button id="tr_tp_adopt_btn" class="tr-btn xs sec" type="button" title="将该旧版分组的条目前缀升级为当前角色卡名并启用">🔗 接管旧版分组</button>
      </div>`
    : '';
  const canUndoAdopt = Boolean(
    hasGlobalBook
    && taopiAdoptSnap
    && taopiAdoptSnap.snapshot
    && taopiAdoptSnap.newTag === sanitizeGlobalCardTag(charName)
  );
  const undoAdoptHtml = canUndoAdopt
    ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:3px;" onclick="event.stopPropagation()">
        <span class="tr-muted" style="font-size:11px;">已将 [${esc(taopiAdoptSnap.oldTag)}] 升级为当前卡分组</span>
        <button id="tr_tp_undo_adopt_btn" class="tr-btn xs warn" type="button" title="撤回刚刚的接管操作，恢复原有旧卡前缀">↩️ 撤回接管</button>
      </div>`
    : '';
  const cardActiveCnt = typeof globalStats.cardActive === 'number' ? globalStats.cardActive : (globalStats.active || 0);
  const userSharedCnt = Math.max(0, (globalStats.active || 0) - cardActiveCnt);
  const sharedUserPart = userSharedCnt > 0 ? ` · 全局共享 user ${userSharedCnt} 条` : '';
  const globalSub = hasGlobalBook
    ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">🔄 动态隔离：共 ${globalStats.total} 条（本卡 ${cardActiveCnt} 条已启用${sharedUserPart} · 其他卡 ${globalStats.dormant} 条已休眠）</div>${adoptRowHtml}${undoAdoptHtml}`
    : '';
  const globalRow = `
    <label style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:7px;border:1px solid ${isGlobalMode ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:${isGlobalMode ? 'color-mix(in srgb,var(--tr-accent) 7%,var(--tr-bg))' : 'var(--tr-card)'};cursor:pointer;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <span style="display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;">
          <input type="radio" name="tr_tp_target_mode" value="global" ${isGlobalMode ? 'checked' : ''} />
          <span>${hasGlobalBook ? '✅' : '⚪'} <strong>通用套皮资料库</strong>：《${esc(GLOBAL_TAOPI_BOOK)}》</span>
        </span>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${hasSingleBook && hasGlobalBook ? '<button id="tr_tp_migrate_global_btn" class="tr-btn xs sec" type="button" title="将独立套皮书条目加上卡名前缀迁入通用库">📥 从独立书迁入</button>' : ''}
          ${!hasGlobalBook && hasMainBook ? '<button id="tr_tp_new_global_btn" class="tr-btn xs sec" type="button">＋ 新建</button>' : ''}
        </div>
      </div>
      ${globalSub}
    </label>`;

  const legacyMigrateRow = legacyGlobalBook
    ? `<div id="tr_tp_legacy_migrate_box" style="padding:7px 9px;border-radius:7px;border:1px solid color-mix(in srgb,var(--tr-warn) 55%,var(--tr-bd));background:color-mix(in srgb,var(--tr-warn) 10%,var(--tr-bg));display:flex;flex-direction:column;gap:5px;font-size:11.5px;line-height:1.5;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
          <span>📦 <strong>检测到旧版资料库《${esc(legacyGlobalBook)}》</strong></span>
          <button id="tr_tp_migrate_legacy_btn" class="tr-btn xs warn" type="button">${hasGlobalBook ? '📥 补迁入新版资料库' : '📦 创建新版并迁入旧库'}</button>
        </div>
        <div class="tr-muted" style="font-size:11px;">建议创建新版《${esc(GLOBAL_TAOPI_BOOK)}》并将旧库条目全部无损迁入。迁入不会自动删除旧书，请前往酒馆世界书查看新版内容无误后，再手动删除旧书《${esc(legacyGlobalBook)}》。</div>
      </div>`
    : '';

  const boxBg = (hasMainBook && activeReady)
    ? 'background:color-mix(in srgb,var(--tr-ok) 10%,var(--tr-bg));border:1px solid color-mix(in srgb,var(--tr-ok) 45%,var(--tr-bd));'
    : (hasMainBook ? 'background:var(--tr-bg);border:1px solid var(--tr-bd);' : 'background:color-mix(in srgb,var(--tr-warn) 12%,var(--tr-bg));border:1px solid color-mix(in srgb,var(--tr-warn) 40%,var(--tr-bd));');

  statusBox.innerHTML = `
    <div style="padding:8px 10px;border-radius:8px;${boxBg}display:flex;flex-direction:column;gap:6px;">
      <div>🎭 角色卡：<strong>《${esc(charName)}》</strong><br/>${mainLine}</div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        <div class="tr-muted" style="font-size:11.5px;">选择写入目标（任一已建并勾选即可生成）：</div>
        ${singleRow}
        ${globalRow}
        ${legacyMigrateRow}
      </div>
      ${isGlobalMode ? '<div class="tr-muted" style="font-size:11px;">提示：通用库已自动按 [卡名] 隔离与动态开关；user 条目不带卡名前缀、切卡不禁用且始终排在开始标签后最前，更换不同主角人设时请到酒馆世界书手动关闭不用的 user 条目。</div>' : ''}
      ${!hasMainBook ? '<div class="tr-muted">请先在酒馆为当前角色卡绑定并启用主世界书。</div>' : ''}
    </div>`;

  statusBox.querySelectorAll('input[name="tr_tp_target_mode"]').forEach((r) => {
    r.addEventListener('change', (e) => {
      const nextMode = e.target.value === 'global' ? 'global' : 'single';
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = nextMode;
      }, { fieldGroup: 'workbench' });
      renderTaopiTab(modal);
    });
  });
  statusBox.querySelector('#tr_tp_new_single_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!singleBook) return;
    await ensureWorldbookExists(singleBook, true);
    await autoEnableWorldbookInHost(singleBook).catch(() => {});
    await refreshHostWorldbookUI().catch(() => {});
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'single';
    }, { fieldGroup: 'workbench' });
    await renderTaopiTab(modal);
    showToast(`✅ 已创建独立套皮书《${singleBook}》`);
  });
  statusBox.querySelector('#tr_tp_new_global_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    await ensureWorldbookExists(GLOBAL_TAOPI_BOOK, true);
    await autoEnableWorldbookInHost(GLOBAL_TAOPI_BOOK).catch(() => {});
    await refreshHostWorldbookUI().catch(() => {});
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'global';
    }, { fieldGroup: 'workbench' });
    await renderTaopiTab(modal);
    showToast(`✅ 已创建通用套皮资料库《${GLOBAL_TAOPI_BOOK}》`);
  });
  statusBox.querySelector('#tr_tp_migrate_global_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    try {
      const n = await migrateSingleBookToGlobal();
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      showToast(n > 0 ? `✅ 已迁入 ${n} 条到《${GLOBAL_TAOPI_BOOK}》` : '独立书中的条目已全部在通用库中');
    } catch (err) {
      showToast(`迁入失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_migrate_legacy_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    try {
      const res = await migrateLegacyGlobalTaopiBook(legacyGlobalBook);
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      const skipTxt = res.skipped > 0 ? `（跳过 ${res.skipped} 条已存在）` : '';
      showToast(`✅ 已迁入 ${res.migrated} 条到《${res.newBook}》${skipTxt}。请到酒馆世界书核对无误后，再手动删除旧书《${res.legacyBook}》！`);
    } catch (err) {
      showToast(`旧库迁移失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_adopt_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const sel = statusBox.querySelector('#tr_tp_adopt_select');
    const oldTag = sel ? sel.value : '';
    if (!oldTag) return;
    try {
      const res = await adoptGlobalCardGroup(oldTag);
      if (res && res.adopted > 0 && res.snapshot) {
        taopiAdoptSnap = res;
      }
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      showToast(res && res.adopted > 0 ? `✅ 已接管 [${oldTag}] 的 ${res.adopted} 条条目并升级为当前卡分组` : '未发现可接管的条目（或当前卡已有同名条目）');
    } catch (err) {
      showToast(`接管失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_undo_adopt_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!taopiAdoptSnap || !taopiAdoptSnap.snapshot) return;
    const oldTag = taopiAdoptSnap.oldTag;
    try {
      await rollbackSnapshot(taopiAdoptSnap.snapshot);
      await syncGlobalTaopiBookActivation();
      taopiAdoptSnap = null;
      await renderTaopiTab(modal);
      showToast(`↩️ 已撤回接管，已恢复为 [${oldTag}]`);
    } catch (err) {
      showToast(`撤回接管失败：${err?.message || err}`, true);
    }
  });

  if (createBtn) {
    createBtn.disabled = !hasMainBook || activeReady;
    createBtn.textContent = activeReady ? '已存在' : '新建';
  }
  if (genBtn) genBtn.disabled = !hasMainBook || !activeReady || Boolean(taopiAbortCtrl);
  const curCardPending = getTaopiPendingForCurrentCard();
  taopiPendingResult = curCardPending;
  const resBox = modal.querySelector('#tr_tp_result_box');
  const doneBox = modal.querySelector('#tr_tp_done_box');
  if (curCardPending && Array.isArray(curCardPending.ops) && curCardPending.ops.length > 0) {
    renderTaopiPendingResultUI(modal, curCardPending);
    if (resBox && (!doneBox || doneBox.style.display === 'none')) resBox.style.display = 'flex';
  } else if (!taopiAbortCtrl && resBox) {
    resBox.style.display = 'none';
  }
}

function renderTaopiPendingResultUI(modal, pending) {
  if (!modal || !pending) return;
  const resList = modal.querySelector('#tr_tp_result_list');
  const resCnt = modal.querySelector('#tr_tp_result_cnt');
  const applyBtn = modal.querySelector('#tr_tp_apply_btn');
  const targetBook = pending.targetBook || '';
  const cleanTargetBook = sanitizeBookName(targetBook);
  const validated = Array.isArray(pending.ops) ? pending.ops : [];
  const st = pending.stats || {};
  const scannedCount = st.scannedCount || 0;
  const pluginSkippedCount = st.pluginSkippedCount || 0;
  const pluginSkippedNames = Array.isArray(st.pluginSkippedNames) ? st.pluginSkippedNames : [];
  const matchedCount = st.matchedCount || 0;
  const unmatchedCount = st.unmatchedCount || 0;
  const skippedExistingCount = st.skippedExistingCount || 0;
  const skippedExisting = Array.isArray(st.skippedExisting) ? st.skippedExisting : [];
  const skippedFanworkCount = st.skippedFanworkCount || 0;
  const skippedFanwork = Array.isArray(st.skippedFanwork) ? st.skippedFanwork : [];
  const skippedMinorCount = st.skippedMinorCount || 0;
  const skippedMinor = Array.isArray(st.skippedMinor) ? st.skippedMinor : [];
  const syncPatchCount = st.syncPatchCount || 0;
  const targetOps = validated.filter((o) => sanitizeBookName(o.book || targetBook) === cleanTargetBook && o.action !== 'delete');
  const unverifiedCount = targetOps.filter((o) => o._taopiMatched && o._atlasChecked && !o._atlasVerified).length;
  if (resCnt) {
    const scanPart = `主书有效 ${scannedCount} 条${pluginSkippedCount > 0 ? `（已跳过插件/数据条目 ${pluginSkippedCount} 条）` : ''}`;
    resCnt.textContent = `${scanPart}：✅ 匹配 ${matchedCount}${unverifiedCount > 0 ? `（图鉴未收录 ${unverifiedCount}）` : ''} · ⬜ 留空 ${unmatchedCount} · 🔁 已有跳过 ${skippedExistingCount} · ⏭️ 同人跳过 ${skippedFanworkCount}${skippedMinorCount > 0 ? ` · 🧹 路人跳过 ${skippedMinorCount}` : ''}${syncPatchCount > 0 ? ` · 🔄 同步 ${syncPatchCount}` : ''}`;
  }
  if (applyBtn) {
    applyBtn.style.display = validated.length > 0 ? '' : 'none';
  }
  if (resList) {
    const cardsHtml = validated.map((op) => {
      const isTargetChar = sanitizeBookName(op.book || targetBook) === cleanTargetBook && op.action !== 'delete';
      const hasTraitWarn = Array.isArray(op._traitConflicts) && op._traitConflicts.length > 0;
      const isUnverified = Boolean(op._taopiMatched && op._atlasChecked && !op._atlasVerified);
      const actLbl = isTargetChar
        ? (op._taopiMatched
            ? (hasTraitWarn
                ? `⚠️ 特征存疑(${op._traitConflicts.join('/')})`
                : (isUnverified ? '⚠️ 未在图鉴查到（待应用）' : '✅ 精准匹配'))
            : '⬜ 未匹配·留空建档')
        : (op.action === 'delete' ? '删除' : (op.action === 'update' || op.action === 'patch' ? '🔄 同步主书' : '新增'));
      const title = op.comment || (Array.isArray(op.key) ? op.key[0] : '') || '未命名条目';
      const snippet = String(op.content || '').replace(/\s+/g, ' ').slice(0, 72);
      return `<div style="padding:6px 8px;border-radius:7px;background:var(--tr-card);border:1px solid var(--tr-bd);"><strong>• [${actLbl}] ${esc(title)}</strong>${snippet ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(snippet)}...</div>` : ''}</div>`;
    });
    if (skippedExistingCount > 0) {
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:var(--tr-card);border:1px dashed var(--tr-bd);"><strong>🔁 已有套皮跳过（${skippedExistingCount} 个）</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(skippedExisting.join('、'))}</div></div>`);
    }
    if (skippedFanworkCount > 0) {
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:var(--tr-card);border:1px dashed var(--tr-bd);"><strong>⏭️ 原版同人跳过（${skippedFanworkCount} 个）</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(skippedFanwork.join('、'))}</div></div>`);
    }
    if (pluginSkippedCount > 0 || skippedMinorCount > 0) {
      const parts = [];
      if (pluginSkippedCount > 0) {
        const preview = pluginSkippedNames.slice(0, 4).join('、');
        parts.push(`已自动跳过 ${pluginSkippedCount} 条数据库/总结插件数据化条目${preview ? `（如：${preview}${pluginSkippedCount > 4 ? ' 等' : ''}）` : ''}`);
      }
      if (skippedMinorCount > 0) {
        parts.push(`已跳过 ${skippedMinorCount} 个无独立条目的过场路人（${skippedMinor.join('、')}）`);
      }
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:rgba(245,158,11,0.08);border:1px solid rgba(217,119,6,0.35);"><strong>🧹 插件数据 / 过场路人已自动跳过</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(parts.join('；'))}。如需对剧情累计/插件记录的人物进行套皮匹配，请直接前往「🛠️ 策划」输入你的想法或指令。</div></div>`);
    }
    resList.innerHTML = cardsHtml.join('');
  }
}

async function runTaopiOneClickGenerate(modal) {
  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const startCardKey = getChatSessionCardKey();
  const startCardName = charName || '原角色卡';
  if (!char || !boundBook) {
    showToast('⚠️ 请先在酒馆中选择已绑定世界书的角色卡', true);
    renderTaopiTab(modal);
    return;
  }
  const targetBook = getActiveTaopiTargetBook();
  const genBtn = modal.querySelector('#tr_tp_gen_btn');
  const stopBtn = modal.querySelector('#tr_tp_stop_btn');
  const progEl = modal.querySelector('#tr_tp_progress_msg');
  const resBox = modal.querySelector('#tr_tp_result_box');
  const resList = modal.querySelector('#tr_tp_result_list');
  const resCnt = modal.querySelector('#tr_tp_result_cnt');
  const doneBox = modal.querySelector('#tr_tp_done_box');

  if (startCardKey) taopiPendingByCard.delete(startCardKey);
  taopiPendingResult = null;
  taopiAppliedSnap = null;
  if (resBox) resBox.style.display = 'none';
  if (doneBox) doneBox.style.display = 'none';

  taopiAbortCtrl = new AbortController();
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '⏳ 正在匹配生成中...'; }
  if (stopBtn) stopBtn.style.display = 'inline-flex';
  if (progEl) { progEl.style.display = 'block'; progEl.textContent = '① 正在读取当前角色卡与主世界书全部角色...'; }

  try {
    await ensureWorldbookExists(targetBook, true);

    // 构造纯净锁定的套皮专用上下文配置（仅读当前主世界书，防手贱误勾其他书）
    const taopiCfg = {
      ...cfg,
      workMode: 'taopi',
      context: {
        ...cfg.context,
        includeCharCard: true,
        includeSourceBooks: true,
        worldbookSelections: { [boundBook]: { all: true, uids: [] } },
        filterPluginDataEntries: true,
        floorMode: 'none',
      },
      knowledge: {
        ...(cfg.knowledge || {}),
        useModelKnowledge: true,
        useAtlasLive: true,
        useLocalKb: true,
      },
      ui: { ...cfg.ui, targetBookOverride: targetBook },
    };

    const fullCtx = await collectFullContext(taopiCfg);
    if (progEl) progEl.textContent = '② 正在检索《同人图鉴》与知识库，筛选高辨识度同人外貌...';

    const kbCtx = await collectKnowledgeContext(taopiCfg, {
      manualQuery: '',
      sourceEntryNames: fullCtx.sourceEntryNames || [],
      sourceEntries: fullCtx.sourceEntries || [],
      sourceText: fullCtx.text || '',
      existingTargetCtags: fullCtx.existingTargetCtags || [],
      warnNonHumanTags: true,
    });

    if (progEl) progEl.textContent = '③ AI 正在为角色匹配专属同人形象并生成写入方案（请稍候）...';

    const directJsonOverride = [
      '【一键套皮直出协议（最高输出格式优先级，匹配逻辑保持 100% 不变）】',
      '1. 严格保留下方全部套皮匹配逻辑：仅匹配主世界书中有独立人物设定条目的原创角色（严禁把世界观/剧情大段正文里顺口提及、没有独立人物条目的过场路人拎出来建档）、默认跳过 {{user}}、目标套皮库已有角色跳过并填入 skipped_existing、同人角色跳过填入 skipped_fanwork、严禁同卡 ctag 撞脸、优先使用《同人图鉴》真实 tag、无匹配按模板三建档、角色条目使用绿灯（constant=false，selective=true），边界标签由世界书创建流程自动建立为蓝灯常驻条目（开标签 order=1998，user 条目 order=1999，闭标签 order=2001），角色条目 order=2000。',
      '2. 输出格式精简要求：本功能为自动化一键写入，严禁输出任何开场白、人物设定复述、选角分析过程、理由说明或结尾总结！',
      '3. 你的回复第 1 个字符必须直接以 ```json 开头，只输出包含 operations 数组的标准 JSON 补丁代码块，写完立即闭合 ``` 结束。',
    ].join('\n');

    const systemPrompt = [
      `【当前任务环境：${EXT_NAME} · 同人套皮一键匹配】`,
      directJsonOverride,
      '',
      DEFAULT_TAOPI_WORKFLOW,
      '',
      DEFAULT_TAOPI_TEMPLATE,
      '',
      DEFAULT_PROTOCOL_PROMPT,
      '',
      '=== 当前实时上下文 ===',
      fullCtx.text,
      '',
      '=== 同人资料库参考 ===',
      kbCtx.text,
    ].join('\n');

    const jbTp = jbBuildMessages('taopi', 'taopi');
    const messages = [
      ...jbTp.prefix,
      { role: 'system', content: `<task>\n${systemPrompt}\n</task>` },
      { role: 'user', content: '以上套皮匹配逻辑、防撞脸铁律与「零前言废话、第 1 个字符直接输出 ```json 补丁」要求你确认了吗？' },
      { role: 'assistant', content: '已确认：完整执行全部角色遍历、图鉴匹配与防撞脸逻辑，不写任何分析前言或结尾总结，直接从 ```json 开始输出标准补丁。' },
      { role: 'user', content: `请直接为当前角色卡《${charName}》主世界书《${boundBook}》中有独立人物设定条目的原创角色生成写入《${targetBook}》的套皮 JSON 补丁；严禁把没有独立条目的过场背景路人拎出来建档。若目标库中已有角色被跳过，务必填入 "skipped_existing": ["角色名"]；若原书中有既有同人角色被跳过，填入 "skipped_fanwork": ["角色名"]；若顺口提及的过场路人被跳过，填入 "skipped_minor": ["角色名"]；若所有独立角色均已跳过可返回 "operations": []（不要输出任何前言或解释，直接以 \`\`\`json 开头）。` },
      ...jbTp.suffix,
    ];

    const sendTp = typeof sendModuleChatCompletion === 'function'
      ? (msgs, opts) => sendModuleChatCompletion(cfg, 'taopi', msgs, opts)
      : (msgs, opts) => sendChatCompletion(cfg, msgs, opts);

    let reply = '';
    if (jbTp.toolChannel) {
      const resObj = await sendTp(messages, {
        signal: taopiAbortCtrl.signal,
        tools: [getDisplayStreamTool()],
        returnFull: true,
        source: '选角',
      });
      const sinkCalls = (Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : []).filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
      reply = sinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(resObj?.content || '');
    } else {
      reply = await sendTp(messages, {
        signal: taopiAbortCtrl.signal,
        source: '选角',
      });
    }

    let parsed = parseOperationsFromReply(reply);
    if (!parsed && typeof getLastLlmReasoning === 'function') {
      const rTxt = getLastLlmReasoning();
      if (rTxt) parsed = parseOperationsFromReply(rTxt);
    }
    const ops = Array.isArray(parsed?.operations) ? parsed.operations : [];
    const pluginSkippedCount = Number(fullCtx?.pluginDataSkippedCount || 0);
    const pluginSkippedNames = Array.isArray(fullCtx?.pluginDataSkippedNames) ? fullCtx.pluginDataSkippedNames : [];
    const scannedCount = Number(fullCtx?.scannedSourceEntriesCount || 0);

    const parsedFanwork = Array.isArray(parsed?.skippedFanwork) ? parsed.skippedFanwork : [];
    const parsedExisting = Array.isArray(parsed?.skippedExisting) ? parsed.skippedExisting : [];
    const parsedMinor = Array.isArray(parsed?.skippedMinor) ? parsed.skippedMinor : [];
    const hasValidEmptyResult = Boolean(
      parsed && ops.length === 0 && (parsedFanwork.length > 0 || parsedExisting.length > 0 || parsedMinor.length > 0 || pluginSkippedCount > 0)
    );
    if (ops.length === 0 && !hasValidEmptyResult) {
      throw new Error(`模型返回了 ${String(reply || '').length} 字但未解析到有效 JSON 条目（开头：${String(reply || '').replace(/\s+/g, ' ').slice(0, 80)}...），请重试或更换模型。`);
    }

    if (sanitizeBookName(targetBook) === GLOBAL_TAOPI_BOOK) {
      const cardPrefix = getGlobalCardPrefix(charName);
      const cleanBound = sanitizeBookName(boundBook);
      ops.forEach((op) => {
        if (!op || op.action === 'delete') return;
        const act = String(op.action || 'create').toLowerCase();
        const rawB = sanitizeBookName(op.book || targetBook);
        if (act !== 'patch' && rawB !== cleanBound) {
          op.book = GLOBAL_TAOPI_BOOK;
        }
        const b = sanitizeBookName(op.book || targetBook);
        if (b === GLOBAL_TAOPI_BOOK && isTaopiUserEntry(op)) {
          op.comment = String(op.comment || 'user_主角').replace(/^\[[^\]]+\]\s*/, '').trim();
        } else if (b === GLOBAL_TAOPI_BOOK && !isEntryOwnedByCard(op, charName)) {
          const baseName = String(op.comment || (Array.isArray(op.key) ? op.key[0] : '') || '未命名条目').replace(/^\[[^\]]+\]\s*/, '').trim();
          op.comment = `${cardPrefix}${baseName}`;
        }
      });
    }
    const taopiValRules = {
      enforceUniqueCtag: true,
      warnNonHumanTags: true,
      enforceTopCtagInAppearance: true,
      enforceTopAppearanceTag: true,
      enforceGreenLight: true,
      enforceTraitMatch: true,
      cardName: charName,
      sourceText: fullCtx.text || '',
      sourceEntries: fullCtx.sourceEntries || [],
    };
    // 绝不自动重发请求：单次请求后仅在本地做特征与图鉴核验，并在结果面板展示统计
    const validated = ops.length > 0 ? await validateOperations(ops, targetBook, taopiValRules) : [];

    const cleanTargetBook = sanitizeBookName(targetBook);
    const targetOps = validated.filter((op) => sanitizeBookName(op.book || targetBook) === cleanTargetBook && op.action !== 'delete');
    const generatedCleanNames = new Set(
      targetOps.map((op) => String(op.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase()).filter(Boolean)
    );
    let matchedCount = 0;
    let unmatchedCount = 0;
    for (const op of targetOps) {
      const skinM = String(op.content || '').match(/(?:^|\n)[ \t]*(?:使用的)?套皮角色[ \t]*[:：][ \t]*([^\r\n]+)/);
      const skinVal = skinM ? skinM[1].trim() : '';
      const hasSkin = Boolean(skinVal && !/^(?:无|暂无|留空|未匹配|免套皮|none|null|n\/a|—|-|《》\(\))$/i.test(skinVal));
      if (hasSkin) {
        op._taopiMatched = true;
        matchedCount++;
      } else {
        op._taopiMatched = false;
        unmatchedCount++;
      }
    }

    // 合并 AI 返回的已有跳过名单 + 本地目标库与主书独立条目的交集兜底，避免 AI 忘记填 skipped_existing 导致“以为没读到”
    const skippedExistingSet = new Set(parsedExisting.map((x) => String(x || '').replace(/^\[[^\]]+\]\s*/, '').trim()).filter(Boolean));
    const localExistingNames = Array.isArray(fullCtx?.existingTargetNames) ? fullCtx.existingTargetNames : [];
    const localSourceNames = Array.isArray(fullCtx?.sourceEntryNames) ? fullCtx.sourceEntryNames : [];
    if (localExistingNames.length > 0 && localSourceNames.length > 0) {
      const srcNormList = localSourceNames.map((n) => ({ raw: n, norm: String(n || '').replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase() }));
      for (const exName of localExistingNames) {
        const exNorm = String(exName || '').trim().toLowerCase();
        if (!exNorm || generatedCleanNames.has(exNorm)) continue;
        const hitSrc = srcNormList.some((s) => s.norm === exNorm || (exNorm.length >= 2 && s.norm.includes(exNorm)));
        if (hitSrc) skippedExistingSet.add(exName);
      }
    }
    const skippedExisting = Array.from(skippedExistingSet);
    const skippedExistingCount = skippedExisting.length;
    const skippedFanwork = parsedFanwork;
    const skippedFanworkCount = skippedFanwork.length;
    const skippedMinor = parsedMinor;
    const skippedMinorCount = skippedMinor.length;
    const totalDetected = targetOps.length + skippedFanworkCount + skippedExistingCount;
    const syncPatchCount = validated.length - targetOps.length;
    const statsInfo = {
      totalDetected,
      matchedCount,
      unmatchedCount,
      skippedExistingCount,
      skippedExisting,
      skippedFanworkCount,
      skippedFanwork,
      skippedMinorCount,
      skippedMinor,
      pluginSkippedCount,
      pluginSkippedNames,
      scannedCount,
      syncPatchCount,
    };

    const nextPending = {
      originCardKey: startCardKey,
      originCardName: startCardName,
      targetBook,
      ops: validated,
      stats: statsInfo,
      summary: parsed?.summary || `共处理 ${totalDetected} 个独立角色：匹配 ${matchedCount}，留空 ${unmatchedCount}，已有跳过 ${skippedExistingCount}，同人跳过 ${skippedFanworkCount}（另已自动跳过插件/数据条目 ${pluginSkippedCount} 条）`,
    };
    if (startCardKey) taopiPendingByCard.set(startCardKey, nextPending);
    const switchedCardDuringTaopi = Boolean(startCardKey && getChatSessionCardKey() !== startCardKey);
    if (switchedCardDuringTaopi) {
      showToast(`✅ 原角色卡「${startCardName}」的选角方案已在后台生成完毕，切回原卡即可一键应用`, false, { duration: 6000 });
    } else {
      taopiPendingResult = nextPending;
      renderTaopiPendingResultUI(modal, nextPending);
      if (resBox) resBox.style.display = 'flex';
      if (progEl) {
        const skipParts = [];
        if (skippedExistingCount > 0) skipParts.push(`已有跳过 ${skippedExistingCount} 个`);
        if (skippedFanworkCount > 0) skipParts.push(`同人跳过 ${skippedFanworkCount} 个`);
        if (pluginSkippedCount > 0) skipParts.push(`插件/数据条目跳过 ${pluginSkippedCount} 条`);
        if (skippedMinorCount > 0) skipParts.push(`过场路人跳过 ${skippedMinorCount} 个`);
        const skipDesc = skipParts.length > 0 ? `（${skipParts.join('，')}）` : '';
        const statLine = validated.length > 0
          ? `本轮新增匹配 ${matchedCount} 个、留空建档 ${unmatchedCount} 个${skipDesc}。插件动态记录的剧情人物已自动作为路人跳过，如需为其套皮或微调留空人物，请前往「🛠️ 策划」直接输入想法或指令。`
          : `主世界书中的独立人物条目已全部处理完毕，本轮无需新增写入${skipDesc}。如需对插件动态记录的剧情人物进行套皮匹配，请前往「🛠️ 策划」直接输入想法或指令。`;
        progEl.textContent = parsed?._truncatedRescued
          ? `⚠️ 模型输出中途被截断，已自动抢救出 ${validated.length} 条条目。${statLine}`
          : `✅ 生成完毕！${statLine}`;
      }
      showToast(validated.length > 0
        ? `✨ 新增匹配 ${matchedCount}，留空 ${unmatchedCount}，已有跳过 ${skippedExistingCount}`
        : `✅ 无需新增（已有跳过 ${skippedExistingCount}，插件条目跳过 ${pluginSkippedCount}）`);
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (/已取消|AbortError/.test(msg)) {
      if (progEl) progEl.textContent = '⏹ 已取消本次生成。';
    } else {
      if (progEl) progEl.textContent = `❌ 生成失败：${msg}`;
      showToast(`生成失败：${msg}`, true);
    }
  } finally {
    taopiAbortCtrl = null;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '🪄 开始一键匹配生成'; }
    if (stopBtn) stopBtn.style.display = 'none';
  }
}

function bindTaopiWizardEvents(modal) {
  modal.querySelector('#tr_api_log_card')?.addEventListener('toggle', (e) => {
    if (e.currentTarget?.open) renderApiDiagLogs(modal);
  });
  if (!modal._apiLogBusBound && typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
    modal._apiLogBusBound = true;
    MKW_EventBus.on('api_log:updated', () => {
      if (modal && modal.isConnected) renderApiDiagLogs(modal);
    });
  }
  modal.querySelector('#tr_api_log_refresh')?.addEventListener('click', () => {
    renderApiDiagLogs(modal);
    showToast('🔄 已刷新诊断日志');
  });
  modal.querySelector('#tr_api_log_clear')?.addEventListener('click', () => {
    clearApiDiagLogs();
    renderApiDiagLogs(modal);
    showToast('🗑 已清空诊断日志');
  });
  modal.querySelector('#tr_api_log_copy')?.addEventListener('click', async () => {
    const logs = getApiDiagLogs();
    if (logs.length === 0) return showToast('当前暂无日志可复制', true);
    const target = logs.find((x) => !x.ok) || logs[0];
    const ok = await copyTextToClipboard(formatApiDiagLogText(target));
    showToast(ok ? '📋 已复制最新诊断日志' : '复制失败', !ok);
  });

  modal.querySelector('#tr_kb_cloud_sync_btn')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_kb_cloud_sync_btn');
    const urlInp = modal.querySelector('#tr_kb_cloud_url');
    const prog = modal.querySelector('#tr_kb_cloud_progress');
    const url = (urlInp?.value || '').trim() || DEFAULT_ATLAS_MANIFEST_URL;
    if (urlInp && !urlInp.value.trim()) urlInp.value = url;
    cfg = updateConfig((draft) => {
      draft.knowledge = { ...(draft.knowledge || {}), cloudManifestUrl: url, useLocalKb: true };
    }, { fieldGroup: 'context' });

    if (btn) { btn.disabled = true; btn.textContent = '⏳ 更新中...'; }
    if (prog) { prog.style.display = 'block'; prog.textContent = '☁️ 正在连接云端分片清单...'; }
    try {
      const res = await syncAtlasFromCloudManifest(url, (msg) => {
        if (prog) prog.textContent = msg;
      });
      const summary = `✅ 云端分片更新完成：${res.count.toLocaleString()} 名角色（下载 ${res.downloaded} 片 / 跳过 ${res.skipped} 片${res.version ? ` · ${res.version}` : ''}）`;
      if (prog) prog.textContent = summary;
      showToast(summary);
      await renderKnowledgeStatus(modal);
    } catch (err) {
      const emsg = `❌ 更新失败：${err?.message || err}`;
      if (prog) prog.textContent = emsg;
      showToast(emsg, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '☁️ 更新云端图鉴库'; }
    }
  });

  modal.querySelector('#tr_tp_rescan_btn')?.addEventListener('click', async () => {
    await renderTaopiTab(modal);
    await renderKnowledgeStatus(modal);
    showToast('🔄 已重新扫描当前角色卡与世界书');
  });

  modal.querySelector('#tr_tp_create_book_btn')?.addEventListener('click', async () => {
    const { char } = getCurrentCharInfo();
    if (!char) return showToast('请先在酒馆中选择一张角色卡', true);
    const targetBook = getActiveTaopiTargetBook();
    if (!targetBook) return showToast('无法生成目标世界书名称', true);
    try {
      await ensureWorldbookExists(targetBook, true);
      if (sanitizeBookName(targetBook) === GLOBAL_TAOPI_BOOK) {
        await syncGlobalTaopiBookActivation().catch(() => {});
      }
      await autoEnableWorldbookInHost(targetBook).catch(() => {});
      await refreshHostWorldbookUI().catch(() => {});
      await renderTaopiTab(modal);
      showToast(`✅ 已创建套皮世界书《${targetBook}》`);
    } catch (err) {
      showToast(`创建失败：${err?.message || err}`, true);
    }
  });

  modal.querySelector('#tr_tp_gen_btn')?.addEventListener('click', () => {
    runTaopiOneClickGenerate(modal);
  });

  modal.querySelector('#tr_tp_stop_btn')?.addEventListener('click', () => {
    if (taopiAbortCtrl) {
      taopiAbortCtrl.abort();
      taopiAbortCtrl = null;
    }
  });

  modal.querySelector('#tr_tp_apply_btn')?.addEventListener('click', async () => {
    const curCardKeyNow = getChatSessionCardKey();
    const activePending = getTaopiPendingForCurrentCard() || taopiPendingResult;
    if (!activePending || !activePending.ops?.length) return;
    if (activePending.originCardKey && curCardKeyNow && activePending.originCardKey !== curCardKeyNow) {
      showToast(`⚠️ 当前角色卡已切换：该选角方案属于「${activePending.originCardName || '原角色卡'}」→《${activePending.targetBook}》，已拦截写入以防串卡。请切回原卡或重新生成。`, true, { duration: 6000 });
      return;
    }
    taopiPendingResult = activePending;
    const btn = modal.querySelector('#tr_tp_apply_btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在写入世界书...'; }
    try {
      const { targetBook, ops, summary, stats } = activePending;
      const opsCopy = JSON.parse(JSON.stringify(ops));
      opsCopy.forEach((op) => {
        if (op && !op.book) op.book = targetBook;
      });
      const res = await applyOperationsWithSnapshot(opsCopy, { enforceGreenLight: true, defaultOrder: 2000 }, summary);
      await autoEnableWorldbookInHost(targetBook).catch(() => {});
      await refreshHostWorldbookUI().catch(() => {});
      const appliedCount = (res?.stats ? (res.stats.created + res.stats.updated + res.stats.patched) : 0) || opsCopy.length;
      taopiAppliedSnap = { snapId: res.snapId, snapshot: res.snapshot, targetBook, count: appliedCount };

      const resBox = modal.querySelector('#tr_tp_result_box');
      const doneBox = modal.querySelector('#tr_tp_done_box');
      const doneMsg = modal.querySelector('#tr_tp_done_msg');
      if (resBox) resBox.style.display = 'none';
      if (doneMsg) {
        const stTxt = stats
          ? `匹配 ${stats.matchedCount} 个，留空 ${stats.unmatchedCount} 个，已有跳过 ${stats.skippedExistingCount || 0} 个，同人跳过 ${stats.skippedFanworkCount || 0} 个${stats.pluginSkippedCount ? `，插件/数据条目跳过 ${stats.pluginSkippedCount} 条` : ''}`
          : `共 ${taopiAppliedSnap.count} 项`;
        doneMsg.textContent = `✅ 已写入《${targetBook}》（${stTxt}）。如需为插件记录的剧情人物套皮或微调留空人物，请切换到「🛠️ 策划」直接输入想法或指令。`;
      }
      if (doneBox) doneBox.style.display = 'flex';
      showToast(`✅ 已写入《${targetBook}》`);
    } catch (err) {
      renderCrashRecoveryBanner(modal);
      showToast(`写入失败：${err?.message || err}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✅ 一键应用写入世界书'; }
    }
  });

  modal.querySelector('#tr_tp_goto_mod_btn')?.addEventListener('click', () => {
    const modTabBtn = modal.querySelector('.tr-tab[data-tab="chat"]');
    if (modTabBtn) modTabBtn.click();
  });

  modal.querySelector('#tr_tp_undo_btn')?.addEventListener('click', async () => {
    if (!taopiAppliedSnap || (!taopiAppliedSnap.snapshot && !taopiAppliedSnap.snapId)) {
      return showToast('没有可撤销的写入记录', true);
    }
    try {
      const snap = taopiAppliedSnap.snapshot || (await getRollbackSnapshotById(taopiAppliedSnap.snapId));
      if (!snap) throw new Error('未找到对应的回滚快照');
      await rollbackSnapshot(snap);
      if (taopiAppliedSnap.snapId) {
        await deleteRollbackSnapshot(taopiAppliedSnap.snapId).catch(() => {});
      }
      await refreshHostWorldbookUI().catch(() => {});
      taopiAppliedSnap = null;
      const doneBox = modal.querySelector('#tr_tp_done_box');
      const resBox = modal.querySelector('#tr_tp_result_box');
      const progEl = modal.querySelector('#tr_tp_progress_msg');
      if (doneBox) doneBox.style.display = 'none';
      if (resBox && taopiPendingResult?.ops?.length) resBox.style.display = 'flex';
      if (progEl) {
        progEl.style.display = 'block';
        progEl.textContent = '↩️ 已撤销本次写入，可重新点击下方「✅ 一键应用写入世界书」再次应用。';
      }
      showToast('↩️ 已撤销本次套皮写入，可再次应用');
    } catch (err) {
      showToast(`撤销失败：${err?.message || err}`, true);
    }
  });
}


let autoCompressingMem = false;
async function autoCompressChatMemoryIfNeeded(modal) {
  if (autoCompressingMem || currentAbortCtrl) return;
  const route = typeof resolveModuleRoute === 'function'
    ? resolveModuleRoute(cfg, 'card_mod')
    : { memMode: 'disabled', keepRounds: 25 };
  const mode = route.memMode || 'disabled';
  if (mode === 'disabled') return;

  // 严格 x / +x 轮等距工作压缩：只计工作记录，跳过纯闲聊，满 x 轮(2x条)一次性归档并保留 [时间 · 经手人] 标签
  const cycleCount = Math.max(2, (Number(route.keepRounds) || 25) * 2);
  const workMsgs = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
    ? MKW_Personas.extractWorkMessagesForCompression(chatHistory)
    : chatHistory.filter((m) => !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice' && !m._isPureChat && m.routeKind !== 'casual');
  if (workMsgs.length < cycleCount) return;
  const toArchive = workMsgs.slice(0, cycleCount);
  const tagOf = (m) => (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatWorkMsgTagForCompression === 'function')
    ? MKW_Personas.formatWorkMsgTagForCompression(m)
    : (m.role === 'user' ? '[玩家]' : '[策划]');

  if (mode === 'local') {
    const lines = [];
    for (const m of toArchive) {
      const tg = tagOf(m);
      if (m.role === 'user') {
        lines.push(`• ${tg} 指令: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
      } else {
        const opSum = m.parsedOps?.summary ? String(m.parsedOps.summary).replace(/\s+/g, ' ').slice(0, 220) : '';
        const txt = opSum || String(m.content || '').replace(/\s+/g, ' ').slice(0, 220);
        lines.push(`• ${tg} 记录: ${txt}`);
      }
      m.archivedInSummary = true;
    }
    const merged = [chatSummary, lines.join('\n')].filter(Boolean).join('\n');
    chatSummary = typeof trimMemoryLines === 'function' ? trimMemoryLines(merged, 8000) : merged.slice(-8000);
    schedulePersistChatSession();
    if (modal) renderChatLog(modal);
    return;
  }

  // mode === 'ai': 满 x 轮工作对话后走「记忆压缩」专用线路，不强行关流式以兼容假流式中转
  autoCompressingMem = true;
  const cardKeyAtStart = activeChatCardKey;
  try {
    const transcript = toArchive.map((m) => `${tagOf(m)}：${slimHistoricalReply(m.content).slice(0, 2000)}`).join('\n\n');
    const sumPrompt = typeof buildMemoryCompressionMessages === 'function'
      ? buildMemoryCompressionMessages('card_mod', chatSummary, transcript)
      : [
          { role: 'system', content: '你是角色卡工坊工作交接备忘录提炼助手。请将已有备忘与早期工作记录融合重写为高密度中文分点备忘，保留每条记录的 [时间 · 经手人] 标签，后轮覆盖前轮冲突决定。' },
          { role: 'user', content: `${chatSummary ? `【此前已有备忘】\n${chatSummary}\n\n` : ''}【需要压缩归档的早期工作记录】\n${transcript}` },
        ];
    const sender = typeof sendModuleChatCompletion === 'function'
      ? (c, msgs, ov) => sendModuleChatCompletion(c, 'card_mod', msgs, ov)
      : sendChatCompletion;
    const nextMemo = await sender(cfg, sumPrompt, { source: '静默压缩策划工作记忆' });
    if (activeChatCardKey !== cardKeyAtStart) return;
    if (nextMemo && String(nextMemo).trim()) {
      chatSummary = String(nextMemo).trim();
      for (const m of toArchive) m.archivedInSummary = true;
      chatHistory.push({
        role: 'notice',
        isMemNotice: true,
        content: '工作记忆已压缩',
        memNoticeType: 'work',
      });
      schedulePersistChatSession();
      if (modal) renderChatLog(modal);
    }
  } catch {
    // 后台静默压缩失败不打扰用户
  } finally {
    autoCompressingMem = false;
  }
}


function renderApiDiagLogs(modal) {
  const sumEl = modal.querySelector('#tr_api_log_summary');
  const listEl = modal.querySelector('#tr_api_log_list');
  if (!listEl) return;
  const logs = getApiDiagLogs();
  const errCnt = logs.filter((x) => !x.ok).length;
  if (sumEl) {
    sumEl.textContent = errCnt > 0
      ? `📋 请求诊断日志（共 ${logs.length} 条 · ${errCnt} 条异常）`
      : `📋 请求诊断日志（最近 ${logs.length} 条）`;
  }
  const perfArr = Array.isArray(getTopWin()?.__mkwOpenPerfLogs) ? getTopWin().__mkwOpenPerfLogs : [];
  const perfHtml = perfArr.length > 0
    ? `<div style="padding:5px 8px;margin-bottom:6px;border-radius:8px;border:1px dashed var(--tr-bd);background:var(--tr-card);font-size:11px;color:var(--tr-sub);">⏱️ 最近开窗耗时：${perfArr.slice(0, 3).map((p) => `[${p.time} ${p.tab}${p.warm ? '·热' : '·冷'}] 挂载${p.mountMs}ms / 显示${p.showMs}ms / 逻辑${p.syncMs}ms / 首帧${p.paintMs >= 0 ? p.paintMs + 'ms' : '-'}`).join(' ｜ ')}</div>`
    : '';
  if (logs.length === 0) {
    listEl.innerHTML = perfHtml + '<div class="tr-muted" style="font-size:12px;">暂无请求记录。发起套皮、对话或连通性测试后会自动记录状态、finish_reason 与报错详情。</div>';
    return;
  }
  listEl.innerHTML = perfHtml + logs.map((lg) => {
    const dot = lg.ok ? '🟢' : '🔴';
    const secStr = `${(Number(lg.durationMs || 0) / 1000).toFixed(1)}s`;
    const meta = `${esc(lg.status || '-')} · ${secStr} · finish=${esc(lg.finishReason || '-')} · 正文${lg.replyLen || 0}字${lg.reasoningLen ? ` · 思考${lg.reasoningLen}字` : ''}`;
    const diagHtml = lg.diagnosis
      ? `<div style="margin-top:3px;color:${lg.ok ? 'var(--tr-sub)' : '#ef4444'};font-weight:600;font-size:11.5px;">💡 ${esc(lg.diagnosis)}</div>`
      : '';
    const rawHtml = lg.rawSnippet
      ? `<details style="margin-top:4px;"><summary style="cursor:pointer;font-size:11px;color:var(--tr-muted);">查看原始返回片段</summary><pre style="margin:4px 0 0;padding:6px;border-radius:6px;background:var(--tr-card);border:1px solid var(--tr-bd);font-size:10.5px;white-space:pre-wrap;word-break:break-all;max-height:130px;overflow-y:auto;">${esc(lg.rawSnippet)}</pre></details>`
      : '';
    return `
      <details class="tr-api-log-item">
        <summary style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;list-style:none;user-select:none;">
          <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${dot} [${esc(lg.time)}] ${esc(lg.source || '请求')} · ${esc(lg.model || '-')}</span>
          <span class="tr-muted" style="font-size:10.5px;flex-shrink:0;">${esc(lg.status || '-')} · ${secStr} ▾</span>
        </summary>
        <div style="margin-top:5px;padding-top:5px;border-top:1px dashed var(--tr-bd);">
          <div class="tr-muted" style="font-size:11px;">${meta} · 约${Math.round((lg.approxChars || 0) / 2)} tok</div>
          ${diagHtml}
          ${rawHtml}
        </div>
      </details>`;
  }).join('');
}

function syncVersionBadgeUI() {
  try {
    if (typeof window.__MKW_SYNC_VER_UI__ === 'function') window.__MKW_SYNC_VER_UI__();
  } catch {}
}
