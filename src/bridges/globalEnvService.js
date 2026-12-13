  // ===== src/globalEnvService.js =====
/**
 * 魔卡工坊 · 专家模式全局环境扫描、权限防越线铁闸、全局快照与脚本导出引擎 (v0.5.0)
 * - 双区环境扫描：分区一（当前角色卡绑定正则/脚本/世界书）+ 分区二（全局独立插件只读 / 全局正则与轻量脚本勾选授权 / 正文预设只读）
 * - 硬编码禁区保护：智绘姬、神谕、ACU 数据库、魔卡工坊自身、酒馆助手本体及 >30KB 未归属大型脚本一律锁死禁改
 * - 写入全局正则/脚本前强制拍「全局资产快照」存入 IndexedDB，随时一键回滚
 * - 支持将 AI 产出的独立脚本自动封包为「酒馆助手一键导入 .json」供玩家下载安装
 */




const MOKA_OWNED_MARKER = '[魔卡工坊]';
const LARGE_SCRIPT_LOCK_BYTES = 30 * 1024;

const PROTECTED_PLUGIN_RE = /(同人套皮|st-tongren-taopi|ACU|数据库|智绘姬|神谕|酒馆助手|TavernHelper|JS-Slash-Runner|MVU|可视化前端|st-memory|prompt-inspector|ST-Prompt-Template|Prompt[\s_-]?Template|提示词模板)/i;
const DANGEROUS_CODE_RE = /\b(localStorage\s*\.\s*clear|sessionStorage\s*\.\s*clear|indexedDB\s*\.\s*deleteDatabase|document\s*\.\s*cookie\s*=|window\s*\.\s*location\s*\.\s*href\s*=)/i;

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

function checkDangerousCode(code) {
  const m = String(code || '').match(DANGEROUS_CODE_RE);
  if (!m) return null;
  return `检测到高危破坏性调用（${m[0]}），已被代码安全铁闸拦截`;
}

function isMokaSelfPlugin(name, content = '') {
  const n = String(name || '').trim();
  const c = String(content || '');
  if (/^魔卡工坊(?:\s*v[\d.]+)?$/i.test(n)) return true;
  if (c.includes('ST_Tongren_Taopi_DB_v1') || c.includes('st_tongren_taopi_cfg_v1')) return true;
  return false;
}

function isProtectedGlobalItem(name, content = '', kind = 'script') {
  const n = String(name || '');
  // 1) 魔卡工坊本体必须保护
  if (isMokaSelfPlugin(n, content)) {
    return { locked: true, reason: '魔卡工坊本体（硬锁死禁改）' };
  }
  // 2) 由魔卡工坊制作出来的产物（带 [魔卡工坊] 标记）一律不保护，方便随时修改与排错
  if (isMokaOwned(n, content)) {
    return { locked: false, reason: '' };
  }
  // 3) 第三方独立插件与 >30KB 大型成品脚本加锁保护
  if (PROTECTED_PLUGIN_RE.test(n)) {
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
  });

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
  });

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
    const bodyStr = `${r?.findRegex || ''}\n${r?.replaceString || ''}`;
    const b = byteLen(JSON.stringify(r || {}));
    const owned = isMokaOwned(name, bodyStr);
    const lock = isProtectedGlobalItem(name, bodyStr, 'regex');
    return {
      idx: i,
      id: String(r?.id || `grx_${i}`),
      name,
      enabled: !r?.disabled,
      bytes: b,
      kbStr: formatKB(b),
      ownedByMoka: owned,
      locked: lock.locked,
      lockReason: lock.reason,
      raw: r,
    };
  });

  const { list: rawGlobalScripts } = getGlobalScriptsContainer(ctx);
  const globalScripts = rawGlobalScripts.map((s, i) => {
    const name = String(s?.name || `全局脚本 #${i + 1}`);
    const content = String(s?.content || '');
    const b = byteLen(content);
    const owned = isMokaOwned(name, content);
    const lock = isProtectedGlobalItem(name, content, 'script');
    return {
      idx: i,
      id: String(s?.id || `gsc_${i}`),
      name,
      enabled: s?.enabled !== false,
      bytes: b,
      kbStr: formatKB(b),
      ownedByMoka: owned,
      locked: lock.locked,
      lockReason: lock.reason,
      raw: s,
    };
  });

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
  result.conflicts = detectEnvironmentConflicts(result);
  return result;
}

/**
 * 构建专家模式下的全局环境摘要与用户显式授权的全局正则/脚本上下文
 */

const CONFLICT_DOMAINS = [
  { id: 'think', label: '思维链/思考块', re: /(think|thinking|thought|imgthink|cot|reasoning|思维链)/i },
  { id: 'status', label: '状态栏/HUD/变量标签', re: /(status|hud|updatevariable|variables|state_box|状态栏|属性面板|数值|mvu|era)/i },
  { id: 'bubble', label: '对话引号/气泡美化', re: /(“|”|「|」|bubble|气泡|dialogue|quote)/i },
  { id: 'image', label: '图片/插图标签', re: /(<image|<img|image_gen|画图|生图|插图)/i },
  { id: 'details', label: '折叠块 details', re: /(<details|<summary)/i },
];

function extractRegexTags(rawFind) {
  const tags = new Set();
  const s = String(rawFind || '');
  const re = /<\/?([a-zA-Z][a-zA-Z0-9_-]{1,24})/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    tags.add(m[1].toLowerCase());
  }
  return tags;
}

function getDomainsForText(txt) {
  const s = String(txt || '');
  return CONFLICT_DOMAINS.filter((d) => d.re.test(s));
}

function regexRemovesOrHides(raw) {
  const rep = String(raw?.replaceString ?? '').trim();
  return rep === '' || /display\s*:\s*none/i.test(rep) || Boolean(raw?.promptOnly && rep === '');
}

/**
 * 本地零 Token 自动冲突检测：
 * 1) 角色卡局部正则 ↔ 全局正则冲突（同标签/同域重叠，或全局先一步隐藏/吞掉卡内依赖标签）
 * 2) 角色卡局部正则/脚本 ↔ 当前激活全局正文预设冲突（预设与角色卡存在同类标签/变量/思维链规则重叠）
 * 3) 全局正则内部重复冲突 & 正则语法报错
 * 4) 角色卡局部脚本 ↔ 全局第三方插件同域冲突（如 MVU/变量脚本）
 */
function detectEnvironmentConflicts(scan) {
  const conflicts = [];
  const seen = new Set();
  const push = (severity, category, pair, detail, advice) => {
    const key = `${category}|${pair}`;
    if (seen.has(key)) return;
    seen.add(key);
    conflicts.push({ severity, category, pair, detail, advice });
  };

  const cardRx = (scan?.cardAssets?.regexes || []).filter((r) => r.enabled);
  const cardSc = (scan?.cardAssets?.scripts || []).filter((s) => s.enabled);
  const globRx = (scan?.globalAssets?.allGlobalRegexes || []).filter((r) => r.enabled);
  const lockedPlugins = scan?.globalAssets?.lockedPlugins || [];
  const preset = scan?.globalAssets?.mainPreset || {};

  // 1) 正则语法异常检查（局部 + 全局）
  for (const r of [...cardRx, ...globRx]) {
    const f = String(r.raw?.findRegex || '').trim();
    if (!f) continue;
    try {
      const m = f.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
      if (m) new RegExp(m[1], m[2]);
      else new RegExp(f);
    } catch (err) {
      push('high', '正则语法错误', `${r.name}`, `无法编译正则：${err?.message || err}`, '建议禁用或切换到「统筹 / 质检」排查修复该正则语法');
    }
  }

  // 2) 角色卡局部正则 ↔ 全局正则冲突
  for (const cr of cardRx) {
    const cFind = String(cr.raw?.findRegex || '');
    const cTags = extractRegexTags(cFind);
    const cDomains = getDomainsForText(`${cr.name} ${cFind}`);

    for (const gr of globRx) {
      const gFind = String(gr.raw?.findRegex || '');
      const gTags = extractRegexTags(gFind);
      const gDomains = getDomainsForText(`${gr.name} ${gFind}`);

      const sharedTags = Array.from(cTags).filter((t) => gTags.has(t));
      if (sharedTags.length > 0) {
        const gHides = regexRemovesOrHides(gr.raw);
        push(
          'high',
          '卡内正则 ↔ 全局正则',
          `卡内《${cr.name}》 ↔ 全局《${gr.name}》`,
          `双方同时匹配标签 <${sharedTags.join('>、<')}>${gHides ? '，且全局正则会隐藏或清空该标签，可能导致卡内美化/状态栏不显示' : '，可能互相覆盖或重复渲染'}`,
          `建议先在酒馆全局正则中暂时关闭《${gr.name}》测试，或调整其中一条的匹配标签`,
        );
        continue;
      }

      const sharedDom = cDomains.filter((d) => gDomains.some((gd) => gd.id === d.id));
      if (sharedDom.length > 0) {
        push(
          'warn',
          '卡内正则 ↔ 全局正则',
          `卡内《${cr.name}》 ↔ 全局《${gr.name}》`,
          `双方均同时启用且作用于「${sharedDom.map((d) => d.label).join('、')}」，叠加运行可能引发排版错位或内容被吞`,
          `若出现显示异常，建议先手动关闭全局《${gr.name}》排查`,
        );
      }
    }
  }

  // 3) 角色卡局部正则/脚本 ↔ 当前激活全局正文预设冲突
  if (preset.available && preset.preview) {
    const presetTags = extractRegexTags(preset.preview);
    const presetDomains = getDomainsForText(preset.preview);

    for (const cr of cardRx) {
      const cFind = String(cr.raw?.findRegex || '');
      const cTags = extractRegexTags(cFind);
      const cDomains = getDomainsForText(`${cr.name} ${cFind}`);
      const overlapTags = Array.from(cTags).filter((t) => presetTags.has(t));

      if (overlapTags.length > 0) {
        push(
          'warn',
          '卡内正则 ↔ 正文预设',
          `卡内《${cr.name}》 ↔ 预设《${preset.name}》`,
          `角色卡局部正则与当前正文预设均涉及 <${overlapTags.join('>、<')}> 标签规则，需确认格式定义是否一致`,
          '若掉状态栏或标签外露，可勾选下方「允许 AI 只读查看正文预设」让「统筹 / 质检」对比排查',
        );
      } else if (cDomains.some((d) => d.id === 'status' || d.id === 'think') && presetDomains.some((pd) => cDomains.some((cd) => cd.id === pd.id))) {
        const hit = cDomains.filter((d) => (d.id === 'status' || d.id === 'think') && presetDomains.some((pd) => pd.id === d.id));
        push(
          'warn',
          '卡内正则 ↔ 正文预设',
          `卡内《${cr.name}》 ↔ 预设《${preset.name}》`,
          `角色卡与正文预设均包含「${hit.map((x) => x.label).join('、')}」相关规则，偶发格式打架`,
          '如遇输出格式异常，可勾选只读正文预设让 AI 检查是否需要关闭预设里的对应条目',
        );
      }
    }
  }

  // 4) 全局正则内部互相冲突（同标签被多条启用的全局正则重复处理）
  for (let i = 0; i < globRx.length; i++) {
    const a = globRx[i];
    const aTags = extractRegexTags(a.raw?.findRegex || '');
    for (let j = i + 1; j < globRx.length; j++) {
      const b = globRx[j];
      const bTags = extractRegexTags(b.raw?.findRegex || '');
      const shared = Array.from(aTags).filter((t) => bTags.has(t));
      if (shared.length > 0) {
        push(
          'warn',
          '全局正则内部冲突',
          `全局《${a.name}》 ↔ 全局《${b.name}》`,
          `两条已启用的全局正则同时匹配 <${shared.join('>、<')}>，后执行者可能覆盖前者`,
          '如非刻意串联，建议关闭其中一条',
        );
      }
    }
  }

  // 5) 角色卡局部脚本 ↔ 全局第三方插件同域冲突（如 MVU/变量脚本）
  for (const cs of cardSc) {
    const csTxt = `${cs.name} ${String(cs.raw?.content || '').slice(0, 2000)}`;
    if (/(mvu|UpdateVariable|stat_data)/i.test(csTxt)) {
      const mvuPlug = lockedPlugins.find((p) => /mvu/i.test(p.name));
      if (mvuPlug) {
        push(
          'warn',
          '卡内脚本 ↔ 全局插件',
          `卡内脚本《${cs.name}》 ↔ 全局插件《${mvuPlug.name}》`,
          '当前卡自带 MVU/变量脚本，同时检测到全局已装 MVU 扩展，通常协同工作，但版本不一致时可能引发变量重复更新',
          '如遇数值错乱，可切换到「质检」结合只读诊断检查版本兼容性',
        );
      }
    }
  }

  return conflicts.slice(0, 16);
}

function buildGlobalAuthorizedContext(scan, auth = {}) {
  if (!scan) return '';
  const authRegexSet = new Set(Array.isArray(auth.regexIds) ? auth.regexIds : []);
  const authScriptSet = new Set(Array.isArray(auth.scriptIds) ? auth.scriptIds : []);
  const includePreset = Boolean(auth.includeMainPreset);

  const lines = [];
  lines.push('=== 酒馆环境双区体检摘要（供统筹与质检排雷参考） ===');
  lines.push(`[分区一·当前角色卡] ${scan.cardAssets.cardName} | 局部正则 ${scan.cardAssets.regexes.length} 条 | 局部脚本 ${scan.cardAssets.scripts.length} 个 | 绑定世界书「${scan.cardAssets.boundBook || '无'}」(${scan.cardAssets.boundBookEntries}条, ${scan.cardAssets.boundBookKb}) | 聊天变量 ${scan.cardAssets.varsKb}`);
  lines.push(`[分区二·全局只读保护插件(${scan.globalAssets.lockedPlugins.length}个，严禁修改)] ${scan.globalAssets.lockedPlugins.slice(0, 18).map((p) => `${p.name}(${p.kbStr})`).join('、') || '无'}`);
  lines.push(`[分区二·全局可授权资产] 全局正则 ${scan.globalAssets.editableRegexes.length} 条（本次已授权 ${authRegexSet.size} 条） | 轻量全局脚本 ${scan.globalAssets.editableScripts.length} 个（本次已授权 ${authScriptSet.size} 个）`);
  lines.push(`[分区二·当前全局正文预设（严格只读，严禁改写）] ${scan.globalAssets.mainPreset.name}（启用 ${scan.globalAssets.mainPreset.enabledCount}/${scan.globalAssets.mainPreset.promptCount} 条，约 ${scan.globalAssets.mainPreset.kbStr}）`);
  if (Array.isArray(scan.conflicts) && scan.conflicts.length > 0) {
    lines.push(`[⚡ 自动冲突检测结果（共发现 ${scan.conflicts.length} 项潜在冲突，回复时请优先提醒用户）]`);
    scan.conflicts.forEach((c, idx) => {
      lines.push(`  ${idx + 1}. [${c.severity === 'high' ? '高危' : '提示'} · ${c.category}] ${c.pair}：${c.detail}（建议：${c.advice}）`);
    });
  } else {
    lines.push('[⚡ 自动冲突检测结果] 暂未检测到明显的正则/脚本/预设冲突。');
  }

  const pickedRx = scan.globalAssets.editableRegexes.filter((r) => authRegexSet.has(r.id));
  if (pickedRx.length > 0) {
    lines.push('\n--- [用户显式授权读写的全局正则] ---');
    for (const r of pickedRx) {
      lines.push(`[global_regex id="${r.id}"] scriptName="${r.name}" | enabled=${r.enabled} | size=${r.kbStr}`);
      lines.push(`findRegex: ${r.raw?.findRegex || ''}`);
      lines.push(`replaceString:\n${r.raw?.replaceString || ''}`);
    }
  }

  const pickedSc = scan.globalAssets.editableScripts.filter((s) => authScriptSet.has(s.id));
  if (pickedSc.length > 0) {
    lines.push('\n--- [用户显式授权读写的全局轻量脚本] ---');
    for (const s of pickedSc) {
      lines.push(`[global_script id="${s.id}"] name="${s.name}" | enabled=${s.enabled} | size=${s.kbStr}`);
      lines.push(`content:\n${String(s.raw?.content || '').slice(0, 28000)}`);
    }
  }

  if (includePreset && scan.globalAssets.mainPreset.available) {
    lines.push('\n--- [当前全局正文预设内容（仅只读排雷参考，严禁尝试修改或覆盖）] ---');
    lines.push(scan.globalAssets.mainPreset.preview);
  }

  return lines.join('\n');
}

// ==================== 全局资产快照保险箱 (IndexedDB) ====================
function openSnapDB() {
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
        ensureLocalDBStores(db);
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
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地数据库失败'));
    req.onblocked = () => reject(new Error('打开本地数据库被阻塞'));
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
  } catch {}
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
  const { holder, key } = getGlobalScriptsContainer(ctx);
  if (holder && key && Array.isArray(rec.data.scripts)) {
    holder[key] = JSON.parse(JSON.stringify(rec.data.scripts));
  }
  try { ctx.saveSettingsDebounced?.(); } catch {}
  return rec;
}

// ==================== 受控全局写入引擎（代码层防越线硬拦截） ====================
async function applyGlobalOperations(globalOps = [], auth = {}) {
  const list = Array.isArray(globalOps) ? globalOps : [];
  if (list.length === 0) return { applied: 0, blocked: [], snapshotId: '' };

  const ctx = getSTContext();
  const es = ctx?.extensionSettings;
  if (!es) throw new Error('当前环境无法访问酒馆全局设置');

  const authRegexSet = new Set(Array.isArray(auth.regexIds) ? auth.regexIds : []);
  const authScriptSet = new Set(Array.isArray(auth.scriptIds) ? auth.scriptIds : []);
  const snap = await saveGlobalSnapshot(`应用 ${list.length} 项全局改动前`);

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
        const finalName = rawName.includes(MOKA_OWNED_MARKER) ? rawName : `${MOKA_OWNED_MARKER} ${rawName || '全局美化正则'}`;
        es.regex.push({
          id: `moka_grx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          scriptName: finalName,
          findRegex: String(op.findRegex || ''),
          replaceString: String(op.replaceString || ''),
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
        const lock = isProtectedGlobalItem(cur.scriptName, cur.replaceString, 'regex');
        if (lock.locked) {
          blocked.push(`硬拦截：全局正则「${cur.scriptName}」属于受保护项（${lock.reason}）`);
          continue;
        }
        if (!isMokaOwned(cur.scriptName, cur.replaceString) && !authRegexSet.has(curId)) {
          blocked.push(`硬拦截：全局正则「${cur.scriptName}」未被手动勾选授权，禁止 AI 越权修改`);
          continue;
        }
        if (action === 'delete') {
          es.regex.splice(idx, 1);
          applied++;
        } else if (action === 'update') {
          if (op.findRegex !== undefined) cur.findRegex = String(op.findRegex);
          if (op.replaceString !== undefined) cur.replaceString = String(op.replaceString);
          if (op.disabled !== undefined) cur.disabled = Boolean(op.disabled);
          if (Array.isArray(op.placement)) cur.placement = op.placement;
          applied++;
        } else if (action === 'patch' && Array.isArray(op.patches)) {
          let s = String(cur.replaceString || '');
          for (const pt of op.patches) {
            if (pt?.find && s.includes(pt.find)) s = s.replace(pt.find, String(pt.replace ?? ''));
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
        const lock = isProtectedGlobalItem(cur.name, cur.content, 'script');
        if (lock.locked) {
          blocked.push(`硬拦截：全局脚本「${cur.name}」${lock.reason}`);
          continue;
        }
        if (!isMokaOwned(cur.name, cur.content) && !authScriptSet.has(curId)) {
          blocked.push(`硬拦截：全局脚本「${cur.name}」未被手动勾选授权，禁止 AI 越权修改`);
          continue;
        }
        if (action === 'delete') {
          listArr.splice(idx, 1);
          applied++;
        } else if (action === 'update') {
          cur.content = code;
          if (op.enabled !== undefined) cur.enabled = Boolean(op.enabled);
          applied++;
        } else if (action === 'patch' && Array.isArray(op.patches)) {
          let s = String(cur.content || '');
          for (const pt of op.patches) {
            if (pt?.find && s.includes(pt.find)) s = s.replace(pt.find, String(pt.replace ?? ''));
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
  const baseName = String(fileOp.fileName || fileOp.name || '魔卡工坊导出脚本').replace(/[\\/:*?"<>|]+/g, '_').trim();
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
