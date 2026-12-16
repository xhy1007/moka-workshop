// ===== src/modules/workbench/workbenchWorldbookUi.js =====
// 策划页世界书勾选/列表/缓存/预算辅助（重构批次3自 workbench/ui.js 拆出）

let scannedBookNames = [];
let lastSyncedCharKey = null;
const wbEntriesCache = new Map();
const expandedBooks = new Set();
// 工作台世界书展开列表按需渲染（每次 150 行，滚到底部自动续载，UI 与全量渲染一致）
const WB_ENTRY_RENDER_PAGE = 150;
const wbEntryRenderLimits = new Map();
function getWbExpandedVisibleEntries(bName, cached, q) {
  if (!Array.isArray(cached)) return [];
  if (q && !String(bName || '').toLowerCase().includes(q)) {
    return cached.filter((e) =>
      String(e.comment || '').toLowerCase().includes(q)
      || (Array.isArray(e.key) && e.key.some((k) => String(k).toLowerCase().includes(q))),
    );
  }
  return cached;
}
function maybeLoadMoreWbEntries(modal) {
  let changed = false;
  const q = (modal?.querySelector?.('#tr_wb_search')?.value || '').trim().toLowerCase();
  for (const bName of expandedBooks) {
    const cached = wbEntriesCache.get(bName);
    if (!Array.isArray(cached)) continue;
    const all = getWbExpandedVisibleEntries(bName, cached, q);
    const cur = wbEntryRenderLimits.get(bName) || WB_ENTRY_RENDER_PAGE;
    if (cur < all.length) {
      wbEntryRenderLimits.set(bName, Math.min(all.length, cur + WB_ENTRY_RENDER_PAGE));
      changed = true;
    }
  }
  if (changed) renderWorldbookPicker(modal);
}
// 应用/撤回后隐藏页签的刷新脏标记：等切到对应页签再按需渲染，避免后台重建大列表
const _wbPostApplyDirty = { picker: false, pickerNeedsScan: false, expert: false, snapshots: false };
// 世界书条目 Token 聚合缓存（按条目数组身份，写入/刷新后会换新数组自动失效，UI 预算与摘要共用）
const _wbBadgeTokCache = new WeakMap();
const _wbSummaryTokCache = new WeakMap();

function getWbBookBadgeTokenCache(entries, estFn) {
  if (!Array.isArray(entries)) return { allEnabledTok: 0, byKey: new Map() };
  const hit = _wbBadgeTokCache.get(entries);
  if (hit) return hit;
  const byKey = new Map();
  let allEnabledTok = 0;
  for (const en of entries) {
    if (!en) continue;
    const key = String(en.uid ?? en.id ?? '');
    const tok = estFn(en.content || '') + estFn(en.comment || en.name || '');
    byKey.set(key, tok);
    if (en.disable !== true) allEnabledTok += tok;
  }
  const cache = { allEnabledTok, byKey };
  _wbBadgeTokCache.set(entries, cache);
  return cache;
}

function getWbBookSummaryTokenCache(entries) {
  if (!Array.isArray(entries)) return { allEnabledTok: 0, allEnabledCount: 0, byUid: new Map() };
  const hit = _wbSummaryTokCache.get(entries);
  if (hit) return hit;
  const byUid = new Map();
  let allEnabledTok = 0;
  let allEnabledCount = 0;
  for (const en of entries) {
    if (!en) continue;
    const kStr = Array.isArray(en.key) ? en.key.join(', ') : '';
    const tok = estimateTextTokens(`${en.comment || ''} ${kStr} ${en.content || ''}`);
    byUid.set(String(Number(en.uid)), tok);
    if (!en.disable) {
      allEnabledTok += tok;
      allEnabledCount++;
    }
  }
  const cache = { allEnabledTok, allEnabledCount, byUid };
  _wbSummaryTokCache.set(entries, cache);
  return cache;
}

function flushWbPostApplyDirty(modal, tab) {
  if (!modal) return;
  if (tab === 'chat') {
    if (_wbPostApplyDirty.expert) {
      _wbPostApplyDirty.expert = false;
      try { renderExpertCardPicker(modal); } catch {}
    }
    if (_wbPostApplyDirty.picker) {
      const needScan = _wbPostApplyDirty.pickerNeedsScan;
      _wbPostApplyDirty.picker = false;
      _wbPostApplyDirty.pickerNeedsScan = false;
      try {
        if (needScan) scanAllWorldbooks(modal, false);
        else renderWorldbookPicker(modal);
      } catch {}
    }
  } else if (tab === 'settings') {
    if (_wbPostApplyDirty.snapshots) {
      _wbPostApplyDirty.snapshots = false;
      try { renderSnapshotList(modal); } catch {}
    }
  }
}

function ensureWbSelectionsObj(targetCfg = cfg) {
  if (!targetCfg.context || typeof targetCfg.context !== 'object') targetCfg.context = {};
  if (!targetCfg.context.worldbookSelections || typeof targetCfg.context.worldbookSelections !== 'object') {
    targetCfg.context.worldbookSelections = {};
    const { boundBook } = getCurrentCharInfo();
    if (boundBook) {
      targetCfg.context.worldbookSelections[boundBook] = { all: true, uids: [] };
    }
  }
  return targetCfg.context.worldbookSelections;
}

async function scanAllWorldbooks(modal, notify = false) {
  const names = await listWorldbookNames();
  const prevScanned = scannedBookNames.slice();
  const nextScanned = Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const namesChanged = prevScanned.length !== nextScanned.length || prevScanned.some((n, i) => n !== nextScanned[i]);
  scannedBookNames = nextScanned;
  let needPickerRender = Boolean(notify || namesChanged);
  const { name: charName, char, boundBook } = getCurrentCharInfo();
  const curCharKey = `${charName || ''}::${boundBook || ''}`;
  if (!char) {
    lastSyncedCharKey = '';
    cfg = updateConfig((draft) => {
      if (!draft.context || typeof draft.context !== 'object') draft.context = {};
      draft.context.worldbookSelections = {};
    }, { fieldGroup: 'context' });
    renderWorldbookPicker(modal);
    if (notify) showToast('⚠️ 当前未选择角色卡，已取消勾选所有世界书');
    return;
  }

  // 首次打开或切换了角色卡时，仅默认勾选当前角色卡自身绑定的世界书（避免残留上一张卡的勾选）
  const wasFirstSyncForSession = lastSyncedCharKey === null || lastSyncedCharKey !== curCharKey;
  if (cfg.context.worldbookSelections === null || wasFirstSyncForSession) {
    const shouldResetForChar = cfg.context.worldbookSelections === null || (lastSyncedCharKey !== null && lastSyncedCharKey !== curCharKey);
    lastSyncedCharKey = curCharKey;
    if (shouldResetForChar) {
      const nextSel = {};
      if (boundBook && scannedBookNames.includes(boundBook)) {
        nextSel[boundBook] = { all: true, uids: [] };
      }
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.worldbookSelections = nextSel;
      }, { fieldGroup: 'context' });
      needPickerRender = true;
    }
  }

  // 清理已不存在的世界书勾选残留（例如还没创建或已被删除的书）
  if (cfg.context.worldbookSelections && typeof cfg.context.worldbookSelections === 'object' && scannedBookNames.length > 0) {
    let pruned = false;
    for (const k of Object.keys(cfg.context.worldbookSelections)) {
      if (!scannedBookNames.includes(k)) {
        delete cfg.context.worldbookSelections[k];
        pruned = true;
      }
    }
    // 仅在首次加载或切换角色卡时，若勾选里全是别的卡的书且不包含当前绑定书，才重置为当前绑定书（切换页签回改卡时不覆盖用户手动勾选）
    if (wasFirstSyncForSession && !notify && Object.keys(cfg.context.worldbookSelections).length > 0 && boundBook && !cfg.context.worldbookSelections[boundBook]) {
      cfg.context.worldbookSelections = {};
      if (scannedBookNames.includes(boundBook)) {
        cfg.context.worldbookSelections[boundBook] = { all: true, uids: [] };
      }
      pruned = true;
    }
    if (pruned) {
      const nextSel = { ...cfg.context.worldbookSelections };
      cfg = updateConfig((draft) => {
        if (!draft.context || typeof draft.context !== 'object') draft.context = {};
        draft.context.worldbookSelections = nextSel;
      }, { fieldGroup: 'context' });
      needPickerRender = true;
    }
  }

  const wbListEl = modal?.querySelector?.('#tr_wb_list');
  if (needPickerRender || !wbListEl || !wbListEl.querySelector('.tr-wb-item')) {
    renderWorldbookPicker(modal);
  } else {
    // 书目列表/勾选未变：只补一次缺失的 Token 数据并同步摘要，避免重绘已展开的千条条目树
    hydrateSelectedBooksForTokens(modal);
    syncWorldbookSummaryDom(modal);
  }
  if (notify) showToast(`📚 已扫描到 ${scannedBookNames.length} 本世界书`);
}

const wbLoadingTokenSet = new Set();
function hydrateSelectedBooksForTokens(modal) {
  const sel = cfg.context.worldbookSelections || {};
  const missing = [];
  for (const [bName, s] of Object.entries(sel)) {
    if (!s) continue;
    if (!s.all && (!Array.isArray(s.uids) || s.uids.length === 0)) continue;
    if (!wbEntriesCache.has(bName) && !wbLoadingTokenSet.has(bName)) {
      missing.push(bName);
    }
  }
  if (missing.length === 0) return;
  missing.forEach((b) => wbLoadingTokenSet.add(b));
  Promise.all(missing.map(async (bName) => {
    try {
      const data = await loadWorldbookData(bName);
      const arr = sortEntriesInHostOrder(data.entries);
      wbEntriesCache.set(bName, arr);
    } catch {
      wbEntriesCache.set(bName, []);
    } finally {
      wbLoadingTokenSet.delete(bName);
    }
  })).then(() => {
    const needFullRender = missing.some((b) => expandedBooks.has(b));
    if (needFullRender) {
      renderWorldbookPicker(modal);
    } else {
      syncWorldbookSummaryDom(modal);
      missing.forEach((b) => syncWorldbookItemDom(modal, b, false));
    }
    updateWbBudgetBadge(modal);
  });
}

function computeWorldbookBadgeText(bName, s, cached) {
  const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  if (isChecked) {
    if (s.all) {
      return cached ? `全选 ${cached.filter((e) => !e.disable).length}/${cached.length}` : '默认全选';
    }
    return `已选 ${s.uids.length}${cached ? `/${cached.length}` : ''}条`;
  }
  return cached ? `${cached.length}条` : '';
}

function syncWorldbookSummaryDom(modal) {
  const statEl = modal.querySelector('#tr_wb_stat');
  const sumEl = modal.querySelector('#tr_wb_summary');
  const selSummary = getSelectedSummaryText();
  if (sumEl) sumEl.textContent = `📚 世界书勾选（${selSummary}）`;
  if (statEl) statEl.textContent = `共 ${scannedBookNames.length} 本 · ${selSummary}`;
}

function syncWorldbookItemDom(modal, bName, syncEntries = true) {
  const listEl = modal.querySelector('#tr_wb_list');
  if (!listEl) return;
  const selMap = cfg.context.worldbookSelections || {};
  const s = selMap[bName];
  const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  const cached = wbEntriesCache.get(bName);
  const badgeText = computeWorldbookBadgeText(bName, s, cached);

  const items = listEl.querySelectorAll('.tr-wb-item');
  let itemEl = null;
  for (const el of items) {
    if (el.getAttribute('data-book') === bName) {
      itemEl = el;
      break;
    }
  }
  if (itemEl) {
    itemEl.classList.toggle('checked', isChecked);
    const bookChk = itemEl.querySelector('.tr-wb-book-chk');
    if (bookChk) bookChk.checked = isChecked;
    const badgeEl = itemEl.querySelector('.tr-wb-badge');
    if (badgeEl) {
      badgeEl.textContent = badgeText;
      badgeEl.style.display = badgeText ? '' : 'none';
      badgeEl.classList.toggle('ok', isChecked);
    }
    if (syncEntries && cached) {
      const uidSet = new Set((s && Array.isArray(s.uids)) ? s.uids.map(Number) : []);
      const entryByUid = new Map(cached.map((e) => [Number(e.uid), e]));
      itemEl.querySelectorAll('.tr-wb-entry-chk').forEach((chk) => {
        const uid = Number(chk.getAttribute('data-uid'));
        const ent = entryByUid.get(uid);
        const entryChecked = Boolean(s && (s.all ? !(ent && ent.disable) : uidSet.has(uid)));
        if (chk.checked !== entryChecked) chk.checked = entryChecked;
      });
    }
  }

  hydrateSelectedBooksForTokens(modal);
  syncWorldbookSummaryDom(modal);
}

function getSelectedSummaryText() {
  const sel = cfg.context.worldbookSelections || {};
  let bookCnt = 0;
  let totalEntries = 0;
  let totalTokens = 0;
  let hasLoading = false;
  for (const [bName, s] of Object.entries(sel)) {
    if (!s) continue;
    if (!s.all && (!Array.isArray(s.uids) || s.uids.length === 0)) continue;
    bookCnt++;
    const cached = wbEntriesCache.get(bName);
    if (!cached) {
      hasLoading = true;
      continue;
    }
    const tokCache = getWbBookSummaryTokenCache(cached);
    if (s.all) {
      totalEntries += tokCache.allEnabledCount;
      totalTokens += tokCache.allEnabledTok;
    } else {
      const uSet = new Set(s.uids.map(Number));
      for (const e of cached) {
        if (!e || !uSet.has(Number(e.uid))) continue;
        totalEntries += 1;
        totalTokens += tokCache.byUid.get(String(Number(e.uid))) || 0;
      }
    }
  }
  if (bookCnt === 0) return '未勾选世界书 · 约0 token';
  const tokStr = hasLoading ? '计算token中...' : `约${formatTokenCount(totalTokens)} token`;
  return `已选 ${bookCnt} 本${!hasLoading ? `(${totalEntries}条)` : ''} · ${tokStr}`;
}

function renderWorldbookPicker(modal) {
  const listEl = modal.querySelector('#tr_wb_list');
  if (!listEl) return;
  const prevListScrollTop = listEl.scrollTop || 0;
  const outerTrBody = modal.querySelector('.tr-body');
  const prevOuterScrollTop = outerTrBody ? (outerTrBody.scrollTop || 0) : 0;

  const selMap = cfg.context.worldbookSelections || {};
  const { boundBook } = getCurrentCharInfo();
  const q = (modal.querySelector('#tr_wb_search')?.value || '').trim().toLowerCase();

  hydrateSelectedBooksForTokens(modal);
  syncWorldbookSummaryDom(modal);

  if (scannedBookNames.length === 0) {
    listEl.innerHTML = '<div class="tr-muted" style="padding:6px;">点击「🔄 扫描」列出所有世界书。</div>';
    return;
  }

  const matchedBooks = scannedBookNames.filter((bName) => {
    if (!q) return true;
    if (bName.toLowerCase().includes(q)) return true;
    const entries = wbEntriesCache.get(bName);
    if (entries) {
      return entries.some((e) =>
        String(e.comment || '').toLowerCase().includes(q)
        || (Array.isArray(e.key) && e.key.some((k) => String(k).toLowerCase().includes(q))),
      );
    }
    return false;
  });

  // 排序优先级：当前绑定书置顶 -> 已勾选的世界书置顶 -> 其余按名称排序
  const isBookSelected = (name) => {
    const s = selMap[name];
    return Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
  };
  matchedBooks.sort((a, b) => {
    if ((a === boundBook) !== (b === boundBook)) return a === boundBook ? -1 : 1;
    const aSel = isBookSelected(a);
    const bSel = isBookSelected(b);
    if (aSel !== bSel) return aSel ? -1 : 1;
    return a.localeCompare(b, 'zh-CN');
  });

  if (matchedBooks.length === 0) {
    listEl.innerHTML = '<div class="tr-muted" style="padding:6px;">没有匹配该搜索词的世界书或条目。</div>';
    return;
  }

  listEl.innerHTML = matchedBooks.map((bName) => {
    const s = selMap[bName];
    const isChecked = Boolean(s && (s.all || (Array.isArray(s.uids) && s.uids.length > 0)));
    const isExp = expandedBooks.has(bName);
    const cached = wbEntriesCache.get(bName);
    const badge = computeWorldbookBadgeText(bName, s, cached);

    let entriesHtml = '';
    if (isExp) {
      if (!cached) {
        entriesHtml = '<div class="tr-wb-entries"><div class="tr-muted" style="font-size:11px;">正在加载条目...</div></div>';
      } else if (cached.length === 0) {
        entriesHtml = '<div class="tr-wb-entries"><div class="tr-muted" style="font-size:11px;">该世界书为空（0 条目）</div></div>';
      } else {
        const uidSet = new Set((s && Array.isArray(s.uids)) ? s.uids.map(Number) : []);
        const allVisibleEntries = getWbExpandedVisibleEntries(bName, cached, q);
        const entryLimit = wbEntryRenderLimits.get(bName) || WB_ENTRY_RENDER_PAGE;
        const visibleEntries = allVisibleEntries.length > entryLimit
          ? allVisibleEntries.slice(0, entryLimit)
          : allVisibleEntries;

        const rowsHtml = visibleEntries.map((e, idx) => {
          const entryChecked = Boolean(s && (s.all ? !e.disable : uidSet.has(Number(e.uid))));
          const keysPreview = Array.isArray(e.key) && e.key.length > 0 ? e.key.slice(0, 4).join(' / ') : '无关键词';
          const len = String(e.content || '').length;
          const titleTip = `${e.comment || '未命名条目'} | 词：${keysPreview} | ${len}字`;
          return `
            <div class="tr-wb-entry-row ${e.disable ? 'disabled' : ''}" title="${esc(titleTip)}">
              <label class="tr-wb-entry-lbl">
                <input type="checkbox" class="tr-wb-entry-chk" data-book="${esc(bName)}" data-uid="${Number(e.uid)}" ${entryChecked ? 'checked' : ''} />
                <span class="tr-wb-entry-idx">${idx + 1}.</span>
                <span class="tr-wb-entry-title">${esc(e.comment || '未命名条目')}${e.disable ? ' <span class="tr-wb-off-tag">已禁用</span>' : ''}</span>
              </label>
              <span class="tr-wb-entry-len">${len}字</span>
              <button type="button" class="tr-btn xs sec tr-wb-edit-btn" data-book="${esc(bName)}" data-uid="${Number(e.uid)}" title="查看与编辑正文">✏️</button>
            </div>`;
        }).join('');

        entriesHtml = `
          <div class="tr-wb-entries">
            <div class="tr-wb-entries-bar">
              <span class="tr-muted" style="font-size:10.5px;">共 ${cached.length} 条</span>
              <div style="display:flex;gap:4px;">
                <button type="button" class="tr-btn xs sec tr-wb-all-btn" data-book="${esc(bName)}" style="padding:1px 6px;font-size:10.5px;">全选</button>
                <button type="button" class="tr-btn xs sec tr-wb-none-btn" data-book="${esc(bName)}" style="padding:1px 6px;font-size:10.5px;">清空</button>
              </div>
            </div>
            ${rowsHtml || '<div class="tr-muted" style="font-size:11px;">无匹配条目</div>'}
          </div>`;
      }
    }

    return `
      <div class="tr-wb-item ${isChecked ? 'checked' : ''}" data-book="${esc(bName)}">
        <div class="tr-wb-head">
          <label class="tr-wb-head-left" style="cursor:pointer;">
            <input type="checkbox" class="tr-wb-book-chk" data-book="${esc(bName)}" ${isChecked ? 'checked' : ''} />
            <span class="tr-wb-name" title="${esc(bName)}">${bName === boundBook ? '📌 ' : ''}${esc(bName)}</span>
          </label>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
            <span class="tr-pill tr-wb-badge ${isChecked ? 'ok' : ''}" style="${badge ? '' : 'display:none;'}">${esc(badge)}</span>
            <button type="button" class="tr-btn xs sec tr-wb-exp-btn" data-book="${esc(bName)}">${isExp ? '收起▴' : '展开▾'}</button>
          </div>
        </div>
        ${entriesHtml}
      </div>`;
  }).join('');

  listEl.querySelectorAll('.tr-wb-book-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const bName = e.target.getAttribute('data-book');
      const isChecked = e.target.checked;
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        if (isChecked) sel[bName] = { all: true, uids: [] };
        else delete sel[bName];
      }, { fieldGroup: 'context' });
      renderWorldbookPicker(modal);
      updateWbBudgetBadge(modal);
    });
  });

  listEl.querySelectorAll('.tr-wb-exp-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const bName = btn.getAttribute('data-book');
      if (expandedBooks.has(bName)) {
        expandedBooks.delete(bName);
        wbEntryRenderLimits.delete(bName);
        renderWorldbookPicker(modal);
        return;
      }
      expandedBooks.add(bName);
      wbEntryRenderLimits.set(bName, WB_ENTRY_RENDER_PAGE);
      renderWorldbookPicker(modal);
      if (!wbEntriesCache.has(bName)) {
        try {
          const data = await loadWorldbookData(bName);
          const arr = sortEntriesInHostOrder(data.entries);
          wbEntriesCache.set(bName, arr);
        } catch {
          wbEntriesCache.set(bName, []);
        }
        renderWorldbookPicker(modal);
      }
    });
  });

  listEl.querySelectorAll('.tr-wb-edit-btn').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const bName = btn.getAttribute('data-book');
      const uid = Number(btn.getAttribute('data-uid'));
      if (typeof modal._openWbEntryEditor === 'function') {
        modal._openWbEntryEditor(bName, uid);
      }
    });
  });

  listEl.querySelectorAll('.tr-wb-entry-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const bName = e.target.getAttribute('data-book');
      const uid = Number(e.target.getAttribute('data-uid'));
      const cached = wbEntriesCache.get(bName) || [];
      const isChecked = e.target.checked;
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        const cur = sel[bName];
        let uidSet;
        if (!cur) uidSet = new Set();
        else if (cur.all) uidSet = new Set(cached.filter((x) => !x.disable).map((x) => Number(x.uid)));
        else uidSet = new Set((cur.uids || []).map(Number));

        if (isChecked) uidSet.add(uid);
        else uidSet.delete(uid);

        if (uidSet.size === 0) {
          delete sel[bName];
        } else {
          const enabledUids = cached.filter((x) => !x.disable).map((x) => Number(x.uid));
          const isExactAllEnabled = enabledUids.length > 0
            && uidSet.size === enabledUids.length
            && enabledUids.every((u) => uidSet.has(u));
          sel[bName] = isExactAllEnabled
            ? { all: true, uids: [] }
            : { all: false, uids: Array.from(uidSet).sort((a, b) => a - b) };
        }
      }, { fieldGroup: 'context' });
      // 原地更新父级世界书勾选状态、徽章与统计，不重绘 DOM，彻底杜绝勾选底部条目跳回顶部
      syncWorldbookItemDom(modal, bName, false);
      updateWbBudgetBadge(modal);
    });
  });

  listEl.querySelectorAll('.tr-wb-all-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bName = btn.getAttribute('data-book');
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        sel[bName] = { all: true, uids: [] };
      }, { fieldGroup: 'context' });
      syncWorldbookItemDom(modal, bName, true);
      updateWbBudgetBadge(modal);
    });
  });
  listEl.querySelectorAll('.tr-wb-none-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bName = btn.getAttribute('data-book');
      cfg = updateConfig((draft) => {
        const sel = ensureWbSelectionsObj(draft);
        delete sel[bName];
      }, { fieldGroup: 'context' });
      syncWorldbookItemDom(modal, bName, true);
      updateWbBudgetBadge(modal);
    });
  });

  const restoreWbScroll = () => {
    if (prevListScrollTop > 0) listEl.scrollTop = prevListScrollTop;
    if (outerTrBody && prevOuterScrollTop > 0) outerTrBody.scrollTop = prevOuterScrollTop;
  };
  restoreWbScroll();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreWbScroll);
}

function patchExpandedWbBookRows(modal, bName, delta) {
  try {
    if (!delta) return false;
    if (Array.isArray(delta.createdUids) && delta.createdUids.length > 0) return false;
    const modifiedUids = Object.keys(delta.modified || {});
    if (modifiedUids.length === 0) return true;
    const q = (modal.querySelector('#tr_wb_search')?.value || '').trim();
    if (q) return false;
    const listEl = modal.querySelector('#tr_wb_list');
    if (!listEl) return false;
    let itemEl = null;
    for (const el of listEl.querySelectorAll('.tr-wb-item')) {
      if (el.getAttribute('data-book') === bName) { itemEl = el; break; }
    }
    if (!itemEl) return false;
    const entriesEl = itemEl.querySelector('.tr-wb-entries');
    if (!entriesEl) return false;
    const cached = wbEntriesCache.get(bName);
    if (!Array.isArray(cached)) return false;
    const entryByUid = new Map(cached.map((en) => [String(en.uid), en]));
    const sel = cfg?.context?.worldbookSelections?.[bName];
    const uidSet = new Set((sel && Array.isArray(sel.uids)) ? sel.uids.map(Number) : []);
    const chks = Array.from(entriesEl.querySelectorAll('.tr-wb-entry-chk'));
    for (const uid of modifiedUids) {
      const nextEnt = entryByUid.get(String(uid));
      if (!nextEnt) return false; // 条目被删除 → 交给整块重绘保持序号正确
      const old = delta.modified[uid] || {};
      if (nextEnt.displayIndex !== old.displayIndex || nextEnt.order !== old.order) return false;
      const chk = chks.find((c) => String(c.getAttribute('data-uid')) === String(uid));
      if (!chk) return false; // 新条目/被搜索过滤/未渲染 → 交给整块重绘
      let row = chk;
      while (row && !(row.classList && row.classList.contains('tr-wb-entry-row'))) row = row.parentNode;
      if (!row) return false;
      const keysPreview = Array.isArray(nextEnt.key) && nextEnt.key.length > 0 ? nextEnt.key.slice(0, 4).join(' / ') : '无关键词';
      const len = String(nextEnt.content || '').length;
      const titleTip = `${nextEnt.comment || '未命名条目'} | 词：${keysPreview} | ${len}字`;
      row.setAttribute('title', titleTip);
      row.classList.toggle('disabled', Boolean(nextEnt.disable));
      const titleEl = row.querySelector('.tr-wb-entry-title');
      if (titleEl) {
        titleEl.innerHTML = `${esc(nextEnt.comment || '未命名条目')}${nextEnt.disable ? ' <span class="tr-wb-off-tag">已禁用</span>' : ''}`;
      }
      const lenEl = row.querySelector('.tr-wb-entry-len');
      if (lenEl) lenEl.textContent = `${len}字`;
      const entryChecked = Boolean(sel && (sel.all ? !nextEnt.disable : uidSet.has(Number(nextEnt.uid))));
      if (chk.checked !== entryChecked) chk.checked = entryChecked;
    }
    return true;
  } catch {
    return false;
  }
}

function refreshWorkbenchWbPickerAfterApply(modal, bookNames, opts = {}) {
  try {
    if (!modal) return;
    const names = Array.from(new Set((bookNames || []).map((b) => (
      typeof sanitizeBookName === 'function' ? sanitizeBookName(b) : String(b || '').trim()
    )).filter(Boolean)));
    if (names.length === 0) return;
    const listEl = modal.querySelector('#tr_wb_list');
    if (!listEl) return;
    const itemExists = (bName) => {
      const items = listEl.querySelectorAll('.tr-wb-item');
      for (const el of items) {
        if (el.getAttribute('data-book') === bName) return true;
      }
      return false;
    };
    const existingNames = names.filter(itemExists);
    if (existingNames.length === 0) {
      _wbPostApplyDirty.picker = true;
      return;
    }
    const deltas = opts && opts.deltas && typeof opts.deltas === 'object' ? opts.deltas : null;
    let needsFullRender = false;
    for (const bName of existingNames) {
      if (!expandedBooks.has(bName)) continue;
      if (!deltas || !patchExpandedWbBookRows(modal, bName, deltas[bName])) {
        needsFullRender = true;
        break;
      }
    }
    if (needsFullRender) {
      renderWorldbookPicker(modal);
      updateWbBudgetBadge(modal);
      return;
    }
    for (const bName of existingNames) {
      syncWorldbookItemDom(modal, bName, false);
    }
    syncWorldbookSummaryDom(modal);
    updateWbBudgetBadge(modal);
  } catch {}
}
