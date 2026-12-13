# 《魔卡工坊 Dev》树状模块化架构说明

- **脚本临时名称**：`魔卡工坊_Dev`（按钮名 `🧪 魔卡工坊Dev`，独立 DOM ID 前缀 `trtp_dev_*`，可与旧版 `魔卡工坊 v1.2.5` 共存调试）
- **老版本数据兼容**：完整保留 `st_tongren_taopi_cfg_v1`、`ST_Tongren_Taopi_DB_v1`、`ST_Moka_Album_DB_v1`、`st_tongren_taopi_pending_tx_v1` 存储键
- **模块变更**：已移除 `🎨 绘图` 预留模块，替换为通过 `MKW_TabRegistry` 独立注册挂载的 `🩺 变量诊断` 插件位
- **常用命令**：
  - `npm run build`：校验全部模块并生成 `dist/魔卡工坊_Dev_v2.0.0-dev.json`
  - `npm test`：在本地 Node 模拟酒馆/TT DOM 环境下执行全量自检
