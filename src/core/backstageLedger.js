// ===== src/core/backstageLedger.js =====
/**
 * 《幕后工坊》共享交接黑板与跨卡/跨室记忆连通（v1.6.1 · 轻量 localStorage 持久化，0 轮询）
 * - LEDGER_KEY：全局跨卡流水（上限 30 条，单条 180 字，按时间倒序注入最近 15 条；极速工位 5 条）
 * - ROOM_SNAP_KEY：跨室/跨卡对话足迹（每房间 5 条，玩家 150 字 / 助手 220 字；全员开放最近 6 条跨卡足迹 + 防串台红线）
 * - 支持「冷静工具人 ↔ 幕后群像」切换记录与代班记账，切回群像首轮自然接茬
 * - 清空单卡对话只清该卡房间快照，不动跨卡流水
 */
const MKW_BackstageLedger = (() => {
  const LEDGER_KEY = 'mkw_backstage_ledger_v1';
  const ROOM_SNAP_KEY = 'mkw_backstage_room_snaps_v1';
  const MODE_STATE_KEY = 'mkw_backstage_mode_state_v1';
  const MAX_ENTRIES = 100;
  const MAX_ROOM_ITEMS = 8;
  const MAX_ROOMS = 48;
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  let memEntries = null;
  let memRoomSnaps = null;
  let memModeState = null;
  let _suppressLedgerCloudPublish = false;

  function ensureModeState() {
    if (!memModeState || typeof memModeState !== 'object') {
      const loaded = readStorage(MODE_STATE_KEY, {});
      memModeState = {
        inToolMode: Boolean(loaded?.inToolMode),
        toolModeWorked: Boolean(loaded?.toolModeWorked),
        pendingReturnTip: Boolean(loaded?.pendingReturnTip),
        hadToolWork: Boolean(loaded?.hadToolWork),
      };
    }
    return memModeState;
  }

  function saveModeState() {
    writeStorage(MODE_STATE_KEY, ensureModeState());
  }

  function markToolModeWorkIfNeeded(actor = '', kind = '') {
    if (kind === 'mode_to_tool' || kind === 'mode_to_persona') return;
    const ms = ensureModeState();
    const isToolActor = String(actor || '').trim() === '冷静工具人';
    if (ms.inToolMode || isToolActor) {
      ms.inToolMode = true;
      ms.toolModeWorked = true;
      saveModeState();
    }
  }

  const DEPT_LABEL_MAP = {
    preset: '总编室·统筹',
    chat: '剧本组·策划',
    diag: '测试组·质检',
    ops: '工坊·运维',
    taopi: '选角室·套皮',
    album: '工坊·图库',
  };

  function normalizeDeptKey(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'ops';
    if (s === 'preset' || s.includes('统筹') || s.includes('总编')) return 'preset';
    if (s === 'chat' || s === 'card_mod' || s.includes('策划') || s.includes('剧本')) return 'chat';
    if (s === 'diag' || s.includes('质检') || s.includes('测试') || s.includes('诊断')) return 'diag';
    if (s === 'taopi' || s.includes('选角') || s.includes('套皮')) return 'taopi';
    if (s === 'album' || s.includes('图库')) return 'album';
    if (s === 'ops' || s.includes('运维') || s.includes('系统')) return 'ops';
    return s;
  }

  function formatDeptLabel(raw) {
    const key = normalizeDeptKey(raw);
    return DEPT_LABEL_MAP[key] || String(raw || '工坊').trim() || '工坊';
  }

  function readStorage(key, fallback) {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const raw = topWin.localStorage?.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (err) { storageWarning('readStorage', err); }
    return fallback;
  }

  function writeStorage(key, val) {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      topWin.localStorage?.setItem(key, JSON.stringify(val));
    } catch (err) { storageWarning('writeStorage', err); }
    if (key === LEDGER_KEY && Array.isArray(val) && !_suppressLedgerCloudPublish && typeof publishCloudStateSlice === 'function') {
      try { publishCloudStateSlice('ledger', val.slice(0, MAX_ENTRIES)); } catch (err) { storageWarning('writeStorage', err); }
    }
  }

  function ensureEntries() {
    if (!Array.isArray(memEntries)) {
      const loaded = readStorage(LEDGER_KEY, []);
      const nowTs = Date.now();
      memEntries = Array.isArray(loaded)
        ? loaded.filter((e) => e && (nowTs - (Number(e.ts) || nowTs)) <= MAX_AGE_MS).slice(-MAX_ENTRIES)
        : [];
    }
    return memEntries;
  }

  function ensureRoomSnaps() {
    if (!memRoomSnaps || typeof memRoomSnaps !== 'object') {
      memRoomSnaps = readStorage(ROOM_SNAP_KEY, {});
    }
    return memRoomSnaps;
  }

  function formatShortTime(ts) {
    try {
      const d = new Date(Number(ts) || Date.now());
      const now = new Date();
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      if (sameDay) return `${hh}:${mm}`;
      return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
    } catch {
      return '';
    }
  }

  function record({ dept = '', actor = '', cardName = '', summary = '', kind = '' } = {}) {
    const cleanSum = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!cleanSum) return;
    const list = ensureEntries();
    const deptKey = normalizeDeptKey(dept);
    const entry = {
      ts: Date.now(),
      deptKey,
      dept: formatDeptLabel(deptKey),
      actor: String(actor || '').trim() || '冷静工具人',
      cardName: String(cardName || '').trim().slice(0, 48),
      summary: cleanSum,
    };
    if (kind) entry.kind = String(kind);
    list.push(entry);
    if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
    writeStorage(LEDGER_KEY, list);
    markToolModeWorkIfNeeded(entry.actor, kind);
  }

  function recordModeSwitch({ toPersonaMode = true, cardName = '' } = {}) {
    const ms = ensureModeState();
    if (!toPersonaMode) {
      // 空切不记账：仅标记进入工具人模式，只有实际发过请求干过活才在切回时记账
      ms.inToolMode = true;
      ms.toolModeWorked = false;
      saveModeState();
      return;
    }
    const didWork = Boolean(ms.inToolMode && ms.toolModeWorked);
    ms.inToolMode = false;
    ms.toolModeWorked = false;
    if (didWork) {
      ms.pendingReturnTip = true;
      ms.hadToolWork = true;
      saveModeState();
      record({
        dept: 'ops',
        actor: '工坊广播',
        cardName: String(cardName || '').trim(),
        kind: 'mode_to_persona',
        summary: '老板在运维切回「幕后群像」模式，大家重新上岗接班（刚才冷静工具人代班干的活都记在协作记录里了）',
      });
    } else {
      saveModeState();
    }
  }

  function updateRoomSnapshot({ dept = '', cardKey = '', cardName = '', actor = '', lastUser = '', lastReply = '' } = {}) {
    if (!dept) return;
    const deptKey = normalizeDeptKey(dept);
    const snaps = ensureRoomSnaps();
    const key = `${deptKey}::${String(cardKey || 'global')}`;
    if (!Array.isArray(snaps[key])) snaps[key] = [];
    snaps[key].push({
      ts: Date.now(),
      dept: deptKey,
      deptLabel: formatDeptLabel(deptKey),
      cardKey: String(cardKey || 'global'),
      cardName: String(cardName || '').trim().slice(0, 48),
      actor: String(actor || '').trim() || '冷静工具人',
      user: String(lastUser || '').replace(/\s+/g, ' ').trim().slice(0, 150),
      reply: String(lastReply || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    });
    if (snaps[key].length > MAX_ROOM_ITEMS) {
      snaps[key].splice(0, snaps[key].length - MAX_ROOM_ITEMS);
    }
    // 7 天时间窗 + 最多保留最近 48 个房间键
    const nowRoomTs = Date.now();
    for (const rk of Object.keys(snaps)) {
      if (Array.isArray(snaps[rk])) {
        snaps[rk] = snaps[rk].filter((it) => it && (nowRoomTs - (Number(it.ts) || nowRoomTs)) <= MAX_AGE_MS);
        if (snaps[rk].length === 0) delete snaps[rk];
      }
    }
    const keys = Object.keys(snaps);
    if (keys.length > MAX_ROOMS) {
      keys.sort((a, b) => {
        const ta = snaps[a]?.[snaps[a].length - 1]?.ts || 0;
        const tb = snaps[b]?.[snaps[b].length - 1]?.ts || 0;
        return ta - tb;
      });
      while (keys.length > MAX_ROOMS) {
        const oldK = keys.shift();
        delete snaps[oldK];
      }
    }
    writeStorage(ROOM_SNAP_KEY, snaps);
    markToolModeWorkIfNeeded(String(actor || '').trim() || '冷静工具人', 'room_snap');
  }

  /**
   * 跨卡共享流水：不再因当前卡满 N 条而屏蔽外卡，严格按时间取最近 limit 条（默认 15，上限 30）
   */
  function getRecent(limit = 15) {
    const list = ensureEntries();
    if (list.length === 0) return [];
    const n = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 15));
    const sorted = list.slice().sort((a, b) => (Number(a?.ts) || 0) - (Number(b?.ts) || 0));
    return sorted.slice(-n);
  }

  function mergeRemoteLedger(remoteSlice) {
    if (!remoteSlice || !Array.isArray(remoteSlice.data)) return false;
    const local = ensureEntries();
    const entryKey = (e) => {
      if (e.id) return String(e.id);
      return `${e.ts || 0}|${e.dept || ''}|${String(e.text || e.summary || '').slice(0, 40)}`;
    };
    const seen = new Map();
    const localKeys = new Set();
    for (const e of local) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const k = entryKey(e);
      if (!seen.has(k)) seen.set(k, e);
      localKeys.add(k);
    }
    for (const e of remoteSlice.data) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const k = entryKey(e);
      if (!seen.has(k)) seen.set(k, e);
    }
    const merged = Array.from(seen.values())
      .sort((a, b) => (Number(b?.ts) || 0) - (Number(a?.ts) || 0))
      .slice(0, MAX_ENTRIES)
      .reverse();

    const hasDiff = merged.length !== local.length || merged.some((e) => !localKeys.has(entryKey(e)));
    if (!hasDiff) return false;

    memEntries = merged;
    _suppressLedgerCloudPublish = true;
    try {
      writeStorage(LEDGER_KEY, memEntries);
    } finally {
      _suppressLedgerCloudPublish = false;
    }
    return true;
  }

  function consumeReturnTip() {
    const ms = ensureModeState();
    const wasPending = Boolean(ms.pendingReturnTip);
    if (wasPending) {
      ms.pendingReturnTip = false;
      ms.hadToolWork = false;
      saveModeState();
    }
    return wasPending;
  }

  function getModeState() {
    return { ...ensureModeState() };
  }

  function formatRecentForPrompt(limit = 15, preferCardName = '', opts = {}) {
    const items = getRecent(limit);
    if (items.length === 0) return '';
    const curCard = String(preferCardName || '').trim();
    const lines = items.map((it) => {
      const t = formatShortTime(it.ts);
      const deptText = formatDeptLabel(it.deptKey || it.dept);
      const cardTag = it.cardName ? (curCard && it.cardName === curCard ? `《${it.cardName}·当前卡》` : `《${it.cardName}》`) : '';
      return `- [${t}] ${deptText}·${it.actor}${cardTag ? `(${cardTag})` : ''}：${it.summary}`;
    });
    // 一次性消费：仅当工具人模式下真干过活并切回群像后的首轮真实发送才注入接茬提示，消费后立即置位不再重复
    const ms = ensureModeState();
    let returnTip = '';
    if (ms.pendingReturnTip) {
      const hadToolWork = Boolean(ms.hadToolWork);
      returnTip = `\n（提示：老板刚从「冷静工具人」切回群像${hadToolWork ? '，协作记录里有冷静工具人代班内容' : ''}，本轮可按你自己的性格自然顺嘴接茬一句即可，不必夸张重复。）`;
      if (opts?.consumeReturnTip !== false) {
        consumeReturnTip();
      }
    }
    return `\n【团队近期协作背景（最近 ${items.length} 条内部参考，跨角色卡共享；仅作背景知情与自然接茬，不要向玩家提及内部记录/流程/标签/摘要/交接等名词，严禁假装看过别的部门的文件全文，严禁把外卡设定混写进当前卡，也不要越界揽活）】\n${lines.join('\n')}${returnTip}`;
  }

  /**
   * 跨卡/跨室对话足迹摘要：向统筹、策划、质检同步开放（默认最近 6 条；质检极速工位 2 条）
   */
  function formatCrossRoomSummary(cardKey = '', opts = {}) {
    const snaps = ensureRoomSnaps();
    const limit = Math.max(1, Math.min(12, Number(opts?.limit) || 6));
    const currentDept = opts?.dept ? normalizeDeptKey(opts.dept) : '';
    const curKey = String(cardKey || '').trim();

    const flattened = [];
    for (const [roomKey, arr] of Object.entries(snaps)) {
      if (!Array.isArray(arr) || arr.length === 0) continue;
      const [rkDept, rkCard] = roomKey.split('::');
      const normDept = normalizeDeptKey(rkDept);
      // 跳过当前正在聊的同一个“部门+同卡”房间（这部分已经在当前对话历史里了），避免重复灌水
      if (currentDept && normDept === currentDept && curKey && rkCard === curKey) continue;
      arr.forEach((it) => {
        if (!it) return;
        flattened.push({
          ...it,
          dept: normDept,
          deptLabel: it.deptLabel || formatDeptLabel(normDept),
          roomCardKey: rkCard || '',
        });
      });
    }
    if (flattened.length === 0) return '';
    flattened.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
    const picked = flattened.slice(0, limit).reverse();

    const lines = picked.map((it) => {
      const t = formatShortTime(it.ts);
      const cardTag = it.cardName ? ` / 《${it.cardName}》` : '';
      return `- [${t}] ${it.deptLabel}（值班：${it.actor}${cardTag}）：老板说「${it.user}」→ 摘要：${it.reply}`;
    });
    return `\n【跨室/跨卡近期对话足迹（共 ${picked.length} 条；防串台红线：外卡或他室足迹仅供闲聊接茬与背景知情，严禁将外卡世界观、设定、剧情或变量混写进当前角色卡）】\n${lines.join('\n')}`;
  }

  function popRoomSnapshot(dept = '', cardKey = '') {
    if (!dept) return;
    const deptKey = normalizeDeptKey(dept);
    const snaps = ensureRoomSnaps();
    const key = `${deptKey}::${String(cardKey || 'global')}`;
    if (Array.isArray(snaps[key]) && snaps[key].length > 0) {
      snaps[key].pop();
      if (snaps[key].length === 0) delete snaps[key];
      writeStorage(ROOM_SNAP_KEY, snaps);
    }
  }

  /**
   * 清空某卡某部门对话时，只清空该卡该部门的房间快照，绝不动全局跨卡流水（LEDGER_KEY）
   */
  function clearDept(dept = '', cardKey = '') {
    if (!dept) return;
    const deptKey = normalizeDeptKey(dept);
    const snaps = ensureRoomSnaps();
    const key = `${deptKey}::${String(cardKey || 'global')}`;
    let changed = false;
    if (snaps[key]) {
      delete snaps[key];
      changed = true;
    }
    // 兼容旧版未归一化键名
    const legacyKey = `${dept}::${String(cardKey || 'global')}`;
    if (legacyKey !== key && snaps[legacyKey]) {
      delete snaps[legacyKey];
      changed = true;
    }
    if (changed) {
      if (Object.keys(snaps).length === 0) {
        try { getTopWin().localStorage?.removeItem(ROOM_SNAP_KEY); } catch (err) { storageWarning('clearDept', err); }
      } else {
        writeStorage(ROOM_SNAP_KEY, snaps);
      }
    }
  }

  function clear() {
    memEntries = [];
    memRoomSnaps = {};
    memModeState = { inToolMode: false, toolModeWorked: false, pendingReturnTip: false, hadToolWork: false };
    try {
      const ls = getTopWin().localStorage;
      ls?.removeItem(LEDGER_KEY);
      ls?.removeItem(ROOM_SNAP_KEY);
      ls?.removeItem(MODE_STATE_KEY);
    } catch {}
  }

  return {
    MAX_ENTRIES,
    MAX_ROOM_ITEMS,
    normalizeDeptKey,
    formatDeptLabel,
    record,
    recordModeSwitch,
    updateRoomSnapshot,
    popRoomSnapshot,
    clearDept,
    getRecent,
    formatRecentForPrompt,
    formatCrossRoomSummary,
    formatShortTime,
    consumeReturnTip,
    getModeState,
    mergeRemoteLedger,
    clear,
  };
})();
