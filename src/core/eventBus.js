// ===== src/core/eventBus.js =====
// 跨模块发布/订阅总线
const MKW_EventBus = (function () {
  const listeners = new Map();
  function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => off(event, handler);
  }
  function off(event, handler) {
    const set = listeners.get(event);
    if (set) set.delete(handler);
  }
  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try { fn(payload); } catch (err) { console.error('[MKW EventBus]', event, err); }
    }
  }
  return { on, off, emit };
})();
