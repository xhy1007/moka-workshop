// ===== src/modules/workbench/workbenchWorldbookContextEvents.js =====
// 策划页世界书/上下文设置事件（扫描/滚动/建书/封存/上下文勾选/屏蔽标签；重构批次8自 workbenchModalEvents.js 拆出）

function bindWorldbookAndContextEvents(modal) {
  modal.querySelector('#tr_wb_scan_btn')?.addEventListener('click', () => {
    wbEntriesCache.clear();
    wbEntryRenderLimits.clear();
    wbSearchPreloadGen++;
    wbSearchPreloadQ = '';
    wbSearchPreloadActive = false;
    wbSearchPreloadInflight.clear();
    scanAllWorldbooks(modal, true);
  });
  (() => {
    const wbScrollEl = modal.querySelector('#tr_wb_list');
    if (!wbScrollEl) return;
    let wbScrollRafPending = false;
    wbScrollEl.addEventListener('scroll', () => {
      if (!expandedBooks.size) return;
      const nearBottom = (wbScrollEl.scrollTop + (wbScrollEl.clientHeight || 0)) >= ((wbScrollEl.scrollHeight || 0) - 120);
      if (!nearBottom) return;
      if (wbScrollRafPending) return;
      wbScrollRafPending = true;
      const run = () => {
        wbScrollRafPending = false;
        maybeLoadMoreWbEntries(modal);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else setTimeout(run, 0);
    });
  })();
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
    modal.querySelector('#tr_wb_search_clear')?.addEventListener('click', () => {
      if (wbSearchTimer) { clearTimeout(wbSearchTimer); wbSearchTimer = null; }
      wbComposing = false;
      wbSearchEl.value = '';
      wbSearchEl.focus();
      renderWorldbookPicker(modal);
    });
  })();
  modal.querySelector('#tr_wb_clear_sel_btn')?.addEventListener('click', () => {
    const pinnedNow = typeof getPresetPinnedBooks === 'function' ? getPresetPinnedBooks() : [];
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      const nextSel = {};
      pinnedNow.forEach((bn) => { nextSel[bn] = { all: true, uids: [] }; });
      draft.context.worldbookSelections = nextSel;
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    updateWbBudgetBadge(modal);
    showToast(pinnedNow.length > 0 ? '已清空普通勾选（常驻参考书保留）' : '已清空所有世界书勾选');
  });
  modal.querySelector('#tr_wb_sel_bound_btn')?.addEventListener('click', () => {
    const { boundBook } = getCurrentCharInfo();
    const pinnedNow = typeof getPresetPinnedBooks === 'function' ? getPresetPinnedBooks() : [];
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      const nextSel = {};
      pinnedNow.forEach((bn) => { nextSel[bn] = { all: true, uids: [] }; });
      if (boundBook) nextSel[boundBook] = { all: true, uids: [] };
      draft.context.worldbookSelections = nextSel;
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    updateWbBudgetBadge(modal);
    showToast(boundBook ? `已仅勾选《${boundBook}》（全部条目）${pinnedNow.length ? '，常驻参考书保留' : ''}` : '当前角色卡未绑定世界书');
  });

  // 角色卡改造：立即手动封存 / 更新封存当前角色卡原始元文件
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
}
