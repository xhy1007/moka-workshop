// ===== src/modules/workbench/workbenchPresetHelpers.js =====
// 策划页预设/提示词解析与格式辅助（重构批次3自 workbench/ui.js 拆出）

function jbBuildMessages(flow, moduleKey = '') {
  const modKey = moduleKey || (flow === 'taopi' ? 'taopi' : 'card_mod');
  const modRoute = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, modKey) : { apiMode: cfg.apiMode, presetId: '__builtin_jb__', useBuiltinToolSink: true };
  const customSplit = typeof buildModulePresetSplit === 'function'
    ? buildModulePresetSplit(cfg, modKey)
    : getEffectivePresetSplit();
  const prefix = Array.isArray(customSplit?.prefix) ? [...customSplit.prefix] : [];
  const suffix = Array.isArray(customSplit?.suffix) ? [...customSplit.suffix] : [];
  const toolChannel = Boolean(customSplit?.useToolSink) && modRoute.apiMode !== 'profile';
  const channel = toolChannel ? 'tool' : 'text';
  if (Boolean(customSplit?.useToolSink) && typeof jbBridge === 'function') {
    suffix.push({ role: 'user', content: jbBridge(flow, channel) });
  }
  return { prefix, suffix, toolChannel };
}
function getActiveLlmPreset() {
  if (!cfg.activeLlmPresetId || !Array.isArray(cfg.llmPresets)) return null;
  return cfg.llmPresets.find((p) => p && p.id === cfg.activeLlmPresetId) || null;
}

const CORE_ANCHOR_ID = '__moka_core_anchor__';

function createCoreAnchorEntry() {
  return {
    id: CORE_ANCHOR_ID,
    name: '幕后工坊 · 当前模式核心规则与上下文（内置锚点）',
    role: 'system',
    content: '',
    enabled: true,
    lockedCore: true,
  };
}

function normalizePresetEntries(preset) {
  if (!preset || typeof preset !== 'object') return [];
  if (!Array.isArray(preset.entries)) {
    const oldMsgs = Array.isArray(preset.messages) ? preset.messages : [];
    preset.entries = oldMsgs.map((m, i) => ({
      id: `ent_m_${i}_${Math.random().toString(36).slice(2, 5)}`,
      name: m.name || `条目 ${i + 1}`,
      role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'system',
      content: String(m.content || ''),
      enabled: m.enabled !== false,
    }));
  }
  if (!preset.entries.some((e) => e && (e.lockedCore || e.id === CORE_ANCHOR_ID))) {
    preset.entries.push(createCoreAnchorEntry());
  } else {
    preset.entries.forEach((e) => {
      if (e && e.id === CORE_ANCHOR_ID) {
        e.lockedCore = true;
        e.enabled = true;
      }
    });
  }
  return preset.entries;
}

function parseImportedLlmPreset(fileName, rawText) {
  const baseName = String(fileName || '导入预设').replace(/\.json$/i, '').trim() || '导入预设';
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('文件内容为空');

  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    throw new Error('仅支持导入合法的 JSON 预设文件');
  }

  const id = `llmp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  let presetName = baseName;
  let rawEntries = [];

  if (obj && !Array.isArray(obj) && typeof obj === 'object') {
    if (Array.isArray(obj.entries)) {
      presetName = String(obj.name || baseName).trim();
      rawEntries = obj.entries;
    } else if (Array.isArray(obj.messages)) {
      presetName = String(obj.name || baseName).trim();
      rawEntries = obj.messages;
    } else if (Array.isArray(obj.prompts)) {
      presetName = String(obj.name || baseName).trim();
      const enabledIds = new Set();
      if (Array.isArray(obj.prompt_order)) {
        const orderObj = obj.prompt_order.find((x) => Array.isArray(x?.order)) || obj.prompt_order[0];
        if (orderObj && Array.isArray(orderObj.order)) {
          for (const item of orderObj.order) {
            if (item && item.enabled !== false && item.identifier) enabledIds.add(item.identifier);
          }
        }
      }
      rawEntries = obj.prompts
        .filter((p) => p && !p.marker && typeof p.content === 'string')
        .map((p) => ({
          id: p.identifier || undefined,
          name: p.name || p.identifier || 'ST条目',
          role: p.role || 'system',
          content: p.content,
          enabled: enabledIds.size > 0 && p.identifier ? enabledIds.has(p.identifier) : (p.enabled !== false),
        }));
    } else {
      const topKeys = Object.keys(obj);
      for (const k of topKeys) {
        if (obj[k] && typeof obj[k] === 'object' && Array.isArray(obj[k].entries)) {
          presetName = String(k || baseName).trim();
          rawEntries = obj[k].entries;
          break;
        }
      }
    }
  } else if (Array.isArray(obj)) {
    rawEntries = obj;
  }

  const entries = rawEntries
    .filter((m) => m && typeof m === 'object' && (m.lockedCore || m.id === CORE_ANCHOR_ID || typeof m.content === 'string'))
    .map((m, i) => {
      if (m.lockedCore || m.id === CORE_ANCHOR_ID) return createCoreAnchorEntry();
      return {
        id: String(m.id || `ent_${Date.now().toString(36)}_${i}`),
        name: String(m.name || `条目 ${i + 1}`).trim(),
        role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'system',
        content: String(m.content || ''),
        enabled: m.enabled !== false,
      };
    });

  if (!entries.some((e) => e.lockedCore)) {
    entries.push(createCoreAnchorEntry());
  }

  return {
    id,
    name: presetName,
    sourceFormat: 'entries_json',
    createdAt: Date.now(),
    entries,
  };
}

function readSTMainPresetMessages() {
  const ctx = getSTContext();
  const topWin = getTopWin();
  const oai = ctx?.chatCompletionSettings || topWin?.oai_settings || null;
  const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
  if (prompts.length === 0) return [];

  const promptMap = new Map();
  prompts.forEach((p) => {
    if (p && p.identifier) promptMap.set(p.identifier, p);
  });

  const ordered = [];
  if (Array.isArray(oai.prompt_order) && oai.prompt_order.length > 0) {
    const orderEntry = oai.prompt_order.find((x) => Number(x?.character_id) === 100001 && Array.isArray(x?.order))
      || oai.prompt_order.find((x) => Array.isArray(x?.order));
    if (orderEntry) {
      for (const item of orderEntry.order) {
        if (!item || item.enabled === false) continue;
        const p = promptMap.get(item.identifier);
        if (!p || p.marker || typeof p.content !== 'string' || !p.content.trim()) continue;
        ordered.push({
          role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
          content: p.content,
        });
      }
      if (ordered.length > 0) return ordered;
    }
  }

  return prompts
    .filter((p) => p && !p.marker && p.enabled !== false && typeof p.content === 'string' && p.content.trim())
    .map((p) => ({
      role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
      content: p.content,
    }));
}

function getEffectivePresetSplit() {
  if (cfg.activeLlmPresetId === '__st_main_preset__') {
    const msgs = readSTMainPresetMessages().map((m) => ({
      role: m.role,
      content: cfg.applyStPromptRegex ? applySTPromptRegexes(m.content) : m.content,
    }));
    return { prefix: msgs, suffix: [] };
  }
  const cur = getActiveLlmPreset();
  if (!cur) return { prefix: [], suffix: [] };
  const entries = normalizePresetEntries(cur);
  const coreIdx = entries.findIndex((e) => e.lockedCore);
  const toMsg = (e) => ({
    role: ['system', 'user', 'assistant'].includes(e.role) ? e.role : 'system',
    content: cfg.applyStPromptRegex ? applySTPromptRegexes(e.content) : e.content,
  });
  const before = (coreIdx >= 0 ? entries.slice(0, coreIdx) : entries)
    .filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim())
    .map(toMsg);
  const after = (coreIdx >= 0 ? entries.slice(coreIdx + 1) : [])
    .filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim())
    .map(toMsg);
  return { prefix: before, suffix: after };
}

function buildModeConfirmAnchor(isExpert, isCardMod) {
  if (isExpert) {
    return [
      { role: 'user', content: '以上角色卡改造规则、安全隔离红线与输出协议你确认了吗？' },
      { role: 'assistant', content: '已确认：1) 世界书与角色卡文本字段按需求自由修改；2) 已有局部/全局正则与脚本严格只读不改不删，扩展功能或给状态栏加新分类时采用新建独立正则/外挂补充面板或导出 .json；3) 纯讨论不出 JSON，确认动手时再输出合法补丁并在末尾附改动总结。' },
    ];
  }
  if (isCardMod) {
    return [
      { role: 'user', content: '以上普通自改规则与只改世界书/文字的红线你确认了吗？' },
      { role: 'assistant', content: '已确认：1) 仅修改世界书与纯文字设定，绝不触碰变量、状态栏、正则或脚本代码；2) 严格按偏好输出合法 JSON 补丁与末尾总结。' },
    ];
  }
  return [
    { role: 'user', content: '以上套皮匹配规则、单书去重防撞脸铁律（通用库与独立库独立不互斥）、七维形象定死与 NAI 正负权重纠偏规范你确认了吗？' },
    { role: 'assistant', content: '已确认：1) 完整遍历已勾选世界书角色，默认不给 {{user}} 套皮；2) 严格保证当前目标单书内不重复建条、不撞脸（通用库与独立库允许跨书重复），无匹配按模板三建档并说明原因；3) 外貌栏写死发色发型/瞳色/唇色/肤色/体型/标志性特征，按需使用 NAI 正负权重定型纠偏；4) 严格输出合法 JSON 补丁与末尾总结。' },
  ];
}

function applySTPromptRegexes(text) {
  let out = String(text || '');
  if (!out) return out;
  const ctx = getSTContext();
  const globalRx = Array.isArray(ctx?.extensionSettings?.regex) ? ctx.extensionSettings.regex : [];
  const ch = Array.isArray(ctx?.characters) ? ctx.characters[ctx.characterId] : null;
  const charRx = Array.isArray(ch?.data?.extensions?.regex_scripts) ? ch.data.extensions.regex_scripts : [];
  const allRx = [...globalRx, ...charRx];

  for (const r of allRx) {
    if (!r || r.disabled || r.markdownOnly || !r.findRegex) continue;
    const pl = Array.isArray(r.placement) ? r.placement.map(Number) : [];
    const isPromptTarget = Boolean(r.promptOnly) || pl.includes(5) || pl.includes(1);
    if (!isPromptTarget) continue;
    try {
      const s = String(r.findRegex).trim();
      const m = s.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
      const re = m ? new RegExp(m[1], m[2]) : new RegExp(s, 'g');
      out = out.replace(re, String(r.replaceString ?? ''));
    } catch {}
  }
  return out;
}
