// ===== src/modules/workbench/workbenchChatUi.js =====
// 策划页聊天消息渲染与事件绑定（重构批次3自 workbench/ui.js 拆出）

const _wbCleanTextCache = new WeakMap();

function getCachedStrippedAiText(msg) {
  if (!msg || typeof msg !== 'object') {
    return typeof stripAiThinkingAndWrappers === 'function' ? stripAiThinkingAndWrappers(msg) : String(msg || '').trim();
  }
  const raw = String(msg.content || '');
  const cached = _wbCleanTextCache.get(msg);
  if (cached && cached.raw === raw) return cached.clean;
  const clean = typeof stripAiThinkingAndWrappers === 'function' ? stripAiThinkingAndWrappers(raw) : raw.trim();
  _wbCleanTextCache.set(msg, { raw, clean });
  return clean;
}

function computeWbAliveImgSet(wbVisFlags) {
  const aliveImgSet = new Set();
  const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
  let retainedImgCount = pendingAttachments.filter((a) => a && a.kind === 'image' && a.dataUrl).length;
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    if (!wbVisFlags[i]) continue;
    const m = chatHistory[i];
    if (!m || m.isError || m.archivedInSummary || m.isMemNotice || m.role === 'notice') continue;
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    for (let j = atts.length - 1; j >= 0; j--) {
      const a = atts[j];
      if (!a || a.kind !== 'image' || !a.dataUrl || a.muted) continue;
      if (a.forceWake || retainedImgCount < imgWindowCap) {
        aliveImgSet.add(`${i}:${j}`);
        retainedImgCount++;
      }
    }
  }
  return aliveImgSet;
}

const WB_HANDOFF_DEPT_LABELS = {
  preset: '统筹',
  chat: '策划',
  diag: '质检',
  atlas: '选角',
  taopi: '选角',
  album: '图库',
  settings: '运维',
};
const WB_HANDOFF_DUTY = {
  preset: '（预设/正则/文件）',
  chat: '（改卡/世界书）',
  diag: '（状态栏/变量）',
  atlas: '（同人图鉴）',
  taopi: '（同人图鉴）',
  album: '（相册）',
  settings: '（运维）',
};

function parseWbHandoffDirective(rawText) {
  const src = String(rawText ?? '');
  try {
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
      const res = MKW_Personas.parseHandoffDirective(src);
      if (res && typeof res === 'object') {
        const cleanText = typeof res.cleanText === 'string'
          ? res.cleanText
          : (typeof res.text === 'string' ? res.text : src);
        const handoff = res.handoff && typeof res.handoff === 'object'
          ? res.handoff
          : (res.toDept ? res : null);
        return { cleanText, handoff };
      }
    }
  } catch {}
  return { cleanText: src, handoff: null };
}

function buildWbToolTraceHtml(m) {
  if (!m || m.role === 'user') return '';
  const trace = Array.isArray(m.toolTrace) ? m.toolTrace : [];
  const traceHtml = trace.length > 0
    ? `
      <details style="margin-top:6px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;">
        <summary style="cursor:pointer;font-weight:600;color:var(--tr-accent,#285446);">🔧 共发 ${Number(m.apiRequestCount) || (trace.length + 1)} 次请求 · 调用 ${trace.length} 次只读工具（点击展开明细）</summary>
        <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
          ${trace.map((t) => `<div>• 第${esc(String(t?.round ?? ''))}轮 ${t?.ok ? '✅' : '⚠️'} <strong>${esc(String(t?.label || t?.name || ''))}</strong>：${esc(String(t?.summary || ''))}</div>`).join('')}
        </div>
      </details>
    `
    : '';
  const noteHtml = m.toolFallbackNote
    ? `<div style="margin-top:5px;font-size:10.5px;color:#b45309;">ℹ️ ${esc(String(m.toolFallbackNote))}</div>`
    : '';
  return traceHtml + noteHtml;
}

function buildWbHandoffBtnHtml(handoff, speaker) {
  if (!handoff || !handoff.toDept) return '';
  const toDept = String(handoff.toDept).trim().toLowerCase();
  if (!toDept) return '';
  const deptName = String(handoff.toDeptLabel || handoff.deptLabel || WB_HANDOFF_DEPT_LABELS[toDept] || toDept);
  const summary = String(handoff.summary || '').trim();
  const shortSum = summary.length > 18 ? `${summary.slice(0, 18)}…` : summary;
  const duty = String(WB_HANDOFF_DUTY[toDept] || '');
  const btnText = String(handoff.buttonLabel || (shortSum ? `➡️ 转交${deptName}${duty}：${shortSum}` : `➡️ 转交${deptName}${duty}`));
  const fromPersonaName = String(speaker?.name || '').trim();
  return `<div class="mkw-handoff-row"><button type="button" class="tr-btn xs sec mkw-handoff-btn" data-to-dept="${esc(toDept)}" data-summary="${esc(summary)}" data-from-persona="${esc(fromPersonaName)}" title="${esc(summary || `转交至${deptName}部`)}">${esc(btnText)}</button></div>`;
}

function renderChatHandoffBanner(modal) {
  const el = modal?.querySelector?.('#tr_chat_handoff_banner');
  if (!el) return;
  let pending = null;
  try {
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
      pending = MKW_Personas.getPendingHandoff('chat');
    }
  } catch {}
  if (!pending) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const fromKey = String(pending.fromDept || '').trim().toLowerCase();
  const fromDeptName = WB_HANDOFF_DEPT_LABELS[fromKey] || fromKey || '其他';
  const who = pending.fromPersonaName ? `·${pending.fromPersonaName}` : '';
  const sum = String(pending.summary || '').trim();
  el.style.display = 'flex';
  el.innerHTML = `<span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;">📨 <strong>${esc(fromDeptName)}部${esc(who)}转交：</strong>${esc(sum || '已暂存交接摘要，发送消息时自动附带')}</span><button type="button" id="tr_chat_handoff_dismiss" class="tr-btn xs sec" style="flex-shrink:0;height:22px;min-height:22px;padding:0 7px;font-size:11px;">× 撤回</button>`;
  el.querySelector('#tr_chat_handoff_dismiss')?.addEventListener('click', () => {
    try {
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.clearPendingHandoff === 'function') {
        MKW_Personas.clearPendingHandoff('chat');
      }
    } catch {}
    renderChatHandoffBanner(modal);
    try {
      const tw = typeof getTopWin === 'function' ? getTopWin() : window;
      (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'chat' } }));
    } catch {}
  });
}

const _wbMsgHtmlCache = new WeakMap();
function _computeWbMsgRenderSig(m, idx, busy, aliveImgSet) {
  if (!m || typeof m !== 'object') return '';
  const c = String(m.content || '');
  const attSig = Array.isArray(m.attachments) && m.attachments.length > 0
    ? m.attachments.map((a, ai) => `${a?.muted ? 1 : 0}${a?.forceWake ? 1 : 0}${aliveImgSet?.has(`${idx}:${ai}`) ? 1 : 0}`).join('')
    : '';
  const toolSig = Array.isArray(m.toolTrace) && m.toolTrace.length > 0
    ? `${m.toolTrace.length}:${_mkwFastStrHash(JSON.stringify(m.toolTrace))}`
    : '';
  return `${idx}|${m.role || ''}|${m.ts || m.timestamp || ''}|${c.length}:${_mkwFastStrHash(c)}|${busy ? 1 : 0}|${editingUserMsgIdx === idx ? 1 : 0}|${m.isError ? 1 : 0}|${m.isStreaming ? 1 : 0}|${m.appliedSnapshot ? 1 : 0}|${m.parsedOps ? 1 : 0}|${m.speaker?.id || ''}|${m.speaker?.badge || ''}|${attSig}|${toolSig}|${Number(m.apiRequestCount) || 0}|${_mkwFastStrHash(String(m.toolFallbackNote || ''))}`;
}

function buildWbChatMsgHtml(m, idx, { busy, aliveImgSet }) {
  if (!m) return '';
  if (m.isMemNotice || m.role === 'notice') {
    return `<div class="tr-mem-notice">🗜️ ${esc(m.content || '记忆已压缩')}</div>`;
  }
  const canCacheWbMsg = !m.isStreaming && editingUserMsgIdx !== idx;
  const sig = canCacheWbMsg ? _computeWbMsgRenderSig(m, idx, busy, aliveImgSet) : '';
  if (canCacheWbMsg && sig) {
    const hit = _wbMsgHtmlCache.get(m);
    if (hit && hit.sig === sig) return hit.html;
  }
  const html = _buildWbChatMsgHtmlUncached(m, idx, { busy, aliveImgSet });
  if (canCacheWbMsg && sig) {
    _wbMsgHtmlCache.set(m, { sig, html });
  }
  return html;
}

function _buildWbChatMsgHtmlUncached(m, idx, { busy, aliveImgSet }) {
  const isUser = m.role === 'user';
  const isErr = Boolean(m.isError);
  const isEditing = isUser && editingUserMsgIdx === idx;
  const ops = [
    ...(Array.isArray(m.parsedOps?.operations) ? m.parsedOps.operations : []),
    ...(Array.isArray(m.parsedOps?.cardOperations) ? m.parsedOps.cardOperations : []),
    ...(Array.isArray(m.parsedOps?.globalOperations) ? m.parsedOps.globalOperations : []),
    ...(Array.isArray(m.parsedOps?.regexOperations) ? m.parsedOps.regexOperations : []),
    ...(Array.isArray(m.parsedOps?.scriptOperations) ? m.parsedOps.scriptOperations : []),
    ...(Array.isArray(m.parsedOps?.presetOperations) ? m.parsedOps.presetOperations : []),
  ];
  const exportFiles = Array.isArray(m.parsedOps?.exportFiles) ? validateExportFiles(m.parsedOps.exportFiles) : [];

  const wbHandoffParsed = (!isUser && !isErr) ? parseWbHandoffDirective(m.content) : { cleanText: String(m.content || ''), handoff: null };
  const wbHandoffBtnHtml = (!isUser && !isErr && !m.isStreaming) ? buildWbHandoffBtnHtml(wbHandoffParsed.handoff, m.speaker) : '';

  let bodyHtml = '';
  if (isEditing) {
    bodyHtml = `
        <div class="tr-msg-edit-box">
          <textarea class="tr-msg-edit-ta" data-msg-idx="${idx}">${esc(m.content)}</textarea>
          <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;">
            <button type="button" class="tr-btn xs sec tr-msg-edit-cancel" data-msg-idx="${idx}" style="padding:2px 7px;font-size:10.5px;">取消</button>
            <button type="button" class="tr-btn xs sec tr-msg-edit-save" data-msg-idx="${idx}" style="padding:2px 7px;font-size:10.5px;">保存</button>
            <button type="button" class="tr-btn xs tr-msg-edit-save-retry" data-msg-idx="${idx}" ${busy ? 'disabled' : ''} style="padding:2px 7px;font-size:10.5px;">保存并重试</button>
          </div>
        </div>`;
  } else if (!isUser && !isErr && (ops.length > 0 || exportFiles.length > 0)) {
    bodyHtml = formatAssistantReplyHtml(wbHandoffParsed.cleanText, ops);
  } else {
    const attBadges = Array.isArray(m.attachments) && m.attachments.length > 0
      ? `<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:5px;">${m.attachments.map((a, aIdx) => {
          const sn = String(a.name || '附件');
          const shortN = sn.length > 16 ? `${sn.slice(0, 14)}…` : sn;
          if (a.kind === 'image' && isSafeImgSrc(a.dataUrl)) {
            const imgMuted = Boolean(a.muted);
            const imgAutoFolded = !imgMuted && !(aliveImgSet && aliveImgSet.has(`${idx}:${aIdx}`));
            const imgInactive = imgMuted || imgAutoFolded;
            const statusText = imgMuted ? ' (已休眠)' : (imgAutoFolded ? ' (已折叠)' : (a.forceWake ? ' (已唤醒)' : ''));
            const btnTitle = imgMuted
              ? '重新唤醒此历史图片给 AI 看图'
              : (imgAutoFolded ? '已超出最近 4 图滑动窗口自动折叠，点击一键唤醒给 AI 看图' : '休眠此历史图片（后续不再自动带上）');
            return `<span title="${esc(sn)}" style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 2px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;${imgInactive ? 'opacity:0.55;text-decoration:line-through;' : ''}"><img src="${esc(a.dataUrl)}" alt="${esc(sn)}" style="width:28px;height:28px;object-fit:cover;border-radius:5px;display:block;" /><span>图片${statusText}</span><button type="button" class="tr-att-toggle-mute" data-msg-idx="${idx}" data-att-idx="${aIdx}" data-img-inactive="${imgInactive ? '1' : '0'}" title="${btnTitle}" style="border:none;background:transparent;color:${imgInactive ? 'var(--tr-accent,#285446)' : 'var(--tr-muted)'};cursor:pointer;padding:0 2px;font-size:11px;font-weight:700;text-decoration:none;">${imgInactive ? '↻' : '×'}</button></span>`;
          }
          const isMuted = Boolean(a.muted);
          const tLabel = a.tokens ? (a.tokens >= 1000 ? `${(a.tokens / 1000).toFixed(1)}k` : `${a.tokens}`) : (a.kbStr || '');
          return `<span title="${esc(sn)} (${esc(tLabel)})" style="display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;${isMuted ? 'opacity:0.55;text-decoration:line-through;' : ''}">📄 ${esc(shortN)}${isMuted ? ' (已休眠)' : (tLabel ? ` (${esc(tLabel)})` : '')}${a.text ? `<button type="button" class="tr-att-toggle-mute" data-msg-idx="${idx}" data-att-idx="${aIdx}" title="${isMuted ? '唤醒附件（下轮继续自动带上）' : '休眠附件（后续对话不再发送全文）'}" style="border:none;background:transparent;color:${isMuted ? 'var(--tr-accent,#285446)' : 'var(--tr-muted)'};cursor:pointer;padding:0 2px;font-size:11px;font-weight:700;text-decoration:none;">${isMuted ? '↻' : '×'}</button>` : ''}</span>`;
        }).join('')}</div>`
      : '';
    const shownText = (!isUser && !isErr)
      ? parseWbHandoffDirective(getCachedStrippedAiText(m)).cleanText.trim()
      : String(m.content || '').trim();
    const handoffChipHtml = (isUser && m.handoffCard && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderHandoffReceiptHtml === 'function')
      ? MKW_Personas.renderHandoffReceiptHtml(m.handoffCard, esc)
      : '';
    const wbBodyInner = shownText
      ? ((!isUser && !isErr && !m.isStreaming && typeof renderWorkReplyMarkdown === 'function')
        ? renderWorkReplyMarkdown(shownText, esc)
        : esc(shownText))
      : '';
    bodyHtml = `${handoffChipHtml}${attBadges}${shownText ? `<div class="tr-msg-body">${wbBodyInner}</div>` : ''}`;
  }

  const compactTs = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatCompactMsgTime === 'function'
    ? MKW_Personas.formatCompactMsgTime(m.ts || m.timestamp)
    : '';
  const wbRk = !isUser ? (m.routeKind || 'work') : '';
  const wbRkHtml = (!isUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteKindBadgeHtml === 'function')
    ? MKW_Personas.renderRouteKindBadgeHtml(wbRk)
    : '';
  const tsBadgeHtml = (compactTs || wbRkHtml)
    ? `<span style="display:inline-flex;align-items:center;gap:4px;">${compactTs ? `<span class="mkw-msg-ts" style="font-size:9.5px;opacity:0.55;letter-spacing:0.1px;font-variant-numeric:tabular-nums;user-select:none;">${esc(compactTs)}</span>` : ''}${wbRkHtml}</span>`
    : '<span></span>';
  let innerWorkOpsHtml = '';
  let extOpsHtml = '';
  if (isUser) {
    if (!isEditing) {
      extOpsHtml = `
          <div class="tr-msg-ext-ops">
            ${tsBadgeHtml}
            <div class="tr-msg-ext-btns">
              <button type="button" class="tr-msg-mini-btn tr-msg-edit-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>编辑</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-retry-user-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
              <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
            </div>
          </div>`;
    }
  } else if (isErr) {
    extOpsHtml = `
        <div class="tr-msg-ext-ops">
          ${tsBadgeHtml}
          <div class="tr-msg-ext-btns">
            <button type="button" class="tr-msg-mini-btn tr-msg-retry-err-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
          </div>
        </div>`;
  } else {
    let patchBtns = '';
    if (ops.length > 0) {
      if (m.appliedSnapshot) {
        patchBtns = `
            <span class="tr-pill ok">已应用</span>
            <button type="button" class="tr-btn xs warn tr-msg-revert-btn" data-msg-idx="${idx}">↩️ 撤回</button>`;
      } else {
        patchBtns = `
            <button type="button" class="tr-btn xs sec tr-msg-detail-btn" data-msg-idx="${idx}">详情</button>
            <button type="button" class="tr-btn xs ok tr-msg-apply-btn" data-msg-idx="${idx}">✅ 校验并应用 (${ops.length}条)</button>`;
      }
    }
    const exportBtns = exportFiles.map((ef, eIdx) => {
      const hasErr = ef._errors && ef._errors.length > 0;
      const fullName = ef.fileName || ef.name || `脚本_${eIdx + 1}.json`;
      const ft = String(ef.fileType || 'tavern_helper_script').toLowerCase();
      const shortLbl = ft === 'regex_json'
        ? `下载正则${exportFiles.length > 1 ? eIdx + 1 : ''}`
        : (ft === 'tavern_helper_script' ? `下载脚本${exportFiles.length > 1 ? eIdx + 1 : ''}` : `下载文件${exportFiles.length > 1 ? eIdx + 1 : ''}`);
      return hasErr
        ? `<span class="tr-pill" style="color:var(--tr-err);" title="${esc(ef._errors.join('; '))}">⚠️ 导出拦截：${esc(ef._errors[0])}</span>`
        : `<button type="button" class="tr-btn xs ok tr-msg-export-btn" data-msg-idx="${idx}" data-exp-idx="${eIdx}" title="下载：${esc(fullName)}">📥 ${shortLbl}</button>`;
    }).join('');
    if (exportBtns || patchBtns) {
      innerWorkOpsHtml = `<div class="tr-msg-ops">${exportBtns}${patchBtns}</div>`;
    }
    extOpsHtml = `
        <div class="tr-msg-ext-ops">
          ${tsBadgeHtml}
          <div class="tr-msg-ext-btns">
            ${(!isErr && !m.isStreaming && typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.hasApplicableUndercurrentProposal === 'function' && MKW_Undercurrent.hasApplicableUndercurrentProposal(m)) ? `<button type="button" class="tr-msg-mini-btn tr-msg-uc-apply-btn" data-msg-idx="${idx}" title="将策划写好的暗流方案一键应用到暗流">🌊 应用到暗流</button>` : ''}
            <button type="button" class="tr-msg-mini-btn tr-msg-retry-ai-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>重试</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-copy-btn" data-msg-idx="${idx}">复制</button>
            <button type="button" class="tr-msg-mini-btn tr-msg-del-btn" data-msg-idx="${idx}" ${busy ? 'disabled' : ''}>删除</button>
          </div>
        </div>`;
  }

  const roleLabel = isErr ? '⚠️ 请求失败' : (m.speaker?.badge ? esc(m.speaker.badge) : (m.speaker?.name ? `${m.speaker.mode === 'tool' ? '🛠️ ' : '✨ '}${esc(m.speaker.name)}` : '🛠️ 策划助手'));
  const cls = isErr ? 'assistant error' : m.role;
  const isPureCasualWb = Boolean(!isUser && !isErr && !m.isStreaming && (m._isPureChat || m.routeKind === 'casual') && !innerWorkOpsHtml);
  const wbToolTraceHtml = buildWbToolTraceHtml(m);
  if (isPureCasualWb) {
    const wbCleanTxt = parseWbHandoffDirective(getCachedStrippedAiText(m)).cleanText.trim();
    const wbParts = wbCleanTxt
      ? (typeof splitCasualVisualBubbles === 'function' ? splitCasualVisualBubbles(wbCleanTxt, 3) : [wbCleanTxt])
      : [];
    if (wbCleanTxt && wbParts.length >= 1) {
      return `
          <div class="tr-msg-wrap assistant" style="gap:5px;">
            ${wbParts.map((seg, segIdx) => `
              <div class="tr-msg ${cls} mkw-casual-seg" ${segIdx === 0 ? `data-stream-idx="${idx}"` : ''}>
                ${segIdx === 0 ? `<div class="tr-msg-role"><span>${roleLabel}</span></div>` : ''}
                <div class="tr-msg-body">${esc(seg)}</div>
              </div>
            `).join('')}
            ${wbToolTraceHtml}
            ${wbHandoffBtnHtml}
            ${extOpsHtml}
          </div>`;
    }
  }
  return `
      <div class="tr-msg-wrap ${isUser ? 'user' : 'assistant'}">
        <div class="tr-msg ${cls}" data-stream-idx="${idx}">
          ${isUser ? '' : `<div class="tr-msg-role"><span>${roleLabel}</span></div>`}
          ${bodyHtml}
          ${wbToolTraceHtml}
          ${innerWorkOpsHtml}
        </div>
        ${wbHandoffBtnHtml}
        ${extOpsHtml}
      </div>`;
}

function bindWbChatMsgHandlers(rootEl, modal) {
  if (!rootEl) return;
  const box = modal.querySelector('#tr_chat_log') || rootEl;

  // 折叠沙盒预览按需挂载 iframe，消除渲染历史聊天时后台并发创建十几个脚本子窗口
  rootEl.querySelectorAll('details.tr-preview-fold').forEach((det) => {
    const mountPreviewFrame = () => {
      if (!det.open) return;
      const slot = det.querySelector('.tr-sandbox-slot');
      if (!slot || slot.querySelector('iframe')) return;
      const doc = det.ownerDocument || document;
      const ifr = doc.createElement('iframe');
      ifr.className = 'tr-sandbox-frame';
      ifr.setAttribute('sandbox', 'allow-scripts');
      ifr.srcdoc = slot.getAttribute('data-srcdoc') || '';
      slot.appendChild(ifr);
    };
    det.addEventListener('toggle', mountPreviewFrame);
    if (det.open) mountPreviewFrame();
  });

  // 跨部门转交按钮（仅写草稿，零小黑板落盘，并切到目标部门）
  rootEl.querySelectorAll('.mkw-handoff-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const toDept = String(btn.getAttribute('data-to-dept') || '').trim().toLowerCase();
      if (!toDept) return;
      const summary = String(btn.getAttribute('data-summary') || '').trim();
      const fromPersonaName = String(btn.getAttribute('data-from-persona') || '').trim()
        || (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
          ? String(MKW_Personas.getActivePersona('chat', activeChatCardKey || getChatSessionCardKey())?.name || '')
          : '');
      try {
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.setPendingHandoff === 'function') {
          MKW_Personas.setPendingHandoff({
            fromDept: 'chat',
            fromPersonaName,
            toDept,
            summary,
          });
        }
      } catch {}
      try {
        const tw = typeof getTopWin === 'function' ? getTopWin() : window;
        (tw || window).dispatchEvent(new CustomEvent('mkw:switch-tab', { detail: { tab: toDept } }));
      } catch {}
    });
  });

  // 下载 AI 生成的酒馆助手 .json 脚本 / 正则文件
  rootEl.querySelectorAll('.tr-msg-export-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mIdx = Number(btn.getAttribute('data-msg-idx'));
      const eIdx = Number(btn.getAttribute('data-exp-idx'));
      const ef = chatHistory[mIdx]?.parsedOps?.exportFiles?.[eIdx];
      if (!ef) return;
      try {
        const savedName = downloadExportArtifact(ef);
        showToast(`📥 已触发下载：${savedName}`);
      } catch (err) {
        showToast(`导出被拦截：${err?.message || err}`, true);
      }
    });
  });

  // 一键复制 AI 回复 / 错误内容
  rootEl.querySelectorAll('.tr-msg-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const item = chatHistory[idx];
      if (!item) return;
      const ok = await copyTextToClipboard(item.content || '');
      showToast(ok ? '📋 已复制到剪贴板' : '复制失败，请长按手动选择复制', !ok);
    });
  });

  // 编辑用户消息
  rootEl.querySelectorAll('.tr-msg-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingUserMsgIdx = Number(btn.getAttribute('data-msg-idx'));
      renderChatLog(modal);
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${editingUserMsgIdx}"]`);
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-cancel').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingUserMsgIdx = -1;
      renderChatLog(modal);
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-save').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${idx}"]`);
      const nextText = (ta?.value || '').trim();
      if (!nextText) return showToast('指令内容不能为空', true);
      if (chatHistory[idx]) chatHistory[idx].content = nextText;
      editingUserMsgIdx = -1;
      renderChatLog(modal);
      showToast('✅ 已保存修改，点下方「🔄 重试」可重新发送');
    });
  });
  rootEl.querySelectorAll('.tr-msg-edit-save-retry').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const ta = box.querySelector(`.tr-msg-edit-ta[data-msg-idx="${idx}"]`);
      const nextText = (ta?.value || '').trim();
      if (!nextText) return showToast('指令内容不能为空', true);
      if (chatHistory[idx]) chatHistory[idx].content = nextText;
      retryFromUserIndex(modal, idx);
    });
  });

  // 附件休眠 / 唤醒（图片支持 4 图滑动窗口折叠态一键 forceWake 唤醒）
  rootEl.querySelectorAll('.tr-att-toggle-mute').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mIdx = Number(btn.dataset.msgIdx);
      const aIdx = Number(btn.dataset.attIdx);
      const att = chatHistory[mIdx]?.attachments?.[aIdx];
      if (!att) return;
      if (att.kind === 'image') {
        const wasInactive = Boolean(att.muted) || btn.dataset.imgInactive === '1';
        if (wasInactive) {
          att.muted = false;
          att.forceWake = true;
        } else {
          att.muted = true;
          att.forceWake = false;
        }
        if (activeChatCardKey) saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
        showToast(att.muted
          ? `已休眠图片「${att.name || '图片'}」，后续对话不再带上（点 ↻ 可随时唤醒）`
          : `已唤醒图片「${att.name || '图片'}」，下轮对话将强制保活给 AI 看图`);
        updateWbBudgetBadge(modal);
        renderChatLog(modal);
        return;
      }
      att.muted = !att.muted;
      if (activeChatCardKey) saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
      showToast(att.muted
        ? `已休眠「${att.name}」，后续对话不再发送全文（点 ↻ 可随时唤醒）`
        : `已唤醒「${att.name}」，下轮对话将在 100万 Token 预算内自动带上`);
      updateWbBudgetBadge(modal);
      renderChatLog(modal);
    });
  });

  // 删除单条消息
  rootEl.querySelectorAll('.tr-msg-del-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentAbortCtrl) return showToast('请求进行中，请先停止后再删除', true);
      const idx = Number(btn.getAttribute('data-msg-idx'));
      if (idx < 0 || idx >= chatHistory.length) return;
      const removed = chatHistory[idx];
      chatHistory.splice(idx, 1);
      if (removed?.role === 'assistant') {
        try {
          if (typeof MKW_BackstageLedger !== 'undefined') {
            MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
          }
        } catch {}
      }
      if (editingUserMsgIdx === idx) editingUserMsgIdx = -1;
      else if (editingUserMsgIdx > idx) editingUserMsgIdx--;
      if (activeChatCardKey) {
        if (chatSaveTimer) { clearTimeout(chatSaveTimer); chatSaveTimer = null; }
        saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch(() => {});
      }
      renderChatLog(modal);
      showToast('🗑 已删除该条消息');
    });
  });

  // 用户消息直接重试
  rootEl.querySelectorAll('.tr-msg-retry-user-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      retryFromUserIndex(modal, idx);
    });
  });

  // 正常 AI 回复与失败消息重试（顺带删除本条及之后的回复，从上一条用户指令重新生成）
  rootEl.querySelectorAll('.tr-msg-retry-ai-btn, .tr-msg-retry-err-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const aiIdx = Number(btn.getAttribute('data-msg-idx'));
      let userIdx = -1;
      for (let i = aiIdx - 1; i >= 0; i--) {
        if (chatHistory[i]?.role === 'user') {
          userIdx = i;
          break;
        }
      }
      if (userIdx < 0) return showToast('未找到对应的上一条用户指令', true);
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.popRoomSnapshot('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      retryFromUserIndex(modal, userIdx);
    });
  });

  rootEl.querySelectorAll('.tr-msg-apply-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyMessageDirectly(modal, Number(btn.getAttribute('data-msg-idx')), btn);
    });
  });
  rootEl.querySelectorAll('.tr-msg-revert-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      revertMessageDirectly(modal, Number(btn.getAttribute('data-msg-idx')), btn);
    });
  });
  rootEl.querySelectorAll('.tr-msg-detail-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-msg-idx'));
      const item = chatHistory[idx];
      if (!item?.parsedOps) return;
      const targetBook = item.targetBook || getDefaultTargetBookName(cfg.ui.targetBookOverride);
      const std = getActiveStandard(cfg);
      const activePaneNow = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
      const isCardModMode = activePaneNow === 'chat' || (activePaneNow === '' && cfg?.workMode === 'card_mod');
      const rawWb = Array.isArray(item.parsedOps.operations) ? item.parsedOps.operations : [];
      try { if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.loadLibrary === 'function') await MKW_FileLibrary.loadLibrary(false); } catch {}
      const wbCardKey = typeof getPlannerRefCardKey === 'function' ? getPlannerRefCardKey() : (activeChatCardKey || getChatSessionCardKey());
      const preparedWb = rawWb.length > 0 && typeof MKW_FileSourceResolver !== 'undefined'
        ? MKW_FileSourceResolver.resolveOperations(rawWb, { cardKey: wbCardKey })
        : rawWb;
      const assetBundle = buildPlannerAssetApplyOps(item.parsedOps || {});
      const rawCard = assetBundle.cardOps;
      const rawGlobal = assetBundle.globalOps;
      const chatRules = { ...(std.rules || {}), warnNonHumanTags: false, enforceTraitMatch: false };
      const validatedWb = rawWb.length > 0 ? await validateOperations(preparedWb, targetBook, chatRules) : [];
      if (rawWb.length > 0 && typeof MKW_FileSourceResolver !== 'undefined') MKW_FileSourceResolver.applyResolveErrors(validatedWb);
      const validatedCard = rawCard.length > 0 ? validateCardOperations(rawCard) : [];
      const validatedGlobal = rawGlobal.length > 0 ? validateGlobalOperations(rawGlobal, {}) : [];
      const validatedPreset = validatePresetPlannerOps(assetBundle.presetAssetOps, assetBundle.presetEntryOps);
      const allVal = [...validatedWb, ...validatedCard, ...validatedGlobal, ...validatedPreset];
      pendingReview = {
        msgIdx: idx,
        summary: item.parsedOps.summary || `共 ${allVal.length} 条改动`,
        ops: allVal,
        targetBook,
        targetPresetName: String(item.parsedOps.targetPresetName || (typeof MKW_PresetManager !== 'undefined' && MKW_PresetManager.getActivePresetName ? MKW_PresetManager.getActivePresetName() : '') || '').trim(),
      };
      openReviewModal(modal);
    });
  });

  // 策划对话框讨论剧情一键应用到暗流
  rootEl.querySelectorAll('.tr-msg-uc-apply-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const msgIdx = Number(btn.getAttribute('data-msg-idx'));
      const item = Number.isInteger(msgIdx) ? chatHistory[msgIdx] : null;
      if (!item) return;
      if (typeof MKW_Undercurrent !== 'undefined' && typeof MKW_Undercurrent.openApplyFromPlannerModal === 'function') {
        MKW_Undercurrent.openApplyFromPlannerModal(modal, item);
      }
    });
  });
}

function findWbChatMsgWrapper(box, msgIdx) {
  if (!box) return null;
  const nodes = box.querySelectorAll('.tr-msg');
  let marker = null;
  for (const el of nodes) {
    if (el.getAttribute('data-stream-idx') === String(msgIdx)) { marker = el; break; }
  }
  if (!marker) return null;
  let el = marker;
  while (el) {
    if (el.classList && el.classList.contains('tr-msg-wrap')) return el;
    if (!el.parentNode || el.parentNode === box) break;
    el = el.parentNode;
  }
  return null;
}

function replaceWbChatMsgNode(box, modal, msgIdx, busy, aliveImgSet) {
  try {
    if (!box || !Number.isInteger(msgIdx) || !chatHistory[msgIdx]) return false;
    const wrapper = findWbChatMsgWrapper(box, msgIdx);
    if (!wrapper) return false;
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    tmpHost.innerHTML = buildWbChatMsgHtml(chatHistory[msgIdx], msgIdx, { busy, aliveImgSet });
    bindWbChatMsgHandlers(tmpHost, modal);
    const children = Array.from(tmpHost.children || []);
    if (children.length === 0) return false;
    wrapper.replaceWith(...children);
    return true;
  } catch {
    return false;
  }
}

function updateWbChatBusyDom(box, busy) {
  try {
    if (!box) return;
    const isBusy = Boolean(busy);
    const nodes = box.querySelectorAll(
      '.tr-msg-edit-btn, .tr-msg-retry-user-btn, .tr-msg-del-btn, .tr-msg-retry-err-btn, .tr-msg-retry-ai-btn, .tr-msg-edit-save-retry'
    );
    for (const el of nodes) {
      if (el.disabled !== isBusy) el.disabled = isBusy;
    }
  } catch {}
}

function refreshSingleChatMessageDom(modal, msgIdx) {
  try {
    if (!modal || !Number.isInteger(msgIdx) || !chatHistory[msgIdx]) return true;
    const box = modal.querySelector('#tr_chat_log');
    if (!box) return true;
    const wrapper = findWbChatMsgWrapper(box, msgIdx);
    // 当前可见切片未渲染该消息（更早/被隐藏/在加载上限外）时无需操作 DOM
    if (!wrapper) return true;
    const busy = Boolean(currentAbortCtrl);
    const curCardKey = activeChatCardKey || getChatSessionCardKey();
    const wbVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
      ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curCardKey)
      : chatHistory.map(() => true);
    const aliveImgSet = computeWbAliveImgSet(wbVisFlags);
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    tmpHost.innerHTML = buildWbChatMsgHtml(chatHistory[msgIdx], msgIdx, { busy, aliveImgSet });
    bindWbChatMsgHandlers(tmpHost, modal);
    const children = Array.from(tmpHost.children || []);
    if (children.length === 0) return false;
    wrapper.replaceWith(...children);
    const meta = modal._wbLastRenderMeta;
    if (meta && Array.isArray(meta.indices) && Array.isArray(meta.sigs)) {
      const pos = meta.indices.indexOf(msgIdx);
      if (pos >= 0) {
        const m = chatHistory[msgIdx];
        meta.sigs[pos] = `${_computeWbMsgRenderSig(m, msgIdx, false, aliveImgSet)}|${m?._streamReqId || ''}|${m?.archivedInSummary ? 1 : 0}`;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function renderChatLog(modal) {
  const box = modal.querySelector('#tr_chat_log');
  if (!box) return;
  const curCardKey = activeChatCardKey || getChatSessionCardKey();
  pruneWorkbenchMemoryHistory(chatHistory);
  const personaSlot = modal.querySelector('#tr_chat_persona_slot');
  if (personaSlot && typeof MKW_Personas !== 'undefined') {
    const nextSlotHtml = MKW_Personas.renderSwitcherSelectHtml('chat', curCardKey, 'tr_chat_persona_sel', 'max-width:106px;');
    if (personaSlot._lastHtml !== nextSlotHtml) {
      personaSlot._lastHtml = nextSlotHtml;
      personaSlot.innerHTML = nextSlotHtml;
      const pSel = personaSlot.querySelector('#tr_chat_persona_sel');
      if (pSel) {
        pSel.addEventListener('change', () => {
          const picked = MKW_Personas.setActivePersona('chat', pSel.value, curCardKey);
          if (picked) showToast(`已将本卡策划切换为 ✨ ${picked.name}（${picked.nickname || picked.roleTitle}）`);
          markModalDirty();
          renderChatLog(modal);
        });
      }
    }
  }
  const inpEl = modal.querySelector('#tr_user_input');
  if (inpEl && typeof MKW_Personas !== 'undefined') {
    const w = MKW_Personas.getWelcomeGreeting('chat', curCardKey);
    if (w?.placeholder) inpEl.placeholder = w.placeholder;
  }
  const wbRouteHost = modal.querySelector('#tr_wb_route_banner_host');
  if (wbRouteHost && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteNoticeBannerHtml === 'function') {
    const nextRbHtml = MKW_Personas.renderRouteNoticeBannerHtml(cfg, 'card_mod');
    if (wbRouteHost._lastHtml !== nextRbHtml) {
      wbRouteHost._lastHtml = nextRbHtml;
      wbRouteHost.innerHTML = nextRbHtml;
      wbRouteHost.querySelector('.mkw-route-banner-close')?.addEventListener('click', () => {
        MKW_Personas.dismissRouteBanner();
        wbRouteHost._lastHtml = '';
        wbRouteHost.innerHTML = '';
      });
    }
  }
  renderChatHandoffBanner(modal);
  const wbVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
    ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curCardKey)
    : chatHistory.map(() => true);
  if (chatHistory.length === 0 || !wbVisFlags.some(Boolean)) {
    box.innerHTML = getEmptyChatHintHtml(curCardKey);
    modal._wbRenderedHiddenCount = 0;
    modal._wbLastRenderMeta = null;
    const memStatEl = modal.querySelector('#tr_ctx_mem_stat');
    if (memStatEl) memStatEl.textContent = '';
    updateWbBudgetBadge(modal);
    return;
  }
  const busy = Boolean(currentAbortCtrl);
  if (modal._wbVisCardKey !== curCardKey) {
    modal._wbVisCardKey = curCardKey;
    modal._wbVisLimit = 30;
    modal._wbLastRenderMeta = null;
  }
  const visIndices = [];
  for (let i = 0; i < chatHistory.length; i++) {
    if (wbVisFlags[i]) visIndices.push(i);
  }
  const wbLimit = Number(modal._wbVisLimit) || 30;
  const wbHiddenCount = visIndices.length > 40 ? Math.max(0, visIndices.length - wbLimit) : 0;
  modal._wbRenderedHiddenCount = wbHiddenCount;
  const aliveImgSet = computeWbAliveImgSet(wbVisFlags);
  const visibleSliceIndices = visIndices.slice(wbHiddenCount);
  // 结构签名不包含 busy：发送中/结束只切换按钮禁用态，不因 busy 翻转重建全部消息
  const nextSigs = visibleSliceIndices.map((idx) => `${_computeWbMsgRenderSig(chatHistory[idx], idx, false, aliveImgSet)}|${chatHistory[idx]?._streamReqId || ''}|${chatHistory[idx]?.archivedInSummary ? 1 : 0}`);
  const prevMeta = modal._wbLastRenderMeta;
  const busyChanged = Boolean(prevMeta && prevMeta.busy !== busy);
  let isSameStructure = Boolean(
    prevMeta
    && prevMeta.cardKey === curCardKey
    && prevMeta.editingIdx === editingUserMsgIdx
    && prevMeta.hiddenCount === wbHiddenCount
    && visibleSliceIndices.length === prevMeta.indices.length
    && visibleSliceIndices.length > 0
    && box.querySelector('.tr-msg')
  );
  const changedPositions = [];
  if (isSameStructure) {
    for (let k = 0; k < visibleSliceIndices.length; k++) {
      if (visibleSliceIndices[k] !== prevMeta.indices[k]) {
        isSameStructure = false;
        break;
      }
      if (nextSigs[k] !== prevMeta.sigs[k]) changedPositions.push(k);
    }
  }
  let canIncrementalAppend = Boolean(
    !isSameStructure
    && prevMeta
    && prevMeta.cardKey === curCardKey
    && prevMeta.editingIdx === -1
    && editingUserMsgIdx === -1
    && prevMeta.hiddenCount === wbHiddenCount
    && prevMeta.indices.length > 0
    && visibleSliceIndices.length === prevMeta.indices.length + 1
    && box.querySelector('.tr-msg')
  );
  if (canIncrementalAppend) {
    for (let k = 0; k < prevMeta.indices.length; k++) {
      if (visibleSliceIndices[k] !== prevMeta.indices[k] || nextSigs[k] !== prevMeta.sigs[k]) {
        canIncrementalAppend = false;
        break;
      }
    }
  }
  let didIncrementalAppend = false;
  if (isSameStructure && changedPositions.length === 0) {
    didIncrementalAppend = true;
    if (busyChanged) updateWbChatBusyDom(box, busy);
  } else if (isSameStructure && changedPositions.length <= 25) {
    // 只替换发生变化的单条/少量消息节点，其余消息 DOM 与滚动位置原样保留
    let allReplaced = true;
    for (const pos of changedPositions) {
      if (!replaceWbChatMsgNode(box, modal, visibleSliceIndices[pos], busy, aliveImgSet)) {
        allReplaced = false;
        break;
      }
    }
    if (allReplaced) {
      didIncrementalAppend = true;
      if (busyChanged) updateWbChatBusyDom(box, busy);
    }
  }
  if (!didIncrementalAppend && canIncrementalAppend) {
    const lastIdx = visibleSliceIndices[visibleSliceIndices.length - 1];
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    tmpHost.innerHTML = buildWbChatMsgHtml(chatHistory[lastIdx], lastIdx, { busy, aliveImgSet });
    bindWbChatMsgHandlers(tmpHost, modal);
    if (typeof tmpDoc.createDocumentFragment === 'function') {
      const frag = tmpDoc.createDocumentFragment();
      while (tmpHost.firstChild) frag.appendChild(tmpHost.firstChild);
      box.appendChild(frag);
    } else {
      const nodes = Array.from(tmpHost.children || []);
      for (const ch of nodes) {
        try { if (ch.parentNode && typeof ch.parentNode.removeChild === 'function') ch.parentNode.removeChild(ch); } catch {}
        box.appendChild(ch);
      }
    }
    if (busyChanged) updateWbChatBusyDom(box, busy);
    didIncrementalAppend = true;
  }
  if (!didIncrementalAppend) {
    const wbLoadMoreHtml = wbHiddenCount > 0
      ? `<div id="tr_wb_load_more_wrap" style="text-align:center;padding:4px 0;"><button type="button" id="tr_wb_load_more_btn" class="tr-btn xs sec" style="font-size:11px;">⬆️ 加载更早消息（还有 ${wbHiddenCount} 条）</button></div>`
      : '';
    const visibleHtmlParts = new Array(visibleSliceIndices.length);
    for (let k = 0; k < visibleSliceIndices.length; k++) {
      const idx = visibleSliceIndices[k];
      visibleHtmlParts[k] = buildWbChatMsgHtml(chatHistory[idx], idx, { busy, aliveImgSet });
    }
    box.innerHTML = wbLoadMoreHtml + visibleHtmlParts.join('');
  }
  modal._wbLastRenderMeta = {
    cardKey: curCardKey,
    busy,
    editingIdx: editingUserMsgIdx,
    hiddenCount: wbHiddenCount,
    indices: visibleSliceIndices,
    sigs: nextSigs,
  };

  // 更新上下文轮数与字数估算
  const memStatEl = modal.querySelector('#tr_ctx_mem_stat');
  if (memStatEl) {
    const workMsgsStat = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function')
      ? MKW_Personas.extractWorkMessagesForCompression(chatHistory)
      : chatHistory.filter((x) => !x.isError && !x.archivedInSummary && !x.isMemNotice && x.role !== 'notice' && !x._isPureChat && x.routeKind !== 'casual');
    const wbModRt = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, 'card_mod') : { keepRounds: 25 };
    const workRounds = Math.floor(workMsgsStat.length / 2);
    const cycleRounds = Math.max(1, Number(wbModRt.keepRounds) || 25);
    const totalChars = workMsgsStat.reduce((acc, x) => acc + String(x.content || '').length, 0) + chatSummary.length;
    const curWbP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
      ? MKW_Personas.getActivePersona('chat', activeChatCardKey || getChatSessionCardKey())
      : null;
    const pmCycle = Number(cfg?.personaMemory?.cycleRounds) || 50;
    const dualTxt = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatDualMemCounter === 'function'
      ? MKW_Personas.formatDualMemCounter({
          workRounds,
          workCycle: cycleRounds,
          workDisabled: wbModRt.memMode === 'disabled',
          personaId: curWbP?.id || '',
          personaName: curWbP?.nickname || curWbP?.name || '',
          personaCycle: pmCycle,
        })
      : `工作 ${workRounds}/${cycleRounds}轮`;
    memStatEl.textContent = `${dualTxt} · 约 ${(totalChars / 1000).toFixed(1)}K字${chatSummary ? '（含压缩备忘）' : ''}`;
  }
  updateWbBudgetBadge(modal);
  schedulePersistChatSession();

  if (!didIncrementalAppend) {
    bindWbChatMsgHandlers(box, modal);
  }

  if (!didIncrementalAppend) box.querySelector('#tr_wb_load_more_btn')?.addEventListener('click', () => {
    modal._wbLastRenderMeta = null;
    const curKeyNow = activeChatCardKey || getChatSessionCardKey();
    const curFlagsNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
      ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curKeyNow)
      : chatHistory.map(() => true);
    const curVisNow = [];
    for (let i = 0; i < chatHistory.length; i++) {
      if (curFlagsNow[i]) curVisNow.push(i);
    }
    const prevHidden = typeof modal._wbRenderedHiddenCount === 'number'
      ? Math.min(modal._wbRenderedHiddenCount, curVisNow.length)
      : Math.max(0, curVisNow.length - (Number(modal._wbVisLimit) || 30));
    const nextLimit = (Number(modal._wbVisLimit) || 30) + 30;
    modal._wbVisLimit = nextLimit;
    const nextHidden = curVisNow.length > 40 ? Math.max(0, curVisNow.length - nextLimit) : 0;
    modal._wbRenderedHiddenCount = nextHidden;

    if (nextHidden >= prevHidden) {
      const wrapEl = box.querySelector('#tr_wb_load_more_wrap');
      if (wrapEl && nextHidden === 0) wrapEl.remove();
      return;
    }

    const newSlice = curVisNow.slice(nextHidden, prevHidden);
    const busyNow = Boolean(currentAbortCtrl);
    const aliveNow = computeWbAliveImgSet(curFlagsNow);
    const tmpDoc = box.ownerDocument || document;
    const tmpHost = tmpDoc.createElement('div');
    const parts = new Array(newSlice.length);
    for (let k = 0; k < newSlice.length; k++) {
      const idx = newSlice[k];
      parts[k] = buildWbChatMsgHtml(chatHistory[idx], idx, { busy: busyNow, aliveImgSet: aliveNow });
    }
    tmpHost.innerHTML = parts.join('');
    bindWbChatMsgHandlers(tmpHost, modal);
    const frag = tmpDoc.createDocumentFragment();
    while (tmpHost.firstChild) frag.appendChild(tmpHost.firstChild);

    const prevScrollHeight = box.scrollHeight;
    const prevScrollTop = box.scrollTop;
    const loadWrap = box.querySelector('#tr_wb_load_more_wrap');
    if (loadWrap && loadWrap.parentNode === box) {
      if (nextHidden > 0) {
        const btnEl = loadWrap.querySelector('#tr_wb_load_more_btn');
        if (btnEl) btnEl.textContent = `⬆️ 加载更早消息（还有 ${nextHidden} 条）`;
        loadWrap.after(frag);
      } else {
        loadWrap.replaceWith(frag);
      }
    } else {
      box.prepend(frag);
    }
    const deltaH = box.scrollHeight - prevScrollHeight;
    if (deltaH > 0) box.scrollTop = prevScrollTop + deltaH;
  });

  if (editingUserMsgIdx < 0) {
    scrollChatContainerToBottom(box);
  }
}
