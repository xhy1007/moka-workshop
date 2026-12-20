// ===== src/patchValidator.js =====
/**
 * AI 输出 JSON 补丁解析器与规则前置校验器
 * 校验项随当前选中的标准 Preset 开关动态启用
 */





function validateEjsSyntax(rawText) {
  const str = String(rawText || '');
  const hasOpen = /<%(?!%)/.test(str);
  const hasClose = /(?:^|[^%])%>/.test(str);
  if (!hasOpen && !hasClose) return { hasEjs: false, ok: true, error: '' };

  // 1) 优先调用酒馆提示词模板原生编译接口（ST-Prompt-Template: window.EjsTemplate / window.ejs）
  try {
    const topWin = typeof getTopWin === 'function' ? getTopWin() : (typeof window !== 'undefined' ? window : null);
    const tplApi = topWin?.EjsTemplate;
    if (tplApi && typeof tplApi.compileTemplate === 'function') {
      tplApi.compileTemplate(str);
      return { hasEjs: true, ok: true, error: '', engine: 'EjsTemplate' };
    }
    if (topWin?.ejs && typeof topWin.ejs.compile === 'function') {
      topWin.ejs.compile(str);
      return { hasEjs: true, ok: true, error: '', engine: 'ejs' };
    }
  } catch (err) {
    let extra = '';
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : (typeof window !== 'undefined' ? window : null);
      if (topWin?.EjsTemplate && typeof topWin.EjsTemplate.getSyntaxErrorInfo === 'function') {
        extra = String(topWin.EjsTemplate.getSyntaxErrorInfo(str) || '').trim();
      }
    } catch {}
    const msg = `${err?.message || err}${extra ? ` ${extra}` : ''}`.trim().slice(0, 180);
    return { hasEjs: true, ok: false, error: msg, engine: 'runtime' };
  }

  // 2) 未安装提示词模板插件时的内置配对与语法兜底校验
  const tokenRe = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|-%>|_%>|%>)/g;
  let inTag = false;
  let openToken = '';
  let lastIdx = 0;
  let textStart = 0;
  let braceBalance = 0;
  let parenBalance = 0;
  const bodyParts = ['let __mkw_ejs_out__ = "";'];
  let m;
  while ((m = tokenRe.exec(str)) !== null) {
    const tok = m[0];
    if (tok === '<%%' || tok === '%%>') continue;
    if (tok.startsWith('<%')) {
      if (inTag) {
        return { hasEjs: true, ok: false, error: `EJS 标签嵌套未闭合：上一个 "${openToken}" 尚未闭合又遇到 "${tok}"`, engine: 'fallback' };
      }
      const textSeg = str.slice(textStart, m.index);
      if (textSeg.trim()) {
        bodyParts.push('__mkw_ejs_out__ += "";');
      }
      inTag = true;
      openToken = tok;
      lastIdx = m.index + tok.length;
    } else if (tok.endsWith('%>')) {
      if (!inTag) {
        return { hasEjs: true, ok: false, error: `发现多余的闭合标签 "${tok}"（缺少对应的 <% 开头）`, engine: 'fallback' };
      }
      const codeSeg = str.slice(lastIdx, m.index);
      if (openToken !== '<%#') {
        // 先剥离多行模板字符串与单双引号字符串，再剥离行注释与块注释，防止 "https://..." 被 // 截断误报
        const stripped = codeSeg
          .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '')
          .replace(/(["'])(?:\\.|(?!\1)[^\r\n])*\1/g, '')
          .replace(/\/\/.*$/gm, '')
          .replace(/\/\*[\s\S]*?\*\//g, '');
        if (/["'`]/.test(stripped)) {
          return { hasEjs: true, ok: false, error: 'EJS 代码块内存在未闭合的字符串引号', engine: 'fallback' };
        }
        if (/[“”‘’]/.test(stripped)) {
          return { hasEjs: true, ok: false, error: 'EJS 代码块内检测到中文全角引号（“”/‘’），会导致编译报错', engine: 'fallback' };
        }
        for (const ch of stripped) {
          if (ch === '{') braceBalance++;
          else if (ch === '}') braceBalance--;
          else if (ch === '(') parenBalance++;
          else if (ch === ')') parenBalance--;
        }
        if (braceBalance < 0) return { hasEjs: true, ok: false, error: 'EJS 代码块内出现多余的右大括号 "}"', engine: 'fallback' };
        if (parenBalance < 0) return { hasEjs: true, ok: false, error: 'EJS 代码块内出现多余的右括号 ")"', engine: 'fallback' };
        if (openToken === '<%=' || openToken === '<%-') {
          const expr = codeSeg.trim();
          if (!expr) {
            return { hasEjs: true, ok: false, error: `EJS 输出标签 "${openToken} %>" 表达式不能为空`, engine: 'fallback' };
          }
          try {
            // 仅做语法解析校验，绝不执行（兼容 async EJS 中的 await 表达式）
            new Function(`return async () => (\n${expr}\n)`);
          } catch (e) {
            return { hasEjs: true, ok: false, error: `EJS 输出表达式语法错误：${String(e?.message || e).slice(0, 120)}`, engine: 'fallback' };
          }
          bodyParts.push(`__mkw_ejs_out__ += (\n${expr}\n);`);
        } else {
          bodyParts.push(`${codeSeg}`);
        }
      }
      inTag = false;
      openToken = '';
      textStart = m.index + tok.length;
    }
  }
  if (inTag) {
    return { hasEjs: true, ok: false, error: `EJS 标签 "${openToken}" 未闭合（缺少 %>）`, engine: 'fallback' };
  }
  if (braceBalance !== 0) {
    return { hasEjs: true, ok: false, error: `EJS 代码块大括号 { } 未配对闭合（差值 ${braceBalance}）`, engine: 'fallback' };
  }
  if (parenBalance !== 0) {
    return { hasEjs: true, ok: false, error: `EJS 代码块圆括号 ( ) 未配对闭合（差值 ${parenBalance}）`, engine: 'fallback' };
  }
  const tailSeg = str.slice(textStart);
  if (tailSeg.trim()) {
    bodyParts.push('__mkw_ejs_out__ += "";');
  }
  try {
    // 组装虚拟 async 函数体做完整语句级语法校验（含 <% ... %> 控制流与声明），仅编译绝不执行
    new Function(`return async () => {\n${bodyParts.join('\n')}\n}`);
  } catch (e) {
    return { hasEjs: true, ok: false, error: `EJS 模板语句语法错误：${String(e?.message || e).slice(0, 120)}`, engine: 'fallback' };
  }
  return { hasEjs: true, ok: true, error: '', engine: 'fallback' };
}

const NON_HUMAN_REDLINE_RE = /\b(cat_ears|fox_ears|wolf_ears|rabbit_ears|bunny_ears|dog_ears|animal_ears|horse_ears|kemonomimi|pointy_ears|elf|horns|demon_horns|dragon_horns|oni_horns|halo|angel_wings|demon_wings|tail)\b|兽耳|猫耳|狐耳|兔耳|犬耳|精灵耳|恶魔角|龙角|头顶光环/i;

function parseOperationsFromReply(replyText) {
  const txt = String(replyText || '');
  const candidates = [];
  if (typeof extractBalancedJsonObjects === 'function') {
    const balanced = extractBalancedJsonObjects(txt);
    for (const item of balanced) {
      if (item && item.obj) candidates.push(item.obj);
    }
  }
  const parseLoose = (s) => (typeof safeParseJsonLoose === 'function' ? safeParseJsonLoose(s) : (() => { try { return JSON.parse(s); } catch { return null; } })());
  if (candidates.length === 0) {
    const re = /(?:```(?:json|javascript|js|bash|sh|shell|console|text|txt)?|<mkw_patch>)[ \t]*\r?\n?([\s\S]*?)(?:```|<\/mkw_patch>)/gi;
    let m;
    while ((m = re.exec(txt)) !== null) {
      if (!m[1]) continue;
      const parsed = parseLoose(m[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) candidates.push(parsed);
    }
  }
  // 从最后一个合法 JSON 往前找包含 operations / cardOperations / globalOperations / exportFiles 的对象（兼容下划线别名与单对象包裹）
  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const obj = candidates[i];
      if (!obj || typeof obj !== 'object') continue;
      const rawOps = Array.isArray(obj.operations) ? obj.operations : (Array.isArray(obj.worldbook_operations) ? obj.worldbook_operations : (Array.isArray(obj.wb_operations) ? obj.wb_operations : null));
      const rawCardOps = Array.isArray(obj.cardOperations) ? obj.cardOperations : (Array.isArray(obj.card_operations) ? obj.card_operations : null);
      const rawGlobalOps = Array.isArray(obj.globalOperations) ? obj.globalOperations : (Array.isArray(obj.global_operations) ? obj.global_operations : null);
      const rawRegexOps = Array.isArray(obj.regexOperations) ? obj.regexOperations : (Array.isArray(obj.regex_operations) ? obj.regex_operations : null);
      const rawScriptOps = Array.isArray(obj.scriptOperations) ? obj.scriptOperations : (Array.isArray(obj.script_operations) ? obj.script_operations : null);
      const rawPresetOps = Array.isArray(obj.presetOperations) ? obj.presetOperations : (Array.isArray(obj.preset_operations) ? obj.preset_operations : null);
      const rawExportFiles = Array.isArray(obj.exportFiles) ? obj.exportFiles : (Array.isArray(obj.export_files) ? obj.export_files : (Array.isArray(obj.fileOperations) ? obj.fileOperations : null));
      const singleOpWrap = (!rawOps && !rawCardOps && !rawGlobalOps && !rawRegexOps && !rawScriptOps && !rawPresetOps && !rawExportFiles && obj.action && (obj.comment || obj.content || obj.patches || obj.field || obj.sourceFromFile));
      if (rawOps || rawCardOps || rawGlobalOps || rawRegexOps || rawScriptOps || rawPresetOps || rawExportFiles || singleOpWrap) {
        const ops = rawOps ? rawOps.filter((op) => op && typeof op === 'object') : (singleOpWrap && !obj.field ? [obj] : []);
        const cardOps = rawCardOps ? rawCardOps.filter((op) => op && typeof op === 'object') : (singleOpWrap && obj.field ? [obj] : []);
        const globalOps = rawGlobalOps ? rawGlobalOps.filter((op) => op && typeof op === 'object') : [];
        const regexOps = rawRegexOps ? rawRegexOps.filter((op) => op && typeof op === 'object') : [];
        const scriptOps = rawScriptOps ? rawScriptOps.filter((op) => op && typeof op === 'object') : [];
        const presetOps = rawPresetOps ? rawPresetOps.filter((op) => op && typeof op === 'object') : [];
        const exportFiles = rawExportFiles ? rawExportFiles.filter((f) => f && typeof f === 'object') : [];
        const rawSkipped = Array.isArray(obj.skipped_fanwork)
          ? obj.skipped_fanwork
          : (Array.isArray(obj.stats?.skipped_fanwork) ? obj.stats.skipped_fanwork : []);
        const skippedFanwork = Array.from(new Set(rawSkipped.map((x) => String(x || '').trim()).filter(Boolean)));
        const rawExisting = Array.isArray(obj.skipped_existing)
          ? obj.skipped_existing
          : (Array.isArray(obj.stats?.skipped_existing) ? obj.stats.skipped_existing : []);
        const skippedExisting = Array.from(new Set(rawExisting.map((x) => String(x || '').trim()).filter(Boolean)));
        const rawMinor = Array.isArray(obj.skipped_minor)
          ? obj.skipped_minor
          : (Array.isArray(obj.stats?.skipped_minor) ? obj.stats.skipped_minor : []);
        const skippedMinor = Array.from(new Set(rawMinor.map((x) => String(x || '').trim()).filter(Boolean)));
        if (ops.length > 0 || cardOps.length > 0 || globalOps.length > 0 || regexOps.length > 0 || scriptOps.length > 0 || presetOps.length > 0 || exportFiles.length > 0 || skippedFanwork.length > 0 || skippedExisting.length > 0 || skippedMinor.length > 0) {
          return {
            summary: String(obj.summary || '').trim(),
            operations: ops,
            cardOperations: cardOps,
            globalOperations: globalOps,
            regexOperations: regexOps,
            scriptOperations: scriptOps,
            presetOperations: presetOps,
            exportFiles,
            skippedFanwork,
            skippedExisting,
            skippedMinor,
          };
        }
      }
    } catch {}
  }
  // 断尾 JSON 自动抢救：当模型因 content_filter 或 length 中途截断、未闭合 ]} / ``` 时，
  // 逐个抢救出前面已经完整生成的 operation 对象，避免白等几分钟全军覆没
  return rescueTruncatedOperations(txt);
}

function rescueJsonArrayByKey(s, keyName, validatorFn) {
  const re = new RegExp(`"${keyName}"\\s*:\\s*\\[`);
  const m = s.match(re);
  if (!m || m.index === undefined) return [];
  const startIdx = m.index + m[0].length;
  const MAX_RESCUE = 200;
  const rescued = [];
  let inStr = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startIdx; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) depth--;
      if (depth === 0 && objStart >= 0) {
        const rawObj = s.slice(objStart, i + 1);
        objStart = -1;
        try {
          const parsedObj = typeof safeParseJsonLoose === 'function' ? safeParseJsonLoose(rawObj) : JSON.parse(rawObj);
          if (parsedObj && typeof parsedObj === 'object' && validatorFn(parsedObj)) {
            rescued.push(parsedObj);
            if (rescued.length >= MAX_RESCUE) break;
          }
        } catch {}
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }
  return rescued;
}

function rescueTruncatedOperations(txt) {
  const s = String(txt || '');
  const operations = rescueJsonArrayByKey(s, 'operations', (o) => Boolean(o.comment || o.content || o.action || o.key || o.patches || o.sourceFromFile));
  const cardOperations = rescueJsonArrayByKey(s, 'cardOperations', (o) => Boolean(o.target || o.field || o.scriptName || o.name || o.action));
  const globalOperations = rescueJsonArrayByKey(s, 'globalOperations', (o) => Boolean(o.target || o.scriptName || o.name || o.action));
  const regexOperations = rescueJsonArrayByKey(s, 'regexOperations', (o) => Boolean(o.scriptName || o.name || o.action || o.findRegex || o.id));
  const scriptOperations = rescueJsonArrayByKey(s, 'scriptOperations', (o) => Boolean(o.name || o.scriptName || o.action || o.content || o.id));
  const presetOperations = rescueJsonArrayByKey(s, 'presetOperations', (o) => Boolean(o.action || o.id || o.name || o.content));
  const exportFiles = rescueJsonArrayByKey(s, 'exportFiles', (o) => Boolean(o.fileType || o.fileName || o.name || o.content || o.findRegex));

  const total = operations.length + cardOperations.length + globalOperations.length + regexOperations.length + scriptOperations.length + presetOperations.length + exportFiles.length;
  if (total === 0) return null;

  let summary = '';
  const sumM = s.match(/"summary"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (sumM && sumM[1]) {
    try { summary = JSON.parse(`"${sumM[1]}"`); } catch { summary = sumM[1]; }
  }
  return {
    summary: summary || `⚠️ 模型输出中途被截断，已自动抢救出前面完整生成的 ${total} 项改动`,
    operations,
    cardOperations,
    globalOperations,
    regexOperations,
    scriptOperations,
    presetOperations,
    exportFiles,
    _truncatedRescued: true,
  };
}

function stripNaiWeightWrapper(raw) {
  let s = String(raw || '').trim();
  // 剥离单层开头权重前缀（如 0.8::tag:: 或 1.2::tag）
  s = s.replace(/^-?\d+(?:\.\d+)?::\s*/, '').replace(/::\s*$/, '').trim();
  return s;
}

function extractCtagFromOp(op) {
  if (op.ctag && String(op.ctag).trim()) return stripNaiWeightWrapper(op.ctag).toLowerCase();
  const c = String(op.content || '');
  const m1 = c.match(/(?:使用的)?套皮角色[:：][^\n]*?\(([a-z0-9_:\-/!&.'()]+)\)/i);
  if (m1 && m1[1]) return stripNaiWeightWrapper(m1[1]).toLowerCase();
  return '';
}

async function validateOperations(operations, targetBook, stdRules = {}) {
  const cleanTarget = sanitizeBookName(targetBook);
  const existingCtagSet = new Set();
  if (stdRules.enforceUniqueCtag && cleanTarget) {
    try {
      const tData = await loadWorldbookData(cleanTarget);
      const cardNameForScope = stdRules.cardName || getCurrentCharInfo().name || '';
      const scoped = filterEntriesForTaopiTarget(tData.entries, cleanTarget, cardNameForScope);
      extractExistingCtagsFromEntries(scoped).forEach((t) => existingCtagSet.add(t));
    } catch {}
  }

  const batchCtagOwner = new Map();
  const bookEntriesCache = new Map();
  const getBookEntriesForValidation = async (bookName) => {
    if (!bookName || typeof loadWorldbookData !== 'function') return null;
    if (bookEntriesCache.has(bookName)) return bookEntriesCache.get(bookName);
    let entries = null;
    try {
      const data = await loadWorldbookData(bookName);
      if (data && data.entries && typeof data.entries === 'object') entries = data.entries;
    } catch {}
    bookEntriesCache.set(bookName, entries);
    return entries;
  };
  const findExistingEntryForPatch = (entries, opItem) => {
    if (!entries || typeof entries !== 'object') return null;
    if (typeof resolveTargetUid === 'function') {
      const uid = resolveTargetUid(entries, opItem);
      if (uid !== null && entries[String(uid)]) return entries[String(uid)];
    }
    if (opItem.uid !== undefined && opItem.uid !== null && entries[String(opItem.uid)]) {
      return entries[String(opItem.uid)];
    }
    const targetComment = String(opItem.comment || '').trim();
    if (targetComment) {
      for (const e of Object.values(entries)) {
        if (e && String(e.comment || '').trim() === targetComment) return e;
      }
    }
    return null;
  };
  const simulatePatchItem = (text, pItem) => {
    if (typeof applySingleWorldbookPatch === 'function') {
      return applySingleWorldbookPatch(text, pItem);
    }
    const srcText = String(text || '');
    if (typeof pItem.append === 'string' && pItem.append.length > 0) {
      const sep = srcText.endsWith('\n') || !srcText ? '' : '\n';
      return { hit: true, text: `${srcText}${sep}${pItem.append}` };
    }
    if (typeof pItem.prepend === 'string' && pItem.prepend.length > 0) {
      const sep = pItem.prepend.endsWith('\n') || !srcText ? '' : '\n';
      return { hit: true, text: `${pItem.prepend}${sep}${srcText}` };
    }
    const findStr = String(pItem.find || '');
    const repStr = String(pItem.replace ?? '');
    if (!findStr) return { hit: false, text: srcText };
    if (findStr === '$END$') {
      const sep = srcText.endsWith('\n') || !srcText ? '' : '\n';
      return { hit: true, text: `${srcText}${sep}${repStr}` };
    }
    if (findStr === '$START$') {
      const sep = repStr.endsWith('\n') || !srcText ? '' : '\n';
      return { hit: true, text: `${repStr}${sep}${srcText}` };
    }
    if (srcText.includes(findStr)) {
      return { hit: true, text: srcText.replace(findStr, () => repStr) };
    }
    return { hit: false, text: srcText };
  };
  const validated = [];

  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const errors = [];
    const warnings = [];
    const book = sanitizeBookName(op.book || cleanTarget);
    let action = String(op.action || 'create').toLowerCase();
    const patchMetaKeys = ['order', 'position', 'displayIndex', 'disable', 'constant', 'selective', 'comment', 'key', 'keysecondary'];
    const patchHasNoArray = !Array.isArray(op.patches) || op.patches.length === 0;
    const patchHasPayload = patchMetaKeys.some((k) => op[k] !== undefined) || typeof op.content === 'string';
    if (action === 'patch' && patchHasNoArray && patchHasPayload) {
      let existingForConvert = null;
      try {
        if (book) {
          const entriesForConvert = await getBookEntriesForValidation(book);
          existingForConvert = findExistingEntryForPatch(entriesForConvert, op);
        }
      } catch {}
      if (existingForConvert) {
        action = 'update';
        op.action = 'update';
        op._autoConvertedFromPatch = true;
        warnings.push('检测到只修改元数据/正文的 patch，已自动改用 update（patch 仅用于正文 find/replace）');
      } else {
        warnings.push('patch 缺少 patches；若只是改 order/position/displayIndex/disable 等元数据，请使用 action:"update"');
      }
    }
    let autoPlacement = null;
    if (action === 'create' && book && typeof wbAutoPlaceSkip_ === 'function' && typeof computeWorldbookCreatePlacement_ === 'function') {
      const explicitDisp = typeof parseStrictFiniteNumber === 'function' ? parseStrictFiniteNumber(op.displayIndex) : null;
      if (explicitDisp === null) {
        const entriesForPlace = await getBookEntriesForValidation(book);
        if (entriesForPlace && !wbAutoPlaceSkip_(book, entriesForPlace, op)) {
          const plan = computeWorldbookCreatePlacement_(op, entriesForPlace, book);
          if (plan && plan.anchor) {
            autoPlacement = {
              anchorUid: plan.anchor.uid,
              anchorComment: String(plan.anchor.comment || '').trim(),
              anchorOrder: plan.anchor.order,
              anchorPosition: plan.anchor.position,
              anchorDisplayIndex: plan.anchor.displayIndex,
              insertMode: plan.insertMode === 'before' ? 'before' : 'after',
              fallback: Boolean(plan.fallback),
              source: plan.source || '',
              copyOrder: plan.fallback !== true,
            };
          }
          const hasExplicitAnchorInput = op.afterUid !== undefined || op.beforeUid !== undefined || op.anchorUid !== undefined || op.after_uid !== undefined || op.before_uid !== undefined || op.anchor_uid !== undefined;
          if (hasExplicitAnchorInput && (!plan || plan.source !== 'explicit')) {
            warnings.push('指定的新增插入锚点不存在或指向数据库/元信息条目，已改用安全插入位置');
          }
        }
      }
    }
    if (typeof op.content === 'string') {
      op.content = op.content.replace(/\s*[（(]未(?:验证|核验)[)）]/g, '');
    }
    const content = String(op.content || '');
    const ctag = extractCtagFromOp(op);
    const isTargetBook = Boolean(cleanTarget && book === cleanTarget);

    let hasHardError = false;
    let hasCollision = false;
    if (!book) { errors.push('缺少目标世界书名称'); hasHardError = true; }
    if (!['create', 'update', 'patch', 'toggle', 'delete'].includes(action)) {
      errors.push(`不支持的操作类型：${action}`);
      hasHardError = true;
    }
    if (action === 'delete') {
      errors.push('安全红线：工坊禁止删除任何资产（世界书条目/预设/正则/脚本/全局项/文件），如需删除请到酒馆原生界面手动操作；可改用 toggle 停用');
      hasHardError = true;
    }
    if (action === 'patch') {
      if (!Array.isArray(op.patches) || op.patches.length === 0) {
        errors.push('patch 操作缺少 patches（find/replace）数组；若只改 order/position/displayIndex 等元数据请改用 action:"update"');
        hasHardError = true;
      } else {
        const validPatchItems = [];
        for (let pi = 0; pi < op.patches.length; pi++) {
          const pItem = op.patches[pi];
          if (!pItem || typeof pItem !== 'object') {
            errors.push(`patches[${pi}] 不是合法对象`);
            hasHardError = true;
            continue;
          }
          const hasAppendPrepend = (typeof pItem.append === 'string' && pItem.append.length > 0) || (typeof pItem.prepend === 'string' && pItem.prepend.length > 0);
          if (!hasAppendPrepend && (typeof pItem.find !== 'string' || pItem.find.length === 0)) {
            errors.push(`patches[${pi}] 的 find 不能为空字符串`);
            hasHardError = true;
            continue;
          }
          validPatchItems.push({ pi, pItem });
        }
        if (validPatchItems.length > 0) {
          let existingEntry = null;
          if (book) {
            const entries = await getBookEntriesForValidation(book);
            existingEntry = findExistingEntryForPatch(entries, op);
          }
          if (existingEntry && typeof existingEntry.content === 'string') {
            let simText = existingEntry.content;
            const missedItems = [];
            for (const item of validPatchItems) {
              const simRes = simulatePatchItem(simText, item.pItem);
              if (simRes && simRes.hit) {
                simText = simRes.text;
              } else {
                missedItems.push(item);
              }
            }
            const ejsCheck = validateEjsSyntax(simText);
            if (ejsCheck.hasEjs && !ejsCheck.ok) {
              errors.push(`EJS 模板语法报错（补丁合并后写入将导致渲染崩溃）：${ejsCheck.error}`);
              hasHardError = true;
            }
            for (const { pi, pItem } of missedItems) {
              for (const frag of [pItem.replace, pItem.append, pItem.prepend]) {
                if (typeof frag !== 'string' || !frag) continue;
                const fragCheck = validateEjsSyntax(frag);
                if (fragCheck.hasEjs && !fragCheck.ok) {
                  errors.push(`EJS 模板语法报错（patches[${pi}] 写入将导致渲染崩溃）：${fragCheck.error}`);
                  hasHardError = true;
                  break;
                }
              }
            }
          } else {
            for (const { pi, pItem } of validPatchItems) {
              for (const frag of [pItem.replace, pItem.append, pItem.prepend]) {
                if (typeof frag !== 'string' || !frag) continue;
                const fragCheck = validateEjsSyntax(frag);
                if (fragCheck.hasEjs && !fragCheck.ok) {
                  errors.push(`EJS 模板语法报错（patches[${pi}] 写入将导致渲染崩溃）：${fragCheck.error}`);
                  hasHardError = true;
                  break;
                }
              }
            }
          }
        }
      }
    }

    if (action === 'create' || action === 'update') {
      // 0) 提示词模板（EJS）真实编译预检：所有世界书写入前均校验，防少 %> / 少大括号 / 中文引号写崩整卡
      const ejsCheck = validateEjsSyntax(content);
      if (ejsCheck.hasEjs && !ejsCheck.ok) {
        errors.push(`EJS 模板语法报错（写入将导致渲染崩溃）：${ejsCheck.error}`);
        hasHardError = true;
      }
    }

    if (isTargetBook && (action === 'create' || action === 'update')) {
      // 1) 同卡唯一性查重（AI 严禁撞脸；若系玩家手动有意为之，可在详情弹窗由玩家勾选放行）
      if (stdRules.enforceUniqueCtag && ctag) {
        if (existingCtagSet.has(ctag) && action === 'create') {
          errors.push(`撞脸冲突：资料库中已存在 ctag「${ctag}」（如系你本人有意为之，可手动勾选放行）`);
          hasCollision = true;
        } else if (batchCtagOwner.has(ctag)) {
          errors.push(`同批撞脸冲突：与「${batchCtagOwner.get(ctag)}」共用「${ctag}」（如系你本人有意为之，可手动勾选放行）`);
          hasCollision = true;
        } else {
          batchCtagOwner.set(ctag, op.comment || `#${i + 1}`);
        }
      }



      // 2) 模板与标签置顶校验
      if (stdRules.enforceTopCtagInAppearance) {
        if (/《\s*》|\(\s*\)/.test(content)) {
          warnings.push('检测到疑似空占位符《》或()，无匹配角色应直接省略套皮角色行');
        }
        if (ctag) {
          const mApp = content.match(/外貌\d*(?:\([^)]*\))?[:：]\s*([^\n]+)/);
          if (mApp && mApp[1]) {
            const appHead = mApp[1].trim().toLowerCase().replace(/^-?\d+(?:\.\d+)?::\s*/, '');
            if (!appHead.startsWith(ctag)) {
              warnings.push(`「外貌:」未以套皮标签 ${ctag} 开头，建议检查`);
            }
          }
        }
      }

      // 3) 视觉特征红线预警（仅在一键套皮自动模式且原书未含异形特征时提醒；角色卡改造页玩家说了算，不拦）
      const srcHasTraits = /(?:兽耳|猫耳|狐耳|兔耳|犬耳|狼耳|龙角|恶魔角|尾巴|精灵耳|尖耳|化形|亚人|魔族|天使|光环|翅膀)/.test(String(stdRules.sourceText || ''));
      const contentWithoutNegWeights = content.replace(/-\d+(?:\.\d+)?::[^:\n]*::/g, '');
      if (stdRules.warnNonHumanTags && ctag && !srcHasTraits && NON_HUMAN_REDLINE_RE.test(contentWithoutNegWeights)) {
        warnings.push('触发视觉特征预警（原书未见异形特征但生成内容含角/兽耳/精灵耳/光环），请人工复核');
      }
      const hasBadChineseWeight = /-?\d+(?:\.\d+)?：：/.test(content) || /-?\d+(?:\.\d+)?::[^:\n]*[\u4e00-\u9fff][^:\n]*::/.test(content);
      if (hasBadChineseWeight) {
        warnings.push('检测到疑似中文权重或全角冒号，NovelAI V4/V4.5 不识别中文权重，建议改为英文半角 :: 与标准英文 tag');
      }
    }

    let traitConflicts = [];
    let atlasChecked = false;
    let atlasVerified = false;
    // 无论目标书还是改造页微调，凡带 ctag 的新增/修改条目均做《同人图鉴》真伪反查
    if (ctag && (action === 'create' || action === 'update')) {
      try {
        const check = await verifyCtagInAtlas(ctag);
        if (check.checked) {
          atlasChecked = true;
          atlasVerified = Boolean(check.verified);
          if (!check.verified) {
            const sug = check.suggestions.length > 0 ? `，图鉴相近：${check.suggestions.join(' / ')}` : '';
            warnings.push(`⚠️ 图鉴未查到 "${ctag}"（疑似 AI 自行编造变体 tag，建议更换）${sug}`);
          }
        }

        // 4) 自动套皮事后特征核验（仅当 enforceTraitMatch=true 时执行，改造页玩家手动微调绝不拦截）
        if (stdRules.enforceTraitMatch && Array.isArray(stdRules.sourceEntries) && stdRules.sourceEntries.length > 0) {
          const origNameM = content.match(/(?:^|\n)[ \t]*正文中原角色名[ \t]*[:：][ \t]*([^\r\n]+)/);
          const rawCharName = origNameM ? origNameM[1].trim() : String(op.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim();
          const srcEntry = stdRules.sourceEntries.find((se) =>
            se.name === rawCharName
            || (Array.isArray(se.keys) && se.keys.some((k) => String(k).trim() === rawCharName))
            || (rawCharName && se.name && (se.name.includes(rawCharName) || rawCharName.includes(se.name)))
          );
          if (srcEntry && srcEntry.traits) {
            let candTraits = 0;
            const localRec = await lookupLocalKbByCtag(ctag);
            if (localRec && typeof localRec.traits === 'number') {
              candTraits = localRec.traits;
            } else if (check?.exactMatch?.cid) {
              const detail = await getLiveAtlasCharDetail(check.exactMatch.cid);
              if (detail?.content) candTraits = extractAtlasTraits(detail.content);
            }
            if (candTraits) {
              const charPureHuman = !(srcEntry.traits & TRAIT_SPECIAL_MASK);
              traitConflicts = checkTraitConflicts(srcEntry.traits, candTraits, { enforcePureHuman: charPureHuman });
              if (traitConflicts.length > 0) {
                warnings.push(`⚠️ 特征冲突【${traitConflicts.join('、')}】：原卡为(${formatTraitsSummary(srcEntry.traits)})，所选 ${ctag} 实为(${formatTraitsSummary(candTraits)})`);
              }
            }
          }
        }
      } catch {}
    }

    validated.push({
      ...op,
      book,
      action,
      ctag,
      _idx: i,
      _checked: errors.length === 0,
      _autoPlacement: autoPlacement,
      ...(autoPlacement && autoPlacement.copyOrder !== false && parseStrictFiniteNumber(op.order) === null && parseStrictFiniteNumber(autoPlacement.anchorOrder) !== null ? { order: parseStrictFiniteNumber(autoPlacement.anchorOrder) } : {}),
      ...(autoPlacement && autoPlacement.copyOrder !== false && parseStrictFiniteNumber(op.position) === null && parseStrictFiniteNumber(autoPlacement.anchorPosition) !== null ? { position: parseStrictFiniteNumber(autoPlacement.anchorPosition) } : {}),
      _hardError: hasHardError,
      _overridable: hasCollision && !hasHardError,
      _atlasChecked: atlasChecked,
      _atlasVerified: atlasVerified,
      _traitConflicts: traitConflicts,
      _errors: errors,
      _warnings: warnings,
    });
  }

  return validated;
}


function testRegexSyntax(rawFindRegex) {
  const s = String(rawFindRegex || '').trim();
  if (!s) return null;
  try {
    const m = s.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
    if (m) {
      new RegExp(m[1], m[2]);
    } else {
      new RegExp(s);
    }
    return null;
  } catch (err) {
    return `正则语法错误：${err?.message || err}`;
  }
}

function testJsSyntax(code) {
  const s = String(code || '').trim();
  if (!s) return null;
  try {
    new Function(s);
    return null;
  } catch (err) {
    return `JS 脚本语法错误：${err?.message || err}`;
  }
}

function validateCardOperations(cardOps = []) {
  const validated = [];
  for (let i = 0; i < cardOps.length; i++) {
    const op = cardOps[i];
    const errors = [];
    const warnings = [];
    const target = String(op.target || '').toLowerCase();
    const action = String(op.action || 'patch').toLowerCase();

    if (!['field', 'regex', 'script'].includes(target)) {
      errors.push(`不支持的角色卡改动目标 target: ${target || '空'}`);
    }
    if (action === 'delete') {
      errors.push('安全红线：禁止删除角色卡字段/正则/脚本；如需停用请用 toggle 或到酒馆原生界面手动处理');
    }
    if (target === 'regex' || target === 'script') {
      if (!['create', 'update', 'replace', 'patch', 'toggle'].includes(action)) {
        errors.push(`不支持的资产操作动作：${action}`);
      }
    }
    if (action === 'patch' && (!Array.isArray(op.patches) || op.patches.length === 0)) {
      errors.push('action=patch 缺少 patches 数组');
    }
    if (target === 'regex') {
      if (op.findRegex) {
        const rxErr = testRegexSyntax(op.findRegex);
        if (rxErr) errors.push(rxErr);
      }
      if (typeof op.replaceString === 'string' && op.replaceString.trim()) {
        const danger = checkDangerousCode(op.replaceString);
        if (danger) errors.push(danger);
      }
      if (Array.isArray(op.patches)) {
        for (const p of op.patches) {
          const danger = checkDangerousCode(String(p?.replace ?? p?.after ?? ''));
          if (danger) { errors.push(danger); break; }
        }
      }
    }
    if (target === 'script') {
      if (typeof op.content === 'string' && op.content.trim()) {
        const jsErr = testJsSyntax(op.content);
        if (jsErr) errors.push(jsErr);
        const danger = checkDangerousCode(op.content);
        if (danger) errors.push(danger);
      }
      if (Array.isArray(op.patches)) {
        for (const p of op.patches) {
          const danger = checkDangerousCode(String(p?.replace ?? p?.after ?? ''));
          if (danger) { errors.push(danger); break; }
        }
      }
    }
    if (target === 'field' && !op.field) {
      errors.push('target=field 缺少 field 字段名');
    }

    validated.push({
      ...op,
      _idx: i,
      _isCardOp: true,
      _errors: errors,
      _warnings: warnings,
      _checked: errors.length === 0,
    });
  }
  return validated;
}


function validateGlobalOperations(globalOps = [], auth = {}) {
  const authRx = new Set(Array.isArray(auth.regexIds) ? auth.regexIds : []);
  const authSc = new Set(Array.isArray(auth.scriptIds) ? auth.scriptIds : []);
  const validated = [];

  for (let i = 0; i < globalOps.length; i++) {
    const op = globalOps[i];
    const errors = [];
    const warnings = [];
    const target = String(op.target || '').toLowerCase();
    const action = String(op.action || 'create').toLowerCase();
    const name = String(op.scriptName || op.name || '').trim();
    const id = String(op.id || '').trim();

    if (!['global_regex', 'global_script'].includes(target)) {
      errors.push(`不支持的全局改动目标：${target || '空'}`);
    }
    if (!['create', 'update', 'replace', 'patch', 'toggle'].includes(action)) {
      errors.push(`不支持的全局资产操作动作：${action}`);
    }
    if (action === 'delete') {
      errors.push('安全红线：禁止删除全局正则/脚本，请到酒馆原生界面手动删除；可改用 toggle 停用');
    }
    if (action === 'patch' && (!Array.isArray(op.patches) || op.patches.length === 0)) {
      errors.push('action=patch 缺少 patches 数组');
    }

    if (target === 'global_regex') {
      if (action !== 'delete') {
        if (op.findRegex) {
          const rxErr = testRegexSyntax(op.findRegex);
          if (rxErr) errors.push(rxErr);
        }
        if (typeof op.replaceString === 'string' && op.replaceString.trim()) {
          const danger = checkDangerousCode(op.replaceString);
          if (danger) errors.push(danger);
        }
        if (Array.isArray(op.patches)) {
          for (const p of op.patches) {
            const danger = checkDangerousCode(String(p?.replace ?? p?.after ?? ''));
            if (danger) { errors.push(danger); break; }
          }
        }
      }
    }

    if (target === 'global_script') {
      if (action !== 'delete') {
        if (typeof op.content === 'string' && op.content.trim()) {
          const jsErr = testJsSyntax(op.content);
          if (jsErr) errors.push(jsErr);
          const danger = checkDangerousCode(op.content);
          if (danger) errors.push(danger);
        }
        if (Array.isArray(op.patches)) {
          for (const p of op.patches) {
            const danger = checkDangerousCode(String(p?.replace ?? p?.after ?? ''));
            if (danger) { errors.push(danger); break; }
          }
        }
      }
    }

    validated.push({
      ...op,
      _idx: i,
      _isGlobalOp: true,
      _errors: errors,
      _warnings: warnings,
      _checked: errors.length === 0,
    });
  }
  return validated;
}

function validateExportFiles(exportFiles = []) {
  return (exportFiles || []).map((f, i) => {
    const errors = [];
    const ftype = String(f.fileType || 'tavern_helper_script').toLowerCase();
    const content = String(f.content || '');
    if (!content.trim() && ftype !== 'regex_json') {
      errors.push('导出文件内容为空');
    }
    if (ftype === 'tavern_helper_script' && content.trim()) {
      const jsErr = testJsSyntax(content);
      if (jsErr) errors.push(jsErr);
      const danger = checkDangerousCode(content);
      if (danger) errors.push(danger);
    }
    if (ftype === 'regex_json') {
      if (f.findRegex) {
        const rxErr = testRegexSyntax(f.findRegex);
        if (rxErr) errors.push(rxErr);
      }
      if (typeof f.replaceString === 'string' && f.replaceString.trim()) {
        const danger = checkDangerousCode(f.replaceString);
        if (danger) errors.push(danger);
      }
    }
    return {
      ...f,
      _idx: i,
      _errors: errors,
    };
  });
}
