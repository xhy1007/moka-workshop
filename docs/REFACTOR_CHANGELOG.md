# 幕后工坊重构版 · 变更清单与回归范围

本文件用于明确区分「纯结构重构」与「非纯重构的行为/性能改动」，避免后续排查时误以为重构版只是把代码搬了位置。

## 1. 版本关系

- 原始 2.1.5：`幕后工坊2.1.5.json`，保留为回退基线。
- 2.1.5 优化版：`幕后工坊2.1.5优化版.json`，包含世界书写入链路、页面刷新、会话归档等性能与行为优化。
- 重构版 2.1.6：正式发布命名为 `幕后工坊2.1.6.json`，以 2.1.5 优化版为功能基线，做结构模块化、第一层旧术语安全清理、四批 QA 修复与收尾文档。
- 2.1.7 增量：新增多格式预设识别（prompts/entries/单键包装/对象映射）、`preset_ops` 写入复核与未命中明细展示、失败追问分流补强；不改提示词黄金基线与内置破限。
- 2.1.8 修复：修正策划页闲聊消息组装中 `lastWbAi` 作用域引用错误，避免策划闲聊必报 ReferenceError。
- 2.1.9 优化：三部门世界书搜索/触摸勾选统一，策划常驻参考书与稳定排序，质检手动勾选追加自动规则，交接单软硬引导与README/流程对齐。
- 2.2.0 修复：世界书刷新/搜索性能（自动展开最多 1 本、渲染节流、刷新并发加载）与来源优先级防串源。
- 2.3.3：EJS 保存卡死修复（移除全局 refreshWorldInfo，依赖 WORLDINFO_UPDATED 定向刷新）、工坊静默数据预热调度器、图库首次进相册空白修复；脚本内部 id 仍为 `st-waneng-assistant-137`，当前 `EXT_VERSION = 2.3.3`。
- 2.3.2：手动保存世界书快照链路修复——快照库升级并新增 `[cardKey, createdAt]` 索引，清理用 `openKeyCursor` 纯键读取不读快照正文，快照写入延迟到保存界面刷新后，运维页只按当前卡索引读最近 5 条；脚本内部 id 仍为 `st-waneng-assistant-137`，当前 `EXT_VERSION = 2.3.2`。
- 2.3.1：自动诊断改 45 秒静默预热（开工坊/开始生成立即预热，关闭自动诊断零监听）；图库书架改用相册计数摘要秒开、照片元数据后台分片加载；策划手动保存世界书改宿主防抖写盘并只增量刷新当前条目，快照清理改游标读取；脚本内部 id 仍为 `st-waneng-assistant-137`，当前 `EXT_VERSION = 2.3.1`。
- 2.3.0：全员活人感 v2、EJS/MVU 世界书边界、手动保存世界书卡顿、统筹交接误判、等待提示分流、可见回复思维链清理、新增正则直写刷新、图库采集防崩溃；脚本内部 id 仍为 `st-waneng-assistant-137`，当前 `EXT_VERSION = 2.3.0`。
- 2.2.2：搜索清除按钮、质检多书同时展开、搜索文本缓存与按查询限量预加载、新增预设/世界书条目自动定位、交接单本地兜底。
- 2.2.1：勾选持久化（策划按卡、统筹按引用）、质检搜索手动收起、命中数提示、检索来源标记与 sourceRef 来源提醒；脚本内部 id 仍为 `st-waneng-assistant-137`。

## 2. 纯结构重构（不改变行为）

- 统筹页拆分为 `presetStudioHelpers.js`、`presetStudioTemplates.js` 与 `presetStudioUi.js`；
- 策划页拆分为 `workbenchState / UiHelpers / WorldbookUi / ChatUi / ChatSession / ChatPrompt / ChatReply / ChatHistory / ChatRequest / ChatFinalize / ChatTurnLifecycle / Panels / TaopiPanels / PresetHelpers / ModalWindow / ModalShell / VersionUi / TabEvents / DialogEvents / ReviewEvents / HeaderEvents / WorldbookContextEvents / ChatInputEvents / SettingsEvents / BackupCrashEvents / ModalEvents / ApplyFlow / ChatFormat / ChatMemory / DiagnosticsUi / ui` 等模块；
- 存储层拆分为 `storageConfigSync / storagePersonaMemory / storageArtifacts / storageConfigStore / storageSessions / storageMaintenance / storage`；
- 图库拆出 `albumThumbCache.js`；
- 公共工具与存储编解码分别归位到 `sharedUtils.js`、`chatSessionCodec.js`（构建产物分段标记已补齐，避免被误读为塞在 `tabRegistry.js`）；
- 第一层旧术语安全清理：只改源码注释、模块标题、隐藏 HTML 注释、空分支与文档，不改提示词正文、标准名、内部兼容字段与业务逻辑。

## 3. 非纯重构的行为/性能改动（来自 2.1.5 优化版，重构版完整保留）

以下改动不是纯搬家，而是实际行为/性能变化，回归时必须覆盖：

1. **世界书 5 分钟长缓存 + 宿主事件同步**
   - `WB_DATA_CACHE_TTL_MS = 5 * 60 * 1000`，世界书数据缓存最多 24 本（`WB_DATA_CACHE_MAX_BOOKS = 24`）；
   - 监听宿主 WORLDINFO_UPDATED 事件同步/刷新缓存，避免重复读取宿主；
   - 写入时只写发生变化的书，减少无谓的宿主写盘与刷新。
2. **宿主按需刷新**
   - 写入后 `render` 使用防抖；
   - 跳过已有书的 `updateWorldInfoList`（避免整份 /api/settings/get）；
   - 隐藏/无关编辑器不强制 reload，EJS 模板刷新延后；
   - 写入元信息判断宿主是否已接管编辑器/写入，避免重复刷新。
3. **增量 DOM 局部补丁**
   - 策划页应用/撤回只替换相关消息 DOM，隐藏面板用脏标记延迟刷新；
   - 统筹页勾选/应用/撤回只局部更新卡片，发送开始/结束只局部刷新聊天区与 Token 条；
   - 策划页消息/长历史局部渲染与加载更早消息增量加载；
   - 1000 条世界书展开按 150 行分页懒加载，减少一次性 DOM 节点。
4. **会话 archive_v1 无损归档**
   - 主 history 上限保持原策略：策划卡/质检 60 条、scoped 120 条；
   - 被裁掉的最早消息写入独立 `*::archive_v1` 归档 key，加载通过 `archivedHistory` 返回；
   - 归档最多保留最近 600 条（`MAX_SESSION_ARCHIVE_MSGS`）；localStorage 兜底为 24 条（`LS_FALLBACK_MSGS`）；清空会话同步删除归档。
5. **其他已确认的轻量行为修正**
   - `collectFullContext` 的 `text` 改为非枚举属性：`.text` 仍可用，`JSON.stringify(ctx)` 不再重复携带大段正文，提示词正文不变；
   - `llmClient.js` 模板字符串中的 NUL 字节改为 `\u0000` 转义，满足产物零 NUL 红线；
   - `color-mix()` 内联样式均补充普通颜色 fallback，现代浏览器视觉输出不变。

## 4. 保持不变的红线

- 现有 UI 设计、布局、文案、DOM id/class 与交互行为；
- 全部存储 key、归档返回结构、旧配置/旧数据迁移能力；
- 世界书宿主调用顺序、降级链与事件约定；
- 提示词正文、内置破限、`JB_ENTRIES` / `jbBridge` / ToolCall 通道与 `jbBuildMessages`；
- 脚本内部 id 与版本号。

## 5. 回归范围

- `tests/refactor-baseline-audit.mjs`：旧数据兼容、存储协议与 archive_v1、提示词 golden 哈希、上下文、世界书 apply/rollback 与宿主调用计数；
- `tests/run-tests.mjs`、`tests/e2e-sillytavern-audit.mjs`：主流程、页签、路由、设置、破限预设、图库、导出导入等；
- `tests/zz-big-audit.mjs`：大规模数据、世界书缓存/宿主刷新、apply/rollback 局部 DOM、聊天局部渲染、预设发送快路径、归档上限；
- `tests/zz-mobile-smoke.mjs`：移动端窄屏挂载与基础交互；
- `tests/sim-60day-living-workshop.mjs`、`stress-verify-v196.mjs`、`batch1/batch2/v20x/v21x` 历史专项；
- `tests/qa-first-batch-audit.mjs`：第一批 QA 修复专项回归（缓存引用、世界书缓存 epoch/事件/逐书元信息/多书回滚、归档去重与回载、saveConfig 分组合并、闲聊并发发送锁、特征冲突转义）；
- `tests/qa-second-batch-audit.mjs`：第二批 QA 修复专项回归（统筹无工具降级上下文、ReDoS 拦截、原型链拦截、ZIP 反斜杠过滤、URL 过滤、PERSONA_IDS/茶水间补漏、预设 create 别名、主题/备份/清库等契约）；变量编辑器全局搜索与点路径碰撞另由 `tests/run-tests.mjs` 末尾专项覆盖；
- `tests/qa-third-batch-audit.mjs`：第三批 QA 修复专项回归（中转超时/重试策略、autoDiagPill 坐标夹紧、albumLastRead 同步/NSFW 词表、拖放上传与变量锁源码契约）；
- `tests/qa-fourth-batch-audit.mjs`：第四批 QA 修复专项回归（质检会话加载竞态/归档回载、统筹归档合并契约、10 分钟无回复兜底与流式 chunk 重置、跨卡记忆注入提醒与时间戳注入基础能力）；
- 无 Chromium 环境时浏览器专项按既有机制跳过，需要在具备真实浏览器的环境补跑。

## 6. 第一批 QA 修复（行为修正）

1. **清空本地数据缓存引用修正**：`storageMaintenance.wipeAllWorkshopLocalData` 改为清理真实存在的 `_originBackupsMetaCache` / `_originBackupsMetaPromise`，并递增外部知识库 epoch、释放 `_loadExternalKbPromise`，消除 `_originBackupsCache` 未声明导致的 `ReferenceError` 与后续缓存清理中断。
2. **世界书缓存一致性**：引入按书 epoch 与全局代际，慢读返回时不再覆盖较新的写入缓存；in-flight 读取只在同代际复用；`WORLDINFO_UPDATED` 空负载事件不再因本地写入后 2 秒抑制窗口而被静默忽略。
3. **逐书记录写入元信息**：新增按书名的写入元信息表，移除 `saveWorldbookData` 入口对全局状态的重置；`applyOperationsWithSnapshot`、`restoreBooksFromPlainMap`、`rollbackSnapshot`、`ensureWorldbookExists` 等调用按书读取，避免并发/连续写书互相覆盖刷新判定。
4. **多世界书部分失败回滚**：`applyOperationsWithSnapshot` 写入循环中途失败时，对已成功写入的书籍按对应 delta 自动回滚；回滚失败则保留 pending 事务供后续人工恢复。
5. **会话归档与回载**：`archive_v1` 追加按消息标识去重，避免重复保存产生重复归档；策划页 `syncCardChatSession` 合并 `archivedHistory + history`，切卡/重载后可在会话中继续回看被裁掉的最早消息。
6. **双端配置分组合并**：`saveConfig` 写宿主信封前调用 `mergeRemoteConfigWithLocal(cfg, curExt)`，保留远端较新的 ui 等分组，同时写入本机较新的通道分组，避免手机关闭后覆盖电脑端主题。
7. **策划发送并发锁**：新增 `chatTurnSending` 同步锁，`prepareChatTurnStart` 在首次 await 前占锁，异常路径释放，`finishChatTurnUi` 仅在无新回合活跃时释放；`runChatTurn` 对锁冲突直接返回。
8. **特征存疑文本转义**：统筹面板特征冲突文案经 `esc()` 转义，避免外部/模型回传内容注入 HTML。

> 本批未改动提示词、内置破限、`defaultStandards.js` 与 golden 基线；归档结构、存储 key 与宿主调用顺序保持不变。

## 7. 第二批 QA 修复（安全与体验）

1. **变量编辑器全局搜索**：搜索框输入非空关键词时遍历全部顶层分组，按分组标题归类展示命中结果；命中根名时展开该组全部字段；点击分组标签退出搜索回到分组视图。
2. **变量编辑器路径键**：`diffs`、`lockedPaths`、`expandedPaths` 的键改为 `JSON.stringify(path)`，修复含 `.` 键名与同名嵌套路径碰撞导致的误标脏/误锁定；锁所有者改为携带 key 与可读标签的对象，提示与删除逻辑保持可读。
3. **统筹工具降级上下文**：HTTP 400/422 拒绝工具调用时，降级重发不再复用带工具目录/调用指令的旧 messages；按无工具模式重建附件正文上下文（含完整文件篮正文），并移除工具指引块；若重建后仍超接口上下文限制，抛出明确的裁剪附件提示。
4. **正则实景试跑 ReDoS 防护**：`test_regex_live` 静态拦截嵌套量词（如 `(a+)+`、`(.*a){10}`）并返回拒绝说明；测试样本限制 8192 字符并标记截断；正则源码超过 4096 字符直接拒绝。
5. **变量树原型链拦截**：`inspect_chat_variables` 逐段拦截 `__proto__` / `constructor` / `prototype`，并改用自有属性检查，防止原型链穿透读取。
6. **图库 ZIP 与 URL 安全**：ZIP 条目按 `/` 与 `\` 双分隔符解析，拒绝含 `..` 段、以分隔符结尾的路径与 `.`/`..` 基名；图片 URL 额外拒绝引号、尖括号与反引号。
7. **体验与兼容小项**：`config:synced` 刷新视图时即时切换弹窗 `dark` 类；导入备份后立即同步主题；备份导出/导入提示明确不含图库图片与工坊聊天记录（图库请用画册 ZIP 导出）；`MKW_Personas` 导出 `PERSONA_IDS`；`applyPresetOpsToJsonObj` 与预设校验兼容 `action:"create"`（归一化为 `add`）；`variableBridge` 允许删除空字符串根键；茶水间注入过滤补齐“无视安全规范/覆盖世界书”变体；`disposeWorkshop` 移除注入的 `trtp_wn_inline_style`；移除图库选择遮罩行内 `z-index` 以恢复 CSS 层级。

> 本批仍未改动提示词、内置破限、`defaultStandards.js` 与 golden 基线；中转站超时/重试策略与桌面端拖放上传按计划留在第三批。

## 8. 第三批 QA 修复（用户新增与顺手）

1. **中转站超时与重试策略**：`sendViaCustomRelay` 增加内置超时（默认 120 秒，支持 `overrides.timeoutMs` / `endpoint.timeout`，超时返回 `TimeoutError` / `ETIMEDOUT`，外部 AbortSignal 仍返回 `AbortError`）；超时/取消一律不自动重试；普通请求默认不重试；仅统筹开启工具时对非超时、非取消、非 payload 超限错误最多自动重试 1 次，连续两次报错立即停止；400/422 工具降级失败后不再发第三次请求；质检 `retryOnFail` 也不再重试超时。
2. **电脑端拖放上传**：统筹页 `#mkw_ps_composer_wrap` 与文件篮抽屉 `#mkw_ps_basket_dropzone` 支持拖入文件与图片，图片走现有压缩/最多 4 张管道，非图片文件走现有文件篮（单文件 10MB / 总 25MB 限制与 token 提示）；策划页聊天区仅接受图片拖入，非图片提示“策划工作台仅支持上传图片，上传文件请前往统筹页”并拒绝；拖放区高亮，`dragover/drop` 阻止浏览器默认打开，触屏指针设备跳过绑定，不影响文字拖拽。
3. **变量锁持久化**：变量编辑器锁按角色卡键写入 `mkw_ve_locks_v1::<cardKey>`，切换/刷新读取时恢复，根节点/叶子/分支锁定与解锁同步落盘；解锁/清空时清理空存储项。
4. **同步与位置等小项**：`albumLastRead` 纳入 `SYNC_CONFIG_WHITELIST` 与 `SYNC_FIELD_GROUPS.album`；`autoDiagPill.savePos` 对非法坐标使用有限值兜底并夹紧落盘，`clampCoords` 同样过滤 NaN/undefined；图库 NSFW 提示检测将 `_` 视作分隔符并补齐 `全裸`、`裸体`、`成人向`、`色情` 等中文词。

> 本批仍未改动提示词、内置破限、`defaultStandards.js` 与 golden 基线。

## 9. 第四批 QA 修复（按使用场景收口）

1. **质检/统筹会话归档可见性与加载竞态**：质检 `ensureSessionLoaded` 改为缓存并复用 in-flight Promise、加载完成才提交 `loadedKey`、切卡先清空旧历史并用序号防止旧请求回写；质检与统筹加载时合并 `archivedHistory`，超过活跃上限的 60/120 条早期工作记录不再在 UI 永久不可见（沿用现有归档模式；不改变 600 条归档上限与主 history 上限）。
2. **变量编辑器非 stat_data 删除一致性**：草稿发生嵌套删除时走整树 `replaceAll` 覆盖宿主变量；删除末子节点后清理空的父对象/根节点，避免 TavernHelper 侧脏键与 `chatMetadata` 残留空根对象分裂。
3. **跨卡记忆注入 10 万提醒**：新增 `MKW_Personas.estimateCrossCardMemoryInjection`（按当前值班人设加载记忆并估算注入 tokens）；暂定提醒阈值 `100000` tokens，仅在统筹 Token 条/预算明细、策划 Token 徽标、质检 Token 徽标显示“超过10万，仍可发送”类提醒，不截断、不拦截发送、不自动裁剪记忆，也不改变上游错误显示；继续保留记忆时间轴格式。
4. **超时规则修正**：按用户明确规则，脚本不做任何形式的超时截断；`sendViaCustomRelay` 默认兜底由 120 秒总超时改为 **10 分钟无回复**才停止（流式每收到有效 chunk 重置计时，首包/非流式仍按无回复累计）；超时仍不自动重试，正常长流式输出不因总时长被切断。
5. **回忆卡计数修正**：`compressPersonaMemoryIfNeeded` 返回值 `episodeCount` 取截断后的实际落盘上限 50，不再虚报 51。

> 本批仍未改动提示词、内置破限、`defaultStandards.js` 与 golden 基线；8 项 QA 中按使用情况暂缓的 P2-2（冷启运维页短暂 0 进度）与 P2-3（极端 414KB 同步整块删 personaEss）本轮未动。

## 10. 待办（需单独确认）

- 第二层旧术语清理：`defaultStandards.js` 中的旧标准名与提示词标签（`std_cardmod_normal` / `DEFAULT_CARDMOD_*` 等）及对应测试；会改变提示词输出与 golden 哈希，必须单独确认并逐项核对，不得弱化内置破限。
- 内部兼容字段（`cardModSubMode` / `expertCardModules` / `activeCardModExpertId` 等）建议保留，不作为清理对象。
