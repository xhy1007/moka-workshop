// 模块装配顺序由 2.3.15 源包还原；构建时拼接单文件 IIFE
import fs from 'node:fs';
import path from 'node:path';

export const JS_MODULE_ORDER = [
  "src/constants.js",
  "src/defaultStandards.js",
  "src/core/eventBus.js",
  "src/core/tabRegistry.js",
  "src/core/sharedUtils.js",
  "src/core/chatSessionCodec.js",
  "src/core/storageConfigSync.js",
  "src/core/storagePersonaMemory.js",
  "src/core/storageArtifacts.js",
  "src/core/storageConfigStore.js",
  "src/core/storageSessions.js",
  "src/core/storageMaintenance.js",
  "src/storage.js",
  "src/core/updater.js",
  "src/core/backstageLedger.js",
  "src/core/fileLibrary.js",
  "src/core/fileSourceResolver.js",
  "src/core/studioWorkspace.js",
  "src/core/personas.js",
  "src/llmClient.js",
  "src/lorebookService.js",
  "src/cardService.js",
  "src/globalEnvService.js",
  "src/bridges/presetBridge.js",
  "src/bridges/variableBridge.js",
  "src/bridges/extensionBridge.js",
  "src/core/toolEngine.js",
  "src/core/assetEngine.js",
  "src/atlasService.js",
  "src/contextCollector.js",
  "src/patchValidator.js",
  "src/albumService.js",
  "src/modules/album/albumThumbCache.js",
  "src/albumUi.js",
  "src/modules/diag_assistant/presetManager.js",
  "src/modules/diag_assistant/varEditor.js",
  "src/modules/diag_assistant/autoDiag.js",
  "src/modules/diag_assistant/autoDiagPill.js",
  "src/modules/diag_assistant/autoDiagUi.js",
  "src/modules/diag_assistant/index.js",
  "src/modules/preset_studio/presetAi.js",
  "src/modules/preset_studio/presetStudioHelpers.js",
  "src/modules/preset_studio/presetStudioTemplates.js",
  "src/modules/preset_studio/presetStudioUi.js",
  "src/modules/studio/studioUi.js",
  "src/modules/workbench/workbenchState.js",
  "src/modules/workbench/workbenchUiHelpers.js",
  "src/modules/workbench/workbenchWorldbookUi.js",
  "src/modules/workbench/workbenchChatUi.js",
  "src/modules/workbench/workbenchChatSession.js",
  "src/modules/workbench/workbenchPanels.js",
  "src/modules/workbench/workbenchTaopiPanels.js",
  "src/modules/workbench/workbenchPresetHelpers.js",
  "src/modules/workbench/workbenchModalWindow.js",
  "src/modules/workbench/workbenchModalShell.js",
  "src/modules/workbench/workbenchVersionUi.js",
  "src/modules/workbench/workbenchTabEvents.js",
  "src/modules/workbench/workbenchDialogEvents.js",
  "src/modules/workbench/workbenchReviewEvents.js",
  "src/modules/workbench/workbenchHeaderEvents.js",
  "src/modules/workbench/workbenchWorldbookContextEvents.js",
  "src/modules/workbench/workbenchChatInputEvents.js",
  "src/modules/workbench/workbenchSettingsEvents.js",
  "src/modules/workbench/workbenchBackupCrashEvents.js",
  "src/modules/workbench/workbenchModalEvents.js",
  "src/modules/workbench/workbenchApplyFlow.js",
  "src/modules/workbench/workbenchChatFormat.js",
  "src/modules/workbench/workbenchChatMemory.js",
  "src/modules/workbench/workbenchDiagnosticsUi.js",
  "src/modules/workbench/workbenchChatPrompt.js",
  "src/modules/workbench/workbenchChatReply.js",
  "src/modules/workbench/workbenchChatHistory.js",
  "src/modules/workbench/workbenchChatRequest.js",
  "src/modules/workbench/workbenchChatFinalize.js",
  "src/modules/workbench/workbenchChatTurnLifecycle.js",
  "src/modules/workbench/workbenchPrewarm.js",
  "src/ui.js",
  "src/modules/undercurrent/undercurrentEngine.js",
  "src/entry/index.js"
];

export const CSS_FILES = ['src/styles/main.css'];

export function assembleBundle(rootDir) {
  const combinedCss = CSS_FILES.map((rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8').trim()).join('\n');
  const parts = JS_MODULE_ORDER.map((rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8'));
  const verMatch = (parts.find((p) => /const EXT_VERSION = '([^']+)'/.test(p)) || '').match(/const EXT_VERSION = '([^']+)'/);
  const extVersion = verMatch ? verMatch[1] : '0.0.0';
  return `/**
 * 幕后工坊 ${extVersion}（完全兼容旧版数据与备份）
 * 兼容：TT酒馆（安卓/iOS/桌面）与 SillyTavern 1.19+
 */
(() => {
  'use strict';
  const INLINE_CSS = ${JSON.stringify(combinedCss)};

  function injectInlineStyle() {
    try {
      const wins = [window];
      let cur = window;
      while (true) {
        try {
          if (!cur.parent || cur.parent === cur) break;
          cur = cur.parent;
          void cur.document;
          wins.push(cur);
        } catch { break; }
      }
      const rev = wins.reverse();
      const topWin = rev.find((w) => { try { return Boolean(w.document?.getElementById('chat') || w.SillyTavern?.getContext); } catch { return false; } }) || rev[0] || window;
      const topDoc = topWin.document;
      const oldStyle = topDoc.getElementById('trtp_wn_inline_style');
      if (oldStyle) oldStyle.remove();
      const st = topDoc.createElement('style');
      st.id = 'trtp_wn_inline_style';
      st.textContent = INLINE_CSS;
      topDoc.head.appendChild(st);
      for (const id of ['trtp_wn_backdrop', 'trtp_wn_toast', 'trtp_wn_ext_menu_item', 'trtp_wn_input_btn', 'trtp_wn_float_orb', 'mkw_ad_float_pill']) {
        const el = topDoc.getElementById(id);
        if (el) el.remove();
      }
    } catch {}
  }
  // 先销毁可能存在的旧实例（热启动/重挂载/双实例），避免旧 disposeWorkshop() 误删新版样式表
  try {
    let cur = window;
    const wins = [window];
    while (true) {
      try {
        if (!cur.parent || cur.parent === cur) break;
        cur = cur.parent;
        void cur.document;
        wins.push(cur);
      } catch { break; }
    }
    const rev = wins.reverse();
    const topWin = rev.find((w) => { try { return Boolean(w.document?.getElementById('chat') || w.SillyTavern?.getContext); } catch { return false; } }) || rev[0] || window;
    if (typeof topWin.__trtpWanengDispose === 'function') {
      topWin.__trtpWanengDispose();
    }
  } catch {}
  injectInlineStyle();

${parts.join('\n\n')}

})();
`;
}
