// ===== src/cardService.js =====
/**
 * 角色卡改造核心引擎：
 * - 角色卡完整读取（基础字段、备选开场白、局部正则 regex_scripts、酒馆助手脚本 tavern_helper、聊天变量）
 * - 角色卡局部合并写回（绝不覆盖头像 PNG）
 * - 聊天记录原生 .jsonl 原样克隆封存与覆盖还原（第三方插件 100% 兼容）
 * - 预写事务崩溃日志（pending_tx），卡死/闪退重启后自动检测并支持一键恢复改动前状态
 */



function getCardRequestHeaders() {
  const ctx = getSTContext();
  if (ctx && typeof ctx.getRequestHeaders === 'function') {
    return ctx.getRequestHeaders();
  }
  return { 'Content-Type': 'application/json' };
}

function formatStamp(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

let volatilePendingTx = null;
function getPendingTx() {
  if (volatilePendingTx) return volatilePendingTx;
  try {
    const raw = getTopWin().localStorage.getItem(PENDING_TX_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    storageWarning('读取中断记录', err);
    return null;
  }
}

function setPendingTx(tx) {
  try {
    getTopWin().localStorage.setItem(PENDING_TX_KEY, JSON.stringify(tx));
    volatilePendingTx = null;
  } catch (err) {
    volatilePendingTx = { ...tx };
    storageWarning('保存中断记录', err);
  }
}

function clearPendingTx() {
  volatilePendingTx = null;
  try {
    getTopWin().localStorage.removeItem(PENDING_TX_KEY);
  } catch (err) { storageWarning('clearPendingTx', err); }
}

async function recoverPendingTx(tx) {
  const snap = tx.snapshotId ? await getRollbackSnapshotById(tx.snapshotId) : null;
  const globalId = tx.globalSnapshotId || snap?.globalSnapshotId;
  let restored = false;
  const failures = [];
  const attempt = async (label, fn) => {
    try { await fn(); restored = true; }
    catch (err) { failures.push(label + '恢复失败：' + (err?.message || err)); }
  };
  if (globalId) await attempt('全局资产', () => restoreGlobalSnapshot(globalId));
  if (snap) {
    if (snap.cardSnapshot) await attempt('角色卡', () => restoreCharacterFromSnapshot(snap.cardSnapshot));
    if (snap.deltas || snap.books) {
      const data = { ...snap };
      if (snap.deltas && Array.isArray(tx.attemptedBooks)) {
        const attempted = new Set(tx.attemptedBooks);
        data.deltas = Object.fromEntries(Object.entries(snap.deltas).filter(([name]) => attempted.has(name)));
      }
      if (Object.keys(data.deltas || data.books).length) await attempt('世界书', () => rollbackSnapshot(data));
    }
  } else if (tx.snapshotId) {
    failures.push('找不到对应的改动前快照');
  } else if (!globalId && tx.charAvatar) {
    const orig = await getOriginBackupByAvatar(tx.charAvatar);
    if (orig?.books) await attempt('世界书', () => restoreBooksFromPlainMap(orig.books));
    if (orig?.cardSnapshot) await attempt('角色卡', () => restoreCharacterFromSnapshot(orig.cardSnapshot));
  }
  if (failures.length) throw new Error(failures.join('，'));
  if (!restored) throw new Error('未找到可恢复的快照，请检查备份');
  clearPendingTx();
}

function deepClone(obj) {
  try {
    return JSON.parse(JSON.stringify(obj ?? null));
  } catch {
    return null;
  }
}

/**
 * 读取当前角色卡完整资产结构（供角色卡改造展示勾选树、发送上下文、以及备份）
 */
function getCurrentCharacterKeyFast() {
  try {
    const { name, char } = getCurrentCharInfo();
    if (!char) return '';
    return String(char.avatar || char.name || name || '').trim();
  } catch {
    return '';
  }
}

function inspectCurrentCharacterCard() {
  const ctx = getSTContext();
  const { name, char, boundBook } = getCurrentCharInfo();
  if (!char) {
    return {
      available: false,
      avatar: '',
      name: '',
      boundBook: '',
      fields: {},
      alternateGreetings: [],
      regexScripts: [],
      helperScripts: [],
      chatVariables: null,
      chatName: '',
      rawSnapshot: null,
    };
  }

  const data = char.data || {};
  const ext = data.extensions || {};
  const regexScripts = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];

  // 酒馆助手角色脚本可能在 ext.tavern_helper.scripts 或 ext.tavern_helper（数组）
  let helperScripts = [];
  if (Array.isArray(ext.tavern_helper?.scripts)) {
    helperScripts = ext.tavern_helper.scripts;
  } else if (Array.isArray(ext.tavern_helper)) {
    helperScripts = ext.tavern_helper;
  }

  const fields = {
    name: String(char.name || data.name || name || ''),
    description: String(data.description ?? char.description ?? ''),
    personality: String(data.personality ?? char.personality ?? ''),
    scenario: String(data.scenario ?? char.scenario ?? ''),
    first_mes: String(data.first_mes ?? char.first_mes ?? ''),
    mes_example: String(data.mes_example ?? char.mes_example ?? ''),
    system_prompt: String(data.system_prompt ?? ''),
    post_history_instructions: String(data.post_history_instructions ?? ''),
    creator_notes: String(data.creator_notes ?? ''),
  };

  const alternateGreetings = Array.isArray(data.alternate_greetings) ? data.alternate_greetings : [];
  // v1.8.15 零拷贝浅合并读取 chatVariables（避免每次 inspectCurrentCharacterCard 深拷贝多MB变量树）
  let chatVariables = null;
  try {
    if (typeof MKW_VariableBridge !== 'undefined') {
      const snap = typeof MKW_VariableBridge.peekVariables === 'function'
        ? MKW_VariableBridge.peekVariables()
        : (typeof MKW_VariableBridge.readVariables === 'function' ? MKW_VariableBridge.readVariables() : null);
      if (snap) {
        const merged = Object.assign(
          {},
          snap.charVars && typeof snap.charVars === 'object' ? snap.charVars : {},
          snap.chatVars && typeof snap.chatVars === 'object' ? snap.chatVars : {},
          snap.helperVars && typeof snap.helperVars === 'object' ? snap.helperVars : {},
          snap.messageVars && typeof snap.messageVars === 'object' ? snap.messageVars : {},
        );
        if (Object.keys(merged).length > 0) chatVariables = merged;
      }
    }
  } catch {}
  if (!chatVariables) {
    try {
      const topWin = getTopWin();
      const th = topWin?.TavernHelper || window?.TavernHelper;
      if (th && typeof th.getVariables === 'function') {
        const chatLen = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
        const msgVars = chatLen > 0 ? th.getVariables({ type: 'message', message_id: chatLen - 1 }) : null;
        const chatVars = th.getVariables({ type: 'chat' });
        if (msgVars && typeof msgVars === 'object' && Object.keys(msgVars).length > 0) chatVariables = msgVars;
        else if (chatVars && typeof chatVars === 'object' && Object.keys(chatVars).length > 0) chatVariables = chatVars;
      }
    } catch {}
  }
  if (!chatVariables) {
    chatVariables = ctx?.chatMetadata?.variables || null;
  }
  const chatName = String(ctx?.chatId || ctx?.getCurrentChatId?.() || '').replace(/\.jsonl$/i, '').trim();

  // v1.8.16 延迟生成 rawSnapshot：日常切页与 UI 渲染零深拷贝，仅在真正执行元文件备份/修改前快照时按需克隆
  let _rawSnapshotCache = null;
  function getRawSnapshotLazy() {
    if (!_rawSnapshotCache) {
      _rawSnapshotCache = {
        avatar: String(char.avatar || ''),
        name: fields.name,
        fields: deepClone(fields),
        alternate_greetings: deepClone(alternateGreetings),
        regex_scripts: deepClone(regexScripts),
        tavern_helper: deepClone(ext.tavern_helper ?? null),
        boundBook,
      };
    }
    return _rawSnapshotCache;
  }

  return {
    available: true,
    avatar: String(char.avatar || ''),
    name: fields.name,
    boundBook,
    fields,
    alternateGreetings,
    regexScripts,
    helperScripts,
    chatVariables,
    chatName,
    get rawSnapshot() { return getRawSnapshotLazy(); },
  };
}

/**
 * 构建角色卡改造发送给 AI 的角色卡模块上下文（按用户勾选模块组装）
 */
function buildExpertCardContext(cardOpts = {}) {
  const info = inspectCurrentCharacterCard();
  if (!info.available) return '';

  const parts = [];
  parts.push(`=== 当前角色卡完整资产（文本字段可自由修改；已有正则与脚本仅作只读参考，严禁修改或删除） ===`);
  parts.push(`角色卡名：${info.name} | 头像标识：${info.avatar || '未知'} | 绑定世界书：${info.boundBook || '无'}`);

  if (cardOpts.basic !== false) {
    parts.push('\n--- [模块: 基础设定 fields] ---');
    for (const [k, v] of Object.entries(info.fields)) {
      if (k === 'first_mes' || k === 'name') continue;
      if (v) parts.push(`[field: ${k}]\n${v}`);
    }
  }

  if (cardOpts.greetings !== false) {
    parts.push('\n--- [模块: 开场白与备选开场白] ---');
    if (info.fields.first_mes) parts.push(`[field: first_mes]\n${info.fields.first_mes}`);
    if (info.alternateGreetings.length > 0) {
      info.alternateGreetings.forEach((g, i) => {
        parts.push(`[alternate_greetings[${i}]]\n${g}`);
      });
    }
  }

  if (cardOpts.regex !== false) {
    parts.push(`\n--- [模块: 角色局部正则 regex_scripts (${info.regexScripts.length} 条)] ---`);
    if (info.regexScripts.length === 0) {
      parts.push('（当前角色卡无局部正则）');
    } else {
      info.regexScripts.forEach((r, i) => {
        parts.push(`[regex #${i}] scriptName=${r.scriptName || '未命名'} | disabled=${Boolean(r.disabled)} | placement=${JSON.stringify(r.placement || [])}`);
        parts.push(`findRegex: ${r.findRegex || ''}`);
        parts.push(`replaceString:\n${r.replaceString || ''}`);
      });
    }
  }

  if (cardOpts.scripts !== false) {
    parts.push(`\n--- [模块: 角色脚本/前端状态栏 tavern_helper (${info.helperScripts.length} 个)] ---`);
    if (info.helperScripts.length === 0) {
      parts.push('（当前角色卡无内置酒馆助手脚本）');
    } else {
      info.helperScripts.forEach((s, i) => {
        parts.push(`[script #${i}] name=${s.name || '未命名'} | enabled=${s.enabled !== false} | id=${s.id || ''}`);
        parts.push(`content:\n${s.content || ''}`);
      });
    }
  }

  if (cardOpts.variables !== false) {
    parts.push('\n--- [模块: 当前角色卡实时变量快照（含 MVU stat_data 与聊天变量）] ---');
    parts.push(info.chatVariables ? JSON.stringify(info.chatVariables, null, 2) : '（当前聊天无变量数据）');
  }

  return parts.join('\n');
}

/**
 * 原样克隆当前聊天记录为酒馆原生 .jsonl 封存副本（全字段零丢失，第三方插件 100% 兼容）
 */
async function cloneCurrentChatToSealedBackup() {
  const ctx = getSTContext();
  const info = inspectCurrentCharacterCard();
  if (!info.available || !info.avatar || !info.chatName) {
    return { cloned: false, reason: '当前未处于角色单聊会话，跳过聊天副本封存' };
  }

  try {
    const getRes = await (getTopWin().fetch || fetch)('/api/chats/get', {
      method: 'POST',
      headers: getCardRequestHeaders(),
      body: JSON.stringify({
        ch_name: info.name,
        file_name: info.chatName,
        avatar_url: info.avatar,
      }),
    });
    if (!getRes.ok) {
      return { cloned: false, reason: `读取原聊天失败 (HTTP ${getRes.status})` };
    }
    const rawChat = await getRes.json();
    if (!Array.isArray(rawChat) || rawChat.length === 0) {
      return { cloned: false, reason: '当前聊天记录为空' };
    }

    const cleanOrig = info.chatName.replace(/^\[元文件封存_[^\]]+\]_/, '');
    const backupFileName = `[元文件封存_${formatStamp()}]_${cleanOrig}`;
    const savePayloadStr = JSON.stringify({
      ch_name: info.name,
      file_name: backupFileName,
      chat: rawChat,
      avatar_url: info.avatar,
      force: true,
    });
    const approxBytes = Math.max(0, savePayloadStr.length - 120);

    const saveRes = await (getTopWin().fetch || fetch)('/api/chats/save', {
      method: 'POST',
      headers: getCardRequestHeaders(),
      body: savePayloadStr,
    });
    if (!saveRes.ok) {
      return { cloned: false, reason: `保存聊天封存副本失败 (HTTP ${saveRes.status})` };
    }

    return {
      cloned: true,
      originalChatName: info.chatName,
      backupChatName: backupFileName,
      messageCount: Math.max(0, rawChat.length - 1),
      approxBytes,
    };
  } catch (err) {
    return { cloned: false, reason: `克隆聊天异常：${err?.message || err}` };
  }
}

/**
 * 将封存的原生 .jsonl 聊天副本原样覆盖还原回原聊天文件名（连同所有插件元数据一起恢复）
 */
async function restoreSealedChatBackup(chatBackupInfo, charName, charAvatar) {
  if (!chatBackupInfo?.cloned || !chatBackupInfo.backupChatName || !chatBackupInfo.originalChatName) {
    return { restored: false, reason: '该元文件未包含聊天封存副本' };
  }
  const getRes = await (getTopWin().fetch || fetch)('/api/chats/get', {
    method: 'POST',
    headers: getCardRequestHeaders(),
    body: JSON.stringify({
      ch_name: charName,
      file_name: chatBackupInfo.backupChatName,
      avatar_url: charAvatar,
    }),
  });
  if (!getRes.ok) {
    throw new Error(`无法读取聊天封存副本《${chatBackupInfo.backupChatName}》(HTTP ${getRes.status})`);
  }
  const rawChat = await getRes.json();
  if (!Array.isArray(rawChat) || rawChat.length === 0) {
    throw new Error('聊天封存副本内容为空');
  }
  const saveRes = await (getTopWin().fetch || fetch)('/api/chats/save', {
    method: 'POST',
    headers: getCardRequestHeaders(),
    body: JSON.stringify({
      ch_name: charName,
      file_name: chatBackupInfo.originalChatName,
      chat: rawChat,
      avatar_url: charAvatar,
      force: true,
    }),
  });
  if (!saveRes.ok) {
    throw new Error(`覆盖恢复原聊天《${chatBackupInfo.originalChatName}》失败 (HTTP ${saveRes.status})`);
  }
  // 尝试刷新当前聊天视图
  try {
    const ctx = getSTContext();
    if (typeof ctx?.reloadCurrentChat === 'function') {
      await ctx.reloadCurrentChat();
    }
  } catch {}
  return { restored: true, originalChatName: chatBackupInfo.originalChatName };
}

/**
 * 首次通过角色卡改造改动前：创建当前角色卡的永久「原始元文件」封存包
 */
async function createOriginBackupForCurrentCard(extraBookNames = [], userNote = '') {
  const info = inspectCurrentCharacterCard();
  if (!info.available) {
    throw new Error('未检测到当前打开的角色卡，无法建立原始元文件');
  }

  const bookSet = new Set();
  if (info.boundBook) bookSet.add(sanitizeBookName(info.boundBook));
  for (const b of (extraBookNames || [])) {
    const clean = sanitizeBookName(b);
    if (clean) bookSet.add(clean);
  }

  const booksData = {};
  for (const bName of bookSet) {
    try {
      booksData[bName] = await loadWorldbookData(bName);
    } catch {}
  }

  // 原样克隆当前聊天记录到酒馆原生目录（不塞入 IndexedDB 避免大文件 OOM）
  const chatBackup = await cloneCurrentChatToSealedBackup();

  const originRecord = {
    id: `origin_${info.avatar || info.name}_${Date.now()}`,
    charAvatar: info.avatar || info.name,
    charName: info.name,
    createdAt: Date.now(),
    note: String(userNote || '').trim() || '首次改动前自动封存',
    cardSnapshot: info.rawSnapshot,
    books: booksData,
    chatBackup,
  };

  await saveOriginBackup(originRecord);
  return originRecord;
}

/**
 * 若该角色卡已存在原始元文件，但本轮勾选/改动了之前未封存过的其他世界书，自动把这些新书的“未动前原件”补录进元文件（绝不覆盖已存原件）
 */
async function supplementOriginBackupBooks(extraBookNames = []) {
  const info = inspectCurrentCharacterCard();
  if (!info.available) return 0;
  const rec = await getOriginBackupByAvatar(info.avatar || info.name);
  if (!rec) return 0;
  if (!rec.books || typeof rec.books !== 'object') rec.books = {};

  let added = 0;
  for (const rawName of (extraBookNames || [])) {
    const clean = sanitizeBookName(rawName);
    if (!clean || Object.prototype.hasOwnProperty.call(rec.books, clean)) continue;
    try {
      rec.books[clean] = await loadWorldbookData(clean);
      added++;
    } catch {}
  }
  if (added > 0) {
    await saveOriginBackup(rec);
  }
  return added;
}

/**
 * 安全局部合并写回角色卡字段（绝不覆写 PNG 头像与未改动扩展字段）
 */
async function mergeWriteCharacterAttributes(avatar, patchPayload) {
  if (!avatar) throw new Error('当前角色卡缺少 avatar 标识，无法写回');

  const res = await (getTopWin().fetch || fetch)('/api/characters/merge-attributes', {
    method: 'POST',
    headers: getCardRequestHeaders(),
    body: JSON.stringify({
      avatar,
      ...patchPayload,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`写回角色卡失败 (HTTP ${res.status})${txt ? `：${txt.slice(0, 140)}` : ''}`);
  }

  // 同步更新前端内存中的 character 对象并通知酒馆刷新
  try {
    const ctx = getSTContext();
    const ch = Array.isArray(ctx?.characters) ? ctx.characters[ctx.characterId] : null;
    if (ch && ch.avatar === avatar) {
      if (!ch.data) ch.data = {};
      if (!ch.data.extensions) ch.data.extensions = {};
      if (patchPayload.data) {
        for (const [k, v] of Object.entries(patchPayload.data)) {
          if (k === 'extensions' && v && typeof v === 'object') {
            Object.assign(ch.data.extensions, v);
          } else {
            ch.data[k] = v;
            if (k in ch) ch[k] = v;
          }
        }
      }
      if (typeof ctx.getCharacters === 'function') {
        try { await ctx.getCharacters(); } catch {}
      }
    }
  } catch {}

  return true;
}

/**
 * 将角色卡恢复到指定的 rawSnapshot（用于角色卡改造撤回、崩溃恢复、还原元文件）
 */
async function restoreCharacterFromSnapshot(cardSnap) {
  if (!cardSnap || !cardSnap.avatar) return false;
  const snapName = cardSnap.fields?.name ?? cardSnap.name;
  const dataPatch = {
    description: cardSnap.fields?.description ?? '',
    personality: cardSnap.fields?.personality ?? '',
    scenario: cardSnap.fields?.scenario ?? '',
    first_mes: cardSnap.fields?.first_mes ?? '',
    mes_example: cardSnap.fields?.mes_example ?? '',
    system_prompt: cardSnap.fields?.system_prompt ?? '',
    post_history_instructions: cardSnap.fields?.post_history_instructions ?? '',
    creator_notes: cardSnap.fields?.creator_notes ?? '',
    alternate_greetings: Array.isArray(cardSnap.alternate_greetings) ? cardSnap.alternate_greetings : [],
    extensions: {
      regex_scripts: Array.isArray(cardSnap.regex_scripts) ? cardSnap.regex_scripts : [],
    },
  };
  if (snapName !== undefined && String(snapName).trim() !== '') {
    dataPatch.name = String(snapName);
  }
  if (cardSnap.tavern_helper !== undefined && cardSnap.tavern_helper !== null) {
    dataPatch.extensions.tavern_helper = cardSnap.tavern_helper;
  }
  const topPatch = {
    description: dataPatch.description,
    personality: dataPatch.personality,
    scenario: dataPatch.scenario,
    first_mes: dataPatch.first_mes,
    mes_example: dataPatch.mes_example,
    data: dataPatch,
  };
  if (dataPatch.name !== undefined) {
    topPatch.name = dataPatch.name;
  }
  await mergeWriteCharacterAttributes(cardSnap.avatar, topPatch);
  return true;
}

/**
 * 执行角色卡改造改动（field / regex / script）
 */
async function applyCardOperations(cardOps) {
  if (!Array.isArray(cardOps) || cardOps.length === 0) {
    return { stats: { fields: 0, regex: 0, scripts: 0, misses: [] }, prevCardSnapshot: null };
  }

  const info = inspectCurrentCharacterCard();
  if (!info.available) throw new Error('未检测到当前角色卡，无法应用角色卡改动');

  const prevCardSnapshot = deepClone(info.rawSnapshot);
  const nextFields = deepClone(info.fields);
  const nextGreetings = deepClone(info.alternateGreetings);
  const nextRegex = deepClone(info.regexScripts);
  const nextHelperRaw = deepClone(info.rawSnapshot.tavern_helper);

  let helperMode = 'none';
  let nextScripts = [];
  if (Array.isArray(nextHelperRaw?.scripts)) {
    helperMode = 'obj';
    nextScripts = nextHelperRaw.scripts;
  } else if (Array.isArray(nextHelperRaw)) {
    helperMode = 'arr';
    nextScripts = nextHelperRaw;
  } else {
    helperMode = 'obj';
    nextScripts = [];
  }

  const stats = { fields: 0, regex: 0, scripts: 0, misses: [] };
  let touchedFields = false;
  let touchedGreetings = false;
  let touchedRegex = false;
  let touchedScripts = false;

  const checkCodeDanger = (code) => {
    if (typeof checkDangerousCode === 'function') return checkDangerousCode(code);
    const raw = String(code || '');
    const m = raw.match(/(?:\b(?:localStorage|sessionStorage)\s*(?:\.\s*clear\b|\[)|\bindexedDB\s*(?:\.\s*deleteDatabase\b|\[)|\bStorage\s*(?:\.\s*prototype\b|\[\s*['"`]prototype['"`]\s*\])|\bdocument\s*(?:\.\s*cookie\b|\[\s*['"`]cookie['"`]\s*\])|\blocation\s*(?:\.\s*href\s*=|\[\s*['"`](?:href|replace|assign)['"`]\s*\]|\.\s*(?:replace|assign)\s*\()|\[\s*['"`](?:localStorage|sessionStorage|indexedDB|deleteDatabase|eval|constructor|cookie)['"`]\s*\]|\beval\s*\(|\.\s*constructor\s*\.\s*constructor\b)/i)
      || raw.match(/(?:\bnew\s+Function\b|\bFunction\s*\(|\[\s*['"`]Function['"`]\s*\])/);
    return m ? `检测到高危破坏性调用（${m[0].slice(0, 48)}），已被代码安全铁闸拦截` : null;
  };

  const applyPatchesToText = (orig, patches, label) => {
    let out = String(orig || '');
    let hit = 0;
    for (const p of (Array.isArray(patches) ? patches : [])) {
      if (typeof applyTolerantTextPatch === 'function') {
        const res = applyTolerantTextPatch(out, p);
        if (res.hit) {
          out = res.text;
          hit++;
        } else if (res.missReason) {
          stats.misses.push(`${label}: ${res.missReason}`);
        }
        continue;
      }
      const findStr = String(p?.find || '');
      const repStr = String(p?.replace ?? '');
      if (findStr && out.includes(findStr)) {
        out = out.replace(findStr, repStr);
        hit++;
      } else if (findStr) {
        stats.misses.push(`${label}: 未找到片段「${findStr.slice(0, 24)}」`);
      }
    }
    return { text: out, hit };
  };

  for (const op of cardOps) {
    const target = String(op.target || '').toLowerCase();
    const action = String(op.action || 'patch').toLowerCase();

    if (target === 'field') {
      const f = String(op.field || '').trim();
      if (f === 'alternate_greetings') {
        const idx = Number(op.index);
        if (action === 'create' || action === 'append') {
          nextGreetings.push(String(op.content || ''));
          touchedGreetings = true;
          stats.fields++;
        } else if (action === 'delete') {
          stats.misses.push('field: 已禁止删除角色卡字段内容，请到酒馆原生界面手动处理');
        } else if (Number.isInteger(idx) && idx >= 0 && idx < nextGreetings.length) {
          if (action === 'patch') {
            const r = applyPatchesToText(nextGreetings[idx], op.patches, `alternate_greetings[${idx}]`);
            if (r.hit > 0) { nextGreetings[idx] = r.text; touchedGreetings = true; stats.fields++; }
          } else {
            nextGreetings[idx] = String(op.content || '');
            touchedGreetings = true;
            stats.fields++;
          }
        }
      } else if (f in nextFields) {
        if (action === 'patch') {
          const r = applyPatchesToText(nextFields[f], op.patches, `field:${f}`);
          if (r.hit > 0) { nextFields[f] = r.text; touchedFields = true; stats.fields++; }
        } else if (action === 'append') {
          nextFields[f] = `${nextFields[f]}\n${String(op.content || '')}`.trim();
          touchedFields = true;
          stats.fields++;
        } else {
          nextFields[f] = String(op.content || '');
          touchedFields = true;
          stats.fields++;
        }
      }
    } else if (target === 'regex') {
      const actionRx = action;
      if (actionRx === 'delete') {
        stats.misses.push('regex: 已禁止删除角色卡局部正则，请到酒馆原生界面手动删除');
        continue;
      }
      const opId = String(op.id || '').trim();
      const opName = String(op.scriptName || op.name || '').trim();
      const matchIdx = (opId || opName) ? nextRegex.findIndex((r) =>
        (opId && String(r.id || '') === opId) || (!opId && opName && String(r.scriptName || '').trim() === opName)
      ) : -1;
      if (actionRx === 'create') {
        if (matchIdx >= 0) {
          stats.misses.push(`regex: 同名局部正则「${opName || opId}」已存在，拒绝重复创建`);
          continue;
        }
        const repStr = String(op.replaceString ?? '');
        const danger = checkCodeDanger(repStr);
        if (danger) {
          stats.misses.push(`regex: 硬拦截「${opName || '新建局部正则'}」${danger}`);
          continue;
        }
        nextRegex.push({
          id: opId || `trtp_rx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          scriptName: opName || '新建局部正则',
          findRegex: String(op.findRegex || ''),
          replaceString: repStr,
          trimStrings: Array.isArray(op.trimStrings) ? op.trimStrings : [],
          placement: Array.isArray(op.placement) && op.placement.length > 0 ? op.placement : [2],
          disabled: Boolean(op.disabled),
          markdownOnly: Boolean(op.markdownOnly),
          promptOnly: Boolean(op.promptOnly),
          runOnEdit: op.runOnEdit !== false,
          substituteRegex: Number(op.substituteRegex) || 0,
          minDepth: op.minDepth ?? null,
          maxDepth: op.maxDepth ?? null,
        });
        touchedRegex = true;
        stats.regex++;
      } else if (['update', 'replace', 'patch', 'toggle'].includes(actionRx)) {
        if (matchIdx < 0) {
          stats.misses.push(`regex: 未找到目标局部正则「${opName || opId}」`);
          continue;
        }
        const cur = nextRegex[matchIdx];
        if (actionRx === 'toggle') {
          cur.disabled = op.disabled !== undefined ? Boolean(op.disabled) : (op.enabled !== undefined ? !Boolean(op.enabled) : !Boolean(cur.disabled));
          touchedRegex = true;
          stats.regex++;
          continue;
        }
        if (actionRx === 'patch') {
          const patches = Array.isArray(op.patches) ? op.patches : [];
          const beforeRe = String(cur.replaceString || '');
          const pr = applyPatchesToText(beforeRe, patches, `regex:${cur.scriptName || cur.id}`);
          if (pr.hit > 0) {
            const danger = checkCodeDanger(pr.text);
            if (danger) { stats.misses.push(`regex: 硬拦截「${cur.scriptName || cur.id}」${danger}`); continue; }
            cur.replaceString = pr.text;
            const beforeFind = String(cur.findRegex || '');
            const pf = applyPatchesToText(beforeFind, patches, `regex:find:${cur.scriptName || cur.id}`);
            if (pf.hit > 0) cur.findRegex = pf.text;
            touchedRegex = true;
            stats.regex++;
          } else {
            stats.misses.push(`regex: 「${cur.scriptName || cur.id}」补丁未命中`);
          }
          continue;
        }
        if (op.findRegex !== undefined && String(op.findRegex).trim()) {
          const rxErr = typeof testRegexSyntax === 'function' ? testRegexSyntax(op.findRegex) : null;
          if (rxErr) { stats.misses.push(`regex: ${rxErr}`); continue; }
        }
        if (op.replaceString !== undefined) {
          const danger = checkCodeDanger(String(op.replaceString));
          if (danger) { stats.misses.push(`regex: 硬拦截「${cur.scriptName || cur.id}」${danger}`); continue; }
        }
        if (op.scriptName !== undefined || op.name !== undefined) cur.scriptName = String(op.scriptName || op.name || cur.scriptName);
        if (op.findRegex !== undefined) cur.findRegex = String(op.findRegex);
        if (op.replaceString !== undefined) cur.replaceString = String(op.replaceString);
        if (op.disabled !== undefined) cur.disabled = Boolean(op.disabled);
        if (op.enabled !== undefined) cur.disabled = !Boolean(op.enabled);
        if (Array.isArray(op.trimStrings)) cur.trimStrings = op.trimStrings.slice();
        if (Array.isArray(op.placement)) cur.placement = op.placement.slice();
        if (op.markdownOnly !== undefined) cur.markdownOnly = Boolean(op.markdownOnly);
        if (op.promptOnly !== undefined) cur.promptOnly = Boolean(op.promptOnly);
        if (op.runOnEdit !== undefined) cur.runOnEdit = Boolean(op.runOnEdit);
        if (op.substituteRegex !== undefined) cur.substituteRegex = Number(op.substituteRegex) || 0;
        if (op.minDepth !== undefined) cur.minDepth = op.minDepth;
        if (op.maxDepth !== undefined) cur.maxDepth = op.maxDepth;
        touchedRegex = true;
        stats.regex++;
      } else {
        stats.misses.push(`regex: 不支持的操作动作 ${actionRx}`);
      }
    } else if (target === 'script') {
      const actionSc = action;
      if (actionSc === 'delete') {
        stats.misses.push('script: 已禁止删除角色卡局部脚本，请到酒馆原生界面手动删除');
        continue;
      }
      const opId = String(op.id || '').trim();
      const opName = String(op.name || op.scriptName || '').trim();
      const matchIdx = (opId || opName) ? nextScripts.findIndex((s) =>
        (opId && String(s.id || '') === opId) || (!opId && opName && String(s.name || '').trim() === opName)
      ) : -1;
      if (actionSc === 'create') {
        if (matchIdx >= 0) {
          stats.misses.push(`script: 同名角色脚本「${opName || opId}」已存在，拒绝重复创建`);
          continue;
        }
        const scriptContent = String(op.content || '');
        const danger = checkCodeDanger(scriptContent);
        if (danger) {
          stats.misses.push(`script: 硬拦截「${opName || '新建角色脚本'}」${danger}`);
          continue;
        }
        nextScripts.push({
          type: 'script',
          id: opId || `trtp_sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: opName || '新建角色脚本',
          enabled: op.enabled !== false,
          content: scriptContent,
          info: String(op.info || ''),
          button: { enabled: false, buttons: [] },
          data: {},
        });
        touchedScripts = true;
        stats.scripts++;
      } else if (['update', 'replace', 'patch', 'toggle'].includes(actionSc)) {
        if (matchIdx < 0) {
          stats.misses.push(`script: 未找到目标角色脚本「${opName || opId}」`);
          continue;
        }
        const cur = nextScripts[matchIdx];
        if (actionSc === 'toggle') {
          cur.enabled = op.enabled !== undefined ? Boolean(op.enabled) : (op.disabled !== undefined ? !Boolean(op.disabled) : !Boolean(cur.enabled));
          touchedScripts = true;
          stats.scripts++;
          continue;
        }
        if (actionSc === 'patch') {
          const pr = applyPatchesToText(String(cur.content || ''), Array.isArray(op.patches) ? op.patches : [], `script:${cur.name || cur.id}`);
          if (pr.hit > 0) {
            const danger = checkCodeDanger(pr.text);
            if (danger) { stats.misses.push(`script: 硬拦截「${cur.name || cur.id}」${danger}`); continue; }
            cur.content = pr.text;
            touchedScripts = true;
            stats.scripts++;
          } else {
            stats.misses.push(`script: 「${cur.name || cur.id}」补丁未命中`);
          }
          continue;
        }
        if (op.content !== undefined) {
          const scriptContent = String(op.content);
          const danger = checkCodeDanger(scriptContent);
          if (danger) { stats.misses.push(`script: 硬拦截「${cur.name || cur.id}」${danger}`); continue; }
          cur.content = scriptContent;
        }
        if (op.name !== undefined || op.scriptName !== undefined) cur.name = String(op.name || op.scriptName || cur.name);
        if (op.enabled !== undefined) cur.enabled = Boolean(op.enabled);
        if (op.disabled !== undefined) cur.enabled = !Boolean(op.disabled);
        if (op.info !== undefined) cur.info = String(op.info);
        touchedScripts = true;
        stats.scripts++;
      } else {
        stats.misses.push(`script: 不支持的操作动作 ${actionSc}`);
      }
    }
  }

  const patchPayload = { data: {} };
  if (touchedFields) {
    const nextName = typeof nextFields.name === 'string' && nextFields.name.trim() !== '' ? nextFields.name : undefined;
    Object.assign(patchPayload, {
      ...(nextName !== undefined ? { name: nextName } : {}),
      description: nextFields.description,
      personality: nextFields.personality,
      scenario: nextFields.scenario,
      first_mes: nextFields.first_mes,
      mes_example: nextFields.mes_example,
    });
    Object.assign(patchPayload.data, {
      ...(nextName !== undefined ? { name: nextName } : {}),
      description: nextFields.description,
      personality: nextFields.personality,
      scenario: nextFields.scenario,
      first_mes: nextFields.first_mes,
      mes_example: nextFields.mes_example,
      system_prompt: nextFields.system_prompt,
      post_history_instructions: nextFields.post_history_instructions,
      creator_notes: nextFields.creator_notes,
    });
  }
  if (touchedGreetings) {
    patchPayload.data.alternate_greetings = nextGreetings;
  }
  if (touchedRegex || touchedScripts) {
    patchPayload.data.extensions = {};
    if (touchedRegex) patchPayload.data.extensions.regex_scripts = nextRegex;
    if (touchedScripts) {
      patchPayload.data.extensions.tavern_helper = helperMode === 'arr'
        ? nextScripts
        : { ...(nextHelperRaw && typeof nextHelperRaw === 'object' ? nextHelperRaw : {}), scripts: nextScripts };
    }
  }

  if (touchedFields || touchedGreetings || touchedRegex || touchedScripts) {
    await mergeWriteCharacterAttributes(info.avatar, patchPayload);
  }

  return { stats, prevCardSnapshot };
}


/**
 * 角色卡改造「🩺 一键排雷诊断」（严格只读扫描全局正则 + 当前角色卡局部正则/脚本/变量 + 最近2楼原始输出，绝不修改全局配置）
 */
function hasUnclosedThinkTag(text) {
  const lower = String(text || '').toLowerCase();
  if (!lower.includes('<think') && !lower.includes('<thought')) return false;
  const tags = ['think', 'thinking', 'thought'];
  for (const tag of tags) {
    const openNeedle = `<${tag}`;
    const closeNeedle = `</${tag}>`;
    const lastClose = lower.lastIndexOf(closeNeedle);
    let pos = lastClose >= 0 ? lastClose + closeNeedle.length : 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(openNeedle, pos);
      if (idx === -1) break;
      const afterIdx = idx + openNeedle.length;
      const nextCh = lower[afterIdx];
      if (nextCh && !/[a-z0-9_]/.test(nextCh)) {
        const gt = lower.indexOf('>', afterIdx);
        if (gt !== -1) return true;
        break;
      }
      pos = afterIdx;
    }
  }
  return false;
}
