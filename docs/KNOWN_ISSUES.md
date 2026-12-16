# 已知问题与待办（非阻塞）

## 图库列表封面首次显示为灰底占位（已关闭）

- 原现象：首次切到「图库」时卡片封面短暂显示灰底占位，点进图库再退出后恢复。
- 用户实测反馈（重构批次3）：图库已正常，仅首次加载稍慢，整体体感流畅；当前不再作为待修问题跟踪。
- 备注：本批未改图库逻辑；如后续真实设备上再次复现，可再按“缩略图异步加载完成后局部替换封面”方向排查。

## 初代模式旧称清理（第一层已完成，提示词标准名待第二层确认）

- 用户明确：当前只有统一的角色卡改造工作台，不存在初代模式之分；旧称属于初代遗留，后续注释、模块命名与文档统一使用中性称呼。
- 第一层（批次 22，已完成）：清理源码注释、模块标题、UI 隐藏注释、空分支与文档中的旧称；保留内部兼容字段（cardModSubMode / expertCardModules / activeCardModExpertId 等）与旧数据迁移。
- 第二层（待单独确认）：内置标准库中旧标准名/提示词标签（std_cardmod_normal / DEFAULT_CARDMOD_* 等）与相关测试；会改变提示词输出与 golden 哈希，需单独确认并逐项核对，不得弱化内置破限。
- 记录时间：批次 7 后登记，批次 22 完成第一层安全清理。

## QA 报告修复进度（第一、二、三、四批已完成）

- 第一批已完成：清空本地数据缓存引用错误（`_originBackupsCache` → 真实备份元缓存/外部知识库代际）、世界书慢读覆盖新写缓存与事件 2 秒吞更新、逐书写入元信息、多书写入部分失败自动回滚、会话归档重复追加与 UI 回载归档、`saveConfig` 远端分组合并、策划并发发送锁、统筹特征冲突文本转义；详见 `docs/REFACTOR_CHANGELOG.md` 第 6 节与 `tests/qa-first-batch-audit.mjs`。
- 第二批已完成：变量编辑器跨分组全局搜索与 `JSON.stringify(path)` 路径键、统筹无工具 400/422 降级重建附件上下文、`test_regex_live` 嵌套量词与样本长度防护、`inspect_chat_variables` 原型链拦截、图库 ZIP 反斜杠路径与 URL 引号/尖括号过滤、主题即时联动、备份提示、`PERSONA_IDS` 导出、预设 `create` 别名、变量桥空根键、茶水间注入过滤补漏、清库移除内联样式、图库遮罩 z-index；详见 `docs/REFACTOR_CHANGELOG.md` 第 7 节与 `tests/qa-second-batch-audit.mjs`（变量编辑器行为另由 `tests/run-tests.mjs` 末尾专项覆盖）。
- 第三批已完成：中转超时与重试策略（超时零重试；普通请求不重试；仅统筹开启工具时最多一次非超时重试，连续两次报错停止；400/422 降级失败不再发第三次）、电脑端拖放上传（统筹文件+图片，遵守 10MB 单文件 / 25MB 文件篮上限；策划仅图片；拖放区高亮/阻止默认打开/触屏跳过）、变量锁按角色卡持久化、`albumLastRead` 同步白名单、`autoDiagPill` 位置夹紧、图库 NSFW 下划线/中文词检测；详见 `docs/REFACTOR_CHANGELOG.md` 第 8 节与 `tests/qa-third-batch-audit.mjs`（拖放与变量锁行为另由 `tests/run-tests.mjs` 末尾专项覆盖）。
- 第四批已完成：质检 `ensureSessionLoaded` in-flight/切卡竞态修复；质检与统筹合并 `archivedHistory` 回载；变量编辑器非 `stat_data` 删除整树覆盖与空根清理；跨卡记忆注入 10 万 token 超限仅提醒（不拦截/不裁剪）；超时兜底改为 10 分钟无回复且流式 chunk 重置计时；回忆卡 `episodeCount` 按实际落盘上限返回；详见 `docs/REFACTOR_CHANGELOG.md` 第 9 节与 `tests/qa-fourth-batch-audit.mjs`（变量编辑器删除行为另由 `tests/run-tests.mjs` 末尾专项覆盖）。
- 按使用场景暂缓：P2-2 冷启秒进运维页短暂 0 进度、P2-3 极端 414KB 同步整块丢 `personaEss`、以及报告中的重度压测极端规模项；提示词与内置破限保持未动。
- 仍余提示词标准名第二层清理（需单独确认并更新 golden）。
