// ===== src/core/storageConfigSync.js =====
// 存储层：配置/同步字段白名单、云端合并、同步信封与配置规范化辅助（重构批次14自 storage.js 拆出）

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
  'cardModTools',
  'normalPrefs',
  'expertCardModules',
  'customStandards',
  'context',
  'knowledge',
  'album',
  'albumSortBy',
  'albumLastRead',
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
  preset: ['activeLlmPresetId', 'applyStPromptRegex', 'jbToolSink', 'jbTrimRolls', 'presetTools', 'cardModTools'],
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
  album: ['album', 'albumSortBy', 'albumLastRead'],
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
  cardModTools: 'preset',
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
      c.presetTools.selected = c.presetTools.selected.slice(0, 12);
    }
    if (c.cardModTools && Array.isArray(c.cardModTools.selected) && c.cardModTools.selected.length > 0 && checkSize() > SYNC_MAX_BYTES) {
      c.cardModTools.selected = c.cardModTools.selected.slice(0, 12);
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
    if (c.cardModTools && typeof c.cardModTools === 'object' && Array.isArray(c.cardModTools.selected)) {
      c.cardModTools.selected = [];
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
      'presetTools', 'cardModTools', 'moduleRouting', 'casualChatRouting',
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
        maxTokens: (() => {
          const n = Number(ep.maxTokens);
          if (!Number.isFinite(n)) return 60000;
          if (n <= 0) return 0;
          return Math.min(60000, Math.round(n));
        })(),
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
    cardModTools: (() => {
      const defCt = DEFAULT_CONFIG.cardModTools;
      const rawCt = s.cardModTools && typeof s.cardModTools === 'object' ? s.cardModTools : {};
      const rawMax = Number(rawCt.maxRounds);
      const maxRounds = Number.isFinite(rawMax) && rawMax >= 0 && rawMax <= 99 ? Math.round(rawMax) : defCt.maxRounds;
      const selected = Array.isArray(rawCt.selected)
        ? Array.from(new Set(rawCt.selected.map(String).filter(Boolean)))
        : [...defCt.selected];
      return {
        enabled: Boolean(rawCt.enabled),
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
