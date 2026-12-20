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
const VERSION = '2.4.8';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';
const CHANGELOG = [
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
