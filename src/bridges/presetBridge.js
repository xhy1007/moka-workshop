// ===== src/bridges/presetBridge.js =====
// 预留桥梁 1：酒馆主预设读写、派生另存与快照回滚
const MKW_PresetBridge = (function () {
  const snapshots = new Map();

  function safeClone(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    try { if (typeof structuredClone === 'function') return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch {}
    return Array.isArray(v) ? v.slice() : { ...v };
  }

  function getOai() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    return ctx?.chatCompletionSettings || topWin?.oai_settings || null;
  }

  function readActivePreset() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const oai = getOai();
    if (!oai) return { available: false, name: '', prompts: [], promptOrder: [] };
    const name = String(oai.preset_settings_openai || oai.preset_name || ctx?.getPresetManager?.('openai')?.getSelectedPresetName?.() || '当前主预设');
    return {
      available: true,
      name,
      prompts: Array.isArray(oai.prompts) ? safeClone(oai.prompts) : [],
      promptOrder: Array.isArray(oai.prompt_order) ? safeClone(oai.prompt_order) : []
    };
  }

  function saveSnapshot(label = '主预设改动前快照') {
    const cur = readActivePreset();
    const id = `psnap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    snapshots.set(id, { id, label, timestamp: Date.now(), data: cur });
    return id;
  }

  function rollback(snapshotId) {
    const snap = snapshots.get(snapshotId);
    const oai = getOai();
    if (!snap || !oai) return false;
    oai.prompts = safeClone(snap.data.prompts);
    oai.prompt_order = safeClone(snap.data.promptOrder);
    try { (typeof getSTContext === 'function' ? getSTContext() : null)?.saveSettingsDebounced?.(); } catch {}
    return true;
  }

  function patchEntries(patches = [], { createSnapshot = true } = {}) {
    const oai = getOai();
    if (!oai || !Array.isArray(oai.prompts)) return { ok: false, reason: '未检测到有效主预设对象' };
    const snapshotId = createSnapshot ? saveSnapshot('主预设条目局部修改前') : null;
    const patchMap = new Map((patches || []).map((p) => [String(p.identifier || ''), p]));
    let updated = 0;
    oai.prompts = oai.prompts.map((item) => {
      const p = patchMap.get(String(item?.identifier || ''));
      if (!p) return item;
      updated += 1;
      return { ...item, ...p };
    });
    try { (typeof getSTContext === 'function' ? getSTContext() : null)?.saveSettingsDebounced?.(); } catch {}
    return {
      ok: true,
      updated,
      snapshotId,
      rollback: () => (snapshotId ? rollback(snapshotId) : false)
    };
  }

  function buildDerivedPresetCopy(patchEntriesList = []) {
    const cur = readActivePreset();
    const baseName = String(cur.name || '主预设').replace(/\s*\[(?:幕后工坊|魔卡改造)\]$/, '');
    const patchMap = new Map((patchEntriesList || []).map((p) => [String(p.identifier || ''), p]));
    return {
      name: `${baseName} [幕后工坊]`,
      prompts: cur.prompts.map((item) => {
        const p = patchMap.get(String(item?.identifier || ''));
        return p ? { ...item, ...p } : item;
      }),
      promptOrder: cur.promptOrder
    };
  }


  function updatePromptEntry(identifier, updates = {}) {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
    const oai = getOai();
    if (!oai || !Array.isArray(oai.prompts)) return { ok: false, reason: '未检测到有效主预设对象' };
    const idStr = String(identifier || '');
    const snapshotId = saveSnapshot(`修改预设条目 ${idStr}`);

    let found = false;
    oai.prompts = oai.prompts.map((item) => {
      if (String(item?.identifier || '') !== idStr) return item;
      found = true;
      const next = { ...item };
      if ('name' in updates) next.name = String(updates.name);
      if ('role' in updates) next.role = String(updates.role);
      if ('content' in updates) next.content = String(updates.content);
      if ('enabled' in updates) next.enabled = Boolean(updates.enabled);
      return next;
    });

    if ('enabled' in updates && Array.isArray(oai.prompt_order)) {
      const charId = ctx?.characterId;
      let targetBlock =
        oai.prompt_order.find((b) => charId !== undefined && String(b?.character_id) === String(charId))
        || oai.prompt_order.find((b) => String(b?.character_id) === '100001')
        || oai.prompt_order[oai.prompt_order.length - 1];
      if (targetBlock && Array.isArray(targetBlock.order)) {
        const entry = targetBlock.order.find((e) => String(e?.identifier || '') === idStr);
        if (entry) entry.enabled = Boolean(updates.enabled);
        else targetBlock.order.push({ identifier: idStr, enabled: Boolean(updates.enabled) });
      }
    }

    try { ctx?.saveSettingsDebounced?.(); } catch {}
    try { topWin?.saveSettingsDebounced?.(); } catch {}
    return { ok: found, snapshotId };
  }

  return { readActivePreset, saveSnapshot, rollback, patchEntries, updatePromptEntry, buildDerivedPresetCopy };
})();
