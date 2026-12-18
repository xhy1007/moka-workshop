// ===== src/ui.js =====
/**
 * 幕后工坊 UI 主控制器
 */












async function runChatTurn(modal, userText, opts = {}) {
  const turnStart = await prepareChatTurnStart(modal, userText, opts);
  if (!turnStart) return;
  const {
    reqOriginCardKey, reqOriginCardName, reqClearSeq, reqStreamId,
    sendBtn, stopBtn, statusEl,
    turnAttachments, userMsgIdx, chatHandoffCommitBlock, reqAbortCtrl,
  } = turnStart;

  try {
    const requestCfg = { ...cfg, workMode: 'card_mod', cardModSubMode: 'expert' };
    const std = getActiveStandard(requestCfg);
    const fullCtx = await collectFullContext(requestCfg);
    const staleRequest = () => wbChatClearSeq !== reqClearSeq || currentAbortCtrl !== reqAbortCtrl
      || activeChatCardKey !== reqOriginCardKey || getChatSessionCardKey() !== reqOriginCardKey;
    if (staleRequest()) return;

    const curChatCardKey = activeChatCardKey || getChatSessionCardKey();
    const curChatCardName = String(getCurrentCharInfo()?.name || '').trim();
    const systemPrompt = await buildChatTurnSystemPrompt({ userText, std, fullCtx, curChatCardKey, curChatCardName });
    let chatPromptContext = null;
    try {
      if (typeof MKW_StudioWorkspace !== 'undefined' && typeof MKW_StudioWorkspace.getPromptContextIds === 'function') {
        chatPromptContext = MKW_StudioWorkspace.getPromptContextIds('chat');
      }
    } catch {}

    const activeModKey = 'card_mod';
    const { modRoute, activePool, wbRouteDec, wbUseCasualRoute, validHistory } = await prepareChatHistoryForTurn({
      userText, systemPrompt, chatHandoffCommitBlock, turnAttachments, curChatCardKey,
      signal: reqAbortCtrl.signal, statusEl, activeModKey,
    });

    const { looksLikeChatWork, jbMsgs, summaryMsg, chatPersonaMemMsgs, messages, isLiveStream } = await buildChatTurnMessages({
      chatHandoffCommitBlock, turnAttachments, userText, wbUseCasualRoute, activeModKey, modRoute, activePool,
      curChatCardKey, curChatCardName, systemPrompt, validHistory, wbRouteDec,
    });
    const chatReq = await sendChatTurnRequest({
      modal, userText, activeModKey, jbMsgs, messages, summaryMsg, chatPersonaMemMsgs, validHistory,
      systemPrompt, wbUseCasualRoute, wbRouteDec, targetBook: fullCtx.targetBook, curChatCardKey, isLiveStream,
      statusEl, reqAbortCtrl, reqClearSeq, reqOriginCardKey, reqStreamId, staleRequest,
    });
    if (chatReq.stale) return;
    const { reply, escalatedToWork, streamMsgIdx, curChatSpeaker, toolTrace, apiRequestCount, toolFallbackNote } = chatReq;
    await finalizeChatTurnSuccess({
      modal, userText, reply, escalatedToWork, streamMsgIdx, curChatSpeaker,
      wbUseCasualRoute, wbRouteDec, looksLikeChatWork, curChatCardKey, curChatCardName,
      targetBook: fullCtx.targetBook, reqStreamId, reqOriginCardKey, reqOriginCardName, reqClearSeq, userMsgIdx, reqAbortCtrl,
      toolTrace, apiRequestCount, toolFallbackNote, promptContext: chatPromptContext,
    });
  } catch (err) {
    await handleChatTurnFailure({
      err, modal, userText, reqAbortCtrl, reqClearSeq, reqOriginCardKey, reqOriginCardName, reqStreamId,
    });
  } finally {
    finishChatTurnUi({ reqAbortCtrl, sendBtn, stopBtn, statusEl });
  }
}
