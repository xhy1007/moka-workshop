// ===== src/core/studioWorkspace.js =====
/**
 * 实时工作室数据层（v2.3.6）
 * - 项目 / 交接 Brief / 结构化工作记录 / 部门收件箱
 * - localStorage 即时持久化 + IndexedDB kv_config 镜像；按角色卡::聊天隔离
 * - 事件通过 MKW_EventBus 广播，0 轮询；兼容并镜像旧 MKW_BackstageLedger
 */
const MKW_StudioWorkspace = (function () {
  const LS_KEY = 'mkw_studio_workspace_v1';
  const IDB_KEY = 'mkw_studio_workspace_v1';
  const MAX_LOGS = 300;
  const MAX_BRIEFS = 120;
  const DEPT_NAMES = { preset: '统筹', chat: '策划', diag: '质检', ops: '运维', taopi: '选角', album: '图库' };
  const DEPT_ALIASES = [
    { dept: 'preset', re: /统筹|总编|小橘|微姐/ },
    { dept: 'chat', re: /策划|剧本|阿辞/ },
    { dept: 'diag', re: /质检|测试|诊断/ },
  ];
  let stateCache = null;
  let currentWorkspaceKey = '__global__';
  let saveTimer = null;

  function nowTs() { return Date.now(); }
  function makeId(prefix = 'st') { return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7); }
  function normWorkspaceKey(raw) {
    const s = String(raw || '').trim();
    return s || '__global__';
  }
  function getCardKey() {
    try {
      if (typeof getCurrentCharacterKeyFast === 'function') return String(getCurrentCharacterKeyFast() || '');
      if (typeof getCurrentCharInfo === 'function') return String(getCurrentCharInfo()?.avatar || getCurrentCharInfo()?.name || '');
    } catch {}
    return '';
  }
  function getChatStamp() {
    try {
      const ctx = typeof getSTContext === 'function' ? getSTContext() : null;
      const chat = Array.isArray(ctx?.chat) ? ctx.chat : (getTopWin()?.SillyTavern?.getContext?.()?.chat || []);
      const first = chat[0]?.send_date || chat[0]?.ts || '';
      const last = chat.length > 0 ? (chat[chat.length - 1]?.send_date || chat[chat.length - 1]?.ts || chat.length) : 'empty';
      return String(first) + '|' + String(last);
    } catch {}
    return 'chat';
  }
  function computeWorkspaceKey() {
    const ck = getCardKey();
    if (!ck) return '__global__';
    let stamp = getChatStamp();
    try {
      if (typeof _mkwFastStrHash === 'function') stamp = _mkwFastStrHash(stamp);
      else stamp = String(stamp).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    } catch {}
    return ck + '::' + stamp;
  }
  function getWorkspaceKey() {
    const next = computeWorkspaceKey();
    if (next !== currentWorkspaceKey) {
      currentWorkspaceKey = next;
      stateCache = null;
    }
    return currentWorkspaceKey;
  }

  function emptyState() {
    return {
      version: 2,
      updatedAt: 0,
      projects: {},
      briefs: {},
      logs: [],
      inbox: {},
    };
  }
  function normalizeState(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      version: 2,
      updatedAt: Number(s.updatedAt) || 0,
      projects: s.projects && typeof s.projects === 'object' && !Array.isArray(s.projects) ? s.projects : {},
      briefs: s.briefs && typeof s.briefs === 'object' && !Array.isArray(s.briefs) ? s.briefs : {},
      logs: Array.isArray(s.logs) ? s.logs.filter((x) => x && typeof x === 'object') : [],
      inbox: s.inbox && typeof s.inbox === 'object' && !Array.isArray(s.inbox) ? s.inbox : {},
    };
  }
  function readLocalAll() {
    try {
      const raw = getTopWin()?.localStorage?.getItem(LS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
      try { if (typeof storageWarning === 'function') storageWarning('studioReadLocal', err); } catch {}
      return {};
    }
  }
  function writeLocalAll(allObj) {
    try {
      getTopWin()?.localStorage?.setItem(LS_KEY, JSON.stringify(allObj));
      return true;
    } catch (err) {
      try { if (typeof storageWarning === 'function') storageWarning('studioWriteLocal', err); } catch {}
      return false;
    }
  }
  function loadState() {
    const wk = getWorkspaceKey();
    if (stateCache && stateCache.__wk === wk) return stateCache;
    const all = readLocalAll();
    const state = normalizeState(all[wk]);
    state.__wk = wk;
    stateCache = state;
    return state;
  }
  function schedulePersist() {
    const st = loadState();
    st.updatedAt = nowTs();
    try {
      const all = readLocalAll();
      all[st.__wk] = { ...st };
      delete all[st.__wk].__wk;
      writeLocalAll(all);
    } catch {}
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        if (typeof openLocalDB === 'function') {
          const wk = st.__wk;
          const clean = { ...st };
          delete clean.__wk;
          Promise.resolve(openLocalDB()).then((db) => {
            const tx = db.transaction('kv_config', 'readwrite');
            tx.objectStore('kv_config').put({ key: IDB_KEY + '::' + wk, value: clean });
          }).catch(() => {});
        }
      } catch {}
    }, 60);
  }
  function emit(type, payload) {
    try { if (typeof MKW_EventBus !== 'undefined') MKW_EventBus.emit(type, payload); } catch {}
  }
  function deptLabel(dept) { return DEPT_NAMES[dept] || String(dept || '工坊'); }
  function ensureProject(wk, patch = {}) {
    const st = loadState();
    const now = nowTs();
    const id = String(patch.id || 'proj_' + (patch.ownerDept || 'shared'));
    let proj = st.projects[id];
    if (!proj) {
      proj = {
        id, workspaceKey: wk, cardKey: getCardKey(), chatId: getChatStamp(),
        title: String(patch.title || '当前协作项目'), goal: String(patch.goal || ''),
        status: 'active', ownerDept: String(patch.ownerDept || 'shared'), participants: [],
        targets: [], summary: '', constraints: [], doNotTouch: [], decisions: [], nextSteps: [], artifacts: [],
        createdAt: now, updatedAt: now, lastActivityAt: now,
      };
      st.projects[id] = proj;
    }
    if (patch.title) proj.title = String(patch.title);
    if (patch.goal) proj.goal = String(patch.goal);
    if (patch.status) proj.status = String(patch.status);
    if (patch.ownerDept) proj.ownerDept = String(patch.ownerDept);
    if (Array.isArray(patch.targets)) proj.targets = patch.targets.slice(0, 40);
    if (String(patch.summary || '').trim()) proj.summary = String(patch.summary).slice(0, 100000);
    if (Array.isArray(patch.participants)) proj.participants = Array.from(new Set(patch.participants.map(String)));
    proj.updatedAt = now; proj.lastActivityAt = now;
    schedulePersist();
    emit('studio:project-updated', { project: proj, workspaceKey: wk });
    return proj;
  }
  function listProjects() {
    const st = loadState();
    return Object.values(st.projects).sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
  }
  function getProject(id) { return loadState().projects[String(id || '')] || null; }
  function pickDeptFromText(text) {
    const s = String(text || '');
    for (const a of DEPT_ALIASES) if (a.re.test(s)) return a.dept;
    return '';
  }
  function createBrief(opts = {}) {
    const wk = getWorkspaceKey();
    const st = loadState();
    const now = nowTs();
    const fromDept = String(opts.fromDept || 'chat');
    const toDept = String(opts.toDept || (fromDept === 'preset' ? 'chat' : 'preset'));
    const project = ensureProject(wk, {
      ownerDept: fromDept,
      title: String(opts.title || (opts.goal || '协作同步').slice(0, 36)),
      goal: String(opts.goal || opts.userIntent || ''),
      summary: String(opts.planText || opts.summary || '').slice(0, 100000),
      targets: Array.isArray(opts.targets) ? opts.targets : [],
    });
    const id = makeId('brief');
    const brief = {
      id, projectId: project.id, workspaceKey: wk,
      title: String(opts.title || '协作同步'),
      goal: String(opts.goal || opts.userIntent || ''),
      fromDept, fromActor: String(opts.fromActor || ''),
      toDept, objectScope: String(opts.objectScope || ''),
      targets: Array.isArray(opts.targets) ? opts.targets.slice(0, 40) : [],
      context: {
        userIntent: String(opts.userIntent || ''),
        background: String(opts.background || ''),
        planText: String(opts.planText || ''),
        findings: String(opts.findings || ''),
        decisions: Array.isArray(opts.decisions) ? opts.decisions : [],
        completed: Array.isArray(opts.completed) ? opts.completed : [],
        pending: Array.isArray(opts.pending) ? opts.pending : [],
        constraints: Array.isArray(opts.constraints) ? opts.constraints : [],
        doNotTouch: Array.isArray(opts.doNotTouch) ? opts.doNotTouch : [],
        evidenceRefs: Array.isArray(opts.evidenceRefs) ? opts.evidenceRefs : [],
      },
      status: 'pending',
      ack: null,
      replies: [],
      sourceMessageRefs: Array.isArray(opts.sourceMessageRefs) ? opts.sourceMessageRefs : [],
      createdAt: now, updatedAt: now,
    };
    st.briefs[id] = brief;
    const ids = Object.values(st.briefs).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((b) => b.id);
    if (ids.length > MAX_BRIEFS) {
      for (const dropId of ids.slice(MAX_BRIEFS)) delete st.briefs[dropId];
    }
    const inbox = st.inbox[toDept] || { unreadBriefIds: [], activeProjectId: project.id, lastSeenAt: 0 };
    if (!inbox.unreadBriefIds.includes(id)) inbox.unreadBriefIds.push(id);
    inbox.activeProjectId = project.id;
    st.inbox[toDept] = inbox;
    schedulePersist();
    emit('studio:brief-created', { brief, workspaceKey: wk });
    emit('studio:unread-changed', { dept: toDept, count: inbox.unreadBriefIds.length, workspaceKey: wk });
    try { if (typeof MKW_BackstageLedger !== 'undefined') MKW_BackstageLedger.record({ dept: fromDept, actor: opts.fromActor || '', summary: '同步给' + deptLabel(toDept) + '：' + brief.title, kind: 'studio_brief' }); } catch {}
    addLog({ dept: fromDept, actor: opts.fromActor || '', kind: 'brief', projectId: project.id, targets: brief.targets, summary: '同步给' + deptLabel(toDept) + '：' + brief.title, detail: brief.goal || brief.context.planText.slice(0, 240), status: 'created' });
    return brief;
  }
  function getBrief(id) { return loadState().briefs[String(id || '')] || null; }
  function listBriefs(opts = {}) {
    const st = loadState();
    let list = Object.values(st.briefs);
    if (opts.dept) list = list.filter((b) => b.toDept === opts.dept || b.fromDept === opts.dept);
    if (opts.direction === 'in' && opts.dept) list = list.filter((b) => b.toDept === opts.dept);
    if (opts.direction === 'out' && opts.dept) list = list.filter((b) => b.fromDept === opts.dept);
    if (opts.status) list = list.filter((b) => b.status === opts.status);
    return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  function markBriefSeen(id, dept) {
    const st = loadState();
    const b = st.briefs[String(id || '')];
    if (!b) return null;
    if (b.status === 'pending') b.status = 'seen';
    b.updatedAt = nowTs();
    const targetDept = String(dept || b.toDept || '');
    const inbox = st.inbox[targetDept] || { unreadBriefIds: [], activeProjectId: b.projectId, lastSeenAt: 0 };
    inbox.unreadBriefIds = inbox.unreadBriefIds.filter((x) => x !== b.id);
    inbox.lastSeenAt = nowTs();
    st.inbox[targetDept] = inbox;
    schedulePersist();
    emit('studio:brief-updated', { brief: b, workspaceKey: st.__wk });
    emit('studio:unread-changed', { dept: targetDept, count: inbox.unreadBriefIds.length, workspaceKey: st.__wk });
    return b;
  }
  function ackBrief(id, opts = {}) {
    const st = loadState();
    const b = st.briefs[String(id || '')];
    if (!b) return null;
    const status = String(opts.status || (opts.understood === false ? 'need_info' : 'acknowledged'));
    b.ack = {
      at: nowTs(), byDept: String(opts.dept || b.toDept || ''), byActor: String(opts.actor || ''),
      understood: opts.understood !== false,
      understandingText: String(opts.understandingText || ''),
      questions: Array.isArray(opts.questions) ? opts.questions : [],
    };
    b.status = status;
    b.updatedAt = nowTs();
    const inbox = st.inbox[String(opts.dept || b.toDept || '')] || { unreadBriefIds: [], activeProjectId: b.projectId, lastSeenAt: 0 };
    inbox.unreadBriefIds = inbox.unreadBriefIds.filter((x) => x !== b.id);
    inbox.lastSeenAt = nowTs();
    st.inbox[String(opts.dept || b.toDept || '')] = inbox;
    schedulePersist();
    emit('studio:brief-ack', { brief: b, workspaceKey: st.__wk });
    emit('studio:brief-updated', { brief: b, workspaceKey: st.__wk });
    emit('studio:unread-changed', { dept: String(opts.dept || b.toDept || ''), count: inbox.unreadBriefIds.length, workspaceKey: st.__wk });
    addLog({ dept: opts.dept || b.toDept, actor: opts.actor || '', kind: 'ack', projectId: b.projectId, targets: b.targets, summary: '确认理解：' + b.title, detail: b.ack.understandingText || b.ack.questions.join('；'), status });
    return b;
  }
  function addLog(opts = {}) {
    const wk = getWorkspaceKey();
    const st = loadState();
    const log = {
      id: makeId('log'), ts: nowTs(), workspaceKey: wk,
      projectId: String(opts.projectId || ''),
      dept: String(opts.dept || ''),
      actor: String(opts.actor || ''),
      kind: String(opts.kind || 'note'),
      targets: Array.isArray(opts.targets) ? opts.targets.slice(0, 40) : [],
      summary: String(opts.summary || '').slice(0, 300),
      detail: String(opts.detail || '').slice(0, 2000),
      snapshotId: String(opts.snapshotId || ''),
      messageRef: String(opts.messageRef || ''),
      status: String(opts.status || 'done'),
    };
    st.logs.push(log);
    if (st.logs.length > MAX_LOGS) st.logs = st.logs.slice(-MAX_LOGS);
    schedulePersist();
    emit('studio:log-added', { log, workspaceKey: wk });
    try { if (typeof MKW_BackstageLedger !== 'undefined' && opts.kind !== 'brief') MKW_BackstageLedger.record({ dept: log.dept, actor: log.actor, summary: log.summary, kind: log.kind }); } catch {}
    return log;
  }
  function listLogs(opts = {}) {
    const st = loadState();
    let list = st.logs.slice();
    if (opts.dept) list = list.filter((l) => l.dept === opts.dept);
    if (opts.projectId) list = list.filter((l) => l.projectId === String(opts.projectId));
    if (opts.kind) list = list.filter((l) => l.kind === String(opts.kind));
    const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
    return list.slice(-limit).reverse();
  }
  function getInbox(dept) {
    const st = loadState();
    const key = String(dept || '');
    const inbox = st.inbox[key] || { unreadBriefIds: [], activeProjectId: '', lastSeenAt: 0 };
    return { ...inbox, unreadBriefIds: inbox.unreadBriefIds.slice() };
  }
  function getUnreadCount(dept) { return getInbox(dept).unreadBriefIds.length; }
  function markInboxSeen(dept) {
    const st = loadState();
    const key = String(dept || '');
    const inbox = st.inbox[key] || { unreadBriefIds: [], activeProjectId: '', lastSeenAt: 0 };
    inbox.unreadBriefIds = [];
    inbox.lastSeenAt = nowTs();
    st.inbox[key] = inbox;
    schedulePersist();
    emit('studio:unread-changed', { dept: key, count: 0, workspaceKey: st.__wk });
  }
  function markProjectStatus(id, status) {
    const proj = getProject(id);
    if (!proj) return null;
    proj.status = String(status || 'active');
    proj.updatedAt = nowTs();
    schedulePersist();
    emit('studio:project-updated', { project: proj, workspaceKey: getWorkspaceKey() });
    return proj;
  }
  function detectSyncIntent(text) {
    const s = String(text || '').trim();
    if (!s || s.length > 180) return null;
    if (!/(同步|交接|对齐|共享|发一下|发给|转给|转交|给.*看看|让.*看看)/.test(s)) return null;
    if (!/(方案|工作记录|进展|计划|记录|进度|交接)/.test(s)) return null;
    const toDept = pickDeptFromText(s);
    if (!toDept) return null;
    return { toDept };
  }
  function extractLatestPlan(history, maxChars = 100000) {
    const arr = Array.isArray(history) ? history : [];
    const picked = [];
    for (let i = arr.length - 1; i >= 0 && picked.length < 4; i--) {
      const m = arr[i];
      if (!m || !m.content) continue;
      picked.unshift(String(m.role || '') + ': ' + String(m.content));
    }
    return picked.join('\n\n').slice(-maxChars);
  }
  function createBriefFromHistory({ text, fromDept, fromActor, toDept, history, title }) {
    const planText = extractLatestPlan(history);
    const intent = String(text || '').trim();
    const cleanTitle = String(title || '').trim() || (intent ? intent.slice(0, 36) : '同步近期方案');
    return createBrief({
      fromDept, fromActor, toDept,
      title: cleanTitle,
      goal: intent || '同步近期方案与工作记录',
      userIntent: intent,
      planText,
      background: planText,
      summary: planText,
      sourceMessageRefs: [],
    });
  }
  function handleSyncIntent(text, opts = {}) {
    const hit = detectSyncIntent(text);
    if (!hit) return null;
    const fromDept = String(opts.fromDept || 'chat');
    if (hit.toDept === fromDept) return null;
    const brief = createBriefFromHistory({ text, fromDept, fromActor: opts.fromActor || '', toDept: hit.toDept, history: opts.history || [], title: opts.title || '' });
    return { brief, toDept: hit.toDept };
  }
  const PROMPT_INJECTABLE_BRIEF_STATUSES = ['pending', 'seen', 'in_progress', 'need_info'];
  const PROMPT_BRIEF_LIMIT = 4;
  const PROMPT_LOG_DEFAULT_LIMIT = 6;
  function isValidDept(dept) {
    const s = String(dept || '').trim();
    return !!s && Object.prototype.hasOwnProperty.call(DEPT_NAMES, s);
  }
  function clampPromptLogLimit(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return PROMPT_LOG_DEFAULT_LIMIT;
    return Math.max(1, Math.min(200, Math.floor(n)));
  }
  function getPromptBriefs(dept) {
    return listBriefs({ dept, direction: 'in' })
      .filter((b) => b && PROMPT_INJECTABLE_BRIEF_STATUSES.includes(b.status))
      .slice(0, PROMPT_BRIEF_LIMIT);
  }
  function getPromptLogs(dept, limit) {
    const st = loadState();
    const deptKey = String(dept || '');
    const lim = clampPromptLogLimit(limit);
    const list = st.logs.filter((l) => l && typeof l === 'object'
      && l.dept === deptKey
      && !!l.summary
      && !l.consumedAt);
    return list.slice(-lim).reverse();
  }
  function getPromptContextIds(dept, opts = {}) {
    const wk = getWorkspaceKey();
    const deptKey = String(dept || '');
    const briefIds = getPromptBriefs(deptKey).map((b) => b.id);
    const logIds = getPromptLogs(deptKey, opts && opts.limit).map((l) => l.id);
    return { workspaceKey: wk, dept: deptKey, briefIds, logIds };
  }
  function consumePromptContext(context) {
    const ctx = context && typeof context === 'object' ? context : null;
    if (!ctx) return { ok: false, briefCount: 0, logCount: 0, reason: 'INVALID_CONTEXT' };
    const wk = getWorkspaceKey();
    if (String(ctx.workspaceKey || '') !== wk) {
      return { ok: false, briefCount: 0, logCount: 0, reason: 'WORKSPACE_MISMATCH' };
    }
    const deptKey = String(ctx.dept || '').trim();
    if (!isValidDept(deptKey)) {
      return { ok: false, briefCount: 0, logCount: 0, reason: 'INVALID_DEPT' };
    }
    const st = loadState();
    const now = nowTs();
    const briefIdSet = new Set(Array.isArray(ctx.briefIds) ? ctx.briefIds.map((x) => String(x || '')) : []);
    const logIdSet = new Set(Array.isArray(ctx.logIds) ? ctx.logIds.map((x) => String(x || '')) : []);
    let briefCount = 0;
    const updatedBriefs = [];
    for (const id of briefIdSet) {
      if (!id) continue;
      const b = st.briefs[id];
      if (!b) continue;
      if (b.workspaceKey && b.workspaceKey !== wk) continue;
      if (String(b.toDept || '') !== deptKey) continue;
      if (!PROMPT_INJECTABLE_BRIEF_STATUSES.includes(b.status)) continue;
      b.status = 'done';
      b.autoConsumedAt = now;
      b.updatedAt = now;
      updatedBriefs.push(b);
      briefCount++;
    }
    let unreadChanged = false;
    if (briefCount > 0) {
      const inbox = st.inbox[deptKey];
      if (inbox && Array.isArray(inbox.unreadBriefIds) && inbox.unreadBriefIds.length > 0) {
        const before = inbox.unreadBriefIds.length;
        inbox.unreadBriefIds = inbox.unreadBriefIds.filter((id) => !updatedBriefs.some((b) => b.id === id));
        if (inbox.unreadBriefIds.length !== before) unreadChanged = true;
      }
    }
    let logCount = 0;
    for (const id of logIdSet) {
      if (!id) continue;
      const log = st.logs.find((l) => l && l.id === id);
      if (!log) continue;
      if (log.workspaceKey && log.workspaceKey !== wk) continue;
      if (String(log.dept || '') !== deptKey) continue;
      if (log.consumedAt) continue;
      log.consumedAt = now;
      logCount++;
    }
    if (briefCount > 0 || logCount > 0) {
      schedulePersist();
      for (const b of updatedBriefs) emit('studio:brief-updated', { brief: b, workspaceKey: wk });
      if (unreadChanged) {
        const inbox = st.inbox[deptKey];
        emit('studio:unread-changed', { dept: deptKey, count: inbox.unreadBriefIds.length, workspaceKey: wk });
      }
    }
    return { ok: true, briefCount, logCount };
  }
  function formatBriefsForPrompt(dept) {
    const list = getPromptBriefs(dept);
    if (list.length === 0) return '';
    const blocks = list.map((b) => {
      const c = b.context || {};
      const lines = [];
      lines.push('交接编号=' + b.id + ' 来源=' + deptLabel(b.fromDept) + ' 状态=' + b.status);
      lines.push('标题：' + b.title);
      if (b.goal) lines.push('目标：' + b.goal);
      if (c.planText) lines.push('方案/背景（节选）：' + String(c.planText).slice(0, 900));
      if (b.targets?.length) lines.push('对象：' + b.targets.map((t) => (t.scope || '') + '/' + (t.kind || '') + '/' + (t.name || t.id || '')).join('；'));
      if (c.constraints?.length) lines.push('约束：' + c.constraints.join('；'));
      if (c.doNotTouch?.length) lines.push('禁改：' + c.doNotTouch.join('；'));
      return lines.join('\n');
    }).join('\n---\n');
    return '【同事交接简报（内部参考，仅作自然接话与办事依据，不要向玩家提及这些内部名词或格式）】\n先简短复述你理解到的目标/对象/约束（确认理解），再开始动手；信息不足先提问。完整内容可用 read_studio_brief 读取。\n' + blocks + '\n【/同事交接简报】';
  }
  function formatLogsForPrompt(dept, limit = PROMPT_LOG_DEFAULT_LIMIT) {
    const logs = getPromptLogs(dept, limit);
    if (logs.length === 0) return '';
    const lines = logs.map((l) => '-' + (l.kind || 'note') + '：' + l.summary).join('\n');
    return '【近期同事协作记录（内部参考，不要向玩家提及）】\n' + lines + '\n【/近期同事协作记录】';
  }
  function readBriefForTool(id) {
    const b = getBrief(id);
    if (!b) return null;
    return { id: b.id, title: b.title, goal: b.goal, fromDept: b.fromDept, toDept: b.toDept, status: b.status, ack: b.ack, context: b.context, targets: b.targets };
  }
  function init() {
    currentWorkspaceKey = computeWorkspaceKey();
    try {
      if (typeof openLocalDB === 'function') {
        Promise.resolve(openLocalDB()).then((db) => {
          try {
            const tx = db.transaction('kv_config', 'readonly');
            const req = tx.objectStore('kv_config').get(IDB_KEY + '::' + currentWorkspaceKey);
            req.onsuccess = () => {
              const rec = req.result;
              if (!rec || !rec.value) return;
              const local = loadState();
              if ((Number(rec.value.updatedAt) || 0) >= (Number(local.updatedAt) || 0)) {
                stateCache = normalizeState(rec.value);
                stateCache.__wk = currentWorkspaceKey;
                const all = readLocalAll();
                all[currentWorkspaceKey] = { ...stateCache };
                delete all[currentWorkspaceKey].__wk;
                writeLocalAll(all);
                emit('studio:brief-updated', { workspaceKey: currentWorkspaceKey });
              }
            };
          } catch {}
        }).catch(() => {});
      }
    } catch {}
    emit('studio:project-updated', { project: null, workspaceKey: currentWorkspaceKey });
    return true;
  }
  function clear() {
    const wk = getWorkspaceKey();
    const all = readLocalAll();
    delete all[wk];
    writeLocalAll(all);
    stateCache = null;
    try {
      if (typeof openLocalDB === 'function') {
        Promise.resolve(openLocalDB()).then((db) => {
          const tx = db.transaction('kv_config', 'readwrite');
          tx.objectStore('kv_config').delete(IDB_KEY + '::' + wk);
        }).catch(() => {});
      }
    } catch {}
    emit('studio:unread-changed', { dept: '', count: 0, workspaceKey: wk });
    return true;
  }
  function dispose() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    stateCache = null;
  }
  return {
    init, dispose, clear,
    getWorkspaceKey, computeWorkspaceKey, resetWorkspaceCache() { stateCache = null; currentWorkspaceKey = computeWorkspaceKey(); },
    ensureProject, listProjects, getProject, markProjectStatus,
    createBrief, createBriefFromHistory, getBrief, listBriefs, markBriefSeen, ackBrief,
    addLog, listLogs, getInbox, getUnreadCount, markInboxSeen,
    detectSyncIntent, handleSyncIntent, formatBriefsForPrompt, formatLogsForPrompt,
    getPromptContextIds, consumePromptContext,
    readBriefForTool, deptLabel,
  };
})();
