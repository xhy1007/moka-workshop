// ===== src/modules/diag_assistant/index.js =====
// 独立插件：🩺 变量诊断（实时变量编辑器 + 预设条目管理，1.1.1 高质感 UI 重构版）
const MKW_DiagAssistant = { renderManualPresetInto: null, dispose: null };

function registerDiagAssistantPlugin() {
  if (typeof MKW_TabRegistry === 'undefined') return;

  const SVG = {
    up: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>',
    down: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
    move: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></svg>',
    copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    stitch: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
    pin: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
    eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    send: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
    rerun: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
    edit: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>'
  };

  MKW_TabRegistry.register({
    id: 'diag_assistant',
    title: '质检',
    icon: '🩺',
    mount(container) {
      if (typeof MKW_DiagAssistant.dispose === 'function') {
        try { MKW_DiagAssistant.dispose(); } catch {}
      }
      let subTab = 'auto'; // 'auto' | 'vars'
      let activeManualHost = null;
      let activeManualBody = null;
      const getManualPresetBody = () => activeManualBody || container.querySelector('#mkw_diag_body');
      let selectedPreset = '';
      let presetFilter = '';
      let lastHostSig = '';
      let boundStEvents = false;
      let boundEventSource = null;
      let boundSyncHandler = null;
      const boundStEventNames = [];
      const diagBusCleanups = [];
      let isMountDisposed = false;

      function notify(msg) {
        if (typeof showToast === 'function') showToast(msg);
      }

      function esc(s) {
        return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      }

      function copyText(text, label = '正文') {
        const str = String(text ?? '');
        const done = () => notify(`已复制${label}（${str.length}字）`);
        const nav = (typeof getTopWin === 'function' ? getTopWin().navigator : null) || (typeof navigator !== 'undefined' ? navigator : null);
        if (nav?.clipboard?.writeText) {
          nav.clipboard.writeText(str).then(done).catch(() => fallbackCopy(str, done));
          return;
        }
        fallbackCopy(str, done);
      }

      function fallbackCopy(str, done) {
        try {
          const doc = container.ownerDocument || document;
          const ta = doc.createElement('textarea');
          ta.value = str;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          doc.body.appendChild(ta);
          ta.select();
          doc.execCommand('copy');
          ta.remove();
          done();
        } catch {
          notify('复制失败，请手动长按选择复制');
        }
      }

      function captureScroll() {
        const listEl = container.querySelector('#mkw_pm_list');
        const outerBody = container.closest?.('.tr-body');
        return {
          listTop: listEl ? listEl.scrollTop : 0,
          outerTop: outerBody ? outerBody.scrollTop : 0
        };
      }

      function restoreScroll(pos) {
        if (!pos) return;
        const listEl = container.querySelector('#mkw_pm_list');
        const outerBody = container.closest?.('.tr-body');
        if (listEl) listEl.scrollTop = pos.listTop || 0;
        if (outerBody) outerBody.scrollTop = pos.outerTop || 0;
      }

      let pendingCardRefresh = false;
      let autoDiagUiDirty = false;
      let presetSyncDirty = false;
      let varEditorDirty = true;

      function isWorkshopModalOpen() {
        try {
          const topDoc = (typeof getTopWin === 'function' ? getTopWin() : window)?.document;
          const bd = topDoc?.getElementById?.(typeof BACKDROP_ID !== 'undefined' ? BACKDROP_ID : 'trtp_wn_backdrop');
          if (!bd) return container && container.isConnected !== false;
          return bd.classList.contains('open');
        } catch {
          return true;
        }
      }

      function bindTavernPresetEvents() {
        if (boundStEvents || isMountDisposed) return;
        const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
        const es = ctx?.eventSource;
        if (!es || typeof es.on !== 'function') return;
        const et = ctx?.event_types || {};
        const eventsToBind = [];
        if (et.PRESET_CHANGED) eventsToBind.push(et.PRESET_CHANGED);
        if (et.SETTINGS_UPDATED && et.SETTINGS_UPDATED !== et.PRESET_CHANGED) eventsToBind.push(et.SETTINGS_UPDATED);
        if (eventsToBind.length === 0) return;
        boundStEvents = true;
        boundEventSource = es;
        boundSyncHandler = () => {
          if (isMountDisposed || typeof MKW_PresetManager === 'undefined') return;
          // v1.8.15 关闭工坊期间彻底休眠隐藏 DOM 重绘，仅记脏标记，下次打开时一次性同步
          if (!isWorkshopModalOpen()) {
            presetSyncDirty = true;
            return;
          }
          const st = MKW_PresetManager.getDraftState();
          if (st.dirtyCount > 0) return;
          if (activeManualBody && activeManualBody.isConnected !== false) {
            MKW_PresetManager.loadPresetDraft(selectedPreset);
            renderPresetManagerView(activeManualBody, true);
          }
        };
        try {
          for (const evName of eventsToBind) {
            es.on(evName, boundSyncHandler);
            boundStEventNames.push(evName);
          }
        } catch {}
      }

      function unbindTavernPresetEvents() {
        if (boundEventSource && boundSyncHandler && boundStEventNames.length > 0) {
          for (const evName of boundStEventNames) {
            try {
              if (typeof boundEventSource.removeListener === 'function') {
                boundEventSource.removeListener(evName, boundSyncHandler);
              } else if (typeof boundEventSource.off === 'function') {
                boundEventSource.off(evName, boundSyncHandler);
              }
            } catch {}
          }
        }
        boundStEventNames.length = 0;
        boundEventSource = null;
        boundSyncHandler = null;
        boundStEvents = false;
      }

      if (typeof MKW_AutoDiag !== 'undefined') {
        MKW_AutoDiag.bindAutoListener();
        MKW_AutoDiag.setOnUpdate((meta) => {
          if (meta?.chatChanged && typeof MKW_AutoDiagUi !== 'undefined') MKW_AutoDiagUi.resetWbCache?.();
          // v1.8.15 关闭工坊期间跳过质检面板隐藏 DOM 重绘（自动诊断后台触发、悬浮胶囊、API 请求与自动应用均照常运行）
          if (!isWorkshopModalOpen()) {
            autoDiagUiDirty = true;
            return;
          }
          if (subTab === 'auto' && container.isConnected !== false) {
            const body = container.querySelector('#mkw_diag_body');
            if (body) renderAutoDiagView(body, true);
          }
        });
      }

      function formatTs(ts) {
        try {
          const d = new Date(Number(ts || Date.now()));
          const mm = String(d.getMonth() + 1).padStart(2, '0');
          const dd = String(d.getDate()).padStart(2, '0');
          const hh = String(d.getHours()).padStart(2, '0');
          const mi = String(d.getMinutes()).padStart(2, '0');
          return `${mm}-${dd} ${hh}:${mi}`;
        } catch { return ''; }
      }

      function refreshOnCardChange(force = false) {
        bindTavernPresetEvents();
        if (!isWorkshopModalOpen()) {
          pendingCardRefresh = true;
          varEditorDirty = true;
          return;
        }
        const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
        const activePreset = typeof MKW_PresetManager !== 'undefined'
          ? (MKW_PresetManager.listPresets().find((p) => p.isActive)?.name || '')
          : '';
        const diagShiftSig = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getCurrentShiftSlotKey === 'function')
          ? MKW_Personas.getCurrentShiftSlotKey(Date.now(), 'diag')
          : '';
        const sig = `${ctx?.characterId ?? ''}::${ctx?.chatId ?? ''}::${activePreset}::${diagShiftSig}`;
        const hasPending = pendingCardRefresh || autoDiagUiDirty || presetSyncDirty;
        if (!force && !hasPending && sig === lastHostSig) return;
        const cardChanged = sig !== lastHostSig;
        lastHostSig = sig;
        pendingCardRefresh = false;
        autoDiagUiDirty = false;
        if (cardChanged || force) varEditorDirty = true;
        // v1.8.15 变量编辑器改为按需懒加载：仅当用户停留在「变量修改」子页时才拉取变量
        if (subTab === 'vars' && varEditorDirty && typeof MKW_VarEditor !== 'undefined') {
          varEditorDirty = false;
          MKW_VarEditor.loadFromBridge();
        }
        if (typeof MKW_AutoDiag !== 'undefined') MKW_AutoDiag.ensureSessionLoaded(cardChanged || force);
        if ((presetSyncDirty || cardChanged || force) && activeManualBody && activeManualBody.isConnected !== false && typeof MKW_PresetManager !== 'undefined') {
          presetSyncDirty = false;
          const st = MKW_PresetManager.getDraftState();
          if (st.dirtyCount === 0) MKW_PresetManager.loadPresetDraft(selectedPreset || activePreset);
          renderPresetManagerView(activeManualBody, true);
        }
        if (container && container.isConnected !== false) renderShell();
      }

      if (typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
        const addDiagBus = (evName, fn) => {
          const unsub = MKW_EventBus.on(evName, fn);
          diagBusCleanups.push(() => {
            try {
              if (typeof unsub === 'function') unsub();
              else if (typeof MKW_EventBus.off === 'function') MKW_EventBus.off(evName, fn);
            } catch {}
          });
        };
        addDiagBus('host:card_changed', () => { if (!isMountDisposed) refreshOnCardChange(true); });
        addDiagBus('diag:refresh', () => { if (!isMountDisposed) refreshOnCardChange(false); });
        addDiagBus('vars:dirty', () => {
          if (isMountDisposed) return;
          varEditorDirty = true;
          if (isWorkshopModalOpen() && subTab === 'vars' && typeof MKW_VarEditor !== 'undefined') {
            varEditorDirty = false;
            MKW_VarEditor.loadFromBridge();
            const body = container.querySelector('#mkw_diag_body');
            if (body) MKW_VarEditor.mount(body, notify);
          }
        });
        addDiagBus('persona:changed', () => {
          if (isMountDisposed) return;
          if (!isWorkshopModalOpen()) { pendingCardRefresh = true; return; }
          if (container && container.isConnected !== false) renderShell();
        });
      }

      function renderShell() {
        bindTavernPresetEvents();
        container.innerHTML = `
          <div class="mkw-mod-diag">
            <div class="mkw-diag-head">
              <div class="mkw-diag-subtabs">
                <button type="button" class="mkw-diag-subtab ${subTab === 'auto' ? 'is-active' : ''}" data-subtab="auto">🤖 自动诊断 <span class="mkw-subtab-arrow">${subTab === 'auto' ? ((typeof MKW_AutoDiagUi !== 'undefined' && MKW_AutoDiagUi.isCfgOpen?.()) ? '▴' : '▾') : ''}</span></button>
                <button type="button" class="mkw-diag-subtab ${subTab === 'vars' ? 'is-active' : ''}" data-subtab="vars">🎲 变量修改</button>
              </div>
            </div>
            <div id="mkw_diag_body"></div>
            <div id="mkw_diag_modal" class="mkw-ve-modal" style="display:none;">
              <div class="mkw-ve-modal-card is-compact" id="mkw_diag_modal_card"></div>
            </div>
          </div>
        `;

        const syncAutoArrow = (isOpen) => {
          const arrowEl = container.querySelector('.mkw-diag-subtab[data-subtab="auto"] .mkw-subtab-arrow');
          if (arrowEl) arrowEl.textContent = subTab === 'auto' ? (isOpen ? '▴' : '▾') : '';
        };
        if (typeof MKW_AutoDiagUi !== 'undefined' && MKW_AutoDiagUi.setAutoBtnSync) {
          MKW_AutoDiagUi.setAutoBtnSync(syncAutoArrow);
        }

        container.querySelectorAll('.mkw-diag-subtab').forEach((btn) => {
          btn.addEventListener('click', () => {
            const targetTab = btn.dataset.subtab;
            if (targetTab === 'auto' && subTab === 'auto') {
              if (typeof MKW_AutoDiagUi !== 'undefined' && MKW_AutoDiagUi.toggleCfg) {
                MKW_AutoDiagUi.toggleCfg();
              }
              return;
            }
            subTab = targetTab;
            renderShell();
          });
        });

        const body = container.querySelector('#mkw_diag_body');
        if (subTab === 'vars') {
          if (typeof MKW_VarEditor !== 'undefined') {
            if (varEditorDirty) {
              varEditorDirty = false;
              MKW_VarEditor.loadFromBridge();
            }
            MKW_VarEditor.mount(body, notify);
          }
        } else {
          renderAutoDiagView(body, true);
        }
      }

      // 紧凑型插入位置选择器（默认折叠搜索框，仅选指定锚点时展开）
      function mountAnchorPicker(rootEl, entries, initialMode = 'top', initialAnchorId = '', excludeId = '') {
        let mode = initialMode;
        let anchorId = initialAnchorId;
        const available = entries.filter((e) => e.id !== excludeId);
        if (!anchorId && available.length > 0) anchorId = available[0].id;

        function renderPicker() {
          const searchVal = rootEl.querySelector('#mkw_anchor_q')?.value || '';
          const q = searchVal.trim().toLowerCase();
          const filtered = available.filter((e) => !q || e.name.toLowerCase().includes(q));
          const listBox = rootEl.querySelector('#mkw_anchor_list');
          if (listBox) {
            listBox.innerHTML = filtered.length === 0
              ? '<div class="mkw-muted-xs" style="padding:6px;">无匹配条目</div>'
              : filtered.slice(0, 40).map((e) => `
                  <button type="button" class="mkw-anchor-opt ${e.id === anchorId ? 'is-selected' : ''}" data-aid="${esc(e.id)}" style="display:flex;justify-content:space-between;width:100%;text-align:left;padding:5px 8px;border-radius:7px;border:1px solid var(--tr-bd,#dfe3ee);background:${e.id === anchorId ? 'var(--tr-accent,#285446)' : 'var(--tr-card,#fff)'};color:${e.id === anchorId ? 'var(--tr-accent-tx,#F5FAF8)' : 'var(--tr-tx,#1B2723)'};font-size:11.5px;cursor:pointer;">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(e.name)}</span>
                    <span style="opacity:0.75;flex-shrink:0;margin-left:6px;">#${entries.findIndex((x) => x.id === e.id) + 1}</span>
                  </button>
                `).join('');
            listBox.querySelectorAll('.mkw-anchor-opt').forEach((btn) => {
              btn.onclick = () => {
                anchorId = btn.dataset.aid;
                renderPicker();
              };
            });
          }
          const wrap = rootEl.querySelector('#mkw_anchor_wrap');
          if (wrap) wrap.style.display = (mode === 'after' || mode === 'before') ? 'flex' : 'none';
          rootEl.querySelectorAll('.mkw_pos_mode').forEach((b) => {
            b.className = `mkw-seg-btn mkw_pos_mode ${b.dataset.mode === mode ? 'is-active' : ''}`;
          });
        }

        rootEl.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <span class="mkw-muted-xs" style="font-weight:700;">插入位置</span>
              <div class="mkw-seg-group">
                <button type="button" class="mkw-seg-btn mkw_pos_mode" data-mode="top">#1 最顶部</button>
                <button type="button" class="mkw-seg-btn mkw_pos_mode" data-mode="bottom">最底部</button>
                <button type="button" class="mkw-seg-btn mkw_pos_mode" data-mode="after">条目之后</button>
                <button type="button" class="mkw-seg-btn mkw_pos_mode" data-mode="before">条目之前</button>
              </div>
            </div>
            <div id="mkw_anchor_wrap" style="display:none;flex-direction:column;gap:5px;padding:7px;border-radius:8px;background:var(--tr-soft,#eef0f6);border:1px solid var(--tr-bd,#dfe3ee);">
              <input type="text" id="mkw_anchor_q" class="mkw-input" placeholder="输入关键词筛选锚点条目..." style="font-size:11.5px;padding:4px 8px;" />
              <div id="mkw_anchor_list" style="display:flex;flex-direction:column;gap:4px;max-height:110px;overflow-y:auto;"></div>
            </div>
          </div>
        `;

        rootEl.querySelectorAll('.mkw_pos_mode').forEach((b) => {
          b.onclick = () => {
            mode = b.dataset.mode;
            renderPicker();
          };
        });
        let anchorSearchTimer = null;
        rootEl.querySelector('#mkw_anchor_q')?.addEventListener('input', () => {
          if (anchorSearchTimer) clearTimeout(anchorSearchTimer);
          anchorSearchTimer = setTimeout(() => { anchorSearchTimer = null; renderPicker(); }, 150);
        });
        diagBusCleanups.push(() => { if (anchorSearchTimer) { clearTimeout(anchorSearchTimer); anchorSearchTimer = null; } });
        renderPicker();

        return () => ({ mode, anchorId });
      }

      function openPresetModal(mode, entry, extra = {}) {
        const modal = (activeManualHost && activeManualHost.querySelector('#mkw_pm_host_modal')) || container.querySelector('#mkw_diag_modal');
        const card = (activeManualHost && activeManualHost.querySelector('#mkw_pm_host_modal_card')) || container.querySelector('#mkw_diag_modal_card');
        if (!modal || !card) return;
        const st = MKW_PresetManager.getDraftState();

        if (mode === 'delete') {
          card.innerHTML = `
            <div class="mkw-modal-head">
              <div style="font-weight:700;font-size:14px;">确认从草稿删除</div>
            </div>
            <div class="mkw-modal-body">
              <div class="mkw-muted-line">确定移除「${esc(entry.name)}」吗？（仅从草稿移除，点「应用并保存」前不会影响酒馆）</div>
            </div>
            <div class="mkw-modal-foot">
              <button type="button" class="mkw-btn" id="mkw_pm_cancel">取消</button>
              <button type="button" class="mkw-btn mkw-btn-danger" id="mkw_pm_ok">确认删除</button>
            </div>
          `;
          modal.style.display = 'flex';
          card.querySelector('#mkw_pm_cancel').onclick = () => { modal.style.display = 'none'; };
          card.querySelector('#mkw_pm_ok').onclick = () => {
            MKW_PresetManager.deleteDraftEntry(entry.id);
            modal.style.display = 'none';
            renderPresetManagerView(getManualPresetBody(), true);
            notify(`已从草稿移除「${entry.name}」`);
          };
          return;
        }

        if (mode === 'move') {
          card.innerHTML = `
            <div class="mkw-modal-head">
              <div style="font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">移动条目：${esc(entry.name)}</div>
            </div>
            <div class="mkw-modal-body">
              <div id="mkw_pm_anchor_slot"></div>
            </div>
            <div class="mkw-modal-foot">
              <button type="button" class="mkw-btn" id="mkw_pm_cancel">取消</button>
              <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_pm_ok">确认移动</button>
            </div>
          `;
          const getPos = mountAnchorPicker(card.querySelector('#mkw_pm_anchor_slot'), st.entries, 'after', extra.anchorId || '', entry.id);
          modal.style.display = 'flex';
          card.querySelector('#mkw_pm_cancel').onclick = () => { modal.style.display = 'none'; };
          card.querySelector('#mkw_pm_ok').onclick = () => {
            const pos = getPos();
            MKW_PresetManager.moveDraftEntryTo(entry.id, pos.mode, pos.anchorId);
            modal.style.display = 'none';
            renderPresetManagerView(getManualPresetBody(), true);
            notify(`已移动「${entry.name}」`);
          };
          return;
        }

        if (mode === 'basket') {
          const selectedIds = new Set(MKW_PresetManager.getBasket().map((b) => b.basketId));

          function renderBasketBody() {
            // 每次重绘直接读取最新缝合篮数组，确保清空/删除即时生效
            const curBasket = MKW_PresetManager.getBasket();
            const listHtml = curBasket.length === 0
              ? '<div class="mkw-muted-line" style="padding:18px 8px;text-align:center;">缝合篮为空，可在任意预设条目上点击「+」加入。</div>'
              : curBasket.map((b) => `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--tr-bd,#dfe3ee);border-radius:10px;background:var(--tr-card,#fff);">
                    <label style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer;">
                      <input type="checkbox" class="mkw_bk_chk" data-bid="${esc(b.basketId)}" ${selectedIds.has(b.basketId) ? 'checked' : ''} />
                      <div style="min-width:0;flex:1;">
                        <div style="font-size:12.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(b.name)}</div>
                        <div class="mkw-muted-xs">来源：${esc(b.sourcePreset)} · ${esc(b.role)} · ${b.chars}字</div>
                      </div>
                    </label>
                    <button type="button" class="mkw-ico-btn is-danger mkw_bk_del" data-bid="${esc(b.basketId)}" title="移出">${SVG.trash}</button>
                  </div>
                `).join('');

            card.innerHTML = `
              <div class="mkw-modal-head">
                <div style="font-weight:700;font-size:14px;">跨预设缝合篮（${curBasket.length} 条）</div>
                <button type="button" class="mkw-btn" id="mkw_bk_clear" style="padding:3px 10px;font-size:11.5px;" ${curBasket.length === 0 ? 'disabled' : ''}>清空</button>
              </div>
              <div class="mkw-modal-body">
                <div style="display:flex;flex-direction:column;gap:6px;">${listHtml}</div>
                ${st.isActive ? '<div id="mkw_bk_anchor_slot"></div>' : '<div class="mkw-muted-line" style="padding:8px;border-radius:8px;background:var(--tr-soft,#eef0f6);text-align:center;">当前正在浏览只读预设，切回「使用中」预设后即可导入</div>'}
              </div>
              <div class="mkw-modal-foot">
                <button type="button" class="mkw-btn" id="mkw_pm_cancel">关闭</button>
                ${st.isActive
                  ? `<button type="button" class="mkw-btn mkw-btn-primary" id="mkw_bk_import" ${curBasket.length === 0 || !st.loaded ? 'disabled' : ''}>导入选中到草稿</button>`
                  : `<button type="button" class="mkw-btn mkw-btn-primary" id="mkw_bk_back_active">回到使用中预设</button>`}
              </div>
            `;

            const activeName = MKW_PresetManager.listPresets().find((p) => p.isActive)?.name || '';
            const getPos = st.isActive
              ? mountAnchorPicker(card.querySelector('#mkw_bk_anchor_slot'), st.entries, extra.anchorId ? 'after' : 'top', extra.anchorId || '')
              : null;

            card.querySelector('#mkw_pm_cancel').onclick = () => { modal.style.display = 'none'; };
            card.querySelector('#mkw_bk_clear').onclick = () => {
              MKW_PresetManager.clearBasket();
              selectedIds.clear();
              renderBasketBody();
              renderPresetManagerView(getManualPresetBody(), true);
            };
            card.querySelectorAll('.mkw_bk_chk').forEach((chk) => {
              chk.onchange = () => {
                if (chk.checked) selectedIds.add(chk.dataset.bid);
                else selectedIds.delete(chk.dataset.bid);
              };
            });
            card.querySelectorAll('.mkw_bk_del').forEach((btn) => {
              btn.onclick = () => {
                const bid = btn.dataset.bid;
                MKW_PresetManager.removeFromBasket(bid);
                selectedIds.delete(bid);
                renderBasketBody();
                renderPresetManagerView(getManualPresetBody(), true);
              };
            });
            card.querySelector('#mkw_bk_import')?.addEventListener('click', () => {
              const pos = getPos();
              const res = MKW_PresetManager.importFromBasket(Array.from(selectedIds), pos.mode, pos.anchorId);
              if (!res.ok) return notify(res.reason || '导入失败');
              modal.style.display = 'none';
              renderPresetManagerView(getManualPresetBody(), true);
              notify(`已将 ${res.imported} 条缝合条目导入草稿`);
            });
            card.querySelector('#mkw_bk_back_active')?.addEventListener('click', () => {
              if (!activeName) return;
              selectedPreset = activeName;
              MKW_PresetManager.loadPresetDraft(activeName);
              modal.style.display = 'none';
              renderPresetManagerView(getManualPresetBody(), false);
              openPresetModal('basket', null);
            });
          }

          renderBasketBody();
          modal.style.display = 'flex';
          return;
        }

        if (mode === 'view') {
          card.innerHTML = `
            <div class="mkw-modal-head">
              <div style="font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">只读查看：${esc(entry.name)}</div>
              <button type="button" class="mkw-ico-btn" id="mkw_pm_copy_modal" title="复制正文">${SVG.copy}</button>
            </div>
            <div class="mkw-modal-body">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="mkw-role-pill">${esc(entry.role)}</span>
                <span class="mkw-muted-xs">${entry.enabled ? '原预设已启用' : '原预设未启用'} · ${entry.chars}字</span>
              </div>
              <textarea id="mkw_pm_content" class="mkw-input" rows="8" readonly style="width:100%;font-family:monospace;resize:vertical;">${esc(entry.content)}</textarea>
            </div>
            <div class="mkw-modal-foot">
              <button type="button" class="mkw-btn" id="mkw_pm_stitch_modal">加入缝合篮</button>
              <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_pm_cancel">关闭</button>
            </div>
          `;
          modal.style.display = 'flex';
          card.querySelector('#mkw_pm_cancel').onclick = () => { modal.style.display = 'none'; };
          card.querySelector('#mkw_pm_copy_modal')?.addEventListener('click', () => copyText(entry.content, '条目正文'));
          card.querySelector('#mkw_pm_stitch_modal')?.addEventListener('click', () => {
            const res = MKW_PresetManager.addToBasket(entry, selectedPreset);
            modal.style.display = 'none';
            renderPresetManagerView(getManualPresetBody(), true);
            notify(`已加入缝合篮（共 ${res.count} 条）`);
          });
          return;
        }

        const isAdd = mode === 'add';
        let curRole = isAdd ? 'system' : entry.role;
        let curEnabled = isAdd ? true : Boolean(entry.enabled);

        card.innerHTML = `
          <div class="mkw-modal-head">
            <div style="font-weight:700;font-size:14px;">${isAdd ? '新增预设条目' : '查看 / 编辑条目'}</div>
            <div style="display:flex;align-items:center;gap:6px;">
              ${!isAdd ? `<button type="button" class="mkw-ico-btn" id="mkw_pm_copy_modal" title="复制正文">${SVG.copy}</button>` : ''}
            </div>
          </div>
          <div class="mkw-modal-body">
            <label class="mkw-muted-xs">条目名称
              <input type="text" id="mkw_pm_name" class="mkw-input" style="width:100%;margin-top:4px;" value="${esc(isAdd ? '' : entry.name)}" placeholder="输入条目标题..." />
            </label>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div class="mkw-seg-group" id="mkw_pm_role_seg">
                ${['system', 'user', 'assistant'].map((r) => `<button type="button" class="mkw-seg-btn ${curRole === r ? 'is-active' : ''}" data-role="${r}">${r}</button>`).join('')}
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="mkw-muted-xs">启用</span>
                <button type="button" id="mkw_pm_enabled_sw" class="mkw-switch ${curEnabled ? 'is-on' : ''}" role="switch" aria-checked="${curEnabled}"><span class="mkw-switch-thumb"></span></button>
              </div>
            </div>
            ${isAdd ? '<div id="mkw_pm_add_anchor"></div>' : ''}
            <label class="mkw-muted-xs">条目正文
              <textarea id="mkw_pm_content" class="mkw-input" rows="5" style="width:100%;margin-top:4px;font-family:monospace;resize:vertical;">${esc(isAdd ? '' : entry.content)}</textarea>
            </label>
          </div>
          <div class="mkw-modal-foot">
            <button type="button" class="mkw-btn" id="mkw_pm_cancel">关闭</button>
            <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_pm_save">${isAdd ? '加入草稿' : '暂存修改'}</button>
          </div>
        `;

        const getAddPos = isAdd
          ? mountAnchorPicker(card.querySelector('#mkw_pm_add_anchor'), st.entries, extra.anchorId ? 'after' : 'top', extra.anchorId || '')
          : null;

        modal.style.display = 'flex';
        card.querySelectorAll('#mkw_pm_role_seg .mkw-seg-btn').forEach((b) => {
          b.onclick = () => {
            curRole = b.dataset.role;
            card.querySelectorAll('#mkw_pm_role_seg .mkw-seg-btn').forEach((x) => x.classList.toggle('is-active', x.dataset.role === curRole));
          };
        });
        const swBtn = card.querySelector('#mkw_pm_enabled_sw');
        if (swBtn) {
          swBtn.onclick = () => {
            curEnabled = !curEnabled;
            swBtn.classList.toggle('is-on', curEnabled);
            swBtn.setAttribute('aria-checked', String(curEnabled));
          };
        }

        card.querySelector('#mkw_pm_cancel').onclick = () => { modal.style.display = 'none'; };
        card.querySelector('#mkw_pm_copy_modal')?.addEventListener('click', () => {
          copyText(card.querySelector('#mkw_pm_content')?.value || '', '条目正文');
        });
        card.querySelector('#mkw_pm_save').onclick = () => {
          const name = card.querySelector('#mkw_pm_name').value.trim() || '未命名条目';
          const content = card.querySelector('#mkw_pm_content').value;

          if (isAdd) {
            const pos = getAddPos();
            MKW_PresetManager.addDraftEntryAt({ name, role: curRole, enabled: curEnabled, content }, pos.mode, pos.anchorId);
            notify(`已将「${name}」加入草稿`);
          } else {
            MKW_PresetManager.updateDraftEntry(entry.id, { name, role: curRole, enabled: curEnabled, content });
            notify(`已暂存「${name}」的修改`);
          }
          modal.style.display = 'none';
          renderPresetManagerView(getManualPresetBody(), true);
        };
      }

      async function renderAutoDiagView(body, scrollBottom = true) {
        if (typeof MKW_AutoDiagUi !== 'undefined') {
          await MKW_AutoDiagUi.render(body, { notify, esc, SVG, formatTs, copyText, scrollBottom });
        }
      }

      function renderPresetManagerView(body, preserveScroll = true) {
        if (!body || typeof MKW_PresetManager === 'undefined') return;
        const savedScroll = preserveScroll ? captureScroll() : { listTop: 0, outerTop: 0 };

        const presets = MKW_PresetManager.listPresets();
        const activePreset = presets.find((p) => p.isActive)?.name || presets[0]?.name || '';
        if (!selectedPreset || !presets.some((p) => p.name === selectedPreset)) {
          selectedPreset = activePreset;
        }

        let st = MKW_PresetManager.getDraftState();
        if (!st.loaded || st.presetName !== selectedPreset) {
          st = MKW_PresetManager.loadPresetDraft(selectedPreset);
          if (!st.loaded && selectedPreset !== activePreset) {
            MKW_PresetManager.loadPresetDraftAsync(selectedPreset).then((asyncSt) => {
              if (asyncSt.loaded && asyncSt.presetName === selectedPreset && container.isConnected !== false) {
                const curBody = getManualPresetBody();
                if (curBody && curBody.isConnected !== false) renderPresetManagerView(curBody, true);
              }
            });
          }
        }

        const snapCount = MKW_PresetManager.getSnapshotCount();
        const basketCount = MKW_PresetManager.getBasket().length;
        const q = presetFilter.trim().toLowerCase();
        const visibleEntries = (st.entries || []).filter((e) => !q || e.name.toLowerCase().includes(q) || e.content.toLowerCase().includes(q));
        const activeCount = presets.filter((p) => p.isActive).length;
        const unusedCount = Math.max(0, presets.length - activeCount);

        const optionsHtml = presets.map((p) => `<option value="${esc(p.name)}" ${p.name === selectedPreset ? 'selected' : ''}>${p.isActive ? '[使用中] ' : '[只读] '}${esc(p.name)}</option>`).join('');

        const entriesHtml = !st.loaded
          ? `<div class="mkw-diag-empty"><div class="mkw-muted-line">${esc(st.reason || '无法读取该预设条目')}</div></div>`
          : (visibleEntries.length === 0
              ? '<div class="mkw-muted-line" style="padding:12px;">暂无匹配的预设条目</div>'
              : visibleEntries.map((e) => {
                  const realIdx = st.entries.findIndex((x) => x.id === e.id);
                  const roleClass = e.role === 'user' ? 'is-user' : (e.role === 'assistant' ? 'is-assistant' : '');
                  return `
                  <div class="mkw-pm-card">
                    <div class="mkw-pm-row1">
                      <div class="mkw-pm-title-wrap">
                        <span class="mkw-pm-idx">#${realIdx + 1}</span>
                        <span class="mkw-pm-title">${esc(e.name)}</span>
                      </div>
                      <div class="mkw-pm-right">
                        <span class="mkw-muted-xs">${e.chars}字</span>
                        ${st.isActive
                          ? `<button type="button" class="mkw-switch mkw-pm-toggle ${e.enabled ? 'is-on' : ''}" data-eid="${esc(e.id)}" role="switch" aria-checked="${Boolean(e.enabled)}" title="${e.enabled ? '已启用' : '已停用'}"><span class="mkw-switch-thumb"></span></button>`
                          : `<span class="mkw-muted-xs">${e.enabled ? '已启用' : '未启用'}</span>`}
                      </div>
                    </div>
                    <div class="mkw-pm-row2">
                      <span class="mkw-role-pill ${roleClass}">${esc(e.role)}</span>
                      <div class="mkw-ico-group">
                        ${st.isActive ? `
                        <button type="button" class="mkw-ico-btn mkw-pm-up" data-eid="${esc(e.id)}" ${realIdx <= 0 ? 'disabled' : ''} title="上移">${SVG.up}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-down" data-eid="${esc(e.id)}" ${realIdx < 0 || realIdx >= st.entries.length - 1 ? 'disabled' : ''} title="下移">${SVG.down}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-move" data-eid="${esc(e.id)}" title="移动到指定位置">${SVG.move}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-copy" data-eid="${esc(e.id)}" title="一键复制">${SVG.copy}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-stitch" data-eid="${esc(e.id)}" title="加入缝合篮">${SVG.stitch}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-insert-here" data-eid="${esc(e.id)}" title="在此条后新增">${SVG.pin}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-edit" data-eid="${esc(e.id)}" title="查看/编辑">${SVG.edit}</button>
                        <button type="button" class="mkw-ico-btn is-danger mkw-pm-del" data-eid="${esc(e.id)}" title="删除">${SVG.trash}</button>
                        ` : `
                        <button type="button" class="mkw-ico-btn mkw-pm-copy" data-eid="${esc(e.id)}" title="一键复制">${SVG.copy}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-stitch" data-eid="${esc(e.id)}" title="加入缝合篮">${SVG.stitch}</button>
                        <button type="button" class="mkw-ico-btn mkw-pm-view" data-eid="${esc(e.id)}" title="只读查看">${SVG.eye}</button>
                        `}
                      </div>
                    </div>
                  </div>
                `;
                }).join(''));

        const dirtyBarHtml = st.dirtyCount > 0 ? `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:var(--tr-accent-soft,#E3EFEA);border:1px solid var(--tr-accent,#285446);font-size:12px;">
            <span style="font-weight:700;color:var(--tr-accent,#285446);">草稿有 ${st.dirtyCount} 处待应用改动</span>
            <div style="display:flex;gap:6px;">
              <button type="button" id="mkw_pm_discard" class="mkw-btn">放弃</button>
              <button type="button" id="mkw_pm_apply" class="mkw-btn mkw-btn-primary">应用并保存</button>
            </div>
          </div>
        ` : '';

        body.innerHTML = `
          <div class="mkw-ve-wrap">
            <div class="mkw-pm-header-bar">
              <span>共 <strong>${presets.length}</strong> 个预设（使用中 ${activeCount} · 只读 ${unusedCount}）</span>
              <span class="mkw-muted-xs">仅管正文 · 绝不触碰脚本/正则</span>
            </div>
            <div class="mkw-muted-xs" style="padding:6px 10px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(217,119,6,0.35);color:var(--tr-warn,#d97706);">
              ⚠️ 提示：修改预设前建议先在酒馆原生预设面板手动导出备份，以防意外覆盖。
            </div>
            <div class="mkw-ve-toolbar">
              <select id="mkw_pm_select" class="mkw-select" style="flex:1;min-width:150px;">${optionsHtml}</select>
              <button type="button" id="mkw_pm_basket" class="mkw-btn">缝合篮(${basketCount})</button>
            </div>
            <div class="mkw-ve-toolbar">
              <input type="text" id="mkw_pm_search" class="mkw-input" placeholder="搜索当前预设条目名或正文..." value="${esc(presetFilter)}" />
              ${st.isActive ? `
              <button type="button" id="mkw_pm_add" class="mkw-btn mkw-btn-primary" ${st.loaded ? '' : 'disabled'}>+ 新增</button>
              <button type="button" id="mkw_pm_rollback" class="mkw-btn" title="回滚上一次已应用到酒馆的预设改动" ${snapCount === 0 ? 'disabled' : ''}>回滚已应用(${snapCount})</button>
              ${snapCount > 0 ? '<button type="button" id="mkw_pm_clear_snap" class="mkw-btn" title="清空还原快照">清空</button>' : ''}
              ` : `
              <button type="button" id="mkw_pm_back_active" class="mkw-btn mkw-btn-primary">回到使用中预设</button>
              `}
            </div>
            ${!st.isActive ? '<div class="mkw-muted-xs" style="padding:5px 9px;border-radius:8px;background:var(--tr-soft,#eef0f6);border:1px solid var(--tr-bd,#dfe3ee);">只读浏览模式：可查看、复制与加入缝合篮，切回「使用中」预设即可导入与保存</div>' : ''}
            ${dirtyBarHtml}
            <div class="mkw-ve-body" id="mkw_pm_list">${entriesHtml}</div>
          </div>
        `;

        if (preserveScroll) restoreScroll(savedScroll);

        body.querySelector('#mkw_pm_select')?.addEventListener('change', (e) => {
          const curSt = MKW_PresetManager.getDraftState();
          if (curSt.dirtyCount > 0) notify('已放弃未应用的草稿改动');
          selectedPreset = e.target.value;
          MKW_PresetManager.loadPresetDraft(selectedPreset);
          renderPresetManagerView(body, false);
        });
        let pmSearchTimer = null;
        body.querySelector('#mkw_pm_search')?.addEventListener('input', (e) => {
          const val = e.target.value;
          if (pmSearchTimer) clearTimeout(pmSearchTimer);
          pmSearchTimer = setTimeout(() => {
            pmSearchTimer = null;
            presetFilter = val;
            renderPresetManagerView(body, false);
          }, 150);
        });
        diagBusCleanups.push(() => { if (pmSearchTimer) { clearTimeout(pmSearchTimer); pmSearchTimer = null; } });
        body.querySelector('#mkw_pm_basket')?.addEventListener('click', () => openPresetModal('basket', null));
        body.querySelector('#mkw_pm_add')?.addEventListener('click', () => openPresetModal('add', null));
        body.querySelector('#mkw_pm_discard')?.addEventListener('click', () => {
          MKW_PresetManager.discardDraft();
          renderPresetManagerView(body, true);
          notify('已放弃草稿改动');
        });
        body.querySelector('#mkw_pm_apply')?.addEventListener('click', () => {
          const res = MKW_PresetManager.applyDraft();
          if (!res.ok) return notify(res.reason || '应用失败');
          renderPresetManagerView(body, true);
          notify(`已应用 ${res.appliedCount} 处改动并保存预设「${res.presetName}」`);
        });
        body.querySelector('#mkw_pm_rollback')?.addEventListener('click', async () => {
          const res = await MKW_PresetManager.rollbackLast();
          notify(res.ok ? `已还原预设「${res.presetName}」` : (res.reason || '暂无快照'));
          renderPresetManagerView(body, true);
        });
        body.querySelector('#mkw_pm_clear_snap')?.addEventListener('click', () => {
          MKW_PresetManager.clearSnapshots();
          renderPresetManagerView(body, true);
          notify('已清空全部还原快照');
        });
        body.querySelector('#mkw_pm_back_active')?.addEventListener('click', () => {
          if (!activePreset) return;
          selectedPreset = activePreset;
          MKW_PresetManager.loadPresetDraft(activePreset);
          renderPresetManagerView(body, false);
        });
        body.querySelectorAll('.mkw-pm-view').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) openPresetModal('view', entry);
          });
        });

        body.querySelectorAll('.mkw-pm-toggle').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            MKW_PresetManager.toggleDraftEntry(e.currentTarget.dataset.eid);
            renderPresetManagerView(body, true);
          });
        });
        body.querySelectorAll('.mkw-pm-up').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            MKW_PresetManager.moveDraftEntry(e.currentTarget.dataset.eid, -1);
            renderPresetManagerView(body, true);
          });
        });
        body.querySelectorAll('.mkw-pm-down').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            MKW_PresetManager.moveDraftEntry(e.currentTarget.dataset.eid, 1);
            renderPresetManagerView(body, true);
          });
        });
        body.querySelectorAll('.mkw-pm-move').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) openPresetModal('move', entry);
          });
        });
        body.querySelectorAll('.mkw-pm-copy').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) copyText(entry.content, `「${entry.name}」`);
          });
        });
        body.querySelectorAll('.mkw-pm-stitch').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (!entry) return;
            const res = MKW_PresetManager.addToBasket(entry, selectedPreset);
            renderPresetManagerView(body, true);
            notify(`已加入缝合篮（共 ${res.count} 条）`);
          });
        });
        body.querySelectorAll('.mkw-pm-insert-here').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) openPresetModal('add', null, { anchorId: entry.id });
          });
        });
        body.querySelectorAll('.mkw-pm-edit').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) openPresetModal('edit', entry);
          });
        });
        body.querySelectorAll('.mkw-pm-del').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            const entry = st.entries.find((x) => x.id === e.currentTarget.dataset.eid);
            if (entry) openPresetModal('delete', entry);
          });
        });
      }

      MKW_DiagAssistant.renderManualPresetInto = (hostEl) => {
        if (!hostEl) return;
        bindTavernPresetEvents();
        activeManualHost = hostEl;
        hostEl.innerHTML = `
          <div id="mkw_pm_host_body"></div>
          <div id="mkw_pm_host_modal" class="mkw-ve-modal" style="display:none;">
            <div class="mkw-ve-modal-card is-compact" id="mkw_pm_host_modal_card"></div>
          </div>
        `;
        activeManualBody = hostEl.querySelector('#mkw_pm_host_body');
        renderPresetManagerView(activeManualBody, false);
      };

      MKW_DiagAssistant.dispose = () => {
        isMountDisposed = true;
        unbindTavernPresetEvents();
        while (diagBusCleanups.length > 0) {
          const fn = diagBusCleanups.pop();
          try { fn(); } catch {}
        }
        activeManualHost = null;
        activeManualBody = null;
        MKW_DiagAssistant.renderManualPresetInto = null;
        if (typeof MKW_AutoDiagUi !== 'undefined' && typeof MKW_AutoDiagUi.dispose === 'function') {
          try { MKW_AutoDiagUi.dispose(); } catch {}
        }
        if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.setOnUpdate === 'function') {
          try { MKW_AutoDiag.setOnUpdate(null); } catch {}
        }
      };

      renderShell();
    },
    unmount() {
      if (typeof MKW_DiagAssistant.dispose === 'function') {
        try { MKW_DiagAssistant.dispose(); } catch {}
      }
    }
  });
}
