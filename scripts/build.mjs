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

const VERSION = '1.9.7';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';

const CHANGELOG = [
  '热更新与浮层加固：修复顶栏版本浮层 escapeHtml 报错，新增纯 JS SHA-256 兜底与镜像劫持页自动切换',
  '记忆与隐私加固：补全 W1~W4 冷存储清理与非法数组导入防护，茶水间隐私黑名单扩展至 15 类敏感信息',
  'AI 解析与补丁加固：线性 O(N) 思考标签剥离防 ReDoS，补齐 SSE 尾字节刷新、EJS 多行模板与空 find 拦截',
  '活人感与旧端兼容：对齐晚班/夜班饭点口供、统一顶层 localStorage、补齐全部 dvh 前置 vh 回退与零后行断言',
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
  info: `幕后工坊 ${VERSION}（开源发布版：顶栏版本号浮层更新与 SHA-256 原子校验回滚、三入口快捷设置与贴边半球悬浮球、10 人三层长期记忆与五端全兼容）`,
  button: {
    enabled: true,
    buttons: [{ name: `🪄 幕后工坊${VERSION}`, visible: true }]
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

console.log(`构建成功: ${JS_MODULE_ORDER.length} 个模块校验通过 -> ${path.relative(ROOT, versionedJsonOut)} (${bundleJs.split('\n').length} 行, SHA-256: ${sha256.slice(0, 12)}...)`);
