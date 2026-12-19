// ===== src/modules/workbench/workbenchReviewEvents.js =====
// 策划页角色卡模块勾选/首次元文件备份确认/复盘弹窗事件（重构批次7自 workbenchModalEvents.js 拆出）

function bindReviewAndExpertEvents(modal) {
  // 角色卡模块勾选事件
  const bindExpMod = (sel, key) => {
    modal.querySelector(sel).addEventListener('change', (e) => {
      const checked = e.target.checked;
      cfg = updateConfig((draft) => {
        if (!draft.expertCardModules) draft.expertCardModules = { basic: true, greetings: true, regex: true, scripts: true, variables: false };
        draft.expertCardModules[key] = checked;
      }, { fieldGroup: 'workbench' });
      renderExpertCardPicker(modal);
    });
  };
  // 角色卡模块已收口至「⚙️ 技术」，不再重复绑定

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
    let wbOps = chosen.filter((o) => !o._isCardOp && !o._isGlobalOp && !o._isPresetAssetOp && !o._isPresetEntryOp);
    if (wbOps.length > 0) {
      try {
        if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.loadLibrary === 'function') await MKW_FileLibrary.loadLibrary(false);
        if (typeof MKW_FileSourceResolver !== 'undefined') {
          const cardKey = typeof getPlannerRefCardKey === 'function' ? getPlannerRefCardKey() : '__global__';
          wbOps = wbOps.map((o) => {
            if (!o || !o.sourceFromFile) return o;
            const c = { ...o };
            delete c.content;
            return c;
          });
          wbOps = MKW_FileSourceResolver.resolveOperations(wbOps, { cardKey });
          const sourceErr = wbOps.find((o) => o && o._sourceError);
          if (sourceErr) {
            showToast('来源文件已变更或不可用：' + String(sourceErr._sourceError.message || '请重新生成操作卡'), true);
            return;
          }
        }
        const std = typeof getActiveStandard === 'function' ? getActiveStandard(cfg) : null;
        const rules = { ...((std && std.rules) || {}), warnNonHumanTags: false, enforceTraitMatch: false };
        wbOps = await validateOperations(wbOps, pendingReview.targetBook, rules);
        if (typeof MKW_FileSourceResolver !== 'undefined') MKW_FileSourceResolver.applyResolveErrors(wbOps);
        const hard = wbOps.filter((o) => o && o._errors && o._errors.length > 0);
        if (hard.length > 0) {
          showToast('有 ' + hard.length + ' 条改动校验失败：' + (hard[0]._errors[0] || '请重新核对'), true);
          return;
        }
      } catch (err) {
        showToast('应用前校验失败：' + (err?.message || err), true);
        return;
      }
    }
    const cardOps = chosen.filter((o) => o._isCardOp);
    const globalOps = chosen.filter((o) => o._isGlobalOp);
    const presetAssetOps = chosen.filter((o) => o._isPresetAssetOp).map((o) => ({ ...o }));
    const presetEntryOps = chosen.filter((o) => o._isPresetEntryOp).map((o) => ({ ...o }));
    if (wbOps.length === 0 && cardOps.length === 0 && globalOps.length === 0 && presetAssetOps.length === 0 && presetEntryOps.length === 0) {
      return showToast('没有有效可应用改动', true);
    }
    const btn = modal.querySelector('#tr_review_apply');
    btn.disabled = true;
    try {
      const msgIdx = pendingReview.msgIdx;
      const summary = pendingReview.summary;
      const extraBooks = wbOps.map((o) => o.book).filter(Boolean);
      const plannerAssetOps = { presetAssetOps, presetEntryOps, targetPresetName: pendingReview.targetPresetName || '' };
      modal.querySelector('#tr_review_mask').classList.remove('open');
      if (wbOps.length > 0 || cardOps.length > 0 || presetAssetOps.length > 0 || presetEntryOps.length > 0) {
        await ensureOriginBackupBeforeExpertApply(modal, extraBooks, async () => {
          await executeJointApply(modal, msgIdx, wbOps, cardOps, summary, globalOps, plannerAssetOps);
        });
      } else {
        await executeJointApply(modal, msgIdx, [], [], summary, globalOps, plannerAssetOps);
      }
    } catch (err) {
      showToast(`写入失败：${err.message || err}`, true);
    } finally {
      btn.disabled = false;
    }
  });
}
