// ===== src/modules/workbench/workbenchChatInputEvents.js =====
// 策划页聊天输入/预算/附件/发送/停止/清空事件（重构批次8自 workbenchModalEvents.js 拆出）

function bindChatInputEvents(modal) {
  modal.querySelector('#tr_floor_mode')?.addEventListener('change', (e) => {
    const nextFloorMode = e.target.value;
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.floorMode = nextFloorMode;
    }, { fieldGroup: 'context' });
    renderFloorControls(modal);
  });

  modal.querySelector('#tr_wb_budget_badge')?.addEventListener('click', () => {
    const b = updateWbBudgetBadge(modal);
    if (!b) return;
    const doc = modal.ownerDocument || document;
    modal.querySelector('#mkw_wb_budget_viewer')?.remove();
    const fmtWan = (n) => {
      const v = Math.max(0, Math.round(Number(n) || 0));
      if (v >= 10000) return `~${(v / 10000).toFixed(1)}万`;
      if (v >= 1000) return `~${(v / 1000).toFixed(1)}k`;
      return `~${v}`;
    };
    const imgCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
    const hardCap = typeof ATT_HARD_MAX_TOKENS === 'number' ? ATT_HARD_MAX_TOKENS : 1000000;
    const warnCap = typeof ATT_WARN_TOKENS === 'number' ? ATT_WARN_TOKENS : 800000;
    const lvColor = b.total > hardCap ? '#dc2626' : (b.total >= warnCap ? '#d97706' : 'var(--tr-tx)');
    const lvLabel = b.total > hardCap ? '极高（>100万）' : (b.total >= warnCap ? '偏高（≥80万）' : '正常（<80万）');
    const rows = [
      { label: '基础底座（系统提示词 + 人设 + 压缩备忘）', val: fmtWan(b.baseTokens) },
      { label: '角色卡本体 + 已勾选世界书', val: fmtWan(b.ctxTokens) },
      { label: `附带聊天记录楼层（当前 ${b.floorCount || 0} 层）`, val: fmtWan(b.floorTokens) },
      { label: `已勾选技术资产（预设/正则/脚本，共 ${b.techCount || 0} 项）`, val: fmtWan(b.techTokens) },
      { label: `文件篮（已启用 ${b.refsCount || 0}/${b.refsTotal || b.refsCount || 0} 份）`, val: fmtWan(b.refsTokens) },
      { label: `当前人设可见对话历史（保留最近 ${b.histKeepRounds || 0} 轮窗口）`, val: fmtWan(b.histTokens) },
      { label: '待发送输入与文本附件', val: fmtWan(b.pendingTokens) },
      { label: `图片上下文（待发 + 历史自动保留，当前 ${b.retainedImgCount}/${imgCap} 张）`, val: fmtWan(b.imgTokens) },
      ...(b.memoryTokens > 0 ? [{ label: '跨卡记忆注入（超过30万仅提醒，仍可发送）', val: fmtWan(b.memoryTokens) }] : []),
    ];
    const overlay = doc.createElement('div');
    overlay.id = 'mkw_wb_budget_viewer';
    overlay.style.cssText = 'position:absolute;inset:0;z-index:90;background:rgba(15,21,19,0.42);display:flex;justify-content:center;align-items:center;padding:14px;box-sizing:border-box;';
    overlay.innerHTML = `
      <div class="ws-view-sheet" style="width:100%;max-width:380px;max-height:85%;overflow-y:auto;background:var(--tr-card,#fff);border:1px solid var(--tr-bd);border-radius:18px;box-shadow:0 8px 24px rgba(0,0,0,0.18);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--tr-bd-soft,var(--tr-bd));background:var(--tr-hd,var(--tr-card));">
          <div style="font-weight:700;font-size:13.5px;color:var(--tr-tx);">📊 本轮实时 Token 预算明细</div>
          <button type="button" class="tr-btn xs sec" id="mkw_wb_v_close" style="height:24px;min-height:24px;padding:0 10px;border-radius:999px;">关闭</button>
        </div>
        <div style="padding:12px;display:flex;flex-direction:column;gap:8px;font-size:12px;line-height:1.5;color:var(--tr-tx);">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 9px;border-radius:8px;background:var(--tr-bg);border:1px solid var(--tr-bd);">
            <span style="font-weight:700;">预计总计</span>
            <span style="font-weight:700;color:${lvColor};font-variant-numeric:tabular-nums;">${fmtWan(b.total)} · ${lvLabel}</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px;">
            ${rows.map((r) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 6px;border-bottom:1px dashed var(--tr-bd-soft,var(--tr-bd));font-size:11.5px;">
                <span style="color:var(--tr-tx);">${esc(r.label)}</span>
                <span style="font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap;flex-shrink:0;">${esc(r.val)}</span>
              </div>
            `).join('')}
          </div>
          <div class="tr-muted" style="font-size:11px;line-height:1.45;">
            本统计仅为发送前参考估算，<strong>绝不硬性拦截发送</strong>；切换值班人设或增减世界书、技术资产时会自动按当前可见上下文重新计算。
          </div>
        </div>
      </div>
    `;
    const closeViewer = () => {
      overlay.remove();
      doc.removeEventListener('keydown', onKey);
    };
    const onKey = (ev) => { if (ev.key === 'Escape') closeViewer(); };
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeViewer(); });
    overlay.querySelector('#mkw_wb_v_close')?.addEventListener('click', closeViewer);
    doc.addEventListener('keydown', onKey);
    modal.appendChild(overlay);
  });

  const userInputEl = modal.querySelector('#tr_user_input');
  if (userInputEl) {
    let wbBudgetInputTimer = null;
    userInputEl.addEventListener('input', () => {
      if (wbBudgetInputTimer) clearTimeout(wbBudgetInputTimer);
      wbBudgetInputTimer = setTimeout(() => {
        wbBudgetInputTimer = null;
        updateWbBudgetBadge(modal);
      }, 250);
    });
  }
  if (userInputEl && typeof MKW_DraftStore !== 'undefined') {
    const savedCardModDraft = MKW_DraftStore.get(getCardScopedDraftKey());
    if (savedCardModDraft) userInputEl.value = savedCardModDraft;
    userInputEl.addEventListener('input', () => {
      MKW_DraftStore.set(getCardScopedDraftKey(), userInputEl.value);
    });
    userInputEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        modal.querySelector('#tr_send_btn')?.click();
        return;
      }
      const topWin = getTopWin();
      const isCoarse = Boolean(topWin?.matchMedia?.('(pointer: coarse)')?.matches || (Number(topWin?.innerWidth) || 1024) <= 640);
      if (!isCoarse && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        modal.querySelector('#tr_send_btn')?.click();
      }
    });
  }

  const trSendBtn = modal.querySelector('#tr_send_btn');
  if (trSendBtn) {
    let sendTouchStart = null;
    let lastTouchSendAt = 0;
    const doCardSend = () => {
      if (trSendBtn.disabled) return;
      const inp = modal.querySelector('#tr_user_input');
      const txt = (inp.value || '').trim();
      let hasPendingHandoffNow = false;
      try {
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
          hasPendingHandoffNow = Boolean(MKW_Personas.getPendingHandoff('chat'));
        }
      } catch {}
      if (!txt && pendingAttachments.length === 0 && !hasPendingHandoffNow) return showToast('请先输入指令或上传附件', true);
      const wbBudgetNow = typeof updateWbBudgetBadge === 'function' ? updateWbBudgetBadge(modal) : null;
      const wbHardCap = typeof ATT_HARD_MAX_TOKENS === 'number' ? ATT_HARD_MAX_TOKENS : 1000000;
      if (wbBudgetNow && wbBudgetNow.total > wbHardCap) {
        showToast(`当前上下文约 ${(wbBudgetNow.total / 10000).toFixed(1)}万 tokens，已超过 1M 参考线；若上游报错请自行取消部分勾选或休眠文件`, false, { duration: 4500 });
      }
      inp.value = '';
      try { inp.blur?.(); } catch {}
      try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.clear(getCardScopedDraftKey()); } catch {}
      const sendTxt = txt || (pendingAttachments.length > 0 ? '请分析我上传的附件并给出建议。' : '');
      runChatTurn(modal, sendTxt);
    };
    trSendBtn.addEventListener('touchstart', (ev) => {
      const t = ev.touches && ev.touches[0];
      sendTouchStart = t ? {
        x: typeof t.screenX === 'number' ? t.screenX : t.clientX,
        y: typeof t.screenY === 'number' ? t.screenY : t.clientY,
      } : null;
    }, { passive: true });
    trSendBtn.addEventListener('touchend', (ev) => {
      if (trSendBtn.disabled) { sendTouchStart = null; return; }
      const t = ev.changedTouches && ev.changedTouches[0];
      if (sendTouchStart && t) {
        const ex = typeof t.screenX === 'number' ? t.screenX : t.clientX;
        const ey = typeof t.screenY === 'number' ? t.screenY : t.clientY;
        const dist = Math.hypot(ex - sendTouchStart.x, ey - sendTouchStart.y);
        sendTouchStart = null;
        if (dist > 32) return;
      } else {
        sendTouchStart = null;
      }
      lastTouchSendAt = Date.now();
      try { ev.preventDefault(); } catch {}
      doCardSend();
    }, { passive: false });
    trSendBtn.addEventListener('click', () => {
      if (Date.now() - lastTouchSendAt < 500) return;
      doCardSend();
    });
  }

  // 附件上传：图片自动压缩转多模态 DataURL，源码/JSON/文本文件读取内容（上限 300KB）
  const handleChatAttachFiles = async (filesInput) => {
    const files = Array.from(filesInput || []);
    if (files.length === 0) return;
    for (const file of files) {
      if (pendingAttachments.length >= 5) {
        showToast('单次最多附带 5 个附件', true);
        break;
      }
      const name = file.name || 'attachment';
      const singleMaxBytes = typeof ATT_SINGLE_FILE_MAX_BYTES === 'number' ? ATT_SINGLE_FILE_MAX_BYTES : 25 * 1024 * 1024;
      if (Number(file.size) > singleMaxBytes) {
        showToast(`文件「${name}」超过 ${Math.round(singleMaxBytes / 1024 / 1024)}MB 单文件内存保护上限，已跳过`, true);
        continue;
      }
      const isImg = (file.type && file.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
      if (isImg) {
        try {
          const dataUrl = await compressImageToDataUrl(file, 1280);
          pendingAttachments.push({ name, kind: 'image', dataUrl, kbStr: `${Math.round((dataUrl.length * 0.75) / 1024)}KB` });
        } catch {
          showToast(`读取图片失败：${name}`, true);
        }
      } else {
        showToast('策划工作台仅支持上传图片，上传文件请前往统筹页', true);
      }
    }
    renderAttachmentBar(modal);
  };
  modal.querySelector('#tr_chat_attach')?.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    handleChatAttachFiles(files);
  });

  const chatHasFileDrag = (ev) => {
    const dt = ev && ev.dataTransfer;
    if (!dt) return false;
    try { if (Array.from(dt.types || []).includes('Files')) return true; } catch {}
    return Boolean(dt.files && dt.files.length > 0);
  };
  const chatDropPane = modal.querySelector('#tr_chat_log')?.closest?.('.tr-card')
    || modal.querySelector('.tr-pane[data-pane="chat"]')
    || modal.querySelector('#tr_chat_log')
    || modal;
  const chatTopWin = typeof getTopWin === 'function' ? getTopWin() : window;
  const chatIsCoarse = Boolean(chatTopWin?.matchMedia?.('(pointer: coarse)')?.matches);
  if (chatDropPane && !chatIsCoarse) {
    let chatDragDepth = 0;
    const setChatDropActive = (on) => {
      chatDropPane.style.outline = on ? '2px dashed var(--tr-accent,#285446)' : '';
      chatDropPane.style.outlineOffset = on ? '-4px' : '';
    };
    chatDropPane.addEventListener('dragenter', (ev) => {
      if (!chatHasFileDrag(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      chatDragDepth++;
      setChatDropActive(true);
    });
    chatDropPane.addEventListener('dragover', (ev) => {
      if (!chatHasFileDrag(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      try { ev.dataTransfer.dropEffect = 'copy'; } catch {}
      setChatDropActive(true);
    });
    chatDropPane.addEventListener('dragleave', (ev) => {
      if (!chatHasFileDrag(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      chatDragDepth = Math.max(0, chatDragDepth - 1);
      if (chatDragDepth === 0) setChatDropActive(false);
    });
    chatDropPane.addEventListener('drop', (ev) => {
      if (!chatHasFileDrag(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      chatDragDepth = 0;
      setChatDropActive(false);
      const dropped = Array.from(ev.dataTransfer?.files || []);
      if (dropped.length > 0) void handleChatAttachFiles(dropped);
    });
  }

  modal.querySelector('#tr_stop_btn')?.addEventListener('click', () => {
    if (currentAbortCtrl) currentAbortCtrl.abort();
  });
  try { bindWorkbenchToolsEvents(modal); } catch {}
  (() => {
    let wbClearArmed = false;
    let wbClearArmedCardKey = '';
    let wbClearTimer = null;
    const clearBtn = modal.querySelector('#tr_clear_chat_btn');
    const resetClearArm = () => {
      clearTimeout(wbClearTimer);
      wbClearTimer = null;
      wbClearArmed = false;
      wbClearArmedCardKey = '';
      if (clearBtn) {
        clearBtn.textContent = '清空';
        clearBtn.classList.remove('danger');
        clearBtn.classList.add('sec');
      }
    };
    _resetWbClearConfirmFn = resetClearArm;
    clearBtn?.addEventListener('click', () => {
      const curKey = activeChatCardKey || getChatSessionCardKey();
      if (!wbClearArmed || wbClearArmedCardKey !== curKey) {
        wbClearArmed = true;
        wbClearArmedCardKey = curKey;
        clearTimeout(wbClearTimer);
        clearBtn.textContent = '确认清空?';
        clearBtn.classList.remove('sec');
        clearBtn.classList.add('danger');
        wbClearTimer = setTimeout(resetClearArm, 4000);
        showToast('再次点击「确认清空?」将彻底清空当前策划对话与交接记忆');
        return;
      }
      resetClearArm();
      wbChatClearSeq++;
      if (currentAbortCtrl) {
        try { currentAbortCtrl.abort(); } catch {}
        currentAbortCtrl = null;
      }
      chatHistory = [];
      chatSummary = '';
      if (curKey) saveCardChatSession(curKey, [], '').catch(() => {});
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          MKW_BackstageLedger.clearDept('chat', activeChatCardKey || getChatSessionCardKey());
        }
      } catch {}
      pendingAttachments = [];
      renderAttachmentBar(modal);
      editingUserMsgIdx = -1;
      pendingReview = null;
      renderChatLog(modal);
      showToast('已彻底清空当前策划对话与交接记忆');
    });
  })();
}
