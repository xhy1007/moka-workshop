## v2.2.2 (2026-12-17)
- **新增预设/世界书条目自动定位**：统筹新增预设条目（主预设与附件 preset_ops）时按标题/正文语义/角色定位相似条目并插在其后，未显式指定时沿用相邻条目的 order/position；世界书新增条目自动插到相似条目之后并重排 displayIndex，同人套皮条目仍按内置套皮规则不套用通用定位；审阅卡片展示自动插入位置。
- **三部门搜索框清除按钮**：统筹/策划/质检世界书搜索框右侧加入小 ×，清空搜索内容并恢复列表，不用手动删字。
- **质检多本世界书同时展开**：展开状态由单本改为 Set，可同时展开多本并保持搜索手动展开/收起不被自动展开覆盖。
- **搜索性能与预加载限量**：三部门搜索正文匹配缓存条目的检索文本；每个搜索词最多预加载 50 本未缓存世界书，切换查询/刷新时重置额度，避免一次扫描过多书卡顿。
- **交接单本地兜底**：统筹/策划/质检模型漏写 HANDOFF 标记但用户请求明显属于其他部门时，本地追加转交标记并显示交接单按钮，普通闲聊不误触发；原有提示词软硬引导与交接协议保持。

## v2.2.1 (2026-12-17)
- **按角色卡记忆世界书勾选**：策划用 `worldbookSelectionsByCard` 在切卡时保存/恢复上次选择；切换/重开按“常驻 → 绑定书 → 上次勾选 → 名称”排序一次。
- **统筹持久化世界书勾选**：用 `presetWorldbookSelectionRefsByCard` 保存 book+uid 引用；重载/切换角色卡后恢复勾选与条目内容，避免刷新后丢失。
- **质检搜索手动操作生效**：搜索自动展开命中书后，玩家手动展开/收起当前书不再被自动展开覆盖；下次改搜索词才重新自动展开。
- **搜索结果命中数提示**：三部门搜索时在书名行显示命中条数；未展开书搜索 placeholder 提示需输入 2 字以上。
- **来源核对**：`search_presets` 默认只查当前预设（参考预设需显式 scope）；`search_worldbook_entries` 返回 `manualSelected` 标记；预设补丁支持 `sourceRef` 并在来源不在本轮手动勾选世界书时于冲突提示中提醒。
- 修复 2.2.0 之后发现的勾选/来源/提示相关回归，保留 2.2.0 的性能与来源优先级修复。

## v2.2.0 (2026-12-17)
- **修复统筹世界书刷新卡死**：刷新时先收起搜索自动展开的书，缓存清空后对已展开书用并发上限 4 加载，并在刷新时清理预加载定时器和自动展开状态，不再顺序 await 几十上百本书。
- **修复搜索卡顿**：搜索命中多本世界书时最多自动展开 1 本（不再一次展开全部命中书）；搜索预加载与增量渲染改为节流/合并渲染（策划/统筹/质检均避免每加载一本书就整块重绘一次）。
- **来源优先级防串源**：统筹/策划提示词与上下文明确“本轮手动勾选的世界书条目（含已禁用条目）是最高权威来源”；历史摘要、旧方案、参考预设、预设原文、模型记忆只能参考，不得替换/改名/跨来源缝合；发现同名/新旧版本冲突必须列出真实来源+uid+标题+差异让玩家选；禁止编造未读取的书名/uid。
- **统筹父级复选框与策划一致**：勾选任意具体条目时，所属世界书父级复选框自动勾选；取消最后一条自动取消；点击父级仍是整本全选/清空整本勾选。
- 保留 2.1.9 的三部门搜索/触摸统一、策划常驻参考书、质检手动勾选追加自动规则、交接单软硬引导等改动。

## v2.1.9 (2026-12-16)
- **三部门世界书搜索统一**：三处搜索均匹配世界书名、条目标题/名称、主关键词、次关键词、正文；去掉“书名命中就直接展示整本不筛条目”的限制；条目命中自动展开对应书；未缓存世界书按需后台加载并缓存（限并发、可取消）；策划/质检搜索不再因勾选状态动态重排。
- **触摸勾选统一**：三部门统一为点复选框或点书名/条目标题都能勾选，展开/收起改用独立箭头按钮；查看/编辑/图钉等按钮独立不触发勾选；整本勾选默认只选启用条目，禁用条目需手动精确勾选并在上下文标注“已禁用/未生效”。
- **策划页增强**：新增仅策划可用的常驻参考书 📌（全局配置、跨角色卡、跨刷新持久化，排序最前，清空/仅勾当前书不自动移除，临时取消仅本次生效）；搜索/新建世界书区域在手机端收紧；取消勾选时实时重排，改为打开/扫描/切卡时按“常驻→绑定书→上次勾选→名称”计算一次并保持稳定。
- **策划页闲聊修复保留**：2.1.8 的 lastWbAi 作用域修复与 QA6 回归继续保留。
- **质检规则来源**：自动筛选（变量规则白名单/蓝灯/本轮命中）始终生效；玩家手动勾选从“替换自动规则”改为“追加”，按 book+uid 去重，不新增 UI 开关或默认勾选。
- **统筹增强**：搜索工具补 keysecondary 匹配并取消“只兜底扫前 12 本”上限；世界书上下文标注禁用条目。
- **交接单优化**：统筹收到角色/角色卡类请求第一轮优先引导策划（玩家可坚持留在统筹）；质检角色/世界书类需求主要移交策划，玩家不转时只分析不越权写；交接提示区分软/硬边界，同一任务不重复催促，按钮职责文案统一（质检不再写“查病/套皮”）。
- **图库**：采集聊天生图弹窗“同时收录同楼层隐藏/轮播备选图（不含已删图）”默认勾选，每次打开恢复默认。

## v2.1.8 (2026-12-16)
- **修复策划页闲聊必定报错**：`buildChatTurnMessages` 误引用兄弟函数 `prepareChatHistoryForTurn` 内的 `lastWbAi`，导致策划闲聊直接抛 `ReferenceError: lastWbAi is not defined` 并经错误包装显示为「连接失败」。现改为在函数内从已传入的 `activePool` 取最后一条 assistant 消息，与上轮工作交接提醒逻辑一致；工作模式/统筹/质检路径不受影响。
- **补充回归测试**：全量沙盒自检新增策划闲聊消息组装用例，覆盖普通闲聊不抛错、上轮无产物不附加提醒、上轮文件补丁未命中时正确附加交接提醒与升级标记。

## v2.1.7 (2026-12-16)
- **多格式预设识别**：新增预设结构探测器，支持标准 `prompts/prompt_order`、`entries` 条目预设、顶层或单键包装（如 `{"预设名":{"entries":[...]}}`）与 entries 对象映射；兼容 `id/identifier` 混用与缺失 `prompt_order`。世界书/角色卡/plot 预设等非预设 JSON 会明确拒绝而非误判。
- **结构化预设操作收口**：`fileOperations` 的 `preset_ops` 自动定位真实条目容器，entries 预设新增条目会生成 `id/name/role/content/enabled/triggerMode/triggerWords/andTriggerWords`，prompts 预设继续同步 `prompt_order`；绝不凭空创建顶层 `prompts`，写入后复核容器路径与 JSON 结构，未命中明细直接展示在文件卡片中。
- **分流规则与提示词补强**：上轮文件补丁有未命中或 0 处生效也计为待办；扩充「没缝好/找不到/没生效/漏了/返工」等追问词；闲聊系统提示词仅在有上轮具体工作产物时附加上轮交接提醒，默认输出逐字不变（提示词黄金基线未更新）。
- **兼容性**：不改内置破限与旧数据格式，重构基线契约审计、全量沙盒自检与 SillyTavern E2E 全部通过。

## v2.1.6 (2026-12-16)
- **重构版正式发布**：完成模块化整理（72 个源码模块）与完整回归基线，保留原有 UI、存储 key、旧数据迁移、提示词与内置破限。
- **核心修复**：世界书缓存 epoch/事件失效/逐书写入元信息/多书部分失败回滚；清库缓存引用错误；双端配置分组合并；归档去重与策划/质检/统筹归档回载；质检会话加载竞态；策划并发发送锁。
- **体验与安全**：变量编辑器跨分组搜索/无碰撞路径键/非 stat_data 删除整树覆盖/锁持久化；统筹与策划桌面拖放上传；主题即时切换；备份提示与安全过滤；特征冲突与注入文本转义；预设/变量桥/图库 ZIP/URL/原型链/ReDoS 等加固。
- **中转与记忆策略**：超时零重试；仅统筹开启工具时最多一次非超时重试，连续两次报错停止；超时兜底改为 10 分钟无回复且流式 chunk 重置计时；跨卡记忆注入 10 万 token 超限仅提醒、不截断不拦截。

## v2.0.9 (2026-12-15)
- **三部门纯闲聊单段统一显示气泡框**：放宽统筹、策划、质检三部门纯闲聊 `.mkw-casual-seg` 气泡框的 `length > 1` 限制，单段短句闲聊也统一渲染微信式气泡框；同步给策划部补齐空正文防空壳气泡守卫，并保持工作模式/补丁/工具/报错全宽无边框零影响。
- **消除质检双层套框与统筹闲聊出戏降级提示**：剥离 `.mkw-ad-card.mkw-casual-seg .mkw-ad-prose` 内层背景与边框避免双层套框；统筹纯闲聊气泡隐藏出戏的橙色「自动关闭统筹工具并降级为单轮回复」提示条（工作模式工具降级提示正常保留）。

## v2.0.8 (2026-12-15)
- **顺时针科学排班（零 16 小时连班、零“晚接早”）**：重构 `personas.js` 三部门每日轮换顺序——策划组（4 人）按「早班 → 次日晚班 → 次日公休 → 后天夜班 → 再后天早班」顺时针轮转，每两班严格间隔 24 小时；统筹/质检组（3 人）按「早班 → 次日远程夜班+晚班 → 次日全天公休（连休 32 小时）」轮转，彻底消灭晚班后隔 8 小时接早班的魔鬼排班，且全员严格杜绝连续 16 小时连班。
- **跨班次热重开自动刷新**：将三部门实时班次键（`getCurrentShiftSlotKey`）并入 `openModal()`、页签秒切缓存 `_tabRenderedSig` 及质检 `refreshOnCardChange` 签名，手机/电脑挂后台跨过换班点后重开面板或切页签立刻刷新在岗同事与 `(上班)/(下班)/(远程)` 状态标签。

## v2.0.7 (2026-12-15)
- **三部门纯脚本分流统一收口与防偷跑**：在 `llmClient.js` 抽离三部门共用的 `SHARED_OFFICE_WORK_REGEX` 通用办公/方案/拍板/改动/核查词表，并同步接入质检部 `isCasualDiagPrompt`，彻底解决“先用方案一吧，以后觉得不合适再找你改”等高频办公口语漏进闲聊模型偷跑一次的问题。
- **连续工作讨论态延续**：`decideCasualOrWorkRoute` 扩充 `prevWasRecentWork`（上一条为 30 分钟内工作模式回复，不限于已吐补丁）与 `WORK_FOLLOWUP_HEAD_REGEX` / `WORK_FOLLOWUP_BODY_REGEX`，同时加设 `CASUAL_CLOSING_REGEX`（晚安/吃饭/下班/辛苦了等）防误判，保证连续讨论方案直达工作通道、聊完切日常仍顺滑走闲聊。

## v2.0.0 (2026-12-14)
- **日常高频使用体验 10 项定点修复（不改动自适应排版、不引入过度防御逻辑）**：
  1. 修复角色卡服务 CSRF 请求头拼写错误（`getCardRequestHeaders` → `getRequestHeaders`），确保写卡/开场白接口携带完整令牌。
  2. 统一插件名称为模板动态拼接（`幕后工坊${EXT_VERSION}`），彻底消除版本升级遗漏。
  3. 完善世界书原生条目到 Helper 格式的完整字段保留（position/depth/role/probability/recursion/sticky/cooldown/delay/scanDepth/selectiveLogic）、严格数值校验（拒绝 `null`/空串误转 `0`）及 REST 提交前剥离内部 `_helperMeta`。
  4. 修复对话框及搜索输入框残留 `data-mkw-dirty` 导致误阻断跨页签同步的问题，并在打开变量编辑器弹窗时暂停底层轮询覆写。
  5. 修复预设另存为（`cloneAsName`）时可能丢失 `extensions` 等扩展元数据的问题，统一经过安全载荷构建。
  6. 修复自动质检楼层去重时机过早问题：仅在非闲聊且诊断成功返回后标记该楼层已诊断，断网/报错或闲聊不再误封该楼层自动质检。
  7. 修复本地同人图鉴多关键词搜索被前 120 条单词命中截断的问题（改为高分替换淘汰），并补齐作品名召回路径的 `source` 字段与纯人类特征过滤。
  8. 修复本地相册大图查看器快速翻页或关闭时的异步竞态，杜绝旧图回写与 ObjectURL 内存泄漏。
  9. 修复变量编辑器输入负号/清空/非法字符时被强制重置为 `0` 及新增根节点把 `Infinity`/空格误转数字的问题。
  10. 修复 iPhone/iPad 横屏刘海区悬浮球贴边遮挡（纳入 `safeLeft`/`safeRight`），并为触控端小图标按钮扩展透明热区。

## v1.9.34 (2026-12-14)
- **第二批 P1 清零（6 项）**：
  - `P1-06`：`autoDiag.js` `rerunDiagnosis` 首行增加 `isBusy` 守卫，并发重跑不再误删旧诊断历史。
  - `P1-07`：`DiagAssistant.dispose()` 联动调用 `AutoDiagUi.dispose()` 消除监听器泄漏，且 `AutoDiagUi.render()` 入口复位 `disposed = false` 彻底杜绝重挂载白屏。
  - `P1-08`：`autoDiag.js` `onContextSwitched` 对 `nextKey !== loadedKey` 改为尾部防抖与二次校验，快速 `A→B→A` 切卡不再丢末次事件。
  - `P1-10`：`albumUi.js` 新增 `disposeAlbumUi()` 统一清理挂起定时器并重置 `eventsBound = false`，接入主窗销毁钩子，DOM 重建后相册按钮恢复响应。
  - `P1-11`：`albumUi.js` 全部 12 处异步 IDB 写入补齐 `try/catch` 与 Toast 报错，先落盘再提交内存态，杜绝 `QuotaExceededError` 引发 `unhandledRejection` 与状态分裂。
  - `P1-12`：`albumUi.js` `hydrateVisibleAlbumThumbs` 改用 `querySelectorAll` 精确属性值比对，彻底消除特殊字符 `pid` 导致的 `SyntaxError`。
- **4 组高价值 P2 加固**：
  - 统筹待发图片预览补齐 `esc(im.dataUrl)`；
  - 5 处高频搜索框（`#tr_alb_shelf_search`、`#mkw_ve_search`、`#mkw_anchor_q`、`#mkw_pm_search`、`#tr_ep_model_filter`）统一补齐 150 ms 防抖与卸载清理；
  - `inspect_st_environment` / `inspect_extension_detail` 补齐 `AbortController` 超时与纯标点查询拦截，`PresetBridge` 增加 `safeClone` 兜底，`VariableBridge` 拦截浮点楼层与数组补丁，`sendViaSTProfile` 报错与异常日志全面脱敏；
  - `syncAllCloudStateFromHost` 补齐诊断日志，`loadExternalKB` 与 `albumListAll` / `albumListAllPhotos` 增加单调序号/代际竞态锁防止旧读覆盖新态。
- **切部门与抽屉流畅度优化**：
  - 切部门改用缓存节点 + `requestAnimationFrame` 零死等调度，六部门统一脏签名秒切，策划/运维次级面板延后一帧加载；
  - 统筹顶部面板开关（`▾ 面板` / `▴ 收起`）改为原地显隐，不再整树重绘聊天流；
  - 主窗 `ResizeObserver` 接入 `requestAnimationFrame` 节流；
  - `.tr-pane` 与 `.tr-sub-sheet` 补充 CSS `contain` 隔离，移动端抽屉弹窗启用 GPU `translate3d` + `will-change: transform, opacity`，移除低效 `transition: all`。

## v1.9.33 (2026-12-14)
- **基线同步**：完整同步 `幕后工坊1.9.32-自适应版` 的自适应双端 UI 与全部样式修正。
- **闲聊多段气泡恢复（方案 A）**：保留工作回复的无框轻量化自适应风格，为统筹、策划、质检三部门的纯闲聊多段气泡新增 `.mkw-casual-seg` 轻气泡边框、圆角与留白层次，兼容浅色/深色主题。
- **彻底移除策划页环境扫描与冲突预警**：按删功能 SOP 彻底移除 `#tr_expert_env_card`、`renderExpertEnvScan`、`detectEnvironmentConflicts`、`buildGlobalAuthorizedContext` 与废弃 `expertGlobalAuth` 字段；保留统筹页 `🧩 正则脚本` 抽屉资产扫描能力。
- **第一批核心 P1 缺陷修复（12 项）**：
  - `P1-01`：`presetAi.js` 的 `json_set` 与 `set_field` 拦截 `__proto__`/`constructor`/`prototype` 原型链污染。
  - `P1-02`：`getCurrentCharInfo()` 入口优先拦截 `ctx.groupId`，修复群聊误绑单人角色卡（Gate 2 C-13）。
  - `P1-03`：`normalizeHelperEntry` / `toHelperEntries` 透传并保留 TavernHelper 世界书条目的高级字段（position/depth/role/probability/recursion/effect/scan_depth/logic）。
  - `P1-04`：`checkDangerousCode` 补齐解构赋值、`.constructor` 变量赋值、`Reflect.get/construct/apply` 与 `createElement("script"|"iframe")` 拦截（零后行断言）。
  - `P1-05`：`normalizeCardBaseName` 改写为线性时间正则，彻底消除 ReDoS 回溯卡顿。
  - `P1-09`：图库采集与灯箱/外链保存统一经 `isSafeAlbumImageUrl` 协议白名单校验，拦截 `javascript:`、`data:text/html` 与 `data:image/svg+xml`，外链打开附带 `noopener,noreferrer`。
  - `P1-13`：图库 ZIP 解压增加条目数（200）、单图（20 MB）与总解压字节（80 MB）流式硬上限，防御 ZIP 炸弹。
  - `P1-14`：`mergeRemoteLedger` 合并后恢复时间升序排列，与 `record()` / `slice(-limit)` 约定一致。
  - `P1-15`：SSE 流式 `reader.read()` 包裹 `try/catch/finally`，确保异常释放锁、统一 `AbortError` 并脱敏记录诊断日志。
  - `P1-16`：修复 `focusout` 误清 `data-mkw-dirty` 导致前台云同步覆盖未提交表单（Gate 2 C-08）。
  - `P1-17`：`compressPersonaMemoryIfNeeded` 落盘长期记忆后重读最新队列，仅剥离已压缩前缀，不丢弃压缩期间新发消息。
  - `P1-18`：`hydratePersonaMemory` 与 `hydrateAllPersonaMemories` 在 IndexedDB 缺失时统一回退读取 `localStorage` 备份。

## v1.9.18 (2026-12-14)
- **新增「清空脚本本地数据」下拉区（内嵌于运维页「备份与回滚快照」）**：紧凑纯红警示样式，支持实时本地存储分布条、「保留 API 配置 / 全部清空」双模式切换、先导出备份与内联输入「清空」防误触确认，物理清除本脚本 3 个独立 IndexedDB 库与专属缓存键，100% 不触碰酒馆本体数据。
- **全量修复 v1.9.16 极端压测 P0 / P1 / P2 与高性价比 P3 共 30 项缺陷**：
  - **P0 (D-01)**：打通统筹部 `forceMode: 'index'` → `basketIndexMode` 参数链并显式声明索引阈值常量，大文件防误触与 413 卡片按需目录重发全面生效。
  - **P1 (D-02～D-08)**：补齐 `buildEntriesFromData` `marker` 字段并叠加 `isSystemAnchor` 双重拦截；修正策划部实时预算徽标读取 `cfg.context.worldbookSelections`；统一纯传图占位词杜绝误入闲聊；支持 PNG 压缩 `iTXt`/`zTXt` 解压后再判别 NSFW；补强日志脱敏正则（JSON 闭合引号 + `Authorization: Basic` + `diagnosis` 落盘脱敏）；修复 10 轮热重载 `requestIdleCallback` 与 `MKW_Updater` 定时器泄漏；主弹窗 `Escape` 优先关闭 `#mkw_ps_viewer`。
  - **P2/P3 (D-09～D-27, D-29～D-30)**：修复 413 建议文案透出、统筹四图折叠 `↻` 一键唤醒、策划历史图休眠按钮、变量编辑器顶栏脏黄点同步/锁保护/空搜索态、选角 `entries` 导入保留预计算 `traits`/`isSkin`、清理图库灯箱死查询、热更新下载并发锁、SSE 省略 `index` 同前缀与驼峰拆片工具解析、羁绊 `countedDates` 格式校验与 `clearBondForPersona` Promise 竞态、交接班混合窗口班次称谓对齐、二级遮罩 `z-index` 不遮挡 Toast、工具脱敏放行良性键、`AbortError` 保留、`resolvePersonaMemoryConfig` 空值不误钳位。

## [2.0.6] - 2026-12-15
### 修复与体验优化
- **三部门跨部门交接单全链路闭环**：
  - 携带跨部门交接单时，策划 / 统筹 / 质检三部门一律强制走工作通道（`decideCasualOrWorkRoute` 新增 `hasPendingHandoff: true` 优先判工作），不再因用户只打了简短口语而被误判为闲聊。
  - **发完缩小留在对话流中**：点发送后收起输入框上方的待发横幅，同时把交接单缩小成紧凑半透明回执卡片（`.mkw-msg-handoff-chip`）嵌进用户消息气泡内，随聊天记录一起滚动并支持重试保留。
  - **严格防误触空发送**：仅当存在未撤回的交接单时允许留空直接点发送；平时无单子且无附件/图片时依然 100% 拦截空发送，杜绝误触。
  - **补齐 `[MKW_ESCALATE_WORK]` 拦截升级与剥离**：策划闲聊模型一旦返回 `[MKW_ESCALATE_WORK]` 自动无缝升级重跑工作模型，且全项目 `stripAiThinkingAndWrappers` 强制剥离该内部标记，永不裸露在气泡中。

## [2.0.5] - 2026-12-15
### 修复
- **修复质检自动诊断覆盖历史已渲染楼层状态栏的问题**：
  - `src/modules/diag_assistant/autoDiag.js`：`refreshHostFloorUi` 在自动诊断且本楼状态栏已展开时的早退分支改为传 `{ skipGlobalBroadcast: true }`（且 `mesModified` 时不再跳过单楼落盘刷新），彻底杜绝向全页面广播 `mag_variable_update_ended` / `mvu_variable_update_ended` / `variable_updated`。
  - `src/bridges/variableBridge.js`：`notifyMvuDataUpdated` 在指定具体楼层（`floor >= 0`）时默认 `skipGlobalBroadcast: true`；`ensureFloorStatData` 本楼已有 `stat_data` 分支补齐 `{ skipGlobalBroadcast: true }`；`patchVariables` 在单楼写入时默认关闭全局广播。
  - `src/modules/diag_assistant/varEditor.js`：变量编辑器按具体楼层应用修改时显式启用楼层隔离（`writeChatVars: loadedFloor < 0`、`skipGlobalBroadcast: loadedFloor >= 0`）。

## [1.9.17] (2026-12-14)
- **口语化称呼/人名定向传话**：茶水间小黑板支持自然口语带话（「告诉/跟…说/叫/让/提醒」+ 10 位同事姓名/昵称或部门/班次），新增 `targetIds` 精准定向投递（点名只送本人、部门只送该组、大家/你们全员广播），并新增无显式动词的群体值班关怀自动共享，继续严守 15 类隐私黑名单与背后吐槽拦截。
- **提示词零例句去重优化**：茶水间带话与公开动态注入改为纯客观事实 + 抽象原则（零具体台词示例防复读），精简 `buildCasualSystemPrompt` 冗余指令，保留单次消费锁防多轮重复。

# 更新日志（CHANGELOG）

## [1.9.16] (2026-12-14)
- **全局上下文预算与 25MB 附件篮子**：解除 80 万 Token 上传硬拦并保留单文件 10MB 内存保护，统筹篮子扩容至 25MB；策划工作台顶栏新增可点击的全局 Token 预算胶囊（三档静音色阶：35 万以下灰、35–80 万琥珀、80 万以上红，点击查看明细且永不拦截发送）；上游返回 `400 context_length` / `413 payload_too_large` 时给出中文排查建议并自动回填用户输入。
- **统筹工具按需索引模式**：统筹室工具链升级为按需索引读取，降低冷启动与大上下文轮次的无效注入开销。
- **全自动 4 图滑动窗口保活**：策划工作台历史消息先过滤其他同事私聊再计算 4 图滑动窗口（遵循休眠/强制唤醒标记），窗口内图片自动以多模态方式保活，超出窗口的旧图自动折叠为 `[历史图片：文件名（已自动折叠）]`；闲聊模式仅保活同人设可见历史闲聊图片，不混入历史工作图片。
- **意图驱动带图分流与看图开关**：运维页「日常闲聊统一 API 分流」新增「闲聊模型支持看图」开关（关闭时带图闲聊自动借用工作模型看图，仍走轻量闲聊路线）。
- **策划部与闲聊严格单次调用隔离**：移除策划部多轮工具循环与 `executeMokaToolCall` 调用，工作通道仅在启用 `display_stream` 时发起严格单次请求，闲聊通道严格单次且零工具；闲聊轮次结束后自动为对应用户消息打标，切换同事立即同时隐藏私聊提问（含私聊图片）与回复。

## v1.9.15 (2026-12-14)
- **纯文字常驻按钮与旧称清理**：酒馆助手常驻快捷按钮名统一为纯文字 `幕后工坊`（移除图标/Emoji，同时保持旧版兼容按钮绑定）；清理 `ui.js`、`main.css`、`constants.js`、`assembler.js` 中的旧版注释、写死版本号及旧称导出名（`幕后工坊预设_` / `幕后工坊`）。
- **策划工作台与跨帧稳定性修复**：
  - 修复 `runChatTurn` 清空 `pendingAttachments` 后导致 `decideCasualOrWorkRoute` 与 `looksLikeChatWork` 读到空数组的缺陷，改为读取本轮已捕获的附件快照；
  - 修复 `#tr_pmem_export_btn` 与 `renderPersonaMemoryCard` 中裸 `document` 调用，统一改用 `getTopWin().document`；
  - 为 `openModal` 尾部 `requestAnimationFrame` 记录 ID 并在卸载清理与关窗时执行 `cancelAnimationFrame`。
- **无障碍、焦点管理与层级适配**：
  - `onModalKeydown` 的 `Tab` 焦点循环优先限定在最顶层打开的子弹窗（`.tr-sub-mask.open` / `.mkw-ve-modal.open` / `#tr_ver_pop.open` / `#mkw_ps_viewer`），无子弹窗时回落主弹窗；
  - 为 `#tr_ver_btn` 与 `.tr-entry-row` 补齐 `Enter`/`Space` 键盘触发点击；
  - `#trtp_wn_toast` 层级提升至 `2147483647`、`.tr-ver-pop` 提升至 `95`（高于 `.tr-hd-more-pop` 的 `90`）；主弹窗 `min-width` 改为 `min(280px, calc(100vw - 16px))` 适配超窄视口；修复 `class="tr-select"`、`var(--tr-bd)` 与死 DOM 查询及冗余参数。

## v1.9.14 (2026-12-14)
- **酒馆原生 Git 扩展支持**：根目录新增 `manifest.json` 与 ES 模块入口 `index.js`（构建脚本自动同步版本号），支持在 SillyTavern「扩展 → 安装扩展」中直接粘贴 `https://github.com/xhy1007/moka-workshop` 安装并由酒馆原生一键拉取更新，同时保留酒馆助手 JSON 单文件双兼容。
- **版本更新交互与热启动 4 项实测缺陷修复**：
  - 修复点击「检查更新」或「确认更新」后因按钮重渲染脱离 DOM 导致事件冒泡误关 `#tr_ver_pop` 浮层的问题；
  - 打开工坊主弹窗时增加 10 分钟节流静默补检，发现新版立即弹出 Toast 提醒（同一远端版本仅提示一次）；
  - 修复 `boot()` 未等待 `tryHotBootCachedBundle()` 导致的旧版与热更新新版双实例竞态；
  - 将酒馆助手快捷按钮名固定为 `🪄 幕后工坊`（并向下兼容绑定 `1.9.6`–`1.9.20` 旧版带版本号按钮），彻底解决热更新后输入框常驻按钮失联问题。

## v1.9.13 (2026-12-14)
- **版本更新弹窗极简通栏改版（方案 A）**：移除「下载更新」按钮，底部改为单颗全宽主按钮（`检查更新` → `确认更新` → `再点一次开始更新` → `校验中...` → `立即刷新生效`），交互聚焦于直连/VPN 双通道自动校验更新。

## v1.9.12 (2026-12-14)
- **在线更新直连 + VPN 双通道根治**：`checkForUpdate` 改为并发竞速 GitHub Releases API（VPN 实时源）+ `data.jsdelivr.com` 标签列表 API（国内直连实时源）+ 各 `version.json` 镜像，汇总取语义化版本号最高者，并按精确 tag（`@vX.X.X`）拉取清单与安装包，彻底摆脱 jsDelivr `@main` 12 小时旧缓存。
- **防降级保护与手机端确认修复**：`performAtomicUpdate` 与 `downloadLatestJsonPackage` 新增严格版本下限拦截（绝不误下旧版）；将「确认更新」的原生 `window.confirm` 替换为弹窗内二次点击确认，杜绝酒馆隐藏 iframe / 手机 WebView 静默吞掉弹窗导致「点了没反应」；下载超时放宽至 30 秒并放开 Tauri 客户端协议的开机静默检测。

## v1.9.11 (2026-12-14)
- **P0 核心修复**：修复统筹草稿 `applyOpsToDraftEntries` 对 `patches`/`insertMode` 的新格式支持及 `dry_run_preset_patch` 拦截详情字段透出；HTTP 400 不兼容回退重试时剥离 `tools`/`tool_choice`（正常请求与内置破限 100% 保持原样）；将思考标签未闭合检测替换为线性时间扫描杜绝 ReDoS；移除 `.tr-body` 的 `contain: layout` 避免困住 `position: fixed` 子弹窗。
- **P1/P2 稳定性与体验加固**：兼容 SSE 省略 `index`/`id` 的工具调用续传分片；修复预设正则/脚本 `oai_settings` 与 `TavernHelper_scripts` 兜底及 `#mkw_ps_viewer` 的 Escape 关闭栈；修复 IDB 回填 `localStorage`、外挂库写盘顺序、删除 API 端点同步闲聊草稿、个人记忆彻底清理内存缓存、世界书变更刷新全局套皮缓存、数组导入图鉴保留 `traits`/`isSkin`；质检写回楼层补全持久参数并加 `isBusy` 并发锁与请求令牌；悬浮胶囊补充宿主级拖拽兜底监听；图库 `albumLastRead` 移至灯箱渲染处；补全 13 处裸 `localStorage` 异常捕获与卸载清理；修复 `auth(?!or(?!iz))` 脱敏误伤 `author` 与正则替换模板高危代码校验。
- **CI 与开源仓库规范**：修复 `tests/run-tests.mjs` 在 Node 20+ 下的 `vm` 沙盒属性删除兼容问题，升级 `.github/workflows/release.yml` 至 Node 22 LTS，并在仓库根目录补全 `LICENSE`（AGPL-3.0）。

## v1.9.8 (2026-12-13)

### 七路全功能实测 P0/P1 全量修复与 CI 构建修复
- **统筹工具 5 大拦截根治**：业务工具轮次剥离默认破限 `display_stream` 防止抢占提前结束；闲聊分流传入真实勾选计数并保护已开启的统筹工具路由；SSE `delta.tool_calls` 缺 `index` 按 `id`/活跃槽位归并、重复下发完整工具名防 `+=` 拼串、非 SSE 兜底放开 600 字符截断并解析 `tool_calls`；`inspect_regex_scripts` 补齐原生 `oai_settings` 回退。
- **10 项 P0 阻断全量清零**：消除 `llmClient.js` / `contextCollector.js` / `presetAi.js` 全部 3 处残留 `<think>` 二次方 ReDoS；修复统筹室 `validateOperations()` 平铺解包错配；修复质检 `#mkw_ad_load_more_btn` 调用未定义 `renderChat(false)` 崩溃；`openSnapDB()` 补齐全部 4 张 ObjectStore；`storage.js` 与 `albumService.js` 全部 IndexedDB 事务补齐 `tx.onabort` 防死锁；修复图库 `showChar = false` 与 `chat` 缓存读取遗漏；茶水间隐私黑名单新增去分隔符归一化与 `github_pat_`/JWT/社交别名/医疗财务全拦截。
- **质检、策划、选角、图库与三端核心 P1 修复**：补齐质检停止按钮 `#mkw_ad_stop`、子开关真实禁用与撤回刷新；修复变量编辑器数组标脏/类型损坏/单值根键/锁保护；`extensionBridge` 改安全深拷贝防 `DataCloneError`；修复角色卡 `name` 修改丢失、EJS 含 URL 字符串误杀、改卡详情弹窗权限绕过与 `bindChk` 闭包陈旧；修复选角中文性别 `` 与外文 `·` 人名误判、冷启动水合与搜索截断；修复更新器 `remoteVersion` 跳线、iOS 短屏 16px 权重、安全区钳位与 290px 窄窗悬浮球边界。
- **开源仓库 CI 修复**：补齐根目录 `package.json`（`"type": "module"`）解决 GitHub Actions 自动发版 ES Module 报错，并将 `README.md` 协议统一为 `AGPL-3.0`。

## v1.9.7 (2026-12-13)

### 极端压测安全与稳定性加固
- **热更新与顶栏浮层**：修复顶栏版本浮层在部分场景调用未定义 `escapeHtml()` 导致的点击报错；新增纯 JS SHA-256 兜底实现，彻底消除 HTTP 局域网无 `crypto.subtle` 环境的校验降级风险；将镜像合法性校验前移至镜像循环内部，镜像 1 返回超长 HTML 错误页时自动降级至镜像 2–4。
- **三入口与生命周期**：悬浮球拖拽新增 `Number.isFinite` 坐标防御，阻断 `NaN` 坐标污染；独立解绑 `window.resize` 与 `pagehide` 监听器及延迟定时器，销毁重装零残留。
- **10 人记忆与羁绊数据**：修复 `clearPersonaMemoriesHard` 遗漏 `W1~W4` 的冷存储清理漏洞；加固 `importAllPersonaMemoryBundle` 校验，拦截非法数组覆盖已有长期记忆；`normalizeBondRecord` 对异常负数/`Infinity`/超限时间戳做硬夹紧；茶水间隐私黑名单扩展至 15 类敏感信息（手机号/身份证/银行卡/API 密钥/微信号/邮箱/密码/住址/实名/医疗精神科/薪资负债/情感私密/同事吐槽）且全量零正则后行断言。
- **AI 响应解析与补丁校验**：`stripAiThinkingAndWrappers` 升级为线性时间 $O(N)$ 栈式扫描器，免疫 40,000 标签 ReDoS 并精准处理嵌套/未闭合思维链标签与多段连续时间戳；SSE 流结束显式刷新 UTF-8 多字节尾缓冲；`validateEjsSyntax` 支持多行模板字符串并拦截未闭合英文引号；`validateOperations` 硬拦截 `find: ""` 空查找补丁。
- **生活化与旧端兼容**：对齐 22:30–23:59（晚班）与 07:30–07:59（快下夜班前）饭点播报班次口供；统一茶水间与离线日志经由 `getTopWin().localStorage` 读写防跨 iframe 失联；时钟回拨负差值归零拦截；`main.css` 全部 6 处 `dvh` 补齐 `vh` 前置回退，兼容旧版 iOS Safari 与 Android WebView。

## v1.9.6 (2026-12-13)
- 顶栏版本号升级为可点击入口：无新版时保持纯灰胶囊，检测到新版时显示绿色极小字「更新」，点击展开顶栏浮层。
- 接入 GitHub 开源仓库（`xhy1007/moka-workshop`）自动检测与手动原子更新（SHA-256 + 语法预检 + 启动异常自动回滚），并排保留「下载新包」手动导入入口。
- 新增三入口快捷设置：酒馆魔法棒菜单（默认仅开此项）、聊天输入框旁图标、可拖动贴边半球悬浮球，内置至少保留 1 个入口的防失联校验。

## v1.9.5 (2026-12-13)
- 修复连续点击「重试」导致个人记忆重复写入与好感轮次双计的问题。
- 自动剥离模型回复开头误仿写的 `[HH:MM]` 时间戳。
- 内置 `structuredClone` 兜底垫片，补齐旧版安卓 WebView 与 iOS WKWebView 兼容性。
