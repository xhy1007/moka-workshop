// ===== src/modules/workbench/workbenchChatReply.js =====
// 策划页回复操作清洗与异常分类/错误气泡构造（重构批次9自 workbench/ui.js 拆出）

function normalizeChatReplyOperations(textParsedOps) {
    const parsedOps = textParsedOps;
    // v2.3.6：策划与统筹能力对等，保留角色卡字段/正则/脚本、预设、全局操作；删除动作由校验/应用层硬拦截
    return parsedOps;
}

function countChatReplyOps(parsedOps) {
  if (!parsedOps || typeof parsedOps !== 'object') return 0;
  return (parsedOps.operations?.length || 0)
    + (parsedOps.cardOperations?.length || 0)
    + (parsedOps.globalOperations?.length || 0)
    + (parsedOps.regexOperations?.length || 0)
    + (parsedOps.scriptOperations?.length || 0)
    + (parsedOps.presetOperations?.length || 0)
    + (parsedOps.exportFiles?.length || 0);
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
      let errAdvice = String(classifiedErr.advice || classifiedErr.detail || classifiedErr.message || '').trim();
      if (/开启工具|按需目录/.test(errAdvice)) {
        errAdvice = '当前勾选内容总体积超出接口限制，可取消勾选非必要文件或精简历史后重试。';
      }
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
