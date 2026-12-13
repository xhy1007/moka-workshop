// ===== src/core/tabRegistry.js =====
// 树状插件注册表：新功能模块只需注册即可挂载，不侵入其他模块
const MKW_TabRegistry = (function () {
  const plugins = new Map();
  function register(plugin) {
    if (!plugin || !plugin.id) throw new Error('[MKW TabRegistry] 插件必须包含 id');
    plugins.set(plugin.id, plugin);
  }
  function get(id) {
    return plugins.get(id) || null;
  }
  function list() {
    return Array.from(plugins.values()).map((p) => ({ id: p.id, title: p.title || p.id, icon: p.icon || '🧩' }));
  }
  function mountInto(id, container) {
    const p = plugins.get(id);
    if (!p || !container) return false;
    p.mount(container, { eventBus: MKW_EventBus, storage: { loadConfig, saveConfig }, constants: { EXT_NAME, EXT_VERSION } });
    return true;
  }
  return { register, get, list, mountInto };
})();
