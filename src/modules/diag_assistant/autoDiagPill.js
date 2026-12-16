// ===== src/modules/diag_assistant/autoDiagPill.js =====
// 💊 后台自动诊断灵动悬浮胶囊（1s弹出 + 2s缓冲可取消 + 长按文字自由拖动并记住位置 + 非阻塞）
const MKW_AutoDiagPill = (function () {
  const PILL_ID = 'mkw_ad_float_pill';
  const POS_KEY = 'mkw_ad_pill_pos_v1';
  const LONG_PRESS_MS = 320;
  const MOVE_TOLERANCE = 8;

  let currentState = 'idle'; // 'idle' | 'countdown' | 'running' | 'success' | 'cancelled' | 'error'
  let hideTimer = null;
  let onCancelCb = null;
  let onOpenCb = null;
  let resizeBound = false;
  let resizeHandler = null;
  let cleanupDragListeners = null;

  function getSafeStorage() {
    try {
      const hostStorage = getHostWin()?.localStorage;
      if (hostStorage) return hostStorage;
    } catch (err) { storageWarning('getSafeStorage', err); }
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  }

  function safeStorageGet(key) {
    try {
      const st = getSafeStorage();
      return st ? st.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      const st = getSafeStorage();
      if (st) st.setItem(key, val);
      return Boolean(st);
    } catch {
      return false;
    }
  }

  function safeStorageRemove(key) {
    try {
      const st = getSafeStorage();
      if (st) st.removeItem(key);
      return Boolean(st);
    } catch {
      return false;
    }
  }

  function getHostWin() {
    return typeof getTopWin === 'function' ? getTopWin() : window;
  }

  function getHostDoc() {
    return getHostWin().document;
  }

  function loadSavedPos() {
    try {
      const raw = safeStorageGet(POS_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      const xRatio = Number(obj.xRatio);
      const yRatio = Number(obj.yRatio);
      if (Number.isFinite(xRatio) && Number.isFinite(yRatio)) {
        return {
          xRatio: Math.max(0, Math.min(1, xRatio)),
          yRatio: Math.max(0, Math.min(1, yRatio)),
          left: Number.isFinite(Number(obj.left)) ? Number(obj.left) : null,
          top: Number.isFinite(Number(obj.top)) ? Number(obj.top) : null
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  function getSafeTopInset() {
    try {
      const win = getHostWin();
      const doc = getHostDoc();
      if (!doc?.body) return 0;
      const probe = doc.createElement('div');
      probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top, 0px);padding-top:constant(safe-area-inset-top);visibility:hidden;pointer-events:none;';
      doc.body.appendChild(probe);
      const cs = win.getComputedStyle ? win.getComputedStyle(probe) : null;
      const h = (parseFloat(cs?.height) || 0) || (parseFloat(cs?.paddingTop) || 0);
      probe.remove();
      return Number.isFinite(h) && h > 0 ? Math.ceil(h) : 0;
    } catch {
      return 0;
    }
  }

  function getSafeBottomInset() {
    try {
      const win = getHostWin();
      const doc = getHostDoc();
      if (!doc?.body) return 0;
      const probe = doc.createElement('div');
      probe.style.cssText = 'position:fixed;bottom:0;left:0;width:0;height:env(safe-area-inset-bottom, 0px);padding-bottom:constant(safe-area-inset-bottom);visibility:hidden;pointer-events:none;';
      doc.body.appendChild(probe);
      const cs = win.getComputedStyle ? win.getComputedStyle(probe) : null;
      const h = (parseFloat(cs?.height) || 0) || (parseFloat(cs?.paddingBottom) || 0);
      probe.remove();
      return Number.isFinite(h) && h > 0 ? Math.ceil(h) : 0;
    } catch {
      return 0;
    }
  }

  function formatSafeTopCss(topPx) {
    const px = Math.round(Number(topPx) || 8);
    return `max(${px}px, calc(8px + env(safe-area-inset-top, 0px)))`;
  }

  function parseTopPx(styleTop) {
    const s = String(styleTop || '');
    const m = s.match(/(-?\d+(?:\.\d+)?)px/);
    return m ? parseFloat(m[1]) : parseFloat(s);
  }

  function savePos(left, top, pillW, pillH) {
    try {
      const win = getHostWin();
      const vw = Number(win.innerWidth) || 390;
      const vh = Number(win.innerHeight) || 844;
      const w = Number.isFinite(Number(pillW)) && Number(pillW) > 0 ? Number(pillW) : 156;
      const h = Number.isFinite(Number(pillH)) && Number(pillH) > 0 ? Number(pillH) : 32;
      const minTop = Math.max(8, getSafeTopInset() + 8);
      const minBottom = Math.max(8, getSafeBottomInset() + 8);
      const maxX = Math.max(1, vw - w - 16);
      const maxY = Math.max(1, vh - h - minTop - minBottom);
      const clamped = clampCoords(
        Number.isFinite(Number(left)) ? Number(left) : Math.round((vw - w) / 2),
        Number.isFinite(Number(top)) ? Number(top) : getDefaultTop(),
        w,
        h
      );
      const xRatio = Math.max(0, Math.min(1, (clamped.left - 8) / maxX));
      const yRatio = Math.max(0, Math.min(1, (clamped.top - minTop) / maxY));
      safeStorageSet(POS_KEY, JSON.stringify({
        xRatio: Number(xRatio.toFixed(4)),
        yRatio: Number(yRatio.toFixed(4)),
        left: clamped.left,
        top: clamped.top
      }));
    } catch (err) { storageWarning('savePos', err); }
  }

  function resetPos() {
    safeStorageRemove(POS_KEY);
    const pill = getHostDoc()?.getElementById(PILL_ID);
    if (pill) applyPosition(pill);
  }

  function getDefaultTop() {
    const doc = getHostDoc();
    const safeTop = getSafeTopInset();
    try {
      const topBar = doc?.getElementById('top-settings-holder') || doc?.getElementById('top-bar');
      if (topBar && typeof topBar.getBoundingClientRect === 'function') {
        const r = topBar.getBoundingClientRect();
        if (r && r.bottom > 0 && r.bottom < 160) {
          return Math.max(safeTop + 8, Math.round(r.bottom + 8));
        }
      }
    } catch {}
    return Math.max(54, safeTop + 12);
  }

  function clampCoords(left, top, pillW, pillH) {
    const win = getHostWin();
    const vw = Number(win.innerWidth) || 390;
    const vh = Number(win.innerHeight) || 844;
    const minTop = Math.max(8, getSafeTopInset() + 8);
    const minBottom = Math.max(8, getSafeBottomInset() + 8);
    const maxL = Math.max(8, vw - pillW - 8);
    const maxT = Math.max(minTop, vh - pillH - minBottom);
    const safeLeft = Number.isFinite(Number(left)) ? Number(left) : Math.round((vw - pillW) / 2);
    const safeTop = Number.isFinite(Number(top)) ? Number(top) : getDefaultTop();
    return {
      left: Math.round(Math.max(8, Math.min(maxL, safeLeft))),
      top: Math.round(Math.max(minTop, Math.min(maxT, safeTop)))
    };
  }

  function applyPosition(pill) {
    if (!pill) return;
    const win = getHostWin();
    const vw = Number(win.innerWidth) || 390;
    const vh = Number(win.innerHeight) || 844;
    const rect = typeof pill.getBoundingClientRect === 'function' ? pill.getBoundingClientRect() : null;
    const pillW = (rect && rect.width > 20) ? rect.width : 156;
    const pillH = (rect && rect.height > 16) ? rect.height : 32;

    const saved = loadSavedPos();
    let targetLeft;
    let targetTop;
    if (saved) {
      const minTop = Math.max(8, getSafeTopInset() + 8);
      const minBottom = Math.max(8, getSafeBottomInset() + 8);
      const maxX = Math.max(0, vw - pillW - 16);
      const maxY = Math.max(0, vh - pillH - minTop - minBottom);
      targetLeft = 8 + saved.xRatio * maxX;
      targetTop = minTop + saved.yRatio * maxY;
    } else {
      targetLeft = Math.round((vw - pillW) / 2);
      targetTop = getDefaultTop();
    }
    const clamped = clampCoords(targetLeft, targetTop, pillW, pillH);
    pill.style.left = `${clamped.left}px`;
    pill.style.top = formatSafeTopCss(clamped.top);
  }

  function ensurePillMounted() {
    const doc = getHostDoc();
    if (!doc?.body) return null;
    let pill = doc.getElementById(PILL_ID);
    if (pill) return pill;

    pill = doc.createElement('div');
    pill.id = PILL_ID;
    pill.className = 'mkw-ad-pill is-hidden';
    pill.dataset.state = 'idle';
    pill.innerHTML = `
      <div class="mkw-ad-pill-main" id="mkw_ad_pill_main" title="长按拖动位置 · 轻点查看诊断">
        <span class="mkw-ad-pill-ico" id="mkw_ad_pill_ico"></span>
        <span class="mkw-ad-pill-txt" id="mkw_ad_pill_txt">自动诊断中</span>
      </div>
      <span class="mkw-ad-pill-sep" id="mkw_ad_pill_sep"></span>
      <button type="button" class="mkw-ad-pill-x" id="mkw_ad_pill_x" title="取消自动诊断" aria-label="取消自动诊断">✕</button>
    `;
    doc.body.appendChild(pill);

    const mainEl = pill.querySelector('#mkw_ad_pill_main');
    const xBtn = pill.querySelector('#mkw_ad_pill_x');

    // 长按文字区拖动调节位置并持久化记住；轻点则快捷打开自动诊断页
    let lpTimer = null;
    let dragging = false;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let justDraggedUntil = 0;

    const clearLp = () => {
      if (lpTimer) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    };

    let hostDragBound = false;
    let lastMoveEvt = null;

    const onDragMove = (e) => {
      if (pointerId === null) return;
      if (e && e === lastMoveEvt) return;
      if (e && e.pointerId !== undefined && e.pointerId !== pointerId) return;
      lastMoveEvt = e || null;
      const cx = Number(e.clientX) || 0;
      const cy = Number(e.clientY) || 0;
      const dx = cx - startX;
      const dy = cy - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) > MOVE_TOLERANCE) {
          clearLp();
          unbindHostDragListeners();
          pointerId = null;
        }
        return;
      }
      e.preventDefault?.();
      const r = typeof pill.getBoundingClientRect === 'function' ? pill.getBoundingClientRect() : null;
      const pw = (r && r.width > 20) ? r.width : 156;
      const ph = (r && r.height > 16) ? r.height : 32;
      const next = clampCoords(origLeft + dx, origTop + dy, pw, ph);
      pill.style.left = `${next.left}px`;
      pill.style.top = formatSafeTopCss(next.top);
    };

    const onDragUp = (e) => {
      if (pointerId === null) return;
      if (e && e.pointerId !== undefined && e.pointerId !== pointerId) return;
      endDrag(true);
    };

    const onDragCancel = (e) => {
      if (pointerId === null) return;
      if (e && e.pointerId !== undefined && e.pointerId !== pointerId) return;
      endDrag(false);
    };

    const onHostBlur = () => {
      if (pointerId === null) return;
      endDrag(false);
    };

    function bindHostDragListeners() {
      if (hostDragBound) return;
      hostDragBound = true;
      const hostDoc = getHostDoc();
      const hostWin = getHostWin();
      try {
        hostDoc?.addEventListener?.('pointermove', onDragMove, { passive: false });
        hostDoc?.addEventListener?.('pointerup', onDragUp);
        hostDoc?.addEventListener?.('pointercancel', onDragCancel);
      } catch {}
      try {
        hostWin?.addEventListener?.('pointermove', onDragMove, { passive: false });
        hostWin?.addEventListener?.('pointerup', onDragUp);
        hostWin?.addEventListener?.('pointercancel', onDragCancel);
        hostWin?.addEventListener?.('blur', onHostBlur);
      } catch {}
      cleanupDragListeners = () => endDrag(false);
    }

    function unbindHostDragListeners() {
      if (!hostDragBound) return;
      hostDragBound = false;
      lastMoveEvt = null;
      const hostDoc = getHostDoc();
      const hostWin = getHostWin();
      try {
        hostDoc?.removeEventListener?.('pointermove', onDragMove);
        hostDoc?.removeEventListener?.('pointerup', onDragUp);
        hostDoc?.removeEventListener?.('pointercancel', onDragCancel);
      } catch {}
      try {
        hostWin?.removeEventListener?.('pointermove', onDragMove);
        hostWin?.removeEventListener?.('pointerup', onDragUp);
        hostWin?.removeEventListener?.('pointercancel', onDragCancel);
        hostWin?.removeEventListener?.('blur', onHostBlur);
      } catch {}
      cleanupDragListeners = null;
    }

    const endDrag = (shouldSave) => {
      clearLp();
      unbindHostDragListeners();
      if (pointerId !== null) {
        try { mainEl?.releasePointerCapture?.(pointerId); } catch {}
      }
      if (dragging) {
        dragging = false;
        pill.classList.remove('is-dragging');
        justDraggedUntil = Date.now() + 280;
        if (shouldSave) {
          const r = typeof pill.getBoundingClientRect === 'function' ? pill.getBoundingClientRect() : null;
          const pw = (r && r.width > 20) ? r.width : 156;
          const ph = (r && r.height > 16) ? r.height : 32;
          const curL = parseFloat(pill.style.left) || (r?.left ?? 8);
          const curT = parseTopPx(pill.style.top) || (r?.top ?? 54);
          savePos(curL, curT, pw, ph);
        }
      }
      pointerId = null;
    };

    if (mainEl) {
      mainEl.addEventListener('contextmenu', (e) => e.preventDefault());
      mainEl.addEventListener('pointerdown', (e) => {
        if (e.isPrimary === false || pointerId !== null) return;
        if (e.button !== undefined && e.button !== 0) return;
        pointerId = e.pointerId ?? 1;
        startX = Number(e.clientX) || 0;
        startY = Number(e.clientY) || 0;
        const r = typeof pill.getBoundingClientRect === 'function' ? pill.getBoundingClientRect() : null;
        origLeft = parseFloat(pill.style.left) || (r?.left ?? 8);
        origTop = parseTopPx(pill.style.top) || (r?.top ?? 54);
        dragging = false;
        clearLp();
        bindHostDragListeners();
        lpTimer = setTimeout(() => {
          lpTimer = null;
          dragging = true;
          pill.classList.add('is-dragging');
          try { mainEl.setPointerCapture?.(pointerId); } catch {}
          try { getHostWin().navigator?.vibrate?.(15); } catch {}
        }, LONG_PRESS_MS);
      });

      mainEl.addEventListener('pointermove', onDragMove);
      mainEl.addEventListener('pointerup', onDragUp);
      mainEl.addEventListener('pointercancel', onDragCancel);
      mainEl.addEventListener('lostpointercapture', onDragCancel);
      mainEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (Date.now() < justDraggedUntil) return;
        if (typeof onOpenCb === 'function') onOpenCb();
      });
    }

    if (xBtn) {
      xBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        clearLp();
      });
      xBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault?.();
        if (typeof onCancelCb === 'function') onCancelCb();
      });
    }

    if (!resizeBound) {
      resizeBound = true;
      resizeHandler = () => {
        const el = getHostDoc()?.getElementById(PILL_ID);
        if (el && !el.classList.contains('is-hidden')) applyPosition(el);
      };
      try { getHostWin().addEventListener('resize', resizeHandler); } catch {}
    }

    applyPosition(pill);
    return pill;
  }

  function show(state, text, { onCancel, onOpen, autoHideMs = 0 } = {}) {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    const pill = ensurePillMounted();
    if (!pill) return;

    currentState = state || 'running';
    if (onCancel !== undefined) onCancelCb = onCancel;
    if (onOpen !== undefined) onOpenCb = onOpen;

    pill.dataset.state = currentState;
    pill.classList.remove('is-hidden', 'is-countdown', 'is-running', 'is-success', 'is-cancelled', 'is-error');
    pill.classList.add(`is-${currentState}`);

    const txtEl = pill.querySelector('#mkw_ad_pill_txt');
    const icoEl = pill.querySelector('#mkw_ad_pill_ico');
    const sepEl = pill.querySelector('#mkw_ad_pill_sep');
    const xEl = pill.querySelector('#mkw_ad_pill_x');

    if (txtEl) txtEl.textContent = String(text || '');
    const showCancel = currentState === 'countdown' || currentState === 'running';
    if (sepEl) sepEl.style.display = showCancel ? '' : 'none';
    if (xEl) xEl.style.display = showCancel ? '' : 'none';
    if (icoEl) {
      if (currentState === 'success') icoEl.textContent = '✓';
      else if (currentState === 'error') icoEl.textContent = '!';
      else if (currentState === 'cancelled') icoEl.textContent = '✕';
      else icoEl.textContent = '';
    }

    applyPosition(pill);

    if (autoHideMs > 0) {
      hideTimer = setTimeout(() => {
        hideTimer = null;
        hide();
      }, autoHideMs);
    }
  }

  function updateText(text) {
    const pill = getHostDoc()?.getElementById(PILL_ID);
    if (!pill) return;
    const txtEl = pill.querySelector('#mkw_ad_pill_txt');
    if (txtEl) txtEl.textContent = String(text || '');
  }

  function hide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (typeof cleanupDragListeners === 'function') {
      try { cleanupDragListeners(); } catch {}
      cleanupDragListeners = null;
    }
    currentState = 'idle';
    const pill = getHostDoc()?.getElementById(PILL_ID);
    if (pill) {
      pill.dataset.state = 'idle';
      pill.classList.add('is-hidden');
      pill.classList.remove('is-dragging');
    }
  }

  function destroy() {
    if (typeof cleanupDragListeners === 'function') {
      try { cleanupDragListeners(); } catch {}
      cleanupDragListeners = null;
    }
    hide();
    const pill = getHostDoc()?.getElementById(PILL_ID);
    if (pill) pill.remove();
    if (resizeBound && resizeHandler) {
      try { getHostWin().removeEventListener('resize', resizeHandler); } catch {}
    }
    resizeBound = false;
    resizeHandler = null;
    onCancelCb = null;
    onOpenCb = null;
  }

  function getState() {
    return currentState;
  }

  return {
    PILL_ID,
    POS_KEY,
    show,
    updateText,
    hide,
    destroy,
    getState,
    loadSavedPos,
    savePos,
    resetPos
  };
})();
