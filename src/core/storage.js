  // ===== src/storage.js =====
/**
 * 配置持久化（localStorage + SillyTavern extensionSettings 同步）
 * 以及独立 IndexedDB（存放外挂同人知识库与多书操作回滚快照）
 */

function getTopWin() {
  const wins = [window];
  let cur = window;
  while (true) {
    try {
      if (!cur.parent || cur.parent === cur) break;
      cur = cur.parent;
      void cur.document;
      wins.push(cur);
    } catch {
      break;
    }
  }
  const rev = wins.reverse();
  return rev.find((w) => {
    try {
      return Boolean(w.document?.getElementById('chat') || w.SillyTavern?.getContext);
    } catch {
      return false;
    }
  }) || rev[0] || window;
}

function getSTContext() {
  const topWin = getTopWin();
  try {
    if (typeof SillyTavern !== 'undefined' && typeof SillyTavern.getContext === 'function') {
      return SillyTavern.getContext();
    }
  } catch {}
  try {
    if (topWin.SillyTavern && typeof topWin.SillyTavern.getContext === 'function') {
      return topWin.SillyTavern.getContext();
    }
  } catch {}
  return null;
}

let _cachedIdbPresets = null;

function normalizeModuleRouting(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const normMem = (val, defMode) => (['ai', 'local', 'disabled'].includes(val) ? val : defMode);
  const normRounds = (val, defVal) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 && n <= 100 ? Math.round(n) : defVal;
  };
  const tp = r.taopi && typeof r.taopi === 'object' ? r.taopi : {};
  const cm = r.card_mod && typeof r.card_mod === 'object' ? r.card_mod : {};
  const dg = r.diag && typeof r.diag === 'object' ? r.diag : {};
  const pr = r.preset && typeof r.preset === 'object' ? r.preset : {};
  const mm = r.memory && typeof r.memory === 'object' ? r.memory : {};
  return {
    taopi: {
      api: typeof tp.api === 'string' ? tp.api : '',
      preset: typeof tp.preset === 'string' ? tp.preset : '',
    },
    card_mod: {
      api: typeof cm.api === 'string' ? cm.api : '',
      preset: typeof cm.preset === 'string' ? cm.preset : '',
      memMode: normMem(cm.memMode, 'disabled'),
      keepRounds: normRounds(cm.keepRounds, 25),
    },
    diag: {
      api: typeof dg.api === 'string' ? dg.api : '',
      preset: typeof dg.preset === 'string' ? dg.preset : '',
      memMode: normMem(dg.memMode, 'disabled'),
      keepRounds: normRounds(dg.keepRounds, 15),
    },
    preset: {
      api: typeof pr.api === 'string' ? pr.api : '',
      preset: typeof pr.preset === 'string' ? pr.preset : '',
      memMode: normMem(pr.memMode, 'disabled'),
      keepRounds: normRounds(pr.keepRounds, 25),
    },
    memory: {
      api: typeof mm.api === 'string' ? mm.api : '',
      preset: typeof mm.preset === 'string' ? mm.preset : '',
    },
  };
}

function deepMergeConfig(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const endpoints = Array.isArray(s.endpoints) && s.endpoints.length > 0
    ? s.endpoints.map((ep, idx) => ({
        id: ep.id || `ep_${idx}`,
        name: String(ep.name || String(idx + 1)),
        baseUrl: String(ep.baseUrl || '').trim(),
        apiKey: String(ep.apiKey || ''),
        model: String(ep.model || '').trim(),
        models: Array.isArray(ep.models) ? ep.models.map(String).filter(Boolean) : [],
        temperature: Number.isFinite(Number(ep.temperature)) ? Number(ep.temperature) : 1,
        maxTokens: Number.isFinite(Number(ep.maxTokens)) ? Number(ep.maxTokens) : 65536,
        stream: ep.stream !== false,
        sendTemperature: ep.sendTemperature !== false,
      }))
    : DEFAULT_CONFIG.endpoints.map((e) => ({ ...e, models: [] }));

  const activeEndpointId = endpoints.some((e) => e.id === s.activeEndpointId)
    ? s.activeEndpointId
    : endpoints[0].id;

  const rawSel = s.context?.worldbookSelections;
  const worldbookSelections = (rawSel && typeof rawSel === 'object' && !Array.isArray(rawSel))
    ? rawSel
    : null;

  return {
    ...DEFAULT_CONFIG,
    ...s,
    workMode: s.workMode === 'card_mod' ? 'card_mod' : 'taopi',
    cardModSubMode: s.cardModSubMode === 'expert' ? 'expert' : 'normal',
    apiMode: s.apiMode === 'profile' ? 'profile' : 'custom',
    activeEndpointId,
    endpoints,
    customStandards: Array.isArray(s.customStandards) ? s.customStandards : [],
    activeLlmPresetId: (() => {
      const rawId = typeof s.activeLlmPresetId === 'string' ? s.activeLlmPresetId.trim() : '';
      if (!rawId && s.jbToolSink === false) return 'none';
      return rawId || '__builtin_jb__';
    })(),
    applyStPromptRegex: Boolean(s.applyStPromptRegex),
    llmPresets: Array.isArray(s.llmPresets) && s.llmPresets.length > 0
      ? s.llmPresets
      : (Array.isArray(_cachedIdbPresets) ? _cachedIdbPresets : []),
    moduleRouting: normalizeModuleRouting(s.moduleRouting),
    casualChatRouting: typeof normalizeCasualChatRouting === 'function' ? normalizeCasualChatRouting(s.casualChatRouting) : { enabled: Boolean(s.casualChatRouting?.enabled), api: String(s.casualChatRouting?.api || '').trim(), routerMode: 'local' },
    personaMemory: (() => {
      const pm = s.personaMemory && typeof s.personaMemory === 'object' ? s.personaMemory : {};
      const n = Number(pm.cycleRounds);
      return {
        mode: pm.mode === 'ai' ? 'ai' : 'local',
        cycleRounds: Number.isFinite(n) && n >= 1 && n <= 200 ? Math.round(n) : 50,
      };
    })(),
    diagFastMode: Boolean(s.diagFastMode),
    presetTools: (() => {
      const defPt = DEFAULT_CONFIG.presetTools;
      const rawPt = s.presetTools && typeof s.presetTools === 'object' ? s.presetTools : {};
      const rawMax = Number(rawPt.maxRounds);
      const maxRounds = Number.isFinite(rawMax) && rawMax >= 0 && rawMax <= 99 ? Math.round(rawMax) : defPt.maxRounds;
      const selected = Array.isArray(rawPt.selected)
        ? Array.from(new Set(rawPt.selected.map(String).filter(Boolean)))
        : [...defPt.selected];
      return {
        enabled: Boolean(rawPt.enabled),
        maxRounds,
        selected,
      };
    })(),
    context: {
      ...DEFAULT_CONFIG.context,
      ...(s.context && typeof s.context === 'object' ? s.context : {}),
      worldbookSelections,
    },
    knowledge: {
      ...DEFAULT_CONFIG.knowledge,
      ...(s.knowledge && typeof s.knowledge === 'object' ? s.knowledge : {}),
    },
    normalPrefs: {
      ...DEFAULT_CONFIG.normalPrefs,
      ...(s.normalPrefs && typeof s.normalPrefs === 'object' ? s.normalPrefs : {}),
    },
    expertCardModules: {
      ...DEFAULT_CONFIG.expertCardModules,
      ...(s.expertCardModules && typeof s.expertCardModules === 'object' ? s.expertCardModules : {}),
      variables: s.expertCardModules?.variables !== undefined ? Boolean(s.expertCardModules.variables) : true,
    },
    album: {
      ...DEFAULT_CONFIG.album,
      ...(s.album && typeof s.album === 'object' ? s.album : {}),
    },
    ui: {
      ...DEFAULT_CONFIG.ui,
      ...(s.ui && typeof s.ui === 'object' ? s.ui : {}),
    },
  };
}

let _memConfigCache = null;
let _memConfigHydrated = false;
let _localStorageSaveFailed = false;
let _lastConfigIdbSavePromise = Promise.resolve(true);

function invalidateConfigCache() {
  _memConfigHydrated = false;
  _memConfigCache = null;
}

function onConfigStorageEvent(ev) {
  if (!ev || !ev.key || ev.key === STORAGE_KEY) invalidateConfigCache();
}

function bindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.addEventListener !== 'function') return;
    if (typeof _tw.__mkwCfgStorageHandler === 'function') {
      try { _tw.removeEventListener('storage', _tw.__mkwCfgStorageHandler); } catch {}
    }
    _tw.__mkwCfgStorageHandler = onConfigStorageEvent;
    _tw.__mkwCfgStorageBound = true;
    _tw.addEventListener('storage', onConfigStorageEvent);
  } catch {}
}

function unbindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.removeEventListener !== 'function') return;
    const fn = _tw.__mkwCfgStorageHandler || onConfigStorageEvent;
    _tw.removeEventListener('storage', fn);
    delete _tw.__mkwCfgStorageHandler;
    _tw.__mkwCfgStorageBound = false;
  } catch {}
}

bindConfigStorageListener();

function loadConfig(bypassCache = false) {
  if (!bypassCache && _memConfigHydrated && _memConfigCache && typeof _memConfigCache === 'object') {
    return deepMergeConfig(_memConfigCache);
  }
  if (_localStorageSaveFailed && _memConfigCache && typeof _memConfigCache === 'object') {
    return deepMergeConfig(_memConfigCache);
  }
  const topWin = getTopWin();
  try {
    const raw = topWin.localStorage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = deepMergeConfig(JSON.parse(raw));
      _memConfigCache = parsed;
      _memConfigHydrated = true;
      return deepMergeConfig(parsed);
    }
  } catch {}
  try {
    const ctx = getSTContext();
    if (ctx?.extensionSettings?.[EXT_ID]) {
      const parsed3 = deepMergeConfig(ctx.extensionSettings[EXT_ID]);
      _memConfigCache = parsed3;
      _memConfigHydrated = true;
      return deepMergeConfig(parsed3);
    }
  } catch {}
  const emptyCfg = deepMergeConfig({});
  _memConfigCache = emptyCfg;
  _memConfigHydrated = true;
  return deepMergeConfig(emptyCfg);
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
      if (rec && rec.cfg && typeof rec.cfg === 'object') {
        if (Array.isArray(rec.cfg.llmPresets)) {
          _cachedIdbPresets = rec.cfg.llmPresets;
        }
        return deepMergeConfig(rec.cfg);
      }
    } finally {
      }
  } catch {}
  return null;
}

async function persistConfigToIDB(cfgObj) {
  if (Array.isArray(cfgObj?.llmPresets)) {
    _cachedIdbPresets = cfgObj.llmPresets;
  }
  try {
    const db = await openLocalDB();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv_config', 'readwrite');
        tx.objectStore('kv_config').put({ key: 'main_cfg', updatedAt: Date.now(), cfg: cfgObj });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
      return true;
    } finally {
      }
  } catch {
    return false;
  }
}

function saveConfig(cfg) {
  const topWin = getTopWin();
  // 精简写入 localStorage（把体积大的 llmPresets 与长 models 列表留给 IndexedDB，绝不与可视化前端等其他脚本争抢 localStorage 配额）
  const slimCfg = {
    ...cfg,
    llmPresets: [],
    endpoints: (cfg.endpoints || []).map((ep) => ({
      ...ep,
      models: Array.isArray(ep.models) ? ep.models.slice(0, 60) : [],
    })),
  };
  const payloadStr = JSON.stringify(slimCfg);
  let savedLocal = false;
  try {
    const ls = topWin.localStorage;
    if (ls) {
      ls.setItem(STORAGE_KEY, payloadStr);
      savedLocal = ls.getItem(STORAGE_KEY) !== null;
    }
  } catch {}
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
        } catch {}
      }
    }).catch(() => {});
  }
  try {
    const ctx = getSTContext();
    if (ctx && ctx.extensionSettings) {
      const sanitized = {
        ...cfg,
        llmPresets: [],
        endpoints: (cfg.endpoints || []).map((ep) => ({ ...ep, apiKey: '', models: [] })),
      };
      ctx.extensionSettings[EXT_ID] = sanitized;
      if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    }
  } catch {}
  return savedLocal;
}

let _sharedLocalDb = null;
let _sharedLocalDbPromise = null;

function closeSharedLocalDB() {
  try { if (_sharedLocalDb) _sharedLocalDb.close(); } catch {}
  _sharedLocalDb = null;
  _sharedLocalDbPromise = null;
}

function ensureLocalDBStores(db) {
  if (!db) return;
  if (!db.objectStoreNames.contains('snapshots')) {
    db.createObjectStore('snapshots', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('external_kb')) {
    db.createObjectStore('external_kb', { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains('origin_backups')) {
    db.createObjectStore('origin_backups', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('kv_config')) {
    db.createObjectStore('kv_config', { keyPath: 'key' });
  }
}

function openLocalDB() {
  if (_sharedLocalDb) return Promise.resolve(_sharedLocalDb);
  if (_sharedLocalDbPromise) return _sharedLocalDbPromise;
  const topWin = getTopWin();
  let failedSync = false;
  const pending = new Promise((resolve, reject) => {
    try {
      const idb = topWin.indexedDB || window.indexedDB;
      if (!idb) {
        failedSync = true;
        return reject(new Error('当前环境不支持 IndexedDB'));
      }
      const req = idb.open(SNAPSHOT_DB_NAME, SNAPSHOT_DB_VER);
      req.onupgradeneeded = (ev) => {
        ensureLocalDBStores(ev.target.result);
      };
      req.onsuccess = () => {
        const db = req.result;
        _sharedLocalDb = db;
        try {
          db.onclose = () => { _sharedLocalDb = null; _sharedLocalDbPromise = null; };
          db.onversionchange = () => { closeSharedLocalDB(); };
        } catch {}
        resolve(db);
      };
      req.onerror = () => {
        if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
        reject(req.error || new Error('打开本地数据库失败'));
      };
      req.onblocked = () => {
        if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
        reject(new Error('打开本地数据库被阻塞'));
      };
    } catch (err) {
      failedSync = true;
      reject(err);
    }
  });
  if (!failedSync) {
    _sharedLocalDbPromise = pending;
    pending.catch(() => {
      if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
    });
  } else {
    _sharedLocalDbPromise = null;
  }
  return pending;
}

function getSnapshotCardKey() {
  try {
    if (typeof getCurrentCharacterKeyFast === 'function') {
      return getCurrentCharacterKeyFast();
    }
    const { name, char } = getCurrentCharInfo();
    if (char) return String(char.avatar || char.name || name || '').trim();
  } catch {}
  return '';
}

async function saveRollbackSnapshot(snapshot) {
  if (snapshot && !snapshot.cardKey) {
    snapshot.cardKey = getSnapshotCardKey();
  }
  const db = await openLocalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      tx.objectStore('snapshots').put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
    const all = await listRollbackSnapshots();
    const targetKey = String(snapshot?.cardKey || '');
    const sameCard = all.filter((s) => String(s?.cardKey || '') === targetKey);
    if (sameCard.length > 5) {
      const toDrop = sameCard.slice(5);
      const db2 = await openLocalDB();
      try {
        await new Promise((resolve, reject) => {
          const tx = db2.transaction('snapshots', 'readwrite');
          const store = tx.objectStore('snapshots');
          for (const s of toDrop) store.delete(s.id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
          tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        });
      } catch {}
    }
  } finally {
  }
}

async function listRollbackSnapshots() {
  const db = await openLocalDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('snapshots').getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? req.result : [];
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } finally {
  }
}

async function deleteRollbackSnapshot(id) {
  const db = await openLocalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      tx.objectStore('snapshots').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
  }
}

const KB_META_LS_KEY = 'st_moka_external_kb_meta_v1';

function buildExternalKbMetaSnapshot(kbObj) {
  if (!kbObj || typeof kbObj !== 'object') return null;
  let count = 0;
  let sampleHasTraits = false;
  if (Array.isArray(kbObj.items)) {
    count = kbObj.items.length;
    sampleHasTraits = kbObj.items.slice(0, 20).some((it) => typeof it?.traits === 'number');
  } else if (kbObj.shardMap && typeof kbObj.shardMap === 'object') {
    for (const sh of Object.values(kbObj.shardMap)) {
      const arr = sh?.items;
      if (Array.isArray(arr)) {
        count += arr.length;
        if (!sampleHasTraits && arr.length > 0) {
          sampleHasTraits = arr.slice(0, 10).some((it) => typeof it?.traits === 'number');
        }
      }
    }
  }
  const isCloud = Boolean(kbObj.manifestUrl) || /云端库/.test(String(kbObj.name || ''));
  return {
    loaded: count > 0,
    isCloud,
    schemaVersion: Number(kbObj.schemaVersion || 0),
    hasTraits: Number(kbObj.schemaVersion || 0) >= 2 || sampleHasTraits,
    version: String(kbObj.version || ''),
    count,
    name: String(kbObj.name || '外挂知识库'),
    updatedAt: String(kbObj.updatedAt || ''),
  };
}

function saveExternalKbMetaFast(kbObj) {
  try {
    const meta = buildExternalKbMetaSnapshot(kbObj);
    if (!meta || !meta.loaded) {
      getTopWin().localStorage?.removeItem(KB_META_LS_KEY);
    } else {
      getTopWin().localStorage?.setItem(KB_META_LS_KEY, JSON.stringify(meta));
    }
  } catch {}
}

function loadExternalKbMetaFast() {
  try {
    const raw = getTopWin().localStorage?.getItem(KB_META_LS_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && typeof obj.count === 'number') return obj;
  } catch {}
  return null;
}

async function hasExternalKbFast() {
  try {
    const db = await openLocalDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('external_kb', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const store = tx.objectStore('external_kb');
      const req = typeof store.count === 'function' ? store.count('main_kb') : store.getKey?.('main_kb');
      if (!req) return resolve(false);
      req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result > 0 : Boolean(req.result));
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

async function saveExternalKB(kbObj) {
  const db = await openLocalDB();
  // 若为云端分片库（带 shardMap），落盘时只存 shardMap 不重复存顶层 items，节省约 50% 磁盘占用
  const toStore = { key: 'main_kb', ...kbObj };
  if (toStore.shardMap && typeof toStore.shardMap === 'object' && Object.keys(toStore.shardMap).length > 0) {
    delete toStore.items;
  }
  await new Promise((resolve, reject) => {
    const tx = db.transaction('external_kb', 'readwrite');
    tx.objectStore('external_kb').put(toStore);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
  saveExternalKbMetaFast(kbObj);
}

let _loadExternalKbPromise = null;
async function loadExternalKB() {
  if (_loadExternalKbPromise) return await _loadExternalKbPromise;
  _loadExternalKbPromise = (async () => {
  const db = await openLocalDB();
  try {
    let res = null;
    try {
      res = await new Promise((resolve, reject) => {
        const tx = db.transaction('external_kb', 'readonly');
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        const req = tx.objectStore('external_kb').get('main_kb');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error('IndexedDB request error'));
      });
    } catch {
      res = null;
    }
    if (res && !Array.isArray(res.items) && res.shardMap && typeof res.shardMap === 'object') {
      const allItems = [];
      const order = Array.isArray(res.shardOrder) && res.shardOrder.length > 0
        ? res.shardOrder
        : Object.keys(res.shardMap);
      for (const sid of order) {
        const arr = res.shardMap[sid]?.items;
        if (Array.isArray(arr)) {
          for (let j = 0; j < arr.length; j++) allItems.push(arr[j]);
        }
      }
      res.items = allItems;
    }
    if (res) saveExternalKbMetaFast(res);
    return res;
  } finally {
    _loadExternalKbPromise = null;
  }
  })();
  return await _loadExternalKbPromise;
}

async function clearExternalKB() {
  try { getTopWin().localStorage?.removeItem(KB_META_LS_KEY); } catch {}
  const db = await openLocalDB();
  try {
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('external_kb', 'readwrite');
        tx.objectStore('external_kb').delete('main_kb');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
    } catch {}
  } finally {
  }
}


async function getRollbackSnapshotById(id) {
  if (!id) return null;
  const db = await openLocalDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('snapshots').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } finally {
  }
}

async function saveOriginBackup(record) {
  invalidateOriginBackupsCache();
  const db = await openLocalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readwrite');
      tx.objectStore('origin_backups').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
  }
}

let _originBackupsCache = null;
let _originBackupsPromise = null;
function invalidateOriginBackupsCache() { _originBackupsCache = null; }
async function listOriginBackups(force = false) {
  if (!force && Array.isArray(_originBackupsCache)) return _originBackupsCache.slice();
  if (_originBackupsPromise) return (await _originBackupsPromise).slice();
  _originBackupsPromise = (async () => {
  const db = await openLocalDB();
  try {
    const resList = await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('origin_backups').getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? req.result : [];
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
    _originBackupsCache = resList;
    return resList;
  } finally {
    _originBackupsPromise = null;
  }
  })();
  return (await _originBackupsPromise).slice();
}

async function getOriginBackupByAvatar(charAvatar) {
  if (!charAvatar) return null;
  const all = await listOriginBackups();
  return all.find((x) => x.charAvatar === charAvatar) || null;
}

async function updateOriginBackupNote(id, newNote) {
  invalidateOriginBackupsCache();
  const db = await openLocalDB();
  try {
    const rec = await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('origin_backups').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!rec) return false;
    rec.note = String(newNote || '').trim() || rec.note;
    await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readwrite');
      tx.objectStore('origin_backups').put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
    return true;
  } finally {
  }
}

async function deleteOriginBackup(id) {
  invalidateOriginBackupsCache();
  const db = await openLocalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readwrite');
      tx.objectStore('origin_backups').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
  }
}


// ==================== 工坊对话记录按角色卡双通道持久化 (IndexedDB + 同步 localStorage 兜底) ====================
const LS_CHAT_PREFIX = 'st_moka_chat_last_v1::';

async function loadCardChatSession(cardKey) {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const key = `chat_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        const idbTs = Number(rec.value.updatedAt) || 0;
        let lsParsed = null;
        try {
          const rawLs = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
          if (rawLs) lsParsed = JSON.parse(rawLs);
        } catch {}
        const lsTs = Number(lsParsed?.updatedAt) || 0;
        if (lsParsed && Array.isArray(lsParsed.history) && lsTs > idbTs) {
          return {
            history: lsParsed.history,
            summary: String(lsParsed.summary || ''),
          };
        }
        return {
          history: rec.value.history,
          summary: String(rec.value.summary || ''),
        };
      }
    } finally {
      }
  } catch {}
  // 兜底读取同步 localStorage（防重启前 IDB 异步未落盘）
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        history: Array.isArray(parsed.history) ? parsed.history : [],
        summary: String(parsed.summary || ''),
      };
    }
  } catch {}
  return { history: [], summary: '' };
}

async function saveCardChatSession(cardKey, history = [], summary = '') {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const key = `chat_session::${cleanKey}`;
  const leanHistory = (Array.isArray(history) ? history : []).slice(-60).map((m) => ({
    id: String(m.id || ''),
    role: m.role,
    content: String(m.content || ''),
    rawReply: String(m.rawReply || ''),
    isError: Boolean(m.isError),
    archivedInSummary: Boolean(m.archivedInSummary),
    isMemNotice: Boolean(m.isMemNotice),
    memNoticeType: m.memNoticeType || '',
    targetPersonaId: m.targetPersonaId || '',
    _isPureChat: Boolean(m._isPureChat),
    routeKind: m.routeKind || '',
    ts: Number(m.ts || m.timestamp || 0) || undefined,
    timestamp: Number(m.timestamp || m.ts || 0) || undefined,
    parsedOps: m.parsedOps || null,
    appliedSnapshot: m.appliedSnapshot ? { id: m.appliedSnapshot.id, globalSnapshotId: m.appliedSnapshot.globalSnapshotId || '' } : null,
    speaker: m.speaker || null,
    targetBook: m.targetBook || '',
    attachments: Array.isArray(m.attachments)
      ? m.attachments.map((a) => ({ name: a.name, kind: a.kind, kbStr: a.kbStr || '' }))
      : [],
  }));
  const isEmptySession = leanHistory.length === 0 && !String(summary || '').trim();
  // 1) 同步写入/物理清除 localStorage 兜底
  try {
    if (isEmptySession) {
      getTopWin().localStorage.removeItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch {}
  // 2) 异步完整写入/物理删除 IndexedDB 记录（绝不留空壳垃圾）
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptySession) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch {}
}

// ==================== 自动诊断对话框按角色卡/聊天双通道持久化 (IndexedDB + localStorage 兜底，含时间戳) ====================
const LS_DIAG_CHAT_PREFIX = 'st_moka_diag_last_v1::';

async function loadDiagChatSession(diagKey) {
  const cleanKey = String(diagKey || '__global_diag__');
  const key = `diag_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        return { history: rec.value.history, summary: String(rec.value.summary || '') };
      }
    } finally {
      }
  } catch {}
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || '') };
    }
  } catch {}
  return { history: [], summary: '' };
}

async function saveDiagChatSession(diagKey, history = [], summary = '') {
  const cleanKey = String(diagKey || '__global_diag__');
  const key = `diag_session::${cleanKey}`;
  const leanHistory = (Array.isArray(history) ? history : []).slice(-60).map((m) => ({
    id: String(m.id || ''),
    role: m.role,
    archivedInSummary: Boolean(m.archivedInSummary),
    isMemNotice: Boolean(m.isMemNotice),
    memNoticeType: m.memNoticeType || '',
    targetPersonaId: m.targetPersonaId || '',
    _isPureChat: Boolean(m._isPureChat || m.diagResult?._isPureChat),
    routeKind: m.routeKind || '',
    timestamp: Number(m.timestamp || Date.now()),
    content: String(m.content || ''),
    isError: Boolean(m.isError),
    isAuto: Boolean(m.isAuto),
    targetFloor: Number.isInteger(m.targetFloor) ? m.targetFloor : -1,
    userPrompt: String(m.userPrompt || ''),
    diagResult: m.diagResult || null,
    msgApplied: Boolean(m.msgApplied),
    msgSnap: m.msgSnap ? { floor: m.msgSnap.floor, origMes: String(m.msgSnap.origMes || '') } : null,
    varApplied: Boolean(m.varApplied),
    varSnapId: String(m.varSnapId || ''),
    varWriteBackSnap: m.varWriteBackSnap ? { floor: m.varWriteBackSnap.floor, origMes: String(m.varWriteBackSnap.origMes || '') } : null,
    speaker: m.speaker || null,
  }));
  const isEmptyDiag = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyDiag) {
      getTopWin().localStorage.removeItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch {}
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptyDiag) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch {}
}

// ==================== 统一命名空间隔离记忆引擎 (diag / card_mod / preset_chat 等) ====================
async function loadScopedChatSession(namespace, scopeKey) {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history) && rec.value.history.length > 0) {
        return { history: rec.value.history, summary: String(rec.value.summary || '') };
      }
    } finally {
      }
  } catch {}
  try {
    const raw = getTopWin().localStorage.getItem(lsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || '') };
    }
  } catch {}
  return { history: [], summary: '' };
}

async function saveScopedChatSession(namespace, scopeKey, history = [], summary = '') {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  // 自动防膨胀：最多保留 120 条，超出时优先裁掉最老的已归档原文（精华已保存在 summary 备忘录中）
  const rawArr = Array.isArray(history) ? history.slice() : [];
  const MAX_SCOPED_MSGS = 120;
  let trimmedArr = rawArr;
  if (rawArr.length > MAX_SCOPED_MSGS) {
    let over = rawArr.length - MAX_SCOPED_MSGS;
    trimmedArr = rawArr.filter((m) => {
      if (over > 0 && m && m.archivedInSummary) {
        over--;
        return false;
      }
      return true;
    });
    if (trimmedArr.length > MAX_SCOPED_MSGS) {
      trimmedArr = trimmedArr.slice(-MAX_SCOPED_MSGS);
    }
  }
  const leanHistory = trimmedArr.map((m) => ({
    ...m,
    id: String(m?.id || ''),
    role: m?.role || 'user',
    timestamp: Number(m?.timestamp || Date.now()),
    content: String(m?.content || '')
  }));
  const isEmptyScoped = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyScoped) {
      getTopWin().localStorage.removeItem(lsKey);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(lsKey, lsPayload);
      }
    }
  } catch {}
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptyScoped) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() }
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch {}
}

/**
 * v1.7.3 个人跨角色卡闲聊记忆库（每人独立，不随切卡或清空房间消失，零 UI 暴露）
 * - IndexedDB kv_config: key = 'persona_chat_v1::' + personaId，上限 400 条（200 轮）
 * - 每条带 { ts, role, text, cardName, dept }，严格按 ts 升序存储
 */
const PERSONA_MEM_CACHE = Object.create(null);
const MAX_PERSONA_MEM_MSGS = 600;

function safeStr(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return String(val);
  return '';
}

function safeNum(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function normalizePersonaMemList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((m) => m && typeof m === 'object' && safeStr(m.text).trim())
    .map((m) => ({
      ts: safeNum(m.ts, Date.now()) || Date.now(),
      role: m.role === 'assistant' ? 'assistant' : 'user',
      text: safeStr(m.text).trim().slice(0, 1200),
      cardName: safeStr(m.cardName).trim().slice(0, 48),
      dept: safeStr(m.dept).trim().slice(0, 16),
    }))
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_PERSONA_MEM_MSGS);
}

async function loadPersonaMemory(personaId) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return [];
  if (Array.isArray(PERSONA_MEM_CACHE[pid])) {
    return PERSONA_MEM_CACHE[pid].slice();
  }
  const key = `persona_chat_v1::${pid}`;
  const lsKey = `st_moka_persona_mem_v1::${pid}`;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readonly');
    const rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('kv_config').get(key);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    if (rec && rec.value && Array.isArray(rec.value.messages)) {
      const norm = normalizePersonaMemList(rec.value.messages);
      PERSONA_MEM_CACHE[pid] = norm;
      return norm.slice();
    }
  } catch {}
  try {
    const raw = getTopWin().localStorage?.getItem(lsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.messages)) {
        const norm = normalizePersonaMemList(parsed.messages);
        PERSONA_MEM_CACHE[pid] = norm;
        return norm.slice();
      }
    }
  } catch {}
  PERSONA_MEM_CACHE[pid] = [];
  return [];
}

async function appendPersonaMemory(personaId, entries = []) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool' || !Array.isArray(entries) || entries.length === 0) return [];
  const existing = await loadPersonaMemory(pid);
  const incoming = normalizePersonaMemList(entries);
  if (incoming.length === 0) return existing;

  const merged = existing.slice();
  // v1.9.5 重试防重复：若新写入以同一句玩家原话开头（15 分钟内重试/重发），直接覆盖移除旧的那一组 [user, assistant]
  const firstIn = incoming[0];
  if (firstIn && firstIn.role === 'user' && merged.length > 0) {
    const RETRY_WINDOW_MS = 15 * 60 * 1000;
    let prevUserIdx = -1;
    if (merged[merged.length - 1].role === 'user') {
      prevUserIdx = merged.length - 1;
    } else if (merged.length >= 2 && merged[merged.length - 1].role === 'assistant' && merged[merged.length - 2].role === 'user') {
      prevUserIdx = merged.length - 2;
    }
    if (prevUserIdx >= 0) {
      const prevU = merged[prevUserIdx];
      if (firstIn.text.length >= 4 && prevU.text === firstIn.text && Math.abs(firstIn.ts - prevU.ts) <= RETRY_WINDOW_MS) {
        merged.splice(prevUserIdx);
      }
    }
  }
  for (const item of incoming) {
    const last = merged[merged.length - 1];
    if (last && last.role === item.role && last.text === item.text && Math.abs(item.ts - last.ts) < 5000) {
      continue;
    }
    merged.push(item);
  }
  const finalList = merged
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_PERSONA_MEM_MSGS);
  PERSONA_MEM_CACHE[pid] = finalList;

  const key = `persona_chat_v1::${pid}`;
  const lsKey = `st_moka_persona_mem_v1::${pid}`;
  try {
    const lsPayload = JSON.stringify({ messages: finalList.slice(-40), updatedAt: Date.now() });
    if (lsPayload.length < 60000) {
      getTopWin().localStorage?.setItem(lsKey, lsPayload);
    }
  } catch {}
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({
      key,
      value: { messages: finalList, updatedAt: Date.now() },
    });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
  } catch {}
  return finalList.slice();
}

const PERSONA_LONG_CACHE = {};
const MAX_PERSONA_EPISODES = 50;
const MAX_PERSONA_WORK_HIGHLIGHTS = 80;
const ALL_PERSONA_IDS_STORAGE = ['P1', 'P2', 'P3', 'W1', 'W2', 'W3', 'W4', 'D1', 'D2', 'D3'];

function createEmptyPersonaLongMemory() {
  return {
    coreProfile: { habits: [], insideJokes: [], promises: [], milestones: [] },
    episodes: [],
    workHighlights: [],
    workFoldedUntilTs: 0,
    updatedAt: 0,
  };
}

function normalizePersonaLongMemory(raw) {
  const base = createEmptyPersonaLongMemory();
  if (!raw || typeof raw !== 'object') return base;
  const cp = raw.coreProfile && typeof raw.coreProfile === 'object' ? raw.coreProfile : {};
  const normArr = (arr, cap = 20) => Array.from(new Set(
    (Array.isArray(arr) ? arr : []).map((x) => safeStr(x).trim().slice(0, 120)).filter(Boolean)
  )).slice(-cap);
  base.coreProfile = {
    habits: normArr(cp.habits, 16),
    insideJokes: normArr(cp.insideJokes, 16),
    promises: normArr(cp.promises, 12),
    milestones: normArr(cp.milestones, 16),
  };
  base.episodes = (Array.isArray(raw.episodes) ? raw.episodes : [])
    .filter((e) => e && typeof e === 'object' && safeStr(e.summary).trim())
    .map((e, i) => {
      const createdAt = safeNum(e.createdAt, Date.now()) || Date.now();
      return {
        id: safeStr(e.id).trim() || `ep_${createdAt}_${i}`,
        rangeLabel: safeStr(e.rangeLabel).trim().slice(0, 48),
        cards: Array.from(new Set((Array.isArray(e.cards) ? e.cards : []).map((c) => safeStr(c).trim().slice(0, 40)).filter(Boolean))).slice(0, 8),
        summary: safeStr(e.summary).trim().slice(0, 900),
        keywords: Array.from(new Set((Array.isArray(e.keywords) ? e.keywords : []).map((k) => safeStr(k).trim().slice(0, 24)).filter(Boolean))).slice(0, 16),
        isWorkSummary: Boolean(e.isWorkSummary),
        createdAt,
      };
    })
    .slice(-MAX_PERSONA_EPISODES);
  base.workHighlights = (Array.isArray(raw.workHighlights) ? raw.workHighlights : [])
    .filter((w) => w && typeof w === 'object' && safeStr(w.text).trim())
    .map((w) => ({
      ts: safeNum(w.ts, Date.now()) || Date.now(),
      cardName: safeStr(w.cardName).trim().slice(0, 48),
      dept: safeStr(w.dept).trim().slice(0, 16),
      text: safeStr(w.text).trim().slice(0, 160),
    }))
    .slice(-MAX_PERSONA_WORK_HIGHLIGHTS);
  base.workFoldedUntilTs = safeNum(raw.workFoldedUntilTs, 0);
  base.updatedAt = safeNum(raw.updatedAt, 0);
  return base;
}

async function replacePersonaMemory(personaId, nextMessages = []) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return [];
  const finalList = normalizePersonaMemList(nextMessages);
  PERSONA_MEM_CACHE[pid] = finalList;
  const key = `persona_chat_v1::${pid}`;
  const lsKey = `st_moka_persona_mem_v1::${pid}`;
  try {
    if (finalList.length === 0) {
      getTopWin().localStorage?.removeItem(lsKey);
    } else {
      const lsPayload = JSON.stringify({ messages: finalList.slice(-40), updatedAt: Date.now() });
      if (lsPayload.length < 60000) getTopWin().localStorage?.setItem(lsKey, lsPayload);
    }
  } catch {}
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    if (finalList.length === 0) {
      tx.objectStore('kv_config').delete(key);
    } else {
      tx.objectStore('kv_config').put({
        key,
        value: { messages: finalList, updatedAt: Date.now() },
      });
    }
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
  } catch {}
  return finalList.slice();
}

async function loadPersonaLongMemory(personaId) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return createEmptyPersonaLongMemory();
  if (PERSONA_LONG_CACHE[pid]) return normalizePersonaLongMemory(PERSONA_LONG_CACHE[pid]);
  const key = `persona_long_v1::${pid}`;
  const lsKey = `st_moka_persona_long_v1::${pid}`;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readonly');
    const rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('kv_config').get(key);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    if (rec && rec.value && typeof rec.value === 'object') {
      const norm = normalizePersonaLongMemory(rec.value);
      PERSONA_LONG_CACHE[pid] = norm;
      return normalizePersonaLongMemory(norm);
    }
  } catch {}
  try {
    const raw = getTopWin().localStorage?.getItem(lsKey);
    if (raw) {
      const norm = normalizePersonaLongMemory(JSON.parse(raw));
      PERSONA_LONG_CACHE[pid] = norm;
      return normalizePersonaLongMemory(norm);
    }
  } catch {}
  const empty = createEmptyPersonaLongMemory();
  PERSONA_LONG_CACHE[pid] = empty;
  return normalizePersonaLongMemory(empty);
}

async function savePersonaLongMemory(personaId, data) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return false;
  const hadPrev = Object.prototype.hasOwnProperty.call(PERSONA_LONG_CACHE, pid);
  const prevCached = hadPrev ? PERSONA_LONG_CACHE[pid] : undefined;
  const norm = normalizePersonaLongMemory({ ...(data || {}), updatedAt: Date.now() });
  PERSONA_LONG_CACHE[pid] = norm;
  const key = `persona_long_v1::${pid}`;
  const lsKey = `st_moka_persona_long_v1::${pid}`;
  let savedAny = false;
  try {
    const lsPayload = JSON.stringify(norm);
    if (lsPayload.length < 90000) {
      const ls = getTopWin().localStorage;
      if (ls) {
        ls.setItem(lsKey, lsPayload);
        savedAny = true;
      }
    }
  } catch {}
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({ key, value: norm });
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
    });
    savedAny = true;
  } catch {}
  if (!savedAny) {
    if (hadPrev) PERSONA_LONG_CACHE[pid] = prevCached;
    else delete PERSONA_LONG_CACHE[pid];
  }
  return savedAny;
}

async function appendPersonaWorkHighlight(personaId, { ts = Date.now(), cardName = '', dept = '', text = '' } = {}) {
  const pid = String(personaId || '').trim();
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 150);
  if (!pid || pid === 'tool' || !clean) return false;
  const longMem = await loadPersonaLongMemory(pid);
  const last = longMem.workHighlights[longMem.workHighlights.length - 1];
  if (last && last.text === clean && Math.abs(ts - last.ts) < 60000) return false;
  longMem.workHighlights.push({ ts, cardName: String(cardName || '').trim().slice(0, 48), dept, text: clean });
  longMem.workHighlights = longMem.workHighlights.slice(-MAX_PERSONA_WORK_HIGHLIGHTS);
  // 兜底：若某同事长期只干活少闲聊（未折叠工作记录 >= 18 条），自动把最早 15 条工作概括为 1 张阶段工作回忆卡写入 episodes
  const foldedUntil = Number(longMem.workFoldedUntilTs) || 0;
  const unfolded = longMem.workHighlights.filter((w) => (Number(w.ts) || 0) > foldedUntil);
  if (unfolded.length >= 18) {
    const foldBatch = unfolded.slice(0, 15);
    const fmtYmd = (t) => {
      try {
        const d = new Date(t);
        const p2 = (v) => String(v).padStart(2, '0');
        return `${String(d.getFullYear()).slice(-2)}/${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
      } catch { return ''; }
    };
    const fmtMd = (t) => {
      try {
        const d = new Date(t);
        const p2 = (v) => String(v).padStart(2, '0');
        return `${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
      } catch { return ''; }
    };
    const d1 = fmtYmd(foldBatch[0].ts);
    const d2 = fmtYmd(foldBatch[foldBatch.length - 1].ts);
    const rangeLabel = d1 && d2 ? (d1 === d2 ? d1 : `${d1} ~ ${d2}`) : '早期工作';
    const cards = Array.from(new Set(foldBatch.map((w) => String(w.cardName || '').trim()).filter(Boolean))).slice(0, 8);
    // 按「日期+卡名」合并同类工作，保留适度笼统概括（不写流水账、也不空洞）
    const byDayCard = new Map();
    for (const w of foldBatch) {
      const k = `${fmtMd(w.ts)}|${w.cardName || '工坊'}`;
      if (!byDayCard.has(k)) byDayCard.set(k, { md: fmtMd(w.ts), card: w.cardName || '', texts: [] });
      const g = byDayCard.get(k);
      if (g.texts.length < 2) g.texts.push(String(w.text || '').slice(0, 42));
    }
    const items = Array.from(byDayCard.values()).slice(0, 8).map((g) => {
      const cTag = g.card ? `《${g.card}》` : '';
      return `${g.md} 处理${cTag}（${g.texts.join('；')}）`;
    });
    const summary = `阶段工作概括：这段时间经手过 ${items.join('；')}。具体细节随时间推移已略微模糊。`;
    longMem.episodes = [...(longMem.episodes || []), {
      id: `ep_work_${pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      rangeLabel,
      cards,
      summary: summary.slice(0, 900),
      keywords: [...cards, '改卡', '工作'].slice(0, 12),
      isWorkSummary: true,
      createdAt: Date.now(),
    }].slice(-MAX_PERSONA_EPISODES);
    longMem.workFoldedUntilTs = Number(foldBatch[foldBatch.length - 1].ts) || Date.now();
  }
  return await savePersonaLongMemory(pid, longMem);
}

function getPersonaMemProgressSync(personaId) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return { rawMsgs: 0, rawRounds: 0, episodeCount: 0, workHighlights: 0 };
  const rawArr = Array.isArray(PERSONA_MEM_CACHE[pid]) ? PERSONA_MEM_CACHE[pid] : [];
  const longObj = PERSONA_LONG_CACHE[pid] || null;
  return {
    rawMsgs: rawArr.length,
    rawRounds: Math.floor(rawArr.length / 2),
    episodeCount: Array.isArray(longObj?.episodes) ? longObj.episodes.length : 0,
    workHighlights: Array.isArray(longObj?.workHighlights) ? longObj.workHighlights.length : 0,
  };
}

let _personaMemHydratedOnce = false;
let _personaIdleScheduled = false;
const _hydratedPersonaIds = new Set();

async function hydratePersonaMemory(personaId, force = false) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool') return false;
  if (_hydratedPersonaIds.has(pid) && !force) return false;
  _hydratedPersonaIds.add(pid);
  const prevRawLen = Array.isArray(PERSONA_MEM_CACHE[pid]) ? PERSONA_MEM_CACHE[pid].length : -1;
  const prevLongTs = Number(PERSONA_LONG_CACHE[pid]?.updatedAt) || -1;
  try {
    const db = await openLocalDB();
    const [rawRec, longRec] = await new Promise((resolve, reject) => {
      const tx = db.transaction('kv_config', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const store = tx.objectStore('kv_config');
      let r1Val = null;
      let r2Val = null;
      let done = 0;
      const check = () => { if (++done === 2) resolve([r1Val, r2Val]); };
      const r1 = store.get(`persona_chat_v1::${pid}`);
      r1.onsuccess = () => { r1Val = r1.result || null; check(); };
      r1.onerror = () => check();
      const r2 = store.get(`persona_long_v1::${pid}`);
      r2.onsuccess = () => { r2Val = r2.result || null; check(); };
      r2.onerror = () => check();
    });
    if (rawRec && rawRec.value && Array.isArray(rawRec.value.messages)) {
      PERSONA_MEM_CACHE[pid] = normalizePersonaMemList(rawRec.value.messages);
    } else if (!Array.isArray(PERSONA_MEM_CACHE[pid])) {
      try {
        const rawLs = getTopWin().localStorage?.getItem(`st_moka_persona_mem_v1::${pid}`);
        if (rawLs) {
          const parsed = JSON.parse(rawLs);
          if (parsed && Array.isArray(parsed.messages)) PERSONA_MEM_CACHE[pid] = normalizePersonaMemList(parsed.messages);
        }
      } catch {}
      if (!Array.isArray(PERSONA_MEM_CACHE[pid])) PERSONA_MEM_CACHE[pid] = [];
    }
    if (longRec && longRec.value && typeof longRec.value === 'object') {
      PERSONA_LONG_CACHE[pid] = normalizePersonaLongMemory(longRec.value);
    } else if (!PERSONA_LONG_CACHE[pid]) {
      PERSONA_LONG_CACHE[pid] = createEmptyPersonaLongMemory();
    }
  } catch {
    try { await loadPersonaMemory(pid); } catch {}
    try { await loadPersonaLongMemory(pid); } catch {}
  }
  const nextRawLen = Array.isArray(PERSONA_MEM_CACHE[pid]) ? PERSONA_MEM_CACHE[pid].length : 0;
  const nextLongTs = Number(PERSONA_LONG_CACHE[pid]?.updatedAt) || 0;
  return prevRawLen !== nextRawLen || prevLongTs !== nextLongTs;
}

async function hydrateAllPersonaMemories(force = false) {
  if (_personaMemHydratedOnce && !force) return false;
  _personaMemHydratedOnce = true;
  const targets = force ? ALL_PERSONA_IDS_STORAGE : ALL_PERSONA_IDS_STORAGE.filter((pid) => !_hydratedPersonaIds.has(pid));
  if (targets.length === 0) return false;
  let anyChanged = false;
  try {
    const db = await openLocalDB();
    await new Promise((resolveAll, rejectAll) => {
      const tx = db.transaction('kv_config', 'readonly');
      tx.onabort = () => rejectAll(tx.error || new Error('IndexedDB transaction aborted'));
      const store = tx.objectStore('kv_config');
      let remaining = targets.length;
      if (remaining === 0) return resolveAll();
      for (const pid of targets) {
        _hydratedPersonaIds.add(pid);
        const prevRawLen = Array.isArray(PERSONA_MEM_CACHE[pid]) ? PERSONA_MEM_CACHE[pid].length : -1;
        const prevLongTs = Number(PERSONA_LONG_CACHE[pid]?.updatedAt) || -1;
        let done = 0;
        const finish = () => {
          if (++done < 2) return;
          const nextRawLen = Array.isArray(PERSONA_MEM_CACHE[pid]) ? PERSONA_MEM_CACHE[pid].length : 0;
          const nextLongTs = Number(PERSONA_LONG_CACHE[pid]?.updatedAt) || 0;
          if (prevRawLen !== nextRawLen || prevLongTs !== nextLongTs) anyChanged = true;
          if (--remaining === 0) resolveAll();
        };
        const r1 = store.get(`persona_chat_v1::${pid}`);
        r1.onsuccess = () => {
          const rec = r1.result;
          if (rec && rec.value && Array.isArray(rec.value.messages)) {
            PERSONA_MEM_CACHE[pid] = normalizePersonaMemList(rec.value.messages);
          } else if (!Array.isArray(PERSONA_MEM_CACHE[pid])) {
            PERSONA_MEM_CACHE[pid] = [];
          }
          finish();
        };
        r1.onerror = () => finish();
        const r2 = store.get(`persona_long_v1::${pid}`);
        r2.onsuccess = () => {
          const rec = r2.result;
          if (rec && rec.value && typeof rec.value === 'object') {
            PERSONA_LONG_CACHE[pid] = normalizePersonaLongMemory(rec.value);
          } else if (!PERSONA_LONG_CACHE[pid]) {
            PERSONA_LONG_CACHE[pid] = createEmptyPersonaLongMemory();
          }
          finish();
        };
        r2.onerror = () => finish();
      }
    });
  } catch {
    for (const pid of targets) {
      try { if (await hydratePersonaMemory(pid, force)) anyChanged = true; } catch {}
    }
  }
  return anyChanged;
}

let _personaIdleHandle = null;
let _personaIdleIsRic = false;

function cancelIdlePersonaHydration() {
  if (_personaIdleHandle !== null) {
    try {
      if (_personaIdleIsRic) getTopWin()?.cancelIdleCallback?.(_personaIdleHandle);
      else clearTimeout(_personaIdleHandle);
    } catch {}
    _personaIdleHandle = null;
    _personaIdleIsRic = false;
  }
  _personaIdleScheduled = false;
}

function scheduleIdlePersonaHydration(onDone) {
  if (_personaMemHydratedOnce || _personaIdleScheduled) return;
  _personaIdleScheduled = true;
  const run = () => {
    _personaIdleHandle = null;
    _personaIdleIsRic = false;
    hydrateAllPersonaMemories(false).then((changed) => {
      if (changed && typeof onDone === 'function') {
        try { onDone(); } catch {}
      }
    }).catch(() => {});
  };
  const tw = getTopWin();
  if (tw && typeof tw.requestIdleCallback === 'function') {
    _personaIdleIsRic = true;
    _personaIdleHandle = tw.requestIdleCallback(run, { timeout: 2500 });
  } else {
    _personaIdleIsRic = false;
    _personaIdleHandle = setTimeout(run, 650);
  }
}

async function exportAllPersonaMemoryBundle(targetPid = 'all') {
  const isSingle = Boolean(targetPid && targetPid !== 'all' && ALL_PERSONA_IDS_STORAGE.includes(targetPid));
  const targets = isSingle ? [targetPid] : ALL_PERSONA_IDS_STORAGE;
  await hydrateAllPersonaMemories(true);
  try {
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.hydrateBondsFromIDB === 'function') {
      await MKW_Personas.hydrateBondsFromIDB();
    }
  } catch {}
  const personas = {};
  for (const pid of targets) {
    const bond = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getBondRecord === 'function')
      ? MKW_Personas.getBondRecord(pid)
      : null;
    personas[pid] = {
      raw: await loadPersonaMemory(pid),
      longMem: await loadPersonaLongMemory(pid),
      ...(bond ? { bond } : {}),
    };
  }
  return { version: 2, scope: isSingle ? targetPid : 'all', exportedAt: Date.now(), personas };
}

async function importAllPersonaMemoryBundle(bundle, targetPid = 'all') {
  const src = bundle && typeof bundle === 'object' ? (bundle.personas || bundle) : null;
  if (!src || typeof src !== 'object') return { ok: false, count: 0 };
  const isSingleTarget = Boolean(targetPid && targetPid !== 'all' && ALL_PERSONA_IDS_STORAGE.includes(targetPid));
  const isPlainObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const presentIds = ALL_PERSONA_IDS_STORAGE.filter((pid) => isPlainObj(src[pid]));
  let pairs = [];
  if (isSingleTarget) {
    if (isPlainObj(src[targetPid])) {
      pairs = [[targetPid, src[targetPid]]];
    } else if (presentIds.length === 1) {
      pairs = [[targetPid, src[presentIds[0]]]];
    }
  } else {
    pairs = presentIds.map((pid) => [pid, src[pid]]);
  }
  let count = 0;
  for (const [pid, item] of pairs) {
    if (!isPlainObj(item)) continue;
    let importedAny = false;
    if (Array.isArray(item.raw)) { await replacePersonaMemory(pid, item.raw); importedAny = true; }
    if (isPlainObj(item.longMem)) { await savePersonaLongMemory(pid, item.longMem); importedAny = true; }
    if (isPlainObj(item.bond) && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.setBondRecord === 'function') {
      MKW_Personas.setBondRecord(pid, item.bond);
      importedAny = true;
    }
    if (importedAny) count++;
  }
  return { ok: count > 0, count };
}

async function loadPersonaBondsFromIDB() {
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readonly');
    const rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore('kv_config').get('persona_bonds_v1');
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    if (rec && rec.value && typeof rec.value === 'object') return rec.value;
  } catch {}
  return null;
}

async function savePersonaBondsToIDB(bondsMap) {
  if (!bondsMap || typeof bondsMap !== 'object') return;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({
      key: 'persona_bonds_v1',
      value: bondsMap,
      updatedAt: Date.now(),
    });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
  } catch {}
}

/**
 * 全模块通用对话框输入草稿暂存器（内存 + sessionStorage 双保险）
 * - 切子页、切主 Tab、关闭助手弹窗、酒馆切后台运行均完整保留内容
 * - 仅在发送成功清空，或酒馆关闭后下次重新加载页面时统一重置
 */

async function clearPersonaMemoriesHard(targetPid = 'all') {
  const isSingle = Boolean(targetPid && targetPid !== 'all' && ALL_PERSONA_IDS_STORAGE.includes(targetPid));
  const pids = new Set(isSingle ? [targetPid] : ALL_PERSONA_IDS_STORAGE);
  if (isSingle) {
    delete PERSONA_MEM_CACHE[targetPid];
    delete PERSONA_LONG_CACHE[targetPid];
    _hydratedPersonaIds.delete(targetPid);
  } else {
    for (const k of Object.keys(PERSONA_MEM_CACHE)) {
      pids.add(k);
      delete PERSONA_MEM_CACHE[k];
    }
    for (const k of Object.keys(PERSONA_LONG_CACHE)) {
      pids.add(k);
      delete PERSONA_LONG_CACHE[k];
    }
    _hydratedPersonaIds.clear();
    _personaMemHydratedOnce = false;
    cancelIdlePersonaHydration();
  }
  try {
    const ls = getTopWin().localStorage;
    if (ls) {
      if (isSingle) {
        ls.removeItem(`st_moka_persona_mem_v1::${targetPid}`);
        ls.removeItem(`st_moka_persona_long_v1::${targetPid}`);
      } else {
        const toRemove = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (!k) continue;
          if (k.startsWith('st_moka_persona_mem_v1::') || k.startsWith('st_moka_persona_long_v1::')) {
            toRemove.push(k);
            const pid = k.split('::')[1];
            if (pid) pids.add(pid);
          }
        }
        toRemove.forEach((k) => { try { ls.removeItem(k); } catch {} });
      }
    }
  } catch {}
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    const store = tx.objectStore('kv_config');
    for (const pid of pids) {
      store.delete(`persona_chat_v1::${pid}`);
      store.delete(`persona_long_v1::${pid}`);
    }
    if (!isSingle) {
      store.delete('persona_bonds_v1');
      store.delete('mkw_persona_bonds_v1');
    }
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error || new Error('IndexedDB transaction error'));
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } catch {}
  try {
    if (typeof MKW_Personas !== 'undefined') {
      if (isSingle) {
        if (typeof MKW_Personas.clearBondForPersona === 'function') MKW_Personas.clearBondForPersona(targetPid);
        if (typeof MKW_Personas.clearLastTurnSig === 'function') MKW_Personas.clearLastTurnSig(targetPid);
      } else {
        if (typeof MKW_Personas.clearAllBonds === 'function') MKW_Personas.clearAllBonds();
        if (typeof MKW_Personas.clearPantryAndDiary === 'function') MKW_Personas.clearPantryAndDiary();
        if (typeof MKW_Personas.clearLastTurnSig === 'function') MKW_Personas.clearLastTurnSig('all');
      }
    }
  } catch {}
  return { clearedCount: pids.size, scope: isSingle ? targetPid : 'all' };
}

async function clearAllPersonaMemoriesHard() {
  return clearPersonaMemoriesHard('all');
}

const MKW_DraftStore = (() => {
  const SS_KEY = 'mkw_dialog_drafts_session_v1';
  const mem = Object.create(null);

  function readAllFromSession() {
    try {
      const raw = getTopWin().sessionStorage?.getItem(SS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  }

  function writeAllToSession(obj) {
    try {
      getTopWin().sessionStorage?.setItem(SS_KEY, JSON.stringify(obj || {}));
    } catch {}
  }

  function resetOnHostBoot() {
    try {
      const topWin = getTopWin();
      if (topWin.__mkwDraftSessionInitialized) return;
      topWin.__mkwDraftSessionInitialized = true;
      for (const k of Object.keys(mem)) delete mem[k];
      topWin.sessionStorage?.removeItem(SS_KEY);
    } catch {}
  }

  function get(slotKey) {
    const k = String(slotKey || '').trim();
    if (!k) return '';
    if (Object.prototype.hasOwnProperty.call(mem, k)) {
      return String(mem[k] ?? '');
    }
    const all = readAllFromSession();
    const val = typeof all[k] === 'string' ? all[k] : '';
    mem[k] = val;
    return val;
  }

  let flushTimer = null;
  function flushToSession() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const all = readAllFromSession();
    for (const k of Object.keys(mem)) {
      if (mem[k]) all[k] = mem[k];
      else delete all[k];
    }
    writeAllToSession(all);
  }

  function set(slotKey, value, immediate = false) {
    const k = String(slotKey || '').trim();
    if (!k) return;
    const str = String(value ?? '');
    mem[k] = str;
    if (immediate || !str) {
      flushToSession();
      return;
    }
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flushToSession, 350);
  }

  function clear(slotKey) {
    set(slotKey, '', true);
  }

  function keys() { return Array.from(new Set([...Object.keys(readAllFromSession()), ...Object.keys(mem)])); }
  return { resetOnHostBoot, get, set, clear, keys, flush: flushToSession };
})();
