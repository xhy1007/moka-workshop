// ===== src/core/fileSourceResolver.js =====
// v2.4.5：策划世界书操作 sourceFromFile 引用解析（精简版）
// 只支持酒馆世界书 entries JSON 与 UTF-8 txt/md；解析结果只在预览/校验/应用时临时生成，不写回操作卡持久化对象。
const MKW_FileSourceResolver = (function () {
  const ALLOWED_TEXT_EXTS = ['.txt', '.md'];

  function makeError(code, message, extra) {
    return { code, message, ...(extra && typeof extra === 'object' ? extra : {}) };
  }

  function extensionOf(name) {
    const s = String(name || '').trim().toLowerCase();
    const dot = s.lastIndexOf('.');
    return dot >= 0 ? s.slice(dot) : '';
  }

  function resolveCardKey(explicit) {
    if (explicit) return String(explicit);
    try {
      if (typeof getPlannerRefCardKey === 'function') return String(getPlannerRefCardKey() || '__global__');
      if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getCardKey === 'function') {
        return String(MKW_FileLibrary.getCardKey() || '__global__');
      }
    } catch {}
    return '__global__';
  }

  function getBasketFile(fileId, cardKey) {
    try {
      if (typeof MKW_FileLibrary === 'undefined' || typeof MKW_FileLibrary.getPlannerBasket !== 'function') {
        return { error: makeError('FILE_LIBRARY_UNAVAILABLE', '文件库尚未就绪，无法解析引用文件') };
      }
      const basket = MKW_FileLibrary.getPlannerBasket(resolveCardKey(cardKey)) || [];
      const f = basket.find((x) => x && String(x.id) === String(fileId));
      if (!f) {
        return { error: makeError('SOURCE_FILE_NOT_IN_BASKET', '来源文件已不在策划文件篮中，已拦截写入', { fileId: String(fileId || '') }) };
      }
      return { file: f };
    } catch (e) {
      return { error: makeError('FILE_LIBRARY_ERROR', '读取文件篮失败：' + String(e?.message || e)) };
    }
  }

  function normalizeWorldbookEntries(data) {
    if (!data || typeof data !== 'object') return [];
    const raw = data.entries;
    if (Array.isArray(raw)) {
      return raw.map((entry, index) => ({ entry, key: String(index) }));
    }
    if (raw && typeof raw === 'object') {
      return Object.keys(raw).map((key) => ({ entry: raw[key], key })).filter((x) => x.entry && typeof x.entry === 'object');
    }
    return [];
  }

  function resolveJsonEntry(file, source) {
    let parsed = null;
    try {
      const body = String(file.content || '').replace(/^\uFEFF/, '');
      parsed = JSON.parse(body);
    } catch (e) {
      return { error: makeError('JSON_PARSE_ERROR', 'JSON 解析失败：' + String(e?.message || e)) };
    }
    const entries = normalizeWorldbookEntries(parsed);
    if (entries.length === 0) {
      return { error: makeError('WORLDBOOK_ENTRIES_NOT_FOUND', '该 JSON 顶层没有可用的 entries 世界书条目') };
    }
    const wantedId = source.entryId !== undefined && source.entryId !== null && String(source.entryId).trim() !== ''
      ? String(source.entryId).trim()
      : '';
    const wantedName = String(source.entryName || '').trim();
    if (!wantedId && !wantedName) {
      return { error: makeError('ENTRY_SELECTOR_REQUIRED', 'json_entry 需要提供 entryId 或 entryName') };
    }
    if (wantedId && wantedName) {
      return { error: makeError('ENTRY_SELECTOR_CONFLICT', 'entryId 与 entryName 只能提供一个') };
    }
    let matches = [];
    if (wantedId) {
      const byField = (getter) => entries.filter((item) => {
        const v = getter(item);
        return v !== undefined && v !== null && String(v) === wantedId;
      });
      // 优先级：uid -> id -> 对象键/数组下标。避免数组 id=2 与下标 2 冲突时误判重名。
      matches = byField((item) => item.entry && item.entry.uid);
      if (matches.length === 0) matches = byField((item) => item.entry && item.entry.id);
      if (matches.length === 0) matches = byField((item) => item.key);
    } else {
      matches = entries.filter((item) => String((item.entry && item.entry.comment) || '').trim() === wantedName);
    }
    if (matches.length === 0) {
      return { error: makeError('ENTRY_NOT_FOUND', '在文件中找不到指定世界书条目') };
    }
    if (matches.length > 1) {
      return { error: makeError('ENTRY_AMBIGUOUS', '在文件中找到多个同名或同 ID 条目，请改用唯一的 entryId') };
    }
    const entry = matches[0].entry || {};
    const content = typeof entry.content === 'string' ? entry.content : '';
    if (!content.trim()) {
      return { error: makeError('EMPTY_SOURCE_CONTENT', '引用条目的 content 为空，已拦截空正文写入') };
    }
    return {
      content,
      meta: {
        mode: 'json_entry',
        fileId: String(file.id || ''),
        fileName: String(file.name || ''),
        entryId: wantedId || undefined,
        entryName: wantedName || String(entry.comment || ''),
        matchedKey: matches[0].key,
        resolvedChars: content.length,
      },
    };
  }

  function resolveText(file, source) {
    const body = String(file.content || '');
    const hasStart = source.startLine !== undefined && source.startLine !== null && String(source.startLine).trim() !== '';
    const hasEnd = source.endLine !== undefined && source.endLine !== null && String(source.endLine).trim() !== '';
    let content = body;
    let metaRange = null;
    if (hasStart || hasEnd) {
      if (!hasStart || !hasEnd) {
        return { error: makeError('TEXT_RANGE_INVALID', 'startLine 和 endLine 必须同时提供') };
      }
      const start = Number(source.startLine);
      const end = Number(source.endLine);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
        return { error: makeError('TEXT_RANGE_INVALID', '行号必须为 1-based 整数，且 startLine <= endLine') };
      }
      const lines = body.replace(/\r\n?/g, '\n').split('\n');
      if (end > lines.length) {
        return { error: makeError('TEXT_RANGE_INVALID', '行号越界：该文件共 ' + lines.length + ' 行', { lineCount: lines.length }) };
      }
      content = lines.slice(start - 1, end).join('\n');
      metaRange = { startLine: start, endLine: end, lineCount: lines.length };
    }
    if (!content.trim()) {
      return { error: makeError('EMPTY_SOURCE_CONTENT', '引用文本为空，已拦截空正文写入') };
    }
    return {
      content,
      meta: {
        mode: 'text',
        fileId: String(file.id || ''),
        fileName: String(file.name || ''),
        ...(metaRange || {}),
        resolvedChars: content.length,
      },
    };
  }

  function applyPatches(content, rawPatches) {
    let out = String(content || '');
    if (!Array.isArray(rawPatches) || rawPatches.length === 0) {
      return { ok: true, content: out, hits: 0, misses: [] };
    }
    if (rawPatches.length > 300) {
      return { ok: false, error: makeError('TOO_MANY_PATCHES', 'patches 数量过多（上限 300）') };
    }
    let hits = 0;
    const misses = [];
    for (let i = 0; i < rawPatches.length; i++) {
      const p = rawPatches[i];
      if (!p || typeof p !== 'object') {
        return { ok: false, error: makeError('PATCH_INVALID', 'patches[' + i + '] 不是合法对象', { patchIndex: i }) };
      }
      const find = typeof p.find === 'string' ? p.find : '';
      if (!find) {
        return { ok: false, error: makeError('PATCH_INVALID', 'patches[' + i + '] 的 find 不能为空', { patchIndex: i }) };
      }
      if (p.replace !== undefined && typeof p.replace !== 'string') {
        return { ok: false, error: makeError('PATCH_INVALID', 'patches[' + i + '] 的 replace 必须是字符串', { patchIndex: i }) };
      }
      const replace = typeof p.replace === 'string' ? p.replace : '';
      const idx = out.indexOf(find);
      if (idx < 0) {
        misses.push({ index: i, find: find.slice(0, 120) });
        continue;
      }
      if (p.replaceAll === true) {
        out = out.split(find).join(replace);
        hits++;
      } else {
        out = out.slice(0, idx) + replace + out.slice(idx + find.length);
        hits++;
      }
    }
    if (misses.length > 0) {
      return {
        ok: false,
        error: makeError('PATCH_MISS', '有 ' + misses.length + ' 处 patches 未精确命中，已拦截该操作', { misses }),
        misses,
        hits,
      };
    }
    return { ok: true, content: out, hits, misses: [] };
  }

  function resolveOperation(op, opts = {}) {
    if (!op || typeof op !== 'object') {
      return { ok: false, error: makeError('INVALID_OPERATION', '操作不是合法对象') };
    }
    const source = op.sourceFromFile;
    if (!source || typeof source !== 'object') {
      return { ok: false, error: makeError('SOURCE_FROM_FILE_MISSING', '操作未提供 sourceFromFile') };
    }
    const action = String(op.action || 'create').toLowerCase();
    if (action !== 'create' && action !== 'update') {
      return { ok: false, error: makeError('SOURCE_ACTION_UNSUPPORTED', 'sourceFromFile 只支持 create/update 操作') };
    }
    if (typeof op.content === 'string' && op.content.trim()) {
      return { ok: false, error: makeError('SOURCE_CONTENT_CONFLICT', 'content 与 sourceFromFile 不能同时写入') };
    }
    const fileId = String(source.fileId || '').trim();
    if (!fileId) {
      return { ok: false, error: makeError('SOURCE_FILE_ID_REQUIRED', 'sourceFromFile 缺少 fileId') };
    }
    const got = getBasketFile(fileId, opts.cardKey);
    if (got.error) return { ok: false, error: got.error };
    const file = got.file;
    const ext = extensionOf(file.name);
    const mode = String(source.mode || '').toLowerCase();
    let result = null;
    if (ext === '.json') {
      if (mode !== 'json_entry') {
        return { ok: false, error: makeError('SOURCE_MODE_MISMATCH', '该 .json 文件只支持 json_entry 模式') };
      }
      result = resolveJsonEntry(file, source);
    } else if (ALLOWED_TEXT_EXTS.includes(ext)) {
      if (mode !== 'text') {
        return { ok: false, error: makeError('SOURCE_MODE_MISMATCH', '纯文本文件只支持 text 模式') };
      }
      result = resolveText(file, source);
    } else {
      return { ok: false, error: makeError('SOURCE_TYPE_UNSUPPORTED', '该文件类型不支持引用写入，请使用世界书 JSON 或 txt/md') };
    }
    if (!result || result.error) {
      return { ok: false, error: result?.error || makeError('SOURCE_RESOLVE_FAILED', '引用解析失败') };
    }
    const patched = applyPatches(result.content, op.patches);
    if (!patched.ok) {
      return {
        ok: false,
        error: patched.error,
        meta: { ...(result.meta || {}), patchesHit: patched.hits, patchesMissed: (patched.misses || []).length },
      };
    }
    const content = String(patched.content || '');
    if (!content.trim()) {
      return { ok: false, error: makeError('EMPTY_SOURCE_CONTENT', '引用并微调后的正文为空，已拦截空正文写入') };
    }
    return {
      ok: true,
      content,
      meta: {
        ...(result.meta || {}),
        patchesTotal: Array.isArray(op.patches) ? op.patches.length : 0,
        patchesHit: patched.hits,
        patchesMissed: 0,
        resolvedChars: content.length,
      },
    };
  }

  function resolveOperations(ops, opts = {}) {
    const list = Array.isArray(ops) ? ops : [];
    return list.map((op) => {
      if (!op || typeof op !== 'object') return op;
      if (!op.sourceFromFile) return { ...op };
      const res = resolveOperation(op, opts);
      if (res.ok) {
        return { ...op, content: res.content, _sourceMeta: res.meta };
      }
      return { ...op, content: '', _sourceError: res.error, _sourceMeta: res.meta || null };
    });
  }

  function applyResolveErrors(validatedOps) {
    const list = Array.isArray(validatedOps) ? validatedOps : [];
    for (const op of list) {
      if (!op || !op._sourceError) continue;
      const msg = String(op._sourceError.message || '引用源解析失败');
      if (!Array.isArray(op._errors)) op._errors = [];
      if (!op._errors.includes(msg)) op._errors.push(msg);
      op._checked = false;
      op._hardError = true;
    }
    return list;
  }

  return {
    resolveOperation,
    resolveOperations,
    applyResolveErrors,
    normalizeWorldbookEntries,
  };
})();
