// ===== src/modules/workbench/workbenchApplyFlow.js =====
// 策划页角色卡改动应用/回滚/单条操作/重试流程（重构批次4自 workbench/ui.js 拆出）

function getStandardsForCurrentMode() {
  if (cfg.workMode === 'card_mod') {
    if (cfg.cardModSubMode === 'expert') {
      return getAllStandards(cfg, 'card_mod', 'expert');
    }
    return getAllStandards(cfg, 'card_mod', 'normal');
  }
  return getAllStandards(cfg, 'taopi');
}

function setActiveStandardIdForCurrentMode(id) {
  if (cfg.workMode === 'card_mod') {
    if (cfg.cardModSubMode === 'expert') cfg.activeCardModExpertId = id;
    else cfg.activeCardModNormalId = id;
  } else {
    cfg.activeStandardId = id;
  }
}

function getEmptyChatHintHtml(cardKey = '') {
  if (typeof MKW_Personas !== 'undefined') {
    const w = MKW_Personas.getWelcomeGreeting('chat', cardKey);
    const bodyHtml = esc(w.body || '').replace(/\n/g, '<br/>');
    return `
      <div class="ws-welcome"><span class="ws-emblem"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14M5 9l4 1m-4 3 4 1m6-4 4-1m-4 5 4-1"/></svg></span>
        <strong style="font-size:13px;">${esc(w.title || '🛠️ 策划工作台')}</strong>
        <div style="font-size:12px;line-height:1.65;color:var(--tr-sub);">${bodyHtml}</div>
      </div>
    `;
  }
  return `
    <div style="display:flex;flex-direction:column;gap:7px;padding:11px 12px;border-radius:10px;border:1px solid var(--tr-bd);background:var(--tr-accent-soft,var(--tr-card));background:color-mix(in srgb,var(--tr-accent) 6%,var(--tr-card));">
      <strong style="font-size:13px;">🛠️ 策划工作台</strong>
      <div style="font-size:12px;line-height:1.65;color:var(--tr-sub);">
        在上方勾选想修改或参考的世界书，然后直接在下方输入框告诉我你的想法即可。所有改动都会先审核再写入，支持随时一键撤回。
      </div>
    </div>
  `;
}

function renderCrashRecoveryBanner(modal) {
  const bar = modal.querySelector('#tr_crash_banner');
  const txt = modal.querySelector('#tr_crash_text');
  if (!bar) return;
  const tx = getPendingTx();
  if (!tx) {
    bar.style.display = 'none';
    return;
  }
  const timeStr = tx.startedAt ? new Date(tx.startedAt).toLocaleString() : '未知时间';
  if (txt) {
    txt.textContent = `🚨 检测到上次改动（${tx.charName || '当前角色卡'} · ${timeStr}）写入中途异常中断（可能卡死/闪退），建议点击下方一键恢复到改动前！`;
  }
  bar.style.display = 'flex';
}

function renderExpertCardPicker(modal) {
  const picker = modal.querySelector('#tr_expert_card_picker');
  if (!picker) return;
  picker.style.display = 'flex';

  const mods = cfg.expertCardModules || { basic: true, greetings: true, regex: true, scripts: true, variables: false };
  modal.querySelector('#tr_exp_mod_basic').checked = mods.basic !== false;
  modal.querySelector('#tr_exp_mod_greet').checked = mods.greetings !== false;
  modal.querySelector('#tr_exp_mod_regex').checked = mods.regex !== false;
  modal.querySelector('#tr_exp_mod_scripts').checked = mods.scripts !== false;
  modal.querySelector('#tr_exp_mod_vars').checked = Boolean(mods.variables);

  const info = inspectCurrentCharacterCard();
  const rxLbl = modal.querySelector('#tr_exp_regex_lbl');
  const scLbl = modal.querySelector('#tr_exp_script_lbl');
  const sumEl = modal.querySelector('#tr_expert_card_summary');
  const metaEl = modal.querySelector('#tr_expert_card_meta');

  if (!info.available) {
    if (sumEl) sumEl.textContent = '🧩 当前角色卡可修改模块（未打开角色卡）';
    if (metaEl) metaEl.textContent = '请先在酒馆中打开要修改的角色卡。';
    return;
  }
  if (rxLbl) rxLbl.textContent = `局部正则 (${info.regexScripts.length}条)`;
  if (scLbl) scLbl.textContent = `角色脚本/状态栏 (${info.helperScripts.length}个)`;

  let tok = estimateTextTokens(`=== [当前角色卡完整元信息：${info.name}] ===\navatar: ${info.avatar}\nbound_worldbook: ${info.boundBook || '未绑定'}`);
  if (mods.basic !== false) {
    tok += 14;
    for (const [k, v] of Object.entries(info.fields || {})) {
      if (k === 'first_mes' || k === 'name' || !v) continue;
      tok += 6 + estimateTextTokens(v);
    }
  }
  if (mods.greetings !== false) {
    tok += 16 + (info.fields?.first_mes ? 6 + estimateTextTokens(info.fields.first_mes) : 0);
    for (let i = 0; i < info.alternateGreetings.length; i++) {
      tok += 8 + estimateTextTokens(info.alternateGreetings[i]);
    }
  }
  if (mods.regex !== false) {
    tok += 18;
    for (let i = 0; i < info.regexScripts.length; i++) {
      const r = info.regexScripts[i] || {};
      tok += 24 + estimateTextTokens(r.scriptName) + estimateTextTokens(r.findRegex) + estimateTextTokens(r.replaceString);
    }
  }
  if (mods.scripts !== false) {
    tok += 20;
    for (let i = 0; i < info.helperScripts.length; i++) {
      const s = info.helperScripts[i] || {};
      tok += 18 + estimateTextTokens(s.name) + estimateTextTokens(s.content);
    }
  }
  if (mods.variables) {
    tok += 24 + (info.chatVariables ? estimateTextTokens(JSON.stringify(info.chatVariables, null, 2)) : 8);
  }
  if (sumEl) sumEl.textContent = `🧩 当前角色卡模块：${info.name}（约${formatTokenCount(tok)} token）`;
  if (metaEl) metaEl.textContent = `备选开场白 ${info.alternateGreetings.length} 条 · 局部正则 ${info.regexScripts.length} 条 · 角色脚本 ${info.helperScripts.length} 个`;
}

function syncWorkModeUi(modal) {
  const diagBtn = modal.querySelector('#tr_act_diagnose');
  if (diagBtn) diagBtn.style.display = 'none';
}

function refreshAllViews() {
  const modal = getTopWin().document.getElementById(MODAL_ID);
  if (!modal) return;
  const activePane = modal.querySelector('.tr-pane.active');
  const activeTab = activePane?.getAttribute('data-pane') || 'taopi';

  if (activeTab === 'taopi') {
    renderTaopiTab(modal);
    renderKnowledgeStatus(modal);
  } else if (activeTab === 'chat') {
    renderCrashRecoveryBanner(modal);
    syncWorkModeUi(modal);
    renderExpertCardPicker(modal);
    refreshChatHeaderBadges(modal);
    renderContextSwitches(modal);
    renderFloorControls(modal);
    scanAllWorldbooks(modal, false);
    renderChatLog(modal);
  } else if (activeTab === 'album') {
    renderAlbumTab(modal, cfg, showToast, copyTextToClipboard);
  } else if (activeTab === 'settings') {
    renderSettingsTab(modal);
    renderOriginBackupsList(modal);
    renderApiDiagLogs(modal);
  }
}

async function refreshChatHeaderBadges(modal) {
  const targetInput = modal.querySelector('#tr_target_book');
  if (targetInput && targetInput.value !== (cfg.ui.targetBookOverride || '')) {
    targetInput.value = cfg.ui.targetBookOverride || '';
  }
}

function renderContextSwitches(modal) {
  const setChk = (id, val) => { const el = modal.querySelector(id); if (el) el.checked = Boolean(val); };
  const setVal = (id, val) => {
    const el = modal.querySelector(id);
    if (el && el !== modal.ownerDocument.activeElement && !el.dataset.mkwDirty) el.value = val;
  };
  setChk('#tr_inc_char', cfg.context.includeCharCard);
  setChk('#tr_inc_books', cfg.context.includeSourceBooks);
  setChk('#tr_skip_greet', cfg.context.skipGreeting);
  setChk('#tr_clean_chat', cfg.context.cleanText);
  setVal('#tr_floor_mode', cfg.context.floorMode || 'none');
  setVal('#tr_custom_strip_tags', cfg.context.customStripTags || '');
}

function renderFloorControls(modal) {
  const box = modal.querySelector('#tr_floor_params');
  const mode = cfg.context.floorMode || 'none';
  if (mode === 'none') {
    box.innerHTML = '';
  } else if (mode === 'recent') {
    box.innerHTML = `
      <label class="tr-label">最近层数
        <input id="tr_floor_recent" class="tr-input" type="number" min="1" max="50" value="${Number(cfg.context.recentFloors) || 6}" />
      </label>`;
    box.querySelector('#tr_floor_recent').addEventListener('change', (e) => {
      const nextVal = Math.max(1, Math.min(50, Number(e.target.value) || 6));
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.recentFloors = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
  } else {
    box.innerHTML = `
      <label class="tr-label">起始楼层
        <input id="tr_floor_start" class="tr-input" type="number" min="0" value="${cfg.context.rangeStart != null && cfg.context.rangeStart !== '' && Number.isFinite(Number(cfg.context.rangeStart)) ? Number(cfg.context.rangeStart) : 1}" />
      </label>
      <label class="tr-label">结束楼层
        <input id="tr_floor_end" class="tr-input" type="number" min="0" value="${cfg.context.rangeEnd != null && cfg.context.rangeEnd !== '' && Number.isFinite(Number(cfg.context.rangeEnd)) ? Number(cfg.context.rangeEnd) : 10}" />
      </label>`;
    box.querySelector('#tr_floor_start').addEventListener('change', (e) => {
      const nextVal = Math.max(0, Number(e.target.value) || 0);
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.rangeStart = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
    box.querySelector('#tr_floor_end').addEventListener('change', (e) => {
      const nextVal = Math.max(0, Number(e.target.value) || 0);
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.rangeEnd = nextVal;
      }, { fieldGroup: 'context' });
      renderFloorPreview(modal);
    });
  }
  renderFloorPreview(modal);
}

function renderFloorPreview(modal) {
  const el = modal.querySelector('#tr_floor_preview');
  if (!el) return;
  // v1.8.15 关闭附带楼层或设置折叠时走 O(1) 轻量计数，避免打开工坊时同步正则清洗几十层长聊天
  if (cfg.context.floorMode === 'none') {
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const totalFloors = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    el.textContent = `当前聊天共 ${totalFloors} 层；已设为不附带聊天楼层。`;
    return;
  }
  const detailsEl = modal.querySelector('#tr_ctx_opt_card');
  if (detailsEl && !detailsEl.open) {
    if (!detailsEl.dataset.mkwFloorToggleBound) {
      detailsEl.dataset.mkwFloorToggleBound = '1';
      detailsEl.addEventListener('toggle', () => {
        if (detailsEl.open) renderFloorPreview(modal);
      });
    }
    const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
    const totalFloors = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    el.textContent = `当前聊天共 ${totalFloors} 层（展开设置后统计附带字数）。`;
    return;
  }
  const info = extractChatFloors(cfg.context);
  el.textContent = `当前聊天共 ${info.totalFloors} 层 → 本次将附带 ${info.count} 层（第 ${info.floors.join('、') || '无'} 楼，约 ${info.charCount.toLocaleString()} 字）。`;
}

function collectAllCheckedAndTouchedBooks(extraBooks = []) {
  const set = new Set();
  const sel = cfg.context?.worldbookSelections || {};
  for (const [bName, s] of Object.entries(sel)) {
    if (s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0))) {
      set.add(bName);
    }
  }
  for (const b of (extraBooks || [])) {
    if (b) set.add(b);
  }
  return Array.from(set);
}

async function ensureOriginBackupBeforeExpertApply(modal, extraBooks, proceedFn) {
  const info = inspectCurrentCharacterCard();
  if (!info.available) {
    await proceedFn();
    return;
  }
  const allBooksToSeal = collectAllCheckedAndTouchedBooks(extraBooks);
  const hasExisting = typeof hasOriginBackupByAvatar === 'function'
    ? await hasOriginBackupByAvatar(info.avatar || info.name)
    : Boolean(await getOriginBackupByAvatar(info.avatar || info.name));
  if (hasExisting) {
    // 若本次又勾选/涉及了之前未备份过的新世界书，自动补录进元文件（不覆盖已有原件）
    const added = await supplementOriginBackupBooks(allBooksToSeal);
    if (added > 0) renderOriginBackupsList(modal);
    await proceedFn();
    return;
  }
  // 首次改动该角色卡：弹出元文件封存提醒并等待用户确认
  pendingOriginApplyAction = { extraBooks: allBooksToSeal, proceed: proceedFn };
  const noteInp = modal.querySelector('#tr_origin_note_input');
  if (noteInp) noteInp.value = `${info.name || '角色卡'} · 首次改动前自动封存`;
  modal.querySelector('#tr_origin_confirm_mask').classList.add('open');
}

async function executeJointApply(modal, msgIdx, wbOps, cardOps, summary, globalOps = []) {
  const std = getActiveStandard(cfg);
  const info = inspectCurrentCharacterCard();
  const hasWb = Array.isArray(wbOps) && wbOps.length > 0;
  const hasCard = Array.isArray(cardOps) && cardOps.length > 0;
  const hasGlobal = Array.isArray(globalOps) && globalOps.length > 0;
  if (!hasWb && !hasCard && !hasGlobal) return;

  let jointSnapshot = null;
  let wbStats = { createdBooks: [], created: 0, updated: 0, patched: 0, deleted: 0, patchMisses: [] };
  let wbWrittenBooks = null;
  let wbChangedDeltas = null;
  let cardStats = { fields: 0, regex: 0, scripts: 0, misses: [] };

  // 预创建联合快照并写入崩溃保护事务日志
  const preCardSnap = hasCard && info.available ? info.rawSnapshot : null;
  const preSnapId = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const tx = {
    status: 'writing', startedAt: Date.now(),
    charAvatar: info.avatar || info.name, charName: info.name,
  };

  try {
    if (hasWb) {
      const applyRules = { ...(std.rules || {}), ...(std.mode === 'card_mod' && std.subMode === 'normal' ? { defaultLight: cfg.normalPrefs?.defaultLight || 'green' } : {}) };
      const res = await applyOperationsWithSnapshot(wbOps, applyRules, summary, tx);
      jointSnapshot = res.snapshot;
      wbStats = res.stats;
      wbWrittenBooks = res.writtenBooks && typeof res.writtenBooks === 'object' ? res.writtenBooks : null;
      wbChangedDeltas = res.snapshot && res.snapshot.deltas && typeof res.snapshot.deltas === 'object' ? res.snapshot.deltas : null;
    } else {
      jointSnapshot = {
        id: preSnapId,
        createdAt: Date.now(),
        summary: summary || '角色卡模块改动',
        books: {},
      };
    }

    if (hasCard) {
      jointSnapshot.cardSnapshot = preCardSnap;
      await saveRollbackSnapshot(jointSnapshot);
      tx.snapshotId = jointSnapshot.id;
      setPendingTx(tx);
      if (info.avatar && info.avatar !== getCurrentCharacterKeyFast()) throw new Error('角色已切换，已暂停写入');
      const cRes = await applyCardOperations(cardOps);
      cardStats = cRes.stats;
    }

    let globalStats = { applied: 0, blocked: [], snapshotId: '' };
    if (hasGlobal) {
      globalStats = await applyGlobalOperations(globalOps, {}, async (globalSnapshotId) => {
        jointSnapshot.globalSnapshotId = globalSnapshotId;
        await saveRollbackSnapshot(jointSnapshot);
        tx.snapshotId = jointSnapshot.id;
        tx.globalSnapshotId = globalSnapshotId;
        setPendingTx(tx);
      });
      if (globalStats.blocked.length > 0) {
        showToast(`⚠️ 安全铁闸已拦截 ${globalStats.blocked.length} 项越权全局改动：${globalStats.blocked[0]}`, true);
      }
    }

    clearPendingTx();

    const totalWritten = (wbStats.created + wbStats.updated + wbStats.patched + wbStats.deleted)
      + (cardStats.fields + cardStats.regex + cardStats.scripts)
      + (globalStats.applied || 0);

    if (totalWritten > 0 && Number.isInteger(msgIdx) && chatHistory[msgIdx]) {
      chatHistory[msgIdx].appliedSnapshot = jointSnapshot;
    }
    if (Array.isArray(wbStats.createdBooks) && wbStats.createdBooks.length > 0) {
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        wbStats.createdBooks.forEach((bn) => { sel[bn] = { all: true, uids: [] }; });
      }, { fieldGroup: 'context' });
    }

    if (hasWb && wbWrittenBooks) {
      for (const [_bn, _entries] of Object.entries(wbWrittenBooks)) {
        if (!_bn) continue;
        try {
          const arr = Array.isArray(_entries)
            ? _entries
            : sortEntriesInHostOrder(_entries?.entries || _entries || {});
          wbEntriesCache.set(_bn, arr);
        } catch {
          wbEntriesCache.delete(_bn);
        }
      }
      const writtenSet = new Set(Object.keys(wbWrittenBooks));
      for (const _op of (Array.isArray(wbOps) ? wbOps : [])) {
        const _bn = typeof sanitizeBookName === 'function' ? sanitizeBookName(_op?.book) : String(_op?.book || '').trim();
        if (_bn && !writtenSet.has(_bn)) wbEntriesCache.delete(_bn);
      }
      if (Array.isArray(wbStats.createdBooks)) {
        wbStats.createdBooks.forEach((_bn) => { if (!writtenSet.has(_bn)) wbEntriesCache.delete(_bn); });
      }
    } else if (hasWb && Array.isArray(wbOps) && wbOps.length > 0) {
      // 兼容未回传写入结果的旧路径
      for (const _op of wbOps) {
        const _bn = typeof sanitizeBookName === 'function' ? sanitizeBookName(_op?.book) : String(_op?.book || '').trim();
        if (_bn) wbEntriesCache.delete(_bn);
      }
      if (Array.isArray(wbStats.createdBooks)) {
        wbStats.createdBooks.forEach((_bn) => wbEntriesCache.delete(_bn));
      }
    }
    const parts = [];
    if (hasWb && (wbStats.created + wbStats.updated + wbStats.patched + wbStats.deleted) > 0) {
      parts.push(`世界书 +${wbStats.created}/改${wbStats.updated + wbStats.patched}/删${wbStats.deleted}`);
    }
    if (hasCard && (cardStats.fields + cardStats.regex + cardStats.scripts) > 0) {
      parts.push(`角色卡 字段${cardStats.fields}/正则${cardStats.regex}/脚本${cardStats.scripts}`);
    }
    if (hasGlobal && globalStats.applied > 0) parts.push(`全局正则/脚本 ${globalStats.applied}项`);
    const totalMiss = (wbStats.patchMisses?.length || 0) + (cardStats.misses?.length || 0);
    const missNote = totalMiss > 0 ? `（${totalMiss} 处补丁未命中）` : '';
    if (totalWritten > 0) {
      showToast(`✅ 已写入：${parts.join('，')}${missNote}`);
      try {
        if (typeof MKW_BackstageLedger !== 'undefined') {
          const actMeta = typeof MKW_Personas !== 'undefined'
            ? MKW_Personas.buildSpeakerMeta('chat', activeChatCardKey || getChatSessionCardKey())
            : null;
          MKW_BackstageLedger.record({
            dept: 'chat',
            actor: actMeta?.name || '策划',
            cardName: info.name || '',
            summary: `已应用改动：${parts.join('，')}${summary ? `（${String(summary).slice(0, 48)}）` : ''}`,
          });
        }
      } catch {}
    } else {
      const reason = wbStats.patchMisses?.[0] || cardStats.misses?.[0] || globalStats.blocked?.[0] || '未命中任何可写入项';
      showToast(`⚠️ 未写入酒馆：${reason}`, true);
    }
    // 局部替换当前消息 DOM（避免整段聊天记录重建）；只更新隐藏面板的脏标记，切到对应页签时再按需渲染
    if (!refreshSingleChatMessageDom(modal, msgIdx)) renderChatLog(modal);
    refreshChatHeaderBadges(modal);
    try { updateWbBudgetBadge(modal); } catch {}
    const activePaneAfterApply = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
    if (hasCard) {
      if (activePaneAfterApply === 'chat') renderExpertCardPicker(modal);
      else _wbPostApplyDirty.expert = true;
    }
    if (hasWb || totalWritten > 0) {
      if (activePaneAfterApply === 'settings') renderSnapshotList(modal);
      else _wbPostApplyDirty.snapshots = true;
    }
    if (hasWb) {
      const createdBooksNow = Array.isArray(wbStats.createdBooks) ? wbStats.createdBooks : [];
      const touchedBooksNow = Array.from(new Set([
        ...Object.keys(wbWrittenBooks || {}),
        ...createdBooksNow,
      ]));
      if (activePaneAfterApply === 'chat') {
        if (createdBooksNow.length > 0) scanAllWorldbooks(modal, false);
        else refreshWorkbenchWbPickerAfterApply(modal, touchedBooksNow, { deltas: wbChangedDeltas });
      } else {
        _wbPostApplyDirty.picker = true;
        if (createdBooksNow.length > 0) _wbPostApplyDirty.pickerNeedsScan = true;
      }
    }
  } catch (err) {
    renderCrashRecoveryBanner(modal);
    throw err;
  }
}

async function applyMessageDirectly(modal, msgIdx, triggerBtn) {
  const item = chatHistory[msgIdx];
  const activePaneNow = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
  const isCardModMode = activePaneNow === 'chat' || (activePaneNow === '' && cfg?.workMode === 'card_mod');
  const rawWb = Array.isArray(item?.parsedOps?.operations) ? item.parsedOps.operations : [];
  const rawCard = (Array.isArray(item?.parsedOps?.cardOperations) ? item.parsedOps.cardOperations : []).filter((op) => !isCardModMode || String(op?.target || '').toLowerCase() === 'field');
  const rawGlobal = isCardModMode ? [] : (Array.isArray(item?.parsedOps?.globalOperations) ? item.parsedOps.globalOperations : []);
  if (rawWb.length === 0 && rawCard.length === 0 && rawGlobal.length === 0) return;

  const targetBook = item.targetBook || getDefaultTargetBookName(cfg.ui.targetBookOverride);
  const std = getActiveStandard(cfg);

  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const chatRules = { ...(std.rules || {}), warnNonHumanTags: false, enforceTraitMatch: false };
    const validatedWb = rawWb.length > 0 ? await validateOperations(rawWb, targetBook, chatRules) : [];
    const validatedCard = rawCard.length > 0 ? validateCardOperations(rawCard) : [];
    const validatedGlobal = rawGlobal.length > 0 ? validateGlobalOperations(rawGlobal, {}) : [];
    const hardErrors = [...validatedWb, ...validatedCard, ...validatedGlobal].filter((o) => o._errors.length > 0);
    if (hardErrors.length > 0) {
      pendingReview = {
        msgIdx,
        summary: item.parsedOps.summary || `发现 ${hardErrors.length} 条语法/权限拦截或冲突，请核对后应用`,
        ops: [...validatedWb, ...validatedCard, ...validatedGlobal],
        targetBook,
      };
      openReviewModal(modal);
      showToast(`⚠️ 检测到 ${hardErrors.length} 条冲突或安全铁闸拦截，请在详情核对`, true);
      return;
    }

    const extraBooks = validatedWb.map((o) => o.book).filter(Boolean);
    if (validatedWb.length > 0 || validatedCard.length > 0) {
      await ensureOriginBackupBeforeExpertApply(modal, extraBooks, async () => {
        await executeJointApply(modal, msgIdx, validatedWb, validatedCard, item.parsedOps.summary, validatedGlobal);
      });
    } else {
      await executeJointApply(modal, msgIdx, [], [], item.parsedOps.summary, validatedGlobal);
    }
  } catch (err) {
    showToast(`应用失败：${err.message || err}`, true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function revertMessageDirectly(modal, msgIdx, triggerBtn) {
  const item = chatHistory[msgIdx];
  if (!item?.appliedSnapshot) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const rawSnap = item.appliedSnapshot;
    const hasInlineData = Boolean(
      (rawSnap.deltas && Object.keys(rawSnap.deltas).length > 0)
      || (rawSnap.books && Object.keys(rawSnap.books).length > 0)
      || rawSnap.cardSnapshot
    );
    let snap = rawSnap;
    if (!hasInlineData && rawSnap.id && typeof getRollbackSnapshotById === 'function') {
      const fullSnap = await getRollbackSnapshotById(rawSnap.id);
      if (fullSnap) {
        snap = { ...fullSnap, globalSnapshotId: fullSnap.globalSnapshotId || rawSnap.globalSnapshotId || '' };
      }
    }
    const hasWorldbookSnap = Boolean(
      (snap.deltas && Object.keys(snap.deltas).length > 0)
      || (snap.books && Object.keys(snap.books).length > 0)
    );
    if (!hasWorldbookSnap && !snap.cardSnapshot && !snap.globalSnapshotId) {
      showToast('⚠️ 该条改动的回滚快照已过期或已被清理，无法撤回（可在「运维 → 原始元文件」还原）', true);
      return;
    }
    const restoredParts = [];
    let restoredBookNames = [];
    if (hasWorldbookSnap) {
      const books = await rollbackSnapshot(snap);
      restoredBookNames = Array.isArray(books) ? books.slice() : [];
      if (books.length > 0) restoredParts.push(`世界书(${books.join('、')})`);
    }
    if (snap.cardSnapshot) {
      await restoreCharacterFromSnapshot(snap.cardSnapshot);
      restoredParts.push(`角色卡(${snap.cardSnapshot.name || '当前卡'})`);
    }
    if (snap.globalSnapshotId) {
      await restoreGlobalSnapshot(snap.globalSnapshotId);
      restoredParts.push('全局正则/脚本');
    }
    if (restoredParts.length === 0) {
      showToast('⚠️ 未命中可恢复的世界书或角色卡快照，撤回未生效', true);
      return;
    }
    if (snap.id) await deleteRollbackSnapshot(snap.id).catch(() => {});
    item.appliedSnapshot = null;
    for (const bn of restoredBookNames) {
      try {
        const data = await loadWorldbookData(bn);
        wbEntriesCache.set(bn, sortEntriesInHostOrder(data.entries));
      } catch {
        wbEntriesCache.delete(bn);
      }
    }
    showToast(`↩️ 已撤回改动，恢复：${restoredParts.join(' + ')}`);
    if (!refreshSingleChatMessageDom(modal, msgIdx)) renderChatLog(modal);
    refreshChatHeaderBadges(modal);
    try { updateWbBudgetBadge(modal); } catch {}
    const activePaneAfterRevert = modal?.querySelector?.('.tr-pane.active')?.getAttribute('data-pane') || '';
    if (snap.cardSnapshot) {
      if (activePaneAfterRevert === 'chat') renderExpertCardPicker(modal);
      else _wbPostApplyDirty.expert = true;
    }
    if (activePaneAfterRevert === 'settings') renderSnapshotList(modal);
    else _wbPostApplyDirty.snapshots = true;
    if (restoredBookNames.length > 0) {
      if (activePaneAfterRevert === 'chat') refreshWorkbenchWbPickerAfterApply(modal, restoredBookNames, {});
      else _wbPostApplyDirty.picker = true;
    }
  } catch (err) {
    showToast(`撤回失败：${err.message || err}`, true);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

function retryFromUserIndex(modal, userIdx) {
  if (currentAbortCtrl) return showToast('当前有请求正在进行，请先等待或停止', true);
  if (userIdx < 0 || userIdx >= chatHistory.length || chatHistory[userIdx]?.role !== 'user') {
    return showToast('未找到可重试的用户指令', true);
  }
  editingUserMsgIdx = -1;
  // 截断该条用户消息之后的所有回复与报错，原地重新发起请求
  chatHistory = chatHistory.slice(0, userIdx + 1);
  renderChatLog(modal);
  runChatTurn(modal, chatHistory[userIdx].content, { reuseUserIdx: userIdx });
}
