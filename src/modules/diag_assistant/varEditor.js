// ===== src/modules/diag_assistant/varEditor.js =====
// 实时变量编辑器（手机端自适应双行布局 + 去除()计数 + 材料显示x数量 + 弹窗二次确认删除 + 局部更新不跳顶）
const MKW_VarEditor = (function () {
  const DEMO_VARS = {
    觉醒者: {
      当前世界: '杀场',
      头部: { 姓名: '林千尺', 等级: 20, 阶位: '一阶', 属性软上限: 25, 传说度: 42 },
      属性: {
        基础: { STR: 8, AGI: 22, CON: 10, PER: 15 },
        加成: { STR: 23, AGI: 40, CON: 20, PER: 38 }
      },
      衍生属性: { HP_当前: 450, HP_最大: 450, MP_当前: 530, MP_最大: 530, 耐力_当前: 300, 耐力_最大: 300, 移动距离: 62 },
      背包: {
        强效治疗药剂: { 描述: '恢复60HP', 数量: 8 },
        冥想熏香: { 描述: '恢复100MP', 数量: 5 }
      }
    },
    世界背景: { 世界紧张度: 18 }
  };

  let committed = {};
  let draft = {};
  let snapshots = [];
  let activeRoot = '';
  let searchQuery = '';
  let rulesAnalyzed = true;
  let expandedPaths = new Set();
  let lockedPaths = new Set();
  let isDemoMode = false;
  let usesStatDataWrapper = false;
  let loadedFloor = -1;
  let hiddenMetaKeys = {};
  let cardProfile = { isVariableCard: false, kind: "text_card", reason: "" };
  const RESERVED_ROOT_KEYS = new Set(['$meta', '__MOD__', '__proto__', 'constructor', 'prototype']);

  function pathKey(path) {
    return JSON.stringify((Array.isArray(path) ? path : [path]).map((seg) => String(seg)));
  }

  function diffHasPrefix(diffs, path) {
    const prefix = pathKey(path);
    const nestedPrefix = prefix.slice(0, -1) + ',';
    for (const key of diffs.keys()) {
      if (key === prefix || key.startsWith(nestedPrefix)) return true;
    }
    return false;
  }

  function safeClone(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v;
    try { return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch {}
    return Array.isArray(v) ? v.slice() : { ...v };
  }

  function isHiddenMetaKey(k) {
    const str = String(k || '');
    return str === '$meta' || str.startsWith('$') || str.startsWith('__');
  }

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function hasDeletedPathInDraft(committedObj, draftObj) {
    if (!isObj(committedObj)) return false;
    const draftTarget = isObj(draftObj) ? draftObj : {};
    for (const k of Object.keys(committedObj)) {
      if (!Object.prototype.hasOwnProperty.call(draftTarget, k)) return true;
      if (isObj(committedObj[k]) && hasDeletedPathInDraft(committedObj[k], draftTarget[k])) return true;
    }
    return false;
  }

  function pruneEmptyDraftParents(path) {
    if (usesStatDataWrapper || !Array.isArray(path) || path.length < 2) return;
    let curPath = path.slice(0, -1);
    while (curPath.length >= 1) {
      const parent = getAt(draft, curPath.slice(0, -1));
      const key = curPath[curPath.length - 1];
      if (isObj(parent) && isObj(parent[key]) && Object.keys(parent[key]).length === 0) {
        delete parent[key];
        curPath = curPath.slice(0, -1);
      } else {
        break;
      }
    }
  }

  function loadLockedPathsFromStorage() {
    lockedPaths = new Set();
    try {
      const ck = typeof getSnapshotCardKey === 'function' ? String(getSnapshotCardKey() || '').trim() : '';
      const storageKey = 'mkw_ve_locks_v1::' + (ck || '__global__');
      const ls = getTopWin()?.localStorage;
      const raw = ls?.getItem(storageKey);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          lockedPaths = new Set(arr.filter((x) => typeof x === 'string' && x.length > 0));
        }
      }
    } catch {}
  }

  function persistLockedPathsToStorage() {
    try {
      const ck = typeof getSnapshotCardKey === 'function' ? String(getSnapshotCardKey() || '').trim() : '';
      const storageKey = 'mkw_ve_locks_v1::' + (ck || '__global__');
      const ls = getTopWin()?.localStorage;
      if (!ls) return;
      if (lockedPaths.size === 0) ls.removeItem(storageKey);
      else ls.setItem(storageKey, JSON.stringify(Array.from(lockedPaths)));
    } catch {}
  }

  function loadFromBridge() {
    cardProfile = typeof MKW_VariableBridge !== 'undefined' && typeof MKW_VariableBridge.detectCardVariableProfile === 'function'
      ? MKW_VariableBridge.detectCardVariableProfile()
      : { isVariableCard: false, kind: 'text_card', reason: '' };

    if (!cardProfile.isVariableCard) {
      committed = {};
      draft = {};
      snapshots = [];
      hiddenMetaKeys = {};
      usesStatDataWrapper = false;
      loadedFloor = -1;
      isDemoMode = false;
      activeRoot = '';
      lockedPaths = new Set();
      return;
    }
    loadLockedPathsFromStorage();

    // v1.8.15 仅对命中的单一变量源做按需克隆，避免5+3次冗余深拷贝
    const raw = typeof MKW_VariableBridge !== 'undefined'
      ? (typeof MKW_VariableBridge.peekVariables === 'function'
          ? MKW_VariableBridge.peekVariables(-1)
          : MKW_VariableBridge.readVariables(-1))
      : { chatVars: {}, helperVars: {}, messageVars: {}, floor: -1 };

    loadedFloor = typeof raw.floor === 'number' ? raw.floor : -1;
    const pickStat = (o) => (isObj(o) && isObj(o.stat_data) && Object.keys(o.stat_data).length > 0 ? o.stat_data : null);
    const statFromMsg = pickStat(raw.messageVars);
    const statFromHelper = pickStat(raw.helperVars);
    const statFromChat = pickStat(raw.chatVars);
    const statObj = statFromMsg || statFromHelper || statFromChat;

    usesStatDataWrapper = Boolean(statObj);
    const chosenRef = statObj
      || (isObj(raw.messageVars) && Object.keys(raw.messageVars).length > 0
          ? raw.messageVars
          : (isObj(raw.helperVars) && Object.keys(raw.helperVars).length > 0
              ? raw.helperVars
              : (isObj(raw.chatVars) && Object.keys(raw.chatVars).length > 0 ? raw.chatVars : {})));

    // 过滤纯技术元数据键($meta / __开头)，界面不干扰但写回时原样保留
    const visibleSource = {};
    hiddenMetaKeys = {};
    for (const [k, v] of Object.entries(chosenRef)) {
      if (isHiddenMetaKey(k)) hiddenMetaKeys[k] = safeClone(v);
      else visibleSource[k] = v;
    }

    committed = safeClone(visibleSource);
    draft = safeClone(visibleSource);
    snapshots = [];
    isDemoMode = false;
    const roots = Object.keys(draft);
    if (!roots.includes(activeRoot)) activeRoot = roots[0] || '';
    if (activeRoot) expandedPaths.add(pathKey([activeRoot]));
  }

  function getAt(obj, path) {
    let cur = obj;
    for (const k of path) {
      if (!isObj(cur) || !(k in cur)) return undefined;
      cur = cur[k];
    }
    return cur;
  }

  function setAt(obj, path, val) {
    if (!path.length) return;
    let cur = obj;
    for (let i = 0; i < path.length - 1; i++) {
      if (!isObj(cur[path[i]])) cur[path[i]] = {};
      cur = cur[path[i]];
    }
    cur[path[path.length - 1]] = val;
  }

  function delAt(obj, path) {
    if (!path.length) return;
    const parent = getAt(obj, path.slice(0, -1));
    if (isObj(parent)) delete parent[path[path.length - 1]];
  }

  function findLockOwner(path) {
    for (let i = 1; i <= path.length; i++) {
      const segs = path.slice(0, i);
      const key = pathKey(segs);
      if (lockedPaths.has(key)) {
        const label = segs.join(' › ');
        return { key, path: segs, label, toString() { return this.label; } };
      }
    }
    return null;
  }
  // 若是道具/材料对象（含 数量 / count / amount 数值），返回 xN 标签
  function getItemCountBadge(obj) {
    if (!isObj(obj)) return '';
    for (const k of ['数量', 'count', 'amount', 'qty']) {
      if (typeof obj[k] === 'number') return `×${obj[k]}`;
    }
    return '';
  }

  function valuesEqual(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (!valuesEqual(a[i], b[i])) return false;
      }
      return true;
    }
    if (isObj(a) && isObj(b)) {
      const ka = Object.keys(a);
      const kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (const k of ka) {
        if (!Object.prototype.hasOwnProperty.call(b, k) || !valuesEqual(a[k], b[k])) return false;
      }
      return true;
    }
    return false;
  }

  function formatLeafDisplay(v) {
    if (Array.isArray(v)) {
      try { return JSON.stringify(v); } catch { return String(v); }
    }
    if (v === null) return 'null';
    return String(v ?? '');
  }

  function parseEditedLeafValue(rawStr, origVal, np) {
    const refVal = Array.isArray(np) ? getAt(committed, np) : undefined;
    const wasArray = Array.isArray(origVal) || Array.isArray(refVal);
    const wasNull = origVal === null || refVal === null;
    const trimmed = String(rawStr ?? '').trim();
    if ((wasNull || wasArray) && trimmed === 'null') return { ok: true, value: null };
    if (wasArray) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return { ok: true, value: parsed };
      } catch {}
      return { ok: false, error: '数组格式无效，请输入合法 JSON 数组（如 ["a", "b"]）' };
    }
    if (wasNull && trimmed.startsWith('[')) {
      if (trimmed.endsWith(']')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) return { ok: true, value: parsed };
        } catch {}
      }
    }
    return { ok: true, value: rawStr };
  }

  function computeDiffs() {
    const diffs = new Map();
    function walk(c, d, path) {
      const keys = new Set([...(isObj(c) ? Object.keys(c) : []), ...(isObj(d) ? Object.keys(d) : [])]);
      for (const k of keys) {
        const np = [...path, k];
        const ks = pathKey(np);
        const inC = isObj(c) && k in c;
        const inD = isObj(d) && k in d;
        if (!inC && inD) diffs.set(ks, 'added');
        else if (inC && !inD) diffs.set(ks, 'deleted');
        else if (isObj(c[k]) && isObj(d[k])) walk(c[k], d[k], np);
        else if (!valuesEqual(c[k], d[k])) diffs.set(ks, 'modified');
      }
    }
    walk(committed, draft, []);
    return diffs;
  }

  function inferFieldRule(path, val) {
    if (!rulesAnalyzed) return null;
    const key = path[path.length - 1];
    const pathStr = path.join('.');
    if (key === '当前世界') return { kind: 'select', options: ['杀场', '现实'] };
    if (key === '阶位' || key === '当前杀场最低位阶') return { kind: 'select', options: ['一阶', '二阶', '三阶', '四阶', '五阶'] };
    if (key === '品质' || key === '稀有度') return { kind: 'select', options: ['白色', '绿色', '蓝色', '紫色', '金色', '银色'] };
    if (key === '生命状态') return { kind: 'select', options: ['健康', '轻伤', '重伤', '濒死'] };
    if (typeof val === 'number') {
      const parent = getAt(draft, path.slice(0, -1));
      if (key === 'HP_当前' && isObj(parent) && typeof parent.HP_最大 === 'number') return { kind: 'range', min: 0, max: Math.max(1, parent.HP_最大), step: 1 };
      if (key === 'MP_当前' && isObj(parent) && typeof parent.MP_最大 === 'number') return { kind: 'range', min: 0, max: Math.max(1, parent.MP_最大), step: 1 };
      if (key === '耐力_当前' && isObj(parent) && typeof parent.耐力_最大 === 'number') return { kind: 'range', min: 0, max: Math.max(1, parent.耐力_最大), step: 1 };
      if (pathStr.includes('基础.')) return { kind: 'range', min: 0, max: Number(draft?.觉醒者?.头部?.属性软上限 || 50), step: 1 };
      if (key.includes('紧张度') || key.includes('好感')) return { kind: 'range', min: 0, max: 100, step: 1 };
    }
    return null;
  }

  function esc(s) {
  return escapeHtmlFull(s);
}

  function mount(rootEl, notify) {
    if (Object.keys(committed).length === 0 && !isDemoMode) {
      loadFromBridge();
    }

    function updateFooterStatus() {
      const diffs = computeDiffs();
      const diffCount = diffs.size;
      const statusEl = rootEl.querySelector('#mkw_ve_status');
      const restoreBtn = rootEl.querySelector('#mkw_ve_restore');
      const applyBtn = rootEl.querySelector('#mkw_ve_apply');
      if (statusEl) {
        statusEl.textContent = `${diffCount > 0 ? `待应用：${diffCount}处` : (isDemoMode ? '演示数据' : '已同步')} · 快照${snapshots.length}`;
      }
      if (restoreBtn) restoreBtn.disabled = diffCount === 0 && snapshots.length === 0;
      if (applyBtn) applyBtn.disabled = diffCount === 0;
      rootEl.querySelectorAll('.mkw-ve-tab').forEach((tabBtn) => {
        const rKey = tabBtn.dataset.veroot;
        if (!rKey || rKey === '__MOD__') return;
        const hasDiff = diffHasPrefix(diffs, [rKey]);
        const existingDot = tabBtn.querySelector('.mkw-dot-warn');
        if (hasDiff && !existingDot) {
          const dot = (tabBtn.ownerDocument || document).createElement('span');
          dot.className = 'mkw-dot-warn';
          dot.style.marginLeft = '4px';
          tabBtn.appendChild(dot);
        } else if (!hasDiff && existingDot) {
          existingDot.remove();
        }
      });
      return diffs;
    }

    function renderBodyOnly() {
      const bodyEl = rootEl.querySelector('#mkw_ve_body');
      if (!bodyEl) return renderFull();
      const prevScroll = bodyEl.scrollTop;
      const diffs = updateFooterStatus();
      bodyEl.innerHTML = '';
      if (activeRoot === '__MOD__' && !searchQuery.trim()) {
        renderModifier(bodyEl);
      } else if (Object.keys(draft).length === 0) {
        const emptyDraftEl = (bodyEl.ownerDocument || document).createElement('div');
        emptyDraftEl.className = 'mkw-diag-empty';
        emptyDraftEl.style.padding = '24px 14px';
        emptyDraftEl.innerHTML = `
          <div style="font-size:13px;font-weight:600;margin-bottom:6px;">🗑️ 所有根节点已清空，点击「应用」保存或「还原」撤销</div>
          <div class="mkw-muted-line">当前有 ${diffs.size} 处未应用删除，也可切换到「🎛️ 修改器」新增根级变量。</div>
        `;
        bodyEl.appendChild(emptyDraftEl);
      } else if (searchQuery.trim()) {
        renderSearchResults(bodyEl, diffs);
      } else {
        renderTreeBranch(bodyEl, draft[activeRoot], [activeRoot], diffs);
      }
    }

    function renderSearchResults(bodyEl, diffs) {
      const doc = bodyEl.ownerDocument || document;
      const q = searchQuery.trim();
      const qLower = q.toLowerCase();
      let any = false;
      for (const root of Object.keys(draft)) {
        const section = doc.createElement('div');
        section.className = 'mkw-ve-search-group';
        const title = doc.createElement('div');
        title.className = 'mkw-ve-search-title';
        title.textContent = root;
        title.style.fontWeight = '700';
        title.style.fontSize = '12px';
        title.style.margin = '10px 0 4px';
        const rootMatches = root.toLowerCase().includes(qLower);
        renderTreeBranch(section, draft[root], [root], diffs, rootMatches ? '' : undefined, rootMatches);
        if (section.children.length > 0) {
          bodyEl.appendChild(title);
          bodyEl.appendChild(section);
          any = true;
        }
      }
      if (!any) {
        const emptyEl = doc.createElement('div');
        emptyEl.className = 'mkw-muted-line';
        emptyEl.style.padding = '18px 12px';
        emptyEl.style.textAlign = 'center';
        emptyEl.textContent = '无匹配字段：「' + q + '」';
        bodyEl.appendChild(emptyEl);
      }
    }

    function renderFull() {
      const roots = Object.keys(draft);
      const diffs = computeDiffs();
      const isDirty = diffs.size > 0;

      if (roots.length === 0 && !isDirty) {
        const isTextCard = !cardProfile.isVariableCard;
        rootEl.innerHTML = `
          <div class="mkw-diag-empty">
            <div style="font-size:14px;font-weight:700;margin-bottom:6px;">${isTextCard ? '📄 当前为纯文字卡（非变量卡）' : '🎲 当前变量卡暂未检测到变量'}</div>
            <div class="mkw-muted-line" style="margin-bottom:12px;">${isTextCard ? '未在卡内脚本、局部正则、字段或聊天中检测到 stat_data / MVU 变量系统；已自动屏蔽预设杂项变量并跳过自动诊断请求。' : '当前变量卡暂未初始化变量数据，可点击重新读取或载入演示数据。'}</div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_ve_reload">🔄 重新读取当前聊天变量</button>
              <button type="button" class="mkw-btn" id="mkw_ve_load_demo">🧪 载入演示状态栏 (林千尺)</button>
            </div>
          </div>
        `;
        rootEl.querySelector('#mkw_ve_reload')?.addEventListener('click', () => { loadFromBridge(); renderFull(); notify?.('已重新读取当前聊天变量'); });
        rootEl.querySelector('#mkw_ve_load_demo')?.addEventListener('click', () => {
          committed = safeClone(DEMO_VARS);
          draft = safeClone(DEMO_VARS);
          isDemoMode = true;
          activeRoot = '觉醒者';
          expandedPaths = new Set([pathKey(['觉醒者']), pathKey(['觉醒者', '属性']), pathKey(['觉醒者', '属性', '基础']), pathKey(['觉醒者', '衍生属性'])]);
          renderFull();
          notify?.('已载入演示状态栏变量');
        });
        return;
      }

      if (roots.length === 0) {
        if (activeRoot !== '__MOD__') activeRoot = '';
      } else if (!roots.includes(activeRoot) && activeRoot !== '__MOD__') {
        activeRoot = roots[0];
      }

      const tabsHtml = [...roots, '__MOD__'].map((r) => {
        const isMod = r === '__MOD__';
        const on = activeRoot === r;
        const hasDiff = !isMod && diffHasPrefix(diffs, [r]);
        return `<button type="button" class="mkw-ve-tab ${on ? 'is-active' : ''}" data-veroot="${esc(r)}">${isMod ? '🎛️ 修改器' : esc(r)}${hasDiff ? ' <span class="mkw-dot-warn"></span>' : ''}</button>`;
      }).join('');

      rootEl.innerHTML = `
        <div class="mkw-ve-wrap">
          <div class="mkw-ve-toolbar">
            <input type="text" id="mkw_ve_search" class="mkw-input" placeholder="🔍 搜索变量名或值..." value="${esc(searchQuery)}" />
            <button type="button" id="mkw_ve_refresh" class="mkw-btn" title="从聊天重新读取">🔄 刷新</button>
          </div>
          <div class="mkw-ve-tabs">${tabsHtml}</div>
          <div class="mkw-ve-body" id="mkw_ve_body"></div>
          <div class="mkw-ve-footer">
            <span id="mkw_ve_status" class="mkw-muted-xs"></span>
            <div style="display:flex;gap:8px;flex-shrink:0;">
              <button type="button" id="mkw_ve_restore" class="mkw-btn">还原</button>
              <button type="button" id="mkw_ve_apply" class="mkw-btn mkw-btn-primary">应用</button>
            </div>
          </div>
          <div id="mkw_ve_text_modal" class="mkw-ve-modal" style="display:none;">
            <div class="mkw-ve-modal-card">
              <div id="mkw_ve_modal_title" style="font-weight:700;font-size:13px;margin-bottom:6px;">编辑文本</div>
              <textarea id="mkw_ve_modal_ta" class="mkw-input" rows="4" style="width:100%;box-sizing:border-box;"></textarea>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
                <button type="button" class="mkw-btn" id="mkw_ve_modal_cancel">取消</button>
                <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_ve_modal_ok">确定</button>
              </div>
            </div>
          </div>
          <div id="mkw_ve_del_modal" class="mkw-ve-modal" style="display:none;">
            <div class="mkw-ve-modal-card">
              <div style="font-weight:700;font-size:14px;margin-bottom:6px;">🗑️ 确认删除变量</div>
              <div id="mkw_ve_del_msg" class="mkw-muted-line" style="margin-bottom:12px;"></div>
              <div style="display:flex;justify-content:flex-end;gap:8px;">
                <button type="button" class="mkw-btn" id="mkw_ve_del_cancel">取消</button>
                <button type="button" class="mkw-btn mkw-btn-danger" id="mkw_ve_del_ok">确认删除</button>
              </div>
            </div>
          </div>
        </div>
      `;

      renderBodyOnly();

      rootEl.querySelectorAll('.mkw-ve-modal').forEach((mEl) => {
        mEl.addEventListener('click', (e) => {
          if (e.target === mEl) {
            mEl.style.display = 'none';
            mEl.classList.remove('open');
          }
        });
      });

      let veSearchTimer = null;
      rootEl.querySelector('#mkw_ve_search')?.addEventListener('input', (e) => {
        const val = e.target.value;
        if (veSearchTimer) clearTimeout(veSearchTimer);
        veSearchTimer = setTimeout(() => {
          veSearchTimer = null;
          searchQuery = val;
          renderBodyOnly();
        }, 150);
      });

      rootEl.querySelector('#mkw_ve_refresh')?.addEventListener('click', () => {
        loadFromBridge();
        renderFull();
        notify?.('已从当前聊天刷新变量');
      });
      rootEl.querySelectorAll('.mkw-ve-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeRoot = btn.dataset.veroot;
          if (searchQuery.trim()) {
            searchQuery = '';
            const searchEl = rootEl.querySelector('#mkw_ve_search');
            if (searchEl) searchEl.value = '';
          }
          rootEl.querySelectorAll('.mkw-ve-tab').forEach((b) => b.classList.toggle('is-active', b === btn));
          renderBodyOnly();
        });
      });
      rootEl.querySelector('#mkw_ve_restore')?.addEventListener('click', () => {
        try {
          if (computeDiffs().size > 0) {
            draft = safeClone(committed);
            notify?.('↩️ 已还原未应用的草稿修改');
            renderFull();
            return;
          }
          if (snapshots.length > 0) {
            const prev = snapshots.pop();
            if (!isDemoMode && prev.bridgeSnapId && typeof MKW_VariableBridge !== 'undefined') {
              MKW_VariableBridge.rollback(prev.bridgeSnapId);
              try {
                if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.safeRefreshFloor === 'function') {
                  MKW_AutoDiag.safeRefreshFloor(prev.floor ?? loadedFloor, { save: true, onlyIfNotOpen: false });
                }
              } catch {}
            }
            committed = safeClone(prev.data);
            draft = safeClone(prev.data);
            notify?.('⏪ 已回滚快照并保存');
            renderFull();
          }
        } catch (err) {
          notify?.(`⚠️ 还原失败：${err?.message || err}`);
        }
      });
      rootEl.querySelector('#mkw_ve_apply')?.addEventListener('click', () => {
        try {
          if (computeDiffs().size === 0) return;
          let bridgeSnapId = null;
          let appliedFloor = loadedFloor;
          if (!isDemoMode && typeof MKW_VariableBridge !== 'undefined') {
            const mergedPayload = { ...safeClone(hiddenMetaKeys), ...safeClone(draft) };
            const patchArg = usesStatDataWrapper ? { stat_data: mergedPayload } : mergedPayload;
            const removedRootKeys = !usesStatDataWrapper
              ? Object.keys(committed).filter((k) => !Object.prototype.hasOwnProperty.call(draft, k))
              : [];
            const replaceAllForDeletes = !usesStatDataWrapper && (removedRootKeys.length > 0 || hasDeletedPathInDraft(committed, draft));
            const res = MKW_VariableBridge.patchVariables(patchArg, {
              createSnapshot: true,
              floor: loadedFloor,
              replaceStatData: usesStatDataWrapper,
              replaceAll: replaceAllForDeletes,
              removedRootKeys,
              skipGlobalBroadcast: loadedFloor >= 0
            });
            bridgeSnapId = res?.snapshotId || null;
            if (typeof res?.floor === 'number' && res.floor >= 0) appliedFloor = res.floor;
            try {
              if (typeof MKW_AutoDiag !== 'undefined' && typeof MKW_AutoDiag.safeRefreshFloor === 'function') {
                MKW_AutoDiag.safeRefreshFloor(appliedFloor, { save: true, onlyIfNotOpen: false });
              }
            } catch {}
          }
          snapshots.push({ data: safeClone(committed), bridgeSnapId, floor: appliedFloor });
          committed = safeClone(draft);
          notify?.(isDemoMode ? '✅ 已应用演示改动并保存快照' : '✅ 已写入变量并保存（下轮自动生效，不触发AI请求）');
          renderFull();
        } catch (err) {
          notify?.(`⚠️ 应用失败：${err?.message || err}`);
        }
      });
    }

    function openTextModal(np, curVal) {
      const lockOwner = findLockOwner(np);
      if (lockOwner) {
        notify?.(`🔒 已锁定：${lockOwner}，请先解锁再编辑`);
        return;
      }
      const modal = rootEl.querySelector('#mkw_ve_text_modal');
      const title = rootEl.querySelector('#mkw_ve_modal_title');
      const ta = rootEl.querySelector('#mkw_ve_modal_ta');
      if (!modal || !ta) return;
      title.textContent = `编辑：${np.join(' › ')}`;
      ta.value = formatLeafDisplay(curVal);
      modal.style.display = 'flex';
      modal.classList.add('open');
      rootEl.querySelector('#mkw_ve_modal_cancel').onclick = () => {
        modal.style.display = 'none';
        modal.classList.remove('open');
      };
      rootEl.querySelector('#mkw_ve_modal_ok').onclick = () => {
        const parsedRes = parseEditedLeafValue(ta.value, curVal, np);
        if (!parsedRes.ok) {
          notify?.(`⚠️ ${parsedRes.error}`);
          return;
        }
        setAt(draft, np, parsedRes.value);
        modal.style.display = 'none';
        modal.classList.remove('open');
        renderBodyOnly();
      };
    }

    function openDeleteConfirm(np) {
      const lockOwner = findLockOwner(np);
      if (lockOwner) {
        notify?.(`🔒 已锁定：${lockOwner}，请先解锁再删除`);
        return;
      }
      const modal = rootEl.querySelector('#mkw_ve_del_modal');
      const msg = rootEl.querySelector('#mkw_ve_del_msg');
      if (!modal || !msg) return;
      msg.textContent = `确定要删除「${np.join(' › ')}」吗？（删除后需点击右下角「应用」生效，可随时还原）`;
      modal.style.display = 'flex';
      modal.classList.add('open');
      rootEl.querySelector('#mkw_ve_del_cancel').onclick = () => {
        modal.style.display = 'none';
        modal.classList.remove('open');
      };
      rootEl.querySelector('#mkw_ve_del_ok').onclick = () => {
        delAt(draft, np);
        pruneEmptyDraftParents(np);
        modal.style.display = 'none';
        modal.classList.remove('open');
        notify?.(`已标记删除「${np[np.length - 1]}」（点应用生效）`);
        if (np.length === 1) renderFull();
        else renderBodyOnly();
      };
    }

    function renderModifier(container) {
      const der = draft?.觉醒者?.衍生属性 || draft?.衍生属性 || null;
      const draftRoots = Object.keys(draft);
      const allRootsLocked = draftRoots.length > 0 && draftRoots.every((k) => lockedPaths.has(pathKey([k])));
      container.innerHTML = `
        <div class="mkw-mod-grid">
          <div class="mkw-mod-card">
            <div style="font-weight:700;font-size:13px;margin-bottom:8px;">✨ 快捷状态操作</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="mkw-btn" id="mkw_mod_heal" ${der ? '' : 'disabled'}>💚 一键回满 HP/MP/耐力</button>
              <button type="button" class="mkw-btn" id="mkw_mod_lock_root">${allRootsLocked ? '🔓 解锁全部主节点' : '🔒 锁定全部主节点'}</button>
            </div>
          </div>
          <div class="mkw-mod-card">
            <div style="font-weight:700;font-size:13px;margin-bottom:8px;">➕ 新增根级变量</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <input type="text" id="mkw_mod_new_k" class="mkw-input" placeholder="新变量名" style="width:120px;" />
              <input type="text" id="mkw_mod_new_v" class="mkw-input" placeholder="初始值" style="width:120px;" />
              <button type="button" class="mkw-btn mkw-btn-primary" id="mkw_mod_add_btn">添加</button>
            </div>
          </div>
        </div>
      `;
      container.querySelector('#mkw_mod_heal')?.addEventListener('click', () => {
        if (!der) return;
        const derPath = draft?.觉醒者?.衍生属性 ? ['觉醒者', '衍生属性'] : ['衍生属性'];
        const lockOwner = findLockOwner(derPath);
        if (lockOwner) {
          notify?.(`🔒 节点「${lockOwner}」已锁定，请先解锁后再一键回满`);
          return;
        }
        const healPairs = [
          ['HP_当前', 'HP_最大'],
          ['MP_当前', 'MP_最大'],
          ['耐力_当前', '耐力_最大']
        ];
        const healedFields = [];
        const skippedFields = [];
        for (const [curField, maxField] of healPairs) {
          if (!(maxField in der)) continue;
          const fieldLock = findLockOwner([...derPath, curField]);
          if (fieldLock) {
            skippedFields.push(curField);
            continue;
          }
          der[curField] = der[maxField];
          healedFields.push(curField);
        }
        if (healedFields.length === 0 && skippedFields.length > 0) {
          notify?.(`🔒 字段「${skippedFields.join('、')}」已锁定，请先解锁后再一键回满`);
          return;
        }
        if (skippedFields.length > 0) {
          notify?.(`💚 已回满未锁定状态数值（已跳过锁定项：${skippedFields.join('、')}）`);
        } else {
          notify?.('💚 已回满状态数值');
        }
        renderBodyOnly();
      });
      container.querySelector('#mkw_mod_lock_root')?.addEventListener('click', () => {
        if (allRootsLocked) {
          Object.keys(draft).forEach((k) => lockedPaths.delete(pathKey([k])));
          persistLockedPathsToStorage();
          notify?.('🔓 已解锁全部主节点');
        } else {
          Object.keys(draft).forEach((k) => lockedPaths.add(pathKey([k])));
          persistLockedPathsToStorage();
          notify?.('🔒 已锁定全部主节点');
        }
        renderBodyOnly();
      });
      container.querySelector('#mkw_mod_add_btn')?.addEventListener('click', () => {
        const k = container.querySelector('#mkw_mod_new_k')?.value?.trim();
        const rawV = container.querySelector('#mkw_mod_new_v')?.value ?? '';
        if (!k) return notify?.('请输入变量名');
        if (RESERVED_ROOT_KEYS.has(k) || isHiddenMetaKey(k)) {
          return notify?.(`⚠️ 变量名「${k}」为系统保留关键字，禁止添加`);
        }
        const lockOwner = findLockOwner([k]);
        if (lockOwner) return notify?.(`🔒 节点「${lockOwner}」已锁定，禁止覆写`);
        if (Object.prototype.hasOwnProperty.call(draft, k) && isObj(draft[k])) {
          return notify?.(`⚠️ 根节点「${k}」已存在对象树，禁止覆写为单值`);
        }
        const trimmedRawV = String(rawV ?? '').trim();
        const num = Number(trimmedRawV);
        const val = trimmedRawV !== '' && Number.isFinite(num) ? num : (trimmedRawV === 'true' ? true : trimmedRawV === 'false' ? false : rawV);
        draft[k] = val;
        activeRoot = k;
        notify?.(`已添加变量：${k}`);
        renderFull();
      });
    }

    function renderTreeBranch(container, node, path, diffs, queryOverride, forceExpand = false) {
      const topDoc = container?.ownerDocument || (typeof getTopWin === 'function' ? getTopWin().document : document);
      const q = (queryOverride !== undefined ? String(queryOverride) : searchQuery).trim().toLowerCase();

      function appendLeafRow(target, k, v, np) {
        const pKey = pathKey(np);
        const pLabel = np.join(' › ');
        const lockOwner = findLockOwner(np);
        const locked = Boolean(lockOwner);
        const diff = diffs.get(pKey);
        const displayStr = formatLeafDisplay(v);
        if (q && !k.toLowerCase().includes(q) && !displayStr.toLowerCase().includes(q)) return;

        const row = topDoc.createElement('div');
        row.className = `mkw-tree-leaf ${diff ? 'is-dirty' : ''}`;
        const rule = inferFieldRule(np, v);
        let inputHtml = '';
        if (rule?.kind === 'select') {
          const opts = rule.options.includes(String(v)) ? rule.options : [String(v), ...rule.options];
          inputHtml = `<select class="mkw-select mkw-leaf-ctrl" ${locked ? 'disabled' : ''}>${opts.map((o) => `<option value="${esc(o)}" ${String(v) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
        } else if (typeof v === 'boolean') {
          inputHtml = `<select class="mkw-select mkw-leaf-ctrl" data-bool="1" ${locked ? 'disabled' : ''}><option value="true" ${v ? 'selected' : ''}>开启 (true)</option><option value="false" ${!v ? 'selected' : ''}>关闭 (false)</option></select>`;
        } else if (typeof v === 'number') {
          inputHtml = rule?.kind === 'range'
            ? `<input type="range" class="mkw-range" min="${rule.min}" max="${rule.max}" step="${rule.step}" value="${v}" ${locked ? 'disabled' : ''} /><input type="number" class="mkw-input mkw-num mkw-leaf-ctrl" value="${v}" ${locked ? 'disabled' : ''} />`
            : `<input type="number" class="mkw-input mkw-num mkw-leaf-ctrl" value="${v}" ${locked ? 'disabled' : ''} />`;
        } else {
          const isLong = displayStr.length > 14 || Array.isArray(v);
          inputHtml = `<input type="text" class="mkw-input mkw-leaf-ctrl" value="${esc(displayStr)}" ${locked ? 'disabled' : ''} />${isLong ? `<button type="button" class="mkw-icon-btn mkw-expand-str" title="展开编辑长文本" ${locked ? 'disabled' : ''}>↗</button>` : ''}`;
        }

        // 手机端友好的双层/自适应行：头行(字段名 + 锁/删)，值行(全宽输入框/滑杆/数字)
        row.innerHTML = `
          <div class="mkw-leaf-head">
            <span class="mkw-leaf-key" title="${esc(pLabel)}">${esc(k)}</span>
            <div class="mkw-tree-actions">
              <button type="button" class="mkw-icon-btn mkw-lock-btn ${locked ? 'is-locked' : ''}" title="${locked ? '点击解锁' : '点击锁定'}">${locked ? '🔒' : '🔓'}</button>
              <button type="button" class="mkw-icon-btn mkw-del-btn" title="删除" ${locked ? 'disabled' : ''}>🗑️</button>
            </div>
          </div>
          <div class="mkw-leaf-val">${inputHtml}</div>
        `;
        const ctrl = row.querySelector('.mkw-leaf-ctrl');
        const range = row.querySelector('.mkw-range');
        const applyVal = (raw, isCommit = false) => {
          let nv = raw;
          if (ctrl?.dataset.bool === '1') nv = nv === 'true';
          else if (typeof v === 'number') {
            const rawStr = String(nv ?? '').trim();
            if (rawStr === '' || rawStr === '-' || rawStr === '+' || rawStr === '.' || rawStr === '-.') {
              if (isCommit && ctrl) ctrl.value = String(getAt(draft, np));
              return;
            }
            const parsedNum = Number(rawStr);
            if (!Number.isFinite(parsedNum)) {
              if (isCommit && ctrl) ctrl.value = String(getAt(draft, np));
              return;
            }
            nv = parsedNum;
            if (range) range.value = String(nv);
          } else {
            const parsedRes = parseEditedLeafValue(nv, getAt(draft, np), np);
            if (!parsedRes.ok) {
              if (isCommit) {
                notify?.(`⚠️ ${parsedRes.error}`);
                if (ctrl) ctrl.value = formatLeafDisplay(getAt(draft, np));
              }
              return;
            }
            nv = parsedRes.value;
          }
          setAt(draft, np, nv);
          const nextDiffs = updateFooterStatus();
          row.classList.toggle('is-dirty', nextDiffs.has(pKey));
        };
        if (range && ctrl) {
          range.addEventListener('input', (e) => {
            ctrl.value = e.target.value;
            setAt(draft, np, Number(e.target.value));
            const nextDiffs = updateFooterStatus();
            row.classList.toggle('is-dirty', nextDiffs.has(pKey));
          });
        }
        ctrl?.addEventListener('input', (e) => applyVal(e.target.value, false));
        ctrl?.addEventListener('change', (e) => applyVal(e.target.value, true));
        row.querySelector('.mkw-expand-str')?.addEventListener('click', () => {
          if (locked) { notify?.(`🔒 已锁定：${lockOwner}，请先解锁再编辑`); return; }
          openTextModal(np, getAt(draft, np));
        });
        row.querySelector('.mkw-lock-btn').addEventListener('click', () => {
          if (locked) {
            lockedPaths.delete(lockOwner.key);
            persistLockedPathsToStorage();
            notify?.(`🔓 已解锁：${lockOwner}`);
          } else {
            lockedPaths.add(pKey);
            persistLockedPathsToStorage();
            notify?.(`🔒 已锁定：${pLabel}`);
          }
          renderBodyOnly();
        });
        row.querySelector('.mkw-del-btn').addEventListener('click', () => {
          if (locked) { notify?.(`🔒 已锁定：${lockOwner}，请先解锁再删除`); return; }
          openDeleteConfirm(np);
        });
        target.appendChild(row);
      }

      if (!isObj(node)) {
        const rootKey = path[path.length - 1] || '';
        appendLeafRow(container, rootKey, node, path);
        return;
      }

      function build(obj, curPath, target) {
        for (const [k, v] of Object.entries(obj)) {
          const np = [...curPath, k];
          const pKey = pathKey(np);
          const pLabel = np.join(' › ');
          const isBranch = isObj(v);
          const lockOwner = findLockOwner(np);
          const locked = Boolean(lockOwner);

          if (isBranch) {
            const open = forceExpand || expandedPaths.has(pKey) || Boolean(q);
            const keyMatchesQ = Boolean(q) && k.toLowerCase().includes(q);
            const kids = open ? topDoc.createElement('div') : null;
            if (kids) {
              kids.className = 'mkw-tree-children';
              build(v, np, kids);
              if (q && kids.childElementCount === 0 && !keyMatchesQ) {
                continue;
              }
            }
            const qtyBadge = getItemCountBadge(v);
            const nodeEl = topDoc.createElement('div');
            nodeEl.className = 'mkw-tree-node';
            const row = topDoc.createElement('div');
            row.className = 'mkw-tree-row';
            // 去除 (N) 字段总数标注；若是材料/道具对象，显示 x数量
            row.innerHTML = `
              <button type="button" class="mkw-tree-toggle">${open ? '▼' : '▶'} <strong>${esc(k)}</strong>${qtyBadge ? ` <span class="mkw-qty-badge">${esc(qtyBadge)}</span>` : ''}</button>
              <div class="mkw-tree-actions">
                <button type="button" class="mkw-icon-btn mkw-lock-btn ${locked ? 'is-locked' : ''}" title="${locked ? '点击解锁' : '点击锁定'}">${locked ? '🔒' : '🔓'}</button>
                <button type="button" class="mkw-icon-btn mkw-del-btn" title="删除" ${locked ? 'disabled' : ''}>🗑️</button>
              </div>
            `;
            row.querySelector('.mkw-tree-toggle').addEventListener('click', () => {
              if (expandedPaths.has(pKey)) expandedPaths.delete(pKey);
              else expandedPaths.add(pKey);
              renderBodyOnly();
            });
            row.querySelector('.mkw-lock-btn').addEventListener('click', () => {
              if (locked) {
                lockedPaths.delete(lockOwner.key);
                persistLockedPathsToStorage();
                notify?.(`🔓 已解锁：${lockOwner}`);
              } else {
                lockedPaths.add(pKey);
                persistLockedPathsToStorage();
                notify?.(`🔒 已锁定：${pLabel}`);
              }
              renderBodyOnly();
            });
            row.querySelector('.mkw-del-btn').addEventListener('click', () => {
              if (locked) { notify?.(`🔒 已锁定：${lockOwner}，请先解锁再删除`); return; }
              openDeleteConfirm(np);
            });
            nodeEl.appendChild(row);
            if (kids) {
              nodeEl.appendChild(kids);
            }
            target.appendChild(nodeEl);
          } else {
            appendLeafRow(target, k, v, np);
          }
        }
      }

      build(node, path, container);
    }

    renderFull();
  }

  return { mount, loadFromBridge, getDraft: () => safeClone(draft), getCardProfile: () => ({ ...cardProfile }) };
})();
