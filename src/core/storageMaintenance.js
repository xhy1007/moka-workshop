// ===== src/core/storageMaintenance.js =====
// 存储层：本地清空/IDB 数据库删除、远端墓碑与云端状态同步、存储占用估算（重构批次19自 storage.js 拆出）

const MKW_OWNED_LS_PREFIXES = [
  'st_tongren_taopi_',
  'st_moka_',
  'st_mkw_',
  'mkw_',
  'trtp_wn_',
];

function isMkwOwnedStorageKey(k) {
  const s = String(k || '');
  return MKW_OWNED_LS_PREFIXES.some((p) => s.startsWith(p));
}

function estimateWorkshopStorageBreakdown() {
  const res = { chatBytes: 0, albumKbBytes: 0, snapUpdBytes: 0, apiBytes: 0, totalBytes: 0, keyCount: 0 };
  try {
    const ls = getTopWin()?.localStorage;
    if (ls) {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (!k || !isMkwOwnedStorageKey(k)) continue;
        const val = ls.getItem(k) || '';
        const sz = (k.length + val.length) * 2;
        res.keyCount++;
        if (k === STORAGE_KEY) {
          res.apiBytes += sz;
        } else if (k.startsWith('st_moka_chat_') || k.startsWith('st_moka_diag_') || k.startsWith('st_moka_scoped_') || k.startsWith('st_moka_persona_') || k.startsWith('mkw_')) {
          res.chatBytes += sz;
        } else if (k.startsWith('st_moka_external_kb_')) {
          res.albumKbBytes += sz;
        } else {
          res.snapUpdBytes += sz;
        }
      }
    }
    res.totalBytes = res.chatBytes + res.albumKbBytes + res.snapUpdBytes + res.apiBytes;
  } catch (err) { storageWarning('estimateWorkshopStorageBreakdown', err); }
  return res;
}

function deleteIdbDatabaseSafe(dbName) {
  return new Promise((resolve) => {
    try {
      const idb = getTopWin()?.indexedDB || globalThis.indexedDB;
      if (!idb || typeof idb.deleteDatabase !== 'function') return resolve(false);
      const req = idb.deleteDatabase(dbName);
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      req.onsuccess = () => done(true);
      req.onerror = () => done(false);
      req.onblocked = () => done(true);
      setTimeout(() => done(true), 1500);
    } catch {
      resolve(false);
    }
  });
}

async function wipeAllWorkshopLocalData({ keepApi = true, _fromRemoteTombstone = false } = {}) {
  const prevSuppress = _suppressCloudPublish;
  _suppressCloudPublish = true;
  let removedLsKeys = 0;
  const dbNames = [
    typeof SNAPSHOT_DB_NAME === 'string' ? SNAPSHOT_DB_NAME : 'ST_Tongren_Taopi_DB_v1',
    typeof ALBUM_DB_NAME === 'string' ? ALBUM_DB_NAME : 'ST_Moka_Album_DB_v1',
    'ST_Moka_Updater_DB_v1',
  ];
  try {
    const deviceId = getSyncDeviceId();
    const existingMeta = loadSyncLocalMeta();
    let existingRemoteTs = 0;
    let existingTombTs = 0;
    try {
      const ext = getSTContext()?.extensionSettings?.[EXT_ID];
      existingRemoteTs = Math.max(extractRemoteUpdatedAt(ext), Number(ext?._updatedAt) || 0);
      existingTombTs = Number(ext?._tombstone?.wipedAt) || 0;
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    let preservedApi = null;
    if (keepApi) {
      try {
        const cur = loadConfig();
        if (cur && typeof cur === 'object') {
          const deepClone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
          preservedApi = {
            apiMode: cur.apiMode,
            activeEndpointId: cur.activeEndpointId,
            endpoints: Array.isArray(cur.endpoints) ? deepClone(cur.endpoints) : undefined,
            stProfileId: cur.stProfileId,
            activeLlmPresetId: cur.activeLlmPresetId,
            applyStPromptRegex: cur.applyStPromptRegex,
            jbToolSink: cur.jbToolSink,
            jbTrimRolls: cur.jbTrimRolls,
            llmPresets: Array.isArray(cur.llmPresets) ? deepClone(cur.llmPresets) : undefined,
            moduleRouting: cur.moduleRouting && typeof cur.moduleRouting === 'object' ? deepClone(cur.moduleRouting) : undefined,
            casualChatRouting: cur.casualChatRouting && typeof cur.casualChatRouting === 'object' ? deepClone(cur.casualChatRouting) : undefined,
          };
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    const wipedAt = !_fromRemoteTombstone
      ? nextMonotonicUpdatedAt(Math.max(
          existingMeta.lastAppliedTombstoneAt || 0,
          existingRemoteTs,
          existingTombTs,
          Number(_memConfigCache?._updatedAt) || 0,
        ))
      : (existingMeta.lastAppliedTombstoneAt || 0);

    // 同步清理内存与本地存储（确保远端墓碑触发时在任何 await 之前即刻生效，零脏读/零回弹）
    try { if (typeof MKW_Updater !== 'undefined') MKW_Updater.dispose?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try {
      if (typeof MKW_Personas !== 'undefined') {
        MKW_Personas.clearPantryAndDiary?.();
        MKW_Personas.clearLastTurnSig?.('all');
      }
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof MKW_BackstageLedger !== 'undefined') MKW_BackstageLedger.clear?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof closeSharedLocalDB === 'function') closeSharedLocalDB(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof closeSharedAlbumDB === 'function') closeSharedAlbumDB(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.clearAll?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof clearApiDiagLogs === 'function') clearApiDiagLogs(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    // 清空模块内全部内存缓存（人设记忆/预设/快照/配置缓存/云端轻状态缓存）
    try {
      for (const k of Object.keys(PERSONA_MEM_CACHE)) delete PERSONA_MEM_CACHE[k];
      for (const k of Object.keys(PERSONA_LONG_CACHE)) delete PERSONA_LONG_CACHE[k];
      _hydratedPersonaIds.clear();
      _personaMemHydratedOnce = false;
      cancelIdlePersonaHydration();
      _cachedIdbPresets = null;
      _originBackupsMetaCache = null;
      _originBackupsMetaPromise = null;
      _externalKbEpoch += 1;
      _loadExternalKbPromise = null;
      _localStorageSaveFailed = false;
      _cloudStateCache = Object.create(null);
      invalidateConfigCache();
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    // 1. 删除本脚本专属 localStorage / sessionStorage 键（绝不碰酒馆本体键）
    const hosts = [];
    try { const tw = getTopWin(); if (tw) hosts.push(tw); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    if (typeof window !== 'undefined' && !hosts.includes(window)) hosts.push(window);
    for (const h of hosts) {
      try {
        const ls = h.localStorage;
        if (ls) {
          const toDel = [];
          for (let i = 0; i < ls.length; i++) {
            const k = ls.key(i);
            if (k && isMkwOwnedStorageKey(k)) toDel.push(k);
          }
          toDel.forEach((k) => { try { ls.removeItem(k); removedLsKeys++; } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); } });
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        const ss = h.sessionStorage;
        if (ss) {
          const toDelS = [];
          for (let i = 0; i < ss.length; i++) {
            const k = ss.key(i);
            if (k && isMkwOwnedStorageKey(k)) toDelS.push(k);
          }
          toDelS.forEach((k) => { try { ss.removeItem(k); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); } });
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 保留本机 deviceId 与已应用的墓碑时间戳（防止本机重复应用或误判）
    try { getTopWin()?.localStorage?.setItem(SYNC_DEVICE_ID_KEY, deviceId); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    saveSyncLocalMeta({
      lastSyncAt: 0,
      lastAppliedTombstoneAt: wipedAt,
      cloudTimestamps: {},
    });

    // 清空待同步的酒馆宿主设置定时器并重置上次同步快照，防止旧定时器在清理后触发
    cancelPendingStSettingsSync(true);

    // 1.5 若选择保留 API，在任何 await 之前先同步恢复内存缓存与精简 localStorage（暂不打开 IDB 以免与删库竞态）
    // 防止 syncAllCloudStateFromHost() 触发远端 data_only 墓碑后，同步调用 loadConfig() 回退读到宿主已脱敏的空 apiKey
    const cleanApiCfg = (keepApi && preservedApi)
      ? (() => {
          const next = deepMergeConfig({});
          Object.keys(preservedApi).forEach((k) => {
            if (preservedApi[k] !== undefined) next[k] = preservedApi[k];
          });
          next._updatedAt = wipedAt || nextMonotonicUpdatedAt(0);
          return next;
        })()
      : null;
    if (cleanApiCfg) {
      try {
        const slimApiStr = JSON.stringify(buildSlimLocalConfig(cleanApiCfg));
        getTopWin()?.localStorage?.setItem(STORAGE_KEY, slimApiStr);
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        _memConfigCache = deepMergeConfig(cleanApiCfg);
        _memConfigHydrated = true;
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 2. 异步清理羁绊与物理删除本脚本 3 个独立 IndexedDB 数据库
    try {
      if (typeof MKW_Personas !== 'undefined') {
        await MKW_Personas.clearAllBonds?.();
      }
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    await Promise.all(dbNames.map((n) => deleteIdbDatabaseSafe(n)));
    _idbConfigHydrated = true;

    if (!cleanApiCfg) {
      try { invalidateConfigCache(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 3. 删库完成后将完整保留 API 配置（含 llmPresets/models）落盘至新建 IDB
    if (_fromRemoteTombstone) {
      // 远端墓碑同步触发：绝不回写 ctx.extensionSettings[EXT_ID]
      if (cleanApiCfg) {
        try {
          saveConfig(cleanApiCfg, { _fromGateway: true, sync: false, _skipHostWrite: true });
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }
    } else {
      const tombstone = {
        wipedAt,
        mode: keepApi ? 'data_only' : 'all',
        deviceId,
      };
      if (cleanApiCfg) {
        try {
          saveConfig(cleanApiCfg, { _fromGateway: true, sync: false, _skipHostWrite: true });
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }

      const stContexts = [];
      try {
        if (typeof SillyTavern !== 'undefined' && typeof SillyTavern?.getContext === 'function') {
          const c1 = SillyTavern.getContext();
          if (c1) stContexts.push(c1);
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        const c2 = getTopWin()?.SillyTavern?.getContext?.();
        if (c2 && !stContexts.includes(c2)) stContexts.push(c2);
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

      const primaryExtKey = (typeof EXT_ID === 'string' && EXT_ID) ? EXT_ID : 'st-waneng-assistant';
      const legacyExtKeys = primaryExtKey === 'st-waneng-assistant' ? [] : ['st-waneng-assistant'];

      for (const ctx of stContexts) {
        try {
          if (ctx.extensionSettings && typeof ctx.extensionSettings === 'object') {
            for (const lek of legacyExtKeys) {
              if (Object.prototype.hasOwnProperty.call(ctx.extensionSettings, lek)) {
                delete ctx.extensionSettings[lek];
              }
            }
            if (!keepApi) {
              ctx.extensionSettings[primaryExtKey] = {
                _syncSchema: SYNC_SCHEMA_VERSION,
                _deviceId: deviceId,
                _updatedAt: wipedAt,
                _tombstone: tombstone,
                cfg: null,
                cloudState: {},
              };
            } else {
              const apiEnvelope = buildStSettingsEnvelope(cleanApiCfg || deepMergeConfig({}), {
                updatedAt: wipedAt,
                cloudState: {},
              });
              apiEnvelope._tombstone = tombstone;
              apiEnvelope.cloudState = {};
              ctx.extensionSettings[primaryExtKey] = apiEnvelope;
            }
          }
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }

      const flushed = flushPendingStSettingsSync();
      if (!flushed) {
        for (const ctx of stContexts) {
          try { ctx.saveSettingsDebounced?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
        }
      }
    }
  } finally {
    _suppressCloudPublish = prevSuppress;
  }

  try { if (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.resetMemoryCache === 'function') MKW_Undercurrent.resetMemoryCache(); } catch {}
  return { ok: true, keepApi: Boolean(keepApi), removedLsKeys, deletedDbs: dbNames };
}

function applyRemoteTombstoneIfNeeded() {
  try {
    const ctx = getSTContext();
    const remote = ctx?.extensionSettings?.[EXT_ID];
    const tomb = remote && typeof remote === 'object' ? remote._tombstone : null;
    if (!tomb || typeof tomb !== 'object') return { applied: false };
    const wipedAt = Number(tomb.wipedAt) || 0;
    const mode = tomb.mode === 'data_only' ? 'data_only' : 'all';
    const remoteDev = typeof tomb.deviceId === 'string' ? tomb.deviceId : '';
    const meta = loadSyncLocalMeta();
    if (wipedAt > meta.lastAppliedTombstoneAt && remoteDev !== getSyncDeviceId()) {
      meta.lastAppliedTombstoneAt = wipedAt;
      saveSyncLocalMeta(meta);
      wipeAllWorkshopLocalData({
        keepApi: mode === 'data_only',
        _fromRemoteTombstone: true,
      }).catch((err) => storageWarning('applyRemoteTombstoneIfNeeded', err));
      return { applied: true, mode, wipedAt };
    }
  } catch (err) { storageWarning('applyRemoteTombstoneIfNeeded', err); }
  return { applied: false };
}

function syncAllCloudStateFromHost() {
  const tombRes = applyRemoteTombstoneIfNeeded();
  if (tombRes.applied) {
    return {
      tombstoneApplied: true,
      mode: tombRes.mode,
      wipedAt: tombRes.wipedAt,
      updated: true,
    };
  }

  const cfgRes = syncConfigFromHost();
  const cfgUpdated = Boolean(cfgRes && cfgRes.updated);
  const updatedSlices = [];

  try {
    const ctx = getSTContext();
    const remoteExt = ctx?.extensionSettings?.[EXT_ID];
    const remoteCloud = remoteExt && typeof remoteExt === 'object' ? remoteExt.cloudState : null;
    const tombWipedAt = (remoteExt && typeof remoteExt === 'object' && remoteExt._tombstone && typeof remoteExt._tombstone === 'object')
      ? clampSyncTimestamp(remoteExt._tombstone.wipedAt)
      : 0;
    if (remoteCloud && typeof remoteCloud === 'object' && !Array.isArray(remoteCloud)) {
      const meta = loadSyncLocalMeta();
      const watermarkTs = Math.max(tombWipedAt, clampSyncTimestamp(meta.lastAppliedTombstoneAt));
      const isSliceAllowed = (sliceObj) => {
        if (!sliceObj || typeof sliceObj !== 'object') return false;
        const ts = clampSyncTimestamp(sliceObj.updatedAt);
        if (watermarkTs > 0 && ts < watermarkTs) return false;
        return true;
      };
      const prevSuppress = _suppressCloudPublish;
      _suppressCloudPublish = true;
      try {
        if (isSliceAllowed(remoteCloud.personaEss)) {
          const ts = clampSyncTimestamp(remoteCloud.personaEss.updatedAt);
          const clampedSlice = { ...remoteCloud.personaEss, updatedAt: ts };
          if (mergeRemotePersonaEssence(clampedSlice)) {
            updatedSlices.push('personaEss');
          }
          if (ts > (meta.cloudTimestamps.personaEss || 0)) {
            meta.cloudTimestamps.personaEss = ts;
            _cloudStateCache.personaEss = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.personaEss.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.bonds)) {
          const ts = clampSyncTimestamp(remoteCloud.bonds.updatedAt);
          const clampedSlice = { ...remoteCloud.bonds, updatedAt: ts };
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.mergeRemoteBonds === 'function') {
            try {
              if (MKW_Personas.mergeRemoteBonds(clampedSlice)) {
                updatedSlices.push('bonds');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.bonds || 0)) {
            meta.cloudTimestamps.bonds = ts;
            _cloudStateCache.bonds = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.bonds.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.ledger)) {
          const ts = clampSyncTimestamp(remoteCloud.ledger.updatedAt);
          const clampedSlice = { ...remoteCloud.ledger, updatedAt: ts };
          if (typeof MKW_BackstageLedger !== 'undefined' && typeof MKW_BackstageLedger.mergeRemoteLedger === 'function') {
            try {
              if (MKW_BackstageLedger.mergeRemoteLedger(clampedSlice)) {
                updatedSlices.push('ledger');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.ledger || 0)) {
            meta.cloudTimestamps.ledger = ts;
            _cloudStateCache.ledger = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.ledger.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.diagSummary)) {
          const ts = clampSyncTimestamp(remoteCloud.diagSummary.updatedAt);
          const clampedSlice = { ...remoteCloud.diagSummary, updatedAt: ts };
          if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.mergeRemoteDiagSummary === 'function') {
            try {
              if (MKW_AutoDiag.mergeRemoteDiagSummary(clampedSlice)) {
                updatedSlices.push('diagSummary');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.diagSummary || 0)) {
            meta.cloudTimestamps.diagSummary = ts;
            _cloudStateCache.diagSummary = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.diagSummary.data) };
          }
        }
      } finally {
        _suppressCloudPublish = prevSuppress;
      }
      meta.lastSyncAt = Date.now();
      saveSyncLocalMeta(meta);
    } else {
      const meta = loadSyncLocalMeta();
      meta.lastSyncAt = Date.now();
      saveSyncLocalMeta(meta);
    }
  } catch (err) {
    storageWarning('syncAllCloudStateFromHost', err);
  }

  const anySliceUpdated = updatedSlices.length > 0;
  return {
    tombstoneApplied: false,
    updated: Boolean(cfgUpdated || anySliceUpdated),
    cfg: cfgRes ? cfgRes.cfg : null,
    updatedSlices,
  };
}
