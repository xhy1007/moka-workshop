// ===== src/contextCollector.js =====
/**
 * 上下文采集层：
 * 1) 当前角色卡基础信息
 * 2) 目标套皮资料库（已有条目与已占用的 ctag 清单）
 * 3) 用户勾选的世界书与具体条目（支持按书全选或按条目精准勾选，勾选的都会发给 AI）
 * 4) 可选附带当前聊天上下文楼层（不附带 / 最近 N 层 / 指定区间 #a-#b，自动清洗思维链与 HTML）
 */


function stripXmlTagBlocksLinearForChat(input, tagSet, stripUnclosedSet = null) {
  const s = String(input || '');
  if (!s || s.indexOf('<') === -1) return s;
  const hasAnyClose = s.indexOf('</') !== -1;
  if (!hasAnyClose && !stripUnclosedSet) return s;
  const tagRe = /<(\/?)([A-Za-z0-9_-]+)(?:\s[^>]*)?>/g;
  const out = [];
  const stackNames = [];
  const stackPos = [];
  let cursor = 0;
  let m;
  while ((m = tagRe.exec(s)) !== null) {
    const isClose = m[1] === '/';
    const name = m[2].toLowerCase();
    if (!tagSet.has(name)) continue;
    if (!isClose) {
      if (!hasAnyClose) {
        if (stripUnclosedSet && stripUnclosedSet.has(name)) {
          out.push(s.slice(cursor, m.index), ' ');
          return out.join('');
        }
        continue;
      }
      if (stackNames.length === 0) {
        out.push(s.slice(cursor, m.index));
      }
      stackNames.push(name);
      stackPos.push(m.index);
    } else if (stackNames.length > 0) {
      const matchIdx = stackNames.lastIndexOf(name);
      if (matchIdx !== -1) {
        stackNames.length = matchIdx;
        stackPos.length = matchIdx;
        if (stackNames.length === 0) {
          out.push(' ');
          cursor = m.index + m[0].length;
        }
      }
    }
  }
  if (stackNames.length === 0) {
    out.push(s.slice(cursor));
  } else {
    let unclosedIdx = -1;
    if (stripUnclosedSet) {
      for (let i = 0; i < stackNames.length; i++) {
        if (stripUnclosedSet.has(stackNames[i])) {
          unclosedIdx = i;
          break;
        }
      }
    }
    if (unclosedIdx !== -1) {
      if (stackPos[unclosedIdx] > stackPos[0]) {
        out.push(s.slice(stackPos[0], stackPos[unclosedIdx]));
      }
      out.push(' ');
    } else {
      out.push(s.slice(stackPos[0]));
    }
  }
  return out.join('');
}

const CHAT_COT_TAG_SET = new Set([
  'think', 'thinking', 'thought', 'thought_process', 'reasoning', 'cot',
  'scratchpad', 'antthinking', 'reflection', 'inner_thought', 'planning',
  'plan', 'analysis', 'dm_set', 'ooc', 'meta',
]);
const CHAT_UNCLOSED_COT_TAG_SET = new Set(['think', 'thinking', 'thought', 'antthinking']);
const CHAT_DECOR_TAG_SET = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'head', 'details', 'table',
  'images', 'image', 'updatevariable', 'variable_update', 'status_block', 'status', 'statusbar',
  'status_bar', 'stats', 'stat', 'panel', 'hud', 'state', 'mvu', 'era', 'vars', 'variables', 'ui',
  'card', 'infobox', 'summary_panel', 'tableedit', 'table_edit', 'acu_table',
]);

function cleanChatText(raw, customStripTags = '') {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw;
  // 1) 思维链与规划块（O(N) 线性扫描，彻底消除未闭合 <think>/<thought> 二次方 ReDoS）
  s = stripXmlTagBlocksLinearForChat(s, CHAT_COT_TAG_SET, CHAT_UNCLOSED_COT_TAG_SET);
  // 2) 前端美化容器、代码标签及常见状态栏/面板/变量更新块（连同内部文字线性整块清除）
  s = stripXmlTagBlocksLinearForChat(s, CHAT_DECOR_TAG_SET, null);
  if (s.includes('-->')) {
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  }
  // 4) 用户自定义的额外屏蔽标签（逗号分隔）
  const extraTags = String(customStripTags || '')
    .split(/[,，\s]+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (extraTags.length > 0) {
    s = stripXmlTagBlocksLinearForChat(s, new Set(extraTags), null);
  }
  // 5) 正文中嵌入的前端美化 HTML/CSS/SVG/JS 代码块
  s = s.replace(/```(?:html|css|svg|xml|javascript|js)\b[\s\S]*?```/gi, ' ');
  // 6) 酒馆变量宏、注释宏、Markdown 图片与 Base64 数据
  s = s.replace(/\{\{\s*(?:setvar|addvar|incvar|decvar|getvar|setglobalvar|getglobalvar|\/\/)\s*::[\s\S]*?\}\}/gi, ' ');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, ' ');
  // 7) 清除剩余散落 HTML 标签壳并整理空行
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');
  s = s.replace(/[ \t\r]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

function extractChatFloors(ctxCfg) {
  const ctx = getSTContext();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  if (chat.length === 0 || ctxCfg.floorMode === 'none') {
    return { count: 0, floors: [], text: '', charCount: 0, totalFloors: chat.length };
  }

  const skipZero = ctxCfg.skipGreeting !== false && chat.length > 1;
  const shouldClean = ctxCfg.cleanText !== false;
  const picked = [];

  if (ctxCfg.floorMode === 'range') {
    const hasStart = ctxCfg.rangeStart !== '' && ctxCfg.rangeStart !== null && ctxCfg.rangeStart !== undefined && Number.isFinite(Number(ctxCfg.rangeStart));
    const hasEnd = ctxCfg.rangeEnd !== '' && ctxCfg.rangeEnd !== null && ctxCfg.rangeEnd !== undefined && Number.isFinite(Number(ctxCfg.rangeEnd));
    const a = hasStart ? Number(ctxCfg.rangeStart) : 0;
    const b = hasEnd ? Number(ctxCfg.rangeEnd) : a;
    const start = Math.max(0, Math.min(a, b));
    const end = Math.min(chat.length - 1, Math.max(0, Math.max(a, b)));
    for (let i = start; i <= end; i++) {
      if (skipZero && i === 0) continue;
      const m = chat[i];
      if (!m || m.is_system || typeof m.mes !== 'string' || !m.mes.trim()) continue;
      const body = shouldClean ? cleanChatText(m.mes, ctxCfg.customStripTags) : m.mes.trim();
      if (!body) continue;
      picked.push({ id: i, role: m.is_user ? '玩家' : (m.name || 'AI'), text: body });
    }
  } else {
    const want = Math.max(1, Number(ctxCfg.recentFloors) || 6);
    for (let i = chat.length - 1; i >= 0 && picked.length < want; i--) {
      if (skipZero && i === 0) continue;
      const m = chat[i];
      if (!m || m.is_system || typeof m.mes !== 'string' || !m.mes.trim()) continue;
      const body = shouldClean ? cleanChatText(m.mes, ctxCfg.customStripTags) : m.mes.trim();
      if (!body) continue;
      picked.unshift({ id: i, role: m.is_user ? '玩家' : (m.name || 'AI'), text: body });
    }
  }

  const text = picked.map((p) => `[第${p.id}楼 · ${p.role}]\n${p.text}`).join('\n\n');
  return {
    count: picked.length,
    floors: picked.map((p) => p.id),
    text,
    charCount: text.length,
    totalFloors: chat.length,
  };
}

function extractExistingCtagsMap(entriesMap) {
  const map = new Map();
  const addOwner = (tag, owner) => {
    const t = String(tag || '').trim().toLowerCase();
    if (!t) return;
    if (!map.has(t)) map.set(t, []);
    const arr = map.get(t);
    if (owner && !arr.includes(owner)) arr.push(owner);
  };
  for (const e of Object.values(entriesMap || {})) {
    if (!e || e.disable) continue;
    const owner = String(e.comment || `uid:${e.uid}`).trim();
    const c = String(e.content || '');
    const m1 = c.match(/(?:使用的)?套皮角色[:：][^\n]*?\(([a-z0-9_:\-/!&.'()]+)\)/i);
    if (m1 && m1[1]) addOwner(m1[1], owner);
    const m2 = c.match(/外貌\d*(?:\([^)]*\))?[:：]\s*([a-z0-9_:\-/!&.'()]+)[,，]/i);
    if (m2 && m2[1] && /[a-z]/i.test(m2[1])) addOwner(m2[1], owner);
  }
  return map;
}

function extractExistingCtagsFromEntries(entriesMap) {
  return Array.from(extractExistingCtagsMap(entriesMap).keys());
}

const PLUGIN_DATA_TITLE_PREFIX_RE = /(?:^|[\s_\-[【（(])(?:TavernDB|ACU|MVU|CustomExport|AutoSummary|MemoryBook|SummaryBook|VectorMemory|ChatMemory|LoreGen|WorldInfoGen|SmartContext|DataTable|DBExport|MemoryTable|AutoLore|MemoryVault|Chronicle)(?:$|[\s_\-\]】）)])/i;
const PLUGIN_DATA_TABLE_TITLE_RE = /(?:重要角色表|人物表|角色表|事件表|纪事表|剧情总结|记忆总结|摘要表|状态表|关系表|物品表|地点表|任务表|世界表|履历表|对话摘要|楼层总结|阶段总结|自动记忆|自动总结|剧情归档|数据表)(?:\s*[-_#（(]?\s*\d+\s*[）)]?)?$/i;
const PLUGIN_DATA_NUM_TITLE_RE = /(?:summary|memory|export|table|archive|chronicle|log|record|db|data)[-_#\s]+\d+$/i;

function isPluginDataLoreEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const title = String(entry.comment || '').trim();
  const content = String(entry.content || '').trim();

  if (title) {
    if (PLUGIN_DATA_TITLE_PREFIX_RE.test(title)) return true;
    if (PLUGIN_DATA_TABLE_TITLE_RE.test(title)) return true;
    if (PLUGIN_DATA_NUM_TITLE_RE.test(title)) return true;
  }

  if (!content) return false;

  // 1) 管道符表格/数据库行（如 |周明|男/29|...|离场|...| 或 Markdown 表格）
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (content.startsWith('|')) {
    const pipeCount = (content.match(/\|/g) || []).length;
    if (pipeCount >= 5) return true;
  }
  if (/(?:^|\n)\s*\|?\s*:?-{3,}:?\s*\|/.test(content)) return true;
  const pipeLines = lines.filter((l) => l.startsWith('|') && (l.match(/\|/g) || []).length >= 3);
  if (pipeLines.length >= 3) return true;

  // 2) 纯 JSON / 数组 / 变量初始化块（非自然语言人物设定）
  if ((content.startsWith('{') && content.endsWith('}')) || (content.startsWith('[') && content.endsWith(']'))) {
    if (/"[^"\n]{1,40}"\s*:/.test(content)) return true;
  }
  if (/(?:^|\n)\s*(?:@@initial_variables|\[InitialVariables\])/i.test(content)) return true;

  return false;
}

async function collectFullContext(cfg, opts = {}) {
  const ctxCfg = cfg.context || {};
  const charInfo = getCurrentCharInfo();
  const targetBook = getDefaultTargetBookName(cfg.ui?.targetBookOverride);
  const allBooks = await listWorldbookNames();
  const targetExists = Boolean(targetBook && allBooks.includes(targetBook));

  const sections = [];
  sections.push(`当前角色卡名：${charInfo.name || '（未打开角色卡）'}`);
  sections.push(`原角色卡绑定世界书：${charInfo.boundBook || '（无）'}`);
  sections.push(`目标资料库名：${targetBook || '（请在界面指定或打开角色卡）'}（${targetExists ? '已存在' : '尚未创建，应用改动时将自动新建'}）`);

  // 1. 角色卡基础设定（含本体 6 大字段，供策划工作台直改与局部 patch）
  if (ctxCfg.includeCharCard !== false && charInfo.char) {
    const ch = charInfo.char;
    const desc = String(ch.description || ch.data?.description || '').trim();
    const pers = String(ch.personality || ch.data?.personality || '').trim();
    const scen = String(ch.scenario || ch.data?.scenario || '').trim();
    const firstMes = String(ch.first_mes || ch.data?.first_mes || '').trim();
    const mesEx = String(ch.mes_example || ch.data?.mes_example || '').trim();
    const altGreetings = Array.isArray(ch.data?.alternate_greetings)
      ? ch.data.alternate_greetings
      : (Array.isArray(ch.alternate_greetings) ? ch.alternate_greetings : []);
    const cardParts = [];
    if (desc) cardParts.push(`[field:description] 描述：\n${desc}`);
    if (pers) cardParts.push(`[field:personality] 性格：\n${pers}`);
    if (scen) cardParts.push(`[field:scenario] 场景：\n${scen}`);
    if (firstMes) cardParts.push(`[field:first_mes] 开场白：\n${firstMes}`);
    if (mesEx) cardParts.push(`[field:mes_example] 对话示例：\n${mesEx}`);
    if (altGreetings.length > 0) {
      const agLines = altGreetings.map((g, i) => `  - [index:${i}] ${String(g || '').trim()}`);
      cardParts.push(`[field:alternate_greetings] 备选开场白（共 ${altGreetings.length} 条）：\n${agLines.join('\n')}`);
    }
    if (cardParts.length > 0) {
      sections.push(`<当前角色卡设定>\n${cardParts.join('\n\n')}\n</当前角色卡设定>`);
    }
  }

  // 2. 目标资料库现状（便于去重、查重及检测已有手动撞脸）
  let existingTargetCtags = [];
  const existingTargetNames = [];
  if (targetExists) {
    const tData = await loadWorldbookData(targetBook);
    const scopedEntries = filterEntriesForTaopiTarget(tData.entries, targetBook, charInfo.name);
    const ctagMap = extractExistingCtagsMap(scopedEntries);
    existingTargetCtags = Array.from(ctagMap.keys());
    const dupWarnings = [];
    for (const [ct, owners] of ctagMap.entries()) {
      if (owners.length > 1) {
        dupWarnings.push(`"${ct}" 同时被【${owners.join('、')}】使用`);
      }
    }
    const isGlobalTarget = sanitizeBookName(targetBook) === GLOBAL_TAOPI_BOOK;
    const activeEntries = Object.values(scopedEntries || {}).filter((e) => e && (isGlobalTarget || !e.disable));
    activeEntries.forEach((e) => {
      const rawTitle = String(e.comment || '').trim();
      if (!rawTitle || isTaopiUserEntry(e)) return;
      if (/^(?:<套皮角色库>|<\/套皮角色库>|套皮.*(?:开始|结束|元信息|边界))/.test(rawTitle)) return;
      const cleanName = rawTitle.replace(/^\[[^\]]+\]\s*/, '').trim();
      if (cleanName && !existingTargetNames.includes(cleanName)) existingTargetNames.push(cleanName);
    });
    const summaryLines = activeEntries.map((e) => `- [uid:${e.uid}] ${e.comment || '无标题'} | 关键词: ${(e.key || []).join(', ')}`);
    const dupHint = dupWarnings.length > 0
      ? `\n⚠️ 检测到已有资料库中存在玩家手动设置的撞脸条目：${dupWarnings.join('；')}（请勿擅自修改，在回复中温和提醒玩家并询问是否需要更换，决定权交给玩家）`
      : '';
    sections.push(`<目标资料库现状 name="${targetBook}">\n已有有效条目：${activeEntries.length} 条\n已占用 ctag（AI 严禁重复使用）：${existingTargetCtags.join(', ') || '无'}${dupHint}\n${summaryLines.join('\n')}\n</目标资料库现状>`);
  } else if (targetBook) {
    sections.push(`<目标资料库现状 name="${targetBook}">\n该世界书尚未创建（空库）。直接以该书名输出 create 操作，插件会在应用时自动新建。\n</目标资料库现状>`);
  }

  // 3. 用户勾选的世界书与条目（严格按勾选结果发给 AI）
  const loadedSourceBooks = [];
  const sourceEntryNames = [];
  const sourceEntries = [];
  const filterPluginData = Boolean(cfg.workMode === 'taopi' || ctxCfg.filterPluginDataEntries);
  let totalEnabledEntries = 0;
  let scannedSourceEntriesCount = 0;
  let pluginDataSkippedCount = 0;
  const pluginDataSkippedNames = [];
  if (ctxCfg.includeSourceBooks !== false) {
    const manualSel = ctxCfg.worldbookSelections;
    const booksToLoad = [];

    if (manualSel && typeof manualSel === 'object') {
      for (const [bName, selObj] of Object.entries(manualSel)) {
        if (!selObj || !allBooks.includes(bName)) continue;
        if (selObj.all || (Array.isArray(selObj.uids) && selObj.uids.length > 0)) {
          booksToLoad.push({ name: bName, all: Boolean(selObj.all), uids: Array.isArray(selObj.uids) ? selObj.uids : [] });
        }
      }
    } else {
      // 未手动配置过时，自动附带原角色卡绑定书 + 全局已启用书（跳过目标书与同人图鉴中转书）
      const autoSet = new Set();
      if (charInfo.boundBook && allBooks.includes(charInfo.boundBook)) autoSet.add(charInfo.boundBook);
      const globalSel = await getActiveSelectedWorldbooks();
      globalSel.forEach((b) => {
        if (b && b !== targetBook && !b.includes('同人图鉴_动态绿灯') && allBooks.includes(b)) autoSet.add(b);
      });
      autoSet.forEach((name) => booksToLoad.push({ name, all: true, uids: [] }));
    }

    for (const item of booksToLoad) {
      const bData = await loadWorldbookData(item.name);
      const allEntries = Object.values(bData.entries || {}).filter(Boolean);
      let pickedEntries;
      if (item.all) {
        pickedEntries = allEntries.filter((e) => !e.disable);
      } else {
        const uidSet = new Set(item.uids.map((u) => Number(u)));
        pickedEntries = allEntries.filter((e) => uidSet.has(Number(e.uid)));
      }
      if (opts && (opts.excludeUcSpecEntries || (Array.isArray(opts.excludeEntryTitles) && opts.excludeEntryTitles.length) || (Array.isArray(opts.excludeEntryUids) && opts.excludeEntryUids.length))) {
        const excludedTitles = new Set((opts.excludeEntryTitles || []).map((s) => String(s || '').trim()).filter(Boolean));
        const excludedUids = new Set((opts.excludeEntryUids || []).map((n) => Number(n)).filter(Number.isFinite));
        pickedEntries = pickedEntries.filter((e) => {
          if (opts.excludeUcSpecEntries) {
            const title = String(e.comment || e.name || '').trim();
            const head = String(e.content || '').split(/\r?\n/).slice(0, 3).join('\n');
            if (title.includes('[MKW_UC_SPEC]') || /^\s*@@mkw_uc_spec\b/m.test(head)) return false;
          }
          if (excludedTitles.has(String(e.comment || e.name || '').trim())) return false;
          if (excludedUids.has(Number(e.uid))) return false;
          return true;
        });
      }
      totalEnabledEntries += pickedEntries.length;
      if (filterPluginData) {
        const kept = [];
        for (const e of pickedEntries) {
          if (isPluginDataLoreEntry(e)) {
            pluginDataSkippedCount++;
            const skippedTitle = String(e.comment || `uid:${e.uid}`).trim();
            if (skippedTitle && pluginDataSkippedNames.length < 40) pluginDataSkippedNames.push(skippedTitle);
          } else {
            kept.push(e);
          }
        }
        pickedEntries = kept;
      }
      if (pickedEntries.length === 0) continue;
      scannedSourceEntriesCount += pickedEntries.length;
      loadedSourceBooks.push({ name: item.name, count: pickedEntries.length });
      const entryBlocks = pickedEntries.map((e) => {
        const keys = Array.isArray(e.key) ? e.key.join(', ') : '';
        const cname = String(e.comment || '').trim();
        const eContent = String(e.content || '');
        if (cname && cname.length >= 1 && cname.length <= 48) {
          sourceEntryNames.push(cname);
          const isUser = isTaopiUserEntry({ comment: cname, key: e.key || [], content: eContent });
          const fullSrc = `${cname}\n${eContent}`;
          const traits = extractAtlasTraits(fullSrc);
          const vibe = extractAtlasVibe(fullSrc);
          sourceEntries.push({
            name: cname,
            keys: Array.isArray(e.key) ? e.key : [],
            isUser,
            traits,
            vibe,
            traitsText: formatTraitsSummary(traits),
          });
        }
        const disabledTag = e.disable ? ' | 状态:已禁用/未生效' : '';
        const dbTag = (typeof isPluginDataLoreEntry === 'function' && isPluginDataLoreEntry(e)) ? ' | [数据库/插件条目]' : '';
        const eOrder = Number.isFinite(Number(e.order)) ? Number(e.order) : 100;
        const ePos = Number.isFinite(Number(e.position)) ? Number(e.position) : 1;
        const eDisp = e.displayIndex !== undefined && e.displayIndex !== null && Number.isFinite(Number(e.displayIndex)) ? Number(e.displayIndex) : '?';
        return `[uid:${e.uid}] 标题:${e.comment || ''} | 关键词:${keys} | order:${eOrder} | position:${ePos} | displayIndex:${eDisp}${dbTag}${disabledTag}\n${eContent}`;
      });
      sections.push(`<已勾选世界书 name="${item.name}" 条目数="${pickedEntries.length}">\n${entryBlocks.join('\n---\n')}\n</已勾选世界书>`);
    }
  }

  // 3.5 目标世界书结构索引（只列位置/标题，不含正文，供新增条目选择合理锚点，避免落到数据库条目之后）
  if (targetBook && ctxCfg.includeSourceBooks !== false) {
    try {
      const tData = await loadWorldbookData(targetBook);
      const tEntries = Object.values(tData?.entries || {}).filter(Boolean);
      if (tEntries.length > 0) {
        const sorted = typeof sortEntriesInHostOrder === 'function' ? sortEntriesInHostOrder(tData.entries) : tEntries;
        const isDbEntry = (e) => { try { return typeof isPluginDataLoreEntry === 'function' && isPluginDataLoreEntry(e); } catch { return false; } };
        const rows = sorted.map((e) => {
          const title = String(e.comment || e.name || '').trim() || '未命名条目';
          const dbTag = isDbEntry(e) ? ' [数据库/插件]' : (/^元信息[_：:]/.test(title) ? ' [元信息]' : '');
          const dis = e.disable ? ' [已禁用]' : '';
          const disp = e.displayIndex !== undefined && e.displayIndex !== null && Number.isFinite(Number(e.displayIndex)) ? Number(e.displayIndex) : '?';
          const od = Number.isFinite(Number(e.order)) ? Number(e.order) : 100;
          const pos = Number.isFinite(Number(e.position)) ? Number(e.position) : 1;
          return `[uid:${e.uid}] displayIndex:${disp} order:${od} position:${pos} 标题:${title}${dbTag}${dis}`;
        });
        const dbCount = tEntries.filter(isDbEntry).length;
        sections.push(`<目标世界书结构 name="${targetBook}" 条目数="${tEntries.length}" 数据库条目="${dbCount}">\n${rows.join('\n')}\n</目标世界书结构>`);
      }
    } catch {}
  }

  // 4. 聊天上下文楼层
  const floorData = extractChatFloors(ctxCfg);
  if (floorData.count > 0) {
    sections.push(`<当前聊天上下文楼层 楼层="${floorData.floors.join(',')}" 共="${floorData.count}层" 优先级="动态实况高于静态世界书">\n${floorData.text}\n</当前聊天上下文楼层>`);
  }

  const fullText = sections.join('\n\n');
  const result = {
    charName: charInfo.name,
    boundBook: charInfo.boundBook,
    targetBook,
    targetExists,
    existingTargetCtags,
    existingTargetNames,
    loadedSourceBooks,
    totalEnabledEntries,
    scannedSourceEntriesCount,
    pluginDataSkippedCount,
    pluginDataSkippedNames,
    sourceEntryNames: Array.from(new Set(sourceEntryNames)),
    sourceEntries,
    floorData,
    totalChars: fullText.length,
  };
  // 提示词正文可能非常长（上千条世界书可达数十万字符）；作为非枚举属性挂载，
  // 直接访问 ctx.text / 解构仍完全正常，但序列化/复制上下文元信息时不会把整段正文重复拼接进 JSON。
  Object.defineProperty(result, 'text', {
    value: fullText,
    enumerable: false,
    writable: false,
    configurable: true,
  });
  return result;
}
