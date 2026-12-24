// ===== src/modules/workbench/workbenchChatFinalize.js =====
// 策划页聊天回复收尾：解析/清洗、会话写入、跨卡隔离、Persona 记忆/台账、后台压缩与提示（重构批次12自 workbench/ui.js 拆出）

async function finalizeChatTurnSuccess({
  modal, userText, reply, escalatedToWork, selfCasualRoute = false, streamMsgIdx, curChatSpeaker,
  wbUseCasualRoute, wbRouteDec, looksLikeChatWork, curChatCardKey, curChatCardName,
  targetBook, reqStreamId, reqOriginCardKey, reqOriginCardName, reqClearSeq, userMsgIdx, reqAbortCtrl,
  toolTrace, apiRequestCount, toolFallbackNote, promptContext,
}) {
    const safeToolTrace = (Array.isArray(toolTrace) ? toolTrace : []).map((t) => ({
      round: Number(t?.round) || 0,
      name: String(t?.name || ''),
      label: String(t?.label || ''),
      ok: Boolean(t?.ok),
      summary: String(t?.summary || ''),
    }));
    const safeApiRequestCount = Math.max(0, Number(apiRequestCount) || 0);
    const safeToolFallbackNote = String(toolFallbackNote || '');
    let textParsedOps = selfCasualRoute ? null : parseOperationsFromReply(reply);
    if (!selfCasualRoute && !textParsedOps && typeof getLastLlmReasoning === 'function') {
      const rTxt = getLastLlmReasoning();
      if (rTxt) textParsedOps = parseOperationsFromReply(rTxt);
    }
    const parsedOps = selfCasualRoute ? null : normalizeChatReplyOperations(textParsedOps);

    // 若生成期间用户清空了对话，直接丢弃迟到回包，绝不复活旧消息
    if (wbChatClearSeq !== reqClearSeq) {
      if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
      return;
    }
    if (typeof extractEscalateWorkDirective === 'function') {
      reply = extractEscalateWorkDirective(reply).cleanText;
    }
    if (typeof extractRouteCasualDirective === 'function') {
      reply = extractRouteCasualDirective(reply).cleanText;
    }
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.stripInternalMetaInstructions === 'function') {
      reply = MKW_Personas.stripInternalMetaInstructions(reply);
    }
    const totalOpsCheck = typeof countChatReplyOps === 'function' ? countChatReplyOps(parsedOps) : ((parsedOps?.operations?.length || 0) + (parsedOps?.cardOperations?.length || 0) + (parsedOps?.globalOperations?.length || 0) + (parsedOps?.regexOperations?.length || 0) + (parsedOps?.scriptOperations?.length || 0) + (parsedOps?.presetOperations?.length || 0) + (parsedOps?.exportFiles?.length || 0));
    const hasOwnWorkChat = totalOpsCheck > 0;
    const explicitCrossChat = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isExplicitCrossDeptRequest === 'function'
      ? MKW_Personas.isExplicitCrossDeptRequest('chat', userText)
      : false;
    if (hasOwnWorkChat && !explicitCrossChat && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
      reply = MKW_Personas.parseHandoffDirective(reply).cleanText;
    }
    if (!selfCasualRoute && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildLocalHandoffFallback === 'function') {
      const localHandoff = MKW_Personas.buildLocalHandoffFallback('chat', userText, String(reply || ''), { hasOwnWork: hasOwnWorkChat });
      if (localHandoff) reply = String(reply || '') + localHandoff;
    }
    const effectiveWbCasual = Boolean((wbUseCasualRoute && !escalatedToWork) || selfCasualRoute);
    const wbRoutedWork = escalatedToWork || Boolean(wbRouteDec?.casualActive && wbRouteDec.mode === 'work');
    const isPureChatWb = totalOpsCheck === 0 && !parsedOps && (effectiveWbCasual || (!looksLikeChatWork && !wbRoutedWork));
    const finalAssistantMsg = {
      role: 'assistant',
      content: reply,
      parsedOps,
      appliedSnapshot: null,
      targetBook,
      speaker: curChatSpeaker,
      routeKind: effectiveWbCasual ? 'casual' : 'work',
      _isPureChat: isPureChatWb,
      toolTrace: safeToolTrace,
      apiRequestCount: safeApiRequestCount,
      toolFallbackNote: safeToolFallbackNote,
      ts: Date.now(),
    };
    const switchedCardDuringGen = activeChatCardKey !== reqOriginCardKey;
    if (switchedCardDuringGen) {
      // 跨卡隔离：已切换到其他角色卡时，将回复静默写回原角色卡会话，绝不污染当前卡
      try {
        const originSess = await loadCardChatSession(reqOriginCardKey).catch(() => ({ history: [], summary: '' }));
        const origHist = Array.isArray(originSess.history) ? originSess.history.slice() : [];
        if (isPureChatWb || wbUseCasualRoute) {
          for (let k = origHist.length - 1; k >= 0; k--) {
            if (origHist[k]?.role === 'user') {
              origHist[k]._isPureChat = true;
              origHist[k].targetPersonaId = curChatSpeaker?.id || '';
              break;
            }
          }
        }
        let replaceIdx = origHist.findIndex((m) => m && m._streamReqId === reqStreamId);
        if (replaceIdx < 0 && origHist.length > 0 && isWbWaitingPlaceholder(origHist[origHist.length - 1])) {
          replaceIdx = origHist.length - 1;
        }
        if (replaceIdx >= 0) {
          origHist[replaceIdx] = finalAssistantMsg;
        } else {
          origHist.push(finalAssistantMsg);
        }
        await saveCardChatSession(reqOriginCardKey, origHist, originSess.summary || '').catch(() => {});
      } catch {}
    } else {
      if (isPureChatWb || wbUseCasualRoute) {
        const uMsg = (userMsgIdx >= 0 && chatHistory[userMsgIdx]?.role === 'user') ? chatHistory[userMsgIdx] : null;
        if (uMsg) {
          uMsg._isPureChat = true;
          uMsg.targetPersonaId = curChatSpeaker?.id || '';
        }
      }
      if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
        chatHistory[streamMsgIdx].content = reply;
        chatHistory[streamMsgIdx].parsedOps = parsedOps;
        chatHistory[streamMsgIdx].speaker = curChatSpeaker;
        chatHistory[streamMsgIdx].routeKind = effectiveWbCasual ? 'casual' : 'work';
        chatHistory[streamMsgIdx]._isPureChat = isPureChatWb;
        chatHistory[streamMsgIdx].toolTrace = safeToolTrace;
        chatHistory[streamMsgIdx].apiRequestCount = safeApiRequestCount;
        chatHistory[streamMsgIdx].toolFallbackNote = safeToolFallbackNote;
        delete chatHistory[streamMsgIdx]._streamReqId;
        chatHistory[streamMsgIdx].ts = Date.now();
      } else {
        chatHistory.push(finalAssistantMsg);
      }
    }
    // 工作完成后自动消费本次注入的交接简报与工作记录，避免后续重复注入
    try {
      if (!effectiveWbCasual && !isPureChatWb && promptContext
        && typeof MKW_StudioWorkspace !== 'undefined'
        && typeof MKW_StudioWorkspace.consumePromptContext === 'function') {
        MKW_StudioWorkspace.consumePromptContext(promptContext);
      }
    } catch {}
    try {
      if (typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled() && curChatSpeaker?.id && curChatSpeaker.id !== 'tool') {
        MKW_Personas.recordPersonaInteraction(curChatSpeaker.id, { isWork: !isPureChatWb, userText: String(userText || '') });
        if (isPureChatWb && String(userText || '').trim() && typeof appendPersonaMemory === 'function') {
          const nowEndTs = Date.now();
          await appendPersonaMemory(curChatSpeaker.id, [
            { ts: nowEndTs - 500, role: 'user', text: String(userText || ''), cardName: curChatCardName, dept: 'chat' },
            { ts: nowEndTs, role: 'assistant', text: String(reply || ''), cardName: curChatCardName, dept: 'chat' },
          ]).catch(() => {});
        } else if (!isPureChatWb && typeof appendPersonaWorkHighlight === 'function') {
          const whText = String(parsedOps?.summary || userText || reply || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          if (whText) {
            appendPersonaWorkHighlight(curChatSpeaker.id, {
              ts: Date.now(),
              cardName: curChatCardName,
              dept: 'chat',
              text: whText,
            }).catch(() => {});
          }
        }
      }
      if (typeof MKW_BackstageLedger !== 'undefined') {
        MKW_BackstageLedger.updateRoomSnapshot({
          dept: 'chat',
          cardKey: curChatCardKey,
          cardName: curChatCardName,
          actor: curChatSpeaker?.name || '策划助手',
          lastUser: isPureChatWb ? '（与同事私下闲聊）' : String(userText || ''),
          lastReply: isPureChatWb ? '与老板闲聊了一会儿' : reply,
        });
      }
    } catch {}
    if (currentAbortCtrl === reqAbortCtrl) currentAbortCtrl = null;
    if (!switchedCardDuringGen) {
      renderChatLog(modal);
    }
    // 后台记忆压缩：工作走房间工作压缩，闲聊走该同事跨卡个人长期记忆压缩
    if (!switchedCardDuringGen && !isPureChatWb && !wbUseCasualRoute) {
      setTimeout(() => { autoCompressChatMemoryIfNeeded(modal).catch(() => {}); }, 20);
    } else if (isPureChatWb && curChatSpeaker?.id && curChatSpeaker.id !== 'tool' && typeof compressPersonaMemoryIfNeeded === 'function') {
      const spId = curChatSpeaker.id;
      const spName = curChatSpeaker.nickname || curChatSpeaker.name || spId;
      setTimeout(async () => {
        try {
          const pRes = await compressPersonaMemoryIfNeeded(spId, spName);
          if (pRes?.compressed && pRes.mode === 'ai' && activeChatCardKey === reqOriginCardKey && wbChatClearSeq === reqClearSeq) {
            chatHistory.push({
              id: `wb_pmem_${Date.now()}`,
              role: 'notice',
              isMemNotice: true,
              memNoticeType: 'persona',
              targetPersonaId: spId,
              ts: Date.now(),
              content: `个人记忆已压缩 · ${spName}`,
            });
            schedulePersistChatSession();
            renderChatLog(modal);
            renderPersonaMemoryCard(modal);
          } else if (pRes?.compressed && activeChatCardKey === reqOriginCardKey) {
            renderChatLog(modal);
            renderPersonaMemoryCard(modal);
          }
        } catch {}
      }, 25);
    }

    const bdEl = getTopWin().document.getElementById(BACKDROP_ID);
    const isModalOpen = Boolean(bdEl && bdEl.classList.contains('open'));
    const totalOps = typeof countChatReplyOps === 'function' ? countChatReplyOps(parsedOps) : ((parsedOps?.operations?.length || 0) + (parsedOps?.cardOperations?.length || 0) + (parsedOps?.globalOperations?.length || 0) + (parsedOps?.regexOperations?.length || 0) + (parsedOps?.scriptOperations?.length || 0) + (parsedOps?.presetOperations?.length || 0) + (parsedOps?.exportFiles?.length || 0));
    if (switchedCardDuringGen) {
      showToast(`✅ 原角色卡「${reqOriginCardName}」的策划回复已在后台完成并保存`, false, { duration: 5000 });
    } else if (!isModalOpen) {
      const doneMsg = totalOps > 0
        ? `✅ ${EXT_NAME}后台生成完成（${totalOps} 条改动），点此打开应用`
        : `✅ ${EXT_NAME}后台回复已完成，点此打开查看`;
      showToast(doneMsg, false, { duration: 7500, onClick: () => openModal() });
    } else if (totalOps > 0) {
      showToast(`已生成 ${totalOps} 条改动，点回复末尾「✅ 校验并应用」写入`);
    }
}
