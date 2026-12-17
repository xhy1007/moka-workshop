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

const VERSION = '2.3.3';
const REPO_OWNER = 'xhy1007';
const REPO_NAME = 'moka-workshop';

const CHANGELOG = [
  '2.3.3：修复提示词模板开启时手动保存世界书卡死/崩溃——不再主动调用 EjsTemplate.refreshWorldInfo() 全局重渲染所有聊天消息，改由提示词模板监听 WORLDINFO_UPDATED 定向刷新被修改世界书；',
  '2.3.3：新增工坊静默数据预热调度器——工坊关闭 45 秒后在空闲时分片预加载策划/质检/统筹聊天记录、当前绑定世界书与图库相册/照片元数据，打开工坊或切卡/生成时立即取消，恢复打开即用；',
  '2.3.3：修复图库首次点进相册空白——从书架进入相册改为走带照片加载等待的渲染路径并显示加载态，加载完成后立即出图，无需退出重进；',
  '2.3.2：修复手动保存世界书仍卡死/崩溃——回滚快照清理改为按 [角色卡, 时间] 索引纯键游标读取，不读取任何快照正文；快照写入延迟到保存界面刷新之后，手动保存不再同步 JSON 克隆条目；运维页只按当前角色卡索引加载最近 5 条快照；快照库升级索引版本，旧库自动补索引；',
  '2.3.1：自动诊断改为切卡后静默 45 秒预热（玩家打开工坊或开始生成时立即预热），关闭自动诊断时彻底解绑全部监听并在切卡时只做轻量重置，不再读取变量/会话/渲染隐藏面板；预设工作台隐藏时不再后台重绘；',
  '2.3.1：图库封面书架改用相册计数与单条封面摘要秒开，照片元数据后台分片加载并让出主线程，保留旧缩略图迁移与数量/容量保存提醒（不自动删除）；策划手动保存世界书改为宿主默认防抖写盘、只增量刷新当前条目且快照清理改用游标轻量读取，避免大世界书保存卡死/崩溃；',
  '2.3.0：全员活人感指导 v2（共享规则、10人可执行风格卡、闲聊/极速提示、节奏种子、短程气氛、闲聊采样默认与重复提醒）；EJS/MVU 世界书权限边界写入三部门提示；',
  '2.3.0：修复策划手动保存世界书约20秒卡顿（快照异步化、宿主管写后不强制重载编辑器）；收紧统筹交接判定，预设语境引用角色卡不再误转策划；等待提示按闲聊/工作分流并分部门展示；',
  '2.3.0：清理可见回复中的内部指令/思维链泄露；新增正则默认直写当前角色卡局部正则并刷新聊天；图库采集改为按楼层逐张流式处理，图库元数据改用游标读取剥离旧缩略图，打开图库不再整表读取 Blob，并增加数量/容量阈值保存提醒（不自动删除）；',
  '2.2.2：三部门搜索框加清除 ×；质检支持多本世界书同时展开；搜索正文匹配文本缓存与按查询限量预加载；新增预设/世界书条目自动定位到相似条目旁并同步位置/顺序；模型漏交接待办时本地兜底交接；',
  '2.2.1：三部门勾选体验与来源核对收尾（策划按角色卡记忆世界书勾选、统筹持久化勾选并恢复、质检搜索手动收起不被覆盖、搜索命中数提示、预设/世界书检索默认范围与来源标记、预设补丁 sourceRef 来源提醒）',
  '2.2.0：修复统筹世界书刷新卡死与多书命中时搜索卡顿（自动展开限制为最多 1 本、搜索增量渲染节流、刷新收起自动展开并并发加载）',
  '2.2.0：新增来源优先级防串源（手动勾选世界书条目为权威来源，历史摘要/参考预设/其他条目不得替换；提示词与上下文明确来源并禁止编造书名/uid）',
  '2.2.0：统筹世界书父级复选框与策划一致（勾选单条自动勾父级，整本全选/取消语义不变）；保留 2.1.9 搜索/触摸/常驻书/质检追加规则/交接单优化',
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
  info: `幕后工坊 ${VERSION}（EJS 保存定向刷新不重渲染全聊天/工坊静默数据预热/图库首次进相册即出图/快照索引纯键读取与延迟写入；原版功能与内置破限 100% 兼容保留）`,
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
