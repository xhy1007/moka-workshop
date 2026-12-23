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
    if (Number.isInteger(floor) && floor >= 0 && floor < chat.length) return floor;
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
    if (!Number.isInteger(floor) || floor < 0 || !patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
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

  function notifyMvuDataUpdated(floor, varsObj, { emitMessageUpdated = true, skipGlobalBroadcast = (typeof floor === 'number' && floor >= 0) } = {}) {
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
      const restoreChatVars = (snap.data.chatVars && typeof snap.data.chatVars === 'object') ? snap.data.chatVars : {};
      const restoreHelperVars = (snap.data.helperVars && typeof snap.data.helperVars === 'object') ? snap.data.helperVars : {};
      if (ctx) {
        ctx.chatMetadata = ctx.chatMetadata || {};
        ctx.chatMetadata.variables = safeClone(restoreChatVars);
        try { ctx.saveMetadataDebounced?.(); } catch {}
      }
      try {
        if (th && typeof th.replaceVariables === 'function') {
          th.replaceVariables(safeClone(restoreHelperVars), { type: 'chat' });
        }
      } catch {}
    }
    if (typeof snap.data.floor === 'number' && snap.data.floor >= 0) {
      // 若快照前楼层为空，保留 chat/helper 的 stat_data 兜底；若原本皆为空则以 {} 全量覆写清空脏变量
      const restoreMsg = (snap.data.messageVars && Object.keys(snap.data.messageVars).length > 0)
        ? snap.data.messageVars
        : (snap.data.helperVars?.stat_data ? { stat_data: snap.data.helperVars.stat_data }
          : (snap.data.chatVars?.stat_data ? { stat_data: snap.data.chatVars.stat_data } : {}));
      writeMessageVarsAtFloor(snap.data.floor, restoreMsg, { replace: true });
      notifyMvuDataUpdated(snap.data.floor, snap.data, { skipGlobalBroadcast: !shouldRestoreChat });
    }
    return true;
  }

  function patchVariables(patch = {}, { createSnapshot = true, floor = -1, replaceStatData = false, replaceAll = false, removedRootKeys = [], skipMessageUpdated = false, writeChatVars = undefined, skipGlobalBroadcast = undefined } = {}) {
    if (!patch || typeof patch !== 'object') return { ok: false, reason: '无效的变量补丁对象' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const th = getHelper();
    const targetFloor = resolveTargetFloor(floor);
    const shouldWriteChat = writeChatVars === undefined ? (targetFloor < 0) : (Boolean(writeChatVars) || targetFloor < 0);
    const snapshotId = createSnapshot ? saveSnapshot('变量补丁前', targetFloor, { writeChatVars: shouldWriteChat }) : null;
    const removedKeys = Array.isArray(removedRootKeys)
      ? removedRootKeys.filter((k) => typeof k === 'string' && !Object.prototype.hasOwnProperty.call(patch, k))
      : [];
    const hasRemovals = removedKeys.length > 0;

    const writePromises = [];
    if (shouldWriteChat) {
      if (ctx) {
        ctx.chatMetadata = ctx.chatMetadata || {};
        if (replaceAll) {
          ctx.chatMetadata.variables = safeClone(patch);
        } else {
          const nextMeta = { ...(ctx.chatMetadata.variables || {}), ...safeClone(patch) };
          for (const rk of removedKeys) delete nextMeta[rk];
          ctx.chatMetadata.variables = nextMeta;
        }
        try { ctx.saveMetadataDebounced?.(); } catch {}
      }
      try {
        let chatRet = null;
        if (replaceAll && th && typeof th.replaceVariables === 'function') {
          chatRet = th.replaceVariables(safeClone(patch), { type: 'chat' });
        } else if ((hasRemovals || (replaceStatData && patch.stat_data && typeof patch.stat_data === 'object')) && th && typeof th.replaceVariables === 'function') {
          const curChat = typeof th.getVariables === 'function' ? (th.getVariables({ type: 'chat' }) || {}) : {};
          const nextChat = { ...(curChat && typeof curChat === 'object' ? safeClone(curChat) : {}), ...safeClone(patch) };
          for (const rk of removedKeys) delete nextChat[rk];
          chatRet = th.replaceVariables(nextChat, { type: 'chat' });
        } else if (th && typeof th.insertOrAssignVariables === 'function') {
          chatRet = th.insertOrAssignVariables(safeClone(patch), { type: 'chat' });
        }
        if (chatRet && typeof chatRet.then === 'function') writePromises.push(chatRet);
      } catch {}
    }
    if (targetFloor >= 0) {
      let msgRet = null;
      if (replaceAll) {
        msgRet = writeMessageVarsAtFloor(targetFloor, patch, { replace: true });
      } else if (hasRemovals || (replaceStatData && patch.stat_data && typeof patch.stat_data === 'object')) {
        const curMsg = readMessageVarsAtFloor(targetFloor);
        const nextMsg = { ...(curMsg && typeof curMsg === 'object' ? safeClone(curMsg) : {}), ...safeClone(patch) };
        for (const rk of removedKeys) delete nextMsg[rk];
        msgRet = writeMessageVarsAtFloor(targetFloor, nextMsg, { replace: true });
      } else {
        msgRet = writeMessageVarsAtFloor(targetFloor, patch, { replace: false });
      }
      if (msgRet && typeof msgRet.then === 'function') writePromises.push(msgRet);
      const effectiveSkipGlobal = skipGlobalBroadcast !== undefined ? Boolean(skipGlobalBroadcast) : (!shouldWriteChat || targetFloor >= 0);
      notifyMvuDataUpdated(targetFloor, null, { emitMessageUpdated: !skipMessageUpdated, skipGlobalBroadcast: effectiveSkipGlobal });
    }

    const settledWritePromise = writePromises.length > 0
      ? Promise.allSettled(writePromises).then((results) => {
          const rejected = results.filter((r) => r.status === 'rejected');
          if (rejected.length > 0) {
            try {
              console.warn('[MKW_VariableBridge] patchVariables write rejected:', rejected.map((r) => r.reason));
            } catch {}
          }
          return results;
        })
      : null;

    return {
      ok: true,
      floor: targetFloor,
      snapshotId,
      writePromise: settledWritePromise,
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
      notifyMvuDataUpdated(targetFloor, cur, { skipGlobalBroadcast: true });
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
    for (const k of ['initialized_lorebooks', 'schema']) {
      if (inheritedPatch[k] !== undefined || cur.messageVars?.[k] !== undefined) continue;
      const helperVal = cur.helperVars?.[k];
      const chatVal = cur.chatVars?.[k];
      if (helperVal !== undefined && helperVal !== null) {
        inheritedPatch[k] = safeClone(helperVal);
      } else if (chatVal !== undefined && chatVal !== null) {
        inheritedPatch[k] = safeClone(chatVal);
      } else {
        for (let i = targetFloor - 1; i >= 0; i--) {
          const prevMv = readMessageVarsAtFloor(i);
          if (prevMv?.[k] !== undefined && prevMv?.[k] !== null) {
            inheritedPatch[k] = safeClone(prevMv[k]);
            break;
          }
        }
      }
    }
    writeMessageVarsAtFloor(targetFloor, inheritedPatch, { replace: false });
    notifyMvuDataUpdated(targetFloor, null, { skipGlobalBroadcast: true });
    return true;
  }

  const wbInitEntriesCache = new Map();

  function isGoodStatObj(o) {
    return Boolean(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0);
  }

  function extractInitStatFromEntries(entries) {
    const list = Array.isArray(entries)
      ? entries
      : (entries && typeof entries === 'object' ? Object.values(entries) : []);
    for (const entry of list) {
      const name = String(entry?.name || entry?.comment || '');
      const content = String(entry?.content || '');
      if (!/\[initvar\]|\[initialvariables\]|@@initial_variables/i.test(name + '\n' + content.slice(0, 120))) continue;
      const trimmed = content.trim();
      const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
      if (!jsonMatch) continue;
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        if (isGoodStatObj(parsed?.stat_data)) return safeClone(parsed.stat_data);
        if (isGoodStatObj(parsed)) return safeClone(parsed);
      } catch {}
    }
    return null;
  }

  function resolveInitialStatFromRuntime(floor = -1) {
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const targetFloor = resolveTargetFloor(floor);
    // 1) 优先从 MVU 全局接口读取（若 MVU 已加载）
    try {
      const mvu = topWin?.Mvu;
      if (mvu && typeof mvu.getMvuData === 'function') {
        if (targetFloor >= 0) {
          const dMsg = mvu.getMvuData({ type: 'message', message_id: targetFloor });
          if (isGoodStatObj(dMsg?.stat_data)) return safeClone(dMsg.stat_data);
        }
        const dChat = mvu.getMvuData({ type: 'chat' });
        if (isGoodStatObj(dChat?.stat_data)) return safeClone(dChat.stat_data);
      }
    } catch {}
    // 2) 其次尝试 EjsTemplate.initialVariables
    try {
      const ejsInit = topWin?.EjsTemplate?.initialVariables;
      if (isGoodStatObj(ejsInit?.stat_data)) return safeClone(ejsInit.stat_data);
      if (isGoodStatObj(ejsInit)) return safeClone(ejsInit);
    } catch {}
    return null;
  }

  function collectCharWorldbookNamesSync(th) {
    try {
      if (th && typeof th.getCharWorldbookNames === 'function') {
        const namesObj = th.getCharWorldbookNames('current');
        if (namesObj && typeof namesObj.then !== 'function') {
          return [namesObj?.primary, ...(Array.isArray(namesObj?.additional) ? namesObj.additional : [])].filter((n) => n && !isUndercurrentMirrorWorldbook(n));
        }
      }
    } catch (err) { storageWarning('collectCharWorldbookNamesSync', err); }
    try {
      if (typeof getCurrentCharInfo === 'function') {
        const bound = getCurrentCharInfo()?.boundBook;
        if (bound) return [bound];
      }
    } catch (err) { storageWarning('collectCharWorldbookNamesSync', err); }
    return [];
  }

  async function resolveInitialStatDataAsync(floor = -1) {
    const fromRuntime = resolveInitialStatFromRuntime(floor);
    if (fromRuntime) return fromRuntime;
    // 3) 兜底异步扫描角色绑定世界书中的 [InitVar] / [InitialVariables] JSON 初始变量表
    try {
      const th = getHelper();
      let wbNames = [];
      if (th && typeof th.getCharWorldbookNames === 'function') {
        const namesObj = await th.getCharWorldbookNames('current');
        wbNames = [namesObj?.primary, ...(Array.isArray(namesObj?.additional) ? namesObj.additional : [])].filter(Boolean);
      } else {
        wbNames = collectCharWorldbookNamesSync(th);
      }
      for (const wbName of wbNames) {
        let entries = null;
        if (th && typeof th.getWorldbook === 'function') {
          try { entries = await th.getWorldbook(wbName); } catch {}
        } else if (typeof getWorldbook === 'function') {
          try { entries = await getWorldbook(wbName); } catch {}
        } else if (th && typeof th.getWorldbookSync === 'function') {
          try { entries = th.getWorldbookSync(wbName); } catch {}
        }
        if (entries && (Array.isArray(entries) || typeof entries === 'object')) {
          wbInitEntriesCache.set(wbName, entries);
          const hit = extractInitStatFromEntries(entries);
          if (hit) return hit;
        }
      }
    } catch {}
    return null;
  }

  function resolveInitialStatData(floor = -1) {
    const fromRuntime = resolveInitialStatFromRuntime(floor);
    if (fromRuntime) return fromRuntime;
    // 3) 同步兜底：优先使用 getWorldbookSync / 已缓存的世界书条目；若 getWorldbook 返回 Promise 则后台预热缓存供后续同步读取
    try {
      const th = getHelper();
      const wbNames = collectCharWorldbookNamesSync(th);
      for (const wbName of wbNames) {
        let entries = null;
        if (th && typeof th.getWorldbookSync === 'function') {
          try { entries = th.getWorldbookSync(wbName); } catch {}
        }
        if (!entries && wbInitEntriesCache.has(wbName)) {
          entries = wbInitEntriesCache.get(wbName);
        }
        if (!entries && typeof wbEntriesCache !== 'undefined' && wbEntriesCache instanceof Map && wbEntriesCache.has(wbName)) {
          entries = wbEntriesCache.get(wbName);
        }
        if (!entries && th && typeof th.getWorldbook === 'function') {
          try {
            const raw = th.getWorldbook(wbName);
            if (raw && typeof raw.then === 'function') {
              raw.then((resolved) => {
                if (resolved && (Array.isArray(resolved) || typeof resolved === 'object')) {
                  wbInitEntriesCache.set(wbName, resolved);
                }
              }).catch(() => {});
            } else if (raw && (Array.isArray(raw) || typeof raw === 'object')) {
              entries = raw;
              wbInitEntriesCache.set(wbName, raw);
            }
          } catch {}
        }
        if (entries) {
          const hit = extractInitStatFromEntries(entries);
          if (hit) return hit;
        }
      }
    } catch {}
    return null;
  }

  let _cardVarProfileCache = { key: '', ts: 0, profile: null };

  function _peekRawMsgVarsZeroClone(ctx, floor) {
    if (!ctx || !Array.isArray(ctx.chat) || floor < 0 || floor >= ctx.chat.length) return null;
    const msg = ctx.chat[floor];
    if (!msg || !Array.isArray(msg.variables)) return null;
    const sw = Number(msg.swipe_id) || 0;
    return msg.variables[sw] || msg.variables[0] || null;
  }

  function detectCardVariableProfile() {
    const hasStatData = (obj) => Boolean(obj && typeof obj === 'object' && !Array.isArray(obj) && obj.stat_data && typeof obj.stat_data === 'object' && !Array.isArray(obj.stat_data) && Object.keys(obj.stat_data).length > 0);
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const targetFloor = resolveTargetFloor(-1);

    // 1) 真正零拷贝内存引用探测（绝不触发 TavernHelper.getVariables 底层的整树 structuredClone）
    if (targetFloor >= 0 && hasStatData(_peekRawMsgVarsZeroClone(ctx, targetFloor))) {
      return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
    }
    if (hasStatData(ctx?.chatMetadata?.variables)) {
      return { isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' };
    }
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    try {
      const ejsInit = topWin?.EjsTemplate?.initialVariables;
      if (ejsInit && typeof ejsInit === 'object' && !Array.isArray(ejsInit) && Object.keys(ejsInit).length > 0) {
        return { isVariableCard: true, kind: 'ejs', source: 'EjsTemplate.initialVariables', reason: '检测到提示词模板 initialVariables 变量结构' };
      }
    } catch {}

    // 2) 按「当前角色卡 + 聊天ID + 脚本/正则/设定指纹」命中缓存（避免每条 AI 回复重复克隆变量与全文正则扫数 MB 脚本）
    let charObj = null;
    let charKey = '';
    try {
      const ci = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : null;
      charObj = ci?.char || null;
      charKey = String(charObj?.avatar || ci?.name || '');
    } catch {}
    const chatIdKey = String(ctx?.chatId || '');
    const ext = charObj?.data?.extensions || {};
    const hsArr = Array.isArray(ext.tavern_helper?.scripts) ? ext.tavern_helper.scripts : (Array.isArray(ext.tavern_helper) ? ext.tavern_helper : []);
    const rxArr = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
    const dMeta = charObj?.data || {};
    const descStr = String(dMeta.description ?? charObj?.description ?? '');
    const descSig = descStr.length > 20000 ? String(descStr.length) : _mkwFastStrHash(descStr);
    const hsMetaSig = hsArr.map((s) => `${s?.disabled ? '0' : '1'}:${s?.id || ''}:${s?.name || ''}`).join('|');
    const rxMetaSig = rxArr.map((r) => `${r?.disabled ? '0' : '1'}:${r?.id || ''}:${r?.scriptName || r?.name || ''}`).join('|');
    const fieldLens = [
      String(dMeta.personality ?? charObj?.personality ?? '').length,
      String(dMeta.scenario ?? charObj?.scenario ?? '').length,
      String(dMeta.first_mes ?? charObj?.first_mes ?? '').length,
      String(dMeta.system_prompt ?? '').length,
    ].join(',');
    const cacheKey = charObj ? `${charKey}::${chatIdKey}::${hsArr.length}:${_mkwFastStrHash(hsMetaSig)}::${rxArr.length}:${_mkwFastStrHash(rxMetaSig)}::${descStr.length}:${descSig}::${fieldLens}` : '';
    const nowMs = Date.now();
    if (cacheKey && _cardVarProfileCache.key === cacheKey && _cardVarProfileCache.profile && (nowMs - _cardVarProfileCache.ts) < 300000) {
      return _cardVarProfileCache.profile;
    }

    const remember = (prof) => {
      if (cacheKey) _cardVarProfileCache = { key: cacheKey, ts: nowMs, profile: prof };
      return prof;
    };

    if (targetFloor >= 0 && hasStatData(peekMessageVarsAtFloor(targetFloor))) {
      return remember({ isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' });
    }
    try {
      if (topWin?.Mvu && typeof topWin.Mvu.getMvuData === 'function') {
        const mvuChat = topWin.Mvu.getMvuData({ type: 'chat' });
        if (hasStatData(mvuChat)) {
          return remember({ isVariableCard: true, kind: 'mvu', source: 'Mvu', reason: '检测到 MVU 框架变量结构' });
        }
      }
    } catch {}
    const th = getHelper();
    try {
      if (th && typeof th.getVariables === 'function') {
        if (hasStatData(th.getVariables({ type: 'chat' }))) {
          return remember({ isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' });
        }
        try {
          if (hasStatData(th.getVariables({ type: 'character' }))) {
            return remember({ isVariableCard: true, kind: 'mvu', source: 'stat_data', reason: '检测到 stat_data 变量结构' });
          }
        } catch {}
      }
    } catch {}

    if (charObj) {
      const VAR_SIG = /\bstat_data\b|<UpdateVariable>|UpdateVariable|insertOrAssignVariables|replaceVariables|\bgetVariables\b|_\.set\(|_\.assign\(|\{\{(?:setvar|addvar|incvar|decvar)::|\bmvu\b|@@initial_variables|\[InitialVariables\]|\b(?:getvar|setvar|incvar|decvar|addvar)\s*\(/i;
      for (let i = 0; i < hsArr.length; i++) {
        const s = hsArr[i];
        if (s && (VAR_SIG.test(String(s.name || '')) || VAR_SIG.test(String(s.content || '')))) {
          return remember({ isVariableCard: true, kind: 'card_script', source: 'helperScripts', reason: '检测到角色卡内变量脚本' });
        }
      }
      for (let i = 0; i < rxArr.length; i++) {
        const r = rxArr[i];
        if (r && (VAR_SIG.test(String(r.scriptName || '')) || VAR_SIG.test(String(r.findRegex || '')) || VAR_SIG.test(String(r.replaceString || '')))) {
          return remember({ isVariableCard: true, kind: 'card_regex', source: 'regexScripts', reason: '检测到角色卡局部正则包含变量更新规则' });
        }
      }
      const d = charObj.data || {};
      const fieldList = [d.description ?? charObj.description, d.personality ?? charObj.personality, d.scenario ?? charObj.scenario, d.first_mes ?? charObj.first_mes, d.mes_example ?? charObj.mes_example, d.system_prompt, d.post_history_instructions, d.creator_notes];
      for (let i = 0; i < fieldList.length; i++) {
        if (fieldList[i] && VAR_SIG.test(String(fieldList[i]))) {
          return remember({ isVariableCard: true, kind: 'card_field', source: 'fields', reason: '检测到角色卡设定包含变量规则' });
        }
      }
    }

    return remember({
      isVariableCard: false,
      kind: 'text_card',
      source: 'none',
      reason: '当前角色卡未检测到 stat_data 或卡内变量脚本/规则，判定为纯文字卡'
    });
  }

  function invalidateProfileCache() {
    _cardVarProfileCache = { key: '', ts: 0, profile: null };
  }

  return {
    peekVariables,
    readVariables,
    readMessageVarsAtFloor,
    detectCardVariableProfile,
    invalidateProfileCache,
    saveSnapshot,
    rollback,
    patchVariables,
    ensureFloorStatData,
    resolveInitialStatData,
    resolveInitialStatDataAsync,
    notifyMvuDataUpdated
  };
})();
