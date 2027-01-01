// 构建脚本：校验模块语法 -> 拼接单文件 IIFE -> 生成安装 JSON / version.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assembleBundle, JS_MODULE_ORDER } from '../src/assembler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const VERSION = '2.8.2';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';
const CHANGELOG = [
  '2.8.2：由 2.8.03 重新打包。模型列表拉取增强：GET 请求不再附带 Content-Type 避免 CORS 预检/网关拒收；兼容 data/models/items/result 多种返回结构与 models/ 前缀；Base URL 规范化失败时回退原始路径；Gemini 原生/反代地址 400/401/403 时改用 x-goog-api-key 重试；前端直连被 CORS/网络拦截、非 200 或空列表时自动回退酒馆后端 /api/backends/chat-completions/status 代理拉取；接口连通但返回 0 个模型时改为提示可手动填写模型名。',
  '2.8.1：由 2.8.02 打包升级。质检增强：新增世界书读取模式（智能筛选+手选追加 / 仅手选条目）、普通世界书 EJS 预渲染与空脚本跳过、历史前情楼层去噪（本楼原文保留）、正则关键词与 selectiveLogic 关键词匹配、真变量规则白名单精准判定、本楼变量更新块探针、变量修改器锁定字段保护、变量审计输出上限保底；暗流增强：新增资料来源（自动全盘挑选 / 跟随策划勾选）、上下文 Token 估算与构成明细、自动排除变量规则/零输出 EJS 底座/画图噪音书、保留数据库与剧情总结条目、全卡实时变量快照、来源切换与卷间留白步进器、底层与兼容折叠面板。',
  '2.8.0：由 2.7.11 打包升级。暗流新增「强预设兼容」开关（presetCompatMode，默认关闭），替代原「标签白名单修补」：识别上下文搬运/工具箱边界并安全注入、发包末位智能避让预填与思考区等受保护块、非交汇待发轮放行 <undercurrent> 白名单、新增 CHAT_COMPLETION_SETTINGS_READY 兜底注入并清理被误吞进 tools 描述的暗流副本；旧 tagWhitelistPatchEnabled 字段自动删除，新开关默认关闭需手动开启。',
  '2.7.10：暗流专属角色卡接口（工坊侧）：新增 MKW_WorkshopBridge 与专属卡检测；暗流面板显示「检测到专属角色卡」并让玩家勾选是否接管；不勾选时提醒关闭工坊暗流或改为手动生成；接管时读取 [MKW_UC_SPEC] 与 stat_data、主辅分工提示词、角色卡自带群像静默；关闭/取消接管时写入 world.uc_archive 交接档案并暂停未消费导播单；切档/切卡按聊天隔离并重新同步。',
  '2.7.9：质检规则审计与自动应用优化：非结算条目（思维链/输出格式等）保留只读参考但不入必审清单；移除规则审计覆盖率对自动应用的硬熔断，自动诊断成功且自动应用开关开启即自动应用；规则审计缺项仅中性提示；自动诊断区分上游波动/截断/空回复/JSON解析失败，按「失败后自动重跑1次」开关最多请求2次，第二次仍失败不自动应用且红色胶囊提示「诊断失败」；LLM returnFull 补充 finish_reason 供截断判定。',
  '2.7.8：暗流导播时机自主判断（Soft Defer：模型结合玩家本轮走向/氛围/时间节点自主决定切镜或顺延，玩家转向或前提失效可自然顺延）；新增「肉戏顺延」开关 deferOnIntimate（默认关闭，开启后亲密戏份硬性顺延）；导播单补充幕序显示（首幕/第N幕）；质检自动诊断写回后标记暗流宿主重绘，避免吞掉暗流卡片；统筹模板同步暗流时机判断口径。',
  '2.7.7：分流双向兜底（A+B，仅玩家开启混合分流 hybrid 时生效，纯脚本 local 不触发模型判定）：本地仅靠工作名词命中的弱工作先降级灰区交由闲聊模型单次判定+直接回复；真正进入工作模型的手动轮次增加工作模型同轮自检隐藏标记，判定闲聊时直接闲聊回复且气泡改为闲聊、跳过工作补丁/记忆/诊断副作用；判定闲聊时禁止调用工具，检测到标记立即停止工具循环，不产生额外请求。',
  '2.7.3：套皮规范三部门统一升级：区分通用资料库与独立资料库的「单书去重、两书独立不互斥」规则；新增「七维视觉锚点定死」外貌要求；NAI 权重升级为正负权重组合拳（局部特征正权重纠偏 + 冲突特征负权重剥离）；同步选角/统筹/策划提示词与默认标准。',
  '2.7.2：修复 2.7.1 测试报告问题：非 SSE 响应体上限提升至 4MB；修复预设扩展操作 cleanClone、质检 isPureChatTurn 作用域、统筹跨页删文件同步附件作用域与暗流删楼日志未定义运行时报错；清理重复键与 presend_guard 死代码；策划页补齐超 1M 非阻塞 Toast；清理工具只读结果与插件导入的静默截断，历史附件不再按预算自动折叠。',
  '2.7.1：1M 上下文完整化：提高上下文/记忆提示阈值并消除统筹/策划/质检多处隐性截断；统一输出上限 60000 tokens（0/留空不传 max_tokens）；文件篮总容量 50MB、单文件 25MB；超 1M 改为非阻塞 Toast；质检保持规则筛选漏斗并放开命中的完整正文。',
  '2.7.0：重磅上线「🌊 暗流 · 双视角群像导播」：支持长线卷轴/单轮即时、长期持久化账本与内置世界书，总开关及增强项默认关闭；支持按角色卡独立外挂暗流世界书（4按钮单行紧凑布局），新增「📋 思维链」通用模板一键复制并同步统筹/策划缝合；暗流「⚡生成」按钮与后台自动巡检悬浮胶囊均支持点击即时终止；省流巡检升级为 1.5N（有小数向上取整加一楼）；彻底修复质检自动诊断补状态栏/写回变量时抢跑删空、指纹误杀及整楼重绘吞掉 <undercurrent> 暗流卡片的问题；精简顶栏待发状态胶囊防挤压，优化 2.4.x–2.6.x 老版本在线热更新与扩展缓存兼容性，旧数据与配置完全兼容',
  '2.6.3：灰区消息改为单次闲聊请求直接判定+回复（不再预发二分类请求）；闲聊模型判定工作仅输出 [MKW_ESCALATE_WORK]，调用方丢弃并静默转工作模型；移除闲聊回合多余的“已关闭工具降级”提示。',
  '2.6.2：恢复原版分流提示词；修复灰区 hybrid 二判：提高输出额度/超时、兼容中英文与 JSON 判定解析、仅明确 work 才静默转工作模型，超时/空返回/异常回退本地闲聊，手动停止不再转成工作。',
  '2.6.1：修复日常闲聊分流在“总开关已开但未配置专用闲聊端点 / 端点失效”时整条分流被跳过、『在干嘛』等纯日常话被判为工作的问题（开启即按本地规则分流，闲聊兜底走各模块默认模型）；同时避免 hybrid 二判无端点时强行判工作，并收紧二判提示词避免把日常问候误认成承接工作。',
  '2.6.0：修复备份导入时 baseUrl 带 query 密钥导致端点失配并多建 _local 重复端点的问题（DESK-15b）；修复安全区计算忽略 TauriTavern 宿主 --tt-inset-* 变量的问题（TT-03）。',
  '2.5.53：按 2.4.8 之后的功能源重建，保持模块顺序。',
  '2.4.8：修复酒馆在线更新后无入口问题——构建时为 index.js 模块导入注入版本号防缓存；调整启动顺序，先销毁旧实例再注入样式表，避免样式被旧 disposeWorkshop 删除；热启动失败增加 2 秒健康检查与自动回退；#extensionsMenu 挂载补充 APP_READY / EXTENSIONS_FIRST_LOAD 事件补挂。',
  '2.4.7：强化新增世界书条目定位：排除数据库/插件/元信息条目作锚点，支持 afterUid/beforeUid，自动按语义普通条目或普通条目末尾（数据库区块之前）插入并重排 displayIndex；修复 patch/update 元数据操作误放行与批量排序后顺序错乱；世界书每本独立加载更多/显示全部并支持全选含禁用；修复最近工作追问误判闲聊；按 nai.md 完成选角/统筹/策划 NAI 权重语法、4 段模板与本地校验兼容改造。',
  '2.4.6：修复策划文件篮预算徽章用错 cardKey 导致引用后仍显示基础 Token 的问题；修复文件篮抽屉仍按 12 份/16,000 字统计的遗留；世界书模块探测优先 /scripts/world-info.js 消除 404；质检增加规则审计覆盖检查，缺失规则时显示警告并暂停变量自动应用；补齐自动应用门控、重试上限、预算/抽屉 Token 与规则覆盖回归测试。',
  '2.4.5：策划世界书操作支持 sourceFromFile 精简引用（世界书 entries JSON / UTF-8 txt·md 行区间，严格精确 patches，预览/校验/应用统一解析与来源防断链）；策划文件篮取消 12 份/16,000 字截断并同步 Token 预算，预算历史窗口按 keepRounds 真实裁剪；质检升级为规则驱动变量结算：ruleAudit、variableOps（set/delta/replace/remove/reset）、严格路径与删除/覆盖/重置写回，后台自动诊断且开启自动应用时按规则自动应用，手动诊断仍须玩家确认；每轮新 AI 正文强制唤起并刷新变量卡状态栏，失败/无补丁也保留上一份有效状态。',
  '2.4.4：修复聊天图库把 st-chatu8 整图 data URL 重复写进照片元数据，导致打开大相册卡死/崩溃的问题：收集聊天图时不再保存 data:/blob: 原始 src，原图 blob、缩略图、标签与内容指纹全部保留，并用小体积源哈希去重；旧图库首次打开时分小批逐条清理旧元数据并重算每册 totalBytes（可中断，完成标记写入 st_moka_ 本地键）；修复书架本地占用恒为 0.0 MB；缩略图缺失时不再回退原图 data URL，改为按需生成小缩略图；按相册缓存已清理的元数据，退出重进不重复读取。',
  '2.4.3：优化图库批量入库与打开相册性能：收集/入库不再扫描全库照片，改为按目标相册查询；收集完成后只刷新摘要与当前相册；打开相册改为按 albumId 读取，不再等待整库照片元数据；释放整库缓存并取消后台全量照片预热，降低移动端内存峰值与入库后卡死风险。',
  '2.4.2：修复本体扩展入口 index.js 被写成占位注释导致安装/更新后无入口的问题（恢复为导入 dist/moka-workshop.js）；发布仓库补回 .github 工作流与 .gitignore，保持酒馆助手 JSON 全局脚本兼容。',
  '2.4.1：策划工具调用进度补齐轮次显示并在回复后保留可查看的工具调用明细；质检双轨诊断改为硬错误/待确认建议/复核通过三级，增加证据门槛、已确认清单与更保守的自动应用；纯脚本分流接入当前角色卡上下文与近期对话，三部门统一判定；后台小黑板保持玩家不可见，交接简报与工作记录在工作完成后自动消费，不再重复注入；修复选角撞脸校验拦截、参考预设过滤、交接芯片重复部字、预设接口回退与统筹移动端工具栏挤压。',
  '2.4.0：修复质检变量修复 stat_data 补丁双层嵌套（stat_data.* / {stat_data:{...}} 解包后写入并统一写回）；修复双轨联合撤回时 rollbackVariableFix 用整段旧正文覆盖已撤回正文（改为按精确正文增量撤销变量写回副作用）；清理策划页永久隐藏的 #tr_act_diagnose 与死代码；收紧工具轮后的工作承接路由（弱应答不再强制进入工作流）；质检会话读取失败不再缓存空结果；脚本头部注释版本随构建自动同步。',
  '2.3.15：恢复并验证 2.3.15 基线。',
];

for (const rel of JS_MODULE_ORDER) {
  execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'inherit' });
}

fs.mkdirSync(DIST, { recursive: true });
const bundleJs = assembleBundle(ROOT);
const headerLine = '* 幕后工坊 ' + VERSION + '（完全兼容旧版数据与备份）';
if (!bundleJs.split('\n')[1] || !bundleJs.split('\n')[1].includes(headerLine)) {
  throw new Error('脚本头部版本号与 VERSION 不一致');
}
const fixedJsOut = path.join(DIST, 'moka-workshop.js');
const versionedJsOut = path.join(DIST, 'backstage-workshop-' + VERSION + '.js');
fs.writeFileSync(fixedJsOut, bundleJs, 'utf8');
fs.writeFileSync(versionedJsOut, bundleJs, 'utf8');
execFileSync(process.execPath, ['--check', fixedJsOut], { stdio: 'inherit' });

const sha256 = crypto.createHash('sha256').update(bundleJs, 'utf8').digest('hex');
const byteSize = Buffer.byteLength(bundleJs, 'utf8');
const tavernJson = {
  type: 'script',
  enabled: true,
  name: '幕后工坊' + VERSION,
  id: 'st-waneng-assistant-137',
  info: '幕后工坊 ' + VERSION + '（完整兼容旧版数据与内置破限；原版功能保留）',
  button: { enabled: true, buttons: [{ name: '幕后工坊', visible: true }] },
  data: {},
  export_with: { data: false, button: true },
  content: bundleJs,
};
const jsonPayload = JSON.stringify(tavernJson, null, 2);
const versionedJsonOut = path.join(DIST, '幕后工坊' + VERSION + '.json');
const fixedJsonOut = path.join(DIST, 'moka-workshop.json');
fs.writeFileSync(versionedJsonOut, jsonPayload, 'utf8');
fs.writeFileSync(fixedJsonOut, jsonPayload, 'utf8');
const versionManifest = {
  version: VERSION,
  releasedAt: new Date().toISOString(),
  size: byteSize,
  sha256,
  changelog: CHANGELOG,
  releaseUrl: 'https://github.com/' + REPO_OWNER + '/' + REPO_NAME + '/releases/tag/v' + VERSION,
  jsonUrl: 'https://github.com/' + REPO_OWNER + '/' + REPO_NAME + '/releases/download/v' + VERSION + '/moka-workshop.json',
  jsUrls: [
    'https://fastly.jsdelivr.net/gh/' + REPO_OWNER + '/' + REPO_NAME + '@v' + VERSION + '/dist/moka-workshop.js',
    'https://testingcf.jsdelivr.net/gh/' + REPO_OWNER + '/' + REPO_NAME + '@v' + VERSION + '/dist/moka-workshop.js',
    'https://cdn.jsdelivr.net/gh/' + REPO_OWNER + '/' + REPO_NAME + '@v' + VERSION + '/dist/moka-workshop.js',
    'https://raw.githubusercontent.com/' + REPO_OWNER + '/' + REPO_NAME + '/v' + VERSION + '/dist/moka-workshop.js',
  ],
};
fs.writeFileSync(path.join(DIST, 'version.json'), JSON.stringify(versionManifest, null, 2) + '\n', 'utf8');
const manifestPath = path.join(ROOT, 'manifest.json');
if (fs.existsSync(manifestPath)) {
  const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  mf.version = VERSION;
  fs.writeFileSync(manifestPath, JSON.stringify(mf, null, 2) + '\n', 'utf8');
}
// 重写扩展入口 index.js：模块导入带版本查询参数，避免酒馆/浏览器缓存旧入口或旧模块
const entryPath = path.join(ROOT, 'index.js');
const entryContent = [
  '// SillyTavern 原生第三方扩展入口（与酒馆助手 JSON 单文件包双兼容）',
  '// 粘贴 https://github.com/xhy1007/moka-workshop 至酒馆「安装扩展」后，由扩展管理器直接加载并支持原生一键更新',
  `import './dist/moka-workshop.js?v=${VERSION}';`,
  '',
].join('\n');
fs.writeFileSync(entryPath, entryContent, 'utf8');
console.log('构建成功: ' + JS_MODULE_ORDER.length + ' 个模块校验通过 -> ' + path.relative(ROOT, versionedJsonOut) + ' (' + bundleJs.split('\n').length + ' 行, SHA-256: ' + sha256.slice(0, 12) + '...)');
