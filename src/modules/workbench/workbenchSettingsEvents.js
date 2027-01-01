// ===== src/modules/workbench/workbenchSettingsEvents.js =====
// 策划页设置事件：API/词库/破限预设/路由/闲聊/记忆/知识库/快照刷新（重构批次8自 workbenchModalEvents.js 拆出）

function bindSettingsEvents(modal) {
  // 接口与词库事件
  modal.querySelector('#tr_api_mode')?.addEventListener('change', (e) => {
    const nextMode = e.target.value === 'profile' ? 'profile' : 'custom';
    cfg = updateConfig((draft) => {
      draft.apiMode = nextMode;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal);
    refreshChatHeaderBadges(modal);
  });
  const getEditingEndpoint = () => {
    const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
    const eid = modal._editingEndpointId || cfg.activeEndpointId;
    return eps.find((e) => e.id === eid) || (eid ? null : getActiveEndpoint(cfg));
  };
  modal._getEditingEndpoint = getEditingEndpoint;

  modal.querySelector('#tr_ep_sel')?.addEventListener('change', (e) => {
    saveCurrentApiFields();
    modal._editingEndpointId = e.target.value;
    const flt = modal.querySelector('#tr_ep_model_filter');
    if (flt) flt.value = '';
    renderSettingsTab(modal, { forceFillEndpoint: true });
  });
  modal.querySelector('#tr_ep_set_default')?.addEventListener('click', () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    if (!ep) return;
    modal._editingEndpointId = ep.id;
    cfg = updateConfig((draft) => {
      draft.activeEndpointId = ep.id;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal);
    refreshChatHeaderBadges(modal);
    showToast(`⭐ 已将「${ep.name || ep.id}」设为全局默认 API`);
  });
  modal.querySelector('#tr_ep_add')?.addEventListener('click', () => {
    saveCurrentApiFields();
    const id = 'ep_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const usedNames = new Set((cfg.endpoints || []).map((x) => String(x.name || '').trim()));
    let num = (cfg.endpoints || []).length + 1;
    while (usedNames.has(String(num))) num++;
    const newEp = {
      id,
      name: String(num),
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: '',
      models: [],
      temperature: 1,
      maxTokens: 60000,
      stream: true,
      sendTemperature: true,
    };
    modal._editingEndpointId = id;
    cfg = updateConfig((draft) => {
      if (!Array.isArray(draft.endpoints)) draft.endpoints = [];
      draft.endpoints.push(newEp);
      if (!draft.activeEndpointId) draft.activeEndpointId = id;
    }, { fieldGroup: 'endpoints' });
    renderSettingsTab(modal, { forceFillEndpoint: true });
    showToast(`已新增 API「${num}」，填好后如需设为默认请点「⭐ 设为默认」`);
  });
  modal.querySelector('#tr_ep_del')?.addEventListener('click', () => {
    if (cfg.endpoints.length <= 1) return showToast('至少保留一个 API 配置', true);
    const curEp = getEditingEndpoint();
    const epName = curEp?.name || curEp?.model || '当前接口';
    modal._openLlmDelConfirm(
      '⚠️ 确认删除 API 配置',
      `确定要删除 API 配置<strong>「${esc(epName)}」</strong>吗？<br/><span class="tr-muted">删除后需重新填写地址与密钥。</span>`,
      () => {
        const deletedId = curEp.id;
        let resetCnt = 0;
        cfg = updateConfig((draft) => {
          draft.endpoints = (draft.endpoints || []).filter((x) => x.id !== deletedId);
          if (draft.activeEndpointId === deletedId && draft.endpoints[0]) draft.activeEndpointId = draft.endpoints[0].id;
          resetCnt = typeof cleanupDeletedRouteRefs === 'function' ? cleanupDeletedRouteRefs(draft, { deletedEpId: deletedId }) : 0;
        }, { fieldGroup: 'endpoints' });
        modal._editingEndpointId = cfg.endpoints[0]?.id || '';
        if (modal._syncRoutingDraftFromCfg) modal._syncRoutingDraftFromCfg();
        if (modal._syncCasualDraftFromCfg) modal._syncCasualDraftFromCfg();
        renderSettingsTab(modal, { forceFillEndpoint: true });
        showToast(resetCnt > 0 ? `🗑 已删除「${epName}」，${resetCnt} 个关联模块已回退全局` : `🗑 已删除 API 配置「${epName}」`);
      },
    );
  });

  const saveCurrentApiFields = () => {
    ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok', '#tr_ep_stream', '#tr_ep_send_temp', '#tr_ep_vision', '#tr_st_profile_sel'].forEach((sid) => {
      const f = modal.querySelector(sid);
      if (f?.dataset) delete f.dataset.mkwDirty;
    });
    const isProfile = cfg.apiMode === 'profile';
    const profileVal = isProfile ? modal.querySelector('#tr_st_profile_sel')?.value : null;
    const ep = !isProfile ? getEditingEndpoint() : null;
    const epId = ep?.id || null;
    // 防跨线路串写铁闸：若表单当前渲染的归属线路与目标编辑线路不一致，严禁把旧输入框内容写入新线路
    if (!isProfile && epId && modal._renderedEndpointId && modal._renderedEndpointId !== epId) {
      return;
    }
    const epPatch = ep ? (() => {
      const tVal = modal.querySelector('#tr_ep_temp').value;
      const stEl = modal.querySelector('#tr_ep_stream');
      const stTempEl = modal.querySelector('#tr_ep_send_temp');
      const patch = {
        name: modal.querySelector('#tr_ep_name').value.trim() || String((cfg.endpoints || []).indexOf(ep) + 1 || 1),
        baseUrl: modal.querySelector('#tr_ep_url').value.trim(),
        apiKey: modal.querySelector('#tr_ep_key').value.trim(),
        model: modal.querySelector('#tr_ep_model').value.trim(),
        temperature: tVal !== '' && Number.isFinite(Number(tVal)) ? Number(tVal) : 1,
        maxTokens: (() => {
          const raw = modal.querySelector('#tr_ep_maxtok').value;
          if (raw === '' || raw === null || raw === undefined) return 0;
          const n = Number(raw);
          if (!Number.isFinite(n)) return 60000;
          if (n <= 0) return 0;
          return Math.min(60000, Math.round(n));
        })(),
      };
      if (stEl) patch.stream = stEl.checked;
      if (stTempEl) patch.sendTemperature = stTempEl.checked;
      patch.supportsVision = modal.querySelector('#tr_ep_vision')?.checked !== false;
      return patch;
    })() : null;
    cfg = updateConfig((draft) => {
      if (isProfile) {
        draft.stProfileId = profileVal;
      } else if (epId && epPatch) {
        const target = (draft.endpoints || []).find((x) => x.id === epId);
        if (target) Object.assign(target, epPatch);
      }
    }, { fieldGroup: 'endpoints' });
    syncAllRoutingDisplays();
  };

  const syncAllRoutingDisplays = () => {
    renderModuleRoutingCard(modal);
    renderCasualRoutingCard(modal);
    renderPersonaMemoryCard(modal);
    refreshChatHeaderBadges(modal);
    renderChatLog(modal);
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
  };

  (() => {
    const mfInp = modal.querySelector('#tr_ep_model_filter');
    if (!mfInp) return;
    let mfTimer = null;
    mfInp.addEventListener('input', (e) => {
      const val = e.target.value;
      if (mfTimer) clearTimeout(mfTimer);
      mfTimer = setTimeout(() => {
        mfTimer = null;
        const ep = getEditingEndpoint();
        renderModelPicker(modal, ep, val);
      }, 150);
    });
    registerWorkbenchCleanup(() => { if (mfTimer) { clearTimeout(mfTimer); mfTimer = null; } });
  })();
  modal.querySelector('#tr_ep_model_sel')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    modal.querySelector('#tr_ep_model').value = val;
    saveCurrentApiFields();
    showToast(`已切换模型：${val}`);
  });

  // 输入框失焦/变更时自动持久化，避免切换标签页或关闭窗口时丢失未点保存的改动
  ['#tr_ep_name', '#tr_ep_url', '#tr_ep_key', '#tr_ep_model', '#tr_ep_temp', '#tr_ep_maxtok', '#tr_ep_stream', '#tr_ep_send_temp', '#tr_ep_vision', '#tr_st_profile_sel'].forEach((selId) => {
    const el = modal.querySelector(selId);
    if (el) {
      el.addEventListener('change', () => saveCurrentApiFields());
      el.addEventListener('blur', () => saveCurrentApiFields());
    }
  });

  modal.querySelector('#tr_jb_trim')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    cfg = updateConfig((draft) => {
      draft.jbTrimRolls = checked;
    }, { fieldGroup: 'preset' });
  });
  modal.querySelector('#tr_jb_preset_sel')?.addEventListener('change', (e) => {
    modal._editingPresetId = String(e.target.value || '');
    renderSettingsTab(modal);
  });
  modal.querySelector('#tr_jb_set_default')?.addEventListener('click', () => {
    const targetId = String(modal._editingPresetId ?? cfg.activeLlmPresetId ?? '');
    cfg = updateConfig((draft) => {
      draft.activeLlmPresetId = targetId || '__builtin_jb__';
      draft.jbToolSink = targetId !== 'none';
    }, { fieldGroup: 'preset' });
    renderSettingsTab(modal);
    const label = targetId === 'none'
      ? '⭐ 已将「不使用破限（纯直连）」设为全局默认'
      : (targetId === '__st_main_preset__'
        ? '⭐ 已将「酒馆当前主预设」设为全局默认破限'
        : (targetId ? `⭐ 已将「${(cfg.llmPresets || []).find((p) => p.id === targetId)?.name || ''}」设为全局默认破限` : '⭐ 已将「脚本内置破限（ToolCall）」设为全局默认'));
    showToast(label);
  });
  modal.querySelector('#tr_jb_preset_regex')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    cfg = updateConfig((draft) => {
      draft.applyStPromptRegex = checked;
    }, { fieldGroup: 'preset' });
    renderSettingsTab(modal);
  });
  modal.querySelector('#tr_jb_preset_import')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed = parseImportedLlmPreset(file.name, rawText);
      if (!parsed.entries || parsed.entries.length === 0) {
        throw new Error('未在 JSON 文件中解析到有效条目');
      }
      modal._editingPresetId = parsed.id;
      cfg = updateConfig((draft) => {
        draft.llmPresets = Array.isArray(draft.llmPresets) ? draft.llmPresets : [];
        draft.llmPresets.push(parsed);
      }, { fieldGroup: 'preset' });
      renderSettingsTab(modal);
      const cnt = parsed.entries.filter((x) => !x.lockedCore && x.enabled !== false).length;
      showToast(`✅ 已导入预设「${parsed.name}」（共 ${cnt} 条），如需设为默认请点「⭐ 设为全局默认」`);
    } catch (err) {
      showToast(`导入预设失败：${err?.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });
  modal.querySelector('#tr_jb_preset_export')?.addEventListener('click', () => {
    let exportName = '幕后工坊默认破限预设';
    let exportEntries = [];
    const editPid = modal._editingPresetId !== undefined ? modal._editingPresetId : (cfg.activeLlmPresetId || '');
    const activeCustom = (cfg.llmPresets || []).find((p) => p.id === editPid) || null;
    if (activeCustom) {
      normalizePresetEntries(activeCustom);
      exportName = activeCustom.name || '导入预设';
      exportEntries = (activeCustom.entries || []).map((ent) => ({
        id: ent.id,
        name: ent.name,
        role: ent.role,
        content: ent.content,
        enabled: ent.enabled !== false,
        ...(ent.lockedCore ? { lockedCore: true } : {}),
      }));
    } else if (editPid === '__st_main_preset__') {
      const stMsgs = readSTMainPresetMessages();
      if (!stMsgs.length) return showToast('酒馆当前主预设中没有可导出的有效条目', true);
      exportName = '酒馆当前主预设';
      exportEntries = stMsgs.map((m, idx) => ({
        id: `st_${idx + 1}`,
        name: `主预设条目_${idx + 1}`,
        role: m.role,
        content: m.content,
        enabled: true,
      }));
    } else if (editPid === 'none') {
      return showToast('当前为「纯直连（不使用破限）」，无预设条目可导出', true);
    } else {
      exportEntries = JB_ENTRIES.map((ent, idx) => ({
        id: ent.id || `jb_${idx + 1}`,
        name: ent.name || `默认条目_${idx + 1}`,
        role: ent.role,
        content: ent.content,
        enabled: true,
      }));
    }
    const exportObj = { [exportName]: { entries: exportEntries } };
    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const doc = getTopWin().document;
    const a = doc.createElement('a');
    a.href = url;
    a.download = `幕后工坊预设_${String(exportName).replace(/[\\/:*?"<>|]/g, '_')}.json`;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`📤 已导出预设「${exportName}」`);
  });
  modal.querySelector('#tr_jb_preset_del')?.addEventListener('click', () => {
    const editPid = modal._editingPresetId !== undefined ? modal._editingPresetId : (cfg.activeLlmPresetId || '');
    const cur = (cfg.llmPresets || []).find((p) => p.id === editPid) || null;
    if (!cur) return showToast('当前未选中可删除的导入预设', true);
    const doDel = () => {
      const deletedPreId = cur.id;
      let resetCnt = 0;
      cfg = updateConfig((draft) => {
        draft.llmPresets = (draft.llmPresets || []).filter((p) => p.id !== deletedPreId);
        if (draft.activeLlmPresetId === deletedPreId) draft.activeLlmPresetId = '__builtin_jb__';
        resetCnt = typeof cleanupDeletedRouteRefs === 'function' ? cleanupDeletedRouteRefs(draft, { deletedPresetId: deletedPreId }) : 0;
      }, { fieldGroup: 'preset' });
      modal._editingPresetId = cfg.activeLlmPresetId || '';
      if (modal._syncRoutingDraftFromCfg) modal._syncRoutingDraftFromCfg();
      renderSettingsTab(modal);
      showToast(resetCnt > 0 ? `🗑 已删除「${cur.name}」，${resetCnt} 个关联模块已回退全局` : `🗑 已删除预设「${cur.name}」`);
    };
    if (typeof modal._openLlmDelConfirm === 'function') {
      modal._openLlmDelConfirm('🗑 删除导入预设', `确定要删除已导入预设 <b>${esc(cur.name)}</b> 吗？`, doDel);
    } else {
      doDel();
    }
  });

  modal.querySelector('#tr_api_save_btn')?.addEventListener('click', () => {
    saveCurrentApiFields();
    renderSettingsTab(modal);
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    if (msgEl && cfg.apiMode !== 'profile' && ep) {
      msgEl.textContent = `已保存：${ep.name}（${ep.model || '未填模型'}）`;
    }
    showToast('✅ 已保存接口配置（已同步写入本机缓存与数据库）');
  });
  modal.querySelector('#tr_fetch_models_btn')?.addEventListener('click', singleClick(async () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    msgEl.textContent = '正在拉取模型列表...';
    try {
      const ids = await fetchRelayModels(ep.baseUrl, ep.apiKey);
      const epId = ep.id;
      const nextModel = (ids.length > 0 && (!ep.model || !ids.includes(ep.model))) ? ids[0] : null;
      if (nextModel) modal.querySelector('#tr_ep_model').value = nextModel;
      cfg = updateConfig((draft) => {
        const target = (draft.endpoints || []).find((x) => x.id === epId);
        if (target) {
          target.models = ids;
          if (nextModel) target.model = nextModel;
        }
      }, { fieldGroup: 'endpoints' });
      const updatedEp = (cfg.endpoints || []).find((x) => x.id === epId) || ep;
      const flt = modal.querySelector('#tr_ep_model_filter');
      if (flt) flt.value = '';
      renderModelPicker(modal, updatedEp, '');
      refreshChatHeaderBadges(modal);
      if (ids.length > 0) {
        msgEl.textContent = `已拉取 ${ids.length} 个模型，请在下方下拉框直接选择`;
        showToast(`✅ 拉取成功（${ids.length} 个模型），可在下拉框切换`);
      } else {
        msgEl.textContent = '接口连通但返回模型列表为空（0 个模型），可直接手动输入模型名';
        showToast('⚠️ 接口返回 0 个模型，可直接手动填写模型名');
      }
    } catch (err) {
      msgEl.textContent = err.message || String(err);
      showToast(err.message || '拉取失败', true);
    }
  }));

  // 各部门独立路由与工作记录事件（默认展示「统筹」）
  const DEFAULT_ROUTING_MOD_KEY = 'preset';
  modal._routingModKey = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
  modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  modal._syncRoutingDraftFromCfg = () => {
    modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
  };
  const ensureDraftSlot = (k) => {
    if (!modal._routingDraft || typeof modal._routingDraft !== 'object') {
      modal._routingDraft = JSON.parse(JSON.stringify(cfg.moduleRouting || {}));
    }
    if (!modal._routingDraft[k]) {
      modal._routingDraft[k] = (k === 'taopi')
        ? { api: '', preset: '' }
        : { api: '', preset: '', memMode: 'disabled', keepRounds: (k === 'card_mod' || k === 'preset') ? 25 : 15 };
    }
    return modal._routingDraft[k];
  };
  modal.querySelector('#tr_rt_mod_sel')?.addEventListener('change', (e) => {
    modal._routingModKey = e.target.value || DEFAULT_ROUTING_MOD_KEY;
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_api_sel')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.api = String(e.target.value || '');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_preset_sel')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.preset = String(e.target.value || '');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_mem_mode')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.memMode = String(e.target.value || 'ai');
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_mem_rounds')?.addEventListener('change', (e) => {
    const slot = ensureDraftSlot(modal._routingModKey || DEFAULT_ROUTING_MOD_KEY);
    slot.keepRounds = Number(e.target.value) || 6;
    renderModuleRoutingCard(modal);
  });
  modal.querySelector('#tr_rt_reset_btn')?.addEventListener('click', () => {
    const k = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
    modal._routingDraft[k] = (k === 'taopi')
      ? { api: '', preset: '' }
      : { api: '', preset: '', memMode: 'disabled', keepRounds: (k === 'card_mod' || k === 'preset') ? 25 : 15 };
    renderModuleRoutingCard(modal);
    showToast('已重置当前模块草稿，点「保存并应用」生效');
  });
  modal._syncCasualDraftFromCfg = () => {
    modal._casualDraft = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(cfg.casualChatRouting)
      : { enabled: false, api: '', routerMode: 'hybrid' };
  };
  modal._syncCasualDraftFromCfg();
  modal.querySelector('#tr_casual_enabled')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.enabled = Boolean(e.target.checked);
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_api_sel')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.api = String(e.target.value || '').trim();
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_mode_sel')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.routerMode = e.target.value === 'hybrid' ? 'hybrid' : 'local';
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_vision')?.addEventListener('change', (e) => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.supportsVision = Boolean(e.target.checked);
    renderCasualRoutingCard(modal);
  });
  modal.querySelector('#tr_casual_save_btn')?.addEventListener('click', () => {
    const nextCasual = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(modal._casualDraft)
      : { enabled: false, api: '', routerMode: 'hybrid' };
    cfg = updateConfig((draft) => {
      draft.casualChatRouting = nextCasual;
    }, { fieldGroup: 'routing' });
    modal._syncCasualDraftFromCfg();
    syncAllRoutingDisplays();
    const cr = typeof resolveCasualChatRoute === 'function' ? resolveCasualChatRoute(cfg) : null;
    showToast(cr?.active ? `✅ 闲聊分流已生效（${cr.apiLabel}）` : (cfg.casualChatRouting?.enabled ? '✅ 已保存（未配置有效闲聊端点，当前全部兜底走各模块默认模型）' : '✅ 已关闭日常闲聊分流，全部恢复各模块默认模型'));
  });
  modal.querySelector('#tr_casual_clear_btn')?.addEventListener('click', () => {
    if (!modal._casualDraft) modal._syncCasualDraftFromCfg();
    modal._casualDraft.api = '';
    const nextCasual = typeof normalizeCasualChatRouting === 'function'
      ? normalizeCasualChatRouting(modal._casualDraft)
      : { enabled: false, api: '', routerMode: 'hybrid' };
    cfg = updateConfig((draft) => {
      draft.casualChatRouting = nextCasual;
    }, { fieldGroup: 'routing' });
    modal._syncCasualDraftFromCfg();
    syncAllRoutingDisplays();
    showToast('已清空闲聊端点，全部恢复走各模块默认模型兜底');
  });

  modal._syncPersonaMemDraftFromCfg = () => {
    const pm = cfg.personaMemory && typeof cfg.personaMemory === 'object' ? cfg.personaMemory : {};
    modal._pmemDraft = {
      mode: pm.mode === 'ai' ? 'ai' : 'local',
      cycleRounds: Math.max(5, Math.min(200, Math.round(Number(pm.cycleRounds) || 50))),
    };
  };
  modal._syncPersonaMemDraftFromCfg();
  modal.querySelector('#tr_pmem_mode_sel')?.addEventListener('change', (e) => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    modal._pmemDraft.mode = e.target.value === 'ai' ? 'ai' : 'local';
    renderPersonaMemoryCard(modal);
  });
  modal.querySelector('#tr_pmem_cycle_sel')?.addEventListener('change', (e) => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    modal._pmemDraft.cycleRounds = Math.max(5, Math.min(200, Math.round(Number(e.target.value) || 50)));
    renderPersonaMemoryCard(modal);
  });
  modal.querySelector('#tr_pmem_save_btn')?.addEventListener('click', () => {
    if (!modal._pmemDraft) modal._syncPersonaMemDraftFromCfg();
    const nextPmem = {
      mode: modal._pmemDraft.mode === 'ai' ? 'ai' : 'local',
      cycleRounds: Math.max(5, Math.min(200, Math.round(Number(modal._pmemDraft.cycleRounds) || 50))),
    };
    cfg = updateConfig((draft) => {
      draft.personaMemory = nextPmem;
    }, { fieldGroup: 'memory' });
    modal._syncPersonaMemDraftFromCfg();
    renderPersonaMemoryCard(modal);
    renderChatLog(modal);
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
    showToast(cfg.personaMemory.mode === 'ai'
      ? `✅ 已保存：全员个人记忆每满 ${cfg.personaMemory.cycleRounds} 轮自动 AI 封存回忆卡`
      : `✅ 已保存：全员个人记忆脚本本地滚动保留最近 ${cfg.personaMemory.cycleRounds} 轮`);
  });
  const getPmemTargetInfo = () => {
    const sel = modal.querySelector('#tr_pmem_target_sel');
    const pid = String(sel?.value || 'all');
    if (pid === 'all') return { pid: 'all', label: '全员', fileTag: '全员记忆' };
    const pObj = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getById === 'function' ? MKW_Personas.getById(pid) : null;
    const nm = pObj?.nickname || pObj?.name || pid;
    return { pid, label: `「${nm}」`, fileTag: `${nm}记忆` };
  };
  modal.querySelector('#tr_pmem_export_btn')?.addEventListener('click', singleClick(async () => {
    if (typeof exportAllPersonaMemoryBundle !== 'function') return;
    const info = getPmemTargetInfo();
    try {
      const bundle = await exportAllPersonaMemoryBundle(info.pid);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const topDoc = getTopWin().document;
      const a = topDoc.createElement('a');
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      a.href = url;
      a.download = `幕后工坊_${info.fileTag}_${stamp}.json`;
      topDoc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`📤 已导出${info.label}的个人记忆与好感度备份`);
    } catch (err) {
      showToast(`导出失败：${err?.message || err}`, true);
    }
  }));
  modal.querySelector('#tr_pmem_import_btn')?.addEventListener('click', () => {
    modal.querySelector('#tr_pmem_import_file')?.click();
  });
  modal.querySelector('#tr_pmem_clear_all_btn')?.addEventListener('click', () => {
    const info = getPmemTargetInfo();
    const isAll = info.pid === 'all';
    const runHardClear = async () => {
      try {
        if (typeof clearPersonaMemoriesHard === 'function') {
          await clearPersonaMemoriesHard(info.pid);
        } else if (typeof clearAllPersonaMemoriesHard === 'function') {
          await clearAllPersonaMemoriesHard();
        }
        renderPersonaMemoryCard(modal);
        renderChatLog(modal);
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
        showToast(`🗑 已彻底物理删除${info.label}的跨卡个人记忆与好感度记录`);
      } catch (err) {
        showToast(`删除失败：${err?.message || err}`, true);
      }
    };
    if (typeof modal._openLlmDelConfirm === 'function') {
      modal._openLlmDelConfirm(
        isAll ? '⚠️ 确认永久删除全部 全员记忆' : `⚠️ 确认永久删除${info.label}的记忆`,
        isAll
          ? '此操作将<strong>一次性物理清除全员</strong>的跨卡私聊原文、长期回忆卡、核心档案与好感度/羁绊记录，删除后无法恢复。<br/><br/><span style="color:var(--tr-warn,#b45309);font-weight:700;">💡 强烈建议先点「📤 导出」保存本地备份，确认无误后再执行删除！</span>'
          : `此操作将<strong>永久物理清除${esc(info.label)}</strong>的跨卡私聊原文、长期回忆卡、核心档案与好感度/羁绊记录（不影响其他 9 位同事），删除后无法恢复。<br/><br/><span style="color:var(--tr-warn,#b45309);font-weight:700;">💡 强烈建议先点「📤 导出」保存备份后再执行删除！</span>`,
        runHardClear,
      );
    } else {
      runHardClear();
    }
  });
  modal.querySelector('#tr_pmem_import_file')?.addEventListener('change', async (e) => {
    const file = e.target?.files?.[0];
    if (!file || typeof importAllPersonaMemoryBundle !== 'function') return;
    const info = getPmemTargetInfo();
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importAllPersonaMemoryBundle(parsed, info.pid);
      if (res?.ok && res.count > 0) {
        renderPersonaMemoryCard(modal);
        renderChatLog(modal);
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('preset:refresh'); } catch {}
        try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit('diag:refresh'); } catch {}
        showToast(info.pid === 'all'
          ? `📥 已恢复 ${res.count} 位同事的长期记忆与好感度备份`
          : `📥 已恢复${info.label}的长期记忆与好感度备份`);
      } else {
        showToast('备份文件格式无效或不包含所选同事的记忆数据', true);
      }
    } catch (err) {
      showToast(`导入失败：${err?.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });

  modal.querySelector('#tr_rt_save_btn')?.addEventListener('click', () => {
    const nextRouting = typeof normalizeModuleRouting === 'function'
      ? normalizeModuleRouting(modal._routingDraft)
      : JSON.parse(JSON.stringify(modal._routingDraft || {}));
    cfg = updateConfig((draft) => {
      draft.moduleRouting = nextRouting;
    }, { fieldGroup: 'routing' });
    modal._syncRoutingDraftFromCfg();
    syncAllRoutingDisplays();
    showToast('✅ 各部门路由与工作记录配置已保存并应用');
  });
  modal.querySelector('#tr_rt_test_btn')?.addEventListener('click', () => {
    const k = modal._routingModKey || DEFAULT_ROUTING_MOD_KEY;
    const route = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, k) : null;
    if (!route) return;
    const memInfo = route.hasMemory ? ` · 工作记录:${route.memMode}(${route.keepRounds}轮)` : ' · 无工作记录';
    showToast(`当前生效 [${route.moduleLabel}]：${route.apiLabel} · 破限:${route.presetLabel}${memInfo}`);
  });

  modal.querySelector('#tr_api_test_btn')?.addEventListener('click', singleClick(async () => {
    saveCurrentApiFields();
    const ep = getEditingEndpoint();
    const msgEl = modal.querySelector('#tr_api_test_msg');
    msgEl.textContent = '正在测试连接...';
    try {
      const testCfg = ep ? { ...cfg, activeEndpointId: ep.id } : cfg;
      const reply = await testApiConnection(testCfg);
      msgEl.textContent = `连接正常：${reply.slice(0, 40)}`;
      showToast('🟢 接口连接测试成功');
    } catch (err) {
      msgEl.textContent = `测试失败：${err.message || err}`;
      showToast(`🔴 ${err.message || err}`, true);
    }
  }));

  modal.querySelector('#tr_kb_file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      showToast('正在解析并导入外挂知识库...');
      const res = await importExternalKbFile(file);
      const bigTip = res.isLarge ? '（超大库建议优先用在线《同人图鉴》更省内存）' : '';
      showToast(`✅ 已导入《${res.name}》（${res.count.toLocaleString()} 条）${bigTip}`);
      renderKnowledgeStatus(modal);
    } catch (err) {
      showToast(`导入失败：${err.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  });
  modal.querySelector('#tr_kb_clear')?.addEventListener('click', async () => {
    await removeLocalKb();
    renderKnowledgeStatus(modal);
    showToast('已清空本地外挂知识库');
  });

  modal.querySelector('#tr_snap_refresh')?.addEventListener('click', () => renderSnapshotList(modal));
}
