// ===== src/core/storageArtifacts.js =====
// 存储层：世界书快照/回滚记录、外部知识库、角色卡原始元文件备份（重构批次16自 storage.js 拆出）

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
      } catch (err) { storageWarning('saveRollbackSnapshot', err); }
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
        const list = Array.isArray(req.result) ? req.result.filter((s) => s?.scope !== 'global') : [];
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
  } catch (err) { storageWarning('saveExternalKbMetaFast', err); }
}

function loadExternalKbMetaFast() {
  try {
    const raw = getTopWin().localStorage?.getItem(KB_META_LS_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && typeof obj.count === 'number') return obj;
  } catch (err) { storageWarning('loadExternalKbMetaFast', err); }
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
  _externalKbEpoch += 1;
  saveExternalKbMetaFast(kbObj);
}

let _externalKbEpoch = 0;
let _loadExternalKbPromise = null;
async function loadExternalKB() {
  if (_loadExternalKbPromise) return await _loadExternalKbPromise;
  const myEpoch = _externalKbEpoch;
  const p = (async () => {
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
    if (myEpoch !== _externalKbEpoch) return null;
    if (res) saveExternalKbMetaFast(res);
    return res;
  } finally {
    if (_loadExternalKbPromise === p) _loadExternalKbPromise = null;
  }
  })();
  _loadExternalKbPromise = p;
  return await p;
}

async function clearExternalKB() {
  _externalKbEpoch += 1;
  _loadExternalKbPromise = null;
  try { getTopWin().localStorage?.removeItem(KB_META_LS_KEY); } catch (err) { storageWarning('clearExternalKB', err); }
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
    } catch (err) { storageWarning('clearExternalKB', err); }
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

let _originBackupsMetaCache = null;
let _originBackupsMetaPromise = null;
function invalidateOriginBackupsCache() { _originBackupsMetaCache = null; }

async function listOriginBackupsMeta(force = false) {
  if (!force && Array.isArray(_originBackupsMetaCache)) return _originBackupsMetaCache.slice();
  if (_originBackupsMetaPromise) return (await _originBackupsMetaPromise).slice();
  _originBackupsMetaPromise = (async () => {
    const db = await openLocalDB();
    const metaList = await new Promise((resolve, reject) => {
      const tx = db.transaction('origin_backups', 'readonly');
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      const store = tx.objectStore('origin_backups');
      if (typeof store.openCursor === 'function') {
        const metas = [];
        const req = store.openCursor();
        req.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor) {
            metas.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            resolve(metas);
            return;
          }
          const v = cursor.value;
          if (v && typeof v === 'object') {
            metas.push({
              id: v.id,
              charName: v.charName || '',
              charAvatar: v.charAvatar || '',
              createdAt: v.createdAt || 0,
              note: v.note || '',
              bookNames: Object.keys(v.books || {}),
              chatBackup: v.chatBackup ? { ...v.chatBackup } : null,
            });
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
      } else {
        const req = store.getAll();
        req.onsuccess = () => {
          const list = (Array.isArray(req.result) ? req.result : []).map((v) => ({
            id: v.id,
            charName: v.charName || '',
            charAvatar: v.charAvatar || '',
            createdAt: v.createdAt || 0,
            note: v.note || '',
            bookNames: Object.keys(v.books || {}),
            chatBackup: v.chatBackup ? { ...v.chatBackup } : null,
          }));
          list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      }
    });
    _originBackupsMetaCache = metaList;
    return metaList;
  })().finally(() => {
    _originBackupsMetaPromise = null;
  });
  return (await _originBackupsMetaPromise).slice();
}

async function getOriginBackupById(id) {
  if (!id) return null;
  const db = await openLocalDB();
  return await new Promise((resolve, reject) => {
    const tx = db.transaction('origin_backups', 'readonly');
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    const req = tx.objectStore('origin_backups').get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function hasOriginBackupByAvatar(charAvatar) {
  if (!charAvatar) return false;
  const metas = await listOriginBackupsMeta();
  return metas.some((x) => x.charAvatar === charAvatar);
}

async function listOriginBackups(force = false) {
  if (force) invalidateOriginBackupsCache();
  const db = await openLocalDB();
  return await new Promise((resolve, reject) => {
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
}

async function getOriginBackupByAvatar(charAvatar) {
  if (!charAvatar) return null;
  const metas = await listOriginBackupsMeta();
  const hit = metas.find((x) => x.charAvatar === charAvatar);
  if (!hit || !hit.id) return null;
  return await getOriginBackupById(hit.id);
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
