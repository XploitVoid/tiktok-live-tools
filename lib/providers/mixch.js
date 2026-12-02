// lib/providers/mixch.js — MixChannel (ミクチャ) Live provider (Web API + yt-dlp fallback).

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

const API_CACHE_TTL_MS = Number(process.env.MIXCH_API_CACHE_MS) || 5000;

function isAllowedMixchHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'mixch.tv' ||
    h.endsWith('.mixch.tv') ||
    h === 'mixch.jp' ||
    h.endsWith('.mixch.jp')
  );
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*(?:mixch\.tv|mixch\.jp)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (!isAllowedMixchHost(host)) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      if (parts[0]?.toLowerCase() === 'u' && parts[1]) {
        s = parts[1];
      } else {
        s = parts[0] || '';
      }
    } catch {
      return '';
    }
  }

  s = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim();
  if (!/^[1-9]\d{0,15}$/.test(s)) return '';
  return s;
}

const formatMixchCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'mixch',
  label: 'MixChannel',
  referer: 'https://mixch.tv/',
  origin: 'https://mixch.tv',
  isAllowedHost: isAllowedMixchHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'mixch',
  isAllowedHost: isAllowedMixchHost,
  defaultCookieDomain: '.mixch.tv',
});

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawId, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const userId = normalizeUsername(rawId);
  if (!userId) throw new Error('invalid mixch user id');

  const anon = shouldUseAnonymous('mixch', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${userId}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'mixch')?.sessionId : accounts.getActivePlatformCredential('mixch'));
    const cookie = formatMixchCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let json = null;
    let primaryErr = null;
    try {
      const res = await requester(`https://mixch.tv/api-web/users/${encodeURIComponent(userId)}/live`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (res?.ok && res.text) {
        json = JSON.parse(res.text);
      } else if (Number(res?.status || 0) !== 404) {
        primaryErr = new Error(`MixChannel API HTTP ${res?.status || 0}`);
      }
    } catch (e) {
      primaryErr = e;
    }

    const liveObj = json?.live && typeof json.live === 'object' ? json.live : (json || {});
    const broadcaster = json?.broadcaster && typeof json.broadcaster === 'object' ? json.broadcaster : (json || {});
    let hlsUrl = normalizeHttpsUrl(liveObj?.hls || json?.hls);
    const statusOk = liveObj?.status !== 0 && liveObj?.status !== 'ended' && liveObj?.is_live !== false;
    let isLiveFlag = Boolean(hlsUrl && statusOk);

    let roomId = liveObj?.id ? String(liveObj.id) : null;
    let title = liveObj?.title || json?.title || null;
    const rawViewers = liveObj?.viewer ?? liveObj?.viewers ?? json?.viewer;
    let viewerCount = rawViewers != null && rawViewers !== '' && Number.isFinite(Number(rawViewers)) ? Number(rawViewers) : null;
    const rawStarted = liveObj?.started ?? json?.started;
    let startedAtUnix = rawStarted != null && Number.isFinite(Number(rawStarted)) && Number(rawStarted) > 0
      ? (Number(rawStarted) > 1e12 ? Math.floor(Number(rawStarted) / 1000) : Math.floor(Number(rawStarted)))
      : null;
    let coverUrl = normalizeHttpsUrl(liveObj?.thumbnail_url || liveObj?.cover || broadcaster?.profile_image_url);
    let nickname = broadcaster?.name || json?.name || null;
    let avatarThumb = normalizeHttpsUrl(broadcaster?.profile_image_url || json?.profile_image_url) || undefined;
    let followers = broadcaster?.fan_count != null && Number.isFinite(Number(broadcaster.fan_count))
      ? Number(broadcaster.fan_count)
      : null;

    if (!nickname) {
      try {
        const userRes = await requester(`https://mixch.tv/api-web/users/${encodeURIComponent(userId)}`, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (userRes?.ok && userRes.text) {
          const uJson = JSON.parse(userRes.text);
          if (uJson?.name) nickname = uJson.name;
          if (!avatarThumb && uJson?.profile_image_url) avatarThumb = normalizeHttpsUrl(uJson.profile_image_url) || undefined;
          if (followers == null && uJson?.fan_count != null && Number.isFinite(Number(uJson.fan_count))) {
            followers = Number(uJson.fan_count);
          }
        }
      } catch {
        // Best-effort profile lookup
      }
    }

    const usePublicM3u8 = typeof fetchImpl !== 'function';
    let streams = null;
    if (isLiveFlag && hlsUrl) {
      streams = await resolveHlsPlaylist(hlsUrl, requester, { referer: 'https://mixch.tv/', usePublicFetcher: usePublicM3u8 });
    }

    const liveIndicated = Boolean(json && liveObj && (liveObj.id || liveObj.status === 1 || liveObj.is_live === true) && statusOk);
    const needYtDlp = (!json && primaryErr) || (liveIndicated && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://mixch.tv/u/${encodeURIComponent(userId)}/live`, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          hlsUrl = ytd.playbackUrl;
          streams = await resolveHlsPlaylist(ytd.playbackUrl, requester, { referer: 'https://mixch.tv/', usePublicFetcher: usePublicM3u8 });
          if (!roomId && ytd.id) roomId = String(ytd.id);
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

    if (!json && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: userId,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      roomId,
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      nickname: nickname || userId,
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
    platform: 'mixch',
    username,
    data,
    streams,
    roomId: data?.roomId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
  });
}

module.exports = {
  id: 'mixch',
  label: 'MixChannel',
  referer: 'https://mixch.tv/',
  aliases: ['mixchannel', 'mikucha'],
  hosts: ['mixch.tv', 'mixch.jp'],
  capabilities: { chat: false },
  normalizeUsername,
  formatMixchCookie,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
