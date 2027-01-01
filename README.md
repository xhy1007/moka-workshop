# 幕后工坊（Moka Workshop）

SillyTavern / TauriTavern 酒馆助手多部门协作脚本，采用 **AGPL-3.0** 协议开源。兼容安卓网页版/TT 客户端、iOS 网页版/TT 客户端与桌面端浏览器。

当前版本：**2.8.2**（完全兼容旧版数据与备份）。

## 核心功能

- **六部门协作工作台**：统筹（预设编修与正则/文件缝合）、策划（角色卡与世界书精修、应用前审核与一键撤销）、质检（楼层变量与状态栏自动诊断）、选角（同人套皮向导）、图库（按卡整理的本地封面书架）、运维（API 线路、破限预设、分部门路由与原始元文件封存）。
- **10 位工坊同事与三层长期记忆**：内置 10 位自动三班倒、3 天轮班的幕后同事，支持跨卡独立累计记忆、个人记忆按需导入导出与真物理删除，也可随时在运维页切回「冷静工具人」模式。
- **安全可控的在线更新**：启动时仅静默比对 `dist/version.json`，检测到新版时在顶栏版本号旁显示绿色极小字「更新」，必须由玩家手动点击更新；下载完成后经 SHA-256 完整性与语法预检才原子替换并保留旧版回滚，也可随时点击「下载新包」在酒馆助手手动删旧导新。
- **双入口快捷设置与松烟竖耳悬浮签**：点击顶栏版本号可自由勾选常驻入口——酒馆魔法棒菜单（默认开启）与全新「松烟竖耳悬浮签」（单点呼出、拖动贴边，至少保留 1 个入口防失联）。

## 安装与更新

1. 前往 [Releases](https://github.com/xhy1007/moka-workshop/releases/latest) 下载最新版 `幕后工坊x.x.x.json`（或使用本仓库 `dist/moka-workshop.json`）。
2. 在酒馆打开 **酒馆助手（JS-Slash-Runner / TavernHelper）→ 全局脚本 → 导入**。
3. 刷新页面后，在聊天框左下角 **魔法棒菜单** 中打开「幕后工坊」。

## 本地构建与测试

```bash
node scripts/build.mjs
node tests/regression-2.8.2.mjs
node tests/boot-smoke-2.8.2.mjs
node tests/studio-context-2.8.2.mjs
node tests/undercurrent-takeover-2.8.2.mjs
node tests/preset-compat-2.8.2.mjs
node tests/diag-context-2.8.2.mjs
node tests/model-fetch-2.8.2.mjs
```

构建会校验全部源码模块语法，并在 `dist/` 生成安装 JSON、单文件 JS 与 `version.json`。

## 开源协议

本项目基于 [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) 开源。
