# 更新日志（CHANGELOG）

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
