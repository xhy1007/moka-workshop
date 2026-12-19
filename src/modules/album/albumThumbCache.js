// ===== src/modules/album/albumThumbCache.js =====
// 图库缩略图/封面缓存、懒加载水合、撤销与清理（重构批次21自 albumUi.js 拆出）

const ALB_THUMB_LRU_MAX = 60;
const albThumbUrlCache = new Map();
let _albLazyThumbSeq = 0;
let _albLbRenderSeq = 0;
const _albManagedTimers = new Set();
function albSetManagedTimeout(fn, ms) {
  let id = null;
  id = setTimeout(() => {
    _albManagedTimers.delete(id);
    fn();
  }, ms);
  _albManagedTimers.add(id);
  return id;
}
function albClearManagedTimeout(id) {
  if (id !== null && id !== undefined) {
    clearTimeout(id);
    _albManagedTimers.delete(id);
  }
}
function disposeAlbumUi() {
  _albLazyThumbSeq += 1;
  _albManagedTimers.forEach((id) => { try { clearTimeout(id); } catch {} });
  _albManagedTimers.clear();
  albState.eventsBound = false;
  try { albRevokeFull(); } catch {}
}

const ALB_COVER_LRU_MAX = 30;
const albCoverUrlCache = new Map();
let _albLazyCoverSeq = 0;

function albSetCachedThumbUrl(photoId, blob) {
  if (!photoId || !blob) return '';
  const hit = albThumbUrlCache.get(photoId);
  if (hit) {
    albThumbUrlCache.delete(photoId);
    albThumbUrlCache.set(photoId, hit);
    return hit;
  }
  const u = URL.createObjectURL(blob);
  albThumbUrlCache.set(photoId, u);
  while (albThumbUrlCache.size > ALB_THUMB_LRU_MAX) {
    const oldestKey = albThumbUrlCache.keys().next().value;
    const oldestUrl = albThumbUrlCache.get(oldestKey);
    albThumbUrlCache.delete(oldestKey);
    if (oldestUrl) {
      try { URL.revokeObjectURL(oldestUrl); } catch {}
    }
  }
  return u;
}

function albGetCachedThumbUrl(photo) {
  if (!photo || !photo.id) return '';
  const hit = albThumbUrlCache.get(photo.id);
  if (hit) {
    albThumbUrlCache.delete(photo.id);
    albThumbUrlCache.set(photo.id, hit);
    return hit;
  }
  if (!photo.thumbBlob) return '';
  return albSetCachedThumbUrl(photo.id, photo.thumbBlob);
}

function hydrateVisibleAlbumThumbs(container, photoIds) {
  if (!container || !Array.isArray(photoIds) || photoIds.length === 0) return;
  if (typeof albumGetThumbBlobsBatch !== 'function') return;
  const mySeq = ++_albLazyThumbSeq;
  albumGetThumbBlobsBatch(photoIds).then(async (blobMap) => {
    if (mySeq !== _albLazyThumbSeq) return;
    const imgMap = new Map();
    const lazyImgs = container.querySelectorAll('img[data-lazy-thumb-id]');
    for (let i = 0; i < lazyImgs.length; i++) {
      const node = lazyImgs[i];
      const key = node.getAttribute('data-lazy-thumb-id');
      if (key && !imgMap.has(key)) imgMap.set(key, node);
    }
    const missingLocalIds = [];
    for (const pid of photoIds) {
      const img = imgMap.get(String(pid));
      if (!img || img.getAttribute('src')) continue;
      const blob = blobMap?.get(pid);
      if (blob) {
        const url = albSetCachedThumbUrl(pid, blob);
        if (url) img.src = url;
      } else {
        // data:/blob: 只可能是旧聊天图的整图 URL，绝不回退到它；
        // 只对可持久化的外链用原图兜底，本地图缺失时按需重建小缩略图。
        const fb = img.getAttribute('data-fallback-src') || '';
        if (fb && !/^(?:data:|blob:)/i.test(fb)) {
          img.src = fb;
        } else if (typeof albumEnsurePhotoThumb === 'function') {
          missingLocalIds.push(pid);
        }
      }
    }
    for (const pid of missingLocalIds) {
      if (mySeq !== _albLazyThumbSeq || !container.isConnected) return;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (mySeq !== _albLazyThumbSeq || !container.isConnected) return;
      const blob = await albumEnsurePhotoThumb(pid).catch(() => null);
      if (mySeq !== _albLazyThumbSeq || !container.isConnected) return;
      const img = imgMap.get(String(pid));
      if (!blob || !img || img.getAttribute('src')) continue;
      const url = albSetCachedThumbUrl(pid, blob);
      if (url) img.src = url;
    }
  }).catch((err) => storageWarning('hydrateVisibleAlbumThumbs', err));
}

function albSetCachedCoverUrl(photoId, blob) {
  if (!photoId || !blob) return '';
  const hit = albCoverUrlCache.get(photoId);
  if (hit) {
    albCoverUrlCache.delete(photoId);
    albCoverUrlCache.set(photoId, hit);
    return hit;
  }
  const u = URL.createObjectURL(blob);
  albCoverUrlCache.set(photoId, u);
  while (albCoverUrlCache.size > ALB_COVER_LRU_MAX) {
    const oldestKey = albCoverUrlCache.keys().next().value;
    const oldestUrl = albCoverUrlCache.get(oldestKey);
    albCoverUrlCache.delete(oldestKey);
    if (oldestUrl) {
      try { URL.revokeObjectURL(oldestUrl); } catch {}
    }
  }
  return u;
}

function albGetCachedCoverUrl(photo) {
  if (!photo || !photo.id) return '';
  const hit = albCoverUrlCache.get(photo.id);
  if (hit) {
    albCoverUrlCache.delete(photo.id);
    albCoverUrlCache.set(photo.id, hit);
    return hit;
  }
  return '';
}

function hydrateVisibleAlbumCovers(grid, coverPhotoIds) {
  if (!grid || !Array.isArray(coverPhotoIds) || coverPhotoIds.length === 0) return;
  const uniqueIds = Array.from(new Set(coverPhotoIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  const mySeq = ++_albLazyCoverSeq;

  const findCoverImgs = (pid) => Array.from(grid.querySelectorAll('img[data-lazy-cover-id]'))
    .filter((el) => el.getAttribute('data-lazy-cover-id') === pid);

  const waitIdleGap = (ms = 120) => new Promise((resolve) => {
    const rIC = typeof requestIdleCallback === 'function' ? requestIdleCallback : null;
    if (rIC) {
      rIC(() => setTimeout(resolve, ms), { timeout: 500 });
    } else {
      setTimeout(resolve, ms);
    }
  });

  (async () => {
    try {
      // v2.1.0 性能优化：并行读取已有 cover 缓存与 512px 常规缩略图；命中任一即立刻显示，严禁首帧对原图做批量解码重绘
      const [hdRes, thumbMap] = await Promise.all([
        typeof albumGetCoverThumbBlobsBatch === 'function'
          ? albumGetCoverThumbBlobsBatch(uniqueIds).catch(() => ({ map: new Map(), missingIds: uniqueIds }))
          : Promise.resolve({ map: new Map(), missingIds: uniqueIds }),
        typeof albumGetThumbBlobsBatch === 'function'
          ? albumGetThumbBlobsBatch(uniqueIds).catch(() => new Map())
          : Promise.resolve(new Map()),
      ]);
      if (mySeq !== _albLazyCoverSeq || !grid.isConnected) return;

      const hdMap = hdRes?.map instanceof Map ? hdRes.map : new Map();
      const trulyMissingIds = [];

      for (const pid of uniqueIds) {
        const hdBlob = hdMap.get(pid);
        if (hdBlob) {
          const url = albSetCachedCoverUrl(pid, hdBlob);
          if (url) {
            for (const img of findCoverImgs(pid)) img.src = url;
          }
          continue;
        }
        const tb = thumbMap?.get(pid);
        if (tb) {
          const tUrl = albSetCachedThumbUrl(pid, tb);
          if (tUrl) {
            for (const img of findCoverImgs(pid)) img.src = tUrl;
          }
          continue;
        }
        trulyMissingIds.push(pid);
      }

      if (trulyMissingIds.length === 0 || typeof albumEnsureHdCoverThumb !== 'function') return;

      // 仅对既无高清封面也无常规缩略图的极少数缺失项，做空闲限流单队列补算
      for (const pid of trulyMissingIds) {
        if (mySeq !== _albLazyCoverSeq || !grid.isConnected) return;
        await waitIdleGap(120);
        if (mySeq !== _albLazyCoverSeq || !grid.isConnected) return;
        const hdBlob = await albumEnsureHdCoverThumb(pid).catch(() => null);
        if (mySeq !== _albLazyCoverSeq || !grid.isConnected) return;
        if (hdBlob) {
          const hdUrl = albSetCachedCoverUrl(pid, hdBlob);
          if (hdUrl) {
            for (const img of findCoverImgs(pid)) img.src = hdUrl;
          }
        } else {
          for (const img of findCoverImgs(pid)) {
            if (!img.getAttribute('src')) {
              const fb = img.getAttribute('data-fallback-src');
              if (fb) img.src = fb;
            }
          }
        }
      }
    } catch (err) { storageWarning('hydrateVisibleAlbumCovers', err); }
  })();
}

function albRevokeThumbs(clearCache = false) {
  for (const u of albThumbUrls) {
    try { URL.revokeObjectURL(u); } catch {}
  }
  albThumbUrls = [];
  if (clearCache) {
    for (const u of albThumbUrlCache.values()) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    albThumbUrlCache.clear();
    for (const u of albCoverUrlCache.values()) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    albCoverUrlCache.clear();
  }
}

function albRevokeFull() {
  if (albFullUrl) {
    try { URL.revokeObjectURL(albFullUrl); } catch {}
    albFullUrl = '';
  }
}
