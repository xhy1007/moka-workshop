// ===== src/modules/workbench/workbenchTaopiPanels.js =====
// 策划页选角套皮向导面板（渲染/待处理结果/一键生成/事件绑定；重构批次6自 workbenchPanels.js 拆出）

async function renderTaopiTab(modal) {
  const statusBox = modal.querySelector('#tr_tp_status_box');
  const createBtn = modal.querySelector('#tr_tp_create_book_btn');
  const genBtn = modal.querySelector('#tr_tp_gen_btn');
  const tpApiBadge = modal.querySelector('#tr_tp_api_badge');
  if (!statusBox) return;

  if (tpApiBadge) {
    const ep = getActiveEndpoint(cfg);
    if (cfg.apiMode === 'profile') {
      tpApiBadge.textContent = cfg.stProfileId ? 'API: 酒馆预设已连' : 'API: 未选酒馆预设';
      tpApiBadge.className = cfg.stProfileId ? 'tr-pill ok' : 'tr-pill warn';
    } else if (ep && ep.baseUrl && ep.model) {
      tpApiBadge.textContent = `API: ${ep.name || ep.model}`;
      tpApiBadge.className = 'tr-pill ok';
    } else {
      tpApiBadge.textContent = 'API: 请先到「运维」配置';
      tpApiBadge.className = 'tr-pill warn';
    }
  }

  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const allBooks = await listWorldbookNames().catch(() => []);

  if (!char) {
    statusBox.innerHTML = '<div style="padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.12);background:color-mix(in srgb,var(--tr-warn) 12%,var(--tr-bg));border:1px solid rgba(245,158,11,0.45);border:1px solid color-mix(in srgb,var(--tr-warn) 40%,var(--tr-bd));">⚠️ <strong>未检测到已打开的角色卡</strong><br/><span class="tr-muted">请先在酒馆中选择一张角色卡，然后点击右上角「🔄 重新扫描」。</span></div>';
    if (createBtn) { createBtn.disabled = true; createBtn.textContent = '新建'; }
    if (genBtn) genBtn.disabled = true;
    return;
  }

  const hasMainBook = Boolean(boundBook && allBooks.includes(boundBook));
  const singleBook = getDefaultTargetBookName('');
  const hasSingleBook = Boolean(singleBook && singleBook !== boundBook && allBooks.includes(singleBook));
  const hasGlobalBook = allBooks.includes(GLOBAL_TAOPI_BOOK);
  const legacyGlobalBook = typeof detectLegacyGlobalTaopiBook === 'function' ? detectLegacyGlobalTaopiBook(allBooks) : '';

  if (cfg.taopiTargetMode === 'single' && !hasSingleBook && hasGlobalBook) {
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'global';
    }, { fieldGroup: 'workbench' });
  } else if (cfg.taopiTargetMode === 'global' && !hasGlobalBook && hasSingleBook) {
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'single';
    }, { fieldGroup: 'workbench' });
  }
  const isGlobalMode = cfg.taopiTargetMode === 'global';
  const activeReady = isGlobalMode ? hasGlobalBook : hasSingleBook;
  const globalStats = hasGlobalBook ? await syncGlobalTaopiBookActivation() : { exists: false, total: 0, active: 0, dormant: 0 };

  const mainLine = hasMainBook
    ? `✅ <strong>主世界书</strong>：《${esc(boundBook)}》`
    : '❌ <strong>主世界书</strong>：未检测到（当前角色卡未绑定或未扫描到）';

  const singleRow = `
    <label style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:7px;border:1px solid ${!isGlobalMode ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:${!isGlobalMode ? 'var(--tr-accent-soft,var(--tr-card))' : 'var(--tr-card)'};background:${!isGlobalMode ? 'color-mix(in srgb,var(--tr-accent) 7%,var(--tr-bg))' : 'var(--tr-card)'};cursor:pointer;">
      <span style="display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;">
        <input type="radio" name="tr_tp_target_mode" value="single" ${!isGlobalMode ? 'checked' : ''} />
        <span>${hasSingleBook ? '✅' : '⚪'} <strong>独立套皮书</strong>：《${esc(singleBook || '待定')}》</span>
      </span>
      ${!hasSingleBook && hasMainBook ? '<button id="tr_tp_new_single_btn" class="tr-btn xs sec" type="button">＋ 新建</button>' : ''}
    </label>`;

  let adoptGroups = [];
  if (hasGlobalBook && (globalStats.cardActive ?? globalStats.active) === 0 && globalStats.dormant > 0) {
    if (Array.isArray(globalStats.adoptGroups)) {
      adoptGroups = globalStats.adoptGroups;
    } else {
      try {
        const gData = await loadWorldbookData(GLOBAL_TAOPI_BOOK);
        adoptGroups = extractGlobalCardGroups(gData?.entries, charName);
      } catch {}
    }
  }
  const adoptRowHtml = (adoptGroups.length > 0)
    ? `<div style="display:flex;align-items:center;gap:5px;margin-top:3px;flex-wrap:wrap;" onclick="event.stopPropagation()">
        <select id="tr_tp_adopt_select" class="tr-select" style="flex:1;min-width:130px;padding:3px 6px;font-size:11.5px;height:auto;">
          ${adoptGroups.map((g) => `<option value="${esc(g.tag)}">${g.recommended ? '⭐ 推荐：' : ''}[${esc(g.tag)}]（${g.count}条）</option>`).join('')}
        </select>
        <button id="tr_tp_adopt_btn" class="tr-btn xs sec" type="button" title="将该旧版分组的条目前缀升级为当前角色卡名并启用">🔗 接管旧版分组</button>
      </div>`
    : '';
  const canUndoAdopt = Boolean(
    hasGlobalBook
    && taopiAdoptSnap
    && taopiAdoptSnap.snapshot
    && taopiAdoptSnap.newTag === sanitizeGlobalCardTag(charName)
  );
  const undoAdoptHtml = canUndoAdopt
    ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:3px;" onclick="event.stopPropagation()">
        <span class="tr-muted" style="font-size:11px;">已将 [${esc(taopiAdoptSnap.oldTag)}] 升级为当前卡分组</span>
        <button id="tr_tp_undo_adopt_btn" class="tr-btn xs warn" type="button" title="撤回刚刚的接管操作，恢复原有旧卡前缀">↩️ 撤回接管</button>
      </div>`
    : '';
  const cardActiveCnt = typeof globalStats.cardActive === 'number' ? globalStats.cardActive : (globalStats.active || 0);
  const userSharedCnt = Math.max(0, (globalStats.active || 0) - cardActiveCnt);
  const sharedUserPart = userSharedCnt > 0 ? ` · 全局共享 user ${userSharedCnt} 条` : '';
  const globalSub = hasGlobalBook
    ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">🔄 动态隔离：共 ${globalStats.total} 条（本卡 ${cardActiveCnt} 条已启用${sharedUserPart} · 其他卡 ${globalStats.dormant} 条已休眠）</div>${adoptRowHtml}${undoAdoptHtml}`
    : '';
  const globalRow = `
    <label style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:7px;border:1px solid ${isGlobalMode ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:${isGlobalMode ? 'var(--tr-accent-soft,var(--tr-card))' : 'var(--tr-card)'};background:${isGlobalMode ? 'color-mix(in srgb,var(--tr-accent) 7%,var(--tr-bg))' : 'var(--tr-card)'};cursor:pointer;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
        <span style="display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;">
          <input type="radio" name="tr_tp_target_mode" value="global" ${isGlobalMode ? 'checked' : ''} />
          <span>${hasGlobalBook ? '✅' : '⚪'} <strong>通用套皮资料库</strong>：《${esc(GLOBAL_TAOPI_BOOK)}》</span>
        </span>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${hasSingleBook && hasGlobalBook ? '<button id="tr_tp_migrate_global_btn" class="tr-btn xs sec" type="button" title="将独立套皮书条目加上卡名前缀迁入通用库">📥 从独立书迁入</button>' : ''}
          ${!hasGlobalBook && hasMainBook ? '<button id="tr_tp_new_global_btn" class="tr-btn xs sec" type="button">＋ 新建</button>' : ''}
        </div>
      </div>
      ${globalSub}
    </label>`;

  const legacyMigrateRow = legacyGlobalBook
    ? `<div id="tr_tp_legacy_migrate_box" style="padding:7px 9px;border-radius:7px;border:1px solid rgba(245,158,11,0.55);border:1px solid color-mix(in srgb,var(--tr-warn) 55%,var(--tr-bd));background:rgba(245,158,11,0.10);background:color-mix(in srgb,var(--tr-warn) 10%,var(--tr-bg));display:flex;flex-direction:column;gap:5px;font-size:11.5px;line-height:1.5;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
          <span>📦 <strong>检测到旧版资料库《${esc(legacyGlobalBook)}》</strong></span>
          <button id="tr_tp_migrate_legacy_btn" class="tr-btn xs warn" type="button">${hasGlobalBook ? '📥 补迁入新版资料库' : '📦 创建新版并迁入旧库'}</button>
        </div>
        <div class="tr-muted" style="font-size:11px;">建议创建新版《${esc(GLOBAL_TAOPI_BOOK)}》并将旧库条目全部无损迁入。迁入不会自动删除旧书，请前往酒馆世界书查看新版内容无误后，再手动删除旧书《${esc(legacyGlobalBook)}》。</div>
      </div>`
    : '';

  const boxBg = (hasMainBook && activeReady)
    ? 'background:rgba(16,185,129,0.10);background:color-mix(in srgb,var(--tr-ok) 10%,var(--tr-bg));border:1px solid rgba(16,185,129,0.45);border:1px solid color-mix(in srgb,var(--tr-ok) 45%,var(--tr-bd));'
    : (hasMainBook ? 'background:var(--tr-bg);border:1px solid var(--tr-bd);' : 'background:rgba(245,158,11,0.12);background:color-mix(in srgb,var(--tr-warn) 12%,var(--tr-bg));border:1px solid rgba(245,158,11,0.45);border:1px solid color-mix(in srgb,var(--tr-warn) 40%,var(--tr-bd));');

  statusBox.innerHTML = `
    <div style="padding:8px 10px;border-radius:8px;${boxBg}display:flex;flex-direction:column;gap:6px;">
      <div>🎭 角色卡：<strong>《${esc(charName)}》</strong><br/>${mainLine}</div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        <div class="tr-muted" style="font-size:11.5px;">选择写入目标（任一已建并勾选即可生成）：</div>
        ${singleRow}
        ${globalRow}
        ${legacyMigrateRow}
      </div>
      ${isGlobalMode ? '<div class="tr-muted" style="font-size:11px;">提示：通用库已自动按 [卡名] 隔离与动态开关；user 条目不带卡名前缀、切卡不禁用且始终排在开始标签后最前，更换不同主角人设时请到酒馆世界书手动关闭不用的 user 条目。</div>' : ''}
      ${!hasMainBook ? '<div class="tr-muted">请先在酒馆为当前角色卡绑定并启用主世界书。</div>' : ''}
    </div>`;

  statusBox.querySelectorAll('input[name="tr_tp_target_mode"]').forEach((r) => {
    r.addEventListener('change', (e) => {
      const nextMode = e.target.value === 'global' ? 'global' : 'single';
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = nextMode;
      }, { fieldGroup: 'workbench' });
      renderTaopiTab(modal);
    });
  });
  statusBox.querySelector('#tr_tp_new_single_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!singleBook) return;
    await ensureWorldbookExists(singleBook, true);
    await autoEnableWorldbookInHost(singleBook).catch(() => {});
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'single';
    }, { fieldGroup: 'workbench' });
    await renderTaopiTab(modal);
    showToast(`✅ 已创建独立套皮书《${singleBook}》`);
  });
  statusBox.querySelector('#tr_tp_new_global_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    await ensureWorldbookExists(GLOBAL_TAOPI_BOOK, true);
    await autoEnableWorldbookInHost(GLOBAL_TAOPI_BOOK).catch(() => {});
    cfg = updateConfig((draft) => {
      draft.taopiTargetMode = 'global';
    }, { fieldGroup: 'workbench' });
    await renderTaopiTab(modal);
    showToast(`✅ 已创建通用套皮资料库《${GLOBAL_TAOPI_BOOK}》`);
  });
  statusBox.querySelector('#tr_tp_migrate_global_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    try {
      const n = await migrateSingleBookToGlobal();
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      showToast(n > 0 ? `✅ 已迁入 ${n} 条到《${GLOBAL_TAOPI_BOOK}》` : '独立书中的条目已全部在通用库中');
    } catch (err) {
      showToast(`迁入失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_migrate_legacy_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    try {
      const res = await migrateLegacyGlobalTaopiBook(legacyGlobalBook);
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      const skipTxt = res.skipped > 0 ? `（跳过 ${res.skipped} 条已存在）` : '';
      showToast(`✅ 已迁入 ${res.migrated} 条到《${res.newBook}》${skipTxt}。请到酒馆世界书核对无误后，再手动删除旧书《${res.legacyBook}》！`);
    } catch (err) {
      showToast(`旧库迁移失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_adopt_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const sel = statusBox.querySelector('#tr_tp_adopt_select');
    const oldTag = sel ? sel.value : '';
    if (!oldTag) return;
    try {
      const res = await adoptGlobalCardGroup(oldTag);
      if (res && res.adopted > 0 && res.snapshot) {
        taopiAdoptSnap = res;
      }
      cfg = updateConfig((draft) => {
        draft.taopiTargetMode = 'global';
      }, { fieldGroup: 'workbench' });
      await renderTaopiTab(modal);
      showToast(res && res.adopted > 0 ? `✅ 已接管 [${oldTag}] 的 ${res.adopted} 条条目并升级为当前卡分组` : '未发现可接管的条目（或当前卡已有同名条目）');
    } catch (err) {
      showToast(`接管失败：${err?.message || err}`, true);
    }
  });
  statusBox.querySelector('#tr_tp_undo_adopt_btn')?.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!taopiAdoptSnap || !taopiAdoptSnap.snapshot) return;
    const oldTag = taopiAdoptSnap.oldTag;
    try {
      await rollbackSnapshot(taopiAdoptSnap.snapshot);
      await syncGlobalTaopiBookActivation();
      taopiAdoptSnap = null;
      await renderTaopiTab(modal);
      showToast(`↩️ 已撤回接管，已恢复为 [${oldTag}]`);
    } catch (err) {
      showToast(`撤回接管失败：${err?.message || err}`, true);
    }
  });

  if (createBtn) {
    createBtn.disabled = !hasMainBook || activeReady;
    createBtn.textContent = activeReady ? '已存在' : '新建';
  }
  if (genBtn) genBtn.disabled = !hasMainBook || !activeReady || Boolean(taopiAbortCtrl);
  const curCardPending = getTaopiPendingForCurrentCard();
  taopiPendingResult = curCardPending;
  const resBox = modal.querySelector('#tr_tp_result_box');
  const doneBox = modal.querySelector('#tr_tp_done_box');
  if (curCardPending && Array.isArray(curCardPending.ops) && curCardPending.ops.length > 0) {
    renderTaopiPendingResultUI(modal, curCardPending);
    if (resBox && (!doneBox || doneBox.style.display === 'none')) resBox.style.display = 'flex';
  } else if (!taopiAbortCtrl && resBox) {
    resBox.style.display = 'none';
  }
}

function renderTaopiPendingResultUI(modal, pending) {
  if (!modal || !pending) return;
  const resList = modal.querySelector('#tr_tp_result_list');
  const resCnt = modal.querySelector('#tr_tp_result_cnt');
  const applyBtn = modal.querySelector('#tr_tp_apply_btn');
  const targetBook = pending.targetBook || '';
  const cleanTargetBook = sanitizeBookName(targetBook);
  const validated = Array.isArray(pending.ops) ? pending.ops : [];
  const st = pending.stats || {};
  const scannedCount = st.scannedCount || 0;
  const pluginSkippedCount = st.pluginSkippedCount || 0;
  const pluginSkippedNames = Array.isArray(st.pluginSkippedNames) ? st.pluginSkippedNames : [];
  const matchedCount = st.matchedCount || 0;
  const unmatchedCount = st.unmatchedCount || 0;
  const skippedExistingCount = st.skippedExistingCount || 0;
  const skippedExisting = Array.isArray(st.skippedExisting) ? st.skippedExisting : [];
  const skippedFanworkCount = st.skippedFanworkCount || 0;
  const skippedFanwork = Array.isArray(st.skippedFanwork) ? st.skippedFanwork : [];
  const skippedMinorCount = st.skippedMinorCount || 0;
  const skippedMinor = Array.isArray(st.skippedMinor) ? st.skippedMinor : [];
  const syncPatchCount = st.syncPatchCount || 0;
  const targetOps = validated.filter((o) => sanitizeBookName(o.book || targetBook) === cleanTargetBook && o.action !== 'delete');
  const unverifiedCount = targetOps.filter((o) => o._taopiMatched && o._atlasChecked && !o._atlasVerified).length;
  const blockingOps = validated.filter((o) => o && (o._hardError || (Array.isArray(o._errors) && o._errors.length > 0)));
  const blockingCount = blockingOps.length;
  const blockingErrorTotal = blockingOps.reduce((sum, o) => sum + (Array.isArray(o._errors) ? o._errors.length : 0), 0) || blockingCount;
  const firstBlockingError = blockingOps.map((o) => (Array.isArray(o._errors) ? o._errors[0] : '')).find(Boolean) || '';
  if (resCnt) {
    const scanPart = `主书有效 ${scannedCount} 条${pluginSkippedCount > 0 ? `（已跳过插件/数据条目 ${pluginSkippedCount} 条）` : ''}`;
    resCnt.textContent = `${scanPart}：✅ 匹配 ${matchedCount}${unverifiedCount > 0 ? `（图鉴未收录 ${unverifiedCount}）` : ''} · ⬜ 留空 ${unmatchedCount} · 🔁 已有跳过 ${skippedExistingCount} · ⏭️ 同人跳过 ${skippedFanworkCount}${skippedMinorCount > 0 ? ` · 🧹 路人跳过 ${skippedMinorCount}` : ''}${syncPatchCount > 0 ? ` · 🔄 同步 ${syncPatchCount}` : ''}${blockingCount > 0 ? ` · ⛔ 校验拦截 ${blockingCount} 项` : ''}`;
  }
  if (applyBtn) {
    applyBtn.style.display = validated.length > 0 ? '' : 'none';
    if (validated.length > 0 && blockingCount > 0) {
      applyBtn.disabled = true;
      applyBtn.textContent = `⛔ 校验未通过，无法应用（${blockingCount} 项）`;
      applyBtn.title = firstBlockingError || '存在校验错误或撞脸冲突，请重新生成后再应用';
      applyBtn.style.opacity = '0.55';
      applyBtn.style.cursor = 'not-allowed';
    } else {
      applyBtn.disabled = false;
      applyBtn.textContent = '✅ 一键应用写入世界书';
      applyBtn.title = '';
      applyBtn.style.opacity = '';
      applyBtn.style.cursor = '';
    }
  }
  if (resList) {
    const cardsHtml = validated.map((op) => {
      const isTargetChar = sanitizeBookName(op.book || targetBook) === cleanTargetBook && op.action !== 'delete';
      const hasTraitWarn = Array.isArray(op._traitConflicts) && op._traitConflicts.length > 0;
      const isUnverified = Boolean(op._taopiMatched && op._atlasChecked && !op._atlasVerified);
      const opErrors = Array.isArray(op._errors) ? op._errors.map((e) => String(e || '').trim()).filter(Boolean) : [];
      const opBlocked = Boolean(op._hardError) || opErrors.length > 0;
      const actLbl = isTargetChar
        ? (op._taopiMatched
            ? (hasTraitWarn
                ? `⚠️ 特征存疑(${esc(op._traitConflicts.join('/'))})`
                : (isUnverified ? '⚠️ 未在图鉴查到（待应用）' : '✅ 精准匹配'))
            : '⬜ 未匹配·留空建档')
        : (op.action === 'delete' ? '删除' : (op.action === 'update' || op.action === 'patch' ? '🔄 同步主书' : '新增'));
      const title = op.comment || (Array.isArray(op.key) ? op.key[0] : '') || '未命名条目';
      const snippet = String(op.content || '').replace(/\s+/g, ' ').slice(0, 72);
      const errHtml = opBlocked
        ? `<div style="margin-top:4px;padding:4px 7px;border-radius:6px;background:rgba(220,38,38,0.08);border:1px solid rgba(220,38,38,0.38);color:#b91c1c;font-size:11px;line-height:1.45;"><strong>⛔ ${op._hardError ? '硬校验拦截' : '校验拦截'}：</strong>${opErrors.length > 0 ? opErrors.map((e) => esc(e)).join('<br/>') : '该操作存在硬性校验错误，禁止应用'}</div>`
        : '';
      return `<div style="padding:6px 8px;border-radius:7px;background:${opBlocked ? 'rgba(220,38,38,0.04)' : 'var(--tr-card)'};border:1px solid ${opBlocked ? 'rgba(220,38,38,0.45)' : 'var(--tr-bd)'};"><strong>• [${actLbl}] ${esc(title)}</strong>${snippet ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(snippet)}...</div>` : ''}${errHtml}</div>`;
    });
    if (skippedExistingCount > 0) {
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:var(--tr-card);border:1px dashed var(--tr-bd);"><strong>🔁 已有套皮跳过（${skippedExistingCount} 个）</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(skippedExisting.join('、'))}</div></div>`);
    }
    if (skippedFanworkCount > 0) {
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:var(--tr-card);border:1px dashed var(--tr-bd);"><strong>⏭️ 原版同人跳过（${skippedFanworkCount} 个）</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(skippedFanwork.join('、'))}</div></div>`);
    }
    if (pluginSkippedCount > 0 || skippedMinorCount > 0) {
      const parts = [];
      if (pluginSkippedCount > 0) {
        const preview = pluginSkippedNames.slice(0, 4).join('、');
        parts.push(`已自动跳过 ${pluginSkippedCount} 条数据库/总结插件数据化条目${preview ? `（如：${preview}${pluginSkippedCount > 4 ? ' 等' : ''}）` : ''}`);
      }
      if (skippedMinorCount > 0) {
        parts.push(`已跳过 ${skippedMinorCount} 个无独立条目的过场路人（${skippedMinor.join('、')}）`);
      }
      cardsHtml.push(`<div style="padding:6px 8px;border-radius:7px;background:rgba(245,158,11,0.08);border:1px solid rgba(217,119,6,0.35);"><strong>🧹 插件数据 / 过场路人已自动跳过</strong><div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(parts.join('；'))}。如需对剧情累计/插件记录的人物进行套皮匹配，请直接前往「🛠️ 策划」输入你的想法或指令。</div></div>`);
    }
    if (blockingCount > 0) {
      cardsHtml.unshift(`<div id="tr_tp_validation_block" style="padding:7px 9px;border-radius:8px;background:rgba(220,38,38,0.08);border:1px solid rgba(220,38,38,0.45);color:#b91c1c;font-size:11.5px;line-height:1.5;"><strong>⛔ 校验未通过，已禁用一键应用（${blockingCount} 项）</strong><div style="margin-top:2px;">${esc(firstBlockingError || '存在硬性校验错误')}${blockingErrorTotal > 1 ? ` 等共 ${blockingErrorTotal} 条错误` : ''}。AI 生成结果不会绕过校验强制写入，请重新生成。</div></div>`);
    }
    resList.innerHTML = cardsHtml.join('');
  }
}

async function runTaopiOneClickGenerate(modal) {
  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const startCardKey = getChatSessionCardKey();
  const startCardName = charName || '原角色卡';
  if (!char || !boundBook) {
    showToast('⚠️ 请先在酒馆中选择已绑定世界书的角色卡', true);
    renderTaopiTab(modal);
    return;
  }
  const targetBook = getActiveTaopiTargetBook();
  const genBtn = modal.querySelector('#tr_tp_gen_btn');
  const stopBtn = modal.querySelector('#tr_tp_stop_btn');
  const progEl = modal.querySelector('#tr_tp_progress_msg');
  const resBox = modal.querySelector('#tr_tp_result_box');
  const resList = modal.querySelector('#tr_tp_result_list');
  const resCnt = modal.querySelector('#tr_tp_result_cnt');
  const doneBox = modal.querySelector('#tr_tp_done_box');

  if (startCardKey) taopiPendingByCard.delete(startCardKey);
  taopiPendingResult = null;
  taopiAppliedSnap = null;
  if (resBox) resBox.style.display = 'none';
  if (doneBox) doneBox.style.display = 'none';

  taopiAbortCtrl = new AbortController();
  if (genBtn) { genBtn.disabled = true; genBtn.textContent = '⏳ 正在匹配生成中...'; }
  if (stopBtn) stopBtn.style.display = 'inline-flex';
  if (progEl) { progEl.style.display = 'block'; progEl.textContent = '① 正在读取当前角色卡与主世界书全部角色...'; }

  try {
    await ensureWorldbookExists(targetBook, true);

    // 构造纯净锁定的套皮专用上下文配置（仅读当前主世界书，防手贱误勾其他书）
    const taopiCfg = {
      ...cfg,
      workMode: 'taopi',
      context: {
        ...cfg.context,
        includeCharCard: true,
        includeSourceBooks: true,
        worldbookSelections: { [boundBook]: { all: true, uids: [] } },
        filterPluginDataEntries: true,
        floorMode: 'none',
      },
      knowledge: {
        ...(cfg.knowledge || {}),
        useModelKnowledge: true,
        useAtlasLive: true,
        useLocalKb: true,
      },
      ui: { ...cfg.ui, targetBookOverride: targetBook },
    };

    const fullCtx = await collectFullContext(taopiCfg);
    if (progEl) progEl.textContent = '② 正在检索《同人图鉴》与知识库，筛选高辨识度同人外貌...';

    const kbCtx = await collectKnowledgeContext(taopiCfg, {
      manualQuery: '',
      sourceEntryNames: fullCtx.sourceEntryNames || [],
      sourceEntries: fullCtx.sourceEntries || [],
      sourceText: fullCtx.text || '',
      existingTargetCtags: fullCtx.existingTargetCtags || [],
      warnNonHumanTags: true,
    });

    if (progEl) progEl.textContent = '③ AI 正在为角色匹配专属同人形象并生成写入方案（请稍候）...';

    const directJsonOverride = [
      '【一键套皮直出协议（最高输出格式优先级，匹配逻辑保持 100% 不变）】',
      '1. 严格保留下方全部套皮匹配逻辑：仅匹配主世界书中有独立人物设定条目的原创角色（严禁把世界观/剧情大段正文里顺口提及、没有独立人物条目的过场路人拎出来建档）、默认跳过 {{user}}、单书去重防撞脸铁律（当前目标书无论是通用资料库还是独立资料库，书内严禁重复角色条目与 ctag 撞脸，已有角色跳过并填入 skipped_existing；通用库与独立库两书独立不互斥，允许跨书重复）、同人角色跳过填入 skipped_fanwork、优先使用《同人图鉴》真实 tag、无匹配按模板三建档、角色条目使用绿灯（constant=false，selective=true），边界标签由世界书创建流程自动建立为蓝灯常驻条目（开标签 order=1998，user 条目 order=1999，闭标签 order=2001），角色条目 order=2000。不再输出额外补充标签栏位；每条「外貌:」必须写死七维锚点（性别气质、体型比例、肤色、发色+具体发型、瞳色+眼型神态、唇色、人物标志性固定特征）防生图飘移；同人皮肤局部特征不符或带强绑定冲突物时，按工作流在「外貌:」内使用英文半角 NAI 正负权重（正权 1::...:: ~ 1.3::...:: 纠偏定型如 1::pink lips::，负权 -0.8~-1.2::英文tag:: 压制冲突，重度锁服/锁色时 ctag 微降至 0.75~0.85），JSON 的 ctag 字段保持纯裸英文标签。',
      '2. 输出格式精简要求：本功能为自动化一键写入，严禁输出任何开场白、人物设定复述、选角分析过程、理由说明或结尾总结！',
      '3. 你的回复第 1 个字符必须直接以 ```json 开头，只输出包含 operations 数组的标准 JSON 补丁代码块，写完立即闭合 ``` 结束。',
    ].join('\n');

    const systemPrompt = [
      `【当前任务环境：${EXT_NAME} · 同人套皮一键匹配】`,
      directJsonOverride,
      '',
      DEFAULT_TAOPI_WORKFLOW,
      '',
      DEFAULT_TAOPI_TEMPLATE,
      '',
      DEFAULT_PROTOCOL_PROMPT,
      '',
      '=== 当前实时上下文 ===',
      fullCtx.text,
      '',
      '=== 同人资料库参考 ===',
      kbCtx.text,
    ].join('\n');

    const jbTp = jbBuildMessages('taopi', 'taopi');
    const messages = [
      ...jbTp.prefix,
      { role: 'system', content: `<task>\n${systemPrompt}\n</task>` },
      { role: 'user', content: '以上套皮匹配逻辑、单书去重防撞脸铁律（两书独立不互斥）、七维形象定死锚点、NAI 正负权重纠偏语法与「零前言废话、第 1 个字符直接输出 ```json 补丁」要求你确认了吗？' },
      { role: 'assistant', content: '已确认：完整执行全部独立角色遍历、单书去重防撞脸、七维形象定死与 NAI 正负权重纠偏逻辑，不写任何分析前言或结尾总结，直接从 ```json 开始输出标准补丁。' },
      { role: 'user', content: `请直接为当前角色卡《${charName}》主世界书《${boundBook}》中有独立人物设定条目的原创角色生成写入《${targetBook}》的套皮 JSON 补丁；严禁把没有独立条目的过场背景路人拎出来建档。若目标库中已有角色被跳过，务必填入 "skipped_existing": ["角色名"]；若原书中有既有同人角色被跳过，填入 "skipped_fanwork": ["角色名"]；若顺口提及的过场路人被跳过，填入 "skipped_minor": ["角色名"]；若所有独立角色均已跳过可返回 "operations": []（不要输出任何前言或解释，直接以 \`\`\`json 开头）。` },
      ...jbTp.suffix,
    ];

    const sendTp = typeof sendModuleChatCompletion === 'function'
      ? (msgs, opts) => sendModuleChatCompletion(cfg, 'taopi', msgs, opts)
      : (msgs, opts) => sendChatCompletion(cfg, msgs, opts);

    let reply = '';
    if (jbTp.toolChannel) {
      const resObj = await sendTp(messages, {
        signal: taopiAbortCtrl.signal,
        tools: [getDisplayStreamTool()],
        returnFull: true,
        source: '选角',
      });
      const sinkCalls = (Array.isArray(resObj?.toolCalls) ? resObj.toolCalls : []).filter((tc) => tc && tc.function && tc.function.name === JB_TOOL_NAME);
      reply = sinkCalls.map((tc) => jbExtractPayload(tc)).filter(Boolean).join('\n\n') || String(resObj?.content || '');
    } else {
      reply = await sendTp(messages, {
        signal: taopiAbortCtrl.signal,
        source: '选角',
      });
    }

    let parsed = parseOperationsFromReply(reply);
    if (!parsed && typeof getLastLlmReasoning === 'function') {
      const rTxt = getLastLlmReasoning();
      if (rTxt) parsed = parseOperationsFromReply(rTxt);
    }
    const ops = Array.isArray(parsed?.operations) ? parsed.operations : [];
    const pluginSkippedCount = Number(fullCtx?.pluginDataSkippedCount || 0);
    const pluginSkippedNames = Array.isArray(fullCtx?.pluginDataSkippedNames) ? fullCtx.pluginDataSkippedNames : [];
    const scannedCount = Number(fullCtx?.scannedSourceEntriesCount || 0);

    const parsedFanwork = Array.isArray(parsed?.skippedFanwork) ? parsed.skippedFanwork : [];
    const parsedExisting = Array.isArray(parsed?.skippedExisting) ? parsed.skippedExisting : [];
    const parsedMinor = Array.isArray(parsed?.skippedMinor) ? parsed.skippedMinor : [];
    const hasValidEmptyResult = Boolean(
      parsed && ops.length === 0 && (parsedFanwork.length > 0 || parsedExisting.length > 0 || parsedMinor.length > 0 || pluginSkippedCount > 0)
    );
    if (ops.length === 0 && !hasValidEmptyResult) {
      throw new Error(`模型返回了 ${String(reply || '').length} 字但未解析到有效 JSON 条目（开头：${String(reply || '').replace(/\s+/g, ' ').slice(0, 80)}...），请重试或更换模型。`);
    }

    if (sanitizeBookName(targetBook) === GLOBAL_TAOPI_BOOK) {
      const cardPrefix = getGlobalCardPrefix(charName);
      const cleanBound = sanitizeBookName(boundBook);
      ops.forEach((op) => {
        if (!op || op.action === 'delete') return;
        const act = String(op.action || 'create').toLowerCase();
        const rawB = sanitizeBookName(op.book || targetBook);
        if (act !== 'patch' && rawB !== cleanBound) {
          op.book = GLOBAL_TAOPI_BOOK;
        }
        const b = sanitizeBookName(op.book || targetBook);
        if (b === GLOBAL_TAOPI_BOOK && isTaopiUserEntry(op)) {
          op.comment = String(op.comment || 'user_主角').replace(/^\[[^\]]+\]\s*/, '').trim();
        } else if (b === GLOBAL_TAOPI_BOOK && !isEntryOwnedByCard(op, charName)) {
          const baseName = String(op.comment || (Array.isArray(op.key) ? op.key[0] : '') || '未命名条目').replace(/^\[[^\]]+\]\s*/, '').trim();
          op.comment = `${cardPrefix}${baseName}`;
        }
      });
    }
    const taopiValRules = {
      enforceUniqueCtag: true,
      warnNonHumanTags: true,
      enforceTopCtagInAppearance: true,
      enforceTopAppearanceTag: true,
      enforceGreenLight: true,
      enforceTraitMatch: true,
      cardName: charName,
      sourceText: fullCtx.text || '',
      sourceEntries: fullCtx.sourceEntries || [],
    };
    // 绝不自动重发请求：单次请求后仅在本地做特征与图鉴核验，并在结果面板展示统计
    const validated = ops.length > 0 ? await validateOperations(ops, targetBook, taopiValRules) : [];

    const cleanTargetBook = sanitizeBookName(targetBook);
    const targetOps = validated.filter((op) => sanitizeBookName(op.book || targetBook) === cleanTargetBook && op.action !== 'delete');
    const generatedCleanNames = new Set(
      targetOps.map((op) => String(op.comment || '').replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase()).filter(Boolean)
    );
    let matchedCount = 0;
    let unmatchedCount = 0;
    for (const op of targetOps) {
      const skinM = String(op.content || '').match(/(?:^|\n)[ \t]*(?:使用的)?套皮角色[ \t]*[:：][ \t]*([^\r\n]+)/);
      const skinVal = skinM ? skinM[1].trim() : '';
      const hasSkin = Boolean(skinVal && !/^(?:无|暂无|留空|未匹配|免套皮|none|null|n\/a|—|-|《》\(\))$/i.test(skinVal));
      if (hasSkin) {
        op._taopiMatched = true;
        matchedCount++;
      } else {
        op._taopiMatched = false;
        unmatchedCount++;
      }
    }

    // 合并 AI 返回的已有跳过名单 + 本地目标库与主书独立条目的交集兜底，避免 AI 忘记填 skipped_existing 导致“以为没读到”
    const skippedExistingSet = new Set(parsedExisting.map((x) => String(x || '').replace(/^\[[^\]]+\]\s*/, '').trim()).filter(Boolean));
    const localExistingNames = Array.isArray(fullCtx?.existingTargetNames) ? fullCtx.existingTargetNames : [];
    const localSourceNames = Array.isArray(fullCtx?.sourceEntryNames) ? fullCtx.sourceEntryNames : [];
    if (localExistingNames.length > 0 && localSourceNames.length > 0) {
      const srcNormList = localSourceNames.map((n) => ({ raw: n, norm: String(n || '').replace(/^\[[^\]]+\]\s*/, '').trim().toLowerCase() }));
      for (const exName of localExistingNames) {
        const exNorm = String(exName || '').trim().toLowerCase();
        if (!exNorm || generatedCleanNames.has(exNorm)) continue;
        const hitSrc = srcNormList.some((s) => s.norm === exNorm || (exNorm.length >= 2 && s.norm.includes(exNorm)));
        if (hitSrc) skippedExistingSet.add(exName);
      }
    }
    const skippedExisting = Array.from(skippedExistingSet);
    const skippedExistingCount = skippedExisting.length;
    const skippedFanwork = parsedFanwork;
    const skippedFanworkCount = skippedFanwork.length;
    const skippedMinor = parsedMinor;
    const skippedMinorCount = skippedMinor.length;
    const totalDetected = targetOps.length + skippedFanworkCount + skippedExistingCount;
    const syncPatchCount = validated.length - targetOps.length;
    const statsInfo = {
      totalDetected,
      matchedCount,
      unmatchedCount,
      skippedExistingCount,
      skippedExisting,
      skippedFanworkCount,
      skippedFanwork,
      skippedMinorCount,
      skippedMinor,
      pluginSkippedCount,
      pluginSkippedNames,
      scannedCount,
      syncPatchCount,
    };

    const nextPending = {
      originCardKey: startCardKey,
      originCardName: startCardName,
      targetBook,
      ops: validated,
      stats: statsInfo,
      summary: parsed?.summary || `共处理 ${totalDetected} 个独立角色：匹配 ${matchedCount}，留空 ${unmatchedCount}，已有跳过 ${skippedExistingCount}，同人跳过 ${skippedFanworkCount}（另已自动跳过插件/数据条目 ${pluginSkippedCount} 条）`,
    };
    if (startCardKey) taopiPendingByCard.set(startCardKey, nextPending);
    const switchedCardDuringTaopi = Boolean(startCardKey && getChatSessionCardKey() !== startCardKey);
    if (switchedCardDuringTaopi) {
      showToast(`✅ 原角色卡「${startCardName}」的选角方案已在后台生成完毕，切回原卡即可一键应用`, false, { duration: 6000 });
    } else {
      taopiPendingResult = nextPending;
      renderTaopiPendingResultUI(modal, nextPending);
      if (resBox) resBox.style.display = 'flex';
      if (progEl) {
        const skipParts = [];
        if (skippedExistingCount > 0) skipParts.push(`已有跳过 ${skippedExistingCount} 个`);
        if (skippedFanworkCount > 0) skipParts.push(`同人跳过 ${skippedFanworkCount} 个`);
        if (pluginSkippedCount > 0) skipParts.push(`插件/数据条目跳过 ${pluginSkippedCount} 条`);
        if (skippedMinorCount > 0) skipParts.push(`过场路人跳过 ${skippedMinorCount} 个`);
        const skipDesc = skipParts.length > 0 ? `（${skipParts.join('，')}）` : '';
        const statLine = validated.length > 0
          ? `本轮新增匹配 ${matchedCount} 个、留空建档 ${unmatchedCount} 个${skipDesc}。插件动态记录的剧情人物已自动作为路人跳过，如需为其套皮或微调留空人物，请前往「🛠️ 策划」直接输入想法或指令。`
          : `主世界书中的独立人物条目已全部处理完毕，本轮无需新增写入${skipDesc}。如需对插件动态记录的剧情人物进行套皮匹配，请前往「🛠️ 策划」直接输入想法或指令。`;
        progEl.textContent = parsed?._truncatedRescued
          ? `⚠️ 模型输出中途被截断，已自动抢救出 ${validated.length} 条条目。${statLine}`
          : `✅ 生成完毕！${statLine}`;
      }
      showToast(validated.length > 0
        ? `✨ 新增匹配 ${matchedCount}，留空 ${unmatchedCount}，已有跳过 ${skippedExistingCount}`
        : `✅ 无需新增（已有跳过 ${skippedExistingCount}，插件条目跳过 ${pluginSkippedCount}）`);
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (/已取消|AbortError/.test(msg)) {
      if (progEl) progEl.textContent = '⏹ 已取消本次生成。';
    } else {
      if (progEl) progEl.textContent = `❌ 生成失败：${msg}`;
      showToast(`生成失败：${msg}`, true);
    }
  } finally {
    taopiAbortCtrl = null;
    if (genBtn) { genBtn.disabled = false; genBtn.textContent = '🪄 开始一键匹配生成'; }
    if (stopBtn) stopBtn.style.display = 'none';
  }
}

function bindTaopiWizardEvents(modal) {
  modal.querySelector('#tr_api_log_card')?.addEventListener('toggle', (e) => {
    if (e.currentTarget?.open) renderApiDiagLogs(modal);
  });
  if (!modal._apiLogBusBound && typeof MKW_EventBus !== 'undefined' && typeof MKW_EventBus.on === 'function') {
    modal._apiLogBusBound = true;
    MKW_EventBus.on('api_log:updated', () => {
      if (modal && modal.isConnected) renderApiDiagLogs(modal);
    });
  }
  modal.querySelector('#tr_api_log_refresh')?.addEventListener('click', () => {
    renderApiDiagLogs(modal);
    showToast('🔄 已刷新诊断日志');
  });
  modal.querySelector('#tr_api_log_clear')?.addEventListener('click', () => {
    clearApiDiagLogs();
    renderApiDiagLogs(modal);
    showToast('🗑 已清空诊断日志');
  });
  modal.querySelector('#tr_api_log_copy')?.addEventListener('click', async () => {
    const logs = getApiDiagLogs();
    if (logs.length === 0) return showToast('当前暂无日志可复制', true);
    const target = logs.find((x) => !x.ok) || logs[0];
    const ok = await copyTextToClipboard(formatApiDiagLogText(target));
    showToast(ok ? '📋 已复制最新诊断日志' : '复制失败', !ok);
  });

  modal.querySelector('#tr_kb_cloud_sync_btn')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_kb_cloud_sync_btn');
    const urlInp = modal.querySelector('#tr_kb_cloud_url');
    const prog = modal.querySelector('#tr_kb_cloud_progress');
    const url = (urlInp?.value || '').trim() || DEFAULT_ATLAS_MANIFEST_URL;
    if (urlInp && !urlInp.value.trim()) urlInp.value = url;
    cfg = updateConfig((draft) => {
      draft.knowledge = { ...(draft.knowledge || {}), cloudManifestUrl: url, useLocalKb: true };
    }, { fieldGroup: 'context' });

    if (btn) { btn.disabled = true; btn.textContent = '⏳ 更新中...'; }
    if (prog) { prog.style.display = 'block'; prog.textContent = '☁️ 正在连接云端分片清单...'; }
    try {
      const res = await syncAtlasFromCloudManifest(url, (msg) => {
        if (prog) prog.textContent = msg;
      });
      const summary = `✅ 云端分片更新完成：${res.count.toLocaleString()} 名角色（下载 ${res.downloaded} 片 / 跳过 ${res.skipped} 片${res.version ? ` · ${res.version}` : ''}）`;
      if (prog) prog.textContent = summary;
      showToast(summary);
      await renderKnowledgeStatus(modal);
    } catch (err) {
      const emsg = `❌ 更新失败：${err?.message || err}`;
      if (prog) prog.textContent = emsg;
      showToast(emsg, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '☁️ 更新云端图鉴库'; }
    }
  });

  modal.querySelector('#tr_tp_rescan_btn')?.addEventListener('click', async () => {
    await renderTaopiTab(modal);
    await renderKnowledgeStatus(modal);
    showToast('🔄 已重新扫描当前角色卡与世界书');
  });

  modal.querySelector('#tr_tp_create_book_btn')?.addEventListener('click', async () => {
    const { char } = getCurrentCharInfo();
    if (!char) return showToast('请先在酒馆中选择一张角色卡', true);
    const targetBook = getActiveTaopiTargetBook();
    if (!targetBook) return showToast('无法生成目标世界书名称', true);
    try {
      await ensureWorldbookExists(targetBook, true);
      if (sanitizeBookName(targetBook) === GLOBAL_TAOPI_BOOK) {
        await syncGlobalTaopiBookActivation().catch(() => {});
      }
      await autoEnableWorldbookInHost(targetBook).catch(() => {});
      await renderTaopiTab(modal);
      showToast(`✅ 已创建套皮世界书《${targetBook}》`);
    } catch (err) {
      showToast(`创建失败：${err?.message || err}`, true);
    }
  });

  modal.querySelector('#tr_tp_gen_btn')?.addEventListener('click', () => {
    runTaopiOneClickGenerate(modal);
  });

  modal.querySelector('#tr_tp_stop_btn')?.addEventListener('click', () => {
    if (taopiAbortCtrl) {
      taopiAbortCtrl.abort();
      taopiAbortCtrl = null;
    }
  });

  modal.querySelector('#tr_tp_apply_btn')?.addEventListener('click', async () => {
    const curCardKeyNow = getChatSessionCardKey();
    const activePending = getTaopiPendingForCurrentCard() || taopiPendingResult;
    if (!activePending || !activePending.ops?.length) return;
    if (activePending.originCardKey && curCardKeyNow && activePending.originCardKey !== curCardKeyNow) {
      showToast(`⚠️ 当前角色卡已切换：该选角方案属于「${activePending.originCardName || '原角色卡'}」→《${activePending.targetBook}》，已拦截写入以防串卡。请切回原卡或重新生成。`, true, { duration: 6000 });
      return;
    }
    const blockingOpsNow = (Array.isArray(activePending.ops) ? activePending.ops : []).filter((op) => op && (op._hardError || (Array.isArray(op._errors) && op._errors.length > 0)));
    if (blockingOpsNow.length > 0) {
      const firstErr = blockingOpsNow.map((op) => (Array.isArray(op._errors) ? op._errors[0] : '')).find(Boolean) || '存在硬性校验错误';
      showToast(`⛔ 选角结果存在 ${blockingOpsNow.length} 项校验拦截，已阻止写入：${firstErr}。请重新生成后再应用。`, true, { duration: 6000 });
      renderTaopiPendingResultUI(modal, activePending);
      return;
    }
    taopiPendingResult = activePending;
    const btn = modal.querySelector('#tr_tp_apply_btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在写入世界书...'; }
    try {
      const { targetBook, ops, summary, stats } = activePending;
      const opsCopy = JSON.parse(JSON.stringify(ops));
      opsCopy.forEach((op) => {
        if (op && !op.book) op.book = targetBook;
      });
      const res = await applyOperationsWithSnapshot(opsCopy, { enforceGreenLight: true, defaultOrder: 2000 }, summary);
      await autoEnableWorldbookInHost(targetBook).catch(() => {});
      const appliedCount = (res?.stats ? (res.stats.created + res.stats.updated + res.stats.patched) : 0) || opsCopy.length;
      taopiAppliedSnap = { snapId: res.snapId, snapshot: res.snapshot, targetBook, count: appliedCount };

      const resBox = modal.querySelector('#tr_tp_result_box');
      const doneBox = modal.querySelector('#tr_tp_done_box');
      const doneMsg = modal.querySelector('#tr_tp_done_msg');
      if (resBox) resBox.style.display = 'none';
      if (doneMsg) {
        const stTxt = stats
          ? `匹配 ${stats.matchedCount} 个，留空 ${stats.unmatchedCount} 个，已有跳过 ${stats.skippedExistingCount || 0} 个，同人跳过 ${stats.skippedFanworkCount || 0} 个${stats.pluginSkippedCount ? `，插件/数据条目跳过 ${stats.pluginSkippedCount} 条` : ''}`
          : `共 ${taopiAppliedSnap.count} 项`;
        doneMsg.textContent = `✅ 已写入《${targetBook}》（${stTxt}）。如需为插件记录的剧情人物套皮或微调留空人物，请切换到「🛠️ 策划」直接输入想法或指令。`;
      }
      if (doneBox) doneBox.style.display = 'flex';
      showToast(`✅ 已写入《${targetBook}》`);
    } catch (err) {
      renderCrashRecoveryBanner(modal);
      showToast(`写入失败：${err?.message || err}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✅ 一键应用写入世界书'; }
    }
  });

  modal.querySelector('#tr_tp_goto_mod_btn')?.addEventListener('click', () => {
    const modTabBtn = modal.querySelector('.tr-tab[data-tab="chat"]');
    if (modTabBtn) modTabBtn.click();
  });

  modal.querySelector('#tr_tp_undo_btn')?.addEventListener('click', async () => {
    if (!taopiAppliedSnap || (!taopiAppliedSnap.snapshot && !taopiAppliedSnap.snapId)) {
      return showToast('没有可撤销的写入记录', true);
    }
    try {
      const snap = taopiAppliedSnap.snapshot || (await getRollbackSnapshotById(taopiAppliedSnap.snapId));
      if (!snap) throw new Error('未找到对应的回滚快照');
      await rollbackSnapshot(snap);
      if (taopiAppliedSnap.snapId) {
        await deleteRollbackSnapshot(taopiAppliedSnap.snapId).catch(() => {});
      }
      taopiAppliedSnap = null;
      const doneBox = modal.querySelector('#tr_tp_done_box');
      const resBox = modal.querySelector('#tr_tp_result_box');
      const progEl = modal.querySelector('#tr_tp_progress_msg');
      if (doneBox) doneBox.style.display = 'none';
      if (resBox && taopiPendingResult?.ops?.length) resBox.style.display = 'flex';
      if (progEl) {
        progEl.style.display = 'block';
        progEl.textContent = '↩️ 已撤销本次写入，可重新点击下方「✅ 一键应用写入世界书」再次应用。';
      }
      showToast('↩️ 已撤销本次套皮写入，可再次应用');
    } catch (err) {
      showToast(`撤销失败：${err?.message || err}`, true);
    }
  });
}
