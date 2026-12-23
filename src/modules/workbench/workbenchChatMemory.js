// ===== src/modules/workbench/workbenchChatMemory.js =====
// 策划页工作记忆自动压缩（重构批次5自 workbench/ui.js 拆出）

async function autoCompressChatMemoryIfNeeded(modal) {
  if (autoCompressingMem || currentAbortCtrl) return;
  const route = typeof resolveModuleRoute === 'function'
    ? resolveModuleRoute(cfg, 'card_mod')
    : { memMode: 'disabled', keepRounds: 25 };
  const mode = route.memMode || 'disabled';
  if (mode === 'disabled') return;

  // 严格 x / +x 轮等距工作压缩：只计工作记录，跳过纯闲聊，满 x 轮(2x条)一次性归档并保留 [时间 · 经手人] 标签
  const cycleCount = Math.max(2, (Number(route.keepRounds) || 25) * 2);
  const workMsgs = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
    ? MKW_Personas.extractWorkMessagesForCompression(chatHistory)
    : chatHistory.filter((m) => !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice' && !m._isPureChat && m.routeKind !== 'casual');
  if (workMsgs.length < cycleCount) return;
  const toArchive = workMsgs.slice(0, cycleCount);
  const tagOf = (m) => (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatWorkMsgTagForCompression === 'function')
    ? MKW_Personas.formatWorkMsgTagForCompression(m)
    : (m.role === 'user' ? '[玩家]' : '[策划]');

  if (mode === 'local') {
    const lines = [];
    for (const m of toArchive) {
      const tg = tagOf(m);
      if (m.role === 'user') {
        lines.push(`• ${tg} 指令: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
      } else {
        const opSum = m.parsedOps?.summary ? String(m.parsedOps.summary).replace(/\s+/g, ' ').slice(0, 220) : '';
        const txt = opSum || String(m.content || '').replace(/\s+/g, ' ').slice(0, 220);
        lines.push(`• ${tg} 记录: ${txt}`);
      }
      m.archivedInSummary = true;
    }
    const merged = [chatSummary, lines.join('\n')].filter(Boolean).join('\n');
    chatSummary = typeof trimMemoryLines === 'function' ? trimMemoryLines(merged, 8000) : merged.slice(-8000);
    schedulePersistChatSession();
    if (modal) renderChatLog(modal);
    return;
  }

  // mode === 'ai': 满 x 轮工作对话后走「记忆压缩」专用线路，不强行关流式以兼容假流式中转
  if (Date.now() < chatMemCompressCooldownUntil) return;
  autoCompressingMem = true;
  const cardKeyAtStart = activeChatCardKey;
  try {
    const transcript = toArchive.map((m) => `${tagOf(m)}：${slimHistoricalReply(m.content).slice(0, 2000)}`).join('\n\n');
    const sumPrompt = typeof buildMemoryCompressionMessages === 'function'
      ? buildMemoryCompressionMessages('card_mod', chatSummary, transcript)
      : [
          { role: 'system', content: '你是角色卡工坊工作交接备忘录提炼助手。请将已有备忘与早期工作记录融合重写为高密度中文分点备忘，保留每条记录的 [时间 · 经手人] 标签，后轮覆盖前轮冲突决定。' },
          { role: 'user', content: `${chatSummary ? `【此前已有备忘】\n${chatSummary}\n\n` : ''}【需要压缩归档的早期工作记录】\n${transcript}` },
        ];
    const nextMemo = typeof sendWithModuleJailbreak === 'function'
      ? await sendWithModuleJailbreak(cfg, 'card_mod', sumPrompt, { source: '静默压缩策划工作记忆', jbFlow: 'memory', cleanJbWrappers: true })
      : await sendModuleChatCompletion(cfg, 'card_mod', sumPrompt, { source: '静默压缩策划工作记忆' });
    if (activeChatCardKey !== cardKeyAtStart) return;
    if (nextMemo && String(nextMemo).trim()) {
      chatSummary = String(nextMemo).trim();
      for (const m of toArchive) m.archivedInSummary = true;
      chatHistory.push({
        role: 'notice',
        isMemNotice: true,
        content: '工作记忆已压缩',
        memNoticeType: 'work',
      });
      schedulePersistChatSession();
      if (modal) renderChatLog(modal);
    }
  } catch (err) {
    chatMemCompressCooldownUntil = Date.now() + 5 * 60 * 1000;
    const msg = err?.message || String(err || '未知错误');
    console.warn('[幕后工坊·策划] 静默压缩策划工作记忆失败，进入5分钟冷却:', msg);
    try {
      if (typeof pushApiDiagLog === 'function') {
        pushApiDiagLog({
          ok: false,
          source: '静默压缩策划工作记忆',
          diagnosis: `压缩失败（5分钟冷却）: ${msg}`,
        });
      }
    } catch {}
  } finally {
    autoCompressingMem = false;
  }
}
