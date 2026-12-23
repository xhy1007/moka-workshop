// ===== src/modules/workbench/workbenchModalEvents.js =====
// 策划页主事件绑定（含内嵌版本更新浮层与手动封存流程；重构批次4自 workbench/ui.js 拆出）

function bindModalEvents(modal) {
  setupWorkshopSheets(modal);
  bindModalHeaderEvents(modal);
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
  bindVersionPopover(modal);
  bindWindowControlsEvents(modal);

  bindPersonaModeAndConfigSyncEvents(modal);
  bindTabSwitchEvents(modal);

  bindGlobalHandoffEvents(modal);

  bindWorldbookAndContextEvents(modal);
  bindModalDialogEvents(modal);
  bindChatInputEvents(modal);

  bindSettingsEvents(modal);

  bindBackupAndCrashEvents(modal);

  bindReviewAndExpertEvents(modal);
  try { if (typeof MKW_Undercurrent !== 'undefined') MKW_Undercurrent.bindModal?.(modal); } catch {}
}
