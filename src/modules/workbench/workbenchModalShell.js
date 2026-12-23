// ===== src/modules/workbench/workbenchModalShell.js =====
// 策划页弹窗外壳（打开/关闭/拖拽缩放/挂载/模型选择/折叠面板；重构批次4自 workbench/ui.js 拆出）

function ensureModalMounted() {
  const topWin = getTopWin();
  const topDoc = topWin.document;
  if (topDoc.getElementById(BACKDROP_ID)) return;

  const backdrop = topDoc.createElement('div');
  backdrop.id = BACKDROP_ID;
  backdrop.setAttribute('data-tt-mobile-surface', 'backdrop');
  backdrop.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === backdrop) closeModal();
  });
  backdrop.addEventListener('pointerdown', (e) => e.stopPropagation());

  const modal = topDoc.createElement('div');
  modal.id = MODAL_ID;
  modal.setAttribute('data-tt-mobile-surface', 'free-window');
  modal.addEventListener('click', (e) => e.stopPropagation());
  modal.addEventListener('pointerdown', (e) => e.stopPropagation());
  modal.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });
  modal.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  modal.innerHTML = `
    <div class="tr-hd">
      <div class="tr-hd-top" title="按住此处拖动窗口">
        <div class="tr-title-wrap">
          <span class="tr-title">幕后工坊</span>
          <span id="tr_ver_btn" class="tr-ver" role="button" tabindex="0" title="版本更新与快捷入口" aria-label="版本更新与快捷入口">v${EXT_VERSION}<span id="tr_ver_upd_tag" class="tr-ver-upd-tag" style="display:none;">更新</span></span>
          <span class="tr-drag-hint">⠿ 可拖动/左下缩放</span>
        </div>
        <div class="ws-head-actions">
          <button id="tr_about_btn" class="tr-btn xs sec" type="button" title="幕后工坊使用说明与风险声明">说明 ▾</button>
          <button id="tr_reset_rect_btn" class="tr-btn xs sec" type="button" title="重置窗口大小与居中位置">复位</button>
          <button id="tr_theme_btn" class="tr-btn xs sec" type="button" aria-label="切换明暗主题" title="切换明暗主题"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.4"/><path fill="currentColor" stroke="none" d="M12 3.6a8.4 8.4 0 0 1 0 16.8z"/></svg></button>
          <button id="tr_hd_more_btn" class="tr-btn xs sec" type="button" title="更多窗口操作">⋯</button>
          <button id="tr_close_btn" class="tr-btn xs sec" type="button" title="关闭窗口 (Esc)" aria-label="关闭工坊"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        </div>
      </div>
      <div id="tr_hd_more_pop" class="tr-hd-more-pop">
        <button id="tr_more_ver_btn" class="tr-btn xs sec" type="button">🏷️ 版本更新与快捷入口</button>
        <button id="tr_more_about_btn" class="tr-btn xs sec" type="button">📖 使用说明</button>
        <button id="tr_more_reset_btn" class="tr-btn xs sec" type="button">⛶ 复位窗口</button>
        <button id="tr_more_theme_btn" class="tr-btn xs sec" type="button">🌓 切换主题</button>
      </div>
      <div id="tr_ver_pop" class="tr-ver-pop">
        <div class="tr-ver-pop-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong style="font-size:12.5px;">幕后工坊</strong>
            <span id="tr_ver_pop_badge" class="tr-ver-pop-badge">v${EXT_VERSION} 已最新</span>
          </div>
          <button id="tr_ver_pop_close" aria-label="关闭版本信息" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div class="tr-ver-subtabs" role="tablist">
          <button id="tr_ver_stab_upd" class="tr-ver-subtab active" type="button" data-vtab="update">版本更新</button>
          <button id="tr_ver_stab_ent" class="tr-ver-subtab" type="button" data-vtab="entry">快捷入口</button>
        </div>
        <div id="tr_ver_pop_body"></div>
      </div>
      <div id="tr_about_pop" class="tr-about-pop">
        <div class="tr-row">
          <strong style="font-size:12.5px;">🪄 ${EXT_NAME} · 使用说明</strong>
          <button id="tr_about_close" aria-label="关闭使用说明" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div style="color:var(--tr-sub);">
          按 <strong>统筹 → 策划 → 质检 → 选角 → 图库 → 运维</strong> 六部门协作，内置 10 位幕后同事（对话框顶部可随时切人，或在「🔌 运维」切回「🛠️ 冷静工具人」）。点击展开各部门用法：
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          <details class="tr-about-guide">
            <summary><span>📑 统筹 · 预设编修与文件缝合</span></summary>
            <div class="tr-about-guide-body">
              • 选定目标预设或从「文件篮」上传预设 JSON，让 AI 精确增删改条目、调整顺序与正则，改完可点「🔍 查看改动对比」核验并下载。<br/>
              • 支持将「暗流通用思维链」缝合进任意主预设，并可读取近期「策划 / 质检」后台台账摘要，方便跨部门对齐。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🛠️ 策划 · 角色卡与世界书改造</span></summary>
            <div class="tr-about-guide-body">
              • 勾选要修改或参考的世界书（已勾选自动置顶），按需附带聊天楼层；改动先审核再点「✅ 校验并应用」，随时可「↩️ 撤回」。<br/>
              • 内置「🌊 暗流」双视角群像导播：支持 3 幕长线卷轴 / 单轮即时、1.5N 省流巡检、按卡独立外挂暗流世界书、通用思维链一键复制，以及生成/巡检胶囊随时终止（默认关闭，按需开启）。<br/>
              • 每张角色卡独立保留策划对话与专属同事，切卡不串台。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🩺 质检 · 变量与楼层自动诊断</span></summary>
            <div class="tr-about-guide-body">
              • 开启自动诊断后，下次进酒馆不开面板也会在后台自动核查变量、状态栏与楼层格式，已全面兼容暗流 &lt;undercurrent&gt; 折叠卡；也可随时手动展开配置深入排查。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🎭 选角 · 同人套皮一键向导</span></summary>
            <div class="tr-about-guide-body">
              • 联动合作作者 <strong>oju</strong> 整理的《同人图鉴》，为原创角色匹配同人外貌或服装，改善生图稳定性；写入后可一键撤销或去「🛠️ 策划」细修。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🖼️ 图库 · 角色卡独立图库</span></summary>
            <div class="tr-about-guide-body">
              • 按角色卡整理的封面书架，支持一键收聊天图、NSFW 自动模糊遮罩、双指缩放与标签筛选。
            </div>
          </details>
          <details class="tr-about-guide">
            <summary><span>🔌 运维 · 接口、氛围模式与备份</span></summary>
            <div class="tr-about-guide-body">
              • 切换「幕后群像 / 冷静工具人」、管理 API 线路、破限预设与分部门路由，并自动静默封存每张角色卡的原始元文件备份。
            </div>
          </details>
        </div>
        <div class="tr-about-notice" style="background:rgba(220,38,38,0.10);border-color:rgba(220,38,38,0.42);">
          <strong>🚨 额度、Token 上限与公益站封号风险提醒：</strong><br/>
          使用前请先核对所用<strong>公益站或官方模型的最大上下文 Token、单次最大输出 Token 及 RPM / TPM 速率与并发限制</strong>。部分公益站对超大上下文、高频重试或后台自动诊断频繁触发有严格风控，超限可能限流甚至<strong>封禁账号</strong>，请按需勾选上下文并在「🔌 运维」与「🩺 质检」中调好限额与触发间隔。
        </div>
        <div class="tr-about-notice">
          <strong>⚠️ 自用与公开发布声明：</strong><br/>
          使用本插件修改的任何内容（包括角色卡、世界书、预设或插件本身），<strong>个人自用均可</strong>；如需公开发布，<strong>必须先获得原作品作者的同意</strong>。
        </div>
      </div>
      <div class="tr-tabs">
        <button class="tr-tab active" data-tab="preset" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10"/><path d="M7 12h6"/><path d="M7 16h8"/></svg></span><span>统筹</span></button>
        <button class="tr-tab" data-tab="chat" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></span><span>策划</span></button>
        <button class="tr-tab" data-tab="diag" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/></svg></span><span>质检</span></button>
        <button class="tr-tab" data-tab="taopi" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0-3-3.85"/></svg></span><span>选角</span></button>
        <button class="tr-tab" data-tab="album" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg></span><span>图库</span></button>
        <button class="tr-tab" data-tab="settings" type="button"><span class="tr-tab-ico" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></span><span>运维</span></button>
      </div>
    </div>

    <div class="tr-body">
      <!-- TAB: 选角（同人套皮一键向导） -->
      <div class="tr-pane" data-pane="taopi">
        <div class="tr-card" style="gap:5px;padding:9px 10px;background:var(--tr-card);background:linear-gradient(135deg,color-mix(in srgb,var(--tr-accent) 8%,var(--tr-card)),var(--tr-card));">
          <strong style="font-size:12.5px;">✨ 为原创角色开启“开盲盒”式同人选角</strong>
          <div style="font-size:11.5px;line-height:1.55;color:var(--tr-sub);">
            同人作品浩如烟海，幕后工坊联动合作作者 <strong>oju</strong> 整理的《同人图鉴》，从海量 NovelAI 熟知的同人角色中为当前角色匹配气质契合的外貌或服装——既能改善自创人物生图脸型不稳、千人一面的问题，也能在游玩时偶遇意想不到的精致画风。
          </div>
          <div style="font-size:11px;line-height:1.48;color:var(--tr-muted);">
            提示：选角套皮会覆盖或弱化原有原创外貌设定；若更偏爱纯粹原创外观可按需取舍，写入后也可前往「🛠️ 策划」自由微调。
          </div>
        </div>

        <div id="tr_tp_ready_card" class="tr-card" style="gap:8px;">
          <div class="tr-row">
            <strong>1️⃣ 双书检测与准备</strong>
            <div style="display:flex;gap:5px;">
              <button id="tr_tp_create_book_btn" class="tr-btn xs" type="button" disabled>新建</button>
              <button id="tr_tp_rescan_btn" class="tr-btn xs sec" type="button">🔄 重新扫描</button>
            </div>
          </div>
          <div id="tr_tp_status_box" style="font-size:12.5px;line-height:1.55;">正在检测当前角色卡与两本世界书...</div>
        </div>

        <details class="tr-card" open>
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">📚 联动《同人图鉴》与外挂知识库</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div id="tr_atlas_live_status" class="tr-muted">检测中...</div>
            <div id="tr_local_kb_status" class="tr-muted">离线图鉴缓存：未下载</div>
            <div class="tr-row" style="gap:8px;">
              <button id="tr_kb_cloud_sync_btn" class="tr-btn xs ok" type="button">☁️ 更新云端图鉴库</button>
              <span class="tr-muted" style="font-size:11.5px;">支持分片增量更新，断网/未装扩展时自动兜底</span>
            </div>
            <div id="tr_kb_cloud_progress" class="tr-muted" style="font-size:11.5px;display:none;"></div>
            <details style="padding:6px 8px;border-radius:8px;border:1px dashed var(--tr-bd);background:var(--tr-bg);">
              <summary class="tr-muted" style="cursor:pointer;font-size:11.5px;font-weight:600;">⚙️ 高级：自定义源 / 手动导入 / 清空缓存</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                <input id="tr_kb_cloud_url" class="tr-input" type="text" placeholder="manifest.json 云端清单链接" style="padding:5px 8px;font-size:11.5px;" />
                <div class="tr-row">
                  <label class="tr-btn xs sec" style="cursor:pointer;">📥 手动导入 (.json / .json.gz)
                    <input id="tr_kb_file" type="file" accept=".json,.gz,application/json,application/gzip" style="display:none;" />
                  </label>
                  <button id="tr_kb_clear" class="tr-btn xs danger" type="button">🗑 清空缓存</button>
                </div>
              </div>
            </details>
          </div>
        </details>

        <div id="tr_tp_action_card" class="tr-card" style="gap:10px;">
          <div class="tr-row">
            <strong>2️⃣ 一键匹配并写入</strong>
            <span id="tr_tp_api_badge" class="tr-pill">API: 检测中</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button id="tr_tp_gen_btn" class="tr-btn" type="button" style="flex:1;padding:11px 14px;font-size:13.5px;">🪄 开始一键匹配生成</button>
            <button id="tr_tp_stop_btn" class="tr-btn danger" type="button" style="display:none;padding:11px 14px;">⏹ 取消</button>
          </div>
          <div id="tr_tp_progress_msg" class="tr-muted" style="display:none;font-size:12px;line-height:1.5;"></div>

          <div id="tr_tp_result_box" style="display:none;flex-direction:column;gap:8px;padding:10px;border-radius:10px;border:1px solid var(--tr-bd);background:var(--tr-bg);">
            <div class="tr-row">
              <strong id="tr_tp_result_title" style="font-size:12.5px;">✨ 匹配方案已生成</strong>
              <span id="tr_tp_result_cnt" class="tr-pill ok">0 项</span>
            </div>
            <div id="tr_tp_result_list" style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;font-size:12px;line-height:1.5;"></div>
            <button id="tr_tp_apply_btn" class="tr-btn ok" type="button" style="width:100%;padding:10px 14px;font-size:13px;">✅ 一键应用写入世界书</button>
          </div>

          <div id="tr_tp_done_box" style="display:none;flex-direction:column;gap:8px;padding:10px;border-radius:10px;border:1px solid rgba(16,185,129,0.45);border:1px solid color-mix(in srgb,var(--tr-ok) 45%,var(--tr-bd));background:rgba(16,185,129,0.08);background:color-mix(in srgb,var(--tr-ok) 8%,var(--tr-card));">
            <div id="tr_tp_done_msg" style="font-size:12.5px;font-weight:700;line-height:1.55;"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button id="tr_tp_goto_mod_btn" class="tr-btn sm" type="button" style="flex:1;">🛠️ 去「策划」查看微调</button>
              <button id="tr_tp_undo_btn" class="tr-btn sm sec" type="button">↩️ 撤销本次写入</button>
            </div>
          </div>
        </div>
      </div>

      <!-- TAB 2: 角色卡改造统一工作台 -->
      <div class="tr-pane" data-pane="chat">
        <div id="tr_crash_banner" class="tr-crash-banner" style="display:none;">
          <div id="tr_crash_text" style="font-size:12.5px;font-weight:700;"></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button id="tr_crash_recover_btn" class="tr-btn xs warn" type="button">↩️ 一键恢复到改动前</button>
            <button id="tr_crash_dismiss_btn" class="tr-btn xs sec" type="button">忽略并清除提示</button>
          </div>
        </div>

        <!-- 策划页轻量可折叠面板（手机端默认收起省屏，桌面宽窗左栏常驻；100% 保留原有功能与 ID） -->
        <div class="mkw-wb-shell" id="tr_wb_shell">
          <div class="mkw-wb-slimbar" id="tr_wb_slimbar">
            <span id="tr_wb_slim_summary" class="mkw-wb-slim-stats">📊 世界书 · 技术资产</span>
            <div style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
              <button type="button" id="tr_wb_panel_expand" class="tr-btn xs sec" title="一键放大或还原策划面板（适用世界书/聊天/技术/文件篮/暗流）" style="height:22px;min-height:22px;line-height:20px;padding:0 7px;font-size:10.5px;border-radius:999px;display:none;align-items:center;gap:2px;white-space:nowrap;flex-shrink:0;">⤢ 放大</button>
              <button type="button" id="tr_wb_panel_toggle" class="mkw-wb-panel-btn" aria-expanded="false">
                <span class="mkw-wb-dot"></span>
                <span id="tr_wb_panel_lbl">▾ 面板</span>
              </button>
            </div>
          </div>
          <div class="mkw-wb-panel" id="tr_wb_panel">
            <div class="mkw-wb-nav-row" role="tablist" aria-label="策划上下文配置">
              <button type="button" class="mkw-wb-nav-btn" data-wb-tab="lore">📚 世界书 <span id="tr_wb_tab_lore_cnt" class="mkw-wb-cnt"></span></button>
              <button type="button" class="mkw-wb-nav-btn" data-wb-tab="chat">💬 聊天 <span id="tr_wb_tab_chat_cnt" class="mkw-wb-cnt"></span></button>
              <button type="button" class="mkw-wb-nav-btn" data-wb-tab="tech">⚙️ 技术 <span id="tr_wb_tab_tech_cnt" class="mkw-wb-cnt"></span></button>
              <button id="tr_wb_refs_btn" class="mkw-wb-nav-btn" type="button" title="文件篮：与统筹共用共享文件库，策划本卡独立勾选/休眠，互不打扰">📎 文件篮 <span id="tr_wb_tab_refs_cnt" class="mkw-wb-cnt"></span></button>
              <button type="button" class="mkw-wb-nav-btn" data-wb-tab="undercurrent" title="暗流·双视角群像导播与长期账本">🌊 暗流 <span id="tr_wb_tab_uc_cnt" class="mkw-wb-cnt"></span></button>
            </div>
            <div id="tr_wb_panel_body" class="mkw-wb-panel-body">
            <div class="tr-mini-bar">
          <details id="tr_wb_card" class="tr-mini-fold">
            <summary id="tr_wb_summary">📚 世界书勾选与新建</summary>
            <div class="tr-mini-fold-body">
              <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
                <div style="position:relative;flex:1;min-width:0;display:flex;align-items:center;">
                  <input id="tr_wb_search" class="tr-input" type="text" placeholder="🔍 搜索书名/条目名/关键词/正文（未展开书需≥2字）" style="width:100%;height:26px;min-height:26px;padding:0 24px 0 6px;font-size:11px;box-sizing:border-box;" />
                  <button type="button" id="tr_wb_search_clear" title="清空搜索" aria-label="清空搜索" style="position:absolute;right:2px;top:50%;transform:translateY(-50%);width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border:none;background:transparent;color:var(--tr-muted,#8b95a5);font-size:15px;line-height:1;cursor:pointer;padding:0;">×</button>
                </div>
                <button id="tr_wb_scan_btn" class="tr-btn xs" type="button" style="height:26px;min-height:26px;padding:0 6px;font-size:10.5px;box-sizing:border-box;">🔄 扫描</button>
              </div>
              <div class="tr-row" style="gap:4px;flex-wrap:nowrap;">
                <input id="tr_target_book" class="tr-input" type="text" placeholder="输入新世界书名称..." style="flex:1;min-width:0;height:26px;min-height:26px;padding:0 6px;font-size:11px;box-sizing:border-box;" />
                <button id="tr_ensure_book_btn" class="tr-btn xs ok" type="button" style="height:26px;min-height:26px;padding:0 6px;font-size:10.5px;box-sizing:border-box;">＋ 新建书</button>
              </div>
              <div class="tr-row" style="gap:4px;">
                <span id="tr_wb_stat" class="tr-muted" style="font-size:11px;">尚未扫描</span>
                <div style="display:flex;gap:4px;">
                  <button id="tr_wb_sel_bound_btn" class="tr-btn xs sec" type="button" style="padding:2px 6px;font-size:10.5px;">仅勾当前书</button>
                  <button id="tr_wb_clear_sel_btn" class="tr-btn xs sec" type="button" style="padding:2px 6px;font-size:10.5px;">清空</button>
                </div>
              </div>
              <div id="tr_wb_list" class="tr-wb-list"></div>
              <div id="tr_wb_resizer" class="tr-v-resizer" title="上下拖动调节世界书列表高度"></div>
            </div>
          </details>

          <details id="tr_ctx_opt_card" class="tr-mini-fold">
            <summary>💬 附带聊天记录设置</summary>
            <div class="tr-mini-fold-body">
              <div class="tr-row">
                <label class="tr-chk"><input id="tr_inc_char" type="checkbox" /> 附带角色卡</label>
                <label class="tr-chk"><input id="tr_inc_books" type="checkbox" /> 发送已勾选世界书</label>
                <label class="tr-chk"><input id="tr_skip_greet" type="checkbox" /> 跳过第0楼</label>
                <label class="tr-chk"><input id="tr_clean_chat" type="checkbox" /> 深度清洗状态栏</label>
              </div>
              <div class="tr-grid-2">
                <label class="tr-label">附带聊天楼层
                  <select id="tr_floor_mode" class="tr-select">
                    <option value="none">不附带（省 Token）</option>
                    <option value="recent">附带最近 N 层</option>
                    <option value="range">自定义楼层区间</option>
                  </select>
                </label>
                <div id="tr_floor_params" style="display:flex;gap:6px;align-items:flex-end;"></div>
              </div>
              <label class="tr-label">额外屏蔽标签（可选，逗号分隔）
                <input id="tr_custom_strip_tags" class="tr-input" type="text" placeholder="已内置清洗 think/details/table/status..." />
              </label>
              <div id="tr_floor_preview" class="tr-muted"></div>

            </div>
          </details>

          <details id="tr_wb_tech_assets" class="tr-mini-fold mkw-tech-fold">
            <summary>⚙️ 技术资产 <span id="tr_wb_tech_summary" class="mkw-tech-summary">分类索引</span></summary>
            <div class="tr-mini-fold-body mkw-tech-body">
              <div id="tr_wb_tech_assets_body" class="mkw-tech-body-inner">加载中…</div>
            </div>
          </details>

          <details id="tr_wb_uc_card" class="tr-mini-fold mkw-uc-fold-panel">
            <summary>🌊 暗流 · 双视角群像导播</summary>
            <div class="tr-mini-fold-body">
              <div id="tr_wb_uc_body">加载中…</div>
            </div>
          </details>

        </div>
            <div id="tr_wb_refs_drawer_host" style="display:none;"></div>
            <div id="tr_wb_tools_drawer_host" style="display:none;"></div>
            </div>
            <div class="ws-chat-tools mkw-wb-foot-row">
              <button id="tr_wb_tools_btn" class="tr-btn xs sec" type="button" style="flex-shrink:0;" title="策划专属只读/校验/预演工具（与统筹独立，默认关闭）">🔧 工具</button>
              <span id="tr_chat_persona_slot"></span>
              <button id="tr_wb_budget_badge" type="button" title="点击查看当前上下文 Token 估算明细" style="margin-left:auto;flex-shrink:0;border:1px solid var(--tr-bd);background:transparent;border-radius:999px;padding:0 7px;font-size:10.5px;line-height:22px;height:24px;cursor:pointer;color:var(--tr-muted);white-space:nowrap;font-variant-numeric:tabular-nums;">约 0 tok</button>
              <button id="tr_clear_chat_btn" class="tr-btn xs sec" type="button" style="flex-shrink:0;">清空</button>
            </div>
            <span id="tr_ctx_mem_stat" class="tr-muted mkw-wb-mem-line"></span>
            <div id="tr_wb_panel_resizer" class="mkw-panel-resizer" title="上下拖动调节策划面板高度" aria-label="上下拖动调节策划面板高度"><span></span></div>
          </div>
        </div>

        <div class="tr-card">
          <div id="tr_wb_route_banner_host"></div>
          <div id="tr_chat_log" class="tr-chat-log"></div>
          <div id="tr_chat_resizer" class="tr-v-resizer" title="上下拖动调节 AI 回复框高度"></div>
          <div id="tr_att_bar" style="display:none;flex-wrap:wrap;gap:5px;align-items:center;"></div>
          <div id="tr_chat_handoff_banner" class="mkw-handoff-banner" style="display:none;"></div>
          <textarea id="tr_user_input" class="tr-textarea" placeholder="说出你想怎么改这张角色卡或世界书（例如：润色某角色性格、扩写背景故事、把勾选的两本世界书缝合整理、微调套皮外貌）..."></textarea>
          <div id="tr_input_resizer" class="tr-v-resizer" title="上下拖动调节输入框高度"></div>
          <div class="tr-row">
            <div style="display:flex;gap:5px;align-items:center;margin-left:auto;">
              <label class="tr-btn sec ws-attach ws-chat-attach" title="从相册选择参考图片发给策划" aria-label="添加参考图片"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9" r="1.5"/><path d="m4 17 5-4 3.5 3 4.5-5 4 4"/></svg><input id="tr_chat_attach" type="file" accept="image/*" multiple style="display:none;" />
              </label>
              <span id="tr_send_status" class="tr-muted" style="display:none;"></span>
              <button id="tr_stop_btn" class="tr-btn xs danger" type="button" style="display:none;">⏹ 停止</button>
              <button id="tr_send_btn" class="tr-btn sm" type="button">发送</button>
            </div>
          </div>

        </div>
      </div>

      <!-- TAB 3: 独立角色卡画廊（保持不变） -->
      <div class="tr-pane" data-pane="album">
        ${getAlbumPaneHtml()}
      </div>

      <!-- TAB 1: 统筹（预设与文件工坊，默认首页） -->
      <div class="tr-pane active" data-pane="preset">
        <div id="mkw_preset_mount" style="display:flex;flex-direction:column;flex:1 1 0%;min-height:0;height:100%;"></div>
      </div>

      <!-- TAB 4: 变量诊断（独立树状插件挂载点） -->
      <div class="tr-pane" data-pane="diag">
        <div id="mkw_diag_mount" style="display:flex;flex-direction:column;flex:1 1 0%;min-height:0;height:100%;"></div>
      </div>

      <!-- TAB 6: 运维（工坊氛围模式 + API + 破限 + 原始元文件自动备份） -->
      <div class="tr-pane" data-pane="settings">
        <details id="tr_persona_mode_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span>🎭 工坊氛围模式</span>
            <span id="tr_persona_mode_badge" class="tr-pill ok">幕后群像</span>
          </summary>
          <div style="display:flex;flex-direction:column;gap:7px;margin-top:8px;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button id="tr_persona_mode_on" class="tr-btn sm" type="button" style="flex:1;min-width:110px;">🎭 幕后群像</button>
              <button id="tr_persona_mode_off" class="tr-btn sm sec" type="button" style="flex:1;min-width:110px;">🛠️ 冷静工具人</button>
            </div>
            <div class="tr-muted" style="font-size:11.5px;line-height:1.5;">
              「幕后群像」（全员班底）下，统筹 / 策划 / 质检可随时切人并连通时间与后台台账；切到「冷静工具人」后立即关闭人设，恢复清爽中性口吻。
            </div>
          </div>
        </details>

        <details id="tr_api_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">🔌 API 对话接口配置</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="tr-row">
              <span class="tr-muted" style="font-size:12px;">连接模式</span>
              <select id="tr_api_mode" class="tr-select" style="width:auto;">
                <option value="custom">自定义 API（推荐·默认）</option>
                <option value="profile">复用酒馆连接预设（免 CORS）</option>
              </select>
            </div>

          <div id="tr_custom_api_box" style="display:flex;flex-direction:column;gap:8px;">
            <div class="tr-row" style="flex-wrap:wrap;gap:6px;">
              <select id="tr_ep_sel" class="tr-select" style="flex:1;min-width:120px;"></select>
              <button id="tr_ep_set_default" class="tr-btn sm ok" type="button">⭐ 设为默认</button>
              <button id="tr_ep_add" class="tr-btn sm sec" type="button">＋ 新增</button>
              <button id="tr_ep_del" class="tr-btn sm danger" type="button">删</button>
            </div>
            <div class="tr-grid-2">
              <label class="tr-label">配置名称
                <input id="tr_ep_name" class="tr-input" type="text" placeholder="如：自定义线路1" />
              </label>
              <label class="tr-label">Base URL（自动补全 /v1）
                <input id="tr_ep_url" class="tr-input" type="text" placeholder="https://your-relay.com/v1" />
              </label>
            </div>
            <label class="tr-label">API Key（仅存本机，导出酒馆设置时自动脱敏）
              <input id="tr_ep_key" class="tr-input" type="password" placeholder="sk-..." />
            </label>
            <div class="tr-row">
              <label class="tr-label" style="flex:1;">当前模型名称（可手填，或点右侧拉取后在下方选择）
                <input id="tr_ep_model" class="tr-input" type="text" placeholder="如：gemini-2.5-pro / claude-sonnet-4" />
              </label>
              <button id="tr_fetch_models_btn" class="tr-btn sm sec" type="button" style="align-self:flex-end;">🔄 拉取模型</button>
            </div>
            <div id="tr_model_picker_box" style="display:none;flex-direction:column;gap:6px;padding:8px;border-radius:10px;background:var(--tr-bg);border:1px solid var(--tr-bd);">
              <div class="tr-row" style="gap:6px;">
                <input id="tr_ep_model_filter" class="tr-input" type="text" placeholder="🔍 筛选已拉取的模型（如：claude / gemini / deepseek）..." style="flex:1;padding:6px 9px;font-size:12px;" />
                <span id="tr_ep_model_cnt" class="tr-muted"></span>
              </div>
              <select id="tr_ep_model_sel" class="tr-select"></select>
            </div>
            <div class="tr-grid-2">
              <label class="tr-label">温度 (Temperature)
                <input id="tr_ep_temp" class="tr-input" type="number" step="0.1" min="0" max="2" />
              </label>
              <label class="tr-label">最大输出 Token
                <input id="tr_ep_maxtok" class="tr-input" type="number" step="500" min="0" max="60000" placeholder="0/留空=不传" />
              </label>
            </div>
            <div class="tr-muted">最大 60000；填 0 或留空表示不传 max_tokens（由接口默认控制）。</div>
            <div class="tr-row">
              <label class="tr-chk"><input id="tr_ep_stream" type="checkbox" /> 流式输出（边写边显示）</label>
              <label class="tr-chk"><input id="tr_ep_send_temp" type="checkbox" /> 发送温度</label>
              <label class="tr-chk"><input id="tr_ep_vision" type="checkbox" /> 支持识图</label>
              
            </div>
          </div>

          <div id="tr_profile_api_box" style="display:none;flex-direction:column;gap:8px;">
            <label class="tr-label">选择酒馆 Chat Completion 连接预设
              <select id="tr_st_profile_sel" class="tr-select"></select>
            </label>
            <div class="tr-muted">走酒馆内置转发，不切换主聊天模型，可避免跨域问题。</div>
          </div>

          <div class="tr-row">
            <span id="tr_api_test_msg" class="tr-muted"></span>
            <div style="display:flex;gap:6px;">
              <button id="tr_api_save_btn" class="tr-btn sm ok" type="button">💾 保存接口</button>
              <button id="tr_api_test_btn" class="tr-btn sm sec" type="button">⚡ 测试连通性</button>
            </div>
          </div>
          </div>
        </details>

        <!-- 破限预设管理（平级单选，全局默认与预设库） -->
        <details id="tr_jb_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:13px;">🛡️ 破限预设管理（全局默认）</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <select id="tr_jb_preset_sel" class="tr-input" style="font-size:12px;">
              <option value="">🛡️ 脚本内置破限（ToolCall）</option>
              <option value="none">🚫 不使用破限（纯直连）</option>
              <option value="__st_main_preset__">🔗 使用酒馆当前主预设</option>
            </select>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <button id="tr_jb_set_default" class="tr-btn xs ok" type="button">⭐ 设为全局默认</button>
              <label class="tr-btn xs sec" style="cursor:pointer;margin:0;">📥 导入预设 (.json)<input id="tr_jb_preset_import" type="file" accept=".json,application/json" style="display:none;" /></label>
              <button id="tr_jb_preset_export" class="tr-btn xs sec" type="button">📤 导出预设</button>
              <button id="tr_jb_preset_del" class="tr-btn xs danger" type="button" style="display:none;">🗑 删除所选预设</button>
            </div>
            <div id="tr_jb_preset_meta" class="tr-muted" style="font-size:11.5px;"></div>
            <div style="border-top:1px dashed var(--tr-bd,rgba(128,128,128,.25));padding-top:6px;display:flex;flex-direction:column;gap:4px;">
              <label class="tr-chk"><input id="tr_jb_trim" type="checkbox" /> 压缩内置破限数字流灌水（省 Token）</label>
              <label class="tr-chk"><input id="tr_jb_preset_regex" type="checkbox" /> 按酒馆提示词正则处理预设内容</label>
            </div>
          </div>
        </details>

        <!-- 各部门独立路由与工作记录（全下拉紧凑排版 + 显式保存应用） -->
        <details id="tr_routing_card" class="tr-card">
          <summary id="tr_routing_summary" style="cursor:pointer;font-weight:700;font-size:13px;">🎛️ 各部门路由与工作记录</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <label class="tr-label">1. 选择部门 / 线路（各部门独立配置）
              <select id="tr_rt_mod_sel" class="tr-select" style="font-size:12px;">
                <option value="preset">📑 统筹（独立工作记录）</option>
                <option value="card_mod">🛠️ 策划（独立工作记录）</option>
                <option value="diag">🩺 质检（独立工作记录）</option>
                <option value="taopi">🎭 选角（无工作记录）</option>
              </select>
            </label>
            <div class="tr-grid-2">
              <label class="tr-label">2. API 线路
                <select id="tr_rt_api_sel" class="tr-select" style="font-size:12px;"></select>
              </label>
              <label class="tr-label">3. 破限预设
                <select id="tr_rt_preset_sel" class="tr-select" style="font-size:12px;"></select>
              </label>
            </div>
            <div id="tr_rt_no_mem_tip" class="tr-muted" style="display:none;font-size:11px;padding:5px 8px;border:1px dashed var(--tr-bd);border-radius:7px;">
              🎭 选角为单次匹配写入，不保留对话框工作记录，无记录处理项。
            </div>
            <div id="tr_rt_mem_box" style="display:none;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--tr-bd);border-radius:9px;background:var(--tr-bg);">
              <div id="tr_rt_mem_hint" class="tr-muted" style="font-size:11px;line-height:1.4;">⏱️ 后台自动触发（无需手动点击）：超出设定轮数后自动处理早期记录。</div>
              <div class="tr-grid-2">
                <label class="tr-label">工作记录处理方式
                  <select id="tr_rt_mem_mode" class="tr-select" style="font-size:12px;">
                    <option value="disabled">🚫 仅截断（推荐 · 0请求）</option>
                    <option value="local">⚡ 本地提取 (0请求)</option>
                    <option value="ai">🤖 AI 自动总结</option>
                  </select>
                </label>
                <label class="tr-label"><span id="tr_rt_mem_rounds_lbl">保留最近工作轮数</span>
                  <select id="tr_rt_mem_rounds" class="tr-select" style="font-size:12px;">
                    <option value="10">每满 10 轮</option>
                    <option value="15">每满 15 轮</option>
                    <option value="25">每满 25 轮（推荐）</option>
                    <option value="40">每满 40 轮</option>
                    <option value="60">每满 60 轮</option>
                  </select>
                </label>
              </div>
            </div>
            <details id="tr_rt_overview_details" class="tr-sub-details">
              <summary>📂 当前各模块生效一览（子目录）</summary>
              <div id="tr_rt_overview_body" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:11px;"></div>
            </details>
            <div class="tr-row">
              <div style="display:flex;gap:5px;">
                <button id="tr_rt_reset_btn" class="tr-btn xs sec" type="button">↺ 重置</button>
                <button id="tr_rt_test_btn" class="tr-btn xs sec" type="button">⚡ 检验</button>
              </div>
              <button id="tr_rt_save_btn" class="tr-btn xs ok" type="button">✅ 已保存应用</button>
            </div>
          </div>
        </details>

        <!-- 合并：全员个人长期记忆 + 日常闲聊统一 API 分流 -->
        <details id="tr_persona_mem_card" class="tr-card">
          <summary id="tr_pmem_summary" style="cursor:pointer;font-weight:700;font-size:13px;">🧠 全员长期记忆与闲聊分流</summary>
          <div style="display:flex;flex-direction:column;gap:10px;margin-top:8px;">
            <div style="padding:8px;border-radius:10px;background:var(--tr-soft);border:1px solid var(--tr-bd);display:flex;flex-direction:column;gap:7px;">
              <div style="font-size:12px;font-weight:700;">🧠 个人长期记忆（跨卡累计）</div>
              <div id="tr_pmem_status_box" class="tr-muted" style="font-size:11px;line-height:1.45;padding:6px 8px;border:1px dashed var(--tr-bd);border-radius:7px;"></div>
              <div class="tr-grid-2">
                <label class="tr-label">1. 全员统一管理方式
                  <select id="tr_pmem_mode_sel" class="tr-select" style="font-size:12px;">
                    <option value="local">⚡ 脚本本地滚动保留（0请求）</option>
                    <option value="ai">🤖 AI 自动封存回忆卡（三层记忆）</option>
                  </select>
                </label>
                <label class="tr-label">2. 每人跨卡触发周期
                  <select id="tr_pmem_cycle_sel" class="tr-select" style="font-size:12px;">
                    <option value="20">满 20 轮</option>
                    <option value="30">满 30 轮</option>
                    <option value="50">满 50 轮（推荐）</option>
                    <option value="80">满 80 轮</option>
                    <option value="100">满 100 轮</option>
                  </select>
                </label>
              </div>
              <button type="button" id="tr_pmem_save_btn" class="tr-btn xs" style="width:100%;height:30px;min-height:0;padding:0 10px;font-size:12px;border-radius:8px;justify-content:center;">💾 保存配置</button>
              <div style="display:flex;flex-direction:column;gap:6px;background:var(--tr-bg);padding:7px;border-radius:8px;border:1px solid var(--tr-bd);">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--tr-muted);">
                  <span>记忆与好感数据管理</span>
                  <span>含未压缩原话与羁绊</span>
                </div>
                <select id="tr_pmem_target_sel" class="tr-select" style="width:100%;height:30px;min-height:0;font-size:12px;padding:0 9px;border-radius:8px;" title="选择导出、导入或删除的对象（所有人或单个同事）">
                  <option value="all">👥 所有人（全员）</option>
                </select>
                <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;">
                  <button type="button" id="tr_pmem_export_btn" class="tr-btn xs sec" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="导出所选对象的未压缩私聊、回忆卡与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M8 10.5V3M5.2 5.8L8 3l2.8 2.8"/><path d="M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2"/></svg><span>导出</span></button>
                  <button type="button" id="tr_pmem_import_btn" class="tr-btn xs sec" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="从备份 JSON 恢复所选对象的个人记忆与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M8 3.5V11M5.2 8.2L8 11l2.8-2.8"/><path d="M3 12.5h10"/></svg><span>导入</span></button>
                  <button type="button" id="tr_pmem_clear_all_btn" class="tr-btn xs danger" style="width:100%;height:28px;min-height:0;padding:0 6px;font-size:11.5px;border-radius:8px;justify-content:center;gap:4px;" title="永久物理删除所选对象的跨卡个人记忆与好感度"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg><span>删除</span></button>
                </div>
                <input type="file" id="tr_pmem_import_file" accept=".json,application/json" style="display:none;" />
              </div>
              <details id="tr_pmem_progress_details" class="tr-sub-details">
                <summary>📋 全员记忆累计进度一览（只读）</summary>
                <div id="tr_pmem_progress_body" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;font-size:11px;"></div>
              </details>
            </div>
            <div style="padding:8px;border-radius:10px;background:var(--tr-soft);border:1px solid var(--tr-bd);display:flex;flex-direction:column;gap:7px;">
              <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:700;cursor:pointer;"><span id="tr_casual_summary">💬 日常闲聊统一 API 分流（三部门通用）</span><input type="checkbox" id="tr_casual_enabled" /></label>
              <div id="tr_casual_status_box" class="tr-muted" style="font-size:11px;line-height:1.45;padding:6px 8px;border:1px dashed var(--tr-bd);border-radius:7px;"></div>
              <div id="tr_casual_fields" style="display:none;flex-direction:column;gap:7px;">
                <label class="tr-label">1. 闲聊专用 API 端点（默认空 = 兜底走各模块原模型）
                  <select id="tr_casual_api_sel" class="tr-select" style="font-size:12px;"></select>
                </label>
                <label class="tr-label">2. 工作 / 闲聊自动判别方式
                  <select id="tr_casual_mode_sel" class="tr-select" style="font-size:12px;">
                    <option value="local">⚡ 本地规则直通（严格单次请求 · 0额外延迟）</option>
                    <option value="hybrid">🧠 本地快筛 + AI 兜底判定（无感防口语误判）</option>
                  </select>
                </label>
                <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;cursor:pointer;">
                  <span>3. 闲聊模型支持看图（关闭时带图闲聊借工作模型看图，仍走轻量闲聊）</span>
                  <input type="checkbox" id="tr_casual_vision" checked />
                </label>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                <button type="button" id="tr_casual_save_btn" class="tr-btn xs" style="width:100%;height:30px;min-height:0;padding:0 8px;font-size:12px;border-radius:8px;justify-content:center;">💾 保存闲聊配置</button>
                <button type="button" id="tr_casual_clear_btn" class="tr-btn xs sec" style="width:100%;height:30px;min-height:0;padding:0 8px;font-size:12px;border-radius:8px;justify-content:center;">清空配置（恢复兜底）</button>
              </div>
            </div>
          </div>
        </details>

        <!-- 合并：当前角色卡原始元文件备份 + 世界书操作回滚快照（下拉紧凑版） -->
        <details id="tr_backup_snap_card" class="tr-card">
          <summary id="tr_backup_snap_summary" style="cursor:pointer;font-weight:700;font-size:13px;">💾 备份与回滚快照</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <details id="tr_origin_card" class="tr-sub-details">
              <summary id="tr_origin_summary">🗄️ 当前角色卡原始元文件备份</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
                <div class="tr-row">
                  <span id="tr_origin_card_status" class="tr-muted" style="font-size:11.5px;">检测当前角色卡备份状态...</span>
                  <div style="display:flex;gap:5px;">
                    <button id="tr_origin_seal_now" class="tr-btn xs ok" type="button">📦 封存本卡</button>
                    <button id="tr_origin_refresh" class="tr-btn xs sec" type="button">🔄 刷新</button>
                  </div>
                </div>
                <div class="tr-muted" style="font-size:11px;">打开幕后工坊时会自动为当前角色卡静默封存 1 份原始元文件（每张卡仅留最初 1 份，不会重复覆盖），防误还原其他卡。</div>
                <div id="tr_origin_list" style="display:flex;flex-direction:column;gap:6px;"></div>
              </div>
            </details>

            <details id="tr_snap_card" class="tr-sub-details">
              <summary id="tr_snap_summary">↩️ 世界书操作回滚快照（最近 5 条）</summary>
              <div style="display:flex;flex-direction:column;gap:7px;margin-top:8px;">
                <div class="tr-row">
                  <select id="tr_snap_sel" class="tr-select" style="flex:1;min-width:0;font-size:12px;"></select>
                  <button id="tr_snap_refresh" class="tr-btn xs sec" type="button" title="刷新快照">🔄</button>
                </div>
                <div id="tr_snap_preview" class="tr-muted" style="font-size:11px;line-height:1.4;"></div>
                <div class="tr-row">
                  <div style="display:flex;gap:5px;">
                    <button id="tr_snap_rb_one" class="tr-btn xs sec" type="button">↩ 回滚选中</button>
                    <button id="tr_snap_del_one" class="tr-btn xs danger" type="button">🗑 删除选中</button>
                  </div>
                  <button id="tr_snap_clear_all" class="tr-btn xs danger" type="button">清空全部</button>
                </div>
              </div>
            </details>

            <details id="tr_wipe_card" class="tr-sub-details">
              <summary id="tr_wipe_summary" style="color:#b91c1c;">🧹 清空脚本本地数据</summary>
              <div class="mkw-wipe-box">
                <div class="mkw-wipe-usage">
                  <div class="mkw-wipe-utop">
                    <span class="tr-muted" style="font-size:11px;">本地占用（3 个独立库 + 专属缓存）</span>
                    <strong id="tr_wipe_usage_val" style="font-size:11.5px;font-variant-numeric:tabular-nums;">计算中…</strong>
                  </div>
                  <div class="mkw-wipe-bar">
                    <div id="tr_wipe_seg_chat" class="mkw-wipe-seg" style="width:35%;background:#2563eb;"></div>
                    <div id="tr_wipe_seg_album" class="mkw-wipe-seg" style="width:35%;background:#059669;"></div>
                    <div id="tr_wipe_seg_snap" class="mkw-wipe-seg" style="width:20%;background:#7c3aed;"></div>
                    <div id="tr_wipe_seg_api" class="mkw-wipe-seg" style="width:10%;background:#d97706;opacity:0.35;"></div>
                  </div>
                  <div class="mkw-wipe-lgrid">
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#2563eb;"></span>聊天与全员记忆</span><span id="tr_wipe_sz_chat">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#059669;"></span>图库与外置库</span><span id="tr_wipe_sz_album">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#7c3aed;"></span>快照与热更缓存</span><span id="tr_wipe_sz_snap">-</span></div>
                    <div class="mkw-wipe-lcell"><span class="mkw-wipe-lname"><span class="mkw-wipe-dot" style="background:#d97706;"></span>API 与模型配置</span><span id="tr_wipe_sz_api">保留</span></div>
                  </div>
                </div>

                <div class="mkw-wipe-mode-row">
                  <span style="font-weight:600;font-size:11.5px;">清理范围</span>
                  <div class="mkw-wipe-seg-grp" role="group">
                    <button type="button" id="tr_wipe_mode_keep" class="mkw-wipe-seg-btn is-active" data-wmode="keep_api">保留 API 配置</button>
                    <button type="button" id="tr_wipe_mode_all" class="mkw-wipe-seg-btn" data-wmode="wipe_all">全部清空</button>
                  </div>
                </div>

                <div id="tr_wipe_scope_grid" class="mkw-wipe-sgrid">
                  <div class="mkw-wipe-scell is-wipe"><span>聊天记录与压缩</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>全员记忆与羁绊</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>原始卡与回滚快照</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>图库与外置知识库</span><span class="mkw-wipe-st">清空</span></div>
                  <div class="mkw-wipe-scell is-wipe"><span>热更包与诊断日志</span><span class="mkw-wipe-st">清空</span></div>
                  <div id="tr_wipe_api_cell" class="mkw-wipe-scell is-keep"><span>API 密钥与路由</span><span id="tr_wipe_api_st" class="mkw-wipe-st">保留</span></div>
                </div>

                <div class="mkw-wipe-safe">🛡️ 仅删除《幕后工坊》自身缓存与配置，绝不触碰酒馆本体的角色卡、世界书、预设与聊天记录。</div>

                <div class="tr-muted">备份含配置、工坊预设和全员记忆，请妥善保管。密钥、图库和角色卡快照不包含在内。</div>
                <div id="tr_wipe_footer_idle" class="tr-row" style="gap:6px;flex-wrap:wrap;">
                  <button type="button" id="tr_wipe_export_btn" class="tr-btn xs sec">📦 导出备份</button>
                  <button type="button" id="tr_wipe_import_btn" class="tr-btn xs sec">📥 导入备份</button>
                  <input type="file" id="tr_wipe_import_file" accept=".json,application/json" hidden />
                  <button type="button" id="tr_wipe_ask_btn" class="tr-btn xs mkw-wipe-btn-red">🗑 一键清空数据</button>
                </div>

                <div id="tr_wipe_confirm_box" class="mkw-wipe-confirm" style="display:none;">
                  <div id="tr_wipe_confirm_title" class="mkw-wipe-confirm-hd">输入「清空」以确认删除脚本本地数据（保留 API）</div>
                  <div class="mkw-wipe-confirm-row">
                    <input type="text" id="tr_wipe_confirm_inp" class="tr-input" placeholder="输入 清空 解锁" autocomplete="off" />
                    <button type="button" id="tr_wipe_cancel_btn" class="tr-btn xs sec">取消</button>
                    <button type="button" id="tr_wipe_exec_btn" class="tr-btn xs mkw-wipe-btn-red" disabled>确认清空</button>
                  </div>
                </div>
              </div>
            </details>
          </div>
        </details>

        <!-- 请求诊断日志（仅本地保留最近 20 条脱敏记录，默认折叠不占屏） -->
        <details id="tr_api_log_card" class="tr-card">
          <summary id="tr_api_log_summary" style="cursor:pointer;font-weight:700;font-size:13px;">📋 请求诊断日志（最近 0 条）</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="tr-row">
              <span class="tr-muted" style="font-size:11.5px;">仅本地保留最近 20 次请求，自动脱敏且绝不记录 API Key</span>
              <div style="display:flex;gap:5px;">
                <button id="tr_api_log_copy" class="tr-btn xs sec" type="button">📋 复制最新错误</button>
                <button id="tr_api_log_refresh" class="tr-btn xs sec" type="button">🔄 刷新</button>
                <button id="tr_api_log_clear" class="tr-btn xs danger" type="button">清空</button>
              </div>
            </div>
            <div id="tr_api_log_list" style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto;"></div>
          </div>
        </details>

      </div>
    </div>

    <div id="tr_resize_handle" class="tr-resize-handle" title="按住左下角拖动缩放窗口大小"></div>

    <!-- 通用应用内文本输入弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_inapp_prompt_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:380px;">
        <div class="tr-row">
          <strong id="tr_inapp_prompt_title" style="font-size:13px;">输入内容</strong>
          <button id="tr_inapp_prompt_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <input id="tr_inapp_prompt_input" class="tr-input" type="text" autocomplete="off" />
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_inapp_prompt_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_inapp_prompt_ok" class="tr-btn sm" type="button">确定</button>
        </div>
      </div>
    </div>

    <!-- 通用应用内二次确认弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_llme_del_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:380px;">
        <div class="tr-row">
          <strong id="tr_llme_del_title" style="font-size:13px;">⚠️ 二次确认删除</strong>
          <button id="tr_llme_del_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div id="tr_llme_del_msg" style="font-size:12.5px;line-height:1.55;"></div>
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_llme_del_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_llme_del_ok" class="tr-btn sm danger" type="button">🗑 确认删除</button>
        </div>
      </div>
    </div>

    <!-- 世界书单条查看与编辑弹窗（直挂 #trtp_wn_modal，脱离滚动区） -->
    <div id="tr_wb_edit_mask" class="tr-sub-mask" style="z-index:2147483645 !important;">
      <div class="tr-sub-sheet" style="max-width:520px;">
        <div class="tr-row">
          <strong id="tr_wb_edit_title" style="font-size:13px;">✏️ 查看 / 编辑世界书条目</strong>
          <button id="tr_wb_edit_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <label class="tr-label">条目标题
          <input id="tr_wb_edit_comment" class="tr-input" type="text" />
        </label>
        <label class="tr-label">触发关键词（用逗号或 / 分隔）
          <input id="tr_wb_edit_keys" class="tr-input" type="text" placeholder="如：林晚, 晚晚" />
        </label>
        <label class="tr-chk"><input id="tr_wb_edit_enabled" type="checkbox" /> 启用该条目</label>
        <label class="tr-label ws-editor-text"><span class="ws-wordcount">条目正文<span id="tr_wb_edit_chars" class="tr-muted" style="font-weight:400;"></span></span>
          <textarea id="tr_wb_edit_content" class="tr-textarea" style="min-height:140px;max-height:42vh;max-height:42dvh;overflow-y:auto;line-height:1.5;"></textarea>
        </label>
        <div class="tr-muted" style="font-size:11px;">保存后同步更新列表和 AI 上下文。可在「运维」中还原保存前的快照。</div>
        <div class="tr-row" style="justify-content:flex-end;gap:6px;">
          <button id="tr_wb_edit_cancel" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_wb_edit_save" class="tr-btn sm ok" type="button">保存修改</button>
        </div>
      </div>
    </div>

    <!-- 子弹窗 1：详细 Diff 审阅（点消息上的「详情」时打开） -->
    <div id="tr_review_mask" class="tr-sub-mask">
      <div class="tr-sub-sheet">
        <div class="tr-row">
          <strong id="tr_review_title">📋 改动详情与手动勾选</strong>
          <button id="tr_review_close" class="tr-btn sm sec" type="button">✕ 关闭</button>
        </div>
        <div id="tr_review_summary" class="tr-muted"></div>
        <div id="tr_review_list" class="tr-sub-scroll"></div>
        <div class="tr-row">
          <button id="tr_review_sel_all" class="tr-btn sm sec" type="button">全选/取消</button>
          <button id="tr_review_apply" class="tr-btn ok" type="button">应用所选改动</button>
        </div>
      </div>
    </div>

    <!-- 子弹窗 3：首次应用角色卡改动前原始元文件自动封存确认 -->
    <div id="tr_origin_confirm_mask" class="tr-sub-mask">
      <div class="tr-sub-sheet">
        <div class="tr-row">
          <strong>🗄️ 首次角色卡改动 · 自动封存原始元文件</strong>
          <button id="tr_origin_confirm_cancel" class="tr-btn sm sec" type="button">✕ 取消</button>
        </div>
        <div style="font-size:12.5px;line-height:1.55;">
          检测到本角色卡尚未建立「原始元文件」封存。<br/>
          首次应用前，插件会自动将当前<strong>未改动前的整张角色卡、关联世界书以及当前聊天记录原生副本</strong>打包封存（永久保留，仅手动删除）。<br/>
          <span style="color:var(--tr-warn);font-weight:700;">⏱ 提示：若聊天记录较大（几十 MB），备份可能耗时数秒或短暂卡顿，请耐心等待勿强退。即使中途意外卡死/闪退，重启后打开插件也会自动提示一键恢复到改动前。</span>
        </div>
        <label class="tr-label">元文件备注（可修改，方便日后辨认）
          <input id="tr_origin_note_input" class="tr-input" type="text" value="首次改动前自动封存" />
        </label>
        <div class="tr-row" style="justify-content:flex-end;">
          <button id="tr_origin_confirm_no" class="tr-btn sm sec" type="button">取消</button>
          <button id="tr_origin_confirm_ok" class="tr-btn ok" type="button">备份并应用改动</button>
        </div>
      </div>
    </div>

  `;

  backdrop.appendChild(modal);
  (topDoc.documentElement || topDoc.body).appendChild(backdrop);
  // 性能优化：质检部门移出首次打开同步挂载路径，优先切到「质检」时按需挂载，或等首帧完全绘制空闲后静默挂载
  if (_diagMountTimerId) { clearTimeout(_diagMountTimerId); _diagMountTimerId = null; }
  if (_diagMountIdleId !== null) {
    try { getTopWin()?.cancelIdleCallback?.(_diagMountIdleId); } catch {}
    _diagMountIdleId = null;
  }
  _diagMountTimerId = scheduleWorkbenchTimer(() => {
    _diagMountTimerId = null;
    if (_diagMounted || !modal || modal.isConnected === false) return;
    const ric = getTopWin()?.requestIdleCallback;
    if (typeof ric === 'function') {
      _diagMountIdleId = ric(() => {
        _diagMountIdleId = null;
        if (_diagMounted || !modal || modal.isConnected === false) return;
        ensureDiagMounted(modal);
      }, { timeout: 2500 });
    } else {
      ensureDiagMounted(modal);
    }
  }, typeof getTopWin()?.requestAnimationFrame === 'function' ? 1200 : 60);
  try {
    const presetMount = modal.querySelector('#mkw_preset_mount');
    if (presetMount && typeof MKW_PresetStudioUi !== 'undefined') {
      MKW_PresetStudioUi.mount(presetMount);
    }
  } catch (e) { console.warn('[MKW] preset_studio mount err:', e); }

  vpResizeHandler = () => {
    if (backdrop.classList.contains('open')) syncViewportBox();
  };
  try {
    topWin.addEventListener('resize', vpResizeHandler);
    if (topWin.visualViewport) {
      topWin.visualViewport.addEventListener('resize', vpResizeHandler);
      topWin.visualViewport.addEventListener('scroll', vpResizeHandler);
    }
    // 兼容安卓 WebView 软键盘收起后漏发末帧 visualViewport resize，输入失焦后多阶段校准恢复弹窗全高
    modal.addEventListener('focusout', (ev) => {
      const tag = String(ev?.target?.tagName || '').toLowerCase();
      if (tag !== 'textarea' && tag !== 'input' && tag !== 'select') return;
      [180, 320, 520].forEach((ms) => {
        scheduleWorkbenchTimer(() => {
          if (backdrop.classList.contains('open')) syncViewportBox();
        }, ms);
      });
    });
  } catch {}

  setupDragAndResize(modal);
  bindModalEvents(modal);
}

// ==================== 世界书扫描与条目树勾选器 ====================
function renderModelPicker(modal, ep, filterText = '') {
  const box = modal.querySelector('#tr_model_picker_box');
  const sel = modal.querySelector('#tr_ep_model_sel');
  const cnt = modal.querySelector('#tr_ep_model_cnt');
  if (!box || !sel) return;
  const list = Array.isArray(ep?.models) ? ep.models : [];
  if (list.length === 0) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'flex';
  const q = String(filterText || '').trim().toLowerCase();
  const filtered = q ? list.filter((m) => m.toLowerCase().includes(q)) : list;
  if (cnt) cnt.textContent = `${filtered.length}/${list.length} 个模型`;

  if (filtered.length === 0) {
    sel.innerHTML = '<option value="">无匹配模型，请清空筛选词</option>';
    return;
  }
  sel.innerHTML = filtered.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
  if (ep.model && filtered.includes(ep.model)) {
    sel.value = ep.model;
  }
}

function setupWorkshopSheets(modal) {
  for (const sheet of modal.querySelectorAll('.tr-sub-sheet')) {
    const mask = sheet.parentElement || sheet.parentNode;
    const head = sheet.firstElementChild;
    if (!mask || !head || !head.classList.contains('tr-row')) continue;
    const title = head.querySelector('strong');
    const close = head.querySelector('button');
    if (title) {
      title.id ||= mask.id + '_heading';
      sheet.setAttribute('aria-labelledby', title.id);
    }
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    if (close && close.textContent.trim() === '✕') close.setAttribute('aria-label', '关闭弹窗');
    head.classList.add('ws-dialog-top');
    const last = sheet.lastElementChild;
    if (last !== head && last.classList.contains('tr-row')) last.classList.add('ws-dialog-actions');
    const body = modal.ownerDocument.createElement('div');
    body.className = 'ws-dialog-body';
    for (const el of Array.from(sheet.children)) {
      if (el !== head && !el.classList.contains('ws-dialog-actions')) body.appendChild(el);
    }
    head.after(body);
    if (mask.id === 'tr_wb_edit_mask') {
      const expand = modal.ownerDocument.createElement('button');
      expand.type = 'button';
      expand.className = 'tr-btn xs sec';
      expand.textContent = '专注';
      expand.title = '仅显示正文，再点一次还原';
      expand.setAttribute('aria-pressed', 'false');
      const setFocusMode = (active) => {
        sheet.classList.toggle('ws-writing', active);
        expand.textContent = active ? '还原' : '专注';
        expand.setAttribute('aria-pressed', String(active));
        body.scrollTop = 0;
      };
      expand.addEventListener('click', () => setFocusMode(!sheet.classList.contains('ws-writing')));
      head.insertBefore(expand, close);
      mask._resetEditor = () => setFocusMode(false);
    }
  }
}
