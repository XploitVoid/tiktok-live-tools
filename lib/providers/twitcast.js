// lib/providers/twitcast.js — TwitCasting Live provider (Streamserver/Frontend API + yt-dlp fallback).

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

const API_CACHE_TTL_MS = Number(process.env.TWITCAST_API_CACHE_MS) || 5000;

const RESERVED_TWITCAST_PATHS = new Set([
  'index.php', 'streamserver.php', 'happyman.php', 'live', 'search',
  'login', 'about', 'help', 'categories', 'ranking', 'api', 'privacy', 'terms',
]);

function isAllowedTwitcastHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'twitcasting.tv' ||
    h.endsWith('.twitcasting.tv') ||
    h === 'twitcasting.jp' ||
    h.endsWith('.twitcasting.jp')
  );
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*(?:twitcasting\.tv|twitcasting\.jp)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (!isAllowedTwitcastHost(host)) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      s = parts[0] || '';
    } catch {
      return '';
    }
  }

  const userId = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!/^(?:[a-z]{1,2}:)?[a-z0-9_.-]{1,40}$/.test(userId)) return '';
  if (userId.startsWith('.') || /^\.+$/.test(userId) || userId.includes('..')) return '';
  if (RESERVED_TWITCAST_PATHS.has(userId)) return '';
  return userId;
}

const formatTwitcastCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'twitcast',
  label: 'TwitCasting',
  referer: 'https://twitcasting.tv/',
  origin: 'https://twitcasting.tv',
  isAllowedHost: isAllowedTwitcastHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'twitcast',
  isAllowedHost: isAllowedTwitcastHost,
  defaultCookieDomain: '.twitcasting.tv',
});

async function resolveStreamserverStreams(ss, requester, usePublicFetcher = false, userId = '') {
  const rawMap = ss?.['tc-hls']?.streams || ss?.hls?.streams || null;
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    const high = normalizeHttpsUrl(rawMap.high);
    const medium = normalizeHttpsUrl(rawMap.medium);
    const low = normalizeHttpsUrl(rawMap.low);
    const hlsByQuality = {};
    const qualities = [];
    if (high) {
      hlsByQuality.origin = high;
      qualities.push({ name: 'High', sdkKey: 'origin', level: 100 });
    }
    if (medium) {
      hlsByQuality.hd = medium;
      qualities.push({ name: 'Medium', sdkKey: 'hd', level: 60 });
    }
    if (low) {
      hlsByQuality.sd = low;
      qualities.push({ name: 'Low', sdkKey: 'sd', level: 40 });
    }
    const hls = high || medium || low || null;
    if (hls) {
      return {
        hls,
        hlsByQuality,
        flv: {},
        cmaf: {},
        hevc: { hls: {}, flv: {}, cmaf: {} },
        qualities,
        hevcQualities: [],
      };
    }
  }

  let fallbackHostUrl = null;
  if (ss?.hls?.host) {
    const rawHost = String(ss.hls.host).replace(/^https?:\/\//i, '').replace(/\/+.*$/, '').trim();
    if (/^[a-z0-9.-]+$/i.test(rawHost) && isAllowedTwitcastHost(rawHost)) {
      const pathPart = userId ? `/${encodeURIComponent(userId)}/metastream.m3u8?video=1` : '/metastream.m3u8?video=1';
      try {
        const parsed = new URL(`https://${rawHost}${pathPart}`);
        if (parsed.hostname.toLowerCase() === rawHost.toLowerCase()) {
          fallbackHostUrl = parsed.toString();
        }
      } catch {}
    }
  }
  const singleUrl = fallbackHostUrl || normalizeHttpsUrl(ss?.hls?.url || ss?.['tc-hls']?.url);
  return resolveHlsPlaylist(singleUrl, requester, { referer: 'https://twitcasting.tv/', usePublicFetcher });
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawUser, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const userId = normalizeUsername(rawUser);
  if (!userId) throw new Error('invalid twitcast username');

  const anon = shouldUseAnonymous('twitcast', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${userId}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'twitcast')?.sessionId : accounts.getActivePlatformCredential('twitcast'));
    const cookie = formatTwitcastCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let ss = null;
    let primaryErr = null;
    try {
      const ssRes = await requester(`https://twitcasting.tv/streamserver.php?target=${encodeURIComponent(userId)}&mode=client`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (ssRes?.ok && ssRes.text) {
        ss = JSON.parse(ssRes.text);
      } else if (Number(ssRes?.status || 0) !== 404) {
        primaryErr = new Error(`TwitCasting API HTTP ${ssRes?.status || 0}`);
      }
    } catch (e) {
      primaryErr = e;
    }

    let isLiveFlag = Boolean(ss?.movie?.live);
    let movieId = ss?.movie?.id ? String(ss.movie.id) : null;
    let title = null;
    let viewerCount = null;
    let coverUrl = null;
    let startedAtUnix = null;
    let nickname = null;
    let avatarThumb;

    // Best-effort metadata via frontendapi
    try {
      const metaRes = await requester(`https://frontendapi.twitcasting.tv/users/${encodeURIComponent(userId)}/latest-movie`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (metaRes?.ok && metaRes.text) {
        const meta = JSON.parse(metaRes.text);
        const mv = meta?.movie || null;
        const usr = meta?.user || null;
        if (mv) {
          if (!movieId && mv.id) movieId = String(mv.id);
          if (typeof mv.is_on_live === 'boolean' && ss == null) isLiveFlag = mv.is_on_live;
          if (mv.title) title = mv.title;
          if (mv.current_view_count != null && Number.isFinite(Number(mv.current_view_count))) {
            viewerCount = Number(mv.current_view_count);
          }
          if (mv.thumbnail_url) coverUrl = normalizeHttpsUrl(mv.thumbnail_url);
          if (mv.created != null && Number.isFinite(Number(mv.created)) && Number(mv.created) > 0) {
            startedAtUnix = Number(mv.created);
          }
        }
        if (usr) {
          nickname = usr.name || null;
          avatarThumb = normalizeHttpsUrl(usr.image) || undefined;
        }
      }
    } catch {
      // Best-effort metadata
    }

    const usePublicM3u8 = typeof fetchImpl !== 'function';
    let streams = null;
    if (isLiveFlag && ss) {
      streams = await resolveStreamserverStreams(ss, requester, usePublicM3u8, userId);
    }

    const needYtDlp = (!ss && primaryErr) || (isLiveFlag && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://twitcasting.tv/${encodeURIComponent(userId)}`, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          streams = await resolveHlsPlaylist(ytd.playbackUrl, requester, { referer: 'https://twitcasting.tv/', usePublicFetcher: usePublicM3u8 });
          if (!movieId && ytd.id) movieId = String(ytd.id);
          if (!title && ytd.title) title = ytd.title;
          if (!nickname && ytd.uploader) nickname = ytd.uploader;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalizeHttpsUrl(ytd.thumbnail);
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!ss && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: userId,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      movieId,
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      nickname,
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
    platform: 'twitcast',
    username,
    data,
    streams,
    roomId: data?.movieId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: data?.nickname || username,
      uniqueId: username,
      verified: false,
      followers: null,
      avatarThumb: data?.avatarThumb || undefined,
    },
  });
}

module.exports = {
  id: 'twitcast',
  label: 'TwitCasting',
  referer: 'https://twitcasting.tv/',
  aliases: ['twitcasting'],
  hosts: ['twitcasting.tv', 'twitcasting.jp'],
  capabilities: { chat: false },
  normalizeUsername,
  formatTwitcastCookie,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
