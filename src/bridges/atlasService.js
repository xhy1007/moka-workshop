  // ===== src/atlasService.js =====
/**
 * 同人资料库联动服务（适配 20万~50万+ 超大《同人图鉴》库 · 零内存拷贝 + LRU 缓存 + 分片让出主线程）
 * 1) 选角前：用勾选世界书里的角色名精确查本尊（豁免判重），仅对用户手动指定的作品/关键词做前置过滤召回
 * 2) 选角后：提供 verifyCtagInAtlas(ctag) 对 AI 输出的英文 danbooru_character_tag 做毫秒级真实性反查与纠偏建议
 * 3) 本地外挂库：面向几千~数万条私人精选词库，支持多词加权打分排序
 */

let cachedLocalKb = null;
let _kbIdleEvictTimer = null;
const KB_IDLE_EVICT_MS = 180000;
const liveQueryLru = new Map();

function cancelIdleUnloadLocalKb() {
  if (_kbIdleEvictTimer !== null) {
    try { clearTimeout(_kbIdleEvictTimer); } catch {}
    _kbIdleEvictTimer = null;
  }
}

function scheduleIdleUnloadLocalKb(delayMs = KB_IDLE_EVICT_MS) {
  cancelIdleUnloadLocalKb();
  if (!cachedLocalKb) return;
  _kbIdleEvictTimer = setTimeout(() => {
    _kbIdleEvictTimer = null;
    try {
      const topDoc = (typeof getTopWin === 'function' ? getTopWin() : window)?.document;
      const bd = topDoc?.getElementById?.(typeof BACKDROP_ID !== 'undefined' ? BACKDROP_ID : 'trtp_wn_backdrop');
      if (bd && bd.classList.contains('open')) return;
      if ((typeof taopiAbortCtrl !== 'undefined' && taopiAbortCtrl) || (typeof currentAbortCtrl !== 'undefined' && currentAbortCtrl)) {
        scheduleIdleUnloadLocalKb(60000);
        return;
      }
      cachedLocalKb = null;
      cachedKbLexicon = null;
      cachedKbLexiconRef = null;
    } catch {}
  }, Math.max(10, Number(delayMs) || KB_IDLE_EVICT_MS));
}
const MAX_LRU_SIZE = 200;
const KB_SCHEMA_VERSION = 3;
const VIBE_MATURE_F = 1 << 0;
const VIBE_PETITE   = 1 << 1;
const VIBE_MATURE_M = 1 << 2;
const VIBE_GLASSES  = 1 << 3;
const VIBE_FRECKLES = 1 << 4;
const VIBE_MUSCULAR = 1 << 5;

function extractAtlasVibe(content) {
  const s = String(content || '');
  if (!s) return 0;
  let v = 0;
  if (/\b(?:mature_female|milf|tall)\b|熟女|御姐|美妇|少妇|三十多岁|近四十|四十多岁|夫人|阿姨|成熟美/.test(s)) v |= VIBE_MATURE_F;
  if (/\b(?:petite|loli|flat_chest)\b|萝莉|幼女|娇小|玲珑|小只|高中少女|少女/.test(s)) v |= VIBE_PETITE;
  if (/\b(?:beard|mustache|facial_hair|old_man|mature_male|stubble)\b|中年|大叔|老兵|胡茬|四十多岁|中老年/.test(s)) v |= VIBE_MATURE_M;
  if (/\b(?:glasses|bespectacled)\b|眼镜|黑框眼镜|圆框眼镜/.test(s)) v |= VIBE_GLASSES;
  if (/\bfreckles\b|雀斑/.test(s)) v |= VIBE_FRECKLES;
  if (/\b(?:muscular|athletic_build)\b|肌肉|魁梧|壮汉|健硕|健美/.test(s)) v |= VIBE_MUSCULAR;
  return v;
}
const NON_HUMAN_TAG_RE = /\b(cat_ears|fox_ears|wolf_ears|rabbit_ears|bunny_ears|dog_ears|animal_ears|horse_ears|kemonomimi|pointy_ears|elf|horns|demon_horns|dragon_horns|oni_horns|halo|angel_wings|demon_wings|tail|cat_tail|fox_tail|black_helmet|helmet|compound_eyes|mecha|tokusatsu)\b|兽耳|猫耳|狐耳|兔耳|精灵耳|恶魔角|龙角|光环|头盔|机甲/i;

// ===== 内置特征位掩码引擎（不依赖《同人图鉴》脚本，离线/云端/本地库通用） =====
const TRAIT_GENDER_FEMALE = 1 << 0;
const TRAIT_GENDER_MALE   = 1 << 1;
const TRAIT_GENDER_MASK   = TRAIT_GENDER_FEMALE | TRAIT_GENDER_MALE;

const HAIR_COLOR_BIT_MAP = {
  black_hair: 1 << 2,
  brown_hair: 1 << 3, light_brown_hair: 1 << 3, dark_brown_hair: 1 << 3, chestnut_hair: 1 << 3,
  blonde_hair: 1 << 4,
  white_hair: 1 << 5, silver_hair: 1 << 5, grey_hair: 1 << 5,
  blue_hair: 1 << 6, light_blue_hair: 1 << 6, dark_blue_hair: 1 << 6, aqua_hair: 1 << 6, cyan_hair: 1 << 6, teal_hair: 1 << 6,
  pink_hair: 1 << 7,
  red_hair: 1 << 8,
  purple_hair: 1 << 9, lavender_hair: 1 << 9,
  green_hair: 1 << 10, light_green_hair: 1 << 10, dark_green_hair: 1 << 10,
  orange_hair: 1 << 11,
  multicolored_hair: 1 << 12, 'two-tone_hair': 1 << 12, gradient_hair: 1 << 12, streaked_hair: 1 << 12,
};
const TRAIT_HAIR_COLOR_MASK = (1 << 13) - (1 << 2);

const EYE_COLOR_BIT_MAP = {
  blue_eyes: 1 << 14, aqua_eyes: 1 << 14, light_blue_eyes: 1 << 14,
  brown_eyes: 1 << 15,
  red_eyes: 1 << 16,
  green_eyes: 1 << 17,
  purple_eyes: 1 << 18, violet_eyes: 1 << 18,
  yellow_eyes: 1 << 19, amber_eyes: 1 << 19, golden_eyes: 1 << 19,
  black_eyes: 1 << 20,
  pink_eyes: 1 << 21,
  grey_eyes: 1 << 22, white_eyes: 1 << 22, silver_eyes: 1 << 22,
  orange_eyes: 1 << 23,
  heterochromia: 1 << 24,
};
const TRAIT_EYE_COLOR_MASK = ((1 << 25) - (1 << 14));

const TRAIT_HAIR_SHORT  = 1 << 25;
const TRAIT_HAIR_MEDIUM = 1 << 26;
const TRAIT_HAIR_LONG   = 1 << 27;
const TRAIT_HAIR_LEN_MASK = TRAIT_HAIR_SHORT | TRAIT_HAIR_MEDIUM | TRAIT_HAIR_LONG;

const TRAIT_KEMONOMIMI  = 1 << 28; // 兽耳/兽尾
const TRAIT_FANTASY_NH  = 1 << 29; // 角/尖耳/翅膀/光环
const TRAIT_MECHA_MASK  = 1 << 30; // 头盔/覆面/机甲/特摄
const TRAIT_SPECIAL_MASK = TRAIT_KEMONOMIMI | TRAIT_FANTASY_NH | TRAIT_MECHA_MASK;

const CN_HAIR_COLOR_RULES = [
  [/黑发|乌发|墨发|黑长直|黑短发|黑色.{0,3}发/i, 1 << 2],
  [/棕发|褐发|栗发|茶发|棕色.{0,3}发|咖啡.{0,2}发/i, 1 << 3],
  [/金发|黄发|淡金发|金色.{0,3}发/i, 1 << 4],
  [/白发|白毛|银发|灰发|雪白.{0,3}发|银白.{0,3}发/i, 1 << 5],
  [/蓝发|青发|水色发|湖蓝发|深蓝发|冰蓝发|蓝色.{0,3}发/i, 1 << 6],
  [/粉发|桃发|樱发|粉色.{0,3}发/i, 1 << 7],
  [/红发|赤发|绯发|酒红发|红色.{0,3}发/i, 1 << 8],
  [/紫发|堇发|紫色.{0,3}发/i, 1 << 9],
  [/绿发|翠发|碧发|绿色.{0,3}发/i, 1 << 10],
  [/橙发|橘发|姜黄发|橙色.{0,3}发/i, 1 << 11],
  [/挑染|渐变发|双色发|杂色发/i, 1 << 12],
];

const CN_EYE_COLOR_RULES = [
  [/蓝瞳|蓝眼|碧蓝.{0,2}(?:瞳|眼)|水蓝.{0,2}(?:瞳|眼)|蔚蓝.{0,2}(?:瞳|眼)/i, 1 << 14],
  [/棕瞳|褐瞳|茶瞳|茶色.{0,2}(?:瞳|眼)|棕色.{0,2}(?:瞳|眼)|褐色.{0,2}(?:瞳|眼)/i, 1 << 15],
  [/红瞳|红眼|赤瞳|绯瞳|血瞳|红色.{0,2}(?:瞳|眼)/i, 1 << 16],
  [/绿瞳|绿眼|翠瞳|碧瞳|绿色.{0,2}(?:瞳|眼)/i, 1 << 17],
  [/紫瞳|紫眼|堇瞳|紫色.{0,2}(?:瞳|眼)/i, 1 << 18],
  [/金瞳|黄瞳|琥珀瞳|金色.{0,2}(?:瞳|眼)|琥珀色.{0,2}(?:瞳|眼)/i, 1 << 19],
  [/黑瞳|黑眼|墨瞳|乌黑.{0,2}(?:瞳|眼)|黑色.{0,2}(?:瞳|眼)/i, 1 << 20],
  [/粉瞳|粉眼|樱瞳|粉色.{0,2}(?:瞳|眼)/i, 1 << 21],
  [/灰瞳|银瞳|白瞳|灰色.{0,2}(?:瞳|眼)|银色.{0,2}(?:瞳|眼)/i, 1 << 22],
  [/橙瞳|橘瞳|橙色.{0,2}(?:瞳|眼)/i, 1 << 23],
  [/异色瞳|鸳鸯眼|双色瞳/i, 1 << 24],
];

function extractAtlasTraits(content) {
  const s = String(content || '');
  if (!s) return 0;
  let mask = 0;

  // 1. 性别
  const gm = s.match(/角色性别[：:]\s*([^\s。，\n]+)/);
  if (gm) {
    const g = gm[1];
    if (g.includes('女')) mask |= TRAIT_GENDER_FEMALE;
    if (g.includes('男')) mask |= TRAIT_GENDER_MALE;
  } else {
    if (/\b1girl\b|(?:性别|生理性别)[：:\s]*女|少女|御姐|萝莉|女性/.test(s)) mask |= TRAIT_GENDER_FEMALE;
    if (/\b1boy\b|(?:性别|生理性别)[：:\s]*男|少年|青年|大叔|男性/.test(s)) mask |= TRAIT_GENDER_MALE;
  }

  // 2. 提取外貌 tag 与身材 tag（避开服装 tag 中的假猫耳发箍等干扰）
  const appMatch = s.match(/角色的外貌tag是([^\n。]+)/);
  const bodyMatch = s.match(/角色的身材tag是([^\n。]+)/);
  const tagScope = appMatch || bodyMatch
    ? `${appMatch ? appMatch[1] : ''} ${bodyMatch ? bodyMatch[1] : ''}`
    : s;
  const lowerTags = tagScope.toLowerCase();

  // 英文发色 / 瞳色 / 发长 / 特殊特征
  const tokens = lowerTags.split(/[\s,，]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (HAIR_COLOR_BIT_MAP[t]) mask |= HAIR_COLOR_BIT_MAP[t];
    if (EYE_COLOR_BIT_MAP[t]) mask |= EYE_COLOR_BIT_MAP[t];
    if (t === 'short_hair' || t === 'very_short_hair' || t === 'pixie_cut' || t === 'bob_cut') mask |= TRAIT_HAIR_SHORT;
    else if (t === 'medium_hair' || t === 'shoulder_length') mask |= TRAIT_HAIR_MEDIUM;
    else if (t === 'long_hair' || t === 'very_long_hair' || t === 'absurdly_long_hair') mask |= TRAIT_HAIR_LONG;

    if (/^(?:cat|fox|wolf|rabbit|bunny|dog|horse|animal)_ears$|^kemonomimi$|^(?:cat|fox|wolf|dog|animal|dragon)_tail$|^tail$/.test(t)) {
      mask |= TRAIT_KEMONOMIMI;
    }
    if (/^(?:horns|demon_horns|dragon_horns|oni_horns|eastern_dragon_horns|wings|angel_wings|demon_wings|halo|pointy_ears|elf)$/.test(t)) {
      mask |= TRAIT_FANTASY_NH;
    }
    if (/^(?:helmet|black_helmet|compound_eyes|glowing_yellow_compound_eyes|mecha|tokusatsu|full_armor|mask)$/.test(t)) {
      mask |= TRAIT_MECHA_MASK;
    }
  }

  // 3. 中文描述兜底（支持原创角色卡或中文世界书）
  for (const [re, bit] of CN_HAIR_COLOR_RULES) {
    if (re.test(s)) mask |= bit;
  }
  for (const [re, bit] of CN_EYE_COLOR_RULES) {
    if (re.test(s)) mask |= bit;
  }
  if (/短发|齐耳|寸头|超短发|碎发/.test(s)) mask |= TRAIT_HAIR_SHORT;
  if (/中长发|齐肩|锁骨发/.test(s)) mask |= TRAIT_HAIR_MEDIUM;
  if (/长发|及腰|黑长直|长直发|披肩发|长卷发|双马尾|单马尾|麻花辫/.test(s)) mask |= TRAIT_HAIR_LONG;
  if (/兽耳|猫耳|狐耳|兔耳|犬耳|狼耳|虎耳|兽尾|猫尾|狐尾|尾巴|兽耳娘/.test(s)) mask |= TRAIT_KEMONOMIMI;
  if (/龙角|恶魔角|羊角|牛角|精灵耳|尖耳|翅膀|羽翼|光环|天使|恶魔|魔族|亚人|化形/.test(s)) mask |= TRAIT_FANTASY_NH;
  if (/头盔|机甲|覆面|特摄|面具/.test(s)) mask |= TRAIT_MECHA_MASK;

  return mask;
}

const SKIN_VARIANT_KW_SRC = '(?:服装|演出服|演唱会|泳装|泳衣|比基尼|礼服|晚礼服|皮肤|换装|常服|便服|校服|制服|水手服|女仆|兔女郎|旗袍|和服|浴衣|花嫁|婚纱|睡衣|巫女|修女|偶像|圣诞|万圣|新春|春节|新年|夏日|夏装|冬装|舞会|盛装|限定|异格|形态|版本|ver\\.?|alter|swimsuit|bikini|dress|costume|skin|maid|bunny|bride|kimono|yukata)';
const SKIN_DOT_SUFFIX_RE = new RegExp(`·\\s*(?:.*${SKIN_VARIANT_KW_SRC})`, 'i');
const SKIN_DOT_PREFIX_RE = new RegExp(`(?:${SKIN_VARIANT_KW_SRC})[^·]*\\s*·`, 'i');

function isSkinVariantItem(name, content = '', sec = []) {
  const n = String(name || '');
  if (/[（(][^）)]+[）)]/.test(n) || SKIN_DOT_SUFFIX_RE.test(n) || SKIN_DOT_PREFIX_RE.test(n)) return true;
  if (/alternate_costume/i.test(String(content || ''))) return true;
  if (Array.isArray(sec) && sec.some((x) => /服装|演出服|演唱会|泳装|礼服|皮肤|换装/.test(String(x || '')))) return true;
  return false;
}

function formatTraitsSummary(mask) {
  if (!mask) return '未标明特征';
  const parts = [];
  if ((mask & TRAIT_GENDER_MASK) === TRAIT_GENDER_FEMALE) parts.push('女');
  else if ((mask & TRAIT_GENDER_MASK) === TRAIT_GENDER_MALE) parts.push('男');

  const hairNames = [
    [1 << 2, '黑发'], [1 << 3, '棕发'], [1 << 4, '金发'], [1 << 5, '白/银发'],
    [1 << 6, '蓝发'], [1 << 7, '粉发'], [1 << 8, '红发'], [1 << 9, '紫发'],
    [1 << 10, '绿发'], [1 << 11, '橙发'],
  ].filter(([b]) => mask & b).map(([, n]) => n);
  if (hairNames.length > 0) parts.push(hairNames.join('/'));

  const eyeNames = [
    [1 << 14, '蓝瞳'], [1 << 15, '棕瞳'], [1 << 16, '红瞳'], [1 << 17, '绿瞳'],
    [1 << 18, '紫瞳'], [1 << 19, '金/黄瞳'], [1 << 20, '黑瞳'], [1 << 21, '粉瞳'],
    [1 << 22, '灰/银瞳'], [1 << 23, '橙瞳'], [1 << 24, '异色瞳'],
  ].filter(([b]) => mask & b).map(([, n]) => n);
  if (eyeNames.length > 0) parts.push(eyeNames.join('/'));

  if (mask & TRAIT_HAIR_SHORT) parts.push('短发');
  else if (mask & TRAIT_HAIR_MEDIUM) parts.push('中长发');
  else if (mask & TRAIT_HAIR_LONG) parts.push('长发');

  if (mask & TRAIT_KEMONOMIMI) parts.push('兽耳/尾');
  if (mask & TRAIT_FANTASY_NH) parts.push('角/尖耳/翅');
  if (mask & TRAIT_MECHA_MASK) parts.push('头盔/机甲');
  return parts.join('·') || '人类';
}

function checkTraitConflicts(srcMask, candMask, opts = {}) {
  const conflicts = [];
  if (!candMask) return conflicts;

  const srcG = srcMask & TRAIT_GENDER_MASK;
  const candG = candMask & TRAIT_GENDER_MASK;
  if (srcG && candG && !(srcG & candG)) {
    conflicts.push('性别不符');
  }

  const srcH = srcMask & (TRAIT_HAIR_COLOR_MASK & ~(1 << 12));
  const candH = candMask & (TRAIT_HAIR_COLOR_MASK & ~(1 << 12));
  if (srcH && candH && !(srcH & candH)) {
    conflicts.push('发色不符');
  }

  const srcE = srcMask & (TRAIT_EYE_COLOR_MASK & ~(1 << 24));
  const candE = candMask & (TRAIT_EYE_COLOR_MASK & ~(1 << 24));
  if (srcE && candE && !(srcE & candE)) {
    conflicts.push('瞳色不符');
  }

  const srcLen = srcMask & TRAIT_HAIR_LEN_MASK;
  const candLen = candMask & TRAIT_HAIR_LEN_MASK;
  if (srcLen && candLen && !(srcLen & candLen)) {
    // 仅当短发 vs 长发这种明显冲突才拦截，中长发容错
    const hardLenConflict = ((srcLen === TRAIT_HAIR_SHORT) && (candLen === TRAIT_HAIR_LONG))
      || ((srcLen === TRAIT_HAIR_LONG) && (candLen === TRAIT_HAIR_SHORT));
    if (hardLenConflict) conflicts.push('发长不符');
  }

  if (opts.enforcePureHuman !== false) {
    const srcSpecial = srcMask & TRAIT_SPECIAL_MASK;
    const candSpecial = candMask & TRAIT_SPECIAL_MASK;
    if (!srcSpecial && candSpecial) {
      if (candSpecial & TRAIT_KEMONOMIMI) conflicts.push('含兽耳/兽尾');
      if (candSpecial & TRAIT_FANTASY_NH) conflicts.push('含龙角/尖耳/翅膀');
      if (candSpecial & TRAIT_MECHA_MASK) conflicts.push('含头盔/机甲');
    }
  }
  return conflicts;
}

function yieldFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function lruGet(key) {
  if (!liveQueryLru.has(key)) return null;
  const val = liveQueryLru.get(key);
  liveQueryLru.delete(key);
  liveQueryLru.set(key, val);
  return val;
}

function lruSet(key, val) {
  if (liveQueryLru.has(key)) liveQueryLru.delete(key);
  liveQueryLru.set(key, val);
  if (liveQueryLru.size > MAX_LRU_SIZE) {
    const firstKey = liveQueryLru.keys().next().value;
    liveQueryLru.delete(firstKey);
  }
}

function getLiveAtlasStatus() {
  const topWin = getTopWin();
  const api = topWin.FanworkAtlasAPI;
  if (!api) return { available: false, stats: null };
  try {
    const stats = typeof api.getStats === 'function' ? api.getStats() : null;
    return { available: true, version: api.version || stats?.version || '', stats };
  } catch {
    return { available: true, version: api.version || '', stats: null };
  }
}

async function queryLiveAtlas(query, limit = 25) {
  const topWin = getTopWin();
  const api = topWin.FanworkAtlasAPI;
  if (!api || typeof api.searchChars !== 'function') return [];
  const q = String(query || '').trim();
  if (!q) return [];
  const cacheKey = `${q.toLowerCase()}::${limit}`;
  const hit = lruGet(cacheKey);
  if (hit) return hit;

  try {
    const rows = api.searchChars(q, limit) || [];
    const mapped = rows.map((r) => {
      const cid = String(r.cid || '');
      const ctag = cid.includes('::') ? cid.split('::')[0] : String(r.ctag || '');
      return {
        source: '同人图鉴(在线)',
        name: String(r.name || ''),
        ctag: ctag.trim().toLowerCase(),
        wtag: String(r.wtag || ''),
        keys: Array.isArray(r.keys) ? r.keys.map(String) : [],
        cid,
      };
    });
    lruSet(cacheKey, mapped);
    return mapped;
  } catch {
    return [];
  }
}

async function getLiveAtlasCharDetail(cidOrIdx) {
  const topWin = getTopWin();
  const api = topWin.FanworkAtlasAPI;
  if (!api || typeof api.getCharDetail !== 'function') return null;
  try {
    return await api.getCharDetail(cidOrIdx);
  } catch {
    return null;
  }
}

async function verifyCtagInAtlas(rawCtag) {
  const ctag = String(rawCtag || '').trim().toLowerCase();
  if (!ctag) return { checked: false, verified: false, suggestions: [] };

  const live = getLiveAtlasStatus();
  const kb = await getLocalKbSummary();
  if (!live.available && !kb.loaded) {
    return { checked: false, verified: false, suggestions: [] };
  }

  const baseName = ctag.replace(/_\([^)]*\)$/, '').trim();
  const pool = [];

  if (live.available) {
    const exactHits = await queryLiveAtlas(ctag, 5);
    pool.push(...exactHits);
    if (!exactHits.some((x) => x.ctag === ctag) && baseName && baseName !== ctag) {
      const baseHits = await queryLiveAtlas(baseName, 5);
      pool.push(...baseHits);
    }
  }
  if (kb.loaded) {
    const localHits = await searchLocalKb(ctag, 5);
    pool.push(...localHits);
    if (!localHits.some((x) => x.ctag === ctag) && baseName && baseName !== ctag) {
      const localBase = await searchLocalKb(baseName, 5);
      pool.push(...localBase);
    }
  }

  const exact = pool.find((x) => x.ctag === ctag);
  if (exact) {
    return { checked: true, verified: true, exactMatch: exact, suggestions: [] };
  }

  const seen = new Set();
  const suggestions = [];
  for (const item of pool) {
    if (!item.ctag || seen.has(item.ctag)) continue;
    seen.add(item.ctag);
    suggestions.push(item.name ? `${item.ctag}(${item.name})` : item.ctag);
    if (suggestions.length >= 2) break;
  }
  return { checked: true, verified: false, suggestions };
}

async function getLocalKbSummary(opts = {}) {
  const hydrate = Boolean(opts && opts.hydrate);
  // 性能优化：仅展示状态栏时绝不反序列化几十 MB 完整离线图鉴库，优先 0.1ms 读取 300B 轻量元数据快照
  if (!hydrate && !cachedLocalKb && typeof loadExternalKbMetaFast === 'function') {
    const fastMeta = loadExternalKbMetaFast();
    if (fastMeta && fastMeta.loaded && Number(fastMeta.count || 0) > 0) {
      return {
        loaded: true,
        isCloud: Boolean(fastMeta.isCloud),
        hasTraits: Number(fastMeta.schemaVersion || 0) >= KB_SCHEMA_VERSION || Boolean(fastMeta.hasTraits),
        version: String(fastMeta.version || ''),
        count: Number(fastMeta.count || 0),
        name: String(fastMeta.name || '外挂知识库'),
        updatedAt: String(fastMeta.updatedAt || ''),
      };
    }
  }
  // 性能优化：若 localStorage 尚无轻量 meta，切页时绝不反序列化几十 MB 主库，改用 <1ms 的 IDB count 探测存在性
  if (!hydrate && !cachedLocalKb && typeof hasExternalKbFast === 'function') {
    const exists = await hasExternalKbFast().catch(() => false);
    if (exists) {
      return {
        loaded: true,
        lazy: true,
        isCloud: true,
        hasTraits: true,
        version: '',
        count: 0,
        name: '离线图鉴缓存',
        updatedAt: '',
      };
    }
    return { loaded: false, isCloud: false, version: '', count: 0, name: '', updatedAt: '' };
  }
  if (!cachedLocalKb) {
    cachedLocalKb = await loadExternalKB();
  }
  if (!cachedLocalKb || !Array.isArray(cachedLocalKb.items)) {
    return { loaded: false, isCloud: false, version: '', count: 0, name: '', updatedAt: '' };
  }
  const isCloud = Boolean(cachedLocalKb.manifestUrl) || /云端库/.test(String(cachedLocalKb.name || ''));
  const items = cachedLocalKb.items;
  let hasTraits = Number(cachedLocalKb.schemaVersion || 0) >= KB_SCHEMA_VERSION;
  if (!hasTraits && items.length > 0) {
    hasTraits = items.slice(0, 20).some((it) => typeof it?.traits === 'number');
  }
  return {
    loaded: true,
    isCloud,
    hasTraits,
    version: String(cachedLocalKb.version || ''),
    count: items.length,
    name: cachedLocalKb.name || '外挂知识库',
    updatedAt: cachedLocalKb.updatedAt || '',
  };
}


const WORK_ALIAS_MAP = [
  ['崩坏：星穹铁道', ['崩铁', '星铁', '星穹铁道', 'honkai star rail', 'hsr']],
  ['明日方舟', ['明日方舟', '方舟', 'arknights']],
  ['碧蓝档案', ['碧蓝档案', '蔚蓝档案', 'blue archive', 'ba']],
  ['原神', ['原神', 'genshin']],
  ['绝区零', ['绝区零', 'zzz', 'zenless']],
  ['鸣潮', ['鸣潮', 'wuthering waves']],
  ['Fate', ['fgo', '命运冠位指定', 'fate', '型月']],
  ['少女前线', ['少女前线', '少前', '少前2', 'girls frontline']],
  ['碧蓝航线', ['碧蓝航线', '舰b', 'azur lane']],
  ['东方Project', ['东方project', '东方', 'touhou']],
  ['赛马娘', ['赛马娘', '马娘', 'umamusume']],
  ['崩坏3', ['崩坏3', '崩坏三', '崩三', '崩3']],
  ['尘白禁区', ['尘白禁区', '尘白']],
  ['重返未来：1999', ['重返未来', '1999']],
  ['无期迷途', ['无期迷途', '无期']],
  ['胜利女神', ['妮姬', 'nikke', '胜利女神']],
  ['鬼灭之刃', ['鬼灭之刃', '鬼灭']],
  ['咒术回战', ['咒术回战', '咒回', '咒术']],
  ['火影忍者', ['火影忍者', '火影']],
  ['海贼王', ['海贼王', '航海王']],
  ['链锯人', ['链锯人', '电锯人']],
  ['英雄联盟', ['英雄联盟', 'lol']],
  ['王者荣耀', ['王者荣耀', '王者']],
  ['恋与深空', ['恋与深空']],
  ['光与夜之恋', ['光与夜之恋', '光夜']],
  ['代号鸢', ['代号鸢']],
  ['未定事件簿', ['未定事件簿', '未定']],
];

let cachedKbLexicon = null;
let cachedKbLexiconRef = null;

function getLocalKbLexicon() {
  if (!cachedLocalKb || !Array.isArray(cachedLocalKb.items)) return { works: [], names: [] };
  if (cachedKbLexicon && cachedKbLexiconRef === cachedLocalKb) return cachedKbLexicon;
  const workSet = new Set();
  const nameSet = new Set();
  for (const it of cachedLocalKb.items) {
    const w = String(it?.wtag || '').trim();
    if (w.length >= 2) workSet.add(w);
    const n = String(it?.name || '').trim();
    if (n.length >= 2 && n.length <= 16 && !/^\d+$/.test(n)) nameSet.add(n);
  }
  const works = Array.from(workSet).sort((a, b) => b.length - a.length);
  const names = Array.from(nameSet).sort((a, b) => b.length - a.length);
  cachedKbLexicon = { works, names };
  cachedKbLexiconRef = cachedLocalKb;
  return cachedKbLexicon;
}

function extractNaturalAtlasIntent(rawText) {
  const s = String(rawText || '').trim();
  const lower = s.toLowerCase();
  const works = [];
  const workSet = new Set();
  const names = [];
  const nameSet = new Set();
  const fallbackTerms = [];
  if (!s) return { works, names, fallbackTerms };

  const addWork = (w) => {
    const clean = String(w || '').trim();
    if (!clean) return;
    const k = clean.toLowerCase();
    if (!workSet.has(k)) { workSet.add(k); works.push(clean); }
  };
  const addName = (n) => {
    const clean = String(n || '').trim();
    if (!clean) return;
    const k = clean.toLowerCase();
    if (!nameSet.has(k)) { nameSet.add(k); names.push(clean); }
  };

  // 1) 提取书名号内作品名（如有）
  for (const m of s.matchAll(/《([^》]{2,24})》/g)) {
    addWork(m[1]);
  }

  // 2) 反扫高频二次元作品简称映射（零标点整句直接命中）
  for (const [canonical, aliases] of WORK_ALIAS_MAP) {
    for (const al of aliases) {
      if (al.length <= 2 && /^[a-z]+$/i.test(al)) {
        if (new RegExp(`(^|[^a-z])${al}([^a-z]|$)`, 'i').test(lower)) { addWork(canonical); break; }
      } else if (lower.includes(al.toLowerCase())) {
        addWork(canonical);
        break;
      }
    }
  }

  // 3) 用本地图鉴词表反扫整句话里的作品名与精确角色名
  const lex = getLocalKbLexicon();
  for (const w of lex.works) {
    if (works.length >= 4) break;
    if (lower.includes(w.toLowerCase())) addWork(w);
  }
  for (const n of lex.names) {
    if (names.length >= 4) break;
    if (n.length >= 2 && lower.includes(n.toLowerCase())) addName(n);
  }

  // 4) 无本地库或未命中时的中文自然连接词切分兜底
  const rawParts = s
    .replace(/[《》「」『』（）()【】\[\]""''?!？！。]/g, ' ')
    .split(/(?:[\s,，、；;]+|帮我|给我|顺便|换成|换个|套个|套一个|套成|匹配一个|匹配|改成|来自|里的|里面的|中的|的角色|皮肤|套皮|一个|一只|一位|的)/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && x.length <= 16 && !/^(?:给|把|把女主|女主|男主|角色|人设|主角|user|他们|她们|这个|那个)$/i.test(x));
  for (const pt of rawParts) {
    if (!fallbackTerms.includes(pt)) fallbackTerms.push(pt);
    if (fallbackTerms.length >= 6) break;
  }

  return { works, names, fallbackTerms };
}

async function removeLocalKb() {
  cachedLocalKb = null;
  cachedKbLexicon = null;
  cachedKbLexiconRef = null;
  await clearExternalKB();
}

function extractCtagFromText(text) {
  const s = String(text || '');
  const m1 = s.match(/角色的\s*tag\s*(?:是|为|[:：])\s*([a-z0-9_:\-/!&.'()]+)/i);
  if (m1 && m1[1]) return m1[1].trim().toLowerCase();
  const m2 = s.match(/\(([a-z0-9_:\-/!&.'()]+)\)/i);
  if (m2 && m2[1] && m2[1].includes('_')) return m2[1].trim().toLowerCase();
  return '';
}

function extractWtagFromText(text) {
  const s = String(text || '');
  const m = s.match(/作品名是([^。\n，,]+)/);
  return m && m[1] ? m[1].trim() : '';
}

async function importExternalKbFile(file) {
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  let jsonText = '';
  if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前环境不支持自动解压 .gz，请先解压为 .json 后再导入');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([u8]).stream().pipeThrough(ds);
    jsonText = await new Response(stream).text();
  } else {
    jsonText = new TextDecoder('utf-8').decode(u8);
  }
  const parsed = JSON.parse(jsonText);
  const items = [];

  if (parsed && Array.isArray(parsed.records)) {
    for (const r of parsed.records) {
      if (!Array.isArray(r) || !r[0]) continue;
      const name = String(r[0]).trim();
      const keys = Array.isArray(r[1]) ? r[1].map(String) : [];
      const sec = Array.isArray(r[2]) ? r[2].map(String) : [];
      const content = String(r[3] || '');
      const ctag = (typeof r[6] === 'string' && r[6]) ? r[6].toLowerCase() : extractCtagFromText(content);
      const wtag = (typeof r[7] === 'string' && r[7]) ? r[7] : extractWtagFromText(content);
      const traits = extractAtlasTraits(content);
      const vibe = extractAtlasVibe(content);
      const isSkin = isSkinVariantItem(name, content, sec) ? 1 : 0;
      items.push({
        name,
        ctag,
        wtag,
        keys: keys.slice(0, 6),
        traits,
        vibe,
        isSkin,
        posts: 0,
        search: `${name} ${ctag} ${wtag} ${sec.slice(0, 3).join(' ')} ${keys.slice(0, 6).join(' ')}`.toLowerCase(),
      });
    }
  } else if (parsed && parsed.entries && typeof parsed.entries === 'object') {
    const list = Array.isArray(parsed.entries) ? parsed.entries : Object.values(parsed.entries);
    for (const e of list) {
      if (!e || e.disable) continue;
      const name = String(e.comment || e.name || '').trim();
      const keys = Array.isArray(e.key) ? e.key.map(String) : [];
      const content = String(e.content || '');
      const ctag = String(e.ctag || e.tag || '').trim().toLowerCase()
        || extractCtagFromText(content)
        || extractCtagFromText(name);
      const wtag = String(e.wtag || e.work || '').trim() || extractWtagFromText(content);
      if (!name && keys.length === 0 && !ctag) continue;
      const traits = (typeof e.traits === 'number' && Number.isFinite(e.traits) && e.traits !== 0)
        ? e.traits
        : extractAtlasTraits(content);
      const vibe = (typeof e.vibe === 'number' && Number.isFinite(e.vibe) && e.vibe !== 0)
        ? e.vibe
        : extractAtlasVibe(content);
      const isSkin = (e.isSkin === 0 || e.isSkin === 1 || typeof e.isSkin === 'boolean')
        ? (e.isSkin ? 1 : 0)
        : (isSkinVariantItem(name, content, []) ? 1 : 0);
      items.push({
        name: name || keys[0] || ctag,
        ctag,
        wtag,
        keys: keys.slice(0, 6),
        traits,
        vibe,
        isSkin,
        posts: 0,
        search: `${name} ${ctag} ${wtag} ${keys.slice(0, 6).join(' ')}`.toLowerCase(),
      });
    }
  } else if (Array.isArray(parsed)) {
    for (const e of parsed) {
      if (!e || typeof e !== 'object') continue;
      const name = String(e.name || e.cname || '').trim();
      const ctag = String(e.ctag || e.tag || '').trim().toLowerCase();
      const wtag = String(e.wtag || e.work || '').trim();
      const keys = Array.isArray(e.keys) ? e.keys.map(String) : [];
      const content = String(e.content || '');
      if (!name && !ctag) continue;
      const traits = (typeof e.traits === 'number' && Number.isFinite(e.traits) && e.traits !== 0)
        ? e.traits
        : extractAtlasTraits(content);
      const vibe = (typeof e.vibe === 'number' && Number.isFinite(e.vibe) && e.vibe !== 0)
        ? e.vibe
        : extractAtlasVibe(content);
      const isSkin = (e.isSkin === 0 || e.isSkin === 1 || typeof e.isSkin === 'boolean')
        ? (e.isSkin ? 1 : 0)
        : (isSkinVariantItem(name, content, []) ? 1 : 0);
      items.push({
        name: name || ctag,
        ctag,
        wtag,
        keys: keys.slice(0, 6),
        traits,
        vibe,
        isSkin,
        posts: Number.isFinite(Number(e.posts)) ? Number(e.posts) : 0,
        search: `${name} ${ctag} ${wtag} ${keys.slice(0, 6).join(' ')}`.toLowerCase(),
      });
    }
  } else {
    throw new Error('未识别的知识库格式（支持同人图鉴数据包、酒馆世界书 JSON 或自定义角色数组 JSON）');
  }

  if (items.length === 0) {
    throw new Error('文件中未解析到有效角色记录');
  }

  const kbObj = {
    name: file.name,
    schemaVersion: KB_SCHEMA_VERSION,
    updatedAt: new Date().toISOString().slice(0, 10),
    items,
  };
  await saveExternalKB(kbObj);
  cachedLocalKb = kbObj;
  return { count: items.length, name: file.name, isLarge: items.length >= 100000 };
}

async function searchLocalKb(query, limit = 25) {
  if (!cachedLocalKb) cachedLocalKb = await loadExternalKB();
  if (!cachedLocalKb || !Array.isArray(cachedLocalKb.items)) return [];
  const rawQ = String(query || '').trim().toLowerCase();
  const tokens = rawQ.split(/[\s,，、/]+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const exactMatches = [];
  const partialMatches = [];
  const maxPartial = Math.max(limit * 6, 120);
  let minPartialScore = Infinity;
  let minPartialIdx = -1;
  const items = cachedLocalKb.items;
  const maxScan = Math.min(items.length, 250000);
  for (let i = 0; i < maxScan; i++) {
    const item = items[i];
    if (!item) continue;
    const isExact = item.ctag === rawQ || String(item.name || '').toLowerCase() === rawQ;
    let score = isExact ? 100 : 0;
    const searchStr = String(item.search || '');
    for (const t of tokens) {
      if (searchStr.includes(t)) score += 10;
    }
    if (isExact) {
      exactMatches.push({ score, item });
      if (exactMatches.length >= limit) break;
    } else if (score > 0) {
      if (partialMatches.length < maxPartial) {
        partialMatches.push({ score, item });
        if (score < minPartialScore) {
          minPartialScore = score;
          minPartialIdx = partialMatches.length - 1;
        }
      } else if (score > minPartialScore && minPartialIdx >= 0) {
        partialMatches[minPartialIdx] = { score, item };
        minPartialScore = Infinity;
        minPartialIdx = -1;
        for (let k = 0; k < partialMatches.length; k++) {
          if (partialMatches[k].score < minPartialScore) {
            minPartialScore = partialMatches[k].score;
            minPartialIdx = k;
          }
        }
      }
    }
  }
  exactMatches.sort((a, b) => b.score - a.score);
  partialMatches.sort((a, b) => b.score - a.score);
  const scored = exactMatches.length >= limit
    ? exactMatches.slice(0, limit)
    : exactMatches.concat(partialMatches).slice(0, limit);
  const workNames = cachedLocalKb.workNames || {};
  return scored.map(({ item }) => ({
    source: '外挂知识库(本地)',
    name: item.name,
    ctag: item.ctag,
    wtag: item.wtag,
    workCn: workNames[item.wtag] || '',
    keys: item.keys,
    traits: typeof item.traits === 'number' ? item.traits : 0,
    posts: Number(item.posts || 0),
    isSkin: Boolean(item.isSkin),
  }));
}

async function lookupLocalKbByCtag(rawCtag) {
  const ctag = String(rawCtag || '').trim().toLowerCase();
  if (!ctag) return null;
  if (!cachedLocalKb) cachedLocalKb = await loadExternalKB();
  if (!cachedLocalKb || !Array.isArray(cachedLocalKb.items)) return null;
  const items = cachedLocalKb.items;
  const workNames = cachedLocalKb.workNames || {};
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it && it.ctag === ctag) {
      return {
        source: '外挂知识库(本地)',
        name: it.name,
        ctag: it.ctag,
        wtag: it.wtag,
        workCn: workNames[it.wtag] || '',
        keys: it.keys,
        traits: typeof it.traits === 'number' ? it.traits : 0,
        posts: Number(it.posts || 0),
        isSkin: Boolean(it.isSkin),
      };
    }
  }
  return null;
}

async function searchLocalKbByTraits(reqMask, opts = {}) {
  if (!cachedLocalKb) cachedLocalKb = await loadExternalKB();
  if (!cachedLocalKb || !Array.isArray(cachedLocalKb.items)) return [];
  const items = cachedLocalKb.items;
  const workNames = cachedLocalKb.workNames || {};
  const excludeSet = opts.excludeCtags instanceof Set ? opts.excludeCtags : new Set();
  const limit = Number(opts.limit) || 10;
  const enforcePureHuman = opts.enforcePureHuman !== false;
  const requireSpecialMask = reqMask & TRAIT_SPECIAL_MASK;
  const reqGender = reqMask & TRAIT_GENDER_MASK;
  const reqHair = reqMask & (TRAIT_HAIR_COLOR_MASK & ~(1 << 12));
  const reqEye = reqMask & (TRAIT_EYE_COLOR_MASK & ~(1 << 24));
  const reqLen = reqMask & TRAIT_HAIR_LEN_MASK;
  const reqVibe = Number(opts.vibeMask || 0);
  const preferNaturalHair = Boolean(opts.preferNaturalHair) && !reqHair;
  const NATURAL_HAIR_MASK = (1 << 2) | (1 << 3) | (1 << 5); // 黑发/棕发/灰银发
  const queryText = String(opts.queryText || '').trim().toLowerCase();
  const queryTokens = queryText ? queryText.split(/[\s,，、]+/).filter((t) => t.length >= 2) : [];

  const matched = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || !it.ctag) continue;
    if (excludeSet.has(it.ctag)) continue;
    const t = typeof it.traits === 'number' ? it.traits : 0;
    if (!t) continue;

    if (reqGender) {
      const g = t & TRAIT_GENDER_MASK;
      if (!g || !(g & reqGender)) continue;
    }
    if (reqHair) {
      const h = t & (TRAIT_HAIR_COLOR_MASK & ~(1 << 12));
      if (!h || !(h & reqHair)) continue;
    }
    if (reqEye) {
      const e = t & (TRAIT_EYE_COLOR_MASK & ~(1 << 24));
      if (!e || !(e & reqEye)) continue;
    }
    if (reqLen) {
      const l = t & TRAIT_HAIR_LEN_MASK;
      if (l && !(l & reqLen)) {
        // 严禁短发配长发 / 长发配短发
        if ((reqLen === TRAIT_HAIR_SHORT && l === TRAIT_HAIR_LONG) || (reqLen === TRAIT_HAIR_LONG && l === TRAIT_HAIR_SHORT)) {
          continue;
        }
      }
    }
    if (requireSpecialMask) {
      if (!(t & requireSpecialMask)) continue;
    } else if (enforcePureHuman) {
      if (t & TRAIT_SPECIAL_MASK) continue;
    }

    let score = Number(it.posts || 0);
    if (!it.isSkin) score += 500000; // 本体角色远优先于皮肤变体
    if (reqLen && (t & reqLen)) score += 2000;
    const tv = Number(it.vibe || 0);
    if (reqVibe && tv) {
      if ((reqVibe & VIBE_MATURE_F) && (tv & VIBE_MATURE_F)) score += 80000;
      if ((reqVibe & VIBE_MATURE_F) && (tv & VIBE_PETITE)) score -= 45000;
      if ((reqVibe & VIBE_MATURE_M) && (tv & VIBE_MATURE_M)) score += 90000;
      if ((reqVibe & VIBE_MATURE_M) && (tv & VIBE_PETITE)) score -= 50000;
      if ((reqVibe & VIBE_PETITE) && (tv & VIBE_PETITE)) score += 60000;
      if ((reqVibe & VIBE_GLASSES) && (tv & VIBE_GLASSES)) score += 65000;
      if ((reqVibe & VIBE_FRECKLES) && (tv & VIBE_FRECKLES)) score += 75000;
      if ((reqVibe & VIBE_MUSCULAR) && (tv & VIBE_MUSCULAR)) score += 60000;
    }
    if (preferNaturalHair && (t & NATURAL_HAIR_MASK)) score += 35000;
    for (const qt of queryTokens) {
      if (it.search && it.search.includes(qt)) score += 100000;
    }
    matched.push({ score, item: it });
  }

  matched.sort((a, b) => b.score - a.score);

  // 去重同一基础角色的多套皮肤，避免候选池被同一人刷屏
  const out = [];
  const seenBase = new Set();
  for (let i = 0; i < matched.length && out.length < limit; i++) {
    const it = matched[i].item;
    const baseName = String(it.name || '').replace(/[（(][^）)]+[）)]/g, '').replace(SKIN_DOT_SUFFIX_RE, '').replace(SKIN_DOT_PREFIX_RE, '').trim();
    const baseKey = String(it.ctag || '').replace(/_\([^)]+\)$/, '') + '::' + baseName;
    if (seenBase.has(baseKey)) continue;
    seenBase.add(baseKey);
    out.push({
      source: '外挂知识库(本地)',
      name: it.name,
      ctag: it.ctag,
      wtag: it.wtag,
      workCn: workNames[it.wtag] || '',
      keys: it.keys,
      traits: it.traits,
      traitsText: formatTraitsSummary(it.traits),
      posts: Number(it.posts || 0),
      isSkin: Boolean(it.isSkin),
    });
  }
  return out;
}

async function collectKnowledgeContext(cfg, opts = {}) {
  const kCfg = cfg.knowledge || {};
  const limit = Number(kCfg.atlasLimit) || 30;
  const lines = [];
  const sourcesEnabled = [];
  if (kCfg.useModelKnowledge !== false) sourcesEnabled.push('模型自带知识库');

  const liveStatus = kCfg.useAtlasLive !== false ? getLiveAtlasStatus() : { available: false };
  const localKb = kCfg.useLocalKb !== false ? await getLocalKbSummary({ hydrate: true }) : { loaded: false };

  if (liveStatus.available) {
    sourcesEnabled.push(`同人图鉴在线联动 v${liveStatus.version || '?'}（${liveStatus.stats?.chars ? `${liveStatus.stats.chars.toLocaleString()}人` : '已就绪'}）`);
  } else if (kCfg.useAtlasLive !== false) {
    lines.push('在线同人图鉴状态：未检测到 window.FanworkAtlasAPI（如需联动，请确认已启用《同人图鉴》脚本）。');
  }
  if (localKb.loaded) {
    sourcesEnabled.push(`本地外挂知识库《${localKb.name}》（${localKb.count.toLocaleString()}条）`);
  }

  const existingCtagSet = new Set((opts.existingTargetCtags || []).map((t) => String(t).toLowerCase()));
  const sourceHasNonHumanTraits = /(?:兽耳|猫耳|狐耳|兔耳|犬耳|狼耳|虎耳|龙角|恶魔角|羊角|牛角|尾巴|兽尾|狐尾|猫尾|龙尾|精灵耳|尖耳|化形|亚人|兽人|妖兽|灵植|魔族|天使|光环|翅膀|羽翼)/.test(String(opts.sourceText || ''));
  const enforcePureHuman = opts.warnNonHumanTags !== false && !sourceHasNonHumanTraits;
  const explicitTraitMask = Number(opts.explicitTraitMask || 0);

  const entryNames = (Array.isArray(opts.sourceEntryNames) ? opts.sourceEntryNames : [])
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 2 && s.length <= 20 && !/^(规则|设定|系统|变量|状态|世界观|背景|元信息|目录|说明)/.test(s))
    .slice(0, 36);

  const canonicalHits = [];
  const seenCanon = new Set();
  if ((liveStatus.available || localKb.loaded) && entryNames.length > 0) {
    for (let i = 0; i < entryNames.length; i++) {
      if (i > 0 && i % 4 === 0) await yieldFrame();
      const name = entryNames[i];
      const lower = name.toLowerCase();
      let rows = [];
      if (liveStatus.available) rows = await queryLiveAtlas(name, 5);
      if (rows.length === 0 && localKb.loaded) rows = await searchLocalKb(name, 5);
      const exact = rows.find((r) =>
        r.name.toLowerCase() === lower
        || r.ctag === lower
        || (Array.isArray(r.keys) && r.keys.some((k) => k.toLowerCase() === lower))
      );
      if (exact && !seenCanon.has(lower)) {
        seenCanon.add(lower);
        canonicalHits.push(`- ${name} → 精确命中《${exact.wtag || '同人作品'}》${exact.name}${exact.ctag ? ` (${exact.ctag})` : ''}`);
      }
    }
  }

  const natIntent = extractNaturalAtlasIntent(opts.manualQuery || '');
  const manualTerms = Array.from(new Set([
    ...natIntent.names,
    ...natIntent.works,
    ...natIntent.fallbackTerms,
  ])).slice(0, 8);

  const candidates = [];
  const seenKey = new Set();
  const pushCand = (c) => {
    if (c.ctag && existingCtagSet.has(c.ctag)) return;
    if (enforcePureHuman && NON_HUMAN_TAG_RE.test(`${c.ctag} ${c.name} ${(c.keys || []).join(' ')}`)) return;
    const key = `${c.ctag || ''}::${c.name}`.toLowerCase();
    if (seenKey.has(key)) return;
    seenKey.add(key);
    candidates.push(c);
  };

  // 若玩家在一整句口语里指定了同人作品名（如「给林晚套个明日方舟的银发兽耳娘」），优先在该作品池内做「作品 × 视觉特征」交叉精准召回
  if (localKb.loaded && natIntent.works.length > 0 && Array.isArray(cachedLocalKb?.items)) {
    const workLowers = natIntent.works.map((w) => w.toLowerCase());
    const scoredWorkItems = [];
    for (const it of cachedLocalKb.items) {
      if (!it || (it.ctag && existingCtagSet.has(it.ctag))) continue;
      const wStr = String(it.wtag || '').toLowerCase();
      const sStr = String(it.search || '').toLowerCase();
      if (!workLowers.some((wl) => (wStr && wStr.includes(wl)) || sStr.includes(wl))) continue;
      let score = Math.min(20, Math.log10((Number(it.posts) || 0) + 1) * 4);
      if (explicitTraitMask > 0 && typeof it.traits === 'number') {
        const matchedBits = (it.traits & explicitTraitMask);
        let bitCnt = 0;
        let v = matchedBits >>> 0;
        while (v) { bitCnt += v & 1; v >>>= 1; }
        score += bitCnt * 40;
      }
      if (!it.isSkin) score += 6;
      scoredWorkItems.push({ it, score });
    }
    scoredWorkItems.sort((a, b) => b.score - a.score);
    let workAdded = 0;
    const workCap = Math.min(18, limit);
    for (const { it } of scoredWorkItems) {
      if (workAdded >= workCap) break;
      if (enforcePureHuman && NON_HUMAN_TAG_RE.test(`${it.ctag || ''} ${it.name || ''} ${(it.keys || []).join(' ')}`)) continue;
      const key = `${it.ctag || ''}::${it.name}`.toLowerCase();
      if (!seenKey.has(key)) {
        seenKey.add(key);
        candidates.push({ source: '外挂知识库(本地)', name: it.name, ctag: it.ctag, wtag: it.wtag, keys: it.keys || [] });
        workAdded += 1;
      }
    }
  }

  // 若在「角色卡改造」中玩家明确指定了发色/瞳色/兽耳等特征，优先按玩家指定特征在本地库精准召回
  if (localKb.loaded && localKb.hasTraits && explicitTraitMask > 0) {
    const traitHits = await searchLocalKbByTraits(explicitTraitMask, {
      limit: Math.min(18, limit),
      excludeCtags: existingCtagSet,
      enforcePureHuman: false, // 改造页玩家说了算，就算要兽耳娘也直接召回
      queryText: opts.manualQuery || '',
    });
    traitHits.forEach((h) => {
      const key = `${h.ctag || ''}::${h.name}`.toLowerCase();
      if (!seenKey.has(key) && (!h.ctag || !existingCtagSet.has(h.ctag))) {
        seenKey.add(key);
        candidates.push(h);
      }
    });
  }

  if (manualTerms.length > 0 && candidates.length < limit) {
    for (let i = 0; i < manualTerms.length; i++) {
      if (i > 0 && i % 3 === 0) await yieldFrame();
      const term = manualTerms[i];
      if (liveStatus.available) {
        const hits = await queryLiveAtlas(term, Math.ceil(limit / manualTerms.length) + 4);
        hits.forEach(pushCand);
      }
      if (localKb.loaded && candidates.length < limit) {
        const hits = await searchLocalKb(term, Math.max(6, limit - candidates.length));
        hits.forEach(pushCand);
      }
      if (candidates.length >= limit) break;
    }
  }

  // 一键套皮：按主世界书每个原创角色的外貌特征做逐人精准筛选召回
  const perCharBlocks = [];
  const srcEntries = Array.isArray(opts.sourceEntries) ? opts.sourceEntries : [];
  if (srcEntries.length > 0 && localKb.loaded && localKb.hasTraits) {
    const usedInPool = new Set(existingCtagSet);
    for (let i = 0; i < srcEntries.length; i++) {
      if (i > 0 && i % 3 === 0) await yieldFrame();
      const se = srcEntries[i];
      if (!se || !se.name || se.isUser) continue;
      if (seenCanon.has(se.name.toLowerCase())) continue;
      const mask = Number(se.traits || 0);
      // 至少具备性别或发色或瞳色之一才做按人精准召回
      if (!(mask & (TRAIT_GENDER_MASK | TRAIT_HAIR_COLOR_MASK | TRAIT_EYE_COLOR_MASK))) continue;
      const charPureHuman = !(mask & TRAIT_SPECIAL_MASK);
      const hits = await searchLocalKbByTraits(mask, {
        limit: 8,
        vibeMask: Number(se.vibe || 0),
        preferNaturalHair: true,
        excludeCtags: usedInPool,
        enforcePureHuman: charPureHuman,
      });
      const reqDesc = formatTraitsSummary(mask);
      if (hits.length > 0) {
        hits.slice(0, 2).forEach((h) => { if (h.ctag) usedInPool.add(h.ctag); });
        const hitLines = hits.map((h, idx) => {
          const wLabel = h.workCn ? `${h.workCn}(${h.wtag})` : (h.wtag || '未知作品');
          const pop = h.posts > 0 ? ` | 热度:${h.posts}` : '';
          return `   ${idx + 1}. ${h.name} | ctag:${h.ctag} | 作品:${wLabel} | 特征:${h.traitsText}${pop}`;
        });
        perCharBlocks.push(`- 角色【${se.name}】（原卡特征要求：${reqDesc}）：\n${hitLines.join('\n')}`);
      } else {
        perCharBlocks.push(`- 角色【${se.name}】（原卡特征要求：${reqDesc}）：⚠️ 本地 19 万图鉴严格匹配无合适候选；若你自身库也无完全符合发色/瞳色/发长的角色，请按模板三留空建档，严禁强行套用错色角色！`);
      }
    }
  }

  lines.unshift(`已启用同人资料库来源：${sourcesEnabled.join(' + ') || '仅模型自带知识库'}`);

  if (canonicalHits.length > 0) {
    lines.push(`【图鉴精确命中 · 疑似同人本尊（共 ${canonicalHits.length} 人，若确认即该角色本尊请按同人豁免跳过不套皮）】\n${canonicalHits.join('\n')}`);
  }

  if (perCharBlocks.length > 0) {
    lines.push(`【分角色图鉴精准候选池（已按性别/发色/瞳色/发长/纯人类/防撞脸/热度完成硬筛选，请优先从中挑选最贴合气质的 ctag）】\n${perCharBlocks.join('\n')}`);
  }

  if (candidates.length > 0) {
    lines.push(`【按当前指令/关键词检索到的参考候选（共 ${candidates.length} 条）】`);
    candidates.slice(0, limit).forEach((c, idx) => {
      const wLabel = c.workCn ? `${c.workCn}(${c.wtag})` : (c.wtag || '');
      const tagStr = [c.name, c.ctag ? `ctag:${c.ctag}` : '', wLabel ? `作品:${wLabel}` : '', c.traitsText ? `特征:${c.traitsText}` : '', `[${c.source}]`].filter(Boolean).join(' | ');
      lines.push(`${idx + 1}. ${tagStr}`);
    });
  } else if (perCharBlocks.length === 0) {
    lines.push('提示：本次未加载带特征索引的本地图鉴候选池，请结合模型自身 Danbooru 知识库为原创角色挑选最契合的高热度皮肤，并严格锁定原卡性别/发色/瞳色/发长（写入前插件会自动用图鉴反查核验）。');
  }

  return {
    text: lines.join('\n'),
    candidates,
    canonicalHits,
    sourcesEnabled,
  };
}


const DEFAULT_ATLAS_MANIFEST_URL = 'https://raw.githubusercontent.com/oju706/fanwork-atlas/main/manifest.json';

function buildMirrorUrls(url) {
  const u = String(url || '').trim();
  if (!u) return [];
  const out = [u];
  const m = u.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i);
  if (m) {
    out.push(`https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`);
  }
  return out;
}

async function fetchBufferWithFallback(url) {
  const urls = buildMirrorUrls(url);
  let lastErr = null;
  for (const candidate of urls) {
    try {
      const res = await fetch(candidate, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`拉取失败：${url}`);
}

async function decodeMaybeGzipText(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器环境不支持 gzip 自动解压');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([u8]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  return new TextDecoder('utf-8').decode(u8);
}

function parseAtlasShardRecords(parsed, postsMap = null, shardStart = 0) {
  const items = [];
  if (!parsed || !Array.isArray(parsed.records)) return items;
  for (let idx = 0; idx < parsed.records.length; idx++) {
    const r = parsed.records[idx];
    if (!Array.isArray(r) || !r[0]) continue;
    const name = String(r[0]).trim();
    const keys = Array.isArray(r[1]) ? r[1].map(String) : [];
    const sec = Array.isArray(r[2]) ? r[2].map(String) : [];
    const content = String(r[3] || '');
    const ctag = (typeof r[6] === 'string' && r[6]) ? r[6].toLowerCase() : extractCtagFromText(content);
    const wtag = (typeof r[7] === 'string' && r[7]) ? r[7] : extractWtagFromText(content);
    const traits = extractAtlasTraits(content);
    const vibe = extractAtlasVibe(content);
    const isSkin = isSkinVariantItem(name, content, sec) ? 1 : 0;
    let posts = 0;
    if (postsMap) {
      if (Array.isArray(postsMap)) {
        posts = Number(postsMap[shardStart + idx] || 0);
      } else if (typeof postsMap === 'object') {
        posts = Number(postsMap[ctag] ?? postsMap[shardStart + idx] ?? 0);
      }
    }
    items.push({
      name,
      ctag,
      wtag,
      keys: keys.slice(0, 6),
      traits,
      vibe,
      isSkin,
      posts,
      search: `${name} ${ctag} ${wtag} ${sec.slice(0, 3).join(' ')} ${keys.slice(0, 6).join(' ')}`.toLowerCase(),
    });
  }
  return items;
}

/**
 * 兼容《同人图鉴》sharded-v1 云端分片清单（支持 sha256 增量更新 + jsDelivr 镜像兜底）
 */
async function syncAtlasFromCloudManifest(manifestUrl = DEFAULT_ATLAS_MANIFEST_URL, onProgress = null) {
  const cleanUrl = String(manifestUrl || DEFAULT_ATLAS_MANIFEST_URL).trim();
  if (!cleanUrl) throw new Error('请先填写云端 manifest.json 链接');

  const notify = (msg) => { if (typeof onProgress === 'function') onProgress(msg); };
  notify('☁️ 正在获取云端分片清单 manifest.json...');

  const mfBuf = await fetchBufferWithFallback(cleanUrl);
  const mfText = await decodeMaybeGzipText(mfBuf);
  const manifest = JSON.parse(mfText);

  const charShards = Array.isArray(manifest?.charShards) ? manifest.charShards : [];
  if (charShards.length === 0) {
    throw new Error('清单中未找到有效的 charShards 分片列表');
  }

  const baseUrl = cleanUrl.replace(/\/[^/]*$/, '');
  if (!cachedLocalKb) cachedLocalKb = await loadExternalKB().catch(() => null);
  const prevShardMap = (cachedLocalKb && cachedLocalKb.shardMap && typeof cachedLocalKb.shardMap === 'object')
    ? cachedLocalKb.shardMap
    : {};

  // 可选拉取 meta.json.gz（中文作品名）与 posts_stats.json.gz（Danbooru 热度）
  let savedMetaSha = cachedLocalKb?.metaSha256 || '';
  let workNames = (cachedLocalKb && cachedLocalKb.workNames) ? { ...cachedLocalKb.workNames } : {};
  if (manifest?.meta?.file) {
    try {
      const prevMetaSha = cachedLocalKb?.metaSha256 || '';
      const metaSha = String(manifest.meta.sha256 || '');
      if (!metaSha || prevMetaSha !== metaSha || Object.keys(workNames).length === 0) {
        notify('☁️ 正在同步作品中文映射 meta.json.gz...');
        const mUrl = /^https?:\/\//i.test(String(manifest.meta.file))
          ? manifest.meta.file
          : `${baseUrl}/${String(manifest.meta.file).replace(/^\/+/, '')}`;
        const mBuf = await fetchBufferWithFallback(mUrl);
        const mJson = JSON.parse(await decodeMaybeGzipText(mBuf));
        if (mJson && mJson.workMeta && typeof mJson.workMeta === 'object') {
          const nextW = {};
          for (const [wt, arr] of Object.entries(mJson.workMeta)) {
            if (Array.isArray(arr) && arr[3]) nextW[wt] = String(arr[3]);
          }
          workNames = nextW;
          savedMetaSha = metaSha;
        }
      }
    } catch (err) { storageWarning('图鉴元数据待重试', err); }
  }

  let postsMap = null;
  if (manifest?.postsStats?.file) {
    try {
      notify('☁️ 正在同步角色热度统计 posts_stats.json.gz...');
      const pUrl = /^https?:\/\//i.test(String(manifest.postsStats.file))
        ? manifest.postsStats.file
        : `${baseUrl}/${String(manifest.postsStats.file).replace(/^\/+/, '')}`;
      const pBuf = await fetchBufferWithFallback(pUrl);
      const pJson = JSON.parse(await decodeMaybeGzipText(pBuf));
      if (Array.isArray(pJson)) postsMap = pJson;
      else if (pJson && Array.isArray(pJson.counts)) postsMap = pJson.counts;
      else if (pJson && typeof pJson === 'object') postsMap = pJson.stats || pJson.byTag || pJson;
    } catch {}
  }

  const nextShardMap = {};
  const shardOrder = [];
  let downloaded = 0;
  let skipped = 0;

  for (let i = 0; i < charShards.length; i++) {
    const sh = charShards[i];
    const sid = String(sh.id || `shard_${i}`);
    shardOrder.push(sid);
    const sha = String(sh.sha256 || '');
    const prev = prevShardMap[sid];
    const prevHasSchema = Number(prev?.schemaVersion || 0) >= KB_SCHEMA_VERSION;
    if (sha && prev && prev.sha256 === sha && prevHasSchema && Array.isArray(prev.items) && prev.items.length > 0) {
      nextShardMap[sid] = prev;
      skipped++;
      notify(`☁️ 分片 ${i + 1}/${charShards.length} (${sid}) 无变化，已跳过...`);
      continue;
    }

    notify(`☁️ 正在下载分片 ${i + 1}/${charShards.length} (${sid})...`);
    const fileUrl = /^https?:\/\//i.test(String(sh.file || ''))
      ? sh.file
      : `${baseUrl}/${String(sh.file || '').replace(/^\/+/, '')}`;
    const shBuf = await fetchBufferWithFallback(fileUrl);
    notify(`📦 正在解压解析分片 ${i + 1}/${charShards.length} (${sid})...`);
    const shText = await decodeMaybeGzipText(shBuf);
    const shJson = JSON.parse(shText);
    const shItems = parseAtlasShardRecords(shJson, postsMap, Number(sh.start || 0));
    nextShardMap[sid] = { sha256: sha, schemaVersion: KB_SCHEMA_VERSION, items: shItems };
    downloaded++;
    await yieldFrame();
  }

  const allItems = [];
  for (const sid of shardOrder) {
    const arr = nextShardMap[sid]?.items;
    if (Array.isArray(arr)) {
      for (let j = 0; j < arr.length; j++) allItems.push(arr[j]);
    }
  }

  const kbObj = {
    name: `《同人图鉴》云端库 ${manifest.version || ''}`.trim(),
    version: String(manifest.version || ''),
    schemaVersion: KB_SCHEMA_VERSION,
    metaSha256: savedMetaSha,
    updatedAt: String(manifest.updatedAt || new Date().toISOString()).slice(0, 10),
    manifestUrl: cleanUrl,
    workNames,
    shardOrder,
    shardMap: nextShardMap,
    items: allItems,
  };
  notify('💾 正在写入本地 IndexedDB 资料库...');
  await saveExternalKB(kbObj);
  cachedLocalKb = kbObj;

  return {
    version: kbObj.version,
    count: allItems.length,
    downloaded,
    skipped,
    totalShards: charShards.length,
  };
}
