// lib/providers/kick.js — Kick LIVE provider (Channels API + Pusher WebSocket chat + optional yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { getProxyList, rotateProxy } = require('../proxy-config');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { createYtDlpFetcher } = require('./shared/ytdlp');
const { parseMasterM3u8, buildBasicHlsStreams } = require('./shared/hls');
const {
  isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');
const {
  parseKickPusherMessage,
  createKickChatSession,
} = require('./chat/kick-chat');

const API_CACHE_TTL_MS = Number(process.env.KICK_API_CACHE_MS) || 5000;

const RESERVED_KICK_PATHS = new Set([
  'categories', 'browse', 'following', 'dashboard', 'terms', 'privacy',
  'community-guidelines', 'login', 'register', 'auth', 'search', 'api',
  'video', 'videos', 'clips',
]);

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:www\.|m\.)?kick\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'kick.com' && !host.endsWith('.kick.com')) return '';
      const seg = url.pathname.replace(/^\/+/, '').split('/')[0] || '';
      s = seg;
    } catch {
      return '';
    }
  }

  const slug = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,30}$/.test(slug)) return '';
  if (RESERVED_KICK_PATHS.has(slug)) return '';
  return slug;
}

function isAllowedKickHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'kick.com' ||
    h.endsWith('.kick.com') ||
    h === 'live-video.net' ||
    h.endsWith('.live-video.net')
  );
}

const defaultHttpRequest = createProviderHttpClient({
  platform: 'kick',
  label: 'Kick',
  referer: 'https://kick.com/',
  origin: 'https://kick.com',
  isAllowedHost: isAllowedKickHost,
});

function parseKickMasterM3u8(m3u8Text, baseUrl = '') {
  return parseMasterM3u8(m3u8Text, baseUrl);
}

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'kick',
  isAllowedHost: (host) => host === 'kick.com' || host.endsWith('.kick.com'),
  defaultCookieDomain: '',
});

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(slug) {
  cache.invalidate(slug);
}

async function fetchKickChannelJson(slug, requester, headers, retriedProxy = false, isAnon = true) {
  const urls = [
    `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
    `https://kick.com/api/v1/channels/${encodeURIComponent(slug)}`,
  ];
  let lastStatus = 0;
  let lastError = null;
  for (const url of urls) {
    let res;
    try {
      res = await requester(url, { method: 'GET', headers, isAnon });
    } catch (e) {
      lastError = e;
      continue;
    }
    lastStatus = Number(res?.status || 0);
    if (res?.ok && res.text) {
      try {
        const json = JSON.parse(res.text);
        if (json && typeof json === 'object') return { json, status: lastStatus, error: null };
      } catch {
        // Cloudflare HTML challenge page or malformed JSON
      }
    }
    if (lastStatus === 403 && !retriedProxy && getProxyList().length > 1) {
      rotateProxy();
      return fetchKickChannelJson(slug, requester, headers, true, isAnon);
    }
  }
  return { json: null, status: lastStatus, error: lastError };
}

async function fetchLiveStatus(rawSlug, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const slug = normalizeUsername(rawSlug);
  if (!slug) throw new Error('invalid kick username');

  const anon = shouldUseAnonymous('kick', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${slug}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawTok = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'kick')?.sessionId : accounts.getActivePlatformCredential('kick'));
    const token = String(rawTok || '').replace(/[\r\n]/g, '').trim();
    const headers = {};
    if (token) {
      headers.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
    }

    let channel = null;
    let primaryErr = null;
    try {
      const apiRes = await fetchKickChannelJson(slug, requester, headers, false, anon || !token);
      channel = apiRes.json;
      if (!channel) {
        if (apiRes.error) {
          primaryErr = apiRes.error;
        } else if (apiRes.status !== 404) {
          primaryErr = new Error(`Kick API HTTP ${apiRes.status || 0}`);
        }
      }
    } catch (e) {
      channel = null;
      primaryErr = e;
    }

    let livestream = channel?.livestream || null;
    let playbackUrl = channel?.playback_url || livestream?.playback_url || null;
    let isLiveFlag = Boolean(livestream && livestream.is_live !== false && playbackUrl);
    const chatroomId = channel?.chatroom?.id ? String(channel.chatroom.id) : null;

    const shouldTryYtDlp = !channel || (Boolean(livestream && livestream.is_live !== false) && !playbackUrl);
    let ytDlpResolved = false;
    if (shouldTryYtDlp && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(`https://kick.com/${encodeURIComponent(slug)}`, { ytDlpExec, isAnon: anon });
        if (ytd) ytDlpResolved = true;
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          isLiveFlag = true;
          playbackUrl = ytd.playbackUrl;
          if (!livestream) {
            livestream = {
              id: ytd.id,
              session_title: ytd.title,
              viewer_count: ytd.viewerCount,
              is_live: true,
              thumbnail: ytd.thumbnail ? { url: ytd.thumbnail } : null,
              created_at: ytd.startedAtUnix ? new Date(ytd.startedAtUnix * 1000).toISOString() : null,
            };
          }
          if (!channel) {
            channel = {
              id: ytd.id,
              slug,
              user: { username: ytd.uploader || slug },
            };
          }
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!channel && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    let streams = null;
    if (isLiveFlag && playbackUrl) {
      try {
        const m3u8Res = await requester(playbackUrl, { method: 'GET' });
        if (m3u8Res?.ok && m3u8Res.text) {
          streams = parseKickMasterM3u8(m3u8Res.text, playbackUrl);
        }
      } catch {
        // Surface master URL if variant fetch fails
      }
      if (!streams || !hasStreamUrls(streams)) {
        streams = buildBasicHlsStreams(playbackUrl);
      }
    }

    return {
      slug,
      authenticated: !anon && Boolean(token),
      stealth: anon || !token,
      channel,
      livestream,
      chatroomId,
      playbackUrl,
      isLive: isLiveFlag,
      streams,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams);
}

function buildSummary(username, data, streams) {
  const ch = data?.channel || null;
  const ls = data?.livestream || ch?.livestream || null;
  const userObj = ch?.user || null;
  const rawStart = ls?.created_at || ls?.start_time || null;
  const startedAtUnix = rawStart ? Math.floor(Date.parse(rawStart) / 1000) : null;
  const coverUrl =
    ls?.thumbnail?.url ||
    ls?.thumbnail?.src ||
    (typeof ls?.thumbnail === 'string' ? ls.thumbnail : null) ||
    ch?.banner_image?.url ||
    null;
  const categoryName = ls?.categories?.[0]?.name || ls?.category?.name || null;

  return buildStandardSummary({
    platform: 'kick',
    username,
    data,
    streams,
    roomId: data?.chatroomId || (ls?.id ? String(ls.id) : null),
    liveRoomMode: categoryName,
    title: ls?.session_title || ls?.title || null,
    coverUrl,
    startedAtUnix: Number.isFinite(startedAtUnix) ? startedAtUnix : null,
    viewerCount: ls?.viewer_count ?? ls?.viewers ?? null,
    owner: ch
      ? {
          nickname: userObj?.username || ch.slug || username,
          uniqueId: ch.slug || username,
          verified: !!ch.verified,
          followers: (() => {
            const raw = ch.followers_count ?? ch.followersCount;
            if (raw == null || raw === '') return null;
            const n = Number(raw);
            return Number.isFinite(n) ? n : null;
          })(),
          avatarThumb: userObj?.profile_pic || undefined,
        }
      : null,
  });
}

const KickChatSession = createKickChatSession({
  normalizeUsername,
  defaultHttpRequest,
  fetchLiveStatus,
});

module.exports = {
  id: 'kick',
  label: 'Kick',
  referer: 'https://kick.com/',
  aliases: [],
  hosts: ['kick.com'],
  capabilities: { chat: true },
  normalizeUsername,
  parseKickMasterM3u8,
  parseKickPusherMessage,
  parseKickRealtimeMessage: parseKickPusherMessage,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  KickChatSession,
  ChatSession: KickChatSession,
};
