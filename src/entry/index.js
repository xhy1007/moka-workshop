// ===== src/entry/index.js =====
/**
 * 幕后工坊 入口文件（兼容 SillyTavern、TT酒馆及 ACU 可视化前端）
 * 默认仅挂载聊天框左侧魔法棒（#extensionsMenu），可在顶栏版本号浮层中自由开启输入框旁图标或贴边半球悬浮球（至少保留 1 个入口）
 */

let bootTimer = null;
let bootObs = null;
let cardWatchTimer = null;
let cardSwitchDelayTimer = null;
let updateCheckTimer = null;
let orbAutoDockTimer = null;
let orbResizeCleanup = null;
let sealDelayTimer = null;
let sealIdleId = null;
let firstWatchTimer = null;
let obsTimeoutTimer = null;
let visWakeSyncTimer = null;
let bootObsThrottleTimer = null;
let lastWatchedAvatar = '';
const hostCleanupFns = [];
const lifecycleVisDocs = [];
const lifecyclePageHideWins = [];

function registerHostListener(es, eventName, fn) {
  if (!es || typeof es.on !== 'function' || !eventName) return false;
  es.on(eventName, fn);
  hostCleanupFns.push(() => {
    try {
      if (typeof es.removeListener === 'function') es.removeListener(eventName, fn);
      else if (typeof es.off === 'function') es.off(eventName, fn);
    } catch {}
  });
  return true;
}

function registerHelperEvent(eon, eventName, fn) {
  if (typeof eon !== 'function' || !eventName) return false;
  const ret = eon(eventName, fn);
  hostCleanupFns.push(() => {
    try {
      if (ret && typeof ret.stop === 'function') { ret.stop(); return; }
      const rem = (typeof eventRemoveListener === 'function' ? eventRemoveListener : null) || getTopWin()?.eventRemoveListener;
      if (typeof rem === 'function') rem(eventName, fn);
    } catch {}
  });
  return true;
}

function getEntryPrefs() {
  const raw = (cfg && cfg.ui && cfg.ui.entries && typeof cfg.ui.entries === 'object') ? cfg.ui.entries : {};
  const prefs = {
    wand: raw.wand !== undefined ? Boolean(raw.wand) : true,
    orb: raw.orb !== undefined ? Boolean(raw.orb) : false,
  };
  if (!prefs.wand && !prefs.orb) {
    prefs.wand = true;
  }
  return prefs;
}

function setEntryPref(key, enabled) {
  if (!['wand', 'orb'].includes(key)) return { ok: false, reason: '未知入口项' };
  const cur = getEntryPrefs();
  const nextVal = Boolean(enabled);
  const next = { ...cur, [key]: nextVal };
  if (!next.wand && !next.orb) {
    return { ok: false, reason: '至少保留 1 个入口，防止关闭后无法呼出幕后工坊' };
  }
  try {
    if (typeof updateConfig === 'function') {
      cfg = updateConfig((draft) => {
        if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
        draft.ui.entries = next;
      }, { fieldGroup: 'ui' });
    } else {
      if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
      cfg.ui.entries = next;
      saveConfig(cfg);
    }
  } catch (err) { storageWarning('setEntryPref', err); }
  syncWorkshopEntries();
  return { ok: true, entries: next };
}

function getOrbPosPref() {
  const raw = (cfg && cfg.ui && cfg.ui.orbPos && typeof cfg.ui.orbPos === 'object') ? cfg.ui.orbPos : {};
  const side = raw.side === 'left' ? 'left' : 'right';
  const topPct = Number.isFinite(Number(raw.topPct)) ? Math.max(10, Math.min(86, Number(raw.topPct))) : 68;
  return { side, topPct };
}

function saveOrbPosPref(side, topPct) {
  const nextOrbPos = {
    side: side === 'left' ? 'left' : 'right',
    topPct: Math.max(10, Math.min(86, Math.round(Number(topPct) || 68))),
  };
  try {
    if (typeof updateConfig === 'function') {
      cfg = updateConfig((draft) => {
        if (!draft.ui || typeof draft.ui !== 'object') draft.ui = {};
        draft.ui.orbPos = nextOrbPos;
      }, { fieldGroup: 'ui' });
    } else {
      if (!cfg.ui || typeof cfg.ui !== 'object') cfg.ui = {};
      cfg.ui.orbPos = nextOrbPos;
      saveConfig(cfg);
    }
  } catch (err) { storageWarning('saveOrbPosPref', err); }
}

function scheduleCardSwitchSeal(emitSwitchEvent = true) {
  if (disposed) return;
  try { if (typeof resetWbClearConfirm === 'function') resetWbClearConfirm(); } catch {}
  try {
    const mdNow = getTopWin().document.getElementById(MODAL_ID);
    const bdNow = getTopWin().document.getElementById(BACKDROP_ID);
    if (mdNow && bdNow && bdNow.classList.contains('open') && typeof syncCardChatSession === 'function') {
      syncCardChatSession(mdNow);
    }
  } catch {}
  if (cardSwitchDelayTimer) clearTimeout(cardSwitchDelayTimer);
  cardSwitchDelayTimer = setTimeout(() => {
    cardSwitchDelayTimer = null;
    if (disposed) return;
    if (emitSwitchEvent) {
      try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('host:card_changed'); } catch {}
    }
    const md = getTopWin().document.getElementById(MODAL_ID);
    const bd = getTopWin().document.getElementById(BACKDROP_ID);
    const isModalOpen = Boolean(md && bd && bd.classList.contains('open'));
    if (isModalOpen) {
      const tw = getTopWin();
      const ric = tw?.requestIdleCallback;
      const cic = tw?.cancelIdleCallback;
      if (sealIdleId !== null && typeof cic === 'function') { try { cic(sealIdleId); } catch {} sealIdleId = null; }
      const runSeal = () => { sealIdleId = null; if (disposed) return; try { autoSealOriginBackupIfNeeded(md); } catch {} };
      if (typeof ric === 'function') sealIdleId = ric(runSeal, { timeout: 3500 });
      else { if (sealDelayTimer) clearTimeout(sealDelayTimer); sealDelayTimer = setTimeout(() => { sealDelayTimer = null; runSeal(); }, 1500); }
    }
    if (cfg?.taopiTargetMode === 'global') {
      syncGlobalTaopiBookActivation();
    }
    if (isModalOpen) {
      syncCardChatSession(md);
      refreshAllViews();
    }
  }, 700);
}

function checkWatchedAvatarChange() {
  if (disposed) return;
  try {
    const curKey = typeof getCurrentCharacterKeyFast === 'function'
      ? getCurrentCharacterKeyFast()
      : '';
    if (curKey && curKey !== lastWatchedAvatar) {
      const hadPrev = Boolean(lastWatchedAvatar);
      lastWatchedAvatar = curKey;
      scheduleCardSwitchSeal(hadPrev);
    }
  } catch {}
}

function onWorkshopVisibilityChange(ev) {
  if (disposed) return;
  let doc = null;
  try {
    doc = (ev && ev.currentTarget && typeof ev.currentTarget.visibilityState === 'string')
      ? ev.currentTarget
      : (getTopWin()?.document || document);
  } catch {
    doc = typeof document !== 'undefined' ? document : null;
  }
  if (!doc) return;
  try {
    if (doc.visibilityState === 'hidden') {
      if (typeof flushPendingStSettingsSync === 'function') flushPendingStSettingsSync();
    } else if (doc.visibilityState === 'visible') {
      if (visWakeSyncTimer) clearTimeout(visWakeSyncTimer);
      visWakeSyncTimer = setTimeout(() => {
        visWakeSyncTimer = null;
        if (disposed) return;
        try {
          if (typeof syncAllCloudStateFromHost === 'function') {
            const res = syncAllCloudStateFromHost();
        if (res?.tombstoneApplied) {
          if (typeof loadConfig === 'function') cfg = loadConfig();
          if (typeof MKW_EventBus !== 'undefined') {
            MKW_EventBus.emit('config:synced', cfg);
            MKW_EventBus.emit('cloudState:synced', res);
          }
        } else if (res?.updated) {
          if (typeof loadConfig === 'function') cfg = loadConfig();
          if (typeof MKW_EventBus !== 'undefined') {
            MKW_EventBus.emit('config:synced', res.cfg || cfg);
            MKW_EventBus.emit('cloudState:synced', res);
          }
        }
      } else if (typeof syncConfigFromHost === 'function') {
        const res = syncConfigFromHost();
        if (res?.updated) {
          if (res.cfg && typeof cfg !== 'undefined') cfg = res.cfg;
          else if (typeof loadConfig === 'function') cfg = loadConfig();
          if (typeof MKW_EventBus !== 'undefined') {
            MKW_EventBus.emit('config:synced', res.cfg || cfg);
            MKW_EventBus.emit('cloudState:synced', res);
          }
        }
      }
        } catch (err) { storageWarning('onWorkshopVisibilityChange', err); }
      }, 320);
    }
  } catch (err) { storageWarning('onWorkshopVisibilityChange', err); }
}

function onWorkshopPageHide() {
  try {
    if (typeof flushPendingStSettingsSync === 'function') flushPendingStSettingsSync();
  } catch (err) { storageWarning('onWorkshopPageHide', err); }
  disposeWorkshop();
}

function bindWorkshopVisibilityListeners() {
  if (disposed || lifecycleVisDocs.length > 0) return;
  try {
    const topDoc = getTopWin()?.document;
    if (topDoc && typeof topDoc.addEventListener === 'function') {
      topDoc.addEventListener('visibilitychange', onWorkshopVisibilityChange);
      lifecycleVisDocs.push(topDoc);
    }
  } catch {}
  try {
    if (typeof document !== 'undefined' && document && !lifecycleVisDocs.includes(document) && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onWorkshopVisibilityChange);
      lifecycleVisDocs.push(document);
    }
  } catch {}
}

function disposeWorkshop() {
  if (disposed) return;
  disposed = true;
  try { if (typeof flushPendingStSettingsSync === 'function') flushPendingStSettingsSync(); } catch {}
  if (bootTimer) { clearInterval(bootTimer); bootTimer = null; }
  try { albRevokeThumbs(true); albRevokeFull(); } catch {}
  if (cardWatchTimer) { clearInterval(cardWatchTimer); cardWatchTimer = null; }
  if (cardSwitchDelayTimer) { clearTimeout(cardSwitchDelayTimer); cardSwitchDelayTimer = null; }
  if (updateCheckTimer) { clearTimeout(updateCheckTimer); updateCheckTimer = null; }
  if (orbAutoDockTimer) { clearTimeout(orbAutoDockTimer); orbAutoDockTimer = null; }
  if (sealDelayTimer) { clearTimeout(sealDelayTimer); sealDelayTimer = null; }
  if (sealIdleId !== null) { try { getTopWin()?.cancelIdleCallback?.(sealIdleId); } catch {} sealIdleId = null; }
  if (firstWatchTimer) { clearTimeout(firstWatchTimer); firstWatchTimer = null; }
  if (obsTimeoutTimer) { clearTimeout(obsTimeoutTimer); obsTimeoutTimer = null; }
  if (visWakeSyncTimer) { clearTimeout(visWakeSyncTimer); visWakeSyncTimer = null; }
  if (bootObsThrottleTimer) { clearTimeout(bootObsThrottleTimer); bootObsThrottleTimer = null; }
  if (typeof orbResizeCleanup === 'function') { try { orbResizeCleanup(); } catch {} orbResizeCleanup = null; }
  while (lifecycleVisDocs.length > 0) {
    const d = lifecycleVisDocs.pop();
    try { d.removeEventListener('visibilitychange', onWorkshopVisibilityChange); } catch {}
  }
  while (lifecyclePageHideWins.length > 0) {
    const w = lifecyclePageHideWins.pop();
    try { w.removeEventListener('pagehide', onWorkshopPageHide); } catch {}
  }
  try { window.removeEventListener('pagehide', onWorkshopPageHide); } catch {}
  try {
    const tw = getTopWin();
    if (tw && tw !== window) tw.removeEventListener('pagehide', onWorkshopPageHide);
    if (tw?.document) tw.document.removeEventListener('visibilitychange', onWorkshopVisibilityChange);
  } catch {}
  try { document.removeEventListener('visibilitychange', onWorkshopVisibilityChange); } catch {}
  try { document.removeEventListener('DOMContentLoaded', boot); } catch {}
  if (bootObs) { try { bootObs.disconnect(); } catch {} bootObs = null; }
  if (workbenchSlimbarObserver) { try { workbenchSlimbarObserver.disconnect(); } catch {} workbenchSlimbarObserver = null; }
  while (hostCleanupFns.length > 0) {
    const fn = hostCleanupFns.pop();
    try { fn(); } catch {}
  }
  try { if (typeof unbindWorldbookCacheEventSync === 'function') unbindWorldbookCacheEventSync(); } catch {}
  try { if (typeof unbindConfigStorageListener === 'function') unbindConfigStorageListener(); } catch {}
  try { if (typeof cancelIdlePersonaHydration === 'function') cancelIdlePersonaHydration(); } catch {}
  try { if (typeof cancelIdleUnloadLocalKb === 'function') cancelIdleUnloadLocalKb(); } catch {}
  try { if (typeof MKW_StudioWorkspace !== 'undefined') MKW_StudioWorkspace.dispose?.(); } catch {}
  try { if (typeof MKW_Updater !== 'undefined') MKW_Updater.dispose?.(); } catch {}
  try { if (typeof MKW_Personas !== 'undefined') MKW_Personas.dispose?.(); } catch {}
  try { if (typeof disposeWorkbenchListeners === 'function') disposeWorkbenchListeners(); } catch {}
  try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.flush?.(); } catch {}
  try { if (typeof closeSharedLocalDB === 'function') closeSharedLocalDB(); } catch {}
  try { if (typeof closeSharedAlbumDB === 'function') closeSharedAlbumDB(); } catch {}
  try { if (typeof MKW_WorkbenchPrewarm !== 'undefined') MKW_WorkbenchPrewarm.dispose?.(); } catch {}
  try { if (typeof MKW_AutoDiag !== 'undefined') { MKW_AutoDiag.dispose?.(); MKW_AutoDiag.cancelOrAbort?.({ silent: true }); MKW_AutoDiag.restoreMvuButtons?.(); } } catch {}
  try { if (typeof MKW_AutoDiagPill !== 'undefined') MKW_AutoDiagPill.destroy?.(); } catch {}
  try { if (typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.dispose?.(); } catch {}
  try {
    const topDoc = getTopWin().document;
    for (const id of [BACKDROP_ID, TOAST_ID, MENU_ITEM_ID, INPUT_BTN_ID, FLOAT_ORB_ID, 'mkw_ad_float_pill', 'trtp_wn_inline_style']) {
      const el = topDoc.getElementById(id);
      if (el) el.remove();
    }
  } catch {}
}

function mountMagicWandMenuItem() {
  if (disposed) return true;
  const topDoc = getTopWin().document;
  const existing = topDoc.getElementById(MENU_ITEM_ID);
  const prefs = getEntryPrefs();
  if (!prefs.wand) {
    if (existing) existing.remove();
    return true;
  }
  const menu = topDoc.getElementById('extensionsMenu');
  if (!menu) return false;
  if (existing) return true;

  const item = topDoc.createElement('div');
  item.id = MENU_ITEM_ID;
  item.className = 'list-group-item flex-container flexGap5 interactable';
  item.style.cursor = 'pointer';
  item.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles" style="color:#C9A96E;"></i><span>${EXT_NAME}</span>`;
  item.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleModal();
  });
  menu.appendChild(item);
  return true;
}

function cleanupLegacyInputBarButton() {
  try {
    const existing = getTopWin().document.getElementById(INPUT_BTN_ID);
    if (existing) existing.remove();
  } catch {}
  return true;
}

function mountFloatingOrb() {
  if (disposed) return true;
  const topWin = getTopWin();
  const topDoc = topWin.document;
  const existing = topDoc.getElementById(FLOAT_ORB_ID);
  const prefs = getEntryPrefs();
  if (!prefs.orb) {
    if (orbAutoDockTimer) { clearTimeout(orbAutoDockTimer); orbAutoDockTimer = null; }
    if (typeof orbResizeCleanup === 'function') { try { orbResizeCleanup(); } catch {} orbResizeCleanup = null; }
    if (existing) existing.remove();
    return true;
  }
  if (!topDoc.body) return false;
  if (existing) return true;

  const orb = topDoc.createElement('div');
  orb.id = FLOAT_ORB_ID;
  orb.className = 'trtp-float-orb';
  orb.setAttribute('role', 'button');
  orb.setAttribute('tabindex', '0');
  orb.setAttribute('aria-label', '打开幕后工坊');
  orb.setAttribute('title', `${EXT_NAME}（单点呼出，拖动可换侧或调高度）`);
  orb.innerHTML = `<span class="trtp-float-orb-ico"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3L14.2 9.8L21 12L14.2 14.2L12 21L9.8 14.2L3 12L9.8 9.8Z"/></svg><span class="trtp-float-orb-dot"></span></span>`;

  let pos = getOrbPosPref();
  let dragState = null;

  const getOrbVerticalBounds = (vh) => {
    let safeTop = 0;
    let safeBottom = 0;
    try {
      if (typeof getSafeAreaInsetsPx === 'function') {
        const insets = getSafeAreaInsetsPx();
        safeTop = Number(insets?.safeTop) || 0;
        safeBottom = Number(insets?.safeBottom) || 0;
      }
      const rootCs = topWin.getComputedStyle?.(topDoc.documentElement);
      const ttTop = parseFloat(rootCs?.getPropertyValue?.('--tt-inset-top')) || 0;
      const ttBottom = parseFloat(rootCs?.getPropertyValue?.('--tt-inset-bottom')) || 0;
      safeTop = Math.max(safeTop, Math.min(64, Math.max(0, Math.round(ttTop))));
      safeBottom = Math.max(safeBottom, Math.min(48, Math.max(0, Math.round(ttBottom))));
    } catch {}
    const minTop = Math.max(48, safeTop + 12);
    const maxTop = Math.max(minTop, vh - 72 - safeBottom);
    return { minTop, maxTop };
  };

  const applyOrbPosition = () => {
    const vh = Math.max(240, topWin.innerHeight || 640);
    const vw = Math.max(240, topWin.innerWidth || 390);
    const { minTop, maxTop } = getOrbVerticalBounds(vh);
    let safeLeft = 0;
    let safeRight = 0;
    try {
      if (typeof getSafeAreaInsetsPx === 'function') {
        const insets = getSafeAreaInsetsPx();
        safeLeft = Math.max(0, Number(insets?.safeLeft) || 0);
        safeRight = Math.max(0, Number(insets?.safeRight) || 0);
      }
    } catch {}
    const topPx = Math.max(minTop, Math.min(maxTop, Math.round((pos.topPct / 100) * vh)));
    orb.style.top = `${topPx}px`;
    orb.classList.remove('dock-left', 'dock-right');
    if (pos.side === 'left') {
      orb.classList.add('dock-left');
      orb.style.left = `${safeLeft}px`;
    } else {
      orb.classList.add('dock-right');
      orb.style.left = `${Math.max(safeLeft, vw - safeRight - 22)}px`;
    }
  };

  orb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      e.stopPropagation();
      toggleModal();
    }
  });

  orb.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (!Number.isFinite(e?.clientX) || !Number.isFinite(e?.clientY)) return;
    e.stopPropagation();
    if (orbAutoDockTimer) { clearTimeout(orbAutoDockTimer); orbAutoDockTimer = null; }
    try { orb.setPointerCapture(e.pointerId); } catch {}
    const rect = orb.getBoundingClientRect();
    dragState = {
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      moved: false,
    };
    orb.classList.add('is-dragging');
  });

  orb.addEventListener('pointermove', (e) => {
    if (!dragState) return;
    if (!Number.isFinite(e?.clientX) || !Number.isFinite(e?.clientY)) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (Math.hypot(dx, dy) > 6) dragState.moved = true;
    if (!dragState.moved) return;
    const vw = Math.max(240, topWin.innerWidth || 390);
    const vh = Math.max(240, topWin.innerHeight || 640);
    const { minTop, maxTop } = getOrbVerticalBounds(vh);
    const rawX = e.clientX - (Number.isFinite(dragState.offsetX) ? dragState.offsetX : 11);
    const rawY = e.clientY - (Number.isFinite(dragState.offsetY) ? dragState.offsetY : 25);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return;
    const x = Math.max(0, Math.min(vw - 22, rawX));
    const y = Math.max(minTop, Math.min(maxTop, rawY));
    orb.style.left = `${x}px`;
    orb.style.top = `${y}px`;
  });

  const finishDrag = (e) => {
    if (!dragState) return;
    const moved = dragState.moved;
    dragState = null;
    orb.classList.remove('is-dragging');

    if (!moved) {
      toggleModal();
      return;
    }

    const vw = Math.max(240, topWin.innerWidth || 390);
    const vh = Math.max(240, topWin.innerHeight || 640);
    const rect = orb.getBoundingClientRect();
    const rawCenterX = Number.isFinite(e?.clientX) ? e.clientX : (Number.isFinite(rect.left) ? rect.left + 11 : vw);
    const rawTop = Number.isFinite(rect.top) ? rect.top : Math.round((pos.topPct / 100) * vh);
    pos.side = rawCenterX < vw / 2 ? 'left' : 'right';
    const nextPct = Math.round((rawTop / vh) * 100);
    pos.topPct = Number.isFinite(nextPct) ? Math.max(10, Math.min(86, nextPct)) : 68;
    saveOrbPosPref(pos.side, pos.topPct);
    applyOrbPosition();
  };

  orb.addEventListener('pointerup', finishDrag);
  orb.addEventListener('pointercancel', finishDrag);

  const onResize = () => { if (!disposed && !dragState) applyOrbPosition(); };
  if (typeof orbResizeCleanup === 'function') { try { orbResizeCleanup(); } catch {} }
  topWin.addEventListener('resize', onResize);
  orbResizeCleanup = () => { try { topWin.removeEventListener('resize', onResize); } catch {} };

  topDoc.body.appendChild(orb);
  applyOrbPosition();
  return true;
}

function syncWorkshopEntries() {
  cleanupLegacyInputBarButton();
  const okWand = mountMagicWandMenuItem();
  const okOrb = mountFloatingOrb();
  return okWand && okOrb;
}

let helperBtnBound = false;
function bindHelperScriptButton() {
  if (helperBtnBound || disposed) return;
  try {
    const gbe = typeof getButtonEvent === 'function' ? getButtonEvent : getTopWin()?.getButtonEvent;
    const eon = typeof eventOn === 'function' ? eventOn : getTopWin()?.eventOn;
    if (typeof gbe === 'function' && typeof eon === 'function') {
      const candidateNames = new Set([
        '幕后工坊',
        EXT_NAME,
        '🪄 幕后工坊',
        `🪄 ${EXT_NAME}`,
      ]);
      // 兼容旧版带版本号的酒馆助手按钮（热更新后按钮名仍可能是旧版本号）
      for (let p = 6; p <= 20; p++) {
        candidateNames.add(`🪄 幕后工坊1.9.${p}`);
      }
      const boundEvents = new Set();
      let anyBound = false;
      for (const btnName of candidateNames) {
        try {
          const evName = gbe(btnName);
          if (evName && !boundEvents.has(evName)) {
            boundEvents.add(evName);
            anyBound = true;
            registerHelperEvent(eon, evName, () => { if (!disposed) toggleModal(); });
          }
        } catch {}
      }
      if (anyBound) helperBtnBound = true;
    }
  } catch {}
}

function bindHostCardSwitchWatcher() {
  if (disposed) return;
  let boundChatViaEs = false;
  const onHostSwitch = () => { if (!disposed) scheduleCardSwitchSeal(); };
  try {
    const ctx = getSTContext();
    const es = ctx?.eventSource || getTopWin()?.eventSource;
    const et = ctx?.event_types || getTopWin()?.event_types;
    if (es && typeof es.on === 'function' && et) {
      if (et.CHAT_CHANGED) boundChatViaEs = registerHostListener(es, et.CHAT_CHANGED, onHostSwitch);
      if (et.CHARACTER_SELECTED) registerHostListener(es, et.CHARACTER_SELECTED, onHostSwitch);
    }
  } catch {}
  if (!boundChatViaEs) {
    try {
      const eon = typeof eventOn === 'function' ? eventOn : getTopWin()?.eventOn;
      if (typeof eon === 'function') {
        registerHelperEvent(eon, 'chat_changed', onHostSwitch);
      }
    } catch {}
  }
  if (!cardWatchTimer) {
    // 仅做轻量 avatar/name 兜底检查（0 深拷贝、0 变量读取），间隔 5 秒
    cardWatchTimer = setInterval(() => {
      if (!getTopWin().document.hidden) checkWatchedAvatarChange();
    }, 5000);
  }
  if (firstWatchTimer) clearTimeout(firstWatchTimer);
  firstWatchTimer = setTimeout(() => { firstWatchTimer = null; checkWatchedAvatarChange(); }, 1200);
}

function scheduleSilentUpdateCheck() {
  if (disposed || typeof MKW_Updater === 'undefined') return;
  try {
    const tw = getTopWin();
    if (tw?.__MKW_TEST_MODE__) return;
    const fetchFn = tw?.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') return;
  } catch { return; }
  if (updateCheckTimer) clearTimeout(updateCheckTimer);
  updateCheckTimer = setTimeout(() => {
    updateCheckTimer = null;
    if (disposed) return;
    MKW_Updater.checkForUpdate({ force: false, timeoutMs: 4500 })
      .then(() => {
        if (disposed) return;
        try {
          if (typeof syncVersionBadgeUI === 'function') syncVersionBadgeUI();
        } catch {}
      })
      .catch(() => {});
  }, 3500);
}

function finishBoot() {
  if (disposed) return;
  try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.resetOnHostBoot(); } catch {}
  try { if (typeof loadConfigFromIDB === 'function') loadConfigFromIDB().catch(() => {}); } catch {}
  try { if (typeof registerDiagAssistantPlugin === 'function') registerDiagAssistantPlugin(); } catch (e) { console.warn(e); }
  try { if (typeof MKW_AutoDiag !== 'undefined') MKW_AutoDiag.bindAutoListener?.(); } catch (e) { console.warn(e); }
  try { if (typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.init?.(); } catch (e) { console.warn(e); }
  try { if (typeof MKW_WorkbenchPrewarm !== 'undefined') MKW_WorkbenchPrewarm.init?.(); } catch (e) { console.warn(e); }
  try {
    if (typeof syncAllCloudStateFromHost === 'function') {
      const res = syncAllCloudStateFromHost();
      if (res?.updated || res?.tombstoneApplied) {
        if (typeof loadConfig === 'function') cfg = loadConfig();
      }
    }
  } catch {}
  if (disposed) return;
  bindWorkshopVisibilityListeners();
  bindHelperScriptButton();
  bindHostCardSwitchWatcher();
  try { if (typeof bindWorldbookCacheEventSync === 'function') bindWorldbookCacheEventSync(); } catch {}
  scheduleSilentUpdateCheck();
  if (syncWorkshopEntries()) return;

  // 低配设备首屏可能超过 16 秒：补充酒馆事件驱动的挂载重试
  try {
    const retryMount = () => { try { if (!disposed) syncWorkshopEntries(); } catch {} };
    const tw = getTopWin();
    const es = tw?.eventSource || (typeof eventSource !== 'undefined' ? eventSource : null);
    if (es && typeof es.on === 'function') {
      for (const evName of ['APP_READY', 'EXTENSIONS_FIRST_LOAD', 'app_ready', 'extensions_first_load']) registerHostListener(es, evName, retryMount);
    }
    if (typeof eventOn === 'function') {
      for (const evName of ['APP_READY', 'EXTENSIONS_FIRST_LOAD', 'app_ready', 'extensions_first_load']) registerHelperEvent(eventOn, evName, retryMount);
    }
  } catch {}

  let tries = 0;
  bootTimer = setInterval(() => {
    tries += 1;
    try { if (typeof MKW_AutoDiag !== 'undefined') MKW_AutoDiag.bindAutoListener?.(); } catch {}
    if (disposed || syncWorkshopEntries() || tries >= 40) {
      clearInterval(bootTimer);
      bootTimer = null;
    }
  }, 400);

  try {
    const topDoc = getTopWin().document;
    bootObs = new MutationObserver(() => {
      if (disposed) {
        if (bootObs) { bootObs.disconnect(); bootObs = null; }
        return;
      }
      if (bootObsThrottleTimer) return;
      bootObsThrottleTimer = setTimeout(() => {
        bootObsThrottleTimer = null;
        if (disposed || syncWorkshopEntries()) {
          if (bootObs) { bootObs.disconnect(); bootObs = null; }
        }
      }, 150);
    });
    if (topDoc.body) {
      bootObs.observe(topDoc.body, { childList: true, subtree: true });
      if (obsTimeoutTimer) clearTimeout(obsTimeoutTimer);
      obsTimeoutTimer = setTimeout(() => { obsTimeoutTimer = null; if (bootObsThrottleTimer) { clearTimeout(bootObsThrottleTimer); bootObsThrottleTimer = null; } if (bootObs) { bootObs.disconnect(); bootObs = null; } }, 8000);
    }
  } catch {}
}

function boot() {
  if (disposed) return;
  try {
    const canTryHotBoot = typeof MKW_Updater !== 'undefined'
      && typeof MKW_Updater.hasNewerCachedHotBoot === 'function'
      && MKW_Updater.hasNewerCachedHotBoot()
      && typeof MKW_Updater.tryHotBootCachedBundle === 'function';
    if (canTryHotBoot) {
      MKW_Updater.tryHotBootCachedBundle()
        .then((hotBooted) => {
          if (!hotBooted) {
            if (!disposed) finishBoot();
            return;
          }
          // 异步兜底：确认新版确实完成了启动与入口挂载，否则回退当前原生版本
          setTimeout(() => {
            try {
              const host = getTopWin();
              const doc = host.document;
              const hasEntry = Boolean(
                (typeof MENU_ITEM_ID !== 'undefined' && doc.getElementById(MENU_ITEM_ID)) ||
                (typeof FLOAT_ORB_ID !== 'undefined' && doc.getElementById(FLOAT_ORB_ID))
              );
              const styleAlive = Boolean(doc.getElementById('trtp_wn_inline_style'));
              if (!hasEntry || !styleAlive) {
                console.warn('[幕后工坊] 热启动后未检测到有效入口/样式，已回退原生版本');
                try { delete host.__MKW_HOT_BOOT_ACTIVE__; } catch {}
                try { host.localStorage?.removeItem('st_mkw_hot_boot_ver_v1'); } catch {}
                disposed = false;
                try { injectInlineStyle(); } catch {}
                try { host.__trtpWanengDispose = disposeWorkshop; } catch {}
                finishBoot();
              }
            } catch {}
          }, 2000);
        })
        .catch(() => {
          if (!disposed) finishBoot();
        });
      return;
    }
  } catch {}
  finishBoot();
}

try {
  const host = getTopWin();
  // 旧实例已由 bundle 顶部（组装器注入的启动段）先销毁，此处只登记新实例句柄
  host.__trtpWanengDispose = disposeWorkshop;
  window.addEventListener('pagehide', onWorkshopPageHide, { once: true });
  lifecyclePageHideWins.push(window);
  if (host && host !== window && typeof host.addEventListener === 'function') {
    host.addEventListener('pagehide', onWorkshopPageHide, { once: true });
    lifecyclePageHideWins.push(host);
  }
} catch {}

if (typeof jQuery === 'function') {
  jQuery(() => boot());
} else if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
