// lib/utils/paths.js — Path security, filename rendering, string/error sanitization, and atomic file writes.
// Leaf module: has zero internal dependencies on other lib/ modules.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_HTTP_HEADER_SIZE = 65536; // 64 KB — prevents HPE_HEADER_OVERFLOW on large Set-Cookie/CSP headers
const QUALITY_RE = /^(?:hevc:)?(?:origin|uhd4k(?:_60)?|qhd(?:_60)?|uhd(?:_60)?|hd(?:_60)?|sd|ld|md|ao)$/;
const ALLOWED_AUDIO_BITRATES = new Set(['64k', '96k', '128k', '192k']);
const RESERVED_RECORDING_SUBDIRS = new Set(['thumbs', 'audio', 'highlights']);
const DEFAULT_FILENAME_TEMPLATE = '{username}_{date}_{time}';

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function safeFilename(name) {
  if (typeof name !== 'string' || !name) return '';
  const leaf = name.split(/[/\\]/).filter(Boolean).pop() || '';
  const cleaned = leaf.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('.')) return '';
  return cleaned;
}

const GENERIC_URL_LEAF_SEGMENTS = new Set(['live', 'play', 'view', 'watch', 'index']);
const MEANINGFUL_URL_QUERY_KEYS = ['castId', 'cast_id', 'id', 'room', 'roomId', 'room_id', 'channel', 'channelId', 'u', 'user', 'v'];

function safeChannelSlug(platform, username) {
  if (typeof username !== 'string' || !username.trim()) return 'live';
  const raw = username.trim();
  if (platform === 'ytdlp' || /^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const host = u.hostname.replace(/^www\./i, '').toLowerCase();
      const segs = u.pathname.split('/').filter(Boolean).map((s) => {
        try { return decodeURIComponent(s); } catch { return s; }
      });
      const queryParts = [];
      for (const k of MEANINGFUL_URL_QUERY_KEYS) {
        const val = u.searchParams.get(k);
        if (val) queryParts.push(`${k}_${val}`);
      }
      if (queryParts.length === 0) {
        for (const [k, val] of u.searchParams.entries()) {
          if (val) queryParts.push(`${k}_${val}`);
          if (queryParts.length >= 2) break;
        }
      }
      while (segs.length > 0 && GENERIC_URL_LEAF_SEGMENTS.has(segs[segs.length - 1].toLowerCase()) && (segs.length > 1 || queryParts.length > 0)) {
        segs.pop();
      }
      const slug = [host, ...segs, ...queryParts]
        .filter(Boolean)
        .join('_')
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .replace(/^[_.-]+|[_.-]+$/g, '')
        .slice(0, 64);
      if (slug && !slug.startsWith('.')) return slug;
    } catch {}
  }
  return safeFilename(raw) || 'live';
}

/**
 * Verify that `candidateFullPath` (if it exists or is a symlink) resolves strictly
 * inside `baseDir` without escaping via symlinks.
 */
function assertPathInsideRealDir(baseDir, candidateFullPath) {
  if (typeof candidateFullPath !== 'string' || !candidateFullPath || candidateFullPath.includes('\0')) {
    return false;
  }
  const base = path.resolve(baseDir);
  const full = path.resolve(candidateFullPath);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;

  try {
    const realBase = fs.realpathSync(base);
    let hasLstat = false;
    try {
      fs.lstatSync(full);
      hasLstat = true;
    } catch {
      hasLstat = false;
    }
    if (hasLstat) {
      const realFull = fs.realpathSync(full);
      const realRel = path.relative(realBase, realFull);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely resolve a user-supplied filename inside `baseDir`.
 * Prevents path traversal, dotfile access, prefix-matching bugs, and symlink escapes (including dangling symlinks).
 * Returns `{ name, full }` or `null` if invalid.
 */
function resolveInsideDir(baseDir, rawName, requiredExt = null) {
  if (typeof rawName !== 'string' || !rawName || rawName.includes('/') || rawName.includes('\\') || rawName.includes('\0')) {
    return null;
  }
  const name = safeFilename(rawName);
  if (!name || name !== rawName) return null;
  if (requiredExt && !name.toLowerCase().endsWith(requiredExt.toLowerCase())) return null;

  const base = path.resolve(baseDir);
  const full = path.resolve(base, name);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    return null;
  }

  // Reject symlink escapes including dangling symlinks.
  try {
    const realBase = fs.realpathSync(base);
    let hasLstat = false;
    try {
      fs.lstatSync(full);
      hasLstat = true;
    } catch {
      hasLstat = false;
    }
    if (hasLstat) {
      const realFull = fs.realpathSync(full);
      const realRel = path.relative(realBase, realFull);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return null;
      }
    }
  } catch {
    return null;
  }

  return { name, full };
}

/**
 * Resolve a recording path inside `baseDir`, allowing either flat `<file>.mp4`
 * or 1-level creator subfolder `<creator>/<file>.mp4` (never reserved subdirs,
 * backslashes, dotfiles, traversal segments, or symlink escapes).
 */
function resolveRecordingPath(baseDir, rawRelPath, requiredExt = '.mp4') {
  if (typeof rawRelPath !== 'string' || !rawRelPath || rawRelPath.includes('\\') || rawRelPath.includes('\0')) {
    return null;
  }
  const segments = rawRelPath.split('/');
  if (segments.length < 1 || segments.length > 2) return null;
  for (const seg of segments) {
    if (!seg || safeFilename(seg) !== seg) return null;
  }
  if (segments.length === 2 && RESERVED_RECORDING_SUBDIRS.has(segments[0].toLowerCase())) {
    return null;
  }
  const fileName = segments[segments.length - 1];
  if (requiredExt && !fileName.toLowerCase().endsWith(requiredExt.toLowerCase())) return null;

  const base = path.resolve(baseDir);
  const full = path.resolve(base, ...segments);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;

  try {
    const lstatExists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
    const realBase = fs.realpathSync(base);
    if (lstatExists(full)) {
      const realFull = fs.realpathSync(full);
      const realRel = path.relative(realBase, realFull);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) return null;
    } else if (segments.length === 2) {
      const parentDir = path.dirname(full);
      if (lstatExists(parentDir)) {
        const realParent = fs.realpathSync(parentDir);
        const parentRel = path.relative(realBase, realParent);
        if (!parentRel || parentRel.startsWith('..') || path.isAbsolute(parentRel)) return null;
      }
    }
  } catch {
    return null;
  }

  const name = segments.join('/');
  const folder = segments.length === 2 ? segments[0] : null;
  const artifactStem = segments.join('__').replace(/\.[^.]+$/, '');
  return { name, folder, fileName, artifactStem, full };
}

function sanitizeFilenameTemplate(raw) {
  if (typeof raw !== 'string') return DEFAULT_FILENAME_TEMPLATE;
  const cleaned = raw.replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '').trim().slice(0, 100);
  return cleaned || DEFAULT_FILENAME_TEMPLATE;
}

function renderRecordingFilename(template, { platform = 'tiktok', username, title, dateObj = new Date(), part = 1 } = {}) {
  const pad = (n) => String(n).padStart(2, '0');
  const safePlat = safeFilename(platform) || 'tiktok';
  const safeUser = safeChannelSlug(platform, username);
  const y = dateObj.getFullYear();
  const mo = pad(dateObj.getMonth() + 1);
  const d = pad(dateObj.getDate());
  const h = pad(dateObj.getHours());
  const mi = pad(dateObj.getMinutes());
  const s = pad(dateObj.getSeconds());
  const dateCompact = `${y}${mo}${d}`;
  const timeCompact = `${h}${mi}${s}`;
  const dateIso = `${y}-${mo}-${d}`;
  const timeHms = `${h}-${mi}-${s}`;
  const cleanTitle = String(title || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'live';

  const tpl = sanitizeFilenameTemplate(template);
  const hasPlatToken = tpl.includes('{platform}');
  let stem = tpl
    .replace(/\{platform\}/g, safePlat)
    .replace(/\{username\}/g, safeUser)
    .replace(/\{date\}/g, dateCompact)
    .replace(/\{time\}/g, timeCompact)
    .replace(/\{date_iso\}/g, dateIso)
    .replace(/\{time_hms\}/g, timeHms)
    .replace(/\{title\}/g, cleanTitle);

  if (safePlat !== 'tiktok' && !hasPlatToken && !stem.toLowerCase().startsWith(`${safePlat.toLowerCase()}_`)) {
    stem = `${safePlat}_${stem}`;
  }

  stem = safeFilename(stem).replace(/\.+$/, '');
  const partSuffix = part && Number(part) > 1 ? `_p${Number(part)}` : '';
  if (!stem) {
    const prefix = safePlat !== 'tiktok' ? `${safePlat}_` : '';
    return `${prefix}${safeUser}_${dateCompact}_${timeCompact}${partSuffix}`;
  }
  const maxBase = Math.max(16, 140 - partSuffix.length);
  return `${stem.slice(0, maxBase)}${partSuffix}`;
}

function stripControlChars(str, maxLen = 200) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen);
}

function sanitizeQuality(q, fallback = null) {
  if (q == null || q === '' || q === 'auto') return fallback;
  if (typeof q !== 'string') return fallback;
  return QUALITY_RE.test(q) ? q : fallback;
}

function sanitizeAudioBitrate(b, fallback = null) {
  if (b == null || b === '' || b === 'copy' || b === 'auto') return fallback;
  if (typeof b !== 'string') return fallback;
  const v = b.trim().toLowerCase();
  return ALLOWED_AUDIO_BITRATES.has(v) ? v : fallback;
}

// Sanitize error messages for client — strip file paths, stack traces, and
// any token-shaped substring that could leak credentials in upstream
// error reports (TikTok occasionally echoes parts of the request URL back).
function safeError(e) {
  const msg = typeof e === 'string'
    ? e
    : typeof e?.message === 'string'
      ? e.message
      : String(e ?? '');
  return msg
    .replace(/\b[A-Z]:\\[^\s]+/gi, '[path]')                       // Windows: C:\foo\bar
    .replace(/\\\\[^\s]+/g, '[path]')                              // UNC paths: \\server\share
    .replace(/\/(?:home|Users|root|var|tmp|opt|app|etc)\/[^\s]+/g, '[path]') // *nix
    .replace(/sessionid=[^;\s&"']+/gi, 'sessionid=[redacted]')
    .replace(/tt-target-idc=[^;\s&"']+/gi, 'tt-target-idc=[redacted]')
    .replace(/(AuthTicket|c_user|xs|ds_user_id|csrftoken|fr|datr|sb|rur|mid|ig_did|NID_AUT|NID_SES|SESSDATA|bili_jct|DedeUserID|tc_id|tc_ss|cf_clearance|mixch_session|rt_session|auth_token|ct0|ttwid|acf_auth|acf_ltkid)=[^;\s&"']+/gi, '$1=[redacted]')
    .replace(/(?<=[?&])aid=[^;\s&"']+/gi, 'aid=[redacted]')
    .replace(/(--video-password(?:=|\s+))[^\s"']+/gi, '$1[redacted]')
    .replace(/(?:(?:bearer|oauth)\s+|(?<![a-z])(?:token|key)=|signApiKey=|x-app-token[:=]\s*)[^\s&"']+/gi, '[redacted]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1***@')
    .replace(/(\/webhooks\/\d+\/)[^\s/?#"']+/gi, '$1[redacted]')
    .replace(/(\/bot)\d+(?::|%3a)[^\s/?#"']+/gi, '$1[redacted]')
    .replace(/\n.*$/s, '')
    .slice(0, 200);
}

function atomicWriteFileSync(filePath, content, options = {}) {
  const { encoding = 'utf8', mode } = typeof options === 'string' ? { encoding: options } : options;
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const writeOpts = mode !== undefined ? { encoding, mode } : { encoding };
  try {
    fs.writeFileSync(tmp, content, writeOpts);
    if (mode !== undefined) {
      try { fs.chmodSync(tmp, mode); } catch { /* Windows */ }
    }
    try {
      fs.renameSync(tmp, filePath);
    } catch (e) {
      if (e?.code === 'EXDEV' || e?.code === 'EBUSY' || e?.code === 'EPERM') {
        // Fallback for Docker single-file bind mounts where rename across mounts fails.
        // Never follow symlinks when writing directly to the target path.
        try {
          if (fs.lstatSync(filePath).isSymbolicLink()) {
            throw new Error('refusing to overwrite symlink');
          }
        } catch (stErr) {
          if (stErr?.code !== 'ENOENT') throw stErr;
        }
        fs.writeFileSync(filePath, content, writeOpts);
        if (mode !== undefined) {
          try { fs.chmodSync(filePath, mode); } catch { /* Windows */ }
        }
      } else {
        throw e;
      }
    }
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

// Parse recording start time from filename (supports compact YYYYMMDD_HHMMSS or ISO YYYY-MM-DD_HH-MM-SS and custom templates)
function parseStartTimeFromName(name) {
  const base = path.basename(String(name || ''));
  const m = base.match(/(?:^|[_-])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])_([01]\d|2[0-3])([0-5]\d)([0-5]\d)(?=$|[_.-])/) ||
    base.match(/(?:^|[_-])((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])_([01]\d|2[0-3])-([0-5]\d)-([0-5]\d)(?=$|[_.-])/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const date = new Date(
    Number(y), Number(mo) - 1, Number(d),
    Number(h), Number(mi), Number(s)
  );
  return Number.isFinite(date.getTime()) ? date.getTime() : null;
}

module.exports = {
  QUALITY_RE,
  MAX_HTTP_HEADER_SIZE,
  RESERVED_RECORDING_SUBDIRS,
  DEFAULT_FILENAME_TEMPLATE,
  ALLOWED_AUDIO_BITRATES,
  timestamp,
  safeFilename,
  safeChannelSlug,
  assertPathInsideRealDir,
  resolveInsideDir,
  resolveRecordingPath,
  sanitizeFilenameTemplate,
  renderRecordingFilename,
  stripControlChars,
  sanitizeQuality,
  sanitizeAudioBitrate,
  safeError,
  atomicWriteFileSync,
  parseStartTimeFromName,
};
