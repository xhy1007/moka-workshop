// ===== src/modules/workbench/workbenchVersionUi.js =====
// 策划页版本/关于浮层与更新进度交互（重构批次7自 workbenchModalEvents.js 拆出）

function bindVersionPopover(modal) {
  const aboutPop = modal.querySelector('#tr_about_pop');
  const verPop = modal.querySelector('#tr_ver_pop');
  const verBtn = modal.querySelector('#tr_ver_btn');
  const verUpdTag = modal.querySelector('#tr_ver_upd_tag');
  const verPopBadge = modal.querySelector('#tr_ver_pop_badge');
  const verPopBody = modal.querySelector('#tr_ver_pop_body');
  let verActiveTab = 'update';
  let verProgPct = 0;
  let verProgMsg = '';
  let verDoneNeedsReload = false;
  let verConfirmArmed = false;
  let verConfirmTimer = null;

  function renderVerPopoverBody() {
    if (!verPopBody) return;
    const info = typeof MKW_Updater !== 'undefined' ? MKW_Updater.getLatestCheck() : null;
    const hasNew = Boolean(info && info.ok && info.hasUpdate);
    const updating = typeof MKW_Updater !== 'undefined' ? MKW_Updater.isUpdating() : false;

    if (verBtn && verUpdTag) {
      verBtn.classList.toggle('has-update', hasNew);
      verUpdTag.style.display = hasNew ? 'inline' : 'none';
    }
    if (verPopBadge) {
      verPopBadge.classList.toggle('has-new', hasNew);
      verPopBadge.textContent = hasNew
        ? `v${EXT_VERSION} → v${info.remoteVersion}`
        : `v${EXT_VERSION} 已最新`;
    }
    modal.querySelectorAll('.tr-ver-subtab').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-vtab') === verActiveTab);
    });

    if (verActiveTab === 'update') {
      const logLines = hasNew && Array.isArray(info.changelog) && info.changelog.length
        ? info.changelog.map((x) => `· ${esc(String(x))}`).join('<br/>')
        : (hasNew
          ? '· 检测到新版本，点击「确认更新」后经 SHA-256 与语法校验通过才替换，失败自动回退旧版。'
          : (info && !info.ok && info.error
            ? `上次检测未连上更新源（${esc(info.error)}），请稍后点击下方「检查更新」重试。`
            : '启动时仅静默比对版本号，绝不私自覆盖本地脚本，必须手动确认才会更新。'));
      const progHtml = (updating || verDoneNeedsReload) ? `
        <div class="tr-ver-prog">
          <div class="tr-ver-prog-bar"><div class="tr-ver-prog-fill" style="width:${verProgPct}%;"></div></div>
          <div style="font-size:11px;color:var(--tr-muted);">${esc(verProgMsg)}</div>
        </div>` : '';
      const btnsHtml = verDoneNeedsReload
        ? `<div class="tr-ver-btn-grid">
             <button id="tr_ver_reload_btn" class="tr-btn xs pri" type="button">立即刷新生效</button>
           </div>`
        : (hasNew
          ? `<div class="tr-ver-btn-grid">
               <button id="tr_ver_do_upd_btn" class="tr-btn xs pri" type="button" ${updating ? 'disabled' : ''}>${updating ? '校验中...' : (verConfirmArmed ? '再点一次开始更新' : '确认更新')}</button>
             </div>`
          : `<div class="tr-ver-btn-grid">
               <button id="tr_ver_chk_btn" class="tr-btn xs sec" type="button">检查更新</button>
             </div>`);

      verPopBody.innerHTML = `
        <div class="tr-ver-log">
          <div style="font-weight:700;">${hasNew ? `发现新版本 v${esc(info.remoteVersion)}` : `当前 v${EXT_VERSION} 已是最新`}</div>
          <div class="tr-ver-log-sub">${logLines}</div>
        </div>
        ${progHtml}
        ${btnsHtml}
      `;

      verPopBody.querySelector('#tr_ver_do_upd_btn')?.addEventListener('click', async () => {
        if (typeof MKW_Updater === 'undefined' || MKW_Updater.isUpdating()) return;
        // 采用弹窗内二次点击确认，避免酒馆隐藏 iframe / 手机 WebView 静默拦截 window.confirm
        if (!verConfirmArmed) {
          verConfirmArmed = true;
          if (verConfirmTimer) clearTimeout(verConfirmTimer);
          verConfirmTimer = setTimeout(() => {
            verConfirmArmed = false;
            verConfirmTimer = null;
            renderVerPopoverBody();
          }, 6000);
          renderVerPopoverBody();
          showToast(`再点一次即开始更新至 v${info.remoteVersion}（校验失败自动保留旧版）`);
          return;
        }
        verConfirmArmed = false;
        if (verConfirmTimer) { clearTimeout(verConfirmTimer); verConfirmTimer = null; }
        verDoneNeedsReload = false;
        verProgPct = 15;
        verProgMsg = '准备下载新版到暂存区...';
        renderVerPopoverBody();
        const res = await MKW_Updater.performAtomicUpdate(info, (pct, msg) => {
          verProgPct = pct;
          verProgMsg = msg;
          renderVerPopoverBody();
        });
        if (res.ok) {
          verDoneNeedsReload = true;
          verProgPct = 100;
          verProgMsg = `已校验替换至 v${res.version}，刷新页面即可生效`;
          renderVerPopoverBody();
          showToast(`已原子更新至 v${res.version}，请刷新页面生效`);
        } else {
          verProgPct = 0;
          verProgMsg = '';
          renderVerPopoverBody();
          showToast(res.error || '更新失败，旧版保持原样', true);
        }
      });

      verPopBody.querySelector('#tr_ver_reload_btn')?.addEventListener('click', () => {
        try { getTopWin().location.reload(); } catch { location.reload(); }
      });

      verPopBody.querySelector('#tr_ver_chk_btn')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        if (btn) { btn.disabled = true; btn.textContent = '检测中...'; }
        if (typeof MKW_Updater !== 'undefined') {
          const r = await MKW_Updater.checkForUpdate({ force: true, timeoutMs: 5500 });
          if (r.ok) {
            showToast(r.hasUpdate ? `发现新版本 v${r.remoteVersion}，请点击「确认更新」` : `当前 v${EXT_VERSION} 已是最新版本`);
          } else {
            showToast('暂时无法连上更新源，请检查网络后稍后重试', true);
          }
        }
        renderVerPopoverBody();
      });
    } else {
      const entries = typeof getEntryPrefs === 'function' ? getEntryPrefs() : { wand: true, orb: false };
      verPopBody.innerHTML = `
        <div class="tr-entry-list">
          <div class="tr-entry-row" data-ekey="wand" role="button" tabindex="0">
            <div>
              <div class="tr-entry-name">酒馆魔法棒菜单</div>
              <div class="tr-entry-desc">默认入口，挂载于扩展菜单内</div>
            </div>
            <div class="tr-entry-sw ${entries.wand ? 'on' : ''}"></div>
          </div>
          <div class="tr-entry-row" data-ekey="orb" role="button" tabindex="0">
            <div>
              <div class="tr-entry-name">松烟竖耳悬浮签</div>
              <div class="tr-entry-desc">单点呼出，拖动可换侧或调高度</div>
            </div>
            <div class="tr-entry-sw ${entries.orb ? 'on' : ''}"></div>
          </div>
          <div id="tr_entry_guard" class="tr-entry-guard">至少保留 1 个入口，防止关闭后无法呼出幕后工坊。</div>
        </div>
      `;
      verPopBody.querySelectorAll('.tr-entry-row').forEach((row) => {
        row.addEventListener('click', () => {
          const key = row.getAttribute('data-ekey');
          const cur = typeof getEntryPrefs === 'function' ? getEntryPrefs() : { wand: true, orb: false };
          const res = typeof setEntryPref === 'function' ? setEntryPref(key, !cur[key]) : { ok: false, reason: '入口控制未就绪' };
          if (!res.ok) {
            const g = verPopBody.querySelector('#tr_entry_guard');
            if (g) {
              g.textContent = res.reason || '至少保留 1 个入口';
              g.classList.add('show');
              setTimeout(() => g.classList.remove('show'), 2200);
            }
            return;
          }
          renderVerPopoverBody();
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            row.click();
          }
        });
      });
    }
  }

  window.__MKW_SYNC_VER_UI__ = renderVerPopoverBody;
  registerWorkbenchCleanup(() => { try { if (window.__MKW_SYNC_VER_UI__ === renderVerPopoverBody) delete window.__MKW_SYNC_VER_UI__; } catch {} });

  verBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    aboutPop?.classList.remove('open');
    const willOpen = !verPop?.classList.contains('open');
    verPop?.classList.toggle('open', willOpen);
    if (willOpen) renderVerPopoverBody();
  });
  verBtn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      verBtn.click();
    }
  });
  verPop?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  modal.querySelector('#tr_ver_pop_close')?.addEventListener('click', () => {
    verPop?.classList.remove('open');
  });
  modal.querySelectorAll('.tr-ver-subtab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      verActiveTab = tabBtn.getAttribute('data-vtab') || 'update';
      renderVerPopoverBody();
    });
  });

  modal.querySelector('#tr_about_btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    verPop?.classList.remove('open');
    aboutPop.classList.toggle('open');
  });
  aboutPop?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  modal.querySelector('#tr_about_close')?.addEventListener('click', () => {
    aboutPop.classList.remove('open');
  });
  modal.addEventListener('click', (e) => {
    if (aboutPop.classList.contains('open') && !e.target.closest('#tr_about_pop, #tr_about_btn')) {
      aboutPop.classList.remove('open');
    }
    if (verPop && verPop.classList.contains('open') && !e.target.closest('#tr_ver_pop, #tr_ver_btn')) {
      verPop.classList.remove('open');
    }
  });
  renderVerPopoverBody();
}
