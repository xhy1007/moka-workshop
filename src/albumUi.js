// ===== src/albumUi.js =====
/**
 * 幕后工坊 · 角色卡独立图库 UI 控制器
 * - 严格懒加载：仅当用户切到「🖼️ 图库」标签页时才读取图库 IndexedDB
 * - 两级真实图库结构：
 *   1) 全部图库视图：下方以图库封面卡片展示（底部显示图库名；支持默认封面与用户自选封面，封面同样遵循 NSFW 遮罩判定）
 *   2) 单本图库视图：点击图库进入后，其他图库暂时隐藏，顶部提供「‹ 返回全部图库」退出回到图库封面列表
 * - 全流程 100% 触摸选定弹窗；归属角色名仅读当前角色卡世界书单独角色条目，选定后弹出统一冠名提醒
 */


const ALBUM_PAGE_SIZE = 24;
const SHELF_PAGE_SIZE = 8;
let albThumbUrls = [];

function albumSafeFallbackUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (/^(?:data:|blob:|javascript:|vbscript:|file:|chrome-extension:)/i.test(s)) return '';
  if (/["'<>\x60]/.test(s)) return '';
  return s;
}
let albFullUrl = '';

const albState = {
  cardKey: '',
  cardName: '',
  rawCardName: '',
  hasCard: false,
  albums: [],
  albumSummaries: new Map(),
  ratings: [],
  allPhotos: [],
  albumPhotos: [],
  albumPhotosId: '',
  filteredPhotos: [],
  activeAlbumId: '', // '' = 全部图库（封面列表视图）；非空 = 已打开单本图库（图片网格视图）
  activeRatingId: '',
  activeCharName: '',
  activeTags: new Set(),
  uploadCharName: '',
  uploadSelectedTags: new Set(),
  onlyFav: false,
  sortBy: 'newest',
  shelfSearchQuery: '',
  shelfPage: 1,
  searchQuery: '',
  page: 1,
  multiSelect: false,
  selectedIds: new Set(),
  lightboxIdx: -1,
  lightboxZoomed: false,
  sheetPhotoId: '',
  charSuggestions: [],
  _charSugLoadedKey: '',
  eventsBound: false,
  _cfg: null,
};
let _albRenderTabSeq = 0;

const getLiveCfg = (fallbackCfg) => {
  if (typeof loadConfig === 'function') {
    const fresh = loadConfig();
    if (fresh && typeof fresh === 'object') {
      albState._cfg = fresh;
      return fresh;
    }
  }
  if (albState._cfg && typeof albState._cfg === 'object') return albState._cfg;
  return (fallbackCfg && typeof fallbackCfg === 'object') ? fallbackCfg : {};
};

function albEsc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function collectAllKnownTags(cfg) {
  const liveCfg = getLiveCfg(cfg);
  const tagSet = new Set();
  const customTags = Array.isArray(liveCfg.album?.customTags) ? liveCfg.album.customTags : [];
  for (const ct of customTags) {
    const clean = String(ct || '').replace(/^[#\s]+/, '').trim();
    if (clean) tagSet.add(clean);
  }
  for (const p of getAllKnownPhotos()) {
    for (const rawT of (p.tags || [])) {
      const clean = String(rawT || '').replace(/^[#\s]+/, '').trim();
      if (clean) tagSet.add(clean);
    }
  }
  return Array.from(tagSet);
}

function collectAllKnownChars(extraChar = '') {
  const set = new Set();
  for (const c of albState.charSuggestions) {
    if (c) set.add(c);
  }
  for (const p of getAllKnownPhotos()) {
    if (p.characterName) set.add(p.characterName);
  }
  if (extraChar) set.add(extraChar);
  return Array.from(set);
}

function getAlbumPaneHtml() {
  return `
    <div id="tr_alb_root" style="display:flex;flex-direction:column;gap:9px;">
      <div id="tr_alb_storage_error" class="tr-card" role="alert" style="display:none">无法读取图库，请检查浏览器存储权限。<button type="button" class="tr-btn sec">重试</button></div>
      <!-- 顶部卡片：两级导航（全部图库封面视图 / 单本图库内视图） -->
      <div class="tr-card tr-alb-sticky-card" style="gap:7px;">
        <!-- Level 1：全部图库页头（标题与统计分行，不再挤成单字） -->
        <div id="tr_alb_shelf_head" style="display:flex;flex-direction:column;gap:6px;">
          <span id="tr_alb_storage_stat" class="tr-muted" style="font-size:11px;">加载中...</span>
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;">
            <button id="tr_alb_collect_btn" class="tr-btn xs ok" type="button" style="width:100%;">📥 收聊天图</button>
            <button id="tr_alb_new_btn" class="tr-btn xs" type="button" style="width:100%;">＋ 新建图库</button>
          </div>
          <div class="tr-row" style="gap:8px;flex-wrap:nowrap;">
            <input id="tr_alb_shelf_search" class="tr-input" type="text" placeholder="🔍 搜索图库..." style="flex:1;min-width:0;padding:5px 8px;font-size:12px;" />
            <label class="tr-chk" style="white-space:nowrap;flex-shrink:0;font-size:11.5px;"><input id="tr_alb_shelf_blur" type="checkbox" /> 🔒 NSFW遮罩</label>
          </div>
        </div>

        <!-- Level 2：单本图库内页头（打开图库后显示，其他图库隐藏） -->
        <div id="tr_alb_inside_head" style="display:none;flex-direction:column;gap:6px;">
          <div class="tr-row" style="gap:6px;">
            <button id="tr_alb_back_btn" class="tr-btn xs sec" type="button">‹ 全部图库</button>
            <strong id="tr_alb_inside_title" style="font-size:13px;min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">📁 图库名</strong>
            <button id="tr_alb_inside_del_btn" class="tr-btn xs danger" type="button" title="删除当前图库">🗑 删册</button>
          </div>
          <span id="tr_alb_inside_stat" class="tr-muted" style="font-size:11.5px;"></span>
        </div>
      </div>

      <!-- Level 1 下方展示区：图库封面网格与翻页（透明无外框，收窄两侧留白） -->
      <div id="tr_alb_shelf_card" style="display:flex;flex-direction:column;gap:8px;padding:2px 0;background:transparent;border:none;">
        <div id="tr_alb_shelf_grid" class="tr-alb-shelf-grid"></div>
        <div id="tr_alb_shelf_pager" class="tr-row" style="justify-content:center;display:none;"></div>
      </div>

      <!-- 弹窗：一键采集聊天生图入当前角色卡图库 -->
      <div id="tr_alb_collect_mask" class="tr-sub-mask" style="z-index:2147483641 !important;">
        <div class="tr-sub-sheet" style="max-width:400px;">
          <div class="tr-row">
            <strong style="font-size:13px;">📥 采集聊天生图到当前角色卡图库</strong>
            <button id="tr_alb_collect_close" class="tr-btn xs sec" type="button">✕</button>
          </div>
          <label class="tr-label">采集范围
            <select id="tr_alb_collect_scope" class="tr-select">
              <option value="latest">仅收最新一层（默认）</option>
              <option value="rendered">收集所有已渲染楼层（分批采集推荐）</option>
              <option value="all">收集全部楼层（需先渲染全部）</option>
            </select>
          </label>
          <label class="tr-chk" style="font-size:12px;">
            <input id="tr_alb_collect_hidden" type="checkbox" checked /> 同时收录同楼层隐藏/轮播备选图（不含已删图）
          </label>
          <label class="tr-label">NSFW 模糊遮罩判别方式
            <select id="tr_alb_collect_rating" class="tr-select">
              <option value="auto">🤖 自动读取图片正面提示词（含 nsfw 自动加遮罩）</option>
              <option value="sfw">🟢 全部设为 SFW（不加遮罩）</option>
              <option value="nsfw">🔞 全部设为 NSFW（全部加遮罩）</option>
            </select>
          </label>
          <div id="tr_alb_collect_status" class="tr-muted" style="font-size:11.5px;line-height:1.5;">将自动存入与当前角色卡同名的图库（若不存在则自动新建），并跳过已收过的重复图。</div>
          <div class="tr-row" style="justify-content:flex-end;gap:6px;">
            <button id="tr_alb_collect_cancel" class="tr-btn sm sec" type="button">取消</button>
            <button id="tr_alb_collect_run" class="tr-btn sm ok" type="button">✅ 一键采集入库</button>
          </div>
        </div>
      </div>

      <!-- 弹窗：批量保存到本地方式选择 -->
      <div id="tr_alb_export_mask" class="tr-sub-mask" style="z-index:2147483641 !important;">
        <div class="tr-sub-sheet" style="max-width:380px;">
          <div class="tr-row">
            <strong id="tr_alb_export_title" style="font-size:13px;">💾 保存图片到本地</strong>
            <button id="tr_alb_export_close" class="tr-btn xs sec" type="button">✕</button>
          </div>
          <div id="tr_alb_export_desc" class="tr-muted" style="font-size:12px;line-height:1.5;"></div>
          <div style="display:flex;flex-direction:column;gap:7px;">
            <button id="tr_alb_export_zip" class="tr-btn sm ok" type="button">📦 打包成 ZIP 一键下载（推荐，安卓不丢图）</button>
            <button id="tr_alb_export_each" class="tr-btn sm sec" type="button">🖼️ 逐张保存原图到本地</button>
          </div>
        </div>
      </div>

      <!-- Level 2 容器：进入单本图库后才显示上传区、筛选区与图片网格 -->
      <div id="tr_alb_inside_body" style="display:none;flex-direction:column;gap:9px;">
        <!-- 批量上传与链接导入（默认折叠） -->
        <details id="tr_alb_upload_card" class="tr-card">
          <summary style="cursor:pointer;font-weight:700;font-size:12.5px;">📤 批量上传图片 / 导入图片链接</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="tr-grid-2">
              <label class="tr-label">放入图库
                <select id="tr_alb_up_album" class="tr-select"></select>
              </label>
              <label class="tr-label">图片分级（必选）
                <select id="tr_alb_up_rating" class="tr-select"></select>
              </label>
            </div>

            <!-- 本批标签：默认不选，点击展开勾选 -->
            <div class="tr-label">本批标签（可选，默认不选）
              <details id="tr_alb_up_tag_picker" style="border:1px solid var(--tr-bd);border-radius:8px;padding:6px 10px;background:var(--tr-bg);">
                <summary id="tr_alb_up_tag_summary" style="cursor:pointer;font-size:12px;color:var(--tr-muted);list-style:none;display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <span>未选择标签（点击展开选择）</span><span>▾</span>
                </summary>
                <div id="tr_alb_up_tag_list" class="tr-alb-chip-bar tr-alb-scroll-box" style="margin-top:7px;"></div>
              </details>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <label class="tr-btn sm" style="cursor:pointer;" title="调用系统图库多选，支持一次勾选多张图片">🖼️ 手机相册选图
                <input id="tr_alb_up_gallery" type="file" accept="image/*" multiple style="display:none;" />
              </label>
              <label class="tr-btn sm" style="cursor:pointer;" title="将其他文件夹的图片压缩为 ZIP 后，选 1 个 ZIP 包即可一键批量解压导入">📦 ZIP 批量导入
                <input id="tr_alb_up_zip" type="file" accept=".zip,application/zip,application/x-zip-compressed" style="display:none;" />
              </label>
              <label class="tr-btn sm sec" style="cursor:pointer;" title="打开手机文件管理器挑选其他目录图片（安卓 WebView 底层通常限制为单选）">📁 文件管理选图
                <input id="tr_alb_up_files" type="file" multiple style="display:none;" />
              </label>
            </div>
            <span id="tr_alb_up_progress" class="tr-muted" style="font-size:11.5px;"></span>
            <label class="tr-label">或批量粘贴图片链接（每行一条 http/https 链接）
              <textarea id="tr_alb_up_urls" class="tr-textarea" style="min-height:52px;" placeholder="https://example.com/1.png&#10;https://example.com/2.jpg"></textarea>
            </label>
            <div class="tr-row" style="justify-content:flex-end;">
              <button id="tr_alb_up_url_btn" class="tr-btn sm sec" type="button">🔗 批量导入链接</button>
            </div>
          </div>
        </details>

        <!-- 筛选、分级、NSFW 遮罩、角色索引与标签搜索 -->
        <div class="tr-card" style="gap:7px;">
          <div class="tr-row" style="gap:6px;flex-wrap:nowrap;">
            <input id="tr_alb_search" class="tr-input" type="text" placeholder="🔍 搜本图库标签或文件名..." style="flex:1;padding:6px 9px;font-size:12px;" />
            <select id="tr_alb_sort" class="tr-select" style="width:auto;padding:5px 8px;font-size:12px;">
              <option value="newest">🕒 最新优先</option>
              <option value="oldest">📖 剧情正序</option>
              <option value="fav">⭐ 收藏优先</option>
            </select>
            <button id="tr_alb_jump_latest" class="tr-btn xs sec" type="button" style="display:none;" title="在剧情正序下直接跳到最后一页看最新图">⏭ 最新</button>
            <button id="tr_alb_resume_btn" class="tr-btn xs sec" type="button" style="display:none;" title="跳回上次看图位置">🔖 续看</button>
          </div>
          <div class="tr-row">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <label class="tr-chk"><input id="tr_alb_blur_nsfw" type="checkbox" /> 🔒 NSFW 模糊遮罩</label>
              <label class="tr-chk"><input id="tr_alb_only_fav" type="checkbox" /> ⭐ 仅看收藏</label>
            </div>
            <button id="tr_alb_multi_btn" class="tr-btn xs sec" type="button">☑️ 多选</button>
          </div>
          <div id="tr_alb_rating_bar" class="tr-alb-chip-bar"></div>
          <div id="tr_alb_char_bar" class="tr-alb-chip-bar" style="display:none;"></div>
          <div id="tr_alb_tag_bar" class="tr-alb-chip-bar" style="display:none;"></div>
        </div>

        <!-- 多选批量工具栏 -->
        <div id="tr_alb_batch_bar" class="tr-card" style="display:none;gap:7px;border-color:var(--tr-accent);">
          <div class="tr-row">
            <strong id="tr_alb_batch_cnt" style="font-size:12px;">已选 0 张</strong>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button id="tr_alb_batch_selall" class="tr-btn xs sec" type="button">☑️ 全选本图库</button>
              <button id="tr_alb_batch_save" class="tr-btn xs ok" type="button">💾 保存到本地</button>
            </div>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button id="tr_alb_batch_sfw" class="tr-btn xs sec" type="button">🟢 设为 SFW</button>
            <button id="tr_alb_batch_nsfw" class="tr-btn xs sec" type="button">🔞 设为 NSFW</button>
            <button id="tr_alb_batch_tag" class="tr-btn xs sec" type="button">🏷️ 加标签</button>
            <button id="tr_alb_batch_move" class="tr-btn xs sec" type="button">📁 移图库</button>
            <button id="tr_alb_batch_del" class="tr-btn xs danger" type="button">🗑 删除</button>
          </div>
        </div>

        <!-- 图片网格与分页 -->
        <div class="tr-card" style="gap:8px;">
          <div id="tr_alb_grid" class="tr-alb-grid"></div>
          <div id="tr_alb_pager" class="tr-row" style="justify-content:center;display:none;"></div>
        </div>
      </div>
    </div>

    <!-- 长按 / 大图更多操作底部弹窗 -->
    <div id="tr_alb_sheet_mask" class="tr-sub-mask" style="z-index:2147483644 !important;">
      <div class="tr-sub-sheet" style="max-width:420px;">
        <div class="tr-row">
          <strong id="tr_alb_sheet_title" style="font-size:13px;">图片操作</strong>
          <button id="tr_alb_sheet_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div id="tr_alb_sheet_meta" class="tr-muted"></div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          <button id="tr_alb_act_save" class="tr-btn sm ok" type="button">💾 保存原图到本地</button>
          <button id="tr_alb_act_rate" class="tr-btn sm sec" type="button">🔞 移至 NSFW（开启遮罩）</button>
          <button id="tr_alb_act_move" class="tr-btn sm sec" type="button">📁 移动到其他图库</button>
          <button id="tr_alb_act_tags" class="tr-btn sm sec" type="button">🏷️ 编辑标签</button>
          <button id="tr_alb_act_cover" class="tr-btn sm sec" type="button">🖼️ 设为当前图库封面</button>
          <button id="tr_alb_act_fav" class="tr-btn sm sec" type="button">⭐ 收藏 / 取消收藏</button>
          <button id="tr_alb_act_del" class="tr-btn sm danger" type="button">🗑 删除此图片</button>
        </div>
      </div>
    </div>

    <!-- 通用触摸选择/输入子弹窗 -->
    <div id="tr_alb_picker_mask" class="tr-sub-mask">
      <div class="tr-sub-sheet" style="max-width:440px;">
        <div class="tr-row">
          <strong id="tr_alb_pk_title" style="font-size:13px;">请选择</strong>
          <button id="tr_alb_pk_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div id="tr_alb_pk_body" class="tr-sub-scroll" style="max-height:62vh;max-height:62dvh;"></div>
        <div id="tr_alb_pk_foot" class="tr-row" style="justify-content:flex-end;gap:6px;"></div>
      </div>
    </div>

    <!-- 全屏大图查看器 -->
    <div id="tr_alb_lb_mask" class="tr-sub-mask" style="padding:0;background:rgba(5,7,12,0.94);">
      <div id="tr_alb_lb_wrap" class="tr-alb-lb-wrap">
        <div class="tr-alb-lb-top">
          <span id="tr_alb_lb_counter" style="font-weight:700;font-size:12.5px;color:#fff;">1 / 1</span>
          <button id="tr_alb_lb_close" class="tr-btn xs sec" type="button">✕</button>
        </div>
        <div id="tr_alb_lb_stage" class="tr-alb-lb-stage" style="touch-action:none;overflow:hidden;">
          <button id="tr_alb_lb_prev" class="tr-alb-lb-nav left" type="button">‹</button>
          <img id="tr_alb_lb_img" class="tr-alb-lb-img" alt="预览大图" />
          <button id="tr_alb_lb_next" class="tr-alb-lb-nav right" type="button">›</button>
        </div>
        <div class="tr-alb-lb-bottom">
          <div id="tr_alb_lb_info" style="font-size:12px;color:#e5e7eb;"></div>
          <div id="tr_alb_lb_tags" style="font-size:11px;color:#9ca3af;"></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
            <button id="tr_alb_lb_prompt_btn" class="tr-btn xs sec" type="button" style="display:none;">📋 复制原图 Prompt</button>
            <span style="font-size:11px;color:#9ca3af;">长按图片弹出菜单 · 双指捏合缩放 · 放大后单指自由拖动 · 未放大时左右滑切图</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function openTouchPicker(modal, title, bodyHtml, footHtml) {
  const mask = modal.querySelector('#tr_alb_picker_mask');
  modal.querySelector('#tr_alb_pk_title').textContent = title;
  modal.querySelector('#tr_alb_pk_body').innerHTML = bodyHtml;
  modal.querySelector('#tr_alb_pk_foot').innerHTML = footHtml || '';
  mask.classList.add('open');
  return {
    mask,
    body: modal.querySelector('#tr_alb_pk_body'),
    foot: modal.querySelector('#tr_alb_pk_foot'),
    close: () => mask.classList.remove('open'),
  };
}

function confirmDeleteAlbum(modal, cfg, albumObj, showToast, copyFn) {
  const cnt = getAlbumPhotoCount(albumObj.id);
  const pk = openTouchPicker(
    modal,
    '⚠️ 确认删除图库',
    `<div style="font-size:12.5px;line-height:1.55;">确定要删除图库<strong>《${albEsc(albumObj.name)}》</strong>及其中的 <strong>${cnt}</strong> 张图片吗？<br/><span class="tr-muted">删除后无法恢复。</span></div>`,
    `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button><button id="tr_alb_pk_ok" class="tr-btn sm danger" type="button">🗑 确认删除</button>`,
  );
  pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
  pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', async () => {
    pk.close();
    try {
      await albumDelete(albumObj.id);
      if (albState.activeAlbumId === albumObj.id) albState.activeAlbumId = '';
      showToast(`🗑 已删除图库《${albumObj.name}》`);
      renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`删除图库失败：${err?.message || err}`, true);
    }
  });
}

function openAddTagDialog(modal, cfg, showToast, copyFn) {
  const cleanTag = (s) => String(s || '').replace(/^[#\s]+/, '').trim();
  const getAllTagCounts = () => {
    const liveCfg = getLiveCfg(cfg);
    const map = new Map();
    const customTags = Array.isArray(liveCfg.album?.customTags) ? liveCfg.album.customTags : [];
    for (const ct of customTags) {
      const c = cleanTag(ct);
      if (c) map.set(c, 0);
    }
    for (const p of getAllKnownPhotos()) {
      for (const rawT of (p.tags || [])) {
        const c = cleanTag(rawT);
        if (c) map.set(c, (map.get(c) || 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  };

  const pk = openTouchPicker(
    modal,
    '🏷️ 标签管理（新增 / 删除）',
    `<label class="tr-label">新增标签（可一次填多个，用逗号或空格分隔）
      <input id="tr_alb_pk_tagname" class="tr-input" type="text" placeholder="如：战斗, 日常, 泳装" />
    </label>
    <div style="margin-top:10px;">
      <div class="tr-muted" style="font-size:11px;margin-bottom:6px;">已有标签（点 ✕ 可从标签栏及图片中彻底移除）：</div>
      <div id="tr_alb_pk_taglist" style="display:flex;flex-wrap:wrap;gap:6px;max-height:160px;overflow-y:auto;"></div>
    </div>`,
    `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">关闭</button><button id="tr_alb_pk_ok" class="tr-btn sm" type="button">✅ 添加标签</button>`,
  );

  const renderExistingTags = () => {
    const box = pk.body.querySelector('#tr_alb_pk_taglist');
    if (!box) return;
    const list = getAllTagCounts();
    if (list.length === 0) {
      box.innerHTML = '<span class="tr-muted" style="font-size:11px;">暂无已有标签</span>';
      return;
    }
    box.innerHTML = list.map(([tg, cnt]) =>
      `<span class="tr-alb-chip" style="display:inline-flex;align-items:center;gap:5px;">
        <span>#${albEsc(tg)} (${cnt})</span>
        <button type="button" data-del-tag="${albEsc(tg)}" style="border:none;background:transparent;color:inherit;cursor:pointer;font-weight:700;padding:0 2px;line-height:1;" title="删除标签">✕</button>
      </span>`
    ).join('');
    box.querySelectorAll('[data-del-tag]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.getAttribute('data-del-tag');
        if (!target) return;
        btn.disabled = true;
        if (typeof updateConfig === 'function') {
          cfg = updateConfig((draft) => {
            if (draft.album && Array.isArray(draft.album.customTags)) {
              draft.album.customTags = draft.album.customTags.filter((x) => cleanTag(x) !== target);
            }
          }, { fieldGroup: 'album' });
          if (albState) albState._cfg = cfg;
        } else {
          const liveCfg = getLiveCfg(cfg);
          if (liveCfg.album && Array.isArray(liveCfg.album.customTags)) {
            liveCfg.album.customTags = liveCfg.album.customTags.filter((x) => cleanTag(x) !== target);
            cfg = liveCfg;
            if (albState) albState._cfg = cfg;
            saveConfig(cfg);
          }
        }
        albState.activeTags.delete(target);
        const affectedIds = getAllKnownPhotos()
          .filter((p) => Array.isArray(p.tags) && p.tags.some((t) => cleanTag(t) === target))
          .map((p) => p.id);
        try {
          if (affectedIds.length > 0 && typeof albumUpdatePhotos === 'function') {
            await albumUpdatePhotos(affectedIds, (p) => {
              p.tags = (p.tags || []).filter((t) => cleanTag(t) !== target);
            });
            for (const p of getAllKnownPhotos()) {
              if (Array.isArray(p.tags)) p.tags = p.tags.filter((t) => cleanTag(t) !== target);
            }
          }
          renderExistingTags();
          renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
          showToast(`🗑️ 已删除标签：#${target}`);
        } catch (err) {
          btn.disabled = false;
          showToast(`删除标签失败：${err?.message || err}`, true);
        }
      });
    });
  };

  renderExistingTags();
  const inp = pk.body.querySelector('#tr_alb_pk_tagname');
  setTimeout(() => { try { inp?.focus(); } catch {} }, 60);
  pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
  pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', () => {
    const raw = String(inp?.value || '').trim();
    const added = raw.split(/[,，\s]+/).map(cleanTag).filter(Boolean);
    if (added.length === 0) return showToast('请输入至少一个标签名', true);
    if (typeof updateConfig === 'function') {
      cfg = updateConfig((draft) => {
        if (!draft.album || typeof draft.album !== 'object') draft.album = { blurNsfw: true, customTags: [] };
        if (!Array.isArray(draft.album.customTags)) draft.album.customTags = [];
        draft.album.customTags = Array.from(new Set([...draft.album.customTags, ...added]));
      }, { fieldGroup: 'album' });
      if (albState) albState._cfg = cfg;
    } else {
      const liveCfg = getLiveCfg(cfg);
      if (!liveCfg.album) liveCfg.album = { blurNsfw: true, customTags: [] };
      if (!Array.isArray(liveCfg.album.customTags)) liveCfg.album.customTags = [];
      liveCfg.album.customTags = Array.from(new Set([...liveCfg.album.customTags, ...added]));
      cfg = liveCfg;
      if (albState) albState._cfg = cfg;
      saveConfig(cfg);
    }
    if (inp) inp.value = '';
    renderExistingTags();
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
    showToast(`✅ 已添加标签：${added.join('、')}`);
  });
}

function albSanitizeDownloadFilename(rawName, fallbackExt = 'png', fallbackBase = 'moka_image') {
  const cleanFallbackExt = String(fallbackExt || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
  const cleanFallbackBase = String(fallbackBase || 'moka_image')
    .replace(/[\u0000-\u001f/\\?%*:|"<>#&=]+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '') || 'moka_image';

  let s = String(rawName ?? '').trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      s = (u.pathname || '').split('/').filter(Boolean).pop() || '';
      try { s = decodeURIComponent(s); } catch {}
    } catch {
      s = s.split('#')[0].split('?')[0].split('/').filter(Boolean).pop() || '';
    }
  } else {
    s = s.split('#')[0].split('?')[0].trim();
  }
  s = s.split('#')[0].split('?')[0].trim();
  s = s.replace(/[\u0000-\u001f/\\?%*:|"<>#&=]+/g, '_');

  let ext = '';
  const extMatch = s.match(/\.([a-z0-9]{2,5})$/i);
  if (extMatch) {
    const candidateExt = extMatch[1].toLowerCase();
    if (/^(png|jpe?g|webp|gif|avif|bmp|svg|ico|zip)$/i.test(candidateExt)) {
      ext = candidateExt;
      s = s.slice(0, -extMatch[0].length);
    }
  }

  let stem = s.replace(/_+/g, '_').replace(/^[\s._]+|[\s._]+$/g, '');
  if (stem.length > 120) stem = stem.slice(0, 120).replace(/[\s._]+$/g, '');
  if (!stem) stem = cleanFallbackBase;

  return `${stem}.${ext || cleanFallbackExt}`;
}

function albInferExtFromBlob(blob) {
  const mime = String(blob?.type || '').toLowerCase();
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('avif')) return 'avif';
  return 'png';
}

async function savePhotoToDevice(photo, showToast) {
  const topWin = getTopWin();
  const topDoc = topWin.document;
  const fallbackBase = `moka_${String(photo?.id || 'image').replace(/[^a-z0-9_-]/gi, '_')}`;
  const rawName = photo?.fileName || photo?.origName || '';

  if (photo.sourceType === 'local' || photo.sourceType === 'chat') {
    const blob = await albumGetPhotoFullBlob(photo.id);
    if (blob) {
      const dlName = albSanitizeDownloadFilename(rawName, albInferExtFromBlob(blob), fallbackBase);
      const url = URL.createObjectURL(blob);
      const a = topDoc.createElement('a');
      a.href = url;
      a.download = dlName;
      topDoc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`💾 已触发下载：${dlName}`);
      return;
    }
    if (photo.sourceType === 'local' || !photo.url) {
      return showToast('未找到本地原图数据', true);
    }
  }

  try {
    const res = await fetch(photo.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const dlName = albSanitizeDownloadFilename(rawName || photo.url, albInferExtFromBlob(blob), fallbackBase);
    const url = URL.createObjectURL(blob);
    const a = topDoc.createElement('a');
    a.href = url;
    a.download = dlName;
    topDoc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`💾 已保存外链图片：${dlName}`);
  } catch {
    const safeExtUrl = String(photo?.url || '').trim();
    if (/^https?:\/\//i.test(safeExtUrl)) {
      try { topWin.open(safeExtUrl, '_blank', 'noopener,noreferrer'); } catch (err) { storageWarning('savePhotoToDevice', err); }
      showToast('外链站点限制跨域下载，已为你打开原图链接，请直接长按保存');
    } else {
      showToast('⚠️ 图片链接协议不安全，已拦截外部打开', true);
    }
  }
}

function getRatingMap() {
  const m = new Map();
  for (const r of albState.ratings) m.set(r.id, r);
  return m;
}

function getAllKnownPhotos() {
  const seen = new Set();
  const out = [];
  const add = (p) => {
    if (!p || !p.id || seen.has(p.id)) return;
    seen.add(p.id);
    out.push(p);
  };
  for (const p of (albState.allPhotos || [])) add(p);
  for (const p of (albState.albumPhotos || [])) add(p);
  return out;
}

function getAlbumPhotoCount(albumId) {
  if (!albumId) return 0;
  const sum = albState.albumSummaries instanceof Map ? albState.albumSummaries.get(albumId) : null;
  if (sum && Number.isFinite(Number(sum.count))) return Number(sum.count);
  return getAllKnownPhotos().filter((p) => p.albumId === albumId).length;
}

function getAlbumPhotoById(photoId) {
  if (!photoId) return null;
  if (albState.albumPhotosId === albState.activeAlbumId) {
    const cur = (albState.albumPhotos || []).find((p) => p.id === photoId);
    if (cur) return cur;
  }
  return (albState.allPhotos || []).find((p) => p.id === photoId)
    || (albState.filteredPhotos || []).find((p) => p.id === photoId)
    || null;
}

function getCurrentAlbumPhotos() {
  if (!albState.activeAlbumId) return [];
  if (albState.albumPhotosId === albState.activeAlbumId) return albState.albumPhotos || [];
  return (albState.allPhotos || []).filter((p) => p.albumId === albState.activeAlbumId);
}

function applyAlbumFilters() {
  let list = getCurrentAlbumPhotos();
  if (albState.activeRatingId) {
    list = list.filter((p) => (p.ratingId === 'nsfw' ? 'nsfw' : 'sfw') === albState.activeRatingId);
  }
  if (albState.activeCharName) {
    list = list.filter((p) => p.characterName === albState.activeCharName);
  }
  if (albState.onlyFav) {
    list = list.filter((p) => Boolean(p.favorite));
  }
  if (albState.activeTags.size > 0) {
    list = list.filter((p) => {
      const pTags = new Set((p.tags || []).map((t) => String(t).replace(/^[#\s]+/, '').trim().toLowerCase()));
      for (const want of albState.activeTags) {
        if (!pTags.has(want.toLowerCase())) return false;
      }
      return true;
    });
  }
  const q = albState.searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((p) =>
      String(p.fileName || '').toLowerCase().includes(q)
      || String(p.characterName || '').toLowerCase().includes(q)
      || (Array.isArray(p.tags) && p.tags.some((t) => String(t).toLowerCase().includes(q)))
    );
  }

  const cmpSequential = (a, b, newestFirst) => {
    const hasFA = Number.isFinite(a.floorIndex);
    const hasFB = Number.isFinite(b.floorIndex);
    if (hasFA && hasFB && a.floorIndex !== b.floorIndex) {
      return newestFirst ? (b.floorIndex - a.floorIndex) : (a.floorIndex - b.floorIndex);
    }
    if (hasFA && hasFB && a.floorIndex === b.floorIndex) {
      const sa = Number.isFinite(a.seqIndex) ? a.seqIndex : 0;
      const sb = Number.isFinite(b.seqIndex) ? b.seqIndex : 0;
      if (sa !== sb) return sa - sb; // 同楼层内永远保持 1→2→3 顺读
    }
    return newestFirst ? ((b.createdAt || 0) - (a.createdAt || 0)) : ((a.createdAt || 0) - (b.createdAt || 0));
  };
  if (albState.sortBy === 'oldest') {
    list.sort((a, b) => cmpSequential(a, b, false));
  } else if (albState.sortBy === 'fav') {
    list.sort((a, b) => (Number(Boolean(b.favorite)) - Number(Boolean(a.favorite))) || cmpSequential(a, b, true));
  } else {
    list.sort((a, b) => cmpSequential(a, b, true));
  }
  albState.filteredPhotos = list;
  if (albState.selectedIds && albState.selectedIds.size > 0) {
    const visibleSet = new Set(list.map((p) => p.id));
    for (const sid of Array.from(albState.selectedIds)) {
      if (!visibleSet.has(sid)) albState.selectedIds.delete(sid);
    }
  }
  return list;
}

function renderUploadTagPicker(modal, cfg) {
  const sumEl = modal.querySelector('#tr_alb_up_tag_summary');
  const listEl = modal.querySelector('#tr_alb_up_tag_list');
  if (!sumEl || !listEl) return;

  const allTags = collectAllKnownTags(getLiveCfg(cfg));
  for (const t of Array.from(albState.uploadSelectedTags)) {
    if (!allTags.includes(t)) albState.uploadSelectedTags.delete(t);
  }

  const selArr = Array.from(albState.uploadSelectedTags);
  sumEl.innerHTML = selArr.length > 0
    ? `<span style="color:var(--tr-text);font-weight:600;">已选 ${selArr.length} 个：${selArr.map((t) => `#${albEsc(t)}`).join(' ')}</span><span>▾</span>`
    : `<span>未选择标签（点击展开选择）</span><span>▾</span>`;

  if (allTags.length === 0) {
    listEl.innerHTML = `<span class="tr-muted" style="font-size:11px;">暂无可用标签，可先点击右上角「＋ 标签」新建。</span>`;
    return;
  }

  listEl.innerHTML = [
    ...allTags.map((tg) => {
      const active = albState.uploadSelectedTags.has(tg);
      return `<button type="button" class="tr-alb-chip ${active ? 'active' : ''}" data-up-tag="${albEsc(tg)}">#${albEsc(tg)}</button>`;
    }),
    selArr.length > 0 ? `<button type="button" class="tr-alb-chip" data-up-tag-clear="1">✕ 清空已选</button>` : '',
  ].join('');

  listEl.querySelectorAll('[data-up-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tg = btn.getAttribute('data-up-tag');
      if (albState.uploadSelectedTags.has(tg)) albState.uploadSelectedTags.delete(tg);
      else albState.uploadSelectedTags.add(tg);
      renderUploadTagPicker(modal, getLiveCfg(cfg));
    });
  });
  const clr = listEl.querySelector('[data-up-tag-clear]');
  if (clr) {
    clr.addEventListener('click', () => {
      albState.uploadSelectedTags.clear();
      renderUploadTagPicker(modal, getLiveCfg(cfg));
    });
  }
}

async function renderAlbumTab(modal, cfg, showToast, copyFn) {
  const myTabSeq = ++_albRenderTabSeq;
  if (cfg && typeof cfg === 'object') albState._cfg = cfg;
  const liveCfg = getLiveCfg(cfg);
  if (!albState.eventsBound) {
    bindAlbumEvents(modal, liveCfg, showToast, copyFn);
    albState.eventsBound = true;
  }

  const { cardKey, cardName, rawCardName, hasCard } = getAlbumCurrentCardKey();
  const cardChanged = albState.cardKey !== cardKey;
  albState.cardKey = cardKey;
  albState.cardName = cardName;
  albState.rawCardName = rawCardName;
  albState.hasCard = hasCard;

  if (cardChanged) {
    albState.activeAlbumId = '';
    albState.albumPhotos = [];
    albState.albumPhotosId = '';
    albState.activeRatingId = '';
    albState.activeCharName = '';
    albState.activeTags.clear();
    albState.uploadCharName = '';
    albState.uploadSelectedTags.clear();
    albState.shelfPage = 1;
    albState.page = 1;
    albState.multiSelect = false;
    albState.selectedIds.clear();
    albState.searchQuery = '';
    albState.charSuggestions = [];
    albState._charSugLoadedKey = '';
  }

  // 首次冷打开图库先给出轻量加载态，避免等待 IndexedDB 期间呈现空白/卡顿错觉
  const isColdLoad = typeof _albumMemCache === 'object' && !_albumMemCache.albumsLoaded;
  if (isColdLoad && !albState.activeAlbumId) {
    const shelfGrid = modal.querySelector('#tr_alb_shelf_grid');
    if (shelfGrid && !shelfGrid.querySelector('.tr-alb-cover-card')) {
      shelfGrid.innerHTML = '<div class="tr-muted" style="grid-column:1/-1;text-align:center;padding:28px 10px;">⏳ 正在读取本地图库…</div>';
    }
  }
  if (albState.activeAlbumId && typeof _albumMemCache === 'object' && !_albumMemCache.photosLoaded) {
    const insideGrid = modal.querySelector('#tr_alb_grid');
    if (insideGrid) {
      insideGrid.innerHTML = '<div class="tr-muted" style="grid-column:1/-1;text-align:center;padding:28px 10px;">⏳ 正在读取图库照片…</div>';
    }
  }

  // 2.4.4：只清理 st-chatu8 聊天图写入的整图 data URL（原图/缩略图不动）；
  // 这里等一次旧数据整理完成，避免打开 384 张旧相册时一次读入 GB 级元数据。
  if (typeof albumEnsureLegacyPhotoMetaCleanup === 'function'
    && typeof albumLegacyMetaCleanupNeeded === 'function'
    && albumLegacyMetaCleanupNeeded()) {
    let hintHost = null;
    if (albState.activeAlbumId) {
      hintHost = modal.querySelector('#tr_alb_grid');
    } else {
      const shelfGridForHint = modal.querySelector('#tr_alb_shelf_grid');
      if (shelfGridForHint && !shelfGridForHint.querySelector('.tr-alb-cover-card')) hintHost = shelfGridForHint;
    }
    if (hintHost) {
      hintHost.innerHTML = '<div class="tr-muted tr-alb-cleanup-hint" style="grid-column:1/-1;text-align:center;padding:28px 10px;">⏳ 正在整理旧图库数据（仅首次，请稍候）...</div>';
    }
    const cleanupHint = hintHost ? hintHost.querySelector('.tr-alb-cleanup-hint') : null;
    await albumEnsureLegacyPhotoMetaCleanup((p) => {
      if (cleanupHint) cleanupHint.textContent = `⏳ 正在整理旧图库数据（仅首次） ${p.processed || 0}/${p.total || 0}...`;
    });
    if (myTabSeq !== _albRenderTabSeq || albState.cardKey !== cardKey) return;
  }

  // 性能优化：图库书架只读 albums 与按相册 count 的轻量摘要，首屏不再等待整表照片元数据扫描。
  // 照片元数据在后台分片读取并迁移旧缩略图，完成后自动补全书架封面/容量提示。
  const errorPanel = modal.querySelector('#tr_alb_storage_error');
  let ratings, albums;
  try {
    [ratings, albums] = await Promise.all([albumListRatings(), albumListAll()]);
  } catch (err) {
    if (myTabSeq !== _albRenderTabSeq || albState.cardKey !== cardKey) return;
    storageWarning('读取图库', err);
    if (errorPanel) {
      errorPanel.style.display = 'flex';
      const retry = errorPanel.querySelector('button');
      retry.onclick = async () => {
        retry.disabled = true;
        try { await renderAlbumTab(modal, getLiveCfg(liveCfg), showToast, copyFn); }
        finally { retry.disabled = false; }
      };
    }
    showToast('图库读取失败，请检查浏览器存储权限后重试', true);
    return;
  }
  if (myTabSeq !== _albRenderTabSeq || albState.cardKey !== cardKey) return;
  const openingInside = Boolean(albState.activeAlbumId && albums.some((a) => a.id === albState.activeAlbumId));
  let allPhotos = [];
  let summaries = new Map();
  let albumPhotosForActive = [];
  if (openingInside) {
    const activeId = albState.activeAlbumId;
    try {
      // 关键优化：只查当前相册的轻量元数据，不再为了打开一本相册扫描整个照片库。
      const [sums, photos] = await Promise.all([
        albumGetAlbumSummaries().catch(() => new Map()),
        _albumMemCache.photosLoaded
          ? Promise.resolve((_albumMemCache.photos || []).filter((p) => p && p.albumId === activeId))
          : albumListPhotosByAlbum(activeId),
      ]);
      summaries = sums || new Map();
      albumPhotosForActive = Array.isArray(photos) ? photos : [];
      if (_albumMemCache.photosLoaded) allPhotos = (_albumMemCache.photos || []).slice();
    } catch (err) {
      storageWarning('读取图库照片', err);
      showToast('图库照片读取失败，请稍后重试', true);
      return;
    }
    if (myTabSeq !== _albRenderTabSeq || albState.cardKey !== cardKey) return;
  } else {
    try {
      summaries = await albumGetAlbumSummaries();
    } catch (err) {
      storageWarning('读取图库摘要', err);
    }
    if (myTabSeq !== _albRenderTabSeq || albState.cardKey !== cardKey) return;
    if (_albumMemCache.photosLoaded) {
      try { allPhotos = await albumListAllPhotos(); } catch {}
    }
  }
  if (errorPanel) errorPanel.style.display = 'none';
  albState.ratings = ratings;
  albState.albums = albums;
  albState.albumSummaries = summaries;
  albState.allPhotos = allPhotos;
  albState.albumPhotos = albumPhotosForActive;
  albState.albumPhotosId = openingInside ? albState.activeAlbumId : '';
  if (albState.activeAlbumId && !albState.albums.some((a) => a.id === albState.activeAlbumId)) {
    albState.activeAlbumId = '';
    albState.albumPhotos = [];
    albState.albumPhotosId = '';
  }

  renderAlbumUI(modal, liveCfg, showToast, copyFn);
}

/**
 * 渲染 Level 1：全部图库封面网格（用户自选封面优先；否则取最新图；空图库用默认封面；严格遵循 NSFW 遮罩）
 */
function isCurrentCardAlbum(alb) {
  if (!albState.hasCard) return false;
  const curName = String(albState.rawCardName || '').trim().toLowerCase();
  const albName = String(alb?.name || '').trim().toLowerCase();
  return Boolean(curName && albName && albName === curName);
}

function getSortedFilteredAlbums() {
  const q = albState.shelfSearchQuery.trim().toLowerCase();
  let list = [...albState.albums];
  if (q) {
    list = list.filter((a) =>
      String(a.name || '').toLowerCase().includes(q)
      || String(a.cardName || '').toLowerCase().includes(q)
    );
  }
  const latestTimeMap = new Map();
  const summaries = albState.albumSummaries instanceof Map ? albState.albumSummaries : null;
  for (const a of list) {
    const sum = summaries ? summaries.get(a.id) : null;
    latestTimeMap.set(a.id, Math.max(Number(a.updatedAt || a.createdAt || 0), Number(sum?.latestTime || 0)));
  }
  for (const p of albState.allPhotos) {
    const prev = latestTimeMap.get(p.albumId) || 0;
    const t = Number(p.updatedAt || p.createdAt || 0);
    if (t > prev) latestTimeMap.set(p.albumId, t);
  }
  list.sort((a, b) => {
    const aCur = isCurrentCardAlbum(a);
    const bCur = isCurrentCardAlbum(b);
    if (aCur !== bCur) return aCur ? -1 : 1;
    const ta = latestTimeMap.get(a.id) || 0;
    const tb = latestTimeMap.get(b.id) || 0;
    if (tb !== ta) return tb - ta;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
  });
  return list;
}

function renderAlbumShelf(modal, cfg, showToast, copyFn) {
  const grid = modal.querySelector('#tr_alb_shelf_grid');
  const pager = modal.querySelector('#tr_alb_shelf_pager');
  if (!grid) return;
  const liveCfg = getLiveCfg(cfg);
  const blurNsfw = liveCfg.album?.blurNsfw !== false;

  if (albState.albums.length === 0) {
    grid.innerHTML = '<div class="tr-muted" style="grid-column:1/-1;text-align:center;padding:28px 10px;">还没有任何图库，点击右上角「＋ 新建图库」创建第一本图库吧！</div>';
    if (pager) pager.style.display = 'none';
    return;
  }

  const sorted = getSortedFilteredAlbums();
  if (sorted.length === 0) {
    grid.innerHTML = '<div class="tr-muted" style="grid-column:1/-1;text-align:center;padding:24px 10px;">未找到匹配的图库名称，请更换关键词重试。</div>';
    if (pager) pager.style.display = 'none';
    return;
  }

  const totalPages = Math.max(1, Math.ceil(sorted.length / SHELF_PAGE_SIZE));
  if (albState.shelfPage > totalPages) albState.shelfPage = totalPages;
  const start = (albState.shelfPage - 1) * SHELF_PAGE_SIZE;
  const slice = sorted.slice(start, start + SHELF_PAGE_SIZE);

  albRevokeThumbs();
  const photosByAlbum = new Map();
  for (let i = 0; i < albState.allPhotos.length; i++) {
    const p = albState.allPhotos[i];
    if (!p || !p.albumId) continue;
    let arr = photosByAlbum.get(p.albumId);
    if (!arr) {
      arr = [];
      photosByAlbum.set(p.albumId, arr);
    }
    arr.push(p);
  }
  const lazyCoverIds = [];
  const summaries = albState.albumSummaries instanceof Map ? albState.albumSummaries : new Map();
  grid.innerHTML = slice.map((alb) => {
    const photos = photosByAlbum.get(alb.id) || [];
    const sum = summaries.get(alb.id) || null;
    const photoCount = photos.length > 0 ? photos.length : Number(sum?.count || 0);
    const isCur = isCurrentCardAlbum(alb);
    let coverPhoto = alb.coverPhotoId ? photos.find((p) => p.id === alb.coverPhotoId) : null;
    if (!coverPhoto && photos.length > 0) {
      let latest = photos[0];
      for (let pi = 1; pi < photos.length; pi++) {
        if ((photos[pi].createdAt || 0) > (latest.createdAt || 0)) latest = photos[pi];
      }
      coverPhoto = latest;
    }
    if (!coverPhoto && sum?.coverPhoto) coverPhoto = sum.coverPhoto;

    const leftBadge = isCur
      ? '<span class="tr-alb-badge tr-alb-cur-badge">当前卡</span>'
      : '<span></span>';
    const rightBadge = (coverPhoto && coverPhoto.ratingId === 'nsfw')
      ? '<span class="tr-alb-badge nsfw">18+</span>'
      : '<span></span>';

    let mediaHtml = `
      <div class="tr-alb-cover-placeholder">
        <span class="ico">🖼️</span>
        <span>默认封面 · 暂无图片</span>
      </div>
      ${isCur ? `<div class="tr-alb-tile-top">${leftBadge}<span></span></div>` : ''}`;

    if (coverPhoto) {
      const isNsfw = coverPhoto.ratingId === 'nsfw';
      const shouldBlur = blurNsfw && isNsfw;
      const isLocalBacked = coverPhoto.sourceType === 'local' || coverPhoto.sourceType === 'chat';
      let src = coverPhoto.url || '';
      const cachedHdCover = albGetCachedCoverUrl(coverPhoto);
      let needLazyCover = false;
      if (cachedHdCover) {
        src = cachedHdCover;
      } else if (isLocalBacked) {
        const cachedThumb = albGetCachedThumbUrl(coverPhoto);
        src = cachedThumb || '';
        lazyCoverIds.push(coverPhoto.id);
        needLazyCover = true;
      }
      mediaHtml = `
        <img class="tr-alb-thumb ${shouldBlur ? 'blurred' : ''}" ${needLazyCover ? `data-lazy-cover-id="${albEsc(coverPhoto.id)}"` : ''} ${needLazyCover && !isLocalBacked && albumSafeFallbackUrl(coverPhoto.url) ? `data-fallback-src="${albEsc(albumSafeFallbackUrl(coverPhoto.url))}"` : ''} src="${albEsc(src)}" loading="lazy" decoding="async" alt="${albEsc(alb.name)}" />
        ${shouldBlur ? '<div class="tr-alb-nsfw-veil">🔞</div>' : ''}
        ${(isCur || isNsfw) ? `<div class="tr-alb-tile-top">${leftBadge}${rightBadge}</div>` : ''}`;
    }

    return `
      <div class="tr-alb-cover-card" data-open-alb="${albEsc(alb.id)}">
        <div class="tr-alb-cover-media" ${isCur ? 'style="border-color:var(--tr-accent);box-shadow:0 0 0 1px var(--tr-accent),0 5px 14px rgba(40,84,70,0.22);"' : ''}>${mediaHtml}</div>
        <div class="tr-alb-cover-foot">
          <div class="tr-alb-cover-meta">
            <span class="tr-alb-cover-name" title="${albEsc(alb.name)}">${albEsc(alb.name)}</span>
            <span class="tr-alb-cover-sub">${photoCount} 张图片</span>
          </div>
          <button type="button" class="tr-alb-more-btn" data-shelf-del="${albEsc(alb.id)}" title="图库操作（删除）">⋯</button>
        </div>
      </div>`;
  }).join('');

  if (lazyCoverIds.length > 0) hydrateVisibleAlbumCovers(grid, lazyCoverIds);

  grid.querySelectorAll('[data-open-alb]').forEach((card) => {
    card.addEventListener('click', () => {
      const aid = card.getAttribute('data-open-alb');
      if (!aid) return;
      albState.activeAlbumId = aid;
      albState.activeRatingId = '';
      albState.activeCharName = '';
      albState.activeTags.clear();
      albState.onlyFav = false;
      albState.searchQuery = '';
      albState.page = 1;
      albState.multiSelect = false;
      albState.selectedIds.clear();
      const sInp = modal.querySelector('#tr_alb_search');
      if (sInp) sInp.value = '';
      // 进入相册必须走带照片加载等待的路径，不能在照片元数据还没加载完时直接渲染空列表
      renderAlbumTab(modal, getLiveCfg(liveCfg), showToast, copyFn);
    });
  });

  grid.querySelectorAll('[data-shelf-del]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const aid = btn.getAttribute('data-shelf-del');
      const target = albState.albums.find((x) => x.id === aid);
      if (target) confirmDeleteAlbum(modal, getLiveCfg(liveCfg), target, showToast, copyFn);
    });
  });

  if (pager) {
    if (totalPages <= 1) {
      pager.style.display = 'none';
    } else {
      pager.style.display = 'flex';
      pager.innerHTML = `
        <button id="tr_alb_sh_prev" class="tr-btn xs sec" type="button" ${albState.shelfPage <= 1 ? 'disabled' : ''}>‹ 上一页</button>
        <span class="tr-muted">第 ${albState.shelfPage} / ${totalPages} 页（共 ${sorted.length} 本图库）</span>
        <button id="tr_alb_sh_next" class="tr-btn xs sec" type="button" ${albState.shelfPage >= totalPages ? 'disabled' : ''}>下一页 ›</button>
      `;
      pager.querySelector('#tr_alb_sh_prev')?.addEventListener('click', () => {
        if (albState.shelfPage > 1) { albState.shelfPage--; renderAlbumShelf(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
      pager.querySelector('#tr_alb_sh_next')?.addEventListener('click', () => {
        if (albState.shelfPage < totalPages) { albState.shelfPage++; renderAlbumShelf(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
    }
  }
}

function maybeNotifyAlbumArchive(totalCount, totalBytes, showToast) {
  try {
    const gb = Number(totalBytes) || 0;
    const mb = gb / 1048576;
    const thresholds = [
      { key: 'count:500', hit: totalCount >= 500 },
      { key: 'count:1000', hit: totalCount >= 1000 },
      { key: 'count:3000', hit: totalCount >= 3000 },
      { key: 'count:10000', hit: totalCount >= 10000 },
      { key: 'size:500', hit: mb >= 500 },
      { key: 'size:1024', hit: mb >= 1024 },
      { key: 'size:2048', hit: mb >= 2048 },
      { key: 'size:4096', hit: mb >= 4096 },
      { key: 'size:8192', hit: mb >= 8192 },
    ];
    const crossed = thresholds.filter((t) => t.hit);
    if (crossed.length === 0) return;
    const hitKey = crossed[crossed.length - 1].key;
    const ls = (typeof getTopWin === 'function' ? getTopWin()?.localStorage : null) || (typeof localStorage !== 'undefined' ? localStorage : null);
    const storeKey = 'st_moka_album_archive_remind_v1';
    let lastKey = '';
    try { lastKey = String(JSON.parse(ls?.getItem(storeKey) || '{}')?.key || ''); } catch {}
    if (lastKey === hitKey) return;
    try { ls?.setItem(storeKey, JSON.stringify({ key: hitKey, ts: Date.now() })); } catch {}
    if (typeof showToast === 'function') {
      showToast(`📦 图库已保存 ${totalCount} 张 / 约 ${mb.toFixed(1)} MB，建议进入图库后批量保存到本地备份；不会自动删除任何图片。`, false, { duration: 6500 });
    }
  } catch {}
}

function renderAlbumUI(modal, cfg, showToast, copyFn) {
  const liveCfg = getLiveCfg(cfg);
  if (liveCfg?.albumSortBy && !albState._sortSyncedFromCfg) {
    albState._sortSyncedFromCfg = true;
    albState.sortBy = liveCfg.albumSortBy;
    const sEl = modal.querySelector('#tr_alb_sort');
    if (sEl) sEl.value = albState.sortBy;
  }
  const shelfHead = modal.querySelector('#tr_alb_shelf_head');
  const shelfCard = modal.querySelector('#tr_alb_shelf_card');
  const insideHead = modal.querySelector('#tr_alb_inside_head');
  const insideBody = modal.querySelector('#tr_alb_inside_body');
  const blurNsfw = liveCfg.album?.blurNsfw !== false;

  const isInside = Boolean(albState.activeAlbumId);
  if (shelfHead) shelfHead.style.display = isInside ? 'none' : 'flex';
  if (shelfCard) shelfCard.style.display = isInside ? 'none' : 'flex';
  if (insideHead) insideHead.style.display = isInside ? 'flex' : 'none';
  if (insideBody) insideBody.style.display = isInside ? 'flex' : 'none';

  const shelfBlur = modal.querySelector('#tr_alb_shelf_blur');
  if (shelfBlur) shelfBlur.checked = blurNsfw;

  // ========== Level 1：全部图库封面视图 ==========
  if (!isInside) {
    const statEl = modal.querySelector('#tr_alb_storage_stat');
    const summaries = albState.albumSummaries instanceof Map ? albState.albumSummaries : new Map();
    let totalCount = 0;
    let totalBytes = 0;
    let haveSummaryCount = false;
    for (const a of albState.albums) {
      const sum = summaries.get(a.id);
      if (sum) {
        haveSummaryCount = true;
        totalCount += Number(sum.count) || 0;
        totalBytes += Number(sum.totalBytes) || 0;
      }
    }
    if (!haveSummaryCount) {
      totalCount = albState.allPhotos.length;
      totalBytes = albState.allPhotos.reduce((acc, p) => acc + (Number(p.sizeBytes) || 0), 0);
    } else if (totalBytes === 0 && albState.allPhotos.length > 0) {
      totalBytes = albState.allPhotos.reduce((acc, p) => acc + (Number(p.sizeBytes) || 0), 0);
    }
    const mbStr = (totalBytes / 1048576).toFixed(1);
    if (statEl) statEl.textContent = `共 ${albState.albums.length} 本图库 · ${totalCount} 张图 · 本地占用约 ${mbStr} MB`;
    maybeNotifyAlbumArchive(totalCount, totalBytes, showToast);
    renderAlbumShelf(modal, liveCfg, showToast, copyFn);
    return;
  }

  // ========== Level 2：单本图库内视图（隐藏其他图库） ==========
  const curAlbum = albState.albums.find((a) => a.id === albState.activeAlbumId);
  if (!curAlbum) {
    albState.activeAlbumId = '';
    renderAlbumUI(modal, liveCfg, showToast, copyFn);
    return;
  }

  const albumPhotos = getCurrentAlbumPhotos();
  const albumBytes = albumPhotos.reduce((acc, p) => acc + (Number(p.sizeBytes) || 0), 0);
  const insideTitle = modal.querySelector('#tr_alb_inside_title');
  const insideStat = modal.querySelector('#tr_alb_inside_stat');
  if (insideTitle) insideTitle.textContent = `📁 ${curAlbum.name}`;
  if (insideStat) insideStat.textContent = `本图库共 ${albumPhotos.length} 张图 · 约 ${(albumBytes / 1048576).toFixed(1)} MB`;
  maybeNotifyAlbumArchive(albState.allPhotos.length, albState.allPhotos.reduce((acc, p) => acc + (Number(p.sizeBytes) || 0), 0), showToast);

  const blurChk = modal.querySelector('#tr_alb_blur_nsfw');
  const favChk = modal.querySelector('#tr_alb_only_fav');
  const multiBtn = modal.querySelector('#tr_alb_multi_btn');
  const batchBar = modal.querySelector('#tr_alb_batch_bar');

  if (blurChk) blurChk.checked = blurNsfw;
  if (favChk) favChk.checked = albState.onlyFav;
  if (multiBtn) multiBtn.textContent = albState.multiSelect ? '✕ 退出多选' : '☑️ 多选';
  if (batchBar) {
    batchBar.style.display = albState.multiSelect ? 'flex' : 'none';
    const cntEl = modal.querySelector('#tr_alb_batch_cnt');
    if (cntEl) cntEl.textContent = `已选 ${albState.selectedIds.size} 张`;
  }

  // 上传面板默认指向当前打开的图库
  const upAlbSel = modal.querySelector('#tr_alb_up_album');
  if (upAlbSel) {
    upAlbSel.innerHTML = albState.albums.map((a) => `<option value="${albEsc(a.id)}">${albEsc(a.name)}</option>`).join('');
    upAlbSel.value = curAlbum.id;
  }
  const upRateSel = modal.querySelector('#tr_alb_up_rating');
  if (upRateSel) {
    const prev = upRateSel.value;
    upRateSel.innerHTML = albState.ratings.map((r) => `<option value="${albEsc(r.id)}">${r.isNsfw ? '🔞 ' : '🟢 '}${albEsc(r.name)}</option>`).join('');
    if (prev && albState.ratings.some((r) => r.id === prev)) upRateSel.value = prev;
  }
  renderUploadTagPicker(modal, liveCfg);

  // 分级筛选条
  const rateBar = modal.querySelector('#tr_alb_rating_bar');
  if (rateBar) {
    rateBar.innerHTML = [
      `<button type="button" class="tr-alb-chip ${!albState.activeRatingId ? 'active' : ''}" data-rate-id="">全部分级</button>`,
      ...albState.ratings.map((r) => {
        const active = albState.activeRatingId === r.id;
        return `<button type="button" class="tr-alb-chip ${active ? 'active' : ''}" data-rate-id="${albEsc(r.id)}">${r.isNsfw ? '🔞 ' : '🟢 '}${albEsc(r.name)}</button>`;
      }),
    ].join('');
    rateBar.querySelectorAll('[data-rate-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        albState.activeRatingId = btn.getAttribute('data-rate-id') || '';
        albState.page = 1;
        renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn);
      });
    });
  }

  // 本图库角色名索引条（已停用隐藏）
  const charBar = modal.querySelector('#tr_alb_char_bar');
  if (charBar) charBar.style.display = 'none';

  // 标签快捷胶囊
  const tagBar = modal.querySelector('#tr_alb_tag_bar');
  if (tagBar) {
    const tagCounts = new Map();
    const customTags = Array.isArray(liveCfg.album?.customTags) ? liveCfg.album.customTags : [];
    for (const ct of customTags) {
      const clean = String(ct || '').replace(/^[#\s]+/, '').trim();
      if (clean) tagCounts.set(clean, 0);
    }
    for (const p of albumPhotos) {
      for (const rawT of (p.tags || [])) {
        const t = String(rawT || '').replace(/^[#\s]+/, '').trim();
        if (t) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const topTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 24);
    tagBar.style.display = 'flex';
    tagBar.innerHTML = [
      `<span class="tr-muted" style="font-size:11px;align-self:center;">标签：</span>`,
      ...topTags.map(([tg, cnt]) =>
        `<button type="button" class="tr-alb-chip ${albState.activeTags.has(tg) ? 'active' : ''}" data-tag-val="${albEsc(tg)}">#${albEsc(tg)} (${cnt})</button>`
      ),
      albState.activeTags.size > 0 ? `<button type="button" class="tr-alb-chip" data-tag-clear="1">✕ 取消筛选</button>` : '',
      `<button type="button" class="tr-alb-chip" data-tag-manage="1">⚙️ 管理/删标签</button>`,
    ].join('');
    tagBar.querySelectorAll('[data-tag-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tg = btn.getAttribute('data-tag-val');
        if (albState.activeTags.has(tg)) albState.activeTags.delete(tg);
        else albState.activeTags.add(tg);
        albState.page = 1;
        renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn);
      });
    });
    const clr = tagBar.querySelector('[data-tag-clear]');
    if (clr) {
      clr.addEventListener('click', () => {
        albState.activeTags.clear();
        albState.page = 1;
        renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn);
      });
    }
    const mgr = tagBar.querySelector('[data-tag-manage]');
    if (mgr) {
      mgr.addEventListener('click', () => openAddTagDialog(modal, getLiveCfg(liveCfg), showToast, copyFn));
    }
  }

  // 渲染本图库图片网格
  applyAlbumFilters();
  albRevokeThumbs();
  const grid = modal.querySelector('#tr_alb_grid');
  const pager = modal.querySelector('#tr_alb_pager');
  if (!grid) return;

  if (albState.filteredPhotos.length === 0) {
    grid.innerHTML = '<div class="tr-muted" style="grid-column:1/-1;text-align:center;padding:24px 10px;">本图库当前条件下暂无图片（展开上方「📤 批量上传图片」即可添加）。</div>';
    if (pager) pager.style.display = 'none';
    return;
  }

  const totalPages = Math.max(1, Math.ceil(albState.filteredPhotos.length / ALBUM_PAGE_SIZE));
  if (albState.page > totalPages) albState.page = totalPages;
  const start = (albState.page - 1) * ALBUM_PAGE_SIZE;
  const slice = albState.filteredPhotos.slice(start, start + ALBUM_PAGE_SIZE);
  const rMap = getRatingMap();

  const lazyGridIds = [];
  grid.innerHTML = slice.map((p, idx) => {
    const absIdx = start + idx;
    const isNsfw = p.ratingId === 'nsfw';
    const rate = rMap.get(isNsfw ? 'nsfw' : 'sfw') || { name: isNsfw ? 'NSFW' : 'SFW', isNsfw };
    const shouldBlur = blurNsfw && rate.isNsfw;
    const isLocalBacked = p.sourceType === 'local' || p.sourceType === 'chat';
    let src = p.url || '';
    const cachedSrc = albGetCachedThumbUrl(p);
    let needLazyThumb = false;
    if (cachedSrc) {
      src = cachedSrc;
    } else if (isLocalBacked && (p.hasSplitThumb || !src)) {
      lazyGridIds.push(p.id);
      needLazyThumb = true;
      src = '';
    }
    const isSel = albState.selectedIds.has(p.id);
    const isCover = curAlbum.coverPhotoId === p.id;
    return `
      <div class="tr-alb-tile ${isSel ? 'selected' : ''}" data-photo-id="${albEsc(p.id)}" data-abs-idx="${absIdx}">
        <img class="tr-alb-thumb ${shouldBlur ? 'blurred' : ''}" ${needLazyThumb ? `data-lazy-thumb-id="${albEsc(p.id)}"` : ''} ${needLazyThumb && !isLocalBacked && albumSafeFallbackUrl(p.url) ? `data-fallback-src="${albEsc(albumSafeFallbackUrl(p.url))}"` : ''} src="${albEsc(src)}" loading="lazy" decoding="async" alt="${albEsc(p.fileName)}" />
        ${shouldBlur ? '<div class="tr-alb-nsfw-veil">🔞</div>' : ''}
        ${(rate.isNsfw || p.favorite) ? `<div class="tr-alb-tile-top">
          <span></span>
          <div style="display:flex;align-items:center;gap:4px;">
            ${p.favorite ? '<span class="tr-alb-fav-dot">⭐</span>' : ''}
            ${rate.isNsfw ? '<span class="tr-alb-badge nsfw">18+</span>' : ''}
          </div>
        </div>` : ''}
        ${isCover ? '<span class="tr-alb-cover-dot">封面</span>' : ''}
        ${albState.multiSelect ? `<div class="tr-alb-sel-mark">${isSel ? '☑' : '☐'}</div>` : ''}
        ${p.characterName ? `<div class="tr-alb-tile-char">${albEsc(p.characterName)}</div>` : ''}
      </div>`;
  }).join('');

  if (lazyGridIds.length > 0) hydrateVisibleAlbumThumbs(grid, lazyGridIds);

  grid.querySelectorAll('.tr-alb-tile').forEach((tile) => {
    const pid = tile.getAttribute('data-photo-id');
    const absIdx = Number(tile.getAttribute('data-abs-idx'));
    let pressTimer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;

    const clearPress = () => {
      if (pressTimer) { albClearManagedTimeout(pressTimer); pressTimer = null; }
    };

    tile.addEventListener('pointerdown', (ev) => {
      longPressed = false;
      startX = ev.clientX;
      startY = ev.clientY;
      clearPress();
      pressTimer = albSetManagedTimeout(() => {
        longPressed = true;
        openPhotoActionSheet(modal, pid);
      }, 480);
    });
    tile.addEventListener('pointermove', (ev) => {
      if (!pressTimer) return;
      if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) {
        clearPress();
      }
    });
    tile.addEventListener('pointerup', clearPress);
    tile.addEventListener('pointercancel', clearPress);
    tile.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      clearPress();
      openPhotoActionSheet(modal, pid);
    });
    tile.addEventListener('click', () => {
      if (longPressed) { longPressed = false; return; }
      if (albState.multiSelect) {
        if (albState.selectedIds.has(pid)) albState.selectedIds.delete(pid);
        else albState.selectedIds.add(pid);
        renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn);
        return;
      }
      openLightbox(modal, absIdx);
    });
  });

  const jumpBtn = modal.querySelector('#tr_alb_jump_latest');
  if (jumpBtn) jumpBtn.style.display = (albState.sortBy === 'oldest' && totalPages > 1) ? '' : 'none';
  const resumeBtn = modal.querySelector('#tr_alb_resume_btn');
  if (resumeBtn) {
    const rec = getLiveCfg(liveCfg)?.albumLastRead?.[albState.activeAlbumId];
    const hasRec = Boolean(rec && albState.filteredPhotos.some((p) => p.id === rec.photoId));
    resumeBtn.style.display = hasRec ? '' : 'none';
  }

  if (pager) {
    if (totalPages <= 1) {
      pager.style.display = 'none';
    } else {
      pager.style.display = 'flex';
      pager.innerHTML = `
        <button id="tr_alb_pg_first" class="tr-btn xs sec" type="button" ${albState.page <= 1 ? 'disabled' : ''}>⏮</button>
        <button id="tr_alb_pg_prev" class="tr-btn xs sec" type="button" ${albState.page <= 1 ? 'disabled' : ''}>‹ 上一页</button>
        <span class="tr-muted">第 ${albState.page} / ${totalPages} 页（共 ${albState.filteredPhotos.length} 张）</span>
        <button id="tr_alb_pg_next" class="tr-btn xs sec" type="button" ${albState.page >= totalPages ? 'disabled' : ''}>下一页 ›</button>
        <button id="tr_alb_pg_last" class="tr-btn xs sec" type="button" ${albState.page >= totalPages ? 'disabled' : ''}>⏭</button>
      `;
      pager.querySelector('#tr_alb_pg_first')?.addEventListener('click', () => {
        if (albState.page > 1) { albState.page = 1; renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
      pager.querySelector('#tr_alb_pg_prev')?.addEventListener('click', () => {
        if (albState.page > 1) { albState.page--; renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
      pager.querySelector('#tr_alb_pg_next')?.addEventListener('click', () => {
        if (albState.page < totalPages) { albState.page++; renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
      pager.querySelector('#tr_alb_pg_last')?.addEventListener('click', () => {
        if (albState.page < totalPages) { albState.page = totalPages; renderAlbumUI(modal, getLiveCfg(liveCfg), showToast, copyFn); }
      });
    }
  }
}

function openPhotoActionSheet(modal, photoId) {
  const photo = getAlbumPhotoById(photoId);
  if (!photo) return;
  albState.sheetPhotoId = photoId;
  const isNsfw = photo.ratingId === 'nsfw';
  const titleEl = modal.querySelector('#tr_alb_sheet_title');
  const metaEl = modal.querySelector('#tr_alb_sheet_meta');
  const rateBtn = modal.querySelector('#tr_alb_act_rate');
  if (titleEl) titleEl.textContent = `🖼️ ${photo.fileName || '图片操作'}`;
  if (metaEl) {
    const tagTxt = (photo.tags || []).length > 0 ? photo.tags.map((t) => `#${t}`).join(' ') : '无标签';
    metaEl.textContent = `分级：${isNsfw ? 'NSFW' : 'SFW'} · ${tagTxt}`;
  }
  if (rateBtn) {
    rateBtn.textContent = isNsfw ? '🟢 移至 SFW（取消遮罩）' : '🔞 移至 NSFW（开启遮罩）';
  }
  modal.querySelector('#tr_alb_sheet_mask').classList.add('open');
}

function albLbEl(modal, id) {
  return modal?.querySelector?.('#' + id) || getTopWin().document.getElementById(id);
}

function mountLightboxToBackdrop(modal) {
  try {
    if (!modal) return;
    for (const sid of ['tr_alb_lb_mask', 'tr_alb_collect_mask', 'tr_alb_export_mask', 'tr_alb_sheet_mask', 'tr_alb_picker_mask']) {
      const subEl = modal.querySelector('#' + sid) || getTopWin().document.getElementById(sid);
      if (subEl && subEl.parentElement !== modal) {
        Array.from(modal.children || []).forEach((ch) => {
          if (ch !== subEl && ch.id === sid) ch.remove();
        });
        modal.appendChild(subEl);
      }
    }
  } catch {}
}

async function openLightbox(modal, idx) {
  mountLightboxToBackdrop(modal);
  if (albState.filteredPhotos.length === 0) return;
  const total = albState.filteredPhotos.length;
  albState.lightboxIdx = ((idx % total) + total) % total;
  albState.lightboxZoomed = false;
  albLbEl(modal, 'tr_alb_lb_mask').classList.add('open');
  await renderLightboxFrame(modal);
}

async function renderLightboxFrame(modal) {
  const total = albState.filteredPhotos.length;
  if (total === 0 || albState.lightboxIdx < 0) return;
  const photo = albState.filteredPhotos[albState.lightboxIdx];
  if (!photo) return;

  try {
    if (albState.activeAlbumId) {
      const framePage = Math.floor(albState.lightboxIdx / ALBUM_PAGE_SIZE) + 1;
      const lastReadRec = {
        photoId: photo.id,
        page: framePage || albState.page || 1,
        updatedAt: Date.now(),
      };
      if (typeof updateConfig === 'function') {
        const updatedCfg = updateConfig((draft) => {
          if (!draft.albumLastRead || typeof draft.albumLastRead !== 'object') draft.albumLastRead = {};
          draft.albumLastRead[albState.activeAlbumId] = lastReadRec;
        }, { fieldGroup: 'album' });
        if (updatedCfg && typeof updatedCfg === 'object') albState._cfg = updatedCfg;
      } else {
        const activeCfg = getLiveCfg();
        if (activeCfg && typeof activeCfg === 'object') {
          activeCfg.albumLastRead = activeCfg.albumLastRead || {};
          activeCfg.albumLastRead[albState.activeAlbumId] = lastReadRec;
          albState._cfg = activeCfg;
          if (typeof saveConfig === 'function') saveConfig(activeCfg);
        }
      }
    }
  } catch {}

  const imgEl = albLbEl(modal, 'tr_alb_lb_img');
  const cntEl = albLbEl(modal, 'tr_alb_lb_counter');
  const infoEl = albLbEl(modal, 'tr_alb_lb_info');
  const tagsEl = albLbEl(modal, 'tr_alb_lb_tags');
  const promptBtn = albLbEl(modal, 'tr_alb_lb_prompt_btn');

  albState.lbScale = 1;
  albState.lbTx = 0;
  albState.lbTy = 0;
  imgEl.classList.remove('zoomed');
  imgEl.style.transformOrigin = 'center center';
  imgEl.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
  if (cntEl) cntEl.textContent = `${albState.lightboxIdx + 1} / ${total}`;
  const rateName = photo.ratingId === 'nsfw' ? 'NSFW' : 'SFW';
  if (infoEl) {
    infoEl.textContent = `[${rateName}] ${photo.fileName || ''}`;
  }
  if (tagsEl) {
    tagsEl.textContent = (photo.tags || []).length > 0 ? photo.tags.map((t) => `#${t}`).join(' ') : '暂无标签';
  }
  if (promptBtn) {
    promptBtn.style.display = photo.prompt ? 'inline-flex' : 'none';
  }

  const myLbSeq = ++_albLbRenderSeq;
  albRevokeFull();
  if (photo.sourceType === 'local' || photo.sourceType === 'chat') {
    const blob = await albumGetPhotoFullBlob(photo.id);
    const lbMaskNow = albLbEl(modal, 'tr_alb_lb_mask');
    if (myLbSeq !== _albLbRenderSeq || (lbMaskNow && !lbMaskNow.classList.contains('open'))) return;
    albRevokeFull();
    if (blob) {
      albFullUrl = URL.createObjectURL(blob);
      imgEl.src = albFullUrl;
    } else if (photo.thumbBlob) {
      albFullUrl = URL.createObjectURL(photo.thumbBlob);
      imgEl.src = albFullUrl;
    } else {
      imgEl.src = (typeof isSafeAlbumImageUrl === 'function' ? isSafeAlbumImageUrl(photo.url) : /^https?:\/\//i.test(String(photo.url || ''))) ? photo.url : '';
    }
  } else {
    imgEl.src = (typeof isSafeAlbumImageUrl === 'function' ? isSafeAlbumImageUrl(photo.url) : /^https?:\/\//i.test(String(photo.url || ''))) ? photo.url : '';
  }
}

function openTouchAlbumSelector(modal, title, currentAlbumId, onSelect) {
  if (albState.albums.length === 0) return;
  const itemsHtml = albState.albums.map((a) => {
    const cnt = getAlbumPhotoCount(a.id);
    const isCur = a.id === currentAlbumId;
    return `<button type="button" class="tr-alb-pick-btn ${isCur ? 'active' : ''}" data-pk-alb="${albEsc(a.id)}"><span>📁 ${albEsc(a.name)}${isCur ? '（当前）' : ''}</span><span class="tr-muted">${cnt} 张</span></button>`;
  }).join('');

  const pk = openTouchPicker(
    modal,
    title,
    `<div style="display:flex;flex-direction:column;gap:6px;">${itemsHtml}</div>`,
    `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button>`,
  );
  pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
  pk.body.querySelectorAll('[data-pk-alb]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const aid = btn.getAttribute('data-pk-alb');
      const target = albState.albums.find((x) => x.id === aid);
      pk.close();
      if (target) await onSelect(target);
    });
  });
}

function openTouchTagAndCharEditor(modal, cfg, opts) {
  const { title, showChar = true, initChar = '', initTags = [], onConfirm } = opts || {};
  let selectedChar = String(initChar || '').trim();
  const selectedTags = new Set((initTags || []).map((t) => String(t).replace(/^[#\s]+/, '').trim()).filter(Boolean));

  const renderBody = (pk) => {
    const chars = collectAllKnownChars(selectedChar);
    const allTags = Array.from(new Set([...collectAllKnownTags(getLiveCfg(cfg)), ...Array.from(selectedTags)]));

    const charSection = showChar ? `
      <div class="tr-label">归属角色名（触摸单选，来自世界书角色条目）
        <div class="tr-alb-chip-bar tr-alb-scroll-box" id="tr_alb_ed_chars">
          <button type="button" class="tr-alb-chip ${!selectedChar ? 'active' : ''}" data-ed-char="">不选（留空）</button>
          ${chars.map((cn) => `<button type="button" class="tr-alb-chip ${selectedChar === cn ? 'active' : ''}" data-ed-char="${albEsc(cn)}">👤 ${albEsc(cn)}</button>`).join('')}
        </div>
      </div>
    ` : '';

    const tagSection = `
      <div class="tr-label">图片标签（触摸多选）
        <div class="tr-alb-chip-bar tr-alb-scroll-box" id="tr_alb_ed_tags">
          ${allTags.length === 0
            ? '<span class="tr-muted" style="font-size:11px;">暂无已有标签，可在下方新建</span>'
            : allTags.map((tg) => `<button type="button" class="tr-alb-chip ${selectedTags.has(tg) ? 'active' : ''}" data-ed-tag="${albEsc(tg)}">#${albEsc(tg)}</button>`).join('')}
        </div>
        <div class="tr-row" style="gap:6px;margin-top:6px;flex-wrap:nowrap;">
          <input id="tr_alb_ed_newtag" class="tr-input" type="text" placeholder="新增标签（可选，逗号分隔）" style="flex:1;padding:6px 8px;font-size:12px;" />
          <button id="tr_alb_ed_addtag" class="tr-btn xs sec" type="button">＋ 添加</button>
        </div>
      </div>
    `;

    pk.body.innerHTML = `${charSection}${tagSection}`;

    pk.body.querySelectorAll('[data-ed-char]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedChar = btn.getAttribute('data-ed-char') || '';
        renderBody(pk);
      });
    });
    pk.body.querySelectorAll('[data-ed-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tg = btn.getAttribute('data-ed-tag');
        if (selectedTags.has(tg)) selectedTags.delete(tg);
        else selectedTags.add(tg);
        renderBody(pk);
      });
    });
    const doAddNewTag = () => {
      const inp = pk.body.querySelector('#tr_alb_ed_newtag');
      const added = String(inp?.value || '').split(/[,，\s]+/).map((s) => s.replace(/^[#\s]+/, '').trim()).filter(Boolean);
      if (added.length === 0) {
        if (inp) { inp.focus(); inp.placeholder = '请先输入标签名再点添加'; }
        return;
      }
      if (typeof updateConfig === 'function') {
        cfg = updateConfig((draft) => {
          if (!draft.album || typeof draft.album !== 'object') draft.album = { blurNsfw: true, customTags: [] };
          if (!Array.isArray(draft.album.customTags)) draft.album.customTags = [];
          draft.album.customTags = Array.from(new Set([...draft.album.customTags, ...added]));
        }, { fieldGroup: 'album' });
        if (albState) albState._cfg = cfg;
      } else {
        const liveCfg = getLiveCfg(cfg);
        if (!liveCfg.album) liveCfg.album = { blurNsfw: true, customTags: [] };
        if (!Array.isArray(liveCfg.album.customTags)) liveCfg.album.customTags = [];
        liveCfg.album.customTags = Array.from(new Set([...liveCfg.album.customTags, ...added]));
        cfg = liveCfg;
        if (albState) albState._cfg = cfg;
        saveConfig(cfg);
      }
      for (const t of added) selectedTags.add(t);
      renderBody(pk);
    };
    pk.body.querySelector('#tr_alb_ed_addtag')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      doAddNewTag();
    });
    pk.body.querySelector('#tr_alb_ed_newtag')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doAddNewTag(); }
    });
  };

  const pk = openTouchPicker(
    modal,
    title,
    '',
    `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button><button id="tr_alb_pk_ok" class="tr-btn sm" type="button">✅ 确定保存</button>`,
  );
  renderBody(pk);
  if (showChar && albState._charSugLoadedKey !== albState.cardKey && typeof albumGetCharNameSuggestions === 'function') {
    const reqCardKey = albState.cardKey;
    albumGetCharNameSuggestions().then((list) => {
      if (albState.cardKey !== reqCardKey) return;
      albState.charSuggestions = list;
      albState._charSugLoadedKey = reqCardKey;
      if (pk.body && pk.body.isConnected) renderBody(pk);
    }).catch(() => {});
  }
  pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
  pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', async () => {
    const inp = pk.body.querySelector('#tr_alb_ed_newtag');
    const extra = String(inp?.value || '').split(/[,，\s]+/).map((s) => s.replace(/^[#\s]+/, '').trim()).filter(Boolean);
    if (extra.length > 0) {
      if (typeof updateConfig === 'function') {
        cfg = updateConfig((draft) => {
          if (!draft.album || typeof draft.album !== 'object') draft.album = { blurNsfw: true, customTags: [] };
          if (!Array.isArray(draft.album.customTags)) draft.album.customTags = [];
          draft.album.customTags = Array.from(new Set([...draft.album.customTags, ...extra]));
        }, { fieldGroup: 'album' });
        if (albState) albState._cfg = cfg;
      } else {
        const liveCfg = getLiveCfg(cfg);
        if (!liveCfg.album) liveCfg.album = { blurNsfw: true, customTags: [] };
        if (!Array.isArray(liveCfg.album.customTags)) liveCfg.album.customTags = [];
        liveCfg.album.customTags = Array.from(new Set([...liveCfg.album.customTags, ...extra]));
        cfg = liveCfg;
        if (albState) albState._cfg = cfg;
        saveConfig(cfg);
      }
      for (const t of extra) selectedTags.add(t);
    }
    pk.close();
    await onConfirm({ characterName: selectedChar, tags: Array.from(selectedTags).slice(0, 16) });
  });
}

function bindAlbumEvents(modal, cfg, showToast, copyFn) {
  // 通用触摸选择弹窗关闭
  const closePicker = () => modal.querySelector('#tr_alb_picker_mask').classList.remove('open');
  modal.querySelector('#tr_alb_pk_close').addEventListener('click', closePicker);
  modal.querySelector('#tr_alb_picker_mask').addEventListener('click', (e) => {
    if (e.target === modal.querySelector('#tr_alb_picker_mask')) closePicker();
  });

  // 退出单本图库 → 返回全部图库封面视图
  modal.querySelector('#tr_alb_back_btn').addEventListener('click', () => {
    albState.activeAlbumId = '';
    albState.albumPhotos = [];
    albState.albumPhotosId = '';
    albState.multiSelect = false;
    albState.selectedIds.clear();
    albState.activeRatingId = '';
    albState.activeCharName = '';
    albState.activeTags.clear();
    albState.onlyFav = false;
    albState.searchQuery = '';
    albState.page = 1;
    renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
  });

  // 图库内页头删除当前图库
  modal.querySelector('#tr_alb_inside_del_btn').addEventListener('click', () => {
    const cur = albState.albums.find((a) => a.id === albState.activeAlbumId);
    if (cur) confirmDeleteAlbum(modal, getLiveCfg(cfg), cur, showToast, copyFn);
  });

  // 新建图库（自动预填当前角色卡名；未加载时留空）
  modal.querySelector('#tr_alb_new_btn').addEventListener('click', () => {
    const { hasCard, rawCardName } = getAlbumCurrentCardKey();
    const defaultName = hasCard ? rawCardName : '';
    const pk = openTouchPicker(
      modal,
      '📁 新建图库',
      `<label class="tr-label">图库名称${hasCard ? '（已自动预填当前角色卡名，可直接修改）' : '（当前未加载角色卡）'}
        <input id="tr_alb_pk_albname" class="tr-input" type="text" value="${albEsc(defaultName)}" placeholder="输入图库名称..." />
      </label>`,
      `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button><button id="tr_alb_pk_ok" class="tr-btn sm" type="button">✅ 创建图库</button>`,
    );
    const inp = pk.body.querySelector('#tr_alb_pk_albname');
    setTimeout(() => { try { inp?.focus(); } catch {} }, 60);
    pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
    pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', async () => {
      const name = String(inp?.value || '').trim();
      if (!name) return showToast('请输入图库名称', true);
      pk.close();
      try {
        const rec = await albumCreate(albState.cardKey, albState.cardName, name);
        albState.activeAlbumId = rec.id;
        showToast(`✅ 已创建并打开图库《${rec.name}》`);
        renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      } catch (err) {
        showToast(`创建失败：${err?.message || err}`, true);
      }
    });
  });

  // 新增自定义标签（封面页与图库内页头共用）

  // NSFW 遮罩开关（封面列表页与图库内页双向同步）
  const onBlurToggle = (checked) => {
    if (typeof updateConfig === 'function') {
      cfg = updateConfig((draft) => {
        if (!draft.album || typeof draft.album !== 'object') draft.album = { blurNsfw: true, customTags: [] };
        draft.album.blurNsfw = checked;
      }, { fieldGroup: 'album' });
      if (albState) albState._cfg = cfg;
    } else {
      const liveCfg = getLiveCfg(cfg);
      if (!liveCfg.album) liveCfg.album = { blurNsfw: true, customTags: [] };
      liveCfg.album.blurNsfw = checked;
      cfg = liveCfg;
      if (albState) albState._cfg = cfg;
      saveConfig(cfg);
    }
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
  };
  modal.querySelector('#tr_alb_shelf_blur').addEventListener('change', (e) => onBlurToggle(e.target.checked));
  modal.querySelector('#tr_alb_blur_nsfw').addEventListener('change', (e) => onBlurToggle(e.target.checked));

  // 通用本地上传处理
  const handleLocalFileInput = async (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const albumId = modal.querySelector('#tr_alb_up_album').value || albState.activeAlbumId;
    if (!albumId) {
      e.target.value = '';
      return showToast('请先创建并打开一本图库', true);
    }
    const ratingId = modal.querySelector('#tr_alb_up_rating').value === 'nsfw' ? 'nsfw' : 'sfw';
    const characterName = albState.uploadCharName || '';
    const presetTags = Array.from(albState.uploadSelectedTags);
    const progEl = modal.querySelector('#tr_alb_up_progress');

    try {
      const cnt = await albumAddLocalFiles(
        files,
        { cardKey: (albState.albums.find((a) => a.id === albumId)?.cardKey || albState.cardKey), albumId, ratingId, characterName, presetTags },
        (cur, tot, msg) => {
          if (!progEl) return;
          progEl.textContent = tot > 0 ? `导入中 ${cur}/${tot}...` : String(msg || '处理中...');
        },
      );
      if (progEl) progEl.textContent = '';
      if (cnt === 0) {
        showToast('未识别到可导入的图片文件（支持 PNG/JPG/WEBP/GIF/ZIP）', true);
      } else {
        showToast(`✅ 成功导入 ${cnt} 张图片（${ratingId.toUpperCase()}${characterName ? ` · 👤${characterName}` : ''}）`);
        renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      }
    } catch (err) {
      if (progEl) progEl.textContent = '';
      showToast(`导入失败：${err?.message || err}`, true);
    } finally {
      e.target.value = '';
    }
  };

  modal.querySelector('#tr_alb_up_gallery').addEventListener('change', handleLocalFileInput);
  modal.querySelector('#tr_alb_up_files').addEventListener('change', handleLocalFileInput);
  modal.querySelector('#tr_alb_up_zip').addEventListener('change', handleLocalFileInput);

  // 批量导入图片链接
  modal.querySelector('#tr_alb_up_url_btn').addEventListener('click', singleClick(async () => {
    const albumId = modal.querySelector('#tr_alb_up_album').value || albState.activeAlbumId;
    if (!albumId) return showToast('请先创建并打开一本图库', true);
    const ta = modal.querySelector('#tr_alb_up_urls');
    const raw = (ta.value || '').trim();
    if (!raw) return showToast('请先粘贴图片链接（每行一条）', true);
    const ratingId = modal.querySelector('#tr_alb_up_rating').value === 'nsfw' ? 'nsfw' : 'sfw';
    const characterName = albState.uploadCharName || '';
    const presetTags = Array.from(albState.uploadSelectedTags);

    try {
      const cnt = await albumAddUrls(raw, { cardKey: (albState.albums.find((a) => a.id === albumId)?.cardKey || albState.cardKey), albumId, ratingId, characterName, presetTags });
      if (cnt === 0) return showToast('未识别到有效的 http/https 图片链接', true);
      ta.value = '';
      showToast(`✅ 成功导入 ${cnt} 条图片链接（${ratingId.toUpperCase()}）`);
      renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`链接导入失败：${err?.message || err}`, true);
    }
  }));

  // 图库书架搜索（150ms 防抖 + IME 保护 + 卸载自动清理）
  (() => {
    const shelfInp = modal.querySelector('#tr_alb_shelf_search');
    if (!shelfInp) return;
    let shelfTimer = null;
    let shelfComp = false;
    const applyShelf = (val) => {
      albState.shelfSearchQuery = val || '';
      albState.shelfPage = 1;
      renderAlbumShelf(modal, getLiveCfg(cfg), showToast, copyFn);
    };
    shelfInp.addEventListener('compositionstart', () => { shelfComp = true; });
    shelfInp.addEventListener('compositionend', (e) => {
      shelfComp = false;
      albClearManagedTimeout(shelfTimer);
      shelfTimer = albSetManagedTimeout(() => { shelfTimer = null; applyShelf(e.target.value); }, 150);
    });
    shelfInp.addEventListener('input', (e) => {
      if (shelfComp) return;
      albClearManagedTimeout(shelfTimer);
      const v = e.target.value;
      shelfTimer = albSetManagedTimeout(() => { shelfTimer = null; applyShelf(v); }, 150);
    });
  })();

  // 搜索、排序、收藏、多选
  (() => {
    const albInp = modal.querySelector('#tr_alb_search');
    if (!albInp) return;
    let albTimer = null;
    let albComp = false;
    const applyAlb = (val) => {
      albState.searchQuery = val || '';
      albState.page = 1;
      renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
    };
    albInp.addEventListener('compositionstart', () => { albComp = true; });
    albInp.addEventListener('compositionend', (e) => { albComp = false; albClearManagedTimeout(albTimer); albTimer = albSetManagedTimeout(() => { albTimer = null; applyAlb(e.target.value); }, 180); });
    albInp.addEventListener('input', (e) => { if (albComp) return; albClearManagedTimeout(albTimer); const v = e.target.value; albTimer = albSetManagedTimeout(() => { albTimer = null; applyAlb(v); }, 180); });
  })();
  modal.querySelector('#tr_alb_sort').addEventListener('change', (e) => {
    albState.sortBy = e.target.value || 'newest';
    if (typeof updateConfig === 'function') {
      cfg = updateConfig((draft) => {
        draft.albumSortBy = albState.sortBy;
      }, { fieldGroup: 'album' });
      if (albState) albState._cfg = cfg;
    } else {
      const liveCfg = getLiveCfg(cfg);
      liveCfg.albumSortBy = albState.sortBy;
      cfg = liveCfg;
      if (albState) albState._cfg = cfg;
      saveConfig(cfg);
    }
    albState.page = 1;
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
  });
  modal.querySelector('#tr_alb_jump_latest')?.addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil((albState.filteredPhotos?.length || 0) / ALBUM_PAGE_SIZE));
    albState.page = albState.sortBy === 'oldest' ? totalPages : 1;
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
    const bodyEl = modal.querySelector('.tr-body');
    if (bodyEl && albState.sortBy === 'oldest') {
      setTimeout(() => { bodyEl.scrollTop = bodyEl.scrollHeight; }, 40);
    }
  });
  modal.querySelector('#tr_alb_resume_btn')?.addEventListener('click', () => {
    const liveCfg = getLiveCfg(cfg);
    const rec = liveCfg?.albumLastRead?.[albState.activeAlbumId];
    if (!rec) return;
    const idx = albState.filteredPhotos.findIndex((p) => p.id === rec.photoId);
    if (idx >= 0) {
      albState.page = Math.floor(idx / ALBUM_PAGE_SIZE) + 1;
      renderAlbumUI(modal, liveCfg, showToast, copyFn);
      openLightbox(modal, idx);
    } else if (rec.page) {
      const totalPages = Math.max(1, Math.ceil((albState.filteredPhotos?.length || 0) / ALBUM_PAGE_SIZE));
      albState.page = Math.max(1, Math.min(totalPages, rec.page));
      renderAlbumUI(modal, liveCfg, showToast, copyFn);
    }
  });
  modal.querySelector('#tr_alb_only_fav').addEventListener('change', (e) => {
    albState.onlyFav = e.target.checked;
    albState.page = 1;
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
  });
  modal.querySelector('#tr_alb_multi_btn').addEventListener('click', () => {
    albState.multiSelect = !albState.multiSelect;
    albState.selectedIds.clear();
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
  });

  // 多选批量操作
  const batchSetRating = async (targetRating) => {
    const ids = Array.from(albState.selectedIds);
    if (ids.length === 0) return showToast('请先勾选图片', true);
    try {
      await albumUpdatePhotos(ids, (p) => { p.ratingId = targetRating; });
      albState.selectedIds.clear();
      showToast(`✅ 已将 ${ids.length} 张图片设为 ${targetRating.toUpperCase()}`);
      renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`分级修改失败：${err?.message || err}`, true);
    }
  };
  // === v0.7.6: 一键采集聊天生图 ===
  const updateCollectStatusHint = ({ preserveStatusText = false } = {}) => {
    const stEl = modal.querySelector('#tr_alb_collect_status');
    const scopeSel = modal.querySelector('#tr_alb_collect_scope');
    const goBtn = modal.querySelector('#tr_alb_collect_run');
    if (!stEl || !scopeSel) return;

    const topWin = getTopWin();
    const topDoc = topWin.document;
    const ctx = getSTContext();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : (Array.isArray(topWin?.chat) ? topWin.chat : []);
    const mesNodes = Array.from(topDoc.querySelectorAll('#chat .mes'));
    const totalFloors = chatArr.length || mesNodes.length;
    const aiFloors = chatArr.length > 0
      ? chatArr.filter((m) => m && !m.is_user && !m.is_system).length
      : mesNodes.filter((el) => el.getAttribute('is_user') !== 'true' && el.getAttribute('is_system') !== 'true').length;
    const renderedFloors = mesNodes.length;
    const unrenderedFloors = Math.max(0, totalFloors - renderedFloors);
    const moreBtn = topDoc.getElementById('show_more_messages');
    const hasMoreBtn = Boolean(moreBtn && moreBtn.offsetParent !== null);
    const isAllRendered = totalFloors > 0 && renderedFloors >= totalFloors && !hasMoreBtn;

    const renderedOpt = scopeSel.querySelector('option[value="rendered"]');
    if (renderedOpt) {
      renderedOpt.textContent = totalFloors > 0
        ? `收集所有已渲染楼层（当前已渲染 ${renderedFloors} / 共 ${totalFloors} 楼）`
        : '收集所有已渲染楼层（分批采集推荐）';
    }

    const scopeVal = scopeSel.value || 'latest';
    const floorSummary = totalFloors > 0
      ? `当前聊天共 ${totalFloors} 楼（AI 回复 ${aiFloors} 楼），已渲染 ${renderedFloors} 楼，未渲染 ${unrenderedFloors} 楼。`
      : '';

    if (scopeVal === 'all') {
      if (!isAllRendered) {
        if (goBtn) goBtn.disabled = true;
        if (!preserveStatusText) stEl.textContent = `${floorSummary} ⚠️ 检测到尚未全部渲染，无法收集全部楼层。建议改用第 2 项「收集所有已渲染楼层」在酒馆里滑一段、分批收集（会自动指纹去重）；或手动滑回 1 楼等图片全部渲染完成后再试。`;
      } else {
        if (goBtn) goBtn.disabled = false;
        if (!preserveStatusText) stEl.textContent = `${floorSummary} ✅ 已全部渲染完成，可一键收集并自动指纹去重。`;
      }
    } else if (scopeVal === 'rendered') {
      if (goBtn) goBtn.disabled = false;
      if (!preserveStatusText) stEl.textContent = `${floorSummary} 将采集当前页面已渲染的 ${renderedFloors} 楼；长对话可在酒馆滑动分批收集，重复图会自动跳过。`;
    } else {
      if (goBtn) goBtn.disabled = false;
      if (!preserveStatusText) stEl.textContent = `${floorSummary ? floorSummary + ' ' : ''}将自动存入与当前角色卡同名的图库（若不存在则自动新建），并按图片指纹自动跳过已收过的重复图。`;
    }
  };

  const closeCollect = () => modal.querySelector('#tr_alb_collect_mask')?.classList.remove('open');
  modal.querySelector('#tr_alb_collect_btn')?.addEventListener('click', () => {
    const hiddenChk = modal.querySelector('#tr_alb_collect_hidden');
    if (hiddenChk) hiddenChk.checked = true;
    updateCollectStatusHint();
    modal.querySelector('#tr_alb_collect_mask')?.classList.add('open');
  });
  modal.querySelector('#tr_alb_collect_scope')?.addEventListener('change', () => {
    updateCollectStatusHint();
  });
  modal.querySelector('#tr_alb_collect_close')?.addEventListener('click', closeCollect);
  modal.querySelector('#tr_alb_collect_cancel')?.addEventListener('click', closeCollect);
  modal.querySelector('#tr_alb_collect_run')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_alb_collect_run');
    const st = modal.querySelector('#tr_alb_collect_status');
    const scope = modal.querySelector('#tr_alb_collect_scope')?.value || 'latest';
    const includeHidden = Boolean(modal.querySelector('#tr_alb_collect_hidden')?.checked);
    const ratingMode = modal.querySelector('#tr_alb_collect_rating')?.value || 'auto';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 采集中...'; }
    try {
      const res = await albumCollectChatImages({
        scope,
        includeHidden,
        ratingMode,
        onProgress: (m) => { if (st) st.textContent = m; },
      });
      closeCollect();
      // 收集完成后的关键优化：只刷新摘要与目标相册，不再全量扫描整个图库照片表。
      albState.albums = await albumListAll();
      albState.albumSummaries = await albumGetAlbumSummaries().catch(() => new Map());
      const collectedAlbumPhotos = await albumListPhotosByAlbum(res.albumId).catch(() => []);
      albState.activeAlbumId = res.albumId;
      albState.allPhotos = [];
      albState.albumPhotos = collectedAlbumPhotos;
      albState.albumPhotosId = res.albumId;
      albState.page = 1;
      renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
      const dupTxt = res.skippedDupCount > 0 ? `，跳过重复 ${res.skippedDupCount} 张` : '';
      const batchTxt = res.truncated ? `；本批上限 ${res.batchLimit || 60} 张，剩余候选 ${res.remainingCandidates || 0} 张可再点一次继续` : '';
      showToast(`✅ 已收入《${res.albumName}》${res.savedCount} 张（NSFW ${res.nsfwCount} / SFW ${res.sfwCount}${dupTxt}）${batchTxt}`);
    } catch (err) {
      const em = String(err?.message || err);
      if (st) st.textContent = `❌ ${em}`;
      showToast(em, true);
    } finally {
      if (btn) btn.textContent = '✅ 一键采集入库';
      updateCollectStatusHint({ preserveStatusText: true });
    }
  });

  // === v0.7.6: 多选栏「全选本图库」与「存到手机」 ===
  modal.querySelector('#tr_alb_batch_selall')?.addEventListener('click', () => {
    const filtered = applyAlbumFilters();
    const allSelected = filtered.length > 0 && filtered.every((p) => albState.selectedIds.has(p.id));
    if (allSelected) {
      filtered.forEach((p) => albState.selectedIds.delete(p.id));
    } else {
      filtered.forEach((p) => albState.selectedIds.add(p.id));
    }
    renderAlbumUI(modal, getLiveCfg(cfg), showToast, copyFn);
  });

  const closeExport = () => albLbEl(modal, 'tr_alb_export_mask')?.classList.remove('open');
  modal.querySelector('#tr_alb_export_close')?.addEventListener('click', closeExport);
  modal.querySelector('#tr_alb_export_mask')?.addEventListener('click', (e) => {
    if (e.target === albLbEl(modal, 'tr_alb_export_mask')) closeExport();
  });

  const triggerDownloadBlob = (blob, filename) => {
    const topDoc = getTopWin().document;
    const safeFilename = albSanitizeDownloadFilename(filename, albInferExtFromBlob(blob), 'moka_image');
    const url = URL.createObjectURL(blob);
    const a = topDoc.createElement('a');
    a.href = url;
    a.download = safeFilename;
    topDoc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const getSelectedPhotoBlobs = async () => {
    const ids = Array.from(albState.selectedIds);
    const out = [];
    for (let i = 0; i < ids.length; i++) {
      const p = getAlbumPhotoById(ids[i]);
      if (!p) continue;
      const blob = await albumGetPhotoFullBlob(p.id).catch(() => null);
      if (!blob) continue;
      const ext = albInferExtFromBlob(blob);
      const rawCandidate = p.origName || p.fileName || p.characterName || `photo_${i + 1}`;
      const safeName = albSanitizeDownloadFilename(rawCandidate, ext, `photo_${i + 1}`);
      out.push({ blob, name: safeName });
    }
    return out;
  };

  modal.querySelector('#tr_alb_batch_save')?.addEventListener('click', singleClick(async () => {
    const ids = Array.from(albState.selectedIds);
    if (ids.length === 0) return showToast('请先勾选要保存的图片', true);
    if (ids.length === 1) {
      const items = await getSelectedPhotoBlobs();
      if (items.length === 0) return showToast('未读取到图片原文件（外链图不支持直接下载）', true);
      const safeName = albSanitizeDownloadFilename(items[0].name, albInferExtFromBlob(items[0].blob), 'moka_image');
      triggerDownloadBlob(items[0].blob, safeName);
      showToast(`💾 已保存原图：${safeName}`);
      return;
    }
    mountLightboxToBackdrop(modal);
    const titleEl = albLbEl(modal, 'tr_alb_export_title');
    const descEl = albLbEl(modal, 'tr_alb_export_desc');
    const maskEl = albLbEl(modal, 'tr_alb_export_mask');
    if (titleEl) titleEl.textContent = `💾 保存 ${ids.length} 张图片到本地`;
    if (descEl) descEl.textContent = `已勾选 ${ids.length} 张图片。推荐打包为 1 个无损 ZIP 文件下载（安卓仅需确认一次保存位置）；如需直接逐张保存原图，可选择下方「逐张保存原图到本地」。`;
    maskEl?.classList.add('open');
  }));

  modal.querySelector('#tr_alb_export_zip')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_alb_export_zip');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在打包 ZIP...'; }
    try {
      const items = await getSelectedPhotoBlobs();
      if (items.length === 0) throw new Error('所选图片暂无可下载的本地原图');
      const zipBlob = await albumBuildZipBlob(items);
      const curAlb = albState.albums.find((a) => a.id === albState.activeAlbumId);
      const zipName = `${String(curAlb?.name || '幕后图库').replace(/[\u0000-\u001f\\/:*?"<>|&=]/g, '_')}_${items.length}张.zip`;
      triggerDownloadBlob(zipBlob, zipName);
      closeExport();
      showToast(`📦 已打包下载 ${items.length} 张原图（${zipName}）`);
    } catch (err) {
      showToast(`打包失败：${err?.message || err}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '📦 打包成 ZIP 一键下载（推荐，安卓不丢图）'; }
    }
  });

  modal.querySelector('#tr_alb_export_each')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#tr_alb_export_each');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 正在逐张触发保存...'; }
    try {
      const items = await getSelectedPhotoBlobs();
      if (items.length === 0) throw new Error('所选图片暂无可下载的本地原图');
      closeExport();
      showToast(`🖼️ 开始逐张保存 ${items.length} 张原图到手机...`);
      for (let i = 0; i < items.length; i++) {
        triggerDownloadBlob(items[i].blob, items[i].name);
        await new Promise((r) => setTimeout(r, 380));
      }
      showToast(`✅ 已触发全部 ${items.length} 张原图保存`);
    } catch (err) {
      showToast(`保存失败：${err?.message || err}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🖼️ 逐张保存原图到本地'; }
    }
  });

  modal.querySelector('#tr_alb_batch_sfw').addEventListener('click', () => batchSetRating('sfw'));
  modal.querySelector('#tr_alb_batch_nsfw').addEventListener('click', () => batchSetRating('nsfw'));

  modal.querySelector('#tr_alb_batch_tag').addEventListener('click', () => {
    const ids = Array.from(albState.selectedIds);
    if (ids.length === 0) return showToast('请先勾选图片', true);
    openTouchTagAndCharEditor(modal, getLiveCfg(cfg), {
      title: `🏷️ 为已选 ${ids.length} 张图片追加标签`,
      showChar: false,
      initTags: [],
      onConfirm: async ({ tags }) => {
        if (tags.length === 0) return;
        try {
          await albumUpdatePhotos(ids, (p) => {
            p.tags = Array.from(new Set([...(p.tags || []), ...tags])).slice(0, 16);
          });
          albState.selectedIds.clear();
          showToast(`✅ 已为 ${ids.length} 张图片追加标签`);
          renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
        } catch (err) {
          showToast(`追加标签失败：${err?.message || err}`, true);
        }
      },
    });
  });

  modal.querySelector('#tr_alb_batch_move').addEventListener('click', () => {
    const ids = Array.from(albState.selectedIds);
    if (ids.length === 0) return showToast('请先勾选图片', true);
    openTouchAlbumSelector(modal, `📁 移动 ${ids.length} 张图片到图库`, albState.activeAlbumId, async (target) => {
      try {
        await albumUpdatePhotos(ids, (p) => { p.albumId = target.id; if (target.cardKey) p.cardKey = target.cardKey; });
        albState.selectedIds.clear();
        showToast(`✅ 已将 ${ids.length} 张图片移至图库《${target.name}》`);
        renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      } catch (err) {
        showToast(`移动图片失败：${err?.message || err}`, true);
      }
    });
  });

  modal.querySelector('#tr_alb_batch_del').addEventListener('click', () => {
    const ids = Array.from(albState.selectedIds);
    if (ids.length === 0) return showToast('请先勾选图片', true);
    const pk = openTouchPicker(
      modal,
      '⚠️ 确认删除图片',
      `<div style="font-size:12.5px;">确定删除已选的 <strong>${ids.length}</strong> 张图片吗？删除后无法恢复。</div>`,
      `<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button><button id="tr_alb_pk_ok" class="tr-btn sm danger" type="button">🗑 确认删除</button>`,
    );
    pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
    pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', async () => {
      pk.close();
      try {
        await albumDeletePhotos(ids);
        albState.selectedIds.clear();
        showToast(`🗑 已删除 ${ids.length} 张图片`);
        renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      } catch (err) {
        showToast(`批量删除失败：${err?.message || err}`, true);
      }
    });
  });

  // 长按 / 大图更多底部操作面板事件
  const closeSheet = () => modal.querySelector('#tr_alb_sheet_mask').classList.remove('open');
  modal.querySelector('#tr_alb_sheet_close').addEventListener('click', closeSheet);
  modal.querySelector('#tr_alb_sheet_mask').addEventListener('click', (e) => {
    if (e.target === modal.querySelector('#tr_alb_sheet_mask')) closeSheet();
  });

  modal.querySelector('#tr_alb_act_save').addEventListener('click', singleClick(async () => {
    const photo = getAlbumPhotoById(albState.sheetPhotoId);
    closeSheet();
    if (photo) await savePhotoToDevice(photo, showToast);
  }));

  modal.querySelector('#tr_alb_act_rate').addEventListener('click', singleClick(async () => {
    const pid = albState.sheetPhotoId;
    const photo = getAlbumPhotoById(pid);
    closeSheet();
    if (!photo) return;
    const nextRating = photo.ratingId === 'nsfw' ? 'sfw' : 'nsfw';
    try {
      await albumUpdatePhotos([pid], (p) => { p.ratingId = nextRating; });
      photo.ratingId = nextRating;
      showToast(nextRating === 'nsfw' ? '🔞 已移至 NSFW（已开启遮罩）' : '🟢 已移至 SFW（已取消遮罩）');
      await renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`修改分级失败：${err?.message || err}`, true);
      return;
    }
    if (albLbEl(modal, 'tr_alb_lb_mask').classList.contains('open')) {
      const idx = albState.filteredPhotos.findIndex((x) => x.id === pid);
      if (idx >= 0) {
        albState.lightboxIdx = idx;
        renderLightboxFrame(modal);
      } else {
        albLbEl(modal, 'tr_alb_lb_mask').classList.remove('open');
        albRevokeFull();
      }
    }
  }));

  modal.querySelector('#tr_alb_act_move').addEventListener('click', () => {
    const pid = albState.sheetPhotoId;
    const photo = getAlbumPhotoById(pid);
    closeSheet();
    if (!photo) return;
    openTouchAlbumSelector(modal, '📁 选择目标图库', photo.albumId, async (target) => {
      try {
        await albumUpdatePhotos([pid], (p) => { p.albumId = target.id; if (target.cardKey) p.cardKey = target.cardKey; });
        showToast(`📁 已移至图库《${target.name}》`);
        await renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      } catch (err) {
        showToast(`移动图片失败：${err?.message || err}`, true);
        return;
      }
      if (albLbEl(modal, 'tr_alb_lb_mask').classList.contains('open')) {
        const idx = albState.filteredPhotos.findIndex((x) => x.id === pid);
        if (idx >= 0) {
          albState.lightboxIdx = idx;
          renderLightboxFrame(modal);
        } else {
          _albLbRenderSeq += 1;
          albLbEl(modal, 'tr_alb_lb_mask').classList.remove('open');
          albRevokeFull();
        }
      }
    });
  });

  modal.querySelector('#tr_alb_act_tags').addEventListener('click', () => {
    const photo = getAlbumPhotoById(albState.sheetPhotoId);
    closeSheet();
    if (!photo) return;
    openTouchTagAndCharEditor(modal, getLiveCfg(cfg), {
      title: '🏷️ 编辑标签',
      showChar: true,
      initChar: photo.characterName || '',
      initTags: photo.tags || [],
      onConfirm: async ({ characterName, tags }) => {
        try {
          await albumUpdatePhotos([photo.id], (p) => {
            p.characterName = characterName;
            p.tags = tags;
          });
          showToast('✅ 已更新标签');
          await renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
        } catch (err) {
          showToast(`更新标签失败：${err?.message || err}`, true);
          return;
        }
        if (albLbEl(modal, 'tr_alb_lb_mask').classList.contains('open')) {
          const idx = albState.filteredPhotos.findIndex((x) => x.id === photo.id);
          if (idx >= 0) {
            albState.lightboxIdx = idx;
            renderLightboxFrame(modal);
          }
        }
      },
    });
  });

  modal.querySelector('#tr_alb_act_cover').addEventListener('click', singleClick(async () => {
    const photo = getAlbumPhotoById(albState.sheetPhotoId);
    closeSheet();
    if (!photo) return;
    try {
      await albumSetCover(photo.albumId, photo.id);
      showToast('🖼️ 已设为当前图库封面（返回全部图库即可查看）');
      renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`设置封面失败：${err?.message || err}`, true);
    }
  }));

  modal.querySelector('#tr_alb_act_fav').addEventListener('click', singleClick(async () => {
    const photo = getAlbumPhotoById(albState.sheetPhotoId);
    closeSheet();
    if (!photo) return;
    try {
      const nextFav = !photo.favorite;
      await albumUpdatePhotos([photo.id], (p) => { p.favorite = nextFav; });
      photo.favorite = nextFav;
      showToast(nextFav ? '⭐ 已加入收藏' : '已取消收藏');
      renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
    } catch (err) {
      showToast(`收藏状态保存失败：${err?.message || err}`, true);
    }
  }));

  modal.querySelector('#tr_alb_act_del').addEventListener('click', () => {
    const pid = albState.sheetPhotoId;
    closeSheet();
    if (!pid) return;
    const pk = openTouchPicker(
      modal,
      '⚠️ 确认删除图片',
      '<div style="font-size:12.5px;">确定永久删除这张图片吗？删除后无法恢复。</div>',
      '<button id="tr_alb_pk_cancel" class="tr-btn sm sec" type="button">取消</button><button id="tr_alb_pk_ok" class="tr-btn sm danger" type="button">🗑 确认删除</button>',
    );
    pk.foot.querySelector('#tr_alb_pk_cancel').addEventListener('click', pk.close);
    pk.foot.querySelector('#tr_alb_pk_ok').addEventListener('click', async () => {
      pk.close();
      try {
        await albumDeletePhotos([pid]);
        if (albLbEl(modal, 'tr_alb_lb_mask').classList.contains('open')) {
          albLbEl(modal, 'tr_alb_lb_mask').classList.remove('open');
          albRevokeFull();
        }
        showToast('🗑 已删除图片');
        renderAlbumTab(modal, getLiveCfg(cfg), showToast, copyFn);
      } catch (err) {
        showToast(`删除图片失败：${err?.message || err}`, true);
      }
    });
  });

  // 全屏大图查看器事件
  const closeLb = () => {
    _albLbRenderSeq += 1;
    albLbEl(modal, 'tr_alb_lb_mask').classList.remove('open');
    albState.lightboxIdx = -1;
    albState.lightboxZoomed = false;
    albRevokeFull();
    const resumeBtn = modal.querySelector('#tr_alb_resume_btn');
    if (resumeBtn) {
      const rec = getLiveCfg(cfg)?.albumLastRead?.[albState.activeAlbumId];
      const hasRec = Boolean(rec && albState.filteredPhotos.some((p) => p.id === rec.photoId));
      resumeBtn.style.display = hasRec ? '' : 'none';
    }
  };
  albLbEl(modal, 'tr_alb_lb_close').addEventListener('click', closeLb);
  albLbEl(modal, 'tr_alb_lb_prev').addEventListener('click', () => openLightbox(modal, albState.lightboxIdx - 1));
  albLbEl(modal, 'tr_alb_lb_next').addEventListener('click', () => openLightbox(modal, albState.lightboxIdx + 1));

  mountLightboxToBackdrop(modal);
  const stage = albLbEl(modal, 'tr_alb_lb_stage');
  const lbImg = albLbEl(modal, 'tr_alb_lb_img');
  albState.lbScale = 1;
  albState.lbTx = 0;
  albState.lbTy = 0;

  const applyLbTransform = () => {
    const s = Math.max(1, Math.min(5, albState.lbScale || 1));
    albState.lbScale = s;
    if (s <= 1.01) {
      albState.lbScale = 1;
      albState.lbTx = 0;
      albState.lbTy = 0;
    } else {
      const rect = stage.getBoundingClientRect();
      const imgW = lbImg.offsetWidth || rect.width || 360;
      const imgH = lbImg.offsetHeight || rect.height || 500;
      const maxX = Math.max(60, Math.abs(imgW * s - (rect.width || 360)) / 2 + 40);
      const maxY = Math.max(60, Math.abs(imgH * s - (rect.height || 500)) / 2 + 40);
      albState.lbTx = Math.max(-maxX, Math.min(maxX, albState.lbTx));
      albState.lbTy = Math.max(-maxY, Math.min(maxY, albState.lbTy));
    }
    lbImg.style.transform = `translate3d(${albState.lbTx.toFixed(1)}px, ${albState.lbTy.toFixed(1)}px, 0px) scale(${albState.lbScale.toFixed(3)})`;
  };

  let gestureMode = 'none'; // 'swipe' | 'pan' | 'pinch'
  let lbLongPressTimer = null;
  const clearLbLongPress = () => {
    if (lbLongPressTimer) {
      albClearManagedTimeout(lbLongPressTimer);
      lbLongPressTimer = null;
    }
  };
  let startX = 0, startY = 0;
  let startTx = 0, startTy = 0;
  let pinchStartDist = 0, pinchStartScale = 1;
  let pinchStartMidX = 0, pinchStartMidY = 0;
  let lastTapTime = 0;

  const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  stage.addEventListener('touchstart', (e) => {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    const ts = e.touches;
    if (!ts) return;
    if (ts.length === 2) {
      clearLbLongPress();
      gestureMode = 'pinch';
      pinchStartDist = Math.max(10, getTouchDist(ts[0], ts[1]));
      pinchStartScale = albState.lbScale || 1;
      pinchStartMidX = (ts[0].clientX + ts[1].clientX) / 2;
      pinchStartMidY = (ts[0].clientY + ts[1].clientY) / 2;
      startTx = albState.lbTx || 0;
      startTy = albState.lbTy || 0;
      e.preventDefault();
    } else if (ts.length === 1) {
      const now = Date.now();
      if (now - lastTapTime < 280 && (albState.lbScale || 1) > 1.02) {
        // 双击已放大图片一键复位 1x
        albState.lbScale = 1;
        albState.lbTx = 0;
        albState.lbTy = 0;
        applyLbTransform();
        gestureMode = 'none';
        lastTapTime = 0;
        return;
      }
      lastTapTime = now;
      startX = ts[0].clientX;
      startY = ts[0].clientY;
      startTx = albState.lbTx || 0;
      startTy = albState.lbTy || 0;
      gestureMode = (albState.lbScale || 1) > 1.02 ? 'pan' : 'swipe';
      clearLbLongPress();
      lbLongPressTimer = albSetManagedTimeout(() => {
        lbLongPressTimer = null;
        gestureMode = 'none';
        const photo = albState.filteredPhotos[albState.lightboxIdx];
        if (photo) openPhotoActionSheet(modal, photo.id);
      }, 480);
    }
  }, { passive: false });

  stage.addEventListener('touchmove', (e) => {
    const ts = e.touches;
    if (ts && ts.length === 1 && lbLongPressTimer) {
      if (Math.hypot(ts[0].clientX - startX, ts[0].clientY - startY) > 10) {
        clearLbLongPress();
      }
    } else if (ts && ts.length !== 1) {
      clearLbLongPress();
    }
    if (!ts || gestureMode === 'none') return;
    if (gestureMode === 'pinch' && ts.length === 2) {
      e.preventDefault();
      const dist = getTouchDist(ts[0], ts[1]);
      albState.lbScale = pinchStartScale * (dist / pinchStartDist);
      const midX = (ts[0].clientX + ts[1].clientX) / 2;
      const midY = (ts[0].clientY + ts[1].clientY) / 2;
      albState.lbTx = startTx + (midX - pinchStartMidX);
      albState.lbTy = startTy + (midY - pinchStartMidY);
      applyLbTransform();
    } else if (gestureMode === 'pan' && ts.length === 1) {
      e.preventDefault();
      albState.lbTx = startTx + (ts[0].clientX - startX);
      albState.lbTy = startTy + (ts[0].clientY - startY);
      applyLbTransform();
    }
  }, { passive: false });

  stage.addEventListener('touchcancel', () => { clearLbLongPress(); gestureMode = 'none'; });
  stage.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const photo = albState.filteredPhotos[albState.lightboxIdx];
    if (photo) openPhotoActionSheet(modal, photo.id);
  });
  stage.addEventListener('touchend', (e) => {
    clearLbLongPress();
    if (gestureMode === 'swipe' && (albState.lbScale || 1) <= 1.02 && e.changedTouches?.[0]) {
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (dx < 0) openLightbox(modal, albState.lightboxIdx + 1);
        else openLightbox(modal, albState.lightboxIdx - 1);
      }
    }
    if (!e.touches || e.touches.length === 0) {
      gestureMode = 'none';
    } else if (e.touches.length === 1 && (albState.lbScale || 1) > 1.02) {
      gestureMode = 'pan';
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTx = albState.lbTx || 0;
      startTy = albState.lbTy || 0;
    }
  }, { passive: true });

  // 桌面端鼠标滚轮缩放 + 拖动平移
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    albState.lbScale = (albState.lbScale || 1) * factor;
    applyLbTransform();
  }, { passive: false });

  albLbEl(modal, 'tr_alb_lb_prompt_btn').addEventListener('click', async () => {
    const photo = albState.filteredPhotos[albState.lightboxIdx];
    if (!photo?.prompt) return;
    const ok = await copyFn(photo.prompt);
    showToast(ok ? '📋 已复制原图 Prompt' : '复制失败', !ok);
  });
}
