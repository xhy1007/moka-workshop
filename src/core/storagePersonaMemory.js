// ===== src/core/storagePersonaMemory.js =====
// 存储层：群像 Persona 长期记忆/跨卡记忆/记忆压缩缓存/导入导出/清空辅助（重构批次15自 storage.js 拆出）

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
  } catch (err) { storageWarning('loadPersonaMemory', err); }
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
  } catch (err) { storageWarning('loadPersonaMemory', err); }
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
      const sincePrevious = firstIn.ts - prevU.ts;
      if (firstIn.text.length >= 4 && prevU.text === firstIn.text && sincePrevious >= 10000 && sincePrevious <= RETRY_WINDOW_MS) {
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
  } catch (err) { storageWarning('appendPersonaMemory', err); }
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({
      key,
      value: { messages: finalList, updatedAt: Date.now() },
    });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
  } catch (err) { storageWarning('appendPersonaMemory', err); }
  return finalList.slice();
}

const PERSONA_LONG_CACHE = Object.create(null);
const MAX_PERSONA_EPISODES = 50;
const MAX_PERSONA_WORK_HIGHLIGHTS = 80;
const ALL_PERSONA_IDS_STORAGE = ['P1', 'P2', 'P3', 'W1', 'W2', 'W3', 'W4', 'D1', 'D2', 'D3'];
const ALL_PERSONA_ID_SET = new Set(ALL_PERSONA_IDS_STORAGE);

function isValidPersonaId(personaId) {
  const pid = String(personaId || '').trim();
  if (!pid || pid === 'tool' || pid === '__proto__' || pid === 'constructor' || pid === 'prototype') return false;
  if (typeof MKW_Personas !== 'undefined' && Array.isArray(MKW_Personas?.PERSONA_IDS) && MKW_Personas.PERSONA_IDS.length > 0) {
    return MKW_Personas.PERSONA_IDS.includes(pid);
  }
  return ALL_PERSONA_ID_SET.has(pid);
}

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
        id: safeStr(e.id).trim().slice(0, 128) || `ep_${createdAt}_${i}`,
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
  } catch (err) { storageWarning('replacePersonaMemory', err); }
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
  } catch (err) { storageWarning('replacePersonaMemory', err); }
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
  } catch (err) { storageWarning('loadPersonaLongMemory', err); }
  try {
    const raw = getTopWin().localStorage?.getItem(lsKey);
    if (raw) {
      const norm = normalizePersonaLongMemory(JSON.parse(raw));
      PERSONA_LONG_CACHE[pid] = norm;
      return normalizePersonaLongMemory(norm);
    }
  } catch (err) { storageWarning('loadPersonaLongMemory', err); }
  const empty = createEmptyPersonaLongMemory();
  PERSONA_LONG_CACHE[pid] = empty;
  return normalizePersonaLongMemory(empty);
}

function collectPersonaEssenceForSync() {
  const out = {};
  const pids = Object.keys(PERSONA_LONG_CACHE);
  for (let i = 0; i < pids.length; i++) {
    const pid = String(pids[i] || '').trim();
    if (!isValidPersonaId(pid)) continue;
    const raw = PERSONA_LONG_CACHE[pid];
    if (!raw || typeof raw !== 'object') continue;
    const norm = normalizePersonaLongMemory(raw);
    const cp = norm.coreProfile || { habits: [], insideJokes: [], promises: [], milestones: [] };
    const hasCore = (
      (cp.habits && cp.habits.length > 0) ||
      (cp.insideJokes && cp.insideJokes.length > 0) ||
      (cp.promises && cp.promises.length > 0) ||
      (cp.milestones && cp.milestones.length > 0)
    );
    const wh = (norm.workHighlights || []).slice(-20).map((w) => ({
      ts: safeNum(w.ts, 0),
      cardName: safeStr(w.cardName).trim().slice(0, 48),
      dept: safeStr(w.dept).trim().slice(0, 16),
      text: safeStr(w.text).trim().slice(0, 160),
    }));
    const eps = (norm.episodes || []).slice(-15).map((e) => ({
      id: safeStr(e.id).trim(),
      rangeLabel: safeStr(e.rangeLabel).trim().slice(0, 48),
      cards: Array.isArray(e.cards) ? e.cards.slice(0, 8) : [],
      summary: safeStr(e.summary).trim().slice(0, 400),
      keywords: Array.isArray(e.keywords) ? e.keywords.slice(0, 12) : [],
      isWorkSummary: Boolean(e.isWorkSummary),
      createdAt: safeNum(e.createdAt, 0),
    }));
    if (!hasCore && wh.length === 0 && eps.length === 0) continue;
    out[pid] = {
      coreProfile: {
        habits: (cp.habits || []).slice(),
        insideJokes: (cp.insideJokes || []).slice(),
        promises: (cp.promises || []).slice(),
        milestones: (cp.milestones || []).slice(),
      },
      workHighlights: wh,
      episodes: eps,
    };
  }
  return out;
}

function mergeRemotePersonaEssence(remoteSlice) {
  const remoteData = remoteSlice && typeof remoteSlice === 'object' ? remoteSlice.data : null;
  if (!remoteData || typeof remoteData !== 'object' || Array.isArray(remoteData)) return false;
  const cleanRemote = sanitizeSyncValue(remoteData);
  if (!cleanRemote || typeof cleanRemote !== 'object' || Array.isArray(cleanRemote)) return false;

  let anyChanged = false;
  const prevSuppress = _suppressCloudPublish;
  _suppressCloudPublish = true;
  try {
    const remoteTs = clampSyncTimestamp(remoteSlice.updatedAt);
    const pids = Object.keys(cleanRemote);
    for (let i = 0; i < pids.length; i++) {
      const pid = String(pids[i] || '').trim();
      if (!isValidPersonaId(pid)) continue;
      const rItem = cleanRemote[pid];
      if (!rItem || typeof rItem !== 'object' || Array.isArray(rItem)) continue;

      let baseRaw = PERSONA_LONG_CACHE[pid];
      if (!baseRaw) {
        try {
          const rawLs = getTopWin()?.localStorage?.getItem(`st_moka_persona_long_v1::${pid}`);
          if (rawLs) baseRaw = JSON.parse(rawLs);
        } catch (err) { storageWarning('mergeRemotePersonaEssence', err); }
      }
      const localNorm = normalizePersonaLongMemory(baseRaw);
      const remoteNorm = normalizePersonaLongMemory(rItem);
      remoteNorm.workHighlights = remoteNorm.workHighlights.map((w) => ({
        ...w,
        ts: clampSyncTimestamp(w.ts),
      }));
      remoteNorm.episodes = remoteNorm.episodes.map((e) => ({
        ...e,
        createdAt: clampSyncTimestamp(e.createdAt),
      }));

      const unionStr = (a, b, cap) => Array.from(new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])).slice(-cap);
      const mergedCore = {
        habits: unionStr(localNorm.coreProfile.habits, remoteNorm.coreProfile.habits, 16),
        insideJokes: unionStr(localNorm.coreProfile.insideJokes, remoteNorm.coreProfile.insideJokes, 16),
        promises: unionStr(localNorm.coreProfile.promises, remoteNorm.coreProfile.promises, 12),
        milestones: unionStr(localNorm.coreProfile.milestones, remoteNorm.coreProfile.milestones, 16),
      };

      const whMap = new Map();
      for (const w of [...localNorm.workHighlights, ...remoteNorm.workHighlights]) {
        const key = `${Number(w.ts) || 0}|${safeStr(w.text).trim()}`;
        if (!whMap.has(key)) whMap.set(key, w);
      }
      const mergedWh = Array.from(whMap.values())
        .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
        .slice(-MAX_PERSONA_WORK_HIGHLIGHTS);

      const epMap = new Map();
      for (const e of [...localNorm.episodes, ...remoteNorm.episodes]) {
        const key = safeStr(e.id).trim() || safeStr(e.rangeLabel).trim() || safeStr(e.summary).trim().slice(0, 40);
        if (!key) continue;
        if (!epMap.has(key)) epMap.set(key, e);
      }
      const mergedEps = Array.from(epMap.values())
        .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
        .slice(-MAX_PERSONA_EPISODES);

      const beforeSig = JSON.stringify({
        coreProfile: localNorm.coreProfile,
        workHighlights: localNorm.workHighlights,
        episodes: localNorm.episodes,
      });
      const afterObj = {
        coreProfile: mergedCore,
        workHighlights: mergedWh,
        episodes: mergedEps,
      };
      if (beforeSig === JSON.stringify(afterObj)) continue;

      anyChanged = true;
      const mergedLong = normalizePersonaLongMemory({
        ...localNorm,
        ...afterObj,
        updatedAt: clampSyncTimestamp(Math.max(Number(localNorm.updatedAt) || 0, remoteTs || Date.now())),
      });
      PERSONA_LONG_CACHE[pid] = mergedLong;
      try {
        const lsPayload = JSON.stringify(mergedLong);
        if (lsPayload.length < 90000) {
          getTopWin()?.localStorage?.setItem(`st_moka_persona_long_v1::${pid}`, lsPayload);
        }
      } catch (err) { storageWarning('mergeRemotePersonaEssence', err); }
      savePersonaLongMemory(pid, mergedLong, { _suppressPublish: true }).catch((err) => storageWarning('mergeRemotePersonaEssence', err));
    }
  } finally {
    _suppressCloudPublish = prevSuppress;
  }
  return anyChanged;
}

async function savePersonaLongMemory(personaId, data, opts = {}) {
  const pid = String(personaId || '').trim();
  if (!isValidPersonaId(pid)) return false;
  const options = opts && typeof opts === 'object' ? opts : {};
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
  } catch (err) { storageWarning('savePersonaLongMemory', err); }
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
  } catch (err) { storageWarning('savePersonaLongMemory', err); }
  if (!savedAny) {
    if (hadPrev) PERSONA_LONG_CACHE[pid] = prevCached;
    else delete PERSONA_LONG_CACHE[pid];
  } else if (!_suppressCloudPublish && !options._suppressPublish) {
    publishCloudStateSlice('personaEss', collectPersonaEssenceForSync());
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
      } catch (err) { storageWarning('hydratePersonaMemory', err); }
      if (!Array.isArray(PERSONA_MEM_CACHE[pid])) PERSONA_MEM_CACHE[pid] = [];
    }
    if (longRec && longRec.value && typeof longRec.value === 'object') {
      PERSONA_LONG_CACHE[pid] = normalizePersonaLongMemory(longRec.value);
    } else if (!PERSONA_LONG_CACHE[pid]) {
      try {
        const longLs = getTopWin().localStorage?.getItem(`st_moka_persona_long_v1::${pid}`);
        if (longLs) {
          const parsed = JSON.parse(longLs);
          if (parsed && typeof parsed === 'object') PERSONA_LONG_CACHE[pid] = normalizePersonaLongMemory(parsed);
        }
      } catch (err) { storageWarning('hydratePersonaMemory', err); }
      if (!PERSONA_LONG_CACHE[pid]) PERSONA_LONG_CACHE[pid] = createEmptyPersonaLongMemory();
    }
  } catch {
    try { await loadPersonaMemory(pid); } catch (err) { storageWarning('hydratePersonaMemory', err); }
    try { await loadPersonaLongMemory(pid); } catch (err) { storageWarning('hydratePersonaMemory', err); }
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
            try {
              const rawLs = getTopWin().localStorage?.getItem(`st_moka_persona_mem_v1::${pid}`);
              if (rawLs) {
                const parsed = JSON.parse(rawLs);
                if (parsed && Array.isArray(parsed.messages)) PERSONA_MEM_CACHE[pid] = normalizePersonaMemList(parsed.messages);
              }
            } catch (err) { storageWarning('hydrateAllPersonaMemories', err); }
            if (!Array.isArray(PERSONA_MEM_CACHE[pid])) PERSONA_MEM_CACHE[pid] = [];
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
            try {
              const longLs = getTopWin().localStorage?.getItem(`st_moka_persona_long_v1::${pid}`);
              if (longLs) {
                const parsed = JSON.parse(longLs);
                if (parsed && typeof parsed === 'object') PERSONA_LONG_CACHE[pid] = normalizePersonaLongMemory(parsed);
              }
            } catch (err) { storageWarning('hydrateAllPersonaMemories', err); }
            if (!PERSONA_LONG_CACHE[pid]) PERSONA_LONG_CACHE[pid] = createEmptyPersonaLongMemory();
          }
          finish();
        };
        r2.onerror = () => finish();
      }
    });
  } catch {
    for (const pid of targets) {
      try { if (await hydratePersonaMemory(pid, force)) anyChanged = true; } catch (err) { storageWarning('hydrateAllPersonaMemories', err); }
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
  } catch (err) { storageWarning('exportAllPersonaMemoryBundle', err); }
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
      MKW_Personas.setBondRecord(pid, item.bond, { fromImport: true });
      importedAny = true;
    }
    if (importedAny) count++;
  }
  return { ok: count > 0, count };
}
// 备份只包含工坊配置、内置配置中的自定义预设、个人记忆和羁绊。
const BACKUP_SECRET_QUERY_PARAM_RE = /^(?:key|api[_-]?key|access[_-]?token|token|secret(?:[_-]?key)?|auth)$/i;
const BACKUP_URL_SECRET_QUERY_RE = /([?&](?:key|api[_-]?key|access[_-]?token|token|secret(?:[_-]?key)?|auth)=)[^&]*/gi;

function hasBackupUrlSecret(url) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    for (const [k, v] of u.searchParams.entries()) {
      if (BACKUP_SECRET_QUERY_PARAM_RE.test(k) && String(v || '').length > 0) return true;
    }
    return false;
  } catch {
    return /(?:[?&])(?:key|api[_-]?key|access[_-]?token|token|secret(?:[_-]?key)?|auth)=[^&#]+/i.test(raw);
  }
}

function backupEndpointUrlKey(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const rest = [];
    u.searchParams.forEach((v, k) => {
      if (!BACKUP_SECRET_QUERY_PARAM_RE.test(k)) rest.push([k, v]);
    });
    rest.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs = new URLSearchParams(rest).toString();
    return u.origin + u.pathname + (qs ? '?' + qs : '') + (u.hash || '');
  } catch {
    return raw
      .replace(/([?&])(?:key|api[_-]?key|access[_-]?token|token|secret(?:[_-]?key)?|auth)=[^&#]*/gi, '$1')
      .replace(/[?&](?=#|$)/g, '')
      .replace(/&&+/g, '&')
      .replace(/[?&]$/g, '');
  }
}

function backupConfigWithoutSecrets(input) {
  return JSON.parse(JSON.stringify(input, (key, value) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return undefined;
    if (/^(?:x[-_])?api[-_]?key$|^(?:authorization|cookie|access[-_]?token|secret[-_]?key)$/i.test(key)) return '';
    if (key === 'baseUrl' && typeof value === 'string') return value.replace(BACKUP_URL_SECRET_QUERY_RE, '$1');
    return value;
  }));
}

async function exportWorkshopBackup() {
  await _lastConfigIdbSavePromise;
  if (!_idbConfigHydrated) await loadConfigFromIDB();
  const config = backupConfigWithoutSecrets(loadConfig());
  const memory = await exportAllPersonaMemoryBundle('all');
  return { type: 'mkw-backup', version: 2, exportedAt: new Date().toISOString(), config, memory };
}

function validateWorkshopBackup(bundle) {
  const c = bundle?.config;
  if (!c || !Array.isArray(c.endpoints) || !c.endpoints.length || !c.endpoints.every((ep) => ep && typeof ep.id === 'string')
    || (c.llmPresets != null && !Array.isArray(c.llmPresets))) throw new Error('请选择幕后工坊配置备份文件');
  if (bundle.type === 'mkw-backup' || bundle.memory != null) {
    if (!ALL_PERSONA_IDS_STORAGE.every((id) => {
      const item = bundle.memory?.personas?.[id];
      return Array.isArray(item?.raw) && item.longMem && typeof item.longMem === 'object';
    })) throw new Error('全员记忆不完整，请换用完整备份');
  }
}

async function importWorkshopBackup(bundle) {
  validateWorkshopBackup(bundle);
  if (!_idbConfigHydrated) await loadConfigFromIDB();
  const local = loadConfig();
  const clean = backupConfigWithoutSecrets(bundle.config);
  const restored = deepMergeConfig(clean);
  if (Array.isArray(clean.llmPresets)) restored.llmPresets = clean.llmPresets;
  // 保留本机凭据，不能把旧密钥送往备份中的新地址。
  // 比较时对两侧 URL 做同一套脱敏/归一化，避免 baseUrl 的 query 密钥在导出时被清空后匹配失配、生成 _local 重复端点。
  for (const old of local.endpoints || []) {
    const oldHasUrlSecret = hasBackupUrlSecret(old.baseUrl);
    if (!old.apiKey && !oldHasUrlSecret) continue;
    const oldUrlKey = backupEndpointUrlKey(old.baseUrl);
    const match = restored.endpoints.find((ep) => ep.id === old.id && backupEndpointUrlKey(ep.baseUrl) === oldUrlKey);
    if (match) {
      if (old.apiKey) match.apiKey = old.apiKey;
      if (old.baseUrl && backupEndpointUrlKey(match.baseUrl) === oldUrlKey) match.baseUrl = old.baseUrl;
    } else {
      let id = old.id;
      while (restored.endpoints.some((ep) => ep.id === id)) id += '_local';
      restored.endpoints.push({ ...old, id });
    }
  }
  const stamp = nextMonotonicUpdatedAt(local._updatedAt);
  restored._fieldTimestamps = Object.fromEntries(Object.keys(SYNC_FIELD_GROUPS).map((key) => [key, stamp]));
  const saved = updateConfig(() => restored, { fieldGroup: 'workbench', reason: '导入工坊备份' });
  if (!await _lastConfigIdbSavePromise && (_localStorageSaveFailed || saved.llmPresets.length)) {
    throw new Error('配置未能完整保存，请检查浏览器存储权限');
  }
  let count = 0;
  if (bundle.memory) {
    const res = await importAllPersonaMemoryBundle(bundle.memory, 'all');
    count = res.count;
  }
  return { cfg: saved, count };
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
  } catch (err) { storageWarning('loadPersonaBondsFromIDB', err); }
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
  } catch (err) { storageWarning('savePersonaBondsToIDB', err); }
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
        toRemove.forEach((k) => { try { ls.removeItem(k); } catch (err) { storageWarning('clearPersonaMemoriesHard', err); } });
      }
    }
  } catch (err) { storageWarning('clearPersonaMemoriesHard', err); }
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
  } catch (err) { storageWarning('clearPersonaMemoriesHard', err); }
  try {
    if (typeof MKW_Personas !== 'undefined') {
      if (isSingle) {
        if (typeof MKW_Personas.clearBondForPersona === 'function') await MKW_Personas.clearBondForPersona(targetPid);
        if (typeof MKW_Personas.clearLastTurnSig === 'function') MKW_Personas.clearLastTurnSig(targetPid);
      } else {
        if (typeof MKW_Personas.clearAllBonds === 'function') await MKW_Personas.clearAllBonds();
        if (typeof MKW_Personas.clearPantryAndDiary === 'function') MKW_Personas.clearPantryAndDiary();
        if (typeof MKW_Personas.clearLastTurnSig === 'function') MKW_Personas.clearLastTurnSig('all');
      }
    }
  } catch (err) { storageWarning('clearPersonaMemoriesHard', err); }
  if (!_suppressCloudPublish) {
    publishCloudStateSlice('personaEss', collectPersonaEssenceForSync());
  }
  return { clearedCount: pids.size, scope: isSingle ? targetPid : 'all' };
}

async function clearAllPersonaMemoriesHard() {
  return clearPersonaMemoriesHard('all');
}
