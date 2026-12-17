// ===== src/modules/workbench/workbenchModalWindow.js =====
// 策划页弹窗窗口控制：打开/关闭/切换、竖向拖拽条、窗口拖拽与缩放（重构批次20自 workbenchModalShell.js 拆出）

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
  try { if (typeof MKW_WorkbenchPrewarm !== 'undefined') MKW_WorkbenchPrewarm.cancel?.(); } catch {}
  try { if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.warmupAutoDiagNow === 'function') MKW_AutoDiag.warmupAutoDiagNow(); } catch {}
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
  try { if (typeof MKW_WorkbenchPrewarm !== 'undefined') MKW_WorkbenchPrewarm.schedule?.(); } catch {}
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
