// ===== src/modules/diag_assistant/autoDiag.js =====
// 🤖 自动诊断与对话引擎（单请求双轨：正文/美化修复 + 变量修正写回 + 独立应用/撤回 + 记忆持久化与时间戳）
const MKW_AutoDiag = (function () {
  const CFG_KEY = 'mkw_auto_diag_cfg_v1';
  const WB_SEL_PREFIX = 'mkw_auto_diag_wb_v1::';
  const DIAGNOSED_KEYS_STORAGE = 'mkw_auto_diag_done_keys_v1';
  const CONFIRMED_FIXES_STORAGE_PREFIX = 'mkw_auto_diag_confirmed_v1::';
  const MAX_CONFIRMED_FLOORS = 140;
  const MAX_CONFIRMED_ENTRIES_PER_FLOOR = 14;
  const MAX_CONFIRMED_SUMMARY_CHARS = 300;
  const MAX_DIAGNOSED_KEYS = 300;
  const MAX_MERGED_DIAGNOSED_KEYS = 300;
  let _suppressDiagCloudPublish = false;
  let _lastDiagLocalUpdatedAt = 0;

  function getSafeStorage() {
    try {
      const topStorage = typeof getTopWin === 'function' ? getTopWin()?.localStorage : null;
      if (topStorage) return topStorage;
    } catch (err) { storageWarning('getSafeStorage', err); }
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  }

  function safeStorageGet(key) {
    try {
      const st = getSafeStorage();
      return st ? st.getItem(key) : null;
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      const st = getSafeStorage();
      if (st) st.setItem(key, val);
      return Boolean(st);
    } catch {
      return false;
    }
  }

  function safeStorageRemove(key) {
    try {
      const st = getSafeStorage();
      if (st) st.removeItem(key);
      return Boolean(st);
    } catch {
      return false;
    }
  }

  const DEFAULT_SETTINGS = {
    masterEnabled: false,
    enableMsgFix: true,
    enableVarFix: true,
    autoTrigger: false,
    skipAutoOnTextCard: true,
    autoApply: true,
    writeBackToMsg: false,
    retryOnFail: false,
    contextFloors: 3,
    useCustomWb: false,
    wbMode: 'smart',
    renderEjsInDiag: true,
    cleanHistoryFloors: true
  };

  let settings = loadSettings();
  let history = [];
  let diagSummary = '';
  let isCompressingDiagMem = false;
  let diagMemCompressCooldownUntil = 0;
  let loadedKey = '';
  let isBusy = false;
  let activeRunIsCasual = false;
  let diagReqToken = 0;
  let selfFixUntil = 0;
  let selfFixKey = '';
  let lastAutoFloorSig = '';
  const diagnosedFloorKeys = loadPersistedDiagnosedKeys();

  function loadPersistedDiagnosedKeys() {
    try {
      const raw = safeStorageGet(DIAGNOSED_KEYS_STORAGE);
      if (!raw) return new Set();
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return new Set();
      return new Set(arr.filter((x) => typeof x === 'string' && x).slice(-MAX_MERGED_DIAGNOSED_KEYS));
    } catch {
      return new Set();
    }
  }

  function publishDiagSummaryToCloud() {
    if (!_suppressDiagCloudPublish && typeof publishCloudStateSlice === 'function') {
      try {
        publishCloudStateSlice('diagSummary', {
          cfg: { ...settings },
          doneKeys: Array.from(diagnosedFloorKeys).slice(-200),
        });
      } catch {}
    }
  }

  function saveDiagnosedKeys() {
    safeStorageSet(DIAGNOSED_KEYS_STORAGE, JSON.stringify(Array.from(diagnosedFloorKeys)));
    if (!_suppressDiagCloudPublish) _lastDiagLocalUpdatedAt = Date.now();
    publishDiagSummaryToCloud();
  }

  function markFloorDiagnosed(key) {
    if (!key) return;
    diagnosedFloorKeys.add(key);
    while (diagnosedFloorKeys.size > MAX_DIAGNOSED_KEYS) {
      const oldest = diagnosedFloorKeys.values().next().value;
      if (oldest === undefined) break;
      diagnosedFloorKeys.delete(oldest);
    }
    saveDiagnosedKeys();
  }
  let listenerBound = false;
  let onUpdateCb = null;
  let currentAbortCtrl = null;
  let userAbortedFlag = false;
  let autoRunToken = 0;
  let activeAutoFloor = -1;
  let activeAutoPhase = 'idle'; // 'idle' | 'pre_popup' | 'grace' | 'running'
  let activeAutoSig = '';
  let pendingTimers = [];
  let prePopupDelayMs = 1000;
  let graceCancelMs = 2000;
  // v2.3.1 切卡后静默预热：不阻塞切卡，45 秒后或在玩家打开工坊时再按需准备
  const AUTO_WARMUP_DELAY_MS = 45000;
  let lastContextSwitchAt = 0;
  let contextBaselineKey = '';
  let contextBaselineLen = 0;
  let warmupTimer = null;
  let warmupPromise = null;
  let warmupKey = '';
  let warmupReadyKey = '';

  function clearPendingTimers() {
    while (pendingTimers.length > 0) {
      clearTimeout(pendingTimers.pop());
    }
  }

  function waitCancelable(ms, token) {
    return new Promise((resolve) => {
      if (token !== autoRunToken) { resolve(false); return; }
      const tid = setTimeout(() => {
        pendingTimers = pendingTimers.filter((x) => x !== tid);
        resolve(token === autoRunToken);
      }, ms);
      pendingTimers.push(tid);
    });
  }

  function openAutoDiagPanel() {
    try {
      if (typeof openModal === 'function') openModal();
      const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
      const diagTab = topDoc?.querySelector?.('.tr-tab[data-tab="diag"]');
      if (diagTab && typeof diagTab.click === 'function') diagTab.click();
    } catch {}
  }

  function loadSettings() {
    try {
      const raw = safeStorageGet(CFG_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (parsed && parsed.masterEnabled === undefined && parsed.autoTrigger) {
        merged.masterEnabled = true;
      }
      if (merged.wbMode !== 'smart' && merged.wbMode !== 'manual_only') {
        merged.wbMode = parsed && parsed.useCustomWb ? 'manual_only' : 'smart';
      }
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    safeStorageSet(CFG_KEY, JSON.stringify(settings));
    if (!_suppressDiagCloudPublish) _lastDiagLocalUpdatedAt = Date.now();
    publishDiagSummaryToCloud();
  }

  function mergeRemoteDiagSummary(remoteSlice) {
    if (!remoteSlice || !remoteSlice.data || typeof remoteSlice.data !== 'object' || Array.isArray(remoteSlice.data)) {
      return false;
    }
    let keysChanged = false;
    let cfgChanged = false;

    if (Array.isArray(remoteSlice.data.doneKeys)) {
      for (const k of remoteSlice.data.doneKeys) {
        if (typeof k === 'string' && k && !diagnosedFloorKeys.has(k)) {
          diagnosedFloorKeys.add(k);
          keysChanged = true;
        }
      }
      while (diagnosedFloorKeys.size > MAX_MERGED_DIAGNOSED_KEYS) {
        const oldest = diagnosedFloorKeys.values().next().value;
        if (oldest === undefined) break;
        diagnosedFloorKeys.delete(oldest);
      }
    }

    const MAX_FUTURE_SKEW_MS = 24 * 3600 * 1000;
    const now = Date.now();
    const rawUpdatedAt = remoteSlice.updatedAt;
    const parsedRemoteTs = (rawUpdatedAt !== null && rawUpdatedAt !== undefined && rawUpdatedAt !== '')
      ? Number(rawUpdatedAt)
      : NaN;
    const hasValidRemoteTs = Number.isFinite(parsedRemoteTs) && parsedRemoteTs > 0;
    const isFutureRemoteTs = hasValidRemoteTs && parsedRemoteTs > now + MAX_FUTURE_SKEW_MS;
    const effectiveRemoteTs = (hasValidRemoteTs && !isFutureRemoteTs) ? parsedRemoteTs : NaN;
    const remoteCfg = remoteSlice.data.cfg;
    if (
      remoteCfg &&
      typeof remoteCfg === 'object' &&
      !Array.isArray(remoteCfg) &&
      Number.isFinite(effectiveRemoteTs) &&
      effectiveRemoteTs > Number(_lastDiagLocalUpdatedAt || 0)
    ) {
      for (const k of Object.keys(remoteCfg)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) continue;
        const val = remoteCfg[k];
        if (k === 'contextFloors') {
          const n = Number(val);
          if (Number.isFinite(n) && [1, 2, 3, 4, 5, 6, 8].includes(n) && settings.contextFloors !== n) {
            settings.contextFloors = n;
            cfgChanged = true;
          }
        } else if (k === 'wbMode') {
          if ((val === 'smart' || val === 'manual_only') && settings.wbMode !== val) {
            settings.wbMode = val;
            cfgChanged = true;
          }
        } else if (typeof DEFAULT_SETTINGS[k] === 'boolean' && typeof val === 'boolean') {
          if (settings[k] !== val) {
            settings[k] = val;
            cfgChanged = true;
          }
        } else if (typeof DEFAULT_SETTINGS[k] === 'number' && typeof val === 'number' && Number.isFinite(val)) {
          if (settings[k] !== val) {
            settings[k] = val;
            cfgChanged = true;
          }
        }
      }
    }

    if (!keysChanged && !cfgChanged) return false;

    _suppressDiagCloudPublish = true;
    try {
      if (cfgChanged) saveSettings();
      if (keysChanged) saveDiagnosedKeys();
    } finally {
      _suppressDiagCloudPublish = false;
    }
    if (Number.isFinite(effectiveRemoteTs)) {
      _lastDiagLocalUpdatedAt = Math.max(
        Number(_lastDiagLocalUpdatedAt || 0),
        effectiveRemoteTs
      );
    }
    return true;
  }

  function getSettings() {
    return { ...settings };
  }

  function restoreMvuButtons() {
    try {
      const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
      const marked = topDoc?.querySelectorAll?.('[data-mkw-mvu-disabled="1"]');
      if (!marked) return;
      marked.forEach((btn) => {
        btn.removeAttribute('data-mkw-mvu-disabled');
        btn.style.pointerEvents = '';
        btn.style.opacity = '';
        if (btn.dataset.mkwOrigTitle !== undefined) {
          btn.title = btn.dataset.mkwOrigTitle;
          delete btn.dataset.mkwOrigTitle;
        }
      });
    } catch {}
  }

  let _mvuLegacyCleanedOnce = false;
  function syncMvuButtonsTakeover() {
    // v1.8.18 永久取消禁用酒馆/MVU 原生按钮；仅首次启动执行一次历史兼容标记清理，避免每条消息全文档 DOM 查询
    if (_mvuLegacyCleanedOnce) return;
    _mvuLegacyCleanedOnce = true;
    restoreMvuButtons();
  }

  function getFloorDedupeKey(ctx, floor) {
    const msg = ctx?.chat?.[floor];
    const chatId = String(ctx?.chatId || 'default_chat');
    const swipeId = msg?.swipe_id ?? 0;
    const sendDate = String(msg?.send_date || msg?.gen_finished || '');
    return `${chatId}::${floor}::${swipeId}::${sendDate}`;
  }

  function updateSetting(k, v) {
    if (!(k in DEFAULT_SETTINGS)) return;
    if (k === 'contextFloors') {
      const n = Number(v);
      settings.contextFloors = [1, 2, 3, 4, 5, 6, 8].includes(n) ? n : 4;
    } else if (k === 'wbMode') {
      settings.wbMode = v === 'manual_only' ? 'manual_only' : 'smart';
    } else {
      settings[k] = Boolean(v);
    }
    saveSettings();
    syncMvuButtonsTakeover();
    try { if (typeof bindAutoListener === 'function') bindAutoListener(); } catch {}
  }

  function getDiagSessionKey() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const cardKey = typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : 'default_card';
    const chatId = String(ctx?.chatId || 'default_chat');
    return `${cardKey}::${chatId}`;
  }

  // v2.4.1 按「诊断会话 + 楼层」保存轻量已确认/已应用修正摘要，供重新诊断复核时注入，避免重复提出同一项。
  function getConfirmedFixesStorageKey(sessionKey = '') {
    const sk = sessionKey || getDiagSessionKey();
    return `${CONFIRMED_FIXES_STORAGE_PREFIX}${sk}`;
  }

  function loadConfirmedFixesMap() {
    try {
      const raw = safeStorageGet(getConfirmedFixesStorageKey());
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out = {};
      for (const k of Object.keys(parsed)) {
        if (!/^\d+$/.test(k)) continue;
        const list = Array.isArray(parsed[k]) ? parsed[k] : [];
        const cleanList = [];
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue;
          const summary = String(entry.summary || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CONFIRMED_SUMMARY_CHARS);
          const keys = Array.isArray(entry.keys) ? entry.keys.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 16) : [];
          if (!summary && keys.length === 0) continue;
          cleanList.push({
            msgId: String(entry.msgId || ''),
            track: entry.track === 'message' ? 'message' : 'variable',
            keys,
            summary,
            at: Number(entry.at) || 0,
          });
          if (cleanList.length >= MAX_CONFIRMED_ENTRIES_PER_FLOOR) break;
        }
        if (cleanList.length > 0) out[k] = cleanList;
      }
      return out;
    } catch {
      return {};
    }
  }

  function saveConfirmedFixesMap(map) {
    try {
      const clean = {};
      const floorKeys = Object.keys(map || {}).filter((k) => /^\d+$/.test(k));
      floorKeys.sort((a, b) => Number(a) - Number(b));
      while (floorKeys.length > MAX_CONFIRMED_FLOORS) {
        const oldest = floorKeys.shift();
        if (oldest !== undefined) delete map[oldest];
      }
      for (const k of floorKeys) {
        const list = Array.isArray(map[k]) ? map[k].slice(-MAX_CONFIRMED_ENTRIES_PER_FLOOR) : [];
        if (list.length > 0) clean[k] = list;
      }
      if (Object.keys(clean).length === 0) {
        safeStorageRemove(getConfirmedFixesStorageKey());
        return true;
      }
      return safeStorageSet(getConfirmedFixesStorageKey(), JSON.stringify(clean));
    } catch {
      return false;
    }
  }

  function getConfirmedFixesForFloor(floorIdx) {
    const fl = Number(floorIdx);
    if (!Number.isInteger(fl) || fl < 0) return [];
    const map = loadConfirmedFixesMap();
    const list = Array.isArray(map[String(fl)]) ? map[String(fl)] : [];
    return list.slice(-MAX_CONFIRMED_ENTRIES_PER_FLOOR);
  }

  function recordConfirmedFix({ floor, msgId = '', track = 'variable', keys = [], summary = '' } = {}) {
    const fl = Number(floor);
    if (!Number.isInteger(fl) || fl < 0) return false;
    const cleanKeys = Array.from(new Set((Array.isArray(keys) ? keys : []).map((x) => String(x || '').trim()).filter(Boolean))).slice(0, 16);
    const cleanSummary = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CONFIRMED_SUMMARY_CHARS);
    if (!cleanSummary && cleanKeys.length === 0) return false;
    const entry = {
      msgId: String(msgId || ''),
      track: track === 'message' ? 'message' : 'variable',
      keys: cleanKeys,
      summary: cleanSummary,
      at: Date.now(),
    };
    const map = loadConfirmedFixesMap();
    const key = String(fl);
    const list = Array.isArray(map[key]) ? map[key].slice() : [];
    const filtered = list.filter((x) => !(x && x.msgId === entry.msgId && x.track === entry.track && x.summary === entry.summary));
    filtered.push(entry);
    map[key] = filtered.slice(-MAX_CONFIRMED_ENTRIES_PER_FLOOR);
    return saveConfirmedFixesMap(map);
  }

  function removeConfirmedFixesForMsg(msgId, floor, track = 'variable') {
    const id = String(msgId || '');
    const fl = Number(floor);
    if (!id || !Number.isInteger(fl) || fl < 0) return false;
    const map = loadConfirmedFixesMap();
    const key = String(fl);
    const list = Array.isArray(map[key]) ? map[key] : [];
    const filtered = list.filter((x) => !(x && x.msgId === id && x.track === track));
    if (filtered.length === list.length) return false;
    if (filtered.length > 0) map[key] = filtered;
    else delete map[key];
    return saveConfirmedFixesMap(map);
  }

  function clearConfirmedFixesForSession() {
    return safeStorageRemove(getConfirmedFixesStorageKey());
  }

  function collectPatchKeyPaths(patch, prefix = '', out = [], depth = 0) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || depth > 3 || out.length >= 18) return out;
    for (const k of Object.keys(patch)) {
      if (isUnsafePatchKey(k)) continue;
      const path = prefix ? `${prefix}.${k}` : String(k);
      const v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && depth < 3) {
        collectPatchKeyPaths(v, path, out, depth + 1);
      } else if (out.length < 18) {
        out.push(path);
      }
      if (out.length >= 18) break;
    }
    return out;
  }

  function getDiagWbMapKey() {
    return `mkw_auto_diag_wb_v2::${getDiagSessionKey()}`;
  }

  function getSelectedWbMap() {
    try {
      const raw = safeStorageGet(getDiagWbMapKey());
      const obj = raw ? JSON.parse(raw) : {};
      return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    } catch {
      return {};
    }
  }

  function saveSelectedWbMap(mapObj) {
    safeStorageSet(getDiagWbMapKey(), JSON.stringify(mapObj || {}));
  }

  function countSelectedWbEntries() {
    const map = getSelectedWbMap();
    let n = 0;
    for (const arr of Object.values(map)) {
      if (Array.isArray(arr)) n += arr.length;
    }
    return n;
  }

  function toggleWbEntry(bookName, uid, checked) {
    const map = getSelectedWbMap();
    const cur = new Set(Array.isArray(map[bookName]) ? map[bookName].map(String) : []);
    if (checked) cur.add(String(uid));
    else cur.delete(String(uid));
    if (cur.size > 0) map[bookName] = Array.from(cur);
    else delete map[bookName];
    saveSelectedWbMap(map);
    return map;
  }

  function toggleWholeWorldbook(bookName, uids, checked) {
    const map = getSelectedWbMap();
    if (checked && Array.isArray(uids) && uids.length > 0) {
      map[bookName] = Array.from(new Set(uids.map(String)));
    } else {
      delete map[bookName];
    }
    saveSelectedWbMap(map);
    return map;
  }

  function clearAllWbSelections() {
    saveSelectedWbMap({});
    return {};
  }

  function estimateTokens(text) {
    const str = String(text || '');
    if (!str) return 0;
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
        cjk++;
      } else {
        other++;
      }
    }
    return Math.round(cjk * 0.85 + other * 0.28);
  }

  function formatTokens(tokens) {
    const n = Math.max(0, Math.round(Number(tokens) || 0));
    if (n >= 10000) return `${(n / 10000).toFixed(2).replace(/\.?0+$/, '')}w`;
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(n);
  }

  function getSelectedWbStats(entriesCacheMap) {
    const map = getSelectedWbMap();
    const bookNames = Object.keys(map).filter((k) => Array.isArray(map[k]) && map[k].length > 0);
    let entryCount = 0;
    let totalTokens = 0;
    let missingBooks = [];
    for (const bName of bookNames) {
      const uids = new Set(map[bName].map(String));
      entryCount += uids.size;
      const cached = entriesCacheMap && typeof entriesCacheMap.get === 'function' ? entriesCacheMap.get(bName) : null;
      if (!cached) {
        missingBooks.push(bName);
        continue;
      }
      for (const e of cached) {
        if (uids.has(String(e.uid))) {
          totalTokens += estimateTokens(`${e.comment || ''} ${e.content || ''}`);
        }
      }
    }
    return {
      bookCount: bookNames.length,
      entryCount,
      totalTokens,
      missingBooks,
      formattedTokens: formatTokens(totalTokens)
    };
  }

  async function listDiagWorldbooks() {
    const boundSet = new Set();
    try {
      const cardInfo = typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : null;
      if (cardInfo?.boundBook) boundSet.add(String(cardInfo.boundBook));
    } catch {}
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const helperGet = (typeof getCharWorldbookNames === 'function' ? getCharWorldbookNames : null) || topWin?.getCharWorldbookNames;
      if (typeof helperGet === 'function') {
        const res = helperGet('current');
        if (res?.primary) boundSet.add(String(res.primary));
        if (Array.isArray(res?.additional)) res.additional.forEach((b) => b && boundSet.add(String(b)));
      }
    } catch {}
    const allNames = new Set(boundSet);
    try {
      if (typeof listWorldbookNames === 'function') {
        const names = await listWorldbookNames();
        if (Array.isArray(names)) names.forEach((n) => n && allNames.add(String(n)));
      }
    } catch {}
    const list = Array.from(allNames).map((name) => ({ name, isBound: boundSet.has(name) }));
    list.sort((a, b) => (a.isBound === b.isBound ? a.name.localeCompare(b.name, 'zh-CN') : (a.isBound ? -1 : 1)));
    return list;
  }

  async function loadDiagWorldbookEntries(bookName) {
    if (!bookName) return [];
    let rawEntries = null;
    try {
      if (typeof loadWorldbookData === 'function') {
        const data = await loadWorldbookData(bookName);
        rawEntries = data?.entries || null;
      }
    } catch (err) { storageWarning('loadDiagWorldbookEntries', err); }
    if (!rawEntries && typeof getWorldbook === 'function') {
      try { rawEntries = await getWorldbook(bookName); } catch (err) { storageWarning('loadDiagWorldbookEntries', err); }
    }
    const arr = Array.isArray(rawEntries)
      ? rawEntries
      : (rawEntries && typeof rawEntries === 'object' ? Object.values(rawEntries) : []);
    return arr.map((e, idx) => ({
      uid: String(e?.uid ?? idx),
      comment: String(e?.comment || (Array.isArray(e?.key) ? e.key.slice(0, 2).join(', ') : '') || `条目 #${idx + 1}`),
      disable: Boolean(e?.disable),
      constant: Boolean(e?.constant),
      key: Array.isArray(e?.key) ? e.key.map(String).filter(Boolean) : [],
      keysecondary: Array.isArray(e?.keysecondary) ? e.keysecondary.map(String).filter(Boolean) : [],
      selective: e?.selective !== false,
      selectiveLogic: Number.isFinite(Number(e?.selectiveLogic)) ? Number(e.selectiveLogic) : 0,
      content: String(e?.content || '')
    }));
  }

  function getCustomWbSelection() { return getSelectedWbMap(); }
  function saveCustomWbSelection() {}

  let ensureSessionPromise = null;
  let ensureSessionPromiseKey = '';
  let ensureSessionSeq = 0;
  async function ensureSessionLoaded(force = false) {
    const key = getDiagSessionKey();
    if (!force && loadedKey === key) return history;
    if (!force && ensureSessionPromise && ensureSessionPromiseKey === key) return ensureSessionPromise;
    if (loadedKey !== key) {
      loadedKey = '';
      history = [];
      diagSummary = '';
    }
    const seq = ++ensureSessionSeq;
    ensureSessionPromiseKey = key;
    const p = (async () => {
      let loadOk = false;
      try {
        if (typeof loadDiagChatSession === 'function') {
          const res = await loadDiagChatSession(key);
          if (getDiagSessionKey() !== key || seq !== ensureSessionSeq) return history;
          const archived = Array.isArray(res?.archivedHistory) ? res.archivedHistory : [];
          const active = Array.isArray(res?.history) ? res.history : [];
          history = archived.concat(active);
          diagSummary = String(res?.summary || '');
          loadOk = true;
        } else {
          loadOk = true;
        }
      } catch {
        if (getDiagSessionKey() === key && seq === ensureSessionSeq) {
          history = [];
          diagSummary = '';
          if (loadedKey === key) loadedKey = '';
        }
      }
      // 仅在真正加载成功后才记录 loadedKey；读取失败时不缓存空结果，允许下次打开/切回时重试
      if (loadOk && getDiagSessionKey() === key && seq === ensureSessionSeq) loadedKey = key;
      if (seq === ensureSessionSeq) {
        ensureSessionPromise = null;
        ensureSessionPromiseKey = '';
      }
      return history;
    })();
    ensureSessionPromise = p;
    return p;
  }

  async function persistSession() {
    const key = getDiagSessionKey();
    loadedKey = key;
    try {
      if (typeof saveDiagChatSession === 'function') {
        await saveDiagChatSession(key, history, diagSummary);
      }
    } catch (err) { storageWarning('persistSession', err); }
  }

  async function appendMsgToOriginDiagSession(originKey, msgObj) {
    if (!originKey || !msgObj) return;
    try {
      if (typeof loadDiagChatSession === 'function' && typeof saveDiagChatSession === 'function') {
        const res = await loadDiagChatSession(originKey);
        const origHistory = Array.isArray(res?.history) ? res.history.slice() : [];
        const origSummary = String(res?.summary || '');
        origHistory.push(msgObj);
        await saveDiagChatSession(originKey, origHistory, origSummary);
        return;
      }
      if (typeof loadScopedChatSession === 'function' && typeof saveScopedChatSession === 'function') {
        const res = await loadScopedChatSession('diag', originKey);
        const origHistory = Array.isArray(res?.history) ? res.history.slice() : [];
        const origSummary = String(res?.summary || '');
        origHistory.push(msgObj);
        await saveScopedChatSession('diag', originKey, origHistory, origSummary);
      }
    } catch {}
  }

  async function clearHistory() {
    history = [];
    diagSummary = '';
    try { clearConfirmedFixesForSession(); } catch {}
    try {
      if (typeof MKW_BackstageLedger !== 'undefined') {
        MKW_BackstageLedger.clearDept('diag', (typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : '') || 'default');
      }
    } catch (err) { storageWarning('clearHistory', err); }
    await persistSession();
    onUpdateCb?.();
  }

  async function updateUserMessage(msgId, newContent) {
    const idx = history.findIndex((m) => m.id === msgId && m.role === 'user');
    if (idx < 0) return { ok: false };
    const clean = String(newContent || '').trim();
    if (!clean) return { ok: false };
    history[idx].content = clean;
    await persistSession();
    onUpdateCb?.();
    return { ok: true };
  }

  async function retryUserMessage(msgId) {
    if (isBusy) return { ok: false, reason: '正在运行中' };
    const idx = history.findIndex((m) => m.id === msgId && m.role === 'user');
    if (idx < 0) return { ok: false };
    const userTxt = String(history[idx].content || '').trim();
    if (!userTxt) return { ok: false };
    // 若紧跟一条 AI 回复，一并清理后按该指令重跑
    if (history[idx + 1] && history[idx + 1].role === 'assistant') {
      history.splice(idx, 2);
    } else {
      history.splice(idx, 1);
    }
    await persistSession();
    onUpdateCb?.();
    return runDiagnosis({ userPrompt: userTxt, isAuto: false });
  }

  async function deleteMessage(msgId) {
    const idx = history.findIndex((m) => m.id === msgId);
    if (idx < 0) return { ok: false };
    const removed = history[idx];
    history.splice(idx, 1);
    if (removed?.role !== 'user') {
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.popRoomSnapshot('diag', (typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : '') || 'default');
        }
      } catch {}
    }
    await persistSession();
    onUpdateCb?.();
    return { ok: true };
  }

  function getCardPinNoteKey() {
    const cardKey = typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : 'default_card';
    return `mkw_auto_diag_pin_v1::${cardKey || 'default_card'}`;
  }

  function getCardPinNote() {
    return String(safeStorageGet(getCardPinNoteKey()) || '');
  }

  function setCardPinNote(text) {
    safeStorageSet(getCardPinNoteKey(), String(text || '').trim().slice(0, 1200));
  }

  function getHistory() {
    return history;
  }

  function getIsBusy() {
    return isBusy;
  }
  function getActiveRunIsCasual() {
    return activeRunIsCasual;
  }

  function setOnUpdate(fn) {
    onUpdateCb = typeof fn === 'function' ? fn : null;
  }

  function findTargetAiFloor(preferredFloor = -1) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (preferredFloor >= 0 && preferredFloor < chat.length && chat[preferredFloor] && !chat[preferredFloor].is_user) {
      return preferredFloor;
    }
    for (let i = chat.length - 1; i >= 0; i--) {
      if (chat[i] && !chat[i].is_user) return i;
    }
    return -1;
  }

  function isStatusBarOpenOnFloor(floor) {
    try {
      const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
      const mesEl = topDoc?.querySelector?.(`.mes[mesid="${floor}"]`);
      if (!mesEl) return false;
      // v1.8.19 精准识别已展开的状态栏：扫描完整 srcdoc（避开前300字纯CSS盲区），明确排除 StoryController/抉择时刻/场景概览，且必须正向命中状态栏特征才算已展开
      const iframes = mesEl.querySelectorAll ? Array.from(mesEl.querySelectorAll('iframe')) : [];
      const hasExpandedStatusIframe = iframes.some((f) => {
        const h = Number(f.offsetHeight) || Number(f.clientHeight) || 0;
        if (h <= 260) return false;
        const srcdocHead = f.getAttribute?.('srcdoc') ? String(f.getAttribute('srcdoc')).slice(0, 12000) : '';
        const hint = `${f.id || ''} ${f.className || ''} ${f.title || ''} ${srcdocHead}`;
        const isStatusHint = /仪表盘|状态栏|stat_data|dashboard|mvu/i.test(hint);
        const isBeautifyHint = /StoryController|抉择时刻|场景概览|choice|option_card/i.test(hint);
        if (isBeautifyHint && !isStatusHint) return false;
        return isStatusHint;
      });
      if (hasExpandedStatusIframe) return true;
      const details = mesEl.querySelectorAll ? Array.from(mesEl.querySelectorAll('details')) : [];
      const hasExpandedStatusDetails = details.some((d) => {
        if (!d.open) return false;
        const sumTxt = String(d.querySelector?.('summary')?.textContent || '').trim();
        if (/变量更新|UpdateVariable|思维链|思考|think|抉择时刻|场景概览/i.test(sumTxt)) return false;
        return /状态栏|仪表盘|面板|属性|背包|status|dashboard/i.test(sumTxt);
      });
      if (hasExpandedStatusDetails) return true;
    } catch {}
    return false;
  }

  function refreshHostFloorUi(floor, { save = true, onlyIfNotOpen = false, mesModified = false, pendingWritePromise = null } = {}) {
    if (typeof floor !== 'number' || floor < 0) return;
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const topDoc = topWin?.document;
    const th = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
    if (save && !(mesModified && th && typeof th.setChatMessages === 'function')) {
      try { ctx?.saveChat?.(); } catch {}
    }
    if (onlyIfNotOpen && !mesModified && isStatusBarOpenOnFloor(floor)) {
      try { if (typeof MKW_VariableBridge !== 'undefined') MKW_VariableBridge.notifyMvuDataUpdated?.(floor, null, { skipGlobalBroadcast: true }); } catch {}
      return;
    }

    // 记录重绘前已展开的 <details> 索引，防止重绘后被折叠关闭
    const openDetailIdxs = [];
    try {
      const mesEl = topDoc?.querySelector?.(`.mes[mesid="${floor}"]`);
      if (mesEl?.querySelectorAll) {
        Array.from(mesEl.querySelectorAll('details')).forEach((d, idx) => {
          if (d.open) openDetailIdxs.push(idx);
        });
      }
    } catch {}

    selfFixKey = getFloorDedupeKey(typeof getSTContext === 'function' ? getSTContext() : null, floor);
    selfFixUntil = Date.now() + 2500;
    try {
      // v1.8.20 严格对齐 MVU 官方 handleVariablesInMessage 三步序列：
      // 1) 正文有改动时先 setChatMessages([{ message_id, message }], { refresh: 'none' }) 静默落盘；
      // 2) 等待变量写入 Promise 完成；
      // 3) 仅发一次 setChatMessages([{ message_id }], { refresh: 'affected' }) 单次干净重绘。
      const notifyUcRefreshDom = () => {
        try {
          if (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.refreshDom === 'function') {
            MKW_Undercurrent.refreshDom(60);
            setTimeout(() => { try { MKW_Undercurrent.refreshDom(0); } catch {} }, 260);
          }
        } catch {}
      };
      if (th && typeof th.setChatMessages === 'function' && ctx?.chat?.[floor]) {
        (async () => {
          const snapMsgObj = (typeof getSTContext === 'function' ? getSTContext() : ctx)?.chat?.[floor] || ctx?.chat?.[floor];
          const savedUc = snapMsgObj?.extra?.mkwUndercurrent ? JSON.parse(JSON.stringify(snapMsgObj.extra.mkwUndercurrent)) : null;
          const savedUcSwipes = snapMsgObj?.extra?.mkwUndercurrentSwipes ? JSON.parse(JSON.stringify(snapMsgObj.extra.mkwUndercurrentSwipes)) : null;
          const restoreUcExtraIfLost = () => {
            if (!savedUc && !savedUcSwipes) return;
            try {
              const curObj = (typeof getSTContext === 'function' ? getSTContext() : ctx)?.chat?.[floor];
              if (!curObj) return;
              if (!curObj.extra || typeof curObj.extra !== 'object') curObj.extra = {};
              if (savedUc && !curObj.extra.mkwUndercurrent) curObj.extra.mkwUndercurrent = savedUc;
              if (savedUcSwipes && !curObj.extra.mkwUndercurrentSwipes) curObj.extra.mkwUndercurrentSwipes = savedUcSwipes;
            } catch {}
          };
          try {
            if (mesModified) {
              const latestCtx = typeof getSTContext === 'function' ? getSTContext() : ctx;
              const latestMesObj = latestCtx?.chat?.[floor];
              let latestMes = String(latestMesObj?.mes ?? ctx.chat[floor].mes ?? '');
              await th.setChatMessages([{ message_id: floor, message: latestMes }], { refresh: 'none' });
              restoreUcExtraIfLost();
            }
            if (pendingWritePromise) {
              await pendingWritePromise;
            }
            try {
              if (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.markHostRedraw === 'function') {
                MKW_Undercurrent.markHostRedraw(floor, 1800);
              }
            } catch {}
            await th.setChatMessages([{ message_id: floor }], { refresh: 'affected' });
            restoreUcExtraIfLost();
            notifyUcRefreshDom();
          } catch {} finally {
            selfFixKey = getFloorDedupeKey(typeof getSTContext === 'function' ? getSTContext() : null, floor);
            selfFixUntil = Date.now() + 2500;
          }
        })();
      } else {
        try {
          if (th && typeof th.refreshOneMessage === 'function') {
            th.refreshOneMessage(floor);
          } else if (typeof ctx?.updateMessageBlock === 'function' && ctx.chat?.[floor]) {
            ctx.updateMessageBlock(floor, ctx.chat[floor]);
          } else if (typeof topWin?.updateMessageBlock === 'function' && ctx?.chat?.[floor]) {
            topWin.updateMessageBlock(floor, ctx.chat[floor]);
          }
          notifyUcRefreshDom();
        } catch {}
      }
      if (openDetailIdxs.length > 0) {
        setTimeout(() => {
          try {
            const mesEl2 = topDoc?.querySelector?.(`.mes[mesid="${floor}"]`);
            const ds = mesEl2?.querySelectorAll ? Array.from(mesEl2.querySelectorAll('details')) : [];
            openDetailIdxs.forEach((idx) => { if (ds[idx]) ds[idx].open = true; });
          } catch {}
        }, 60);
      }
    } finally {
      selfFixKey = getFloorDedupeKey(typeof getSTContext === 'function' ? getSTContext() : null, floor);
      selfFixUntil = Date.now() + 2500;
    }
  }

  function deepMergeObj(target, patch) {
    const out = Object.create(null);
    if (target && typeof target === 'object' && !Array.isArray(target)) {
      for (const k of Object.keys(target)) {
        if (isUnsafePatchKey(k)) continue;
        out[k] = sanitizePatchValue(structuredClone(target[k]));
      }
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return Object.assign({}, out);
    for (const k of Object.keys(patch)) {
      if (isUnsafePatchKey(k)) continue;
      const v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMergeObj(out[k], v);
      } else {
        out[k] = sanitizePatchValue(structuredClone(v));
      }
    }
    return Object.assign({}, out);
  }

  function setNestedPathValue(target, pathStr, val) {

    // v1.8.17 同时兼容 JSON Pointer (/a/b/c) 与点号路径 (a.b.c)，统一拆成标准嵌套 {} 对象
    const segs = String(pathStr || '').replace(/^\/+/, '').split(/[/.]/).map((s) => s.trim()).filter(Boolean);
    if (!segs.length) return;
    if (segs.some((s) => isUnsafePatchKey(s))) return;
    const safeVal = sanitizePatchValue(val);
    let cur = target;
    for (let i = 0; i < segs.length - 1; i++) {
      const k = segs[i];
      if (!Object.prototype.hasOwnProperty.call(cur, k) || !cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) {
        cur[k] = Object.create(null);
      }
      cur = cur[k];
    }
    const last = segs[segs.length - 1];
    if (safeVal && typeof safeVal === 'object' && !Array.isArray(safeVal) && Object.prototype.hasOwnProperty.call(cur, last) && cur[last] && typeof cur[last] === 'object' && !Array.isArray(cur[last])) {
      cur[last] = deepMergeObj(cur[last], safeVal);
    } else {
      cur[last] = safeVal;
    }
  }

  function isUnsafePatchKey(k) {
    const s = String(k);
    return s === '__proto__' || s === 'constructor' || s === 'prototype';
  }

  function sanitizePatchValue(val) {
    if (Array.isArray(val)) return val.map((item) => sanitizePatchValue(item));
    if (!val || typeof val !== 'object') return val;
    const clean = Object.create(null);
    for (const k of Object.keys(val)) {
      if (isUnsafePatchKey(k)) continue;
      clean[k] = sanitizePatchValue(val[k]);
    }
    return Object.assign({}, clean);
  }

  function normalizeVariablePatchInput(rawPatch) {
    if (!rawPatch) return {};
    // 兼容数组写法：[{ path: "/a/b/c" 或 "a.b.c", value: 100 }] 或 [{ key: "...", val: ... }]
    if (Array.isArray(rawPatch)) {
      const out = Object.create(null);
      for (const item of rawPatch) {
        if (!item || typeof item !== 'object') continue;
        const p = item.path || item.key || item.target || item.field;
        const hasVal = ('value' in item) || ('val' in item) || ('newValue' in item) || ('to' in item);
        if (p && hasVal) {
          const rawV = ('value' in item) ? item.value : (('val' in item) ? item.val : (('newValue' in item) ? item.newValue : item.to));
          const v = (rawV && typeof rawV === 'object' && !Array.isArray(rawV)) ? normalizeVariablePatchInput(rawV) : sanitizePatchValue(rawV);
          setNestedPathValue(out, p, v);
        }
      }
      return sanitizePatchValue(out);
    }
    if (typeof rawPatch !== 'object') return {};
    const out = Object.create(null);
    for (const k of Object.keys(rawPatch)) {
      if (isUnsafePatchKey(k)) continue;
      const rawV = rawPatch[k];
      const v = (rawV && typeof rawV === 'object' && !Array.isArray(rawV)) ? normalizeVariablePatchInput(rawV) : sanitizePatchValue(rawV);
      if ((k.includes('.') || k.includes('/')) && !k.startsWith('$')) {
        setNestedPathValue(out, k, v);
      } else if (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(out, k) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMergeObj(out[k], v);
      } else {
        out[k] = v;
      }
    }
    return sanitizePatchValue(out);
  }

  // v2.4.5：规则驱动变量操作（set / delta / replace / remove / reset）与严格路径处理
  function splitVariablePath(pathStr) {
    const s = String(pathStr ?? '').trim();
    if (!s || s === '/' || s === '$') return [];
    if (s.startsWith('/')) {
      return s
        .replace(/^\/+/, '')
        .split('/')
        .map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'))
        .filter((x) => x.length > 0);
    }
    return s.split('.').map((x) => x.trim()).filter(Boolean);
  }

  function getVariablePathInfo(root, segs) {
    let cur = root;
    for (const seg of segs) {
      if (Array.isArray(cur)) {
        if (!/^\d+$/.test(seg)) return { exists: false, value: undefined };
        const idx = Number(seg);
        if (idx < 0 || idx >= cur.length || !(idx in cur)) return { exists: false, value: undefined };
        cur = cur[idx];
      } else if (cur && typeof cur === 'object') {
        if (isUnsafePatchKey(seg) || !Object.prototype.hasOwnProperty.call(cur, seg)) return { exists: false, value: undefined };
        cur = cur[seg];
      } else {
        return { exists: false, value: undefined };
      }
    }
    return { exists: true, value: cur };
  }

  function setVariablePathExact(root, segs, value) {
    if (!segs.length) return false;
    let cur = root;
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i];
      const nextSeg = segs[i + 1];
      if (Array.isArray(cur)) {
        if (!/^\d+$/.test(seg)) return false;
        const idx = Number(seg);
        if (!cur[idx] || typeof cur[idx] !== 'object') {
          cur[idx] = /^\d+$/.test(nextSeg) ? [] : {};
        }
        cur = cur[idx];
      } else if (cur && typeof cur === 'object') {
        if (isUnsafePatchKey(seg)) return false;
        if (!Object.prototype.hasOwnProperty.call(cur, seg) || !cur[seg] || typeof cur[seg] !== 'object') {
          cur[seg] = /^\d+$/.test(nextSeg) ? [] : {};
        }
        cur = cur[seg];
      } else {
        return false;
      }
    }
    const last = segs[segs.length - 1];
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(last)) return false;
      cur[Number(last)] = sanitizePatchValue(value);
      return true;
    }
    if (!cur || typeof cur !== 'object' || isUnsafePatchKey(last)) return false;
    cur[last] = sanitizePatchValue(value);
    return true;
  }

  function removeVariablePath(root, segs) {
    if (!segs.length) return false;
    const parentSegs = segs.slice(0, -1);
    const parentInfo = getVariablePathInfo(root, parentSegs);
    if (!parentInfo.exists || !parentInfo.value || typeof parentInfo.value !== 'object') return false;
    const last = segs[segs.length - 1];
    if (Array.isArray(parentInfo.value)) {
      if (!/^\d+$/.test(last)) return false;
      const idx = Number(last);
      if (idx < 0 || idx >= parentInfo.value.length) return false;
      parentInfo.value.splice(idx, 1);
      return true;
    }
    if (isUnsafePatchKey(last) || !Object.prototype.hasOwnProperty.call(parentInfo.value, last)) return false;
    delete parentInfo.value[last];
    return true;
  }

  function normalizeVariableOpList(rawOps) {
    const ops = [];
    const errors = [];
    if (!Array.isArray(rawOps)) return { ops, errors };
    for (let i = 0; i < rawOps.length; i++) {
      const raw = rawOps[i];
      if (!raw || typeof raw !== 'object') { errors.push('variableOps[' + i + '] 不是合法对象'); continue; }
      const op = String(raw.op ?? raw.operation ?? raw.action ?? raw.type ?? '').trim().toLowerCase();
      if (!['set', 'delta', 'replace', 'remove', 'reset'].includes(op)) {
        errors.push('variableOps[' + i + '] 不支持操作: ' + (op || '空'));
        continue;
      }
      const path = String(raw.path ?? raw.key ?? raw.target ?? '').trim();
      const segs = splitVariablePath(path);
      if (op !== 'reset' && segs.length === 0) {
        errors.push('variableOps[' + i + '] 缺少 path');
        continue;
      }
      if (segs.some((s) => isUnsafePatchKey(s))) {
        errors.push('variableOps[' + i + '] 含非法路径键');
        continue;
      }
      if (op === 'delta' && (typeof raw.value !== 'number' || !Number.isFinite(raw.value))) {
        errors.push('variableOps[' + i + '] delta 需要数值 value');
        continue;
      }
      if ((op === 'set' || op === 'replace') && raw.value === undefined) {
        errors.push('variableOps[' + i + '] 缺少 value');
        continue;
      }
      ops.push({
        op,
        path,
        segs,
        ...(raw.value !== undefined ? { value: sanitizePatchValue(raw.value) } : {}),
        rule: String(raw.rule || raw.ruleName || raw.rule_name || '').trim(),
        reason: String(raw.reason || raw.evidence || raw.basis || '').trim(),
      });
    }
    return { ops, errors };
  }

  function normalizeRuleAuditList(rawList) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      const rule = String(raw.rule || raw.ruleName || raw.name || raw.entry || '').trim();
      const rawStatus = String(raw.status || raw.result || '').trim().toLowerCase();
      const statusMap = {
        applied: 'applied', '已执行': 'applied', '已应用': 'applied', done: 'applied',
        not_triggered: 'not_triggered', 'not triggered': 'not_triggered', '未触发': 'not_triggered', '未发生': 'not_triggered', skipped: 'not_triggered',
        blocked: 'blocked', '阻塞': 'blocked', '缺少依据': 'blocked', failed: 'blocked'
      };
      const status = statusMap[rawStatus] || 'blocked';
      if (!rule && !rawStatus) continue;
      out.push({
        rule,
        trigger: String(raw.trigger || raw.condition || raw.reason || '').trim(),
        status,
        reason: String(raw.reason || raw.evidence || raw.detail || '').trim(),
      });
    }
    return out;
  }

  function normalizeRuleCoverageKey(text) {
    return String(text || '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/[\s:：·|/\\,，。.!?！？、;；()（）【】《》"'“”‘’\-—_]+/g, '')
      .toLowerCase();
  }

  // 2.8.01：检测纯零输出 EJS 运行底座/脚本条目（剥离非输出型 <% ... %> 脚本块后无任何正文）
  function isPureEjsCodeEntry(content) {
    const s = String(content || '');
    if (!s || s.indexOf('<%') === -1) return false;
    if (/<%[=-]/.test(s)) return false;
    const stripped = s.replace(/<%[\s\S]*?%>/g, '').trim();
    return stripped.length === 0;
  }

  // 2.7.9 / 2.8.01：非结算类条目（思维链/输出格式/初始化结构/纯脚本底座等）保留只读参考，但不纳入强制 ruleAudit 清单。
  // 泛词「说明/指南」仅在标题不含变量规则关键词时才排除，避免误伤「变量更新说明」等真规则条目。
  function isNonSettlementAuditEntry(name, content = '') {
    const t = String(name || '').trim();
    if (content && isPureEjsCodeEntry(content)) return true;
    if (!t) return false;
    if (/\[initvar\]|\[InitialVariables\]|@@initial_variables|变量初始化/i.test(t)) return true;
    if (/(?:运行底座|函数库|零输出|纯脚本|\[EJS[·\s_-]?运行)/i.test(t)) return true;
    if (/^(?:变量列表|变量结构|变量清单|字段列表|字段结构)$/i.test(t)) return true;
    if (/(?:思维链|思考过程|思考链|推演|输出格式|输出规范|提示词|破限|越狱|文风)/i.test(t)) return true;
    if (/\bcot\b/i.test(t)) return true;
    if (/(?:说明书?|指南)/i.test(t) && !/(?:变量|规则|数值|结算|更新|状态栏)/i.test(t)) return true;
    return false;
  }

  function assessRuleAuditCoverage(parsed, expectedRules) {
    const expected = Array.from(new Set((Array.isArray(expectedRules) ? expectedRules : [])
      .map((x) => String(x || '').trim()).filter(Boolean)));
    if (!parsed || expected.length === 0) return { expected, missing: [] };
    const audit = Array.isArray(parsed.ruleAudit) ? parsed.ruleAudit
      : (Array.isArray(parsed.variableFix?.ruleAudit) ? parsed.variableFix.ruleAudit : []);
    const auditKeys = audit
      .map((x) => normalizeRuleCoverageKey(x && (x.rule || x.ruleName || x.name)))
      .filter(Boolean);
    const missing = expected.filter((name) => {
      const ek = normalizeRuleCoverageKey(name);
      if (!ek) return false;
      return !auditKeys.some((ak) => ak.includes(ek) || ek.includes(ak));
    });
    return { expected, missing };
  }

  function applyVariableOpsToStat(baseStat, ops, initialStat) {
    let working = sanitizePatchValue(safeCloneFrom(baseStat || {}));
    const appliedPaths = [];
    if (ops.length === 0) return { ok: false, reason: '变量操作列表为空', errors: ['变量操作列表为空'] };
    for (let i = 0; i < ops.length; i++) {
      const item = ops[i];
      const segs = Array.isArray(item.segs) ? item.segs : splitVariablePath(item.path);
      const op = String(item.op || '').toLowerCase();
      const isRoot = segs.length === 0;
      if (op === 'reset') {
        if (!initialStat || typeof initialStat !== 'object') {
          return { ok: false, reason: '缺少初始变量，无法执行 reset', errors: ['缺少初始变量，无法执行 reset'] };
        }
        if (isRoot) {
          working = sanitizePatchValue(safeCloneFrom(initialStat));
          appliedPaths.push('/');
          continue;
        }
        const initInfo = getVariablePathInfo(initialStat, segs);
        if (!initInfo.exists) {
          return { ok: false, reason: '原初始变量中不存在要重置的路径：' + item.path, errors: ['reset 路径不在初始变量中'] };
        }
        if (!setVariablePathExact(working, segs, initInfo.value)) {
          return { ok: false, reason: 'reset 路径写入失败：' + item.path, errors: ['reset 写入失败'] };
        }
        appliedPaths.push('/' + segs.join('/'));
        continue;
      }
      if (isRoot) return { ok: false, reason: op + ' 操作不允许空 path', errors: [op + ' 缺少路径'] };
      if (op === 'set') {
        if (!setVariablePathExact(working, segs, item.value)) return { ok: false, reason: 'set 写入失败：' + item.path, errors: ['set 写入失败'] };
      } else if (op === 'replace') {
        const info = getVariablePathInfo(working, segs);
        if (!info.exists) return { ok: false, reason: 'replace 目标不存在：' + item.path, errors: ['replace 目标不存在'] };
        if (!setVariablePathExact(working, segs, item.value)) return { ok: false, reason: 'replace 写入失败：' + item.path, errors: ['replace 写入失败'] };
      } else if (op === 'delta') {
        const info = getVariablePathInfo(working, segs);
        if (!info.exists || typeof info.value !== 'number' || !Number.isFinite(info.value) || typeof item.value !== 'number') {
          return { ok: false, reason: 'delta 目标不是数值：' + item.path, errors: ['delta 目标不是数值'] };
        }
        if (!setVariablePathExact(working, segs, info.value + item.value)) return { ok: false, reason: 'delta 写入失败：' + item.path, errors: ['delta 写入失败'] };
      } else if (op === 'remove') {
        if (!getVariablePathInfo(working, segs).exists) return { ok: false, reason: 'remove 目标不存在：' + item.path, errors: ['remove 目标不存在'] };
        if (!removeVariablePath(working, segs)) return { ok: false, reason: 'remove 删除失败：' + item.path, errors: ['remove 删除失败'] };
      }
      appliedPaths.push('/' + segs.join('/'));
    }
    return { ok: true, finalStat: sanitizePatchValue(working), appliedPaths };
  }

  function safeCloneFrom(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    try { return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch {}
    return Array.isArray(v) ? v.slice() : { ...v };
  }

  // 严格判定是否属于「纯闲聊轻装分流」：自动诊断(isAuto)与「诊本楼」(空指令) 100% 永不进入闲聊分流
  function isCasualDiagPrompt(userPrompt, isAuto = false) {
    if (isAuto) return false;
    const s = String(userPrompt || '').trim();
    if (!s) return false;
    if (typeof SHARED_OFFICE_WORK_REGEX !== 'undefined' && SHARED_OFFICE_WORK_REGEX.test(s)) {
      return false;
    }
    if (/诊断|诊本楼|诊一下|查一下|查错|排查|修复|修改|改数|改一下|调高|调低|拉满|清零|清空|删掉|删除|同步|报错|异常|标签|状态栏|变量|楼层|第\s*\d+\s*楼|上一楼|补丁|patch|json|血量|扣血|回血|hp|mp|耐力|蓝量|体力|装备|背包|金币|好感|堕落|属性|数值|恢复|重置|补全|补丁|漏更|漏改|写错|算错|格式错|标签坏|崩了|正文|美化|世界书|角色卡|预设|正则|脚本|套皮|GM|stat|mvu|重跑|检查|核对|写入|覆盖|撤回|回滚|失败|重试|测试|测单次|测失败|(?:加|减)\s*\d+/i.test(s)) {
      return false;
    }
    return true;
  }

  function detectProseClaimsEdit(narrative) {
    const s = String(narrative || '').trim();
    if (!s) return false;
    if (/无异常|无需修复|无需改动|保持不变|无需调整|双轨均正常|完全正确|无须修改/.test(s) && !/全部拉到|拉满|同步改|已修改|已更新|设为\s*\d+|改为\s*\d+|拉到\s*\d+/.test(s)) {
      return false;
    }
    return /全部拉到|拉满|拉到\s*\d+|同步改|同步更新|已修改|已将.*(?:改为|设为|调为|拉到)|修改为\s*\d+|调整为\s*\d+|三处同步|补丁已生成|变量这边只动/.test(s);
  }

  function normalizeConfidenceValue(v) {
    const s = String(v ?? '').trim().toLowerCase();
    if (!s) return '';
    if (s === 'high' || s === 'h' || s.includes('high') || s.includes('高')) return 'high';
    if (s === 'low' || s === 'l' || s.includes('low') || s.includes('低')) return 'low';
    if (s === 'medium' || s === 'mid' || s === 'm' || s.includes('medium') || s.includes('mid') || s.includes('中')) return 'medium';
    return s;
  }

  function readFixHardFlag(fix) {
    if (!fix || typeof fix !== 'object') return null;
    for (const k of ['hardError', 'hard_error', 'isHardError', 'is_hard_error', 'definite', 'certain']) {
      if (fix[k] === true) return true;
      if (fix[k] === false) return false;
    }
    return null;
  }

  function parseDiagSuggestion(raw, defaultTrack = 'variable') {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
      const text = raw.trim();
      if (!text) return null;
      return { track: defaultTrack, key: '', suggested: '', reason: text, evidence: '', whyMust: '', confidence: '', needsConfirm: true };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;
    const trackRaw = String(raw.track ?? raw.trackKind ?? raw.type ?? raw.kind ?? '').toLowerCase();
    const hasExplicitMsg = /message|msg|正文|prose|美化/.test(trackRaw);
    const hasExplicitVar = /variable|var|变量|stat_data/.test(trackRaw);
    const track = hasExplicitMsg ? 'message' : (hasExplicitVar ? 'variable' : defaultTrack);
    const key = String(raw.key ?? raw.path ?? raw.target ?? raw.field ?? raw.name ?? '').trim();
    const suggestedRaw = raw.suggested ?? raw.suggestedValue ?? raw.suggested_value ?? raw.value ?? raw.proposed ?? raw.to ?? raw.change ?? '';
    let suggested = '';
    if (suggestedRaw !== null && suggestedRaw !== undefined && suggestedRaw !== '') {
      suggested = (typeof suggestedRaw === 'object') ? JSON.stringify(suggestedRaw) : String(suggestedRaw);
    }
    const find = typeof raw.find === 'string' ? raw.find : '';
    const replace = typeof raw.replace === 'string' ? raw.replace : '';
    if (!suggested && (find || replace)) suggested = `${find} → ${replace}`;
    const reason = String(raw.reason ?? raw.summary ?? raw.note ?? raw.description ?? raw.detail ?? '').trim();
    const evidence = String(raw.evidence ?? raw.basis ?? raw.source ?? raw.quote ?? raw.rule ?? raw.ruleBasis ?? raw.rule_basis ?? '').trim();
    const whyMust = String(raw.whyMust ?? raw.why_must ?? raw.necessity ?? raw.mustReason ?? raw.must_reason ?? '').trim();
    const confidence = normalizeConfidenceValue(raw.confidence ?? raw.conf ?? raw.level);
    if (!key && !suggested && !reason && !evidence) return null;
    const out = { track, key, suggested, reason, evidence, whyMust, confidence, needsConfirm: true };
    if (find) out.find = find;
    if (replace !== '' || find) out.replace = replace;
    return out;
  }

  function collectParsedSuggestions(obj) {
    const out = [];
    const pushList = (list, defaultTrack) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        const s = parseDiagSuggestion(item, defaultTrack);
        if (s) out.push(s);
      }
    };
    pushList(obj.variableSuggestions, 'variable');
    pushList(obj.variable_suggestions, 'variable');
    pushList(obj.varSuggestions, 'variable');
    pushList(obj.var_suggestions, 'variable');
    pushList(obj.messageSuggestions, 'message');
    pushList(obj.message_suggestions, 'message');
    pushList(obj.msgSuggestions, 'message');
    pushList(obj.pendingSuggestions, 'variable');
    pushList(obj.pending_suggestions, 'variable');
    pushList(obj.suggestions, 'variable');
    const seen = new Set();
    return out.filter((s) => {
      const sig = `${s.track}|${s.key}|${s.suggested}|${s.reason}|${s.evidence}|${s.whyMust}`;
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }

  function hasPendingDiagSuggestions(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    return Boolean(
      (Array.isArray(parsed.variableSuggestions) && parsed.variableSuggestions.length > 0) ||
      (Array.isArray(parsed.messageSuggestions) && parsed.messageSuggestions.length > 0) ||
      (Array.isArray(parsed.pendingSuggestions) && parsed.pendingSuggestions.length > 0) ||
      (Array.isArray(parsed.suggestions) && parsed.suggestions.length > 0)
    );
  }

  function isAutoApplicableDiagFix(fix) {
    if (!fix || typeof fix !== 'object' || !fix.needed) return false;
    if (Array.isArray(fix.opErrors) && fix.opErrors.length > 0) return false;
    if (fix.ruleDriven === true) return true;
    if (fix.hardError === false) return false;
    if (fix.needsConfirm === true) return false;
    if (normalizeConfidenceValue(fix.confidence) === 'low') return false;
    return true;
  }

  function canAutoApplyVariableFix({ isAuto = false, settings = {}, parsed = null } = {}) {
    if (!isAuto || !settings || !settings.autoApply) return false;
    if (!parsed || !parsed.variableFix) return false;
    // 2.7.9：规则审计覆盖率仅作提示，不再硬熔断自动应用；保留合法性门控（opErrors/待确认/低置信等）
    return isAutoApplicableDiagFix(parsed.variableFix);
  }

  function getDiagMaxTries(retryOnFail) {
    return retryOnFail ? 2 : 1;
  }

  function isDiagTruncatedFinishReason(fr) {
    const s = String(fr || '').trim().toLowerCase();
    return s === 'length' || s === 'max_tokens' || s === 'max_output_tokens';
  }

  function parseDiagJson(rawText) {
    const txt = String(rawText || '').trim();
    if (!txt) return null;
    const parseLoose = (s) => (typeof safeParseJsonLoose === 'function' ? safeParseJsonLoose(s) : (() => { try { return JSON.parse(s); } catch { return null; } })());
    const objs = [];
    const truncatedObjs = new WeakSet();
    if (typeof extractBalancedJsonObjects === 'function') {
      const balanced = extractBalancedJsonObjects(txt);
      for (const b of balanced) {
        if (b && b.obj) {
          objs.push(b.obj);
          if (b._truncated) truncatedObjs.add(b.obj);
        }
      }
    }
    if (objs.length === 0) {
      const blocks = [];
      const re = /(?:```(?:json|javascript|js)?|<mkw_patch>)\s*([\s\S]*?)(?:```|<\/mkw_patch>)/gi;
      let m;
      while ((m = re.exec(txt)) !== null) blocks.push(m[1].trim());
      if (blocks.length === 0) {
        const s = txt.indexOf('{');
        const e = txt.lastIndexOf('}');
        if (s >= 0 && e > s) blocks.push(txt.slice(s, e + 1));
        else if (s >= 0) blocks.push(txt.slice(s));
      }
      for (const blk of blocks) {
        const parsed = parseLoose(blk);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) objs.push(parsed);
      }
    }
    const isDiagSchema = (o) => Boolean(
      o && typeof o === 'object' && (
        o.messageFix !== undefined || o.message_fix !== undefined || o.msgFix !== undefined ||
        o.variableFix !== undefined || o.variable_fix !== undefined || o.varFix !== undefined ||
        o.variableOps !== undefined || o.variable_ops !== undefined || o.ruleAudit !== undefined || o.rule_audit !== undefined ||
        (o.patch !== undefined && typeof o.patch === 'object') ||
        o.variableSuggestions !== undefined || o.variable_suggestions !== undefined ||
        o.varSuggestions !== undefined || o.messageSuggestions !== undefined ||
        o.message_suggestions !== undefined || o.msgSuggestions !== undefined ||
        o.pendingSuggestions !== undefined || o.pending_suggestions !== undefined ||
        o.suggestions !== undefined
      )
    );
    for (let i = objs.length - 1; i >= 0; i--) {
      try {
        const obj = objs[i];
        if (!isDiagSchema(obj)) continue;
        const mf = obj.messageFix || obj.message_fix || obj.msgFix || {};
        const rawMsgPatches = Array.isArray(mf.patches) ? mf.patches : (Array.isArray(mf.patch) ? mf.patch : []);
        const patches = rawMsgPatches.filter((p) => p && typeof p.find === 'string' && p.find.length > 0 && typeof p.replace === 'string' && p.find !== p.replace);
        const msgNeedsConfirm = mf.needsConfirm === true || mf.needs_confirm === true || mf.pending === true;
        const msgConfidence = normalizeConfidenceValue(mf.confidence ?? mf.conf ?? '');
        const msgHardFlag = readFixHardFlag(mf);
        // 只有明确硬错误才进入可应用 patch；模型若自标低置信/待确认/非硬错误，则降级为待确认建议，绝不进补丁。
        const msgHard = patches.length > 0 && !msgNeedsConfirm && msgConfidence !== 'low' && msgHardFlag !== false;
        const vf = obj.variableFix || obj.variable_fix || obj.varFix || (obj.patch && !obj.messageFix ? { needed: true, patch: obj.patch, reason: obj.reason || obj.summary } : {});
        const rawVarPatch = vf.patch ?? vf.patches ?? vf.updates ?? vf.changes ?? vf.data ?? vf.stat_data;
        const patchObj = normalizeVariablePatchInput(rawVarPatch);
        const rawVarOps = Array.isArray(obj.variableOps) ? obj.variableOps
          : (Array.isArray(obj.variable_ops) ? obj.variable_ops
            : (Array.isArray(vf.variableOps) ? vf.variableOps
              : (Array.isArray(vf.variable_ops) ? vf.variable_ops
                : (Array.isArray(vf.ops) ? vf.ops : []))));
        const opNorm = normalizeVariableOpList(rawVarOps);
        const ruleAudit = normalizeRuleAuditList(
          obj.ruleAudit || obj.rule_audit || vf.ruleAudit || vf.rule_audit || []
        );
        const hasOps = opNorm.ops.length > 0;
        const varNeedsConfirm = vf.needsConfirm === true || vf.needs_confirm === true || vf.pending === true;
        const varConfidence = normalizeConfidenceValue(vf.confidence ?? vf.conf ?? '');
        const varHardFlag = readFixHardFlag(vf);
        const varHard = hasOps || (Object.keys(patchObj).length > 0 && !varNeedsConfirm && varConfidence !== 'low' && varHardFlag !== false);
        const suggestions = collectParsedSuggestions(obj);
        if (!msgHard && patches.length > 0) {
          for (const p of patches) {
            suggestions.push({
              track: 'message',
              key: 'messageFix.patches',
              suggested: `${p.find} → ${p.replace}`,
              reason: String(mf.reason || '待确认正文修改').trim(),
              evidence: String(mf.evidence ?? mf.basis ?? '').trim(),
              whyMust: String(mf.whyMust ?? mf.why_must ?? '').trim(),
              confidence: msgConfidence,
              needsConfirm: true,
              find: p.find,
              replace: p.replace,
            });
          }
        }
        if (!varHard && Object.keys(patchObj).length > 0) {
          const vfReason = String(vf.reason || '待确认变量建议').trim();
          const vfEvidence = String(vf.evidence ?? vf.basis ?? vf.rule ?? '').trim();
          const vfWhyMust = String(vf.whyMust ?? vf.why_must ?? '').trim();
          for (const k of Object.keys(patchObj)) {
            const val = patchObj[k];
            suggestions.push({
              track: 'variable',
              key: k,
              suggested: (val && typeof val === 'object') ? JSON.stringify(val) : String(val),
              reason: vfReason,
              evidence: vfEvidence,
              whyMust: vfWhyMust,
              confidence: varConfidence,
              needsConfirm: true,
            });
          }
        }
        const seenSug = new Set();
        const dedupedSuggestions = suggestions.filter((s) => {
          const sig = `${s.track}|${s.key}|${s.suggested}|${s.reason}|${s.evidence}|${s.whyMust}`;
          if (seenSug.has(sig)) return false;
          seenSug.add(sig);
          return true;
        });
        const variableSuggestions = dedupedSuggestions.filter((s) => s.track === 'variable');
        const messageSuggestions = dedupedSuggestions.filter((s) => s.track === 'message');
        return {
          ...(truncatedObjs.has(obj) ? { _truncated: true } : {}),
          summary: String(obj.summary || '').trim(),
          ...(obj.verdict || obj.result ? { verdict: String(obj.verdict || obj.result || '').trim() } : {}),
          ruleAudit,
          variableOps: hasOps ? opNorm.ops : [],
          messageFix: {
            needed: msgHard,
            reason: msgHard ? String(mf.reason || '检测到格式/思维链异常') : String(mf.reason || '无异常'),
            patches: msgHard ? patches : [],
            confidence: msgConfidence,
            evidence: String(mf.evidence ?? mf.basis ?? '').trim(),
            whyMust: String(mf.whyMust ?? mf.why_must ?? '').trim(),
            needsConfirm: Boolean(msgNeedsConfirm),
            hardError: msgHard
          },
          variableFix: {
            needed: varHard,
            reason: varHard ? String(vf.reason || '规则驱动的变量更新') : String(vf.reason || '无异常'),
            patch: (!hasOps && varHard) ? patchObj : {},
            ops: hasOps ? opNorm.ops : [],
            ruleAudit,
            ruleDriven: hasOps,
            ...(opNorm.errors.length > 0 ? { opErrors: opNorm.errors } : {}),
            confidence: hasOps ? 'high' : varConfidence,
            evidence: String(vf.evidence ?? vf.basis ?? vf.rule ?? '').trim(),
            whyMust: String(vf.whyMust ?? vf.why_must ?? '').trim(),
            needsConfirm: hasOps ? false : Boolean(varNeedsConfirm),
            hardError: hasOps ? true : varHard
          },
          variableSuggestions,
          messageSuggestions
        };
      } catch {}
    }
    return null;
  }

  function extractNarrativeText(rawText) {
    if (typeof cleanAssistantDisplayText === 'function') {
      const resClean = cleanAssistantDisplayText(
        rawText,
        (obj) => Boolean(obj && (obj.messageFix !== undefined || obj.variableFix !== undefined || obj.variableOps !== undefined || obj.ruleAudit !== undefined || typeof obj.summary === 'string'))
      );
      return resClean.text;
    }
    const stripped = String(rawText || '').trim().replace(/```(?:json)?[\s\S]*?```/gi, '').trim();
    return stripped || '';
  }

  function isNoiseDrawingBook(bookName, comment = '') {
    return /套皮资料库|danbooru|画师串|生图词/i.test(String(bookName || '')) || /danbooru_character_tag/i.test(String(comment || ''));
  }

  function matchWbKeywordAgainstText(rawKw, rawScan, lowerScan) {
    const kw = String(rawKw || '').trim();
    if (!kw) return false;
    if (kw.length >= 2 && kw.startsWith('/')) {
      const lastSlash = kw.lastIndexOf('/');
      if (lastSlash > 0) {
        const pattern = kw.slice(1, lastSlash);
        const flagsRaw = kw.slice(lastSlash + 1);
        if (pattern && /^[gimsuy]*$/.test(flagsRaw)) {
          try {
            const safeFlags = flagsRaw.replace(/g/g, '') || 'i';
            return new RegExp(pattern, safeFlags).test(rawScan);
          } catch {}
        }
      }
    }
    return lowerScan.includes(kw.toLowerCase());
  }

  function matchWbEntryKeywords(entry, rawScan, lowerScan) {
    if (!rawScan || !entry || !Array.isArray(entry.key) || entry.key.length === 0) return false;
    const hitPrimary = entry.key.some((kw) => matchWbKeywordAgainstText(kw, rawScan, lowerScan));
    if (!hitPrimary) return false;
    const secKeys = Array.isArray(entry.keysecondary) ? entry.keysecondary.filter((k) => String(k || '').trim().length > 0) : [];
    if (secKeys.length === 0 || entry.selective === false) return true;
    const logic = Number.isFinite(Number(entry.selectiveLogic)) ? Number(entry.selectiveLogic) : 0;
    // 0: AND_ANY, 1: NOT_ALL, 2: NOT_ANY, 3: AND_ALL
    if (logic === 1) return !secKeys.every((kw) => matchWbKeywordAgainstText(kw, rawScan, lowerScan));
    if (logic === 2) return !secKeys.some((kw) => matchWbKeywordAgainstText(kw, rawScan, lowerScan));
    if (logic === 3) return secKeys.every((kw) => matchWbKeywordAgainstText(kw, rawScan, lowerScan));
    return secKeys.some((kw) => matchWbKeywordAgainstText(kw, rawScan, lowerScan));
  }

  // 2.8.01：真变量规则白名单精准判定——区分「写变量/定义变量规则」与「仅读取 stat_data/getvar 控制显隐的 EJS 剧情或档案条目」
  const VAR_RULE_TITLE_RE = /\[mvu_update\]|\[initvar\]|\[InitialVariables\]|@@initial_variables|变量更新|变量规则|数值规则|结算规则|属性规则|变量列表|变量结构|变量说明/i;
  const VAR_RULE_CONTENT_RE = /<UpdateVariable>|\[mvu_update\]|\[initvar\]|\[InitialVariables\]|@@initial_variables|<JSONPatch>|_\.(?:set|add|assign|unset)\s*\(|变量更新规则|变量输出格式|结算规则/i;

  function isTrueVariableRuleEntry(entry) {
    if (!entry) return false;
    const title = String(entry.comment || '');
    const content = String(entry.content || '');
    if (VAR_RULE_TITLE_RE.test(title)) return true;
    if (isPureEjsCodeEntry(content)) return false;
    return VAR_RULE_CONTENT_RE.test(content);
  }

  async function tryRenderDiagWbEntryEjs(content) {
    const raw = String(content || '');
    if (!raw || raw.indexOf('<%') === -1) return { text: raw, rendered: false, skippedEmpty: false };
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const ejsApi = topWin?.EjsTemplate || (typeof EjsTemplate !== 'undefined' ? EjsTemplate : null);
      if (ejsApi && typeof ejsApi.evalTemplate === 'function') {
        const out = await ejsApi.evalTemplate(raw);
        if (typeof out === 'string') {
          const trimmed = out.trim();
          return { text: trimmed, rendered: true, skippedEmpty: trimmed.length === 0 };
        }
      }
    } catch {}
    if (isPureEjsCodeEntry(raw)) {
      return { text: '', rendered: false, skippedEmpty: true };
    }
    return { text: raw, rendered: false, skippedEmpty: false };
  }

  function cleanHistoryFloorForDiag(raw) {
    const s = String(raw || '');
    if (!s) return '';
    let out = s
      .replace(/<(?:think|thinking|thought|antthinking|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|antthinking|reasoning)>/gi, '')
      .replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, '')
      .replace(/<JSONPatch\b[^>]*>[\s\S]*?<\/JSONPatch>/gi, '');
    out = stripUiBoilerplateForDiag(out);
    return out.replace(/\n{3,}/g, '\n\n').trim() || s.trim();
  }

  function probeFloorVariableUpdateBlock(mesText) {
    const s = String(mesText || '');
    const hasUpdateVar = /<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/i.test(s);
    const hasCustomUpdate = !hasUpdateVar && /<(?:update|variable_update)\b[^>]*>[\s\S]*?<\/(?:update|variable_update)>/i.test(s);
    const hasJsonPatch = /<JSONPatch\b[^>]*>[\s\S]*?<\/JSONPatch>/i.test(s);
    const hasOpenOnlyUpdate = !hasUpdateVar && /<UpdateVariable\b/i.test(s);
    return {
      hasAny: hasUpdateVar || hasCustomUpdate || hasJsonPatch || hasOpenOnlyUpdate,
      hasUpdateVar,
      hasCustomUpdate,
      hasJsonPatch,
      hasOpenOnlyUpdate,
    };
  }

  function getVarEditorLockedPaths() {
    try {
      const ck = typeof getSnapshotCardKey === 'function'
        ? String(getSnapshotCardKey() || '').trim()
        : (typeof getCurrentCharacterKeyFast === 'function' ? String(getCurrentCharacterKeyFast() || '').trim() : '');
      const storageKey = 'mkw_ve_locks_v1::' + (ck || '__global__');
      const raw = safeStorageGet(storageKey);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  function isPathLockedByVarEditor(pathStr, lockedList) {
    if (!Array.isArray(lockedList) || lockedList.length === 0) return false;
    const segs = Array.isArray(pathStr) ? pathStr : splitVariablePath(pathStr);
    if (!segs || segs.length === 0) return false;
    const norm = segs.join('.');
    for (const lp of lockedList) {
      const lSegs = splitVariablePath(lp);
      if (lSegs.length === 0) continue;
      const lNorm = lSegs.join('.');
      if (norm === lNorm || norm.startsWith(lNorm + '.')) return true;
    }
    return false;
  }

  function filterLockedKeysFromPatchObj(obj, lockedList, prefixSegs = [], skippedOut = []) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const curSegs = [...prefixSegs, k];
      if (isPathLockedByVarEditor(curSegs, lockedList)) {
        skippedOut.push(curSegs.join('.'));
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const sub = filterLockedKeysFromPatchObj(v, lockedList, curSegs, skippedOut);
        if (sub && Object.keys(sub).length > 0) out[k] = sub;
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  async function autoPickWorldbookEntries(scanText) {
    const books = await listDiagWorldbooks();
    const targetBooks = books.filter((b) => b.isBound && !isNoiseDrawingBook(b.name));
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const getActive = typeof getActiveSelectedWorldbooks === 'function' ? getActiveSelectedWorldbooks : topWin?.getActiveSelectedWorldbooks;
      if (typeof getActive === 'function') {
        const actives = await getActive();
        if (Array.isArray(actives)) {
          const seen = new Set(targetBooks.map((b) => b.name));
          for (const n of actives) {
            if (n && !seen.has(n) && !isNoiseDrawingBook(n)) {
              seen.add(n);
              targetBooks.push({ name: n, isBound: false });
            }
          }
        }
      }
    } catch {}

    const rawScan = String(scanText || '');
    const lowerScan = rawScan.toLowerCase();
    const picked = [];
    const seenKey = new Set();

    for (const b of targetBooks) {
      let entries = [];
      try { entries = await loadDiagWorldbookEntries(b.name); } catch {}
      for (const e of entries) {
        if (!e.content || isNoiseDrawingBook(b.name, e.comment)) continue;
        const uniq = `${b.name}::${e.uid}`;
        if (seenKey.has(uniq)) continue;

        // 第一层：真·变量规则白名单（无视启用/禁用状态，适配默认关闭的 MVU/ERA 变量规则条目；不误吸只读 EJS 剧情/档案）
        if (isTrueVariableRuleEntry(e)) {
          seenKey.add(uniq);
          picked.push({ book: b.name, layer: '规则白名单', entry: e });
          continue;
        }
        if (e.disable) continue;

        // 第二层：已启用的核心蓝灯条目
        if (e.constant) {
          seenKey.add(uniq);
          picked.push({ book: b.name, layer: '核心蓝灯', entry: e });
          continue;
        }

        // 第三层：已启用的本轮剧情命中绿灯条目（兼容正则关键词与 selectiveLogic）
        if (matchWbEntryKeywords(e, rawScan, lowerScan)) {
          seenKey.add(uniq);
          picked.push({ book: b.name, layer: '本轮命中绿灯', entry: e });
        }
      }
    }
    return picked;
  }

  function stripUiBoilerplateForDiag(raw) {
    const s = String(raw || '');
    if (!s) return '';
    return s
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '[CSS已省略]')
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '[SVG已省略]')
      .replace(/\sstyle\s*=\s*"[^"]*"/gi, '')
      .replace(/\sstyle\s*=\s*'[^']*'/gi, '')
      .replace(/\n{3,}/g, '\n\n');
  }

  function computeStatDataDiffLines(prevObj, curObj, maxLines = 80) {
    const lines = [];
    let overflow = false;
    const walk = (a, b, path) => {
      if (overflow) return;
      if (a === b) return;
      const aIsObj = a !== null && typeof a === 'object' && !Array.isArray(a);
      const bIsObj = b !== null && typeof b === 'object' && !Array.isArray(b);
      if (aIsObj && bIsObj) {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys) {
          walk(a[k], b[k], path ? `${path}.${k}` : k);
          if (overflow) return;
        }
        return;
      }
      let sa = '';
      let sb = '';
      try { sa = JSON.stringify(a); sb = JSON.stringify(b); } catch { sa = String(a); sb = String(b); }
      if (sa === sb) return;
      if (lines.length >= maxLines) { overflow = true; return; }
      const fmt = (x) => (x === undefined ? '（无）' : (String(x).length > 160 ? `${String(x).slice(0, 160)}…` : String(x)));
      lines.push(`- ${path || '根'}: ${fmt(sa)} → ${fmt(sb)}`);
    };
    try { walk(prevObj, curObj, ''); } catch { return { overflow: true, lines: [] }; }
    return { overflow, lines };
  }

  // v2.7.4 暗流零改动防护（4 层联动：提示词红线 + 探针剥离 + 补丁拦截 + 写回指纹校验；自动与手动均生效）
  const UNDERCURRENT_MARKER_RE = /<\/?undercurrent\b|MKW_UC_(?:DONE|DEFER|CLOSE|REVEAL)\b/i;

  function extractUndercurrentSpans(text) {
    const src = String(text || '');
    if (!src) return [];
    const spans = [];
    const pushSpan = (start, end) => {
      if (end <= start) return;
      for (const s of spans) {
        if (start >= s.start && end <= s.end) return;
      }
      spans.push({ start, end, text: src.slice(start, end) });
    };
    const patterns = [
      /<undercurrent\b[^>]*>[\s\S]*?<\/undercurrent>/gi,
      /<!--\s*MKW_UC_(?:DONE|DEFER|CLOSE|REVEAL)\b[\s\S]*?-->/gi,
      /<\/?undercurrent\b[^>]*>/gi,
    ];
    for (const pat of patterns) {
      pat.lastIndex = 0;
      let m;
      while ((m = pat.exec(src)) !== null) {
        pushSpan(m.index, m.index + m[0].length);
        if (m[0].length === 0) pat.lastIndex += 1;
      }
    }
    spans.sort((a, b) => a.start - b.start);
    return spans;
  }

  function stripUndercurrentForProbe(text) {
    return String(text || '')
      .replace(/<undercurrent\b[^>]*>[\s\S]*?<\/undercurrent>/gi, '')
      .replace(/<!--\s*MKW_UC_(?:DONE|DEFER|CLOSE|REVEAL)\b[\s\S]*?-->/gi, '')
      .replace(/<\/?undercurrent\b[^>]*>/gi, '');
  }

  function getUndercurrentFingerprint(text) {
    return extractUndercurrentSpans(text).map((s) => s.text);
  }

  function isUndercurrentFingerprintEqual(fpA, fpB) {
    if (!Array.isArray(fpA) || !Array.isArray(fpB) || fpA.length !== fpB.length) return false;
    for (let i = 0; i < fpA.length; i++) {
      if (fpA[i] !== fpB[i]) return false;
    }
    return true;
  }

  function isPatchTouchingUndercurrent(mesText, patch) {
    if (!patch || typeof patch !== 'object') return false;
    const findStr = typeof patch.find === 'string' ? patch.find : '';
    const replaceStr = typeof patch.replace === 'string' ? patch.replace : String(patch.replace ?? '');
    if (UNDERCURRENT_MARKER_RE.test(findStr) || UNDERCURRENT_MARKER_RE.test(replaceStr)) return true;
    const src = String(mesText || '');
    if (!src || !findStr) return false;
    const idx = src.indexOf(findStr);
    if (idx < 0) return false;
    const end = idx + findStr.length;
    const spans = extractUndercurrentSpans(src);
    for (const sp of spans) {
      if (idx < sp.end && end > sp.start) return true;
    }
    const testNext = src.replace(findStr, () => replaceStr);
    if (!isUndercurrentFingerprintEqual(spans.map((s) => s.text), getUndercurrentFingerprint(testNext))) {
      return true;
    }
    return false;
  }

  function sanitizeMessageFixUndercurrent(messageFix, mesText) {
    if (!messageFix || typeof messageFix !== 'object') return { blockedCount: 0, blocked: [] };
    const patches = Array.isArray(messageFix.patches) ? messageFix.patches : [];
    if (patches.length === 0) return { blockedCount: 0, blocked: [] };
    const kept = [];
    const blocked = [];
    for (const p of patches) {
      if (isPatchTouchingUndercurrent(mesText, p)) {
        blocked.push({
          find: String(p?.find || '').slice(0, 120),
          replace: '[已拦截：质检严禁改动暗流区块或回执注释]',
        });
      } else {
        kept.push(p);
      }
    }
    if (blocked.length > 0) {
      messageFix.patches = kept;
      messageFix.undercurrentBlockedCount = (Number(messageFix.undercurrentBlockedCount) || 0) + blocked.length;
      if (kept.length === 0) {
        messageFix.needed = false;
      }
    }
    return { blockedCount: blocked.length, blocked };
  }

  function isSelfWorkshopAssetForDiag(nm, id) {
    if (typeof MKW_PresetTools !== 'undefined' && typeof MKW_PresetTools.isSelfWorkshopAsset === 'function') {
      return MKW_PresetTools.isSelfWorkshopAsset(nm, id);
    }
    return /幕后工坊|魔卡工坊|万能助手|st-waneng-assistant|backstage-workshop/i.test(`${nm || ''} ${id || ''}`);
  }

  function isUndercurrentRegexForDiag(rx) {
    if (!rx || typeof rx !== 'object') return false;
    return /undercurrent|mkw_uc|暗流/i.test(`${rx.scriptName || rx.name || ''}\n${rx.findRegex || ''}`);
  }

  // v2.7.4 自动诊断本地探针仅提取角色卡局部显示正则（跳过禁用、纯提示词、自身资产与暗流正则；不扫全局与预设）
  function getCardLocalDisplayRegexes(cardInfo) {
    if (!cardInfo?.available || !Array.isArray(cardInfo.regexScripts)) return [];
    return cardInfo.regexScripts.filter((r) => {
      if (!r || r.disabled) return false;
      if (isSelfWorkshopAssetForDiag(r.scriptName, r.id)) return false;
      if (isUndercurrentRegexForDiag(r)) return false;
      if (!String(r.findRegex || '').trim()) return false;
      if (Array.isArray(r.placement) && r.placement.length > 0 && !r.placement.includes(2)) return false;
      if (r.promptOnly === true && r.markdownOnly !== true) return false;
      return true;
    });
  }

  function compileStRegexSafe(findRegexStr) {
    const raw = String(findRegexStr || '').trim();
    if (!raw) return null;
    try {
      if (raw.startsWith('/')) {
        const lastSlash = raw.lastIndexOf('/');
        if (lastSlash > 0) {
          const pattern = raw.slice(1, lastSlash);
          const rawFlags = raw.slice(lastSlash + 1);
          const validFlags = Array.from(new Set((rawFlags.match(/[gimsu]/g) || []).concat(['g']))).join('');
          return new RegExp(pattern, validFlags);
        }
      }
      return new RegExp(raw, 'g');
    } catch {
      return null;
    }
  }

  function escapeRegExpForDiag(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function extractRegexProbeHints(rx) {
    const raw = String(rx?.findRegex || '');
    const outerTags = [];
    const seenTags = new Set();
    const IGNORE_TAGS = /^(?:div|span|p|br|hr|img|a|b|i|u|em|strong|details|summary|table|thead|tbody|tr|td|th|style|script|ul|ol|li|h[1-6]|pre|code|blockquote|StatusPlaceHolderImpl|undercurrent|update(?:variable)?)$/i;
    const tagRe = /<([a-zA-Z\u4e00-\u9fff][\w\u4e00-\u9fff-]{1,24})(?:\\b|\s|>|\[)/g;
    let tm;
    while ((tm = tagRe.exec(raw)) !== null) {
      const tagName = tm[1];
      const key = tagName.toLowerCase();
      if (!IGNORE_TAGS.test(tagName) && !seenTags.has(key)) {
        seenTags.add(key);
        outerTags.push(tagName);
      }
    }

    const fieldAnchors = [];
    const seenAnchors = new Set();
    const pushAnchor = (kind, label) => {
      const clean = String(label || '').trim();
      if (clean.length < 2 || clean.length > 18) return;
      if (/[\\()?*+{}^$]/.test(clean)) return;
      const k = `${kind}:${clean}`;
      if (!seenAnchors.has(k)) {
        seenAnchors.add(k);
        fieldAnchors.push({ kind, label: clean });
      }
    };
    const bracketRe = /(?:\\\[|\[\\\[【\])(?:\\s\*)?([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9_]{1,14})(?:\\s\*)?(?:\\\||\[\|｜\])/g;
    let bm;
    while ((bm = bracketRe.exec(raw)) !== null) {
      pushAnchor('bracket', bm[1]);
    }
    const colonRe = /(?:^|\\s\*|\s|>)([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9_]{1,14})(?:\\s\*)?(?::|：|\[:：\])/g;
    let cm;
    while ((cm = colonRe.exec(raw)) !== null) {
      pushAnchor('colon', cm[1]);
    }
    return { outerTags: outerTags.slice(0, 6), fieldAnchors: fieldAnchors.slice(0, 8) };
  }

  function probeLocalCosmeticAnomalies(mesText, cardInfo = null) {
    const clean = stripUndercurrentForProbe(mesText);
    const reasons = [];
    const matchedCardRegexes = [];
    let baseAnomaly = false;
    if (!clean) {
      return { hasAnomaly: false, baseAnomaly: false, reasons, matchedCardRegexes };
    }

    const pairs = ['think', 'thinking', 'content', 'details', 'UpdateVariable'];
    for (const tag of pairs) {
      const opens = (clean.match(new RegExp(`<${tag}\\b[^>]*>`, 'gi')) || []).length;
      const closes = (clean.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
      if (opens !== closes) {
        baseAnomaly = true;
        reasons.push(`基础标签 <${tag}> 开闭数量不匹配（开 ${opens} / 闭 ${closes}）`);
      }
    }
    if (/<(?:div|table|style|script)\b[^>]*>/i.test(clean) && !/<StatusPlaceHolderImpl\s*\/>/i.test(clean)) {
      baseAnomaly = true;
      reasons.push('正文出现疑似未渲染的原生 HTML 标签（div/table/style/script）');
    }

    const localDisplayRegexes = getCardLocalDisplayRegexes(cardInfo);
    for (const rx of localDisplayRegexes) {
      const hints = extractRegexProbeHints(rx);
      if (hints.outerTags.length === 0 && hints.fieldAnchors.length < 2) continue;

      const rxName = String(rx.scriptName || '未命名局部正则');
      const compiled = compileStRegexSafe(rx.findRegex);
      let matchCount = 0;
      const matchedSpans = [];
      if (compiled) {
        compiled.lastIndex = 0;
        let m;
        let guard = 0;
        while ((m = compiled.exec(clean)) !== null && guard < 40) {
          guard += 1;
          matchCount += 1;
          matchedSpans.push([m.index, m.index + m[0].length]);
          if (m[0].length === 0) compiled.lastIndex += 1;
        }
      }

      let rxTriggered = false;
      for (const tag of hints.outerTags) {
        const esc = escapeRegExpForDiag(tag);
        const opens = (clean.match(new RegExp(`<${esc}(?:\s[^>]*)?>`, 'gi')) || []).length;
        const closes = (clean.match(new RegExp(`</${esc}>`, 'gi')) || []).length;
        if (opens !== closes) {
          rxTriggered = true;
          reasons.push(`局部正则「${rxName}」的标签 <${tag}> 未闭合或数量不匹配（开 ${opens} / 闭 ${closes}）`);
        } else if (opens > 0 && compiled && matchCount < opens) {
          rxTriggered = true;
          reasons.push(`局部正则「${rxName}」存在 ${opens} 处 <${tag}> 区块，但仅成功匹配 ${matchCount} 处（内部字段或格式疑似损坏）`);
        }
      }

      if (!rxTriggered && hints.fieldAnchors.length >= 2) {
        let unmatchedText = clean;
        if (matchedSpans.length > 0) {
          let cursor = 0;
          let buf = '';
          for (const [s, e] of matchedSpans) {
            if (s > cursor) buf += clean.slice(cursor, s);
            cursor = Math.max(cursor, e);
          }
          if (cursor < clean.length) buf += clean.slice(cursor);
          unmatchedText = buf;
        }
        let anchorHits = 0;
        for (const anc of hints.fieldAnchors) {
          const escA = escapeRegExpForDiag(anc.label);
          const hitRe = anc.kind === 'bracket'
            ? new RegExp(`[\[【]\s*${escA}\s*[|｜]`)
            : new RegExp(`(?:^|[\n>])\s*${escA}\s*[:：]`);
          if (hitRe.test(unmatchedText)) anchorHits += 1;
        }
        if (anchorHits >= 2) {
          rxTriggered = true;
          reasons.push(`正文疑似裸露局部正则「${rxName}」的 ${anchorHits} 个结构字段但未命中正则（可能漏写外层标签或字段名错误）`);
        }
      }

      if (rxTriggered) {
        matchedCardRegexes.push(rx);
      }
    }

    return {
      hasAnomaly: baseAnomaly || matchedCardRegexes.length > 0,
      baseAnomaly,
      reasons,
      matchedCardRegexes,
    };
  }

  function hasPotentialTagAnomaly(mesText, cardInfo = null) {
    return probeLocalCosmeticAnomalies(mesText, cardInfo).hasAnomaly;
  }

  async function collectDiagContext(floorIdx, userPrompt = '', skipKeys = [], isAuto = false) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const aiMsg = chat[floorIdx] || null;
    const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
      ? MKW_VariableBridge.detectCardVariableProfile()
      : { isVariableCard: false, kind: 'text_card' };

    // v2.7.4 自动诊断严格遵守轨道开关；手动触发（诊本楼/输入框/重跑）无视开关全轨兜底（纯文字卡仍安全跳过变量轨）
    const runMsg = isAuto ? Boolean(settings.enableMsgFix) : true;
    const runVar = isAuto ? Boolean(settings.enableVarFix && profile.isVariableCard) : Boolean(profile.isVariableCard);
    const rawCtxVal = Number(settings.contextFloors);
    const ctxFloorCount = ({ 1: 2, 2: 2, 3: 4, 4: 4, 5: 6, 6: 6, 8: 8 })[rawCtxVal] || 4;

    let cardInfo = null;
    try {
      if (typeof inspectCurrentCharacterCard === 'function') cardInfo = inspectCurrentCharacterCard();
    } catch {}

    const systemPrompt = [
      '你是酒馆「幕后工坊 · 质检规则结算专家」。你的本职不是只查明显错误，而是每轮主剧情新正文后的变量结算器：完整读取角色卡变量规则，结合上一份有效状态、本轮正文与必要前情，逐项执行规则并输出可校验的变量操作。',
      '【第0步·GM 最高豁免 & 跨模块边界拦截（最高优先级）】',
      '  - (A) 跨模块拦截：本模块只负责审校当前楼层正文技术异常与读写实时变量 stat_data，无权修改角色卡设定、世界书条目、正则脚本或执行同人套皮。若玩家要求「新增/修改人设、写进世界书、做美化正则/脚本或套皮」，请礼貌说明当前处于「🩺 质检」模块，引导玩家切换到「🛠️ 策划」或「🎭 选角」操作，并输出空操作，严禁假装已修改或把人设乱塞进 stat_data。',
      '  - (B) GM 批量改数豁免：若玩家在本次附加指令中明确要求直接修改/批量调整变量（如「把所有女角色好感拉满」「给我加 10000 金币」），视为 GM 最高指令——按玩家意图生成 variableOps，直接豁免剧情依据与单回合增减幅限制；但必须严守键名/数据类型，并顺带同步规则明确绑定的阶段/称号联动字段。若某角色的性别或归属在当前上下文中无法确认，只修改能确认的角色，并在审校正文中如实点出未确认名单。',
      '  - (C) 未知第三方插件防盲猜：若玩家要求排查或修复与某个外部第三方插件/数据库/模板的兼容性，但当前上下文未提供该插件的实际规则、字段结构或样例，绝不盲猜或编造字段名与语法，直接提醒玩家先粘贴或附上对应模板、样例或文档后再行诊断。',
      '【第1步·完整通读与时间线划界】必须从头到尾完整通读「本轮待诊断楼层」的全部段落，并区分「历史前情」与「本轮待诊断楼层」：本轮新发生的剧情推进、状态变化、时间跨越才作为结算依据，历史前情里已结算的旧事件不重复加减；但需要跨天/跨轮结算的规则，可以依据前情确定触发条件与已有值。',
      '【世界书为静态档案 · 实时演化优先】世界书与角色卡设定仅代表开局静态参考档案；角色当前的位置移动、关系演变、实力成长、物品归属与数值状态一律以当前存档基准态 stat_data 与最新正文演化为准，严禁拿世界书的初始静态值去错误回滚或否定已经发生的动态变化。',
      '【第2步·按规则逐项结算（核心）】',
      '  (1) 规则包中每一条规则都必须执行：规则明确要求的日期推进、每日新闻、周期计数、跨夜结算、数值/称号/阶段联动、物品获得/消耗/归属转移、数组上限裁剪、删除/覆盖/重置等，都以「剧情发生前的完整变量快照（基准态 stat_data）」为基准，结合本轮正文和必要前情逐项结算。规则本身就是依据：规则要求每天更新日期、超过 5 条删除最早、达到阈值改称号时，不需要正文逐字写出结果，必须自己计算。',
      '  (1b) 【基础实况字段每楼必核（以状态栏/stat_data 已有字段为前提）】仅当 stat_data 或状态栏中实际存在对应字段时才核对与更新，没有的字段一律跳过、严禁凭空造新键名。凡 stat_data 中已有的以下 6 类基础实况，即使规则包未单独写明细则或仅写了“跨夜/每日结算”，只要本轮正文已明确落地变化就必须立即产出 variableOps 同步：① 时空坐标（当前时分/时段、日期、第几天、当前地点/场景/所处世界——日内时分与转场必须与“跨午夜每日结算”拆开判定，严禁因未跨午夜连带将时分与地点划为 not_triggered）；② 人物实时位置与在场/离队/留守状态；③ 明确发生的换装、装备穿戴/卸下、战损、切形态及显性生理/伤病状态；④ 正文明确已收下/花掉/消耗/送出/损坏/打造完成的物品、金钱与装备（仍在他人手里或仅提及未正式交付的不抢先入包）；⑤ 已明确达成的关系身份定性变化与当前任务/目标/关键情报进度；⑥ 带上下限数值的区间钳制及跨阈值后的配套文字档位同步。缺乏具体依据的复杂拆分数值（如新角色完整四维表）仍标 blocked，绝不瞎编。',
      '  (2) 允许规则驱动的概括/派生：每日新闻、阶段称号、周期汇总等允许根据本轮剧情提炼；只要规则要求且有正文/前情依据，就属于必做更新，不能以「需要推算」「低置信」放进待确认建议。',
      isAuto
        ? '  (3) 【自动诊断极速模式】只聚焦可直接执行的确定性规则结算与技术修复！只有规则要求但确实完全缺失依据的字段才在 ruleAudit 标为 blocked（一句话写清缺什么即可）；严禁分析、展开或输出任何「待确认建议」（variableSuggestions 与 messageSuggestions 必须严格输出空数组 []），最大限度减少废话、提高结算速度。'
        : '  (3) 只有规则要求、但正文/前情/状态确实完全缺失依据的具体字段才可标为 blocked，并且只阻塞该字段，必须先完成其余规则；规则未要求、纯属可选创作取舍的内容才放进 variableSuggestions/messageSuggestions。禁止用「无异常」掩盖规则未执行。',
      '  (4) ruleAudit 必须覆盖规则包中的全部规则，状态使用 applied / not_triggered / blocked，并写明触发条件与执行依据；命中规则时必须产出对应 variableOps，或明确 blocked 及缺什么。',
      '  (5) messageFix 仍只修技术性正文/美化标签错误；状态栏归变量轨与程序刷新，不在正文手写。',
      '【第3步·变量操作协议（必须使用 variableOps）】每个操作对象：{ op: "set|delta|replace|remove|reset", path: "字段路径", value: 新值, rule: "命中的规则", reason: "本轮正文/规则依据" }。',
      '  - path 使用点号路径或 JSON Pointer，例如「角色.林晚晴.好感度」或「/角色/林晚晴/好感度」，不要带 stat_data 前缀。',
      '  - set：设置字段/叶值（对象或数组值按整体覆盖）；delta：数值增减；replace：整体覆盖已有对象/数组/标量，不深度合并；remove：删除字段（数组删除请优先给最终数组 replace）；reset：按初始变量重置整棵树或指定子树（整树 reset 可省略 path）。',
      '  - 严格沿用现有变量树的原键名、原层级与原数据类型；不擅自新增规则没允许的顶层字段；操作按数组顺序执行。',
      '  - 没有规则触发时 variableOps 可以为空，但仍必须输出 ruleAudit，并保证上方程序能唤起本轮状态栏。',
      '【第4步·正文/美化审校红线与暗流零改动铁律】明确区分三类组件：(1) MVU 仪表盘/状态栏由 stat_data 变量驱动，归变量轨管，绝不在正文手写状态栏；(2) 角色卡或主预设自带的正文美化块（如战斗检定、敌人面板、「场景概览」「抉择时刻」等）由正文模型生成——只要能被正则正常渲染，严禁改动其中的任何描写或选项文案！仅当开启正文轨且出现未闭合 <think>、爆思维链、美化标签残缺/未闭合或字段名拼错导致裸露源码等纯技术异常时，才可只修补外层标签壳或损坏的字段标识并原样保留内部剧情文字；若无格式异常，messageFix.needed 必须为 false 且 patches 为 []；(3) 【暗流零改动铁律（自动与手动均生效）】本楼若含《幕后工坊·暗流》的 <undercurrent>...</undercurrent> 区块或 <!-- MKW_UC_DONE/DEFER/CLOSE/REVEAL: ... --> 注释，严禁在任何情况下修改、删除、改写、移动或将其任何片段写入 messageFix.patches 的 find/replace 中，也严禁将其判定为视角跳跃、OOC 或标签异常。',
      isAuto
        ? '【第5步·自动诊断直出 JSON 格式】为最大限度提速，请跳过前置中文长说明，直接输出一个严格 ```json 代码块（ruleAudit 必须逐条覆盖全部规则、variableOps 必须一条不漏、summary 用一句话交代结果）：'
        : '【第5步·双段输出格式】先输出自然清晰的中文结算说明（说明哪些规则已执行、哪些未触发、哪些阻塞；不要背诵内部规则词），然后在回复最末尾静默附带一个严格 ```json 代码块：',
      '```json',
      '{',
      '  "summary": "一句话结算结论",',
      '  "ruleAudit": [',
      '    { "rule": "规则条目/字段规则名", "trigger": "本轮命中条件", "status": "applied|not_triggered|blocked", "reason": "执行依据或缺什么" }',
      '  ],',
      '  "variableOps": [',
      '    { "op": "set|delta|replace|remove|reset", "path": "字段路径", "value": "新值（remove 可省略，reset 整树可省略 path）", "rule": "命中的规则", "reason": "剧情/规则依据" }',
      '  ],',
      '  "messageFix": { "needed": false, "reason": "无异常或修改原因", "evidence": "原文/规则依据", "confidence": "high|medium|low", "patches": [] },',
      ...(isAuto
        ? ['  "variableSuggestions": [],', '  "messageSuggestions": []']
        : [
          '  "variableSuggestions": [',
          '    { "key": "字段路径", "suggested": "建议值或阻塞说明", "reason": "为何值得考虑/为何阻塞", "evidence": "原文/规则依据", "whyMust": "为何必须确认", "confidence": "high|medium|low", "needsConfirm": true }',
          '  ],',
          '  "messageSuggestions": []',
        ]),
      '}',
      '```'
    ].join('\n');

    const parts = [
      `本次诊断模式：${isAuto ? '自动诊断（严格按开关执行）' : '手动诊本楼（无视开关全轨兜底，暗流零改动）'}；开启轨道：正文/美化诊断=${runMsg ? '开启' : '关闭'}；变量诊断=${runVar ? '开启' : '关闭'}。`
    ];
    const wbBreakdown = {
      mode: settings.wbMode === 'manual_only' ? 'manual_only' : 'smart',
      whitelist: 0,
      constant: 0,
      keyword: 0,
      manual: 0,
      ejsSkipped: 0,
      ejsRendered: 0,
    };
    const tokenStats = { total: 0, floors: 0, card: 0, regex: 0, vars: 0, wb: 0, note: 0, wbBreakdown };
    let ruleAuditTargets = [];
    const pushPart = (cat, text) => {
      parts.push(text);
      const t = estimateTokens(text);
      if (cat && cat in tokenStats && typeof tokenStats[cat] === 'number') tokenStats[cat] += t;
    };

    // 收集最近 ctxFloorCount 层聊天上下文（区分前情与本轮待诊楼层；前情可选去噪，本楼一字不动原样保真）
    const startFloor = Math.max(0, floorIdx - (ctxFloorCount - 1));
    const historyFloors = [];
    const scanTexts = [];
    const shouldCleanHist = settings.cleanHistoryFloors !== false;
    for (let i = startFloor; i < floorIdx; i++) {
      if (!chat[i]) continue;
      const roleLbl = chat[i].is_user ? '玩家' : 'AI';
      const rawMes = String(chat[i].mes || '');
      scanTexts.push(rawMes);
      const mesForCtx = shouldCleanHist ? cleanHistoryFloorForDiag(rawMes) : rawMes;
      historyFloors.push(`[第 ${i} 楼 · ${roleLbl}]\n${mesForCtx}`);
    }
    if (historyFloors.length > 0) {
      pushPart('floors', `=== 历史前情（仅作背景与排版参考，严禁重复结算其中的变量） ===\n${historyFloors.join('\n\n')}`);
    }
    if (aiMsg) {
      const curMes = String(aiMsg.mes || '');
      scanTexts.push(curMes);
      pushPart('floors', `=== 本轮待诊断楼层（第 ${floorIdx} 楼 · AI回复） ===\n${curMes}`);
    }

    if (cardInfo?.available && cardInfo.fields?.description) {
      pushPart('card', `=== 角色卡基础设定参考 ===\n${String(cardInfo.fields.description)}`);
    }

    const localCosmeticProbe = runMsg
      ? probeLocalCosmeticAnomalies(aiMsg?.mes || '', cardInfo)
      : { hasAnomaly: false, baseAnomaly: false, reasons: [], matchedCardRegexes: [] };
    const needCosmeticRegexRef = runMsg && (!isAuto || localCosmeticProbe.hasAnomaly);
    if (needCosmeticRegexRef) {
      if (localCosmeticProbe.hasAnomaly && localCosmeticProbe.reasons.length > 0) {
        pushPart('regex', `=== 本地美化探针告警（仅扫描角色卡局部显示正则，已自动排除暗流区块） ===\n${localCosmeticProbe.reasons.map((r) => `- ${r}`).join('\n')}`);
      }

      if (cardInfo?.available) {
        const localDisplayAll = getCardLocalDisplayRegexes(cardInfo);
        const prioritized = isAuto && localCosmeticProbe.matchedCardRegexes.length > 0
          ? [
              ...localCosmeticProbe.matchedCardRegexes,
              ...localDisplayAll.filter((r) => !localCosmeticProbe.matchedCardRegexes.includes(r)),
            ]
          : (isAuto
              ? localDisplayAll
              : (cardInfo.regexScripts || []).filter((r) => r && !r.disabled && !isSelfWorkshopAssetForDiag(r.scriptName, r.id) && !isUndercurrentRegexForDiag(r)));
        const rxList = prioritized
          .slice(0, 16)
          .map((r) => `- [${r.scriptName || '未命名'}] find: ${r.findRegex} | replace骨架: ${String(r.replaceString || '').slice(0, 500)}`);
        if (rxList.length > 0) {
          pushPart('regex', `=== 角色卡已启用局部${isAuto ? '显示' : ''}正则格式参考（只读，请勿修改正则本身，仅修正文使其匹配） ===\n${rxList.join('\n')}`);
        }
      }

      // v2.7.4 全局正则、预设正则与主预设美化片段仅在手动诊本楼兜底时注入，自动诊断不扫描不注入以控耗时
      if (!isAuto) {
        const extraRxLines = [];
        try {
          const ctxNow = typeof getSTContext === 'function' ? getSTContext() : null;
          const gRx = Array.isArray(ctxNow?.extensionSettings?.regex) ? ctxNow.extensionSettings.regex : [];
          gRx.filter((r) => r && !r.disabled && !isSelfWorkshopAssetForDiag(r.scriptName, r.id) && !isUndercurrentRegexForDiag(r)).slice(0, 14).forEach((r) => {
            extraRxLines.push(`- [全局·${r.scriptName || '未命名'}] find: ${r.findRegex || ''} | replace骨架: ${String(r.replaceString || '').slice(0, 380)}`);
          });
        } catch {}
        try {
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const activePreset = topWin?.TavernHelper?.getPreset?.('in_use');
          const pRx = [
            ...(Array.isArray(activePreset?.extensions?.SPreset?.RegexBinding?.regexes) ? activePreset.extensions.SPreset.RegexBinding.regexes : []),
            ...(Array.isArray(activePreset?.extensions?.regex_scripts) ? activePreset.extensions.regex_scripts : []),
          ];
          pRx.filter((r) => r && !r.disabled && !isSelfWorkshopAssetForDiag(r.scriptName || r.name, r.id) && !isUndercurrentRegexForDiag(r)).slice(0, 12).forEach((r) => {
            extraRxLines.push(`- [预设·${r.scriptName || r.name || '未命名'}] find: ${r.findRegex || ''} | replace骨架: ${String(r.replaceString || '').slice(0, 380)}`);
          });
        } catch {}
        if (extraRxLines.length > 0) {
          pushPart('regex', `=== 全局及当前预设已启用正则格式参考（只读，请勿修改正则本身，仅修正文使其匹配） ===\n${extraRxLines.join('\n')}`);
        }
        // v1.8.16 按标签名精准摘录主预设中的美化格式定义（不塞整套主预设，仅用于美化外壳写坏时对照修壳）
        try {
          const topWinP = typeof getTopWin === 'function' ? getTopWin() : window;
          const activePresetP = topWinP?.TavernHelper?.getPreset?.('in_use');
          const allPrompts = Array.isArray(activePresetP?.prompts) ? activePresetP.prompts : [];
          if (allPrompts.length > 0 && extraRxLines.length > 0) {
            const tagTokens = new Set();
            const rxJoined = extraRxLines.join('\n');
            const xmlMatches = rxJoined.match(/<([a-zA-Z][\w-]{1,24})>/g) || [];
            xmlMatches.forEach((m) => {
              const name = m.slice(1, -1);
              if (!/^(div|span|p|br|details|summary|table|tr|td|style|script|think|UpdateVariable|undercurrent)$/i.test(name)) {
                tagTokens.add(name);
              }
            });
            const zhMatches = rxJoined.match(/场景概览|抉择时刻|剧情选项|行动选项|状态栏|思维链|摘要卡片/g) || [];
            zhMatches.forEach((z) => tagTokens.add(z));
            const tokenList = Array.from(tagTokens).slice(0, 12);
            if (tokenList.length > 0) {
              const specSnippets = [];
              let totalChars = 0;
              for (const pr of allPrompts) {
                if (!pr || pr.marker || pr.enabled === false || typeof pr.content !== 'string') continue;
                const c = pr.content.trim();
                if (!c || c.length < 16) continue;
                const hitTok = tokenList.find((t) => c.includes(t));
                if (!hitTok) continue;
                const idx = c.indexOf(hitTok);
                const start = Math.max(0, idx - 80);
                const snip = c.slice(start, start + 380).trim();
                if (totalChars + snip.length > 1500) break;
                specSnippets.push(`- [${pr.name || pr.identifier || hitTok}]\n${snip}`);
                totalChars += snip.length;
                if (specSnippets.length >= 4) break;
              }
              if (specSnippets.length > 0) {
                pushPart('regex', `=== 当前主预设美化块格式参考（只读，仅在对应美化标签破损时照原格式修补外壳，正常时严禁改写内容） ===\n${specSnippets.join('\n\n')}`);
              }
            }
          }
        } catch {}
      }
    }

    if (runVar) {
      const rawVars = typeof MKW_VariableBridge !== 'undefined' ? MKW_VariableBridge.readVariables(floorIdx) : { chatVars: {}, helperVars: {}, messageVars: {} };
      const pickStat = (o) => (o?.stat_data && typeof o.stat_data === 'object' && Object.keys(o.stat_data).length > 0 ? o.stat_data : null);
      const curFloorStat = pickStat(rawVars.messageVars);
      let prevFloorIdx = -1;
      let prevFloorStat = null;
      if (typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.readMessageVarsAtFloor === 'function' && floorIdx > 0) {
        for (let i = floorIdx - 1; i >= 0; i--) {
          const mv = MKW_VariableBridge.readMessageVarsAtFloor(i);
          const st = pickStat(mv);
          if (st) {
            prevFloorIdx = i;
            prevFloorStat = st;
            break;
          }
        }
      }
      const fallbackStat = curFloorStat || pickStat(rawVars.helperVars) || pickStat(rawVars.chatVars)
        || (rawVars.messageVars && Object.keys(rawVars.messageVars).length > 0 ? rawVars.messageVars : null)
        || (rawVars.helperVars && Object.keys(rawVars.helperVars).length > 0 ? rawVars.helperVars : rawVars.chatVars);

      if (prevFloorStat) {
        pushPart('vars', `=== 剧情发生前的完整变量快照（第 ${prevFloorIdx} 楼基准态 · 继承自上轮 AI 状态，stat_data） ===\n${JSON.stringify(prevFloorStat)}`);
        if (curFloorStat) {
          const diffRes = computeStatDataDiffLines(prevFloorStat, curFloorStat, 80);
          if (diffRes.overflow) {
            pushPart('vars', `=== 本楼（第 ${floorIdx} 楼）当前已写入的变量快照（变动较多，提供完整对照；若有漏改或错改，请以基准态与本楼完整正文为准补全修正） ===\n${JSON.stringify(curFloorStat)}`);
          } else if (diffRes.lines.length > 0) {
            pushPart('vars', `=== 本楼（第 ${floorIdx} 楼）相对基准态的变量差异 Diff（共 ${diffRes.lines.length} 项；若有漏改或错改，请以基准态与本楼完整正文为准补全修正） ===\n${diffRes.lines.join('\n')}`);
          }
        }
      } else {
        pushPart('vars', `=== 剧情发生前的完整变量快照（基准态，stat_data） ===\n${JSON.stringify(fallbackStat || {})}`);
      }

      // 2.8.01：本楼变量更新块本地探针（兼容 <UpdateVariable>、自定义 <update> 与裸 <JSONPatch>）
      try {
        const upProbe = probeFloorVariableUpdateBlock(aiMsg?.mes || '');
        const hasDiff = Boolean(prevFloorStat && curFloorStat && computeStatDataDiffLines(prevFloorStat, curFloorStat, 5).lines.length > 0);
        const probeDesc = upProbe.hasOpenOnlyUpdate
          ? '本楼正文出现未闭合 <UpdateVariable> 标签（疑似输出截断或标签损坏），请结合完整正文补全变量更新。'
          : (upProbe.hasAny
              ? (hasDiff
                  ? `本楼正文含变量更新块（${[upProbe.hasUpdateVar && '<UpdateVariable>', upProbe.hasCustomUpdate && '自定义更新标签', upProbe.hasJsonPatch && '<JSONPatch>'].filter(Boolean).join(' / ')}）且 stat_data 已有变动，请对照基准态与正文核查有无漏改或错改。`
                  : `本楼正文含变量更新块（${[upProbe.hasUpdateVar && '<UpdateVariable>', upProbe.hasCustomUpdate && '自定义更新标签', upProbe.hasJsonPatch && '<JSONPatch>'].filter(Boolean).join(' / ')}），但 stat_data 相对上楼无变动（疑似引擎未触发或语法未生效），请按规则完整结算。`)
              : (hasDiff
                  ? '本楼正文未见显式更新块，但 stat_data 相对上楼已有变动（可能由脚本更新），请核查是否有遗漏规则。'
                  : '本楼正文未包含变量更新块，且 stat_data 尚未变动，请由质检按规则完整结算本轮变化。'));
        pushPart('vars', `=== 本楼变量更新块状态探针 ===\n${probeDesc}`);
      } catch {}

      // 2.8.01：联动变量修改器锁定字段，防止自动诊断覆盖玩家手动锁定的数值
      const lockedVarPaths = getVarEditorLockedPaths();
      if (lockedVarPaths.length > 0) {
        pushPart('note', `=== 变量修改器已锁定字段（禁止修改） ===\n${lockedVarPaths.join('、')}\n以上字段（及其子字段）已被玩家在「变量修改」中手动锁定，严禁为其生成任何 variableOps 或补丁。`);
      }

      if (skipKeys.length > 0) {
        parts.push(`=== 卡内脚本刚改过的字段（请跳过不要覆盖） ===\n${skipKeys.join(', ')}`);
      }

      // 规则包补齐：角色卡内与变量系统相关的脚本/正则也作为只读规则参考完整带入。
      try {
        const VAR_REF_SIG = /\bstat_data\b|<UpdateVariable>|UpdateVariable|insertOrAssignVariables|replaceVariables|getVariables|registerMvuSchema|z\.object|变量更新|变量规则|变量结构|初始变量|getvar|setvar|incvar|decvar/i;
        const varScripts = (Array.isArray(cardInfo?.helperScripts) ? cardInfo.helperScripts : [])
          .filter((s) => s && VAR_REF_SIG.test(String(s.name || '') + '\n' + String(s.content || '')));
        if (varScripts.length > 0) {
          pushPart('vars', `=== 角色卡变量脚本与变量结构参考（只读，必须按其中的 schema/初始值/更新规则执行） ===\n${varScripts.map((s) => `[${s.name || s.id || '未命名脚本'}]\n${String(s.content || '')}`).join('\n\n')}`);
        }
        const varRx = (Array.isArray(cardInfo?.regexScripts) ? cardInfo.regexScripts : [])
          .filter((r) => r && VAR_REF_SIG.test(String(r.scriptName || '') + '\n' + String(r.findRegex || '') + '\n' + String(r.replaceString || '')));
        if (varRx.length > 0) {
          pushPart('vars', `=== 角色卡变量正则/状态栏规则参考（只读，已自动剥离纯前端CSS/SVG样式噪音，保留全部字段名与规则） ===\n${varRx.map((r) => `[${r.scriptName || r.id || '未命名正则'}] find=${String(r.findRegex || '')}\nreplace=${stripUiBoilerplateForDiag(r.replaceString || '')}`).join('\n\n')}`);
        }
      } catch {}
    }

    // 世界书：支持「smart（智能三层漏斗 + 手选追加）」与「manual_only（仅手选条目，无视酒馆禁用）」双模式，并对普通条目可选 EJS 预渲染
    const wbMode = settings.wbMode === 'manual_only' ? 'manual_only' : 'smart';
    const shouldRenderEjs = settings.renderEjsInDiag !== false;
    const wbMap = getSelectedWbMap();
    const manualBooks = Object.keys(wbMap).filter((k) => Array.isArray(wbMap[k]) && wbMap[k].length > 0);
    const manualKeySet = new Set();
    const manualRuleCandidates = [];
    const pickedTexts = [];
    if (manualBooks.length > 0) {
      for (const bName of manualBooks) {
        const uids = new Set(wbMap[bName].map(String));
        try {
          const entries = await loadDiagWorldbookEntries(bName);
          for (const e of entries) {
            if (uids.has(String(e.uid))) {
              manualKeySet.add(`${bName}::${String(e.uid)}`);
              const isManualRule = isTrueVariableRuleEntry(e);
              if (isManualRule) manualRuleCandidates.push(e);
              let textOut = String(e.content || '');
              if (shouldRenderEjs && !isManualRule && textOut.indexOf('<%') !== -1) {
                const ejsRes = await tryRenderDiagWbEntryEjs(textOut);
                if (ejsRes.skippedEmpty) { wbBreakdown.ejsSkipped++; continue; }
                if (ejsRes.rendered) wbBreakdown.ejsRendered++;
                textOut = ejsRes.text;
              }
              wbBreakdown.manual++;
              pickedTexts.push(`[${bName} · ${e.comment}${e.disable ? ' · 已禁用/未生效' : ''}]\n${textOut}`);
            }
          }
        } catch {}
      }
      if (pickedTexts.length > 0) {
        pushPart('wb', `=== 玩家手动勾选的世界书参考（共 ${pickedTexts.length} 条） ===\n${pickedTexts.join('\n\n')}`);
      }
    }
    if (runVar || runMsg) {
      const autoPicked = wbMode === 'manual_only' ? [] : await autoPickWorldbookEntries(scanTexts.join('\n'));
      const autoFiltered = autoPicked.filter((x) => !manualKeySet.has(`${x.book}::${String(x.entry.uid)}`));
      const autoBlocks = [];
      for (const x of autoFiltered) {
        let textOut = String(x.entry?.content || '');
        if (shouldRenderEjs && x.layer !== '规则白名单' && textOut.indexOf('<%') !== -1) {
          const ejsRes = await tryRenderDiagWbEntryEjs(textOut);
          if (ejsRes.skippedEmpty) { wbBreakdown.ejsSkipped++; continue; }
          if (ejsRes.rendered) wbBreakdown.ejsRendered++;
          textOut = ejsRes.text;
        }
        if (x.layer === '规则白名单') wbBreakdown.whitelist++;
        else if (x.layer === '核心蓝灯') wbBreakdown.constant++;
        else wbBreakdown.keyword++;
        const layerLabel = (x.layer === '规则白名单' && x.entry && x.entry.comment && isNonSettlementAuditEntry(x.entry.comment, x.entry.content))
          ? '规则白名单·只读参考（不入必审）'
          : x.layer;
        autoBlocks.push(`[${layerLabel} · ${x.book} · ${x.entry.comment}${x.entry.disable ? ' · 已禁用/未生效' : ''}]\n${textOut}`);
      }
      if (autoBlocks.length > 0) {
        pushPart('wb', `=== 自动精准筛选的世界书规则与本轮命中设定（共 ${autoBlocks.length} 条） ===\n${autoBlocks.join('\n\n')}`);
      }
      if (runVar) {
        const auditSourceEntries = wbMode === 'manual_only'
          ? manualRuleCandidates
          : [
              ...autoPicked.filter((x) => x && x.layer === '规则白名单' && x.entry).map((x) => x.entry),
              ...manualRuleCandidates,
            ];
        ruleAuditTargets = Array.from(new Set(auditSourceEntries
          .filter((e) => e && e.comment && !isNonSettlementAuditEntry(e.comment, e.content))
          .map((e) => String(e.comment).trim())
          .filter(Boolean)));
        if (ruleAuditTargets.length > 0) {
          pushPart('wb', `=== 规则审计必含条目（ruleAudit 的 rule 必须逐个包含以下条目名，可附带字段/子规则名） ===\n${ruleAuditTargets.map((n) => '- ' + n).join('\n')}\n（仅以上条目为必审；其他世界书/思维链参考条目可按需引用，不强制写入 ruleAudit）`);
        }
      }
    }

    const confirmedFixList = getConfirmedFixesForFloor(floorIdx);
    if (confirmedFixList.length > 0) {
      const confirmedLines = confirmedFixList.slice(-MAX_CONFIRMED_ENTRIES_PER_FLOOR).map((x) => {
        const trackLbl = x.track === 'message' ? '正文/美化' : '变量';
        const keys = Array.isArray(x.keys) && x.keys.length > 0 ? ` · keys: ${x.keys.slice(0, 10).join('、')}` : '';
        const sum = String(x.summary || '').trim();
        return `- [已确认/已应用·${trackLbl}]${keys}${sum ? ` · 摘要：${sum}` : ''}`;
      });
      pushPart('note', `=== 本楼已确认/已应用修正清单（第 ${floorIdx} 楼，历史复核记录） ===\n${confirmedLines.join('\n')}\n【复核约束】以上条目已由玩家确认或已实际应用。没有新的原文证据或规则依据时不得重复提出：不得再写入补丁，也不得再列为待确认建议；没有发现新的明确错误时，复核通过是合法结果。`);
    }

    const pinNote = getCardPinNote();
    if (pinNote) pushPart('note', `=== 玩家本卡固定备注（长期有效，必须遵守） ===\n${pinNote}`);
    if (userPrompt) parts.push(`=== 玩家本次附加指令（优先级最高） ===\n${userPrompt}`);
    try {
      if (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.getDiagContextSummary === 'function') {
        const ucDiagHint = MKW_Undercurrent.getDiagContextSummary(floorIdx);
        if (ucDiagHint) pushPart('note', `=== 暗流群像只读说明（防误报） ===\n${ucDiagHint}`);
      }
    } catch {}
    parts.push(isAuto
      ? '【自动诊断极速输出协议】简明扼要说明已执行与阻塞项，回复最末尾必须附带合法 ```json 代码块（含 summary、ruleAudit、variableOps、messageFix、variableSuggestions: []、messageSuggestions: []）。禁止在自动诊断中撰写或输出待确认建议，variableSuggestions 与 messageSuggestions 必须为空数组 []；只输出可直接执行的确定性 variableOps 与技术性 messageFix.patches。'
      : '【输出协议硬要求】回复最末尾必须附带一个合法 ```json 代码块（含 summary、ruleAudit、variableOps、messageFix、variableSuggestions、messageSuggestions）。规则包中的每条规则都要在 ruleAudit 中给出 applied/not_triggered/blocked；规则驱动的更新写入 variableOps，不得以无异常/低置信/需要推算为由放到建议区。只有正文/美化技术性损坏才写入 messageFix.patches。只有规则未要求的可选项或确实缺少依据的字段才放入 variableSuggestions/messageSuggestions；没有规则触发时 variableOps 可为空，但仍要保证本轮状态栏。');
    tokenStats.total = tokenStats.floors + tokenStats.card + tokenStats.regex + tokenStats.vars + tokenStats.wb + tokenStats.note;
    return { runMsg, runVar, systemPrompt, promptText: parts.join('\n\n'), tokenStats, ruleAuditTargets };
  }

  async function estimateReadableContextTokens(targetFloor = -1) {
    try {
      const floor = findTargetAiFloor(targetFloor);
      const previewIsAuto = Boolean(settings.masterEnabled && settings.autoTrigger);
      const res = await collectDiagContext(floor >= 0 ? floor : 0, '', [], previewIsAuto);
      return res?.tokenStats || { total: 0, floors: 0, card: 0, regex: 0, vars: 0, wb: 0, note: 0 };
    } catch {
      return { total: 0, floors: 0, card: 0, regex: 0, vars: 0, wb: 0, note: 0 };
    }
  }

  function syncChatMessageAndSwipe(msgObj, nextMes) {
    if (!msgObj || typeof msgObj !== 'object') return '';
    const str = String(nextMes ?? '');
    msgObj.mes = str;
    if (Array.isArray(msgObj.swipes)) {
      const sw = Number(msgObj.swipe_id);
      if (Number.isInteger(sw) && sw >= 0 && sw < msgObj.swipes.length) {
        msgObj.swipes[sw] = str;
      } else if (msgObj.swipes.length === 1) {
        msgObj.swipes[0] = str;
      }
    }
    return str;
  }

  function applyMessageFix(msgId, { protectUndercurrent = true } = {}) {
    const item = history.find((m) => m.id === msgId);
    if (!item || !item.diagResult?.messageFix?.needed || item.msgApplied) return { ok: false, reason: '无需应用或已应用' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const floor = findTargetAiFloor(item.targetFloor);
    if (floor < 0 || !ctx?.chat?.[floor]) return { ok: false, reason: '未找到目标楼层' };

    const origMes = String(ctx.chat[floor].mes || '');
    const origUcFp = getUndercurrentFingerprint(origMes);
    let nextMes = origMes;
    let hitCount = 0;
    let blockedUcCount = 0;
    const missedPatches = [];
    for (const p of (Array.isArray(item.diagResult.messageFix.patches) ? item.diagResult.messageFix.patches : [])) {
      if (p && typeof p.find === 'string' && p.find && nextMes.includes(p.find)) {
        // v2.7.4 暗流零改动硬拦截（自动与手动均强制生效，禁止任何暗流标签/内部文本/回执注释改动）
        if (isPatchTouchingUndercurrent(nextMes, p)) {
          blockedUcCount += 1;
          missedPatches.push({ find: String(p.find).slice(0, 120), replace: '[已拦截：质检严禁改动暗流区块或回执注释]' });
          continue;
        }
        nextMes = nextMes.replace(p.find, () => p.replace);
        hitCount += 1;
      } else {
        missedPatches.push({ find: String(p?.find || '').slice(0, 120), replace: String(p?.replace || '').slice(0, 120) });
      }
    }
    if (hitCount === 0) {
      item.msgMissedPatches = missedPatches;
      const failReason = blockedUcCount > 0
        ? '已拦截：补丁试图改动暗流区块或回执注释，已拒绝写入'
        : '原片段在楼层正文中未匹配，无法替换';
      return { ok: false, reason: failReason, missedPatches, blockedUndercurrent: blockedUcCount > 0 };
    }
    // 防线 4：写回前暗流字节级完整性校验，若任何暗流区块/注释发生变化则强制中止写入
    const nextUcFp = getUndercurrentFingerprint(nextMes);
    if (!isUndercurrentFingerprintEqual(origUcFp, nextUcFp)) {
      item.msgMissedPatches = missedPatches;
      return { ok: false, reason: '已拦截：正文补丁会改动暗流区块，已强制中止写入', missedPatches, blockedUndercurrent: true };
    }

    selfFixKey = getFloorDedupeKey(typeof getSTContext === 'function' ? getSTContext() : null, floor);
    selfFixUntil = Date.now() + 1500;
    syncChatMessageAndSwipe(ctx.chat[floor], nextMes);
    refreshHostFloorUi(floor, { save: true, onlyIfNotOpen: false, mesModified: true });

    item.msgApplied = true;
    item.msgMissedPatches = missedPatches;
    item.msgSnap = {
      floor,
      origMes,
      nextMes,
      delta: buildVariableWriteBackDelta(origMes, nextMes),
    };
    try {
      const patchSnips = (Array.isArray(item.diagResult?.messageFix?.patches) ? item.diagResult.messageFix.patches : [])
        .slice(0, 4)
        .map((p) => `${String(p?.find || '').slice(0, 42)} → ${String(p?.replace || '').slice(0, 42)}`)
        .join(' ; ');
      recordConfirmedFix({
        floor,
        msgId: item.id,
        track: 'message',
        keys: ['messageFix.patches'],
        summary: `正文修正 ${hitCount} 处${patchSnips ? `：${patchSnips}` : ''}`,
      });
    } catch {}
    persistSession();
    onUpdateCb?.();
    return { ok: true, hitCount, missedPatches };
  }

  function rollbackMessageFix(msgId) {
    const item = history.find((m) => m.id === msgId);
    if (!item || !item.msgApplied || !item.msgSnap) return { ok: false, reason: '暂无可撤回的正文快照' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const { floor, origMes, nextMes, delta } = item.msgSnap;
    if (!ctx?.chat?.[floor]) return { ok: false, reason: '目标楼层不存在' };

    const curMes = String(ctx.chat[floor].mes || '');
    let restoredMes = curMes;
    let mode = 'full';
    if (nextMes && curMes === nextMes) {
      restoredMes = String(origMes ?? curMes);
      mode = 'full';
    } else if (delta) {
      restoredMes = reverseVariableWriteBackDelta(curMes, delta);
      mode = restoredMes !== curMes ? 'delta' : 'conflict';
    } else if (!nextMes) {
      restoredMes = String(origMes ?? curMes);
      mode = 'legacy_full';
    } else {
      mode = 'conflict';
    }
    if (restoredMes === curMes && mode === 'conflict') {
      return { ok: false, conflict: true, reason: '楼层正文在应用后已被修改，无法无冲突撤回' };
    }

    selfFixKey = getFloorDedupeKey(typeof getSTContext === 'function' ? getSTContext() : null, floor);
    selfFixUntil = Date.now() + 1500;
    syncChatMessageAndSwipe(ctx.chat[floor], restoredMes);
    refreshHostFloorUi(floor, { save: true, onlyIfNotOpen: false, mesModified: true });

    item.msgApplied = false;
    item.msgSnap = null;
    try { removeConfirmedFixesForMsg(item.id, floor, 'message'); } catch {}
    persistSession();
    onUpdateCb?.();
    return { ok: true, mode };
  }

  function isMvuPlaceholderCard(ctx, profile) {
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    if (topWin?.Mvu) return true;
    if (profile?.kind === 'mvu') return true;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    for (let i = chat.length - 1; i >= Math.max(0, chat.length - 12); i--) {
      if (String(chat[i]?.mes || '').includes('<StatusPlaceHolderImpl/>')) return true;
    }
    return false;
  }

  function ensureMvuStatusPlaceholder(mes) {
    // v1.8.20 对齐 MVU 官方 update_variables.ts:1724-1732：清理残留 <status_current_variable> 并补齐 <StatusPlaceHolderImpl/> 状态栏占位符
    let out = String(mes || '');
    if (out.includes('<status_current_variable>')) {
      out = out.replace(/<status_current_variable>[\s\S]*?<\/status_current_variable>/gi, '');
    }
    if (!out.includes('<StatusPlaceHolderImpl/>')) {
      out = `${out.trimEnd()}\n\n<StatusPlaceHolderImpl/>`;
    }
    return out;
  }

  // v2.4.5：状态栏是变量卡正文的一部分；每轮新正文/诊断都应先保证占位与渲染，不依赖变量补丁或 autoApply。
  function ensureStatusBarForFloor(floor, { save = true, force = false } = {}) {
    const targetFloor = findTargetAiFloor(floor);
    if (targetFloor < 0) return { ok: false, skipped: true, reason: '没有可用的 AI 楼层' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const mesObj = ctx?.chat?.[targetFloor];
    if (!mesObj) return { ok: false, skipped: true, reason: '目标楼层不存在' };
    const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
      ? MKW_VariableBridge.detectCardVariableProfile()
      : { isVariableCard: false, kind: 'text_card' };
    if (!isMvuPlaceholderCard(ctx, profile)) return { ok: false, skipped: true, reason: '非 MVU 变量卡' };
    const before = String(mesObj.mes || '');
    const nextMes = ensureMvuStatusPlaceholder(before);
    const mesChanged = nextMes !== before;
    if (mesChanged) syncChatMessageAndSwipe(mesObj, nextMes);
    let hadFloorStatBefore = false;
    try {
      const pre = typeof MKW_VariableBridge.peekVariables === 'function' ? MKW_VariableBridge.peekVariables(targetFloor) : null;
      hadFloorStatBefore = Boolean(pre?.messageVars?.stat_data && typeof pre.messageVars.stat_data === 'object' && Object.keys(pre.messageVars.stat_data).length > 0);
    } catch {}
    let inherited = false;
    try {
      if (typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.ensureFloorStatData === 'function') {
        inherited = Boolean(MKW_VariableBridge.ensureFloorStatData(targetFloor));
      }
    } catch {}
    const inheritedNow = inherited && !hadFloorStatBefore;
    refreshHostFloorUi(targetFloor, {
      save: Boolean(save && (mesChanged || inheritedNow)),
      onlyIfNotOpen: !mesChanged && !inheritedNow && !force,
      mesModified: mesChanged,
    });
    return { ok: true, changed: mesChanged, inherited: inheritedNow, floor: targetFloor };
  }

  function upsertUpdateVariableInText(mes, patchObj) {
    // v1.8.17 恢复标准 {} JSON 写回格式（且先规范化 / 与 . 路径，绝不再私自改成 _.set）
    const cleanPatch = normalizeVariablePatchInput(patchObj);
    const block = `<UpdateVariable>\n${JSON.stringify(cleanPatch, null, 2)}\n</UpdateVariable>`;
    const re = /<UpdateVariable>[\s\S]*?<\/UpdateVariable>/i;
    if (re.test(mes)) return mes.replace(re, block);
    // 若正文末尾已有 <StatusPlaceHolderImpl/>，把 <UpdateVariable> 插在占位符之前，保持 MVU 官方顺序
    if (mes.includes('<StatusPlaceHolderImpl/>')) {
      return mes.replace('<StatusPlaceHolderImpl/>', `${block}\n\n<StatusPlaceHolderImpl/>`);
    }
    return `${mes.trimEnd()}\n\n${block}`;
  }

  // v2.4.5：规则操作用标准 JSON Patch 写回，能表达 remove / replace / reset（delete 不再依赖深度合并）。
  function upsertUpdateVariableJsonPatchInText(mes, ops, baseStat, initialStat) {
    const escPtr = (seg) => String(seg).replace(/~/g, '~0').replace(/\//g, '~1');
    const list = [];
    for (const item of (Array.isArray(ops) ? ops : [])) {
      const segs = Array.isArray(item.segs) ? item.segs : splitVariablePath(item.path);
      if (item.op === 'reset' && segs.length === 0) {
        const base = (baseStat && typeof baseStat === 'object' && !Array.isArray(baseStat)) ? baseStat : {};
        const init = (initialStat && typeof initialStat === 'object' && !Array.isArray(initialStat)) ? initialStat : {};
        for (const k of Object.keys(base)) list.push({ op: 'remove', path: '/' + escPtr(k) });
        for (const k of Object.keys(init)) list.push({ op: 'insert', path: '/' + escPtr(k), value: sanitizePatchValue(init[k]) });
        continue;
      }
      const path = segs.length ? '/' + segs.map(escPtr).join('/') : '/';
      if (item.op === 'remove') {
        list.push({ op: 'remove', path });
      } else if (item.op === 'delta') {
        list.push({ op: 'delta', path, value: item.value });
      } else if (item.op === 'reset') {
        const initInfo = getVariablePathInfo(initialStat || {}, segs);
        if (initInfo.exists) {
          list.push({ op: 'replace', path, value: sanitizePatchValue(initInfo.value) });
        } else {
          list.push({ op: 'remove', path });
        }
      } else {
        const existed = baseStat ? getVariablePathInfo(baseStat, segs).exists : true;
        list.push({ op: existed ? 'replace' : 'insert', path, value: sanitizePatchValue(item.value) });
      }
    }
    const block = `<UpdateVariable>\n<JSONPatch>\n${JSON.stringify(list, null, 2)}\n</JSONPatch>\n</UpdateVariable>`;
    const re = /<UpdateVariable>[\s\S]*?<\/UpdateVariable>/i;
    if (re.test(mes)) return mes.replace(re, block);
    if (mes.includes('<StatusPlaceHolderImpl/>')) {
      return mes.replace('<StatusPlaceHolderImpl/>', `${block}\n\n<StatusPlaceHolderImpl/>`);
    }
    return `${mes.trimEnd()}\n\n${block}`;
  }

  function buildVariableWriteBackDelta(before, after) {
    const a = String(before || '');
    const b = String(after || '');
    if (a === b) return null;
    let s = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let ea = a.length;
    let eb = b.length;
    while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
    return {
      start: s,
      beforeSeg: a.slice(s, ea),
      afterSeg: b.slice(s, eb),
      prefixTail: a.slice(Math.max(0, s - 64), s),
      suffixHead: b.slice(eb, eb + 64),
    };
  }

  function reverseVariableWriteBackDelta(curMes, delta) {
    if (!delta || !delta.afterSeg) return String(curMes || '');
    const cur = String(curMes || '');
    let from = 0;
    while (true) {
      const idx = cur.indexOf(delta.afterSeg, from);
      if (idx < 0) return cur;
      const pre = delta.prefixTail ? cur.slice(Math.max(0, idx - delta.prefixTail.length), idx) : '';
      const post = delta.suffixHead ? cur.slice(idx + delta.afterSeg.length, idx + delta.afterSeg.length + delta.suffixHead.length) : '';
      const preOk = !delta.prefixTail || pre === delta.prefixTail;
      const postOk = !delta.suffixHead || post === delta.suffixHead;
      if (preOk && postOk) {
        return cur.slice(0, idx) + delta.beforeSeg + cur.slice(idx + delta.afterSeg.length);
      }
      from = idx + 1;
    }
  }

  function countDeepKeys(obj, limit = 400) {
    if (!obj || typeof obj !== 'object') return 0;
    let count = 0;
    const stack = [obj];
    while (stack.length > 0 && count < limit) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (Array.isArray(cur)) { count += cur.length; continue; }
      for (const v of Object.values(cur)) {
        count++;
        if (count >= limit) break;
        if (v && typeof v === 'object') stack.push(v);
      }
    }
    return count;
  }

  function resolveCompleteBaseStat(targetFloor, raw) {
    const isGoodStat = (o) => Boolean(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0);
    const curMsgStat = raw?.messageVars?.stat_data;
    const helperStat = raw?.helperVars?.stat_data;
    const chatStat = raw?.chatVars?.stat_data;
    let best = isGoodStat(curMsgStat) ? curMsgStat : null;
    let bestScore = best ? countDeepKeys(best) : 0;

    // v1.8.17 按深层键总数比较，防止「1个顶层键的残缺 stat_data」漏过回溯检查
    let richPool = null;
    let richScore = bestScore;
    for (const cand of [helperStat, chatStat]) {
      if (isGoodStat(cand)) {
        const sc = countDeepKeys(cand);
        if (sc > richScore) { richPool = cand; richScore = sc; }
      }
    }
    if (typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.peekVariables === 'function' && targetFloor > 0) {
      for (let i = targetFloor - 1; i >= Math.max(0, targetFloor - 15); i--) {
        const prev = MKW_VariableBridge.peekVariables(i);
        const ps = prev?.messageVars?.stat_data;
        if (isGoodStat(ps)) {
          const sc = countDeepKeys(ps);
          if (sc > richScore) { richPool = ps; richScore = sc; }
          if (sc >= 30) break;
        }
      }
    }
    if (richPool) {
      best = best ? deepMergeObj(richPool, best) : richPool;
    }
    return best;
  }

  // v2.4.5：规则驱动的 variableOps 以「上一份有效 stat_data」为基准，避免把本楼已写入的临时值再次叠加。
  function resolveOpsBaselineStat(targetFloor, raw) {
    const isGoodStat = (o) => Boolean(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0);
    if (typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.readMessageVarsAtFloor === 'function' && targetFloor > 0) {
      for (let i = targetFloor - 1; i >= 0; i--) {
        const prev = MKW_VariableBridge.readMessageVarsAtFloor(i);
        const st = prev?.stat_data;
        if (isGoodStat(st)) return safeCloneFrom(st);
      }
    }
    const cur = raw?.messageVars?.stat_data;
    if (isGoodStat(cur)) return safeCloneFrom(cur);
    const helper = raw?.helperVars?.stat_data;
    if (isGoodStat(helper)) return safeCloneFrom(helper);
    const chat = raw?.chatVars?.stat_data;
    if (isGoodStat(chat)) return safeCloneFrom(chat);
    if (typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.resolveInitialStatData === 'function') {
      const init = MKW_VariableBridge.resolveInitialStatData(targetFloor);
      if (isGoodStat(init)) return safeCloneFrom(init);
    }
    return null;
  }

  function resolveMvuSiblingSkeleton(targetFloor, raw) {
    // v1.8.18 补齐 MVU 楼层同级骨架（initialized_lorebooks / display_data / delta_data / schema），防止只写 stat_data 缺骨架导致状态栏无法渲染
    const MVU_KEYS = ['initialized_lorebooks', 'display_data', 'delta_data', 'schema'];
    const curMv = (raw?.messageVars && typeof raw.messageVars === 'object') ? raw.messageVars : {};
    const out = {};
    const hasKey = (obj, k) => Boolean(obj && typeof obj === 'object' && obj[k] !== undefined && obj[k] !== null);
    const needKeys = () => MVU_KEYS.filter((k) => !hasKey(curMv, k) && !hasKey(out, k));

    const trySource = (src) => {
      if (!src || typeof src !== 'object') return;
      for (const k of MVU_KEYS) {
        if (!hasKey(curMv, k) && !hasKey(out, k) && hasKey(src, k)) {
          out[k] = src[k];
        }
      }
    };

    trySource(raw?.helperVars);
    trySource(raw?.chatVars);
    if (needKeys().length > 0 && typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.peekVariables === 'function' && targetFloor > 0) {
      for (let i = targetFloor - 1; i >= Math.max(0, targetFloor - 15) && needKeys().length > 0; i--) {
        const prev = MKW_VariableBridge.peekVariables(i);
        trySource(prev?.messageVars);
      }
    }
    return out;
  }

  function applyVariableFix(msgId, { isAuto = false } = {}) {
    const item = history.find((m) => m.id === msgId);
    if (!item || !item.diagResult?.variableFix?.needed || item.varApplied) return { ok: false, reason: '无需应用或已应用' };
    if (typeof MKW_VariableBridge === 'undefined') return { ok: false, reason: '变量桥梁未就绪' };

    const targetFloor = findTargetAiFloor(item.targetFloor);
    const raw = typeof MKW_VariableBridge.peekVariables === 'function'
      ? MKW_VariableBridge.peekVariables(targetFloor)
      : MKW_VariableBridge.readVariables(targetFloor);
    const hadFloorStatBefore = Boolean(raw?.messageVars?.stat_data && typeof raw.messageVars.stat_data === 'object' && Object.keys(raw.messageVars.stat_data).length > 0);
    const siblingSkeleton = resolveMvuSiblingSkeleton(targetFloor, raw);
    const profile = typeof MKW_VariableBridge.detectCardVariableProfile === 'function'
      ? MKW_VariableBridge.detectCardVariableProfile()
      : { isVariableCard: false };
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const vf = item.diagResult.variableFix || {};
    if (Array.isArray(vf.opErrors) && vf.opErrors.length > 0) {
      return { ok: false, reason: '变量操作存在非法项，已中止：' + String(vf.opErrors[0] || '') };
    }
    const lockedPathsNow = getVarEditorLockedPaths();
    const skippedLockedPaths = [];
    const rawOps = Array.isArray(vf.ops) ? vf.ops : [];
    const opNorm = normalizeVariableOpList(rawOps);
    const ops = lockedPathsNow.length > 0
      ? opNorm.ops.filter((opItem) => {
          if (opItem && opItem.path && isPathLockedByVarEditor(opItem.path, lockedPathsNow)) {
            skippedLockedPaths.push(String(opItem.path));
            return false;
          }
          return true;
        })
      : opNorm.ops;
    if (opNorm.ops.length > 0 && ops.length === 0 && skippedLockedPaths.length > 0) {
      return { ok: false, reason: `待改字段均已被变量修改器锁定，已保护跳过：${skippedLockedPaths.slice(0, 6).join('、')}` };
    }
    const opsMode = ops.length > 0;
    const baseDisplay = (raw?.messageVars?.display_data && typeof raw.messageVars.display_data === 'object' && !Array.isArray(raw.messageVars.display_data))
      ? raw.messageVars.display_data
      : ((siblingSkeleton.display_data && typeof siblingSkeleton.display_data === 'object' && !Array.isArray(siblingSkeleton.display_data)) ? siblingSkeleton.display_data : null);
    let patchArg = null;
    let effectivePatch = {};
    let appliedKeys = [];
    let opsBaseline = null;
    let opsInitialStat = null;

    if (opsMode) {
      opsBaseline = resolveOpsBaselineStat(targetFloor, raw);
      if (!opsBaseline) return { ok: false, reason: '无法取得上一份有效变量状态，已中止规则更新' };
      if (typeof MKW_VariableBridge.resolveInitialStatData === 'function') {
        try { opsInitialStat = MKW_VariableBridge.resolveInitialStatData(targetFloor); } catch { opsInitialStat = null; }
      }
      const opsResult = applyVariableOpsToStat(opsBaseline, ops, opsInitialStat);
      if (!opsResult.ok) return { ok: false, reason: opsResult.reason || '变量操作校验失败，未写入' };
      patchArg = { ...siblingSkeleton, stat_data: opsResult.finalStat };
      if (baseDisplay) patchArg.display_data = safeCloneFrom(opsResult.finalStat);
      effectivePatch = opsResult.finalStat;
      appliedKeys = opsResult.appliedPaths;
    } else {
      let baseStat = resolveCompleteBaseStat(targetFloor, raw);
      if (!baseStat && typeof MKW_VariableBridge.resolveInitialStatData === 'function') {
        baseStat = MKW_VariableBridge.resolveInitialStatData(targetFloor);
      }
      let normalizedPatch = sanitizePatchValue(normalizeVariablePatchInput(vf.patch));
      if (normalizedPatch && lockedPathsNow.length > 0) {
        normalizedPatch = filterLockedKeysFromPatchObj(normalizedPatch, lockedPathsNow, [], skippedLockedPaths);
        if (!normalizedPatch || Object.keys(normalizedPatch).length === 0) {
          return { ok: false, reason: `待改字段均已被变量修改器锁定，已保护跳过：${skippedLockedPaths.slice(0, 6).join('、')}` };
        }
      }
      if (!normalizedPatch || Object.keys(normalizedPatch).length === 0) {
        return { ok: false, reason: '变量补丁为空或仅包含非法保留键' };
      }
      const hasNestedObj = Object.values(normalizedPatch || {}).some((v) => v && typeof v === 'object' && !Array.isArray(v));
      const shouldWrapStatData = Boolean(baseStat || profile.kind === 'mvu' || topWin?.Mvu || (profile.isVariableCard && hasNestedObj));
      // v2.4.0 / v2.5.53：stat_data.* / 多层 {stat_data:{...}} 进入 MVU 时循环解包（最多3层），并拒绝非对象 stat_data
      let effectiveLegacyPatch = normalizedPatch;
      if (shouldWrapStatData && Object.prototype.hasOwnProperty.call(effectiveLegacyPatch, 'stat_data')) {
        for (let unwrapDepth = 0; unwrapDepth < 3; unwrapDepth++) {
          if (!Object.prototype.hasOwnProperty.call(effectiveLegacyPatch, 'stat_data')) break;
          const sdVal = effectiveLegacyPatch.stat_data;
          if (!sdVal || typeof sdVal !== 'object' || Array.isArray(sdVal)) {
            return { ok: false, reason: '变量补丁中的 stat_data 必须为普通对象' };
          }
          const { stat_data: wrappedStat, ...restPatch } = effectiveLegacyPatch;
          effectiveLegacyPatch = { ...restPatch, ...wrappedStat };
        }
        if (Object.prototype.hasOwnProperty.call(effectiveLegacyPatch, 'stat_data')) {
          const tailSd = effectiveLegacyPatch.stat_data;
          if (!tailSd || typeof tailSd !== 'object' || Array.isArray(tailSd)) {
            return { ok: false, reason: '变量补丁中的 stat_data 必须为普通对象' };
          }
        }
      }
      patchArg = shouldWrapStatData
        ? { ...siblingSkeleton, stat_data: baseStat ? deepMergeObj(baseStat, effectiveLegacyPatch) : effectiveLegacyPatch }
        : normalizedPatch;
      if (shouldWrapStatData && baseDisplay) {
        patchArg.display_data = deepMergeObj(baseDisplay, effectiveLegacyPatch);
      }
      effectivePatch = effectiveLegacyPatch;
      appliedKeys = collectPatchKeyPaths(effectivePatch);
    }

    // v1.8.21 严格按楼层隔离写入：对齐 MVU 默认（更新到聊天变量=false），仅写入目标楼层 message 变量且不向历史已渲染楼层广播全局事件，根治历史状态栏全变一样
    const writeOpts = {
      createSnapshot: true,
      floor: targetFloor,
      skipMessageUpdated: true,
      writeChatVars: targetFloor < 0,
      skipGlobalBroadcast: targetFloor >= 0,
    };
    if (opsMode) writeOpts.replaceStatData = true;
    const res = MKW_VariableBridge.patchVariables(patchArg, writeOpts);
    if (!res.ok) return res;

    item.varApplied = true;
    item.varSnapId = res.snapshotId || '';
    try {
      const vReason = String(item.diagResult?.variableFix?.reason || '').trim();
      recordConfirmedFix({
        floor: targetFloor,
        msgId: item.id,
        track: 'variable',
        keys: appliedKeys,
        summary: `变量修正${vReason ? `：${vReason}` : ''}${appliedKeys.length ? `（${appliedKeys.slice(0, 8).join('、')}）` : ''}`,
      });
    } catch {}

    // 若本楼此前没有 stat_data（从 0 到 1 唤出状态栏），强制执行单次刷新而非跳过
    const onlyIfNotOpen = opsMode ? false : Boolean(isAuto && hadFloorStatBefore);
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    if (targetFloor >= 0 && ctx?.chat?.[targetFloor]) {
      const origMes = String(ctx.chat[targetFloor].mes || '');
      let nextMes = origMes;
      if (settings.writeBackToMsg) {
        nextMes = opsMode
          ? upsertUpdateVariableJsonPatchInText(nextMes, ops, opsBaseline, opsInitialStat)
          : upsertUpdateVariableInText(nextMes, effectivePatch);
      }
      // v1.8.20 MVU 状态栏占位符补齐：酒馆关闭原生解析后正文缺少 <StatusPlaceHolderImpl/>，导致状态栏正则无锚点无法唤出
      if (targetFloor > 0 && isMvuPlaceholderCard(ctx, profile) && !nextMes.includes('<StatusPlaceHolderImpl/>')) {
        nextMes = ensureMvuStatusPlaceholder(nextMes);
      }
      const mesChanged = nextMes !== origMes;
      if (mesChanged) {
        item.varWriteBackSnap = {
          floor: targetFloor,
          origMes,
          nextMes,
          delta: buildVariableWriteBackDelta(origMes, nextMes),
        };
        syncChatMessageAndSwipe(ctx.chat[targetFloor], nextMes);
      }
      refreshHostFloorUi(targetFloor, {
        save: mesChanged,
        onlyIfNotOpen: mesChanged && !hadFloorStatBefore ? false : onlyIfNotOpen,
        mesModified: mesChanged,
        pendingWritePromise: res.writePromise || null
      });
    }

    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('vars:dirty'); } catch {}
    persistSession();
    onUpdateCb?.();
    return { ok: true };
  }

  function rollbackVariableFix(msgId) {
    const item = history.find((m) => m.id === msgId);
    if (!item || !item.varApplied) return { ok: false, reason: '暂无可撤回的变量快照' };

    let varRolledBack = false;
    if (item.varSnapId && typeof MKW_VariableBridge !== 'undefined') {
      varRolledBack = Boolean(MKW_VariableBridge.rollback(item.varSnapId));
    }
    let writeBackRestored = false;
    let floorToRefresh = findTargetAiFloor(item.targetFloor);
    if (item.varWriteBackSnap) {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const { floor, origMes, nextMes, delta } = item.varWriteBackSnap;
      floorToRefresh = floor;
      if (ctx?.chat?.[floor]) {
        const curMes = String(ctx.chat[floor].mes || '');
        let restoredMes = curMes;
        if (nextMes && curMes === nextMes) {
          // 正文没有被其他操作改过：可恢复变量写回前的整段正文
          restoredMes = String(origMes ?? curMes);
        } else if (delta) {
          // 正文已被其他操作改过（例如先撤回正文）：只逆掉变量写回自己注入的增量
          restoredMes = reverseVariableWriteBackDelta(curMes, delta);
        } else if (!nextMes) {
          // 旧版本会话的兼容快照
          restoredMes = String(origMes ?? curMes);
        }
        if (restoredMes !== curMes) {
          syncChatMessageAndSwipe(ctx.chat[floor], restoredMes);
          try { ctx.saveChat?.(); } catch {}
          writeBackRestored = true;
        }
      }
    }
    if (!varRolledBack && !writeBackRestored) {
      return { ok: false, reason: '变量内存快照已因刷新页面失效，无法撤回（可在上方变量树手动调整）' };
    }

    // 仅当正文(mes)实际被撤回还原时才触发楼层重绘；纯变量撤回严禁销毁式重绘（防止关闭已打开的 iframe 状态栏）
    if (writeBackRestored && floorToRefresh >= 0) {
      refreshHostFloorUi(floorToRefresh, {
        save: true,
        onlyIfNotOpen: false,
        mesModified: true
      });
    }

    item.varApplied = false;
    item.varSnapId = '';
    item.varWriteBackSnap = null;
    try { removeConfirmedFixesForMsg(item.id, findTargetAiFloor(item.targetFloor), 'variable'); } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('vars:dirty'); } catch {}
    persistSession();
    onUpdateCb?.();
    return { ok: true };
  }

  function cancelOrAbort({ silent = false } = {}) {
    autoRunToken += 1;
    clearPendingTimers();
    const hadInFlight = Boolean(currentAbortCtrl || isBusy);
    if (hadInFlight) {
      diagReqToken += 1;
      isBusy = false; activeRunIsCasual = false;
    }
    if (currentAbortCtrl) {
      userAbortedFlag = true;
      try { currentAbortCtrl.abort(); } catch {}
      currentAbortCtrl = null;
    }
    const floorToRefresh = activeAutoFloor;
    activeAutoFloor = -1;
    activeAutoPhase = 'idle';
    activeAutoSig = '';
    if (floorToRefresh >= 0) {
      if (!silent) { try { if (typeof MKW_VariableBridge !== 'undefined') MKW_VariableBridge.ensureFloorStatData?.(floorToRefresh); } catch {} }
      refreshHostFloorUi(floorToRefresh, { save: false, onlyIfNotOpen: true });
    }
    if (typeof MKW_AutoDiagPill !== 'undefined') {
      if (silent) MKW_AutoDiagPill.hide();
      else MKW_AutoDiagPill.show('cancelled', '已取消诊断', { onOpen: openAutoDiagPanel, autoHideMs: 1000 });
    }
    onUpdateCb?.();
    return { ok: true, abortedInFlight: hadInFlight };
  }

  function setTimingsForTest({ prePopupMs, graceMs } = {}) {
    if (typeof prePopupMs === 'number' && prePopupMs >= 0) prePopupDelayMs = prePopupMs;
    if (typeof graceMs === 'number' && graceMs >= 0) graceCancelMs = graceMs;
  }

  function parseFloorFromNaturalText(text, chatArr) {
    const s = String(text || '').trim();
    if (!s || !Array.isArray(chatArr) || chatArr.length === 0) return -1;
    const mNum = s.match(/(?:第\s*(\d{1,4})\s*[楼层]|#(\d{1,4})\b|\b(\d{1,4})\s*[楼层])/);
    if (mNum) {
      const n = Number(mNum[1] || mNum[2] || mNum[3]);
      if (Number.isInteger(n) && n >= 0 && n < chatArr.length) return n;
    }
    if (/(?:上一[楼层回合]|前一[楼层回合]|上个回复|上一条回复)/.test(s)) {
      let seen = 0;
      for (let i = chatArr.length - 1; i >= 0; i--) {
        if (chatArr[i] && !chatArr[i].is_user) {
          seen++;
          if (seen === 2) return i;
        }
      }
    }
    return -1;
  }

  async function runDiagnosisOnce({ userPrompt = '', targetFloor = -1, isAuto = false, forceWorkRoute = false, skipUserPush = false } = {}) {
    if (isBusy) {
      return { ok: false, skipped: true, busy: true, reason: '诊断任务正在进行中' };
    }
    if (!isAuto && pendingTimers.length > 0) {
      // 手动入口（诊本楼/输入框/重跑）优先静默取消正在倒计时的自动任务，避免双请求撞车
      cancelOrAbort({ silent: true });
    }
    isBusy = true;
    const reqToken = ++diagReqToken;
    let abortCtrl = null;
    let didPersistResult = false;
    const originDiagKey = getDiagSessionKey();
    const originCardKey = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
    const originCardName = (typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo()?.name : '') || '';
    const isStaleReq = () => Boolean(abortCtrl?.signal?.aborted) || (getDiagSessionKey() === originDiagKey && reqToken !== diagReqToken);

    try {
      await ensureSessionLoaded();
      if (isStaleReq()) return { ok: false, aborted: true, stale: true, reason: '诊断请求已过期' };
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const inferredFloor = (!isAuto && targetFloor < 0 && userPrompt) ? parseFloorFromNaturalText(userPrompt, ctx?.chat) : -1;
      const floor = findTargetAiFloor(inferredFloor >= 0 ? inferredFloor : targetFloor);
      const originFloor = floor;
      const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
        ? MKW_VariableBridge.detectCardVariableProfile()
        : { isVariableCard: false, kind: 'text_card' };

      const willRunMsg = isAuto ? Boolean(settings.enableMsgFix) : true;
      const willRunVar = isAuto ? Boolean(settings.enableVarFix && profile.isVariableCard) : Boolean(profile.isVariableCard);
      if (isAuto) {
        if (!settings.masterEnabled || !settings.autoTrigger) return { ok: false, skipped: true, reason: '自动诊断未开启' };
        if (!profile.isVariableCard && settings.skipAutoOnTextCard) return { ok: false, skipped: true, reason: '纯文字卡已设为跳过自动诊断' };
        if (!willRunMsg && !willRunVar) return { ok: false, skipped: true, reason: '无已开启的有效诊断轨道，已跳过' };
      }

      const diagFloorDedupeKey = (floor >= 0 && ctx) ? getFloorDedupeKey(ctx, floor) : '';

      let diagHandoffCommitBlock = '';
      let diagHandoffReceipt = null;
      if (!isAuto && !skipUserPush && typeof MKW_Personas !== 'undefined') {
        try {
          const draftAd = typeof MKW_Personas.getPendingHandoff === 'function' ? MKW_Personas.getPendingHandoff('diag') : null;
          if (draftAd) {
            if (typeof MKW_Personas.buildHandoffReceipt === 'function') {
              diagHandoffReceipt = MKW_Personas.buildHandoffReceipt(draftAd);
            }
            if (typeof MKW_Personas.commitPendingHandoffOnSend === 'function') {
              const committed = MKW_Personas.commitPendingHandoffOnSend('diag', originCardKey);
              diagHandoffCommitBlock = typeof committed === 'string'
                ? committed.trim()
                : String(committed?.block || committed?.text || committed?.prompt || '').trim();
            }
            const tw = typeof getTopWin === 'function' ? getTopWin() : window;
            (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'diag' } }));
          }
        } catch {}
      }

      if (!skipUserPush && (userPrompt || diagHandoffReceipt)) {
        history.push({
          id: `du_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          timestamp: Date.now(),
          content: userPrompt,
          ...(diagHandoffReceipt ? { handoffCard: diagHandoffReceipt } : {}),
          ...(diagHandoffCommitBlock ? { handoffBlock: diagHandoffCommitBlock } : {}),
        });
        if (history.length > 120) {
          const keepRawFrom = history.length - 40;
          for (let i = 0; i < keepRawFrom; i++) {
            if (history[i] && history[i].rawReply) history[i].rawReply = '';
          }
        }
        await persistSession();
        if (isStaleReq()) return { ok: false, aborted: true, stale: true, reason: '诊断请求已过期' };
        onUpdateCb?.();
      }

      userAbortedFlag = false;
      abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      currentAbortCtrl = abortCtrl;

      let isCasualMode = false;
      let diagRouteDec = null;
      if (forceWorkRoute) {
        diagRouteDec = { mode: 'work', via: 'escalated_work', reason: '闲聊模型判定工作，静默转工作模型', casualActive: true, route: null, gray: false };
        isCasualMode = false;
      } else if (typeof decideCasualOrWorkRoute === 'function') {
        const _lastDiagAiForRoute = [...history].reverse().find((m) => m && m.role === 'assistant');
        const _routeCfg = typeof loadConfig === 'function' ? loadConfig() : {};
        diagRouteDec = await decideCasualOrWorkRoute({
          cfg: _routeCfg,
          moduleKey: 'diag',
          userText: userPrompt,
          isAuto,
          hasPendingHandoff: Boolean(diagHandoffCommitBlock),
          lastAssistantMsg: _lastDiagAiForRoute,
          recentMessages: history.slice(-6).map((m) => ({ role: m?.role || '', content: String(m?.content || '') })),
          signal: abortCtrl?.signal,
        });
        if (isStaleReq()) return { ok: false, aborted: true, stale: true, reason: '诊断请求已过期' };
        isCasualMode = diagRouteDec.mode === 'casual';
      } else {
        isCasualMode = diagHandoffCommitBlock ? false : isCasualDiagPrompt(userPrompt, isAuto);
      }
      activeRunIsCasual = Boolean(isCasualMode);

      if (floor < 0 && !isCasualMode) {
        history.push({
          id: `da_${Date.now()}`,
          role: 'assistant',
          timestamp: Date.now(),
          isError: true,
          content: '当前聊天还没有 AI 回复楼层可供诊断。'
        });
        await persistSession();
        onUpdateCb?.();
        return { ok: false };
      }

      if (!isCasualMode && floor >= 0 && profile.isVariableCard) {
        try { ensureStatusBarForFloor(originFloor, { save: true, force: false }); } catch {}
      }

      onUpdateCb?.();

      const diagCtx = isCasualMode
        ? {
            systemPrompt: '当前是玩家在「质检」对话框里与你的日常闲聊（并非下达诊断、查错或改数任务）。遵守【全员活人感规则 v2】和你的风格卡：先接对方话里最具体的点，再给看法 / 细节 / 问题三选一；字数跟老板的话走，短句就短回，别为了凑段数硬写；不要每轮报备自己在干嘛或播报排班/宵夜，不用每轮末尾固定反问或催睡觉；严禁主动检查或汇报任何楼层正文、状态栏或变量数据，也不要输出 JSON、代码块或工程模板。' + ((diagRouteDec?.gray && typeof buildCasualGrayEscalationGuard === 'function') ? `\n\n${buildCasualGrayEscalationGuard()}` : ''),
            promptText: userPrompt,
            ruleAuditTargets: [],
          }
        : await collectDiagContext(floor, userPrompt, [], isAuto);
      const { systemPrompt, promptText } = diagCtx;
      const expectedRuleAuditTargets = Array.isArray(diagCtx.ruleAuditTargets) ? diagCtx.ruleAuditTargets : [];
      if (isStaleReq()) return { ok: false, aborted: true, stale: true, reason: '诊断请求已过期' };
      let cfg = typeof loadConfig === 'function' ? loadConfig() : {};
      if ((!Array.isArray(cfg.llmPresets) || cfg.llmPresets.length === 0) && typeof loadConfigFromIDB === 'function') {
        try {
          const idbCfg = await loadConfigFromIDB();
          if (idbCfg && Array.isArray(idbCfg.llmPresets) && idbCfg.llmPresets.length > 0) {
            cfg = { ...cfg, llmPresets: idbCfg.llmPresets };
          }
        } catch {}
      }
      const diagRoute = typeof resolveModuleRoute === 'function'
        ? resolveModuleRoute(cfg, 'diag')
        : { memMode: 'disabled', keepRounds: 8 };
      const keepMsgLimit = Math.max(2, (Number(diagRoute.keepRounds) || 8) * 2);

      const priorPool = history
        .slice(0, userPrompt ? -1 : history.length)
        .filter((m) => m && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice' && m.content);
      const diagCardKey = originCardKey;
      const diagCardName = originCardName;
      // v1.8.21 极速轻量人设直接绑定自动诊断总开关（isAuto=true）；玩家在对话框内任何手动对话（重跑/改数/闲聊）一律恢复完整人设注入
      const diagPersonaBlock = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.buildPersonaSystemBlock({ dept: 'diag', cardKey: diagCardKey, cardName: diagCardName, isAuto, liteMode: Boolean(isAuto), isCasual: Boolean(isCasualMode) })
        : '';
      const diagSpeakerMeta = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.buildSpeakerMeta('diag', diagCardKey)
        : { mode: 'tool', id: 'tool', name: '冷静工具人' };
      const _diagRawPool = priorPool;
      const priorPoolWindow = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.selectHistoryWindowWithWorkReserve === 'function')
        ? MKW_Personas.selectHistoryWindowWithWorkReserve(_diagRawPool, keepMsgLimit, { isCasualTurn: isCasualMode })
        : _diagRawPool.slice(-keepMsgLimit);
      priorPool.length = 0;
      priorPool.push(...priorPoolWindow);
      const priorMsgs = isAuto ? [] : priorPool
        .map((m, idx, arr) => {
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
              && MKW_Personas.isOtherPersonaPureChatMsg(m, arr[idx + 1], 'diag', diagCardKey)) {
            return null;
          }
          const role = m.role === 'user' ? 'user' : 'assistant';
          const rawTxt = role === 'assistant' && typeof foldOldJsonPatchBlocksForApi === 'function' ? foldOldJsonPatchBlocksForApi(m.content) : String(m.content || '');
          let isPureChatItem = Boolean(m.diagResult?._isPureChat || m._isPureChat || m.routeKind === 'casual');
          let targetSpeakerId = '';
          if (role === 'user') {
            const nextMsg = arr[idx + 1];
            if (nextMsg && nextMsg.role === 'assistant' && (nextMsg.diagResult?._isPureChat || nextMsg._isPureChat || nextMsg.routeKind === 'casual')) {
              isPureChatItem = true;
              targetSpeakerId = String(nextMsg.speaker?.id || '');
            }
          }
          const content = typeof MKW_Personas !== 'undefined'
            ? MKW_Personas.formatHistoryContentForApi(role, rawTxt, m.speaker, m.timestamp, 'diag', diagCardKey, { isPureChat: isPureChatItem, targetSpeakerId })
            : rawTxt;
          return { role, content };
        })
        .filter(Boolean);
      let diagPersonaMemBlock = '';
      if (!isAuto && typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled() && diagSpeakerMeta?.id && diagSpeakerMeta.id !== 'tool' && typeof loadPersonaMemory === 'function') {
        try {
          const pMem = await loadPersonaMemory(diagSpeakerMeta.id);
          const pLongMem = typeof loadPersonaLongMemory === 'function'
            ? await loadPersonaLongMemory(diagSpeakerMeta.id)
            : null;
          diagPersonaMemBlock = MKW_Personas.formatPersonaCrossCardMemory(pMem, {
            currentUserText: userPrompt,
            existingRoomMsgs: priorPool,
            maxRecentMsgs: 100,
            longMemory: pLongMem,
            workModeLite: !isCasualMode,
          });
        } catch {}
      }

      const presetSplit = typeof buildModulePresetSplit === 'function'
        ? buildModulePresetSplit(cfg, 'diag')
        : { prefix: [], suffix: [], useToolSink: false };
      const useDiagToolSink = Boolean(presetSplit.useToolSink && diagRoute.apiMode !== 'profile' && typeof getDisplayStreamTool === 'function');
      const diagBridgeSuffix = (!isCasualMode && presetSplit.useToolSink && typeof jbBridge === 'function')
        ? [{ role: 'user', content: jbBridge('diag', useDiagToolSink ? 'tool' : 'text') }]
        : [];
      const summaryMsgs = (!isAuto && diagSummary && diagRoute.memMode !== 'disabled')
        ? [{ role: 'system', content: `=== 较早一起排查修复过的问题的大概印象（仅作自然回忆参考，切勿在对话中提“压缩/备忘录/摘要”，回答时间只用模糊口语如“前几天/昨天下午/早上八点多”，绝不精确报几点几分） ===\n${diagSummary}` }]
        : [];

      const diagShiftBlock = (!isAuto && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildShiftRosterBlock === 'function')
        ? MKW_Personas.buildShiftRosterBlock({ dept: 'diag', cardKey: diagCardKey, existingRoomMsgs: priorPool.slice(-keepMsgLimit), userText: String(userPrompt || ''), isCasual: Boolean(isCasualMode) })
        : '';
      const diagHandoffGuideBlock = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildHandoffGuideBlock === 'function')
        ? String(MKW_Personas.buildHandoffGuideBlock('diag') || '').trim()
        : '';
      // diagHandoffCommitBlock 已在 isCasualMode 判定前消费锁定
      const lastAdAiHint = [...priorPool].reverse().find((m) => m && m.role === 'assistant');
      const diagCasualWorkNote = (isCasualMode && typeof buildCasualPendingWorkNote === 'function')
        ? buildCasualPendingWorkNote(lastAdAiHint)
        : '';
      const prevDiagUser = [...priorPool].reverse().find((m) => m && m.role === 'user' && String(m.content || '').trim());
      const diagRecentMood = (isCasualMode && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.detectCasualMood === 'function')
        ? MKW_Personas.detectCasualMood(prevDiagUser?.content || '')
        : '';
      const diagRhythmSeed = (isCasualMode && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.pickCasualRhythmSeed === 'function')
        ? MKW_Personas.pickCasualRhythmSeed()
        : '';
      const diagRepeatNote = (isCasualMode && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildCasualRepeatGuardNote === 'function')
        ? MKW_Personas.buildCasualRepeatGuardNote(priorPool)
        : '';
      const diagCasualExtras = isCasualMode
        ? [
            diagRecentMood ? `【上一轮气氛：${diagRecentMood}】保持情绪连贯：上一轮被夸别立刻摆冷脸；上一轮刚怼过别马上变软；上一轮对方认真倾诉别突然打哈哈。` : '',
            diagRhythmSeed ? `【本轮节奏种子】${diagRhythmSeed}（自然落到回复里，不必说明你收到了什么）` : '',
            diagRepeatNote ? `【避免重复提醒】${diagRepeatNote}` : '',
          ].filter(Boolean).join('\n')
        : '';
      let diagStudioBriefBlock = '';
      let diagStudioLogBlock = '';
      let diagPromptContext = null;
      try {
        if (!isAuto && typeof MKW_StudioWorkspace !== 'undefined') {
          const syncHit = MKW_StudioWorkspace.handleSyncIntent(String(userPrompt || ''), { fromDept: 'diag', history: priorPool });
          if (syncHit?.brief) {
            try { if (typeof showToast === 'function') showToast('已同步给' + MKW_StudioWorkspace.deptLabel(syncHit.toDept) + '：《' + syncHit.brief.title + '》', 'success'); } catch {}
          }
          // 只在工作模式注入后台交接上下文，闲聊不反复带入；工作完成后自动消费
          if (!isCasualMode) {
            if (typeof MKW_StudioWorkspace.getPromptContextIds === 'function') {
              diagPromptContext = MKW_StudioWorkspace.getPromptContextIds('diag');
            }
            diagStudioBriefBlock = MKW_StudioWorkspace.formatBriefsForPrompt('diag');
            diagStudioLogBlock = MKW_StudioWorkspace.formatLogsForPrompt('diag', 6);
          }
        }
      } catch {}
      const diagSelfCheckGuard = (!isAuto && !isCasualMode && diagRouteDec?.selfCheck && typeof buildWorkRouteSelfCheckGuard === 'function')
        ? buildWorkRouteSelfCheckGuard({ dept: 'diag' })
        : '';
      const fullDiagSysPrompt = [diagSelfCheckGuard, systemPrompt, diagPersonaBlock, diagHandoffGuideBlock, diagShiftBlock, diagPersonaMemBlock, diagStudioBriefBlock, diagStudioLogBlock, diagCasualExtras, '【只输出最终答复】不要输出“按某某的口吻直接回答”“不用等下一轮”“下一轮再……”等内部指令、流程规划或提示词复述；不要把同一段答复重复写两遍。', diagCasualWorkNote ? `<上轮工作交接提醒>\n${diagCasualWorkNote}\n</上轮工作交接提醒>` : ''].filter(Boolean).join('\n\n');
      const promptTextWithHandoff = diagHandoffCommitBlock
        ? `${diagHandoffCommitBlock}\n\n${promptText}`
        : promptText;
      const _lastDiagSameAi = [...priorPool].reverse().find((m) => m && m.role === 'assistant' && !m.isError && !m.isMemNotice && m.speaker?.id && m.speaker.id === diagSpeakerMeta?.id);
      const timedDiagPrompt = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.formatUserTurnWithTime(promptTextWithHandoff, { isCasual: Boolean(isCasualMode), lastSamePersonaTs: Number(_lastDiagSameAi?.timestamp || _lastDiagSameAi?.ts || 0) })
        : promptTextWithHandoff;
      const skipDiagJbForCasual = Boolean(!isAuto && isCasualMode && presetSplit.useToolSink);
      const messages = [
        ...(skipDiagJbForCasual ? [] : (presetSplit.prefix || [])),
        { role: 'system', content: fullDiagSysPrompt },
        ...summaryMsgs,
        ...priorMsgs,
        { role: 'user', content: timedDiagPrompt },
        ...(skipDiagJbForCasual ? [] : (presetSplit.suffix || [])),
        ...diagBridgeSuffix,
      ];

      const maxTries = getDiagMaxTries(settings.retryOnFail);
      let parsed = null;
      let lastRaw = '';
      let lastErr = '';
      let usedDiagCasualRoute = false;
      let selfCasualRoute = false;

      for (let attempt = 0; attempt < maxTries; attempt++) {
        if (abortCtrl?.signal?.aborted) break;
        parsed = null;
        try {
          const useDiagCasualRoute = Boolean(!isAuto && isCasualMode);
          const diagRouteReason = diagRouteDec?.reason ? `(${diagRouteDec.reason})` : '';
          usedDiagCasualRoute = useDiagCasualRoute;
          const sender = (useDiagCasualRoute && typeof sendCasualChatCompletion === 'function')
            ? (c, msgs, ov) => sendCasualChatCompletion(c, msgs, { ...ov, fallbackModuleKey: 'diag' })
            : (typeof sendModuleChatCompletion === 'function'
              ? (c, msgs, ov) => sendModuleChatCompletion(c, 'diag', msgs, ov)
              : (typeof sendChatCompletion === 'function' ? sendChatCompletion : null));
          if (!sender) throw new Error('LLM 请求通道未就绪');
          const baseDiagSrc = isAuto ? '自动诊断' : (attempt > 0 ? '诊断自动重试' : (useDiagCasualRoute ? '质检·闲聊' : '质检·工作'));
          const sendOpts = {
            source: `${baseDiagSrc}${diagRouteReason}`,
            signal: abortCtrl?.signal
          };
          // 2.8.01：为变量审计/自动诊断设置输出上限保底（>=4096），防预设默认值过低导致 JSON 截断（不压低更高的用户设置）
          if (!useDiagCasualRoute && (isAuto || willRunVar)) {
            const routeMaxTok = Number(diagRoute?.maxTokens || 0);
            if (Number.isFinite(routeMaxTok) && routeMaxTok > 0 && routeMaxTok < 4096) {
              sendOpts.maxTokens = 4096;
            }
          }
          if (useDiagToolSink) {
            sendOpts.tools = [getDisplayStreamTool()];
          }
          if (useDiagToolSink || isAuto) sendOpts.returnFull = true;
          const resp = await sender(cfg, messages, sendOpts);
          if (isStaleReq()) return { ok: false, aborted: true, stale: true, reason: '诊断请求已过期' };
          if (!isAuto && isCasualMode && diagRouteDec?.gray) {
            const rawRespForEsc = typeof resp === 'string' ? resp : JSON.stringify(resp ?? '');
            if (/\[MKW_ESCALATE_WORK\]/i.test(rawRespForEsc)) {
              return { ok: false, escalateToWork: true, targetFloor: originFloor, userPrompt };
            }
          }
          if (useDiagToolSink && resp && typeof resp === 'object' && Array.isArray(resp.toolCalls)) {
            const sinkCalls = resp.toolCalls.filter((tc) => tc && tc.function && tc.function.name === (typeof JB_TOOL_NAME !== 'undefined' ? JB_TOOL_NAME : 'display_stream'));
            const extracted = typeof jbExtractPayload === 'function'
              ? sinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n')
              : '';
            lastRaw = extracted || String(resp.content || resp.text || '');
          } else {
            lastRaw = typeof resp === 'string' ? resp : String(resp?.text || resp?.content || '');
          }
          const respFinishReason = (resp && typeof resp === 'object')
            ? String(resp.finishReason || resp.finish_reason || '')
            : '';
          if (isAuto && isDiagTruncatedFinishReason(respFinishReason)) {
            lastErr = `诊断回复被截断（finish_reason=${respFinishReason}）`;
            continue;
          }
          if (!isAuto && !isCasualMode && diagRouteDec?.selfCheck && !selfCasualRoute && typeof extractRouteCasualDirective === 'function') {
            const routeScanText = typeof resp === 'string'
              ? resp
              : `${lastRaw}\n${String(resp?.content || resp?.text || '')}`;
            const routeEx = extractRouteCasualDirective(routeScanText);
            if (routeEx.casual) {
              selfCasualRoute = true;
              const cleanLast = extractRouteCasualDirective(lastRaw).cleanText;
              const cleanResp = typeof resp === 'string' ? routeEx.cleanText : String(resp?.content || resp?.text || '').replace(/\[MKW_ROUTE_CASUAL\]\s*/gi, '').trim();
              lastRaw = cleanLast || cleanResp || routeEx.cleanText;
              parsed = {
                summary: '',
                _isPureChat: true,
                messageFix: { needed: false, reason: '无异常', patches: [] },
                variableFix: { needed: false, reason: '无异常', patch: {} },
              };
              break;
            }
          }
          if (isCasualMode) {
            parsed = {
              summary: '',
              _isPureChat: true,
              messageFix: { needed: false, reason: '无异常', patches: [] },
              variableFix: { needed: false, reason: '无异常', patch: {} },
            };
            break;
          }
          parsed = parseDiagJson(lastRaw);
          if (isAuto && parsed && parsed._truncated) {
            parsed = null;
            lastErr = '诊断回复被截断（JSON 未闭合）';
            continue;
          }
          // 思考链兜底：若正文未产出有效补丁，尝试从本轮 reasoning_content 抢救完整诊断 JSON
          const lastReasoning = (typeof resp === 'object' && resp?.reasoning)
            ? String(resp.reasoning)
            : (typeof getLastLlmReasoning === 'function' ? getLastLlmReasoning() : '');
          if (lastReasoning && (!parsed || (!parsed.messageFix?.needed && !parsed.variableFix?.needed))) {
            const fromReason = parseDiagJson(lastReasoning);
            if (fromReason && (
              !parsed ||
              fromReason.messageFix?.needed ||
              fromReason.variableFix?.needed ||
              (hasPendingDiagSuggestions(fromReason) && !hasPendingDiagSuggestions(parsed))
            )) {
              parsed = { ...fromReason, _fromReasoning: true };
            }
          }
          if (isAuto && parsed && parsed._truncated) {
            parsed = null;
            lastErr = '诊断回复被截断（JSON 未闭合）';
            continue;
          }
          if (parsed) break;
          lastErr = '未能解析出有效诊断 JSON';
        } catch (err) {
          const isAbort = Boolean(abortCtrl?.signal?.aborted) || err?.name === 'AbortError' || /已取消本次请求/.test(String(err?.message || ''));
          if (isAbort) {
            if (!isStaleReq() && currentAbortCtrl === abortCtrl) userAbortedFlag = true;
            break;
          }
          lastErr = err?.message || String(err);
        }
      }

      if (parsed && !selfCasualRoute && expectedRuleAuditTargets.length > 0) {
        const cov = assessRuleAuditCoverage(parsed, expectedRuleAuditTargets);
        if (cov.missing.length > 0) {
          parsed.ruleCoverageMissing = cov.missing;
          parsed.ruleCoverageExpected = cov.expected;
        }
      }

      if (isStaleReq() || abortCtrl?.signal?.aborted) {
        if (!isStaleReq() && isAuto && getDiagSessionKey() === originDiagKey) {
          try { if (typeof MKW_VariableBridge !== 'undefined') MKW_VariableBridge.ensureFloorStatData?.(originFloor); } catch {}
          refreshHostFloorUi(originFloor, { save: false, onlyIfNotOpen: true });
        }
        return { ok: false, aborted: true, stale: isStaleReq(), reason: isStaleReq() ? '诊断请求已过期' : '已取消本次诊断' };
      }

      const switchedAway = getDiagSessionKey() !== originDiagKey;

      if (!parsed) {
        const errMsgObj = {
          id: `da_${Date.now()}`,
          role: 'assistant',
          timestamp: Date.now(),
          isError: true,
          isAuto,
          targetFloor: originFloor,
          userPrompt,
          content: `诊断失败：${lastErr || '模型返回为空'}`,
          rawReply: lastRaw
        };
        if (switchedAway) {
          await appendMsgToOriginDiagSession(originDiagKey, errMsgObj);
          if (isAuto && typeof MKW_AutoDiagPill !== 'undefined') {
            MKW_AutoDiagPill.show('error', '诊断失败', { onOpen: openAutoDiagPanel, autoHideMs: 1600 });
          }
          if (typeof showToast === 'function') {
            const cardLabel = originCardName ? `《${originCardName}》` : '原角色卡';
            showToast(`⚠️ 质检后台任务失败（${cardLabel}），结果已保存至原卡会话`, true, { duration: 4000 });
          }
          return { ok: false, backgroundSwitched: true, reason: lastErr, rawReply: lastRaw };
        }
        history.push(errMsgObj);
        await persistSession();
        didPersistResult = true;
        if (isAuto) {
          try { if (typeof MKW_VariableBridge !== 'undefined') MKW_VariableBridge.ensureFloorStatData?.(originFloor); } catch {}
          refreshHostFloorUi(originFloor, { save: false, onlyIfNotOpen: true });
          if (typeof MKW_AutoDiagPill !== 'undefined') {
            MKW_AutoDiagPill.show('error', '诊断失败', { onOpen: openAutoDiagPanel, autoHideMs: 1600 });
          }
        }
        return { ok: false, reason: lastErr, rawReply: lastRaw };
      }

      // v2.7.4 暗流防线 3：解析完成后立即清洗 messageFix.patches，自动与手动均严禁残留任何触碰暗流的补丁
      try {
        const floorMesForUc = String((typeof getSTContext === 'function' ? getSTContext() : null)?.chat?.[originFloor]?.mes || '');
        if (parsed && parsed.messageFix) {
          sanitizeMessageFixUndercurrent(parsed.messageFix, floorMesForUc);
        }
      } catch {}

      let narrative = extractNarrativeText(lastRaw);
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.stripInternalMetaInstructions === 'function') {
        narrative = MKW_Personas.stripInternalMetaInstructions(narrative);
      }
      const hasPendingSuggestionsNow = hasPendingDiagSuggestions(parsed);
      if (!selfCasualRoute && parsed && !parsed.messageFix?.needed && !parsed.variableFix?.needed && !hasPendingSuggestionsNow && detectProseClaimsEdit(narrative)) {
        parsed._missingPatchWarn = true;
      } else if (
        !selfCasualRoute && parsed && !isAuto && !parsed.messageFix?.needed && !parsed.variableFix?.needed && !hasPendingSuggestionsNow && !parsed._missingPatchWarn &&
        userPrompt && !/诊|查|修|改|调|拉|加|减|删|同步|报错|异常|标签|状态栏|变量|楼|patch|json/i.test(userPrompt)
      ) {
        parsed._isPureChat = true;
      }
      const aiMsgId = `da_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const hasOwnWorkDiag = Boolean(!isAuto && (parsed.messageFix?.needed || parsed.variableFix?.needed));
      const explicitCrossDiag = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isExplicitCrossDeptRequest === 'function'
        ? MKW_Personas.isExplicitCrossDeptRequest('diag', userPrompt)
        : false;
      if (hasOwnWorkDiag && !explicitCrossDiag && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
        narrative = MKW_Personas.parseHandoffDirective(narrative).cleanText;
      }
      const localDiagHandoff = (!selfCasualRoute && !isAuto && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildLocalHandoffFallback === 'function')
        ? String(MKW_Personas.buildLocalHandoffFallback('diag', userPrompt, `${narrative || ''}\n${lastRaw || ''}`, { hasOwnWork: hasOwnWorkDiag }) || '')
        : '';
      const diagReplyText = narrative || parsed.summary || '诊断完成';
      const aiMsgObj = {
        id: aiMsgId,
        role: 'assistant',
        timestamp: Date.now(),
        speaker: diagSpeakerMeta,
        routeKind: (usedDiagCasualRoute || selfCasualRoute) ? 'casual' : 'work',
        targetFloor: originFloor,
        userPrompt,
        content: diagReplyText + localDiagHandoff,
        rawReply: localDiagHandoff ? String(lastRaw || '') + localDiagHandoff : lastRaw,
        isAuto: Boolean(isAuto),
        diagResult: isAuto ? { ...parsed, variableSuggestions: [], messageSuggestions: [] } : parsed,
        msgApplied: false,
        varApplied: false
      };

      const isPureChatTurn = Boolean(parsed?._isPureChat || isCasualMode || selfCasualRoute);
      try {
        if (!isAuto && typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled() && diagSpeakerMeta?.id && diagSpeakerMeta.id !== 'tool') {
          MKW_Personas.recordPersonaInteraction(diagSpeakerMeta.id, { isWork: !isPureChatTurn, userText: userPrompt });
          if (isPureChatTurn && userPrompt && typeof appendPersonaMemory === 'function') {
            const aiReplyText = narrative || parsed.summary || '';
            if (aiReplyText) {
              const nowEndTs = Date.now();
              await appendPersonaMemory(diagSpeakerMeta.id, [
                { ts: nowEndTs - 500, role: 'user', text: userPrompt, cardName: diagCardName, dept: 'diag' },
                { ts: nowEndTs, role: 'assistant', text: aiReplyText, cardName: diagCardName, dept: 'diag' },
              ]).catch(() => {});
            }
          } else if (!isPureChatTurn && typeof appendPersonaWorkHighlight === 'function') {
            const whText = String(parsed.summary || userPrompt || `巡检第 ${originFloor} 楼`).replace(/\s+/g, ' ').trim().slice(0, 120);
            if (whText) {
              appendPersonaWorkHighlight(diagSpeakerMeta.id, {
                ts: Date.now(),
                cardName: diagCardName,
                dept: 'diag',
                text: whText,
              }).catch(() => {});
            }
          }
        }
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.updateRoomSnapshot({
            dept: 'diag',
            cardKey: diagCardKey,
            cardName: diagCardName,
            actor: diagSpeakerMeta.name,
            lastUser: isPureChatTurn ? '（与同事私下闲聊）' : (userPrompt || `自动巡检第 ${originFloor} 楼`),
            lastReply: isPureChatTurn ? '与老板闲聊了一会儿' : (parsed.summary || narrative || '完成质检'),
          });
          if (parsed.messageFix?.needed || parsed.variableFix?.needed) {
            MKW_BackstageLedger.record({
              dept: '测试组·质检',
              actor: diagSpeakerMeta.name,
              cardName: diagCardName,
              summary: `巡检第 ${originFloor} 楼：${parsed.summary || '产出修复补丁'}`,
            });
            try {
              if (typeof MKW_StudioWorkspace !== 'undefined') {
                MKW_StudioWorkspace.addLog({
                  dept: 'diag', actor: diagSpeakerMeta.name, kind: 'diagnose',
                  summary: '质检第 ' + originFloor + ' 楼：' + (parsed.summary || '产出修复补丁'),
                  detail: 'messageFix=' + Boolean(parsed.messageFix?.needed) + ' variableFix=' + Boolean(parsed.variableFix?.needed),
                  status: 'done',
                });
              }
            } catch {}
          }
        }
      } catch {}

      // v2.0.0 仅在非闲聊且诊断成功拿到有效结果后再标记该楼层已诊断，避免断网/闲聊误封该楼层自动质检
      if (!isCasualMode && !usedDiagCasualRoute && !selfCasualRoute && diagFloorDedupeKey) {
        markFloorDiagnosed(diagFloorDedupeKey);
      }

      // v1.9.25 切卡保护：若请求进行期间玩家已切换到其他卡，静默回写原卡会话，绝不污染当前新卡 history 或对新卡楼层自动应用修复
      if (switchedAway) {
        await appendMsgToOriginDiagSession(originDiagKey, aiMsgObj);
        if (!isAuto && (isCasualMode || usedDiagCasualRoute || selfCasualRoute) && diagSpeakerMeta?.id && diagSpeakerMeta.id !== 'tool' && typeof compressPersonaMemoryIfNeeded === 'function') {
          const spId = diagSpeakerMeta.id;
          const spName = diagSpeakerMeta.nickname || diagSpeakerMeta.name || spId;
          setTimeout(async () => {
            try {
              const pRes = await compressPersonaMemoryIfNeeded(spId, spName);
              if (pRes?.compressed && pRes.mode === 'ai') {
                await appendMsgToOriginDiagSession(originDiagKey, {
                  id: `diag_pmem_${Date.now()}`,
                  role: 'notice',
                  isMemNotice: true,
                  memNoticeType: 'persona',
                  targetPersonaId: spId,
                  timestamp: Date.now(),
                  content: `个人记忆已压缩 · ${spName}`,
                });
              }
            } catch {}
          }, 25);
        }
        if (typeof showToast === 'function') {
          const cardLabel = originCardName ? `《${originCardName}》` : '原角色卡';
          const who = diagSpeakerMeta?.nickname || diagSpeakerMeta?.name || '质检';
          showToast(`✅ ${who}已完成 ${cardLabel} 后台质检，结果已保存至原卡会话`, false, { duration: 4200 });
        }
        return { ok: true, id: aiMsgId, diagResult: parsed, backgroundSwitched: true };
      }

      history.push(aiMsgObj);

      // 手动工作完成后自动消费本次注入的后台简报/记录，防止重复注入；失败或闲聊不消费
      try {
        if (!isAuto && !isCasualMode && !isPureChatTurn && diagPromptContext
          && typeof MKW_StudioWorkspace !== 'undefined'
          && typeof MKW_StudioWorkspace.consumePromptContext === 'function') {
          MKW_StudioWorkspace.consumePromptContext(diagPromptContext);
        }
      } catch {}

      // 严格规则：只有自动诊断(isAuto===true)且开启自动应用时才自动应用；手动触发一律由玩家点按钮应用
      let didRefreshHost = false;
      let didAutoApplyAny = false;
      let autoApplyFailed = false;
      // v2.4.1 自动应用阈值收紧：只应用明确硬错误（hardError !== false、非待确认、非低置信度）；
      // v2.4.5：规则驱动的 variableOps 在后台自动诊断 + 自动应用开关下可直接应用，不受低置信/待推算降级；手动触发仍不自动应用。
      // v2.7.9：规则审计覆盖率仅提示，不再阻断自动应用；自动应用本身失败时标记为失败并给出红色胶囊。
      if (isAuto && settings.autoApply) {
        if (willRunMsg) {
          if (isAutoApplicableDiagFix(parsed.messageFix)) {
            const mr = applyMessageFix(aiMsgId, { protectUndercurrent: true });
            if (mr?.ok) { didRefreshHost = true; didAutoApplyAny = true; }
            else autoApplyFailed = true;
          } else if (parsed.messageFix?.needed) {
            autoApplyFailed = true;
          }
        }
        if (willRunVar) {
          if (canAutoApplyVariableFix({ isAuto, settings, parsed })) {
            const vr = applyVariableFix(aiMsgId, { isAuto: true });
            if (vr?.ok) { didRefreshHost = true; didAutoApplyAny = true; }
            else autoApplyFailed = true;
          } else if (parsed.variableFix?.needed) {
            autoApplyFailed = true;
          }
        }
      }
      if (!didRefreshHost && !isCasualMode && profile.isVariableCard) {
        try {
          const sb = ensureStatusBarForFloor(originFloor, { save: true, force: true });
          if (sb?.ok) didRefreshHost = true;
        } catch {}
      }
      if (isAuto && !didRefreshHost) {
        if (profile.isVariableCard) {
          try { if (typeof MKW_VariableBridge !== 'undefined') MKW_VariableBridge.ensureFloorStatData?.(originFloor); } catch {}
        }
        refreshHostFloorUi(originFloor, { save: false, onlyIfNotOpen: true });
      }

      await persistSession();
      didPersistResult = true;
      // 后台静默记忆压缩（仅按玩家配置决定：ai 静默总结+插小字 / local 0请求提取 / disabled 仅截断）
      if (!isCasualMode && !usedDiagCasualRoute && !selfCasualRoute) {
        setTimeout(() => { maybeCompressDiagMemory().catch(() => {}); }, 20);
      } else if (!isAuto && diagSpeakerMeta?.id && diagSpeakerMeta.id !== 'tool' && typeof compressPersonaMemoryIfNeeded === 'function') {
        const spId = diagSpeakerMeta.id;
        const spName = diagSpeakerMeta.nickname || diagSpeakerMeta.name || spId;
        setTimeout(async () => {
          try {
            const pRes = await compressPersonaMemoryIfNeeded(spId, spName);
            if (pRes?.compressed && pRes.mode === 'ai') {
              const noticeObj = {
                id: `diag_pmem_${Date.now()}`,
                role: 'notice',
                isMemNotice: true,
                memNoticeType: 'persona',
                targetPersonaId: spId,
                timestamp: Date.now(),
                content: `个人记忆已压缩 · ${spName}`,
              };
              if (getDiagSessionKey() === originDiagKey) {
                history.push(noticeObj);
                await persistSession();
                onUpdateCb?.();
              } else {
                await appendMsgToOriginDiagSession(originDiagKey, noticeObj);
              }
            } else if (pRes?.compressed && getDiagSessionKey() === originDiagKey) {
              onUpdateCb?.();
            }
          } catch {}
        }, 25);
      }
      if (isAuto && typeof MKW_AutoDiagPill !== 'undefined') {
        if (autoApplyFailed) {
          MKW_AutoDiagPill.show('error', '诊断失败', { onOpen: openAutoDiagPanel, autoHideMs: 1600 });
        } else {
          const hasAny = Boolean((willRunMsg && parsed.messageFix.needed) || (willRunVar && parsed.variableFix.needed));
          const pendingSugCount = isAuto ? 0 : (Number(parsed.variableSuggestions?.length || 0) + Number(parsed.messageSuggestions?.length || 0));
          const auditBlocked = (Array.isArray(parsed.ruleAudit) ? parsed.ruleAudit : []).filter((x) => x && x.status === 'blocked').length;
          const pillMsg = !hasAny
            ? (auditBlocked > 0 ? '诊断完成 · 有阻塞规则' : (pendingSugCount > 0 ? '诊断完成 · 有待确认建议' : '诊断完成 · 无异常'))
            : (didAutoApplyAny ? '诊断完成 · 已应用' : '诊断完成 · 待确认');
          MKW_AutoDiagPill.show('success', pillMsg, { onOpen: openAutoDiagPanel, autoHideMs: 1200 });
        }
      }
      return { ok: true, id: aiMsgId, diagResult: parsed };
    } finally {
      const isCurrentFlight = abortCtrl
        ? (currentAbortCtrl === abortCtrl)
        : (reqToken === diagReqToken && getDiagSessionKey() === originDiagKey);
      if (isCurrentFlight) {
        currentAbortCtrl = null;
        isBusy = false; activeRunIsCasual = false;
        activeAutoFloor = -1;
        activeAutoPhase = 'idle';
        onUpdateCb?.();
      } else if (didPersistResult && !abortCtrl?.signal?.aborted && getDiagSessionKey() === originDiagKey) {
        onUpdateCb?.();
      }
    }
  }


  async function runDiagnosis(args = {}) {
    const first = await runDiagnosisOnce(args);
    if (first && first.escalateToWork) {
      return await runDiagnosisOnce({ ...args, forceWorkRoute: true, skipUserPush: true });
    }
    return first;
  }

  async function maybeCompressDiagMemory() {
    if (isCompressingDiagMem) return;
    let cfg = typeof loadConfig === 'function' ? loadConfig() : {};
    const route = typeof resolveModuleRoute === 'function'
      ? resolveModuleRoute(cfg, 'diag')
      : { memMode: 'disabled', keepRounds: 15 };
    const mode = route.memMode || 'disabled';
    if (mode === 'disabled') return;

    // 严格 x / +x 轮等距工作压缩：只计工作诊断记录，跳过纯闲聊，满 x 轮(2x条)一次性归档并保留 [时间 · 经手人] 标签
    const cycleCount = Math.max(2, (Number(route.keepRounds) || 15) * 2);
    const workMsgs = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
      ? MKW_Personas.extractWorkMessagesForCompression(history)
      : history.filter((m) => m && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice' && !m._isPureChat && !m.diagResult?._isPureChat && m.routeKind !== 'casual');
    if (workMsgs.length < cycleCount) return;
    const toArchive = workMsgs.slice(0, cycleCount);
    const tagOf = (m) => (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatWorkMsgTagForCompression === 'function')
      ? MKW_Personas.formatWorkMsgTagForCompression(m)
      : (m.role === 'user' ? '[玩家]' : '[质检]');

    if (mode === 'local') {
      const lines = [];
      for (const m of toArchive) {
        const tg = tagOf(m);
        if (m.role === 'user') {
          lines.push(`• ${tg} 指令: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
        } else {
          const fl = typeof m.targetFloor === 'number' && m.targetFloor >= 0 ? `F${m.targetFloor}` : '本楼';
          const sum = String(m.diagResult?.summary || m.content || '').replace(/\s+/g, ' ').slice(0, 220);
          lines.push(`• ${tg} ${fl}诊断: ${sum}`);
        }
        m.archivedInSummary = true;
      }
      const merged = [diagSummary, lines.join('\n')].filter(Boolean).join('\n');
      diagSummary = typeof trimMemoryLines === 'function' ? trimMemoryLines(merged, 100000) : merged.slice(-100000);
      await persistSession();
      return;
    }

    // mode === 'ai': 满 x 轮工作诊断后走「记忆压缩」专用线路，不强行关流式以兼容假流式中转
    if (Date.now() < diagMemCompressCooldownUntil) return;
    isCompressingDiagMem = true;
    const sessionKeyAtStart = loadedKey;
    try {
      const transcript = toArchive.map((m) => {
        const tg = tagOf(m);
        if (m.role === 'user') return `${tg}：${String(m.content || '')}`;
        const fl = typeof m.targetFloor === 'number' && m.targetFloor >= 0 ? `F${m.targetFloor}` : '';
        return `${tg}(${fl})：${String(m.diagResult?.summary || m.content || '')}`;
      }).join('\n');

      const sumPrompt = typeof buildMemoryCompressionMessages === 'function'
        ? buildMemoryCompressionMessages('diag', diagSummary, transcript)
        : [
            { role: 'system', content: '你是变量与剧情诊断工作交接备忘录提炼助手。请将已有备忘与早期工作记录融合重写为高密度中文分点备忘，保留每条记录的 [时间 · 经手人] 标签，后轮覆盖前轮冲突决定。' },
            { role: 'user', content: `${diagSummary ? `【此前已有备忘】\n${diagSummary}\n\n` : ''}【需要压缩归档的早期诊断记录】\n${transcript}` },
          ];
      const nextMemo = typeof sendWithModuleJailbreak === 'function'
        ? await sendWithModuleJailbreak(cfg, 'diag', sumPrompt, { source: '静默压缩质检工作记忆', jbFlow: 'memory', cleanJbWrappers: true })
        : await sendModuleChatCompletion(cfg, 'diag', sumPrompt, { source: '静默压缩质检工作记忆' });
      if (loadedKey !== sessionKeyAtStart) return;
      const cleanMemo = String(nextMemo || '').trim();
      if (!cleanMemo) return;

      diagSummary = cleanMemo;
      for (const m of toArchive) m.archivedInSummary = true;
      history.push({
        id: `dn_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'notice',
        isMemNotice: true,
        timestamp: Date.now(),
        content: '工作记忆已压缩',
        memNoticeType: 'work',
      });
      await persistSession();
      onUpdateCb?.();
    } catch (err) {
      diagMemCompressCooldownUntil = Date.now() + 5 * 60 * 1000;
      const msg = err?.message || String(err || '未知错误');
      console.warn('[幕后工坊·质检] 静默压缩工作记忆失败，进入5分钟冷却:', msg);
      try {
        if (typeof pushApiDiagLog === 'function') {
          pushApiDiagLog({
            ok: false,
            source: '静默压缩质检工作记忆',
            diagnosis: `压缩失败（5分钟冷却）: ${msg}`,
          });
        }
      } catch {}
    } finally {
      isCompressingDiagMem = false;
    }
  }

  async function rerunDiagnosis(msgId) {
    if (isBusy) return { ok: false, busy: true };
    const idx = history.findIndex((m) => m.id === msgId);
    if (idx < 0) return { ok: false };
    const item = history[idx];
    const promptToRun = item.userPrompt || '';
    const floorToRun = item.targetFloor;
    // 顺带删除本条旧回复（若紧邻前一条为同一指令的用户气泡也一并去重移除）
    history.splice(idx, 1);
    if (promptToRun && idx > 0 && history[idx - 1]?.role === 'user' && String(history[idx - 1]?.content || '').trim() === String(promptToRun).trim()) {
      history.splice(idx - 1, 1);
    }
    try {
      if (typeof MKW_BackstageLedger !== 'undefined') {
        MKW_BackstageLedger.popRoomSnapshot('diag', (typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : '') || 'default');
      }
    } catch {}
    await persistSession();
    onUpdateCb?.();
    return runDiagnosis({
      userPrompt: promptToRun,
      targetFloor: floorToRun,
      isAuto: false
    });
  }

  let isDisposed = false;
  const listenerCleanups = [];

  function dispose() {
    isDisposed = true;
    listenerBound = false;
    while (listenerCleanups.length > 0) {
      const fn = listenerCleanups.pop();
      try { fn(); } catch {}
    }
    cancelOrAbort({ silent: true });
    restoreMvuButtons();
    try { if (typeof MKW_AutoDiagUi !== 'undefined') MKW_AutoDiagUi.dispose?.(); } catch {}
    try { if (typeof MKW_DiagAssistant !== 'undefined') MKW_DiagAssistant.dispose?.(); } catch {}
  }

  function isAutoDiagEnabled() {
    return Boolean(settings && settings.masterEnabled && settings.autoTrigger);
  }
  function isWorkshopModalOpenForAuto() {
    try {
      const doc = getTopWin().document;
      const md = doc.getElementById(MODAL_ID);
      const bd = doc.getElementById(BACKDROP_ID);
      return Boolean(md && bd && bd.classList.contains('open'));
    } catch { return false; }
  }
  function captureAutoContextBaseline() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const lastIdx = chat.length - 1;
    contextBaselineLen = chat.length;
    contextBaselineKey = lastIdx >= 0
      ? getFloorDedupeKey(ctx, lastIdx)
      : `${String(ctx?.chatId || 'default_chat')}::empty`;
    lastContextSwitchAt = Date.now();
  }
  function clearAutoWarmupTimer() {
    if (warmupTimer) { clearTimeout(warmupTimer); warmupTimer = null; }
  }
  async function runAutoWarmup(force = false) {
    if (!isAutoDiagEnabled() || isDisposed) return false;
    const key = getDiagSessionKey();
    if (!force && warmupReadyKey === key) return true;
    if (warmupPromise && warmupKey === key) return warmupPromise;
    clearAutoWarmupTimer();
    warmupKey = key;
    const p = (async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!isAutoDiagEnabled() || isDisposed || getDiagSessionKey() !== key) return false;
        const profile = typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.detectCardVariableProfile === 'function'
          ? MKW_VariableBridge.detectCardVariableProfile()
          : { isVariableCard: false, kind: 'text_card' };
        const skipText = Boolean(profile && !profile.isVariableCard && settings.skipAutoOnTextCard);
        if (!skipText) {
          await ensureSessionLoaded(false);
          if (getDiagSessionKey() !== key || !isAutoDiagEnabled() || isDisposed) return false;
        }
        warmupReadyKey = key;
        return true;
      } catch { return false; } finally {
        if (warmupKey === key) warmupPromise = null;
      }
    })();
    warmupPromise = p;
    return p;
  }
  function scheduleAutoWarmup() {
    clearAutoWarmupTimer();
    if (!isAutoDiagEnabled() || isDisposed) return;
    const key = getDiagSessionKey();
    if (warmupReadyKey === key) return;
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      if (!isAutoDiagEnabled() || isDisposed) return;
      if (getDiagSessionKey() !== key) return;
      void runAutoWarmup();
    }, AUTO_WARMUP_DELAY_MS);
  }
  function warmupAutoDiagNow() {
    if (!isAutoDiagEnabled() || isDisposed) return;
    const key = getDiagSessionKey();
    if (warmupReadyKey === key) return;
    clearAutoWarmupTimer();
    void runAutoWarmup();
  }
  function unbindAutoListener() {
    listenerBound = false;
    clearAutoWarmupTimer();
    autoRunToken += 1;
    clearPendingTimers();
    warmupKey = '';
    warmupPromise = null;
    if (activeAutoPhase === 'pre_popup' || activeAutoPhase === 'grace') {
      activeAutoPhase = 'idle';
      activeAutoFloor = -1;
      activeAutoSig = '';
      if (typeof MKW_AutoDiagPill !== 'undefined') { try { MKW_AutoDiagPill.hide(); } catch {} }
    }
    while (listenerCleanups.length > 0) {
      const fn = listenerCleanups.pop();
      try { fn(); } catch {}
    }
  }
  function bindAutoListener() {
    if (!isAutoDiagEnabled()) { unbindAutoListener(); return true; }
    if (listenerBound && !isDisposed) return true;
    isDisposed = false;
    const initCtx = typeof getSTContext === 'function' ? getSTContext() : null;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const es = initCtx?.eventSource || topWin?.eventSource;
    const et = initCtx?.event_types || topWin?.event_types || {};
    const eon = (typeof eventOn === 'function' ? eventOn : null) || topWin?.eventOn;
    if (!es?.on && typeof eon !== 'function') return false;
    listenerBound = true;
    warmupReadyKey = '';
    captureAutoContextBaseline();
    syncMvuButtonsTakeover();

    const triggerAutoForLatest = async (sourceEvent = 'message_received', eventFloorId = null) => {
      if (isDisposed) return;
      if (!settings.masterEnabled || !settings.autoTrigger) return;
      const curCtx = typeof getSTContext === 'function' ? getSTContext() : null;
      if (curCtx?.isGenerating) return;

      const floor = findTargetAiFloor(-1);
      const dedupeKey = getFloorDedupeKey(curCtx, floor);
      if (Date.now() < selfFixUntil && dedupeKey === selfFixKey) return;
      // 跳过第 0 楼开场白，且忽略对历史旧楼层的编辑重绘
      if (floor <= 0) return;
      if (typeof eventFloorId === 'number' && eventFloorId >= 0 && eventFloorId !== floor) return;
      if (diagnosedFloorKeys.has(dedupeKey)) return;

      // 严格事件门控：只有 MESSAGE_RECEIVED（AI 真正生成新回复/新 Swipe）允许发起新的自动诊断；
      // CHARACTER_MESSAGE_RENDERED 绝不单独发起新诊断（避免外部变量脚本刷新或酒馆软重载误触发请求），
      // 仅在同楼层已由 MESSAGE_RECEIVED 进入 1 秒预弹窗等待期时，用来对齐渲染完成后的 1 秒倒计时。
      if (sourceEvent === 'character_message_rendered') {
        if (dedupeKey === lastAutoFloorSig && activeAutoPhase === 'pre_popup' && activeAutoSig === dedupeKey) {
          autoRunToken += 1;
          clearPendingTimers();
        } else {
          return;
        }
      } else if (dedupeKey === lastAutoFloorSig) {
        return;
      }
      // 只响应切卡后真正新增的 AI 回复；MVU/酒馆助手重放旧消息事件一律忽略
      if (sourceEvent === 'message_received') {
        if (!contextBaselineKey) captureAutoContextBaseline();
        if (!dedupeKey || dedupeKey === contextBaselineKey) return;
        if (contextBaselineLen > 0 && Array.isArray(curCtx?.chat) && curCtx.chat.length < contextBaselineLen) return;
      }
      // AI 返回前若预热尚未完成，先等预热把画像/会话准备好，避免返回瞬间做全卡重活
      if (warmupReadyKey !== getDiagSessionKey()) {
        try { await runAutoWarmup(); } catch {}
      }

      const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
        ? MKW_VariableBridge.detectCardVariableProfile()
        : { isVariableCard: false };
      syncMvuButtonsTakeover();

      // 严格优先级 L3 & L4：纯文字卡开启跳过则静默终止；无有效轨道也静默终止
      if (!profile.isVariableCard && settings.skipAutoOnTextCard) return;
      if (!settings.enableMsgFix && !(settings.enableVarFix && profile.isVariableCard)) return;

      if (profile.isVariableCard) {
        try { ensureStatusBarForFloor(floor, { save: true, force: false }); } catch {}
      }

      lastAutoFloorSig = dedupeKey;

      if (isBusy || pendingTimers.length > 0) {
        cancelOrAbort({ silent: true });
      }

      const myToken = ++autoRunToken;
      activeAutoFloor = floor;
      activeAutoPhase = 'pre_popup';
      activeAutoSig = dedupeKey;

      // 阶段 1：正文完成后延迟 1 秒再弹出灵动胶囊
      if (prePopupDelayMs > 0) {
        const ok1 = await waitCancelable(prePopupDelayMs, myToken);
        if (!ok1) return;
      }

      // 阶段 2：弹出胶囊并给玩家 2 秒取消缓冲期（此时尚未发送任何请求）
      activeAutoPhase = 'grace';
      const halfGrace = Math.floor(graceCancelMs / 2);
      if (typeof MKW_AutoDiagPill !== 'undefined') {
        MKW_AutoDiagPill.show('countdown', '即将诊断 (2s)', {
          onCancel: () => cancelOrAbort({ silent: false }),
          onOpen: openAutoDiagPanel
        });
      }
      if (halfGrace > 0) {
        const ok2a = await waitCancelable(halfGrace, myToken);
        if (!ok2a) return;
        if (typeof MKW_AutoDiagPill !== 'undefined') {
          MKW_AutoDiagPill.updateText('即将诊断 (1s)');
        }
        const ok2b = await waitCancelable(Math.max(0, graceCancelMs - halfGrace), myToken);
        if (!ok2b) return;
      } else if (graceCancelMs > 0) {
        const ok2 = await waitCancelable(graceCancelMs, myToken);
        if (!ok2) return;
      }

      if (myToken !== autoRunToken) return;
      activeAutoPhase = 'running';

      // 阶段 3：真正发送后台诊断请求
      if (typeof MKW_AutoDiagPill !== 'undefined') {
        MKW_AutoDiagPill.show('running', '自动诊断中…', {
          onCancel: () => cancelOrAbort({ silent: false }),
          onOpen: openAutoDiagPanel
        });
      }

      await runDiagnosis({ targetFloor: floor, isAuto: true });
    };

    let lastCtxSwitchAt = 0;
    let ctxSwitchTimer = null;
    const runContextSwitch = async () => {
      if (isDisposed || !isAutoDiagEnabled()) return;
      // 切卡只做轻量状态重置；绝不在这里加载会话/扫描卡内脚本/读变量/渲染隐藏面板
      if (pendingTimers.length > 0) {
        autoRunToken += 1;
        clearPendingTimers();
        if (activeAutoPhase === 'pre_popup' || activeAutoPhase === 'grace') {
          activeAutoFloor = -1;
          activeAutoPhase = 'idle';
          activeAutoSig = '';
          if (typeof MKW_AutoDiagPill !== 'undefined') MKW_AutoDiagPill.hide();
        }
      }
      if (currentAbortCtrl || isBusy) {
        currentAbortCtrl = null;
        isBusy = false; activeRunIsCasual = false;
      }
      loadedKey = '';
      history = [];
      diagSummary = '';
      if (typeof ensureSessionSeq === 'number') ensureSessionSeq += 1;
      ensureSessionPromise = null;
      ensureSessionPromiseKey = '';
      lastAutoFloorSig = '';
      warmupReadyKey = '';
      warmupKey = '';
      captureAutoContextBaseline();
      if (isWorkshopModalOpenForAuto()) {
        warmupAutoDiagNow();
        try { onUpdateCb?.({ chatChanged: true }); } catch {}
      } else {
        scheduleAutoWarmup();
      }
    };
    const onContextSwitched = () => {
      if (isDisposed || !isAutoDiagEnabled()) return;
      const now = Date.now();
      if (ctxSwitchTimer) {
        clearTimeout(ctxSwitchTimer);
        ctxSwitchTimer = null;
      }
      if (now - lastCtxSwitchAt >= 180) {
        lastCtxSwitchAt = now;
        void runContextSwitch();
      } else {
        ctxSwitchTimer = setTimeout(() => {
          ctxSwitchTimer = null;
          lastCtxSwitchAt = Date.now();
          void runContextSwitch();
        }, 60);
      }
    };
    listenerCleanups.push(() => {
      if (ctxSwitchTimer) {
        clearTimeout(ctxSwitchTimer);
        ctxSwitchTimer = null;
      }
    });

    const onRendered = (id) => triggerAutoForLatest('character_message_rendered', typeof id === 'number' ? id : null);
    const onReceived = (id) => triggerAutoForLatest('message_received', typeof id === 'number' ? id : null);
    let boundRenderedEs = false;
    let boundReceivedEs = false;
    let boundChatEs = false;
    let boundGenEs = false;
    const onGenerationStarted = () => {
      if (isAutoDiagEnabled() && !isDisposed) warmupAutoDiagNow();
    };

    const addEs = (evName, fn) => {
      if (!es?.on || !evName) return false;
      es.on(evName, fn);
      listenerCleanups.push(() => {
        try {
          if (typeof es.removeListener === 'function') es.removeListener(evName, fn);
          else if (typeof es.off === 'function') es.off(evName, fn);
        } catch {}
      });
      return true;
    };
    const addEon = (evName, fn) => {
      if (typeof eon !== 'function' || !evName) return false;
      const ret = eon(evName, fn);
      listenerCleanups.push(() => {
        try {
          if (ret && typeof ret.stop === 'function') { ret.stop(); return; }
          const rem = (typeof eventRemoveListener === 'function' ? eventRemoveListener : null) || topWin?.eventRemoveListener;
          if (typeof rem === 'function') rem(evName, fn);
        } catch {}
      });
      return true;
    };

    try {
      if (es?.on) {
        if (et.CHARACTER_MESSAGE_RENDERED) boundRenderedEs = addEs(et.CHARACTER_MESSAGE_RENDERED, onRendered);
        if (et.MESSAGE_RECEIVED) boundReceivedEs = addEs(et.MESSAGE_RECEIVED, onReceived);
        if (et.CHAT_CHANGED) boundChatEs = addEs(et.CHAT_CHANGED, onContextSwitched);
        if (et.CHARACTER_SELECTED) addEs(et.CHARACTER_SELECTED, onContextSwitched);
        if (et.GENERATION_STARTED) boundGenEs = addEs(et.GENERATION_STARTED, onGenerationStarted);
      }
    } catch {}
    try {
      if (typeof eon === 'function') {
        if (!boundRenderedEs) addEon('character_message_rendered', onRendered);
        if (!boundReceivedEs) addEon('message_received', onReceived);
        if (!boundChatEs) addEon('chat_changed', onContextSwitched);
        if (!boundGenEs) addEon('generation_started', onGenerationStarted);
      }
    } catch {}
    try {
      if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
        const unsub = MKW_EventBus.on('host:card_changed', onContextSwitched);
        listenerCleanups.push(() => {
          try {
            if (typeof unsub === 'function') unsub();
            else if (typeof MKW_EventBus.off === 'function') MKW_EventBus.off('host:card_changed', onContextSwitched);
          } catch {}
        });
      }
    } catch {}
    try {
      if (isWorkshopModalOpenForAuto()) warmupAutoDiagNow();
      else scheduleAutoWarmup();
    } catch {}
    return true;
  }

  return {
    getSettings,
    updateSetting,
    getSelectedWbMap,
    countSelectedWbEntries,
    toggleWbEntry,
    toggleWholeWorldbook,
    clearAllWbSelections,
    estimateTokens,
    formatTokens,
    estimateReadableContextTokens,
    getSelectedWbStats,
    listDiagWorldbooks,
    loadDiagWorldbookEntries,
    autoPickWorldbookEntries,
    getCustomWbSelection,
    saveCustomWbSelection,
    ensureSessionLoaded,
    getHistory,
    getSummary: () => diagSummary,
    maybeCompressDiagMemory,
    clearHistory,
    updateUserMessage,
    retryUserMessage,
    deleteMessage,
    getCardPinNote,
    setCardPinNote,
    getIsBusy,
    getActiveRunIsCasual,
    setOnUpdate,
    runDiagnosis,
    rerunDiagnosis,
    cancelOrAbort,
    setTimingsForTest,
    syncMvuButtonsTakeover,
    restoreMvuButtons,
    applyMessageFix,
    rollbackMessageFix,
    probeLocalCosmeticAnomalies,
    hasPotentialTagAnomaly,
    stripUndercurrentForProbe,
    extractUndercurrentSpans,
    getUndercurrentFingerprint,
    isPatchTouchingUndercurrent,
    sanitizeMessageFixUndercurrent,
    collectDiagContext,
    applyVariableFix,
    rollbackVariableFix,
    parseDiagJson,
    assessRuleAuditCoverage,
    isAutoApplicableDiagFix,
    canAutoApplyVariableFix,
    getDiagMaxTries,
    isPureEjsCodeEntry,
    isTrueVariableRuleEntry,
    matchWbEntryKeywords,
    probeFloorVariableUpdateBlock,
    cleanHistoryFloorForDiag,
    getVarEditorLockedPaths,
    isPathLockedByVarEditor,
    isNonSettlementAuditEntry,
    isDiagTruncatedFinishReason,
    isCasualDiagPrompt,
    safeRefreshFloor: refreshHostFloorUi,
    mergeRemoteDiagSummary,
    bindAutoListener,
    unbindAutoListener,
    warmupAutoDiagNow,
    dispose
  };
})();
