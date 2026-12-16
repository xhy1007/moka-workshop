// ===== src/modules/workbench/workbenchChatReply.js =====
// 策划页回复操作清洗与异常分类/错误气泡构造（重构批次9自 workbench/ui.js 拆出）

function normalizeChatReplyOperations(textParsedOps) {
    let parsedOps = textParsedOps;
    // 策划工作台职责收口硬拦截：保留世界书 operations 与角色卡本体字段（target="field"），正则/脚本/全局/文件导出统一由「统筹」承接
    if (parsedOps) {
      const origCardOps = Array.isArray(parsedOps.cardOperations) ? parsedOps.cardOperations : [];
      const keptFieldCardOps = origCardOps.filter((op) => String(op?.target || '').toLowerCase() === 'field');
      const strippedCardCount = origCardOps.length - keptFieldCardOps.length;
      const strippedExtra = strippedCardCount
        + (parsedOps.globalOperations?.length || 0)
        + (parsedOps.exportFiles?.length || 0);
      if (strippedExtra > 0 || strippedCardCount > 0) {
        parsedOps = {
          ...parsedOps,
          cardOperations: keptFieldCardOps,
          globalOperations: [],
          exportFiles: [],
          _strippedNonWbCount: strippedExtra,
        };
      }
    }
  return parsedOps;
}

function classifyChatTurnError(err) {
    const isAbortErr = err?.name === 'AbortError';
    const classifiedErr = (!isAbortErr && typeof classifyUpstreamPayloadError === 'function')
      ? classifyUpstreamPayloadError(err)
      : null;
    const errMsg = isAbortErr ? '已手动停止本次生成' : (err?.message || String(err));
    let toastErrMsg = errMsg;
    let errBubble;
    if (isAbortErr) {
      errBubble = {
        role: 'notice',
        isError: false,
        ts: Date.now(),
        content: '⏹ 已手动停止本次生成',
      };
    } else if (classifiedErr) {
      const errTitle = String(classifiedErr.title || '请求体超出上游上下文限制').trim();
      const errAdvice = String(classifiedErr.advice || classifiedErr.detail || classifiedErr.message || '').trim();
      const friendlyMsg = errAdvice ? `${errTitle}\n${errAdvice}` : errTitle;
      toastErrMsg = errAdvice ? `${errTitle}：${errAdvice}` : errTitle;
      errBubble = {
        role: 'assistant',
        isError: true,
        ts: Date.now(),
        content: friendlyMsg,
      };
    } else {
      errBubble = {
        role: 'assistant',
        isError: true,
        ts: Date.now(),
        content: errMsg.startsWith('连接失败') ? errMsg : `连接失败：${errMsg}`,
      };
    }
  return { isAbortErr, classifiedErr, errMsg, toastErrMsg, errBubble };
}
