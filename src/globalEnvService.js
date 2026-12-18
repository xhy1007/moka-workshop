// ===== src/globalEnvService.js =====
/**
 * 幕后工坊 · 全局环境扫描、权限防越线铁闸、全局快照与脚本导出引擎
 * - 双区环境扫描：分区一（当前角色卡绑定正则/脚本/世界书）+ 分区二（全局独立插件只读 / 全局正则与轻量脚本勾选授权 / 正文预设只读）
 * - 硬编码禁区保护：智绘姬、神谕、ACU 数据库、幕后工坊自身、酒馆助手本体及 >30KB 未归属大型脚本一律锁死禁改
 * - 写入全局正则/脚本前强制拍「全局资产快照」存入 IndexedDB，随时一键回滚
 * - 支持将 AI 产出的独立脚本自动封包为「酒馆助手一键导入 .json」供玩家下载安装
 */




const MOKA_OWNED_MARKER = '[魔卡工坊]';
const LARGE_SCRIPT_LOCK_BYTES = 30 * 1024;

const PROTECTED_PLUGIN_RE = /(同人套皮|st-tongren-taopi|ACU|数据库|智绘姬|神谕|酒馆助手|TavernHelper|JS-Slash-Runner|MVU|可视化前端|st-memory|prompt-inspector|ST-Prompt-Template|Prompt[\s_-]?Template|提示词模板)/i;
const DANGEROUS_CODE_RE = /(?:\b(?:localStorage|sessionStorage)\s*(?:\.\s*clear\b|\[)|\bindexedDB\s*(?:\.\s*deleteDatabase\b|\[)|\bStorage\s*(?:\.\s*prototype\b|\[\s*['"`]prototype['"`]\s*\])|\bdocument\s*(?:\.\s*cookie\b|\[\s*['"`]cookie['"`]\s*\])|\blocation\s*(?:\.\s*href\s*=|\[\s*['"`](?:href|replace|assign)['"`]\s*\]|\.\s*(?:replace|assign)\s*\()|\b(?:window|globalThis|self|top|parent|document)\s*(?:\.\s*location\s*=|\[\s*['"`](?:localStorage|sessionStorage|indexedDB|eval|location|document|cookie|Storage|constructor)['"`]\s*\])|\[\s*['"`](?:localStorage|sessionStorage|indexedDB|deleteDatabase|eval|constructor|cookie)['"`]\s*\]|\beval\s*\(|\(\s*0\s*,\s*eval\s*\)|\b(?:window|globalThis|self|top|parent)\s*\.\s*eval\b|\.\s*constructor\s*\.\s*constructor\b|\.\s*constructor\s*\(\s*['"`]|\b(?:setTimeout|setInterval)\s*\(\s*['"`]|\bcreateElement\s*\(\s*['"`](?:script|iframe)['"`]\s*\)|\{\s*[^}\r\n]{0,160}\b(?:eval|localStorage|sessionStorage|indexedDB|constructor|cookie|location)\b[^}\r\n]{0,160}\}\s*=)/i;
const DANGEROUS_CODE_CASE_RE = /(?:\bnew\s+Function\b|\b(?:Function|eval)\b\s*(?:[`(]|\.\s*(?:apply|call|bind)\b|[,)]|\]|\s*;)|\[\s*['"`]Function['"`]\s*\]|\{\s*[^}\r\n]{0,160}\bFunction\b[^}\r\n]{0,160}\}\s*=|\bimport\s*\(|\.\s*constructor\s*(?:`|\()|=\s*[^\r\n;]{0,80}\.\s*constructor\b|\b(?:setTimeout|setInterval)\s*\.\s*(?:call|apply|bind)\b|\bReflect\s*\.\s*(?:get|construct|apply)\s*\()/;
const HAS_GLOBAL_BRACKET_RE = /\b(?:window|globalThis|self|top|parent)\s*\[/;
const OBFUSCATED_DANGEROUS_LITERAL_RE = /['"`](?:localStorage|sessionStorage|indexedDB|deleteDatabase|eval|Function|constructor|cookie|location|document\.cookie|Storage\.prototype)['"`]/;

function byteLen(str) {
  try {
    return new Blob([String(str || '')]).size;
  } catch {
    return String(str || '').length * 2;
  }
}

function formatKB(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(2)} MB`;
}

function isMokaOwned(name, content = '') {
  return String(name || '').includes(MOKA_OWNED_MARKER) || String(content || '').includes(MOKA_OWNED_MARKER);
}

function decodeBase64Safe(b64) {
  try {
    if (typeof atob === 'function') return atob(b64);
    if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf8');
  } catch {}
  return null;
}

function normalizeCodeForSecurityScan(code) {
  let s = String(code || '');
  if (!s) return '';
  s = s.replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (m, hex) => {
    const cp = parseInt(hex, 16);
    return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
  s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  s = s.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  s = s.replace(/String\s*\.\s*fromCharCode\s*\(\s*([0-9,\s]+)\s*\)/g, (m, nums) => {
    try {
      const chars = nums.split(',').map((n) => parseInt(n.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 0xffff);
      return chars.length ? `'${String.fromCharCode(...chars)}'` : m;
    } catch {
      return m;
    }
  });
  s = s.replace(/\batob\s*\(\s*(['"`])([A-Za-z0-9+/=\s]+)\1\s*\)/g, (m, _q, b64) => {
    const decoded = decodeBase64Safe(b64.replace(/\s+/g, ''));
    if (typeof decoded === 'string' && decoded.length > 0 && decoded.length <= 256) {
      return `'${decoded.replace(/['\r\n]/g, '')}'`;
    }
    return m;
  });
  // 仅折叠可静态求值的文本，不执行脚本。
  s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\?\.\s*(?=[[(`])/g, '').replace(/\?\./g, '.');
  for (let i = 0; i < 8; i++) {
    const next = s
      .replace(/\$\{\s*(['"`])([a-zA-Z0-9_$]*)\1\s*\}/g, '$2')
      .replace(/(['"`])([^'"`\\\r\n]*)\1\s*\+\s*(['"`])([^'"`\\\r\n]*)\3/g, (_, q1, a, _q2, b) => `${q1}${a}${b}${q1}`)
      .replace(/\[\s*(['"`])([^'"`\\\r\n]+)\1(?:\s*,\s*(['"`])([^'"`\\\r\n]+)\3)+\s*\]\s*\.\s*join\s*\(\s*(['"`])\5\s*\)/g, (m) => {
        const parts = [];
        m.replace(/(['"`])([^'"`\\\r\n]+)\1/g, (_pm, _q, p) => { parts.push(p); return _pm; });
        return `'${parts.join('')}'`;
      });
    if (next === s) break;
    s = next;
  }
  return s;
}

function checkDangerousCode(code) {
  const raw = String(code || '');
  if (!raw) return null;
  const norm = normalizeCodeForSecurityScan(raw);
  const candidates = norm === raw ? [raw] : [raw, norm];
  for (const candidate of candidates) {
    const m1 = candidate.match(DANGEROUS_CODE_RE);
    if (m1) return `检测到高危破坏性调用（${m1[0].slice(0, 48)}），已被代码安全铁闸拦截`;
    const m2 = candidate.match(DANGEROUS_CODE_CASE_RE);
    if (m2) return `检测到高危动态执行调用（${m2[0].slice(0, 48)}），已被代码安全铁闸拦截`;
  }
  if (norm !== raw) {
    const obfMatch = norm.match(OBFUSCATED_DANGEROUS_LITERAL_RE);
    if (obfMatch && !OBFUSCATED_DANGEROUS_LITERAL_RE.test(raw)) {
      return `检测到疑似混淆拼接高危 API（${obfMatch[0].slice(0, 48)}），已被代码安全铁闸拦截`;
    }
  }
  // 将局部全局对象别名纳入下标访问检测。
  const globals = new Set(['window', 'globalThis', 'self', 'parent', 'top']);
  for (const m of norm.matchAll(/\b([$\w]+)\s*=\s*([$\w]+)\b/g)) {
    if (globals.has(m[2])) globals.add(m[1]);
  }
  for (const m of norm.matchAll(/\b([$\w]+)\s*\[\s*([^\]\r\n]{1,512})\]/g)) {
    if (!globals.has(m[1])) continue;
    if (!/^(?:['"`][\w$.-]+['"`]|\d+)\s*$/.test(m[2]) || OBFUSCATED_DANGEROUS_LITERAL_RE.test(m[2])) {
      return '检测到全局对象动态下标访问，已被代码安全铁闸拦截';
    }
  }
  if (HAS_GLOBAL_BRACKET_RE.test(norm) && OBFUSCATED_DANGEROUS_LITERAL_RE.test(norm)) {
    return '检测到全局对象动态下标访问高危 API，已被代码安全铁闸拦截';
  }
  if (/\batob\s*\(/i.test(raw) && (/\b(?:eval|Function|constructor)\b/.test(norm) || HAS_GLOBAL_BRACKET_RE.test(norm))) {
    return '检测到 atob 结合动态执行/全局下标访问，已被代码安全铁闸拦截';
  }
  return null;
}

const MOKA_SELF_NAME_OR_ID_RE = /(?:幕后工坊|魔卡工坊|万能助手|st-waneng-assistant|st-tongren-taopi|backstage[-_]workshop|moka[-_]workshop)/i;

function isMokaWorkshopSelf(name = '', id = '', content = '') {
  const n = String(name || '').trim();
  const i = String(id || '').trim();
  const c = String(content || '');
  if (c.includes('ST_Tongren_Taopi_DB_v1') || c.includes('st_tongren_taopi_cfg_v1') || c.includes('st-waneng-assistant-137')) return true;
  if (/(?:st-waneng-assistant|st-tongren-taopi|backstage[-_]workshop|moka[-_]workshop)/i.test(i)) return true;
  if (n.includes(MOKA_OWNED_MARKER)) return false;
  if (MOKA_SELF_NAME_OR_ID_RE.test(n) || MOKA_SELF_NAME_OR_ID_RE.test(i)) return true;
  return false;
}

function isMokaSelfPlugin(name, content = '', id = '') {
  return isMokaWorkshopSelf(name, id, content);
}

function isProtectedGlobalItem(name, content = '', kind = 'script', id = '') {
  const n = String(name || '');
  const i = String(id || '');
  // 1) 魔卡工坊本体必须保护（后端写入兜底硬拦截）
  if (isMokaSelfPlugin(n, content, i)) {
    return { locked: true, reason: '幕后工坊本体（硬锁死禁改）' };
  }
  // 2) 由魔卡工坊制作出来的产物（带 [魔卡工坊] 标记）一律不保护，方便随时修改与排错
  if (isMokaOwned(n, content)) {
    return { locked: false, reason: '' };
  }
  // 3) 第三方独立插件与 >30KB 大型成品脚本加锁保护
  if (PROTECTED_PLUGIN_RE.test(n) || PROTECTED_PLUGIN_RE.test(i)) {
    return { locked: true, reason: '受保护第三方插件/系统核心（硬锁死禁改）' };
  }
  if (kind === 'script' && byteLen(content) > LARGE_SCRIPT_LOCK_BYTES) {
    return { locked: true, reason: `体积 ${formatKB(byteLen(content))} 超过 30KB，疑似第三方大型成品脚本（自动加锁）` };
  }
  return { locked: false, reason: '' };
}

function getHelperApiFn(name) {
  const topWin = getTopWin();
  for (const host of [globalThis, window, topWin, topWin?.TavernHelper, window?.TavernHelper]) {
    try {
      if (host && typeof host[name] === 'function') return host[name].bind(host);
    } catch {}
  }
  return null;
}

function getGlobalScriptsContainer(ctx) {
  const es = ctx?.extensionSettings || {};
  // 1) 优先尝试酒馆助手（JS-Slash-Runner / TavernHelper）常见存储路径
  const directCandidates = [
    [es['JS-Slash-Runner']?.script, 'scripts'],
    [es['JS-Slash-Runner'], 'scripts'],
    [es.tavern_helper?.script, 'scripts'],
    [es.tavern_helper, 'scripts'],
    [es.TavernHelper?.script, 'scripts'],
    [es.TavernHelper, 'scripts'],
    [es, 'tavern_helper_scripts'],
  ];
  for (const [holder, key] of directCandidates) {
    if (holder && Array.isArray(holder[key])) {
      return { holder, key, list: holder[key], viaApi: false };
    }
  }
  // 2) 动态探测 extensionSettings 中包含 { type: 'script', content } 的全局脚本数组
  for (const [, val] of Object.entries(es)) {
    if (!val || typeof val !== 'object') continue;
    for (const [subHolder, subKey] of [[val.script, 'scripts'], [val, 'scripts'], [val, 'script_trees']]) {
      if (subHolder && Array.isArray(subHolder[subKey])) {
        const arr = subHolder[subKey];
        if (arr.some((x) => x && typeof x === 'object' && (x.type === 'script' || typeof x.content === 'string') && typeof x.name === 'string')) {
          return { holder: subHolder, key: subKey, list: arr, viaApi: false };
        }
      }
    }
  }
  // 3) 兜底：通过 TavernHelper 原生 API (getScriptTrees / replaceScriptTrees) 读写
  const getTrees = getHelperApiFn('getScriptTrees');
  if (getTrees) {
    try {
      const trees = getTrees({ type: 'global' });
      if (Array.isArray(trees)) {
        return { holder: null, key: '', list: trees, viaApi: true };
      }
    } catch {}
  }
  return { holder: null, key: '', list: [], viaApi: false };
}

function readActiveMainPreset(ctx) {
  try {
    const oai = ctx?.chatCompletionSettings || getTopWin()?.oai_settings || null;
    if (!oai) return { available: false, name: '未检测到正文预设', promptCount: 0, enabledCount: 0, bytes: 0, kbStr: '0 B', preview: '' };
    const name = String(oai.preset_settings_openai || oai.preset_name || ctx?.getPresetManager?.('openai')?.getSelectedPresetName?.() || '当前激活预设').trim();
    const prompts = Array.isArray(oai.prompts) ? oai.prompts : [];
    const order = Array.isArray(oai.prompt_order) ? oai.prompt_order : [];
    const enabledIds = new Set();
    for (const grp of order) {
      if (Array.isArray(grp?.order)) {
        for (const it of grp.order) {
          if (it && it.enabled && it.identifier) enabledIds.add(it.identifier);
        }
      }
    }
    const activePrompts = prompts.filter((p) => p && p.content && (enabledIds.size === 0 || enabledIds.has(p.identifier) || p.enabled !== false));
    const joined = activePrompts.map((p) => `[${p.name || p.identifier}]\n${String(p.content || '')}`).join('\n\n');
    const bytes = byteLen(joined);
    return {
      available: true,
      name,
      promptCount: prompts.length,
      enabledCount: activePrompts.length,
      bytes,
      kbStr: formatKB(bytes),
      preview: joined.slice(0, 12000),
    };
  } catch {
    return { available: false, name: '未检测到正文预设', promptCount: 0, enabledCount: 0, bytes: 0, kbStr: '0 B', preview: '' };
  }
}

/**
 * 双区环境资产体检扫描：
 * - cardAssets: 当前角色卡绑定的局部正则、局部脚本、世界书与变量
 * - globalAssets: 全局独立资产（只读第三方插件 / 可授权全局正则与轻量脚本 / 只读正文预设）
 */
async function scanEnvironmentAssets() {
  const ctx = getSTContext();
  const topDoc = getTopWin().document;
  const card = inspectCurrentCharacterCard();

  // ========== 分区一：当前角色卡绑定资产 ==========
  const cardRegexes = (card.regexScripts || []).map((r, i) => {
    const b = byteLen(JSON.stringify(r || {}));
    return {
      idx: i,
      id: r.id || `crx_${i}`,
      name: r.scriptName || `局部正则 #${i + 1}`,
      enabled: !r.disabled,
      bytes: b,
      kbStr: formatKB(b),
      raw: r,
    };
  }).filter((item) => !isMokaWorkshopSelf(item.name, item.id, `${item.raw?.findRegex || ''}\n${item.raw?.replaceString || ''}`));

  const cardScripts = (card.helperScripts || []).map((s, i) => {
    const b = byteLen(s?.content || '');
    return {
      idx: i,
      id: s.id || `csc_${i}`,
      name: s.name || `局部脚本 #${i + 1}`,
      enabled: s.enabled !== false,
      bytes: b,
      kbStr: formatKB(b),
      raw: s,
    };
  }).filter((item) => !isMokaWorkshopSelf(item.name, item.id, item.raw?.content || ''));

  let boundBookEntries = 0;
  let boundBookBytes = 0;
  if (card.boundBook) {
    try {
      const wb = await loadWorldbookData(card.boundBook);
      const entries = Object.values(wb.entries || {});
      boundBookEntries = entries.length;
      boundBookBytes = byteLen(JSON.stringify(wb));
    } catch {}
  }
  const varsBytes = card.chatVariables ? byteLen(JSON.stringify(card.chatVariables)) : 0;

  // ========== 分区二：全局独立资产 ==========
  const es = ctx?.extensionSettings || {};
  const rawGlobalRegex = Array.isArray(es.regex) ? es.regex : [];
  const globalRegexes = rawGlobalRegex.map((r, i) => {
    const name = String(r?.scriptName || `全局正则 #${i + 1}`);
    const id = String(r?.id || `grx_${i}`);
    const bodyStr = `${r?.findRegex || ''}\n${r?.replaceString || ''}`;
    const b = byteLen(JSON.stringify(r || {}));
    const owned = isMokaOwned(name, bodyStr);
    const lock = isProtectedGlobalItem(name, bodyStr, 'regex', id);
    return {
      idx: i,
      id,
      name,
      enabled: !r?.disabled,
      bytes: b,
      kbStr: formatKB(b),
      ownedByMoka: owned,
      locked: lock.locked,
      lockReason: lock.reason,
      raw: r,
    };
  }).filter((item) => !isMokaWorkshopSelf(item.name, item.id, `${item.raw?.findRegex || ''}\n${item.raw?.replaceString || ''}`));

  const { list: rawGlobalScripts } = getGlobalScriptsContainer(ctx);
  const globalScripts = rawGlobalScripts.map((s, i) => {
    const name = String(s?.name || `全局脚本 #${i + 1}`);
    const id = String(s?.id || `gsc_${i}`);
    const content = String(s?.content || '');
    const b = byteLen(content);
    const owned = isMokaOwned(name, content);
    const lock = isProtectedGlobalItem(name, content, 'script', id);
    return {
      idx: i,
      id,
      name,
      enabled: s?.enabled !== false,
      bytes: b,
      kbStr: formatKB(b),
      ownedByMoka: owned,
      locked: lock.locked,
      lockReason: lock.reason,
      raw: s,
    };
  }).filter((item) => !isMokaWorkshopSelf(item.name, item.id, item.raw?.content || ''));

  // 汇总已安装的第三方扩展（只读保护区）
  const lockedPlugins = [];
  const seenPluginNames = new Set();

  // 1) 被锁死的全局脚本（如 ACU 可视化前端、魔卡工坊、智绘姬、神谕、>30KB 大型脚本）
  for (const gs of globalScripts.filter((x) => x.locked)) {
    seenPluginNames.add(gs.name);
    lockedPlugins.push({
      name: gs.name,
      kind: '全局脚本（保护中）',
      kbStr: gs.kbStr,
      reason: gs.lockReason,
    });
  }

  // 2) extensionSettings 中的独立第三方扩展配置节点
  const skipExtKeys = new Set(['regex', 'tavern_helper', 'JS-Slash-Runner', 'tavern_helper_scripts', 'disabledExtensions', 'expressions', 'memory', 'variables', 'connectionManager']);
  for (const [k, v] of Object.entries(es)) {
    if (skipExtKeys.has(k) || !v || typeof v !== 'object') continue;
    if (isMokaWorkshopSelf(k, k)) continue;
    if (seenPluginNames.has(k)) continue;
    const b = byteLen(JSON.stringify(v));
    lockedPlugins.push({
      name: k,
      kind: '原生扩展配置',
      kbStr: `配置 ${formatKB(b)}`,
      reason: '第三方扩展独立节点（只读）',
    });
  }

  // 3) 补充 #extensionsMenu 中挂载的可见扩展名
  try {
    const menuItems = topDoc.querySelectorAll('#extensionsMenu .list-group-item, #extensionsMenu > div');
    menuItems.forEach((el) => {
      const t = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (isMokaWorkshopSelf(t, el.id || el.dataset?.id || '')) return;
      if (t && t.length <= 36 && !seenPluginNames.has(t) && !lockedPlugins.some((p) => p.name === t)) {
        lockedPlugins.push({
          name: t,
          kind: '已挂载菜单扩展',
          kbStr: '原生插件',
          reason: '第三方扩展（只读保护）',
        });
      }
    });
  } catch {}

  const mainPreset = readActiveMainPreset(ctx);

  const result = {
    cardAssets: {
      available: card.available,
      cardName: card.name || '未加载角色卡',
      boundBook: card.boundBook || '',
      boundBookEntries,
      boundBookKb: formatKB(boundBookBytes),
      varsKb: formatKB(varsBytes),
      regexes: cardRegexes,
      scripts: cardScripts,
    },
    globalAssets: {
      lockedPlugins: lockedPlugins.slice(0, 40),
      editableRegexes: globalRegexes.filter((x) => !x.locked),
      lockedRegexes: globalRegexes.filter((x) => x.locked),
      editableScripts: globalScripts.filter((x) => !x.locked),
      allGlobalRegexes: globalRegexes,
      allGlobalScripts: globalScripts,
      mainPreset,
    },
  };
  return result;
}

// ==================== 全局资产快照保险箱 (IndexedDB) ====================
function openSnapDB() {
  if (disposed) return Promise.reject(new Error('工坊已卸载'));
  const topWin = getTopWin();
  return new Promise((resolve, reject) => {
    const idb = topWin.indexedDB || window.indexedDB;
    if (!idb) return reject(new Error('当前环境不支持 IndexedDB'));
    let req;
    try {
      req = idb.open(SNAPSHOT_DB_NAME, SNAPSHOT_DB_VER);
    } catch (err) {
      return reject(err);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (typeof ensureLocalDBStores === 'function') {
        ensureLocalDBStores(db, req.transaction);
      } else {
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
    };
    let blocked = false;
    req.onsuccess = () => {
      if (disposed || blocked) {
        req.result.close();
        return reject(new Error('快照连接已取消'));
      }
      resolve(req.result);
    };
    req.onerror = () => reject(req.error || new Error('打开本地数据库失败'));
    req.onblocked = () => { blocked = true; reject(new Error('打开本地数据库被阻塞')); };
  });
}

async function saveGlobalSnapshot(label = '全局改动前自动快照') {
  const ctx = getSTContext();
  const es = ctx?.extensionSettings || {};
  const { list: gScripts } = getGlobalScriptsContainer(ctx);
  const rec = {
    id: `gsnap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    scope: 'global',
    bookName: `🌐 全局修改快照 · ${label}`,
    timestamp: Date.now(),
    data: {
      regex: JSON.parse(JSON.stringify(Array.isArray(es.regex) ? es.regex : [])),
      scripts: JSON.parse(JSON.stringify(gScripts || [])),
    },
  };
  try {
    const db = await openSnapDB();
    try {
      const tx = db.transaction('snapshots', 'readwrite');
      const store = tx.objectStore('snapshots');
      store.put(rec);
      await new Promise((res, rej) => {
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error || new Error('IndexedDB transaction error'));
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      });

      // 仅保留最新 5 条全局修改快照（读写分离，避免 getAll await 后事务已自动提交导致 oncomplete 永久挂起或 TransactionInactiveError）
      const all = await new Promise((res, rej) => {
        const txRead = db.transaction('snapshots', 'readonly');
        txRead.onabort = () => rej(txRead.error || new Error('IndexedDB transaction aborted'));
        const r = txRead.objectStore('snapshots').getAll();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => rej(r.error);
      });
      const globals = all.filter((x) => x && x.scope === 'global').sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      const toDelete = globals.slice(5);
      if (toDelete.length > 0) {
        await new Promise((res, rej) => {
          const txDel = db.transaction('snapshots', 'readwrite');
          const storeDel = txDel.objectStore('snapshots');
          for (const old of toDelete) storeDel.delete(old.id);
          txDel.oncomplete = res;
          txDel.onerror = () => rej(txDel.error || new Error('IndexedDB transaction error'));
          txDel.onabort = () => rej(txDel.error || new Error('IndexedDB transaction aborted'));
        });
      }
    } finally {
      db.close();
    }
  } catch (err) {
    storageWarning('保存全局快照', err);
    throw new Error('无法保存全局快照，已暂停写入');
  }
  return rec;
}

async function listGlobalSnapshots() {
  try {
    const db = await openSnapDB();
    try {
      const tx = db.transaction('snapshots', 'readonly');
      const all = await new Promise((res, rej) => {
        tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
        const r = tx.objectStore('snapshots').getAll();
        r.onsuccess = () => res(r.result || []);
        r.onerror = () => rej(r.error);
      });
      return all.filter((x) => x && x.scope === 'global').sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 5);
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}


async function deleteGlobalSnapshot(snapId) {
  const db = await openSnapDB();
  try {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').delete(snapId);
    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error || new Error('IndexedDB transaction error'));
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function restoreGlobalSnapshot(snapId) {
  const ctx = getSTContext();
  const es = ctx?.extensionSettings;
  if (!es) throw new Error('无法访问酒馆全局配置');
  const db = await openSnapDB();
  let rec = null;
  try {
    const tx = db.transaction('snapshots', 'readonly');
    rec = await new Promise((res, rej) => {
      tx.onabort = () => rej(tx.error || new Error('IndexedDB transaction aborted'));
      const r = tx.objectStore('snapshots').get(snapId);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  } finally {
    db.close();
  }
  if (!rec || !rec.data) throw new Error('未找到对应的全局快照');

  if (Array.isArray(rec.data.regex)) {
    es.regex = JSON.parse(JSON.stringify(rec.data.regex));
  }
  const { holder, key, viaApi, list } = getGlobalScriptsContainer(ctx);
  if (Array.isArray(rec.data.scripts) && JSON.stringify(list) !== JSON.stringify(rec.data.scripts)) {
    const scripts = JSON.parse(JSON.stringify(rec.data.scripts));
    if (holder && key) holder[key] = scripts;
    else if (viaApi && getHelperApiFn('replaceScriptTrees')) {
      await getHelperApiFn('replaceScriptTrees')(scripts, { type: 'global' });
    } else throw new Error('无法访问全局脚本写入接口');
  }
  await ctx.saveSettingsDebounced?.();
  return rec;
}

// ==================== 受控全局写入引擎（代码层防越线硬拦截） ====================
async function applyGlobalOperations(globalOps = [], auth = {}, beforeWrite = null) {
  const list = Array.isArray(globalOps) ? globalOps : [];
  if (list.length === 0) return { applied: 0, blocked: [], snapshotId: '' };

  const ctx = getSTContext();
  const es = ctx?.extensionSettings;
  if (!es) throw new Error('当前环境无法访问酒馆全局设置');

  const authRegexSet = new Set(Array.isArray(auth.regexIds) ? auth.regexIds : []);
  const authScriptSet = new Set(Array.isArray(auth.scriptIds) ? auth.scriptIds : []);
  const snap = await saveGlobalSnapshot(`应用 ${list.length} 项全局改动前`);
  if (beforeWrite) await beforeWrite(snap.id);

  let applied = 0;
  const blocked = [];

  for (const op of list) {
    const target = String(op.target || '').toLowerCase();
    const action = String(op.action || 'create').toLowerCase();

    if (target === 'global_regex') {
      if (!Array.isArray(es.regex)) es.regex = [];
      const rawName = String(op.scriptName || op.name || '').trim();
      const targetId = String(op.id || '').trim();

      if (action === 'create') {
        const repCode = String(op.replaceString || '');
        const rxDanger = checkDangerousCode(repCode);
        if (rxDanger) {
          blocked.push(`硬拦截：全局正则「${rawName || '全局美化正则'}」${rxDanger}`);
          continue;
        }
        const finalName = rawName.includes(MOKA_OWNED_MARKER) ? rawName : `${MOKA_OWNED_MARKER} ${rawName || '全局美化正则'}`;
        es.regex.push({
          id: `moka_grx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          scriptName: finalName,
          findRegex: String(op.findRegex || ''),
          replaceString: repCode,
          trimStrings: Array.isArray(op.trimStrings) ? op.trimStrings : [],
          placement: Array.isArray(op.placement) && op.placement.length > 0 ? op.placement : [2],
          disabled: Boolean(op.disabled),
          markdownOnly: op.markdownOnly !== undefined ? Boolean(op.markdownOnly) : true,
          promptOnly: Boolean(op.promptOnly),
          runOnEdit: op.runOnEdit !== undefined ? Boolean(op.runOnEdit) : true,
          substituteRegex: Number(op.substituteRegex) || 0,
          minDepth: op.minDepth ?? null,
          maxDepth: op.maxDepth ?? null,
        });
        applied++;
      } else {
        const idx = es.regex.findIndex((r, i) => (targetId && String(r.id || `grx_${i}`) === targetId) || (rawName && r.scriptName === rawName));
        if (idx < 0) {
          blocked.push(`未找到目标全局正则「${rawName || targetId}」`);
          continue;
        }
        const cur = es.regex[idx];
        const curId = String(cur.id || `grx_${idx}`);
        const lock = isProtectedGlobalItem(cur.scriptName, cur.replaceString, 'regex', curId);
        if (lock.locked) {
          blocked.push(`硬拦截：全局正则「${cur.scriptName}」属于受保护项（${lock.reason}）`);
          continue;
        }
        if (!isMokaOwned(cur.scriptName, cur.replaceString) && !authRegexSet.has(curId) && !auth.confirmed) {
          blocked.push(`硬拦截：全局正则「${cur.scriptName}」未被手动勾选授权，禁止 AI 越权修改`);
          continue;
        }
        if (action === 'delete') {
          blocked.push(`已禁止删除全局正则「${cur.scriptName}」，请到酒馆原生界面手动删除`);
          continue;
        } else if (action === 'toggle') {
          cur.disabled = op.disabled !== undefined ? Boolean(op.disabled) : (op.enabled !== undefined ? !Boolean(op.enabled) : !Boolean(cur.disabled));
          applied++;
        } else if (action === 'update' || action === 'replace') {
          if (op.replaceString !== undefined) {
            const rxDanger = checkDangerousCode(String(op.replaceString));
            if (rxDanger) {
              blocked.push(`硬拦截：全局正则「${cur.scriptName}」${rxDanger}`);
              continue;
            }
          }
          if (op.findRegex !== undefined) cur.findRegex = String(op.findRegex);
          if (op.replaceString !== undefined) cur.replaceString = String(op.replaceString);
          if (op.disabled !== undefined) cur.disabled = Boolean(op.disabled);
          if (Array.isArray(op.placement)) cur.placement = op.placement;
          applied++;
        } else if (action === 'append' || action === 'prepend') {
          const frag = String(op.replaceString ?? op.content ?? '');
          const fragDanger = checkDangerousCode(frag);
          if (fragDanger) {
            blocked.push(`硬拦截：全局正则「${cur.scriptName}」新增片段${fragDanger}`);
            continue;
          }
          const combined = action === 'append'
            ? `${String(cur.replaceString || '')}
${frag}`
            : `${frag}
${String(cur.replaceString || '')}`;
          const combinedDanger = checkDangerousCode(combined);
          if (combinedDanger) {
            blocked.push(`硬拦截：全局正则「${cur.scriptName}」合并后${combinedDanger}`);
            continue;
          }
          cur.replaceString = combined;
          if (op.disabled !== undefined) cur.disabled = Boolean(op.disabled);
          applied++;
        } else if (action === 'patch' && Array.isArray(op.patches)) {
          let rxFragDanger = null;
          for (const pt of op.patches) {
            const d = checkDangerousCode(String(pt?.replace ?? ''));
            if (d) { rxFragDanger = d; break; }
          }
          if (rxFragDanger) {
            blocked.push(`硬拦截：全局正则「${cur.scriptName}」补丁片段${rxFragDanger}`);
            continue;
          }
          let s = String(cur.replaceString || '');
          let rxPatchHit = 0;
          for (const pt of op.patches) {
            if (pt?.find && s.includes(pt.find)) {
              const nextS = s.replace(pt.find, () => String(pt.replace ?? ''));
              if (nextS !== s) rxPatchHit++;
              s = nextS;
            }
          }
          if (rxPatchHit === 0) {
            blocked.push(`全局正则「${cur.scriptName}」补丁未命中任何片段，已跳过`);
            continue;
          }
          const rxDanger = checkDangerousCode(s);
          if (rxDanger) {
            blocked.push(`硬拦截：全局正则「${cur.scriptName}」补丁后${rxDanger}`);
            continue;
          }
          cur.replaceString = s;
          applied++;
        }
      }
    } else if (target === 'global_script') {
      const container = getGlobalScriptsContainer(ctx);
      if ((!container.holder || !container.key) && !container.viaApi) {
        blocked.push('当前酒馆未暴露可直写的全局脚本接口，请直接点旁边的「📥 下载脚本 (.json)」并在酒馆助手里手动导入');
        continue;
      }
      const listArr = container.viaApi ? [...container.list] : container.holder[container.key];
      const rawName = String(op.name || '').trim();
      const targetId = String(op.id || '').trim();
      const code = String(op.content || '');

      const danger = checkDangerousCode(code);
      if (danger) {
        blocked.push(`硬拦截：全局脚本「${rawName}」${danger}`);
        continue;
      }

      if (action === 'create') {
        const finalName = rawName.includes(MOKA_OWNED_MARKER) ? rawName : `${MOKA_OWNED_MARKER} ${rawName || '自定义全局脚本'}`;
        listArr.push({
          type: 'script',
          id: `moka_gsc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          name: finalName,
          content: code,
          info: String(op.info || '由幕后工坊统筹创建'),
          enabled: op.enabled !== false,
          button: { enabled: false, buttons: [] },
          data: {},
        });
        if (container.viaApi) {
          const repTrees = getHelperApiFn('replaceScriptTrees');
          if (repTrees) await Promise.resolve(repTrees(listArr, { type: 'global' }));
        }
        applied++;
      } else {
        const idx = listArr.findIndex((s, i) => (targetId && String(s.id || `gsc_${i}`) === targetId) || (rawName && s.name === rawName));
        if (idx < 0) {
          blocked.push(`未找到目标全局脚本「${rawName || targetId}」`);
          continue;
        }
        const cur = listArr[idx];
        const curId = String(cur.id || `gsc_${idx}`);
        const lock = isProtectedGlobalItem(cur.name, cur.content, 'script', curId);
        if (lock.locked) {
          blocked.push(`硬拦截：全局脚本「${cur.name}」${lock.reason}`);
          continue;
        }
        if (!isMokaOwned(cur.name, cur.content) && !authScriptSet.has(curId) && !auth.confirmed) {
          blocked.push(`硬拦截：全局脚本「${cur.name}」未被手动勾选授权，禁止 AI 越权修改`);
          continue;
        }
        if (action === 'delete') {
          blocked.push(`已禁止删除全局脚本「${cur.name}」，请到酒馆原生界面手动删除`);
          continue;
        } else if (action === 'toggle') {
          cur.enabled = op.enabled !== undefined ? Boolean(op.enabled) : (op.disabled !== undefined ? !Boolean(op.disabled) : !Boolean(cur.enabled));
          applied++;
        } else if (action === 'update' || action === 'replace') {
          cur.content = code;
          if (op.enabled !== undefined) cur.enabled = Boolean(op.enabled);
          applied++;
        } else if (action === 'append' || action === 'prepend') {
          const combined = action === 'append'
            ? `${String(cur.content || '')}
${code}`
            : `${code}
${String(cur.content || '')}`;
          const combinedDanger = checkDangerousCode(combined);
          if (combinedDanger) {
            blocked.push(`硬拦截：全局脚本「${cur.name}」合并后${combinedDanger}`);
            continue;
          }
          cur.content = combined;
          if (op.enabled !== undefined) cur.enabled = Boolean(op.enabled);
          applied++;
        } else if (action === 'patch' && Array.isArray(op.patches)) {
          let fragDanger = null;
          for (const pt of op.patches) {
            const d = checkDangerousCode(String(pt?.replace ?? ''));
            if (d) { fragDanger = d; break; }
          }
          if (fragDanger) {
            blocked.push(`硬拦截：全局脚本「${cur.name}」补丁片段${fragDanger}`);
            continue;
          }
          let s = String(cur.content || '');
          let patchHit = 0;
          for (const pt of op.patches) {
            if (pt?.find && s.includes(pt.find)) {
              const nextS = s.replace(pt.find, () => String(pt.replace ?? ''));
              if (nextS !== s) patchHit++;
              s = nextS;
            }
          }
          if (patchHit === 0) {
            blocked.push(`全局脚本「${cur.name}」补丁未命中任何片段，已跳过`);
            continue;
          }
          const d2 = checkDangerousCode(s);
          if (d2) {
            blocked.push(`硬拦截：全局脚本「${cur.name}」补丁后${d2}`);
            continue;
          }
          cur.content = s;
          applied++;
        }
        if (container.viaApi) {
          const repTrees = getHelperApiFn('replaceScriptTrees');
          if (repTrees) await Promise.resolve(repTrees(listArr, { type: 'global' }));
        }
      }
    } else {
      blocked.push(`不支持的全局操作目标：${target}`);
    }
  }

  if (applied > 0) {
    try { ctx.saveSettingsDebounced?.(); } catch {}
    // 尝试自动触发当前聊天重绘，让刚写入的全局正则/脚本立刻在屏幕上生效
    try {
      if (typeof ctx.reloadCurrentChat === 'function') {
        Promise.resolve(ctx.reloadCurrentChat()).catch(() => {});
      }
    } catch {}
  }

  return { applied, blocked, snapshotId: snap.id };
}

/**
 * 将 AI 返回的 exportFiles 打包成可下载文件（支持酒馆助手一键导入 .json / ST 正则 .json / 纯源码文件）
 */
function downloadExportArtifact(fileOp) {
  const topDoc = getTopWin().document;
  const ftype = String(fileOp.fileType || 'tavern_helper_script').toLowerCase();
  const baseName = String(fileOp.fileName || fileOp.name || '幕后工坊导出脚本').replace(/[\\/:*?"<>|]+/g, '_').trim();
  const content = String(fileOp.content || '');

  let outText = content;
  let outName = baseName;
  let mime = 'application/json;charset=utf-8';

  if (ftype === 'tavern_helper_script') {
    const danger = checkDangerousCode(content);
    if (danger) throw new Error(danger);
    const scriptName = String(fileOp.name || baseName.replace(/\.json$/i, '')).trim();
    const finalName = scriptName.includes(MOKA_OWNED_MARKER) ? scriptName : `${MOKA_OWNED_MARKER} ${scriptName}`;
    const pkg = {
      type: 'script',
      id: `moka_exp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: finalName,
      content,
      info: String(fileOp.info || '由幕后工坊统筹生成的酒馆助手独立脚本，可在酒馆助手中直接导入。'),
      enabled: true,
      button: { enabled: false, buttons: [] },
      data: {},
    };
    outText = JSON.stringify(pkg, null, 2);
    if (!/\.json$/i.test(outName)) outName += '_酒馆助手导入.json';
  } else if (ftype === 'regex_json') {
    const rxDanger = checkDangerousCode(String(fileOp.replaceString ?? content));
    if (rxDanger) throw new Error(rxDanger);
    const rxObj = {
      id: `moka_rx_${Date.now().toString(36)}`,
      scriptName: String(fileOp.name || baseName.replace(/\.json$/i, '')),
      findRegex: String(fileOp.findRegex || ''),
      replaceString: String(fileOp.replaceString ?? content),
      trimStrings: [],
      placement: Array.isArray(fileOp.placement) ? fileOp.placement : [2],
      disabled: false,
      markdownOnly: true,
      promptOnly: false,
      runOnEdit: true,
      substituteRegex: 0,
      minDepth: null,
      maxDepth: null,
    };
    outText = JSON.stringify(rxObj, null, 2);
    if (!/\.json$/i.test(outName)) outName += '_正则导入.json';
  } else {
    mime = 'text/plain;charset=utf-8';
  }

  const blob = new Blob([outText], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = topDoc.createElement('a');
  a.href = url;
  a.download = outName;
  topDoc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return outName;
}
