// ===== src/modules/workbench/workbenchTabEvents.js =====
// 策划页人设模式/配置同步与页签切换事件（重构批次7自 workbenchModalEvents.js 拆出）

function bindPersonaModeAndConfigSyncEvents(modal) {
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
    if (typeof workbenchFileLibUnsub === 'function') workbenchFileLibUnsub();
    if (typeof workbenchConfigSyncedUnsub === 'function') workbenchConfigSyncedUnsub();
    if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
      workbenchPersonaUnsub = MKW_EventBus.on('persona:changed', () => {
        syncPersonaModeButtons();
        renderChatLog(modal);
      });
      workbenchFileLibUnsub = MKW_EventBus.on('file_library:changed', async () => {
        if (!modal || !modal.isConnected) return;
        try { if (wbRefsDrawerOpen) await refreshWorkbenchRefsDrawer(modal); } catch {}
        try { renderWorkbenchTechAssets(modal); } catch {}
        try { syncWorkbenchShellSummary(modal); } catch {}
        try { updateWbBudgetBadge(modal); } catch {}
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
        if (!(modal.closest('.open') || modal.classList.contains('open'))) return;
        if (refreshPending && typeof resolveDarkTheme === 'function') {
          modal.classList.toggle('dark', resolveDarkTheme());
        }
        if (!refreshPending) return;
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
}

function bindTabSwitchEvents(modal) {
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
        flushWbPostApplyDirty(modal, tab);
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
            const needChatSessionSync = !chatSessionLoaded || activeChatCardKey !== curCardKeyNow;
            if (needChatSessionSync) {
              syncCardChatSession(modal, { skipRender: true }).then(() => {
                if (mySeq !== tabSwitchSeq) return;
                renderChatLog(modal);
                scrollActiveDialogChatToBottom(modal, 'chat');
              });
            }
            renderCrashRecoveryBanner(modal);
            renderContextSwitches(modal);
            renderFloorControls(modal);
            if (!needChatSessionSync) {
              renderChatLog(modal);
              scrollActiveDialogChatToBottom(modal, 'chat');
            }
            _wbPostApplyDirty.picker = false;
            _wbPostApplyDirty.pickerNeedsScan = false;
            _wbPostApplyDirty.expert = false;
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
              if (_wbPostApplyDirty.snapshots) {
                _wbPostApplyDirty.snapshots = false;
                renderSnapshotList(modal);
              }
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
}
