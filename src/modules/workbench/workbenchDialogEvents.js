// ===== src/modules/workbench/workbenchDialogEvents.js =====
// 策划页弹窗类事件：LLM 删除确认/世界书条目编辑/应用内输入框/欢迎词/选角向导绑定（重构批次7自 workbenchModalEvents.js 拆出）

function bindModalDialogEvents(modal) {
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

      const snapshotEntry = {
        ...target,
        ...(Array.isArray(target.key) ? { key: target.key.slice() } : {}),
        ...(Array.isArray(target.keysecondary) ? { keysecondary: target.keysecondary.slice() } : {}),
      };
      const rollbackSnapshot = {
        id: `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        cardKey: getSnapshotCardKey(),
        createdAt: Date.now(),
        summary: `手动编辑《${bookName}》[#${uid}] ${nextComment}`,
        deltas: {
          [bookName]: {
            existed: true,
            modified: { [String(entryKey)]: snapshotEntry },
            createdUids: [],
          },
        },
      };
      // 快照写入彻底移出点击保存的同步/微任务链路，并延迟到界面刷新后再写，避免大条目 JSON 克隆与 IndexedDB 写入阻塞保存
      setTimeout(() => {
        void saveRollbackSnapshot(rollbackSnapshot).catch(() => {});
      }, 80);

      target.comment = nextComment;
      target.key = nextKeys;
      target.disable = nextDisable;
      target.content = nextContent;

      await saveWorldbookData(bookName, data, false);
      const freshArr = sortEntriesInHostOrder(data.entries);
      wbEntriesCache.set(bookName, freshArr);
      // 手动保存只增量刷新这一条条目与本书徽标，绝不重建整个世界书列表（大世界书/多世界书时重建会卡死）
      syncWorldbookItemDom(modal, bookName, true);
      syncWorldbookEntryRowDom(modal, bookName, data.entries[entryKey]);
      updateWbBudgetBadge(modal);
      const activePaneAfterSave = modal.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
      if (activePaneAfterSave === 'settings') renderSnapshotList(modal);
      else _wbPostApplyDirty.snapshots = true;
      refreshChatHeaderBadges(modal);
      const _wbWriteMeta = typeof getLastWorldbookWriteMeta === 'function' ? getLastWorldbookWriteMeta(bookName) : { hostManaged: false, editorHandledByHost: false };
      const _hostHandled = Boolean(_wbWriteMeta.hostManaged || _wbWriteMeta.editorHandledByHost);
      await refreshHostWorldbookUI([bookName], false, {
        skipWorldInfoList: true,
        skipEditorReload: _hostHandled,
        skipEventEmit: _hostHandled,
      }).catch(() => {});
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
}
