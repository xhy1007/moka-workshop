// ===== src/modules/workbench/workbenchPanels.js =====
// 策划页设置/复盘/快照/原始封存/选角向导面板（重构批次3自 workbench/ui.js 拆出）

function openReviewModal(modal) {
  const mask = modal.querySelector('#tr_review_mask');
  modal.querySelector('#tr_review_summary').textContent = pendingReview?.summary || '';
  renderReviewList(modal);
  mask.classList.add('open');
}

function renderReviewList(modal) {
  const listEl = modal.querySelector('#tr_review_list');
  if (!pendingReview || !listEl) return;
  const actionMap = { create: '➕ 新增', add: '➕ 新增', update: '✏️ 更新', replace: '✏️ 替换', patch: '🩹 局部补丁', toggle: '🔁 启停', move: '↕️ 移动', delete: '⛔ 删除（禁止）' };
  listEl.innerHTML = pendingReview.ops.map((op, i) => {
    const errs = op._errors.map((e) => `<span class="tr-pill err">❌ ${esc(e)}</span>`).join(' ');
    const warns = op._warnings.map((w) => `<span class="tr-pill warn">⚠️ ${esc(w)}</span>`).join(' ');
    let bodyHtml = '';
    if (op.action === 'patch') {
      bodyHtml = (op.patches || []).map((p) => {
        const parts = [];
        if (typeof p.prepend === 'string' && p.prepend.length > 0) {
          parts.push(`<div class="tr-diff-add">+ [头部插入] ${esc(p.prepend)}</div>`);
        }
        if (typeof p.find === 'string' && p.find.length > 0) {
          parts.push(`<div class="tr-diff-del">- ${esc(p.find)}</div>`);
          parts.push(`<div class="tr-diff-add">+ ${esc(p.replace ?? '')}</div>`);
        }
        if (typeof p.append === 'string' && p.append.length > 0) {
          parts.push(`<div class="tr-diff-add">+ [末尾追加] ${esc(p.append)}</div>`);
        }
        return parts.join('');
      }).join('');
    } else if (op.action !== 'delete') {
      const previewTxt = (op._isCardOp || op._isGlobalOp || op._isPresetAssetOp || op._isPresetEntryOp)
        ? ((op.target === 'regex' || op.target === 'global_regex' || op.assetKind === 'regex' || op.findRegex !== undefined || op.replaceString !== undefined)
          ? `findRegex: ${op.findRegex || ''}\nreplaceString:\n${op.replaceString || ''}`
          : (op.content || ''))
        : (op.content || '');
      bodyHtml = `<pre class="tr-pre">${esc(previewTxt)}</pre>`;
    }
    const cardTargetLabel = op.target === 'regex'
      ? `角色正则 · ${op.scriptName || '未命名'}`
      : (op.target === 'script' ? `角色脚本 · ${op.name || '未命名'}` : `角色卡字段 · ${op.field || ''}`);
    const globalTargetLabel = op.target === 'global_regex'
      ? `全局正则 · ${op.scriptName || op.name || op.id || '未命名'}`
      : `全局脚本 · ${op.name || op.scriptName || op.id || '未命名'}`;
    const titleSpan = op._isGlobalOp
      ? `<span>🌐 ${esc(globalTargetLabel)}</span>`
      : (op._isCardOp
        ? `<span>🧩 ${esc(cardTargetLabel)}</span>`
        : (op._isPresetAssetOp
          ? `<span>📑 预设${op.assetKind === 'regex' ? '正则' : '脚本'} · ${esc(op.scriptName || op.name || op.id || '未命名')}</span>`
          : (op._isPresetEntryOp
            ? `<span>📑 预设条目 · ${esc(op.name || op.id || op.comment || '未命名')}</span>`
            : `<span>《${esc(op.book)}》 · ${esc(op.comment || `uid:${op.uid ?? '新'}`)}</span>`)));
    return `
      <div class="tr-op-card">
        <div class="tr-row">
          <label class="tr-chk">
            <input type="checkbox" class="tr-op-chk" data-i="${i}" ${op._checked ? 'checked' : ''} ${(op._errors.length > 0 && !op._overridable) ? 'disabled' : ''} />
            <strong>${esc(actionMap[op.action] || op.action || '')}</strong>
            ${titleSpan}
          </label>
          ${op.ctag ? `<span class="tr-pill">${esc(op.ctag)}</span>` : ''}
        </div>
        ${errs || warns ? `<div style="display:flex;gap:5px;flex-wrap:wrap;">${errs}${warns}</div>` : ''}
        ${op._sourceMeta ? `<div class="tr-muted">📎 引用自《${esc(op._sourceMeta.fileName || '')}》· ${esc(String(op._sourceMeta.mode || ''))}${op._sourceMeta.entryName ? ' · 条目 ' + esc(op._sourceMeta.entryName) : (op._sourceMeta.entryId ? ' · 条目 ' + esc(op._sourceMeta.entryId) : (op._sourceMeta.startLine ? ' · 行 ' + esc(op._sourceMeta.startLine + '-' + op._sourceMeta.endLine) : ''))} · ${esc(String(op._sourceMeta.resolvedChars || 0))} 字${op._sourceMeta.patchesTotal ? ' · 微调命中 ' + esc(String(op._sourceMeta.patchesHit || 0)) + '/' + esc(String(op._sourceMeta.patchesTotal)) : ''}</div>` : ''}
        ${op._autoPlacement ? `<div class="tr-muted">插入位置：${op._autoPlacement.fallback ? (op._autoPlacement.insertMode === 'before' ? '自动放在数据库/插件条目前面（最前）' : '自动放在最后一条普通条目之后（数据库区块之前）') : `${op._autoPlacement.source === 'explicit' ? '按指定锚点' : '自动'}插在「${esc(op._autoPlacement.anchorComment || ('uid:' + op._autoPlacement.anchorUid))}」${op._autoPlacement.insertMode === 'before' ? '之前' : '之后'}`}</div>` : ''}
        ${Array.isArray(op.key) && op.key.length > 0 ? `<div class="tr-muted">触发词：${esc(op.key.join(' / '))}</div>` : ''}
        ${bodyHtml}
      </div>`;
  }).join('');

  listEl.querySelectorAll('.tr-op-chk').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      const idx = Number(e.target.getAttribute('data-i'));
      if (pendingReview.ops[idx]) pendingReview.ops[idx]._checked = e.target.checked;
    });
  });
}

function renderSettingsTab(modal, opts = null) {
  const _pOn = typeof MKW_Personas !== 'undefined' ? MKW_Personas.isEnabled() : true;
  const _pOnBtn = modal.querySelector('#tr_persona_mode_on');
  const _pOffBtn = modal.querySelector('#tr_persona_mode_off');
  const _pBadge = modal.querySelector('#tr_persona_mode_badge');
  if (_pOnBtn) _pOnBtn.classList.toggle('sec', !_pOn);
  if (_pOffBtn) _pOffBtn.classList.toggle('sec', _pOn);
  if (_pBadge) {
    _pBadge.textContent = _pOn ? '幕后群像' : '冷静工具人';
    _pBadge.className = _pOn ? 'tr-pill ok' : 'tr-pill';
  }
  modal.querySelector('#tr_api_mode').value = cfg.apiMode;
  const jbTrimChk = modal.querySelector('#tr_jb_trim');
  if (jbTrimChk) jbTrimChk.checked = cfg.jbTrimRolls !== false;
  const customList = Array.isArray(cfg.llmPresets) ? cfg.llmPresets : [];
  const rawGlobalPid = cfg.activeLlmPresetId || '';
  const globalPresetId = rawGlobalPid === '__builtin_jb__' ? '' : rawGlobalPid;
  if (modal._editingPresetId === undefined) modal._editingPresetId = globalPresetId;
  const editPresetId = (modal._editingPresetId === '' || modal._editingPresetId === 'none' || modal._editingPresetId === '__st_main_preset__' || customList.some((p) => p.id === modal._editingPresetId))
    ? modal._editingPresetId
    : globalPresetId;
  modal._editingPresetId = editPresetId;

  const presetSel = modal.querySelector('#tr_jb_preset_sel');
  if (presetSel) {
    const opts = [
      `<option value="">${globalPresetId === '' ? '⭐ ' : '🛡️ '}脚本内置破限（ToolCall）${globalPresetId === '' ? ' [全局默认]' : ''}</option>`,
      `<option value="none">${globalPresetId === 'none' ? '⭐ ' : '🚫 '}不使用破限（纯直连）${globalPresetId === 'none' ? ' [全局默认]' : ''}</option>`,
      `<option value="__st_main_preset__">${globalPresetId === '__st_main_preset__' ? '⭐ ' : '🔗 '}使用酒馆当前主预设${globalPresetId === '__st_main_preset__' ? ' [全局默认]' : ''}</option>`,
      ...customList.map((p) => {
        const cnt = Array.isArray(p.entries) ? p.entries.filter((x) => !x.lockedCore && x.enabled !== false && String(x.content || '').trim()).length : 0;
        const isDef = p.id === globalPresetId;
        return `<option value="${esc(p.id)}">${isDef ? '⭐ ' : '📄 '}${esc(p.name || '未命名预设')}（${cnt}条）${isDef ? ' [全局默认]' : ''}</option>`;
      }),
    ];
    presetSel.innerHTML = opts.join('');
    presetSel.value = editPresetId;
  }
  const setPreDefBtn = modal.querySelector('#tr_jb_set_default');
  if (setPreDefBtn) {
    const isPreDef = editPresetId === globalPresetId;
    setPreDefBtn.textContent = isPreDef ? '✅ 全局默认' : '⭐ 设为全局默认';
    setPreDefBtn.disabled = isPreDef;
    setPreDefBtn.style.opacity = isPreDef ? '0.65' : '1';
  }
  const presetRegexChk = modal.querySelector('#tr_jb_preset_regex');
  if (presetRegexChk) presetRegexChk.checked = Boolean(cfg.applyStPromptRegex);
  const presetDelBtn = modal.querySelector('#tr_jb_preset_del');
  const editingCustomPreset = customList.find((p) => p.id === editPresetId) || null;
  if (presetDelBtn) presetDelBtn.style.display = editingCustomPreset ? '' : 'none';
  const presetMetaEl = modal.querySelector('#tr_jb_preset_meta');
  if (presetMetaEl) {
    const defBadge = editPresetId === globalPresetId ? '（当前全局默认）' : '（预览中，非全局默认）';
    if (!editPresetId) {
      presetMetaEl.textContent = `${defBadge} 自动注入脚本内置破限（自定义 API 走 display_stream 工具通道，酒馆预设自动降级纯文本）。`;
    } else if (editPresetId === 'none') {
      presetMetaEl.textContent = `${defBadge} 纯直连模式：不注入任何破限词，也不传 display_stream 工具。`;
    } else if (editPresetId === '__st_main_preset__') {
      const stMsgs = readSTMainPresetMessages();
      presetMetaEl.textContent = stMsgs.length > 0
        ? `${defBadge} 已读取酒馆当前主预设：共 ${stMsgs.length} 条有效提示词。`
        : '⚠️ 未检测到酒馆当前主预设的有效提示词（请确认酒馆 Chat Completion 预设已加载且含启用条目）。';
    } else if (editingCustomPreset) {
      const entries = normalizePresetEntries(editingCustomPreset);
      const coreIdx = entries.findIndex((e) => e.lockedCore);
      const preCnt = (coreIdx >= 0 ? entries.slice(0, coreIdx) : entries).filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim()).length;
      const sufCnt = (coreIdx >= 0 ? entries.slice(coreIdx + 1) : []).filter((e) => !e.lockedCore && e.enabled !== false && String(e.content || '').trim()).length;
      presetMetaEl.textContent = `${defBadge} 「${editingCustomPreset.name}」：前置 ${preCnt} 条 / 后置 ${sufCnt} 条。`;
    }
  }
  const isProfile = cfg.apiMode === 'profile';
  modal.querySelector('#tr_custom_api_box').style.display = isProfile ? 'none' : 'flex';
  modal.querySelector('#tr_profile_api_box').style.display = isProfile ? 'flex' : 'none';

  if (!modal._editingEndpointId || !(cfg.endpoints || []).some((e) => e.id === modal._editingEndpointId)) {
    modal._editingEndpointId = cfg.activeEndpointId || cfg.endpoints?.[0]?.id || '';
  }
  const epSel = modal.querySelector('#tr_ep_sel');
  epSel.innerHTML = cfg.endpoints.map((e) => {
    const isDef = e.id === cfg.activeEndpointId;
    return `<option value="${esc(e.id)}">${isDef ? '⭐ ' : ''}${esc(e.name)}${isDef ? ' [全局默认]' : ''}</option>`;
  }).join('');
  epSel.value = modal._editingEndpointId;

  const ep = (cfg.endpoints || []).find((e) => e.id === modal._editingEndpointId) || getActiveEndpoint(cfg);
  const setDefBtn = modal.querySelector('#tr_ep_set_default');
  if (setDefBtn && ep) {
    const isEpDef = ep.id === cfg.activeEndpointId;
    setDefBtn.textContent = isEpDef ? '✅ 全局默认' : '⭐ 设为默认';
    setDefBtn.disabled = isEpDef;
    setDefBtn.style.opacity = isEpDef ? '0.65' : '1';
  }
  const _epEditableGuardSel = '#tr_ep_name[data-mkw-dirty], #tr_ep_url[data-mkw-dirty], #tr_ep_key[data-mkw-dirty], #tr_ep_model[data-mkw-dirty], #tr_ep_temp[data-mkw-dirty], #tr_ep_maxtok[data-mkw-dirty], #tr_ep_name:focus, #tr_ep_url:focus, #tr_ep_key:focus, #tr_ep_model:focus, #tr_ep_temp:focus, #tr_ep_maxtok:focus';
  const _epSwitched = Boolean(ep && modal._renderedEndpointId !== ep.id);
  if (ep && (opts?.forceFillEndpoint || _epSwitched || !modal.querySelector(_epEditableGuardSel))) {
    if (_epSwitched || opts?.forceFillEndpoint) {
      ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok'].forEach((sid) => {
        const inp = modal.querySelector(sid);
        if (inp?.dataset) delete inp.dataset.mkwDirty;
      });
    }
    modal.querySelector('#tr_ep_name').value = ep.name || '';
    modal.querySelector('#tr_ep_url').value = ep.baseUrl || '';
    modal.querySelector('#tr_ep_key').value = ep.apiKey || '';
    modal.querySelector('#tr_ep_model').value = ep.model || '';
    modal.querySelector('#tr_ep_temp').value = ep.temperature ?? 1;
    modal.querySelector('#tr_ep_maxtok').value = ep.maxTokens ?? 65536;
    const stEl = modal.querySelector('#tr_ep_stream');
    const stTempEl = modal.querySelector('#tr_ep_send_temp');
    if (stEl) stEl.checked = ep.stream !== false;
    if (stTempEl) stTempEl.checked = ep.sendTemperature !== false;
    modal.querySelector('#tr_ep_vision').checked = ep.supportsVision !== false;
    modal._renderedEndpointId = ep.id;
    const flt = modal.querySelector('#tr_ep_model_filter')?.value || '';
    renderModelPicker(modal, ep, flt);
  }

  const profSel = modal.querySelector('#tr_st_profile_sel');
  const profiles = listSTChatProfiles();
  if (profiles.length === 0) {
    profSel.innerHTML = '<option value="">未检测到 Chat Completion 连接预设</option>';
  } else {
    profSel.innerHTML = profiles.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.api)}${p.model ? ` / ${esc(p.model)}` : ''})</option>`).join('');
    profSel.value = cfg.stProfileId || profiles[0].id;
  }
  renderModuleRoutingCard(modal);
  renderCasualRoutingCard(modal);
  renderPersonaMemoryCard(modal);
}


function renderCasualRoutingCard(modal) {
  const enChk = modal.querySelector('#tr_casual_enabled');
  const fieldsBox = modal.querySelector('#tr_casual_fields');
  const apiSel = modal.querySelector('#tr_casual_api_sel');
  const modeSel = modal.querySelector('#tr_casual_mode_sel');
  const visChk = modal.querySelector('#tr_casual_vision');
  const statusBox = modal.querySelector('#tr_casual_status_box');
  const saveBtn = modal.querySelector('#tr_casual_save_btn');
  const sumEl = modal.querySelector('#tr_casual_summary');
  if (!enChk || !apiSel) return;
  if (!modal._casualDraft) {
    modal._casualDraft = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(cfg.casualChatRouting)
      : { enabled: false, api: '', routerMode: 'local', supportsVision: true };
  }
  const draft = modal._casualDraft;
  const saved = typeof normalizeCasualChatRouting === 'function'
    ? normalizeCasualChatRouting(cfg.casualChatRouting)
    : { enabled: false, api: '', routerMode: 'local', supportsVision: true };
  enChk.checked = Boolean(draft.enabled);
  if (fieldsBox) fieldsBox.style.display = draft.enabled ? 'flex' : 'none';

  const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const stProfs = typeof listSTChatProfiles === 'function' ? listSTChatProfiles() : [];
  const opts = [
    '<option value="">（未配置 · 全部兜底走各模块默认模型）</option>',
    ...eps.map((ep) => `<option value="ep:${esc(ep.id)}">☁️ ${esc(ep.name || ep.id)}${ep.model ? ` (${esc(ep.model)})` : ''}</option>`),
    ...stProfs.map((p) => `<option value="st:${esc(p.id)}">🏠 [酒馆] ${esc(p.name)}</option>`),
  ];
  apiSel.innerHTML = opts.join('');
  apiSel.value = opts.some((o) => o.includes(`value="${esc(draft.api || '')}"`)) ? (draft.api || '') : '';
  if (modeSel) modeSel.value = draft.routerMode === 'hybrid' ? 'hybrid' : 'local';
  if (visChk) visChk.checked = draft.supportsVision !== false;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const resolved = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
  if (statusBox) {
    if (dirty) {
      statusBox.textContent = '⚠️ 有未保存改动：点击下方「保存闲聊配置」后才会在三个对话框生效。';
    } else if (!saved.enabled) {
      statusBox.textContent = '当前已关闭：统筹 / 策划 / 质检全部走各自模块配置的模型。';
    } else if (!resolved?.active) {
      statusBox.textContent = '总开关已开但未配置有效端点：当前全部自动兜底走各模块默认模型。';
    } else {
      statusBox.textContent = `✅ 已生效：三个对话框的纯闲聊将走「${resolved.apiLabel}」，工作指令继续走各模块推理模型。`;
    }
  }
  if (saveBtn) saveBtn.textContent = dirty ? '💾 保存闲聊配置 *' : '✅ 已保存生效';
  refreshMergedMemCasualSummary(modal);
}

function refreshMergedMemCasualSummary(modal) {
  if (!modal) return;
  const pmemSaved = {
    mode: cfg?.personaMemory?.mode === 'ai' ? 'ai' : 'local',
    cycleRounds: Math.max(5, Math.min(200, Math.round(Number(cfg?.personaMemory?.cycleRounds) || 50))),
  };
  const pmemDraft = modal._pmemDraft || pmemSaved;
  const pmemDirty = pmemDraft.mode !== pmemSaved.mode || pmemDraft.cycleRounds !== pmemSaved.cycleRounds;

  const casualSaved = typeof normalizeCasualChatRouting === 'function'
    ? normalizeCasualChatRouting(cfg.casualChatRouting)
    : { enabled: false, api: '', routerMode: 'local', supportsVision: true };
  const casualDraft = modal._casualDraft || casualSaved;
  const casualDirty = JSON.stringify(casualDraft) !== JSON.stringify(casualSaved);

  const pmemSumEl = modal.querySelector('#tr_pmem_summary');
  if (pmemSumEl) {
    pmemSumEl.textContent = (pmemDirty || casualDirty)
      ? '🧠 全员长期记忆与闲聊分流 *'
      : '🧠 全员长期记忆与闲聊分流';
  }
  const casualSumEl = modal.querySelector('#tr_casual_summary');
  if (casualSumEl) {
    casualSumEl.textContent = casualDirty
      ? '💬 日常闲聊分流（未保存 *）'
      : '💬 日常闲聊统一 API 分流（三部门通用）';
  }
}

function renderPersonaMemoryCard(modal) {
  const modeSel = modal.querySelector('#tr_pmem_mode_sel');
  const cycleSel = modal.querySelector('#tr_pmem_cycle_sel');
  const statusBox = modal.querySelector('#tr_pmem_status_box');
  const saveBtn = modal.querySelector('#tr_pmem_save_btn');
  const sumEl = modal.querySelector('#tr_pmem_summary');
  const progBody = modal.querySelector('#tr_pmem_progress_body');
  if (!modeSel || !cycleSel) return;

  const saved = {
    mode: cfg?.personaMemory?.mode === 'ai' ? 'ai' : 'local',
    cycleRounds: Math.max(5, Math.min(200, Math.round(Number(cfg?.personaMemory?.cycleRounds) || 50))),
  };
  if (!modal._pmemDraft) modal._pmemDraft = { ...saved };
  const draft = modal._pmemDraft;
  modeSel.value = draft.mode;
  const _cycleOpts = Array.from(cycleSel.options || cycleSel.querySelectorAll?.('option') || []);
  if (!_cycleOpts.some((o) => Number(o.value ?? o.getAttribute?.('value')) === draft.cycleRounds)) {
    const opt = getTopWin().document.createElement('option');
    opt.value = String(draft.cycleRounds);
    opt.textContent = `满 ${draft.cycleRounds} 轮`;
    cycleSel.appendChild(opt);
  }
  cycleSel.value = String(draft.cycleRounds);

  const dirty = draft.mode !== saved.mode || draft.cycleRounds !== saved.cycleRounds;
  if (statusBox) {
    if (dirty) {
      statusBox.textContent = '⚠️ 有未保存改动：点击下方「保存个人记忆配置」后对全员统一生效。';
    } else if (saved.mode === 'ai') {
      const crRt = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
      const globalEp = typeof getActiveEndpoint === 'function' ? getActiveEndpoint(cfg) : null;
      const globalLbl = cfg?.apiMode === 'profile'
        ? '全局默认（酒馆连接预设）'
        : (globalEp ? `全局默认 · ${globalEp.name || globalEp.model || '自定义'}` : '全局默认模型');
      const apiLbl = crRt?.active ? `闲聊分流 · ${crRt.apiLabel}` : globalLbl;
      statusBox.textContent = `✅ AI 三层长期记忆已启用：每人跨角色卡累计满 ${saved.cycleRounds} 轮私聊自动封存为独立回忆卡 + 增量更新核心档案（先落盘再删原话），与下方日常闲聊共用线路，当前走「${apiLbl}」。`;
    } else {
      statusBox.textContent = `⚡ 脚本本地滚动模式（0 API 请求）：每人跨角色卡独立保留最近 ${saved.cycleRounds} 轮私聊原文。`;
    }
  }
  if (saveBtn) saveBtn.textContent = dirty ? '💾 保存个人记忆配置 *' : '✅ 已保存生效';
  refreshMergedMemCasualSummary(modal);

  if (typeof MKW_Personas !== 'undefined') {
    const allP = [
      ...(MKW_Personas.getDeptList('preset') || []),
      ...(MKW_Personas.getDeptList('chat') || []),
      ...(MKW_Personas.getDeptList('diag') || []),
    ];
    const targetSel = modal.querySelector('#tr_pmem_target_sel');
    if (targetSel && targetSel.getAttribute('data-inited') !== '1') {
      const prevVal = targetSel.value || 'all';
      targetSel.innerHTML = '<option value="all">👥 所有人（全员）</option>' + allP.map((p) => (
        `<option value="${esc(p.id)}">${esc(p.nickname || p.name)}（${esc(p.deptLabel)}）</option>`
      )).join('');
      targetSel.value = prevVal;
      targetSel.setAttribute('data-inited', '1');
    }
    if (progBody) {
    progBody.innerHTML = allP.map((p) => {
      const prog = typeof getPersonaMemProgressSync === 'function'
        ? getPersonaMemProgressSync(p.id)
        : { rawRounds: 0, episodeCount: 0, workHighlights: 0 };
      return `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 6px;border-radius:6px;background:var(--tr-bg);border:1px solid var(--tr-bd-soft,var(--tr-bd));"><span><strong>${esc(p.nickname || p.name)}</strong> <span class="tr-muted">(${esc(p.deptLabel)})</span></span><span class="tr-muted">未压 ${prog.rawRounds}/${saved.cycleRounds}轮 · ${prog.episodeCount}张回忆卡</span></div>`;
    }).join('');
    }
  }
}

function renderModuleRoutingCard(modal) {
  const modSel = modal.querySelector('#tr_rt_mod_sel');
  const apiSel = modal.querySelector('#tr_rt_api_sel');
  const preSel = modal.querySelector('#tr_rt_preset_sel');
  const noMemTip = modal.querySelector('#tr_rt_no_mem_tip');
  const memBox = modal.querySelector('#tr_rt_mem_box');
  const memModeSel = modal.querySelector('#tr_rt_mem_mode');
  const memRoundsSel = modal.querySelector('#tr_rt_mem_rounds');
  const memRoundsLbl = modal.querySelector('#tr_rt_mem_rounds_lbl');
  const memHint = modal.querySelector('#tr_rt_mem_hint');
  const ovBody = modal.querySelector('#tr_rt_overview_body');
  const saveBtn = modal.querySelector('#tr_rt_save_btn');
  const sumEl = modal.querySelector('#tr_routing_summary');
  if (!modSel || !apiSel || !preSel) return;

  if (!modal._routingDraft || typeof modal._routingDraft !== 'object') {
    modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  }
  const _rawModKey = modal._routingModKey || modSel.value || 'preset';
  const modKey = ['preset', 'card_mod', 'diag', 'taopi'].includes(_rawModKey) ? _rawModKey : 'preset';
  modal._routingModKey = modKey;
  modSel.value = modKey;

  const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
  const stProfs = typeof listSTChatProfiles === 'function' ? listSTChatProfiles() : [];
  const presets = Array.isArray(cfg.llmPresets) ? cfg.llmPresets : [];

  const apiOpts = [
    '<option value="">🔗 跟随全局默认</option>',
    ...eps.map((ep) => `<option value="ep:${esc(ep.id)}">☁️ ${esc(ep.name || ep.id)}${ep.model ? ` (${esc(ep.model)})` : ''}</option>`),
    ...stProfs.map((p) => `<option value="st:${esc(p.id)}">🏠 [酒馆] ${esc(p.name)}</option>`),
  ];
  apiSel.innerHTML = apiOpts.join('');

  const preOpts = [
    '<option value="">🔗 跟随全局默认</option>',
    '<option value="__builtin_jb__">🛡️ 脚本内置破限（ToolCall）</option>',
    '<option value="none">🚫 不使用破限（纯直连）</option>',
    '<option value="__st_main_preset__">📖 酒馆当前主预设</option>',
    ...presets.map((p) => `<option value="pre:${esc(p.id)}">🔓 ${esc(p.name || p.id)}</option>`),
  ];
  preSel.innerHTML = preOpts.join('');

  const draftSlot = modal._routingDraft[modKey] || { api: '', preset: '' };
  apiSel.value = apiOpts.some((o) => o.includes(`value="${esc(draftSlot.api || '')}"`)) ? (draftSlot.api || '') : '';
  preSel.value = preOpts.some((o) => o.includes(`value="${esc(draftSlot.preset || '')}"`)) ? (draftSlot.preset || '') : '';

  const hasMem = modKey === 'card_mod' || modKey === 'preset' || modKey === 'diag';
  if (noMemTip) {
    noMemTip.style.display = hasMem ? 'none' : 'block';
    noMemTip.textContent = '🎭 选角为单次匹配写入，不保留对话框工作记录，无记录处理项。';
  }
  if (memBox) memBox.style.display = hasMem ? 'flex' : 'none';
  if (hasMem) {
    const defRounds = 25;
    const mode = ['ai', 'local', 'disabled'].includes(draftSlot.memMode) ? draftSlot.memMode : 'disabled';
    const rounds = Number(draftSlot.keepRounds) || defRounds;
    if (memModeSel) memModeSel.value = mode;
    if (memRoundsSel) memRoundsSel.value = String([10, 15, 25, 40, 60].includes(rounds) ? rounds : defRounds);
    if (memRoundsLbl) memRoundsLbl.textContent = mode === 'disabled' ? '保留最近工作轮数' : (mode === 'local' ? '保留原文轮数' : '超过触发总结');
    if (memHint) {
      memHint.textContent = mode === 'disabled'
        ? `📌 仅作用于当前部门的对话框工作记录：仅截断不发总结请求，发包时独立保底最近 ${rounds} 轮工作记录，不会被日常闲聊挤出窗口。`
        : (mode === 'local'
          ? `📌 仅作用于当前部门的对话框工作记录：超过 ${rounds} 轮由脚本本地提取工作要点（0 请求），发包时独立保底最近工作记录。`
          : `📌 仅作用于当前部门的对话框工作记录：超过 ${rounds} 轮自动走当前部门配置的 API 静默归纳旧工作记录（仅适合连续长篇构思未落盘，日常推荐仅截断）。`);
    }
  }

  const previewCfg = { ...cfg, moduleRouting: modal._routingDraft };
  if (ovBody && typeof resolveModuleRoute === 'function') {
    ovBody.innerHTML = ['preset', 'card_mod', 'diag', 'taopi'].map((k) => {
      const r = resolveModuleRoute(previewCfg, k);
      const memStr = r.hasMemory
        ? (r.memMode === 'disabled' ? ` · 仅留${r.keepRounds}轮` : (r.memMode === 'local' ? ` · 本地提取(${r.keepRounds}轮)` : ` · AI总结(${r.keepRounds}轮)`))
        : ' · 无工作记录';
      return `<div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;${k === modKey ? 'color:var(--tr-acc,#db2777);font-weight:700;' : ''}"><span>${esc(r.moduleLabel)}</span><span class="tr-muted">${esc(r.apiLabel)} · ${esc(r.presetLabel)}${esc(memStr)}</span></div>`;
    }).join('');
  }

  const dirty = JSON.stringify(typeof normalizeModuleRouting === 'function' ? normalizeModuleRouting(modal._routingDraft) : modal._routingDraft)
    !== JSON.stringify(typeof normalizeModuleRouting === 'function' ? normalizeModuleRouting(cfg.moduleRouting) : (cfg.moduleRouting || {}));
  if (saveBtn) {
    saveBtn.textContent = dirty ? '💾 保存并应用 *' : '✅ 已保存应用';
    saveBtn.className = dirty ? 'tr-btn xs' : 'tr-btn xs ok';
  }
  if (sumEl) {
    sumEl.textContent = dirty
      ? '🎛️ 各部门路由与工作记录 *'
      : '🎛️ 各部门路由与工作记录';
  }
}

async function renderKnowledgeStatus(modal) {
  const urlInp = modal.querySelector('#tr_kb_cloud_url');
  if (urlInp && !urlInp.value) {
    urlInp.value = cfg.knowledge?.cloudManifestUrl || DEFAULT_ATLAS_MANIFEST_URL;
  }
  const live = getLiveAtlasStatus();
  const liveEl = modal.querySelector('#tr_atlas_live_status');
  if (liveEl) {
    liveEl.textContent = live.available
      ? `🟢 实时联动《同人图鉴 v${live.version || '?'}》：${live.stats?.chars ? `${live.stats.chars.toLocaleString()} 角色 / ${live.stats.works?.toLocaleString() || '?'} 部作品` : '接口就绪'}`
      : '⚪ 未检测到在线《同人图鉴》扩展，将优先使用下方云端缓存/导入库';
  }
  const kb = await getLocalKbSummary();
  const kbEl = modal.querySelector('#tr_local_kb_status');
  if (kbEl) {
    if (!kb.loaded) {
      kbEl.textContent = '⚪ 离线图鉴缓存：未下载（未装图鉴扩展时建议点击下方更新）';
    } else if (kb.lazy) {
      kbEl.textContent = live.available
        ? '☁️ 云端离线缓存：已就绪（按需加载）'
        : '🟢 已缓存离线图鉴库（按需加载 · 选角生成时自动唤醒）';
    } else if (kb.isCloud) {
      const verTxt = kb.version || String(kb.name || '').replace(/^《同人图鉴》云端库\s*/, '') || '云端版';
      const traitHint = kb.hasTraits ? ' · 含发色瞳色索引' : ' · ⚠️ 旧版索引，建议点下方更新以开启精准筛选';
      kbEl.textContent = live.available
        ? `☁️ 云端离线缓存：${verTxt}（${kb.count.toLocaleString()} 条${traitHint}）`
        : `🟢 已缓存云端图鉴库：${verTxt}（${kb.count.toLocaleString()} 条 · 更新于 ${kb.updatedAt}${traitHint}）`;
    } else {
      const cleanName = String(kb.name || '外部知识库').replace(/^《+|》+$/g, '');
      const traitHint = kb.hasTraits ? ' · 含发色瞳色索引' : ' · ⚠️ 缺外貌特征索引';
      kbEl.textContent = `🟢 手动导入知识库：《${cleanName}》（${kb.count.toLocaleString()} 条 · 导入于 ${kb.updatedAt}${traitHint}）`;
    }
  }
}

async function renderSnapshotList(modal) {
  const sel = modal.querySelector('#tr_snap_sel');
  const prevEl = modal.querySelector('#tr_snap_preview');
  const rbBtn = modal.querySelector('#tr_snap_rb_one');
  const delBtn = modal.querySelector('#tr_snap_del_one');
  const sumEl = modal.querySelector('#tr_snap_summary');
  const clearBtn = modal.querySelector('#tr_snap_clear_all');
  if (!sel) return;
  try {
    const curKey = getSnapshotCardKey();
    // 只按当前角色卡的索引读取最近 5 条，绝不 getAll 整库快照（旧版会在运维页直接卡死/崩溃）
    const snaps = curKey ? await listRollbackSnapshotsByCard(curKey, 5) : [];
    const cardSnaps = snaps;
    if (sumEl) {
      sumEl.textContent = `↩️ 世界书操作回滚快照（当前卡 ${snaps.length}/5 条）`;
    }
    if (clearBtn) clearBtn.disabled = cardSnaps.length === 0;
    if (rbBtn) rbBtn.disabled = snaps.length === 0;
    if (delBtn) delBtn.disabled = snaps.length === 0;
    if (snaps.length === 0) {
      sel.innerHTML = '<option value="">当前角色卡暂无回滚快照</option>';
      if (prevEl) prevEl.textContent = '修改或写入世界书前会自动保留最近 5 次快照。';
      return;
    }
    const prevId = sel.value;
    sel.innerHTML = snaps.map((s) => {
      const t = new Date(s.createdAt).toLocaleString();
      const shortSum = String(s.summary || '未命名改动').slice(0, 28);
      return `<option value="${esc(s.id)}">${esc(shortSum)} (${esc(t)})</option>`;
    }).join('');
    if (prevId && snaps.some((x) => x.id === prevId)) sel.value = prevId;

    const updatePreview = () => {
      const cur = snaps.find((x) => x.id === sel.value) || snaps[0];
      if (prevEl && cur) {
        const bookList = Object.keys(cur.deltas || cur.books || {}).join('、') || '无';
        prevEl.textContent = `摘要：${cur.summary || '-'} ｜ 涉及世界书：${bookList}`;
      }
    };
    updatePreview();
    sel.onchange = updatePreview;

    if (rbBtn) {
      rbBtn.onclick = async () => {
        const snap = snaps.find((x) => x.id === sel.value);
        if (!snap) return;
        rbBtn.disabled = true;
        try {
          const parts = [];
          if (((snap.deltas && Object.keys(snap.deltas).length > 0) || (snap.books && Object.keys(snap.books).length > 0))) {
            const restored = await rollbackSnapshot(snap);
            if (restored.length > 0) parts.push(`世界书(${restored.join('、')})`);
          }
          if (snap.cardSnapshot) {
            await restoreCharacterFromSnapshot(snap.cardSnapshot);
            parts.push(`角色卡(${snap.cardSnapshot.name || '当前卡'})`);
          }
          wbEntriesCache.clear();
          showToast(`↩️ 已回滚：${parts.join(' + ') || '完成'}（原快照已保留，可手动删除）`);
          renderExpertCardPicker(modal);
          renderSnapshotList(modal);
          scanAllWorldbooks(modal, false);
        } catch (err) {
          showToast(`回滚失败：${err.message || err}`, true);
        } finally {
          rbBtn.disabled = false;
        }
      };
    }
    if (delBtn) {
      delBtn.onclick = () => {
        const snap = snaps.find((x) => x.id === sel.value);
        if (!snap) return;
        const shortSum = String(snap.summary || '该快照').slice(0, 60);
        const doDelete = async () => {
          delBtn.disabled = true;
          try {
            await deleteRollbackSnapshot(snap.id);
            showToast('🗑 已删除该回滚快照');
            renderSnapshotList(modal);
          } catch (err) {
            showToast(`删除快照失败：${err?.message || err}`, true);
            delBtn.disabled = false;
          }
        };
        if (typeof modal._openLlmDelConfirm === 'function') {
          modal._openLlmDelConfirm(
            '确认删除回滚快照',
            `确定要删除快照 <b>「${esc(shortSum)}」</b> 吗？删除后将无法通过此快照回滚，此操作不可撤销。`,
            doDelete
          );
        } else {
          doDelete();
        }
      };
    }
  } catch {
    sel.innerHTML = '<option value="">快照读取失败</option>';
  }
}

async function renderOriginBackupsList(modal) {
  const box = modal.querySelector('#tr_origin_list');
  const sumEl = modal.querySelector('#tr_origin_summary');
  const statusEl = modal.querySelector('#tr_origin_card_status');
  if (!box) return;
  try {
    const curInfo = inspectCurrentCharacterCard();
    const curAvatar = curInfo.available ? (curInfo.avatar || curInfo.name) : '';
    const allMetas = typeof listOriginBackupsMeta === 'function' ? await listOriginBackupsMeta() : await listOriginBackups();
    const matchedMetas = curInfo.available
      ? allMetas.filter((x) => x.charAvatar === curAvatar || (curInfo.name && x.charName === curInfo.name))
      : [];
    const list = (typeof getOriginBackupById === 'function')
      ? (await Promise.all(matchedMetas.map((m) => getOriginBackupById(m.id)))).filter(Boolean)
      : matchedMetas;

    if (statusEl) {
      if (!curInfo.available) {
        statusEl.textContent = '⚪ 当前未打开角色卡';
      } else {
        statusEl.textContent = list.length > 0
          ? `🟢 《${curInfo.name}》已封存原始元文件`
          : `🟡 《${curInfo.name}》尚未封存，可点右侧「封存本卡」`;
      }
    }
    const sealNowBtn = modal.querySelector('#tr_origin_seal_now');
    if (sealNowBtn) {
      sealNowBtn.textContent = list.length > 0 ? '🔄 更新封存' : '📦 封存本卡';
    }
    if (sumEl) {
      if (!curInfo.available) sumEl.textContent = '🗄️ 当前角色卡原始元文件备份（未选卡）';
      else sumEl.textContent = list.length > 0 ? `🗄️ 当前角色卡原始元文件备份（已封存）` : `🗄️ 当前角色卡原始元文件备份（尚未封存）`;
    }
    if (!curInfo.available) {
      box.innerHTML = '<div class="tr-muted">请先在酒馆中打开一张角色卡，再查看或还原该卡的原始元文件。</div>';
      return;
    }
    if (list.length === 0) {
      box.innerHTML = `<div class="tr-muted">当前角色卡《${esc(curInfo.name)}》暂无原始元文件，点击上方「📦 封存本卡」即可保存。</div>`;
      return;
    }
    box.innerHTML = list.map((rec) => {
      const timeStr = new Date(rec.createdAt).toLocaleString();
      const bookNames = Object.keys(rec.books || {});
      const chatInfo = rec.chatBackup?.cloned
        ? `已封存原生聊天副本《${rec.chatBackup.backupChatName}》（${rec.chatBackup.messageCount}楼，约${((rec.chatBackup.approxBytes || 0) / 1048576).toFixed(2)}MB）`
        : `未含聊天副本（${rec.chatBackup?.reason || '无'}）`;
      return `
        <div class="tr-origin-item">
          <div class="tr-row">
            <strong style="font-size:12.5px;">📦 ${esc(rec.charName || rec.charAvatar)}</strong>
            <span class="tr-muted">${esc(timeStr)}</span>
          </div>
          <div style="font-size:12px;">备注：${esc(rec.note || '无')}</div>
          <div class="tr-muted" style="font-size:11px;">世界书：${esc(bookNames.join('、') || '无')}</div>
          <div class="tr-muted" style="font-size:11px;">聊天记录：${esc(chatInfo)}</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;margin-top:2px;">
            <button type="button" class="tr-btn xs ok tr-orig-update-btn" data-oid="${esc(rec.id)}">🔄 更新封存</button>
            <button type="button" class="tr-btn xs sec tr-orig-note-btn" data-oid="${esc(rec.id)}">✏️ 改备注</button>
            <button type="button" class="tr-btn xs sec tr-orig-export-btn" data-oid="${esc(rec.id)}">📤 导出</button>
            <button type="button" class="tr-btn xs warn tr-orig-restore-btn" data-oid="${esc(rec.id)}">↩️ 还原原版</button>
            <button type="button" class="tr-btn xs danger tr-orig-del-btn" data-oid="${esc(rec.id)}">🗑 删除</button>
          </div>
        </div>`;
    }).join('');

    box.querySelectorAll('.tr-orig-note-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        modal._openInAppPrompt(
          '✏️ 修改元文件备注',
          rec.note || '',
          '输入备注（可留空）',
          async (nextNote) => {
            await updateOriginBackupNote(oid, nextNote);
            renderOriginBackupsList(modal);
            showToast('✅ 已更新元文件备注');
          },
        );
      });
    });

    box.querySelectorAll('.tr-orig-export-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        const blob = new Blob([JSON.stringify(rec, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = getTopWin().document.createElement('a');
        a.href = url;
        a.download = `元文件_${String(rec.charName || 'card').replace(/[\\/:*?"<>|]/g, '_')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('📤 已导出原始元文件 JSON');
      });
    });

    box.querySelectorAll('.tr-orig-restore-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const rec = list.find((x) => x.id === oid);
        if (!rec) return;
        btn.disabled = true;
        btn.textContent = '还原中...';
        try {
          const restored = [];
          if (rec.cardSnapshot) {
            await restoreCharacterFromSnapshot(rec.cardSnapshot);
            restored.push(`角色卡(${rec.charName})`);
          }
          if (rec.books && Object.keys(rec.books).length > 0) {
            const bks = await restoreBooksFromPlainMap(rec.books);
            if (bks.length > 0) restored.push(`世界书(${bks.join('、')})`);
          }
          if (rec.chatBackup?.cloned) {
            try {
              const cRes = await restoreSealedChatBackup(rec.chatBackup, rec.charName, rec.charAvatar);
              if (cRes.restored) restored.push(`原聊天(${cRes.originalChatName})`);
            } catch (ce) {
              showToast(`⚠️ 角色卡与世界书已还原，但聊天副本恢复失败：${ce?.message || ce}`, true);
            }
          }
          wbEntriesCache.clear();
          refreshAllViews();
          showToast(`↩️ 已还原至原始元文件：${restored.join(' + ')}`);
        } catch (err) {
          showToast(`还原失败：${err?.message || err}`, true);
        } finally {
          btn.disabled = false;
          btn.textContent = '↩️ 还原原版';
        }
      });
    });

    // 手动更新封存：确认后自动删除旧档并封存最新状态
    box.querySelectorAll('.tr-orig-update-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const target = list.find((x) => x.id === oid);
        if (target && typeof modal._performOriginSealOrUpdate === 'function') {
          await modal._performOriginSealOrUpdate(btn, target);
        }
      });
    });

    // 删除原始元文件：必须 2 次确认并着重提醒（这是未改过的一手原版）
    box.querySelectorAll('.tr-orig-del-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const oid = btn.getAttribute('data-oid');
        const target = list.find((x) => x.id === oid);
        const cname = target?.charName || target?.charAvatar || '该角色卡';
        modal._openLlmDelConfirm(
          '⚠️ 高危确认：删除原始元文件',
          `你正在删除<strong>《${esc(cname)}》</strong>的【原始元文件】（未修改过的一手初始原版）！<br/><span class="tr-muted">删除后将无法一键还原回最初未改状态，确定要永久删除吗？</span>`,
          async () => {
            await deleteOriginBackup(oid);
            renderOriginBackupsList(modal);
            showToast(`🗑 已删除《${cname}》的原始元文件`);
          },
        );
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="tr-muted">读取元文件失败：${esc(err?.message || err)}</div>`;
  }
}


/* =========================================================================
 * 破限结构 · ToolCall 输出通道注入层（v0.7.15-jb1 / C 方案）
 * 7 条原样内嵌，运行时做宏替换；display_stream 工具参数即显示流
 * ========================================================================= */
