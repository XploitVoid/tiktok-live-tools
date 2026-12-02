// lib/providers/rutube.js — RUTUBE Live provider (Play Options API + yt-dlp fallback).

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

const API_CACHE_TTL_MS = Number(process.env.RUTUBE_API_CACHE_MS) || 5000;

const RESERVED_RUTUBE_PATHS = new Set([
  'video', 'live', 'channel', 'play', 'embed', 'u', 'api', 'feeds', 'search', 'login',
]);

function isAllowedRutubeHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'rutube.ru' ||
    h.endsWith('.rutube.ru') ||
    h === 'rtbcdn.ru' ||
    h.endsWith('.rtbcdn.ru') ||
    h === 'rutubelist.ru' ||
    h.endsWith('.rutubelist.ru')
  );
}

function isRutubeCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'rutube.ru' || h.endsWith('.rutube.ru');
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*rutube\.ru\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'rutube.ru' && !host.endsWith('.rutube.ru')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      const first = (parts[0] || '').toLowerCase();
      const second = (parts[1] || '').toLowerCase();
      if (first === 'video' && /^[a-z0-9]{8,40}$/i.test(parts[1] || '')) {
        return `v_${parts[1].toLowerCase()}`;
      }
      if ((first === 'live' || first === 'play') && (second === 'video' || second === 'embed') && /^[a-z0-9]{8,40}$/i.test(parts[2] || '')) {
        return `v_${parts[2].toLowerCase()}`;
      }
      if (first === 'channel' && /^[1-9]\d{0,15}$/.test(parts[1] || '')) {
        return `c_${parts[1]}`;
      }
      if (first === 'u' && parts[1]) {
        const slug = parts[1].replace(/^@/, '').toLowerCase();
        return /^[a-z0-9._-]{2,60}$/.test(slug) && !slug.startsWith('.') && !slug.includes('..') ? `u_${slug}` : '';
      }
      return '';
    } catch {
      return '';
    }
  }

  s = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim();
  if (/^v_[a-z0-9]{8,40}$/i.test(s)) return `v_${s.slice(2).toLowerCase()}`;
  if (/^c_[1-9]\d{0,15}$/.test(s)) return s;
  if (/^u_[a-z0-9._-]{2,60}$/i.test(s)) {
    const slug = s.slice(2).toLowerCase();
    return !slug.startsWith('.') && !slug.includes('..') ? `u_${slug}` : '';
  }
  if (/^[a-f0-9]{32}$/i.test(s)) return `v_${s.toLowerCase()}`;
  if (/^[1-9]\d{0,15}$/.test(s)) return `c_${s}`;
  const slug = s.toLowerCase();
  if (!/^[a-z0-9._-]{2,60}$/.test(slug)) return '';
  if (slug.startsWith('.') || /^\.+$/.test(slug) || slug.includes('..')) return '';
  if (RESERVED_RUTUBE_PATHS.has(slug)) return '';
  return `u_${slug}`;
}

function buildTargetUrl(target) {
  if (target.startsWith('v_')) return `https://rutube.ru/video/${encodeURIComponent(target.slice(2))}/`;
  if (target.startsWith('c_')) return `https://rutube.ru/channel/${encodeURIComponent(target.slice(2))}/`;
  if (target.startsWith('u_')) return `https://rutube.ru/u/${encodeURIComponent(target.slice(2))}/`;
  return `https://rutube.ru/u/${encodeURIComponent(target)}/`;
}

const formatRutubeCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'rutube',
  label: 'RUTUBE',
  referer: 'https://rutube.ru/',
  origin: 'https://rutube.ru',
  isAllowedHost: isAllowedRutubeHost,
  isCookieHost: isRutubeCookieHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'rutube',
  isAllowedHost: isRutubeCookieHost,
  defaultCookieDomain: '.rutube.ru',
});

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawTarget, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const target = normalizeUsername(rawTarget);
  if (!target) throw new Error('invalid rutube channel or video');

  const anon = shouldUseAnonymous('rutube', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${target}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'rutube')?.sessionId : accounts.getActivePlatformCredential('rutube'));
    const cookie = formatRutubeCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let videoId = target.startsWith('v_') ? target.slice(2) : null;
    let channelId = target.startsWith('c_') ? target.slice(2) : null;
    let primaryErr = null;
    let apiResolved = false;

    if (!videoId && target.startsWith('u_')) {
      const slug = target.slice(2);
      try {
        const userRes = await requester(`https://rutube.ru/api/profile/user/${encodeURIComponent(slug)}/?format=json`, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (userRes?.ok && userRes.text) {
          const uJson = JSON.parse(userRes.text);
          if (uJson?.id) channelId = String(uJson.id);
          apiResolved = true;
        } else if (Number(userRes?.status || 0) !== 404) {
          primaryErr = new Error(`RUTUBE profile HTTP ${userRes?.status || 0}`);
        }
      } catch (e) {
        primaryErr = e;
      }
    }

    if (!videoId && channelId) {
      try {
        const listRes = await requester(`https://rutube.ru/api/video/person/${encodeURIComponent(channelId)}/?format=json&origin__type=live`, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (listRes?.ok && listRes.text) {
          apiResolved = true;
          const lJson = JSON.parse(listRes.text);
          const results = Array.isArray(lJson?.results) ? lJson.results : [];
          const liveItem = results.find((v) => v && (v.is_livestream || v.is_live)) || results[0];
          if (liveItem?.id) videoId = String(liveItem.id);
        } else if (Number(listRes?.status || 0) !== 404) {
          primaryErr = new Error(`RUTUBE channel HTTP ${listRes?.status || 0}`);
        }
      } catch (e) {
        primaryErr = e;
      }
    }

    let optsJson = null;
    if (videoId) {
      try {
        const optsRes = await requester(
          `https://rutube.ru/api/play/options/${encodeURIComponent(videoId)}/?no_404=true&referer=https%3A%2F%2Frutube.ru&pver=v2`,
          { method: 'GET', headers: reqHeaders },
        );
        if (optsRes?.ok && optsRes.text) {
          apiResolved = true;
          optsJson = JSON.parse(optsRes.text);
        } else if (Number(optsRes?.status || 0) !== 404) {
          primaryErr = new Error(`RUTUBE options HTTP ${optsRes?.status || 0}`);
        }
      } catch (e) {
        primaryErr = e;
      }
    }

    const hlsCandidates = optsJson?.live_streams?.hls;
    let hlsUrl = normalizeHttpsUrl(
      (Array.isArray(hlsCandidates) && hlsCandidates[0]?.url) ||
      (optsJson?.is_livestream ? optsJson?.video_balancer?.m3u8 : null),
    );
    let isLiveFlag = Boolean(
      hlsUrl &&
      ((Array.isArray(hlsCandidates) && hlsCandidates.length > 0) || optsJson?.is_livestream === true),
    );

    let title = optsJson?.title || null;
    let coverUrl = normalizeHttpsUrl(optsJson?.thumbnail_url);
    let author = optsJson?.author?.name || null;
    let avatarThumb = normalizeHttpsUrl(optsJson?.author?.avatar_url) || undefined;
    let viewerCount = optsJson?.watching_now != null && Number.isFinite(Number(optsJson.watching_now))
      ? Number(optsJson.watching_now)
      : null;
    let startedAtUnix = null;
    const rawDate = optsJson?.publication_ts || optsJson?.created_ts;
    if (rawDate) {
      const ms = Date.parse(rawDate);
      if (Number.isFinite(ms) && ms > 0) startedAtUnix = Math.floor(ms / 1000);
    }

    const usePublicM3u8 = typeof fetchImpl !== 'function';
    let streams = null;
    if (isLiveFlag && hlsUrl) {
      streams = await resolveHlsPlaylist(hlsUrl, requester, { referer: 'https://rutube.ru/', usePublicFetcher: usePublicM3u8 });
    }

    const needYtDlp = (!apiResolved && primaryErr) || (isLiveFlag && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      const ytdUrl = videoId
        ? `https://rutube.ru/video/${encodeURIComponent(videoId)}/`
        : buildTargetUrl(target);
      try {
        const ytd = await fetchViaYtDlp(ytdUrl, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          hlsUrl = ytd.playbackUrl;
          streams = await resolveHlsPlaylist(ytd.playbackUrl, requester, { referer: 'https://rutube.ru/', usePublicFetcher: usePublicM3u8 });
          if (!videoId && ytd.id) videoId = String(ytd.id);
          if (!title && ytd.title) title = ytd.title;
          if (!author && ytd.uploader) author = ytd.uploader;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalizeHttpsUrl(ytd.thumbnail);
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!apiResolved && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: target,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      videoId,
      title,
      coverUrl,
      author,
      avatarThumb,
      viewerCount,
      startedAtUnix,
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, { fallbackAudioOnHls: true });
}

function buildSummary(username, data, streams) {
  const cleanHandle = username.replace(/^(?:v_|c_|u_)/, '');
  return buildStandardSummary({
    platform: 'rutube',
    username,
    data,
    streams,
    roomId: data?.videoId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: data?.author || cleanHandle,
      uniqueId: cleanHandle,
      verified: false,
      followers: null,
      avatarThumb: data?.avatarThumb || undefined,
    },
  });
}

module.exports = {
  id: 'rutube',
  label: 'RUTUBE',
  referer: 'https://rutube.ru/',
  aliases: [],
  hosts: ['rutube.ru'],
  capabilities: { chat: false },
  normalizeUsername,
  formatRutubeCookie,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
