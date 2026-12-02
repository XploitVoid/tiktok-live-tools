// lib/providers/bilibili.js — BiliBili Live provider (Room/PlayInfo API + Danmaku Binary WS + yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { pickBestYtDlpFlvUrl } = require('../ytdlp-runtime');
const { isCookieHeaderString } = require('../utils/cookies');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { createYtDlpFetcher } = require('./shared/ytdlp');
const {
  stripCookieControlChars,
  normalizeHttpsUrl,
  isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');
const {
  isAllowedBilibiliHost,
  encodeBilibiliPacket,
  decodeBilibiliPackets,
  createBilibiliChatSession,
} = require('./chat/bilibili-chat');

const API_CACHE_TTL_MS = Number(process.env.BILIBILI_API_CACHE_MS) || 5000;

function isBilibiliCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'bilibili.com' || h.endsWith('.bilibili.com');
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*bilibili\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      const firstPart = (parts[0] || '').toLowerCase();
      if ((firstPart === 'blanc' || firstPart === 'h5') && parts[1]) {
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

function formatBilibiliCookie(raw) {
  const cleaned = stripCookieControlChars(raw);
  if (!cleaned) return '';
  return isCookieHeaderString(cleaned) ? cleaned : `SESSDATA=${cleaned}`;
}

const defaultHttpRequest = createProviderHttpClient({
  platform: 'bilibili',
  label: 'BiliBili',
  referer: 'https://live.bilibili.com/',
  origin: 'https://live.bilibili.com',
  isAllowedHost: isAllowedBilibiliHost,
  isCookieHost: isBilibiliCookieHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'bilibili',
  isAllowedHost: isBilibiliCookieHost,
  defaultCookieDomain: '.bilibili.com',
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

function parseCstTimestampToUnix(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(trimmed)) return null;
  if (trimmed.startsWith('0000-00-00')) return null;
  const ms = Date.parse(`${trimmed.replace(' ', 'T')}+08:00`);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

function normalizeBiliImageUrl(raw) {
  const safe = normalizeHttpsUrl(raw);
  if (!safe) return undefined;
  try {
    const u = new URL(safe);
    return isAllowedBilibiliHost(u.hostname) ? safe : undefined;
  } catch {
    return undefined;
  }
}

function mapBiliQn(qn) {
  const n = Number(qn);
  if (n >= 10000) return { key: 'origin', name: 'Origin', level: 100 };
  if (n >= 400) return { key: 'uhd', name: '1080p', level: 80 };
  if (n >= 250) return { key: 'hd', name: '720p', level: 60 };
  if (n >= 150) return { key: 'sd', name: '480p', level: 40 };
  return { key: 'ld', name: '360p', level: 20 };
}

function buildUrlFromInfo(urlInfo, baseUrl) {
  if (!urlInfo || !urlInfo.host || !baseUrl) return null;
  const host = String(urlInfo.host).trim();
  const extra = String(urlInfo.extra || '');
  const candidate = `${host}${baseUrl}${extra}`;
  try {
    const u = new URL(candidate);
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function parsePlayUrlInfo(playurl) {
  const hlsByQuality = {};
  const flv = {};
  const hevcHls = {};
  const hevcFlv = {};
  const qualityMap = new Map();
  const hevcQualityMap = new Map();
  let hlsFallback = null;

  const streamList = Array.isArray(playurl?.stream) ? playurl.stream : [];
  for (const stream of streamList) {
    const proto = stream?.protocol_name;
    const formats = Array.isArray(stream?.format) ? stream.format : [];
    const sortedFormats = proto === 'http_hls'
      ? [...formats].sort((a, b) => (a?.format_name === 'ts' ? -1 : b?.format_name === 'ts' ? 1 : 0))
      : formats;

    for (const fmt of sortedFormats) {
      const codecs = Array.isArray(fmt?.codec) ? fmt.codec : [];
      for (const c of codecs) {
        if (!c?.base_url || !Array.isArray(c?.url_info) || c.url_info.length === 0) continue;
        const fullUrl = buildUrlFromInfo(c.url_info[0], c.base_url);
        if (!fullUrl) continue;
        const qInfo = mapBiliQn(c.current_qn);
        const isHevc = String(c.codec_name || '').toLowerCase() === 'hevc';

        if (proto === 'http_hls') {
          if (isHevc) {
            if (!hevcHls[qInfo.key]) hevcHls[qInfo.key] = fullUrl;
            if (!hevcQualityMap.has(qInfo.key)) hevcQualityMap.set(qInfo.key, { name: qInfo.name, sdkKey: qInfo.key, level: qInfo.level });
          } else {
            if (!hlsByQuality[qInfo.key]) hlsByQuality[qInfo.key] = fullUrl;
            if (!hlsFallback) hlsFallback = fullUrl;
            if (!qualityMap.has(qInfo.key)) qualityMap.set(qInfo.key, { name: qInfo.name, sdkKey: qInfo.key, level: qInfo.level });
          }
        } else if (proto === 'http_stream') {
          if (isHevc) {
            if (!hevcFlv[qInfo.key]) hevcFlv[qInfo.key] = fullUrl;
            if (!hevcQualityMap.has(qInfo.key)) hevcQualityMap.set(qInfo.key, { name: qInfo.name, sdkKey: qInfo.key, level: qInfo.level });
          } else {
            if (!flv[qInfo.key]) flv[qInfo.key] = fullUrl;
            if (!qualityMap.has(qInfo.key)) qualityMap.set(qInfo.key, { name: qInfo.name, sdkKey: qInfo.key, level: qInfo.level });
          }
        }
      }
    }
  }

  const hls = hlsByQuality.origin || hlsByQuality.uhd || hlsByQuality.hd || hlsFallback || Object.values(hlsByQuality)[0] || null;
  const qualities = [...qualityMap.values()].sort((a, b) => (b.level || 0) - (a.level || 0));
  const hevcQualities = [...hevcQualityMap.values()].sort((a, b) => (b.level || 0) - (a.level || 0));

  return {
    hls,
    hlsByQuality,
    flv,
    cmaf: {},
    hevc: { hls: hevcHls, flv: hevcFlv, cmaf: {} },
    qualities,
    hevcQualities,
  };
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawRoomId, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const roomId = normalizeUsername(rawRoomId);
  if (!roomId) throw new Error('invalid bilibili room id');

  const anon = shouldUseAnonymous('bilibili', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${roomId}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'bilibili')?.sessionId : accounts.getActivePlatformCredential('bilibili'));
    const cookie = formatBilibiliCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let info = null;
    let realRoomId = roomId;
    let primaryErr = null;
    try {
      const infoRes = await requester(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (infoRes?.ok && infoRes.text) {
        const json = JSON.parse(infoRes.text);
        if (json?.code === 0 && json.data && typeof json.data === 'object') {
          info = json.data;
          if (info.room_id) realRoomId = String(info.room_id);
        }
      } else if (Number(infoRes?.status || 0) !== 404) {
        primaryErr = new Error(`BiliBili API HTTP ${infoRes?.status || 0}`);
      }
    } catch (e) {
      primaryErr = e;
    }

    let isLiveFlag = Boolean(info && Number(info.live_status) === 1);
    let title = info?.title || null;
    let viewerCount = info?.online != null && Number.isFinite(Number(info.online)) ? Number(info.online) : null;
    let coverUrl = normalizeBiliImageUrl(info?.user_cover || info?.keyframe) || null;
    let startedAtUnix = parseCstTimestampToUnix(info?.live_time);
    const category = info?.area_name || info?.parent_area_name || null;

    let nickname = null;
    let avatarThumb;
    let followers = null;
    if (info?.uid) {
      try {
        const masterRes = await requester(`https://api.live.bilibili.com/live_user/v1/Master/info?uid=${encodeURIComponent(info.uid)}`, {
          method: 'GET',
          headers: reqHeaders,
        });
        if (masterRes?.ok && masterRes.text) {
          const masterJson = JSON.parse(masterRes.text);
          const md = masterJson?.data;
          if (md) {
            nickname = md.info?.uname || null;
            avatarThumb = normalizeBiliImageUrl(md.info?.face);
            if (md.follower_num != null && Number.isFinite(Number(md.follower_num))) {
              followers = Number(md.follower_num);
            }
          }
        }
      } catch {
        // Best-effort metadata
      }
    }

    let streams = null;
    if (isLiveFlag) {
      try {
        const playUrl = `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${encodeURIComponent(realRoomId)}&no_playurl=0&mask=1&qn=10000&platform=web&protocol=0,1&format=0,1,2&codec=0,1&dolby=5&panorama=1`;
        const playRes = await requester(playUrl, { method: 'GET', headers: reqHeaders });
        if (playRes?.ok && playRes.text) {
          const playJson = JSON.parse(playRes.text);
          const playurl = playJson?.data?.playurl_info?.playurl;
          if (playurl) {
            streams = parsePlayUrlInfo(playurl);
          }
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    const needYtDlp = (!info && primaryErr) || (isLiveFlag && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://live.bilibili.com/${encodeURIComponent(realRoomId)}`, {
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
          if (!title && ytd.title) title = ytd.title;
          if (!nickname && ytd.uploader) nickname = ytd.uploader;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalizeBiliImageUrl(ytd.thumbnail) || normalizeHttpsUrl(ytd.thumbnail) || null;
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!info && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: roomId,
      realRoomId,
      uid: info?.uid ? String(info.uid) : null,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      category,
      nickname,
      avatarThumb,
      followers,
      chatMeta: { roomId: realRoomId },
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, {
    priority: ['origin', 'uhd', 'hd', 'sd', 'ld'],
    attachAudio: false,
    includeFlv: true,
    includeHevc: true,
  });
}

function buildSummary(username, data, streams) {
  const roomId = data?.realRoomId || username;
  return buildStandardSummary({
    platform: 'bilibili',
    username,
    data,
    streams,
    roomId: roomId ? String(roomId) : null,
    liveRoomMode: data?.category || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: data?.nickname || username,
      uniqueId: roomId ? String(roomId) : username,
      verified: false,
      followers: data?.followers ?? null,
      avatarThumb: data?.avatarThumb || undefined,
    },
  });
}

const BilibiliChatSession = createBilibiliChatSession({
  normalizeUsername,
  formatBilibiliCookie,
  defaultHttpRequest,
  fetchLiveStatus,
});

module.exports = {
  id: 'bilibili',
  label: 'BiliBili',
  referer: 'https://live.bilibili.com/',
  aliases: ['bili'],
  hosts: ['bilibili.com'],
  capabilities: { chat: true },
  normalizeUsername,
  formatBilibiliCookie,
  encodeBilibiliPacket,
  decodeBilibiliPackets,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  BilibiliChatSession,
  ChatSession: BilibiliChatSession,
};
