// ===== src/modules/workbench/workbenchChatHistory.js =====
// 策划页聊天历史窗口/附件保活/分流与消息组装（重构批次10自 workbench/ui.js 拆出；提示词与分流逻辑逐字保持不变）

async function prepareChatHistoryForTurn({ userText, systemPrompt, chatHandoffCommitBlock, turnAttachments, curChatCardKey, signal, statusEl, activeModKey, forceWork = false }) {
    const modRoute = typeof resolveModuleRoute === 'function'
      ? resolveModuleRoute(cfg, activeModKey)
      : { apiMode: cfg.apiMode, endpoint: getActiveEndpoint(cfg), keepRounds: 6, memMode: 'ai' };
    const keepMsgLimit = Math.max(2, (Number(modRoute.keepRounds) || 25) * 2);
    const allActivePool = chatHistory
      .filter((m) => !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice');
    let activePool = allActivePool.slice(-keepMsgLimit);

    // 先分流，再按通道组装提示词（闲聊走轻装人设通道，剥离重型世界书/角色卡工程协议与历史附件原文）
    const lastWbAi = [...activePool].reverse().find((x) => x && x.role === 'assistant');
    const wbRouteDec = forceWork
      ? { mode: 'work', via: 'escalated_work', reason: '闲聊模型判定工作，静默转工作模型', casualActive: true, route: null, gray: false }
      : (typeof decideCasualOrWorkRoute === 'function'
      ? await decideCasualOrWorkRoute({
          cfg,
          moduleKey: 'card_mod',
          userText: String(userText || ''),
          hasNewImages: Array.isArray(turnAttachments) && turnAttachments.some((a) => a && a.kind === 'image'),
          hasAttachments: false,
          hasCheckedItems: false,
          hasPendingHandoff: Boolean(chatHandoffCommitBlock),
          lastAssistantMsg: lastWbAi,
          recentMessages: activePool.slice(-6).map((m) => ({ role: m?.role || '', content: String(m?.content || '') })),
          signal,
        })
      : { mode: 'work', via: 'fallback', reason: '分流未开启', casualActive: false });
    if (wbRouteDec?.aborted || signal?.aborted) {
      const abErr = new Error('已取消本次请求');
      abErr.name = 'AbortError';
      throw abErr;
    }
    const wbUseCasualRoute = wbRouteDec.mode === 'casual';
    if (activeModKey === 'card_mod' && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.selectHistoryWindowWithWorkReserve === 'function') {
      activePool = MKW_Personas.selectHistoryWindowWithWorkReserve(allActivePool, keepMsgLimit, { isCasualTurn: wbUseCasualRoute });
    }
    if (statusEl) {
      statusEl.textContent = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getWaitingHint === 'function')
        ? MKW_Personas.getWaitingHint('chat', wbUseCasualRoute)
        : (wbUseCasualRoute ? '正在回复…' : '正在整理角色卡与世界书…');
    }

    // 先过滤掉其他同事的私聊消息，再计算历史文本预算与 4 图滑动窗口，避免被隐藏消息挤占窗口名额
    const visibleActivePool = activePool.filter((m, idx) => {
      const isLatestUser = idx === activePool.length - 1 && m.role === 'user';
      if (!isLatestUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
          && MKW_Personas.isOtherPersonaPureChatMsg(m, activePool[idx + 1], 'chat', curChatCardKey)) {
        return false;
      }
      return true;
    });
    const isMsgCasualFlags = visibleActivePool.map((m, idx) => {
      if (m._isPureChat || m.routeKind === 'casual') return true;
      if (m.role === 'user') {
        const nextM = visibleActivePool[idx + 1];
        if (nextM && nextM.role === 'assistant' && (nextM._isPureChat || nextM.routeKind === 'casual')) {
          return true;
        }
      }
      return false;
    });

    // 按安全预算从最新轮次往回倒推保活历史文本附件，并计算全自动 4 图滑动窗口
    const estAttFn = typeof estimateAttachmentTokens === 'function' ? estimateAttachmentTokens : (t) => Math.ceil(String(t || '').length / 3);
    const attBudgetCap = typeof ATT_HISTORY_BUDGET_TOKENS === 'number' ? ATT_HISTORY_BUDGET_TOKENS : 800000;
    const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
    let wbUsedTokens = estAttFn(systemPrompt) + estAttFn(chatSummary);
    visibleActivePool.forEach((m, idx) => {
      const isRecent = idx >= visibleActivePool.length - 4;
      const t = m.role === 'assistant' && !isRecent ? slimHistoricalReply(m.content) : String(m.content || '');
      wbUsedTokens += estAttFn(t);
    });
    let wbRemainBudget = Math.max(0, attBudgetCap - wbUsedTokens);
    const wbAliveFlags = visibleActivePool.map(() => new Set());
    const wbAliveImgFlags = visibleActivePool.map(() => new Set());
    let wbKeptImgCount = 0;
    for (let i = visibleActivePool.length - 1; i >= 0; i--) {
      const m = visibleActivePool[i];
      if (m.role !== 'user' || !Array.isArray(m.attachments)) continue;
      const isLatestUser = i === visibleActivePool.length - 1;
      const allowHistImgInMode = !wbUseCasualRoute || isLatestUser || isMsgCasualFlags[i];
      for (let j = m.attachments.length - 1; j >= 0; j--) {
        const a = m.attachments[j];
        if (!a) continue;
        if (a.kind === 'text' && a.text) {
          if (isLatestUser) {
            wbAliveFlags[i].add(j);
            wbRemainBudget = Math.max(0, wbRemainBudget - (Number(a.tokens) || estAttFn(a.text)));
            continue;
          }
          if (a.muted) continue;
          const toks = Number(a.tokens) || estAttFn(a.text);
          if (toks <= wbRemainBudget) {
            wbRemainBudget -= toks;
            wbAliveFlags[i].add(j);
          }
        } else if (a.kind === 'image' && a.dataUrl) {
          if (!allowHistImgInMode) continue;
          if (isLatestUser) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
            continue;
          }
          if (a.muted) continue;
          if (a.forceWake) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
            continue;
          }
          if (wbKeptImgCount < imgWindowCap) {
            wbAliveImgFlags[i].add(j);
            wbKeptImgCount++;
          }
        }
      }
    }

    const validHistory = visibleActivePool.map((m, idx) => {
      const isRecent = idx >= visibleActivePool.length - 4;
      const isLatestUser = idx === visibleActivePool.length - 1 && m.role === 'user';
      let textContent = m.role === 'assistant' && !isRecent
        ? slimHistoricalReply(m.content)
        : String(m.content || '');
      if (m.role === 'assistant' && typeof foldOldJsonPatchBlocksForApi === 'function') {
        textContent = foldOldJsonPatchBlocksForApi(textContent);
      }
      if (wbUseCasualRoute && !isLatestUser) {
        textContent = textContent.slice(0, 1600);
      }

      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const retainedImgs = [];
      if (atts.length > 0) {
        const aliveTextBlocks = [];
        const foldedNames = [];
        const foldedImgNotes = [];
        atts.forEach((a, j) => {
          if (!a) return;
          if (a.kind === 'text') {
            if (!wbUseCasualRoute && wbAliveFlags[idx].has(j) && a.text) {
              aliveTextBlocks.push(`<用户上传附件 filename="${a.name}">\n${a.text}\n</用户上传附件>`);
            } else {
              foldedNames.push(`${a.name}${wbUseCasualRoute ? '（闲聊模式已省略正文）' : (a.muted ? '（已休眠）' : '（超预算自动折叠）')}`);
            }
          } else if (a.kind === 'image') {
            if (wbAliveImgFlags[idx].has(j) && a.dataUrl) {
              retainedImgs.push(a);
            } else if (!isLatestUser) {
              if (a.muted) {
                foldedImgNotes.push(`[历史图片：${a.name}（已休眠）]`);
              } else if (wbUseCasualRoute && !isMsgCasualFlags[idx]) {
                foldedImgNotes.push(`[历史图片：${a.name}（闲聊模式已省略）]`);
              } else {
                foldedImgNotes.push(`[历史图片：${a.name}（已自动折叠）]`);
              }
            }
          }
        });
        if (aliveTextBlocks.length > 0) textContent += '\n\n' + aliveTextBlocks.join('\n\n');
        if (foldedNames.length > 0) textContent += `\n[历史附件：${foldedNames.join('、')}]`;
        if (foldedImgNotes.length > 0) textContent += `\n${foldedImgNotes.join('\n')}`;
      }
      let wbPureChat = Boolean(isMsgCasualFlags[idx]);
      let wbTargetSpeaker = '';
      if (m.role === 'user') {
        const nextM = visibleActivePool[idx + 1];
        if (nextM && nextM.role === 'assistant' && (nextM._isPureChat || nextM.routeKind === 'casual')) {
          wbPureChat = true;
          wbTargetSpeaker = String(nextM.speaker?.id || '');
        }
      }
      let finalHistText = (typeof MKW_Personas !== 'undefined')
        ? MKW_Personas.formatHistoryContentForApi(m.role, textContent, m.speaker, m.ts, 'chat', curChatCardKey, { isPureChat: wbPureChat, targetSpeakerId: wbTargetSpeaker })
        : textContent;
      if (isLatestUser) {
        const latestPayload = chatHandoffCommitBlock
          ? `${chatHandoffCommitBlock}\n\n${textContent || '请按这份跨部门交接单直接处理。'}`
          : textContent;
        const _wbCurP = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
          ? MKW_Personas.getActivePersona('chat', curChatCardKey)
          : null;
        const _lastWbSameAi = _wbCurP
          ? [...activePool].reverse().find((x) => x && x.role === 'assistant' && !x.isError && !x.isMemNotice && x.speaker?.id === _wbCurP.id)
          : null;
        finalHistText = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatUserTurnWithTime === 'function')
          ? MKW_Personas.formatUserTurnWithTime(latestPayload, { isCasual: Boolean(wbUseCasualRoute), lastSamePersonaTs: Number(_lastWbSameAi?.timestamp || _lastWbSameAi?.ts || 0) })
          : latestPayload;
      }
      if (m.role === 'user' && retainedImgs.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: finalHistText },
            ...retainedImgs.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
          ],
        };
      }
      return { role: m.role, content: finalHistText };
    }).filter(Boolean);
  return { modRoute, activePool, wbRouteDec, wbUseCasualRoute, validHistory };
}

async function buildChatTurnMessages({ chatHandoffCommitBlock, turnAttachments, userText, wbUseCasualRoute, activeModKey, modRoute, activePool, curChatCardKey, curChatCardName, systemPrompt, validHistory, wbRouteDec }) {
    const lastWbAi = Array.isArray(activePool)
      ? [...activePool].reverse().find((x) => x && x.role === 'assistant')
      : null;
    const looksLikeChatWork = Boolean(chatHandoffCommitBlock)
      || (Array.isArray(turnAttachments) && turnAttachments.length > 0)
      || /世界书|条目|角色卡|套皮|同人|匹配|资料库|通用库|图鉴|选角|新建|修改|删除|重写|补丁|json|开场白|人设|导出/i.test(String(userText || ''));
    const jbMsgs = (!wbUseCasualRoute && looksLikeChatWork) ? jbBuildMessages('chat', activeModKey) : { prefix: [], suffix: [], toolChannel: false };
    const presetPrefix = jbMsgs.prefix || []; const presetSuffix = jbMsgs.suffix || [];

    const summaryMsg = (chatSummary && modRoute.memMode !== 'disabled')
      ? [{ role: 'system', content: `=== 你对这张卡较早一起做过的工作的大概印象（仅作自然回忆参考，切勿在对话中提“压缩/备忘录/摘要”，回答时间只用模糊口语如“前几天/昨天下午/早上八点多”，绝不精确报几点几分） ===\n${chatSummary}` }]
      : [];

    let chatPersonaMemMsgs = [];
    const curChatPersonaObj = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
      ? MKW_Personas.getActivePersona('chat', curChatCardKey)
      : null;
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildShiftRosterBlock === 'function') {
      const shiftBlk = MKW_Personas.buildShiftRosterBlock({ dept: 'chat', cardKey: curChatCardKey, existingRoomMsgs: activePool, userText: String(userText || ''), isCasual: Boolean(wbUseCasualRoute) });
      if (shiftBlk) chatPersonaMemMsgs.push({ role: 'system', content: shiftBlk });
    }
    if (curChatPersonaObj?.id && typeof loadPersonaMemory === 'function') {
      try {
        const pMem = await loadPersonaMemory(curChatPersonaObj.id);
        const pLongMem = typeof loadPersonaLongMemory === 'function'
          ? await loadPersonaLongMemory(curChatPersonaObj.id)
          : null;
        const memBlk = MKW_Personas.formatPersonaCrossCardMemory(pMem, {
          currentUserText: String(userText || ''),
          existingRoomMsgs: activePool,
          maxRecentMsgs: 100,
          longMemory: pLongMem,
          workModeLite: !wbUseCasualRoute,
        });
        if (memBlk) chatPersonaMemMsgs.push({ role: 'system', content: memBlk });
      } catch {}
    }

    const prevUserForMood = [...(Array.isArray(activePool) ? activePool : [])].reverse().find((m) => m && m.role === 'user' && String(m.content || '').trim() && String(m.content || '').trim() !== String(userText || '').trim());
    const recentMood = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.detectCasualMood === 'function')
      ? MKW_Personas.detectCasualMood(prevUserForMood?.content || '')
      : '';
    const rhythmSeed = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.pickCasualRhythmSeed === 'function')
      ? MKW_Personas.pickCasualRhythmSeed()
      : '';
    const repeatNote = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildCasualRepeatGuardNote === 'function')
      ? MKW_Personas.buildCasualRepeatGuardNote(validHistory || activePool)
      : '';
    const wbCasualSys = (wbUseCasualRoute && typeof buildCasualSystemPrompt === 'function')
      ? buildCasualSystemPrompt({
          dept: 'chat',
          staticPersonaBlock: typeof MKW_Personas !== 'undefined'
            ? MKW_Personas.buildPersonaSystemBlock({ dept: 'chat', cardKey: curChatCardKey, cardName: curChatCardName, isCasual: true })
            : '',
          summary: (chatSummary && modRoute.memMode !== 'disabled') ? chatSummary : '',
          pendingWorkNote: typeof buildCasualPendingWorkNote === 'function' ? buildCasualPendingWorkNote(lastWbAi) : '',
          recentMood,
          rhythmSeed,
          repeatNote,
          grayEscalation: Boolean(wbRouteDec?.gray),
        })
      : '';
    const messages = [
      ...presetPrefix,
      { role: 'system', content: wbUseCasualRoute && wbCasualSys ? wbCasualSys : `<task>\n${systemPrompt}\n</task>` },
      ...(wbUseCasualRoute ? [] : summaryMsg),
      ...chatPersonaMemMsgs,
      ...(wbUseCasualRoute ? validHistory.slice(-20) : validHistory),
      ...presetSuffix,
    ];
    const casualEpNow = wbUseCasualRoute && wbRouteDec.route?.endpoint ? wbRouteDec.route.endpoint : null;
    const epNow = casualEpNow || modRoute.endpoint || getActiveEndpoint(cfg);
    const isLiveStream = (wbUseCasualRoute ? wbRouteDec.route?.apiMode !== 'profile' : modRoute.apiMode !== 'profile') && epNow && epNow.stream !== false;
  return { looksLikeChatWork, jbMsgs, summaryMsg, chatPersonaMemMsgs, messages, isLiveStream };
}
