// ===== src/albumService.js =====
/**
 * 幕后工坊 · 独立角色卡图库存储与图像引擎
 * - 独立 IndexedDB（ST_Moka_Album_DB_v1），与配置/快照/元文件物理隔离
 * - 原图 Blob 单独存 photo_blobs 表，列表仅加载 ~30KB 缩略图，避免手机 WebView OOM
 * - 分级严格为 SFW / NSFW 两档（控制遮罩），标签完全由用户手动选择，不再自动生成英文标签
 * - 角色名仅从当前角色卡绑定世界书 / 套皮资料库的单独角色条目提取，不扫描聊天正文
 * - 内置零依赖纯前端 ZIP 解包器，突破安卓文件管理器单选限制，支持打包 ZIP 一键批量导入
 */



const DEFAULT_ALBUM_RATINGS = [
  { id: 'sfw', name: 'SFW', isNsfw: false, builtin: true },
  { id: 'nsfw', name: 'NSFW', isNsfw: true, builtin: true },
];

const IMG_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|jfif)$/i;
const ALBUM_COVER_THUMB_PREFIX = 'cover:';
const ALBUM_META_CLEANUP_KEY = 'st_moka_album_meta_cleanup_v2';
const ALBUM_META_CLEANUP_VERSION = '2';
const ALBUM_PERSISTABLE_URL_MAX = 4096;

const NON_CHAR_ENTRY_RE = /(系统|规则|设定|变量|状态|世界观|背景|目录|说明|元信息|模板|提示|序幕|事件|地点|势力|组织|物品|技能|日志|面板|样式|正则|脚本|指令|前言|摘要|总结|回忆|大纲|剧情|开场|格式|写作|文风|视角|禁忌|注意|世界书|索引|总览|概览|介绍|更新|版权|作者|声明|初始化|触发|指南|教程|备注|附注|杂项|通用|全局|主线|支线|地图|时间线|年表|阵营|种族|职业|装备|道具|货币|商店|任务|成就|好感|属性|数值|HUD|CSS|HTML|JS|JSON|UI|GUI|ACU|MVU|Prompt|System|Rule|Setting|World|Lore|Status|Var|Macro)/i;

function guessImageMime(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'jfif') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'avif') return 'image/avif';
  return 'image/png';
}

let _sharedAlbumDb = null;
let _sharedAlbumDbPromise = null;
const _albumMemCache = {
  albumsLoaded: false,
  albums: [],
  photosLoaded: false,
  photos: [],
  photosByAlbum: new Map(),
  charSugCardKey: '',
  charSugList: [],
  charSugTs: 0,
};
let _albumMetaCleanupPromise = null;
let _albumMetaCleanupDone = false;

function invalidateAlbumCache() {
  _albumMemCache.albumsLoaded = false;
  _albumMemCache.photosLoaded = false;
  // 写入后释放旧的整库/按册元数据缓存，避免大图库在批量入库后继续占用大量内存。
  _albumMemCache.albums = [];
  _albumMemCache.photos = [];
  _albumMemCache.photosByAlbum.clear();
  if (typeof _albumListSeq === 'number') _albumListSeq += 1;
  if (typeof _albumPhotosSeq === 'number') _albumPhotosSeq += 1;
}

function closeSharedAlbumDB() {
  if (_sharedAlbumDb) {
    _sharedAlbumDb.onclose = _sharedAlbumDb.onversionchange = null;
    try { _sharedAlbumDb.close(); } catch (err) { storageWarning('关闭图库', err); }
  }
  _sharedAlbumDb = null;
  _sharedAlbumDbPromise = null;
  invalidateAlbumCache();
}

function openAlbumDB() {
  if (disposed) return Promise.reject(new Error('工坊已卸载'));
  if (_sharedAlbumDb) return Promise.resolve(_sharedAlbumDb);
  if (_sharedAlbumDbPromise) return _sharedAlbumDbPromise;
  let failedSync = false;
  let p;
  p = new Promise((resolve, reject) => {
    const fail = (err) => {
      failedSync = true;
      if (_sharedAlbumDbPromise === p) _sharedAlbumDbPromise = null;
      reject(err);
    };
    try {
      const topWin = getTopWin();
      const idb = topWin?.indexedDB || window.indexedDB;
      if (!idb) return fail(new Error('当前环境不支持 IndexedDB'));
      const req = idb.open(ALBUM_DB_NAME, ALBUM_DB_VER);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains('albums')) {
          db.createObjectStore('albums', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('ratings')) {
          db.createObjectStore('ratings', { keyPath: 'id' });
        }
        let photoStore;
        if (!db.objectStoreNames.contains('photos')) {
          photoStore = db.createObjectStore('photos', { keyPath: 'id' });
        } else {
          photoStore = ev.target.transaction.objectStore('photos');
        }
        if (photoStore && typeof photoStore.createIndex === 'function' && (!photoStore.indexNames || typeof photoStore.indexNames.contains !== 'function' || !photoStore.indexNames.contains('by_albumId'))) {
          try { photoStore.createIndex('by_albumId', 'albumId', { unique: false }); } catch {}
        }
        if (!db.objectStoreNames.contains('photo_blobs')) {
          db.createObjectStore('photo_blobs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('photo_thumbs')) {
          db.createObjectStore('photo_thumbs', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        if (disposed || _sharedAlbumDbPromise !== p) {
          req.result.close();
          return fail(new Error('图库连接已取消'));
        }
        _sharedAlbumDb = req.result;
        try {
          _sharedAlbumDb.onclose = () => { _sharedAlbumDb = null; _sharedAlbumDbPromise = null; };
          _sharedAlbumDb.onversionchange = () => { closeSharedAlbumDB(); };
        } catch (err) { storageWarning('openAlbumDB', err); }
        resolve(_sharedAlbumDb);
      };
      req.onerror = () => fail(req.error || new Error('打开图库数据库失败'));
      req.onblocked = () => fail(new Error('图库数据库被其他标签页占用，请稍后重试'));
    } catch (err) {
      fail(err || new Error('打开图库数据库失败'));
    }
  });
  if (!failedSync) {
    _sharedAlbumDbPromise = p;
    p.catch(() => {
      if (_sharedAlbumDbPromise === p) _sharedAlbumDbPromise = null;
    });
  }
  return p;
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function waitAlbumTx(tx, invalidate = true) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      if (invalidate) invalidateAlbumCache();
      resolve();
    };
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function getAlbumCurrentCardKey() {
  const { name, char, boundBook } = getCurrentCharInfo();
  const key = String(char?.avatar || name || boundBook || '').trim();
  const hasCard = Boolean(char || name || boundBook);
  const rawCardName = hasCard
    ? String(name || key.replace(/\.png$/i, '') || boundBook || '').trim()
    : '';
  return {
    cardKey: key || '__global_unassigned__',
    cardName: rawCardName || '未打开角色卡（通用图库）',
    rawCardName,
    hasCard,
  };
}

/**
 * 分级严格固定为 SFW / NSFW 两档
 */
async function albumListRatings() {
  return [...DEFAULT_ALBUM_RATINGS];
}

let _albumListInFlight = null;
let _albumPhotosInFlight = null;
let _albumListSeq = 0;
let _albumPhotosSeq = 0;

async function albumListAll(force = false) {
  if (!force && _albumMemCache.albumsLoaded) return _albumMemCache.albums.slice();
  if (!force && _albumListInFlight) return (await _albumListInFlight).slice();
  const mySeq = ++_albumListSeq;
  const p = (async () => {
    const db = await openAlbumDB();
    const tx = db.transaction('albums', 'readonly');
    const all = (await idbReq(tx.objectStore('albums').getAll())) || [];
    const list = all.filter((a) => a && a.id);
    if (mySeq === _albumListSeq) {
      _albumMemCache.albums = list;
      _albumMemCache.albumsLoaded = true;
    }
    return mySeq === _albumListSeq ? _albumMemCache.albums : list;
  })();
  _albumListInFlight = p;
  try {
    return (await p).slice();
  } finally {
    if (_albumListInFlight === p) _albumListInFlight = null;
  }
}

async function albumListAllPhotos(force = false) {
  if (!force && _albumMemCache.photosLoaded) return _albumMemCache.photos.slice();
  if (!force && _albumPhotosInFlight) return (await _albumPhotosInFlight).slice();
  const mySeq = ++_albumPhotosSeq;
  const p = (async () => {
    const db = await openAlbumDB();
    const topWin = getTopWin();
    const IDBKeyRangeRef = topWin?.IDBKeyRange || (typeof IDBKeyRange !== 'undefined' ? IDBKeyRange : null);
    // 轻量元数据读取：用游标逐条剥离 legacy thumbBlob，避免 getAll() 把大量旧 Blob 一次读入内存。
    // 每 200 条让出一次主线程，几千/上万张图时首屏与滚动不会被长事务卡死。
    const legacyThumbIds = [];
    const list = [];
    const CHUNK = IDBKeyRangeRef ? 200 : Number.MAX_SAFE_INTEGER;
    let lastKey = null;
    let done = false;
    while (!done) {
      const tx = db.transaction('photos', 'readonly');
      const store = tx.objectStore('photos');
      const range = lastKey !== null && IDBKeyRangeRef
        ? IDBKeyRangeRef.lowerBound(lastKey, true)
        : null;
      await new Promise((resolve, reject) => {
        const req = range ? store.openCursor(range) : store.openCursor();
        let processed = 0;
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur || processed >= CHUNK) {
            if (!cur) done = true;
            resolve();
            return;
          }
          const p = cur.value;
          if (p && p.id) {
            const hasLegacyBlob = Boolean(p.thumbBlob);
            if (hasLegacyBlob) legacyThumbIds.push(p.id);
            list.push(albumSanitizePhotoMeta(p));
          }
          lastKey = cur.key;
          processed += 1;
          cur.continue();
        };
        req.onerror = () => reject(req.error || new Error('读取图库照片失败'));
      });
      if (!done) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (legacyThumbIds.length > 0) {
      scheduleLegacyThumbMigration(legacyThumbIds);
    }
    if (mySeq === _albumPhotosSeq) {
      _albumMemCache.photos = list;
      _albumMemCache.photosLoaded = true;
    }
    return mySeq === _albumPhotosSeq ? _albumMemCache.photos : list;
  })();
  _albumPhotosInFlight = p;
  try {
    return (await p).slice();
  } finally {
    if (_albumPhotosInFlight === p) _albumPhotosInFlight = null;
  }
}

/**
 * 图库封面列表的轻量摘要：不读取整张表，只用 by_albumId 索引 count + 单条封面记录。
 * 首次点开图库时先据此秒开书架，照片元数据在后台分片加载后再补全封面与标签。
 */
async function albumGetAlbumSummaries(force = false) {
  const albums = await albumListAll(force);
  const db = await openAlbumDB();
  const tx = db.transaction('photos', 'readonly');
  const store = tx.objectStore('photos');
  let hasIdx = false;
  try {
    hasIdx = Boolean(store.indexNames && typeof store.indexNames.contains === 'function' && store.indexNames.contains('by_albumId') && typeof store.index === 'function');
  } catch {}
  const cachedPhotos = _albumMemCache.photosLoaded && Array.isArray(_albumMemCache.photos)
    ? _albumMemCache.photos
    : null;
  const cachedByAlbum = new Map();
  if (cachedPhotos) {
    for (const p of cachedPhotos) {
      if (!p || !p.albumId) continue;
      let arr = cachedByAlbum.get(p.albumId);
      if (!arr) { arr = []; cachedByAlbum.set(p.albumId, arr); }
      arr.push(p);
    }
  }
  const countReqs = albums.map((alb) => {
    try {
      if (!hasIdx) return Promise.resolve(-1);
      return idbReq(store.index('by_albumId').count(alb.id)).catch(() => -1);
    } catch { return Promise.resolve(-1); }
  });
  const coverReqs = albums.map((alb) => {
    try {
      if (!alb.coverPhotoId) return Promise.resolve(null);
      return idbReq(store.get(alb.coverPhotoId)).catch(() => null);
    } catch { return Promise.resolve(null); }
  });
  const [counts, covers] = await Promise.all([
    Promise.all(countReqs),
    Promise.all(coverReqs),
  ]);
  const result = new Map();
  albums.forEach((alb, idx) => {
    const cached = cachedByAlbum.get(alb.id) || [];
    const countFromIdx = Number(counts[idx]);
    const count = countFromIdx >= 0 ? countFromIdx : cached.length;
    let coverPhoto = null;
    const rawCover = covers[idx];
    if (rawCover && rawCover.id) {
      coverPhoto = albumSanitizePhotoMeta(rawCover);
    }
    if (!coverPhoto && cached.length > 0) {
      coverPhoto = cached[0];
      for (let i = 1; i < cached.length; i++) {
        if ((cached[i].createdAt || 0) > (coverPhoto.createdAt || 0)) coverPhoto = cached[i];
      }
    }
    const persistedTotal = Number(alb.totalBytes);
    let totalBytes = Number.isFinite(persistedTotal) ? persistedTotal : 0;
    let latestTime = Number(alb.updatedAt || alb.createdAt || 0);
    const byAlbumCache = !Number.isFinite(persistedTotal) ? _albumMemCache.photosByAlbum.get(alb.id) : null;
    const known = cached.length > 0 ? cached : (Array.isArray(byAlbumCache) && byAlbumCache.length > 0 ? byAlbumCache : null);
    if (known) {
      if (!Number.isFinite(persistedTotal)) totalBytes = known.reduce((acc, p) => acc + (Number(p.sizeBytes) || 0), 0);
      for (const p of known) {
        const t = Number(p.updatedAt || p.createdAt || 0);
        if (t > latestTime) latestTime = t;
      }
    }
    result.set(alb.id, { count, coverPhoto, totalBytes, latestTime });
  });
  return result;
}

let _legacyThumbMigRunning = false;
function scheduleLegacyThumbMigration(photoIds = []) {
  if (_legacyThumbMigRunning || disposed) return;
  const queue = Array.from(new Set((Array.isArray(photoIds) ? photoIds : []).filter(Boolean)));
  if (queue.length === 0) return;
  _legacyThumbMigRunning = true;
  const yieldIdle = (ms = 120) => new Promise((resolve) => {
    const rIC = typeof requestIdleCallback === 'function' ? requestIdleCallback : null;
    if (rIC) {
      rIC(() => setTimeout(resolve, ms), { timeout: 600 });
    } else {
      setTimeout(resolve, ms);
    }
  });
  (async () => {
    try {
      const db = await openAlbumDB();
      if (!db.objectStoreNames.contains('photo_thumbs')) return;
      const CHUNK = 6;
      for (let i = 0; i < queue.length; i += CHUNK) {
        if (disposed || !_sharedAlbumDb) break;
        await yieldIdle(120);
        if (disposed || !_sharedAlbumDb) break;
        const batch = queue.slice(i, i + CHUNK);
        try {
          const tx = db.transaction(['photos', 'photo_thumbs'], 'readwrite');
          const pStore = tx.objectStore('photos');
          const tStore = tx.objectStore('photo_thumbs');
          for (const pid of batch) {
            const rec = await idbReq(pStore.get(pid)).catch(() => null);
            if (!rec || !rec.thumbBlob) continue;
            const blob = rec.thumbBlob;
            tStore.put({ id: pid, blob });
            rec.thumbBlob = null;
            rec.hasSplitThumb = true;
            pStore.put(rec);
          }
          await waitAlbumTx(tx, false);
        } catch {}
      }
    } catch {
      // 后台静默迁移失败不影响主流程
    } finally {
      _legacyThumbMigRunning = false;
    }
  })();
}

function albumSanitizePersistedImageUrl(rawUrl) {
  const raw = String(rawUrl || '');
  if (!raw || raw.length > ALBUM_PERSISTABLE_URL_MAX + 128) return '';
  const s = raw.trim();
  if (!s || s.length > ALBUM_PERSISTABLE_URL_MAX) return '';
  if (/^(?:data|blob):/i.test(s)) return '';
  if (/^(?:javascript|vbscript|file|chrome-extension):/i.test(s)) return '';
  if (/["'<>\x60]/.test(s)) return '';
  if (/^\/\//.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
  return s;
}

/** 聊天图源的稳定小指纹：用于替换 data/blob 原始 src 做快速去重。 */
function albumHashSourceKey(raw) {
  const s = String(raw || '');
  if (!s) return '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function albumSanitizePhotoMeta(p) {
  const legacyBlob = Boolean(p.thumbBlob);
  return {
    ...p,
    ratingId: p.ratingId === 'nsfw' ? 'nsfw' : 'sfw',
    url: albumSanitizePersistedImageUrl(p.url),
    sourceUrl: albumSanitizePersistedImageUrl(p.sourceUrl),
    thumbBlob: null,
    hasSplitThumb: Boolean(p.hasSplitThumb || legacyBlob),
  };
}

function albumLegacyMetaCleanupNeeded() {
  if (_albumMetaCleanupDone) return false;
  if (_albumMetaCleanupPromise) return true;
  try {
    const ls = getTopWin()?.localStorage;
    if (ls && ls.getItem(ALBUM_META_CLEANUP_KEY) === ALBUM_META_CLEANUP_VERSION) {
      _albumMetaCleanupDone = true;
      return false;
    }
  } catch {}
  return true;
}

function albumLegacyMetaCleanupYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 2.4.3 以前的聊天图库把 st-chatu8 的整图 data URL 原样写进了 url/sourceUrl。
 * 这里按“少量记录一个事务 + 让出主线程”的顺序清理旧记录，避免一次读出 GB 级字符串。
 * 原图在 photo_blobs、缩略图在 photo_thumbs，清理 url/sourceUrl 不会丢图。
 */
async function albumEnsureLegacyPhotoMetaCleanup(onProgress = null) {
  if (!albumLegacyMetaCleanupNeeded()) return true;
  if (_albumMetaCleanupPromise) return _albumMetaCleanupPromise;
  const run = (async () => {
    const db = await openAlbumDB();
    const ids = [];
    await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').openKeyCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(); return; }
        if (cur.primaryKey !== undefined && cur.primaryKey !== null) ids.push(cur.primaryKey);
        cur.continue();
      };
      req.onerror = () => reject(req.error || new Error('读取图库照片索引失败'));
    });
    const total = ids.length;
    const CHUNK = 4;
    let processed = 0;
    let changed = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      if (disposed) return false;
      const batch = ids.slice(i, i + CHUNK);
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      for (const id of batch) {
        const rec = await idbReq(store.get(id)).catch(() => null);
        if (!rec) continue;
        const nextUrl = albumSanitizePersistedImageUrl(rec.url);
        const nextSource = albumSanitizePersistedImageUrl(rec.sourceUrl);
        if (nextUrl !== rec.url || nextSource !== rec.sourceUrl) {
          rec.url = nextUrl;
          rec.sourceUrl = nextSource;
          store.put(rec);
          changed += 1;
        }
      }
      await waitAlbumTx(tx, false);
      processed += batch.length;
      if (typeof onProgress === 'function') {
        try { onProgress({ processed, total, changed }); } catch {}
      }
      await albumLegacyMetaCleanupYield();
    }
    if (disposed) return false;

    // 记录清理后重新汇总每册容量，同时兼容清理期间发生的新增/删除。
    const sums = new Map();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(); return; }
        const p = cur.value;
        if (p && p.albumId) {
          const bytes = Number(p.sizeBytes) || 0;
          sums.set(p.albumId, (sums.get(p.albumId) || 0) + bytes);
        }
        cur.continue();
      };
      req.onerror = () => reject(req.error || new Error('统计图库容量失败'));
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('albums', 'readwrite');
      const store = tx.objectStore('albums');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('写入图库容量失败'));
      tx.onabort = () => reject(tx.error || new Error('写入图库容量失败'));
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        const alb = cur.value;
        if (alb && alb.id) {
          const next = sums.get(alb.id) || 0;
          if (Number(alb.totalBytes) !== next) {
            alb.totalBytes = next;
            cur.update(alb);
          }
        }
        cur.continue();
      };
      req.onerror = () => reject(req.error || new Error('读取图库相册失败'));
    });
    invalidateAlbumCache();
    _albumMetaCleanupDone = true;
    try { getTopWin()?.localStorage?.setItem(ALBUM_META_CLEANUP_KEY, ALBUM_META_CLEANUP_VERSION); } catch {}
    if (typeof onProgress === 'function') {
      try { onProgress({ processed: total, total, changed, done: true }); } catch {}
    }
    return true;
  })();
  _albumMetaCleanupPromise = run.catch((err) => {
    storageWarning('整理旧图库元数据', err);
    return false;
  }).finally(() => {
    if (_albumMetaCleanupPromise) _albumMetaCleanupPromise = null;
  });
  return _albumMetaCleanupPromise;
}

async function albumListPhotosByAlbum(albumId) {
  if (!albumId) return [];
  const cached = _albumMemCache.photosByAlbum.get(albumId);
  if (cached) return cached.slice();
  const db = await openAlbumDB();
  const topWin = getTopWin();
  const IDBKeyRangeRef = topWin?.IDBKeyRange || (typeof IDBKeyRange !== 'undefined' ? IDBKeyRange : null);
  const tx = db.transaction('photos', 'readonly');
  const store = tx.objectStore('photos');
  const hasIdx = Boolean(store.indexNames && typeof store.indexNames.contains === 'function' && store.indexNames.contains('by_albumId') && typeof store.index === 'function');
  const source = hasIdx ? store.index('by_albumId') : store;
  const range = hasIdx && IDBKeyRangeRef ? IDBKeyRangeRef.only(albumId) : null;
  const rows = [];
  const legacyThumbIds = [];
  await new Promise((resolve, reject) => {
    const req = range ? source.openCursor(range) : source.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) { resolve(); return; }
      const p = cur.value;
      if (p && p.id && p.albumId === albumId) {
        const hasLegacyBlob = Boolean(p.thumbBlob);
        if (hasLegacyBlob) legacyThumbIds.push(p.id);
        rows.push(albumSanitizePhotoMeta(p));
      }
      cur.continue();
    };
    req.onerror = () => reject(req.error || new Error('读取图库照片失败'));
  });
  if (legacyThumbIds.length > 0) scheduleLegacyThumbMigration(legacyThumbIds);
  _albumMemCache.photosByAlbum.set(albumId, rows);
  return rows.slice();
}

async function albumListByCard(cardKey) {
  const db = await openAlbumDB();
  try {
    const tx = db.transaction('albums', 'readonly');
    const all = (await idbReq(tx.objectStore('albums').getAll())) || [];
    return all
      .filter((a) => a && a.cardKey === cardKey)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  } finally {
  }
}

async function albumCreate(cardKey, cardName, albumName) {
  const clean = String(albumName || '').trim().slice(0, 40);
  if (!clean) throw new Error('图库名称不能为空');
  const rec = {
    id: `alb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    cardKey,
    cardName: cardName || cardKey,
    name: clean,
    coverPhotoId: '',
    totalBytes: 0,
    createdAt: Date.now(),
  };
  const db = await openAlbumDB();
  try {
    const tx = db.transaction('albums', 'readwrite');
    tx.objectStore('albums').put(rec);
    await waitAlbumTx(tx);
    return rec;
  } finally {
  }
}

async function albumSetCover(albumId, photoId) {
  const db = await openAlbumDB();
  try {
    const tx = db.transaction('albums', 'readwrite');
    const rec = await idbReq(tx.objectStore('albums').get(albumId));
    if (rec) {
      rec.coverPhotoId = photoId || '';
      tx.objectStore('albums').put(rec);
    }
    await waitAlbumTx(tx);
    if (photoId) {
      albumEnsureHdCoverThumb(photoId).catch(() => {});
    }
  } finally {
  }
}

async function albumDelete(albumId) {
  const db = await openAlbumDB();
  try {
    const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
    const stores = hasThumbs ? ['albums', 'photos', 'photo_blobs', 'photo_thumbs'] : ['albums', 'photos', 'photo_blobs'];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore('albums').delete(albumId);
    const photos = (await idbReq(tx.objectStore('photos').getAll())) || [];
    for (const p of photos) {
      if (p && p.albumId === albumId) {
        tx.objectStore('photos').delete(p.id);
        tx.objectStore('photo_blobs').delete(p.id);
        if (hasThumbs) {
          tx.objectStore('photo_thumbs').delete(p.id);
          tx.objectStore('photo_thumbs').delete(`${ALBUM_COVER_THUMB_PREFIX}${p.id}`);
        }
      }
    }
    await waitAlbumTx(tx);
  } finally {
  }
}

async function albumListPhotosByCard(cardKey) {
  const db = await openAlbumDB();
  try {
    const tx = db.transaction('photos', 'readonly');
    const all = (await idbReq(tx.objectStore('photos').getAll())) || [];
    return all
      .filter((p) => p && p.cardKey === cardKey)
      .map((p) => ({
        ...p,
        ratingId: p.ratingId === 'nsfw' ? 'nsfw' : 'sfw',
      }));
  } finally {
  }
}

async function albumGetPhotoFullBlob(photoId) {
  const db = await openAlbumDB();
  try {
    const tx = db.transaction('photo_blobs', 'readonly');
    const rec = await idbReq(tx.objectStore('photo_blobs').get(photoId));
    return rec?.blob || null;
  } finally {
  }
}

async function albumGetThumbBlobsBatch(photoIds = []) {
  const map = new Map();
  const ids = Array.from(new Set((Array.isArray(photoIds) ? photoIds : []).filter(Boolean)));
  if (ids.length === 0) return map;
  const db = await openAlbumDB();
  if (!db.objectStoreNames.contains('photo_thumbs')) return map;
  const tx = db.transaction('photo_thumbs', 'readonly');
  const store = tx.objectStore('photo_thumbs');
  await Promise.all(ids.map((id) => (
    idbReq(store.get(id))
      .then((rec) => { if (rec?.blob) map.set(id, rec.blob); })
      .catch(() => {})
  )));
  return map;
}

async function albumGetCoverThumbBlobsBatch(photoIds = []) {
  const map = new Map();
  const ids = Array.from(new Set((Array.isArray(photoIds) ? photoIds : []).filter(Boolean)));
  if (ids.length === 0) return { map, missingIds: [] };
  const db = await openAlbumDB();
  if (!db.objectStoreNames.contains('photo_thumbs')) return { map, missingIds: ids };
  const tx = db.transaction('photo_thumbs', 'readonly');
  const store = tx.objectStore('photo_thumbs');
  await Promise.all(ids.map((id) => (
    idbReq(store.get(`${ALBUM_COVER_THUMB_PREFIX}${id}`))
      .then((rec) => { if (rec?.blob) map.set(id, rec.blob); })
      .catch(() => {})
  )));
  const missingIds = ids.filter((id) => !map.has(id));
  return { map, missingIds };
}

async function albumEnsureHdCoverThumb(photoId) {
  if (!photoId) return null;
  try {
    const db = await openAlbumDB();
    const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
    const coverKey = `${ALBUM_COVER_THUMB_PREFIX}${photoId}`;
    if (hasThumbs) {
      const rtx = db.transaction('photo_thumbs', 'readonly');
      const existing = await idbReq(rtx.objectStore('photo_thumbs').get(coverKey)).catch(() => null);
      if (existing?.blob) return existing.blob;
    }
    const fullBlob = await albumGetPhotoFullBlob(photoId);
    if (!fullBlob) return null;
    const coverBlob = await albumMakeCoverBlob(fullBlob);
    if (!coverBlob) return null;
    if (hasThumbs) {
      const wtx = db.transaction('photo_thumbs', 'readwrite');
      wtx.objectStore('photo_thumbs').put({ id: coverKey, blob: coverBlob });
      await waitAlbumTx(wtx, false);
    }
    return coverBlob;
  } catch {
    return null;
  }
}

async function albumEnsurePhotoThumb(photoId) {
  if (!photoId) return null;
  try {
    const db = await openAlbumDB();
    const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
    if (hasThumbs) {
      const rtx = db.transaction('photo_thumbs', 'readonly');
      const existing = await idbReq(rtx.objectStore('photo_thumbs').get(photoId)).catch(() => null);
      if (existing?.blob) return existing.blob;
    }
    const fullBlob = await albumGetPhotoFullBlob(photoId);
    if (!fullBlob) return null;
    const thumbBlob = await albumMakeThumbBlob(fullBlob, 512, 0.85);
    if (!thumbBlob) return null;
    if (hasThumbs) {
      const wtx = db.transaction('photo_thumbs', 'readwrite');
      wtx.objectStore('photo_thumbs').put({ id: photoId, blob: thumbBlob });
      await waitAlbumTx(wtx, false);
    }
    return thumbBlob;
  } catch {
    return null;
  }
}

async function albumUpdatePhotos(photoIds, mutatorFn) {
  const idSet = new Set(Array.isArray(photoIds) ? photoIds : [photoIds]);
  if (idSet.size === 0) return;
  const db = await openAlbumDB();
  try {
    const tx = db.transaction(['photos', 'albums'], 'readwrite');
    const store = tx.objectStore('photos');
    const aStore = tx.objectStore('albums');
    const deltas = new Map();
    for (const id of idSet) {
      const rec = await idbReq(store.get(id));
      if (!rec) continue;
      const oldAlbumId = rec.albumId;
      const oldBytes = Number(rec.sizeBytes) || 0;
      mutatorFn(rec);
      store.put(rec);
      const newAlbumId = rec.albumId;
      const newBytes = Number(rec.sizeBytes) || 0;
      if (oldAlbumId !== newAlbumId) {
        if (oldAlbumId && oldBytes > 0) deltas.set(oldAlbumId, (deltas.get(oldAlbumId) || 0) - oldBytes);
        if (newAlbumId && newBytes > 0) deltas.set(newAlbumId, (deltas.get(newAlbumId) || 0) + newBytes);
      } else if (oldAlbumId && newBytes !== oldBytes) {
        deltas.set(oldAlbumId, (deltas.get(oldAlbumId) || 0) + (newBytes - oldBytes));
      }
    }
    for (const [albumId, delta] of deltas) {
      if (!delta) continue;
      const alb = await idbReq(aStore.get(albumId)).catch(() => null);
      if (alb) {
        alb.totalBytes = Math.max(0, (Number(alb.totalBytes) || 0) + delta);
        aStore.put(alb);
      }
    }
    await waitAlbumTx(tx);
  } finally {
  }
}

async function albumDeletePhotos(photoIds) {
  const idSet = new Set(Array.isArray(photoIds) ? photoIds : [photoIds]);
  if (idSet.size === 0) return;
  const db = await openAlbumDB();
  try {
    const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
    const stores = hasThumbs ? ['photos', 'photo_blobs', 'photo_thumbs', 'albums'] : ['photos', 'photo_blobs', 'albums'];
    const tx = db.transaction(stores, 'readwrite');
    const pStore = tx.objectStore('photos');
    const aStore = tx.objectStore('albums');
    const deltas = new Map();
    for (const id of idSet) {
      const rec = await idbReq(pStore.get(id)).catch(() => null);
      if (rec && rec.albumId) {
        const bytes = Number(rec.sizeBytes) || 0;
        if (bytes > 0) deltas.set(rec.albumId, (deltas.get(rec.albumId) || 0) - bytes);
      }
      pStore.delete(id);
      tx.objectStore('photo_blobs').delete(id);
      if (hasThumbs) {
        tx.objectStore('photo_thumbs').delete(id);
        tx.objectStore('photo_thumbs').delete(`${ALBUM_COVER_THUMB_PREFIX}${id}`);
      }
    }
    for (const [albumId, delta] of deltas) {
      if (!delta) continue;
      const alb = await idbReq(aStore.get(albumId)).catch(() => null);
      if (alb) {
        alb.totalBytes = Math.max(0, (Number(alb.totalBytes) || 0) + delta);
        aStore.put(alb);
      }
    }
    await waitAlbumTx(tx);
  } finally {
  }
}

/**
 * 纯前端零依赖 ZIP 图片解包器（支持 Store=0 与 Deflate=8），解决安卓文件管理器单选限制
 */
async function albumExtractImagesFromZip(zipFile) {
  const buf = await zipFile.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const view = new DataView(buf);
  if (u8.length < 22) return [];

  let eocd = -1;
  const minPos = Math.max(0, u8.length - 65557);
  for (let i = u8.length - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const ZIP_MAX_ENTRIES = 200;
  const ZIP_MAX_FILE_BYTES = 20 * 1024 * 1024;
  const ZIP_MAX_TOTAL_BYTES = 80 * 1024 * 1024;
  const cdCount = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const results = [];
  let totalDecompressedBytes = 0;

  for (let i = 0; i < cdCount && pos + 46 <= u8.length; i++) {
    if (results.length >= ZIP_MAX_ENTRIES || totalDecompressedBytes >= ZIP_MAX_TOTAL_BYTES) break;
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const entryName = dec.decode(u8.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    const zipPathSegments = String(entryName || '').split(/[/\\]/).filter(Boolean);
    if (!entryName || /[/\\]$/.test(entryName) || zipPathSegments.includes('..') || entryName.replace(/\\/g, '/').includes('__MACOSX/')) continue;
    const baseName = zipPathSegments.pop() || '';
    if (!baseName || baseName === '.' || baseName === '..' || baseName.startsWith('._') || !IMG_EXT_RE.test(baseName)) continue;
    if (uncompSize > ZIP_MAX_FILE_BYTES || totalDecompressedBytes + uncompSize > ZIP_MAX_TOTAL_BYTES) continue;

    if (localOffset + 30 > u8.length || view.getUint32(localOffset, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > u8.length) continue;

    const compBytes = u8.subarray(dataStart, dataStart + compSize);
    const mime = guessImageMime(baseName);
    let imgBlob = null;

    try {
      if (method === 0) {
        if (compBytes.byteLength <= ZIP_MAX_FILE_BYTES && totalDecompressedBytes + compBytes.byteLength <= ZIP_MAX_TOTAL_BYTES) {
          imgBlob = new Blob([compBytes], { type: mime });
        }
      } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
        const reader = new Blob([compBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        const chunks = [];
        let fileBytes = 0;
        let overflowed = false;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.byteLength) {
              fileBytes += value.byteLength;
              if (fileBytes > ZIP_MAX_FILE_BYTES || totalDecompressedBytes + fileBytes > ZIP_MAX_TOTAL_BYTES) {
                overflowed = true;
                try { await reader.cancel(); } catch {}
                break;
              }
              chunks.push(value);
            }
          }
        } finally {
          try { reader.releaseLock?.(); } catch {}
        }
        if (!overflowed && fileBytes > 0) {
          imgBlob = new Blob(chunks, { type: mime });
        }
      }
    } catch {
      imgBlob = null;
    }

    if (imgBlob && imgBlob.size > 0) {
      totalDecompressedBytes += imgBlob.size;
      try {
        results.push(new File([imgBlob], baseName, { type: mime }));
      } catch {
        imgBlob.name = baseName;
        results.push(imgBlob);
      }
    }
  }

  return results;
}

/**
 * 本地图片生成 ~30KB 轻量缩略图，列表渲染零卡顿
 */
async function albumMakeThumbBlob(file, maxSide = 512, quality = 0.85) {
  try {
    const topWin = getTopWin();
    const topDoc = topWin.document;
    let bmp = null;
    if (typeof createImageBitmap === 'function') {
      try {
        bmp = await createImageBitmap(file);
      } catch {
        bmp = null;
      }
    }
    if (bmp) {
      try {
        const w = bmp.width || maxSide;
        const h = bmp.height || maxSide;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = topDoc.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0, tw, th);
        const blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/webp', quality));
        if (blob) return blob;
        return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
      } finally {
        try { bmp.close(); } catch {}
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      const w = img.naturalWidth || img.width || maxSide;
      const h = img.naturalHeight || img.height || maxSide;
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      const canvas = topDoc.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, tw, th);
      const blob = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/webp', quality));
      if (blob) return blob;
      return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

async function albumMakeCoverBlob(file) {
  return albumMakeThumbBlob(file, 760, 0.88);
}

async function computeAlbumBlobFingerprint(blob) {
  try {
    const buf = await blob.arrayBuffer();
    const subCrypto = getTopWin()?.crypto?.subtle || globalThis.crypto?.subtle;
    if (subCrypto && typeof subCrypto.digest === 'function') {
      const digest = await subCrypto.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const u8 = new Uint8Array(buf);
    const step = Math.max(1, Math.floor(u8.length / 64));
    let acc = `${u8.length}:`;
    for (let k = 0; k < u8.length; k += step) acc += u8[k].toString(16);
    return acc;
  } catch {
    return `sz_${blob?.size || 0}`;
  }
}

async function albumAddLocalFiles(files, opts = {}, onProgress = null) {
  const { cardKey, albumId, ratingId = 'sfw', characterName = '', presetTags = [] } = opts;
  const finalRating = ratingId === 'nsfw' ? 'nsfw' : 'sfw';
  const cleanTags = Array.from(new Set(
    (presetTags || []).map((t) => String(t || '').replace(/^[#\s]+/, '').trim()).filter(Boolean),
  )).slice(0, 16);

  const list = [];
  for (const f of Array.from(files || [])) {
    if (!f) continue;
    const name = String(f.name || '');
    const type = String(f.type || '');
    if (/\.zip$/i.test(name) || type === 'application/zip' || type === 'application/x-zip-compressed') {
      if (typeof onProgress === 'function') onProgress(0, 0, `正在解压 ${name}...`);
      const extracted = await albumExtractImagesFromZip(f);
      list.push(...extracted);
    } else if ((type && type.startsWith('image/')) || IMG_EXT_RE.test(name)) {
      list.push(f);
    }
  }
  if (list.length === 0) return 0;

  const existingPhotos = albumId
    ? (await albumListPhotosByAlbum(albumId).catch(() => []))
    : [];
  const existingHashSet = new Set(existingPhotos.map((p) => String(p.contentHash || '')).filter(Boolean));
  const existingBySize = new Map();
  for (const p of existingPhotos) {
    const sz = Number(p.sizeBytes || p.size || 0);
    if (sz > 0) {
      if (!existingBySize.has(sz)) existingBySize.set(sz, []);
      existingBySize.get(sz).push(p);
    }
  }

  let added = 0;
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (typeof onProgress === 'function') onProgress(i + 1, list.length, file.name);

    const contentHash = (list.length === 1 && opts.contentHash)
      ? String(opts.contentHash)
      : await computeAlbumBlobFingerprint(file);
    if (contentHash && existingHashSet.has(contentHash)) {
      continue;
    }
    const fileSize = Number(file.size) || 0;
    if (contentHash && fileSize > 0 && existingBySize.has(fileSize)) {
      let matchedLegacyDup = false;
      for (const oldP of existingBySize.get(fileSize)) {
        if (!oldP.contentHash) {
          const oldBlob = await albumGetPhotoFullBlob(oldP.id).catch(() => null);
          if (oldBlob) {
            oldP.contentHash = await computeAlbumBlobFingerprint(oldBlob);
            existingHashSet.add(oldP.contentHash);
          }
        }
        if (oldP.contentHash && oldP.contentHash === contentHash) {
          matchedLegacyDup = true;
          break;
        }
      }
      if (matchedLegacyDup) continue;
    }

    const thumbBlob = await albumMakeThumbBlob(file, 512, 0.85);
    const id = `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${i}`;
    const persistedSourceUrl = albumSanitizePersistedImageUrl(opts.sourceUrl || '');

    const photoMeta = {
      id,
      cardKey,
      albumId,
      ratingId: finalRating,
      characterName: String(characterName || '').trim(),
      tags: [...cleanTags],
      favorite: false,
      sourceType: String(opts.sourceType || 'local'),
      url: persistedSourceUrl,
      sourceUrl: persistedSourceUrl,
      sourceHash: albumHashSourceKey(opts.sourceUrl || ''),
      origName: String(opts.origName || ''),
      contentHash: String(contentHash || ''),
      floorIndex: Number.isFinite(opts.floorIndex) ? opts.floorIndex : null,
      seqIndex: Number.isFinite(opts.seqIndex) ? opts.seqIndex : null,
      fileName: file.name || `image_${i + 1}.png`,
      prompt: String(opts.prompt || ''),
      sizeBytes: fileSize,
      thumbBlob: null,
      hasSplitThumb: Boolean(thumbBlob),
      createdAt: Number.isFinite(opts.createdAt) ? opts.createdAt : (Date.now() + i),
    };

    const db = await openAlbumDB();
    try {
      const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
      const stores = hasThumbs ? ['photos', 'photo_blobs', 'photo_thumbs', 'albums'] : ['photos', 'photo_blobs', 'albums'];
      const tx = db.transaction(stores, 'readwrite');
      if (!hasThumbs) photoMeta.thumbBlob = thumbBlob || null;
      tx.objectStore('photos').put(photoMeta);
      tx.objectStore('photo_blobs').put({ id, blob: file });
      if (hasThumbs && thumbBlob) tx.objectStore('photo_thumbs').put({ id, blob: thumbBlob });
      if (albumId && fileSize > 0) {
        const albumRec = await idbReq(tx.objectStore('albums').get(albumId)).catch(() => null);
        if (albumRec) {
          albumRec.totalBytes = Math.max(0, (Number(albumRec.totalBytes) || 0) + fileSize);
          tx.objectStore('albums').put(albumRec);
        }
      }
      await waitAlbumTx(tx);
      if (contentHash) existingHashSet.add(contentHash);
      added++;
    } finally {
    }
  }
  return added;
}

async function albumAddUrls(rawLinesText, opts = {}) {
  const { cardKey, albumId, ratingId = 'sfw', characterName = '', presetTags = [] } = opts;
  const finalRating = ratingId === 'nsfw' ? 'nsfw' : 'sfw';
  const cleanTags = Array.from(new Set(
    (presetTags || []).map((t) => String(t || '').replace(/^[#\s]+/, '').trim()).filter(Boolean),
  )).slice(0, 16);

  const urls = Array.from(new Set(
    String(rawLinesText || '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s) && isSafeAlbumImageUrl(s)),
  ));
  if (urls.length === 0) return 0;

  const existingPhotos = albumId
    ? (await albumListPhotosByAlbum(albumId).catch(() => []))
    : [];
  const existingUrlSet = new Set(
    existingPhotos
      .map((p) => String(p.url || p.sourceUrl || '').trim())
      .filter(Boolean),
  );
  const newUrls = urls.filter((u) => !existingUrlSet.has(u));
  if (newUrls.length === 0) return 0;

  const db = await openAlbumDB();
  try {
    const tx = db.transaction('photos', 'readwrite');
    const store = tx.objectStore('photos');
    newUrls.forEach((url, i) => {
      let filePart = albumExtractUrlBasename(url) || 'link_image';
      const id = `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${i}`;
      store.put({
        id,
        cardKey,
        albumId,
        ratingId: finalRating,
        characterName: String(characterName || '').trim(),
        tags: [...cleanTags],
        favorite: false,
        sourceType: 'url',
        url,
        fileName: filePart.slice(0, 60),
        prompt: '',
        sizeBytes: 0,
        thumbBlob: null,
        createdAt: Date.now() + i,
      });
    });
    await waitAlbumTx(tx);
    _albumMemCache.photosLoaded = false;
    return newUrls.length;
  } finally {
  }
}

/**
 * 仅从当前角色卡绑定世界书（及对应套皮资料库）的单独条目中提取角色名，绝不扫描聊天正文
 */
async function albumGetCharNameSuggestions() {
  const { name, char, boundBook } = getCurrentCharInfo();
  const cKey = String(char?.avatar || name || boundBook || '').trim();
  const now = Date.now();
  if (cKey && _albumMemCache.charSugCardKey === cKey && (now - _albumMemCache.charSugTs) < 60000) {
    return _albumMemCache.charSugList.slice();
  }
  const names = new Set();
  const targetBook = getActiveTaopiTargetBook();
  const books = Array.from(new Set([boundBook, targetBook].filter(Boolean)));

  for (const b of books) {
    try {
      const data = await loadWorldbookData(b);
      for (const e of Object.values(data.entries || {})) {
        if (!e || e.disable) continue;
        let c = String(e.comment || '').trim();
        if (!c) continue;
        // 去掉常见前缀如「角色：」「人物：」「NPC：」
        c = c.replace(/^(?:角色|人物|NPC|女主|男主|配角|人设)\s*[:：\-—/]\s*/i, '').trim();
        if (!c || c.length < 1 || c.length > 24) continue;
        if (/^[\[【<(#_=\-—*★◆●•]/.test(c)) continue;
        if (/^\d+$/.test(c)) continue;
        if (NON_CHAR_ENTRY_RE.test(c)) continue;
        names.add(c);
      }
    } catch {}
  }

  const out = Array.from(names).slice(0, 120);
  if (cKey) {
    _albumMemCache.charSugCardKey = cKey;
    _albumMemCache.charSugList = out;
    _albumMemCache.charSugTs = Date.now();
  }
  return out.slice();
}


// =========================================================================
// v0.7.6: 提示词 NSFW 自动识别 + 聊天生图一键采集 + 纯前端 ZIP 打包导出
// =========================================================================
const NSFW_POS_RE = /(?:^|[\s,，、(\[{'"`])(nsfw|explicit|rating:explicit|r-?18|uncensored|pussy|penis|sex|cum|nipples?|nude|naked|全裸|裸体|成人向?|色情)(?:$|[\s,，、)\]}'"`:;])/i;

function extractPositivePromptFromText(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // 1) JSON 格式（NovelAI Comment 块：{"prompt": "...", "uc": "..."}）
  if (s.startsWith('{') && s.includes('"prompt"')) {
    try {
      const obj = JSON.parse(s);
      if (typeof obj.prompt === 'string') return obj.prompt;
    } catch {}
  }
  // 2) SD WebUI / ComfyUI 常见格式：正面提示词 + Negative prompt: ...
  const negIdx = s.search(/\b(?:Negative\s+prompt|uc|undesired\s+content)\s*[:=]/i);
  if (negIdx >= 0) s = s.slice(0, negIdx);
  // 3) 过滤 JSON 片段中 "uc":"..." 或 "negative_prompt":"..."
  s = s.replace(/"(?:uc|negative_prompt|negativePrompt)"\s*:\s*"(?:\\.|[^"\\])*"/gi, '');
  return s;
}

async function inflatePngBytesAsync(rawBytes) {
  if (!rawBytes || !rawBytes.length) return null;
  if (typeof DecompressionStream !== 'function') return null;
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const reader = new Blob([rawBytes]).stream().pipeThrough(new DecompressionStream(fmt)).getReader();
      const parts = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          parts.push(value);
          total += value.byteLength;
          if (total > 2 * 1024 * 1024) {
            await reader.cancel().catch(() => {});
            return null;
          }
        }
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of parts) { out.set(p, off); off += p.byteLength; }
      return out;
    } catch {}
  }
  return null;
}

function parseItxtPayload(body, nullIdx) {
  // iTXt: keyword\0 compFlag(1) compMethod(1) langTag\0 transKw\0 text
  if (nullIdx + 3 >= body.length) return { compressed: false, bytes: body.subarray(nullIdx + 1) };
  const compFlag = body[nullIdx + 1];
  let p = nullIdx + 3;
  const z1 = body.indexOf(0, p);
  if (z1 === -1) return { compressed: false, bytes: body.subarray(nullIdx + 1) };
  p = z1 + 1;
  const z2 = body.indexOf(0, p);
  if (z2 === -1) return { compressed: false, bytes: body.subarray(p) };
  return { compressed: compFlag === 1, bytes: body.subarray(z2 + 1) };
}

function extractTextMetadataFromBytes(u8, compressedOut = null) {
  const chunks = [];
  const dec = new TextDecoder('utf-8', { fatal: false });
  const latin = new TextDecoder('latin1');

  // PNG: 89 50 4E 47 0D 0A 1A 0A -> 解析 tEXt / iTXt / zTXt 块
  if (u8.length > 32 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let pos = 8;
    while (pos + 12 <= u8.length) {
      const len = view.getUint32(pos, false);
      const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      if (pos + 12 + len > u8.length) break;
      if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        const body = u8.subarray(pos + 8, pos + 8 + len);
        const nullIdx = body.indexOf(0);
        if (nullIdx > 0) {
          const kw = latin.decode(body.subarray(0, nullIdx)).toLowerCase();
          if (['description', 'comment', 'parameters', 'prompt', 'software'].includes(kw)) {
            if (type === 'tEXt') {
              chunks.push(dec.decode(body.subarray(nullIdx + 1)).replace(/\u0000/g, ''));
            } else if (type === 'zTXt') {
              const compBytes = body.subarray(nullIdx + 2);
              if (Array.isArray(compressedOut) && compBytes.length > 0) compressedOut.push(compBytes);
            } else {
              const parsed = parseItxtPayload(body, nullIdx);
              if (parsed.compressed) {
                if (Array.isArray(compressedOut) && parsed.bytes.length > 0) compressedOut.push(parsed.bytes);
              } else {
                chunks.push(dec.decode(parsed.bytes).replace(/\u0000/g, ''));
              }
            }
          }
        }
      }
      if (type === 'IEND') break;
      pos += 12 + len;
    }
    return chunks;
  }

  // JPEG / WebP: 扫描前 128KB 中的 ASCII/UTF-8 提示词文本
  const scanLen = Math.min(u8.length, 131072);
  const headText = dec.decode(u8.subarray(0, scanLen));
  if (/prompt|parameters|nsfw|explicit|Negative prompt/i.test(headText)) {
    const printable = headText.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ');
    chunks.push(printable);
  }
  return chunks;
}

/**
 * 纯前端毫秒级读取图片元数据 + DOM 提示词，自动判别是否为 NSFW（严格排除负面提示词 uc 误判）
 */
async function albumDetectNsfwFromImage(blob, domPromptText = '') {
  try {
    const candidates = [];
    if (domPromptText) {
      candidates.push(extractPositivePromptFromText(domPromptText));
    }
    if (blob && typeof blob.arrayBuffer === 'function' && Number(blob.size || 0) <= 6 * 1024 * 1024) {
      const ab = await blob.arrayBuffer();
      const u8 = new Uint8Array(ab);
      const compressedList = [];
      const metaList = extractTextMetadataFromBytes(u8, compressedList);
      const decUtf8 = new TextDecoder('utf-8', { fatal: false });
      for (const cBytes of compressedList) {
        const inflated = await inflatePngBytesAsync(cBytes);
        if (inflated && inflated.length) {
          metaList.push(decUtf8.decode(inflated).replace(/\u0000/g, ''));
        }
      }
      for (const m of metaList) {
        candidates.push(extractPositivePromptFromText(m));
      }
    }
    for (const posPrompt of candidates) {
      if (posPrompt && NSFW_POS_RE.test(String(posPrompt).replace(/_/g, ' '))) return true;
    }
  } catch {}
  return false;
}

/**
 * 纯前端零依赖 ZIP Store 打包器（图片已压缩，Store 打包毫秒完成且无损，安卓单文件下载不丢图）
 */
async function albumBuildZipBlob(fileItems) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (u8) => {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const usedNames = new Set();

  for (let i = 0; i < fileItems.length; i++) {
    const item = fileItems[i];
    const ab = await item.blob.arrayBuffer();
    const rawU8 = new Uint8Array(ab);
    let fname = String(item.name || `image_${i + 1}.png`).replace(/[\u0000-\u001f\\/:*?"<>|&=]/g, '_');
    if (usedNames.has(fname)) {
      const dot = fname.lastIndexOf('.');
      const stem = dot > 0 ? fname.slice(0, dot) : fname;
      const ext = dot > 0 ? fname.slice(dot) : '.png';
      let seq = 2;
      while (usedNames.has(fname)) {
        fname = `${stem}_${seq}${ext}`;
        seq++;
      }
    }
    usedNames.add(fname);
    const nameU8 = enc.encode(fname);
    const crc = crc32(rawU8);

    const lh = new Uint8Array(30);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, rawU8.length, true);
    lv.setUint32(22, rawU8.length, true);
    lv.setUint16(26, nameU8.length, true);
    localParts.push(lh, nameU8, rawU8);

    const ch = new Uint8Array(46);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, rawU8.length, true);
    cv.setUint32(24, rawU8.length, true);
    cv.setUint16(28, nameU8.length, true);
    cv.setUint32(42, offset, true);
    centralParts.push(ch, nameU8);

    offset += lh.length + nameU8.length + rawU8.length;
  }

  const cdLen = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, fileItems.length, true);
  ev.setUint16(10, fileItems.length, true);
  ev.setUint32(12, cdLen, true);
  ev.setUint32(16, offset, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

async function fetchImageElementToBlob(imgEl, srcUrl) {
  try {
    const res = await fetch(srcUrl);
    if (res.ok) {
      const b = await res.blob();
      if (b && b.size > 0) return b;
    }
  } catch {}
  if (imgEl && (imgEl.naturalWidth || imgEl.width) > 0) {
    try {
      const topDoc = getTopWin().document;
      const cv = topDoc.createElement('canvas');
      cv.width = imgEl.naturalWidth || imgEl.width;
      cv.height = imgEl.naturalHeight || imgEl.height;
      const ctx2d = cv.getContext('2d');
      ctx2d.drawImage(imgEl, 0, 0);
      const b = await new Promise((resolve) => cv.toBlob((x) => resolve(x), 'image/png'));
      if (b && b.size > 0) return b;
    } catch {}
  }
  return null;
}

/**
 * 一键采集当前酒馆聊天的生图并归入当前角色卡同名图库（自动去重 + 按正面提示词自动标 NSFW 遮罩）
 */
async function getBlobImageSize(blob) {
  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      const res = { w: bmp.width || 0, h: bmp.height || 0 };
      if (typeof bmp.close === 'function') bmp.close();
      return res;
    }
  } catch {}
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(blob);
      const im = new (getTopWin().Image || Image)();
      im.onload = () => { URL.revokeObjectURL(url); resolve({ w: im.naturalWidth || 0, h: im.naturalHeight || 0 }); };
      im.onerror = () => { URL.revokeObjectURL(url); resolve({ w: 0, h: 0 }); };
      im.src = url;
    } catch {
      resolve({ w: 0, h: 0 });
    }
  });
}

function isSafeAlbumImageUrl(rawUrl) {
  const s = String(rawUrl || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) return false;
  if (/^(?:javascript|vbscript|file|chrome-extension):/i.test(s)) return false;
  if (/^\/\//.test(s)) return false;
  if (/["'<>`]/.test(s)) return false;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^blob:/i.test(s)) return true;
  if (/^(?:\/|\.\/|\.\.\/)/.test(s)) return true;
  if (/^data:image\/(?:png|jpe?g|webp|gif|bmp|avif);/i.test(s)) return true;
  return false;
}

function extractImagesFromRawMessage(msg) {
  const found = [];
  if (!msg || typeof msg !== 'object') return found;
  const pushImg = (src, prompt = '') => {
    const clean = String(src || '').trim();
    if (!isSafeAlbumImageUrl(clean)) return;
    if (/^(?:\/)?(?:img|assets)\//i.test(clean) && !clean.includes('/characters/') && !clean.includes('user')) return;
    found.push({ imgEl: null, src: clean, domPrompt: String(prompt || '').trim() });
  };

  const scanExtraObj = (obj, depth = 0) => {
    if (!obj || depth > 4) return;
    if (typeof obj === 'string') {
      const s = obj.trim();
      if (/^(?:https?:\/\/|data:image\/|\/user\/images\/|user\/images\/)/i.test(s) || /\.(?:png|jpe?g|webp|gif)(?:\?[^\s"']*)?$/i.test(s)) {
        pushImg(s, '');
      }
      return;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) scanExtraObj(item, depth + 1);
      return;
    }
    if (typeof obj === 'object') {
      const u = obj.url || obj.src || obj.path || obj.image || '';
      if (typeof u === 'string' && u.trim() && (!obj.type || obj.type === 'image')) {
        pushImg(u, obj.title || obj.prompt || obj.positive || '');
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'url' || k === 'src' || k === 'path' || k === 'image') continue;
        scanExtraObj(v, depth + 1);
      }
    }
  };
  if (msg.extra && typeof msg.extra === 'object') scanExtraObj(msg.extra, 0);
  if (msg.swipe_info && typeof msg.swipe_info === 'object') scanExtraObj(msg.swipe_info, 0);

  const rawMes = String(msg.mes || '');
  if (rawMes) {
    if (rawMes.includes('<img') || rawMes.includes('<IMG')) {
      try {
        const Parser = getTopWin().DOMParser || DOMParser;
        const doc = new Parser().parseFromString(rawMes, 'text/html');
        for (const im of Array.from(doc.querySelectorAll('img'))) {
          if (im.closest('.avatar, .mes_avatar, .ch_avatar')) continue;
          const src = im.getAttribute('src') || '';
          const prompt = [
            im.getAttribute('data-prompt') || '',
            im.getAttribute('data-positive') || '',
            im.getAttribute('alt') || '',
            im.getAttribute('title') || '',
            im.closest('[data-prompt]')?.getAttribute('data-prompt') || '',
          ].filter(Boolean).join(' ');
          pushImg(src, prompt);
        }
      } catch {}
    }
    const mdRe = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
    let m;
    while ((m = mdRe.exec(rawMes)) !== null) {
      pushImg(m[2], m[1]);
    }
  }
  return found;
}

function albumExtractUrlBasename(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw || /^data:/i.test(raw)) return '';
  let pathPart = raw.split('#')[0].split('?')[0];
  try {
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      pathPart = u.pathname || pathPart;
    }
  } catch {}
  let base = pathPart.split('/').filter(Boolean).pop() || '';
  try { base = decodeURIComponent(base); } catch {}
  base = base.split('#')[0].split('?')[0].trim();
  base = base
    .replace(/[\u0000-\u001f/\\?%*:|"<>#&=]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '');
  return base.slice(-40);
}

async function albumCollectChatImages({ scope = 'latest', includeHidden = false, ratingMode = 'auto', onProgress = null } = {}) {
  const { cardKey, rawCardName, hasCard } = getAlbumCurrentCardKey();
  if (!hasCard || !rawCardName) {
    throw new Error('请先在酒馆中打开一张角色卡，再采集该角色卡的聊天生图');
  }

  const topWin = getTopWin();
  const topDoc = topWin.document;
  const mesNodes = Array.from(topDoc.querySelectorAll('#chat .mes'));
  const yieldCollectUi = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

  let chatArr = [];
  try {
    const ctx = getSTContext();
    if (Array.isArray(ctx?.chat)) chatArr = ctx.chat;
    else if (Array.isArray(topWin?.chat)) chatArr = topWin.chat;
  } catch {}
  if (chatArr.length === 0) {
    try {
      const gcm = getHelperFn('getChatMessages');
      if (typeof gcm === 'function') {
        const res = await gcm('0-{{lastMessageId}}');
        if (Array.isArray(res)) chatArr = res.map((x) => ({ mes: x.message ?? x.mes ?? '', extra: x.extra || null }));
      }
    } catch {}
  }
  if (chatArr.length === 0 && mesNodes.length === 0) {
    throw new Error('当前聊天中没有检测到任何消息楼层');
  }

  const getFloorIdx = (mesEl, idx) => {
    const mid = parseInt(mesEl.getAttribute('mesid'), 10);
    return Number.isFinite(mid) ? mid : idx;
  };
  const collectFromMes = (mesEl, floorIdx) => {
    const found = [];
    const imgs = Array.from(mesEl.querySelectorAll('img'));
    for (const im of imgs) {
      if (im.closest('.avatar, .mes_avatar, .ch_avatar, .mes_buttons, .extraMesButtons, #trtp_wn_modal')) continue;
      if (!includeHidden) {
        if (im.hidden || im.closest('[hidden]')) continue;
      }
      const src = String(im.currentSrc || im.src || '').trim();
      if (!src || !isSafeAlbumImageUrl(src)) continue;
      const domPrompt = [
        im.getAttribute('data-prompt') || '',
        im.getAttribute('data-positive') || '',
        im.alt || '',
        im.title || '',
        im.closest('[data-prompt]')?.getAttribute('data-prompt') || '',
      ].filter(Boolean).join(' ');
      found.push({ imgEl: im, src, domPrompt, floorIndex: floorIdx, seqIndex: found.length });
    }
    return found;
  };
  const formatMesForImagesLastOnly = (msg, floorIdx) => {
    try {
      const ctx = getSTContext();
      if (typeof ctx?.messageFormatting === 'function' && msg?.mes) {
        const html = ctx.messageFormatting(msg.mes, msg.name || '', Boolean(msg.is_system), Boolean(msg.is_user), floorIdx);
        if (typeof html === 'string' && html.includes('<img')) {
          return extractImagesFromRawMessage({ mes: html });
        }
      }
    } catch {}
    return [];
  };

  const allAlbums = await albumListAll();
  const normTarget = rawCardName.trim().toLowerCase();
  let targetAlb = allAlbums.find((a) => String(a.name || '').trim().toLowerCase() === normTarget);
  if (!targetAlb) {
    targetAlb = await albumCreate(cardKey, rawCardName, rawCardName);
  }

  const existingPhotos = await albumListPhotosByAlbum(targetAlb.id).catch(() => []);
  const existingSrcSet = new Set(
    existingPhotos
      .map((p) => albumSanitizePersistedImageUrl(p.sourceUrl || p.url || ''))
      .filter(Boolean),
  );
  const existingSourceHashSet = new Set(
    existingPhotos
      .map((p) => String(p.sourceHash || ''))
      .filter(Boolean),
  );
  for (const p of existingPhotos) {
    if (p.sourceHash) continue;
    const shortKey = albumSanitizePersistedImageUrl(p.sourceUrl || p.url || '');
    if (shortKey) existingSourceHashSet.add(albumHashSourceKey(shortKey));
  }
  const existingSigSet = new Set(
    existingPhotos
      .filter((p) => p.origName)
      .map((p) => `${p.sizeBytes || p.size || 0}::${p.origName}`),
  );
  const existingHashSet = new Set(existingPhotos.map((p) => String(p.contentHash || '')).filter(Boolean));
  const seenSrc = new Set();
  const seenSourceHashes = new Set();

  let totalFound = 0;
  let savedCount = 0;
  let skippedDupCount = 0;
  let nsfwCount = 0;
  let sfwCount = 0;
  const createdAtBase = Date.now();

  const processCandidate = async (c) => {
    if (!c || !c.src) return;
    const sourceKey = albumSanitizePersistedImageUrl(c.src);
    const sourceHash = albumHashSourceKey(c.src);
    if ((sourceHash && (existingSourceHashSet.has(sourceHash) || seenSourceHashes.has(sourceHash)))
      || (sourceKey && (existingSrcSet.has(sourceKey) || seenSrc.has(sourceKey)))) {
      skippedDupCount++;
      return;
    }
    if (sourceHash) seenSourceHashes.add(sourceHash);
    if (sourceKey) seenSrc.add(sourceKey);
    const blob = await fetchImageElementToBlob(c.imgEl, c.src);
    if (!blob || !blob.size) return;
    try {
      const dim = await getBlobImageSize(blob);
      if (dim.w > 0 && dim.h > 0 && (dim.w < 120 || dim.h < 120)) return;
    } catch {}
    const ext = blob.type.includes('jpeg') ? 'jpg' : (blob.type.includes('webp') ? 'webp' : 'png');
    const origKey = albumExtractUrlBasename(c.src);
    const sig = origKey ? `${blob.size}::${origKey}` : '';
    if (sig && existingSigSet.has(sig)) {
      skippedDupCount++;
      return;
    }
    const contentHash = await computeAlbumBlobFingerprint(blob);
    if (contentHash && existingHashSet.has(contentHash)) {
      skippedDupCount++;
      return;
    }
    let isNsfw = false;
    if (ratingMode === 'nsfw') isNsfw = true;
    else if (ratingMode === 'sfw') isNsfw = false;
    else isNsfw = await albumDetectNsfwFromImage(blob, c.domPrompt);

    const thumbBlob = await albumMakeThumbBlob(blob, 512, 0.85);
    const id = `ph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${savedCount}`;
    const photoMeta = {
      id,
      cardKey,
      albumId: targetAlb.id,
      ratingId: isNsfw ? 'nsfw' : 'sfw',
      characterName: '',
      tags: [],
      favorite: false,
      sourceType: 'chat',
      url: sourceKey,
      sourceUrl: sourceKey,
      sourceHash,
      origName: String(origKey || ''),
      contentHash: String(contentHash || ''),
      floorIndex: Number.isFinite(c.floorIndex) ? c.floorIndex : null,
      seqIndex: Number.isFinite(c.seqIndex) ? c.seqIndex : null,
      fileName: `chat_${Date.now().toString(36)}_${savedCount + 1}.${ext}`,
      prompt: String(c.domPrompt || ''),
      sizeBytes: Number(blob.size) || 0,
      thumbBlob: null,
      hasSplitThumb: Boolean(thumbBlob),
      createdAt: createdAtBase - savedCount,
    };
    const db = await openAlbumDB();
    const hasThumbs = db.objectStoreNames.contains('photo_thumbs');
    const stores = hasThumbs ? ['photos', 'photo_blobs', 'photo_thumbs', 'albums'] : ['photos', 'photo_blobs', 'albums'];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore('photos').put(photoMeta);
    tx.objectStore('photo_blobs').put({ id, blob });
    if (hasThumbs && thumbBlob) tx.objectStore('photo_thumbs').put({ id, blob: thumbBlob });
    const blobBytes = Number(blob.size) || 0;
    if (blobBytes > 0) {
      const albumRec = await idbReq(tx.objectStore('albums').get(targetAlb.id)).catch(() => null);
      if (albumRec) {
        albumRec.totalBytes = Math.max(0, (Number(albumRec.totalBytes) || 0) + blobBytes);
        tx.objectStore('albums').put(albumRec);
      }
    }
    await waitAlbumTx(tx);
    savedCount++;
    if (isNsfw) nsfwCount++;
    else sfwCount++;
    if (sourceKey) existingSrcSet.add(sourceKey);
    if (sourceHash) existingSourceHashSet.add(sourceHash);
    if (sig) existingSigSet.add(sig);
    if (contentHash) existingHashSet.add(contentHash);
  };

  const processFloorList = async (list, floorLabel) => {
    if (!Array.isArray(list) || list.length === 0) return;
    totalFound += list.length;
    for (let k = 0; k < list.length; k++) {
      if (disposed) return;
      if (typeof onProgress === 'function') {
        onProgress(`正在采集第 ${savedCount + skippedDupCount + 1} 张（${floorLabel} ${k + 1}/${list.length}）...`);
      }
      try {
        await processCandidate(list[k]);
      } catch {}
      await yieldCollectUi(0);
    }
  };

  if (scope === 'rendered' || scope === 'all') {
    if (scope === 'all' && chatArr.length > 0 && mesNodes.length < chatArr.length) {
      throw new Error(`当前仅渲染 ${mesNodes.length}/${chatArr.length} 楼，请改用「收集所有已渲染楼层」分批采集，或先滑回 1 楼等待全部渲染完成`);
    }
    for (let idx = 0; idx < mesNodes.length; idx++) {
      if (disposed) break;
      const mesEl = mesNodes[idx];
      const floorNum = getFloorIdx(mesEl, idx);
      const list = collectFromMes(mesEl, floorNum);
      if (list.length > 0) await processFloorList(list, `第 ${floorNum} 楼`);
      await yieldCollectUi(0);
    }
  } else {
    let done = false;
    for (let idx = mesNodes.length - 1; idx >= 0; idx--) {
      if (disposed) break;
      const mesEl = mesNodes[idx];
      const floorNum = getFloorIdx(mesEl, idx);
      const list = collectFromMes(mesEl, floorNum);
      if (list.length > 0) {
        await processFloorList(list, `第 ${floorNum} 楼`);
        done = true;
        break;
      }
    }
    if (!done && chatArr.length > 0) {
      for (let i = chatArr.length - 1; i >= 0; i--) {
        if (disposed) break;
        const base = formatMesForImagesLastOnly(chatArr[i], i);
        if (base.length > 0) {
          const list = base.map((item, sIdx) => ({
            ...item,
            floorIndex: i,
            seqIndex: sIdx,
            domPrompt: item.domPrompt || '',
          }));
          await processFloorList(list, `第 ${i} 楼`);
          break;
        }
        await yieldCollectUi(0);
      }
    }
  }

  if (totalFound === 0) {
    throw new Error(scope === 'latest' ? '最新一层消息中未检测到生图（仅采集大于 120×120 的正图）' : (scope === 'rendered' ? '当前已渲染楼层中未检测到生图' : '当前整场聊天中未检测到生图'));
  }

  return {
    albumId: targetAlb.id,
    albumName: targetAlb.name,
    totalFound,
    savedCount,
    skippedDupCount,
    nsfwCount,
    sfwCount,
    truncated: false,
    remainingCandidates: 0,
    batchLimit: 0,
  };
}
