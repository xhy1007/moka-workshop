// ===== src/core/fileLibrary.js =====
/**
 * 共享文件库（v2.3.6）
 * - 文件内容只存一份（scoped_session::file_library::__global__）
 * - 统筹文件篮 / 策划参考资料各自保存独立引用清单，互不影响
 * - 策划引用按角色卡隔离；文件不提供删除资产能力，只能取消引用
 */
const MKW_FileLibrary = (function () {
  const NS = 'file_library';
  const KEY = '__global__';
  const REF_LS_PREFIX = 'mkw_file_refs_v1::';
  let cache = null;
  let loaded = false;
  let loadingPromise = null;
  const refCache = new Map();

  function hashText(s) {
    const str = String(s || '');
    try { if (typeof _mkwFastStrHash === 'function') return _mkwFastStrHash(str); } catch {}
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (Math.imul(h, 31) + str.charCodeAt(i)) | 0;
    return String(h >>> 0);
  }
  function normFile(f) {
    const content = String(f?.content || '');
    const name = String(f?.name || 'attachment.txt').trim() || 'attachment.txt';
    const hash = String(f?.hash || hashText(name + '\n' + content));
    const id = String(f?.id || 'fl_' + hash);
    return {
      id, hash, name, content,
      tokens: Number(f?.tokens) || 0,
      bytes: Number(f?.bytes) > 0 ? Number(f?.bytes) : content.length,
      enabled: f?.enabled !== false,
      addedAt: Number(f?.addedAt) || Date.now(),
    };
  }
  function getCardKey() {
    try {
      if (typeof getCurrentCharacterKeyFast === 'function') return String(getCurrentCharacterKeyFast() || '__global__');
      if (typeof getCurrentCharInfo === 'function') return String(getCurrentCharInfo()?.avatar || getCurrentCharInfo()?.name || '__global__');
    } catch {}
    return '__global__';
  }
  function readRefsLocal(cardKey) {
    const ck = String(cardKey || '__global__');
    if (refCache.has(ck)) return refCache.get(ck).slice();
    try {
      const raw = getTopWin()?.localStorage?.getItem(REF_LS_PREFIX + ck);
      const arr = raw ? JSON.parse(raw) : [];
      const list = Array.isArray(arr) ? Array.from(new Set(arr.map(String).filter(Boolean))) : [];
      refCache.set(ck, list);
      return list.slice();
    } catch { refCache.set(ck, []); return []; }
  }
  function writeRefsLocal(cardKey, ids) {
    const ck = String(cardKey || '__global__');
    const list = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean)));
    refCache.set(ck, list);
    try { getTopWin()?.localStorage?.setItem(REF_LS_PREFIX + ck, JSON.stringify(list)); } catch {}
    return list;
  }
  async function loadLibrary(force = false) {
    if (loaded && !force && Array.isArray(cache)) return cache.slice();
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      let list = [];
      try {
        if (typeof loadScopedChatSession === 'function') {
          const data = await loadScopedChatSession(NS, KEY);
          const raw = Array.isArray(data?.history) ? data.history : [];
          list = raw.filter((x) => x && x.name && typeof x.content === 'string').map(normFile);
        }
      } catch {}
      if (list.length === 0) {
        try {
          if (typeof loadScopedChatSession === 'function') {
            const data = await loadScopedChatSession('preset_basket', KEY);
            const raw = Array.isArray(data?.history) ? data.history : [];
            list = raw.filter((x) => x && x.name && typeof x.content === 'string').map(normFile);
            if (list.length > 0) await saveLibraryToStorage(list);
          }
        } catch {}
      }
      cache = list;
      loaded = true;
      return list.slice();
    })();
    try { return await loadingPromise; } finally { loadingPromise = null; }
  }
  async function saveLibraryToStorage(list) {
    cache = Array.isArray(list) ? list.slice() : [];
    loaded = true;
    try {
      if (typeof saveScopedChatSession === 'function') {
        await saveScopedChatSession(NS, KEY, cache, '');
      }
    } catch {}
    return cache.slice();
  }
  async function ingestFiles(files, opts = {}) {
    const base = await loadLibrary(false);
    const byHash = new Map(base.map((f) => [f.hash + '::' + f.name, f]));
    const byId = new Map(base.map((f) => [f.id, f]));
    let changed = false;
    const out = [];
    for (const raw of (Array.isArray(files) ? files : [])) {
      if (!raw || typeof raw.content !== 'string' || !raw.name) continue;
      const nf = normFile(raw);
      const key = nf.hash + '::' + nf.name;
      const old = byId.get(nf.id) || byHash.get(key);
      if (old) {
        const updated = { ...old, ...nf, id: old.id, addedAt: old.addedAt || nf.addedAt };
        byId.set(updated.id, updated);
        byHash.set(key, updated);
        out.push(updated);
      } else {
        byId.set(nf.id, nf);
        byHash.set(key, nf);
        out.push(nf);
        changed = true;
      }
    }
    if (changed || opts.forceSave) {
      await saveLibraryToStorage(Array.from(byId.values()));
      try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('file_library:changed', { action: 'add', count: out.length }); } catch {}
    } else {
      cache = Array.from(byId.values());
    }
    return out;
  }
  function getCached() { return Array.isArray(cache) ? cache.slice() : []; }
  function getById(id) {
    const f = (cache || []).find((x) => x.id === String(id || ''));
    return f || null;
  }
  const PLANNER_BASKET_LS_PREFIX = 'mkw_planner_basket_v1::';
  const plannerBasketCache = new Map();

  function readPlannerBasketLocal(cardKey) {
    const ck = String(cardKey || '__global__');
    if (plannerBasketCache.has(ck)) return plannerBasketCache.get(ck).map((x) => ({ id: x.id, enabled: x.enabled !== false }));
    try {
      const raw = getTopWin()?.localStorage?.getItem(PLANNER_BASKET_LS_PREFIX + ck);
      if (raw !== null && raw !== undefined) {
        const arr = JSON.parse(raw);
        const seen = new Set();
        const list = [];
        for (const item of (Array.isArray(arr) ? arr : [])) {
          const id = String(typeof item === 'string' ? item : (item?.id || '')).trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          list.push({ id, enabled: typeof item === 'string' ? true : item?.enabled !== false });
        }
        plannerBasketCache.set(ck, list);
        return list.map((x) => ({ ...x }));
      }
    } catch {}
    // 兼容迁移旧版 mkw_file_refs_v1
    const legacy = readRefsLocal(ck).map((id) => ({ id, enabled: true }));
    plannerBasketCache.set(ck, legacy);
    return legacy.map((x) => ({ ...x }));
  }

  function writePlannerBasketLocal(cardKey, items) {
    const ck = String(cardKey || '__global__');
    const seen = new Set();
    const list = [];
    for (const item of (Array.isArray(items) ? items : [])) {
      const id = String(typeof item === 'string' ? item : (item?.id || '')).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push({ id, enabled: typeof item === 'string' ? true : item?.enabled !== false });
    }
    plannerBasketCache.set(ck, list);
    try { getTopWin()?.localStorage?.setItem(PLANNER_BASKET_LS_PREFIX + ck, JSON.stringify(list)); } catch {}
    // 同步旧 refs 为已启用项，保证全链路兼容
    writeRefsLocal(ck, list.filter((x) => x.enabled).map((x) => x.id));
    return list.map((x) => ({ ...x }));
  }

  function getPlannerBasket(cardKey = getCardKey()) {
    const entries = readPlannerBasketLocal(cardKey);
    const byId = new Map((cache || []).map((f) => [f.id, f]));
    const out = [];
    for (const e of entries) {
      const f = byId.get(e.id);
      if (f) out.push({ ...f, enabled: e.enabled !== false });
    }
    return out;
  }

  function addPlannerBasketRef(cardKey, fileId, enabled = true) {
    const fid = String(fileId || '').trim();
    if (!fid) return readPlannerBasketLocal(cardKey);
    const cur = readPlannerBasketLocal(cardKey);
    const hit = cur.find((x) => x.id === fid);
    if (hit) hit.enabled = enabled !== false;
    else cur.push({ id: fid, enabled: enabled !== false });
    return writePlannerBasketLocal(cardKey, cur);
  }

  function removePlannerBasketRef(cardKey, fileId) {
    const fid = String(fileId || '').trim();
    return writePlannerBasketLocal(cardKey, readPlannerBasketLocal(cardKey).filter((x) => x.id !== fid));
  }

  function togglePlannerBasketEnabled(cardKey, fileId, enabled) {
    const fid = String(fileId || '').trim();
    const cur = readPlannerBasketLocal(cardKey);
    const hit = cur.find((x) => x.id === fid);
    if (hit) hit.enabled = Boolean(enabled);
    else if (fid) cur.push({ id: fid, enabled: Boolean(enabled) });
    return writePlannerBasketLocal(cardKey, cur);
  }

  function setPlannerBasketAllEnabled(cardKey, enabled) {
    const cur = readPlannerBasketLocal(cardKey).map((x) => ({ id: x.id, enabled: Boolean(enabled) }));
    return writePlannerBasketLocal(cardKey, cur);
  }

  function clearPlannerBasket(cardKey) {
    return writePlannerBasketLocal(cardKey, []);
  }

  function getRefs(cardKey = getCardKey()) {
    return readPlannerBasketLocal(cardKey).filter((x) => x.enabled).map((x) => x.id);
  }
  function setRefs(cardKey, ids) {
    const idList = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean)));
    return writePlannerBasketLocal(cardKey, idList.map((id) => ({ id, enabled: true })));
  }
  function addRef(cardKey, fileId) { return addPlannerBasketRef(cardKey, fileId, true); }
  function removeRef(cardKey, fileId) { return togglePlannerBasketEnabled(cardKey, fileId, false); }
  function resolveRefs(cardKey = getCardKey()) {
    const ids = new Set(getRefs(cardKey));
    return (cache || []).filter((f) => ids.has(f.id));
  }
  async function addFilesToRefs(cardKey, files) {
    const records = await ingestFiles(files);
    const cur = readPlannerBasketLocal(cardKey);
    for (const r of records) {
      const hit = cur.find((x) => x.id === r.id);
      if (hit) hit.enabled = true;
      else cur.push({ id: r.id, enabled: true });
    }
    writePlannerBasketLocal(cardKey, cur);
    return resolveRefs(cardKey);
  }
  async function migrateBasket(basketFiles) {
    const records = await ingestFiles(basketFiles);
    return records;
  }
  async function deleteFile(fileId, fileName = '') {
    const fid = String(fileId || '').trim();
    const fname = String(fileName || '').trim();
    const base = await loadLibrary(false);
    const target = base.find((x) => (fid && x.id === fid) || (fname && x.name === fname)) || null;
    const matchId = target?.id || fid;
    const matchName = target?.name || fname;
    const next = base.filter((x) => {
      if (matchId && x.id === matchId) return false;
      if (matchName && x.name === matchName) return false;
      return true;
    });
    await saveLibraryToStorage(next);
    // 清理策划所有角色卡本地文件篮与旧引用缓存
    try {
      const ls = getTopWin()?.localStorage;
      if (ls && matchId) {
        const keys = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (k && (k.startsWith(PLANNER_BASKET_LS_PREFIX) || k.startsWith(REF_LS_PREFIX))) keys.push(k);
        }
        for (const k of keys) {
          try {
            const arr = JSON.parse(ls.getItem(k) || '[]');
            if (!Array.isArray(arr)) continue;
            if (k.startsWith(PLANNER_BASKET_LS_PREFIX)) {
              const filtered = arr.filter((it) => String(typeof it === 'string' ? it : (it?.id || '')) !== matchId);
              ls.setItem(k, JSON.stringify(filtered));
              plannerBasketCache.delete(k.slice(PLANNER_BASKET_LS_PREFIX.length));
            } else {
              const filtered = arr.filter((id) => String(id) !== matchId);
              ls.setItem(k, JSON.stringify(filtered));
              refCache.delete(k.slice(REF_LS_PREFIX.length));
            }
          } catch {}
        }
      }
    } catch {}
    // 同步清理统筹 preset_basket 持久化记录，避免切回统筹时复活已删文件
    try {
      if (typeof loadScopedChatSession === 'function' && typeof saveScopedChatSession === 'function') {
        const psData = await loadScopedChatSession('preset_basket', KEY);
        const psRaw = Array.isArray(psData?.history) ? psData.history : [];
        const psNext = psRaw.filter((x) => {
          if (!x) return false;
          if (matchId && x.id === matchId) return false;
          if (matchName && x.name === matchName) return false;
          return true;
        });
        if (psNext.length !== psRaw.length) {
          await saveScopedChatSession('preset_basket', KEY, psNext, '');
        }
      }
    } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('file_library:changed', { action: 'delete', id: matchId, name: matchName }); } catch {}
    return { removed: true, id: matchId, name: matchName };
  }

  async function ensureInitialized() {
    await loadLibrary(false);
    return getCached();
  }
  return {
    getCardKey, loadLibrary, ensureInitialized, saveLibraryToStorage, ingestFiles, migrateBasket,
    getCached, getById, getRefs, setRefs, addRef, removeRef, resolveRefs, addFilesToRefs,
    getPlannerBasket, addPlannerBasketRef, removePlannerBasketRef, togglePlannerBasketEnabled,
    setPlannerBasketAllEnabled, clearPlannerBasket, deleteFile,
    hashText, normFile,
  };
})();
