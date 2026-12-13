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

const VERSION = '1.9.14';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';

const CHANGELOG = [
  '新增酒馆原生第三方扩展支持（manifest.json + index.js），可直接粘贴仓库地址在 SillyTavern「安装扩展」中安装并由 Git 原生一键更新，同时保持酒馆助手 JSON 双兼容',
  '修复点击「检查更新」/「确认更新」时版本弹窗因重渲染冒泡而自动关闭的问题',
  '打开工坊主弹窗时自动补检更新并弹出新版提示（同版本仅提示一次），不再静默错过新版',
  '修复热更新启动竞态（先等待新版缓存接管再启动）并固定酒馆助手快捷按钮名为「🪄 幕后工坊」（向下兼容旧版带版本号按钮），更新后输入框常驻按钮永不失联',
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
  info: `幕后工坊 ${VERSION}（松烟竖耳悬浮签、居中更新弹窗与一键下载 JSON 包、统筹/策划多模态相册看图与 80 万安全护栏）`,
  button: {
    enabled: true,
    buttons: [{ name: '🪄 幕后工坊', visible: true }]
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
