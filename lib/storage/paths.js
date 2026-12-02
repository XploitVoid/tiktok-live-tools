// lib/storage/paths.js — Active storage directory resolution, byte accounting, disk status, and deletion hooks.

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_RECORDINGS_DIR,
  isSameOrSubPath,
  getSettings,
} = require('../settings');

let lastEnsuredDir = null;
let dirBytesCache = { ts: 0, bytes: 0, dir: '' };
const DIR_BYTES_CACHE_TTL_MS = 10_000;
const deletedRecordingHooks = new Set();

function onRecordingsDeleted(fn) {
  if (typeof fn === 'function') deletedRecordingHooks.add(fn);
  return () => deletedRecordingHooks.delete(fn);
}

function notifyRecordingsDeleted(names) {
  if (!Array.isArray(names) || names.length === 0) return;
  for (const hook of deletedRecordingHooks) {
    try { hook(names); } catch {}
  }
}

function resetEnsuredDir() {
  lastEnsuredDir = null;
}

function invalidateDirBytesCache() {
  dirBytesCache = { ts: 0, bytes: 0, dir: '' };
}

function ensureStorageDirs(dir) {
  if (!dir || lastEnsuredDir === dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'thumbs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'highlights'), { recursive: true });
    lastEnsuredDir = dir;
  } catch {
    // Graceful fallback if custom drive/path is temporarily disconnected
  }
}

function getRecordingsDir() {
  const configured = getSettings().recordingsDir;
  const dir = configured || DEFAULT_RECORDINGS_DIR;
  ensureStorageDirs(dir);
  return dir;
}

function getThumbsDir() {
  return path.join(getRecordingsDir(), 'thumbs');
}

function getAudioDir() {
  return path.join(getRecordingsDir(), 'audio');
}

function getClipsDir() {
  return path.join(getRecordingsDir(), 'highlights');
}

// Initialize default/configured directories at startup without crashing if disconnected
getRecordingsDir();

function sumDirBytes(dir) {
  let total = 0;
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isFile()) {
        try { total += fs.statSync(full).size; } catch {}
      } else if (d.isDirectory()) {
        total += sumDirBytes(full);
      }
    }
  } catch {}
  return total;
}

function getRecordingsDirBytes() {
  const dir = getRecordingsDir();
  const now = Date.now();
  if (dirBytesCache.ts > 0 && dirBytesCache.dir === dir && now - dirBytesCache.ts < DIR_BYTES_CACHE_TTL_MS) {
    return dirBytesCache.bytes;
  }
  const bytes = sumDirBytes(dir);
  dirBytesCache = { ts: now, bytes, dir };
  return bytes;
}

function getDiskStatus() {
  const activeDir = getRecordingsDir();
  let freeBytes = null;
  let totalBytes = null;
  let pathAccessible = false;
  try {
    if (fs.existsSync(activeDir) && fs.statSync(activeDir).isDirectory()) {
      const st = fs.statfsSync(activeDir);
      freeBytes = Number(st.bavail) * Number(st.bsize);
      totalBytes = Number(st.blocks) * Number(st.bsize);
      pathAccessible = true;
    }
  } catch {
    pathAccessible = false;
  }
  const recordingsBytes = pathAccessible ? getRecordingsDirBytes() : 0;
  const { minFreeGb, maxRecordingsGb } = getSettings();
  const minFreeBytes = minFreeGb * 1024 ** 3;
  const maxRecordingsBytes = maxRecordingsGb > 0 ? maxRecordingsGb * 1024 ** 3 : null;
  const isCustomDir = !(isSameOrSubPath(activeDir, DEFAULT_RECORDINGS_DIR) && isSameOrSubPath(DEFAULT_RECORDINGS_DIR, activeDir));
  return {
    freeBytes,
    totalBytes,
    recordingsBytes,
    minFreeBytes,
    maxRecordingsBytes,
    lowSpace: freeBytes !== null && minFreeBytes > 0 && freeBytes < minFreeBytes,
    recordingsDir: activeDir,
    defaultRecordingsDir: DEFAULT_RECORDINGS_DIR,
    isCustomDir,
    pathAccessible,
  };
}

module.exports = {
  DEFAULT_RECORDINGS_DIR,
  onRecordingsDeleted,
  notifyRecordingsDeleted,
  resetEnsuredDir,
  invalidateDirBytesCache,
  ensureStorageDirs,
  getRecordingsDir,
  getThumbsDir,
  getAudioDir,
  getClipsDir,
  sumDirBytes,
  getRecordingsDirBytes,
  getDiskStatus,
};
