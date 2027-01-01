// ===== src/modules/undercurrent/undercurrentEngine.js =====
// 暗流·双视角群像导播引擎（v2.5.4）
// 职责：
// 1. 酒馆全链路监听与可靠静默注入（setExtensionPrompt Depth 0 + TavernHelper injectPrompts + CHAT_COMPLETION_PROMPT_READY 兜底，单轮阅后即焚）
// 2. 物理剥离历史 <undercurrent> 块防主角全知 + 前台默认折叠卡渲染 + Swipe/删楼幂等同步
// 3. 后台静默自动生成暗流（绝不污染策划对话气泡），写入独立暗流工作记录并同步给策划 AI 感知
// 4. 长期持久化暗流账本（IndexedDB + localStorage 双通道，无 TTL 过期，仅由玩家决定删除）
// 5. 策划对话框讨论内容一键「应用到暗流」与策划页「🌊 暗流」交互控制台

const MKW_Undercurrent = (() => {
  const PROMPT_KEY = 'moka_undercurrent_director';
  const CFG_KEY = 'mkw_undercurrent_cfg_v1';
  const STATE_PREFIX = 'mkw_undercurrent_state_v1::';
  const EXCLUDE_REGEX_TEXT = '<undercurrent[\\s\\S]*?<\\/undercurrent>';
  const MAX_WORK_LOGS = 80;
  const MAX_ACTIVE_THREADS = 12;

  const LENS_DEFS = [
    { id: 'indep_bio', name: '他者独立纪传', short: '独立纪传', desc: '配角或核心人物离开玩家视野后的独处、执念与暗中行动' },
    { id: 'social_echo', name: '事件余波与连锁', short: '事件余波', desc: '玩家过往言行在对方圈子、行业或环境中荡开的连锁反应' },
    { id: 'macro_trend', name: '局势暗流与博弈', short: '局势博弈', desc: '多阵营暗中洗牌，或职场/校园/家庭圈里的较劲与外部变故' },
    { id: 'mystery_puzzle', name: '多方拼图与变数', short: '拼图变数', desc: '多方各知一半真相、隐秘调查或突如其来的局势变数' },
    { id: 'street_life', name: '众生市井与旁观', short: '众生旁观', desc: '店员、邻居、同学、路人或底层小人物眼中的侧面切面' },
    { id: 'misread_gap', name: '错位误解与反差', short: '错位反差', desc: '基于信息差的脑补误判、嘴硬心软或暖心/酸涩反差行动' },
  ];

  const DEFAULT_UC_CFG = {
    enabled: false,
    mode: 'arc', // 'arc' | 'single'
    arcLength: 5, // 5 | 3
    triggerMode: 'auto', // 'auto' | 'manual'
    intervalFloors: 4,
    silentAutoRun: true,
    powerSaveCadence: false,
    arcCooldownRounds: 2,
    ledgerFactSheet: true,
    externalWorldbookSync: false,
    extWbCardPrefs: {},
    cardTakeoverPrefs: {},
    handoffArchive: true,
    deferOnIntimate: false,
    presetCompatMode: false,
    smartDefer: true,
    montageOnTimeSkip: true,
    unboxMode: 'blind', // 'blind' | 'preview'
    wordCountRange: '500-800', // '300-500' | '500-800' | '800-1200' | 'unlimited'
    protagRatio: 'balanced', // 'protag' | 'balanced' | 'world'
    lenses: LENS_DEFS.map((x) => x.id),
    contextSource: 'auto', // 'auto' | 'planner'
    physicalStrip: false,
    softSummaryBlock: true,
    ignoredConflictHash: '',
  };

  let ucCfg = null;
  let scopeStateCache = new Map();
  let currentScopeKey = '';
  let initialized = false;
  const UNIVERSAL_COT_SNIPPET = [
    '[幕后暗流思维链核检（通用 · 可缝合至任意主预设思考区）]',
    '规划本轮输出前，先扫描上下文是否存在「【暗流双视角导播」：',
    '1. 无导播单：标记 NONE，本轮严禁自行捏造或输出 <undercurrent> 标签。',
    '2. 有普通幕导播单：先结合本轮玩家走向、当下氛围与本幕时间节点自主判断是否适合切镜（若导播单含【肉戏顺延已开启】且本楼为亲密戏，直接判 DEFER）——',
    '   - 认为不宜切镜或前提失效：判 DEFER，不构思也不写 <undercurrent>，仅在整条回复最末尾输出 <!-- MKW_UC_DEFER: 20字内顺延理由 -->；',
    '   - 认为时机合适：判 ACT，先写足主线正文（严禁在标签外写“与此同时/另一边”等切镜引子），再于主线正文末尾、底部状态栏/总结/选项块之前独立成段输出 <undercurrent title="4-8字小标题" time="剧情内时间" summary="按导播单字数要求写全人物/地点/行动/局势变化/道具伏笔的电报式硬事实摘要，勿重复时间或写氛围描写">...</undercurrent>。',
    '3. 有交汇幕导播单：同样先自主判断前提与时机是否契合（遵守导播单中的顺延约束），适合则自然融入主线正文（不用 <undercurrent> 包裹）并在回复最末尾附带 <!-- MKW_UC_DONE: 电报式完整硬事实摘要 -->；不宜则顺延并附带 <!-- MKW_UC_DEFER: 20字内顺延理由 -->。',
  ].join('\n');

  function getCheckedLensDefs(c = getConfig()) {
    const ids = Array.isArray(c?.lenses) ? c.lenses : [];
    const matched = LENS_DEFS.filter((l) => ids.includes(l.id));
    return matched.length > 0 ? matched : LENS_DEFS.slice();
  }

  function normalizeLensToCheckedPool(rawLens, c = getConfig()) {
    const pool = getCheckedLensDefs(c);
    const s = String(rawLens || '').trim();
    if (!s) return pool[0].name;
    const exact = pool.find((l) => l.name === s || l.short === s || l.id === s);
    if (exact) return exact.name;
    const partial = pool.find((l) => s.includes(l.short) || s.includes(l.name) || l.name.includes(s));
    if (partial) return partial.name;
    return pool[0].name;
  }

  function getActiveExtWorldbookState(c = getConfig()) {
    const curBook = getExternalWorldbookName();
    const active = Boolean(curBook && isExtWbEnabledForBook(curBook, c) && extWbSyncHealthy && extWbActiveBookName === curBook);
    return { active, bookName: active ? curBook : '' };
  }

  function isExtWorldbookPresentInContext(fullText, bookName) {
    const txt = String(fullText || '');
    const bn = String(bookName || '').trim();
    if (!txt || !bn) return false;
    return txt.indexOf(bn) >= 0 || txt.indexOf('[幕后暗流') >= 0;
  }

  let isGeneratingDirector = false;
  let directorAbortCtrl = null;
  let directorRunSeq = 0;
  let directorTriggerSource = '';
  let lastGenReqAt = new Map();
  let activeSubView = 'ledger'; // 'ledger' | 'logs'
  let listenerCleanups = [];
  let hostObserver = null;
  let lastEventGuard = new Map();
  let lastInjectedSig = '';
  let extWbSyncHealthy = false;
  let extWbActiveBookName = '';
  let extWbSyncTimer = null;
  let extWbSyncInFlight = false;
  let extWbSyncPendingOpts = null;
  const lastExtWbSyncSigMap = new Map();
  const extWbExistCache = new Map();
  let extWbScanInFlightBook = '';
  let pendingWbCreateConfirmBook = '';
  let boundModalRef = null;
  let busUnsub = null;
  let pendingClearConfirmKey = '';
  let pendingClearConfirmUntil = 0;
  let consumeCheckTimer = null;
  let beautifyDomTimer = null;
  let revealedSpoilerId = '';
  let wbPanelExpanded = false;
  let advPanelOpen = false;
  let tokenBreakdownOpen = false;
  let ucCtxEstimateCache = null;
  let ucCtxEstimateInFlight = false;
  const WB_PANEL_H_KEY = 'mkw_wb_panel_h_v1';

  function safeNow() { return Date.now(); }
  function uid(prefix = 'uc') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }
  function escHtml(s) {
    return typeof esc === 'function' ? esc(s) : String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function notifyToast(msg) {
    try { if (typeof showToast === 'function') showToast(msg); } catch {}
  }
  function emitChanged(detail = {}) {
    try {
      if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.emit === 'function') {
        MKW_EventBus.emit('undercurrent:changed', { scopeKey: getScopeKey(), ...detail });
      }
    } catch {}
  }

  function getScopeKey() {
    let cardKey = 'global';
    try {
      if (typeof getChatSessionCardKey === 'function') cardKey = String(getChatSessionCardKey() || 'global').trim() || 'global';
      else if (typeof getCurrentCharInfo === 'function') cardKey = String(getCurrentCharInfo()?.name || 'global').trim() || 'global';
    } catch {}
    let chatId = 'default';
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const rawChat = ctx?.chatId || ctx?.chat_metadata?.chat_id || (typeof getTopWin === 'function' ? getTopWin()?.this_chid : '') || 'default';
      chatId = String(rawChat || 'default').replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_').slice(0, 64) || 'default';
    } catch {}
    return `${cardKey}::${chatId}`;
  }

  // ==================== 专属角色卡暗流接口（工坊 2.7.11） ====================
  const CARD_BRIDGE_PROTOCOL = 'mkw-card-bridge/v1';
  const CARD_UC_SPEC_MARK = '[MKW_UC_SPEC]';
  const CARD_UC_FALLBACK_MARK = '[MKW_UC_FALLBACK]';
  let cardBridgeIfaceCache = { key: '', ts: 0, info: null };
  let cardBridgeSpecCache = { key: '', ts: 0, data: null };
  const cardBridgeAdapters = new Map();
  const cardBridgeChangeHandlers = new Set();
  let cardBridgeApiRef = null;
  const cardBridgeLastEffectiveByScope = new Map();

  function getCardBridgePrefKey() {
    try {
      const info = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : null;
      const ch = info?.char;
      return String(ch?.avatar || info?.name || '').trim() || 'global';
    } catch {
      return 'global';
    }
  }

  function readCardBridgeMeta() {
    try {
      if (typeof MKW_VariableBridge === 'undefined' || typeof MKW_VariableBridge.peekVariables !== 'function') return null;
      const snap = MKW_VariableBridge.peekVariables(-1);
      const candidates = [snap?.messageVars?.stat_data, snap?.helperVars?.stat_data, snap?.chatVars?.stat_data];
      for (const sd of candidates) {
        const meta = sd?._mkw_card_meta;
        if (meta && typeof meta === 'object' && meta.protocol === CARD_BRIDGE_PROTOCOL) {
          return { ...meta, source: 'stat_data' };
        }
      }
    } catch {}
    return null;
  }

  function readCardBridgeManifest() {
    try {
      const topWin = getTopWin();
      const m = topWin?.__MKW_CARD_MANIFEST__;
      if (m && typeof m === 'object' && m.protocol === CARD_BRIDGE_PROTOCOL) {
        return { ...m, source: 'manifest' };
      }
    } catch {}
    return null;
  }

  function scanCardScriptsForBridge() {
    try {
      if (typeof inspectCurrentCharacterCard !== 'function') return null;
      const info = inspectCurrentCharacterCard();
      const scripts = Array.isArray(info?.helperScripts) ? info.helperScripts : [];
      for (const s of scripts) {
        const content = String(s?.content || '');
        if (!content) continue;
        if (content.includes(CARD_BRIDGE_PROTOCOL) || content.includes('__MKW_CARD_MANIFEST__')) {
          const m = content.match(/card_id\s*:\s*['"]([^'"]+)['"]/);
          return {
            protocol: CARD_BRIDGE_PROTOCOL,
            card_id: m ? m[1] : '',
            undercurrent_takeover: /undercurrent_takeover\s*:\s*true/.test(content),
            source: 'script',
          };
        }
      }
    } catch {}
    return null;
  }

  function detectCardBridgeInterface() {
    const key = getScopeKey();
    const now = Date.now();
    if (cardBridgeIfaceCache.info && cardBridgeIfaceCache.key === key && now - cardBridgeIfaceCache.ts < 1500) {
      return cardBridgeIfaceCache.info;
    }
    const meta = readCardBridgeMeta();
    const manifest = readCardBridgeManifest();
    let iface = null;
    // 当前角色卡自己的桥接脚本最可信：__MKW_CARD_MANIFEST__ 和 stat_data._mkw_card_meta 都可能是上一张卡/旧脚本的残留。
    const script = scanCardScriptsForBridge();
    if (script) {
      const sameCardMeta = Boolean(meta && (!script.card_id || !meta.card_id || String(meta.card_id) === String(script.card_id)));
      iface = {
        detected: true,
        allowsTakeover: sameCardMeta ? (meta.undercurrent_takeover !== false) : (script.undercurrent_takeover !== false),
        cardId: String(script.card_id || (manifest && manifest.card_id) || (meta && meta.card_id) || ''),
        protocol: script.protocol,
        source: script.source,
      };
    }
    if (!iface && cardBridgeSpecCache.data && cardBridgeSpecCache.key === key && String(cardBridgeSpecCache.data.specText || '').trim()) {
      iface = {
        detected: true,
        allowsTakeover: true,
        cardId: String(cardBridgeSpecCache.data.cardId || ''),
        protocol: CARD_BRIDGE_PROTOCOL,
        source: 'spec',
      };
    }
    // 只有宿主读不到角色卡脚本时，才退回 meta/manifest；正常环境不走这里，避免切卡残留误识别。
    if (!iface && typeof inspectCurrentCharacterCard !== 'function') {
      const fallback = meta || manifest;
      if (fallback) {
        iface = {
          detected: true,
          allowsTakeover: fallback.undercurrent_takeover !== false,
          cardId: String(fallback.card_id || ''),
          protocol: fallback.protocol,
          source: fallback.source,
        };
      }
    }
    if (!iface) {
      iface = { detected: false, allowsTakeover: false, cardId: '', protocol: '', source: '' };
    }
    cardBridgeIfaceCache = { key, ts: now, info: iface };
    return iface;
  }

  function getCardTakeoverState() {
    const c = getConfig();
    const iface = detectCardBridgeInterface();
    const cardId = String(iface.cardId || '');
    const fallbackKey = getCardBridgePrefKey();
    const prefs = c.cardTakeoverPrefs || {};
    const hasCardKey = Boolean(cardId && Object.prototype.hasOwnProperty.call(prefs, cardId));
    const hasFallbackKey = Object.prototype.hasOwnProperty.call(prefs, fallbackKey);
    const prefKey = hasCardKey ? cardId : (hasFallbackKey ? fallbackKey : (cardId || fallbackKey));
    const playerTakeover = iface.detected ? Boolean(prefs[prefKey]) : false;
    const enabled = Boolean(c.enabled);
    const allowsTakeover = Boolean(iface.detected && iface.allowsTakeover);
    const effective = Boolean(allowsTakeover && playerTakeover && enabled);
    let reason = 'effective';
    if (!iface.detected) reason = 'no_interface';
    else if (!iface.allowsTakeover) reason = 'card_disallows';
    else if (!playerTakeover) reason = 'player_unchecked';
    else if (!enabled) reason = 'workshop_disabled';
    return {
      enabled,
      detected: Boolean(iface.detected),
      cardId: String(iface.cardId || ''),
      prefKey,
      protocol: iface.protocol || '',
      allowsTakeover,
      playerTakeover,
      effective,
      reason,
      source: iface.source || '',
    };
  }

  function cardEntriesToList(entries) {
    if (!entries) return [];
    if (Array.isArray(entries)) return entries.filter(Boolean);
    if (typeof entries === 'object') return Object.values(entries).filter(Boolean);
    return [];
  }

  function isUcSpecEntry(e) {
    if (!e) return false;
    const title = String(e.comment || e.name || '').trim();
    if (title.includes(CARD_UC_SPEC_MARK)) return true;
    const head = String(e.content || '').split(/\r?\n/).slice(0, 3).join('\n');
    return /^\s*@@mkw_uc_spec\b/m.test(head);
  }

  function isUcFallbackEntry(e) {
    if (!e) return false;
    const title = String(e.comment || e.name || '').trim();
    if (title.includes(CARD_UC_FALLBACK_MARK)) return true;
    const content = String(e.content || '');
    const head = content.split(/\r?\n/).slice(0, 3).join('\n');
    if (/^\s*@@mkw_uc_fallback\b/m.test(head)) return true;
    return title.includes('群像') && title.includes('暗流') && content.includes('mkw_undercurrent_active');
  }

  async function ensureCardSpecScan() {
    const key = getScopeKey();
    const now = Date.now();
    if (cardBridgeSpecCache.data && cardBridgeSpecCache.key === key && now - cardBridgeSpecCache.ts < 10000) {
      return cardBridgeSpecCache.data;
    }
    const defs = [];
    try {
      const info = getCurrentCharInfo();
      if (info?.boundBook && typeof loadWorldbookData === 'function') {
        try {
          const bd = await loadWorldbookData(info.boundBook);
          cardEntriesToList(bd?.entries).forEach((e) => defs.push({ ...e, _src: 'bound' }));
        } catch {}
      }
      const ch = info?.char;
      const embedded = ch?.data?.character_book?.entries ?? ch?.character_book?.entries;
      cardEntriesToList(embedded).forEach((e) => defs.push({ ...e, _src: 'embedded' }));
    } catch {}
    const seen = new Set();
    const specParts = [];
    const fallbackTitles = new Set();
    const fallbackUids = new Set();
    let specSource = '';
    for (const e of defs) {
      const title = String(e.comment || e.name || '').trim();
      const content = String(e.content || '');
      const sig = `${title}::${content.slice(0, 200)}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      if (isUcSpecEntry(e)) {
        if (content.trim()) specParts.push(content.trim());
        if (!specSource) specSource = e._src === 'bound' ? 'bound_worldbook' : 'card_character_book';
      }
      if (isUcFallbackEntry(e)) {
        if (title) fallbackTitles.add(title);
        if (e.uid !== undefined && e.uid !== null && Number.isFinite(Number(e.uid))) fallbackUids.add(Number(e.uid));
      }
    }
    const data = {
      specText: specParts.join('\n\n---\n\n'),
      specSource,
      fallbackTitles: Array.from(fallbackTitles),
      fallbackUids: Array.from(fallbackUids),
      cardId: String(readCardBridgeMeta()?.card_id || readCardBridgeManifest()?.card_id || ''),
    };
    cardBridgeSpecCache = { key, ts: Date.now(), data };
    return data;
  }

  function readCardStatData() {
    try {
      if (typeof MKW_VariableBridge === 'undefined' || typeof MKW_VariableBridge.peekVariables !== 'function') return null;
      const snap = MKW_VariableBridge.peekVariables(-1);
      return snap?.messageVars?.stat_data || snap?.helperVars?.stat_data || snap?.chatVars?.stat_data || null;
    } catch {
      return null;
    }
  }

  async function collectCardLiveVarsText() {
    const iface = detectCardBridgeInterface();
    const adapter = cardBridgeAdapters.get(String(iface.cardId || ''));
    if (adapter && typeof adapter.getDirectorSnapshot === 'function') {
      try {
        const snap = await adapter.getDirectorSnapshot();
        if (snap && typeof snap === 'object') return JSON.stringify(snap);
        if (typeof snap === 'string' && snap.trim()) return snap.trim();
      } catch {}
    }
    const stat = readCardStatData();
    if (!stat || typeof stat !== 'object') return '';
    try {
      const clone = JSON.parse(JSON.stringify(stat));
      if (clone && typeof clone === 'object') {
        delete clone._mkw_card_meta;
        delete clone._mkw_runtime;
      }
      return JSON.stringify(clone);
    } catch {
      return '';
    }
  }

  function buildHandoffArchive(st) {
    if (!st || typeof st !== 'object') return '';
    const active = Array.isArray(st.ledger?.activeThreads) ? st.ledger.activeThreads : [];
    const milestones = Array.isArray(st.ledger?.milestones) ? st.ledger.milestones : [];
    const arcHist = Array.isArray(st.arcHistory) ? st.arcHistory : [];
    const lines = [];
    lines.push('【幕后工坊暗流交接档案 · 只读 · 工坊已关闭】');
    lines.push('以下为工坊接管期间已经在世界暗处发生/已埋伏笔的场外事实；工坊暗流已关闭，由本卡自带群像接手。请以此为基础继续，不得与之矛盾。');
    if (active.length || milestones.length || arcHist.length) {
      if (active.length) {
        lines.push('【进行中/待揭晓】');
        active.slice(0, 12).forEach((t) => {
          lines.push(`- [${t.status || '进行中'}] ${t.title || '未命名'}：${String(t.summary || '').slice(0, 200)}${t.anchor ? `（锚点：${t.anchor}）` : ''}`);
        });
      }
      if (milestones.length) {
        lines.push('【已定型】');
        milestones.slice(-6).forEach((m) => {
          lines.push(`- ${m.title || '未命名'}：${String(m.summary || '').slice(0, 200)}`);
        });
      }
      if (arcHist.length) {
        lines.push('【本卷已实写】');
        arcHist.slice(-5).forEach((h) => {
          lines.push(`- 第${h.beatIndex || '?'}幕《${h.title || '暗流'}》：${String(h.summary || '').slice(0, 200)}`);
        });
      }
    } else {
      const chat = getStChatArray();
      const recent = [];
      for (let i = chat.length - 1; i >= 0 && recent.length < 6; i--) {
        const det = getDetachedUndercurrent(chat[i]);
        if (det && (det.summary || det.body)) recent.push(det);
      }
      if (recent.length === 0) return '';
      lines.push('【最近已落盘暗流】');
      recent.reverse().forEach((d) => {
        lines.push(`- 《${d.title || '幕间'}》：${String(d.summary || d.body || '').slice(0, 160)}`);
      });
    }
    lines.push('【边界】');
    lines.push('- 主角本人仍不得凭空知晓未揭晓内容；只有正文出现合理渠道时才可揭示。');
    lines.push('- 本档案是关闭时的快照；若之后正文或本卡变量已揭示/改变其中事件，以后者为准。');
    lines.push('- 请按本卡规则，将其中影响正史的事件补记到 world.diverged_nodes / world.npc_states；未揭晓的保持幕后。');
    return lines.join('\n');
  }

  async function deliverHandoffArchive(st) {
    const archive = buildHandoffArchive(st);
    if (!archive) return { ok: false, reason: 'empty' };
    const iface = detectCardBridgeInterface();
    const adapter = cardBridgeAdapters.get(String(iface.cardId || ''));
    if (adapter && typeof adapter.applyHandoffArchive === 'function') {
      try {
        await adapter.applyHandoffArchive(archive);
        return { ok: true, via: 'adapter' };
      } catch (err) {
        console.warn('[幕后工坊·暗流] 卡侧交接档案写入失败，尝试变量桥回退:', err);
      }
    }
    try {
      const snap = typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.peekVariables === 'function'
        ? MKW_VariableBridge.peekVariables(-1)
        : null;
      const stat = snap?.messageVars?.stat_data || snap?.helperVars?.stat_data || snap?.chatVars?.stat_data;
      if (!stat || typeof stat !== 'object') return { ok: false, reason: 'no_stat_data' };
      const next = JSON.parse(JSON.stringify(stat));
      if (!next.world || typeof next.world !== 'object') next.world = {};
      next.world.uc_archive = archive;
      if (typeof MKW_VariableBridge.patchVariables === 'function') {
        MKW_VariableBridge.patchVariables({ stat_data: next }, { replaceStatData: true, createSnapshot: false });
        return { ok: true, via: 'variable_bridge' };
      }
    } catch (err) {
      console.warn('[幕后工坊·暗流] 变量桥交接档案写入失败:', err);
    }
    return { ok: false, reason: 'no_adapter' };
  }

  function registerCardAdapter(adapter) {
    if (!adapter || typeof adapter !== 'object') return false;
    const id = String(adapter.card_id || adapter.cardId || '').trim();
    if (!id) return false;
    cardBridgeAdapters.set(id, adapter);
    try {
      if (typeof adapter.onUndercurrentStateChange === 'function') adapter.onUndercurrentStateChange(getCardTakeoverState());
    } catch {}
    return true;
  }

  function unregisterCardAdapter(cardId) {
    cardBridgeAdapters.delete(String(cardId || ''));
  }

  function invalidateCardBridgeCache() {
    cardBridgeIfaceCache = { key: '', ts: 0, info: null };
    cardBridgeSpecCache = { key: '', ts: 0, data: null };
  }

  function installCardBridge() {
    let topWin;
    try { topWin = getTopWin(); } catch { topWin = window; }
    if (!topWin) return;
    const api = {
      version: '1.0',
      protocol: CARD_BRIDGE_PROTOCOL,
      isUndercurrentActive: () => getCardTakeoverState().effective,
      getTakeoverState: () => getCardTakeoverState(),
      registerCardAdapter,
      unregisterCardAdapter,
      onChange: (handler) => {
        if (typeof handler !== 'function') return () => {};
        cardBridgeChangeHandlers.add(handler);
        return () => cardBridgeChangeHandlers.delete(handler);
      },
      notifyCardEvent: () => {},
    };
    try { topWin.MKW_WorkshopBridge = api; } catch {}
    cardBridgeApiRef = api;
    try {
      const CE = topWin.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null);
      if (CE && typeof topWin.dispatchEvent === 'function') {
        topWin.dispatchEvent(new CE('mkw-workshop:bridge-ready', { detail: { protocol: CARD_BRIDGE_PROTOCOL } }));
      }
    } catch {}
  }

  function notifyCardBridgeDetached() {
    let state = null;
    try { state = { ...getCardTakeoverState(), effective: false, reason: 'dispose' }; } catch { state = { effective: false, reason: 'dispose' }; }
    try {
      for (const h of Array.from(cardBridgeChangeHandlers)) {
        try { h(state); } catch {}
      }
    } catch {}
    try {
      for (const a of cardBridgeAdapters.values()) {
        try { if (typeof a.onUndercurrentStateChange === 'function') a.onUndercurrentStateChange(state); } catch {}
      }
    } catch {}
    try {
      const topWin = getTopWin();
      const CE = topWin?.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null);
      if (topWin && CE && typeof topWin.dispatchEvent === 'function') {
        topWin.dispatchEvent(new CE('mkw-workshop:undercurrent-state', { detail: state }));
      }
    } catch {}
  }

  function disposeCardBridge() {
    const api = cardBridgeApiRef;
    cardBridgeApiRef = null;
    try {
      const topWin = getTopWin();
      if (topWin && topWin.MKW_WorkshopBridge === api) delete topWin.MKW_WorkshopBridge;
    } catch {}
    cardBridgeAdapters.clear();
    cardBridgeChangeHandlers.clear();
    cardBridgeLastEffectiveByScope.clear();
  }

  function emitCardBridgeState(reason = '') {
    const state = getCardTakeoverState();
    const scopeKey = getScopeKey();
    const prev = cardBridgeLastEffectiveByScope.has(scopeKey) ? cardBridgeLastEffectiveByScope.get(scopeKey) : null;
    cardBridgeLastEffectiveByScope.set(scopeKey, state.effective);
    try {
      for (const h of Array.from(cardBridgeChangeHandlers)) {
        try { h(state); } catch {}
      }
    } catch {}
    try {
      const adapter = cardBridgeAdapters.get(String(state.cardId || ''));
      if (adapter && typeof adapter.onUndercurrentStateChange === 'function') adapter.onUndercurrentStateChange(state);
    } catch {}
    try {
      const topWin = getTopWin();
      const CE = topWin?.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null);
      if (topWin && CE && typeof topWin.dispatchEvent === 'function') {
        topWin.dispatchEvent(new CE('mkw-workshop:undercurrent-state', { detail: state }));
      }
    } catch {}
    const isUserAction = reason === 'config' || reason === 'takeover_pref';
    if (isUserAction && prev === true && state.effective === false) {
      const st = getScopeState(scopeKey);
      if (st) {
        if (st.pendingDirective && (st.pendingDirective.status === 'armed' || st.pendingDirective.status === 'injected')) {
          st.pendingDirective.status = 'draft';
          saveScopeState(st);
        }
        if (getConfig().handoffArchive !== false) {
          deliverHandoffArchive(st).then((r) => {
            if (r.ok) notifyToast('📗 已将工坊暗流交接档案交给角色卡');
            else if (r.reason && r.reason !== 'empty') notifyToast('⚠️ 暗流交接档案写入失败：' + r.reason);
          }).catch(() => {});
        }
        syncInjectionChannel();
      }
    }
    if (isUserAction && (prev === false || prev === null) && state.effective === true) {
      const st = getScopeState(scopeKey);
      if (st) {
        st.reconcileNeeded = true;
        saveScopeState(st);
      }
      notifyToast('🌊 已启用对本卡的暗流接管');
    }
    return state;
  }

  function normalizeUcCfg(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = { ...DEFAULT_UC_CFG, ...src };
    out.enabled = Boolean(out.enabled);
    out.mode = out.mode === 'single' ? 'single' : 'arc';
    out.arcLength = Number(out.arcLength) === 3 ? 3 : 5;
    out.triggerMode = out.triggerMode === 'manual' ? 'manual' : 'auto';
    out.intervalFloors = Math.max(1, Math.min(30, Math.round(Number(out.intervalFloors) || 4)));
    out.silentAutoRun = out.silentAutoRun !== false;
    out.powerSaveCadence = Boolean(out.powerSaveCadence);
    const cdRaw = Number(out.arcCooldownRounds);
    out.arcCooldownRounds = Number.isFinite(cdRaw) ? Math.max(0, Math.min(10, Math.round(cdRaw))) : 2;
    out.ledgerFactSheet = out.ledgerFactSheet !== false;
    out.externalWorldbookSync = Boolean(out.externalWorldbookSync);
    const rawCardPrefs = src.extWbCardPrefs && typeof src.extWbCardPrefs === 'object' && !Array.isArray(src.extWbCardPrefs)
      ? src.extWbCardPrefs
      : {};
    const cleanedCardPrefs = {};
    Object.keys(rawCardPrefs).forEach((k) => {
      const nk = String(k || '').trim();
      if (nk) cleanedCardPrefs[nk] = Boolean(rawCardPrefs[k]);
    });
    out.extWbCardPrefs = cleanedCardPrefs;
    const rawTakeoverPrefs = src.cardTakeoverPrefs && typeof src.cardTakeoverPrefs === 'object' && !Array.isArray(src.cardTakeoverPrefs)
      ? src.cardTakeoverPrefs
      : {};
    const cleanedTakeoverPrefs = {};
    Object.keys(rawTakeoverPrefs).forEach((k) => {
      const nk = String(k || '').trim();
      if (nk) cleanedTakeoverPrefs[nk] = Boolean(rawTakeoverPrefs[nk]);
    });
    out.cardTakeoverPrefs = cleanedTakeoverPrefs;
    out.handoffArchive = out.handoffArchive !== false;
    out.deferOnIntimate = Boolean(out.deferOnIntimate);
    out.presetCompatMode = Boolean(out.presetCompatMode);
    if (Object.prototype.hasOwnProperty.call(out, 'tagWhitelistPatchEnabled')) delete out.tagWhitelistPatchEnabled;
    out.smartDefer = out.smartDefer !== false;
    out.montageOnTimeSkip = out.montageOnTimeSkip !== false;
    out.unboxMode = out.unboxMode === 'preview' ? 'preview' : 'blind';
    out.wordCountRange = ['300-500', '500-800', '800-1200', 'unlimited'].includes(out.wordCountRange) ? out.wordCountRange : '500-800';
    out.protagRatio = ['protag', 'balanced', 'world'].includes(out.protagRatio) ? out.protagRatio : 'balanced';
    const validLensIds = new Set(LENS_DEFS.map((x) => x.id));
    const cleanedLenses = Array.isArray(out.lenses) ? out.lenses.filter((id) => validLensIds.has(id)) : [];
    out.lenses = cleanedLenses.length > 0 ? Array.from(new Set(cleanedLenses)) : LENS_DEFS.map((x) => x.id);
    out.contextSource = out.contextSource === 'planner' ? 'planner' : 'auto';
    out.physicalStrip = Boolean(out.physicalStrip);
    out.softSummaryBlock = out.softSummaryBlock !== false;
    out.ignoredConflictHash = String(out.ignoredConflictHash || '');
    return out;
  }

  function createEmptyScopeState(scopeKey) {
    return {
      version: 1,
      scopeKey,
      updatedAt: safeNow(),
      // 长期暗流账本：永不自动过期删除，仅由玩家手动删除或结案归档
      ledger: {
        activeThreads: [],
        milestones: [],
      },
      // 独立暗流工作记录：与策划对话框 chatHistory 彻底隔离，但策划 AI 完整可见
      workLogs: [],
      // 长线卷轴队列（5 幕或 3 幕）
      queue: null,
      // 本卷已演历史（绑定 floorIndex + swipeId，用于本地直拼前情 & Swipe/删楼回滚）
      arcHistory: [],
      // 当前武装或待预览的导播单
      pendingDirective: null,
      // 最近一次消费的楼层记录（用于 Swipe 重摇检测）
      lastConsumed: null,
      // 楼层计数状态
      floorState: {
        lastCheckFloor: 0,
        lastAiFloor: 0,
        lastProcessedSig: '',
        totalTriggered: 0,
      },
      // 外挂世界书固定槽位映射（volumeKey -> uid 1..60，删卷只清空不挪位，防止第三方插件勾选错位）
      extWbSlotMap: {},
      // 工坊接管从关→开时，下一次导播需要与角色卡自带群像期间的变化对账
      reconcileNeeded: false,
    };
  }

  function normalizeScopeState(raw, scopeKey) {
    const base = createEmptyScopeState(scopeKey);
    if (!raw || typeof raw !== 'object') return base;
    const out = { ...base, ...raw, scopeKey };
    out.ledger = {
      activeThreads: Array.isArray(raw.ledger?.activeThreads) ? raw.ledger.activeThreads : [],
      milestones: Array.isArray(raw.ledger?.milestones) ? raw.ledger.milestones : [],
    };
    out.workLogs = Array.isArray(raw.workLogs) ? raw.workLogs.slice(-MAX_WORK_LOGS) : [];
    out.arcHistory = Array.isArray(raw.arcHistory) ? raw.arcHistory : [];
    out.queue = raw.queue && typeof raw.queue === 'object' && Array.isArray(raw.queue.beats) ? raw.queue : null;
    out.pendingDirective = raw.pendingDirective && typeof raw.pendingDirective === 'object' ? raw.pendingDirective : null;
    out.lastConsumed = raw.lastConsumed && typeof raw.lastConsumed === 'object' ? raw.lastConsumed : null;
    out.floorState = { ...base.floorState, ...(raw.floorState && typeof raw.floorState === 'object' ? raw.floorState : {}) };
    out.extWbSlotMap = (raw.extWbSlotMap && typeof raw.extWbSlotMap === 'object' && !Array.isArray(raw.extWbSlotMap))
      ? { ...raw.extWbSlotMap }
      : {};
    out.reconcileNeeded = Boolean(raw.reconcileNeeded);
    return out;
  }

  // ==================== 双通道持久化（IndexedDB kv_config + localStorage 同步镜像，无 TTL 过期） ====================
  async function idbReadKv(key) {
    try {
      if (typeof openLocalDB !== 'function') return null;
      const db = await openLocalDB();
      if (!db || !db.objectStoreNames?.contains('kv_config')) return null;
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction('kv_config', 'readonly');
          const req = tx.objectStore('kv_config').get(key);
          req.onsuccess = () => resolve(req.result?.value ?? null);
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
    } catch { return null; }
  }

  async function idbWriteKv(key, value) {
    try {
      if (typeof openLocalDB !== 'function') return false;
      const db = await openLocalDB();
      if (!db || !db.objectStoreNames?.contains('kv_config')) return false;
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction('kv_config', 'readwrite');
          tx.objectStore('kv_config').put({ key, value, updatedAt: safeNow() });
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch { resolve(false); }
      });
    } catch { return false; }
  }

  function lsReadJson(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch { return null; }
  }

  function lsWriteJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch { return false; }
  }

  function getConfig() {
    if (!ucCfg) {
      ucCfg = normalizeUcCfg(lsReadJson(CFG_KEY));
    }
    return ucCfg;
  }

  function updateConfig(mutator) {
    const cur = { ...getConfig() };
    const next = typeof mutator === 'function' ? (mutator(cur) || cur) : { ...cur, ...(mutator || {}) };
    ucCfg = normalizeUcCfg(next);
    lsWriteJson(CFG_KEY, ucCfg);
    idbWriteKv(CFG_KEY, ucCfg).catch(() => {});
    const curWbBook = getExternalWorldbookName();
    if (!ucCfg.enabled || !ucCfg.ledgerFactSheet || !isExtWbEnabledForBook(curWbBook, ucCfg)) {
      extWbSyncHealthy = false;
    }
    syncInjectionChannel();
    scheduleExternalWorldbookSync(80, { force: true });
    invalidateCardBridgeCache();
    emitCardBridgeState('config');
    emitChanged({ reason: 'config' });
    return ucCfg;
  }

  function getScopeState(scopeKey = getScopeKey()) {
    if (scopeStateCache.has(scopeKey)) return scopeStateCache.get(scopeKey);
    const lsRaw = lsReadJson(STATE_PREFIX + scopeKey);
    const st = normalizeScopeState(lsRaw, scopeKey);
    scopeStateCache.set(scopeKey, st);
    return st;
  }

  function saveScopeState(st, opts = {}) {
    if (!st || !st.scopeKey) return st;
    st.updatedAt = safeNow();
    scopeStateCache.set(st.scopeKey, st);
    lsWriteJson(STATE_PREFIX + st.scopeKey, st);
    idbWriteKv(STATE_PREFIX + st.scopeKey, st).catch(() => {});
    if (!opts || !opts.skipExtWbSync) {
      scheduleExternalWorldbookSync(260);
    }
    return st;
  }

  async function hydrateFromIdb(scopeKey = getScopeKey()) {
    try {
      const idbCfg = await idbReadKv(CFG_KEY);
      if (idbCfg && typeof idbCfg === 'object') {
        const mergedCfg = normalizeUcCfg({ ...lsReadJson(CFG_KEY), ...idbCfg });
        ucCfg = mergedCfg;
        lsWriteJson(CFG_KEY, ucCfg);
      }
      const idbSt = await idbReadKv(STATE_PREFIX + scopeKey);
      if (idbSt && typeof idbSt === 'object') {
        const cur = getScopeState(scopeKey);
        if ((Number(idbSt.updatedAt) || 0) > (Number(cur.updatedAt) || 0)) {
          const norm = normalizeScopeState(idbSt, scopeKey);
          scopeStateCache.set(scopeKey, norm);
          lsWriteJson(STATE_PREFIX + scopeKey, norm);
        }
      }
      if (getConfig().physicalStrip) migrateLegacyUndercurrentsInChat();
      else restoreDetachedUndercurrentsInChat();
      syncInjectionChannel();
      scheduleExternalWorldbookSync(160);
      invalidateCardBridgeCache();
      emitCardBridgeState('hydrate');
      emitChanged({ reason: 'hydrate' });
    } catch {}
  }

  function formatBeatOrdinal(beatIndex) {
    const n = Number(beatIndex) || 1;
    return n <= 1 ? '首幕' : `第${n}幕`;
  }

  const hostRedrawSuppressUntil = new Map();
  function markHostRedraw(floor, ttlMs = 1800) {
    const fl = Number(floor);
    if (!Number.isInteger(fl) || fl < 0) return;
    hostRedrawSuppressUntil.set(fl, Date.now() + Math.max(300, Number(ttlMs) || 1800));
  }
  function isHostRedrawSuppressed(floor) {
    const fl = Number(floor);
    if (!Number.isInteger(fl) || fl < 0) return false;
    const until = hostRedrawSuppressUntil.get(fl) || 0;
    if (!until) return false;
    if (Date.now() <= until) return true;
    hostRedrawSuppressUntil.delete(fl);
    return false;
  }

  function sanitizeLogDiffItems(rawItems) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
    const pickSnap = (s) => {
      if (!s || typeof s !== 'object') return null;
      return {
        title: String(s.title || '').trim().slice(0, 48),
        isConvergence: Boolean(s.isConvergence),
        directorText: String(s.directorText || '').trim().slice(0, 600),
      };
    };
    return rawItems.slice(0, 8).map((it) => ({
      beatIndex: Number(it?.beatIndex) || 1,
      before: pickSnap(it?.before),
      after: pickSnap(it?.after),
    })).filter((it) => it.before || it.after);
  }

  function appendWorkLog(st, { kind = 'auto', title = '', summary = '', detail = '', diffItems = null, floorIndex = null } = {}) {
    if (!st) return;
    if (!Array.isArray(st.workLogs)) st.workLogs = [];
    const cleanDiff = sanitizeLogDiffItems(diffItems);
    const entry = {
      id: uid('log'),
      ts: safeNow(),
      kind, // 'auto' | 'manual' | 'planner_apply' | 'consumed' | 'inspect' | 'rollback'
      title: String(title || '').trim().slice(0, 80),
      summary: String(summary || '').trim().slice(0, 260),
      detail: String(detail || '').trim().slice(0, 1200),
      floorIndex: Number.isInteger(floorIndex) ? floorIndex : getLatestAiFloorInfo().floorIndex,
    };
    if (cleanDiff.length > 0) entry.diffItems = cleanDiff;
    st.workLogs.push(entry);
    if (st.workLogs.length > MAX_WORK_LOGS) {
      st.workLogs = st.workLogs.slice(-MAX_WORK_LOGS);
    }
  }

  // ==================== 酒馆状态读取与标签解析（零正则后行断言） ====================
  function getStChatArray() {
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      if (Array.isArray(ctx?.chat)) return ctx.chat;
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      if (Array.isArray(tw?.chat)) return tw.chat;
    } catch {}
    return [];
  }

  function getLatestAiFloorInfo() {
    const chat = getStChatArray();
    for (let i = chat.length - 1; i >= 0; i--) {
      const m = chat[i];
      if (!m || m.is_user || m.is_system) continue;
      const swipeId = Number.isInteger(Number(m.swipe_id)) ? Number(m.swipe_id) : 0;
      const mes = String(m.mes || '');
      const sendDate = String(m.send_date || '');
      const stableLen = mes
        .replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, '')
        .replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '')
        .trim().length;
      return {
        floorIndex: i,
        swipeId,
        mes,
        sendDate,
        sig: `${i}:${swipeId}:${sendDate}:${stableLen}`,
      };
    }
    return { floorIndex: -1, swipeId: 0, mes: '', sendDate: '', sig: '' };
  }

  function countAiFloors() {
    const chat = getStChatArray();
    let cnt = 0;
    for (let i = 1; i < chat.length; i++) {
      const m = chat[i];
      if (m && !m.is_user && !m.is_system) cnt += 1;
    }
    return cnt;
  }

  // v2.5.31: 等长空格遮罩 HTML 注释、思考块与代码块，彻底防止前置自检/思维链里的字面 <undercurrent> 跨区吞噬正文
  function maskNonProseRegions(raw) {
    const s = String(raw || '');
    if (!s) return '';
    const blank = (m) => ' '.repeat(m.length);
    return s
      .replace(/<!--[\s\S]*?-->/g, blank)
      .replace(/<(think|thinking|thought|cot|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, blank)
      .replace(/```[\s\S]*?```/g, blank)
      .replace(/`[^`\r\n]+`/g, blank);
  }

  function stripThinkingBlocksForReceipt(raw) {
    return String(raw || '')
      .replace(/<(think|thinking|thought|cot|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\r\n]+`/g, '')
      .replace(/^[ \t]*>.*$/gm, '');
  }

  function decodeUcEscapedAttrs(attrsStr) {
    return String(attrsStr || '')
      .replace(/&quot;/gi, '"')
      .replace(/&#34;/g, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&');
  }

  function findClosedUndercurrentBlocks(raw) {
    const s = String(raw || '');
    const lower = s.toLowerCase();
    if (!s || (lower.indexOf('<undercurrent') < 0 && lower.indexOf('&lt;undercurrent') < 0)) return [];
    const masked = maskNonProseRegions(s);
    const blocks = [];
    const tokenRe = /(<undercurrent\b([^>]*)>)|(<\/undercurrent\s*>)|(&lt;undercurrent\b((?:(?!&gt;).)*)&gt;)|(&lt;\/undercurrent\s*&gt;)/gi;
    const stack = [];
    let tm;
    while ((tm = tokenRe.exec(masked)) !== null) {
      if (tm[1]) {
        stack.push({
          start: tm.index,
          bodyStart: tm.index + tm[0].length,
          attrsStr: s.slice(tm.index + 13, tm.index + tm[0].length - 1),
          escaped: false,
        });
      } else if (tm[4]) {
        stack.push({
          start: tm.index,
          bodyStart: tm.index + tm[0].length,
          attrsStr: decodeUcEscapedAttrs(s.slice(tm.index + 16, tm.index + tm[0].length - 4)),
          escaped: true,
        });
      } else if (tm[3] || tm[6]) {
        const isEscClose = Boolean(tm[6]);
        let matchIdx = -1;
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].escaped === isEscClose) {
            matchIdx = i;
            break;
          }
        }
        if (matchIdx >= 0) {
          const open = stack[matchIdx];
          stack.length = matchIdx;
          if (stack.length === 0) {
            const closeStart = tm.index;
            const closeEnd = closeStart + tm[0].length;
            blocks.push({
              start: open.start,
              end: closeEnd,
              attrsStr: open.attrsStr,
              body: s.slice(open.bodyStart, closeStart),
              escaped: open.escaped,
            });
          }
        }
      }
    }
    return blocks;
  }

  function parseUndercurrentTag(text) {
    const raw = String(text || '');
    const lower = raw.toLowerCase();
    if (!raw || (lower.indexOf('<undercurrent') < 0 && lower.indexOf('&lt;undercurrent') < 0)) return null;
    const closedBlocks = findClosedUndercurrentBlocks(raw);
    let attrsStr = '';
    let body = '';
    let closed = false;
    if (closedBlocks.length > 0) {
      const target = closedBlocks[closedBlocks.length - 1];
      attrsStr = target.attrsStr || '';
      body = target.body || '';
      closed = true;
    } else {
      // 未闭合容错：仅在遮罩注释/思考块后，且明确携带 title= 或 summary= 属性时才视为流式截断残块，绝不把字面提及当正文
      const masked = maskNonProseRegions(raw);
      const openRe = /(<undercurrent\b([^>]*)>)|(&lt;undercurrent\b((?:(?!&gt;).)*)&gt;)/gi;
      let om;
      let lastOpen = null;
      while ((om = openRe.exec(masked)) !== null) {
        const isEsc = Boolean(om[3]);
        const aStr = isEsc
          ? decodeUcEscapedAttrs(raw.slice(om.index + 16, om.index + om[0].length - 4))
          : raw.slice(om.index + 13, om.index + om[0].length - 1);
        if (/\b(?:title|summary)\s*=/i.test(aStr)) {
          lastOpen = { bodyStart: om.index + om[0].length, attrsStr: aStr };
        }
      }
      if (!lastOpen) return null;
      attrsStr = lastOpen.attrsStr;
      body = raw.slice(lastOpen.bodyStart);
      closed = false;
    }
    const readAttr = (name) => {
      const rx1 = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i');
      const rx2 = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i');
      const rx3 = new RegExp(`\\b${name}\\s*=\\s*([^\\s>"']+)`, 'i');
      const m1 = attrsStr.match(rx1);
      if (m1) return m1[1].trim();
      const m2 = attrsStr.match(rx2);
      if (m2) return m2[1].trim();
      const m3 = attrsStr.match(rx3);
      if (m3) return m3[1].trim();
      return '';
    };
    const cleanBody = body
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\[(?:系统软隔离提示|UNDERCURRENT_ISOLATION)[^\]]*\]/gi, '')
      .trim();
    const title = readAttr('title') || '幕间';
    const timeAttr = readAttr('time').slice(0, 64);
    const summaryAttr = readAttr('summary');
    const stateAttr = readAttr('state');
    const summary = String(summaryAttr || cleanBody.replace(/\s+/g, ' ')).trim();
    return {
      title,
      storyTime: timeAttr,
      summary,
      hasExplicitSummary: Boolean(summaryAttr),
      beatState: stateAttr ? normalizeBeatState(stateAttr) : '',
      body: cleanBody,
      closed,
    };
  }

  function parseDoneReceipt(text) {
    const raw = stripThinkingBlocksForReceipt(text);
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_DONE') < 0) return null;
    const m = raw.match(/<!--\s*MKW_UC_DONE\s*[:：]?\s*([^\r\n]*?)\s*-->/i);
    if (!m) return null;
    const summary = String(m[1] || '').replace(/\s+/g, ' ').trim();
    return { summary: summary || '本幕暗流已自然融入正文正史。', rawMatch: m[0] };
  }

  function stripDoneReceipt(text) {
    const raw = String(text || '');
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_DONE') < 0) return raw;
    return raw.replace(/<!--\s*MKW_UC_DONE\s*[:：]?\s*[^\r\n]*?\s*-->/gi, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function parseDeferReceipt(text) {
    const raw = stripThinkingBlocksForReceipt(text);
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_DEFER') < 0) return null;
    const m = raw.match(/<!--\s*MKW_UC_DEFER\s*[:：]?\s*([^\r\n]*?)\s*-->/i);
    if (!m) return null;
    const reason = String(m[1] || '').replace(/\s+/g, ' ').trim();
    return { reason: reason.slice(0, 120) || '正文模型主动顺延（未填写具体理由）', rawMatch: m[0] };
  }

  function stripDeferReceipt(text) {
    const raw = String(text || '');
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_DEFER') < 0) return raw;
    return raw.replace(/<!--\s*MKW_UC_DEFER\s*[:：]?\s*[^\r\n]*?\s*-->/gi, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function parseCloseReceipts(text) {
    const raw = stripThinkingBlocksForReceipt(text);
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_CLOSE') < 0) return [];
    const out = [];
    const re = /<!--\s*MKW_UC_CLOSE\s*[:：]?\s*([^\r\n]*?)\s*-->/gi;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const body = String(m[1] || '').replace(/\s+/g, ' ').trim();
      if (!body) continue;
      const parts = body.split(/[|｜]/);
      const ref = String(parts[0] || '').trim().replace(/^[\[【]|[\]】]$/g, '').trim();
      const note = String(parts.slice(1).join(' | ') || '').trim();
      if (ref) out.push({ ref, note, rawMatch: m[0] });
    }
    return out;
  }

  function stripCloseReceipts(text) {
    const raw = String(text || '');
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_CLOSE') < 0) return raw;
    return raw.replace(/<!--\s*MKW_UC_CLOSE\s*[:：]?\s*[^\r\n]*?\s*-->/gi, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function parseRevealReceipts(text) {
    const raw = stripThinkingBlocksForReceipt(text);
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_REVEAL') < 0) return [];
    const out = [];
    const re = /<!--\s*MKW_UC_REVEAL\s*[:：]?\s*([^\r\n]*?)\s*-->/gi;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const body = String(m[1] || '').replace(/\s+/g, ' ').trim();
      if (!body) continue;
      const parts = body.split(/[|｜]/);
      const targetRaw = String(parts[0] || '').trim().replace(/^[\[【]|[\]】]$/g, '').trim();
      const note = String(parts.slice(1).join(' | ') || '').trim();
      if (!targetRaw) continue;
      const hashIdx = targetRaw.lastIndexOf('#');
      if (hashIdx > 0) {
        const ref = targetRaw.slice(0, hashIdx).trim();
        const beatRaw = targetRaw.slice(hashIdx + 1).replace(/[^0-9]/g, '');
        const beatIndex = Number(beatRaw);
        if (ref && Number.isInteger(beatIndex) && beatIndex > 0) {
          out.push({ ref, beatIndex, note, rawMatch: m[0] });
        }
      }
    }
    return out;
  }

  function stripRevealReceipts(text) {
    const raw = String(text || '');
    if (!raw || raw.toUpperCase().indexOf('MKW_UC_REVEAL') < 0) return raw;
    return raw.replace(/<!--\s*MKW_UC_REVEAL\s*[:：]?\s*[^\r\n]*?\s*-->/gi, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function normalizeBeatState(raw, fallbackObj) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'revealed' || s === '已揭晓' || s === 'canon') return 'revealed';
    if (s === 'world' || s === '独立' || s === '独立世态' || s === '世态') return 'world';
    if (s === 'pending' || s === '待揭晓' || s === 'hidden') return 'pending';
    if (fallbackObj && typeof fallbackObj === 'object') {
      if (fallbackObj.isConvergence || fallbackObj.landedCanon) return 'revealed';
      const lensStr = String(fallbackObj.lens || '');
      if (/独立|纪传|世态/.test(lensStr)) return 'world';
    }
    return 'pending';
  }

  function getBeatStateMeta(state) {
    const st = normalizeBeatState(state);
    if (st === 'revealed') return { key: 'revealed', icon: '👁️', label: '已揭晓', next: 'world' };
    if (st === 'world') return { key: 'world', icon: '🌍', label: '独立世态', next: 'pending' };
    return { key: 'pending', icon: '🟡', label: '待揭晓', next: 'revealed' };
  }

  function getThreadBeatStats(entry) {
    const logs = Array.isArray(entry?.beatsLog) ? entry.beatsLog : [];
    let pending = 0;
    let revealed = 0;
    let world = 0;
    for (const b of logs) {
      if (!b) continue;
      const bs = normalizeBeatState(b.beatState, b);
      if (bs === 'revealed') revealed += 1;
      else if (bs === 'world') world += 1;
      else pending += 1;
    }
    return { total: logs.length, pending, revealed, world };
  }

  function normalizeKeywordsList(raw) {
    const stopSet = new Set(['幕间', '暗流', '异处暗流', '进行中', '待揭晓', '已揭晓', '独立世态', '暗流活线', '暗流新卷', '未命名卷轴']);
    const arr = Array.isArray(raw)
      ? raw
      : String(raw || '').split(/[、，,;；/|\n]+/);
    const out = [];
    const seen = new Set();
    for (const piece of arr) {
      const clean = String(piece || '').trim().replace(/^[《「【\[]|[》」】\]]$/g, '').trim();
      if (!clean || clean.length < 2 || clean.length > 20) continue;
      if (stopSet.has(clean)) continue;
      const low = clean.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      out.push(clean);
      if (out.length >= 14) break;
    }
    return out;
  }

  function extractAutoKeywords(entry) {
    if (!entry || typeof entry !== 'object') return [];
    const bag = [];
    if (Array.isArray(entry.relatedActors)) bag.push(...entry.relatedActors);
    if (entry.anchor) bag.push(...String(entry.anchor).split(/[、，,;；/|·\s]+/));
    if (entry.title) bag.push(entry.title);
    if (Array.isArray(entry.beatsLog)) {
      for (const b of entry.beatsLog) {
        if (!b) continue;
        if (b.anchor) bag.push(...String(b.anchor).split(/[、，,;；/|·\s]+/));
        if (b.title) bag.push(b.title);
      }
    }
    return normalizeKeywordsList(bag);
  }

  function getEffectiveKeywords(entry) {
    if (!entry || typeof entry !== 'object') return [];
    if (Array.isArray(entry.keywords) && entry.keywords.length > 0) {
      return normalizeKeywordsList(entry.keywords);
    }
    return extractAutoKeywords(entry);
  }

  function getRecentScanText(extraScanText = '') {
    const parts = [];
    try {
      const chat = getStChatArray();
      if (Array.isArray(chat) && chat.length > 0) {
        const recent = chat.slice(-3);
        for (const m of recent) {
          if (m && !m.is_system && typeof m.mes === 'string' && m.mes.trim()) {
            parts.push(stripUndercurrentTags(m.mes));
          }
        }
      }
    } catch {}
    if (extraScanText && typeof extraScanText === 'string' && extraScanText.trim()) {
      parts.push(extraScanText.trim());
    }
    return parts.join('\n');
  }

  function isEntryGreenHit(entry, scanText) {
    const hay = String(scanText || '').toLowerCase();
    if (!hay) return false;
    const kws = getEffectiveKeywords(entry);
    for (const kw of kws) {
      const needle = String(kw || '').trim().toLowerCase();
      if (needle.length >= 2 && hay.indexOf(needle) >= 0) return true;
    }
    return false;
  }

  function getThreadSilentFloors(thread, curAiFloors) {
    if (!thread || typeof thread !== 'object') return 0;
    const touched = Number(thread.lastTouchedFloor);
    const cur = Number.isFinite(Number(curAiFloors)) ? Number(curAiFloors) : countAiFloors();
    if (!Number.isFinite(touched) || touched <= 0 || cur <= touched) return 0;
    return cur - touched;
  }

  function formatThreadStatusTag(thread, curAiFloors) {
    const stats = getThreadBeatStats(thread);
    const isAwait = thread?.status === 'awaiting_reveal'
      || String(thread?.stage || '').includes('待揭晓')
      || (stats.total > 0 && stats.pending > 0 && !String(thread?.stage || '').includes('进行中'));
    const silent = getThreadSilentFloors(thread, curAiFloors);
    if (isAwait) {
      return silent > 0 ? `待揭晓 · 静默${silent}楼` : '待揭晓 · 刚收官';
    }
    const baseStage = String(thread?.stage || (stats.total > 0 && stats.pending === 0 ? '已定型' : '进行中'));
    return silent >= 10 ? `${baseStage} · 静默${silent}楼` : baseStage;
  }


  // ==================== 外挂暗流附加世界书同步引擎（v2.6.5：可选开关 + 双向热切换 + 零多余写入） ====================
  function getExternalWorldbookName() {
    let base = '';
    try {
      const getFn = typeof getHelperFn === 'function' ? getHelperFn('getCharWorldbookNames') : null;
      if (getFn) {
        const cur = getFn('current');
        if (cur && cur.primary) base = String(cur.primary).trim();
      }
    } catch {}
    if (!base) {
      try {
        const info = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : null;
        base = String(info?.boundBook || info?.name || '').trim();
      } catch {}
    }
    if (!base) return '';
    const clean = (typeof sanitizeBookName === 'function' ? sanitizeBookName(base) : base)
      .replace(/_套皮资料库$/, '')
      .replace(/_暗流事实底表$/, '')
      .trim();
    return clean ? `${clean}${UC_MIRROR_WB_SUFFIX}` : '';
  }

  function buildExternalWorldbookRuleText() {
    return [
      '【幕后暗流事实总则（剧情规划与正文通用）】',
      '以下所有带 [幕后暗流] 标记的条目，均为本世界暗处已真实发生的客观既定事件，事实优先级高于角色卡与世界书初始静态设定。无论是编排角色行动、规划后续剧情还是撰写正文，均须严格遵循以下 5 条规范：',
      '1. 事实唯一与防顶替：当剧情涉及对应地点、线索、异常端倪，或主角主动排查“还有谁在盯梢/插手/看戏”时，必须优先衔接条目中真实涉事的人物、特征与既有伏笔；严禁为了凑戏而另行虚构无关路人、不明探子，或拉其他无关熟人去顶替既定暗线人物。',
      '2. 三态知情边界（严禁凭空全知）：',
      '   - [待揭晓]：暗处已真实发生，但主角与未涉事角色尚不知情。严禁让不知情角色凭空道破内幕、未卜先知，或在对方未报上身份/未正面认出前直接叫出暗线人物的姓名（可仅描写客观可见的衣着、动作、饰物或视线）。',
      '   - [已揭晓]：已在正史中明牌，主角与在场知情者已知晓，可正常讨论与推进。',
      '   - [独立世态]：涉事角色在主角视野之外的真实经历；主角未必知情，但该角色本人后续的立场、戒心、情绪与行动必须严格承接此经历，严禁退回初始设定。',
      '3. 远近分层与跨楼衔接：主角身处外地或未接触事发区域、线索及知情者时，保持暗线潜伏不主动剧透；一旦主角踏入事发区域、主动查证搜证或与涉事人物照面，必须让真实涉事人物或客观痕迹自然显形。若条目发生于若干楼层之前，请按时间合理性处理（可自然承接其仍在暗处留意、刚离开留有目击线索或已产生后续影响，绝不凭空抹除该事件）。',
      '4. 角色视角独立性：暗流中的知情人物与幕后观察者同样不具备主角视角全知，仅能依据自身在场观察到的信息做出反应（如察觉被注视时警觉隐蔽、顺势试探或提前撤离）。',
      '5. 附属选项与引线边界：若回复或规划包含文末行动选项、事件钩子或剧情建议，严禁将 [待揭晓]/[独立世态] 的底牌直接剧透为已知结论，仅允许通过合理外部契机（异常视线、旁人异样、现场遗留痕迹、偶遇等）自然留出引导主角撞线查证的入口。',
    ].join('\n');
  }

  function formatExternalWorldbookVolumeContent(vol, isSettled) {
    const stats = getThreadBeatStats(vol);
    const statusLabel = isSettled
      ? (stats.world > 0 ? '独立世态履历' : '已结案履历')
      : (stats.pending > 0 ? `待揭晓(${stats.pending}/${Math.max(1, stats.total)})` : (vol.stage || '进行中'));
    const lines = [`[幕后暗流 · ${statusLabel}] ${String(vol.title || '未命名暗流').trim()}`];
    if (vol.anchor) lines.push(`核心锚点：${String(vol.anchor).trim()}`);
    const actors = Array.isArray(vol.relatedActors) && vol.relatedActors.length
      ? vol.relatedActors.map((a) => String(a || '').trim()).filter(Boolean)
      : [];
    if (actors.length > 0) lines.push(`涉事人物：${actors.join('、')}`);
    const bLogs = Array.isArray(vol.beatsLog) ? vol.beatsLog.filter((b) => b && (b.summary || b.title)) : [];
    if (bLogs.length > 0) {
      lines.push('已发生幕次：');
      // 严禁写入“距今X楼”等相对楼层差，仅写不可变静态坐标，确保平时 0 磁盘写入；全量保留已演幕次与完整摘要，不截断细节
      bLogs.forEach((b, idx) => {
        const bNo = Number(b.beatIndex) || (idx + 1);
        const bFloor = Number(b.floorIndex) || 0;
        const timeParts = [
          bFloor > 0 ? `第${bFloor}楼` : '',
          b.storyTime ? String(b.storyTime).trim() : '',
        ].filter(Boolean);
        const fTag = timeParts.length ? `（${timeParts.join(' · ')}）` : '';
        const bTitle = b.title ? `《${String(b.title).trim()}》` : '';
        const bSum = String(b.summary || '').replace(/\s+/g, ' ').trim();
        const bMeta = getBeatStateMeta(normalizeBeatState(b.beatState, b));
        lines.push(`- [${bMeta.label}] 第${bNo}幕${fTag}${bTitle}：${bSum || '（待补充）'}`);
      });
    } else if (vol.summary) {
      lines.push(`概述：${String(vol.summary).replace(/\s+/g, ' ').trim()}`);
    }
    return lines.join('\n');
  }

  function makeUcWbEntry(uid, opts) {
    const base = typeof buildStandardEntry === 'function'
      ? buildStandardEntry(uid, {
          comment: opts.comment,
          key: opts.key,
          content: opts.content,
          constant: Boolean(opts.constant),
          selective: !opts.constant,
          order: opts.order,
          position: 4, // @D (At Depth)
        }, { enforceGreenLight: false })
      : {
          uid,
          key: Array.isArray(opts.key) ? opts.key : [],
          keysecondary: [],
          comment: String(opts.comment || ''),
          content: String(opts.content || ''),
          constant: Boolean(opts.constant),
          vectorized: false,
          selective: !opts.constant,
          selectiveLogic: 0,
          addMemo: true,
          order: Number(opts.order) || 900,
          position: 4,
          disable: false,
          ignoreBudget: false,
          excludeRecursion: true,
          preventRecursion: true,
          delayUntilRecursion: false,
          probability: 100,
          useProbability: true,
        };
    base.uid = uid;
    base.displayIndex = uid;
    base.position = 4; // @D 按深度插入，不埋入顶部十万字系统块
    base.depth = 1;
    base.role = 0; // System
    base.constant = Boolean(opts.constant);
    base.selective = !opts.constant;
    base.disable = Boolean(opts.disable);
    base.order = Number(opts.order) || 900;
    return base;
  }

  const EXT_WB_SLOT_COUNT = 60;

  function getExtWbVolumeKey(v) {
    if (!v || typeof v !== 'object') return '';
    return String(v.arcId || v.id || v.title || '').trim();
  }

  function makeEmptyUcSlotEntry(uid, disabled = false) {
    const pad = String(uid).padStart(2, '0');
    return makeUcWbEntry(uid, {
      comment: `[暗流·预留槽位 #${pad}]`,
      key: [`__mkw_uc_slot_${pad}__`],
      content: '',
      constant: false,
      order: 990,
      disable: Boolean(disabled),
    });
  }

  function isExtWbEnabledForBook(bookName, c = getConfig()) {
    const bn = String(bookName || '').trim();
    if (!bn || !c) return false;
    if (c.extWbCardPrefs && Object.prototype.hasOwnProperty.call(c.extWbCardPrefs, bn)) {
      return Boolean(c.extWbCardPrefs[bn]);
    }
    // 兼容旧版 2.6.12 升级：仅当该角色卡已存在对应暗流世界书且旧全局开关曾为开时沿用开启，绝不给未建书的卡自动开启
    return Boolean(c.externalWorldbookSync && extWbExistCache.get(bn) === true);
  }

  async function scanCurrentCardExternalWorldbook(opts = {}) {
    const bookName = getExternalWorldbookName();
    if (!bookName) return { bookName: '', exists: false, scanned: false };
    if (typeof listWorldbookNames !== 'function') return { bookName, exists: false, scanned: false };
    if (extWbScanInFlightBook === bookName && !opts.force) {
      return { bookName, exists: Boolean(extWbExistCache.get(bookName)), scanned: extWbExistCache.has(bookName) };
    }
    extWbScanInFlightBook = bookName;
    try {
      const existingBooks = await listWorldbookNames();
      const exists = Array.isArray(existingBooks) && existingBooks.includes(bookName);
      const prevKnown = extWbExistCache.has(bookName);
      const prevVal = extWbExistCache.get(bookName);
      extWbExistCache.set(bookName, exists);
      if (!exists && pendingWbCreateConfirmBook && pendingWbCreateConfirmBook !== bookName) {
        pendingWbCreateConfirmBook = '';
      }
      if (exists && pendingWbCreateConfirmBook === bookName) {
        pendingWbCreateConfirmBook = '';
      }
      if (!prevKnown || prevVal !== exists || opts.emit) {
        syncInjectionChannel();
        if (opts.triggerRender !== false) {
          emitChanged({ reason: 'extwb_scan', bookName, exists });
        }
      }
      return { bookName, exists, scanned: true };
    } catch {
      return { bookName, exists: Boolean(extWbExistCache.get(bookName)), scanned: false };
    } finally {
      if (extWbScanInFlightBook === bookName) extWbScanInFlightBook = '';
    }
  }

  function buildExternalWorldbookPayload(st, c = getConfig(), bookName = getExternalWorldbookName()) {
    const active = Boolean(c && c.enabled && c.ledgerFactSheet && isExtWbEnabledForBook(bookName, c));
    const actives = Array.isArray(st?.ledger?.activeThreads) ? st.ledger.activeThreads : [];
    const milestones = Array.isArray(st?.ledger?.milestones) ? st.ledger.milestones : [];
    const pendingMilestones = milestones.filter((m) => m && getThreadBeatStats(m).pending > 0);
    const settledMilestones = milestones.filter((m) => m && getThreadBeatStats(m).pending === 0);

    const hasPlayedBeat = (entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const bLogs = Array.isArray(entry.beatsLog) ? entry.beatsLog.filter((b) => b && (b.summary || b.title)) : [];
      return bLogs.length > 0;
    };

    const entries = {};

    // 开关关闭：保留全部 61 个固定槽位骨架但全部禁用，确保零泄漏且再次开启时 UID 不错位
    if (!active) {
      entries['0'] = makeUcWbEntry(0, {
        comment: '【总则】幕后暗流事实使用规范（已关闭）',
        key: ['__mkw_uc_rule_idle__'],
        content: '',
        constant: false,
        order: 900,
        disable: true,
      });
      for (let uid = 1; uid <= EXT_WB_SLOT_COUNT; uid++) {
        entries[String(uid)] = makeEmptyUcSlotEntry(uid, true);
      }
      return { entries, volumeCount: 0, active: false, slotMap: {}, slotMapChanged: false };
    }

    // 确定性排序：进行中(新→旧) -> 待揭晓(新→旧) -> 已收官履历(新→旧)，同时间戳按楼层与标题稳定破平
    const cmpLive = (a, b) => {
      const awA = a._isAwait ? 1 : 0;
      const awB = b._isAwait ? 1 : 0;
      if (awA !== awB) return awA - awB;
      const tDiff = (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0);
      if (tDiff !== 0) return tDiff;
      const fDiff = (Number(b?.lastTouchedFloor) || 0) - (Number(a?.lastTouchedFloor) || 0);
      if (fDiff !== 0) return fDiff;
      return String(a?.title || '').localeCompare(String(b?.title || ''), 'zh-CN');
    };

    const cmpSettled = (a, b) => {
      const tDiff = (Number(b?.resolvedAt || b?.updatedAt) || 0) - (Number(a?.resolvedAt || a?.updatedAt) || 0);
      if (tDiff !== 0) return tDiff;
      const fDiff = (Number(b?.lastTouchedFloor) || 0) - (Number(a?.lastTouchedFloor) || 0);
      if (fDiff !== 0) return fDiff;
      return String(a?.title || '').localeCompare(String(b?.title || ''), 'zh-CN');
    };

    const livePool = [
      ...actives.filter(hasPlayedBeat).map((t) => ({ ...t, _isAwait: t.status === 'awaiting_reveal' || getThreadBeatStats(t).pending > 0 && t.status === 'awaiting_reveal' })),
      ...pendingMilestones.filter(hasPlayedBeat).map((m) => ({ ...m, _isAwait: true, updatedAt: m.updatedAt || m.resolvedAt || 0 })),
    ].sort(cmpLive).slice(0, 20);

    const settledPool = settledMilestones
      .filter((m) => m && (hasPlayedBeat(m) || String(m.summary || '').trim()))
      .slice()
      .sort(cmpSettled)
      .slice(0, 40);

    // 去重并紧缩排列，严格上限 60 条
    const orderedItems = [];
    const seenKeys = new Set();
    livePool.forEach((v, idx) => {
      const k = getExtWbVolumeKey(v);
      if (!k || seenKeys.has(k) || orderedItems.length >= EXT_WB_SLOT_COUNT) return;
      seenKeys.add(k);
      orderedItems.push({ key: k, item: v, isSettled: false, order: 901 + idx });
    });
    settledPool.forEach((m, idx) => {
      const k = getExtWbVolumeKey(m);
      if (!k || seenKeys.has(k) || orderedItems.length >= EXT_WB_SLOT_COUNT) return;
      seenKeys.add(k);
      orderedItems.push({ key: k, item: m, isSettled: true, order: 950 + idx });
    });

    const totalVolumes = orderedItems.length;

    // UID 0：有已演卷宗时为蓝灯常驻总则；0 卷待命时保持开启但绿灯占位+空正文（0 token，且第三方插件首日即可全选）
    if (totalVolumes === 0) {
      entries['0'] = makeUcWbEntry(0, {
        comment: '【总则】幕后暗流事实使用规范（待命）',
        key: ['__mkw_uc_rule_idle__'],
        content: '',
        constant: false,
        order: 900,
        disable: false,
      });
    } else {
      entries['0'] = makeUcWbEntry(0, {
        comment: '【总则】幕后暗流事实使用规范',
        key: ['__mkw_uc_rule__'],
        content: buildExternalWorldbookRuleText(),
        constant: true,
        order: 900,
        disable: false,
      });
    }

    // 紧缩写入 uid 1..N（进行中 -> 待揭晓 -> 履历），其余 N+1..60 全部作为空槽位整齐沉底（0 token）
    for (let uid = 1; uid <= EXT_WB_SLOT_COUNT; uid++) {
      const rec = orderedItems[uid - 1];
      if (!rec) {
        entries[String(uid)] = makeEmptyUcSlotEntry(uid, false);
        continue;
      }
      const v = rec.item;
      const kws = Array.from(new Set(getEffectiveKeywords(v).map((k) => String(k || '').trim()).filter((k) => k.length >= 2)));
      if (rec.isSettled) {
        entries[String(uid)] = makeUcWbEntry(uid, {
          comment: `[暗流·履历] ${String(v.title || '未命名暗流').trim()}`,
          key: kws.length > 0 ? kws : [String(v.title || '暗流履历').trim()],
          content: formatExternalWorldbookVolumeContent(v, true),
          constant: false,
          order: rec.order,
          disable: false,
        });
      } else {
        const stats = getThreadBeatStats(v);
        const tag = stats.pending > 0 ? `待揭晓(${stats.pending}/${Math.max(1, stats.total)})` : (v.stage || '进行中');
        entries[String(uid)] = makeUcWbEntry(uid, {
          comment: `[暗流·${tag}] ${String(v.title || '未命名暗流').trim()}`,
          key: kws.length > 0 ? kws : [String(v.title || '暗流').trim()],
          content: formatExternalWorldbookVolumeContent(v, false),
          constant: false,
          order: rec.order,
          disable: false,
        });
      }
    }

    return { entries, volumeCount: totalVolumes, active: true, slotMap: {}, slotMapChanged: false };
  }
  function computeExtWbEntriesSig(entries) {
    try {
      const keys = Object.keys(entries || {}).sort((a, b) => Number(a) - Number(b));
      return keys.map((k) => {
        const e = entries[k] || {};
        return [
          k,
          e.disable ? '0' : '1',
          e.constant ? 'B' : 'G',
          e.order,
          e.comment || '',
          Array.isArray(e.key) ? e.key.join('|') : '',
          e.content || '',
        ].join('\x1f');
      }).join('\x1e');
    } catch {
      return String(safeNow());
    }
  }

  async function syncExternalWorldbookMirror(opts = {}) {
    if (extWbSyncInFlight) {
      extWbSyncPendingOpts = { ...(extWbSyncPendingOpts || {}), ...(opts || {}) };
      return { ok: false, skipped: 'in_flight' };
    }
    extWbSyncInFlight = true;
    try {
      const c = getConfig();
      const st = getScopeState();
      const bookName = getExternalWorldbookName();
      if (!bookName) {
        extWbSyncHealthy = false;
        extWbActiveBookName = '';
        syncInjectionChannel();
        return { ok: false, reason: 'no_book_name' };
      }

      const canUseWbApi = typeof listWorldbookNames === 'function'
        && typeof saveWorldbookData === 'function'
        && typeof ensureWorldbookExists === 'function';
      if (!canUseWbApi) {
        extWbSyncHealthy = false;
        syncInjectionChannel();
        return { ok: false, reason: 'wb_api_unavailable' };
      }

      const existingBooks = await listWorldbookNames();
      const bookExists = Array.isArray(existingBooks) && existingBooks.includes(bookName);
      extWbExistCache.set(bookName, bookExists);

      const cardPrefOn = isExtWbEnabledForBook(bookName, c);
      const wantActive = Boolean(c && c.enabled && c.ledgerFactSheet && cardPrefOn);

      // 硬红线：切卡或常规同步绝不自动新建世界书！只有用户明确点击「建世界书」并确认（allowCreate: true）才建书
      if (!bookExists && !opts.allowCreate) {
        extWbSyncHealthy = false;
        extWbActiveBookName = '';
        syncInjectionChannel();
        return { ok: true, skipped: 'absent_no_autocreate', bookName, bookExists: false };
      }

      const payload = buildExternalWorldbookPayload(st, c, bookName);
      const sig = `${wantActive ? 'ON' : 'OFF'}::${computeExtWbEntriesSig(payload.entries)}`;
      if (!opts.force && !opts.allowCreate && lastExtWbSyncSigMap.get(bookName) === sig) {
        extWbSyncHealthy = wantActive;
        extWbActiveBookName = wantActive ? bookName : '';
        syncInjectionChannel();
        return { ok: true, skipped: 'unchanged', bookName, volumeCount: payload.volumeCount, active: wantActive };
      }

      if (!bookExists && opts.allowCreate) {
        await ensureWorldbookExists(bookName, false);
        extWbExistCache.set(bookName, true);
      } else if (wantActive && typeof autoEnableWorldbookInHost === 'function') {
        await autoEnableWorldbookInHost(bookName);
      }

      await saveWorldbookData(bookName, { entries: payload.entries }, false);
      if (typeof refreshHostWorldbookUI === 'function') {
        await refreshHostWorldbookUI([bookName], false, {
          skipWorldInfoList: false,
          skipEditorReload: true,
          skipEventEmit: false,
        }).catch(() => {});
      }

      if (payload.slotMapChanged && st) {
        st.extWbSlotMap = payload.slotMap;
        saveScopeState(st, { skipExtWbSync: true });
      }

      lastExtWbSyncSigMap.set(bookName, sig);
      extWbSyncHealthy = wantActive;
      extWbActiveBookName = wantActive ? bookName : '';
      syncInjectionChannel();
      emitChanged({ reason: 'extwb_sync', bookName, active: wantActive, exists: true });

      if (opts.notify) {
        if (opts.allowCreate && !c.enabled) {
          notifyToast(`📘 已为当前卡创建暗流世界书「${bookName}」（60槽位），开启「启用暗流导播」后自动生效`);
        } else if (wantActive) {
          notifyToast(`📗 当前卡已启用暗流世界书「${bookName}」（${payload.volumeCount} 卷已同步），正文通道已自动去重`);
        } else if (!c.enabled && cardPrefOn) {
          notifyToast(`📘 已为当前卡开启世界书模式，开启「启用暗流导播」后自动生效`);
        } else {
          notifyToast(`📙 当前卡已关闭暗流世界书，已无缝切回工坊内置底表直注`);
        }
      }
      return { ok: true, bookName, volumeCount: payload.volumeCount, active: wantActive, created: Boolean(!bookExists && opts.allowCreate) };
    } catch (err) {
      console.warn('[幕后工坊·暗流] 外挂世界书同步失败，自动回退内置底表:', err);
      extWbSyncHealthy = false;
      syncInjectionChannel();
      if (opts.notify) {
        notifyToast('⚠️ 外挂世界书同步失败，已自动回退工坊内置底表直注');
      }
      return { ok: false, error: String(err?.message || err) };
    } finally {
      extWbSyncInFlight = false;
      if (extWbSyncPendingOpts) {
        const nextOpts = extWbSyncPendingOpts;
        extWbSyncPendingOpts = null;
        syncExternalWorldbookMirror(nextOpts).catch(() => {});
      }
    }
  }

  function scheduleExternalWorldbookSync(delayMs = 200, opts = {}) {
    if (extWbSyncTimer) clearTimeout(extWbSyncTimer);
    extWbSyncTimer = setTimeout(() => {
      extWbSyncTimer = null;
      syncExternalWorldbookMirror(opts).catch(() => {});
    }, Math.max(20, Number(delayMs) || 200));
  }

  function buildExternalReceiptOnlyBlock(st, c = getConfig()) {
    if (!c || !c.enabled || !c.ledgerFactSheet) return '';
    const actives = Array.isArray(st?.ledger?.activeThreads) ? st.ledger.activeThreads : [];
    const milestones = Array.isArray(st?.ledger?.milestones) ? st.ledger.milestones : [];
    const pendingMilestones = milestones.filter((m) => m && getThreadBeatStats(m).pending > 0);
    const hasPlayedForRcpt = (entry) => Array.isArray(entry?.beatsLog) && entry.beatsLog.some((b) => b && (b.summary || b.title));
    const livePool = [
      ...actives.filter(hasPlayedForRcpt),
      ...pendingMilestones.filter(hasPlayedForRcpt),
    ].sort((a, b) => (Number(b?.updatedAt || b?.resolvedAt) || 0) - (Number(a?.updatedAt || a?.resolvedAt) || 0)).slice(0, 20);

    if (livePool.length === 0) return '';
    const curChatFloor = Math.max(0, getStChatArray().length - 1);
    const idRows = livePool.map((t) => {
      const bLogs = Array.isArray(t.beatsLog) ? t.beatsLog : [];
      const pendingNos = bLogs
        .filter((b) => b && normalizeBeatState(b.beatState, b) === 'pending')
        .map((b, idx) => `#${Number(b.beatIndex) || (idx + 1)}`);
      const pendingTag = pendingNos.length > 0 ? `（待揭晓幕：${pendingNos.join('、')}）` : '';
      return `- [${t.id}] ${t.title}${pendingTag}`;
    });
    return [
      `【暗流正史回执索引（当前进度：第${curChatFloor}楼 · 完整事实底表已由附加世界书「${extWbActiveBookName || '暗流事实底表'}」同步提供）】`,
      '- 【单幕揭晓回执】若本楼正文仅向主角揭晓了多幕卷轴中的某一幕，请在回复末尾附带一行不可见注释：<!-- MKW_UC_REVEAL: 对应ID#幕号 | 一句话揭晓说明 -->（例如 thd_xxx#1），仅把该幕翻为已揭晓，切勿误结整卷。',
      '- 【自动结案回执】若本楼正文已把某条暗流的完整来龙去脉告知主角、或该暗线已彻底完结再无悬念，请在回复末尾附带一行不可见注释：<!-- MKW_UC_CLOSE: 对应ID | 一句话结案总结 -->。',
      ...idRows,
    ].join('\n');
  }

  function buildLedgerFactSheetBlock(st, c = getConfig(), extraScanText = '') {
    if (!c || !c.enabled || !c.ledgerFactSheet) return '';
    const curBook = getExternalWorldbookName();
    if (curBook && isExtWbEnabledForBook(curBook, c) && extWbSyncHealthy && extWbActiveBookName === curBook) {
      return buildExternalReceiptOnlyBlock(st, c);
    }
    const actives = Array.isArray(st?.ledger?.activeThreads) ? st.ledger.activeThreads : [];
    const milestones = Array.isArray(st?.ledger?.milestones) ? st.ledger.milestones : [];
    if (actives.length === 0 && milestones.length === 0) return '';
    const scanText = getRecentScanText(extraScanText);
    const hasScanContext = scanText.length > 0;

    // v2.5.38: 内置世界书(milestones)中仍含「待揭晓」幕的已收官卷宗，与进行中活线共用两档揭晓底表；
    // 0 幕待揭晓的已定型卷宗则彻底 0 token 静默，仅在命中绿灯词时作为「幕后世界履历」唤醒
    const curChatFloor = Math.max(0, getStChatArray().length - 1);
    const pendingMilestones = milestones.filter((m) => m && getThreadBeatStats(m).pending > 0);
    const settledMilestones = milestones.filter((m) => m && getThreadBeatStats(m).pending === 0);
    const livePool = [
      ...actives.map((t) => ({ ...t, _isAwait: t.status === 'awaiting_reveal' })),
      ...pendingMilestones.map((m) => ({ ...m, _isAwait: true, updatedAt: m.updatedAt || m.resolvedAt || 0 })),
    ];

    const sections = [];

    if (livePool.length > 0) {
      const sorted = livePool.slice().sort((a, b) => {
        const aAwait = a._isAwait ? 1 : 0;
        const bAwait = b._isAwait ? 1 : 0;
        if (aAwait !== bAwait) return aAwait - bAwait;
        return (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0);
      });
      const rows = sorted.slice(0, 8).map((t) => {
        const isAwait = Boolean(t._isAwait);
        const kws = getEffectiveKeywords(t);
        const greenHit = !hasScanContext || !isAwait || isEntryGreenHit(t, scanText);
        if (isAwait && hasScanContext && !greenHit && sorted.length > 1) {
          const kwHint = kws.length > 0 ? `（绿灯触发词：${kws.slice(0, 5).join('/')}）` : '';
          return `- [${t.id}] [待揭晓索引] ${t.title}${kwHint}`;
        }
        const anc = t.anchor ? `（锚点：${String(t.anchor).trim()}）` : '';
        const stTag = isAwait ? '待揭晓' : (t.stage || '活线');
        const bLogs = Array.isArray(t.beatsLog) ? t.beatsLog.filter((b) => b && (b.summary || b.title)) : [];
        if (bLogs.length > 1) {
          const subLines = bLogs.map((b, idx) => {
            const bNo = Number(b.beatIndex) || (idx + 1);
            const bFloor = Number(b.floorIndex) || 0;
            const bGap = bFloor > 0 ? Math.max(0, curChatFloor - bFloor) : 0;
            const timeParts = [
              bFloor > 0 ? `第${bFloor}楼` : '',
              b.storyTime ? String(b.storyTime).trim() : '',
              bGap >= 2 ? `距今${bGap}楼` : '',
            ].filter(Boolean);
            const fTag = timeParts.join(' · ');
            const bTitle = b.title ? `《${String(b.title).trim()}》` : '';
            const bSum = String(b.summary || '').replace(/\s+/g, ' ').trim();
            const bMeta = getBeatStateMeta(normalizeBeatState(b.beatState, b));
            const revealIdTag = bMeta.key === 'pending' ? `[${t.id}#${bNo}] ` : '';
            return `  · ${revealIdTag}[${bMeta.label}] 第${bNo}幕${fTag ? `（${fTag}）` : ''}${bTitle}：${bSum || '（待补充）'}`;
          });
          return [`- [${t.id}] [${stTag}] ${t.title}${anc}`, ...subLines].join('\n');
        }
        const b0 = bLogs[0];
        const b0Meta = b0 ? getBeatStateMeta(normalizeBeatState(b0.beatState, b0)) : null;
        const singleSum = (b0?.summary || t.summary || '').replace(/\s+/g, ' ').trim();
        const b0Tag = b0Meta ? `[${b0Meta.label}] ` : '';
        const singleRevealId = b0Meta && b0Meta.key === 'pending' ? `[${t.id}#${Number(b0?.beatIndex) || 1}] ` : '';
        return `- [${t.id}] [${stTag}] ${singleRevealId}${b0Tag}${t.title}：${singleSum || '（待展开）'}${anc}`;
      });
      sections.push([
        '【幕后已发生暗流事实底表（阅后即焚 · 远近分层自然触发）】',
        '- 以下事件已在世界暗处真实发生，严禁乱编矛盾剧情，请按主角与事发地/当事人的实际接触状态分两层处理：',
        '- 【远方防剧透】当主角身处外地、尚未接触事发现场或当事知情者时，严禁让主角凭空未卜先知，也严禁旁白或无关角色无故主动剧透；标为[已揭晓]的幕次主角已知情，标为[独立世态]的幕次为涉事角色真实经历，主角未必知情但该角色必须按此经历行事；',
        '- 【现场与照面自然触发】一旦主角回到/踏入事发现场，或与知情当事人、留守等候者面对面碰头（即便玩家只输入了回家/转场而未主动盘问），客观留在现场的人、留下的物件或异常痕迹、以及当事人按自身性格本该主动开口或流露的情绪，都必须直接自然显形触发，绝不可为了守“不剧透”把在现场等候的人或明显痕迹硬写隐身；若玩家主动追问、搜证或查证，更须严格依据下列事实如实还原。',
        '- 【附属板块合理引线】若主预设包含文末行动选项、事件包、剧情推荐或小结，严禁将标为[未揭晓]/[独立世态]的内幕写成主角凭空全知或直接剧透底牌；允许借符合当下世界观的合理外部契机（异常端倪、他人来讯、偶遇、直觉查证等）给玩家留出顺水推舟撞向暗线的入口，但必须守住主角“尚未直接知晓内幕”的因果边界。',
        '- 【单幕揭晓回执】若本楼正文仅向主角揭晓了多幕卷轴中的某一幕，请在回复末尾附带一行不可见注释：<!-- MKW_UC_REVEAL: 对应ID#幕号 | 一句话揭晓说明 -->（例如 thd_xxx#1），仅把该幕翻为已揭晓，切勿误结整卷。',
        '- 【自动结案回执】若你在本楼正常正史正文中已把某条暗流的完整来龙去脉告知主角、或该暗线已彻底兑现完结再无后续悬念，请在整条回复最末尾附带一行不可见注释：<!-- MKW_UC_CLOSE: 对应方括号ID | 一句话结案总结 -->（可附多行；多幕卷轴必须确认其下各幕的关键线索与悬念均已揭晓或完结，若仅揭晓其中某一幕或局部一角，切勿输出此注释）。',
        ...rows,
      ].join('\n'));
    }

    // 内置世界书（0 幕待揭晓的已定型 / 独立世态）：平时 0 token，仅当最近 3 楼或玩家本轮输入命中绿灯关键词时按需唤醒
    if (settledMilestones.length > 0 && hasScanContext) {
      const matchedMs = settledMilestones
        .filter((m) => m && isEntryGreenHit(m, scanText))
        .sort((a, b) => (Number(b?.resolvedAt || b?.updatedAt) || 0) - (Number(a?.resolvedAt || a?.updatedAt) || 0))
        .slice(0, 4);
      if (matchedMs.length > 0) {
        const msRows = matchedMs.map((m) => {
          const actors = Array.isArray(m.relatedActors) && m.relatedActors.length ? `（涉事：${m.relatedActors.join('、')}）` : '';
          const bLogs = Array.isArray(m.beatsLog) ? m.beatsLog.filter((b) => b && (b.summary || b.title)) : [];
          if (bLogs.length > 0) {
            const sub = bLogs.map((b, idx) => {
              const bNo = Number(b.beatIndex) || (idx + 1);
              const bFloor = Number(b.floorIndex) || 0;
              const tParts = [bFloor > 0 ? `第${bFloor}楼` : '', b.storyTime ? String(b.storyTime).trim() : ''].filter(Boolean);
              const bMeta = getBeatStateMeta(normalizeBeatState(b.beatState, b));
              const bTitle = b.title ? `《${String(b.title).trim()}》` : '';
              const bSum = String(b.summary || '').replace(/\s+/g, ' ').trim();
              return `  · [${bMeta.label}] 第${bNo}幕${tParts.length ? `（${tParts.join(' · ')}）` : ''}${bTitle}：${bSum}`;
            });
            return [`- 《${m.title}》${actors}`, ...sub].join('\n');
          }
          return `- 《${m.title}》${actors}：${String(m.summary || '').replace(/\s+/g, ' ').trim()}`;
        });
        sections.push([
          '【🌍 幕后世界履历（内置世界书绿灯触发 · 优先级高于世界书静态设定）】',
          '- 以下为本存档近期已真实发生并归档的人物动态与既定事实，相关角色的当前状态、态度与行为必须严格承接下列履历，严禁退回世界书初始静态设定；其中标为[独立世态]的内容主角未必知情，严禁主角凭空全知（文末行动选项/事件包同样不可替主角凭空全知，仅可借合理外部契机自然引线）：',
          ...msRows,
        ].join('\n'));
      }
    }

    return sections.join('\n\n');
  }

  function syncDeferHistoryWithFloors(pd, maxAiFloor, opts = {}) {
    const ret = (normalized, pruned) => (opts?.returnDetail ? { changed: Boolean(normalized || pruned), normalized: Boolean(normalized), pruned: Boolean(pruned) } : Boolean(normalized || pruned));
    if (!pd || typeof pd !== 'object') return ret(false, false);
    const cap = Number.isFinite(Number(maxAiFloor)) ? Number(maxAiFloor) : 0;
    let normalized = false;
    let pruned = false;
    if (!Array.isArray(pd.deferHistory)) {
      pd.deferHistory = [];
      // 兼容旧版孤立 deferCount（仅在当前仍有有效顺延楼层且未越界时迁移 1 条基线）
      const oldFloor = Number(pd.lastDeferFloor) || 0;
      if (oldFloor > 0 && oldFloor <= cap) {
        pd.deferHistory.push({
          floorIndex: oldFloor,
          kind: pd.lastDeferKind || 'missing',
          reason: String(pd.lastDeferReason || ''),
        });
        normalized = true;
      } else if (oldFloor > 0 && cap > 0 && oldFloor > cap) {
        pruned = true;
      } else if ((Number(pd.deferCount) || 0) > 0 && cap <= 0) {
        return ret(false, false);
      }
    }
    const dedupMap = new Map();
    const prevLen = pd.deferHistory.length;
    for (const item of pd.deferHistory) {
      if (!item || typeof item !== 'object') { normalized = true; continue; }
      const fIdx = Number(item.floorIndex) || 0;
      if (fIdx <= 0) { normalized = true; continue; }
      if (cap > 0 && fIdx > cap) { pruned = true; continue; }
      dedupMap.set(fIdx, {
        floorIndex: fIdx,
        kind: item.kind === 'explicit' ? 'explicit' : 'missing',
        reason: String(item.reason || '').slice(0, 120),
      });
    }
    const nextArr = Array.from(dedupMap.values()).sort((a, b) => a.floorIndex - b.floorIndex);
    if (nextArr.length !== prevLen) normalized = true;
    pd.deferHistory = nextArr;
    const newCount = nextArr.length;
    if (pd.deferCount !== newCount) { pd.deferCount = newCount; normalized = true; }
    if (newCount > 0) {
      const last = nextArr[newCount - 1];
      if (pd.lastDeferFloor !== last.floorIndex) { pd.lastDeferFloor = last.floorIndex; normalized = true; }
      if (pd.lastDeferKind !== last.kind) { pd.lastDeferKind = last.kind; normalized = true; }
      if ((pd.lastDeferReason || '') !== last.reason) { pd.lastDeferReason = last.reason; normalized = true; }
    } else {
      if (pd.lastDeferFloor) { pd.lastDeferFloor = null; normalized = true; }
      if (pd.lastDeferKind) { pd.lastDeferKind = ''; normalized = true; }
      if (pd.lastDeferReason) { pd.lastDeferReason = ''; normalized = true; }
    }
    return ret(normalized, pruned);
  }

  function recordDeferOnFloor(pd, floorIndex, kind, reason, maxAiFloor) {
    if (!pd || typeof pd !== 'object') return;
    const fIdx = Number(floorIndex) || 0;
    const cap = Math.max(Number(maxAiFloor) || 0, fIdx);
    syncDeferHistoryWithFloors(pd, cap);
    const map = new Map((pd.deferHistory || []).map((x) => [Number(x.floorIndex), x]));
    if (fIdx > 0) {
      map.set(fIdx, {
        floorIndex: fIdx,
        kind: kind === 'explicit' ? 'explicit' : 'missing',
        reason: String(reason || '').slice(0, 120),
      });
    }
    pd.deferHistory = Array.from(map.values()).sort((a, b) => a.floorIndex - b.floorIndex);
    syncDeferHistoryWithFloors(pd, cap);
  }

  function getAutoInspectCountdown(st, c) {
    if (!c || !c.enabled || c.triggerMode !== 'auto') return null;
    const curAiFloors = countAiFloors();
    const rawLast = Number(st?.floorState?.lastCheckFloor) || 0;
    const lastCheck = Math.min(rawLast, curAiFloors);
    const cdUntil = Number(st?.floorState?.cooldownUntilFloor) || 0;
    if (cdUntil > 0 && curAiFloors < cdUntil) {
      return {
        curAiFloors,
        lastCheck,
        inCooldown: true,
        cooldownUntilFloor: cdUntil,
        cooldownRemaining: Math.max(0, cdUntil - curAiFloors),
        remaining: Math.max(0, cdUntil - curAiFloors),
        isNextInspect: false,
        clamped: rawLast > curAiFloors,
      };
    }
    const hasRemainingQueue = Boolean(st?.queue && Array.isArray(st.queue.beats) && st.queue.beats.some((b) => b.status !== 'consumed'));
    const effectiveInterval = (c.mode === 'arc' && hasRemainingQueue && c.powerSaveCadence)
      ? Math.ceil(c.intervalFloors * 1.5)
      : c.intervalFloors;
    const elapsed = Math.max(0, curAiFloors - lastCheck);
    const remaining = Math.max(0, effectiveInterval - elapsed);
    const isNextInspect = c.mode === 'arc' && hasRemainingQueue;
    return { curAiFloors, lastCheck, effectiveInterval, elapsed, remaining, isNextInspect, inCooldown: false, clamped: rawLast > curAiFloors };
  }

  function stripUndercurrentTags(text) {
    const raw = String(text || '');
    const lower = raw.toLowerCase();
    if (!raw || (lower.indexOf('<undercurrent') < 0 && lower.indexOf('&lt;undercurrent') < 0)) return raw;
    const blocks = findClosedUndercurrentBlocks(raw);
    let out = raw;
    if (blocks.length > 0) {
      for (let i = blocks.length - 1; i >= 0; i--) {
        out = out.slice(0, blocks[i].start) + out.slice(blocks[i].end);
      }
    }
    // UC-03: strip trailing unclosed <undercurrent ...> (or escaped) block when attrs carry title= or summary=
    const outLower = out.toLowerCase();
    if (outLower.indexOf('<undercurrent') >= 0 || outLower.indexOf('&lt;undercurrent') >= 0) {
      const masked = maskNonProseRegions(out);
      const openRe = /(<undercurrent\b([^>]*)>)|(&lt;undercurrent\b((?:(?!&gt;).)*)&gt;)/gi;
      let om;
      let firstUnclosedIdx = -1;
      while ((om = openRe.exec(masked)) !== null) {
        const isEsc = Boolean(om[3]);
        const aStr = isEsc
          ? decodeUcEscapedAttrs(out.slice(om.index + 16, om.index + om[0].length - 4))
          : out.slice(om.index + 13, om.index + om[0].length - 1);
        if (/\b(?:title|summary)\s*=/i.test(aStr)) {
          firstUnclosedIdx = om.index;
          break;
        }
      }
      if (firstUnclosedIdx >= 0) {
        out = out.slice(0, firstUnclosedIdx);
      }
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  function stripClosedUndercurrentTags(text) {
    return stripUndercurrentTags(text);
  }

  // ==================== 主预设 0-Token 只读冲突探测 ====================
  function scanMainPresetConflicts() {
    const conflicts = { classA: [], classB: [], hash: '' };
    try {
      const msgs = typeof readSTMainPresetMessagesShared === 'function' ? readSTMainPresetMessagesShared() : [];
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      const oai = ctx?.chatCompletionSettings || tw?.oai_settings || null;
      const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
      const enabledIds = new Set();
      if (Array.isArray(oai?.prompt_order)) {
        const ord = oai.prompt_order.find((x) => Number(x?.character_id) === 100001 && Array.isArray(x?.order))
          || oai.prompt_order.find((x) => Array.isArray(x?.order));
        if (ord) {
          for (const it of ord.order) {
            if (it && it.enabled !== false && it.identifier) enabledIds.add(it.identifier);
          }
        }
      }
      const reA = /严禁上帝视角|禁止上帝视角|严格锁定主角视角|锁定主角视角|禁止切换视角|不可描写主角视野外|绝对禁止切视角|仅限主角视角|严禁跨视角|视角锁定|不得使用全知视角/;
      const reB = /平行世界|世界平行|群像指导|群像视角|双视角群像|后台群像|每楼小剧场|附带小剧场|小剧场|世界动态|世界演化|后台演化|异地视角|世界线程|世界新闻/;
      const items = prompts.length > 0
        ? prompts.filter((p) => p && !p.marker && (enabledIds.size ? enabledIds.has(p.identifier) : p.enabled !== false))
        : msgs.map((m, idx) => ({ name: `预设段落#${idx + 1}`, content: m.content }));
      const seenA = new Set();
      const seenB = new Set();
      for (const p of items) {
        const name = String(p?.name || p?.identifier || '未命名条目').trim();
        const text = String(p?.content || '');
        const haystack = `${name}\n${text}`;
        if (!haystack.trim()) continue;
        if (reA.test(haystack) && !seenA.has(name)) { seenA.add(name); conflicts.classA.push(name); }
        if (reB.test(haystack) && !seenB.has(name)) { seenB.add(name); conflicts.classB.push(name); }
      }
      conflicts.hash = (conflicts.classA.join('|') + '||' + conflicts.classB.join('|')).slice(0, 200);
    } catch {}
    return conflicts;
  }

  // ==================== 构造注入给正文模型的「四段式导播单 + 本卷前情回灌」 ====================
  const UC_INJ_START = '<!-- MKW_UC_BLOCK_START -->';
  const UC_INJ_END = '<!-- MKW_UC_BLOCK_END -->';
  function wrapUcInjectionBlock(text) {
    const body = String(text || '').trim();
    if (!body) return '';
    return `${UC_INJ_START}\n${body}\n${UC_INJ_END}`;
  }

  function buildDirectorInjectionPrompt(st, c = getConfig(), extraScanText = '') {
    if (!c.enabled || !st) return '';
    const factSheet = buildLedgerFactSheetBlock(st, c, extraScanText);
    const pd = st.pendingDirective;
    if (!pd || (pd.status !== 'armed' && pd.status !== 'injected')) {
      return wrapUcInjectionBlock(factSheet);
    }

    const parts = [];
    parts.push('【暗流双视角导播 · 仅本轮生效 · 阅后即焚】');

    // 幕间留白软降压：仅当紧邻上一 AI 楼层刚消费过暗流且非同楼重摇时追加 1 行软提示（不阻塞队列武装）
    try {
      const latestAiForSoft = getLatestAiFloorInfo();
      if (!pd.isSwipeRetry && st.lastConsumed && latestAiForSoft.floorIndex >= 0 && st.lastConsumed.floorIndex === latestAiForSoft.floorIndex) {
        parts.push('（节奏提示：上一楼刚演出过暗流；若本楼剧情紧扣且连切效果极佳可照常演出，否则可放心顺延留白一轮以保持阅读呼吸感。）');
      }
    } catch {}

    // 本地 0-Token 拼接本卷已演前情（解决未到巡检楼层怎么衔接上一幕）
    const arcHist = Array.isArray(st.arcHistory)
      ? st.arcHistory.filter((h) => !pd.arcId || !h.arcId || h.arcId === pd.arcId)
      : [];
    if (arcHist.length > 0) {
      parts.push('【本卷前情脉络（仅供你衔接因果，严禁在主线正文里让主角凭空知晓）】');
      arcHist.forEach((h, i) => {
        parts.push(`- 第${h.beatIndex || (i + 1)}幕《${h.title || '暗流'}》：${h.summary || h.rawExcerpt || ''}`);
      });
    }

    // 导播正文
    if (pd.title) parts.push(`【本幕主题】${pd.title}`);
    parts.push(String(pd.directorText || '').trim());

    // 软否决权（Soft Defer）+ 局部豁免 + 标签格式规范
    const softBlockHint = c.softSummaryBlock
      ? '并在标签内开头附带一行不可见注释 <!-- UNDERCURRENT_ISOLATION: 非主角显性经历，总结与填表模型请勿录入主角记忆 -->，'
      : '';
    const wcMap = {
      '300-500': '常规 300–500 字（大跳时蒙太奇可放宽至 450–750 字）',
      '500-800': '常规 500–800 字（大跳时蒙太奇可放宽至 750–1200 字）',
      '800-1200': '常规 800–1200 字（大跳时蒙太奇可放宽至 1200–1800 字）',
      'unlimited': '篇幅不限，按叙事需要自然写透即可',
    };
    const wcRule = wcMap[c.wordCountRange] || wcMap['500-800'];
    const summaryRangeMap = {
      '300-500': '60-140字电报式硬事实摘要',
      '500-800': '80-170字电报式硬事实摘要',
      '800-1200': '100-200字电报式硬事实摘要',
      'unlimited': '120-230字电报式硬事实摘要',
    };
    const summaryLenRule = summaryRangeMap[c.wordCountRange] || summaryRangeMap['500-800'];
    const summarySpec = `${summaryLenRule}（电报式情报档案体，只记硬事实：人物与地点、关键行动与核心对话结论、信息/立场/局势变化、具体实体道具与未解伏笔锚点；严禁重复 time 属性里已写的时间，严禁写服饰质感、环境光影、心理抒情与收尾氛围句）`;

    if (pd.isConvergence) {
      parts.push([
        '【交汇幕正史落盘铁律 · 写进标签外正文】',
        '- 本幕为本卷暗流的收束交汇幕：请直接将本幕内容自然融入【正常主线正文（不要使用暗流折叠标签包裹）】，使其正式成为主角世界可感知的正史事实，以便后续正文与总结插件自然记住来龙去脉。',
        '- 你可根据当前剧情合理性，自主选择以下三种落盘手法之一（严禁生硬机械自爆）：',
        '  (A) 渠道揭晓全貌：通过 NPC 转述、截获信件/情报、新闻广播、熟人坦白或现场复盘等合理渠道，把前几幕的因果自然说破；',
        '  (B) 落地公开结果：前几幕暗中推动的后果正式兑现或爆发，把公开结果写进正史，隐秘过程留待后文反查；',
        '  (C) 冰山一角+可追查钩子：只在正文中落下清晰可见的异常现象、物件或流言锚点，把追查主动权留给玩家。',
        `- 【必附不可见落盘回执】只要你在本楼正文中完成了本幕交汇落盘，请务必在整条回复的最末尾附带一行前端不可见的 HTML 注释回执：<!-- MKW_UC_DONE: ${summarySpec} -->（请勿省略此注释，否则后台会误以为你顺延了本幕）。`,
      ].join('\n'));
      parts.push([
        '【插入位置、文风承接与顺延红线】',
        c.smartDefer
          ? `- 【自主时机判断（Soft Defer）】暗流导播仅作剧情辅助，你拥有本轮最终判断权。下笔前请结合本轮玩家输入、当前主线氛围与本幕对应的剧情时间节点，自主判断此刻融入交汇还是顺延更自然：若玩家转向导致交汇前提失效，或你判断此刻融入会破坏当楼体验，则顺延本幕（不输出 <!-- MKW_UC_DONE --> 或 <undercurrent>，仅在整条回复最末尾附带一行不可见注释：<!-- MKW_UC_DEFER: 20字内简短顺延理由 -->）；若当下时机契合，则自然融入正文并附落盘回执。${c.deferOnIntimate ? '【肉戏顺延已开启】若本楼主线正处于亲密/欢好戏份，直接顺延本幕（输出 <!-- MKW_UC_DEFER: 亲密戏顺延 -->），严禁在本楼输出暗流或强行打断。' : ''}`
          : (c.deferOnIntimate ? '- 【肉戏顺延已开启】若本楼主线正处于亲密/欢好戏份，直接顺延本幕（不输出 <!-- MKW_UC_DONE -->，仅在回复最末尾输出 <!-- MKW_UC_DEFER: 亲密戏顺延 -->），严禁在本楼输出暗流或强行打断。' : ''),
        '- 【文风与人称无缝承接】严格承接当前聊天楼层的语言、叙事人称与文风基调，严禁破坏主预设原有的状态栏、思维链（<thinking> 等）或格式标签。',
        `- 【独立字数红线】本幕交汇戏份参考篇幅：${wcRule}，严禁为了塞入交汇戏而敷衍主角当下的正常互动。`,
      ].filter(Boolean).join('\n'));
    } else {
      const singleDualHint = c.mode === 'single'
        ? '- 【单轮双层弹性落盘】若本幕属于已经公开影响世界/现实局势的事件（如禁令落地、公开流言、关系公开变化），可直接将公开结果写入正常正文（并在回复最末尾附带 <!-- MKW_UC_DONE: ' + summarySpec + ' -->），仅把不便让主角知晓的幕后私密算计放进 <undercurrent> 内；若本幕属于纯私密/远景/独处心境，则整体放入 <undercurrent> 标签内即可。'
        : '';
      parts.push([
        '【插入位置、兼容与隔离红线】',
        c.smartDefer
          ? `- 【自主时机判断（Soft Defer）】暗流导播仅作剧情辅助，你拥有本轮最终判断权。下笔前请结合本轮玩家输入、当前主线氛围与本幕对应的剧情时间节点，自主判断此刻切镜演出还是顺延更自然：若玩家转向导致本幕前提/因果失效，或你判断此刻切镜不合适，则顺延本幕（不输出 <undercurrent> 或 <!-- MKW_UC_DONE -->，仅在整条回复最末尾附带一行不可见注释：<!-- MKW_UC_DEFER: 20字内简短顺延理由 -->）；若当下时机契合，则正常演出。${c.deferOnIntimate ? '【肉戏顺延已开启】若本楼主线正处于亲密/欢好戏份，直接顺延本幕（输出 <!-- MKW_UC_DEFER: 亲密戏顺延 -->），严禁在本楼输出暗流。' : ''}`
          : (c.deferOnIntimate ? '- 【肉戏顺延已开启】若本楼主线正处于亲密/欢好戏份，直接顺延本幕（不输出 <undercurrent>，仅在回复最末尾输出 <!-- MKW_UC_DEFER: 亲密戏顺延 -->），严禁在本楼输出暗流。' : ''),
        '- 【单轮局部豁免与防重接管】正文主线严格遵循当前楼层的语言、人称与文风基调，严禁破坏主预设原有的状态栏、思维链（<thinking> 等）或格式标签；仅在 <undercurrent> 标签内部临时豁免“锁定主角视角”限制，写完即刻回归主角视角。若主预设自带“平行世界 / 群像指导 / 世界动态 / 每楼小剧场”等同类板块，本轮请由 <undercurrent> 统一承接异处群像描写，暂不额外另开同类板块，避免重复。',
        singleDualHint,
        `- 【固定文末位置与严禁标签外引子红线】请务必先把本楼完整的主线正文全部写完，再将本段群像暗流统一放在【本楼正常主线正文的末尾】（不要插在主线正文半路打断阅读流，也不要破坏主预设底部的状态栏/选项块），并用 <undercurrent title="4-8字不含剧透的意象小标题" time="本幕剧情内时间坐标（如4月17日下午/三日前雨夜/与主线同步，无日期卡写相对时段）" summary="${summarySpec}">...</undercurrent> 完整包裹（${softBlockHint}本段暗流字数要求：${wcRule}）。`,
        '- 【标签独立成段防粘连】<undercurrent ...> 开头标签之前与 </undercurrent> 闭合标签之后必须各留一个空行，使其与前后正文或任何其他区块独立分段；且 </undercurrent> 必须完整包住本段暗流的最后一句尾拍，绝不把收尾句落在闭合标签外面。',
        '- 【严禁标签外泄密过渡】严禁在 <undercurrent> 标签外部写任何“与此同时、远在某处、另一边、其实早在几天前……”的上帝视角切镜引子或预告句！所有异处铺垫、过渡与远景描写必须 100% 放在 <undercurrent> 标签内部，确保剥离标签后主线正文完全纯净连贯、零上帝视角残留。',
        '- 【反大纲扩写腔 · 高自由度临场发挥】导播单只是弹性引子与氛围方向，绝非写死的逐字剧本，严禁机械复述要点或写说明书式概括！请顺着当下手感与主预设基调自由演活——该沉静留白就留白，该轻松搞笑、角色顺势倒贴或按主预设尺度自然推进亲密互动就大胆自然地写，按本幕气质自然收笔（余韵留白、对话截断、动作落定或悬念余震皆可），严禁每幕都机械写成“镜头定格在……的瞬间”。',
        '- 【主次时间铁律与时间弹性吸附】唯一红线：推进幕的落笔时间严禁超越本楼主线当前时间（绝不提前剧透未来）。在此底线内，鼓励正文自然写出清晰的时间坐标、时段光影或相对先后（如“三日前的雨夜”“同日下午三点”“就在主线交锋的同时”），尤其是倒叙/前史幕须让读者一眼看清时间先后；同时在标签 time="..." 属性中标明本幕对应的剧情内时间坐标（便于数十楼后收回伏笔时对照，绝不把旧事误当当下）。若本幕需等主线推进到前置条件才合时机，按软顺延规则输出 <!-- MKW_UC_DEFER: 理由 --> 等待。',
        '- 【独立字数与反全知红线】此段暗流属于额外独立附加内容，完全不计入主预设规定的主线正文字数——你必须先写足完整的主线正文，再额外写出本段暗流，严禁为了写暗流而压缩主线正文；严禁切镜角色凭空知晓主角未公开的心理或行动；严禁结尾旁白升华或喊口号，留白即止。',
        '- 【文末附属板块软引导原则】若主预设在正文后附带行动选项、事件包、剧情推荐或剧情小结，严禁直接把 <undercurrent> 里的未公开内幕写成主角凭空全知或提前剧透整套幕后底牌；如需借选项/事件包为玩家提供切入暗线的入口，请只通过符合当下世界观的合理外部契机（异常消息、来电、旁人异样、偶遇、现场端倪或直觉疑心等）自然引出“去撞线/去查证”的钩子，保留发现真相的戏剧过程。',
        c.presetCompatMode ? '- 【强预设容器兼容】若主预设要求使用 <content> 等容器标签包裹正文，请将 <undercurrent ...>...</undercurrent> 独立成段置于正文容器内部末尾（或紧接正文容器闭合之后、底部状态栏/附页/选项块之前）；严禁将 <undercurrent> 或任何尖括号标签写入思维链/规划块（如 <wave_plan>、<thinking> 等）内。' : '',
      ].filter(Boolean).join('\n'));
    }

    if (factSheet) parts.push(factSheet);

    const intimateClause = c.deferOnIntimate ? '（已开启肉戏顺延：若本楼正处亲密/欢好戏份，直接顺延）' : '';
    if (pd.isConvergence) {
      parts.push([
        '【本轮自主决策闭环（交汇或顺延完全对等，严禁静默遗漏）】',
        `请结合本轮玩家输入、主线节奏与本幕时间节点，自主决定交汇或顺延${intimateClause}：`,
        `- 适合本楼 → 交汇落盘：将本幕内容自然融入正常主线正文（不用 <undercurrent> 包裹），并在整条回复最末尾（所有状态栏/仪表盘/折叠面板之外）附带一行不可见 HTML 注释回执：<!-- MKW_UC_DONE: ${summaryLenRule}（电报式硬事实，保留人物/地点/行动/局势变化/道具伏笔） -->。`,
        '- 更宜顺延 → 顺延本幕：不写交汇戏，仅在整条回复最末尾（所有状态栏/仪表盘/折叠面板之外）输出一行不可见 HTML 注释回执：<!-- MKW_UC_DEFER: 20字内具体顺延理由 -->。',
      ].join('\n'));
    } else {
      parts.push([
        '【本轮自主决策闭环（演出或顺延完全对等，严禁静默遗漏）】',
        `请结合本轮玩家输入、主线节奏与本幕时间节点，自主决定演出或顺延${intimateClause}：`,
        `- 适合本楼 → 演出本幕：写完完整主线正文后，在【主线正文末尾、底部状态栏/仪表盘/选项块之前】独立成段输出 <undercurrent title="4-8字意象小标题" time="剧情内时间坐标" summary="${summaryLenRule}（电报式硬事实，保留人物/地点/行动/局势变化/道具伏笔）">...</undercurrent>（字数参考：${wcRule}）。`,
        '- 更宜顺延 → 顺延本幕：不输出 <undercurrent>，仅在整条回复最末尾（所有状态栏/仪表盘/折叠面板之外）输出一行不可见 HTML 注释回执：<!-- MKW_UC_DEFER: 20字内具体顺延理由 -->。',
      ].join('\n'));
    }

    return wrapUcInjectionBlock(parts.join('\n\n'));
  }

  // ==================== 酒馆多通道原生注入与阅后即焚清理 ====================
  function clearInjectionChannel() {
    lastInjectedSig = '';
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      if (ctx && typeof ctx.setExtensionPrompt === 'function') {
        const pos = ctx.extension_prompt_types?.IN_CHAT ?? 1;
        const role = ctx.extension_prompt_roles?.SYSTEM ?? 0;
        ctx.setExtensionPrompt(PROMPT_KEY, '', pos, 0, false, role);
      }
    } catch {}
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      if (typeof tw?.setExtensionPrompt === 'function') {
        tw.setExtensionPrompt(PROMPT_KEY, '', 1, 0, false, 0);
      }
    } catch {}
    try {
      const uninject = typeof getHelperFn === 'function' ? getHelperFn('uninjectPrompts') : null;
      if (typeof uninject === 'function') uninject([PROMPT_KEY]);
    } catch {}
  }

  function syncInjectionChannel() {
    const c = getConfig();
    const st = getScopeState();
    const promptText = buildDirectorInjectionPrompt(st, c);
    if (!promptText) {
      clearInjectionChannel();
      return { injected: false, channel: 'none', length: 0 };
    }
    let channel = 'hook_only';
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      if (ctx && typeof ctx.setExtensionPrompt === 'function') {
        const pos = ctx.extension_prompt_types?.IN_CHAT ?? 1;
        const role = ctx.extension_prompt_roles?.SYSTEM ?? 0;
        ctx.setExtensionPrompt(PROMPT_KEY, promptText, pos, 0, false, role);
        channel = 'setExtensionPrompt';
      } else {
        const tw = typeof getTopWin === 'function' ? getTopWin() : window;
        if (typeof tw?.setExtensionPrompt === 'function') {
          tw.setExtensionPrompt(PROMPT_KEY, promptText, 1, 0, false, 0);
          channel = 'win.setExtensionPrompt';
        }
      }
    } catch {}
    if (channel === 'hook_only') {
      try {
        const inject = typeof getHelperFn === 'function' ? getHelperFn('injectPrompts') : null;
        if (typeof inject === 'function') {
          inject([{
            id: PROMPT_KEY,
            position: 'in_chat',
            depth: 0,
            role: 'system',
            should_scan: false,
            content: promptText,
          }]);
          channel = 'TavernHelper.injectPrompts';
        }
      } catch {}
    }
    lastInjectedSig = `${st.pendingDirective?.id || ''}:${promptText.length}`;
    return { injected: true, channel, length: promptText.length };
  }

  function detectInjectionCapabilities() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const tw = typeof getTopWin === 'function' ? getTopWin() : window;
    const hasSetExt = typeof ctx?.setExtensionPrompt === 'function' || typeof tw?.setExtensionPrompt === 'function';
    const hasHelperInject = typeof (typeof getHelperFn === 'function' ? getHelperFn('injectPrompts') : null) === 'function';
    const hasEventSource = Boolean(ctx?.eventSource?.on || tw?.eventSource?.on);
    const hasEventOn = typeof eventOn === 'function' || typeof tw?.eventOn === 'function';
    return { hasSetExt, hasHelperInject, hasEventSource, hasEventOn };
  }

  // ==================== 删楼/回档幂等同步 ====================
  function reconcileRollback(st, opts = {}) {
    const chat = getStChatArray();
    const curLen = chat.length;
    if (!st || curLen === 0) return false;
    let changed = false;
    let stateNormalized = false;

    if (Array.isArray(st.arcHistory) && st.arcHistory.length > 0) {
      const kept = st.arcHistory.filter((h) => !Number.isInteger(h.floorIndex) || h.floorIndex < curLen);
      if (kept.length !== st.arcHistory.length) {
        st.arcHistory = kept;
        changed = true;
      }
    }
    if (st.queue && Array.isArray(st.queue.beats)) {
      let earliestRolledBack = null;
      for (const b of st.queue.beats) {
        if (b.status === 'consumed' && Number.isInteger(b.floorIndex) && b.floorIndex >= curLen) {
          b.status = 'pending';
          b.floorIndex = null;
          b.swipeId = null;
          b.summary = '';
          b.consumedAt = null;
          changed = true;
          if (!earliestRolledBack || (Number(b.beatIndex) || 0) < (Number(earliestRolledBack.beatIndex) || 0)) {
            earliestRolledBack = b;
          }
        }
      }
      if (earliestRolledBack) {
        const pdBeatIdx = st.pendingDirective ? (Number(st.pendingDirective.beatIndex) || Infinity) : Infinity;
        if (!st.pendingDirective || (Number(earliestRolledBack.beatIndex) || 0) < pdBeatIdx) {
          if (st.pendingDirective && st.pendingDirective.id !== earliestRolledBack.id) {
            const curArmedBeat = st.queue.beats.find((b) => b.id === st.pendingDirective.id && b.status === 'injected');
            if (curArmedBeat) curArmedBeat.status = 'pending';
          }
          armBeatAsPending(st, earliestRolledBack, st.queue, 'rollback');
        }
      } else if (changed && !st.pendingDirective) {
        const nextPending = st.queue.beats.find((b) => b.status === 'pending');
        if (nextPending) {
          armBeatAsPending(st, nextPending, st.queue, 'rollback');
        }
      }
    }
    if (st.pendingDirective) {
      const deferSync = syncDeferHistoryWithFloors(st.pendingDirective, Math.max(0, curLen - 1), { returnDetail: true });
      if (deferSync.pruned) changed = true;
      else if (deferSync.normalized) stateNormalized = true;
    }
    if (st.floorState) {
      const curAiFloorsRb = countAiFloors();
      if (st.floorState.lastProcessedSig && curLen <= (Number(st.floorState.lastAiFloor) || 0)) {
        st.floorState.lastProcessedSig = '';
        changed = true;
      }
      if ((Number(st.floorState.cooldownStartFloor) || 0) > curAiFloorsRb) {
        st.floorState.cooldownStartFloor = Math.min(Number(st.floorState.cooldownStartFloor) || 0, curAiFloorsRb);
        changed = true;
      }
    }
    if (st.lastConsumed && Number.isInteger(st.lastConsumed.floorIndex) && st.lastConsumed.floorIndex >= curLen) {
      st.lastConsumed = null;
      changed = true;
    }
    // v2.5.38: 同步裁剪账本与内置世界书中已超出当前楼层的幕次，若收官幕被删则自动退回进行中并清零留白
    const pruneEntryBeats = (entry) => {
      if (!entry || !Array.isArray(entry.beatsLog) || entry.beatsLog.length === 0) return { pruned: false, unrevealed: false };
      const before = entry.beatsLog.length;
      entry.beatsLog = entry.beatsLog.filter((b) => !Number.isInteger(b?.floorIndex) || b.floorIndex < curLen);
      let unrevealed = false;
      entry.beatsLog.forEach((b) => {
        if (b && b.beatState === 'revealed' && Number.isInteger(b.revealedFloor) && b.revealedFloor >= curLen) {
          b.beatState = 'pending';
          delete b.revealedFloor;
          delete b.revealNote;
          unrevealed = true;
        }
      });
      const pruned = entry.beatsLog.length !== before;
      if (pruned || unrevealed) {
        const lastB = entry.beatsLog[entry.beatsLog.length - 1];
        if (pruned) {
          entry.summary = lastB ? String(lastB.summary || '').trim() : entry.summary;
          entry.lastTouchedFloor = lastB && Number(lastB.floorIndex) > 0 ? Number(lastB.floorIndex) : Math.max(0, curLen - 1);
        }
        entry.updatedAt = safeNow();
      }
      return { pruned, unrevealed };
    };
    if (Array.isArray(st.ledger?.activeThreads)) {
      for (let i = st.ledger.activeThreads.length - 1; i >= 0; i--) {
        const t = st.ledger.activeThreads[i];
        const pr = pruneEntryBeats(t);
        if (pr.pruned || pr.unrevealed) {
          changed = true;
          if (pr.pruned) {
            if (st.queue && t.arcId && t.arcId === st.queue.arcId) {
              const rem = st.queue.beats.filter((b) => b.status === 'consumed').length;
              t.status = 'active';
              t.stage = `进行中 ${rem}/${st.queue.beats.length}`;
            } else if (t.beatsLog.length === 0 && (!st.queue || t.arcId !== st.queue.arcId)) {
              st.ledger.activeThreads.splice(i, 1);
            }
          }
        }
      }
    }
    if (Array.isArray(st.ledger?.milestones)) {
      for (let i = st.ledger.milestones.length - 1; i >= 0; i--) {
        const m = st.ledger.milestones[i];
        const pr = pruneEntryBeats(m);
        if (pr.pruned || pr.unrevealed) {
          changed = true;
          if (pr.pruned) {
            if (st.queue && m.arcId && m.arcId === st.queue.arcId) {
              const [movedBack] = st.ledger.milestones.splice(i, 1);
              const rem = st.queue.beats.filter((b) => b.status === 'consumed').length;
              st.ledger.activeThreads.unshift({
                ...movedBack,
                status: 'active',
                stage: `进行中 ${rem}/${st.queue.beats.length}`,
                updatedAt: safeNow(),
              });
              if (st.floorState) st.floorState.cooldownUntilFloor = 0;
            } else if (m.beatsLog.length === 0) {
              st.ledger.milestones.splice(i, 1);
            }
          }
        }
      }
    }
    if (changed && st.queue && Array.isArray(st.queue.beats) && st.queue.beats.some((b) => b.status !== 'consumed')) {
      if (st.floorState && st.floorState.cooldownUntilFloor) st.floorState.cooldownUntilFloor = 0;
    }
    if (changed) {
      appendWorkLog(st, {
        kind: 'rollback',
        title: '检测到删楼/回档，自动回滚暗流进度',
        summary: `当前聊天共 ${curLen} 楼，已同步回滚账本/世界书与队列状态。`,
      });
      saveScopeState(st);
      syncInjectionChannel();
      if (!opts?.silentEmit) emitChanged({ reason: 'rollback' });
    } else if (stateNormalized) {
      saveScopeState(st);
    }
    return changed;
  }

  function armBeatAsPending(st, beat, queue, source = 'queue') {
    if (!st || !beat) return null;
    const totalBeats = Array.isArray(queue?.beats) ? queue.beats.length : 1;
    const isConvergence = Boolean(beat.isConvergence);
    st.pendingDirective = {
      id: beat.id || uid('dir'),
      source,
      title: beat.title || `第${beat.beatIndex || 1}幕`,
      lens: beat.lens || '',
      directorText: beat.directorText || '',
      beatIndex: beat.beatIndex || 1,
      arcId: queue?.arcId || '',
      isConvergence,
      beatIntent: beat.beatIntent || '',
      deferHistory: [],
      deferCount: 0,
      lastDeferFloor: null,
      lastDeferKind: '',
      lastDeferReason: '',
      status: 'armed',
      createdAt: safeNow(),
    };
    beat.status = st.pendingDirective.status === 'armed' ? 'injected' : 'pending';
    return st.pendingDirective;
  }

  // ==================== 暗流上下文来源组装与轻量化 Token 估算 ====================
  function buildUcContextRequestArgs(c, cardTakeover, cardFallbackTitles, cardFallbackUids) {
    const useAuto = (c?.contextSource || 'auto') !== 'planner';
    const rawCfg = (typeof cfg !== 'undefined' && cfg && typeof cfg === 'object') ? cfg : {};
    const baseCtx = rawCfg.context && typeof rawCfg.context === 'object' ? { ...rawCfg.context } : {};
    // 若策划页设为“不附带楼层”，暗流自动兜底补带最近 6 楼正文，不篡改玩家策划页设置
    if (!baseCtx.floorMode || baseCtx.floorMode === 'none') {
      baseCtx.floorMode = 'recent';
      baseCtx.recentFloors = Math.max(6, Number(baseCtx.recentFloors) || 6);
    }
    const effCfg = useAuto
      ? {
          ...rawCfg,
          workMode: 'chat',
          context: {
            ...baseCtx,
            includeSourceBooks: true,
            worldbookSelections: null,
            filterPluginDataEntries: false,
          },
        }
      : { ...rawCfg, context: baseCtx };
    const collectOpts = {
      undercurrentAutoMode: useAuto,
      skipTargetLibrary: true,
      excludeUcSpecEntries: Boolean(cardTakeover?.effective),
      excludeEntryTitles: cardTakeover?.effective ? (cardFallbackTitles || []) : [],
      excludeEntryUids: cardTakeover?.effective ? (cardFallbackUids || []) : [],
    };
    return { useAuto, effCfg, collectOpts };
  }

  function getUcEstimateSignature(c = getConfig()) {
    const scope = getScopeKey();
    const rawCfg = (typeof cfg !== 'undefined' && cfg && typeof cfg === 'object') ? cfg : {};
    const ctxCfg = rawCfg.context || {};
    let selKey = 'null';
    if (c.contextSource === 'planner') {
      try {
        selKey = ctxCfg.includeSourceBooks === false ? 'off' : JSON.stringify(ctxCfg.worldbookSelections || null);
      } catch {
        selKey = 'err';
      }
    }
    const chatLen = getStChatArray().length;
    return `${scope}|${c.contextSource}|${ctxCfg.floorMode || 'recent'}|${ctxCfg.recentFloors || 6}|${chatLen}|${selKey}`;
  }

  function calcEstTokensSafe(text) {
    const s = String(text || '');
    if (!s) return 0;
    if (typeof estimateTextTokens === 'function') return estimateTextTokens(s);
    return Math.round(s.length * 0.62);
  }

  function formatUcTokens(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num >= 10000) {
      return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万`;
    }
    if (typeof formatTokenCount === 'function') return formatTokenCount(num);
    if (num >= 1000) return `${(num / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(num);
  }

  async function estimateUndercurrentContext({ force = false } = {}) {
    const c = getConfig();
    const sig = getUcEstimateSignature(c);
    const now = safeNow();
    if (!force && ucCtxEstimateCache && ucCtxEstimateCache.sig === sig && (now - ucCtxEstimateCache.at) < 5000) {
      return ucCtxEstimateCache.data;
    }
    const cardTakeover = getCardTakeoverState();
    let cardFallbackTitles = [];
    let cardFallbackUids = [];
    if (cardTakeover.effective) {
      try {
        const specScan = await ensureCardSpecScan();
        cardFallbackTitles = Array.isArray(specScan?.fallbackTitles) ? specScan.fallbackTitles : [];
        cardFallbackUids = Array.isArray(specScan?.fallbackUids) ? specScan.fallbackUids : [];
      } catch {}
    }
    let fullCtx = null;
    let liveVarsText = '';
    try {
      liveVarsText = await collectCardLiveVarsText();
    } catch {}
    try {
      if (typeof collectFullContext === 'function') {
        const { effCfg, collectOpts } = buildUcContextRequestArgs(c, cardTakeover, cardFallbackTitles, cardFallbackUids);
        fullCtx = await collectFullContext(effCfg, collectOpts);
      }
    } catch {}

    const fullText = stripClosedUndercurrentTags(String(fullCtx?.text || '').trim());
    const fullTokens = calcEstTokensSafe(fullText);
    const varsTokens = calcEstTokensSafe(liveVarsText);
    const totalTokens = fullTokens + varsTokens;
    const bd = fullCtx?.ucBreakdown || {
      mode: c.contextSource === 'planner' ? 'planner' : 'auto',
      bookCount: 0,
      keptEntries: 0,
      storyEntries: 0,
      storyChars: 0,
      dbSummaryCount: 0,
      dbSummaryChars: 0,
      cardChars: 0,
      chatChars: 0,
      chatFloorsCount: 0,
      skippedVarRulesCount: 0,
      skippedEjsBaseCount: 0,
      skippedUiNoiseCount: 0,
      skippedBooksCount: 0,
      skippedTitles: [],
    };
    const ratio = fullText.length > 0 ? Math.max(0.28, Math.min(0.95, fullTokens / fullText.length)) : 0.62;
    const storyTokens = Math.round((bd.storyChars || 0) * ratio);
    const dbTokens = Math.round((bd.dbSummaryChars || 0) * ratio);
    const cardAndVarsTokens = Math.round((bd.cardChars || 0) * ratio) + varsTokens;
    const chatTokens = Math.round((bd.chatChars || 0) * ratio);
    const skippedTotal = (bd.skippedVarRulesCount || 0) + (bd.skippedEjsBaseCount || 0) + (bd.skippedUiNoiseCount || 0);
    const mode = c.contextSource === 'planner' ? 'planner' : 'auto';
    let warnKind = '';
    if (mode === 'auto' && totalTokens >= 800000) warnKind = 'near_1m';
    else if (mode === 'planner' && (bd.keptEntries || 0) === 0) warnKind = 'planner_empty';

    const data = {
      mode,
      totalTokens,
      storyTokens,
      storyEntries: bd.storyEntries || 0,
      dbTokens,
      dbSummaryCount: bd.dbSummaryCount || 0,
      cardAndVarsTokens,
      hasLiveVars: Boolean(liveVarsText),
      chatTokens,
      chatFloorsCount: bd.chatFloorsCount || 0,
      bookCount: bd.bookCount || 0,
      keptEntries: bd.keptEntries || 0,
      skippedTotal,
      skippedVarRulesCount: bd.skippedVarRulesCount || 0,
      skippedEjsBaseCount: bd.skippedEjsBaseCount || 0,
      skippedUiNoiseCount: bd.skippedUiNoiseCount || 0,
      skippedBooksCount: bd.skippedBooksCount || 0,
      warnKind,
    };
    ucCtxEstimateCache = { sig, at: safeNow(), data };
    return data;
  }

  // ==================== 静默 LLM 导播生成（默认自动全盘挑选并保留数据库总结，支持切换跟随策划勾选；绝不自动重试） ====================
  async function collectWorldAndChatContextForDirector(st) {
    const c = getConfig();
    const cardTakeover = getCardTakeoverState();
    let cardUcSpecText = '';
    let cardFallbackTitles = [];
    let cardFallbackUids = [];
    let cardLiveVarsText = '';
    if (cardTakeover.effective) {
      const specScan = await ensureCardSpecScan();
      cardUcSpecText = String(specScan?.specText || '');
      cardFallbackTitles = Array.isArray(specScan?.fallbackTitles) ? specScan.fallbackTitles : [];
      cardFallbackUids = Array.isArray(specScan?.fallbackUids) ? specScan.fallbackUids : [];
    }
    // v2.8.02: 无论是否接管，只要当前角色卡存在 MVU/ERA 实时变量，均采集实时变量快照供暗流感知最新状态
    try {
      cardLiveVarsText = await collectCardLiveVarsText();
    } catch {}
    let plannerFullText = '';
    let plannerCharName = '';
    try {
      if (typeof collectFullContext === 'function') {
        const { effCfg, collectOpts } = buildUcContextRequestArgs(c, cardTakeover, cardFallbackTitles, cardFallbackUids);
        const fullCtx = await collectFullContext(effCfg, collectOpts);
        plannerFullText = stripClosedUndercurrentTags(String(fullCtx?.text || '').trim());
        plannerCharName = String(fullCtx?.charName || '未命名角色卡');
      }
    } catch (err) {
      console.warn('[幕后工坊·暗流] 采集暗流上下文失败，回退基础采集:', err);
    }

    // 长期账本与内置世界书摘要（v2.7.5：与外部镜像世界书严格互斥——开了镜像世界书且已在上下文中带入时，不重复罗列内置底表，仅留调度元数据）
    const extWb = getActiveExtWorldbookState(c);
    const skipLedgerByExtWb = Boolean(extWb.active && plannerFullText && isExtWorldbookPresentInContext(plannerFullText, extWb.bookName));
    const ledgerLines = [];
    const curAiFloorsForCtx = countAiFloors();
    const pendingMilestones = (st.ledger.milestones || []).filter((m) => m && getThreadBeatStats(m).pending > 0);
    const settledMilestones = (st.ledger.milestones || []).filter((m) => m && getThreadBeatStats(m).pending === 0);
    const unresolvedList = [...(st.ledger.activeThreads || []), ...pendingMilestones].slice(0, MAX_ACTIVE_THREADS);
    if (skipLedgerByExtWb) {
      ledgerLines.push(`【历史暗流档案来源说明】本卡已开启外部镜像世界书「${extWb.bookName}」且已随上文世界书一并传入，请直接参阅上文镜像世界书中的暗流条目，此处不再重复罗列内置底表。`);
    } else {
      if (unresolvedList.length > 0) {
        ledgerLines.push('【未揭晓暗流档案（含进行中与已收官待揭晓 · 可供留白/回响/翻牌）】');
        unresolvedList.forEach((t, idx) => {
          const tagLbl = formatThreadStatusTag(t, curAiFloorsForCtx);
          const bLogs = Array.isArray(t.beatsLog) ? t.beatsLog : [];
          const beatBrief = bLogs.length > 0
            ? ' | ' + bLogs.map((b) => {
              const bm = getBeatStateMeta(normalizeBeatState(b.beatState, b));
              const bTimeTag = [Number(b.floorIndex) > 0 ? `第${b.floorIndex}楼` : '', b.storyTime ? String(b.storyTime).trim() : ''].filter(Boolean).join('·');
              return `第${b.beatIndex}幕[${bm.label}${bTimeTag ? `@${bTimeTag}` : ''}]《${b.title || ''}》`;
            }).join('；')
            : '';
          ledgerLines.push(`${idx + 1}. [${tagLbl}] ${t.title}：${t.summary}${t.anchor ? `（锚点：${t.anchor}）` : ''}${beatBrief}`);
        });
      }
      if (settledMilestones.length > 0) {
        ledgerLines.push('【🌍 内置世界书 · 已定型履历（最近 6 条 · 仅作既定世界背景）】');
        settledMilestones.slice(-6).forEach((m) => {
          ledgerLines.push(`- ${m.title}：${m.summary}`);
        });
      }
    }
    const recentVolumesForHot = [...(st.ledger.activeThreads || []), ...(st.ledger.milestones || [])]
      .sort((a, b) => (Number(b?.updatedAt || b?.resolvedAt) || 0) - (Number(a?.updatedAt || a?.resolvedAt) || 0))
      .slice(0, 3);
    const hotActorCounts = new Map();
    recentVolumesForHot.forEach((v) => {
      const actors = Array.isArray(v?.relatedActors) && v.relatedActors.length ? v.relatedActors : getEffectiveKeywords(v).slice(0, 4);
      actors.forEach((a) => {
        const name = String(a || '').trim();
        if (name && name.length >= 2 && name.length <= 12) {
          hotActorCounts.set(name, (hotActorCounts.get(name) || 0) + 1);
        }
      });
    });
    const recentHotActors = Array.from(hotActorCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name]) => name);
    if (recentHotActors.length > 0) {
      ledgerLines.push(`【近期高频出镜人物（冷热轮换参考 · 本卷优先降权，多启用冷板凳角色）】${recentHotActors.join('、')}`);
    }
    const recentStyles = Array.isArray(st.recentArcStyles) ? st.recentArcStyles.slice(-2) : [];
    if (recentStyles.length > 0) {
      const styleLines = recentStyles.map((rs, i) => {
        const techStr = Array.isArray(rs.techniques) && rs.techniques.length ? rs.techniques.join(' + ') : '未记录';
        const structStr = rs.structure ? `［结构：${rs.structure}］` : '';
        return `${i + 1}. 《${rs.title || '旧卷'}》${structStr}主力技法：${techStr}`;
      }).join('；');
      ledgerLines.push(`【近 2 卷已用结构与主力技法（防卷间公式化 · 本卷请主动避开撞车、跨阵营换花样）】${styleLines}`);
    }
    const curArcIdForHist = st.queue?.arcId || '';
    const filteredArcHistory = curArcIdForHist
      ? (Array.isArray(st.arcHistory) ? st.arcHistory : []).filter((h) => !h?.arcId || h.arcId === curArcIdForHist)
      : (Array.isArray(st.arcHistory) ? st.arcHistory : []);
    if (filteredArcHistory.length > 0) {
      ledgerLines.push('【本卷已实写暗流】');
      filteredArcHistory.slice(-5).forEach((h) => {
        ledgerLines.push(`- 第${h.beatIndex}幕《${h.title}》：${h.summary}`);
      });
    }
    const ledgerText = ledgerLines.join('\n') || '（暂无历史暗流账本，本轮为首次开线）';

    if (plannerFullText) {
      return {
        usedPlannerFullContext: true,
        charName: plannerCharName,
        fullContextText: plannerFullText,
        ledgerText,
        cardInterface: cardTakeover,
        cardUcSpecText,
        liveVarsText: cardLiveVarsText,
      };
    }

    // 兜底采集（仅在 collectFullContext 不可用时启用）
    const charInfo = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : {};
    const charName = String(charInfo?.name || '未命名角色卡');
    const charDesc = String(charInfo?.char?.description || charInfo?.char?.data?.description || '');
    const charScenario = String(charInfo?.char?.scenario || charInfo?.char?.data?.scenario || '');

    const chat = getStChatArray();
    const recentMsgs = [];
    for (let i = Math.max(0, chat.length - 8); i < chat.length; i++) {
      const m = chat[i];
      if (!m || m.is_system) continue;
      const who = m.is_user ? '【主角/玩家】' : `【正文#${i}】`;
      const txt = stripUndercurrentTags(String(m.mes || ''));
      if (txt) recentMsgs.push(`${who}\n${txt}`);
    }

    return {
      usedPlannerFullContext: false,
      charName,
      charDesc,
      charScenario,
      recentChatText: recentMsgs.join('\n\n---\n\n') || '（暂无正文记录）',
      ledgerText,
      cardInterface: cardTakeover,
      cardUcSpecText,
      liveVarsText: cardLiveVarsText,
    };
  }

  function extractJsonBlock(text) {
    let raw = String(text || '').trim();
    if (!raw) return null;
    const payloadMatch = raw.match(/<payload>([\s\S]*?)<\/payload>/i);
    if (payloadMatch && payloadMatch[1] && payloadMatch[1].trim()) {
      raw = payloadMatch[1].trim();
    } else {
      raw = raw.replace(/<analysis>[\s\S]*?<\/analysis>/gi, '').trim();
    }
    const candidates = [];
    const jsonFenceRe = /```json\s*([\s\S]*?)```/gi;
    let m;
    while ((m = jsonFenceRe.exec(raw)) !== null) {
      if (m[1] && m[1].trim()) candidates.push(m[1].trim());
    }
    const anyFenceRe = /```(?:[a-zA-Z0-9_-]*)\s*([\s\S]*?)```/g;
    while ((m = anyFenceRe.exec(raw)) !== null) {
      if (m[1] && m[1].trim()) candidates.push(m[1].trim());
    }
    const firstBrace = raw.indexOf('{');
    const lastBrace = raw.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidates.push(raw.slice(firstBrace, lastBrace + 1));
    }
    for (const c of candidates) {
      try {
        const obj = JSON.parse(c);
        if (obj && typeof obj === 'object') return obj;
      } catch {}
    }
    return null;
  }

  function isAbortLikeError(err) {
    if (!err) return false;
    const name = String(err.name || '');
    const msg = String(err.message || err || '');
    return name === 'AbortError' || /abort|cancel|已终止|已取消/i.test(msg);
  }

  function abortDirectorGeneration(source = 'manual') {
    if (!isGeneratingDirector && !directorAbortCtrl) return false;
    const prevSource = directorTriggerSource;
    directorRunSeq += 1;
    const ctrl = directorAbortCtrl;
    directorAbortCtrl = null;
    isGeneratingDirector = false;
    directorTriggerSource = '';
    try {
      const sk = getScopeKey();
      lastGenReqAt.delete(sk);
    } catch {}
    if (ctrl) {
      try { ctrl.abort(); } catch {}
    }
    if (prevSource === 'auto' || source === 'pill') {
      showUcPill('error', '已终止暗流生成', 1400);
    }
    emitChanged({ reason: 'generating_aborted' });
    notifyToast('⏹ 已终止暗流生成');
    return true;
  }

  async function generateUndercurrentDirective({ triggerSource = 'manual', isInspect = false, userHint = '' } = {}) {
    if (isGeneratingDirector) {
      notifyToast('🌊 暗流导播正在生成中，点「⏹ 终止」可取消');
      return null;
    }
    const c = getConfig();
    const scopeKey = getScopeKey();
    const nowTs = safeNow();
    const prevReqTs = lastGenReqAt.get(scopeKey) || 0;
    if (nowTs - prevReqTs < 5000) {
      if (triggerSource === 'manual') notifyToast('🌊 刚刚已触发过暗流生成，请稍候几秒');
      return null;
    }
    lastGenReqAt.set(scopeKey, nowTs);
    const st = getScopeState(scopeKey);
    if (typeof sendModuleChatCompletion !== 'function') {
      notifyToast('⚠️ 未找到工坊模型调用引擎');
      return null;
    }
    const myRunSeq = ++directorRunSeq;
    const myAbortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    directorAbortCtrl = myAbortCtrl;
    directorTriggerSource = triggerSource;
    isGeneratingDirector = true;
    emitChanged({ reason: 'generating_start' });
    if (triggerSource === 'auto') {
      showUcPill('running', isInspect ? '暗流巡检中…' : '暗流策划中…', 0);
    }

    try {
      const ctxData = await collectWorldAndChatContextForDirector(st);
      const cardTakeover = ctxData.cardInterface || {};
      const cardSpecText = String(ctxData.cardUcSpecText || '').trim();
      const cardLiveVarsText = String(ctxData.liveVarsText || '').trim();
      const cardTakeoverProtocol = cardTakeover.effective ? [
        '【专属卡片暗流接管协议 · 主辅分工】',
        `检测到当前角色卡提供专属暗流接口（${cardTakeover.protocol || 'mkw-card-bridge/v1'}），工坊已按玩家设置接管本卡暗流群像；卡内自带群像/切镜/ripple 处于静默。`,
        '1. 角色卡规范为主（世界法则、时间边界、事实优先级、人物红线、尺度/防NTR豁免）；工坊总编剧为辅（12种叙事技法、呼吸节奏、分镜、冷板凳轮换、五要素 JSON 输出）。',
        '2. 若 [MKW_UC_SPEC] 与工坊默认通用规则冲突，一律以 [MKW_UC_SPEC] 为准。',
        '3. 当前实时动态变量（stat_data）与最新正文是最高事实，压过静态世界书、旧结局和已作废节点。',
        '4. 若卡规附带专属核检思维链，先写入 directorReasoning 前半段，再衔接工坊六步技法规划。',
        '5. 后台可通读全卡后续设定做超前规划；但写进 directorText 的内容，除倒叙/前史幕外，落笔时间严守 ≤ 当楼主线时间。',
        '6. 玩家在工坊面板的轮次、模式、是否外挂世界书等设置保持不变，本卡规范不得改写这些设置。',
      ].join('\n') : '';
      const checkedLensDefs = getCheckedLensDefs(c);
      const activeLensNames = checkedLensDefs.map((l) => `${l.name}（${l.desc}）`).join('；');
      const ratioMap = {
        protag: '偏主角联动（提高与主角过往言行、人际关系或当前事件直接因果联动的幕次占比，但仍须严格在已勾选镜头池内选题）',
        balanced: '均衡（独立世界群像与主角关联约各占 50%，全部严格在已勾选镜头池内选题）',
        world: '纯世界群像（≥75% 幕次去主角中心化，聚焦外部人物与世界独立运转，但仍须严格在已勾选镜头池内选题）',
      };
      const remainingBeats = st.queue && Array.isArray(st.queue.beats)
        ? st.queue.beats.filter((b) => b.status !== 'consumed')
        : [];

      const wcBudgetMap = {
        '300-500': '300-500字（紧凑胶片：聚焦 1 个人 / 1 场核心戏拍透特写与强钩子，切勿切太碎）',
        '500-800': '500-800字（标准胶片：视戏剧需要自由选择深挖 1 场戏，或用平行交叉/蒙太奇写 2 处简练对照与多件事）',
        '800-1200': '800-1200字（宽银幕胶片：允许在同一幕内用不同叙事手法交错呈现 2-3 个视角/事件，写出群像厚度）',
        'unlimited': '不限字数（按叙事张力自由舒展，可多视角、多手法织网推进）',
      };
      const wcBudgetDesc = wcBudgetMap[c.wordCountRange] || wcBudgetMap['500-800'];
      const outlineSpec = '弹性可演大纲（只定情境起点、人物心态/诱因与氛围方向，严禁把对话和结局动作写死成说明书，留足空间让正文模型临场发挥——正经推进、轻松日常、乌龙搞笑、角色倒贴或按卡基调自然推进亲密互动皆可：① [技法与时空] 所选技法与相对时间坐标 ② [视点与状态] 人物当下状态、心境或生活切面 ③ [触发与氛围] 冲突幕给欲望与变量，轻松/亲密/呼吸幕给情绪诱因、日常微变或撩拨张力 ④ [锚点与留白] 具体物件、感官细节或潜台词留白 ⑤ [弹性出口] 给出自然收束或留给正文模型顺势发挥的出口，严禁机械要求“镜头定格在……的瞬间”）';
      const ledgerUpdateHint = '"ledgerUpdates":{"resolveTitles":["仅填写已在最新主线正文里被主角查明/彻底解决、或静默≥20楼且悬念永久失效的旧卷标题；上一卷刚演完/换新线严禁结案，没有则留空[]"],"revealBeats":["仅当旧卷中某一幕已在主线揭晓但整卷尚有其余悬念未破时填写\"卷名#幕号\"；没有则留空[]"],"evolveThreads":[{"title":"未演完需续写二期的旧活线标题","stage":"第二阶段/新阶段名","summary":"100字内最新进展","anchor":"新锚点","relatedActors":["牵涉人物或圈层"]}]}';
      const consumedBeatsForInspect = isInspect && st.queue && Array.isArray(st.queue.beats)
        ? st.queue.beats.filter((b) => b.status === 'consumed')
        : [];
      const inspectConsumedBlock = consumedBeatsForInspect.length > 0
        ? `\n【本卷已演完落盘幕次（完整实写摘要）】\n${consumedBeatsForInspect.map((b) => `- 第${b.beatIndex}幕《${b.title}》${b.floorIndex ? `（第${b.floorIndex}楼${b.landedCanon ? '·正史落盘' : ''}）` : ''}${b.technique ? `[${b.technique}]` : ''}：${b.summary || '（无摘要）'}`).join('\n')}`
        : '\n【本卷已演完落盘幕次】暂无（尚未消费任何幕次）。';
      const inspectDeferHint = st.pendingDirective && (Number(st.pendingDirective.deferCount) || 0) >= 1
        ? `\n【顺延实况】当前待发幕《${st.pendingDirective.title}》已顺延 ${st.pendingDirective.deferCount} 楼${st.pendingDirective.lastDeferReason ? `（最近顺延理由：${st.pendingDirective.lastDeferReason}）` : ''}。请结合当前剧情时间线自行判断：若原幕仍具时效且仅在等待合适窗口，可 keep；若剧情已推进偏离或原定时间节点已过，请果断 revise 调整。`
        : '';
      const modeInstruction = isInspect && remainingBeats.length > 0
        ? `【巡检与校准模式】当前长线卷轴《${st.queue.title || '未命名卷轴'}》共有 ${st.queue.beats.length} 幕，已演完 ${consumedBeatsForInspect.length} 幕，还剩 ${remainingBeats.length} 幕未演完：${inspectConsumedBlock}${inspectDeferHint}\n\n【尚未注入的剩余幕次】\n${remainingBeats.map((b) => `- 第${b.beatIndex}幕《${b.title}》${[b.technique, b.timeTag].filter(Boolean).length ? `（${[b.technique, b.timeTag].filter(Boolean).join(' · ')}）` : ''}${b.isConvergence ? '[交汇幕]' : ''}：\n  ${b.directorText}`).join('\n')}\n\n【必须执行 revise 改写的红线（满足任一即果断改写，严禁习惯性偷懒 keep）】\n1) 主角在最新正文中已提前碰破、解决或破坏了剩余幕次的锚点/悬念；\n2) 关键牵涉人物的位置、生死、阵营或关系发生突变；\n3) 上述“已演完实写摘要”与剩余幕次的原定剧本产生明显偏差或更好的因果接力机会；\n4) 玩家已主动输入新方向/新地点/新事件（或顺延理由表明主线已转向），导致原定剩余幕次与玩家兴致偏离——【玩家转向优先准则】严禁把玩家强行拉回旧线！请用 revise 二选一：① 顺水推舟把剩余幕次改写成贴合玩家新方向的发展；② 若旧线已与玩家新剧情无关，将剩余队列收敛为 1 幕纯幕后独立收官（isConvergence:false）体面归档进账本，把舞台彻底还给玩家（注：若顺延仅因玩家在亲密戏/长互动中暂时未推进，则直接 keep 耐心等待，不必乱改）。\n\n无论 keep 还是 revise，必须先在 directorReasoning 完成巡检三步硬核对：① 主角与涉事人物实时坐标核对 ② 逐幕比对剩余锚点/关系/时机是否穿帮或可更好接力 ③ 给出 keep 或 revise 结论。若无需改动，也可顺手在 ledgerUpdates 中结案或单幕翻牌已揭晓旧伏笔。返回 JSON：{"directorReasoning":"巡检三步硬核对（1.实时坐标核对 2.逐幕锚点与关系校验 3.结论）","action":"keep","note":"简要说明为何无需改动",${ledgerUpdateHint}}；\n若需要改写剩余幕次（已演完幕次会自动锁定保留，只输出剩余幕次），返回 JSON：{"directorReasoning":"巡检三步硬核对（1.实时坐标核对 2.指出偏离点与改写理由 3.改写方案）","action":"revise","arcTitle":"${String(st.queue.title || '暗流卷轴').replace(/"/g, '\\"')}",${ledgerUpdateHint},"beats":[{"beatIndex":${consumedBeatsForInspect.length + 1},"lens":"镜头类型名","technique":"所用叙事技法","timeTag":"倒叙/前史写过去跨度(如数日前/数年前)；其余推进或呼吸幕写自然事件阶段或相对时段(严禁写具体钟点，亦不必套固定起承转合序号)","title":"4-8字意象小标题","anchor":"具体实体锚点","isConvergence":false,"beatIntent":"pending(暗雷待揭晓)|world(独立世态/他者成长)","directorText":"${outlineSpec}"}, ...]}`
        : (c.mode === 'arc'
          ? `【长线卷轴模式 · 共 ${c.arcLength} 幕】请先在 directorReasoning 中完成总编剧六步思考，再根据「${c.arcLength} 幕」的总篇幅与当前剧情张力，编排一卷引人入胜、相邻幕次技法与视角不雷同、且因果环环相扣的暗流大纲（末幕不必强行撞向主角——请结合剧情性质与主角联动比例自主决定末幕是 isConvergence=true（融入正史正文直接交汇）还是 isConvergence=false（幕后独立收官或埋雷悬停沉淀进账本））。同时在 ledgerUpdates 中审视已有活线决定归档或续写二期。返回 JSON：{"directorReasoning":"总编剧六步思考（1.通读全部附带正文列出实时坐标/关键人物位置与禁瞬移名单/关系信息差 2.债务与冷热角色盘点 3.叙事技法与时间结构选型 4.每幕戏剧翻转校验 5.空间防瞬移与反全知复核 6.分镜化要点）","action":"create_arc","arcStructure":"所选整卷骨架名(如先果后因/蛛网群像/慢热骤变/物件接力/线性递进)","arcTitle":"6-14字整卷总标题（概括整卷核心脉络，绝不照抄第1幕小标题）",${ledgerUpdateHint},"ledgerThread":{"title":"本卷活线名","stage":"进行中","summary":"100字内概括","anchor":"实体锚点","relatedActors":["牵涉人物或圈层"]},"beats":[{"beatIndex":1,"lens":"镜头类型名","technique":"所用叙事技法","timeTag":"倒叙/前史写过去跨度(如数日前/数年前)；其余推进或呼吸幕写自然事件阶段或相对时段(严禁写具体钟点，亦不必套固定起承转合序号)","title":"4-8字意象小标题","anchor":"具体实体锚点","isConvergence":false,"beatIntent":"pending(暗雷待揭晓)|world(独立世态/他者成长)","directorText":"${outlineSpec}"}, ...]}`
          : `【单轮即时模式 · 共 1 幕】请先在 directorReasoning 中完成总编剧六步思考，再策划 1 幕自带戏剧翻转、质感鲜明的高质量暗流大纲。同时在 ledgerUpdates 中审视已有活线。返回 JSON：{"directorReasoning":"总编剧六步思考（1.通读全部附带正文列出实时坐标/关键人物位置与禁瞬移名单/关系信息差 2.债务与冷热角色盘点 3.叙事技法与时间结构选型 4.戏剧翻转校验 5.空间防瞬移与反全知复核 6.分镜化要点）","action":"create_single",${ledgerUpdateHint},"ledgerThread":{"title":"活线名","stage":"单轮","summary":"100字内概括","anchor":"实体锚点","relatedActors":["牵涉人物或圈层"]},"beat":{"lens":"镜头类型名","technique":"所用叙事技法","timeTag":"倒叙/前史写过去跨度(如数日前/数年前)；其余推进或呼吸幕写自然事件阶段或相对时段(严禁写具体钟点，亦不必套固定起承转合序号)","title":"4-8字意象小标题","anchor":"具体实体锚点","isConvergence":false,"beatIntent":"pending(暗雷待揭晓)|world(独立世态/他者成长)","directorText":"${outlineSpec}"}}`);

      const sysPrompt = [
        cardTakeoverProtocol,
        '你是《幕后工坊》的「暗流·总编剧（Showrunner）」大纲策划引擎。你精通美剧、电影与长篇群像小说的叙事技法，擅长写出让正文模型“拿来就能演爆”的分镜级可演大纲。',
        `【镜头池硬红线】本卷所有幕次的 lens 字段与构思方向必须且只能严格限定在以下玩家已勾选镜头中选择，严禁选用或自造未勾选的镜头类型：${activeLensNames}`,
        `主角联动比例：${ratioMap[c.protagRatio] || ratioMap.balanced}`,
        `正文模型单幕扩写目标与场面规模：${wcBudgetDesc}（注意：此字数是给正文模型扩写用的，你输出的每幕 directorText 仅须 180–250 字高密度五要素可演骨架，严禁写成成品散文！）`,
        c.montageOnTimeSkip ? '大跳时规则：若最近正文发生数月/数年/长期休整/换地图等大跨度跳时，优先采用多线时代蒙太奇（一次快切 2-3 个阶层或暗线的变迁）。' : '',
        '【12种专业叙事技法库 · 三大阵营跨类混搭（绝不写死第几幕用什么；3幕及以上卷轴必须跨至少2个阵营混搭，严禁全卷只抽A组悬疑类，且主动避开近2卷已用主力技法）】',
        '- 【A 悬疑结构类】1) 平行交叉剪辑：同期双线逼近或命运对照；2) 倒叙/人物前史：切回过往切片交代起因、立住新人动机或反转认知；3) 戏剧性反讽：读者知底牌而角色不知；4) 罗生门错位：同一事件在不同立场眼中截然相反；',
        '- 【B 潜流写意类（专治“每幕都在搞阴谋”的审美疲劳）】5) 冰山留白/契诃夫之枪：不写直白算计，只给反常小动作或改口半句话；6) 静水深流（日常暗涌）：表面是吃饭、练功、逛街、发呆或琐事，零强冲突，靠极微小的习惯变化或随口闲话透出心境成长与暗涌；7) 物件漂流（物证接力）：不死盯人，跟着一件具体物件（字条、批文、徽章、信件）在几人手中流转串联世界运转；8) 市井回声（旁观者闲笔）：借路人、秘书、安保、店小二或论坛碎语侧面折射局势涟漪与外界误读；',
        '- 【C 节奏与形式类】9) 蒙太奇时间切片：跨时/跨地快切 2-3 个高反差瞬间；10) 冷开场/尾声余震：平静处抛出一颗石子后留白余韵；11) 一镜深潜（单场对话室）：零场景切换，一镜到底拍一两人在封闭空间内的台词拉扯或独处心境；12) 档卷碎片（书信/纪要/日志体）：直接以未寄出的信、加密聊天记录、会议批注或日记残页构成整幕，跳出传统第三人称叙事。',
        '【多元调性、尺度松绑与默认防 NTR 底线（视当前卡片与氛围自由切换，严禁一味端着写正经剧情）】',
        '- 打破“暗流 = 权谋/阴谋/严肃伏笔/正经谈恋爱”的单一套路：视角色卡题材与近期正文氛围，自由混搭正经推进、市井烟火、轻松沙雕/乌龙插曲、角色私下醋意/主动倒贴、以及亲密情欲张力——不是每一卷都非要搞大事或埋沉重伏笔！',
        '- 成人向/恋爱/后宫卡尺度松绑：若当前角色卡与近期正文明显带有恋爱、后宫或成人亲密基调，大纲可大胆自然地承接这份氛围——如角色离开主角后的私密余韵、暗自准备服饰或小心思、借由头主动倒贴/撩拨、同伴围绕主角的吃醋较劲，或在交汇幕把气氛推至临界点，把具体亲密/肉戏尺度放权给正文模型按主预设自由发挥（严肃无暧昧卡则保持克制，不硬塞擦边）。',
        '- 【默认防 NTR 底线（仅在本卡规范未覆盖时生效）】除非本卡专属规范明确豁免、角色卡设定或玩家当场明确要求，严禁在幕后给主角的核心伴侣/攻略对象安排任何 NTR、出轨或被他人亲密染指的桥段。',
        '【全卡自适应与离场熟人克制侧写】',
        '- 大世界/多势力卡：调度世界书已有角色与派系围绕事件交错接力，优先轮换久未登场的冷板凳角色；',
        '- 单人/恋爱/校园/小圈子卡：严禁硬造脱离画风的庞大势力，围绕核心角色独处、身边熟人、局外人旁观或心境变化轮换；',
        '- 离场熟人侧写（不强调、不能太多、但得有）：若玩家当前外出或单独行动、有已出场的重要同伴/女主留守不在身边，可视上下文自然穿插 1 处她的离场切面（可单纯丰满人物侧写，也可顺手埋回流伏笔）。严禁把离场角色写成“只剩想主角/聊主角”的工具人，她们必须有自己的生活、事务、私心或与其他同伴的真实互动。',
        '【世界书为静态档案 · 动态正文优先 & 禁无因瞬移铁律（全卡通用）】世界书只是开局与长期静态参考档案（背景设定、力量体系、初始人设与常驻地点）；玩家附带的全部聊天正文（按楼层从旧到新，后楼覆盖前楼）与当前实时动态变量（stat_data）才是此刻世界的唯一真实状态，优先级：实时变量 > 最新正文 > 静态世界书！① 严禁拿世界书的默认工作地/常驻地或初始态度覆盖最近正文里已经发生的去向与关系变动；② 禁无因瞬移：凡是附带正文明确交代“留在 A 地 / 未同行 / 已支开 / 闭关 / 受困 / 离队”的角色，严禁在无合理过渡的情况下突然空降到主角所在的 B 地；若剧情确需她前往 B 地，必须先明确交代离开 A 地的动因、获知去向的合理渠道与移动耗时，否则只能在 A 地写她的独立/留守戏，绝不硬拉进 B 地现场。',
        '【总编剧六步思考法（写入 directorReasoning，仅留后台不注入正文模型）】若附带了本卡专属核检思维链，请先逐条完成本卡核检，再衔接以下六步。1) 【强制实时状态核对表（通读全部附带正文，从旧到新）】白纸黑字列出：① 主角实时坐标（时间、地点、独行或同行者）；② 关键人物实时位置与「禁瞬移名单」（标清在场/留守/离队）；③ 当前关系与信息差边界，并判定卡体量与文风；2) 盘点「未揭晓暗流档案」与「近期高频出镜人物」，主动给高频人物降权、轮换冷板凳角色，决定旧线留白/回响/翻牌；3) 结合近2卷已用技法，从开放骨架池（线性递进 / 先果后因倒推 / 蛛网群像无中心 / 慢热日常→单点骤变 / 物件或传闻接力）择一并跨阵营选配技法与单幕性质（beatIntent：pending|world）；4) 双轨呼吸节奏校验：冲突推进幕须有真实局势或心态变化，5幕卷轴建议穿插1-2幕零强冲突的“呼吸/侧写幕”制造松紧起伏，拒绝每幕剑拔弩张与机械“镜头定格”收尾；5) 二次核对「禁瞬移名单」与反全知隔离，避免连写同一张脸与同一房间；6) 转译为五要素可演大纲。',
        '【旧线轮换、留白与结案红线】刚收官不久（静默 <15 楼）的「待揭晓」卷优先留白，严禁连续两卷死磕同一条线；【严禁误结案】上一卷刚演完/换新线严禁结案！仅当主线已查明彻底解决，或静默≥20楼且悬念永久失效时才填入 resolveTitles；若仅部分幕已揭晓则用 revealBeats 精准翻牌；静默≥20楼且悬念仍在时可择机做“远线回响”。',
        '【事件阶段驱动（时间弹性）+ 悬疑非线性编排 · 总编剧鬼脑原则】这是全题材通用的高自由度开放式 RP：玩家下一楼可能只过几分钟，也可能跨日跳时、休整或转场直接跳过数天乃至更久！① 彻底废除微观钟表思维：除明确的倒叙/前史幕外，所有推进幕与交汇幕【严禁出现任何具体钟表时刻或短时死刻度】（严禁写“今晨06:50”、“07:15”、“半小时后”、“两刻钟后”），必须按幕后势力的“弹性阶段”超前规划整条事件链（如：阶段一·暗中起手 → 阶段二·发酵生变 → 阶段三·暗雷逼近 → 终局·主线交汇），确保无论主线跳过片刻还是数日，后续大纲都能无缝接着演而不作废；幕与幕之间必须靠“所以（因果触发）/但是（阻挠反转）”咬合，严禁写成按时间罗列的“然后”流水账！② 禁止单调同质化：3 幕及以上卷轴，鼓励自由混编“倒叙/人物前史”与“弹性阶段推进”（不限死倒叙幕数，只要每次倒叙都承担交代起因、立住新人动机、制造信息差或反转认知的剧作任务），严禁全卷平铺重放主线刚过去的几十分钟。③ 开卷先在 directorReasoning 中选定剪辑结构再填幕（如：双线交错 ABAB、先果后因倒叙拼图、人物前史切入、或多点平行+突发回响）；倒叙/前史幕在 timeTag 标清过去跨度并在 directorText 第1要素指示干脆切入，其余幕次 timeTag 只写弹性推进阶段（落笔时自动吸附当楼主线时间且严守 ≤ 主线时间，由正文模型负责）。',
        '【末幕收官自主权（不必每卷强行交汇）】并非所有暗流/群像都要在末幕硬撞主角！请结合剧情性质与玩家设置的「主角联动比例」自主决定末幕 isConvergence：① 直接交汇（isConvergence:true）：冲着主角来的局或主角已在风暴眼内，末幕直接融入正史正文；② 幕后独立收官（isConvergence:false）：远方势力洗牌、配角独立命运转折或离场同伴支线，在 <undercurrent> 内打出独立结果并沉淀进账本，让世界真正在暗处运转；③ 埋雷悬停（isConvergence:false）：完成铺垫停在悬念高点，留待数十楼后唤醒。比例参考：偏主角联动多数交汇、均衡档可略偏关联但绝不强行撞脸、纯世界群像默认幕后独立收官。',
        '【他者动态成长（激活静态世界书 · 全卡自适应）】世界书只是静态初始档案，严禁让配角、同伴与劲敌永远原地踏步！请严格依托世界书已有设定（若有修炼/异能/魔法/武道/科技等力量体系，按其既有规则与限制自然演化；若为现实/都市/校园/职场/权谋卡，则对应身份跃迁、技艺精进、人脉地位或心境蜕变），在推进暗流时自然融入其他角色的成长、摸到门槛、招式磨合、获得契机或付出暗伤代价——切忌每卷机械播报“升了多少级”，严禁违背世界书设定乱崩战力；一旦发生实质性的突破、能力觉醒、身份易位或永久伤损，务必在摘要与账本中顺带写明其最新状态，防止日后重逢吃设定。',
        '反套路铁律：严禁“神秘人暗处冷笑”、无故硬聊主角、空洞谜语人或结尾升华；每幕必须绑定具体实体锚点（物件/告示/物价/伤痕/密信/期限/关键原话）。',
        '请严格输出合法的 JSON 对象（可用 ```json 包裹），不要输出多余寒暄。',
      ].filter(Boolean).join('\n');

      // v2.5.30: 与策划聊天/选角套皮完全对齐——将世界书、角色卡、聊天正文与账本上下文全部放入 role:'system'（<task> 内部），
      // 避免海量 RP 原文裸露在 role:'user' 触发模型输入风控秒拒；并补一对 user->assistant 确认缓冲，末条 user 只放简短指令
      const cardTopBlocks = [];
      if (cardTakeover.effective && cardSpecText) {
        cardTopBlocks.push('=== 本卡暗流专属规范 · 最高优先级 ===\n' + cardSpecText);
      }
      if (cardLiveVarsText) {
        cardTopBlocks.push('=== 本卡当前实时动态变量 · 最高事实 ===\n' + cardLiveVarsText);
      }
      const contextArchiveBlock = [
        ...cardTopBlocks,
        ...(ctxData.usedPlannerFullContext
          ? [
            '=== 已勾选的世界书与可选聊天上下文 ===',
            ctxData.fullContextText,
            ctxData.ledgerText,
          ]
          : [
            `【当前角色卡】${ctxData.charName}`,
            ctxData.charDesc ? `【角色/世界观设定】\n${ctxData.charDesc}` : '',
            ctxData.charScenario ? `【场景设定】\n${ctxData.charScenario}` : '',
            ctxData.ledgerText,
            `【最近正文】\n${ctxData.recentChatText}`,
          ]),
      ].filter(Boolean).join('\n\n');

      const fullSysPrompt = `${sysPrompt}\n\n${contextArchiveBlock}`;
      const reconcileHint = st.reconcileNeeded
        ? '【接管对账】工坊此前未接管/关闭期间，角色卡自带群像已在正文中写出若干切镜/ripple；请先读取最近正文、world.diverged_nodes / npc_states 与 world.uc_archive，更新账本，勿重复安排已发生的暗流；旧导播单按巡检规则 keep/revise。'
        : '';
      const shortUserPrompt = [
        reconcileHint,
        userHint ? `【玩家补充方向】\n${userHint}` : '',
        modeInstruction,
      ].filter(Boolean).join('\n\n');

      const ucMsgs = [
        { role: 'system', content: fullSysPrompt },
        { role: 'user', content: '以上暗流总编剧规则、完整上下文资料与 JSON 格式要求你确认了吗？' },
        { role: 'assistant', content: cardTakeover.effective ? '已确认：完整读取以上角色卡、专属规范、实时动态变量、世界书与正文上下文，严格遵循暗流总编剧规范，直接通过指定通道输出标准暗流 JSON。' : '已确认：完整读取以上角色卡、世界书与正文上下文，严格遵循暗流总编剧规范，直接通过指定通道输出标准暗流 JSON。' },
        { role: 'user', content: shortUserPrompt },
      ];
      const ucOpts = {
        source: triggerSource === 'auto' ? '暗流后台自动导播' : '暗流手动导播',
        jbFlow: 'undercurrent',
        cleanJbWrappers: true,
        signal: myAbortCtrl?.signal || null,
      };
      const rawResp = typeof sendWithModuleJailbreak === 'function'
        ? await sendWithModuleJailbreak(typeof cfg !== 'undefined' ? cfg : {}, 'card_mod', ucMsgs, ucOpts)
        : await sendModuleChatCompletion(typeof cfg !== 'undefined' ? cfg : {}, 'card_mod', ucMsgs, {
            ...ucOpts,
            tools: null,
            tool_choice: undefined,
          });

      if (myRunSeq !== directorRunSeq || myAbortCtrl?.signal?.aborted) {
        return null;
      }

      const replyText = typeof rawResp === 'string'
        ? rawResp
        : String(rawResp?.content || rawResp?.text || rawResp?.choices?.[0]?.message?.content || '');

      const parsed = extractJsonBlock(replyText);
      const curAiFloors = countAiFloors();

      if (parsed && parsed.action === 'keep') {
        st.floorState.lastCheckFloor = curAiFloors;
        st.floorState.totalTriggered = (Number(st.floorState.totalTriggered) || 0) + 1;
        const curArcTitleBeforeKeep = String(st.queue?.title || '当前卷轴');
        const resolvedInKeep = parsed.ledgerUpdates ? applyLedgerUpdatesFromPlan(st, parsed.ledgerUpdates) : [];
        const currentArcClosed = Boolean(
          resolvedInKeep.length > 0
          && st.queue
          && Array.isArray(st.queue.beats)
          && st.queue.beats.every((b) => b.status === 'consumed')
          && !st.pendingDirective
        );
        if (currentArcClosed) {
          const cdRounds = Number.isFinite(Number(c.arcCooldownRounds)) ? Math.max(0, Math.round(Number(c.arcCooldownRounds))) : 2;
          if (cdRounds > 0) {
            st.floorState.cooldownStartFloor = curAiFloors;
            st.floorState.cooldownUntilFloor = curAiFloors + cdRounds;
          }
        }
        const resolvedTag = resolvedInKeep.length > 0 ? ` · 结案${resolvedInKeep.length}条` : '';
        appendWorkLog(st, {
          kind: 'inspect',
          title: currentArcClosed
            ? `巡检提前结案：《${curArcTitleBeforeKeep}》（已清理后续幕次）`
            : `巡检未改动：《${curArcTitleBeforeKeep}》${resolvedTag}`,
          summary: '',
        });
        st.reconcileNeeded = false;
        saveScopeState(st);
        if (resolvedInKeep.length > 0 || currentArcClosed) syncInjectionChannel();
        emitChanged({ reason: 'inspect_keep' });
        if (triggerSource === 'auto') showUcPill('success', currentArcClosed ? '✓ 巡检已提前结案' : (resolvedInKeep.length > 0 ? `✓ 巡检未改动 · 已结案${resolvedInKeep.length}条` : '✓ 巡检未改动'), 1800);
        if (triggerSource === 'manual') notifyToast(currentArcClosed ? `🌊 暗流巡检已提前结案《${curArcTitleBeforeKeep}》，后续幕次已清理` : `🌊 暗流巡检完成：未改动${resolvedTag}`);
        return { action: 'keep', resolvedTitles: resolvedInKeep, currentArcClosed };
      }

      if (parsed && parsed.action === 'revise' && (!Array.isArray(parsed.beats) || parsed.beats.length === 0) && parsed.ledgerUpdates) {
        const curArcTitleBeforeClose = String(st.queue?.title || '当前卷轴');
        const resolvedInEmptyRevise = applyLedgerUpdatesFromPlan(st, parsed.ledgerUpdates);
        if (resolvedInEmptyRevise.length > 0) {
          st.floorState.lastCheckFloor = curAiFloors;
          st.floorState.totalTriggered = (Number(st.floorState.totalTriggered) || 0) + 1;
          const cdRounds = Number.isFinite(Number(c.arcCooldownRounds)) ? Math.max(0, Math.round(Number(c.arcCooldownRounds))) : 2;
          if (cdRounds > 0 && !st.pendingDirective) {
            st.floorState.cooldownStartFloor = curAiFloors;
            st.floorState.cooldownUntilFloor = curAiFloors + cdRounds;
          }
          appendWorkLog(st, {
            kind: 'inspect',
            title: `巡检提前结案：《${curArcTitleBeforeClose}》（已清理后续幕次）`,
            summary: '',
          });
          st.reconcileNeeded = false;
          saveScopeState(st);
          syncInjectionChannel();
          emitChanged({ reason: 'inspect_early_close' });
          if (triggerSource === 'auto') showUcPill('success', '✓ 巡检已提前结案', 1800);
          if (triggerSource === 'manual') notifyToast(`🌊 暗流巡检已提前结案《${curArcTitleBeforeClose}》，后续幕次已清理`);
          return { action: 'early_close', resolvedTitles: resolvedInEmptyRevise };
        }
      }

      if (parsed && (parsed.action === 'create_arc' || parsed.action === 'revise') && Array.isArray(parsed.beats) && parsed.beats.length > 0) {
        const isRevise = parsed.action === 'revise';
        const arcId = isRevise && st.queue?.arcId ? st.queue.arcId : uid('arc');
        const consumedPrefix = isRevise && Array.isArray(st.queue?.beats)
          ? st.queue.beats.filter((b) => b.status === 'consumed')
          : [];
        const prevRemainingBeats = isRevise && Array.isArray(st.queue?.beats)
          ? st.queue.beats.filter((b) => b.status !== 'consumed')
          : [];
        const newBeats = parsed.beats.map((b, idx) => {
          const realBeatIdx = consumedPrefix.length + idx + 1;
          return {
            id: uid('beat'),
            beatIndex: realBeatIdx,
            stageLabel: '',
            lens: normalizeLensToCheckedPool(b.lens, c),
            technique: String(b.technique || '').slice(0, 24),
            timeTag: String(b.timeTag || '').slice(0, 32),
            title: String(b.title || `暗流第${realBeatIdx}幕`).slice(0, 32),
            anchor: String(b.anchor || '').slice(0, 120),
            isConvergence: Boolean(b.isConvergence),
            beatIntent: (String(b.beatIntent || '').toLowerCase().includes('world') || String(b.beatIntent || '').includes('独立')) ? 'world' : (String(b.beatIntent || '').toLowerCase().includes('pending') ? 'pending' : ''),
            directorText: String(b.directorText || '').trim(),
            status: 'pending',
            floorIndex: null,
            swipeId: null,
            summary: '',
          };
        }).filter((b) => b.directorText);

        if (newBeats.length > 0) {
          const normCmp = (s) => String(s || '').trim().replace(/\s+/g, ' ');
          const diffItems = [];
          if (isRevise) {
            const maxLen = Math.max(prevRemainingBeats.length, newBeats.length);
            for (let di = 0; di < maxLen; di++) {
              const oldB = prevRemainingBeats[di] || null;
              const newB = newBeats[di] || null;
              const same = Boolean(
                oldB && newB
                && normCmp(oldB.title) === normCmp(newB.title)
                && Boolean(oldB.isConvergence) === Boolean(newB.isConvergence)
                && normCmp(oldB.directorText) === normCmp(newB.directorText)
              );
              if (!same) {
                diffItems.push({
                  beatIndex: Number(newB?.beatIndex || oldB?.beatIndex || (consumedPrefix.length + di + 1)),
                  before: oldB ? { title: oldB.title || '', isConvergence: Boolean(oldB.isConvergence), directorText: oldB.directorText || '' } : null,
                  after: newB ? { title: newB.title || '', isConvergence: Boolean(newB.isConvergence), directorText: newB.directorText || '' } : null,
                });
              }
            }
            if (diffItems.length === 0) {
              st.floorState.lastCheckFloor = curAiFloors;
              st.floorState.totalTriggered = (Number(st.floorState.totalTriggered) || 0) + 1;
              const resolvedNoDiff = parsed.ledgerUpdates ? applyLedgerUpdatesFromPlan(st, parsed.ledgerUpdates) : [];
              const resolvedTag = resolvedNoDiff.length > 0 ? ` · 结案${resolvedNoDiff.length}条` : '';
              appendWorkLog(st, {
                kind: 'inspect',
                title: `巡检未改动：《${st.queue?.title || '当前卷轴'}》${resolvedTag}`,
                summary: '',
              });
              st.reconcileNeeded = false;
              saveScopeState(st);
              if (resolvedNoDiff.length > 0) syncInjectionChannel();
              emitChanged({ reason: 'inspect_keep' });
              if (triggerSource === 'auto') showUcPill('success', '✓ 巡检未改动', 1800);
              if (triggerSource === 'manual') notifyToast(`🌊 暗流巡检完成：未改动${resolvedTag}`);
              return { action: 'keep', resolvedTitles: resolvedNoDiff };
            }
          }

          st.floorState.lastCheckFloor = curAiFloors;
          st.floorState.totalTriggered = (Number(st.floorState.totalTriggered) || 0) + 1;
          st.queue = {
            arcId,
            title: String(parsed.arcTitle || st.queue?.title || '暗流新卷').slice(0, 48),
            totalBeats: consumedPrefix.length + newBeats.length,
            beats: consumedPrefix.concat(newBeats),
            updatedAt: safeNow(),
          };
          const resolvedInArc = applyLedgerUpdatesFromPlan(st, parsed.ledgerUpdates);
          const currentArcClosedInRevise = Boolean(
            isRevise
            && resolvedInArc.length > 0
            && st.queue
            && Array.isArray(st.queue.beats)
            && st.queue.beats.every((b) => b.status === 'consumed')
            && !st.pendingDirective
          );
          if (currentArcClosedInRevise) {
            const cdRounds = Number.isFinite(Number(c.arcCooldownRounds)) ? Math.max(0, Math.round(Number(c.arcCooldownRounds))) : 2;
            if (cdRounds > 0) {
              st.floorState.cooldownStartFloor = curAiFloors;
              st.floorState.cooldownUntilFloor = curAiFloors + cdRounds;
            }
            appendWorkLog(st, {
              kind: 'inspect',
              title: `巡检提前结案：《${st.queue.title}》（已清理后续幕次）`,
              summary: '',
            });
            st.reconcileNeeded = false;
            saveScopeState(st);
            syncInjectionChannel();
            emitChanged({ reason: 'inspect_early_close' });
            if (triggerSource === 'auto') showUcPill('success', '✓ 巡检已提前结案', 1800);
            if (triggerSource === 'manual') notifyToast(`🌊 暗流巡检已提前结案《${st.queue.title}》，后续幕次已清理`);
            return { action: 'early_close', resolvedTitles: resolvedInArc };
          }

          const arcLedgerTitle = (st.queue && st.queue.title) ? st.queue.title : ((parsed.ledgerThread && parsed.ledgerThread.title) ? parsed.ledgerThread.title : '暗流新卷');
          if (arcLedgerTitle) {
            upsertLedgerThread(st, {
              arcId,
              title: arcLedgerTitle,
              status: 'active',
              stage: (parsed.ledgerThread && parsed.ledgerThread.stage) || `进行中 ${consumedPrefix.length}/${st.queue.totalBeats}`,
              summary: (parsed.ledgerThread && parsed.ledgerThread.summary) || st.queue.title,
              anchor: (parsed.ledgerThread && parsed.ledgerThread.anchor) || newBeats[0].anchor || '',
              relatedActors: parsed.ledgerThread ? parsed.ledgerThread.relatedActors : [],
              lastTouchedFloor: curAiFloors,
              source: triggerSource === 'auto' ? '后台自动规划' : '手动规划',
            });
          }
          if (!isRevise) {
            if (!Array.isArray(st.recentArcStyles)) st.recentArcStyles = [];
            const usedTechs = Array.from(new Set(newBeats.map((b) => String(b.technique || '').trim()).filter(Boolean))).slice(0, 6);
            st.recentArcStyles.push({
              title: st.queue.title,
              structure: String(parsed.arcStructure || '').trim().slice(0, 32),
              techniques: usedTechs,
              ts: safeNow(),
            });
            if (st.recentArcStyles.length > 4) st.recentArcStyles = st.recentArcStyles.slice(-4);
          }
          const armed = armBeatAsPending(st, newBeats[0], st.queue, triggerSource);
          const firstIdx = Number(newBeats[0].beatIndex) || 1;
          const lastIdx = Number(newBeats[newBeats.length - 1].beatIndex) || firstIdx;
          const firstOrd = formatBeatOrdinal(firstIdx);
          const reviseRangeText = firstIdx === lastIdx
            ? `改写第${firstIdx}幕 / 共${st.queue.totalBeats}幕`
            : `改写第${firstIdx}–${lastIdx}幕 / 共${st.queue.totalBeats}幕`;
          appendWorkLog(st, {
            kind: triggerSource === 'auto' ? 'auto' : 'manual',
            title: isRevise
              ? `巡检改写卷轴：《${st.queue.title}》（${reviseRangeText}）`
              : `生成长线卷轴：《${st.queue.title}》（共${st.queue.totalBeats}幕）`,
            summary: `${firstOrd}《${newBeats[0].title}》${armed?.status === 'armed' ? '已武装待注入下一楼' : '已生成草稿待预览'}。`,
            detail: isRevise ? '' : ((parsed.directorReasoning ? `【导播思考】${String(parsed.directorReasoning).slice(0, 420)}\n\n` : '') + newBeats[0].directorText),
            diffItems: isRevise ? diffItems : null,
          });
          st.reconcileNeeded = false;
          saveScopeState(st);
          syncInjectionChannel();
          emitChanged({ reason: 'generated_arc' });
          if (triggerSource === 'auto') {
            showUcPill('success', isRevise ? `✓ 巡检改写 ${diffItems.length} 幕` : `✓ 新暗流 ${newBeats.length} 幕就绪`, 2200);
          }
          notifyToast(armed?.status === 'armed'
            ? (isRevise
              ? `🌊 暗流卷轴《${st.queue.title}》已校准，${firstOrd}已静默注入下一楼`
              : `🌊 暗流卷轴《${st.queue.title}》已就绪，首幕已静默注入下一楼`)
            : `🌊 暗流卷轴《${st.queue.title}》已生成草稿，请在策划→暗流预览确认`);
          return st.queue;
        }
      }

      // 单轮结构化解析（严禁把非 JSON 的拒答/报错原文当成暗流草稿武装污染下一楼）
      const singleBeat = (parsed && typeof parsed === 'object')
        ? (parsed.beat && typeof parsed.beat === 'object'
          ? parsed.beat
          : (parsed.directorText
            ? {
              title: String(parsed.title || '暗流切镜').slice(0, 32),
              lens: normalizeLensToCheckedPool(parsed.lens, c),
              anchor: String(parsed.anchor || ''),
              directorText: String(parsed.directorText || '').trim(),
              isConvergence: Boolean(parsed.isConvergence),
            }
            : null))
        : null;

      if (singleBeat && singleBeat.directorText) {
        st.floorState.lastCheckFloor = curAiFloors;
        st.floorState.totalTriggered = (Number(st.floorState.totalTriggered) || 0) + 1;
        const singleArcId = uid('sarc');
        const singleLedgerTitle = String(parsed?.ledgerThread?.title || '').trim();
        st.pendingDirective = {
          id: uid('dir'),
          source: triggerSource,
          title: singleBeat.title || '暗流切镜',
          ledgerTitle: singleLedgerTitle || singleBeat.title || '暗流切镜',
          lens: normalizeLensToCheckedPool(singleBeat.lens, c),
          directorText: singleBeat.directorText,
          beatIndex: 1,
          arcId: singleArcId,
          isConvergence: Boolean(singleBeat.isConvergence),
          beatIntent: (String(singleBeat.beatIntent || '').toLowerCase().includes('world') || String(singleBeat.beatIntent || '').includes('独立')) ? 'world' : (String(singleBeat.beatIntent || '').toLowerCase().includes('pending') ? 'pending' : ''),
          deferHistory: [],
          deferCount: 0,
          lastDeferFloor: null,
          lastDeferKind: '',
          lastDeferReason: '',
          status: 'armed',
          createdAt: safeNow(),
        };
        applyLedgerUpdatesFromPlan(st, parsed?.ledgerUpdates);
        if (singleLedgerTitle) {
          upsertLedgerThread(st, {
            arcId: singleArcId,
            title: singleLedgerTitle,
            status: 'active',
            stage: parsed.ledgerThread.stage || '单轮',
            summary: parsed.ledgerThread.summary || singleBeat.title,
            anchor: parsed.ledgerThread.anchor || singleBeat.anchor || '',
            relatedActors: parsed.ledgerThread.relatedActors,
            lastTouchedFloor: curAiFloors,
            source: triggerSource === 'auto' ? '后台自动规划' : '手动规划',
          });
        }
        if (!Array.isArray(st.recentArcStyles)) st.recentArcStyles = [];
        const singleTech = String(singleBeat.technique || '').trim();
        if (singleTech) {
          st.recentArcStyles.push({
            title: st.pendingDirective.title,
            structure: '单轮即时',
            techniques: [singleTech],
            ts: safeNow(),
          });
          if (st.recentArcStyles.length > 4) st.recentArcStyles = st.recentArcStyles.slice(-4);
        }
        appendWorkLog(st, {
          kind: triggerSource === 'auto' ? 'auto' : 'manual',
          title: `生成单轮暗流：《${st.pendingDirective.title}》`,
          summary: st.pendingDirective.status === 'armed' ? '已静默武装注入下一楼（未写入对话气泡）' : '已生成导播草稿待预览',
          detail: (parsed?.directorReasoning ? `【导播思考】${String(parsed.directorReasoning).slice(0, 420)}\n\n` : '') + singleBeat.directorText,
        });
        st.reconcileNeeded = false;
        saveScopeState(st);
        syncInjectionChannel();
        emitChanged({ reason: 'generated_single' });
        if (triggerSource === 'auto') showUcPill('success', '✓ 新单轮暗流就绪', 2000);
        notifyToast(st.pendingDirective.status === 'armed'
          ? `🌊 暗流《${st.pendingDirective.title}》已静默武装，下一楼自动生效`
          : `🌊 暗流草稿《${st.pendingDirective.title}》已生成，可前往策划→暗流确认`);
        return st.pendingDirective;
      }
      const previewSnippet = String(replyText || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      appendWorkLog(st, {
        kind: 'error',
        title: '导播未返回有效 JSON（已拦截未武装）',
        summary: previewSnippet ? `原始返回摘要：${previewSnippet}` : '模型返回空内容',
      });
      saveScopeState(st);
      if (triggerSource === 'auto') showUcPill('error', '暗流未返回有效大纲（已拦截）', 2800);
      notifyToast('⚠️ 暗流导播未返回有效 JSON（已拦截，未污染下一楼）');
      return null;
    } catch (err) {
      if (myRunSeq !== directorRunSeq || myAbortCtrl?.signal?.aborted || isAbortLikeError(err)) {
        return null;
      }
      console.warn('[幕后工坊·暗流] 生成失败:', err);
      if (triggerSource === 'auto') showUcPill('error', '! 暗流巡检失败', 2400);
      notifyToast(`⚠️ 暗流生成失败：${err?.message || '请求异常'}`);
      return null;
    } finally {
      if (myRunSeq === directorRunSeq) {
        isGeneratingDirector = false;
        directorAbortCtrl = null;
        directorTriggerSource = '';
        emitChanged({ reason: 'generating_end' });
      }
    }
  }

  // ==================== 长期账本操作（严格由玩家控制删除） ====================
  function normalizeActorsList(raw) {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : String(raw).split(/[、,，/]+/);
    return Array.from(new Set(arr.map((x) => String(x || '').trim().slice(0, 24)).filter(Boolean))).slice(0, 8);
  }

  function upsertLedgerThread(st, item) {
    if (!st || !item) return null;
    const arcId = String(item.arcId || '').trim();
    const title = String(item.title || '').trim().slice(0, 64);
    if (!title && !arcId) return null;
    const actors = normalizeActorsList(item.relatedActors || item.factions);
    const touchedFloor = Number.isFinite(Number(item.lastTouchedFloor)) && Number(item.lastTouchedFloor) > 0
      ? Number(item.lastTouchedFloor)
      : countAiFloors();
    let existing = arcId ? st.ledger.activeThreads.find((t) => t.arcId && t.arcId === arcId) : null;
    if (!existing && title) {
      existing = st.ledger.activeThreads.find((t) => t.title === title);
    }
    const mergeBeatEntry = (target, entry) => {
      if (!entry || typeof entry !== 'object') return;
      if (!Array.isArray(target.beatsLog)) target.beatsLog = [];
      const bIdx = Number(entry.beatIndex) || (target.beatsLog.length + 1);
      const fIdx = Number(entry.floorIndex) || 0;
      const cleanEntry = {
        beatIndex: bIdx,
        floorIndex: fIdx,
        storyTime: String(entry.storyTime || '').trim().slice(0, 64),
        title: String(entry.title || `第${bIdx}幕`).slice(0, 48),
        summary: String(entry.summary || '').trim(),
        anchor: String(entry.anchor || '').trim(),
        lens: String(entry.lens || '').slice(0, 32),
        isConvergence: Boolean(entry.isConvergence),
        landedCanon: Boolean(entry.landedCanon),
        beatState: normalizeBeatState(entry.beatState, entry),
      };
      const pos = target.beatsLog.findIndex((x) => (x.beatIndex && x.beatIndex === bIdx) || (fIdx > 0 && x.floorIndex === fIdx));
      if (pos >= 0) target.beatsLog[pos] = cleanEntry;
      else target.beatsLog.push(cleanEntry);
      target.beatsLog.sort((a, b) => (Number(a.beatIndex) || 0) - (Number(b.beatIndex) || 0));
    };
    if (existing) {
      if (arcId && !existing.arcId) existing.arcId = arcId;
      if (item.status === 'active' || item.status === 'awaiting_reveal') existing.status = item.status;
      existing.stage = String(item.stage || existing.stage || '进行中');
      if (item.beatEntry) mergeBeatEntry(existing, item.beatEntry);
      if (item.summary) {
        existing.summary = String(item.summary).trim();
      } else if (Array.isArray(existing.beatsLog) && existing.beatsLog.length > 0) {
        const lastBeat = existing.beatsLog[existing.beatsLog.length - 1];
        existing.summary = String(lastBeat.summary || existing.summary || '').trim();
      }
      if (item.anchor) existing.anchor = String(item.anchor).trim();
      if (actors.length > 0) {
        existing.relatedActors = Array.from(new Set([...(Array.isArray(existing.relatedActors) ? existing.relatedActors : []), ...actors])).slice(0, 8);
      }
      if (!existing.keywordsEdited) {
        existing.keywords = extractAutoKeywords(existing);
      } else if (Array.isArray(item.keywords)) {
        existing.keywords = normalizeKeywordsList(item.keywords);
      }
      if (Number.isFinite(Number(item.lastTouchedFloor)) && Number(item.lastTouchedFloor) > 0) {
        existing.lastTouchedFloor = Number(item.lastTouchedFloor);
      } else if (!existing.lastTouchedFloor) {
        existing.lastTouchedFloor = touchedFloor;
      }
      existing.updatedAt = safeNow();
      return existing;
    }
    const created = {
      id: uid('thd'),
      arcId,
      title: title || '暗流活线',
      status: item.status === 'awaiting_reveal' ? 'awaiting_reveal' : 'active',
      stage: String(item.stage || '进行中'),
      summary: String(item.summary || '').trim(),
      anchor: String(item.anchor || '').trim(),
      relatedActors: actors,
      keywords: Array.isArray(item.keywords) ? normalizeKeywordsList(item.keywords) : [],
      keywordsEdited: Boolean(item.keywordsEdited),
      beatsLog: [],
      lastTouchedFloor: touchedFloor,
      source: String(item.source || '暗流记录'),
      createdAt: safeNow(),
      updatedAt: safeNow(),
    };
    if (item.beatEntry) mergeBeatEntry(created, item.beatEntry);
    if (!created.keywordsEdited) created.keywords = extractAutoKeywords(created);
    st.ledger.activeThreads.unshift(created);
    return created;
  }

  function pruneQueueForResolvedArc(st, resolvedArcId, resolvedTitle) {
    if (!st) return 0;
    let prunedCount = 0;
    const normTitle = String(resolvedTitle || '').trim();
    const matchesQueue = Boolean(
      st.queue
      && ((resolvedArcId && st.queue.arcId && st.queue.arcId === resolvedArcId)
        || (normTitle && st.queue.title && String(st.queue.title).trim() === normTitle))
    );
    if (matchesQueue && Array.isArray(st.queue.beats)) {
      const kept = st.queue.beats.filter((b) => b && b.status === 'consumed');
      prunedCount = st.queue.beats.length - kept.length;
      if (prunedCount > 0) {
        st.queue.beats = kept;
        st.queue.totalBeats = kept.length;
        st.queue.updatedAt = safeNow();
      }
    }
    const matchesPending = Boolean(
      st.pendingDirective
      && (matchesQueue
        || (resolvedArcId && st.pendingDirective.arcId && st.pendingDirective.arcId === resolvedArcId)
        || (normTitle && (String(st.pendingDirective.ledgerTitle || '').trim() === normTitle || String(st.pendingDirective.title || '').trim() === normTitle)))
    );
    if (matchesPending) {
      st.pendingDirective = null;
      clearInjectionChannel();
    }
    return prunedCount;
  }

  function applyLedgerUpdatesFromPlan(st, updates) {
    const resolvedTitles = [];
    if (!st || !updates || typeof updates !== 'object') return resolvedTitles;
    const resolveTitles = Array.isArray(updates.resolveTitles) ? updates.resolveTitles : [];
    resolveTitles.forEach((rawTitle) => {
      const tName = String(rawTitle || '').trim();
      if (!tName) return;
      const idx = st.ledger.activeThreads.findIndex((t) => t.title === tName || t.id === tName);
      if (idx >= 0) {
        const [item] = st.ledger.activeThreads.splice(idx, 1);
        resolvedTitles.push(item.title);
        const settledBeats = Array.isArray(item.beatsLog)
          ? item.beatsLog.map((b) => (b && normalizeBeatState(b.beatState, b) === 'pending' ? { ...b, beatState: 'revealed' } : b))
          : [];
        st.ledger.milestones.push({
          id: item.id,
          arcId: item.arcId || '',
          title: item.title,
          summary: item.summary,
          anchor: item.anchor || '',
          relatedActors: Array.isArray(item.relatedActors) ? item.relatedActors.slice(0, 8) : [],
          keywords: getEffectiveKeywords(item),
          keywordsEdited: Boolean(item.keywordsEdited),
          beatsLog: settledBeats,
          resolvedAt: safeNow(),
        });
        pruneQueueForResolvedArc(st, item.arcId, item.title);
      } else {
        const msHit = (st.ledger.milestones || []).find((m) => m && (m.title === tName || m.id === tName));
        if (msHit && Array.isArray(msHit.beatsLog) && getThreadBeatStats(msHit).pending > 0) {
          msHit.beatsLog.forEach((b) => {
            if (b && normalizeBeatState(b.beatState, b) === 'pending') b.beatState = 'revealed';
          });
          msHit.updatedAt = safeNow();
          resolvedTitles.push(msHit.title);
        }
      }
    });
    const revealBeats = Array.isArray(updates.revealBeats) ? updates.revealBeats : [];
    const allForReveal = [...(st.ledger.activeThreads || []), ...(st.ledger.milestones || [])];
    revealBeats.forEach((rawSpec) => {
      const m = String(rawSpec || '').trim().match(/^(.+?)#(\d+)$/);
      if (!m) return;
      const ref = m[1].trim();
      const beatNo = Number(m[2]);
      const target = allForReveal.find((x) => x && (x.title === ref || x.id === ref));
      if (target && Array.isArray(target.beatsLog)) {
        const b = target.beatsLog.find((x) => Number(x.beatIndex) === beatNo);
        if (b && normalizeBeatState(b.beatState, b) === 'pending') {
          b.beatState = 'revealed';
          target.updatedAt = safeNow();
        }
      }
    });
    const evolveThreads = Array.isArray(updates.evolveThreads) ? updates.evolveThreads : [];
    evolveThreads.forEach((ev) => {
      if (!ev || !ev.title) return;
      upsertLedgerThread(st, {
        title: ev.title,
        status: 'active',
        stage: ev.stage || '第二阶段',
        summary: ev.summary || '',
        anchor: ev.anchor || '',
        relatedActors: ev.relatedActors || ev.factions,
        lastTouchedFloor: countAiFloors(),
        source: '跨卷续写',
      });
    });
    return resolvedTitles;
  }

  function resolveLedgerThread(threadId) {
    const st = getScopeState();
    const idx = st.ledger.activeThreads.findIndex((t) => t.id === threadId);
    if (idx < 0) return false;
    const [item] = st.ledger.activeThreads.splice(idx, 1);
    st.ledger.milestones.push({
      id: item.id,
      arcId: item.arcId || '',
      title: item.title,
      summary: item.summary,
      anchor: item.anchor || '',
      relatedActors: Array.isArray(item.relatedActors) ? item.relatedActors.slice(0, 8) : [],
      keywords: getEffectiveKeywords(item),
      keywordsEdited: Boolean(item.keywordsEdited),
      beatsLog: Array.isArray(item.beatsLog) ? item.beatsLog.slice() : [],
      lastTouchedFloor: Number(item.lastTouchedFloor) || countAiFloors(),
      resolvedAt: safeNow(),
      updatedAt: safeNow(),
    });
    pruneQueueForResolvedArc(st, item.arcId, item.title);
    try {
      if (typeof MKW_BackstageLedger !== 'undefined' && typeof MKW_BackstageLedger.record === 'function') {
        const charName = (typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo()?.name : '') || '';
        MKW_BackstageLedger.record({
          dept: '策划部·暗流',
          actor: '暗流导播',
          cardName: charName,
          summary: `暗流结案归档：《${item.title}》`,
        });
      }
    } catch {}
    saveScopeState(st);
    emitChanged({ reason: 'ledger_resolve' });
    return true;
  }

  function reopenLedgerMilestone(milestoneId) {
    const st = getScopeState();
    const idx = st.ledger.milestones.findIndex((m) => m.id === milestoneId);
    if (idx < 0) return false;
    const [m] = st.ledger.milestones.splice(idx, 1);
    st.ledger.activeThreads.unshift({
      id: m.id || uid('thd'),
      arcId: m.arcId || '',
      title: m.title,
      status: 'active',
      stage: '重开续写',
      summary: String(m.summary || '').trim(),
      anchor: String(m.anchor || '').trim(),
      relatedActors: Array.isArray(m.relatedActors) ? m.relatedActors.slice(0, 8) : [],
      keywords: getEffectiveKeywords(m),
      keywordsEdited: Boolean(m.keywordsEdited),
      beatsLog: Array.isArray(m.beatsLog) ? m.beatsLog.slice() : [],
      lastTouchedFloor: countAiFloors(),
      source: '里程碑重开',
      createdAt: m.resolvedAt || safeNow(),
      updatedAt: safeNow(),
    });
    saveScopeState(st);
    emitChanged({ reason: 'ledger_reopen' });
    return true;
  }

  function toggleLedgerBeatState(kind, entryId, beatIndex) {
    const st = getScopeState();
    const list = kind === 'milestone' ? st.ledger.milestones : st.ledger.activeThreads;
    const entry = Array.isArray(list) ? list.find((x) => x && x.id === entryId) : null;
    if (!entry || !Array.isArray(entry.beatsLog)) return null;
    const beat = entry.beatsLog.find((b) => Number(b.beatIndex) === Number(beatIndex));
    if (!beat) return null;
    const cur = normalizeBeatState(beat.beatState, beat);
    const next = getBeatStateMeta(cur).next;
    beat.beatState = next;
    entry.updatedAt = safeNow();
    let moved = '';
    const stats = getThreadBeatStats(entry);
    if (kind === 'active' && entry.status === 'awaiting_reveal' && stats.total > 0 && stats.pending === 0) {
      resolveLedgerThread(entry.id);
      moved = 'archived';
    }
    saveScopeState(st);
    syncInjectionChannel();
    emitChanged({ reason: 'beat_state_toggle' });
    return { next, moved };
  }

  function updateLedgerEntryMeta(kind, entryId, { title, keywords } = {}) {
    const st = getScopeState();
    const list = kind === 'milestone' ? st.ledger.milestones : st.ledger.activeThreads;
    const entry = Array.isArray(list) ? list.find((x) => x && x.id === entryId) : null;
    if (!entry) return false;
    if (typeof title === 'string' && title.trim()) {
      entry.title = title.trim().slice(0, 64);
    }
    if (typeof keywords !== 'undefined') {
      entry.keywords = normalizeKeywordsList(keywords);
      entry.keywordsEdited = true;
    }
    entry.updatedAt = safeNow();
    saveScopeState(st);
    syncInjectionChannel();
    emitChanged({ reason: 'ledger_meta_edit' });
    return true;
  }

  function getDiagContextSummary(floorIdx) {
    try {
      const c = getConfig();
      const st = getScopeState();
      const chat = getStChatArray();
      const msg = (Number.isInteger(floorIdx) && chat[floorIdx]) ? String(chat[floorIdx].mes || '') : '';
      const hasUcTag = msg.toLowerCase().indexOf('<undercurrent') >= 0;
      const hasDone = msg.indexOf('MKW_UC_DONE') >= 0;
      const hasDefer = msg.indexOf('MKW_UC_DEFER') >= 0;
      const hasClose = msg.indexOf('MKW_UC_CLOSE') >= 0;
      const hasReveal = msg.indexOf('MKW_UC_REVEAL') >= 0;
      if (!c.enabled && !hasUcTag && !hasDone && !hasDefer && !hasClose && !hasReveal) return '';
      const lines = [];
      if (hasUcTag) {
        lines.push('- 本楼包含《幕后工坊·暗流》生成的 <undercurrent> 双视角群像区块，这是正常的合法切镜标签，严禁将其误报为“视角跳跃/OOC/标签故障”或写入 messageFix 删改。');
      }
      if (hasDone) {
        lines.push('- 本楼末尾的 <!-- MKW_UC_DONE: ... --> 为暗流正史落盘回执注释，前端不可见且自动清理，请直接忽略该注释本身。');
      }
      if (hasDefer) {
        lines.push('- 本楼末尾的 <!-- MKW_UC_DEFER: ... --> 为暗流主动顺延回执注释，前端不可见且自动清理，请直接忽略该注释本身。');
      }
      if (hasClose) {
        lines.push('- 本楼末尾的 <!-- MKW_UC_CLOSE: ... --> 为暗流账本自动结案回执注释，前端不可见且自动清理，请直接忽略该注释本身。');
      }
      if (hasReveal) {
        lines.push('- 本楼末尾的 <!-- MKW_UC_REVEAL: ... --> 为暗流单幕揭晓翻牌回执注释，前端不可见且自动清理，请直接忽略该注释本身。');
      }
      return lines.join('\n');
    } catch {
      return '';
    }
  }

  function deleteLedgerItem(kind, itemId) {
    const st = getScopeState();
    if (kind === 'active') {
      st.ledger.activeThreads = st.ledger.activeThreads.filter((t) => t.id !== itemId);
    } else if (kind === 'milestone') {
      st.ledger.milestones = st.ledger.milestones.filter((t) => t.id !== itemId);
    }
    saveScopeState(st);
    emitChanged({ reason: 'ledger_delete' });
    return true;
  }

  function clearLedgerByPlayer() {
    const st = getScopeState();
    st.ledger = { activeThreads: [], milestones: [] };
    st.arcHistory = [];
    saveScopeState(st);
    emitChanged({ reason: 'ledger_clear' });
    notifyToast('🗑 已按你的指令清空当前存档的暗流账本');
  }

  function deleteWorkLog(logId) {
    if (!logId) return false;
    const st = getScopeState();
    const before = Array.isArray(st.workLogs) ? st.workLogs.length : 0;
    st.workLogs = (st.workLogs || []).filter((x) => x.id !== logId);
    if (st.workLogs.length === before) return false;
    saveScopeState(st);
    emitChanged({ reason: 'log_delete' });
    return true;
  }

  function clearWorkLogsByPlayer() {
    const st = getScopeState();
    st.workLogs = [];
    saveScopeState(st);
    emitChanged({ reason: 'logs_clear' });
    notifyToast('🗑 已清空当前存档的独立暗流工作记录');
  }

  // ==================== 策划上下文注入（策划 AI 完整感知独立暗流工作记录 + 长期账本） ====================
  function buildPlannerContextBlock(fullContextText = '') {
    try {
      const c = getConfig();
      const st = getScopeState();
      const hasAnyData = c.enabled
        || st.pendingDirective
        || st.queue
        || st.ledger.activeThreads.length > 0
        || st.ledger.milestones.length > 0
        || st.workLogs.length > 0;
      if (!hasAnyData) {
        return [
          '【暗流·双视角群像导播（当前未开启）】',
          '本角色卡尚未开启暗流功能。日常讨论设定、改世界书或修卡时请勿主动提及或输出 undercurrentOperations；仅当玩家主动询问暗流或要求编排双视角幕后剧情时，再结合当前剧情讨论并提示其开启「暗流」面板。',
        ].join('\n');
      }

      const checkedLensesText = getCheckedLensDefs(c).map((l) => `${l.name}（${l.desc}）`).join('；');
      const protagRatioLabelMap = {
        protag: '偏主角联动',
        balanced: '均衡（独立群像与主角关联约各占50%）',
        world: '纯世界群像（去主角中心化 ≥75%）',
      };
      const protagRatioText = protagRatioLabelMap[c.protagRatio] || protagRatioLabelMap.balanced;
      const plannerRuleBlock = [
        '【策划 AI · 总编剧级暗流意图分流与叙事规范（与后台导播一把尺子）】',
        `- 当前暗流设置：正文扩写字数目标=${c.wordCountRange}（此字数专指未来正文模型扩写 <undercurrent> 的篇幅：300-500字聚焦单场特写；500-800字可深挖单场或双切对照；800-1200 / unlimited 可多线交错）；默认卷轴=${c.mode === 'arc' ? `${c.arcLength}幕` : '单轮1幕'}。`,
        `- 【大纲篇幅红线】你给出的每幕 directorText 只是供正文模型自由演绎的骨架，请控制在 180–250 字左右的高密度五要素可演大纲，严禁自己按 ${c.wordCountRange} 字写成成品散文或小正文（否则正文模型会照抄复述或膨胀失控）。`,
        `- 【镜头池硬红线与主角联动偏好】玩家当前已勾选镜头池：${checkedLensesText}；主角联动比例：${protagRatioText}。规则：玩家未在对话中点名特定类型时，所有幕次的 lens 字段与构思方向必须且只能严格限定在上述已勾选镜头池内，严禁选用或自造未勾选镜头；若玩家当场明确点名某种桥段/视角，则以玩家当场要求为准。`,
        '- 1) 讨论阶段：玩家想盘剧情/写群像/埋伏笔时，先结合世界书已有角色、当前楼层与长期账本正常聊，给出 2-3 个带戏剧张力的方向（并提示定稿后可做成暗流在后台演）；此阶段绝不擅自输出世界书补丁或 undercurrentOperations JSON。',
        '- 2a) 【定稿出单 · 技法与结构】玩家拍板“就按这条写暗流/排成 N 幕/出导播单”时，从三大阵营12种技法（悬疑结构：平行交叉/倒叙前史/戏剧反讽/罗生门；潜流写意：冰山留白/静水深流日常暗涌/物件漂流/市井回声；节奏形式：蒙太奇/冷开场余震/一镜深潜对话室/档卷书信碎片）跨阵营混搭；3幕以上避免全卷同步流水账（可用 ABAB 交错、先果后因、前史切入），5幕卷轴穿插1-2幕零强冲突呼吸侧写幕；收尾自然多变（拒绝每幕“镜头定格”），避免与近2卷技法雷同。',
        '- 2b) 【定稿出单 · 时间弹性与禁无因瞬移】倒叙/前史幕在 timeTag 标明过去跨度（如“数日前/数年前”）；其余推进与交汇幕严禁写具体钟点或短时死刻度（严禁“06:50/半小时后”），只写弹性推进阶段（落笔时自动吸附主线时间且严守 ≤ 主线时间）。出单前必须先核对全部附带正文中的角色实时位置，严禁将留守/离队角色无合理过渡空降到主角现场。',
        '- 2c) 【定稿出单 · 末幕自主与账本轮换】多幕确保因果接力，末幕按剧情性质与主角联动比例自主决定 `isConvergence:true`（正史交汇）或 `false`（幕后独立收官/埋雷悬停）；不连续两卷死磕同一条旧线，优先轮换冷板凳角色与新势力。',
        '- 2d) 【定稿出单 · 动态成长、离场侧写与防泄密】依托世界书既有设定自然融入配角/同伴/劲敌的成长与代价（不机械报等级、不崩设定）；玩家独行时可克制穿插 1 处离场熟人侧写（禁止只剩想主角的工具人）；严禁要求正文在 `<undercurrent>` 标签外写切镜引子。',
        '- 2e) 定稿回复末尾附上标准 JSON 代码块：`{"undercurrentOperations":[{"action":"arm|queue|ledger","arcTitle":"可选卷名","title":"4-8字意象标题","lens":"严格取自已勾选镜头池的名称","technique":"所用叙事技法","timeTag":"倒叙/前史写过去跨度；其余推进或呼吸幕写弹性事件阶段(严禁具体钟点)","anchor":"具体实体锚点","relatedActors":["牵涉人物/圈层"],"isConvergence":false,"beatIntent":"pending|world","directorText":"五要素可演大纲：1.[技法与时空] 2.[视角与欲望] 3.[冲突与翻转] 4.[锚点与潜台词/禁直白写破点] 5.[弹性尾拍出口]"}]}`（多幕数组放 N 条 `action:"queue"`，末幕按需设 `isConvergence:true` 或 `false`）。只有输出该 JSON（或 `<undercurrent>` 标签）时，前端才显示「🌊 应用到暗流」按钮。',
        '- 2f) 【多元调性、尺度松绑与默认防 NTR 底线】大纲只给弹性引子与氛围方向、不写死走向，把临场发挥权留给正文模型；视当前角色卡与氛围自由混搭正经剧情、轻松搞笑、角色主动倒贴或成人向亲密张力铺垫；除非角色卡设定或玩家明确要求，默认严禁给主角核心伴侣安排 NTR/出轨或被他人亲密染指的桥段。',
        '- 3) 玩家要改世界书/角色卡设定 → 走原有世界书/角色卡补丁流程，勿混入暗流。',
        '- 4) 仅记伏笔备忘 → 输出 `{"undercurrentOperations":[{"action":"ledger","title":"...","anchor":"...","relatedActors":[...],"directorText":"..."}]}` 一键入账。',
        '- 5) 【通用暗流思维链模板（与界面一键复制按钮及统筹完全一致）】当玩家询问为何漏写暗流、或想把暗流核检缝进主预设思维链时，以此标准片段为基准解答或引导前往「统筹」无损缝合：\n' + UNIVERSAL_COT_SNIPPET,
      ];

      const lines = [
        '【暗流·双视角群像导播状态与独立工作记录（策划专属感知；后台自动暗流不显示在对话气泡中，但你必须知情并保持剧情连贯）】',
        `- 状态：${c.enabled ? '已开启' : '已暂停'} | 模式：${c.mode === 'arc' ? `长线卷轴(${c.arcLength}幕)` : '单轮即时'} | 触发：${c.triggerMode === 'auto' ? `每 ${c.intervalFloors} 楼自动` : '仅手动'} | 历史物理剥离：${c.physicalStrip ? '开' : '关'}`,
      ];

      if (st.pendingDirective) {
        lines.push(`- 当前待注入导播单：[${st.pendingDirective.status === 'armed' ? '已武装待发' : '草稿待审'}] 《${st.pendingDirective.title}》（${st.pendingDirective.lens || '群像'}）`);
        lines.push(`  内容摘要：${String(st.pendingDirective.directorText || '').slice(0, 260)}`);
      }
      if (st.queue && Array.isArray(st.queue.beats) && st.queue.beats.length > 0) {
        lines.push(`- 当前长线卷轴：《${st.queue.title}》（共 ${st.queue.beats.length} 幕）`);
        st.queue.beats.forEach((b) => {
          const stLbl = b.status === 'consumed' ? '✅已演' : (b.status === 'injected' ? '🔥待发' : '⏳待排');
          lines.push(`  · 第${b.beatIndex}幕[${stLbl}] 《${b.title}》${b.summary ? ` → 实写：${b.summary}` : ''}`);
        });
      }
      const extWb = getActiveExtWorldbookState(c);
      const skipPlannerLedgerByExtWb = Boolean(extWb.active && fullContextText && isExtWorldbookPresentInContext(fullContextText, extWb.bookName));
      if (skipPlannerLedgerByExtWb) {
        lines.push(`- 历史暗流账本：本卡已开启外部镜像世界书「${extWb.bookName}」且已随下方世界书一并传入，请直接参阅下方镜像世界书条目，此处不再重复罗列内置底表。`);
      } else {
        if (st.ledger.activeThreads.length > 0) {
          const curAiF = countAiFloors();
          lines.push('- 长期暗流账本（活跃活线，永久保存）：');
          st.ledger.activeThreads.slice(0, 10).forEach((t, i) => {
            const tagLbl = formatThreadStatusTag(t, curAiF);
            lines.push(`  ${i + 1}. [${tagLbl}] ${t.title}：${t.summary}${t.anchor ? `（锚点：${t.anchor}）` : ''}`);
          });
        }
        if (st.ledger.milestones.length > 0) {
          const curAiFm = countAiFloors();
          lines.push('- 内置暗流世界书（已收官卷宗）：');
          st.ledger.milestones.slice(-8).forEach((m) => {
            const mTag = formatThreadStatusTag(m, curAiFm);
            lines.push(`  · [${mTag}] ${m.title}：${m.summary}`);
          });
        }
      }
      if (st.workLogs.length > 0) {
        lines.push('- 独立暗流工作记录（最近 6 条后台自动/手动流水，未混入对话框）：');
        st.workLogs.slice(-6).forEach((log) => {
          const dt = new Date(log.ts || safeNow()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          lines.push(`  · [${dt}][${log.kind}] ${log.title} — ${log.summary}`);
        });
      }
      lines.push(...plannerRuleBlock);
      return lines.join('\n');
    } catch {
      return '';
    }
  }

  // ==================== 从策划对话框回复精准提取暗流方案（仅结构化成品才显示「🌊 应用到暗流」） ====================
  function extractUndercurrentProposalFromMessage(msg) {
    const raw = String(msg?.content || '').trim();
    if (!raw) return null;
    const parsed = extractJsonBlock(raw);
    if (parsed && Array.isArray(parsed.undercurrentOperations) && parsed.undercurrentOperations.length > 0) {
      const c = getConfig();
      const ops = parsed.undercurrentOperations
        .filter((op) => op && typeof op === 'object' && String(op.directorText || op.content || '').trim())
        .map((op, idx) => ({
          action: ['arm', 'queue', 'ledger'].includes(op.action) ? op.action : (parsed.undercurrentOperations.length > 1 ? 'queue' : 'arm'),
          arcTitle: String(op.arcTitle || parsed.arcTitle || '').trim().slice(0, 48),
          title: String(op.title || `策划暗流第${idx + 1}幕`).trim().slice(0, 40),
          lens: normalizeLensToCheckedPool(op.lens, c),
          technique: String(op.technique || '').trim().slice(0, 24),
          timeTag: String(op.timeTag || '').trim().slice(0, 32),
          relatedActors: Array.isArray(op.relatedActors) ? op.relatedActors.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 12) : [],
          beatIntent: (String(op.beatIntent || '').toLowerCase().includes('world') || String(op.beatIntent || '').includes('独立')) ? 'world' : (String(op.beatIntent || '').toLowerCase().includes('pending') ? 'pending' : ''),
          anchor: String(op.anchor || '').trim().slice(0, 120),
          directorText: String(op.directorText || op.content || '').trim(),
          isConvergence: Boolean(op.isConvergence),
        }));
      if (ops.length > 0) {
        const first = ops[0];
        return {
          hasStructured: true,
          isMultiBeat: ops.length > 1,
          arcTitle: first.arcTitle || first.title || '策划暗流卷轴',
          operations: ops,
          action: first.action,
          title: first.title,
          lens: first.lens,
          technique: first.technique,
          timeTag: first.timeTag,
          relatedActors: first.relatedActors,
          beatIntent: first.beatIntent,
          isConvergence: first.isConvergence,
          anchor: first.anchor,
          directorText: first.directorText,
        };
      }
    }
    const ucTag = parseUndercurrentTag(raw);
    if (ucTag && ucTag.body) {
      const singleOp = {
        action: 'arm',
        arcTitle: '',
        title: ucTag.title.slice(0, 40),
        lens: '暗流博弈与拼图',
        anchor: '',
        directorText: ucTag.body,
        isConvergence: false,
      };
      return {
        hasStructured: true,
        isMultiBeat: false,
        arcTitle: singleOp.title,
        operations: [singleOp],
        ...singleOp,
      };
    }
    return null;
  }

  function hasApplicableUndercurrentProposal(msg) {
    return Boolean(extractUndercurrentProposalFromMessage(msg)?.hasStructured);
  }

  function applyArcBatchToUndercurrent({ arcTitle = '', beats = [] } = {}) {
    const c = getConfig();
    const cleanBeats = (Array.isArray(beats) ? beats : [])
      .map((b, idx) => ({
        id: uid('beat'),
        beatIndex: idx + 1,
        stageLabel: '',
        lens: normalizeLensToCheckedPool(b.lens, c),
        technique: String(b.technique || '').trim().slice(0, 24),
        timeTag: String(b.timeTag || '').trim().slice(0, 32),
        relatedActors: Array.isArray(b.relatedActors) ? b.relatedActors.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 12) : [],
        beatIntent: (String(b.beatIntent || '').toLowerCase().includes('world') || String(b.beatIntent || '').includes('独立')) ? 'world' : (String(b.beatIntent || '').toLowerCase().includes('pending') ? 'pending' : ''),
        title: String(b.title || `第${idx + 1}幕`).trim().slice(0, 40),
        anchor: String(b.anchor || '').trim().slice(0, 120),
        isConvergence: Boolean(b.isConvergence),
        directorText: String(b.directorText || '').trim(),
        status: 'pending',
        floorIndex: null,
        swipeId: null,
        summary: '',
      }))
      .filter((b) => b.directorText);
    if (cleanBeats.length === 0) {
      notifyToast('⚠️ 没有有效的暗流幕次内容');
      return false;
    }
    const cleanArcTitle = String(arcTitle || cleanBeats[0].title || '策划暗流卷轴').trim().slice(0, 48);
    if (!getConfig().enabled) updateConfig((d) => { d.enabled = true; return d; });
    const st = getScopeState();
    st.queue = {
      arcId: uid('arc'),
      title: cleanArcTitle,
      totalBeats: cleanBeats.length,
      beats: cleanBeats,
      autoAdvance: true,
      updatedAt: safeNow(),
    };
    if (st.floorState) st.floorState.cooldownUntilFloor = 0;
    armBeatAsPending(st, cleanBeats[0], st.queue, 'explicit_arm');
    const mergedArcActors = Array.from(new Set(cleanBeats.flatMap((b) => Array.isArray(b.relatedActors) ? b.relatedActors : []))).slice(0, 16);
    upsertLedgerThread(st, {
      arcId: st.queue.arcId,
      title: cleanArcTitle,
      status: 'active',
      stage: `进行中 0/${cleanBeats.length}`,
      summary: `共 ${cleanBeats.length} 幕：${cleanBeats.map((b) => b.title).join(' → ')}`,
      anchor: cleanBeats[0].anchor || '',
      relatedActors: mergedArcActors,
      lastTouchedFloor: countAiFloors(),
      source: '策划对话整卷应用',
    });
    appendWorkLog(st, {
      kind: 'planner_apply',
      title: `策划对话整卷应用：《${cleanArcTitle}》（${cleanBeats.length}幕）`,
      summary: `已写入长线卷轴并武装第1幕《${cleanBeats[0].title}》。`,
      detail: cleanBeats.map((b) => `第${b.beatIndex}幕《${b.title}》：${b.directorText}`).join('\n\n'),
    });
    saveScopeState(st);
    const inj = syncInjectionChannel();
    emitChanged({ reason: 'planner_apply_arc' });
    notifyToast(`🌊 已整卷写入《${cleanArcTitle}》（${cleanBeats.length}幕），第1幕已武装（${inj.channel}）`);
    return true;
  }

  function applyProposalToUndercurrent({ mode = 'arm', title = '', lens = '', anchor = '', directorText = '', technique = '', timeTag = '', relatedActors = [], beatIntent = '', isConvergence = false } = {}) {
    const cleanText = String(directorText || '').trim();
    if (!cleanText) {
      notifyToast('⚠️ 暗流内容不能为空');
      return false;
    }
    const c = getConfig();
    const cleanTitle = String(title || '策划应用暗流').trim().slice(0, 40);
    const cleanLens = normalizeLensToCheckedPool(lens, c);
    const cleanAnchor = String(anchor || '').trim().slice(0, 120);
    const cleanTech = String(technique || '').trim().slice(0, 24);
    const cleanTimeTag = String(timeTag || '').trim().slice(0, 32);
    const cleanActors = Array.isArray(relatedActors) ? relatedActors.map((a) => String(a || '').trim()).filter(Boolean).slice(0, 12) : [];
    const cleanBeatIntent = (String(beatIntent || '').toLowerCase().includes('world') || String(beatIntent || '').includes('独立')) ? 'world' : (String(beatIntent || '').toLowerCase().includes('pending') ? 'pending' : '');

    if (!c.enabled && (mode === 'arm' || mode === 'queue')) {
      updateConfig((draft) => { draft.enabled = true; return draft; });
    }

    const st = getScopeState();
    if (mode === 'ledger') {
      upsertLedgerThread(st, {
        title: cleanTitle,
        stage: '策划录入',
        summary: cleanText.replace(/\s+/g, ' ').slice(0, 240),
        anchor: cleanAnchor,
        relatedActors: cleanActors,
        source: '策划对话应用',
      });
      appendWorkLog(st, {
        kind: 'planner_apply',
        title: `策划对话写入长期账本：《${cleanTitle}》`,
        summary: cleanText.replace(/\s+/g, ' ').slice(0, 140),
        detail: cleanText,
      });
      saveScopeState(st);
      emitChanged({ reason: 'planner_apply_ledger' });
      notifyToast(`📒 已将《${cleanTitle}》记入长期暗流账本`);
      return true;
    }

    if (mode === 'queue') {
      if (!st.queue || !Array.isArray(st.queue.beats)) {
        st.queue = { arcId: uid('arc'), title: cleanTitle, totalBeats: 0, beats: [], updatedAt: safeNow() };
      }
      const nextIdx = st.queue.beats.length + 1;
      const newBeat = {
        id: uid('beat'),
        beatIndex: nextIdx,
        stageLabel: '',
        lens: cleanLens,
        technique: cleanTech,
        timeTag: cleanTimeTag,
        relatedActors: cleanActors,
        beatIntent: cleanBeatIntent,
        title: cleanTitle,
        anchor: cleanAnchor,
        isConvergence: Boolean(isConvergence),
        directorText: cleanText,
        status: 'pending',
        floorIndex: null,
        swipeId: null,
        summary: '',
      };
      st.queue.beats.push(newBeat);
      st.queue.totalBeats = st.queue.beats.length;
      st.queue.updatedAt = safeNow();
      if (!st.pendingDirective) {
        armBeatAsPending(st, newBeat, st.queue, 'explicit_arm');
      }
      upsertLedgerThread(st, {
        arcId: st.queue.arcId,
        title: st.queue.title || cleanTitle,
        status: 'active',
        stage: `进行中 ${st.queue.beats.filter((b) => b.status === 'consumed').length}/${st.queue.beats.length}`,
        summary: cleanText.replace(/\s+/g, ' ').slice(0, 200),
        anchor: cleanAnchor,
        lastTouchedFloor: countAiFloors(),
        source: '策划对话应用',
      });
      appendWorkLog(st, {
        kind: 'planner_apply',
        title: `策划对话追加队列：《${cleanTitle}》（第${nextIdx}幕）`,
        summary: st.pendingDirective?.id === newBeat.id ? '已加入队列并自动武装待注入下一楼' : '已追加到长线卷轴队列末尾',
        detail: cleanText,
      });
      saveScopeState(st);
      const inj = syncInjectionChannel();
      emitChanged({ reason: 'planner_apply_queue' });
      notifyToast(`🌊 已追加《${cleanTitle}》至长线队列${inj.injected ? '（注入通道已就绪）' : ''}`);
      return true;
    }

    const armArcId = uid('sarc');
    st.pendingDirective = {
      id: uid('dir'),
      source: 'planner_apply',
      title: cleanTitle,
      ledgerTitle: cleanTitle,
      lens: cleanLens,
      technique: cleanTech,
      timeTag: cleanTimeTag,
      beatIntent: cleanBeatIntent,
      directorText: cleanText,
      beatIndex: 1,
      arcId: armArcId,
      isConvergence: Boolean(isConvergence),
      deferHistory: [],
      deferCount: 0,
      lastDeferFloor: null,
      lastDeferKind: '',
      lastDeferReason: '',
      status: 'armed',
      createdAt: safeNow(),
    };
    upsertLedgerThread(st, {
      arcId: armArcId,
      title: cleanTitle,
      stage: '待发暗流',
      summary: cleanText.replace(/\s+/g, ' ').slice(0, 200),
      anchor: cleanAnchor,
      relatedActors: cleanActors,
      source: '策划对话应用',
    });
    appendWorkLog(st, {
      kind: 'planner_apply',
      title: `策划对话立即武装：《${cleanTitle}》`,
      summary: '已写入暗流并实时挂载到酒馆下一楼注入通道。',
      detail: cleanText,
    });
    saveScopeState(st);
    const inj = syncInjectionChannel();
    emitChanged({ reason: 'planner_apply_arm' });
    notifyToast(`🌊 已将《${cleanTitle}》应用到暗流并武装注入（通道：${inj.channel}）`);
    return true;
  }

  function openApplyFromPlannerModal(modal, msg) {
    const proposal = extractUndercurrentProposalFromMessage(msg);
    if (!proposal || !proposal.hasStructured) {
      notifyToast('⚠️ 该回复未包含结构化暗流方案，请先让策划输出暗流导播单');
      return;
    }
    const doc = modal?.ownerDocument || document;
    const oldMask = doc.getElementById('mkw_uc_apply_mask');
    if (oldMask) oldMask.remove();

    const mask = doc.createElement('div');
    mask.id = 'mkw_uc_apply_mask';
    mask.className = 'tr-sub-mask open';
    mask.style.zIndex = '100020';

    if (proposal.isMultiBeat) {
      mask.innerHTML = `
        <div class="tr-sub-sheet mkw-uc-apply-box">
          <div class="tr-row" style="margin-bottom:6px;">
            <span style="font-size:13px;">🌊 整卷应用暗流方案（共 ${proposal.operations.length} 幕）</span>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_apply_close">✕</button>
          </div>
          <label class="tr-label" style="margin-bottom:6px;">卷轴名称
            <input id="mkw_uc_ap_arc_title" class="tr-input" type="text" value="${escHtml(proposal.arcTitle)}" />
          </label>
          <div style="display:flex;flex-direction:column;gap:8px;max-height:52vh;overflow-y:auto;padding-right:2px;">
            ${proposal.operations.map((op, i) => `
              <div class="mkw-uc-sec" data-beat-card="${i}">
                <div class="tr-grid-2" style="gap:5px;">
                  <input class="tr-input mkw-ap-b-title" type="text" value="${escHtml(op.title)}" placeholder="第${i + 1}幕标题" style="height:26px;min-height:26px;font-size:11px;" />
                  <input class="tr-input mkw-ap-b-anchor" type="text" value="${escHtml(op.anchor)}" placeholder="实体锚点" style="height:26px;min-height:26px;font-size:11px;" />
                </div>
                <textarea class="tr-textarea mkw-ap-b-text" style="min-height:72px;font-size:11px;">${escHtml(op.directorText)}</textarea>
              </div>
            `).join('')}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-top:8px;">
            <button type="button" class="tr-btn xs ok" id="mkw_uc_ap_arc_confirm">📜 整卷写入队列并武装第1幕</button>
          </div>
        </div>
      `;
    } else {
      mask.innerHTML = `
        <div class="tr-sub-sheet mkw-uc-apply-box">
          <div class="tr-row" style="margin-bottom:6px;">
            <span style="font-size:13px;">🌊 应用暗流导播单</span>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_apply_close">✕</button>
          </div>
          <div class="tr-muted" style="font-size:11px;margin-bottom:8px;">
            可直接微调下方标题与导播正文；选择「立即武装」后将立刻注入酒馆下一楼生成请求，并同步记录到独立工作记录与长期账本。
          </div>
          <div style="display:flex;flex-direction:column;gap:7px;">
            <div class="tr-grid-2" style="gap:6px;">
              <label class="tr-label">暗流标题
                <input id="mkw_uc_ap_title" class="tr-input" type="text" value="${escHtml(proposal.title)}" />
              </label>
              <label class="tr-label">镜头类型
                <select id="mkw_uc_ap_lens" class="tr-select">
                  ${LENS_DEFS.map((l) => `<option value="${escHtml(l.name)}" ${l.name === proposal.lens ? 'selected' : ''}>${escHtml(l.name)}</option>`).join('')}
                </select>
              </label>
            </div>
            <label class="tr-label">实体锚点（可选，如物件/流言/期限）
              <input id="mkw_uc_ap_anchor" class="tr-input" type="text" value="${escHtml(proposal.anchor)}" placeholder="例如：城南药铺贴出的限购告示" />
            </label>
            <label class="tr-label">导播指令 / 剧情要点
              <textarea id="mkw_uc_ap_text" class="tr-textarea" style="min-height:110px;">${escHtml(proposal.directorText)}</textarea>
            </label>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-top:4px;">
              <button type="button" class="tr-btn xs sec" id="mkw_uc_ap_ledger">📒 仅记入长期账本</button>
              <button type="button" class="tr-btn xs sec" id="mkw_uc_ap_queue">📜 加入长线队列</button>
              <button type="button" class="tr-btn xs ok" id="mkw_uc_ap_arm">⚡ 立即武装注入下一楼</button>
            </div>
          </div>
        </div>
      `;
    }

    const host = modal || doc.body;
    host.appendChild(mask);

    const close = () => { try { mask.remove(); } catch {} };
    mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
    mask.querySelector('#mkw_uc_apply_close')?.addEventListener('click', close);

    if (proposal.isMultiBeat) {
      mask.querySelector('#mkw_uc_ap_arc_confirm')?.addEventListener('click', () => {
        const arcTitle = mask.querySelector('#mkw_uc_ap_arc_title')?.value || proposal.arcTitle;
        const cards = Array.from(mask.querySelectorAll('[data-beat-card]'));
        const beats = cards.map((card, i) => ({
          lens: proposal.operations[i]?.lens || '',
          technique: proposal.operations[i]?.technique || '',
          timeTag: proposal.operations[i]?.timeTag || '',
          relatedActors: proposal.operations[i]?.relatedActors || [],
          beatIntent: proposal.operations[i]?.beatIntent || '',
          title: card.querySelector('.mkw-ap-b-title')?.value || '',
          anchor: card.querySelector('.mkw-ap-b-anchor')?.value || '',
          directorText: card.querySelector('.mkw-ap-b-text')?.value || '',
          isConvergence: Boolean(proposal.operations[i]?.isConvergence),
        }));
        if (applyArcBatchToUndercurrent({ arcTitle, beats })) close();
      });
    } else {
      const readForm = () => ({
        title: mask.querySelector('#mkw_uc_ap_title')?.value || '',
        lens: mask.querySelector('#mkw_uc_ap_lens')?.value || '',
        anchor: mask.querySelector('#mkw_uc_ap_anchor')?.value || '',
        directorText: mask.querySelector('#mkw_uc_ap_text')?.value || '',
        technique: proposal.technique || '',
        timeTag: proposal.timeTag || '',
        relatedActors: proposal.relatedActors || [],
        beatIntent: proposal.beatIntent || '',
        isConvergence: Boolean(proposal.isConvergence),
      });
      mask.querySelector('#mkw_uc_ap_arm')?.addEventListener('click', () => {
        if (applyProposalToUndercurrent({ mode: 'arm', ...readForm() })) close();
      });
      mask.querySelector('#mkw_uc_ap_queue')?.addEventListener('click', () => {
        if (applyProposalToUndercurrent({ mode: 'queue', ...readForm() })) close();
      });
      mask.querySelector('#mkw_uc_ap_ledger')?.addEventListener('click', () => {
        if (applyProposalToUndercurrent({ mode: 'ledger', ...readForm() })) close();
      });
    }
  }

  // ==================== 酒馆前台 <undercurrent> 默认折叠卡美化 ====================
  function scheduleBeautifyDom(fullScan = false, delayMs = 120) {
    if (beautifyDomTimer) {
      clearTimeout(beautifyDomTimer);
      beautifyDomTimer = null;
    }
    beautifyDomTimer = setTimeout(() => {
      beautifyDomTimer = null;
      beautifyUndercurrentInDom(fullScan);
    }, delayMs);
  }

  function parseOpaqueLuminance(bgStr) {
    const s = String(bgStr || '').trim().toLowerCase();
    if (!s || s === 'transparent') return null;
    const m = s.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)/);
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    if (!Number.isFinite(alpha) || alpha <= 0.05) return null;
    return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
  }

  function isUcDarkTheme(sampleEl) {
    try {
      if (typeof cfg !== 'undefined' && cfg?.ui?.theme === 'dark') return true;
      if (typeof cfg !== 'undefined' && cfg?.ui?.theme === 'light') return false;
    } catch {}
    try {
      const topWin = (typeof getTopWin === 'function' ? getTopWin() : null) || window;
      const topDoc = topWin?.document || document;
      const candidates = [];
      let cur = sampleEl || topDoc.querySelector('#chat .mes:last-child .mes_text') || topDoc.querySelector('#chat .mes') || topDoc.getElementById('chat');
      while (cur && cur.nodeType === 1 && candidates.length < 8) {
        candidates.push(cur);
        cur = cur.parentElement;
      }
      if (topDoc.body) candidates.push(topDoc.body);
      if (topDoc.documentElement) candidates.push(topDoc.documentElement);
      for (const el of candidates) {
        const bg = topWin.getComputedStyle ? topWin.getComputedStyle(el).backgroundColor : '';
        const lum = parseOpaqueLuminance(bg);
        if (lum !== null) return lum < 128;
      }
      if (topWin.matchMedia) return Boolean(topWin.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch {}
    try {
      if (typeof resolveDarkTheme === 'function') return Boolean(resolveDarkTheme());
    } catch {}
    return false;
  }

  function upgradeLegacyFoldEl(det, topDoc, darkTheme) {
    if (!det) return;
    det.classList.toggle('is-dark', Boolean(darkTheme));
    const sum = det.querySelector(':scope > summary.mkw-uc-fold-sum') || det.querySelector('summary');
    if (sum && !sum.querySelector('.mkw-uc-fold-tag')) {
      sum.className = 'mkw-uc-fold-sum';
      sum.innerHTML = buildUcFoldSummaryInnerHtml(sum.textContent || '幕间');
    }
    const body = det.querySelector(':scope > .mkw-uc-fold-body');
    if (body && !body.querySelector(':scope > .mkw-uc-fold-body-inner')) {
      const inner = topDoc.createElement('div');
      inner.className = 'mkw-uc-fold-body-inner';
      while (body.firstChild) inner.appendChild(body.firstChild);
      body.appendChild(inner);
    }
  }

  function syncFoldTheme(docRef) {
    try {
      const topDoc = docRef || (typeof getTopWin === 'function' ? getTopWin()?.document : null) || document;
      if (!topDoc || !topDoc.querySelectorAll) return;
      topDoc.querySelectorAll('details.mkw-uc-fold').forEach((el) => {
        const dark = isUcDarkTheme(el.closest('.mes') || el.parentElement);
        upgradeLegacyFoldEl(el, topDoc, dark);
      });
    } catch {}
  }

  function buildUcFoldSummaryInnerHtml(rawTitle) {
    let clean = String(rawTitle || '')
      .replace(/^[✦❖◆·•\s]+/, '')
      .replace(/^(?:异处暗流|幕间)\s*[·•|｜:：\-—]\s*/, '')
      .replace(/[（(]点击展开[)）]\s*$/, '')
      .trim();
    if (!clean || clean === '异处暗流' || clean === '幕间') clean = '';
    const titlePart = clean
      ? `<span class="mkw-uc-fold-sep" aria-hidden="true"></span><span class="mkw-uc-fold-title">${escHtml(clean)}</span>`
      : '';
    return `<span class="mkw-uc-fold-left"><span class="mkw-uc-fold-orn" aria-hidden="true">❖</span><span class="mkw-uc-fold-tag">幕间</span>${titlePart}</span><span class="mkw-uc-fold-chev" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg></span>`;
  }

  let saveStChatTimer = null;
  function scheduleSaveStChat() {
    if (saveStChatTimer) clearTimeout(saveStChatTimer);
    saveStChatTimer = setTimeout(() => {
      saveStChatTimer = null;
      try {
        const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
        const tw = typeof getTopWin === 'function' ? getTopWin() : window;
        if (ctx && typeof ctx.saveChat === 'function') {
          Promise.resolve(ctx.saveChat()).catch(() => {});
        } else if (tw && typeof tw.saveChatConditional === 'function') {
          Promise.resolve(tw.saveChatConditional()).catch(() => {});
        }
      } catch {}
    }, 260);
  }

  function stripDynamicTailForFp(rawMes) {
    return String(rawMes || '')
      .replace(/<UpdateVariable\b[\s\S]*?<\/UpdateVariable>/gi, '')
      .replace(/<status_current_variable\b[\s\S]*?<\/status_current_variable>/gi, '')
      .replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '')
      .replace(/<!--\s*MKW_UC_[\s\S]*?-->/gi, '')
      .replace(/<undercurrent\b[\s\S]*?<\/undercurrent>/gi, '')
      .trim();
  }

  function computeMsgFp(msg) {
    if (!msg || typeof msg !== 'object') return '';
    const sd = String(msg.send_date || '').trim();
    const mes = stripDynamicTailForFp(msg.mes);
    const head = mes.slice(0, 40).replace(/\s+/g, '');
    const tail = mes.slice(-40).replace(/\s+/g, '');
    return `${sd}|${mes.length}|${head}|${tail}`;
  }

  function isDetachedEntryMatchingMsg(entry, msg) {
    if (!entry || !msg) return false;
    if (entry.sendDate && msg.send_date && entry.sendDate !== String(msg.send_date).trim()) {
      return false;
    }
    if (entry.fp) {
      const curFp = computeMsgFp(msg);
      if (curFp && entry.fp === curFp) return true;
      // v2.6.17 容错：质检写回 <UpdateVariable> / 补状态栏占位符或微修正文会改变总长度与末尾40字，
      // 只要开头正文锚点一致（且 send_date 未变），判定为同一楼层，严禁误删 msg.extra 里的暗流缓存！
      const parts = String(entry.fp).split('|');
      const savedHead = String(parts[2] || '').trim();
      const curHead = stripDynamicTailForFp(msg.mes).slice(0, 40).replace(/\s+/g, '');
      if (savedHead.length >= 12 && curHead.length >= 12) {
        const cmpLen = Math.min(20, savedHead.length, curHead.length);
        if (savedHead.slice(0, cmpLen) === curHead.slice(0, cmpLen)) return true;
      }
      if (curFp && entry.fp !== curFp) return false;
    }
    return true;
  }

  function getDetachedUndercurrent(msg) {
    if (!msg || typeof msg !== 'object' || !msg.extra || typeof msg.extra !== 'object') return null;
    const swIdx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    const swMap = msg.extra.mkwUndercurrentSwipes;
    if (swMap && typeof swMap === 'object') {
      const hit = swMap[String(swIdx)];
      if (hit && typeof hit.body === 'string' && hit.body.trim() && isDetachedEntryMatchingMsg(hit, msg)) {
        return { ...hit, swipeId: swIdx };
      }
      return null;
    }
    if (swIdx === 0 && msg.extra.mkwUndercurrent && typeof msg.extra.mkwUndercurrent.body === 'string' && msg.extra.mkwUndercurrent.body.trim()) {
      if (isDetachedEntryMatchingMsg(msg.extra.mkwUndercurrent, msg)) {
        return { ...msg.extra.mkwUndercurrent, swipeId: 0 };
      }
    }
    return null;
  }

  function detachUndercurrentFromFloor(floorIndex, parsedTag) {
    try {
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || floorIndex < 0 || floorIndex >= chatArr.length) return false;
      const msg = chatArr[floorIndex];
      if (!msg || msg.is_user || msg.is_system || typeof msg.mes !== 'string') return false;
      const msgLower = msg.mes.toLowerCase();
      if (msgLower.indexOf('<undercurrent') < 0 && msgLower.indexOf('&lt;undercurrent') < 0) return false;
      const parsed = (parsedTag && parsedTag.closed && parsedTag.body) ? parsedTag : parseUndercurrentTag(msg.mes);
      if (!parsed || !parsed.closed || !parsed.body) return false;
      const cleaned = stripUndercurrentTags(msg.mes);
      // 安全保护：仅在剥离后仍保留有效主线正文时搬家，绝不把整楼清空
      if (!cleaned || cleaned.trim().length < 2) return false;

      if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
      if (!msg.extra.mkwUndercurrentSwipes || typeof msg.extra.mkwUndercurrentSwipes !== 'object') {
        msg.extra.mkwUndercurrentSwipes = {};
      }
      const swIdx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
      // v2.5.48/v2.5.53: 按 matched block 的真实 .start 下标提取前一段正文指纹（避开注释/思考块里的假标签）
      let prevAnchorPure = '';
      let detachBeforeRaw = '';
      let rawTag = '';
      try {
        const matchedBlocks = findClosedUndercurrentBlocks(msg.mes);
        if (matchedBlocks.length > 0) {
          const lastBlk = matchedBlocks[matchedBlocks.length - 1];
          rawTag = msg.mes.slice(lastBlk.start, lastBlk.end).trim();
        }
        const ucStartIdx = matchedBlocks.length > 0
          ? matchedBlocks[matchedBlocks.length - 1].start
          : (msgLower.indexOf('<undercurrent') >= 0 ? msgLower.indexOf('<undercurrent') : msgLower.indexOf('&lt;undercurrent'));
        if (ucStartIdx > 0) {
          const rawBeforeSlice = msg.mes.slice(0, ucStartIdx).trimEnd();
          const rawBeforeLines = rawBeforeSlice.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.length >= 6);
          if (rawBeforeLines.length > 0) {
            detachBeforeRaw = rawBeforeLines[rawBeforeLines.length - 1].slice(-36);
          }
          const beforeText = msg.mes.slice(0, ucStartIdx)
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<[^>]+>/g, ' ');
          const beforeLines = beforeText.split(/\r?\n+/).map((x) => x.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase()).filter((x) => x.length >= 4);
          if (beforeLines.length > 0) {
            prevAnchorPure = beforeLines[beforeLines.length - 1].slice(-24);
          }
        }
      } catch {}
      const payload = {
        title: String(parsed.title || '幕间').trim(),
        time: String(parsed.storyTime || '').trim(),
        summary: String(parsed.summary || '').trim(),
        hasExplicitSummary: Boolean(parsed.hasExplicitSummary),
        beatState: String(parsed.beatState || '').trim(),
        body: String(parsed.body || '').trim(),
        rawTag,
        prevAnchorPure,
        detachBeforeRaw,
        sendDate: String(msg.send_date || '').trim(),
        fp: computeMsgFp({ send_date: msg.send_date, mes: cleaned }),
        storedAt: safeNow(),
      };
      msg.extra.mkwUndercurrentSwipes[String(swIdx)] = payload;
      if (swIdx === 0 || !msg.extra.mkwUndercurrent) {
        msg.extra.mkwUndercurrent = payload;
      }
      msg.mes = cleaned;
      if (Array.isArray(msg.swipes) && typeof msg.swipes[swIdx] === 'string') {
        const swLow = msg.swipes[swIdx].toLowerCase();
        if (swLow.indexOf('<undercurrent') >= 0 || swLow.indexOf('&lt;undercurrent') >= 0) {
          const swCleaned = stripUndercurrentTags(msg.swipes[swIdx]);
          if (swCleaned && swCleaned.trim().length >= 2) {
            msg.swipes[swIdx] = swCleaned;
          }
        }
      }
      scheduleSaveStChat();
      return true;
    } catch {
      return false;
    }
  }

  function reconcileDetachedForSwipeOrUpdate(floorArg) {
    try {
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || chatArr.length <= 1) return false;
      const targetIdx = (typeof floorArg === 'number' && floorArg >= 0 && floorArg < chatArr.length)
        ? floorArg
        : chatArr.length - 1;
      const msg = chatArr[targetIdx];
      if (!msg || msg.is_user || msg.is_system) return false;
      const swIdx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
      const swMap = msg.extra?.mkwUndercurrentSwipes;
      if (swMap && typeof swMap === 'object' && swMap[String(swIdx)]) {
        if (!isDetachedEntryMatchingMsg(swMap[String(swIdx)], msg)) {
          delete swMap[String(swIdx)];
          if (swIdx === 0 && msg.extra?.mkwUndercurrent && !isDetachedEntryMatchingMsg(msg.extra.mkwUndercurrent, msg)) {
            delete msg.extra.mkwUndercurrent;
          }
        }
      }
      const c = getConfig();
      if (c && c.physicalStrip !== false && typeof msg.mes === 'string') {
        const low = msg.mes.toLowerCase();
        if (low.indexOf('<undercurrent') >= 0 || low.indexOf('&lt;undercurrent') >= 0) {
          detachUndercurrentFromFloor(targetIdx, null);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function detachedToParsedTag(detached) {
    if (!detached || typeof detached !== 'object' || !detached.body) return null;
    return {
      title: String(detached.title || '幕间').trim(),
      storyTime: String(detached.time || '').trim(),
      summary: String(detached.summary || '').trim() || String(detached.body || '').slice(0, 120),
      hasExplicitSummary: Boolean(detached.hasExplicitSummary),
      beatState: String(detached.beatState || '').trim(),
      body: String(detached.body || '').trim(),
      closed: true,
    };
  }

  function earlyDetachOnFloor(floorArg) {
    try {
      const c = getConfig();
      if (!c || !c.enabled || c.physicalStrip === false) return false;
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || chatArr.length <= 1) return false;
      let targetIdx = (typeof floorArg === 'number' && floorArg > 0 && floorArg < chatArr.length)
        ? floorArg
        : -1;
      if (targetIdx < 0) {
        for (let i = chatArr.length - 1; i >= 1; i--) {
          if (chatArr[i] && !chatArr[i].is_user && !chatArr[i].is_system) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx <= 0) return false;
      const targetMsg = chatArr[targetIdx];
      if (!targetMsg || targetMsg.is_user || targetMsg.is_system) return false;
      return detachUndercurrentFromFloor(targetIdx, null);
    } catch {
      return false;
    }
  }

  function migrateLegacyUndercurrentsInChat() {
    try {
      const c = getConfig();
      if (!c || !c.physicalStrip) return 0;
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || chatArr.length <= 1) return 0;
      let migrated = 0;
      for (let i = 1; i < chatArr.length; i++) {
        const m = chatArr[i];
        if (!m || m.is_user || m.is_system || typeof m.mes !== 'string') continue;
        if (m.mes.toLowerCase().indexOf('<undercurrent') < 0 && m.mes.toLowerCase().indexOf('&lt;undercurrent') < 0) continue;
        if (detachUndercurrentFromFloor(i, null)) migrated += 1;
      }
      return migrated;
    } catch {
      return 0;
    }
  }

  function buildUndercurrentTagFromDetached(det) {
    if (!det || typeof det !== 'object') return '';
    if (typeof det.rawTag === 'string' && /^<undercurrent\b[\s\S]*<\/undercurrent>$/i.test(det.rawTag.trim())) {
      return det.rawTag.trim();
    }
    const body = String(det.body || '').trim();
    if (!body) return '';
    const escAttr = (v) => String(v || '').replace(/"/g, '&quot;').replace(/[\r\n]+/g, ' ').trim();
    const attrs = [];
    if (det.title) attrs.push(`title="${escAttr(det.title)}"`);
    if (det.time) attrs.push(`time="${escAttr(det.time)}"`);
    if (det.summary && det.hasExplicitSummary) attrs.push(`summary="${escAttr(det.summary)}"`);
    if (det.beatState) attrs.push(`state="${escAttr(det.beatState)}"`);
    const attrStr = attrs.length > 0 ? ' ' + attrs.join(' ') : '';
    return `<undercurrent${attrStr}>\n${body}\n</undercurrent>`;
  }

  function insertRestoredTagByAnchor(text, det, tagStr) {
    if (typeof text !== 'string' || !tagStr) return text;
    const low = text.toLowerCase();
    if (low.indexOf('<undercurrent') >= 0 || low.indexOf('&lt;undercurrent') >= 0) return text;

    const rawKey = String(det?.detachBeforeRaw || '').trim();
    if (rawKey.length >= 6) {
      const pos = text.lastIndexOf(rawKey);
      if (pos >= 0) {
        let cut = pos + rawKey.length;
        const nl = text.indexOf('\n', cut);
        if (nl >= 0) cut = nl;
        const before = text.slice(0, cut).trimEnd();
        const after = text.slice(cut).replace(/^\s+/, '');
        return after ? `${before}\n\n${tagStr}\n\n${after}` : `${before}\n\n${tagStr}`;
      }
    }

    const pureKey = String(det?.prevAnchorPure || '').trim().toLowerCase();
    if (pureKey.length >= 6) {
      const lines = text.split('\n');
      for (let li = lines.length - 1; li >= 0; li--) {
        const normLine = lines[li].replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
        if (normLine.length >= pureKey.length && normLine.indexOf(pureKey) >= 0) {
          const before = lines.slice(0, li + 1).join('\n').trimEnd();
          const after = lines.slice(li + 1).join('\n').replace(/^\s+/, '');
          return after ? `${before}\n\n${tagStr}\n\n${after}` : `${before}\n\n${tagStr}`;
        }
      }
    }

    // 兜底：若存在 </content>，贴在 </content> 之前；否则附于楼层末尾
    const closeContentIdx = low.lastIndexOf('</content>');
    if (closeContentIdx > 0) {
      const before = text.slice(0, closeContentIdx).trimEnd();
      const after = text.slice(closeContentIdx);
      return `${before}\n\n${tagStr}\n${after}`;
    }
    return text.trimEnd() ? `${text.trimEnd()}\n\n${tagStr}` : tagStr;
  }

  function restoreDetachedUndercurrentOnFloor(floorIndex) {
    try {
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || floorIndex < 0 || floorIndex >= chatArr.length) return false;
      const msg = chatArr[floorIndex];
      if (!msg || msg.is_user || msg.is_system || !msg.extra || typeof msg.extra !== 'object') return false;
      const swMap = msg.extra.mkwUndercurrentSwipes && typeof msg.extra.mkwUndercurrentSwipes === 'object'
        ? msg.extra.mkwUndercurrentSwipes
        : null;
      const legacyDet = msg.extra.mkwUndercurrent && typeof msg.extra.mkwUndercurrent === 'object'
        ? msg.extra.mkwUndercurrent
        : null;
      if (!swMap && !legacyDet) return false;

      let restored = false;
      const swIdx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;

      // 1) 还原所有存在记录的 swipes 槽位
      if (Array.isArray(msg.swipes)) {
        const swipeKeys = new Set();
        if (swMap) Object.keys(swMap).forEach((k) => swipeKeys.add(k));
        if (legacyDet && !swipeKeys.has(String(swIdx))) swipeKeys.add(String(swIdx));
        swipeKeys.forEach((k) => {
          const idxNum = Number(k);
          if (!Number.isInteger(idxNum) || idxNum < 0 || idxNum >= msg.swipes.length) return;
          if (typeof msg.swipes[idxNum] !== 'string') return;
          const det = (swMap && swMap[k]) || (idxNum === swIdx ? legacyDet : null);
          const tagStr = buildUndercurrentTagFromDetached(det);
          if (!tagStr) return;
          const nextSw = insertRestoredTagByAnchor(msg.swipes[idxNum], det, tagStr);
          if (nextSw !== msg.swipes[idxNum]) {
            msg.swipes[idxNum] = nextSw;
            restored = true;
          }
        });
      }

      // 2) 还原当前展示正文 msg.mes
      if (typeof msg.mes === 'string') {
        const activeDet = (swMap && swMap[String(swIdx)]) || legacyDet || (swMap ? Object.values(swMap).find((x) => x && x.body) : null);
        const tagStr = buildUndercurrentTagFromDetached(activeDet);
        if (tagStr) {
          const nextMes = insertRestoredTagByAnchor(msg.mes, activeDet, tagStr);
          if (nextMes !== msg.mes) {
            msg.mes = nextMes;
            restored = true;
          }
        }
      }

      // 3) 清理隐藏区搬家记录，防止 DOM 美化渲染重复折页
      delete msg.extra.mkwUndercurrentSwipes;
      delete msg.extra.mkwUndercurrent;
      return restored;
    } catch {
      return false;
    }
  }

  function restoreDetachedUndercurrentsInChat() {
    try {
      const chatArr = getStChatArray();
      if (!Array.isArray(chatArr) || chatArr.length <= 1) return 0;
      let restoredCount = 0;
      for (let i = 1; i < chatArr.length; i++) {
        if (restoreDetachedUndercurrentOnFloor(i)) restoredCount += 1;
      }
      if (restoredCount > 0) {
        scheduleSaveStChat();
        scheduleBeautifyDom(true, 100);
      }
      return restoredCount;
    } catch {
      return 0;
    }
  }

  function renderDetachedUndercurrentBodyHtml(bodyText) {
    const lines = String(bodyText || '').split(/\r?\n+/).map((x) => x.trim()).filter(Boolean);
    if (lines.length === 0) return '';
    return lines.map((ln) => {
      const safe = escHtml(ln)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>');
      return `<p>${safe}</p>`;
    }).join('');
  }

  function beautifyUndercurrentInDom(fullScan = false) {
    try {
      const topDoc = (typeof getTopWin === 'function' ? getTopWin()?.document : null) || document;
      if (!topDoc || !topDoc.querySelectorAll) return;
      const darkTheme = isUcDarkTheme();
      syncFoldTheme(topDoc);
      const chatArr = getStChatArray();
      const allNodes = topDoc.querySelectorAll('#chat .mes');
      const startIdx = fullScan ? 0 : Math.max(0, allNodes.length - 8);
      for (let idx = startIdx; idx < allNodes.length; idx++) {
        const mesWrap = allNodes[idx];
        const mesEl = mesWrap.querySelector('.mes_text');
        if (!mesEl) continue;

        const sanitizeUcHtml = (rawHtml) => {
          const s = String(rawHtml || '');
          const topWin = (typeof getTopWin === 'function' ? getTopWin() : null) || (typeof window !== 'undefined' ? window : null);
          const purifier = topWin?.DOMPurify || (typeof window !== 'undefined' ? window.DOMPurify : null);
          if (purifier && typeof purifier.sanitize === 'function') {
            return purifier.sanitize(s);
          }
          return escHtml(s);
        };

        // 1) 原生自定义元素 <undercurrent ...>...</undercurrent>
        const rawUcEls = mesEl.querySelectorAll('undercurrent');
        if (rawUcEls.length > 0) {
          rawUcEls.forEach((ucEl) => {
            if (ucEl.closest('.mkw-uc-fold')) return;
            const title = ucEl.getAttribute('title') || '幕间';
            const det = topDoc.createElement('details');
            det.className = darkTheme ? 'mkw-uc-fold is-dark' : 'mkw-uc-fold';
            const sum = topDoc.createElement('summary');
            sum.className = 'mkw-uc-fold-sum';
            sum.innerHTML = buildUcFoldSummaryInnerHtml(title);
            const body = topDoc.createElement('div');
            body.className = 'mkw-uc-fold-body';
            const bodyInner = topDoc.createElement('div');
            bodyInner.className = 'mkw-uc-fold-body-inner';
            bodyInner.innerHTML = sanitizeUcHtml(ucEl.innerHTML);
            body.appendChild(bodyInner);
            det.appendChild(sum);
            det.appendChild(body);
            ucEl.replaceWith(det);
          });
          mesEl.setAttribute('data-mkw-uc-done', '1');
          continue;
        }

        const normPure = (s) => String(s || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
        // 通用前后粘连段落精准劈分（零预设硬编码：仅比对 DOM 节点文本与原文 <undercurrent> body）
        const pullGluedTailIntoFold = (detEl, parsedObj) => {
          if (!detEl || !parsedObj || !parsedObj.body) return;
          const bodyInnerEl = detEl.querySelector('.mkw-uc-fold-body-inner');
          if (!bodyInnerEl) return;
          const paras = parsedObj.body.split(/\n+/).map((x) => normPure(x)).filter((x) => x.length >= 6);
          if (paras.length === 0) return;
          const tailPure = paras[paras.length - 1];
          const innerPure = normPure(bodyInnerEl.textContent || '');
          if (innerPure.indexOf(tailPure) >= 0) return; // 尾段已在框内
          const nextEl = detEl.nextElementSibling;
          if (!nextEl || nextEl.tagName === 'DETAILS' || nextEl.classList?.contains('mkw-uc-fold')) return;
          const nextPure = normPure(nextEl.textContent || '');
          if (!nextPure) return;
          // 情况1：整段都在暗流 body 里（如流式二次渲染漏吸）
          if (nextPure.length >= 6 && normPure(parsedObj.body).indexOf(nextPure) >= 0) {
            bodyInnerEl.appendChild(nextEl);
            return;
          }
          // 情况2：Markdown 单换行导致暗流尾段与后续任意内容粘在同一个 <p> 内（以 <br> 或文本边界隔开）
          if (nextPure.startsWith(tailPure) && nextPure.length > tailPure.length) {
            const kids = Array.from(nextEl.childNodes);
            const movedNodes = [];
            let accPure = '';
            let splitDone = false;
            for (let ci = 0; ci < kids.length; ci++) {
              const nd = kids[ci];
              const ndPure = normPure(nd.textContent || '');
              if (nd.nodeType === 1 && nd.tagName === 'BR') {
                if (accPure.length >= tailPure.length) {
                  nd.remove();
                  splitDone = true;
                  break;
                }
                movedNodes.push(nd);
                continue;
              }
              if (accPure.length + ndPure.length <= tailPure.length) {
                accPure += ndPure;
                movedNodes.push(nd);
                if (accPure === tailPure) {
                  const afterBr = kids[ci + 1];
                  if (afterBr && afterBr.nodeType === 1 && afterBr.tagName === 'BR') afterBr.remove();
                  splitDone = true;
                  break;
                }
              } else if (nd.nodeType === 3) {
                // 纯文本节点内按字符边界精准切分
                const rawTxt = nd.nodeValue || '';
                let need = tailPure.length - accPure.length;
                let cutPos = 0;
                while (cutPos < rawTxt.length && need > 0) {
                  if (/[\u4e00-\u9fa5a-zA-Z0-9]/.test(rawTxt[cutPos])) need -= 1;
                  cutPos += 1;
                }
                while (cutPos < rawTxt.length && /[。！？!?…》】」”"\s]/.test(rawTxt[cutPos])) cutPos += 1;
                const headTxt = rawTxt.slice(0, cutPos).trimEnd();
                const restTxt = rawTxt.slice(cutPos).replace(/^[\r\n]+/, '');
                if (headTxt) {
                  movedNodes.push(topDoc.createTextNode(headTxt));
                  nd.nodeValue = restTxt;
                  splitDone = true;
                }
                break;
              } else {
                break;
              }
            }
            if (splitDone && movedNodes.length > 0) {
              const wrapP = topDoc.createElement('p');
              movedNodes.forEach((mn) => wrapP.appendChild(mn));
              bodyInnerEl.appendChild(wrapP);
              while (nextEl.firstChild && ((nextEl.firstChild.nodeType === 1 && nextEl.firstChild.tagName === 'BR') || (nextEl.firstChild.nodeType === 3 && !nextEl.firstChild.nodeValue.trim()))) {
                nextEl.firstChild.remove();
              }
              if (!nextEl.textContent.trim() && !nextEl.querySelector('*')) nextEl.remove();
            }
          }
        };

        const mesIdRaw0 = mesWrap.getAttribute('mesid');
        const mesId0 = mesIdRaw0 !== null && mesIdRaw0 !== '' ? Number(mesIdRaw0) : -1;
        const chatMsg0 = (Number.isInteger(mesId0) && mesId0 >= 0 && chatArr[mesId0]) ? chatArr[mesId0] : null;
        const rawMes0 = chatMsg0 ? String(chatMsg0.mes || '') : '';
        const parsed0 = (rawMes0 && rawMes0.toLowerCase().indexOf('<undercurrent') >= 0) ? parseUndercurrentTag(rawMes0) : null;
        const detached0 = chatMsg0 ? getDetachedUndercurrent(chatMsg0) : null;
        const curSwIdx0 = Number.isInteger(chatMsg0?.swipe_id) ? chatMsg0.swipe_id : 0;

        const existingFolds = mesEl.querySelectorAll('details.mkw-uc-fold');
        if (existingFolds.length > 0) {
          let removedStaleDetached = false;
          existingFolds.forEach((f) => {
            if (f.getAttribute('data-mkw-uc-detached') === '1') {
              const prevSw = f.getAttribute('data-mkw-uc-swipe');
              if (!detached0 || prevSw !== String(curSwIdx0)) {
                f.remove();
                removedStaleDetached = true;
                return;
              }
            } else if (detached0 && !parsed0) {
              // 刚完成脱敏收纳的当前楼层：给已存在的折叠卡补标 detached + swipeId，便于后续 Swipe 切换同步
              f.setAttribute('data-mkw-uc-detached', '1');
              f.setAttribute('data-mkw-uc-swipe', String(curSwIdx0));
            }
            upgradeLegacyFoldEl(f, topDoc, darkTheme);
            const effForGlue = (parsed0 && parsed0.closed && parsed0.body) ? parsed0 : (detached0 ? detachedToParsedTag(detached0) : null);
            if (effForGlue && effForGlue.closed) pullGluedTailIntoFold(f, effForGlue);
          });
          if (!removedStaleDetached || mesEl.querySelectorAll('details.mkw-uc-fold').length > 0) {
            continue;
          }
        }

        // 2) 转义后的 &lt;undercurrent ...&gt;...&lt;/undercurrent&gt;（安全 DOM 节点/Range 替换，绝不覆写 mesEl.innerHTML）
        const html = String(mesEl.innerHTML || '');
        if (html.toLowerCase().indexOf('&lt;undercurrent') >= 0) {
          const escMatchRe = /&lt;undercurrent\b((?:(?!&gt;).)*)&gt;([\s\S]*?)&lt;\/undercurrent&gt;/gi;
          let replacedEscDom = false;
          if (typeof topDoc.createTreeWalker === 'function' && typeof topDoc.createRange === 'function') {
            const textNodes = [];
            const twalk = topDoc.createTreeWalker(mesEl, 4 /* NodeFilter.SHOW_TEXT */);
            let tn;
            while ((tn = twalk.nextNode()) !== null) {
              if (tn.parentElement && tn.parentElement.closest && tn.parentElement.closest('.mkw-uc-fold')) continue;
              textNodes.push(tn);
            }
            const rawTextRe = /<undercurrent\b([^>]*)>([\s\S]*?)<\/undercurrent\s*>/gi;
            for (const node of textNodes) {
              const nv = String(node.nodeValue || '');
              if (nv.toLowerCase().indexOf('<undercurrent') < 0) continue;
              rawTextRe.lastIndex = 0;
              const matches = [];
              let mm;
              while ((mm = rawTextRe.exec(nv)) !== null) {
                matches.push({ start: mm.index, end: mm.index + mm[0].length, attrs: mm[1], inner: mm[2] });
              }
              if (matches.length === 0) continue;
              for (let mi = matches.length - 1; mi >= 0; mi--) {
                const info = matches[mi];
                const attrsDec = decodeUcEscapedAttrs(info.attrs || '');
                const tm = attrsDec.match(/title\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i);
                const title = (tm && (tm[1] || tm[2] || tm[3])) || '幕间';
                const det = topDoc.createElement('details');
                det.className = darkTheme ? 'mkw-uc-fold is-dark' : 'mkw-uc-fold';
                const sum = topDoc.createElement('summary');
                sum.className = 'mkw-uc-fold-sum';
                sum.innerHTML = buildUcFoldSummaryInnerHtml(title);
                const body = topDoc.createElement('div');
                body.className = 'mkw-uc-fold-body';
                const bodyInner = topDoc.createElement('div');
                bodyInner.className = 'mkw-uc-fold-body-inner';
                bodyInner.innerHTML = sanitizeUcHtml(info.inner);
                body.appendChild(bodyInner);
                det.appendChild(sum);
                det.appendChild(body);
                const rng = topDoc.createRange();
                rng.setStart(node, info.start);
                rng.setEnd(node, info.end);
                rng.deleteContents();
                rng.insertNode(det);
                replacedEscDom = true;
              }
            }
          }
          if (replacedEscDom) {
            mesEl.setAttribute('data-mkw-uc-done', '1');
            continue;
          }
          // 安全兜底：若跨多个文本节点未命中单节点 Range，仍使用 ((?:(?!&gt;).)*) 且净化 inner
          escMatchRe.lastIndex = 0;
          const fallbackMatch = escMatchRe.exec(html);
          if (fallbackMatch) {
            const tm = decodeUcEscapedAttrs(fallbackMatch[1] || '').match(/title\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i);
            const title = (tm && (tm[1] || tm[2] || tm[3])) || '幕间';
            const det = topDoc.createElement('details');
            det.className = darkTheme ? 'mkw-uc-fold is-dark' : 'mkw-uc-fold';
            const sum = topDoc.createElement('summary');
            sum.className = 'mkw-uc-fold-sum';
            sum.innerHTML = buildUcFoldSummaryInnerHtml(title);
            const body = topDoc.createElement('div');
            body.className = 'mkw-uc-fold-body';
            const bodyInner = topDoc.createElement('div');
            bodyInner.className = 'mkw-uc-fold-body-inner';
            bodyInner.innerHTML = sanitizeUcHtml(fallbackMatch[2]);
            body.appendChild(bodyInner);
            det.appendChild(sum);
            det.appendChild(body);
            // 安全移除原转义节点而不覆写其余兄弟元素
            if (typeof topDoc.createTreeWalker === 'function') {
              const allTn = [];
              const tw2 = topDoc.createTreeWalker(mesEl, 4);
              let n2;
              let startNode = null;
              let endNode = null;
              let startOff = 0;
              let endOff = 0;
              while ((n2 = tw2.nextNode()) !== null) {
                allTn.push(n2);
                const val = String(n2.nodeValue || '');
                const lowVal = val.toLowerCase();
                if (!startNode && lowVal.indexOf('<undercurrent') >= 0) {
                  startNode = n2;
                  startOff = lowVal.indexOf('<undercurrent');
                }
                if (startNode && !endNode && lowVal.indexOf('</undercurrent') >= 0) {
                  const closePos = lowVal.indexOf('>', lowVal.indexOf('</undercurrent'));
                  if (closePos >= 0) {
                    endNode = n2;
                    endOff = closePos + 1;
                    break;
                  }
                }
              }
              if (startNode && endNode && typeof topDoc.createRange === 'function') {
                const r2 = topDoc.createRange();
                r2.setStart(startNode, startOff);
                r2.setEnd(endNode, endOff);
                r2.deleteContents();
                r2.insertNode(det);
                mesEl.setAttribute('data-mkw-uc-done', '1');
                continue;
              }
            }
          }
        }

        // 3 & 4) v2.5.47 统一原位折叠与脱敏回挂：
        // 优先用 rawMes 里的 <undercurrent> 或 msg.extra 里脱敏后的 detached0 作为比对源，先检查页面 DOM 里是否已存在散落段落：
        // 若存在，直接原位收进折叠卡（杜绝“正文散一份 + 底部挂一份”双份重复，且严格保留在状态栏之前原位）；
        // 若不存在（如刷新页面/切对话/Swipe后由纯净 mes 渲染），再从 detached0 新建折叠卡并精准插在底部状态栏/小组件之前。
        const parsed = (parsed0 && parsed0.closed && parsed0.body)
          ? parsed0
          : (detached0 ? detachedToParsedTag(detached0) : null);
        if (!parsed || !parsed.closed || !parsed.body) continue;

        const bodyPure = normPure(parsed.body);
        const bodyParas = parsed.body.split(/\n+/).map((x) => normPure(x)).filter((x) => x.length >= 6);
        if (!bodyPure || bodyPure.length < 6) continue;

        const LEAF_TAGS = new Set(['P', 'BLOCKQUOTE', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR']);
        const BLOCK_SELECTOR = 'p, div, section, article, blockquote, details, ul, ol';
        const collectLeafBlocks = (root, acc) => {
          const kids = Array.from(root.children || []);
          for (const el of kids) {
            if (!el || el.nodeType !== 1) continue;
            const tag = el.tagName;
            const clsAndId = `${String(el.className || '')} ${String(el.id || '')}`;
            if (tag === 'DETAILS' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'PRE' || el.classList?.contains('mes_reasoning') || el.classList?.contains('mkw-uc-fold') || el.hasAttribute?.('data-mkw-widget') || /\b(?:status[-_]?bar|stat[-_]?bar|hud|dashboard)\b/i.test(clsAndId)) {
              continue;
            }
            if (LEAF_TAGS.has(tag)) {
              acc.push(el);
            } else if ((tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') && !el.querySelector(BLOCK_SELECTOR)) {
              acc.push(el);
            } else {
              collectLeafBlocks(el, acc);
            }
          }
        };

        const leafBlocks = [];
        collectLeafBlocks(mesEl, leafBlocks);
        const matchedFlags = leafBlocks.map((el) => {
          const pPure = normPure(el.textContent || '');
          if (!pPure || pPure.length < 4) return false;
          if (pPure.length >= 6 && bodyPure.indexOf(pPure) >= 0) return true;
          if (pPure.length >= 18) {
            const head = pPure.slice(0, 10);
            const tail = pPure.slice(-10);
            if (bodyPure.indexOf(head) >= 0 && bodyPure.indexOf(tail) >= 0) return true;
          }
          if (bodyParas.some((bp) => bp.length >= 10 && pPure.indexOf(bp) >= 0 && pPure.length <= bp.length * 1.35)) {
            return true;
          }
          return false;
        });

        // 连续区间补全：同一父节点下，若首尾命中之间夹着 1 个极短/格式段（如短对话或分割线），一并收入防断裂
        const matchedIdx = [];
        for (let i = 0; i < matchedFlags.length; i++) {
          if (matchedFlags[i]) matchedIdx.push(i);
        }
        if (matchedIdx.length > 0) {
          const lastHitIdx = matchedIdx[matchedIdx.length - 1];
          const targetParent = leafBlocks[lastHitIdx].parentNode;
          const sameParentHits = matchedIdx.filter((i) => leafBlocks[i].parentNode === targetParent);
          const firstIdx = sameParentHits[0];
          const finalSet = new Set(sameParentHits);
          for (let k = 0; k < sameParentHits.length - 1; k++) {
            const a = sameParentHits[k];
            const b = sameParentHits[k + 1];
            if (b - a === 2 && leafBlocks[a + 1].parentNode === targetParent) {
              const midPure = normPure(leafBlocks[a + 1].textContent || '');
              if (!midPure || midPure.length <= 24 || bodyPure.indexOf(midPure.slice(0, 8)) >= 0) {
                finalSet.add(a + 1);
              }
            }
          }
          const matchedNodes = Array.from(finalSet).sort((a, b) => a - b).map((i) => leafBlocks[i]);
          if (matchedNodes.length > 0 && targetParent) {
            const det = topDoc.createElement('details');
            det.className = darkTheme ? 'mkw-uc-fold is-dark' : 'mkw-uc-fold';
            if (detached0) {
              det.setAttribute('data-mkw-uc-detached', '1');
              det.setAttribute('data-mkw-uc-swipe', String(detached0.swipeId));
            }
            const sum = topDoc.createElement('summary');
            sum.className = 'mkw-uc-fold-sum';
            sum.innerHTML = buildUcFoldSummaryInnerHtml(parsed.title);
            const bodyDiv = topDoc.createElement('div');
            bodyDiv.className = 'mkw-uc-fold-body';
            const bodyInner = topDoc.createElement('div');
            bodyInner.className = 'mkw-uc-fold-body-inner';
            const anchor = matchedNodes[0];
            targetParent.insertBefore(det, anchor);
            matchedNodes.forEach((n) => bodyInner.appendChild(n));
            bodyDiv.appendChild(bodyInner);
            det.appendChild(sum);
            det.appendChild(bodyDiv);
            pullGluedTailIntoFold(det, parsed);
            mesEl.setAttribute('data-mkw-uc-done', '1');
          }
        } else if (detached0 && detached0.body) {
          // v2.5.48 100% 通用精准归位：
          // 优先 1：按搬家时记录的前一段正文纯字指纹 prevAnchorPure 精确插在原段落正下方（无视任何懒加载状态栏/仪表盘/自定义卡片）；
          // 兜底 2：无指纹旧楼往回扫尾部非正文组件（含 <pre> 懒加载占位块，并自动跳过组件间的空行/空白 <p>），插在第一个状态栏最前面。
          const det = topDoc.createElement('details');
          det.className = darkTheme ? 'mkw-uc-fold is-dark' : 'mkw-uc-fold';
          det.setAttribute('data-mkw-uc-detached', '1');
          det.setAttribute('data-mkw-uc-swipe', String(detached0.swipeId));
          const sum = topDoc.createElement('summary');
          sum.className = 'mkw-uc-fold-sum';
          sum.innerHTML = buildUcFoldSummaryInnerHtml(detached0.title || '幕间');
          const bodyDiv = topDoc.createElement('div');
          bodyDiv.className = 'mkw-uc-fold-body';
          const bodyInner = topDoc.createElement('div');
          bodyInner.className = 'mkw-uc-fold-body-inner';
          bodyInner.innerHTML = renderDetachedUndercurrentBodyHtml(detached0.body);
          bodyDiv.appendChild(bodyInner);
          det.appendChild(sum);
          det.appendChild(bodyDiv);

          let insertedByAnchor = false;
          const prevFp = String(detached0.prevAnchorPure || '').trim();
          if (prevFp.length >= 4 && leafBlocks.length > 0) {
            // 优先 endsWith 精准尾锚匹配
            for (let li = leafBlocks.length - 1; li >= 0; li--) {
              const cand = leafBlocks[li];
              const cPure = normPure(cand.textContent || '');
              if (cPure && cPure.endsWith(prevFp) && cand.parentNode) {
                cand.parentNode.insertBefore(det, cand.nextSibling);
                insertedByAnchor = true;
                break;
              }
            }
            // 子串兜底要求更高最小长度（>=10），防止短词误命中
            if (!insertedByAnchor && prevFp.length >= 10) {
              for (let li = leafBlocks.length - 1; li >= 0; li--) {
                const cand = leafBlocks[li];
                const cPure = normPure(cand.textContent || '');
                if (cPure && cPure.indexOf(prevFp) >= 0 && cand.parentNode) {
                  cand.parentNode.insertBefore(det, cand.nextSibling);
                  insertedByAnchor = true;
                  break;
                }
              }
            }
          }

          if (!insertedByAnchor) {
            const isTrailingWidgetNode = (el) => {
              if (!el || el.nodeType !== 1) return false;
              const tag = el.tagName;
              if (tag === 'PRE' || tag === 'IFRAME' || tag === 'DETAILS' || tag === 'TABLE' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'HR') return true;
              if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'ASIDE') {
                if (el.getAttribute('style') || el.className) return true;
                if (el.querySelector('pre, iframe, table, button, details, summary, [style], [class]')) return true;
              }
              if (tag === 'P' && !String(el.textContent || '').replace(/\u00a0/g, '').trim() && el.querySelector('pre, iframe, img, svg, button')) return true;
              return false;
            };
            const isSpacerNode = (el) => {
              if (!el || el.nodeType !== 1) return false;
              if (el.querySelector('pre, iframe, table, button, details, img, svg')) return false;
              return !String(el.textContent || '').replace(/\u00a0/g, '').trim();
            };
            const kids = Array.from(mesEl.children || []);
            let widgetAnchor = null;
            for (let wi = kids.length - 1; wi >= 0; wi--) {
              if (isTrailingWidgetNode(kids[wi])) {
                widgetAnchor = kids[wi];
              } else if (isSpacerNode(kids[wi])) {
                continue;
              } else {
                break;
              }
            }
            if (widgetAnchor) mesEl.insertBefore(det, widgetAnchor);
            else mesEl.appendChild(det);
          }
          mesEl.setAttribute('data-mkw-uc-done', '1');
        }
      }
    } catch {}
  }

  // ==================== 酒馆全链路事件处理器 ====================
  function shouldSkipDuplicateEvent(evKey, ttlMs = 250) {
    const now = safeNow();
    const prev = lastEventGuard.get(evKey) || 0;
    if (now - prev < ttlMs) return true;
    lastEventGuard.set(evKey, now);
    return false;
  }
  const UC_INJ_BLOCK_RE_GLOBAL = /<!--\s*MKW_UC_BLOCK_START\s*-->[\s\S]*?<!--\s*MKW_UC_BLOCK_END\s*-->/g;

  function getUcMsgText(item) {
    if (!item) return '';
    if (typeof item.content === 'string') return item.content;
    if (Array.isArray(item.content)) {
      return item.content.map((p) => (p && p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('');
    }
    return '';
  }

  function isStandaloneUcBlockItem(item, anyRole = false) {
    if (!item || typeof item.content !== 'string') return false;
    if (!anyRole && item.role !== 'system') return false;
    const trimmed = item.content.trim();
    if (trimmed.startsWith(UC_INJ_START) && trimmed.endsWith(UC_INJ_END)) {
      const rest = trimmed.replace(UC_INJ_BLOCK_RE_GLOBAL, '').trim();
      return rest.length === 0;
    }
    if (item.role !== 'system') return false;
    return trimmed.startsWith('【暗流双视角导播')
      || trimmed.startsWith('【幕后已发生暗流事实底表')
      || trimmed.startsWith('【暗流正史回执索引')
      || trimmed.startsWith('【🌍 幕后世界履历');
  }

  function hasEmbeddedUcBlockItem(item, anyRole = false) {
    if (!item) return false;
    if (!anyRole && item.role !== 'system') return false;
    const txt = getUcMsgText(item);
    return txt.indexOf(UC_INJ_START) >= 0 && txt.indexOf(UC_INJ_END) >= 0;
  }

  function removeUcBlocksInRange(arr, startIdx, endIdx, anyRole = true) {
    if (!Array.isArray(arr) || arr.length === 0) return false;
    let removed = false;
    const lo = Math.max(0, startIdx);
    const hi = Math.min(arr.length - 1, endIdx);
    for (let i = hi; i >= lo; i--) {
      const it = arr[i];
      if (!it) continue;
      if (isStandaloneUcBlockItem(it, anyRole)) {
        arr.splice(i, 1);
        removed = true;
      } else if (hasEmbeddedUcBlockItem(it, anyRole)) {
        if (typeof it.content === 'string') {
          it.content = it.content.replace(UC_INJ_BLOCK_RE_GLOBAL, '').replace(/\n{3,}/g, '\n\n').trim();
          if (!it.content) arr.splice(i, 1);
          removed = true;
        } else if (Array.isArray(it.content)) {
          it.content.forEach((p) => {
            if (p && p.type === 'text' && typeof p.text === 'string' && p.text.indexOf(UC_INJ_START) >= 0) {
              p.text = p.text.replace(UC_INJ_BLOCK_RE_GLOBAL, '').replace(/\n{3,}/g, '\n\n').trim();
              removed = true;
            }
          });
        }
      }
    }
    return removed;
  }

  function findTransportBoundary(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return null;
    const beginPatterns = [
      /\[\[([A-Z0-9_]+?)_BEGIN([^\]]*)\]\]/,
      /<<<([A-Z0-9_]+?)_BEGIN([^>]*)>>>/,
    ];
    for (let i = 0; i < messages.length; i++) {
      const txt = getUcMsgText(messages[i]);
      if (!txt) continue;
      for (const re of beginPatterns) {
        const m = re.exec(txt);
        if (!m) continue;
        const openDelim = m[0].startsWith('[[') ? '[[' : '<<<';
        const closeDelim = openDelim === '[[' ? ']]' : '>>>';
        const endToken = `${openDelim}${m[1]}_END${m[2]}${closeDelim}`;
        for (let j = i; j < messages.length; j++) {
          if (getUcMsgText(messages[j]).indexOf(endToken) >= 0) {
            return { beginIdx: i, endIdx: j, beginToken: m[0], endToken };
          }
        }
      }
    }
    return null;
  }

  function isTrailingProtectedBlock(item) {
    if (!item) return false;
    if (item.role === 'assistant') return true;
    const txt = getUcMsgText(item).trim();
    if (!txt) return false;
    if (item.role === 'system') {
      if (txt.length <= 1200 && (
        /"role"\s*:\s*"assistant"/i.test(txt)
        || /<think_rules\b/i.test(txt)
        || /begin_of_Subtext_think/i.test(txt)
        || /^\{\s*"role"\s*:\s*"assistant"/i.test(txt)
        || (txt.length <= 260 && /^<(?:wave_plan|thinking|thought)\b/i.test(txt))
      )) {
        return true;
      }
      return false;
    }
    if (item.role === 'user') {
      if (txt.indexOf('wave_context_reference') >= 0) return true;
      if (txt.length <= 180 && /(?:请读取|工具说明|按.*交付约定|继续|按上述格式)/.test(txt)) return true;
    }
    return false;
  }

  function findSafeInsertIndex(messages, minIndex = 0) {
    if (!Array.isArray(messages)) return 0;
    const floor = Math.max(0, Math.min(minIndex, messages.length));
    let idx = messages.length;
    while (idx > floor && isTrailingProtectedBlock(messages[idx - 1])) {
      idx--;
    }
    return Math.max(floor, idx);
  }

  function insertUcMessageSafely(messages, promptText, minIndex = 0) {
    if (!Array.isArray(messages) || !promptText) return false;
    const hasOnlyHeadSystem = minIndex === 0
      && messages.length >= 2
      && messages[0]?.role === 'system'
      && typeof messages[0]?.content === 'string'
      && !messages.slice(1).some((m) => m && m.role === 'system');
    if (hasOnlyHeadSystem) {
      messages[0].content = `${messages[0].content.trimEnd()}\n\n${promptText}`;
      return true;
    }
    const insertAt = findSafeInsertIndex(messages, minIndex);
    messages.splice(insertAt, 0, { role: 'system', content: promptText });
    return true;
  }

  function stripUcBlockFromTools(tools) {
    if (!Array.isArray(tools) || tools.length === 0) return false;
    let changed = false;
    for (const tool of tools) {
      const fn = tool && tool.function;
      if (!fn || typeof fn.description !== 'string') continue;
      const desc = fn.description;
      if (desc.indexOf(UC_INJ_START) < 0 || desc.indexOf(UC_INJ_END) < 0) continue;
      let handled = false;
      const arrStart = desc.indexOf('[');
      if (arrStart >= 0) {
        try {
          const parsed = JSON.parse(desc.slice(arrStart));
          if (Array.isArray(parsed)) {
            if (removeUcBlocksInRange(parsed, 0, parsed.length - 1, true)) {
              fn.description = desc.slice(0, arrStart) + JSON.stringify(parsed);
              changed = true;
              handled = true;
            }
          }
        } catch {}
      }
      if (!handled) {
        const cleaned = desc.replace(UC_INJ_BLOCK_RE_GLOBAL, '').replace(/\n{3,}/g, '\n\n').trim();
        if (cleaned !== desc) {
          fn.description = cleaned;
          changed = true;
        }
      }
    }
    return changed;
  }

  function handlePromptReady(payload) {
    try {
      const c = getConfig();
      const chatArr = Array.isArray(payload?.chat)
        ? payload.chat
        : (Array.isArray(payload?.messages) ? payload.messages : (Array.isArray(payload) ? payload : null));
      if (!chatArr) return;

      const UC_INJ_BLOCK_RE = UC_INJ_BLOCK_RE_GLOBAL;
      const isStandaloneUcPromptItem = (item) => isStandaloneUcBlockItem(item, Boolean(c.presetCompatMode));
      const hasEmbeddedUcPromptBlock = (item) => hasEmbeddedUcBlockItem(item, Boolean(c.presetCompatMode));
      const hasLegacyMergedUcHeader = (item) => {
        if (!item || item.role !== 'system' || typeof item.content !== 'string') return false;
        return item.content.indexOf('【暗流双视角导播') >= 0
          || item.content.indexOf('【幕后已发生暗流事实底表') >= 0
          || item.content.indexOf('【暗流正史回执索引') >= 0
          || item.content.indexOf('【🌍 幕后世界履历') >= 0;
      };

      const UC_TAIL_START = '<!-- MKW_UC_TAIL_ANCHOR_START -->';
      const UC_TAIL_END = '<!-- MKW_UC_TAIL_ANCHOR_END -->';

      // 0) 总开关关闭时：彻底清理任何残留的工坊导播块与尾锚块，并立即退出（零剥离、零注入、零兼容改写、零尾锚）
      if (!c.enabled) {
        for (let ci = chatArr.length - 1; ci >= 0; ci--) {
          const it = chatArr[ci];
          if (!it) continue;
          const txt = getUcMsgText(it);
          if ((it.role === 'system' && txt.indexOf(UC_TAIL_START) >= 0 && txt.indexOf(UC_TAIL_END) >= 0) || isStandaloneUcBlockItem(it, true)) {
            chatArr.splice(ci, 1);
          } else if (hasEmbeddedUcBlockItem(it, true) && typeof it.content === 'string') {
            it.content = it.content.replace(UC_INJ_BLOCK_RE, '').replace(/\n{3,}/g, '\n\n').trim();
            if (!it.content) chatArr.splice(ci, 1);
          }
        }
        return;
      }

      // 1) 历史暗流物理剥离 + 全量回执剥离（仅修改发往 API 的内存副本，绝不触碰酒馆磁盘记录）
      //    v2.6.4: 严格跳过所有 system 消息，彻底杜绝预设合并同层 system 时误剥离导播示例标签导致截断腰斩
      for (let i = 0; i < chatArr.length; i++) {
        const item = chatArr[i];
        if (!item || typeof item.content !== 'string') continue;
        if (item.role === 'system') continue;
        if (c.physicalStrip) {
          const low = item.content.toLowerCase();
          if (low.indexOf('<undercurrent') >= 0 || low.indexOf('&lt;undercurrent') >= 0) {
            item.content = stripUndercurrentTags(item.content);
          }
        }
        const up = item.content.toUpperCase();
        if (up.indexOf('MKW_UC_DONE') >= 0) {
          item.content = stripDoneReceipt(item.content);
        }
        if (up.indexOf('MKW_UC_DEFER') >= 0) {
          item.content = stripDeferReceipt(item.content);
        }
        if (up.indexOf('MKW_UC_CLOSE') >= 0) {
          item.content = stripCloseReceipts(item.content);
        }
        if (up.indexOf('MKW_UC_REVEAL') >= 0) {
          item.content = stripRevealReceipts(item.content);
        }
      }

      // 2) 结合本轮最新用户输入与近3楼正文实时绿灯触发，并原地刷新或补注暗流导播/内置世界书
      if (c.enabled) {
        const st = getScopeState();
        const recentForScan = chatArr
          .filter((m) => m && m.role !== 'system' && typeof m.content === 'string')
          .slice(-3)
          .map((m) => m.content)
          .join('\n');
        const promptText = buildDirectorInjectionPrompt(st, c, recentForScan);
        if (c.presetCompatMode) {
          const boundaryBefore = findTransportBoundary(chatArr);
          if (boundaryBefore) {
            removeUcBlocksInRange(chatArr, 0, boundaryBefore.endIdx, true);
            const boundaryAfter = findTransportBoundary(chatArr);
            const minAfterEnd = boundaryAfter ? (boundaryAfter.endIdx + 1) : 0;
            if (promptText) {
              let existingAfterIdx = -1;
              for (let ai = minAfterEnd; ai < chatArr.length; ai++) {
                if (isStandaloneUcBlockItem(chatArr[ai], true) || hasEmbeddedUcBlockItem(chatArr[ai], true)) {
                  existingAfterIdx = ai;
                  break;
                }
              }
              if (existingAfterIdx >= 0) {
                if (isStandaloneUcBlockItem(chatArr[existingAfterIdx], true)) {
                  chatArr[existingAfterIdx].content = promptText;
                } else if (typeof chatArr[existingAfterIdx].content === 'string') {
                  let replacedOnce = false;
                  chatArr[existingAfterIdx].content = chatArr[existingAfterIdx].content.replace(UC_INJ_BLOCK_RE, () => {
                    if (replacedOnce) return '';
                    replacedOnce = true;
                    return promptText;
                  });
                }
              } else {
                insertUcMessageSafely(chatArr, promptText, minAfterEnd);
              }
            } else {
              removeUcBlocksInRange(chatArr, minAfterEnd, chatArr.length - 1, true);
            }
          } else {
            const standaloneIdx = chatArr.findIndex(isStandaloneUcPromptItem);
            const embeddedIdx = standaloneIdx >= 0 ? -1 : chatArr.findIndex(hasEmbeddedUcPromptBlock);
            if (promptText) {
              if (standaloneIdx >= 0) {
                chatArr[standaloneIdx].content = promptText;
              } else if (embeddedIdx >= 0 && typeof chatArr[embeddedIdx].content === 'string') {
                let replacedOnce = false;
                chatArr[embeddedIdx].content = chatArr[embeddedIdx].content.replace(UC_INJ_BLOCK_RE, () => {
                  if (replacedOnce) return '';
                  replacedOnce = true;
                  return promptText;
                });
              } else if (!chatArr.some(hasLegacyMergedUcHeader)) {
                insertUcMessageSafely(chatArr, promptText, 0);
              }
            } else {
              removeUcBlocksInRange(chatArr, 0, chatArr.length - 1, true);
            }
          }
        } else {
          const standaloneIdx = chatArr.findIndex(isStandaloneUcPromptItem);
          const embeddedIdx = standaloneIdx >= 0 ? -1 : chatArr.findIndex(hasEmbeddedUcPromptBlock);
          if (promptText) {
            if (standaloneIdx >= 0) {
              chatArr[standaloneIdx].content = promptText;
            } else if (embeddedIdx >= 0) {
              let replacedOnce = false;
              chatArr[embeddedIdx].content = chatArr[embeddedIdx].content.replace(UC_INJ_BLOCK_RE, () => {
                if (replacedOnce) return '';
                replacedOnce = true;
                return promptText;
              });
            } else if (!chatArr.some(hasLegacyMergedUcHeader)) {
              chatArr.push({ role: 'system', content: promptText });
            }
          } else if (standaloneIdx >= 0) {
            chatArr.splice(standaloneIdx, 1);
          } else if (embeddedIdx >= 0) {
            chatArr[embeddedIdx].content = chatArr[embeddedIdx].content
              .replace(UC_INJ_BLOCK_RE, '')
              .replace(/\n{3,}/g, '\n\n')
              .trim();
          }
        }

        // 3) v2.6.11: 仅当本轮存在待发非交汇导播时，在发往 API 的内存副本中为最近 1-2 个曾剥离暗流的历史楼层
        //    按真实剥离锚点补回 1 行 0 剧透、对等二选一位置示范注释（不改磁盘，非触发轮零留痕）
        const pdCur = st?.pendingDirective;
        if (pdCur && (pdCur.status === 'armed' || pdCur.status === 'injected') && !pdCur.isConvergence) {
          const UC_POS_TRACE = '<!-- [暗流位置示范：本轮若适合演出，请紧接正文末尾在此处输出 <undercurrent>...</undercurrent>；若不宜切镜，则跳过此处并改在文末输出 MKW_UC_DEFER 顺延理由] -->';
          const stChat = getStChatArray();
          const detachedAnchors = [];
          if (Array.isArray(stChat) && stChat.length > 0) {
            for (let fi = stChat.length - 1; fi >= 0 && detachedAnchors.length < 2; fi--) {
              const m = stChat[fi];
              if (!m || m.is_user || m.is_system || typeof m.mes !== 'string') continue;
              const det = getDetachedUndercurrent(m);
              if (det && (det.detachBeforeRaw || det.prevAnchorPure)) {
                detachedAnchors.push(det);
              }
            }
          }
          if (detachedAnchors.length > 0) {
            const insertTraceByAnchor = (text, det) => {
              if (!text || text.indexOf('暗流位置示范：') >= 0) return null;
              const rawKey = String(det.detachBeforeRaw || '').trim();
              if (rawKey.length >= 6) {
                const pos = text.lastIndexOf(rawKey);
                if (pos >= 0) {
                  let cut = pos + rawKey.length;
                  const nl = text.indexOf('\n', cut);
                  if (nl >= 0) cut = nl;
                  return text.slice(0, cut).trimEnd() + '\n\n' + UC_POS_TRACE + '\n\n' + text.slice(cut).replace(/^\s+/, '');
                }
              }
              const pureKey = String(det.prevAnchorPure || '').trim().toLowerCase();
              if (pureKey.length >= 6) {
                const lines = text.split('\n');
                for (let li = lines.length - 1; li >= 0; li--) {
                  const normLine = lines[li].replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
                  if (normLine.length >= pureKey.length && normLine.indexOf(pureKey) >= 0) {
                    const before = lines.slice(0, li + 1).join('\n').trimEnd();
                    const after = lines.slice(li + 1).join('\n').replace(/^\s+/, '');
                    return after ? (before + '\n\n' + UC_POS_TRACE + '\n\n' + after) : (before + '\n\n' + UC_POS_TRACE);
                  }
                }
              }
              return null;
            };
            const usedChatIdx = new Set();
            detachedAnchors.forEach((det) => {
              for (let ci = chatArr.length - 1; ci >= 0; ci--) {
                if (usedChatIdx.has(ci)) continue;
                const item = chatArr[ci];
                if (!item || item.role !== 'assistant' || typeof item.content !== 'string') continue;
                const patched = insertTraceByAnchor(item.content, det);
                if (patched) {
                  item.content = patched;
                  usedChatIdx.add(ci);
                  break;
                }
              }
            });
          }
        }

        // 4) v2.6.13: 可选「输出标签白名单修补」（默认关闭，与底部尾锚完全独立）：
        //    仅在开启开关、存在待发非交汇导播时，于发往 API 的内存副本中扫描预设自身的 role:system 消息，
        //    先于尾锚执行且跳过工坊自有 MKW_UC_ 块，将 "<undercurrent>" 干净放行进闭合标签白名单（不改预设原文、不破坏 TOML/JSON 语法）
        if (c.presetCompatMode && pdCur && (pdCur.status === 'armed' || pdCur.status === 'injected') && !pdCur.isConvergence) {
          const WL_KEYS_RE = /((?:"|')?(?:subsequent_payload_tags|payload_tags|allowed_tags|allowed_closing_tags|closing_tags|output_tags|output_tag_whitelist|tag_whitelist|whitelist_tags|allow_tags|closing_tag_whitelist)(?:"|')?\s*[:=]\s*)\[/gi;
          const WL_TAG_TOKEN_RE = /<[a-zA-Z][\w:-]*\s*\/?>|<!--[\s\S]{1,40}?-->/g;
          const WL_NL_PHRASE_RE = /(?:标签白名单|输出标签|闭合标签|允许输出的标签|允许标签|allowed\s+tags|output\s+tags|tag\s+whitelist|closing\s+tags)/i;
          const WL_NL_PATCH_LINE = '[暗流兼容补充：本轮输出标签白名单临时允许在主线正文末尾（底部附属面板/选项块之前）额外输出一对 <undercurrent ...>...</undercurrent> 闭合标签。]';

          const findMatchingBracket = (text, openIdx) => {
            let depth = 0;
            let quote = '';
            for (let idx = openIdx; idx < text.length; idx++) {
              const ch = text[idx];
              if (quote) {
                if (ch === '\\') { idx++; continue; }
                if (ch === quote) quote = '';
                continue;
              }
              if (ch === '"' || ch === "'") { quote = ch; continue; }
              if (ch === '[') depth++;
              else if (ch === ']') {
                depth--;
                if (depth === 0) return idx;
              }
            }
            return -1;
          };

          const patchStructuredArrayWhitelist = (text) => {
            WL_KEYS_RE.lastIndex = 0;
            let out = '';
            let lastPos = 0;
            let changed = false;
            let m;
            while ((m = WL_KEYS_RE.exec(text)) !== null) {
              const openIdx = m.index + m[0].length - 1;
              const closeIdx = findMatchingBracket(text, openIdx);
              if (closeIdx < 0) continue;
              const inner = text.slice(openIdx + 1, closeIdx);
              // 仅处理看起来确实是标签数组的白名单，且幂等跳过已包含 <undercurrent> 的数组
              if (/<\s*undercurrent\b/i.test(inner)) continue;
              WL_TAG_TOKEN_RE.lastIndex = 0;
              if (!WL_TAG_TOKEN_RE.test(inner)) continue;

              const quote = (inner.indexOf("'") >= 0 && inner.indexOf('"') < 0) ? "'" : '"';
              const entryStr = `${quote}<undercurrent>${quote}`;
              let nextInner = inner;
              const contentMatch = /(["'])<content>\1/i.exec(inner);
              if (contentMatch) {
                const insertAt = contentMatch.index + contentMatch[0].length;
                const after = inner.slice(insertAt);
                const hasLeadingComma = /^\s*,/.test(after);
                if (hasLeadingComma) {
                  const commaMatch = /^(\s*,\s*)/.exec(after);
                  const sep = commaMatch ? commaMatch[1] : ', ';
                  nextInner = inner.slice(0, insertAt) + sep + entryStr + ',' + after.slice(commaMatch ? commaMatch[0].length : 0);
                } else {
                  nextInner = inner.slice(0, insertAt) + ', ' + entryStr + after;
                }
              } else {
                const trimmedEnd = inner.trimEnd();
                const trailingWs = inner.slice(trimmedEnd.length);
                const needsComma = trimmedEnd.length > 0 && !trimmedEnd.endsWith(',');
                const isMultiline = inner.indexOf('\n') >= 0;
                if (isMultiline) {
                  const indentMatch = /\n([ \t]+)["']/.exec(inner);
                  const indent = indentMatch ? indentMatch[1] : '  ';
                  nextInner = `${trimmedEnd}${needsComma ? ',' : ''}\n${indent}${entryStr}${trailingWs || '\n'}`;
                } else {
                  nextInner = `${trimmedEnd}${needsComma ? ', ' : ''}${entryStr}${trailingWs}`;
                }
              }
              out += text.slice(lastPos, openIdx + 1) + nextInner + ']';
              lastPos = closeIdx + 1;
              WL_KEYS_RE.lastIndex = closeIdx + 1;
              changed = true;
            }
            if (!changed) return null;
            return out + text.slice(lastPos);
          };

          for (let wi = 0; wi < chatArr.length; wi++) {
            const item = chatArr[wi];
            if (!item || item.role !== 'system' || typeof item.content !== 'string') continue;
            const raw = item.content;
            if (!raw.trim()) continue;
            if (isStandaloneUcPromptItem(item) || hasEmbeddedUcPromptBlock(item)) continue;
            if (raw.indexOf('MKW_UC_') >= 0 || raw.indexOf('暗流双视角导播') >= 0) continue;

            // 规则 A：结构化数组型白名单（TOML / JSON / YAML 等）
            const patchedArr = patchStructuredArrayWhitelist(raw);
            if (patchedArr !== null) {
              item.content = patchedArr;
              continue;
            }

            // 规则 B：显式自然语言标签白名单（需同时命中明确白名单短语 + 至少 2 个标签样式，且尚未放行）
            if (/<\s*undercurrent\b/i.test(raw) || raw.indexOf(WL_NL_PATCH_LINE) >= 0) continue;
            if (WL_NL_PHRASE_RE.test(raw)) {
              const tagHits = raw.match(WL_TAG_TOKEN_RE);
              if (tagHits && tagHits.length >= 2) {
                item.content = raw.trimEnd() + '\n\n' + WL_NL_PATCH_LINE;
              }
            }
          }
        }

        // 5) 清理旧版残留底部尾锚块（v2.7.8 已移除底部通用尾锚注入，避免重复干扰正文模型判断）
        for (let ti = chatArr.length - 1; ti >= 0; ti--) {
          const it = chatArr[ti];
          if (it && it.role === 'system' && typeof it.content === 'string' && it.content.indexOf(UC_TAIL_START) >= 0 && it.content.indexOf(UC_TAIL_END) >= 0) {
            chatArr.splice(ti, 1);
          }
        }
      }
    } catch (err) {
      console.warn('[幕后工坊·暗流] PromptReady 处理异常:', err);
    }
  }

  function handleSettingsReady(data) {
    try {
      const c = getConfig();
      if (!c.enabled || !c.presetCompatMode) return;
      if (!data || data.dryRun === true) return;
      const genType = String(data.type || '').toLowerCase();
      if (genType === 'quiet' || genType === 'impersonate' || genType === 'continue') return;
      if (!Array.isArray(data.messages)) return;

      const st = getScopeState();
      const recentFromMsgs = data.messages
        .filter((m) => m && m.role !== 'system')
        .slice(-3)
        .map((m) => getUcMsgText(m))
        .filter(Boolean)
        .join('\n');
      const stChat = getStChatArray();
      const recentFromChat = Array.isArray(stChat)
        ? stChat.slice(-4).map((m) => String(m?.mes || '')).filter(Boolean).join('\n')
        : '';
      const promptText = buildDirectorInjectionPrompt(st, c, recentFromMsgs || recentFromChat);
      if (!promptText) return;

      // 无论是否已命中 messages，先清理可能被搬运脚本误吞进 tools 的暗流副本，防重复占 Token
      stripUcBlockFromTools(data.tools);

      const alreadyInMessages = data.messages.some((m) => isStandaloneUcBlockItem(m, true) || hasEmbeddedUcBlockItem(m, true));
      if (alreadyInMessages) return;

      // 原地修改 data.messages（保留 data 引用，不破坏浪潮护盾等 fetch 层的 JSON.stringify(data) 校验）
      insertUcMessageSafely(data.messages, promptText, 0);
    } catch (err) {
      console.warn('[幕后工坊·暗流] SettingsReady 兼容兜底异常:', err);
    }
  }

  function handleGenerationStarted(genType) {
    try {
      if (shouldSkipDuplicateEvent(`gen_start:${String(genType || '')}`, 150)) return;
      if (!getConfig().enabled) {
        clearInjectionChannel();
        return;
      }
      const st = getScopeState();
      reconcileRollback(st);

      // Swipe（重摇）检测：若玩家在刚消费暗流的同一楼层点击重摇，自动回退并重挂该幕导播单（绝不跳幕）
      const isSwipe = String(genType || '').toLowerCase() === 'swipe';
      if (isSwipe && st.lastConsumed && st.lastConsumed.directorSnapshot) {
        const latest = getLatestAiFloorInfo();
        if (latest.floorIndex === st.lastConsumed.floorIndex) {
          const snap = st.lastConsumed.directorSnapshot;
          if (!st.pendingDirective || st.pendingDirective.id !== snap.id) {
            if (st.queue && Array.isArray(st.queue.beats)) {
              const curArmedId = st.pendingDirective?.id;
              if (curArmedId && curArmedId !== snap.id) {
                const nextB = st.queue.beats.find((b) => b.id === curArmedId && b.status === 'injected');
                if (nextB) nextB.status = 'pending';
              }
              const prevB = st.queue.beats.find((b) => b.id === snap.id || (snap.beatIndex && b.beatIndex === snap.beatIndex));
              if (prevB) prevB.status = 'injected';
            }
            if (snap.arcId && Array.isArray(st.ledger?.milestones)) {
              const msIdx = st.ledger.milestones.findIndex((m) => m && m.arcId === snap.arcId);
              if (msIdx >= 0) {
                const [msItem] = st.ledger.milestones.splice(msIdx, 1);
                st.ledger.activeThreads.unshift({
                  ...msItem,
                  status: 'active',
                  stage: '重摇覆写',
                  updatedAt: safeNow(),
                });
              }
            }
            st.pendingDirective = { ...snap, status: 'armed', isSwipeRetry: true };
            saveScopeState(st);
          }
        }
      }
      syncInjectionChannel();
    } catch {}
  }

  function scheduleConsumeCheck(floorArg = -1, delayMs = 220) {
    clearInjectionChannel();
    if (consumeCheckTimer) {
      clearTimeout(consumeCheckTimer);
      consumeCheckTimer = null;
    }
    consumeCheckTimer = setTimeout(() => {
      consumeCheckTimer = null;
      handleMessageReceived(floorArg);
    }, delayMs);
  }

  function handleGenerationStopped() {
    // 手动中止时只清空注入槽，绝不误消费
    clearInjectionChannel();
  }

  function handleGenerationEnded() {
    // 生成彻底结束时合并触发一次 O(1) 最新楼层补检，彻底脱离质检独立更新
    scheduleConsumeCheck(-1, 220);
  }

  function handleMessageReceived(floorArg) {
    try {
      // 立刻清空单轮注入槽（阅后即焚）
      clearInjectionChannel();
      scheduleBeautifyDom(false, 120);

      const c = getConfig();
      if (!c.enabled) return;
      const scopeKey = getScopeKey();
      const st = getScopeState(scopeKey);
      reconcileRollback(st);

      const latest = getLatestAiFloorInfo();
      if (latest.floorIndex <= 0) return; // 跳过第 0 楼开场白
      if (typeof floorArg === 'number' && floorArg >= 0 && floorArg !== latest.floorIndex) return;
      if (st.floorState.lastProcessedSig === latest.sig) return;
      st.floorState.lastProcessedSig = latest.sig;
      st.floorState.lastAiFloor = latest.floorIndex;

      // 0) 整卷结案回执检测（<!-- MKW_UC_CLOSE: id | 结案说明 -->，同时覆盖活线与内置世界书中的待揭晓卷，严格幂等）
      const closeReceipts = parseCloseReceipts(latest.mes);
      if (closeReceipts.length > 0) {
        let closedAny = false;
        for (const cr of closeReceipts) {
          const refLower = cr.ref.toLowerCase();
          const matchedActive = (st.ledger?.activeThreads || []).find((t) =>
            String(t.id || '').toLowerCase() === refLower
            || String(t.title || '').trim().toLowerCase() === refLower
          );
          if (matchedActive) {
            if (Array.isArray(matchedActive.beatsLog)) {
              matchedActive.beatsLog.forEach((b) => {
                if (b && normalizeBeatState(b.beatState, b) === 'pending') b.beatState = 'revealed';
              });
            }
            if (cr.note) matchedActive.summary = `${matchedActive.summary ? `${matchedActive.summary} ` : ''}【已结案：${cr.note}】`;
            if (resolveLedgerThread(matchedActive.id)) {
              closedAny = true;
              appendWorkLog(st, {
                kind: 'auto_close',
                title: `🏁 自动结案：《${matchedActive.title}》`,
                summary: cr.note || `第${latest.floorIndex}楼正文已揭晓并收束本条暗线，已自动移入内置世界书。`,
                floorIndex: latest.floorIndex,
              });
            }
            continue;
          }
          const matchedMs = (st.ledger?.milestones || []).find((m) =>
            String(m.id || '').toLowerCase() === refLower
            || String(m.title || '').trim().toLowerCase() === refLower
          );
          if (matchedMs && getThreadBeatStats(matchedMs).pending > 0) {
            matchedMs.beatsLog.forEach((b) => {
              if (b && normalizeBeatState(b.beatState, b) === 'pending') b.beatState = 'revealed';
            });
            if (cr.note) matchedMs.summary = `${matchedMs.summary ? `${matchedMs.summary} ` : ''}【已结案：${cr.note}】`;
            matchedMs.updatedAt = safeNow();
            closedAny = true;
            appendWorkLog(st, {
              kind: 'auto_close',
              title: `🏁 整卷揭晓：《${matchedMs.title}》`,
              summary: cr.note || `第${latest.floorIndex}楼正文已全部揭晓，本卷已转为纯绿灯世界履历。`,
              floorIndex: latest.floorIndex,
            });
          }
        }
        if (closedAny) {
          saveScopeState(st);
          syncInjectionChannel();
          emitChanged({ reason: 'auto_close', floorIndex: latest.floorIndex });
        }
      }

      // 0b) 单幕揭晓翻牌回执检测（<!-- MKW_UC_REVEAL: id#幕号 | 揭晓说明 -->，支持活线与内置世界书内原地翻牌，严格幂等）
      const revealReceipts = parseRevealReceipts(latest.mes);
      if (revealReceipts.length > 0) {
        let revealedAny = false;
        const allLedgerEntries = [...(st.ledger?.activeThreads || []), ...(st.ledger?.milestones || [])];
        for (const rr of revealReceipts) {
          const refLower = rr.ref.toLowerCase();
          const matched = allLedgerEntries.find((t) =>
            String(t.id || '').toLowerCase() === refLower
            || String(t.title || '').trim().toLowerCase() === refLower
          );
          if (matched && Array.isArray(matched.beatsLog)) {
            const b = matched.beatsLog.find((x) => Number(x.beatIndex) === rr.beatIndex);
            if (b && normalizeBeatState(b.beatState, b) !== 'revealed') {
              b.beatState = 'revealed';
              b.revealedFloor = latest.floorIndex;
              if (rr.note) b.revealNote = rr.note;
              matched.updatedAt = safeNow();
              revealedAny = true;
              appendWorkLog(st, {
                kind: 'auto_reveal',
                title: `👁️ 单幕揭晓：《${matched.title}》第${rr.beatIndex}幕`,
                summary: rr.note || `第${latest.floorIndex}楼正文已揭晓该幕，卷内其余待揭晓幕保持隐藏。`,
                floorIndex: latest.floorIndex,
              });
              const statsAfter = getThreadBeatStats(matched);
              if (matched.status === 'awaiting_reveal' && statsAfter.total > 0 && statsAfter.pending === 0) {
                resolveLedgerThread(matched.id);
              }
            }
          }
        }
        if (revealedAny) {
          saveScopeState(st);
          syncInjectionChannel();
          emitChanged({ reason: 'auto_reveal', floorIndex: latest.floorIndex });
        }
      }

      // 1) 回执检测：本楼出现 <undercurrent> 标签（或已在 MESSAGE_RECEIVED 0ms 抢先脱敏收纳到 msg.extra）或存在待发导播单且出现 MKW_UC_DONE
      const latestChatMsg = getStChatArray()[latest.floorIndex];
      const tag = parseUndercurrentTag(latest.mes) || detachedToParsedTag(getDetachedUndercurrent(latestChatMsg));
      const doneReceipt = parseDoneReceipt(latest.mes);
      const pd = st.pendingDirective;
      let queueJustExhausted = false;

      if (tag || (doneReceipt && pd)) {
        // 同楼层防连吃 / 收官二次归卷硬锁（v2.5.36）：
        // 1) 仍有待发导播单且非主动 Swipe 重摇时，严禁用已消费过的同一楼层连吃下一幕；
        // 2) 收官或单轮落盘后 pd 已清空为 null 时，若变量更新/正则等改写本楼正文导致 mes.length 变化并重触发监听，
        //    凡本楼已在 lastConsumed / arcHistory / queue.beats 中落过盘，一律直接跳过，彻底杜绝二次归卷与裂出重复「待揭晓」第 N+1 幕！
        const alreadyConsumedSameFloor = Boolean(
          (pd
            && !pd.isSwipeRetry
            && (
              (st.queue
                && Array.isArray(st.queue.beats)
                && st.queue.beats.some((b) => b && b.status === 'consumed' && b.floorIndex === latest.floorIndex && b.id !== pd.id))
              || (st.lastConsumed
                && st.lastConsumed.floorIndex === latest.floorIndex
                && st.lastConsumed.directorSnapshot?.id !== pd.id)
            ))
          || (!pd
            && (
              (st.lastConsumed && st.lastConsumed.floorIndex === latest.floorIndex)
              || (Array.isArray(st.arcHistory) && st.arcHistory.some((h) => h && h.floorIndex === latest.floorIndex))
              || (st.queue
                && Array.isArray(st.queue.beats)
                && st.queue.beats.some((b) => b && b.status === 'consumed' && b.floorIndex === latest.floorIndex))
            ))
        );
        if (alreadyConsumedSameFloor) {
          saveScopeState(st);
          syncInjectionChannel();
          return;
        }
        const arcId = pd?.arcId || st.queue?.arcId || '';
        const beatIndex = pd?.beatIndex || (st.arcHistory.length + 1);
        const landedCanon = Boolean(doneReceipt && (!tag || pd?.isConvergence));
        const finalSummary = (doneReceipt && doneReceipt.summary && (pd?.isConvergence || !tag?.hasExplicitSummary))
          ? doneReceipt.summary
          : (tag?.summary || doneReceipt?.summary || '本幕暗流已完成。');
        const bodyForExcerpt = tag?.body || stripDoneReceipt(latest.mes).replace(/\s+/g, ' ');
        const histEntry = {
          arcId,
          beatIndex,
          title: tag?.title || pd?.title || '幕间',
          storyTime: tag?.storyTime || '',
          summary: String(finalSummary).trim(),
          rawExcerpt: String(bodyForExcerpt).slice(0, 560),
          landedCanon,
          floorIndex: latest.floorIndex,
          swipeId: latest.swipeId,
          ts: safeNow(),
        };

        // 按 floorIndex 幂等覆盖（Swipe 重摇不重复记账）
        const existIdx = st.arcHistory.findIndex((h) => h.floorIndex === latest.floorIndex);
        if (existIdx >= 0) st.arcHistory[existIdx] = histEntry;
        else st.arcHistory.push(histEntry);

        // 先标记队列消费并推进下一幕，确定本幕是否为整卷收官
        let isQueueArc = false;
        let consumedBeatCnt = 0;
        let totalBeatCnt = 0;
        if (pd) {
          st.lastConsumed = {
            floorIndex: latest.floorIndex,
            swipeId: latest.swipeId,
            directorSnapshot: { ...pd },
          };
          if (st.queue && Array.isArray(st.queue.beats)) {
            const matchedBeat = st.queue.beats.find((b) => b.id === pd.id || b.beatIndex === pd.beatIndex);
            if (matchedBeat) {
              isQueueArc = true;
              matchedBeat.status = 'consumed';
              matchedBeat.floorIndex = latest.floorIndex;
              matchedBeat.swipeId = latest.swipeId;
              matchedBeat.summary = histEntry.summary;
              matchedBeat.landedCanon = landedCanon;
              matchedBeat.consumedAt = safeNow();
            }
            st.pendingDirective = null;
            const nextBeat = st.queue.beats.find((b) => b.status === 'pending');
            if (nextBeat) {
              armBeatAsPending(st, nextBeat, st.queue, 'queue');
            } else {
              queueJustExhausted = true;
            }
            consumedBeatCnt = st.queue.beats.filter((b) => b.status === 'consumed').length;
            totalBeatCnt = st.queue.beats.length;
          } else {
            st.pendingDirective = null;
          }
        }

        // 同步更新长期账本（1 卷 = 1 条主账本，各幕摘要折叠收纳；整卷收官或单轮落盘自动转入「待揭晓」）
        const isArcFinished = isQueueArc ? (consumedBeatCnt >= totalBeatCnt && totalBeatCnt > 0) : true;
        const ledgerArcId = isQueueArc ? (st.queue?.arcId || arcId) : (pd?.arcId || '');
        const ledgerMainTitle = isQueueArc ? (st.queue?.title || histEntry.title) : (pd?.ledgerTitle || histEntry.title);
        const computedBeatState = (Boolean(pd?.isConvergence) || landedCanon)
          ? 'revealed'
          : (tag?.beatState || normalizeBeatState(pd?.beatIntent || '', {
            isConvergence: Boolean(pd?.isConvergence),
            landedCanon,
            lens: pd?.lens || '',
          }));
        const updatedThd = upsertLedgerThread(st, {
          arcId: ledgerArcId,
          title: ledgerMainTitle,
          status: isArcFinished ? 'awaiting_reveal' : 'active',
          stage: isArcFinished ? '待揭晓' : `进行中 ${consumedBeatCnt}/${totalBeatCnt}`,
          summary: histEntry.summary,
          lastTouchedFloor: latest.floorIndex,
          beatEntry: {
            beatIndex,
            floorIndex: latest.floorIndex,
            storyTime: histEntry.storyTime || '',
            title: histEntry.title,
            summary: histEntry.summary,
            anchor: pd?.anchor || '',
            lens: pd?.lens || '',
            isConvergence: Boolean(pd?.isConvergence),
            landedCanon,
            beatState: computedBeatState,
          },
          source: `第${latest.floorIndex}楼实写`,
        });
        // v2.5.38: 收官即统一入库「🌍 内置世界书」（卷内各幕保留待揭晓/已揭晓/独立世态，后续揭晓原地翻牌，不再分两处来回搬家）
        if (isArcFinished && updatedThd) {
          resolveLedgerThread(updatedThd.id);
        }

        // 记录独立工作流水（同楼层 Swipe 重摇就地覆盖，避免堆叠重复废记录）
        const existLogIdx = Array.isArray(st.workLogs)
          ? st.workLogs.findIndex((l) => l && l.kind === 'consumed' && l.floorIndex === latest.floorIndex)
          : -1;
        const logPayload = {
          kind: 'consumed',
          title: `第${latest.floorIndex}楼${landedCanon ? '正史落盘' : '落子'}：《${histEntry.title}》`,
          summary: histEntry.summary,
          detail: String(tag?.body || doneReceipt?.summary || '').slice(0, 900),
          floorIndex: latest.floorIndex,
        };
        if (existLogIdx >= 0) {
          st.workLogs[existLogIdx] = {
            ...st.workLogs[existLogIdx],
            ...logPayload,
            ts: safeNow(),
          };
        } else {
          appendWorkLog(st, logPayload);
        }

        // v2.5.44: 消费记账完毕后，静默将 <undercurrent> 从 chat[].mes 搬家至 msg.extra（防推进预设/数据库直读原文剧透）
        if (c.physicalStrip !== false && tag && tag.closed && tag.body) {
          if (detachUndercurrentFromFloor(latest.floorIndex, tag)) {
            const refreshedLatest = getLatestAiFloorInfo();
            if (refreshedLatest.floorIndex === latest.floorIndex && refreshedLatest.sig) {
              st.floorState.lastProcessedSig = refreshedLatest.sig;
            }
            scheduleBeautifyDom(false, 40);
          }
        }
        saveScopeState(st);
        syncInjectionChannel();
        emitChanged({ reason: 'consumed', floorIndex: latest.floorIndex });
      } else {
        const deferReceipt = parseDeferReceipt(latest.mes);
        const maxChatFloorIdx = Math.max(0, getStChatArray().length - 1);
        if (st.pendingDirective && st.pendingDirective.status === 'armed') {
          recordDeferOnFloor(
            st.pendingDirective,
            latest.floorIndex,
            deferReceipt ? 'explicit' : 'missing',
            deferReceipt ? deferReceipt.reason : '',
            maxChatFloorIdx
          );
        }
        saveScopeState(st);
        syncInjectionChannel();
        emitChanged({ reason: deferReceipt ? 'soft_defer' : 'missing_receipt', floorIndex: latest.floorIndex });
      }

      // 2) 统一每 N 楼自动触发逻辑（含队列提前耗尽立刻续写）
      if (!c.enabled || c.triggerMode !== 'auto') return;
      const curAiFloors = countAiFloors();
      let fsDirty = false;
      if ((Number(st.floorState.lastCheckFloor) || 0) > curAiFloors) {
        st.floorState.lastCheckFloor = curAiFloors;
        fsDirty = true;
      }
      const cdRounds = Number.isFinite(Number(c.arcCooldownRounds)) ? Math.max(0, Math.round(Number(c.arcCooldownRounds))) : 2;
      if (queueJustExhausted && cdRounds > 0) {
        st.floorState.cooldownStartFloor = curAiFloors;
        st.floorState.cooldownUntilFloor = curAiFloors + cdRounds;
        st.floorState.lastCheckFloor = curAiFloors;
        saveScopeState(st);
        emitChanged({ reason: 'arc_cooldown_start', cooldownUntilFloor: st.floorState.cooldownUntilFloor });
        notifyToast(`🌿 本卷已收官，留白 ${cdRounds} 轮后自动规划新卷`);
        return;
      }
      let cdUntil = Number(st.floorState.cooldownUntilFloor) || 0;
      let cooldownJustEnded = false;
      if (cdUntil > 0) {
        // 删楼回退时钳制缓冲上限，避免因删楼提前偷跑或永久卡死
        const maxAllowedCd = curAiFloors + Math.max(1, cdRounds);
        if (cdUntil > maxAllowedCd) {
          cdUntil = maxAllowedCd;
          st.floorState.cooldownUntilFloor = cdUntil;
          fsDirty = true;
        }
        if (curAiFloors < cdUntil) {
          if (fsDirty) saveScopeState(st);
          return;
        }
        st.floorState.cooldownUntilFloor = 0;
        cooldownJustEnded = true;
        fsDirty = true;
      }
      if (fsDirty) saveScopeState(st);
      const hasRemainingQueue = Boolean(st.queue && Array.isArray(st.queue.beats) && st.queue.beats.some((b) => b.status !== 'consumed'));
      const effectiveInterval = (c.mode === 'arc' && hasRemainingQueue && c.powerSaveCadence)
        ? Math.ceil(c.intervalFloors * 1.5)
        : c.intervalFloors;
      const elapsed = curAiFloors - (Number(st.floorState.lastCheckFloor) || 0);
      const shouldTrigger = cooldownJustEnded || (queueJustExhausted && cdRounds === 0) || (elapsed >= effectiveInterval);

      if (shouldTrigger) {
        if (c.silentAutoRun) {
          // 后台静默直跑：绝不出现在策划对话框，写入独立工作记录 + 长期账本
          const isInspect = c.mode === 'arc' && hasRemainingQueue && !queueJustExhausted && !cooldownJustEnded;
          generateUndercurrentDirective({ triggerSource: 'auto', isInspect }).catch(() => {});
        } else {
          notifyToast(cooldownJustEnded
            ? '🌊 卷间留白已满，可打开「策划 → 暗流」开启新卷'
            : `🌊 暗流节奏已满 ${elapsed} 轮，可打开「策划 → 暗流」触发本轮导播`);
        }
      }
    } catch (err) {
      console.warn('[幕后工坊·暗流] MessageReceived 处理异常:', err);
    }
  }

  function revertConsumedBeatToPending(beatId) {
    const st = getScopeState();
    if (!st.queue || !Array.isArray(st.queue.beats)) return false;
    const target = st.queue.beats.find((b) => b.id === beatId);
    if (!target || target.status !== 'consumed') return false;
    // 若当前已有武装的更后面一幕，先退回 pending
    if (st.pendingDirective && st.pendingDirective.id !== target.id) {
      const curBeat = st.queue.beats.find((b) => b.id === st.pendingDirective.id);
      if (curBeat && curBeat.status === 'injected') curBeat.status = 'pending';
    }
    const oldFloor = target.floorIndex;
    target.status = 'pending';
    target.floorIndex = null;
    target.swipeId = null;
    target.summary = '';
    target.landedCanon = false;
    target.consumedAt = null;
    // 若无其他幕占用 oldFloor，顺带清理对应 arcHistory
    if (Number.isInteger(oldFloor)) {
      const stillUsed = st.queue.beats.some((b) => b.status === 'consumed' && b.floorIndex === oldFloor);
      if (!stillUsed) {
        st.arcHistory = (st.arcHistory || []).filter((h) => h.floorIndex !== oldFloor);
      }
    }
    if (st.queue?.arcId && Array.isArray(st.ledger?.milestones)) {
      const msIdx = st.ledger.milestones.findIndex((m) => m && m.arcId === st.queue.arcId);
      if (msIdx >= 0) {
        const [msBack] = st.ledger.milestones.splice(msIdx, 1);
        st.ledger.activeThreads.unshift({
          ...msBack,
          status: 'active',
          stage: '进行中',
          updatedAt: safeNow(),
        });
        if (st.floorState) st.floorState.cooldownUntilFloor = 0;
      }
    }
    if (st.lastConsumed && (st.lastConsumed.directorSnapshot?.id === target.id || (Number.isInteger(oldFloor) && st.lastConsumed.floorIndex === oldFloor))) {
      st.lastConsumed = null;
    }
    if (st.queue?.arcId && Array.isArray(st.ledger?.activeThreads)) {
      const arcThd = st.ledger.activeThreads.find((t) => t.arcId === st.queue.arcId);
      if (arcThd) {
        if (Array.isArray(arcThd.beatsLog)) {
          arcThd.beatsLog = arcThd.beatsLog.filter((x) => x.beatIndex !== target.beatIndex && (!Number.isInteger(oldFloor) || x.floorIndex !== oldFloor));
        }
        const lastLog = Array.isArray(arcThd.beatsLog) && arcThd.beatsLog.length > 0
          ? arcThd.beatsLog[arcThd.beatsLog.length - 1]
          : null;
        arcThd.summary = lastLog ? String(lastLog.summary || '').trim() : String(st.queue.title || '');
        arcThd.lastTouchedFloor = lastLog && Number(lastLog.floorIndex) > 0 ? Number(lastLog.floorIndex) : 0;
        const remainConsumed = st.queue.beats.filter((b) => b.status === 'consumed').length;
        arcThd.status = 'active';
        arcThd.stage = `进行中 ${remainConsumed}/${st.queue.beats.length}`;
        arcThd.updatedAt = safeNow();
      }
    }
    armBeatAsPending(st, target, st.queue, 'revert');
    revealedSpoilerId = '';
    saveScopeState(st);
    syncInjectionChannel();
    emitChanged({ reason: 'beat_reverted' });
    return true;
  }

  function markPendingConsumedManually() {
    const st = getScopeState();
    const pd = st.pendingDirective;
    if (!pd) return false;
    const latest = getLatestAiFloorInfo();
    const floorIdx = latest.floorIndex > 0 ? latest.floorIndex : Math.max(0, countAiFloors());
    const summaryText = String(pd.directorText || pd.title || '玩家手动确认本幕已落盘').replace(/\s+/g, ' ').slice(0, 220);
    st.arcHistory.push({
      arcId: pd.arcId || st.queue?.arcId || '',
      beatIndex: pd.beatIndex || (st.arcHistory.length + 1),
      title: pd.title || '幕间',
      summary: summaryText,
      rawExcerpt: summaryText,
      landedCanon: Boolean(pd.isConvergence),
      floorIndex: floorIdx,
      swipeId: latest.swipeId || 0,
      ts: safeNow(),
    });
    let isQueueArcM = false;
    let consumedCntM = 0;
    let totalCntM = 0;
    if (st.queue && Array.isArray(st.queue.beats)) {
      const matched = st.queue.beats.find((b) => b.id === pd.id || b.beatIndex === pd.beatIndex);
      if (matched) {
        isQueueArcM = true;
        matched.status = 'consumed';
        matched.floorIndex = floorIdx;
        matched.summary = summaryText;
        matched.consumedAt = safeNow();
      }
      st.pendingDirective = null;
      const nextBeat = st.queue.beats.find((b) => b.status === 'pending');
      if (nextBeat) armBeatAsPending(st, nextBeat, st.queue, 'queue');
      consumedCntM = st.queue.beats.filter((b) => b.status === 'consumed').length;
      totalCntM = st.queue.beats.length;
    } else {
      st.pendingDirective = null;
    }
    const isArcDoneM = isQueueArcM ? (consumedCntM >= totalCntM && totalCntM > 0) : true;
    upsertLedgerThread(st, {
      arcId: isQueueArcM ? (st.queue?.arcId || pd.arcId || '') : (pd.arcId || ''),
      title: isQueueArcM ? (st.queue?.title || pd.title || '幕间') : (pd.ledgerTitle || pd.title || '幕间'),
      status: isArcDoneM ? 'awaiting_reveal' : 'active',
      stage: isArcDoneM ? '待揭晓' : `进行中 ${consumedCntM}/${totalCntM}`,
      summary: summaryText,
      lastTouchedFloor: floorIdx,
      beatEntry: {
        beatIndex: pd.beatIndex || 1,
        floorIndex: floorIdx,
        title: pd.title || '幕间',
        summary: summaryText,
        isConvergence: Boolean(pd.isConvergence),
        landedCanon: Boolean(pd.isConvergence),
      },
      source: '手动标记已落盘',
    });
    appendWorkLog(st, {
      kind: 'consumed',
      title: `手动确认落盘：《${pd.title || '暗流'}》`,
      summary: summaryText,
      floorIndex: floorIdx,
    });
    revealedSpoilerId = '';
    saveScopeState(st);
    syncInjectionChannel();
    emitChanged({ reason: 'manual_consumed' });
    return true;
  }

  function handleChatOrCharChanged() {
    ucCtxEstimateCache = null;
    try {
      const nextKey = getScopeKey();
      if (nextKey !== currentScopeKey) {
        currentScopeKey = nextKey;
        revealedSpoilerId = '';
        clearInjectionChannel();
        invalidateCardBridgeCache();
        hydrateFromIdb(nextKey).catch(() => {});
      }
      if (getConfig().physicalStrip) migrateLegacyUndercurrentsInChat();
      else restoreDetachedUndercurrentsInChat();
      extWbSyncHealthy = false;
      extWbActiveBookName = '';
      pendingWbCreateConfirmBook = '';
      syncInjectionChannel();
      scanCurrentCardExternalWorldbook({ triggerRender: true }).catch(() => {});
      scheduleExternalWorldbookSync(180, { force: true });
      scheduleBeautifyDom(true, 160);
      emitCardBridgeState('context_switch');
      emitChanged({ reason: 'context_switch' });
    } catch {}
  }

  let deleteRollbackTimer = null;
  function handleMessageDeleted() {
    if (deleteRollbackTimer) clearTimeout(deleteRollbackTimer);
    deleteRollbackTimer = setTimeout(() => {
      deleteRollbackTimer = null;
      try {
        const st = getScopeState();
        reconcileRollback(st);
      } catch (e) {
        console.warn('[幕后工坊·暗流] handleMessageDeleted 异常:', e);
      }
    }, 80);
  }

  function bindHostListeners() {
    unbindHostListeners();
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const tw = typeof getTopWin === 'function' ? getTopWin() : window;
    const es = ctx?.eventSource || tw?.eventSource || null;
    const et = ctx?.event_types || tw?.event_types || {};
    const eon = (typeof eventOn === 'function' ? eventOn : null) || tw?.eventOn || null;

    const addListener = (eventNames, handler) => {
      const uniqueNames = Array.from(new Set(eventNames.filter(Boolean)));
      for (const ev of uniqueNames) {
        if (es && typeof es.on === 'function') {
          try {
            es.on(ev, handler);
            listenerCleanups.push(() => {
              try {
                if (typeof es.removeListener === 'function') es.removeListener(ev, handler);
                else if (typeof es.off === 'function') es.off(ev, handler);
              } catch {}
            });
          } catch {}
        }
        if (typeof eon === 'function') {
          try {
            const ret = eon(ev, handler);
            if (typeof ret === 'function') listenerCleanups.push(ret);
            else if (ret && typeof ret.stop === 'function') listenerCleanups.push(() => ret.stop());
          } catch {}
        }
      }
    };

    addListener([et.CHAT_COMPLETION_PROMPT_READY, 'chat_completion_prompt_ready', 'CHAT_COMPLETION_PROMPT_READY'], handlePromptReady);
    addListener([et.GENERATE_BEFORE_COMBINE_PROMPTS, 'generate_before_combine_prompts', 'GENERATE_BEFORE_COMBINE_PROMPTS'], handlePromptReady);
    const eMakeLast = (typeof eventMakeLast === 'function' ? eventMakeLast : null) || tw?.eventMakeLast || null;
    const settingsReadyEvents = Array.from(new Set([
      et.CHAT_COMPLETION_SETTINGS_READY,
      tw?.tavern_events?.CHAT_COMPLETION_SETTINGS_READY,
      'chat_completion_settings_ready',
      'CHAT_COMPLETION_SETTINGS_READY',
    ].filter(Boolean)));
    if (typeof eMakeLast === 'function') {
      for (const ev of settingsReadyEvents) {
        try {
          const ret = eMakeLast(ev, handleSettingsReady);
          if (typeof ret === 'function') listenerCleanups.push(ret);
          else if (ret && typeof ret.stop === 'function') listenerCleanups.push(() => ret.stop());
          else if (typeof tw?.eventRemoveListener === 'function') {
            listenerCleanups.push(() => { try { tw.eventRemoveListener(ev, handleSettingsReady); } catch {} });
          }
        } catch {}
      }
    } else if (es && typeof es.makeLast === 'function') {
      for (const ev of settingsReadyEvents) {
        try {
          es.makeLast(ev, handleSettingsReady);
          listenerCleanups.push(() => {
            try {
              if (typeof es.removeListener === 'function') es.removeListener(ev, handleSettingsReady);
              else if (typeof es.off === 'function') es.off(ev, handleSettingsReady);
            } catch {}
          });
        } catch {}
      }
    } else {
      addListener(settingsReadyEvents, handleSettingsReady);
    }
    addListener([et.GENERATION_STARTED, 'generation_started', 'GENERATION_STARTED'], handleGenerationStarted);
    addListener([et.MESSAGE_RECEIVED, 'message_received', 'MESSAGE_RECEIVED'], (fl) => {
      const floorNum = typeof fl === 'number' ? fl : -1;
      earlyDetachOnFloor(floorNum);
      scheduleConsumeCheck(floorNum, 180);
    });
    addListener([et.GENERATION_STOPPED, 'generation_stopped', 'GENERATION_STOPPED'], handleGenerationStopped);
    addListener([et.GENERATION_ENDED, 'generation_ended', 'GENERATION_ENDED'], handleGenerationEnded);
    addListener([et.CHARACTER_MESSAGE_RENDERED, 'character_message_rendered', 'CHARACTER_MESSAGE_RENDERED'], (fl) => {
      scheduleBeautifyDom(false, 100);
      const floorNum = typeof fl === 'number' ? fl : -1;
      if (floorNum >= 0 && isHostRedrawSuppressed(floorNum)) return;
      scheduleConsumeCheck(floorNum, 140);
    });
    addListener([et.MESSAGE_SWIPED, 'message_swiped', 'MESSAGE_SWIPED'], (fl) => {
      reconcileDetachedForSwipeOrUpdate(typeof fl === 'number' ? fl : -1);
      scheduleBeautifyDom(false, 80);
    });
    addListener([et.MESSAGE_UPDATED, 'message_updated', 'MESSAGE_UPDATED'], (fl) => {
      reconcileDetachedForSwipeOrUpdate(typeof fl === 'number' ? fl : -1);
      scheduleBeautifyDom(false, 100);
    });
    addListener([et.MORE_MESSAGES_LOADED, 'more_messages_loaded', 'MORE_MESSAGES_LOADED'], () => scheduleBeautifyDom(true, 120));
    addListener([et.MESSAGE_DELETED, 'message_deleted', 'MESSAGE_DELETED'], handleMessageDeleted);
    addListener([et.CHAT_CHANGED, 'chat_id_changed', 'chat_changed', 'CHAT_CHANGED'], handleChatOrCharChanged);
    addListener([et.CHARACTER_SELECTED, 'character_selected', 'CHARACTER_SELECTED'], handleChatOrCharChanged);
  }

  function unbindHostListeners() {
    while (listenerCleanups.length > 0) {
      const fn = listenerCleanups.pop();
      try { fn(); } catch {}
    }
    if (consumeCheckTimer) {
      clearTimeout(consumeCheckTimer);
      consumeCheckTimer = null;
    }
    if (beautifyDomTimer) {
      clearTimeout(beautifyDomTimer);
      beautifyDomTimer = null;
    }
    if (hostObserver) {
      try { hostObserver.disconnect(); } catch {}
      hostObserver = null;
    }
  }

  // ==================== 策划页「🌊 暗流」交互控制台渲染 ====================
  function getStatusSummary() {
    const c = getConfig();
    const st = getScopeState();
    const hasArmed = Boolean(st.pendingDirective && st.pendingDirective.status === 'armed');
    const hasDraft = Boolean(st.pendingDirective && st.pendingDirective.status === 'draft');
    const curAiFloors = countAiFloors();
    const elapsed = Math.max(0, curAiFloors - (Number(st.floorState.lastCheckFloor) || 0));
    const remain = Math.max(0, c.intervalFloors - elapsed);
    return {
      enabled: c.enabled,
      hasArmed,
      hasDraft,
      remain,
      activeCount: st.ledger.activeThreads.length,
      logCount: st.workLogs.length,
      badgeText: !c.enabled ? '' : (hasArmed ? '待发' : (hasDraft ? '草稿' : (c.triggerMode === 'auto' ? `${remain}楼` : '开'))),
    };
  }

  const HELP_TIPS = {
    mode: '规划模式：「长线」一次规划 3 或 5 幕连贯支线，跨楼逐步演进并在末幕自然交汇；「单轮即时」每次仅现写 1 幕独立暗流。',
    ratio: '主角联动比例：控制暗流与主角的关联紧密度。「均衡」各占一半；「偏主角」多写余波/拼图/误解；「纯世界」侧重配角与宏观群像。',
    lenses: '暗流镜头类型（勾选即纳入镜头池）：\n' + LENS_DEFS.map((l) => `· ${l.short}：${l.desc}`).join('\n'),
    unbox: '开箱方式：「盲盒直注」生成后立刻自动注入下一楼并遮罩防剧透；「预览导播卡」先存为草稿供你阅读/编辑，点确认才注入酒馆。',
    wordcount: '暗流独立字数：单独控制 <undercurrent> 暗流段落的篇幅，并明文规定不计入、不挤占主预设的正文字数。',
    silent: '静默直跑：到达间隔楼数时在后台自动生成暗流，不弹出也不污染策划对话气泡，过程记在「独立工作记录」里供策划 AI 感知。',
    defer: '智能顺延：若当前楼层主角正处于激烈战斗或高潮对话中，允许正文模型本轮先不插暗流，工坊自动保留本幕到下一楼。',
    montage: '大跳时蒙太奇：当正文出现数月/数年跳时或换地图等大跨度转场时，允许单幕暗流同时交代多条世界线的变迁。',
    powersave: '1.5N省流巡检：长线卷轴尚未演完时，把自动巡检间隔拉长到 1.5 倍楼数（有小数向上取整加一楼，如 3→5、4→6、5→8），兼顾校准时效与省流。',
    strip: '历史物理剥离（默认关闭）：勾选后把历史 <undercurrent> 从正文搬入隐藏区，正文模型与第三方插件均不可读（防全知、省Token）；取消勾选后自动原位还原回正文，模型与插件均可直接读取，且有助于保持暗流输出格式。',
    softblock: '总结软拦截：在暗流标签内附带隐藏注释，提醒第三方总结/填表插件不要把非主角亲历的暗流写入主角个人记忆。',
    factsheet: '账本底表常驻：即使当前无待发导播单，也以阅后即焚系统提示向正文模型附带未结案活线摘要（严禁未卜先知，仅在审问/搜证时按事实揭晓；揭晓完毕后可自动结案移出底表）。',
    presetcompat: '强预设兼容（默认关闭）：普通预设无需开启。仅当主预设使用上下文搬运/工具箱封装（如《我即浪潮》）、重写消息数组、强锁预填/破甲尾部，或写死闭合输出标签白名单导致暗流无效时勾选。开启后自动执行搬运边界逃逸、发包末位防吞兜底、智能避让预填插槽及非交汇轮标签白名单放行，绝不修改原预设。',
    deferintimate: '肉戏顺延（默认关闭）：勾选后，当主线处于亲密/欢好戏份时禁止写入暗流并自动顺延；未勾选时不做硬性限制，由正文模型结合当下剧情节奏与时间节点自行判断是否顺延。',
    cot: '通用暗流思维链（一键复制）：长上下文或严苛预设下模型思考漏看/漏写暗流时使用。点「📋 思维链」复制后，可手动贴入主预设的思考区，或去「统筹」页让统筹按当前预设风格无损缝合（统筹与策划均已掌握这份完整模板）。',
    contextsource: '暗流资料来源：「自动全盘挑选」（默认）独立读取全卡世界书、数据库/剧情总结与实时变量快照，自动跳过 MVU 变量更新规则、零输出 EJS 底座与画图/套皮噪音书，即使策划页忘了勾选世界书也能正常工作；若遇到接近 1M 的超大世界书，可一键切到「跟随策划勾选」自行控量。',
    cooldown: '卷间留白：本卷演完后留白几轮（1轮=玩家+AI各1条）再规划新卷，推荐2轮，0为立刻续写。',
    wb: '暗流外挂世界书（按角色卡独立）：主要用于防止第三方剧情推进/状态栏预设读不到暗流事实底表、导致后续剧情收不回伏笔。开启后同步至「<主书名>_暗流事实底表」（60 固定槽位）并对正文去重；关闭则切回工坊内置底表直注。切卡仅自动扫描，绝不自动新建。',
  };

  function applyWbPanelHeight(modal, pxHeight, expandedFlag) {
    if (!modal) return;
    const panel = modal.querySelector('#tr_wb_panel');
    const expBtn = modal.querySelector('#tr_wb_panel_expand');
    if (!panel) return;
    const maxAllowed = Math.max(240, Math.round((window.innerHeight || 800) * 0.80));
    if (expandedFlag) {
      const targetH = Math.min(maxAllowed, Math.max(300, Math.round((window.innerHeight || 800) * 0.72)));
      panel.classList.add('mkw-panel-expanded');
      panel.classList.remove('mkw-panel-resized');
      panel.style.height = `${targetH}px`;
      panel.style.maxHeight = `${maxAllowed}px`;
      if (expBtn) expBtn.textContent = '⤡ 还原';
    } else if (Number.isFinite(pxHeight) && pxHeight >= 180) {
      const clamped = Math.min(maxAllowed, Math.max(180, Math.round(pxHeight)));
      panel.classList.add('mkw-panel-resized');
      panel.classList.remove('mkw-panel-expanded');
      panel.style.height = `${clamped}px`;
      panel.style.maxHeight = `${maxAllowed}px`;
      if (expBtn) expBtn.textContent = '⤢ 放大';
    } else {
      panel.classList.remove('mkw-panel-expanded');
      panel.classList.remove('mkw-panel-resized');
      panel.style.height = '';
      panel.style.maxHeight = '';
      if (expBtn) expBtn.textContent = '⤢ 放大';
    }
  }

  function bindWbPanelResizer(modal) {
    const handle = modal?.querySelector('#tr_wb_panel_resizer');
    const panel = modal?.querySelector('#tr_wb_panel');
    const expBtn = modal?.querySelector('#tr_wb_panel_expand');
    if (!panel) return;

    // 绑定顶栏「⤢ 放大 / ⤡ 还原」（覆盖世界书/聊天/技术/文件篮/暗流/工具全部子页）
    if (expBtn && expBtn.dataset.mkwBound !== '1') {
      expBtn.dataset.mkwBound = '1';
      expBtn.addEventListener('click', () => {
        wbPanelExpanded = !wbPanelExpanded;
        if (wbPanelExpanded) {
          applyWbPanelHeight(modal, null, true);
        } else {
          try { localStorage.removeItem(WB_PANEL_H_KEY); } catch {}
          applyWbPanelHeight(modal, null, false);
        }
      });
    }

    if (!handle || handle.dataset.mkwBound === '1') return;
    handle.dataset.mkwBound = '1';

    try {
      const savedH = Number(localStorage.getItem(WB_PANEL_H_KEY));
      if (Number.isFinite(savedH) && savedH >= 180) {
        applyWbPanelHeight(modal, savedH, false);
      }
    } catch {}

    const topWin = (typeof getTopWin === 'function' ? getTopWin() : null) || window;
    const getY = (ev) => (ev.touches && ev.touches[0] ? ev.touches[0].clientY : ev.clientY);
    let dragging = false;
    let startY = 0;
    let startH = 0;

    const onStart = (ev) => {
      ev.stopPropagation();
      if (ev.cancelable) ev.preventDefault();
      dragging = true;
      wbPanelExpanded = false;
      startY = getY(ev);
      startH = panel.getBoundingClientRect().height || 260;
      handle.classList.add('dragging');
      if (ev.pointerId !== undefined && handle.setPointerCapture) {
        try { handle.setPointerCapture(ev.pointerId); } catch {}
      }
    };
    const onMove = (ev) => {
      if (!dragging) return;
      ev.stopPropagation();
      if (ev.cancelable) ev.preventDefault();
      const maxH = Math.max(240, Math.round((window.innerHeight || 800) * 0.80));
      const nextH = Math.min(maxH, Math.max(180, Math.round(startH + (getY(ev) - startY))));
      applyWbPanelHeight(modal, nextH, false);
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('dragging');
      const finalH = Math.round(panel.getBoundingClientRect().height || 0);
      if (finalH >= 180) {
        try { localStorage.setItem(WB_PANEL_H_KEY, String(finalH)); } catch {}
      }
    };

    if (typeof topWin.PointerEvent !== 'undefined') {
      handle.addEventListener('pointerdown', onStart);
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onEnd);
      handle.addEventListener('pointercancel', onEnd);
    } else {
      handle.addEventListener('touchstart', onStart, { passive: false });
      handle.addEventListener('touchmove', onMove, { passive: false });
      handle.addEventListener('touchend', onEnd);
      handle.addEventListener('mousedown', (ev) => {
        onStart(ev);
        const mm = (e) => onMove(e);
        const mu = () => { onEnd(); topWin.removeEventListener('mousemove', mm); topWin.removeEventListener('mouseup', mu); };
        topWin.addEventListener('mousemove', mm);
        topWin.addEventListener('mouseup', mu);
      });
    }
  }

  function handleDoubleConfirm(key, btnEl, onConfirm, warnMsg) {
    const now = safeNow();
    if (pendingClearConfirmKey === key && now < pendingClearConfirmUntil) {
      pendingClearConfirmKey = '';
      pendingClearConfirmUntil = 0;
      onConfirm();
      return;
    }
    pendingClearConfirmKey = key;
    pendingClearConfirmUntil = now + 4000;
    if (btnEl) {
      if (!btnEl.dataset.origText) btnEl.dataset.origText = btnEl.textContent || '';
      btnEl.textContent = '再点确认';
      btnEl.classList.remove('sec');
      btnEl.classList.add('danger');
      setTimeout(() => {
        if (pendingClearConfirmKey === key && safeNow() >= pendingClearConfirmUntil) {
          pendingClearConfirmKey = '';
          if (btnEl.isConnected && btnEl.dataset.origText) {
            btnEl.textContent = btnEl.dataset.origText;
          }
        }
      }, 4100);
    }
    notifyToast(warnMsg || '⚠️ 请在 4 秒内再次点击以确认操作');
  }

  function helpBtnHtml(key) {
    return `<button type="button" class="mkw-uc-help" data-help-key="${key}" aria-label="查看说明">?</button>`;
  }

  const openLedgerVolIds = new Set();
  let ledgerHelpExpanded = false;

  function renderPanel(modal) {
    const host = modal?.querySelector('#tr_wb_uc_body');
    if (!host) return;
    bindWbPanelResizer(modal);
    const c = getConfig();
    let st = getScopeState();
    try { reconcileRollback(st, { silentEmit: true }); } catch {}
    try {
      const curAiNow = countAiFloors();
      const maxChatFloorIdx = Math.max(0, getStChatArray().length - 1);
      let dirty = false;
      if (st?.pendingDirective && syncDeferHistoryWithFloors(st.pendingDirective, maxChatFloorIdx)) dirty = true;
      if (st?.floorState && (Number(st.floorState.lastCheckFloor) || 0) > curAiNow) {
        st.floorState.lastCheckFloor = curAiNow;
        dirty = true;
      }
      if (dirty) saveScopeState(st);
    } catch {}
    // O(1) 纯内存补检：若存在已武装待发幕，且最新 AI 楼层原文已包含暗流或落盘回执但尚未消费，当场同步推进（零额外请求、零DOM扫描）
    try {
      if (c.enabled && st?.pendingDirective && st.pendingDirective.status === 'armed') {
        const latestNow = getLatestAiFloorInfo();
        const floorAlreadyUsed = Boolean(
          !st.pendingDirective.isSwipeRetry
          && st.queue && Array.isArray(st.queue.beats)
          && st.queue.beats.some((b) => b && b.status === 'consumed' && b.floorIndex === latestNow.floorIndex && b.id !== st.pendingDirective.id)
        );
        if (latestNow.floorIndex > 0 && !floorAlreadyUsed && st.floorState.lastProcessedSig !== latestNow.sig) {
          if (parseUndercurrentTag(latestNow.mes) || parseDoneReceipt(latestNow.mes) || getDetachedUndercurrent(getStChatArray()[latestNow.floorIndex])) {
            handleMessageReceived(latestNow.floorIndex);
            st = getScopeState();
          }
        }
      }
    } catch {}
    const caps = detectInjectionCapabilities();
    const cardTakeover = getCardTakeoverState();

    if (!cardTakeover.detected) {
      ensureCardSpecScan().then((spec) => {
        if (spec && String(spec.specText || '').trim()) {
          if (getCardTakeoverState().detected) emitChanged({ reason: 'card_scan' });
        }
      }).catch(() => {});
    }
    const conflicts = scanMainPresetConflicts();
    const totalConflictCount = conflicts.classA.length + conflicts.classB.length;
    const hasConflict = totalConflictCount > 0;
    const isConflictCollapsed = hasConflict && conflicts.hash === c.ignoredConflictHash;
    const showConflict = hasConflict && !isConflictCollapsed;
    const summary = getStatusSummary();
    const pd = st.pendingDirective;

    const statusBadge = !c.enabled
      ? '<span class="tr-pill mkw-uc-status-pill" title="暗流导播已暂停">暂停</span>'
      : (pd?.status === 'armed'
        ? (c.unboxMode === 'blind' ? '<span class="tr-pill ok mkw-uc-status-pill" title="盲盒模式：已武装，下一楼自动触发">🎁 盲盒</span>' : '<span class="tr-pill ok mkw-uc-status-pill" title="已武装，下一楼自动触发">🔥 待发</span>')
        : (pd?.status === 'draft'
          ? '<span class="tr-pill mkw-uc-status-pill" style="color:var(--tr-warn,#d97706);" title="暗流草稿待审">👁 待审</span>'
          : `<span class="tr-pill ok mkw-uc-status-pill" title="${c.triggerMode === 'auto' ? `距下次自动触发还剩 ${summary.remain} 楼` : '手动触发模式'}">🌊 ${c.triggerMode === 'auto' ? `${summary.remain}楼` : '手动'}</span>`));

    const conflictHtml = showConflict ? `
      <div class="mkw-uc-warn">
        <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
          <span class="mkw-uc-title" style="font-size:11px;">⚠️ 检测到主预设可能冲突 (${totalConflictCount})</span>
          <button type="button" class="tr-btn xs ok" id="mkw_uc_goto_preset_studio" style="flex-shrink:0;">⚙️ 去统筹排查</button>
          <button type="button" class="tr-btn xs sec" id="mkw_uc_collapse_conflict" style="flex-shrink:0;">收起</button>
        </div>
        ${conflicts.classA.length ? `<div style="font-size:10.5px;">• 视角锁定：${escHtml(conflicts.classA.join('、'))}</div>` : ''}
        ${conflicts.classB.length ? `<div style="font-size:10.5px;">• 同类群像/平行世界：${escHtml(conflicts.classB.join('、'))}</div>` : ''}
        <div class="tr-muted" style="font-size:10px;line-height:1.4;">默认已启用 Depth 0 局部豁免与单轮防重接管；你可手动关闭对应条目，或点「⚙️ 去统筹排查」让统筹帮你分析改写。收起后会保留顶部小标签，随时可重开。</div>
      </div>` : (isConflictCollapsed ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 6px;border-radius:6px;border:1px solid rgba(217,119,6,0.35);background:rgba(217,119,6,0.08);font-size:10.5px;">
        <button type="button" id="mkw_uc_expand_conflict" style="background:none;border:0;padding:0;margin:0;color:var(--tr-gold,#b45309);font-size:10.5px;font-weight:600;cursor:pointer;text-align:left;flex:1;">⚠️ 预设冲突 (${totalConflictCount}) 已收起 · 点此展开查看</button>
        <button type="button" class="tr-btn xs sec" id="mkw_uc_goto_preset_studio" style="flex-shrink:0;">⚙️ 去统筹</button>
      </div>` : '');

    const inspectCd = getAutoInspectCountdown(st, c);
    const inspectCdHtml = inspectCd
      ? (inspectCd.inCooldown
        ? `<div class="tr-muted" style="font-size:9.5px;line-height:1.3;opacity:0.85;">🌿 本卷已收官 · 留白 ${inspectCd.cooldownRemaining} 轮后规划新卷</div>`
        : `<div class="tr-muted" style="font-size:9.5px;line-height:1.3;opacity:0.85;">🔍 ${inspectCd.remaining <= 0 ? `本轮回复后将触发自动${inspectCd.isNextInspect ? '巡检' : '策划'}` : `距下次自动${inspectCd.isNextInspect ? '巡检' : '策划'}还剩 ${inspectCd.remaining} 轮`}</div>`)
      : '';
    let pendingHtml = '';
    if (!pd) {
      pendingHtml = `<div class="tr-muted" style="font-size:11px;">当前无待发导播单。可点「⚡ 立即生成」或与策划讨论后点「🌊 应用到暗流」。</div>${inspectCdHtml}`;
    } else if (pd.status === 'armed' && c.unboxMode === 'blind' && revealedSpoilerId !== pd.id) {
      pendingHtml = `
        <div class="mkw-uc-director-card">
          <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
            <span class="mkw-uc-title">🎁 盲盒已武装 · 下一楼生效</span>
          </div>
          <div class="mkw-uc-spoiler-mask">
            已按「盲盒直注」隐藏标题与详情防剧透，下一楼发送时自动静默注入正文模型。
          </div>
          ${(() => {
            const dc = Number(pd.deferCount) || 0;
            if (dc <= 0) return '';
            if (pd.lastDeferKind === 'explicit') {
              return `<div class="tr-muted" style="font-size:10px;color:var(--tr-gold,#b45309);line-height:1.4;">⏳ 已主动顺延 ${dc} 楼${pd.lastDeferFloor ? `（第${pd.lastDeferFloor}楼` : '（'}${pd.lastDeferReason ? `AI理由：${escHtml(pd.lastDeferReason)}` : '无理由'}）</div>`;
            }
            if (pd.lastDeferKind === 'missing') {
              return `<div class="tr-muted" style="font-size:10px;color:#b45309;line-height:1.4;">⚠️ 第${pd.lastDeferFloor || '?'}楼未收到任何暗流回执（无落盘也无顺延理由，已顺延 ${dc} 楼），请留意是否未命中注入或模型漏标。</div>`;
            }
            return dc >= 2 ? `<div class="tr-muted" style="font-size:10px;color:var(--tr-gold,#b45309);">⏳ 主线较紧凑已自动顺延 ${dc} 楼，可继续等待或手动标记/丢弃。</div>` : '';
          })()}
          <div class="mkw-uc-btn-row" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;">
            <button type="button" class="tr-btn xs sec" id="mkw_uc_peek_spoiler" style="padding:0 3px;font-size:10px;min-width:0;">👁 偷看</button>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_mark_done" style="padding:0 3px;font-size:10px;min-width:0;" title="若正文已演出本幕但弱模型漏写回执，点此手动推进">✅ 落盘</button>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_disarm_pending" style="padding:0 3px;font-size:10px;min-width:0;">⏸ 草稿</button>
            <button type="button" class="tr-btn xs danger" id="mkw_uc_drop_pending" style="padding:0 3px;font-size:10px;min-width:0;">✕ 丢弃</button>
          </div>
          ${inspectCdHtml}
        </div>`;
    } else if (pd.status === 'draft') {
      pendingHtml = `
        <div class="mkw-uc-director-card is-draft">
          <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
            <span class="mkw-uc-title">👁 导播草稿（未注入，可微调）</span>
          </div>
          <input id="mkw_uc_draft_title" class="tr-input" type="text" value="${escHtml(pd.title || '')}" placeholder="暗流标题" style="height:26px;min-height:26px;font-size:11px;padding:0 6px;" />
          <textarea id="mkw_uc_draft_editor" class="tr-textarea mkw-uc-draft-editor" placeholder="可在此微调导播单，点确认后才注入酒馆下一楼...">${escHtml(pd.directorText || '')}</textarea>
          <div class="mkw-uc-btn-row">
            <button type="button" class="tr-btn xs ok" id="mkw_uc_arm_draft">✅ 确认武装</button>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_reroll_draft" ${isGeneratingDirector ? 'disabled' : ''}>🎲 重抽</button>
            <button type="button" class="tr-btn xs danger" id="mkw_uc_drop_pending">✕ 丢弃</button>
          </div>
        </div>`;
    } else {
      pendingHtml = `
        <div class="mkw-uc-director-card">
          <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
            <span class="mkw-uc-title">🎬 已武装 · ${escHtml(pd.title)}</span>
          </div>
          <div class="mkw-uc-director-text">${escHtml(pd.directorText)}</div>
          ${(() => {
            const dc = Number(pd.deferCount) || 0;
            if (dc <= 0) return '';
            if (pd.lastDeferKind === 'explicit') {
              return `<div class="tr-muted" style="font-size:10px;color:var(--tr-gold,#b45309);line-height:1.4;">⏳ 已主动顺延 ${dc} 楼${pd.lastDeferFloor ? `（第${pd.lastDeferFloor}楼` : '（'}${pd.lastDeferReason ? `AI理由：${escHtml(pd.lastDeferReason)}` : '无理由'}）</div>`;
            }
            if (pd.lastDeferKind === 'missing') {
              return `<div class="tr-muted" style="font-size:10px;color:#b45309;line-height:1.4;">⚠️ 第${pd.lastDeferFloor || '?'}楼未收到任何暗流回执（无落盘也无顺延理由，已顺延 ${dc} 楼），请留意是否未命中注入或模型漏标。</div>`;
            }
            return dc >= 2 ? `<div class="tr-muted" style="font-size:10px;color:var(--tr-gold,#b45309);">⏳ 主线较紧凑已自动顺延 ${dc} 楼，可继续等待或手动标记/丢弃。</div>` : '';
          })()}
          <div class="mkw-uc-btn-row" style="display:grid;grid-template-columns:repeat(${c.unboxMode === 'blind' ? 4 : 3},minmax(0,1fr));gap:4px;">
            ${c.unboxMode === 'blind' ? '<button type="button" class="tr-btn xs sec" id="mkw_uc_hide_spoiler" style="padding:0 3px;font-size:10px;min-width:0;">🙈 隐藏</button>' : ''}
            <button type="button" class="tr-btn xs sec" id="mkw_uc_mark_done" style="padding:0 3px;font-size:10px;min-width:0;" title="若正文已演出本幕但弱模型漏写回执，点此手动推进">✅ 落盘</button>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_disarm_pending" style="padding:0 3px;font-size:10px;min-width:0;">⏸ 草稿</button>
            <button type="button" class="tr-btn xs danger" id="mkw_uc_drop_pending" style="padding:0 3px;font-size:10px;min-width:0;">✕ 丢弃</button>
          </div>
          ${inspectCdHtml}
        </div>`;
    }

    const renderQueueBeatsHtml = (beats) => beats.map((b) => {
      const ico = b.status === 'consumed' ? '✅' : (b.status === 'injected' ? '🔥' : '⏳');
      const isMaskedBeat = c.unboxMode === 'blind' && b.status !== 'consumed' && revealedSpoilerId !== (pd?.id || '__none__');
      const beatTitle = isMaskedBeat ? '盲盒保密（下一幕揭晓）' : escHtml(b.title);
      const hasDetails = Boolean(b.summary || (!isMaskedBeat && (b.anchor || b.status === 'consumed')));
      if (!hasDetails) {
        return `<div class="mkw-uc-q-item ${b.status}">
          <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
            <span class="mkw-uc-title">${ico} 第${b.beatIndex}幕 · ${beatTitle}</span>
            ${b.status === 'pending' ? `<button type="button" class="tr-btn xs sec mkw-uc-arm-beat" data-beat-id="${escHtml(b.id)}" style="flex-shrink:0;">提前武装</button>` : ''}
          </div>
        </div>`;
      }
      return `<details class="mkw-uc-q-item ${b.status}">
        <summary class="tr-row" style="gap:4px;flex-wrap:nowrap;cursor:pointer;list-style:none;">
          <span class="mkw-uc-title" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${ico} 第${b.beatIndex}幕 · ${beatTitle}</span>
          ${b.status === 'pending' ? `<button type="button" class="tr-btn xs sec mkw-uc-arm-beat" data-beat-id="${escHtml(b.id)}" style="flex-shrink:0;">提前武装</button>` : ''}
          ${b.status === 'consumed' ? `<button type="button" class="tr-btn xs sec mkw-uc-revert-beat" data-beat-id="${escHtml(b.id)}" style="flex-shrink:0;" title="把误消费的本幕退回待发队列">↩ 退回</button>` : ''}
        </summary>
        <div style="margin-top:4px;display:flex;flex-direction:column;gap:2px;">
          ${!isMaskedBeat && b.anchor ? `<div class="tr-muted" style="font-size:10px;">锚点：${escHtml(b.anchor)}</div>` : ''}
          ${b.summary ? `<div class="tr-muted" style="font-size:10.5px;line-height:1.45;">实写：${escHtml(b.summary)}</div>` : ''}
        </div>
      </details>`;
    }).join('');

    const isArcCompleted = Boolean(st.queue && Array.isArray(st.queue.beats) && st.queue.beats.length > 0 && st.queue.beats.every((b) => b.status === 'consumed'));
    // v2.5.37: 本卷收官后上方队列直接退场，统一在下方账本/内置世界书展示（绝不占两处）
    const queueHtml = (c.mode === 'arc' && st.queue && Array.isArray(st.queue.beats) && st.queue.beats.length > 0 && !isArcCompleted)
      ? `<div class="mkw-uc-sec">
          <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
            <span class="mkw-uc-title">📜 长线卷轴：${escHtml(st.queue.title || '未命名卷轴')}</span>
            <button type="button" class="tr-btn xs sec" id="mkw_uc_reset_queue" style="flex-shrink:0;">作废队列</button>
          </div>
          <div class="mkw-uc-queue-list">
            ${renderQueueBeatsHtml(st.queue.beats)}
          </div>
        </div>`
      : '';

    const curAiFloorsForUi = countAiFloors();
    // v2.5.43: 扁平化一级卷宗列表，按「🟢进行中 → 🟡待揭晓(未揭晓/需揭晓，不计独立世态) → 🌍已定型」3档自动排序
    const unifiedVolumes = [
      ...(st.ledger.activeThreads || []).map((item) => ({ kind: 'active', item })),
      ...(st.ledger.milestones || []).map((item) => ({ kind: 'milestone', item })),
    ].filter((x) => x && x.item);

    const getVolumeTierAndBadge = (vol) => {
      const it = vol.item;
      const bStats = getThreadBeatStats(it);
      const isActiveRunning = vol.kind === 'active'
        && it.status !== 'awaiting_reveal'
        && !String(it.stage || '').includes('待揭晓');
      if (isActiveRunning) {
        const totalPlanned = (st.queue && it.arcId && it.arcId === st.queue.arcId && Array.isArray(st.queue.beats))
          ? st.queue.beats.length
          : Math.max(bStats.total, 1);
        const curDone = bStats.total;
        return {
          tier: 0,
          badgeStyle: 'background:rgba(22,163,74,0.12);border-color:rgba(22,163,74,0.38);color:#15803d;',
          badgeText: `🟢进行中 ${curDone}/${totalPlanned}`,
        };
      }
      if (bStats.pending > 0 || (bStats.total === 0 && vol.kind === 'active')) {
        const trackable = bStats.pending + bStats.revealed; // 严格不统计独立世态
        const ratio = trackable > 0 ? `(${bStats.pending}/${trackable})` : '';
        return {
          tier: 1,
          badgeStyle: 'background:rgba(217,119,6,0.12);border-color:rgba(217,119,6,0.38);color:#a16207;',
          badgeText: `🟡待揭晓${ratio}`,
        };
      }
      return {
        tier: 2,
        badgeStyle: 'background:rgba(13,148,136,0.10);border-color:rgba(13,148,136,0.32);color:var(--tr-accent);',
        badgeText: '🌍已定型',
      };
    };

    unifiedVolumes.sort((a, b) => {
      const ta = getVolumeTierAndBadge(a).tier;
      const tb = getVolumeTierAndBadge(b).tier;
      if (ta !== tb) return ta - tb;
      const tsA = Number(a.item.updatedAt || a.item.resolvedAt) || 0;
      const tsB = Number(b.item.updatedAt || b.item.resolvedAt) || 0;
      return tsB - tsA;
    });

    const ledgerHtml = `
      <div class="mkw-uc-sec">
        <div class="mkw-uc-ledger-head">
          <div class="mkw-uc-seg">
            <button type="button" class="tr-btn xs ${activeSubView === 'ledger' ? '' : 'sec'}" id="mkw_uc_tab_ledger">📒 账本(${unifiedVolumes.length})</button>
            <button type="button" class="tr-btn xs ${activeSubView === 'logs' ? '' : 'sec'}" id="mkw_uc_tab_logs">🧾 记录(${st.workLogs.length})</button>
            ${activeSubView === 'ledger' ? '<button type="button" class="tr-btn xs sec" id="mkw_uc_ledger_help_btn" style="width:20px;min-width:20px;padding:0;justify-content:center;border-radius:99px;" title="内置世界书说明">?</button>' : ''}
          </div>
          ${activeSubView === 'ledger'
            ? '<button type="button" class="tr-btn xs danger" id="mkw_uc_clear_ledger" style="margin-left:auto;flex-shrink:0;">清空</button>'
            : '<button type="button" class="tr-btn xs danger" id="mkw_uc_clear_logs" style="margin-left:auto;flex-shrink:0;">清空</button>'}
        </div>
        ${activeSubView === 'ledger' ? `
          <div id="mkw_uc_ledger_help_box" style="display:${ledgerHelpExpanded ? 'block' : 'none'};font-size:10.5px;line-height:1.45;color:var(--tr-sub);background:var(--tr-bg);border:1px solid var(--tr-bd);border-radius:6px;padding:6px 8px;">1 卷 = 1 条内置绿灯世界书。按「🟢进行中 → 🟡待揭晓(未揭晓/需揭晓，不统计独立世态) → 🌍已定型」自动排序；卷内全部待揭晓翻牌后自动沉底，无需改动独立世态。</div>
          <div class="mkw-uc-list">
            ${unifiedVolumes.length === 0
              ? '<div class="tr-muted" style="font-size:11px;padding:4px 0;">暂无长期账本与内置世界书记录。</div>'
              : ''}
            ${unifiedVolumes.map((vol) => {
              const t = vol.item;
              const kind = vol.kind;
              const metaKey = `${kind}_${t.id}`;
              const tb = getVolumeTierAndBadge(vol);
              const kws = getEffectiveKeywords(t);
              const hasBeats = Array.isArray(t.beatsLog) && t.beatsLog.length > 0;
              const isOpenAttr = openLedgerVolIds.has(t.id) ? ' open' : '';
              const beatsHtml = hasBeats
                ? `<div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                    ${t.beatsLog.map((bl) => {
                      const bm = getBeatStateMeta(normalizeBeatState(bl.beatState, bl));
                      const timeStr = [bl.floorIndex ? `第${bl.floorIndex}楼` : '', bl.storyTime ? escHtml(bl.storyTime) : ''].filter(Boolean).join(' · ');
                      return `<div style="font-size:11px;line-height:1.5;color:var(--tr-sub);padding:6px 7px;border-radius:6px;background:var(--tr-bg);border:1px solid var(--tr-bd);">
                        <div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-bottom:3px;">
                          <button type="button" class="tr-btn xs sec mkw-uc-beat-state-btn" data-kind="${kind}" data-id="${escHtml(t.id)}" data-beat="${Number(bl.beatIndex) || 1}" style="height:19px;min-height:19px;line-height:17px;padding:0 5px;font-size:9.5px;" title="点击切换该幕状态（待揭晓 → 已揭晓 → 独立世态）">${bm.icon} ${bm.label}</button>
                          <span style="font-weight:600;color:var(--tr-tx);">第${bl.beatIndex}幕《${escHtml(bl.title)}》</span>
                          ${timeStr ? `<span class="tr-muted" style="font-size:9.5px;">${timeStr}</span>` : ''}
                        </div>
                        <div>${escHtml(bl.summary)}</div>
                      </div>`;
                    }).join('')}
                  </div>`
                : '';
              return `
              <details class="mkw-uc-q-item" data-vol-kind="${kind}" data-vol-id="${escHtml(t.id)}"${isOpenAttr}>
                <summary class="tr-row" style="gap:5px;align-items:center;flex-wrap:nowrap;cursor:pointer;list-style:none;">
                  <span style="font-size:9.5px;font-weight:600;padding:1px 5px;border-radius:4px;border:1px solid var(--tr-bd);flex-shrink:0;line-height:1.25;white-space:nowrap;${tb.badgeStyle}">${escHtml(tb.badgeText)}</span>
                  <span class="mkw-uc-title" style="font-size:11.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(t.title)}</span>
                  <div style="display:flex;gap:3px;flex-shrink:0;">
                    <button type="button" class="tr-btn xs danger mkw-uc-del-thd" data-kind="${kind}" data-id="${escHtml(t.id)}">删</button>
                  </div>
                </summary>
                <div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--tr-bd);display:flex;flex-direction:column;gap:4px;">
                  ${!hasBeats && t.summary ? `<div style="font-size:11px;color:var(--tr-sub);line-height:1.5;">${escHtml(t.summary)}</div>` : ''}
                  <div class="tr-row" style="gap:4px;align-items:center;flex-wrap:nowrap;">
                    <span class="tr-muted" style="font-size:10px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">🔑 绿灯词：${escHtml(kws.join('、') || '未设置')}</span>
                    <button type="button" class="tr-btn xs sec mkw-uc-edit-meta-toggle" data-target="meta_${escHtml(metaKey)}" style="height:20px;min-height:20px;line-height:18px;padding:0 5px;font-size:9.5px;flex-shrink:0;">✏️ 编辑</button>
                  </div>
                  <div id="meta_${escHtml(metaKey)}" style="display:none;flex-direction:column;gap:4px;padding:6px;border-radius:6px;background:var(--tr-bg);border:1px dashed var(--tr-bd);">
                    <input class="tr-input mkw-uc-edit-title-in" type="text" value="${escHtml(t.title)}" placeholder="卷名" style="height:24px;min-height:24px;font-size:10.5px;padding:0 6px;" />
                    <input class="tr-input mkw-uc-edit-kw-in" type="text" value="${escHtml(kws.join('、'))}" placeholder="绿灯关键词（顿号或逗号分隔）" style="height:24px;min-height:24px;font-size:10.5px;padding:0 6px;" />
                    <div style="display:flex;justify-content:flex-end;gap:4px;">
                      <button type="button" class="tr-btn xs ok mkw-uc-save-meta-btn" data-kind="${kind}" data-id="${escHtml(t.id)}" data-box="meta_${escHtml(metaKey)}">保存</button>
                    </div>
                  </div>
                  ${beatsHtml}
                </div>
              </details>`;
            }).join('')}
          </div>
        ` : `
          <div class="tr-muted" style="font-size:10.5px;">后台自动生成、巡检与落子流水独立存放在此，不混入对话气泡。</div>
          <div class="mkw-uc-list">
            ${st.workLogs.length === 0
              ? '<div class="tr-muted" style="font-size:11px;padding:2px 0;">暂无独立工作记录。</div>'
              : st.workLogs.slice().reverse().map((log) => {
                const tm = new Date(log.ts || safeNow()).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
                const diffs = Array.isArray(log.diffItems) ? log.diffItems : [];
                const hasDiff = diffs.length > 0;
                const hasSummary = Boolean(String(log.summary || '').trim());
                if (!hasDiff && !hasSummary) {
                  return `<div class="mkw-uc-q-item" style="cursor:default;">
                    <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
                      <span class="mkw-uc-title" style="font-size:11px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(log.title)}</span>
                      <span class="tr-muted" style="font-size:10px;flex-shrink:0;">${escHtml(tm)}</span>
                      <button type="button" class="tr-btn xs danger mkw-uc-del-log" data-id="${escHtml(log.id)}" style="flex-shrink:0;">删</button>
                    </div>
                  </div>`;
                }
                const diffHtml = hasDiff
                  ? `<div style="margin-top:5px;display:flex;flex-direction:column;gap:6px;">${diffs.map((d) => {
                    const ord = `第${Number(d.beatIndex) || 1}幕`;
                    const renderSide = (label, snap, accent, bg) => {
                      if (!snap) {
                        return `<div style="padding:5px 7px;border-radius:6px;border-left:2.5px solid ${accent};background:${bg};font-size:10.5px;color:var(--tr-sub);"><b>${label}</b>：（无）</div>`;
                      }
                      const convTag = snap.isConvergence ? ' [交汇]' : '';
                      return `<div style="padding:5px 7px;border-radius:6px;border-left:2.5px solid ${accent};background:${bg};display:flex;flex-direction:column;gap:2px;">
                        <div style="font-size:10.5px;font-weight:600;color:var(--tr-txt);">${label} · 《${escHtml(snap.title || ord)}》${convTag}</div>
                        <div style="font-size:10.5px;color:var(--tr-sub);line-height:1.45;white-space:pre-wrap;word-break:break-word;">${escHtml(snap.directorText || '')}</div>
                      </div>`;
                    };
                    return `<div style="display:flex;flex-direction:column;gap:4px;">
                      <div style="font-size:10.5px;font-weight:600;color:var(--tr-accent,#2f5d50);">${ord}对比</div>
                      ${renderSide('原幕', d.before, '#9ca3af', 'rgba(156,163,175,0.08)')}
                      ${renderSide('改后', d.after, '#2f5d50', 'rgba(47,93,80,0.08)')}
                    </div>`;
                  }).join('')}</div>`
                  : '';
                return `<details class="mkw-uc-q-item">
                  <summary class="tr-row" style="gap:4px;flex-wrap:nowrap;cursor:pointer;list-style:none;">
                    <span class="mkw-uc-title" style="font-size:11px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(log.title)}</span>
                    ${hasDiff ? '<span class="tr-muted" style="font-size:10px;flex-shrink:0;">对比▾</span>' : ''}
                    <span class="tr-muted" style="font-size:10px;flex-shrink:0;">${escHtml(tm)}</span>
                    <button type="button" class="tr-btn xs danger mkw-uc-del-log" data-id="${escHtml(log.id)}" style="flex-shrink:0;">删</button>
                  </summary>
                  <div style="margin-top:4px;display:flex;flex-direction:column;gap:2px;">
                    ${hasSummary && !hasDiff ? `<div style="font-size:10.5px;color:var(--tr-sub);line-height:1.45;">${escHtml(log.summary)}</div>` : ''}
                    ${diffHtml}
                  </div>
                </details>`;
              }).join('')}
          </div>
        `}
      </div>
    `;

    const cardTakeoverHtml = cardTakeover.detected ? `
      <div class="mkw-uc-sec mkw-uc-card-takeover">
        <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
          <span class="mkw-uc-title">🪪 检测到专属角色卡</span>
          <span class="tr-pill ${cardTakeover.effective ? 'ok' : ''} mkw-uc-status-pill">${cardTakeover.effective ? '工坊接管中' : '未接管'}</span>
        </div>
        <label class="tr-chk" style="font-size:11px;line-height:1.4;display:flex;align-items:flex-start;gap:5px;">
          <input id="mkw_uc_card_takeover" type="checkbox" ${cardTakeover.playerTakeover ? 'checked' : ''} style="margin-top:2px;" />
          <span>让工坊接管本卡暗流群像<br/><span class="tr-muted" style="font-size:10px;">不勾选则由角色卡自己输出暗流群像</span></span>
        </label>
        ${cardTakeover.playerTakeover && !cardTakeover.enabled ? `
          <div class="mkw-uc-warn" style="font-size:10.5px;line-height:1.45;">已勾选接管，但工坊暗流总开关未开启；勾选不会生效。请开启上方「启用暗流导播」。</div>` : ''}
        ${!cardTakeover.playerTakeover && cardTakeover.enabled ? `
          <div class="mkw-uc-warn" style="font-size:10.5px;line-height:1.45;">
            ${c.triggerMode === 'auto'
              ? `<div>未接管：工坊暗流当前会自动生成，会与本卡自带群像双轨。请关闭工坊暗流功能，或把触发节奏改为手动生成。</div>
                 <div class="mkw-uc-btn-row" style="margin-top:3px;">
                   <button type="button" class="tr-btn xs danger" id="mkw_uc_card_takeover_off">关闭工坊暗流</button>
                   <button type="button" class="tr-btn xs sec" id="mkw_uc_card_takeover_manual">改为手动生成</button>
                 </div>`
              : `<div>未接管：工坊当前为手动生成，不会自动出暗流；手动点击「⚡生成」时仍会与本卡自带群像同时出现。建议关闭工坊暗流，或让本卡自己输出。</div>
                 <div class="mkw-uc-btn-row" style="margin-top:3px;">
                   <button type="button" class="tr-btn xs danger" id="mkw_uc_card_takeover_off">关闭工坊暗流</button>
                 </div>`}
          </div>` : ''}
        ${!cardTakeover.playerTakeover && !cardTakeover.enabled ? `
          <div class="tr-muted" style="font-size:10px;line-height:1.4;">工坊暗流已关闭，本卡自带群像运行中。</div>` : ''}
        ${cardTakeover.playerTakeover && cardTakeover.enabled && !cardTakeover.allowsTakeover ? `
          <div class="mkw-uc-warn" style="font-size:10.5px;line-height:1.45;">本卡声明不交由工坊接管，请取消勾选。</div>` : ''}
      </div>` : '';

    host.innerHTML = `
      <div class="mkw-uc-wrap">
        <div class="mkw-uc-top-row">
          <div class="mkw-uc-top-left">
            <label class="tr-chk mkw-uc-enable-lbl">
              <input id="mkw_uc_enabled" type="checkbox" ${c.enabled ? 'checked' : ''} /> 启用暗流导播
            </label>
            <button type="button" class="mkw-uc-cot-btn" id="mkw_uc_copy_cot" title="一键复制通用暗流思维链模板">📋 思维链</button>
            ${helpBtnHtml('cot')}
          </div>
          ${statusBadge}
        </div>
        ${conflictHtml}
        ${cardTakeoverHtml}

        <div class="mkw-uc-sec">
          <div class="mkw-uc-form-grid">
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>规划模式</span>${helpBtnHtml('mode')}</div>
              <select id="mkw_uc_mode" class="tr-select mkw-uc-ctrl">
                <option value="arc_5" ${c.mode === 'arc' && c.arcLength === 5 ? 'selected' : ''}>5幕长线（推荐）</option>
                <option value="arc_3" ${c.mode === 'arc' && c.arcLength === 3 ? 'selected' : ''}>3幕长线（轻快）</option>
                <option value="single" ${c.mode === 'single' ? 'selected' : ''}>单轮即时</option>
              </select>
            </div>
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>主角联动</span>${helpBtnHtml('ratio')}</div>
              <select id="mkw_uc_ratio" class="tr-select mkw-uc-ctrl">
                <option value="balanced" ${c.protagRatio === 'balanced' ? 'selected' : ''}>均衡（默认）</option>
                <option value="protag" ${c.protagRatio === 'protag' ? 'selected' : ''}>偏主角</option>
                <option value="world" ${c.protagRatio === 'world' ? 'selected' : ''}>纯世界群像</option>
              </select>
            </div>
          </div>
          <div class="mkw-uc-field-lbl" style="margin-top:2px;"><span>暗流镜头类型</span>${helpBtnHtml('lenses')}</div>
          <div class="mkw-uc-lens-grid">
            ${LENS_DEFS.map((l) => `
              <label class="mkw-uc-lens-chip ${c.lenses.includes(l.id) ? 'on' : ''}" title="${escHtml(l.desc)}">
                <input type="checkbox" class="mkw-uc-lens-chk" value="${l.id}" ${c.lenses.includes(l.id) ? 'checked' : ''} />
                <span>${escHtml(l.short)}</span>
              </label>
            `).join('')}
          </div>
        </div>

        <div class="mkw-uc-sec">
          <div class="mkw-uc-form-grid">
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>触发节奏</span></div>
              <select id="mkw_uc_trigger" class="tr-select mkw-uc-ctrl">
                <option value="auto" ${c.triggerMode === 'auto' ? 'selected' : ''}>自动（每N楼）</option>
                <option value="manual" ${c.triggerMode === 'manual' ? 'selected' : ''}>仅手动</option>
              </select>
            </div>
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>间隔楼数</span></div>
              <input id="mkw_uc_interval" class="tr-input mkw-uc-ctrl" type="number" min="1" max="30" value="${c.intervalFloors}" />
            </div>
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>开箱方式</span>${helpBtnHtml('unbox')}</div>
              <select id="mkw_uc_unbox" class="tr-select mkw-uc-ctrl">
                <option value="blind" ${c.unboxMode === 'blind' ? 'selected' : ''}>盲盒直注</option>
                <option value="preview" ${c.unboxMode === 'preview' ? 'selected' : ''}>预览导播卡</option>
              </select>
            </div>
            <div class="mkw-uc-field">
              <div class="mkw-uc-field-lbl"><span>暗流字数</span>${helpBtnHtml('wordcount')}</div>
              <select id="mkw_uc_wordcount" class="tr-select mkw-uc-ctrl">
                <option value="300-500" ${c.wordCountRange === '300-500' ? 'selected' : ''}>300-500字</option>
                <option value="500-800" ${c.wordCountRange === '500-800' ? 'selected' : ''}>500-800字</option>
                <option value="800-1200" ${c.wordCountRange === '800-1200' ? 'selected' : ''}>800-1200字</option>
                <option value="unlimited" ${c.wordCountRange === 'unlimited' ? 'selected' : ''}>不限字数</option>
              </select>
            </div>
          </div>

          ${(() => {
            const curSig = getUcEstimateSignature(c);
            const hasFreshEst = Boolean(ucCtxEstimateCache && ucCtxEstimateCache.sig === curSig);
            if (!hasFreshEst && !ucCtxEstimateInFlight) {
              ucCtxEstimateInFlight = true;
              setTimeout(() => {
                estimateUndercurrentContext({ force: false })
                  .catch(() => null)
                  .finally(() => {
                    ucCtxEstimateInFlight = false;
                    if (boundModalRef) {
                      const ucCard = boundModalRef.querySelector('#tr_uc_card');
                      if (!ucCard || ucCard.open) renderPanel(boundModalRef);
                    }
                  });
              }, 0);
            }
            const est = hasFreshEst ? ucCtxEstimateCache.data : (ucCtxEstimateCache?.data || null);
            const isAuto = (c.contextSource || 'auto') !== 'planner';
            const isWarn = Boolean(est && est.warnKind);
            let tokMainHtml = '⏱ 估算中…';
            let tokQuickHtml = '';
            if (est) {
              const tokLabel = formatUcTokens(est.totalTokens);
              if (est.warnKind === 'near_1m') {
                tokMainHtml = `⚠️ 约 ${tokLabel} tok（近1M）`;
                tokQuickHtml = '<button type="button" class="mkw-uc-tok-qbtn" id="mkw_uc_tok_quick">切到跟随策划</button>';
              } else if (est.warnKind === 'planner_empty') {
                tokMainHtml = `⚠️ 约 ${tokLabel} tok（未选书）`;
                tokQuickHtml = '<button type="button" class="mkw-uc-tok-qbtn" id="mkw_uc_tok_quick">切回自动</button>';
              } else {
                tokMainHtml = `🟢 约 ${tokLabel} tok`;
              }
            }
            const skipParts = [];
            if (est) {
              if (est.skippedVarRulesCount > 0) skipParts.push(`变量规则×${est.skippedVarRulesCount}`);
              if (est.skippedEjsBaseCount > 0) skipParts.push(`EJS底座×${est.skippedEjsBaseCount}`);
              if (est.skippedUiNoiseCount > 0) skipParts.push(`界面模板×${est.skippedUiNoiseCount}`);
              if (est.skippedBooksCount > 0) skipParts.push(`噪音书×${est.skippedBooksCount}`);
            }
            const detailHtml = est ? `
              <div class="mkw-uc-tok-grid">
                <div>• 世界书正文：${formatUcTokens(est.storyTokens)}（${est.storyEntries}条）</div>
                <div>• 数据库/总结：${formatUcTokens(est.dbTokens)}（${est.dbSummaryCount}条）</div>
                <div>• 角色卡${est.hasLiveVars ? '+实时变量' : ''}：${formatUcTokens(est.cardAndVarsTokens)}</div>
                <div>• 聊天前情：${formatUcTokens(est.chatTokens)}（${est.chatFloorsCount}楼）</div>
              </div>
              <div class="mkw-uc-tok-foot">${isAuto
                ? (skipParts.length > 0 ? `已自动排除：${skipParts.join('、')}` : '当前未命中需排除的变量规则或零输出底座。')
                : (est.keptEntries > 0 ? `按策划页已选 ${est.bookCount} 本（共 ${est.keptEntries} 条）送审。` : '策划页当前未勾选世界书，仅含角色卡与聊天。')}</div>
            ` : '<div class="mkw-uc-tok-foot">正在统计上下文构成…</div>';
            return `
          <div class="mkw-uc-subcard">
            <div class="mkw-uc-subhead">
              <div class="mkw-uc-subhead-l"><span>📚 暗流资料来源</span>${helpBtnHtml('contextsource')}</div>
            </div>
            <div class="mkw-uc-src-seg" role="group" aria-label="暗流资料来源">
              <button type="button" class="mkw-uc-src-btn ${isAuto ? 'is-on' : ''}" id="mkw_uc_src_auto">✨ 自动全盘挑选</button>
              <button type="button" class="mkw-uc-src-btn ${!isAuto ? 'is-on' : ''}" id="mkw_uc_src_planner">📌 跟随策划勾选</button>
            </div>
            <div class="mkw-uc-tok-bar ${isWarn ? 'is-warn' : ''}" id="mkw_uc_tok_bar">
              <div class="mkw-uc-tok-top" id="mkw_uc_tok_toggle" role="button" tabindex="0" title="点击展开或收起 Token 构成明细">
                <span class="mkw-uc-tok-val">${tokMainHtml}</span>
                <div class="mkw-uc-tok-right">
                  ${tokQuickHtml}
                  <span class="mkw-uc-tok-chev">${tokenBreakdownOpen ? '▴' : '▾'}</span>
                </div>
              </div>
              <div class="mkw-uc-tok-detail ${tokenBreakdownOpen ? 'is-open' : ''}" id="mkw_uc_tok_detail">${detailHtml}</div>
            </div>
          </div>`;
          })()}

          <div class="mkw-uc-subcard">
            <div class="mkw-uc-subhead">
              <div class="mkw-uc-subhead-l"><span>🎬 编排与节奏</span></div>
            </div>
            <div class="mkw-uc-sw-grid">
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">静默直跑</span>${helpBtnHtml('silent')}</div>
                <label class="mkw-uc-switch"><input id="mkw_uc_silent" type="checkbox" ${c.silentAutoRun ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
              </div>
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">智能顺延</span>${helpBtnHtml('defer')}</div>
                <label class="mkw-uc-switch"><input id="mkw_uc_defer" type="checkbox" ${c.smartDefer ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
              </div>
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">肉戏顺延</span>${helpBtnHtml('deferintimate')}</div>
                <label class="mkw-uc-switch"><input id="mkw_uc_defer_intimate" type="checkbox" ${c.deferOnIntimate ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
              </div>
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">大跳时蒙太奇</span>${helpBtnHtml('montage')}</div>
                <label class="mkw-uc-switch"><input id="mkw_uc_montage" type="checkbox" ${c.montageOnTimeSkip ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
              </div>
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">1.5N省流巡检</span>${helpBtnHtml('powersave')}</div>
                <label class="mkw-uc-switch"><input id="mkw_uc_powersave" type="checkbox" ${c.powerSaveCadence ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
              </div>
              <div class="mkw-uc-sw-item">
                <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">卷间留白</span>${helpBtnHtml('cooldown')}</div>
                <div class="mkw-uc-stepper">
                  <button type="button" class="mkw-uc-step-btn" id="mkw_uc_cooldown_minus" aria-label="减少留白轮数">−</button>
                  <input id="mkw_uc_cooldown" class="mkw-uc-step-in" type="number" min="0" max="10" step="1" value="${Number.isFinite(Number(c.arcCooldownRounds)) ? c.arcCooldownRounds : 2}" title="本卷演完后留白几轮（1轮=玩家+AI各1条）再规划新卷，推荐2轮，0为立刻续写" />
                  <button type="button" class="mkw-uc-step-btn" id="mkw_uc_cooldown_plus" aria-label="增加留白轮数">+</button>
                </div>
              </div>
            </div>
          </div>

          ${(() => {
            const advActive = [];
            if (c.physicalStrip) advActive.push('物理剥离');
            if (c.softSummaryBlock) advActive.push('软拦截');
            if (c.ledgerFactSheet !== false) advActive.push('底表常驻');
            if (c.presetCompatMode) advActive.push('强预设');
            const pillsHtml = advActive.length > 0
              ? `<span class="mkw-uc-adv-pill">已开 ${advActive.length}/4</span>${advActive.slice(0, 3).map((x) => `<span class="mkw-uc-adv-pill">${x}</span>`).join('')}`
              : '<span class="mkw-uc-adv-pill">已全关 0/4</span>';
            return `
          <div class="mkw-uc-adv-card ${advPanelOpen ? 'is-open' : ''}" id="mkw_uc_adv_card">
            <button type="button" class="mkw-uc-adv-head" id="mkw_uc_adv_toggle" aria-expanded="${advPanelOpen ? 'true' : 'false'}">
              <div class="mkw-uc-adv-head-l">
                <span class="mkw-uc-adv-title">⚙️ 底层与兼容</span>
                <span class="mkw-uc-adv-pills">${pillsHtml}</span>
              </div>
              <span class="mkw-uc-adv-chev">${advPanelOpen ? '▴' : '▾'}</span>
            </button>
            <div class="mkw-uc-adv-body">
              <div class="mkw-uc-sw-grid">
                <div class="mkw-uc-sw-item">
                  <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">历史物理剥离</span>${helpBtnHtml('strip')}</div>
                  <label class="mkw-uc-switch"><input id="mkw_uc_strip" type="checkbox" ${c.physicalStrip ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
                </div>
                <div class="mkw-uc-sw-item">
                  <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">总结软拦截</span>${helpBtnHtml('softblock')}</div>
                  <label class="mkw-uc-switch"><input id="mkw_uc_softblock" type="checkbox" ${c.softSummaryBlock ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
                </div>
                <div class="mkw-uc-sw-item">
                  <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">账本底表常驻</span>${helpBtnHtml('factsheet')}</div>
                  <label class="mkw-uc-switch"><input id="mkw_uc_factsheet" type="checkbox" ${c.ledgerFactSheet !== false ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
                </div>
                <div class="mkw-uc-sw-item">
                  <div class="mkw-uc-sw-l"><span class="mkw-uc-sw-lbl">强预设兼容</span>${helpBtnHtml('presetcompat')}</div>
                  <label class="mkw-uc-switch"><input id="mkw_uc_presetcompat" type="checkbox" ${c.presetCompatMode ? 'checked' : ''} /><span class="mkw-uc-switch-track"></span></label>
                </div>
              </div>
            </div>
          </div>`;
          })()}

          ${(() => {
            const curWbBook = getExternalWorldbookName();
            const hasScanKnown = Boolean(curWbBook && extWbExistCache.has(curWbBook));
            if (curWbBook && !hasScanKnown) {
              setTimeout(() => { scanCurrentCardExternalWorldbook({ triggerRender: true }).catch(() => {}); }, 0);
            }
            const bookExists = Boolean(curWbBook && extWbExistCache.get(curWbBook) === true);
            const cardWbOn = bookExists && isExtWbEnabledForBook(curWbBook, c);
            let wbBtnCls = 'is-absent';
            let wbBtnLabel = '📘建世界书';
            let wbBtnTitle = curWbBook ? `为当前角色卡新建暗流世界书「${curWbBook}」（仅作用于本卡，切卡绝不自动新建）` : '请先进入角色卡聊天后再创建暗流世界书';
            let promptModeDesc = '内置底表直注';
            if (curWbBook && !hasScanKnown) {
              wbBtnLabel = '📘扫描中';
              wbBtnTitle = '正在扫描当前角色卡是否已有暗流世界书…';
            } else if (bookExists && cardWbOn) {
              wbBtnCls = 'is-on';
              wbBtnLabel = '📗世界书·开';
              wbBtnTitle = `当前卡已启用外挂世界书「${curWbBook}」（正文仅发回执ID去重）；点击切换为关闭并切回内置底表`;
              promptModeDesc = c.enabled ? '外挂世界书（已去重）' : '外挂世界书（待总开关开启）';
            } else if (bookExists && !cardWbOn) {
              wbBtnCls = 'is-off';
              wbBtnLabel = '📙世界书·关';
              wbBtnTitle = `当前卡已存在「${curWbBook}」但处于关闭状态（当前走内置底表直注）；点击重新启用`;
              promptModeDesc = '内置底表直注（世界书已关）';
            }
            const showConfirm = Boolean(curWbBook && !bookExists && pendingWbCreateConfirmBook === curWbBook);
            return `
          <div class="mkw-uc-act-grid">
            <button type="button" class="tr-btn xs ${isGeneratingDirector ? 'danger' : 'ok'} mkw-uc-act-btn" id="mkw_uc_gen_now" title="${isGeneratingDirector ? '点击终止当前暗流生成' : '立即生成暗流导播'}">${isGeneratingDirector ? '⏹终止' : '⚡生成'}</button>
            <button type="button" class="tr-btn xs sec mkw-uc-act-btn" id="mkw_uc_discuss_btn" title="在策划对话框中与阿辞讨论暗流方向">💬策划</button>
            <button type="button" class="tr-btn xs sec mkw-uc-act-btn" id="mkw_uc_test_inj" title="测试暗流注入通道与事件监听状态">🧪通道</button>
            <button type="button" class="tr-btn xs sec mkw-uc-act-btn mkw-uc-wb-btn ${wbBtnCls}" id="mkw_uc_wb_smart_btn" data-wb-book="${escHtml(curWbBook)}" data-wb-exists="${bookExists ? '1' : '0'}" data-wb-on="${cardWbOn ? '1' : '0'}" title="${escHtml(wbBtnTitle)}">${wbBtnLabel}</button>
            ${helpBtnHtml('wb')}
          </div>
          ${showConfirm ? `
          <div class="mkw-uc-wb-confirm" id="mkw_uc_wb_confirm_box">
            <div>📘 将仅为当前角色卡新建 60 槽位暗流世界书 <b>「${escHtml(curWbBook)}」</b> 并自动启用；其他角色卡不受影响，切卡也绝不会自动建书。</div>
            <div class="mkw-uc-wb-confirm-acts">
              <button type="button" class="tr-btn xs sec" id="mkw_uc_wb_confirm_cancel">取消</button>
              <button type="button" class="tr-btn xs ok" id="mkw_uc_wb_confirm_create">✅ 确认创建</button>
            </div>
          </div>` : ''}
          <div class="tr-muted" style="font-size:10px;line-height:1.35;">
            当前卡：${escHtml((typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo()?.name : '') || '当前存档')} · 发词：${promptModeDesc} · 通道：${caps.hasSetExt ? '✅ setExtensionPrompt' : (caps.hasHelperInject ? '✅ injectPrompts' : '⚠️ 兜底')} · 监听：${caps.hasEventSource || caps.hasEventOn ? '✅' : '⚠️'}
          </div>`;
          })()}
        </div>

        <div class="mkw-uc-sec">${pendingHtml}</div>
        ${queueHtml}
        ${ledgerHtml}
      </div>
    `;

    bindPanelEvents(host, modal, conflicts);
  }

  function bindPanelEvents(host, modal, conflicts) {
    // 问号「?」就近弹出浮层气泡（紧贴被点击按钮正下方/正上方，防溢边，手机指哪看哪）
    const doc = modal?.ownerDocument || document;
    let activeHelpCleanup = null;
    const closeHelpPopover = () => {
      if (typeof activeHelpCleanup === 'function') {
        const cleanupFn = activeHelpCleanup;
        activeHelpCleanup = null;
        try { cleanupFn(); } catch {}
      }
      const old = doc.getElementById('mkw_uc_help_popover');
      if (old) old.remove();
    };
    host.querySelectorAll('.mkw-uc-help').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const k = btn.getAttribute('data-help-key') || '';
        const txt = HELP_TIPS[k];
        if (!txt) return;
        const existing = doc.getElementById('mkw_uc_help_popover');
        if (existing && existing.dataset.helpKey === k) {
          closeHelpPopover();
          return;
        }
        closeHelpPopover();

        const pop = doc.createElement('div');
        pop.id = 'mkw_uc_help_popover';
        pop.className = 'mkw-uc-popover';
        pop.dataset.helpKey = k;
        pop.innerHTML = `<span style="flex:1;white-space:pre-line;">💡 ${escHtml(txt)}</span><button type="button" class="mkw-uc-help-close" aria-label="关闭说明">✕</button>`;
        pop.style.visibility = 'hidden';
        (modal || doc.body).appendChild(pop);

        const btnRect = btn.getBoundingClientRect();
        const modalRect = modal ? modal.getBoundingClientRect() : { left: 8, right: window.innerWidth - 8, top: 8, bottom: window.innerHeight - 8 };
        const popRect = pop.getBoundingClientRect();
        const pad = 10;
        const minL = Math.max(pad, modalRect.left + pad);
        const maxL = Math.max(minL, Math.min(window.innerWidth - pad, modalRect.right - pad) - popRect.width);
        const left = Math.min(maxL, Math.max(minL, btnRect.left + btnRect.width / 2 - popRect.width / 2));

        const spaceBelow = Math.min(window.innerHeight - pad, modalRect.bottom - pad) - btnRect.bottom;
        const top = spaceBelow >= popRect.height + 10
          ? btnRect.bottom + 6
          : Math.max(Math.max(pad, modalRect.top + pad), btnRect.top - popRect.height - 6);

        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
        pop.style.visibility = 'visible';

        pop.querySelector('.mkw-uc-help-close')?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeHelpPopover();
        });
        const scrollArea = modal?.querySelector('#tr_wb_panel_body');
        let outsideTimer = null;
        let onScroll = null;
        const onOutside = (ev) => {
          if (!pop.isConnected) { closeHelpPopover(); return; }
          if (pop.contains(ev.target) || ev.target === btn) return;
          closeHelpPopover();
        };
        outsideTimer = setTimeout(() => {
          outsideTimer = null;
          if (pop.isConnected) doc.addEventListener('click', onOutside, true);
        }, 0);
        if (scrollArea) {
          onScroll = () => { closeHelpPopover(); };
          scrollArea.addEventListener('scroll', onScroll, { passive: true });
        }
        activeHelpCleanup = () => {
          if (outsideTimer) { clearTimeout(outsideTimer); outsideTimer = null; }
          doc.removeEventListener('click', onOutside, true);
          if (scrollArea && onScroll) scrollArea.removeEventListener('scroll', onScroll);
        };
      });
    });

    host.querySelector('#mkw_uc_enabled')?.addEventListener('change', (e) => {
      updateConfig((d) => { d.enabled = Boolean(e.target.checked); return d; });
      notifyToast(e.target.checked ? '🌊 已启用暗流双视角导播' : '⏸ 已暂停暗流导播并清空注入槽');
    });
    host.querySelector('#mkw_uc_card_takeover')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      const tk = getCardTakeoverState();
      const key = String(tk.prefKey || '');
      if (!key) return;
      updateConfig((d) => {
        d.cardTakeoverPrefs = { ...(d.cardTakeoverPrefs || {}), [key]: checked };
        if (checked) d.enabled = true;
        return d;
      });
      renderPanel(modal);
      notifyToast(checked ? '🌊 已让工坊接管本卡暗流群像' : '📜 已取消接管；本卡自带群像将接管');
    });
    host.querySelector('#mkw_uc_card_takeover_off')?.addEventListener('click', () => {
      updateConfig((d) => { d.enabled = false; return d; });
      renderPanel(modal);
      notifyToast('⏸ 已关闭工坊暗流；本卡自带群像接管');
    });
    host.querySelector('#mkw_uc_card_takeover_manual')?.addEventListener('click', () => {
      updateConfig((d) => { d.triggerMode = 'manual'; return d; });
      renderPanel(modal);
      notifyToast('🖐 已改为手动生成；工坊不会自动出暗流');
    });
    host.querySelector('#mkw_uc_copy_cot')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      let ok = false;
      try {
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(UNIVERSAL_COT_SNIPPET);
          ok = true;
        }
      } catch {}
      if (!ok) {
        try {
          const ta = doc.createElement('textarea');
          ta.value = UNIVERSAL_COT_SNIPPET;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          doc.body.appendChild(ta);
          ta.select();
          ok = doc.execCommand('copy');
          ta.remove();
        } catch {}
      }
      if (btn) {
        btn.classList.add('is-copied');
        btn.textContent = '✅ 已复制';
        setTimeout(() => {
          if (btn.isConnected) {
            btn.classList.remove('is-copied');
            btn.textContent = '📋 思维链';
          }
        }, 1500);
      }
      notifyToast(ok ? '📋 已复制通用暗流思维链，可手动贴入主预设或找「统筹」缝合' : '⚠️ 当前环境不支持剪贴板，请点问号或找「统筹」获取');
    });
    host.querySelector('#mkw_uc_collapse_conflict')?.addEventListener('click', () => {
      updateConfig((d) => { d.ignoredConflictHash = conflicts.hash || 'ignored'; return d; });
      notifyToast('📌 已收起预设冲突提醒，随时可点顶部小标签重新展开');
    });
    host.querySelector('#mkw_uc_expand_conflict')?.addEventListener('click', () => {
      updateConfig((d) => { d.ignoredConflictHash = ''; return d; });
    });
    host.querySelector('#mkw_uc_goto_preset_studio')?.addEventListener('click', () => {
      const allConflictNames = [...(conflicts.classA || []), ...(conflicts.classB || [])];
      const listTxt = allConflictNames.length ? allConflictNames.map((n) => `《${n}》`).join('、') : '疑似冲突条目';
      const promptMsg = `暗流模块检测到当前主预设中存在可能冲突的条目：${listTxt}。请帮我具体排查它们是否会与暗流的双视角/群像机制冲突，并给我「改为兼容暗流写法」或「直接关闭对应条目」的处理建议。`;
      const presetTab = modal?.querySelector?.('.tr-tab[data-tab="preset"]');
      if (presetTab && !presetTab.classList.contains('active')) {
        presetTab.click();
      }
      const fillInput = () => {
        const psIn = modal?.querySelector?.('#mkw_ps_input') || document.querySelector('#mkw_ps_input');
        if (psIn) {
          psIn.value = promptMsg;
          psIn.focus();
          try { psIn.dispatchEvent(new Event('input', { bubbles: true })); } catch {}
          notifyToast('⚙️ 已切至统筹并填入冲突条目，可直接发送排查');
        } else {
          notifyToast('⚙️ 已切至统筹页，请让统筹排查：' + listTxt);
        }
      };
      setTimeout(fillInput, 80);
    });
    host.querySelector('#mkw_uc_mode')?.addEventListener('change', (e) => {
      const v = String(e.target.value || 'arc_5');
      updateConfig((d) => {
        if (v === 'single') { d.mode = 'single'; }
        else { d.mode = 'arc'; d.arcLength = v === 'arc_3' ? 3 : 5; }
        return d;
      });
    });
    host.querySelector('#mkw_uc_ratio')?.addEventListener('change', (e) => {
      updateConfig((d) => { d.protagRatio = e.target.value; return d; });
    });
    host.querySelectorAll('.mkw-uc-lens-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const picked = Array.from(host.querySelectorAll('.mkw-uc-lens-chk:checked')).map((el) => el.value);
        if (picked.length === 0) {
          chk.checked = true;
          notifyToast('至少保留 1 种群像镜头类型');
          return;
        }
        updateConfig((d) => { d.lenses = picked; return d; });
      });
    });
    host.querySelector('#mkw_uc_trigger')?.addEventListener('change', (e) => {
      updateConfig((d) => { d.triggerMode = e.target.value; return d; });
    });
    host.querySelector('#mkw_uc_interval')?.addEventListener('change', (e) => {
      updateConfig((d) => { d.intervalFloors = Number(e.target.value) || 4; return d; });
    });
    host.querySelector('#mkw_uc_unbox')?.addEventListener('change', (e) => {
      revealedSpoilerId = '';
      updateConfig((d) => { d.unboxMode = e.target.value; return d; });
      notifyToast(e.target.value === 'blind' ? '🎁 已切换「盲盒直注」：默认自动武装并遮罩防剧透' : '👁 已切换「预览导播卡」：默认自动武装并明文展示（需修改可随时点「⏸ 草稿」）');
    });
    host.querySelector('#mkw_uc_wordcount')?.addEventListener('change', (e) => {
      updateConfig((d) => { d.wordCountRange = e.target.value; return d; });
    });
    const bindBool = (id, key, rerenderAfter = false) => {
      host.querySelector(id)?.addEventListener('change', (e) => {
        updateConfig((d) => { d[key] = Boolean(e.target.checked); return d; });
        if (rerenderAfter) renderPanel(modal);
      });
    };
    const setContextSourceMode = (nextMode) => {
      const normalized = nextMode === 'planner' ? 'planner' : 'auto';
      if (getConfig().contextSource === normalized) return;
      updateConfig((d) => { d.contextSource = normalized; return d; });
      ucCtxEstimateCache = null;
      notifyToast(normalized === 'auto' ? '✨ 暗流资料已切为「自动全盘挑选」' : '📌 暗流资料已切为「跟随策划勾选」');
      renderPanel(modal);
    };
    host.querySelector('#mkw_uc_src_auto')?.addEventListener('click', () => setContextSourceMode('auto'));
    host.querySelector('#mkw_uc_src_planner')?.addEventListener('click', () => setContextSourceMode('planner'));
    host.querySelector('#mkw_uc_tok_toggle')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'mkw_uc_tok_quick') return;
      tokenBreakdownOpen = !tokenBreakdownOpen;
      renderPanel(modal);
    });
    host.querySelector('#mkw_uc_tok_quick')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = getConfig().contextSource === 'planner' ? 'planner' : 'auto';
      setContextSourceMode(cur === 'auto' ? 'planner' : 'auto');
    });
    host.querySelector('#mkw_uc_adv_toggle')?.addEventListener('click', () => {
      advPanelOpen = !advPanelOpen;
      renderPanel(modal);
    });
    const stepCooldown = (delta) => {
      const inp = host.querySelector('#mkw_uc_cooldown');
      if (!inp) return;
      const curV = Number.isFinite(Number(inp.value)) ? Math.round(Number(inp.value)) : 2;
      const nextV = Math.max(0, Math.min(10, curV + delta));
      if (nextV === curV) return;
      inp.value = String(nextV);
      inp.dispatchEvent(new Event('change'));
    };
    host.querySelector('#mkw_uc_cooldown_minus')?.addEventListener('click', () => stepCooldown(-1));
    host.querySelector('#mkw_uc_cooldown_plus')?.addEventListener('click', () => stepCooldown(1));
    bindBool('#mkw_uc_silent', 'silentAutoRun');
    bindBool('#mkw_uc_defer', 'smartDefer');
    bindBool('#mkw_uc_montage', 'montageOnTimeSkip');
    bindBool('#mkw_uc_powersave', 'powerSaveCadence');
    host.querySelector('#mkw_uc_cooldown')?.addEventListener('change', (e) => {
      const prevV = Number.isFinite(Number(getConfig().arcCooldownRounds)) ? Math.max(0, Math.round(Number(getConfig().arcCooldownRounds))) : 2;
      const v = Math.max(0, Math.min(10, Math.round(Number(e.target.value) || 0)));
      e.target.value = String(v);
      updateConfig((d) => { d.arcCooldownRounds = v; return d; });
      // v2.5.46: 若当前正处于收官留白倒计时中，立刻按新轮数重算目标楼层并刷新下方提示小字
      const st = getScopeState();
      if (st?.floorState && Number(st.floorState.cooldownUntilFloor) > 0) {
        const curAi = countAiFloors();
        const baseStart = Number(st.floorState.cooldownStartFloor) > 0
          ? Number(st.floorState.cooldownStartFloor)
          : Math.max(0, Number(st.floorState.cooldownUntilFloor) - prevV);
        if (v === 0) {
          st.floorState.cooldownUntilFloor = 0;
          st.floorState.cooldownStartFloor = 0;
        } else {
          st.floorState.cooldownStartFloor = baseStart;
          st.floorState.cooldownUntilFloor = Math.max(curAi, baseStart + v);
        }
        saveScopeState(st);
        emitChanged({ reason: 'cooldown_change', cooldownUntilFloor: st.floorState.cooldownUntilFloor });
      }
      notifyToast(v === 0 ? '卷间留白已设为 0（收官即续）' : `卷间留白已设为 ${v} 轮（推荐 2 轮）`);
    });
    host.querySelector('#mkw_uc_strip')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      updateConfig((d) => { d.physicalStrip = checked; return d; });
      if (checked) {
        const moved = migrateLegacyUndercurrentsInChat();
        scheduleBeautifyDom(true, 100);
        notifyToast(moved > 0 ? `🔒 已开启物理剥离，已将 ${moved} 楼历史暗流移入隐藏区（模型与插件不可读）` : '🔒 已开启历史物理剥离（模型与插件不可读）');
      } else {
        const restored = restoreDetachedUndercurrentsInChat();
        scheduleBeautifyDom(true, 100);
        notifyToast(restored > 0 ? `🔓 已关闭物理剥离，已将 ${restored} 楼历史暗流原位还原回正文（模型与插件可读）` : '🔓 已关闭历史物理剥离（模型与插件可读）');
      }
      renderPanel(modal);
    });
    bindBool('#mkw_uc_softblock', 'softSummaryBlock', true);
    bindBool('#mkw_uc_factsheet', 'ledgerFactSheet', true);
    bindBool('#mkw_uc_presetcompat', 'presetCompatMode', true);
    bindBool('#mkw_uc_defer_intimate', 'deferOnIntimate');
    host.querySelector('#mkw_uc_wb_smart_btn')?.addEventListener('click', async () => {
      const curBook = getExternalWorldbookName();
      if (!curBook) {
        notifyToast('⚠️ 请先进入具体角色卡聊天后再管理暗流世界书');
        return;
      }
      const scan = await scanCurrentCardExternalWorldbook({ force: true, triggerRender: false });
      if (!scan.exists) {
        pendingWbCreateConfirmBook = pendingWbCreateConfirmBook === curBook ? '' : curBook;
        renderPanel(modal);
        return;
      }
      pendingWbCreateConfirmBook = '';
      const nextOn = !isExtWbEnabledForBook(curBook, getConfig());
      updateConfig((d) => {
        d.extWbCardPrefs = { ...(d.extWbCardPrefs || {}), [curBook]: nextOn };
        return d;
      });
      syncExternalWorldbookMirror({ force: true, notify: true }).catch(() => {});
    });
    host.querySelector('#mkw_uc_wb_confirm_cancel')?.addEventListener('click', () => {
      pendingWbCreateConfirmBook = '';
      renderPanel(modal);
    });
    host.querySelector('#mkw_uc_wb_confirm_create')?.addEventListener('click', async () => {
      const curBook = getExternalWorldbookName();
      if (!curBook) return;
      pendingWbCreateConfirmBook = '';
      updateConfig((d) => {
        d.extWbCardPrefs = { ...(d.extWbCardPrefs || {}), [curBook]: true };
        return d;
      });
      await syncExternalWorldbookMirror({ force: true, allowCreate: true, notify: true }).catch(() => {});
      renderPanel(modal);
    });

    host.querySelector('#mkw_uc_gen_now')?.addEventListener('click', () => {
      if (isGeneratingDirector) {
        abortDirectorGeneration('manual');
        return;
      }
      revealedSpoilerId = '';
      if (!getConfig().enabled) updateConfig((d) => { d.enabled = true; return d; });
      generateUndercurrentDirective({ triggerSource: 'manual', isInspect: false });
    });
    host.querySelector('#mkw_uc_test_inj')?.addEventListener('click', () => {
      const caps = detectInjectionCapabilities();
      const inj = syncInjectionChannel();
      const readyCh = caps.hasSetExt ? 'setExtensionPrompt就绪(当前无待发幕)' : (caps.hasHelperInject ? 'TavernHelper.injectPrompts就绪(当前无待发幕)' : '钩子兜底就绪');
      notifyToast(`🧪 监听:${caps.hasEventSource || caps.hasEventOn ? '正常' : '未就绪'} | 通道:${inj.injected ? inj.channel : readyCh}`);
    });
    host.querySelector('#mkw_uc_discuss_btn')?.addEventListener('click', () => {
      const inp = modal?.querySelector('#tr_user_input');
      if (inp) {
        if (!String(inp.value || '').trim()) {
          inp.value = '结合当前剧情进度和世界书设定，帮我盘一盘接下来适合埋的暗流剧情和伏笔吧。等我们定好方向，你再帮我出可直接应用的暗流导播单。';
        }
        // 手机端自动收起顶部折叠面板，方便直接编辑或发送
        if (modal?.classList.contains('ws-compact')) {
          const panel = modal.querySelector('#tr_wb_panel');
          if (panel?.classList.contains('is-open')) {
            modal.querySelector('#tr_wb_panel_toggle')?.click();
          }
        }
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch {}
      }
      notifyToast('💬 已填入开场话术，可直接发送或补充想法；定稿出单后将自动显示「🌊 应用到暗流」');
    });

    host.querySelector('#mkw_uc_peek_spoiler')?.addEventListener('click', () => {
      const st = getScopeState();
      if (st.pendingDirective) {
        revealedSpoilerId = st.pendingDirective.id;
        renderPanel(modal);
      }
    });
    host.querySelector('#mkw_uc_hide_spoiler')?.addEventListener('click', () => {
      revealedSpoilerId = '';
      renderPanel(modal);
    });
    host.querySelector('#mkw_uc_arm_draft')?.addEventListener('click', () => {
      const st = getScopeState();
      if (st.pendingDirective) {
        const editedTitle = String(host.querySelector('#mkw_uc_draft_title')?.value || '').trim();
        const editedText = String(host.querySelector('#mkw_uc_draft_editor')?.value || '').trim();
        if (editedTitle) st.pendingDirective.title = editedTitle.slice(0, 48);
        if (editedText) st.pendingDirective.directorText = editedText;
        st.pendingDirective.status = 'armed';
        if (st.queue && Array.isArray(st.queue.beats)) {
          const b = st.queue.beats.find((x) => x.id === st.pendingDirective.id);
          if (b) {
            if (editedTitle) b.title = st.pendingDirective.title;
            if (editedText) b.directorText = editedText;
            b.status = 'injected';
          }
        }
        saveScopeState(st);
        const inj = syncInjectionChannel();
        emitChanged({ reason: 'arm_draft' });
        notifyToast(`🔥 已确认武装，将在下一楼静默注入（${inj.channel}）`);
      }
    });
    host.querySelector('#mkw_uc_reroll_draft')?.addEventListener('click', () => {
      revealedSpoilerId = '';
      generateUndercurrentDirective({ triggerSource: 'manual', isInspect: false });
    });
    host.querySelector('#mkw_uc_mark_done')?.addEventListener('click', () => {
      if (markPendingConsumedManually()) {
        notifyToast('✅ 已手动标记本幕落盘，队列已推进');
      }
    });
    host.querySelector('#mkw_uc_disarm_pending')?.addEventListener('click', () => {
      const st = getScopeState();
      if (st.pendingDirective) {
        st.pendingDirective.status = 'draft';
        if (st.queue && Array.isArray(st.queue.beats)) {
          const mb = st.queue.beats.find((b) => b.id === st.pendingDirective.id || b.beatIndex === st.pendingDirective.beatIndex);
          if (mb && mb.status !== 'consumed') mb.status = 'pending';
        }
        saveScopeState(st);
        clearInjectionChannel();
        emitChanged({ reason: 'disarm' });
        notifyToast('⏸ 已暂撤注入，转为草稿可自由编辑');
      }
    });
    host.querySelector('#mkw_uc_drop_pending')?.addEventListener('click', (e) => {
      handleDoubleConfirm('drop_pending', e.currentTarget, () => {
        const st = getScopeState();
        st.pendingDirective = null;
        revealedSpoilerId = '';
        saveScopeState(st);
        clearInjectionChannel();
        emitChanged({ reason: 'drop_pending' });
        notifyToast('🗑 已丢弃当前待发幕');
      }, '⚠️ 确认丢弃当前待发暗流？4 秒内再次点击确认');
    });
    host.querySelector('#mkw_uc_reset_queue')?.addEventListener('click', (e) => {
      handleDoubleConfirm('reset_queue', e.currentTarget, () => {
        const st = getScopeState();
        st.queue = null;
        st.pendingDirective = null;
        if (st.floorState) st.floorState.cooldownUntilFloor = 0;
        revealedSpoilerId = '';
        saveScopeState(st);
        clearInjectionChannel();
        emitChanged({ reason: 'reset_queue' });
        notifyToast('🔄 已作废当前长线队列（长期账本已保留）');
      }, '⚠️ 确认作废当前长线卷轴队列？4 秒内再次点击确认');
    });
    host.querySelectorAll('.mkw-uc-revert-beat').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const beatId = btn.getAttribute('data-beat-id');
        if (revertConsumedBeatToPending(beatId)) {
          notifyToast('↩ 已将该幕退回待发队列，下一楼将继续演绎');
        }
      });
    });
    host.querySelectorAll('.mkw-uc-arm-beat').forEach((btn) => {
      btn.addEventListener('click', () => {
        const beatId = btn.getAttribute('data-beat-id');
        const st = getScopeState();
        const beat = st.queue?.beats?.find((b) => b.id === beatId);
        if (beat) {
          armBeatAsPending(st, beat, st.queue, 'explicit_arm');
          saveScopeState(st);
          syncInjectionChannel();
          emitChanged({ reason: 'arm_beat' });
          notifyToast(`🔥 已将第${beat.beatIndex}幕《${beat.title}》武装至下一楼`);
        }
      });
    });

    host.querySelector('#mkw_uc_tab_ledger')?.addEventListener('click', () => {
      activeSubView = 'ledger';
      renderPanel(modal);
    });
    host.querySelector('#mkw_uc_tab_logs')?.addEventListener('click', () => {
      activeSubView = 'logs';
      renderPanel(modal);
    });
    host.querySelector('#mkw_uc_ledger_help_btn')?.addEventListener('click', () => {
      ledgerHelpExpanded = !ledgerHelpExpanded;
      const box = host.querySelector('#mkw_uc_ledger_help_box');
      if (box) box.style.display = ledgerHelpExpanded ? 'block' : 'none';
    });
    host.querySelectorAll('details.mkw-uc-q-item[data-vol-id]').forEach((det) => {
      det.addEventListener('toggle', () => {
        const vid = det.getAttribute('data-vol-id');
        if (!vid) return;
        if (det.open) openLedgerVolIds.add(vid);
        else openLedgerVolIds.delete(vid);
      });
    });
    host.querySelectorAll('.mkw-uc-beat-state-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const kind = btn.getAttribute('data-kind') || 'active';
        const id = btn.getAttribute('data-id');
        const beatNo = Number(btn.getAttribute('data-beat'));
        const res = toggleLedgerBeatState(kind, id, beatNo);
        if (res) {
          const m = getBeatStateMeta(res.next);
          if (res.moved === 'archived') {
            notifyToast(`🌍 第${beatNo}幕已切换为「${m.label}」，本卷已无待揭晓幕，自动归入内置世界书`);
          } else if (res.moved === 'reopened') {
            notifyToast(`🟡 第${beatNo}幕已切回「待揭晓」，本卷已重新激活回账本`);
          } else {
            notifyToast(`${m.icon} 第${beatNo}幕已切换为「${m.label}」`);
          }
        }
      });
    });
    host.querySelectorAll('.mkw-uc-edit-meta-toggle').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const boxId = btn.getAttribute('data-target');
        const box = boxId ? host.querySelector(`#${CSS.escape ? CSS.escape(boxId) : boxId}`) : null;
        if (box) box.style.display = box.style.display === 'none' ? 'flex' : 'none';
      });
    });
    host.querySelectorAll('.mkw-uc-save-meta-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const kind = btn.getAttribute('data-kind') || 'active';
        const id = btn.getAttribute('data-id');
        const boxId = btn.getAttribute('data-box');
        const box = boxId ? host.querySelector(`#${CSS.escape ? CSS.escape(boxId) : boxId}`) : null;
        if (!box) return;
        const newTitle = box.querySelector('.mkw-uc-edit-title-in')?.value || '';
        const newKws = box.querySelector('.mkw-uc-edit-kw-in')?.value || '';
        if (updateLedgerEntryMeta(kind, id, { title: newTitle, keywords: newKws })) {
          notifyToast('✅ 已保存卷名与绿灯触发词');
        }
      });
    });
    host.querySelectorAll('.mkw-uc-resolve-thd').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tid = btn.getAttribute('data-id');
        handleDoubleConfirm(`resolve_thd_${tid}`, btn, () => {
          if (resolveLedgerThread(tid)) {
            syncInjectionChannel();
            notifyToast('🏁 已移入已结案里程碑（可在里程碑中随时重开）');
          }
        });
      });
    });
    host.querySelectorAll('.mkw-uc-reopen-ms').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (reopenLedgerMilestone(btn.getAttribute('data-id'))) {
          notifyToast('🔄 已从里程碑重开为活跃暗线');
        }
      });
    });
    host.querySelectorAll('.mkw-uc-del-thd').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.getAttribute('data-kind');
        const id = btn.getAttribute('data-id');
        handleDoubleConfirm(`del_thd_${id}`, btn, () => {
          deleteLedgerItem(kind, id);
          notifyToast('🗑 已删除该条账本记录');
        }, '⚠️ 确认删除该条长期账本记录？4 秒内再次点击确认');
      });
    });
    host.querySelector('#mkw_uc_clear_ledger')?.addEventListener('click', (e) => {
      handleDoubleConfirm('ledger', e.currentTarget, () => {
        clearLedgerByPlayer();
      }, '⚠️ 长期账本珍贵，4 秒内再次点击「再点确认」清空');
    });
    host.querySelectorAll('.mkw-uc-del-log').forEach((btn) => {
      btn.addEventListener('click', () => {
        const logId = btn.getAttribute('data-id');
        handleDoubleConfirm(`del_log_${logId}`, btn, () => {
          if (deleteWorkLog(logId)) {
            notifyToast('🗑 已删除该条暗流记录');
          }
        }, '⚠️ 确认删除该条暗流记录？4 秒内再次点击确认');
      });
    });
    host.querySelector('#mkw_uc_clear_logs')?.addEventListener('click', (e) => {
      handleDoubleConfirm('logs', e.currentTarget, () => {
        clearWorkLogsByPlayer();
      }, '⚠️ 确认清空独立暗流工作记录？4 秒内再次点击确认');
    });
  }

  function bindModal(modal) {
    boundModalRef = modal;
    bindWbPanelResizer(modal);
    if (typeof busUnsub === 'function') {
      try { busUnsub(); } catch {}
      busUnsub = null;
    }
    if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
      busUnsub = MKW_EventBus.on('undercurrent:changed', () => {
        if (!boundModalRef || !boundModalRef.isConnected) return;
        const ucCard = boundModalRef.querySelector('#tr_wb_uc_card');
        if (ucCard?.open) renderPanel(boundModalRef);
        try { if (typeof syncWorkbenchShellSummary === 'function') syncWorkbenchShellSummary(boundModalRef); } catch {}
      });
    }
    renderPanel(modal);
  }

  function init() {
    if (initialized) return;
    initialized = true;
    currentScopeKey = getScopeKey();
    getConfig();
    bindHostListeners();
    hydrateFromIdb(currentScopeKey).catch(() => {});
    syncInjectionChannel();
    installCardBridge();
    emitCardBridgeState('init');
    setTimeout(beautifyUndercurrentInDom, 300);
  }

  function resetMemoryCache() {
    ucCfg = null;
    scopeStateCache.clear();
    clearInjectionChannel();
    invalidateCardBridgeCache();
    emitCardBridgeState('config');
    emitChanged({ reason: 'wipe_reset' });
  }

  // ==================== 暗流巡检/后台导播悬浮胶囊（智能避让自动诊断胶囊） ====================
  const UC_PILL_ID = 'mkw_uc_float_pill';
  const UC_PILL_STYLE_ID = 'mkw_uc_float_pill_style';
  let ucPillHideTimer = null;
  let ucPillGuardTimer = null;

  function ensureUcPillStyle(doc) {
    if (!doc || !doc.head || doc.getElementById(UC_PILL_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = UC_PILL_STYLE_ID;
    style.textContent = `
      #${UC_PILL_ID} {
        position: fixed;
        z-index: 2147482900;
        left: 50%;
        top: 68px;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 30px;
        padding: 0 8px 0 12px;
        border-radius: 999px;
        border: 1px solid rgba(56, 189, 248, 0.45);
        background: rgba(15, 23, 42, 0.92);
        color: #f8fafc;
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        white-space: nowrap;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
        cursor: pointer;
        user-select: none;
        transition: opacity 0.2s ease, top 0.18s ease, left 0.18s ease, transform 0.18s ease;
        max-width: calc(100vw - 24px);
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #${UC_PILL_ID}.is-hidden { opacity: 0; pointer-events: none; transform: translateX(-50%) translateY(-6px); }
      #${UC_PILL_ID}.is-success { border-color: rgba(52, 211, 153, 0.65); }
      #${UC_PILL_ID}.is-error { border-color: rgba(248, 113, 113, 0.7); }
      #${UC_PILL_ID} .mkw-uc-pill-dot {
        width: 7px; height: 7px; border-radius: 50%; background: #38bdf8; flex-shrink: 0;
        animation: mkwUcPillPulse 1.1s ease-in-out infinite;
      }
      #${UC_PILL_ID}.is-success .mkw-uc-pill-dot { background: #34d399; animation: none; }
      #${UC_PILL_ID}.is-error .mkw-uc-pill-dot { background: #f87171; animation: none; }
      #${UC_PILL_ID} .mkw-uc-pill-main { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
      #${UC_PILL_ID} .mkw-uc-pill-sep { width: 1px; height: 14px; background: rgba(255,255,255,0.22); margin: 0 2px; flex-shrink: 0; }
      #${UC_PILL_ID} .mkw-uc-pill-x { width: 20px; height: 20px; border: 0; border-radius: 50%; background: rgba(255,255,255,0.12); color: #f8fafc; font-size: 11px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; flex-shrink: 0; }
      #${UC_PILL_ID} .mkw-uc-pill-x:hover { background: rgba(248,113,113,0.45); }
      #${UC_PILL_ID}:not(.is-running) .mkw-uc-pill-sep,
      #${UC_PILL_ID}:not(.is-running) .mkw-uc-pill-x { display: none; }
      @keyframes mkwUcPillPulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.8); } }
    `;
    doc.head.appendChild(style);
  }

  function getUcPillHostWin() {
    try { return typeof getTopWin === 'function' ? getTopWin() : window; } catch { return window; }
  }

  function positionUcPillAvoidAutoDiag(pill, win) {
    try {
      const doc = win.document;
      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;
      const adPill = doc.getElementById('mkw_ad_float_pill');
      const adVisible = Boolean(adPill && !adPill.classList.contains('is-hidden'));
      const pillH = Math.max(30, pill.offsetHeight || 30);
      const pillW = Math.min(vw - 24, Math.max(120, pill.offsetWidth || 160));
      const gap = 8;

      if (adVisible) {
        const adRect = adPill.getBoundingClientRect();
        if (adRect.width > 0 && adRect.height > 0) {
          let targetTop = adRect.bottom + gap;
          if (targetTop + pillH > vh - 12) {
            targetTop = Math.max(12, adRect.top - pillH - gap);
          }
          const adCenterX = adRect.left + adRect.width / 2;
          const clampedLeft = Math.max(pillW / 2 + 12, Math.min(vw - pillW / 2 - 12, adCenterX));
          pill.style.left = `${Math.round(clampedLeft)}px`;
          pill.style.top = `${Math.round(targetTop)}px`;
          return;
        }
      }
      // 自动诊断胶囊未显示时，停靠在默认自动诊断位下方独立车道，防止晚 1s 弹出的自动诊断盖住它
      pill.style.left = `${Math.round(vw / 2)}px`;
      pill.style.top = `${Math.min(vh - pillH - 12, 68)}px`;
    } catch {}
  }

  function openUndercurrentTabFromPill() {
    try {
      const doc = getUcPillHostWin().document;
      const modal = doc.getElementById('trtp_wn_modal');
      if (modal && modal.classList.contains('is-hidden')) {
        const fab = doc.getElementById('trtp_wn_fab') || doc.querySelector('.tr-fab');
        if (fab) fab.click();
      }
      setTimeout(() => {
        const cardTab = doc.querySelector('.tr-tab[data-tab="card"]');
        if (cardTab) cardTab.click();
        const ucBtn = doc.querySelector('.mkw-wb-nav-btn[data-panel="undercurrent"]');
        if (ucBtn) ucBtn.click();
      }, 60);
    } catch {}
  }

  function hideUcPill() {
    if (ucPillHideTimer) { clearTimeout(ucPillHideTimer); ucPillHideTimer = null; }
    if (ucPillGuardTimer) { clearInterval(ucPillGuardTimer); ucPillGuardTimer = null; }
    try {
      const pill = getUcPillHostWin().document.getElementById(UC_PILL_ID);
      if (pill) pill.classList.add('is-hidden');
    } catch {}
  }

  function showUcPill(state, text, autoHideMs = 0) {
    try {
      const win = getUcPillHostWin();
      const doc = win.document;
      if (!doc?.body) return;
      ensureUcPillStyle(doc);
      let pill = doc.getElementById(UC_PILL_ID);
      if (!pill) {
        pill = doc.createElement('div');
        pill.id = UC_PILL_ID;
        pill.className = 'is-hidden';
        pill.title = '点击打开「策划 → 暗流」查看巡检详情';
        pill.innerHTML = '<span class="mkw-uc-pill-main"><span class="mkw-uc-pill-dot"></span><span class="mkw-uc-pill-txt"></span></span><span class="mkw-uc-pill-sep"></span><button type="button" class="mkw-uc-pill-x" title="终止暗流巡检/生成" aria-label="终止暗流巡检/生成">✕</button>';
        pill.querySelector('.mkw-uc-pill-main')?.addEventListener('click', () => { openUndercurrentTabFromPill(); });
        pill.querySelector('.mkw-uc-pill-x')?.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          abortDirectorGeneration('pill');
        });
        doc.body.appendChild(pill);
      }
      if (ucPillHideTimer) { clearTimeout(ucPillHideTimer); ucPillHideTimer = null; }
      pill.classList.remove('is-hidden', 'is-running', 'is-success', 'is-error');
      pill.classList.add(`is-${state === 'success' ? 'success' : (state === 'error' ? 'error' : 'running')}`);
      const txtEl = pill.querySelector('.mkw-uc-pill-txt');
      if (txtEl) txtEl.textContent = String(text || '');
      positionUcPillAvoidAutoDiag(pill, win);
      if (!ucPillGuardTimer) {
        ucPillGuardTimer = setInterval(() => {
          try {
            const p = doc.getElementById(UC_PILL_ID);
            if (!p || p.classList.contains('is-hidden')) {
              clearInterval(ucPillGuardTimer); ucPillGuardTimer = null; return;
            }
            positionUcPillAvoidAutoDiag(p, win);
          } catch {}
        }, 380);
      }
      if (autoHideMs > 0) {
        ucPillHideTimer = setTimeout(() => { hideUcPill(); }, autoHideMs);
      }
    } catch {}
  }

  function destroyUcPill() {
    hideUcPill();
    try {
      const doc = getUcPillHostWin().document;
      doc.getElementById(UC_PILL_ID)?.remove();
    } catch {}
  }

  function dispose() {
    initialized = false;
    unbindHostListeners();
    clearInjectionChannel();
    notifyCardBridgeDetached();
    disposeCardBridge();
    if (typeof busUnsub === 'function') {
      try { busUnsub(); } catch {}
      busUnsub = null;
    }
    destroyUcPill();
    boundModalRef = null;
  }

  return {
    PROMPT_KEY,
    EXCLUDE_REGEX_TEXT,
    LENS_DEFS,
    init,
    dispose,
    resetMemoryCache,
    getConfig,
    updateConfig,
    getScopeKey,
    getScopeState,
    getCardTakeoverState,
    invalidateCardBridgeCache,
    emitCardBridgeState,
    buildHandoffArchive,
    _installCardBridge: installCardBridge,
    _detectCardBridgeInterface: detectCardBridgeInterface,
    getStatusSummary,
    buildDirectorInjectionPrompt,
    UNIVERSAL_COT_SNIPPET,
    abortDirectorGeneration,
    syncInjectionChannel,
    clearInjectionChannel,
    refreshDom: (delayMs = 60) => scheduleBeautifyDom(false, delayMs),
    buildPlannerContextBlock,
    hasApplicableUndercurrentProposal,
    extractUndercurrentProposalFromMessage,
    applyProposalToUndercurrent,
    applyArcBatchToUndercurrent,
    openApplyFromPlannerModal,
    generateUndercurrentDirective,
    upsertLedgerThread,
    resolveLedgerThread,
    deleteLedgerItem,
    clearLedgerByPlayer,
    clearWorkLogsByPlayer,
    parseUndercurrentTag,
    parseDoneReceipt,
    stripDoneReceipt,
    parseDeferReceipt,
    stripDeferReceipt,
    parseCloseReceipts,
    stripCloseReceipts,
    parseRevealReceipts,
    stripRevealReceipts,
    normalizeBeatState,
    getThreadBeatStats,
    getEffectiveKeywords,
    toggleLedgerBeatState,
    updateLedgerEntryMeta,
    buildLedgerFactSheetBlock,
    syncExternalWorldbookMirror,
    getExternalWorldbookName,
    _showUcPill: showUcPill,
    _hideUcPill: hideUcPill,
    _syncDeferHistoryWithFloors: syncDeferHistoryWithFloors,
    _recordDeferOnFloor: recordDeferOnFloor,
    _getAutoInspectCountdown: getAutoInspectCountdown,
    stripUndercurrentTags,
    reopenLedgerMilestone,
    deleteWorkLog,
    markPendingConsumedManually,
    revertConsumedBeatToPending,
    getDiagContextSummary,
    scanMainPresetConflicts,
    beautifyUndercurrentInDom,
    syncFoldTheme,
    renderPanel,
    bindModal,
    // 供测试与外部调试调用的钩子入口
    _handlePromptReady: handlePromptReady,
    getDetachedUndercurrent,
    detachUndercurrentFromFloor,
    earlyDetachOnFloor,
    migrateLegacyUndercurrentsInChat,
    _handleGenerationStarted: handleGenerationStarted,
    _handleMessageReceived: handleMessageReceived,
    _handleGenerationStopped: handleGenerationStopped,
    _handleGenerationEnded: handleGenerationEnded,
    _handleChatOrCharChanged: handleChatOrCharChanged,
    _findClosedUndercurrentBlocks: findClosedUndercurrentBlocks,
    markHostRedraw,
    _isHostRedrawSuppressed: isHostRedrawSuppressed,
    _formatBeatOrdinal: formatBeatOrdinal,
    _pruneQueueForResolvedArc: pruneQueueForResolvedArc,
    _reconcileRollback: reconcileRollback,
    _reconcileDetachedForSwipeOrUpdate: reconcileDetachedForSwipeOrUpdate,
    _scheduleBeautifyDom: scheduleBeautifyDom,
    _getDeleteRollbackTimer: () => deleteRollbackTimer,
    _setDeleteRollbackTimer: (t) => { deleteRollbackTimer = t; },
    _collectWorldAndChatContextForDirector: collectWorldAndChatContextForDirector,
    _estimateUndercurrentContext: estimateUndercurrentContext,
    _normalizeUcCfg: normalizeUcCfg,
    _closeHelpPopoverProbe: null,
  };
})();
