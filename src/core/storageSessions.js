// ===== src/core/storageSessions.js =====
// 存储层：卡/质检/scoped 聊天会话、归档、preset 文件大文本载荷（重构批次18自 storage.js 拆出）

const LS_CHAT_PREFIX = 'st_moka_chat_last_v1::';

// 后台静默预加载读取缓存：预加载只填缓存，正常打开时一次性消费，避免打开时再等 IndexedDB。
const SESSION_READ_CACHE_TTL_MS = 30 * 60 * 1000;
const SESSION_READ_CACHE_MAX = 24;
const _sessionReadCache = new Map();
const _sessionReadEpoch = new Map();
const _sessionPrewarmInFlight = new Map();
function _sessionCacheTake(key) {
  const ent = _sessionReadCache.get(key);
  if (!ent) return null;
  _sessionReadCache.delete(key);
  if (Date.now() - ent.ts > SESSION_READ_CACHE_TTL_MS) return null;
  return ent.value;
}
function _sessionCachePut(key, value, epoch) {
  if ((_sessionReadEpoch.get(key) || 0) !== epoch) return;
  _sessionReadCache.set(key, { ts: Date.now(), value });
  while (_sessionReadCache.size > SESSION_READ_CACHE_MAX) {
    const firstKey = _sessionReadCache.keys().next().value;
    if (firstKey === undefined) break;
    _sessionReadCache.delete(firstKey);
  }
}
function _sessionCacheInvalidate(key) {
  _sessionReadEpoch.set(key, (_sessionReadEpoch.get(key) || 0) + 1);
  _sessionReadCache.delete(key);
}
async function _sessionPrewarm(key, loader) {
  if (_sessionReadCache.has(key) || _sessionPrewarmInFlight.has(key)) return;
  const epoch = _sessionReadEpoch.get(key) || 0;
  const p = (async () => {
    try {
      const value = await loader();
      _sessionCachePut(key, value, epoch);
    } catch {}
  })();
  _sessionPrewarmInFlight.set(key, p);
  try { await p; } finally {
    if (_sessionPrewarmInFlight.get(key) === p) _sessionPrewarmInFlight.delete(key);
  }
}


async function _loadCardChatSessionFromStorage(cardKey) {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const key = `chat_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const store = tx.objectStore('kv_config');
      const archKey = _sessionArchiveKey(key);
      const recP = _idbReqPromise(store.get(key));
      const archP = _idbReqPromise(store.get(archKey));
      const rec = await recP;
      const archRec = await archP;
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        const idbTs = Number(rec.value.updatedAt) || 0;
        const archivedHistory = _readArchivedHistory(archRec);
        let lsParsed = null;
        try {
          const rawLs = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
          if (rawLs) lsParsed = JSON.parse(rawLs);
        } catch (err) { storageWarning('loadCardChatSession', err); }
        const lsTs = Number(lsParsed?.updatedAt) || 0;
        if (lsParsed && Array.isArray(lsParsed.history) && lsTs > idbTs) {
          return {
            history: lsParsed.history,
            summary: String(lsParsed.summary || ''),
            archivedHistory,
          };
        }
        return {
          history: rec.value.history,
          summary: String(rec.value.summary || ''),
          archivedHistory,
        };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadCardChatSession', err); }
  // 兜底读取同步 localStorage（防重启前 IDB 异步未落盘）
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        history: Array.isArray(parsed.history) ? parsed.history : [],
        summary: String(parsed.summary || ''),
        archivedHistory: [],
      };
    }
  } catch (err) { storageWarning('loadCardChatSession', err); }
  return { history: [], summary: '' };
}

async function loadCardChatSession(cardKey) {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const cacheKey = `card::${cleanKey}`;
  const hit = _sessionCacheTake(cacheKey);
  if (hit) return hit;
  return await _loadCardChatSessionFromStorage(cleanKey);
}

async function prewarmCardChatSession(cardKey) {
  const cleanKey = String(cardKey || '__global_unassigned__');
  await _sessionPrewarm(`card::${cleanKey}`, () => _loadCardChatSessionFromStorage(cleanKey));
}

async function saveCardChatSession(cardKey, history = [], summary = '') {
  const cleanKey = String(cardKey || '__global_unassigned__');
  _sessionCacheInvalidate(`card::${cleanKey}`);
  const key = `chat_session::${cleanKey}`;
  const rawHistory = Array.isArray(history) ? history : [];
  const leanHistory = rawHistory.slice(-60).map(_mapCardChatMessageLean);
  const droppedHistory = rawHistory.length > 60 ? rawHistory.slice(0, -60).map(_mapCardChatMessageLean) : [];
  const isEmptySession = leanHistory.length === 0 && !String(summary || '').trim();
  // 1) 同步写入/物理清除 localStorage 兜底
  try {
    if (isEmptySession) {
      getTopWin().localStorage.removeItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-LS_FALLBACK_MSGS), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveCardChatSession', err); }
  // 2) 异步完整写入/物理删除 IndexedDB 记录（绝不留空壳垃圾）
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      const archiveKey = _sessionArchiveKey(key);
      if (isEmptySession) {
        tx.objectStore('kv_config').delete(key);
        tx.objectStore('kv_config').delete(archiveKey);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
      if (!isEmptySession && droppedHistory.length > 0) await _appendSessionArchive(db, archiveKey, droppedHistory);
    } finally {
      }
  } catch (err) { storageWarning('saveCardChatSession', err); }
}

// ==================== 自动诊断对话框按角色卡/聊天双通道持久化 (IndexedDB + localStorage 兜底，含时间戳) ====================
const LS_DIAG_CHAT_PREFIX = 'st_moka_diag_last_v1::';

async function _loadDiagChatSessionFromStorage(diagKey) {
  const cleanKey = String(diagKey || '__global_diag__');
  const key = `diag_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const store = tx.objectStore('kv_config');
      const archKey = _sessionArchiveKey(key);
      const recP = _idbReqPromise(store.get(key));
      const archP = _idbReqPromise(store.get(archKey));
      const rec = await recP;
      const archRec = await archP;
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        return { history: rec.value.history, summary: String(rec.value.summary || ''), archivedHistory: _readArchivedHistory(archRec) };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadDiagChatSession', err); }
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || ''), archivedHistory: [] };
    }
  } catch (err) { storageWarning('loadDiagChatSession', err); }
  return { history: [], summary: '', archivedHistory: [] };
}

async function loadDiagChatSession(diagKey) {
  const cleanKey = String(diagKey || '__global_diag__');
  const cacheKey = `diag::${cleanKey}`;
  const hit = _sessionCacheTake(cacheKey);
  if (hit) return hit;
  return await _loadDiagChatSessionFromStorage(cleanKey);
}

async function prewarmDiagChatSession(diagKey) {
  const cleanKey = String(diagKey || '__global_diag__');
  await _sessionPrewarm(`diag::${cleanKey}`, () => _loadDiagChatSessionFromStorage(cleanKey));
}

async function saveDiagChatSession(diagKey, history = [], summary = '') {
  const cleanKey = String(diagKey || '__global_diag__');
  _sessionCacheInvalidate(`diag::${cleanKey}`);
  const key = `diag_session::${cleanKey}`;
  const rawHistory = Array.isArray(history) ? history : [];
  const leanHistory = rawHistory.slice(-60).map(_mapDiagChatMessageLean);
  const droppedHistory = rawHistory.length > 60 ? rawHistory.slice(0, -60).map(_mapDiagChatMessageLean) : [];
  const isEmptyDiag = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyDiag) {
      getTopWin().localStorage.removeItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-LS_FALLBACK_MSGS), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveDiagChatSession', err); }
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      const archiveKey = _sessionArchiveKey(key);
      if (isEmptyDiag) {
        tx.objectStore('kv_config').delete(key);
        tx.objectStore('kv_config').delete(archiveKey);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
      if (!isEmptyDiag && droppedHistory.length > 0) await _appendSessionArchive(db, archiveKey, droppedHistory);
    } finally {
      }
  } catch (err) { storageWarning('saveDiagChatSession', err); }
}


// v2.1.1 统筹生成文件大文本独立懒加载存储（避免 beforeContent/afterContent 塞爆 preset_chat 主记录）
async function savePresetFilePayload(fileKey, payload) {
  const cleanKey = String(fileKey || '').trim();
  if (!cleanKey || !payload || typeof payload !== 'object') return false;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({
      key: `preset_file_v1::${cleanKey}`,
      value: {
        beforeContent: String(payload.beforeContent || ''),
        afterContent: String(payload.afterContent || ''),
        updatedAt: Date.now(),
      },
    });
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
    });
    return true;
  } catch (err) {
    storageWarning('savePresetFilePayload', err);
    return false;
  }
}

async function loadPresetFilePayload(fileKey) {
  const cleanKey = String(fileKey || '').trim();
  if (!cleanKey) return null;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readonly');
    const rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const r = tx.objectStore('kv_config').get(`preset_file_v1::${cleanKey}`);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return rec && rec.value ? rec.value : null;
  } catch (err) {
    storageWarning('loadPresetFilePayload', err);
    return null;
  }
}

// ==================== 统一命名空间隔离记忆引擎 (diag / card_mod / preset_chat 等) ====================
async function _loadScopedChatSessionFromStorage(namespace, scopeKey) {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const store = tx.objectStore('kv_config');
      const archKey = _sessionArchiveKey(key);
      const recP = _idbReqPromise(store.get(key));
      const archP = _idbReqPromise(store.get(archKey));
      const rec = await recP;
      const archRec = await archP;
      if (rec && rec.value && Array.isArray(rec.value.history) && rec.value.history.length > 0) {
        return { history: rec.value.history, summary: String(rec.value.summary || ''), archivedHistory: _readArchivedHistory(archRec) };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadScopedChatSession', err); }
  try {
    const raw = getTopWin().localStorage.getItem(lsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || ''), archivedHistory: [] };
    }
  } catch (err) { storageWarning('loadScopedChatSession', err); }
  return { history: [], summary: '', archivedHistory: [] };
}

async function loadScopedChatSession(namespace, scopeKey) {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const cacheKey = `scoped::${ns}::${cleanKey}`;
  const hit = _sessionCacheTake(cacheKey);
  if (hit) return hit;
  return await _loadScopedChatSessionFromStorage(namespace, scopeKey);
}

async function prewarmScopedChatSession(namespace, scopeKey) {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  await _sessionPrewarm(`scoped::${ns}::${cleanKey}`, () => _loadScopedChatSessionFromStorage(namespace, scopeKey));
}

async function saveScopedChatSession(namespace, scopeKey, history = [], summary = '') {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  _sessionCacheInvalidate(`scoped::${ns}::${cleanKey}`);
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  // 自动防膨胀：最多保留 120 条，超出时优先裁掉最老的已归档原文（精华已保存在 summary 备忘录中）
  const rawArr = Array.isArray(history) ? history.slice() : [];
  const MAX_SCOPED_MSGS = 120;
  let trimmedArr = rawArr;
  let droppedArr = [];
  if (rawArr.length > MAX_SCOPED_MSGS) {
    let over = rawArr.length - MAX_SCOPED_MSGS;
    const keptIdx = [];
    const droppedIdx = [];
    for (let i = 0; i < rawArr.length; i++) {
      const m = rawArr[i];
      if (over > 0 && m && m.archivedInSummary) {
        droppedIdx.push(i);
        over--;
      } else {
        keptIdx.push(i);
      }
    }
    if (keptIdx.length > MAX_SCOPED_MSGS) {
      const cut = keptIdx.length - MAX_SCOPED_MSGS;
      droppedIdx.push(...keptIdx.slice(0, cut));
      keptIdx.splice(0, cut);
    }
    trimmedArr = keptIdx.map((i) => rawArr[i]);
    droppedArr = droppedIdx.sort((a, b) => a - b).map((i) => rawArr[i]);
  }
  // v2.1.1 长期防膨胀：preset_chat 仅保留最近滑动窗口内的图片 dataUrl，剥离已入篮附件冗余全文
  let activeImgKeys = null;
  if (ns === 'preset_chat') {
    activeImgKeys = new Set();
    let wRem = typeof ATT_IMAGE_SLIDING_WINDOW === 'number' ? ATT_IMAGE_SLIDING_WINDOW : 4;
    for (let hi = trimmedArr.length - 1; hi >= 0; hi--) {
      const hm = trimmedArr[hi];
      if (!hm || hm.role !== 'user' || !Array.isArray(hm.sentImages)) continue;
      for (let ii = hm.sentImages.length - 1; ii >= 0; ii--) {
        const him = hm.sentImages[ii];
        if (!him || !him.dataUrl || him.muted) continue;
        if (him.forceWake || wRem > 0) {
          activeImgKeys.add(`${hi}:${ii}`);
          wRem = Math.max(0, wRem - 1);
        }
      }
    }
  }
  const leanHistory = trimmedArr.map((m, mIdx) => _mapScopedChatMessageLean(m, mIdx, activeImgKeys, ns));
  const droppedHistory = droppedArr.map((m, dIdx) => _mapScopedChatMessageLean(m, dIdx, new Set(), ns));
  const isEmptyScoped = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyScoped) {
      getTopWin().localStorage.removeItem(lsKey);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-LS_FALLBACK_MSGS), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(lsKey, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveScopedChatSession', err); }
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      const archiveKey = _sessionArchiveKey(key);
      if (isEmptyScoped) {
        tx.objectStore('kv_config').delete(key);
        tx.objectStore('kv_config').delete(archiveKey);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() }
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
      if (!isEmptyScoped && droppedHistory.length > 0) await _appendSessionArchive(db, archiveKey, droppedHistory);
    } finally {
      }
  } catch (err) { storageWarning('saveScopedChatSession', err); }
}

/**
 * v1.7.3 个人跨角色卡闲聊记忆库（每人独立，不随切卡或清空房间消失，零 UI 暴露）
 * - IndexedDB kv_config: key = 'persona_chat_v1::' + personaId，上限 400 条（200 轮）
 * - 每条带 { ts, role, text, cardName, dept }，严格按 ts 升序存储
 */
