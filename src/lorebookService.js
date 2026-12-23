// ===== src/lorebookService.js =====
/**
 * 世界书原生增删改查引擎（兼容 SillyTavern 1.19+、TauriTavern 及酒馆助手 API）
 * 在酒馆助手脚本模式下优先调用 createWorldbook / createOrReplaceWorldbook / getWorldbook，确保 TT 安卓新建空书即时生效
 */


let worldInfoModCache = null;
let _worldInfoModProbed = false;

async function getWorldInfoModule() {
  if (worldInfoModCache) return worldInfoModCache;
  if (_worldInfoModProbed) return null;
  _worldInfoModProbed = true;
  // ST 1.19+ 实际文件在 /scripts/world-info.js；旧相对路径保留为 TT/旧包兜底，避免先在根目录探测出 404。
  const paths = ['../../../../scripts/world-info.js', '../../../world-info.js'];
  for (const p of paths) {
    try {
      const mod = await import(p);
      if (mod) {
        worldInfoModCache = mod;
        return mod;
      }
    } catch {}
  }
  return null;
}

function getRequestHeaders() {
  const ctx = getSTContext();
  if (ctx && typeof ctx.getRequestHeaders === 'function') {
    return ctx.getRequestHeaders();
  }
  return { 'Content-Type': 'application/json' };
}

function getHelperFn(fnName) {
  const topWin = getTopWin();
  try {
    if (typeof globalThis !== 'undefined' && typeof globalThis[fnName] === 'function') {
      return globalThis[fnName];
    }
  } catch {}
  try {
    if (typeof window !== 'undefined' && typeof window[fnName] === 'function') {
      return window[fnName];
    }
  } catch {}
  try {
    if (topWin && typeof topWin[fnName] === 'function') {
      return topWin[fnName];
    }
  } catch {}
  try {
    if (topWin?.TavernHelper && typeof topWin.TavernHelper[fnName] === 'function') {
      return topWin.TavernHelper[fnName].bind(topWin.TavernHelper);
    }
    if (typeof TavernHelper !== 'undefined' && typeof TavernHelper?.[fnName] === 'function') {
      return TavernHelper[fnName].bind(TavernHelper);
    }
  } catch {}
  return null;
}

function sanitizeBookName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function getCurrentCharInfo() {
  const topWin = getTopWin();
  const ctx = getSTContext();
  if (ctx?.groupId) return { name: '', char: null, boundBook: '' };
  const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
  let ch = null;

  // 1) 标准 characterId（兼容数字与字符串索引）
  const rawId = ctx?.characterId;
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const numId = Number(rawId);
    if (Number.isInteger(numId) && numId >= 0 && chars[numId]) {
      ch = chars[numId];
    } else if (chars[rawId]) {
      ch = chars[rawId];
    }
  }

  // 2) 兜底 window.this_chid（TauriTavern / ST 经典全局句柄）
  if (!ch && topWin && topWin.this_chid !== undefined && topWin.this_chid !== null && topWin.this_chid !== '') {
    const tid = Number(topWin.this_chid);
    if (Number.isInteger(tid) && tid >= 0 && chars[tid]) {
      ch = chars[tid];
    } else if (chars[topWin.this_chid]) {
      ch = chars[topWin.this_chid];
    }
  }

  // 3) 兜底按 ctx.name2 反查（严格排除 SillyTavern System 首页占位）
  const ctxName2 = String(ctx?.name2 || '').trim();
  if (!ch && ctxName2 && ctxName2 !== 'SillyTavern System' && !ctx?.groupId && chars.length > 0) {
    ch = chars.find((c) => c && String(c.name || '').trim() === ctxName2) || null;
  }

  // 4) 兜底 TavernHelper.getCharData('current')（适配 TauriTavern / 酒馆助手环境）
  if (!ch) {
    try {
      const helperGetChar = getHelperFn('getCharData');
      if (helperGetChar) {
        const hc = helperGetChar('current');
        if (hc && typeof hc === 'object' && (hc.name || hc.data?.name) && hc.name !== 'SillyTavern System') {
          ch = hc;
        }
      }
    } catch {}
  }

  if (!ch) return { name: '', char: null, boundBook: '' };

  const name = String(ch.name || ch.data?.name || '').trim();
  if (!name || name === 'SillyTavern System') return { name: '', char: null, boundBook: '' };

  let boundBook = String(
    ch?.data?.extensions?.world
    || ch?.extensions?.world
    || ch?.data?.character_book?.name
    || ''
  ).trim();

  if (!boundBook) {
    try {
      const helperGetWb = getHelperFn('getCharWorldbookNames');
      if (helperGetWb) {
        const wbInfo = helperGetWb('current');
        if (wbInfo && typeof wbInfo.primary === 'string' && wbInfo.primary.trim()) {
          boundBook = wbInfo.primary.trim();
        }
      }
    } catch {}
  }

  return { name, char: ch, boundBook };
}

const GLOBAL_TAOPI_BOOK = '幕后工坊_通用套皮资料库';
const LEGACY_GLOBAL_TAOPI_BOOKS = ['魔卡_通用套皮资料库'];

function detectLegacyGlobalTaopiBook(allBooks = []) {
  const list = Array.isArray(allBooks) ? allBooks.map((b) => sanitizeBookName(b)) : [];
  for (const legacy of LEGACY_GLOBAL_TAOPI_BOOKS) {
    if (list.includes(legacy)) return legacy;
  }
  return '';
}

function sanitizeGlobalCardTag(cardName) {
  return String(cardName || '').replace(/[\[\]]/g, '_').trim() || '未命名角色卡';
}

function getGlobalCardPrefix(cardName) {
  return `[${sanitizeGlobalCardTag(cardName)}] `;
}

function isEntryOwnedByCard(entry, cardName) {
  const comment = String(entry?.comment || '').trim();
  const tag = `[${sanitizeGlobalCardTag(cardName)}]`;
  return comment === tag || comment.startsWith(tag + ' ') || comment.startsWith(tag);
}

function isAnyGlobalPrefixedEntry(entry) {
  return /^\[[^\]]+\]/.test(String(entry?.comment || '').trim());
}

function isTaopiSystemEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const rawComment = String(entry.comment || '').trim();
  const stripped = rawComment.replace(/^\[[^\]]+\]\s*/, '').trim();
  if (
    stripped === '元信息_同人套皮资料库'
    || stripped === '套皮角色库_开始标签'
    || stripped === '套皮角色库_结束标签'
  ) {
    return true;
  }
  const keys = Array.isArray(entry.key) ? entry.key.map((k) => String(k || '').trim()) : [];
  if (
    keys.includes('__trtp_meta_do_not_enable__')
    || keys.includes('__trtp_skin_library_open__')
    || keys.includes('__trtp_skin_library_close__')
  ) {
    return true;
  }
  const content = String(entry.content || '').trim();
  if ((content === '<套皮角色库>' || content === '</套皮角色库>') && !stripped) return true;
  return false;
}

function isTaopiUserEntry(entry) {
  if (!entry || typeof entry !== 'object' || isTaopiSystemEntry(entry)) return false;
  const rawComment = String(entry.comment || '').trim();
  const stripped = rawComment.replace(/^\[[^\]]+\]\s*/, '').trim();
  if (
    rawComment.includes('{{user}}')
    || /^(?:\{\{user\}\}|user(?:$|[\s_:：\-（(])|主角(?:$|[\s_:：\-（(]))/i.test(stripped)
  ) {
    return true;
  }
  const keys = Array.isArray(entry.key) ? entry.key.map((k) => String(k || '').trim()) : [];
  if (keys.some((k) => k === '{{user}}' || /^user$/i.test(k))) {
    return true;
  }
  return false;
}

function extractEntryCardTag(entry) {
  const m = String(entry?.comment || '').trim().match(/^\[([^\]]+)\]/);
  return m ? m[1].trim() : '';
}

function normalizeCardBaseName(name) {
  return String(name || '')
    .replace(/[（(][^（()）]{1,120}[）)]/g, (m) => (/(?:版|重制|v?\d+(?:\.\d+)*)/i.test(m) ? '' : m))
    .replace(/\s+v?\d+(?:\.\d+)*(?:[a-z_-]+)?$/i, '')
    .replace(/[_\-\s]+$/g, '')
    .trim()
    .toLowerCase();
}

function extractGlobalCardGroups(entriesObj, currentCardName = '') {
  const curTag = sanitizeGlobalCardTag(currentCardName);
  const curBase = normalizeCardBaseName(currentCardName);
  const map = new Map();
  for (const entry of Object.values(entriesObj || {})) {
    if (!entry || isTaopiSystemEntry(entry)) continue;
    const tag = extractEntryCardTag(entry);
    if (!tag) continue;
    if (curTag && tag === curTag) continue;
    if (!map.has(tag)) map.set(tag, { tag, count: 0, base: normalizeCardBaseName(tag) });
    map.get(tag).count++;
  }
  const list = Array.from(map.values()).map((g) => ({
    ...g,
    recommended: Boolean(curBase && g.base && (g.base === curBase || g.base.includes(curBase) || curBase.includes(g.base))),
  }));
  list.sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
  return list;
}

function isTaopiWorldbook(bookName, data) {
  const clean = sanitizeBookName(bookName);
  if (clean === GLOBAL_TAOPI_BOOK || LEGACY_GLOBAL_TAOPI_BOOKS.includes(clean)) return true;
  if (/(?:_套皮|套皮资料库|套皮库)$/i.test(clean)) return true;
  const entries = (data && data.entries && typeof data.entries === 'object') ? Object.values(data.entries) : [];
  return entries.some((e) => e && isTaopiSystemEntry(e));
}

const UC_MIRROR_WB_SUFFIX = '_暗流事实底表';
function isUndercurrentMirrorWorldbook(bookName) {
  const clean = sanitizeBookName(bookName);
  return Boolean(clean && clean.endsWith(UC_MIRROR_WB_SUFFIX));
}

let _cachedTaopiSysTemplate = null;
function _getTaopiSysTemplate() {
  if (!_cachedTaopiSysTemplate) _cachedTaopiSysTemplate = buildInitialTaopiWorldbookData().entries;
  return _cachedTaopiSysTemplate;
}

function _isTaopiSysEntryMatch(entry, tpl, expectedUid) {
  if (!entry || typeof entry !== 'object' || !tpl) return false;
  return entry.uid === expectedUid
    && entry.displayIndex === expectedUid
    && entry.comment === tpl.comment
    && entry.content === tpl.content
    && Boolean(entry.constant) === Boolean(tpl.constant)
    && Boolean(entry.selective) === Boolean(tpl.selective)
    && Number(entry.order) === Number(tpl.order)
    && Number(entry.position) === Number(tpl.position)
    && Boolean(entry.disable) === Boolean(tpl.disable)
    && Array.isArray(entry.key) && entry.key.length === 1 && entry.key[0] === tpl.key[0];
}

function _isTaopiLayoutAlreadyNormalized(rawEntries, isGlobalBook) {
  if (!rawEntries || typeof rawEntries !== 'object') return false;
  const keys = Object.keys(rawEntries);
  const total = keys.length;
  if (total < 3) return false;
  const tpl = _getTaopiSysTemplate();
  if (!_isTaopiSysEntryMatch(rawEntries['0'], tpl['0'], 0)) return false;
  if (!_isTaopiSysEntryMatch(rawEntries['1'], tpl['1'], 1)) return false;
  let phase = 0; // 0=user, 1=grouped, 2=ungrouped, 3=afterClose(external)
  let sawClose = false;
  let prevGroupTag = '';
  const finishedGroups = new Set();
  for (let i = 2; i < total; i++) {
    const k = String(i);
    if (!Object.prototype.hasOwnProperty.call(rawEntries, k)) return false;
    const e = rawEntries[k];
    if (!e || typeof e !== 'object') return false;
    if (e.uid !== i || e.displayIndex !== i) return false;
    if (isTaopiSystemEntry(e)) {
      if (sawClose || phase > 2) return false;
      if (!_isTaopiSysEntryMatch(e, tpl['2'], i)) return false;
      sawClose = true;
      phase = 3;
      continue;
    }
    const pos = Number.isFinite(Number(e.position)) ? Number(e.position) : 1;
    const isUser = isTaopiUserEntry(e);
    if (phase === 3) {
      if (isUser || pos === 1) return false;
      continue;
    }
    if (!isUser && pos !== 1) return false;
    if (e.position !== 1) return false;
    const cardTag = extractEntryCardTag(e);
    if (isUser) {
      if (phase > 0 || cardTag || e.order !== 1999) return false;
      const cleanCmt = String(e.comment || '').trim() || 'user_主角';
      if (e.comment !== cleanCmt) return false;
      continue;
    }
    if (isGlobalBook && cardTag) {
      if (phase > 1 || e.order !== 2000) return false;
      phase = 1;
      if (prevGroupTag && cardTag !== prevGroupTag) {
        if (finishedGroups.has(cardTag)) return false;
        if (prevGroupTag.localeCompare(cardTag, 'zh-CN') > 0) return false;
        finishedGroups.add(prevGroupTag);
      }
      prevGroupTag = cardTag;
      continue;
    }
    if (e.order !== 2000) return false;
    phase = 2;
  }
  return sawClose;
}

function normalizeTaopiBookLayout(data, isGlobalBook = true) {
  const rawEntries = (data && data.entries && typeof data.entries === 'object') ? data.entries : {};
  if (_isTaopiLayoutAlreadyNormalized(rawEntries, isGlobalBook)) {
    return { data, changed: false };
  }
  const beforeJson = JSON.stringify(rawEntries);
  const sysInit = buildInitialTaopiWorldbookData().entries;

  const userEntries = [];
  const grouped = new Map();
  const groupOrder = [];
  const ungrouped = [];
  const externalEntries = [];

  const sortedRaw = Object.entries(rawEntries)
    .sort(([ka, a], [kb, b]) => {
      const da = Number.isFinite(Number(a?.displayIndex)) ? Number(a.displayIndex) : Number(ka || 0);
      const db = Number.isFinite(Number(b?.displayIndex)) ? Number(b.displayIndex) : Number(kb || 0);
      return da - db || (Number(ka || 0) - Number(kb || 0));
    })
    .map(([, entry]) => entry);

  for (const entry of sortedRaw) {
    if (!entry || typeof entry !== 'object') continue;
    if (isTaopiSystemEntry(entry)) continue;
    const cloned = JSON.parse(JSON.stringify(entry));
    const origPos = Number.isFinite(Number(cloned.position)) ? Number(cloned.position) : 1;
    const isUser = isTaopiUserEntry(cloned);

    // 若玩家在改造模块里刻意放了非套皮定位条目（如 position=0 角色定义之前），保留在括号外部不强行拉入
    if (!isUser && origPos !== 1) {
      externalEntries.push(cloned);
      continue;
    }

    cloned.position = 1;
    const cardTag = extractEntryCardTag(cloned);
    if (isUser) {
      // 多 user 人设全部置顶于开始标签之后，严禁带方括号前缀，且绝不篡改玩家手动开关（disable）
      if (cardTag) {
        cloned.comment = String(cloned.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim() || 'user_主角';
      }
      cloned.order = 1999;
      userEntries.push(cloned);
    } else if (isGlobalBook && cardTag) {
      cloned.order = 2000;
      if (!grouped.has(cardTag)) {
        grouped.set(cardTag, []);
        groupOrder.push(cardTag);
      }
      grouped.get(cardTag).push(cloned);
    } else {
      cloned.order = 2000;
      ungrouped.push(cloned);
    }
  }

  if (isGlobalBook && groupOrder.length > 1) {
    groupOrder.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  const nextEntries = {
    '0': sysInit['0'],
    '1': sysInit['1'],
  };
  let nextUid = 2;
  for (const entry of userEntries) {
    entry.uid = nextUid;
    entry.displayIndex = nextUid;
    nextEntries[String(nextUid)] = entry;
    nextUid++;
  }
  for (const cardTag of groupOrder) {
    for (const entry of grouped.get(cardTag)) {
      entry.uid = nextUid;
      entry.displayIndex = nextUid;
      nextEntries[String(nextUid)] = entry;
      nextUid++;
    }
  }
  for (const entry of ungrouped) {
    entry.uid = nextUid;
    entry.displayIndex = nextUid;
    nextEntries[String(nextUid)] = entry;
    nextUid++;
  }
  const closeEntry = JSON.parse(JSON.stringify(sysInit['2']));
  closeEntry.uid = nextUid;
  closeEntry.displayIndex = nextUid;
  nextEntries[String(nextUid)] = closeEntry;
  nextUid++;

  for (const entry of externalEntries) {
    entry.uid = nextUid;
    entry.displayIndex = nextUid;
    nextEntries[String(nextUid)] = entry;
    nextUid++;
  }

  const afterJson = JSON.stringify(nextEntries);
  if (!data || typeof data !== 'object') data = { entries: nextEntries };
  else data.entries = nextEntries;
  return { data, changed: beforeJson !== afterJson };
}

function normalizeGlobalTaopiBookLayout(data) {
  return normalizeTaopiBookLayout(data, true);
}

function filterEntriesForTaopiTarget(entriesObj, targetBook, cardName) {
  if (sanitizeBookName(targetBook) !== GLOBAL_TAOPI_BOOK) return entriesObj || {};
  const filtered = {};
  for (const [uid, entry] of Object.entries(entriesObj || {})) {
    if (entry && isEntryOwnedByCard(entry, cardName)) {
      filtered[uid] = entry;
    }
  }
  return filtered;
}

function getActiveTaopiTargetBook() {
  if (cfg.taopiTargetMode === 'global') return GLOBAL_TAOPI_BOOK;
  return getDefaultTargetBookName('');
}

let taopiSyncGeneration = 0;
let _taopiSyncInFlight = null;
let _taopiLastSyncedCard = '';
let _taopiLastSyncedAt = 0;
let _taopiLastSyncStats = null;

function invalidateGlobalTaopiSyncCache() {
  taopiSyncGeneration++;
  _taopiLastSyncedCard = '';
  _taopiLastSyncedAt = 0;
  _taopiLastSyncStats = null;
}

async function syncGlobalTaopiBookActivation(force = false) {
  const { name: charName, char } = getCurrentCharInfo();
  if (!char || !charName) return { exists: false, total: 0, active: 0, cardActive: 0, dormant: 0, changed: 0 };
  const now = Date.now();
  if (!force && _taopiLastSyncStats && _taopiLastSyncedCard === charName && (now - _taopiLastSyncedAt) < 15000) {
    return _taopiLastSyncStats;
  }
  const prior = _taopiSyncInFlight;
  if (!force && prior?.charName === charName && prior.generation === taopiSyncGeneration) return prior.promise;
  const generation = ++taopiSyncGeneration;
  const runPromise = (async () => {
    if (prior) await prior.promise;
  try {
    const allBooks = await listWorldbookNames().catch(() => []);
    if (!allBooks.includes(GLOBAL_TAOPI_BOOK)) {
      return { exists: false, total: 0, active: 0, cardActive: 0, dormant: 0, changed: 0 };
    }
    const data = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
    const normRes = normalizeGlobalTaopiBookLayout(data);
    let total = 0;
    let active = 0;
    let cardActive = 0;
    let dormant = 0;
    let changed = normRes.changed ? 1 : 0;
    for (const entry of Object.values(data.entries || {})) {
      if (!entry) continue;
      if (isTaopiSystemEntry(entry)) continue;
      total++;
      if (isTaopiUserEntry(entry)) {
        if (!entry.disable) active++;
        else dormant++;
        continue;
      }
      if (!isAnyGlobalPrefixedEntry(entry)) continue;
      const owned = isEntryOwnedByCard(entry, charName);
      const wantDisable = !owned;
      if (owned) {
        active++;
        cardActive++;
      } else {
        dormant++;
      }
      if (Boolean(entry.disable) !== wantDisable) {
        entry.disable = wantDisable;
        changed++;
      }
    }
    const adoptGroups = (cardActive === 0 && dormant > 0)
      ? extractGlobalCardGroups(data.entries, charName)
      : [];
    if (changed > 0 && generation === taopiSyncGeneration) {
      await saveWorldbookData(GLOBAL_TAOPI_BOOK, data, false);
      const wm = getLastWorldbookWriteMeta(GLOBAL_TAOPI_BOOK);
      Promise.resolve().then(() => refreshHostWorldbookUI([GLOBAL_TAOPI_BOOK], false, {
        skipWorldInfoList: true,
        skipEditorReload: wm.editorHandledByHost,
        skipEventEmit: wm.hostManaged,
      }).catch(() => {}));
    }
    const res = { exists: true, total, active, cardActive, dormant, changed, adoptGroups };
    if (generation !== taopiSyncGeneration) return res;
    _taopiLastSyncedCard = charName;
    _taopiLastSyncedAt = Date.now();
    _taopiLastSyncStats = res;
    return res;
  } catch {
    return { exists: false, total: 0, active: 0, cardActive: 0, dormant: 0, changed: 0 };
  } finally {
    if (_taopiSyncInFlight && _taopiSyncInFlight.promise === runPromise) {
      _taopiSyncInFlight = null;
    }
  }
  })();
  _taopiSyncInFlight = { charName, generation, promise: runPromise };
  return await runPromise;
}

async function migrateSingleBookToGlobal() {
  const { name: charName, char } = getCurrentCharInfo();
  if (!char || !charName) throw new Error('请先在酒馆打开角色卡');
  const singleBook = getDefaultTargetBookName('');
  const allBooks = await listWorldbookNames();
  if (!singleBook || !allBooks.includes(singleBook)) {
    throw new Error('未找到当前角色卡的独立套皮世界书');
  }
  await ensureWorldbookExists(GLOBAL_TAOPI_BOOK, true);
  const singleData = await loadWorldbookData(singleBook);
  const globalData = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
  globalData.entries = globalData.entries && typeof globalData.entries === 'object' ? globalData.entries : {};

  const prefix = getGlobalCardPrefix(charName);
  const existingComments = new Set(
    Object.values(globalData.entries)
      .filter((e) => e && (isEntryOwnedByCard(e, charName) || isTaopiUserEntry(e)))
      .map((e) => String(e.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim() && isTaopiUserEntry(e)
        ? String(e.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim()
        : String(e.comment || '').trim()),
  );
  let maxUid = Object.keys(globalData.entries).reduce((m, k) => Math.max(m, Number(k) || 0), -1);
  let migrated = 0;
  for (const srcEntry of Object.values(singleData.entries || {})) {
    if (!srcEntry || isTaopiSystemEntry(srcEntry)) continue;
    const rawComment = String(srcEntry.comment || '未命名条目').trim();
    const isUser = isTaopiUserEntry(srcEntry);
    const newComment = isUser
      ? (rawComment.replace(/^\[[^\]]+\]\s*/, '').trim() || 'user_主角')
      : (isEntryOwnedByCard(srcEntry, charName) ? rawComment : `${prefix}${rawComment.replace(/^\[[^\]]+\]\s*/, '')}`);
    if (existingComments.has(newComment)) continue;
    maxUid += 1;
    globalData.entries[String(maxUid)] = {
      ...JSON.parse(JSON.stringify(srcEntry)),
      uid: maxUid,
      comment: newComment,
      position: 1,
      order: isUser ? 1999 : 2000,
      disable: isUser ? Boolean(srcEntry.disable) : false,
    };
    existingComments.add(newComment);
    migrated++;
  }
  const normMig = normalizeGlobalTaopiBookLayout(globalData);
  let lastWriteMeta = null;
  if (migrated > 0 || normMig.changed) {
    await saveWorldbookData(GLOBAL_TAOPI_BOOK, globalData, false);
    lastWriteMeta = getLastWorldbookWriteMeta(GLOBAL_TAOPI_BOOK);
    invalidateGlobalTaopiSyncCache();
  }
  await syncGlobalTaopiBookActivation();
  await autoEnableWorldbookInHost(GLOBAL_TAOPI_BOOK).catch(() => {});
  if (lastWriteMeta) {
    await refreshHostWorldbookUI([GLOBAL_TAOPI_BOOK], true, {
      skipWorldInfoList: true,
      skipEditorReload: lastWriteMeta.editorHandledByHost,
      skipEventEmit: lastWriteMeta.hostManaged,
    }).catch(() => {});
  }
  return migrated;
}

async function migrateLegacyGlobalTaopiBook(legacyBookName = '') {
  const allBooks = await listWorldbookNames();
  const srcBook = sanitizeBookName(legacyBookName) || detectLegacyGlobalTaopiBook(allBooks);
  if (!srcBook || !allBooks.includes(srcBook)) {
    throw new Error('未检测到旧版通用套皮资料库');
  }
  await ensureWorldbookExists(GLOBAL_TAOPI_BOOK, true);
  const legacyData = await loadWorldbookData(srcBook);
  const newData = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
  newData.entries = newData.entries && typeof newData.entries === 'object' ? newData.entries : {};

  const existingComments = new Set(
    Object.values(newData.entries)
      .filter((e) => e && !isTaopiSystemEntry(e))
      .map((e) => String(e.comment || '').trim()),
  );
  let maxUid = Object.keys(newData.entries).reduce((m, k) => Math.max(m, Number(k) || 0), -1);
  let migrated = 0;
  let skipped = 0;
  for (const srcEntry of Object.values(legacyData?.entries || {})) {
    if (!srcEntry || isTaopiSystemEntry(srcEntry)) continue;
    const rawComment = String(srcEntry.comment || '未命名条目').trim();
    const isUser = isTaopiUserEntry(srcEntry);
    const normalizedComment = isUser
      ? (rawComment.replace(/^\[[^\]]+\]\s*/, '').trim() || 'user_主角')
      : rawComment;
    if (existingComments.has(normalizedComment)) {
      skipped++;
      continue;
    }
    maxUid += 1;
    newData.entries[String(maxUid)] = {
      ...JSON.parse(JSON.stringify(srcEntry)),
      uid: maxUid,
      comment: normalizedComment,
      position: Number.isFinite(Number(srcEntry.position)) ? Number(srcEntry.position) : 1,
      order: isUser ? 1999 : (Number.isFinite(Number(srcEntry.order)) ? Number(srcEntry.order) : 2000),
    };
    existingComments.add(normalizedComment);
    migrated++;
  }
  const normRes = normalizeGlobalTaopiBookLayout(newData);
  let lastWriteMeta = null;
  if (migrated > 0 || normRes.changed) {
    await saveWorldbookData(GLOBAL_TAOPI_BOOK, newData, false);
    lastWriteMeta = getLastWorldbookWriteMeta(GLOBAL_TAOPI_BOOK);
    invalidateGlobalTaopiSyncCache();
  }
  await syncGlobalTaopiBookActivation().catch(() => {});
  await autoEnableWorldbookInHost(GLOBAL_TAOPI_BOOK).catch(() => {});
  if (lastWriteMeta) {
    await refreshHostWorldbookUI([GLOBAL_TAOPI_BOOK], true, {
      skipWorldInfoList: true,
      skipEditorReload: lastWriteMeta.editorHandledByHost,
      skipEventEmit: lastWriteMeta.hostManaged,
    }).catch(() => {});
  }
  const totalInNew = Object.values(newData.entries).filter((e) => e && !isTaopiSystemEntry(e)).length;
  return { legacyBook: srcBook, newBook: GLOBAL_TAOPI_BOOK, migrated, skipped, totalInNew };
}

async function adoptGlobalCardGroup(oldCardTag) {
  const { name: charName, char } = getCurrentCharInfo();
  if (!char || !charName) throw new Error('请先在酒馆打开角色卡');
  const oldTag = String(oldCardTag || '').trim();
  const newTag = sanitizeGlobalCardTag(charName);
  if (!oldTag) throw new Error('请选择要接管的旧版分组');
  if (oldTag === newTag) return { adopted: 0, snapshot: null, oldTag, newTag };

  const globalData = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
  globalData.entries = globalData.entries && typeof globalData.entries === 'object' ? globalData.entries : {};
  const origEntries = JSON.parse(JSON.stringify(globalData.entries));
  const newPrefix = getGlobalCardPrefix(charName);
  const existingNewComments = new Set(
    Object.values(globalData.entries)
      .filter((e) => e && !isTaopiSystemEntry(e) && isEntryOwnedByCard(e, charName))
      .map((e) => String(e.comment || '').trim()),
  );

  let adopted = 0;
  for (const entry of Object.values(globalData.entries)) {
    if (!entry || isTaopiSystemEntry(entry)) continue;
    if (extractEntryCardTag(entry) !== oldTag) continue;
    const pureName = String(entry.comment || '').trim().replace(/^\[[^\]]+\]\s*/, '').trim() || '未命名条目';
    const nextComment = `${newPrefix}${pureName}`;
    if (existingNewComments.has(nextComment)) continue;
    entry.comment = nextComment;
    entry.disable = false;
    entry.position = 1;
    entry.order = 2000;
    existingNewComments.add(nextComment);
    adopted++;
  }

  let snapshot = null;
  if (adopted > 0) {
    normalizeGlobalTaopiBookLayout(globalData);
    const newEntries = globalData.entries || {};
    const modified = {};
    const createdUids = [];
    for (const [uid, origEntry] of Object.entries(origEntries)) {
      const curEntry = newEntries[uid];
      if (!curEntry || JSON.stringify(origEntry) !== JSON.stringify(curEntry)) {
        modified[uid] = origEntry;
      }
    }
    for (const uid of Object.keys(newEntries)) {
      if (origEntries[uid] === undefined) createdUids.push(uid);
    }
    const snapId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    snapshot = {
      id: snapId,
      cardKey: getSnapshotCardKey(),
      createdAt: Date.now(),
      summary: `接管旧版分组 [${oldTag}] → [${newTag}]（${adopted}条）`,
      deltas: { [GLOBAL_TAOPI_BOOK]: { existed: true, modified, createdUids } },
    };
    await saveRollbackSnapshot(snapshot);
    await saveWorldbookData(GLOBAL_TAOPI_BOOK, globalData, false);
    const lastWriteMeta = getLastWorldbookWriteMeta(GLOBAL_TAOPI_BOOK);
    invalidateGlobalTaopiSyncCache();
    await syncGlobalTaopiBookActivation();
    await autoEnableWorldbookInHost(GLOBAL_TAOPI_BOOK).catch(() => {});
    await refreshHostWorldbookUI([GLOBAL_TAOPI_BOOK], true, {
      skipWorldInfoList: true,
      skipEditorReload: lastWriteMeta.editorHandledByHost,
      skipEventEmit: lastWriteMeta.hostManaged,
    }).catch(() => {});
  }
  return { adopted, snapshot, oldTag, newTag };
}

function getDefaultTargetBookName(overrideName = '') {
  if (overrideName && overrideName.trim()) return sanitizeBookName(overrideName);
  const { name, boundBook } = getCurrentCharInfo();
  if (boundBook) {
    const cleanBound = sanitizeBookName(boundBook).replace(/_套皮资料库$/, '').trim();
    if (cleanBound) return sanitizeBookName(`${cleanBound}${TARGET_BOOK_SUFFIX}`);
  }
  if (!name) return '';
  const cleanChar = sanitizeBookName(name).replace(/角色卡$/, '').trim() || sanitizeBookName(name);
  return sanitizeBookName(`${cleanChar}${TARGET_BOOK_SUFFIX}`);
}

let _wbNamesCache = null;
let _wbNamesCacheTs = 0;
let _wbNamesInFlight = null;
const _wbDataCache = new Map();
const _wbDataInFlight = new Map();
const _wbDataCacheEpoch = new Map();
let _wbDataCacheGlobalEpoch = 0;
const WB_CACHE_TTL_MS = 2000;
// 世界书内容缓存：写入成功即回填，宿主实盘后也会通过 WORLDINFO_UPDATED(name, data) 同步刷新，避免每次操作整书重读
const WB_DATA_CACHE_TTL_MS = 5 * 60 * 1000;
const WB_DATA_CACHE_MAX_BOOKS = 24;
const _wbRecentLocalWrites = new Map();
const _wbWriteMetaByBook = new Map();
let _lastWorldbookWriteHostManaged = false;
let _lastWorldbookWriteEditorHandledByHost = false;
let _wbCacheEventBound = false;
const _wbCacheEventCleanups = [];

function _getWbCacheEpoch(name) {
  const key = String(name || '').trim();
  if (!key) return _wbDataCacheGlobalEpoch;
  const clean = sanitizeBookName(key);
  return _wbDataCacheGlobalEpoch + ':' + (Number(_wbDataCacheEpoch.get(key)) || 0) + ':' + (clean ? (Number(_wbDataCacheEpoch.get(clean)) || 0) : 0);
}
function _bumpWbCacheEpoch(name = '') {
  const key = String(name || '').trim();
  if (!key) {
    _wbDataCacheGlobalEpoch += 1;
    _wbDataCacheEpoch.clear();
    return;
  }
  const clean = sanitizeBookName(key);
  const base = Math.max(Number(_wbDataCacheEpoch.get(key)) || 0, clean ? (Number(_wbDataCacheEpoch.get(clean)) || 0) : 0);
  const next = base + 1;
  _wbDataCacheEpoch.set(key, next);
  if (clean && clean !== key) _wbDataCacheEpoch.set(clean, next);
  if (_wbDataCacheEpoch.size > 256) {
    const first = _wbDataCacheEpoch.keys().next().value;
    if (first !== undefined) _wbDataCacheEpoch.delete(first);
  }
}

function _cloneCachedBookData(bookObj) {
  if (!bookObj || typeof bookObj !== 'object') return { entries: {} };
  const srcEntries = bookObj.entries && typeof bookObj.entries === 'object' ? bookObj.entries : {};
  const nextEntries = {};
  for (const [k, e] of Object.entries(srcEntries)) {
    if (!e || typeof e !== 'object') continue;
    nextEntries[k] = {
      ...e,
      ...(Array.isArray(e.key) ? { key: e.key.slice() } : {}),
      ...(Array.isArray(e.keysecondary) ? { keysecondary: e.keysecondary.slice() } : {}),
    };
  }
  return { ...bookObj, entries: nextEntries };
}

function _cacheWorldbookData(bookName, dataObj) {
  const name = String(bookName || '').trim();
  if (!name) return;
  _bumpWbCacheEpoch(name);
  const clean = sanitizeBookName(name);
  const snap = _cloneCachedBookData(dataObj);
  const entry = { ts: Date.now(), data: snap };
  _wbDataCache.set(name, entry);
  if (clean && clean !== name) _wbDataCache.set(clean, entry);
  while (_wbDataCache.size > WB_DATA_CACHE_MAX_BOOKS) {
    const oldestKey = _wbDataCache.keys().next().value;
    if (oldestKey === undefined) break;
    _wbDataCache.delete(oldestKey);
  }
}

function getLastWorldbookWriteMeta(bookName = '') {
  const requested = String(bookName || '').trim();
  if (requested) {
    const clean = sanitizeBookName(requested);
    const meta = _wbWriteMetaByBook.get(requested) || (clean ? _wbWriteMetaByBook.get(clean) : null);
    return meta ? { ...meta } : { hostManaged: false, editorHandledByHost: false };
  }
  return {
    hostManaged: Boolean(_lastWorldbookWriteHostManaged),
    editorHandledByHost: Boolean(_lastWorldbookWriteEditorHandledByHost),
  };
}

function _recordLocalWorldbookWrite(bookName) {
  const name = String(bookName || '').trim();
  if (!name) return;
  const clean = sanitizeBookName(name);
  const now = Date.now();
  _wbRecentLocalWrites.set(name, now);
  if (clean && clean !== name) _wbRecentLocalWrites.set(clean, now);
  if (_wbRecentLocalWrites.size > 48) {
    const cutoff = now - 10000;
    for (const [k, ts] of _wbRecentLocalWrites) {
      if (ts < cutoff) _wbRecentLocalWrites.delete(k);
    }
  }
}

function handleHostWorldbookUpdatedEvent(name, data) {
  try {
    if (!name) {
      invalidateWorldbookCache();
      return;
    }
    const key = String(name).trim();
    const clean = sanitizeBookName(key);
    _wbNamesCache = null;
    _wbNamesCacheTs = 0;
    if (data && typeof data === 'object' && data.entries && typeof data.entries === 'object') {
      _cacheWorldbookData(key, normalizeBookObject(data));
      return;
    }
    // 无数据负载事件无法区分自身回声与真实外部修改，统一失效缓存，避免静默吞掉外部更新
    _wbDataCache.delete(key);
    if (clean) _wbDataCache.delete(clean);
  } catch {
    try { invalidateWorldbookCache(name); } catch {}
  }
}

function bindWorldbookCacheEventSync() {
  if (_wbCacheEventBound) return true;
  try {
    const ctx = getSTContext();
    const topWin = getTopWin();
    const es = ctx?.eventSource || topWin?.eventSource;
    const et = ctx?.event_types || topWin?.event_types || {};
    const evtName = et.WORLDINFO_UPDATED || 'worldinfo_updated';
    if (es && typeof es.on === 'function') {
      es.on(evtName, handleHostWorldbookUpdatedEvent);
      _wbCacheEventCleanups.push(() => {
        try {
          if (typeof es.removeListener === 'function') es.removeListener(evtName, handleHostWorldbookUpdatedEvent);
          else if (typeof es.off === 'function') es.off(evtName, handleHostWorldbookUpdatedEvent);
        } catch {}
      });
      _wbCacheEventBound = true;
      return true;
    }
    const eon = typeof eventOn === 'function' ? eventOn : topWin?.eventOn;
    if (typeof eon === 'function') {
      const ret = eon(evtName, handleHostWorldbookUpdatedEvent);
      _wbCacheEventCleanups.push(() => {
        try {
          if (ret && typeof ret.stop === 'function') { ret.stop(); return; }
          const rem = (typeof eventRemoveListener === 'function' ? eventRemoveListener : null) || topWin?.eventRemoveListener;
          if (typeof rem === 'function') rem(evtName, handleHostWorldbookUpdatedEvent);
        } catch {}
      });
      _wbCacheEventBound = true;
      return true;
    }
  } catch {}
  return false;
}

function unbindWorldbookCacheEventSync() {
  while (_wbCacheEventCleanups.length > 0) {
    const fn = _wbCacheEventCleanups.pop();
    try { fn(); } catch {}
  }
  _wbCacheEventBound = false;
}

function invalidateWorldbookCache(bookName = '', opts = {}) {
  _bumpWbCacheEpoch(bookName);
  if (!opts || !opts.keepNames) {
    _wbNamesCache = null;
    _wbNamesCacheTs = 0;
  }
  if (bookName) {
    const clean = sanitizeBookName(bookName);
    _wbDataCache.delete(String(bookName).trim());
    if (clean) _wbDataCache.delete(clean);
    if (clean === GLOBAL_TAOPI_BOOK) invalidateGlobalTaopiSyncCache();
  } else {
    _wbDataCache.clear();
    invalidateGlobalTaopiSyncCache();
  }
}

async function listWorldbookNames(force = false) {
  const now = Date.now();
  if (!force && Array.isArray(_wbNamesCache) && (now - _wbNamesCacheTs) < WB_CACHE_TTL_MS) {
    return _wbNamesCache.slice();
  }
  if (!force && _wbNamesInFlight) return (await _wbNamesInFlight).slice();
  _wbNamesInFlight = (async () => {
    const res = await _listWorldbookNamesUncached();
    const arr = Array.isArray(res) ? res.slice() : [];
    _wbNamesCache = arr;
    _wbNamesCacheTs = Date.now();
    return arr;
  })();
  try {
    return (await _wbNamesInFlight).slice();
  } finally {
    _wbNamesInFlight = null;
  }
}

async function _listWorldbookNamesUncached() {
  try {
    const mod = await getWorldInfoModule();
    if (mod && Array.isArray(mod.world_names)) {
      return [...mod.world_names];
    }
  } catch {}
  try {
    const fn = getHelperFn('getWorldbookNames');
    if (fn) {
      const arr = fn();
      if (Array.isArray(arr) && arr.length > 0) return arr;
    }
  } catch {}
  try {
    const res = await (getTopWin().fetch || fetch)('/api/settings/get', {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify({}),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.world_names)) return data.world_names;
    }
  } catch {}
  return [];
}

async function getActiveSelectedWorldbooks() {
  try {
    const mod = await getWorldInfoModule();
    if (mod && Array.isArray(mod.selected_world_info)) {
      return [...mod.selected_world_info];
    }
  } catch {}
  const ctx = getSTContext();
  if (Array.isArray(ctx?.worldInfo?.selected_world_info)) {
    return [...ctx.worldInfo.selected_world_info];
  }
  return [];
}

function normalizeHelperEntry(e, idx) {
  const uid = Number.isInteger(Number(e?.uid)) ? Number(e.uid) : idx;
  const keys = Array.isArray(e?.strategy?.keys)
    ? e.strategy.keys
    : (Array.isArray(e?.key) ? e.key : []);
  const sec = Array.isArray(e?.strategy?.keys_secondary?.keys)
    ? e.strategy.keys_secondary.keys
    : (Array.isArray(e?.keysecondary) ? e.keysecondary : []);
  const isConst = e?.strategy?.type === 'constant' || Boolean(e?.constant);
  const disable = typeof e?.enabled === 'boolean' ? !e.enabled : Boolean(e?.disable);
  const posType = typeof e?.position?.type === 'string' ? e.position.type : '';
  const normPos = Number.isFinite(Number(e?.position))
    ? Number(e.position)
    : (posType === 'before_character_definition' ? 0 : 1);
  const helperMeta = (e && typeof e === 'object' && (e.strategy || (e.position && typeof e.position === 'object') || e.probability !== undefined || e.recursion || e.effect))
    ? {
        origPosNum: normPos,
        strategyLogic: e?.strategy?.keys_secondary?.logic,
        scanDepth: e?.strategy?.scan_depth,
        position: e?.position && typeof e.position === 'object' ? { ...e.position } : null,
        probability: e?.probability,
        recursion: e?.recursion && typeof e.recursion === 'object' ? { ...e.recursion } : null,
        effect: e?.effect && typeof e.effect === 'object' ? { ...e.effect } : null,
      }
    : (e?._helperMeta || null);
  return {
    uid,
    comment: String(e?.name || e?.comment || `条目_${uid}`),
    key: keys.map(String),
    keysecondary: sec.map(String),
    content: String(e?.content || ''),
    constant: isConst,
    selective: !isConst,
    disable,
    order: Number(e?.position?.order ?? e?.order ?? 100),
    position: normPos,
    displayIndex: (e?.displayIndex !== null && e?.displayIndex !== undefined && e?.displayIndex !== '' && Number.isFinite(Number(e.displayIndex)))
      ? Number(e.displayIndex)
      : idx,
    ...(helperMeta ? { _helperMeta: helperMeta } : {}),
  };
}

function sortEntriesInHostOrder(entriesObj) {
  const toValidNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  return Object.values(entriesObj || {})
    .filter(Boolean)
    .sort((a, b) => {
      const da = toValidNum(a.displayIndex);
      const db = toValidNum(b.displayIndex);
      if (da !== null && db !== null && da !== db) return da - db;
      if (da !== null && db === null) return -1;
      if (da === null && db !== null) return 1;
      const oa = toValidNum(a.order) ?? 100;
      const ob = toValidNum(b.order) ?? 100;
      if (oa !== ob) return oa - ob;
      return Number(a.uid) - Number(b.uid);
    });
}

function parseStrictFiniteNumber(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const NATIVE_POS_TO_HELPER_TYPE = {
  0: 'before_character_definition',
  1: 'after_character_definition',
  2: 'before_author_note',
  3: 'after_author_note',
  4: 'at_depth',
  5: 'before_example_messages',
  6: 'after_example_messages',
};
const NATIVE_ROLE_TO_HELPER = { 0: 'system', 1: 'user', 2: 'assistant' };
const NATIVE_LOGIC_TO_HELPER = { 0: 'and_any', 1: 'not_all', 2: 'not_any', 3: 'and_all' };

function toHelperEntries(entriesMap) {
  return sortEntriesInHostOrder(entriesMap).map((e) => {
    const meta = e?._helperMeta && typeof e._helperMeta === 'object' ? e._helperMeta : null;
    const rawPos = parseStrictFiniteNumber(e.position);
    const posUnchanged = Boolean(meta?.position?.type) && rawPos !== null && rawPos === Number(meta.origPosNum);
    const posType = posUnchanged
      ? meta.position.type
      : (NATIVE_POS_TO_HELPER_TYPE[rawPos] || (rawPos === 0 ? 'before_character_definition' : 'after_character_definition'));
    const nativeRole = typeof e.role === 'string' && e.role.trim()
      ? e.role.trim()
      : (NATIVE_ROLE_TO_HELPER[parseStrictFiniteNumber(e.role)] || 'system');
    const nativeDepth = parseStrictFiniteNumber(e.depth);
    const nativeOrder = parseStrictFiniteNumber(e.order);
    const nativeProb = parseStrictFiniteNumber(e.probability);
    const nativeScanDepth = parseStrictFiniteNumber(e.scanDepth);
    const nativeLogic = NATIVE_LOGIC_TO_HELPER[parseStrictFiniteNumber(e.selectiveLogic)] || 'and_any';
    const nativeSticky = parseStrictFiniteNumber(e.sticky);
    const nativeCooldown = parseStrictFiniteNumber(e.cooldown);
    const nativeDelay = parseStrictFiniteNumber(e.delay);
    const posObj = {
      ...(meta?.position && typeof meta.position === 'object' ? meta.position : {}),
      type: posType,
      role: meta?.position?.role ?? nativeRole,
      depth: meta?.position?.depth ?? (nativeDepth !== null ? nativeDepth : 4),
      order: nativeOrder !== null ? nativeOrder : 100,
    };
    const nativeRecursion = {
      prevent_incoming: e.excludeRecursion !== undefined ? Boolean(e.excludeRecursion) : true,
      prevent_outgoing: e.preventRecursion !== undefined ? Boolean(e.preventRecursion) : true,
      delay_until: e.delayUntilRecursion === true || (typeof e.delayUntilRecursion === 'number' && e.delayUntilRecursion > 0)
        ? e.delayUntilRecursion
        : null,
    };
    const nativeEffect = {
      sticky: nativeSticky !== null && nativeSticky > 0 ? nativeSticky : null,
      cooldown: nativeCooldown !== null && nativeCooldown > 0 ? nativeCooldown : null,
      delay: nativeDelay !== null && nativeDelay > 0 ? nativeDelay : null,
    };
    return {
      uid: Number(e.uid) || 0,
      name: String(e.comment || ''),
      enabled: !e.disable,
      strategy: {
        type: e.constant ? 'constant' : 'selective',
        keys: Array.isArray(e.key) ? e.key : [],
        keys_secondary: {
          logic: meta?.strategyLogic ?? nativeLogic,
          keys: Array.isArray(e.keysecondary) ? e.keysecondary : [],
        },
        scan_depth: meta?.scanDepth ?? (nativeScanDepth !== null ? nativeScanDepth : 'same_as_global'),
      },
      position: posObj,
      content: String(e.content || ''),
      probability: meta?.probability !== undefined ? meta.probability : (nativeProb !== null ? nativeProb : 100),
      recursion: meta?.recursion ? { ...meta.recursion } : nativeRecursion,
      effect: meta?.effect ? { ...meta.effect } : nativeEffect,
    };
  });
}

function normalizeBookObject(raw) {
  if (!raw || typeof raw !== 'object') return { entries: {} };
  if (Array.isArray(raw)) {
    const map = {};
    raw.forEach((e, idx) => {
      const norm = normalizeHelperEntry(e, idx);
      norm.displayIndex = Number.isFinite(Number(e?.displayIndex)) ? Number(e.displayIndex) : idx;
      map[String(norm.uid)] = norm;
    });
    return { entries: map };
  }
  if (raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)) {
    return { ...raw, entries: { ...raw.entries } };
  }
  if (Array.isArray(raw.entries)) {
    const map = {};
    raw.entries.forEach((e, idx) => {
      const norm = normalizeHelperEntry(e, idx);
      norm.displayIndex = Number.isFinite(Number(e?.displayIndex)) ? Number(e.displayIndex) : idx;
      map[String(norm.uid)] = norm;
    });
    return { ...raw, entries: map };
  }
  return { entries: {} };
}

async function loadWorldbookData(bookName, force = false) {
  const name = String(bookName || '').trim();
  if (!name) return { entries: {} };
  const now = Date.now();
  if (!force && _wbDataCache.has(name)) {
    const cached = _wbDataCache.get(name);
    if (cached && (now - cached.ts) < WB_DATA_CACHE_TTL_MS) {
      return _cloneCachedBookData(cached.data);
    }
    _wbDataCache.delete(name);
  }
  const startEpoch = _getWbCacheEpoch(name);
  if (!force && _wbDataInFlight.has(name)) {
    const inflight = _wbDataInFlight.get(name);
    if (inflight && inflight.epoch === startEpoch) {
      return _cloneCachedBookData(await inflight.promise);
    }
  }
  const p = _loadWorldbookDataUncached(name).then((loaded) => {
    const norm = loaded && typeof loaded === 'object' ? loaded : { entries: {} };
    if (_getWbCacheEpoch(name) !== startEpoch) {
      const clean = sanitizeBookName(name);
      const cached = _wbDataCache.get(name) || (clean ? _wbDataCache.get(clean) : null);
      if (cached && (Date.now() - cached.ts) < WB_DATA_CACHE_TTL_MS) return _cloneCachedBookData(cached.data);
      return norm;
    }
    _cacheWorldbookData(name, norm);
    return norm;
  });
  const holder = { epoch: startEpoch, promise: p };
  p.finally(() => {
    if (_wbDataInFlight.get(name) === holder) _wbDataInFlight.delete(name);
  }).catch(() => {});
  _wbDataInFlight.set(name, holder);
  return _cloneCachedBookData(await p);
}

async function _loadWorldbookDataUncached(name) {

  try {
    const mod = await getWorldInfoModule();
    if (mod && typeof mod.loadWorldInfo === 'function') {
      const data = await mod.loadWorldInfo(name);
      if (data && typeof data === 'object') {
        const norm = normalizeBookObject(data);
        if (Object.keys(norm.entries).length > 0) return norm;
      }
    }
  } catch {}

  try {
    const fn = getHelperFn('getWorldbook');
    if (fn) {
      const arr = await fn(name);
      if (Array.isArray(arr)) return normalizeBookObject(arr);
    }
  } catch {}

  try {
    const res = await (getTopWin().fetch || fetch)('/api/worldinfo/get', {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      const data = await res.json();
      return normalizeBookObject(data);
    }
  } catch {}

  return { entries: {} };
}

async function saveWorldbookData(bookName, dataObj, isCreateNew = false) {
  invalidateWorldbookCache(bookName, { keepNames: !isCreateNew });
  const name = sanitizeBookName(bookName);
  if (!name) throw new Error('目标世界书名称为空');
  const payload = normalizeBookObject(dataObj);

  const finishWrite = (hostManaged, editorHandledByHost = false) => {
    _lastWorldbookWriteHostManaged = Boolean(hostManaged);
    _lastWorldbookWriteEditorHandledByHost = Boolean(editorHandledByHost);
    const meta = { hostManaged: Boolean(hostManaged), editorHandledByHost: Boolean(editorHandledByHost) };
    const rawKey = String(bookName || name || '').trim();
    const cleanKey = sanitizeBookName(name);
    if (rawKey) _wbWriteMetaByBook.set(rawKey, meta);
    if (cleanKey) _wbWriteMetaByBook.set(cleanKey, meta);
    _cacheWorldbookData(name, payload);
    _recordLocalWorldbookWrite(name);
    return true;
  };

  // 1) 原生扩展模式（world-info.js 可用）
  try {
    const mod = await getWorldInfoModule();
    if (mod && typeof mod.saveWorldInfo === 'function') {
      if (isCreateNew && typeof mod.createNewWorldInfo === 'function') {
        await mod.createNewWorldInfo(name, { interactive: false });
      }
      // 交给宿主默认的 debounced 写盘：与酒馆本体编辑条目一致，点击保存立即返回、不在手势回调里
      // 同步 JSON 序列化 + 等待 /api/worldinfo/edit + 等待 WORLDINFO_UPDATED 事件链，避免大世界书保存卡死/崩溃。
      await mod.saveWorldInfo(name, payload, false);
      // 仅新建世界书需要刷新列表；已有书目改写不触发 /api/settings/get 全量设置拉取
      if (isCreateNew && typeof mod.updateWorldInfoList === 'function') {
        try { await mod.updateWorldInfoList(); } catch (err) { storageWarning('saveWorldbookData', err); }
      }
      return finishWrite(true, false);
    }
  } catch (err) { storageWarning('saveWorldbookData', err); }

  // 2) 酒馆助手脚本模式（TT 安卓 / 标准酒馆最稳定，直接同步刷新世界书列表）
  const helperEntries = toHelperEntries(payload.entries);
  if (isCreateNew) {
    const createFn = getHelperFn('createWorldbook');
    if (createFn) {
      try {
        await createFn(name, helperEntries);
        return finishWrite(true, true);
      } catch (e) {
        const names = await listWorldbookNames();
        if (names.includes(name)) return finishWrite(true, true);
        // 失败则继续走下面兜底
      }
    }
  }
  const replaceFn = getHelperFn('createOrReplaceWorldbook');
  if (replaceFn) {
    // render 交给宿主默认的 debounced 重载（编辑器打开该书时宿主自己刷新，避免强制 reload 隐藏/无关书目）
    await replaceFn(name, helperEntries, { render: 'debounced' });
    return finishWrite(true, true);
  }

  // 3) 标准酒馆 REST 接口兜底（序列化写盘前剥离内部 _helperMeta）
  const cleanRestPayload = payload && typeof payload === 'object'
    ? {
        ...payload,
        entries: payload.entries && typeof payload.entries === 'object'
          ? Object.fromEntries(
              Object.entries(payload.entries).map(([k, v]) => {
                if (!v || typeof v !== 'object') return [k, v];
                const { _helperMeta, ...restEntry } = v;
                return [k, restEntry];
              }),
            )
          : {},
      }
    : payload;
  const res = await (getTopWin().fetch || fetch)('/api/worldinfo/edit', {
    method: 'POST',
    headers: getRequestHeaders(),
    body: JSON.stringify({ name, data: cleanRestPayload }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`保存世界书《${name}》失败 (HTTP ${res.status})${txt ? `：${txt.slice(0, 120)}` : ''}`);
  }
  return finishWrite(false);
}

function buildStandardEntry(uid, op, stdRules = {}) {
  const keys = Array.isArray(op.key)
    ? op.key.map((k) => String(k || '').trim()).filter(Boolean)
    : String(op.key || '').split(/[,，\n]+/).map((k) => k.trim()).filter(Boolean);
  const sec = Array.isArray(op.keysecondary)
    ? op.keysecondary.map((k) => String(k || '').trim()).filter(Boolean)
    : [];

  const isUserEntry = isTaopiUserEntry(op);
  const forceGreen = (stdRules.enforceGreenLight !== false) && !(isUserEntry && (op.constant !== undefined || op.selective !== undefined));
  const defaultConst = stdRules.defaultLight === 'blue';
  const constant = forceGreen ? false : (op.constant !== undefined ? Boolean(op.constant) : defaultConst);
  const selective = forceGreen ? true : (op.selective !== undefined ? Boolean(op.selective) : !constant);
  const opPos = parseStrictFiniteNumber(op.position);
  const defPos = parseStrictFiniteNumber(stdRules.defaultPosition);
  const position = opPos !== null ? opPos : (defPos !== null ? defPos : 1);
  const opOrd = parseStrictFiniteNumber(op.order);
  const defOrd = parseStrictFiniteNumber(stdRules.defaultOrder);
  const order = opOrd !== null ? opOrd : (isUserEntry ? 1999 : (defOrd !== null ? defOrd : 100));

  return {
    uid,
    key: keys.length > 0 ? keys : [String(op.comment || `条目_${uid}`)],
    keysecondary: sec,
    comment: String(op.comment || keys[0] || `条目_${uid}`).trim(),
    content: String(op.content || ''),
    constant,
    vectorized: false,
    selective,
    selectiveLogic: 0,
    addMemo: true,
    order,
    position,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: true,
    preventRecursion: true,
    delayUntilRecursion: false,
    probability: 100,
    useProbability: true,
    depth: 4,
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    role: null,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    triggers: [],
    displayIndex: uid,
  };
}

function wbPlacementText_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function wbPlacementShingles_(s) {
  const t = wbPlacementText_(s).replace(/\s+/g, '');
  const out = new Set();
  if (t.length < 2) { if (t) out.add(t); return out; }
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}
function wbAutoPlaceSkip_(bookName, entries, op) {
  const clean = String(bookName || '').trim();
  if (!clean) return true;
  if (clean === GLOBAL_TAOPI_BOOK || (Array.isArray(LEGACY_GLOBAL_TAOPI_BOOKS) && LEGACY_GLOBAL_TAOPI_BOOKS.includes(clean))) return true;
  if (/(?:_套皮|套皮资料库|套皮库)$/i.test(clean)) return true;
  if (op && isTaopiUserEntry(op)) return true;
  return isTaopiWorldbook(clean, { entries: entries || {} });
}
function findSimilarWorldbookAnchor_(op, entriesMap) {
  const entries = entriesMap && typeof entriesMap === 'object' ? Object.values(entriesMap) : [];
  const srcTitle = wbPlacementText_(op?.comment || op?.name || '');
  const srcKeyList = Array.isArray(op?.key)
    ? op.key.map((k) => wbPlacementText_(k)).filter(Boolean)
    : String(op?.key || '').split(/[,，\n]+/).map((k) => wbPlacementText_(k)).filter(Boolean);
  const srcContent = String(op?.content || '').slice(0, 600);
  if (!srcTitle && srcKeyList.length === 0 && !srcContent) return null;
  const srcTitleSet = wbPlacementShingles_(srcTitle);
  const srcAllSet = wbPlacementShingles_(`${srcTitle} ${srcKeyList.join(' ')} ${srcContent}`);
  let best = null;
  let bestScore = 0;
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const cTitleRaw = String(e.comment || e.name || '').trim();
    if (!cTitleRaw && !String(e.content || '').trim()) continue;
    if (wbIsPlacementExcludedEntry_(e)) continue;
    const cTitle = wbPlacementText_(cTitleRaw);
    const cKeys = Array.isArray(e.key) ? e.key.map((k) => wbPlacementText_(k)).filter(Boolean) : [];
    let score = 0;
    if (srcTitle && cTitle) {
      if (srcTitle === cTitle) score += 12;
      else if (srcTitle.length >= 2 && cTitle.length >= 2 && (srcTitle.includes(cTitle) || cTitle.includes(srcTitle))) score += 7;
    }
    const cTitleSet = wbPlacementShingles_(cTitle);
    let tInter = 0;
    for (const x of srcTitleSet) if (cTitleSet.has(x)) tInter++;
    score += tInter * 2;
    let keyHits = 0;
    for (const sk of srcKeyList) {
      if (cKeys.some((ck) => ck === sk)) keyHits += 2;
      else if (sk.length >= 2 && cKeys.some((ck) => ck.includes(sk) || sk.includes(ck))) keyHits += 1;
    }
    score += Math.min(keyHits, 4);
    const cAllSet = wbPlacementShingles_(`${cTitle} ${cKeys.join(' ')} ${String(e.content || '').slice(0, 600)}`);
    let aInter = 0;
    for (const x of srcAllSet) if (cAllSet.has(x)) aInter++;
    score += Math.min(aInter * 0.15, 2.5);
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return bestScore >= 3.5 ? best : null;
}

function wbIsPlacementExcludedEntry_(entry) {
  if (!entry || typeof entry !== 'object') return true;
  const title = String(entry.comment || entry.name || '').trim();
  if (/^元信息[_：:]/.test(title)) return true;
  try {
    if (typeof isPluginDataLoreEntry === 'function' && isPluginDataLoreEntry(entry)) return true;
  } catch {}
  // 数据库/插件条目补充兜底识别（只匹配明确的数据区标题，避免误伤普通角色名）
  if (/^(?:\[?\s*(?:TavernDB|ACU|MVU|DB|Database)(?:[\s_\-\]】）):：]|$)|数据库(?:条目|表|区块|配置|记录|[\s_\-：:]))/i.test(title)) return true;
  return false;
}

function wbResolvePlacementAnchorUid_(entriesMap, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const key = String(raw).trim();
  if (entriesMap && entriesMap[key] && typeof entriesMap[key] === 'object') return entriesMap[key];
  for (const e of Object.values(entriesMap || {})) {
    if (e && typeof e === 'object' && String(e.uid) === key) return e;
  }
  return null;
}

function wbResolveExplicitPlacementAnchor_(op, entriesMap) {
  if (!op || !entriesMap || typeof entriesMap !== 'object') return null;
  const afterRaw = op.afterUid !== undefined ? op.afterUid : (op.after_uid !== undefined ? op.after_uid : op.afterEntryUid);
  const after = wbResolvePlacementAnchorUid_(entriesMap, afterRaw);
  if (after) return { anchor: after, insertMode: 'after', source: 'explicit', fallback: false };
  const beforeRaw = op.beforeUid !== undefined ? op.beforeUid : (op.before_uid !== undefined ? op.before_uid : op.beforeEntryUid);
  const before = wbResolvePlacementAnchorUid_(entriesMap, beforeRaw);
  if (before) return { anchor: before, insertMode: 'before', source: 'explicit', fallback: false };
  const anchorRaw = op.anchorUid !== undefined ? op.anchorUid : op.anchor_uid;
  const anchor = wbResolvePlacementAnchorUid_(entriesMap, anchorRaw);
  if (anchor) {
    const modeRaw = String(op.insertMode || op.insert_mode || '').toLowerCase();
    return { anchor, insertMode: modeRaw === 'before' ? 'before' : 'after', source: 'explicit', fallback: false };
  }
  return null;
}

function wbFindFallbackPlacementAnchor_(entriesMap) {
  const sorted = sortEntriesInHostOrder(entriesMap);
  if (!sorted.length) return null;
  // 找尾部连续的数据库/插件/元信息区块；普通新增条目只能插在它前面，不再追加到数据库块后面。
  let tailStart = sorted.length;
  while (tailStart > 0 && wbIsPlacementExcludedEntry_(sorted[tailStart - 1])) tailStart--;
  let normal = sorted.slice(0, tailStart).filter((e) => !wbIsPlacementExcludedEntry_(e));
  if (normal.length === 0) normal = sorted.filter((e) => !wbIsPlacementExcludedEntry_(e));
  if (normal.length > 0) return { anchor: normal[normal.length - 1], insertMode: 'after', source: 'fallback', fallback: true };
  // 整本书都是数据库/元信息条目：放在最前面。
  return { anchor: sorted[0], insertMode: 'before', source: 'fallback', fallback: true };
}

function computeWorldbookCreatePlacement_(op, entriesMap, bookName = '') {
  if (!op || !entriesMap || typeof entriesMap !== 'object') return null;
  if (parseStrictFiniteNumber(op.displayIndex) !== null) return null;
  if (bookName && wbAutoPlaceSkip_(bookName, entriesMap, op)) return null;
  const explicit = wbResolveExplicitPlacementAnchor_(op, entriesMap);
  if (explicit && !wbIsPlacementExcludedEntry_(explicit.anchor)) return explicit;
  const hint = op._autoPlacement;
  if (hint && hint.anchorUid !== undefined && hint.anchorUid !== null) {
    const ha = wbResolvePlacementAnchorUid_(entriesMap, hint.anchorUid);
    if (ha && !wbIsPlacementExcludedEntry_(ha)) {
      return {
        anchor: ha,
        insertMode: hint.insertMode === 'before' ? 'before' : 'after',
        source: hint.source || 'validator_hint',
        fallback: Boolean(hint.fallback),
      };
    }
  }
  const sim = findSimilarWorldbookAnchor_(op, entriesMap);
  if (sim && !wbIsPlacementExcludedEntry_(sim)) {
    return { anchor: sim, insertMode: 'after', source: 'similar', fallback: false };
  }
  return wbFindFallbackPlacementAnchor_(entriesMap);
}

function wbApplyNewEntryPlacement_(built, op, entriesMap, bookName, explicitDisplay) {
  if (explicitDisplay !== null) {
    built.displayIndex = explicitDisplay;
    return true;
  }
  const plan = computeWorldbookCreatePlacement_(op, entriesMap, bookName);
  if (!plan || !plan.anchor) return false;
  if (!plan.fallback) {
    if (parseStrictFiniteNumber(op.order) === null && parseStrictFiniteNumber(plan.anchor.order) !== null) {
      built.order = parseStrictFiniteNumber(plan.anchor.order);
    }
    if (parseStrictFiniteNumber(op.position) === null && parseStrictFiniteNumber(plan.anchor.position) !== null) {
      built.position = parseStrictFiniteNumber(plan.anchor.position);
    }
  }
  const anchorDisplay = parseStrictFiniteNumber(plan.anchor.displayIndex);
  if (anchorDisplay !== null) {
    built.displayIndex = plan.insertMode === 'before' ? anchorDisplay - 0.5 : anchorDisplay + 0.5;
    return true;
  }
  return false;
}

function getNextUid(entriesMap) {
  const nums = Object.keys(entriesMap || {})
    .map((k) => Number(k))
    .filter((n) => Number.isInteger(n) && n >= 0);
  return nums.length > 0 ? Math.max(...nums) + 1 : 0;
}

function buildInitialTaopiWorldbookData() {
  const entries = {};
  entries['0'] = {
    ...buildStandardEntry(0, {
      comment: '元信息_同人套皮资料库',
      key: ['__trtp_meta_do_not_enable__'],
      content: '本世界书由「幕后工坊」扩展自动创建，此条目默认禁用。',
    }, { enforceGreenLight: false }),
    disable: true,
  };
  entries['0'].displayIndex = 0;
  entries['1'] = {
    ...buildStandardEntry(1, {
      comment: '套皮角色库_开始标签',
      key: ['__trtp_skin_library_open__'],
      content: '<套皮角色库>',
      constant: true,
      selective: false,
      order: 1998,
      position: 1,
    }, { enforceGreenLight: false }),
    constant: true,
    selective: false,
    order: 1998,
    displayIndex: 1,
    disable: false,
  };
  entries['2'] = {
    ...buildStandardEntry(2, {
      comment: '套皮角色库_结束标签',
      key: ['__trtp_skin_library_close__'],
      content: '</套皮角色库>',
      constant: true,
      selective: false,
      order: 2001,
      position: 1,
    }, { enforceGreenLight: false }),
    constant: true,
    selective: false,
    order: 2001,
    displayIndex: 2,
    disable: false,
  };
  return { entries };
}

function buildInitialBlankWorldbookData() {
  const entries = {};
  entries['0'] = {
    ...buildStandardEntry(0, {
      comment: '元信息_世界书说明',
      key: ['__mkw_blank_meta_do_not_enable__'],
      content: '本世界书由「幕后工坊」新建，此元信息条目默认禁用，不影响正文注入。',
    }, { enforceGreenLight: false }),
    disable: true,
    constant: false,
  };
  entries['0'].displayIndex = 0;
  return { entries };
}

async function ensureWorldbookExists(bookName, isTaopi = false) {
  const clean = sanitizeBookName(bookName);
  if (!clean) throw new Error('目标世界书名称为空');
  const existing = await listWorldbookNames();
  if (existing.includes(clean)) {
    return { name: clean, created: false };
  }
  const useTaopiTemplate = Boolean(isTaopi) || isTaopiWorldbook(clean, null);
  const initData = useTaopiTemplate ? buildInitialTaopiWorldbookData() : buildInitialBlankWorldbookData();
  await saveWorldbookData(clean, initData, true);
  const createWriteMeta = getLastWorldbookWriteMeta(clean);
  await refreshHostWorldbookUI([clean], false, {
    skipWorldInfoList: false,
    skipEditorReload: createWriteMeta.editorHandledByHost,
    skipEventEmit: false,
  });
  await autoEnableWorldbookInHost(clean);
  return { name: clean, created: true, isTaopi: useTaopiTemplate };
}

async function applyOperationsWithSnapshot(selectedOps, stdRules = {}, summary = '', jointTx = null) {
  if (!Array.isArray(selectedOps) || selectedOps.length === 0) {
    throw new Error('没有可应用的改动');
  }

  const byBook = new Map();
  for (const op of selectedOps) {
    const bName = sanitizeBookName(op.book);
    if (!bName) continue;
    if (!byBook.has(bName)) byBook.set(bName, []);
    byBook.get(bName).push(op);
  }

  const existingBooks = await listWorldbookNames();
  const snapshotBooks = {};
  const bookStates = new Map();

  for (const bName of byBook.keys()) {
    const existed = existingBooks.includes(bName);
    const data = existed ? await loadWorldbookData(bName) : { entries: {} };
    const _origEntriesShallow = {};
    for (const [_uid, _ent] of Object.entries(data?.entries || {})) {
      _origEntriesShallow[_uid] = _ent && typeof _ent === 'object'
        ? { ..._ent, key: Array.isArray(_ent.key) ? _ent.key.slice() : _ent.key, keysecondary: Array.isArray(_ent.keysecondary) ? _ent.keysecondary.slice() : _ent.keysecondary }
        : _ent;
    }
    snapshotBooks[bName] = {
      existed,
      data: { entries: _origEntriesShallow },
    };
    bookStates.set(bName, { existed, data });
  }

  const stats = { createdBooks: [], created: 0, updated: 0, patched: 0, deleted: 0, patchMisses: [] };

  for (const [bName, ops] of byBook.entries()) {
    const st = bookStates.get(bName);
    if (!st.existed) {
      stats.createdBooks.push(bName);
      if (Object.keys(st.data.entries).length === 0 && isTaopiWorldbook(bName, null)) {
        st.data = buildInitialTaopiWorldbookData();
      }
    }

    const entries = st.data.entries;
    let needDisplayReindex = false;
    for (const op of ops) {
      if (bName === GLOBAL_TAOPI_BOOK && op && op.action !== 'delete' && isTaopiUserEntry(op)) {
        op.comment = String(op.comment || 'user_主角').replace(/^\[[^\]]+\]\s*/, '').trim() || 'user_主角';
      }
      const action = String(op.action || 'create').toLowerCase();
      if (action === 'create') {
        const uid = getNextUid(entries);
        const explicitDisplay = parseStrictFiniteNumber(op.displayIndex);
        const built = buildStandardEntry(uid, op, stdRules);
        if (typeof wbApplyNewEntryPlacement_ === 'function' && wbApplyNewEntryPlacement_(built, op, entries, bName, explicitDisplay)) {
          needDisplayReindex = true;
        }
        entries[String(uid)] = built;
        stats.created++;
      } else if (action === 'update') {
        const targetUid = resolveTargetUid(entries, op);
        if (targetUid === null) {
          const uid = getNextUid(entries);
          const explicitDisplay = parseStrictFiniteNumber(op.displayIndex);
          const built = buildStandardEntry(uid, op, stdRules);
          if (typeof wbApplyNewEntryPlacement_ === 'function' && wbApplyNewEntryPlacement_(built, op, entries, bName, explicitDisplay)) {
            needDisplayReindex = true;
          }
          entries[String(uid)] = built;
          stats.created++;
        } else {
          const old = entries[String(targetUid)];
          const explicitDisplay = parseStrictFiniteNumber(op.displayIndex);
          entries[String(targetUid)] = {
            ...old,
            comment: op.comment ? String(op.comment).trim() : old.comment,
            key: Array.isArray(op.key) && op.key.length > 0 ? op.key : old.key,
            keysecondary: Array.isArray(op.keysecondary) ? op.keysecondary : old.keysecondary,
            content: typeof op.content === 'string' ? op.content : old.content,
            ...(op.constant !== undefined ? { constant: Boolean(op.constant) } : {}),
            ...(op.selective !== undefined ? { selective: Boolean(op.selective) } : (op.constant !== undefined ? { selective: !Boolean(op.constant) } : {})),
            ...(parseStrictFiniteNumber(op.order) !== null ? { order: parseStrictFiniteNumber(op.order) } : {}),
            ...(parseStrictFiniteNumber(op.position) !== null ? { position: parseStrictFiniteNumber(op.position) } : {}),
            ...(op.disable !== undefined ? { disable: Boolean(op.disable) } : {}),
            ...(explicitDisplay !== null ? { displayIndex: explicitDisplay } : {}),
          };
          if (explicitDisplay !== null) needDisplayReindex = true;
          stats.updated++;
        }
      } else if (action === 'patch') {
        const targetUid = resolveTargetUid(entries, op);
        if (targetUid !== null && entries[String(targetUid)]) {
          let text = String(entries[String(targetUid)].content || '');
          let hit = 0;
          for (const p of (Array.isArray(op.patches) ? op.patches : [])) {
            const resP = applySingleWorldbookPatch(text, p);
            if (resP.hit) {
              text = resP.text;
              hit++;
            } else {
              const findPreview = String(p?.find || '').replace(/\s+/g, ' ').trim().slice(0, 28);
              stats.patchMisses.push(`${bName}#${targetUid}: ${resP.missReason || `未找到片段「${findPreview || '(空)'}」`}`);
            }
          }
          if (hit > 0) {
            entries[String(targetUid)] = { ...entries[String(targetUid)], content: text };
            stats.patched++;
          }
        } else {
          stats.patchMisses.push(`${bName}: 未找到待补丁条目「${op.comment || op.uid}」`);
        }
      } else if (action === 'toggle') {
        const targetUid = resolveTargetUid(entries, op);
        if (targetUid !== null && entries[String(targetUid)]) {
          const cur = entries[String(targetUid)];
          cur.disable = op.disable !== undefined ? Boolean(op.disable) : (op.enabled !== undefined ? !Boolean(op.enabled) : !Boolean(cur.disable));
          stats.updated++;
        } else {
          stats.patchMisses.push(`${bName}: 未找到待启停条目「${op.comment || op.uid}」`);
        }
      } else if (action === 'delete') {
        stats.patchMisses.push(`${bName}: 已禁止删除世界书条目，请到酒馆原生界面手动删除`);
      }
    }
    if (needDisplayReindex) {
      const numericEntries = Object.values(entries).filter((e) => e && Number.isFinite(Number(e.displayIndex)));
      numericEntries.sort((a, b) => (Number(a.displayIndex) - Number(b.displayIndex)) || (Number(a.uid || 0) - Number(b.uid || 0)));
      numericEntries.forEach((e, i) => { e.displayIndex = i; });
    }
  }

  const opsChangedCount = stats.created + stats.updated + stats.patched + stats.deleted;
  if (opsChangedCount > 0) {
    for (const [bName, bState] of bookStates.entries()) {
      if (isTaopiWorldbook(bName, bState.data)) {
        normalizeTaopiBookLayout(bState.data, sanitizeBookName(bName) === GLOBAL_TAOPI_BOOK);
      }
    }
  }

  const deltas = {};
  for (const [bName, st] of bookStates.entries()) {
    const origEntries = snapshotBooks[bName]?.data?.entries || {};
    const newEntries = st.data?.entries || {};
    const modified = {};
    const createdUids = [];
    const _arrEq = (a, b) => {
      if (a === b) return true;
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    };
    const _entryFastEq = (a, b) => Boolean(
      a && b
      && a.content === b.content
      && a.comment === b.comment
      && a.order === b.order
      && a.position === b.position
      && a.disable === b.disable
      && a.constant === b.constant
      && a.selective === b.selective
      && a.displayIndex === b.displayIndex
      && a.depth === b.depth
      && a.role === b.role
      && a.probability === b.probability
      && _arrEq(a.key, b.key)
      && _arrEq(a.keysecondary, b.keysecondary)
    );
    for (const [uid, origEntry] of Object.entries(origEntries)) {
      const curEntry = newEntries[uid];
      if (!curEntry || (!_entryFastEq(origEntry, curEntry) && JSON.stringify(origEntry) !== JSON.stringify(curEntry))) {
        modified[uid] = JSON.parse(JSON.stringify(origEntry));
      }
    }
    for (const uid of Object.keys(newEntries)) {
      if (origEntries[uid] === undefined) {
        createdUids.push(uid);
      }
    }
    deltas[bName] = { existed: Boolean(snapshotBooks[bName]?.existed), modified, createdUids };
  }

  const hasAnyDelta = stats.createdBooks.length > 0 || Object.values(deltas).some(
    (d) => d && (Object.keys(d.modified || {}).length > 0 || (d.createdUids || []).length > 0)
  );
  const snapId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const snapshot = {
    id: snapId,
    cardKey: getSnapshotCardKey(),
    createdAt: Date.now(),
    summary: summary || `涉及 ${byBook.size} 本世界书（+${stats.created} / 改${stats.updated + stats.patched} / 删${stats.deleted}）`,
    deltas,
  };
  if (!hasAnyDelta) {
    return { snapId: null, snapshot, stats, skipped: true, writtenBooks: {}, writeHostManaged: true };
  }
  await saveRollbackSnapshot(snapshot);

  // 只写入真正发生变化/新建的书目；同一批操作里未命中的书不再整本重写
  const booksToWrite = [];
  for (const [bName, st] of bookStates.entries()) {
    const delta = deltas[bName] || {};
    const existedBefore = Boolean(snapshotBooks[bName]?.existed);
    const isNewBook = !existedBefore || !st.existed;
    const changed = isNewBook
      || Object.keys(delta.modified || {}).length > 0
      || (Array.isArray(delta.createdUids) && delta.createdUids.length > 0);
    if (changed) booksToWrite.push([bName, st]);
  }

  const tx = jointTx || { status: 'writing', startedAt: Date.now(), charName: getCurrentCharInfo()?.name || '' };
  tx.snapshotId = snapshot.id;
  tx.attemptedBooks = [];
  const touched = [];
  const writtenBooks = {};
  let allHostManaged = true;
  let allEditorHandled = true;
  try {
    for (const [bName, st] of booksToWrite) {
      tx.attemptedBooks.push(bName);
      setPendingTx(tx);
      await saveWorldbookData(bName, st.data, !st.existed);
      const writeMeta = getLastWorldbookWriteMeta(bName);
      if (!writeMeta.hostManaged) allHostManaged = false;
      if (!writeMeta.editorHandledByHost) allEditorHandled = false;
      writtenBooks[bName] = sortEntriesInHostOrder(st.data?.entries || {});
      if (sanitizeBookName(bName) === GLOBAL_TAOPI_BOOK) invalidateGlobalTaopiSyncCache();
      touched.push(bName);
    }
  } catch (writeErr) {
    if (touched.length > 0) {
      const partialDeltas = {};
      for (const bName of touched) {
        if (deltas && deltas[bName]) partialDeltas[bName] = deltas[bName];
      }
      try {
        await rollbackSnapshot({ ...snapshot, deltas: partialDeltas });
        if (!jointTx) clearPendingTx();
      } catch (rollbackErr) {
        console.warn('[幕后工坊] 多书写入失败后自动回滚未完成:', rollbackErr);
      }
    }
    throw writeErr;
  }
  await refreshHostWorldbookUI(touched, true, {
    skipWorldInfoList: stats.createdBooks.length === 0,
    skipEditorReload: allEditorHandled,
    skipEventEmit: allHostManaged,
  });
  for (const newBook of stats.createdBooks) {
    await autoEnableWorldbookInHost(newBook);
  }

  if (!jointTx) clearPendingTx();
  return { snapId, snapshot, stats, writtenBooks, writeHostManaged: allHostManaged };
}

async function restoreBooksFromPlainMap(booksDataMap) {
  const restored = [];
  let allHostManaged = true;
  let allEditorHandled = true;
  for (const [bName, data] of Object.entries(booksDataMap || {})) {
    if (data && typeof data === 'object') {
      await saveWorldbookData(bName, data, false);
      const writeMeta = getLastWorldbookWriteMeta(bName);
      if (!writeMeta.hostManaged) allHostManaged = false;
      if (!writeMeta.editorHandledByHost) allEditorHandled = false;
      if (sanitizeBookName(bName) === GLOBAL_TAOPI_BOOK) invalidateGlobalTaopiSyncCache();
      restored.push(bName);
    }
  }
  if (restored.length > 0) {
    await refreshHostWorldbookUI(restored, true, {
      skipWorldInfoList: true,
      skipEditorReload: allEditorHandled,
      skipEventEmit: allHostManaged,
    });
  }
  return restored;
}

async function rollbackSnapshot(snapshot) {
  if (!snapshot || ((!snapshot.deltas || typeof snapshot.deltas !== 'object') && (!snapshot.books || typeof snapshot.books !== 'object'))) {
    throw new Error('快照数据无效，无法回滚');
  }
  const restored = [];
  let allHostManaged = true;
  let allEditorHandled = true;
  if (snapshot.deltas && typeof snapshot.deltas === 'object') {
    for (const [bName, delta] of Object.entries(snapshot.deltas)) {
      if (!delta) continue;
      const curData = await loadWorldbookData(bName, true);
      const oldEntries = JSON.stringify(curData.entries || {});
      curData.entries = curData.entries && typeof curData.entries === 'object' ? curData.entries : {};
      for (const uid of (delta.createdUids || [])) {
        delete curData.entries[String(uid)];
      }
      for (const [uid, origEntry] of Object.entries(delta.modified || {})) {
        curData.entries[String(uid)] = JSON.parse(JSON.stringify(origEntry));
      }
      if (JSON.stringify(curData.entries) === oldEntries) continue;
      await saveWorldbookData(bName, curData, false);
      const writeMeta = getLastWorldbookWriteMeta(bName);
      if (!writeMeta.hostManaged) allHostManaged = false;
      if (!writeMeta.editorHandledByHost) allEditorHandled = false;
      if (sanitizeBookName(bName) === GLOBAL_TAOPI_BOOK) invalidateGlobalTaopiSyncCache();
      restored.push(bName);
    }
  } else {
    for (const [bName, info] of Object.entries(snapshot.books)) {
      if (info && info.data) {
        await saveWorldbookData(bName, info.data, false);
        const writeMeta = getLastWorldbookWriteMeta(bName);
        if (!writeMeta.hostManaged) allHostManaged = false;
        if (!writeMeta.editorHandledByHost) allEditorHandled = false;
        if (sanitizeBookName(bName) === GLOBAL_TAOPI_BOOK) invalidateGlobalTaopiSyncCache();
        restored.push(bName);
      }
    }
  }
  await refreshHostWorldbookUI(restored, true, {
    skipWorldInfoList: true,
    skipEditorReload: allEditorHandled,
    skipEventEmit: allHostManaged,
  });
  return restored;
}


/**
 * 将新建的世界书自动勾选/绑定到酒馆（优先绑定为当前角色卡的额外世界书，兜底勾选酒馆全局世界书列表）
 */
async function autoEnableWorldbookInHost(bookName) {
  const clean = sanitizeBookName(bookName);
  if (!clean) return false;

  // 0) 通用套皮资料库：优先通过酒馆助手官方 API rebindGlobalWorldbooks 全局启用（切卡永久生效，不污染单卡附加列表）
  if (clean === GLOBAL_TAOPI_BOOK) {
    try {
      const getGlobalFn = getHelperFn('getGlobalWorldbookNames');
      const rebindGlobalFn = getHelperFn('rebindGlobalWorldbooks');
      if (getGlobalFn && rebindGlobalFn) {
        const curGlobal = getGlobalFn();
        if (Array.isArray(curGlobal)) {
          if (!curGlobal.includes(clean)) {
            await rebindGlobalFn([...curGlobal, clean]);
          }
          return true;
        }
      }
    } catch {}
  }

  // 1) 单卡专属世界书（或无全局 API 时的兜底）：优先通过酒馆助手 API 绑定到当前角色卡的额外世界书（切卡自动跟随）
  try {
    const getFn = getHelperFn('getCharWorldbookNames');
    const rebindFn = getHelperFn('rebindCharWorldbooks');
    if (getFn && rebindFn) {
      const cur = getFn('current');
      if (cur && typeof cur === 'object') {
        const primary = cur.primary || null;
        const additional = Array.isArray(cur.additional) ? [...cur.additional] : [];
        if (primary !== clean && !additional.includes(clean)) {
          additional.push(clean);
          await rebindFn('current', { primary, additional });
          return true;
        }
        return true;
      }
    }
  } catch {}

  // 2) 兜底：通过酒馆全局世界书选择框 #world_info 自动勾选
  try {
    const topWin = getTopWin();
    const topDoc = topWin.document;
    const sel = topDoc.getElementById('world_info');
    if (sel && sel.tagName === 'SELECT') {
      const opt = Array.from(sel.options).find((o) => sanitizeBookName(o.textContent || o.value) === clean);
      if (opt && !opt.selected) {
        opt.selected = true;
        const jq = topWin.jQuery || topWin.$;
        if (jq) {
          try { jq(sel).trigger('change'); return true; } catch {}
        }
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
  } catch {}

  return false;
}

function isWorldbookEditorPanelVisible(topDoc) {
  try {
    if (!topDoc || typeof topDoc.getElementById !== 'function') return false;
    const root = topDoc.getElementById('WorldInfo');
    if (!root) return false;
    if (root.style && root.style.display === 'none') return false;
    if (root.classList && (root.classList.contains('closed') || root.classList.contains('hidden') || root.classList.contains('display-none'))) return false;
    if (typeof root.getClientRects === 'function') {
      const rects = root.getClientRects();
      if (!rects || rects.length === 0) return false;
    } else if (typeof root.offsetParent !== 'undefined' && root.offsetParent === null) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function refreshHostWorldbookUI(affectedBookNames = [], forceReloadOpenEditor = false, options = {}) {
  const topWin = getTopWin();
  const topDoc = topWin.document;
  const affectedSet = new Set((affectedBookNames || []).map((n) => sanitizeBookName(n)).filter(Boolean));
  const opts = options && typeof options === 'object' ? options : {};
  const skipWorldInfoList = Boolean(opts.skipWorldInfoList);
  const skipEditorReload = Boolean(opts.skipEditorReload);
  const skipEventEmit = Boolean(opts.skipEventEmit);
  const panelVisible = isWorldbookEditorPanelVisible(topDoc);

  // 1) 原生 world-info.js 模块列表与编辑器刷新（仅新建书目需要重建列表；条目改写不拉取全量设置）
  try {
    const mod = await getWorldInfoModule();
    if (mod) {
      if (!skipWorldInfoList && typeof mod.updateWorldInfoList === 'function') {
        try { await mod.updateWorldInfoList(); } catch {}
      }
      if (!skipEditorReload && panelVisible && typeof mod.reloadEditor === 'function') {
        for (const bName of affectedSet) {
          try { await mod.reloadEditor(bName); } catch {}
        }
      }
    }
  } catch {}

  // 1.5) 不再主动调用 EjsTemplate.refreshWorldInfo()：它会全量预加载世界书并重新渲染聊天中的每一条消息，
  // 长聊天/复杂模板下直接卡死。提示词模板本身已监听 WORLDINFO_UPDATED 并通过 ev(name) 只刷新被修改书籍的预加载缓存；
  // 本函数会在下方按需发出 WORLDINFO_UPDATED，因此不再需要（也不能）做全局刷新。

  // 2) 触发酒馆事件总线通知（宿主助手 API 已自行持久化并广播时不再重复手动广播）
  if (!skipEventEmit) {
    try {
      const ctx = getSTContext();
      const evtName = ctx?.event_types?.WORLDINFO_UPDATED || 'worldinfo_updated';
      const es = ctx?.eventSource || topWin?.eventSource;
      if (es && typeof es.emit === 'function') {
        if (affectedSet.size > 0) {
          for (const bName of affectedSet) {
            try { es.emit(evtName, bName); } catch {}
          }
        } else if (forceReloadOpenEditor) {
          try { es.emit(evtName); } catch {}
        }
      }
    } catch {}
  }

  // 3) 强制重载当前打开的世界书编辑器（只看可见面板与受影响书目，避免后台/无关书目反复 reload）
  if (!skipEditorReload) {
    try {
      const sel = panelVisible ? topDoc.getElementById('world_editor_select') : null;
      if (sel && sel.tagName === 'SELECT') {
        const curVal = sel.value;
        const curOpt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
        const curName = sanitizeBookName(curOpt?.textContent || curVal || '');
        const curValClean = sanitizeBookName(curVal);
        const shouldReload = Boolean(
          curVal !== ''
          && (affectedSet.size === 0
            ? forceReloadOpenEditor
            : (affectedSet.has(curName) || affectedSet.has(curValClean)))
        );
        if (shouldReload) {
          const jq = topWin.jQuery || topWin.$;
          const fireChange = () => {
            if (jq) {
              try { jq(sel).trigger('change'); return; } catch {}
            }
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          };
          let tempVal = '';
          if (sel.querySelector('option[value=""]')) {
            tempVal = '';
          } else if (sel.options.length > 1) {
            const other = Array.from(sel.options).find((o) => o.value !== curVal);
            tempVal = other ? other.value : '';
          }
          if (tempVal !== curVal) {
            sel.value = tempVal;
            fireChange();
            await new Promise((r) => setTimeout(r, 40));
            sel.value = curVal;
            fireChange();
          } else {
            fireChange();
          }
        }
      }
    } catch {}
  }
}

function normalizeForLooseMatch(str) {
  const punctMap = {
    '：': ':', '，': ',', '（': '(', '）': ')', '【': '[', '】': ']',
    '“': '"', '”': '"', '「': '"', '」': '"', '『': '"', '』': '"',
    '‘': "'", '’': "'", '；': ';', '！': '!', '。': '.', '、': ',',
    '？': '?', '—': '-', '–': '-', '－': '-', '　': ' ',
  };
  let norm = '';
  const mapIdx = [];
  for (let i = 0; i < str.length; i++) {
    let ch = str[i];
    if (ch === '\r') continue;
    if (punctMap[ch]) ch = punctMap[ch];
    if (/\s/.test(ch)) continue;
    norm += ch;
    mapIdx.push(i);
  }
  return { norm, mapIdx };
}

function findUniqueLooseSpan(normText, needle, cachedNorm = null) {
  const { norm: hNorm, mapIdx } = cachedNorm || normalizeForLooseMatch(normText);
  const { norm: nNorm } = normalizeForLooseMatch(needle);
  if (!nNorm || nNorm.length < 4) return null;
  const first = hNorm.indexOf(nNorm);
  if (first < 0) return null;
  const second = hNorm.indexOf(nNorm, first + 1);
  if (second >= 0) {
    let count = 2;
    let pos = second + nNorm.length;
    while (pos < hNorm.length) {
      const next = hNorm.indexOf(nNorm, pos);
      if (next < 0) break;
      count++;
      pos = next + nNorm.length;
    }
    return { ambiguous: true, count };
  }
  const start = mapIdx[first];
  const lastNormIdx = first + nNorm.length - 1;
  const end = (mapIdx[lastNormIdx] ?? start) + 1;
  return { start, end };
}

function applySingleWorldbookPatch(origText, p) {
  const text = String(origText || '');
  // 直接追加/前置语法：{ "append": "..." } / { "prepend": "..." }
  if (typeof p?.append === 'string' && p.append.trim()) {
    const sep = text.endsWith('\n') || !text ? '' : '\n';
    return { hit: true, text: `${text}${sep}${p.append}` };
  }
  if (typeof p?.prepend === 'string' && p.prepend.trim()) {
    const sep = p.prepend.endsWith('\n') || !text ? '' : '\n';
    return { hit: true, text: `${p.prepend}${sep}${text}` };
  }
  let findStr = String(p?.find || '');
  let repStr = String(p?.replace ?? '');
  if (!findStr) return { hit: false, text };
  if (findStr === '$END$') {
    const sep = text.endsWith('\n') || !text ? '' : '\n';
    return { hit: true, text: `${text}${sep}${repStr}` };
  }
  if (findStr === '$START$') {
    const sep = repStr.endsWith('\n') || !text ? '' : '\n';
    return { hit: true, text: `${repStr}${sep}${text}` };
  }

  // 清理 AI 误带入的提示词包装头（[uid:xxx] 标题:...）或分隔线 ---
  const headerRe = /^\[uid:\d+\]\s*标题:[^\n]*\r?\n/;
  if (headerRe.test(findStr)) {
    const stripped = findStr.replace(headerRe, '');
    if (stripped.trim()) {
      findStr = stripped;
      repStr = repStr.replace(headerRe, '');
    }
  }
  const trailSepRe = /\r?\n---\s*$/;
  if (trailSepRe.test(findStr)) {
    findStr = findStr.replace(trailSepRe, '');
    repStr = repStr.replace(trailSepRe, '');
  }

  // 第 1 级：严格字面唯一匹配
  const firstIdx1 = text.indexOf(findStr);
  if (firstIdx1 !== -1) {
    if (text.lastIndexOf(findStr) !== firstIdx1) {
      return { hit: false, text, missReason: `片段「${findStr.trim().slice(0, 36)}」在原文中出现多处，已拒绝静默替换首处` };
    }
    return { hit: true, text: text.replace(findStr, () => repStr) };
  }

  // 第 2 级：统一 \r\n -> \n 后精确唯一匹配
  const normText = text.replace(/\r\n/g, '\n');
  const normFind = findStr.replace(/\r\n/g, '\n');
  const normRep = repStr.replace(/\r\n/g, '\n');
  if (normFind) {
    const firstIdx2 = normText.indexOf(normFind);
    if (firstIdx2 !== -1) {
      if (normText.lastIndexOf(normFind) !== firstIdx2) {
        return { hit: false, text, missReason: `片段「${normFind.trim().slice(0, 36)}」在原文中出现多处，已拒绝静默替换首处` };
      }
      return { hit: true, text: normText.replace(normFind, () => normRep) };
    }
  }

  // 第 3 级：忽略行尾多余空格与连续空白差异的唯一正则匹配
  const trimmedFind = normFind.trim();
  if (trimmedFind.length >= 4) {
    try {
      const escaped = trimmedFind
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/[ \t]*\n[ \t]*/g, '\n')
        .replace(/[ \t]{2,}/g, '[ \\t]+')
        .replace(/\n/g, '[ \\t]*\\r?\\n[ \\t]*');
      const matches = normText.match(new RegExp(escaped, 'g'));
      if (matches && matches.length === 1) {
        return { hit: true, text: normText.replace(new RegExp(escaped), () => normRep) };
      }
      if (matches && matches.length > 1) {
        return { hit: false, text, missReason: `片段「${trimmedFind.slice(0, 36)}」在原文中出现多处（${matches.length} 处），已拒绝静默替换首处` };
      }
    } catch {}
  }

  // 对 normText 做单次惰性归一化缓存，供后续各容错层级复用，避免大条目全级 Miss 时重复扫描
  let cachedLooseNorm = null;
  const getLooseNorm = () => {
    if (!cachedLooseNorm) cachedLooseNorm = normalizeForLooseMatch(normText);
    return cachedLooseNorm;
  };

  // 第 4 级：全角/半角标点与空白归一化唯一匹配
  const looseSpan = findUniqueLooseSpan(normText, trimmedFind, getLooseNorm());
  if (looseSpan) {
    if (looseSpan.ambiguous) {
      return { hit: false, text, missReason: `片段「${trimmedFind.slice(0, 36)}」在原文中出现多处（${looseSpan.count} 处），已拒绝静默替换首处` };
    }
    return { hit: true, text: `${normText.slice(0, looseSpan.start)}${normRep}${normText.slice(looseSpan.end)}` };
  }

  // 第 7 级：无损中插意图单侧锚定（replace = 前缀行 + 纯新增块 + 后缀行，原文零删改）
  const fRawLines = normFind.split('\n');
  const rRawLines = normRep.split('\n');
  if (fRawLines.length >= 2 && rRawLines.length > fRawLines.length) {
    let prefixCnt = 0;
    while (
      prefixCnt < fRawLines.length
      && normalizeForLooseMatch(fRawLines[prefixCnt]).norm === normalizeForLooseMatch(rRawLines[prefixCnt]).norm
    ) {
      prefixCnt++;
    }
    let suffixCnt = 0;
    while (
      suffixCnt < (fRawLines.length - prefixCnt)
      && normalizeForLooseMatch(fRawLines[fRawLines.length - 1 - suffixCnt]).norm
        === normalizeForLooseMatch(rRawLines[rRawLines.length - 1 - suffixCnt]).norm
    ) {
      suffixCnt++;
    }
    if (prefixCnt > 0 && suffixCnt > 0 && prefixCnt + suffixCnt === fRawLines.length) {
      const insertedBlock = rRawLines.slice(prefixCnt, rRawLines.length - suffixCnt).join('\n');
      if (insertedBlock.trim()) {
        const beforeAnchor = fRawLines[prefixCnt - 1].trim();
        const afterAnchor = fRawLines[prefixCnt].trim();

        const insertAfterSpanLine = (sp) => {
          const nextNl = normText.indexOf('\n', sp.end);
          const cutPos = nextNl >= 0 ? nextNl : normText.length;
          return `${normText.slice(0, cutPos)}\n${insertedBlock}${normText.slice(cutPos)}`;
        };
        const insertBeforeSpanLine = (sp) => {
          const prevNl = normText.lastIndexOf('\n', sp.start);
          const cutPos = prevNl >= 0 ? prevNl + 1 : 0;
          return `${normText.slice(0, cutPos)}${insertedBlock}\n${normText.slice(cutPos)}`;
        };

        // 7a) 前锚整行唯一命中 -> 插在该行末尾
        const spBefore = findUniqueLooseSpan(normText, beforeAnchor, getLooseNorm());
        if (spBefore && !spBefore.ambiguous) return { hit: true, text: insertAfterSpanLine(spBefore) };

        // 7b) 后锚整行唯一命中 -> 插在该行之前
        const spAfter = findUniqueLooseSpan(normText, afterAnchor, getLooseNorm());
        if (spAfter && !spAfter.ambiguous) return { hit: true, text: insertBeforeSpanLine(spAfter) };

        // 7c) 后锚字段标题前缀（如 "与{{user}}的关系:"）唯一命中 -> 插在该行之前
        const keyMatch = afterAnchor.match(/^([^:：\n]{3,24}[:：])/);
        if (keyMatch && keyMatch[1]) {
          const spKey = findUniqueLooseSpan(normText, keyMatch[1], getLooseNorm());
          if (spKey && !spKey.ambiguous) return { hit: true, text: insertBeforeSpanLine(spKey) };
        }

        // 7d) 前锚部分片段（首/尾 16 字）唯一命中 -> 插在该行末尾
        if (beforeAnchor.length >= 16) {
          const spPart1 = findUniqueLooseSpan(normText, beforeAnchor.slice(0, 16), getLooseNorm());
          if (spPart1 && !spPart1.ambiguous) return { hit: true, text: insertAfterSpanLine(spPart1) };
          const spPart2 = findUniqueLooseSpan(normText, beforeAnchor.slice(-16), getLooseNorm());
          if (spPart2 && !spPart2.ambiguous) return { hit: true, text: insertAfterSpanLine(spPart2) };
        }
      }
    }
  }

  // 第 5 级：多行 find 首尾行唯一锚定（容忍中间某行 1~2 字抄写漂移）
  const findLines = trimmedFind.split('\n').map((l) => l.trim()).filter((l) => l.length >= 4);
  if (findLines.length >= 2) {
    const firstSpan = findUniqueLooseSpan(normText, findLines[0], getLooseNorm());
    const lastSpan = findUniqueLooseSpan(normText, findLines[findLines.length - 1], getLooseNorm());
    if (firstSpan && !firstSpan.ambiguous && lastSpan && !lastSpan.ambiguous && lastSpan.end > firstSpan.start) {
      const spanLen = lastSpan.end - firstSpan.start;
      if (spanLen >= trimmedFind.length * 0.45 && spanLen <= trimmedFind.length * 2.2) {
        return { hit: true, text: `${normText.slice(0, firstSpan.start)}${normRep}${normText.slice(lastSpan.end)}` };
      }
    }
  }

  // 第 6 级：无损末尾追加意图识别（replace 以 find 开头，仅追加新增内容，绝不删改原文）
  if (normRep.startsWith(normFind) && normRep.length > normFind.length) {
    const added = normRep.slice(normFind.length);
    const candidates = [];
    if (findLines.length > 0) {
      candidates.push(findLines[findLines.length - 1]);
      if (findLines.length >= 2) candidates.push(findLines[findLines.length - 2]);
    }
    if (trimmedFind.length >= 10) {
      candidates.push(trimmedFind.slice(-24));
      candidates.push(trimmedFind.slice(0, 24));
    }
    for (const anchor of candidates) {
      const sp = findUniqueLooseSpan(normText, anchor, getLooseNorm());
      if (sp && !sp.ambiguous) {
        // 若锚点靠近条目末尾（距末尾 260 字内），直接无损追加到条目末尾，防止插在半句话中间
        const tailDist = normText.length - sp.end;
        if (tailDist <= 260) {
          const sep = normText.endsWith('\n') || added.startsWith('\n') ? '' : '\n';
          return { hit: true, text: `${normText}${sep}${added}` };
        }
        return { hit: true, text: `${normText.slice(0, sp.end)}${added}${normText.slice(sp.end)}` };
      }
    }
  }

  return { hit: false, text };
}

// 公共 7 级容错局部文本补丁引擎（供世界书、角色卡本体字段、主预设条目与文件篮附件共享）
function applyTolerantTextPatch(origText, p) {
  const res = applySingleWorldbookPatch(origText, p);
  if (res && !res.hit && !res.missReason) {
    const f = String(p?.find || '').trim();
    if (f) res.missReason = `未找到片段「${f.slice(0, 36)}」`;
  }
  return res;
}

function resolveTargetUid(entries, op) {
  if (op.uid !== null && op.uid !== undefined && op.uid !== '' && entries[String(op.uid)]) {
    return Number(op.uid);
  }
  const wantName = String(op.comment || '').trim().toLowerCase();
  if (!wantName) return null;
  for (const [k, e] of Object.entries(entries || {})) {
    if (!e) continue;
    if (String(e.comment || '').trim().toLowerCase() === wantName) return Number(k);
  }
  return null;
}
