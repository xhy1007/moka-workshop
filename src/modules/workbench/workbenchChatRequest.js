// ===== src/modules/workbench/workbenchChatRequest.js =====
// 策划页聊天请求发送/流式接收/工作与闲聊分流（重构批次11自 workbench/ui.js 拆出；2.3.4 纯脚本分流）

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

    try {
      if (typeof MKW_StudioWorkspace !== 'undefined' && typeof MKW_StudioWorkspace.handleSyncIntent === 'function') {
        const syncHit = MKW_StudioWorkspace.handleSyncIntent(userText, { fromDept: 'chat', history: validHistory || chatHistory });
        if (syncHit?.brief && typeof showToast === 'function') showToast(`已同步给${MKW_StudioWorkspace.deptLabel(syncHit.toDept)}：《${syncHit.brief.title}》`, 'success');
      }
    } catch {}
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
    const toolTrace = [];
    let apiRequestCount = 0;
    let toolFallbackNote = '';
    const stripRouteMarkerForStream = (raw) => {
      let s = String(raw || '');
      s = s.replace(/\[MKW_ESCALATE_WORK\]\s*/gi, '').replace(/\[MKW_ROUTE_CASUAL\]\s*/gi, '');
      const token = '[MKW_ROUTE_CASUAL]';
      const idx = s.lastIndexOf('[');
      if (idx >= 0) {
        const tail = s.slice(idx);
        if (tail.length < token.length && token.toLowerCase().startsWith(tail.toLowerCase())) s = s.slice(0, idx);
      }
      return s;
    };
    const onWbStreamChunk = (partial) => {
      const rawPartial = String(partial || '');
      if (wbRouteDec?.gray && /\[MKW_ESCALATE_WORK\]/i.test(rawPartial)) return;
      const displayPartial = wbRouteDec?.selfCheck ? stripRouteMarkerForStream(rawPartial) : rawPartial;
      if (!displayPartial) return;
      if (wbChatClearSeq !== reqClearSeq || activeChatCardKey !== reqOriginCardKey) return;
      if (streamMsgIdx >= 0 && chatHistory[streamMsgIdx]?._streamReqId === reqStreamId) {
        chatHistory[streamMsgIdx].content = displayPartial;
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
    let selfCasualRoute = false;
    let cardToolCfg = { enabled: false, maxRounds: 4, selected: [] };
    try { if (typeof getCardModToolsCfg === 'function') cardToolCfg = getCardModToolsCfg(); } catch {}
    const cardBizDefs = (!wbUseCasualRoute && cardToolCfg.enabled && typeof MKW_PresetTools !== 'undefined')
      ? MKW_PresetTools.getToolDefinitions(cardToolCfg.selected, 'card_mod')
      : [];
    if (cardToolCfg.enabled && !wbUseCasualRoute) {
      if (cardBizDefs.length === 0) {
        toolFallbackNote = '策划工具已开启但未勾选任何工具，本轮以单轮回复运行';
      }
    }
    if (cardBizDefs.length > 0 && typeof sendModuleChatCompletion === 'function') {
      const displayTool = (jbMsgs.toolChannel && typeof getDisplayStreamTool === 'function') ? getDisplayStreamTool() : null;
      const toolsAll = [...cardBizDefs, ...(displayTool ? [displayTool] : [])];
      const maxToolRounds = Number(cardToolCfg.maxRounds) === 0 ? 99 : Math.max(1, Number(cardToolCfg.maxRounds) || 4);
      const loopMsgs = messages.slice();
      const stCtx = typeof getSTContext === 'function' ? getSTContext() : null;
      const twNow = typeof getTopWin === 'function' ? getTopWin() : window;
      const oaiNow = stCtx?.chatCompletionSettings || twNow?.oai_settings || null;
      let plannerAttachments = [];
      try {
        if (typeof MKW_FileLibrary !== 'undefined') {
          await MKW_FileLibrary.loadLibrary(false);
          plannerAttachments = MKW_FileLibrary.resolveRefs(MKW_FileLibrary.getCardKey());
        }
      } catch {}
      const toolCtxBag = {
        moduleKey: 'card_mod',
        currentPresetName: String(oaiNow?.preset_name || oaiNow?.name || '当前预设'),
        currentEntries: Array.isArray(oaiNow?.prompts) ? oaiNow.prompts : [],
        wbItems: [],
        attachments: plannerAttachments,
      };
      let round = 0;
      let toolDone = false;
      while (round <= maxToolRounds) {
        if (reqAbortCtrl.signal?.aborted) {
          const abErr = new Error('已取消本次请求');
          abErr.name = 'AbortError';
          throw abErr;
        }
        const isFinalWrap = round >= maxToolRounds;
        const callTools = isFinalWrap ? (displayTool ? [displayTool] : []) : toolsAll;
        if (isFinalWrap && loopMsgs[loopMsgs.length - 1]?.role !== 'system') {
          loopMsgs.push({ role: 'user', content: '【系统提示】本轮工具调用次数已达上限，请直接基于已有工具结果给出最终答复与改动方案。' });
        }
        if (statusEl) {
          statusEl.textContent = isFinalWrap
            ? `🔧 第 ${maxToolRounds}/${maxToolRounds} 轮 · 已达 ${maxToolRounds} 轮上限，正在整理最终答复…（点右侧「停止」可随时中止）`
            : `🔧 第 ${round + 1}/${maxToolRounds} 轮思考中…（点右侧「停止」可随时中止）`;
        }
        let resObj = null;
        try {
          apiRequestCount += 1;
          resObj = await sendModuleChatCompletion(cfg, activeModKey, loopMsgs, {
            signal: reqAbortCtrl.signal,
            source: `策划·工作${wbRouteTag}`,
            ...(Array.isArray(callTools) && callTools.length > 0 ? { tools: callTools } : {}),
            returnFull: true,
            onChunk: onWbStreamChunk,
          });
        } catch (err) {
          const errMsg = String(err?.message || err || '');
          const looksUnsupported = round === 0 && !/abort|cancel|取消/i.test(errMsg) && /(tool|function|unsupported|not support|400|422|invalid_request)/i.test(errMsg);
          if (looksUnsupported) {
            toolFallbackNote = toolFallbackNote || '当前接口不支持工具调用，已自动降级为单轮回复';
            if (statusEl) statusEl.textContent = `⏳ ${toolFallbackNote}`;
            apiRequestCount += 1;
            reply = await sendWbTurn({ signal: reqAbortCtrl.signal, onChunk: onWbStreamChunk });
            toolDone = true;
            break;
          }
          throw err;
        }
        const tCalls = Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : [];
        const sinkCalls = tCalls.filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
        const bizCalls = tCalls.filter((tc) => tc && tc.function && tc.function.name && tc.function.name !== JB_TOOL_NAME);
        const sinkText = sinkCalls.map((tc) => (typeof jbExtractPayload === 'function' ? jbExtractPayload(tc) : '')).filter(Boolean).join('\n\n');
        const content = String(resObj?.content || '');
        if (wbRouteDec?.selfCheck && typeof extractRouteCasualDirective === 'function') {
          for (const cand of [content, sinkText]) {
            if (!cand) continue;
            const routeEx = extractRouteCasualDirective(cand);
            if (routeEx.casual) {
              selfCasualRoute = true;
              reply = routeEx.cleanText;
              toolDone = true;
              break;
            }
          }
          if (selfCasualRoute) {
            toolTrace.length = 0;
            break;
          }
        }
        if (isFinalWrap) {
          reply = sinkText || content;
          toolDone = true;
          break;
        }
        if (bizCalls.length === 0) {
          reply = sinkText || content;
          toolDone = true;
          break;
        }
        loopMsgs.push({ role: 'assistant', content: content || '', tool_calls: bizCalls });
        round += 1;
        for (const tc of bizCalls) {
          const tName = String(tc?.function?.name || '');
          const tLabel = (typeof MKW_PresetTools !== 'undefined' && typeof MKW_PresetTools.getToolLabel === 'function')
            ? MKW_PresetTools.getToolLabel(tName)
            : tName;
          if (statusEl) statusEl.textContent = `🔧 第 ${round}/${maxToolRounds} 轮 · 正在调用工具：${tLabel}（点右侧「停止」可随时中止）`;
          let execRes = { ok: false, summary: '', resultText: '' };
          try { execRes = await MKW_PresetTools.executeTool(tc, toolCtxBag); } catch (toolErr) { execRes = { ok: false, summary: '工具执行异常', resultText: String(toolErr?.message || toolErr) }; }
          toolTrace.push({
            round,
            name: tName,
            label: tLabel,
            ok: Boolean(execRes?.ok),
            summary: String(execRes?.summary || ''),
          });
          loopMsgs.push({
            role: 'tool',
            tool_call_id: String(tc.id || `call_${round}_${tName}`),
            name: tName,
            content: String(execRes?.resultText || ''),
          });
          if (statusEl) statusEl.textContent = `🔧 第 ${round}/${maxToolRounds} 轮 · 已完成「${tLabel}」${execRes?.summary ? `：${execRes.summary}` : ''}（点右侧「停止」可随时中止）`;
        }
      }
      if (!toolDone && !reply) reply = '';
      if (statusEl) statusEl.textContent = '⏳ 正在整理角色卡与世界书…';
    } else if (!useTools) {
      // 闲聊或无单通道工具：严格单次请求且零工具
      apiRequestCount += 1;
      reply = await sendWbTurn({
        signal: reqAbortCtrl.signal,
        onChunk: onWbStreamChunk,
      });
    } else {
      // 策划部单通道：附带 display_stream（未开启策划业务工具时保持原单次请求）
      apiRequestCount += 1;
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
  if (!wbUseCasualRoute && wbRouteDec?.selfCheck && !selfCasualRoute && typeof extractRouteCasualDirective === 'function') {
    const routeEx = extractRouteCasualDirective(typeof reply === 'string' ? reply : String(reply?.content || ''));
    if (routeEx.casual) {
      selfCasualRoute = true;
      reply = routeEx.cleanText;
      toolTrace.length = 0;
    }
  }
  if (wbRouteDec?.gray && typeof extractEscalateWorkDirective === 'function') {
    const esc = extractEscalateWorkDirective(typeof reply === 'string' ? reply : String(reply?.content || ''));
    reply = esc.cleanText;
    if (esc.escalated) escalatedToWork = true;
  }
  return { stale: false, reply, escalatedToWork, selfCasualRoute, streamMsgIdx, curChatSpeaker, toolTrace, apiRequestCount, toolFallbackNote };
}
