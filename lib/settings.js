// lib/settings.js — Persistent runtime settings for storage guard, segmenting, auto-retry, and proxy.

const fs = require('fs');
const path = require('path');
const { sanitizeAudioBitrate, atomicWriteFileSync, sanitizeFilenameTemplate } = require('./utils/paths');
const { APP_ROOT, getDataDir, dataPath } = require('./data-dir');

const DATA_ROOT = getDataDir();
const DEFAULT_RECORDINGS_DIR = path.resolve(DATA_ROOT, 'recordings');

function normalizeForCompare(p) {
  let resolved = path.resolve(String(p || ''));
  const root = path.parse(resolved).root;
  while (resolved.length > root.length && (resolved.endsWith('/') || resolved.endsWith('\\'))) {
    resolved = resolved.slice(0, -1);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrSubPath(parent, child) {
  const normParent = normalizeForCompare(parent);
  const normChild = normalizeForCompare(child);
  if (normParent === normChild) return true;
  const rel = path.relative(normParent, normChild);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isBlockedSystemOrAppPath(resolvedPath) {
  const norm = normalizeForCompare(resolvedPath);
  const parsedRoot = normalizeForCompare(path.parse(resolvedPath).root);
  if (norm === parsedRoot) {
    return { blocked: true, reason: 'Cannot use a drive root directly; select or create a subfolder', code: 'BAD_STORAGE_PATH' };
  }

  if (process.platform === 'win32') {
    const driveMatch = norm.match(/^([a-z]:)/i);
    const drive = driveMatch ? driveMatch[1].toLowerCase() : '';
    const sysDirs = [];
    if (process.env.SystemRoot) sysDirs.push(process.env.SystemRoot);
    if (process.env.WINDIR) sysDirs.push(process.env.WINDIR);
    if (drive) {
      sysDirs.push(
        `${drive}\\windows`,
        `${drive}\\program files`,
        `${drive}\\program files (x86)`,
        `${drive}\\programdata`,
        `${drive}\\$recycle.bin`,
        `${drive}\\system volume information`,
      );
    }
    for (const sys of sysDirs) {
      if (isSameOrSubPath(sys, resolvedPath)) {
        return { blocked: true, reason: 'Cannot use a Windows system folder', code: 'BAD_STORAGE_PATH' };
      }
    }
  } else {
    const posixBlocked = [
      '/etc', '/bin', '/sbin', '/usr', '/proc', '/sys', '/dev', '/boot',
      '/lib', '/lib64', '/root', '/System', '/Library', '/private/etc', '/private/var/db',
    ];
    for (const sys of posixBlocked) {
      if (isSameOrSubPath(sys, resolvedPath)) {
        return { blocked: true, reason: 'Cannot use a system directory', code: 'BAD_STORAGE_PATH' };
      }
    }
  }

  // Block APP_ROOT itself, any ancestor of APP_ROOT, and any path inside APP_ROOT
  // except DEFAULT_RECORDINGS_DIR or subdirectories inside DEFAULT_RECORDINGS_DIR.
  if (isSameOrSubPath(resolvedPath, APP_ROOT)) {
    return { blocked: true, reason: 'Cannot use the application root or its parent folder', code: 'BAD_STORAGE_PATH' };
  }
  if (isSameOrSubPath(APP_ROOT, resolvedPath) && !isSameOrSubPath(DEFAULT_RECORDINGS_DIR, resolvedPath)) {
    return { blocked: true, reason: 'Cannot store recordings inside the application source or config directories', code: 'BAD_STORAGE_PATH' };
  }
  if (normalizeForCompare(DATA_ROOT) !== normalizeForCompare(APP_ROOT) && normalizeForCompare(resolvedPath) === normalizeForCompare(DATA_ROOT)) {
    return { blocked: true, reason: 'Cannot use the application data root directly; select or create a subfolder', code: 'BAD_STORAGE_PATH' };
  }

  return { blocked: false, reason: null, code: null };
}

function validateRecordingsDirPath(raw) {
  if (raw === '' || raw === null || raw === undefined) {
    return { ok: true, value: '' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'recordingsDir must be a string', reason: 'recordingsDir must be a string', code: 'BAD_STORAGE_PATH' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  if (trimmed.length > 512) {
    return { ok: false, error: 'Storage path is too long (max 512 chars)', reason: 'Storage path is too long (max 512 chars)', code: 'BAD_STORAGE_PATH' };
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: 'Storage path contains invalid characters', reason: 'Storage path contains invalid characters', code: 'BAD_STORAGE_PATH' };
  }
  if (/^(?:\\\\|\/\/)/.test(trimmed)) {
    return { ok: false, error: 'UNC or device paths are not allowed', reason: 'UNC or device paths are not allowed', code: 'BAD_STORAGE_PATH' };
  }
  if (/^[A-Za-z]:(?![\\/])/.test(trimmed)) {
    return { ok: false, error: 'Drive-relative paths are not allowed; include a slash after the drive letter', reason: 'Drive-relative paths are not allowed; include a slash after the drive letter', code: 'BAD_STORAGE_PATH' };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: 'Storage path must be an absolute path', reason: 'Storage path must be an absolute path', code: 'BAD_STORAGE_PATH' };
  }

  const resolved = path.resolve(trimmed);
  if (normalizeForCompare(resolved) === normalizeForCompare(DEFAULT_RECORDINGS_DIR)) {
    return { ok: true, value: '' };
  }

  const blockedCheck = isBlockedSystemOrAppPath(resolved);
  if (blockedCheck.blocked) {
    return { ok: false, error: blockedCheck.reason, reason: blockedCheck.reason, code: blockedCheck.code };
  }

  // Symlink escape check: walk up to nearest existing ancestor and verify realpath
  try {
    let cur = resolved;
    while (cur) {
      let exists = false;
      try { fs.lstatSync(cur); exists = true; } catch { exists = false; }
      if (exists) {
        const real = fs.realpathSync(cur);
        const target = cur === resolved
          ? real
          : path.join(real, path.relative(cur, resolved));
        const realCheck = isBlockedSystemOrAppPath(target);
        if (realCheck.blocked) {
          return { ok: false, error: realCheck.reason, reason: realCheck.reason, code: realCheck.code };
        }
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch (e) {
    const msg = `Cannot resolve storage path: ${e.message}`;
    return { ok: false, error: msg, reason: msg, code: 'BAD_STORAGE_PATH' };
  }

  return { ok: true, value: resolved };
}

function validateRecordingsDir(raw, { checkWritable = false } = {}) {
  const pathCheck = validateRecordingsDirPath(raw);
  if (!pathCheck.ok || pathCheck.value === '') {
    return pathCheck;
  }
  const resolved = pathCheck.value;
  if (!checkWritable) {
    return pathCheck;
  }

  const root = path.parse(resolved).root;
  if (!fs.existsSync(root)) {
    return { ok: false, error: 'Drive or root path does not exist', reason: 'Drive or root path does not exist', code: 'BAD_STORAGE_PATH' };
  }

  try {
    if (fs.existsSync(resolved)) {
      const st = fs.statSync(resolved);
      if (!st.isDirectory()) {
        return { ok: false, error: 'Storage path exists and is not a directory', reason: 'Storage path exists and is not a directory', code: 'BAD_STORAGE_PATH' };
      }
    } else {
      fs.mkdirSync(resolved, { recursive: true });
    }

    const realResolved = fs.realpathSync(resolved);
    const realCheck = isBlockedSystemOrAppPath(realResolved);
    if (realCheck.blocked) {
      return { ok: false, error: realCheck.reason, reason: realCheck.reason, code: realCheck.code };
    }

    const probeFile = path.join(
      resolved,
      `.tlr_write_test_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    );
    try {
      fs.writeFileSync(probeFile, 'ok', 'utf8');
    } finally {
      try { fs.unlinkSync(probeFile); } catch {}
    }

    for (const sub of ['thumbs', 'audio', 'highlights']) {
      fs.mkdirSync(path.join(resolved, sub), { recursive: true });
    }
  } catch (e) {
    const msg = `Storage folder is not writable: ${e.message}`;
    return { ok: false, error: msg, reason: msg, code: 'BAD_STORAGE_PATH' };
  }

  return { ok: true, value: resolved };
}

const SETTINGS_FILE = process.env.TLR_SETTINGS_FILE
  ? path.resolve(process.env.TLR_SETTINGS_FILE)
  : dataPath('settings.json');
const STEALTH_PLATFORMS_LIST = [
  'tiktok',
  'twitch',
  'youtube',
  'kick',
  'soop',
  'chzzk',
  'bilibili',
  'twitcast',
  'rumble',
  '17live',
  'younow',
  'mixch',
  'rutube',
  'ytdlp',
];

function normalizeStealthPlatforms(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const p of STEALTH_PLATFORMS_LIST) {
    out[p] = Boolean(src[p]);
  }
  return out;
}

const STEALTH_LEVELS = new Set(['standard', 'strict', 'paranoid']);

function normalizeStealthLevel(raw, fallback = 'standard') {
  const val = String(raw || '').trim().toLowerCase();
  return STEALTH_LEVELS.has(val) ? val : fallback;
}

const YTDLP_IMPERSONATE_TARGETS = new Set(['', 'chrome', 'firefox', 'safari', 'edge']);
const YTDLP_CHANNELS = new Set(['stable', 'nightly']);
const YTDLP_COOKIE_BROWSERS = new Set(['', 'chrome', 'edge', 'firefox', 'brave', 'opera', 'vivaldi', 'safari']);

function normalizeYtDlpImpersonate(raw, fallback = 'chrome') {
  if (raw === undefined || raw === null) return fallback;
  const val = String(raw).trim().toLowerCase();
  if (val === 'none' || val === 'off') return '';
  return YTDLP_IMPERSONATE_TARGETS.has(val) ? val : fallback;
}

function normalizeYtDlpChannel(raw, fallback = 'stable') {
  if (raw === undefined || raw === null) return fallback;
  const val = String(raw).trim().toLowerCase();
  return YTDLP_CHANNELS.has(val) ? val : fallback;
}

function normalizeYtDlpCookiesBrowser(raw, fallback = '') {
  if (raw === undefined || raw === null) return fallback;
  const val = String(raw).trim().toLowerCase();
  if (val === 'none' || val === 'off') return '';
  return YTDLP_COOKIE_BROWSERS.has(val) ? val : fallback;
}

function sanitizeYtDlpExtractorArgs(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 256);
  if (!cleaned) return '';
  const entries = [];
  for (const part of cleaned.split(';')) {
    const entry = part.trim();
    if (!entry || entry.startsWith('-') || /\s/.test(entry)) continue;
    if (/^[a-z0-9_-]+:[A-Za-z0-9._,=+/-]+$/i.test(entry)) {
      entries.push(entry);
      if (entries.length >= 4) break;
    }
  }
  return entries.join(';');
}

function parseEnvNumber(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseEnvBoolFlag(raw) {
  return ['1', 'true', 'yes'].includes(String(raw || '').trim().toLowerCase());
}

let cached = null;
const changeListeners = new Set();

function onSettingsChange(fn) {
  if (typeof fn === 'function') changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

const DISCORD_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
]);

function isValidDiscordWebhookUrl(raw) {
  if (!raw) return true;
  if (typeof raw !== 'string' || raw.length > 512) return false;
  try {
    const u = new URL(raw.trim());
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      DISCORD_WEBHOOK_HOSTS.has(u.hostname.toLowerCase()) &&
      /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9._-]+$/.test(u.pathname)
    );
  } catch {
    return false;
  }
}

function isValidTelegramBotToken(raw) {
  if (!raw) return true;
  if (typeof raw !== 'string' || raw.length > 128) return false;
  return /^\d{5,16}:[A-Za-z0-9_-]{20,64}$/.test(raw.trim());
}

function isValidTelegramChatId(raw) {
  if (!raw) return true;
  if (typeof raw !== 'string' || raw.length > 64) return false;
  return /^(?:-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(raw.trim());
}

function maskSecret(raw, keepStart = 4, keepEnd = 4) {
  if (!raw) return '';
  if (raw.length <= keepStart + keepEnd) return '***';
  return `${raw.slice(0, keepStart)}***${raw.slice(-keepEnd)}`;
}

function maskDiscordWebhook(raw) {
  if (!raw) return '';
  try {
    const u = new URL(String(raw).trim());
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const maskedPath = cleanPath.replace(/(\/webhooks\/\d+\/)([^/]+)$/i, (_m, prefix, token) => `${prefix}${maskSecret(token, 4, 4)}`);
    if (maskedPath !== cleanPath) {
      u.pathname = maskedPath;
    } else {
      const parts = cleanPath.split('/');
      const last = parts[parts.length - 1] || '';
      parts[parts.length - 1] = maskSecret(last, 4, 4);
      u.pathname = parts.join('/');
    }
    return u.toString();
  } catch {
    return '***';
  }
}

function parseProxyList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isSingleProxyUrl(raw) {
  if (!raw || typeof raw !== 'string' || raw.length > 512 || /[\x00-\x1f\x7f]/.test(raw)) return false;
  try {
    const u = new URL(raw.trim());
    return ['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(u.protocol) && !!u.hostname;
  } catch {
    return false;
  }
}

function isValidProxyUrl(raw) {
  if (!raw) return true;
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  const list = parseProxyList(raw);
  return list.length > 0 && list.every(isSingleProxyUrl);
}

function buildDefaults(env = process.env) {
  const rawProxy = typeof env.TIKTOK_PROXY_URL === 'string' ? env.TIKTOK_PROXY_URL.trim() : '';
  const rawDiscord = typeof env.DISCORD_WEBHOOK_URL === 'string' ? env.DISCORD_WEBHOOK_URL.trim() : '';
  const rawTgToken = typeof env.TELEGRAM_BOT_TOKEN === 'string' ? env.TELEGRAM_BOT_TOKEN.trim() : '';
  const rawTgChat = typeof env.TELEGRAM_CHAT_ID === 'string' ? env.TELEGRAM_CHAT_ID.trim() : '';
  const rawRecDir = typeof env.RECORDINGS_DIR === 'string' ? env.RECORDINGS_DIR.trim() : '';
  const recDirCheck = rawRecDir ? validateRecordingsDirPath(rawRecDir) : { ok: true, value: '' };
  return {
    recordingsDir: recDirCheck.ok ? recDirCheck.value : '',
    minFreeGb: Math.max(0, parseEnvNumber(env.MIN_FREE_DISK_GB, 2)),
    maxRecordingsGb: Math.max(0, parseEnvNumber(env.MAX_RECORDINGS_GB, 0)),
    retentionDays: Math.max(0, parseEnvNumber(env.RETENTION_DAYS, 0)),
    segmentMinutes: Math.max(0, parseEnvNumber(env.RECORD_SEGMENT_MINUTES, 0)),
    autoRetryRecord: !parseEnvBoolFlag(env.DISABLE_AUTO_RETRY),
    autoMergeParts: !parseEnvBoolFlag(env.DISABLE_AUTO_MERGE),
    organizeByCreator: parseEnvBoolFlag(env.ORGANIZE_BY_CREATOR),
    filenameTemplate: sanitizeFilenameTemplate(env.RECORD_FILENAME_TEMPLATE),
    recordFormat: env.RECORD_FORMAT === 'ts' ? 'ts' : 'mp4',
    stalledTimeoutSec: Math.max(0, parseEnvNumber(env.STALLED_TIMEOUT_SEC, 25)),
    defaultAudioBitrate: sanitizeAudioBitrate(env.DEFAULT_AUDIO_BITRATE, null),
    proxyUrl: rawProxy && isValidProxyUrl(rawProxy) ? rawProxy : '',
    discordWebhookUrl: rawDiscord && isValidDiscordWebhookUrl(rawDiscord) ? rawDiscord : '',
    telegramBotToken: rawTgToken && isValidTelegramBotToken(rawTgToken) ? rawTgToken : '',
    telegramChatId: rawTgChat && isValidTelegramChatId(rawTgChat) ? rawTgChat : '',
    stealthMode: parseEnvBoolFlag(env.STEALTH_MODE),
    stealthLevel: normalizeStealthLevel(env.STEALTH_LEVEL, 'standard'),
    stealthRequireProxy: parseEnvBoolFlag(env.STEALTH_REQUIRE_PROXY),
    stealthPlatforms: normalizeStealthPlatforms(null),
    ytdlpJsRuntime: !parseEnvBoolFlag(env.YTDLP_DISABLE_JS_RUNTIME),
    ytdlpImpersonate: normalizeYtDlpImpersonate(env.YTDLP_IMPERSONATE, 'chrome'),
    ytdlpChannel: normalizeYtDlpChannel(env.YTDLP_CHANNEL, 'stable'),
    ytdlpCookiesFromBrowser: normalizeYtDlpCookiesBrowser(env.YTDLP_COOKIES_FROM_BROWSER, ''),
    ytdlpExtractorArgs: sanitizeYtDlpExtractorArgs(env.YTDLP_EXTRACTOR_ARGS || ''),
    ytdlpLiveFromStart: parseEnvBoolFlag(env.YTDLP_LIVE_FROM_START),
    ytdlpAllowVod: env.YTDLP_ALLOW_VOD !== undefined ? parseEnvBoolFlag(env.YTDLP_ALLOW_VOD) : true,
    ytdlpDownloadSubtitles: parseEnvBoolFlag(env.YTDLP_DOWNLOAD_SUBTITLES),
    tiktokProcessInitialData: parseEnvBoolFlag(env.TIKTOK_PROCESS_INITIAL_DATA),
    tiktokExtendedGiftInfo: parseEnvBoolFlag(env.TIKTOK_EXTENDED_GIFT_INFO),
    tiktokUseMobileWs: parseEnvBoolFlag(env.TIKTOK_USE_MOBILE_WS),
    notifyOnPkStart: parseEnvBoolFlag(env.NOTIFY_ON_PK_START),
    notifyOnStreamSuspended: env.NOTIFY_ON_STREAM_SUSPENDED !== undefined ? parseEnvBoolFlag(env.NOTIFY_ON_STREAM_SUSPENDED) : true,
    notifyBigGiftDiamonds: Math.max(0, Math.floor(parseEnvNumber(env.NOTIFY_BIG_GIFT_DIAMONDS, 0))),
  };
}

const DEFAULTS = buildDefaults(process.env);

function maskSingleProxy(raw) {
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      u.username = u.username ? '***' : '';
      u.password = u.password ? '***' : '';
    }
    return u.toString();
  } catch {
    return '***';
  }
}

function maskProxyUrl(raw) {
  if (!raw) return '';
  const list = parseProxyList(raw);
  return list.map(maskSingleProxy).join(', ');
}

function clampNum(val, min, max, fallback) {
  if (val === '' || val === null || val === undefined || typeof val === 'boolean') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function loadSettings() {
  if (cached) return { ...cached, stealthPlatforms: normalizeStealthPlatforms(cached.stealthPlatforms) };
  const out = { ...DEFAULTS, stealthPlatforms: normalizeStealthPlatforms(DEFAULTS.stealthPlatforms) };
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.recordingsDir === 'string') {
          const dirCheck = validateRecordingsDirPath(parsed.recordingsDir);
          out.recordingsDir = dirCheck.ok ? dirCheck.value : '';
        }
        if (parsed.minFreeGb !== undefined) out.minFreeGb = clampNum(parsed.minFreeGb, 0, 1000, out.minFreeGb);
        if (parsed.maxRecordingsGb !== undefined) out.maxRecordingsGb = clampNum(parsed.maxRecordingsGb, 0, 10000, out.maxRecordingsGb);
        if (parsed.retentionDays !== undefined) out.retentionDays = clampNum(parsed.retentionDays, 0, 3650, out.retentionDays);
        if (parsed.segmentMinutes !== undefined) out.segmentMinutes = Math.floor(clampNum(parsed.segmentMinutes, 0, 1440, out.segmentMinutes));
        if (typeof parsed.autoRetryRecord === 'boolean') out.autoRetryRecord = parsed.autoRetryRecord;
        if (typeof parsed.autoMergeParts === 'boolean') out.autoMergeParts = parsed.autoMergeParts;
        if (typeof parsed.organizeByCreator === 'boolean') out.organizeByCreator = parsed.organizeByCreator;
        if (typeof parsed.filenameTemplate === 'string') out.filenameTemplate = sanitizeFilenameTemplate(parsed.filenameTemplate);
        if (parsed.recordFormat === 'ts' || parsed.recordFormat === 'mp4') out.recordFormat = parsed.recordFormat;
        if (parsed.stalledTimeoutSec !== undefined) out.stalledTimeoutSec = Math.floor(clampNum(parsed.stalledTimeoutSec, 0, 600, out.stalledTimeoutSec));
        if (parsed.defaultAudioBitrate !== undefined) out.defaultAudioBitrate = sanitizeAudioBitrate(parsed.defaultAudioBitrate, null);
        if (typeof parsed.proxyUrl === 'string' && isValidProxyUrl(parsed.proxyUrl)) {
          out.proxyUrl = parsed.proxyUrl.trim();
        }
        if (typeof parsed.discordWebhookUrl === 'string' && isValidDiscordWebhookUrl(parsed.discordWebhookUrl)) {
          out.discordWebhookUrl = parsed.discordWebhookUrl.trim();
        }
        if (typeof parsed.telegramBotToken === 'string' && isValidTelegramBotToken(parsed.telegramBotToken)) {
          out.telegramBotToken = parsed.telegramBotToken.trim();
        }
        if (typeof parsed.telegramChatId === 'string' && isValidTelegramChatId(parsed.telegramChatId)) {
          out.telegramChatId = parsed.telegramChatId.trim();
        }
        if (typeof parsed.stealthMode === 'boolean') {
          out.stealthMode = parsed.stealthMode;
        }
        if (typeof parsed.stealthLevel === 'string') {
          out.stealthLevel = normalizeStealthLevel(parsed.stealthLevel, out.stealthLevel);
        }
        if (typeof parsed.stealthRequireProxy === 'boolean') {
          out.stealthRequireProxy = parsed.stealthRequireProxy;
        }
        if (parsed.stealthPlatforms && typeof parsed.stealthPlatforms === 'object') {
          out.stealthPlatforms = normalizeStealthPlatforms(parsed.stealthPlatforms);
        }
        if (typeof parsed.ytdlpJsRuntime === 'boolean') {
          out.ytdlpJsRuntime = parsed.ytdlpJsRuntime;
        }
        if (typeof parsed.ytdlpImpersonate === 'string') {
          out.ytdlpImpersonate = normalizeYtDlpImpersonate(parsed.ytdlpImpersonate, out.ytdlpImpersonate);
        }
        if (typeof parsed.ytdlpChannel === 'string') {
          out.ytdlpChannel = normalizeYtDlpChannel(parsed.ytdlpChannel, out.ytdlpChannel);
        }
        if (typeof parsed.ytdlpCookiesFromBrowser === 'string') {
          out.ytdlpCookiesFromBrowser = normalizeYtDlpCookiesBrowser(parsed.ytdlpCookiesFromBrowser, out.ytdlpCookiesFromBrowser);
        }
        if (typeof parsed.ytdlpExtractorArgs === 'string') {
          out.ytdlpExtractorArgs = sanitizeYtDlpExtractorArgs(parsed.ytdlpExtractorArgs);
        }
        if (typeof parsed.ytdlpLiveFromStart === 'boolean') {
          out.ytdlpLiveFromStart = parsed.ytdlpLiveFromStart;
        }
        if (typeof parsed.ytdlpAllowVod === 'boolean') {
          out.ytdlpAllowVod = parsed.ytdlpAllowVod;
        }
        if (typeof parsed.ytdlpDownloadSubtitles === 'boolean') {
          out.ytdlpDownloadSubtitles = parsed.ytdlpDownloadSubtitles;
        }
        if (typeof parsed.tiktokProcessInitialData === 'boolean') {
          out.tiktokProcessInitialData = parsed.tiktokProcessInitialData;
        }
        if (typeof parsed.tiktokExtendedGiftInfo === 'boolean') {
          out.tiktokExtendedGiftInfo = parsed.tiktokExtendedGiftInfo;
        }
        if (typeof parsed.tiktokUseMobileWs === 'boolean') {
          out.tiktokUseMobileWs = parsed.tiktokUseMobileWs;
        }
        if (typeof parsed.notifyOnPkStart === 'boolean') {
          out.notifyOnPkStart = parsed.notifyOnPkStart;
        }
        if (typeof parsed.notifyOnStreamSuspended === 'boolean') {
          out.notifyOnStreamSuspended = parsed.notifyOnStreamSuspended;
        }
        if (parsed.notifyBigGiftDiamonds !== undefined) {
          out.notifyBigGiftDiamonds = Math.floor(clampNum(parsed.notifyBigGiftDiamonds, 0, 1000000, out.notifyBigGiftDiamonds));
        }
      }
    }
  } catch (e) {
    console.warn('[settings] load error:', e.message);
  }
  cached = out;
  return { ...cached, stealthPlatforms: normalizeStealthPlatforms(cached.stealthPlatforms) };
}

const ENV_SECRET_KEYS = ['proxyUrl', 'discordWebhookUrl', 'telegramBotToken', 'telegramChatId'];

function saveSettings(next, explicitDiskKeys = null) {
  let diskExisting = {};
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') diskExisting = parsed;
    }
  } catch {}
  const toPersist = { ...next };
  for (const k of ENV_SECRET_KEYS) {
    const onDisk = Object.prototype.hasOwnProperty.call(diskExisting, k);
    const inPatch = explicitDiskKeys && explicitDiskKeys.has(k);
    if (!onDisk && !inPatch) {
      delete toPersist[k];
    }
  }
  atomicWriteFileSync(SETTINGS_FILE, JSON.stringify(toPersist, null, 2), { encoding: 'utf8', mode: 0o600 });
  cached = { ...next };
}

function getSettings() {
  return loadSettings();
}

function getPublicSettings() {
  const s = loadSettings();
  return {
    recordingsDir: s.recordingsDir || '',
    effectiveRecordingsDir: s.recordingsDir || DEFAULT_RECORDINGS_DIR,
    defaultRecordingsDir: DEFAULT_RECORDINGS_DIR,
    minFreeGb: s.minFreeGb,
    maxRecordingsGb: s.maxRecordingsGb,
    retentionDays: s.retentionDays,
    segmentMinutes: s.segmentMinutes,
    autoRetryRecord: s.autoRetryRecord,
    autoMergeParts: s.autoMergeParts,
    organizeByCreator: s.organizeByCreator,
    filenameTemplate: s.filenameTemplate,
    recordFormat: s.recordFormat,
    stalledTimeoutSec: s.stalledTimeoutSec,
    defaultAudioBitrate: s.defaultAudioBitrate,
    hasProxy: !!s.proxyUrl,
    proxyPreview: maskProxyUrl(s.proxyUrl),
    hasDiscordWebhook: !!s.discordWebhookUrl,
    discordWebhookPreview: maskDiscordWebhook(s.discordWebhookUrl),
    hasTelegram: !!(s.telegramBotToken && s.telegramChatId),
    hasTelegramToken: !!s.telegramBotToken,
    telegramBotPreview: maskSecret(s.telegramBotToken, 6, 4),
    telegramChatId: s.telegramChatId || '',
    stealthMode: !!s.stealthMode,
    stealthLevel: normalizeStealthLevel(s.stealthLevel, 'standard'),
    stealthRequireProxy: !!s.stealthRequireProxy,
    stealthPlatforms: normalizeStealthPlatforms(s.stealthPlatforms),
    ytdlpJsRuntime: s.ytdlpJsRuntime !== false,
    ytdlpImpersonate: normalizeYtDlpImpersonate(s.ytdlpImpersonate, 'chrome'),
    ytdlpChannel: normalizeYtDlpChannel(s.ytdlpChannel, 'stable'),
    ytdlpCookiesFromBrowser: normalizeYtDlpCookiesBrowser(s.ytdlpCookiesFromBrowser, ''),
    ytdlpExtractorArgs: sanitizeYtDlpExtractorArgs(s.ytdlpExtractorArgs || ''),
    ytdlpLiveFromStart: !!s.ytdlpLiveFromStart,
    ytdlpAllowVod: s.ytdlpAllowVod !== false,
    ytdlpDownloadSubtitles: !!s.ytdlpDownloadSubtitles,
    tiktokProcessInitialData: !!s.tiktokProcessInitialData,
    tiktokExtendedGiftInfo: !!s.tiktokExtendedGiftInfo,
    tiktokUseMobileWs: !!s.tiktokUseMobileWs,
    notifyOnPkStart: !!s.notifyOnPkStart,
    notifyOnStreamSuspended: s.notifyOnStreamSuspended !== false,
    notifyBigGiftDiamonds: Math.max(0, Math.floor(Number(s.notifyBigGiftDiamonds) || 0)),
  };
}

function updateSettings(patch) {
  const cur = loadSettings();
  const next = { ...cur, stealthPlatforms: normalizeStealthPlatforms(cur.stealthPlatforms) };
  if (patch.recordingsDir !== undefined) {
    const check = validateRecordingsDir(patch.recordingsDir, { checkWritable: true });
    if (!check.ok) {
      const err = new Error(check.error || 'invalid recordingsDir');
      err.code = check.code || 'BAD_STORAGE_PATH';
      throw err;
    }
    next.recordingsDir = check.value;
  }
  if (patch.minFreeGb !== undefined) next.minFreeGb = clampNum(patch.minFreeGb, 0, 1000, cur.minFreeGb);
  if (patch.maxRecordingsGb !== undefined) next.maxRecordingsGb = clampNum(patch.maxRecordingsGb, 0, 10000, cur.maxRecordingsGb);
  if (patch.retentionDays !== undefined) next.retentionDays = clampNum(patch.retentionDays, 0, 3650, cur.retentionDays);
  if (patch.segmentMinutes !== undefined) next.segmentMinutes = Math.floor(clampNum(patch.segmentMinutes, 0, 1440, cur.segmentMinutes));
  if (typeof patch.autoRetryRecord === 'boolean') next.autoRetryRecord = patch.autoRetryRecord;
  if (typeof patch.autoMergeParts === 'boolean') next.autoMergeParts = patch.autoMergeParts;
  if (typeof patch.organizeByCreator === 'boolean') next.organizeByCreator = patch.organizeByCreator;
  if (patch.filenameTemplate !== undefined) {
    next.filenameTemplate = sanitizeFilenameTemplate(typeof patch.filenameTemplate === 'string' ? patch.filenameTemplate : '');
  }
  if (patch.recordFormat !== undefined) {
    if (patch.recordFormat !== 'mp4' && patch.recordFormat !== 'ts') {
      throw new Error('invalid recordFormat (allowed: mp4, ts)');
    }
    next.recordFormat = patch.recordFormat;
  }
  if (patch.stalledTimeoutSec !== undefined) next.stalledTimeoutSec = Math.floor(clampNum(patch.stalledTimeoutSec, 0, 600, cur.stalledTimeoutSec));
  if (patch.defaultAudioBitrate !== undefined) {
    if (patch.defaultAudioBitrate && !sanitizeAudioBitrate(patch.defaultAudioBitrate, null)) {
      throw new Error('invalid audio bitrate (allowed: 64k, 96k, 128k, 192k, or empty)');
    }
    next.defaultAudioBitrate = sanitizeAudioBitrate(patch.defaultAudioBitrate, null);
  }
  if (patch.proxyUrl !== undefined) {
    const p = typeof patch.proxyUrl === 'string' ? patch.proxyUrl.trim() : '';
    if (!isValidProxyUrl(p)) {
      throw new Error('invalid proxy URL (must be http://, https://, socks4://, or socks5://)');
    }
    next.proxyUrl = p;
  }
  if (patch.discordWebhookUrl !== undefined) {
    const d = typeof patch.discordWebhookUrl === 'string' ? patch.discordWebhookUrl.trim() : '';
    if (!isValidDiscordWebhookUrl(d)) {
      throw new Error('invalid Discord webhook URL (must be https://discord.com/api/webhooks/...)');
    }
    next.discordWebhookUrl = d;
  }
  if (patch.telegramBotToken !== undefined) {
    const tok = typeof patch.telegramBotToken === 'string' ? patch.telegramBotToken.trim() : '';
    if (!isValidTelegramBotToken(tok)) {
      throw new Error('invalid Telegram bot token');
    }
    next.telegramBotToken = tok;
  }
  if (patch.telegramChatId !== undefined) {
    const cid = typeof patch.telegramChatId === 'string' ? patch.telegramChatId.trim() : '';
    if (!isValidTelegramChatId(cid)) {
      throw new Error('invalid Telegram chat ID');
    }
    next.telegramChatId = cid;
  }
  if (typeof patch.stealthMode === 'boolean') {
    next.stealthMode = patch.stealthMode;
  }
  if (patch.stealthLevel !== undefined) {
    const lvl = normalizeStealthLevel(patch.stealthLevel, null);
    if (!lvl) {
      throw new Error('invalid stealthLevel (allowed: standard, strict, paranoid)');
    }
    next.stealthLevel = lvl;
  }
  if (typeof patch.stealthRequireProxy === 'boolean') {
    next.stealthRequireProxy = patch.stealthRequireProxy;
  }
  if (patch.stealthPlatforms && typeof patch.stealthPlatforms === 'object') {
    next.stealthPlatforms = normalizeStealthPlatforms({
      ...cur.stealthPlatforms,
      ...patch.stealthPlatforms,
    });
  }
  if (typeof patch.ytdlpJsRuntime === 'boolean') {
    next.ytdlpJsRuntime = patch.ytdlpJsRuntime;
  }
  if (patch.ytdlpImpersonate !== undefined) {
    const imp = normalizeYtDlpImpersonate(patch.ytdlpImpersonate, null);
    if (imp === null) {
      throw new Error('invalid ytdlpImpersonate (allowed: chrome, firefox, safari, edge, or empty)');
    }
    next.ytdlpImpersonate = imp;
  }
  if (patch.ytdlpChannel !== undefined) {
    const ch = normalizeYtDlpChannel(patch.ytdlpChannel, null);
    if (!ch) {
      throw new Error('invalid ytdlpChannel (allowed: stable, nightly)');
    }
    next.ytdlpChannel = ch;
  }
  if (patch.ytdlpCookiesFromBrowser !== undefined) {
    const br = normalizeYtDlpCookiesBrowser(patch.ytdlpCookiesFromBrowser, null);
    if (br === null) {
      throw new Error('invalid ytdlpCookiesFromBrowser (allowed: chrome, edge, firefox, brave, opera, vivaldi, safari, or empty)');
    }
    next.ytdlpCookiesFromBrowser = br;
  }
  if (patch.ytdlpExtractorArgs !== undefined) {
    next.ytdlpExtractorArgs = sanitizeYtDlpExtractorArgs(typeof patch.ytdlpExtractorArgs === 'string' ? patch.ytdlpExtractorArgs : '');
  }
  if (typeof patch.ytdlpLiveFromStart === 'boolean') {
    next.ytdlpLiveFromStart = patch.ytdlpLiveFromStart;
  }
  if (typeof patch.ytdlpAllowVod === 'boolean') {
    next.ytdlpAllowVod = patch.ytdlpAllowVod;
  }
  if (typeof patch.ytdlpDownloadSubtitles === 'boolean') {
    next.ytdlpDownloadSubtitles = patch.ytdlpDownloadSubtitles;
  }
  if (typeof patch.tiktokProcessInitialData === 'boolean') {
    next.tiktokProcessInitialData = patch.tiktokProcessInitialData;
  }
  if (typeof patch.tiktokExtendedGiftInfo === 'boolean') {
    next.tiktokExtendedGiftInfo = patch.tiktokExtendedGiftInfo;
  }
  if (typeof patch.tiktokUseMobileWs === 'boolean') {
    next.tiktokUseMobileWs = patch.tiktokUseMobileWs;
  }
  if (typeof patch.notifyOnPkStart === 'boolean') {
    next.notifyOnPkStart = patch.notifyOnPkStart;
  }
  if (typeof patch.notifyOnStreamSuspended === 'boolean') {
    next.notifyOnStreamSuspended = patch.notifyOnStreamSuspended;
  }
  if (patch.notifyBigGiftDiamonds !== undefined) {
    next.notifyBigGiftDiamonds = Math.floor(clampNum(patch.notifyBigGiftDiamonds, 0, 1000000, cur.notifyBigGiftDiamonds));
  }
  const explicitKeys = new Set();
  for (const k of ENV_SECRET_KEYS) {
    if (patch[k] !== undefined) explicitKeys.add(k);
  }
  saveSettings(next, explicitKeys);
  for (const fn of changeListeners) {
    try { fn(next); } catch {}
  }
  return getPublicSettings();
}

module.exports = {
  APP_ROOT,
  DEFAULT_RECORDINGS_DIR,
  isSameOrSubPath,
  isBlockedSystemOrAppPath,
  validateRecordingsDirPath,
  validateRecordingsDir,
  STEALTH_PLATFORMS_LIST,
  STEALTH_LEVELS,
  YTDLP_IMPERSONATE_TARGETS,
  YTDLP_CHANNELS,
  YTDLP_COOKIE_BROWSERS,
  normalizeStealthPlatforms,
  normalizeStealthLevel,
  normalizeYtDlpImpersonate,
  normalizeYtDlpChannel,
  normalizeYtDlpCookiesBrowser,
  sanitizeYtDlpExtractorArgs,
  parseEnvNumber,
  parseEnvBoolFlag,
  parseProxyList,
  isValidProxyUrl,
  maskProxyUrl,
  isValidDiscordWebhookUrl,
  maskDiscordWebhook,
  isValidTelegramBotToken,
  isValidTelegramChatId,
  getSettings,
  getPublicSettings,
  updateSettings,
  onSettingsChange,
};
