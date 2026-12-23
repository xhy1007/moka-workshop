// ===== src/modules/workbench/workbenchHeaderEvents.js =====
// 策划页顶栏/窗口控制/跨部门交接全局监听事件（重构批次8自 workbenchModalEvents.js 拆出）

function bindModalHeaderEvents(modal) {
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
}

function bindWindowControlsEvents(modal) {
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
    try { if (typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.syncFoldTheme?.(); } catch {}
  });
}

function bindGlobalHandoffEvents(modal) {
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
}
