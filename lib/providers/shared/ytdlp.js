// lib/providers/shared/ytdlp.js — Shared yt-dlp JSON metadata fetcher for live providers.

const { execFile } = require('child_process');
const { resolveYtDlp, buildYtDlpBaseArgs, pickBestYtDlpHlsUrl } = require('../../ytdlp-runtime');
const { safeError } = require('../../utils/paths');
const { withTempCookieFile } = require('../../utils/cookies');

function defaultYtDlpExec(bin, args, timeoutMs = 15_000, maxBuffer = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer }, (err, stdout) => {
      if (err) return reject(new Error(safeError(err)));
      resolve(stdout);
    });
  });
}

function toFiniteNumberOrNull(raw, { positiveOnly = false } = {}) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (positiveOnly && n <= 0) return null;
  return n;
}

function createYtDlpFetcher({
  platform,
  isAllowedHost,
  defaultCookieDomain = '',
  timeoutMs = 15_000,
  buildExtraArgs = null,
  mapInfo = null,
}) {
  if (typeof isAllowedHost !== 'function') {
    throw new Error(`createYtDlpFetcher(${platform}): isAllowedHost is required`);
  }

  return async function fetchViaYtDlp(channelUrl, opts = {}) {
    if (!channelUrl) return null;
    let parsedUrl;
    try {
      parsedUrl = new URL(channelUrl);
    } catch {
      return null;
    }
    const host = parsedUrl.hostname.toLowerCase();
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || !isAllowedHost(host)) {
      return null;
    }

    const {
      ytDlpExec,
      cookie = '',
      cookieDomain = defaultCookieDomain,
      isAnon = true,
    } = opts;

    const runner = typeof ytDlpExec === 'function'
      ? ytDlpExec
      : (bin, args) => defaultYtDlpExec(bin, args, timeoutMs);
    const bin = typeof ytDlpExec === 'function' ? 'yt-dlp' : resolveYtDlp();
    if (!bin) return null;

    const useAnon = Boolean(isAnon);
    const runWithCookies = (cookieFile) => {
      const extraArgs = typeof buildExtraArgs === 'function' ? buildExtraArgs(opts) : [];
      const args = [
        ...buildYtDlpBaseArgs({ isAnon: useAnon, cookieFile, platform }),
        ...extraArgs,
        '-j',
        '--',
        channelUrl,
      ];
      return runner(bin, args);
    };

    const stdout = !useAnon && cookie && cookieDomain
      ? await withTempCookieFile(cookie, cookieDomain, runWithCookies)
      : await runWithCookies(null);

    const info = JSON.parse(String(stdout || '').trim().split(/\r?\n/)[0] || '{}');
    const hlsUrl = pickBestYtDlpHlsUrl(info);

    const base = {
      isLive: Boolean(info.is_live && hlsUrl),
      playbackUrl: hlsUrl,
      id: info.id || null,
      title: info.title || null,
      uploader: info.uploader || info.channel || null,
      viewerCount: toFiniteNumberOrNull(info.concurrent_view_count),
      thumbnail: info.thumbnail || null,
      startedAtUnix: toFiniteNumberOrNull(info.release_timestamp, { positiveOnly: true }),
    };

    return typeof mapInfo === 'function' ? mapInfo(info, base, opts) : base;
  };
}

module.exports = {
  defaultYtDlpExec,
  toFiniteNumberOrNull,
  createYtDlpFetcher,
};
