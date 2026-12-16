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

  modal.querySelector('#tr_act_diagnose')?.addEventListener('click', async () => {
    if (currentAbortCtrl) return showToast('当前有请求正在进行，请稍候', true);
    showToast('🩺 正在只读扫描全卡正则/脚本/变量与最近楼层...');
    try {
      const report = await runReadOnlyCardDiagnosis();
      const diagPrompt = `请根据以下【本地只读排雷体检报告】，帮我排查为什么出现掉状态栏、爆代码、爆思维链、变量异常或正则/脚本冲突：\n\n${report}\n\n要求：\n1. 明确区分病根在「酒馆全局正则/外部插件」还是「当前角色卡内部」；\n2. 如果是全局正则冲突，只告诉我具体哪条全局正则的名字并指导我手动关闭（严禁尝试修改全局）；\n3. 如果是当前角色卡内部问题，先给我清晰的修复方案与查漏补缺，等我确认后再输出 JSON 补丁。`;
      runChatTurn(modal, diagPrompt);
    } catch (err) {
      showToast(`诊断失败：${err?.message || err}`, true);
    }
  });

  modal.querySelector('#tr_wb_budget_badge')?.addEventListener('click', () => {
    const b = updateWbBudgetBadge(modal);
    if (!b) return;
    const fmt = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1)}万` : (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : `${n}`));
    showToast(
      `📊 策划上下文估算约 ${fmt(b.total)} Token（基础+备忘 ${fmt(b.baseTokens)} · 角色/世界书 ${fmt(b.ctxTokens)} · 可见历史 ${fmt(b.histTokens)} · 待发/自动保活图(${b.retainedImgCount}张) ${fmt(b.pendingTokens + b.imgTokens)}）`,
      false,
      { duration: 5500 }
    );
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
      if (Number(file.size) > 10 * 1024 * 1024) {
        showToast(`文件「${name}」超过 10MB 单文件内存保护上限，已跳过`, true);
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
