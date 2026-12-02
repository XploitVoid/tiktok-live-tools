// lib/providers/younow.js — YouNow Live provider (Broadcast REST API + yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { createYtDlpFetcher } = require('./shared/ytdlp');
const { resolveHlsPlaylist } = require('./shared/hls');
const {
  stripCookieControlChars,
  normalizeHttpsUrl,
  isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');

const API_CACHE_TTL_MS = Number(process.env.YOUNOW_API_CACHE_MS) || 5000;

const RESERVED_YOUNOW_PATHS = new Set([
  'explore', 'trending', 'moments', 'login', 'signup', 'settings',
  'about', 'terms', 'privacy', 'help', 'api', 'channel',
]);

function isAllowedYouNowHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'younow.com' ||
    h.endsWith('.younow.com') ||
    h === 'younow.tv' ||
    h.endsWith('.younow.tv')
  );
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*younow\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'younow.com' && !host.endsWith('.younow.com')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      s = parts[0] || '';
    } catch {
      return '';
    }
  }

  const user = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,50}$/.test(user)) return '';
  if (user.startsWith('.') || /^\.+$/.test(user) || user.includes('..')) return '';
  if (RESERVED_YOUNOW_PATHS.has(user)) return '';
  return user;
}

const formatYouNowCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'younow',
  label: 'YouNow',
  referer: 'https://www.younow.com/',
  origin: 'https://www.younow.com',
  isAllowedHost: isAllowedYouNowHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'younow',
  isAllowedHost: (host) => host === 'younow.com' || host.endsWith('.younow.com'),
  defaultCookieDomain: '.younow.com',
});

const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function extractYouNowHlsUrl(json) {
  const direct = json?.media?.hls || json?.hls;
  if (typeof direct === 'string' && direct.trim()) {
    try {
      const u = new URL(direct.trim().startsWith('http://') ? `https://${direct.trim().slice(7)}` : direct.trim());
      if (u.protocol === 'https:' && !u.username && !u.password) return u.toString();
    } catch {}
  }
  const m = json?.media;
  if (m && m.host && m.app && m.stream) {
    const host = String(m.host).trim().toLowerCase();
    const app = String(m.app).replace(/^\/+|\/+$/g, '');
    const stream = String(m.stream).replace(/^\/+|\/+$/g, '');
    if (VALID_HOSTNAME_RE.test(host) && isAllowedYouNowHost(host) && app && stream) {
      try {
        const u = new URL(`https://${host}/${encodeURIComponent(app)}/${encodeURIComponent(stream)}/playlist.m3u8`);
        if (u.protocol === 'https:' && !u.username && !u.password && isAllowedYouNowHost(u.hostname)) {
          return u.toString();
        }
      } catch {}
    }
  }
  return null;
}

function parseStartedAtUnix(raw) {
  if (raw == null || raw === '') return null;
  if (Number.isFinite(Number(raw)) && Number(raw) > 0) {
    const n = Number(raw);
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  }
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return null;
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawUsername, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const username = normalizeUsername(rawUsername);
  if (!username) throw new Error('invalid younow username');

  const anon = shouldUseAnonymous('younow', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${username}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'younow')?.sessionId : accounts.getActivePlatformCredential('younow'));
    const cookie = formatYouNowCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let json = null;
    let primaryErr = null;
    try {
      const res = await requester(`https://api.younow.com/php/api/broadcast/info/user=${encodeURIComponent(username)}`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (res?.ok && res.text) {
        json = JSON.parse(res.text);
      } else if (Number(res?.status || 0) !== 404) {
        primaryErr = new Error(`YouNow API HTTP ${res?.status || 0}`);
      }
    } catch (e) {
      primaryErr = e;
    }

    const errCode = Number(json?.errorCode || 0);
    const hasBroadcast = Boolean(json && errCode === 0 && json.broadcastId);
    let hlsUrl = hasBroadcast ? extractYouNowHlsUrl(json) : null;
    let isLiveFlag = Boolean(hasBroadcast && hlsUrl);
    let roomId = json?.broadcastId ? String(json.broadcastId) : null;
    let title =
      json?.title ||
      json?.broadcastTitle ||
      (Array.isArray(json?.tags) && json.tags.length ? json.tags.map((tag) => `#${tag}`).join(' ') : null);
    let viewerCount = json?.viewers != null && Number.isFinite(Number(json.viewers)) ? Number(json.viewers) : null;
    let startedAtUnix = parseStartedAtUnix(json?.dateStarted);
    let coverUrl =
      (typeof json?.broadcastThumbnail === 'string' && /^https:\/\//i.test(json.broadcastThumbnail) ? json.broadcastThumbnail : null) ||
      (roomId ? `https://ynassets.younow.com/broadcastdynamic/live/${encodeURIComponent(roomId)}/${encodeURIComponent(roomId)}.jpg` : null);
    let nickname = json?.username || json?.profile || username;
    const uniqueId = json?.profile || username;
    const followers = json?.fans != null && Number.isFinite(Number(json.fans)) ? Number(json.fans) : null;
    const avatarThumb = json?.userId
      ? `https://ynassets.younow.com/user/live/${encodeURIComponent(String(json.userId))}/${encodeURIComponent(String(json.userId))}.jpg`
      : undefined;

    const usePublicM3u8 = typeof fetchImpl !== 'function';
    let streams = null;
    if (isLiveFlag && hlsUrl) {
      streams = await resolveHlsPlaylist(hlsUrl, requester, { referer: 'https://www.younow.com/', usePublicFetcher: usePublicM3u8 });
    }

    const needYtDlp = (!json && primaryErr) || (hasBroadcast && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://www.younow.com/${encodeURIComponent(username)}`, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          hlsUrl = ytd.playbackUrl;
          streams = await resolveHlsPlaylist(ytd.playbackUrl, requester, { referer: 'https://www.younow.com/', usePublicFetcher: usePublicM3u8 });
          if (!roomId && ytd.id) roomId = String(ytd.id);
          if (!title && ytd.title) title = ytd.title;
          if (ytd.uploader) nickname = ytd.uploader;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalizeHttpsUrl(ytd.thumbnail);
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!json && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      roomId,
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      nickname,
      uniqueId,
      followers,
      avatarThumb,
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, { fallbackAudioOnHls: true });
}

function buildSummary(username, data, streams) {
  return buildStandardSummary({
    platform: 'younow',
    username,
    data,
    streams,
    roomId: data?.roomId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: data?.nickname || username,
      uniqueId: data?.uniqueId || username,
      verified: false,
      followers: data?.followers ?? null,
      avatarThumb: data?.avatarThumb || undefined,
    },
  });
}

module.exports = {
  id: 'younow',
  label: 'YouNow',
  referer: 'https://www.younow.com/',
  aliases: [],
  hosts: ['younow.com'],
  capabilities: { chat: false },
  normalizeUsername,
  formatYouNowCookie,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
