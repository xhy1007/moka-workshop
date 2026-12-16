// ===== src/modules/workbench/workbenchChatTurnLifecycle.js =====
// 策划页聊天发送生命周期：开场准备/用户消息与交接单、失败处理、finally 清理（重构批次13自 workbench/ui.js 拆出）

async function prepareChatTurnStart(modal, userText, opts = {}) {
  if (chatTurnSending) return null;
  chatTurnSending = true;
  try {
  if (!chatSessionLoaded || activeChatCardKey !== getChatSessionCardKey()) {
    await syncCardChatSession(modal).catch(() => {});
  }
  const reqOriginCardKey = activeChatCardKey || getChatSessionCardKey();
  const reqOriginCardName = (typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard()?.name : '') || '原角色卡';
  const reqClearSeq = wbChatClearSeq;
  const reqStreamId = 'wbreq_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  const sendBtn = modal.querySelector('#tr_send_btn');
  const diagBtn = modal.querySelector('#tr_act_diagnose');
  const stopBtn = modal.querySelector('#tr_stop_btn');
  const statusEl = modal.querySelector('#tr_send_status');

  editingUserMsgIdx = -1;
  let turnAttachments = [];
  let userMsgIdx = -1;
  let chatHandoffCommitBlock = '';
  let chatHandoffReceipt = null;
  if (!Number.isInteger(opts.reuseUserIdx)) {
    try {
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
        const draftH = MKW_Personas.getPendingHandoff('chat');
        if (draftH && typeof MKW_Personas.buildHandoffReceipt === 'function') {
          chatHandoffReceipt = MKW_Personas.buildHandoffReceipt(draftH);
        }
      }
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.commitPendingHandoffOnSend === 'function') {
        const committed = MKW_Personas.commitPendingHandoffOnSend('chat', reqOriginCardKey);
        chatHandoffCommitBlock = typeof committed === 'string'
          ? committed.trim()
          : String(committed?.block || committed?.text || committed?.prompt || '').trim();
      }
    } catch {}
    const atts = pendingAttachments.slice();
    turnAttachments = atts;
    pendingAttachments = [];
    renderAttachmentBar(modal);
    userMsgIdx = chatHistory.length;
    chatHistory.push({
      role: 'user',
      content: userText,
      attachments: atts,
      ...(chatHandoffReceipt ? { handoffCard: chatHandoffReceipt } : {}),
      ...(chatHandoffCommitBlock ? { handoffBlock: chatHandoffCommitBlock } : {}),
      ts: Date.now(),
    });
  } else {
    userMsgIdx = opts.reuseUserIdx;
    const reusedMsg = chatHistory[opts.reuseUserIdx];
    if (reusedMsg && Array.isArray(reusedMsg.attachments)) {
      turnAttachments = reusedMsg.attachments.slice();
    }
    if (reusedMsg && reusedMsg.handoffBlock) {
      chatHandoffCommitBlock = String(reusedMsg.handoffBlock || '').trim();
    }
  }
  renderChatHandoffBanner(modal);
  if (chatHandoffCommitBlock) {
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'chat' } }));
    } catch {}
  }

  sendBtn.disabled = true;
  if (diagBtn) diagBtn.disabled = true;
  stopBtn.style.display = 'inline-flex';
  if (statusEl) { statusEl.style.display = 'inline'; statusEl.textContent = '请求中...'; }

  const reqAbortCtrl = new AbortController();
  currentAbortCtrl = reqAbortCtrl;
  renderChatLog(modal);
  return {
    reqOriginCardKey, reqOriginCardName, reqClearSeq, reqStreamId,
    sendBtn, diagBtn, stopBtn, statusEl,
    turnAttachments, userMsgIdx, chatHandoffCommitBlock, reqAbortCtrl,
  };
  } catch (err) {
    chatTurnSending = false;
    throw err;
  }
}

async function handleChatTurnFailure({ err, modal, userText, reqAbortCtrl, reqClearSeq, reqOriginCardKey, reqOriginCardName, reqStreamId }) {
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (wbChatClearSeq !== reqClearSeq) {
      return;
    }
    const switchedCardDuringGen = activeChatCardKey !== reqOriginCardKey;
    const { isAbortErr, classifiedErr, toastErrMsg, errBubble } = classifyChatTurnError(err);
    if (switchedCardDuringGen) {
      try {
        const originSess = await loadCardChatSession(reqOriginCardKey).catch(() => ({ history: [], summary: '' }));
        const origHist = Array.isArray(originSess.history) ? originSess.history.slice() : [];
        let phIdx = origHist.findIndex((m) => m && m._streamReqId === reqStreamId);
        if (phIdx < 0 && origHist.length > 0 && origHist[origHist.length - 1]?.role === 'assistant' && origHist[origHist.length - 1]?.content === '正在接收回复...') {
          phIdx = origHist.length - 1;
        }
        if (phIdx >= 0) {
          origHist[phIdx] = errBubble;
        } else {
          origHist.push(errBubble);
        }
        await saveCardChatSession(reqOriginCardKey, origHist, originSess.summary || '').catch(() => {});
      } catch {}
      showToast(
        isAbortErr
          ? `⏹ 原角色卡「${reqOriginCardName}」的策划生成已中止`
          : `🔴 原角色卡「${reqOriginCardName}」后台策划生成失败：${toastErrMsg}`,
        !isAbortErr,
        { duration: 6000 }
      );
      return;
    }
    let curPhIdx = chatHistory.findIndex((m) => m && m._streamReqId === reqStreamId);
    if (curPhIdx < 0 && chatHistory.length > 0 && chatHistory[chatHistory.length - 1]?.role === 'assistant' && chatHistory[chatHistory.length - 1]?.content === '正在接收回复...') {
      curPhIdx = chatHistory.length - 1;
    }
    if (curPhIdx >= 0) {
      chatHistory[curPhIdx] = errBubble;
    } else {
      chatHistory.push(errBubble);
    }
    if (!isAbortErr && classifiedErr) {
      const inpEl = modal.querySelector('#tr_user_input');
      if (inpEl && !String(inpEl.value || '').trim() && String(userText || '').trim()) {
        inpEl.value = String(userText);
      }
    }
    renderChatLog(modal);
    const bdEl = getTopWin().document.getElementById(BACKDROP_ID);
    const isModalOpen = Boolean(bdEl && bdEl.classList.contains('open'));
    if (!isModalOpen) {
      showToast(`🔴 ${EXT_NAME}后台生成失败，点此打开重试`, true, { duration: 7500, onClick: () => openModal() });
    } else {
      showToast(`🔴 ${toastErrMsg}`, true, classifiedErr ? { duration: 6500 } : undefined);
    }
}

function finishChatTurnUi({ reqAbortCtrl, sendBtn, diagBtn, stopBtn, statusEl }) {
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (!currentAbortCtrl) {
      chatTurnSending = false;
      sendBtn.disabled = false;
      if (diagBtn) diagBtn.disabled = false;
      stopBtn.style.display = 'none';
      if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
    }
}
