// lib/providers/17live.js — 17LIVE provider (api-dsa.17app.co Web API + yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { getProxyAgent } = require('../proxy-config');
const { pickBestYtDlpFlvUrl } = require('../ytdlp-runtime');
const { fetchPublicHlsManifest } = require('../utils/network');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { createYtDlpFetcher } = require('./shared/ytdlp');
const { parseMasterM3u8 } = require('./shared/hls');
const {
  stripCookieControlChars,
  isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');

const API_CACHE_TTL_MS = Number(process.env.LIVE17_API_CACHE_MS) || 5000;

const RESERVED_17LIVE_PATHS = new Set([
  'live', 'en', 'ja', 'th', 'ko', 'zh-hant', 'zh-hans', 'profile',
  'explore', 'search', 'login', 'about', 'api',
]);

function isAllowed17LiveHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === '17.live' ||
    h.endsWith('.17.live') ||
    h === '17app.co' ||
    h.endsWith('.17app.co') ||
    h === '17media.jp' ||
    h.endsWith('.17media.jp') ||
    h === '17media.tw' ||
    h.endsWith('.17media.tw') ||
    h === '17cdn.net' ||
    h.endsWith('.17cdn.net')
  );
}

function is17LiveCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === '17.live' ||
    h.endsWith('.17.live') ||
    h === '17app.co' ||
    h.endsWith('.17app.co')
  );
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*17\.live\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== '17.live' && !host.endsWith('.17.live')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      const liveIdx = parts.findIndex((p) => p.toLowerCase() === 'live');
      if (liveIdx >= 0 && parts[liveIdx + 1]) {
        s = parts[liveIdx + 1];
      } else {
        const profIdx = parts.findIndex((p) => p.toLowerCase() === 'profile');
        if (profIdx >= 0 && (parts[profIdx + 1] === 'r' || parts[profIdx + 1] === 'u') && parts[profIdx + 2]) {
          s = parts[profIdx + 2];
        } else {
          s = parts.find((p) => !RESERVED_17LIVE_PATHS.has(p.toLowerCase())) || '';
        }
      }
    } catch {
      return '';
    }
  }

  const id = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,64}$/.test(id)) return '';
  if (id.startsWith('.') || /^\.+$/.test(id) || id.includes('..')) return '';
  if (RESERVED_17LIVE_PATHS.has(id)) return '';
  return id;
}

const format17LiveCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: '17live',
  label: '17LIVE',
  referer: 'https://17.live/',
  origin: 'https://17.live',
  isAllowedHost: isAllowed17LiveHost,
  isCookieHost: is17LiveCookieHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: '17live',
  isAllowedHost: (host) => host === '17.live' || host.endsWith('.17.live'),
  defaultCookieDomain: '.17.live',
  mapInfo: (info, base) => {
    const flvUrl = pickBestYtDlpFlvUrl(info);
    return {
      isLive: Boolean(info.is_live && (base.playbackUrl || flvUrl)),
      hlsUrl: base.playbackUrl,
      flvUrl,
      id: base.id,
      title: base.title,
      uploader: base.uploader,
      viewerCount: base.viewerCount,
      thumbnail: base.thumbnail,
      startedAtUnix: base.startedAtUnix,
    };
  },
});

function normalize17LiveMediaUrl(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (/^[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp)$/i.test(s)) {
    return `https://cdn.17app.co/${s}`;
  }
  if (s.startsWith('//')) s = `https:${s}`;
  else if (s.startsWith('http://')) s = `https://${s.slice(7)}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function extract17LiveStreamsFromObject(live) {
  const hlsByQuality = {};
  const flv = {};
  const qualityMap = new Map();
  let singleMasterHls = null;

  const pushStream = (rawUrl, qKey, label, level) => {
    const u = normalize17LiveMediaUrl(rawUrl);
    if (!u) return;
    if (/\.m3u8(\?|$)/i.test(u)) {
      if (!hlsByQuality[qKey]) hlsByQuality[qKey] = u;
      if (!singleMasterHls) singleMasterHls = u;
      if (!qualityMap.has(qKey)) qualityMap.set(qKey, { name: label, sdkKey: qKey, level });
    } else if (/\.flv(\?|$)/i.test(u)) {
      if (!flv[qKey]) flv[qKey] = u;
      if (!qualityMap.has(qKey)) qualityMap.set(qKey, { name: label, sdkKey: qKey, level });
    }
  };

  if (Array.isArray(live?.rtmpUrls)) {
    for (const entry of live.rtmpUrls) {
      if (!entry || typeof entry !== 'object') continue;
      pushStream(entry.urlHighQuality, 'origin', 'High', 100);
      pushStream(entry.url, 'hd', 'Standard', 60);
      pushStream(entry.urlLowQuality, 'sd', 'Low', 40);
    }
  }
  pushStream(live?.hlsUrl, 'origin', 'High', 100);
  pushStream(live?.flvUrl, 'origin', 'High', 100);

  const hls = hlsByQuality.origin || hlsByQuality.hd || hlsByQuality.sd || singleMasterHls || null;
  const qualities = [...qualityMap.values()].sort((a, b) => (b.level || 0) - (a.level || 0));

  return {
    singleMasterHls: Object.keys(hlsByQuality).length === 1 ? hls : null,
    streams: {
      hls,
      hlsByQuality,
      flv,
      cmaf: {},
      hevc: { hls: {}, flv: {}, cmaf: {} },
      qualities,
      hevcQualities: [],
    },
  };
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawId, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const id = normalizeUsername(rawId);
  if (!id) throw new Error('invalid 17live id');

  const anon = shouldUseAnonymous('17live', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${id}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, '17live')?.sessionId : accounts.getActivePlatformCredential('17live'));
    const cookie = format17LiveCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let live = null;
    let primaryErr = null;
    const isNumeric = /^\d+$/.test(id);
    const primaryUrl = isNumeric
      ? `https://api-dsa.17app.co/api/v1/lives/${encodeURIComponent(id)}`
      : `https://api-dsa.17app.co/api/v1/lives/by-user?openID=${encodeURIComponent(id)}`;

    try {
      const res = await requester(primaryUrl, { method: 'GET', headers: reqHeaders });
      if (res?.ok && res.text) {
        const parsed = JSON.parse(res.text);
        if (parsed && typeof parsed === 'object') {
          live = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        }
      } else if (Number(res?.status || 0) !== 404) {
        primaryErr = new Error(`17LIVE API HTTP ${res?.status || 0}`);
      }
    } catch (e) {
      primaryErr = e;
    }

    if (live && !isNumeric && live.liveStreamID && !Array.isArray(live.rtmpUrls) && !live.hlsUrl && !live.flvUrl) {
      try {
        const detailRes = await requester(`https://api-dsa.17app.co/api/v1/lives/${encodeURIComponent(String(live.liveStreamID))}`, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (detailRes?.ok && detailRes.text) {
          const detailParsed = JSON.parse(detailRes.text);
          if (detailParsed && typeof detailParsed === 'object') {
            live = detailParsed.data && typeof detailParsed.data === 'object' ? detailParsed.data : detailParsed;
          }
        }
      } catch {
        // Keep initial object if follow-up fails
      }
    }

    const extracted = live ? extract17LiveStreamsFromObject(live) : { singleMasterHls: null, streams: null };
    let streams = extracted.streams;
    const statusNotEnded = Boolean(live && live.status !== 0 && live.status !== 'ENDED' && !live.endTime);
    let isLiveFlag = Boolean(statusNotEnded && hasStreamUrls(streams));

    if (isLiveFlag && extracted.singleMasterHls) {
      try {
        const m3u8Res = typeof fetchImpl === 'function'
          ? await requester(extracted.singleMasterHls, { method: 'GET' })
          : await fetchPublicHlsManifest(extracted.singleMasterHls, { referer: 'https://17.live/', agent: getProxyAgent() });
        if (m3u8Res?.ok && m3u8Res.text && /#EXTM3U/i.test(m3u8Res.text)) {
          const parsedM3u8 = parseMasterM3u8(m3u8Res.text, extracted.singleMasterHls);
          if (Object.keys(parsedM3u8.hlsByQuality || {}).length > 0) {
            streams = {
              ...streams,
              hls: parsedM3u8.hls || streams.hls,
              hlsByQuality: parsedM3u8.hlsByQuality,
              audioByQuality: {
                ...(streams?.audioByQuality || {}),
                ...(parsedM3u8.audioByQuality || {}),
              },
              qualities: parsedM3u8.qualities?.length ? parsedM3u8.qualities : streams.qualities,
            };
          }
        }
      } catch {
        // Keep extracted stream
      }
    }

    let roomId = live?.liveStreamID || live?.roomID ? String(live.liveStreamID || live.roomID) : null;
    let title = live?.caption || live?.title || null;
    const rawViewers = live?.liveViewerCount ?? live?.viewerCount ?? live?.userCount;
    let viewerCount = rawViewers != null && rawViewers !== '' && Number.isFinite(Number(rawViewers)) ? Number(rawViewers) : null;
    let startedAtUnix = live?.beginTime && Number(live.beginTime) > 0 ? Number(live.beginTime) : null;
    let coverUrl = normalize17LiveMediaUrl(live?.coverPhoto || live?.picture || live?.userInfo?.picture);
    let userInfo = live?.userInfo || null;

    const needYtDlp = (!live && primaryErr) || (statusNotEnded && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://17.live/en/live/${encodeURIComponent(id)}`, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && (ytd.hlsUrl || ytd.flvUrl)) {
          isLiveFlag = true;
          streams = {
            hls: ytd.hlsUrl || null,
            hlsByQuality: ytd.hlsUrl ? { origin: ytd.hlsUrl } : {},
            flv: ytd.flvUrl ? { origin: ytd.flvUrl } : {},
            cmaf: {},
            hevc: { hls: {}, flv: {}, cmaf: {} },
            qualities: [{ name: 'source', sdkKey: 'origin', level: 100 }],
            hevcQualities: [],
          };
          if (!roomId && ytd.id) roomId = String(ytd.id);
          if (!title && ytd.title) title = ytd.title;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalize17LiveMediaUrl(ytd.thumbnail);
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
          if (!userInfo && ytd.uploader) userInfo = { name: ytd.uploader, openID: id };
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!live && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: id,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      roomId,
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      userInfo,
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, {
    priority: ['origin', 'uhd4k_60', 'uhd4k', 'qhd_60', 'qhd', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'],
    includeFlv: true,
    fallbackAudioOnHls: true,
  });
}

function buildSummary(username, data, streams) {
  const u = data?.userInfo || null;
  const followersRaw = u?.followerCount;
  const followers = followersRaw != null && followersRaw !== '' && Number.isFinite(Number(followersRaw))
    ? Number(followersRaw)
    : null;

  return buildStandardSummary({
    platform: '17live',
    username,
    data,
    streams,
    roomId: data?.roomId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: u?.displayName || u?.name || username,
      uniqueId: u?.openID || username,
      verified: false,
      followers,
      avatarThumb: normalize17LiveMediaUrl(u?.picture) || undefined,
    },
  });
}

module.exports = {
  id: '17live',
  label: '17LIVE',
  referer: 'https://17.live/',
  aliases: ['live17', '17', '17app'],
  hosts: ['17.live'],
  capabilities: { chat: false },
  normalizeUsername,
  format17LiveCookie,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
