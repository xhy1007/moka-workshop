// ===== src/core/assetEngine.js =====
/**
 * 统一持久化资产写入分发（v2.3.6）
 * - regexOperations / scriptOperations 按 scope 分发到 角色卡 / 预设 / 全局
 * - 所有资产操作禁止 delete；只允许 create/update/replace/patch/toggle
 * - 写入继续复用各服务原有快照、权限校验与回读链路
 */
const MKW_AssetEngine = (function () {
  function isDeleteOp(op) { return String(op?.action || '').toLowerCase() === 'delete'; }
  function normalizeScope(op, kind) {
    const raw = String(op?.scope || '').toLowerCase();
    if (['card', 'preset', 'global'].includes(raw)) return raw;
    return 'card';
  }
  function kindOf(op, fallback = '') {
    const raw = String(op?.kind || op?.assetKind || fallback || '').toLowerCase();
    if (raw === 'regex_script' || raw === 'regexscript' || raw === 'regex') return 'regex';
    if (raw === 'script' || raw === 'tavern_script') return 'script';
    return raw;
  }
  function collectByScope(regexOperations = [], scriptOperations = []) {
    const out = { card: [], preset: [], global: [] };
    for (const raw of (Array.isArray(regexOperations) ? regexOperations : [])) {
      const op = { ...raw, kind: 'regex' };
      out[normalizeScope(op, 'regex')].push(op);
    }
    for (const raw of (Array.isArray(scriptOperations) ? scriptOperations : [])) {
      const op = { ...raw, kind: 'script' };
      out[normalizeScope(op, 'script')].push(op);
    }
    return out;
  }
  function canApplyScope(scope, moduleKey) {
    if (scope === 'card' || scope === 'preset' || scope === 'global') {
      return ['preset', 'card_mod', 'chat'].includes(String(moduleKey || ''));
    }
    return false;
  }
  async function applyCardAssetOps(ops = []) {
    if (typeof applyCardOperations !== 'function') return { applied: 0, blocked: ['角色卡写入接口不可用'], stats: { regex: 0, scripts: 0, fields: 0, misses: [] } };
    const cardOps = [];
    const blocked = [];
    for (const op of ops) {
      const action = String(op.action || 'create').toLowerCase();
      if (isDeleteOp(op)) { blocked.push('已禁止删除角色卡正则/脚本：' + (op.scriptName || op.name || op.id || '')); continue; }
      if (kindOf(op) === 'regex') {
        cardOps.push({
          target: 'regex', action,
          id: op.id, scriptName: op.scriptName || op.name,
          findRegex: op.findRegex, replaceString: op.replaceString,
          trimStrings: op.trimStrings, placement: op.placement,
          disabled: op.disabled, enabled: op.enabled,
          markdownOnly: op.markdownOnly, promptOnly: op.promptOnly,
          runOnEdit: op.runOnEdit, substituteRegex: op.substituteRegex,
          minDepth: op.minDepth, maxDepth: op.maxDepth,
          patches: op.patches, reason: op.reason,
        });
      } else {
        cardOps.push({
          target: 'script', action,
          id: op.id, name: op.name || op.scriptName,
          content: op.content, info: op.info, enabled: op.enabled, disabled: op.disabled,
          patches: op.patches, reason: op.reason,
        });
      }
    }
    if (cardOps.length === 0) return { applied: 0, blocked, stats: { regex: 0, scripts: 0, fields: 0, misses: [] } };
    const res = await applyCardOperations(cardOps);
    const stats = res?.stats || { regex: 0, scripts: 0, fields: 0, misses: [] };
    for (const m of (stats.misses || [])) {
      if (/禁止删除|硬拦截|未找到|补丁未命中|同名/.test(String(m))) blocked.push(String(m));
    }
    return { applied: (stats.regex || 0) + (stats.scripts || 0), blocked, stats, prevCardSnapshot: res?.prevCardSnapshot || null };
  }
  async function applyGlobalAssetOps(ops = []) {
    if (typeof applyGlobalOperations !== 'function') return { applied: 0, blocked: ['全局写入接口不可用'] };
    const globalOps = [];
    const blocked = [];
    for (const op of ops) {
      const action = String(op.action || 'create').toLowerCase();
      if (isDeleteOp(op)) { blocked.push('已禁止删除全局正则/脚本：' + (op.scriptName || op.name || op.id || '')); continue; }
      if (kindOf(op) === 'regex') {
        globalOps.push({
          target: 'global_regex', action,
          id: op.id, scriptName: op.scriptName || op.name,
          findRegex: op.findRegex, replaceString: op.replaceString,
          trimStrings: op.trimStrings, placement: op.placement,
          disabled: op.disabled, enabled: op.enabled,
          markdownOnly: op.markdownOnly, promptOnly: op.promptOnly,
          runOnEdit: op.runOnEdit, substituteRegex: op.substituteRegex,
          patches: op.patches, reason: op.reason,
        });
      } else {
        globalOps.push({
          target: 'global_script', action,
          id: op.id, name: op.name || op.scriptName,
          content: op.content, info: op.info, enabled: op.enabled, disabled: op.disabled,
          patches: op.patches, reason: op.reason,
        });
      }
    }
    if (globalOps.length === 0) return { applied: 0, blocked };
    const res = await applyGlobalOperations(globalOps, { confirmed: true }, null);
    return { applied: Number(res?.applied) || 0, blocked: blocked.concat(Array.isArray(res?.blocked) ? res.blocked : []), snapshotId: res?.snapshotId || '' };
  }
  async function applyPresetAssetOps(ops = [], opts = {}) {
    if (typeof MKW_PresetManager === 'undefined' || typeof MKW_PresetManager.applyPresetExtensionOperations !== 'function') {
      return { applied: 0, blocked: ['预设写入接口不可用'] };
    }
    const targetPresetName = String(opts.presetName || (typeof MKW_PresetManager.getActivePresetName === 'function' ? MKW_PresetManager.getActivePresetName() : '') || '').trim();
    const res = await MKW_PresetManager.applyPresetExtensionOperations(targetPresetName, ops);
    return { applied: Number(res?.appliedCount) || 0, blocked: Array.isArray(res?.blocked) ? res.blocked : [], presetResult: res, presetName: res?.presetName || targetPresetName };
  }
  async function applyAssetOperations({ regexOperations = [], scriptOperations = [], moduleKey = '', presetName = '' } = {}) {
    const scoped = collectByScope(regexOperations, scriptOperations);
    const result = { ok: true, applied: 0, blocked: [], scopes: { card: 0, preset: 0, global: 0 }, card: null, preset: null, global: null };
    for (const scope of ['card', 'preset', 'global']) {
      const ops = scoped[scope];
      if (!ops || ops.length === 0) continue;
      if (!canApplyScope(scope, moduleKey)) {
        result.blocked.push('当前部门无权执行 ' + scope + ' 资产写入');
        result.ok = false;
        continue;
      }
      let r = null;
      if (scope === 'card') r = await applyCardAssetOps(ops);
      else if (scope === 'preset') r = await applyPresetAssetOps(ops, { presetName });
      else r = await applyGlobalAssetOps(ops);
      result[scope] = r;
      result.scopes[scope] = Number(r?.applied) || 0;
      result.applied += Number(r?.applied) || 0;
      if (Array.isArray(r?.blocked) && r.blocked.length > 0) result.blocked.push(...r.blocked);
    }
    if (result.applied === 0 && result.blocked.length > 0) result.ok = false;
    return result;
  }
  return { collectByScope, applyAssetOperations, applyCardAssetOps, applyGlobalAssetOps, applyPresetAssetOps, isDeleteOp };
})();
