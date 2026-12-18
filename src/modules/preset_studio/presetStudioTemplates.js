// ===== src/modules/preset_studio/presetStudioTemplates.js =====
// 统筹页 HTML 渲染模板（重构批次2自 presetStudioUi.js 拆出；显式接收状态，不直接读写 UI 闭包变量）
const MKW_PresetStudioTemplates = (function () {
  const { fmtTok, fmtWanTok, fmtBytes, estTok } = MKW_PresetStudioHelpers;

  function renderViewerModalHtml(state) {
    const { viewerState, pendingGuardSend, computeGlobalTokenBudget, getCurPresetName, stagedOps, curDraftEntries, curSelectedIds } = state || {};
    if (!viewerState) return '';
    const overlayStyle = 'position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;padding:4px;background:rgba(15,23,42,0.48);border-radius:10px;box-sizing:border-box;';
    const cardStyle = 'width:100%;height:100%;max-height:100%;display:flex;flex-direction:column;background:var(--tr-card,#fff);border:1px solid var(--tr-bd);border-radius:10px;overflow:hidden;box-sizing:border-box;';
    const headStyle = 'display:flex;justify-content:space-between;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--tr-bd);flex-shrink:0;background:var(--tr-card,#fff);';
    const bodyStyle = 'flex:1 1 0%;min-height:0;display:flex;flex-direction:column;gap:6px;padding:8px 10px;overflow:hidden;box-sizing:border-box;';

    if (viewerState.mode === 'file_diff' && viewerState.file) {
      const gf = viewerState.file;
      const expandAll = Boolean(viewerState.expandAllDiff);
      const diff = (!expandAll && gf.diffSummary && (!gf.diffSummary.lineDiff || !gf.diffSummary.lineDiff.truncated))
        ? gf.diffSummary
        : (typeof MKW_PresetAi !== 'undefined' && MKW_PresetAi.buildFileDiffSummary
            ? MKW_PresetAi.buildFileDiffSummary(gf.beforeContent || '', gf.afterContent || '', Boolean(gf.isJson), expandAll ? 2000 : 300)
            : (gf.diffSummary || { kind: 'text', changed: gf.beforeContent !== gf.afterContent }));
      const renderLineDiffBox = (ld, { fullHeight = false } = {}) => {
        if (!ld || !Array.isArray(ld.lines) || ld.lines.length === 0) return '';
        const boxHeightStyle = fullHeight
          ? 'flex:1 1 0%;min-height:0;overflow-y:auto;'
          : 'overflow-x:auto;';
        return `
          <div class="mkw-ps-line-diff-box" style="margin-top:4px;padding:6px 8px;border-radius:6px;background:var(--tr-bg);border:1px solid var(--tr-bd);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;${boxHeightStyle}">
            ${ld.lines.map((ln) => {
              const isAdd = ln.type === 'add';
              const bg = isAdd ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)';
              const fg = isAdd ? '#047857' : '#b91c1c';
              return `<div style="background:${bg};color:${fg};padding:1px 4px;border-radius:3px;margin-bottom:2px;">${isAdd ? '+ ' : '- '}${esc(ln.text)}</div>`;
            }).join('')}
            ${ld.truncated ? `<div class="tr-muted" style="font-size:10.5px;margin-top:5px;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;"><span>…共删 ${ld.removed} 行 / 增 ${ld.added} 行，当前展示前 ${ld.lines.length} 行</span>${!expandAll ? '<button type="button" class="tr-btn xs sec mkw-ps-v-diff-expand" style="height:24px;padding:0 8px;font-size:10.5px;">展开全部差异</button>' : ''}</div>` : ''}
          </div>
        `;
      };
      let diffBodyHtml = '';
      if (!diff.changed) {
        diffBodyHtml = `<div style="padding:10px;border-radius:8px;border:1px solid rgba(220,38,38,0.35);background:rgba(220,38,38,0.08);color:#b91c1c;font-size:12px;line-height:1.55;">⚠️ <strong>文件内容未发生任何实际变化</strong>（修改前后逐字一致，命中数：${gf.appliedCount || 0}）。<br>通常是因为模型写的查找片段与原文转义符不完全匹配；建议点「重试」或直接让模型按预设条目名修改。</div>`;
      } else if (diff.kind === 'preset') {
        const parts = [];
        if (diff.presetNameChanged) {
          parts.push(`<div style="padding:6px 8px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11.5px;">🏷️ <strong>预设名称变更：</strong>${esc(diff.presetNameChanged.before || '(无)')} → <strong>${esc(diff.presetNameChanged.after)}</strong></div>`);
        }
        if (diff.added?.length) {
          parts.push(`
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="font-weight:700;font-size:12px;color:#047857;">🟢 新增条目（${diff.added.length} 条）</div>
              ${diff.added.map((e) => `
                <div style="padding:6px 8px;border-radius:7px;border:1px solid rgba(16,185,129,0.35);background:rgba(16,185,129,0.06);font-size:11.5px;">
                  <div><strong>${esc(e.name)}</strong> <span class="tr-muted" style="font-size:10.5px;">[${esc(e.role)} · ${e.enabled ? '启用' : '关闭'} · ${e.content.length}字]</span></div>
                  <div class="tr-muted" style="font-size:11px;margin-top:3px;white-space:pre-wrap;word-break:break-word;max-height:110px;overflow-y:auto;">${esc(e.content.slice(0, 400))}${e.content.length > 400 ? '…' : ''}</div>
                </div>
              `).join('')}
            </div>
          `);
        }
        if (diff.deleted?.length) {
          parts.push(`
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="font-weight:700;font-size:12px;color:#b91c1c;">🔴 删除条目（${diff.deleted.length} 条）</div>
              ${diff.deleted.map((e) => `
                <div style="padding:5px 8px;border-radius:7px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.06);font-size:11.5px;">
                  <span style="text-decoration:line-through;color:#b91c1c;">${esc(e.name)}</span> <span class="tr-muted" style="font-size:10.5px;">[${esc(e.role)}]</span>
                </div>
              `).join('')}
            </div>
          `);
        }
        if (diff.modified?.length) {
          parts.push(`
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div style="font-weight:700;font-size:12px;color:#b45309;">🟡 修改条目（${diff.modified.length} 条）</div>
              ${diff.modified.map((e) => {
                const tags = [];
                if (e.beforeName !== e.name) tags.push(`改名: ${e.beforeName} → ${e.name}`);
                if (e.beforeEnabled !== e.afterEnabled) tags.push(`开关: ${e.beforeEnabled ? '开' : '关'} → ${e.afterEnabled ? '开' : '关'}`);
                if (e.beforeRole !== e.afterRole) tags.push(`角色: ${e.beforeRole} → ${e.afterRole}`);
                if (e.contentChanged) tags.push(`正文: ${e.beforeLen} → ${e.afterLen}字`);
                return `
                  <div style="padding:6px 8px;border-radius:7px;border:1px solid rgba(217,119,6,0.35);background:rgba(245,158,11,0.06);font-size:11.5px;">
                    <div><strong>${esc(e.name)}</strong> <span class="tr-muted" style="font-size:10.5px;">（${esc(tags.join(' · ') || '已更新')}）</span></div>
                    ${renderLineDiffBox(e.lineDiff)}
                  </div>
                `;
              }).join('')}
            </div>
          `);
        }
        if (diff.regexAdded?.length || diff.regexDeleted?.length) {
          parts.push(`
            <div style="padding:6px 8px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11.5px;">
              <strong>🧩 正则变更：</strong>
              ${diff.regexAdded?.length ? `<span style="color:#047857;">+${diff.regexAdded.length} 条（${esc(diff.regexAdded.join('、'))}）</span> ` : ''}
              ${diff.regexDeleted?.length ? `<span style="color:#b91c1c;">-${diff.regexDeleted.length} 条（${esc(diff.regexDeleted.join('、'))}）</span>` : ''}
            </div>
          `);
        }
        if (parts.length === 0) {
          parts.push('<div class="tr-muted" style="font-size:11.5px;">提示词条目正文与名称无变化（仅调整了顺序、缩进或顶层配置字段）。</div>');
        }
        diffBodyHtml = parts.join('');
      } else {
        diffBodyHtml = `
          <div class="tr-muted" style="font-size:11.5px;flex-shrink:0;">字符数变化：${diff.beforeLen || 0} → ${diff.afterLen || 0} 字</div>
          ${renderLineDiffBox(diff.lineDiff, { fullHeight: true })}
        `;
      }
      const isSingleTextDiff = Boolean(diff.changed && diff.kind !== 'preset');
      const missesHtml = gf.misses?.length
        ? `<div style="padding:6px 8px;border-radius:7px;border:1px solid rgba(217,119,6,0.35);background:rgba(245,158,11,0.08);color:#92400e;font-size:11px;line-height:1.45;flex-shrink:0;"><strong>⚠️ 以下 ${gf.misses.length} 项未命中：</strong><br>${gf.misses.map((m) => `• ${esc(m)}`).join('<br>')}</div>`
        : '';
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}">
          <div style="${cardStyle}">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">🔍 改动对比：${esc(gf.outputName)}</div>
              <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close" style="flex-shrink:0;">关闭</button>
            </div>
            <div style="${bodyStyle};overflow-y:${isSingleTextDiff ? 'hidden' : 'auto'};">
              ${missesHtml}
              ${diffBodyHtml}
            </div>
          </div>
        </div>
      `;
    }

    if (viewerState.mode === 'budget_breakdown') {
      const b = computeGlobalTokenBudget();
      const lvColor = b.level === 'high' ? '#dc2626' : (b.level === 'warn' ? '#d97706' : 'var(--tr-tx)');
      const lvLabel = b.level === 'high' ? '高负载（>80万）' : (b.level === 'warn' ? '偏高（35万~80万）' : '正常（<35万）');
      const rows = [
        { label: `基础底座（系统提示词 + 人设 + 记忆${b.toolsEnabled ? ' + 工具定义' : ''}）`, val: fmtWanTok(b.base) },
        { label: '预设上下文（目标预设 + 参考预设）', val: fmtWanTok(b.presets) },
        { label: '世界书 / 正则脚本 / 聊天正文', val: fmtWanTok(b.worldbook) },
        { label: '当前人设可见对话历史', val: fmtWanTok(b.history) },
        {
          label: `文件篮（已启用 ${b.enabledBasketCount} 份 · ${fmtBytes(b.directBasketBytes)}${b.isIndexLikely ? (b.catalogCount === b.enabledBasketCount ? ' · 按需目录' : ` · ${b.catalogCount}份按需目录`) : (b.isProfileMode && b.toolsSwitchOn && b.enabledBasketCount > 0 ? ' · Profile模式全文直灌' : '')}）`,
          val: b.isIndexLikely ? `${fmtWanTok(b.basket)}（原文 ${fmtWanTok(b.directBasketTokens)}）` : fmtWanTok(b.basket),
        },
        { label: `图片上下文（待发 + 历史自动保留，当前 ${b.imgCount}/4 张）`, val: fmtWanTok(b.images) },
        ...(b.memoryTokens > 0 ? [{ label: '跨卡记忆注入（超过10万仅提醒，仍可发送）', val: fmtWanTok(b.memoryTokens) }] : []),
      ];
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}justify-content:center;align-items:center;">
          <div class="ws-view-sheet" style="width:100%;max-width:380px;background:var(--tr-card,#fff);border:1px solid var(--tr-bd);border-radius:18px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,0.18);">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13.5px;">📊 本轮实时 Token 预算明细</div>
              <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close">关闭</button>
            </div>
            <div style="padding:12px;display:flex;flex-direction:column;gap:8px;font-size:12px;line-height:1.5;">
              <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 8px;border-radius:8px;background:var(--tr-bg);border:1px solid var(--tr-bd);">
                <span style="font-weight:700;">预计总计</span>
                <span style="font-weight:700;color:${lvColor};">${fmtWanTok(b.total)} · ${lvLabel}</span>
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;">
                ${rows.map((r) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 6px;border-bottom:1px dashed var(--tr-bd-soft,var(--tr-bd));font-size:11.5px;">
                    <span style="color:var(--tr-tx);">${esc(r.label)}</span>
                    <span style="font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap;flex-shrink:0;">${esc(r.val)}</span>
                  </div>
                `).join('')}
              </div>
              <div class="tr-muted" style="font-size:11px;line-height:1.45;">
                本统计仅为发送前参考估算，<strong>绝不硬性拦截发送</strong>；切换值班人设时会自动按当前人设可见历史重新计算。
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (viewerState.mode === 'presend_guard' && pendingGuardSend) {
      const g = pendingGuardSend;
      const sizeStr = fmtBytes(g.directBytes);
      const tokStr = fmtWanTok(g.directTokens);
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}justify-content:center;align-items:center;">
          <div class="ws-view-sheet" style="width:100%;max-width:380px;background:var(--tr-card,#fff);border:1px solid var(--tr-bd);border-radius:18px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,0.18);">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13.5px;">⚠️ 发送前大体积防误触确认</div>
              <button type="button" class="tr-btn xs sec" id="mkw_ps_guard_cancel">取消</button>
            </div>
            <div style="padding:12px;display:flex;flex-direction:column;gap:10px;font-size:12px;line-height:1.55;">
              <div style="padding:7px 9px;border-radius:8px;background:rgba(245,158,11,0.1);border:1px solid rgba(217,119,6,0.35);color:#92400e;">
                当前直灌上下文约 <strong>${esc(tokStr)} tokens</strong>${g.fileCount > 0 ? `（含文件篮 ${g.fileCount} 份，约 <strong>${esc(sizeStr)}</strong>）` : ''}。
              </div>
              ${g.isProfileMode ? `
                <div style="font-size:11.5px;color:#b91c1c;">
                  当前为<strong>酒馆连接预设（Profile）模式</strong>，暂不支持工具按需目录精读；直接全文发送大文件极易触发 <strong>HTTP 413/400</strong> 报错。建议切换到「自定义 API」并开启统筹工具，或先取消勾选/精简超大文件。
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">
                  <button type="button" class="tr-btn xs warn" id="mkw_ps_guard_direct" style="width:100%;justify-content:center;">仍强行发送</button>
                  <button type="button" class="tr-btn xs sec" id="mkw_ps_guard_cancel_btn" style="width:100%;justify-content:center;">返回调整勾选</button>
                </div>
              ` : (g.isToolsOn ? `
                <div class="tr-muted" style="font-size:11.5px;">
                  已检测到你开启了统筹只读工具。建议优先使用<strong>按需目录发送</strong>，首轮仅发文件清单，由工具按需精读相关片段，省流量且避免触发上游 413/400 限制。
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">
                  <button type="button" class="tr-btn xs" id="mkw_ps_guard_index" style="width:100%;justify-content:center;">⚡ 【推荐】按需目录发送（首轮仅发清单，工具按需精读）</button>
                  <button type="button" class="tr-btn xs warn" id="mkw_ps_guard_direct" style="width:100%;justify-content:center;">仍全文直灌</button>
                  <button type="button" class="tr-btn xs sec" id="mkw_ps_guard_cancel_btn" style="width:100%;justify-content:center;">取消</button>
                </div>
              ` : `
                <div style="font-size:11.5px;color:#b91c1c;">
                  当前未开启统筹工具，直接强行全文直灌可能导致：<strong>手机端卡顿</strong>、触发反代/网关 <strong>HTTP 413 请求体过大</strong>，或超出上游模型上下文窗口报错（HTTP 400）。
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">
                  <button type="button" class="tr-btn xs" id="mkw_ps_guard_enable_tools" style="width:100%;justify-content:center;">🔧 开启工具并按需发送（推荐）</button>
                  <button type="button" class="tr-btn xs warn" id="mkw_ps_guard_direct" style="width:100%;justify-content:center;">仍强行发送</button>
                  <button type="button" class="tr-btn xs sec" id="mkw_ps_guard_cancel_btn" style="width:100%;justify-content:center;">返回调整勾选</button>
                </div>
              `)}
            </div>
          </div>
        </div>
      `;
    }

    if (viewerState.mode === 'confirm_apply') {
      const curName = getCurPresetName();
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}justify-content:center;align-items:center;">
          <div class="ws-view-sheet" style="width:100%;max-width:360px;background:var(--tr-card,#fff);border:1px solid var(--tr-bd);border-radius:18px;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,0.18);">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13.5px;">⚠️ 应用前备份确认</div>
              <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close">取消</button>
            </div>
            <div style="padding:12px;display:flex;flex-direction:column;gap:10px;font-size:12px;line-height:1.55;">
              <div>即将把草稿中的 <strong>${stagedOps.length} 处改动</strong> 一次性写入当前预设《<strong>${esc(curName)}</strong>》。</div>
              <div class="tr-muted" style="font-size:11.5px;">建议先点下方「先导出备份」保存完整原预设（含预设正则与脚本），确认已备份后再应用。</div>
              <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">
                <button type="button" class="tr-btn xs warn" id="mkw_ps_cfm_export" style="width:100%;justify-content:center;">📦 先导出备份（含正则与脚本）</button>
                <button type="button" class="tr-btn xs" id="mkw_ps_cfm_apply" style="width:100%;justify-content:center;">✅ 已导出，直接生效修改内容</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close2" style="width:100%;justify-content:center;">取消</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (viewerState.mode === 'current_list') {
      const curName = getCurPresetName();
      const q = String(viewerState.search || '').trim().toLowerCase();
      const indexed = curDraftEntries.map((e, idx) => ({ ...e, _num: idx + 1 }));
      const filtered = indexed.filter((e) => !q || String(e.name || '').toLowerCase().includes(q) || String(e.content || '').toLowerCase().includes(q));
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}">
          <div style="${cardStyle}">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">📑 主预设（已勾 ${curSelectedIds.size}/${curDraftEntries.length}）· ${esc(curName)}</div>
              <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close" style="flex-shrink:0;">关闭</button>
            </div>
            <div style="${bodyStyle}">
              <div style="display:flex;gap:5px;align-items:center;flex-shrink:0;">
                <input id="mkw_ps_v_search" class="tr-input" type="text" value="${esc(viewerState.search || '')}" placeholder="🔍 搜索主预设条目名或正文..." style="flex:1;min-width:0;padding:5px 8px;font-size:12px;" />
                <button type="button" class="tr-btn xs sec" id="mkw_ps_cur_sel_on" style="flex-shrink:0;">仅勾启用</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_cur_sel_all" style="flex-shrink:0;">全选</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_cur_sel_none" style="flex-shrink:0;">清空</button>
              </div>
              <div id="mkw_ps_v_list" style="flex:1 1 0%;min-height:0;overflow-y:auto;display:block;">
                ${filtered.length === 0
                  ? '<div class="tr-muted" style="font-size:11.5px;padding:8px;">无匹配条目</div>'
                  : filtered.map((e) => {
                      const checked = curSelectedIds.has(String(e.id));
                      return `
                        <div style="display:flex;align-items:center;gap:6px;padding:5px 7px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);margin-bottom:4px;">
                          <input type="checkbox" class="mkw-ps-cur-chk" data-eid="${esc(e.id)}" ${checked ? 'checked' : ''} style="margin:0;flex-shrink:0;" />
                          <span class="tr-muted" style="font-size:11px;min-width:22px;flex-shrink:0;">${e._num}.</span>
                          <div style="min-width:0;flex:1;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                            <strong style="font-weight:600;">${esc(e.name)}</strong>
                            ${!e.enabled ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(120,120,140,0.16);color:var(--tr-muted);margin-left:3px;">已关闭</span>' : ''}
                            ${e._dirty ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(245,158,11,0.18);color:#b45309;margin-left:3px;">草稿已改</span>' : ''}
                          </div>
                          <button type="button" class="tr-btn xs sec mkw-ps-cur-edit" data-eid="${esc(e.id)}" style="padding:2px 7px;font-size:11px;flex-shrink:0;">编辑</button>
                        </div>
                      `;
                    }).join('')}
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (viewerState.mode === 'current_edit') {
      const ent = curDraftEntries.find((x) => String(x.id) === String(viewerState.entryId));
      if (!ent) return '';
      const isAnchor = typeof MKW_PresetAi !== 'undefined' && (MKW_PresetAi.isSystemAnchor(ent.id) || ent.marker);
      return `
        <div id="mkw_ps_viewer" style="${overlayStyle}">
          <div style="${cardStyle}">
            <div style="${headStyle}">
              <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">✏️ 编辑草稿条目</div>
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button type="button" class="tr-btn xs sec" id="mkw_ps_v_back">← 列表</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close">关闭</button>
              </div>
            </div>
            <div style="${bodyStyle}">
              <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
                <input id="mkw_ps_ed_name" class="tr-input" type="text" value="${esc(ent.name || '')}" placeholder="条目名称" style="flex:1;min-width:0;padding:5px 8px;font-size:12px;" />
                <select id="mkw_ps_ed_role" class="tr-select" style="width:auto;padding:5px 6px;font-size:11.5px;">
                  <option value="system" ${ent.role === 'system' ? 'selected' : ''}>system</option>
                  <option value="user" ${ent.role === 'user' ? 'selected' : ''}>user</option>
                  <option value="assistant" ${ent.role === 'assistant' ? 'selected' : ''}>assistant</option>
                </select>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-shrink:0;font-size:11.5px;">
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                  <input type="checkbox" id="mkw_ps_ed_enabled" ${ent.enabled ? 'checked' : ''} />
                  <span>条目启用状态</span>
                </label>
                <span class="tr-muted" style="font-size:10.5px;">${isAnchor ? '🔒 系统核心锚点' : `id: ${esc(ent.id)}`}</span>
              </div>
              <textarea id="mkw_ps_ed_content" class="tr-textarea" style="flex:1 1 0%;min-height:100px;width:100%;resize:none;padding:8px;font-size:11.5px;line-height:1.5;box-sizing:border-box;">${esc(ent.content || '')}</textarea>
              <div style="display:flex;justify-content:flex-end;gap:6px;flex-shrink:0;">
                <button type="button" class="tr-btn xs sec" id="mkw_ps_v_back2">取消</button>
                <button type="button" class="tr-btn xs" id="mkw_ps_ed_save" data-eid="${esc(ent.id)}">💾 暂存到草稿</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    // 纯只读查看（参考预设条目 / 世界书条目 / 正则与脚本源码）
    return `
      <div id="mkw_ps_viewer" style="${overlayStyle}">
        <div style="${cardStyle}">
          <div style="${headStyle}">
            <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;">${esc(viewerState.title || '只读查看')}</div>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              ${viewerState.allowCopy ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_v_copy">📋 复制</button>' : ''}
              ${viewerState.basketFilename ? '<button type="button" class="tr-btn xs" id="mkw_ps_v_to_basket">📥 入文件篮</button>' : ''}
              <button type="button" class="tr-btn xs sec" id="mkw_ps_v_close">关闭</button>
            </div>
          </div>
          <div style="${bodyStyle}">
            ${viewerState.meta ? `<div class="tr-muted" style="font-size:11px;flex-shrink:0;">${esc(viewerState.meta)}</div>` : ''}
            <pre style="flex:1 1 0%;min-height:0;margin:0;padding:8px 10px;border-radius:8px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overflow-y:auto;font-family:inherit;box-sizing:border-box;">${esc(viewerState.content || '（该条目正文为空）')}</pre>
          </div>
        </div>
      </div>
    `;
  }

  function renderExtDrawerHtml(state) {
    const { externalPresets, activeExtId, extPresetPageLimits, targetPresetName } = state || {};
    const targetName = String(targetPresetName || '').trim();
    const installed = typeof MKW_PresetManager !== 'undefined'
      ? MKW_PresetManager.listPresets().filter((p) => {
          const pName = String(p?.name || '').trim();
          if (targetName) return pName !== targetName;
          return !p?.isActive;
        })
      : [];
    const curEp = externalPresets.find((x) => x.id === activeExtId) || externalPresets[0] || null;
    const q = String(curEp?.search || '').trim().toLowerCase();
    const indexedEntries = curEp ? (curEp.entries || []).map((e, idx) => ({ ...e, _num: idx + 1 })) : [];
    const filteredEntries = indexedEntries.filter((e) => !q || String(e.name || '').toLowerCase().includes(q) || String(e.content || '').toLowerCase().includes(q));

    return `
      <div class="tr-card" style="padding:9px;gap:7px;flex-shrink:0;max-height:54vh;overflow:hidden;display:flex;flex-direction:column;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-shrink:0;">
          <span style="font-weight:700;font-size:12px;">📥 参考预设（纯静默只读·按条目勾选）</span>
          <button type="button" class="tr-btn xs sec" id="mkw_ps_close_drawer" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">收起</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;flex-shrink:0;">
          <label class="tr-btn xs" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;margin:0;flex-shrink:0;white-space:nowrap;">
            📂 导入预设 JSON
            <input type="file" id="mkw_ps_ext_file" accept=".json,application/json" style="display:none;" />
          </label>
          ${installed.length > 0 ? `
            <select id="mkw_ps_ext_installed" class="tr-select" style="flex:1;min-width:120px;height:26px;min-height:26px;font-size:11px;padding:0 6px;box-sizing:border-box;">
              <option value="">+ 静默载入酒馆已有预设...</option>
              ${installed.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
            </select>
          ` : '<span class="tr-muted" style="font-size:11px;">也可直接导入本地预设 JSON 文件</span>'}
        </div>
        ${externalPresets.length === 0
          ? '<div class="tr-muted" style="font-size:11.5px;padding:4px 0;">暂未载入参考预设。载入后可自由勾选需要参考的具体条目发送给 AI。</div>'
          : `
            <div style="display:flex;gap:5px;flex-wrap:wrap;flex-shrink:0;">
              ${externalPresets.map((ep) => {
                const selCnt = (ep.selectedIds && typeof ep.selectedIds.size === 'number') ? ep.selectedIds.size : 0;
                const isAct = curEp && ep.id === curEp.id;
                return `
                  <span style="display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-size:11px;border:1px solid ${isAct ? 'var(--tr-accent,#285446)' : 'var(--tr-bd)'};background:${isAct ? 'var(--tr-accent-soft)' : 'var(--tr-bg)'};">
                    <button type="button" class="mkw-ps-ext-tab" data-eid="${esc(ep.id)}" style="border:none;background:transparent;color:inherit;font-size:11px;font-weight:${isAct ? '700' : '500'};cursor:pointer;padding:0;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ep.name)} (${selCnt}/${ep.entries.length})</button>
                    <button type="button" class="mkw-ps-ext-del" data-eid="${esc(ep.id)}" style="border:none;background:transparent;color:var(--tr-muted);cursor:pointer;font-size:12px;padding:0 1px;line-height:1;">×</button>
                  </span>
                `;
              }).join('')}
            </div>
            ${curEp ? `
              <div style="display:flex;gap:5px;align-items:center;flex-shrink:0;">
                <input id="mkw_ps_ext_search" class="tr-input" type="text" value="${esc(curEp.search || '')}" placeholder="🔍 搜索参考条目..." style="flex:1;min-width:0;height:26px;min-height:26px;padding:0 7px;font-size:11.5px;box-sizing:border-box;" />
                <button type="button" class="tr-btn xs sec" id="mkw_ps_ext_sel_on" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">仅勾启用</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_ext_sel_all" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">全选</button>
                <button type="button" class="tr-btn xs sec" id="mkw_ps_ext_sel_none" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">清空</button>
              </div>
              <div id="mkw_ps_ext_list" style="flex:1;min-height:80px;max-height:185px;overflow-y:auto;display:block;">
                ${(() => {
                  if (filteredEntries.length === 0) return '<div class="tr-muted" style="font-size:11px;padding:6px;">无匹配条目</div>';
                  const extLim = extPresetPageLimits.get(curEp.id) || 150;
                  const shownExt = filteredEntries.slice(0, extLim);
                  const extHtml = shownExt.map((e) => {
                      const checked = curEp.selectedIds && typeof curEp.selectedIds.has === 'function' && curEp.selectedIds.has(String(e.id));
                      return `
                        <div style="display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);margin-bottom:3px;">
                          <input type="checkbox" class="mkw-ps-ext-chk" data-pid="${esc(curEp.id)}" data-entry-id="${esc(e.id)}" ${checked ? 'checked' : ''} style="margin:0;flex-shrink:0;" />
                          <span class="tr-muted" style="font-size:11px;min-width:22px;flex-shrink:0;">${e._num}.</span>
                          <div style="flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                            ${esc(e.name)}
                            ${!e.enabled ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(120,120,140,0.16);color:var(--tr-muted);margin-left:3px;">已关闭</span>' : ''}
                          </div>
                          <button type="button" class="tr-btn xs sec mkw-ps-ext-peek" data-pid="${esc(curEp.id)}" data-entry-id="${esc(e.id)}" style="padding:2px 6px;font-size:10.5px;flex-shrink:0;">查看</button>
                        </div>
                      `;
                    }).join('');
                  const moreExtBtn = filteredEntries.length > extLim
                    ? `<button type="button" class="tr-btn xs sec mkw-ps-ext-more" data-pid="${esc(curEp.id)}" style="width:100%;margin-top:4px;">展开更多（已显示 ${shownExt.length}/${filteredEntries.length} 条）</button>`
                    : '';
                  return extHtml + moreExtBtn;
                })()}
              </div>
            ` : ''}
          `}
      </div>
    `;
  }

  const _psTplWbSearchTextCache = new WeakMap();
  function getPsTplWbSearchText(e) {
    const cached = _psTplWbSearchTextCache.get(e);
    if (cached !== undefined) return cached;
    const parts = [e.name || e.comment || ''];
    if (Array.isArray(e.keys)) parts.push(...e.keys);
    if (Array.isArray(e.keysecondary)) parts.push(...e.keysecondary);
    parts.push(e.content || '');
    const text = parts.map((v) => String(v ?? '')).join('\n').toLowerCase();
    _psTplWbSearchTextCache.set(e, text);
    return text;
  }
  function matchPresetWbEntry(e, q) {
    if (!q || !e) return true;
    return getPsTplWbSearchText(e).includes(String(q).toLowerCase());
  }

  function renderWbDrawerHtml(state) {
    const { wbSearch, wbBooks, wbEntriesCache, wbSelectedMap, wbLoading, wbExpandedBooks, wbLoadingBooks, wbBookPageLimits } = state || {};
    const q = wbSearch.trim().toLowerCase();
    const matchedBooks = wbBooks.filter((b) => {
      if (!q) return true;
      if (b.name.toLowerCase().includes(q)) return true;
      const cached = wbEntriesCache.get(b.name);
      return Array.isArray(cached) && cached.some((e) => matchPresetWbEntry(e, q));
    });

    return `
      <div class="tr-card" style="padding:9px;gap:7px;flex-shrink:0;max-height:54vh;overflow:hidden;display:flex;flex-direction:column;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-shrink:0;">
          <span style="font-weight:700;font-size:12px;">📚 世界书勾选（可参考/生成补丁·确认后写入）</span>
          <button type="button" class="tr-btn xs sec" id="mkw_ps_close_drawer" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">收起</button>
        </div>
        <div style="display:flex;gap:5px;align-items:center;flex-shrink:0;">
          <div style="position:relative;flex:1;min-width:0;display:flex;align-items:center;">
            <input id="mkw_ps_wb_search" class="tr-input" type="text" value="${esc(wbSearch)}" placeholder="🔍 搜索书名/条目名/关键词/正文（未展开书需≥2字）" style="width:100%;height:26px;min-height:26px;padding:0 24px 0 7px;font-size:11.5px;box-sizing:border-box;" />
            <button type="button" id="mkw_ps_wb_search_clear" title="清空搜索" aria-label="清空搜索" style="position:absolute;right:2px;top:50%;transform:translateY(-50%);width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--tr-muted,#8b95a5);font-size:15px;line-height:1;cursor:pointer;padding:0;">×</button>
          </div>
          <button type="button" class="tr-btn xs sec" id="mkw_ps_wb_refresh" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">刷新</button>
          <button type="button" class="tr-btn xs sec" id="mkw_ps_wb_clear" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">清空(${wbSelectedMap.size})</button>
        </div>
        <div id="mkw_ps_wb_list" style="flex:1;min-height:90px;max-height:210px;overflow-y:auto;display:block;">
          ${wbLoading
            ? '<div class="tr-muted" style="font-size:11px;padding:6px;">扫描世界书中...</div>'
            : (matchedBooks.length === 0
              ? '<div class="tr-muted" style="font-size:11px;padding:8px;text-align:center;">（无匹配的世界书或已展开条目）</div>'
              : matchedBooks.map((b) => {
                  const isExp = wbExpandedBooks.has(b.name);
                  const isLoadBook = wbLoadingBooks.has(b.name);
                  const cached = wbEntriesCache.get(b.name) || null;
                  let selInBook = 0;
                  wbSelectedMap.forEach((v) => { if (v.book === b.name) selInBook++; });
                  const totalInBook = Array.isArray(cached) ? cached.length : 0;
                  const bookChecked = selInBook > 0;
                  const visibleEntries = Array.isArray(cached)
                    ? cached.filter((e) => matchPresetWbEntry(e, q))
                    : [];
                  const hitCountInBook = q && Array.isArray(cached) ? visibleEntries.length : 0;
                  const wbLim = wbBookPageLimits.get(b.name) || 150;
                  return `
                    <div style="border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);overflow:hidden;margin-bottom:4px;">
                      <div style="display:flex;align-items:center;gap:5px;padding:4px 7px;background:var(--tr-card);">
                        <label class="mkw-ps-wb-book-name" style="flex:1;min-width:0;display:flex;align-items:center;gap:5px;cursor:pointer;">
                          <input type="checkbox" class="mkw-ps-wb-book-chk" data-book="${esc(b.name)}" ${bookChecked ? 'checked' : ''} title="${bookChecked ? '已选中本书条目（点击取消整本勾选）' : '点击全选整本'}" style="margin:0;flex-shrink:0;" />
                          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:700;">${b.isBound ? '<span style="color:var(--tr-accent,#285446);">[当前卡]</span> ' : ''}${esc(b.name)}</span>
                          <span class="tr-muted" style="font-size:10.5px;font-weight:500;flex-shrink:0;">${selInBook > 0 ? `已选 ${selInBook}` : (cached ? `${cached.length}条` : '展开')}${hitCountInBook > 0 ? ` · 命中 ${hitCountInBook}` : ''}</span>
                        </label>
                        <button type="button" class="tr-btn xs sec mkw-ps-wb-book-toggle" data-book="${esc(b.name)}" title="${isExp ? '收起条目' : '展开条目'}" style="flex-shrink:0;min-width:28px;height:24px;min-height:24px;padding:0 6px;font-size:10.5px;box-sizing:border-box;">${isExp ? '▾' : '▸'}</button>
                      </div>
                      ${isExp ? `
                        <div style="padding:4px 6px 6px 14px;display:flex;flex-direction:column;gap:3px;border-top:1px solid var(--tr-bd);">
                          ${isLoadBook
                            ? '<div class="tr-muted" style="font-size:11px;padding:4px;">读取条目中...</div>'
                            : (visibleEntries.length === 0
                              ? '<div class="tr-muted" style="font-size:11px;padding:4px;">无匹配条目</div>'
                              : visibleEntries.slice(0, wbLim).map((e) => {
                                  const key = `${b.name}::${e.uid}`;
                                  const checked = wbSelectedMap.has(key);
                                  return `
                                    <div style="display:flex;align-items:center;gap:5px;padding:3px 5px;border-radius:6px;border:1px solid var(--tr-bd);background:var(--tr-card);">
                                      <label style="flex:1;min-width:0;display:flex;align-items:center;gap:5px;cursor:pointer;">
                                        <input type="checkbox" class="mkw-ps-wb-chk" data-book="${esc(b.name)}" data-uid="${esc(e.uid)}" ${checked ? 'checked' : ''} style="margin:0;flex-shrink:0;" />
                                        <span class="tr-muted" style="font-size:10.5px;min-width:20px;flex-shrink:0;">${e.index || ''}.</span>
                                        <span style="flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                                          ${esc(e.name)}
                                          ${!e.enabled ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(120,120,140,0.16);color:var(--tr-muted);margin-left:3px;">已关闭</span>' : ''}
                                        </span>
                                      </label>
                                      <button type="button" class="tr-btn xs sec mkw-ps-wb-peek" data-book="${esc(b.name)}" data-uid="${esc(e.uid)}" style="padding:2px 6px;font-size:10.5px;flex-shrink:0;">查看</button>
                                    </div>
                                  `;
                                }).join('') + (visibleEntries.length > wbLim
                                  ? `<button type="button" class="tr-btn xs sec mkw-ps-wb-more" data-book="${esc(b.name)}" style="width:100%;margin-top:3px;">展开更多（已显示 ${wbLim}/${visibleEntries.length} 条）</button>`
                                  : ''))}
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join(''))}
        </div>
      </div>
    `;
  }

  function buildOpDiffHtml(op, curById) {
    const existing = op.id ? curById.get(String(op.id)) : null;
    if (op.action === 'add') {
      const pos = op.position === 'top' ? '顶部' : (op.position === 'bottom' ? '底部' : `${op.position || '底部'}${op.anchorId ? `(${op.anchorId})` : ''}`);
      return `
        <div style="font-size:10.5px;color:var(--tr-muted);margin-bottom:3px;">新增位置：${esc(pos)} · role=${esc(op.role || 'system')}</div>
        <pre style="margin:0;padding:6px;border-radius:6px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:160px;overflow-y:auto;">${esc(String(op.content || '').slice(0, 1800))}</pre>
      `;
    }
    if (op.action === 'patch') {
      const hunks = Array.isArray(op.patches) && op.patches.length > 0
        ? op.patches
        : ((op.find || op.replace || op.append || op.prepend)
            ? [{ find: op.find || '', replace: op.replace ?? '', append: op.append, prepend: op.prepend }]
            : []);
      if (hunks.length === 0) {
        return `<div class="tr-muted" style="font-size:11px;">（未包含可预览的局部替换片段）</div>`;
      }
      return hunks.map((p, idx) => {
        const tag = hunks.length > 1 ? `（片段 #${idx + 1}）` : '';
        const blocks = [];
        if (typeof p.find === 'string' && p.find.length > 0) {
          blocks.push(`<div style="font-size:10.5px;color:#b91c1c;margin-bottom:2px;">- 替换前片段${tag}：</div><pre style="margin:0 0 5px;padding:5px;border-radius:6px;background:rgba(239,68,68,0.07);border:1px solid rgba(239,68,68,0.22);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow-y:auto;">${esc(String(p.find).slice(0, 2400))}</pre>`);
          blocks.push(`<div style="font-size:10.5px;color:#047857;margin-bottom:2px;">+ 替换后片段${tag}：</div><pre style="margin:0 0 6px;padding:5px;border-radius:6px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow-y:auto;">${esc(String(p.replace ?? '').slice(0, 2400) || '（删除该片段）')}</pre>`);
        }
        if (typeof p.prepend === 'string' && p.prepend.length > 0) {
          blocks.push(`<div style="font-size:10.5px;color:#047857;margin-bottom:2px;">+ 开头插入片段${tag}：</div><pre style="margin:0 0 6px;padding:5px;border-radius:6px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow-y:auto;">${esc(String(p.prepend).slice(0, 2400))}</pre>`);
        }
        if (typeof p.append === 'string' && p.append.length > 0) {
          blocks.push(`<div style="font-size:10.5px;color:#047857;margin-bottom:2px;">+ 末尾追加片段${tag}：</div><pre style="margin:0 0 6px;padding:5px;border-radius:6px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow-y:auto;">${esc(String(p.append).slice(0, 2400))}</pre>`);
        }
        return blocks.join('');
      }).join('');
    }
    if (op.action === 'update') {
      return `
        ${existing ? `<div style="font-size:10.5px;color:#b91c1c;margin-bottom:2px;">- 原文：</div><pre style="margin:0 0 5px;padding:5px;border-radius:6px;background:rgba(239,68,68,0.07);border:1px solid rgba(239,68,68,0.22);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:100px;overflow-y:auto;">${esc(String(existing.content || '').slice(0, 1000))}</pre>` : ''}
        <div style="font-size:10.5px;color:#047857;margin-bottom:2px;">+ 改写后：</div>
        <pre style="margin:0;padding:5px;border-radius:6px;background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.25);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:120px;overflow-y:auto;">${esc(String(op.content || '').slice(0, 1400))}</pre>
      `;
    }
    if (op.action === 'toggle') {
      const beforeSt = existing ? (existing.enabled ? '启用' : '关闭') : '未知';
      const afterSt = op.enabled ? '启用' : '关闭';
      return `<div style="font-size:11px;padding:4px 6px;border-radius:6px;background:var(--tr-bg);">开关变更：<strong>${beforeSt}</strong> → <strong>${afterSt}</strong></div>`;
    }
    if (op.action === 'move') {
      return `<div style="font-size:11px;padding:4px 6px;border-radius:6px;background:var(--tr-bg);">顺序调整：移动至 ${esc(op.position || 'top')}${op.anchorId ? ` (${esc(op.anchorId)})` : ''}</div>`;
    }
    if (op.action === 'delete') {
      return `<div style="font-size:11px;color:#b91c1c;padding:4px 6px;border-radius:6px;background:rgba(239,68,68,0.07);">将从草稿移除此非核心条目（点一键应用前不会影响酒馆）</div>`;
    }
    return '';
  }

  function renderBasketDrawerHtml(state) {
    const { basketFiles, sharedLibraryFiles } = state || {};
    const sharedLib = Array.isArray(sharedLibraryFiles) ? sharedLibraryFiles : [];
    const sharedExtra = sharedLib.filter((f) => f && f.name && !basketFiles.some((b) => b && (b.id === f.id || b.name === f.name)));
    const activeList = basketFiles.filter((f) => f.enabled);
    const activeCnt = activeList.length;
    const sendableList = activeList.filter((f) => String(f.content || '').trim().length > 0);
    const sendableCnt = sendableList.length;
    const activeTok = sendableList.reduce((acc, f) => acc + (Number(f.tokens) || estTok(f.content)), 0);
    const sendNote = sendableCnt !== activeCnt ? ` · 实际发送 ${sendableCnt} 份` : '';
    return `
      <div id="mkw_ps_basket_dropzone" style="border:1px solid var(--tr-bd);border-radius:10px;background:var(--tr-card);padding:8px;display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong style="font-size:12px;">📎 文件篮（已启用 ${activeCnt}/${basketFiles.length}${sendNote} · ${fmtTok(activeTok)}）</strong>
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
            <label class="tr-btn xs" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;margin:0;cursor:pointer;flex-shrink:0;white-space:nowrap;">+ 上传文件
              <input type="file" id="mkw_ps_basket_file" multiple accept=".json,.txt,.md,.yaml,.yml,.js,.ts,.css,.html,.htm,.xml,.csv,.py,.jsonl,text/*,application/json" style="display:none;" />
            </label>
            ${basketFiles.length > 0 && activeCnt < basketFiles.length ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_basket_enable_all" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">全选</button>' : ''}
            ${activeCnt > 0 ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_basket_mute_all" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">全部休眠</button>' : ''}
            ${basketFiles.length > 0 ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_basket_clear" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">全部取消引用</button>' : ''}
            <button type="button" class="tr-btn xs sec" id="mkw_ps_close_drawer" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">收起</button>
          </div>
        </div>
        <div class="tr-muted" style="font-size:10.5px;">上传内容进入共享文件库；× 仅取消统筹引用（不影响策划），🗑️ 从共享库永久删除（单文件上限 10MB / 总上限 25MB）。共享库共 ${sharedLib.length} 份。</div>
        <div id="mkw_ps_basket_list" style="flex:1 1 0%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:4px;">
          ${basketFiles.length === 0
            ? '<div class="tr-muted" style="font-size:11.5px;padding:6px 2px;">文件篮为空，点击「+ 上传文件」或左下角 📎 添加任意 JSON / 脚本 / 文本文件。</div>'
            : basketFiles.map((bf) => `
                <div style="display:flex;align-items:center;gap:6px;padding:5px 7px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);${bf.enabled ? '' : 'opacity:0.6;'}">
                  <input type="checkbox" class="mkw-ps-basket-chk" data-bid="${esc(bf.id)}" ${bf.enabled ? 'checked' : ''} style="margin:0;flex-shrink:0;" />
                  <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;${bf.enabled ? 'font-weight:600;' : 'text-decoration:line-through;'}">
                    📎 ${esc(bf.name)}
                  </div>
                  <span class="tr-muted" style="font-size:10.5px;flex-shrink:0;">${bf.enabled ? fmtTok(Number(bf.tokens) || estTok(bf.content)) : '已休眠'}</span>
                  <button type="button" class="tr-btn xs sec mkw-ps-basket-del" data-bid="${esc(bf.id)}" title="仅从统筹文件篮取消引用（共享库保留，不影响策划）" style="padding:1px 6px;font-size:10.5px;flex-shrink:0;">×</button>
                  <button type="button" class="tr-btn xs sec mkw-ps-basket-purge" data-bid="${esc(bf.id)}" data-bname="${esc(bf.name)}" title="从共享文件库永久删除该文件（统筹与策划同步移除）" style="padding:1px 5px;font-size:10.5px;flex-shrink:0;color:var(--tr-err,#dc2626);">🗑️</button>
                </div>
              `).join('')}
        </div>
        ${sharedExtra.length > 0 ? `
        <div style="border-top:1px dashed var(--tr-bd);padding-top:5px;display:flex;flex-direction:column;gap:4px;">
          <div class="tr-muted" style="font-size:10.5px;font-weight:600;">共享库中其他文件（${sharedExtra.length} 份，可引用到统筹文件篮）</div>
          ${sharedExtra.slice(0, 30).map((f) => `
            <div style="display:flex;align-items:center;gap:6px;padding:4px 7px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);">
              <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;">📎 ${esc(f.name)}</span>
              <button type="button" class="tr-btn xs sec mkw-ps-shared-add" data-fid="${esc(f.id)}" style="padding:1px 6px;font-size:10.5px;flex-shrink:0;">引用</button>
              <button type="button" class="tr-btn xs sec mkw-ps-shared-purge" data-fid="${esc(f.id)}" data-fname="${esc(f.name)}" title="从共享文件库永久删除该文件" style="padding:1px 5px;font-size:10.5px;flex-shrink:0;color:var(--tr-err,#dc2626);">🗑️</button>
            </div>`).join('')}
        </div>` : ''}
      </div>
    `;
  }

  function renderHostAssetsDrawerHtml(state) {
    const { hostAssetsSearch, hostAssetsList, hostSelectedIds, drawerFoldState, hostAssetsLoading, getCheckedHostAssets, getPresetToolsCfg } = state || {};
    const q = String(hostAssetsSearch || '').trim().toLowerCase();
    const filtered = hostAssetsList.filter((a) => !q || a.name.toLowerCase().includes(q) || a.groupLabel.toLowerCase().includes(q));
    const checkedTok = getCheckedHostAssets().reduce((acc, a) => acc + (Number(a.tokens) || 0), 0);
    const ptNow = getPresetToolsCfg();
    const groups = [
      { key: 'card_regex', title: '🎭 角色卡局部正则' },
      { key: 'global_regex', title: '🌐 全局正则' },
      { key: 'preset_regex', title: '📑 预设绑定正则' },
      { key: 'preset_script', title: '📜 预设绑定脚本' },
      { key: 'card_script', title: '📜 角色卡脚本' },
      { key: 'global_script', title: '⚙️ 全局脚本' },
      { key: 'git_plugin', title: '🧩 Git/第三方插件' },
    ];
    const groupHtml = groups.map((g) => {
      const list = filtered.filter((a) => a.group === g.key);
      if (list.length === 0) return '';
      const fKey = `host_${g.key}`;
      const checkedInGroup = list.filter((a) => hostSelectedIds.has(a.uid)).length;
      const isOpen = Boolean(q) || drawerFoldState[fKey] !== false;
      return `
        <details class="mkw-ps-fold" data-fold-key="${fKey}" ${isOpen ? 'open' : ''} style="margin-bottom:6px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);padding:4px 6px;">
          <summary style="cursor:pointer;font-size:11.5px;font-weight:700;color:var(--tr-txt);padding:2px 0;user-select:none;">${g.title}（${list.length}${checkedInGroup > 0 ? ` · 已勾 ${checkedInGroup}` : ''}）</summary>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:5px;">
            ${list.map((a) => {
              const checked = hostSelectedIds.has(a.uid);
              return `
                <div style="display:flex;align-items:center;gap:5px;padding:4px 6px;border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-bg);">
                  <input type="checkbox" class="mkw-ps-host-chk" data-hid="${esc(a.uid)}" ${checked ? 'checked' : ''} style="margin:0;flex-shrink:0;" />
                  <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;">
                    <strong style="font-weight:600;">${esc(a.name)}</strong>
                    ${!a.enabled ? '<span style="font-size:10px;padding:0 4px;border-radius:4px;background:rgba(120,120,140,0.16);color:var(--tr-muted);margin-left:3px;">关闭</span>' : ''}
                  </div>
                  <span class="tr-muted" style="font-size:10px;flex-shrink:0;">${a._gitHydrating ? '拉取源码中…' : (a.group === 'git_plugin' && a._gitBaseUrl && !a._gitHydrated ? '待拉源码' : fmtTok(a.tokens))}</span>
                  <button type="button" class="tr-btn xs sec mkw-ps-host-view" data-hid="${esc(a.uid)}" title="查看源码/规则" style="width:26px;height:26px;min-width:26px;min-height:26px;padding:0;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">👁</button>
                  <button type="button" class="tr-btn xs sec mkw-ps-host-copy" data-hid="${esc(a.uid)}" title="复制源码/规则" style="width:26px;height:26px;min-width:26px;min-height:26px;padding:0;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">📋</button>
                  <button type="button" class="tr-btn xs sec mkw-ps-host-basket" data-hid="${esc(a.uid)}" title="送入文件篮供AI改版导出" style="width:26px;height:26px;min-width:26px;min-height:26px;padding:0;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">📥</button>
                </div>
              `;
            }).join('')}
          </div>
        </details>
      `;
    }).filter(Boolean).join('');

    return `
      <div style="border:1px solid var(--tr-bd);border-radius:10px;background:var(--tr-card);padding:8px;display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong style="font-size:12px;">🧩 正则/脚本（只读 · 已勾 ${hostSelectedIds.size}/${hostAssetsList.length}${checkedTok > 0 ? ` · ${fmtTok(checkedTok)}` : ''}）</strong>
          <div style="display:flex;gap:4px;align-items:center;">
            <button type="button" class="tr-btn xs sec" id="mkw_ps_host_refresh" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">${hostAssetsLoading ? '扫描中...' : '🔄 刷新'}</button>
            ${hostSelectedIds.size > 0 ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_host_clear" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">清空勾选</button>' : ''}
            <button type="button" class="tr-btn xs sec" id="mkw_ps_close_drawer" style="height:26px;min-height:26px;padding:0 8px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;white-space:nowrap;">收起</button>
          </div>
        </div>
        <div class="tr-muted" style="font-size:10.5px;${ptNow.enabled ? 'color:#047857;font-weight:600;' : ''}">${ptNow.enabled
          ? '🔧 已开「注入工具」：统筹可按需自动查全库正则与脚本，无需在此手动勾选（仅关闭工具时需手动勾选）；点 📥 可送入文件篮改版导出。'
          : '默认 0 勾选（0 Token）；勾选后才会发给统筹 AI 查看（含 Git/第三方插件只读排雷），点 📥 可送入文件篮；宿主原件只读保护，如需新版美化可由 AI 复制新建独立局部正则。'}</div>
        <input id="mkw_ps_host_search" class="tr-input" type="text" value="${esc(hostAssetsSearch)}" placeholder="🔍 搜索全局/局部正则或脚本名..." style="height:26px;min-height:26px;padding:0 8px;font-size:11.5px;box-sizing:border-box;flex-shrink:0;" />
        <div id="mkw_ps_host_list" style="flex:1 1 0%;min-height:0;overflow-y:auto;">
          ${hostAssetsLoading
            ? '<div class="tr-muted" style="font-size:11.5px;padding:6px 2px;">正在扫描酒馆全局与角色卡正则/脚本...</div>'
            : (groupHtml || '<div class="tr-muted" style="font-size:11.5px;padding:6px 2px;">未检测到匹配的正则或脚本（可点「🔄 刷新」重新扫描）。</div>')}
        </div>
      </div>
    `;
  }

  function renderToolsDrawerHtml(state) {
    const { getPresetToolsCfg, toolConfirmStep, drawerFoldState } = state || {};
    const pt = getPresetToolsCfg();
    const catalog = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.getCatalog() : [];
    const selSet = new Set(pt.selected);
    const recList = catalog.filter((t) => t.recommended);
    const optList = catalog.filter((t) => !t.recommended);
    const renderItem = (t) => `
      <label style="display:flex;align-items:flex-start;gap:6px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-card);cursor:pointer;font-size:11.5px;line-height:1.4;">
        <input type="checkbox" class="mkw-ps-tool-chk" value="${esc(t.id)}" ${selSet.has(t.id) ? 'checked' : ''} style="margin-top:2px;flex-shrink:0;" />
        <span style="flex:1;min-width:0;">
          <strong>${esc(t.label)}</strong> <span class="tr-muted" style="font-size:10px;">(${esc(t.id)})</span>
          <div class="tr-muted" style="font-size:10.5px;">${esc(t.desc)}</div>
        </span>
      </label>
    `;
    return `
      <div id="mkw_ps_tools_drawer" style="padding:8px 9px;border-radius:10px;border:1px solid ${pt.enabled ? 'var(--tr-accent)' : 'var(--tr-bd)'};background:var(--tr-bg);display:flex;flex-direction:column;gap:7px;max-height:300px;overflow-y:auto;flex-shrink:0;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:6px;">
            <strong style="font-size:12px;">🔧 统筹专属「注入工具」</strong>
            <span class="tr-pill ${pt.enabled ? 'ok' : ''}" style="font-size:10px;padding:1px 6px;">${pt.enabled ? '已开启' : '默认关闭'}</span>
          </div>
          <div style="display:flex;align-items:center;gap:5px;">
            <button type="button" class="tr-btn xs ${pt.enabled ? 'warn' : ''}" id="mkw_ps_tools_toggle_btn" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;flex-shrink:0;">
              ${pt.enabled ? '关闭工具' : '开启工具'}
            </button>
            <button type="button" class="tr-btn xs sec" id="mkw_ps_tools_close_btn" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;flex-shrink:0;">收起</button>
          </div>
        </div>
        <div class="tr-muted" style="font-size:10.5px;line-height:1.45;">
          仅当前部门页签可用（统筹与策划各自独立开关/勾选/最大轮次，互不影响；质检、自动记忆、套皮保持单次请求）；所有工具均为纯只读或内存预演，绝不直接改写酒馆；若接口不支持工具调用会自动降级单轮。
        </div>

        ${toolConfirmStep === 1 ? `
          <div id="mkw_ps_tools_cfm1" style="padding:8px 10px;border-radius:8px;border:1.5px solid #dc2626;background:rgba(220,38,38,0.08);color:#b91c1c;font-size:11.5px;line-height:1.55;">
            <div style="font-weight:800;margin-bottom:4px;">⚠️ 风险提醒（第 1/2 次确认）</div>
            <div>开启「注入工具」后，统筹 AI 在单次对话中可能会<strong>自动连续发起多轮 API 请求</strong>。请先确认：</div>
            <div>1. 你的 API 配置正确，且当前模型支持 OpenAI Function Calling；</div>
            <div>2. 你已充分了解接口服务商的<strong>速率限制（RPM/TPM）、按次/按量计费规则与多轮耗时</strong>。</div>
            <div style="display:flex;gap:6px;margin-top:7px;justify-content:flex-end;">
              <button type="button" class="tr-btn xs sec" id="mkw_ps_tools_cfm_cancel" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;">取消</button>
              <button type="button" class="tr-btn xs warn" id="mkw_ps_tools_cfm1_next" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;background:#dc2626;color:#fff;border-color:#dc2626;">我已知晓，进入二次确认</button>
            </div>
          </div>
        ` : ''}

        ${toolConfirmStep === 2 ? `
          <div id="mkw_ps_tools_cfm2" style="padding:8px 10px;border-radius:8px;border:1.5px solid #dc2626;background:rgba(220,38,38,0.12);color:#991b1b;font-size:11.5px;line-height:1.55;">
            <div style="font-weight:800;margin-bottom:4px;">🚨 最终确认（第 2/2 次确认）</div>
            <div>再次确认开启「统筹注入工具」吗？开启后仅统筹页签生效，运行中可随时点击「停止」中止后续调用。</div>
            <div style="display:flex;gap:6px;margin-top:7px;justify-content:flex-end;">
              <button type="button" class="tr-btn xs sec" id="mkw_ps_tools_cfm_cancel" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;">取消</button>
              <button type="button" class="tr-btn xs warn" id="mkw_ps_tools_cfm2_ok" style="height:26px;min-height:26px;padding:0 9px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;background:#b91c1c;color:#fff;border-color:#b91c1c;">确认开启注入工具</button>
            </div>
          </div>
        ` : ''}

        <div style="display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:8px;border:1px solid var(--tr-bd);background:var(--tr-card);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:11px;line-height:1.3;">
            <span style="font-size:11px;font-weight:600;">最多自动调用轮数</span>
            <span class="tr-muted" style="font-size:11px;">${pt.maxRounds === 0 ? '当前：不限制' : `当前：${pt.maxRounds} 轮（共 ≤ ${pt.maxRounds + 1} 次请求）`}</span>
          </div>
          <div class="mkw-ps-rounds-bar" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <button type="button" class="tr-btn xs ${pt.maxRounds === 2 ? '' : 'sec'} mkw-ps-round-preset" data-rounds="2" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;">2 轮</button>
            <button type="button" class="tr-btn xs ${pt.maxRounds === 4 ? '' : 'sec'} mkw-ps-round-preset" data-rounds="4" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;">4 轮</button>
            <button type="button" class="tr-btn xs ${pt.maxRounds === 0 ? '' : 'sec'} mkw-ps-round-preset" data-rounds="0" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;">不限制</button>
            <input type="number" id="mkw_ps_tools_custom_rounds" class="tr-input" min="1" max="99" step="1" placeholder="轮" value="${pt.maxRounds > 0 && pt.maxRounds !== 2 && pt.maxRounds !== 4 ? pt.maxRounds : ''}" style="width:42px;height:24px;min-height:24px;padding:0 4px;font-size:11px;text-align:center;box-sizing:border-box;" />
            <button type="button" class="tr-btn xs sec" id="mkw_ps_tools_custom_apply" style="height:24px;min-height:24px;padding:0 7px;font-size:11px;display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;">设轮数</button>
          </div>
        </div>
        ${pt.maxRounds === 0 ? '<div style="font-size:10.5px;color:#dc2626;font-weight:600;">⚠️ 当前已选「不限制」轮数：请留意接口速率限制与费用，调用时可随时点「停止」中止。</div>' : ''}

        <div style="display:flex;flex-direction:column;gap:4px;">
          <span class="tr-muted" style="font-size:10.5px;font-weight:600;">快捷套餐</span>
          <div class="mkw-ps-packs-grid">
            ${Object.entries((typeof MKW_PresetTools !== 'undefined' && MKW_PresetTools.TOOL_PACKS) ? MKW_PresetTools.TOOL_PACKS : {}).map(([pk, pv]) => `<button type="button" class="tr-btn xs sec mkw-ps-tool-pack" data-pack="${esc(pk)}" style="height:26px;min-height:26px;font-size:11px;">${esc(pv.label || pk)}</button>`).join('')}
            <button type="button" class="tr-btn xs sec mkw-ps-tool-pack" data-pack="all" style="height:26px;min-height:26px;font-size:11px;">全选(${catalog.length})</button>
            <button type="button" class="tr-btn xs sec" id="mkw_ps_tools_reset_rec" style="height:26px;min-height:26px;font-size:11px;">恢复推荐</button>
          </div>
        </div>
        <details class="mkw-ps-fold" data-fold-key="tools_rec" ${drawerFoldState.tools_rec !== false ? 'open' : ''} style="border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);padding:5px 7px;">
          <summary style="cursor:pointer;font-size:11.5px;font-weight:700;user-select:none;">⭐ 推荐默认 ${recList.length} 件套（已选 ${pt.selected.length}/${catalog.length}）</summary>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">
            ${recList.map(renderItem).join('')}
          </div>
        </details>
        <details class="mkw-ps-fold" data-fold-key="tools_opt" ${drawerFoldState.tools_opt ? 'open' : ''} style="border:1px solid var(--tr-bd);border-radius:8px;background:var(--tr-card);padding:5px 7px;">
          <summary style="cursor:pointer;font-size:11.5px;font-weight:700;user-select:none;">🧰 扩展工具箱 ${optList.length} 件套（环境/插件/对比/体检）</summary>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;">
            ${optList.map(renderItem).join('')}
          </div>
        </details>
      </div>
    `;
  }

  function buildUnseenTipHtml(state) {
    const { getPresetToolsCfg, curSelectedIds, wbSelectedMap, hostSelectedIds } = state || {};
    const pt = getPresetToolsCfg();
    const wbSelCnt = wbSelectedMap.size;
    const hostSelCnt = hostSelectedIds.size;
    const unseen = [];
    if (curSelectedIds.size === 0) unseen.push('预设');
    if (wbSelCnt === 0) unseen.push('世界书');
    if (hostSelCnt === 0) unseen.push('正则/插件');
    const ptOn = Boolean(pt?.enabled);
    const ptSelectedCount = Array.isArray(pt?.selected) ? pt.selected.length : 0;
    const ptActive = ptOn && ptSelectedCount > 0;
    return (ptOn && !ptActive)
      ? `<div id="mkw_ps_unseen_tip" class="tr-muted" style="font-size:10.5px;line-height:1.35;padding:3px 7px;border-radius:7px;background:var(--tr-soft);border:1px solid var(--tr-bd-soft,var(--tr-bd));flex-shrink:0;">⚠️ 统筹工具已开启但未勾选任何工具${unseen.length > 0 ? `：未勾选的 <strong>${unseen.join(' / ')}</strong> 统筹当前看不到` : ''}（请点上方「🔧 工具」勾选所需工具）</div>`
      : (unseen.length === 0 ? '' : (ptActive
        ? `<div id="mkw_ps_unseen_tip" class="tr-muted" style="font-size:10.5px;line-height:1.35;padding:3px 7px;border-radius:7px;background:var(--tr-soft);border:1px solid var(--tr-bd-soft,var(--tr-bd));flex-shrink:0;">🔧 已开启只读工具：未勾选的 <strong>${unseen.join(' / ')}</strong> 也可由统筹按需自动检索并读取全文（无需手动勾选）</div>`
        : `<div id="mkw_ps_unseen_tip" class="tr-muted" style="font-size:10.5px;line-height:1.35;padding:3px 7px;border-radius:7px;background:var(--tr-soft);border:1px solid var(--tr-bd-soft,var(--tr-bd));flex-shrink:0;">👁️ 未勾选内容统筹看不到：当前未勾 <strong>${unseen.join(' / ')}</strong>（需要查看或修改时点上方对应按钮勾选）</div>`));
  }

  function buildHandoffBannerHtml() {
    if (typeof MKW_Personas === 'undefined' || typeof MKW_Personas.getPendingHandoff !== 'function') return '';
    let pending = null;
    try { pending = MKW_Personas.getPendingHandoff('preset'); } catch {}
    if (!pending || typeof pending !== 'object') return '';
    const deptLabels = {
      preset: '统筹',
      chat: '策划',
      diag: '质检',
      album: '图库',
      atlas: '选角',
      ops: '运维',
    };
    const fromLabel = String(pending.fromDeptLabel || deptLabels[pending.fromDept] || pending.fromDept || '同事');
    const fromPersonaName = String(pending.fromPersonaName || fromLabel);
    const summaryText = String(pending.summary || '').trim();
    return `
      <div id="mkw_ps_handoff_banner" class="mkw-handoff-banner" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:8px;border:1px solid var(--tr-accent);background:var(--tr-accent-soft,rgba(40,84,70,0.08));font-size:11.5px;line-height:1.4;flex-shrink:0;">
        <span style="min-width:0;flex:1;word-break:break-word;">📋 来自${esc(fromLabel)}（${esc(fromPersonaName)}）的交接单：${esc(summaryText)}</span>
        <button type="button" class="tr-btn xs sec" id="mkw_ps_handoff_dismiss" style="height:22px;min-height:22px;padding:0 7px;font-size:11px;white-space:nowrap;flex-shrink:0;">× 撤回</button>
      </div>
    `;
  }

  return {
    renderViewerModalHtml, renderExtDrawerHtml, renderWbDrawerHtml, buildOpDiffHtml,
    renderBasketDrawerHtml, renderHostAssetsDrawerHtml, renderToolsDrawerHtml,
    buildUnseenTipHtml, buildHandoffBannerHtml,
  };
})();
