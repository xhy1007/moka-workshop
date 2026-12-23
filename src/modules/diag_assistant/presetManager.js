// ===== src/modules/diag_assistant/presetManager.js =====
// 预设条目管理引擎（仅管理正文 prompts 与 prompt_order，绝不触碰任何预设脚本或正则）
// 支持：纯只读跨预设读取、草稿缓冲、统一应用落盘与酒馆 UI 同步、缝合篮、指定锚点插入与移动
const MKW_PresetManager = (function () {
  const BASKET_KEY = 'mkw_preset_stitch_basket_v1';
  const MAX_SNAPSHOTS = 10;
  const snapshots = [];

  function pushSnapshot(snap) {
    while (snapshots.length >= MAX_SNAPSHOTS) snapshots.shift();
    snapshots.push(snap);
  }
  const asyncReadCache = new Map();
  let basketCache = null;

  let draft = {
    presetName: '',
    isActive: false,
    loaded: false,
    dirtyCount: 0,
    reason: '',
    entries: [],
    rawPrompts: [],
    rawPromptOrder: []
  };

  function getCtx() {
    return typeof getSTContext === 'function' ? getSTContext() : null;
  }

  function getTop() {
    return typeof getTopWin === 'function' ? getTopWin() : window;
  }

  function getManager() {
    const ctx = getCtx();
    try {
      if (ctx && typeof ctx.getPresetManager === 'function') {
        return ctx.getPresetManager('openai') || null;
      }
    } catch {}
    return null;
  }

  function getActiveOai() {
    const ctx = getCtx();
    const topWin = getTop();
    return ctx?.chatCompletionSettings || topWin?.oai_settings || null;
  }

  function getActivePresetName() {
    const pm = getManager();
    const oai = getActiveOai();
    try {
      const n = pm?.getSelectedPresetName?.();
      if (n) return String(n);
    } catch {}
    return String(oai?.preset_settings_openai || oai?.preset_name || '当前主预设');
  }

  // 扫描当前酒馆全部已保存预设（区分使用中 / 未使用）
  function listPresets() {
    const pm = getManager();
    const activeName = getActivePresetName();
    const names = new Set();
    const addName = (n) => {
      const clean = String(n ?? '').trim();
      if (clean) names.add(clean);
    };
    const addFromCollection = (collection) => {
      if (!collection) return;
      if (Array.isArray(collection)) {
        collection.forEach((x) => {
          if (typeof x === 'string') addName(x);
          else if (x && typeof x === 'object') addName(x.name || x.preset_name);
        });
        return;
      }
      if (typeof collection === 'object') {
        Object.keys(collection).forEach((k) => {
          const v = collection[k];
          if (typeof v === 'string') addName(v);
          else if (v && typeof v === 'object') addName(v.name || v.preset_name || k);
          else addName(k);
        });
      }
    };
    if (activeName) addName(activeName);

    try {
      const list = pm?.getPresetList?.();
      if (Array.isArray(list)) {
        addFromCollection(list);
      } else if (list && typeof list === 'object') {
        const pn = list.preset_names;
        if (Array.isArray(pn)) pn.forEach((n) => addName(n));
        else if (pn && typeof pn === 'object') Object.keys(pn).forEach((n) => addName(n));
        // 兼容只暴露 presets 数组/索引对象而没有 preset_names 的壳子
        if (list.presets) addFromCollection(list.presets);
      }
    } catch {}

    // 安全回退 1: pm.getAllPresets（仅调用已暴露的同步只读接口，不引入新依赖）
    try {
      if (pm && typeof pm.getAllPresets === 'function') {
        const all = pm.getAllPresets();
        if (all && typeof all.then !== 'function') addFromCollection(all);
      }
    } catch {}

    // 安全回退 2: TavernHelper.getPresetNames（只读枚举预设名）
    try {
      const topWin = getTop();
      const th = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
      if (th && typeof th.getPresetNames === 'function') {
        const thNames = th.getPresetNames();
        if (thNames && typeof thNames.then !== 'function') {
          if (thNames && typeof thNames === 'object' && !Array.isArray(thNames)) {
            if (Array.isArray(thNames.presets) || Array.isArray(thNames.preset_names)) {
              addFromCollection(thNames.presets || thNames.preset_names);
            } else {
              addFromCollection(thNames);
            }
          } else {
            addFromCollection(thNames);
          }
        }
      }
    } catch {}

    return Array.from(names).map((name) => ({
      name,
      isActive: name === activeName
    }));
  }

  // 严格匹配 SillyTavern 当前生效的 prompt_order 区块
  function resolvePromptOrder(rawOrder, ctx) {
    const arr = Array.isArray(rawOrder) ? rawOrder : [];
    if (arr.length === 0) return [];
    if (!Array.isArray(arr[0]?.order)) return arr;
    const charId = ctx?.characterId;
    const block =
      arr.find((b) => charId !== undefined && String(b?.character_id) === String(charId))
      || arr.find((b) => String(b?.character_id) === '100001')
      || arr.find((b) => String(b?.character_id) === '100000')
      || arr[arr.length - 1];
    return Array.isArray(block?.order) ? block.order : [];
  }

  function getOrCreateActiveOrderList(promptOrder, ctx) {
    if (!Array.isArray(promptOrder)) return null;
    if (promptOrder.length === 0) {
      const block = { character_id: ctx?.characterId ?? 100001, order: [] };
      promptOrder.push(block);
      return block.order;
    }
    if (!Array.isArray(promptOrder[0]?.order)) return promptOrder;
    const charId = ctx?.characterId;
    const block =
      promptOrder.find((b) => charId !== undefined && String(b?.character_id) === String(charId))
      || promptOrder.find((b) => String(b?.character_id) === '100001')
      || promptOrder.find((b) => String(b?.character_id) === '100000')
      || promptOrder[promptOrder.length - 1];
    if (!Array.isArray(block.order)) block.order = [];
    return block.order;
  }

  // 纯只读多通道读取预设（绝不调用 selectPreset，避免联动切换酒馆 API 连接配置）
  function readRawPresetSync(presetName) {
    const pm = getManager();
    const topWin = getTop();
    const activeName = getActivePresetName();
    const isActive = !presetName || presetName === activeName;

    if (isActive) {
      const oai = getActiveOai();
      if (oai && Array.isArray(oai.prompts)) {
        asyncReadCache.set(activeName, { prompts: structuredClone(oai.prompts), prompt_order: structuredClone(oai.prompt_order || []) });
        return { ok: true, isActive: true, data: oai };
      }
      return { ok: false, isActive: true, data: null };
    }

    // 通道 1: pm.getPresetSettings
    if (pm && typeof pm.getPresetSettings === 'function') {
      try {
        const d = pm.getPresetSettings(presetName);
        if (d && Array.isArray(d.prompts)) return { ok: true, isActive: false, data: d };
      } catch (err) { storageWarning('readRawPresetSync', err); }
    }

    // 通道 2: pm.getCompletionPresetByName
    if (pm && typeof pm.getCompletionPresetByName === 'function') {
      try {
        const d = pm.getCompletionPresetByName(presetName);
        if (d && Array.isArray(d.prompts)) return { ok: true, isActive: false, data: d };
      } catch (err) { storageWarning('readRawPresetSync', err); }
    }

    // 通道 3: pm.getPresetList().presets + preset_names 索引缓存
    if (pm && typeof pm.getPresetList === 'function') {
      try {
        const list = pm.getPresetList();
        const presetsArr = list?.presets;
        const names = list?.preset_names;
        let idx = -1;
        if (Array.isArray(names)) idx = names.indexOf(presetName);
        else if (names && typeof names === 'object' && presetName in names) idx = names[presetName];
        if (idx !== -1 && presetsArr && presetsArr[idx] && Array.isArray(presetsArr[idx].prompts)) {
          return { ok: true, isActive: false, data: presetsArr[idx] };
        }
        if (presetsArr && typeof presetsArr === 'object' && presetsArr[presetName]?.prompts) {
          return { ok: true, isActive: false, data: presetsArr[presetName] };
        }
      } catch (err) { storageWarning('readRawPresetSync', err); }
    }

    // 通道 4: TavernHelper.getPreset (如果当前壳子暴露)
    const th = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
    if (th && typeof th.getPreset === 'function') {
      try {
        const d = th.getPreset(presetName);
        if (d && Array.isArray(d.prompts)) return { ok: true, isActive: false, data: d };
      } catch (err) { storageWarning('readRawPresetSync', err); }
    }

    // 通道 5: 异步接口缓存
    if (asyncReadCache.has(presetName)) {
      const cached = asyncReadCache.get(presetName);
      if (cached && Array.isArray(cached.prompts)) {
        return { ok: true, isActive: false, data: cached };
      }
    }

    return { ok: false, isActive: false, data: null };
  }

  // 异步纯只读后端兜底（仅在同步通道都拿不到未激活预设时调用，不切换预设）
  async function fetchPresetReadOnlyAsync(presetName) {
    const syncRes = readRawPresetSync(presetName);
    if (syncRes.ok) return syncRes;
    const ctx = getCtx();
    const topWin = getTop();
    const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return syncRes;

    const headers = { 'Content-Type': 'application/json' };
    try {
      const extra = ctx?.getRequestHeaders?.() || topWin?.getRequestHeaders?.();
      if (extra && typeof extra === 'object') Object.assign(headers, extra);
    } catch {}

    try {
      const resp = await fetcher('/api/presets/get', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: presetName, apiId: 'openai' })
      });
      if (resp && resp.ok) {
        const json = await resp.json();
        const data = json?.preset || json;
        if (data && Array.isArray(data.prompts)) {
          asyncReadCache.set(presetName, data);
          return { ok: true, isActive: false, data };
        }
      }
    } catch {}
    return syncRes;
  }

  function buildEntriesFromData(data, ctx) {
    const orderArr = resolvePromptOrder(data.prompt_order, ctx);
    const orderIdx = new Map();
    const orderEnabled = new Map();
    orderArr.forEach((o, i) => {
      const id = String(o?.identifier || '');
      if (!id) return;
      if (!orderIdx.has(id)) orderIdx.set(id, i);
      orderEnabled.set(id, Boolean(o?.enabled));
    });

    const entries = data.prompts.map((p, idx) => {
      const id = String(p?.identifier || `prompt_${idx}`);
      const enabled = orderEnabled.has(id) ? orderEnabled.get(id) : (p?.enabled !== false);
      const pos = orderIdx.has(id) ? orderIdx.get(id) : (100000 + idx);
      const content = String(p?.content || '');
      return {
        id,
        pos,
        name: String(p?.name || id),
        role: String(p?.role || 'system'),
        enabled,
        marker: Boolean(p?.marker),
        content,
        chars: content.length,
        injection_position: p?.injection_position,
        injection_depth: p?.injection_depth,
        injection_order: p?.injection_order
      };
    });
    entries.sort((a, b) => a.pos - b.pos);
    return entries;
  }

  function readPresetEntries(presetName) {
    const ctx = getCtx();
    const activeName = getActivePresetName();
    const targetName = presetName || activeName;
    const raw = readRawPresetSync(targetName);

    if (!raw.ok || !raw.data) {
      return {
        ok: false,
        isActive: raw.isActive,
        canEdit: false,
        name: targetName,
        entries: [],
        reason: raw.isActive
          ? '未检测到当前主预设正文条目'
          : '当前酒馆壳子未暴露该未激活预设的只读缓存，可点击右侧「设为当前预设」后再查看（注意：切换预设可能联动 API 连接配置）'
      };
    }

    const entries = buildEntriesFromData(raw.data, ctx);
    return { ok: true, isActive: raw.isActive, canEdit: true, name: targetName, entries };
  }

  // ===== 草稿模式：所有开关、移动、新增、编辑、缝合先在草稿中缓冲，点「应用并保存」才统一写盘 =====
  function loadPresetDraft(presetName) {
    const ctx = getCtx();
    const activeName = getActivePresetName();
    const targetName = presetName || activeName;
    const raw = readRawPresetSync(targetName);

    if (!raw.ok || !raw.data) {
      draft = {
        presetName: targetName,
        isActive: raw.isActive,
        loaded: false,
        dirtyCount: 0,
        reason: raw.isActive
          ? '未检测到当前主预设正文条目'
          : '正在尝试只读读取未激活预设，或当前壳子未开放该预设只读接口',
        entries: [],
        rawPrompts: [],
        rawPromptOrder: []
      };
      return getDraftState();
    }

    draft = {
      presetName: targetName,
      isActive: raw.isActive,
      loaded: true,
      dirtyCount: 0,
      reason: '',
      entries: buildEntriesFromData(raw.data, ctx),
      rawPrompts: structuredClone(raw.data.prompts || []),
      rawPromptOrder: structuredClone(raw.data.prompt_order || [])
    };
    return getDraftState();
  }

  async function loadPresetDraftAsync(presetName) {
    const targetName = presetName || getActivePresetName();
    const res = await fetchPresetReadOnlyAsync(targetName);
    if (res.ok) return loadPresetDraft(targetName);
    return loadPresetDraft(targetName);
  }

  function getDraftState() {
    return {
      presetName: draft.presetName,
      isActive: draft.isActive,
      loaded: draft.loaded,
      dirtyCount: draft.dirtyCount,
      reason: draft.reason,
      entries: draft.entries
    };
  }

  function discardDraft() {
    return loadPresetDraft(draft.presetName);
  }

  function toggleDraftEntry(entryId) {
    const e = draft.entries.find((x) => x.id === entryId);
    if (!e) return { ok: false };
    e.enabled = !e.enabled;
    draft.dirtyCount += 1;
    return { ok: true, enabled: e.enabled, dirtyCount: draft.dirtyCount };
  }

  function updateDraftEntry(entryId, updates) {
    const e = draft.entries.find((x) => x.id === entryId);
    if (!e) return { ok: false };
    if ('name' in updates) e.name = String(updates.name || e.name);
    if ('role' in updates) e.role = String(updates.role || 'system');
    if ('content' in updates) {
      e.content = String(updates.content ?? '');
      e.chars = e.content.length;
    }
    if ('enabled' in updates) e.enabled = Boolean(updates.enabled);
    draft.dirtyCount += 1;
    return { ok: true, dirtyCount: draft.dirtyCount };
  }

  function computeInsertIndex(insertMode, anchorId) {
    if (insertMode === 'top') return 0;
    if (insertMode === 'after' && anchorId) {
      const idx = draft.entries.findIndex((x) => x.id === anchorId);
      if (idx >= 0) return idx + 1;
    }
    if (insertMode === 'before' && anchorId) {
      const idx = draft.entries.findIndex((x) => x.id === anchorId);
      if (idx >= 0) return idx;
    }
    return draft.entries.length;
  }

  function addDraftEntryAt(item, insertMode = 'bottom', anchorId = '') {
    const reqId = String(item?.id || '').trim();
    const id = (reqId && !draft.entries.some((x) => x.id === reqId))
      ? reqId
      : `mkw_p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const content = String(item?.content || '');
    const entry = {
      id,
      pos: 0,
      name: String(item?.name || '新增条目'),
      role: String(item?.role || 'system'),
      enabled: item?.enabled !== false,
      content,
      chars: content.length,
      injection_position: item?.injection_position,
      injection_depth: item?.injection_depth,
      injection_order: item?.injection_order
    };
    const rawItem = {
      identifier: id,
      name: entry.name,
      role: entry.role,
      enabled: entry.enabled,
      content: entry.content
    };
    if (entry.injection_position !== undefined) rawItem.injection_position = entry.injection_position;
    if (entry.injection_depth !== undefined) rawItem.injection_depth = entry.injection_depth;
    if (entry.injection_order !== undefined) rawItem.injection_order = entry.injection_order;

    draft.rawPrompts.push(rawItem);
    const idx = computeInsertIndex(insertMode, anchorId);
    draft.entries.splice(idx, 0, entry);
    draft.dirtyCount += 1;
    return { ok: true, id, index: idx, dirtyCount: draft.dirtyCount };
  }

  function moveDraftEntry(entryId, delta) {
    const idx = draft.entries.findIndex((x) => x.id === entryId);
    if (idx < 0) return { ok: false };
    const next = idx + delta;
    if (next < 0 || next >= draft.entries.length) return { ok: false };
    const [item] = draft.entries.splice(idx, 1);
    draft.entries.splice(next, 0, item);
    draft.dirtyCount += 1;
    return { ok: true, index: next, dirtyCount: draft.dirtyCount };
  }

  function moveDraftEntryTo(entryId, insertMode, anchorId = '') {
    const idx = draft.entries.findIndex((x) => x.id === entryId);
    if (idx < 0) return { ok: false };
    const [item] = draft.entries.splice(idx, 1);
    const targetIdx = computeInsertIndex(insertMode, anchorId);
    draft.entries.splice(targetIdx, 0, item);
    draft.dirtyCount += 1;
    return { ok: true, index: targetIdx, dirtyCount: draft.dirtyCount };
  }

  function deleteDraftEntry(entryId) {
    return { ok: false, blocked: true, reason: '工坊已禁止删除资产（预设条目），请到酒馆原生界面手动删除；可改用 toggle 停用' };
  }

  // 落盘保护：合并预设在磁盘/PresetManager 中已有的 extensions（如 regex_scripts、TavernHelper_scripts），防止仅写内存 oai 时冲掉预设级正则或脚本
  function buildSafePresetPayloadForSave(presetName, oaiObj) {
    const pm = getManager();
    let saved = null;
    try {
      if (pm && typeof pm.getCompletionPresetByName === 'function') saved = pm.getCompletionPresetByName(presetName);
      else if (pm && typeof pm.getPresetSettings === 'function') saved = pm.getPresetSettings(presetName);
    } catch {}
    if (!saved || typeof saved !== 'object' || !saved.extensions || typeof saved.extensions !== 'object') {
      return oaiObj;
    }
    const payload = structuredClone(oaiObj);
    const liveExt = (payload.extensions && typeof payload.extensions === 'object') ? payload.extensions : {};
    const mergedExt = structuredClone(saved.extensions);
    Object.keys(liveExt).forEach((k) => {
      const val = liveExt[k];
      if (val !== undefined && val !== null) {
        if (Array.isArray(val)) {
          if (val.length > 0 || !Array.isArray(mergedExt[k]) || mergedExt[k].length === 0) {
            mergedExt[k] = structuredClone(val);
          }
        } else if (typeof val === 'object') {
          mergedExt[k] = { ...(mergedExt[k] && typeof mergedExt[k] === 'object' ? mergedExt[k] : {}), ...structuredClone(val) };
        } else {
          mergedExt[k] = val;
        }
      }
    });
    payload.extensions = mergedExt;
    return payload;
  }

  // v1.7.7 静默单次同步原生预设列表 DOM：不再广播 PRESET_CHANGED 也不调 updateChatCompletionPreset，彻底避免触发全酒馆脚本重载与屏幕闪烁
  function syncNativeTavernPresetUi(ctx, topWin) {
    try {
      const pmObj = topWin?.promptManager || ctx?.promptManager;
      if (pmObj && typeof pmObj.render === 'function') {
        pmObj.render();
      }
    } catch {}
  }

  // 统一把草稿应用并保存到酒馆（拍快照 + 写内存 + saveSettingsDebounced + pm.savePreset 落盘 + 刷新原生 UI）
  function applyDraft() {
    if (!draft.loaded) return { ok: false, reason: '当前没有可应用的预设草稿' };
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    const activeName = getActivePresetName();
    const isActive = draft.presetName === activeName;
    if (!isActive) {
      return { ok: false, reason: '为防止酒馆自动切预设，仅支持保存当前「使用中」预设' };
    }

    const targetObj = getActiveOai();
    if (!targetObj || !Array.isArray(targetObj.prompts)) {
      return { ok: false, reason: '无法定位当前主预设写入对象' };
    }

    // 1. 拍单一完整快照（上限 10 条，只备份 prompts 与 prompt_order，绝不碰 extensions 正则/脚本）
    pushSnapshot({
      presetName: draft.presetName,
      isActive,
      prompts: structuredClone(targetObj.prompts),
      prompt_order: structuredClone(targetObj.prompt_order || [])
    });

    // 2. 按草稿重组 prompts（保留原始未展示字段如 marker/system_prompt）与 prompt_order
    const rawById = new Map();
    draft.rawPrompts.forEach((p, idx) => {
      rawById.set(String(p?.identifier || `prompt_${idx}`), p);
    });

    const nextPrompts = draft.entries.map((e) => {
      const base = rawById.get(e.id) ? structuredClone(rawById.get(e.id)) : {};
      base.identifier = e.id;
      base.name = e.name;
      base.role = e.role;
      base.enabled = Boolean(e.enabled);
      base.content = e.content;
      if (e.injection_position !== undefined) base.injection_position = e.injection_position;
      if (e.injection_depth !== undefined) base.injection_depth = e.injection_depth;
      if (e.injection_order !== undefined) base.injection_order = e.injection_order;
      return base;
    });

    const nextPromptOrder = structuredClone(targetObj.prompt_order || []);
    const orderList = getOrCreateActiveOrderList(nextPromptOrder, ctx);
    if (orderList) {
      orderList.splice(0, orderList.length, ...draft.entries.map((e) => ({
        identifier: e.id,
        enabled: Boolean(e.enabled)
      })));
    }

    targetObj.prompts = nextPrompts;
    targetObj.prompt_order = nextPromptOrder;

    // 3. 落盘保存（兼顾当前会话与预设 JSON 文件）
    try {
      if (isActive) {
        ctx?.saveSettingsDebounced?.();
        topWin?.saveSettingsDebounced?.();
        if (pm && typeof pm.savePreset === 'function') {
          pm.savePreset(draft.presetName, buildSafePresetPayloadForSave(draft.presetName, targetObj));
        }
        syncNativeTavernPresetUi(ctx, topWin);
      } else if (pm && typeof pm.savePreset === 'function') {
        pm.savePreset(draft.presetName, targetObj);
        asyncReadCache.set(draft.presetName, structuredClone(targetObj));
      }
    } catch {}

    const appliedCount = draft.dirtyCount;
    loadPresetDraft(draft.presetName);
    return { ok: true, appliedCount, presetName: draft.presetName, snapshotCount: snapshots.length };
  }

  function selectPreset(presetName) {
    const pm = getManager();
    if (!pm || typeof pm.selectPreset !== 'function') {
      return { ok: false, reason: '当前环境未暴露 PresetManager.selectPreset 接口' };
    }
    try {
      pm.selectPreset(presetName);
      return { ok: true, name: presetName };
    } catch (e) {
      return { ok: false, reason: e?.message || '切换预设失败' };
    }
  }

  // ===== 缝合篮（跨预设暂存与批量导入） =====
  function getSafeStorage() {
    try {
      const topWin = getTop();
      if (topWin?.localStorage) return topWin.localStorage;
    } catch (err) { storageWarning('getSafeStorage', err); }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (err) { storageWarning('getSafeStorage', err); }
    return null;
  }

  function loadBasket() {
    if (basketCache) return basketCache;
    try {
      const ls = getSafeStorage();
      const raw = ls ? ls.getItem(BASKET_KEY) : null;
      basketCache = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(basketCache)) basketCache = [];
    } catch {
      basketCache = [];
    }
    return basketCache;
  }

  function persistBasket() {
    try {
      const ls = getSafeStorage();
      if (ls) ls.setItem(BASKET_KEY, JSON.stringify(basketCache || []));
    } catch (err) { storageWarning('persistBasket', err); }
  }

  function getBasket() {
    return loadBasket();
  }

  function addToBasket(entry, sourcePreset) {
    const list = loadBasket();
    const bid = `b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    list.push({
      basketId: bid,
      sourcePreset: String(sourcePreset || '未知预设'),
      name: String(entry?.name || '未命名条目'),
      role: String(entry?.role || 'system'),
      enabled: entry?.enabled !== false,
      content: String(entry?.content || ''),
      chars: String(entry?.content || '').length,
      injection_position: entry?.injection_position,
      injection_depth: entry?.injection_depth,
      injection_order: entry?.injection_order
    });
    persistBasket();
    return { ok: true, count: list.length, basketId: bid };
  }

  function removeFromBasket(basketId) {
    const list = loadBasket();
    const idx = list.findIndex((x) => x.basketId === basketId);
    if (idx >= 0) {
      list.splice(idx, 1);
      persistBasket();
    }
    return { ok: true, count: list.length };
  }

  function clearBasket() {
    basketCache = [];
    persistBasket();
    return { ok: true, count: 0 };
  }

  function importFromBasket(basketIds, insertMode = 'bottom', anchorId = '') {
    if (!draft.loaded) return { ok: false, reason: '当前预设尚未加载，无法导入' };
    if (!draft.isActive) return { ok: false, reason: '仅支持导入到当前「使用中」预设，请先切回使用中预设' };
    const want = new Set(basketIds || []);
    const items = loadBasket().filter((x) => want.has(x.basketId));
    if (items.length === 0) return { ok: false, reason: '请先勾选至少 1 条缝合篮条目' };

    let curMode = insertMode;
    let curAnchor = anchorId;
    items.forEach((item) => {
      const res = addDraftEntryAt(item, curMode, curAnchor);
      if (res.ok && (curMode === 'after' || curMode === 'before')) {
        curMode = 'after';
        curAnchor = res.id;
      }
    });
    return { ok: true, imported: items.length, dirtyCount: draft.dirtyCount };
  }

  // ===== 兼容单步快捷调用（供测试与外部调用） =====
  function mutatePreset(presetName, mutator) {
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    const activeName = getActivePresetName();
    const isActive = !presetName || presetName === activeName;

    const res = readRawPresetSync(presetName || activeName);
    const targetObj = res.data;
    if (!targetObj || !Array.isArray(targetObj.prompts)) {
      return { ok: false, reason: '无法读取目标预设正文条目' };
    }

    pushSnapshot({
      presetName: presetName || activeName,
      isActive,
      prompts: structuredClone(targetObj.prompts),
      prompt_order: structuredClone(targetObj.prompt_order || [])
    });

    const clonedPrompts = structuredClone(targetObj.prompts);
    const clonedOrder = structuredClone(targetObj.prompt_order || []);
    mutator(clonedPrompts, clonedOrder, ctx);

    targetObj.prompts = clonedPrompts;
    targetObj.prompt_order = clonedOrder;

    try {
      if (isActive) {
        ctx?.saveSettingsDebounced?.();
        topWin?.saveSettingsDebounced?.();
        pm?.savePreset?.(presetName || activeName, buildSafePresetPayloadForSave(presetName || activeName, targetObj));
        syncNativeTavernPresetUi(ctx, topWin);
      } else if (pm && typeof pm.savePreset === 'function') {
        pm.savePreset(presetName, targetObj);
      }
    } catch {}

    return { ok: true, snapshotCount: snapshots.length };
  }

  function saveEntry(presetName, entryId, updates) {
    return mutatePreset(presetName, (prompts, promptOrder, ctx) => {
      const item = prompts.find((p) => String(p?.identifier || '') === String(entryId));
      if (item) {
        if ('name' in updates) item.name = String(updates.name);
        if ('role' in updates) item.role = String(updates.role);
        if ('content' in updates) item.content = String(updates.content);
        if ('enabled' in updates) item.enabled = Boolean(updates.enabled);
      }
      if ('enabled' in updates) {
        const orderList = getOrCreateActiveOrderList(promptOrder, ctx);
        if (orderList) {
          const oe = orderList.find((e) => String(e?.identifier || '') === String(entryId));
          if (oe) oe.enabled = Boolean(updates.enabled);
          else orderList.push({ identifier: String(entryId), enabled: Boolean(updates.enabled) });
        }
      }
    });
  }

  function addEntry(presetName, { name, role = 'system', enabled = true, content = '' }) {
    const id = `mkw_p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const res = mutatePreset(presetName, (prompts, promptOrder, ctx) => {
      prompts.push({ identifier: id, name: String(name || '新增条目'), role, enabled: Boolean(enabled), content: String(content || '') });
      const orderList = getOrCreateActiveOrderList(promptOrder, ctx);
      if (orderList) orderList.push({ identifier: id, enabled: Boolean(enabled) });
    });
    return { ...res, id };
  }

  function deleteEntry(presetName, entryId) {
    return { ok: false, blocked: true, reason: '工坊已禁止删除资产（预设条目），请到酒馆原生界面手动删除；可改用 toggle 停用' };
  }

  function rollbackLast() {
    if (snapshots.length === 0) return { ok: false, reason: '暂无可还原的预设快照' };
    const pending = snapshots[snapshots.length - 1];
    if (pending.silentRaw) {
      if (pending.restoring) return { ok: false, reason: '正在还原预设' };
      pending.restoring = true;
      return saveRawPresetSilently(pending.presetName, pending.silentRaw).then((saved) => {
        if (!saved.ok) return { ok: false, reason: '预设还原未保存，请重试' };
        const idx = snapshots.indexOf(pending);
        if (idx >= 0) snapshots.splice(idx, 1);
        return { ok: true, presetName: pending.presetName, silentNonActive: true, snapshotCount: snapshots.length };
      }).finally(() => { pending.restoring = false; });
    }
    const snap = snapshots.pop();
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    if (snap.isActive) {
      const oai = getActiveOai();
      if (!oai) return { ok: false, reason: '主预设对象不可用' };
      oai.prompts = structuredClone(snap.prompts);
      oai.prompt_order = structuredClone(snap.prompt_order);
      try {
        ctx?.saveSettingsDebounced?.();
        topWin?.saveSettingsDebounced?.();
        pm?.savePreset?.(snap.presetName, buildSafePresetPayloadForSave(snap.presetName, oai));
        syncNativeTavernPresetUi(ctx, topWin);
      } catch {}
    } else {
      const raw = readRawPresetSync(snap.presetName);
      if (raw.data) {
        raw.data.prompts = structuredClone(snap.prompts);
        raw.data.prompt_order = structuredClone(snap.prompt_order);
        try { pm?.savePreset?.(snap.presetName, raw.data); } catch {}
      }
    }
    if (draft.presetName === snap.presetName) loadPresetDraft(snap.presetName);
    return { ok: true, presetName: snap.presetName, snapshotCount: snapshots.length };
  }

  function getSnapshotCount() {
    return snapshots.length;
  }

  function clearSnapshots() {
    snapshots.length = 0;
    return { ok: true, snapshotCount: 0 };
  }


  function applyPresetOperations(ops, { cloneAsName = '' } = {}) {
    const list = Array.isArray(ops) ? ops : [];
    if (list.length === 0) return { ok: false, reason: '没有可应用的预设操作' };
    const activeName = getActivePresetName();
    const st0 = loadPresetDraft(activeName);
    if (!st0.loaded || !st0.isActive) {
      return { ok: false, reason: st0.reason || '无法加载当前使用中预设' };
    }


    let appliedOps = 0;
    const patchMisses = [];

    for (const op of list) {
      if (!op || typeof op !== 'object') continue;
      const act = String(op.action || '').toLowerCase();
      const id = String(op.id || '').trim();
      const entry = draft.entries.find((x) => x.id === id);
      const locked = MKW_PresetAi.isSystemAnchor(id) || entry?.marker;
      if (act === 'add' && (entry || locked)) continue;
      if (locked && (act === 'toggle' || act === 'delete')) continue;
      if (entry?.marker && (act === 'patch' || act === 'update')) continue;

      if (act === 'add') {
        addDraftEntryAt({
          id: id || undefined,
          name: op.name || 'AI 新增条目',
          role: op.role || 'system',
          enabled: op.enabled !== false,
          content: String(op.content || ''),
          injection_position: op.injection_position,
          injection_depth: op.injection_depth,
          injection_order: op.injection_order,
        }, op.insertMode || op.position || 'bottom', op.anchorId || op.afterId || '');
        appliedOps++;
      } else if (act === 'toggle') {
        const e = draft.entries.find((x) => x.id === id);
        if (e) {
          e.enabled = op.enabled !== undefined ? Boolean(op.enabled) : !e.enabled;
          draft.dirtyCount += 1;
          appliedOps++;
        }
      } else if (act === 'update') {
        const e = draft.entries.find((x) => x.id === id);
        if (e) {
          if (op.name) e.name = String(op.name);
          if (op.role) e.role = String(op.role);
          if (op.content !== undefined) {
            e.content = String(op.content);
            e.chars = e.content.length;
          }
          if (op.enabled !== undefined && !locked) e.enabled = Boolean(op.enabled);
          if (op.injection_position !== undefined) e.injection_position = Number(op.injection_position);
          if (op.injection_depth !== undefined) e.injection_depth = Number(op.injection_depth);
          draft.dirtyCount += 1;
          appliedOps++;
        }
      } else if (act === 'patch') {
        const e = draft.entries.find((x) => x.id === id);
        if (e && Array.isArray(op.patches)) {
          let txt = String(e.content || '');
          let hit = false;
          for (const pt of op.patches) {
            if (typeof applyTolerantTextPatch === 'function') {
              const res = applyTolerantTextPatch(txt, pt);
              if (res.hit) { txt = res.text; hit = true; }
              else if (res.missReason) patchMisses.push(`${e.name}: ${res.missReason}`);
              continue;
            }
            if (!pt || typeof pt.find !== 'string' || !pt.find) continue;
            if (txt.includes(pt.find)) {
              txt = txt.replace(pt.find, String(pt.replace ?? ''));
              hit = true;
            } else {
              patchMisses.push(`${e.name}: 未找到片段`);
            }
          }
          if (hit) {
            e.content = txt;
            e.chars = txt.length;
            draft.dirtyCount += 1;
            appliedOps++;
          }
        }
      } else if (act === 'move') {
        const mv = moveDraftEntryTo(id, op.insertMode || op.position || 'bottom', op.anchorId || op.afterId || '');
        if (mv.ok) appliedOps++;
      } else if (act === 'delete') {
        patchMisses.push('已禁止删除预设条目，请到酒馆原生界面手动删除；可改用 toggle 停用');
      }
    }

    if (appliedOps === 0) {
      discardDraft();
      return { ok: false, reason: patchMisses.length > 0 ? `局部补丁未命中：${patchMisses.join('；')}` : '没有成功执行的有效操作' };
    }

    // 另存为专版副本模式：克隆当前主预设对象并写入新预设名，不动原主预设
    const cleanClone = String(cloneAsName || '').trim();
    if (cleanClone) {
      const ctx = getCtx();
      const topWin = getTop();
      const pm = getManager();
      const baseOai = getActiveOai();
      if (!baseOai || !Array.isArray(baseOai.prompts)) {
        discardDraft();
        return { ok: false, reason: '无法读取主预设对象以克隆专版' };
      }
      const clonedObj = structuredClone(baseOai);
      const rawById = new Map();
      draft.rawPrompts.forEach((p, idx) => rawById.set(String(p?.identifier || `prompt_${idx}`), p));
      clonedObj.prompts = draft.entries.map((e) => {
        const base = rawById.get(e.id) ? structuredClone(rawById.get(e.id)) : {};
        base.identifier = e.id;
        base.name = e.name;
        base.role = e.role;
        base.enabled = Boolean(e.enabled);
        base.content = e.content;
        if (e.injection_position !== undefined) base.injection_position = e.injection_position;
        if (e.injection_depth !== undefined) base.injection_depth = e.injection_depth;
        if (e.injection_order !== undefined) base.injection_order = e.injection_order;
        return base;
      });
      const nextOrder = structuredClone(baseOai.prompt_order || []);
      const orderList = getOrCreateActiveOrderList(nextOrder, ctx);
      if (orderList) {
        orderList.splice(0, orderList.length, ...draft.entries.map((e) => ({ identifier: e.id, enabled: Boolean(e.enabled) })));
      }
      clonedObj.prompt_order = nextOrder;
      const safeClonedObj = buildSafePresetPayloadForSave(activeName, clonedObj);
      let savedClone = false;
      try {
        if (pm && typeof pm.savePreset === 'function') {
          pm.savePreset(cleanClone, safeClonedObj);
          savedClone = true;
        }
      } catch {}
      asyncReadCache.set(cleanClone, structuredClone(safeClonedObj));
      discardDraft();
      if (!savedClone) {
        try {
          const blob = new Blob([JSON.stringify(safeClonedObj, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = topWin.document.createElement('a');
          a.href = url;
          a.download = `${cleanClone}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {}
      }
      return { ok: true, appliedCount: appliedOps, presetName: cleanClone, cloned: true, downloaded: !savedClone, patchMisses };
    }

    const applyRes = applyDraft();
    return { ...applyRes, appliedCount: appliedOps, patchMisses };
  }


  function exportActivePresetFull({ download = true } = {}) {
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    const oai = getActiveOai();
    const name = getActivePresetName();
    if (!oai && !pm) return { ok: false, reason: '未检测到酒馆预设管理器或当前预设对象' };

    // 优先读取 PresetManager 里的完整预设对象（完整保留 extensions 下的 regex_scripts、TavernHelper 脚本及全部采样参数）
    let rawSaved = null;
    try {
      if (pm && typeof pm.getCompletionPresetByName === 'function') {
        rawSaved = pm.getCompletionPresetByName(name);
      } else if (pm && typeof pm.getPresetSettings === 'function') {
        rawSaved = pm.getPresetSettings(name);
      }
    } catch {}

    const baseObj = (rawSaved && typeof rawSaved === 'object')
      ? structuredClone(rawSaved)
      : (oai ? structuredClone(oai) : {});

    // 同步当前内存中最新的 prompts / prompt_order
    if (oai && Array.isArray(oai.prompts)) baseObj.prompts = structuredClone(oai.prompts);
    if (oai && Array.isArray(oai.prompt_order)) baseObj.prompt_order = structuredClone(oai.prompt_order);

    // 深度合并 extensions，确保预设级正则 (regex_scripts) 与酒馆助手预设脚本 (TavernHelper_scripts / tavern_helper) 无损导出
    const ext = (baseObj.extensions && typeof baseObj.extensions === 'object') ? structuredClone(baseObj.extensions) : {};
    const liveExt = (oai?.extensions && typeof oai.extensions === 'object') ? oai.extensions : null;
    if (liveExt) {
      Object.keys(liveExt).forEach((k) => {
        const val = liveExt[k];
        if (val !== undefined && val !== null) {
          if (Array.isArray(val)) {
            if (val.length > 0 || !Array.isArray(ext[k]) || ext[k].length === 0) ext[k] = structuredClone(val);
          } else if (typeof val === 'object') {
            ext[k] = { ...(ext[k] && typeof ext[k] === 'object' ? ext[k] : {}), ...structuredClone(val) };
          } else if (ext[k] === undefined) {
            ext[k] = val;
          }
        }
      });
    }

    // 兼容 TavernHelper 预设接口补充扩展字段（如酒馆助手把预设脚本放在 getPreset('in_use') 或 getScripts({type:'preset'})）
    try {
      const th = topWin?.TavernHelper || (typeof TavernHelper !== 'undefined' ? TavernHelper : null);
      if (th && typeof th.getPreset === 'function') {
        const thPreset = th.getPreset('in_use');
        if (thPreset?.extensions && typeof thPreset.extensions === 'object') {
          Object.keys(thPreset.extensions).forEach((k) => {
            if (ext[k] === undefined && thPreset.extensions[k] !== undefined) {
              ext[k] = structuredClone(thPreset.extensions[k]);
            }
          });
        }
      }
      if (th && typeof th.getScripts === 'function' && !ext.TavernHelper_scripts) {
        const presetScripts = th.getScripts({ type: 'preset' });
        if (Array.isArray(presetScripts) && presetScripts.length > 0) {
          ext.TavernHelper_scripts = structuredClone(presetScripts);
        }
      }
    } catch {}

    baseObj.extensions = ext;

    const regexCount = Array.isArray(ext.regex_scripts) ? ext.regex_scripts.length : 0;
    const thScripts = Array.isArray(ext.TavernHelper_scripts)
      ? ext.TavernHelper_scripts
      : (Array.isArray(ext.tavern_helper?.scripts) ? ext.tavern_helper.scripts : []);
    const scriptCount = thScripts.length;
    const promptCount = Array.isArray(baseObj.prompts) ? baseObj.prompts.length : 0;

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const safeName = String(name || '当前预设').replace(/[\\/:*?"<>|]+/g, '_').trim() || '当前预设';
    const filename = `${safeName}_备份_${stamp}.json`;
    const jsonStr = JSON.stringify(baseObj, null, 2);

    if (download) {
      try {
        const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = topWin.document.createElement('a');
        a.href = url;
        a.download = filename;
        topWin.document.body?.appendChild?.(a);
        a.click();
        a.remove?.();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 1500);
      } catch (e) {
        return { ok: false, reason: `导出下载失败: ${e?.message || e}` };
      }
    }

    return { ok: true, name, filename, jsonStr, promptCount, regexCount, scriptCount };
  }

  // 静默读取任意已安装预设的原始 JSON 对象（绝不调用 selectPreset，酒馆前台纹丝不动）
  async function readRawPresetObjectSilently(targetName) {
    const clean = String(targetName || '').trim();
    if (!clean) return null;
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    try {
      const list = pm?.getPresetList?.();
      const presetsArr = list?.presets;
      const names = list?.preset_names;
      let idx = -1;
      if (Array.isArray(names)) idx = names.indexOf(clean);
      else if (names && typeof names === 'object' && clean in names) idx = names[clean];
      if (idx !== -1 && presetsArr && presetsArr[idx] && Array.isArray(presetsArr[idx].prompts)) {
        return structuredClone(presetsArr[idx]);
      }
      if (presetsArr && typeof presetsArr === 'object' && presetsArr[clean]?.prompts) {
        return structuredClone(presetsArr[clean]);
      }
    } catch {}
    try {
      const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
      if (fetcher) {
        const headers = { 'Content-Type': 'application/json' };
        try {
          const extra = ctx?.getRequestHeaders?.() || topWin?.getRequestHeaders?.();
          if (extra && typeof extra === 'object') Object.assign(headers, extra);
        } catch {}
        const resp = await fetcher('/api/presets/get', {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: clean, apiId: 'openai' }),
        });
        if (resp && resp.ok) {
          const json = await resp.json();
          const data = json?.preset || json;
          if (data && Array.isArray(data.prompts)) return structuredClone(data);
        }
      }
    } catch {}
    return null;
  }

  // 静默将预设对象保存到指定预设名（仅调用 /api/presets/save 并同步内存数组，绝不切换酒馆当前主预设）
  async function saveRawPresetSilently(saveName, presetObj) {
    const clean = String(saveName || '').trim();
    if (!clean || !presetObj) return { ok: false, downloaded: false };
    const ctx = getCtx();
    const topWin = getTop();
    const pm = getManager();
    let savedToServer = false;
    try {
      const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
      if (fetcher) {
        const headers = { 'Content-Type': 'application/json' };
        try {
          const extra = ctx?.getRequestHeaders?.() || topWin?.getRequestHeaders?.();
          if (extra && typeof extra === 'object') Object.assign(headers, extra);
        } catch (err) { storageWarning('saveRawPresetSilently', err); }
        const resp = await fetcher('/api/presets/save', {
          method: 'POST',
          headers,
          body: JSON.stringify({ apiId: 'openai', name: clean, preset: presetObj }),
        });
        if (resp && resp.ok) savedToServer = true;
      }
    } catch (err) { storageWarning('saveRawPresetSilently', err); }
    // 同步更新 PresetManager 内存缓存（不调用 selectPreset，酒馆当前激活预设保持不变）
    if (!savedToServer) return { ok: false, downloaded: false };
    try {
      const list = pm?.getPresetList?.();
      const presetsArr = list?.presets;
      const names = list?.preset_names;
      let idx = -1;
      if (Array.isArray(names)) idx = names.indexOf(clean);
      else if (names && typeof names === 'object' && clean in names) idx = names[clean];
      if (idx !== -1 && presetsArr && presetsArr[idx]) {
        presetsArr[idx] = structuredClone(presetObj);
      } else if (presetsArr && typeof presetsArr === 'object' && !Array.isArray(presetsArr)) {
        presetsArr[clean] = structuredClone(presetObj);
      }
    } catch (err) { storageWarning('saveRawPresetSilently', err); }
    try { asyncReadCache.set(clean, structuredClone(presetObj)); } catch (err) { storageWarning('saveRawPresetSilently', err); }
    return { ok: savedToServer, downloaded: false };
  }

  // 对任意目标预设应用补丁：若目标为酒馆当前预设则走原地同步；若为其他预设则静默读写落盘且绝不切换酒馆当前预设
  async function applyPresetOperationsToTarget(targetPresetName, ops = [], { cloneAsName = '' } = {}) {
    const activeName = getActivePresetName();
    const targetName = String(targetPresetName || activeName || '').trim();
    const cleanClone = String(cloneAsName || '').trim();
    if (!targetName || targetName === activeName) {
      const res = applyPresetOperations(ops, cleanClone ? { cloneAsName: cleanClone } : {});
      return { ...res, silentNonActive: false };
    }

    const list = Array.isArray(ops) ? ops : [];
    if (list.length === 0) return { ok: false, reason: '没有可应用的预设操作' };
    const rawObj = await readRawPresetObjectSilently(targetName);
    if (!rawObj || !Array.isArray(rawObj.prompts)) {
      return { ok: false, reason: `未能静默读取目标预设《${targetName}》` };
    }

    const previousPreset = cleanClone ? null : structuredClone(rawObj);

    const rawById = new Map();
    rawObj.prompts.forEach((p, idx) => {
      if (p) rawById.set(String(p.identifier || `prompt_${idx}`), p);
    });
    const orderList = getOrCreateActiveOrderList(rawObj.prompt_order || [], getCtx()) || [];
    const seen = new Set();
    const entries = [];
    orderList.forEach((o) => {
      const id = String(o?.identifier || '');
      const p = rawById.get(id);
      if (!p || seen.has(id)) return;
      seen.add(id);
      entries.push({
        id,
        name: String(p.name || id),
        role: p.role || 'system',
        enabled: o.enabled !== false,
        content: String(p.content || ''),
        injection_position: p.injection_position,
        injection_depth: p.injection_depth,
        injection_order: p.injection_order,
        marker: Boolean(p.marker),
      });
    });
    rawObj.prompts.forEach((p, idx) => {
      const id = String(p?.identifier || `prompt_${idx}`);
      if (!p || seen.has(id)) return;
      seen.add(id);
      entries.push({
        id,
        name: String(p.name || id),
        role: p.role || 'system',
        enabled: p.enabled !== false,
        content: String(p.content || ''),
        injection_position: p.injection_position,
        injection_depth: p.injection_depth,
        injection_order: p.injection_order,
        marker: Boolean(p.marker),
      });
    });

    let appliedOps = 0;
    const patchMisses = [];
    for (const op of list) {
      if (!op || typeof op !== 'object') continue;
      const act = String(op.action || '').toLowerCase();
      const id = String(op.id || '').trim();
      const entry = entries.find((x) => x.id === id);
      const locked = MKW_PresetAi.isSystemAnchor(id) || entry?.marker;
      if (act === 'add' && (entry || locked)) continue;
      if (locked && (act === 'toggle' || act === 'delete')) continue;
      if (entry?.marker && (act === 'patch' || act === 'update')) continue;
      if (act === 'add') {
        const newId = id || `mkw_ai_${Date.now().toString(36)}_${appliedOps}`;
        const ent = {
          id: newId,
          name: String(op.name || 'AI 新增条目').trim(),
          role: ['system', 'user', 'assistant'].includes(op.role) ? op.role : 'system',
          enabled: op.enabled !== false,
          content: String(op.content || ''),
          injection_position: op.injection_position !== undefined ? Number(op.injection_position) : 0,
          injection_depth: op.injection_depth !== undefined ? Number(op.injection_depth) : 4,
          injection_order: op.injection_order !== undefined ? Number(op.injection_order) : 100,
        };
        const mode = String(op.insertMode || op.position || 'bottom');
        if (mode === 'top') entries.unshift(ent);
        else if ((mode === 'before' || mode === 'after') && op.anchorId) {
          const aIdx = entries.findIndex((x) => x.id === String(op.anchorId));
          if (aIdx !== -1) entries.splice(mode === 'before' ? aIdx : aIdx + 1, 0, ent);
          else entries.push(ent);
        } else entries.push(ent);
        appliedOps++;
      } else if (act === 'toggle') {
        const e = entries.find((x) => x.id === id);
        if (e) { e.enabled = op.enabled !== undefined ? Boolean(op.enabled) : !e.enabled; appliedOps++; }
      } else if (act === 'update') {
        const e = entries.find((x) => x.id === id);
        if (e) {
          if (op.name) e.name = String(op.name);
          if (op.role) e.role = String(op.role);
          if (op.content !== undefined) e.content = String(op.content);
          if (op.enabled !== undefined && !locked) e.enabled = Boolean(op.enabled);
          if (op.injection_position !== undefined) e.injection_position = Number(op.injection_position);
          if (op.injection_depth !== undefined) e.injection_depth = Number(op.injection_depth);
          appliedOps++;
        }
      } else if (act === 'patch') {
        const e = entries.find((x) => x.id === id);
        if (e && Array.isArray(op.patches)) {
          let txt = String(e.content || '');
          let hit = false;
          for (const pt of op.patches) {
            if (typeof applyTolerantTextPatch === 'function') {
              const res = applyTolerantTextPatch(txt, pt);
              if (res.hit) { txt = res.text; hit = true; }
              else if (res.missReason) patchMisses.push(`${e.name}: ${res.missReason}`);
              continue;
            }
            if (!pt || typeof pt.find !== 'string' || !pt.find) continue;
            if (txt.includes(pt.find)) { txt = txt.replace(pt.find, String(pt.replace ?? '')); hit = true; }
            else patchMisses.push(`${e.name}: 未找到片段`);
          }
          if (hit) { e.content = txt; appliedOps++; }
        }
      } else if (act === 'move') {
        const idx = entries.findIndex((x) => x.id === id);
        if (idx !== -1) {
          const [it] = entries.splice(idx, 1);
          const mode = String(op.insertMode || op.position || 'bottom');
          if (mode === 'top') entries.unshift(it);
          else if ((mode === 'before' || mode === 'after') && op.anchorId) {
            const aIdx = entries.findIndex((x) => x.id === String(op.anchorId));
            if (aIdx !== -1) entries.splice(mode === 'before' ? aIdx : aIdx + 1, 0, it);
            else entries.push(it);
          } else entries.push(it);
          appliedOps++;
        }
      } else if (act === 'delete') {
        patchMisses.push('已禁止删除预设条目，请到酒馆原生界面手动删除；可改用 toggle 停用');
      }
    }

    if (appliedOps === 0) {
      return { ok: false, reason: patchMisses.length > 0 ? `局部补丁未命中：${patchMisses.join('；')}` : '没有成功执行的有效操作' };
    }

    rawObj.prompts = entries.map((e) => {
      const base = rawById.get(e.id) ? structuredClone(rawById.get(e.id)) : {};
      base.identifier = e.id;
      base.name = e.name;
      base.role = e.role;
      base.enabled = Boolean(e.enabled);
      base.content = e.content;
      if (e.injection_position !== undefined) base.injection_position = e.injection_position;
      if (e.injection_depth !== undefined) base.injection_depth = e.injection_depth;
      if (e.injection_order !== undefined) base.injection_order = e.injection_order;
      return base;
    });
    if (Array.isArray(rawObj.prompt_order)) {
      const targetOrd = getOrCreateActiveOrderList(rawObj.prompt_order, getCtx());
      if (targetOrd) {
        targetOrd.splice(0, targetOrd.length, ...entries.map((e) => ({ identifier: e.id, enabled: Boolean(e.enabled) })));
      }
    }

    const saveName = cleanClone || targetName;
    const saved = await saveRawPresetSilently(saveName, rawObj);
    if (saved.ok && previousPreset) pushSnapshot({ presetName: targetName, silentRaw: previousPreset, isActive: false });
    let downloaded = false;
    if (!saved.ok) {
      try {
        const topWin = getTop();
        const blob = new Blob([JSON.stringify(rawObj, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = topWin.document.createElement('a');
        a.href = url;
        a.download = `${saveName}.json`;
        a.click();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 1200);
        downloaded = true;
      } catch {}
    }
    return {
      ok: true,
      appliedCount: appliedOps,
      presetName: saveName,
      silentNonActive: true,
      cloned: Boolean(cleanClone),
      downloaded,
      patchMisses,
    };
  }

  // v2.3.6：预设 extensions 正则/脚本 create/update/patch/toggle（禁删）
  async function applyPresetExtensionOperations(targetPresetName, ops = [], { cloneAsName = '' } = {}) {
    const activeName = getActivePresetName();
    const targetName = String(targetPresetName || activeName || '').trim();
    const saveName = String(cloneAsName || targetName).trim();
    const cleanClone = String(cloneAsName || '').trim();
    const list = Array.isArray(ops) ? ops : [];
    if (!targetName || list.length === 0) return { ok: false, appliedCount: 0, blocked: ['没有可应用的预设资产操作'] };
    let rawObj = await readRawPresetObjectSilently(targetName);
    if (!rawObj && targetName === activeName) {
      const oai = getActiveOai();
      if (oai && typeof oai === 'object') rawObj = structuredClone(oai);
    }
    if (!rawObj || typeof rawObj !== 'object' || !Array.isArray(rawObj.prompts)) {
      return { ok: false, appliedCount: 0, blocked: ['未能读取目标预设《' + targetName + '》'] };
    }
    const previous = structuredClone(rawObj);
    const ext = rawObj.extensions && typeof rawObj.extensions === 'object' ? rawObj.extensions : (rawObj.extensions = {});
    const regexList = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : (ext.regex_scripts = []);
    let scriptList = null;
    let scriptSink = null;
    if (Array.isArray(ext.TavernHelper_scripts)) {
      scriptList = ext.TavernHelper_scripts; scriptSink = 'th';
    } else if (Array.isArray(ext.tavern_helper?.scripts)) {
      scriptList = ext.tavern_helper.scripts; scriptSink = 'thObj';
    } else {
      if (!ext.tavern_helper || typeof ext.tavern_helper !== 'object') ext.tavern_helper = {};
      if (!Array.isArray(ext.tavern_helper.scripts)) ext.tavern_helper.scripts = [];
      scriptList = ext.tavern_helper.scripts; scriptSink = 'thObj';
    }
    const applyPatch = (orig, patches) => {
      let out = String(orig || '');
      let hit = 0;
      for (const pt of (Array.isArray(patches) ? patches : [])) {
        if (typeof applyTolerantTextPatch === 'function') {
          const res = applyTolerantTextPatch(out, pt);
          if (res.hit) { out = res.text; hit++; }
          continue;
        }
        if (pt && typeof pt.find === 'string' && pt.find && out.includes(pt.find)) {
          out = out.replace(pt.find, String(pt.replace ?? ''));
          hit++;
        }
      }
      return { text: out, hit };
    };
    const danger = (code) => (typeof checkDangerousCode === 'function' ? checkDangerousCode(String(code || '')) : null);
    let applied = 0;
    const blocked = [];
    for (const rawOp of list) {
      const op = rawOp && typeof rawOp === 'object' ? rawOp : {};
      const kind = String(op.assetKind || op.kind || (op.findRegex !== undefined || op.replaceString !== undefined ? 'regex' : (op.content !== undefined ? 'script' : ''))).toLowerCase();
      const act = String(op.action || (kind === 'regex' ? 'create' : 'create')).toLowerCase();
      if (act === 'delete') { blocked.push('已禁止删除预设正则/脚本，请到酒馆原生界面手动删除'); continue; }
      const isRegex = kind === 'regex' || kind === 'regex_script' || kind === 'regexScript';
      if (!isRegex && kind !== 'script') { blocked.push('不支持的预设资产类型：' + kind); continue; }
      const opId = String(op.id || '').trim();
      const opName = String(op.scriptName || op.name || '').trim();
      if (isRegex) {
        const idx = (opId || opName) ? regexList.findIndex((r, i) => (opId && String(r?.id || ('prx_' + i)) === opId) || (!opId && opName && String(r?.scriptName || '').trim() === opName)) : -1;
        if (act === 'create') {
          if (idx >= 0) { blocked.push('预设正则「' + (opName || opId) + '」已存在，拒绝重复创建'); continue; }
          const rep = String(op.replaceString ?? '');
          const d = danger(rep); if (d) { blocked.push('硬拦截预设正则「' + (opName || '') + '」' + d); continue; }
          if (op.findRegex) {
            const rxErr = typeof testRegexSyntax === 'function' ? testRegexSyntax(op.findRegex) : null;
            if (rxErr) { blocked.push('预设正则语法错误：' + rxErr); continue; }
          }
          regexList.push({
            id: opId || 'prx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            scriptName: opName || '新建预设正则',
            findRegex: String(op.findRegex || ''),
            replaceString: rep,
            trimStrings: Array.isArray(op.trimStrings) ? op.trimStrings : [],
            placement: Array.isArray(op.placement) && op.placement.length ? op.placement : [2],
            disabled: Boolean(op.disabled),
            markdownOnly: op.markdownOnly !== undefined ? Boolean(op.markdownOnly) : true,
            promptOnly: Boolean(op.promptOnly),
            runOnEdit: op.runOnEdit !== false,
            substituteRegex: Number(op.substituteRegex) || 0,
            minDepth: op.minDepth ?? null,
            maxDepth: op.maxDepth ?? null,
          });
          applied++;
        } else if (idx < 0) {
          blocked.push('未找到预设正则「' + (opName || opId) + '」');
        } else {
          const cur = regexList[idx];
          if (act === 'toggle') {
            cur.disabled = op.disabled !== undefined ? Boolean(op.disabled) : (op.enabled !== undefined ? !Boolean(op.enabled) : !Boolean(cur.disabled));
            applied++;
          } else if (act === 'patch') {
            const pr = applyPatch(cur.replaceString, op.patches);
            if (!pr.hit) { blocked.push('预设正则「' + (cur.scriptName || cur.id) + '」补丁未命中'); continue; }
            const d = danger(pr.text); if (d) { blocked.push('硬拦截预设正则「' + (cur.scriptName || cur.id) + '」' + d); continue; }
            cur.replaceString = pr.text;
            if (op.findRegex !== undefined) cur.findRegex = String(op.findRegex);
            applied++;
          } else if (act === 'update' || act === 'replace') {
            if (op.findRegex !== undefined) {
              const rxErr = typeof testRegexSyntax === 'function' ? testRegexSyntax(op.findRegex) : null;
              if (rxErr) { blocked.push('预设正则语法错误：' + rxErr); continue; }
              cur.findRegex = String(op.findRegex);
            }
            if (op.replaceString !== undefined) {
              const d = danger(op.replaceString); if (d) { blocked.push('硬拦截预设正则「' + (cur.scriptName || cur.id) + '」' + d); continue; }
              cur.replaceString = String(op.replaceString);
            }
            if (op.scriptName !== undefined || op.name !== undefined) cur.scriptName = String(op.scriptName || op.name || cur.scriptName);
            if (op.disabled !== undefined) cur.disabled = Boolean(op.disabled);
            if (op.enabled !== undefined) cur.disabled = !Boolean(op.enabled);
            if (Array.isArray(op.placement)) cur.placement = op.placement.slice();
            applied++;
          } else {
            blocked.push('不支持的预设正则动作：' + act);
          }
        }
      } else {
        const idx = (opId || opName) ? scriptList.findIndex((s, i) => (opId && String(s?.id || ('psc_' + i)) === opId) || (!opId && opName && String(s?.name || '').trim() === opName)) : -1;
        if (act === 'create') {
          if (idx >= 0) { blocked.push('预设脚本「' + (opName || opId) + '」已存在，拒绝重复创建'); continue; }
          const code = String(op.content || '');
          const d = danger(code); if (d) { blocked.push('硬拦截预设脚本「' + (opName || '') + '」' + d); continue; }
          const jsErr = typeof testJsSyntax === 'function' ? testJsSyntax(code) : null;
          if (jsErr) { blocked.push(jsErr); continue; }
          scriptList.push({
            type: 'script',
            id: opId || 'psc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            name: opName || '新建预设脚本',
            enabled: op.enabled !== false,
            content: code,
            info: String(op.info || ''),
            button: op.button || { enabled: false, buttons: [] },
            data: op.data || {},
          });
          applied++;
        } else if (idx < 0) {
          blocked.push('未找到预设脚本「' + (opName || opId) + '」');
        } else {
          const cur = scriptList[idx];
          if (act === 'toggle') {
            cur.enabled = op.enabled !== undefined ? Boolean(op.enabled) : (op.disabled !== undefined ? !Boolean(op.disabled) : !Boolean(cur.enabled));
            applied++;
          } else if (act === 'patch') {
            const pr = applyPatch(cur.content, op.patches);
            if (!pr.hit) { blocked.push('预设脚本「' + (cur.name || cur.id) + '」补丁未命中'); continue; }
            const d = danger(pr.text); if (d) { blocked.push('硬拦截预设脚本「' + (cur.name || cur.id) + '」' + d); continue; }
            cur.content = pr.text;
            applied++;
          } else if (act === 'update' || act === 'replace') {
            if (op.content !== undefined) {
              const d = danger(op.content); if (d) { blocked.push('硬拦截预设脚本「' + (cur.name || cur.id) + '」' + d); continue; }
              const jsErr = typeof testJsSyntax === 'function' ? testJsSyntax(op.content) : null;
              if (jsErr) { blocked.push(jsErr); continue; }
              cur.content = String(op.content);
            }
            if (op.name !== undefined || op.scriptName !== undefined) cur.name = String(op.name || op.scriptName || cur.name);
            if (op.enabled !== undefined) cur.enabled = Boolean(op.enabled);
            if (op.disabled !== undefined) cur.enabled = !Boolean(op.disabled);
            if (op.info !== undefined) cur.info = String(op.info);
            applied++;
          } else {
            blocked.push('不支持的预设脚本动作：' + act);
          }
        }
      }
    }
    if (applied === 0) return { ok: false, appliedCount: 0, blocked, presetName: saveName };
    if (scriptSink === 'thObj' && ext.tavern_helper && typeof ext.tavern_helper === 'object') {
      ext.tavern_helper.scripts = scriptList;
    }
    const saved = await saveRawPresetSilently(saveName, rawObj);
    if (saved.ok && previous && !cleanClone) pushSnapshot({ presetName: targetName, silentRaw: previous, isActive: targetName === activeName });
    try {
      if (targetName === activeName) {
        const oai = getActiveOai();
        if (oai && typeof oai === 'object') {
          if (!oai.extensions || typeof oai.extensions !== 'object') oai.extensions = {};
          oai.extensions.regex_scripts = structuredClone(regexList);
          if (scriptSink === 'th') oai.extensions.TavernHelper_scripts = structuredClone(scriptList);
          else {
            if (!oai.extensions.tavern_helper || typeof oai.extensions.tavern_helper !== 'object') oai.extensions.tavern_helper = {};
            oai.extensions.tavern_helper.scripts = structuredClone(scriptList);
          }
          try { getCtx()?.saveSettingsDebounced?.(); } catch {}
        }
      }
    } catch {}
    return { ok: Boolean(saved.ok), appliedCount: applied, blocked, presetName: saveName, silentNonActive: targetName !== activeName, snapshotPushed: Boolean(saved.ok && previous && !cleanClone) };
  }

  async function exportPresetFullByName(targetPresetName, { download = true } = {}) {
    const activeName = getActivePresetName();
    const clean = String(targetPresetName || activeName || '').trim();
    if (!clean || clean === activeName) {
      return exportActivePresetFull({ download });
    }
    const rawObj = await readRawPresetObjectSilently(clean);
    if (!rawObj || !Array.isArray(rawObj.prompts)) {
      return { ok: false, reason: `未能静默读取预设《${clean}》` };
    }
    const ext = rawObj.extensions && typeof rawObj.extensions === 'object' ? rawObj.extensions : {};
    const regexCount = Array.isArray(ext.regex_scripts) ? ext.regex_scripts.length : 0;
    const thScripts = Array.isArray(ext.TavernHelper_scripts)
      ? ext.TavernHelper_scripts
      : (Array.isArray(ext.tavern_helper?.scripts) ? ext.tavern_helper.scripts : []);
    const scriptCount = thScripts.length;
    const promptCount = rawObj.prompts.length;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const safeName = clean.replace(/[\/:*?"<>|]+/g, '_').trim() || '预设';
    const filename = `${safeName}_备份_${stamp}.json`;
    const jsonStr = JSON.stringify(rawObj, null, 2);
    if (download) {
      try {
        const topWin = getTop();
        const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = topWin.document.createElement('a');
        a.href = url;
        a.download = filename;
        topWin.document.body?.appendChild?.(a);
        a.click();
        a.remove?.();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 1500);
      } catch (e) {
        return { ok: false, reason: `导出下载失败: ${e?.message || e}` };
      }
    }
    return { ok: true, name: clean, filename, jsonStr, promptCount, regexCount, scriptCount };
  }

  return {
    getActivePresetName,
    exportActivePresetFull,
    exportPresetFullByName,
    listPresets,
    readPresetEntries,
    loadPresetDraft,
    loadPresetDraftAsync,
    getDraftState,
    discardDraft,
    toggleDraftEntry,
    updateDraftEntry,
    addDraftEntryAt,
    moveDraftEntry,
    moveDraftEntryTo,
    deleteDraftEntry,
    applyDraft,
    selectPreset,
    getBasket,
    addToBasket,
    removeFromBasket,
    clearBasket,
    importFromBasket,
    saveEntry,
    addEntry,
    deleteEntry,
    rollbackLast,
    getSnapshotCount,
    clearSnapshots,
    applyPresetOperations,
    applyPresetOperationsToTarget,
    applyPresetExtensionOperations
  };
})();
