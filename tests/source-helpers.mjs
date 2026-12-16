// 重构后的 UI 源文件聚合读取（静态回归测试按原单 UI 语义读取拆分后的全部模块）
import fs from 'node:fs';
import path from 'node:path';

export const PRESET_UI_FILES = ['presetStudioHelpers.js', 'presetStudioTemplates.js', 'presetStudioUi.js'];
export const WORKBENCH_UI_FILES = [
  'workbenchState.js',
  'workbenchUiHelpers.js',
  'workbenchWorldbookUi.js',
  'workbenchChatUi.js',
  'workbenchChatSession.js',
  'workbenchPanels.js',
  'workbenchTaopiPanels.js',
  'workbenchPresetHelpers.js',
  'workbenchModalWindow.js',
  'workbenchModalShell.js',
  'workbenchVersionUi.js',
  'workbenchTabEvents.js',
  'workbenchDialogEvents.js',
  'workbenchReviewEvents.js',
  'workbenchHeaderEvents.js',
  'workbenchWorldbookContextEvents.js',
  'workbenchChatInputEvents.js',
  'workbenchSettingsEvents.js',
  'workbenchBackupCrashEvents.js',
  'workbenchModalEvents.js',
  'workbenchApplyFlow.js',
  'workbenchChatFormat.js',
  'workbenchChatMemory.js',
  'workbenchDiagnosticsUi.js',
  'workbenchChatPrompt.js',
  'workbenchChatReply.js',
  'workbenchChatHistory.js',
  'workbenchChatRequest.js',
  'workbenchChatFinalize.js',
  'workbenchChatTurnLifecycle.js',
  'ui.js',
];

export const ALBUM_UI_FILES = ['albumThumbCache.js', 'albumUi.js'];
export function readAlbumUiSource(root = process.cwd()) {
  return ALBUM_UI_FILES
    .map((f) => fs.readFileSync(path.join(root, 'src/modules/album', f), 'utf8'))
    .join('\n');
}

export const STORAGE_FILES = ['storageConfigSync.js', 'storagePersonaMemory.js', 'storageArtifacts.js', 'storageConfigStore.js', 'storageSessions.js', 'storageMaintenance.js', 'storage.js'];
export function readStorageSource(root = process.cwd()) {
  return STORAGE_FILES
    .map((f) => fs.readFileSync(path.join(root, 'src/core', f), 'utf8'))
    .join('\n');
}

export function readPresetUiSource(root = process.cwd()) {
  return PRESET_UI_FILES
    .map((f) => fs.readFileSync(path.join(root, 'src/modules/preset_studio', f), 'utf8'))
    .join('\n');
}

export function readWorkbenchUiSource(root = process.cwd()) {
  return WORKBENCH_UI_FILES
    .map((f) => fs.readFileSync(path.join(root, 'src/modules/workbench', f), 'utf8'))
    .join('\n');
}

export function readUiSource(root, rel) {
  if (rel === 'src/modules/workbench/ui.js') return readWorkbenchUiSource(root);
  if (rel === 'src/modules/preset_studio/presetStudioUi.js') return readPresetUiSource(root);
  return fs.readFileSync(path.join(root, rel), 'utf8');
}
