# 重构基线说明（批次 0）

## 目标

本文件用于冻结《幕后工坊》的结构重构基线：后续拆分模块、抽取公共层、收敛状态时，功能行为、提示词、世界书写入/回滚结果、存储协议与旧用户数据兼容性必须保持不变。

重构版正式发布命名为「幕后工坊2.1.6」；脚本内部 id 仍为 st-waneng-assistant-137，EXT_VERSION 自 2.1.6 起为 2.1.6。

## 兼容红线

1. 脚本 id、按钮名称、现有 DOM id/class、宿主事件名、挂载点保持不变。
2. 现有存储 key / 命名空间 / IDB 记录结构保持不变，例如：
   - st_tongren_taopi_cfg_v1 配置
   - st_moka_chat_last_v1::* / st_moka_diag_last_v1::* / st_moka_scoped_*_v1::*
   - chat_session::* / diag_session::* / scoped_session::*
   - 新增归档 key *::archive_v1 与 archivedHistory 返回字段保持兼容
   - 快照、原始元文件、人设记忆、图库、草稿等既有存储协议保持不变
3. 世界书宿主调用顺序与降级链保持不变：saveWorldInfo / createOrReplaceWorldbook / REST 兜底，render 参数、缓存失效与 WORLDINFO_UPDATED 同步策略保持不变。
4. UI 设计、布局、文案、内联样式与现代浏览器视觉保持不变；旧浏览器 fallback 不改变现代浏览器输出。
5. 所有数据格式变更必须可迁移、旧字段只增不删；清空会话时同步清理对应归档。
6. 不得弱化脚本内置破限：`src/core/defaultStandards.js`、`src/core/llmClient.js`（JB_ENTRIES / jbBridge / buildModulePresetSplit）、`src/modules/preset_studio/presetAi.js` 与 `jbBuildMessages` 的提示词输出哈希必须与 golden 一致；结构重构只允许移动函数，不得删改提示词、工具通道或破限回退逻辑。

## 基线层

### 1. 既有回归套件（每次改动都跑）

- node tests/run-tests.mjs
- node tests/e2e-sillytavern-audit.mjs
- node tests/sim-60day-living-workshop.mjs
- node tests/stress-verify-v196.mjs
- node tests/zz-mobile-smoke.mjs
- 大规模/长历史：node tests/zz-big-audit.mjs（耗时略长，至少在每个批次收尾跑一次）
- 历史专项审计：tests/batch1*、batch2*、v20x*、v21x* 等；无 Chromium 时浏览器测试会显式跳过。
- 统筹模板专项（重构批次2）：node tests/refactor-batch2-preset-templates.mjs（独立加载 helpers/templates，覆盖全部抽屉与查看器模式）。
- UI 模块拆分后：静态断言统一通过 tests/source-helpers.mjs 聚合读取拆分后的 UI 源文件，保持原断言语义不变。

### 2. 重构基线契约审计（新增）

文件：tests/refactor-baseline-audit.mjs
Golden：tests/golden/refactor-baseline.json

覆盖：

- 旧数据兼容：v1.2.5 旧配置、旧 localStorage 会话记录、旧 IDB 记录（无 archivedHistory/无归档 key）在升级后均可读取；
- 存储协议：策划卡/质检 60 条上限、scoped 120 条上限、裁剪前归档 30/90 条、无新裁剪时保留归档、localStorage 兜底 24 条、清空会话同步清归档、富字段往返；
- 提示词：套皮与角色卡改造工作流、模板、协议提示词、闲聊系统提示词、jbBridge、jbBuildMessages、路由归一化输出的长度与哈希；
- 上下文：collectFullContext 的正文长度/哈希、非枚举 text 约束、来源世界书/条目集合、文本清洗与操作解析；
- 世界书写入/回滚：applyOperationsWithSnapshot 的 stats、快照 deltas、writtenBooks、宿主写入调用，以及 rollbackSnapshot 后的完整条目哈希。

运行：

    node tests/refactor-baseline-audit.mjs

只有确认是有意的功能/产品行为变更时，才允许更新 golden：

    node tests/refactor-baseline-audit.mjs --update

更新后必须人工审查 tests/golden/refactor-baseline.json 的 diff，并在批次说明中写明原因。

## 变更归类与回归范围

纯结构重构与非纯重构行为改动（世界书 5 分钟缓存/事件同步、宿主按需刷新、增量 DOM 局部补丁、会话 archive_v1 归档等）统一记录在 docs/REFACTOR_CHANGELOG.md，后续排查与回归以该清单为准。

## 每批改造流程

1. 改动前先跑通 refactor-baseline-audit + 核心回归；
2. 只做等价重构，保持兼容红线；
3. 改动后再跑 refactor-baseline-audit + run-tests + e2e，批次收尾跑 zz-big-audit；
4. 若 golden 意外变化，先定位是重构破坏了契约，而不是直接 --update；
5. 每批保留旧版 JSON 作为回退版本，并交付新的「幕后工坊重构版」JSON。
