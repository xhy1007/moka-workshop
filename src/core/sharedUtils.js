// ===== src/core/sharedUtils.js =====
// 说明：esc 为既有 4 字符转义（保持现有 UI 输出完全一致）；escapeHtmlFull 为含单引号的 5 字符转义。
const htmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (ch) => htmlEscapes[ch]);
}
function escapeHtmlFull(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function isSafeImgSrc(src) {
  const s = String(src || '').trim();
  if (!s) return false;
  const lower = s.toLowerCase();
  return (
    (lower.startsWith('data:image/') && !lower.startsWith('data:image/svg+xml'))
    || lower.startsWith('blob:')
    || lower.startsWith('http://')
    || lower.startsWith('https://')
    || (s.startsWith('/') && !s.startsWith('//'))
  );
}

const _uiTextTokCache = new Map();
const UI_TEXT_TOK_CACHE_MAX = 2000;
function estimateTextTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const useCache = s.length >= 64 && s.length <= 400000;
  if (useCache) {
    const hit = _uiTextTokCache.get(s);
    if (hit !== undefined) return hit;
  }
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++;
    } else {
      other++;
    }
  }
  const tok = Math.round(cjk * 0.85 + other * 0.28);
  if (useCache) {
    if (_uiTextTokCache.size >= UI_TEXT_TOK_CACHE_MAX) {
      const dropN = Math.ceil(UI_TEXT_TOK_CACHE_MAX / 4);
      let d = 0;
      for (const k of _uiTextTokCache.keys()) {
        _uiTextTokCache.delete(k);
        if (++d >= dropN) break;
      }
    }
    _uiTextTokCache.set(s, tok);
  }
  return tok;
}

function formatTokenCount(tokens) {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 10000) {
    return (n / 10000).toFixed(2).replace(/\.?0+$/, '') + 'w';
  }
  if (n >= 1000) {
    return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return String(n);
}
