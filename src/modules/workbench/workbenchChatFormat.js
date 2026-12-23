// ===== src/modules/workbench/workbenchChatFormat.js =====
// 策划页工作回复格式化、HTML 预览、图片压缩、世界书预算角标与附件栏（重构批次5自 workbench/ui.js 拆出）

let _wbMemInjWarn = { key: '', ts: 0, tokens: 0, chars: 0, pending: false };

function formatAssistantReplyHtml(rawContent, ops = []) {
  const resClean = typeof cleanAssistantDisplayText === 'function'
    ? cleanAssistantDisplayText(
        rawContent,
        (obj) => Boolean(obj && (Array.isArray(obj.operations) || Array.isArray(obj.cardOperations) || Array.isArray(obj.globalOperations) || Array.isArray(obj.regexOperations) || Array.isArray(obj.scriptOperations) || Array.isArray(obj.presetOperations) || Array.isArray(obj.exportFiles)))
      )
    : { text: String(rawContent || '').trim(), jsonBlocks: [] };
  const cleanText = resClean.text;
  const jsonBlocks = resClean.jsonBlocks;

  let html = '';
  if (cleanText) {
    html += `<div class="tr-msg-body">${typeof renderWorkReplyMarkdown === 'function' ? renderWorkReplyMarkdown(cleanText, esc) : esc(cleanText)}</div>`;
  } else {
    const previewLines = ops.slice(0, 12).map((o) => {
      if (o.target) return `• [角色卡:${o.target}] ${o.scriptName || o.name || o.field || ''} (${o.action || 'patch'})`;
      return `• [${o.action || 'create'}] 《${o.book || ''}》 ${o.comment || `uid:${o.uid ?? '新'}`}`;
    });
    if (ops.length > 12) previewLines.push(`• ...共 ${ops.length} 条改动`);
    html += `<div class="tr-msg-body">已生成 ${ops.length} 条世界书/角色卡改动补丁：\n${esc(previewLines.join('\n'))}</div>`;
  }

  const previewSnippet = extractHtmlPreviewFromOps(ops);
  if (previewSnippet) {
    const srcDocHtml = buildSandboxPreviewDoc(previewSnippet);
    html += `<details class="tr-preview-fold"><summary>👁️ 展开状态栏/美化实时沙盒预览（模拟渲染）</summary><div class="tr-sandbox-slot" data-srcdoc="${esc(srcDocHtml)}"></div></details>`;
  }

  if (jsonBlocks.length > 0) {
    html += `<details class="tr-json-fold"><summary>📦 展开原始 JSON 补丁（共 ${ops.length} 条改动）</summary><pre class="tr-pre" style="margin-top:6px;">${esc(jsonBlocks.join('\n\n'))}</pre></details>`;
  }
  return html;
}


function extractHtmlPreviewFromOps(ops = []) {
  const htmlRe = /<(div|style|table|details|section|header|main|article|svg|span|p)\b/i;
  for (const op of (ops || [])) {
    if (!op) continue;
    if ((op.target === 'regex' || op.target === 'global_regex') && typeof op.replaceString === 'string' && htmlRe.test(op.replaceString)) {
      return op.replaceString;
    }
    if (typeof op.content === 'string' && htmlRe.test(op.content)) {
      return op.content;
    }
    if (Array.isArray(op.patches)) {
      for (const p of op.patches) {
        if (typeof p?.replace === 'string' && htmlRe.test(p.replace)) {
          return p.replace;
        }
      }
    }
  }
  return '';
}

function buildSandboxPreviewDoc(rawHtml) {
  let sample = String(rawHtml || '');
  sample = sample.replace(/\{\{\s*getvar::([^:}]+)\s*\}\}/gi, (_, k) => `[${k.trim()}]`);
  sample = sample.replace(/\{\{\s*user\s*\}\}/gi, '主角');
  sample = sample.replace(/\{\{\s*char\s*\}\}/gi, '角色');
  sample = sample.replace(/\$1/g, '“今晚的雪下得真大，先找家茶馆坐会儿吧。”');
  sample = sample.replace(/\$(\d+)/g, (_, n) => `[示例内容${n}]`);
  const dark = resolveDarkTheme();
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;padding:8px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;font-size:13px;background:${dark ? '#141824' : '#f7f8fa'};color:${dark ? '#f3f4f8' : '#141824'};word-break:break-word;transition:background .15s,color .15s;}
    body.light{background:#f7f8fa;color:#141824;}
    body.dark{background:#141824;color:#f3f4f8;}
    *{box-sizing:border-box;max-width:100%;}
    .mk-pv-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding-bottom:6px;border-bottom:1px dashed rgba(128,128,128,.35);font-size:11px;opacity:.85;}
    .mk-pv-btn{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:2px 8px;font-size:11px;cursor:pointer;}
    .mk-pv-user{text-align:right;margin-bottom:8px;font-size:12px;opacity:.8;}
    .mk-pv-user span{display:inline-block;padding:6px 10px;border-radius:12px;background:rgba(40,84,70,.16);}
  </style></head><body class="${dark ? 'dark' : 'light'}">
    <div class="mk-pv-bar"><span>🧪 独立隔离沙盒预览（尚未写入酒馆）</span><button class="mk-pv-btn" onclick="document.body.className=document.body.className==='dark'?'light':'dark'">🌓 切深/浅底</button></div>
    <div class="mk-pv-user"><span>玩家示例：今天天气不错，状态栏和气泡正常吗？</span></div>
    <div class="mes_text">${sample}</div>
  </body></html>`;
}

async function compressImageToDataUrl(file, maxSide = 1280) {
  const topDoc = getTopWin().document;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const w = img.naturalWidth || img.width || maxSide;
    const h = img.naturalHeight || img.height || maxSide;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = topDoc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function _psMemWarnShouldRefresh(key) {
  if (_wbMemInjWarn.pending) return false;
  if (_wbMemInjWarn.key !== key) return true;
  return (Date.now() - _wbMemInjWarn.ts) >= 5000;
}

function updateWbBudgetBadge(modal) {
  const badge = modal?.querySelector?.('#tr_wb_budget_badge');
  const estFn = typeof estimateAttachmentTokens === 'function'
    ? estimateAttachmentTokens
    : (t) => Math.ceil(String(t || '').length / 3);
  const imgTokUnit = 1000;
  const imgWindowCap = (typeof ATT_IMAGE_SLIDING_WINDOW === 'number' && ATT_IMAGE_SLIDING_WINDOW > 0) ? ATT_IMAGE_SLIDING_WINDOW : 4;
  const curCardKey = activeChatCardKey || getChatSessionCardKey();
  let activeChatPersona = null;
  try {
    activeChatPersona = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function')
      ? MKW_Personas.getActivePersona('chat', curCardKey)
      : null;
  } catch {}
  const wbMemKey = String(activeChatPersona?.id || '') + '|' + String(curCardKey || '');
  if (activeChatPersona?.id
    && (_psMemWarnShouldRefresh(wbMemKey))
    && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.estimateCrossCardMemoryInjection === 'function') {
    _wbMemInjWarn = { ..._wbMemInjWarn, pending: true };
    Promise.resolve(MKW_Personas.estimateCrossCardMemoryInjection({ dept: 'chat', cardKey: curCardKey })).then((st) => {
      _wbMemInjWarn = { key: wbMemKey, ts: Date.now(), tokens: Number(st?.tokens) || 0, chars: Number(st?.chars) || 0, pending: false };
      try { updateWbBudgetBadge(modal); } catch {}
    }).catch(() => { _wbMemInjWarn.pending = false; });
  }
  const memoryTokens = _wbMemInjWarn.key === wbMemKey ? (Number(_wbMemInjWarn.tokens) || 0) : 0;
  const memoryWarnLimit = (typeof MKW_Personas !== 'undefined' && Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS) > 0)
    ? Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS)
    : 300000;
  const memoryOver = memoryTokens > memoryWarnLimit;

  // 1. 基础提示词 + 压缩备忘估算
  const baseTokens = 2500 + estFn(chatSummary);

  // 2. 角色卡与已勾选世界书上下文估算（基于同步缓存，不阻塞 UI）
  let ctxTokens = 0;
  try {
    if (cfg?.context?.includeCharCard !== false && typeof getCurrentCharInfo === 'function') {
      const ch = getCurrentCharInfo()?.char;
      if (ch) {
        const chData = ch.data || ch;
        ctxTokens += estFn([
          chData.description,
          chData.personality,
          chData.scenario,
          chData.first_mes,
          chData.system_prompt,
        ].filter(Boolean).join('\n'));
      }
    }
    if (cfg?.context?.includeSourceBooks !== false) {
      const wbSelMap = cfg?.context?.worldbookSelections && typeof cfg.context.worldbookSelections === 'object'
        ? cfg.context.worldbookSelections
        : null;
      const selBooks = wbSelMap
        ? Object.keys(wbSelMap).filter((k) => wbSelMap[k] && (wbSelMap[k].all || (Array.isArray(wbSelMap[k].uids) && wbSelMap[k].uids.length > 0)))
        : (Array.isArray(cfg?.selectedBooks) ? cfg.selectedBooks : []);
      const legacyUids = cfg?.selectedEntryUids && typeof cfg.selectedEntryUids === 'object' ? cfg.selectedEntryUids : {};
      for (const bName of selBooks) {
        const entries = wbEntriesCache.get(bName);
        if (!Array.isArray(entries)) continue;
        const rule = wbSelMap ? wbSelMap[bName] : null;
        const pickedUids = rule
          ? (rule.all ? null : new Set((Array.isArray(rule.uids) ? rule.uids : []).map(String)))
          : (Array.isArray(legacyUids[bName]) && legacyUids[bName].length > 0 ? new Set(legacyUids[bName].map(String)) : null);
        const tokCache = getWbBookBadgeTokenCache(entries, estFn);
        if (!pickedUids) {
          ctxTokens += tokCache.allEnabledTok;
          continue;
        }
        for (const en of entries) {
          if (!en) continue;
          const key = String(en.uid ?? en.id ?? '');
          if (!pickedUids.has(key)) continue;
          ctxTokens += tokCache.byKey.get(key) || 0;
        }
      }
    }
  } catch {}

  // 3. 可见历史（按 computeVisibleMessageFlags 过滤）+ 实际保留最近工作轮数（keepRounds）+ 自动保活 4 图滑动窗口
  const visFlags = (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function')
    ? MKW_Personas.computeVisibleMessageFlags(chatHistory, 'chat', curCardKey)
    : chatHistory.map(() => true);
  let histKeepRounds = 0;
  let histPool = [];
  try {
    const modRoute = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(cfg, 'card_mod') : null;
    histKeepRounds = Math.max(1, Number(modRoute?.keepRounds) || 25);
    const keepMsgLimit = Math.max(2, histKeepRounds * 2);
    const allActivePool = chatHistory.filter((m) => m && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice');
    histPool = allActivePool.slice(-keepMsgLimit);
    if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.selectHistoryWindowWithWorkReserve === 'function') {
      histPool = MKW_Personas.selectHistoryWindowWithWorkReserve(allActivePool, keepMsgLimit, { isCasualTurn: false });
    }
    histPool = histPool.filter((m, idx, arr) => {
      const chatIdx = chatHistory.indexOf(m);
      if (chatIdx < 0 || !visFlags[chatIdx]) return false;
      const isLatestUser = idx === arr.length - 1 && m.role === 'user';
      if (!isLatestUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
        && MKW_Personas.isOtherPersonaPureChatMsg(m, arr[idx + 1], 'chat', curCardKey)) return false;
      return true;
    });
  } catch {
    histPool = chatHistory.filter((m, i) => m && visFlags[i] && !m.isError && !m.archivedInSummary && !m.isMemNotice && m.role !== 'notice');
  }
  let histTokens = 0;
  let retainedImgCount = 0;
  const pendingImgCount = pendingAttachments.filter((a) => a && a.kind === 'image' && a.dataUrl).length;
  retainedImgCount += pendingImgCount;

  for (let i = histPool.length - 1; i >= 0; i--) {
    const m = histPool[i];
    if (!m || m.isError || m.archivedInSummary || m.isMemNotice || m.role === 'notice') continue;
    const isRecent = i >= histPool.length - 4;
    let histTxt = m.role === 'assistant' && !isRecent && typeof slimHistoricalReply === 'function'
      ? slimHistoricalReply(m.content)
      : String(m.content || '');
    if (m.role === 'assistant' && typeof foldOldJsonPatchBlocksForApi === 'function') histTxt = foldOldJsonPatchBlocksForApi(histTxt);
    histTokens += estFn(histTxt);
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    for (let j = atts.length - 1; j >= 0; j--) {
      const a = atts[j];
      if (!a || a.muted) continue;
      if (a.kind === 'text' && a.text) {
        histTokens += Number(a.tokens) || estFn(a.text);
      } else if (a.kind === 'image' && a.dataUrl) {
        if (a.forceWake || retainedImgCount < imgWindowCap) {
          retainedImgCount++;
        }
      }
    }
  }

  // 4. 待发送输入框与待发文本附件
  let pendingTokens = estFn(modal?.querySelector?.('#tr_user_input')?.value || '');
  for (const a of pendingAttachments) {
    if (!a) continue;
    if (a.kind === 'text' && a.text) {
      pendingTokens += Number(a.tokens) || estFn(a.text);
    }
  }
  // 4.5 附带聊天记录楼层估算（与实际发送的 extractChatFloors 口径一致）
  let floorTokens = 0;
  let floorCount = 0;
  try {
    if (cfg?.context?.floorMode && cfg.context.floorMode !== 'none' && typeof extractChatFloors === 'function') {
      const flInfo = extractChatFloors(cfg.context);
      if (flInfo && flInfo.count > 0) {
        floorCount = flInfo.count;
        floorTokens = estFn(flInfo.text || '');
      }
    }
  } catch {}

  // 4.6 已手动勾选的技术资产（预设条目 / 角色卡局部正则 / 角色卡局部脚本，默认全不选为 0）
  let techTokens = 0;
  let techCount = 0;
  try {
    const sel = typeof getPlannerTechSelection === 'function' ? getPlannerTechSelection(curCardKey) : { preset: [], regex: [], scripts: [] };
    const wantPreset = new Set(Array.isArray(sel.preset) ? sel.preset : []);
    const wantRx = new Set(Array.isArray(sel.regex) ? sel.regex : []);
    const wantSc = new Set(Array.isArray(sel.scripts) ? sel.scripts : []);
    if (wantPreset.size > 0) {
      const oai = getSTContext()?.chatCompletionSettings || getTopWin()?.oai_settings || null;
      const prompts = Array.isArray(oai?.prompts) ? oai.prompts : [];
      for (let pi = 0; pi < prompts.length; pi++) {
        const p = prompts[pi];
        if (!p) continue;
        const id = String(p.identifier || p.id || ('pm_' + pi));
        if (!wantPreset.has(id)) continue;
        techCount++;
        const body = String(p.content || '');
        techTokens += estFn(body);
      }
    }
    if ((wantRx.size > 0 || wantSc.size > 0) && typeof inspectCurrentCharacterCard === 'function') {
      const techInfo = inspectCurrentCharacterCard();
      if (techInfo && techInfo.available) {
        const rxs = Array.isArray(techInfo.regexScripts) ? techInfo.regexScripts : [];
        const scripts = Array.isArray(techInfo.rawSnapshot?.tavern_helper?.scripts) ? techInfo.rawSnapshot.tavern_helper.scripts : (Array.isArray(techInfo.rawSnapshot?.tavern_helper) ? techInfo.rawSnapshot.tavern_helper : []);
        for (const r of rxs) {
          const id = String(r.id || r.scriptName || '');
          if (!wantRx.has(id)) continue;
          techCount++;
          const body = String(r.findRegex || '') + String(r.replaceString || '');
          techTokens += estFn(body);
        }
        for (const sc of scripts) {
          const id = String(sc.id || sc.name || '');
          if (!wantSc.has(id)) continue;
          techCount++;
          const body = String(sc.content || '');
          techTokens += estFn(body);
        }
      }
    }
  } catch {}

  // 4.7 策划文件篮（全量启用文件；文件库使用自己的 cardKey，不能拿聊天会话 key 代替）
  let refsTokens = 0;
  let refsCount = 0;
  let refsTotal = 0;
  try {
    const fileBasketCardKey = typeof getPlannerRefCardKey === 'function'
      ? getPlannerRefCardKey()
      : ((typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.getCardKey === 'function') ? MKW_FileLibrary.getCardKey() : curCardKey);
    if (typeof MKW_FileLibrary !== 'undefined') {
      if (typeof MKW_FileLibrary.getPlannerBasket === 'function') refsTotal = MKW_FileLibrary.getPlannerBasket(fileBasketCardKey).length;
      if (typeof MKW_FileLibrary.resolveRefs === 'function') {
        const refs = MKW_FileLibrary.resolveRefs(fileBasketCardKey);
        refsCount = refs.length;
        for (const f of refs) {
          const body = String(f?.content || '');
          refsTokens += estFn(body);
        }
      }
    }
  } catch {}

  const imgTokens = retainedImgCount * imgTokUnit;
  const total = baseTokens + ctxTokens + floorTokens + techTokens + refsTokens + histTokens + pendingTokens + imgTokens + memoryTokens;

  if (badge) {
    const label = total >= 10000
      ? `约 ${(total / 10000).toFixed(1)}万 tok`
      : (total >= 1000 ? `约 ${(total / 1000).toFixed(1)}K tok` : `约 ${total} tok`);
    const hardCap = typeof ATT_HARD_MAX_TOKENS === 'number' ? ATT_HARD_MAX_TOKENS : 1000000;
    const warnCap = typeof ATT_WARN_TOKENS === 'number' ? ATT_WARN_TOKENS : 800000;
    badge.textContent = label + (memoryOver ? ' · ⚠️记忆超30万' : '');
    badge.title = '点击查看当前上下文 Token 估算明细' + (memoryTokens > 0 ? ' · 跨卡记忆 ' + Math.round(memoryTokens) + ' tok' + (memoryOver ? '（超过30万，仍可发送）' : '') : '');
    if (total > hardCap) {
      badge.style.color = '#dc2626';
      badge.style.borderColor = 'rgba(220,38,38,0.5)';
    } else if (total >= warnCap || memoryOver) {
      badge.style.color = '#d97706';
      badge.style.borderColor = 'rgba(217,119,6,0.45)';
    } else {
      badge.style.color = 'var(--tr-muted)';
      badge.style.borderColor = 'var(--tr-bd)';
    }
  }
  return { total, baseTokens, ctxTokens, floorTokens, floorCount, techTokens, techCount, refsTokens, refsCount, refsTotal, histTokens, histKeepRounds, pendingTokens, imgTokens, retainedImgCount, memoryTokens, memoryOver };
}

function renderAttachmentBar(modal) {
  const bar = modal.querySelector('#tr_att_bar');
  if (!bar) return;
  if (pendingAttachments.length === 0) {
    bar.style.display = 'none';
    bar.innerHTML = '';
    updateWbBudgetBadge(modal);
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = pendingAttachments.map((a, i) => {
    const shortName = a.name.length > 14 ? `${a.name.slice(0, 12)}…` : a.name;
    if (a.kind === 'image' && isSafeImgSrc(a.dataUrl)) {
      return `
        <span title="${esc(a.name)} (${esc(a.kbStr)})" style="position:relative;display:inline-flex;align-items:center;width:36px;height:36px;border-radius:7px;border:1px solid var(--tr-bd);overflow:visible;background:var(--tr-bg);flex-shrink:0;">
          <img src="${esc(a.dataUrl)}" alt="${esc(a.name)}" style="width:34px;height:34px;object-fit:cover;border-radius:6px;display:block;" />
          <button type="button" data-rm-att="${i}" title="移除图片" style="position:absolute;top:-5px;right:-5px;width:16px;height:16px;border-radius:50%;border:none;background:#e11d48;color:#fff;font-size:10px;line-height:16px;text-align:center;cursor:pointer;padding:0;font-weight:700;">✕</button>
        </span>`;
    }
    return `
      <span title="${esc(a.name)} (${esc(a.kbStr)})" style="display:inline-flex;align-items:center;gap:4px;padding:3px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;max-width:155px;">
        <span>📄</span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(shortName)}</span>
        <button type="button" data-rm-att="${i}" title="移除附件" style="border:none;background:none;color:#e11d48;cursor:pointer;padding:0 2px;font-weight:700;font-size:11px;flex-shrink:0;">✕</button>
      </span>`;
  }).join('');
  bar.querySelectorAll('[data-rm-att]').forEach((b) => {
    b.addEventListener('click', () => {
      const idx = Number(b.getAttribute('data-rm-att'));
      pendingAttachments.splice(idx, 1);
      renderAttachmentBar(modal);
    });
  });
  updateWbBudgetBadge(modal);
}

// =========================================================================
// TAB 1: 选角（同人套皮）三步向导
// =========================================================================
