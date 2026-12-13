  // ===== src/toolEngine.js =====
/**
 * 魔卡工坊 · 标准 OpenAI Function Calling 工程工具箱 (v0.6.0)
 * - 7 个只读工程查询工具（自主查世界书、角色卡、环境冲突、授权全局脚本、同人图鉴、聊天楼层）
 * - 1 个结构化变更提案工具（propose_changes，绝不绕过确认直接写盘，依然走前端校验/沙盒预览/人工点击「✅ 应用」）
 * - 严格遵守代码层防越线铁闸：未授权全局项与第三方保护插件一律拒绝读源码
 */





function getMokaToolDefinitions(workMode = 'taopi', subMode = 'normal') {
  const isExpert = workMode === 'card_mod' && subMode === 'expert';
  const tools = [
    {
      type: 'function',
      function: {
        name: 'list_worldbooks',
        description: '列出当前酒馆中所有可用的世界书名称，方便在用户忘记勾选世界书时主动发现目标世界书。',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_worldbook',
        description: '按世界书名称实时读取其中的条目内容（可按关键词过滤），避免一次性塞入过多无关条目。',
        parameters: {
          type: 'object',
          properties: {
            bookName: { type: 'string', description: '世界书精确名称' },
            keyword: { type: 'string', description: '可选：按标题、触发词或正文关键词过滤' },
            limit: { type: 'integer', description: '最多返回条数，默认 20，上限 40' },
          },
          required: ['bookName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'inspect_character_card',
        description: '读取当前加载角色卡的基础设定、开场白、局部正则、局部脚本与聊天变量摘要。',
        parameters: {
          type: 'object',
          properties: {
            includeCode: { type: 'boolean', description: '是否包含局部正则与脚本完整源码（默认 true）' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_chat_floors',
        description: '按需读取当前酒馆聊天记录的最近 N 层消息，用于排雷或提取剧情上下文。',
        parameters: {
          type: 'object',
          properties: {
            count: { type: 'integer', description: '读取最近几楼，默认 4，上限 12' },
          },
          required: [],
        },
      },
    },
  ];

  if (workMode === 'taopi') {
    tools.push({
      type: 'function',
      function: {
        name: 'search_fanwork_atlas',
        description: '实时检索同人图鉴库或本地外挂知识库，查找精确的 Danbooru 角色标签 (ctag) 与作品信息。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索关键词（角色名、作品名或外貌特征，逗号分隔）' },
          },
          required: ['query'],
        },
      },
    });
  }

  if (isExpert) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'scan_environment',
          description: '执行双区环境资产扫描与自动冲突检测（角色卡局部正则/脚本、全局插件与体积、可授权全局项、正文预设及冲突清单）。',
          parameters: { type: 'object', properties: {}, required: [] },
        },
      },
      {
        type: 'function',
        function: {
          name: 'read_authorized_global',
          description: '读取用户已勾选授权或带 [魔卡工坊] 标记自建的全局正则/轻量脚本完整源码。受保护第三方插件与未授权项会被安全铁闸拒读。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '扫描结果中的全局正则或全局脚本 id（或精确名称）' },
            },
            required: ['id'],
          },
        },
      },
    );
  }

  tools.push({
    type: 'function',
    function: {
      name: 'propose_changes',
      description: '提交结构化的世界书/角色卡/全局正则脚本改动提案或可下载脚本文件（不会直接写盘，会交由用户在界面预览并点击「应用」）。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '本次改动的一句话摘要' },
          operations: { type: 'array', description: '世界书改动数组', items: { type: 'object' } },
          cardOperations: { type: 'array', description: '角色卡局部字段/正则/脚本改动数组（仅专家模式）', items: { type: 'object' } },
          globalOperations: { type: 'array', description: '受控全局正则/轻量脚本改动数组（仅专家模式）', items: { type: 'object' } },
          exportFiles: { type: 'array', description: '可下载的酒馆助手 .json 脚本或正则文件数组', items: { type: 'object' } },
        },
        required: ['summary'],
      },
    },
  });

  return tools;
}

async function executeMokaToolCall(toolCall, ctxBag = {}) {
  const fnName = String(toolCall?.function?.name || '').trim();
  let args = {};
  try {
    const rawArgs = toolCall?.function?.arguments;
    args = typeof rawArgs === 'string' && rawArgs.trim() ? JSON.parse(rawArgs) : (rawArgs && typeof rawArgs === 'object' ? rawArgs : {});
  } catch {
    return { resultText: `工具参数 JSON 解析失败（${fnName}），请检查参数格式后重试。` };
  }

  const cfg = ctxBag.cfg || {};

  try {
    if (fnName === 'list_worldbooks') {
      const names = await listWorldbookNames();
      return {
        resultText: JSON.stringify({ count: names.length, worldbooks: names.slice(0, 120) }, null, 2),
      };
    }

    if (fnName === 'read_worldbook') {
      const bookName = String(args.bookName || '').trim();
      if (!bookName) return { resultText: '缺少必填参数 bookName' };
      const kw = String(args.keyword || '').trim().toLowerCase();
      const lim = Math.min(40, Math.max(1, Number(args.limit) || 20));
      const data = await loadWorldbookData(bookName);
      let entries = Object.values(data.entries || {}).filter(Boolean);
      if (kw) {
        entries = entries.filter((e) =>
          String(e.comment || '').toLowerCase().includes(kw)
          || (Array.isArray(e.key) && e.key.some((k) => String(k).toLowerCase().includes(kw)))
          || String(e.content || '').toLowerCase().includes(kw)
        );
      }
      const total = entries.length;
      const sliced = entries.slice(0, lim).map((e) => ({
        uid: e.uid,
        comment: e.comment || '',
        key: Array.isArray(e.key) ? e.key : [],
        enabled: !e.disable,
        constant: Boolean(e.constant),
        content: String(e.content || '').slice(0, 1800),
      }));
      return {
        resultText: JSON.stringify({ bookName, totalMatched: total, returned: sliced.length, entries: sliced }, null, 2),
      };
    }

    if (fnName === 'inspect_character_card') {
      const info = inspectCurrentCharacterCard();
      if (!info.available) return { resultText: '当前酒馆未加载任何角色卡。' };
      const inc = args.includeCode !== false;
      const out = {
        name: info.name,
        avatar: info.avatar,
        boundBook: info.boundBook,
        fields: Object.fromEntries(Object.entries(info.fields || {}).map(([k, v]) => [k, String(v || '').slice(0, 1200)])),
        alternateGreetingsCount: (info.alternateGreetings || []).length,
        regexScripts: (info.regexScripts || []).map((r, i) => ({
          index: i,
          scriptName: r.scriptName || '',
          disabled: Boolean(r.disabled),
          placement: r.placement || [],
          findRegex: inc ? (r.findRegex || '') : '(omitted)',
          replaceString: inc ? String(r.replaceString || '').slice(0, 2500) : '(omitted)',
        })),
        helperScripts: (info.helperScripts || []).map((s, i) => ({
          index: i,
          name: s.name || '',
          enabled: s.enabled !== false,
          content: inc ? String(s.content || '').slice(0, 4000) : '(omitted)',
        })),
        hasVariables: Boolean(info.chatVariables),
      };
      return { resultText: JSON.stringify(out, null, 2).slice(0, 18000) };
    }

    if (fnName === 'read_chat_floors') {
      const ctx = getSTContext();
      const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
      const count = Math.min(12, Math.max(1, Number(args.count) || 4));
      const start = Math.max(0, chat.length - count);
      const msgs = chat.slice(start).map((m, idx) => ({
        floor: start + idx,
        isUser: Boolean(m?.is_user),
        name: m?.name || '',
        text: String(m?.mes || '').slice(0, 1600),
      }));
      return { resultText: JSON.stringify({ totalFloors: chat.length, returned: msgs }, null, 2) };
    }

    if (fnName === 'search_fanwork_atlas') {
      const q = String(args.query || '').trim();
      if (!q) return { resultText: '缺少查询关键词 query' };
      const kb = await collectKnowledgeContext(cfg, { manualQuery: q });
      return { resultText: String(kb?.text || '未检索到匹配结果').slice(0, 10000) };
    }

    if (fnName === 'scan_environment') {
      const scan = await scanEnvironmentAssets();
      const out = {
        cardAssets: {
          cardName: scan.cardAssets.cardName,
          boundBook: scan.cardAssets.boundBook,
          regexes: scan.cardAssets.regexes.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, size: r.kbStr })),
          scripts: scan.cardAssets.scripts.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, size: s.kbStr })),
        },
        globalAssets: {
          lockedPlugins: scan.globalAssets.lockedPlugins.slice(0, 20),
          editableRegexes: scan.globalAssets.editableRegexes.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled, size: r.kbStr, ownedByMoka: r.ownedByMoka })),
          editableScripts: scan.globalAssets.editableScripts.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, size: s.kbStr, ownedByMoka: s.ownedByMoka })),
          mainPreset: { name: scan.globalAssets.mainPreset.name, enabledCount: scan.globalAssets.mainPreset.enabledCount, size: scan.globalAssets.mainPreset.kbStr },
        },
        conflicts: scan.conflicts || [],
      };
      return { resultText: JSON.stringify(out, null, 2).slice(0, 14000) };
    }

    if (fnName === 'read_authorized_global') {
      const wantId = String(args.id || '').trim();
      if (!wantId) return { resultText: '缺少参数 id' };
      const scan = await scanEnvironmentAssets();
      const auth = cfg.expertGlobalAuth || {};
      const authRx = new Set(auth.regexIds || []);
      const authSc = new Set(auth.scriptIds || []);

      const rx = scan.globalAssets.allGlobalRegexes.find((r) => r.id === wantId || r.name === wantId);
      if (rx) {
        const lock = isProtectedGlobalItem(rx.name, rx.raw?.replaceString || '', 'regex');
        if (lock.locked) return { resultText: `安全铁闸拒读：${lock.reason}` };
        if (!isMokaOwned(rx.name, rx.raw?.replaceString || '') && !authRx.has(rx.id)) {
          return { resultText: `未授权拒读：请先提醒用户在专家中控台勾选全局正则「${rx.name}」` };
        }
        return { resultText: JSON.stringify({ type: 'global_regex', id: rx.id, name: rx.name, raw: rx.raw }, null, 2).slice(0, 16000) };
      }

      const sc = scan.globalAssets.allGlobalScripts.find((s) => s.id === wantId || s.name === wantId);
      if (sc) {
        const lock = isProtectedGlobalItem(sc.name, sc.raw?.content || '', 'script');
        if (lock.locked) return { resultText: `安全铁闸拒读：${lock.reason}` };
        if (!isMokaOwned(sc.name, sc.raw?.content || '') && !authSc.has(sc.id)) {
          return { resultText: `未授权拒读：请先提醒用户在专家中控台勾选全局脚本「${sc.name}」` };
        }
        return { resultText: JSON.stringify({ type: 'global_script', id: sc.id, name: sc.name, content: String(sc.raw?.content || '').slice(0, 18000) }, null, 2) };
      }
      return { resultText: `未找到标识为「${wantId}」的全局正则或脚本。` };
    }

    if (fnName === 'propose_changes') {
      const isExpert = cfg.workMode === 'card_mod' && cfg.cardModSubMode === 'expert';
      const isNormalCardMod = cfg.workMode === 'card_mod' && cfg.cardModSubMode !== 'expert';
      const rawOps = Array.isArray(args.operations) ? args.operations.filter((x) => x && typeof x === 'object') : [];
      const rawCardOps = Array.isArray(args.cardOperations) ? args.cardOperations.filter((x) => x && typeof x === 'object') : [];
      const rawGlobalOps = Array.isArray(args.globalOperations) ? args.globalOperations.filter((x) => x && typeof x === 'object') : [];
      const rawExportFiles = Array.isArray(args.exportFiles) ? args.exportFiles.filter((x) => x && typeof x === 'object') : [];

      let strippedCount = 0;
      let cardOperations = rawCardOps;
      let globalOperations = rawGlobalOps;
      let exportFiles = rawExportFiles;
      if (!isExpert) {
        strippedCount += globalOperations.length + exportFiles.length;
        globalOperations = [];
        exportFiles = [];
        if (isNormalCardMod) {
          const allowed = cardOperations.filter((o) => String(o?.target || '').toLowerCase() === 'field');
          strippedCount += cardOperations.length - allowed.length;
          cardOperations = allowed;
        } else {
          strippedCount += cardOperations.length;
          cardOperations = [];
        }
      } else {
        const safeCardOps = cardOperations.filter((o) => {
          const t = String(o?.target || '').toLowerCase();
          const a = String(o?.action || 'patch').toLowerCase();
          return t === 'field' || a === 'create';
        });
        const safeGlobalOps = globalOperations.filter((o) => String(o?.action || 'create').toLowerCase() === 'create');
        strippedCount += (cardOperations.length - safeCardOps.length) + (globalOperations.length - safeGlobalOps.length);
        cardOperations = safeCardOps;
        globalOperations = safeGlobalOps;
      }

      const proposal = {
        summary: String(args.summary || '').trim(),
        operations: rawOps,
        cardOperations,
        globalOperations,
        exportFiles,
      };
      const total = proposal.operations.length + proposal.cardOperations.length + proposal.globalOperations.length + proposal.exportFiles.length;
      const stripNote = strippedCount > 0 ? `（已按当前策划安全红线自动拦截 ${strippedCount} 项越权正则/脚本/全局改动）` : '';
      return {
        proposedOps: total > 0 ? proposal : null,
        resultText: `已接收改动提案（共 ${total} 项）${stripNote}，将展示给用户审核并由用户点击「✅ 应用」或「📥 下载」。现在请用简洁中文向用户总结本轮做了什么、是否有冲突提醒并请用户确认。`,
      };
    }

    return { resultText: `未知工具名称：${fnName}` };
  } catch (err) {
    return { resultText: `工具 ${fnName} 执行异常：${err?.message || err}` };
  }
}

// ===== v1.6.2 统筹专属只读/验货工具引擎（14工具 · 严格仅限 preset 统筹模块，自动隐藏工坊自身） =====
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
          scope: { type: 'string', description: '检索范围：current(当前目标预设) | external(外部参考预设) | all(全部，默认)' },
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
      desc: '按文件名与行号/关键词分片精读文件篮里的附件',
      recommended: true,
      parameters: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: '文件篮中的文件名（留空则列出全部文件目录）' },
          keyword: { type: 'string', description: '可选：按关键词定位匹配行及上下文' },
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
      desc: '按关键词跨世界书或指定世界书检索条目（纯只读）',
      recommended: false,
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '检索关键词（匹配标题、触发词或正文）' },
          bookName: { type: 'string', description: '可选：指定单本世界书名称，留空则跨已勾选/绑定世界书检索' },
          limit: { type: 'integer', description: '最多返回条数，默认 15，上限 30' },
        },
        required: ['keyword'],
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
      desc: '查看当前角色卡绑定的世界书、开场白数、局部正则/脚本与变量概览',
      recommended: false,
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
      desc: '只读扫描酒馆/TauriTavern 版本、运行模式及全部已装内置与第三方 Git 扩展清单（自动隐藏工坊自身）',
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
  ];

  const TOOL_PACKS = {
    preset_edit: {
      label: '改预设/缝合',
      ids: ['search_presets', 'read_file_basket', 'dry_run_preset_patch', 'diff_two_presets', 'audit_preset_integrity'],
    },
    troubleshoot: {
      label: '排雷/查插件',
      ids: ['inspect_st_environment', 'inspect_extension_detail', 'inspect_regex_scripts', 'sample_chat_floors', 'test_regex_live', 'inspect_chat_variables'],
    },
  };

  function isSelfWorkshopAsset(name = '', id = '') {
    const s = `${String(name || '')} ${String(id || '')}`;
    return /幕后工坊|魔卡工坊|万能助手|st-waneng-assistant|backstage-workshop|moka-workshop/i.test(s);
  }

  function sanitizeSensitiveObj(val, depth = 0) {
    if (depth > 6) return '[MAX_DEPTH]';
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return val.length > 1200 ? `${val.slice(0, 1200)}…(len:${val.length})` : val;
    if (typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.slice(0, 40).map((it) => sanitizeSensitiveObj(it, depth + 1));
    const out = {};
    const keys = Object.keys(val).slice(0, 60);
    for (const k of keys) {
      if (/key|token|secret|password|passwd|auth(?!or(?!iz))|cookie|credential|webhook|bearer|private/i.test(k)) {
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
    // 严格作用域隔离：仅统筹（preset）模块可获取业务工具，其他模块一律返回空数组
    if (moduleKey !== 'preset') return [];
    const wanted = new Set(Array.isArray(selectedIds) ? selectedIds : RECOMMENDED_IDS);
    return CATALOG.filter((t) => wanted.has(t.id)).map((t) => ({
      type: 'function',
      function: {
        name: t.id,
        description: `【统筹只读工具】${t.label}：${t.desc}`,
        parameters: t.parameters,
      },
    }));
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

  async function executeTool(toolCall, ctxBag = {}) {
    if (ctxBag.moduleKey !== 'preset') {
      return { ok: false, summary: '作用域拦截', resultText: '安全拦截：业务工具仅允许在「统筹」模块调用。' };
    }
    const fnName = String(toolCall?.function?.name || '').trim();
    if (!CATALOG_BY_ID[fnName]) {
      return { ok: false, summary: '未知工具', resultText: `未知统筹工具：${fnName}` };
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
        const scope = String(args.scope || 'all').trim().toLowerCase();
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
          }, null, 2).slice(0, 42000),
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
                replaceString: inc ? String(r.replaceString || '').slice(0, 2200) : '(omitted)',
              }));
            out.cardScripts = (info.helperScripts || [])
              .filter((s) => !isSelfWorkshopAsset(s.name, s.id) && matchKw(s.name, s.content))
              .map((s, i) => ({
                index: i,
                name: s.name || '',
                enabled: s.enabled !== false,
                content: inc ? String(s.content || '').slice(0, 3500) : '(omitted)',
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
              findRegex: inc ? String(r.raw?.findRegex || '').slice(0, 600) : '(omitted)',
              replaceString: inc ? String(r.raw?.replaceString || '').slice(0, 1500) : '(omitted)',
            }));
          out.globalScripts = gSc
            .filter((s) => !isSelfWorkshopAsset(s.name, s.id) && matchKw(s.name, s.raw?.content || ''))
            .slice(0, 20)
            .map((s) => ({
              id: s.id,
              name: s.name,
              enabled: s.enabled,
              size: s.kbStr || '',
              content: inc ? String(s.raw?.content || '').slice(0, 2500) : '(omitted)',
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
                findRegex: inc ? String(r?.findRegex || '').slice(0, 600) : '(omitted)',
                replaceString: inc ? String(r?.replaceString || '').slice(0, 1500) : '(omitted)',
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
              const cfgTxt = mergedCfg ? JSON.stringify(mergedCfg).slice(0, 800) : '';
              if (!matchKw(rec.dir, rec.scriptSrcs.join(' ') + ' ' + cfgTxt)) continue;
              const entry = {
                name: rec.dir,
                source: 'third-party-git',
                enabled: rec.enabled,
                baseUrl: rec.baseUrl,
                config: inc && cfgTxt ? cfgTxt : undefined,
              };
              if (inc && hydratedCount < 5) {
                hydratedCount += 1;
                const mTxt = await fetchTextSafe(`${rec.baseUrl}/manifest.json`, 3500);
                if (mTxt) {
                  entry.manifest = mTxt.slice(0, 1200);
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
                if (jsTxt) entry.codeSnippet = jsTxt.slice(0, 4000);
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
                config: inc ? rawStr.slice(0, 800) : '(omitted)',
              });
            });
            out.gitPlugins = out.gitPlugins.slice(0, 40);
          } catch {}
        }
        const total = out.cardRegexes.length + out.cardScripts.length + out.globalRegexes.length + out.globalScripts.length + out.presetRegexes.length + out.gitPlugins.length;
        return {
          ok: true,
          summary: `勘察到 ${total} 项正则/脚本（已隐藏工坊自身）`,
          resultText: JSON.stringify(out, null, 2).slice(0, 18000),
        };
      }

      if (fnName === 'read_file_basket') {
        const pool = Array.isArray(ctxBag.attachments) ? ctxBag.attachments : [];
        const fname = String(args.filename || '').trim();
        if (!fname) {
          const listing = pool.map((a) => ({
            name: a.name || '',
            chars: String(a.content || '').length,
            lines: String(a.content || '').split('\n').length,
          }));
          return {
            ok: true,
            summary: `列出文件篮 ${listing.length} 个文件`,
            resultText: JSON.stringify({ count: listing.length, files: listing }, null, 2),
          };
        }
        const hit = pool.find((a) => a && (a.name === fname || String(a.name || '').includes(fname)));
        if (!hit) return { ok: false, summary: '未找到文件', resultText: `文件篮中未找到「${fname}」。` };
        const allLines = String(hit.content || '').split('\n');
        const kw = String(args.keyword || '').trim().toLowerCase();
        if (kw) {
          const matched = [];
          allLines.forEach((ln, idx) => {
            if (ln.toLowerCase().includes(kw) && matched.length < 40) {
              matched.push(`L${idx + 1}: ${ln.slice(0, 400)}`);
            }
          });
          return {
            ok: true,
            summary: `在《${hit.name}》检索到 ${matched.length} 行`,
            resultText: JSON.stringify({ filename: hit.name, totalLines: allLines.length, keyword: kw, matches: matched }, null, 2).slice(0, 16000),
          };
        }
        const start = Math.max(1, Number(args.startLine) || 1);
        const count = Math.min(300, Math.max(10, Number(args.lineCount) || 120));
        const slice = allLines.slice(start - 1, start - 1 + count).map((ln, idx) => `L${start + idx}: ${ln}`).join('\n');
        return {
          ok: true,
          summary: `读取《${hit.name}》第 ${start}~${Math.min(allLines.length, start + count - 1)} 行`,
          resultText: JSON.stringify({ filename: hit.name, totalLines: allLines.length, startLine: start, content: slice.slice(0, 16000) }, null, 2),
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
            text: String(m.mes || '').slice(0, 1800),
          });
        }
        return {
          ok: true,
          summary: `采样 ${msgs.length} 层楼（共 ${chat.length} 楼）`,
          resultText: JSON.stringify({ totalFloors: chat.length, returned: msgs }, null, 2).slice(0, 18000),
        };
      }

      if (fnName === 'test_regex_live') {
        const re = parseRegexInput(args.findRegex, args.flags || 'g');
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
            regex: `/${re.source}/${re.flags}`,
            matchCount: matches.length,
            matches: matches.slice(0, 15),
            replacedPreview: replaced !== null ? replaced.slice(0, 3000) : null,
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

      if (fnName === 'search_worldbook_entries') {
        const kw = String(args.keyword || '').trim().toLowerCase();
        const wantBook = String(args.bookName || '').trim();
        const lim = Math.min(30, Math.max(1, Number(args.limit) || 15));
        const hits = [];
        if (wantBook && typeof loadWorldbookData === 'function') {
          const data = await loadWorldbookData(wantBook);
          for (const e of Object.values(data?.entries || {})) {
            if (!e) continue;
            const txt = `${e.comment || ''}\n${(e.key || []).join(',')}\n${e.content || ''}`.toLowerCase();
            if (!kw || txt.includes(kw)) {
              hits.push({ book: wantBook, uid: e.uid, comment: e.comment || '', key: e.key || [], enabled: !e.disable, snippet: String(e.content || '').slice(0, 800) });
            }
          }
        } else {
          // 优先扫统筹已勾选世界书，再兜底扫全部世界书列表
          const checkedWb = Array.isArray(ctxBag.wbItems) ? ctxBag.wbItems : [];
          for (const b of checkedWb) {
            for (const e of (b?.entries || [])) {
              const txt = `${e.comment || ''}\n${(e.key || []).join(',')}\n${e.content || ''}`.toLowerCase();
              if (!kw || txt.includes(kw)) {
                hits.push({ book: b.bookName || b.name || '', uid: e.uid, comment: e.comment || '', key: e.key || [], enabled: !e.disable, snippet: String(e.content || '').slice(0, 800) });
              }
            }
          }
          if (hits.length === 0 && typeof listWorldbookNames === 'function' && typeof loadWorldbookData === 'function') {
            const names = await listWorldbookNames();
            for (const bn of names.slice(0, 12)) {
              try {
                const data = await loadWorldbookData(bn);
                for (const e of Object.values(data?.entries || {})) {
                  if (!e) continue;
                  const txt = `${e.comment || ''}\n${(e.key || []).join(',')}\n${e.content || ''}`.toLowerCase();
                  if (!kw || txt.includes(kw)) {
                    hits.push({ book: bn, uid: e.uid, comment: e.comment || '', key: e.key || [], enabled: !e.disable, snippet: String(e.content || '').slice(0, 700) });
                  }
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
          resultText: JSON.stringify({ keyword: kw, totalMatched: hits.length, entries: sliced }, null, 2).slice(0, 16000),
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
        let target = vars;
        if (pStr) {
          for (const seg of pStr.split('.').filter(Boolean)) {
            if (target && typeof target === 'object' && seg in target) target = target[seg];
            else return { ok: false, summary: '路径不存在', resultText: `变量路径「${pStr}」不存在（在 ${seg} 处中断）。` };
          }
        }
        return {
          ok: true,
          summary: pStr ? `读取变量路径 ${pStr}` : `读取变量树（${Object.keys(vars).length} 个顶层键）`,
          resultText: JSON.stringify({ path: pStr || '(root)', value: target }, null, 2).slice(0, 16000),
        };
      }

      if (fnName === 'inspect_card_overview') {
        const info = typeof inspectCurrentCharacterCard === 'function' ? inspectCurrentCharacterCard() : { available: false };
        if (!info?.available) return { ok: true, summary: '未加载角色卡', resultText: '当前酒馆未加载任何角色卡。' };
        const fieldLens = {};
        Object.entries(info.fields || {}).forEach(([k, v]) => { fieldLens[k] = String(v || '').length; });
        const out = {
          name: info.name,
          boundBook: info.boundBook || '',
          fieldCharLengths: fieldLens,
          alternateGreetingsCount: (info.alternateGreetings || []).length,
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
        if (kind === 'json' || (kind === 'all' && /^\s*[\[{]/.test(code))) {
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
            let resp = await fetchFn('/api/extensions/discover', { method: 'GET', credentials: 'same-origin' });
            if (resp && resp.status === 405) {
              resp = await fetchFn('/api/extensions/discover', { method: 'POST', credentials: 'same-origin' });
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
          note: '已自动跳过并隐藏《幕后工坊》自身条目。如需排查某个具体插件/数据库配置，请传其名称调用 inspect_extension_detail。',
        };
        return {
          ok: true,
          summary: `扫到 ${thirdParty.length} 个第三方扩展${includeBuiltin ? ` / ${builtin.length} 个内置扩展` : ''}（已隐藏工坊自身）`,
          resultText: JSON.stringify(out, null, 2).slice(0, 16000),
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
              const r = await fetchFn(url, { method: 'GET', credentials: 'same-origin' });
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
          resultText: JSON.stringify(out, null, 2).slice(0, 18000),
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
          resultText: JSON.stringify(out, null, 2).slice(0, 18000),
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

        // 2. {@setvar} / {@getvar} 闭环检查
        const setVars = new Set();
        const getVars = new Set();
        entries.forEach((e) => {
          if (!e.enabled) return;
          for (const m of e.content.matchAll(/\{@setvar::([^:}]+)::/g)) setVars.add(m[1]);
          for (const m of e.content.matchAll(/\{@getvar::([^}@]+)@\}/g)) getVars.add(m[1]);
        });
        const undefVars = [...getVars].filter((v) => !setVars.has(v));
        if (undefVars.length > 0) issues.push({ level: 'warn', type: 'undefined_macro_var', detail: `存在未定义即引用的 {@getvar} 变量：${undefVars.join('、')}` });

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
          resultText: JSON.stringify(out, null, 2).slice(0, 16000),
        };
      }

      return { ok: false, summary: '未实现', resultText: `未实现的工具：${fnName}` };
    } catch (err) {
      return { ok: false, summary: '执行异常', resultText: `工具 ${fnName} 执行异常：${err?.message || err}` };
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
