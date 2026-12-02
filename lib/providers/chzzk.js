// lib/providers/chzzk.js — Naver CHZZK Live provider (Live Detail API + Naver WebSocket Chat + yt-dlp fallback).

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
const {
  computeChzzkServerId,
  parseChzzkChatMessage,
  createChzzkChatSession,
} = require('./chat/chzzk-chat');

const API_CACHE_TTL_MS = Number(process.env.CHZZK_API_CACHE_MS) || 5000;

const RESERVED_CHZZK_PATHS = new Set([
  'live', 'category', 'categories', 'following', 'search', 'clips',
  'video', 'videos', 'settings', 'login', 'about', 'api',
]);

function isAllowedChzzkHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'chzzk.naver.com' ||
    h.endsWith('.chzzk.naver.com') ||
    h === 'comm-api.game.naver.com' ||
    h.endsWith('.game.naver.com') ||
    h === 'chat.naver.com' ||
    h.endsWith('.chat.naver.com') ||
    h === 'pstatic.net' ||
    h.endsWith('.pstatic.net') ||
    h === 'navercdn.com' ||
    h.endsWith('.navercdn.com') ||
    h === 'ncloudstorage.com' ||
    h.endsWith('.ncloudstorage.com') ||
    h === 'livecloud-thumb.akamaized.net'
  );
}

function isNaverCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'naver.com' || h.endsWith('.naver.com');
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*chzzk\.naver\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'chzzk.naver.com' && !host.endsWith('.chzzk.naver.com')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      if (parts[0] && parts[0].toLowerCase() === 'live' && parts[1]) {
        s = parts[1];
      } else {
        s = parts[0] || '';
      }
    } catch {
      return '';
    }
  }

  const id = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{4,64}$/.test(id)) return '';
  if (RESERVED_CHZZK_PATHS.has(id)) return '';
  return id;
}

const formatChzzkCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'chzzk',
  label: 'CHZZK',
  referer: 'https://chzzk.naver.com/',
  origin: 'https://chzzk.naver.com',
  isAllowedHost: isAllowedChzzkHost,
  isCookieHost: isNaverCookieHost,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'chzzk',
  isAllowedHost: (host) => host === 'chzzk.naver.com' || host.endsWith('.chzzk.naver.com'),
  defaultCookieDomain: '.naver.com',
});

function parseKstTimestampToUnix(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(trimmed)) return null;
  const iso = trimmed.slice(0, 19).replace(' ', 'T') + '+09:00';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

function extractChzzkHlsUrl(livePlaybackJson) {
  if (!livePlaybackJson) return null;
  let playback = livePlaybackJson;
  if (typeof playback === 'string') {
    try { playback = JSON.parse(playback); } catch { return null; }
  }
  const media = Array.isArray(playback?.media) ? playback.media : [];
  const hlsEntry =
    media.find((m) => m && (m.mediaId === 'HLS' || m.protocol === 'HLS') && typeof m.path === 'string' && m.path) ||
    media.find((m) => m && (m.mediaId === 'LLHLS' || m.protocol === 'LLHLS') && typeof m.path === 'string' && m.path) ||
    media.find((m) => m && typeof m.path === 'string' && /\.m3u8/i.test(m.path));
  return hlsEntry?.path || null;
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawUsername, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const channelId = normalizeUsername(rawUsername);
  if (!channelId) throw new Error('invalid chzzk channel id');

  const anon = shouldUseAnonymous('chzzk', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${channelId}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'chzzk')?.sessionId : accounts.getActivePlatformCredential('chzzk'));
    const cookie = formatChzzkCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    let content = null;
    let primaryErr = null;
    const endpoints = [
      `https://api.chzzk.naver.com/service/v3/channels/${encodeURIComponent(channelId)}/live-detail`,
      `https://api.chzzk.naver.com/service/v2/channels/${encodeURIComponent(channelId)}/live-detail`,
    ];

    for (const url of endpoints) {
      try {
        const res = await requester(url, { method: 'GET', headers: reqHeaders });
        if (res?.ok && res.text) {
          const json = JSON.parse(res.text);
          if (json && typeof json === 'object' && json.content !== undefined) {
            content = json.content || null;
            primaryErr = null;
            break;
          }
        } else if (Number(res?.status || 0) !== 404) {
          primaryErr = new Error(`CHZZK API HTTP ${res?.status || 0}`);
        }
      } catch (e) {
        primaryErr = e;
      }
    }

    let isLiveFlag = Boolean(content && content.status === 'OPEN');
    let liveId = content?.liveId ? String(content.liveId) : null;
    let title = content?.liveTitle || null;
    let viewerCount = content?.concurrentUserCount != null && Number.isFinite(Number(content.concurrentUserCount))
      ? Number(content.concurrentUserCount)
      : null;
    let startedAtUnix = parseKstTimestampToUnix(content?.openDate);
    let coverUrl = typeof content?.liveImageUrl === 'string' && content.liveImageUrl
      ? content.liveImageUrl.replace('{type}', '1080')
      : null;
    const category = content?.liveCategoryValue || content?.liveCategory || null;
    const chatChannelId = content?.chatChannelId ? String(content.chatChannelId) : null;
    let channel = content?.channel || null;
    let playbackUrl = isLiveFlag ? extractChzzkHlsUrl(content?.livePlaybackJson) : null;

    let streams = null;
    if (isLiveFlag && playbackUrl) {
      streams = await resolveHlsPlaylist(playbackUrl, requester);
    }

    const needYtDlp = (!content && primaryErr) || (isLiveFlag && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://chzzk.naver.com/live/${encodeURIComponent(channelId)}`, {
          ytDlpExec,
          cookie,
          isAnon: anon,
        });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          playbackUrl = ytd.playbackUrl;
          streams = await resolveHlsPlaylist(ytd.playbackUrl, requester);
          if (!liveId && ytd.id) liveId = String(ytd.id);
          if (!title && ytd.title) title = ytd.title;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          if (!coverUrl && ytd.thumbnail) coverUrl = normalizeHttpsUrl(ytd.thumbnail);
          if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
          if (!channel && ytd.uploader) channel = { channelId, channelName: ytd.uploader };
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!content && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: channelId,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      liveId,
      title,
      coverUrl,
      viewerCount,
      startedAtUnix,
      category,
      chatChannelId,
      chatMeta: chatChannelId ? { chatChannelId } : null,
      channel,
      playbackUrl,
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, { fallbackAudioOnHls: true });
}

function buildSummary(username, data, streams) {
  const ch = data?.channel || null;
  const followerRaw = ch?.followerCount;
  const followers = followerRaw != null && followerRaw !== '' && Number.isFinite(Number(followerRaw))
    ? Number(followerRaw)
    : null;

  return buildStandardSummary({
    platform: 'chzzk',
    username,
    data,
    streams,
    roomId: data?.liveId || data?.chatChannelId || null,
    liveRoomMode: data?.category || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: ch?.channelName || username,
      uniqueId: ch?.channelId || username,
      verified: !!ch?.verifiedMark,
      followers,
      avatarThumb: ch?.channelImageUrl || undefined,
    },
  });
}

const ChzzkChatSession = createChzzkChatSession({
  normalizeUsername,
  formatChzzkCookie,
  defaultHttpRequest,
  fetchLiveStatus,
});

module.exports = {
  id: 'chzzk',
  label: 'CHZZK',
  referer: 'https://chzzk.naver.com/',
  aliases: ['czk'],
  hosts: ['chzzk.naver.com'],
  capabilities: { chat: true },
  normalizeUsername,
  formatChzzkCookie,
  computeChzzkServerId,
  parseChzzkChatMessage,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  ChzzkChatSession,
  ChatSession: ChzzkChatSession,
};
