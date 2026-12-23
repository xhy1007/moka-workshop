// ===== src/modules/preset_studio/presetStudioUi.js =====
// 独立一级「📑 预设」工作台 UI（v1.4.5：主预设勾选与编辑暂存草稿 + 统一一键应用 + 静默读参考预设 + 编号 + 世界书书名搜索 + 弹窗屏幕适配 + 勾选不跳顶）
const MKW_PresetStudioUi = (function () {
  function mount(container) {
    if (!container) return;

    const notify = (msg, type = 'info') => {
      try {
        if (typeof showToast === 'function') {
          showToast(msg, type === 'error' || type === 'warning' || type === 'warn');
          return;
        }
      } catch {}
      try { console.log(`[MKW Preset] ${msg}`); } catch {}
    };

    let drawerMode = ''; // '' | 'ext' | 'wb' | 'basket'
    let history = [];
    let summary = '';
    const GLOBAL_SESSION_KEY = '__global__';
    let sessionLoaded = false;
    let isRunning = false;
    let toolConfirmStep = 0; // 0=未触发 | 1=一次红字风险提醒 | 2=二次最终红字确认
    const drawerFoldState = {
      tools_rec: true,
      tools_opt: false,
      host_card_regex: true,
      host_global_regex: false,
      host_preset_regex: false,
      host_preset_script: false,
      host_card_script: false,
      host_global_script: false,
      host_git_plugin: false,
    };
    const isSelfWorkshop = (nm, id) => (typeof MKW_PresetTools !== 'undefined' && typeof MKW_PresetTools.isSelfWorkshopAsset === 'function')
      ? MKW_PresetTools.isSelfWorkshopAsset(nm, id)
      : /幕后工坊|魔卡工坊|万能助手|st-waneng-assistant|backstage[-_]workshop|moka[-_]workshop/i.test(`${nm || ''} ${id || ''}`);
    let liveToolStatusText = '';
    let presetTurnCasual = false;
    function getPresetWaitingHint() {
      if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getWaitingHint === 'function') {
        return MKW_Personas.getWaitingHint('preset', presetTurnCasual);
      }
      return presetTurnCasual ? '正在回复…' : '⏳ 正在分析预设结构与文件，生成改写方案…';
    }
    let clearChatArmed = false;
    let clearChatTimer = null;
    let abortCtrl = null;
    // 持久化「📎 文件篮」：上传的文件自动入篮并默认勾选，休眠后仍在篮中随时勾选启用
    let basketFiles = []; // [{ id, name, content, tokens, enabled, addedAt }]
    let pendingImages = []; // [{ id, name, dataUrl, kbStr }]
    // v1.8.21 统筹「📖 携带聊天正文」开关（默认关闭 0 Token；支持最近 1/3/5 楼或自定义楼层如 935、931-935、930,933,935）
    let chatFloorCfg = { enabled: false, mode: 'recent', recentCount: 1, customSpec: '' };

    // 重构批次2：纯工具与渲染模板拆出到独立模块（行为保持完全一致）
    const {
      estTok, fmtTok, fmtWanTok, estBytes, fmtBytes,
      sanitizeAssetFilename, isPresetProfileModeNow, shouldUseOnDemandCatalogFile, getPresetToolsCfg,
    } = MKW_PresetStudioHelpers;

    function downloadTextFile(filename, content) {
      return MKW_PresetStudioHelpers.downloadTextFile(filename, content, notify);
    }

    function copyPlainText(text, okMsg = '已复制到剪贴板') {
      return MKW_PresetStudioHelpers.copyPlainText(text, okMsg, notify);
    }

    let pendingGuardSend = null;

    // 目标预设本地草稿与勾选状态（支持任意切换酒馆预设静默修改，酒馆前台不切；默认 0 勾选）
    let targetPresetName = '';
    let curDraftPresetName = '';
    let curDraftEntries = [];
    let stagedOps = [];
    let curSelectedIds = new Set();
    let lastAppliedCanUndo = false;
    let lastAppliedOps = [];
    let lastUndoRestored = false;
    let topPanelOpen = false;
    let editingUserMsgIdx = -1;

    // 参考预设列表：[{ id, name, source, entries, selectedIds: Set<string>, search: '' }]
    let externalPresets = [];
    let activeExtId = '';

    // 独立只读世界书选择状态（参考改卡折叠书单交互，但完全独立、纯只读）
    let wbBooks = []; // [{ name, isBound }]
    const wbExpandedBooks = new Set(); // 已展开的世界书名称
    const wbLoadingBooks = new Set();
    const wbBookPageLimits = new Map();
    const extPresetPageLimits = new Map(); // 正在加载条目的世界书名称
    const wbEntriesCache = new Map(); // bookName -> entries[]
    let wbSearch = ''; // 单搜索框同时过滤书名与已展开条目
    let wbSearchAutoExpanded = new Set();
    let wbSearchAutoSuppressed = new Set();
    let wbSearchPreloadGen = 0;
    let wbSearchPreloadActive = false;
    let wbSearchPreloadQ = '';
    let wbSearchPreloadRenderTimer = null;
    let wbLastSearchQ = '';
    const wbSearchPreloadInflight = new Set();
    function schedulePresetSearchRender() {
      if (wbSearchPreloadRenderTimer) return;
      wbSearchPreloadRenderTimer = setTimeout(() => {
        wbSearchPreloadRenderTimer = null;
        if (wbSearch.trim()) render();
      }, 350);
    }
    const wbSelectedMap = new Map(); // `${book}::${uid}` -> { book, uid, name, keys, content, enabled }
    let wbSelectionCardKey = '';
    let wbLoading = false;

    // 酒馆只读正则/脚本扫描状态（默认 0 勾选 = 0 Token，按需勾选发给统筹 AI 或一键收入文件篮）
    let hostAssetsList = [];
    let hostAssetsScanned = false;
    let hostAssetsLoading = false;
    let hostAssetsSearch = '';
    const hostSelectedIds = new Set();

    async function refreshHostAssets() {
      hostAssetsLoading = true;
      try {
        const items = [];
        if (typeof scanEnvironmentAssets === 'function') {
          const scan = await scanEnvironmentAssets();
          const cardRx = Array.isArray(scan?.cardAssets?.regexes) ? scan.cardAssets.regexes : [];
          const globalRx = Array.isArray(scan?.globalAssets?.allGlobalRegexes) ? scan.globalAssets.allGlobalRegexes : [];
          const cardSc = Array.isArray(scan?.cardAssets?.scripts) ? scan.cardAssets.scripts : [];
          const globalSc = Array.isArray(scan?.globalAssets?.allGlobalScripts) ? scan.globalAssets.allGlobalScripts : [];

          cardRx.forEach((r, idx) => {
            if (isSelfWorkshop(r.name, r.id)) return;
            const content = JSON.stringify(r.raw || {}, null, 2);
            items.push({
              uid: `card_rx::${r.id || idx}`,
              group: 'card_regex',
              groupLabel: '角色卡局部正则',
              kind: 'regex',
              name: String(r.name || `局部正则 #${idx + 1}`),
              enabled: Boolean(r.enabled),
              content,
              filename: sanitizeAssetFilename(r.name, '_局部正则.json'),
              tokens: estTok(content),
            });
          });
          globalRx.forEach((r, idx) => {
            if (isSelfWorkshop(r.name, r.id)) return;
            const content = JSON.stringify(r.raw || {}, null, 2);
            items.push({
              uid: `global_rx::${r.id || idx}`,
              group: 'global_regex',
              groupLabel: '全局正则',
              kind: 'regex',
              name: String(r.name || `全局正则 #${idx + 1}`),
              enabled: Boolean(r.enabled),
              content,
              filename: sanitizeAssetFilename(r.name, '_全局正则.json'),
              tokens: estTok(content),
            });
          });
          cardSc.forEach((s, idx) => {
            if (isSelfWorkshop(s.name, s.id)) return;
            const content = typeof s.raw?.content === 'string' && s.raw.content.trim()
              ? s.raw.content
              : JSON.stringify(s.raw || {}, null, 2);
            const ext = typeof s.raw?.content === 'string' && s.raw.content.trim() ? '_局部脚本.js' : '_局部脚本.json';
            items.push({
              uid: `card_sc::${s.id || idx}`,
              group: 'card_script',
              groupLabel: '角色卡脚本',
              kind: 'script',
              name: String(s.name || `局部脚本 #${idx + 1}`),
              enabled: Boolean(s.enabled),
              content,
              filename: sanitizeAssetFilename(s.name, ext),
              tokens: estTok(content),
            });
          });
          globalSc.forEach((s, idx) => {
            if (isSelfWorkshop(s.name, s.id)) return;
            const content = typeof s.raw?.content === 'string' && s.raw.content.trim()
              ? s.raw.content
              : JSON.stringify(s.raw || {}, null, 2);
            const ext = typeof s.raw?.content === 'string' && s.raw.content.trim() ? '_全局脚本.js' : '_全局脚本.json';
            items.push({
              uid: `global_sc::${s.id || idx}`,
              group: 'global_script',
              groupLabel: '全局脚本',
              kind: 'script',
              name: String(s.name || `全局脚本 #${idx + 1}`),
              enabled: Boolean(s.enabled),
              content,
              filename: sanitizeAssetFilename(s.name, ext),
              tokens: estTok(content),
            });
          });
        }
        // 同步扫描当前活跃预设绑定的正则与脚本（只读，自动隐藏工坊自身；兼容 TavernHelper 与 oai_settings 兜底）
        try {
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
          let activeP = null;
          try { activeP = topWin?.TavernHelper?.getPreset?.('in_use') || null; } catch {}
          const oaiFallback = ctx?.chatCompletionSettings || topWin?.oai_settings || null;
          const activeExt = activeP?.extensions && typeof activeP.extensions === 'object' ? activeP.extensions : null;
          const oaiExt = oaiFallback?.extensions && typeof oaiFallback.extensions === 'object' ? oaiFallback.extensions : null;

          const seenRx = new Set();
          const pRxList = [
            ...(Array.isArray(activeExt?.SPreset?.RegexBinding?.regexes) ? activeExt.SPreset.RegexBinding.regexes : []),
            ...(Array.isArray(activeExt?.regex_scripts) ? activeExt.regex_scripts : []),
            ...(Array.isArray(oaiExt?.SPreset?.RegexBinding?.regexes) ? oaiExt.SPreset.RegexBinding.regexes : []),
            ...(Array.isArray(oaiExt?.regex_scripts) ? oaiExt.regex_scripts : []),
          ];
          pRxList.forEach((r, idx) => {
            if (!r || typeof r !== 'object') return;
            const nm = String(r?.scriptName || r?.name || `预设正则 #${idx + 1}`);
            if (isSelfWorkshop(nm, r?.id)) return;
            const dedupKey = r?.id ? `id:${r.id}` : `nm:${nm}::${String(r?.findRegex || '')}`;
            if (seenRx.has(dedupKey)) return;
            seenRx.add(dedupKey);
            const content = JSON.stringify(r || {}, null, 2);
            items.push({
              uid: `preset_rx::${r?.id || idx}`,
              group: 'preset_regex',
              groupLabel: '预设绑定正则',
              kind: 'regex',
              name: nm,
              enabled: !r?.disabled,
              content,
              filename: sanitizeAssetFilename(nm, '_预设正则.json'),
              tokens: estTok(content),
            });
          });

          let thPresetScripts = [];
          try {
            const s = topWin?.TavernHelper?.getScripts?.({ type: 'preset' });
            if (Array.isArray(s)) thPresetScripts = s;
          } catch {}
          const seenSc = new Set();
          const pScList = [
            ...(Array.isArray(activeExt?.TavernHelper_scripts) ? activeExt.TavernHelper_scripts : []),
            ...(Array.isArray(activeExt?.tavern_helper?.scripts) ? activeExt.tavern_helper.scripts : []),
            ...(Array.isArray(oaiExt?.TavernHelper_scripts) ? oaiExt.TavernHelper_scripts : []),
            ...(Array.isArray(oaiExt?.tavern_helper?.scripts) ? oaiExt.tavern_helper.scripts : []),
            ...thPresetScripts,
          ];
          pScList.forEach((s, idx) => {
            if (!s || typeof s !== 'object') return;
            const nm = String(s?.name || s?.scriptName || `预设脚本 #${idx + 1}`);
            if (isSelfWorkshop(nm, s?.id)) return;
            const dedupKey = s?.id ? `id:${s.id}` : `nm:${nm}`;
            if (seenSc.has(dedupKey)) return;
            seenSc.add(dedupKey);
            const hasCode = typeof s?.content === 'string' && s.content.trim();
            const content = hasCode ? s.content : JSON.stringify(s || {}, null, 2);
            const ext = hasCode ? '_预设脚本.js' : '_预设脚本.json';
            items.push({
              uid: `preset_sc::${s?.id || idx}`,
              group: 'preset_script',
              groupLabel: '预设绑定脚本',
              kind: 'script',
              name: nm,
              enabled: s?.enabled !== undefined ? Boolean(s.enabled) : !s?.disabled,
              content,
              filename: sanitizeAssetFilename(nm, ext),
              tokens: estTok(content),
            });
          });
        } catch {}
        // 同步扫描已安装的 Git / 第三方原生插件（只读：合并 third-party 脚本/样式目录与 extensionSettings；勾选/预览/发送时按需同源拉取 manifest 与源码）
        try {
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const topDoc = topWin?.document;
          const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
          const es = ctx?.extensionSettings || {};
          const disabledSet = new Set(Array.isArray(es.disabledExtensions) ? es.disabledExtensions.map((x) => String(x || '').toLowerCase()) : []);
          const normKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
          const dirMap = new Map();
          const ensureDirRec = (dir, baseUrl) => {
            const k = dir.toLowerCase();
            if (!dirMap.has(k)) {
              const isDis = disabledSet.has(`third-party/${dir}`.toLowerCase()) || disabledSet.has(k);
              dirMap.set(k, {
                dir,
                baseUrl,
                enabled: !isDis,
                scriptSrcs: [],
                styleHrefs: [],
                mergedConfigs: {},
              });
            }
            return dirMap.get(k);
          };
          if (topDoc?.querySelectorAll) {
            topDoc.querySelectorAll('script[src*="extensions/third-party/"]').forEach((sc) => {
              const rawSrc = String(sc.getAttribute('src') || sc.src || '').trim();
              const m = rawSrc.match(/(.*extensions\/third-party\/([^/?#]+))/i);
              if (m && m[2]) {
                const dir = decodeURIComponent(m[2]);
                if (isSelfWorkshop(dir, dir)) return;
                const rec = ensureDirRec(dir, m[1].replace(/\/+$/, ''));
                if (rawSrc && !rec.scriptSrcs.includes(rawSrc)) rec.scriptSrcs.push(rawSrc);
              }
            });
            topDoc.querySelectorAll('link[href*="extensions/third-party/"]').forEach((lk) => {
              const rawHref = String(lk.getAttribute('href') || lk.href || '').trim();
              const m = rawHref.match(/(.*extensions\/third-party\/([^/?#]+))/i);
              if (m && m[2]) {
                const dir = decodeURIComponent(m[2]);
                if (isSelfWorkshop(dir, dir)) return;
                const rec = ensureDirRec(dir, m[1].replace(/\/+$/, ''));
                if (rawHref && !rec.styleHrefs.includes(rawHref)) rec.styleHrefs.push(rawHref);
              }
            });
          }
          const skipExtKeys = new Set([
            'regex', 'tavern_helper', 'JS-Slash-Runner', 'tavern_helper_scripts', 'disabledExtensions',
            'expressions', 'memory', 'variables', 'connectionManager', 'tts', 'translate', 'sd', 'caption',
            'vectors', 'rvc', 'websearch', 'quickReply', 'quickReplyV2', 'objectives', 'chromadb',
            'gallery', 'character_assets', 'bgm', 'sound', 'stt', 'summarize', 'author_note',
            'floatingPrompt', 'horde', 'extras', 'idle', 'live2d', 'vrm', 'timeline', 'dice',
            'speech_recognition', 'silero', 'elevenlabs', 'openai', 'novelai', 'kobold', 'claude', 'google',
          ]);
          const matchedEsKeys = new Set();
          for (const rec of dirMap.values()) {
            const dn = normKey(rec.dir);
            Object.entries(es).forEach(([k, v]) => {
              if (skipExtKeys.has(k) || !v || typeof v !== 'object') return;
              const kn = normKey(k);
              if (kn && (kn === dn || (kn.length >= 4 && (dn.includes(kn) || kn.includes(dn))))) {
                rec.mergedConfigs[k] = v;
                matchedEsKeys.add(k);
              }
            });
            const cfgKeys = Object.keys(rec.mergedConfigs);
            const initContent = JSON.stringify({
              name: rec.dir,
              source: 'third-party-git',
              enabled: rec.enabled,
              baseUrl: rec.baseUrl,
              scriptSrcs: rec.scriptSrcs,
              configKeys: cfgKeys,
              note: '勾选、预览、复制、送篮或发送时将自动同源拉取 manifest.json 与入口 JS 源码',
            }, null, 2);
            items.push({
              uid: `git_ext::${rec.dir}`,
              group: 'git_plugin',
              groupLabel: 'Git/第三方插件',
              kind: 'plugin',
              name: rec.dir,
              enabled: rec.enabled,
              content: initContent,
              filename: sanitizeAssetFilename(rec.dir, '_Git插件源码.txt'),
              tokens: estTok(initContent),
              _gitDir: rec.dir,
              _gitBaseUrl: rec.baseUrl,
              _gitScriptSrcs: rec.scriptSrcs,
              _gitConfig: cfgKeys.length ? rec.mergedConfigs : null,
              _gitHydrated: false,
              _gitHydrating: false,
            });
          }
          Object.entries(es).forEach(([k, v]) => {
            if (skipExtKeys.has(k) || matchedEsKeys.has(k) || !v || typeof v !== 'object' || isSelfWorkshop(k, k)) return;
            let cfgStr = '';
            try { cfgStr = JSON.stringify(v, null, 2); } catch { return; }
            if (cfgStr.length < 80) return;
            const isDis = disabledSet.has(`third-party/${k}`.toLowerCase()) || disabledSet.has(k.toLowerCase());
            const clippedCfg = cfgStr.length > 24000 ? `${cfgStr.slice(0, 24000)}\n... (配置已截断，原长 ${cfgStr.length} 字符)` : cfgStr;
            const content = `# 扩展配置（extensionSettings）：${k}\n状态：${isDis ? '已关闭' : '已启用'}\n\n\`\`\`json\n${clippedCfg}\n\`\`\``;
            items.push({
              uid: `git_ext_cfg::${k}`,
              group: 'git_plugin',
              groupLabel: 'Git/第三方插件',
              kind: 'plugin',
              name: k,
              enabled: !isDis,
              content,
              filename: sanitizeAssetFilename(k, '_插件配置.json'),
              tokens: estTok(content),
              _gitHydrated: true,
              _gitHydrating: false,
            });
          });
        } catch {}
        hostAssetsList = items;
        hostAssetsScanned = true;
        const validUids = new Set(items.map((x) => x.uid));
        for (const id of Array.from(hostSelectedIds)) {
          if (!validUids.has(id)) hostSelectedIds.delete(id);
        }
      } catch (err) {
        notify(`扫描酒馆正则/脚本失败: ${err?.message || err}`, 'warning');
      } finally {
        hostAssetsLoading = false;
      }
    }

    function getCheckedHostAssets() {
      return hostAssetsList.filter((a) => hostSelectedIds.has(a.uid));
    }

    async function fetchSameOriginText(url, timeoutMs = 4500) {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const fetcher = topWin?.fetch || (typeof fetch === 'function' ? fetch : null);
      if (!fetcher || !url) return '';
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
      try {
        const resp = await fetcher(url, { credentials: 'same-origin', signal: ctrl?.signal });
        if (!resp || !resp.ok) return '';
        return await resp.text();
      } catch {
        return '';
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function hydrateGitPluginAsset(item) {
      if (!item || item.group !== 'git_plugin' || item._gitHydrated || !item._gitBaseUrl) return item;
      if (item._gitHydratingPromise) return item._gitHydratingPromise;
      item._gitHydrating = true;
      item._gitHydratingPromise = (async () => {
        try {
          const base = String(item._gitBaseUrl || '').replace(/\/+$/, '');
          const manifestUrl = `${base}/manifest.json`;
          const manifestTxt = await fetchSameOriginText(manifestUrl, 4500);
          let manifestObj = null;
          if (manifestTxt) {
            try { manifestObj = JSON.parse(manifestTxt); } catch (err) { storageWarning('hydrateGitPluginAsset', err); }
          }
          if (manifestObj?.display_name) {
            item.name = String(manifestObj.display_name).trim() || item.name;
          }
          const candSrcs = [];
          const pushCand = (u) => {
            const s = String(u || '').trim();
            if (!s) return;
            const norm = s.split('?')[0];
            if (!candSrcs.some((x) => x.split('?')[0] === norm)) candSrcs.push(s);
          };
          (Array.isArray(item._gitScriptSrcs) ? item._gitScriptSrcs : []).forEach(pushCand);
          if (manifestObj?.js) {
            const rel = String(manifestObj.js).replace(/^\.?\/+/, '');
            pushCand(`${base}/${rel}`);
          }
          pushCand(`${base}/index.js`);

          const fetchedRaw = await Promise.all(
            candSrcs.map(async (srcUrl) => {
              const code = await fetchSameOriginText(srcUrl, 4500);
              return { srcUrl, code };
            })
          );
          const fetchedFiles = [];
          for (const { srcUrl, code } of fetchedRaw) {
            if (fetchedFiles.length >= 2) break;
            if (code && code.trim()) {
              const clipped = code.length > 90000
                ? `${code.slice(0, 90000)}\n/* ... 已截断，原文件共 ${code.length} 字符 ... */`
                : code;
              fetchedFiles.push({ url: srcUrl, chars: code.length, code: clipped });
            }
          }

          const sections = [
            `# Git/第三方插件只读源码：${item.name}`,
            `- 目录：${item._gitDir || item.name}`,
            `- 状态：${item.enabled ? '已启用' : '已关闭'}`,
            `- 路径：${base}`,
          ];
          if (manifestTxt) {
            sections.push(`## manifest.json\n\`\`\`json\n${manifestTxt.slice(0, 12000)}\n\`\`\``);
          }
          if (item._gitConfig && Object.keys(item._gitConfig).length) {
            let cfgTxt = '';
            try { cfgTxt = JSON.stringify(item._gitConfig, null, 2); } catch (err) { storageWarning('hydrateGitPluginAsset', err); }
            if (cfgTxt) {
              const clippedCfg = cfgTxt.length > 24000 ? `${cfgTxt.slice(0, 24000)}\n... (配置已截断，原长 ${cfgTxt.length} 字符)` : cfgTxt;
              sections.push(`## extensionSettings 配置\n\`\`\`json\n${clippedCfg}\n\`\`\``);
            }
          }
          if (fetchedFiles.length) {
            fetchedFiles.forEach((f) => {
              sections.push(`## 入口源码：${f.url}（${f.chars} 字符）\n\`\`\`javascript\n${f.code}\n\`\`\``);
            });
          } else {
            sections.push('## 源码拉取说明\n未能通过同源 fetch 读取入口 JS（可能受客户端沙盒或路径映射限制），仅附带以上元数据与配置。');
          }
          item.content = sections.join('\n\n');
          item.tokens = estTok(item.content);
          item._gitHydrated = true;
        } finally {
          item._gitHydrating = false;
          item._gitHydratingPromise = null;
        }
        return item;
      })();
      return item._gitHydratingPromise;
    }

    // 弹窗状态：{ mode: 'current_list' | 'current_edit' | 'entry', ... }
    let viewerState = null;

    function getHostActivePresetName() {
      return typeof MKW_PresetManager !== 'undefined' ? MKW_PresetManager.getActivePresetName() : '当前预设';
    }

    function getCurPresetName() {
      return String(targetPresetName || '').trim() || getHostActivePresetName();
    }

    function syncDraftFromHost(force = false) {
      const hostName = getHostActivePresetName();
      if (!targetPresetName) targetPresetName = hostName;
      const tName = getCurPresetName();
      if (!force && curDraftPresetName === tName && curDraftEntries.length > 0) return;
      // 仅对酒馆当前激活预设同步读取；非当前预设由 switchTargetPresetSilently 异步静默读取
      if (tName === hostName) {
        const readRes = typeof MKW_PresetManager !== 'undefined' ? MKW_PresetManager.readPresetEntries(tName) : null;
        const fresh = readRes?.ok && Array.isArray(readRes.entries)
          ? readRes.entries.map((e) => ({ ...e }))
          : [];
        const presetChanged = curDraftPresetName !== tName;
        curDraftPresetName = tName;
        curDraftEntries = fresh;
        if (force || presetChanged) {
          stagedOps = [];
          curSelectedIds = new Set(); // 默认 0 勾选，按需进入勾选或一键勾已启用
        }
      }
    }

    async function switchTargetPresetSilently(newName, forceReload = false) {
      const clean = String(newName || '').trim();
      if (!clean) return;
      if (!forceReload && clean === targetPresetName && curDraftPresetName === clean) return;
      const hostName = getHostActivePresetName();
      targetPresetName = clean;
      stagedOps = [];
      curSelectedIds = new Set(); // 切换目标预设一律默认 0 勾选
      lastAppliedCanUndo = false;
      lastAppliedOps = [];
      lastUndoRestored = false;
      if (clean === hostName) {
        syncDraftFromHost(true);
        render();
        return;
      }
      const res = typeof MKW_PresetAi?.readInstalledPresetSilently === 'function'
        ? await MKW_PresetAi.readInstalledPresetSilently(clean)
        : { ok: false, entries: [] };
      if (!res?.ok) {
        notify(res?.reason || `静默读取预设《${clean}》失败`, 'error');
        targetPresetName = hostName;
        syncDraftFromHost(true);
        render();
        return;
      }
      curDraftPresetName = clean;
      curDraftEntries = (res.entries || []).map((e) => ({ ...e }));
      notify(`已静默切换编辑目标至《${clean}》（酒馆当前预设未切换，默认 0 勾选）`, 'info');
      render();
    }

    function getCheckedExtCount() {
      return externalPresets.reduce((acc, ep) => {
        const s = (ep.selectedIds && typeof ep.selectedIds.size === 'number') ? ep.selectedIds.size : 0;
        return acc + s;
      }, 0);
    }

    function getCheckedWbItems() {
      return Array.from(wbSelectedMap.values());
    }

    async function persistBasket() {
      if (typeof saveScopedChatSession !== 'function') return;
      try {
        await saveScopedChatSession('preset_basket', GLOBAL_SESSION_KEY, basketFiles, '');
      } catch (err) { storageWarning('persistBasket', err); }
    }

    async function addFileToBasket({ name, content, tokens = 0, bytes = 0, enabled = true }) {
      const cleanName = String(name || 'attachment.txt').trim() || 'attachment.txt';
      const body = String(content || '');
      const toks = Number(tokens) || estTok(body);
      const byteLen = Number(bytes) > 0 ? Number(bytes) : estBytes(body);
      const item = {
        id: `bsk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        name: cleanName,
        content: body,
        tokens: toks,
        bytes: byteLen,
        enabled: enabled !== false,
        addedAt: Date.now(),
      };
      const idx = basketFiles.findIndex((x) => x.name === cleanName);
      if (idx !== -1) basketFiles[idx] = { ...item, id: basketFiles[idx].id };
      else basketFiles.push(item);
      await persistBasket();
      try { if (typeof MKW_FileLibrary !== 'undefined') await MKW_FileLibrary.migrateBasket(basketFiles); } catch {}
      return item;
    }

    async function ensureSessionLoaded(force = false) {
      if (isRunning) return;
      syncDraftFromHost(false);
      if (!force && sessionLoaded) return;
      sessionLoaded = true;
      if (typeof loadScopedChatSession === 'function') {
        try {
          const data = await loadScopedChatSession('preset_chat', GLOBAL_SESSION_KEY);
          if (isRunning) return;
          const archivedPreset = Array.isArray(data?.archivedHistory) ? data.archivedHistory : [];
          const activePreset = Array.isArray(data?.history) ? data.history : [];
          history = archivedPreset.concat(activePreset);
          summary = String(data?.summary || '');
          // v2.1.1 一次性空闲瘦身：若历史记录里仍有内联大文件全文，首帧后自动拆到独立存储并压缩主记录
          const hasHeavyInlineFiles = history.some((hm) => Array.isArray(hm?.generatedFiles) && hm.generatedFiles.some((gf) => gf && !gf._payloadExternalized && ((gf.beforeContent || '').length + (gf.afterContent || '').length) > 4096));
          if (hasHeavyInlineFiles && typeof savePresetFilePayload === 'function') {
            setTimeout(() => { if (!isRunning) persistSession().catch(() => {}); }, 1500);
          }
          // 自动无缝迁移旧版本按酒馆当前主预设存储的聊天记录到全局会话，防止升级后聊天记录“不见了”
          if (history.length === 0) {
            const legacyKey = getHostActivePresetName();
            if (legacyKey && legacyKey !== GLOBAL_SESSION_KEY) {
              const legacy = await loadScopedChatSession('preset_chat', legacyKey);
              if (Array.isArray(legacy?.history) && legacy.history.length > 0) {
                history = legacy.history;
                summary = String(legacy.summary || '');
                await saveScopedChatSession('preset_chat', GLOBAL_SESSION_KEY, history, summary);
              }
            }
          }
        } catch {
          history = [];
          summary = '';
        }
        try {
          const bData = await loadScopedChatSession('preset_basket', GLOBAL_SESSION_KEY);
          const rawB = Array.isArray(bData?.history) ? bData.history : [];
          basketFiles = rawB
            .filter((x) => x && x.name && typeof x.content === 'string')
            .map((x) => ({
              id: String(x.id || `bsk_${Math.random().toString(36).slice(2, 7)}`),
              name: String(x.name),
              content: String(x.content),
              tokens: Number(x.tokens) || estTok(x.content),
              bytes: Number(x.bytes) > 0 ? Number(x.bytes) : estBytes(x.content),
              enabled: x.enabled !== false,
              addedAt: Number(x.addedAt || Date.now()),
            }));
          if (basketFiles.length === 0 && history.length > 0) {
            const seenNames = new Set();
            for (let i = history.length - 1; i >= 0; i--) {
              const hm = history[i];
              if (!hm || hm.role !== 'user' || !Array.isArray(hm.sentAttachments)) continue;
              for (const sa of hm.sentAttachments) {
                if (!sa || !sa.name || !sa.content || seenNames.has(sa.name)) continue;
                seenNames.add(sa.name);
                basketFiles.unshift({
                  id: String(sa.id || `bsk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`),
                  name: String(sa.name),
                  content: String(sa.content),
                  tokens: Number(sa.tokens) || estTok(sa.content),
                  bytes: Number(sa.bytes) > 0 ? Number(sa.bytes) : estBytes(sa.content),
                  enabled: !sa.muted,
                  addedAt: Number(hm.timestamp || Date.now()),
                });
              }
            }
            if (basketFiles.length > 0) await persistBasket();
          }
          if (basketFiles.length > 0) {
            try { if (typeof MKW_FileLibrary !== 'undefined') await MKW_FileLibrary.migrateBasket(basketFiles); } catch {}
          }
          try { if (typeof MKW_FileLibrary !== 'undefined') await MKW_FileLibrary.loadLibrary(false); } catch {}
        } catch {
          basketFiles = [];
        }
      } else {
        history = [];
        summary = '';
        basketFiles = [];
      }
    }

    async function ensureGeneratedFilePayload(gf) {
      if (!gf || typeof gf !== 'object') return gf;
      if (gf._payloadExternalized && !gf.afterContent && gf._payloadKey && typeof loadPresetFilePayload === 'function') {
        const loaded = await loadPresetFilePayload(gf._payloadKey).catch(() => null);
        if (loaded) {
          gf.beforeContent = String(loaded.beforeContent || '');
          gf.afterContent = String(loaded.afterContent || '');
        }
      }
      return gf;
    }

    async function persistSession() {
      if (typeof saveScopedChatSession !== 'function') return;
      try {
        const hasPayloadStore = typeof savePresetFilePayload === 'function';
        const slimHistory = [];
        for (let mi = 0; mi < history.length; mi++) {
          const m = history[mi];
          if (!m || !Array.isArray(m.generatedFiles) || m.generatedFiles.length === 0 || !hasPayloadStore) {
            slimHistory.push(m);
            continue;
          }
          const slimFiles = [];
          for (let fi = 0; fi < m.generatedFiles.length; fi++) {
            const gf = m.generatedFiles[fi];
            if (!gf || typeof gf !== 'object') {
              slimFiles.push(gf);
              continue;
            }
            const bStr = typeof gf.beforeContent === 'string' ? gf.beforeContent : '';
            const aStr = typeof gf.afterContent === 'string' ? gf.afterContent : '';
            const bLen = Number.isFinite(gf._beforeLen) ? gf._beforeLen : bStr.length;
            const aLen = Number.isFinite(gf._afterLen) ? gf._afterLen : aStr.length;
            if ((bStr.length + aStr.length) > 4096) {
              const pKey = gf._payloadKey || `${m.id || m.timestamp || Date.now()}_${fi}_${Math.random().toString(36).slice(2, 6)}`;
              gf._payloadKey = pKey;
              gf._beforeLen = bLen;
              gf._afterLen = aLen;
              const saved = await savePresetFilePayload(pKey, { beforeContent: bStr, afterContent: aStr });
              if (saved) {
                gf._payloadExternalized = true;
                slimFiles.push({
                  ...gf,
                  beforeContent: '',
                  afterContent: '',
                  _beforeLen: bLen,
                  _afterLen: aLen,
                  _payloadKey: pKey,
                  _payloadExternalized: true,
                });
                continue;
              }
            }
            slimFiles.push(gf);
          }
          slimHistory.push({ ...m, generatedFiles: slimFiles });
        }
        await saveScopedChatSession('preset_chat', GLOBAL_SESSION_KEY, slimHistory, summary);
      } catch (err) { storageWarning('persistSession', err); }
    }

    async function loadWbBookList() {
      wbLoading = true;
      try {
        const allNames = typeof listWorldbookNames === 'function' ? await listWorldbookNames() : [];
        const _cInfo = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : null;
      const bound = _cInfo?.boundBook || _cInfo?.boundWorldbook || '';
        const selectedBooks = new Set(Array.from(wbSelectedMap.values()).map((v) => String(v.book || '')));
        const sortedOthers = (Array.isArray(allNames) ? allNames : [])
          .filter((n) => n && n !== bound)
          .sort((a, b) => {
            const sa = selectedBooks.has(a);
            const sb = selectedBooks.has(b);
            if (sa !== sb) return sa ? -1 : 1;
            return a.localeCompare(b, 'zh-CN');
          });
        const uniq = Array.from(new Set([...(bound ? [bound] : []), ...sortedOthers].filter(Boolean)));
        wbBooks = uniq.map((n) => ({ name: n, isBound: Boolean(bound && n === bound) }));
      } catch {
        wbBooks = [];
      } finally {
        wbLoading = false;
      }
    }

    async function loadWbEntriesForBook(bookName) {
      if (!bookName) return [];
      try {
        const data = typeof loadWorldbookData === 'function' ? await loadWorldbookData(bookName) : null;
        const rawEntries = data?.entries ? (typeof sortEntriesInHostOrder === 'function' ? sortEntriesInHostOrder(data.entries) : Object.values(data.entries)) : [];
        const list = rawEntries.map((e, idx) => ({
          uid: String(e?.uid ?? idx),
          index: idx + 1,
          name: String(e?.comment || e?.name || (Array.isArray(e?.key) && e.key[0]) || `条目 #${idx + 1}`).trim(),
          keys: Array.isArray(e?.key) ? e.key : [],
          keysecondary: Array.isArray(e?.keysecondary) ? e.keysecondary : [],
          content: String(e?.content || ''),
          enabled: !e?.disable,
        }));
        wbEntriesCache.set(bookName, list);
        return list;
      } catch {
        wbEntriesCache.set(bookName, []);
        return [];
      }
    }

    const _psUiWbSearchTextCache = new WeakMap();
    function getPsUiWbSearchText(e) {
      const cached = _psUiWbSearchTextCache.get(e);
      if (cached !== undefined) return cached;
      const parts = [e.name || e.comment || ''];
      if (Array.isArray(e.keys)) parts.push(...e.keys);
      if (Array.isArray(e.keysecondary)) parts.push(...e.keysecondary);
      parts.push(e.content || '');
      const text = parts.map((v) => String(v ?? '')).join('\n').toLowerCase();
      _psUiWbSearchTextCache.set(e, text);
      return text;
    }
    function matchPresetWbEntry(e, q) {
      if (!q || !e) return true;
      return getPsUiWbSearchText(e).includes(String(q).toLowerCase());
    }

    function getPresetWbCardKey() {
      try {
        if (typeof getCurrentCharacterKeyFast === 'function') return String(getCurrentCharacterKeyFast() || '');
      } catch {}
      return '';
    }

    function persistPresetWbSelectionRefs(cardKeyOverride = '') {
      const cardKey = String(cardKeyOverride || getPresetWbCardKey() || '');
      if (!cardKey) return;
      const refs = Array.from(wbSelectedMap.values())
        .map((v) => ({ book: String(v?.book || ''), uid: String(v?.uid ?? '') }))
        .filter((r) => r.book);
      try {
        cfg = updateConfig((draft) => {
          if (!draft.context || typeof draft.context !== 'object') draft.context = {};
          const map = draft.context.presetWorldbookSelectionRefsByCard && typeof draft.context.presetWorldbookSelectionRefsByCard === 'object'
            ? { ...draft.context.presetWorldbookSelectionRefsByCard }
            : {};
          if (refs.length > 0) map[cardKey] = refs;
          else delete map[cardKey];
          draft.context.presetWorldbookSelectionRefsByCard = map;
        }, { fieldGroup: 'context' });
      } catch {}
    }

    async function restorePresetWbSelectionRefs(cardKeyOverride = '') {
      if (wbSelectedMap.size > 0) return;
      const cardKey = String(cardKeyOverride || getPresetWbCardKey() || '');
      if (!cardKey) return;
      const map = cfg?.context?.presetWorldbookSelectionRefsByCard;
      const refs = map && Array.isArray(map[cardKey]) ? map[cardKey] : [];
      if (refs.length === 0) return;
      const byBook = new Map();
      refs.forEach((r) => {
        if (!r || !r.book) return;
        const bn = String(r.book);
        if (!byBook.has(bn)) byBook.set(bn, new Set());
        byBook.get(bn).add(String(r.uid));
      });
      let changed = false;
      await Promise.all(Array.from(byBook.keys()).map(async (bn) => {
        if (!wbEntriesCache.has(bn)) {
          if (wbBooks.some((b) => b.name === bn)) {
            try { await loadWbEntriesForBook(bn); } catch {}
          }
        }
        const list = wbEntriesCache.get(bn) || [];
        const want = byBook.get(bn);
        list.forEach((ent) => {
          if (want.has(String(ent.uid))) {
            wbSelectedMap.set(`${bn}::${ent.uid}`, { book: bn, uid: ent.uid, name: ent.name, keys: ent.keys, content: ent.content, enabled: ent.enabled, tokens: estTok(ent.content) });
            changed = true;
          }
        });
      }));
      if (changed) {
        await loadWbBookList();
        render();
      }
    }

    async function preloadPresetWbSearchEntries(rawQ) {
      const q = String(rawQ || '').trim().toLowerCase();
      if (q.length < 2 || q === wbSearchPreloadQ) return;
      wbSearchPreloadQ = q;
      const names = wbBooks.map((b) => b.name).filter((n) => !wbEntriesCache.has(n) && !wbSearchPreloadInflight.has(n)).slice(0, 50);
      if (names.length === 0) return;
      wbSearchPreloadActive = true;
      const myGen = ++wbSearchPreloadGen;
      let idx = 0;
      const worker = async () => {
        while (idx < names.length && myGen === wbSearchPreloadGen) {
          const n = names[idx++];
          wbSearchPreloadInflight.add(n);
          try {
            await loadWbEntriesForBook(n);
          } catch {
          } finally {
            wbSearchPreloadInflight.delete(n);
          }
          if (myGen === wbSearchPreloadGen && wbSearch.trim()) schedulePresetSearchRender();
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(4, names.length) }, () => worker()));
      } finally {
        if (myGen === wbSearchPreloadGen) wbSearchPreloadActive = false;
      }
    }

    function stageOperationsToDraft(ops = []) {
      const list = Array.isArray(ops) ? ops.filter(Boolean).map((op, i) => {
        if (String(op.action || '').toLowerCase() === 'add' && !op.id) {
          return { ...op, id: `mkw_ai_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 5)}` };
        }
        return { ...op };
      }) : [];
      if (list.length === 0) return { ok: false, appliedCount: 0, patchMisses: [] };
      const sim = MKW_PresetAi.applyOpsToDraftEntries(curDraftEntries, list);
      curDraftEntries = sim.entries;
      list.forEach((op) => {
        stagedOps.push({ ...op });
        if (op.action === 'add' && op.id) curSelectedIds.add(String(op.id));
      });
      return { ok: true, appliedCount: sim.appliedCount, patchMisses: sim.patchMisses };
    }

    async function handleApplyDraftToTavern(cloneAsName = '') {
      if (stagedOps.length === 0) {
        notify('当前草稿暂无待应用改动', 'info');
        return;
      }
      const tName = getCurPresetName();
      const applyFn = typeof MKW_PresetManager?.applyPresetOperationsToTarget === 'function'
        ? () => MKW_PresetManager.applyPresetOperationsToTarget(tName, stagedOps, cloneAsName ? { cloneAsName } : {})
        : () => Promise.resolve(MKW_PresetManager.applyPresetOperations(stagedOps, cloneAsName ? { cloneAsName } : {}));
      const res = await applyFn();
      if (!res?.ok) {
        notify(res?.reason || '应用草稿失败', 'error');
        return;
      }
      if (cloneAsName) {
        notify(res.downloaded ? `已导出专版预设《${cloneAsName}.json》` : `已另存为专版《${cloneAsName}》，原预设未受影响`, 'success');
      } else {
        const cnt = stagedOps.length;
        lastAppliedOps = stagedOps.map((op) => ({ ...op }));
        stagedOps = [];
        lastAppliedCanUndo = true;
        lastUndoRestored = false;
        if (res.silentNonActive) {
          const applied = lastAppliedOps;
          await switchTargetPresetSilently(tName, true);
          lastAppliedOps = applied;
          lastAppliedCanUndo = !res.downloaded;
          notify(res.downloaded
            ? `已导出修改后的《${tName}.json》（离线兜底）`
            : `已静默应用 ${cnt} 处改动到《${tName}》（建议切过去确认无误后顺手点一下酒馆保存）`, 'success');
        } else {
          syncDraftFromHost(true);
          notify(`已应用 ${cnt} 处改动到《${tName}》（建议确认无误后去酒馆预设栏点一下保存确保落盘）`, 'success');
        }
        try {
          if (typeof MKW_BackstageLedger !== 'undefined') {
            const sp = typeof MKW_Personas !== 'undefined' ? MKW_Personas.buildSpeakerMeta('preset', '') : { name: '冷静工具人' };
            const cInfo = typeof getCurrentCharInfo === 'function' ? getCurrentCharInfo() : {};
            MKW_BackstageLedger.record({
              dept: 'preset',
              actor: sp.name,
              cardName: cInfo?.name || '',
              summary: `向预设《${tName}》应用了 ${cnt} 处条目改动`,
            });
          }
        } catch {}
      }
      render();
    }

    async function handleExportActivePreset() {
      const tName = getCurPresetName();
      if (typeof MKW_PresetManager === 'undefined') {
        notify('当前环境不支持预设导出', 'error');
        return;
      }
      const res = typeof MKW_PresetManager.exportPresetFullByName === 'function'
        ? await MKW_PresetManager.exportPresetFullByName(tName, { download: true })
        : MKW_PresetManager.exportActivePresetFull({ download: true });
      if (!res?.ok) {
        notify(res?.reason || '导出当前预设失败', 'error');
        return;
      }
      const extraInfo = [
        `${res.promptCount || 0} 条提示词`,
        res.regexCount > 0 ? `${res.regexCount} 条正则` : '',
        res.scriptCount > 0 ? `${res.scriptCount} 个脚本` : '',
      ].filter(Boolean).join(' · ');
      notify(`已导出《${res.name}》备份（${extraInfo}）`, 'success');
      render();
    }

    // 自适配屏幕的独立弹窗（严格限制在 #mkw_preset_mount 内部，绝不被顶栏遮挡或溢出底部）
    let _psBaseCoreCache = { key: '', ts: 0, tok: 0 };
    let _psMemInjWarn = { key: '', ts: 0, tokens: 0, chars: 0, pending: false };
    const _psDraftArrRevMap = new WeakMap();
    let _psDraftArrRevSeq = 1;
    function _getPsDraftEntriesRev(arr) {
      if (!Array.isArray(arr) || arr.length === 0) return 0;
      let r = _psDraftArrRevMap.get(arr);
      if (!r) { r = ++_psDraftArrRevSeq; _psDraftArrRevMap.set(arr, r); }
      return r;
    }

    function computeGlobalTokenBudget() {
      const pt = getPresetToolsCfg();
      const isProfileMode = isPresetProfileModeNow();
      const toolsEffectivelyActive = Boolean(pt.enabled) && !isProfileMode;
      const activeP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
        ? MKW_Personas.getActivePersona('preset', '')
        : null;
      const cfgNow = loadConfig();
      const route = resolveModuleRoute(cfgNow, 'preset');
      const curPresetNameNow = getCurPresetName();
      const cardKeyNow = getCurrentCharacterKeyFast();
      const lastHistMsg = history.length > 0 ? history[history.length - 1] : null;
      const toolsSelKey = toolsEffectivelyActive && Array.isArray(pt.selected) ? pt.selected.join(',') : '';
      const baseCacheKey = `${curPresetNameNow}|${cardKeyNow}|${activeP?.id || 'tool'}|${toolsSelKey}|${route.memMode}|${summary.length}:${_mkwFastStrHash(summary)}|${cfgNow?.activeLlmPresetId || ''}|${history.length}|${lastHistMsg?.timestamp || lastHistMsg?.ts || 0}`;
      const nowMs = Date.now();
      let baseCoreTok = 0;
      if (_psBaseCoreCache.key === baseCacheKey && (nowMs - _psBaseCoreCache.ts) < 3000) {
        baseCoreTok = _psBaseCoreCache.tok;
      } else {
        const defs = toolsEffectivelyActive ? MKW_PresetTools.getToolDefinitions(pt.selected, 'preset') : [];
        const args = { dept: 'preset', cardKey: cardKeyNow, cardName: getCurrentCharInfo()?.name || '', consumeReturnTip: false };
        baseCoreTok = [
          MKW_PresetAi.PRESET_AI_SYSTEM_PROMPT,
          activeP ? MKW_Personas.buildPersonaSystemBlock(args) : '',
          MKW_Personas.buildHandoffGuideBlock('preset'),
          MKW_Personas.buildShiftRosterBlock({ ...args, existingRoomMsgs: history }),
          MKW_PresetAi.collectTavernRuntimeManifest(curPresetNameNow),
          route.memMode !== 'disabled' ? summary : '',
          JSON.stringify(jbBuildMessages('preset', 'preset')),
          defs.length ? JSON.stringify(defs) : '',
        ].reduce((n, part) => n + estTok(part), 0);
        _psBaseCoreCache = { key: baseCacheKey, ts: nowMs, tok: baseCoreTok };
      }
      const base = baseCoreTok + estTok(container.querySelector('#mkw_ps_input')?.value || '');
      const psMemWarnKey = String(activeP?.id || '') + '|' + String(cardKeyNow || '');
      const psMemWarnFresh = _psMemInjWarn.key === psMemWarnKey && (nowMs - _psMemInjWarn.ts) < 5000;
      if (activeP?.id && !psMemWarnFresh && !_psMemInjWarn.pending
        && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.estimateCrossCardMemoryInjection === 'function') {
        _psMemInjWarn = { ..._psMemInjWarn, pending: true };
        Promise.resolve(MKW_Personas.estimateCrossCardMemoryInjection({ dept: 'preset', cardKey: cardKeyNow })).then((st) => {
          _psMemInjWarn = { key: psMemWarnKey, ts: Date.now(), tokens: Number(st?.tokens) || 0, chars: Number(st?.chars) || 0, pending: false };
          try {
            const tokEl = container.querySelector('#mkw_ps_tok_bar');
            if (tokEl) tokEl.textContent = buildPsTokenBarText(computeGlobalTokenBudget());
          } catch {}
        }).catch(() => { _psMemInjWarn.pending = false; });
      }
      const memoryTokens = _psMemInjWarn.key === psMemWarnKey ? (Number(_psMemInjWarn.tokens) || 0) : 0;
      const memoryWarnLimit = (typeof MKW_Personas !== 'undefined' && Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS) > 0)
        ? Number(MKW_Personas.PERSONA_MEMORY_INJECTION_WARN_TOKENS)
        : 100000;
      const memoryOver = memoryTokens > memoryWarnLimit;

      let curTok = 0;
      curDraftEntries.forEach((e) => { if (curSelectedIds.has(String(e.id))) curTok += estTok(e.content); });
      let extTok = 0;
      externalPresets.forEach((ep) => {
        const s = ep.selectedIds;
        (ep.entries || []).forEach((e) => {
          if (s && typeof s.has === 'function' && s.has(String(e.id))) extTok += estTok(e.content);
        });
      });
      const presets = curTok + extTok;

      let wbTok = 0;
      wbSelectedMap.forEach((w) => {
        const cachedTok = Number(w.tokens);
        wbTok += (Number.isFinite(cachedTok) && cachedTok > 0) ? cachedTok : estTok(w.content);
      });
      let hostTok = 0;
      getCheckedHostAssets().forEach((h) => { hostTok += (Number(h.tokens) || estTok(h.content)); });
      const chatFloorInfo = (chatFloorCfg.enabled && typeof MKW_PresetAi !== 'undefined' && typeof MKW_PresetAi.collectChatFloorsContext === 'function')
        ? MKW_PresetAi.collectChatFloorsContext(chatFloorCfg)
        : { tokens: 0 };
      const worldbook = wbTok + hostTok + (Number(chatFloorInfo.tokens) || 0);

      const visFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
        ? MKW_Personas.computeVisibleMessageFlags(history, 'preset', '')
        : history.map(() => true);
      let histTok = 0;
      let histImgCount = 0;
      for (let i = 0; i < history.length; i++) {
        if (!visFlags[i]) continue;
        const m = history[i];
        if (!m || m.isMemNotice || m.isError || m.archivedInSummary || m.role === 'notice') continue;
        histTok += estTok(m.content);
        if (m.role === 'user' && Array.isArray(m.sentImages)) {
          for (const im of m.sentImages) {
            if (im && im.dataUrl && !im.muted) histImgCount++;
          }
        }
      }

      let attTok = 0;
      basketFiles.forEach((bf) => { if (bf && bf.enabled) attTok += (Number(bf.tokens) || estTok(bf.content)); });
      const enabledBasket = basketFiles.filter((bf) => bf && bf.enabled && bf.content);
      let directBasketTokens = 0;
      let directBasketBytes = 0;
      let basket = 0;
      let catalogCount = 0;
      enabledBasket.forEach((bf) => {
        const fTok = Number(bf.tokens) || estTok(bf.content);
        const fBytes = Number(bf.bytes) > 0 ? Number(bf.bytes) : estBytes(bf.content);
        directBasketTokens += fTok;
        directBasketBytes += fBytes;
        if (shouldUseOnDemandCatalogFile(bf, { toolsActive: toolsEffectivelyActive })) {
          catalogCount += 1;
          basket += 80;
        } else {
          basket += fTok;
        }
      });
      const isIndexLikely = catalogCount > 0;

      const imgCount = route.endpoint?.supportsVision === false ? 0 : Math.min(4, pendingImages.length + histImgCount);
      const images = imgCount * 1000;

      const total = base + presets + worldbook + histTok + basket + images + memoryTokens;
      const directTotal = base + presets + worldbook + histTok + directBasketTokens + images + memoryTokens;
      const level = total > 800000 ? 'high' : (total >= 350000 ? 'warn' : 'normal');

      return {
        base,
        presets,
        curTok,
        extTok,
        wbTok,
        hostTok,
        attTok,
        chatFloorInfo,
        worldbook,
        history: histTok,
        basket,
        images,
        imgCount,
        total,
        directTotal,
        directBasketBytes,
        directBasketTokens,
        isIndexLikely,
        catalogCount,
        isProfileMode,
        toolsSwitchOn: Boolean(pt.enabled),
        enabledBasketCount: enabledBasket.length,
        toolsEnabled: toolsEffectivelyActive,
        level,
        memoryTokens,
        memoryChars: _psMemInjWarn.key === psMemWarnKey ? (Number(_psMemInjWarn.chars) || 0) : 0,
        memoryOver,
      };
    }

    function renderViewerModalHtml() {
      return MKW_PresetStudioTemplates.renderViewerModalHtml({
        viewerState,
        pendingGuardSend,
        computeGlobalTokenBudget,
        getCurPresetName,
        stagedOps,
        curDraftEntries,
        curSelectedIds,
      });
    }

    function renderExtDrawerHtml() {
      if (!activeExtId && externalPresets.length > 0) activeExtId = externalPresets[0].id;
      return MKW_PresetStudioTemplates.renderExtDrawerHtml({ externalPresets, activeExtId, extPresetPageLimits, targetPresetName: getCurPresetName() });
    }

    function renderWbDrawerHtml() {
      const qNow = wbSearch.trim().toLowerCase();
      if (qNow !== wbLastSearchQ) {
        wbLastSearchQ = qNow;
        wbSearchAutoSuppressed.clear();
        wbSearchAutoExpanded.forEach((bn) => wbExpandedBooks.delete(bn));
        wbSearchAutoExpanded.clear();
      }
      if (qNow) {
        if (qNow.length >= 2) void preloadPresetWbSearchEntries(qNow);
        // 搜索命中很多书时不能全部自动展开（会瞬间渲染上千条目导致卡顿）；最多自动展开 1 本
        let autoExpandedCount = 0;
        for (const b of wbBooks) {
          if (!b || !b.name || autoExpandedCount >= 1) continue;
          const cached = wbEntriesCache.get(b.name);
          if (!Array.isArray(cached)) continue;
          const hit = cached.some((e) => matchPresetWbEntry(e, qNow));
          if (hit && !wbExpandedBooks.has(b.name) && !wbSearchAutoSuppressed.has(b.name)) {
            wbExpandedBooks.add(b.name);
            wbSearchAutoExpanded.add(b.name);
            autoExpandedCount++;
            if (!wbBookPageLimits.has(b.name)) wbBookPageLimits.set(b.name, 150);
          }
        }
      } else if (wbSearchAutoExpanded.size > 0) {
        wbSearchAutoExpanded.forEach((bn) => wbExpandedBooks.delete(bn));
        wbSearchAutoExpanded.clear();
      }
      return MKW_PresetStudioTemplates.renderWbDrawerHtml({
        wbSearch, wbBooks, wbEntriesCache, wbSelectedMap, wbLoading,
        wbExpandedBooks, wbLoadingBooks, wbBookPageLimits,
      });
    }

    function buildOpDiffHtml(op, curById) {
      return MKW_PresetStudioTemplates.buildOpDiffHtml(op, curById);
    }

    function renderBasketDrawerHtml() {
      let sharedLibraryFiles = [];
      try { if (typeof MKW_FileLibrary !== 'undefined') sharedLibraryFiles = MKW_FileLibrary.getCached(); } catch {}
      return MKW_PresetStudioTemplates.renderBasketDrawerHtml({ basketFiles, sharedLibraryFiles });
    }

    function renderHostAssetsDrawerHtml() {
      return MKW_PresetStudioTemplates.renderHostAssetsDrawerHtml({
        hostAssetsSearch, hostAssetsList, hostSelectedIds, drawerFoldState, hostAssetsLoading,
        getCheckedHostAssets, getPresetToolsCfg,
      });
    }

    function savePresetToolsCfg(patch) {
      if (typeof updateConfig === 'function') {
        let next = null;
        const updated = updateConfig((draft) => {
          const pt = draft?.presetTools && typeof draft.presetTools === 'object' ? draft.presetTools : {};
          const defSel = typeof MKW_PresetTools !== 'undefined'
            ? MKW_PresetTools.RECOMMENDED_IDS
            : ['search_presets', 'inspect_regex_scripts', 'read_file_basket', 'sample_chat_floors', 'test_regex_live', 'dry_run_preset_patch', 'search_worldbook_entries', 'inspect_card_overview', 'read_asset_full', 'search_asset_references', 'dry_run_asset_operations'];
          const curSelected = Array.isArray(pt.selected) ? pt.selected.map(String) : [...defSel];
          const curMaxRounds = Number.isFinite(Number(pt.maxRounds)) ? Math.max(0, Math.round(Number(pt.maxRounds))) : 4;
          next = {
            enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(pt.enabled),
            maxRounds: patch.maxRounds !== undefined ? Math.max(0, Math.min(99, Math.round(Number(patch.maxRounds)))) : curMaxRounds,
            selected: Array.isArray(patch.selected) ? Array.from(new Set(patch.selected.map(String))) : curSelected,
          };
          draft.presetTools = next;
        }, { fieldGroup: 'preset' });
        if (typeof cfg !== 'undefined' && updated && typeof updated === 'object') cfg = updated;
        else if (typeof cfg !== 'undefined' && cfg && typeof cfg === 'object' && next) cfg.presetTools = next;
        return next || getPresetToolsCfg();
      }
      if (typeof loadConfig !== 'function' || typeof saveConfig !== 'function') return getPresetToolsCfg();
      const c = loadConfig();
      const cur = getPresetToolsCfg();
      const next = {
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
        maxRounds: patch.maxRounds !== undefined ? Math.max(0, Math.min(99, Math.round(Number(patch.maxRounds)))) : cur.maxRounds,
        selected: Array.isArray(patch.selected) ? Array.from(new Set(patch.selected.map(String))) : cur.selected,
      };
      c.presetTools = next;
      saveConfig(c);
      if (typeof cfg !== 'undefined' && cfg && typeof cfg === 'object') cfg.presetTools = next;
      return next;
    }

    function renderToolsDrawerHtml() {
      return MKW_PresetStudioTemplates.renderToolsDrawerHtml({ getPresetToolsCfg, toolConfirmStep, drawerFoldState });
    }

    function buildUnseenTipHtml() {
      return MKW_PresetStudioTemplates.buildUnseenTipHtml({ getPresetToolsCfg, curSelectedIds, wbSelectedMap, hostSelectedIds });
    }

    function bindToolsDrawerEvents(rootEl) {
      const cand = rootEl || container.querySelector('#mkw_ps_tools_drawer');
      const scope = (cand && cand.querySelector('#mkw_ps_tools_toggle_btn')) ? cand : container;
      if (!scope) return;
      scope.querySelector('#mkw_ps_tools_close_btn')?.addEventListener('click', () => {
        drawerMode = '';
        toolConfirmStep = 0;
        render();
      });
      scope.querySelector('#mkw_ps_tools_toggle_btn')?.addEventListener('click', () => {
        const pt = getPresetToolsCfg();
        if (pt.enabled) {
          savePresetToolsCfg({ enabled: false });
          toolConfirmStep = 0;
          notify('已关闭统筹「注入工具」（恢复单次请求）', 'info');
          refreshToolsDrawerInPlace();
        } else {
          toolConfirmStep = 1;
          refreshToolsDrawerInPlace();
        }
      });
      scope.querySelector('#mkw_ps_tools_cfm_cancel')?.addEventListener('click', () => {
        toolConfirmStep = 0;
        refreshToolsDrawerInPlace();
      });
      scope.querySelector('#mkw_ps_tools_cfm1_next')?.addEventListener('click', () => {
        toolConfirmStep = 2;
        refreshToolsDrawerInPlace();
      });
      scope.querySelector('#mkw_ps_tools_cfm2_ok')?.addEventListener('click', () => {
        savePresetToolsCfg({ enabled: true });
        toolConfirmStep = 0;
        notify('🔧 已开启统筹「注入工具」（仅统筹页签生效，可随时点停止）', 'success');
        refreshToolsDrawerInPlace();
      });
      scope.querySelectorAll('.mkw-ps-round-preset').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = Math.max(0, Math.round(Number(btn.dataset.rounds) || 0));
          savePresetToolsCfg({ maxRounds: val });
          notify(val === 0 ? '已设置统筹工具最大轮数：不限制' : `已设置统筹工具最多自动调用 ${val} 轮（共 ≤ ${val + 1} 次请求）`, 'info');
          refreshToolsDrawerInPlace();
        });
      });
      const applyCustomRounds = () => {
        const inp = scope.querySelector('#mkw_ps_tools_custom_rounds');
        const raw = Number(inp?.value);
        if (!Number.isFinite(raw) || raw < 1) {
          notify('请输入 1~99 之间的正整数轮数', 'warn');
          return;
        }
        const val = Math.min(99, Math.max(1, Math.round(raw)));
        savePresetToolsCfg({ maxRounds: val });
        notify(`已自定义统筹工具最多自动调用 ${val} 轮（共 ≤ ${val + 1} 次请求）`, 'info');
        refreshToolsDrawerInPlace();
      };
      scope.querySelector('#mkw_ps_tools_custom_apply')?.addEventListener('click', applyCustomRounds);
      scope.querySelector('#mkw_ps_tools_custom_rounds')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyCustomRounds();
        }
      });
      scope.querySelector('#mkw_ps_tools_reset_rec')?.addEventListener('click', () => {
        const rec = typeof MKW_PresetTools !== 'undefined'
          ? [...MKW_PresetTools.RECOMMENDED_IDS]
          : ['search_presets', 'inspect_regex_scripts', 'read_file_basket', 'sample_chat_floors', 'test_regex_live', 'dry_run_preset_patch'];
        savePresetToolsCfg({ selected: rec });
        notify(`已恢复推荐默认 ${rec.length} 件套工具`, 'info');
        refreshToolsDrawerInPlace();
      });
      scope.querySelectorAll('.mkw-ps-tool-pack').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pk = String(btn.dataset.pack || '');
          if (pk === 'all') {
            const allIds = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.CATALOG.map((t) => t.id) : [];
            savePresetToolsCfg({ selected: allIds });
            notify(`已全选全部 ${allIds.length} 个统筹只读工具`, 'info');
            refreshToolsDrawerInPlace();
            return;
          }
          const packObj = typeof MKW_PresetTools !== 'undefined' ? MKW_PresetTools.TOOL_PACKS?.[pk] : null;
          if (packObj && Array.isArray(packObj.ids)) {
            savePresetToolsCfg({ selected: [...packObj.ids] });
            notify(`已切换至「${packObj.label}」套餐（${packObj.ids.length} 个工具）`, 'info');
            refreshToolsDrawerInPlace();
          }
        });
      });
      scope.querySelectorAll('.mkw-ps-fold').forEach((det) => {
        det.addEventListener('toggle', () => {
          const fk = String(det.dataset.foldKey || '');
          if (fk) drawerFoldState[fk] = Boolean(det.open);
        });
      });
      scope.querySelectorAll('.mkw-ps-tool-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const cur = new Set(getPresetToolsCfg().selected);
          if (chk.checked) cur.add(chk.value);
          else cur.delete(chk.value);
          savePresetToolsCfg({ selected: Array.from(cur) });
          refreshToolsDrawerInPlace();
        });
      });
    }

    function refreshToolsDrawerInPlace() {
      const oldDrawer = container.querySelector('#mkw_ps_tools_drawer');
      if (!oldDrawer || !oldDrawer.parentNode || !oldDrawer.querySelector('#mkw_ps_tools_toggle_btn')) {
        render();
        return;
      }
      const savedScroll = oldDrawer.scrollTop || 0;
      const rawHtml = renderToolsDrawerHtml().trim();
      const openEnd = rawHtml.indexOf('>');
      const closeStart = rawHtml.lastIndexOf('</div>');
      if (openEnd < 0 || closeStart <= openEnd) {
        render();
        return;
      }
      const ptNow = getPresetToolsCfg();
      oldDrawer.style.borderColor = ptNow.enabled ? 'var(--tr-accent)' : 'var(--tr-bd)';
      oldDrawer.innerHTML = rawHtml.slice(openEnd + 1, closeStart);
      oldDrawer.scrollTop = savedScroll;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { oldDrawer.scrollTop = savedScroll; });
      }
      bindToolsDrawerEvents(oldDrawer);

      const pt = getPresetToolsCfg();
      const ptOn = Boolean(pt?.enabled);
      const ptSelectedCount = Array.isArray(pt?.selected) ? pt.selected.length : 0;
      const ptActive = ptOn && ptSelectedCount > 0;

      const toolsBtn = container.querySelector('#mkw_ps_btn_tools');
      if (toolsBtn) {
        toolsBtn.className = `tr-btn xs ${ptOn ? '' : 'sec'}`;
        toolsBtn.textContent = `🔧 工具${ptOn ? `(${ptSelectedCount})` : ''}`;
      }

      const topToggleBtn = container.querySelector('#mkw_ps_top_toggle');
      if (topToggleBtn) {
        const activeP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
          ? MKW_Personas.getActivePersona('preset', '')
          : null;
        const personaShort = activeP ? (activeP.nickname || activeP.name || '统筹') : '工具人';
        const isTopOpen = Boolean(topPanelOpen || drawerMode);
        topToggleBtn.innerHTML = `${ptActive ? '<span style="width:6px;height:6px;border-radius:50%;background:#10b981;display:inline-block;flex-shrink:0;"></span>' : (ptOn ? '<span style="width:6px;height:6px;border-radius:50%;background:#f59e0b;display:inline-block;flex-shrink:0;" title="已开启但未勾选任何工具"></span>' : '')}<span>${isTopOpen ? '▴ 收起' : '▾ 面板'} · ${esc(personaShort)}</span>`;
      }

      const newUnseenHtml = buildUnseenTipHtml().trim();
      const oldTip = container.querySelector('#mkw_ps_unseen_tip');
      if (newUnseenHtml && oldTip) {
        const tOpenEnd = newUnseenHtml.indexOf('>');
        const tCloseStart = newUnseenHtml.lastIndexOf('</div>');
        if (tOpenEnd > 0 && tCloseStart > tOpenEnd) {
          oldTip.innerHTML = newUnseenHtml.slice(tOpenEnd + 1, tCloseStart);
        }
      } else if (newUnseenHtml && !oldTip) {
        const doc = container.ownerDocument || document;
        const tipTmp = doc.createElement('div');
        tipTmp.innerHTML = newUnseenHtml;
        const nextTip = tipTmp.firstElementChild;
        if (nextTip && oldDrawer.parentNode && typeof oldDrawer.parentNode.insertBefore === 'function') {
          oldDrawer.parentNode.insertBefore(nextTip, oldDrawer.nextSibling || null);
        }
      } else if (!newUnseenHtml && oldTip && oldTip.parentNode && typeof oldTip.parentNode.removeChild === 'function') {
        oldTip.parentNode.removeChild(oldTip);
      }
    }

    function computeActiveImageWindowKeys() {
      const keys = new Set();
      let wRemain = typeof ATT_IMAGE_SLIDING_WINDOW === 'number' ? ATT_IMAGE_SLIDING_WINDOW : 4;
      for (let hi = history.length - 1; hi >= 0; hi--) {
        const hm = history[hi];
        if (!hm || hm.role !== 'user' || !Array.isArray(hm.sentImages)) continue;
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isOtherPersonaPureChatMsg === 'function'
            && MKW_Personas.isOtherPersonaPureChatMsg(hm, history[hi + 1], 'preset', '')) {
          continue;
        }
        for (let ii = hm.sentImages.length - 1; ii >= 0; ii--) {
          const him = hm.sentImages[ii];
          if (!him || !him.dataUrl || him.muted) continue;
          if (him.forceWake || wRemain > 0) {
            keys.add(`${hi}:${ii}`);
            wRemain = Math.max(0, wRemain - 1);
          }
        }
      }
      return keys;
    }

    const _psMsgHtmlCache = new WeakMap();
    function _computePsSingleMsgSig(msg, msgIdx, activeWindowKeys, draftRev, basketSig, envSig) {
      if (!msg || typeof msg !== 'object') return '';
      const c = String(msg.content || '');
      const opMask = Array.isArray(msg.validOps) && msg.validOps.length > 0
        ? msg.validOps.map((o) => (o?._selected !== false ? '1' : '0')).join('')
        : '';
      const wbMask = Array.isArray(msg.validWbOps) && msg.validWbOps.length > 0
        ? msg.validWbOps.map((o) => (o?._selected !== false ? '1' : '0')).join('')
        : '';
      const rxMask = Array.isArray(msg.validRxOps) && msg.validRxOps.length > 0
        ? msg.validRxOps.map((o) => (o?._selected !== false ? '1' : '0')).join('')
        : '';
      const imgSig = Array.isArray(msg.sentImages) && msg.sentImages.length > 0
        ? msg.sentImages.map((im, ii) => `${im?.muted ? 1 : 0}${im?.forceWake ? 1 : 0}${activeWindowKeys?.has(`${msgIdx}:${ii}`) ? 1 : 0}`).join('')
        : '';
      const attUseBasket = msg.role === 'user' && Array.isArray(msg.sentAttachments) && msg.sentAttachments.length > 0 ? basketSig : '';
      const gfSig = Array.isArray(msg.generatedFiles) && msg.generatedFiles.length > 0
        ? `${msg.generatedFiles.length}:${msg.generatedFiles.map((g) => g?.appliedCount || 0).join(',')}`
        : '';
      return `${msgIdx}|${c.length}:${_mkwFastStrHash(c)}|${editingUserMsgIdx === msgIdx ? 1 : 0}|${msg.staged ? 1 : 0}|${msg.wbApplied ? 1 : 0}|${msg.rxApplied ? 1 : 0}|${msg.isError ? 1 : 0}|${opMask}|${wbMask}|${rxMask}|${imgSig}|${attUseBasket}|${gfSig}|${opMask ? draftRev : 0}|${envSig}`;
    }

    function renderMessageHtml(msg, msgIdx, curById, precomputedActiveImgKeys = null, _sharedRenderCtx = null) {
      if (msg.isMemNotice) {
        return `<div class="tr-muted" style="text-align:center;font-size:11px;padding:3px 0;">${esc(msg.content)}</div>`;
      }
      const activeWinForCache = precomputedActiveImgKeys || computeActiveImageWindowKeys();
      const draftRevForCache = _sharedRenderCtx ? _sharedRenderCtx.draftRev : _getPsDraftEntriesRev(curDraftEntries);
      const basketSigForCache = _sharedRenderCtx ? _sharedRenderCtx.basketSig : basketFiles.map((b) => `${b.id || b.name}:${b.enabled ? 1 : 0}`).join(',');
      const envSigForCache = _sharedRenderCtx ? _sharedRenderCtx.envSig : `1:${msg.payloadErrorInfo ? `${isPresetProfileModeNow() ? 1 : 0}:${getPresetToolsCfg()?.enabled ? 1 : 0}` : ''}`;
      const msgCacheSig = _computePsSingleMsgSig(msg, msgIdx, activeWinForCache, draftRevForCache, basketSigForCache, envSigForCache);
      const cachedMsgEntry = msgCacheSig ? _psMsgHtmlCache.get(msg) : null;
      if (cachedMsgEntry && cachedMsgEntry.sig === msgCacheSig) {
        return cachedMsgEntry.html;
      }
      const htmlOut = _renderMessageHtmlUncached(msg, msgIdx, curById, activeWinForCache);
      if (msgCacheSig) {
        _psMsgHtmlCache.set(msg, { sig: msgCacheSig, html: htmlOut });
      }
      return htmlOut;
    }

    function _renderMessageHtmlUncached(msg, msgIdx, curById, precomputedActiveImgKeys = null) {
      const isUser = msg.role === 'user';
      const cotHtml = '';
      let displayTxt = '';
      if (isUser) {
        displayTxt = String(msg.content || '');
      } else if (typeof cleanAssistantDisplayText === 'function') {
        const resClean = cleanAssistantDisplayText(
          msg.content,
          (obj) => Boolean(obj && (Array.isArray(obj.presetOperations) || Array.isArray(obj.operations) || Array.isArray(obj.worldbookOperations) || Array.isArray(obj.wbOperations) || Array.isArray(obj.fileOperations) || Array.isArray(obj.exportFiles)))
        );
        displayTxt = resClean.text || msg.parsed?.summary || '已完成处理，请查看下方结果。';
      } else {
        displayTxt = String(msg.content || '');
      }
      let handoffBtnHtml = '';
      if (!isUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.parseHandoffDirective === 'function') {
        try {
          const parsedHandoff = MKW_Personas.parseHandoffDirective(displayTxt);
          if (parsedHandoff && typeof parsedHandoff === 'object') {
            if (typeof parsedHandoff.cleanText === 'string') displayTxt = parsedHandoff.cleanText;
            else if (typeof parsedHandoff.text === 'string') displayTxt = parsedHandoff.text;
            const hObj = parsedHandoff.handoff;
            const toDept = String(hObj?.toDept || '').trim();
            const handoffDeptMap = {
              chat: { label: '策划', duty: '（改卡/世界书）' },
              diag: { label: '质检', duty: '（状态栏/变量）' },
              album: { label: '图库', duty: '（配图/相册）' },
              atlas: { label: '选角', duty: '（同人图鉴）' },
            };
            if (toDept && handoffDeptMap[toDept]) {
              const deptLabel = String(hObj.deptLabel || handoffDeptMap[toDept].label || toDept);
              const dutyHint = hObj.dutyHint !== undefined ? String(hObj.dutyHint || '') : handoffDeptMap[toDept].duty;
              const hSummary = String(hObj.summary || '').trim();
              const hFrom = String(msg.speaker?.nickname || msg.speaker?.name || '').trim()
                || (typeof MKW_Personas.getActivePersona === 'function' ? (MKW_Personas.getActivePersona('preset', '')?.nickname || MKW_Personas.getActivePersona('preset', '')?.name || '统筹') : '统筹');
              handoffBtnHtml = `<div class="mkw-handoff-row" style="display:flex;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap;"><button type="button" class="tr-btn xs sec mkw-handoff-btn" data-handoff-dept="${esc(toDept)}" data-handoff-summary="${esc(hSummary)}" data-handoff-from="${esc(hFrom)}">➡️ 转交${esc(deptLabel)}${esc(dutyHint)}</button></div>`;
            }
          }
        } catch {}
      }
      const validOps = Array.isArray(msg.validOps) ? msg.validOps : [];
      const blockedOps = Array.isArray(msg.blockedOps) ? msg.blockedOps : [];
      const conflicts = Array.isArray(msg.parsed?.conflicts) ? msg.parsed.conflicts : [];
      const selectedCount = validOps.filter((op) => op._selected !== false).length;

      let opsHtml = '';
      if (!isUser && (validOps.length > 0 || blockedOps.length > 0)) {
        opsHtml = `
          <div style="margin-top:8px;padding:8px;border-radius:9px;border:1px solid var(--tr-bd);background:var(--tr-bg);display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-weight:700;font-size:12px;">📋 预设改动方案（已选 ${selectedCount}/${validOps.length} 项）</span>
              ${msg.staged ? '<span style="font-size:11px;color:#059669;font-weight:700;">✅ 已暂存草稿</span>' : ''}
            </div>
            ${conflicts.length > 0 ? `
              <div style="font-size:11px;padding:5px 7px;border-radius:7px;background:rgba(245,158,11,0.12);color:#b45309;">
                ⚠️ 冲突提示：${conflicts.map((c) => esc(c)).join('；')}
              </div>
            ` : ''}
            ${validOps.map((op, opIdx) => {
              const checked = op._selected !== false;
              const diffHtml = buildOpDiffHtml(op, curById);
              return `
                <div style="font-size:11.5px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-card);opacity:${checked ? '1' : '0.55'};">
                  <div style="display:flex;align-items:flex-start;gap:6px;">
                    <input type="checkbox" class="mkw-ps-op-chk" data-midx="${msgIdx}" data-oidx="${opIdx}" ${checked ? 'checked' : ''} ${msg.staged ? 'disabled' : ''} style="margin:2px 0 0;flex-shrink:0;" />
                    <div style="flex:1;min-width:0;">
                      <div>
                        <span style="display:inline-block;padding:1px 5px;border-radius:4px;background:var(--tr-accent-soft);color:var(--tr-accent,#285446);font-weight:700;font-size:10.5px;margin-right:4px;">${esc(op._label || op.action)}</span>
                        <strong>${esc(op._targetName || op.name || op.id || '新条目')}</strong>
                      </div>
                      ${op.reason ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(op.reason)}</div>` : ''}
                      ${diffHtml ? `
                        <details style="margin-top:4px;">
                          <summary style="cursor:pointer;font-size:10.5px;color:var(--tr-accent,#285446);user-select:none;">🔍 改前 / 改后对比</summary>
                          <div style="margin-top:4px;">${diffHtml}</div>
                        </details>
                      ` : ''}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
            ${blockedOps.map((op) => `
              <div style="font-size:11px;padding:5px 7px;border-radius:7px;border:1px dashed #ef4444;color:#b91c1c;">
                🔒 已拦截：${esc(op._blockReason || '非法操作')}
              </div>
            `).join('')}
            ${validOps.length > 0 ? `
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;">
                <button type="button" class="tr-btn xs mkw-ps-stage" data-midx="${msgIdx}" ${msg.staged || selectedCount === 0 ? 'disabled' : ''}>📥 暂存到草稿 (${selectedCount})</button>
                <button type="button" class="tr-btn xs sec mkw-ps-clone" data-midx="${msgIdx}" ${selectedCount === 0 ? 'disabled' : ''}>📄 直接另存专版</button>
              </div>
            ` : ''}
          </div>
        `;
      }

      const validWbOps = Array.isArray(msg.validWbOps) ? msg.validWbOps : [];
      const blockedWbOps = Array.isArray(msg.blockedWbOps) ? msg.blockedWbOps : [];
      const wbSelectedCount = validWbOps.filter((op) => op._selected !== false).length;
      const wbActionLabel = { create: '新增条目', update: '整条改写', patch: '局部补丁', delete: '删除条目' };
      let wbOpsHtml = '';
      if (!isUser && (validWbOps.length > 0 || blockedWbOps.length > 0)) {
        wbOpsHtml = `
          <div style="margin-top:8px;padding:8px;border-radius:9px;border:1px solid var(--tr-bd);background:var(--tr-bg);display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-weight:700;font-size:12px;">📚 世界书改动方案（已选 ${wbSelectedCount}/${validWbOps.length} 项 · EJS预检已过）</span>
              ${msg.wbApplied ? '<span style="font-size:11px;color:#059669;font-weight:700;">✅ 已写入世界书</span>' : ''}
            </div>
            ${validWbOps.map((op, wIdx) => {
              const checked = op._selected !== false;
              const actTxt = wbActionLabel[op.action] || op.action || '修改';
              const previewText = op.action === 'patch' && Array.isArray(op.patches)
                ? op.patches.map((p, pi) => p.append ? `[追加#${pi + 1}] ${p.append}` : (p.prepend ? `[前置#${pi + 1}] ${p.prepend}` : `[替换#${pi + 1}]\n- ${p.find || ''}\n+ ${p.replace ?? ''}`)).join('\n\n')
                : (typeof op.content === 'string' ? op.content : '');
              return `
                <div style="font-size:11.5px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-card);opacity:${checked ? '1' : '0.55'};">
                  <div style="display:flex;align-items:flex-start;gap:6px;">
                    <input type="checkbox" class="mkw-ps-wb-op-chk" data-midx="${msgIdx}" data-widx="${wIdx}" ${checked ? 'checked' : ''} ${msg.wbApplied ? 'disabled' : ''} style="margin-top:2px;" />
                    <div style="flex:1;min-width:0;">
                      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <span style="font-size:10.5px;padding:1px 5px;border-radius:4px;background:rgba(59,130,246,0.12);color:#2563eb;font-weight:700;">${esc(actTxt)}</span>
                        <span style="font-size:10.5px;color:var(--tr-muted);">《${esc(op.book || '未指定')}》</span>
                        <strong>${esc(op.comment || (op.uid !== undefined ? `uid:${op.uid}` : '未命名条目'))}</strong>
                      </div>
                      ${op._autoPlacement ? `<div style="font-size:10.5px;color:#2563eb;margin-top:2px;">插入位置：${op._autoPlacement.fallback ? (op._autoPlacement.insertMode === 'before' ? '自动放在数据库/插件条目前面（最前）' : '自动放在最后一条普通条目之后（数据库区块之前）') : `${op._autoPlacement.source === 'explicit' ? '按指定锚点' : '自动'}插在「${esc(op._autoPlacement.anchorComment || ('uid:' + op._autoPlacement.anchorUid))}」${op._autoPlacement.insertMode === 'before' ? '之前' : '之后'}`}</div>` : ''}
                      ${op.reason ? `<div class="tr-muted" style="font-size:11px;margin-top:2px;">${esc(op.reason)}</div>` : ''}
                      ${Array.isArray(op._warnings) && op._warnings.length > 0 ? `<div style="font-size:10.5px;color:#b45309;margin-top:2px;">⚠️ ${op._warnings.map((w) => esc(w)).join('；')}</div>` : ''}
                      ${previewText ? `<details style="margin-top:3px;"><summary style="cursor:pointer;font-size:10.5px;color:var(--tr-accent,#285446);">查看内容/补丁预览（${previewText.length}字）</summary><pre style="margin:4px 0 0;padding:5px;border-radius:5px;background:var(--tr-bg);white-space:pre-wrap;word-break:break-word;font-size:10.5px;max-height:260px;overflow:auto;">${esc(previewText)}</pre></details>` : ''}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
            ${blockedWbOps.length > 0 ? `
              <div style="font-size:11px;padding:5px 7px;border-radius:7px;background:rgba(220,38,38,0.08);color:#b91c1c;display:flex;flex-direction:column;gap:3px;">
                <div style="font-weight:700;">⛔ 已拦截 ${blockedWbOps.length} 项高危/语法异常改动：</div>
                ${blockedWbOps.map((b) => `<div>• 《${esc(b.op?.book || '?')}》${esc(b.op?.comment || '')}：${esc(b.reason)}</div>`).join('')}
              </div>
            ` : ''}
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:2px;">
              <button type="button" class="tr-btn xs mkw-ps-wb-apply" data-midx="${msgIdx}" ${msg.wbApplied || wbSelectedCount === 0 ? 'disabled' : ''}>✅ 确认写入世界书 (${wbSelectedCount})</button>
              ${msg.wbApplied && msg.wbSnapshot ? `<button type="button" class="tr-btn xs warn mkw-ps-wb-undo" data-midx="${msgIdx}">↩️ 撤回本次写入</button>` : ''}
            </div>
          </div>
        `;
      }

      const validRxOps = Array.isArray(msg.validRxOps) ? msg.validRxOps : [];
      const blockedRxOps = Array.isArray(msg.blockedRxOps) ? msg.blockedRxOps : [];
      const rxSelectedCount = validRxOps.filter((op) => op._selected !== false).length;
      let rxOpsHtml = '';
      if (!isUser && (validRxOps.length > 0 || blockedRxOps.length > 0)) {
        rxOpsHtml = `
          <div style="margin-top:8px;padding:8px;border-radius:9px;border:1px solid var(--tr-bd);background:var(--tr-bg);display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-weight:700;font-size:12px;">🧩 持久化资产改动（已选 ${rxSelectedCount}/${validRxOps.length} 项 · 角色卡/预设/全局正则脚本 · 禁删）</span>
              ${msg.rxApplied ? '<span style="font-size:11px;color:var(--tr-ok,#20573E);font-weight:700;">✅ 已写入持久化资产</span>' : ''}
            </div>
            ${validRxOps.map((op, rIdx) => {
              const checked = op._selected !== false;
              const repStr = String(op.replaceString || '');
              return `
                <div style="padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-card);font-size:11px;">
                  <div style="display:flex;align-items:flex-start;gap:6px;">
                    <input type="checkbox" class="mkw-ps-rx-chk" data-midx="${msgIdx}" data-ridx="${rIdx}" ${checked ? 'checked' : ''} ${msg.rxApplied ? 'disabled' : ''} style="margin-top:2px;flex-shrink:0;" />
                    <div style="flex:1;min-width:0;">
                      <div>
                        <span style="display:inline-block;padding:1px 5px;border-radius:4px;background:var(--tr-accent-soft);color:var(--tr-accent);font-weight:700;font-size:10.5px;margin-right:4px;">${esc((op.scope || 'card') + '/' + ((op.kind || op.assetKind) === 'field' ? '字段' : ((op.kind || op.assetKind) === 'script' ? '脚本' : '正则')) + '/' + (op.action || 'create'))}</span>
                        <strong>${esc(op.scriptName || op.name || op.field || '未命名资产')}</strong>
                      </div>
                      <div class="tr-muted" style="font-size:10.5px;margin-top:2px;">${(op.kind || op.assetKind) === 'field' ? ('角色卡字段 ' + esc(String(op.field || '')) + ' · 内容 ' + String(op.content || '').length + ' 字') : ((op.kind || op.assetKind) === 'script' ? ('脚本正文 ' + String(op.content || '').length + ' 字') : ('匹配：<code>' + esc(String(op.findRegex || '').slice(0, 80)) + '</code> · 替换正文 ' + repStr.length + ' 字'))}</div>
                      ${op.reason ? `<div class="tr-muted" style="font-size:10.5px;margin-top:2px;">${esc(op.reason)}</div>` : ''}
                      <details style="margin-top:3px;"><summary style="cursor:pointer;font-size:10.5px;color:var(--tr-accent);">查看正则替换内容</summary><pre style="margin:4px 0 0;padding:5px;border-radius:5px;background:var(--tr-bg);white-space:pre-wrap;word-break:break-word;font-size:10.5px;max-height:260px;overflow:auto;">${esc(repStr)}</pre></details>
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
            ${blockedRxOps.length > 0 ? `
              <div style="font-size:11px;padding:5px 7px;border-radius:7px;background:rgba(220,38,38,0.08);color:var(--tr-err,#b91c1c);">
                ⛔ 已拦截 ${blockedRxOps.length} 项越权正则操作：${blockedRxOps.map((b) => esc(b.reason)).join('；')}
              </div>
            ` : ''}
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:2px;">
              <button type="button" class="tr-btn xs mkw-ps-rx-apply" data-midx="${msgIdx}" ${msg.rxApplied || rxSelectedCount === 0 ? 'disabled' : ''}>✅ 确认写入资产改动 (${rxSelectedCount})</button>
              ${msg.rxApplied && (msg.rxSnapshot || msg.rxGlobalSnapshotId || msg.rxPresetApplied) ? `<button type="button" class="tr-btn xs warn mkw-ps-rx-undo" data-midx="${msgIdx}">↩️ 撤回本次资产改动</button>` : ''}
            </div>
          </div>
        `;
      }

      const genFiles = Array.isArray(msg.generatedFiles) ? msg.generatedFiles : [];
      let filesHtml = '';
      if (!isUser && genFiles.length > 0) {
        filesHtml = `
          <div class="mkw-work-files-sec">
            <div class="mkw-work-files-hd">📦 已生成可下载文件（${genFiles.length} 个）</div>
            ${genFiles.map((gf, fIdx) => {
              const ds = gf.diffSummary;
              const isNoChange = gf.action !== 'create' && (gf.changed === false || (gf.appliedCount === 0 && gf.beforeContent === gf.afterContent));
              let effectLine = '';
              if (gf.action !== 'create') {
                if (isNoChange) {
                  effectLine = '<div style="font-size:10.5px;font-weight:700;color:#dc2626;">⚠️ 0 处生效：文件内容与原文件完全一致，未发生实际修改</div>';
                } else if (ds && ds.kind === 'preset') {
                  const segs = [];
                  if (ds.added?.length) segs.push(`+${ds.added.length} 增`);
                  if (ds.deleted?.length) segs.push(`-${ds.deleted.length} 删`);
                  if (ds.modified?.length) segs.push(`~${ds.modified.length} 改`);
                  if (ds.regexAdded?.length) segs.push(`+${ds.regexAdded.length} 正则`);
                  if (ds.regexDeleted?.length) segs.push(`-${ds.regexDeleted.length} 正则`);
                  effectLine = `<div style="font-size:10.5px;font-weight:700;color:#059669;">✅ 实际改动（命中 ${gf.appliedCount || 0} 项）：${segs.join(' · ') || '已更新配置/顺序'}</div>`;
                } else {
                  const bLenShow = Number.isFinite(gf._beforeLen) ? gf._beforeLen : (gf.beforeContent || '').length;
                  const aLenShow = Number.isFinite(gf._afterLen) ? gf._afterLen : (gf.afterContent || '').length;
                  effectLine = `<div style="font-size:10.5px;font-weight:700;color:#059669;">✅ 实际命中 ${gf.appliedCount || 0} 处（${bLenShow} → ${aLenShow} 字）</div>`;
                }
              }
              return `
              <div class="mkw-work-file-card${isNoChange ? ' is-no-change' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <strong style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${gf.action === 'create' ? '✨ [新建] ' : '📄 '}${esc(gf.outputName)}</strong>
                  ${gf.isJson ? `<span style="font-size:10.5px;font-weight:700;flex-shrink:0;color:${gf.jsonValid ? '#059669' : '#dc2626'};">${gf.jsonValid ? '✅ JSON 校验通过' : '⚠️ JSON 异常'}</span>` : ''}
                </div>
                ${effectLine}
                ${gf.reason ? `<div class="tr-muted" style="font-size:11px;">${esc(gf.reason)}</div>` : ''}
                ${gf.misses?.length ? `<div style="font-size:10.5px;color:#b45309;line-height:1.45;word-break:break-word;">⚠️ ${gf.misses.length} 处未命中：${esc(gf.misses.slice(0, 3).join('；'))}${gf.misses.length > 3 ? ' …' : ''}${gf.schema?.label ? `（格式：${esc(gf.schema.label)}）` : ''}，点「查看改动对比」确认</div>` : ''}
                ${gf.jsonError ? `<div style="font-size:10.5px;color:#dc2626;">错误：${esc(gf.jsonError)}</div>` : ''}
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;">
                  <button type="button" class="tr-btn xs mkw-ps-dl-file" data-midx="${msgIdx}" data-fidx="${fIdx}">⬇️ 下载文件</button>
                  ${gf.action !== 'create' ? `<button type="button" class="tr-btn xs sec mkw-ps-diff-file" data-midx="${msgIdx}" data-fidx="${fIdx}">🔍 查看改动对比</button>` : ''}
                  <button type="button" class="tr-btn xs sec mkw-ps-save-basket" data-midx="${msgIdx}" data-fidx="${fIdx}">📥 收入文件篮</button>
                </div>
              </div>
              `;
            }).join('')}
          </div>
        `;
      }

      const sentAtts = isUser && Array.isArray(msg.sentAttachments) ? msg.sentAttachments : [];
      const sentImgs = isUser && Array.isArray(msg.sentImages) ? msg.sentImages : [];
      const activeWindowKeys = precomputedActiveImgKeys || computeActiveImageWindowKeys();
      const sentAttHtml = (sentAtts.length > 0 || sentImgs.length > 0)
        ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:5px;">
            ${sentImgs.map((im, iIdx) => {
              const isMuted = Boolean(im.muted);
              const hasData = Boolean(im.dataUrl);
              const isAutoCollapsed = !isMuted && !im.forceWake && hasData && !activeWindowKeys.has(`${msgIdx}:${iIdx}`);
              const isSleeping = isMuted || isAutoCollapsed;
              const mutedStyle = isSleeping ? 'opacity:0.55;text-decoration:line-through;' : '';
              const statusTxt = isMuted ? ' (已休眠)' : (isAutoCollapsed ? ' (已折叠)' : (im.forceWake ? ' (已唤醒)' : ''));
              return `
                <span class="mkw-ps-msg-att" style="display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;background:rgba(255,255,255,0.65);border:1px solid rgba(0,0,0,0.1);color:var(--tr-tx);${mutedStyle}">
                  🖼️ ${esc(im.name || '图片')}${im.kbStr ? ` (${esc(im.kbStr)})` : ''}${statusTxt}
                  ${hasData ? `<button type="button" class="mkw-ps-img-toggle" data-midx="${msgIdx}" data-iidx="${iIdx}" data-collapsed="${isAutoCollapsed ? '1' : '0'}" title="${isSleeping ? '重新唤醒此历史图片给 AI 看图' : '休眠此历史图片（不再自动带上）'}" style="border:none;background:transparent;color:var(--tr-muted);cursor:pointer;font-size:11px;padding:0 2px;line-height:1;">${isSleeping ? '↻' : '×'}</button>` : ''}
                </span>
              `;
            }).join('')}
            ${sentAtts.map((a) => {
              const bMatch = basketFiles.find((bf) => (a.id && bf.id === a.id) || bf.name === a.name);
              const isHibernated = bMatch ? !bMatch.enabled : false;
              const isRemoved = !bMatch;
              const suffix = isHibernated
                ? ' (篮中已休眠·重试不带)'
                : (isRemoved ? ' (篮中已移除·重试不带)' : (a.tokens ? ` (${fmtTok(a.tokens)})` : ''));
              const mutedStyle = (isHibernated || isRemoved) ? 'opacity:0.55;text-decoration:line-through;' : '';
              return `
                <span class="mkw-ps-msg-att" style="display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;background:rgba(255,255,255,0.65);border:1px solid rgba(0,0,0,0.1);color:var(--tr-tx);${mutedStyle}">
                  📎 ${esc(a.name)}${suffix}
                </span>
              `;
            }).join('')}
          </div>`
        : '';

      const compactTs = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatCompactMsgTime === 'function'
        ? MKW_Personas.formatCompactMsgTime(msg.timestamp || msg.ts)
        : '';
      const isEditingUser = isUser && editingUserMsgIdx === msgIdx;
      const rk = !isUser ? (msg.routeKind || 'work') : '';
      const rkHtml = (!isUser && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteKindBadgeHtml === 'function')
        ? MKW_Personas.renderRouteKindBadgeHtml(rk)
        : '';
      const tsBadgeHtml = (compactTs || rkHtml)
        ? `<span style="display:inline-flex;align-items:center;gap:4px;">${compactTs ? `<span class="mkw-msg-ts" style="font-size:9.5px;opacity:0.55;letter-spacing:0.1px;font-variant-numeric:tabular-nums;user-select:none;">${esc(compactTs)}</span>` : ''}${rkHtml}</span>`
        : '<span></span>';
      const msgActionBar = isEditingUser
        ? ''
        : (isUser
          ? `<div class="tr-msg-ext-ops">
              ${tsBadgeHtml}
              <div class="tr-msg-ext-btns">
                <button type="button" class="tr-msg-mini-btn mkw-ps-edit-user" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>编辑</button>
                <button type="button" class="tr-msg-mini-btn mkw-ps-retry-user" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>重试</button>
                <button type="button" class="tr-msg-mini-btn mkw-ps-copy" data-midx="${msgIdx}">复制</button>
                <button type="button" class="tr-msg-mini-btn mkw-ps-del" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>删除</button>
              </div>
            </div>`
          : `<div class="tr-msg-ext-ops">
              ${tsBadgeHtml}
              <div class="tr-msg-ext-btns">
                <button type="button" class="tr-msg-mini-btn mkw-ps-retry-ai" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>重试</button>
                <button type="button" class="tr-msg-mini-btn mkw-ps-copy" data-midx="${msgIdx}">复制</button>
                <button type="button" class="tr-msg-mini-btn mkw-ps-del" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>删除</button>
              </div>
            </div>`);

      const speakerBadgeHtml = (!isUser && (msg.speaker?.badge || msg.speaker?.name))
        ? `<div style="font-size:10.5px;font-weight:700;color:var(--tr-gold,var(--tr-accent,#8D6A38));margin-bottom:3px;">${msg.speaker.badge ? esc(msg.speaker.badge) : `${msg.speaker.mode === 'tool' ? '🛠️ ' : '✨ '}${esc(msg.speaker.name)}`}</div>`
        : '';
      const psHandoffChipHtml = (isUser && msg.handoffCard && typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderHandoffReceiptHtml === 'function')
        ? MKW_Personas.renderHandoffReceiptHtml(msg.handoffCard, esc)
        : '';
      const bubbleContentHtml = isEditingUser
        ? `<div class="tr-msg-edit-box" style="display:flex;flex-direction:column;gap:5px;min-width:200px;">
            <textarea class="tr-msg-edit-ta mkw-ps-edit-ta" data-midx="${msgIdx}" rows="3" style="width:100%;box-sizing:border-box;font-size:12px;padding:6px 8px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);color:var(--tr-tx);resize:vertical;">${esc(displayTxt)}</textarea>
            <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap;">
              <button type="button" class="tr-btn xs sec mkw-ps-edit-cancel" data-midx="${msgIdx}" style="padding:2px 7px;font-size:10.5px;">取消</button>
              <button type="button" class="tr-btn xs sec mkw-ps-edit-save" data-midx="${msgIdx}" style="padding:2px 7px;font-size:10.5px;">保存</button>
              <button type="button" class="tr-btn xs mkw-ps-edit-save-retry" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''} style="padding:2px 7px;font-size:10.5px;">保存并重试</button>
            </div>
          </div>`
        : `${psHandoffChipHtml}${displayTxt ? ((!isUser && !msg.isError && typeof renderWorkReplyMarkdown === 'function') ? `<div class="tr-msg-body">${renderWorkReplyMarkdown(displayTxt, esc)}</div>` : `<div style="white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.55;">${esc(displayTxt)}</div>`) : ''}`;
      const isPureCasualPs = Boolean(!isUser && !msg.isError && (msg._isPureChat || msg.routeKind === 'casual') && !opsHtml && !wbOpsHtml && !rxOpsHtml && !filesHtml && !cotHtml && !(Array.isArray(msg.toolTrace) && msg.toolTrace.length > 0));
      if (isPureCasualPs && displayTxt) {
        const psCasualParts = typeof splitCasualVisualBubbles === 'function' ? splitCasualVisualBubbles(displayTxt, 3) : [displayTxt];
        if (psCasualParts.length >= 1) {
          return `
            <div class="tr-msg-wrap ai" style="gap:5px;">
              ${psCasualParts.map((seg, segIdx) => `
                <div class="tr-msg ai mkw-casual-seg">
                  ${segIdx === 0 ? speakerBadgeHtml : ''}
                  <div style="white-space:pre-wrap;word-break:break-word;font-size:12.5px;line-height:1.55;">${esc(seg)}</div>
                </div>
              `).join('')}
              ${handoffBtnHtml}
              ${msgActionBar}
            </div>
          `;
        }
      }
      return `
        <div class="tr-msg-wrap ${isUser ? 'user' : 'ai'}">
          <div class="tr-msg ${isUser ? 'user' : 'ai'}${msg.isError ? ' err' : ''}">
            ${speakerBadgeHtml}
            ${sentAttHtml}
            ${cotHtml}
            ${bubbleContentHtml}
            ${(!isUser && Array.isArray(msg.toolTrace) && msg.toolTrace.length > 0) ? `
              <details style="margin-top:6px;padding:5px 7px;border-radius:7px;border:1px solid var(--tr-bd);background:var(--tr-bg);font-size:11px;">
                <summary style="cursor:pointer;font-weight:600;color:var(--tr-accent,#285446);">🔧 共发 ${Number(msg.apiRequestCount) || (msg.toolTrace.length + 1)} 次请求 · 调用 ${msg.toolTrace.length} 次只读工具（点击展开明细）</summary>
                <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
                  ${msg.toolTrace.map((t) => `<div>• 第${t.round}轮 ${t.ok ? '✅' : '⚠️'} <strong>${esc(t.label || t.name)}</strong>：${esc(t.summary || '')}</div>`).join('')}
                </div>
              </details>
            ` : ''}
            ${(!isUser && msg.toolFallbackNote) ? `<div style="margin-top:5px;font-size:10.5px;color:#b45309;">ℹ️ ${esc(msg.toolFallbackNote)}</div>` : ''}
            ${(!isUser && msg.payloadErrorInfo) ? (() => {
              const pe = msg.payloadErrorInfo;
              const ptErr = getPresetToolsCfg();
              const errProfileMode = isPresetProfileModeNow();
              const is413 = pe.kind === 'payload_too_large';
              const titleTxt = pe.title || (is413 ? '请求体超出网关限制（HTTP 413）' : '上下文长度超出模型上限（HTTP 400）');
              const hintTxt = errProfileMode
                ? '当前为酒馆连接预设（Profile）模式，不支持工具按需目录精读。请前往「连接」切换为「自定义 API」（开启工具），或移除/精简超大文件、精简历史后再重发。'
                : (pe.advice || pe.suggestion || pe.detail || (is413
                  ? '本次发送的直灌体积过大，已被中转/网关拦截。你的原文草稿已自动保留在输入框中，可一键切换按需目录或精简历史重发。'
                  : '本次上下文总 Token 超出当前模型上限。你的原文草稿已自动保留在输入框中，可一键切换按需目录或仅保留近 10 楼重发。'));
              return `
                <div style="margin-top:8px;padding:8px 9px;border-radius:9px;border:1px solid rgba(220,38,38,0.35);background:rgba(220,38,38,0.06);display:flex;flex-direction:column;gap:6px;font-size:11.5px;">
                  <div style="font-weight:700;color:#b91c1c;">🚨 ${esc(titleTxt)}</div>
                  <div style="color:var(--tr-tx);line-height:1.5;">${esc(hintTxt)}</div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;">
                    <button type="button" class="tr-btn xs mkw-ps-err-retry-index" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>${errProfileMode ? '⚡ 按需目录重发（需自定义API）' : (ptErr.enabled ? '⚡ 切按需目录重发' : '🔧 开工具按需重发')}</button>
                    <button type="button" class="tr-btn xs sec mkw-ps-err-retry-trim" data-midx="${msgIdx}" ${isRunning ? 'disabled' : ''}>✂️ 仅保留近 10 楼重发</button>
                  </div>
                </div>
              `;
            })() : ''}
            ${opsHtml}
            ${wbOpsHtml}
            ${rxOpsHtml}
            ${filesHtml}
          </div>
          ${handoffBtnHtml}
          ${msgActionBar}
        </div>
      `;
    }

    async function handleSend(reuseArg = -1, sendOptsArg = {}) {
      if (isRunning) {
        try { abortCtrl?.abort(); } catch {}
        return;
      }
      await ensureSessionLoaded(false);

      let reuseIdx = -1;
      let sendOpts = {};
      if (reuseArg && typeof reuseArg === 'object') {
        reuseIdx = Number.isInteger(reuseArg.reuseUserIdx) ? reuseArg.reuseUserIdx : -1;
        sendOpts = { ...reuseArg, ...(sendOptsArg && typeof sendOptsArg === 'object' ? sendOptsArg : {}) };
      } else {
        reuseIdx = Number.isInteger(reuseArg) ? reuseArg : -1;
        sendOpts = sendOptsArg && typeof sendOptsArg === 'object' ? { ...sendOptsArg } : {};
      }
      const forceMode = String(sendOpts.forceMode || '');
      if (forceMode === 'index' && isPresetProfileModeNow()) {
        notify('当前为酒馆连接预设（Profile）模式，不支持工具按需目录精读。请切换到「自定义 API」并开启统筹工具，或精简/移除超大文件后再发送。', 'warning');
        return;
      }
      const maxHistFloors = (Number.isFinite(Number(sendOpts.maxHistFloors)) && Number(sendOpts.maxHistFloors) > 0)
        ? Math.floor(Number(sendOpts.maxHistFloors))
        : 0;
      const overrideText = typeof sendOpts.overrideText === 'string' ? sendOpts.overrideText.trim() : '';

      let text = '';
      let sentAttachments = [];
      let sentImages = [];
      let historyForApi = [];
      let userMsgIdx = -1;
      let turnHandoffBlock = '';

      // 从「📎 文件篮」拉取全部已启用文件（不再按 80万 Token 静默跳过）
      const pickActiveBasketFiles = () => {
        const picked = [];
        for (let i = 0; i < basketFiles.length; i++) {
          const bf = basketFiles[i];
          if (!bf || !bf.enabled || !bf.content) continue;
          const t = Number(bf.tokens) || estTok(bf.content);
          const b = Number(bf.bytes) > 0 ? Number(bf.bytes) : estBytes(bf.content);
          picked.push({ id: bf.id, name: bf.name, content: bf.content, tokens: t, bytes: b });
        }
        return picked;
      };

      // 预检用户输入与大体积防误触保护（在改动 history/输入框前拦截）
      let peekText = '';
      let psPendingHandoffDraft = null;
      if (reuseIdx >= 0 && history[reuseIdx] && history[reuseIdx].role === 'user') {
        peekText = String(history[reuseIdx].content || '').trim();
        if (!peekText && !history[reuseIdx].handoffBlock) return;
      } else {
        const inpPeek = container.querySelector('#mkw_ps_input');
        peekText = overrideText || String(inpPeek?.value || '').trim();
        try {
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getPendingHandoff === 'function') {
            psPendingHandoffDraft = MKW_Personas.getPendingHandoff('preset');
          }
        } catch {}
        if (!peekText && pendingImages.length === 0 && !psPendingHandoffDraft) return;
        if (!peekText && pendingImages.length > 0) peekText = '请查看附带的图片。';
      }

      const peekAttachments = pickActiveBasketFiles();
      const guardBytes = typeof ATT_PRESEND_GUARD_BYTES === 'number' ? ATT_PRESEND_GUARD_BYTES : 5 * 1024 * 1024;
      const guardTokens = typeof ATT_PRESEND_GUARD_TOKENS === 'number' ? ATT_PRESEND_GUARD_TOKENS : 1000000;
      const enabledBasketBytes = peekAttachments.reduce((acc, a) => acc + (Number(a.bytes) || estBytes(a.content)), 0);
      const budgetSnap = computeGlobalTokenBudget();
      const directTotalTokens = budgetSnap.directTotal;
      const isPureCasualLike = peekText.length <= 16 && /^(早安|晚安|午安|你好|哈喽|嗨|在吗|在不在|hello|hi|hey|谢谢|好的|嗯嗯?|哈哈+)[\s！!。.~～?？]*$/i.test(peekText);
      if (!forceMode && !isPureCasualLike && (enabledBasketBytes > guardBytes || directTotalTokens > guardTokens) && (peekAttachments.length > 0 || directTotalTokens > guardTokens)) {
        const ptNow = getPresetToolsCfg();
        if (reuseIdx < 0 && peekText && typeof MKW_DraftStore !== 'undefined') {
          try { MKW_DraftStore.set('preset_ai_chat', peekText); } catch {}
        }
        const guardProfileMode = isPresetProfileModeNow();
        pendingGuardSend = {
          reuseIdx,
          text: peekText,
          isToolsOn: Boolean(ptNow.enabled) && !guardProfileMode,
          isProfileMode: guardProfileMode,
          directBytes: enabledBasketBytes,
          directTokens: directTotalTokens,
          fileCount: peekAttachments.length,
          maxHistFloors,
        };
        viewerState = { mode: 'presend_guard' };
        render();
        return;
      }

      if (reuseIdx >= 0 && history[reuseIdx] && history[reuseIdx].role === 'user') {
        const targetMsg = history[reuseIdx];
        text = peekText;
        sentAttachments = peekAttachments;
        sentImages = Array.isArray(targetMsg.sentImages)
          ? targetMsg.sentImages.filter((im) => im && im.dataUrl && !im.muted)
          : [];
        targetMsg.sentAttachments = sentAttachments.map((a) => ({
          id: a.id,
          name: a.name,
          tokens: a.tokens || estTok(a.content || ''),
        }));
        turnHandoffBlock = String(targetMsg.handoffBlock || '').trim();
        history = history.slice(0, reuseIdx + 1);
        userMsgIdx = reuseIdx;
        historyForApi = history.slice(0, reuseIdx);
        await persistSession();
      } else {
        const inp = container.querySelector('#mkw_ps_input');
        text = peekText;
        sentAttachments = peekAttachments;
        sentImages = pendingImages.slice();
        pendingImages = [];
        let psHandoffReceipt = null;
        try {
          if (psPendingHandoffDraft && typeof MKW_Personas !== 'undefined') {
            if (typeof MKW_Personas.buildHandoffReceipt === 'function') {
              psHandoffReceipt = MKW_Personas.buildHandoffReceipt(psPendingHandoffDraft);
            }
            if (typeof MKW_Personas.commitPendingHandoffOnSend === 'function') {
              const curCardKeyPs = typeof getCurrentCharacterKeyFast === 'function' ? getCurrentCharacterKeyFast() : '';
              const committedPs = MKW_Personas.commitPendingHandoffOnSend('preset', curCardKeyPs);
              turnHandoffBlock = typeof committedPs === 'string'
                ? committedPs.trim()
                : String(committedPs?.promptBlock || committedPs?.block || committedPs?.text || '').trim();
            }
            const twPs = typeof getTopWin === 'function' ? getTopWin() : window;
            (twPs || window).dispatchEvent(new CustomEvent('mkw:handoff-updated', { detail: { dept: 'preset' } }));
          }
        } catch {}
        const sentAttMeta = sentAttachments.map((a) => ({
          id: a.id,
          name: a.name,
          tokens: a.tokens || estTok(a.content || ''),
        }));
        const sentImgMeta = sentImages.map((im) => ({
          id: im.id || `img_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: im.name || '图片',
          kbStr: im.kbStr || '',
          dataUrl: im.dataUrl || '',
          muted: false,
          forceWake: false,
        }));
        history.push({
          id: `ps_${Date.now()}_u`,
          role: 'user',
          timestamp: Date.now(),
          content: text,
          sentAttachments: sentAttMeta,
          sentImages: sentImgMeta,
          ...(psHandoffReceipt ? { handoffCard: psHandoffReceipt } : {}),
          ...(turnHandoffBlock ? { handoffBlock: turnHandoffBlock } : {}),
        });
        userMsgIdx = history.length - 1;
        historyForApi = history.slice(0, -1);
        if (inp) {
          inp.value = '';
          try { inp.blur?.(); } catch {}
        }
        if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.set('preset_ai_chat', '');
      }

      if (maxHistFloors > 0 && historyForApi.length > maxHistFloors) {
        historyForApi = historyForApi.slice(-maxHistFloors);
      }

      isRunning = true;
      liveToolStatusText = '';
      presetTurnCasual = false;
      abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let usedFastSendUi = false;
      if (reuseIdx < 0) {
        usedFastSendUi = refreshPresetChatFast({ scrollBottom: true });
      }
      if (!usedFastSendUi) {
        render({ scrollChatToBottom: true });
      }

      try {
        const preCheckedHosts = getCheckedHostAssets();
        const unhydratedGit = preCheckedHosts.filter((a) => a.group === 'git_plugin' && a._gitBaseUrl && !a._gitHydrated);
        if (unhydratedGit.length) {
          liveToolStatusText = `🧩 正在同源拉取 ${unhydratedGit.length} 个 Git 插件源码…`;
          const stEl = container.querySelector('#mkw_ps_running_status');
          if (stEl) stEl.textContent = liveToolStatusText;
          await Promise.all(unhydratedGit.map((a) => hydrateGitPluginAsset(a)));
        }
        const res = await MKW_PresetAi.runPresetAiTurn({
          userText: text,
          handoffBlock: turnHandoffBlock,
          targetPresetName: getCurPresetName(),
          currentEntriesOverride: curDraftEntries,
          selectedCurrentIds: curSelectedIds,
          externalPresets,
          wbItems: getCheckedWbItems(),
          hostAssets: getCheckedHostAssets(),
          attachments: sentAttachments,
          images: sentImages,
          chatFloors: chatFloorCfg.enabled ? { ...chatFloorCfg } : null,
          history: historyForApi,
          summary,
          includeDisabledExt: false,
          forceMode,
          basketIndexMode: forceMode === 'index',
          maxHistFloors,
          signal: abortCtrl?.signal || null,
          onRouteDecided: (ev) => {
            presetTurnCasual = Boolean(ev?.usedCasualModel || ev?.mode === 'casual');
            liveToolStatusText = getPresetWaitingHint();
            const stEl = container.querySelector('#mkw_ps_running_status');
            if (stEl) stEl.textContent = liveToolStatusText;
          },
          onToolProgress: (ev) => {
            const maxTxt = ev?.maxRounds === Infinity ? '不限' : String(ev?.maxRounds || '');
            const rPrefix = ev?.round ? `第 ${ev.round}/${maxTxt} 轮 · ` : '';
            liveToolStatusText = `🔧 ${rPrefix}${ev?.label || '正在调用工具…'}（点右侧「停止」可随时中止）`;
            const stEl = container.querySelector('#mkw_ps_running_status');
            if (stEl) stEl.textContent = liveToolStatusText;
          },
        });
        const opsWithSelect = (res.validOps || []).map((op) => ({ ...op, _selected: true }));
        const wbOpsWithSelect = (res.validWbOps || []).map((op) => ({ ...op, _selected: true }));
        if ((res.routeKind === 'casual' || res.isPureChat) && userMsgIdx >= 0 && history[userMsgIdx]?.role === 'user') {
          if (res.routeKind === 'casual') history[userMsgIdx].sentAttachments = [];
          history[userMsgIdx]._isPureChat = true;
          history[userMsgIdx].targetPersonaId = res.speaker?.id || '';
        }
        history.push({
          id: `ps_${Date.now()}_a`,
          role: 'assistant',
          timestamp: Date.now(),
          speaker: res.speaker || null,
          _isPureChat: Boolean(res.isPureChat),
          routeKind: res.routeKind || 'work',
          content: res.reply,
          parsed: res.parsed,
          validOps: opsWithSelect,
          blockedOps: res.blockedOps,
          validWbOps: wbOpsWithSelect,
          blockedWbOps: res.blockedWbOps || [],
          wbApplied: false,
          wbSnapshot: null,
          validRxOps: (Array.isArray(res.validRxOps) ? res.validRxOps : []).map((op) => ({ ...op, _selected: true })),
          blockedRxOps: res.blockedRxOps || [],
          rxApplied: false,
          rxSnapshot: null,
          generatedFiles: res.generatedFiles || [],
          toolTrace: Array.isArray(res.toolTrace) ? res.toolTrace : [],
          apiRequestCount: Number(res.apiRequestCount) || 1,
          toolFallbackNote: String(res.toolFallbackNote || ''),
          staged: false,
        });
        await persistSession();
        const isPresetTabVisible = () => {
          try {
            const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
            const backdrop = typeof BACKDROP_ID === 'string'
              ? topDoc.getElementById(BACKDROP_ID)
              : topDoc.querySelector('.tr-backdrop');
            if (!backdrop?.classList?.contains('open')) return false;
            const pane = container?.closest?.('.tr-pane');
            if (pane) return pane.classList.contains('active');
            const activePane = topDoc.querySelector('.tr-pane.active');
            return !activePane || activePane.getAttribute('data-pane') === 'preset';
          } catch {
            return true;
          }
        };
        const openPresetFromToast = () => {
          try {
            if (typeof openModal === 'function') openModal();
            const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
            const md = typeof MODAL_ID === 'string' ? topDoc.getElementById(MODAL_ID) : topDoc;
            const tabBtn = md?.querySelector?.('.tr-tab[data-tab="preset"]');
            if (tabBtn && !tabBtn.classList.contains('active')) tabBtn.click();
          } catch {}
        };
        if (!isPresetTabVisible() && typeof showToast === 'function') {
          const totalOps = opsWithSelect.length
            + wbOpsWithSelect.length
            + (Array.isArray(res.validRxOps) ? res.validRxOps.length : 0)
            + (Array.isArray(res.generatedFiles) ? res.generatedFiles.length : 0);
          const doneMsg = totalOps > 0
            ? `✅ 统筹后台任务已完成（${totalOps} 项改动/产物），点此打开查看`
            : '✅ 统筹后台任务已完成，点此打开查看';
          showToast(doneMsg, false, { duration: 7500, onClick: openPresetFromToast });
        }
        // 按玩家在「连接 → 分功能路由」里设定的记忆策略自动执行（默认 disabled 0请求；主动设为 ai 时走「记忆压缩」专用线路）
        if (!res.isPureChat && res.routeKind !== 'casual') {
          const presetKeyAtStart = String(getCurPresetName() || '').trim();
          setTimeout(async () => {
            if (isRunning) return;
            if (String(getCurPresetName() || '').trim() !== presetKeyAtStart) return;
            try {
              if (typeof MKW_PresetAi?.compressPresetMemoryIfNeeded !== 'function') return;
              const cRes = await MKW_PresetAi.compressPresetMemoryIfNeeded({
                history,
                summary,
                presetName: presetKeyAtStart,
                getActivePresetName: getCurPresetName,
              });
              if (String(getCurPresetName() || '').trim() !== presetKeyAtStart) return;
              if (cRes?.changed) {
                summary = String(cRes.summary || '');
                await persistSession();
                render();
              }
            } catch {}
          }, 20);
        } else if (res.isPureChat && res.speaker?.id && res.speaker.id !== 'tool' && typeof compressPersonaMemoryIfNeeded === 'function') {
          const spId = res.speaker.id;
          const spName = res.speaker.nickname || res.speaker.name || spId;
          setTimeout(async () => {
            try {
              const pRes = await compressPersonaMemoryIfNeeded(spId, spName);
              if (pRes?.compressed && pRes.mode === 'ai') {
                history.push({
                  id: `ps_pmem_${Date.now()}`,
                  role: 'notice',
                  isMemNotice: true,
                  memNoticeType: 'persona',
                  targetPersonaId: spId,
                  timestamp: Date.now(),
                  content: `个人记忆已压缩 · ${spName}`,
                });
                await persistSession();
                render();
              } else if (pRes?.compressed) {
                render();
              }
            } catch {}
          }, 25);
        }
      } catch (e) {
        const errInfo = typeof classifyUpstreamPayloadError === 'function' ? classifyUpstreamPayloadError(e) : null;
        if (errInfo && (errInfo.kind === 'payload_too_large' || errInfo.kind === 'context_length')) {
          if (text) {
            try {
              const curDraft = typeof MKW_DraftStore !== 'undefined' ? String(MKW_DraftStore.get('preset_ai_chat') || '') : '';
              if (!curDraft.trim() && typeof MKW_DraftStore !== 'undefined') {
                MKW_DraftStore.set('preset_ai_chat', text);
              }
            } catch {}
          }
          history.push({
            id: `ps_${Date.now()}_e`,
            role: 'assistant',
            isError: true,
            timestamp: Date.now(),
            content: errInfo.title || `请求失败：${e?.message || e}`,
            payloadErrorInfo: errInfo,
            retryUserText: text,
            retryUserIdx: userMsgIdx,
            validOps: [],
            blockedOps: [],
          });
        } else {
          const msg = e?.name === 'AbortError' ? '已中止本次生成。' : `请求失败：${e?.message || e}`;
          history.push({
            id: `ps_${Date.now()}_e`,
            role: 'assistant',
            isError: true,
            timestamp: Date.now(),
            content: msg,
            validOps: [],
            blockedOps: [],
          });
        }
        try { await persistSession(); } catch {}
        if (e?.name !== 'AbortError' && typeof showToast === 'function') {
          let bgHidden = false;
          try {
            const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
            const backdrop = typeof BACKDROP_ID === 'string'
              ? topDoc.getElementById(BACKDROP_ID)
              : topDoc.querySelector('.tr-backdrop');
            if (!backdrop?.classList?.contains('open')) {
              bgHidden = true;
            } else {
              const pane = container?.closest?.('.tr-pane');
              const activePane = topDoc.querySelector('.tr-pane.active');
              bgHidden = pane ? !pane.classList.contains('active') : Boolean(activePane && activePane.getAttribute('data-pane') !== 'preset');
            }
          } catch {}
          if (bgHidden) {
            showToast('🔴 统筹后台任务失败，点此打开查看', true, {
              duration: 7500,
              onClick: () => {
                try {
                  if (typeof openModal === 'function') openModal();
                  const topDoc = typeof getTopWin === 'function' ? getTopWin().document : document;
                  const md = typeof MODAL_ID === 'string' ? topDoc.getElementById(MODAL_ID) : topDoc;
                  const tabBtn = md?.querySelector?.('.tr-tab[data-tab="preset"]');
                  if (tabBtn && !tabBtn.classList.contains('active')) tabBtn.click();
                } catch {}
              },
            });
          }
        }
      } finally {
        isRunning = false;
        liveToolStatusText = '';
        abortCtrl = null;
        if (!usedFastSendUi || !refreshPresetChatFast({ scrollBottom: true })) {
          render({ scrollChatToBottom: true });
        }
      }
    }

    function buildHandoffBannerHtml() {
      return MKW_PresetStudioTemplates.buildHandoffBannerHtml();
    }

    function bindHandoffDismissEvent() {
      container.querySelector('#mkw_ps_handoff_dismiss')?.addEventListener('click', () => {
        if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.clearPendingHandoff === 'function') {
          try { MKW_Personas.clearPendingHandoff('preset'); } catch {}
        }
        const bannerEl = container.querySelector('#mkw_ps_handoff_banner');
        if (bannerEl) bannerEl.remove();
      });
    }

    function refreshHandoffBannerInPlace() {
      const wrap = container.querySelector('#mkw_ps_composer_wrap');
      if (!wrap) return;
      const oldBanner = wrap.querySelector('#mkw_ps_handoff_banner');
      if (oldBanner) oldBanner.remove();
      const html = buildHandoffBannerHtml().trim();
      if (!html) return;
      wrap.insertAdjacentHTML('afterbegin', html);
      bindHandoffDismissEvent();
    }

    // 消息级事件绑定与加载更早消息增量函数（挂载级，供整页渲染/局部刷新共用）
      function bindPresetChatHandlers(bindRoot = container) {
      bindRoot.querySelectorAll('.mkw-ps-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          if (!Number.isInteger(idx) || idx < 0 || idx >= history.length) return;
          const removed = history[idx];
          history.splice(idx, 1);
          if (removed?.role !== 'user') {
            try {
              if (typeof MKW_BackstageLedger !== 'undefined') {
                MKW_BackstageLedger.popRoomSnapshot('preset', GLOBAL_SESSION_KEY);
              }
            } catch {}
          }
          await persistSession();
          render();
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-copy').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.dataset.midx);
          const msg = history[idx];
          if (!msg) return;
          let copyText = String(msg.content || '');
          if (msg.role !== 'user' && typeof cleanAssistantDisplayText === 'function') {
            const c = cleanAssistantDisplayText(
              msg.content,
              (obj) => Boolean(obj && (Array.isArray(obj.presetOperations) || Array.isArray(obj.operations) || Array.isArray(obj.worldbookOperations) || Array.isArray(obj.wbOperations) || Array.isArray(obj.fileOperations) || Array.isArray(obj.exportFiles)))
            );
            copyText = c.text || msg.parsed?.summary || copyText;
          }
          if (await copyTextToClipboard(copyText)) notify('已复制到剪贴板', 'success');
          else notify('复制失败，请手动选中复制', 'error');
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-edit-user').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          if (!Number.isInteger(idx) || !history[idx] || history[idx].role !== 'user') return;
          editingUserMsgIdx = idx;
          render();
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-edit-cancel').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingUserMsgIdx = -1;
          render();
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-edit-save').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.dataset.midx);
          const ta = container.querySelector(`.mkw-ps-edit-ta[data-midx="${idx}"]`);
          const nextTxt = String(ta?.value || '').trim();
          if (!nextTxt) { notify('消息内容不能为空', 'warning'); return; }
          if (history[idx] && history[idx].role === 'user') {
            history[idx].content = nextTxt;
            await persistSession();
          }
          editingUserMsgIdx = -1;
          render();
          notify('已保存修改', 'success');
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-edit-save-retry').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          const ta = container.querySelector(`.mkw-ps-edit-ta[data-midx="${idx}"]`);
          const nextTxt = String(ta?.value || '').trim();
          if (!nextTxt) { notify('消息内容不能为空', 'warning'); return; }
          if (history[idx] && history[idx].role === 'user') {
            history[idx].content = nextTxt;
            await persistSession();
          }
          editingUserMsgIdx = -1;
          render();
          handleSend({ reuseUserIdx: idx });
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-retry-user').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          if (!Number.isInteger(idx) || idx < 0 || idx >= history.length) return;
          handleSend({ reuseUserIdx: idx });
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-img-toggle').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const mIdx = Number(btn.dataset.midx);
          const iIdx = Number(btn.dataset.iidx);
          const im = history[mIdx]?.sentImages?.[iIdx];
          if (!im) return;
          if (im.muted || btn.dataset.collapsed === '1') {
            im.muted = false;
            im.forceWake = true;
            notify(`已唤醒历史图片「${im.name || '图片'}」`, 'info');
          } else {
            im.muted = true;
            im.forceWake = false;
            notify(`已休眠历史图片「${im.name || '图片'}」（后续不再自动带上）`, 'info');
          }
          await persistSession();
          render();
        });
      });
      const findRetryTargetForErr = (errMsgIdx) => {
        const errMsg = history[errMsgIdx];
        if (Number.isInteger(errMsg?.retryUserIdx) && history[errMsg.retryUserIdx]?.role === 'user') {
          return errMsg.retryUserIdx;
        }
        for (let i = errMsgIdx - 1; i >= 0; i--) {
          if (history[i]?.role === 'user') return i;
        }
        return -1;
      };
      bindRoot.querySelectorAll('.mkw-ps-err-retry-index').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (isRunning) return;
          if (isPresetProfileModeNow()) {
            notify('当前为酒馆连接预设（Profile）模式，不支持工具按需目录精读。请前往「连接」切换为「自定义 API」（开启工具），或移除/精简超大文件后再重发。', 'warning');
            return;
          }
          const idx = Number(btn.dataset.midx);
          const curPt = getPresetToolsCfg();
          const hasBasketTool = Array.isArray(curPt.selected) && curPt.selected.includes('read_file_basket');
          if (!curPt.enabled || !hasBasketTool) {
            const nextSel = Array.from(new Set([...(curPt.selected || []), 'read_file_basket']));
            savePresetToolsCfg({ enabled: true, selected: nextSel });
            notify(curPt.enabled ? '已自动补充启用「文件篮精读」，正切换按需目录重发…' : '已开启统筹工具并启用「文件篮精读」，正切换按需目录重发…', 'info');
          }
          const uIdx = findRetryTargetForErr(idx);
          if (uIdx >= 0) {
            handleSend(uIdx, { forceMode: 'index' });
          } else if (history[idx]?.retryUserText) {
            const inp = container.querySelector('#mkw_ps_input');
            if (inp) inp.value = history[idx].retryUserText;
            handleSend(-1, { forceMode: 'index' });
          }
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-err-retry-trim').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          const curPt = getPresetToolsCfg();
          const uIdx = findRetryTargetForErr(idx);
          const mode = (curPt.enabled && !isPresetProfileModeNow()) ? 'index' : 'direct';
          if (uIdx >= 0) {
            handleSend(uIdx, { forceMode: mode, maxHistFloors: 10 });
          } else if (history[idx]?.retryUserText) {
            const inp = container.querySelector('#mkw_ps_input');
            if (inp) inp.value = history[idx].retryUserText;
            handleSend(-1, { forceMode: mode, maxHistFloors: 10 });
          }
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-retry-ai').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (isRunning) return;
          const idx = Number(btn.dataset.midx);
          if (!Number.isInteger(idx) || idx < 0 || idx >= history.length) return;
          let prevUserIdx = -1;
          for (let i = idx - 1; i >= 0; i--) {
            if (history[i]?.role === 'user') { prevUserIdx = i; break; }
          }
          if (prevUserIdx < 0) return notify('未找到对应的上一条用户指令', 'error');
          try {
            if (typeof MKW_BackstageLedger !== 'undefined') {
              MKW_BackstageLedger.popRoomSnapshot('preset', GLOBAL_SESSION_KEY);
            }
          } catch {}
          handleSend({ reuseUserIdx: prevUserIdx });
        });
      });

      // AI 补丁逐条勾选
      bindRoot.querySelectorAll('.mkw-ps-op-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const msg = history[Number(chk.dataset.midx)];
          const op = msg?.validOps?.[Number(chk.dataset.oidx)];
          if (op) {
            op._selected = chk.checked;
            if (!syncPsCheckboxMsgDom(chk, 'op', msg)) render();
          }
        });
      });

      // 新建局部正则逐条勾选
      bindRoot.querySelectorAll('.mkw-ps-rx-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const msg = history[Number(chk.dataset.midx)];
          const op = msg?.validRxOps?.[Number(chk.dataset.ridx)];
          if (op) {
            op._selected = chk.checked;
            if (!syncPsCheckboxMsgDom(chk, 'rx', msg)) render();
          }
        });
      });

      // 确认执行持久化资产操作（角色卡/预设/全局正则脚本；禁删，支持快照撤回）
      bindRoot.querySelectorAll('.mkw-ps-rx-apply').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const msg = history[Number(btn.dataset.midx)];
          const picked = (msg?.validRxOps || []).filter((op) => op._selected !== false);
          if (picked.length === 0) return;
          if (typeof MKW_AssetEngine === 'undefined') {
            return notify('资产写入引擎未就绪', 'error');
          }
          btn.disabled = true;
          try {
            const fieldOps = picked.filter((op) => (op.kind || op.assetKind) === 'field').map((op) => ({ ...op, target: 'field' }));
            const regexOperations = picked.filter((op) => (op.kind || op.assetKind || 'regex') === 'regex').map((op) => ({ ...op, scope: op.scope || 'card' }));
            const scriptOperations = picked.filter((op) => (op.kind || op.assetKind) === 'script').map((op) => ({ ...op, scope: op.scope || 'card' }));
            let fieldRes = null;
            if (fieldOps.length > 0) {
              if (typeof applyCardOperations !== 'function') { btn.disabled = false; return notify('角色卡字段写入引擎未就绪', 'error'); }
              fieldRes = await applyCardOperations(fieldOps);
            }
            let res = null;
            if (regexOperations.length > 0 || scriptOperations.length > 0) {
              res = await MKW_AssetEngine.applyAssetOperations({
                regexOperations,
                scriptOperations,
                moduleKey: 'preset',
                presetName: msg.presetName || (typeof MKW_PresetManager !== 'undefined' && MKW_PresetManager.getActivePresetName ? MKW_PresetManager.getActivePresetName() : ''),
              });
            }
            const totalApplied = (Number(fieldRes?.stats?.fields) || 0) + (Number(res?.applied) || 0);
            if (totalApplied <= 0) {
              btn.disabled = false;
              return notify('资产操作失败：' + ((fieldRes?.stats?.misses && fieldRes.stats.misses[0]) || (res?.blocked && res.blocked[0]) || '未写入有效改动'), 'error');
            }
            msg.rxApplied = true;
            msg.rxSnapshot = fieldRes?.prevCardSnapshot || res?.card?.prevCardSnapshot || null;
            msg.rxGlobalSnapshotId = res?.global?.snapshotId || '';
            msg.rxPresetApplied = (res?.scopes?.preset || 0) > 0;
            msg.rxAppliedCount = totalApplied;
            await persistSession();
            try {
              const stCtx = typeof getSTContext === 'function' ? getSTContext() : null;
              if (stCtx && typeof stCtx.reloadCurrentChat === 'function') await stCtx.reloadCurrentChat();
            } catch {}
            const blockedNote = Array.isArray(res.blocked) && res.blocked.length > 0 ? `（${res.blocked.length} 项被拦截：${res.blocked[0]}）` : '';
            try {
              if (typeof MKW_StudioWorkspace !== 'undefined') {
                MKW_StudioWorkspace.addLog({ dept: 'preset', actor: '统筹', kind: 'apply', summary: '统筹应用持久化资产改动 ' + totalApplied + ' 项' + blockedNote, detail: '角色卡字段/预设/全局/角色卡正则脚本', status: 'done' });
              }
            } catch {}
            notify(`✅ 已写入 ${totalApplied} 项持久化资产改动（含角色卡/预设/全局）${blockedNote}`);
            render();
          } catch (err) {
            btn.disabled = false;
            notify(`资产操作异常：${err?.message || err}`, 'error');
          }
        });
      });

      // 一键撤回资产操作
      bindRoot.querySelectorAll('.mkw-ps-rx-undo').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const msg = history[Number(btn.dataset.midx)];
          if (!msg || (!msg.rxSnapshot && !msg.rxGlobalSnapshotId && !msg.rxPresetApplied)) return;
          btn.disabled = true;
          try {
            if (msg.rxGlobalSnapshotId && typeof restoreGlobalSnapshot === 'function') await restoreGlobalSnapshot(msg.rxGlobalSnapshotId);
            if (msg.rxPresetApplied && typeof MKW_PresetManager !== 'undefined' && typeof MKW_PresetManager.rollbackLast === 'function') await MKW_PresetManager.rollbackLast();
            if (msg.rxSnapshot && typeof restoreCharacterFromSnapshot === 'function') await restoreCharacterFromSnapshot(msg.rxSnapshot);
            msg.rxApplied = false;
            msg.rxSnapshot = null;
            msg.rxGlobalSnapshotId = '';
            msg.rxPresetApplied = false;
            await persistSession();
            notify('↩️ 已撤回本次持久化资产改动');
            render();
          } catch (err) {
            btn.disabled = false;
            notify(`撤回失败：${err?.message || err}`, 'error');
          }
        });
      });

      // 勾选改动项只原地更新该方案卡片的透明度/计数/按钮，不再整页重建
      function syncPsCheckboxMsgDom(chk, kind, msg) {
        try {
          if (!chk || !msg) return false;
          const row = chk.parentNode ? chk.parentNode.parentNode : null;
          if (row) row.style.opacity = chk.checked ? '1' : '0.55';
          const root = row ? row.parentNode : null;
          if (!root) return false;
          const headDiv = root.firstElementChild;
          const labelSpan = headDiv ? headDiv.querySelector('span') : null;
          if (kind === 'op') {
            const validOps = Array.isArray(msg.validOps) ? msg.validOps : [];
            const selectedCount = validOps.filter((op) => op && op._selected !== false).length;
            if (labelSpan) labelSpan.textContent = `📋 预设改动方案（已选 ${selectedCount}/${validOps.length} 项）`;
            const stageBtn = root.querySelector('.mkw-ps-stage');
            if (stageBtn) {
              stageBtn.textContent = `📥 暂存到草稿 (${selectedCount})`;
              stageBtn.disabled = Boolean(msg.staged || selectedCount === 0);
            }
            const cloneBtn = root.querySelector('.mkw-ps-clone');
            if (cloneBtn) cloneBtn.disabled = selectedCount === 0;
          } else if (kind === 'wb') {
            const validWbOps = Array.isArray(msg.validWbOps) ? msg.validWbOps : [];
            const wbSelectedCount = validWbOps.filter((op) => op && op._selected !== false).length;
            if (labelSpan) labelSpan.textContent = `📚 世界书改动方案（已选 ${wbSelectedCount}/${validWbOps.length} 项 · EJS预检已过）`;
            const applyBtn = root.querySelector('.mkw-ps-wb-apply');
            if (applyBtn) {
              applyBtn.textContent = `✅ 确认写入世界书 (${wbSelectedCount})`;
              applyBtn.disabled = Boolean(msg.wbApplied || wbSelectedCount === 0);
            }
          } else if (kind === 'rx') {
            const validRxOps = Array.isArray(msg.validRxOps) ? msg.validRxOps : [];
            const rxSelectedCount = validRxOps.filter((op) => op && op._selected !== false).length;
            if (labelSpan) labelSpan.textContent = `🧩 持久化资产改动（已选 ${rxSelectedCount}/${validRxOps.length} 项 · 角色卡/预设/全局正则脚本 · 禁删）`;
            const applyBtn = root.querySelector('.mkw-ps-rx-apply');
            if (applyBtn) {
              applyBtn.textContent = `✅ 确认写入资产改动 (${rxSelectedCount})`;
              applyBtn.disabled = Boolean(msg.rxApplied || rxSelectedCount === 0);
            }
          }
          return true;
        } catch {
          return false;
        }
      }

      // 世界书补丁逐条勾选
      bindRoot.querySelectorAll('.mkw-ps-wb-op-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const msg = history[Number(chk.dataset.midx)];
          const op = msg?.validWbOps?.[Number(chk.dataset.widx)];
          if (op) {
            op._selected = chk.checked;
            if (!syncPsCheckboxMsgDom(chk, 'wb', msg)) render();
          }
        });
      });

      // 世界书应用/撤回后只局部更新当前消息卡片，避免整页重建（含长历史/大世界书列表）
      function patchPsWbMsgDom(msgIdx) {
        try {
          const msg = history[msgIdx];
          if (!msg) return false;
          const applyBtn = container.querySelector(`.mkw-ps-wb-apply[data-midx="${msgIdx}"]`);
          if (!applyBtn) return false;
          const actionRow = applyBtn.parentNode;
          const root = actionRow ? actionRow.parentNode : null;
          const headRow = root ? root.firstElementChild : null;
          if (headRow) {
            let badge = null;
            for (const ch of Array.from(headRow.children || [])) {
              if (String(ch.textContent || '').includes('已写入世界书')) { badge = ch; break; }
            }
            if (msg.wbApplied) {
              if (!badge) {
                const doc = container.ownerDocument || document;
                const sp = doc.createElement('span');
                sp.setAttribute('style', 'font-size:11px;color:#059669;font-weight:700;');
                sp.textContent = '✅ 已写入世界书';
                headRow.appendChild(sp);
              }
            } else if (badge) {
              badge.remove();
            }
          }
          container.querySelectorAll(`.mkw-ps-wb-op-chk[data-midx="${msgIdx}"]`).forEach((chk) => {
            chk.disabled = Boolean(msg.wbApplied);
          });
          const wbSelectedCount = (Array.isArray(msg.validWbOps) ? msg.validWbOps : []).filter((op) => op && op._selected !== false).length;
          applyBtn.disabled = Boolean(msg.wbApplied || wbSelectedCount === 0);
          let undoBtn = container.querySelector(`.mkw-ps-wb-undo[data-midx="${msgIdx}"]`);
          if (msg.wbApplied && msg.wbSnapshot) {
            if (!undoBtn && actionRow) {
              const doc = container.ownerDocument || document;
              undoBtn = doc.createElement('button');
              undoBtn.setAttribute('type', 'button');
              undoBtn.setAttribute('class', 'tr-btn xs warn mkw-ps-wb-undo');
              undoBtn.setAttribute('data-midx', String(msgIdx));
              undoBtn.textContent = '↩️ 撤回本次写入';
              undoBtn.addEventListener('click', () => { handlePsWbUndoClick(undoBtn); });
              actionRow.appendChild(undoBtn);
            }
          } else if (undoBtn) {
            undoBtn.remove();
          }
          return true;
        } catch {
          return false;
        }
      }

      async function handlePsWbUndoClick(btn) {
        const msg = history[Number(btn.dataset.midx)];
        if (!msg?.wbSnapshot || typeof rollbackSnapshot !== 'function') return;
        btn.disabled = true;
        try {
          const restored = await rollbackSnapshot(msg.wbSnapshot);
          msg.wbApplied = false;
          msg.wbSnapshot = null;
          await persistSession();
          notify(`↩️ 已撤回本次世界书改动（恢复：${restored.join('、')}）`, 'success');
          if (!patchPsWbMsgDom(Number(btn.dataset.midx))) render();
        } catch (err) {
          btn.disabled = false;
          notify(`撤回失败：${err?.message || err}`, 'error');
        }
      }

      // 确认写入世界书（带快照与 EJS 缓存刷新）
      bindRoot.querySelectorAll('.mkw-ps-wb-apply').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const msg = history[Number(btn.dataset.midx)];
          const pickedWb = (msg?.validWbOps || []).filter((op) => op._selected !== false);
          if (pickedWb.length === 0) return;
          if (typeof applyOperationsWithSnapshot !== 'function') {
            return notify('世界书写入引擎未就绪', 'error');
          }
          btn.disabled = true;
          try {
            // 严格分流：普通世界书零介入；仅当目标书精确命中通用套皮资料库时，才对漏写前缀的新增 NPC 补当前卡前缀并在写入后同步动态隔离
            const curCardName = typeof getCurrentCharInfo === 'function' ? String(getCurrentCharInfo()?.name || '').trim() : '';
            let touchedGlobalTaopi = false;
            const normalizedWbOps = pickedWb.map((rawOp) => {
              const op = { ...rawOp };
              const cleanBook = typeof sanitizeBookName === 'function' ? sanitizeBookName(op.book) : String(op.book || '').trim();
              if (typeof GLOBAL_TAOPI_BOOK === 'string' && cleanBook === GLOBAL_TAOPI_BOOK) {
                touchedGlobalTaopi = true;
                const act = String(op.action || 'create').toLowerCase();
                if (
                  act === 'create'
                  && curCardName
                  && typeof isTaopiSystemEntry === 'function' && !isTaopiSystemEntry(op)
                  && typeof isTaopiUserEntry === 'function' && !isTaopiUserEntry(op)
                  && typeof isAnyGlobalPrefixedEntry === 'function' && !isAnyGlobalPrefixedEntry(op)
                  && typeof getGlobalCardPrefix === 'function'
                ) {
                  op.comment = `${getGlobalCardPrefix(curCardName)}${String(op.comment || '未命名角色').trim()}`;
                }
              }
              return op;
            });
            const summaryText = msg.parsed?.summary || `统筹写入世界书（${normalizedWbOps.length}项）`;
            const res = await applyOperationsWithSnapshot(normalizedWbOps, {}, summaryText);
            if (res?.skipped) {
              notify('内容无实质变化，已跳过写入', 'warning');
              btn.disabled = false;
              return;
            }
            if (touchedGlobalTaopi && typeof syncGlobalTaopiBookActivation === 'function') {
              await syncGlobalTaopiBookActivation().catch(() => {});
            }
            msg.wbApplied = true;
            msg.wbSnapshot = res.snapshot || null;
            try {
              if (typeof MKW_BackstageLedger !== 'undefined') {
                const books = Array.from(new Set(pickedWb.map((x) => x.book).filter(Boolean))).slice(0, 2).join('、');
                MKW_BackstageLedger.record({
                  dept: 'preset',
                  actor: msg.speaker?.name || '统筹',
                  cardName: typeof getCurrentCharInfo === 'function' ? (getCurrentCharInfo()?.name || '') : '',
                  summary: `确认写入世界书《${books}》（+${res.stats.created}/改${res.stats.updated + res.stats.patched}/删${res.stats.deleted}）`,
                });
              }
            } catch {}
            await persistSession();
            const missNote = res.stats?.patchMisses?.length ? `（⚠️ ${res.stats.patchMisses.length} 处局部片段未命中）` : '';
            notify(`✅ 已写入世界书：新增 ${res.stats.created} / 改写 ${res.stats.updated + res.stats.patched} / 删除 ${res.stats.deleted}${missNote}`, res.stats?.patchMisses?.length ? 'warning' : 'success');
            if (!patchPsWbMsgDom(Number(btn.dataset.midx))) render();
          } catch (err) {
            btn.disabled = false;
            const root = container.closest('#' + MODAL_ID);
            if (root) renderCrashRecoveryBanner(root);
            notify(`写入世界书失败：${err?.message || err}`, 'error');
          }
        });
      });

      // 撤回统筹的世界书写入
      bindRoot.querySelectorAll('.mkw-ps-wb-undo').forEach((btn) => {
        btn.addEventListener('click', () => { handlePsWbUndoClick(btn); });
      });

      // AI 补丁暂存到草稿（不直接触发酒馆保存/重载）
      bindRoot.querySelectorAll('.mkw-ps-stage').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const msg = history[Number(btn.dataset.midx)];
          const pickedOps = (msg?.validOps || []).filter((op) => op._selected !== false);
          if (pickedOps.length === 0) return;
          const res = stageOperationsToDraft(pickedOps);
          msg.staged = true;
          await persistSession();
          notify(`已暂存 ${res.appliedCount} 项改动到草稿（可继续修改，最后点击顶部「一键应用到酒馆」）`, 'success');
          render();
        });
      });

      // 直接另存为专版
      bindRoot.querySelectorAll('.mkw-ps-clone').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const msg = history[Number(btn.dataset.midx)];
          const pickedOps = (msg?.validOps || []).filter((op) => op._selected !== false);
          if (pickedOps.length === 0) return;
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const defName = `${getCurPresetName()}·改写版`;
          const newName = typeof topWin.prompt === 'function' ? topWin.prompt('输入新专版预设名称（不会改动原预设）：', defName) : defName;
          if (!newName || !newName.trim()) return;
          const res = typeof MKW_PresetManager?.applyPresetOperationsToTarget === 'function'
            ? await MKW_PresetManager.applyPresetOperationsToTarget(getCurPresetName(), [...stagedOps, ...pickedOps], { cloneAsName: newName.trim() })
            : MKW_PresetManager.applyPresetOperations([...stagedOps, ...pickedOps], { cloneAsName: newName.trim() });
          if (!res?.ok) {
            notify(res?.reason || '另存专版失败', 'error');
            return;
          }
          notify(res.downloaded ? `已导出专版预设《${newName.trim()}.json》` : `已保存专版预设《${newName.trim()}》，原预设未受影响`, 'success');
          render();
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-dl-file').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gf = history[Number(btn.dataset.midx)]?.generatedFiles?.[Number(btn.dataset.fidx)];
          if (!gf) return;
          await ensureGeneratedFilePayload(gf);
          if (downloadTextFile(gf.outputName, gf.afterContent)) {
            notify(`已下载《${gf.outputName}》`, 'success');
          }
        });
      });
      bindRoot.querySelectorAll('.mkw-ps-diff-file').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gf = history[Number(btn.dataset.midx)]?.generatedFiles?.[Number(btn.dataset.fidx)];
          if (!gf) return;
          await ensureGeneratedFilePayload(gf);
          viewerState = { mode: 'file_diff', file: gf };
          render();
        });
      });
      bindRoot.querySelectorAll('.mkw-handoff-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const toDept = String(btn.dataset.handoffDept || '').trim();
          const hSummary = String(btn.dataset.handoffSummary || '').trim();
          const fromPersonaName = String(btn.dataset.handoffFrom || '').trim() || '统筹';
          if (!toDept) return;
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.setPendingHandoff === 'function') {
            try {
              MKW_Personas.setPendingHandoff({
                fromDept: 'preset',
                fromPersonaName,
                toDept,
                summary: hSummary,
              });
            } catch {}
          }
          try {
            const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
            const evDetail = { tab: toDept, fromDept: 'preset' };
            topWin?.dispatchEvent?.(new CustomEvent('mkw:switch-tab', { detail: evDetail }));
            if (typeof window !== 'undefined' && window !== topWin) {
              window.dispatchEvent(new CustomEvent('mkw:switch-tab', { detail: evDetail }));
            }
          } catch {}
        });
      });
      }

      function handlePsLoadMoreIncremental() {
        const chatBox = container.querySelector('#mkw_ps_chat');
        const oldLimit = Number(container._psVisLimit) || 30;
        if (!chatBox) { container._psVisLimit = oldLimit + 30; render(); return; }
        try {
          const psVisFlagsNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
            ? MKW_Personas.computeVisibleMessageFlags(history, 'preset', '')
            : history.map(() => true);
          const visIdxNow = [];
          for (let i = 0; i < history.length; i++) { if (psVisFlagsNow[i]) visIdxNow.push(i); }
          const oldHidden = visIdxNow.length > 40 ? Math.max(0, visIdxNow.length - oldLimit) : 0;
          const nextLimit = oldLimit + 30;
          const nextHidden = visIdxNow.length > 40 ? Math.max(0, visIdxNow.length - nextLimit) : 0;
          if (nextHidden >= oldHidden || oldHidden <= 0) {
            container._psVisLimit = nextLimit;
            const lb = chatBox.querySelector('#mkw_ps_load_more_btn');
            if (lb && lb.parentNode) lb.parentNode.remove();
            return;
          }
          const newSlice = visIdxNow.slice(nextHidden, oldHidden);
          const curByIdNow = new Map(curDraftEntries.map((e) => [String(e.id), e]));
          const draftRevNow = _getPsDraftEntriesRev(curDraftEntries);
          const basketSigNow = basketFiles.map((b) => `${b.id || b.name}:${b.enabled ? 1 : 0}`).join(',');
          const personaEnabledNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isEnabled === 'function' ? MKW_Personas.isEnabled() : false;
          const activePersonaIdNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
            ? (MKW_Personas.getActivePersona('preset', '')?.id || 'tool')
            : 'tool';
          const envSigNow = `1:${isPresetProfileModeNow() ? 1 : 0}:${getPresetToolsCfg()?.enabled ? 1 : 0}`;
          const sharedCtxNow = { draftRev: draftRevNow, basketSig: basketSigNow, envSig: envSigNow };
          const imgWinNow = computeActiveImageWindowKeys();
          const tmpDoc = chatBox.ownerDocument || document;
          const tmpHost = tmpDoc.createElement('div');
          const parts = new Array(newSlice.length);
          for (let k = 0; k < newSlice.length; k++) {
            const idx = newSlice[k];
            parts[k] = renderMessageHtml(history[idx], idx, curByIdNow, imgWinNow, sharedCtxNow);
          }
          tmpHost.innerHTML = parts.join('');
          bindPresetChatHandlers(tmpHost);
          syncPsChatRunningDisabled(tmpHost);
          const newNodes = Array.from(tmpHost.children || []);
          if (newNodes.length === 0) { container._psVisLimit = nextLimit; render(); return; }
          const prevScrollHeight = chatBox.scrollHeight;
          const prevScrollTop = chatBox.scrollTop;
          const loadBtn = chatBox.querySelector('#mkw_ps_load_more_btn');
          const loadWrap = loadBtn ? loadBtn.parentNode : null;
          container._psVisLimit = nextLimit;
          if (loadWrap && loadWrap.parentNode === chatBox) {
            if (nextHidden > 0) {
              loadBtn.textContent = `⬆️ 加载更早消息（还有 ${nextHidden} 条）`;
              loadWrap.after(...newNodes);
            } else {
              loadWrap.replaceWith(...newNodes);
            }
          } else {
            const firstMsg = chatBox.querySelector('.tr-msg-wrap');
            if (firstMsg && firstMsg.parentNode === chatBox) {
              const parent = firstMsg.parentNode;
              const ref = firstMsg;
              for (const n of newNodes) {
                if (n.parentNode) n.parentNode.removeChild(n);
                parent.insertBefore(n, ref);
              }
            } else {
              for (const n of newNodes) chatBox.appendChild(n);
            }
          }
          const deltaH = chatBox.scrollHeight - prevScrollHeight;
          if (deltaH > 0) chatBox.scrollTop = prevScrollTop + deltaH;
        } catch (err) {
          container._psVisLimit = oldLimit + 30;
          render();
        }
      }

    function syncPsRunningStatusDom(chatEl) {
      if (!chatEl) return;
      let stEl = chatEl.querySelector('#mkw_ps_running_status');
      if (isRunning) {
        const text = liveToolStatusText || getPresetWaitingHint();
        if (!stEl) {
          const doc = chatEl.ownerDocument || document;
          stEl = doc.createElement('div');
          stEl.setAttribute('id', 'mkw_ps_running_status');
          stEl.setAttribute('class', 'tr-muted');
          stEl.setAttribute('style', 'font-size:12px;padding:6px 2px;font-weight:600;');
          stEl.textContent = text;
          chatEl.appendChild(stEl);
        } else {
          stEl.textContent = text;
        }
      } else if (stEl) {
        stEl.remove();
      }
    }

    function syncPsChatRunningDisabled(rootEl) {
      if (!rootEl) return;
      const isRun = Boolean(isRunning);
      const nodes = rootEl.querySelectorAll('.mkw-ps-edit-user, .mkw-ps-retry-user, .mkw-ps-del, .mkw-ps-retry-ai, .mkw-ps-edit-save-retry, .mkw-ps-err-retry-index, .mkw-ps-err-retry-trim');
      for (const el of nodes) {
        if (el.disabled !== isRun) el.disabled = isRun;
      }
    }

    // 发送开始/结束时只局部刷新聊天区与关键状态，避免整页重建
    function buildPsChatContentHtml() {
      const curNameNow = getCurPresetName();
      const curByIdNow = new Map(curDraftEntries.map((e) => [String(e.id), e]));
      const draftRevNow = _getPsDraftEntriesRev(curDraftEntries);
      const basketSigNow = basketFiles.map((b) => `${b.id || b.name}:${b.enabled ? 1 : 0}`).join(',');
      const personaEnabledNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isEnabled === 'function' ? MKW_Personas.isEnabled() : false;
      const activePersonaIdNow = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
        ? (MKW_Personas.getActivePersona('preset', '')?.id || 'tool')
        : 'tool';
      const envSigNow = `1:${isPresetProfileModeNow() ? 1 : 0}:${getPresetToolsCfg()?.enabled ? 1 : 0}`;
      const sharedCtxNow = { draftRev: draftRevNow, basketSig: basketSigNow, envSig: envSigNow };
      const activeImgWinNow = computeActiveImageWindowKeys();
      const psVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
        ? MKW_Personas.computeVisibleMessageFlags(history, 'preset', '')
        : history.map(() => true);
      const runningHtml = isRunning
        ? `<div id="mkw_ps_running_status" class="tr-muted" style="font-size:12px;padding:6px 2px;font-weight:600;">${esc(liveToolStatusText || getPresetWaitingHint())}</div>`
        : '';
      const hasVis = history.length > 0 && psVisFlags.some(Boolean);
      if (!hasVis) {
        const wg = typeof MKW_Personas !== 'undefined'
          ? MKW_Personas.getWelcomeGreeting('preset', '')
          : { title: '总编室·统筹', body: '已载入当前预设，直接输入修改想法或上传文件篮附件即可。' };
        return `
                  <div class="ws-welcome"><span class="ws-emblem"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 21 6-6m-4 4 1-8 9-8a4 4 0 0 1 6 6l-8 9-8 1Zm8-14 6 6M6 18l6-6"/></svg></span>
                    <div style="font-weight:700;font-size:12.5px;color:var(--tr-accent,#285446);margin-bottom:4px;">${esc(wg.title)}</div>
                    <div>${esc(wg.body)}</div>
                    <div class="tr-muted" style="font-size:11px;margin-top:5px;">当前已载入目标预设《<strong>${esc(curNameNow)}</strong>》（系统核心锚点自动保护，改动先暂存草稿，确认后一键写入）。</div>
                  </div>
                  ${runningHtml}`;
      }
      const psVisIdx = [];
      for (let k = 0; k < history.length; k++) { if (psVisFlags[k]) psVisIdx.push(k); }
      const psLim = Number(container._psVisLimit) || 30;
      const psHidden = psVisIdx.length > 40 ? Math.max(0, psVisIdx.length - psLim) : 0;
      const psMinIdx = psHidden > 0 ? psVisIdx[psHidden] : 0;
      const psMoreBtn = psHidden > 0
        ? `<div style="text-align:center;padding:4px 0;"><button type="button" id="mkw_ps_load_more_btn" class="tr-btn xs sec" style="font-size:11px;">⬆️ 加载更早消息（还有 ${psHidden} 条）</button></div>`
        : '';
      return psMoreBtn + history.map((m, i) => (psVisFlags[i] && i >= psMinIdx ? renderMessageHtml(m, i, curByIdNow, activeImgWinNow, sharedCtxNow) : '')).join('') + runningHtml;
    }

    function buildPsTokenBarText(budgetArg) {
      const rb = budgetArg || computeGlobalTokenBudget();
      const curTok = rb.curTok;
      const extTok = rb.extTok;
      const wbTok = rb.wbTok;
      const hostTok = rb.hostTok;
      const attTok = rb.attTok;
      const chatTok = (rb.chatFloorInfo && rb.chatFloorInfo.tokens) || 0;
      const pt = getPresetToolsCfg();
      const activeP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
        ? MKW_Personas.getActivePersona('preset', '')
        : null;
      const psCfgNow = typeof loadConfig === 'function' ? loadConfig() : {};
      const psModRt = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(psCfgNow, 'preset') : { memMode: 'disabled', keepRounds: 25 };
      const psWorkMsgs = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function'
        ? MKW_Personas.extractWorkMessagesForCompression(history)
        : [];
      const psPmCycle = Number(psCfgNow?.personaMemory?.cycleRounds) || 50;
      const psDualStat = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatDualMemCounter === 'function'
        ? MKW_Personas.formatDualMemCounter({
            workRounds: Math.floor(psWorkMsgs.length / 2),
            workCycle: Math.max(1, Number(psModRt.keepRounds) || 25),
            workDisabled: psModRt.memMode === 'disabled',
            personaId: activeP?.id || '',
            personaName: activeP?.nickname || activeP?.name || '',
            personaCycle: psPmCycle,
          })
        : '';
      const psMemWarnTxt = rb.memoryOver ? ` · ⚠️ 跨卡记忆 ` + fmtTok(rb.memoryTokens) + `（超过10万，仍可发送）` : '';
      return `📊 预设 ${fmtTok(curTok + extTok)}（目 ${fmtTok(curTok)}${extTok > 0 ? ` + 参 ${fmtTok(extTok)}` : ''}）· 世界书 ${fmtTok(wbTok)}${hostTok > 0 ? ` · 正则脚本 ${fmtTok(hostTok)}` : ''}${attTok > 0 ? ` · 文件篮 ${fmtTok(attTok)}` : ''}${chatTok > 0 ? ` · 正文 ${fmtTok(chatTok)}` : ''}${psDualStat ? ` ｜ ${psDualStat}` : ''}${psMemWarnTxt}`;
    }

    function refreshPresetChatFast(opts = {}) {
      try {
        if (topPanelOpen || drawerMode || viewerState || pendingGuardSend) return false;
        if (pendingImages.length > 0) return false;
        const chatEl = container.querySelector('#mkw_ps_chat');
        if (!chatEl) return false;
        chatEl.innerHTML = buildPsChatContentHtml();
        bindPresetChatHandlers(chatEl);
        syncPsChatRunningDisabled(chatEl);
        syncPsRunningStatusDom(chatEl);
        const loadBtn = chatEl.querySelector('#mkw_ps_load_more_btn');
        if (loadBtn) loadBtn.addEventListener('click', handlePsLoadMoreIncremental);
        const tokEl = container.querySelector('#mkw_ps_tok_bar');
        if (tokEl) tokEl.textContent = buildPsTokenBarText(computeGlobalTokenBudget());
        for (const sp of container.querySelectorAll('span.tr-muted')) {
          const t = String(sp.textContent || '');
          if (/^💬\s*\d+条$/.test(t)) {
            sp.textContent = `💬 ${history.filter((m) => !m.isMemNotice).length}条`;
            break;
          }
        }
        const sendBtn = container.querySelector('#mkw_ps_send');
        if (sendBtn) {
          sendBtn.textContent = isRunning ? '停止' : '发送';
          sendBtn.classList.toggle('warn', Boolean(isRunning));
        }
        const imgBar = container.querySelector('#mkw_ps_img_bar');
        if (imgBar) imgBar.remove();
        if (opts.scrollBottom) {
          try { chatEl.scrollTop = chatEl.scrollHeight; } catch {}
        }
        return true;
      } catch {
        return false;
      }
    }

    function render(renderOpts = {}) {
      const previousChat = container.querySelector('#mkw_ps_chat');
      const scrollChatToBottom = Boolean(renderOpts?.scrollChatToBottom) && (renderOpts?.forceBottom || isNearChatBottom(previousChat));
      syncDraftFromHost(false);

      // 渲染前保存所有可滚动容器（含外层 .tr-body）的滚动位置，彻底杜绝勾选后跳回顶部
      const scrollIds = ['mkw_ps_chat', 'mkw_ps_top_drawer', 'mkw_ps_ext_list', 'mkw_ps_wb_list', 'mkw_ps_host_list', 'mkw_ps_tools_drawer', 'mkw_ps_basket_list', 'mkw_ps_v_list', 'mkw_ps_body'];
      const savedScrolls = {};
      scrollIds.forEach((id) => {
        const el = container.querySelector(`#${id}`);
        if (el) savedScrolls[id] = el.scrollTop || 0;
      });
      const outerBody = container.closest?.('.tr-body');
      const savedOuterScroll = outerBody ? (outerBody.scrollTop || 0) : 0;

      const hostActiveName = getHostActivePresetName();
      const curName = getCurPresetName();
      const isTargetNonActive = Boolean(curName && hostActiveName && curName !== hostActiveName);
      const rawInstalled = typeof MKW_PresetManager?.listPresets === 'function'
        ? MKW_PresetManager.listPresets()
        : [];
      const installedNames = (Array.isArray(rawInstalled) ? rawInstalled : [])
        .map((it) => (typeof it === 'string' ? it : String(it?.name || '')))
        .map((s) => s.trim())
        .filter(Boolean);
      const allTargetOptions = Array.from(new Set([hostActiveName, curName, ...installedNames].filter(Boolean)));
      const curTotal = curDraftEntries.length;
      const curById = new Map(curDraftEntries.map((e) => [String(e.id), e]));
      const extSelCnt = getCheckedExtCount();
      const wbSelCnt = wbSelectedMap.size;
      const hostSelCnt = hostSelectedIds.size;
      const basketActiveCnt = basketFiles.filter((f) => f.enabled).length;
      const savedDraft = typeof MKW_DraftStore !== 'undefined' ? MKW_DraftStore.get('preset_ai_chat') : '';

      // 分开实时估算 Token：目标预设 / 参考预设 / 世界书 / 文件篮已启用附件
      // 性能修复：整页渲染只调用一次 computeGlobalTokenBudget()，复用其已算好的各部分 Token 与聊天楼层信息
      const renderBudget = computeGlobalTokenBudget();
      const curTok = renderBudget.curTok;
      const extTok = renderBudget.extTok;
      const wbTok = renderBudget.wbTok;
      const hostTok = renderBudget.hostTok;
      const attTok = renderBudget.attTok;
      const chatFloorInfo = renderBudget.chatFloorInfo;
      const chatTok = chatFloorInfo.tokens || 0;

      const _psDraftRevNow = _getPsDraftEntriesRev(curDraftEntries);
      const _psBasketSigNow = basketFiles.map((b) => `${b.id || b.name}:${b.enabled ? 1 : 0}`).join(',');
      const _psPersonaEnabled = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.isEnabled === 'function' ? MKW_Personas.isEnabled() : false;
      const _psActivePersonaId = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
        ? (MKW_Personas.getActivePersona('preset', '')?.id || 'tool')
        : 'tool';
      const _psActiveImgWinNow = computeActiveImageWindowKeys();
      const _psEnvBaseSig = `1:${isPresetProfileModeNow() ? 1 : 0}:${getPresetToolsCfg()?.enabled ? 1 : 0}`;
      const _psSharedMsgCtx = { draftRev: _psDraftRevNow, basketSig: _psBasketSigNow, envSig: _psEnvBaseSig };
      const _psLimNow = Number(container._psVisLimit) || 30;
      let _psHistFullSig = `${curName}|${_psPersonaEnabled ? 1 : 0}|${_psActivePersonaId}|${_psLimNow}|${isRunning ? 1 : 0}|${liveToolStatusText || ''}|${editingUserMsgIdx}|${history.length}`;
      for (let _hi = 0; _hi < history.length; _hi++) {
        const _hm = history[_hi];
        if (!_hm) continue;
        if (_hm.isMemNotice) {
          _psHistFullSig += `|M:${_hi}:${_mkwFastStrHash(_hm.content)}:${_hm.targetPersonaId || ''}`;
        } else {
          _psHistFullSig += `|${_computePsSingleMsgSig(_hm, _hi, _psActiveImgWinNow, _psDraftRevNow, _psBasketSigNow, _psEnvBaseSig)}`;
        }
      }
      const _prevPsChatEl = container.querySelector('#mkw_ps_chat');
      const _canReusePsChatDom = Boolean(_prevPsChatEl && container._lastPsChatDomSig === _psHistFullSig);
      let _reusedPsChatScrollTop = 0;
      if (_canReusePsChatDom) {
        _reusedPsChatScrollTop = _prevPsChatEl.scrollTop || 0;
        _prevPsChatEl.remove();
      }

      container.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:6px;flex:1 1 0%;min-height:0;height:100%;position:relative;overflow:hidden;">
          <div id="mkw_ps_body" style="display:flex;flex-direction:column;gap:6px;flex:1 1 0%;min-height:0;height:100%;overflow:hidden;">
            ${(() => {
              const pt = getPresetToolsCfg();
              const isTopOpen = Boolean(topPanelOpen || drawerMode);
              const activeP = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.getActivePersona === 'function'
                ? MKW_Personas.getActivePersona('preset', '')
                : null;
              const personaShort = activeP ? (activeP.nickname || activeP.name || '统筹') : '工具人';
              const ptOn = Boolean(pt?.enabled);
              const ptSelectedCount = Array.isArray(pt?.selected) ? pt.selected.length : 0;
              const ptActive = ptOn && ptSelectedCount > 0;
              const unseenHtml = buildUnseenTipHtml();
              const psCfgNow = typeof loadConfig === 'function' ? loadConfig() : {};
              const psModRt = typeof resolveModuleRoute === 'function' ? resolveModuleRoute(psCfgNow, 'preset') : { memMode: 'disabled', keepRounds: 25 };
              const psWorkMsgs = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.extractWorkMessagesForCompression === 'function'
                ? MKW_Personas.extractWorkMessagesForCompression(history)
                : [];
              const psPmCycle = Number(psCfgNow?.personaMemory?.cycleRounds) || 50;
              const psDualStat = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.formatDualMemCounter === 'function'
                ? MKW_Personas.formatDualMemCounter({
                    workRounds: Math.floor(psWorkMsgs.length / 2),
                    workCycle: Math.max(1, Number(psModRt.keepRounds) || 25),
                    workDisabled: psModRt.memMode === 'disabled',
                    personaId: activeP?.id || '',
                    personaName: activeP?.nickname || activeP?.name || '',
                    personaCycle: psPmCycle,
                  })
                : '';
              const tokText = `📊 预设 ${fmtTok(curTok + extTok)}（目 ${fmtTok(curTok)}${extTok > 0 ? ` + 参 ${fmtTok(extTok)}` : ''}）· 世界书 ${fmtTok(wbTok)}${hostTok > 0 ? ` · 正则脚本 ${fmtTok(hostTok)}` : ''}${attTok > 0 ? ` · 文件篮 ${fmtTok(attTok)}` : ''}${chatTok > 0 ? ` · 正文 ${fmtTok(chatTok)}` : ''}${psDualStat ? ` ｜ ${psDualStat}` : ''}`;
              return `
                <!-- 常驻精简顶栏：仅保留 Token 统计 + 面板展开/收起按钮 -->
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 2px;flex-shrink:0;">
                  <span id="mkw_ps_tok_bar" class="tr-muted" style="font-size:10.5px;line-height:1.35;min-width:0;flex:1;">${tokText}</span>
                  <div style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                    <button type="button" id="mkw_ps_top_expand" class="tr-btn xs sec" title="一键放大或还原统筹面板高度" style="height:22px;min-height:22px;line-height:20px;padding:0 7px;font-size:10.5px;border-radius:999px;display:${isTopOpen ? 'inline-flex' : 'none'};align-items:center;gap:2px;white-space:nowrap;flex-shrink:0;">⤢ 放大</button>
                    <button type="button" id="mkw_ps_top_toggle" class="tr-btn xs ${isTopOpen ? '' : 'sec'}" title="展开或收起顶部预设/参考/世界书/工具与人设切换面板" style="height:22px;min-height:22px;line-height:20px;padding:0 8px;font-size:10.5px;border-radius:999px;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;flex-shrink:0;">
                      ${ptActive ? '<span style="width:6px;height:6px;border-radius:50%;background:#10b981;display:inline-block;flex-shrink:0;"></span>' : (ptOn ? '<span style="width:6px;height:6px;border-radius:50%;background:#f59e0b;display:inline-block;flex-shrink:0;" title="已开启但未勾选任何工具"></span>' : '')}
                      <span>${isTopOpen ? '▴ 收起' : '▾ 面板'} · ${esc(personaShort)}</span>
                    </button>
                  </div>
                </div>

                ${typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.renderRouteNoticeBannerHtml === 'function' ? MKW_Personas.renderRouteNoticeBannerHtml(psCfgNow, 'preset') : ''}
                <!-- 可折叠顶部控制抽屉（默认收起，保持 DOM 挂载；独立滚动并记忆滚动位置防勾选跳顶） -->
                <div id="mkw_ps_top_drawer" style="display:${isTopOpen ? 'flex' : 'none'};flex-direction:column;gap:6px;padding:7px 8px;border-radius:10px;background:var(--tr-bg);border:1px solid var(--tr-bd);max-height:62%;overflow:hidden;flex-shrink:0;">
                  <!-- 行1：目标预设下拉（可静默切任意预设，酒馆不切） + 等高勾选条目 + 等高导出按钮 -->
                  <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                    <select id="mkw_ps_target_sel" class="tr-select" title="选择要编辑的目标预设（切换和保存均不改变酒馆当前预设）" style="flex:1;min-width:0;height:30px;min-height:0;padding:0 8px;font-size:12px;font-weight:700;border-radius:9px;">
                      ${allTargetOptions.map((n) => `<option value="${esc(n)}" ${n === curName ? 'selected' : ''}>${n === hostActiveName ? '★ ' : ''}${esc(n)}</option>`).join('')}
                    </select>
                    ${isTargetNonActive ? '<span title="当前编辑的不是酒馆正在使用的预设，应用修改后不会切换酒馆主预设" style="font-size:10px;padding:2px 5px;border-radius:6px;background:rgba(245,158,11,0.16);color:#b45309;font-weight:700;flex-shrink:0;">非当前</span>' : ''}
                    <button type="button" id="mkw_ps_cur_peek" class="tr-btn xs sec" title="点击勾选发送条目或编辑暂存草稿" style="height:30px;min-height:0;padding:0 8px;font-size:11.5px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;gap:4px;font-variant-numeric:tabular-nums;flex-shrink:0;white-space:nowrap;"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/><path d="M5.2 8.2l2 2 3.8-4.2"/></svg><span>${curSelectedIds.size}/${curTotal}</span></button>
                    <button type="button" class="tr-btn xs sec" id="mkw_ps_export_btn" title="导出当前目标预设完整备份（含预设正则与脚本）" style="height:30px;min-height:0;padding:0 8px;font-size:11.5px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex-shrink:0;white-space:nowrap;"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M8 10.5V3M5.2 5.8L8 3l2.8 2.8"/><path d="M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2"/></svg><span>导出</span></button>
                  </div>

                  <!-- 行2：参考预设 / 世界书 / 🧩 正则脚本 / 📎 文件篮（四列等宽防溢边抽屉） -->
                  <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;flex-shrink:0;">
                    <button type="button" class="tr-btn xs ${drawerMode === 'ext' || extSelCnt > 0 ? '' : 'sec'}" id="mkw_ps_btn_ext" style="width:100%;min-width:0;height:28px;min-height:28px;justify-content:center;padding:0 3px;font-size:10.5px;gap:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                      📥 参考${extSelCnt > 0 ? `(${extSelCnt})` : ''}
                    </button>
                    <button type="button" class="tr-btn xs ${drawerMode === 'wb' || wbSelCnt > 0 ? '' : 'sec'}" id="mkw_ps_btn_wb" style="width:100%;min-width:0;height:28px;min-height:28px;justify-content:center;padding:0 3px;font-size:10.5px;gap:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                      📚 世界书${wbSelCnt > 0 ? `(${wbSelCnt})` : ''}
                    </button>
                    <button type="button" class="tr-btn xs ${drawerMode === 'host' || hostSelCnt > 0 ? '' : 'sec'}" id="mkw_ps_btn_host" style="width:100%;min-width:0;height:28px;min-height:28px;justify-content:center;padding:0 3px;font-size:10.5px;gap:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                      🧩 正则${hostSelCnt > 0 ? `(${hostSelCnt})` : '脚本'}
                    </button>
                    <button type="button" class="tr-btn xs ${drawerMode === 'basket' || basketActiveCnt > 0 ? '' : 'sec'}" id="mkw_ps_btn_basket" style="width:100%;min-width:0;height:28px;min-height:28px;justify-content:center;padding:0 3px;font-size:10.5px;gap:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                      📎 文件篮${basketFiles.length > 0 ? `(${basketActiveCnt}/${basketFiles.length})` : ''}
                    </button>
                  </div>

                  ${drawerMode ? '<div id="mkw_ps_drawer_scroll_area" style="flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;display:flex;flex-direction:column;gap:6px;">' : ''}
                  ${drawerMode === 'ext' ? renderExtDrawerHtml() : ''}
                  ${drawerMode === 'wb' ? renderWbDrawerHtml() : ''}
                  ${drawerMode === 'host' ? renderHostAssetsDrawerHtml() : ''}
                  ${drawerMode === 'basket' ? renderBasketDrawerHtml() : ''}
                  ${drawerMode === 'tools' ? renderToolsDrawerHtml() : ''}
                  ${drawerMode === 'chatfloors' ? (() => {
                    const totalChatLen = typeof getSTContext === 'function' ? (Array.isArray(getSTContext()?.chat) ? getSTContext().chat.length : 0) : 0;
                    const maxIdxHint = totalChatLen > 0 ? `当前共 ${totalChatLen} 楼（0~${totalChatLen - 1}）` : '当前暂无聊天记录';
                    return `
                      <div style="display:flex;flex-direction:column;gap:6px;padding:7px 8px;border-radius:9px;background:var(--tr-soft);border:1px solid var(--tr-bd);">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                          <span style="font-size:11.5px;font-weight:700;">📖 携带当前酒馆聊天正文（只读对照预设）</span>
                          <div style="display:flex;align-items:center;gap:4px;">
                            <button type="button" id="mkw_ps_cf_toggle" class="tr-btn xs ${chatFloorCfg.enabled ? '' : 'sec'}" style="padding:2px 8px;font-size:11px;">${chatFloorCfg.enabled ? '✓ 已开启' : '未开启'}</button>
                            <button type="button" id="mkw_ps_cf_close" class="tr-btn xs sec" style="padding:2px 7px;font-size:11px;">收起</button>
                          </div>
                        </div>
                        <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                          ${[1, 3, 5].map((n) => `<button type="button" class="tr-btn xs ${chatFloorCfg.enabled && chatFloorCfg.mode === 'recent' && Number(chatFloorCfg.recentCount) === n ? '' : 'sec'} mkw-ps-cf-recent" data-n="${n}" style="padding:2px 8px;font-size:11px;">最近 ${n} 轮（${n * 2}楼）</button>`).join('')}
                          <button type="button" id="mkw_ps_cf_mode_custom" class="tr-btn xs ${chatFloorCfg.enabled && chatFloorCfg.mode === 'custom' ? '' : 'sec'}" style="padding:2px 8px;font-size:11px;">自定义楼层</button>
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;">
                          <input type="text" id="mkw_ps_cf_custom_inp" class="tr-input" placeholder="如 935 或 931-935 或 930,933,935" value="${esc(chatFloorCfg.customSpec || '')}" style="flex:1;min-width:0;padding:4px 7px;font-size:11.5px;" />
                          <span class="tr-muted" style="font-size:10.5px;white-space:nowrap;flex-shrink:0;">${chatFloorCfg.enabled ? `${chatFloorInfo.floors.length}楼 · ${fmtTok(chatTok)}` : maxIdxHint}</span>
                        </div>
                        <div class="tr-muted" style="font-size:10.5px;line-height:1.35;">${maxIdxHint}；开启后将完整发送所选楼层正文给统筹，方便核对正文是否遵守主预设/文风/格式。</div>
                      </div>
                    `;
                  })() : ''}
                  ${drawerMode ? '</div>' : ''}

                  ${unseenHtml}

                  <!-- 行3：只读工具 / 携带正文 / 人设切换 / 聊天条数 / 清空（单排紧凑对齐，窄屏可横向滑动，优先保人物选择器宽度） -->
                  <div id="mkw_ps_tool_row" style="display:flex;align-items:center;gap:3px;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;font-size:10.5px;flex-shrink:0;padding-top:3px;border-top:1px dashed var(--tr-bd-soft,var(--tr-bd));scrollbar-width:none;-webkit-overflow-scrolling:touch;">
                    <button type="button" class="tr-btn xs ${pt.enabled ? '' : 'sec'}" id="mkw_ps_btn_tools" style="height:22px;min-height:0;line-height:1;padding:0 5px;font-size:10px;border-radius:999px;display:inline-flex;align-items:center;gap:1px;white-space:nowrap;flex-shrink:0;" title="统筹专属只读工具（默认关闭，需二次确认开启）">🔧 工具${pt.enabled ? `(${pt.selected.length})` : ''}</button>
                    <button type="button" class="tr-btn xs sec" id="mkw_ps_btn_chatfloors" style="height:22px;min-height:0;line-height:1;padding:0 5px;font-size:10px;border-radius:999px;display:inline-flex;align-items:center;gap:2px;white-space:nowrap;flex-shrink:0;" title="可选携带当前酒馆聊天正文给统筹，核对正文是否遵守预设（默认关闭）">${chatFloorCfg.enabled ? '<span style="width:5px;height:5px;border-radius:50%;background:#10b981;display:inline-block;flex-shrink:0;"></span>' : ''}📖 正文${chatFloorCfg.enabled ? `(${chatFloorInfo.floors.length})` : ''}</button>
                    ${typeof MKW_Personas !== 'undefined' ? MKW_Personas.renderSwitcherSelectHtml('preset', '', 'mkw_ps_persona_sel', 'min-width:88px;max-width:136px;') : ''}
                    ${(() => {
                      const gb = renderBudget;
                      const bStyle = gb.level === 'high'
                        ? 'color:#dc2626;border:1px solid rgba(220,38,38,0.45);background:rgba(220,38,38,0.08);font-weight:700;'
                        : (gb.level === 'warn'
                          ? 'color:#d97706;border:1px solid rgba(217,119,6,0.45);background:rgba(245,158,11,0.1);font-weight:700;'
                          : 'color:var(--tr-muted);border:1px solid var(--tr-bd);background:var(--tr-soft);');
                      return `<button type="button" id="mkw_ps_budget_badge" title="点击查看当前人设实时 Token 预算明细（绝不硬拦截）" style="height:22px;min-height:0;line-height:1;padding:0 5px;font-size:9.5px;border-radius:999px;display:inline-flex;align-items:center;gap:2px;white-space:nowrap;flex-shrink:0;cursor:pointer;font-variant-numeric:tabular-nums;${bStyle}">📊 ${esc(fmtWanTok(gb.total))}</button>`;
                    })()}
                    <span class="tr-muted mkw-ps-msg-count" style="font-size:9.5px;white-space:nowrap;flex-shrink:0;">💬 ${history.filter((m) => !m.isMemNotice).length}条</span>
                    <button type="button" class="tr-btn xs ${clearChatArmed ? 'danger' : 'sec'}" id="mkw_ps_clear_chat" style="height:22px;min-height:0;line-height:1;padding:0 6px;font-size:10px;white-space:nowrap;flex-shrink:0;margin-left:auto;">${clearChatArmed ? '确认清空?' : '清空'}</button>
                  </div>
                  <div id="mkw_ps_top_resizer" class="mkw-panel-resizer" title="上下拖动调节统筹面板高度" aria-label="上下拖动调节统筹面板高度"><span></span></div>
                </div>
              `;
            })()}

            <!-- 统一草稿暂存 / 已应用提示条（始终置于抽屉外，一眼可见，支持一键关闭已应用提示） -->
            ${stagedOps.length > 0 || lastAppliedCanUndo ? `
              <div id="mkw_ps_draft_bar" style="display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:9px;background:${stagedOps.length > 0 ? 'var(--tr-accent-soft)' : 'rgba(16,185,129,0.08)'};border:1px solid ${stagedOps.length > 0 ? 'var(--tr-accent)' : 'rgba(16,185,129,0.32)'};flex-shrink:0;">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;">
                  <span style="font-size:11.5px;font-weight:700;line-height:1.4;color:${stagedOps.length > 0 ? 'var(--tr-accent,#285446)' : '#047857'};">
                    ${stagedOps.length > 0 ? (lastUndoRestored ? `↩️ 已撤回并退回草稿箱（${stagedOps.length} 处改动，可再次应用）` : `📝 草稿已暂存 ${stagedOps.length} 处改动（未写入酒馆）`) : '✅ 已应用到酒馆（建议确认无误后去酒馆预设栏点一下保存）'}
                  </span>
                  ${stagedOps.length === 0 && lastAppliedCanUndo ? '<button type="button" id="mkw_ps_dismiss_applied_x" title="关闭此提示条（不影响 10 层撤销快照）" style="border:none;background:transparent;color:#047857;font-size:14px;line-height:1;padding:0 2px;cursor:pointer;flex-shrink:0;opacity:0.8;">✕</button>' : ''}
                </div>
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  ${stagedOps.length > 0 ? `
                    <button type="button" class="tr-btn xs" id="mkw_ps_apply_all">🚀 一键应用到酒馆</button>
                    <button type="button" class="tr-btn xs sec" id="mkw_ps_clone_all">📄 另存专版</button>
                    <button type="button" class="tr-btn xs sec" id="mkw_ps_discard_all">放弃</button>
                  ` : ''}
                  ${lastAppliedCanUndo ? '<button type="button" class="tr-btn xs warn" id="mkw_ps_undo_last">↩️ 撤销上次应用</button>' : ''}
                  ${stagedOps.length === 0 && lastAppliedCanUndo ? '<button type="button" class="tr-btn xs sec" id="mkw_ps_dismiss_applied">✓ 已保存，关闭提示</button>' : ''}
                </div>
              </div>
            ` : ''}

            <!-- 对话记录区 -->
            ${_canReusePsChatDom ? '<div id="mkw_ps_chat_reuse_slot"></div>' : `<div id="mkw_ps_chat" class="tr-chat-box" style="flex:1 1 0%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;">
              ${(() => {
                const psVisFlags = typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.computeVisibleMessageFlags === 'function'
                  ? MKW_Personas.computeVisibleMessageFlags(history, 'preset', '')
                  : history.map(() => true);
                const hasVis = history.length > 0 && psVisFlags.some(Boolean);
                if (!hasVis) {
                  const wg = typeof MKW_Personas !== 'undefined'
                    ? MKW_Personas.getWelcomeGreeting('preset', '')
                    : { title: '总编室·统筹', body: '已载入当前预设，直接输入修改想法或上传文件篮附件即可。' };
                  return `
                  <div class="ws-welcome"><span class="ws-emblem"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 21 6-6m-4 4 1-8 9-8a4 4 0 0 1 6 6l-8 9-8 1Zm8-14 6 6M6 18l6-6"/></svg></span>
                    <div style="font-weight:700;font-size:12.5px;color:var(--tr-accent,#285446);margin-bottom:4px;">${esc(wg.title)}</div>
                    <div>${esc(wg.body)}</div>
                    <div class="tr-muted" style="font-size:11px;margin-top:5px;">当前已载入目标预设《<strong>${esc(curName)}</strong>》（系统核心锚点自动保护，改动先暂存草稿，确认后一键写入）。</div>
                  </div>
                  `;
                }
                const psVisIdx = [];
                for (let k = 0; k < history.length; k++) { if (psVisFlags[k]) psVisIdx.push(k); }
                const psLim = _psLimNow;
                const psHidden = psVisIdx.length > 40 ? Math.max(0, psVisIdx.length - psLim) : 0;
                const psMinIdx = psHidden > 0 ? psVisIdx[psHidden] : 0;
                const psMoreBtn = psHidden > 0
                  ? `<div style="text-align:center;padding:4px 0;"><button type="button" id="mkw_ps_load_more_btn" class="tr-btn xs sec" style="font-size:11px;">⬆️ 加载更早消息（还有 ${psHidden} 条）</button></div>`
                  : '';
                return psMoreBtn + history.map((m, i) => (psVisFlags[i] && i >= psMinIdx ? renderMessageHtml(m, i, curById, _psActiveImgWinNow, _psSharedMsgCtx) : '')).join('');
              })()}
              ${isRunning ? `<div id="mkw_ps_running_status" class="tr-muted" style="font-size:12px;padding:6px 2px;font-weight:600;">${esc(liveToolStatusText || getPresetWaitingHint())}</div>` : ''}
            </div>`}

            <!-- 附件统一由顶部「📎 文件篮」管理 -->

            ${pendingImages.length > 0 ? `
            <div id="mkw_ps_img_bar" style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;flex-shrink:0;padding:2px 0;">
              ${pendingImages.map((im, idx) => `
                <span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:8px;font-size:11px;background:var(--tr-bg);border:1px solid var(--tr-bd);max-width:170px;">
                  <img src="${esc(im.dataUrl)}" alt="" style="width:18px;height:18px;object-fit:cover;border-radius:4px;flex-shrink:0;" />
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(im.name)}</span>
                  <span class="tr-muted" style="font-size:10px;flex-shrink:0;">${esc(im.kbStr)}</span>
                  <button type="button" class="mkw-ps-img-del" data-iidx="${idx}" style="border:none;background:transparent;color:var(--tr-muted);cursor:pointer;font-size:12px;padding:0 2px;line-height:1;">×</button>
                </span>
              `).join('')}
            </div>` : ''}

            <!-- 底部输入区（含跨部门交接单草稿横幅 + 紧凑版 🖼️ 相册图片 + 📎 文件上传双按钮） -->
            <div id="mkw_ps_composer_wrap" style="display:flex;flex-direction:column;gap:5px;flex-shrink:0;">
              ${buildHandoffBannerHtml()}
              <div style="display:flex;gap:5px;align-items:flex-end;flex-shrink:0;">
              <div class="ws-attach-col">
                <label class="tr-btn sec ws-attach" title="从相册选择图片发给统筹看图" aria-label="添加参考图片"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9" r="1.5"/><path d="m4 17 5-4 3.5 3 4.5-5 4 4"/></svg><input type="file" id="mkw_ps_img_file" multiple accept="image/*" style="display:none;" />
                </label>
                <label class="tr-btn sec ws-attach" title="上传插件预设 JSON 或配置文件到文件篮" aria-label="添加文件"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 10-9 9a5.6 5.6 0 0 1-8-8l9-9a4 4 0 0 1 5.7 5.7L9 16.4a2 2 0 0 1-2.8-2.8l8-8"/></svg><input type="file" id="mkw_ps_att_file" multiple accept=".json,.txt,.md,.yaml,.yml,.js,.ts,.css,.html,.htm,.xml,.csv,.py,.jsonl,text/*,application/json" style="display:none;" />
                </label>
              </div>
              <textarea id="mkw_ps_input" class="tr-textarea" rows="2" placeholder="${esc((typeof MKW_Personas !== 'undefined' ? MKW_Personas.getWelcomeGreeting('preset', '').placeholder : '') || '输入预设修改想法，或点左侧传图 / 传文件…')}" style="flex:1;min-height:46px;max-height:110px;resize:none;font-size:12.5px;padding:8px 10px;">${esc(savedDraft)}</textarea>
              <button type="button" class="tr-btn ${isRunning ? 'warn' : ''}" id="mkw_ps_send" style="height:46px;padding:0 14px;flex-shrink:0;">${isRunning ? '停止' : '发送'}</button>
              </div>
            </div>
          </div>

          ${renderViewerModalHtml()}
        </div>
      `;

      if (_canReusePsChatDom && _prevPsChatEl) {
        const _reuseSlot = container.querySelector('#mkw_ps_chat_reuse_slot');
        if (_reuseSlot) {
          _reuseSlot.replaceWith(_prevPsChatEl);
          _prevPsChatEl.scrollTop = _reusedPsChatScrollTop;
        }
      }
      container._lastPsChatDomSig = _psHistFullSig;

      // 同步 + 下一帧双重还原滚动位置（发送/重试时则强制滑到底部，不被 rAF 还原覆盖）
      const renderedChat = container.querySelector('#mkw_ps_chat');
      if (renderedChat) {
        syncPsChatRunningDisabled(renderedChat);
        syncPsRunningStatusDom(renderedChat);
      }
      let initialRestore = true;
      const restoreScrolls = () => {
        if (renderedChat && !renderedChat.isConnected) return;
        scrollIds.forEach((id) => {
          if (scrollChatToBottom && id === 'mkw_ps_chat') {
            const chatEl = container.querySelector('#mkw_ps_chat');
            if (chatEl && (initialRestore || isNearChatBottom(chatEl))) chatEl.scrollTop = chatEl.scrollHeight;
            return;
          }
          if (savedScrolls[id] > 0 && (id !== 'mkw_ps_chat' || initialRestore)) {
            const el = container.querySelector(`#${id}`);
            if (el) el.scrollTop = savedScrolls[id];
          }
        });
        if (outerBody && savedOuterScroll > 0) outerBody.scrollTop = savedOuterScroll;
      };
      restoreScrolls();
      initialRestore = false;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          restoreScrolls();
          requestAnimationFrame(restoreScrolls);
        });
      }
      if (!scrollChatToBottom) setTimeout(restoreScrolls, 40);
      if (scrollChatToBottom) {
        const snapPsChat = () => {
          const chatEl = container.querySelector('#mkw_ps_chat');
          if (chatEl === renderedChat && chatEl && isNearChatBottom(chatEl)) chatEl.scrollTop = chatEl.scrollHeight;
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => requestAnimationFrame(snapPsChat));
        }
        setTimeout(snapPsChat, 60);
        setTimeout(snapPsChat, 160);
      }

      container.querySelectorAll('.mkw-route-banner-close').forEach((b) => {
        b.addEventListener('click', () => {
          if (typeof MKW_Personas !== 'undefined' && typeof MKW_Personas.dismissRouteBanner === 'function') {
            MKW_Personas.dismissRouteBanner();
          }
          render();
        });
      });
      // 绑定顶部折叠面板切换与已应用提示条关闭（原地显隐，零重绘聊天流消除卡顿）
      container.querySelector('#mkw_ps_top_toggle')?.addEventListener('click', () => {
        const wasDrawerActive = Boolean(drawerMode);
        const nextOpen = !(topPanelOpen || wasDrawerActive);
        topPanelOpen = nextOpen;
        if (!nextOpen) {
          drawerMode = '';
          toolConfirmStep = 0;
        }
        const drawerEl = container.querySelector('#mkw_ps_top_drawer');
        const toggleBtn = container.querySelector('#mkw_ps_top_toggle');
        const expandBtn = container.querySelector('#mkw_ps_top_expand');
        if (expandBtn) expandBtn.style.display = nextOpen ? 'inline-flex' : 'none';
        if (drawerEl && toggleBtn && (!wasDrawerActive || !nextOpen)) {
          drawerEl.style.display = nextOpen ? 'flex' : 'none';
          toggleBtn.classList.toggle('sec', !nextOpen);
          const spans = toggleBtn.querySelectorAll('span');
          const lblSpan = spans[spans.length - 1];
          if (lblSpan) {
            const curTxt = String(lblSpan.textContent || '');
            const suffix = curTxt.includes('·') ? curTxt.slice(curTxt.indexOf('·')) : '';
            lblSpan.textContent = `${nextOpen ? '▴ 收起' : '▾ 面板'}${suffix ? ` ${suffix.trim()}` : ''}`;
          }
          if (!nextOpen && wasDrawerActive) {
            // 收起时释放已展开的子抽屉（如工具/世界书/参考预设），避免下次再重绘整页
            render();
          }
          return;
        }
        render();
      });


      // 统筹面板可拖动放大 + 一键「⤢ 放大 / ⤡ 还原」（支持手机触摸与桌面鼠标，记忆高度）
      (() => {
        const PS_H_KEY = 'mkw_ps_drawer_h_v1';
        const PS_EXP_KEY = 'mkw_ps_drawer_exp_v1';
        const drawerEl = container.querySelector('#mkw_ps_top_drawer');
        const expandBtn = container.querySelector('#mkw_ps_top_expand');
        const resizerEl = container.querySelector('#mkw_ps_top_resizer');
        if (!drawerEl) return;

        const applyPsDrawerSize = (pxH, isExp) => {
          const maxPx = Math.max(240, Math.round((window.innerHeight || 800) * 0.78));
          if (isExp) {
            const targetH = Math.min(maxPx, Math.max(280, Math.round((window.innerHeight || 800) * 0.68)));
            drawerEl.style.height = `${targetH}px`;
            drawerEl.style.maxHeight = '82%';
            if (expandBtn) expandBtn.textContent = '⤡ 还原';
          } else if (Number.isFinite(pxH) && pxH >= 150) {
            const clamped = Math.min(maxPx, Math.max(150, Math.round(pxH)));
            drawerEl.style.height = `${clamped}px`;
            drawerEl.style.maxHeight = '82%';
            if (expandBtn) expandBtn.textContent = '⤢ 放大';
          } else {
            drawerEl.style.height = '';
            drawerEl.style.maxHeight = '62%';
            if (expandBtn) expandBtn.textContent = '⤢ 放大';
          }
        };

        try {
          const savedExp = localStorage.getItem(PS_EXP_KEY) === '1';
          const savedH = Number(localStorage.getItem(PS_H_KEY));
          if (savedExp) applyPsDrawerSize(null, true);
          else if (Number.isFinite(savedH) && savedH >= 150) applyPsDrawerSize(savedH, false);
        } catch {}

        expandBtn?.addEventListener('click', () => {
          let curExp = false;
          try { curExp = localStorage.getItem(PS_EXP_KEY) === '1'; } catch {}
          const nextExp = !curExp;
          try {
            if (nextExp) localStorage.setItem(PS_EXP_KEY, '1');
            else { localStorage.removeItem(PS_EXP_KEY); localStorage.removeItem(PS_H_KEY); }
          } catch {}
          applyPsDrawerSize(null, nextExp);
        });

        if (resizerEl) {
          const topWin = (typeof getTopWin === 'function' ? getTopWin() : null) || window;
          const getY = (ev) => (ev.touches && ev.touches[0] ? ev.touches[0].clientY : ev.clientY);
          let dragging = false;
          let startY = 0;
          let startH = 0;
          const onStart = (ev) => {
            ev.stopPropagation();
            if (ev.cancelable) ev.preventDefault();
            dragging = true;
            startY = getY(ev);
            startH = drawerEl.getBoundingClientRect().height || 220;
            resizerEl.classList.add('dragging');
            try { localStorage.removeItem(PS_EXP_KEY); } catch {}
            if (ev.pointerId !== undefined && resizerEl.setPointerCapture) {
              try { resizerEl.setPointerCapture(ev.pointerId); } catch {}
            }
          };
          const onMove = (ev) => {
            if (!dragging) return;
            ev.stopPropagation();
            if (ev.cancelable) ev.preventDefault();
            const maxH = Math.max(240, Math.round((window.innerHeight || 800) * 0.78));
            const nextH = Math.min(maxH, Math.max(150, Math.round(startH + (getY(ev) - startY))));
            applyPsDrawerSize(nextH, false);
          };
          const onEnd = () => {
            if (!dragging) return;
            dragging = false;
            resizerEl.classList.remove('dragging');
            const finalH = Math.round(drawerEl.getBoundingClientRect().height || 0);
            if (finalH >= 150) {
              try { localStorage.setItem(PS_H_KEY, String(finalH)); } catch {}
            }
          };
          if (typeof topWin.PointerEvent !== 'undefined') {
            resizerEl.addEventListener('pointerdown', onStart);
            resizerEl.addEventListener('pointermove', onMove);
            resizerEl.addEventListener('pointerup', onEnd);
            resizerEl.addEventListener('pointercancel', onEnd);
          } else {
            resizerEl.addEventListener('touchstart', onStart, { passive: false });
            resizerEl.addEventListener('touchmove', onMove, { passive: false });
            resizerEl.addEventListener('touchend', onEnd);
            resizerEl.addEventListener('mousedown', (ev) => {
              onStart(ev);
              const mm = (e) => onMove(e);
              const mu = () => { onEnd(); topWin.removeEventListener('mousemove', mm); topWin.removeEventListener('mouseup', mu); };
              topWin.addEventListener('mousemove', mm);
              topWin.addEventListener('mouseup', mu);
            });
          }
        }
      })();

      const dismissAppliedBanner = () => {
        lastAppliedCanUndo = false;
        lastAppliedOps = [];
        lastUndoRestored = false;
        render();
      };
      container.querySelector('#mkw_ps_dismiss_applied_x')?.addEventListener('click', dismissAppliedBanner);
      container.querySelector('#mkw_ps_dismiss_applied')?.addEventListener('click', dismissAppliedBanner);

      // 绑定导出与草稿栏按钮
      container.querySelector('#mkw_ps_export_btn')?.addEventListener('click', handleExportActivePreset);
      container.querySelector('#mkw_ps_apply_all')?.addEventListener('click', () => {
        if (stagedOps.length === 0) return;
        viewerState = { mode: 'confirm_apply' };
        render();
      });
      container.querySelector('#mkw_ps_cfm_export')?.addEventListener('click', () => {
        handleExportActivePreset();
      });
      container.querySelector('#mkw_ps_cfm_apply')?.addEventListener('click', () => {
        viewerState = null;
        handleApplyDraftToTavern('');
      });
      container.querySelector('#mkw_ps_v_close2')?.addEventListener('click', () => {
        viewerState = null;
        render();
      });
      container.querySelector('#mkw_ps_clone_all')?.addEventListener('click', () => {
        const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
        const defName = `${curName}·改写版`;
        const newName = typeof topWin.prompt === 'function' ? topWin.prompt('输入新专版预设名称（不会改动原预设）：', defName) : defName;
        if (newName && newName.trim()) handleApplyDraftToTavern(newName.trim());
      });
      container.querySelector('#mkw_ps_discard_all')?.addEventListener('click', () => {
        stagedOps = [];
        lastAppliedOps = [];
        lastUndoRestored = false;
        syncDraftFromHost(true);
        notify('已放弃全部未应用的草稿改动', 'info');
        render();
      });
      container.querySelector('#mkw_ps_undo_last')?.addEventListener('click', async () => {
        const res = await MKW_PresetManager.rollbackLast();
        if (!res?.ok) {
          notify(res?.reason || '没有可撤销的预设快照', 'warning');
          return;
        }
        lastAppliedCanUndo = false;
        const applied = lastAppliedOps;
        if (res.silentNonActive) await switchTargetPresetSilently(res.presetName, true);
        else syncDraftFromHost(true);
        lastAppliedOps = applied;
        if (Array.isArray(lastAppliedOps) && lastAppliedOps.length > 0) {
          const restored = lastAppliedOps.slice();
          stageOperationsToDraft(restored);
          lastUndoRestored = true;
          notify(`已撤销上次应用，原 ${restored.length} 处改动已退回草稿箱（可再次一键应用或点放弃）`, 'success');
        } else {
          notify('已撤销至上次应用前的预设快照（建议顺手去酒馆预设栏点一下保存）', 'success');
        }
        render();
      });

      // 绑定主预设勾选/编辑弹窗
      container.querySelector('#mkw_ps_cur_peek')?.addEventListener('click', () => {
        viewerState = { mode: 'current_list', search: '' };
        render();
      });

      // 绑定目标预设下拉切换（静默读取，酒馆前台不切；有未应用草稿时先确认）
      container.querySelector('#mkw_ps_target_sel')?.addEventListener('change', async (e) => {
        const nextName = String(e.target.value || '').trim();
        if (!nextName || nextName === targetPresetName) return;
        if (stagedOps.length > 0) {
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const ok = typeof topWin.confirm === 'function'
            ? topWin.confirm(`当前目标预设《${curName}》还有 ${stagedOps.length} 处未应用的暂存草稿，切换目标将放弃这些草稿，确定切换吗？`)
            : true;
          if (!ok) {
            e.target.value = curName;
            return;
          }
        }
        await switchTargetPresetSilently(nextName, false);
      });

      // 绑定抽屉切换（参考预设 / 世界书 / 文件篮）
      container.querySelector('#mkw_ps_btn_ext')?.addEventListener('click', () => {
        drawerMode = drawerMode === 'ext' ? '' : 'ext';
        render();
      });
      container.querySelector('#mkw_ps_btn_basket')?.addEventListener('click', () => {
        drawerMode = drawerMode === 'basket' ? '' : 'basket';
        render();
      });
      container.querySelector('#mkw_ps_btn_tools')?.addEventListener('click', () => {
        drawerMode = drawerMode === 'tools' ? '' : 'tools';
        if (drawerMode !== 'tools') toolConfirmStep = 0;
        render();
      });
      container.querySelector('#mkw_ps_btn_chatfloors')?.addEventListener('click', () => {
        drawerMode = drawerMode === 'chatfloors' ? '' : 'chatfloors';
        render();
      });
      container.querySelector('#mkw_ps_cf_close')?.addEventListener('click', () => {
        drawerMode = '';
        render();
      });
      container.querySelector('#mkw_ps_cf_toggle')?.addEventListener('click', () => {
        chatFloorCfg.enabled = !chatFloorCfg.enabled;
        notify(chatFloorCfg.enabled ? '📖 已开启「携带聊天正文」给统筹对照预设' : '已关闭「携带聊天正文」（0 Token）', 'info');
        render();
      });
      container.querySelectorAll('.mkw-ps-cf-recent').forEach((btn) => {
        btn.addEventListener('click', () => {
          chatFloorCfg.enabled = true;
          chatFloorCfg.mode = 'recent';
          chatFloorCfg.recentCount = Math.max(1, Number(btn.dataset.n) || 1);
          render();
        });
      });
      container.querySelector('#mkw_ps_cf_mode_custom')?.addEventListener('click', () => {
        chatFloorCfg.enabled = true;
        chatFloorCfg.mode = 'custom';
        render();
        const inp = container.querySelector('#mkw_ps_cf_custom_inp');
        if (inp) inp.focus();
      });
      (() => {
        const inp = container.querySelector('#mkw_ps_cf_custom_inp');
        if (!inp) return;
        let t = null;
        inp.addEventListener('input', (e) => {
          const v = String(e.target.value || '');
          chatFloorCfg.customSpec = v;
          if (v.trim()) {
            chatFloorCfg.enabled = true;
            chatFloorCfg.mode = 'custom';
          }
          if (t) clearTimeout(t);
          t = setTimeout(() => {
            render();
            const el = container.querySelector('#mkw_ps_cf_custom_inp');
            if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
          }, 220);
        });
      })();
      bindToolsDrawerEvents();
      container.querySelectorAll('.mkw-ps-v-diff-expand').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (viewerState && viewerState.mode === 'file_diff') {
            viewerState.expandAllDiff = true;
            render();
          }
        });
      });
      container.querySelectorAll('.mkw-ps-fold').forEach((det) => {
        if (det.closest?.('#mkw_ps_tools_drawer')) return;
        det.addEventListener('toggle', () => {
          const fk = String(det.dataset.foldKey || '');
          if (fk) drawerFoldState[fk] = Boolean(det.open);
        });
      });
      const syncMutedBasketToHistory = async (targetNames = null) => {
        let touched = false;
        const nameSet = Array.isArray(targetNames) ? new Set(targetNames.map((n) => String(n || ''))) : null;
        for (const hm of history) {
          if (!hm || hm.role !== 'user' || !Array.isArray(hm.sentAttachments)) continue;
          for (const sa of hm.sentAttachments) {
            if (!sa) continue;
            if (!nameSet || nameSet.has(String(sa.name || ''))) {
              if (!sa.muted || sa.content) {
                sa.muted = true;
                if (sa.content) delete sa.content;
                touched = true;
              }
            }
          }
        }
        if (touched) await persistSession();
      };
      container.querySelector('#mkw_ps_basket_enable_all')?.addEventListener('click', async () => {
        basketFiles.forEach((bf) => { bf.enabled = true; });
        await persistBasket();
        notify('已全选启用统筹文件篮全部文件（不影响策划）', 'info');
        render();
      });
      container.querySelector('#mkw_ps_basket_mute_all')?.addEventListener('click', async () => {
        basketFiles.forEach((bf) => { bf.enabled = false; });
        await persistBasket();
        await syncMutedBasketToHistory(null);
        notify('已将文件篮全部文件设为休眠（历史附件同步休眠）', 'info');
        render();
      });
      container.querySelector('#mkw_ps_basket_clear')?.addEventListener('click', async () => {
        if (basketFiles.length === 0) return;
        const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
        const ok = typeof topWin?.confirm === 'function'
          ? topWin.confirm(`确定取消统筹文件篮里的全部 ${basketFiles.length} 个引用吗？\n共享文件库内容会保留，之后可从共享库重新引用。`)
          : true;
        if (!ok) return;
        basketFiles = [];
        await persistBasket();
        await syncMutedBasketToHistory(null);
        notify('已取消统筹文件篮全部引用（共享文件库保留内容）', 'info');
        render();
      });
      container.querySelectorAll('.mkw-ps-basket-chk').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const bf = basketFiles.find((x) => x.id === chk.dataset.bid);
          if (!bf) return;
          bf.enabled = chk.checked;
          await persistBasket();
          if (!bf.enabled) await syncMutedBasketToHistory([bf.name]);
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-basket-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const target = basketFiles.find((x) => x.id === btn.dataset.bid);
          if (!target) return;
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const ok = typeof topWin?.confirm === 'function'
            ? topWin.confirm(`确定从统筹文件篮取消引用「${target.name}」吗？\n共享文件库会保留该文件，不会删除内容。`)
            : true;
          if (!ok) return;
          basketFiles = basketFiles.filter((x) => x.id !== btn.dataset.bid);
          await persistBasket();
          await syncMutedBasketToHistory([target.name]);
          notify(`已从统筹文件篮取消引用「${target.name}」（共享文件库保留）`, 'info');
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-basket-purge').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const target = basketFiles.find((x) => x.id === btn.dataset.bid);
          const fname = target?.name || btn.dataset.bname || '';
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const ok = typeof topWin?.confirm === 'function'
            ? topWin.confirm(`确定永久删除「${fname}」吗？\n将从共享文件库彻底移除，统筹与策划都会同步移除且无法恢复。`)
            : true;
          if (!ok) return;
          basketFiles = basketFiles.filter((x) => x.id !== btn.dataset.bid && (!fname || x.name !== fname));
          await persistBasket();
          if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.deleteFile === 'function') {
            await MKW_FileLibrary.deleteFile(btn.dataset.bid, fname);
          }
          if (fname) await syncMutedBasketToHistory([fname]);
          notify(`已永久删除「${fname}」`, 'info');
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-shared-purge').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const fid = btn.dataset.fid || '';
          const fname = btn.dataset.fname || '';
          const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
          const ok = typeof topWin?.confirm === 'function'
            ? topWin.confirm(`确定永久删除「${fname}」吗？\n将从共享文件库彻底移除，统筹与策划都会同步移除且无法恢复。`)
            : true;
          if (!ok) return;
          basketFiles = basketFiles.filter((x) => x.id !== fid && (!fname || x.name !== fname));
          await persistBasket();
          if (typeof MKW_FileLibrary !== 'undefined' && typeof MKW_FileLibrary.deleteFile === 'function') {
            await MKW_FileLibrary.deleteFile(fid, fname);
          }
          if (fname) await syncMutedBasketToHistory([fname]);
          notify(`已永久删除「${fname}」`, 'info');
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-shared-add').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const fid = btn.dataset.fid;
          const f = (typeof MKW_FileLibrary !== 'undefined') ? MKW_FileLibrary.getById(fid) : null;
          if (!f) return;
          const exists = basketFiles.find((x) => x.name === f.name || x.id === f.id);
          if (exists) {
            exists.enabled = true;
            await persistBasket();
            notify(`「${f.name}」已在统筹文件篮中并已启用`, 'info');
            render();
            return;
          }
          basketFiles.push({
            id: 'bsk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
            name: f.name, content: f.content, tokens: Number(f.tokens) || estTok(f.content),
            bytes: Number(f.bytes) > 0 ? Number(f.bytes) : estBytes(f.content), enabled: true, addedAt: Date.now(),
          });
          await persistBasket();
          await syncMutedBasketToHistory(null);
          notify(`已从共享文件库引用「${f.name}」到统筹文件篮`, 'success');
          render();
        });
      });
      if (!_canReusePsChatDom) container.querySelectorAll('.mkw-ps-save-basket').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const gf = history[Number(btn.dataset.midx)]?.generatedFiles?.[Number(btn.dataset.fidx)];
          if (!gf) return;
          await ensureGeneratedFilePayload(gf);
          await addFileToBasket({ name: gf.outputName, content: gf.afterContent, enabled: true });
          notify(`已将「${gf.outputName}」收入文件篮并默认启用`, 'success');
          render();
        });
      });
      container.querySelector('#mkw_ps_btn_wb')?.addEventListener('click', async () => {
        if (drawerMode === 'wb') {
          drawerMode = '';
          render();
          return;
        }
        drawerMode = 'wb';
        render();
        const cardKeyNow = getPresetWbCardKey();
        if (wbSelectionCardKey && cardKeyNow && cardKeyNow !== wbSelectionCardKey) {
          persistPresetWbSelectionRefs(wbSelectionCardKey);
          wbSelectedMap.clear();
        }
        wbSelectionCardKey = cardKeyNow || wbSelectionCardKey;
        await loadWbBookList();
        if (wbSelectedMap.size === 0) await restorePresetWbSelectionRefs(wbSelectionCardKey);
        render();
      });
      container.querySelector('#mkw_ps_btn_host')?.addEventListener('click', async () => {
        if (drawerMode === 'host') {
          drawerMode = '';
          render();
          return;
        }
        drawerMode = 'host';
        render();
        if (!hostAssetsScanned) {
          await refreshHostAssets();
          render();
        }
      });
      container.querySelector('#mkw_ps_host_refresh')?.addEventListener('click', async () => {
        await refreshHostAssets();
        notify(`已扫描到 ${hostAssetsList.length} 项酒馆正则与脚本`, 'info');
        render();
      });
      container.querySelector('#mkw_ps_host_clear')?.addEventListener('click', () => {
        hostSelectedIds.clear();
        render();
      });
      (() => {
        const inp = container.querySelector('#mkw_ps_host_search');
        if (!inp) return;
        let t = null;
        let comp = false;
        const apply = (val) => {
          hostAssetsSearch = val;
          render();
          const el = container.querySelector('#mkw_ps_host_search');
          if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
        };
        inp.addEventListener('compositionstart', () => { comp = true; });
        inp.addEventListener('compositionend', (e) => { comp = false; if (t) clearTimeout(t); t = setTimeout(() => apply(e.target.value), 180); });
        inp.addEventListener('input', (e) => { if (comp) return; if (t) clearTimeout(t); const v = e.target.value; t = setTimeout(() => apply(v), 180); });
      })();
      container.querySelectorAll('.mkw-ps-host-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const id = String(chk.dataset.hid || '');
          if (!id) return;
          if (chk.checked) {
            hostSelectedIds.add(id);
            const item = hostAssetsList.find((x) => x.uid === id);
            if (item && item.group === 'git_plugin' && item._gitBaseUrl && !item._gitHydrated) {
              hydrateGitPluginAsset(item).then(() => render());
            }
          } else {
            hostSelectedIds.delete(id);
          }
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-host-view').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = hostAssetsList.find((x) => x.uid === btn.dataset.hid);
          if (!item) return;
          if (item.group === 'git_plugin' && item._gitBaseUrl && !item._gitHydrated) {
            render();
            await hydrateGitPluginAsset(item);
          }
          viewerState = {
            mode: 'entry',
            title: `${item.groupLabel}：${item.name}`,
            meta: `只读查看 · ${item.enabled ? '已启用' : '已关闭'} · ${item.content.length}字（${fmtTok(item.tokens)}）`,
            content: item.content,
            allowCopy: true,
            basketFilename: item.filename,
          };
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-host-copy').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = hostAssetsList.find((x) => x.uid === btn.dataset.hid);
          if (!item) return;
          if (item.group === 'git_plugin' && item._gitBaseUrl && !item._gitHydrated) {
            await hydrateGitPluginAsset(item);
            render();
          }
          copyPlainText(item.content, `已复制「${item.name}」`);
        });
      });
      container.querySelectorAll('.mkw-ps-host-basket').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = hostAssetsList.find((x) => x.uid === btn.dataset.hid);
          if (!item) return;
          if (item.group === 'git_plugin' && item._gitBaseUrl && !item._gitHydrated) {
            await hydrateGitPluginAsset(item);
          }
          await addFileToBasket({ name: item.filename, content: item.content, enabled: true });
          notify(`已将「${item.filename}」送入文件篮并启用`, 'success');
          render();
        });
      });
      container.querySelector('#mkw_ps_v_copy')?.addEventListener('click', () => {
        if (viewerState?.content) copyPlainText(viewerState.content, '已复制全部内容');
      });
      container.querySelector('#mkw_ps_v_to_basket')?.addEventListener('click', async () => {
        if (!viewerState?.basketFilename || !viewerState?.content) return;
        await addFileToBasket({ name: viewerState.basketFilename, content: viewerState.content, enabled: true });
        notify(`已将「${viewerState.basketFilename}」送入文件篮并启用`, 'success');
        viewerState = null;
        render();
      });
      container.querySelector('#mkw_ps_close_drawer')?.addEventListener('click', () => {
        drawerMode = '';
        render();
      });

      // 绑定参考预设抽屉事件（使用纯静默读取，绝不触发酒馆加载预设弹窗）
      container.querySelector('#mkw_ps_ext_file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = MKW_PresetAi.parseExternalPresetJson(text, file.name);
          if (!parsed.ok) {
            notify(parsed.reason || '预设 JSON 解析失败', 'error');
            return;
          }
          const newId = `ext_${Date.now()}`;
          const defSel = new Set(parsed.entries.filter((x) => x.enabled && String(x.content || '').trim()).map((x) => String(x.id)));
          externalPresets.push({ id: newId, name: parsed.name, source: '导入JSON', entries: parsed.entries, selectedIds: defSel, search: '' });
          activeExtId = newId;
          notify(`已载入参考预设《${parsed.name}》（共 ${parsed.entries.length} 条，默认勾选 ${defSel.size} 条启用项）`, 'success');
          render();
        } catch (err) {
          notify(`读取文件失败: ${err?.message || err}`, 'error');
        }
      });

      container.querySelector('#mkw_ps_ext_installed')?.addEventListener('change', async (e) => {
        const name = e.target.value;
        if (!name) return;
        const existing = externalPresets.find((x) => x.name === name);
        if (existing) {
          activeExtId = existing.id;
          render();
          return;
        }
        try {
          const parsed = await MKW_PresetAi.readInstalledPresetSilently(name);
          if (!parsed?.ok || !parsed.entries?.length) {
            notify(parsed?.reason || `未能静默读取预设《${name}》`, 'warning');
            return;
          }
          const newId = `ext_${Date.now()}`;
          const defSel = new Set(parsed.entries.filter((x) => x.enabled && String(x.content || '').trim()).map((x) => String(x.id)));
          externalPresets.push({ id: newId, name, source: '静默读取', entries: parsed.entries, selectedIds: defSel, search: '' });
          activeExtId = newId;
          notify(`已静默载入参考预设《${name}》（默认勾选 ${defSel.size}/${parsed.entries.length} 条）`, 'success');
          render();
        } catch (err) {
          notify(`静默读取失败: ${err?.message || err}`, 'error');
        }
      });

      container.querySelectorAll('.mkw-ps-ext-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeExtId = btn.dataset.eid;
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-ext-del').forEach((btn) => {
        btn.addEventListener('click', () => {
          externalPresets = externalPresets.filter((x) => x.id !== btn.dataset.eid);
          if (activeExtId === btn.dataset.eid) activeExtId = externalPresets[0]?.id || '';
          render();
        });
      });
      (() => {
        const inp = container.querySelector('#mkw_ps_ext_search');
        if (!inp) return;
        let t = null;
        let comp = false;
        const apply = (val) => {
          const curEp = externalPresets.find((x) => x.id === activeExtId);
          if (curEp) curEp.search = val;
          render();
          const el = container.querySelector('#mkw_ps_ext_search');
          if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
        };
        inp.addEventListener('compositionstart', () => { comp = true; });
        inp.addEventListener('compositionend', (e) => { comp = false; if (t) clearTimeout(t); t = setTimeout(() => apply(e.target.value), 180); });
        inp.addEventListener('input', (e) => { if (comp) return; if (t) clearTimeout(t); const v = e.target.value; t = setTimeout(() => apply(v), 180); });
      })();
      container.querySelector('#mkw_ps_ext_sel_on')?.addEventListener('click', () => {
        const curEp = externalPresets.find((x) => x.id === activeExtId);
        if (curEp) {
          curEp.selectedIds = new Set(curEp.entries.filter((x) => x.enabled && String(x.content || '').trim()).map((x) => String(x.id)));
          render();
        }
      });
      container.querySelector('#mkw_ps_ext_sel_all')?.addEventListener('click', () => {
        const curEp = externalPresets.find((x) => x.id === activeExtId);
        if (curEp) {
          curEp.selectedIds = new Set(curEp.entries.filter((x) => String(x.content || '').trim()).map((x) => String(x.id)));
          render();
        }
      });
      container.querySelector('#mkw_ps_ext_sel_none')?.addEventListener('click', () => {
        const curEp = externalPresets.find((x) => x.id === activeExtId);
        if (curEp) {
          curEp.selectedIds = new Set();
          render();
        }
      });
      container.querySelectorAll('.mkw-ps-ext-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const ep = externalPresets.find((x) => x.id === chk.dataset.pid);
          if (!ep) return;
          if (!ep.selectedIds || typeof ep.selectedIds.add !== 'function') ep.selectedIds = new Set();
          if (chk.checked) ep.selectedIds.add(String(chk.dataset.entryId));
          else ep.selectedIds.delete(String(chk.dataset.entryId));
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-ext-peek').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ep = externalPresets.find((x) => x.id === btn.dataset.pid);
          const ent = ep?.entries?.find((x) => String(x.id) === String(btn.dataset.entryId));
          if (!ent) return;
          viewerState = {
            mode: 'entry',
            title: `参考预设条目：${ent.name}`,
            meta: `来源：《${ep.name}》 · ${ent.enabled ? '启用' : '已关闭'} · role=${ent.role || 'system'} · ${String(ent.content || '').length}字`,
            content: ent.content,
          };
          render();
        });
      });

      // 绑定独立只读世界书折叠书单事件（与改卡完全独立、互不干涉）
      container.querySelector('#mkw_ps_wb_refresh')?.addEventListener('click', async () => {
        if (wbSearchPreloadRenderTimer) {
          clearTimeout(wbSearchPreloadRenderTimer);
          wbSearchPreloadRenderTimer = null;
        }
        wbEntriesCache.clear();
        wbSearchPreloadGen++;
        wbSearchPreloadQ = '';
        wbSearchPreloadActive = false;
        wbSearchPreloadInflight.clear();
        wbSearchAutoExpanded.forEach((bn) => wbExpandedBooks.delete(bn));
        wbSearchAutoExpanded.clear();
        wbSearchAutoSuppressed.clear();
        wbLastSearchQ = '';
        await loadWbBookList();
        const expandedNow = Array.from(wbExpandedBooks);
        let loadIdx = 0;
        const worker = async () => {
          while (loadIdx < expandedNow.length) {
            const bn = expandedNow[loadIdx++];
            try { await loadWbEntriesForBook(bn); } catch {}
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, expandedNow.length) }, () => worker()));
        render();
      });
      (() => {
        const inp = container.querySelector('#mkw_ps_wb_search');
        if (!inp) return;
        let t = null;
        let comp = false;
        const apply = (val) => {
          const nextQ = String(val || '').trim().toLowerCase();
          if (nextQ !== wbSearch.trim().toLowerCase()) wbSearchAutoSuppressed.clear();
          wbSearch = val;
          render();
          const el = container.querySelector('#mkw_ps_wb_search');
          if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
        };
        inp.addEventListener('compositionstart', () => { comp = true; });
        inp.addEventListener('compositionend', (e) => { comp = false; if (t) clearTimeout(t); t = setTimeout(() => apply(e.target.value), 180); });
        inp.addEventListener('input', (e) => { if (comp) return; if (t) clearTimeout(t); const v = e.target.value; t = setTimeout(() => apply(v), 180); });
        container.querySelector('#mkw_ps_wb_search_clear')?.addEventListener('click', () => {
          if (t) { clearTimeout(t); t = null; }
          apply('');
        });
      })();
      container.querySelector('#mkw_ps_wb_clear')?.addEventListener('click', () => {
        wbSelectedMap.clear();
        persistPresetWbSelectionRefs();
        render();
      });
      container.querySelectorAll('.mkw-ps-wb-book-toggle').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const book = btn.dataset.book;
          if (!book) return;
          const searchQ = wbSearch.trim();
          if (wbExpandedBooks.has(book)) {
            wbExpandedBooks.delete(book);
            if (searchQ) wbSearchAutoSuppressed.add(book);
            wbSearchAutoExpanded.delete(book);
            render();
            return;
          }
          wbExpandedBooks.add(book);
          wbSearchAutoSuppressed.delete(book);
          if (!wbEntriesCache.has(book)) {
            wbLoadingBooks.add(book);
            render();
            await loadWbEntriesForBook(book);
            wbLoadingBooks.delete(book);
          }
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-ext-more').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = btn.dataset.pid || '';
          if (!pid) return;
          extPresetPageLimits.set(pid, (extPresetPageLimits.get(pid) || 150) + 150);
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-wb-more').forEach((btn) => {
        btn.addEventListener('click', () => {
          const book = btn.dataset.book || '';
          if (!book) return;
          wbBookPageLimits.set(book, (wbBookPageLimits.get(book) || 150) + 150);
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-wb-book-chk').forEach((chk) => {
        chk.indeterminate = false;
        chk.addEventListener('change', async () => {
          const book = chk.dataset.book;
          if (!book) return;
          if (chk.checked) {
            let list = wbEntriesCache.get(book);
            if (!list) {
              wbLoadingBooks.add(book);
              render();
              list = await loadWbEntriesForBook(book);
              wbLoadingBooks.delete(book);
            }
            (list || []).forEach((ent) => {
              if (!ent.enabled) return;
              wbSelectedMap.set(`${book}::${ent.uid}`, { book, uid: ent.uid, name: ent.name, keys: ent.keys, content: ent.content, enabled: ent.enabled, tokens: estTok(ent.content) });
            });
          } else {
            Array.from(wbSelectedMap.keys()).forEach((k) => {
              if (k.startsWith(`${book}::`)) wbSelectedMap.delete(k);
            });
          }
          persistPresetWbSelectionRefs();
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-wb-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const book = chk.dataset.book;
          const uid = chk.dataset.uid;
          const key = `${book}::${uid}`;
          if (chk.checked) {
            const list = wbEntriesCache.get(book) || [];
            const ent = list.find((x) => String(x.uid) === String(uid));
            if (ent) wbSelectedMap.set(key, { book, uid: ent.uid, name: ent.name, keys: ent.keys, content: ent.content, enabled: ent.enabled, tokens: estTok(ent.content) });
          } else {
            wbSelectedMap.delete(key);
          }
          persistPresetWbSelectionRefs();
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-wb-peek').forEach((btn) => {
        btn.addEventListener('click', () => {
          const book = btn.dataset.book;
          const uid = btn.dataset.uid;
          const ent = (wbEntriesCache.get(book) || []).find((x) => String(x.uid) === String(uid));
          if (!ent) return;
          viewerState = {
            mode: 'entry',
            title: `世界书条目（只读）：${ent.name}`,
            meta: `所属世界书：《${book}》 · ${ent.enabled ? '启用中' : '已关闭（勾选后仍会发给 AI）'} · ${ent.content.length}字`,
            content: ent.content,
          };
          render();
        });
      });

      // 绑定全局实时 Token 预算明细与发送前防误触确认弹窗
      container.querySelector('#mkw_ps_budget_badge')?.addEventListener('click', () => {
        viewerState = { mode: 'budget_breakdown' };
        render();
      });
      const closeGuardModal = () => {
        const draftToRestore = (pendingGuardSend && typeof pendingGuardSend.text === 'string' && !(pendingGuardSend.reuseIdx >= 0))
          ? pendingGuardSend.text
          : '';
        pendingGuardSend = null;
        viewerState = null;
        if (draftToRestore) {
          if (typeof MKW_DraftStore !== 'undefined') {
            try { MKW_DraftStore.set('preset_ai_chat', draftToRestore); } catch {}
          }
          const inpBefore = container.querySelector('#mkw_ps_input');
          if (inpBefore) inpBefore.value = draftToRestore;
        }
        render();
        if (draftToRestore) {
          const inpAfter = container.querySelector('#mkw_ps_input');
          if (inpAfter) inpAfter.value = draftToRestore;
        }
      };
      container.querySelector('#mkw_ps_guard_cancel')?.addEventListener('click', closeGuardModal);
      container.querySelector('#mkw_ps_guard_cancel_btn')?.addEventListener('click', closeGuardModal);
      container.querySelector('#mkw_ps_guard_index')?.addEventListener('click', () => {
        if (isPresetProfileModeNow()) {
          notify('当前为酒馆连接预设（Profile）模式，不支持工具按需目录精读。请切换到「自定义 API」并开启统筹工具，或精简/移除超大文件后再发送。', 'warning');
          closeGuardModal();
          return;
        }
        const g = pendingGuardSend;
        const curPt = getPresetToolsCfg();
        if (!Array.isArray(curPt.selected) || !curPt.selected.includes('read_file_basket')) {
          const nextSel = Array.from(new Set([...(curPt.selected || []), 'read_file_basket']));
          savePresetToolsCfg({ enabled: true, selected: nextSel });
        }
        pendingGuardSend = null;
        viewerState = null;
        render();
        if (g) handleSend(g.reuseIdx, { forceMode: 'index', maxHistFloors: g.maxHistFloors || 0, overrideText: g.text || '' });
      });
      container.querySelector('#mkw_ps_guard_enable_tools')?.addEventListener('click', () => {
        if (isPresetProfileModeNow()) {
          notify('当前为酒馆连接预设（Profile）模式，不支持工具按需目录精读。请切换到「自定义 API」并开启统筹工具，或精简/移除超大文件后再发送。', 'warning');
          closeGuardModal();
          return;
        }
        const g = pendingGuardSend;
        const curPt = getPresetToolsCfg();
        const nextSel = Array.from(new Set([...(curPt.selected || []), 'read_file_basket']));
        savePresetToolsCfg({ enabled: true, selected: nextSel });
        pendingGuardSend = null;
        viewerState = null;
        notify('已自动开启统筹工具并启用「文件篮精读」，按需目录发送中…', 'success');
        render();
        if (g) handleSend(g.reuseIdx, { forceMode: 'index', maxHistFloors: g.maxHistFloors || 0, overrideText: g.text || '' });
      });
      container.querySelector('#mkw_ps_guard_direct')?.addEventListener('click', () => {
        const g = pendingGuardSend;
        pendingGuardSend = null;
        viewerState = null;
        render();
        if (g) handleSend(g.reuseIdx, { forceMode: 'direct', maxHistFloors: g.maxHistFloors || 0, overrideText: g.text || '' });
      });

      // 绑定查看/编辑弹窗事件
      container.querySelector('#mkw_ps_v_close')?.addEventListener('click', () => {
        if (viewerState?.mode === 'presend_guard' && pendingGuardSend) {
          closeGuardModal();
          return;
        }
        pendingGuardSend = null;
        viewerState = null;
        render();
      });
      const backToList = () => {
        viewerState = { mode: 'current_list', search: viewerState?.prevSearch || '' };
        render();
      };
      container.querySelector('#mkw_ps_v_back')?.addEventListener('click', backToList);
      container.querySelector('#mkw_ps_v_back2')?.addEventListener('click', backToList);
      (() => {
        const inp = container.querySelector('#mkw_ps_v_search');
        if (!inp) return;
        let t = null;
        let comp = false;
        const apply = (val) => {
          if (viewerState) viewerState.search = val;
          render();
          const el = container.querySelector('#mkw_ps_v_search');
          if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
        };
        inp.addEventListener('compositionstart', () => { comp = true; });
        inp.addEventListener('compositionend', (e) => { comp = false; if (t) clearTimeout(t); t = setTimeout(() => apply(e.target.value), 180); });
        inp.addEventListener('input', (e) => { if (comp) return; if (t) clearTimeout(t); const v = e.target.value; t = setTimeout(() => apply(v), 180); });
      })();
      container.querySelector('#mkw_ps_cur_sel_on')?.addEventListener('click', () => {
        curSelectedIds = new Set(curDraftEntries.filter((x) => x.enabled && String(x.content || '').trim()).map((x) => String(x.id)));
        render();
      });
      container.querySelector('#mkw_ps_cur_sel_all')?.addEventListener('click', () => {
        curSelectedIds = new Set(curDraftEntries.filter((x) => String(x.content || '').trim()).map((x) => String(x.id)));
        render();
      });
      container.querySelector('#mkw_ps_cur_sel_none')?.addEventListener('click', () => {
        curSelectedIds = new Set();
        render();
      });
      container.querySelectorAll('.mkw-ps-cur-chk').forEach((chk) => {
        chk.addEventListener('change', () => {
          const eid = String(chk.dataset.eid);
          if (chk.checked) curSelectedIds.add(eid);
          else curSelectedIds.delete(eid);
          render();
        });
      });
      container.querySelectorAll('.mkw-ps-cur-edit').forEach((btn) => {
        btn.addEventListener('click', () => {
          viewerState = { mode: 'current_edit', entryId: btn.dataset.eid, prevSearch: viewerState?.search || '' };
          render();
        });
      });
      container.querySelector('#mkw_ps_ed_save')?.addEventListener('click', (e) => {
        const eid = e.currentTarget.dataset.eid;
        const nameVal = String(container.querySelector('#mkw_ps_ed_name')?.value || '').trim();
        const roleVal = String(container.querySelector('#mkw_ps_ed_role')?.value || 'system');
        const enabledVal = Boolean(container.querySelector('#mkw_ps_ed_enabled')?.checked);
        const contentVal = String(container.querySelector('#mkw_ps_ed_content')?.value || '');
        stageOperationsToDraft([{
          action: 'update',
          id: eid,
          name: nameVal || '未命名条目',
          role: roleVal,
          enabled: enabledVal,
          content: contentVal,
        }]);
        notify('已暂存到草稿（点击顶部「一键应用到酒馆」生效）', 'success');
        viewerState = { mode: 'current_list', search: viewerState?.prevSearch || '' };
        render();
      });

      // 清空对话
      container.querySelector('#mkw_ps_persona_sel')?.addEventListener('change', (e) => {
        if (typeof MKW_Personas === 'undefined') return;
        const p = MKW_Personas.setActivePersona('preset', e.target.value, '');
        if (p) notify(`已切换总编室值班：${p.name}（${p.roleTitle}）`, 'success');
        render();
      });
      container.querySelector('#mkw_ps_clear_chat')?.addEventListener('click', async () => {
        if (isRunning) return;
        if (!clearChatArmed) {
          clearChatArmed = true;
          clearTimeout(clearChatTimer);
          clearChatTimer = setTimeout(() => {
            clearChatArmed = false;
            const b = container.querySelector('#mkw_ps_clear_chat');
            if (b) { b.textContent = '清空'; b.classList.remove('danger'); b.classList.add('sec'); }
          }, 4000);
          notify('再次点击「确认清空?」将彻底清空统筹对话与交接记忆', 'warning');
          render();
          return;
        }
        clearTimeout(clearChatTimer);
        clearChatArmed = false;
        history = [];
        summary = '';
        try {
          if (typeof MKW_BackstageLedger !== 'undefined') {
            MKW_BackstageLedger.clearDept('preset', GLOBAL_SESSION_KEY);
          }
        } catch {}
        await persistSession();
        notify('已彻底清空统筹对话与交接记忆', 'info');
        render();
      });

      // 绑定消息级交互（整页渲染时绑定全部；加载更早消息时只对新增节点绑定）


      if (!_canReusePsChatDom) {
        bindPresetChatHandlers(container);
        container.querySelector('#mkw_ps_load_more_btn')?.addEventListener('click', handlePsLoadMoreIncremental);
      }

      // 输入框与发送
      const inpEl = container.querySelector('#mkw_ps_input');
      if (inpEl) {
        inpEl.addEventListener('input', () => {
          if (typeof MKW_DraftStore !== 'undefined') MKW_DraftStore.set('preset_ai_chat', inpEl.value);
        });
        inpEl.addEventListener('keydown', (e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            handleSend();
            return;
          }
          const tw = typeof getTopWin === 'function' ? getTopWin() : window;
          const isCoarse = Boolean(tw?.matchMedia?.('(pointer: coarse)')?.matches || (Number(tw?.innerWidth) || 1024) <= 640);
          if (!isCoarse && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
          }
        });
      }
      const handleUploadFilesToBasket = async (filesInput) => {
        const files = Array.from(filesInput || []);
        if (files.length === 0) return;
        let added = 0;
        const warnCap = typeof ATT_WARN_TOKENS === 'number' ? ATT_WARN_TOKENS : 350000;
        const singleMaxBytes = typeof ATT_SINGLE_FILE_MAX_BYTES === 'number' ? ATT_SINGLE_FILE_MAX_BYTES : 10 * 1024 * 1024;
        const basketMaxBytes = typeof ATT_BASKET_TOTAL_MAX_BYTES === 'number' ? ATT_BASKET_TOTAL_MAX_BYTES : 25 * 1024 * 1024;
        for (const f of files) {
          if (f.size > singleMaxBytes) {
            notify(`文件「${f.name}」超过 10MB 读取保护上限，已跳过`, 'error');
            continue;
          }
          const curBasketBytes = basketFiles.reduce((acc, bf) => {
            if (!bf || bf.name === f.name) return acc;
            return acc + (Number(bf.bytes) > 0 ? Number(bf.bytes) : estBytes(bf.content));
          }, 0);
          if (curBasketBytes + f.size > basketMaxBytes) {
            notify('文件篮总容量已达 25MB 上限，请先移除不需要的文件后再上传', 'error');
            continue;
          }
          try {
            const text = await f.text();
            const toks = estTok(text);
            if (toks > warnCap) {
              notify(`提示：文件「${f.name}」较大（预估约 ${fmtWanTok(toks)} tokens），已收入文件篮并默认启用`, 'info');
            }
            await addFileToBasket({ name: f.name, content: text, tokens: toks, bytes: f.size, enabled: true });
            added++;
          } catch (err) {
            notify(`读取附件 ${f.name} 失败: ${err?.message || err}`, 'error');
          }
        }
        if (added > 0) notify(`已将 ${added} 个文件收入「📎 文件篮」并默认启用，可直接发送指令`, 'success');
        render();
      };
      const bindPresetFileInput = (el) => el?.addEventListener('change', (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        handleUploadFilesToBasket(files);
      });
      bindPresetFileInput(container.querySelector('#mkw_ps_att_file'));
      bindPresetFileInput(container.querySelector('#mkw_ps_basket_file'));
      const handleUploadImagesToPreset = async (filesInput) => {
        const files = Array.from(filesInput || []);
        if (files.length === 0) return;
        let added = 0;
        for (const file of files) {
          if (pendingImages.length >= 4) {
            notify('单次最多附带 4 张图片', 'warning');
            break;
          }
          const name = file.name || 'image.jpg';
          const isImg = (file.type && file.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
          if (!isImg) {
            notify(`「${name}」不是图片，请点下方 📎 按钮上传文件`, 'warning');
            continue;
          }
          try {
            const dataUrl = typeof compressImageToDataUrl === 'function'
              ? await compressImageToDataUrl(file, 1536)
              : await new Promise((resolve, reject) => {
                  const fr = new FileReader();
                  fr.onload = () => resolve(String(fr.result || ''));
                  fr.onerror = () => reject(new Error('读取图片失败'));
                  fr.readAsDataURL(file);
                });
            if (!dataUrl || !dataUrl.startsWith('data:image/')) continue;
            const kb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
            pendingImages.push({
              id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              name,
              dataUrl,
              kbStr: `${kb}KB`,
            });
            added++;
          } catch {
            notify(`读取图片「${name}」失败`, 'error');
          }
        }
        if (added > 0) notify(`已添加 ${added} 张图片，发送后将连同指令发给统筹看图`, 'success');
        render();
      };
      container.querySelector('#mkw_ps_img_file')?.addEventListener('change', (e) => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        handleUploadImagesToPreset(files);
      });

      const isPresetImageFile = (file) => Boolean(file && ((file.type && file.type.startsWith('image/')) || /.(png|jpe?g|webp|gif|bmp)$/i.test(String(file.name || ''))));
      const hasPresetFileDrag = (ev) => {
        const dt = ev && ev.dataTransfer;
        if (!dt) return false;
        try { if (Array.from(dt.types || []).includes('Files')) return true; } catch {}
        return Boolean(dt.files && dt.files.length > 0);
      };
      const bindPresetDropZone = (zoneEl) => {
        if (!zoneEl) return;
        let dragDepth = 0;
        const setDropActive = (on) => {
          zoneEl.style.outline = on ? '2px dashed var(--tr-accent,#285446)' : '';
          zoneEl.style.outlineOffset = on ? '-4px' : '';
        };
        zoneEl.addEventListener('dragenter', (ev) => {
          if (!hasPresetFileDrag(ev)) return;
          ev.preventDefault(); ev.stopPropagation();
          dragDepth++;
          setDropActive(true);
        });
        zoneEl.addEventListener('dragover', (ev) => {
          if (!hasPresetFileDrag(ev)) return;
          ev.preventDefault(); ev.stopPropagation();
          try { ev.dataTransfer.dropEffect = 'copy'; } catch {}
          setDropActive(true);
        });
        zoneEl.addEventListener('dragleave', (ev) => {
          if (!hasPresetFileDrag(ev)) return;
          ev.preventDefault(); ev.stopPropagation();
          dragDepth = Math.max(0, dragDepth - 1);
          if (dragDepth === 0) setDropActive(false);
        });
        zoneEl.addEventListener('drop', (ev) => {
          if (!hasPresetFileDrag(ev)) return;
          ev.preventDefault(); ev.stopPropagation();
          dragDepth = 0;
          setDropActive(false);
          const dropped = Array.from(ev.dataTransfer?.files || []);
          if (dropped.length === 0) return;
          const imgs = dropped.filter(isPresetImageFile);
          const others = dropped.filter((f) => !isPresetImageFile(f));
          if (imgs.length > 0) void handleUploadImagesToPreset(imgs);
          if (others.length > 0) void handleUploadFilesToBasket(others);
        });
      };
      const presetTopWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const presetIsCoarse = Boolean(presetTopWin?.matchMedia?.('(pointer: coarse)')?.matches);
      if (!presetIsCoarse) {
        bindPresetDropZone(container.querySelector('#mkw_ps_composer_wrap'));
        bindPresetDropZone(container.querySelector('#mkw_ps_basket_dropzone'));
      }

      container.querySelectorAll('.mkw-ps-img-del').forEach((btn) => {
        btn.addEventListener('click', () => {
          const iidx = Number(btn.dataset.iidx);
          if (Number.isInteger(iidx) && iidx >= 0 && iidx < pendingImages.length) {
            pendingImages.splice(iidx, 1);
            render();
          }
        });
      });
      bindHandoffDismissEvent();
            const sendBtn = container.querySelector('#mkw_ps_send');
      if (sendBtn) {
        let psTouchStart = null;
        let psLastTouchAt = 0;
        sendBtn.addEventListener('touchstart', (ev) => {
          const t = ev.touches && ev.touches[0];
          psTouchStart = t ? {
            x: typeof t.screenX === 'number' ? t.screenX : t.clientX,
            y: typeof t.screenY === 'number' ? t.screenY : t.clientY,
          } : null;
        }, { passive: true });
        sendBtn.addEventListener('touchend', (ev) => {
          if (sendBtn.disabled) { psTouchStart = null; return; }
          const t = ev.changedTouches && ev.changedTouches[0];
          if (psTouchStart && t) {
            const ex = typeof t.screenX === 'number' ? t.screenX : t.clientX;
            const ey = typeof t.screenY === 'number' ? t.screenY : t.clientY;
            const dist = Math.hypot(ex - psTouchStart.x, ey - psTouchStart.y);
            psTouchStart = null;
            if (dist > 32) return;
          } else {
            psTouchStart = null;
          }
          psLastTouchAt = Date.now();
          try { ev.preventDefault(); } catch {}
          handleSend();
        }, { passive: false });
        sendBtn.addEventListener('click', () => {
          if (Date.now() - psLastTouchAt < 500) return;
          handleSend();
        });
      }
    }

    let sessionReady = false;
    let pendingScrollOnShow = false;
    let snapRaf1 = 0;
    let snapRaf2 = 0;
    let snapTimer1 = null;
    let snapTimer2 = null;
    const cancelSnapPresetChatBottom = () => {
      if (snapRaf1 && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(snapRaf1); } catch {}
      }
      if (snapRaf2 && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(snapRaf2); } catch {}
      }
      snapRaf1 = 0;
      snapRaf2 = 0;
      if (snapTimer1) { clearTimeout(snapTimer1); snapTimer1 = null; }
      if (snapTimer2) { clearTimeout(snapTimer2); snapTimer2 = null; }
    };
    const snapPresetChatBottom = () => {
      cancelSnapPresetChatBottom();
      const go = () => {
        const chatEl = container.querySelector('#mkw_ps_chat');
        if (chatEl) chatEl.scrollTop = chatEl.scrollHeight;
      };
      go();
      if (typeof requestAnimationFrame === 'function') {
        snapRaf1 = requestAnimationFrame(() => {
          snapRaf1 = 0;
          go();
          snapRaf2 = requestAnimationFrame(() => {
            snapRaf2 = 0;
            go();
          });
        });
      }
      snapTimer1 = setTimeout(() => { snapTimer1 = null; go(); }, 60);
      snapTimer2 = setTimeout(() => { snapTimer2 = null; go(); }, 160);
    };
    if (typeof registerWorkbenchCleanup === 'function') {
      registerWorkbenchCleanup(cancelSnapPresetChatBottom);
    }

    const isPsModalOpen = () => {
      try {
        const doc = getTopWin().document;
        const md = typeof MODAL_ID === 'string' ? doc.getElementById(MODAL_ID) : null;
        const bd = typeof BACKDROP_ID === 'string' ? doc.getElementById(BACKDROP_ID) : null;
        return Boolean(md && bd && bd.classList.contains('open'));
      } catch { return false; }
    };
    if (typeof MKW_EventBus !== 'undefined') {
      MKW_EventBus.on('host:card_changed', async () => {
        if (!isPsModalOpen()) { sessionReady = false; return; }
        await ensureSessionLoaded(false);
        sessionReady = true;
        render({ scrollChatToBottom: true, forceBottom: true });
      });
      MKW_EventBus.on('persona:changed', () => {
        if (!isPsModalOpen()) return;
        render();
      });
      MKW_EventBus.on('file_library:changed', async (ev) => {
        if (ev?.action === 'delete') {
          const mid = String(ev.id || '');
          const mname = String(ev.name || '');
          const before = basketFiles.length;
          basketFiles = basketFiles.filter((x) => {
            if (!x) return false;
            if (mid && x.id === mid) return false;
            if (mname && x.name === mname) return false;
            return true;
          });
          if (basketFiles.length !== before) {
            await persistBasket();
            if (mname) await syncMutedBasketToHistory([mname]);
          }
        }
        if (isPsModalOpen()) render();
      });
      MKW_EventBus.on('preset:refresh', async () => {
        if (!isPsModalOpen()) return;
        if (!sessionReady) {
          await ensureSessionLoaded(false);
          sessionReady = true;
        }
        render();
      });
      MKW_EventBus.on('preset:tab_shown', () => {
        if (!sessionReady) pendingScrollOnShow = true;
        refreshHandoffBannerInPlace();
        snapPresetChatBottom();
      });
    }

    try {
      const topWinH = typeof getTopWin === 'function' ? getTopWin() : window;
      const onHandoffUpdated = () => { refreshHandoffBannerInPlace(); };
      topWinH?.addEventListener?.('mkw:handoff-updated', onHandoffUpdated);
      if (typeof window !== 'undefined' && window !== topWinH) {
        window.addEventListener('mkw:handoff-updated', onHandoffUpdated);
      }
      if (typeof registerWorkbenchCleanup === 'function') {
        registerWorkbenchCleanup(() => {
          try { topWinH?.removeEventListener?.('mkw:handoff-updated', onHandoffUpdated); } catch {}
          if (typeof window !== 'undefined' && window !== topWinH) {
            try { window.removeEventListener('mkw:handoff-updated', onHandoffUpdated); } catch {}
          }
        });
      }
    } catch {}

    // P1-14a：将 #mkw_ps_viewer 纳入 Esc 关闭层级（在 topWin 捕获阶段先于主面板 topDoc 监听拦截，优先关闭查看器而非主面板）
    try {
      const topWin = typeof getTopWin === 'function' ? getTopWin() : window;
      const topDoc = topWin?.document || document;
      const onViewerEscKeydown = (e) => {
        if (e.key !== 'Escape') return;
        if (e.isComposing || e.keyCode === 229) return;
        if (!viewerState) return;
        const viewerEl = container.querySelector('#mkw_ps_viewer');
        if (!viewerEl || !viewerEl.isConnected) return;
        if (container.offsetParent === null && !viewerEl.offsetParent) return;
        const modalEl = container.closest?.('#trtp_wn_modal') || topDoc?.querySelector?.('#trtp_wn_modal');
        if (modalEl) {
          const higherOpen = modalEl.querySelector('.tr-sub-mask.open, .tr-about-pop.open, .tr-hd-more-pop.open, #tr_ver_pop.open, .mkw-ve-modal.open, #tr_alb_lb_mask.open, #tr_alb_sheet_mask.open, #tr_alb_picker_mask.open');
          if (higherOpen) return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        viewerState = null;
        render();
      };
      topWin.addEventListener('keydown', onViewerEscKeydown, true);
      if (typeof registerWorkbenchCleanup === 'function') {
        registerWorkbenchCleanup(() => {
          try { topWin.removeEventListener('keydown', onViewerEscKeydown, true); } catch {}
        });
      }
    } catch {}

    ensureSessionLoaded(true).then(() => {
      sessionReady = true;
      render({ scrollChatToBottom: true });
      if (pendingScrollOnShow) {
        pendingScrollOnShow = false;
        snapPresetChatBottom();
      }
    });
  }

  return { mount };
})();
