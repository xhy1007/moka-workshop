// ===== src/modules/workbench/workbenchState.js =====
// 策划页共享模块级状态（重构批次4自 workbench/ui.js 拆出；仍位于同一外层 IIFE 作用域）

let cfg = loadConfig();
let idbCfgHydrated = false;
let chatHistory = []; // [{ role, content, attachments?, archivedInSummary?, parsedOps?, appliedSnapshot?, targetBook?, isError? }]
let chatSummary = '';
let pendingAttachments = [];
let activeChatCardKey = '';
let chatSessionLoaded = false;
let chatSaveTimer = null;
let _lastPersistedWbChatSig = '';

let wbChatClearSeq = 0;
let _resetWbClearConfirmFn = null;
let _diagRefreshPending = true;

function isWbWaitingPlaceholder(msg) {
  if (!msg || msg.role !== 'assistant') return false;
  if (msg._streamReqId) return true;
  const c = String(msg.content || '');
  return c === '正在接收回复...' || c === '正在回复…' || c.startsWith('⏳ 正在整理角色卡与世界书');
}

let editingUserMsgIdx = -1;
let currentAbortCtrl = null;
let chatTurnSending = false;
let pendingReview = null; // { msgIdx, summary, ops, targetBook }
let pendingOriginApplyAction = null;
let taopiAbortCtrl = null;
let taopiPendingResult = null; // { targetBook, ops, summary }
const taopiPendingByCard = new Map();
let taopiAppliedSnap = null;

let taopiAdoptSnap = null;   // { snapId, targetBook, count }
const autoSealedAvatars = new Set();
const autoSealingAvatars = new Set();

let autoCompressingMem = false;
let chatMemCompressCooldownUntil = 0;
let workbenchSlimbarObserver = null;
let wbToolsDrawerOpen = false;
let wbToolConfirmStep = 0;
const wbToolsDrawerFoldState = { tools_rec: true, tools_opt: false };
