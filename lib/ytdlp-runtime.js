// lib/ytdlp-runtime.js — Shared yt-dlp runtime builder, binary status/updater, header sanitizer, and live_chat.json converter.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { getSettings, updateSettings, sanitizeYtDlpExtractorArgs, normalizeYtDlpChannel } = require('./settings');
const { getStealthYtDlpArgs } = require('./stealth');
const { getActiveProxyUrl } = require('./proxy-config');
const { isPrivateHostname, isValidStreamUrl, atomicWriteFileSync } = require('./utils');
const { dataPath } = require('./data-dir');

const PROJECT_BIN_DIR = dataPath('bin');
const APP_BIN_DIR = path.resolve(__dirname, '..', 'bin');
const PLUGINS_DIR = dataPath('yt-dlp-plugins');
const MAX_CHAT_JSON_LINES = 200_000;
const MAX_CHAT_JSON_BYTES = 50 * 1024 * 1024;

let cachedVersionInfo = null; // { bin, mtimeMs, version }
let cachedYtDlpPath;
let updateInFlight = false;

function resolveYtDlp() {
  if (process.env.YTDLP_PATH) {
    const p = process.env.YTDLP_PATH.trim();
    return p && fs.existsSync(p) ? p : null;
  }
  const bin = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const localBin = path.join(PROJECT_BIN_DIR, bin);
  if (fs.existsSync(localBin)) return localBin;
  const appBin = path.join(APP_BIN_DIR, bin);
  if (appBin !== localBin && fs.existsSync(appBin)) return appBin;

  if (cachedYtDlpPath !== undefined) {
    if (cachedYtDlpPath === null) return null;
    if (cachedYtDlpPath === bin || fs.existsSync(cachedYtDlpPath)) return cachedYtDlpPath;
  }

  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000 });
    return (cachedYtDlpPath = bin);
  } catch {}

  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe') : '',
      process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'scoop', 'shims', 'yt-dlp.exe') : '',
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return (cachedYtDlpPath = c);
    }
  }

  cachedYtDlpPath = null;
  return null;
}

function sanitizeVideoPassword(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 128);
}

function sanitizeSafeHttpsHeaderUrl(raw, originOnly = false) {
  if (typeof raw !== 'string') return '';
  let s = raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  if (!s) return '';
  if (s.startsWith('//')) s = `https:${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || isPrivateHostname(host)) return '';
    return originOnly ? u.origin : u.toString();
  } catch {
    return '';
  }
}

function sanitizeHttpHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v !== 'string') continue;
    const lk = k.toLowerCase();
    if (lk === 'cookie' || lk === 'authorization') continue;
    if (lk === 'referer') {
      const safe = sanitizeSafeHttpsHeaderUrl(v, false);
      if (safe) out.Referer = safe;
    } else if (lk === 'origin') {
      const safe = sanitizeSafeHttpsHeaderUrl(v, true);
      if (safe) out.Origin = safe;
    } else if (lk === 'user-agent' || lk === 'accept-language' || lk === 'accept') {
      const clean = v.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 512);
      if (clean) {
        const canon = lk === 'user-agent' ? 'User-Agent' : lk === 'accept-language' ? 'Accept-Language' : 'Accept';
        out[canon] = clean;
      }
    }
  }
  return out;
}

function parseExtractorArgsList(raw) {
  const clean = sanitizeYtDlpExtractorArgs(raw);
  if (!clean) return [];
  return clean.split(';').map((s) => s.trim()).filter(Boolean).slice(0, 4);
}

function buildYtDlpBaseArgs({
  isAnon = true,
  cookieFile = null,
  platform = 'ytdlp',
  videoPassword = '',
  extractorArgs = '',
  allowBrowserCookies = true,
} = {}) {
  const settings = getSettings();
  const args = ['--no-warnings', '--no-playlist'];

  if (settings.ytdlpJsRuntime !== false && process.execPath) {
    args.push('--js-runtimes', `node:${process.execPath}`);
  }
  if (settings.ytdlpImpersonate) {
    args.push('--impersonate', settings.ytdlpImpersonate);
  }
  if (fs.existsSync(PLUGINS_DIR)) {
    args.push('--plugin-dirs', PLUGINS_DIR);
  }

  const proxyUrl = getActiveProxyUrl();
  if (proxyUrl) {
    args.push('--proxy', proxyUrl);
  }

  if (cookieFile) {
    args.push('--cookies', cookieFile);
  } else if (!isAnon && allowBrowserCookies && settings.ytdlpCookiesFromBrowser) {
    args.push('--cookies-from-browser', settings.ytdlpCookiesFromBrowser);
  } else if (isAnon) {
    args.push(...getStealthYtDlpArgs(true, { platform, impersonate: settings.ytdlpImpersonate || '' }));
  }

  const pwd = sanitizeVideoPassword(videoPassword);
  if (pwd) {
    args.push('--video-password', pwd);
  }

  const mergedExtractorArgs = [];
  const seen = new Set();
  for (const entry of [
    ...parseExtractorArgsList(settings.ytdlpExtractorArgs),
    ...parseExtractorArgsList(extractorArgs),
  ]) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    mergedExtractorArgs.push(entry);
    if (mergedExtractorArgs.length >= 4) break;
  }
  for (const entry of mergedExtractorArgs) {
    args.push('--extractor-args', entry);
  }

  return args;
}

function countPluginsInDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'README.md' || entry.name === '.gitkeep') continue;
      count++;
    }
    return count;
  } catch {
    return 0;
  }
}

function readYtDlpVersion(bin) {
  if (!bin) return null;
  let mtimeMs = 0;
  try {
    if (fs.existsSync(bin)) {
      mtimeMs = fs.statSync(bin).mtimeMs;
    }
  } catch {}
  if (cachedVersionInfo && cachedVersionInfo.bin === bin && cachedVersionInfo.mtimeMs === mtimeMs) {
    return cachedVersionInfo.version;
  }
  try {
    const version = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim();
    cachedVersionInfo = { bin, mtimeMs, version };
    return version;
  } catch {
    return null;
  }
}

function getYtDlpStatus() {
  const bin = resolveYtDlp();
  const settings = getSettings();
  const binDir = bin ? path.resolve(path.dirname(bin)) : '';
  const isProjectLocal = Boolean(
    bin && (binDir === path.resolve(PROJECT_BIN_DIR) || binDir === path.resolve(APP_BIN_DIR)),
  );
  const version = bin ? readYtDlpVersion(bin) : null;

  return {
    installed: Boolean(bin && version),
    path: bin || null,
    isProjectLocal,
    version,
    channel: normalizeYtDlpChannel(settings.ytdlpChannel, 'stable'),
    jsRuntime: settings.ytdlpJsRuntime !== false,
    impersonate: settings.ytdlpImpersonate || '',
    cookiesFromBrowser: settings.ytdlpCookiesFromBrowser || '',
    extractorArgs: settings.ytdlpExtractorArgs || '',
    liveFromStart: Boolean(settings.ytdlpLiveFromStart),
    allowVod: settings.ytdlpAllowVod !== false,
    downloadSubtitles: Boolean(settings.ytdlpDownloadSubtitles),
    pluginsDir: PLUGINS_DIR,
    pluginCount: countPluginsInDir(PLUGINS_DIR),
  };
}

async function updateYtDlpBinary({ channel } = {}) {
  if (updateInFlight) {
    const err = new Error('yt-dlp update is already in progress');
    err.code = 'UPDATE_IN_PROGRESS';
    throw err;
  }
  const settings = getSettings();
  const targetChannel = channel !== undefined
    ? normalizeYtDlpChannel(channel, null)
    : normalizeYtDlpChannel(settings.ytdlpChannel, 'stable');
  if (!targetChannel) {
    const err = new Error('invalid yt-dlp channel (allowed: stable, nightly)');
    err.code = 'INVALID_CHANNEL';
    throw err;
  }

  updateInFlight = true;
  try {
    if (channel !== undefined && targetChannel !== settings.ytdlpChannel) {
      updateSettings({ ytdlpChannel: targetChannel });
    }
    const { installYtDlp } = require('../scripts/install-ytdlp');
    const result = await installYtDlp({ channel: targetChannel, force: true });
    cachedVersionInfo = null;
    cachedYtDlpPath = undefined;
    return {
      ok: true,
      ...result,
      status: getYtDlpStatus(),
    };
  } finally {
    updateInFlight = false;
  }
}

function extractTextRuns(runsOrSimple) {
  if (!runsOrSimple) return '';
  if (typeof runsOrSimple.simpleText === 'string') return runsOrSimple.simpleText;
  if (Array.isArray(runsOrSimple.runs)) {
    return runsOrSimple.runs
      .map((r) => {
        if (!r || typeof r !== 'object') return '';
        if (typeof r.text === 'string') return r.text;
        const shortcut = r.emoji?.shortcuts?.[0];
        if (typeof shortcut === 'string') return shortcut;
        return '';
      })
      .join('');
  }
  return '';
}

async function convertYtDlpLiveChatJsonToEvents(liveChatJsonPath, eventsFilePath, baseStartMs = Date.now()) {
  if (!liveChatJsonPath || !fs.existsSync(liveChatJsonPath)) {
    return { convertedCount: 0 };
  }
  const stat = fs.statSync(liveChatJsonPath);
  if (stat.size > MAX_CHAT_JSON_BYTES) {
    throw new Error('live_chat.json exceeds 50 MB safety limit');
  }

  const linesOut = [];
  let nextId = 1;
  const rl = readline.createInterface({
    input: fs.createReadStream(liveChatJsonPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let lineCount = 0;
  try {
    for await (const rawLine of rl) {
      lineCount++;
      if (lineCount > MAX_CHAT_JSON_LINES) break;
      const line = rawLine.trim();
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }

      const replayAction = parsed?.replayChatItemAction;
      const actions = Array.isArray(replayAction?.actions)
        ? replayAction.actions
        : parsed?.addChatItemAction
          ? [parsed]
          : [];
      const offsetMs = Number(replayAction?.videoOffsetTimeMsec);

      for (const act of actions) {
        const item = act?.addChatItemAction?.item;
        if (!item || typeof item !== 'object') continue;

        const textRenderer = item.liveChatTextMessageRenderer;
        const paidRenderer = item.liveChatPaidMessageRenderer;
        const renderer = textRenderer || paidRenderer;
        if (!renderer) continue;

        const nickname = renderer.authorName?.simpleText || '';
        const uniqueId = renderer.authorExternalChannelId || nickname;
        const comment = extractTextRuns(renderer.message).trim();
        const usec = Number(renderer.timestampUsec);

        let ts = Number(baseStartMs) || Date.now();
        if (Number.isFinite(offsetMs) && offsetMs >= 0 && Number.isFinite(Number(baseStartMs)) && Number(baseStartMs) > 0) {
          ts = Math.round(Number(baseStartMs) + offsetMs);
        } else if (Number.isFinite(usec) && usec > 0) {
          ts = Math.round(usec / 1000);
        }

        if (paidRenderer) {
          const amountLabel = paidRenderer.purchaseAmountText?.simpleText || 'Super Chat';
          const numMatch = String(amountLabel).match(/[\d,.]+/);
          const amountNum = numMatch ? Math.max(1, Math.round(Number(numMatch[0].replace(/,/g, '')))) : 1;
          linesOut.push(JSON.stringify({
            id: nextId++,
            ts,
            type: 'gift',
            user: { nickname: nickname || 'Viewer', uniqueId: uniqueId || 'viewer' },
            giftName: amountLabel,
            repeatCount: 1,
            diamondCount: Number.isFinite(amountNum) ? amountNum : 1,
            ...(comment ? { comment } : {}),
          }));
        } else if (comment) {
          linesOut.push(JSON.stringify({
            id: nextId++,
            ts,
            type: 'chat',
            user: { nickname: nickname || 'Viewer', uniqueId: uniqueId || 'viewer' },
            comment,
          }));
        }
      }
    }
  } finally {
    rl.close();
  }

  if (linesOut.length > 0) {
    atomicWriteFileSync(eventsFilePath, `${linesOut.join('\n')}\n`, 'utf8');
  }
  return { convertedCount: linesOut.length };
}

function isMuxedFormat(f) {
  return Boolean(f && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none');
}

function pickBestYtDlpHlsUrl(info) {
  if (typeof info?.manifest_url === 'string' && /\.m3u8/i.test(info.manifest_url) && isValidStreamUrl(info.manifest_url)) {
    return info.manifest_url;
  }
  if (!Array.isArray(info?.formats)) return null;

  const manifestFormats = info.formats
    .filter((f) => typeof f?.manifest_url === 'string' && /\.m3u8/i.test(f.manifest_url) && isValidStreamUrl(f.manifest_url))
    .sort((a, b) => {
      const vDiff = (b?.vcodec !== 'none' ? 1 : 0) - (a?.vcodec !== 'none' ? 1 : 0);
      if (vDiff !== 0) return vDiff;
      const hDiff = (Number(b?.height) || 0) - (Number(a?.height) || 0);
      if (hDiff !== 0) return hDiff;
      return (Number(b?.tbr) || 0) - (Number(a?.tbr) || 0);
    });
  if (manifestFormats.length > 0) {
    return manifestFormats[0].manifest_url;
  }

  const hlsFormats = info.formats
    .filter((f) => typeof f?.url === 'string' && /m3u8/i.test(String(f.protocol || '') + ' ' + f.url) && isValidStreamUrl(f.url))
    .sort((a, b) => {
      const mDiff = (isMuxedFormat(b) ? 1 : 0) - (isMuxedFormat(a) ? 1 : 0);
      if (mDiff !== 0) return mDiff;
      const vDiff = (b?.vcodec !== 'none' ? 1 : 0) - (a?.vcodec !== 'none' ? 1 : 0);
      if (vDiff !== 0) return vDiff;
      const hDiff = (Number(b?.height) || 0) - (Number(a?.height) || 0);
      if (hDiff !== 0) return hDiff;
      return (Number(b?.tbr) || 0) - (Number(a?.tbr) || 0);
    });
  return hlsFormats[0]?.url || null;
}

function pickBestYtDlpFlvUrl(info) {
  if (!Array.isArray(info?.formats)) return null;
  const flvFormats = info.formats
    .filter((f) => typeof f?.url === 'string' && (/flv/i.test(String(f.ext || '')) || /\.flv(\?|$)/i.test(f.url)) && isValidStreamUrl(f.url))
    .sort((a, b) => {
      const mDiff = (isMuxedFormat(b) ? 1 : 0) - (isMuxedFormat(a) ? 1 : 0);
      if (mDiff !== 0) return mDiff;
      const vDiff = (b?.vcodec !== 'none' ? 1 : 0) - (a?.vcodec !== 'none' ? 1 : 0);
      if (vDiff !== 0) return vDiff;
      const hDiff = (Number(b?.height) || 0) - (Number(a?.height) || 0);
      if (hDiff !== 0) return hDiff;
      return (Number(b?.tbr) || 0) - (Number(a?.tbr) || 0);
    });
  return flvFormats[0]?.url || null;
}

module.exports = {
  PROJECT_BIN_DIR,
  PLUGINS_DIR,
  resolveYtDlp,
  sanitizeVideoPassword,
  sanitizeHttpHeaders,
  parseExtractorArgsList,
  buildYtDlpBaseArgs,
  pickBestYtDlpHlsUrl,
  pickBestYtDlpFlvUrl,
  getYtDlpStatus,
  updateYtDlpBinary,
  convertYtDlpLiveChatJsonToEvents,
};
