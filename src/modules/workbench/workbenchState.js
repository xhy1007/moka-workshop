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
