// v2.1.1 专项回归测试：长期使用防膨胀（大文件载荷外置+超窗图片裁剪+附件去重）、O(N) 渲染与按页签懒加载
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readWorkbenchUiSource, readUiSource, readStorageSource } from './source-helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return readUiSource(ROOT, rel);
}

const storageSrc = readStorageSource(ROOT) + '\n' + read('src/core/chatSessionCodec.js');
const psSrc = read('src/modules/preset_studio/presetStudioUi.js');
const wbSrc = read('src/modules/workbench/ui.js');
const distJson = JSON.parse(read('dist/moka-workshop.json'));
const CUR_VERSION = JSON.parse(read('dist/version.json')).version;

// 1. storage.js 独立大文件存取 + preset_chat 自动裁剪超窗图片与冗余附件全文
assert.ok(storageSrc.includes('async function savePresetFilePayload('), 'storage.js 必须提供 savePresetFilePayload');
assert.ok(storageSrc.includes('async function loadPresetFilePayload('), 'storage.js 必须提供 loadPresetFilePayload');
assert.ok(storageSrc.includes("if (ns === 'preset_chat')") && storageSrc.includes('_prunedDataUrl: true'), 'saveScopedChatSession 必须对 preset_chat 裁剪超窗图片 dataUrl 与冗余附件正文');

// 2. presetStudioUi.js 外置 generatedFiles 大文本 + 懒加载还原 + O(N) 滑动窗口 + 避免冷开窗双次重绘
assert.ok(psSrc.includes('async function ensureGeneratedFilePayload('), 'presetStudioUi 必须提供 ensureGeneratedFilePayload');
assert.ok(psSrc.includes('_payloadExternalized: true') && psSrc.includes('savePresetFilePayload(pKey,'), 'persistSession 必须外置超 4KB 的生成文件大文本');
assert.ok(psSrc.includes('hasHeavyInlineFiles') && psSrc.includes('persistSession().catch'), 'ensureSessionLoaded 必须对已有膨胀历史做一次性空闲瘦身迁移');

const dlIdx = psSrc.indexOf("'.mkw-ps-dl-file'");
const diffIdx = psSrc.indexOf("'.mkw-ps-diff-file'");
const bskIdx = psSrc.indexOf("'.mkw-ps-save-basket'");
assert.ok(psSrc.slice(dlIdx, dlIdx + 360).includes('await ensureGeneratedFilePayload(gf)'), '下载按钮必须先按需加载文件大文本');
assert.ok(psSrc.slice(diffIdx, diffIdx + 360).includes('await ensureGeneratedFilePayload(gf)'), '查看改动对比按钮必须先按需加载文件大文本');
assert.ok(psSrc.slice(bskIdx, bskIdx + 360).includes('await ensureGeneratedFilePayload(gf)'), '收入文件篮按钮必须先按需加载文件大文本');

assert.ok(psSrc.includes('function computeActiveImageWindowKeys()'), '图片滑动窗口计算必须提升为单次 O(N) 函数');
assert.ok(psSrc.includes('= computeActiveImageWindowKeys();'), 'render() 每轮只计算一次图片滑动窗口');
assert.ok(psSrc.includes("if (!sessionReady && container.querySelector('#mkw_ps_chat')) return;"), 'preset:refresh 在首帧冷加载期间不得重复整页重绘');

// 3. workbench/ui.js 按页签懒加载（统筹冷开窗不抢跑策划/质检）
assert.ok(wbSrc.includes("if (!isWarmReopen && activeTabPane === 'chat')"), 'openModal 仅在当前页签为策划时才同步加载策划会话');
assert.ok(wbSrc.includes("const needChatSessionSync = !chatSessionLoaded || activeChatCardKey !== curCardKeyNow;"), '切到策划页签时必须立即补齐 syncCardChatSession');
assert.ok(wbSrc.includes("}, typeof getTopWin()?.requestAnimationFrame === 'function' ? 1200 : 60);"), '浏览器端质检后台静默挂载必须推迟到 1200ms 后避免与首帧抢主线程');

// 4. 产物校验
assert.equal(distJson.id, 'st-waneng-assistant-137', '固定脚本 ID 不得变化');
assert.equal(distJson.name, `幕后工坊${CUR_VERSION}`, '导出 JSON 名称必须包含当前版本号');
assert.ok(distJson.content.includes('savePresetFilePayload') && distJson.content.includes('computeActiveImageWindowKeys'), '打包产物必须包含 v2.1.1 性能优化代码');

console.log('✅ v2.1.1 专项回归测试全部通过（大载荷外置+超窗裁剪+O(N)渲染+按页签懒加载）');
