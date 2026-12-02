// lib/providers/twitch.js — Twitch LIVE provider (GQL + Usher HLS + IRC WebSocket chat).

const crypto = require('crypto');
const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { parseAttrList, resolvePlaylistUri, buildBasicHlsStreams } = require('./shared/hls');
const {
  isLive: _isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');
const {
  unescapeIrcTag,
  parseTwitchIrcLine,
  createTwitchChatSession,
} = require('./chat/twitch-chat');

const TWITCH_GQL_URL = 'https://gql.twitch.tv/gql';
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const API_CACHE_TTL_MS = Number(process.env.TWITCH_API_CACHE_MS) || 5000;

const GQL_QUERY = `query($login: String!) {
  user(login: $login) {
    id
    login
    displayName
    profileImageURL(width: 300)
    roles { isPartner }
    followers { totalCount }
    stream {
      id
      title
      type
      viewersCount
      createdAt
      previewImageURL(width: 640, height: 360)
      game { name }
    }
  }
  streamPlaybackAccessToken(
    channelName: $login,
    params: { platform: "web", playerBackend: "mediaplayer", playerType: "embed" }
  ) {
    value
    signature
  }
}`;

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:www\.|m\.)?twitch\.tv\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'twitch.tv' && !host.endsWith('.twitch.tv')) return '';
      const seg = url.pathname.replace(/^\/+/, '').split('/')[0] || '';
      s = seg;
    } catch {
      return '';
    }
  }

  const login = s.replace(/^@/, '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,25}$/.test(login)) return '';
  // Reject non-channel Twitch top-level path words
  if (new Set(['directory', 'downloads', 'jobs', 'turbo', 'settings', 'videos', 'login', 'signup']).has(login)) {
    return '';
  }
  return login;
}

function isAllowedTwitchHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'twitch.tv' ||
    h.endsWith('.twitch.tv') ||
    h === 'ttvnw.net' ||
    h.endsWith('.ttvnw.net') ||
    h === 'jtvnw.net' ||
    h.endsWith('.jtvnw.net')
  );
}

const defaultHttpRequest = createProviderHttpClient({
  platform: 'twitch',
  label: 'Twitch',
  accept: undefined,
  isAllowedHost: isAllowedTwitchHost,
});

function classifyTwitchVariant({ videoGroup, name, height, fps }) {
  const vg = String(videoGroup || '').toLowerCase();
  const nm = String(name || '').toLowerCase();
  const primary = vg || nm;
  if (primary === 'audio_only' || primary === 'audio only' || nm === 'audio only' || vg === 'audio_only') {
    return { sdkKey: 'ao', level: 1, label: 'Audio Only' };
  }
  if (primary === 'chunked' || vg.includes('source') || nm.includes('source')) {
    const lbl = height ? `${height}p${fps >= 50 ? Math.round(fps) : ''} (source)` : 'source';
    return { sdkKey: 'origin', level: 100, label: lbl };
  }
  if (height >= 1080) {
    const key = fps >= 50 ? 'uhd_60' : 'uhd';
    return { sdkKey: key, level: fps >= 50 ? 90 : 80, label: `${height}p${fps >= 50 ? Math.round(fps) : ''}` };
  }
  if (height >= 720) {
    const key = fps >= 50 ? 'hd_60' : 'hd';
    return { sdkKey: key, level: fps >= 50 ? 70 : 60, label: `${height}p${fps >= 50 ? Math.round(fps) : ''}` };
  }
  if (height >= 480) return { sdkKey: 'sd', level: 40, label: `${height}p` };
  if (height >= 360) return { sdkKey: 'ld', level: 30, label: `${height}p` };
  if (height >= 160) return { sdkKey: 'md', level: 20, label: `${height}p` };
  return { sdkKey: 'sd', level: 35, label: name || vg || 'auto' };
}

function parseTwitchMasterM3u8(m3u8Text, baseUrl = '') {
  const out = {
    hls: null,
    hlsByQuality: {},
    flv: {},
    cmaf: {},
    hevc: { hls: {}, flv: {}, cmaf: {} },
    qualities: [],
    hevcQualities: [],
  };
  if (typeof m3u8Text !== 'string' || !m3u8Text.trim()) return out;

  const mediaNames = new Map(); // groupId -> name
  const variants = [];
  const lines = m3u8Text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs['GROUP-ID'] && attrs.NAME) {
        mediaNames.set(attrs['GROUP-ID'], attrs.NAME);
      }
      if (attrs.TYPE === 'AUDIO' && (attrs['GROUP-ID'] === 'audio_only' || /audio/i.test(attrs.NAME || '')) && attrs.URI) {
        const url = resolvePlaylistUri(attrs.URI, baseUrl);
        if (url) {
          variants.push({ sdkKey: 'ao', level: 1, name: 'ao', bandwidth: 0, url });
        }
      }
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-STREAM-INF:'.length));
      let nextUrl = '';
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j].trim();
        if (!candidate) continue;
        if (!candidate.startsWith('#')) {
          nextUrl = resolvePlaylistUri(candidate, baseUrl);
          i = j;
        }
        break;
      }
      if (!nextUrl) continue;

      const resM = String(attrs.RESOLUTION || '').match(/(\d+)x(\d+)/);
      const height = resM ? Number(resM[2]) : 0;
      const fps = Number(attrs['FRAME-RATE']) || 30;
      const bandwidth = Number(attrs.BANDWIDTH) || 0;
      const videoGroup = attrs.VIDEO || '';
      const mediaName = mediaNames.get(videoGroup) || '';
      const info = classifyTwitchVariant({ videoGroup, name: mediaName, height, fps });
      variants.push({
        sdkKey: info.sdkKey,
        level: info.level,
        name: info.label,
        bandwidth,
        url: nextUrl,
      });
    }
  }

  variants.sort((a, b) => b.level - a.level || b.bandwidth - a.bandwidth);
  const seenKeys = new Set();
  for (const v of variants) {
    if (seenKeys.has(v.sdkKey)) continue;
    seenKeys.add(v.sdkKey);
    out.hlsByQuality[v.sdkKey] = v.url;
    out.qualities.push({ name: v.name, sdkKey: v.sdkKey, level: v.level });
  }

  const priority = ['origin', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'];
  for (const q of priority) {
    if (out.hlsByQuality[q]) {
      out.hls = out.hlsByQuality[q];
      break;
    }
  }
  if (!out.hls) {
    out.hls = Object.values(out.hlsByQuality).find(Boolean) || baseUrl || null;
  }

  return out;
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: (login) => String(login || '').toLowerCase(),
});

function invalidateCache(login) {
  cache.invalidate(login);
}

async function fetchLiveStatus(rawLogin, { noCache = false, fetchImpl, accountId = null, forceAnon = false } = {}) {
  const login = normalizeUsername(rawLogin);
  if (!login) throw new Error('invalid twitch username');

  const anon = shouldUseAnonymous('twitch', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${login}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const headers = {
      'Client-ID': process.env.TWITCH_CLIENT_ID || TWITCH_WEB_CLIENT_ID,
      'Content-Type': 'application/json',
    };
    const rawTok = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'twitch')?.sessionId : accounts.getActivePlatformCredential('twitch'));
    const oauthToken = String(rawTok || '').replace(/[\r\n]/g, '').trim();
    if (oauthToken) {
      headers.Authorization = `OAuth ${oauthToken.replace(/^OAuth\s+/i, '')}`;
    }

    const gqlRes = await requester(TWITCH_GQL_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: GQL_QUERY, variables: { login } }),
      isAnon: anon || !oauthToken,
    });
    if (!gqlRes?.ok) {
      throw new Error(`Twitch GQL HTTP ${gqlRes?.status || 0}`);
    }
    let parsed;
    try { parsed = JSON.parse(gqlRes.text); } catch {
      throw new Error('Twitch GQL returned invalid JSON');
    }

    const user = parsed?.data?.user || null;
    const stream = user?.stream || null;
    const token = parsed?.data?.streamPlaybackAccessToken || null;

    let streams = null;
    let masterHlsUrl = null;
    if (stream && token?.value && token?.signature) {
      const p = Math.floor(100000 + Math.random() * 899999);
      const sessionId = crypto.randomBytes(16).toString('hex');
      masterHlsUrl =
        `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(login)}.m3u8` +
        `?allow_source=true&allow_audio_only=true&allow_spectre=true&fast_bread=true` +
        `&p=${p}&play_session_id=${sessionId}&player_backend=mediaplayer` +
        `&playlist_include_framerate=true&reassignments_supported=true` +
        `&sig=${encodeURIComponent(token.signature)}&supported_codecs=h264` +
        `&token=${encodeURIComponent(token.value)}&transcode_mode=cbr_v1`;

      try {
        const m3u8Res = await requester(masterHlsUrl, { method: 'GET' });
        if (m3u8Res?.ok && m3u8Res.text) {
          streams = parseTwitchMasterM3u8(m3u8Res.text, masterHlsUrl);
        }
      } catch {
        // Fallback below surfaces master URL even if variant fetch fails
      }
      if (!streams || !hasStreamUrls(streams)) {
        streams = buildBasicHlsStreams(masterHlsUrl);
      }
    }

    return {
      user,
      stream,
      streams,
      masterHlsUrl,
      authenticated: !anon && Boolean(oauthToken),
      stealth: anon || !oauthToken,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) });
}

function isLive(data) {
  return !!(data?.stream && data.stream.type === 'live');
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams, {
    priority: ['origin', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'],
    attachAudio: false,
  });
}

function buildSummary(username, data, streams) {
  const u = data?.user || null;
  const s = data?.stream || null;
  const startedAtUnix = s?.createdAt ? Math.floor(Date.parse(s.createdAt) / 1000) : null;
  const coverUrl = typeof s?.previewImageURL === 'string'
    ? s.previewImageURL.replace('{width}', '640').replace('{height}', '360')
    : null;

  return {
    ...buildStandardSummary({
      platform: 'twitch',
      username,
      data,
      streams,
      roomId: s?.id || u?.id || null,
      liveRoomMode: s?.game?.name || null,
      title: s?.title || null,
      coverUrl,
      startedAtUnix: Number.isFinite(startedAtUnix) ? startedAtUnix : null,
      viewerCount: s?.viewersCount ?? null,
      includeAudioByQuality: false,
      owner: u
        ? {
            nickname: u.displayName || u.login,
            uniqueId: u.login,
            verified: !!u.roles?.isPartner,
            followers: u.followers?.totalCount ?? null,
            avatarThumb: u.profileImageURL || undefined,
          }
        : null,
    }),
    live: isLive(data),
  };
}

const TwitchChatSession = createTwitchChatSession({
  normalizeUsername,
  fetchLiveStatus,
});

module.exports = {
  id: 'twitch',
  label: 'Twitch',
  referer: 'https://www.twitch.tv/',
  aliases: [],
  hosts: ['twitch.tv'],
  capabilities: { chat: true },
  normalizeUsername,
  unescapeIrcTag,
  classifyTwitchVariant,
  parseTwitchMasterM3u8,
  parseTwitchIrcLine,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  TwitchChatSession,
  ChatSession: TwitchChatSession,
};
