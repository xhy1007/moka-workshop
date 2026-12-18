// ===== src/core/chatSessionCodec.js =====
// 说明：主 history 上限保持在 storage.js 的保存函数中，这里只负责轻量字段映射与归档 key 读写。

// 方案 A：会话截断前无损归档。主 history 仍保持原上限（卡/质检 60、scoped 120），
// 被裁掉的最早消息按轻量字段归档到同库独立 archive key，读取时通过 archivedHistory 暴露；最多保留最近 600 条归档，避免无限膨胀。
const LS_FALLBACK_MSGS = 24;
const MAX_SESSION_ARCHIVE_MSGS = 600;

function _sessionArchiveKey(mainKey) {
  return `${mainKey}::archive_v1`;
}
function _idbReqPromise(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
function _mapCardChatMessageLean(m) {
  return {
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
    toolTrace: Array.isArray(m.toolTrace) ? m.toolTrace : [],
    apiRequestCount: Number(m.apiRequestCount) || 0,
    toolFallbackNote: String(m.toolFallbackNote || ''),
    attachments: Array.isArray(m.attachments)
      ? m.attachments.map((a) => ({ name: a.name, kind: a.kind, kbStr: a.kbStr || '' }))
      : [],
  };
}
function _mapDiagChatMessageLean(m) {
  return {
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
  };
}
function _mapScopedChatMessageLean(m, mIdx, activeImgKeys, ns) {
  const base = {
    ...m,
    id: String(m?.id || ''),
    role: m?.role || 'user',
    timestamp: Number(m?.timestamp || Date.now()),
    content: String(m?.content || '')
  };
  if (ns === 'preset_chat') {
    if (Array.isArray(base.sentAttachments) && base.sentAttachments.length > 0) {
      base.sentAttachments = base.sentAttachments.map((a) => {
        const keepSmallContent = typeof a?.content === 'string' && a.content.length > 0 && a.content.length <= 8192;
        return {
          id: a?.id || '',
          name: a?.name || '',
          tokens: Number(a?.tokens) || 0,
          bytes: Number(a?.bytes) || 0,
          muted: Boolean(a?.muted),
          ...(keepSmallContent ? { content: a.content } : {}),
        };
      });
    }
    if (Array.isArray(base.sentImages) && base.sentImages.length > 0 && activeImgKeys) {
      base.sentImages = base.sentImages.map((im, iIdx) => {
        if (!im || !im.dataUrl || activeImgKeys.has(`${mIdx}:${iIdx}`)) return im;
        return {
          name: im.name || '图片',
          kbStr: im.kbStr || '',
          muted: Boolean(im.muted),
          forceWake: false,
          _prunedDataUrl: true,
        };
      });
    }
  }
  return base;
}
function _archiveMessageKey(m) {
  if (!m || typeof m !== 'object') return '';
  const id = String(m.id || '');
  if (id) return 'id:' + id;
  const ts = Number(m.ts ?? m.timestamp ?? 0) || 0;
  const role = String(m.role || '');
  const content = String(m.content || '');
  const sp = m.speaker && typeof m.speaker === 'object' ? String(m.speaker.id || m.speaker.name || '') : '';
  return 't:' + ts + '|r:' + role + '|s:' + sp + '|c:' + _mkwFastStrHash(content);
}
async function _appendSessionArchive(db, archiveKey, droppedLean) {
  if (!Array.isArray(droppedLean) || droppedLean.length === 0) return;
  try {
    const txr = db.transaction('kv_config', 'readonly');
    const existing = await _idbReqPromise(txr.objectStore('kv_config').get(archiveKey));
    const prev = Array.isArray(existing?.value?.history) ? existing.value.history : [];
    const seen = new Set(prev.map(_archiveMessageKey).filter(Boolean));
    const fresh = [];
    for (const m of droppedLean) {
      const k = _archiveMessageKey(m);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      fresh.push(m);
    }
    if (fresh.length === 0) return;
    const merged = prev.concat(fresh);
    const capped = merged.length > MAX_SESSION_ARCHIVE_MSGS ? merged.slice(-MAX_SESSION_ARCHIVE_MSGS) : merged;
    const txw = db.transaction('kv_config', 'readwrite');
    txw.objectStore('kv_config').put({
      key: archiveKey,
      value: { history: capped, updatedAt: Date.now() },
    });
    await new Promise((res, rej) => {
      txw.oncomplete = res;
      txw.onerror = () => rej(txw.error);
      txw.onabort = () => rej(txw.error || new Error('IndexedDB transaction aborted'));
    });
  } catch (err) {
    storageWarning('appendSessionArchive', err);
  }
}
function _readArchivedHistory(archRec) {
  return Array.isArray(archRec?.value?.history) ? archRec.value.history : [];
}
