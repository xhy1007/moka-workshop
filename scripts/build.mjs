// 自动化构建脚本：逐文件语法校验 -> 红线审计 -> 产出单文件 JS、酒馆助手 JSON 与在线更新清单 version.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assembleBundle, JS_MODULE_ORDER } from '../src/assembler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const VERSION = '2.1.9';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';

const CHANGELOG = [
  '2.1.9：三部门世界书搜索统一（书名/标题/主次关键词/正文，命中自动展开、按需加载、稳定排序）、触摸勾选统一（点框或点名称都可勾选，展开用独立按钮）',
  '策划页新增常驻参考书（仅策划、跨卡、全局配置），勾选过程不再实时重排；质检手动勾选改为追加自动规则而不是替换；统筹搜索工具补次关键词与跨书扫描',
  '图库采集默认勾选隐藏/轮播备选图；手机端策划页世界书搜索框与新建书区域收紧；交接单按角色优先策划/质检移交策划、软硬交接提示与职责文案统一',
  '2.1.8：修复策划页闲聊必定报 ReferenceError（lastWbAi 作用域错误），补齐策划闲聊消息组装回归测试',
  '2.1.7：预设多格式识别与未命中收口——支持 prompts 标准预设、entries 条目预设、单键包装（如 预设名.entries）、entries 对象映射与 prompts/entries 混用变体',
  '预设操作：fileOperations preset_ops 自动定位真实条目容器并适配 id/identifier 与 triggerMode/triggerWords/andTriggerWords 字段，绝不凭空创建顶层 prompts，写入后复核结构并展示未命中明细',
  '分流补强：上轮文件补丁有未命中/0 处生效也计为待办，扩充「没缝好/找不到/没生效/漏了/返工」等追问词，并在闲聊提示词中按需附加上轮工作交接提醒（默认提示词逐字不变）',
  '兼容性：不改提示词黄金基线、内置破限与旧数据格式；世界书/角色卡/plot 预设不会被误判为预设',
];

for (const rel of JS_MODULE_ORDER) {
  const full = path.join(ROOT, rel);
  execFileSync(process.execPath, ['--check', full], { stdio: 'inherit' });
}

const wbSrc = fs.readFileSync(path.join(ROOT, 'src/bridges/lorebookService.js'), 'utf8');
if (/content\s*[:=].*\(未验证\)/.test(wbSrc)) {
  throw new Error('红线违规: lorebookService.js 禁止写入 "(未验证)"');
}
const uiSrc = fs.readFileSync(path.join(ROOT, 'src/modules/workbench/ui.js'), 'utf8');
if (/data-tab="draw"|data-pane="draw"/.test(uiSrc)) {
  throw new Error('校验失败: 仍残留旧版绘图 tab/pane');
}

fs.mkdirSync(DIST, { recursive: true });
const bundleJs = assembleBundle(ROOT);

const fixedJsOut = path.join(DIST, 'moka-workshop.js');
const versionedJsOut = path.join(DIST, `backstage-workshop-${VERSION}.js`);
fs.writeFileSync(fixedJsOut, bundleJs, 'utf8');
fs.writeFileSync(versionedJsOut, bundleJs, 'utf8');
execFileSync(process.execPath, ['--check', fixedJsOut], { stdio: 'inherit' });

const sha256 = crypto.createHash('sha256').update(bundleJs, 'utf8').digest('hex');
const byteSize = Buffer.byteLength(bundleJs, 'utf8');

const tavernJson = {
  type: 'script',
  enabled: true,
  name: `幕后工坊${VERSION}`,
  id: 'st-waneng-assistant-137',
  info: `幕后工坊 ${VERSION}（三部门世界书搜索/触摸勾选统一，策划常驻参考书与稳定排序，质检手动勾选追加自动规则，图库采集默认隐藏图，交接单软硬引导优化；原版功能、提示词与内置破限 100% 兼容保留）`,
  button: {
    enabled: true,
    buttons: [{ name: '幕后工坊', visible: true }]
  },
  data: {},
  export_with: { data: false, button: true },
  content: bundleJs
};

const jsonPayload = JSON.stringify(tavernJson, null, 2);
const versionedJsonOut = path.join(DIST, `幕后工坊${VERSION}.json`);
const fixedJsonOut = path.join(DIST, 'moka-workshop.json');
fs.writeFileSync(versionedJsonOut, jsonPayload, 'utf8');
fs.writeFileSync(fixedJsonOut, jsonPayload, 'utf8');

const versionManifest = {
  version: VERSION,
  releasedAt: new Date().toISOString(),
  size: byteSize,
  sha256,
  changelog: CHANGELOG,
  releaseUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/v${VERSION}`,
  jsonUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/v${VERSION}/moka-workshop.json`,
  jsUrls: [
    `https://fastly.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@v${VERSION}/dist/moka-workshop.js`,
    `https://testingcf.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@v${VERSION}/dist/moka-workshop.js`,
    `https://cdn.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@v${VERSION}/dist/moka-workshop.js`,
    `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/v${VERSION}/dist/moka-workshop.js`,
  ],
};
const versionOut = path.join(DIST, 'version.json');
fs.writeFileSync(versionOut, JSON.stringify(versionManifest, null, 2) + '\n', 'utf8');

// 同步更新 SillyTavern 原生扩展 manifest.json 版本号
const manifestPath = path.join(ROOT, 'manifest.json');
if (fs.existsSync(manifestPath)) {
  const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  mf.version = VERSION;
  fs.writeFileSync(manifestPath, JSON.stringify(mf, null, 2) + '\n', 'utf8');
}

console.log(`构建成功: ${JS_MODULE_ORDER.length} 个模块校验通过 -> ${path.relative(ROOT, versionedJsonOut)} (${bundleJs.split('\n').length} 行, SHA-256: ${sha256.slice(0, 12)}...)`);
