// ===== src/bridges/extensionBridge.js =====
// 预留桥梁 3：通用第三方插件配置桥（保险丝模式：默认只读锁定，玩家强制解锁+快照后可局部合并改写）
const MKW_ExtensionBridge = (function () {
  const snapshots = new Map();

  function getSettingsMap() {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    return ctx?.extensionSettings || null;
  }

  function listExtensions() {
    const es = getSettingsMap();
    if (!es || typeof es !== 'object') return [];
    return Object.keys(es).map((key) => {
      const val = es[key];
      const lockedByDefault = typeof PROTECTED_PLUGIN_RE !== 'undefined' && PROTECTED_PLUGIN_RE.test(key);
      return {
        key,
        type: Array.isArray(val) ? 'array' : typeof val,
        lockedByDefault
      };
    });
  }

  // 结构采样器：仅提取真实键名与轻量示例，供 AI 局部修补而不盲写覆盖
  function sampleSchema(key, maxKeys = 24) {
    const es = getSettingsMap();
    if (!es || !(key in es)) return null;
    const val = es[key];
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      return { key, kind: Array.isArray(val) ? 'array' : typeof val, length: Array.isArray(val) ? val.length : undefined };
    }
    const fields = {};
    for (const k of Object.keys(val).slice(0, maxKeys)) {
      const v = val[k];
      fields[k] = Array.isArray(v) ? `array(${v.length})` : (v === null ? 'null' : typeof v);
    }
    return { key, kind: 'object', fields };
  }

  function safeDeepClone(val, seen = new WeakMap()) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (typeof structuredClone === 'function') {
      try { return structuredClone(val); } catch {}
    }
    try { return JSON.parse(JSON.stringify(val)); } catch {}
    if (seen.has(val)) return seen.get(val);
    if (Array.isArray(val)) {
      const arr = [];
      seen.set(val, arr);
      for (let i = 0; i < val.length; i++) {
        const item = val[i];
        arr[i] = typeof item === 'function' ? undefined : safeDeepClone(item, seen);
      }
      return arr;
    }
    const out = {};
    seen.set(val, out);
    for (const k of Object.keys(val)) {
      const v = val[k];
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      out[k] = safeDeepClone(v, seen);
    }
    return out;
  }

  function saveSnapshot(key, label = '插件配置改动前快照') {
    const es = getSettingsMap();
    if (!es || !(key in es)) return null;
    const id = `esnap_${key}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    snapshots.set(id, { id, key, label, timestamp: Date.now(), data: safeDeepClone(es[key]) });
    return id;
  }

  function rollback(snapshotId) {
    const snap = snapshots.get(snapshotId);
    const es = getSettingsMap();
    if (!snap || !es) return false;
    es[snap.key] = safeDeepClone(snap.data);
    try { (typeof getSTContext === 'function' ? getSTContext() : null)?.saveSettingsDebounced?.(); } catch {}
    return true;
  }

  function patchExtension(key, patchObj = {}, { forceUnlock = false, createSnapshot = true } = {}) {
    const es = getSettingsMap();
    if (!es || !(key in es)) return { ok: false, reason: `未找到插件配置: ${key}` };
    const isProtected = typeof PROTECTED_PLUGIN_RE !== 'undefined' && PROTECTED_PLUGIN_RE.test(key);
    if (isProtected && !forceUnlock) {
      return { ok: false, locked: true, reason: `插件 "${key}" 默认受保险丝保护，需玩家明确确认 forceUnlock 后方可修改` };
    }
    if (!patchObj || typeof patchObj !== 'object' || Array.isArray(patchObj)) {
      return { ok: false, reason: '仅支持局部对象键位合并 (Patch)' };
    }
    const snapshotId = createSnapshot ? saveSnapshot(key, `修改插件 ${key} 前`) : null;
    const cur = es[key];
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      es[key] = { ...cur, ...safeDeepClone(patchObj) };
    } else {
      es[key] = safeDeepClone(patchObj);
    }
    try { (typeof getSTContext === 'function' ? getSTContext() : null)?.saveSettingsDebounced?.(); } catch {}
    return {
      ok: true,
      key,
      snapshotId,
      rollback: () => (snapshotId ? rollback(snapshotId) : false)
    };
  }

  return { listExtensions, sampleSchema, saveSnapshot, rollback, patchExtension };
})();
