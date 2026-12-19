// ===== src/modules/workbench/workbenchPrewarm.js =====
// 幕后工坊 · 静默数据预热调度器（仅预热数据缓存，不渲染隐藏 DOM）
// 玩家正常使用酒馆时，工坊关闭 45 秒后利用空闲时间分片预加载当前卡聊天记录/世界书/图库元数据；
// 玩家打开工坊或切换卡/对话时立即取消旧任务，避免和 MVU/酒馆助手抢主线程。

const MKW_WorkbenchPrewarm = (function () {
  const PREWARM_DELAY_MS = 45000;
  const TASK_YIELD_MS = 16;
  let timerId = null;
  let generation = 0;
  let running = false;
  let inited = false;
  let disposed = false;
  let boundTopDoc = null;
  const cleanups = [];

  function safeWarn(scope, err) {
    try {
      if (typeof storageWarning === 'function') storageWarning(scope, err);
      else console.warn('[幕后工坊] ' + scope, err);
    } catch {}
  }

  function getModalState() {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const doc = topWin.document;
      const md = doc.getElementById(typeof MODAL_ID !== 'undefined' ? MODAL_ID : 'trtp_wn_modal');
      const bd = doc.getElementById(typeof BACKDROP_ID !== 'undefined' ? BACKDROP_ID : 'trtp_wn_backdrop');
      return { topWin, doc, modalOpen: Boolean(md && bd && bd.classList.contains('open')) };
    } catch {
      return { topWin: window, doc: null, modalOpen: false };
    }
  }

  function isGenerating() {
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      return Boolean(ctx?.isGenerating);
    } catch { return false; }
  }

  function isTestMode() {
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      return Boolean(topWin?.__MKW_TEST_MODE__ || window?.__MKW_TEST_MODE__);
    } catch { return false; }
  }

  function canRun() {
    if (disposed) return false;
    const { doc, modalOpen } = getModalState();
    if (modalOpen) return false;
    if (doc && doc.hidden) return false;
    if (isGenerating()) return false;
    return true;
  }

  function clearTimer() {
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  function cancel() {
    generation += 1;
    clearTimer();
  }

  function schedule(delay = PREWARM_DELAY_MS) {
    if (isTestMode()) return;
    clearTimer();
    if (isGenerating()) return;
    const state = getModalState();
    if (state.modalOpen) return;
    const myGen = generation;
    timerId = setTimeout(() => {
      timerId = null;
      if (myGen !== generation || !canRun()) return;
      void run(myGen);
    }, Math.max(0, Number(delay) || 0));
  }

  function yieldIdle(myGen) {
    return new Promise((resolve) => {
      if (myGen !== generation) { resolve(); return; }
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const ric = topWin?.requestIdleCallback;
      if (typeof ric === 'function') {
        let done = false;
        const finish = () => { if (done) return; done = true; resolve(); };
        try { ric(finish, { timeout: 800 }); return; } catch {}
      }
      setTimeout(resolve, TASK_YIELD_MS);
    });
  }

  async function prewarmBoundWorldbook(myGen) {
    if (typeof getCurrentCharInfo !== 'function' || typeof loadWorldbookData !== 'function') return;
    const boundBook = String(getCurrentCharInfo()?.boundBook || '').trim();
    if (!boundBook) return;
    if (typeof wbEntriesCache !== 'undefined' && wbEntriesCache.has(boundBook)) return;
    const data = await loadWorldbookData(boundBook);
    if (myGen !== generation || !canRun()) return;
    if (typeof wbEntriesCache !== 'undefined' && typeof sortEntriesInHostOrder === 'function') {
      wbEntriesCache.set(boundBook, sortEntriesInHostOrder(data?.entries || {}));
    }
  }

  const TASKS = [
    {
      name: '策划聊天记录',
      run: async () => {
        if (typeof prewarmCardChatSession !== 'function' || typeof getChatSessionCardKey !== 'function') return;
        await prewarmCardChatSession(getChatSessionCardKey());
      },
    },
    {
      name: '质检聊天记录',
      run: async () => {
        if (typeof prewarmDiagChatSession !== 'function') return;
        const cardKey = typeof getSnapshotCardKey === 'function' ? getSnapshotCardKey() : '';
        const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
        const chatId = String(ctx?.chatId || 'default_chat');
        await prewarmDiagChatSession(`${cardKey}::${chatId}`);
      },
    },
    {
      name: '统筹聊天记录',
      run: async () => {
        if (typeof prewarmScopedChatSession !== 'function') return;
        await prewarmScopedChatSession('preset_chat', '__global__');
      },
    },
    {
      name: '统筹附件篮',
      run: async () => {
        if (typeof prewarmScopedChatSession !== 'function') return;
        await prewarmScopedChatSession('preset_basket', '__global__');
      },
    },
    {
      name: '当前世界书',
      run: prewarmBoundWorldbook,
    },
    {
      name: '图库相册与照片元数据',
      run: async () => {
        // 图库书架只预热相册与摘要，不再全量扫描照片元数据；打开相册时再按 albumId 按需读取。
        if (typeof albumListAll === 'function') await albumListAll();
        if (!canRun()) return;
        if (typeof albumGetAlbumSummaries === 'function') await albumGetAlbumSummaries();
      },
    },
  ];

  async function run(myGen) {
    if (running || myGen !== generation || !canRun()) return;
    running = true;
    try {
      for (const task of TASKS) {
        if (myGen !== generation || !canRun()) break;
        try {
          await task.run(myGen);
        } catch (err) {
          safeWarn('静默预热-' + task.name, err);
        }
        if (myGen !== generation || !canRun()) break;
        await yieldIdle(myGen);
      }
    } finally {
      running = false;
      // 若旧任务在打开发起新一轮预热后才结束，确保不会把新一轮卡死；必要时补一次调度
      if (myGen !== generation && !disposed && canRun() && !timerId) schedule();
    }
  }

  function addEvent(es, evName, fn) {
    if (!es || typeof es.on !== 'function' || !evName) return;
    try {
      es.on(evName, fn);
      cleanups.push(() => {
        try {
          if (typeof es.removeListener === 'function') es.removeListener(evName, fn);
          else if (typeof es.off === 'function') es.off(evName, fn);
        } catch {}
      });
    } catch {}
  }

  function init() {
    if (inited || disposed || isTestMode()) return;
    inited = true;
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const es = ctx?.eventSource || topWin?.eventSource;
      const et = ctx?.event_types || topWin?.event_types || {};
      const onCtxChange = () => { cancel(); schedule(); };
      const onGenStart = () => { cancel(); };
      const onGenEnd = () => { schedule(); };
      addEvent(es, et.CHAT_CHANGED || 'chat_changed', onCtxChange);
      addEvent(es, et.CHARACTER_SELECTED || 'character_selected', onCtxChange);
      addEvent(es, et.GENERATION_STARTED || 'generation_started', onGenStart);
      addEvent(es, et.GENERATION_ENDED || 'generation_ended', onGenEnd);
      try {
        if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
          const unsub = MKW_EventBus.on('host:card_changed', onCtxChange);
          cleanups.push(() => {
            try {
              if (typeof unsub === 'function') unsub();
              else if (typeof MKW_EventBus.off === 'function') MKW_EventBus.off('host:card_changed', onCtxChange);
            } catch {}
          });
        }
      } catch {}
      const onVisibility = () => {
        if (!topWin?.document) return;
        if (topWin.document.hidden) cancel();
        else schedule();
      };
      boundTopDoc = topWin?.document || null;
      if (boundTopDoc && typeof boundTopDoc.addEventListener === 'function') {
        boundTopDoc.addEventListener('visibilitychange', onVisibility);
        cleanups.push(() => { try { boundTopDoc.removeEventListener('visibilitychange', onVisibility); } catch {} });
      }
    } catch {}
    schedule();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    inited = false;
    cancel();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try { fn(); } catch {}
    }
    boundTopDoc = null;
  }

  return {
    init,
    schedule,
    cancel,
    dispose,
    isRunning: () => running,
    getDelayMs: () => PREWARM_DELAY_MS,
  };
})();
