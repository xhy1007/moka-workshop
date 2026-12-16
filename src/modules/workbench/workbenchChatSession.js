// ===== src/modules/workbench/workbenchChatSession.js =====
// 策划页聊天会话持久化/切卡同步/待处理结果/自动封存（重构批次4自 workbench/ui.js 拆出）

function _computeWbChatPersistSig(cardKey, hist, sum) {
  const list = Array.isArray(hist) ? hist : [];
  const sStr = String(sum || '');
  let acc = `${cardKey || ''}::${sStr.length}:${_mkwFastStrHash(sStr)}::${list.length}`;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) { acc += '|0'; continue; }
    const mc = String(m.content || '');
    const attSig = Array.isArray(m.attachments) && m.attachments.length > 0
      ? m.attachments.map((a) => `${a?.muted ? 1 : 0}${a?.forceWake ? 1 : 0}`).join('')
      : '';
    acc += `|${m.role || ''}:${m.ts || m.timestamp || 0}:${mc.length}:${_mkwFastStrHash(mc)}:${m.isError ? 1 : 0}:${m.archivedInSummary ? 1 : 0}:${m.appliedSnapshot?.id || ''}:${m.parsedOps ? 1 : 0}:${attSig}`;
  }
  return acc;
}

function getChatSessionCardKey() {
  const { name, char, boundBook } = getCurrentCharInfo();
  return String(char?.avatar || name || boundBook || '__global_unassigned__').trim();
}

function schedulePersistChatSession() {
  if (!chatSessionLoaded || !activeChatCardKey || currentAbortCtrl) return;
  const nextSig = _computeWbChatPersistSig(activeChatCardKey, chatHistory, chatSummary);
  if (nextSig === _lastPersistedWbChatSig) return;
  if (chatSaveTimer) clearTimeout(chatSaveTimer);
  chatSaveTimer = setTimeout(() => {
    chatSaveTimer = null;
    if (!chatSessionLoaded || !activeChatCardKey || currentAbortCtrl) return;
    const commitSig = _computeWbChatPersistSig(activeChatCardKey, chatHistory, chatSummary);
    if (commitSig === _lastPersistedWbChatSig) return;
    _lastPersistedWbChatSig = commitSig;
    saveCardChatSession(activeChatCardKey, chatHistory, chatSummary).catch((err) => storageWarning('schedulePersistChatSession', err));
  }, 80);
}

function getCardScopedDraftKey(cardKey) {
  const ck = String(cardKey || activeChatCardKey || getChatSessionCardKey() || '__global__');
  return `card_mod_chat::${ck}`;
}

function resetWbClearConfirm() {
  try { if (typeof _resetWbClearConfirmFn === 'function') _resetWbClearConfirmFn(); } catch {}
}

async function syncCardChatSession(modal, opts = {}) {
  const nextKey = getChatSessionCardKey();
  if (chatSessionLoaded && activeChatCardKey === nextKey) return;
  const prevKey = activeChatCardKey;
  resetWbClearConfirm();
  // 按卡键隔离未发送草稿：切卡前先保存旧卡草稿
  try {
    const inp = modal?.querySelector?.('#tr_user_input');
    if (inp && prevKey && typeof MKW_DraftStore !== 'undefined') {
      MKW_DraftStore.set(getCardScopedDraftKey(prevKey), inp.value);
    }
  } catch (err) { storageWarning('syncCardChatSession', err); }
  if (chatSessionLoaded && prevKey) {
    const snapHist = currentAbortCtrl
      ? chatHistory.filter((m, idx) => !(idx === chatHistory.length - 1 && m?.role === 'assistant' && m?.content === '正在接收回复...'))
      : chatHistory;
    await saveCardChatSession(prevKey, snapHist, chatSummary).catch((err) => storageWarning('syncCardChatSession', err));
  }
  activeChatCardKey = nextKey;
  chatSessionLoaded = false;
  // 切卡后恢复新卡专属草稿（无草稿则清空输入框，防止把甲卡草稿误发到乙卡）
  try {
    const inp = modal?.querySelector?.('#tr_user_input');
    if (inp && typeof MKW_DraftStore !== 'undefined') {
      const nextDraft = MKW_DraftStore.get(getCardScopedDraftKey(nextKey));
      inp.value = nextDraft || '';
    }
  } catch (err) { storageWarning('syncCardChatSession', err); }
  const loaded = await loadCardChatSession(nextKey).catch(() => ({ history: [], summary: '', archivedHistory: [] }));
  if (activeChatCardKey !== nextKey) return;
  const archivedHistory = Array.isArray(loaded.archivedHistory) ? loaded.archivedHistory : [];
  const activeHistory = Array.isArray(loaded.history) ? loaded.history : [];
  chatHistory = archivedHistory.concat(activeHistory);
  chatSummary = String(loaded.summary || '');
  _lastPersistedWbChatSig = _computeWbChatPersistSig(nextKey, chatHistory, chatSummary);
  chatSessionLoaded = true;
  _diagRefreshPending = true;
  markModalDirty();
  autoSealOriginBackupIfNeeded(modal);
  if (!opts || !opts.skipRender) renderChatLog(modal);
}

function getTaopiPendingForCurrentCard() {
  const curKey = getChatSessionCardKey();
  if (curKey && taopiPendingByCard.has(curKey)) {
    return taopiPendingByCard.get(curKey) || null;
  }
  if (taopiPendingResult && (!taopiPendingResult.originCardKey || !curKey || taopiPendingResult.originCardKey === curKey)) {
    return taopiPendingResult;
  }
  return null;
}

async function autoSealOriginBackupIfNeeded(modal) {
  let cardKey = '';
  try {
    const info = inspectCurrentCharacterCard();
    if (!info.available) return;
    cardKey = String(info.avatar || info.name || '').trim();
    if (!cardKey || autoSealedAvatars.has(cardKey) || autoSealingAvatars.has(cardKey)) return;
    autoSealingAvatars.add(cardKey);
    const hasExisting = typeof hasOriginBackupByAvatar === 'function'
      ? await hasOriginBackupByAvatar(cardKey)
      : Boolean(await getOriginBackupByAvatar(cardKey));
    if (hasExisting) {
      autoSealedAvatars.add(cardKey);
      return;
    }
    const allBooks = collectAllCheckedAndTouchedBooks(info.boundBook ? [info.boundBook] : []);
    await createOriginBackupForCurrentCard(allBooks, `${info.name} · 切换/首次自动封存`);
    autoSealedAvatars.add(cardKey);
    const targetModal = modal || getTopWin().document.getElementById(MODAL_ID);
    const activePaneNow = targetModal?.querySelector('.tr-pane.active')?.getAttribute('data-pane') || '';
    if (targetModal && activePaneNow === 'settings') renderOriginBackupsList(targetModal);
  } catch (err) {
    console.warn('[幕后工坊] 自动封存原始元文件跳过:', err);
  } finally {
    if (cardKey) autoSealingAvatars.delete(cardKey);
  }
}
