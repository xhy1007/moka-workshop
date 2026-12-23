// ===== src/core/toolEngine.js =====
// 统筹/策划共享只读/验货工具引擎（19工具 · preset/card_mod 可用；质检可按原路径只读工作室简报/记录）
const MKW_PresetTools = (() => {
  const CATALOG = [
    {
      id: 'search_presets',
      label: '预设条目检索与全文精读',
      desc: '列出当前主预设/参考预设全部条目目录，或按关键词/identifier直接读取未勾选条目的完整正文',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '可选：检索关键词（匹配标题、identifier或正文）；留空则列出全部条目目录（含identifier/标题/开关/字数）' },
          identifier: { type: 'string', description: '可选：精确指定某条目的 identifier 或标题以读取其完整未截断正文' },
          scope: { type: 'string', description: '检索范围：current(当前目标预设，默认) | external(外部参考预设) | all(全部)' },
          includeFull: { type: 'boolean', description: '是否返回完整未截断正文（传 identifier 或命中<=5条时默认 true；列出全目录时为 false）' },
          limit: { type: 'integer', description: '最多返回条数，检索默认 15（上限 40），列全目录上限 150' },
        },
        required: [],
      },
    },
    {
      id: 'inspect_regex_scripts',
      label: '正则与脚本勘察',
      desc: '只读勘察当前角色卡与全局正则/脚本列表及源码',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', description: 'card(当前角色卡) | global(全局) | preset(当前预设绑定正则) | all(全部，默认)' },
          keyword: { type: 'string', description: '可选：按名称或内容过滤' },
          includeCode: { type: 'boolean', description: '是否返回正则替换串与脚本源码（默认 true）' },
        },
        required: [],
      },
    },
    {
      id: 'read_file_basket',
      label: '文件篮分片阅读',
      desc: '按文件名与行号/关键词/JSON路径分片精读文件篮里的附件',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: '文件篮中的文件名（留空则列出全部文件目录）' },
          keyword: { type: 'string', description: '可选：按关键词定位匹配行及上下文' },
          jsonPath: { type: 'string', description: '可选：针对大型 JSON 文件按路径按需探查结构（传 "__top_keys__" 列出顶层键与类型/长度，或传点分路径如 "prompts"、"prompt_order"）' },
          startLine: { type: 'integer', description: '起始行号（1-based，默认 1）' },
          lineCount: { type: 'integer', description: '读取行数（默认 120，上限 300）' },
        },
        required: [],
      },
    },
    {
      id: 'sample_chat_floors',
      label: '聊天楼层采样',
      desc: '采样当前酒馆聊天指定楼层或最近 N 层原文，排查排版与状态栏',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          count: { type: 'integer', description: '采样最近几楼（默认 4，上限 12）' },
          startFloor: { type: 'integer', description: '可选：指定起始楼层号（0-based）' },
          endFloor: { type: 'integer', description: '可选：指定结束楼层号（0-based，含）' },
        },
        required: [],
      },
    },
    {
      id: 'test_regex_live',
      label: '正则实景试跑',
      desc: '在真实楼层或测试文本上内存试跑正则，验证命中数与替换结果',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          findRegex: { type: 'string', description: '正则表达式（支持 /pattern/flags 或纯 pattern）' },
          flags: { type: 'string', description: '可选正则标志（如 gi、gm，默认 g）' },
          replaceString: { type: 'string', description: '可选替换字符串' },
          sampleText: { type: 'string', description: '测试文本；若留空则自动取最新一条 AI 楼层正文' },
          floorIndex: { type: 'integer', description: '可选：指定取聊天记录的第几楼作为测试文本' },
        },
        required: ['findRegex'],
      },
    },
    {
      id: 'dry_run_preset_patch',
      label: '补丁命中预演',
      desc: '在内存中预演一组 presetOperations，校验合法性与变更效果（绝不写盘）',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          presetOperations: {
            type: 'array',
            description: '待预演的 presetOperations 数组',
            items: { type: 'object' },
          },
        },
        required: ['presetOperations'],
      },
    },
    {
      id: 'search_worldbook_entries',
      label: '世界书跨书检索',
      desc: '按关键词跨世界书或指定世界书检索条目；传 bookName+uid 可读取完整正文（纯只读）',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '检索关键词（匹配标题、触发词或正文）；传 bookName+uid 读取完整正文时可留空' },
          bookName: { type: 'string', description: '可选：指定单本世界书名称，留空则跨已勾选/绑定世界书检索' },
          uid: { type: 'integer', description: '可选：与 bookName 搭配读取指定 uid 条目完整正文（不受片段上限限制）' },
          includeFull: { type: 'boolean', description: '是否返回命中条目的完整正文（默认 false 返回片段）' },
          limit: { type: 'integer', description: '最多返回条数，默认 15，上限 30' },
        },
        required: [],
      },
    },
    {
      id: 'inspect_chat_variables',
      label: '当前变量树快照',
      desc: '读取当前聊天变量树快照，支持按路径下钻查询',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '可选点分路径，如 stat_data.好感度（留空返回顶层摘要）' },
        },
        required: [],
      },
    },
    {
      id: 'inspect_card_overview',
      label: '当前卡技术栈速览',
      desc: '查看当前角色卡绑定的世界书、局部正则/脚本与聊天变量概览',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
    {
      id: 'validate_syntax_and_macros',
      label: '语法与标签校验',
      desc: '校验 JSON、正则表达式、HTML/XML 标签闭合及酒馆宏配对',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: '校验类型：json | regex | tags | macros | all（默认 all）' },
          code: { type: 'string', description: '待校验的源码或文本' },
        },
        required: ['code'],
      },
    },
    {
      id: 'inspect_st_environment',
      label: '酒馆环境与扩展总览',
      desc: '只读扫描酒馆/TauriTavern 版本、运行模式及全部已装内置与第三方 Git 扩展清单',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          includeBuiltin: { type: 'boolean', description: '是否包含内置扩展（默认 true）' },
        },
        required: [],
      },
    },
    {
      id: 'inspect_extension_detail',
      label: '单插件配置与元数据深查',
      desc: '按扩展名只读拉取 manifest.json、脱敏后的 extension_settings 与当前聊天 chat_metadata 关联摘要（排查插件/数据库异常）',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          extensionName: { type: 'string', description: '扩展名或关键词（如 st-chatu8、Prompt Template、龙血玄黄、故事神谕）' },
          includeChatMetadata: { type: 'boolean', description: '是否同时检索当前聊天 chat_metadata 关联键（默认 true）' },
        },
        required: ['extensionName'],
      },
    },
    {
      id: 'diff_two_presets',
      label: '双预设/文件结构化对比',
      desc: '1 轮直接比对两份预设或文件篮 JSON 的新增、删除、改动条目与开关/字数差异（免分片翻找）',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          leftSource: { type: 'string', description: '基准来源：current(当前主预设) | preset:<名称> | basket:<文件名>' },
          rightSource: { type: 'string', description: '对比来源：current(当前主预设) | preset:<名称> | basket:<文件名>' },
          maxDiffItems: { type: 'integer', description: '最多返回差异条目数（默认 30，上限 80）' },
        },
        required: ['leftSource', 'rightSource'],
      },
    },
    {
      id: 'audit_preset_integrity',
      label: '预设宏与标签一键体检',
      desc: '静态扫描指定预设或文件篮 JSON 的悬空变量宏、未闭合标签、重复 ID 与尾部收束规则冲突',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: '体检目标：current(当前主预设，默认) | preset:<名称> | basket:<文件名>' },
        },
        required: [],
      },
    },
    {
      id: 'read_asset_full',
      label: '资产全文读取',
      desc: '按 card/preset/global 与 regex/script 读取完整正则或脚本正文，支持分页；不再受列表截断限制',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', description: 'card(当前角色卡) | preset(当前预设) | global(全局)' },
          kind: { type: 'string', description: 'regex 或 script' },
          id: { type: 'string', description: '资产 id（优先）' },
          name: { type: 'string', description: '资产名称（没有 id 时用）' },
          offset: { type: 'integer', description: '从第几个字符开始读取，默认 0' },
          limit: { type: 'integer', description: '读取字符数，默认 30000，上限 100000' },
        },
        required: ['scope', 'kind'],
      },
    },
    {
      id: 'search_asset_references',
      label: '跨资产引用定位',
      desc: '在角色卡局部正则/脚本、绑定/勾选世界书、当前预设条目/正则/脚本、全局正则/脚本中搜索变量名/关键词/宏，返回命中来源',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '要查找的变量名、字段、宏、标记或文本片段' },
          scopes: { type: 'string', description: '可选：card,preset,global,worldbook 逗号分隔；默认全部' },
          limit: { type: 'integer', description: '最多命中条数，默认 20，上限 60' },
        },
        required: ['keyword'],
      },
    },
    {
      id: 'read_studio_brief',
      label: '读取工作室交接简报',
      desc: '读取当前/指定工作室 Brief（目标、方案、决策、待办、约束、确认状态）；留空 id 可列出待处理简报',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选 Brief id；留空列出当前部门相关简报' },
          includeLogs: { type: 'boolean', description: '是否附带该简报相关近期工作记录（默认 true）' },
        },
        required: [],
      },
    },
    {
      id: 'read_studio_log',
      label: '读取工作室工作记录',
      desc: '读取当前项目/部门近期结构化工作记录（方案、预览、应用、撤回、交接、确认等）',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: '可选项目 id' },
          dept: { type: 'string', description: '可选部门：preset/chat/diag，留空全部' },
          limit: { type: 'integer', description: '最多返回条数，默认 30，上限 100' },
        },
        required: [],
      },
    },
    {
      id: 'dry_run_asset_operations',
      label: '资产操作统一预演',
      desc: '在内存中预演 regexOperations / scriptOperations / presetOperations / worldbookOperations / globalOperations，返回命中目标、校验与禁删拦截结果（绝不写盘）',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          regexOperations: { type: 'array', description: '待预演 regexOperations', items: { type: 'object' } },
          scriptOperations: { type: 'array', description: '待预演 scriptOperations', items: { type: 'object' } },
          presetOperations: { type: 'array', description: '待预演 presetOperations', items: { type: 'object' } },
          worldbookOperations: { type: 'array', description: '待预演 worldbookOperations', items: { type: 'object' } },
          globalOperations: { type: 'array', description: '待预演 globalOperations', items: { type: 'object' } },
        },
        required: [],
      },
    },
  ];

  const TOOL_PACKS = {
    preset_edit: {
      label: '改预设/缝合',
      ids: ['search_presets', 'read_file_basket', 'dry_run_preset_patch', 'dry_run_asset_operations', 'diff_two_presets', 'audit_preset_integrity', 'read_asset_full', 'search_asset_references', 'read_studio_brief', 'read_studio_log'],
    },
    card_edit: {
      label: '改卡/世界书',
      ids: ['inspect_card_overview', 'search_worldbook_entries', 'inspect_regex_scripts', 'read_asset_full', 'search_asset_references', 'read_file_basket', 'validate_syntax_and_macros', 'dry_run_asset_operations', 'test_regex_live', 'sample_chat_floors', 'read_studio_brief', 'read_studio_log'],
    },
    card_script: {
      label: '改卡脚本/正则',
      ids: ['inspect_card_overview', 'inspect_regex_scripts', 'read_asset_full', 'search_asset_references', 'validate_syntax_and_macros', 'dry_run_asset_operations', 'test_regex_live'],
    },
    troubleshoot: {
      label: '排雷/查插件',
      ids: ['inspect_st_environment', 'inspect_extension_detail', 'inspect_regex_scripts', 'read_asset_full', 'search_asset_references', 'sample_chat_floors', 'test_regex_live', 'inspect_chat_variables', 'validate_syntax_and_macros', 'read_studio_brief', 'read_studio_log'],
    },
  };

  function isSelfWorkshopAsset(name = '', id = '') {
    const s = `${String(name || '')} ${String(id || '')}`;
    return /幕后工坊|魔卡工坊|万能助手|st-waneng-assistant|backstage[-_]workshop|moka[-_]workshop/i.test(s);
  }

  function isSensitiveKeyName(k) {
    const key = String(k || '');
    const isBenignKey = /^(?:hotkey|keybind|shortcut|max[_-]?tokens?|token[_-]?limit|context[_-]?tokens?|prompt[_-]?tokens?|completion[_-]?tokens?|primary[_-]?key|sort[_-]?key|cache[_-]?key|group[_-]?key|card[_-]?key)$/i.test(key);
    return !isBenignKey && /key|token|secret|password|passwd|auth(?!or(?!iz))|cookie|credential|webhook|bearer|private/i.test(key);
  }

  function sanitizeSensitiveString(raw, maxLen = 1200) {
    let out = String(raw ?? '');
    if (!out) return out;
    // 1. URL Basic Auth credentials: https://user:pass@host -> https://***:***@host
    out = out.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@?#]+):([^/\s@?#]+)@/g, '$1***:***@');
    // 2. Bearer / Basic Authorization tokens & raw Authorization headers
    out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');
    out = out.replace(/\b(Authorization\s*[:=]\s*)(?!Bearer\b|Basic\b|\[REDACTED\])[^\s,'";\n]{8,}/gi, '$1[REDACTED]');
    // 3. JWTs
    out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
    // 4. Common API keys / tokens
    out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[ous]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g, '[REDACTED]');
    // 5. Inline JSON-quoted key/value secrets
    out = out.replace(/("(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|client[_-]?secret|secret|password|passwd|cookie|authorization)"\s*:\s*")([^"\n]{4,})(")/gi, (m, p1, val, p3) => (
      /^(?:true|false|null|none|undefined|\[REDACTED\])$/i.test(val.trim()) ? m : `${p1}[REDACTED]${p3}`
    ));
    // 6. Inline key=value / key: value secrets
    out = out.replace(/(^|[\s,&;?(])(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|client[_-]?secret|secret|password|passwd|cookie)(\s*[:=]\s*)(["']?)([^\s&;,"'}\n]{4,})\4/gi, (m, p1, p2, p3, q, val) => (
      /^(?:true|false|null|none|undefined|\[REDACTED\])$/i.test(val.trim()) ? m : `${p1}${p2}${p3}${q}[REDACTED]${q}`
    ));
    if (maxLen > 0 && out.length > maxLen) {
      return `${out.slice(0, maxLen)}…(len:${out.length})`;
    }
    return out;
  }

  function sanitizeSensitiveObj(val, depth = 0) {
    if (depth > 6) return '[MAX_DEPTH]';
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return sanitizeSensitiveString(val, 1200);
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.slice(0, 40).map((it) => sanitizeSensitiveObj(it, depth + 1));
    const out = {};
    const keys = Object.keys(val).slice(0, 60);
    for (const k of keys) {
      if (isSensitiveKeyName(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeSensitiveObj(val[k], depth + 1);
      }
    }
    return out;
  }

  function extractPresetEntriesForTool(sourceSpec, ctxBag) {
    const spec = String(sourceSpec || 'current').trim();
    const normEntry = (e, idx) => ({
      id: String(e?.id || e?.identifier || e?.name || `idx_${idx}`),
      name: String(e?.name || e?.identifier || `条目#${idx + 1}`),
      role: String(e?.role || 'system'),
      enabled: e?.enabled !== false,
      content: String(e?.content || ''),
    });
    const parseJsonEntries = (rawText, fallbackName) => {
      const obj = JSON.parse(String(rawText || '{}'));
      if (Array.isArray(obj?.prompts)) {
        return { name: String(obj.name || fallbackName), entries: obj.prompts.map(normEntry) };
      }
      if (obj && typeof obj === 'object') {
        const topKeys = Object.keys(obj);
        if (topKeys.length === 1 && Array.isArray(obj[topKeys[0]]?.entries)) {
          return { name: topKeys[0], entries: obj[topKeys[0]].entries.map(normEntry) };
        }
        if (Array.isArray(obj.entries)) {
          return { name: String(obj.name || fallbackName), entries: obj.entries.map(normEntry) };
        }
      }
      throw new Error(`无法从「${fallbackName}」识别预设条目数组（prompts 或 entries）`);
    };

    if (!spec || spec === 'current') {
      return {
        name: String(ctxBag.currentPresetName || '当前主预设'),
        entries: (Array.isArray(ctxBag.currentEntries) ? ctxBag.currentEntries : []).map(normEntry),
      };
    }
    if (spec.toLowerCase().startsWith('basket:')) {
      const fname = spec.slice(7).trim();
      const pool = Array.isArray(ctxBag.attachments) ? ctxBag.attachments : [];
      const hit = pool.find((a) => String(a?.name || '') === fname) || pool.find((a) => String(a?.name || '').toLowerCase().includes(fname.toLowerCase()));
      if (!hit) throw new Error(`文件篮中未找到「${fname}」`);
      return parseJsonEntries(hit.content, hit.name);
    }
    if (spec.toLowerCase().startsWith('preset:')) {
      const pname = spec.slice(7).trim();
      const exts = Array.isArray(ctxBag.externalPresets) ? ctxBag.externalPresets : [];
      const hit = exts.find((ep) => String(ep?.name || '') === pname) || exts.find((ep) => String(ep?.name || '').toLowerCase().includes(pname.toLowerCase()));
      if (hit) {
        return { name: hit.name, entries: (hit.entries || []).map(normEntry) };
      }
      throw new Error(`参考预设中未找到「${pname}」`);
    }
    // 兜底：按文件名或参考预设名模糊匹配
    const pool = Array.isArray(ctxBag.attachments) ? ctxBag.attachments : [];
    const bHit = pool.find((a) => String(a?.name || '').toLowerCase() === spec.toLowerCase() || String(a?.name || '').toLowerCase().includes(spec.toLowerCase()));
    if (bHit) return parseJsonEntries(bHit.content, bHit.name);
    const exts = Array.isArray(ctxBag.externalPresets) ? ctxBag.externalPresets : [];
    const pHit = exts.find((ep) => String(ep?.name || '').toLowerCase().includes(spec.toLowerCase()));
    if (pHit) return { name: pHit.name, entries: (pHit.entries || []).map(normEntry) };
    throw new Error(`未找到来源「${spec}」（可用 current、preset:<名> 或 basket:<文件名>）`);
  }

  const CATALOG_BY_ID = {};
  CATALOG.forEach((t) => { CATALOG_BY_ID[t.id] = t; });
  const RECOMMENDED_IDS = CATALOG.filter((t) => t.recommended).map((t) => t.id);

  function getCatalog() {
    return CATALOG.map((t) => ({ id: t.id, label: t.label, desc: t.desc, recommended: t.recommended }));
  }

  function getToolLabel(id) {
    return CATALOG_BY_ID[id]?.label || String(id || '');
  }

  function getToolDefinitions(selectedIds = null, moduleKey = '') {
    // 统筹与策划均可使用共享只读/验货工具；其他模块保持旧边界（质检通过自身诊断上下文只读）
    if (!['preset', 'card_mod', 'chat'].includes(String(moduleKey || ''))) return [];
    const deptLabel = String(moduleKey || '') === 'preset' ? '统筹' : '策划';
    const wanted = new Set(Array.isArray(selectedIds) ? selectedIds : RECOMMENDED_IDS);
    return CATALOG.filter((t) => wanted.has(t.id)).map((t) => ({
      type: 'function',
      function: {
        name: t.id,
        description: `【${deptLabel}只读工具】${t.label}：${t.desc}`,
        parameters: t.parameters,
      },
    }));
  }

  function detectReDoSRegexPattern(pattern) {
    const p = String(pattern || '');
    if (p.length > 4096) return '正则源码超过 4096 字符，已拒绝执行';
    const stack = [];
    for (let i = 0; i < p.length; i++) {
      const ch = p[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '[') {
        let j = i + 1;
        let esc = false;
        for (; j < p.length; j++) {
          if (esc) { esc = false; continue; }
          if (p[j] === '\\') { esc = true; continue; }
          if (p[j] === ']') break;
        }
        i = j;
        continue;
      }
      if (ch === '(') {
        const frame = { hasQuant: false };
        stack.push(frame);
        if (p[i + 1] === '?') i++;
        continue;
      }
      if (ch === ')') {
        const frame = stack.pop() || { hasQuant: false };
        let j = i + 1;
        while (j < p.length && /\s/.test(p[j])) j++;
        const next = p[j];
        let outerQuant = false;
        if (next === '+' || next === '*' || next === '?') outerQuant = true;
        else if (next === '{' && /^\{\d+(?:,\d*)?\}/.test(p.slice(j))) outerQuant = true;
        if (frame.hasQuant && outerQuant) return '检测到嵌套量词（可能触发 ReDoS）';
        if (outerQuant && stack.length > 0) stack[stack.length - 1].hasQuant = true;
        continue;
      }
      if (ch === '+' || ch === '*' || ch === '?' || (ch === '{' && /^\{\d+(?:,\d*)?\}/.test(p.slice(i)))) {
        const isGroupPrefixQ = ch === '?' && i > 0 && p[i - 1] === '(';
        if (!isGroupPrefixQ && stack.length > 0) stack[stack.length - 1].hasQuant = true;
      }
    }
    return '';
  }

  function parseRegexInput(raw, fallbackFlags = 'g') {
    const s = String(raw || '').trim();
    if (!s) throw new Error('findRegex 不能为空');
    const m = s.match(/^\/([\s\S]+)\/([a-z]*)$/i);
    if (m) {
      return new RegExp(m[1], m[2] || fallbackFlags || 'g');
    }
    return new RegExp(s, String(fallbackFlags || 'g'));
  }

  function getToolTopWin() {
    return typeof getTopWin === 'function' ? getTopWin() : (typeof window !== 'undefined' ? window : {});
  }

  function getToolPresetRaw() {
    try {
      const topWin = getToolTopWin();
      const raw = topWin?.TavernHelper?.getPreset?.('in_use');
      if (raw && typeof raw === 'object') return raw;
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      return ctx?.chatCompletionSettings || topWin?.oai_settings || null;
    } catch { return null; }
  }

  function normalizeToolAsset(scope, kind, rawObj, idx) {
    const raw = rawObj && typeof rawObj === 'object' ? rawObj : {};
    const isRegex = kind === 'regex';
    const name = isRegex
      ? String(raw.scriptName || raw.name || raw.id || `正则#${idx + 1}`)
      : String(raw.name || raw.scriptName || raw.id || `脚本#${idx + 1}`);
    const id = String(raw.id || raw.scriptName || raw.name || `${scope}_${kind}_${idx}`);
    const content = isRegex
      ? { findRegex: String(raw.findRegex || ''), replaceString: String(raw.replaceString || '') }
      : String(raw.content || '');
    const fullText = isRegex ? `${content.findRegex}\n${content.replaceString}` : content;
    return {
      scope,
      kind,
      id,
      name,
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : !raw.disabled,
      disabled: raw.disabled !== undefined ? Boolean(raw.disabled) : (raw.enabled !== undefined ? !raw.enabled : false),
      content,
      fullText,
      index: idx,
      meta: raw,
    };
  }

  async function readToolAssetCollection(scope, kind) {
    const sc = String(scope || '').trim().toLowerCase();
    const kd = String(kind || '').trim().toLowerCase();
    if (!['card', 'preset', 'global'].includes(sc)) return [];
    if (!['regex', 'script'].includes(kd)) return [];
    const out = [];
    try {
      if (sc === 'card') {
        const info = typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : null;
        if (!info?.available) return [];
        const arr = kd === 'regex' ? (info.regexScripts || []) : (info.helperScripts || []);
        arr.forEach((raw, idx) => out.push(normalizeToolAsset('card', kd, raw, idx)));
        return out;
      }
      if (sc === 'preset') {
        const rawP = getToolPresetRaw();
        const ext = rawP?.extensions && typeof rawP.extensions === 'object' ? rawP.extensions : {};
        let arr = [];
        if (kd === 'regex') {
          arr = [
            ...(Array.isArray(ext?.SPreset?.RegexBinding?.regexes) ? ext.SPreset.RegexBinding.regexes : []),
            ...(Array.isArray(ext?.regex_scripts) ? ext.regex_scripts : []),
          ];
        } else {
          const th = ext?.tavern_helper;
          if (Array.isArray(th?.scripts)) arr.push(...th.scripts);
          else if (Array.isArray(th)) arr.push(...th);
          if (Array.isArray(ext?.TavernHelper_scripts)) arr.push(...ext.TavernHelper_scripts);
          if (Array.isArray(ext?.tavern_helper_scripts)) arr.push(...ext.tavern_helper_scripts);
          if (Array.isArray(rawP?.TavernHelper_scripts)) arr.push(...rawP.TavernHelper_scripts);
          if (Array.isArray(rawP?.tavern_helper)) arr.push(...rawP.tavern_helper);
        }
        arr.forEach((raw, idx) => out.push(normalizeToolAsset('preset', kd, raw, idx)));
        return out;
      }
      if (sc === 'global') {
        let scan = null;
        try { if (typeof scanEnvironmentAssets === 'function') scan = await scanEnvironmentAssets(); } catch {}
        const arr = kd === 'regex'
          ? (scan?.globalAssets?.allGlobalRegexes || scan?.globalAssets?.regexes || [])
          : (scan?.globalAssets?.allGlobalScripts || scan?.globalAssets?.scripts || []);
        arr.forEach((item, idx) => out.push(normalizeToolAsset('global', kd, item?.raw || item, idx)));
        return out;
      }
    } catch {}
    return out;
  }

  function findToolAsset(list, id, name) {
    const sid = String(id || '').trim();
    const sname = String(name || '').trim();
    if (sid) {
      const hit = list.find((x) => String(x.id || '') === sid);
      if (hit) return hit;
    }
    if (sname) {
      const exact = list.filter((x) => String(x.name || '') === sname);
      if (exact.length === 1) return exact[0];
      const lower = sname.toLowerCase();
      const ci = list.filter((x) => String(x.name || '').toLowerCase() === lower);
      if (ci.length === 1) return ci[0];
    }
    return null;
  }

  function flattenToolWorldbookEntries(ctxBag) {
    const out = [];
    const pushBook = (bookName, entries) => {
      const arr = Array.isArray(entries) ? entries : (entries && typeof entries === 'object' ? Object.values(entries) : []);
      arr.forEach((e) => {
        if (e && typeof e === 'object') out.push({ book: String(bookName || e.book || e.bookName || ''), entry: e });
      });
    };
    try {
      const items = Array.isArray(ctxBag?.wbItems) ? ctxBag.wbItems : [];
      items.forEach((item) => {
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item.entries)) pushBook(item.bookName || item.book || item.name || '', item.entries);
        else if (item.entries && typeof item.entries === 'object') pushBook(item.bookName || item.book || item.name || '', item.entries);
        else pushBook(item.book || item.bookName || '', [item]);
      });
      if (out.length === 0 && typeof getCurrentCharInfo === 'function') {
        const bound = String(getCurrentCharInfo()?.boundBook || '').trim();
        if (bound && typeof loadWorldbookData === 'function') {
          // loadWorldbookData 是异步；下方 search_asset_references 分支会 await 补充绑定书
        }
      }
    } catch {}
    return out;
  }

  async function executeTool(toolCall, ctxBag = {}) {
    const rawFnName = String(toolCall?.function?.name || '').trim();
    const fnName = rawFnName === 'read_basket_file' ? 'read_file_basket' : rawFnName;
    const modKey = String(ctxBag.moduleKey || '');
    const diagStudioRead = modKey === 'diag' && ['read_studio_brief', 'read_studio_log'].includes(fnName);
    if (!['preset', 'card_mod', 'chat'].includes(modKey) && !diagStudioRead) {
      return { ok: false, summary: '作用域拦截', resultText: '安全拦截：业务工具仅允许在「统筹」或「策划」模块调用（质检仅可只读检修工作室简报/记录）。' };
    }
    if (!CATALOG_BY_ID[fnName]) {
      return { ok: false, summary: '未知工具', resultText: `未知工具：${rawFnName}` };
    }
    let args = {};
    try {
      const rawArgs = toolCall?.function?.arguments;
      args = typeof rawArgs === 'string' && rawArgs.trim()
        ? JSON.parse(rawArgs)
        : (rawArgs && typeof rawArgs === 'object' ? rawArgs : {});
    } catch {
      return { ok: false, summary: '参数解析失败', resultText: `工具 ${fnName} 参数 JSON 解析失败，请检查参数格式。` };
    }

    try {
      if (fnName === 'search_presets') {
        const kw = String(args.keyword || '').trim().toLowerCase();
        const targetId = String(args.identifier || '').trim().toLowerCase();
        const scope = String(args.scope || 'current').trim().toLowerCase();
        const isDirListing = !kw && !targetId;
        const lim = isDirListing
          ? Math.min(150, Math.max(1, Number(args.limit) || 120))
          : Math.min(40, Math.max(1, Number(args.limit) || 15));
        const rawHits = [];
        const scanEntries = (sourceName, list) => {
          for (const e of (Array.isArray(list) ? list : [])) {
            if (!e) continue;
            const name = String(e.name || '');
            const id = String(e.identifier || e.id || '');
            const content = String(e.content || '');
            const idLower = id.toLowerCase();
            const nameLower = name.toLowerCase();
            if (targetId) {
              if (idLower === targetId || nameLower === targetId || idLower.includes(targetId) || nameLower.includes(targetId)) {
                rawHits.push({ source: sourceName, identifier: id, name, role: e.role || 'system', enabled: e.enabled !== false, chars: content.length, content });
              }
            } else if (!kw || nameLower.includes(kw) || idLower.includes(kw) || content.toLowerCase().includes(kw)) {
              rawHits.push({ source: sourceName, identifier: id, name, role: e.role || 'system', enabled: e.enabled !== false, chars: content.length, content });
            }
          }
        };
        if (scope === 'all' || scope === 'current') {
          scanEntries(`当前预设:${ctxBag.currentPresetName || ''}`, ctxBag.currentEntries || []);
        }
        if (scope === 'all' || scope === 'external') {
          for (const ext of (Array.isArray(ctxBag.externalPresets) ? ctxBag.externalPresets : [])) {
            scanEntries(`参考预设:${ext?.name || ''}`, ext?.entries || []);
          }
        }
        const slicedRaw = rawHits.slice(0, lim);
        const wantFull = isDirListing
          ? false
          : (args.includeFull === true || Boolean(targetId) || (args.includeFull !== false && slicedRaw.length <= 5));
        const entries = slicedRaw.map((h) => {
          if (isDirListing) {
            return { source: h.source, identifier: h.identifier, name: h.name, role: h.role, enabled: h.enabled, chars: h.chars };
          }
          if (wantFull) {
            return { source: h.source, identifier: h.identifier, name: h.name, role: h.role, enabled: h.enabled, chars: h.chars, content: h.content };
          }
          return { source: h.source, identifier: h.identifier, name: h.name, role: h.role, enabled: h.enabled, chars: h.chars, snippet: h.content.slice(0, 900) };
        });
        return {
          ok: true,
          summary: isDirListing
            ? `列出目录 ${entries.length}/${rawHits.length} 条`
            : `命中 ${rawHits.length} 条（返回 ${entries.length} 条${wantFull ? '·完整正文' : '·片段'}）`,
          resultText: JSON.stringify({
            currentPresetName: String(ctxBag.currentPresetName || ''),
            mode: isDirListing ? 'directory' : (wantFull ? 'full_content' : 'snippet'),
            keyword: kw,
            identifier: targetId,
            totalMatched: rawHits.length,
            returned: entries.length,
            entries,
          }, null, 2),
        };
      }

      if (fnName === 'inspect_regex_scripts') {
        const scope = String(args.scope || 'all').trim().toLowerCase();
        const kw = String(args.keyword || '').trim().toLowerCase();
        const inc = args.includeCode !== false;
        const out = { cardRegexes: [], cardScripts: [], globalRegexes: [], globalScripts: [], presetRegexes: [], gitPlugins: [] };
        const matchKw = (name, body) => !kw || String(name || '').toLowerCase().includes(kw) || String(body || '').toLowerCase().includes(kw);

        if ((scope === 'all' || scope === 'card') && typeof inspectCurrentCharacterCard === 'function') {
          const info = inspectCurrentCharacterCard();
          if (info?.available) {
            out.cardRegexes = (info.regexScripts || [])
              .filter((r) => !isSelfWorkshopAsset(r.scriptName, r.id) && matchKw(r.scriptName, `${r.findRegex || ''}\n${r.replaceString || ''}`))
              .map((r, i) => ({
                index: i,
                name: r.scriptName || '',
                disabled: Boolean(r.disabled),
                placement: r.placement || [],
                findRegex: inc ? String(r.findRegex || '') : '(omitted)',
                replaceString: inc ? String(r.replaceString || '') : '(omitted)',
              }));
            out.cardScripts = (info.helperScripts || [])
              .filter((s) => !isSelfWorkshopAsset(s.name, s.id) && matchKw(s.name, s.content))
              .map((s, i) => ({
                index: i,
                name: s.name || '',
                enabled: s.enabled !== false,
                content: inc ? String(s.content || '') : '(omitted)',
              }));
          }
        }
        if ((scope === 'all' || scope === 'global') && typeof scanEnvironmentAssets === 'function') {
          const scan = await scanEnvironmentAssets();
          const gRx = scan?.globalAssets?.allGlobalRegexes || [];
          const gSc = scan?.globalAssets?.allGlobalScripts || [];
          out.globalRegexes = gRx
            .filter((r) => !isSelfWorkshopAsset(r.name, r.id) && matchKw(r.name, r.raw?.findRegex || ''))
            .slice(0, 30)
            .map((r) => ({
              id: r.id,
              name: r.name,
              enabled: r.enabled,
              findRegex: inc ? String(r.raw?.findRegex || '') : '(omitted)',
              replaceString: inc ? String(r.raw?.replaceString || '') : '(omitted)',
            }));
          out.globalScripts = gSc
            .filter((s) => !isSelfWorkshopAsset(s.name, s.id) && matchKw(s.name, s.raw?.content || ''))
            .slice(0, 20)
            .map((s) => ({
              id: s.id,
              name: s.name,
              enabled: s.enabled,
              size: s.kbStr || '',
              content: inc ? String(s.raw?.content || '') : '(omitted)',
            }));
        }
        if (scope === 'all' || scope === 'preset') {
          try {
            const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
            const rawP = topWin?.TavernHelper?.getPreset?.('in_use');
            let pRxRaw = [
              ...(Array.isArray(rawP?.extensions?.SPreset?.RegexBinding?.regexes) ? rawP.extensions.SPreset.RegexBinding.regexes : []),
              ...(Array.isArray(rawP?.extensions?.regex_scripts) ? rawP.extensions.regex_scripts : []),
            ];
            if (pRxRaw.length === 0) {
              const stCtx = typeof getSTContext === 'function'
                ? getSTContext()
                : (typeof topWin?.SillyTavern?.getContext === 'function' ? topWin.SillyTavern.getContext() : null);
              const oai = topWin?.oai_settings || stCtx?.chatCompletionSettings || null;
              const oaiRx = [
                ...(Array.isArray(oai?.extensions?.SPreset?.RegexBinding?.regexes) ? oai.extensions.SPreset.RegexBinding.regexes : []),
                ...(Array.isArray(oai?.extensions?.regex_scripts) ? oai.extensions.regex_scripts : []),
              ];
              if (oaiRx.length > 0) pRxRaw = oaiRx;
            }
            out.presetRegexes = pRxRaw
              .filter((r) => !isSelfWorkshopAsset(r?.scriptName || r?.name, r?.id) && matchKw(r?.scriptName || r?.name, `${r?.findRegex || ''}\n${r?.replaceString || ''}`))
              .slice(0, 25)
              .map((r, i) => ({
                index: i,
                name: String(r?.scriptName || r?.name || `预设正则#${i + 1}`),
                disabled: Boolean(r?.disabled),
                findRegex: inc ? String(r?.findRegex || '') : '(omitted)',
                replaceString: inc ? String(r?.replaceString || '') : '(omitted)',
              }));
          } catch {}
        }
        if (scope === 'all' || scope === 'global' || scope === 'git') {
          try {
            const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
            const topDoc = topWin?.document;
            const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
            const es = ctx?.extensionSettings || {};
            const disabledSet = new Set(Array.isArray(es.disabledExtensions) ? es.disabledExtensions.map((x) => String(x || '').toLowerCase()) : []);
            const normKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
            const fetchTextSafe = async (u, ms = 3500) => {
              const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
              if (!fetcher || !u) return '';
              const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
              const t = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, ms) : null;
              try {
                const r = await fetcher(u, { credentials: 'same-origin', signal: ctrl?.signal });
                return r && r.ok ? await r.text() : '';
              } catch { return ''; } finally { if (t) clearTimeout(t); }
            };
            const dirMap = new Map();
            const ensureDir = (dir, baseUrl) => {
              const k = dir.toLowerCase();
              if (!dirMap.has(k)) {
                const isDis = disabledSet.has(`third-party/${dir}`.toLowerCase()) || disabledSet.has(k);
                dirMap.set(k, { dir, baseUrl, enabled: !isDis, scriptSrcs: [] });
              }
              return dirMap.get(k);
            };
            if (topDoc?.querySelectorAll) {
              topDoc.querySelectorAll('script[src*="extensions/third-party/"]').forEach((sc) => {
                const raw = String(sc.getAttribute('src') || sc.src || '').trim();
                const m = raw.match(/(.*extensions\/third-party\/([^/?#]+))/i);
                if (m && m[2]) {
                  const dir = decodeURIComponent(m[2]);
                  if (!isSelfWorkshopAsset(dir, dir)) {
                    const rec = ensureDir(dir, m[1].replace(/\/+$/, ''));
                    if (raw && !rec.scriptSrcs.includes(raw)) rec.scriptSrcs.push(raw);
                  }
                }
              });
              topDoc.querySelectorAll('link[href*="extensions/third-party/"]').forEach((lk) => {
                const raw = String(lk.getAttribute('href') || lk.href || '').trim();
                const m = raw.match(/(.*extensions\/third-party\/([^/?#]+))/i);
                if (m && m[2]) {
                  const dir = decodeURIComponent(m[2]);
                  if (!isSelfWorkshopAsset(dir, dir)) ensureDir(dir, m[1].replace(/\/+$/, ''));
                }
              });
            }
            const skipKeys = new Set([
              'regex', 'tavern_helper', 'JS-Slash-Runner', 'tavern_helper_scripts', 'disabledExtensions',
              'expressions', 'memory', 'variables', 'connectionManager', 'tts', 'translate', 'sd', 'caption',
              'vectors', 'rvc', 'websearch', 'quickReply', 'quickReplyV2', 'objectives', 'chromadb',
            ]);
            const matchedEsKeys = new Set();
            let hydratedCount = 0;
            for (const rec of dirMap.values()) {
              const dn = normKey(rec.dir);
              let mergedCfg = null;
              Object.entries(es).forEach(([k, v]) => {
                if (skipKeys.has(k) || !v || typeof v !== 'object') return;
                const kn = normKey(k);
                if (kn && (kn === dn || (kn.length >= 4 && (dn.includes(kn) || kn.includes(dn))))) {
                  mergedCfg = mergedCfg || {};
                  mergedCfg[k] = sanitizeSensitiveObj(v);
                  matchedEsKeys.add(k);
                }
              });
              const cfgTxt = mergedCfg ? JSON.stringify(mergedCfg) : '';
              if (!matchKw(rec.dir, rec.scriptSrcs.join(' ') + ' ' + cfgTxt)) continue;
              const entry = {
                name: rec.dir,
                source: 'third-party-git',
                enabled: rec.enabled,
                baseUrl: sanitizeSensitiveString(rec.baseUrl, 500),
                config: inc && cfgTxt ? cfgTxt : undefined,
              };
              if (inc && hydratedCount < 5) {
                hydratedCount += 1;
                const mTxt = await fetchTextSafe(`${rec.baseUrl}/manifest.json`, 3500);
                if (mTxt) {
                  entry.manifest = sanitizeSensitiveString(mTxt, 0);
                  try {
                    const mObj = JSON.parse(mTxt);
                    if (mObj?.display_name) entry.displayName = String(mObj.display_name);
                    if (mObj?.js) {
                      const jsUrl = `${rec.baseUrl}/${String(mObj.js).replace(/^\.?\/+/, '')}`;
                      if (!rec.scriptSrcs.includes(jsUrl)) rec.scriptSrcs.push(jsUrl);
                    }
                  } catch {}
                }
                const entryJsUrl = rec.scriptSrcs[0] || `${rec.baseUrl}/index.js`;
                const jsTxt = await fetchTextSafe(entryJsUrl, 3500);
                if (jsTxt) entry.codeSnippet = sanitizeSensitiveString(jsTxt, 0);
              }
              out.gitPlugins.push(entry);
            }
            Object.entries(es).forEach(([k, v]) => {
              if (skipKeys.has(k) || matchedEsKeys.has(k) || !v || typeof v !== 'object' || isSelfWorkshopAsset(k, k)) return;
              const rawStr = JSON.stringify(sanitizeSensitiveObj(v));
              if (rawStr.length < 80) return;
              if (!matchKw(k, rawStr)) return;
              const isDis = disabledSet.has(`third-party/${k}`.toLowerCase()) || disabledSet.has(k.toLowerCase());
              out.gitPlugins.push({
                name: k,
                source: 'extensionSettings',
                enabled: !isDis,
                config: inc ? rawStr : '(omitted)',
              });
            });
            out.gitPlugins = out.gitPlugins.slice(0, 40);
          } catch {}
        }
        out.scanLimits = {
          globalRegexes: 30,
          globalScripts: 20,
          presetRegexes: 25,
          gitPlugins: 40,
          note: '列表有显示上限；若目标正则/脚本未出现，请用 keyword 缩小检索，并检查导入层级（角色卡局部/全局/预设正则）及启用/绑定开关。',
        };
        const total = out.cardRegexes.length + out.cardScripts.length + out.globalRegexes.length + out.globalScripts.length + out.presetRegexes.length + out.gitPlugins.length;
        return {
          ok: true,
          summary: `勘察到 ${total} 项正则/脚本（含显示上限提示）`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      if (fnName === 'read_file_basket' || fnName === 'read_basket_file') {
        const pool = Array.isArray(ctxBag.attachments) ? ctxBag.attachments : [];
        const fname = String(args.filename || '').trim();
        if (!fname) {
          const LARGE_FILE_BYTES = 1024 * 1024;
          const SAMPLE_BYTES = 64 * 1024;
          const listing = pool.map((a) => {
            const raw = String(a?.content || '');
            const approxBytes = Number(a?.bytes) > 0 ? Number(a.bytes) : raw.length;
            const isLarge = raw.length > LARGE_FILE_BYTES || approxBytes > LARGE_FILE_BYTES;
            let lineCount = 0;
            let linesEstimated = false;
            if (raw.length > 0) {
              if (isLarge) {
                const sampleLen = Math.min(raw.length, SAMPLE_BYTES);
                let sampleNewlines = 0;
                for (let i = 0; i < sampleLen; i++) {
                  if (raw.charCodeAt(i) === 10) sampleNewlines++;
                }
                lineCount = sampleNewlines === 0
                  ? 1
                  : Math.max(1, Math.round((sampleNewlines / sampleLen) * raw.length) + 1);
                linesEstimated = true;
              } else {
                lineCount = 1;
                for (let i = 0; i < raw.length; i++) {
                  if (raw.charCodeAt(i) === 10) lineCount++;
                }
              }
            }
            const item = {
              name: a?.name || '',
              chars: raw.length,
              lines: lineCount,
            };
            if (linesEstimated) {
              item.largeFile = true;
              item.linesEstimated = true;
            }
            return item;
          });
          return {
            ok: true,
            summary: `列出文件篮 ${listing.length} 个文件`,
            resultText: JSON.stringify({ count: listing.length, files: listing }, null, 2),
          };
        }
        const hit = pool.find((a) => a && (a.name === fname || String(a.name || '').includes(fname)));
        if (!hit) return { ok: false, summary: '未找到文件', resultText: `文件篮中未找到「${fname}」。` };
        const rawContent = String(hit.content || '');
        const jsonPath = String(args.jsonPath || '').trim();
        if (jsonPath) {
          let parsedJson;
          try {
            parsedJson = JSON.parse(rawContent);
          } catch (e) {
            return {
              ok: false,
              summary: 'JSON 解析失败',
              resultText: `《${hit.name}》不是合法 JSON 文件，无法按 jsonPath="${jsonPath}" 解析：${e?.message || e}`,
            };
          }
          const describeNode = (v, knownChars) => {
            if (v === null) return { type: 'null', chars: 4 };
            if (Array.isArray(v)) {
              if (typeof knownChars === 'number') {
                return { type: 'array', count: v.length, chars: knownChars };
              }
              if (v.length > 1000) {
                const sampleSize = 20;
                const step = Math.max(1, Math.floor(v.length / sampleSize));
                let sampleChars = 0;
                let sampled = 0;
                for (let si = 0; si < v.length && sampled < sampleSize; si += step) {
                  try { sampleChars += JSON.stringify(v[si]).length + 1; } catch {}
                  sampled++;
                }
                const estChars = sampled > 0 ? Math.round((sampleChars / sampled) * v.length) + 2 : 2;
                return { type: 'array', count: v.length, chars: estChars, charsEstimated: true };
              }
              let chars = 0;
              try { chars = JSON.stringify(v).length; } catch {}
              return { type: 'array', count: v.length, chars };
            }
            if (typeof v === 'object') {
              const ks = Object.keys(v);
              if (typeof knownChars === 'number') {
                return { type: 'object', count: ks.length, chars: knownChars };
              }
              if (ks.length > 200) {
                const sampleSize = 20;
                const step = Math.max(1, Math.floor(ks.length / sampleSize));
                let sampleChars = 0;
                let sampled = 0;
                for (let si = 0; si < ks.length && sampled < sampleSize; si += step) {
                  const sk = ks[si];
                  try { sampleChars += sk.length + 4 + JSON.stringify(v[sk]).length; } catch {}
                  sampled++;
                }
                const estChars = sampled > 0 ? Math.round((sampleChars / sampled) * ks.length) + 2 : 2;
                return { type: 'object', count: ks.length, chars: estChars, charsEstimated: true };
              }
              let chars = 0;
              try { chars = JSON.stringify(v).length; } catch {}
              return { type: 'object', count: ks.length, chars };
            }
            if (typeof v === 'string') return { type: 'string', chars: v.length };
            return { type: typeof v, chars: String(v).length };
          };
          if (jsonPath === '__top_keys__') {
            if (Array.isArray(parsedJson)) {
              const sample = parsedJson.slice(0, 10).map((item, idx) => ({ index: idx, ...describeNode(item) }));
              return {
                ok: true,
                summary: `探查《${hit.name}》顶层数组（共 ${parsedJson.length} 项）`,
                resultText: JSON.stringify({
                  filename: hit.name,
                  jsonPath: '__top_keys__',
                  rootType: 'array',
                  totalItems: parsedJson.length,
                  sample,
                }, null, 2),
              };
            }
            if (parsedJson && typeof parsedJson === 'object') {
              const keys = Object.keys(parsedJson).map((k) => ({ key: k, ...describeNode(parsedJson[k]) }));
              return {
                ok: true,
                summary: `探查《${hit.name}》顶层键（共 ${keys.length} 个）`,
                resultText: JSON.stringify({
                  filename: hit.name,
                  jsonPath: '__top_keys__',
                  rootType: 'object',
                  keyCount: keys.length,
                  keys,
                }, null, 2),
              };
            }
            return {
              ok: true,
              summary: `探查《${hit.name}》顶层值`,
              resultText: JSON.stringify({ filename: hit.name, jsonPath: '__top_keys__', ...describeNode(parsedJson) }, null, 2),
            };
          }
          const segments = jsonPath
            .replace(/\[(\d+)\]/g, '.$1')
            .split('.')
            .map((s) => s.trim())
            .filter(Boolean);
          let cur = parsedJson;
          for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (cur !== null && cur !== undefined && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, seg)) {
              cur = cur[seg];
            } else {
              const avail = cur && typeof cur === 'object' ? Object.keys(cur).slice(0, 40) : [];
              return {
                ok: false,
                summary: `路径未命中：${jsonPath}`,
                resultText: JSON.stringify({
                  filename: hit.name,
                  jsonPath,
                  failedSegment: seg,
                  availableKeys: avail,
                }, null, 2),
              };
            }
          }
          const MAX_JSON_SLICE = 1000000;
          const serialized = JSON.stringify(cur, null, 2) || 'null';
          const truncated = serialized.length > MAX_JSON_SLICE - 600;
          const sliceStr = truncated ? serialized.slice(0, MAX_JSON_SLICE - 600) : serialized;
          return {
            ok: true,
            summary: `读取《${hit.name}》JSON 路径 ${jsonPath}${truncated ? '（内容较大，已返回前段，请用更深 jsonPath 分片读取）' : ''}`,
            resultText: JSON.stringify({
              filename: hit.name,
              jsonPath,
              ...describeNode(cur, serialized.length),
              truncated,
              totalChars: serialized.length,
              hint: truncated ? '结果超过单次工具返回上限，请用更深的 jsonPath 继续分片读取' : '',
              data: sliceStr,
            }, null, 2),
          };
        }
        const allLines = rawContent.split('\n');
        const kw = String(args.keyword || '').trim().toLowerCase();
        if (kw) {
          const matched = [];
          for (let idx = 0; idx < allLines.length; idx++) {
            const ln = allLines[idx];
            const lowerLn = ln.toLowerCase();
            let pos = lowerLn.indexOf(kw);
            if (pos === -1) continue;
            if (ln.length <= 500) {
              matched.push(`L${idx + 1}: ${ln}`);
              if (matched.length >= 40) break;
            } else {
              let hitsInLine = 0;
              while (pos !== -1 && matched.length < 40 && hitsInLine < 8) {
                const startPos = Math.max(0, pos - 180);
                const endPos = Math.min(ln.length, pos + kw.length + 420);
                const prefixEll = startPos > 0 ? '...' : '';
                const suffixEll = endPos < ln.length ? '...' : '';
                matched.push(`L${idx + 1}@${pos}: ${prefixEll}${ln.slice(startPos, endPos)}${suffixEll}`);
                hitsInLine++;
                pos = lowerLn.indexOf(kw, pos + kw.length);
              }
              if (matched.length >= 40) break;
            }
          }
          return {
            ok: true,
            summary: `在《${hit.name}》检索到 ${matched.length} 行`,
            resultText: JSON.stringify({ filename: hit.name, totalLines: allLines.length, keyword: kw, matches: matched }, null, 2),
          };
        }
        const start = Math.max(1, Number(args.startLine) || 1);
        const count = Math.min(300, Math.max(10, Number(args.lineCount) || 120));
        const picked = [];
        const endIdx = Math.min(allLines.length, start - 1 + count);
        for (let i = start - 1; i < endIdx; i++) {
          picked.push(`L${i + 1}: ${allLines[i]}`);
        }
        const slice = picked.join('\n');
        const nextStartLine = endIdx < allLines.length ? endIdx + 1 : null;
        return {
          ok: true,
          summary: `读取《${hit.name}》第 ${start}~${Math.min(allLines.length, start + count - 1)} 行`,
          resultText: JSON.stringify({ filename: hit.name, totalLines: allLines.length, startLine: start, endLine: Math.min(allLines.length, start + count - 1), nextStartLine, content: slice }, null, 2),
        };
      }

      if (fnName === 'sample_chat_floors') {
        const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
        const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
        let start = 0;
        let end = chat.length - 1;
        if (Number.isInteger(args.startFloor)) {
          start = Math.max(0, args.startFloor);
          end = Number.isInteger(args.endFloor) ? Math.min(chat.length - 1, args.endFloor) : Math.min(chat.length - 1, start + 5);
        } else {
          const count = Math.min(12, Math.max(1, Number(args.count) || 4));
          start = Math.max(0, chat.length - count);
        }
        const msgs = [];
        for (let i = start; i <= end && msgs.length < 12; i++) {
          const m = chat[i];
          if (!m) continue;
          msgs.push({
            floor: i,
            isUser: Boolean(m.is_user),
            name: m.name || '',
            text: sanitizeSensitiveString(String(m.mes || ''), 0),
          });
        }
        return {
          ok: true,
          summary: `采样 ${msgs.length} 层楼（共 ${chat.length} 楼）`,
          resultText: JSON.stringify({ totalFloors: chat.length, returned: msgs }, null, 2),
        };
      }

      if (fnName === 'test_regex_live') {
        const re = parseRegexInput(args.findRegex, args.flags || 'g');
        const redosReason = detectReDoSRegexPattern(re.source);
        if (redosReason) {
          return {
            ok: false,
            summary: '正则存在 ReDoS 风险，已拒绝执行',
            resultText: JSON.stringify({ blocked: true, reason: redosReason, regexLength: re.source.length }, null, 2),
          };
        }
        let text = String(args.sampleText || '');
        let sourceDesc = '自定义测试文本';
        if (!text) {
          const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
          const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
          if (Number.isInteger(args.floorIndex) && chat[args.floorIndex]) {
            text = String(chat[args.floorIndex].mes || '');
            sourceDesc = `第 ${args.floorIndex} 楼`;
          } else {
            const lastAi = [...chat].reverse().find((m) => m && !m.is_user && m.mes);
            text = String(lastAi?.mes || chat[chat.length - 1]?.mes || '');
            sourceDesc = '最新 AI 楼层';
          }
        }
        const sourceChars = text.length;
        const sampleTruncated = false;
        const matches = [];
        const safeRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
        let m;
        let guard = 0;
        while ((m = safeRe.exec(text)) !== null && guard < 30) {
          guard++;
          matches.push({ index: m.index, match: String(m[0] || '').slice(0, 300), groups: m.slice(1).map((g) => String(g ?? '').slice(0, 160)) });
          if (m[0] === '') safeRe.lastIndex++;
        }
        const replaced = typeof args.replaceString === 'string'
          ? text.replace(re, args.replaceString)
          : null;
        return {
          ok: true,
          summary: `${sourceDesc}命中 ${matches.length} 处`,
          resultText: JSON.stringify({
            source: sourceDesc,
            sampleChars: sourceChars,
            sampleTruncated,
            regex: `/${re.source}/${re.flags}`,
            matchCount: matches.length,
            matches: matches.slice(0, 15),
            replacedPreview: replaced !== null ? replaced.slice(0, 3000) : null,
            replacedLength: replaced !== null ? replaced.length : null,
            replacedPreviewTruncated: replaced !== null && replaced.length > 3000,
          }, null, 2),
        };
      }

      if (fnName === 'dry_run_preset_patch') {
        const ops = Array.isArray(args.presetOperations) ? args.presetOperations : [];
        if (typeof MKW_PresetAi === 'undefined') {
          return { ok: false, summary: '模块不可用', resultText: 'MKW_PresetAi 不可用，无法预演补丁。' };
        }
        const curEntries = Array.isArray(ctxBag.currentEntries) ? ctxBag.currentEntries : [];
        const { validOps, blockedOps } = MKW_PresetAi.validatePresetOperations(ops, curEntries);
        const sim = MKW_PresetAi.applyOpsToDraftEntries(curEntries, validOps);
        return {
          ok: true,
          summary: `预演通过 ${validOps.length} 项，拦截 ${blockedOps.length} 项`,
          resultText: JSON.stringify({
            validCount: validOps.length,
            blockedCount: blockedOps.length,
            blockedDetails: blockedOps.map((b) => ({
              action: b?.action ?? b?.op?.action,
              id: b?.id ?? b?.identifier ?? b?.op?.id ?? b?.op?.identifier,
              reason: b?._blockReason ?? b?.reason,
            })),
            appliedCount: sim?.appliedCount ?? validOps.length,
            resultingEntryCount: Array.isArray(sim?.entries) ? sim.entries.length : curEntries.length,
          }, null, 2),
        };
      }

      if (fnName === 'read_studio_brief') {
        if (typeof MKW_StudioWorkspace === 'undefined') {
          return { ok: false, summary: '工作室数据层未加载', resultText: '工作室数据层未加载。' };
        }
        const studioDept = ctxBag.moduleKey === 'preset' ? 'preset' : (ctxBag.moduleKey === 'diag' ? 'diag' : 'chat');
        const bid = String(args.id || args.briefId || '').trim();
        if (!bid) {
          const list = MKW_StudioWorkspace.listBriefs({ dept: studioDept }).slice(0, 15).map((b) => ({
            id: b.id, title: b.title, fromDept: b.fromDept, toDept: b.toDept, status: b.status, goal: b.goal, updatedAt: b.updatedAt,
          }));
          return { ok: true, summary: '工作室简报 ' + list.length + ' 条', resultText: JSON.stringify(list, null, 2) };
        }
        const brief = MKW_StudioWorkspace.readBriefForTool(bid);
        if (!brief) return { ok: false, summary: '未找到简报', resultText: '未找到工作室简报：' + bid };
        const out = { ...brief };
        if (args.includeLogs !== false) out.logs = MKW_StudioWorkspace.listLogs({ projectId: brief.projectId, limit: 20 });
        return { ok: true, summary: '读取工作室简报：' + brief.title, resultText: JSON.stringify(out, null, 2) };
      }

      if (fnName === 'read_studio_log') {
        if (typeof MKW_StudioWorkspace === 'undefined') {
          return { ok: false, summary: '工作室数据层未加载', resultText: '工作室数据层未加载。' };
        }
        const studioDept = String(args.dept || '').trim() || (ctxBag.moduleKey === 'preset' ? 'preset' : (ctxBag.moduleKey === 'diag' ? 'diag' : ''));
        const logs = MKW_StudioWorkspace.listLogs({
          projectId: String(args.projectId || '').trim(),
          dept: studioDept,
          limit: Math.max(1, Math.min(100, Number(args.limit) || 30)),
        });
        return { ok: true, summary: '工作室记录 ' + logs.length + ' 条', resultText: JSON.stringify(logs, null, 2) };
      }

      if (fnName === 'read_asset_full') {
        const scope = String(args.scope || '').trim().toLowerCase();
        const kind = String(args.kind || '').trim().toLowerCase();
        if (!['card', 'preset', 'global'].includes(scope) || !['regex', 'script'].includes(kind)) {
          return { ok: false, summary: '参数错误', resultText: 'read_asset_full 需要 scope=card|preset|global 且 kind=regex|script。' };
        }
        const list = await readToolAssetCollection(scope, kind);
        const id = String(args.id || '').trim();
        const name = String(args.name || '').trim();
        if (!id && !name) {
          return {
            ok: true,
            summary: `${scope}/${kind} 共 ${list.length} 项（仅索引）`,
            resultText: JSON.stringify({
              scope, kind, count: list.length,
              items: list.slice(0, 80).map((x) => ({ id: x.id, name: x.name, enabled: x.enabled, length: x.fullText.length })),
              hint: '传 id 或 name 读取完整正文；大内容可配合 offset/limit 分页',
            }, null, 2),
          };
        }
        const hit = id ? list.find((x) => String(x.id) === id) : findToolAsset(list, '', name);
        if (!hit) return { ok: false, summary: '未找到资产', resultText: `未找到 ${scope}/${kind}「${id || name}」，请先不带参数列出索引。` };
        const offset = Math.max(0, Math.min(10000000, Math.floor(Number(args.offset) || 0)));
        const limit = Math.max(1, Math.min(100000, Math.floor(Number(args.limit) || 30000)));
        if (kind === 'regex') {
          const findRegex = String(hit.content?.findRegex || '');
          const replaceAll = String(hit.content?.replaceString || '');
          const replaceSlice = replaceAll.slice(offset, offset + limit);
          return {
            ok: true,
            summary: `读取 ${scope} 正则「${hit.name}」`,
            resultText: JSON.stringify({
              scope, kind, id: hit.id, name: hit.name, enabled: hit.enabled,
              findRegex,
              replaceString: replaceSlice,
              replaceLength: replaceAll.length,
              replaceOffset: offset,
              nextOffset: offset + replaceSlice.length < replaceAll.length ? offset + replaceSlice.length : null,
            }, null, 2),
          };
        }
        const allText = String(hit.content || '');
        const slice = allText.slice(offset, offset + limit);
        return {
          ok: true,
          summary: `读取 ${scope} 脚本「${hit.name}」`,
          resultText: JSON.stringify({
            scope, kind, id: hit.id, name: hit.name, enabled: hit.enabled,
            content: slice,
            length: allText.length,
            offset,
            nextOffset: offset + slice.length < allText.length ? offset + slice.length : null,
            meta: {
              info: hit.meta?.info || '',
              button: hit.meta?.button || null,
              type: hit.meta?.type || '',
            },
          }, null, 2),
        };
      }

      if (fnName === 'search_asset_references') {
        const kw = String(args.keyword || '').trim().toLowerCase();
        if (!kw) return { ok: false, summary: '参数错误', resultText: 'search_asset_references 需要 keyword。' };
        const scopesRaw = String(args.scopes || 'card,preset,global,worldbook').toLowerCase();
        const scopes = new Set(scopesRaw.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean));
        const limit = Math.max(1, Math.min(60, Math.floor(Number(args.limit) || 20)));
        const hits = [];
        const addHit = (scope, kind, extra, fullText, name) => {
          const text = String(fullText || '');
          const pos = text.toLowerCase().indexOf(kw);
          if (pos < 0 && !String(name || '').toLowerCase().includes(kw)) return;
          const start = Math.max(0, pos - 60);
          hits.push({
            scope, kind, ...extra,
            name: String(name || ''),
            snippet: pos >= 0 ? text.slice(start, pos + kw.length + 160) : text.slice(0, 220),
          });
        };
        for (const kind of ['regex', 'script']) {
          for (const scope of ['card', 'preset', 'global']) {
            if (!scopes.has(scope)) continue;
            const list = await readToolAssetCollection(scope, kind);
            for (const x of list) addHit(scope, kind, { id: x.id, enabled: x.enabled }, x.fullText, x.name);
          }
        }
        if (scopes.has('worldbook')) {
          const wbHits = flattenToolWorldbookEntries(ctxBag);
          try {
            const bound = typeof getCurrentCharInfo === 'function' ? String(getCurrentCharInfo()?.boundBook || '').trim() : '';
            if (bound && typeof loadWorldbookData === 'function') {
              const data = await loadWorldbookData(bound);
              const arr = data?.entries && typeof data.entries === 'object' ? Object.values(data.entries) : [];
              arr.forEach((entry) => wbHits.push({ book: bound, entry }));
            }
          } catch {}
          const seen = new Set();
          for (const it of wbHits) {
            const e = it.entry;
            const key = `${it.book}::${e?.uid ?? e?.comment ?? ''}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const text = [e?.comment || e?.name || '', ...(Array.isArray(e?.key) ? e.key : []), String(e?.content || '')].join('\n');
            addHit('worldbook', 'worldbook_entry', { book: it.book, uid: e?.uid ?? null, enabled: e?.enabled !== undefined ? Boolean(e.enabled) : !e?.disable }, text, e?.comment || e?.name || '');
          }
        }
        if (scopes.has('preset')) {
          const entries = Array.isArray(ctxBag?.currentEntries) ? ctxBag.currentEntries : [];
          entries.forEach((e, idx) => {
            const text = [e?.name || e?.identifier || '', String(e?.content || '')].join('\n');
            addHit('preset', 'preset_entry', { id: e?.id || e?.identifier || `entry_${idx}`, enabled: e?.enabled !== false }, text, e?.name || e?.identifier || `条目#${idx + 1}`);
          });
        }
        return {
          ok: true,
          summary: `跨资产引用搜索「${kw}」命中 ${Math.min(hits.length, limit)}/${hits.length} 项`,
          resultText: JSON.stringify({ keyword: kw, total: hits.length, hits: hits.slice(0, limit) }, null, 2),
        };
      }

      if (fnName === 'dry_run_asset_operations') {
        const isDeleteAction = (op) => ['delete', 'remove', 'drop'].includes(String(op?.action || '').toLowerCase());
        const regexOps = Array.isArray(args.regexOperations) ? args.regexOperations : [];
        const scriptOps = Array.isArray(args.scriptOperations) ? args.scriptOperations : [];
        const presetOps = Array.isArray(args.presetOperations) ? args.presetOperations : [];
        const wbOps = Array.isArray(args.worldbookOperations) ? args.worldbookOperations : [];
        const globalOps = Array.isArray(args.globalOperations) ? args.globalOperations : [];
        const blocked = [];
        const planned = [];
        const allowed = new Set(['create', 'update', 'patch', 'toggle']);
        const checkOps = async (ops, kind) => {
          for (const op of ops) {
            if (!op || typeof op !== 'object') continue;
            if (isDeleteAction(op)) {
              blocked.push({ kind, action: String(op?.action || ''), name: op?.scriptName || op?.name || op?.id || '', reason: '工坊禁止删除资产，只能启停/开关；请玩家到酒馆手动删除' });
              continue;
            }
            const action = String(op?.action || '').toLowerCase();
            if (!allowed.has(action)) {
              blocked.push({ kind, action, name: op?.scriptName || op?.name || op?.id || '', reason: '只允许 create/update/patch/toggle' });
              continue;
            }
            if (kind === 'regex' || kind === 'script') {
              const scope = String(op?.scope || 'card').toLowerCase();
              if (!['card', 'preset', 'global'].includes(scope)) {
                blocked.push({ kind, scope, name: op?.scriptName || op?.name || '', reason: 'scope 只能是 card/preset/global' });
                continue;
              }
              const list = await readToolAssetCollection(scope, kind);
              const id = String(op?.id || '').trim();
              const name = String(op?.scriptName || op?.name || '').trim();
              let hit = null;
              if (action !== 'create') {
                hit = id ? list.find((x) => String(x.id) === id) : findToolAsset(list, '', name);
                if (!hit) {
                  blocked.push({ kind, scope, action, id, name, reason: '未找到目标资产（同名多项或用错 scope 均不会自动猜）' });
                  continue;
                }
              }
              if (action === 'create' && !name) {
                blocked.push({ kind, scope, name: '', reason: 'create 需要名称' });
                continue;
              }
              if (kind === 'regex' && op.findRegex) {
                try { parseRegexInput(String(op.findRegex)); } catch (err) {
                  blocked.push({ kind, scope, name: name || hit?.name || '', reason: `正则语法错误：${err?.message || err}` });
                  continue;
                }
              }
              const textForPatch = kind === 'script'
                ? String(hit?.content || '')
                : `${String(hit?.content?.findRegex || '')}\n${String(hit?.content?.replaceString || '')}`;
              if (action === 'patch') {
                const patches = Array.isArray(op.patches) ? op.patches : [];
                if (patches.length === 0) blocked.push({ kind, scope, name: hit?.name || name, reason: 'patch 需要 patches 数组' });
                else if (patches.some((pt) => !pt?.find || !textForPatch.includes(String(pt.find)))) {
                  blocked.push({ kind, scope, name: hit?.name || name, reason: 'patch 片段未在目标正文中唯一命中' });
                } else planned.push({ kind, scope, action, id: hit?.id || '', name: hit?.name || name, patchCount: patches.length });
              } else {
                planned.push({ kind, scope, action, id: hit?.id || '', name: hit?.name || name });
              }
              continue;
            }
            planned.push({ kind, action, name: op?.scriptName || op?.name || op?.id || op?.book || '' });
          }
        };
        await checkOps(regexOps, 'regex');
        await checkOps(scriptOps, 'script');
        if (typeof MKW_PresetAi !== 'undefined' && typeof MKW_PresetAi.validatePresetOperations === 'function' && presetOps.length > 0) {
          const curEntries = Array.isArray(ctxBag?.currentEntries) ? ctxBag.currentEntries : [];
          const { validOps, blockedOps } = MKW_PresetAi.validatePresetOperations(presetOps, curEntries);
          validOps.forEach((op) => planned.push({ kind: 'preset', action: op?.action, id: op?.id || op?.identifier || '', name: op?.name || '' }));
          blockedOps.forEach((b) => blocked.push({ kind: 'preset', action: b?.action ?? b?.op?.action, name: b?.name || b?.id || '', reason: b?._blockReason || b?.reason || '校验拦截' }));
        }
        [...wbOps].forEach((op) => { if (isDeleteAction(op)) blocked.push({ kind: 'worldbook', action: 'delete', name: op?.book || '', reason: '禁止删除世界书条目；可改用 toggle 或请玩家手动删除' }); else planned.push({ kind: 'worldbook', action: op?.action, name: op?.book || '' }); });
        [...globalOps].forEach((op) => { if (isDeleteAction(op)) blocked.push({ kind: 'global', action: 'delete', name: op?.scriptName || op?.name || '', reason: '禁止删除全局资产；可改用 toggle' }); else planned.push({ kind: 'global', action: op?.action, target: op?.target, name: op?.scriptName || op?.name || '' }); });
        return {
          ok: true,
          summary: `预演通过 ${planned.length} 项，拦截 ${blocked.length} 项`,
          resultText: JSON.stringify({ validCount: planned.length, blockedCount: blocked.length, planned, blocked }, null, 2),
        };
      }

      if (fnName === 'search_worldbook_entries') {
        const kw = String(args.keyword || '').trim().toLowerCase();
        const wantBook = String(args.bookName || '').trim();
        const wantUid = (args.uid !== undefined && args.uid !== null && String(args.uid).trim() !== '' && Number.isFinite(Number(args.uid))) ? Number(args.uid) : null;
        const wantFullContent = wantUid !== null || args.includeFull === true;
        const lim = Math.min(30, Math.max(1, Number(args.limit) || 15));
        const hits = [];
        const normalizeKeyList = (raw) => {
          if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
          if (typeof raw === 'string' && raw.trim()) return raw.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
          return [];
        };
        const checkedWbForFlag = Array.isArray(ctxBag.wbItems) ? ctxBag.wbItems : [];
        const manualKeySet = new Set();
        const addManualKeys = (bookLabel, e) => {
          if (!e || typeof e !== 'object' || e.uid === undefined || e.uid === null) return;
          const bn = String(bookLabel || e.book || e.bookName || '');
          manualKeySet.add(`${bn}::${String(e.uid)}`);
        };
        checkedWbForFlag.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          if (Array.isArray(item.entries)) {
            const bl = item.bookName || item.book || item.name || '';
            item.entries.forEach((e) => addManualKeys(bl, e));
          } else if (item.entries && typeof item.entries === 'object') {
            const bl = item.bookName || item.book || item.name || '';
            Object.values(item.entries).forEach((e) => addManualKeys(bl, e));
          } else {
            addManualKeys(item.book || item.bookName || '', item);
          }
        });
        const pushIfMatch = (bookLabel, e, snippetCap = 800) => {
          if (!e || typeof e !== 'object') return;
          if (wantUid !== null && Number(e.uid) !== wantUid) return;
          const comment = String(e.comment || e.name || '');
          const keys = normalizeKeyList(e.key !== undefined ? e.key : e.keys);
          const keysSecondary = normalizeKeyList(e.keysecondary !== undefined ? e.keysecondary : e.secondary_keys);
          const content = String(e.content || '');
          const bookName = String(bookLabel || e.book || e.bookName || '');
          const txt = `${comment}\n${keys.join(',')}\n${keysSecondary.join(',')}\n${content}`.toLowerCase();
          if (wantUid !== null || !kw || txt.includes(kw)) {
            const enabled = e.enabled !== undefined ? Boolean(e.enabled) : !e.disable;
            const hit = {
              book: bookName,
              uid: e.uid,
              comment,
              key: keys,
              keysecondary: keysSecondary,
              enabled,
              manualSelected: manualKeySet.has(`${bookName}::${String(e.uid)}`),
            };
            if (wantFullContent) hit.content = content;
            else hit.snippet = content.slice(0, snippetCap);
            hits.push(hit);
          }
        };
        if (wantBook && typeof loadWorldbookData === 'function') {
          const data = await loadWorldbookData(wantBook);
          for (const e of Object.values(data?.entries || {})) {
            pushIfMatch(wantBook, e, 800);
          }
        } else {
          // 优先扫统筹已勾选世界书（兼容扁平条目数组 wbItems 与嵌套书目对象 { entries }），再兜底扫全部世界书列表
          const checkedWb = Array.isArray(ctxBag.wbItems) ? ctxBag.wbItems : [];
          for (const item of checkedWb) {
            if (!item || typeof item !== 'object') continue;
            if (Array.isArray(item.entries)) {
              const bookLabel = item.bookName || item.book || item.name || '';
              for (const e of item.entries) pushIfMatch(bookLabel, e, 800);
            } else if (item.entries && typeof item.entries === 'object') {
              const bookLabel = item.bookName || item.book || item.name || '';
              for (const e of Object.values(item.entries)) pushIfMatch(bookLabel, e, 800);
            } else if (
              item.content !== undefined ||
              item.comment !== undefined ||
              item.key !== undefined ||
              item.keys !== undefined ||
              item.name !== undefined
            ) {
              const bookLabel = item.book || item.bookName || '';
              pushIfMatch(bookLabel, item, 800);
            }
          }
          if (hits.length === 0 && typeof listWorldbookNames === 'function' && typeof loadWorldbookData === 'function') {
            const names = await listWorldbookNames();
            for (const bn of names) {
              try {
                const data = await loadWorldbookData(bn);
                for (const e of Object.values(data?.entries || {})) {
                  pushIfMatch(bn, e, 700);
                }
              } catch {}
              if (hits.length >= lim) break;
            }
          }
        }
        const sliced = hits.slice(0, lim);
        return {
          ok: true,
          summary: `检索到 ${hits.length} 条世界书条目`,
          resultText: JSON.stringify({ keyword: kw, totalMatched: hits.length, fullContent: wantFullContent, entries: sliced }, null, 2),
        };
      }

      if (fnName === 'inspect_chat_variables') {
        let vars = null;
        if (typeof getVariables === 'function') {
          try { vars = getVariables({ type: 'chat' }); } catch {}
        }
        if (!vars && typeof inspectCurrentCharacterCard === 'function') {
          vars = inspectCurrentCharacterCard()?.chatVariables || null;
        }
        if (!vars || typeof vars !== 'object') {
          return { ok: true, summary: '当前无聊天变量', resultText: '当前聊天没有检测到变量树数据。' };
        }
        const pStr = String(args.path || '').trim();
        const segs = pStr ? pStr.split('.').filter(Boolean) : [];
        let target = vars;
        let hitSensitivePath = false;
        if (segs.length > 0) {
          for (const seg of segs) {
            if (isSensitiveKeyName(seg)) hitSensitivePath = true;
            if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
              return { ok: false, summary: '路径已拦截', resultText: '变量路径「' + pStr + '」包含危险原型键「' + seg + '」，已拦截。' };
            }
            if (target && typeof target === 'object' && Object.prototype.hasOwnProperty.call(target, seg)) target = target[seg];
            else return { ok: false, summary: '路径不存在', resultText: `变量路径「${pStr}」不存在（在 ${seg} 处中断）。` };
          }
        }
        const safeValue = hitSensitivePath ? '[REDACTED]' : sanitizeSensitiveObj(target);
        return {
          ok: true,
          summary: pStr ? `读取变量路径 ${pStr}` : `读取变量树（${Object.keys(vars).length} 个顶层键）`,
          resultText: JSON.stringify({ path: pStr || '(root)', value: safeValue }, null, 2),
        };
      }

      if (fnName === 'inspect_card_overview') {
        const info = typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : { available: false };
        if (!info?.available) return { ok: true, summary: '未加载角色卡', resultText: '当前酒馆未加载任何角色卡。' };
        const out = {
          name: info.name,
          boundBook: info.boundBook || '',
          regexCount: (info.regexScripts || []).length,
          scriptCount: (info.helperScripts || []).length,
          hasChatVariables: Boolean(info.chatVariables && Object.keys(info.chatVariables).length > 0),
        };
        return {
          ok: true,
          summary: `角色卡《${info.name}》概览`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      if (fnName === 'validate_syntax_and_macros') {
        const kind = String(args.kind || 'all').trim().toLowerCase();
        const code = String(args.code || '');
        const issues = [];
        if (kind === 'json' || (kind === 'all' && /^\s*(?:\[(?!\[)|\{(?!\{|@))/.test(code))) {
          try { JSON.parse(code); } catch (e) { issues.push(`JSON 语法错误：${e.message}`); }
        }
        if (kind === 'regex') {
          try { parseRegexInput(code); } catch (e) { issues.push(`正则语法错误：${e.message}`); }
        }
        if (kind === 'macros' || kind === 'all') {
          const openCurly = (code.match(/\{\{/g) || []).length;
          const closeCurly = (code.match(/\}\}/g) || []).length;
          if (openCurly !== closeCurly) issues.push(`酒馆宏双花括号不配对：{{ 共 ${openCurly} 个，}} 共 ${closeCurly} 个`);
          const openAt = (code.match(/\{@/g) || []).length;
          const closeAt = (code.match(/@\}/g) || []).length;
          if (openAt !== closeAt) issues.push(`变量宏不配对：{@ 共 ${openAt} 个，@} 共 ${closeAt} 个`);
        }
        if (kind === 'tags' || kind === 'all') {
          const voidTags = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr']);
          const stack = [];
          const tagRe = /<\/?([a-zA-Z][\w:-]*)(?:\s[^<>]*?)?(\/?)>/g;
          let tm;
          while ((tm = tagRe.exec(code)) !== null) {
            const full = tm[0];
            const tag = tm[1].toLowerCase();
            const selfClose = tm[2] === '/';
            if (voidTags.has(tag) || selfClose) continue;
            if (full.startsWith('</')) {
              if (stack.length === 0 || stack[stack.length - 1] !== tag) {
                issues.push(`标签闭合错位：遇到 </${tag}>，当前栈顶为 ${stack[stack.length - 1] || '(空)'}`);
              } else {
                stack.pop();
              }
            } else {
              stack.push(tag);
            }
          }
          if (stack.length > 0) issues.push(`存在未闭合标签：${stack.slice(-6).map((t) => `<${t}>`).join('、')}`);
        }
        return {
          ok: issues.length === 0,
          summary: issues.length === 0 ? '静态校验全部通过' : `发现 ${issues.length} 处语法/标签问题`,
          resultText: JSON.stringify({ ok: issues.length === 0, issueCount: issues.length, issues }, null, 2),
        };
      }

      if (fnName === 'inspect_st_environment') {
        const includeBuiltin = args.includeBuiltin !== false;
        const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
        const stCtx = typeof getSTContext === 'function' ? getSTContext() : (topWin?.SillyTavern?.getContext?.() || null);
        const extMap = new Map();
        const upsertExt = (rawName, patch = {}) => {
          const cleanName = String(rawName || '').trim();
          if (!cleanName || isSelfWorkshopAsset(cleanName, patch.displayName || '')) return;
          const key = cleanName.toLowerCase();
          const prev = extMap.get(key) || {
            name: cleanName,
            displayName: cleanName,
            type: cleanName.startsWith('third-party/') ? 'third-party' : 'unknown',
            version: '',
            enabled: true,
            sources: [],
          };
          const merged = {
            ...prev,
            ...patch,
            name: prev.name.startsWith('third-party/') ? prev.name : (cleanName.startsWith('third-party/') ? cleanName : prev.name),
            displayName: patch.displayName || prev.displayName || cleanName,
            version: patch.version || prev.version || '',
            type: (patch.type && patch.type !== 'unknown') ? patch.type : prev.type,
            enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
            sources: Array.from(new Set([...(prev.sources || []), ...(patch.source ? [patch.source] : [])])),
          };
          extMap.set(key, merged);
        };

        const disabledSet = new Set(
          (Array.isArray(stCtx?.extensionSettings?.disabledExtensions) ? stCtx.extensionSettings.disabledExtensions : [])
            .map((x) => String(x || '').trim().toLowerCase())
        );

        // 路1：同源 /api/extensions/discover（SillyTavern / TauriTavern 扩展管理弹窗同款数据源）
        try {
          const fetchFn = typeof topWin?.fetch === 'function' ? topWin.fetch.bind(topWin) : (typeof fetch === 'function' ? fetch : null);
          if (fetchFn) {
            const fetchWithTimeout = async (url, opts = {}, ms = 8000) => {
              const AC = typeof AbortController !== 'undefined' ? AbortController : topWin?.AbortController;
              if (!AC) return await fetchFn(url, opts);
              const ctrl = new AC();
              const t = setTimeout(() => { try { ctrl.abort(); } catch {} }, ms);
              try {
                return await fetchFn(url, { ...opts, signal: ctrl.signal });
              } finally {
                clearTimeout(t);
              }
            };
            let resp = await fetchWithTimeout('/api/extensions/discover', { method: 'GET', credentials: 'same-origin' }, 8000);
            if (resp && resp.status === 405) {
              resp = await fetchWithTimeout('/api/extensions/discover', { method: 'POST', credentials: 'same-origin' }, 8000);
            }
            if (resp && resp.ok) {
              const list = await resp.json();
              if (Array.isArray(list)) {
                list.forEach((item) => {
                  const nm = String(item?.name || '').trim();
                  if (!nm) return;
                  const t = String(item?.type || (nm.startsWith('third-party/') ? 'third-party' : 'system'));
                  const isEn = !disabledSet.has(nm.toLowerCase()) && !disabledSet.has(nm.replace(/^third-party\//, '').toLowerCase());
                  upsertExt(nm, {
                    displayName: String(item?.display_name || item?.displayName || nm.replace(/^third-party\//, '')),
                    type: t === 'local' || t === 'global' || nm.startsWith('third-party/') ? 'third-party' : 'builtin',
                    version: String(item?.version || ''),
                    enabled: isEn,
                    source: 'api_discover',
                  });
                });
              }
            }
          }
        } catch {}

        // 路2：页面已加载的 <script> 标签（兜底抓取 third-party/ 插件目录名）
        try {
          const scripts = Array.from(topWin?.document?.scripts || []);
          scripts.forEach((sc) => {
            const src = String(sc?.src || '');
            const m = src.match(/\/scripts\/extensions\/(third-party\/)?([^/?#]+)/i);
            if (!m) return;
            const isThird = Boolean(m[1]);
            const folder = decodeURIComponent(m[2] || '');
            const fullName = isThird ? `third-party/${folder}` : folder;
            upsertExt(fullName, {
              displayName: folder,
              type: isThird ? 'third-party' : 'builtin',
              enabled: true,
              source: 'dom_script',
            });
          });
        } catch {}

        // 路3：SillyTavern extensionSettings 顶层键（识别已写入配置但未出现在 DOM 的扩展）
        const extSettings = stCtx?.extensionSettings && typeof stCtx.extensionSettings === 'object' ? stCtx.extensionSettings : {};
        const settingKeys = Object.keys(extSettings).filter((k) => !isSelfWorkshopAsset(k));
        const allExts = Array.from(extMap.values()).filter((e) => includeBuiltin || e.type === 'third-party');
        const thirdParty = allExts.filter((e) => e.type === 'third-party');
        const builtin = allExts.filter((e) => e.type !== 'third-party');
        const isTauri = allExts.some((e) => /tauritavern/i.test(e.name) || /tauritavern/i.test(e.displayName)) || Boolean(topWin?.__TAURI__ || topWin?.__TAURI_INTERNALS__);

        let helperScriptCount = 0;
        if (typeof scanEnvironmentAssets === 'function') {
          try {
            const sc = await scanEnvironmentAssets();
            const allSc = [...(sc?.globalAssets?.allGlobalScripts || []), ...(sc?.cardAssets?.scripts || [])];
            helperScriptCount = allSc.filter((s) => !isSelfWorkshopAsset(s?.name, s?.id)).length;
          } catch {}
        }

        const out = {
          hostApp: isTauri ? 'TauriTavern' : 'SillyTavern',
          mainApi: String(stCtx?.mainApi || ''),
          activePreset: String(ctxBag.currentPresetName || ''),
          tavernHelperAvailable: typeof topWin?.TavernHelper !== 'undefined',
          tavernHelperScriptCountExcludingSelf: helperScriptCount,
          thirdPartyExtensions: thirdParty,
          builtinExtensions: includeBuiltin ? builtin : undefined,
          extensionSettingsKeys: settingKeys.slice(0, 60),
          note: '如需排查某个具体插件/数据库配置，请传其名称调用 inspect_extension_detail。',
        };
        return {
          ok: true,
          summary: `扫到 ${thirdParty.length} 个第三方扩展${includeBuiltin ? ` / ${builtin.length} 个内置扩展` : ''}`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      if (fnName === 'inspect_extension_detail') {
        const rawTarget = String(args.extensionName || '').trim();
        if (!rawTarget) return { ok: false, summary: '缺少扩展名', resultText: '请提供 extensionName。' };
        if (isSelfWorkshopAsset(rawTarget)) {
          return { ok: false, summary: '已隐藏工坊自身', resultText: '内置《幕后工坊》条目已按规则跳过并隐藏，请改查其他酒馆扩展。' };
        }
        const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
        const stCtx = typeof getSTContext === 'function' ? getSTContext() : (topWin?.SillyTavern?.getContext?.() || null);
        const includeMeta = args.includeChatMetadata !== false;
        const normKey = (s) => String(s || '').toLowerCase().replace(/^third-party\//, '').replace(/[^a-z0-9一-龥]/g, '');
        const qNorm = normKey(rawTarget);
        if (!qNorm) {
          return { ok: false, summary: '扩展名无效', resultText: '请提供包含字母、数字或汉字的有效 extensionName。' };
        }

        // 尝试拉取 manifest.json（同源静态文件）
        let manifest = null;
        try {
          const fetchFn = typeof topWin?.fetch === 'function' ? topWin.fetch.bind(topWin) : (typeof fetch === 'function' ? fetch : null);
          if (fetchFn) {
            const cleanFolder = rawTarget.replace(/^third-party\//, '');
            const candidates = [
              `/scripts/extensions/third-party/${encodeURIComponent(cleanFolder)}/manifest.json`,
              `/scripts/extensions/${encodeURIComponent(cleanFolder)}/manifest.json`,
            ];
            for (const url of candidates) {
              const AC = typeof AbortController !== 'undefined' ? AbortController : topWin?.AbortController;
              const ctrl = AC ? new AC() : null;
              const t = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, 6000) : null;
              let r = null;
              try {
                r = await fetchFn(url, ctrl ? { method: 'GET', credentials: 'same-origin', signal: ctrl.signal } : { method: 'GET', credentials: 'same-origin' });
              } finally {
                if (t) clearTimeout(t);
              }
              if (r && r.ok) {
                manifest = sanitizeSensitiveObj(await r.json());
                break;
              }
            }
          }
        } catch {}

        // 匹配 extensionSettings（自动脱敏）
        const extSettings = stCtx?.extensionSettings && typeof stCtx.extensionSettings === 'object' ? stCtx.extensionSettings : {};
        const matchedSettings = {};
        for (const [k, v] of Object.entries(extSettings)) {
          if (isSelfWorkshopAsset(k)) continue;
          const kn = normKey(k);
          if (kn && (kn.includes(qNorm) || qNorm.includes(kn))) {
            matchedSettings[k] = sanitizeSensitiveObj(v);
          }
        }

        // 匹配当前聊天 chat_metadata（排查数据库/记忆表等插件异常非常关键）
        const matchedChatMeta = {};
        if (includeMeta && stCtx?.chatMetadata && typeof stCtx.chatMetadata === 'object') {
          for (const [k, v] of Object.entries(stCtx.chatMetadata)) {
            if (isSelfWorkshopAsset(k)) continue;
            const kn = normKey(k);
            if (kn && (kn.includes(qNorm) || qNorm.includes(kn) || /table|db|data|sheet|memory|oracle|chatu/i.test(k))) {
              matchedChatMeta[k] = sanitizeSensitiveObj(v);
            }
          }
        }

        const out = {
          query: rawTarget,
          manifest,
          matchedExtensionSettings: matchedSettings,
          matchedChatMetadata: includeMeta ? matchedChatMeta : undefined,
        };
        const hitCnt = (manifest ? 1 : 0) + Object.keys(matchedSettings).length + Object.keys(matchedChatMeta).length;
        return {
          ok: true,
          summary: hitCnt > 0 ? `获取「${rawTarget}」配置与元数据（命中 ${hitCnt} 项，已脱敏）` : `未在当前配置中找到「${rawTarget}」`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      if (fnName === 'diff_two_presets') {
        const left = extractPresetEntriesForTool(args.leftSource, ctxBag);
        const right = extractPresetEntriesForTool(args.rightSource, ctxBag);
        const maxItems = Math.max(5, Math.min(80, Number(args.maxDiffItems) || 30));
        const lMap = new Map(left.entries.map((e) => [e.id, e]));
        const rMap = new Map(right.entries.map((e) => [e.id, e]));
        const added = [];
        const deleted = [];
        const modified = [];
        let unchangedCount = 0;

        right.entries.forEach((re) => {
          const le = lMap.get(re.id);
          if (!le) {
            added.push({ id: re.id, name: re.name, role: re.role, enabled: re.enabled, chars: re.content.length });
          } else if (le.name !== re.name || le.role !== re.role || le.enabled !== re.enabled || le.content !== re.content) {
            modified.push({
              id: re.id,
              name: re.name,
              beforeName: le.name !== re.name ? le.name : undefined,
              enabledChange: le.enabled !== re.enabled ? `${le.enabled} -> ${re.enabled}` : undefined,
              roleChange: le.role !== re.role ? `${le.role} -> ${re.role}` : undefined,
              charsChange: le.content.length !== re.content.length ? `${le.content.length} -> ${re.content.length}` : undefined,
            });
          } else {
            unchangedCount += 1;
          }
        });
        left.entries.forEach((le) => {
          if (!rMap.has(le.id)) {
            deleted.push({ id: le.id, name: le.name, role: le.role, enabled: le.enabled, chars: le.content.length });
          }
        });

        const out = {
          left: { name: left.name, count: left.entries.length },
          right: { name: right.name, count: right.entries.length },
          summary: { added: added.length, deleted: deleted.length, modified: modified.length, unchanged: unchangedCount },
          added: added.slice(0, maxItems),
          deleted: deleted.slice(0, maxItems),
          modified: modified.slice(0, maxItems),
        };
        return {
          ok: true,
          summary: `对比完成：+${added.length} / -${deleted.length} / ~${modified.length}（未变 ${unchangedCount}）`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      if (fnName === 'audit_preset_integrity') {
        const target = extractPresetEntriesForTool(args.source || 'current', ctxBag);
        const entries = target.entries;
        const issues = [];

        // 1. 重复 ID 检查
        const seenIds = new Set();
        const dupIds = [];
        entries.forEach((e) => {
          if (seenIds.has(e.id)) dupIds.push(e.id);
          else seenIds.add(e.id);
        });
        if (dupIds.length > 0) issues.push({ level: 'error', type: 'duplicate_id', detail: `存在重复条目 ID：${dupIds.slice(0, 10).join('、')}` });

        // 2. 变量宏闭环检查（同时覆盖 SPreset {@setvar}/{@getvar} 与酒馆原生 {{setvar}}/{{addvar}}/{{incvar}}/{{decvar}}/{{setglobalvar}}/{{getvar}}）
        const setVars = new Set();
        const getVars = new Set();
        entries.forEach((e) => {
          if (!e.enabled) return;
          const txt = String(e.content || '');
          for (const m of txt.matchAll(/\{@setvar::([^:}]+)::/gi)) {
            const name = String(m[1] || '').trim();
            if (name) setVars.add(name);
          }
          for (const m of txt.matchAll(/\{@getvar::([^}@]+)@\}/gi)) {
            const name = String(m[1] || '').trim();
            if (name) getVars.add(name);
          }
          for (const m of txt.matchAll(/\{\{(?:setvar|addvar|setglobalvar)::([^:}]+)::/gi)) {
            const name = String(m[1] || '').trim();
            if (name) setVars.add(name);
          }
          for (const m of txt.matchAll(/\{\{(?:incvar|decvar)::([^:}]+)(?:::|\}\})/gi)) {
            const name = String(m[1] || '').trim();
            if (name) setVars.add(name);
          }
          for (const m of txt.matchAll(/\{\{getvar::([^}]+)\}\}/gi)) {
            const name = String(m[1] || '').trim();
            if (name) getVars.add(name);
          }
        });
        const undefVars = [...getVars].filter((v) => !setVars.has(v));
        if (undefVars.length > 0) issues.push({ level: 'warn', type: 'undefined_macro_var', detail: `存在未定义即引用的变量宏（{@getvar}/{{getvar}}）：${undefVars.join('、')}` });

        // 3. 常见业务包装标签漏闭合检查（如 <剧情原文>...</剧情原文> 漏斜杠）
        entries.forEach((e) => {
          if (!e.enabled) return;
          const dupOpenRe = /<([一-龥A-Za-z_][一-龥A-Za-z0-9_-]{1,24})>[\s\S]{1,1200}<\1>/g;
          let dm;
          while ((dm = dupOpenRe.exec(e.content)) !== null) {
            const tag = dm[1];
            if (!e.content.includes(`</${tag}>`)) {
              issues.push({ level: 'error', type: 'unclosed_tag', entry: e.name, detail: `条目「${e.name}」出现重复开标签 <${tag}> 且缺少闭合标签 </${tag}>` });
            }
          }
        });

        // 4. 尾部收束冲突检查（防截断 disclaimer vs 禁止后记）
        const enabledText = entries.filter((e) => e.enabled).map((e) => `${e.name}\n${e.content}`).join('\n');
        const hasDisclaimerRule = entries.some((e) => e.enabled && /防截断|<disclaimer>/i.test(`${e.name} ${e.content}`));
        const hasDenyPostscript = /DENY_PREAMBLES_AND_POSTSCRIPTS|PAYLOAD_TAG_CLOSED/i.test(enabledText);
        if (hasDisclaimerRule && hasDenyPostscript) {
          issues.push({ level: 'warn', type: 'tail_rule_conflict', detail: '已启用的「防截断/<disclaimer>」规则与尾部禁止后记/标签闭合即停规则存在潜在冲突，建议确认是否关闭防截断' });
        }

        const out = {
          presetName: target.name,
          entryCount: entries.length,
          enabledCount: entries.filter((e) => e.enabled).length,
          definedVars: [...setVars],
          issueCount: issues.length,
          issues,
        };
        return {
          ok: true,
          summary: issues.length === 0 ? `体检通过（${entries.length} 条目，0 问题）` : `体检发现 ${issues.length} 项潜在问题`,
          resultText: JSON.stringify(out, null, 2),
        };
      }

      return { ok: false, summary: '未实现', resultText: `未实现的工具：${fnName}` };
    } catch (err) {
      return { ok: false, summary: '执行异常', resultText: `工具 ${fnName} 执行异常：${sanitizeSensitiveString(String(err?.message || err), 800)}` };
    }
  }

  return {
    CATALOG,
    RECOMMENDED_IDS,
    TOOL_PACKS,
    isSelfWorkshopAsset,
    getCatalog,
    getToolLabel,
    getToolDefinitions,
    executeTool,
  };
})();
