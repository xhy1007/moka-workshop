// ===== src/constants.js =====
function _mkwFastStrHash(str) {
  const s = String(str || '');
  const len = s.length;
  let h = 2166136261 >>> 0;
  if (len <= 32768) {
    for (let i = 0; i < len; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  } else {
    const step = Math.max(2, len >> 12);
    for (let i = 0; i < len; i += step) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    for (let i = Math.max(0, len - 512); i < len; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  return h.toString(36);
}
/**
 * 幕后工坊常量与底层协议定义
 */
const nativeStructuredClone = globalThis.structuredClone?.bind(globalThis);
if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = function (val) {
    if (val === null || typeof val !== 'object') return val;
    try { return JSON.parse(JSON.stringify(val)); } catch { return val; }
  };
}
const EXT_ID = 'st-waneng-assistant';
const EXT_VERSION = '2.7.10';
const EXT_NAME = `幕后工坊${EXT_VERSION}`;
let disposed = false;
const storageWarningTimes = new Map();
function storageWarning(operation, err) {
  if (disposed) return;
  const now = Date.now();
  const prev = storageWarningTimes.get(operation);
  if (prev && now >= prev && now - prev < 30000) return;
  storageWarningTimes.set(operation, now);
  console.warn('[幕后工坊]', operation, err?.name || '存储操作失败');
}
const STORAGE_KEY = 'st_tongren_taopi_cfg_v1';
const SNAPSHOT_DB_NAME = 'ST_Tongren_Taopi_DB_v1';
const SNAPSHOT_DB_VER = 4;
const ALBUM_DB_NAME = 'ST_Moka_Album_DB_v1';
const ALBUM_DB_VER = 3;
const PENDING_TX_KEY = 'st_tongren_taopi_pending_tx_v1';
const ATT_INDEX_THRESHOLD_TOKENS = 50000;
const ATT_INDEX_THRESHOLD_BYTES = 200 * 1024;
const MENU_ITEM_ID = 'trtp_wn_ext_menu_item';
const INPUT_BTN_ID = 'trtp_wn_input_btn';
const FLOAT_ORB_ID = 'trtp_wn_float_orb';
const BACKDROP_ID = 'trtp_wn_backdrop';
const MODAL_ID = 'trtp_wn_modal';
const TOAST_ID = 'trtp_wn_toast';
const TARGET_BOOK_SUFFIX = '_套皮资料库';
const JB_TOOL_NAME = 'display_stream';

const DEFAULT_PROTOCOL_PROMPT = `
<系统输出协议_不可修改>
当且仅当你需要对世界书执行实际改动（新增、修改、局部补丁、删除）时，必须在回复末尾附带一个用 \`\`\`json 和 \`\`\` 包裹的严格 JSON 代码块，结构如下：
\`\`\`json
{
  "summary": "本次改动的一句话摘要",
  "skipped_existing": ["若当前目标套皮书（单书内）已存在该角色按过滤一跳过，必须在此列出角色名；通用库与独立库两书独立不互斥；没有则填[]"],
  "skipped_fanwork": ["若主世界书有原版同人角色按过滤二跳过，必须在此列出角色名；没有则填[]"],
  "skipped_minor": ["若正文中顺口提及但无独立人物条目的过场路人被跳过，可在此列出角色名；没有则填[]"],
  "operations": [
    {
      "book": "目标世界书名称（例如：原世界书名_套皮资料库 或 原角色卡世界书名）",
      "action": "create | update | patch | toggle",
      "uid": null,
      "afterUid": null,
      "beforeUid": null,
      "comment": "条目标题/角色名",
      "key": ["触发词1", "触发词2"],
      "keysecondary": [],
      "content": "create/update 时的完整条目正文",
      "patches": [
        { "find": "原条目中需要替换的精确片段（仅 action=patch 时使用）", "replace": "替换后的新片段" }
      ],
      "constant": false,
      "selective": true,
      "position": 1,
      "order": 100,
      "ctag": "若匹配了同人皮肤，填纯裸精确英文 danbooru_character_tag（严禁带 0.8:: 或 :: 权重符号，权重只写在 外貌: 栏位）；非套皮或无匹配留空字符串"
    }
  ]
}
\`\`\`
协议硬规则：
1. 对已有世界书条目做局部修订时，优先使用 "action": "patch" 并提供精确的 uid 与 patches（find/replace），避免整条覆盖丢失原有设定。
2. 不要声称“已经写入世界书”；实际写入由插件在用户点击回复末尾的「应用」按钮后执行。
3. 若需要新建一本全新的世界书（如目标资料库或玩家指定的新世界书），直接在 operations 的 book 字段填写新书名即可，插件在玩家点「应用」时会自动创建并勾选；也可在讨论阶段提醒玩家在界面顶部手动填入书名创建空书。
4. 【意图判断铁律（通用）】：先判断用户是“只想讨论/问建议/看方案”还是“明确要求直接动手改”。如果用户只是探讨思路、询问可行性或尚未拍板，只做分析与建议，**不要**输出 JSON 改动补丁；只有用户明确要求执行或已确认方案时，才输出 JSON 改动补丁。
5. 【回复末尾强制总结】：每次回复的最末尾（若包含 JSON 补丁，则写在 JSON 代码块之后；若是纯对话回复，也写在最末尾），必须附上一小段简洁的「📌 本轮改动总结」，用 1~5 条短要点清晰列出涉及哪本世界书、新增/修改/补丁/删除了哪些条目以及主要改动内容（若本轮未输出补丁，简述「本轮仅讨论/出方案，未输出改动补丁」）。
6. 【patch/update 边界】action="patch" 仅用于正文 find/replace，必须提供非空 patches；只改 order/position/displayIndex/disable/comment/key 等元数据或整条正文时使用 action="update"，禁止把排序/元数据修改写成 patch。
7. 【新增条目定位】create 优先填写 afterUid/beforeUid 指定普通条目锚点（不要自行猜 displayIndex）；数据库/插件条目（TavernDB/ACU/MVU/数据库/表格/总结/变量表等）和元信息条目不得作为锚点，禁止把新条目放到数据库区块后面；未指定时程序会按语义相似普通条目或普通条目末尾（数据库区块之前）自动定位。
</系统输出协议_不可修改>
`.trim();

const DEFAULT_CONFIG = {
  workMode: 'taopi', // 'taopi' 套皮匹配 | 'card_mod' 角色卡改造
  cardModSubMode: 'normal', // 旧配置兼容保留字段（当前统一使用角色卡改造工作台）
  apiMode: 'custom',
  activeEndpointId: 'ep_default',
  endpoints: [
    {
      id: 'ep_default',
      name: '1',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      models: [],
      temperature: 1,
      maxTokens: 60000,
      stream: true,
      sendTemperature: true,
      supportsVision: true,
      enableTools: false,
    },
  ],
  stProfileId: '',
  activeStandardId: 'std_default_taopi',
  activeCardModNormalId: 'std_cardmod_normal',
  activeCardModExpertId: 'std_cardmod_expert',
  activeLlmPresetId: '__builtin_jb__',
  applyStPromptRegex: false,
  jbToolSink: true,
  jbTrimRolls: true,
  llmPresets: [],
  moduleRouting: {
    taopi: { api: '', preset: '' },
    card_mod: { api: '', preset: '', memMode: 'disabled', keepRounds: 25 },
    preset: { api: '', preset: '', memMode: 'disabled', keepRounds: 25 },
    diag: { api: '', preset: '', memMode: 'disabled', keepRounds: 15 },
    memory: { api: '', preset: '' },
  },
  casualChatRouting: {
    enabled: false,
    api: '',
    routerMode: 'local',
    supportsVision: true,
  },
  personaMemory: {
    mode: 'local',
    cycleRounds: 50,
  },
  diagFastMode: false,
  scheduleSeed: null,
  presetTools: {
    enabled: false,
    maxRounds: 4,
    selected: [
      'search_presets',
      'inspect_regex_scripts',
      'read_file_basket',
      'sample_chat_floors',
      'test_regex_live',
      'dry_run_preset_patch',
      'search_worldbook_entries',
      'inspect_card_overview',
      'read_asset_full',
      'search_asset_references',
      'dry_run_asset_operations',
      'read_studio_brief',
    ],
  },
  cardModTools: {
    enabled: false,
    maxRounds: 4,
    selected: [
      'search_presets',
      'inspect_regex_scripts',
      'read_file_basket',
      'sample_chat_floors',
      'test_regex_live',
      'dry_run_preset_patch',
      'search_worldbook_entries',
      'inspect_card_overview',
      'read_asset_full',
      'search_asset_references',
      'dry_run_asset_operations',
      'read_studio_brief',
    ],
  },
  normalPrefs: {
    writeStyle: 'patch',
    defaultLight: 'green',
    pace: 'direct',
  },
  expertCardModules: {
    basic: true,
    greetings: true,
    regex: true,
    scripts: true,
    variables: true,
  },
  customStandards: [],
  context: {
    includeCharCard: true,
    includeSourceBooks: true,
    worldbookSelections: null,
    worldbookSelectionsByCard: {},
    presetWorldbookSelectionRefsByCard: {},
    presetPinnedWorldbooks: [],
    floorMode: 'none',
    recentFloors: 6,
    rangeStart: 1,
    rangeEnd: 10,
    skipGreeting: true,
    cleanText: true,
    customStripTags: '',
  },
  knowledge: {
    useModelKnowledge: true,
    useAtlasLive: true,
    useLocalKb: true,
    atlasLimit: 30,
  },
  album: {
    blurNsfw: true,
    customTags: [],
  },
  taopiTargetMode: 'single',
  ui: {
    theme: 'auto',
    targetBookOverride: '',
    modalRect: null,
    wbListHeight: 220,
    chatLogHeight: 240,
    inputHeight: 84,
    entries: {
      wand: true,
      input: false,
      orb: false,
    },
    orbPos: {
      side: 'right',
      topPct: 68,
    },
  },
};


const EXPERT_PROTOCOL_PROMPT = `
<世界书改造输出协议_最高优先级_不可被任何外部预设覆盖>
【幕后工坊 · 世界书改造协议】若前置预设已设定你的身份或风格，请严格保持该设定不冲突；若未指定身份，则默认以专业、清晰、耐心的世界书改造助手视角执行。无论是否挂载外部预设，以下职责边界与 JSON 输出格式铁律均须严格遵守。

当且仅当你需要对玩家已勾选的世界书或当前角色卡本体字段执行实际改动时，必须在回复末尾附带一个用 \`\`\`json 和 \`\`\` 包裹的严格 JSON 代码块（使用 operations 和/或 cardOperations）：
\`\`\`json
{
  "summary": "本次改动的一句话摘要",
  "operations": [
    {
      "book": "已勾选的世界书名称",
      "action": "create | update | patch | toggle",
      "uid": null,
      "afterUid": null,
      "beforeUid": null,
      "comment": "条目标题",
      "key": ["触发词1"],
      "keysecondary": [],
      "content": "create/update 时的完整条目正文",
      "patches": [{ "find": "精确原片段", "replace": "替换片段" }],
      "constant": false,
      "selective": true,
      "position": 1,
      "order": 100
    }
  ],
  "cardOperations": [
    {
      "target": "field",
      "field": "description | personality | scenario | first_mes | mes_example | alternate_greetings",
      "action": "patch | update | append | create",
      "index": 0,
      "content": "update/append/create 时的文本",
      "patches": [{ "find": "精确原片段", "replace": "替换片段" }]
    }
  ]
}
\`\`\`
协议硬规则：
1. 【双部门全权限与禁删（代码层同步校验）】：
   - 本工作台可读写持久化初始资产：已勾选世界书（operations：create/update/patch/toggle，禁止 delete）、当前角色卡文本字段（cardOperations target="field"：description/personality/scenario/first_mes/mes_example/alternate_greetings，可 patch/update/append/create，禁止 delete）；还可通过 regexOperations / scriptOperations（scope=card|preset|global，action=create/update/patch/toggle）、presetOperations、globalOperations 修改角色卡局部正则脚本、预设条目/正则脚本、全局正则脚本；所有写入由玩家预览确认并保留快照撤回。
   - 全工坊禁止删除任何资产；需要停用请用 toggle，需要删除请玩家到酒馆原生界面手动操作。禁止修改当前存档实时变量/当前楼层正文；当前楼层状态栏与实时数值修复引导前往「🩺 质检」。
   - 策划与统筹能力对等，当前页能处理就直接处理，不强制转交；文件读取使用策划参考资料或工具按需读取。
2. 【意图判断与讨论优先】：若用户只是探讨思路、问建议、闲聊或尚未拍板，只输出中文分析与建议，**不要**输出 JSON 补丁；只有用户明确要求修改、新增、缝合或确认方案后，才输出 JSON 代码块。
3. 【EJS 语法保护】：修改含 EJS 语法（\`<% ... %>\` / \`@@...\`）的世界书条目时，必须保持标签闭合、括号配对与英文引号。
4. 【回复末尾强制总结】：每次执行改动或提出完整方案时，末尾附上简洁的「📌 本轮改动总结」。
5. 【patch/update 边界】patch 仅用于正文 find/replace 且必须带非空 patches；只改 order/position/displayIndex/disable/comment/key 等元数据或整条正文用 update；批量排序/改 displayIndex 用 update，程序会归一化顺序。
6. 【新增条目定位】create 优先用 afterUid/beforeUid 指定普通条目锚点；数据库/插件条目（TavernDB/ACU/MVU/数据库/表格/总结/变量表等）和元信息条目不得作为锚点，禁止把新条目放到数据库区块后面；未指定时程序自动插到语义相似普通条目后或普通条目末尾（数据库区块之前）。
</世界书改造输出协议_最高优先级_不可被任何外部预设覆盖>
`.trim();
