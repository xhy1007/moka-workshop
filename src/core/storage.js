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

let _sharedLocalDb = null;
let _sharedLocalDbPromise = null;

function closeSharedLocalDB() {
  cancelPendingStSettingsSync();
  if (_sharedLocalDb) {
    _sharedLocalDb.onclose = _sharedLocalDb.onversionchange = null;
    try { _sharedLocalDb.close(); } catch (err) { storageWarning('关闭本地数据库', err); }
  }
  _sharedLocalDb = null;
  _sharedLocalDbPromise = null;
}

function ensureLocalDBStores(db, upgradeTx = null) {
  if (!db) return;
  let snapStore = null;
  if (!db.objectStoreNames.contains('snapshots')) {
    snapStore = db.createObjectStore('snapshots', { keyPath: 'id' });
  } else if (upgradeTx) {
    try { snapStore = upgradeTx.objectStore('snapshots'); } catch {}
  }
  if (snapStore && typeof snapStore.createIndex === 'function') {
    try {
      if (!snapStore.indexNames || typeof snapStore.indexNames.contains !== 'function' || !snapStore.indexNames.contains('by_card_created')) {
        snapStore.createIndex('by_card_created', ['cardKey', 'createdAt'], { unique: false });
      }
    } catch (err) { storageWarning('创建快照索引', err); }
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
  if (disposed) return Promise.reject(new Error('工坊已卸载'));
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
        ensureLocalDBStores(ev.target.result, ev.target.transaction);
      };
      req.onsuccess = () => {
        const db = req.result;
        if (disposed || _sharedLocalDbPromise !== pending) {
          db.close();
          return reject(new Error('本地数据库连接已取消'));
        }
        _sharedLocalDb = db;
        try {
          db.onclose = () => { _sharedLocalDb = null; _sharedLocalDbPromise = null; };
          db.onversionchange = () => { closeSharedLocalDB(); };
        } catch (err) { storageWarning('openLocalDB', err); }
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

  function clearAll() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    for (const k of Object.keys(mem)) delete mem[k];
    try { getTopWin().sessionStorage?.removeItem(SS_KEY); } catch (err) { storageWarning('clearAll', err); }
    try {
      if (typeof window !== 'undefined' && window !== getTopWin()) {
        window.sessionStorage?.removeItem(SS_KEY);
      }
    } catch (err) { storageWarning('clearAll', err); }
  }

  function keys() { return Array.from(new Set([...Object.keys(readAllFromSession()), ...Object.keys(mem)])); }
  return { resetOnHostBoot, get, set, clear, clearAll, keys, flush: flushToSession };
})();


// ==================== v1.9.18 清空脚本本地数据（绝不触碰酒馆本体数据） ====================
