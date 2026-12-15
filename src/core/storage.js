  // ===== src/storage.js =====
/**
 * 配置持久化（localStorage + SillyTavern extensionSettings 同步）
 * 以及独立 IndexedDB（存放外挂同人知识库与多书操作回滚快照）
 */

function getTopWin() {
  const wins = [window];
  let cur = window;
  while (true) {
    try {
      if (!cur.parent || cur.parent === cur) break;
      cur = cur.parent;
      void cur.document;
      wins.push(cur);
    } catch {
      break;
    }
  }
  const rev = wins.reverse();
  return rev.find((w) => {
    try {
      return Boolean(w.document?.getElementById('chat') || w.SillyTavern?.getContext);
    } catch {
      return false;
    }
  }) || rev[0] || window;
}

function getSTContext() {
  const topWin = getTopWin();
  try {
    if (typeof SillyTavern !== 'undefined' && typeof SillyTavern.getContext === 'function') {
      return SillyTavern.getContext();
    }
  } catch {}
  try {
    if (topWin.SillyTavern && typeof topWin.SillyTavern.getContext === 'function') {
      return topWin.SillyTavern.getContext();
    }
  } catch {}
  return null;
}

let _cachedIdbPresets = null;

const SYNC_SCHEMA_VERSION = 2;
const SYNC_MAX_BYTES = 150 * 1024;
const SYNC_DEVICE_ID_KEY = 'mkw_sync_device_id_v1';
const SYNC_LOCAL_META_KEY = 'mkw_sync_meta_v1';
const SYNC_CLOUD_SLICES = ['bonds', 'personaEss', 'ledger', 'diagSummary'];

let _memSyncLocalMeta = {
  lastSyncAt: 0,
  lastAppliedTombstoneAt: 0,
  cloudTimestamps: {},
};
let _cloudStateCache = Object.create(null);
let _suppressCloudPublish = false;

const SYNC_CONFIG_WHITELIST = [
  'workMode',
  'cardModSubMode',
  'apiMode',
  'activeEndpointId',
  'endpoints',
  'stProfileId',
  'activeStandardId',
  'activeCardModNormalId',
  'activeCardModExpertId',
  'activeLlmPresetId',
  'applyStPromptRegex',
  'jbToolSink',
  'jbTrimRolls',
  'moduleRouting',
  'casualChatRouting',
  'personaMemory',
  'diagFastMode',
  'scheduleSeed',
  'presetTools',
  'normalPrefs',
  'expertCardModules',
  'customStandards',
  'context',
  'knowledge',
  'album',
  'albumSortBy',
  'taopiTargetMode',
  'ui',
];

const SYNC_ENDPOINT_WHITELIST = [
  'id',
  'name',
  'baseUrl',
  'model',
  'apiType',
  'enabled',
  'temperature',
  'maxTokens',
  'topP',
  'stream',
  'sendTemperature',
  'supportsVision',
  'enableTools',
  'timeout',
  'customParams',
];

const SYNC_FIELD_GROUPS = {
  endpoints: ['endpoints', 'activeEndpointId', 'apiMode', 'stProfileId'],
  routing: ['moduleRouting', 'casualChatRouting'],
  preset: ['activeLlmPresetId', 'applyStPromptRegex', 'jbToolSink', 'jbTrimRolls', 'presetTools'],
  memory: ['personaMemory'],
  context: ['context', 'knowledge'],
  workbench: [
    'workMode',
    'cardModSubMode',
    'activeStandardId',
    'activeCardModNormalId',
    'activeCardModExpertId',
    'normalPrefs',
    'expertCardModules',
    'customStandards',
    'taopiTargetMode',
    'diagFastMode',
  ],
  album: ['album', 'albumSortBy'],
  ui: ['ui'],
};

const SYNC_KEY_TO_GROUP = (() => {
  const map = {};
  for (const [grp, keys] of Object.entries(SYNC_FIELD_GROUPS)) {
    for (const k of keys) map[k] = grp;
  }
  return map;
})();

const SYNC_FIELD_GROUP_ALIASES = {
  presets: 'preset',
  llmPresets: 'preset',
  presetTools: 'preset',
  expert: 'workbench',
  taopi: 'workbench',
  normal: 'workbench',
  card_mod: 'workbench',
  cardMod: 'workbench',
  standards: 'workbench',
  diag: 'workbench',
  endpoint: 'endpoints',
  api: 'endpoints',
  routes: 'routing',
  memories: 'memory',
  persona: 'memory',
  kb: 'context',
  worldbook: 'context',
};

function normalizeSyncFieldGroup(groupName) {
  const raw = typeof groupName === 'string' ? groupName.trim() : '';
  if (!raw) return '';
  if (Object.prototype.hasOwnProperty.call(SYNC_FIELD_GROUPS, raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(SYNC_FIELD_GROUP_ALIASES, raw)) return SYNC_FIELD_GROUP_ALIASES[raw];
  if (Object.prototype.hasOwnProperty.call(SYNC_KEY_TO_GROUP, raw)) return SYNC_KEY_TO_GROUP[raw];
  return '';
}

let _memSyncDeviceId = '';

function getSyncDeviceId() {
  if (_memSyncDeviceId && _memSyncDeviceId.startsWith('dev_')) {
    return _memSyncDeviceId;
  }
  try {
    const ls = getTopWin()?.localStorage;
    const existing = ls?.getItem(SYNC_DEVICE_ID_KEY);
    if (typeof existing === 'string' && existing.startsWith('dev_') && existing.length >= 8 && existing.length <= 64) {
      _memSyncDeviceId = existing;
      return existing;
    }
  } catch (err) { storageWarning('getSyncDeviceId', err); }
  let randPart = '';
  try {
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto) || (typeof crypto !== 'undefined' ? crypto : null);
    if (c && typeof c.getRandomValues === 'function') {
      const bytes = new Uint8Array(8);
      c.getRandomValues(bytes);
      randPart = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (err) { storageWarning('getSyncDeviceId', err); }
  if (!randPart) {
    randPart = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  const freshId = `dev_${randPart}`;
  _memSyncDeviceId = freshId;
  try {
    getTopWin()?.localStorage?.setItem(SYNC_DEVICE_ID_KEY, freshId);
  } catch (err) { storageWarning('getSyncDeviceId', err); }
  return freshId;
}

const SYNC_MAX_FUTURE_SKEW_MS = 24 * 3600 * 1000;

function clampSyncTimestamp(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const maxAllowed = Date.now() + SYNC_MAX_FUTURE_SKEW_MS;
  return Math.min(Math.floor(n), maxAllowed);
}

function nextMonotonicUpdatedAt(prevTs) {
  const prev = Number(prevTs);
  const safePrev = Number.isFinite(prev) && prev > 0 ? Math.floor(prev) : 0;
  return Math.max(Date.now(), safePrev + 1);
}

function safeCloneForSync(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return Array.isArray(val) ? [] : {};
  }
}

let _mkwUtf8Encoder = null;
function getUtf8ByteLength(str) {
  const s = String(str || '');
  try {
    if (typeof TextEncoder !== 'undefined') {
      if (!_mkwUtf8Encoder) _mkwUtf8Encoder = new TextEncoder();
      return _mkwUtf8Encoder.encode(s).length;
    }
  } catch {}
  try {
    return unescape(encodeURIComponent(s)).length;
  } catch {
    return s.length * 2;
  }
}

function sanitizeFieldTimestamps(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) {
      out[k] = Math.floor(n);
    }
  }
  return out;
}

function sanitizeSyncValue(val, depth = 0) {
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'boolean' || t === 'string') return val;
  if (t === 'number') return Number.isFinite(val) ? val : 0;
  if (t !== 'object') return undefined;
  if (depth >= 10) {
    return Array.isArray(val) ? [] : {};
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeSyncValue(item, depth + 1));
  }
  const out = {};
  const keys = Object.keys(val);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = val[k];
    if (v === undefined) continue;
    const cleaned = sanitizeSyncValue(v, depth + 1);
    if (cleaned !== undefined) {
      out[k] = cleaned;
    }
  }
  return out;
}

function normalizeSyncLocalMeta(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const lastSyncAt = Number(src.lastSyncAt);
  const lastAppliedTombstoneAt = Number(src.lastAppliedTombstoneAt);
  return {
    lastSyncAt: Number.isFinite(lastSyncAt) && lastSyncAt > 0 ? Math.floor(lastSyncAt) : 0,
    lastAppliedTombstoneAt: Number.isFinite(lastAppliedTombstoneAt) && lastAppliedTombstoneAt > 0 ? Math.floor(lastAppliedTombstoneAt) : 0,
    cloudTimestamps: sanitizeFieldTimestamps(src.cloudTimestamps),
  };
}

function loadSyncLocalMeta() {
  try {
    const raw = getTopWin()?.localStorage?.getItem(SYNC_LOCAL_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const norm = normalizeSyncLocalMeta(parsed);
        _memSyncLocalMeta = {
          lastSyncAt: norm.lastSyncAt,
          lastAppliedTombstoneAt: norm.lastAppliedTombstoneAt,
          cloudTimestamps: { ...norm.cloudTimestamps },
        };
        return norm;
      }
    }
  } catch (err) { storageWarning('loadSyncLocalMeta', err); }
  return normalizeSyncLocalMeta(_memSyncLocalMeta);
}

function saveSyncLocalMeta(meta) {
  const norm = normalizeSyncLocalMeta(meta);
  _memSyncLocalMeta = {
    lastSyncAt: norm.lastSyncAt,
    lastAppliedTombstoneAt: norm.lastAppliedTombstoneAt,
    cloudTimestamps: { ...norm.cloudTimestamps },
  };
  try {
    getTopWin()?.localStorage?.setItem(SYNC_LOCAL_META_KEY, JSON.stringify(norm));
  } catch (err) { storageWarning('saveSyncLocalMeta', err); }
  return norm;
}

function isAllWipeTombstone(remoteRaw) {
  if (!remoteRaw || typeof remoteRaw !== 'object') return false;
  if (remoteRaw._tombstone === true) return true;
  if (remoteRaw._syncSchema === SYNC_SCHEMA_VERSION && remoteRaw.cfg === null) return true;
  if (remoteRaw._tombstone && typeof remoteRaw._tombstone === 'object') {
    if (remoteRaw._tombstone.mode === 'all' && (!remoteRaw.cfg || typeof remoteRaw.cfg !== 'object')) return true;
  }
  return false;
}

function buildMergedCloudStateForEnvelope(existingCloudState) {
  const out = {};
  if (existingCloudState && typeof existingCloudState === 'object' && !Array.isArray(existingCloudState)) {
    for (const sn of SYNC_CLOUD_SLICES) {
      const rawSlice = existingCloudState[sn];
      if (rawSlice && typeof rawSlice === 'object') {
        const ts = Number(rawSlice.updatedAt);
        out[sn] = {
          updatedAt: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : 0,
          data: sanitizeSyncValue(rawSlice.data),
        };
      }
    }
  }
  for (const sn of SYNC_CLOUD_SLICES) {
    const cached = _cloudStateCache[sn];
    if (cached && typeof cached === 'object') {
      const cachedTs = Number(cached.updatedAt) || 0;
      const curTs = Number(out[sn]?.updatedAt) || 0;
      if (!out[sn] || cachedTs >= curTs) {
        out[sn] = {
          updatedAt: cachedTs,
          data: sanitizeSyncValue(cached.data),
        };
      }
    }
  }
  return out;
}

function sanitizeEndpointForSync(ep) {
  if (!ep || typeof ep !== 'object') return {};
  const clean = {};
  for (const key of SYNC_ENDPOINT_WHITELIST) {
    if (key === 'apiKey' || key === 'models') continue;
    if (!Object.prototype.hasOwnProperty.call(ep, key)) continue;
    const val = ep[key];
    if (val === undefined) continue;
    clean[key] = typeof val === 'object' && val !== null ? safeCloneForSync(val) : val;
  }
  return clean;
}

function serializeConfigForSync(cfg) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const out = {};
  for (const key of SYNC_CONFIG_WHITELIST) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    const val = src[key];
    if (val === undefined) continue;
    if (key === 'endpoints') {
      out.endpoints = Array.isArray(val) ? val.map((ep) => sanitizeEndpointForSync(ep)) : [];
    } else if (key === 'scheduleSeed') {
      out.scheduleSeed = normalizeScheduleSeed(val);
    } else {
      out[key] = safeCloneForSync(val);
    }
  }
  return out;
}

function enforceSyncEnvelopeBudget(envelope) {
  try {
    if (!envelope || typeof envelope !== 'object') return envelope;
    const checkSize = () => getUtf8ByteLength(JSON.stringify(envelope));
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 0. 优先按级联策略裁剪 cloudState 轻状态（绝不丢弃 cfg 或 bonds）
    const cs = envelope.cloudState;
    if (cs && typeof cs === 'object') {
      const trimLedger = (limit) => {
        const ld = cs.ledger?.data;
        if (!ld) return;
        if (Array.isArray(ld) && ld.length > limit) {
          cs.ledger.data = ld.slice(-limit);
        } else if (typeof ld === 'object') {
          if (Array.isArray(ld.entries) && ld.entries.length > limit) {
            ld.entries = ld.entries.slice(-limit);
          }
          if (Array.isArray(ld.records) && ld.records.length > limit) {
            ld.records = ld.records.slice(-limit);
          }
          if (Array.isArray(ld.items) && ld.items.length > limit) {
            ld.items = ld.items.slice(-limit);
          }
        }
      };
      if (cs.ledger && cs.ledger.data) {
        trimLedger(15);
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
        trimLedger(8);
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
      }

      if (cs.diagSummary?.data && Array.isArray(cs.diagSummary.data.doneKeys)) {
        if (cs.diagSummary.data.doneKeys.length > 120) {
          cs.diagSummary.data.doneKeys = cs.diagSummary.data.doneKeys.slice(-120);
        }
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
        if (cs.diagSummary.data.doneKeys.length > 40) {
          cs.diagSummary.data.doneKeys = cs.diagSummary.data.doneKeys.slice(-40);
        }
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
      }

      const trimPersonaEss = (epCap, whCap) => {
        const pd = cs.personaEss?.data;
        if (!pd || typeof pd !== 'object' || Array.isArray(pd)) return;
        for (const pid of Object.keys(pd)) {
          const item = pd[pid];
          if (!item || typeof item !== 'object') continue;
          if (Array.isArray(item.episodes) && item.episodes.length > epCap) {
            item.episodes = item.episodes.slice(-epCap);
          }
          if (Array.isArray(item.workHighlights) && item.workHighlights.length > whCap) {
            item.workHighlights = item.workHighlights.slice(-whCap);
          }
        }
      };
      if (cs.personaEss && cs.personaEss.data) {
        trimPersonaEss(8, 10);
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
        trimPersonaEss(4, 5);
        if (checkSize() <= SYNC_MAX_BYTES) return envelope;
      }
    }

    const c = envelope.cfg;
    if (!c || typeof c !== 'object') return envelope;

    // 1. 优先裁剪非核心大数组：customStandards（先截断长正文，再尾部弹出）
    if (Array.isArray(c.customStandards) && c.customStandards.length > 0) {
      const longTextKeys = ['workflow', 'template', 'content', 'prompt', 'description'];
      for (let i = 0; i < c.customStandards.length; i++) {
        const item = c.customStandards[i];
        if (!item || typeof item !== 'object') continue;
        let nextItem = item;
        for (let k = 0; k < longTextKeys.length; k++) {
          const fk = longTextKeys[k];
          if (typeof nextItem[fk] === 'string' && nextItem[fk].length > 4000) {
            if (nextItem === item) nextItem = { ...item };
            nextItem[fk] = nextItem[fk].slice(0, 4000);
          }
        }
        c.customStandards[i] = nextItem;
      }
      while (c.customStandards.length > 0 && checkSize() > SYNC_MAX_BYTES) {
        c.customStandards.pop();
      }
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 2. 裁剪图库自定义标签
    if (c.album && Array.isArray(c.album.customTags) && c.album.customTags.length > 0) {
      while (c.album.customTags.length > 0 && checkSize() > SYNC_MAX_BYTES) {
        c.album.customTags.length = Math.floor(c.album.customTags.length / 2);
      }
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 4. 裁剪过大的世界书勾选映射
    if (c.context && c.context.worldbookSelections && typeof c.context.worldbookSelections === 'object') {
      const wbKeys = Object.keys(c.context.worldbookSelections);
      while (wbKeys.length > 0 && checkSize() > SYNC_MAX_BYTES) {
        const dropCount = Math.max(1, Math.ceil(wbKeys.length / 2));
        for (let i = 0; i < dropCount && wbKeys.length > 0; i++) {
          delete c.context.worldbookSelections[wbKeys.pop()];
        }
      }
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 5. 兜底裁剪 presetTools.selected（绝不抛错、绝不丢弃核心配置）
    if (c.presetTools && Array.isArray(c.presetTools.selected) && c.presetTools.selected.length > 0 && checkSize() > SYNC_MAX_BYTES) {
      c.presetTools.selected = c.presetTools.selected.slice(0, 10);
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 6. 确定性硬上限兜底：极端负载下按固定优先级逐级裁剪，确保序列化体积严格 <= SYNC_MAX_BYTES (150KB)
    if (cs && typeof cs === 'object') {
      const dropOrder = ['diagSummary', 'ledger', 'personaEss', 'bonds'];
      for (let i = 0; i < dropOrder.length && checkSize() > SYNC_MAX_BYTES; i++) {
        delete cs[dropOrder[i]];
      }
      if (checkSize() > SYNC_MAX_BYTES) {
        envelope.cloudState = {};
      }
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    if (Array.isArray(c.customStandards)) c.customStandards = [];
    if (c.album && Array.isArray(c.album.customTags)) c.album.customTags = [];
    if (c.context && typeof c.context === 'object') {
      c.context.worldbookSelections = null;
      if (typeof c.context.customStripTags === 'string' && c.context.customStripTags.length > 512) {
        c.context.customStripTags = c.context.customStripTags.slice(0, 512);
      }
    }
    if (c.presetTools && typeof c.presetTools === 'object' && Array.isArray(c.presetTools.selected)) {
      c.presetTools.selected = [];
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    if (Array.isArray(c.endpoints) && c.endpoints.length > 0) {
      c.endpoints = c.endpoints.map((ep) => {
        if (!ep || typeof ep !== 'object') return {};
        const slimEp = { ...ep };
        delete slimEp.customParams;
        if (typeof slimEp.name === 'string' && slimEp.name.length > 128) slimEp.name = slimEp.name.slice(0, 128);
        if (typeof slimEp.baseUrl === 'string' && slimEp.baseUrl.length > 512) slimEp.baseUrl = slimEp.baseUrl.slice(0, 512);
        if (typeof slimEp.model === 'string' && slimEp.model.length > 256) slimEp.model = slimEp.model.slice(0, 256);
        return slimEp;
      });
      while (c.endpoints.length > 1 && checkSize() > SYNC_MAX_BYTES) {
        const dropIdx = c.endpoints.findIndex((ep) => ep && ep.id !== c.activeEndpointId);
        c.endpoints.splice(dropIdx >= 0 ? dropIdx : c.endpoints.length - 1, 1);
      }
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    const truncateDeepStrings = (obj, maxLen, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 8) return;
      if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
          if (typeof obj[i] === 'string' && obj[i].length > maxLen) obj[i] = obj[i].slice(0, maxLen);
          else if (obj[i] && typeof obj[i] === 'object') truncateDeepStrings(obj[i], maxLen, depth + 1);
        }
        return;
      }
      for (const k of Object.keys(obj)) {
        if (typeof obj[k] === 'string' && obj[k].length > maxLen) obj[k] = obj[k].slice(0, maxLen);
        else if (obj[k] && typeof obj[k] === 'object') truncateDeepStrings(obj[k], maxLen, depth + 1);
      }
    };
    truncateDeepStrings(c, 512);
    if (envelope.cfgMeta && typeof envelope.cfgMeta === 'object' && envelope.cfgMeta.fieldTimestamps) {
      const compactFt = {};
      for (const grp of Object.keys(SYNC_FIELD_GROUPS)) {
        const v = Number(envelope.cfgMeta.fieldTimestamps[grp]);
        if (Number.isFinite(v) && v > 0) compactFt[grp] = Math.floor(v);
      }
      envelope.cfgMeta.fieldTimestamps = compactFt;
    }
    if (checkSize() <= SYNC_MAX_BYTES) return envelope;

    // 最终确定性硬截断：按低优先级依次移除 cfg 非核心字段，必要时仅保留最小核心信封
    const stripCfgKeys = [
      'ui', 'album', 'knowledge', 'context', 'normalPrefs', 'expertCardModules',
      'presetTools', 'moduleRouting', 'casualChatRouting',
      'personaMemory', 'customStandards', 'endpoints',
    ];
    for (let i = 0; i < stripCfgKeys.length && checkSize() > SYNC_MAX_BYTES; i++) {
      delete c[stripCfgKeys[i]];
    }
    if (checkSize() > SYNC_MAX_BYTES) {
      envelope.cfg = {
        workMode: c.workMode === 'card_mod' ? 'card_mod' : 'taopi',
        cardModSubMode: c.cardModSubMode === 'expert' ? 'expert' : 'normal',
        apiMode: c.apiMode === 'profile' ? 'profile' : 'custom',
        activeEndpointId: typeof c.activeEndpointId === 'string' ? c.activeEndpointId.slice(0, 64) : 'ep_default',
        scheduleSeed: normalizeScheduleSeed(envelope.scheduleSeed),
      };
      envelope.cfgMeta = {
        updatedAt: Number(envelope._updatedAt) || 0,
        fieldTimestamps: {},
      };
      envelope.cloudState = {};
    }
  } catch (err) { storageWarning('enforceSyncEnvelopeBudget', err); }
  return envelope;
}

function buildStSettingsEnvelope(cfg, { updatedAt, fieldTimestamps, cloudState } = {}) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const explicitTs = Number(updatedAt);
  const cfgTs = Number(src._updatedAt);
  const ts = (Number.isFinite(explicitTs) && explicitTs > 0)
    ? Math.floor(explicitTs)
    : ((Number.isFinite(cfgTs) && cfgTs > 0) ? Math.floor(cfgTs) : nextMonotonicUpdatedAt(0));
  const ft = sanitizeFieldTimestamps(fieldTimestamps || src._fieldTimestamps);
  const seed = normalizeScheduleSeed(src.scheduleSeed);
  const sanitizedCfg = serializeConfigForSync(src);
  sanitizedCfg.scheduleSeed = seed;

  const envelope = {
    _syncSchema: SYNC_SCHEMA_VERSION,
    _deviceId: getSyncDeviceId(),
    _updatedAt: ts,
    scheduleSeed: seed,
    cfgMeta: {
      updatedAt: ts,
      fieldTimestamps: ft,
    },
    cfg: sanitizedCfg,
    cloudState: buildMergedCloudStateForEnvelope(cloudState),
  };
  return enforceSyncEnvelopeBudget(envelope);
}

function publishCloudStateSlice(sliceName, data, opts = {}) {
  try {
    if (_suppressCloudPublish) return false;
    if (!SYNC_CLOUD_SLICES.includes(sliceName)) return false;
    const options = opts && typeof opts === 'object' ? opts : {};
    const meta = loadSyncLocalMeta();
    const prevTs = Math.max(
      Number(options.updatedAt) || 0,
      Number(meta.cloudTimestamps?.[sliceName]) || 0,
      Number(_cloudStateCache[sliceName]?.updatedAt) || 0,
    );
    const ts = nextMonotonicUpdatedAt(prevTs);
    const sanitizedData = sanitizeSyncValue(data);
    _cloudStateCache[sliceName] = { updatedAt: ts, data: sanitizedData };
    meta.cloudTimestamps = {
      ...(meta.cloudTimestamps || {}),
      [sliceName]: ts,
    };
    saveSyncLocalMeta(meta);

    const ctx = getSTContext();
    if (!ctx || !ctx.extensionSettings) return true;

    const curExt = ctx.extensionSettings[EXT_ID];
    const hasValidV2Cfg = Boolean(
      curExt &&
      typeof curExt === 'object' &&
      curExt._syncSchema === SYNC_SCHEMA_VERSION &&
      curExt.cfg &&
      typeof curExt.cfg === 'object'
    );

    const existingTombstone = (curExt && typeof curExt === 'object' && curExt._tombstone && typeof curExt._tombstone === 'object')
      ? sanitizeSyncValue(curExt._tombstone)
      : null;

    let envelope;
    if (hasValidV2Cfg) {
      const mergedCloudState = buildMergedCloudStateForEnvelope(curExt.cloudState);
      mergedCloudState[sliceName] = { updatedAt: ts, data: sanitizeSyncValue(sanitizedData) };
      envelope = {
        ...curExt,
        _syncSchema: SYNC_SCHEMA_VERSION,
        _deviceId: getSyncDeviceId(),
        _updatedAt: Math.max(Number(curExt._updatedAt) || 0, ts),
        cloudState: mergedCloudState,
      };
      if (existingTombstone) {
        envelope._tombstone = existingTombstone;
      }
      enforceSyncEnvelopeBudget(envelope);
    } else {
      const curCfg = loadConfig();
      envelope = buildStSettingsEnvelope(curCfg, {
        updatedAt: Math.max(Number(curCfg?._updatedAt) || 0, ts),
        fieldTimestamps: curCfg?._fieldTimestamps,
        cloudState: curExt && typeof curExt === 'object' ? curExt.cloudState : undefined,
      });
      if (existingTombstone) {
        envelope._tombstone = existingTombstone;
      }
    }

    ctx.extensionSettings[EXT_ID] = envelope;
    scheduleStSettingsSync(envelope);
    return true;
  } catch {
    return false;
  }
}

function extractRemoteScheduleSeed(extObj) {
  if (!extObj || typeof extObj !== 'object') return null;
  const topSeed = normalizeScheduleSeed(extObj.scheduleSeed);
  if (topSeed !== null) return topSeed;
  if (extObj.cfg && typeof extObj.cfg === 'object') {
    return normalizeScheduleSeed(extObj.cfg.scheduleSeed);
  }
  return null;
}

function extractRemoteUpdatedAt(extObj) {
  if (!extObj || typeof extObj !== 'object') return 0;
  const metaTs = Number(extObj.cfgMeta?.updatedAt);
  if (Number.isFinite(metaTs) && metaTs > 0) return Math.floor(metaTs);
  const topTs = Number(extObj._updatedAt);
  if (Number.isFinite(topTs) && topTs > 0) return Math.floor(topTs);
  return 0;
}

function unpackRemoteConfigEnvelope(remoteRaw) {
  if (!remoteRaw || typeof remoteRaw !== 'object' || isAllWipeTombstone(remoteRaw)) return null;
  const isV2 = remoteRaw._syncSchema === SYNC_SCHEMA_VERSION && remoteRaw.cfg && typeof remoteRaw.cfg === 'object';
  const cfgObj = isV2 ? remoteRaw.cfg : remoteRaw;
  const updatedAt = extractRemoteUpdatedAt(remoteRaw);
  const fieldTimestamps = sanitizeFieldTimestamps(isV2 ? remoteRaw.cfgMeta?.fieldTimestamps : remoteRaw._fieldTimestamps);
  const scheduleSeed = extractRemoteScheduleSeed(remoteRaw);
  return {
    isV2,
    cfg: cfgObj,
    updatedAt,
    fieldTimestamps,
    scheduleSeed,
    deviceId: typeof remoteRaw._deviceId === 'string' ? remoteRaw._deviceId : '',
  };
}

function mergeEndpointsSafely(localEndpoints, remoteEndpoints, remoteWins) {
  const localArr = Array.isArray(localEndpoints) ? localEndpoints : [];
  const remoteArr = Array.isArray(remoteEndpoints) ? remoteEndpoints : [];
  if (!remoteWins || remoteArr.length === 0) {
    return localArr.map((ep) => ({
      ...ep,
      models: Array.isArray(ep?.models) ? ep.models.slice() : [],
    }));
  }
  const localById = new Map();
  for (const lep of localArr) {
    if (lep && lep.id) localById.set(String(lep.id), lep);
  }
  return remoteArr.map((rep, idx) => {
    const cleanRemote = sanitizeEndpointForSync(rep);
    const id = String(cleanRemote.id || `ep_${idx}`);
    const lep = localById.get(id);
    return {
      ...cleanRemote,
      id,
      apiKey: lep ? String(lep.apiKey || '') : '',
      models: lep && Array.isArray(lep.models) ? lep.models.slice() : [],
    };
  });
}

function mergeRemoteConfigWithLocal(localCfg, remoteRaw) {
  const unpacked = unpackRemoteConfigEnvelope(remoteRaw);
  const hasLocal = Boolean(localCfg && typeof localCfg === 'object' && Object.keys(localCfg).length > 0);
  if (!unpacked) {
    return deepMergeConfig(hasLocal ? localCfg : {});
  }
  const localObj = hasLocal ? localCfg : {};
  const remoteCfg = unpacked.cfg || {};

  const localUpdatedAt = (() => {
    const n = Number(localObj._updatedAt);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  })();
  const remoteUpdatedAt = unpacked.updatedAt;
  const localFT = sanitizeFieldTimestamps(localObj._fieldTimestamps);
  const remoteFT = unpacked.fieldTimestamps;
  const hasLocalFT = Object.keys(localFT).length > 0;
  const hasRemoteFT = Object.keys(remoteFT).length > 0;

  const remoteWinsOverall = !hasLocal || (remoteUpdatedAt > localUpdatedAt);

  const getFieldTs = (ftObj, key) => {
    const direct = Number(ftObj[key]);
    const grp = SYNC_KEY_TO_GROUP[key];
    const grpTs = grp ? Number(ftObj[grp]) : 0;
    return Math.max(
      Number.isFinite(direct) && direct > 0 ? Math.floor(direct) : 0,
      Number.isFinite(grpTs) && grpTs > 0 ? Math.floor(grpTs) : 0,
    );
  };

  const merged = safeCloneForSync(localObj);
  if (!merged || typeof merged !== 'object') {
    return deepMergeConfig(remoteCfg);
  }

  for (const key of SYNC_CONFIG_WHITELIST) {
    if (key === 'scheduleSeed') continue;
    const remoteHasKey = Object.prototype.hasOwnProperty.call(remoteCfg, key) && remoteCfg[key] !== undefined;
    if (!remoteHasKey) continue;

    let keyRemoteWins = remoteWinsOverall;
    if (hasLocal && (hasLocalFT || hasRemoteFT)) {
      const lKeyTs = getFieldTs(localFT, key);
      const rKeyTs = getFieldTs(remoteFT, key);
      // 两端有分组时钟时，缺少某组意味着该组未改动。
      if (hasLocalFT && hasRemoteFT && (lKeyTs || rKeyTs)) {
        keyRemoteWins = rKeyTs >= lKeyTs;
      } else if (lKeyTs || rKeyTs) {
        keyRemoteWins = (rKeyTs || remoteUpdatedAt) > (lKeyTs || localUpdatedAt);
      }
    }

    if (key === 'endpoints') {
      merged.endpoints = mergeEndpointsSafely(localObj.endpoints, remoteCfg.endpoints, keyRemoteWins);
    } else if (keyRemoteWins) {
      merged[key] = safeCloneForSync(remoteCfg[key]);
    }
  }

  // CRITICAL INVARIANT: 永不用远端空 llmPresets 覆盖本机预设
  if (Array.isArray(localObj.llmPresets) && localObj.llmPresets.length > 0) {
    merged.llmPresets = localObj.llmPresets;
  } else if (Array.isArray(_cachedIdbPresets) && _cachedIdbPresets.length > 0) {
    merged.llmPresets = _cachedIdbPresets;
  }

  // scheduleSeed 沿用服务端优先规则（v1.9.24）
  const localSeed = normalizeScheduleSeed(localObj.scheduleSeed);
  if (unpacked.scheduleSeed !== null) {
    merged.scheduleSeed = unpacked.scheduleSeed;
  } else if (localSeed !== null) {
    merged.scheduleSeed = localSeed;
  }

  // 合并时间戳元数据
  const mergedUpdatedAt = Math.max(localUpdatedAt, remoteUpdatedAt);
  if (mergedUpdatedAt > 0) {
    merged._updatedAt = mergedUpdatedAt;
  }
  const mergedFT = { ...localFT };
  for (const [k, v] of Object.entries(remoteFT)) {
    mergedFT[k] = Math.max(Number(mergedFT[k]) || 0, v);
  }
  if (Object.keys(mergedFT).length > 0) {
    merged._fieldTimestamps = mergedFT;
  }

  return deepMergeConfig(merged);
}

const SCHEDULE_SEED_MODULO = 600000;

function normalizeScheduleSeed(val) {
  if (
    val === null ||
    val === undefined ||
    typeof val === 'boolean' ||
    typeof val === 'object' ||
    Array.isArray(val) ||
    (typeof val !== 'number' && typeof val !== 'string') ||
    (typeof val === 'string' && !val.trim())
  ) return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 0 || n >= SCHEDULE_SEED_MODULO) return null;
  return n;
}

function generateScheduleSeed() {
  try {
    const c = (typeof globalThis !== 'undefined' && globalThis.crypto) || (typeof crypto !== 'undefined' ? crypto : null);
    if (c && typeof c.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      const limit = Math.floor(0x100000000 / SCHEDULE_SEED_MODULO) * SCHEDULE_SEED_MODULO;
      for (let i = 0; i < 16; i++) {
        c.getRandomValues(buf);
        if (buf[0] < limit) return buf[0] % SCHEDULE_SEED_MODULO;
      }
    }
  } catch (err) { storageWarning('generateScheduleSeed', err); }
  return Math.floor(Math.random() * SCHEDULE_SEED_MODULO);
}

function syncScheduleSeedToST(ctx, cfg, seed) {
  if (!ctx || !ctx.extensionSettings) return false;
  const validSeed = normalizeScheduleSeed(seed);
  if (validSeed === null) return false;
  try {
    const curExt = ctx.extensionSettings[EXT_ID];
    const baseCfg = cfg && typeof cfg === 'object' ? { ...cfg, scheduleSeed: validSeed } : { scheduleSeed: validSeed };
    const existingTs = extractRemoteUpdatedAt(curExt);
    if (curExt && typeof curExt === 'object' && isAllWipeTombstone(curExt)) {
      return false;
    }
    const existingTombstone = (curExt && typeof curExt === 'object' && curExt._tombstone && typeof curExt._tombstone === 'object')
      ? sanitizeSyncValue(curExt._tombstone)
      : null;
    const envelope = buildStSettingsEnvelope(baseCfg, {
      updatedAt: Number(baseCfg._updatedAt) || existingTs || nextMonotonicUpdatedAt(0),
      fieldTimestamps: baseCfg._fieldTimestamps || (curExt?._syncSchema === SYNC_SCHEMA_VERSION ? curExt.cfgMeta?.fieldTimestamps : undefined),
      cloudState: curExt && typeof curExt === 'object' ? curExt.cloudState : undefined,
    });
    const nextExt = (curExt && typeof curExt === 'object' && curExt._syncSchema === SYNC_SCHEMA_VERSION)
      ? { ...curExt, ...envelope, scheduleSeed: validSeed }
      : envelope;
    if (existingTombstone) {
      nextExt._tombstone = existingTombstone;
    }
    ctx.extensionSettings[EXT_ID] = nextExt;
    if (typeof ctx.saveSettingsDebounced === 'function') {
      scheduleStSettingsSync(nextExt);
    }
    return true;
  } catch {
    return false;
  }
}

function ensureScheduleSeed(cfg) {
  if (!cfg || typeof cfg !== 'object') return generateScheduleSeed();
  let stSeed = null;
  let ctx = null;
  try {
    ctx = getSTContext();
    stSeed = extractRemoteScheduleSeed(ctx?.extensionSettings?.[EXT_ID]);
  } catch (err) { storageWarning('ensureScheduleSeed', err); }
  const localSeed = normalizeScheduleSeed(cfg.scheduleSeed);

  if (stSeed !== null && stSeed !== localSeed) {
    cfg.scheduleSeed = stSeed;
    try {
      const topWin = getTopWin();
      const raw = topWin.localStorage?.getItem(STORAGE_KEY);
      const next = raw ? { ...JSON.parse(raw), scheduleSeed: stSeed } : { ...cfg, llmPresets: [], endpoints: (cfg.endpoints || []).map((ep) => ({ ...ep, models: Array.isArray(ep.models) ? ep.models.slice(0, 60) : [] })), scheduleSeed: stSeed };
      topWin.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) { storageWarning('ensureScheduleSeed', err); }
    return stSeed;
  }

  if (localSeed !== null) {
    cfg.scheduleSeed = localSeed;
    if (ctx && ctx.extensionSettings) {
      try {
        const curExt = ctx.extensionSettings[EXT_ID];
        const curExtSeed = extractRemoteScheduleSeed(curExt);
        if (!curExt || typeof curExt !== 'object' || curExt._syncSchema !== SYNC_SCHEMA_VERSION || curExtSeed !== localSeed) {
          syncScheduleSeedToST(ctx, cfg, localSeed);
        }
      } catch (err) { storageWarning('ensureScheduleSeed', err); }
    }
    return localSeed;
  }

  const freshSeed = generateScheduleSeed();
  cfg.scheduleSeed = freshSeed;
  try {
    const topWin = getTopWin();
    const slimCfg = {
      ...cfg,
      llmPresets: [],
      endpoints: (cfg.endpoints || []).map((ep) => ({ ...ep, models: Array.isArray(ep.models) ? ep.models.slice(0, 60) : [] })),
      scheduleSeed: freshSeed,
    };
    topWin.localStorage?.setItem(STORAGE_KEY, JSON.stringify(slimCfg));
  } catch (err) { storageWarning('ensureScheduleSeed', err); }
  if (ctx && ctx.extensionSettings) {
    syncScheduleSeedToST(ctx, cfg, freshSeed);
  }
  return freshSeed;
}

function getScheduleSeed() {
  if (_memConfigHydrated && _memConfigCache && typeof _memConfigCache === 'object') {
    const ensured = ensureScheduleSeed(_memConfigCache);
    return ensured !== null ? ensured : 0;
  }
  const cfg = loadConfig();
  const s = normalizeScheduleSeed(cfg?.scheduleSeed);
  return s !== null ? s : 0;
}

function normalizeModuleRouting(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const normMem = (val, defMode) => (['ai', 'local', 'disabled'].includes(val) ? val : defMode);
  const normRounds = (val, defVal) => {
    if (
      val === null ||
      val === undefined ||
      typeof val === 'boolean' ||
      typeof val === 'object' ||
      Array.isArray(val) ||
      (typeof val !== 'number' && typeof val !== 'string') ||
      (typeof val === 'string' && !val.trim())
    ) return defVal;
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 ? Math.min(100, Math.round(n)) : defVal;
  };
  const tp = r.taopi && typeof r.taopi === 'object' ? r.taopi : {};
  const cm = r.card_mod && typeof r.card_mod === 'object' ? r.card_mod : {};
  const dg = r.diag && typeof r.diag === 'object' ? r.diag : {};
  const pr = r.preset && typeof r.preset === 'object' ? r.preset : {};
  const mm = r.memory && typeof r.memory === 'object' ? r.memory : {};
  return {
    taopi: {
      api: typeof tp.api === 'string' ? tp.api : '',
      preset: typeof tp.preset === 'string' ? tp.preset : '',
    },
    card_mod: {
      api: typeof cm.api === 'string' ? cm.api : '',
      preset: typeof cm.preset === 'string' ? cm.preset : '',
      memMode: normMem(cm.memMode, 'disabled'),
      keepRounds: normRounds(cm.keepRounds, 25),
    },
    diag: {
      api: typeof dg.api === 'string' ? dg.api : '',
      preset: typeof dg.preset === 'string' ? dg.preset : '',
      memMode: normMem(dg.memMode, 'disabled'),
      keepRounds: normRounds(dg.keepRounds, 15),
    },
    preset: {
      api: typeof pr.api === 'string' ? pr.api : '',
      preset: typeof pr.preset === 'string' ? pr.preset : '',
      memMode: normMem(pr.memMode, 'disabled'),
      keepRounds: normRounds(pr.keepRounds, 25),
    },
    memory: {
      api: typeof mm.api === 'string' ? mm.api : '',
      preset: typeof mm.preset === 'string' ? mm.preset : '',
    },
  };
}

function deepMergeConfig(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const endpoints = Array.isArray(s.endpoints) && s.endpoints.length > 0
    ? s.endpoints.map((ep, idx) => ({
        id: ep.id || `ep_${idx}`,
        name: String(ep.name || String(idx + 1)),
        baseUrl: String(ep.baseUrl || '').trim(),
        apiKey: String(ep.apiKey || ''),
        model: String(ep.model || '').trim(),
        models: Array.isArray(ep.models) ? ep.models.map(String).filter(Boolean) : [],
        temperature: Number.isFinite(Number(ep.temperature)) ? Number(ep.temperature) : 1,
        maxTokens: Number.isFinite(Number(ep.maxTokens)) ? Number(ep.maxTokens) : 65536,
        stream: ep.stream !== false,
        sendTemperature: ep.sendTemperature !== false,
        supportsVision: ep.supportsVision !== false,
        ...(ep.enableTools !== undefined ? { enableTools: Boolean(ep.enableTools) } : {}),
        ...(ep.apiType !== undefined ? { apiType: String(ep.apiType) } : {}),
        ...(ep.enabled !== undefined ? { enabled: Boolean(ep.enabled) } : {}),
        ...(Number.isFinite(Number(ep.topP)) ? { topP: Number(ep.topP) } : {}),
        ...(Number.isFinite(Number(ep.timeout)) ? { timeout: Number(ep.timeout) } : {}),
        ...(ep.customParams && typeof ep.customParams === 'object' ? { customParams: safeCloneForSync(ep.customParams) } : {}),
      }))
    : DEFAULT_CONFIG.endpoints.map((e) => ({ ...e, models: [] }));

  const activeEndpointId = endpoints.some((e) => e.id === s.activeEndpointId)
    ? s.activeEndpointId
    : endpoints[0].id;

  const rawSel = s.context?.worldbookSelections;
  const worldbookSelections = (rawSel && typeof rawSel === 'object' && !Array.isArray(rawSel))
    ? rawSel
    : null;

  return {
    ...DEFAULT_CONFIG,
    ...s,
    workMode: s.workMode === 'card_mod' ? 'card_mod' : 'taopi',
    cardModSubMode: s.cardModSubMode === 'expert' ? 'expert' : 'normal',
    apiMode: s.apiMode === 'profile' ? 'profile' : 'custom',
    activeEndpointId,
    endpoints,
    customStandards: Array.isArray(s.customStandards) ? s.customStandards : [],
    activeLlmPresetId: (() => {
      const rawId = typeof s.activeLlmPresetId === 'string' ? s.activeLlmPresetId.trim() : '';
      if (!rawId && s.jbToolSink === false) return 'none';
      return rawId || '__builtin_jb__';
    })(),
    applyStPromptRegex: Boolean(s.applyStPromptRegex),
    llmPresets: Array.isArray(s.llmPresets) && s.llmPresets.length > 0
      ? s.llmPresets
      : (Array.isArray(_cachedIdbPresets) ? _cachedIdbPresets : []),
    moduleRouting: normalizeModuleRouting(s.moduleRouting),
    casualChatRouting: typeof normalizeCasualChatRouting === 'function' ? normalizeCasualChatRouting(s.casualChatRouting) : { enabled: Boolean(s.casualChatRouting?.enabled), api: String(s.casualChatRouting?.api || '').trim(), routerMode: 'local', supportsVision: s.casualChatRouting?.supportsVision !== false },
    personaMemory: (() => {
      const pm = s.personaMemory && typeof s.personaMemory === 'object' ? s.personaMemory : {};
      const n = Number(pm.cycleRounds);
      return {
        mode: pm.mode === 'ai' ? 'ai' : 'local',
        cycleRounds: Number.isFinite(n) && n >= 1 && n <= 200 ? Math.round(n) : 50,
      };
    })(),
    diagFastMode: Boolean(s.diagFastMode),
    scheduleSeed: normalizeScheduleSeed(s.scheduleSeed),
    presetTools: (() => {
      const defPt = DEFAULT_CONFIG.presetTools;
      const rawPt = s.presetTools && typeof s.presetTools === 'object' ? s.presetTools : {};
      const rawMax = Number(rawPt.maxRounds);
      const maxRounds = Number.isFinite(rawMax) && rawMax >= 0 && rawMax <= 99 ? Math.round(rawMax) : defPt.maxRounds;
      const selected = Array.isArray(rawPt.selected)
        ? Array.from(new Set(rawPt.selected.map(String).filter(Boolean)))
        : [...defPt.selected];
      return {
        enabled: Boolean(rawPt.enabled),
        maxRounds,
        selected,
      };
    })(),
    context: {
      ...DEFAULT_CONFIG.context,
      ...(s.context && typeof s.context === 'object' ? s.context : {}),
      worldbookSelections,
    },
    knowledge: {
      ...DEFAULT_CONFIG.knowledge,
      ...(s.knowledge && typeof s.knowledge === 'object' ? s.knowledge : {}),
    },
    normalPrefs: {
      ...DEFAULT_CONFIG.normalPrefs,
      ...(s.normalPrefs && typeof s.normalPrefs === 'object' ? s.normalPrefs : {}),
    },
    expertCardModules: {
      ...DEFAULT_CONFIG.expertCardModules,
      ...(s.expertCardModules && typeof s.expertCardModules === 'object' ? s.expertCardModules : {}),
      variables: s.expertCardModules?.variables !== undefined ? Boolean(s.expertCardModules.variables) : true,
    },
    album: {
      ...DEFAULT_CONFIG.album,
      ...(s.album && typeof s.album === 'object' ? s.album : {}),
    },
    ui: {
      ...DEFAULT_CONFIG.ui,
      ...(s.ui && typeof s.ui === 'object' ? s.ui : {}),
    },
    ...(s._fieldTimestamps && typeof s._fieldTimestamps === 'object' ? { _fieldTimestamps: sanitizeFieldTimestamps(s._fieldTimestamps) } : {}),
  };
}

let _memConfigCache = null;
let _memConfigHydrated = false;
let _lastSeedReconcileTs = 0;
let _idbConfigHydrated = false;
let _localStorageSaveFailed = false;
let _lastConfigIdbSavePromise = Promise.resolve(true);

function _fastCloneMergedConfig(m) {
  const presetsSrc = (Array.isArray(m.llmPresets) && m.llmPresets.length > 0)
    ? m.llmPresets
    : (Array.isArray(_cachedIdbPresets) ? _cachedIdbPresets : []);
  return {
    ...m,
    endpoints: Array.isArray(m.endpoints)
      ? m.endpoints.map((ep) => ({
          ...ep,
          models: Array.isArray(ep.models) ? ep.models.slice() : [],
          ...(ep.customParams && typeof ep.customParams === 'object' ? { customParams: { ...ep.customParams } } : {}),
        }))
      : DEFAULT_CONFIG.endpoints.map((e) => ({ ...e, models: [] })),
    customStandards: Array.isArray(m.customStandards) ? m.customStandards.slice() : [],
    llmPresets: presetsSrc,
    moduleRouting: m.moduleRouting ? {
      taopi: { ...m.moduleRouting.taopi },
      card_mod: { ...m.moduleRouting.card_mod },
      diag: { ...m.moduleRouting.diag },
      preset: { ...m.moduleRouting.preset },
      memory: { ...m.moduleRouting.memory },
    } : normalizeModuleRouting(null),
    casualChatRouting: m.casualChatRouting ? { ...m.casualChatRouting } : { enabled: false, api: '' },
    personaMemory: m.personaMemory ? { ...m.personaMemory } : { mode: 'local', cycleRounds: 50 },
    presetTools: m.presetTools ? { ...m.presetTools, selected: Array.isArray(m.presetTools.selected) ? m.presetTools.selected.slice() : [] } : { ...DEFAULT_CONFIG.presetTools, selected: [...DEFAULT_CONFIG.presetTools.selected] },
    context: m.context ? {
      ...m.context,
      worldbookSelections: m.context.worldbookSelections && typeof m.context.worldbookSelections === 'object'
        ? { ...m.context.worldbookSelections }
        : m.context.worldbookSelections,
    } : { ...DEFAULT_CONFIG.context },
    knowledge: m.knowledge ? { ...m.knowledge } : { ...DEFAULT_CONFIG.knowledge },
    normalPrefs: m.normalPrefs ? { ...m.normalPrefs } : { ...DEFAULT_CONFIG.normalPrefs },
    expertCardModules: m.expertCardModules ? { ...m.expertCardModules } : { ...DEFAULT_CONFIG.expertCardModules },
    album: m.album ? { ...m.album } : { ...DEFAULT_CONFIG.album },
    ui: m.ui ? { ...m.ui } : { ...DEFAULT_CONFIG.ui },
    ...(m._fieldTimestamps ? { _fieldTimestamps: { ...m._fieldTimestamps } } : {}),
  };
}

function invalidateConfigCache() {
  _memConfigHydrated = false;
  _memConfigCache = null;
  _lastSeedReconcileTs = 0;
}

function onConfigStorageEvent(ev) {
  if (!ev || !ev.key || ev.key === STORAGE_KEY) invalidateConfigCache();
}

function bindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.addEventListener !== 'function') return;
    if (typeof _tw.__mkwCfgStorageHandler === 'function') {
      try { _tw.removeEventListener('storage', _tw.__mkwCfgStorageHandler); } catch (err) { storageWarning('bindConfigStorageListener', err); }
    }
    _tw.__mkwCfgStorageHandler = onConfigStorageEvent;
    _tw.__mkwCfgStorageBound = true;
    _tw.addEventListener('storage', onConfigStorageEvent);
  } catch (err) { storageWarning('bindConfigStorageListener', err); }
}

function unbindConfigStorageListener() {
  try {
    const _tw = getTopWin();
    if (!_tw || typeof _tw.removeEventListener !== 'function') return;
    const fn = _tw.__mkwCfgStorageHandler || onConfigStorageEvent;
    _tw.removeEventListener('storage', fn);
    delete _tw.__mkwCfgStorageHandler;
    _tw.__mkwCfgStorageBound = false;
  } catch (err) { storageWarning('unbindConfigStorageListener', err); }
}

bindConfigStorageListener();

function buildSlimLocalConfig(cfg) {
  return {
    ...cfg,
    llmPresets: [],
    endpoints: (cfg?.endpoints || []).map((ep) => ({
      ...ep,
      models: Array.isArray(ep.models) ? ep.models.slice(0, 60) : [],
    })),
  };
}

function loadConfig(bypassCache = false) {
  const finalizeCfg = (cfgObj) => {
    ensureScheduleSeed(cfgObj);
    _memConfigCache = deepMergeConfig(cfgObj);
    _memConfigHydrated = true;
    _lastSeedReconcileTs = Date.now();
    return _fastCloneMergedConfig(_memConfigCache);
  };
  if (!bypassCache && _memConfigHydrated && _memConfigCache && typeof _memConfigCache === 'object') {
    const now = Date.now();
    if (now - _lastSeedReconcileTs > 1500) {
      _lastSeedReconcileTs = now;
      ensureScheduleSeed(_memConfigCache);
    }
    return _fastCloneMergedConfig(_memConfigCache);
  }
  if (_localStorageSaveFailed && _memConfigCache && typeof _memConfigCache === 'object') {
    return _fastCloneMergedConfig(_memConfigCache);
  }
  const topWin = getTopWin();
  let localParsed = null;
  try {
    const raw = topWin.localStorage?.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') localParsed = parsed;
    }
  } catch (err) { storageWarning('loadConfig', err); }
  let remoteRaw = null;
  let remoteAllWipeBlocked = false;
  try {
    const ctx = getSTContext();
    const ext = ctx?.extensionSettings?.[EXT_ID];
    if (ext && typeof ext === 'object') {
      if (ext._tombstone && typeof ext._tombstone === 'object' && ext._tombstone.mode === 'all') {
        const meta = loadSyncLocalMeta();
        const wipedAt = Number(ext._tombstone.wipedAt) || 0;
        if (wipedAt > meta.lastAppliedTombstoneAt && ext._tombstone.deviceId !== getSyncDeviceId()) {
          remoteAllWipeBlocked = true;
        }
      }
      if (!isAllWipeTombstone(ext)) {
        remoteRaw = ext;
      }
    }
  } catch (err) { storageWarning('loadConfig', err); }

  if (remoteAllWipeBlocked) {
    return finalizeCfg(deepMergeConfig({}));
  }

  if (localParsed && remoteRaw) {
    const merged = mergeRemoteConfigWithLocal(localParsed, remoteRaw);
    const localTs = Number(localParsed._updatedAt) || 0;
    const remoteTs = extractRemoteUpdatedAt(remoteRaw);
    if (remoteTs > localTs || JSON.stringify(localParsed._fieldTimestamps) !== JSON.stringify(merged._fieldTimestamps)) {
      try {
        topWin.localStorage?.setItem(STORAGE_KEY, JSON.stringify(buildSlimLocalConfig(merged)));
      } catch (err) { storageWarning('loadConfig', err); }
    }
    return finalizeCfg(merged);
  }
  if (localParsed) {
    return finalizeCfg(deepMergeConfig(localParsed));
  }
  if (remoteRaw) {
    return finalizeCfg(mergeRemoteConfigWithLocal({}, remoteRaw));
  }
  return finalizeCfg(deepMergeConfig({}));
}

function syncConfigFromHost() {
  try {
    const ctx = getSTContext();
    const remoteRaw = ctx?.extensionSettings?.[EXT_ID];
    if (!remoteRaw || typeof remoteRaw !== 'object' || isAllWipeTombstone(remoteRaw)) {
      return { updated: false, cfg: null };
    }
    const remote = unpackRemoteConfigEnvelope(remoteRaw);
    if (!remote?.updatedAt) return { updated: false, cfg: null };
    const current = loadConfig();
    const localFT = sanitizeFieldTimestamps(current._fieldTimestamps);
    const remoteFT = remote.fieldTimestamps;
    const localTs = Number(current._updatedAt) || 0;
    const bothTracked = Object.keys(localFT).length > 0 && Object.keys(remoteFT).length > 0;
    const newerGroup = (a, b) => Object.keys(a).some((k) => a[k] > (b[k] || 0));
    const push = bothTracked ? newerGroup(localFT, remoteFT) : localTs > remote.updatedAt;
    const pull = remote.updatedAt > localTs || (bothTracked && newerGroup(remoteFT, localFT));
    if (!push && !pull) return { updated: false, cfg: null };
    const merged = mergeRemoteConfigWithLocal(current, remoteRaw);
    if (!push) _lastStSyncedJson = JSON.stringify(remoteRaw);
    saveConfig(merged, { _fromGateway: true, _skipHostWrite: !push });
    return { updated: pull, cfg: merged, published: push };
    } catch (err) {
      storageWarning('同步宿主配置', err);
    return { updated: false, cfg: null };
  }
}

function hasNonEmptyIdbEndpointData(endpoints) {
  if (!Array.isArray(endpoints) || endpoints.length === 0) return false;
  if (endpoints.length > 1) return true;
  return endpoints.some((ep) => {
    if (!ep || typeof ep !== 'object') return false;
    if (String(ep.apiKey || '').trim()) return true;
    if (Array.isArray(ep.models) && ep.models.length > 0) return true;
    const base = String(ep.baseUrl || '').trim();
    if (base && base !== 'https://api.openai.com/v1') return true;
    return false;
  });
}

function isDefaultBlankEndpoints(endpoints) {
  if (!Array.isArray(endpoints) || endpoints.length === 0) return true;
  if (endpoints.length !== 1) return false;
  const ep = endpoints[0];
  if (!ep || typeof ep !== 'object') return true;
  const hasKey = Boolean(String(ep.apiKey || '').trim());
  const hasModels = Array.isArray(ep.models) && ep.models.length > 0;
  const base = String(ep.baseUrl || '').trim();
  const isDefaultUrl = !base || base === 'https://api.openai.com/v1';
  const isDefaultId = !ep.id || ep.id === 'ep_default';
  return !hasKey && !hasModels && isDefaultUrl && isDefaultId;
}

function mergeIdbSecretsIntoConfig(targetCfg, idbCfg) {
  if (!targetCfg || typeof targetCfg !== 'object') return targetCfg;
  if (!idbCfg || typeof idbCfg !== 'object') return targetCfg;

  const next = { ...targetCfg };
  const idbEps = Array.isArray(idbCfg.endpoints) ? idbCfg.endpoints : [];
  const curEps = Array.isArray(next.endpoints) ? next.endpoints : [];

  if (idbEps.length > 0) {
    if (isDefaultBlankEndpoints(curEps) && hasNonEmptyIdbEndpointData(idbEps)) {
      next.endpoints = idbEps.map((ep) => ({
        ...ep,
        models: Array.isArray(ep?.models) ? ep.models.slice() : [],
      }));
      if (idbCfg.activeEndpointId && next.endpoints.some((e) => e && e.id === idbCfg.activeEndpointId)) {
        next.activeEndpointId = idbCfg.activeEndpointId;
      }
    } else if (curEps.length > 0) {
      const idbEpMap = new Map();
      for (const iep of idbEps) {
        if (iep && iep.id) idbEpMap.set(String(iep.id), iep);
      }
      next.endpoints = curEps.map((ep) => {
        if (!ep || typeof ep !== 'object') return ep;
        const iep = ep.id ? idbEpMap.get(String(ep.id)) : null;
        if (!iep) return ep;
        const curKey = String(ep.apiKey || '');
        const idbKey = String(iep.apiKey || '');
        const curModels = Array.isArray(ep.models) ? ep.models : [];
        const idbModels = Array.isArray(iep.models) ? iep.models : [];
        return {
          ...ep,
          apiKey: curKey || idbKey,
          models: curModels.length > 0 ? curModels : idbModels.slice(),
        };
      });
    }
  }

  if (
    (!Array.isArray(next.llmPresets) || next.llmPresets.length === 0) &&
    Array.isArray(idbCfg.llmPresets) &&
    idbCfg.llmPresets.length > 0
  ) {
    next.llmPresets = idbCfg.llmPresets;
  }

  return next;
}

async function loadConfigFromIDB() {
  try {
    const db = await openLocalDB();
    try {
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction('kv_config', 'readonly');
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
        const req = tx.objectStore('kv_config').get('main_cfg');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      _idbConfigHydrated = true;
      if (rec && rec.cfg && typeof rec.cfg === 'object') {
        if (Array.isArray(rec.cfg.llmPresets) && (rec.cfg.llmPresets.length > 0 || !Array.isArray(_cachedIdbPresets))) {
          _cachedIdbPresets = rec.cfg.llmPresets;
        }
        const mergedIdb = deepMergeConfig(rec.cfg);
        ensureScheduleSeed(mergedIdb);
        if (_memConfigCache && typeof _memConfigCache === 'object') {
          const nextMem = mergeIdbSecretsIntoConfig(_memConfigCache, mergedIdb);
          _memConfigCache = deepMergeConfig(nextMem);
          _memConfigHydrated = true;
        }
        return mergedIdb;
      }
    } finally {
      }
  } catch (err) { storageWarning('loadConfigFromIDB', err); }
  return null;
}

async function hydrateConfigFromIDB() {
  return loadConfigFromIDB();
}

async function persistConfigToIDB(cfgObj) {
  if (Array.isArray(cfgObj?.llmPresets) && (_idbConfigHydrated || cfgObj.llmPresets.length > 0)) {
    _cachedIdbPresets = cfgObj.llmPresets;
  }
  try {
    const db = await openLocalDB();
    try {
      let persistedCfg = cfgObj;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv_config', 'readwrite');
        const store = tx.objectStore('kv_config');
        const commitWrite = (finalCfg) => {
          persistedCfg = finalCfg;
          if (Array.isArray(finalCfg?.llmPresets) && (_idbConfigHydrated || finalCfg.llmPresets.length > 0)) {
            _cachedIdbPresets = finalCfg.llmPresets;
          }
          store.put({ key: 'main_cfg', updatedAt: Date.now(), cfg: finalCfg });
        };
        if (!_idbConfigHydrated) {
          const getReq = store.get('main_cfg');
          getReq.onsuccess = () => {
            const existingRec = getReq.result;
            const merged = (existingRec && existingRec.cfg && typeof existingRec.cfg === 'object')
              ? mergeIdbSecretsIntoConfig(cfgObj, existingRec.cfg)
              : cfgObj;
            commitWrite(merged);
          };
          getReq.onerror = () => {
            commitWrite(cfgObj);
          };
        } else {
          commitWrite(cfgObj);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
      if (!_idbConfigHydrated && persistedCfg !== cfgObj && _memConfigCache && typeof _memConfigCache === 'object') {
        _memConfigCache = deepMergeConfig(mergeIdbSecretsIntoConfig(_memConfigCache, persistedCfg));
      }
      return true;
    } finally {
      }
  } catch (err) {
    storageWarning('写入配置数据库', err);
    return false;
  }
}

function updateConfig(mutator, { reason = '', sync = true, fieldGroup = '' } = {}) {
  const cachedSnap = (_memConfigCache && typeof _memConfigCache === 'object') ? _memConfigCache : null;
  // loadConfig() 返回的就是 deepMergeConfig 生成的全新副本，无需再次深合并（避免每次改配置多跑一遍深拷贝）
  const draft = loadConfig();

  // 防竞态保护：确保已水合的本机 apiKey / models / llmPresets 绝不因缓存失效而意外丢失
  if (cachedSnap && Array.isArray(cachedSnap.endpoints) && Array.isArray(draft.endpoints)) {
    const cachedEpMap = new Map();
    for (const cep of cachedSnap.endpoints) {
      if (cep && cep.id) cachedEpMap.set(String(cep.id), cep);
    }
    draft.endpoints = draft.endpoints.map((ep) => {
      const cep = ep && ep.id ? cachedEpMap.get(String(ep.id)) : null;
      if (!cep) return ep;
      return {
        ...ep,
        apiKey: ep.apiKey || String(cep.apiKey || ''),
        models: (Array.isArray(ep.models) && ep.models.length > 0)
          ? ep.models
          : (Array.isArray(cep.models) ? cep.models.slice() : []),
      };
    });
  }
  if (!Array.isArray(draft.llmPresets) || draft.llmPresets.length === 0) {
    if (Array.isArray(cachedSnap?.llmPresets) && cachedSnap.llmPresets.length > 0) {
      draft.llmPresets = cachedSnap.llmPresets;
    } else if (Array.isArray(_cachedIdbPresets) && _cachedIdbPresets.length > 0) {
      draft.llmPresets = _cachedIdbPresets;
    }
  }

  const prevUpdatedAt = Math.max(Number(draft._updatedAt) || 0, Number(_memConfigCache?._updatedAt) || 0);
  let nextDraft = draft;
  if (typeof mutator === 'function') {
    const res = mutator(draft);
    if (res && typeof res === 'object' && res !== draft) {
      nextDraft = res;
    }
  } else if (mutator && typeof mutator === 'object') {
    Object.assign(draft, mutator);
  }

  const nextTs = nextMonotonicUpdatedAt(prevUpdatedAt);
  nextDraft._updatedAt = nextTs;
  const canonicalFieldGroup = normalizeSyncFieldGroup(fieldGroup);
  if (canonicalFieldGroup) {
    nextDraft._fieldTimestamps = {
      ...sanitizeFieldTimestamps(nextDraft._fieldTimestamps),
      [canonicalFieldGroup]: nextTs,
    };
  }

  saveConfig(nextDraft, { _fromGateway: true, sync, reason });
  return deepMergeConfig(nextDraft);
}

function saveConfig(cfg, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  if (cfg && typeof cfg === 'object') {
    const validSeed = normalizeScheduleSeed(cfg.scheduleSeed);
    if (validSeed === null) {
      const existing = normalizeScheduleSeed(_memConfigCache?.scheduleSeed);
      cfg.scheduleSeed = existing !== null ? existing : generateScheduleSeed();
    } else {
      cfg.scheduleSeed = validSeed;
    }
    if (!options._fromGateway) {
      cfg._updatedAt = nextMonotonicUpdatedAt(
        Math.max(Number(cfg._updatedAt) || 0, Number(_memConfigCache?._updatedAt) || 0)
      );
    }
  }
  const topWin = getTopWin();
  // 精简写入 localStorage（把体积大的 llmPresets 与长 models 列表留给 IndexedDB，绝不与可视化前端等其他脚本争抢 localStorage 配额）
  const slimCfg = buildSlimLocalConfig(cfg);
  const payloadStr = JSON.stringify(slimCfg);
  let savedLocal = false;
  try {
    const ls = topWin.localStorage;
    if (ls) {
      ls.setItem(STORAGE_KEY, payloadStr);
      savedLocal = ls.getItem(STORAGE_KEY) !== null;
    }
  } catch (err) { storageWarning('saveConfig', err); }
  // 完整配置（含全部外置预设、完整模型列表与 API Key）存独立 IndexedDB
  const idbPromise = persistConfigToIDB(cfg);
  _lastConfigIdbSavePromise = idbPromise;
  _localStorageSaveFailed = !savedLocal;
  _memConfigCache = deepMergeConfig(cfg || {});
  _memConfigHydrated = true;
  if (!savedLocal) {
    Promise.resolve(idbPromise).then((savedIdb) => {
      if (!savedIdb) {
        try {
          if (typeof window.__mkwOnConfigSaveFailed === 'function') {
            window.__mkwOnConfigSaveFailed();
          } else if (typeof getTopWin === 'function' && typeof getTopWin().__mkwOnConfigSaveFailed === 'function') {
            getTopWin().__mkwOnConfigSaveFailed();
          }
        } catch (err) { storageWarning('saveConfig', err); }
      }
    }).catch((err) => storageWarning('saveConfig', err));
  }
  if (!options._skipHostWrite) {
    try {
      const ctx = getSTContext();
      if (ctx && ctx.extensionSettings) {
        const curExt = ctx.extensionSettings[EXT_ID];
        const envelope = buildStSettingsEnvelope(cfg, {
          updatedAt: cfg?._updatedAt,
          fieldTimestamps: cfg?._fieldTimestamps,
          cloudState: curExt && typeof curExt === 'object' ? curExt.cloudState : undefined,
        });
        const existingTombstone = (curExt && typeof curExt === 'object' && curExt._tombstone && typeof curExt._tombstone === 'object')
          ? sanitizeSyncValue(curExt._tombstone)
          : null;
        const nextExt = (curExt && typeof curExt === 'object' && curExt._syncSchema === SYNC_SCHEMA_VERSION)
          ? { ...curExt, ...envelope }
          : envelope;
        if (existingTombstone) {
          nextExt._tombstone = existingTombstone;
        }
        ctx.extensionSettings[EXT_ID] = nextExt;
        if (options.sync !== false && typeof ctx.saveSettingsDebounced === 'function') {
          scheduleStSettingsSync(nextExt);
        }
      }
    } catch (err) { storageWarning('saveConfig', err); }
  }
  return savedLocal;
}

let _stSettingsSyncTimer = null;
let _lastStSyncedJson = '';
const ST_SETTINGS_SYNC_DEBOUNCE_MS = 4000;

function cancelPendingStSettingsSync(resetSyncedState = false) {
  if (_stSettingsSyncTimer !== null) {
    try { clearTimeout(_stSettingsSyncTimer); } catch (err) { storageWarning('cancelPendingStSettingsSync', err); }
    _stSettingsSyncTimer = null;
  }
  if (resetSyncedState) {
    _lastStSyncedJson = '';
  }
}

function flushPendingStSettingsSync() {
  try {
    const hadTimer = _stSettingsSyncTimer !== null;
    if (hadTimer) {
      cancelPendingStSettingsSync(false);
    }
    const liveCtx = getSTContext();
    if (!liveCtx || !liveCtx.extensionSettings || typeof liveCtx.saveSettingsDebounced !== 'function') {
      return false;
    }
    const current = liveCtx.extensionSettings[EXT_ID];
    if (!current || typeof current !== 'object') return false;
    const liveJson = JSON.stringify(current);
    if (!hadTimer && liveJson === _lastStSyncedJson) return false;
    liveCtx.saveSettingsDebounced();
    _lastStSyncedJson = liveJson;
    return true;
  } catch (err) {
    storageWarning('提交宿主配置', err);
    return false;
  }
}

function scheduleStSettingsSync(sanitized) {
  // 性能修复：不再在每次配置写入时同步 JSON.stringify 整个配置信封（参数保留以兼容旧调用），
  // 改由 4 秒防抖定时器内比对当前扩展设置与上次已同步快照，等价去重且零交互卡顿。
  void sanitized;
  cancelPendingStSettingsSync();
  _stSettingsSyncTimer = setTimeout(() => {
    _stSettingsSyncTimer = null;
    try {
      const liveCtx = getSTContext();
      if (!liveCtx || !liveCtx.extensionSettings || typeof liveCtx.saveSettingsDebounced !== 'function') return;
      if (liveCtx.isGenerating) {
        scheduleStSettingsSync();
        return;
      }
      const current = liveCtx.extensionSettings[EXT_ID];
      if (!current || typeof current !== 'object') return;
      const liveJson = JSON.stringify(current);
      if (liveJson === _lastStSyncedJson) return;
      liveCtx.saveSettingsDebounced();
      _lastStSyncedJson = liveJson;
    } catch (err) { storageWarning('scheduleStSettingsSync', err); }
  }, ST_SETTINGS_SYNC_DEBOUNCE_MS);
  if (typeof _stSettingsSyncTimer?.unref === 'function') {
    try { _stSettingsSyncTimer.unref(); } catch (err) { storageWarning('scheduleStSettingsSync', err); }
  }
}

let _sharedLocalDb = null;
let _sharedLocalDbPromise = null;

function closeSharedLocalDB() {
  cancelPendingStSettingsSync();
  if (_sharedLocalDb) {
    _sharedLocalDb.onclose = _sharedLocalDb.onversionchange = null;
    try { _sharedLocalDb.close(); } catch (err) { storageWarning('关闭本地数据库', err); }
  }
  _sharedLocalDb = null;
  _sharedLocalDbPromise = null;
}

function ensureLocalDBStores(db) {
  if (!db) return;
  if (!db.objectStoreNames.contains('snapshots')) {
    db.createObjectStore('snapshots', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('external_kb')) {
    db.createObjectStore('external_kb', { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains('origin_backups')) {
    db.createObjectStore('origin_backups', { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains('kv_config')) {
    db.createObjectStore('kv_config', { keyPath: 'key' });
  }
}

function openLocalDB() {
  if (disposed) return Promise.reject(new Error('工坊已卸载'));
  if (_sharedLocalDb) return Promise.resolve(_sharedLocalDb);
  if (_sharedLocalDbPromise) return _sharedLocalDbPromise;
  const topWin = getTopWin();
  let failedSync = false;
  const pending = new Promise((resolve, reject) => {
    try {
      const idb = topWin.indexedDB || window.indexedDB;
      if (!idb) {
        failedSync = true;
        return reject(new Error('当前环境不支持 IndexedDB'));
      }
      const req = idb.open(SNAPSHOT_DB_NAME, SNAPSHOT_DB_VER);
      req.onupgradeneeded = (ev) => {
        ensureLocalDBStores(ev.target.result);
      };
      req.onsuccess = () => {
        const db = req.result;
        if (disposed || _sharedLocalDbPromise !== pending) {
          db.close();
          return reject(new Error('本地数据库连接已取消'));
        }
        _sharedLocalDb = db;
        try {
          db.onclose = () => { _sharedLocalDb = null; _sharedLocalDbPromise = null; };
          db.onversionchange = () => { closeSharedLocalDB(); };
        } catch (err) { storageWarning('openLocalDB', err); }
        resolve(db);
      };
      req.onerror = () => {
        if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
        reject(req.error || new Error('打开本地数据库失败'));
      };
      req.onblocked = () => {
        if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
        reject(new Error('打开本地数据库被阻塞'));
      };
    } catch (err) {
      failedSync = true;
      reject(err);
    }
  });
  if (!failedSync) {
    _sharedLocalDbPromise = pending;
    pending.catch(() => {
      if (_sharedLocalDbPromise === pending) _sharedLocalDbPromise = null;
    });
  } else {
    _sharedLocalDbPromise = null;
  }
  return pending;
}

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
const LS_CHAT_PREFIX = 'st_moka_chat_last_v1::';

async function loadCardChatSession(cardKey) {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const key = `chat_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        const idbTs = Number(rec.value.updatedAt) || 0;
        let lsParsed = null;
        try {
          const rawLs = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
          if (rawLs) lsParsed = JSON.parse(rawLs);
        } catch (err) { storageWarning('loadCardChatSession', err); }
        const lsTs = Number(lsParsed?.updatedAt) || 0;
        if (lsParsed && Array.isArray(lsParsed.history) && lsTs > idbTs) {
          return {
            history: lsParsed.history,
            summary: String(lsParsed.summary || ''),
          };
        }
        return {
          history: rec.value.history,
          summary: String(rec.value.summary || ''),
        };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadCardChatSession', err); }
  // 兜底读取同步 localStorage（防重启前 IDB 异步未落盘）
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        history: Array.isArray(parsed.history) ? parsed.history : [],
        summary: String(parsed.summary || ''),
      };
    }
  } catch (err) { storageWarning('loadCardChatSession', err); }
  return { history: [], summary: '' };
}

async function saveCardChatSession(cardKey, history = [], summary = '') {
  const cleanKey = String(cardKey || '__global_unassigned__');
  const key = `chat_session::${cleanKey}`;
  const leanHistory = (Array.isArray(history) ? history : []).slice(-60).map((m) => ({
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
    attachments: Array.isArray(m.attachments)
      ? m.attachments.map((a) => ({ name: a.name, kind: a.kind, kbStr: a.kbStr || '' }))
      : [],
  }));
  const isEmptySession = leanHistory.length === 0 && !String(summary || '').trim();
  // 1) 同步写入/物理清除 localStorage 兜底
  try {
    if (isEmptySession) {
      getTopWin().localStorage.removeItem(`${LS_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveCardChatSession', err); }
  // 2) 异步完整写入/物理删除 IndexedDB 记录（绝不留空壳垃圾）
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptySession) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch (err) { storageWarning('saveCardChatSession', err); }
}

// ==================== 自动诊断对话框按角色卡/聊天双通道持久化 (IndexedDB + localStorage 兜底，含时间戳) ====================
const LS_DIAG_CHAT_PREFIX = 'st_moka_diag_last_v1::';

async function loadDiagChatSession(diagKey) {
  const cleanKey = String(diagKey || '__global_diag__');
  const key = `diag_session::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history)) {
        return { history: rec.value.history, summary: String(rec.value.summary || '') };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadDiagChatSession', err); }
  try {
    const raw = getTopWin().localStorage.getItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || '') };
    }
  } catch (err) { storageWarning('loadDiagChatSession', err); }
  return { history: [], summary: '' };
}

async function saveDiagChatSession(diagKey, history = [], summary = '') {
  const cleanKey = String(diagKey || '__global_diag__');
  const key = `diag_session::${cleanKey}`;
  const leanHistory = (Array.isArray(history) ? history : []).slice(-60).map((m) => ({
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
  }));
  const isEmptyDiag = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyDiag) {
      getTopWin().localStorage.removeItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(`${LS_DIAG_CHAT_PREFIX}${cleanKey}`, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveDiagChatSession', err); }
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptyDiag) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() },
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch (err) { storageWarning('saveDiagChatSession', err); }
}


// v2.1.1 统筹生成文件大文本独立懒加载存储（避免 beforeContent/afterContent 塞爆 preset_chat 主记录）
async function savePresetFilePayload(fileKey, payload) {
  const cleanKey = String(fileKey || '').trim();
  if (!cleanKey || !payload || typeof payload !== 'object') return false;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readwrite');
    tx.objectStore('kv_config').put({
      key: `preset_file_v1::${cleanKey}`,
      value: {
        beforeContent: String(payload.beforeContent || ''),
        afterContent: String(payload.afterContent || ''),
        updatedAt: Date.now(),
      },
    });
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
    });
    return true;
  } catch (err) {
    storageWarning('savePresetFilePayload', err);
    return false;
  }
}

async function loadPresetFilePayload(fileKey) {
  const cleanKey = String(fileKey || '').trim();
  if (!cleanKey) return null;
  try {
    const db = await openLocalDB();
    const tx = db.transaction('kv_config', 'readonly');
    const rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const r = tx.objectStore('kv_config').get(`preset_file_v1::${cleanKey}`);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return rec && rec.value ? rec.value : null;
  } catch (err) {
    storageWarning('loadPresetFilePayload', err);
    return null;
  }
}

// ==================== 统一命名空间隔离记忆引擎 (diag / card_mod / preset_chat 等) ====================
async function loadScopedChatSession(namespace, scopeKey) {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readonly');
      const rec = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('kv_config').get(key);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (rec && rec.value && Array.isArray(rec.value.history) && rec.value.history.length > 0) {
        return { history: rec.value.history, summary: String(rec.value.summary || '') };
      }
    } finally {
      }
  } catch (err) { storageWarning('loadScopedChatSession', err); }
  try {
    const raw = getTopWin().localStorage.getItem(lsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { history: Array.isArray(parsed.history) ? parsed.history : [], summary: String(parsed.summary || '') };
    }
  } catch (err) { storageWarning('loadScopedChatSession', err); }
  return { history: [], summary: '' };
}

async function saveScopedChatSession(namespace, scopeKey, history = [], summary = '') {
  const ns = String(namespace || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanKey = String(scopeKey || '__global__');
  const key = `scoped_session::${ns}::${cleanKey}`;
  const lsKey = `st_moka_scoped_${ns}_v1::${cleanKey}`;
  // 自动防膨胀：最多保留 120 条，超出时优先裁掉最老的已归档原文（精华已保存在 summary 备忘录中）
  const rawArr = Array.isArray(history) ? history.slice() : [];
  const MAX_SCOPED_MSGS = 120;
  let trimmedArr = rawArr;
  if (rawArr.length > MAX_SCOPED_MSGS) {
    let over = rawArr.length - MAX_SCOPED_MSGS;
    trimmedArr = rawArr.filter((m) => {
      if (over > 0 && m && m.archivedInSummary) {
        over--;
        return false;
      }
      return true;
    });
    if (trimmedArr.length > MAX_SCOPED_MSGS) {
      trimmedArr = trimmedArr.slice(-MAX_SCOPED_MSGS);
    }
  }
  // v2.1.1 长期防膨胀：preset_chat 仅保留最近滑动窗口内的图片 dataUrl，剥离已入篮附件冗余全文
  let activeImgKeys = null;
  if (ns === 'preset_chat') {
    activeImgKeys = new Set();
    let wRem = typeof ATT_IMAGE_SLIDING_WINDOW === 'number' ? ATT_IMAGE_SLIDING_WINDOW : 4;
    for (let hi = trimmedArr.length - 1; hi >= 0; hi--) {
      const hm = trimmedArr[hi];
      if (!hm || hm.role !== 'user' || !Array.isArray(hm.sentImages)) continue;
      for (let ii = hm.sentImages.length - 1; ii >= 0; ii--) {
        const him = hm.sentImages[ii];
        if (!him || !him.dataUrl || him.muted) continue;
        if (him.forceWake || wRem > 0) {
          activeImgKeys.add(`${hi}:${ii}`);
          wRem = Math.max(0, wRem - 1);
        }
      }
    }
  }
  const leanHistory = trimmedArr.map((m, mIdx) => {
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
  });
  const isEmptyScoped = leanHistory.length === 0 && !String(summary || '').trim();
  try {
    if (isEmptyScoped) {
      getTopWin().localStorage.removeItem(lsKey);
    } else {
      const lsPayload = JSON.stringify({ history: leanHistory.slice(-16), summary: String(summary || ''), updatedAt: Date.now() });
      if (lsPayload.length < 180000) {
        getTopWin().localStorage.setItem(lsKey, lsPayload);
      }
    }
  } catch (err) { storageWarning('saveScopedChatSession', err); }
  try {
    const db = await openLocalDB();
    try {
      const tx = db.transaction('kv_config', 'readwrite');
      if (isEmptyScoped) {
        tx.objectStore('kv_config').delete(key);
      } else {
        tx.objectStore('kv_config').put({
          key,
          value: { history: leanHistory, summary: String(summary || ''), updatedAt: Date.now() }
        });
      }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted')); });
    } finally {
      }
  } catch (err) { storageWarning('saveScopedChatSession', err); }
}

/**
 * v1.7.3 个人跨角色卡闲聊记忆库（每人独立，不随切卡或清空房间消失，零 UI 暴露）
 * - IndexedDB kv_config: key = 'persona_chat_v1::' + personaId，上限 400 条（200 轮）
 * - 每条带 { ts, role, text, cardName, dept }，严格按 ts 升序存储
 */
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
function backupConfigWithoutSecrets(input) {
  return JSON.parse(JSON.stringify(input, (key, value) => {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return undefined;
    if (/^(?:x[-_])?api[-_]?key$|^(?:authorization|cookie|access[-_]?token|secret[-_]?key)$/i.test(key)) return '';
    if (key === 'baseUrl' && typeof value === 'string') return value.replace(/([?&](?:key|api[_-]?key|token)=)[^&]*/gi, '$1');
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
  for (const old of local.endpoints || []) {
    if (!old.apiKey) continue;
    const match = restored.endpoints.find((ep) => ep.id === old.id && ep.baseUrl === old.baseUrl);
    if (match) match.apiKey = old.apiKey;
    else {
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

const MKW_DraftStore = (() => {
  const SS_KEY = 'mkw_dialog_drafts_session_v1';
  const mem = Object.create(null);

  function readAllFromSession() {
    try {
      const raw = getTopWin().sessionStorage?.getItem(SS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    return {};
  }

  function writeAllToSession(obj) {
    try {
      getTopWin().sessionStorage?.setItem(SS_KEY, JSON.stringify(obj || {}));
    } catch {}
  }

  function resetOnHostBoot() {
    try {
      const topWin = getTopWin();
      if (topWin.__mkwDraftSessionInitialized) return;
      topWin.__mkwDraftSessionInitialized = true;
      for (const k of Object.keys(mem)) delete mem[k];
      topWin.sessionStorage?.removeItem(SS_KEY);
    } catch {}
  }

  function get(slotKey) {
    const k = String(slotKey || '').trim();
    if (!k) return '';
    if (Object.prototype.hasOwnProperty.call(mem, k)) {
      return String(mem[k] ?? '');
    }
    const all = readAllFromSession();
    const val = typeof all[k] === 'string' ? all[k] : '';
    mem[k] = val;
    return val;
  }

  let flushTimer = null;
  function flushToSession() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const all = readAllFromSession();
    for (const k of Object.keys(mem)) {
      if (mem[k]) all[k] = mem[k];
      else delete all[k];
    }
    writeAllToSession(all);
  }

  function set(slotKey, value, immediate = false) {
    const k = String(slotKey || '').trim();
    if (!k) return;
    const str = String(value ?? '');
    mem[k] = str;
    if (immediate || !str) {
      flushToSession();
      return;
    }
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flushToSession, 350);
  }

  function clear(slotKey) {
    set(slotKey, '', true);
  }

  function clearAll() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    for (const k of Object.keys(mem)) delete mem[k];
    try { getTopWin().sessionStorage?.removeItem(SS_KEY); } catch (err) { storageWarning('clearAll', err); }
    try {
      if (typeof window !== 'undefined' && window !== getTopWin()) {
        window.sessionStorage?.removeItem(SS_KEY);
      }
    } catch (err) { storageWarning('clearAll', err); }
  }

  function keys() { return Array.from(new Set([...Object.keys(readAllFromSession()), ...Object.keys(mem)])); }
  return { resetOnHostBoot, get, set, clear, clearAll, keys, flush: flushToSession };
})();


// ==================== v1.9.18 清空脚本本地数据（绝不触碰酒馆本体数据） ====================
const MKW_OWNED_LS_PREFIXES = [
  'st_tongren_taopi_',
  'st_moka_',
  'st_mkw_',
  'mkw_',
  'trtp_wn_',
];

function isMkwOwnedStorageKey(k) {
  const s = String(k || '');
  return MKW_OWNED_LS_PREFIXES.some((p) => s.startsWith(p));
}

function estimateWorkshopStorageBreakdown() {
  const res = { chatBytes: 0, albumKbBytes: 0, snapUpdBytes: 0, apiBytes: 0, totalBytes: 0, keyCount: 0 };
  try {
    const ls = getTopWin()?.localStorage;
    if (ls) {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (!k || !isMkwOwnedStorageKey(k)) continue;
        const val = ls.getItem(k) || '';
        const sz = (k.length + val.length) * 2;
        res.keyCount++;
        if (k === STORAGE_KEY) {
          res.apiBytes += sz;
        } else if (k.startsWith('st_moka_chat_') || k.startsWith('st_moka_diag_') || k.startsWith('st_moka_scoped_') || k.startsWith('st_moka_persona_') || k.startsWith('mkw_')) {
          res.chatBytes += sz;
        } else if (k.startsWith('st_moka_external_kb_')) {
          res.albumKbBytes += sz;
        } else {
          res.snapUpdBytes += sz;
        }
      }
    }
    res.totalBytes = res.chatBytes + res.albumKbBytes + res.snapUpdBytes + res.apiBytes;
  } catch (err) { storageWarning('estimateWorkshopStorageBreakdown', err); }
  return res;
}

function deleteIdbDatabaseSafe(dbName) {
  return new Promise((resolve) => {
    try {
      const idb = getTopWin()?.indexedDB || globalThis.indexedDB;
      if (!idb || typeof idb.deleteDatabase !== 'function') return resolve(false);
      const req = idb.deleteDatabase(dbName);
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      req.onsuccess = () => done(true);
      req.onerror = () => done(false);
      req.onblocked = () => done(true);
      setTimeout(() => done(true), 1500);
    } catch {
      resolve(false);
    }
  });
}

async function wipeAllWorkshopLocalData({ keepApi = true, _fromRemoteTombstone = false } = {}) {
  const prevSuppress = _suppressCloudPublish;
  _suppressCloudPublish = true;
  let removedLsKeys = 0;
  const dbNames = [
    typeof SNAPSHOT_DB_NAME === 'string' ? SNAPSHOT_DB_NAME : 'ST_Tongren_Taopi_DB_v1',
    typeof ALBUM_DB_NAME === 'string' ? ALBUM_DB_NAME : 'ST_Moka_Album_DB_v1',
    'ST_Moka_Updater_DB_v1',
  ];
  try {
    const deviceId = getSyncDeviceId();
    const existingMeta = loadSyncLocalMeta();
    let existingRemoteTs = 0;
    let existingTombTs = 0;
    try {
      const ext = getSTContext()?.extensionSettings?.[EXT_ID];
      existingRemoteTs = Math.max(extractRemoteUpdatedAt(ext), Number(ext?._updatedAt) || 0);
      existingTombTs = Number(ext?._tombstone?.wipedAt) || 0;
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    let preservedApi = null;
    if (keepApi) {
      try {
        const cur = loadConfig();
        if (cur && typeof cur === 'object') {
          const deepClone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
          preservedApi = {
            apiMode: cur.apiMode,
            activeEndpointId: cur.activeEndpointId,
            endpoints: Array.isArray(cur.endpoints) ? deepClone(cur.endpoints) : undefined,
            stProfileId: cur.stProfileId,
            activeLlmPresetId: cur.activeLlmPresetId,
            applyStPromptRegex: cur.applyStPromptRegex,
            jbToolSink: cur.jbToolSink,
            jbTrimRolls: cur.jbTrimRolls,
            llmPresets: Array.isArray(cur.llmPresets) ? deepClone(cur.llmPresets) : undefined,
            moduleRouting: cur.moduleRouting && typeof cur.moduleRouting === 'object' ? deepClone(cur.moduleRouting) : undefined,
            casualChatRouting: cur.casualChatRouting && typeof cur.casualChatRouting === 'object' ? deepClone(cur.casualChatRouting) : undefined,
          };
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    const wipedAt = !_fromRemoteTombstone
      ? nextMonotonicUpdatedAt(Math.max(
          existingMeta.lastAppliedTombstoneAt || 0,
          existingRemoteTs,
          existingTombTs,
          Number(_memConfigCache?._updatedAt) || 0,
        ))
      : (existingMeta.lastAppliedTombstoneAt || 0);

    // 同步清理内存与本地存储（确保远端墓碑触发时在任何 await 之前即刻生效，零脏读/零回弹）
    try { if (typeof MKW_Updater !== 'undefined') MKW_Updater.dispose?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try {
      if (typeof MKW_Personas !== 'undefined') {
        MKW_Personas.clearPantryAndDiary?.();
        MKW_Personas.clearLastTurnSig?.('all');
      }
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof MKW_BackstageLedger !== 'undefined') MKW_BackstageLedger.clear?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof closeSharedLocalDB === 'function') closeSharedLocalDB(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof closeSharedAlbumDB === 'function') closeSharedAlbumDB(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.clearAll?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    try { if (typeof clearApiDiagLogs === 'function') clearApiDiagLogs(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    // 清空模块内全部内存缓存（人设记忆/预设/快照/配置缓存/云端轻状态缓存）
    try {
      for (const k of Object.keys(PERSONA_MEM_CACHE)) delete PERSONA_MEM_CACHE[k];
      for (const k of Object.keys(PERSONA_LONG_CACHE)) delete PERSONA_LONG_CACHE[k];
      _hydratedPersonaIds.clear();
      _personaMemHydratedOnce = false;
      cancelIdlePersonaHydration();
      _cachedIdbPresets = null;
      _originBackupsCache = null;
      _localStorageSaveFailed = false;
      _cloudStateCache = Object.create(null);
      invalidateConfigCache();
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

    // 1. 删除本脚本专属 localStorage / sessionStorage 键（绝不碰酒馆本体键）
    const hosts = [];
    try { const tw = getTopWin(); if (tw) hosts.push(tw); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    if (typeof window !== 'undefined' && !hosts.includes(window)) hosts.push(window);
    for (const h of hosts) {
      try {
        const ls = h.localStorage;
        if (ls) {
          const toDel = [];
          for (let i = 0; i < ls.length; i++) {
            const k = ls.key(i);
            if (k && isMkwOwnedStorageKey(k)) toDel.push(k);
          }
          toDel.forEach((k) => { try { ls.removeItem(k); removedLsKeys++; } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); } });
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        const ss = h.sessionStorage;
        if (ss) {
          const toDelS = [];
          for (let i = 0; i < ss.length; i++) {
            const k = ss.key(i);
            if (k && isMkwOwnedStorageKey(k)) toDelS.push(k);
          }
          toDelS.forEach((k) => { try { ss.removeItem(k); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); } });
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 保留本机 deviceId 与已应用的墓碑时间戳（防止本机重复应用或误判）
    try { getTopWin()?.localStorage?.setItem(SYNC_DEVICE_ID_KEY, deviceId); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    saveSyncLocalMeta({
      lastSyncAt: 0,
      lastAppliedTombstoneAt: wipedAt,
      cloudTimestamps: {},
    });

    // 清空待同步的酒馆宿主设置定时器并重置上次同步快照，防止旧定时器在清理后触发
    cancelPendingStSettingsSync(true);

    // 1.5 若选择保留 API，在任何 await 之前先同步恢复内存缓存与精简 localStorage（暂不打开 IDB 以免与删库竞态）
    // 防止 syncAllCloudStateFromHost() 触发远端 data_only 墓碑后，同步调用 loadConfig() 回退读到宿主已脱敏的空 apiKey
    const cleanApiCfg = (keepApi && preservedApi)
      ? (() => {
          const next = deepMergeConfig({});
          Object.keys(preservedApi).forEach((k) => {
            if (preservedApi[k] !== undefined) next[k] = preservedApi[k];
          });
          next._updatedAt = wipedAt || nextMonotonicUpdatedAt(0);
          return next;
        })()
      : null;
    if (cleanApiCfg) {
      try {
        const slimApiStr = JSON.stringify(buildSlimLocalConfig(cleanApiCfg));
        getTopWin()?.localStorage?.setItem(STORAGE_KEY, slimApiStr);
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        _memConfigCache = deepMergeConfig(cleanApiCfg);
        _memConfigHydrated = true;
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 2. 异步清理羁绊与物理删除本脚本 3 个独立 IndexedDB 数据库
    try {
      if (typeof MKW_Personas !== 'undefined') {
        await MKW_Personas.clearAllBonds?.();
      }
    } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    await Promise.all(dbNames.map((n) => deleteIdbDatabaseSafe(n)));
    _idbConfigHydrated = true;

    if (!cleanApiCfg) {
      try { invalidateConfigCache(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
    }

    // 3. 删库完成后将完整保留 API 配置（含 llmPresets/models）落盘至新建 IDB
    if (_fromRemoteTombstone) {
      // 远端墓碑同步触发：绝不回写 ctx.extensionSettings[EXT_ID]
      if (cleanApiCfg) {
        try {
          saveConfig(cleanApiCfg, { _fromGateway: true, sync: false, _skipHostWrite: true });
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }
    } else {
      const tombstone = {
        wipedAt,
        mode: keepApi ? 'data_only' : 'all',
        deviceId,
      };
      if (cleanApiCfg) {
        try {
          saveConfig(cleanApiCfg, { _fromGateway: true, sync: false, _skipHostWrite: true });
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }

      const stContexts = [];
      try {
        if (typeof SillyTavern !== 'undefined' && typeof SillyTavern?.getContext === 'function') {
          const c1 = SillyTavern.getContext();
          if (c1) stContexts.push(c1);
        }
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      try {
        const c2 = getTopWin()?.SillyTavern?.getContext?.();
        if (c2 && !stContexts.includes(c2)) stContexts.push(c2);
      } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }

      const primaryExtKey = (typeof EXT_ID === 'string' && EXT_ID) ? EXT_ID : 'st-waneng-assistant';
      const legacyExtKeys = primaryExtKey === 'st-waneng-assistant' ? [] : ['st-waneng-assistant'];

      for (const ctx of stContexts) {
        try {
          if (ctx.extensionSettings && typeof ctx.extensionSettings === 'object') {
            for (const lek of legacyExtKeys) {
              if (Object.prototype.hasOwnProperty.call(ctx.extensionSettings, lek)) {
                delete ctx.extensionSettings[lek];
              }
            }
            if (!keepApi) {
              ctx.extensionSettings[primaryExtKey] = {
                _syncSchema: SYNC_SCHEMA_VERSION,
                _deviceId: deviceId,
                _updatedAt: wipedAt,
                _tombstone: tombstone,
                cfg: null,
                cloudState: {},
              };
            } else {
              const apiEnvelope = buildStSettingsEnvelope(cleanApiCfg || deepMergeConfig({}), {
                updatedAt: wipedAt,
                cloudState: {},
              });
              apiEnvelope._tombstone = tombstone;
              apiEnvelope.cloudState = {};
              ctx.extensionSettings[primaryExtKey] = apiEnvelope;
            }
          }
        } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
      }

      const flushed = flushPendingStSettingsSync();
      if (!flushed) {
        for (const ctx of stContexts) {
          try { ctx.saveSettingsDebounced?.(); } catch (err) { storageWarning('wipeAllWorkshopLocalData', err); }
        }
      }
    }
  } finally {
    _suppressCloudPublish = prevSuppress;
  }

  return { ok: true, keepApi: Boolean(keepApi), removedLsKeys, deletedDbs: dbNames };
}

function applyRemoteTombstoneIfNeeded() {
  try {
    const ctx = getSTContext();
    const remote = ctx?.extensionSettings?.[EXT_ID];
    const tomb = remote && typeof remote === 'object' ? remote._tombstone : null;
    if (!tomb || typeof tomb !== 'object') return { applied: false };
    const wipedAt = Number(tomb.wipedAt) || 0;
    const mode = tomb.mode === 'data_only' ? 'data_only' : 'all';
    const remoteDev = typeof tomb.deviceId === 'string' ? tomb.deviceId : '';
    const meta = loadSyncLocalMeta();
    if (wipedAt > meta.lastAppliedTombstoneAt && remoteDev !== getSyncDeviceId()) {
      meta.lastAppliedTombstoneAt = wipedAt;
      saveSyncLocalMeta(meta);
      wipeAllWorkshopLocalData({
        keepApi: mode === 'data_only',
        _fromRemoteTombstone: true,
      }).catch((err) => storageWarning('applyRemoteTombstoneIfNeeded', err));
      return { applied: true, mode, wipedAt };
    }
  } catch (err) { storageWarning('applyRemoteTombstoneIfNeeded', err); }
  return { applied: false };
}

function syncAllCloudStateFromHost() {
  const tombRes = applyRemoteTombstoneIfNeeded();
  if (tombRes.applied) {
    return {
      tombstoneApplied: true,
      mode: tombRes.mode,
      wipedAt: tombRes.wipedAt,
      updated: true,
    };
  }

  const cfgRes = syncConfigFromHost();
  const cfgUpdated = Boolean(cfgRes && cfgRes.updated);
  const updatedSlices = [];

  try {
    const ctx = getSTContext();
    const remoteExt = ctx?.extensionSettings?.[EXT_ID];
    const remoteCloud = remoteExt && typeof remoteExt === 'object' ? remoteExt.cloudState : null;
    const tombWipedAt = (remoteExt && typeof remoteExt === 'object' && remoteExt._tombstone && typeof remoteExt._tombstone === 'object')
      ? clampSyncTimestamp(remoteExt._tombstone.wipedAt)
      : 0;
    if (remoteCloud && typeof remoteCloud === 'object' && !Array.isArray(remoteCloud)) {
      const meta = loadSyncLocalMeta();
      const watermarkTs = Math.max(tombWipedAt, clampSyncTimestamp(meta.lastAppliedTombstoneAt));
      const isSliceAllowed = (sliceObj) => {
        if (!sliceObj || typeof sliceObj !== 'object') return false;
        const ts = clampSyncTimestamp(sliceObj.updatedAt);
        if (watermarkTs > 0 && ts < watermarkTs) return false;
        return true;
      };
      const prevSuppress = _suppressCloudPublish;
      _suppressCloudPublish = true;
      try {
        if (isSliceAllowed(remoteCloud.personaEss)) {
          const ts = clampSyncTimestamp(remoteCloud.personaEss.updatedAt);
          const clampedSlice = { ...remoteCloud.personaEss, updatedAt: ts };
          if (mergeRemotePersonaEssence(clampedSlice)) {
            updatedSlices.push('personaEss');
          }
          if (ts > (meta.cloudTimestamps.personaEss || 0)) {
            meta.cloudTimestamps.personaEss = ts;
            _cloudStateCache.personaEss = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.personaEss.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.bonds)) {
          const ts = clampSyncTimestamp(remoteCloud.bonds.updatedAt);
          const clampedSlice = { ...remoteCloud.bonds, updatedAt: ts };
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.mergeRemoteBonds === 'function') {
            try {
              if (MKW_Personas.mergeRemoteBonds(clampedSlice)) {
                updatedSlices.push('bonds');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.bonds || 0)) {
            meta.cloudTimestamps.bonds = ts;
            _cloudStateCache.bonds = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.bonds.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.ledger)) {
          const ts = clampSyncTimestamp(remoteCloud.ledger.updatedAt);
          const clampedSlice = { ...remoteCloud.ledger, updatedAt: ts };
          if (typeof MKW_BackstageLedger !== 'undefined' && typeof MKW_BackstageLedger.mergeRemoteLedger === 'function') {
            try {
              if (MKW_BackstageLedger.mergeRemoteLedger(clampedSlice)) {
                updatedSlices.push('ledger');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.ledger || 0)) {
            meta.cloudTimestamps.ledger = ts;
            _cloudStateCache.ledger = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.ledger.data) };
          }
        }
        if (isSliceAllowed(remoteCloud.diagSummary)) {
          const ts = clampSyncTimestamp(remoteCloud.diagSummary.updatedAt);
          const clampedSlice = { ...remoteCloud.diagSummary, updatedAt: ts };
          if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.mergeRemoteDiagSummary === 'function') {
            try {
              if (MKW_AutoDiag.mergeRemoteDiagSummary(clampedSlice)) {
                updatedSlices.push('diagSummary');
              }
            } catch {}
          }
          if (ts > (meta.cloudTimestamps.diagSummary || 0)) {
            meta.cloudTimestamps.diagSummary = ts;
            _cloudStateCache.diagSummary = { updatedAt: ts, data: sanitizeSyncValue(remoteCloud.diagSummary.data) };
          }
        }
      } finally {
        _suppressCloudPublish = prevSuppress;
      }
      meta.lastSyncAt = Date.now();
      saveSyncLocalMeta(meta);
    } else {
      const meta = loadSyncLocalMeta();
      meta.lastSyncAt = Date.now();
      saveSyncLocalMeta(meta);
    }
  } catch (err) {
    storageWarning('syncAllCloudStateFromHost', err);
  }

  const anySliceUpdated = updatedSlices.length > 0;
  return {
    tombstoneApplied: false,
    updated: Boolean(cfgUpdated || anySliceUpdated),
    cfg: cfgRes ? cfgRes.cfg : null,
    updatedSlices,
  };
}
