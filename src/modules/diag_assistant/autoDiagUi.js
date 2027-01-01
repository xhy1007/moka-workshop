// ===== src/modules/diag_assistant/autoDiagUi.js =====
// 🤖 自动诊断独立视图模块（从 diag_assistant/index.js 拆分，保持架构清爽）
const MKW_AutoDiagUi = (function () {
  let autoCfgOpen = false;
  let openHelpKey = '';
  let activeRenderCfgCard = null;
  let activeSyncAutoBtn = null;

  const HELP_TIPS = {
    masterEnabled: '总开关：开启后由本脚本接管后台自动诊断与变量更新。请记得关闭酒馆内置 MVU 变量处理及其他处理变量的脚本，以免重复运行；关闭此开关后仍可随时手动点「诊本楼」。',
    enableMsgFix: '仅对「自动诊断」生效：本地极速探针只扫当前角色卡局部显示正则，命中标签/美化损坏才自动附带局部正则修复（不碰暗流）；手动点「诊本楼」或输入框发消息会无视此开关执行全轨兜底（含全局/预设正则参考，同样严禁碰暗流）。',
    enableVarFix: '仅对「自动诊断」生效：读取角色卡完整变量规则逐项结算，纯文字卡自动跳过；手动点「诊本楼」或输入框发消息会无视此开关对变量卡执行全轨兜底。',
    autoTrigger: '酒馆跑完正文 1 秒后弹出非阻塞灵动胶囊，再缓冲 2 秒（共 3 秒）才真正发请求；期间点 ✕ 可直接取消不发请求，长按文字可自由拖动并记住位置。',
    skipAutoOnTextCard: '默认开启（优先级高于正文诊断）：切到纯文字卡时后台静默跳过自动诊断、不弹胶囊不发请求；需要时仍可手动点「诊本楼」。',
    autoApply: '仅对「后台自动诊断」生效：规则驱动的变量更新验证通过后直接应用（可在下方卡片点撤回）；手动点「诊本楼」、输入框发消息或点「重跑」永远不会自动应用，需手动确认。',
    writeBackToMsg: '应用变量更新时同步写回本楼正文；规则操作用 <UpdateVariable><JSONPatch> 表达删除/覆盖/重置，撤回变量时会一并还原正文。',
    contextFloors: '发给诊断 AI 参考的最近聊天轮次（1 轮 = 玩家 + AI 共 2 楼）。默认 2 轮（4 楼），且已锁定不重复结算前情变量。',
    retryOnFail: '默认关闭（严格只发 1 次请求）。开启后仅在空回复、超时、截断或 JSON 解析失败等上游异常时自动重跑 1 次；第二次仍失败不再重试，也不自动应用。',
    wbMode: '「智能筛选 + 手选追加」会自动拉取真变量规则（无视酒馆禁用）、蓝灯常驻与本轮命中绿灯，并叠加下方手选条目；「仅手选条目」只喂下方勾选的条目（同样无视酒馆开关）。',
    renderEjsInDiag: '默认开启：对含 <% ... %> 的普通蓝灯/绿灯设定条目先走酒馆提示词模板（EjsTemplate）渲染再注入，渲染为空的纯脚本底座或未生效剧情自动跳过；真变量规则白名单始终保留原文不渲染。未装模板插件或单条报错时自动回退原文。',
    cleanHistoryFloors: '默认开启：对历史前情楼层剥离旧思考块、旧变量更新块与纯 CSS/SVG 美化壳，防止误把前情变量重复结算；本轮待诊断楼层一字不动完整保留。',
    pinNote: '按当前角色卡独立保存在本地（0 API 请求），每次诊断都会自动附带，适合写「不要改某某角色」「好感上限100」等长期规则。'
  };

  function renderSwRow(k, label, isOn, dimmed = false) {
    const tip = HELP_TIPS[k] || '';
    const safeAriaLbl = String(label || k).replace(/"/g, '&quot;');
    const effOn = Boolean(isOn) && !dimmed;
    return `
      <div class="mkw-ad-row-wrap" style="${dimmed ? 'opacity:0.5;' : ''}">
        <div class="mkw-ad-row">
          <div class="mkw-ad-row-lbl">
            <span>${label}${dimmed ? ' <span class="mkw-muted-xs">(总开关已关)</span>' : ''}</span>
            ${tip ? `<button type="button" class="mkw-ad-help-btn ${openHelpKey === k ? 'is-open' : ''}" data-help="${k}" aria-label="${safeAriaLbl}说明" title="查看说明">?</button>` : ''}
          </div>
          <button type="button" role="switch" aria-label="${safeAriaLbl}" aria-checked="${isOn ? 'true' : 'false'}" aria-disabled="${dimmed ? 'true' : 'false'}" ${dimmed ? 'disabled' : ''} class="mkw-switch mkw-ad-sw ${effOn ? 'is-on' : ''}" data-k="${k}"><span class="mkw-switch-thumb"></span></button>
        </div>
        <div class="mkw-ad-help-tip" data-help-tip="${k}" style="display:${openHelpKey === k ? 'block' : 'none'};">${tip}</div>
      </div>
    `;
  }
  let autoWbOpen = false;
  let autoTokDetailOpen = false;
  let lastDiagCtxStats = null;
  let autoWbFilter = '';
  let autoWbOnlySelected = false;
  let clearConfirmArmed = false;
  let clearConfirmTimer = null;
  let pinNoteTokTimer = null;
  let wbFilterTimer = null;
  let diagCtxTokSeq = 0;
  let scrollTimers = [];
  let scrollRafIds = [];
  const expandedWbBooks = new Set();
  let diagWbSearchKeepBook = '';
  let diagWbLastSearchQ = '';
  let wbBooksCache = null;
  let diagWbOrderNames = null;
  let diagWbPreloadGen = 0;
  let diagWbPreloadQ = '';
  const diagWbPreloadInflight = new Set();
  const wbEntriesCache = new Map();
  const _diagWbSearchTextCache = new WeakMap();
  function getDiagWbSearchText(e) {
    const cached = _diagWbSearchTextCache.get(e);
    if (cached !== undefined) return cached;
    const parts = [e.comment || e.name || ''];
    if (Array.isArray(e.key)) parts.push(...e.key);
    if (Array.isArray(e.keysecondary)) parts.push(...e.keysecondary);
    parts.push(e.content || '');
    const text = parts.map((v) => String(v ?? '')).join('\n').toLowerCase();
    _diagWbSearchTextCache.set(e, text);
    return text;
  }

  function clearScrollHandles() {
    while (scrollTimers.length > 0) {
      clearTimeout(scrollTimers.pop());
    }
    if (typeof cancelAnimationFrame === 'function') {
      while (scrollRafIds.length > 0) {
        cancelAnimationFrame(scrollRafIds.pop());
      }
    } else {
      scrollRafIds.length = 0;
    }
  }

  function scheduleScrollTimer(fn, delay) {
    let tid = null;
    tid = setTimeout(() => {
      scrollTimers = scrollTimers.filter((id) => id !== tid);
      fn();
    }, delay);
    scrollTimers.push(tid);
    return tid;
  }

  function scheduleScrollRaf(fn) {
    if (typeof requestAnimationFrame !== 'function') return null;
    let rid = null;
    rid = requestAnimationFrame(() => {
      scrollRafIds = scrollRafIds.filter((id) => id !== rid);
      fn();
    });
    scrollRafIds.push(rid);
    return rid;
  }

  const AD_HANDOFF_DEPT_LABELS = {
    preset: '统筹',
    chat: '策划',
    diag: '质检',
    atlas: '选角',
    taopi: '选角',
    album: '图库',
    settings: '运维',
  };
  const AD_HANDOFF_DUTY = {
    preset: '（预设/正则/文件）',
    chat: '（改卡/世界书）',
    diag: '（状态栏/变量）',
    atlas: '（同人图鉴）',
    taopi: '（同人图鉴）',
    album: '（相册）',
    settings: '（运维）',
  };

  let handoffUpdatedCleanup = null;
  let disposed = false;
  let renderEpoch = 0;

  function parseDiagHandoffDirective(rawText) {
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

  function buildDiagHandoffBtnHtml(handoff, speaker, escFn) {
    if (!handoff || !handoff.toDept) return '';
    const toDept = String(handoff.toDept).trim().toLowerCase();
    if (!toDept) return '';
    const deptName = String(handoff.toDeptLabel || handoff.deptLabel || AD_HANDOFF_DEPT_LABELS[toDept] || toDept);
    const summary = String(handoff.summary || '').trim();
    const shortSum = summary.length > 18 ? `${summary.slice(0, 18)}…` : summary;
    const duty = String(AD_HANDOFF_DUTY[toDept] || '');
    const btnText = String(handoff.buttonLabel || (shortSum ? `➡️ 转交${deptName}${duty}：${shortSum}` : `➡️ 转交${deptName}${duty}`));
    const fromPersonaName = String(speaker?.name || '').trim();
    return `<div class="mkw-handoff-row"><button type="button" class="mkw-btn mkw-handoff-btn" data-to-dept="${escFn(toDept)}" data-summary="${escFn(summary)}" data-from-persona="${escFn(fromPersonaName)}" title="${escFn(summary || `转交至${deptName}部`)}">${escFn(btnText)}</button></div>`;
  }

  // v2.4.1 待确认建议（只提示、不计入自动应用、不提供应用按钮），兼容新字段与旧 diag 结果。
  function getPendingDiagnosticSuggestions(dr) {
    if (!dr || typeof dr !== 'object') return [];
    const out = [];
    const pushList = (list, defaultTrack) => {
      if (!Array.isArray(list)) return;
      for (const raw of list) {
        if (!raw) continue;
        if (typeof raw === 'string') {
          const text = raw.trim();
          if (text) out.push({ track: defaultTrack, key: '', suggested: '', reason: text, evidence: '', whyMust: '', confidence: '', needsConfirm: true });
          continue;
        }
        if (typeof raw !== 'object') continue;
        const tr = String(raw.track ?? raw.trackKind ?? raw.type ?? '').toLowerCase();
        const track = /message|msg|正文|prose|美化/.test(tr) ? 'message' : (/variable|var|变量|stat_data/.test(tr) ? 'variable' : defaultTrack);
        let suggested = raw.suggested ?? raw.suggestedValue ?? raw.value ?? raw.proposed ?? raw.to ?? raw.change ?? '';
        if (suggested && typeof suggested === 'object') suggested = JSON.stringify(suggested);
        suggested = String(suggested ?? '').trim();
        const find = typeof raw.find === 'string' ? raw.find : '';
        const replace = typeof raw.replace === 'string' ? raw.replace : '';
        if (!suggested && (find || replace)) suggested = `${find} → ${replace}`;
        const s = {
          track,
          key: String(raw.key ?? raw.path ?? raw.target ?? raw.field ?? raw.name ?? '').trim(),
          suggested,
          reason: String(raw.reason ?? raw.summary ?? raw.note ?? raw.description ?? raw.detail ?? '').trim(),
          evidence: String(raw.evidence ?? raw.basis ?? raw.source ?? raw.quote ?? raw.rule ?? raw.ruleBasis ?? raw.rule_basis ?? '').trim(),
          whyMust: String(raw.whyMust ?? raw.why_must ?? raw.necessity ?? raw.mustReason ?? raw.must_reason ?? '').trim(),
          confidence: String(raw.confidence ?? raw.conf ?? raw.level ?? '').trim(),
          needsConfirm: true,
        };
        if (!s.key && !s.suggested && !s.reason && !s.evidence) continue;
        out.push(s);
      }
    };
    pushList(dr.variableSuggestions, 'variable');
    pushList(dr.variable_suggestions, 'variable');
    pushList(dr.varSuggestions, 'variable');
    pushList(dr.messageSuggestions, 'message');
    pushList(dr.message_suggestions, 'message');
    pushList(dr.msgSuggestions, 'message');
    pushList(dr.pendingSuggestions, 'variable');
    pushList(dr.pending_suggestions, 'variable');
    pushList(dr.suggestions, 'variable');
    const seen = new Set();
    return out.filter((s) => {
      const sig = `${s.track}|${s.key}|${s.suggested}|${s.reason}|${s.evidence}|${s.whyMust}`;
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
  }

  function renderPendingSuggestionsHtml(sugs, escFn) {
    if (!Array.isArray(sugs) || sugs.length === 0) return '';
    const confMap = { high: '高', medium: '中', low: '低' };
    const items = sugs.map((s) => {
      const trackLbl = s.track === 'message' ? '正文/美化' : '变量';
      const keyLbl = s.key ? ` · ${escFn(s.key)}` : '';
      const sugLbl = s.suggested ? `<span style="color:var(--tr-tx,#141824);">建议：${escFn(s.suggested)}</span>` : '';
      const metaParts = [];
      if (s.reason) metaParts.push(`理由：${escFn(s.reason)}`);
      if (s.whyMust) metaParts.push(`为何必须：${escFn(s.whyMust)}`);
      if (s.evidence) metaParts.push(`<span style="color:var(--tr-gold,#b45309);">依据：${escFn(s.evidence)}</span>`);
      if (s.confidence) metaParts.push(`置信度：${escFn(confMap[String(s.confidence).toLowerCase()] || s.confidence)}`);
      const meta = metaParts.join('；');
      return `<li style="margin:2px 0;"><strong>[${trackLbl}]${keyLbl}</strong>${sugLbl ? ` ${sugLbl}` : ''}${meta ? `<div style="font-size:11px;line-height:1.5;opacity:0.9;margin-top:1px;">${meta}</div>` : ''}</li>`;
    }).join('');
    return `
      <div class="mkw-ad-track mkw-ad-suggest-track" style="border-color:rgba(217,119,6,0.42);background:rgba(217,119,6,0.08);">
        <div class="mkw-ad-track-row" style="align-items:flex-start;">
          <span class="mkw-ad-track-txt" style="display:block;line-height:1.5;">
            <strong>💡 待确认建议（${sugs.length} 项）：</strong>
            <span style="font-size:11px;opacity:0.85;">仅提示、不计入自动应用、不会直接生效，需玩家自行核对；本区块无应用按钮</span>
            <ul style="margin:4px 0 0;padding-left:16px;font-size:11.5px;line-height:1.55;">${items}</ul>
          </span>
        </div>
      </div>`;
  }

  function dispose() {
    disposed = true;
    renderEpoch += 1;
    diagCtxTokSeq += 1;
    clearScrollHandles();
    if (typeof handoffUpdatedCleanup === 'function') {
      try { handoffUpdatedCleanup(); } catch {}
      handoffUpdatedCleanup = null;
    }
    if (clearConfirmTimer) {
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = null;
    }
    clearConfirmArmed = false;
    if (pinNoteTokTimer) {
      clearTimeout(pinNoteTokTimer);
      pinNoteTokTimer = null;
    }
    if (wbFilterTimer) {
      clearTimeout(wbFilterTimer);
      wbFilterTimer = null;
    }
    activeRenderCfgCard = null;
    activeSyncAutoBtn = null;
  }

  function resetWbCache() { wbBooksCache = null; wbEntriesCache.clear(); expandedWbBooks.clear(); diagWbOrderNames = null; diagWbPreloadGen++; diagWbPreloadQ = ''; diagWbPreloadInflight.clear(); }

  let editingDiagMsgId = '';
  async function render(body, { notify, esc, SVG, formatTs, copyText, scrollBottom = true } = {}) {
        if (!body || typeof MKW_AutoDiag === 'undefined') return;
        disposed = false;
        const myEpoch = ++renderEpoch;
        await MKW_AutoDiag.ensureSessionLoaded();
        if (disposed || myEpoch !== renderEpoch) return;

        const diagHostRoot = body.parentElement || body;
        if (!diagHostRoot._mkwVeMaskScanned) {
          const veModals = diagHostRoot.querySelectorAll('.mkw-ve-modal');
          if (veModals.length > 0) diagHostRoot._mkwVeMaskScanned = true;
          veModals.forEach((mEl) => {
            if (mEl.dataset.maskCloseBound) return;
            mEl.dataset.maskCloseBound = '1';
            mEl.addEventListener('click', (e) => {
              if (e.target === mEl) {
                mEl.style.display = 'none';
                mEl.classList.remove('open');
              }
            });
          });
        }

        let wrap = body.querySelector('.mkw-ad-wrap');
        if (!wrap) {
          body.innerHTML = `
            <div class="mkw-ad-wrap">
              <div class="mkw-ad-cfg-card" id="mkw_ad_cfg_card"></div>
              <div id="mkw_ad_route_banner_host"></div>
              <div class="mkw-ad-chat" id="mkw_ad_chat_box"></div>
              <div id="mkw_ad_handoff_banner" class="mkw-handoff-banner" style="display:none;"></div>
              <div class="mkw-ad-input-box" id="mkw_ad_input_bar">
                <textarea id="mkw_ad_input" class="mkw-ad-textarea" rows="1" placeholder="输入问题或指定修正条目（支持多行输入）..."></textarea>
                <div class="mkw-ad-input-actions">
                  <button type="button" class="mkw-btn mkw-ad-quick-btn" id="mkw_ad_run_now" title="立即诊断最新楼">🩺 诊本楼</button>
                  <button type="button" class="mkw-btn mkw-btn-primary mkw-ad-send-btn" id="mkw_ad_send" title="发送">${SVG.send}<span>发送</span></button>
                  <button type="button" class="mkw-btn mkw-btn-danger mkw-ad-stop-btn" id="mkw_ad_stop" title="停止当前诊断" style="display:none;">⏹ 停止</button>
                </div>
              </div>
            </div>
          `;
          wrap = body.querySelector('.mkw-ad-wrap');

          const resizeAdInput = () => {
            const inp = body.querySelector('#mkw_ad_input');
            if (!inp) return;
            inp.style.height = 'auto';
            const sh = Number(inp.scrollHeight) || 36;
            inp.style.height = `${Math.min(116, Math.max(36, sh))}px`;
          };

          const sendPrompt = async () => {
            const inp = body.querySelector('#mkw_ad_input');
            const val = String(inp?.value || '').trim();
            let hasPendingAdHandoff = false;
            try {
              if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
                hasPendingAdHandoff = Boolean(MKW_Personas.getPendingHandoff('diag'));
              }
            } catch {}
            if ((!val && !hasPendingAdHandoff) || MKW_AutoDiag.getIsBusy()) return;
            inp.value = '';
            try { inp.blur?.(); } catch {}
            try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.clear('auto_diag_chat'); } catch {}
            resizeAdInput();
            if (autoCfgOpen) {
              autoCfgOpen = false;
              renderCfgCard();
              activeSyncAutoBtn?.(false);
            }
            await MKW_AutoDiag.runDiagnosis({ userPrompt: val, isAuto: false });
          };

          const bindMobileTap = (el, handler) => {
            if (!el) return;
            let startPos = null;
            let lastTouchAt = 0;
            el.addEventListener('touchstart', (e) => {
              const t = e.touches && e.touches[0];
              startPos = t ? {
                x: typeof t.screenX === 'number' ? t.screenX : t.clientX,
                y: typeof t.screenY === 'number' ? t.screenY : t.clientY,
              } : null;
            }, { passive: true });
            el.addEventListener('touchend', (e) => {
              if (el.disabled) { startPos = null; return; }
              const t = e.changedTouches && e.changedTouches[0];
              if (startPos && t) {
                const ex = typeof t.screenX === 'number' ? t.screenX : t.clientX;
                const ey = typeof t.screenY === 'number' ? t.screenY : t.clientY;
                const dist = Math.hypot(ex - startPos.x, ey - startPos.y);
                startPos = null;
                if (dist > 32) return;
              } else {
                startPos = null;
              }
              lastTouchAt = Date.now();
              try { e.preventDefault(); } catch {}
              handler(e);
            }, { passive: false });
            el.addEventListener('click', (e) => {
              if (Date.now() - lastTouchAt < 500) return;
              handler(e);
            });
          };

          const adInp = body.querySelector('#mkw_ad_input');
          if (adInp && typeof MKW_DraftStore !== 'undefined') {
            const savedDraft = MKW_DraftStore.get('auto_diag_chat');
            if (savedDraft) {
              adInp.value = savedDraft;
              resizeAdInput();
            }
          }
          adInp?.addEventListener('input', () => {
            try { if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.set('auto_diag_chat', adInp.value); } catch {}
            resizeAdInput();
          });
          bindMobileTap(body.querySelector('#mkw_ad_send'), sendPrompt);
          bindMobileTap(body.querySelector('#mkw_ad_stop'), () => {
            MKW_AutoDiag.cancelOrAbort({ silent: false });
            notify?.('已停止当前诊断');
          });
          adInp?.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        sendPrompt();
        return;
      }
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const isCoarse = Boolean(topWin?.matchMedia?.('(pointer: coarse)')?.matches || (Number(topWin?.innerWidth) || 1024) <= 640);
      if (!isCoarse && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendPrompt();
      }
    });
          bindMobileTap(body.querySelector('#mkw_ad_run_now'), async () => {
            if (MKW_AutoDiag.getIsBusy()) return;
            if (autoCfgOpen) {
              autoCfgOpen = false;
              renderCfgCard();
              activeSyncAutoBtn?.(false);
            }
            const res = await MKW_AutoDiag.runDiagnosis({ isAuto: false });
            if (disposed || myEpoch !== renderEpoch) return;
            if (res?.skipped) notify(res.reason);
          });
          body.querySelector('#mkw_ad_chat_box')?.addEventListener('click', () => {
            if (autoCfgOpen) {
              autoCfgOpen = false;
              renderCfgCard();
              activeSyncAutoBtn?.(false);
            }
          });
        }

        function renderDiagHandoffBanner() {
          const el = body.querySelector('#mkw_ad_handoff_banner');
          if (!el) return;
          let pending = null;
          try {
            if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
              pending = MKW_Personas.getPendingHandoff('diag');
            }
          } catch {}
          if (!pending) {
            el.style.display = 'none';
            el.innerHTML = '';
            return;
          }
          const fromKey = String(pending.fromDept || '').trim().toLowerCase();
          const fromDeptName = AD_HANDOFF_DEPT_LABELS[fromKey] || fromKey || '其他';
          const who = pending.fromPersonaName ? `·${pending.fromPersonaName}` : '';
          const sum = String(pending.summary || '').trim();
          el.style.display = 'flex';
          el.innerHTML = `<span style="min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;">📨 <strong>${esc(fromDeptName)}部${esc(who)}转交：</strong>${esc(sum || '已暂存交接摘要，发送消息时自动附带')}</span><button type="button" id="mkw_ad_handoff_dismiss" class="mkw-btn" style="flex-shrink:0;height:22px;min-height:22px;padding:0 7px;font-size:11px;">× 撤回</button>`;
          el.querySelector('#mkw_ad_handoff_dismiss')?.addEventListener('click', () => {
            try {
              if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.clearPendingHandoff === 'function') {
                MKW_Personas.clearPendingHandoff('diag');
              }
            } catch {}
            renderDiagHandoffBanner();
            try {
              const tw = typeof getTopWin === 'function' ? getTopWin() : window;
              (tw || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'diag' } }));
            } catch {}
          });
        }

        if (typeof handoffUpdatedCleanup === 'function') {
          try { handoffUpdatedCleanup(); } catch {}
          handoffUpdatedCleanup = null;
        }
        (() => {
          const onAdHandoffUpdated = () => {
            if (disposed || myEpoch !== renderEpoch) return;
            renderDiagHandoffBanner();
          };
          const tw = typeof getTopWin === 'function' ? getTopWin() : window;
          try { tw?.addEventListener?.('mkw:handoff-updated', onAdHandoffUpdated); } catch {}
          if (tw && tw !== window) {
            try { window.addEventListener('mkw:handoff-updated', onAdHandoffUpdated); } catch {}
          }
          handoffUpdatedCleanup = () => {
            try { tw?.removeEventListener?.('mkw:handoff-updated', onAdHandoffUpdated); } catch {}
            if (tw && tw !== window) {
              try { window.removeEventListener('mkw:handoff-updated', onAdHandoffUpdated); } catch {}
            }
          };
        })();
        renderDiagHandoffBanner();

        function formatWbHeaderSummary() {
          const st = MKW_AutoDiag.getSelectedWbStats
            ? MKW_AutoDiag.getSelectedWbStats(wbEntriesCache)
            : { bookCount: 0, entryCount: 0, totalTokens: 0, missingBooks: [], formattedTokens: '0' };
          if (st.entryCount === 0) {
            return {
              shortText: '',
              drawerText: '未勾=自动精准筛选 · 手动已选 0 条',
              st
            };
          }
          const tokTxt = st.missingBooks.length > 0 ? '计算中...' : `约 ${st.formattedTokens} token`;
          return {
            shortText: ` · ${st.bookCount}本(${st.entryCount}条) ${tokTxt}`,
            drawerText: `已选 ${st.bookCount} 本(${st.entryCount} 条) · ${tokTxt}`,
            st
          };
        }

        function hydrateSelectedWbTokensInBg(onDone) {
          const st = MKW_AutoDiag.getSelectedWbStats ? MKW_AutoDiag.getSelectedWbStats(wbEntriesCache) : { missingBooks: [] };
          if (!st.missingBooks || st.missingBooks.length === 0) return;
          Promise.all(
            st.missingBooks.map(async (bName) => {
              if (wbEntriesCache.has(bName)) return;
              const entries = await MKW_AutoDiag.loadDiagWorldbookEntries(bName);
              wbEntriesCache.set(bName, entries);
            })
          ).then(() => {
            if (disposed || myEpoch !== renderEpoch) return;
            if (typeof onDone === 'function') onDone();
          }).catch((err) => storageWarning('hydrateSelectedWbTokensInBg', err));
        }

        function refreshDiagMemStat(histArg) {
          const adMemStatEl = body.querySelector('#mkw_ad_mem_stat');
          if (!adMemStatEl || typeof MKW_Personas === 'undefined' || typeof MKW_Personas.formatDualMemCounter !== 'function') return;
          const hist = Array.isArray(histArg) ? histArg : MKW_AutoDiag.getHistory();
          const dCfg = typeof loadConfig === 'function' ? loadConfig() : {};
          const dRt = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(dCfg, 'diag') : { memMode: 'disabled', keepRounds: 15 };
          const dWorkMsgs = typeof MKW_Personas.extractWorkMessagesForCompression === 'function'
            ? MKW_Personas.extractWorkMessagesForCompression(hist)
            : [];
          const dActP = typeof MKW_Personas.getActivePersona === 'function' ? MKW_Personas.getActivePersona('diag', '') : null;
          const dPmCycle = Number(dCfg?.personaMemory?.cycleRounds) || 50;
          const txt = MKW_Personas.formatDualMemCounter({
            workRounds: Math.floor(dWorkMsgs.length / 2),
            workCycle: Math.max(1, Number(dRt.keepRounds) || 15),
            workDisabled: dRt.memMode === 'disabled',
            personaId: dActP?.id || '',
            personaName: dActP?.nickname || dActP?.name || '',
            personaCycle: dPmCycle,
          });
          adMemStatEl.textContent = txt;
          adMemStatEl.title = txt;
        }

        function matchDiagWbEntryQuery(e, q) {
          if (!q || !e) return true;
          return getDiagWbSearchText(e).includes(String(q).toLowerCase());
        }

        function ensureDiagWbOrder() {
          if (!Array.isArray(wbBooksCache) || wbBooksCache.length === 0) {
            diagWbOrderNames = null;
            return;
          }
          if (Array.isArray(diagWbOrderNames) && diagWbOrderNames.length === wbBooksCache.length) return;
          const selMap = MKW_AutoDiag.getSelectedWbMap ? (MKW_AutoDiag.getSelectedWbMap() || {}) : {};
          const isSel = (name) => Array.isArray(selMap[name]) && selMap[name].length > 0;
          const sorted = wbBooksCache.slice().sort((a, b) => {
            if (a.isBound !== b.isBound) return a.isBound ? -1 : 1;
            const sa = isSel(a.name);
            const sb = isSel(b.name);
            if (sa !== sb) return sa ? -1 : 1;
            return a.name.localeCompare(b.name, 'zh-CN');
          });
          diagWbOrderNames = sorted.map((b) => b.name);
        }

        async function preloadDiagWbEntriesForSearch(rawQ) {
          const q = String(rawQ || '').trim().toLowerCase();
          if (q.length < 2 || q === diagWbPreloadQ) return;
          diagWbPreloadQ = q;
          const books = Array.isArray(wbBooksCache) ? wbBooksCache : [];
          const names = books.map((b) => b.name).filter((n) => !wbEntriesCache.has(n) && !diagWbPreloadInflight.has(n)).slice(0, 50);
          if (names.length === 0) return;
          const myGen = ++diagWbPreloadGen;
          let idx = 0;
          const worker = async () => {
            while (idx < names.length && myGen === diagWbPreloadGen && !disposed) {
              const n = names[idx++];
              diagWbPreloadInflight.add(n);
              try {
                const entries = await MKW_AutoDiag.loadDiagWorldbookEntries(n);
                if (myGen !== diagWbPreloadGen || disposed) return;
                wbEntriesCache.set(n, entries);
              } catch {} finally {
                diagWbPreloadInflight.delete(n);
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, names.length) }, () => worker()));
          if (myGen === diagWbPreloadGen && !disposed && autoWbFilter.trim()) renderCfgCard();
        }

        function renderCfgCard() {
          const cfgCard = body.querySelector('#mkw_ad_cfg_card');
          if (!cfgCard) return;
          if (!autoCfgOpen && cfgCard.childNodes.length > 0) {
            const sFast = MKW_AutoDiag.getSettings();
            const profFast = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
              ? MKW_VariableBridge.detectCardVariableProfile()
              : { isVariableCard: false };
            const swHtmlFast = typeof MKW_Personas !== 'undefined' ? MKW_Personas.renderSwitcherSelectHtml('diag', '', 'mkw_ad_persona_sel') : '';
            const cardFast = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
            const pinFast = MKW_AutoDiag.getCardPinNote ? MKW_AutoDiag.getCardPinNote() : '';
            const wbCntFast = MKW_AutoDiag.countSelectedWbEntries ? MKW_AutoDiag.countSelectedWbEntries() : 0;
            const collapsedSig = `${profFast.isVariableCard ? 1 : 0}|${clearConfirmArmed ? 1 : 0}|${cardFast}|${sFast.contextFloors || 3}|${sFast.wbMode || 'smart'}|${sFast.renderEjsInDiag !== false ? 1 : 0}|${sFast.cleanHistoryFloors !== false ? 1 : 0}|${autoTokDetailOpen ? 1 : 0}|${wbCntFast}|${pinFast.length}|${swHtmlFast}`;
            if (cfgCard._lastCollapsedCfgSig === collapsedSig) {
              refreshDiagMemStat();
              return;
            }
            cfgCard._lastCollapsedCfgSig = collapsedSig;
          } else {
            cfgCard._lastCollapsedCfgSig = '';
          }
          const prevCfgTop = cfgCard.querySelector('.mkw-ad-cfg-body')?.scrollTop || 0;
          const prevWbListTop = cfgCard.querySelector('.mkw-ad-wb-list')?.scrollTop || 0;
          const prevWbEntriesTop = cfgCard.querySelector('.mkw-ad-wb-entries')?.scrollTop || 0;

          const s = MKW_AutoDiag.getSettings();
          const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
            ? MKW_VariableBridge.detectCardVariableProfile()
            : { isVariableCard: false };
          const wbMap = MKW_AutoDiag.getSelectedWbMap ? MKW_AutoDiag.getSelectedWbMap() : {};
          const wbSum = formatWbHeaderSummary();
          const books = Array.isArray(wbBooksCache) ? wbBooksCache : [];
          const q = autoWbFilter.trim().toLowerCase();
          ensureDiagWbOrder();
          // 搜索时只在玩家没有手动展开/收起动作时自动展开第一条命中书；手动操作后不再覆盖
          if (q !== diagWbLastSearchQ) {
            diagWbLastSearchQ = q;
            diagWbSearchKeepBook = '';
          }
          if (q && !diagWbSearchKeepBook) {
            const hasExpandedHit = Array.from(expandedWbBooks).some((bn) => {
              const c = wbEntriesCache.get(bn);
              return Array.isArray(c) && c.some((e) => matchDiagWbEntryQuery(e, q));
            });
            if (!hasExpandedHit) {
              const hitBook = books.find((b) => {
                const c = wbEntriesCache.get(b.name);
                return Array.isArray(c) && c.some((e) => matchDiagWbEntryQuery(e, q));
              });
              if (hitBook) expandedWbBooks.add(hitBook.name);
            }
          }
          const filteredBooks = books
            .filter((b) => {
              const selCnt = Array.isArray(wbMap[b.name]) ? wbMap[b.name].length : 0;
              if (autoWbOnlySelected && selCnt === 0) return false;
              if (!q) return true;
              if (b.name.toLowerCase().includes(q)) return true;
              const cached = wbEntriesCache.get(b.name);
              return Boolean(cached && cached.some((e) => matchDiagWbEntryQuery(e, q)));
            })
            .sort((a, b) => {
              if (Array.isArray(diagWbOrderNames)) {
                const ia = diagWbOrderNames.indexOf(a.name);
                const ib = diagWbOrderNames.indexOf(b.name);
                if (ia !== ib) return (ia < 0 ? 99999 : ia) - (ib < 0 ? 99999 : ib);
              }
              if (a.isBound !== b.isBound) return a.isBound ? -1 : 1;
              return a.name.localeCompare(b.name, 'zh-CN');
            });

          let wbListHtml = '';
          if (autoWbOpen) {
            if (!wbBooksCache) {
              wbListHtml = '<div class="mkw-muted-xs" style="padding:6px 0;">正在扫描可用世界书...</div>';
            } else if (filteredBooks.length === 0) {
              wbListHtml = `<div class="mkw-muted-xs" style="padding:6px 0;">${autoWbOnlySelected ? '当前未勾选任何世界书' : '暂无匹配的世界书'}</div>`;
            } else {
              wbListHtml = filteredBooks.map((b) => {
                const selUids = new Set((wbMap[b.name] || []).map(String));
                const cachedEntries = wbEntriesCache.get(b.name);
                const isExp = expandedWbBooks.has(b.name);
                const isBookChecked = selUids.size > 0;
                const bookTokens = cachedEntries && selUids.size > 0
                  ? cachedEntries.reduce((acc, e) => acc + (selUids.has(String(e.uid)) ? MKW_AutoDiag.estimateTokens(`${e.comment || ''} ${e.content || ''}`) : 0), 0)
                  : 0;
                const hitCountInBook = q && Array.isArray(cachedEntries) ? cachedEntries.filter((e) => matchDiagWbEntryQuery(e, q)).length : 0;
                const statLabel = `${b.isBound ? '绑定·' : ''}${selUids.size > 0 ? `已选${selUids.size}${cachedEntries ? `(${MKW_AutoDiag.formatTokens(bookTokens)}t)` : ''}` : (cachedEntries ? `${cachedEntries.length}条` : '展开')}${hitCountInBook > 0 ? ` · 命中${hitCountInBook}` : ''}`;
                return `
                  <div class="mkw-ad-wb-book">
                    <div class="mkw-ad-wb-book-head">
                      <input type="checkbox" class="mkw-ad-wb-book-chk" data-book="${esc(b.name)}" ${isBookChecked ? 'checked' : ''} />
                      <label class="mkw-ad-wb-book-name" style="cursor:pointer;flex:1;min-width:0;display:flex;align-items:center;gap:4px;">
                        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(b.name)}</span>
                        <span class="mkw-muted-xs mkw-ad-wb-book-stat" data-book="${esc(b.name)}" data-bound="${b.isBound ? '1' : '0'}" data-total="${cachedEntries ? cachedEntries.length : ''}">${statLabel}</span>
                      </label>
                      <button type="button" class="mkw-ad-wb-book-btn" data-book="${esc(b.name)}" style="flex-shrink:0;min-width:28px;">${isExp ? '▾' : '▸'}</button>
                    </div>
                    ${isExp ? `
                      <div class="mkw-ad-wb-entries">
                        ${!cachedEntries
                          ? '<div class="mkw-muted-xs" style="padding:4px 6px;">加载条目中...</div>'
                          : cachedEntries.length === 0
                            ? '<div class="mkw-muted-xs" style="padding:4px 6px;">该世界书暂无条目</div>'
                            : cachedEntries.filter((e) => !q || matchDiagWbEntryQuery(e, q)).slice(0, 120).map((e) => {
                                const eTok = MKW_AutoDiag.estimateTokens(`${e.comment || ''} ${e.content || ''}`);
                                return `
                                  <label class="mkw-ad-wb-entry">
                                    <input type="checkbox" class="mkw-ad-wb-entry-chk" data-book="${esc(b.name)}" value="${esc(e.uid)}" ${selUids.has(String(e.uid)) ? 'checked' : ''} />
                                    <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${e.disable ? '[禁用] ' : ''}${esc(e.comment)}</span>
                                    <span class="mkw-muted-xs" style="flex-shrink:0;">~${MKW_AutoDiag.formatTokens(eTok)}t</span>
                                  </label>
                                `;
                              }).join('')}
                      </div>
                    ` : ''}
                  </div>
                `;
              }).join('');
            }
          }

          cfgCard.innerHTML = `
            <div class="mkw-ad-cfg-bar">
              <span class="mkw-muted-xs" style="flex-shrink:0;font-weight:600;">${profile.isVariableCard ? '变量卡' : '纯文字卡'}</span>
              ${typeof MKW_Personas !== 'undefined' ? MKW_Personas.renderSwitcherSelectHtml('diag', '', 'mkw_ad_persona_sel') : ''}
              <div style="display:flex;flex-direction:column;justify-content:center;gap:1px;min-width:0;line-height:1.2;">
                <span id="mkw_ad_ctx_tok" class="mkw-muted-xs" role="button" tabindex="0" style="font-size:10px;white-space:nowrap;opacity:0.92;cursor:pointer;text-decoration:underline dotted;text-underline-offset:2px;" title="点击查看质检上下文各部分 Token 构成明细">📊 计算中</span>
                <span id="mkw_ad_mem_stat" class="mkw-muted-xs" style="font-size:9.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0.78;"></span>
              </div>
              <button type="button" class="mkw-btn ${clearConfirmArmed ? 'mkw-btn-primary' : ''}" id="mkw_ad_clear_hist" style="padding:2px 8px;font-size:11px;flex-shrink:0;margin-left:auto;">${clearConfirmArmed ? '确认清空?' : '清空'}</button>
            </div>
            <div id="mkw_ad_ctx_tok_detail" class="mkw-muted-xs" style="display:${autoTokDetailOpen ? 'block' : 'none'};padding:6px 10px;font-size:10.5px;line-height:1.5;border-top:1px dashed var(--tr-border,rgba(128,128,128,0.22));background:var(--tr-surface-2,rgba(128,128,128,0.06));"></div>
            ${autoCfgOpen ? `
            <div class="mkw-ad-cfg-body">
              <div class="mkw-ad-master-box ${s.masterEnabled ? 'is-on' : ''}">
                ${renderSwRow('masterEnabled', '⚡ 启用本脚本接管诊断与变量（总开关）', s.masterEnabled)}
                <div class="mkw-ad-master-tip" style="display:${s.masterEnabled ? 'block' : 'none'};">⚠️ 已启用接管：请记得关闭酒馆内置 MVU 变量更新及其他处理变量的脚本，以免重复处理。</div>
              </div>
              ${renderSwRow('autoTrigger', '每次回复后自动诊断', s.autoTrigger, !s.masterEnabled)}
              ${renderSwRow('skipAutoOnTextCard', '纯文字卡跳过自动诊断（仅手动）', s.skipAutoOnTextCard, !s.masterEnabled)}
              ${renderSwRow('enableMsgFix', '自动正文/美化诊断（仅扫本卡局部正则）', s.enableMsgFix, !s.masterEnabled)}
              ${renderSwRow('enableVarFix', '自动变量诊断（非变量卡自动跳过）', s.enableVarFix, !s.masterEnabled)}
              ${renderSwRow('autoApply', '诊断后自动应用（仅自动诊断生效）', s.autoApply, !s.masterEnabled)}
              ${renderSwRow('writeBackToMsg', '变量修正写回本楼正文', s.writeBackToMsg, false)}
              ${renderSwRow('renderEjsInDiag', '普通世界书 EJS 预渲染（规则保留原文）', s.renderEjsInDiag !== false, false)}
              ${renderSwRow('cleanHistoryFloors', '前情楼层去噪（保留本楼原文）', s.cleanHistoryFloors !== false, false)}
              ${renderSwRow('retryOnFail', '失败后自动重跑 1 次（默认关闭）', s.retryOnFail, !s.masterEnabled)}
              <div class="mkw-ad-row-wrap">
                <div class="mkw-ad-row">
                  <div class="mkw-ad-row-lbl">
                    <span>世界书读取模式</span>
                    <button type="button" class="mkw-ad-help-btn ${openHelpKey === 'wbMode' ? 'is-open' : ''}" data-help="wbMode" title="查看说明">?</button>
                  </div>
                  <select id="mkw_ad_wb_mode" class="mkw-select" style="width:auto;padding:2px 6px;font-size:11.5px;">
                    <option value="smart" ${s.wbMode !== 'manual_only' ? 'selected' : ''}>智能筛选 + 手选追加</option>
                    <option value="manual_only" ${s.wbMode === 'manual_only' ? 'selected' : ''}>仅手选条目</option>
                  </select>
                </div>
                <div class="mkw-ad-help-tip" data-help-tip="wbMode" style="display:${openHelpKey === 'wbMode' ? 'block' : 'none'};">${HELP_TIPS.wbMode}</div>
              </div>
              <div class="mkw-ad-row-wrap">
                <div class="mkw-ad-row">
                  <div class="mkw-ad-row-lbl">
                    <span>附带上下文轮次</span>
                    <button type="button" class="mkw-ad-help-btn ${openHelpKey === 'contextFloors' ? 'is-open' : ''}" data-help="contextFloors" title="查看说明">?</button>
                  </div>
                  <select id="mkw_ad_ctx_floors" class="mkw-select" style="width:auto;padding:2px 6px;font-size:11.5px;">
                    <option value="2" ${[1, 2].includes(Number(s.contextFloors)) ? 'selected' : ''}>1 轮（2 楼 · 仅本轮）</option>
                    <option value="4" ${!s.contextFloors || [3, 4].includes(Number(s.contextFloors)) ? 'selected' : ''}>2 轮（4 楼 · 推荐）</option>
                    <option value="6" ${[5, 6].includes(Number(s.contextFloors)) ? 'selected' : ''}>3 轮（6 楼 · 长连贯）</option>
                    <option value="8" ${Number(s.contextFloors) === 8 ? 'selected' : ''}>4 轮（8 楼 · 深度）</option>
                  </select>
                </div>
                <div class="mkw-ad-help-tip" data-help-tip="contextFloors" style="display:${openHelpKey === 'contextFloors' ? 'block' : 'none'};">${HELP_TIPS.contextFloors}</div>
              </div>

              <div class="mkw-ad-subdrawer">
                <button type="button" class="mkw-ad-subhead" id="mkw_ad_wb_toggle">
                  <span id="mkw_ad_wb_title">📚 诊断世界书勾选（${wbSum.drawerText}）${autoWbOpen ? '▾' : '▸'}</span>
                </button>
                ${autoWbOpen ? `
                <div class="mkw-ad-subbody">
                  <div style="display:flex;gap:5px;align-items:center;">
                    <div style="position:relative;flex:1;min-width:0;display:flex;align-items:center;">
                      <input type="text" id="mkw_ad_wb_q" class="mkw-input" placeholder="筛选书名/条目标题/关键词/正文（未展开书需≥2字）" value="${esc(autoWbFilter)}" style="width:100%;padding:4px 24px 4px 8px;font-size:11.5px;box-sizing:border-box;" />
                      <button type="button" id="mkw_ad_wb_q_clear" title="清空搜索" aria-label="清空搜索" style="position:absolute;right:2px;top:50%;transform:translateY(-50%);width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--tr-muted,#8b95a5);font-size:15px;line-height:1;cursor:pointer;padding:0;">×</button>
                    </div>
                    <button type="button" class="mkw-btn ${autoWbOnlySelected ? 'mkw-btn-primary' : ''}" id="mkw_ad_wb_only_sel" style="padding:4px 7px;font-size:11px;flex-shrink:0;">仅看已选</button>
                    <button type="button" class="mkw-btn" id="mkw_ad_wb_clear_all" style="padding:4px 7px;font-size:11px;flex-shrink:0;">清空勾选</button>
                    <button type="button" class="mkw-btn" id="mkw_ad_wb_refresh" style="padding:4px 7px;font-size:11px;flex-shrink:0;" title="重新扫描世界书">🔄</button>
                  </div>
                  <div class="mkw-ad-wb-list">${wbListHtml}</div>
                </div>` : ''}
              </div>

              <div class="mkw-ad-row-wrap">
                <div class="mkw-ad-row">
                  <div class="mkw-ad-row-lbl">
                    <span>📌 本卡固定备注（0请求）</span>
                    <button type="button" class="mkw-ad-help-btn ${openHelpKey === 'pinNote' ? 'is-open' : ''}" data-help="pinNote" title="查看说明">?</button>
                  </div>
                </div>
                <div class="mkw-ad-help-tip" data-help-tip="pinNote" style="display:${openHelpKey === 'pinNote' ? 'block' : 'none'};">${HELP_TIPS.pinNote}</div>
                <input type="text" id="mkw_ad_pin_note" class="mkw-input" placeholder="如：好感上限100、不要动主角装备栏..." value="${esc(MKW_AutoDiag.getCardPinNote ? MKW_AutoDiag.getCardPinNote() : '')}" style="font-size:11.5px;padding:5px 8px;" />
              </div>
            </div>` : ''}
          `;

          function syncWbCountersInPlace(targetBook) {
            const nextSum = formatWbHeaderSummary();
            const wbTitle = cfgCard.querySelector('#mkw_ad_wb_title');
            if (wbTitle) wbTitle.textContent = `📚 诊断世界书勾选（${nextSum.drawerText}）${autoWbOpen ? '▾' : '▸'}`;
            if (targetBook) {
              const map = MKW_AutoDiag.getSelectedWbMap ? MKW_AutoDiag.getSelectedWbMap() : {};
              const sel = new Set((map[targetBook] || []).map(String));
              const cached = wbEntriesCache.get(targetBook);
              const bTok = cached && sel.size > 0
                ? cached.reduce((acc, e) => acc + (sel.has(String(e.uid)) ? MKW_AutoDiag.estimateTokens(`${e.comment || ''} ${e.content || ''}`) : 0), 0)
                : 0;
              cfgCard.querySelectorAll('.mkw-ad-wb-book-stat').forEach((el) => {
                if (el.dataset.book === targetBook) {
                  const isB = el.dataset.bound === '1';
                  const tot = el.dataset.total;
                  el.textContent = `${isB ? '绑定·' : ''}${sel.size > 0 ? `已选${sel.size}${cached ? `(${MKW_AutoDiag.formatTokens(bTok)}t)` : ''}` : (tot ? `${tot}条` : '展开')}`;
                }
              });
              cfgCard.querySelectorAll('.mkw-ad-wb-book-chk').forEach((bChk) => {
                if (bChk.dataset.book === targetBook) {
                  bChk.checked = sel.size > 0;
                }
              });
            }
          }

          function refreshDiagCtxTokenBadge() {
            if (typeof MKW_AutoDiag?.estimateReadableContextTokens !== 'function') return;
            const mySeq = ++diagCtxTokSeq;
            MKW_AutoDiag.estimateReadableContextTokens().then(async (st) => {
              let memStat = null;
              try {
                const diagCardKeyNow = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
                if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.estimateCrossCardMemoryInjection === 'function') {
                  memStat = await MKW_Personas.estimateCrossCardMemoryInjection({ dept: 'diag', cardKey: diagCardKeyNow });
                }
              } catch {}
              if (disposed || myEpoch !== renderEpoch || mySeq !== diagCtxTokSeq) return;
              const el = cfgCard.querySelector('#mkw_ad_ctx_tok');
              if (!el || !st) return;
              const f = MKW_AutoDiag.formatTokens;
              const memoryTokens = memStat ? (Number(memStat.tokens) || 0) : 0;
              const memoryWarnLimit = (typeof MKW_Personas !== 'undefined' && Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS) > 0)
                ? Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS)
                : 300000;
              const memoryOver = memoryTokens > memoryWarnLimit;
              lastDiagCtxStats = { st, memoryTokens, memoryOver };
              el.textContent = '📊 ~' + f(st.total) + (memoryOver ? ' · ⚠️记忆' + f(memoryTokens) : '');
              el.style.color = st.total > 250000 ? 'var(--tr-warn,#d97706)' : '';
              const segs = [];
              if (st.floors > 0) segs.push(`楼层~${f(st.floors)}`);
              if (st.regex > 0) segs.push(`正则~${f(st.regex)}`);
              if (st.vars > 0) segs.push(`变量~${f(st.vars)}`);
              if (st.wb > 0) segs.push(`世界书~${f(st.wb)}`);
              if (st.card > 0) segs.push(`设定~${f(st.card)}`);
              if (st.note > 0) segs.push(`备注~${f(st.note)}`);
              const wbB = st.wbBreakdown || null;
              const wbDetailParts = [];
              if (wbB) {
                wbDetailParts.push(wbB.mode === 'manual_only' ? '模式:仅手选' : '模式:智能筛选');
                if (wbB.whitelist > 0) wbDetailParts.push(`规则白名单${wbB.whitelist}条`);
                if (wbB.constant > 0) wbDetailParts.push(`蓝灯${wbB.constant}条`);
                if (wbB.keyword > 0) wbDetailParts.push(`命中绿灯${wbB.keyword}条`);
                if (wbB.manual > 0) wbDetailParts.push(`手选${wbB.manual}条`);
                if (wbB.ejsRendered > 0) wbDetailParts.push(`EJS渲染${wbB.ejsRendered}条`);
                if (wbB.ejsSkipped > 0) wbDetailParts.push(`EJS空跳过${wbB.ejsSkipped}条`);
              }
              el.title = '点击展开明细｜质检可读约 ' + f(st.total) + ' tok（' + (segs.join(' · ') || '空') + '）' + (wbDetailParts.length ? '；世界书[' + wbDetailParts.join(' / ') + ']' : '') + (memoryTokens > 0 ? '；跨卡记忆约 ' + f(memoryTokens) + ' tok' + (memoryOver ? '（超过30万，仍可发送，可自行减少勾选条目/文件）' : '') : '');
              const detailEl = cfgCard.querySelector('#mkw_ad_ctx_tok_detail');
              if (detailEl) {
                detailEl.innerHTML = `<div><b>上下文构成</b>：${esc(segs.join(' · ') || '空')}</div>` + (wbDetailParts.length ? `<div><b>世界书明细</b>：${esc(wbDetailParts.join(' · '))}</div>` : '') + (memoryTokens > 0 ? `<div><b>跨卡记忆</b>：~${esc(f(memoryTokens))} tok${memoryOver ? '（偏高，仍可发送）' : ''}</div>` : '');
              }
            }).catch(() => {});
          }
          hydrateSelectedWbTokensInBg(() => {
            syncWbCountersInPlace('');
            refreshDiagCtxTokenBadge();
          if (typeof refreshDiagMemStat === 'function') refreshDiagMemStat();
          });
          refreshDiagCtxTokenBadge();

          const pSel = cfgCard.querySelector('#mkw_ad_persona_sel');
          pSel?.addEventListener('click', (e) => e.stopPropagation());
          pSel?.addEventListener('change', (e) => {
            e.stopPropagation();
            if (typeof MKW_Personas === 'undefined') return;
            const p = MKW_Personas.setActivePersona('diag', e.target.value, '');
            if (p) notify(`已切换本卡测试组值班：${p.name}（${p.roleTitle}）`);
            renderChatStream();
          });
          cfgCard.querySelectorAll('.mkw-ad-sw').forEach((btn) => {
            btn.addEventListener('click', () => {
              if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
              const k = btn.dataset.k;
              const next = !MKW_AutoDiag.getSettings()[k];
              MKW_AutoDiag.updateSetting(k, next);
              btn.classList.toggle('is-on', next);
              btn.setAttribute('aria-checked', next ? 'true' : 'false');
              if (k === 'enableMsgFix' || k === 'enableVarFix' || k === 'autoTrigger' || k === 'masterEnabled' || k === 'renderEjsInDiag' || k === 'cleanHistoryFloors') refreshDiagCtxTokenBadge();
              if (k === 'masterEnabled') {
                if (next) notify('已启用接管：请记得关闭酒馆内置变量更新及其他处理变量的脚本');
                renderCfgCard();
              }
            });
          });
          cfgCard.querySelectorAll('.mkw-ad-help-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              const k = btn.dataset.help;
              openHelpKey = openHelpKey === k ? '' : k;
              cfgCard.querySelectorAll('.mkw-ad-help-btn').forEach((b) => b.classList.toggle('is-open', b.dataset.help === openHelpKey));
              cfgCard.querySelectorAll('.mkw-ad-help-tip').forEach((el) => {
                el.style.display = el.dataset.helpTip === openHelpKey ? 'block' : 'none';
              });
            });
          });
          cfgCard.querySelector('#mkw_ad_ctx_floors')?.addEventListener('change', (e) => {
            MKW_AutoDiag.updateSetting('contextFloors', Number(e.target.value));
            refreshDiagCtxTokenBadge();
          });
          cfgCard.querySelector('#mkw_ad_wb_mode')?.addEventListener('change', (e) => {
            MKW_AutoDiag.updateSetting('wbMode', e.target.value === 'manual_only' ? 'manual_only' : 'smart');
            refreshDiagCtxTokenBadge();
          });
          const tokBadgeEl = cfgCard.querySelector('#mkw_ad_ctx_tok');
          const toggleTokDetail = (ev) => {
            if (ev) ev.stopPropagation();
            autoTokDetailOpen = !autoTokDetailOpen;
            const dEl = cfgCard.querySelector('#mkw_ad_ctx_tok_detail');
            if (dEl) dEl.style.display = autoTokDetailOpen ? 'block' : 'none';
            if (autoTokDetailOpen && !lastDiagCtxStats) refreshDiagCtxTokenBadge();
          };
          tokBadgeEl?.addEventListener('click', toggleTokDetail);
          tokBadgeEl?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTokDetail(e); }
          });
          cfgCard.querySelector('#mkw_ad_pin_note')?.addEventListener('input', (e) => {
            MKW_AutoDiag.setCardPinNote?.(e.target.value);
            if (pinNoteTokTimer) clearTimeout(pinNoteTokTimer);
            pinNoteTokTimer = setTimeout(() => {
              pinNoteTokTimer = null;
              refreshDiagCtxTokenBadge();
            }, 240);
          });
          cfgCard.querySelector('#mkw_ad_wb_toggle')?.addEventListener('click', async () => {
            autoWbOpen = !autoWbOpen;
            renderCfgCard();
            if (autoWbOpen && !wbBooksCache) {
              wbBooksCache = await MKW_AutoDiag.listDiagWorldbooks();
              if (disposed || myEpoch !== renderEpoch) return;
              diagWbOrderNames = null;
              renderCfgCard();
              if (autoWbFilter.trim().length >= 2) void preloadDiagWbEntriesForSearch(autoWbFilter);
            }
          });
          cfgCard.querySelector('#mkw_ad_wb_only_sel')?.addEventListener('click', () => {
            autoWbOnlySelected = !autoWbOnlySelected;
            renderCfgCard();
          });
          cfgCard.querySelector('#mkw_ad_wb_clear_all')?.addEventListener('click', () => {
            MKW_AutoDiag.clearAllWbSelections();
            cfgCard.querySelectorAll('.mkw-ad-wb-book-chk, .mkw-ad-wb-entry-chk').forEach((el) => { el.checked = false; });
            cfgCard.querySelectorAll('.mkw-ad-wb-book-stat').forEach((el) => {
              const isB = el.dataset.bound === '1';
              const tot = el.dataset.total;
              el.textContent = `${isB ? '绑定·' : ''}${tot ? `${tot}条` : '展开'}`;
            });
            syncWbCountersInPlace('');
            if (autoWbOnlySelected) renderCfgCard();
            else refreshDiagCtxTokenBadge();
          });
          cfgCard.querySelector('#mkw_ad_wb_refresh')?.addEventListener('click', async () => {
            wbBooksCache = null;
            wbEntriesCache.clear();
            diagWbOrderNames = null;
            diagWbPreloadGen++;
            diagWbPreloadQ = '';
            diagWbPreloadInflight.clear();
            renderCfgCard();
            wbBooksCache = await MKW_AutoDiag.listDiagWorldbooks();
            if (disposed || myEpoch !== renderEpoch) return;
            renderCfgCard();
            if (autoWbFilter.trim().length >= 2) void preloadDiagWbEntriesForSearch(autoWbFilter);
          });
          (() => {
            const qInp = cfgCard.querySelector('#mkw_ad_wb_q');
            if (!qInp) return;
            let qComp = false;
            const applyQ = (val) => {
              autoWbFilter = val || '';
              renderCfgCard();
              const qEl = cfgCard.querySelector('#mkw_ad_wb_q');
              if (qEl) { qEl.focus(); qEl.setSelectionRange?.(qEl.value.length, qEl.value.length); }
              if (autoWbFilter.trim().length >= 2) void preloadDiagWbEntriesForSearch(autoWbFilter);
            };
            const scheduleQ = (val) => {
              if (wbFilterTimer) clearTimeout(wbFilterTimer);
              wbFilterTimer = setTimeout(() => {
                wbFilterTimer = null;
                applyQ(val);
              }, 180);
            };
            qInp.addEventListener('compositionstart', () => { qComp = true; });
            qInp.addEventListener('compositionend', (e) => { qComp = false; scheduleQ(e.target.value); });
            qInp.addEventListener('input', (e) => { if (qComp) return; scheduleQ(e.target.value); });
            cfgCard.querySelector('#mkw_ad_wb_q_clear')?.addEventListener('click', () => {
              if (wbFilterTimer) { clearTimeout(wbFilterTimer); wbFilterTimer = null; }
              qComp = false;
              applyQ('');
            });
          })();
          cfgCard.querySelectorAll('.mkw-ad-wb-book-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const bName = btn.dataset.book;
              if (expandedWbBooks.has(bName)) expandedWbBooks.delete(bName);
              else expandedWbBooks.add(bName);
              if (autoWbFilter.trim()) diagWbSearchKeepBook = bName;
              renderCfgCard();
              if (expandedWbBooks.has(bName) && !wbEntriesCache.has(bName)) {
                const entries = await MKW_AutoDiag.loadDiagWorldbookEntries(bName);
                if (disposed || myEpoch !== renderEpoch) return;
                wbEntriesCache.set(bName, entries);
                renderCfgCard();
              }
            });
          });
          cfgCard.querySelectorAll('.mkw-ad-wb-book-chk').forEach((chk) => {
            chk.addEventListener('change', async () => {
              const bName = chk.dataset.book;
              let entries = wbEntriesCache.get(bName);
              if (!entries) {
                entries = await MKW_AutoDiag.loadDiagWorldbookEntries(bName);
                if (disposed || myEpoch !== renderEpoch) return;
                wbEntriesCache.set(bName, entries);
              }
              const enabledUids = entries.filter((e) => !e.disable).map((e) => e.uid);
              MKW_AutoDiag.toggleWholeWorldbook(bName, enabledUids, chk.checked);
              const enabledUidSet = new Set(enabledUids.map(String));
              cfgCard.querySelectorAll('.mkw-ad-wb-entry-chk').forEach((eChk) => {
                if (eChk.dataset.book === bName && enabledUidSet.has(String(eChk.value))) eChk.checked = chk.checked;
              });
              syncWbCountersInPlace(bName);
              refreshDiagCtxTokenBadge();
            });
          });
          cfgCard.querySelectorAll('.mkw-ad-wb-entry-chk').forEach((chk) => {
            chk.addEventListener('change', () => {
              MKW_AutoDiag.toggleWbEntry(chk.dataset.book, chk.value, chk.checked);
              syncWbCountersInPlace(chk.dataset.book);
              refreshDiagCtxTokenBadge();
            });
          });
          cfgCard.querySelector('#mkw_ad_clear_hist')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (!clearConfirmArmed) {
              clearConfirmArmed = true;
              clearTimeout(clearConfirmTimer);
              clearConfirmTimer = setTimeout(() => {
                clearConfirmArmed = false;
                const btn = cfgCard.querySelector('#mkw_ad_clear_hist');
                if (btn) { btn.textContent = '清空'; btn.classList.remove('mkw-btn-primary'); }
              }, 3000);
              const btn = cfgCard.querySelector('#mkw_ad_clear_hist');
              if (btn) { btn.textContent = '确认清空?'; btn.classList.add('mkw-btn-primary'); }
              return;
            }
            clearTimeout(clearConfirmTimer);
            clearConfirmArmed = false;
            const btn = cfgCard.querySelector('#mkw_ad_clear_hist');
            if (btn) { btn.textContent = '清空'; btn.classList.remove('mkw-btn-primary'); }
            await MKW_AutoDiag.clearHistory();
            if (disposed || myEpoch !== renderEpoch) return;
            notify('已清空当前自动诊断对话记忆');
          });

          const nextCfgBody = cfgCard.querySelector('.mkw-ad-cfg-body');
          const nextWbList = cfgCard.querySelector('.mkw-ad-wb-list');
          const nextWbEntries = cfgCard.querySelector('.mkw-ad-wb-entries');
          if (nextCfgBody && prevCfgTop > 0) nextCfgBody.scrollTop = prevCfgTop;
          if (nextWbList && prevWbListTop > 0) nextWbList.scrollTop = prevWbListTop;
          if (nextWbEntries && prevWbEntriesTop > 0) nextWbEntries.scrollTop = prevWbEntriesTop;
        }

        function renderChatStream() {
          const adRouteHost = body.querySelector('#mkw_ad_route_banner_host');
          if (adRouteHost && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteNoticeBannerHtml === 'function') {
            adRouteHost.innerHTML = MKW_Personas.renderRouteNoticeBannerHtml(typeof loadConfig === 'function' ? loadConfig() : {}, 'diag');
            adRouteHost.querySelector('.mkw-route-banner-close')?.addEventListener('click', () => {
              if (typeof MKW_Personas.dismissRouteBanner === 'function') MKW_Personas.dismissRouteBanner();
              adRouteHost.innerHTML = '';
            });
          }
          const chatBox = body.querySelector('#mkw_ad_chat_box');
          if (!chatBox) return;
          const prevChatTop = chatBox.scrollTop || 0;
          const followLatest = scrollBottom && isNearChatBottom(chatBox);
          const hist = MKW_AutoDiag.getHistory();
          refreshDiagMemStat(hist);
          const busy = MKW_AutoDiag.getIsBusy();
          const adCasualRun = Boolean(busy && typeof MKW_AutoDiag.getActiveRunIsCasual === 'function' && MKW_AutoDiag.getActiveRunIsCasual());
          const adWaitingHint = busy
            ? ((typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getWaitingHint === 'function')
              ? MKW_Personas.getWaitingHint('diag', adCasualRun)
              : (adCasualRun ? '正在回复…' : '⏳ 正在诊断楼层并生成修复方案…'))
            : '';
          const profile = typeof MKW_VariableBridge !== 'undefined' && MKW_VariableBridge.detectCardVariableProfile
            ? MKW_VariableBridge.detectCardVariableProfile()
            : { isVariableCard: false };

          const adWg = typeof MKW_Personas !== 'undefined' ? MKW_Personas.getWelcomeGreeting('diag', '') : null;
          const adInputEl = body.querySelector('#mkw_ad_input');
          if (adInputEl && adWg?.placeholder) adInputEl.placeholder = adWg.placeholder;
          const _adPersonaOn = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isEnabled === 'function' ? MKW_Personas.isEnabled() : false;
          const _adPersonaId = adWg?.persona?.id || 'tool';
          const _adLimCheck = Number(chatBox._adVisLimit) || 30;
          let _adStreamSig = `${_adPersonaOn ? 1 : 0}|${_adPersonaId}|${busy ? 1 : 0}|${adCasualRun ? 1 : 0}|${adWaitingHint}|${profile.isVariableCard ? 1 : 0}|${editingDiagMsgId || ''}|${_adLimCheck}|${hist.length}`;
          for (let _ai = 0; _ai < hist.length; _ai++) {
            const _am = hist[_ai];
            if (!_am) continue;
            const _ac = String(_am.content || '');
            const _ar = String(_am.rawReply || '');
            const _dr = _am.diagResult;
            const _drFlags = _dr ? `${_dr._missingPatchWarn ? 1 : 0}${_dr._fromReasoning ? 1 : 0}${_dr.messageFix?.needed ? 1 : 0}${_dr.variableFix?.needed ? 1 : 0}` : '';
            const _sugRaw = _dr ? JSON.stringify({ v: _dr.variableSuggestions || [], m: _dr.messageSuggestions || [], p: _dr.pendingSuggestions || [], s: _dr.suggestions || [] }) : '';
            _adStreamSig += `|${_am.id || _ai}:${_ac.length}:${_mkwFastStrHash(_ac)}:${_ar.length}:${_mkwFastStrHash(_ar)}:${_am.msgApplied ? 1 : 0}:${_am.varApplied ? 1 : 0}:${_am.isError ? 1 : 0}:${_am.diagResult ? 1 : 0}:${_drFlags}:${_sugRaw.length}:${_mkwFastStrHash(_sugRaw)}`;
          }
          if (chatBox._lastAdStreamSig === _adStreamSig && chatBox.childNodes.length > 0) {
            const sendBtnFast = body.querySelector('#mkw_ad_send');
            const stopBtnFast = body.querySelector('#mkw_ad_stop');
            const quickBtnFast = body.querySelector('#mkw_ad_run_now');
            if (sendBtnFast) { sendBtnFast.disabled = busy; sendBtnFast.style.display = busy ? 'none' : ''; }
            if (stopBtnFast) { stopBtnFast.disabled = !busy; stopBtnFast.style.display = busy ? '' : 'none'; }
            if (quickBtnFast) { quickBtnFast.disabled = busy; quickBtnFast.textContent = busy ? (adCasualRun ? '🩺 诊本楼' : '诊断中...') : '🩺 诊本楼'; }
            renderDiagHandoffBanner();
            if (followLatest) chatBox.scrollTop = chatBox.scrollHeight;
            return;
          }
          chatBox._lastAdStreamSig = _adStreamSig;

          const diagVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
            ? MKW_Personas.computeVisibleMessageFlags(hist, 'diag', '')
            : hist.map(() => true);
          const hasVisibleDiagMsgs = hist.length > 0 && diagVisFlags.some(Boolean);
          const fmtMiniTs = (t) => (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatCompactMsgTime === 'function'
            ? (MKW_Personas.formatCompactMsgTime(t) || formatTs(t))
            : formatTs(t));
          const fmtAdRouteTag = (msgObj) => {
            if (typeof MKW_Personas === 'undefined' || typeof MKW_Personas.renderRouteKindBadgeHtml !== 'function') return '';
            const rk = msgObj?.routeKind || 'work';
            return MKW_Personas.renderRouteKindBadgeHtml(rk);
          };
          chatBox.innerHTML = !hasVisibleDiagMsgs
            ? `<div class="ws-welcome mkw-ad-empty-fill"><span class="ws-emblem"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5M5 11h3l2-4 2 7 1-3h3"/></svg></span>
                 <div style="font-weight:700;font-size:13px;color:var(--tr-accent,#285446);margin-bottom:4px;">${esc(adWg?.title || (profile.isVariableCard ? '🎲 变量卡已就绪（双轨诊断）' : '📄 纯文字卡（已自动跳过变量轨）'))}</div>
                 <div style="font-size:12px;line-height:1.6;margin-bottom:5px;">${esc(adWg?.body || '点左下角「🩺 诊本楼」或直接发消息与 AI 对话；开启「每次回复后自动诊断」后将自动接管。')}</div>
                 <div class="mkw-muted-line" style="font-size:11px;">当前状态：${profile.isVariableCard ? '🎲 变量卡已就绪（双轨巡检）' : '📄 纯文字卡（已自动跳过变量轨）'} · 开启「每次回复后自动诊断」后不打开弹窗也会自动运行。</div>
               </div>`
            : (() => {
                const dVisIdx = [];
                for (let k = 0; k < hist.length; k++) { if (diagVisFlags[k]) dVisIdx.push(k); }
                const dLim = Number(chatBox._adVisLimit) || 30;
                const dHidden = dVisIdx.length > 40 ? Math.max(0, dVisIdx.length - dLim) : 0;
                const dMinIdx = dHidden > 0 ? dVisIdx[dHidden] : 0;
                const dMore = dHidden > 0
                  ? `<div style="text-align:center;padding:4px 0;"><button type="button" id="mkw_ad_load_more_btn" class="tr-btn xs sec" style="font-size:11px;">⬆️ 加载更早消息（还有 ${dHidden} 条）</button></div>`
                  : '';
                return dMore + hist.map((m, mIdx) => {
                if (!diagVisFlags[mIdx] || mIdx < dMinIdx) return '';
                if (m.isMemNotice || m.role === 'notice') {
                  return `<div class="mkw-ad-mem-notice">🗜️ ${esc(m.content || '记忆已压缩')}</div>`;
                }
                if (m.role === 'user') {
                  const isEditAd = editingDiagMsgId && editingDiagMsgId === m.id;
                  const adHandoffChipHtml = (m.handoffCard && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderHandoffReceiptHtml === 'function')
                    ? MKW_Personas.renderHandoffReceiptHtml(m.handoffCard, esc)
                    : '';
                  return `
                    <div class="mkw-ad-msg-user">
                      <div class="mkw-ad-bubble-user">
                        ${isEditAd ? `
                          <div style="display:flex;flex-direction:column;gap:5px;min-width:190px;">
                            <textarea class="mkw-ad-edit-ta" data-mid="${esc(m.id)}" rows="3" style="width:100%;box-sizing:border-box;font-size:12px;padding:6px 8px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);color:var(--tr-tx);resize:vertical;">${esc(m.content)}</textarea>
                            <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;">
                              <button type="button" class="mkw-ad-mini-btn mkw-ad-edit-cancel" data-mid="${esc(m.id)}">取消</button>
                              <button type="button" class="mkw-ad-mini-btn mkw-ad-edit-save" data-mid="${esc(m.id)}">保存</button>
                              <button type="button" class="mkw-ad-mini-btn mkw-ad-edit-save-retry" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>保存并重试</button>
                            </div>
                          </div>
                        ` : `${adHandoffChipHtml}${m.content ? `<div>${esc(m.content)}</div>` : ''}`}
                      </div>
                      ${isEditAd ? '' : `
                      <div class="mkw-ad-meta-row">
                        <span class="mkw-ad-time mkw-msg-ts" style="font-size:9.5px;opacity:0.58;letter-spacing:0.2px;font-variant-numeric:tabular-nums;">${fmtMiniTs(m.timestamp)}</span>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-edit-user" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>编辑</button>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-retry-user" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>重试</button>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-copy" data-mid="${esc(m.id)}">复制</button>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-del" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>删除</button>
                      </div>`}
                    </div>
                  `;
                }
                const dr = m.diagResult;
                if (!dr) {
                  const rawHandoff = !m.isError ? parseDiagHandoffDirective(String(m.rawReply || '').trim()) : { cleanText: String(m.rawReply || '').trim(), handoff: null };
                  const contentCleanBase = m.isError ? m.content : (typeof stripAiThinkingAndWrappers === 'function' ? stripAiThinkingAndWrappers(m.content) : m.content);
                  const contentHandoff = !m.isError ? parseDiagHandoffDirective(contentCleanBase) : { cleanText: String(contentCleanBase || ''), handoff: null };
                  const rawTxt = rawHandoff.cleanText.trim();
                  const noDrHandoffBtn = !m.isError ? buildDiagHandoffBtnHtml(contentHandoff.handoff || rawHandoff.handoff, m.speaker, esc) : '';
                  const spTag = (m.speaker?.badge || m.speaker?.name) ? `<div style="font-size:10.5px;font-weight:700;color:var(--tr-gold,var(--tr-accent,#8D6A38));margin-bottom:3px;">${m.speaker.badge ? esc(m.speaker.badge) : `${m.speaker.mode === 'tool' ? '🛠️ ' : '✨ '}${esc(m.speaker.name)}`}</div>` : '';
                  return `
                    <div class="mkw-ad-msg-ai">
                      <div class="mkw-ad-card">
                        ${spTag}
                        <div style="font-size:12.5px;font-weight:700;color:${m.isError ? 'var(--tr-err,#dc2626)' : 'var(--tr-tx,#141824)'};">${esc(contentHandoff.cleanText)}</div>
                        ${rawTxt ? `<div class="mkw-ad-prose">${(!m.isError && typeof renderWorkReplyMarkdown === 'function') ? renderWorkReplyMarkdown(rawTxt, esc) : esc(rawTxt)}</div>` : ''}
                        <div class="mkw-ad-track">
                          <div class="mkw-ad-track-row">
                            <span class="mkw-ad-track-txt"><strong>📝 正文/美化：</strong>未改动</span>
                          </div>
                        </div>
                        <div class="mkw-ad-track is-err">
                          <div class="mkw-ad-track-row">
                            <span class="mkw-ad-track-txt"><strong>🎲 变量更新：</strong>失败未更新（已保留原变量并刷新状态栏）</span>
                          </div>
                        </div>
                      </div>
                      ${noDrHandoffBtn}
                      <div class="mkw-ad-foot-ops">
                        <span class="mkw-ad-time mkw-msg-ts" style="font-size:9.5px;opacity:0.58;letter-spacing:0.2px;font-variant-numeric:tabular-nums;">${fmtMiniTs(m.timestamp)}</span>
                        <div class="mkw-ad-ops-grp">
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-rerun" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>重试</button>
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-copy" data-mid="${esc(m.id)}">复制</button>
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-del" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>删除</button>
                        </div>
                      </div>
                    </div>
                  `;
                }
                const mf = dr.messageFix || { needed: false, reason: '无异常', patches: [] };
                const vf = dr.variableFix || { needed: false, reason: '无异常', patch: {} };
                const pendingSugs = m.isAuto ? [] : getPendingDiagnosticSuggestions(dr);
                const vfOps = Array.isArray(vf.ops) ? vf.ops : (Array.isArray(dr.variableOps) ? dr.variableOps : []);
                const ruleAudit = Array.isArray(vf.ruleAudit) ? vf.ruleAudit : (Array.isArray(dr.ruleAudit) ? dr.ruleAudit : []);
                const auditApplied = ruleAudit.filter((x) => x && x.status === 'applied').length;
                const auditSkipped = ruleAudit.filter((x) => x && x.status === 'not_triggered').length;
                const auditBlocked = ruleAudit.filter((x) => x && x.status === 'blocked').length;
                const ruleCoverageMissing = Array.isArray(dr.ruleCoverageMissing) ? dr.ruleCoverageMissing : [];
                const varKeys = (vfOps.length ? vfOps.map((o) => o.path || '（整树）') : Object.keys(vf.patch || {})).slice(0, 4).join('、');
                const rawProseTxt = String(m.content || dr.summary || '').trim();
                const proseHandoff = parseDiagHandoffDirective(rawProseTxt);
                const rawReplyHandoff = (!proseHandoff.handoff && m.rawReply) ? parseDiagHandoffDirective(String(m.rawReply)) : { cleanText: '', handoff: null };
                const proseTxt = proseHandoff.cleanText.trim();
                const adHandoffBtnHtml = buildDiagHandoffBtnHtml(proseHandoff.handoff || rawReplyHandoff.handoff, m.speaker, esc);
                const hasDetailBlocks = Boolean(
                  (mf.needed && Array.isArray(mf.patches) && mf.patches.length > 0)
                  || (vf.needed && vf.patch && Object.keys(vf.patch).length > 0)
                  || vfOps.length > 0
                  || ruleAudit.length > 0
                  || ruleCoverageMissing.length > 0
                  || pendingSugs.length > 0
                  || m.rawReply
                );
                const spTag2 = (m.speaker?.badge || m.speaker?.name) ? `<div style="font-size:10.5px;font-weight:700;color:var(--tr-gold,var(--tr-accent,#8D6A38));margin-bottom:3px;">${m.speaker.badge ? esc(m.speaker.badge) : `${m.speaker.mode === 'tool' ? '🛠️ ' : '✨ '}${esc(m.speaker.name)}`}</div>` : '';
                const isPureCasualCard = Boolean((dr._isPureChat || m.routeKind === 'casual') && !mf.needed && !vf.needed && !dr._missingPatchWarn && pendingSugs.length === 0 && ruleAudit.length === 0);
                if (isPureCasualCard && proseTxt) {
                  const casualParts = typeof splitCasualVisualBubbles === 'function' ? splitCasualVisualBubbles(proseTxt, 3) : [proseTxt];
                  const segCls = ' mkw-casual-seg';
                  return `
                    <div class="mkw-ad-msg-ai" style="gap:5px;">
                      ${casualParts.map((seg, segIdx) => `
                        <div class="mkw-ad-card${segCls}">
                          ${segIdx === 0 ? spTag2 : ''}
                          <div class="mkw-ad-prose">${esc(seg)}</div>
                        </div>
                      `).join('')}
                      ${adHandoffBtnHtml}
                      <div class="mkw-ad-foot-ops">
                        <span style="display:inline-flex;align-items:center;gap:4px;"><span class="mkw-ad-time mkw-msg-ts" style="font-size:9.5px;opacity:0.58;letter-spacing:0.1px;font-variant-numeric:tabular-nums;">${fmtMiniTs(m.timestamp)}</span>${fmtAdRouteTag(m)}</span>
                        <div class="mkw-ad-ops-grp">
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-rerun" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>重试</button>
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-copy" data-mid="${esc(m.id)}">复制</button>
                          <button type="button" class="mkw-ad-mini-btn mkw-ad-del" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>删除</button>
                        </div>
                      </div>
                    </div>
                  `;
                }
                return `
                  <div class="mkw-ad-msg-ai">
                    <div class="mkw-ad-card">
                      ${spTag2}
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                        <span style="font-size:12px;font-weight:700;">${dr._isPureChat && !mf.needed && !vf.needed && pendingSugs.length === 0 ? '💬 闲聊' : `${m.isAuto ? '🤖 自动诊断' : '🩺 诊断结果'}${m.targetFloor >= 0 ? ` · #${m.targetFloor}楼` : ''}`}</span>
                      </div>
                      ${proseTxt ? `<div class="mkw-ad-prose">${typeof renderWorkReplyMarkdown === 'function' ? renderWorkReplyMarkdown(proseTxt, esc) : esc(proseTxt)}</div>` : ''}
                      ${dr._isPureChat && !mf.needed && !vf.needed && !dr._missingPatchWarn && pendingSugs.length === 0 ? '' : `
                      <div class="mkw-ad-track ${!mf.needed ? 'is-ok' : ''}">
                        <div class="mkw-ad-track-row">
                          <span class="mkw-ad-track-txt"><strong>📝 正文/美化：</strong>${mf.needed ? esc(mf.reason) : '无异常（已跳过）'}</span>
                          ${mf.needed ? `<div class="mkw-ad-track-act">${m.msgApplied
                            ? `<button type="button" class="mkw-btn mkw-ad-act-btn mkw-ad-msg-rb" data-mid="${esc(m.id)}">↩️ 撤回正文</button>`
                            : `<button type="button" class="mkw-btn mkw-btn-primary mkw-ad-act-btn mkw-ad-msg-apply" data-mid="${esc(m.id)}">应用正文</button>`}</div>` : ''}
                        </div>
                      </div>
                      ${dr._fromReasoning ? `<div style="font-size:11px;padding:4px 8px;border-radius:7px;background:rgba(141,106,56,0.12);border:1px solid rgba(141,106,56,0.35);color:var(--tr-gold,var(--tr-accent,#8D6A38));">💡 已从思考过程抢救出可执行补丁，请核对明细后点应用</div>` : ''}
                      ${dr._missingPatchWarn && !vf.needed && !mf.needed ? `
                      <div class="mkw-ad-track" style="border-color:rgba(217,119,6,0.45);background:rgba(217,119,6,0.10);">
                        <div class="mkw-ad-track-row">
                          <span class="mkw-ad-track-txt" style="color:var(--tr-gold,#b45309);"><strong>⚠️ 未产出可执行补丁：</strong>模型正文说明了改动，但末尾 JSON 补丁为空</span>
                          <div class="mkw-ad-track-act"><button type="button" class="mkw-btn mkw-btn-primary mkw-ad-act-btn mkw-ad-complete-json" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>🧩 补出补丁</button></div>
                        </div>
                      </div>` : `
                      <div class="mkw-ad-track ${!vf.needed ? 'is-ok' : ''}">
                        <div class="mkw-ad-track-row">
                          <span class="mkw-ad-track-txt"><strong>🎲 变量更新：</strong>${vf.needed ? esc(vf.reason) + (varKeys ? ` (${esc(varKeys)})` : '') : (ruleAudit.length ? '无变量操作（规则已审计）' : '无异常')}</span>
                          ${vf.needed ? `<div class="mkw-ad-track-act">${m.varApplied
                            ? `<button type="button" class="mkw-btn mkw-ad-act-btn mkw-ad-var-rb" data-mid="${esc(m.id)}">↩️ 撤回变量</button>`
                            : `<button type="button" class="mkw-btn mkw-btn-primary mkw-ad-act-btn mkw-ad-var-apply" data-mid="${esc(m.id)}">应用变量</button>`}</div>` : ''}
                        </div>
                      </div>`}`}
                      ${ruleAudit.length > 0 ? `<div class="tr-muted" style="font-size:11px;padding:2px 4px;">🧾 规则审计：共 ${esc(String(ruleAudit.length))} 条 · 执行 ${esc(String(auditApplied))} · 未触发 ${esc(String(auditSkipped))} · 阻塞 ${esc(String(auditBlocked))}</div>` : ''}
                      ${ruleCoverageMissing.length > 0 ? `<div class="mkw-ad-track" style="border-color:rgba(141,106,56,0.32);background:rgba(141,106,56,0.07);"><div class="mkw-ad-track-row"><span class="mkw-ad-track-txt" style="color:var(--tr-gold,#8D6A38);"><strong>ℹ️ 规则审计提示：</strong>未在审计表中匹配到 ${esc(ruleCoverageMissing.join('、'))}（仅作提示，不影响自动应用）。</span></div></div>` : ''}
                      ${renderPendingSuggestionsHtml(pendingSugs, esc)}
                      ${hasDetailBlocks ? `
                      <details class="mkw-ad-details" data-mid="${esc(m.id)}">
                        <summary>🔍 查看改动明细与原始回复</summary>
                        <pre class="mkw-ad-detail-pre"></pre>
                      </details>` : ''}
                    </div>
                    ${adHandoffBtnHtml}
                    <div class="mkw-ad-foot-ops">
                      <span style="display:inline-flex;align-items:center;gap:4px;"><span class="mkw-ad-time mkw-msg-ts" style="font-size:9.5px;opacity:0.58;letter-spacing:0.1px;font-variant-numeric:tabular-nums;">${fmtMiniTs(m.timestamp)}${m.varApplied && m.varWriteBackSnap ? ' · 已写回正文' : ''}</span>${fmtAdRouteTag(m)}</span>
                      <div class="mkw-ad-ops-grp">
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-rerun" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>重试</button>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-copy" data-mid="${esc(m.id)}">复制</button>
                        <button type="button" class="mkw-ad-mini-btn mkw-ad-del" data-mid="${esc(m.id)}" ${busy ? 'disabled' : ''}>删除</button>
                      </div>
                    </div>
                  </div>
                `;
              }).join('') + (busy && adWaitingHint ? `<div id="mkw_ad_wait_hint" class="mkw-muted-xs" style="padding:6px 2px;font-weight:600;">${esc(adWaitingHint)}</div>` : '');
              })();
          chatBox.querySelector('#mkw_ad_load_more_btn')?.addEventListener('click', () => { chatBox._adVisLimit = (Number(chatBox._adVisLimit) || 30) + 30; chatBox._lastAdStreamSig = ''; scrollBottom = false; renderChatStream(); });
          chatBox.querySelectorAll('details.mkw-ad-details').forEach((det) => {
            const hydrateAdDetail = () => {
              if (!det.open || det.dataset.hydrated === '1') return;
              const mid = String(det.getAttribute('data-mid') || '');
              const item = MKW_AutoDiag.getHistory().find((x) => x && String(x.id) === mid);
              if (!item) return;
              const drItem = item.diagResult || {};
              const mfItem = drItem.messageFix || { needed: false, patches: [] };
              const vfItem = drItem.variableFix || { needed: false, patch: {} };
              const blocks = [];
              if (mfItem.needed && Array.isArray(mfItem.patches) && mfItem.patches.length > 0) {
                blocks.push(`【正文补丁 (${mfItem.patches.length}处)】\n` + mfItem.patches.map((p, i) => `#${i + 1} 替换:\n- 原文: ${p.find}\n+ 改为: ${p.replace}`).join('\n'));
              }
              const auditItem = Array.isArray(drItem.ruleAudit) ? drItem.ruleAudit : (Array.isArray(vfItem.ruleAudit) ? vfItem.ruleAudit : []);
              const opsItem = Array.isArray(vfItem.ops) ? vfItem.ops : (Array.isArray(drItem.variableOps) ? drItem.variableOps : []);
              if (auditItem.length > 0) {
                const statusLbl = { applied: '已执行', not_triggered: '未触发', blocked: '阻塞' };
                blocks.push(`【规则审计 (${auditItem.length} 项)】\n` + auditItem.map((x, i) => {
                  const parts = [`#${i + 1} ${x.rule || '未命名规则'} [` + (statusLbl[x.status] || x.status || '未知') + ']'];
                  if (x.trigger) parts.push(`触发: ${x.trigger}`);
                  if (x.reason) parts.push(`说明: ${x.reason}`);
                  return parts.join(' · ');
                }).join('\n'));
              }
              if (Array.isArray(drItem.ruleCoverageMissing) && drItem.ruleCoverageMissing.length > 0) {
                blocks.push(`【规则审计提示 (${drItem.ruleCoverageMissing.length} 条)】\n${drItem.ruleCoverageMissing.join('\n')}\n仅作提示，不影响自动应用；可按需核对。`);
              }
              if (opsItem.length > 0) {
                blocks.push(`【变量操作 (${opsItem.length} 项)】\n` + opsItem.map((o, i) => {
                  const parts = [`#${i + 1} ${o.op || ''} ${o.path || '（整树）'}`];
                  if (o.value !== undefined) parts.push(`value: ${typeof o.value === 'string' ? o.value : JSON.stringify(o.value)}`);
                  if (o.rule) parts.push(`规则: ${o.rule}`);
                  if (o.reason) parts.push(`依据: ${o.reason}`);
                  return parts.join(' · ');
                }).join('\n'));
              }
              if (vfItem.needed && vfItem.patch && Object.keys(vfItem.patch).length > 0) {
                blocks.push(`【变量改动 Patch】\n${JSON.stringify(vfItem.patch, null, 2)}`);
              }
              const sugItems = getPendingDiagnosticSuggestions(drItem);
              if (sugItems.length > 0) {
                blocks.push(`【待确认建议 (${sugItems.length} 项，不计入自动应用/不直接生效)】\n` + sugItems.map((s, i) => {
                  const parts = [`#${i + 1} [${s.track === 'message' ? '正文/美化' : '变量'}]${s.key ? ` ${s.key}` : ''}`];
                  if (s.suggested) parts.push(`建议: ${s.suggested}`);
                  if (s.reason) parts.push(`理由: ${s.reason}`);
                  if (s.whyMust) parts.push(`为何必须: ${s.whyMust}`);
                  if (s.evidence) parts.push(`依据: ${s.evidence}`);
                  if (s.confidence) parts.push(`置信度: ${s.confidence}`);
                  return parts.join('\n');
                }).join('\n'));
              }
              if (item.rawReply) {
                blocks.push(`【模型完整原始回复】\n${item.rawReply}`);
              }
              const pre = det.querySelector('.mkw-ad-detail-pre');
              if (pre) pre.textContent = blocks.join('\n\n');
              det.dataset.hydrated = '1';
            };
            det.addEventListener('toggle', hydrateAdDetail);
            if (det.open) hydrateAdDetail();
          });

          const sendBtn = body.querySelector('#mkw_ad_send');
          const stopBtn = body.querySelector('#mkw_ad_stop');
          const quickBtn = body.querySelector('#mkw_ad_run_now');
          if (sendBtn) {
            sendBtn.disabled = busy;
            sendBtn.style.display = busy ? 'none' : '';
          }
          if (stopBtn) {
            stopBtn.disabled = !busy;
            stopBtn.style.display = busy ? '' : 'none';
          }
          if (quickBtn) {
            quickBtn.disabled = busy;
            quickBtn.textContent = busy ? (adCasualRun ? '🩺 诊本楼' : '诊断中...') : '🩺 诊本楼';
          }

          clearScrollHandles();
          if (followLatest) {
            const snapAdChat = () => {
              const cur = body.querySelector('#mkw_ad_chat_box') || chatBox;
              if (cur === chatBox && isNearChatBottom(cur)) cur.scrollTop = cur.scrollHeight;
            };
            chatBox.scrollTop = chatBox.scrollHeight;
            scheduleScrollRaf(() => {
              snapAdChat();
              scheduleScrollRaf(snapAdChat);
            });
            scheduleScrollTimer(snapAdChat, 60);
            scheduleScrollTimer(snapAdChat, 160);
          } else if (prevChatTop > 0) {
            chatBox.scrollTop = prevChatTop;
            scheduleScrollRaf(() => {
              const cur = body.querySelector('#mkw_ad_chat_box') || chatBox;
              if (cur) cur.scrollTop = prevChatTop;
            });
          }

          chatBox.querySelectorAll('.mkw-handoff-btn').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const toDept = String(b.getAttribute('data-to-dept') || '').trim().toLowerCase();
              if (!toDept) return;
              const summary = String(b.getAttribute('data-summary') || '').trim();
              const fromPersonaName = String(b.getAttribute('data-from-persona') || '').trim()
                || (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
                  ? String(MKW_Personas.getActivePersona('diag', typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '')?.name || '')
                  : '');
              try {
                if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.setPendingHandoff === 'function') {
                  MKW_Personas.setPendingHandoff({
                    fromDept: 'diag',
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
          renderDiagHandoffBanner();
          chatBox.querySelectorAll('.mkw-ad-edit-user').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              if (MKW_AutoDiag.getIsBusy()) return;
              editingDiagMsgId = String(b.dataset.mid || '');
              render(body, { notify, esc, SVG, formatTs, copyText, scrollBottom: false });
            });
          });
          chatBox.querySelectorAll('.mkw-ad-edit-cancel').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              editingDiagMsgId = '';
              render(body, { notify, esc, SVG, formatTs, copyText, scrollBottom: false });
            });
          });
          chatBox.querySelectorAll('.mkw-ad-edit-save').forEach((b) => {
            b.addEventListener('click', async (e) => {
              e.stopPropagation();
              const mid = String(b.dataset.mid || '');
              const ta = chatBox.querySelector(`.mkw-ad-edit-ta[data-mid="${mid}"]`);
              const nextTxt = String(ta?.value || '').trim();
              if (!nextTxt) { notify('消息内容不能为空'); return; }
              editingDiagMsgId = '';
              const r = await MKW_AutoDiag.updateUserMessage(mid, nextTxt);
              if (disposed || myEpoch !== renderEpoch) return;
              if (r?.ok) notify('已保存修改');
            });
          });
          chatBox.querySelectorAll('.mkw-ad-edit-save-retry').forEach((b) => {
            b.addEventListener('click', async (e) => {
              e.stopPropagation();
              if (MKW_AutoDiag.getIsBusy()) return;
              const mid = String(b.dataset.mid || '');
              const ta = chatBox.querySelector(`.mkw-ad-edit-ta[data-mid="${mid}"]`);
              const nextTxt = String(ta?.value || '').trim();
              if (!nextTxt) { notify('消息内容不能为空'); return; }
              editingDiagMsgId = '';
              await MKW_AutoDiag.updateUserMessage(mid, nextTxt);
              if (disposed || myEpoch !== renderEpoch) return;
              await MKW_AutoDiag.retryUserMessage(mid);
            });
          });
          chatBox.querySelectorAll('.mkw-ad-retry-user').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              if (MKW_AutoDiag.getIsBusy()) return;
              MKW_AutoDiag.retryUserMessage(b.dataset.mid);
            });
          });
          chatBox.querySelectorAll('.mkw-ad-rerun').forEach((b) => {
            b.addEventListener('click', (e) => { e.stopPropagation(); MKW_AutoDiag.rerunDiagnosis(b.dataset.mid); });
          });
          chatBox.querySelectorAll('.mkw-ad-copy').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const item = MKW_AutoDiag.getHistory().find((x) => x.id === b.dataset.mid);
              if (!item) return;
              const txt = String(item.rawReply || item.content || '').trim();
              if (typeof copyText === 'function') copyText(txt, '回复正文');
              else notify('已复制回复正文');
            });
          });
          chatBox.querySelectorAll('.mkw-ad-del').forEach((b) => {
            b.addEventListener('click', async (e) => {
              e.stopPropagation();
              const r = await MKW_AutoDiag.deleteMessage(b.dataset.mid);
              if (disposed || myEpoch !== renderEpoch) return;
              if (r?.ok) notify('已删除该条消息并同步记忆');
            });
          });
          chatBox.querySelectorAll('.mkw-ad-msg-apply').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const r = MKW_AutoDiag.applyMessageFix(b.dataset.mid);
              notify(r.ok ? '已应用正文修复' : (r.reason || '应用失败'));
            });
          });
          chatBox.querySelectorAll('.mkw-ad-msg-rb').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const r = MKW_AutoDiag.rollbackMessageFix(b.dataset.mid);
              notify(r.ok ? '已撤回正文修复' : (r.reason || '撤回失败'));
            });
          });
          chatBox.querySelectorAll('.mkw-ad-var-apply').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const r = MKW_AutoDiag.applyVariableFix(b.dataset.mid);
              notify(r.ok ? '已应用变量更新' : (r.reason || '应用失败'));
            });
          });
          chatBox.querySelectorAll('.mkw-ad-var-rb').forEach((b) => {
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              const r = MKW_AutoDiag.rollbackVariableFix(b.dataset.mid);
              notify(r.ok ? '已撤回变量更新' : (r.reason || '撤回失败'));
            });
          });
          chatBox.querySelectorAll('.mkw-ad-complete-json').forEach((b) => {
            b.addEventListener('click', async (e) => {
              e.stopPropagation();
              const item = MKW_AutoDiag.getHistory().find((x) => x.id === b.dataset.mid);
              if (!item) return;
              const baseReq = String(item.userPrompt || '').trim();
              const prompt = (baseReq ? `${baseReq}\n` : '') + '请把刚才口头说明的全部规则结算结果和正文改动完整写入末尾 ```json：variableOps 写规则驱动操作，ruleAudit 覆盖所有规则，messageFix.patches 写正文技术修复；严禁留空或把规则更新藏进建议区。';
              const r = await MKW_AutoDiag.runDiagnosis({ targetFloor: item.targetFloor >= 0 ? item.targetFloor : -1, userPrompt: prompt, isAuto: false });
              if (disposed || myEpoch !== renderEpoch) return;
              if (r?.ok) notify('已补出诊断补丁');
            });
          });
        }

        activeRenderCfgCard = renderCfgCard;
        renderCfgCard();
        renderChatStream();
      }

  function isCfgOpen() { return autoCfgOpen; }
  function toggleCfg() {
    autoCfgOpen = !autoCfgOpen;
    if (typeof activeRenderCfgCard === 'function') activeRenderCfgCard();
    if (typeof activeSyncAutoBtn === 'function') activeSyncAutoBtn(autoCfgOpen);
    return autoCfgOpen;
  }
  function setAutoBtnSync(fn) { activeSyncAutoBtn = typeof fn === 'function' ? fn : null; }

  return { render, resetWbCache, isCfgOpen, toggleCfg, setAutoBtnSync, dispose };
})();
