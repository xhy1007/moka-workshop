// ===== src/modules/workbench/workbenchBackupCrashEvents.js =====
// 策划页备份栏清空/快照清空/原始元文件刷新/崩溃恢复事件（重构批次8自 workbenchModalEvents.js 拆出）

function bindBackupAndCrashEvents(modal) {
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
        showToast('📦 已导出配置、预设和全员记忆（不含 API 密钥；不含图库图片与工坊聊天记录，图库请用画册 ZIP 单独导出）');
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
          modal._openLlmDelConfirm('导入工坊备份', '将覆盖当前的' + scope + '。本机 API 密钥将保留。备份不含图库图片与工坊聊天记录，图库请用画册 ZIP 单独导出。', async () => {
            importBtn.disabled = true;
            try {
              const result = await importWorkshopBackup(bundle);
              cfg = result.cfg;
              if (typeof resolveDarkTheme === 'function') modal.classList.toggle('dark', resolveDarkTheme());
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
}
