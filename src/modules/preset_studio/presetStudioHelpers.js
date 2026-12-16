// ===== src/modules/preset_studio/presetStudioHelpers.js =====
// 统筹页纯工具函数（重构批次2自 presetStudioUi.js 拆出；不依赖 UI 闭包状态，行为与原实现一致）
const MKW_PresetStudioHelpers = (function () {
  function estTok(txt) {
    if (typeof MKW_PresetAi !== 'undefined' && typeof MKW_PresetAi.estimateTokens === 'function') {
      return MKW_PresetAi.estimateTokens(txt);
    }
    return Math.ceil(String(txt || '').length / 2);
  }

  function fmtTok(n) {
    const v = Number(n) || 0;
    if (v >= 1000) return `~${(v / 1000).toFixed(1)}k`;
    return `~${v}`;
  }

  function fmtWanTok(n) {
    const v = Number(n) || 0;
    if (v >= 10000) return `~${(v / 10000).toFixed(1)}万`;
    if (v >= 1000) return `~${(v / 1000).toFixed(1)}k`;
    return `~${v}`;
  }

  function estBytes(str) {
    const s = String(str || '');
    try {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    } catch {}
    return s.length * 2;
  }

  function fmtBytes(b) {
    const n = Number(b) || 0;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  function downloadTextFile(filename, content, notify) {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const isJson = /\.json$/i.test(filename);
      const blob = new Blob([String(content || '')], { type: isJson ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = topWin.document.createElement('a');
      a.href = url;
      a.download = filename || 'modified.json';
      topWin.document.body?.appendChild?.(a);
      a.click();
      a.remove?.();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch {} }, 1000);
      return true;
    } catch (err) {
      notify(`下载失败: ${err?.message || err}`, 'error');
      return false;
    }
  }

  async function copyPlainText(text, okMsg = '已复制到剪贴板', notify) {
    const str = String(text || '');
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      if (topWin?.navigator?.clipboard?.writeText) {
        await topWin.navigator.clipboard.writeText(str);
        notify(okMsg, 'success');
        return true;
      }
    } catch {}
    try {
      const topDoc = (typeof getTopWin === 'function' ? getTopWin() : window).document;
      const ta = topDoc.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      topDoc.body.appendChild(ta);
      ta.select();
      topDoc.execCommand('copy');
      ta.remove();
      notify(okMsg, 'success');
      return true;
    } catch {
      notify('复制失败，请点查看后手动长按复制', 'warning');
      return false;
    }
  }

  function sanitizeAssetFilename(name, suffix) {
    const base = String(name || '未命名').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48) || 'asset';
    return `${base}${suffix}`;
  }

  function isPresetProfileModeNow() {
    if (typeof MKW_PresetAi !== 'undefined' && typeof MKW_PresetAi.isPresetProfileMode === 'function') {
      return MKW_PresetAi.isPresetProfileMode();
    }
    const c = typeof loadConfig === 'function' ? loadConfig() : (typeof cfg !== 'undefined' ? cfg : {});
    const eff = typeof buildEffectiveModuleCfg === 'function' ? buildEffectiveModuleCfg(c, 'preset') : c;
    return eff?.apiMode === 'profile';
  }

  function shouldUseOnDemandCatalogFile(file, opts = {}) {
    if (typeof MKW_PresetAi !== 'undefined' && typeof MKW_PresetAi.shouldUseOnDemandCatalogForFile === 'function') {
      return MKW_PresetAi.shouldUseOnDemandCatalogForFile(file, opts);
    }
    if (!opts?.toolsActive || opts?.forceMode === 'direct') return false;
    if (opts?.forceMode === 'index' || opts?.basketIndexMode === true) return true;
    const idxTokCap = typeof ATT_INDEX_THRESHOLD_TOKENS === 'number' ? ATT_INDEX_THRESHOLD_TOKENS : 50000;
    const idxByteCap = typeof ATT_INDEX_THRESHOLD_BYTES === 'number' ? ATT_INDEX_THRESHOLD_BYTES : 200 * 1024;
    const b = Number(file?.bytes) > 0 ? Number(file.bytes) : estBytes(file?.content || '');
    const t = Number(file?.tokens) > 0 ? Number(file.tokens) : estTok(file?.content || '');
    return b >= idxByteCap || t >= idxTokCap;
  }

  function getPresetToolsCfg() {
    const c = typeof loadConfig === 'function' ? loadConfig() : {};
    const pt = c?.presetTools && typeof c.presetTools === 'object' ? c.presetTools : {};
    const defSel = typeof MKW_PresetTools !== 'undefined'
      ? MKW_PresetTools.RECOMMENDED_IDS
      : ['search_presets', 'inspect_regex_scripts', 'read_file_basket', 'sample_chat_floors', 'test_regex_live', 'dry_run_preset_patch'];
    const selected = Array.isArray(pt.selected) ? pt.selected.map(String) : [...defSel];
    const maxRounds = Number.isFinite(Number(pt.maxRounds)) ? Math.max(0, Math.round(Number(pt.maxRounds))) : 4;
    return { enabled: Boolean(pt.enabled), maxRounds, selected };
  }

  return {
    estTok, fmtTok, fmtWanTok, estBytes, fmtBytes,
    downloadTextFile, copyPlainText, sanitizeAssetFilename,
    isPresetProfileModeNow, shouldUseOnDemandCatalogFile, getPresetToolsCfg,
  };
})();
