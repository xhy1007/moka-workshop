// ===== src/modules/workbench/workbenchChatRequest.js =====
// 策划页聊天请求发送/流式接收/工作与闲聊分流/闲聊升级工作（重构批次11自 workbench/ui.js 拆出）

async function sendChatTurnRequest({
  modal, userText, activeModKey, jbMsgs, messages, summaryMsg, chatPersonaMemMsgs, validHistory,
  systemPrompt, wbUseCasualRoute, wbRouteDec, targetBook, curChatCardKey, isLiveStream, statusEl,
  reqAbortCtrl, reqClearSeq, reqOriginCardKey, reqStreamId, staleRequest,
}) {
    let streamMsgIdx = -1;
    let lastStreamRender = 0;

    const curChatSpeaker = typeof MKW_Personas !== 'undefined'
      ? MKW_Personas.buildSpeakerMeta('chat', curChatCardKey)
      : null;

    const wbRouteTag = wbRouteDec?.reason ? `(${wbRouteDec.reason})` : '';
    const sendWbTurn = (ov) => (wbUseCasualRoute && typeof sendCasualChatCompletion === 'function')
      ? sendCasualChatCompletion(cfg, messages, {
          ...ov,
          source: `策划·闲聊${wbRouteTag}`,
          fallbackModuleKey: activeModKey,
          borrowWorkModelForVision: Boolean(wbRouteDec?.borrowWorkModelForVision),
        })
      : sendModuleChatCompletion(cfg, activeModKey, messages, { ...ov, source: `策划·工作${wbRouteTag}` });
    if (staleRequest()) return { stale: true };
    if (isLiveStream) {
      streamMsgIdx = chatHistory.length;
      chatHistory.push({
        role: 'assistant',
        content: (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getWaitingHint === 'function')
          ? MKW_Personas.getWaitingHint('chat', wbUseCasualRoute)
          : (wbUseCasualRoute ? '正在回复…' : '正在整理角色卡与世界书…'),
        parsedOps: null,
        appliedSnapshot: null,
        targetBook,
        speaker: curChatSpeaker,
        routeKind: wbUseCasualRoute ? 'casual' : 'work',
        _streamReqId: reqStreamId,
        ts: Date.now(),
      });
      renderChatLog(modal);
    }

    const useTools = Boolean(jbMsgs.toolChannel) && !wbUseCasualRoute;
    let reply = '';
    const onWbStreamChunk = (partial) => {
      if (wbChatClearSeq !== reqClearSeq || activeChatCardKey !== reqOriginCardKey) return;
      if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
        chatHistory[streamMsgIdx].content = partial;
        const now = Date.now();
        if (now - lastStreamRender > 120) {
          lastStreamRender = now;
          if (!updateStreamBubbleFast(modal, streamMsgIdx, chatHistory[streamMsgIdx].content)) {
            renderChatLog(modal);
          }
        }
      }
    };

    let escalatedToWork = false;
    if (!useTools) {
      // 闲聊或无单通道工具：严格单次请求且零工具
      reply = await sendWbTurn({
        signal: reqAbortCtrl.signal,
        onChunk: onWbStreamChunk,
      });
      if (wbUseCasualRoute && typeof extractEscalateWorkDirective === 'function') {
        const escCheck = extractEscalateWorkDirective(reply);
        if (escCheck.escalated) {
          escalatedToWork = true;
          if (statusEl) statusEl.textContent = '已识别为工作需求，正在切回工作模型处理...';
          if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
            chatHistory[streamMsgIdx].routeKind = 'work';
            chatHistory[streamMsgIdx].content = '…';
            renderChatLog(modal);
          }
          const escJbMsgs = jbBuildMessages('chat', activeModKey);
          const workMessages = [
            ...(escJbMsgs.prefix || []),
            { role: 'system', content: `<task>\n${systemPrompt}\n</task>` },
            ...summaryMsg,
            ...chatPersonaMemMsgs,
            ...validHistory,
            ...(escJbMsgs.suffix || []),
          ];
          if (escJbMsgs.toolChannel) {
            const escResObj = await sendModuleChatCompletion(cfg, activeModKey, workMessages, {
              signal: reqAbortCtrl.signal,
              source: '策划·工作(闲聊升级)',
              tools: [getDisplayStreamTool()],
              returnFull: true,
              onChunk: onWbStreamChunk,
            });
            const escCalls = Array.isArray(escResObj?.toolCalls) ? escResObj.toolCalls : [];
            const escSink = escCalls.filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
            reply = escSink.length > 0
              ? (escSink.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(escResObj?.content || ''))
              : String(escResObj?.content || '');
          } else {
            reply = await sendModuleChatCompletion(cfg, activeModKey, workMessages, {
              signal: reqAbortCtrl.signal,
              source: '策划·工作(闲聊升级)',
              onChunk: onWbStreamChunk,
            });
          }
        }
      }
    } else {
      // 策划部严格单次请求（仅附带 display_stream 单通道工具，严禁多轮工具循环）
      const resObj = await sendModuleChatCompletion(cfg, activeModKey, messages, {
        signal: reqAbortCtrl.signal,
        source: `策划·工作${wbRouteTag}`,
        tools: [getDisplayStreamTool()],
        returnFull: true,
        onChunk: onWbStreamChunk,
      });
      const tCalls = Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : [];
      const jbSinkCalls = tCalls.filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
      if (jbSinkCalls.length > 0) {
        reply = jbSinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(resObj?.content || '');
        if (statusEl) statusEl.textContent = '🛰️ 已通过 display_stream 通道接收产物';
      } else {
        reply = String(resObj?.content || '');
      }
    }
  return { stale: false, reply, escalatedToWork, streamMsgIdx, curChatSpeaker };
}
