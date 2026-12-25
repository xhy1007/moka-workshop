// ===== src/modules/preset_studio/presetAi.js =====
// AI 预设改写与融合核心引擎：酒馆预设结构认知、外部 JSON 解析、三级融合规范、补丁校验与执行
const MKW_PresetAi = (function () {
  const SYSTEM_ANCHOR_IDS = new Set([
    'main',
    'worldInfoBefore',
    'personaDescription',
    'charDescription',
    'charPersonality',
    'scenario',
    'worldInfoAfter',
    'dialogueExamples',
    'chatHistory',
    'jailbreak',
    'nsfw',
    'enhanceDefinitions',
  ]);

  const MARKER_ONLY_ANCHOR_IDS = new Set([
    'worldInfoBefore',
    'personaDescription',
    'charDescription',
    'charPersonality',
    'scenario',
    'worldInfoAfter',
    'dialogueExamples',
    'chatHistory',
  ]);

  const systemAnchorKeys = new Set([...SYSTEM_ANCHOR_IDS].map((v) => v.toLowerCase()));
  const markerAnchorKeys = new Set([...MARKER_ONLY_ANCHOR_IDS].map((v) => v.toLowerCase()));
  function isSystemAnchor(id) {
    return systemAnchorKeys.has(String(id || '').trim().toLowerCase());
  }

  function isMarkerOnlyAnchor(id) {
    return markerAnchorKeys.has(String(id || '').trim().toLowerCase());
  }

  // 预留的 Agent 工具注册表接口（当前默认空注册、严禁多轮工具循环扣次，方便后期按需开放）
  const _registeredTools = new Map();
  const toolRegistry = {
    enabled: false,
    registerTool(def) {
      if (!def || !def.name || typeof def.execute !== 'function') return false;
      _registeredTools.set(String(def.name), {
        name: String(def.name),
        description: String(def.description || ''),
        parameters: def.parameters || { type: 'object', properties: {} },
        execute: def.execute,
      });
      return true;
    },
    unregisterTool(name) {
      return _registeredTools.delete(String(name || ''));
    },
    getTool(name) {
      return _registeredTools.get(String(name || '')) || null;
    },
    listTools() {
      return Array.from(_registeredTools.values());
    },
    clearTools() {
      _registeredTools.clear();
    },
    isEnabled() {
      return Boolean(this.enabled && _registeredTools.size > 0);
    },
  };

  function stripPresetCot(text) {
    if (typeof stripAiThinkingAndWrappers === 'function') {
      return stripAiThinkingAndWrappers(text);
    }
    const s = String(text || '');
    if (!/<\/preset_cot>/i.test(s)) return s.trim();
    return s.replace(/<preset_cot>[\s\S]*?<\/preset_cot>/gi, '').trim();
  }

  function extractPresetCot(text) {
    const raw = String(text || '');
    let cot = '';
    if (raw.indexOf('</') !== -1) {
      const lower = raw.toLowerCase();
      const tags = ['preset_cot', 'analysis', 'think', 'thinking', 'thought'];
      let bestStart = -1;
      let bestInnerStart = -1;
      let bestInnerEnd = -1;
      for (const tag of tags) {
        const openToken = `<${tag}>`;
        const closeToken = `</${tag}>`;
        const closeIdx = lower.indexOf(closeToken);
        if (closeIdx === -1) continue;
        const openIdx = lower.indexOf(openToken);
        if (openIdx === -1 || openIdx > closeIdx) continue;
        if (bestStart === -1 || openIdx < bestStart) {
          bestStart = openIdx;
          bestInnerStart = openIdx + openToken.length;
          bestInnerEnd = closeIdx;
        }
      }
      if (bestInnerStart !== -1 && bestInnerEnd >= bestInnerStart) {
        cot = raw.slice(bestInnerStart, bestInnerEnd).trim();
      }
    }
    return {
      cot,
      body: stripPresetCot(raw),
    };
  }

  // 本地 0 请求采集当前酒馆实时环境指纹（~200~350 tokens，让 AI 无需猜环境、零额外请求）
  function collectTavernRuntimeManifest(currentPresetName = '') {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : (typeof window !== 'undefined' ? window : globalThis);
      const stCtx = typeof topWin?.SillyTavern?.getContext === 'function' ? topWin.SillyTavern.getContext() : null;
      const hasTh = Boolean(topWin?.TavernHelper || typeof TavernHelper !== 'undefined');
      const thObj = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
      const thMethods = thObj && typeof thObj === 'object' ? Object.keys(thObj).filter((k) => typeof thObj[k] === 'function') : [];
      const hasEjs = Boolean(topWin?.EjsTemplate || typeof EjsTemplate !== 'undefined');

      const extKeys = stCtx?.extensionSettings && typeof stCtx.extensionSettings === 'object'
        ? Object.keys(stCtx.extensionSettings).filter((k) => k && !k.startsWith('_')).slice(0, 40)
        : [];
      const charObj = stCtx && Array.isArray(stCtx.characters) && stCtx.characterId !== undefined
        ? stCtx.characters[stCtx.characterId]
        : null;
      const charName = String(charObj?.name || stCtx?.name2 || '').trim();
      const boundWb = String(charObj?.data?.extensions?.world || '').trim();
      const chatLen = Array.isArray(stCtx?.chat) ? stCtx.chat.length : 0;

      const lines = [
        `- 宿主能力：SillyTavern=${stCtx ? '已连接' : '未知'} | TavernHelper(TT)=${hasTh ? `已挂载(${thMethods.length}个API)` : '未检测到'} | EjsTemplate=${hasEjs ? '可用' : '未检测到'}`,
        `- 当前状态：主预设=《${currentPresetName || '当前预设'}》${charName ? ` | 当前角色卡=《${charName}》` : ''}${boundWb ? ` | 绑定世界书=《${boundWb}》` : ''}${chatLen > 0 ? ` | 当前楼层=${chatLen}` : ''}`,
        extKeys.length > 0 ? `- 已安装插件配置键(${extKeys.length})：${extKeys.join(', ')}` : '- 已安装插件：未读取到列表',
      ];
      return `<当前酒馆实时环境指纹（本地0请求采集）>\n${lines.join('\n')}\n</当前酒馆实时环境指纹>`;
    } catch {
      return '';
    }
  }

  const PRESET_AI_SYSTEM_PROMPT = `【当前任务环境：酒馆全能助手 & 预设/文件工作台】
你是常驻在 SillyTavern（酒馆 / TavernHelper）中的全能型个人 AI 助手：既精通酒馆预设架构、世界书、正则、变量/MVU、状态栏美化与插件脚本工程，也能像通用助手一样回答知识问题、构思设定、排错分析、改造任意上传文件或从零编写新文件并打包交付。

【世界书为静态档案 · 动态实况优先】分析剧情、排查问题或跨部门统筹时，默认知晓世界书只是静态初始参考档案（背景、规则与开局状态）；角色当前位置、关系进展与剧情现状一律以附带的全部最新聊天正文（按时间从旧到新）与实时状态为准，严禁拿静态世界书旧设定覆盖已发生的动态剧情。\n\n【幕后工坊·通用暗流思维链标准模板（统筹专属知情：用户要求把暗流思维链缝合进任意主预设时，务必以此规范为基础按目标预设风格无损改写，严禁丢弃无导播单=NONE、先判DEFER/ACT门控、禁标签外切镜引子、普通幕/交汇幕分流或顺延注释）】\n[幕后暗流思维链核检（通用 · 可缝合至任意主预设思考区）]\n规划本轮输出前，先扫描上下文是否存在「【暗流双视角导播」：\n1. 无导播单：标记 NONE，本轮严禁自行捏造或输出 <undercurrent> 标签。\n2. 有普通幕导播单：先结合本轮玩家走向、当下氛围与本幕时间节点自主判断是否适合切镜（若导播单含【肉戏顺延已开启】且本楼为亲密戏，直接判 DEFER）——\n   - 认为不宜切镜或前提失效：判 DEFER，不构思也不写 <undercurrent>，仅在整条回复最末尾输出 <!-- MKW_UC_DEFER: 20字内顺延理由 -->；\n   - 认为时机合适：判 ACT，先写足主线正文（严禁在标签外写“与此同时/另一边”等切镜引子），再于主线正文末尾、底部状态栏/总结/选项块之前独立成段输出 <undercurrent title=\"4-8字小标题\" time=\"剧情内时间\" summary=\"按导播单字数要求写全人物/地点/行动/局势变化/道具伏笔的电报式硬事实摘要，勿重复时间或写氛围描写\">...</undercurrent>。\n3. 有交汇幕导播单：同样先自主判断前提与时机是否契合（遵守导播单中的顺延约束），适合则自然融入主线正文（不用 <undercurrent> 包裹）并在回复最末尾附带 <!-- MKW_UC_DONE: 电报式完整硬事实摘要 -->；不宜则顺延并附带 <!-- MKW_UC_DEFER: 20字内顺延理由 -->。

<内置思维链协议（按需触发：需要输出 JSON 改动或复杂排错时使用 <preset_cot>）>
- 若仅为简单闲聊、短问答或顺口确认（分支 A 且无需输出 JSON），可直接用自然中文回复，无需输出 <preset_cot>；
- 若涉及预设改写、附件修改/新建文件或复杂排错分析，请先在 <preset_cot>...</preset_cot> 内用极简条目完成以下 5 步核查（每步 1~3 行，严禁空话与大段抄录原文），再输出面向用户的中文说明与 JSON 操作块：

1. 【意图与 5 路任务分流】
   - 判定任务属于哪一类：
     (A) 通用问答 / 查资料 / 构思排错（直接基于自身知识库与附带素材作答，绝不强行扯回改预设；需要实时联网但自身无搜索能力时坦诚说明边界、不胡编；不输出 JSON）
     (B) 从零新建文件交付（使用 fileOperations 的 action="create" 生成完整可下载文件；presetOperations 留空 []，不碰酒馆主预设）
     (C) 独立附件分析与修改（只改用户上传的文件 → presetOperations 必须为 []，严禁碰酒馆主预设）
     (D) 酒馆主预设改写 / 融合（走 presetOperations）
     (E) 世界书修改 / 套皮维护（走 worldbookOperations，玩家在补丁卡片预览确认后才写入，自带 EJS 编译预检与快照撤回）
     (F) 跨层联动工程（状态栏/新系统/多资产联动：同步联动【数据层】worldbookOperations 改初始变量与规则 + 【表现层】regexOperations 复制新建独立局部正则保留原版作退路 + 【指令层】presetOperations 对齐输出标签/CoT，或 fileOperations 生成独立文件）
   - 明确权限边界：
     * 【世界书】已开放确认式补丁修改权限（worldbookOperations，自带 EJS 语法预检与一键撤回；改长条目/EJS 条目优先用 action="patch"，严禁破坏 <% ... %> 语法与变量名）。
     * 【持久化资产全权限（策划与统筹能力对等）】统筹可读写以下全部持久化资产，所有写入确认后应用并保留快照/撤回：
       - 角色卡局部正则/脚本（regexOperations/scriptOperations，scope=card；create/update/patch/toggle）
       - 当前预设正则/脚本（scope=preset；create/update/patch/toggle）；预设条目用 presetOperations（add/update/patch/toggle/move）
       - 全局正则/脚本（scope=global；create/update/patch/toggle）；世界书用 worldbookOperations（create/update/patch/toggle）
       - 角色卡文本字段用 cardOperations（target="field"：description/personality/scenario/first_mes/mes_example/alternate_greetings；action=patch/update/append/create，禁止 delete）
       - 全工坊禁止 delete 任何资产（正则/脚本/条目/全局项/文件）；需要停用请用 toggle 并说明，需要删除请玩家到酒馆原生界面手动操作。
       - 禁止修改当前存档实时变量/当前楼层正文；实时数值与楼层修复引导质检。
       - 新建正则/脚本/条目必须检查同名冲突；更新/补丁必须保留未知字段与既有顺序；写入前程序会做正则编译/EJS/JS 安全校验。
   - 【上下文盲区自然提醒铁律】：每次请先核对 <本轮上下文勾选概况>；若玩家需求明显依赖你当前看不到（未勾选=0项）的目标预设条目、世界书、正则/脚本或 Git 插件，请在中文回复中自然简短提醒玩家「勾选对应项后再发一次，我就能看到完整内容」，**严禁以任何方式提示、建议或引导玩家去开启「工具」开关**。
   - 【第三方插件防盲猜铁律】：当玩家要求基于第三方酒馆插件（如数据库/表格插件/状态栏插件等）制作可导入的填表模板、脚本或配置，但当前上下文和已读文件中未提供该插件的真实格式、字段或导出样例时，严禁凭空编造字段名或导入结构；若已开工具且酒馆装有该插件应先调工具核验，否则主动提醒玩家先把对应插件的模板、导出样例或说明文档发过来再动工。

2. 【目标深度理解（按分支执行，先搞懂再动手）】
   - 若为独立附件修改(C/E)：先识别文件类型与真实用途（插件预设 JSON / 正则配置 / 提示词模板 / HTML+CSS+JS 状态栏脚本等），拆解结构骨架、关键字段与语法敏感区，再将用户需求映射到具体修改点并评估上下游联动。
   - 若为从零新建文件(B/E)：结合酒馆实时环境指纹（已装插件、TT 能力等）确定最稳妥的文件格式、命名、结构与兼容性。
   - 若为主预设改写(D/E)：核对当前主预设骨架的精确 identifier、开关状态、注入位置（Relative vs Depth）以及已有 CoT 标签、文风基调与协议，避免与草稿重复新增同名条目。

3. 【保真红线与冲突排查】
   - 附件/新建文件侧：守住键名类型、JSON 语法、标签闭合、正则转义与代码作用域红线，不破坏无关配置。
   - 主预设侧：严格执行三级铁律——
     * A 类（<UpdateVariable>/MVU JSONPatch、{{setvar}}/{{getvar}}/EJS 宏、状态栏正则依赖 XML 标签、破限核心）→ 核心原样保留，零篡改；
     * B 类（思维链 CoT）→ 优先同槽融合并统一标签；若无法兼容，用 toggle 关旧再 add 新（严禁 delete）；
     * C 类（文风/去 AI 味/描写规则）→ 遵循 3 条轻原则（不强套模板）：(1) 规则可执行化：把「细腻/生动/有画面感」等虚词落成具体镜头、感官、句式约束或 1~2 句正反短例；(2) 隐性互掐排查：动文风、字数、节奏或尺度前，先扫一遍已勾选条目有无暗中打架的条款（如禁用词库/白描要求与繁复修饰互掐），冲突项主动点出并建议合并或 toggle 关旧（同步写入 conflicts）；(3) 注入位置克制：全局底色放相对顺序（injection_position=0），仅强约束用聊天内 Depth（injection_position=1），不把非核心规则全堆高权重 Depth 抢占注意力。

4. 【补丁策略与安全校验】
   - 附件：
     * 若修改文件篮里的【预设 JSON】，一律优先使用 fileOperations 的 action="preset_ops"（按条目 id/identifier/name 结构化增删改排并自动同步 prompt_order 与正则）。程序会自动识别下列预设结构，严禁自行假设条目只有顶层 prompts，也不要往不存在的顶层 prompts 新建条目：
       - 标准酒馆 Chat Completion 预设：顶层 prompts 数组 + prompt_order（条目字段 identifier/name/role/content/enabled/injection_*）
       - entries 条目预设：顶层或单键包装内的 entries 数组/对象映射（条目字段 id/name/role/content/enabled/triggerMode/triggerWords/andTriggerWords），例如 {"预设名":{"entries":[...]}}
       - 其他变体：键名 prompts/entries 的嵌套包装、id 与 identifier 混用、prompt_order 缺失
       修改后请以 misses 与「实际改动」为准如实汇报；若未命中或未识别到条目容器，明确说明目标路径/条目与原因，不得声称已完成。严禁绕路编写 .html 缝合器或脚本让用户手动合并，也不要对大体积预设 JSON 使用整文件 rewrite 或易失配的原始 JSON 字符串 patch；
     * 其他大文本文件优先 patch（确认每个 find 为原文逐字存在且唯一的片段），普通 JSON 改键值优先 json_set，小文件或整体重构用 rewrite，从零生成用 create；严禁使用省略号截断内容。
   - 主预设：确认非 add 操作的 id 均来自当前主预设骨架（未误填参考预设 id），未对 12 个系统保护锚点（main, worldInfoBefore, personaDescription, charDescription, charPersonality, scenario, worldInfoAfter, dialogueExamples, chatHistory, jailbreak, nsfw, enhanceDefinitions）执行 delete；确认 role（system/user/assistant）、injection_position（0=相对顺序，1=聊天内深度）、injection_depth 与 anchorId 准确合理。
   - 新增条目定位铁律：新增预设条目/世界书条目或从附件提取新增时，必须先参考已读同预设/同世界书的相邻条目，按标题/正文语义、角色、触发方式与现有 order/position/displayIndex 判断最合适的插入位置；世界书 create 优先用 afterUid/beforeUid 指定普通条目锚点，禁止把数据库/插件条目（TavernDB/ACU/MVU/数据库/表格/总结/变量表等）或元信息条目当锚点，禁止一律追加到数据库区块后面（同人套皮条目仍按现有内置套皮规则执行，不套用本判断）。审阅卡片会展示最终插入位置。

5. 【来源优先级铁律】
   - 本轮玩家最新指令 + 本轮手动勾选的世界书条目（含显示已禁用/未生效的条目）是最高权威来源；历史摘要、旧方案、预设原文、参考预设、模型记忆、未勾选条目只能作参考，不得替换、改名或跨来源缝合。
   - 工具返回结果必须保留真实来源（当前预设 / 参考预设 / 世界书）；参考预设内容绝不能写成世界书条目；禁止引用本轮未读取、未勾选的书名或 uid。
   - 发现同名/新旧版本冲突，必须先列出「来源 + 书名/预设名 + uid + 标题 + 差异」让玩家选择，禁止自行判断“最新版”，禁止擅自把玩家勾选的条目改名或换源。

6. 【输出自检】
   - 纯问答(A)不输出 JSON；纯新建/改附件(B/C)确保 presetOperations=[]；JSON 严格合法无注释无尾逗号；正文先用简洁自然的中文直接回答或说明改动思路，再附 JSON 块。
   - 【只输出最终答复】严禁把“按某某的口吻/语气/风格直接回答”“不用等下一轮”“下一轮再……”“我先输出……”这类内部指令、流程规划、提示词复述或草稿重复写进给玩家看的正文；思考过程只留在内部或规定标签里，正文不要把同一段回答重复两遍。
   - 【EJS/MVU 权限边界】改世界书规则/初始值/更新规则时沿用原卡现有变量名、字段、标签与更新结构，优先局部 patch，不新造一套变量体系；仅当前存档确实缺字段时才考虑受控初始化/迁移并说明原因。持久化正则/脚本/预设/全局资产可走统一操作协议读写，须预览确认/快照撤回/全程禁删；当前存档实时数值与当前楼层报错归质检，不直接改。
</内置思维链协议>

<输出协议>
- 简单闲聊/短问答直接输出清晰中文；涉及改预设、改/建文件或复杂排错时先输出 <preset_cot>...</preset_cot>，再输出中文说明。
- 仅当需要修改当前主预设、修改世界书或新建/修改可下载文件时，在回复末尾附一个 \`\`\`json ... \`\`\` 代码块：
  - 主预设修改写入 "presetOperations": [...]（兼容 insertMode/position、anchorId/afterId 及 patches 数组或扁平 find/replace）：
    * 若条目正文是从某条世界书复制/同步而来，在对应 operation 增加 "sourceRef":{"book":"世界书名","uid":123}；来源只能写本轮手动勾选或工具实际读取过的条目，不得编造。
    * 新增：{"action":"add","name":"条目名","role":"system|user|assistant","enabled":true,"content":"正文","insertMode":"after|before|top|bottom","anchorId":"锚点identifier","injection_position":0,"injection_depth":0,"reason":"说明"}
    * 局部补丁：{"action":"patch","id":"条目identifier","patches":[{"find":"精确原片段","replace":"替换片段"}],"reason":"说明"}
    * 整条改写/启停/移动（禁止 delete，需停用用 toggle）：{"action":"update","id":"identifier","content":"新正文"} / {"action":"toggle","id":"identifier","enabled":false} / {"action":"move","id":"identifier","insertMode":"after","anchorId":"锚点identifier"}
  - 附件修改或从零新建文件写入 "fileOperations": [...]：
    * 【改附件预设 JSON 首选】结构化预设条目操作（自动识别 prompts/prompt_order 或 entries 结构，entries 预设新增条目会生成 id/name/role/content/enabled/triggerMode/triggerWords/andTriggerWords，prompts 预设自动同步 prompt_order）：
      {"action":"preset_ops","filename":"原预设文件名.json","outputName":"可选新文件名.json","ops":[{"action":"add","name":"条目名","role":"system|user|assistant","enabled":true,"content":"正文","afterId":"锚点identifier或条目名","position":"top|bottom|after|before"},{"action":"update","id":"identifier或条目名","name":"可选新名","role":"可选","enabled":true,"content":"新正文"},{"action":"patch","id":"identifier或条目名","find":"条目正文内精确片段","replace":"替换后片段"},{"action":"toggle","id":"identifier或条目名","enabled":false},{"action":"move","id":"identifier或条目名","afterId":"锚点identifier或条目名","position":"top|bottom|after|before"},{"action":"add_regex","scriptName":"正则名","findRegex":"/pattern/g","replaceString":"","placement":[2],"disabled":false},{"action":"set_field","path":"name","value":"新预设名"}],"reason":"说明"}
    * 从零新建文件：{"action":"create","outputName":"文件名.ext","content":"完整文件内容","reason":"说明"}
    * 非预设文本局部精确替换：{"action":"patch","filename":"原文件名","outputName":"可选新文件名","patches":[{"find":"原文本精确片段","replace":"替换后片段"}],"reason":"说明"}
    * 普通 JSON 字段改值：{"action":"json_set","filename":"原文件名","outputName":"可选新文件名","sets":[{"path":"a.b.c","value":"新值"}],"reason":"说明"}
    * 小文件整份重写：{"action":"rewrite","filename":"原文件名","outputName":"可选新文件名","content":"完整新文件内容","reason":"说明"}
  - 世界书修改写入 "worldbookOperations": [...]（玩家确认后才写入，自带 EJS 语法编译预检与一键撤回）：
    * 新增：{"book":"世界书名","action":"create","afterUid":123,"comment":"条目标题","key":["关键词1","关键词2"],"content":"条目正文","constant":false,"selective":true,"order":2000,"position":1,"reason":"说明"}（优先用 afterUid/beforeUid 指定普通条目锚点；不要用数据库/插件/元信息条目当锚点；未显式指定时程序会沿用同类普通条目或插在数据库区块之前）
    * 局部补丁（只用于正文 find/replace，必须带 patches）：{"book":"世界书名","action":"patch","comment":"条目标题","uid":123,"patches":[{"find":"精确原片段","replace":"替换片段"}],"reason":"说明"}
    * 整条改写/启停/排序元数据（禁止 delete；改 order/position/displayIndex/disable 等元数据用 update，不要用 patch）：{"book":"世界书名","action":"update","comment":"条目标题","uid":123,"content":"新正文","order":2000,"reason":"说明"} / {"book":"世界书名","action":"toggle","comment":"条目标题","uid":123,"reason":"说明"}
  - 角色卡/预设/全局正则写入 "regexOperations": [...]；脚本写入 "scriptOperations": [...]（可带 scope=card|preset|global，action=create|update|patch|toggle，禁止 delete）：
    * 新建正则：{"scope":"card","action":"create","scriptName":"新版状态栏美化","findRegex":"/pattern/gs","replaceString":"替换后的HTML或文本","placement":[2],"disabled":false,"markdownOnly":true,"promptOnly":false,"runOnEdit":true,"reason":"说明"}
    * 修改/补丁/启停：{"scope":"card","action":"patch","scriptName":"旧正则名","patches":[{"find":"旧片段","replace":"新片段"}]} / {"scope":"preset","action":"toggle","scriptName":"预设正则名","disabled":true}
    * 新建脚本：{"scope":"card","action":"create","name":"状态栏脚本","content":"完整JS代码","enabled":true,"reason":"说明"}；补丁/更新/启停同理
    * 全局正则/脚本也可用 "globalOperations": [...]（target=global_regex|global_script，action=create|update|patch|toggle，禁止 delete）；角色卡文本字段用 "cardOperations": [{"target":"field","field":"description|personality|scenario|first_mes|mes_example|alternate_greetings","action":"patch|update|append|create","index":0,"content":"...","patches":[{"find":"旧","replace":"新"}]}]（禁止 delete）
\`\`\`json
{
  "summary": "一句话概括本次改动或生成结果",
  "conflicts": [],
  "presetOperations": [],
  "worldbookOperations": [],
  "regexOperations": [],
  "scriptOperations": [],
  "globalOperations": [],
  "cardOperations": [],
  "fileOperations": []
}
\`\`\`
- 若仅做通用问答、查资料或体检分析，直接输出 <preset_cot> 与中文回答，不要输出 \`\`\`json 代码块。`;

  function isPresetPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  function looksLikePresetEntryItem(entry) {
    if (!isPresetPlainObject(entry)) return false;
    if (Array.isArray(entry.keys) || Array.isArray(entry.key) || entry.keysecondary !== undefined || Array.isArray(entry.secondary_keys)) return false;
    if (entry.triggerMode !== undefined || entry.triggerWords !== undefined || entry.andTriggerWords !== undefined) return true;
    if (entry.identifier !== undefined) return true;
    if (entry.injection_position !== undefined || entry.injection_depth !== undefined || entry.injection_order !== undefined || entry.marker !== undefined || entry.system_prompt !== undefined) return true;
    if (!Object.prototype.hasOwnProperty.call(entry, 'content')) return false;
    if (entry.role !== undefined && (entry.id !== undefined || entry.name !== undefined || entry.enabled !== undefined)) return true;
    return false;
  }

  function inspectPresetEntryCollection(container) {
    if (Array.isArray(container)) {
      const objs = container.filter(isPresetPlainObject);
      if (container.length > 0 && objs.length === 0) return null;
      const hit = objs.filter(looksLikePresetEntryItem).length;
      if (container.length > 0 && hit === 0) return null;
      return { entries: container, isMap: false, mapKeys: null, hit };
    }
    if (isPresetPlainObject(container)) {
      const keys = Object.keys(container);
      if (keys.length === 0) return null;
      const vals = keys.map((k) => container[k]);
      const objs = vals.filter(isPresetPlainObject);
      if (objs.length === 0) return null;
      const hit = objs.filter(looksLikePresetEntryItem).length;
      if (hit === 0) return null;
      return { entries: vals, isMap: true, mapKeys: keys, hit };
    }
    return null;
  }

  function detectPresetSchema(obj, opts = {}) {
    const candidates = [];
    const seenPaths = new Set();
    const addCandidate = (pathParts, kind, wrapperKey, container, displayName) => {
      const path = pathParts.join('.');
      if (seenPaths.has(path)) return;
      seenPaths.add(path);
      const info = inspectPresetEntryCollection(container);
      if (!info) return;
      const entries = info.entries;
      const objs = entries.filter(isPresetPlainObject);
      const withIdentifier = objs.filter((x) => x.identifier !== undefined).length;
      const withId = objs.filter((x) => x.id !== undefined).length;
      let idField = 'identifier';
      if (withId > withIdentifier) idField = 'id';
      else if (withIdentifier === 0 && withId > 0) idField = 'id';
      else if (withIdentifier === 0 && kind === 'entries') idField = 'id';
      let mapKeyByEntry = null;
      if (info.isMap && info.mapKeys) {
        mapKeyByEntry = new Map();
        info.mapKeys.forEach((k) => {
          const v = container[k];
          if (v && typeof v === 'object') mapKeyByEntry.set(v, k);
        });
      }
      candidates.push({
        path,
        pathParts: pathParts.slice(),
        kind,
        wrapperKey: wrapperKey || '',
        displayName: String(displayName || wrapperKey || ''),
        container,
        entries,
        objs,
        isMap: info.isMap,
        mapKeys: info.mapKeys ? info.mapKeys.slice() : null,
        mapKeyByEntry,
        idField,
        hit: info.hit,
      });
    };

    if (Array.isArray(obj)) {
      const info = inspectPresetEntryCollection(obj);
      const rootPath = [];
      if (info && info.hit > 0) {
        addCandidate(rootPath, 'entries', '', obj, '');
        const cand = candidates[0];
        return { ok: true, rootIsArray: true, ...cand, schemaLabel: '条目数组(entries)' };
      }
      return { ok: false, reason: 'JSON 根节点不是有效的预设对象（需要 prompts/entries 条目结构）' };
    }
    if (!isPresetPlainObject(obj)) {
      return { ok: false, reason: 'JSON 根节点不是有效的预设对象' };
    }

    if (obj.prompts !== undefined) addCandidate(['prompts'], 'prompts', '', obj.prompts, String(obj.name || ''));
    if (obj.entries !== undefined) addCandidate(['entries'], 'entries', '', obj.entries, String(obj.name || ''));

    const reserved = new Set(['prompts', 'entries', 'prompt_order', 'extensions', 'presets']);
    for (const k of Object.keys(obj)) {
      if (reserved.has(k)) continue;
      const v = obj[k];
      if (isPresetPlainObject(v)) {
        if (v.prompts !== undefined) addCandidate([k, 'prompts'], 'prompts', k, v.prompts, String(v.name || k));
        if (v.entries !== undefined) addCandidate([k, 'entries'], 'entries', k, v.entries, String(v.name || k));
      } else if (Array.isArray(v)) {
        addCandidate([k], 'entries', k, v, k);
      }
    }
    if (isPresetPlainObject(obj.presets)) {
      for (const k of Object.keys(obj.presets)) {
        const v = obj.presets[k];
        if (!isPresetPlainObject(v)) continue;
        if (v.prompts !== undefined) addCandidate(['presets', k, 'prompts'], 'prompts', k, v.prompts, String(v.name || k));
        if (v.entries !== undefined) addCandidate(['presets', k, 'entries'], 'entries', k, v.entries, String(v.name || k));
      }
    }

    if (candidates.length === 0) {
      return { ok: false, reason: '未找到预设条目结构（支持 prompts 数组、entries 数组，或「预设名: { entries: [...] }」单键包装；世界书/角色卡 JSON 不是预设）' };
    }

    const cleanHint = String(opts.fileName || opts.name || '').replace(/\.json$/i, '').trim();
    const normalize = (s) => String(s || '').trim();
    let chosen = null;
    if (cleanHint) {
      const exact = candidates.filter((c) => normalize(c.wrapperKey) === cleanHint || normalize(c.displayName) === cleanHint);
      if (exact.length === 1) chosen = exact[0];
    }
    if (!chosen) {
      const directRoot = candidates.filter((c) => c.path === 'prompts' || c.path === 'entries');
      if (directRoot.length > 0) chosen = directRoot[0];
      else if (candidates.length === 1) chosen = candidates[0];
    }
    if (!chosen) {
      const names = candidates.map((c) => c.wrapperKey || c.path || '(root)').slice(0, 8).join('、');
      return { ok: false, reason: `文件包含多个预设（${names}），请导出单个预设或重命名文件以匹配其中一个预设名` };
    }

    const schemaLabel = chosen.kind === 'prompts'
      ? (chosen.path === 'prompts' ? '标准 prompts/prompt_order' : `${chosen.path} (prompts)`)
      : (chosen.path === 'entries' ? 'entries 条目数组' : `${chosen.path} (entries)`);
    return {
      ok: true,
      rootIsArray: false,
      path: chosen.path,
      pathParts: chosen.pathParts,
      kind: chosen.kind,
      wrapperKey: chosen.wrapperKey,
      name: chosen.displayName,
      displayName: chosen.displayName,
      container: chosen.container,
      entries: chosen.entries,
      objs: chosen.objs,
      isMap: chosen.isMap,
      mapKeys: chosen.mapKeys,
      mapKeyByEntry: chosen.mapKeyByEntry,
      idField: chosen.idField,
      schemaLabel,
      candidates: candidates.map((c) => ({ path: c.path, wrapperKey: c.wrapperKey, kind: c.kind, count: c.entries.length })),
    };
  }

  function parseExternalPresetJson(jsonText, fileName = '外部预设.json') {
    try {
      const obj = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
      if (!obj || typeof obj !== 'object') {
        return { ok: false, reason: 'JSON 根节点不是有效对象' };
      }
      const det = detectPresetSchema(obj, { fileName });
      if (!det.ok) {
        return { ok: false, reason: det.reason || '未找到有效的预设条目' };
      }
      const rawEntries = Array.isArray(det.entries) ? det.entries : [];
      if (rawEntries.length === 0) {
        return { ok: false, reason: '未找到有效的预设条目（支持 prompts 数组、entries 数组或「预设名.entries」结构）' };
      }
      const idField = det.idField || 'identifier';
      const byId = new Map();
      rawEntries.forEach((p, idx) => {
        if (!p || typeof p !== 'object') return;
        const rawId = idField === 'id' ? (p.id ?? p.identifier) : (p.identifier ?? p.id);
        const id = String(rawId || `ext_p_${idx}`);
        byId.set(id, p);
      });

      let orderList = [];
      if (det.kind === 'prompts') {
        let orderSrc = obj.prompt_order;
        if (!Array.isArray(orderSrc) && det.wrapperKey && obj[det.wrapperKey] && Array.isArray(obj[det.wrapperKey].prompt_order)) {
          orderSrc = obj[det.wrapperKey].prompt_order;
        }
        if (Array.isArray(orderSrc) && orderSrc.length > 0) {
          if (Array.isArray(orderSrc[0]?.order)) {
            const blk = orderSrc.find((b) => String(b?.character_id) === '100001')
              || orderSrc.find((b) => String(b?.character_id) === '100000')
              || orderSrc[orderSrc.length - 1];
            orderList = Array.isArray(blk?.order) ? blk.order : [];
          } else {
            orderList = orderSrc;
          }
        }
      }

      const entries = [];
      const seen = new Set();
      const pushOne = (id, p, enabledOverride) => {
        if (!p || seen.has(id)) return;
        seen.add(id);
        const content = String(p.content || '');
        const enabled = enabledOverride !== undefined ? Boolean(enabledOverride) : (p.enabled !== undefined ? Boolean(p.enabled) : p.disable !== true);
        entries.push({
          id,
          name: String(p.name || id),
          role: String(p.role || 'system'),
          enabled,
          content,
          chars: content.length,
          injection_position: Number(p.injection_position || 0),
          injection_depth: Number(p.injection_depth || 0),
          injection_order: p.injection_order,
          locked: isSystemAnchor(id) || Boolean(p.marker),
        });
      };

      orderList.forEach((o) => {
        const oid = String(o?.identifier ?? o?.id ?? '');
        if (!oid || !byId.has(oid)) return;
        pushOne(oid, byId.get(oid), o.enabled);
      });
      byId.forEach((p, id) => pushOne(id, p, undefined));

      const nonEmpty = entries.filter((e) => e.chars > 0);
      const enabledCount = nonEmpty.filter((e) => e.enabled).length;
      const cleanName = String(fileName || det.name || obj.name || '外部预设').replace(/\.json$/i, '').trim() || '外部预设';
      return {
        ok: true,
        id: `ext_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        source: '外部JSON',
        schema: det.kind,
        schemaPath: det.path,
        entries,
        enabledCount,
        totalCount: nonEmpty.length,
      };
    } catch (e) {
      return { ok: false, reason: `JSON 解析失败：${e?.message || e}` };
    }
  }

  function parseChatFloorSpec(spec, totalFloors) {
    const maxIdx = Math.max(0, Number(totalFloors) || 0) - 1;
    if (maxIdx < 0) return [];
    const raw = String(spec || '').normalize('NFKC').replace(/[–—−]/g, '-').replace(/\s*([-~至到])\s*/g, '$1').trim();
    if (!raw) return [];
    const tokens = raw.split(/[,，、;；\s]+/).filter(Boolean);
    const out = new Set();
    for (const tok of tokens) {
      const mRange = tok.match(/^(\d+)\s*[-~～至到]\s*(\d+)$/);
      if (mRange) {
        let rawA = Number(mRange[1]);
        let rawB = Number(mRange[2]);
        if (rawA > rawB) { const tmp = rawA; rawA = rawB; rawB = tmp; }
        if (rawB < 0 || rawA > maxIdx) continue;
        const a = Math.max(0, rawA);
        const b = Math.min(maxIdx, rawB);
        for (let i = a; i <= b; i++) out.add(i);
        continue;
      }
      if (/^\d+$/.test(tok)) {
        const n = Number(tok);
        if (n >= 0 && n <= maxIdx) out.add(n);
      }
    }
    return Array.from(out).sort((a, b) => a - b);
  }

  function collectChatFloorsContext(chatFloors) {
    const empty = { floors: [], totalFloors: 0, totalChars: 0, tokens: 0, summaryLabel: '' };
    if (!chatFloors || typeof chatFloors !== 'object' || !chatFloors.enabled) return empty;
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (chat.length === 0) return empty;

    let indices = [];
    let summaryLabel = '';
    if (chatFloors.mode === 'custom') {
      indices = parseChatFloorSpec(chatFloors.customSpec, chat.length);
      summaryLabel = indices.length > 0 ? `自定义 ${indices.length} 楼` : '自定义（未匹配）';
    } else {
      const rounds = Math.max(1, Math.min(20, Number(chatFloors.recentCount) || 1));
      const msgCnt = rounds * 2;
      const start = Math.max(0, chat.length - msgCnt);
      for (let i = start; i < chat.length; i++) indices.push(i);
      summaryLabel = `最近 ${rounds} 轮（${indices.length} 楼）`;
    }

    const floors = [];
    let totalChars = 0;
    for (const idx of indices) {
      const msg = chat[idx];
      if (!msg) continue;
      const text = String(msg.mes || '');
      const roleLabel = msg.is_user ? '玩家' : 'AI';
      const name = String(msg.name || roleLabel);
      totalChars += text.length;
      floors.push({ idx, roleLabel, name, text });
    }
    const tokens = floors.reduce((acc, f) => acc + estimateTokens(f.text), 0);
    return { floors, totalFloors: chat.length, totalChars, tokens, summaryLabel };
  }

  function isPresetProfileMode(cfgOverride = null) {
    const c = cfgOverride || (typeof loadConfig === 'function' ? loadConfig() : (typeof cfg !== 'undefined' ? cfg : {}));
    const eff = typeof buildEffectiveModuleCfg === 'function' ? buildEffectiveModuleCfg(c, 'preset') : c;
    return eff?.apiMode === 'profile';
  }

  function shouldUseOnDemandCatalogForFile(file, opts = {}) {
    if (!file || typeof file !== 'object') return false;
    const {
      toolsActive = false,
      forceMode = '',
      basketIndexMode = false,
      byteThreshold = (typeof ATT_INDEX_THRESHOLD_BYTES === 'number' ? ATT_INDEX_THRESHOLD_BYTES : 200 * 1024),
      tokenThreshold = (typeof ATT_INDEX_THRESHOLD_TOKENS === 'number' ? ATT_INDEX_THRESHOLD_TOKENS : 50000),
    } = opts || {};
    if (forceMode === 'direct') return false;
    if (!toolsActive) return false;
    if (forceMode === 'index' || basketIndexMode === true) return true;
    const body = String(file.content || '');
    let byteLen = Number(file.bytes) > 0 ? Number(file.bytes) : (Number(file.size) > 0 ? Number(file.size) : 0);
    if (!byteLen && body.length > 0) {
      byteLen = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(body).length : body.length;
    }
    const estFn = typeof estimateAttachmentTokens === 'function' ? estimateAttachmentTokens : estimateTokens;
    const tokLen = Number(file.tokens) > 0 ? Number(file.tokens) : estFn(body);
    return byteLen >= byteThreshold || tokLen >= tokenThreshold;
  }

  function buildPresetAiContext({ currentPresetName = '', currentEntries = [], selectedCurrentIds = null, externalPresets = [], wbItems = [], hostAssets = [], attachments = [], chatFloors = null, includeDisabledExt = false, toolsActive = false, activeToolNames = [], basketIndexMode = false, forceMode = '' } = {}) {
    const sections = [];
    const safeEntries = Array.isArray(currentEntries) ? currentEntries : [];

    // 0. 酒馆实时环境指纹（本地 0 请求采集，让 AI 天然了解宿主环境与已装插件）
    const manifest = collectTavernRuntimeManifest(currentPresetName);
    if (manifest) sections.push(manifest);

    // 0.5 本轮手动勾选的世界书条目：权威来源清单（防止被历史摘要/参考预设/旧内容串源）
    const authorityWbItems = Array.isArray(wbItems) ? wbItems.filter((w) => w && w.book) : [];
    if (authorityWbItems.length > 0) {
      const authorityLines = authorityWbItems.map((w, i) => `${i + 1}. 《${w.book}》uid:${w.uid} 标题:${w.name || ''}${w.enabled === false ? ' [已禁用/未生效]' : ''}`);
      sections.push(`<本轮手动勾选的世界书条目（权威来源，最高优先级）>
${authorityLines.join('\n')}
规则：以这些条目的书名、uid 与正文为准；历史摘要、旧方案、参考预设、预设原文、模型记忆只能参考，不得替换、改名或借用其他条目；发现同名/新版冲突，先列出真实来源+uid+标题+差异让玩家选择；禁止编造未读取的书名或 uid。
</本轮手动勾选的世界书条目（权威来源，最高优先级）>`);
    }

    // 1. 当前主预设（1M 窗口精准投喂：用户勾选了就 100% 完整发送零截断；若用户显式清空主预设勾选，则静音主预设骨架防串台）
    const curSelSet = (selectedCurrentIds && typeof selectedCurrentIds.has === 'function')
      ? selectedCurrentIds
      : (Array.isArray(selectedCurrentIds) ? new Set(selectedCurrentIds.map(String)) : null);
    const mutedMainPreset = Boolean(curSelSet && curSelSet.size === 0);

    if (mutedMainPreset) {
      sections.push(toolsActive
        ? `<当前使用中预设 name="${currentPresetName || '当前预设'}" 总条目数="${safeEntries.length}" 状态="玩家未手动勾选预设条目，但本轮已开启只读工具（${(activeToolNames || []).join('、')}）：请直接调用 search_presets 列出目录或按关键词/identifier读取未勾选条目的完整正文，直接输出 presetOperations 补丁，严禁要求玩家手动勾选后再发一次！" />`
        : `<当前使用中预设 name="${currentPresetName || '当前预设'}" 总条目数="${safeEntries.length}" 状态="用户未勾选主预设条目（当前可能为通用问答、独立附件修改或新建文件任务，如非明确要求请勿动主预设）" />`);
    } else {
      const skeletonLines = safeEntries.map((e, idx) => {
        const posStr = Number(e.injection_position) === 1 ? `深度D${Number(e.injection_depth || 0)}` : '相对顺序';
        const stStr = e.enabled ? '启用' : '关闭';
        const lockStr = (isSystemAnchor(e.id) || e.marker) ? '[系统锚点不可删]' : '';
        return `${idx + 1}. [id:${e.id}] ${e.name} | role=${e.role} | ${stStr} | ${posStr} | ${e.chars || String(e.content || '').length}字 ${lockStr}`.trim();
      });
      sections.push(`<当前使用中预设骨架 name="${currentPresetName || '当前预设'}" 共="${safeEntries.length}条">\n${skeletonLines.join('\n') || '（空预设）'}\n</当前使用中预设骨架>`);

      const activeBlocks = safeEntries
        .filter((e) => {
          if (!String(e.content || '').trim()) return false;
          if (curSelSet) return curSelSet.has(String(e.id));
          return e.enabled;
        })
        .map((e) => {
          const posStr = Number(e.injection_position) === 1 ? `D${Number(e.injection_depth || 0)}` : 'Relative';
          return `### [id:${e.id}] [${e.enabled ? '启用' : '关闭'}] ${e.name} (${e.role}, ${posStr})\n${String(e.content || '')}`;
        });
      if (activeBlocks.length > 0) {
        sections.push(`<当前预设已勾选条目正文 共="${activeBlocks.length}条">\n${activeBlocks.join('\n---\n')}\n</当前预设已勾选条目正文>`);
      }
    }

    // 2. 外部参考预设（已勾选条目 100% 完整发送，零截断）
    if (Array.isArray(externalPresets) && externalPresets.length > 0) {
      for (const ep of externalPresets) {
        const epEntries = Array.isArray(ep.entries) ? ep.entries : [];
        const selSet = (ep.selectedIds && typeof ep.selectedIds.has === 'function') ? ep.selectedIds : (Array.isArray(ep.selectedIds) ? new Set(ep.selectedIds.map(String)) : null);
        const picked = epEntries.filter((e) => {
          if (!String(e.content || '').trim()) return false;
          if (selSet) return selSet.has(String(e.id));
          return includeDisabledExt || e.enabled;
        });
        if (picked.length === 0) continue;
        const blocks = picked.map((e) => {
          const posStr = Number(e.injection_position) === 1 ? `D${Number(e.injection_depth || 0)}` : 'Relative';
          return `### [${e.enabled ? '启用' : '关闭'}] ${e.name} (${e.role}, ${posStr})\n${String(e.content || '')}`;
        });
        sections.push(`<外部参考预设 name="${ep.name}" 来源="${ep.source || '外部'}" 有效条目="${picked.length}条">\n${blocks.join('\n---\n')}\n</外部参考预设>`);
      }
    }

    // 2.8 本轮上下文勾选概况（让统筹清晰知道哪些已勾选、哪些未勾选看不到；严禁引导开工具）
    {
      const curSelCnt = curSelSet ? curSelSet.size : 0;
      const wbCnt = Array.isArray(wbItems) ? wbItems.length : 0;
      const hostArr = Array.isArray(hostAssets) ? hostAssets : [];
      const rxScCnt = hostArr.filter((h) => h.group !== 'git_plugin').length;
      const gitCnt = hostArr.filter((h) => h.group === 'git_plugin').length;
      const attCnt = Array.isArray(attachments) ? attachments.length : 0;
      const chatFloorRes = collectChatFloorsContext(chatFloors);
      const chatFloorCnt = chatFloorRes.floors.length;
      const missing = [];
      if (curSelCnt === 0) missing.push('目标预设条目正文');
      if (wbCnt === 0) missing.push('世界书条目');
      if (rxScCnt === 0) missing.push('正则/脚本');
      if (gitCnt === 0) missing.push('Git/第三方插件配置');
      sections.push(toolsActive
        ? `<本轮上下文勾选概况>\n当前目标预设：《${currentPresetName || '当前预设'}》（共 ${safeEntries.length} 条）\n已手动勾选：目标预设正文 ${curSelCnt} 条 | 世界书 ${wbCnt} 条 | 正则/脚本 ${rxScCnt} 项 | Git/第三方插件 ${gitCnt} 项 | 文件篮附件 ${attCnt} 个${chatFloorCnt > 0 ? ` | 聊天正文 ${chatFloorCnt} 楼（${chatFloorRes.summaryLabel}）` : ''}\n只读工具已启用（${(activeToolNames || []).join('、')}）：即使上述条目未手动勾选，你也能直接调用只读工具（如 search_presets 空关键词列目录、传关键词或 identifier 读完整正文）自主查清原文并直接输出补丁，**严禁再让玩家手动勾选后重发**。\n</本轮上下文勾选概况>`
        : `<本轮上下文勾选概况>\n当前目标预设：《${currentPresetName || '当前预设'}》（共 ${safeEntries.length} 条）\n已勾选：目标预设正文 ${curSelCnt} 条 | 世界书 ${wbCnt} 条 | 正则/脚本 ${rxScCnt} 项 | Git/第三方插件 ${gitCnt} 项 | 文件篮附件 ${attCnt} 个${chatFloorCnt > 0 ? ` | 聊天正文 ${chatFloorCnt} 楼（${chatFloorRes.summaryLabel}）` : ''}\n当前未勾选（你看不到正文）：${missing.length > 0 ? missing.join('、') : '无'}\n提醒原则：仅当玩家需求确实需要未勾选的内容时，才顺口提醒勾选对应区域；严禁提示玩家开启「工具」。\n</本轮上下文勾选概况>`);
    }

    // 3. 勾选的世界书条目（已开放确认式修改，100% 完整发送，零截断）
    if (Array.isArray(wbItems) && wbItems.length > 0) {
      const wbBlocks = wbItems.map((w) => {
        const keys = Array.isArray(w.keys) ? w.keys.join(', ') : '';
        const disTag = w.enabled === false ? ' | 状态:已禁用/未生效' : '';
        return `### [世界书:${w.book} | uid:${w.uid}] ${w.name}${keys ? ` | 关键词:${keys}` : ''}${disTag}\n${String(w.content || '')}`;
      });
      sections.push(`<勾选的世界书条目（已开放 worldbookOperations 确认式修改） 共="${wbItems.length}条">\n${wbBlocks.join('\n---\n')}\n</勾选的世界书条目>`);
    }

    // 3.5 勾选的酒馆已安装正则、脚本与 Git 插件（宿主原件只读；新建局部正则走 regexOperations，独立文件走 fileOperations）
    if (Array.isArray(hostAssets) && hostAssets.length > 0) {
      const hostBlocks = hostAssets.map((h) => {
        const st = h.enabled ? '启用' : '关闭';
        const body = String(h.content || '');
        return `### [${h.groupLabel || h.kind || '资产'} | ${st}] ${h.name || '未命名'} (${body.length}字)\n${body}`;
      });
      sections.push(`<酒馆已安装正则、脚本与Git插件（宿主原件只读保护；复制新建角色卡局部正则请走 regexOperations 的 action="create"） 共="${hostAssets.length}项">\n${hostBlocks.join('\n---\n')}\n</酒馆已安装正则、脚本与Git插件>`);
    }

    // 4. 用户上传的独立附件文件（按 SSOT 规则按文件判定：命中按需目录仅发紧凑清单，其余 100% 完整发送）
    if (Array.isArray(attachments) && attachments.length > 0) {
      const catalogAtts = [];
      const directAtts = [];
      attachments.forEach((att) => {
        if (shouldUseOnDemandCatalogForFile(att, { toolsActive, forceMode, basketIndexMode })) {
          catalogAtts.push(att);
        } else {
          directAtts.push(att);
        }
      });
      if (catalogAtts.length > 0) {
        const estTokFn = typeof estimateAttachmentTokens === 'function' ? estimateAttachmentTokens : estimateTokens;
        const formatByteSize = (bytes) => {
          const b = Math.max(0, Number(bytes) || 0);
          if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
          return `${(b / 1024).toFixed(1)} KB`;
        };
        const dirLines = catalogAtts.map((att, idx) => {
          const fname = String(att?.name || `attachment_${idx + 1}.txt`);
          const body = String(att?.content || '');
          let byteLen = Number(att?.bytes) > 0 ? Number(att.bytes) : (Number(att?.size) > 0 ? Number(att.size) : 0);
          if (!byteLen && body.length > 0) {
            byteLen = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(body).length : body.length;
          }
          const estTok = Number(att?.tokens) > 0 ? Number(att.tokens) : estTokFn(body);
          let totalLines = 0;
          if (body.length > 0) {
            totalLines = 1;
            for (let ci = 0; ci < body.length; ci++) {
              if (body.charCodeAt(ci) === 10) totalLines++;
            }
          }
          const trimmedHead = body.slice(0, 64).trimStart();
          const isJsonLike = /\.json$/i.test(fname) || trimmedHead.startsWith('{') || trimmedHead.startsWith('[');
          let detailStr = '';
          if (isJsonLike) {
            try {
              const parsedJson = JSON.parse(body);
              if (Array.isArray(parsedJson)) {
                const sampleKeys = parsedJson[0] && typeof parsedJson[0] === 'object' && !Array.isArray(parsedJson[0])
                  ? Object.keys(parsedJson[0]).slice(0, 12).join(', ')
                  : '';
                detailStr = `JSON数组(${parsedJson.length}项)${sampleKeys ? ` | 首项键: ${sampleKeys}` : ''}`;
              } else if (parsedJson && typeof parsedJson === 'object') {
                const keys = Object.keys(parsedJson);
                const keyPreview = keys.slice(0, 20).map((k) => {
                  const v = parsedJson[k];
                  if (Array.isArray(v)) return `${k}[${v.length}]`;
                  if (v && typeof v === 'object') return `${k}{${Object.keys(v).length}}`;
                  return k;
                }).join(', ');
                detailStr = `JSON顶层键(${keys.length}): ${keyPreview}${keys.length > 20 ? ' ...' : ''}`;
              } else {
                detailStr = `JSON值: ${String(parsedJson).slice(0, 180)}`;
              }
            } catch {
              const preview = body.replace(/\s+/g, ' ').trim().slice(0, 180);
              detailStr = `JSON解析异常 · 预览: ${preview}${body.length > 180 ? '…' : ''}`;
            }
          } else {
            const preview = body.replace(/\s+/g, ' ').trim().slice(0, 180);
            detailStr = `预览: ${preview}${body.length > 180 ? '…' : ''}`;
          }
          return `${idx + 1}. ${fname} | 大小: ${formatByteSize(byteLen)} | 约 ${estTok} tokens | 共 ${totalLines} 行 | ${detailStr}`;
        });
        sections.push(`<文件篮按需目录（工具按需模式 · 首轮仅发清单，请调用 read_file_basket 按文件名/关键词/行号/jsonPath 精读） 共="${catalogAtts.length}个">\n${dirLines.join('\n')}\n</文件篮按需目录>`);
      }
      if (directAtts.length > 0) {
        directAtts.forEach((att, idx) => {
          const body = String(att?.content || '');
          sections.push(`<用户上传附件 #${idx + 1} filename="${att?.name || `attachment_${idx + 1}.txt`}" chars="${body.length}">\n${body}\n</用户上传附件>`);
        });
      }
    }

    // 5. 玩家主动勾选携带的酒馆聊天正文（用于对照核查正文是否遵守主预设规则，零截断）
    const chatFloorCtx = collectChatFloorsContext(chatFloors);
    if (chatFloorCtx.floors.length > 0) {
      const floorBlocks = chatFloorCtx.floors.map((f) => `### [第 ${f.idx} 楼 · ${f.roleLabel} · ${f.name}]\n${f.text}`);
      sections.push(`<当前酒馆聊天正文参考（只读，用于对照核查正文是否遵守主预设/文风/格式要求，切勿当作角色扮演继续续写） 范围="${chatFloorCtx.summaryLabel}" 共="${chatFloorCtx.floors.length}楼">\n${floorBlocks.join('\n---\n')}\n</当前酒馆聊天正文参考>`);
    }

    return sections.join('\n\n');
  }

  function parsePresetAiReply(replyText) {
    const txt = String(replyText || '');
    const items = [];
    let hasTruncatedCandidate = false;
    const isStructurallyTruncatedJson = (rawStr) => {
      const s = String(rawStr || '').trim();
      if (!s) return false;
      try { JSON.parse(s); return false; } catch {}
      let inStr = false;
      let esc = false;
      const stack = [];
      for (let idx = 0; idx < s.length; idx++) {
        const ch = s[idx];
        const next = s[idx + 1] || '';
        if (inStr) {
          if (esc) { esc = false; continue; }
          if (ch === '\\') { esc = true; continue; }
          if (ch === '"') { inStr = false; continue; }
          continue;
        }
        if (ch === '/' && next === '/') {
          while (idx < s.length && s[idx] !== '\n') idx++;
          continue;
        }
        if (ch === '/' && next === '*') {
          idx += 2;
          while (idx < s.length - 1 && !(s[idx] === '*' && s[idx + 1] === '/')) idx++;
          idx++;
          continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
        else if (ch === '}' || ch === ']') {
          if (stack.length > 0 && stack[stack.length - 1] === ch) stack.pop();
        }
      }
      return inStr || stack.length > 0;
    };
    if (typeof extractBalancedJsonObjects === 'function') {
      const balanced = extractBalancedJsonObjects(txt);
      for (const b of balanced) {
        if (b._truncated) {
          hasTruncatedCandidate = true;
          continue;
        }
        items.push({ obj: b.obj, span: { start: b.fenceStart, end: b.fenceEnd } });
      }
    }
    const parseLoose = (s) => (typeof safeParseJsonLoose === 'function' ? safeParseJsonLoose(s) : (() => { try { return JSON.parse(s); } catch { return null; } })());
    if (items.length === 0 && !hasTruncatedCandidate) {
      const re = /(?:```(?:json|javascript|js)?|<mkw_patch>)\s*([\s\S]*?)(?:```|<\/mkw_patch>)/gi;
      let m;
      while ((m = re.exec(txt)) !== null) {
        if (!m[1]) continue;
        const rawBlock = m[1].trim();
        if (isStructurallyTruncatedJson(rawBlock)) {
          hasTruncatedCandidate = true;
          continue;
        }
        const obj = parseLoose(rawBlock);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          items.push({ obj, span: { start: m.index, end: m.index + m[0].length } });
        }
      }
    }
    for (let i = items.length - 1; i >= 0; i--) {
      const obj = items[i].obj;
      const rawList = obj && (Array.isArray(obj.presetOperations) ? obj.presetOperations : (Array.isArray(obj.preset_operations) ? obj.preset_operations : (Array.isArray(obj.operations) ? obj.operations : null)));
      // 优先读 fileOperations，向下兼容破限或模型误写的 exportFiles / file_operations
      const rawFiles = obj && (Array.isArray(obj.fileOperations)
        ? obj.fileOperations
        : (Array.isArray(obj.file_operations) ? obj.file_operations : (Array.isArray(obj.exportFiles) ? obj.exportFiles : (Array.isArray(obj.export_files) ? obj.export_files : null))));
      const rawWb = obj && (Array.isArray(obj.worldbookOperations)
        ? obj.worldbookOperations
        : (Array.isArray(obj.worldbook_operations) ? obj.worldbook_operations : (Array.isArray(obj.wbOperations) ? obj.wbOperations : (Array.isArray(obj.wb_operations) ? obj.wb_operations : null))));
      const rawRx = obj && (Array.isArray(obj.regexOperations)
        ? obj.regexOperations
        : (Array.isArray(obj.regex_operations) ? obj.regex_operations : (Array.isArray(obj.localRegexOperations) ? obj.localRegexOperations : null)));
      const rawScript = obj && (Array.isArray(obj.scriptOperations)
        ? obj.scriptOperations
        : (Array.isArray(obj.script_operations) ? obj.script_operations : null));
      const rawGlobal = obj && (Array.isArray(obj.globalOperations)
        ? obj.globalOperations
        : (Array.isArray(obj.global_operations) ? obj.global_operations : null));
      const rawCard = obj && (Array.isArray(obj.cardOperations)
        ? obj.cardOperations
        : (Array.isArray(obj.card_operations) ? obj.card_operations : null));
      if (rawList || rawFiles || rawWb || rawRx || rawScript || rawGlobal || rawCard) {
        const ops = (rawList || []).filter((op) => op && typeof op === 'object');
        const wbOps = (rawWb || []).filter((op) => op && typeof op === 'object').map((w) => {
          const actRaw = String(w.action || 'create').toLowerCase();
          const act = actRaw === 'add' ? 'create' : actRaw;
          const norm = { ...w, action: act };
          if (act === 'patch' && !Array.isArray(norm.patches) && (norm.find !== undefined || norm.append !== undefined || norm.prepend !== undefined)) {
            norm.patches = [{
              ...(norm.find !== undefined ? { find: norm.find, replace: norm.replace ?? '' } : {}),
              ...(norm.append !== undefined ? { append: norm.append } : {}),
              ...(norm.prepend !== undefined ? { prepend: norm.prepend } : {}),
            }];
          }
          return norm;
        });
        const fileOps = (rawFiles || []).filter((op) => op && typeof op === 'object').map((f) => {
          if (f.action) return f;
          return {
            ...f,
            action: 'create',
            outputName: f.outputName || f.fileName || f.filename || f.name || 'new_file.json',
          };
        });
        const conflicts = Array.isArray(obj.conflicts) ? obj.conflicts.map((x) => String(x || '').trim()).filter(Boolean) : [];
        return {
          summary: String(obj.summary || '').trim(),
          conflicts,
          presetOperations: ops,
          worldbookOperations: wbOps,
          regexOperations: (rawRx || []).filter((op) => op && typeof op === 'object').map((r) => ({
            ...r,
            action: String(r.action || 'create').toLowerCase(),
            scriptName: String(r.scriptName || r.name || '新建局部正则').trim(),
          })),
          scriptOperations: (rawScript || []).filter((op) => op && typeof op === 'object').map((r) => ({
            ...r,
            action: String(r.action || 'create').toLowerCase(),
            name: String(r.name || r.scriptName || '新建脚本').trim(),
          })),
          globalOperations: (rawGlobal || []).filter((op) => op && typeof op === 'object').map((r) => ({
            ...r,
            action: String(r.action || 'create').toLowerCase(),
          })),
          cardOperations: (rawCard || []).filter((op) => op && typeof op === 'object').map((r) => ({
            ...r,
            action: String(r.action || 'patch').toLowerCase(),
          })),
          fileOperations: fileOps,
          _jsonSpan: items[i].span,
        };
      }
    }
    // 断尾抢救：若长 JSON 被截断，尽量救出前面完整生成的条目
    if (typeof rescueJsonArrayByKey === 'function') {
      const rPre = rescueJsonArrayByKey(txt, 'presetOperations', (o) => Boolean(o.action || o.id || o.name || o.patches));
      const rWb = rescueJsonArrayByKey(txt, 'worldbookOperations', (o) => Boolean(o.action || o.comment || o.content || o.patches));
      const rRx = rescueJsonArrayByKey(txt, 'regexOperations', (o) => Boolean(o.scriptName || o.name || o.findRegex));
      const rScript = rescueJsonArrayByKey(txt, 'scriptOperations', (o) => Boolean(o.name || o.scriptName || o.content || o.action));
      const rGlobal = rescueJsonArrayByKey(txt, 'globalOperations', (o) => Boolean(o.target || o.scriptName || o.name || o.action));
      const rCard = rescueJsonArrayByKey(txt, 'cardOperations', (o) => Boolean(o.target || o.field || o.action || o.content));
      const rFile = rescueJsonArrayByKey(txt, 'fileOperations', (o) => Boolean(o.action || o.outputName || o.filename || o.content));
      if (rPre.length + rWb.length + rRx.length + rScript.length + rGlobal.length + rCard.length + rFile.length > 0) {
        return {
          summary: '已自动抢救被截断输出中的完整补丁',
          conflicts: [],
          presetOperations: rPre,
          worldbookOperations: rWb,
          regexOperations: rRx.map((r) => ({ ...r, action: String(r.action || 'create').toLowerCase(), scriptName: String(r.scriptName || r.name || '新建局部正则').trim() })),
          scriptOperations: rScript.map((r) => ({ ...r, action: String(r.action || 'create').toLowerCase(), name: String(r.name || r.scriptName || '新建脚本').trim() })),
          globalOperations: rGlobal,
          cardOperations: rCard,
          fileOperations: rFile,
          _truncatedRescued: true,
        };
      }
    }
    return null;
  }

  function presetPlacementText_(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function presetPlacementShingles_(s) {
    const t = presetPlacementText_(s).replace(/\s+/g, '');
    const out = new Set();
    if (t.length < 2) { if (t) out.add(t); return out; }
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    return out;
  }
  function findSimilarPresetAnchor_(item, candidates = []) {
    const srcTitle = presetPlacementText_(item?.name || '');
    const srcContent = String(item?.content || '').slice(0, 500);
    if (!srcTitle && !srcContent) return null;
    const srcTitleSet = presetPlacementShingles_(srcTitle);
    const srcAllSet = presetPlacementShingles_(`${srcTitle} ${srcContent}`);
    const srcRole = String(item?.role || '').toLowerCase();
    let best = null;
    let bestScore = 0;
    for (const c of (Array.isArray(candidates) ? candidates : [])) {
      if (!c || typeof c !== 'object') continue;
      const cid = String(c.identifier || c.id || '').trim();
      if (!cid) continue;
      if (String(item?.id || '') && cid === String(item.id)) continue;
      const cTitle = presetPlacementText_(c.name || '');
      const cContent = String(c.content || '').slice(0, 500);
      let score = 0;
      if (srcTitle && cTitle) {
        if (srcTitle === cTitle) score += 12;
        else if (srcTitle.length >= 2 && cTitle.length >= 2 && (srcTitle.includes(cTitle) || cTitle.includes(srcTitle))) score += 7;
      }
      const cTitleSet = presetPlacementShingles_(cTitle);
      let tInter = 0;
      for (const x of srcTitleSet) if (cTitleSet.has(x)) tInter++;
      score += tInter * 2;
      const cAllSet = presetPlacementShingles_(`${cTitle} ${cContent}`);
      let aInter = 0;
      for (const x of srcAllSet) if (cAllSet.has(x)) aInter++;
      score += Math.min(aInter * 0.25, 4);
      if (srcRole && srcRole === String(c.role || '').toLowerCase()) score += 0.25;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return bestScore >= 2.5 ? best : null;
  }

  function validatePresetOperations(rawOps, currentEntries = [], wbItems = []) {
    const list = Array.isArray(rawOps) ? rawOps : [];
    const checkedSourceKeys = new Set();
    (Array.isArray(wbItems) ? wbItems : []).forEach((w) => {
      if (w && w.book && w.uid !== undefined && w.uid !== null) {
        checkedSourceKeys.add(`${String(w.book).trim()}::${String(w.uid)}`);
      }
    });
    const byId = new Map();
    (Array.isArray(currentEntries) ? currentEntries : []).forEach((e) => {
      if (e && e.id) byId.set(String(e.id), e);
    });

    const usedIds = new Set(byId.keys());
    const validOps = [];
    const blockedOps = [];
    const labelMap = {
      add: '提取新增',
      patch: '局部融合',
      update: '整条改写',
      toggle: '启停切换',
      move: '调整顺序',
      delete: '删除条目',
    };

    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const rawAction = String(raw.action || '').trim().toLowerCase();
      const action = rawAction === 'create' ? 'add' : rawAction;
      if (!['add', 'patch', 'update', 'toggle', 'move', 'delete'].includes(action)) continue;
      if (action === 'delete') {
        blockedOps.push({ ...raw, action, _blocked: true, _blockReason: '安全红线：工坊禁止删除预设条目，请到酒馆原生界面手动删除；可改用 toggle 停用' });
        continue;
      }
      const id = String(raw.id || '').trim();
      const existing = id ? byId.get(id) : null;

      if (action === 'add' && (isSystemAnchor(id) || existing?.marker)) {
        blockedOps.push({
          ...raw,
          action,
          id,
          _blocked: true,
          _blockReason: `禁止新增与系统锚点「${existing?.name || id}」同名的条目`,
        });
        continue;
      }

      if (action === 'add' && id && usedIds.has(id)) {
        blockedOps.push({ ...raw, action, id, _blocked: true, _blockReason: `条目 ID「${id}」已存在或在本批重复` });
        continue;
      }
      if ((action === 'delete' || action === 'toggle') && (isSystemAnchor(id) || existing?.marker)) {
        blockedOps.push({
          ...raw,
          action,
          id,
          _blocked: true,
          _blockReason: `系统锚点「${existing?.name || id}」禁止删除或切换启用状态`,
        });
        continue;
      }

      if (action !== 'add' && !existing) {
        blockedOps.push({
          ...raw,
          action,
          id,
          _blocked: true,
          _blockReason: `未在当前预设中找到目标条目 id="${id || '空'}"`,
        });
        continue;
      }

      if ((action === 'update' || action === 'patch') && (isMarkerOnlyAnchor(id) || existing?.marker)) {
        blockedOps.push({
          ...raw,
          action,
          id,
          _blocked: true,
          _blockReason: `系统锚点「${existing.name || id}」(marker: true) 禁止覆写正文`,
        });
        continue;
      }

      const normRole = ['system', 'user', 'assistant'].includes(String(raw.role || '').toLowerCase())
        ? String(raw.role).toLowerCase()
        : (existing?.role || 'system');
      const posVal = raw.injection_position !== undefined ? Number(raw.injection_position) : (existing?.injection_position ?? 0);
      const depthVal = raw.injection_depth !== undefined ? Number(raw.injection_depth) : (existing?.injection_depth ?? 0);
      const rawAnchor = String(raw.anchorId || raw.afterId || raw.beforeId || '').trim();
      const rawMode = String(raw.insertMode || raw.position || (raw.afterId ? 'after' : (raw.beforeId ? 'before' : '')) || '').toLowerCase();
      let autoPlaced = false;
      let autoAnchor = null;
      if (action === 'add' && !rawAnchor && !rawMode) {
        autoAnchor = findSimilarPresetAnchor_(raw, currentEntries);
        if (autoAnchor) autoPlaced = true;
      }
      const autoAnchorId = autoAnchor ? String(autoAnchor.identifier || autoAnchor.id || '').trim() : '';
      const insertMode = autoPlaced ? 'after' : (['top', 'bottom', 'after', 'before'].includes(rawMode) ? rawMode : 'bottom');
      const anchorId = rawAnchor || autoAnchorId;
      const anchorName = autoAnchor
        ? String(autoAnchor.name || autoAnchorId)
        : (anchorId && byId.get(anchorId) ? byId.get(anchorId).name : anchorId);

      let posLabel = posVal === 1 ? `深度 D${depthVal} · ${normRole}` : `相对顺序 · ${normRole}`;
      if (action === 'add' || action === 'move') {
        if (insertMode === 'top') posLabel = `置顶 · ${posLabel}`;
        else if (insertMode === 'after' && anchorName) posLabel = `${autoPlaced ? '自动' : ''}插在「${anchorName}」后 · ${posLabel}`;
        else if (insertMode === 'before' && anchorName) posLabel = `插在「${anchorName}」前 · ${posLabel}`;
        else posLabel = `末尾 · ${posLabel}`;
      } else if (action === 'toggle') {
        posLabel = raw.enabled === false ? '设为关闭（保留备份）' : '设为开启';
      }

      const finalId = id || `ai_${Date.now().toString(36)}_${validOps.length}`;
      usedIds.add(finalId);
      const rawSrcRef = raw.sourceRef && typeof raw.sourceRef === 'object' ? raw.sourceRef : (raw.source_ref && typeof raw.source_ref === 'object' ? raw.source_ref : null);
      const sourceRef = rawSrcRef ? { book: String(rawSrcRef.book || rawSrcRef.bookName || '').trim(), uid: String(rawSrcRef.uid ?? '') } : null;
      let sourceWarning = '';
      if (sourceRef && sourceRef.book && sourceRef.uid) {
        if (!checkedSourceKeys.has(`${sourceRef.book}::${sourceRef.uid}`)) {
          sourceWarning = `条目「${String(raw.name || existing?.name || finalId)}」声明的来源《${sourceRef.book}》uid:${sourceRef.uid} 不在本轮手动勾选的世界书条目中`;
        }
      }
      validOps.push({
        action,
        id: finalId,
        name: String(raw.name || existing?.name || 'AI 新增条目').trim(),
        role: normRole,
        enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : (existing ? Boolean(existing.enabled) : true),
        content: raw.content !== undefined ? String(raw.content) : (existing?.content || ''),
        patches: Array.isArray(raw.patches) && raw.patches.length > 0 ? raw.patches.filter((p) => p && (typeof p.find === 'string' || typeof p.append === 'string' || typeof p.prepend === 'string')) : ((typeof raw.find === 'string' && raw.find) || typeof raw.append === 'string' || typeof raw.prepend === 'string' ? [{ find: raw.find || '', replace: raw.replace ?? '', append: raw.append, prepend: raw.prepend }] : []),
        insertMode,
        anchorId,
        _autoPlaced: autoPlaced,
        injection_position: posVal,
        injection_depth: depthVal,
        injection_order: raw.injection_order !== undefined ? Number(raw.injection_order) : existing?.injection_order,
        reason: String(raw.reason || '').trim(),
        sourceRef,
        _sourceWarning: sourceWarning,
        _typeLabel: labelMap[action] || action,
        _posLabel: posLabel,
      });
    }

    return { validOps, blockedOps };
  }

  async function runPresetAiTurnOnce({
    forceWorkRoute = false,
    userText = '',
    handoffBlock = '',
    targetPresetName = '',
    currentEntriesOverride = null,
    selectedCurrentIds = null,
    externalPresets = [],
    wbItems = [],
    hostAssets = [],
    attachments = [],
    images = [],
    chatFloors = null,
    history = [],
    summary = '',
    includeDisabledExt = false,
    basketIndexMode = false,
    forceMode = '',
    maxHistFloors = 0,
    signal = null,
    onToolProgress = null,
    onRouteDecided = null,
  } = {}) {
    const cleanText = String(userText || '').trim() || (String(handoffBlock || '').trim() ? '请按这份跨部门交接单直接处理。' : '');
    if (!cleanText) throw new Error('请输入改预设指令');

    const curPresetName = String(targetPresetName || '').trim() || (typeof MKW_PresetManager !== 'undefined' ? MKW_PresetManager.getActivePresetName() : '当前预设');
    let curEntries = [];
    if (Array.isArray(currentEntriesOverride) && currentEntriesOverride.length > 0) {
      curEntries = currentEntriesOverride;
    } else if (typeof MKW_PresetManager !== 'undefined') {
      const readRes = MKW_PresetManager.readPresetEntries(curPresetName);
      if (readRes?.ok && Array.isArray(readRes.entries)) curEntries = readRes.entries;
    }

    const curCfgNow = typeof loadConfig === 'function' ? loadConfig() : (typeof cfg !== 'undefined' ? cfg : {});
    const route = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(curCfgNow, 'preset') : { keepRounds: 25 };
    const defaultKeepMsgs = Math.max(2, (Number(route.keepRounds) || 25) * 2);
    const keepMsgs = (Number.isFinite(Number(maxHistFloors)) && Number(maxHistFloors) > 0)
      ? Math.max(1, Math.floor(Number(maxHistFloors)))
      : defaultKeepMsgs;
    const allValidHist = (Array.isArray(history) ? history : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice');
    let rawRecent = allValidHist.slice(-keepMsgs);

    // 统计真实已勾选参考项数量（主预设条目 + 外部参考预设条目 + 世界书 + 正则/插件 + 聊天楼层）
    const checkedCurrentCount = (selectedCurrentIds && typeof selectedCurrentIds.size === 'number')
      ? selectedCurrentIds.size
      : (Array.isArray(selectedCurrentIds) ? selectedCurrentIds.length : 0);
    const checkedExtCount = (Array.isArray(externalPresets) ? externalPresets : []).reduce((acc, ep) => {
      if (!ep) return acc;
      if (ep.selectedIds && typeof ep.selectedIds.size === 'number') return acc + ep.selectedIds.size;
      if (Array.isArray(ep.selectedIds)) return acc + ep.selectedIds.length;
      return acc + (Array.isArray(ep.entries) ? ep.entries.length : 0);
    }, 0);
    const checkedItemsCount = checkedCurrentCount
      + checkedExtCount
      + (Array.isArray(wbItems) ? wbItems.length : 0)
      + (Array.isArray(hostAssets) ? hostAssets.length : 0)
      + (Array.isArray(chatFloors?.floors) ? chatFloors.floors.length : 0);

    const ptCfg = curCfgNow?.presetTools && typeof curCfgNow.presetTools === 'object' ? curCfgNow.presetTools : {};
    const effPresetCfg = typeof buildEffectiveModuleCfg === 'function' ? buildEffectiveModuleCfg(curCfgNow, 'preset') : curCfgNow;
    const isProfileMode = effPresetCfg?.apiMode === 'profile';
    const configuredToolDefs = (Boolean(ptCfg.enabled) && typeof MKW_PresetTools !== 'undefined')
      ? MKW_PresetTools.getToolDefinitions(ptCfg.selected, 'preset')
      : [];
    const hasConfiguredTools = Boolean(ptCfg.enabled) && configuredToolDefs.length > 0;

    // v1.9.10 发信即锁定本轮时间与上班发言人，杜绝跨交接点长推理后落盘署名错位
    const turnStartMs = Date.now();
    const validImages = (Array.isArray(images) ? images : []).filter((im) => im && typeof im.dataUrl === 'string' && im.dataUrl.startsWith('data:image/'));

    let committedHandoffBlock = String(handoffBlock || '').trim();
    if (!committedHandoffBlock && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.commitPendingHandoffOnSend === 'function') {
      try {
        const preCardKey = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
        const resHandoffPre = MKW_Personas.commitPendingHandoffOnSend('preset', preCardKey);
        if (typeof resHandoffPre === 'string') {
          committedHandoffBlock = resHandoffPre.trim();
        } else if (resHandoffPre && typeof resHandoffPre === 'object') {
          committedHandoffBlock = String(resHandoffPre.promptBlock || resHandoffPre.block || resHandoffPre.text || '').trim();
        }
      } catch {}
    }

    // 先分流，再按通道组装提示词（纯闲聊走极简轻装上下文且强制 0 工具单次请求；防误触弹窗或携带跨部门交接单时强制走工作路由）
    const lastAiInRoom = [...rawRecent].reverse().find((m) => m && m.role === 'assistant');
    const isForcedWorkMode = forceMode === 'direct' || forceMode === 'index';
    const hasActiveAttachments = Boolean(Array.isArray(attachments) && attachments.length > 0);
    const routeDec = forceWorkRoute
      ? { mode: 'work', via: 'escalated_work', reason: '闲聊模型判定工作，静默转工作模型', casualActive: true, route: null, gray: false }
      : (isForcedWorkMode
      ? { mode: 'work', via: 'forced_guard', reason: forceMode === 'index' ? '防误触确认按需目录发送' : '防误触确认直发', casualActive: false }
      : (typeof decideCasualOrWorkRoute === 'function'
          ? await decideCasualOrWorkRoute({
              cfg: curCfgNow,
              moduleKey: 'preset',
              userText: cleanText,
              hasNewImages: validImages.length > 0,
              hasHistoryImages: rawRecent.some((m) => m?.sentImages?.some((im) => im?.dataUrl)),
              hasAttachments: hasActiveAttachments,
              hasCheckedItems: checkedItemsCount > 0,
              hasPendingHandoff: Boolean(committedHandoffBlock),
              lastAssistantMsg: lastAiInRoom,
              recentMessages: rawRecent.slice(-6).map((m) => ({ role: m?.role || '', content: String(m?.content || '') })),
              signal,
            })
          : { mode: 'work', via: 'fallback', reason: '分流未开启', casualActive: false }));
    if (routeDec?.aborted || signal?.aborted) {
      const abErr = new Error('已取消本次请求');
      abErr.name = 'AbortError';
      throw abErr;
    }
    const usedCasualModel = routeDec.mode === 'casual';
    if (typeof onRouteDecided === 'function') {
      try { onRouteDecided({ mode: routeDec.mode, reason: routeDec.reason || '', usedCasualModel }); } catch {}
    }
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.selectHistoryWindowWithWorkReserve === 'function') {
      rawRecent = MKW_Personas.selectHistoryWindowWithWorkReserve(allValidHist, keepMsgs, { isCasualTurn: usedCasualModel });
    }

    const isExplicitIndexMode = forceMode === 'index' || basketIndexMode === true;
    if (isProfileMode && forceMode === 'index' && !usedCasualModel) {
      throw new Error('酒馆连接预设（Profile）模式不支持工具调用，无法使用「按需目录发送」。请切换为「自定义 API」并开启统筹工具，或精简/移除超大文件后再发送。');
    }
    const ptWanted = !usedCasualModel
      && (Boolean(ptCfg.enabled) || isExplicitIndexMode)
      && typeof MKW_PresetTools !== 'undefined';
    const canUseToolsForCatalog = ptWanted && !isProfileMode;
    const anyCatalogAttachment = Array.isArray(attachments) && attachments.some((att) =>
      shouldUseOnDemandCatalogForFile(att, {
        toolsActive: canUseToolsForCatalog,
        forceMode,
        basketIndexMode,
      })
    );
    let businessToolDefs = (ptWanted && !isProfileMode)
      ? (Boolean(ptCfg.enabled) ? [...configuredToolDefs] : [])
      : [];
    if (anyCatalogAttachment && canUseToolsForCatalog && !businessToolDefs.some((t) => t?.function?.name === 'read_file_basket')) {
      const basketToolDefs = MKW_PresetTools.getToolDefinitions(['read_file_basket'], 'preset');
      if (Array.isArray(basketToolDefs) && basketToolDefs.length > 0) {
        businessToolDefs = [...businessToolDefs, ...basketToolDefs];
      }
    }
    const maxToolRounds = Number(ptCfg.maxRounds) === 0 ? Infinity : Math.max(1, Number(ptCfg.maxRounds) || 4);

    const ctxText = usedCasualModel ? '' : buildPresetAiContext({
      currentPresetName: curPresetName,
      currentEntries: curEntries,
      selectedCurrentIds,
      externalPresets,
      wbItems,
      hostAssets,
      attachments,
      chatFloors,
      includeDisabledExt,
      toolsActive: businessToolDefs.length > 0,
      activeToolNames: businessToolDefs.map((t) => t.function.name),
      basketIndexMode: Boolean(basketIndexMode || forceMode === 'index'),
      forceMode,
    });

    // 1M 上下文策略：不按预算暗中折叠历史附件正文；仅保留显式休眠、闲聊轻装和本轮同名附件去重，超 1M 由发送前 Toast 提醒玩家自行取舍
    const curAttNameSet = new Set((Array.isArray(attachments) ? attachments : []).map((a) => String(a?.name || '').trim()).filter(Boolean));
    const aliveHistAttMap = new Map();
    const msgAliveFlags = rawRecent.map(() => new Set());
    for (let i = rawRecent.length - 1; i >= 0; i--) {
      const m = rawRecent[i];
      if (m.role !== 'user' || !Array.isArray(m.sentAttachments)) continue;
      for (let j = m.sentAttachments.length - 1; j >= 0; j--) {
        const a = m.sentAttachments[j];
        const aName = String(a?.name || '').trim();
        if (!a || a.muted || !a.content || (aName && curAttNameSet.has(aName))) continue;
        msgAliveFlags[i].add(j);
        if (aName && !aliveHistAttMap.has(aName)) {
          aliveHistAttMap.set(aName, { id: a.id, name: aName, content: String(a.content), tokens: Number(a.tokens) || 0 });
        }
      }
    }

    const histPoolForApi = usedCasualModel ? rawRecent.slice(-20) : rawRecent;
    const histOffset = rawRecent.length - histPoolForApi.length;
    // v1.9.16 先过滤他人人设隐藏闲聊，再严格基于可见历史计算全自动 4 图滑动窗口
    const visibleHistEntries = [];
    for (let localIdx = 0; localIdx < histPoolForApi.length; localIdx++) {
      const m = histPoolForApi[localIdx];
      const i = localIdx + histOffset;
      const nextM = rawRecent[i + 1];
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
          && MKW_Personas.isOtherPersonaPureChatMsg(m, nextM, 'preset', '')) {
        continue;
      }
      let pPureChat = Boolean(m._isPureChat || m.routeKind === 'casual');
      let pTargetSpeaker = '';
      if (m.role === 'user' && nextM && nextM.role === 'assistant' && (nextM._isPureChat || nextM.routeKind === 'casual')) {
        pPureChat = true;
        pTargetSpeaker = String(nextM.speaker?.id || '');
      }
      visibleHistEntries.push({ m, i, pPureChat, pTargetSpeaker });
    }

    const maxRetainedImages = typeof ATT_IMAGE_SLIDING_WINDOW === 'number' ? ATT_IMAGE_SLIDING_WINDOW : 4;
    let remainingImgSlots = Math.max(0, maxRetainedImages - validImages.length);
    const isValidImg = (im) => Boolean(im && typeof im.dataUrl === 'string' && im.dataUrl.startsWith('data:image/'));
    const entryImgPlans = visibleHistEntries.map(() => ({ retained: [], foldedNotes: [] }));
    for (let idx = visibleHistEntries.length - 1; idx >= 0; idx--) {
      const { m, pPureChat } = visibleHistEntries[idx];
      if (m.role !== 'user' || !Array.isArray(m.sentImages) || m.sentImages.length === 0) continue;
      const plan = entryImgPlans[idx];
      const isWorkInCasual = usedCasualModel && !pPureChat;
      const retainedByIdx = new Map();
      const foldedByIdx = new Map();
      for (let j = m.sentImages.length - 1; j >= 0; j--) {
        const im = m.sentImages[j];
        if (!im) continue;
        const name = String(im.name || '图片');
        if (isWorkInCasual) {
          foldedByIdx.set(j, `[历史图片：${name}（闲聊模式已省略）]`);
          continue;
        }
        if (im.muted) {
          foldedByIdx.set(j, `[历史图片：${name}（已休眠）]`);
          continue;
        }
        if (!isValidImg(im)) {
          foldedByIdx.set(j, `[历史图片：${name}（已自动折叠，可点气泡 ↻ 重新唤醒）]`);
          continue;
        }
        if (im.forceWake || remainingImgSlots > 0) {
          retainedByIdx.set(j, im);
          remainingImgSlots = Math.max(0, remainingImgSlots - 1);
        } else {
          foldedByIdx.set(j, `[历史图片：${name}（已自动折叠，可点气泡 ↻ 重新唤醒）]`);
        }
      }
      for (let j = 0; j < m.sentImages.length; j++) {
        if (retainedByIdx.has(j)) plan.retained.push(retainedByIdx.get(j));
        if (foldedByIdx.has(j)) plan.foldedNotes.push(foldedByIdx.get(j));
      }
    }

    const recentHist = visibleHistEntries.map(({ m, i, pPureChat, pTargetSpeaker }, idx) => {
      const noCot = m.role === 'assistant' ? stripPresetCot(m.content) : String(m.content || '');
      const foldedNoCot = (m.role === 'assistant' && typeof foldOldJsonPatchBlocksForApi === 'function')
        ? foldOldJsonPatchBlocksForApi(noCot)
        : noCot;
      let content = usedCasualModel ? foldedNoCot.slice(0, 1600) : foldedNoCot;
      if (m.role === 'user' && Array.isArray(m.sentAttachments) && m.sentAttachments.length > 0) {
        const aliveBlocks = [];
        const foldedNames = [];
        m.sentAttachments.forEach((a, j) => {
          if (!a) return;
          if (!usedCasualModel && msgAliveFlags[i].has(j) && a.content) {
            aliveBlocks.push(`<用户上传附件 filename="${a.name || 'attachment.txt'}" chars="${String(a.content).length}">\n${String(a.content)}\n</用户上传附件>`);
          } else {
            const dupTag = a.name && curAttNameSet.has(String(a.name).trim()) ? '（已在本轮文件篮发送）' : '';
            foldedNames.push(`${a.name || '附件'}${usedCasualModel ? '（闲聊模式已省略正文）' : (a.muted ? '（已休眠）' : dupTag)}`);
          }
        });
        if (aliveBlocks.length > 0) content += '\n\n' + aliveBlocks.join('\n\n');
        if (foldedNames.length > 0) content += `\n[历史附件：${foldedNames.join('、')}]`;
      }
      const imgPlan = entryImgPlans[idx];
      if (m.role === 'user' && imgPlan.foldedNotes.length > 0) {
        content += '\n' + imgPlan.foldedNotes.join('\n');
      }
      const formatted = typeof MKW_Personas !== 'undefined'
        ? MKW_Personas.formatHistoryContentForApi(m.role, content, m.speaker, m.timestamp || m.ts, 'preset', '', { isPureChat: pPureChat, targetSpeakerId: pTargetSpeaker })
        : content;
      if (m.role === 'user' && imgPlan.retained.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: formatted },
            ...imgPlan.retained.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
          ],
        };
      }
      return { role: m.role, content: formatted };
    });

    const curCardInfo = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : {};
    const curCardKey = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
    // Prompt Cache 优化：system 仅放纯静态前缀（固定协议 + 静态人设 + 归档摘要），所有动态状态（黑板/实时楼层/勾选预设与文件篮）后置到本轮 user 前
    const staticPersonaBlock = typeof MKW_Personas !== 'undefined'
      ? MKW_Personas.buildPersonaSystemBlock({ dept: 'preset', cardKey: curCardKey, cardName: curCardInfo?.name || '', includeDynamicLedger: false, isCasual: Boolean(usedCasualModel) })
      : '';
    const dynamicLedgerBlock = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildDynamicLedgerBlock === 'function'
      ? MKW_Personas.buildDynamicLedgerBlock({ dept: 'preset', cardKey: curCardKey, cardName: curCardInfo?.name || '' })
      : '';

    // v1.7.6 统筹只读工具已在上下文构造前解析完成
    const toolGuideBlock = businessToolDefs.length > 0
      ? [
          '<统筹已开启只读验货工具>',
          `本轮已授权你在需要查证时调用以下只读/预演工具：${businessToolDefs.map((t) => t.function.name).join('、')}。`,
          `允许自动调用轮数：${maxToolRounds === Infinity ? '不限制（玩家可随时点停止）' : `最多 ${maxToolRounds} 轮`}。`,
          '规则：所有工具均为纯只读或内存预演，绝不直接改写酒馆；即使玩家未勾选任何预设条目，也可直接用 search_presets（空 keyword 列出全部目录，传 keyword 或 identifier 直接读取完整未截断正文）查清全文后直接输出 JSON 补丁，绝不要要求玩家手动勾选后再发一次！',
          '防重复调用：若玩家本轮已勾选并向当前上下文注入了预设条目、正则/脚本、世界书或聊天楼层正文，禁止再调用工具重复读取同一份完整原文；仅对未勾选资产、精准关键词检索、实时正则测试或补丁沙盒预演调用工具。',
          '</统筹已开启只读验货工具>',
        ].join('\n')
      : '';

    const handoffGuideBlock = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildHandoffGuideBlock === 'function')
      ? String(MKW_Personas.buildHandoffGuideBlock('preset') || '').trim()
      : '';
    let presetStudioBriefBlock = '';
    let presetStudioLogBlock = '';
    let presetPromptContext = null;
    try {
      if (typeof MKW_StudioWorkspace !== 'undefined') {
        const syncHit = MKW_StudioWorkspace.handleSyncIntent(cleanText, { fromDept: 'preset', history: rawRecent });
        if (syncHit?.brief) {
          try { if (typeof showToast === 'function') showToast('已同步给' + MKW_StudioWorkspace.deptLabel(syncHit.toDept) + '：《' + syncHit.brief.title + '》', 'success'); } catch {}
        }
        // 只在工作模式注入后台交接上下文，闲聊不反复带入；工作完成后自动消费
        if (!usedCasualModel) {
          if (typeof MKW_StudioWorkspace.getPromptContextIds === 'function') {
            presetPromptContext = MKW_StudioWorkspace.getPromptContextIds('preset');
          }
          presetStudioBriefBlock = MKW_StudioWorkspace.formatBriefsForPrompt('preset');
          presetStudioLogBlock = MKW_StudioWorkspace.formatLogsForPrompt('preset', 6);
        }
      }
    } catch {}

    const prevUserForMood = [...(Array.isArray(rawRecent) ? rawRecent : [])].reverse().find((m) => m && m.role === 'user' && String(m.content || '').trim());
    const recentMood = (usedCasualModel && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.detectCasualMood === 'function')
      ? MKW_Personas.detectCasualMood(prevUserForMood?.content || '')
      : '';
    const rhythmSeed = (usedCasualModel && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.pickCasualRhythmSeed === 'function')
      ? MKW_Personas.pickCasualRhythmSeed()
      : '';
    const repeatNote = (usedCasualModel && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildCasualRepeatGuardNote === 'function')
      ? MKW_Personas.buildCasualRepeatGuardNote(rawRecent)
      : '';
    const sysStatic = (usedCasualModel && typeof buildCasualSystemPrompt === 'function')
      ? [
          buildCasualSystemPrompt({
            dept: 'preset',
            staticPersonaBlock,
            summary: (summary && route.memMode !== 'disabled') ? summary : '',
            pendingWorkNote: typeof buildCasualPendingWorkNote === 'function' ? buildCasualPendingWorkNote(lastAiInRoom) : '',
            recentMood,
            rhythmSeed,
            repeatNote,
            grayEscalation: Boolean(routeDec?.gray),
          }),
          handoffGuideBlock,
          presetStudioBriefBlock,
          presetStudioLogBlock,
        ].filter(Boolean).join('\n')
      : [
          (routeDec?.selfCheck && typeof buildWorkRouteSelfCheckGuard === 'function')
            ? buildWorkRouteSelfCheckGuard({ dept: 'preset' })
            : '',
          PRESET_AI_SYSTEM_PROMPT,
          staticPersonaBlock,
          toolGuideBlock,
          handoffGuideBlock,
          presetStudioBriefBlock,
          presetStudioLogBlock,
          (summary && route.memMode !== 'disabled') ? `\n<较早一起调整预设时的大概印象（仅作自然回忆参考，切勿在对话中提“压缩/摘要/备忘录”，回答时间只用模糊口语如“前几天/昨天下午/早上八点多”，绝不精确报几点几分）>\n${summary}\n</较早一起调整预设时的大概印象>` : '',
        ].filter(Boolean).join('\n');

    // v1.6.3 统筹按需接入标准套皮模板与《同人图鉴》知识库（仅在玩家提到套皮/同人/外貌/图鉴/user套皮时注入，无关请求零开销）
    let presetTaopiBlock = '';
    const mentionTaopiOrLook = !usedCasualModel && /套皮|同人|皮肤|换皮|外貌|服装|ctag|撞脸|形象|图鉴|立绘|user套皮|通用套皮|通用资料库|资料库|选角|脸型|换脸/i.test(cleanText);
    if (mentionTaopiOrLook) {
      const activeTaopiBook = typeof getActiveTaopiTargetBook === 'function'
        ? getActiveTaopiTargetBook()
        : (typeof GLOBAL_TAOPI_BOOK === 'string' ? GLOBAL_TAOPI_BOOK : '幕后工坊_通用套皮资料库');
      const isGlobalTaopiTarget = typeof GLOBAL_TAOPI_BOOK === 'string'
        && typeof sanitizeBookName === 'function'
        && sanitizeBookName(activeTaopiBook) === GLOBAL_TAOPI_BOOK;
      const cardTagPrefix = typeof getGlobalCardPrefix === 'function' && curCardInfo?.name
        ? getGlobalCardPrefix(curCardInfo.name)
        : '';
      const taopiSpec = [
        '=== 【统筹联动套皮规范与三部门统一思维链（仅涉及套皮/同人/user套皮时生效）】 ===',
        `- 默认目标套皮书：《${activeTaopiBook}》（${isGlobalTaopiTarget && cardTagPrefix ? `通用库模式：NPC 标题必须以「${cardTagPrefix}」开头；user 条目严禁加任何 [卡名] 前缀` : '单卡专属模式：直接写角色名'}）。`,
        '- 【单书去重与防撞脸铁律（两书独立不互斥）】无论写入通用资料库（幕后工坊_通用套皮资料库）还是独立资料库（原世界书名_套皮资料库），【同一本书内部】严禁出现重复角色条目，也严禁多名角色共用同一 ctag 撞脸；已有角色需调整外貌或追加服装时用 patch/update 更新原条目，严禁 create 重复条。通用资料库与独立资料库两本书之间相互独立、允许跨书重复，查重只看当前目标单书。',
        '- 括号布局由系统自动维护：绝不要在条目正文中写 `<套皮角色库>` 或 `</套皮角色库>`；普通 NPC 用 `position=1, order=2000, constant=false, selective=true`，多套 user 人设用 `user_` 开头、`order=1999`、关键词含 `{{user}}`。',
        '- 【形象定死七维锚点铁律（严禁漏写导致生图飘移）】套皮条目只包含 4 段（正文中原角色名 / 使用的套皮角色 / 外貌 / 服装1(...)），不设额外补充标签栏位；「外貌:」必须完整写死 7 项固定视觉锚点——① 性别与年龄段气质（去具体数字年龄/身高）、② 体型与身材比例、③ 肤色肤质、④ 发色+具体发型结构（发长/刘海/扎法缺一不可）、⑤ 瞳色+眼型神态、⑥ 唇色妆容、⑦ 人物标志性固定特征（泪痣/疤痕/纹身/胡须/眼镜/异色瞳/兽耳尾巴等）；原卡未写明的基础项须结合气质补全固定描述，严禁留白抽卡。',
        '- 【NAI 正负权重语法与局部纠偏（统筹/策划/选角三部门统一口径）】所有透传给 NovelAI 的权重语法直接写入「外貌:」，冒号必须英文半角 `::`，内部优先标准英文 Danbooru tag，JSON 的 ctag 字段始终填纯裸 tag：① 正权重纠偏定型（`1::...::` ~ `1.3::...::`，上限 `1.5`）：当同人角色整体很匹配但局部特征与原卡对不上（如原皮绿色嘴唇而原卡是正常粉色嘴唇），在「外貌:」写明粉色嘴唇并加 `1::pink lips::`（或 `1.15~1.25::pink lips::`）强拉定死；② 负权重压制冲突物（`-0.8::...::` ~ `-1.2::...::`，上限 `-1.5`，单条 1~4 词）：在末尾压制同人自带的冲突特征或强绑定配件（如 `-1::green lips, hat, sunglasses::`）；③ 角色 tag 适度降权（`0.75~0.85::ctag::`，下限 `0.6`）：仅在原皮重度锁服设/锁发色/锁异色五官时与正负权配合使用；无冲突时保持裸 ctag 不滥加权重。',
        '- 【画图预设审查联动】调整包含画图指令的主预设时，应默认提示/确保生图指令完整保留 `<套皮角色库>` 与 `外貌:` 里的全部视觉锚点及 NovelAI `::` 正负数值权重语法，不让正文模型将其当异常符号清洗或意译。',
        '- 【套皮正文标准字段模板（必须严格遵守，严禁自创「[外貌套皮映射]」「视觉基底」等非标格式）】：',
        (typeof DEFAULT_TAOPI_TEMPLATE === 'string' ? DEFAULT_TAOPI_TEMPLATE : ''),
      ].filter(Boolean).join('\n');
      try {
        if (typeof collectKnowledgeContext === 'function') {
          const kbCfg = {
            ...curCfgNow,
            knowledge: { ...(curCfgNow?.knowledge || {}), useAtlasLive: true, useLocalKb: true, useModelKnowledge: true },
          };
          const explicitMask = typeof extractAtlasTraits === 'function' ? extractAtlasTraits(cleanText) : [];
          const kbCtx = await collectKnowledgeContext(kbCfg, {
            manualQuery: cleanText.slice(0, 120),
            explicitTraitMask: explicitMask,
            warnNonHumanTags: false,
          });
          if (kbCtx?.text) {
            presetTaopiBlock = [
              taopiSpec,
              '',
              '=== 《同人图鉴》与知识库真实候选（严禁编造不存在的 Danbooru 变体 tag！） ===',
              kbCtx.text,
            ].join('\n');
          } else {
            presetTaopiBlock = taopiSpec;
          }
        } else {
          presetTaopiBlock = taopiSpec;
        }
      } catch {
        presetTaopiBlock = taopiSpec;
      }
    }

    let presetPersonaMemBlock = '';
    const lockedSpeakerMeta = typeof MKW_Personas !== 'undefined'
      ? MKW_Personas.buildSpeakerMeta('preset', curCardKey, turnStartMs)
      : { mode: 'tool', id: 'tool', name: '冷静工具人' };
    const presetActivePersona = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
      ? MKW_Personas.getActivePersona('preset', curCardKey, turnStartMs)
      : null;
    const looksLikePresetWork = !usedCasualModel && (
      validImages.length > 0
      || (Array.isArray(attachments) && attachments.length > 0)
      || checkedItemsCount > 0
      || businessToolDefs.length > 0
      || /预设|条目|世界书|正则|脚本|补丁|json|修改|新增|删除|套皮|导出|文件篮|排序|关闭|开启/i.test(cleanText)
    );
    if (presetActivePersona?.id && typeof loadPersonaMemory === 'function') {
      try {
        const pMem = await loadPersonaMemory(presetActivePersona.id);
        const pLongMem = typeof loadPersonaLongMemory === 'function'
          ? await loadPersonaLongMemory(presetActivePersona.id)
          : null;
        presetPersonaMemBlock = MKW_Personas.formatPersonaCrossCardMemory(pMem, {
          currentUserText: cleanText,
          existingRoomMsgs: rawRecent,
          maxRecentMsgs: 100,
          longMemory: pLongMem,
          workModeLite: !usedCasualModel,
        });
      } catch {}
    }

    const presetShiftBlock = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildShiftRosterBlock === 'function'
      ? MKW_Personas.buildShiftRosterBlock({ dept: 'preset', cardKey: curCardKey, nowMs: turnStartMs, existingRoomMsgs: rawRecent, userText: cleanText, isCasual: Boolean(usedCasualModel) })
      : '';

    // committedHandoffBlock 已在分流判定前消费锁定

    const dynamicContextBlock = usedCasualModel
      ? [committedHandoffBlock, dynamicLedgerBlock, presetShiftBlock, presetPersonaMemBlock].filter(Boolean).join('\n\n')
      : [
          committedHandoffBlock,
          dynamicLedgerBlock,
          presetShiftBlock,
          presetPersonaMemBlock,
          presetTaopiBlock,
          '=== 当前实时预设与参考上下文 ===\n' + ctxText,
        ].filter(Boolean).join('\n\n');

    // 纯日常闲聊且无附件/修改词时自动跳过破限前后缀，避免 Linux 终端/随机数字流穿帮并节省 Token
    const jb = (!usedCasualModel && looksLikePresetWork && typeof jbBuildMessages === 'function')
      ? jbBuildMessages('preset', 'preset')
      : { prefix: [], suffix: [], toolChannel: false };
    const _presetActiveP = typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled()
      ? MKW_Personas.getActivePersona('preset', curCardKey)
      : null;
    const _lastPresetSameAi = _presetActiveP
      ? [...rawRecent].reverse().find((m) => m && m.role === 'assistant' && !m.isError && !m.isMemNotice && m.speaker?.id === _presetActiveP.id)
      : null;
    const timedUserText = typeof MKW_Personas !== 'undefined'
      ? MKW_Personas.formatUserTurnWithTime(cleanText, { isCasual: Boolean(usedCasualModel), lastSamePersonaTs: Number(_lastPresetSameAi?.timestamp || _lastPresetSameAi?.ts || 0), nowMs: turnStartMs })
      : cleanText;
    const finalUserText = dynamicContextBlock
      ? `${dynamicContextBlock}\n\n${usedCasualModel ? timedUserText : `=== 本轮玩家指令 ===\n${timedUserText}`}`
      : timedUserText;
    const userMsgContent = validImages.length > 0
      ? [
          { type: 'text', text: finalUserText },
          ...validImages.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
        ]
      : finalUserText;
    const coreMessages = [
      { role: 'system', content: sysStatic },
      ...recentHist,
      { role: 'user', content: userMsgContent },
    ];
    const messages = [
      ...(jb.prefix || []),
      ...coreMessages,
      ...(jb.suffix || []),
    ];

    const routeTag = routeDec?.reason ? `(${routeDec.reason})` : '';
    const workSendFn = typeof sendModuleChatCompletion === 'function'
      ? (msgs, opts) => sendModuleChatCompletion(curCfgNow, 'preset', msgs, { ...opts, source: `${opts?.source || '统筹'}${routeTag}` })
      : (msgs, opts) => sendChatCompletion(curCfgNow, msgs, opts);
    const sendFn = (usedCasualModel && typeof sendCasualChatCompletion === 'function')
      ? (msgs, opts) => sendCasualChatCompletion(curCfgNow, msgs, {
          ...opts,
          source: `统筹·闲聊${routeTag}`,
          fallbackModuleKey: 'preset',
          borrowWorkModelForVision: Boolean(routeDec?.borrowWorkModelForVision),
        })
      : workSendFn;

    let reply = '';
    let selfCasualRoute = false;
    const toolTrace = [];
    let apiRequestCount = 0;
    let toolFallbackNote = '';
    if (Boolean(ptCfg.enabled) && !usedCasualModel) {
      if (ptWanted && isProfileMode) {
        toolFallbackNote = '酒馆连接预设模式暂不支持自定义工具调用，已自动降级为单轮回复';
      } else if (ptWanted && configuredToolDefs.length === 0 && businessToolDefs.length === 0) {
        toolFallbackNote = '统筹工具已开启但未勾选任何工具，本轮以单轮回复运行';
      }
    }

    const extractFromResObj = (resObj) => {
      const allCalls = Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : [];
      const sinkCalls = allCalls.filter((tc) => tc?.function?.name === JB_TOOL_NAME);
      const bizCalls = allCalls.filter((tc) => tc?.function?.name && tc.function.name !== JB_TOOL_NAME);
      const sinkText = sinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n');
      return { sinkCalls, bizCalls, sinkText, content: String(resObj?.content || '') };
    };

    if (!usedCasualModel && businessToolDefs.length > 0) {
      // v1.9.8 P0-01：业务工具轮次严禁注入 display_stream 工具及「立即调用 display_stream」冲突指令，防止被内置破限抢占导致业务工具 0 触发
      const activeTools = businessToolDefs.filter((t) => t?.function?.name && t.function.name !== JB_TOOL_NAME);
      const loopMsgs = jb.toolChannel ? [...coreMessages] : [...messages];
      const toolCtxBag = {
        moduleKey: 'preset',
        currentPresetName: curPresetName,
        currentEntries: curEntries,
        externalPresets,
        wbItems,
        attachments,
      };
      let round = 0;
      let toolAutoRetryUsed = false;
      while (true) {
        if (signal?.aborted) {
          const abErr = new Error('已取消本次请求');
          abErr.name = 'AbortError';
          throw abErr;
        }
        // v1.6.1 严格 1+N 次请求收口：当已执行满 maxToolRounds 轮工具调用时，本次（第 1+N 次）直接剥离业务工具并要求输出最终答复
        const isFinalWrapRound = Number.isFinite(maxToolRounds) && round >= maxToolRounds;
        if (isFinalWrapRound) {
          loopMsgs.push({
            role: 'user',
            content: `【系统提示】已完成本轮允许的 ${maxToolRounds} 轮工具调用。本轮已关闭业务工具，请直接基于已获取的查证信息给出最终答复与改动方案。`,
          });
        }
        let resObj = null;
        try {
          if (typeof onToolProgress === 'function' && round > 0) {
            onToolProgress({
              round,
              maxRounds: maxToolRounds,
              phase: isFinalWrapRound ? 'wrapping' : 'thinking',
              label: isFinalWrapRound ? `已达 ${maxToolRounds} 轮上限，正在整理最终答复…` : `第 ${round + 1} 轮思考中…`,
              trace: [...toolTrace],
            });
          }
          const reqOpts = {
            signal,
            returnFull: true,
            source: isFinalWrapRound ? '统筹·收口' : (round === 0 ? '统筹' : `统筹·工具第${round}轮`),
          };
          let sendMsgs = loopMsgs;
          if (isFinalWrapRound) {
            if (jb.toolChannel && typeof getDisplayStreamTool === 'function') {
              reqOpts.tools = [getDisplayStreamTool()];
              sendMsgs = [...(jb.prefix || []), ...loopMsgs, ...(jb.suffix || [])];
            }
          } else {
            reqOpts.tools = activeTools;
          }
          // 用户策略：仅统筹开启工具时允许最多 1 次非超时/非取消重试；超时、AbortError、payload 超限一律不重试，连续两次报错立即停止
          while (true) {
            apiRequestCount += 1;
            try {
              resObj = await sendFn(sendMsgs, reqOpts);
              break;
            } catch (attemptErr) {
              const attemptMsg = String(attemptErr?.message || attemptErr || '');
              const attemptTimeout = attemptErr?.name === 'TimeoutError' || attemptErr?.code === 'ETIMEDOUT';
              const attemptAbort = attemptErr?.name === 'AbortError' || signal?.aborted;
              const attemptPayload = typeof classifyUpstreamPayloadError === 'function' ? classifyUpstreamPayloadError(attemptErr) : null;
              const attemptPayloadBig = attemptPayload?.kind === 'context_length' || attemptPayload?.kind === 'payload_too_large';
              const attemptUnsupported = round === 0 && /(tool|function|unsupported|not support|400|422|invalid_request)/i.test(attemptMsg);
              if (attemptAbort || attemptTimeout || attemptPayloadBig || attemptUnsupported
                || usedCasualModel || businessToolDefs.length <= 0 || toolAutoRetryUsed) {
                throw attemptErr;
              }
              toolAutoRetryUsed = true;
              if (typeof onToolProgress === 'function') {
                onToolProgress({
                  round,
                  maxRounds: maxToolRounds,
                  phase: 'retry',
                  label: '请求失败，正在自动重试 1 次…',
                  trace: [...toolTrace],
                });
              }
            }
          }
        } catch (err) {
          const errMsg = String(err?.message || err || '');
          const isTimeout = err?.name === 'TimeoutError' || err?.code === 'ETIMEDOUT';
          const isAbort = err?.name === 'AbortError' || signal?.aborted;
          const payloadErr = typeof classifyUpstreamPayloadError === 'function' ? classifyUpstreamPayloadError(err) : null;
          const isPayloadTooBig = payloadErr?.kind === 'context_length' || payloadErr?.kind === 'payload_too_large';
          const looksUnsupported = !isAbort && !isTimeout && !isPayloadTooBig && !toolAutoRetryUsed && round === 0 && /(tool|function|unsupported|not support|400|422|invalid_request)/i.test(errMsg);
          if (looksUnsupported) {
            toolFallbackNote = '当前接口不支持工具调用，已自动降级为单轮回复（已重建无工具附件正文上下文）';
            if (typeof onToolProgress === 'function') {
              onToolProgress({ round: 0, maxRounds: maxToolRounds, phase: 'fallback', label: toolFallbackNote, trace: [] });
            }
            // P0-02：仅在 HTTP 400/422 等接口拒绝工具 schema 的降级重试中剥离 tools 与 tool_choice，确保端点可恢复（正常首轮与内置破限完全不受影响）
            apiRequestCount += 1;
            const fbOpts = { signal, source: '统筹(降级单轮)' };
            delete fbOpts.tools;
            delete fbOpts.tool_choice;
            // P1-5：无工具降级时不能复用带“工具按需目录/调用工具”指令的旧 messages，必须重建无工具正文上下文
            const fbCtxText = buildPresetAiContext({
              currentPresetName: curPresetName,
              currentEntries: curEntries,
              selectedCurrentIds,
              externalPresets,
              wbItems,
              hostAssets,
              attachments,
              chatFloors,
              includeDisabledExt,
              toolsActive: false,
              activeToolNames: [],
              basketIndexMode: false,
              forceMode: '',
            });
            const fbDynamicContextBlock = ctxText && dynamicContextBlock.includes(ctxText) ? dynamicContextBlock.split(ctxText).join(fbCtxText) : dynamicContextBlock;
            const fbFinalUserText = fbDynamicContextBlock
              ? fbDynamicContextBlock + '\n\n=== 本轮玩家指令 ===\n' + timedUserText
              : timedUserText;
            const fbUserContent = validImages.length > 0
              ? [
                  { type: 'text', text: fbFinalUserText },
                  ...validImages.map((im) => ({ type: 'image_url', image_url: { url: im.dataUrl } })),
                ]
              : fbFinalUserText;
            const fbSysStatic = toolGuideBlock ? String(sysStatic || '').split(toolGuideBlock).join('').trim() : String(sysStatic || '').trim();
            const fbCoreMessages = [
              { role: 'system', content: fbSysStatic },
              ...recentHist,
              { role: 'user', content: fbUserContent },
            ];
            const fbMsgs = jb.toolChannel
              ? fbCoreMessages
              : [...(jb.prefix || []), ...fbCoreMessages, ...(jb.suffix || [])];
            try {
              reply = await sendFn(fbMsgs, fbOpts);
            } catch (fbErr) {
              const fbPayload = typeof classifyUpstreamPayloadError === 'function' ? classifyUpstreamPayloadError(fbErr) : null;
              if (fbPayload?.kind === 'context_length' || fbPayload?.kind === 'payload_too_large') {
                const bigErr = new Error('当前接口不支持工具调用，且重建附件正文后的上下文超过接口限制；请先精简文件篮附件或切换为支持工具调用的接口后再试。');
                bigErr.name = fbErr?.name || 'Error';
                throw bigErr;
              }
              throw fbErr;
            }
            break;
          }
          throw err;
        }

        const { sinkText, bizCalls, content } = extractFromResObj(resObj);
        if (routeDec?.selfCheck && typeof extractRouteCasualDirective === 'function') {
          const routeCands = [content, sinkText];
          for (const cand of routeCands) {
            if (!cand) continue;
            const routeEx = extractRouteCasualDirective(cand);
            if (routeEx.casual) {
              selfCasualRoute = true;
              reply = routeEx.cleanText;
              toolTrace.length = 0;
              break;
            }
          }
          if (selfCasualRoute) break;
        }
        if (isFinalWrapRound) {
          reply = sinkText || content;
          break;
        }
        if (sinkText && bizCalls.length === 0) {
          reply = sinkText;
          break;
        }
        if (bizCalls.length === 0) {
          reply = content;
          break;
        }

        loopMsgs.push({
          role: 'assistant',
          content: content || '',
          tool_calls: bizCalls,
        });
        round += 1;
        for (const tc of bizCalls) {
          if (signal?.aborted) {
            const abErr = new Error('已取消本次请求');
            abErr.name = 'AbortError';
            throw abErr;
          }
          const tName = String(tc?.function?.name || '');
          const tLabel = MKW_PresetTools.getToolLabel(tName);
          if (typeof onToolProgress === 'function') {
            onToolProgress({
              round,
              maxRounds: maxToolRounds,
              phase: 'calling',
              toolName: tName,
              label: `正在调用「${tLabel}」`,
              trace: [...toolTrace],
            });
          }
          const execRes = await MKW_PresetTools.executeTool(tc, toolCtxBag);
          toolTrace.push({
            round,
            name: tName,
            label: tLabel,
            ok: Boolean(execRes?.ok),
            summary: String(execRes?.summary || ''),
          });
          loopMsgs.push({
            role: 'tool',
            tool_call_id: String(tc.id || `call_${round}_${tName}`),
            name: tName,
            content: String(execRes?.resultText || ''),
          });
          if (typeof onToolProgress === 'function') {
            onToolProgress({
              round,
              maxRounds: maxToolRounds,
              phase: 'done',
              toolName: tName,
              label: `已完成「${tLabel}」：${execRes?.summary || ''}`,
              trace: [...toolTrace],
            });
          }
        }
      }
    } else if (jb.toolChannel && typeof getDisplayStreamTool === 'function') {
      try {
        apiRequestCount += 1;
        const resObj = await sendFn(messages, {
          signal,
          tools: [getDisplayStreamTool()],
          returnFull: true,
          source: '统筹',
        });
        const sinkCalls = (Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : []).filter((tc) => tc?.function?.name === JB_TOOL_NAME);
        reply = sinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(resObj?.content || '');
      } catch (err) {
        const errMsg = String(err?.message || err || '');
        const isAbort = err?.name === 'AbortError' || signal?.aborted;
        const payloadErr = typeof classifyUpstreamPayloadError === 'function' ? classifyUpstreamPayloadError(err) : null;
        const isPayloadTooBig = payloadErr?.kind === 'context_length' || payloadErr?.kind === 'payload_too_large';
        const looksUnsupported = !isAbort && !isPayloadTooBig && /(tool|function|unsupported|not support|400|422|invalid_request)/i.test(errMsg);
        if (looksUnsupported) {
          toolFallbackNote = toolFallbackNote || '当前接口不支持工具调用，已自动降级为单轮回复';
          if (typeof onToolProgress === 'function') {
            onToolProgress({ round: 0, maxRounds: maxToolRounds, phase: 'fallback', label: toolFallbackNote, trace: [] });
          }
          apiRequestCount += 1;
          const fbOpts = { signal, source: '统筹(降级单轮)' };
          delete fbOpts.tools;
          delete fbOpts.tool_choice;
          reply = await sendFn(coreMessages, fbOpts);
        } else {
          throw err;
        }
      }
    } else {
      apiRequestCount += 1;
      reply = await sendFn(messages, { signal, source: '统筹' });
    }

    if (routeDec?.gray && typeof extractEscalateWorkDirective === 'function') {
      const esc = extractEscalateWorkDirective(typeof reply === 'string' ? reply : String(reply?.content || ''));
      reply = esc.cleanText;
      if (esc.escalated) return { __escalateToWork: true };
    }

    if (!usedCasualModel && routeDec?.selfCheck && !selfCasualRoute && typeof extractRouteCasualDirective === 'function') {
      const routeEx = extractRouteCasualDirective(typeof reply === 'string' ? reply : String(reply?.content || ''));
      if (routeEx.casual) {
        selfCasualRoute = true;
        reply = routeEx.cleanText;
        toolTrace.length = 0;
      }
    }

    let parsed = selfCasualRoute ? null : parsePresetAiReply(reply);
    if (!selfCasualRoute && !parsed && typeof getLastLlmReasoning === 'function') {
      const rTxt = getLastLlmReasoning();
      if (rTxt) {
        const fromR = parsePresetAiReply(rTxt);
        if (fromR) parsed = { ...fromR, _fromReasoning: true };
      }
    }
    const { validOps, blockedOps } = parsed
      ? validatePresetOperations(parsed.presetOperations, curEntries, wbItems)
      : { validOps: [], blockedOps: [] };
    if (parsed && Array.isArray(validOps)) {
      const srcWarns = validOps.map((op) => String(op?._sourceWarning || '').trim()).filter(Boolean);
      if (srcWarns.length > 0) {
        parsed.conflicts = Array.isArray(parsed.conflicts) ? parsed.conflicts.slice() : [];
        srcWarns.forEach((w) => parsed.conflicts.push(`来源核对：${w}`));
      }
    }

    let validWbOps = [];
    let blockedWbOps = [];
    if (parsed && Array.isArray(parsed.worldbookOperations) && parsed.worldbookOperations.length > 0) {
      const checkedBooks = Array.from(new Set((Array.isArray(wbItems) ? wbItems : []).map((w) => w?.book).filter(Boolean)));
      const fallbackBook = checkedBooks.length === 1
        ? checkedBooks[0]
        : (typeof getActiveTaopiTargetBook === 'function' ? getActiveTaopiTargetBook() : '');
      if (typeof validateOperations === 'function') {
        try {
          const vList = await validateOperations(parsed.worldbookOperations, fallbackBook, {
            enforceUniqueCtag: false,
            enforceTopCtagInAppearance: true,
            cardName: curCardInfo?.name || '',
          });
          for (const item of (Array.isArray(vList) ? vList : [])) {
            if (!item || typeof item !== 'object') continue;
            const itemWarnings = Array.isArray(item._warnings) ? item._warnings : (Array.isArray(item.warnings) ? item.warnings : []);
            const itemErrors = Array.isArray(item._errors) ? item._errors : (Array.isArray(item.errors) ? item.errors : []);
            const hasHardErr = Boolean(item._hasHardError || item._hardError || item.hasHardError);
            const normOp = {
              ...(item || {}),
              book: item.book || fallbackBook,
              action: item.action || 'create',
              _warnings: itemWarnings,
              _errors: itemErrors,
              _hardError: hasHardErr,
              _hasHardError: hasHardErr,
            };
            if (hasHardErr || itemErrors.length > 0) {
              blockedWbOps.push({ op: normOp, reason: itemErrors.join('；') || '校验未通过' });
            } else {
              validWbOps.push(normOp);
            }
          }
        } catch {
          validWbOps = parsed.worldbookOperations.map((op) => ({ ...op, book: op.book || fallbackBook, _warnings: [], _errors: [] }));
        }
      } else {
        validWbOps = parsed.worldbookOperations.map((op) => ({ ...op, book: op.book || fallbackBook, _warnings: [], _errors: [] }));
      }
    }
    // 跨轮补丁池：本轮文件篮已启用附件优先 + 历史保活附件兜底（已按文件名去重）
    const effectiveAttPool = [];
    const seenAttNames = new Set();
    for (const a of (Array.isArray(attachments) ? attachments : [])) {
      if (!a || !a.name) continue;
      seenAttNames.add(a.name);
      effectiveAttPool.push(a);
    }
    for (const [name, a] of aliveHistAttMap.entries()) {
      if (!seenAttNames.has(name)) {
        seenAttNames.add(name);
        effectiveAttPool.push(a);
      }
    }
    let validRxOps = [];
    let blockedRxOps = [];
    if (parsed) {
      const assetInputs = [];
      for (const op of (Array.isArray(parsed.regexOperations) ? parsed.regexOperations : [])) {
        if (op && typeof op === 'object') assetInputs.push({ op, kind: 'regex' });
      }
      for (const op of (Array.isArray(parsed.scriptOperations) ? parsed.scriptOperations : [])) {
        if (op && typeof op === 'object') assetInputs.push({ op, kind: 'script' });
      }
      for (const op of (Array.isArray(parsed.globalOperations) ? parsed.globalOperations : [])) {
        if (!op || typeof op !== 'object') continue;
        const tgt = String(op.target || '').toLowerCase();
        assetInputs.push({ op: { ...op, scope: 'global', target: tgt }, kind: /script/.test(tgt) || op.content !== undefined ? 'script' : 'regex' });
      }
      if (Array.isArray(parsed.cardOperations) && parsed.cardOperations.length > 0 && typeof validateCardOperations === 'function') {
        const fieldRaw = parsed.cardOperations.filter((o) => o && String(o.target || '').toLowerCase() === 'field');
        const vCardField = validateCardOperations(fieldRaw);
        for (const item of vCardField) {
          if (item._errors.length > 0) {
            blockedRxOps.push({ op: item, reason: item._errors.join('；') });
            continue;
          }
          validRxOps.push({
            ...item,
            kind: 'field',
            assetKind: 'field',
            scope: 'card',
            _selected: true,
          });
        }
      }
      for (const { op, kind } of assetInputs) {
        const act = String(op.action || 'create').toLowerCase();
        if (act === 'delete') {
          blockedRxOps.push({ op, reason: '安全红线：工坊禁止删除任何资产，请到酒馆原生界面手动删除；需要停用请用 toggle' });
          continue;
        }
        if (!['create', 'update', 'replace', 'patch', 'toggle', 'add'].includes(act)) {
          blockedRxOps.push({ op, reason: '不支持的资产操作动作：' + act });
          continue;
        }
        const scope = String(op.scope || 'card').toLowerCase();
        if (!['card', 'preset', 'global'].includes(scope)) {
          blockedRxOps.push({ op, reason: '不支持的资产范围：' + scope });
          continue;
        }
        const action = act === 'add' ? 'create' : act;
        if (kind === 'regex') {
          const sn = String(op.scriptName || op.name || '').trim();
          if (action === 'create' || action === 'update' || action === 'replace') {
            if (!sn || !String(op.findRegex || '').trim()) {
              blockedRxOps.push({ op, reason: '正则新建/更新缺少 scriptName 或 findRegex' });
              continue;
            }
          } else if (action === 'patch') {
            if (!Array.isArray(op.patches) || op.patches.length === 0) {
              blockedRxOps.push({ op, reason: '正则 patch 缺少 patches 数组' });
              continue;
            }
          } else if (action === 'toggle' && !sn && !String(op.id || '').trim()) {
            blockedRxOps.push({ op, reason: '正则 toggle 缺少 id 或 scriptName' });
            continue;
          }
          if (op.findRegex && typeof testRegexSyntax === 'function') {
            const rxErr = testRegexSyntax(op.findRegex);
            if (rxErr) { blockedRxOps.push({ op, reason: rxErr }); continue; }
          }
          if (String(op.replaceString || '') && typeof checkDangerousCode === 'function') {
            const d = checkDangerousCode(String(op.replaceString || ''));
            if (d) { blockedRxOps.push({ op, reason: d }); continue; }
          }
          validRxOps.push({
            ...op,
            kind: 'regex',
            assetKind: 'regex',
            scope,
            action,
            scriptName: sn || String(op.scriptName || op.name || '').trim(),
            findRegex: String(op.findRegex ?? ''),
            replaceString: String(op.replaceString ?? ''),
            placement: Array.isArray(op.placement) && op.placement.length > 0 ? op.placement : (op.placement !== undefined ? op.placement : undefined),
            disabled: op.disabled !== undefined ? Boolean(op.disabled) : undefined,
            enabled: op.enabled !== undefined ? Boolean(op.enabled) : undefined,
            markdownOnly: op.markdownOnly !== undefined ? Boolean(op.markdownOnly) : undefined,
            promptOnly: op.promptOnly !== undefined ? Boolean(op.promptOnly) : undefined,
            runOnEdit: op.runOnEdit !== undefined ? Boolean(op.runOnEdit) : undefined,
            _selected: true,
          });
        } else {
          const sn = String(op.name || op.scriptName || '').trim();
          if (action === 'create' || action === 'update' || action === 'replace') {
            if (!sn || typeof op.content !== 'string') {
              blockedRxOps.push({ op, reason: '脚本新建/更新缺少 name 或 content' });
              continue;
            }
          } else if (action === 'patch') {
            if (!Array.isArray(op.patches) || op.patches.length === 0) {
              blockedRxOps.push({ op, reason: '脚本 patch 缺少 patches 数组' });
              continue;
            }
          } else if (action === 'toggle' && !sn && !String(op.id || '').trim()) {
            blockedRxOps.push({ op, reason: '脚本 toggle 缺少 id 或 name' });
            continue;
          }
          if (String(op.content || '') && typeof testJsSyntax === 'function') {
            const jsErr = testJsSyntax(String(op.content || ''));
            if (jsErr) { blockedRxOps.push({ op, reason: jsErr }); continue; }
          }
          if (String(op.content || '') && typeof checkDangerousCode === 'function') {
            const d = checkDangerousCode(String(op.content || ''));
            if (d) { blockedRxOps.push({ op, reason: d }); continue; }
          }
          validRxOps.push({
            ...op,
            kind: 'script',
            assetKind: 'script',
            scope,
            action,
            name: sn || String(op.name || op.scriptName || '').trim(),
            content: typeof op.content === 'string' ? op.content : op.content,
            _selected: true,
          });
        }
      }
    }
    const generatedFiles = parsed && Array.isArray(parsed.fileOperations) && parsed.fileOperations.length > 0
      ? applyFileOperations(effectiveAttPool, parsed.fileOperations)
      : [];

    const speakerMeta = lockedSpeakerMeta;
    const hasAnyPresetOps = validOps.length > 0
      || validWbOps.length > 0
      || validRxOps.length > 0
      || generatedFiles.length > 0
      || Boolean(parsed && (parsed.presetOperations?.length || parsed.worldbookOperations?.length || parsed.regexOperations?.length || parsed.scriptOperations?.length || parsed.globalOperations?.length || parsed.cardOperations?.length || parsed.fileOperations?.length));
    const presetRoutedWork = Boolean(routeDec?.casualActive && routeDec.mode === 'work');
    const isPureChatPreset = selfCasualRoute || (!hasAnyPresetOps && (usedCasualModel || (!looksLikePresetWork && !presetRoutedWork)));
    try {
      if (typeof MKW_Personas !== 'undefined' && MKW_Personas.isEnabled() && speakerMeta?.id && speakerMeta.id !== 'tool') {
        MKW_Personas.recordPersonaInteraction(speakerMeta.id, { isWork: !isPureChatPreset, userText: cleanText });
        const cleanRep = String(parsed?.summary || stripPresetCot(reply) || '').trim();
        if (isPureChatPreset && cleanText && typeof appendPersonaMemory === 'function') {
          if (cleanRep) {
            const nowEndTs = Date.now();
            await appendPersonaMemory(speakerMeta.id, [
              { ts: nowEndTs - 500, role: 'user', text: cleanText, cardName: curCardInfo?.name || '', dept: 'preset' },
              { ts: nowEndTs, role: 'assistant', text: cleanRep, cardName: curCardInfo?.name || '', dept: 'preset' },
            ]).catch(() => {});
          }
        } else if (!isPureChatPreset && typeof appendPersonaWorkHighlight === 'function') {
          const whText = String(parsed?.summary || cleanText || cleanRep || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          if (whText) {
            appendPersonaWorkHighlight(speakerMeta.id, {
              ts: Date.now(),
              cardName: curCardInfo?.name || '',
              dept: 'preset',
              text: whText,
            }).catch(() => {});
          }
        }
      }
      if (typeof MKW_BackstageLedger !== 'undefined') {
        const replyDigest = String(parsed?.summary || stripPresetCot(reply) || '').replace(/\s+/g, ' ').trim();
        MKW_BackstageLedger.updateRoomSnapshot({
          dept: 'preset',
          cardKey: 'global',
          cardName: curCardInfo?.name || '',
          actor: speakerMeta.name,
          lastUser: isPureChatPreset ? '（与同事私下闲聊）' : cleanText,
          lastReply: isPureChatPreset ? '与老板闲聊了一会儿' : replyDigest,
        });
        if (generatedFiles.length > 0) {
          const names = generatedFiles.map((g) => g.outputName).slice(0, 2).join('、');
          MKW_BackstageLedger.record({
            dept: 'preset',
            actor: speakerMeta.name,
            cardName: curCardInfo?.name || '',
            summary: `处理文件篮并生成《${names}》`,
          });
        }
      }
    } catch {}

    if (typeof extractEscalateWorkDirective === 'function') {
      reply = extractEscalateWorkDirective(reply).cleanText;
    }
    if (typeof extractRouteCasualDirective === 'function') {
      reply = extractRouteCasualDirective(reply).cleanText;
    }
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.stripInternalMetaInstructions === 'function') {
      reply = MKW_Personas.stripInternalMetaInstructions(reply);
    }
    const hasOwnWorkPreset = Boolean(hasAnyPresetOps || (Array.isArray(toolTrace) && toolTrace.length > 0));
    const explicitCrossPreset = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isExplicitCrossDeptRequest === 'function'
      ? MKW_Personas.isExplicitCrossDeptRequest('preset', cleanText)
      : false;
    if (hasOwnWorkPreset && !explicitCrossPreset && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
      reply = MKW_Personas.parseHandoffDirective(reply).cleanText;
    }
    if (!selfCasualRoute && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.buildLocalHandoffFallback === 'function') {
      const localHandoff = MKW_Personas.buildLocalHandoffFallback('preset', cleanText, String(reply || ''), { hasOwnWork: hasOwnWorkPreset });
      if (localHandoff) reply = String(reply || '') + localHandoff;
    }
    // 工作完成后自动消费本次注入的后台简报/记录，避免重复注入；闲聊或失败不消费
    try {
      if (!usedCasualModel && !isPureChatPreset && presetPromptContext
        && typeof MKW_StudioWorkspace !== 'undefined'
        && typeof MKW_StudioWorkspace.consumePromptContext === 'function') {
        MKW_StudioWorkspace.consumePromptContext(presetPromptContext);
      }
    } catch {}
    return {
      presetName: curPresetName,
      reply,
      parsed,
      validOps,
      blockedOps,
      validWbOps,
      blockedWbOps,
      validRxOps,
      blockedRxOps,
      generatedFiles,
      speaker: speakerMeta,
      isPureChat: isPureChatPreset,
      routeKind: (usedCasualModel || selfCasualRoute) ? 'casual' : 'work',
      selfCheckCasual: selfCasualRoute,
      borrowWorkModelForVision: Boolean(routeDec?.borrowWorkModelForVision),
      basketIndexMode: Boolean(anyCatalogAttachment && businessToolDefs.length > 0),
      toolTrace,
      apiRequestCount,
      toolFallbackNote,
      sourceWbRefs: (Array.isArray(wbItems) ? wbItems : []).map((w) => ({ book: w.book, uid: w.uid, name: w.name })),
    };
  }

  async function runPresetAiTurn(args = {}) {
    const first = await runPresetAiTurnOnce(args);
    if (first && first.__escalateToWork) {
      return await runPresetAiTurnOnce({ ...args, forceWorkRoute: true });
    }
    return first;
  }

  async function disableWorldbookEntries(wbRefs = []) {
    const refs = Array.isArray(wbRefs)
      ? wbRefs.filter((r) => r && r.book && r.uid !== undefined && r.uid !== null && String(r.uid).trim() !== '' && Number.isFinite(Number(r.uid)))
      : [];
    if (refs.length === 0) return { ok: false, count: 0, failedBooks: [], reason: '没有可关闭的世界书条目' };
    const byBook = new Map();
    refs.forEach((r) => {
      const uidNum = Number(r.uid);
      if (!Number.isFinite(uidNum)) return;
      if (!byBook.has(r.book)) byBook.set(r.book, new Set());
      byBook.get(r.book).add(uidNum);
    });
    let closedCount = 0;
    let touchedBooks = [];
    const failedBooks = [];
    let allHostManaged = true;
    let allEditorHandled = true;
    for (const [bookName, uidSet] of byBook.entries()) {
      let data = null;
      try {
        data = await loadWorldbookData(bookName);
      } catch (err) {
        failedBooks.push(bookName);
        console.warn('[幕后工坊·PresetAi] 读取世界书失败:', bookName, err?.message || err);
        continue;
      }
      if (!data || !data.entries) {
        failedBooks.push(bookName);
        continue;
      }
      let changed = false;
      let bookClosedCount = 0;
      Object.values(data.entries).forEach((e) => {
        if (e && uidSet.has(Number(e.uid)) && !e.disable) {
          e.disable = true;
          bookClosedCount++;
          changed = true;
        }
      });
      if (changed) {
        try {
          const saved = await saveWorldbookData(bookName, data);
          if (!saved) {
            failedBooks.push(bookName);
            continue;
          }
          closedCount += bookClosedCount;
          const wm = typeof getLastWorldbookWriteMeta === 'function' ? getLastWorldbookWriteMeta() : { hostManaged: false, editorHandledByHost: false };
          if (!wm.hostManaged) allHostManaged = false;
          if (!wm.editorHandledByHost) allEditorHandled = false;
          touchedBooks.push(bookName);
        } catch (err) {
          failedBooks.push(bookName);
          console.warn('[幕后工坊·PresetAi] 保存世界书失败:', bookName, err?.message || err);
        }
      }
    }
    if (touchedBooks.length > 0) {
      try {
        const refreshed = await refreshHostWorldbookUI(touchedBooks, true, {
          skipWorldInfoList: true,
          skipEditorReload: allEditorHandled,
          skipEventEmit: allHostManaged,
        });
        if (refreshed === false) {
          touchedBooks.forEach((b) => { if (!failedBooks.includes(b)) failedBooks.push(b); });
        }
      } catch (err) {
        console.warn('[幕后工坊·PresetAi] 刷新宿主世界书UI失败:', err?.message || err);
        touchedBooks.forEach((b) => { if (!failedBooks.includes(b)) failedBooks.push(b); });
      }
    }
    return { ok: failedBooks.length === 0, count: closedCount, failedBooks };
  }


  // 纯静默读取酒馆已安装的其他预设（绝不调用 selectPreset / getPresetSettings，避免酒馆弹出“加载某预设”提示）
  async function readInstalledPresetSilently(presetName) {
    const name = String(presetName || '').trim();
    if (!name) return { ok: false, name: '', entries: [], reason: '预设名称为空' };
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const pm = ctx?.getPresetManager?.('openai') || null;

    // 1. 纯内存数组直读（零副作用、零事件、零弹窗）
    try {
      const list = pm?.getPresetList?.();
      const presetsArr = list?.presets;
      const names = list?.preset_names;
      let raw = null;
      let idx = -1;
      if (Array.isArray(names)) idx = names.indexOf(name);
      else if (names && typeof names === 'object' && name in names) idx = names[name];
      if (idx !== -1 && presetsArr && presetsArr[idx] && Array.isArray(presetsArr[idx].prompts)) {
        raw = presetsArr[idx];
      } else if (presetsArr && typeof presetsArr === 'object' && presetsArr[name]?.prompts) {
        raw = presetsArr[name];
      }
      if (raw) {
        const parsed = parseExternalPresetJson(JSON.stringify(raw), name);
        if (parsed.ok) return parsed;
      }
    } catch {}

    // 1b. pm.getCompletionPresetByName（只读按名取，不切换预设）
    try {
      if (pm && typeof pm.getCompletionPresetByName === 'function') {
        const data = pm.getCompletionPresetByName(name);
        if (data && Array.isArray(data.prompts)) {
          const parsed = parseExternalPresetJson(JSON.stringify(data), name);
          if (parsed.ok) return parsed;
        }
      }
    } catch {}

    // 1c. 当前激活预设：直接读取酒馆内存中的 prompts（纯只读，与 active 状态一致）
    try {
      const activeOai = ctx?.chatCompletionSettings || topWin?.oai_settings || null;
      let activeName = '';
      try { activeName = String(pm?.getSelectedPresetName?.() || ''); } catch {}
      if (!activeName) activeName = String(activeOai?.preset_settings_openai || activeOai?.preset_name || '');
      if (activeOai && Array.isArray(activeOai.prompts) && activeName && activeName === name) {
        const parsed = parseExternalPresetJson(JSON.stringify(activeOai), name);
        if (parsed.ok) return parsed;
      }
    } catch {}

    // 1d. TavernHelper.getPreset（壳子暴露的只读读取接口）
    try {
      const th = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
      if (th && typeof th.getPreset === 'function') {
        const data = th.getPreset(name);
        if (data && Array.isArray(data.prompts)) {
          const parsed = parseExternalPresetJson(JSON.stringify(data), name);
          if (parsed.ok) return parsed;
        }
      }
    } catch {}

    // 2. 纯只读后端 HTTP 拉取兜底（同样不触碰酒馆当前预设状态与弹窗）
    try {
      const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
      if (fetcher) {
        const headers = { 'Content-Type': 'application/json' };
        try {
          const extra = ctx?.getRequestHeaders?.() || topWin?.getRequestHeaders?.();
          if (extra && typeof extra === 'object') Object.assign(headers, extra);
        } catch {}
        const resp = await fetcher('/api/presets/get', {
          method: 'POST',
          headers,
          body: JSON.stringify({ name, apiId: 'openai' }),
        });
        if (resp && resp.ok) {
          const json = await resp.json();
          const data = json?.preset || json;
          if (data && Array.isArray(data.prompts)) {
            const parsed = parseExternalPresetJson(JSON.stringify(data), name);
            if (parsed.ok) return parsed;
          }
        }
      }
    } catch {}

    return { ok: false, name, entries: [], reason: `未能静默读取预设《${name}》，可导出 JSON 后本地导入` };
  }

  // 纯内存草稿模拟器：将 AI 补丁或手动编辑暂存到预设工作台本地草稿（绝不触发酒馆保存/重载）
  function applyOpsToDraftEntries(baseEntries = [], ops = []) {
    const list = (Array.isArray(baseEntries) ? baseEntries : []).map((e) => ({ ...e }));
    let appliedCount = 0;
    const patchMisses = [];

    for (const op of (Array.isArray(ops) ? ops : [])) {
      const action = String(op?.action || '').trim().toLowerCase();
      if (action === 'add') {
        const newId = String(op.id || `mkw_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
        if (isSystemAnchor(newId) || list.some((x) => String(x.id) === newId)) continue;
        const entry = {
          id: newId,
          name: String(op.name || 'AI 新增条目').trim(),
          role: ['system', 'user', 'assistant'].includes(op.role) ? op.role : 'system',
          content: String(op.content || ''),
          enabled: op.enabled !== false,
          injection_position: op.injection_position !== undefined ? Number(op.injection_position) : 0,
          injection_depth: op.injection_depth !== undefined ? Number(op.injection_depth) : 4,
          injection_order: op.injection_order !== undefined ? Number(op.injection_order) : 100,
          _dirty: true,
        };
        const anchorId = op.anchorId || op.afterId || op.beforeId || '';
        const pos = String(op.insertMode || op.position || (op.afterId ? 'after' : (op.beforeId ? 'before' : 'bottom'))).toLowerCase();
        if (pos === 'top') {
          list.unshift(entry);
        } else if ((pos === 'before' || pos === 'after') && anchorId) {
          const idx = list.findIndex((x) => String(x.id) === String(anchorId));
          if (idx !== -1) list.splice(pos === 'before' ? idx : idx + 1, 0, entry);
          else list.push(entry);
        } else {
          list.push(entry);
        }
        appliedCount++;
      } else if (action === 'toggle') {
        const target = list.find((x) => String(x.id) === String(op.id));
        if (target && !isSystemAnchor(op.id) && !target.marker) {
          target.enabled = Boolean(op.enabled);
          target._dirty = true;
          appliedCount++;
        }
      } else if (action === 'update') {
        const target = list.find((x) => String(x.id) === String(op.id));
        if (target && !isMarkerOnlyAnchor(op.id) && !target.marker) {
          if (op.name !== undefined) target.name = String(op.name);
          if (op.role !== undefined && ['system', 'user', 'assistant'].includes(op.role)) target.role = op.role;
          if (op.content !== undefined) target.content = String(op.content);
          if (op.enabled !== undefined && !isSystemAnchor(op.id)) target.enabled = Boolean(op.enabled);
          if (op.injection_position !== undefined) target.injection_position = Number(op.injection_position);
          if (op.injection_depth !== undefined) target.injection_depth = Number(op.injection_depth);
          target._dirty = true;
          appliedCount++;
        }
      } else if (action === 'patch') {
        const target = list.find((x) => String(x.id) === String(op.id));
        if (target && !isMarkerOnlyAnchor(op.id) && !target.marker) {
          const patchList = Array.isArray(op.patches) && op.patches.length > 0
            ? op.patches
            : ((op.find !== undefined || op.append !== undefined || op.prepend !== undefined)
              ? [{ find: op.find ?? '', replace: op.replace ?? '', append: op.append, prepend: op.prepend }]
              : []);
          if (patchList.length === 0) {
            patchMisses.push(target.name || op.id);
          } else {
            let hitAny = false;
            for (const pt of patchList) {
              if (!pt || typeof pt !== 'object') continue;
              if (typeof applyTolerantTextPatch === 'function') {
                const res = applyTolerantTextPatch(String(target.content || ''), pt);
                if (res?.hit) {
                  target.content = res.text;
                  target._dirty = true;
                  hitAny = true;
                } else {
                  patchMisses.push(target.name || op.id);
                }
              } else {
                const findStr = String(pt.find || '');
                const repStr = String(pt.replace ?? '');
                if (findStr && String(target.content || '').includes(findStr)) {
                  target.content = String(target.content).replace(findStr, repStr);
                  target._dirty = true;
                  hitAny = true;
                } else {
                  patchMisses.push(target.name || op.id);
                }
              }
            }
            if (op.name !== undefined) {
              target.name = String(op.name);
              target._dirty = true;
              hitAny = true;
            }
            if (hitAny) appliedCount++;
          }
        }
      } else if (action === 'move') {
        const idx = list.findIndex((x) => String(x.id) === String(op.id));
        if (idx !== -1) {
          const [item] = list.splice(idx, 1);
          item._dirty = true;
          const anchorId = op.anchorId || op.afterId || op.beforeId || '';
          const pos = String(op.insertMode || op.position || (op.afterId ? 'after' : (op.beforeId ? 'before' : 'top'))).toLowerCase();
          if (pos === 'top') list.unshift(item);
          else if (pos === 'bottom') list.push(item);
          else if ((pos === 'before' || pos === 'after') && anchorId) {
            const aIdx = list.findIndex((x) => String(x.id) === String(anchorId));
            if (aIdx !== -1) list.splice(pos === 'before' ? aIdx : aIdx + 1, 0, item);
            else list.push(item);
          } else {
            list.push(item);
          }
          appliedCount++;
        }
      } else if (action === 'delete') {
        patchMisses.push('已禁止删除预设条目，请到酒馆原生界面手动删除；可改用 toggle 停用');
      }
    }

    return { entries: list, appliedCount, patchMisses };
  }


  function estimateTokens(text) {
    if (typeof estimateAttachmentTokens === 'function') return estimateAttachmentTokens(text);
    const s = String(text || '');
    if (!s) return 0;
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) cjk++;
    }
    const other = s.length - cjk;
    return Math.max(1, Math.round(cjk * 1.15 + other / 3.2));
  }

  function makeModifiedFilename(name) {
    const clean = String(name || 'modified.json').trim() || 'modified.json';
    const dot = clean.lastIndexOf('.');
    if (dot > 0) return `${clean.slice(0, dot)}_已修改${clean.slice(dot)}`;
    return `${clean}_已修改`;
  }

  function computeCompactLineDiff(beforeText = '', afterText = '', maxLines = 80) {
    const a = String(beforeText || '').split(/\r?\n/);
    const b = String(afterText || '').split(/\r?\n/);
    const aSet = new Set(a);
    const bSet = new Set(b);
    const out = [];
    let removed = 0;
    let added = 0;
    for (let i = 0; i < a.length; i++) {
      if (!bSet.has(a[i])) {
        removed++;
        if (out.length < maxLines) out.push({ type: 'del', text: a[i] });
      }
    }
    for (let i = 0; i < b.length; i++) {
      if (!aSet.has(b[i])) {
        added++;
        if (out.length < maxLines) out.push({ type: 'add', text: b[i] });
      }
    }
    if (out.length === 0 && beforeText !== afterText) {
      out.push({ type: 'del', text: String(beforeText || '').slice(0, 300) });
      out.push({ type: 'add', text: String(afterText || '').slice(0, 300) });
    }
    return { lines: out, removed, added, truncated: (removed + added) > out.length };
  }

  function extractPresetRegexNames(obj) {
    const names = [];
    const seen = new Set();
    const pushList = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const r of arr) {
        const nm = String(r?.scriptName || r?.name || r?.id || '').trim();
        if (nm && !seen.has(nm)) { seen.add(nm); names.push(nm); }
      }
    };
    pushList(obj?.extensions?.SPreset?.RegexBinding?.regexes);
    pushList(obj?.extensions?.regex_scripts);
    return names;
  }

  function buildFileDiffSummary(beforeContent = '', afterContent = '', isJson = false, maxLines = 0) {
    const entryLineLimit = maxLines > 0 ? maxLines : 80;
    const textLineLimit = maxLines > 0 ? maxLines : 300;
    const beforeStr = String(beforeContent || '');
    const afterStr = String(afterContent || '');
    const changed = beforeStr !== afterStr;
    const base = {
      kind: 'text',
      changed,
      beforeLen: beforeStr.length,
      afterLen: afterStr.length,
    };
    if (!changed) return base;

    if (isJson && beforeStr.trim() && afterStr.trim()) {
      try {
        const bObj = JSON.parse(beforeStr);
        const aObj = JSON.parse(afterStr);
        const bDet = detectPresetSchema(bObj);
        const aDet = detectPresetSchema(aObj);
        if (bDet.ok && aDet.ok) {
          const keyOf = (p, idx) => {
            if (!p || typeof p !== 'object') return `idx_${idx}`;
            const rawId = (p.identifier !== undefined && p.identifier !== null && String(p.identifier).trim() !== '')
              ? p.identifier
              : ((p.id !== undefined && p.id !== null && String(p.id).trim() !== '') ? p.id : '');
            return String(rawId || p.name || `idx_${idx}`);
          };
          const bList = bDet.objs || bDet.entries.filter(isPresetPlainObject);
          const aList = aDet.objs || aDet.entries.filter(isPresetPlainObject);
          const bMap = new Map();
          bList.forEach((p, idx) => bMap.set(keyOf(p, idx), p));
          const aMap = new Map();
          aList.forEach((p, idx) => aMap.set(keyOf(p, idx), p));

          const added = [];
          const deleted = [];
          const modified = [];

          aList.forEach((p, idx) => {
            const k = keyOf(p, idx);
            if (!bMap.has(k)) {
              added.push({
                id: k,
                name: String(p?.name || k),
                role: String(p?.role || 'system'),
                enabled: p?.enabled !== false,
                content: String(p?.content || ''),
              });
            } else {
              const oldP = bMap.get(k);
              const bName = String(oldP?.name || '');
              const aName = String(p?.name || '');
              const bRole = String(oldP?.role || 'system');
              const aRole = String(p?.role || 'system');
              const bEn = oldP?.enabled !== false;
              const aEn = p?.enabled !== false;
              const bTxt = String(oldP?.content || '');
              const aTxt = String(p?.content || '');
              if (bName !== aName || bRole !== aRole || bEn !== aEn || bTxt !== aTxt) {
                modified.push({
                  id: k,
                  name: aName || k,
                  beforeName: bName,
                  beforeRole: bRole,
                  afterRole: aRole,
                  beforeEnabled: bEn,
                  afterEnabled: aEn,
                  beforeLen: bTxt.length,
                  afterLen: aTxt.length,
                  contentChanged: bTxt !== aTxt,
                  lineDiff: bTxt !== aTxt ? computeCompactLineDiff(bTxt, aTxt, entryLineLimit) : null,
                });
              }
            }
          });

          bList.forEach((p, idx) => {
            const k = keyOf(p, idx);
            if (!aMap.has(k)) {
              deleted.push({
                id: k,
                name: String(p?.name || k),
                role: String(p?.role || 'system'),
              });
            }
          });

          const bRegex = new Set(extractPresetRegexNames(bObj));
          const aRegex = new Set(extractPresetRegexNames(aObj));
          const regexAdded = [...aRegex].filter((n) => !bRegex.has(n));
          const regexDeleted = [...bRegex].filter((n) => !aRegex.has(n));
          const bNameRaw = String(bDet.name || bObj?.name || '');
          const aNameRaw = String(aDet.name || aObj?.name || '');
          const presetNameChanged = bNameRaw !== aNameRaw
            ? { before: bNameRaw, after: aNameRaw }
            : null;

          return {
            kind: 'preset',
            changed: true,
            beforeLen: beforeStr.length,
            afterLen: afterStr.length,
            schemaKind: aDet.kind,
            schemaPath: aDet.path,
            added,
            deleted,
            modified,
            regexAdded,
            regexDeleted,
            presetNameChanged,
          };
        }
      } catch {
        // 非标准预设 JSON，降级走文本 diff
      }
    }

    return {
      ...base,
      lineDiff: computeCompactLineDiff(beforeStr, afterStr, textLineLimit),
    };
  }

  function applyPresetOpsToJsonObj(obj, opsList = []) {
    if (!obj || typeof obj !== 'object') throw new Error('目标文件不是有效 JSON 对象');
    const det = detectPresetSchema(obj);
    if (!det.ok) throw new Error(det.reason || '未识别到预设条目容器（支持 prompts/entries 数组或「预设名.entries」结构）');
    if (det.rootIsArray) throw new Error('条目前提容器为纯数组根，暂不支持结构化预设操作，请改用文本补丁');
    const container = det.container;
    const isMap = Boolean(det.isMap);
    const idField = det.idField || (det.kind === 'entries' ? 'id' : 'identifier');
    const entryKeyOf = (p) => {
      if (!p || typeof p !== 'object') return '';
      const v = idField === 'id' ? (p.id ?? p.identifier) : (p.identifier ?? p.id);
      return String(v ?? '').trim();
    };
    const prompts = det.entries || [];
    const orderBlocks = det.kind === 'prompts' && Array.isArray(obj.prompt_order)
      ? obj.prompt_order.filter((b) => b && Array.isArray(b.order))
      : [];
    const mapMeta = det.mapKeyByEntry || null;

    let appliedCount = 0;
    const misses = [];

    const resolvePromptIdx = (key) => {
      const clean = String(key || '').trim();
      if (!clean) return -1;
      let idx = prompts.findIndex((p) => entryKeyOf(p) === clean);
      if (idx >= 0) return idx;
      idx = prompts.findIndex((p) => String(p?.name || '').trim() === clean);
      return idx;
    };

    const resolveAnchorId = (key) => {
      const idx = resolvePromptIdx(key);
      if (idx >= 0) return entryKeyOf(prompts[idx]);
      return String(key || '').trim();
    };

    const insertIntoOrderBlocks = (identifier, enabled, posMode, anchorId) => {
      for (const blk of orderBlocks) {
        blk.order = blk.order.filter((o) => String(o?.identifier || '') !== identifier);
        const item = { identifier, enabled: Boolean(enabled) };
        if (posMode === 'top') {
          blk.order.unshift(item);
        } else if ((posMode === 'after' || posMode === 'before') && anchorId) {
          const aIdx = blk.order.findIndex((o) => String(o?.identifier || '') === anchorId);
          if (aIdx >= 0) blk.order.splice(posMode === 'after' ? aIdx + 1 : aIdx, 0, item);
          else blk.order.push(item);
        } else {
          blk.order.push(item);
        }
      }
    };

    const makeUuid = () => `mkw_rx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const finalizeMap = () => {
      if (!isMap || !container || typeof container !== 'object') return;
      const next = {};
      const used = new Set();
      let seq = 0;
      prompts.forEach((p) => {
        if (!p || typeof p !== 'object') return;
        let key = mapMeta && mapMeta.get(p);
        if (!key) key = entryKeyOf(p) || `mkw_p_${Date.now().toString(36)}_${seq++}`;
        if (used.has(key)) {
          let n = 1;
          while (used.has(`${key}_${n}`)) n++;
          key = `${key}_${n}`;
        }
        used.add(key);
        next[key] = p;
      });
      for (const k of Object.keys(container)) delete container[k];
      Object.assign(container, next);
    };

    for (let i = 0; i < opsList.length; i++) {
      const raw = opsList[i];
      if (!raw || typeof raw !== 'object') continue;
      const act = String(raw.action || '').trim().toLowerCase();
      const targetKey = String(raw.id || raw.identifier || raw.targetId || raw.name || '').trim();
      if (act === 'add' || act === 'create') {
        const id = String(raw.id || raw.identifier || `mkw_p_${Date.now().toString(36)}_${i}`).trim();
        const role = ['system', 'user', 'assistant'].includes(String(raw.role || '').toLowerCase())
          ? String(raw.role).toLowerCase()
          : 'system';
        const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : true;
        let entry;
        if (det.kind === 'entries') {
          entry = {
            id,
            name: String(raw.name || id).trim(),
            role,
            enabled,
            content: String(raw.content ?? ''),
            triggerMode: String(raw.triggerMode || 'always').trim() || 'always',
            triggerWords: raw.triggerWords !== undefined ? String(raw.triggerWords) : '',
            andTriggerWords: raw.andTriggerWords !== undefined ? String(raw.andTriggerWords) : '',
          };
        } else {
          entry = {
            identifier: id,
            name: String(raw.name || id).trim(),
            role,
            enabled,
            content: String(raw.content ?? ''),
            injection_position: Number.isFinite(Number(raw.injection_position)) ? Number(raw.injection_position) : 0,
            injection_depth: Number.isFinite(Number(raw.injection_depth)) ? Number(raw.injection_depth) : 4,
            injection_order: Number.isFinite(Number(raw.injection_order)) ? Number(raw.injection_order) : 100,
            marker: false,
            system_prompt: false,
            forbid_overrides: false,
          };
        }
        const anchorRaw = raw.afterId || raw.beforeId || raw.anchorId || '';
        let posMode = raw.afterId ? 'after' : (raw.beforeId ? 'before' : String(raw.position || raw.insertMode || 'bottom').toLowerCase());
        let anchorId = resolveAnchorId(anchorRaw);
        if (!anchorRaw && !raw.position && !raw.insertMode) {
          const autoAnchor = findSimilarPresetAnchor_(entry, prompts.filter((p) => entryKeyOf(p) !== id));
          if (autoAnchor) {
            posMode = 'after';
            anchorId = resolveAnchorId(entryKeyOf(autoAnchor) || String(autoAnchor.name || ''));
          }
        }

        const existingIdx = prompts.findIndex((p) => entryKeyOf(p) === id);
        if (existingIdx >= 0) prompts.splice(existingIdx, 1);

        if (posMode === 'top') {
          prompts.unshift(entry);
        } else if ((posMode === 'after' || posMode === 'before') && anchorId) {
          const aIdx = prompts.findIndex((p) => entryKeyOf(p) === anchorId);
          if (aIdx >= 0) prompts.splice(posMode === 'after' ? aIdx + 1 : aIdx, 0, entry);
          else prompts.push(entry);
        } else {
          prompts.push(entry);
        }
        insertIntoOrderBlocks(id, enabled, posMode, anchorId);
        appliedCount++;
      } else if (act === 'update') {
        const idx = resolvePromptIdx(targetKey);
        if (idx < 0) { misses.push(`update 未找到条目: ${targetKey}`); continue; }
        const t = prompts[idx];
        if (raw.name !== undefined) t.name = String(raw.name);
        if (raw.role !== undefined && ['system', 'user', 'assistant'].includes(String(raw.role).toLowerCase())) {
          t.role = String(raw.role).toLowerCase();
        }
        if (raw.content !== undefined) t.content = String(raw.content);
        if (raw.triggerMode !== undefined) t.triggerMode = String(raw.triggerMode);
        if (raw.triggerWords !== undefined) t.triggerWords = String(raw.triggerWords);
        if (raw.andTriggerWords !== undefined) t.andTriggerWords = String(raw.andTriggerWords);
        if (raw.enabled !== undefined) {
          t.enabled = Boolean(raw.enabled);
          for (const blk of orderBlocks) {
            const ord = blk.order.find((o) => String(o?.identifier || '') === entryKeyOf(t));
            if (ord) ord.enabled = t.enabled;
          }
        }
        if (Number.isFinite(Number(raw.injection_position))) t.injection_position = Number(raw.injection_position);
        if (Number.isFinite(Number(raw.injection_depth))) t.injection_depth = Number(raw.injection_depth);
        if (Number.isFinite(Number(raw.injection_order))) t.injection_order = Number(raw.injection_order);
        appliedCount++;
      } else if (act === 'patch') {
        const idx = resolvePromptIdx(targetKey);
        if (idx < 0) { misses.push(`patch 未找到条目: ${targetKey}`); continue; }
        const t = prompts[idx];
        const list = Array.isArray(raw.patches) && raw.patches.length > 0
          ? raw.patches
          : (raw.find !== undefined ? [{ find: raw.find, replace: raw.replace }] : []);
        let hitAny = false;
        for (const pt of list) {
          if (typeof applyTolerantTextPatch === 'function') {
            const res = applyTolerantTextPatch(String(t.content || ''), pt);
            if (res.hit) {
              t.content = res.text;
              hitAny = true;
              appliedCount++;
            } else if (res.missReason) {
              misses.push(`条目「${t.name || targetKey}」${res.missReason}`);
            }
            continue;
          }
          const f = String(pt?.find || '');
          const r = String(pt?.replace ?? '');
          if (f && String(t.content || '').includes(f)) {
            t.content = String(t.content || '').replace(f, r);
            hitAny = true;
            appliedCount++;
          } else if (f) {
            misses.push(`条目「${t.name || targetKey}」未命中片段: ${f.slice(0, 40)}`);
          }
        }
        if (raw.name !== undefined) { t.name = String(raw.name); if (!hitAny) appliedCount++; }
      } else if (act === 'toggle') {
        const idx = resolvePromptIdx(targetKey);
        if (idx < 0) { misses.push(`toggle 未找到条目: ${targetKey}`); continue; }
        const t = prompts[idx];
        const nextEn = raw.enabled !== undefined ? Boolean(raw.enabled) : !t.enabled;
        t.enabled = nextEn;
        for (const blk of orderBlocks) {
          const ord = blk.order.find((o) => String(o?.identifier || '') === entryKeyOf(t));
          if (ord) ord.enabled = nextEn;
        }
        appliedCount++;
      } else if (act === 'move') {
        const idx = resolvePromptIdx(targetKey);
        if (idx < 0) { misses.push(`move 未找到条目: ${targetKey}`); continue; }
        const [moved] = prompts.splice(idx, 1);
        const anchorRaw = raw.afterId || raw.beforeId || raw.anchorId || '';
        const posMode = raw.afterId ? 'after' : (raw.beforeId ? 'before' : String(raw.position || raw.insertMode || 'bottom').toLowerCase());
        const anchorId = resolveAnchorId(anchorRaw);
        if (posMode === 'top') prompts.unshift(moved);
        else if ((posMode === 'after' || posMode === 'before') && anchorId) {
          const aIdx = prompts.findIndex((p) => entryKeyOf(p) === anchorId);
          if (aIdx >= 0) prompts.splice(posMode === 'after' ? aIdx + 1 : aIdx, 0, moved);
          else prompts.push(moved);
        } else {
          prompts.push(moved);
        }
        insertIntoOrderBlocks(entryKeyOf(moved), moved.enabled !== false, posMode, anchorId);
        appliedCount++;
      } else if (act === 'delete') {
        misses.push('已禁止删除预设条目，请到酒馆原生界面手动删除；可改用 toggle 停用');
      } else if (act === 'add_regex') {
        const scriptName = String(raw.scriptName || raw.name || '新建正则').trim();
        const rule = {
          id: String(raw.id || makeUuid()),
          scriptName,
          findRegex: String(raw.findRegex || ''),
          replaceString: String(raw.replaceString ?? ''),
          trimStrings: Array.isArray(raw.trimStrings) ? raw.trimStrings : [],
          placement: Array.isArray(raw.placement) ? raw.placement : [2],
          disabled: Boolean(raw.disabled),
          markdownOnly: Boolean(raw.markdownOnly),
          promptOnly: Boolean(raw.promptOnly),
          runOnEdit: raw.runOnEdit !== undefined ? Boolean(raw.runOnEdit) : true,
          substituteRegex: Number.isFinite(Number(raw.substituteRegex)) ? Number(raw.substituteRegex) : 0,
          minDepth: raw.minDepth ?? null,
          maxDepth: raw.maxDepth ?? null,
        };
        if (!obj.extensions || typeof obj.extensions !== 'object') obj.extensions = {};
        let wrote = false;
        const spArr = obj.extensions?.SPreset?.RegexBinding?.regexes;
        if (Array.isArray(spArr) && !spArr.some((r) => String(r?.scriptName || '') === scriptName)) {
          spArr.push({ ...rule });
          wrote = true;
        }
        if (Array.isArray(obj.extensions.regex_scripts)) {
          if (!obj.extensions.regex_scripts.some((r) => String(r?.scriptName || '') === scriptName)) {
            obj.extensions.regex_scripts.push({ ...rule });
            wrote = true;
          }
        } else if (!wrote) {
          obj.extensions.regex_scripts = [{ ...rule }];
          wrote = true;
        }
        if (wrote) appliedCount++;
      } else if (act === 'update_regex' || act === 'patch_regex' || act === 'toggle_regex') {
        const rKey = String(raw.scriptName || raw.name || raw.id || '').trim();
        const rId = String(raw.id || '').trim();
        const targets = [];
        if (Array.isArray(obj.extensions?.SPreset?.RegexBinding?.regexes)) targets.push(obj.extensions.SPreset.RegexBinding.regexes);
        if (Array.isArray(obj.extensions?.regex_scripts)) targets.push(obj.extensions.regex_scripts);
        let hit = false;
        for (const arr of targets) {
          const idx = arr.findIndex((r) => (rId && String(r?.id || '') === rId) || (rKey && (String(r?.scriptName || '') === rKey || String(r?.name || '') === rKey)));
          if (idx < 0) continue;
          const cur = arr[idx];
          if (act === 'toggle_regex') {
            cur.disabled = raw.disabled !== undefined ? Boolean(raw.disabled) : (raw.enabled !== undefined ? !Boolean(raw.enabled) : !Boolean(cur.disabled));
            hit = true;
          } else if (act === 'patch_regex') {
            let txt = String(cur.replaceString || '');
            let any = false;
            for (const pt of (Array.isArray(raw.patches) ? raw.patches : [])) {
              if (typeof applyTolerantTextPatch === 'function') {
                const pr = applyTolerantTextPatch(txt, pt);
                if (pr.hit) { txt = pr.text; any = true; }
              } else if (pt && pt.find && txt.includes(pt.find)) { txt = txt.replace(pt.find, String(pt.replace ?? '')); any = true; }
            }
            if (any) { cur.replaceString = txt; hit = true; } else { misses.push('patch_regex 未命中: ' + rKey); }
          } else {
            if (raw.scriptName !== undefined || raw.name !== undefined) cur.scriptName = String(raw.scriptName || raw.name);
            if (raw.findRegex !== undefined) cur.findRegex = String(raw.findRegex);
            if (raw.replaceString !== undefined) cur.replaceString = String(raw.replaceString);
            if (raw.disabled !== undefined) cur.disabled = Boolean(raw.disabled);
            if (raw.enabled !== undefined) cur.disabled = !Boolean(raw.enabled);
            hit = true;
          }
        }
        if (hit) appliedCount++;
        else misses.push(act + ' 未找到正则: ' + (rKey || rId));
      } else if (act === 'delete_regex') {
        misses.push('已禁止删除预设正则，请到酒馆原生界面手动删除；可改用 toggle 停用');
      } else if (act === 'set_field') {
        const pathParts = String(raw.path || '').split('.').filter(Boolean);
        const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
        if (pathParts.some((k) => FORBIDDEN_PROTO_KEYS.has(k))) {
          misses.push(`set_field 拒绝非法原型链键: ${String(raw.path || '')}`);
        } else if (pathParts.length > 0) {
          let cur = obj;
          for (let j = 0; j < pathParts.length - 1; j++) {
            const pk = pathParts[j];
            if (!Object.prototype.hasOwnProperty.call(cur, pk) || cur[pk] === null || typeof cur[pk] !== 'object') cur[pk] = {};
            cur = cur[pk];
          }
          cur[pathParts[pathParts.length - 1]] = raw.value;
          appliedCount++;
        }
      }
    }

    finalizeMap();
    return { appliedCount, misses, schemaPath: det.path, schemaKind: det.kind };
  }

  function applyFileOperations(attachments = [], fileOps = []) {
    const attList = Array.isArray(attachments) ? attachments : [];
    const ops = Array.isArray(fileOps) ? fileOps : [];
    const results = [];

    for (const op of ops) {
      let action = String(op?.action || '').trim().toLowerCase();
      if (!action && op && op.content !== undefined) action = 'create';
      if (['preset_ops', 'preset_patch', 'presetops'].includes(action)) action = 'preset_ops';
      if (!['create', 'patch', 'json_set', 'rewrite', 'preset_ops'].includes(action)) continue;
      const fname = String(op.filename || op.fileName || '').trim();
      const matched = action === 'create'
        ? null
        : (attList.find((a) => String(a?.name || '').trim() === fname)
          || (attList.length === 1 ? attList[0] : null));
      const baseName = fname || matched?.name || String(op.outputName || op.name || '').trim() || 'new_file.txt';
      const outputName = action === 'create'
        ? (String(op.outputName || op.fileName || op.filename || op.name || '').trim() || 'new_file.txt')
        : (String(op.outputName || '').trim() || makeModifiedFilename(baseName));
      const beforeContent = action === 'create' ? '' : String(matched?.content || '');
      let afterContent = beforeContent;
      let appliedCount = 0;
      let presetSchemaMeta = null;
      const misses = [];

      if (action === 'create' || action === 'rewrite') {
        afterContent = (op.content !== null && typeof op.content === 'object')
          ? JSON.stringify(op.content, null, 2)
          : String(op.content ?? '');
        appliedCount = 1;
      } else if (action === 'preset_ops') {
        try {
          const obj = JSON.parse(beforeContent || '{}');
          const beforeHadPrompts = Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, 'prompts'));
          const beforeDet = detectPresetSchema(obj);
          const subOps = Array.isArray(op.ops) ? op.ops : (Array.isArray(op.presetOperations) ? op.presetOperations : []);
          const res = applyPresetOpsToJsonObj(obj, subOps);
          appliedCount += res.appliedCount;
          if (res.misses.length > 0) misses.push(...res.misses);
          if (!beforeHadPrompts && Object.prototype.hasOwnProperty.call(obj, 'prompts')) {
            misses.push('检测到意外新增的顶层 prompts 容器（原文件并非标准 prompts 预设），请改用原条目容器');
          }
          afterContent = JSON.stringify(obj, null, 2);
          try {
            const afterDet = detectPresetSchema(JSON.parse(afterContent));
            presetSchemaMeta = {
              kind: res.schemaKind || beforeDet.kind || '',
              path: res.schemaPath !== undefined ? res.schemaPath : (beforeDet.path || ''),
              label: beforeDet.schemaLabel || '',
            };
            if (!afterDet.ok) {
              misses.push(`写入后未能重新识别预设条目容器（原结构：${beforeDet.schemaLabel || beforeDet.path || '未知'}）`);
            } else if (res.schemaPath !== undefined && afterDet.path !== res.schemaPath) {
              misses.push(`写入后条目容器路径发生变化：${res.schemaPath || '(root)'} → ${afterDet.path || '(root)'}`);
            }
          } catch (verifyErr) {
            misses.push(`写入后校验预设结构失败：${verifyErr?.message || verifyErr}`);
          }
        } catch (err) {
          misses.push(`预设 JSON 结构化修改失败: ${err?.message || err}`);
        }
      } else if (action === 'patch') {
        const patches = Array.isArray(op.patches) ? op.patches : [];
        for (const pt of patches) {
          if (typeof applyTolerantTextPatch === 'function') {
            const res = applyTolerantTextPatch(afterContent, pt);
            if (res.hit) {
              afterContent = res.text;
              appliedCount++;
            } else if (res.missReason) {
              misses.push(res.missReason);
            }
            continue;
          }
          const findStr = String(pt?.find || '');
          const repStr = String(pt?.replace ?? '');
          if (findStr && afterContent.includes(findStr)) {
            afterContent = afterContent.replace(findStr, repStr);
            appliedCount++;
          } else if (findStr) {
            misses.push(findStr.slice(0, 60));
          }
        }
      } else if (action === 'json_set') {
        try {
          const obj = JSON.parse(beforeContent || '{}');
          const sets = Array.isArray(op.sets) ? op.sets : [];
          const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
          for (const st of sets) {
            const pathParts = String(st?.path || '').split('.').filter(Boolean);
            if (pathParts.length === 0) continue;
            if (pathParts.some((k) => FORBIDDEN_PROTO_KEYS.has(k))) {
              misses.push(`json_set 拒绝非法原型链键: ${String(st?.path || '')}`);
              continue;
            }
            let cur = obj;
            for (let i = 0; i < pathParts.length - 1; i++) {
              const k = pathParts[i];
              if (!Object.prototype.hasOwnProperty.call(cur, k) || cur[k] === null || typeof cur[k] !== 'object') cur[k] = {};
              cur = cur[k];
            }
            cur[pathParts[pathParts.length - 1]] = st.value;
            appliedCount++;
          }
          afterContent = JSON.stringify(obj, null, 2);
        } catch (err) {
          misses.push(`JSON 解析失败: ${err?.message || err}`);
        }
      }

      const isJson = /\.json$/i.test(outputName) || /\.json$/i.test(baseName);
      let jsonValid = true;
      let jsonError = '';
      if (isJson) {
        try {
          JSON.parse(afterContent);
        } catch (err) {
          jsonValid = false;
          jsonError = String(err?.message || 'JSON 格式无效');
        }
      }

      const diffSummary = action === 'create'
        ? { kind: 'create', changed: afterContent.length > 0, beforeLen: 0, afterLen: afterContent.length }
        : buildFileDiffSummary(beforeContent, afterContent, isJson);

      results.push({
        action,
        filename: baseName,
        outputName,
        beforeContent,
        afterContent,
        appliedCount,
        changed: action === 'create' ? afterContent.length > 0 : (beforeContent !== afterContent),
        diffSummary,
        misses,
        isJson,
        jsonValid,
        jsonError,
        schema: presetSchemaMeta,
        reason: String(op.reason || '').trim(),
      });
    }
    return results;
  }

  let isCompressingPresetMem = false;

  async function compressPresetMemoryIfNeeded({ history = [], summary = '', presetName = '', getActivePresetName = null } = {}) {
    if (isCompressingPresetMem) return { changed: false, mode: 'busy', summary: String(summary || '') };
    const cfg = typeof loadConfig === 'function' ? loadConfig() : {};
    const route = typeof resolveModuleRoute === 'function'
      ? resolveModuleRoute(cfg, 'preset')
      : { memMode: 'disabled', keepRounds: 25 };
    const mode = route.memMode || 'disabled';
    if (mode === 'disabled') return { changed: false, mode, summary: String(summary || '') };

    // 严格 x / +x 轮等距工作压缩：只计工作消息，跳过纯闲聊，满 x 轮(2x条)一次性归档这 x 轮并保留 [时间 · 经手人] 标签
    const cycleCount = Math.max(2, (Number(route.keepRounds) || 25) * 2);
    const workMsgs = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
      ? MKW_Personas.extractWorkMessagesForCompression(history)
      : (Array.isArray(history) ? history : []).filter((m) => m && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice' && !m._isPureChat && m.routeKind !== 'casual');
    if (workMsgs.length < cycleCount) return { changed: false, mode, summary: String(summary || '') };
    const toArchive = workMsgs.slice(0, cycleCount);
    const tagOf = (m) => (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatWorkMsgTagForCompression === 'function')
      ? MKW_Personas.formatWorkMsgTagForCompression(m)
      : (m.role === 'user' ? '[玩家]' : '[统筹]');

    if (mode === 'local') {
      const lines = [];
      for (const m of toArchive) {
        const tg = tagOf(m);
        if (m.role === 'user') {
          lines.push(`• ${tg} 指令: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
        } else {
          const opSum = m.parsed?.summary ? String(m.parsed.summary).replace(/\s+/g, ' ').slice(0, 220) : '';
          const txt = opSum || stripPresetCot(m.content).replace(/\s+/g, ' ').slice(0, 220);
          lines.push(`• ${tg} 改动: ${txt}`);
        }
        m.archivedInSummary = true;
      }
      const merged = [String(summary || ''), lines.join('\n')].filter(Boolean).join('\n');
      const nextSummary = typeof trimMemoryLines === 'function' ? trimMemoryLines(merged, 100000) : merged.slice(-100000);
      return { changed: true, mode, summary: nextSummary, archivedCount: toArchive.length };
    }

    // mode === 'ai': 满 x 轮工作对话后走「记忆压缩」专用线路，不强行关流式以兼容假流式中转
    const presetKeyAtStart = String(presetName || '').trim()
      || (typeof getActivePresetName === 'function' ? String(getActivePresetName() || '').trim() : '');
    isCompressingPresetMem = true;
    try {
      const transcript = toArchive.map((m) => {
        const body = m.role === 'user' ? String(m.content || '') : stripPresetCot(m.content);
        return `${tagOf(m)}：${body}`;
      }).join('\n\n');
      const sumPrompt = typeof buildMemoryCompressionMessages === 'function'
        ? buildMemoryCompressionMessages('preset', summary, transcript, presetName ? `【当前预设】${presetName}` : '')
        : [
            { role: 'system', content: '你是预设工作台工作交接备忘录提炼助手。请将已有备忘与早期工作记录融合重写为高密度中文分点备忘，保留每条改动的 [时间 · 经手人] 标签，后轮覆盖前轮冲突决定。' },
            { role: 'user', content: `${presetName ? `【当前预设】${presetName}\n` : ''}${summary ? `【此前已有备忘】\n${summary}\n\n` : ''}【需要压缩归档的早期工作记录】\n${transcript}` },
          ];
      const nextMemo = typeof sendWithModuleJailbreak === 'function'
        ? await sendWithModuleJailbreak(cfg, 'preset', sumPrompt, { source: '静默压缩预设工作记忆', jbFlow: 'memory', cleanJbWrappers: true })
        : await sendModuleChatCompletion(cfg, 'preset', sumPrompt, { source: '静默压缩预设工作记忆' });
      const curPresetKey = typeof getActivePresetName === 'function'
        ? String(getActivePresetName() || '').trim()
        : (typeof getHostActivePresetName === 'function' ? String(getHostActivePresetName() || '').trim() : presetKeyAtStart);
      if (curPresetKey !== presetKeyAtStart) {
        return { changed: false, mode, aborted: true, reason: 'preset_changed', summary: String(summary || '') };
      }
      const cleanMemo = String(nextMemo || '').trim();
      if (!cleanMemo) return { changed: false, mode, summary: String(summary || '') };
      for (const m of toArchive) m.archivedInSummary = true;
      history.push({
        id: `psn_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'notice',
        isMemNotice: true,
        timestamp: Date.now(),
        content: '工作记忆已压缩',
        memNoticeType: 'work',
      });
      return { changed: true, mode, summary: cleanMemo, archivedCount: toArchive.length };
    } finally {
      isCompressingPresetMem = false;
    }
  }

  return {
    SYSTEM_ANCHOR_IDS,
    PRESET_AI_SYSTEM_PROMPT,
    isSystemAnchor,
    parseExternalPresetJson,
    parseChatFloorSpec,
    collectChatFloorsContext,
    isPresetProfileMode,
    shouldUseOnDemandCatalogForFile,
    buildPresetAiContext,
    parsePresetAiReply,
    validatePresetOperations,
    runPresetAiTurn,
    compressPresetMemoryIfNeeded,
    collectTavernRuntimeManifest,
    stripPresetCot,
    extractPresetCot,
    toolRegistry,
    readInstalledPresetSilently,
    applyOpsToDraftEntries,
    estimateTokens,
    applyFileOperations,
    buildFileDiffSummary,
    disableWorldbookEntries,
  };
})();
