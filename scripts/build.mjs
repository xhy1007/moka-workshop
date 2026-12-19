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
const VERSION = '2.4.4';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';
const CHANGELOG = [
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
console.log('构建成功: ' + JS_MODULE_ORDER.length + ' 个模块校验通过 -> ' + path.relative(ROOT, versionedJsonOut) + ' (' + bundleJs.split('\n').length + ' 行, SHA-256: ' + sha256.slice(0, 12) + '...)');
