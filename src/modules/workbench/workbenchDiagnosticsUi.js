// ===== src/modules/workbench/workbenchDiagnosticsUi.js =====
// 策划页 API 诊断日志与版本角标同步（重构批次5自 workbench/ui.js 拆出）

function renderApiDiagLogs(modal) {
  const sumEl = modal.querySelector('#tr_api_log_summary');
  const listEl = modal.querySelector('#tr_api_log_list');
  if (!listEl) return;
  const logs = getApiDiagLogs();
  const errCnt = logs.filter((x) => !x.ok).length;
  if (sumEl) {
    sumEl.textContent = errCnt > 0
      ? `📋 请求诊断日志（共 ${logs.length} 条 · ${errCnt} 条异常）`
      : `📋 请求诊断日志（最近 ${logs.length} 条）`;
  }
  const perfArr = Array.isArray(getTopWin()?.__mkwOpenPerfLogs) ? getTopWin().__mkwOpenPerfLogs : [];
  const perfHtml = perfArr.length > 0
    ? `<div style="padding:5px 8px;margin-bottom:6px;border-radius:8px;border:1px dashed var(--tr-bd);background:var(--tr-card);font-size:11px;color:var(--tr-sub);">⏱️ 最近开窗耗时：${perfArr.slice(0, 3).map((p) => `[${p.time} ${p.tab}${p.warm ? '·热' : '·冷'}] 挂载${p.mountMs}ms / 显示${p.showMs}ms / 逻辑${p.syncMs}ms / 首帧${p.paintMs >= 0 ? p.paintMs + 'ms' : '-'}`).join(' ｜ ')}</div>`
    : '';
  if (logs.length === 0) {
    listEl.innerHTML = perfHtml + '<div class="tr-muted" style="font-size:12px;">暂无请求记录。发起套皮、对话或连通性测试后会自动记录状态、finish_reason 与报错详情。</div>';
    return;
  }
  listEl.innerHTML = perfHtml + logs.map((lg) => {
    const dot = lg.ok ? '🟢' : '🔴';
    const secStr = `${(Number(lg.durationMs || 0) / 1000).toFixed(1)}s`;
    const meta = `${esc(lg.status || '-')} · ${secStr} · finish=${esc(lg.finishReason || '-')} · 正文${lg.replyLen || 0}字${lg.reasoningLen ? ` · 思考${lg.reasoningLen}字` : ''}`;
    const diagHtml = lg.diagnosis
      ? `<div style="margin-top:3px;color:${lg.ok ? 'var(--tr-sub)' : '#ef4444'};font-weight:600;font-size:11.5px;">💡 ${esc(lg.diagnosis)}</div>`
      : '';
    const rawHtml = lg.rawSnippet
      ? `<details style="margin-top:4px;"><summary style="cursor:pointer;font-size:11px;color:var(--tr-muted);">查看原始返回片段</summary><pre style="margin:4px 0 0;padding:6px;border-radius:6px;background:var(--tr-card);border:1px solid var(--tr-bd);font-size:10.5px;white-space:pre-wrap;word-break:break-all;max-height:130px;overflow-y:auto;">${esc(lg.rawSnippet)}</pre></details>`
      : '';
    return `
      <details class="tr-api-log-item">
        <summary style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px;list-style:none;user-select:none;">
          <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;">${dot} [${esc(lg.time)}] ${esc(lg.source || '请求')} · ${esc(lg.model || '-')}</span>
          <span class="tr-muted" style="font-size:10.5px;flex-shrink:0;">${esc(lg.status || '-')} · ${secStr} ▾</span>
        </summary>
        <div style="margin-top:5px;padding-top:5px;border-top:1px dashed var(--tr-bd);">
          <div class="tr-muted" style="font-size:11px;">${meta} · 约${Math.round((lg.approxChars || 0) / 2)} tok</div>
          ${diagHtml}
          ${rawHtml}
        </div>
      </details>`;
  }).join('');
}

function syncVersionBadgeUI() {
  try {
    if (typeof window.__MKW_SYNC_VER_UI__ === 'function') window.__MKW_SYNC_VER_UI__();
  } catch {}
}
