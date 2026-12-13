// ===== src/bridges/variableBridge.js =====
// 预留桥梁 2：角色/聊天/MVU 双层变量（message 楼层级 + chat 聊天级）统一读写、快照回滚与事件通知
const MKW_VariableBridge = (function () {
  const snapshots = new Map();

  function safeClone(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    try { return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch {}
    return Array.isArray(v) ? v.slice() : { ...v };
  }

  function getHelper() {
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    return topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
  }

  function resolveTargetFloor(floor = -1) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (typeof floor === 'number' && floor >= 0 && floor < chat.length) return floor;
    for (let i = chat.length - 1; i >= 0; i--) {
      if (chat[i] && !chat[i].is_user) return i;
    }
    return chat.length > 0 ? chat.length - 1 : -1;
  }

  function peekMessageVarsAtFloor(floor) {
    if (typeof floor !== 'number' || floor < 0) return {};
    const th = getHelper();
    try {
      if (th && typeof th.getVariables === 'function') {
        const mv = th.getVariables({ type: 'message', message_id: floor });
        if (mv && typeof mv === 'object' && Object.keys(mv).length > 0) {
          return mv;
        }
      }
    } catch {}
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const msg = ctx?.chat?.[floor];
      if (msg && Array.isArray(msg.variables)) {
        const sw = Number(msg.swipe_id) || 0;
        const slot = msg.variables[sw] || msg.variables[0];
        if (slot && typeof slot === 'object') return slot;
      }
    } catch {}
    return {};
  }

  function readMessageVarsAtFloor(floor) {
    const raw = peekMessageVarsAtFloor(floor);
    return raw && typeof raw === 'object' && Object.keys(raw).length > 0 ? safeClone(raw) : {};
  }

  function peekVariables(floor = -1) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const th = getHelper();
    const targetFloor = resolveTargetFloor(floor);
    const chatVars = ctx?.chatMetadata?.variables && typeof ctx.chatMetadata.variables === 'object'
      ? ctx.chatMetadata.variables
      : {};
    let helperVars = {};
    let charVars = {};
    let globalVars = {};
    try {
      if (th && typeof th.getVariables === 'function') {
        helperVars = th.getVariables({ type: 'chat' }) || {};
        try { charVars = th.getVariables({ type: 'character' }) || {}; } catch {}
        try { globalVars = th.getVariables({ type: 'global' }) || {}; } catch {}
      }
    } catch {}
    const messageVars = targetFloor >= 0 ? peekMessageVarsAtFloor(targetFloor) : {};
    return { chatVars, helperVars, messageVars, charVars, globalVars, floor: targetFloor };
  }

  function writeMessageVarsAtFloor(floor, patch, { replace = false } = {}) {
    if (typeof floor !== 'number' || floor < 0 || !patch || typeof patch !== 'object') return null;
    const th = getHelper();
    let thRet = null;
    try {
      if (th) {
        if (replace && typeof th.replaceVariables === 'function') {
          thRet = th.replaceVariables(safeClone(patch), { type: 'message', message_id: floor });
        } else if (typeof th.insertOrAssignVariables === 'function') {
          thRet = th.insertOrAssignVariables(safeClone(patch), { type: 'message', message_id: floor });
        }
      }
    } catch {}
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const msg = ctx?.chat?.[floor];
      if (msg) {
        const sw = Number(msg.swipe_id) || 0;
        if (!Array.isArray(msg.variables)) msg.variables = [];
        const cur = (msg.variables[sw] && typeof msg.variables[sw] === 'object') ? msg.variables[sw] : {};
        msg.variables[sw] = replace ? safeClone(patch) : { ...cur, ...safeClone(patch) };
      }
    } catch {}
    return thRet && typeof thRet.then === 'function' ? thRet : null;
  }

  function notifyMvuDataUpdated(floor, varsObj, { emitMessageUpdated = true, skipGlobalBroadcast = false } = {}) {
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const emit = (typeof eventEmit === 'function' ? eventEmit : null) || topWin?.eventEmit;
    const payload = varsObj || readVariables(floor);
    const stat = payload?.messageVars?.stat_data || payload?.helperVars?.stat_data || payload?.chatVars?.stat_data || {};
    if (!skipGlobalBroadcast && typeof emit === 'function') {
      for (const evName of ['mag_variable_update_ended', 'mvu_variable_update_ended', 'variable_updated']) {
        try { emit(evName, { stat_data: stat }, floor); } catch {}
      }
    }
    if (emitMessageUpdated) {
      try {
        const es = ctx?.eventSource || topWin?.eventSource;
        const et = ctx?.event_types || topWin?.event_types;
        if (es && typeof es.emit === 'function' && et?.MESSAGE_UPDATED && typeof floor === 'number' && floor >= 0) {
          es.emit(et.MESSAGE_UPDATED, floor);
        }
      } catch {}
    }
  }

  function readVariables(floor = -1) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const th = getHelper();
    const targetFloor = resolveTargetFloor(floor);
    const chatVars = ctx?.chatMetadata?.variables && typeof ctx.chatMetadata.variables === 'object'
      ? safeClone(ctx.chatMetadata.variables)
      : {};
    let helperVars = {};
    let charVars = {};
    let globalVars = {};
    try {
      if (th && typeof th.getVariables === 'function') {
        helperVars = safeClone(th.getVariables({ type: 'chat' }) || {});
        try { charVars = safeClone(th.getVariables({ type: 'character' }) || {}); } catch {}
        try { globalVars = safeClone(th.getVariables({ type: 'global' }) || {}); } catch {}
      }
    } catch {}
    const messageVars = targetFloor >= 0 ? readMessageVarsAtFloor(targetFloor) : {};
    return { chatVars, helperVars, messageVars, charVars, globalVars, floor: targetFloor };
  }

  function saveSnapshot(label = '变量改动前快照', floor = -1, { writeChatVars = true } = {}) {
    const id = `vsnap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    snapshots.set(id, { id, label, timestamp: Date.now(), writeChatVars: Boolean(writeChatVars), data: readVariables(floor) });
    return id;
  }

  function rollback(snapshotId) {
    const snap = snapshots.get(snapshotId);
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const th = getHelper();
    if (!snap) return false;
    const shouldRestoreChat = snap.writeChatVars !== false;
    if (shouldRestoreChat) {
      if (ctx) {
        ctx.chatMetadata = ctx.chatMetadata || {};
        ctx.chatMetadata.variables = safeClone(snap.data.chatVars);
        try { ctx.saveMetadataDebounced?.(); } catch {}
      }
      try {
        if (th && typeof th.replaceVariables === 'function') {
          th.replaceVariables(safeClone(snap.data.helperVars), { type: 'chat' });
        }
      } catch {}
    }
    if (typeof snap.data.floor === 'number' && snap.data.floor >= 0) {
      // 若快照前楼层为空，保留 chat/helper 的 stat_data 兜底，避免撤回把状态栏数据清空导致空白
      const restoreMsg = (snap.data.messageVars && Object.keys(snap.data.messageVars).length > 0)
        ? snap.data.messageVars
        : (snap.data.helperVars?.stat_data ? { stat_data: snap.data.helperVars.stat_data }
          : (snap.data.chatVars?.stat_data ? { stat_data: snap.data.chatVars.stat_data } : {}));
      if (Object.keys(restoreMsg).length > 0) {
        writeMessageVarsAtFloor(snap.data.floor, restoreMsg, { replace: true });
      }
      notifyMvuDataUpdated(snap.data.floor, snap.data, { skipGlobalBroadcast: !shouldRestoreChat });
    }
    return true;
  }

  function patchVariables(patch = {}, { createSnapshot = true, floor = -1, replaceStatData = false, skipMessageUpdated = false, writeChatVars = true, skipGlobalBroadcast = false } = {}) {
    if (!patch || typeof patch !== 'object') return { ok: false, reason: '无效的变量补丁对象' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const th = getHelper();
    const targetFloor = resolveTargetFloor(floor);
    const shouldWriteChat = Boolean(writeChatVars) || targetFloor < 0;
    const snapshotId = createSnapshot ? saveSnapshot('变量补丁前', targetFloor, { writeChatVars: shouldWriteChat }) : null;

    const writePromises = [];
    if (shouldWriteChat) {
      if (ctx) {
        ctx.chatMetadata = ctx.chatMetadata || {};
        ctx.chatMetadata.variables = { ...(ctx.chatMetadata.variables || {}), ...safeClone(patch) };
        try { ctx.saveMetadataDebounced?.(); } catch {}
      }
      try {
        let chatRet = null;
        if (replaceStatData && th && typeof th.replaceVariables === 'function' && patch.stat_data && typeof patch.stat_data === 'object') {
          const curChat = typeof th.getVariables === 'function' ? (th.getVariables({ type: 'chat' }) || {}) : {};
          const nextChat = { ...(curChat && typeof curChat === 'object' ? safeClone(curChat) : {}), ...safeClone(patch) };
          chatRet = th.replaceVariables(nextChat, { type: 'chat' });
        } else if (th && typeof th.insertOrAssignVariables === 'function') {
          chatRet = th.insertOrAssignVariables(safeClone(patch), { type: 'chat' });
        }
        if (chatRet && typeof chatRet.then === 'function') writePromises.push(chatRet);
      } catch {}
    }
    if (targetFloor >= 0) {
      let msgRet = null;
      if (replaceStatData && patch.stat_data && typeof patch.stat_data === 'object') {
        const curMsg = readMessageVarsAtFloor(targetFloor);
        const nextMsg = { ...(curMsg && typeof curMsg === 'object' ? safeClone(curMsg) : {}), ...safeClone(patch) };
        msgRet = writeMessageVarsAtFloor(targetFloor, nextMsg, { replace: true });
      } else {
        msgRet = writeMessageVarsAtFloor(targetFloor, patch, { replace: false });
      }
      if (msgRet && typeof msgRet.then === 'function') writePromises.push(msgRet);
      notifyMvuDataUpdated(targetFloor, null, { emitMessageUpdated: !skipMessageUpdated, skipGlobalBroadcast });
    }

    return {
      ok: true,
      floor: targetFloor,
      snapshotId,
      writePromise: writePromises.length > 0 ? Promise.allSettled(writePromises) : null,
      rollback: () => (snapshotId ? rollback(snapshotId) : false)
    };
  }

  // 兜底：若目标楼层缺少 MVU 楼层级 stat_data（例如诊断失败、取消或跳过更新），自动继承上一楼/全局 stat_data 写入本楼
  function ensureFloorStatData(floor = -1) {
    const targetFloor = resolveTargetFloor(floor);
    if (targetFloor < 0) return false;
    const cur = readVariables(targetFloor);
    const hasFloorStat = Boolean(cur.messageVars?.stat_data && typeof cur.messageVars.stat_data === 'object' && Object.keys(cur.messageVars.stat_data).length > 0);
    if (hasFloorStat) {
      notifyMvuDataUpdated(targetFloor, cur);
      return true;
    }

    let inherited = null;
    let inheritedOwner = null;
    for (let i = targetFloor - 1; i >= 0 && !inherited; i--) {
      const prevMv = readMessageVarsAtFloor(i);
      if (prevMv?.stat_data && typeof prevMv.stat_data === 'object' && Object.keys(prevMv.stat_data).length > 0) {
        inherited = prevMv.stat_data;
        inheritedOwner = prevMv;
      }
    }
    if (!inherited && cur.helperVars?.stat_data && Object.keys(cur.helperVars.stat_data).length > 0) {
      inherited = cur.helperVars.stat_data;
      inheritedOwner = cur.helperVars;
    }
    if (!inherited && cur.chatVars?.stat_data && Object.keys(cur.chatVars.stat_data).length > 0) {
      inherited = cur.chatVars.stat_data;
      inheritedOwner = cur.chatVars;
    }
    if (!inherited) return false;

    const inheritedPatch = { stat_data: safeClone(inherited) };
    if (inheritedOwner && typeof inheritedOwner === 'object') {
      for (const k of ['initialized_lorebooks', 'display_data', 'delta_data', 'schema']) {
        if (inheritedOwner[k] !== undefined && inheritedOwner[k] !== null && cur.messageVars?.[k] === undefined) {
          inheritedPatch[k] = safeClone(inheritedOwner[k]);
        }
      }
    }
    writeMessageVarsAtFloor(targetFloor, inheritedPatch, { replace: false });
    notifyMvuDataUpdated(targetFloor, null, { skipGlobalBroadcast: true });
    return true;
  }

  function resolveInitialStatData(floor = -1) {
    const isGood = (o) => Boolean(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0);
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const targetFloor = resolveTargetFloor(floor);
    // 1) 优先从 MVU 全局接口读取（若 MVU 已加载）
    try {
      const mvu = topWin?.Mvu;
      if (mvu && typeof mvu.getMvuData === 'function') {
        if (targetFloor >= 0) {
          const dMsg = mvu.getMvuData({ type: 'message', message_id: targetFloor });
          if (isGood(dMsg?.stat_data)) return safeClone(dMsg.stat_data);
        }
        const dChat = mvu.getMvuData({ type: 'chat' });
        if (isGood(dChat?.stat_data)) return safeClone(dChat.stat_data);
      }
    } catch {}
    // 2) 其次尝试 EjsTemplate.initialVariables
    try {
      const ejsInit = topWin?.EjsTemplate?.initialVariables;
      if (isGood(ejsInit?.stat_data)) return safeClone(ejsInit.stat_data);
      if (isGood(ejsInit)) return safeClone(ejsInit);
    } catch {}
    // 3) 兜底扫描角色绑定世界书中的 [InitVar] / [InitialVariables] JSON 初始变量表
    try {
      const th = getHelper();
      if (th && typeof th.getCharWorldbookNames === 'function' && typeof th.getWorldbook === 'function') {
        const namesObj = th.getCharWorldbookNames('current');
        const wbNames = [namesObj?.primary, ...(Array.isArray(namesObj?.additional) ? namesObj.additional : [])].filter(Boolean);
        for (const wbName of wbNames) {
          const entries = th.getWorldbook(wbName);
          if (!Array.isArray(entries)) continue;
          for (const entry of entries) {
            const name = String(entry?.name || entry?.comment || '');
            const content = String(entry?.content || '');
            if (!/\[initvar\]|\[initialvariables\]|@@initial_variables/i.test(name + '\n' + content.slice(0, 120))) continue;
            const trimmed = content.trim();
            const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
            if (!jsonMatch) continue;
            try {
              const parsed = JSON.parse(jsonMatch[0]);
              if (isGood(parsed?.stat_data)) return safeClone(parsed.stat_data);
              if (isGood(parsed)) return safeClone(parsed);
            } catch {}
          }
        }
      }
    } catch {}
    return null;
  }

  function detectCardVariableProfile() {
    const hasStatData = (obj) => Boolean(obj && typeof obj === 'object' && !Array.isArray(obj) && obj.stat_data && typeof obj.stat_data === 'object' && !Array.isArray(obj.stat_data) && Object.keys(obj.stat_data).length > 0);
    // v1.8.15 零拷贝快速探测：直接按引用短路检查，避免触发多MB变量树深拷贝风暴
    const targetFloor = resolveTargetFloor(-1);
    if (targetFloor >= 0 && hasStatData(peekMessageVarsAtFloor(targetFloor))) {
      return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
    }
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    if (hasStatData(ctx?.chatMetadata?.variables)) {
      return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
    }
    const th = getHelper();
    try {
      if (th && typeof th.getVariables === 'function') {
        if (hasStatData(th.getVariables({ type: 'chat' }))) {
          return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
        }
        try {
          if (hasStatData(th.getVariables({ type: 'character' }))) {
            return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
          }
        } catch {}
      }
    } catch {}


    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      if (topWin?.Mvu && typeof topWin.Mvu.getMvuData === 'function') {
        const mvuChat = topWin.Mvu.getMvuData({ type: 'chat' });
        if (hasStatData(mvuChat)) {
          return { isVariableCard: true, kind: 'mvu', source: 'Mvu', reason: '检测到 MVU 框架变量结构' };
        }
      }
      const ejsInit = topWin?.EjsTemplate?.initialVariables;
      if (ejsInit && typeof ejsInit === 'object' && !Array.isArray(ejsInit) && Object.keys(ejsInit).length > 0) {
        return { isVariableCard: true, kind: 'ejs', source: 'EjsTemplate.initialVariables', reason: '检测到提示词模板 initialVariables 变量结构' };
      }
    } catch {}

    let cardInfo = null;
    try {
      if (typeof inspectCurrentCharacterCard === 'function') cardInfo = inspectCurrentCharacterCard();
    } catch {}

    if (cardInfo && cardInfo.available) {
      const VAR_SIG = /\bstat_data\b|<UpdateVariable>|UpdateVariable|insertOrAssignVariables|replaceVariables|\bgetVariables\b|_\.set\(|_\.assign\(|\{\{(?:setvar|addvar|incvar|decvar)::|\bmvu\b|@@initial_variables|\[InitialVariables\]|\b(?:getvar|setvar|incvar|decvar|addvar)\s*\(/i;
      const scriptsText = (cardInfo.helperScripts || []).map((s) => `${s?.name || ''}\n${s?.content || ''}`).join('\n');
      if (VAR_SIG.test(scriptsText)) {
        return { isVariableCard: true, kind: 'card_script', source: 'helperScripts', reason: '检测到角色卡内变量脚本' };
      }
      const regexText = (cardInfo.regexScripts || []).map((r) => `${r?.scriptName || ''}\n${r?.findRegex || ''}\n${r?.replaceString || ''}`).join('\n');
      if (VAR_SIG.test(regexText)) {
        return { isVariableCard: true, kind: 'card_regex', source: 'regexScripts', reason: '检测到角色卡局部正则包含变量更新规则' };
      }
      const fieldText = Object.values(cardInfo.fields || {}).join('\n');
      if (VAR_SIG.test(fieldText)) {
        return { isVariableCard: true, kind: 'card_field', source: 'fields', reason: '检测到角色卡设定包含变量规则' };
      }
    }

    return {
      isVariableCard: false,
      kind: 'text_card',
      source: 'none',
      reason: '当前角色卡未检测到 stat_data 或卡内变量脚本/规则，判定为纯文字卡'
    };
  }

  return {
    peekVariables,
    readVariables,
    readMessageVarsAtFloor,
    detectCardVariableProfile,
    saveSnapshot,
    rollback,
    patchVariables,
    ensureFloorStatData,
    resolveInitialStatData,
    notifyMvuDataUpdated
  };
})();
