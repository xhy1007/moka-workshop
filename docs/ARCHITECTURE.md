# 幕后工坊架构与模块地图

## 总体结构

幕后工坊是 SillyTavern / TauriTavern 的单文件脚本：源码按 src/ 下多个模块维护，由 scripts/build.mjs 调用 src/assembler.js 按固定顺序拼接进一个 IIFE，同时内联两份 CSS，最终输出 dist 下的 .js 与脚本 JSON。

构建产物要求可复现；每次改动先通过基线契约测试与核心回归，再产出交付 JSON。

## 模块分层（由 assembler.js 维护加载顺序）

### core（基础能力，先加载）

- constants.js：常量、版本号、存储 key、轻量字符串哈希、红线提示等。
- defaultStandards.js：套皮与角色卡改造工作流、模板提示词及旧标准兼容。
- eventBus.js：模块间轻量事件总线。
- tabRegistry.js：页签注册基础。
- sharedUtils.js：跨模块共享纯工具（esc / escapeHtmlFull / isSafeImgSrc / estimateTextTokens / formatTokenCount）。
- chatSessionCodec.js：会话轻量字段映射与 archive_v1 归档读写辅助（storage 使用）。
- storage.js：本地配置读写/缓存、卡/质检/scoped 会话、归档、人设记忆、图库/外置库、快照等 IndexedDB/localStorage 持久化。
- storageConfigSync.js：配置/同步字段白名单、云端状态合并、同步信封、配置深度合并与路由规范化辅助（storage 使用）。
- storagePersonaMemory.js：群像 Persona 个人长期记忆/跨卡记忆/记忆压缩缓存/导入导出/清空辅助（storage 使用）。
- storageArtifacts.js：世界书快照/回滚记录、外部知识库、角色卡原始元文件备份（storage 使用）。
- storageConfigStore.js：配置缓存/读取/更新/保存、IDB 密钥合并、ST 设置同步（storage 使用）。
- storageSessions.js：卡/质检/scoped 聊天会话、archive_v1 归档与 preset 文件大文本载荷（storage 使用）。
- storageMaintenance.js：存储占用估算/本地清空/IDB 数据库删除、远端墓碑与云端状态同步（storage 使用）。
- updater.js / backstageLedger.js：热更新与后台台账。
- personas.js：群像人设、值班排班、长期记忆、羁绊与闲聊逻辑。
- llmClient.js：API 调用、消息拼装、提示词桥接、显示清洗与 Token 估算。
- toolEngine.js / contextCollector.js / patchValidator.js：工具执行、上下文收集、补丁校验。

### bridges（宿主适配，按需降级）

- lorebookService.js：世界书读写、缓存、宿主事件同步、快照/回滚、套皮库整理。
- cardService.js：角色卡读写与字段/正则/脚本操作。
- presetBridge.js：酒馆预设读取与局部补丁。
- variableBridge.js：变量读写与快照。
- extensionBridge.js：第三方插件配置安全桥。
- globalEnvService.js：全局环境/设施数据。
- atlasService.js：同人图鉴特征位掩码与匹配。

### modules（业务 UI）

- workbench/*：主弹窗壳、策划/质检/选角/图库/运维页签与渲染/事件逻辑。
  - workbench/ui.js：策划页聊天发送流程编排 runChatTurn（约 65 行，依次调用开场准备/上下文与提示词/历史与消息/请求/收尾/失败处理/finally 清理）。
  - workbench/workbenchChatPrompt.js：系统提示词与上下文组装（角色分工/套皮联动/人设库/EJS/知识库；提示词正文与顺序逐字保持不变）。
  - workbench/workbenchChatReply.js：回复操作清洗（仅保留世界书与角色卡本体字段）与异常分类/错误气泡构造。
  - workbench/workbenchChatHistory.js：聊天历史窗口/私聊过滤、附件保活与 4 图滑动窗口、分流决策、历史消息格式化与最终消息数组组装。
  - workbench/workbenchChatRequest.js：请求发送/流式占位与增量刷新/工作与闲聊分流/闲聊升级工作/单通道工具调用。
  - workbench/workbenchChatFinalize.js：回复解析/操作清洗后的会话写入、跨卡隔离、Persona 记忆/台账、后台记忆压缩、成功提示。
  - workbench/workbenchChatTurnLifecycle.js：开场会话同步/用户消息与交接单准备/按钮忙碌态、失败处理与 finally 清理。
  - workbench/workbenchState.js：策划页共享模块级状态（配置、聊天历史、草稿、当前请求、待处理结果等）。
  - workbench/workbenchUiHelpers.js：通用 UI/生命周期/视口/滚动/提示/Toast/更新检查辅助。
  - workbench/workbenchWorldbookUi.js：世界书勾选/列表/缓存/分页/Tokens 预算辅助。
  - workbench/workbenchChatUi.js：策划聊天消息 HTML 缓存、交接单渲染、消息事件绑定与聊天区刷新。
  - workbench/workbenchChatSession.js：聊天会话持久化、切卡同步、待处理结果与自动封存。
  - workbench/workbenchPanels.js：设置/复盘/快照/原始封存面板。
  - workbench/workbenchTaopiPanels.js：选角套皮向导面板（渲染/待处理结果/一键生成/事件绑定）。
  - workbench/workbenchPresetHelpers.js：预设/提示词解析、导入与模式确认辅助。
  - workbench/workbenchModalWindow.js：弹窗打开/关闭/切换、竖向拖拽条、窗口拖拽与缩放。
  - workbench/workbenchModalShell.js：弹窗 DOM 挂载、模型选择与折叠面板。
  - workbench/workbenchModalEvents.js：主事件绑定总装入口（仅保留 ResizeObserver、Esc/焦点陷阱与各事件模块调用）。
  - workbench/workbenchHeaderEvents.js：顶栏/更多菜单、窗口复位/主题、跨部门切页与交接全局监听。
  - workbench/workbenchWorldbookContextEvents.js：世界书扫描/滚动/建书、原始元文件封存、上下文勾选/屏蔽标签。
  - workbench/workbenchChatInputEvents.js：楼层模式、一键排雷、预算角标、输入/发送/附件上传/停止/清空事件。
  - workbench/workbenchSettingsEvents.js：设置页 API/词库/破限预设/路由/闲聊/记忆/知识库/快照刷新事件（注意：破限相关逻辑保持原样，不改提示词）。
  - workbench/workbenchBackupCrashEvents.js：备份栏清空/快照清空/原始元文件刷新/崩溃恢复事件。
  - workbench/workbenchVersionUi.js：版本/关于浮层、更新检查与更新进度交互。
  - workbench/workbenchTabEvents.js：人设模式切换、配置同步监听与页签切换事件。
  - workbench/workbenchDialogEvents.js：LLM 删除确认、世界书条目编辑、应用内输入弹窗、欢迎词快捷指令与套皮向导绑定。
  - workbench/workbenchReviewEvents.js：角色卡模块勾选、首次元文件备份确认与复盘弹窗事件。
  - workbench/workbenchApplyFlow.js：角色卡改动应用/回滚、单条应用/撤回与重试流程。
  - workbench/workbenchChatFormat.js：工作回复格式化、HTML 预览沙箱、图片压缩、世界书预算角标与附件栏。
  - workbench/workbenchChatMemory.js：策划工作记忆自动压缩。
  - workbench/workbenchDiagnosticsUi.js：API 诊断日志渲染与版本角标同步。
- preset_studio/presetStudioUi.js、presetAi.js、presetStudioHelpers.js、presetStudioTemplates.js：统筹页（预设/世界书/文件篮/聊天）。
  - presetStudioHelpers.js：纯工具（Token/字节格式、文本下载/复制、文件名清洗、Profile 模式判断、按需目录判断、工具配置读取）。
  - presetStudioTemplates.js：纯 HTML 渲染模板（查看器、参考预设/世界书/文件篮/正则脚本/工具抽屉、改动对比、未勾选提示、交接单），显式接收状态，不读写 UI 闭包。
- diag_assistant/*：自动诊断、变量编辑、预设管理、悬浮提示。
- album/*：图库与图片压缩/存储。
  - album/albumThumbCache.js：缩略图/封面缓存、懒加载水合、撤销与清理。

### entry

- entry/index.js：脚本入口、DOM 注入、生命周期清理、宿主监听与销毁钩子。

## 构建与测试

- 构建：node scripts/build.mjs（校验全部模块语法、红线审计、生成 dist/脚本 JSON 与 version.json）。
- 核心回归：node tests/run-tests.mjs、tests/e2e-sillytavern-audit.mjs、tests/sim-60day-living-workshop.mjs、tests/stress-verify-v196.mjs、tests/zz-mobile-smoke.mjs、tests/zz-big-audit.mjs。
- 重构基线：node tests/refactor-baseline-audit.mjs；golden 位于 tests/golden/refactor-baseline.json。
- 统筹模板专项：node tests/refactor-batch2-preset-templates.mjs（独立加载 helpers/templates，覆盖全部抽屉与查看器模式）。
- 旧数据/提示词/存储/世界书契约详见 docs/REFACTOR_BASELINE.md；纯重构与非纯重构行为改动清单及回归范围详见 docs/REFACTOR_CHANGELOG.md。

## 兼容红线

1. 保持脚本 id st-waneng-assistant-137、按钮名、DOM id/class、宿主事件名与现有 UI 设计不变。
2. 保持既有配置/会话/快照/人设/图库等存储 key 与数据结构向后兼容，旧字段只增不删。
3. 保持世界书宿主调用顺序、缓存同步与 render 参数行为。
4. 结构重构必须保持重构基线审计全绿；只有确认是有意行为变化才更新 golden。
