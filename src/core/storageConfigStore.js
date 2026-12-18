// ===== src/core/storageConfigStore.js =====
// 存储层：配置缓存/读取/更新/保存、IDB 密钥合并、ST 设置同步（重构批次17自 storage.js 拆出）

let _memConfigCache = null;
let _memConfigHydrated = false;
let _lastSeedReconcileTs = 0;
let _idbConfigHydrated = false;
let _localStorageSaveFailed = false;
let _lastConfigIdbSavePromise = Promise.resolve(true);

function _fastCloneMergedConfig(m) {
  const presetsSrc = (Array.isArray(m.llmPresets) && m.llmPresets.length > 0)
    ? m.llmPresets
    : (Array.isArray(_cachedIdbPresets) ? _cachedIdbPresets : []);
  return {
    ...m,
    endpoints: Array.isArray(m.endpoints)
      ? m.endpoints.map((ep) => ({
          ...ep,
          models: Array.isArray(ep.models) ? ep.models.slice() : [],
          ...(ep.customParams && typeof ep.customParams === 'object' ? { customParams: { ...ep.customParams } } : {}),
        }))
      : DEFAULT_CONFIG.endpoints.map((e) => ({ ...e, models: [] })),
    customStandards: Array.isArray(m.customStandards) ? m.customStandards.slice() : [],
    llmPresets: presetsSrc,
    moduleRouting: m.moduleRouting ? {
      taopi: { ...m.moduleRouting.taopi },
      card_mod: { ...m.moduleRouting.card_mod },
      diag: { ...m.moduleRouting.diag },
      preset: { ...m.moduleRouting.preset },
      memory: { ...m.moduleRouting.memory },
    } : normalizeModuleRouting(null),
    casualChatRouting: m.casualChatRouting ? { ...m.casualChatRouting } : { enabled: false, api: '' },
    personaMemory: m.personaMemory ? { ...m.personaMemory } : { mode: 'local', cycleRounds: 50 },
    presetTools: m.presetTools ? { ...m.presetTools, selected: Array.isArray(m.presetTools.selected) ? m.presetTools.selected.slice() : [] } : { ...DEFAULT_CONFIG.presetTools, selected: [...DEFAULT_CONFIG.presetTools.selected] },
    cardModTools: m.cardModTools ? { ...m.cardModTools, selected: Array.isArray(m.cardModTools.selected) ? m.cardModTools.selected.slice() : [] } : { ...DEFAULT_CONFIG.cardModTools, selected: [...DEFAULT_CONFIG.cardModTools.selected] },
    context: m.context ? {
      ...m.context,
      worldbookSelections: m.context.worldbookSelections && typeof m.context.worldbookSelections === 'object'
        ? { ...m.context.worldbookSelections }
        : m.context.worldbookSelections,
    } : { ...DEFAULT_CONFIG.context },
    knowledge: m.knowledge ? { ...m.knowledge } : { ...DEFAULT_CONFIG.knowledge },
    normalPrefs: m.normalPrefs ? { ...m.normalPrefs } : { ...DEFAULT_CONFIG.normalPrefs },
    expertCardModules: m.expertCardModules ? { ...m.expertCardModules } : { ...DEFAULT_CONFIG.expertCardModules },
    album: m.album ? { ...m.album } : { ...DEFAULT_CONFIG.album },
    ui: m.ui ? { ...m.ui } : { ...DEFAULT_CONFIG.ui },
    ...(m._fieldTimestamps ? { _fieldTimestamps: { ...m._fieldTimestamps } } : {}),
  };
}

function invalidateConfigCache() {
  _memConfigHydrated = false;
  _memConfigCache = null;
  _lastSeedReconcileTs = 0;
}

function onConfigStorageEvent(ev) {
  if (!ev || !ev.key || ev.key === STORAGE_KEY) invalidateConfigCache();
}

function bindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.addEventListener !== 'function') return;
    if (typeof _tw.__mkwCfgStorageHandler === 'function') {
      try { _tw.removeEventListener('storage', _tw.__mkwCfgStorageHandler); } catch (err) { storageWarning('bindConfigStorageListener', err); }
    }
    _tw.__mkwCfgStorageHandler = onConfigStorageEvent;
    _tw.__mkwCfgStorageBound = true;
    _tw.addEventListener('storage', onConfigStorageEvent);
  } catch (err) { storageWarning('bindConfigStorageListener', err); }
}

function unbindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.removeEventListener !== 'function') return;
    const fn = _tw.__mkwCfgStorageHandler || onConfigStorageEvent;
    _tw.removeEventListener('storage', fn);
    delete _tw.__mkwCfgStorageHandler;
    _tw.__mkwCfgStorageBound = false;
  } catch (err) { storageWarning('unbindConfigStorageListener', err); }
}

bindConfigStorageListener();

function buildSlimLocalConfig(cfg) {
  return {
    ...cfg,
    llmPresets: [],
    endpoints: (cfg?.endpoints || []).map((ep) => ({
      ...ep,
      models: Array.isArray(ep.models) ? ep.models.slice(0, 60) : [],
    })),
  };
}

function loadConfig(bypassCache = false) {
  const finalizeCfg = (cfgObj) => {
    ensureScheduleSeed(cfgObj);
    _memConfigCache = deepMergeConfig(cfgObj);
    _memConfigHydrated = true;
    _lastSeedReconcileTs = Date.now();
    return _fastCloneMergedConfig(_memConfigCache);
  };
  if (!bypassCache && _memConfigHydrated && _memConfigCache && typeof _memConfigCache === 'object') {
    const now = Date.now();
    if (now - _lastSeedReconcileTs > 1500) {
      _lastSeedReconcileTs = now;
      ensureScheduleSeed(_memConfigCache);
    }
    return _fastCloneMergedConfig(_memConfigCache);
  }
  if (_localStorageSaveFailed && _memConfigCache && typeof _memConfigCache === 'object') {
    return _fastCloneMergedConfig(_memConfigCache);
  }
  const topWin = getTopWin();
  let localParsed = null;
  try {
    const raw = topWin.localStorage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') localParsed = parsed;
    }
  } catch (err) { storageWarning('loadConfig', err); }
  let remoteRaw = null;
  let remoteAllWipeBlocked = false;
  try {
    const ctx = getSTContext();
    const ext = ctx?.extensionSettings?.[EXT_ID];
    if (ext && typeof ext === 'object') {
      if (ext._tombstone && typeof ext._tombstone === 'object' && ext._tombstone.mode === 'all') {
        const meta = loadSyncLocalMeta();
        const wipedAt = Number(ext._tombstone.wipedAt) || 0;
        if (wipedAt > meta.lastAppliedTombstoneAt && ext._tombstone.deviceId !== getSyncDeviceId()) {
          remoteAllWipeBlocked = true;
        }
      }
      if (!isAllWipeTombstone(ext)) {
        remoteRaw = ext;
      }
    }
  } catch (err) { storageWarning('loadConfig', err); }

  if (remoteAllWipeBlocked) {
    return finalizeCfg(deepMergeConfig({}));
  }

  if (localParsed && remoteRaw) {
    const merged = mergeRemoteConfigWithLocal(localParsed, remoteRaw);
    const localTs = Number(localParsed._updatedAt) || 0;
    const remoteTs = extractRemoteUpdatedAt(remoteRaw);
    if (remoteTs > localTs || JSON.stringify(localParsed._fieldTimestamps) !== JSON.stringify(merged._fieldTimestamps)) {
      try {
        topWin.localStorage?.setItem(STORAGE_KEY, JSON.stringify(buildSlimLocalConfig(merged)));
      } catch (err) { storageWarning('loadConfig', err); }
    }
    return finalizeCfg(merged);
  }
  if (localParsed) {
    return finalizeCfg(deepMergeConfig(localParsed));
  }
  if (remoteRaw) {
    return finalizeCfg(mergeRemoteConfigWithLocal({}, remoteRaw));
  }
  return finalizeCfg(deepMergeConfig({}));
}

function syncConfigFromHost() {
  try {
    const ctx = getSTContext();
    const remoteRaw = ctx?.extensionSettings?.[EXT_ID];
    if (!remoteRaw || typeof remoteRaw !== 'object' || isAllWipeTombstone(remoteRaw)) {
      return { updated: false, cfg: null };
    }
    const remote = unpackRemoteConfigEnvelope(remoteRaw);
    if (!remote?.updatedAt) return { updated: false, cfg: null };
    const current = loadConfig();
    const localFT = sanitizeFieldTimestamps(current._fieldTimestamps);
    const remoteFT = remote.fieldTimestamps;
    const localTs = Number(current._updatedAt) || 0;
    const bothTracked = Object.keys(localFT).length > 0 && Object.keys(remoteFT).length > 0;
    const newerGroup = (a, b) => Object.keys(a).some((k) => a[k] > (b[k] || 0));
    const push = bothTracked ? newerGroup(localFT, remoteFT) : localTs > remote.updatedAt;
    const pull = remote.updatedAt > localTs || (bothTracked && newerGroup(remoteFT, localFT));
    if (!push && !pull) return { updated: false, cfg: null };
    const merged = mergeRemoteConfigWithLocal(current, remoteRaw);
    if (!push) _lastStSyncedJson = JSON.stringify(remoteRaw);
    saveConfig(merged, { _fromGateway: true, _skipHostWrite: !push });
    return { updated: pull, cfg: merged, published: push };
    } catch (err) {
      storageWarning('同步宿主配置', err);
    return { updated: false, cfg: null };
  }
}

function hasNonEmptyIdbEndpointData(endpoints) {
  if (!Array.isArray(endpoints) || endpoints.length === 0) return false;
  if (endpoints.length > 1) return true;
  return endpoints.some((ep) => {
    if (!ep || typeof ep !== 'object') return false;
    if (String(ep.apiKey || '').trim()) return true;
    if (Array.isArray(ep.models) && ep.models.length > 0) return true;
    const base = String(ep.baseUrl || '').trim();
    if (base && base !== 'https://api.openai.com/v1') return true;
    return false;
  });
}

function isDefaultBlankEndpoints(endpoints) {
  if (!Array.isArray(endpoints) || endpoints.length === 0) return true;
  if (endpoints.length !== 1) return false;
  const ep = endpoints[0];
  if (!ep || typeof ep !== 'object') return true;
  const hasKey = Boolean(String(ep.apiKey || '').trim());
  const hasModels = Array.isArray(ep.models) && ep.models.length > 0;
  const base = String(ep.baseUrl || '').trim();
  const isDefaultUrl = !base || base === 'https://api.openai.com/v1';
  const isDefaultId = !ep.id || ep.id === 'ep_default';
  return !hasKey && !hasModels && isDefaultUrl && isDefaultId;
}

function mergeIdbSecretsIntoConfig(targetCfg, idbCfg) {
  if (!targetCfg || typeof targetCfg !== 'object') return targetCfg;
  if (!idbCfg || typeof idbCfg !== 'object') return targetCfg;

  const next = { ...targetCfg };
  const idbEps = Array.isArray(idbCfg.endpoints) ? idbCfg.endpoints : [];
  const curEps = Array.isArray(next.endpoints) ? next.endpoints : [];

  if (idbEps.length > 0) {
    if (isDefaultBlankEndpoints(curEps) && hasNonEmptyIdbEndpointData(idbEps)) {
      next.endpoints = idbEps.map((ep) => ({
        ...ep,
        models: Array.isArray(ep?.models) ? ep.models.slice() : [],
      }));
      if (idbCfg.activeEndpointId && next.endpoints.some((e) => e && e.id === idbCfg.activeEndpointId)) {
        next.activeEndpointId = idbCfg.activeEndpointId;
      }
    } else if (curEps.length > 0) {
      const idbEpMap = new Map();
      for (const iep of idbEps) {
        if (iep && iep.id) idbEpMap.set(String(iep.id), iep);
      }
      next.endpoints = curEps.map((ep) => {
        if (!ep || typeof ep !== 'object') return ep;
        const iep = ep.id ? idbEpMap.get(String(ep.id)) : null;
        if (!iep) return ep;
        const curKey = String(ep.apiKey || '');
        const idbKey = String(iep.apiKey || '');
        const curModels = Array.isArray(ep.models) ? ep.models : [];
        const idbModels = Array.isArray(iep.models) ? iep.models : [];
        return {
          ...ep,
          apiKey: curKey || idbKey,
          models: curModels.length > 0 ? curModels : idbModels.slice(),
        };
      });
    }
  }

  if (
    (!Array.isArray(next.llmPresets) || next.llmPresets.length === 0) &&
    Array.isArray(idbCfg.llmPresets) &&
    idbCfg.llmPresets.length > 0
  ) {
    next.llmPresets = idbCfg.llmPresets;
  }

  return next;
}

async function loadConfigFromIDB() {
  try {
    const db = await openLocalDB();
    try {
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction('kv_config', 'readonly');
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        const req = tx.objectStore('kv_config').get('main_cfg');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      _idbConfigHydrated = true;
      if (rec && rec.cfg && typeof rec.cfg === 'object') {
        if (Array.isArray(rec.cfg.llmPresets) && (rec.cfg.llmPresets.length > 0 || !Array.isArray(_cachedIdbPresets))) {
          _cachedIdbPresets = rec.cfg.llmPresets;
        }
        const mergedIdb = deepMergeConfig(rec.cfg);
        ensureScheduleSeed(mergedIdb);
        if (_memConfigCache && typeof _memConfigCache === 'object') {
          const nextMem = mergeIdbSecretsIntoConfig(_memConfigCache, mergedIdb);
          _memConfigCache = deepMergeConfig(nextMem);
          _memConfigHydrated = true;
        }
        return mergedIdb;
      }
    } finally {
      }
  } catch (err) { storageWarning('loadConfigFromIDB', err); }
  return null;
}

async function hydrateConfigFromIDB() {
  return loadConfigFromIDB();
}

async function persistConfigToIDB(cfgObj) {
  if (Array.isArray(cfgObj?.llmPresets) && (_idbConfigHydrated || cfgObj.llmPresets.length > 0)) {
    _cachedIdbPresets = cfgObj.llmPresets;
  }
  try {
    const db = await openLocalDB();
    try {
      let persistedCfg = cfgObj;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv_config', 'readwrite');
        const store = tx.objectStore('kv_config');
        const commitWrite = (finalCfg) => {
          persistedCfg = finalCfg;
          if (Array.isArray(finalCfg?.llmPresets) && (_idbConfigHydrated || finalCfg.llmPresets.length > 0)) {
            _cachedIdbPresets = finalCfg.llmPresets;
          }
          store.put({ key: 'main_cfg', updatedAt: Date.now(), cfg: finalCfg });
        };
        if (!_idbConfigHydrated) {
          const getReq = store.get('main_cfg');
          getReq.onsuccess = () => {
            const existingRec = getReq.result;
            const merged = (existingRec && existingRec.cfg && typeof existingRec.cfg === 'object')
              ? mergeIdbSecretsIntoConfig(cfgObj, existingRec.cfg)
              : cfgObj;
            commitWrite(merged);
          };
          getReq.onerror = () => {
            commitWrite(cfgObj);
          };
        } else {
          commitWrite(cfgObj);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
      if (!_idbConfigHydrated && persistedCfg !== cfgObj && _memConfigCache && typeof _memConfigCache === 'object') {
        _memConfigCache = deepMergeConfig(mergeIdbSecretsIntoConfig(_memConfigCache, persistedCfg));
      }
      return true;
    } finally {
      }
  } catch (err) {
    storageWarning('写入配置数据库', err);
    return false;
  }
}

function updateConfig(mutator, { reason = '', sync = true, fieldGroup = '' } = {}) {
  const cachedSnap = (_memConfigCache && typeof _memConfigCache === 'object') ? _memConfigCache : null;
  // loadConfig() 返回的就是 deepMergeConfig 生成的全新副本，无需再次深合并（避免每次改配置多跑一遍深拷贝）
  const draft = loadConfig();

  // 防竞态保护：确保已水合的本机 apiKey / models / llmPresets 绝不因缓存失效而意外丢失
  if (cachedSnap && Array.isArray(cachedSnap.endpoints) && Array.isArray(draft.endpoints)) {
    const cachedEpMap = new Map();
    for (const cep of cachedSnap.endpoints) {
      if (cep && cep.id) cachedEpMap.set(String(cep.id), cep);
    }
    draft.endpoints = draft.endpoints.map((ep) => {
      const cep = ep && ep.id ? cachedEpMap.get(String(ep.id)) : null;
      if (!cep) return ep;
      return {
        ...ep,
        apiKey: ep.apiKey || String(cep.apiKey || ''),
        models: (Array.isArray(ep.models) && ep.models.length > 0)
          ? ep.models
          : (Array.isArray(cep.models) ? cep.models.slice() : []),
      };
    });
  }
  if (!Array.isArray(draft.llmPresets) || draft.llmPresets.length === 0) {
    if (Array.isArray(cachedSnap?.llmPresets) && cachedSnap.llmPresets.length > 0) {
      draft.llmPresets = cachedSnap.llmPresets;
    } else if (Array.isArray(_cachedIdbPresets) && _cachedIdbPresets.length > 0) {
      draft.llmPresets = _cachedIdbPresets;
    }
  }

  const prevUpdatedAt = Math.max(Number(draft._updatedAt) || 0, Number(_memConfigCache?._updatedAt) || 0);
  let nextDraft = draft;
  if (typeof mutator === 'function') {
    const res = mutator(draft);
    if (res && typeof res === 'object' && res !== draft) {
      nextDraft = res;
    }
  } else if (mutator && typeof mutator === 'object') {
    Object.assign(draft, mutator);
  }

  const nextTs = nextMonotonicUpdatedAt(prevUpdatedAt);
  nextDraft._updatedAt = nextTs;
  const canonicalFieldGroup = normalizeSyncFieldGroup(fieldGroup);
  if (canonicalFieldGroup) {
    nextDraft._fieldTimestamps = {
      ...sanitizeFieldTimestamps(nextDraft._fieldTimestamps),
      [canonicalFieldGroup]: nextTs,
    };
  }

  saveConfig(nextDraft, { _fromGateway: true, sync, reason });
  return deepMergeConfig(nextDraft);
}

function saveConfig(cfg, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  if (cfg && typeof cfg === 'object') {
    const validSeed = normalizeScheduleSeed(cfg.scheduleSeed);
    if (validSeed === null) {
      const existing = normalizeScheduleSeed(_memConfigCache?.scheduleSeed);
      cfg.scheduleSeed = existing !== null ? existing : generateScheduleSeed();
    } else {
      cfg.scheduleSeed = validSeed;
    }
    if (!options._fromGateway) {
      cfg._updatedAt = nextMonotonicUpdatedAt(
        Math.max(Number(cfg._updatedAt) || 0, Number(_memConfigCache?._updatedAt) || 0)
      );
    }
  }
  const topWin = getTopWin();
  // 精简写入 localStorage（把体积大的 llmPresets 与长 models 列表留给 IndexedDB，绝不与可视化前端等其他脚本争抢 localStorage 配额）
  const slimCfg = buildSlimLocalConfig(cfg);
  const payloadStr = JSON.stringify(slimCfg);
  let savedLocal = false;
  try {
    const ls = topWin.localStorage;
    if (ls) {
      ls.setItem(STORAGE_KEY, payloadStr);
      savedLocal = ls.getItem(STORAGE_KEY) !== null;
    }
  } catch (err) { storageWarning('saveConfig', err); }
  // 完整配置（含全部外置预设、完整模型列表与 API Key）存独立 IndexedDB
  const idbPromise = persistConfigToIDB(cfg);
  _lastConfigIdbSavePromise = idbPromise;
  _localStorageSaveFailed = !savedLocal;
  _memConfigCache = deepMergeConfig(cfg || {});
  _memConfigHydrated = true;
  if (!savedLocal) {
    Promise.resolve(idbPromise).then((savedIdb) => {
      if (!savedIdb) {
        try {
          if (typeof window.__mkwOnConfigSaveFailed === 'function') {
            window.__mkwOnConfigSaveFailed();
          } else if (typeof getTopWin === 'function' && typeof getTopWin().__mkwOnConfigSaveFailed === 'function') {
            getTopWin().__mkwOnConfigSaveFailed();
          }
        } catch (err) { storageWarning('saveConfig', err); }
      }
    }).catch((err) => storageWarning('saveConfig', err));
  }
  if (!options._skipHostWrite) {
    try {
      const ctx = getSTContext();
      if (ctx && ctx.extensionSettings) {
        const curExt = ctx.extensionSettings[EXT_ID];
        let envelopeCfg = cfg;
        if (curExt && typeof curExt === 'object' && !(typeof isAllWipeTombstone === 'function' && isAllWipeTombstone(curExt))) {
          try {
            if (typeof mergeRemoteConfigWithLocal === 'function') envelopeCfg = mergeRemoteConfigWithLocal(cfg, curExt);
          } catch (err) { storageWarning('saveConfig', err); }
        }
        const envelope = buildStSettingsEnvelope(envelopeCfg, {
          updatedAt: envelopeCfg?._updatedAt,
          fieldTimestamps: envelopeCfg?._fieldTimestamps,
          cloudState: curExt && typeof curExt === 'object' ? curExt.cloudState : undefined,
        });
        const existingTombstone = (curExt && typeof curExt === 'object' && curExt._tombstone && typeof curExt._tombstone === 'object')
          ? sanitizeSyncValue(curExt._tombstone)
          : null;
        const nextExt = (curExt && typeof curExt === 'object' && curExt._syncSchema === SYNC_SCHEMA_VERSION)
          ? { ...curExt, ...envelope }
          : envelope;
        if (existingTombstone) {
          nextExt._tombstone = existingTombstone;
        }
        ctx.extensionSettings[EXT_ID] = nextExt;
        if (options.sync !== false && typeof ctx.saveSettingsDebounced === 'function') {
          scheduleStSettingsSync(nextExt);
        }
      }
    } catch (err) { storageWarning('saveConfig', err); }
  }
  return savedLocal;
}

let _stSettingsSyncTimer = null;
let _lastStSyncedJson = '';
const ST_SETTINGS_SYNC_DEBOUNCE_MS = 4000;

function cancelPendingStSettingsSync(resetSyncedState = false) {
  if (_stSettingsSyncTimer !== null) {
    try { clearTimeout(_stSettingsSyncTimer); } catch (err) { storageWarning('cancelPendingStSettingsSync', err); }
    _stSettingsSyncTimer = null;
  }
  if (resetSyncedState) {
    _lastStSyncedJson = '';
  }
}

function flushPendingStSettingsSync() {
  try {
    const hadTimer = _stSettingsSyncTimer !== null;
    if (hadTimer) {
      cancelPendingStSettingsSync(false);
    }
    const liveCtx = getSTContext();
    if (!liveCtx || !liveCtx.extensionSettings || typeof liveCtx.saveSettingsDebounced !== 'function') {
      return false;
    }
    const current = liveCtx.extensionSettings[EXT_ID];
    if (!current || typeof current !== 'object') return false;
    const liveJson = JSON.stringify(current);
    if (!hadTimer && liveJson === _lastStSyncedJson) return false;
    liveCtx.saveSettingsDebounced();
    _lastStSyncedJson = liveJson;
    return true;
  } catch (err) {
    storageWarning('提交宿主配置', err);
    return false;
  }
}

function scheduleStSettingsSync(sanitized) {
  // 性能修复：不再在每次配置写入时同步 JSON.stringify 整个配置信封（参数保留以兼容旧调用），
  // 改由 4 秒防抖定时器内比对当前扩展设置与上次已同步快照，等价去重且零交互卡顿。
  void sanitized;
  cancelPendingStSettingsSync();
  _stSettingsSyncTimer = setTimeout(() => {
    _stSettingsSyncTimer = null;
    try {
      const liveCtx = getSTContext();
      if (!liveCtx || !liveCtx.extensionSettings || typeof liveCtx.saveSettingsDebounced !== 'function') return;
      if (liveCtx.isGenerating) {
        scheduleStSettingsSync();
        return;
      }
      const current = liveCtx.extensionSettings[EXT_ID];
      if (!current || typeof current !== 'object') return;
      const liveJson = JSON.stringify(current);
      if (liveJson === _lastStSyncedJson) return;
      liveCtx.saveSettingsDebounced();
      _lastStSyncedJson = liveJson;
    } catch (err) { storageWarning('scheduleStSettingsSync', err); }
  }, ST_SETTINGS_SYNC_DEBOUNCE_MS);
  if (typeof _stSettingsSyncTimer?.unref === 'function') {
    try { _stSettingsSyncTimer.unref(); } catch (err) { storageWarning('scheduleStSettingsSync', err); }
  }
}
