// lib/storage/browser.js — Local filesystem drive listing, folder browsing, and subfolder creation for recordings storage.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  APP_ROOT,
  DEFAULT_RECORDINGS_DIR,
  isSameOrSubPath,
  isBlockedSystemOrAppPath,
  validateRecordingsDirPath,
} = require('../settings');
const { getRecordingsDir } = require('./paths');

function listStorageDrives() {
  const drives = [];
  if (process.platform === 'win32') {
    for (let c = 65; c <= 90; c++) {
      const letter = String.fromCharCode(c);
      const drivePath = `${letter}:\\`;
      try {
        const st = fs.statfsSync(drivePath);
        drives.push({
          path: drivePath,
          label: `${letter}:`,
          freeBytes: Number(st.bavail) * Number(st.bsize),
          totalBytes: Number(st.blocks) * Number(st.bsize),
        });
      } catch {}
    }
  } else {
    const candidates = [{ path: '/', label: '/' }];
    const home = os.homedir();
    if (home && home !== '/') candidates.push({ path: home, label: 'Home' });
    const mountRoots = process.platform === 'darwin' ? ['/Volumes'] : ['/mnt', '/media'];
    for (const root of mountRoots) {
      try {
        for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
          if (ent.name.startsWith('.')) continue;
          if (ent.isDirectory() || ent.isSymbolicLink()) {
            const p = path.join(root, ent.name);
            candidates.push({ path: p, label: ent.name });
          }
        }
      } catch {}
    }
    const seen = new Set();
    for (const cand of candidates) {
      if (seen.has(cand.path)) continue;
      seen.add(cand.path);
      try {
        if (fs.existsSync(cand.path) && fs.statSync(cand.path).isDirectory()) {
          const st = fs.statfsSync(cand.path);
          drives.push({
            path: cand.path,
            label: cand.label,
            freeBytes: Number(st.bavail) * Number(st.bsize),
            totalBytes: Number(st.blocks) * Number(st.bsize),
          });
        }
      } catch {}
    }
  }
  return drives;
}

function browseStorageDir(rawPath = '') {
  const activeDir = getRecordingsDir();
  const drives = listStorageDrives();
  let currentPath = '';

  if (typeof rawPath !== 'string') {
    const err = new Error('invalid browse path');
    err.code = 'BAD_PATH';
    throw err;
  }
  const trimmed = rawPath.trim();
  if (trimmed) {
    if (/[\x00-\x1f\x7f]/.test(trimmed) || /^(?:\\\\|\/\/)/.test(trimmed) || /^[A-Za-z]:(?![\\/])/.test(trimmed)) {
      const err = new Error('invalid browse path');
      err.code = 'BAD_PATH';
      throw err;
    }
    if (!path.isAbsolute(trimmed)) {
      const err = new Error('browse path must be absolute');
      err.code = 'BAD_PATH';
      throw err;
    }
    const resolved = path.resolve(trimmed);
    let st;
    try {
      st = fs.statSync(resolved);
    } catch (e) {
      const err = new Error(`folder not found: ${resolved}`);
      err.code = (e && (e.code === 'EACCES' || e.code === 'EPERM')) ? e.code : 'NOT_FOUND';
      throw err;
    }
    if (!st.isDirectory()) {
      const err = new Error('path is not a directory');
      err.code = 'BAD_PATH';
      throw err;
    }
    currentPath = resolved;
  } else {
    let cur = activeDir;
    while (cur) {
      try {
        if (fs.existsSync(cur) && fs.statSync(cur).isDirectory()) {
          currentPath = cur;
          break;
        }
      } catch {}
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (!currentPath) {
      const home = os.homedir();
      if (home && fs.existsSync(home)) currentPath = home;
      else if (drives.length > 0) currentPath = drives[0].path;
      else currentPath = DEFAULT_RECORDINGS_DIR;
    }
  }

  const root = path.parse(currentPath).root;
  const parentPath = currentPath === root ? null : path.dirname(currentPath);

  const directories = [];
  const entries = fs.readdirSync(currentPath, { withFileTypes: true });
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    if (d.name.startsWith('.') || d.name.startsWith('$')) continue;
    if (d.name.toLowerCase() === 'system volume information') continue;
    directories.push({
      name: d.name,
      path: path.join(currentPath, d.name),
    });
  }
  directories.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  if (directories.length > 300) {
    directories.length = 300;
  }

  const selectCheck = validateRecordingsDirPath(currentPath);
  return {
    platform: process.platform,
    drives,
    currentPath,
    parentPath,
    canSelectCurrent: selectCheck.ok,
    selectBlockedReason: selectCheck.ok ? null : (selectCheck.reason || selectCheck.error || 'Path not allowed'),
    defaultRecordingsDir: DEFAULT_RECORDINGS_DIR,
    activeRecordingsDir: activeDir,
    directories,
  };
}

function createStorageSubdir(parentPath, folderName) {
  if (typeof parentPath !== 'string' || !parentPath.trim()) {
    const err = new Error('parentPath is required');
    err.code = 'BAD_PATH';
    throw err;
  }
  if (typeof folderName !== 'string') {
    const err = new Error('folder name is required');
    err.code = 'BAD_NAME';
    throw err;
  }

  const trimmedParent = parentPath.trim();
  if (/[\x00-\x1f\x7f]/.test(trimmedParent) || /^(?:\\\\|\/\/)/.test(trimmedParent) || /^[A-Za-z]:(?![\\/])/.test(trimmedParent) || !path.isAbsolute(trimmedParent)) {
    const err = new Error('invalid parentPath');
    err.code = 'BAD_PATH';
    throw err;
  }
  const resolvedParent = path.resolve(trimmedParent);
  let parentStat;
  try {
    parentStat = fs.statSync(resolvedParent);
  } catch (e) {
    const err = new Error('parent folder does not exist');
    err.code = (e && (e.code === 'EACCES' || e.code === 'EPERM')) ? e.code : 'BAD_PATH';
    throw err;
  }
  if (!parentStat.isDirectory()) {
    const err = new Error('parentPath is not a directory');
    err.code = 'BAD_PATH';
    throw err;
  }

  // Allow creating subfolders under drive roots, except blocked OS system folders or APP_ROOT internals
  const parentNorm = resolvedParent;
  const parentParsedRoot = path.parse(parentNorm).root;
  const isParentRoot = (process.platform === 'win32'
    ? parentNorm.toLowerCase() === parentParsedRoot.toLowerCase()
    : parentNorm === parentParsedRoot);
  if (!isParentRoot) {
    const parentBlocked = isBlockedSystemOrAppPath(resolvedParent);
    if (parentBlocked.blocked) {
      const err = new Error(parentBlocked.reason || 'cannot create folder inside blocked path');
      err.code = 'BAD_PATH';
      throw err;
    }
  } else if (isSameOrSubPath(resolvedParent, APP_ROOT) && !isSameOrSubPath(DEFAULT_RECORDINGS_DIR, resolvedParent)) {
    // Drive root is fine; only block if parent somehow is APP_ROOT ancestor that isn't drive root
  }

  const trimmedName = folderName.trim();
  if (
    !trimmedName ||
    trimmedName.length > 100 ||
    trimmedName === '.' ||
    trimmedName === '..' ||
    trimmedName.startsWith('.') ||
    /[. ]$/.test(trimmedName) ||
    /[\/\\\x00-\x1f\x7f<>:"|?*]/.test(trimmedName) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(trimmedName)
  ) {
    const err = new Error('invalid folder name');
    err.code = 'BAD_NAME';
    throw err;
  }

  const targetPath = path.join(resolvedParent, trimmedName);
  const targetCheck = validateRecordingsDirPath(targetPath);
  if (!targetCheck.ok) {
    const err = new Error(targetCheck.reason || targetCheck.error || 'folder path not allowed');
    err.code = 'BAD_PATH';
    throw err;
  }

  if (fs.existsSync(targetPath)) {
    const err = new Error('folder already exists');
    err.code = 'ALREADY_EXISTS';
    throw err;
  }

  fs.mkdirSync(targetPath);
  return {
    ok: true,
    path: targetPath,
    name: trimmedName,
  };
}

module.exports = {
  listStorageDrives,
  browseStorageDir,
  createStorageSubdir,
};
