// lib/storage/catalog.js — Recording catalog listing, bundle deletion, retention enforcement, and sidecar metadata.

const fs = require('fs');
const path = require('path');
const {
  assertPathInsideRealDir,
  resolveRecordingPath,
  RESERVED_RECORDING_SUBDIRS,
  atomicWriteFileSync,
} = require('../utils');
const { getSettings } = require('../settings');
const {
  getRecordingsDir,
  getThumbsDir,
  getAudioDir,
  getClipsDir,
  sumDirBytes,
  invalidateDirBytesCache,
  notifyRecordingsDeleted,
} = require('./paths');

/**
 * List recording paths with `ext` relative to RECORDINGS_DIR
 * (flat `<file>` or 1-level `<creator>/<file>`, normalized to `/`).
 */
function listRecordingFiles(ext = '.mp4') {
  const recordingsDir = getRecordingsDir();
  const out = [];
  const wantExt = String(ext || '.mp4').toLowerCase();
  let entries;
  try { entries = fs.readdirSync(recordingsDir, { withFileTypes: true }); } catch { return out; }
  for (const d of entries) {
    if (d.name.startsWith('.')) continue;
    if (d.isFile() && d.name.toLowerCase().endsWith(wantExt)) {
      out.push(d.name);
    } else if (d.isDirectory() && !RESERVED_RECORDING_SUBDIRS.has(d.name.toLowerCase())) {
      const subDir = path.join(recordingsDir, d.name);
      try {
        for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
          if (sub.isFile() && !sub.name.startsWith('.') && sub.name.toLowerCase().endsWith(wantExt)) {
            out.push(`${d.name}/${sub.name}`);
          }
        }
      } catch {}
    }
  }
  return out;
}

/**
 * Safely delete a recording `.mp4` and all associated sidecars, thumbnails, audio, and clips.
 */
function deleteRecordingBundle(mp4Name) {
  const recordingsDir = getRecordingsDir();
  const thumbsDir = getThumbsDir();
  const audioDir = getAudioDir();
  const clipsDir = getClipsDir();
  const resolved = resolveRecordingPath(recordingsDir, mp4Name, '.mp4');
  if (!resolved) return false;
  const { full, folder, artifactStem } = resolved;

  fs.unlinkSync(full);
  for (const suffix of ['.events.jsonl', '.highlights.json', '.bookmarks.json', '.meta.json', '.live_chat.json']) {
    try { fs.unlinkSync(full.replace(/\.mp4$/i, suffix)); } catch {}
  }
  try { fs.unlinkSync(`${full}.live_chat.json`); } catch {}
  try {
    const dirPath = path.dirname(full);
    const mp4Stem = path.basename(full, '.mp4');
    const mp4StemPrefix = `${mp4Stem}.`;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(mp4StemPrefix) && /\.(?:vtt|srt|ass|live_chat\.json)$/i.test(entry.name)) {
        try { fs.unlinkSync(path.join(dirPath, entry.name)); } catch {}
      }
    }
  } catch {}
  if (folder) {
    try { fs.rmdirSync(path.dirname(full)); } catch {}
  }
  try { fs.unlinkSync(path.join(thumbsDir, `${artifactStem}.jpg`)); } catch {}
  try { fs.unlinkSync(path.join(thumbsDir, `${artifactStem}_sprite.jpg`)); } catch {}
  try { fs.unlinkSync(path.join(thumbsDir, `${artifactStem}_sprite.json`)); } catch {}
  try {
    for (const f of fs.readdirSync(audioDir)) {
      const rest = f.startsWith(artifactStem) ? f.slice(artifactStem.length) : '';
      if (f === `${artifactStem}.m4a` || f === `${artifactStem}.mp3` || (f.startsWith(artifactStem) && /^_(?:64k|96k|128k|192k)\.(?:m4a|mp3)$/i.test(rest))) {
        try { fs.unlinkSync(path.join(audioDir, f)); } catch {}
      }
    }
  } catch {}
  try {
    const prefix = `${artifactStem}_clip_`;
    for (const c of fs.readdirSync(clipsDir)) {
      if (c.startsWith(prefix)) {
        try { fs.unlinkSync(path.join(clipsDir, c)); } catch {}
      }
    }
  } catch {}
  invalidateDirBytesCache();
  return true;
}

/**
 * Enforce retentionDays and maxRecordingsGb by deleting oldest completed recordings.
 */
function enforceRetention(activeFilePaths = new Set()) {
  const recordingsDir = getRecordingsDir();
  const thumbsDir = getThumbsDir();
  const audioDir = getAudioDir();
  const clipsDir = getClipsDir();
  const { retentionDays, maxRecordingsGb } = getSettings();
  const activeFull = new Set([...activeFilePaths].map((p) => path.resolve(p)));
  const deleted = [];
  const deletedTs = [];
  const now = Date.now();

  if (retentionDays > 0 || maxRecordingsGb > 0) {
    const entries = listRecordingFiles()
      .map((relName) => {
        const full = path.resolve(recordingsDir, ...relName.split('/'));
        try {
          const st = fs.statSync(full);
          return { name: relName, full, mtimeMs: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first

    const maxAgeMs = retentionDays > 0 ? retentionDays * 24 * 60 * 60 * 1000 : null;

    const tsEntries = listRecordingFiles('.ts')
      .map((relName) => {
        const full = path.resolve(recordingsDir, ...relName.split('/'));
        try {
          const st = fs.statSync(full);
          return { name: relName, full, mtimeMs: st.mtimeMs, size: st.size };
        } catch {
          return null;
        }
      })
      .filter((e) => e && !activeFull.has(e.full))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);

    const removeOrphanTs = (e) => {
      fs.unlinkSync(e.full);
      const siblingMp4 = e.full.replace(/\.ts$/i, '.mp4');
      if (!fs.existsSync(siblingMp4)) {
        for (const suffix of ['.meta.json', '.events.jsonl']) {
          try { fs.unlinkSync(e.full.replace(/\.ts$/i, suffix)); } catch {}
        }
      }
      if (e.name.includes('/')) {
        try { fs.rmdirSync(path.dirname(e.full)); } catch {}
      }
      deletedTs.push(e.name);
    };

    // 1. Delete expired recordings (skip active and protected/pinned files)
    if (maxAgeMs !== null) {
      for (const e of entries) {
        if (activeFull.has(e.full)) continue;
        if (readMeta(e.name)?.protected) continue;
        if (now - e.mtimeMs > maxAgeMs) {
          try {
            if (deleteRecordingBundle(e.name)) deleted.push(e.name);
          } catch {}
        }
      }
      for (const e of tsEntries) {
        if (now - e.mtimeMs > maxAgeMs) {
          try { removeOrphanTs(e); } catch {}
        }
      }
    }

    // 2. Enforce total size cap (skip active and protected/pinned files)
    if (maxRecordingsGb > 0) {
      const capBytes = maxRecordingsGb * 1024 ** 3;
      let currentBytes = sumDirBytes(recordingsDir);
      for (const e of tsEntries) {
        if (currentBytes <= capBytes) break;
        if (deletedTs.includes(e.name)) continue;
        try {
          removeOrphanTs(e);
          currentBytes = Math.max(0, currentBytes - e.size);
        } catch {}
      }
      for (const e of entries) {
        if (currentBytes <= capBytes) break;
        if (deleted.includes(e.name) || activeFull.has(e.full)) continue;
        if (readMeta(e.name)?.protected) continue;
        try {
          if (deleteRecordingBundle(e.name)) {
            deleted.push(e.name);
            currentBytes = sumDirBytes(recordingsDir);
          }
        } catch {}
      }
    }
  }

  // 3. Sweep orphaned internal temp dotfiles older than 1 hour (e.g. from Windows handle races or crashes)
  const staleCutoff = now - 60 * 60_000;
  const sweepDirs = [recordingsDir, thumbsDir, audioDir, clipsDir];
  try {
    for (const d of fs.readdirSync(recordingsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || RESERVED_RECORDING_SUBDIRS.has(d.name.toLowerCase())) continue;
      sweepDirs.push(path.join(recordingsDir, d.name));
    }
  } catch {}
  for (const dir of sweepDirs) {
    try {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!d.isFile() || !/^\.(?:tmp_|faststart_|tsremux_)/.test(d.name)) continue;
        const p = path.join(dir, d.name);
        try {
          const st = fs.statSync(p);
          if (st.mtimeMs < staleCutoff) fs.unlinkSync(p);
        } catch {}
      }
    } catch {}
  }

  if (deleted.length > 0) {
    notifyRecordingsDeleted(deleted);
  }

  if (deleted.length > 0 || deletedTs.length > 0) {
    invalidateDirBytesCache();
    console.log(`[storage] retention cleanup removed ${deleted.length} recording(s) and ${deletedTs.length} orphaned .ts file(s)`);
  }
  return { deleted, deletedTs };
}

function readMeta(recordingName) {
  const recordingsDir = getRecordingsDir();
  const thumbsDir = getThumbsDir();
  const resolved = resolveRecordingPath(recordingsDir, recordingName, '.mp4');
  if (!resolved) return null;
  const { full, artifactStem } = resolved;
  const metaFile = full.replace(/\.mp4$/i, '.meta.json');
  const thumbFile = path.join(thumbsDir, `${artifactStem}.jpg`);
  const spriteImg = path.join(thumbsDir, `${artifactStem}_sprite.jpg`);
  const spriteJson = path.join(thumbsDir, `${artifactStem}_sprite.json`);
  let meta = null;
  let hasMeta = false;
  try {
    if (assertPathInsideRealDir(recordingsDir, metaFile) && fs.existsSync(metaFile)) {
      meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      hasMeta = !!(meta && typeof meta === 'object');
    }
  } catch {}
  let spriteMeta = null;
  try {
    if (assertPathInsideRealDir(thumbsDir, spriteImg) && assertPathInsideRealDir(thumbsDir, spriteJson) && fs.existsSync(spriteImg) && fs.existsSync(spriteJson)) {
      spriteMeta = JSON.parse(fs.readFileSync(spriteJson, 'utf8'));
    }
  } catch {}
  const hasThumb = assertPathInsideRealDir(thumbsDir, thumbFile) && fs.existsSync(thumbFile);
  return {
    ...(meta || {}),
    protected: !!meta?.protected,
    displayTitle: typeof meta?.displayTitle === 'string' && meta.displayTitle ? meta.displayTitle : null,
    notes: typeof meta?.notes === 'string' ? meta.notes : '',
    hasMeta,
    hasThumb,
    thumbUrl: hasThumb ? `/files/thumbs/${encodeURIComponent(artifactStem + '.jpg')}` : null,
    spriteUrl: spriteMeta ? `/files/thumbs/${encodeURIComponent(artifactStem + '_sprite.jpg')}` : null,
    spriteMeta,
  };
}

function updateRecordingMeta(recordingName, patch = {}) {
  const recordingsDir = getRecordingsDir();
  const resolved = resolveRecordingPath(recordingsDir, recordingName, '.mp4');
  if (!resolved || !fs.existsSync(resolved.full)) {
    const err = new Error('recording not found');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const metaFile = resolved.full.replace(/\.mp4$/i, '.meta.json');
  if (!assertPathInsideRealDir(recordingsDir, metaFile)) {
    const err = new Error('invalid meta path');
    err.code = 'BAD_PATH';
    throw err;
  }
  let current = {};
  try {
    if (fs.existsSync(metaFile)) {
      current = JSON.parse(fs.readFileSync(metaFile, 'utf8')) || {};
    }
  } catch {}
  const next = { ...current };
  if (typeof patch.protected === 'boolean') next.protected = patch.protected;
  if (typeof patch.startedAt === 'number' && Number.isFinite(patch.startedAt)) next.startedAt = patch.startedAt;
  if (typeof patch.username === 'string' && patch.username) next.username = patch.username;
  if (typeof patch.platform === 'string' && patch.platform) next.platform = patch.platform;
  if (patch.displayTitle !== undefined) {
    next.displayTitle = typeof patch.displayTitle === 'string'
      ? patch.displayTitle.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120) || null
      : null;
  }
  if (patch.notes !== undefined) {
    next.notes = typeof patch.notes === 'string'
      ? patch.notes.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, 500)
      : '';
  }
  atomicWriteFileSync(metaFile, JSON.stringify(next, null, 2));
  return readMeta(resolved.name);
}

module.exports = {
  listRecordingFiles,
  deleteRecordingBundle,
  enforceRetention,
  readMeta,
  updateRecordingMeta,
};
