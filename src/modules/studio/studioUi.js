// ===== src/modules/studio/studioUi.js =====
// 三部门共享实时工作室条 / 交接面板 / 工作记录（v2.3.6）
const MKW_StudioUi = (function () {
  const DEPT_META = {
    preset: { label: '统筹', pane: 'preset' },
    chat: { label: '策划', pane: 'chat' },
    diag: { label: '质检', pane: 'diag' },
  };
  const STATUS_META = {
    pending: '待接收', seen: '已读', acknowledged: '已确认理解', in_progress: '接手中',
    done: '已完成', blocked: '受阻', need_info: '需补充', declined: '已婉拒',
  };
  let mountedModal = null;
  const unsubs = [];

  function deptLabel(d) { return (DEPT_META[d] && DEPT_META[d].label) || String(d || '工坊'); }
  function getActiveDept(modal) {
    const tab = modal?.querySelector?.('.tr-tab.active')?.getAttribute('data-tab') || 'preset';
    return ['preset', 'chat', 'diag'].includes(tab) ? tab : 'preset';
  }
  function fmtTime(ts) {
    try {
      const d = new Date(Number(ts) || Date.now());
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      return hh + ':' + mm;
    } catch { return ''; }
  }
  function ensureShell(modal) {
    if (!modal) return null;
    let bar = modal.querySelector('#mkw_studio_bar');
    if (!bar) {
      bar = modal.ownerDocument.createElement('div');
      bar.id = 'mkw_studio_bar';
      const tabs = modal.querySelector('.tr-tabs');
      if (tabs && tabs.parentNode) tabs.parentNode.insertBefore(bar, tabs.nextSibling);
      else modal.insertBefore(bar, modal.firstChild);
    }
    let panel = modal.querySelector('#mkw_studio_panel');
    if (!panel) {
      panel = modal.ownerDocument.createElement('div');
      panel.id = 'mkw_studio_panel';
      panel.className = 'mkw-studio-panel';
      panel.style.display = 'none';
      panel.innerHTML = '<div id="mkw_studio_panel_inner"></div>';
      modal.appendChild(panel);
    }
    return { bar, panel };
  }
  function renderBar(modal) {
    const bar = modal.querySelector('#mkw_studio_bar');
    if (!bar) return;
    const dept = getActiveDept(modal);
    const unread = (typeof MKW_StudioWorkspace !== 'undefined') ? MKW_StudioWorkspace.getUnreadCount(dept) : 0;
    let proj = null;
    try {
      if (typeof MKW_StudioWorkspace !== 'undefined') {
        const ps = MKW_StudioWorkspace.listProjects();
        proj = ps[0] || null;
      }
    } catch {}
    const statusMeta = proj ? (STATUS_META[proj.status] || proj.status) : '';
    bar.innerHTML = `
      <div class="mkw-studio-strip" style="display:flex;align-items:center;gap:6px;padding:4px 10px;border-top:1px solid var(--tr-bd);background:var(--tr-card);font-size:11px;flex-wrap:wrap;">
        <strong style="font-size:11.5px;">🏢 工作室</strong>
        <span class="tr-muted" style="font-size:10.5px;">当前：${esc(deptLabel(dept))}</span>
        ${proj ? '<span class="tr-pill" style="font-size:10px;">' + esc(proj.title.slice(0, 28)) + (statusMeta ? ' · ' + esc(statusMeta) : '') + '</span>' : '<span class="tr-muted" style="font-size:10.5px;">暂无进行中的项目</span>'}
        <span id="mkw_studio_unread_badge" class="tr-pill ${unread > 0 ? 'warn' : ''}" style="font-size:10px;cursor:pointer;">交接 ${unread}</span>
        <button type="button" class="tr-btn xs sec" id="mkw_studio_open_btn" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;">查看交接/记录</button>
        <button type="button" class="tr-btn xs sec" id="mkw_studio_sync_btn" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;">同步方案</button>
      </div>`;
    bar.querySelector('#mkw_studio_open_btn')?.addEventListener('click', () => openPanel(modal));
    bar.querySelector('#mkw_studio_unread_badge')?.addEventListener('click', () => openPanel(modal));
    bar.querySelector('#mkw_studio_sync_btn')?.addEventListener('click', () => openPanel(modal, true));
  }
  function renderPanel(modal, focusCreate = false) {
    const panel = modal.querySelector('#mkw_studio_panel');
    const inner = modal.querySelector('#mkw_studio_panel_inner');
    if (!panel || !inner) return;
    if (typeof MKW_StudioWorkspace === 'undefined') {
      inner.innerHTML = '<div style="padding:16px;">工作室数据层未加载</div>';
      return;
    }
    const dept = getActiveDept(modal);
    const inbox = MKW_StudioWorkspace.getInbox(dept);
    const incoming = MKW_StudioWorkspace.listBriefs({ dept, direction: 'in' }).slice(0, 20);
    const outgoing = MKW_StudioWorkspace.listBriefs({ dept, direction: 'out' }).slice(0, 20);
    const logs = MKW_StudioWorkspace.listLogs({ dept, limit: 30 });
    const projects = MKW_StudioWorkspace.listProjects();
    const proj = projects[0] || null;
    const targetDefault = dept === 'preset' ? 'chat' : (dept === 'chat' ? 'preset' : 'preset');
    const briefCard = (b) => {
      const c = b.context || {};
      const isIncoming = b.toDept === dept;
      const ack = b.ack;
      return `
        <div class="mkw-studio-brief" data-bid="${esc(b.id)}" style="padding:8px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);display:flex;flex-direction:column;gap:4px;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <strong style="font-size:11.5px;">${esc(b.title || '未命名交接')}</strong>
            <span class="tr-pill" style="font-size:10px;">${esc(deptLabel(b.fromDept))} → ${esc(deptLabel(b.toDept))}</span>
            <span class="tr-pill ${b.status === 'done' ? 'ok' : (b.status === 'need_info' || b.status === 'blocked' ? 'warn' : '')}" style="font-size:10px;">${esc(STATUS_META[b.status] || b.status)}</span>
            <span class="tr-muted" style="font-size:10px;margin-left:auto;">${esc(fmtTime(b.updatedAt || b.createdAt))}</span>
          </div>
          ${b.goal ? '<div style="font-size:10.5px;color:var(--tr-sub);">目标：' + esc(b.goal) + '</div>' : ''}
          ${c.planText ? '<details style="font-size:10.5px;"><summary style="cursor:pointer;color:var(--tr-accent);">展开方案/背景</summary><pre style="white-space:pre-wrap;word-break:break-word;margin:4px 0 0;padding:5px;border-radius:5px;background:var(--tr-bg);max-height:180px;overflow:auto;">' + esc(c.planText) + '</pre></details>' : ''}
          ${ack ? '<div style="font-size:10.5px;color:var(--tr-ok,#20573E);">已确认：' + esc(ack.understandingText || (ack.understood ? '已理解' : '需要补充')) + (ack.questions?.length ? ' · 问题：' + esc(ack.questions.join('；')) : '') + '</div>' : ''}
          ${isIncoming && ['pending', 'seen', 'need_info'].includes(b.status) ? `
            <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px;">
              <button type="button" class="tr-btn xs ok mkw-studio-ack" data-bid="${esc(b.id)}" data-status="acknowledged" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;">确认理解</button>
              <button type="button" class="tr-btn xs sec mkw-studio-ack" data-bid="${esc(b.id)}" data-status="need_info" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;">有问题</button>
              <button type="button" class="tr-btn xs sec mkw-studio-ack" data-bid="${esc(b.id)}" data-status="in_progress" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;">接手中</button>
            </div>` : ''}
          ${isIncoming && b.status === 'in_progress' ? '<button type="button" class="tr-btn xs ok mkw-studio-ack" data-bid="' + esc(b.id) + '" data-status="done" style="height:22px;min-height:22px;padding:0 7px;font-size:10.5px;align-self:flex-start;">标记已完成</button>' : ''}
        </div>`;
    };
    inner.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--tr-bd);flex-wrap:wrap;">
        <strong style="font-size:13px;">🏢 工作室 · ${esc(deptLabel(dept))}</strong>
        <span class="tr-muted" style="font-size:10.5px;">未读交接 ${inbox.unreadBriefIds.length} 条 · 项目 ${projects.length} 个</span>
        <button type="button" class="tr-btn xs sec" id="mkw_studio_close_btn" style="margin-left:auto;height:24px;min-height:24px;padding:0 8px;font-size:11px;">关闭</button>
      </div>
      <div style="padding:8px 10px;display:flex;flex-direction:column;gap:10px;overflow-y:auto;flex:1 1 auto;">
        <details id="mkw_studio_sync_box" ${focusCreate ? 'open' : ''} style="border:1px solid var(--tr-bd);border-radius:8px;padding:6px 8px;background:var(--tr-bg);">
          <summary style="cursor:pointer;font-size:11.5px;font-weight:700;">✉️ 同步方案/工作记录给同事</summary>
          <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px;">
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <select id="mkw_studio_sync_to" class="tr-select" style="height:26px;min-height:26px;font-size:11px;padding:0 6px;width:110px;">
                <option value="preset" ${targetDefault === 'preset' ? 'selected' : ''}>统筹</option>
                <option value="chat" ${targetDefault === 'chat' ? 'selected' : ''}>策划</option>
                <option value="diag" ${targetDefault === 'diag' ? 'selected' : ''}>质检</option>
              </select>
              <input id="mkw_studio_sync_title" class="tr-input" type="text" placeholder="交接标题（可选）" style="flex:1;min-width:120px;height:26px;min-height:26px;padding:0 6px;font-size:11px;" />
            </div>
            <textarea id="mkw_studio_sync_text" class="tr-textarea" placeholder="写下要同步的方案、目标、约束、资产位置与待办（也支持在聊天里说“跟统筹同步一下刚刚的方案”）" style="min-height:64px;font-size:11px;padding:6px;"></textarea>
            <div style="display:flex;gap:5px;align-items:center;">
              <button type="button" class="tr-btn xs ok" id="mkw_studio_sync_send" style="height:24px;min-height:24px;padding:0 9px;font-size:11px;">生成交接并发送</button>
              <span class="tr-muted" style="font-size:10px;">对方下次打开/发送会自动收到交接简报</span>
            </div>
          </div>
        </details>
        <div>
          <div style="font-size:11.5px;font-weight:700;margin-bottom:4px;">📥 收到的交接（${incoming.length}）</div>
          <div style="display:flex;flex-direction:column;gap:5px;">${incoming.length ? incoming.map(briefCard).join('') : '<div class="tr-muted" style="font-size:11px;">暂无收到的交接</div>'}</div>
        </div>
        <div>
          <div style="font-size:11.5px;font-weight:700;margin-bottom:4px;">📤 我发出的交接（${outgoing.length}）</div>
          <div style="display:flex;flex-direction:column;gap:5px;">${outgoing.length ? outgoing.map(briefCard).join('') : '<div class="tr-muted" style="font-size:11px;">暂无发出的交接</div>'}</div>
        </div>
        <div>
          <div style="font-size:11.5px;font-weight:700;margin-bottom:4px;">🗂️ 项目与工作记录</div>
          ${proj ? '<div class="tr-muted" style="font-size:10.5px;margin-bottom:4px;">当前项目：' + esc(proj.title) + ' · ' + esc(STATUS_META[proj.status] || proj.status) + (proj.goal ? ' · ' + esc(proj.goal) : '') + '</div>' : ''}
          <div style="display:flex;flex-direction:column;gap:4px;max-height:180px;overflow-y:auto;">
            ${logs.length ? logs.map((l) => '<div style="font-size:10.5px;padding:4px 6px;border:1px solid var(--tr-bd);border-radius:6px;background:var(--tr-card);"><strong>' + esc(l.kind || 'note') + '</strong> · ' + esc(l.summary || '') + '<span class="tr-muted" style="float:right;font-size:10px;">' + esc(fmtTime(l.ts)) + '</span>' + (l.detail ? '<div class="tr-muted" style="font-size:10px;margin-top:2px;">' + esc(l.detail.slice(0, 160)) + '</div>' : '') + '</div>').join('') : '<div class="tr-muted" style="font-size:11px;">暂无工作记录</div>'}
          </div>
        </div>
      </div>`;
    inner.querySelector('#mkw_studio_close_btn')?.addEventListener('click', () => { panel.style.display = 'none'; });
    inner.querySelector('#mkw_studio_sync_send')?.addEventListener('click', () => {
      const toDept = inner.querySelector('#mkw_studio_sync_to')?.value || targetDefault;
      const title = String(inner.querySelector('#mkw_studio_sync_title')?.value || '').trim();
      const text = String(inner.querySelector('#mkw_studio_sync_text')?.value || '').trim();
      if (!text && !title) { if (typeof showToast === 'function') showToast('请填写要同步的方案或标题', true); return; }
      const brief = MKW_StudioWorkspace.createBrief({
        fromDept: dept, toDept,
        title: title || (text ? text.slice(0, 32) : '手动同步方案'),
        goal: text.slice(0, 300),
        userIntent: text,
        planText: text,
        background: text,
        summary: text,
      });
      if (brief) {
        if (typeof showToast === 'function') showToast('已同步给' + deptLabel(toDept) + '：《' + brief.title + '》', 'success');
        renderBar(modal);
        renderPanel(modal, false);
      }
    });
    inner.querySelectorAll('.mkw-studio-ack').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bid = btn.getAttribute('data-bid');
        const status = btn.getAttribute('data-status');
        if (!bid) return;
        MKW_StudioWorkspace.ackBrief(bid, {
          dept,
          status,
          understood: status !== 'need_info',
          understandingText: status === 'need_info' ? '需要补充信息' : (status === 'acknowledged' ? '已确认理解目标/对象/约束，开始处理' : ''),
        });
        if (typeof showToast === 'function') showToast('已更新交接状态：' + (STATUS_META[status] || status), 'success');
        renderBar(modal);
        renderPanel(modal, false);
      });
    });
  }
  function openPanel(modal, focusCreate = false) {
    const panel = modal.querySelector('#mkw_studio_panel');
    if (!panel) return;
    panel.style.display = 'flex';
    const dept = getActiveDept(modal);
    try {
      const inbox = MKW_StudioWorkspace.getInbox(dept);
      for (const bid of inbox.unreadBriefIds.slice()) {
        try { MKW_StudioWorkspace.markBriefSeen(bid, dept); } catch {}
      }
    } catch {}
    renderPanel(modal, focusCreate);
    renderBar(modal);
  }
  function mount(modal) {
    if (!modal) return;
    mountedModal = modal;
    ensureShell(modal);
    renderBar(modal);
    renderPanel(modal, false);
    modal.querySelectorAll('.tr-tab').forEach((tab) => {
      tab.addEventListener('click', () => setTimeout(() => { renderBar(modal); renderPanel(modal, false); }, 30));
    });
    const refresh = () => { try { renderBar(modal); const panel = modal.querySelector('#mkw_studio_panel'); if (panel && panel.style.display !== 'none') renderPanel(modal, false); } catch {} };
    if (typeof MKW_EventBus !== 'undefined') {
      ['studio:project-updated', 'studio:brief-created', 'studio:brief-updated', 'studio:brief-ack', 'studio:log-added', 'studio:unread-changed'].forEach((ev) => {
        unsubs.push(MKW_EventBus.on(ev, refresh));
      });
    }
  }
  function init() {
    if (typeof MKW_StudioWorkspace !== 'undefined') {
      try { MKW_StudioWorkspace.init(); } catch {}
    }
    return true;
  }
  function dispose() {
    while (unsubs.length) { try { unsubs.pop()(); } catch {} }
    mountedModal = null;
  }
  return { init, mount, dispose, renderBar, openPanel };
})();
