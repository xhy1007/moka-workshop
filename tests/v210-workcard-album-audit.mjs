// v2.1.0 专项回归测试：三部门通用工作回复卡片+Markdown排版、文件区单层卡片、图库防卡死优化
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readWorkbenchUiSource, readUiSource, readAlbumUiSource } from './source-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return readUiSource(ROOT, rel);
}
const CUR_VERSION = JSON.parse(read('dist/version.json')).version;

// 1. 提取并沙箱执行 renderWorkReplyMarkdown
const llmSrc = read('src/core/llmClient.js');
const fnStart = llmSrc.indexOf('const _workReplyMdCacheByEsc');
assert.ok(fnStart >= 0, 'llmClient.js 必须定义 renderWorkReplyMarkdown 及缓存');
const fnEnd = llmSrc.indexOf('\nfunction buildCasualSystemPrompt(', fnStart);
assert.ok(fnEnd > fnStart, 'renderWorkReplyMarkdown 结束边界应可定位');
const fnCode = llmSrc.slice(fnStart, fnEnd);

const ctx = vm.createContext({});
vm.runInContext(`${fnCode}; globalThis.renderWorkReplyMarkdown = renderWorkReplyMarkdown;`, ctx);
const renderMd = ctx.renderWorkReplyMarkdown;

// 1a. 基础 Markdown 排版测试
const sample = [
  '老板，查清啦！其实是三处漏洞叠在一起：',
  '',
  '1. **配额只写了名字没上锁**：`高潮页数量` 只出现在 `{@setvar::高潮页数量::1@}` 里。',
  '2. **示例自己打脸**：写着 `**不该加粗**` 原样保留。',
  '',
  '- **配置中心**：给 `高潮页数量` 加了硬开关。',
  '- **总纲第2条**：补满配额。',
  '',
  '⚠️ 顺便提醒一个小点：别在聊天变量面板里改，直接改**配置中心**就好。',
].join('\n');

const rendered = renderMd(sample);
assert.ok(rendered.includes('<div class="mkw-work-md">'), '外层应包含 .mkw-work-md');
assert.ok(rendered.includes('<strong class="mkw-md-b">配额只写了名字没上锁</strong>'), '**加粗** 应转为 .mkw-md-b');
assert.ok(rendered.includes('<code class="mkw-md-code">{@setvar::高潮页数量::1@}</code>'), '行内代码应转为 .mkw-md-code');
assert.ok(rendered.includes('<code class="mkw-md-code">**不该加粗**</code>'), '反引号内的 ** 不得误解析为加粗');
assert.ok(rendered.includes('<span class="mkw-md-num">1</span>') && rendered.includes('<span class="mkw-md-num">2</span>'), '有序列表应生成圆形序号徽章');
assert.ok(rendered.includes('<span class="mkw-md-dot"></span>'), '无序列表应生成圆点悬挂缩进');
assert.ok(rendered.includes('<div class="mkw-md-callout">⚠️ 顺便提醒一个小点'), '⚠️ 段落应转为暖金提示条');
assert.ok(!rendered.includes('**配额'), '不应残留原始 ** 符号');

// 1b. XSS 安全防注入测试
const xssInput = '<script>alert(1)</script>\n1. **<img src=x onerror=alert(2)>**\n- `<svg onload=alert(3)>`\n⚠️ <a href="javascript:alert(4)">bad</a>';
const xssOut = renderMd(xssInput);
assert.ok(!/<script|<img|<svg|<a\s/i.test(xssOut), `XSS 拦截失败，输出包含原始危险标签: ${xssOut}`);
assert.ok(xssOut.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'script 标签必须被完整 HTML 转义');

// 1c. 空输入与代码块测试
assert.equal(renderMd('   '), '', '空白输入应返回空字符串');
const fenceOut = renderMd('```json\n{"a": 1}\n```');
assert.ok(fenceOut.includes('<pre class="mkw-md-pre"><code>'), '围栏代码块应转为 .mkw-md-pre');

// 2. 三部门通用接线与样式校验
const psSrc = read('src/modules/preset_studio/presetStudioUi.js');
const wbSrc = read('src/modules/workbench/ui.js');
const adSrc = read('src/modules/diag_assistant/autoDiagUi.js');
const cssSrc = read('src/modules/diag_assistant/style.css');

assert.ok(psSrc.includes('renderWorkReplyMarkdown(displayTxt, esc)'), '统筹工作回复必须接入 renderWorkReplyMarkdown');
assert.ok(psSrc.includes('class="mkw-work-files-sec"') && psSrc.includes('class="mkw-work-file-card'), '统筹文件产物区必须采用图二单层卡片+虚线分隔');
assert.ok(wbSrc.includes('renderWorkReplyMarkdown(shownText, esc)') && wbSrc.includes('renderWorkReplyMarkdown(cleanText, esc)'), '策划非补丁与补丁工作回复均须接入 renderWorkReplyMarkdown');
assert.ok(adSrc.includes('renderWorkReplyMarkdown(proseTxt, esc)') && adSrc.includes('renderWorkReplyMarkdown(rawTxt, esc)'), '质检工作回复必须接入 renderWorkReplyMarkdown');

// 三部门样式统一：统筹/策划/质检均启用全宽卡片+暖金左条，纯闲聊保持紧凑轻气泡，质检剥离双层套框
assert.ok(
  cssSrc.includes('#trtp_wn_modal .tr-msg.assistant,\n#trtp_wn_modal .tr-msg.ai,\n#trtp_wn_modal .mkw-ad-card')
  && cssSrc.includes('border-left:3px solid var(--tr-ai-bar, #B28C52) !important;'),
  '三部门工作回复卡片气泡 CSS 必须统一'
);
assert.ok(cssSrc.includes('#trtp_wn_modal .mkw-ad-card .mkw-ad-prose'), '质检工作卡片必须剥离内层 .mkw-ad-prose 背景与边框防双层套框');
assert.ok(cssSrc.includes('#trtp_wn_modal .tr-msg.ai.mkw-casual-seg'), '三部门纯闲聊气泡样式不得丢失');

// 3. 图库防卡死优化校验
const constSrc = read('src/core/constants.js');
const albSvc = read('src/modules/album/albumService.js');
const albUi = readAlbumUiSource(ROOT);

assert.ok(constSrc.includes(`const EXT_VERSION = '${CUR_VERSION}';`), '版本号必须与当前版本一致');
assert.ok(constSrc.includes('const ALBUM_DB_VER = 3;'), '图库 IndexedDB 版本必须升至 3');
assert.ok(albSvc.includes("createIndex('by_albumId', 'albumId'"), 'photos 表升级必须创建 by_albumId 索引');
assert.ok(albSvc.includes('scheduleLegacyThumbMigration('), '读取 photos 时必须剥离老图 thumbBlob 并后台分批迁移');
assert.ok(albSvc.includes('async function albumListPhotosByAlbum('), '应提供按 albumId 索引查询函数');
assert.ok(albSvc.includes('createImageBitmap'), '缩略图生成应优先使用 createImageBitmap 降内存');

// renderAlbumTab 不得再无条件 150ms 扫描世界书，改由 openTouchTagAndCharEditor 按需触发
const tabFnStart = albUi.indexOf('async function renderAlbumTab(');
const tabFnEnd = albUi.indexOf('\nfunction isCurrentCardAlbum(', tabFnStart);
const tabFnBody = albUi.slice(tabFnStart, tabFnEnd);
assert.ok(!tabFnBody.includes('albumGetCharNameSuggestions'), 'renderAlbumTab 禁止进入图库时自动扫描整本世界书');
assert.ok(tabFnBody.includes('正在读取本地图库'), '冷打开图库必须立刻展示轻量加载态');

const pickerStart = albUi.indexOf('function openTouchTagAndCharEditor(');
const pickerBody = albUi.slice(pickerStart, pickerStart + 4500);
assert.ok(pickerBody.includes('albumGetCharNameSuggestions()'), '角色名联想必须改为打开角色选择器时按需加载');

// hydrateVisibleAlbumCovers：命中 512px photo_thumbs 直接展示，禁止对已有缩略图重复原图解码
const covStart = albUi.indexOf('function hydrateVisibleAlbumCovers(');
const covEnd = albUi.indexOf('\nfunction albRevokeThumbs(', covStart);
const covBody = albUi.slice(covStart, covEnd);
assert.ok(covBody.includes('trulyMissingIds') && covBody.includes('waitIdleGap(120)'), '封面水合必须跳过已有 512px 缩略图，仅对真正缺失项空闲限流补算');

// renderAlbumShelf：单次遍历 photosByAlbum，消灭 O(M*N) filter
const shelfStart = albUi.indexOf('function renderAlbumShelf(');
const shelfEnd = albUi.indexOf('\nfunction renderAlbumUI(', shelfStart);
const shelfBody = albUi.slice(shelfStart, shelfEnd);
assert.ok(shelfBody.includes('const photosByAlbum = new Map()'), '封面列表必须使用 O(N) photosByAlbum 映射表');
assert.ok(!shelfBody.includes('albState.allPhotos.filter('), '封面列表不得在每张卡片里全量 filter allPhotos');

// 4. 校验 dist 产物与固定脚本 ID
const distJson = JSON.parse(read('dist/moka-workshop.json'));
assert.equal(distJson.id, 'st-waneng-assistant-137', '固定脚本 ID 不得漂移');
assert.equal(distJson.name, `幕后工坊${CUR_VERSION}`, '导出 JSON 名称必须包含当前版本号');
assert.ok(distJson.content.includes('renderWorkReplyMarkdown'), '打包产物必须包含 renderWorkReplyMarkdown');

console.log('✅ v2.1.0 专项回归测试全部通过（工作回复排版+XSS防护+三部门通用+图库防卡死优化+产物校验）');
