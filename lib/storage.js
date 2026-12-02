// lib/storage.js — Backward-compatible facade over modular storage helpers (paths, browser, catalog, media-ops).

const { onSettingsChange } = require('./settings');
const paths = require('./storage/paths');
const browser = require('./storage/browser');
const catalog = require('./storage/catalog');
const mediaOps = require('./storage/media-ops');

let prevObservedRecDir = paths.getRecordingsDir();
onSettingsChange((next) => {
  const nextDir = next?.recordingsDir || paths.DEFAULT_RECORDINGS_DIR;
  if (nextDir !== prevObservedRecDir) {
    prevObservedRecDir = nextDir;
    paths.resetEnsuredDir();
    paths.invalidateDirBytesCache();
    mediaOps.clearFailedProbes();
  }
});

module.exports = {
  DEFAULT_RECORDINGS_DIR: paths.DEFAULT_RECORDINGS_DIR,
  getRecordingsDir: paths.getRecordingsDir,
  getThumbsDir: paths.getThumbsDir,
  getAudioDir: paths.getAudioDir,
  getClipsDir: paths.getClipsDir,
  listStorageDrives: browser.listStorageDrives,
  browseStorageDir: browser.browseStorageDir,
  createStorageSubdir: browser.createStorageSubdir,
  getDiskStatus: paths.getDiskStatus,
  listRecordingFiles: catalog.listRecordingFiles,
  deleteRecordingBundle: catalog.deleteRecordingBundle,
  enforceRetention: catalog.enforceRetention,
  readMeta: catalog.readMeta,
  updateRecordingMeta: catalog.updateRecordingMeta,
  ensureThumbnailAndMeta: mediaOps.ensureThumbnailAndMeta,
  isMediaProbeCoolingDown: mediaOps.isMediaProbeCoolingDown,
  invalidateDirBytesCache: paths.invalidateDirBytesCache,
  extractAudio: mediaOps.extractAudio,
  compressRecording: mediaOps.compressRecording,
  remuxFaststart: mediaOps.remuxFaststart,
  remuxTsToMp4: mediaOps.remuxTsToMp4,
  recoverOrphanedTsFiles: mediaOps.recoverOrphanedTsFiles,
  mergeRecordingParts: mediaOps.mergeRecordingParts,
  shutdownMediaProcs: mediaOps.shutdownMediaProcs,
  acquireHeavyMediaSlot: mediaOps.acquireHeavyMediaSlot,
  releaseHeavyMediaSlot: mediaOps.releaseHeavyMediaSlot,
  onRecordingsDeleted: paths.onRecordingsDeleted,
};

Object.defineProperties(module.exports, {
  RECORDINGS_DIR: { enumerable: true, get: paths.getRecordingsDir },
  THUMBS_DIR: { enumerable: true, get: paths.getThumbsDir },
  AUDIO_DIR: { enumerable: true, get: paths.getAudioDir },
  CLIPS_DIR: { enumerable: true, get: paths.getClipsDir },
});
