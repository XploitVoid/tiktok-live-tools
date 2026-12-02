// lib/providers/youtube.js — YouTube Live provider (HTML/InnerTube HLS + Live Chat/Super Chat + optional yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous, getStealthHeaders, stripIdentityHeaders } = require('../stealth');
const { resolveYtDlp, buildYtDlpBaseArgs, pickBestYtDlpHlsUrl } = require('../ytdlp-runtime');
const { withTempCookieFile } = require('../utils');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { defaultYtDlpExec } = require('./shared/ytdlp');
const {
  isLive,
  extractStreamUrls: sharedExtractStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');
const {
  isSafeHttpsUrl,
  classifyHlsVariant: classifyYouTubeVariant,
  parseMasterM3u8: parseYouTubeMasterM3u8,
} = require('./shared/hls');
const {
  estimateSuperChatDiamonds,
  parseYouTubeChatAction,
  createYouTubeChatSession,
} = require('./chat/youtube-chat');

const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const API_CACHE_TTL_MS = Number(process.env.YOUTUBE_API_CACHE_MS) || 5000;

const RESERVED_YT_PATHS = new Set([
  'watch', 'live', 'results', 'feed', 'shorts', 'playlist',
  'channel', 'gaming', 'account', 'premium', 'about', 'embed',
]);

const DEFAULT_CLIENT_VERSION = '2.20250101.01.00';
const ANDROID_CLIENT_VERSION = '20.10.38';
const ANDROID_USER_AGENT = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';
const IOS_CLIENT_VERSION = '20.10.4';
const IOS_USER_AGENT = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';

let lastInnerTubeApiKey = null;

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (
        host !== 'youtube.com' &&
        !host.endsWith('.youtube.com') &&
        host !== 'youtu.be'
      ) {
        return '';
      }

      if (host === 'youtu.be') {
        const seg = url.pathname.replace(/^\/+/, '').split('/')[0] || '';
        return /^[A-Za-z0-9_-]{11}$/.test(seg) ? `v_${seg}` : '';
      }

      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      const first = parts[0] || '';
      if (first === 'watch') {
        const vid = url.searchParams.get('v') || '';
        return /^[A-Za-z0-9_-]{11}$/.test(vid) ? `v_${vid}` : '';
      }
      if ((first === 'live' || first === 'embed' || first === 'shorts') && /^[A-Za-z0-9_-]{11}$/.test(parts[1] || '')) {
        return `v_${parts[1]}`;
      }
      if (first === 'channel' && /^UC[A-Za-z0-9_-]{22}$/.test(parts[1] || '')) {
        return parts[1];
      }
      if ((first === 'c' || first === 'user') && parts[1]) {
        s = parts[1];
      } else {
        s = first;
      }
    } catch {
      return '';
    }
  }

  s = s.replace(/\/(?:live|streams|featured|videos|about)(?:[/?#].*)?$/i, '').replace(/[?#].*$/, '').trim();
  if (/^v_[A-Za-z0-9_-]{11}$/.test(s)) return s;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(s)) return s;

  const handle = s.replace(/^@/, '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,60}$/.test(handle)) return '';
  if (handle.startsWith('.') || /^\.+$/.test(handle) || handle.includes('..')) return '';
  if (RESERVED_YT_PATHS.has(handle)) return '';
  return handle;
}

function buildChannelUrl(rawUsername) {
  const username = normalizeUsername(rawUsername);
  if (!username) return '';
  const vidMatch = username.match(/^v_([A-Za-z0-9_-]{11})$/);
  if (vidMatch) return `${YOUTUBE_ORIGIN}/watch?v=${vidMatch[1]}`;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(username)) {
    return `${YOUTUBE_ORIGIN}/channel/${username}/live`;
  }
  return `${YOUTUBE_ORIGIN}/@${username}/live`;
}

function isAllowedYouTubeHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'youtube.com' ||
    h.endsWith('.youtube.com') ||
    h === 'youtu.be' ||
    h === 'googlevideo.com' ||
    h.endsWith('.googlevideo.com')
  );
}

function isYouTubeCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'youtube.com' || h.endsWith('.youtube.com');
}

function getSafeYouTubeCookie({ accountId = null, forceAnon = false } = {}) {
  if (shouldUseAnonymous('youtube', { accountId, forceAnon })) return '';
  const raw = accountId
    ? accounts.getCredentialsById(accountId, 'youtube')?.sessionId
    : accounts.getActivePlatformCredential('youtube');
  return String(raw || '').replace(/[\r\n]/g, '').trim();
}

function buildYouTubeHeaders(extra = {}, hostname = 'www.youtube.com', authOpts = {}) {
  const anon = shouldUseAnonymous('youtube', authOpts);
  let out;
  if (authOpts?.mobileClient) {
    out = { 'Accept-Language': 'en-US,en;q=0.9', ...(extra && typeof extra === 'object' ? extra : {}) };
    if (anon) out = stripIdentityHeaders(out);
  } else {
    out = getStealthHeaders({
      isAnon: anon,
      platform: 'youtube',
      scopeKey: hostname,
      extraHeaders: anon ? extra : { 'Accept-Language': 'en-US,en;q=0.9', ...extra },
    });
  }
  if (isYouTubeCookieHost(hostname)) {
    const extraCookie = anon ? '' : getSafeYouTubeCookie(authOpts);
    out.Cookie = extraCookie ? `CONSENT=YES+cb; ${extraCookie}` : 'CONSENT=YES+cb';
  }
  return out;
}

const defaultHttpRequest = createProviderHttpClient({
  platform: 'youtube',
  label: 'YouTube',
  isAllowedHost: isAllowedYouTubeHost,
  maxBytes: 5 * 1024 * 1024,
  buildHeaders: ({ parsed, headers, extraOpts }) =>
    buildYouTubeHeaders(headers, parsed.hostname, {
      accountId: extraOpts.accountId ?? null,
      forceAnon: Boolean(extraOpts.forceAnon),
      mobileClient: Boolean(extraOpts.mobileClient),
    }),
});

function extractJsonObjectAfter(html, marker) {
  if (typeof html !== 'string' || !html) return null;
  let startPos = -1;
  if (marker instanceof RegExp) {
    const m = html.match(marker);
    if (!m || m.index === undefined) return null;
    startPos = m.index + m[0].length;
  } else {
    const idx = html.indexOf(String(marker));
    if (idx < 0) return null;
    startPos = idx + String(marker).length;
  }

  let openBrace = startPos;
  while (openBrace < html.length && /\s/.test(html[openBrace])) openBrace++;
  if (openBrace >= html.length || html[openBrace] !== '{') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBrace; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const rawJson = html.slice(openBrace, i + 1);
        try {
          return JSON.parse(rawJson);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function isPlayableDirectAdaptiveUrl(rawUrl, optsOrFmt = false) {
  if (!isSafeHttpsUrl(rawUrl)) return false;
  const ytDlpSolved = typeof optsOrFmt === 'boolean'
    ? optsOrFmt
    : Boolean(optsOrFmt && typeof optsOrFmt === 'object' && optsOrFmt.ytDlpSolved);
  try {
    const u = new URL(rawUrl);
    const c = (u.searchParams.get('c') || '').toUpperCase();
    // Raw InnerTube WEB/MWEB adaptive URLs with an unsolved `n` param return HTTP 403 immediately,
    // whereas yt-dlp's JS runtime already solves `n` challenge parameters before emitting URLs.
    if (!ytDlpSolved && u.searchParams.has('n') && (!c || c === 'WEB' || c === 'MWEB' || c.startsWith('WEB_'))) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractVideoIdFromAdaptiveUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return null;
    const h = u.hostname.toLowerCase();
    if (h !== 'googlevideo.com' && !h.endsWith('.googlevideo.com')) return null;
    if (!/\/videoplayback\b/i.test(u.pathname)) return null;
    const rawId = u.searchParams.get('id') || '';
    const vid = rawId.split('.')[0];
    return /^[A-Za-z0-9_-]{11}$/.test(vid) ? vid : null;
  } catch {
    return null;
  }
}

function pickBestAdaptiveAudio(adaptiveFormats) {
  const audioList = (adaptiveFormats || []).filter(
    (f) => isPlayableDirectAdaptiveUrl(f?.url, f) && /^audio\//i.test(String(f?.mimeType || '')),
  );
  if (audioList.length === 0) return null;
  audioList.sort((a, b) => {
    const aMp4 = /^audio\/mp4/i.test(String(a.mimeType || '')) ? 1 : 0;
    const bMp4 = /^audio\/mp4/i.test(String(b.mimeType || '')) ? 1 : 0;
    if (bMp4 !== aMp4) return bMp4 - aMp4;
    const a140 = Number(a.itag) === 140 ? 1 : 0;
    const b140 = Number(b.itag) === 140 ? 1 : 0;
    if (b140 !== a140) return b140 - a140;
    return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
  });
  return audioList[0];
}

function mergeAdaptiveFormats(streams, adaptiveFormats) {
  if (!streams || !Array.isArray(adaptiveFormats) || adaptiveFormats.length === 0) return streams;
  if (!streams.adaptive) streams.adaptive = {};
  if (!streams.cmaf) streams.cmaf = {};
  if (!streams.audioByQuality) streams.audioByQuality = {};
  if (!Array.isArray(streams.qualities)) streams.qualities = [];

  const bestAudio = pickBestAdaptiveAudio(adaptiveFormats);
  const videoList = adaptiveFormats.filter(
    (f) =>
      isPlayableDirectAdaptiveUrl(f?.url, f) &&
      /^video\//i.test(String(f?.mimeType || '')) &&
      Number(f?.height) >= 1440,
  );
  if (videoList.length === 0) return streams;

  const codecRank = (mime) => {
    const m = String(mime || '').toLowerCase();
    if (m.includes('avc1')) return 3;
    if (m.includes('vp9') || m.includes('vp09')) return 2;
    return 1; // av01 etc.
  };

  videoList.sort((a, b) => {
    const ka = classifyYouTubeVariant({ height: Number(a.height), fps: Number(a.fps) });
    const kb = classifyYouTubeVariant({ height: Number(b.height), fps: Number(b.fps) });
    if (kb.level !== ka.level) return kb.level - ka.level;
    const rc = codecRank(b.mimeType) - codecRank(a.mimeType);
    if (rc !== 0) return rc;
    return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
  });

  const existingKeys = new Set(streams.qualities.map((q) => q.sdkKey));
  for (const f of videoList) {
    const info = classifyYouTubeVariant({ height: Number(f.height), fps: Number(f.fps) });
    if (streams.adaptive[info.sdkKey]) continue;
    streams.adaptive[info.sdkKey] = {
      url: f.url,
      audioUrl: bestAudio?.url || null,
      mimeType: String(f.mimeType || 'video/webm'),
      audioMimeType: String(bestAudio?.mimeType || 'audio/mp4'),
      width: Number(f.width) || null,
      height: Number(f.height) || null,
      fps: Number(f.fps) || 30,
      targetDurationSec: Number(f.targetDurationSec) || 5,
      itag: f.itag ?? null,
      audioItag: bestAudio?.itag ?? null,
    };
    streams.cmaf[info.sdkKey] = f.url;
    if (bestAudio?.url && !streams.hlsByQuality?.[info.sdkKey] && !streams.audioByQuality[info.sdkKey]) {
      streams.audioByQuality[info.sdkKey] = bestAudio.url;
    }
    if (!existingKeys.has(info.sdkKey)) {
      existingKeys.add(info.sdkKey);
      streams.qualities.push({ name: info.label, sdkKey: info.sdkKey, level: info.level });
    }
  }
  streams.qualities.sort((a, b) => (b.level ?? 0) - (a.level ?? 0));
  return streams;
}

function extractChatContinuation(initialData) {
  if (!initialData || typeof initialData !== 'object') return null;
  const conts =
    initialData?.contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer?.continuations;
  if (Array.isArray(conts)) {
    for (const c of conts) {
      const token =
        c?.reloadContinuationData?.continuation ||
        c?.invalidationContinuationData?.continuation ||
        c?.timedContinuationData?.continuation;
      if (token) return token;
    }
  }

  const subMenuItems =
    initialData?.contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer?.header
      ?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems;
  if (Array.isArray(subMenuItems)) {
    const liveChatItem = subMenuItems.find((s) => s?.continuation?.reloadContinuationData?.continuation);
    if (liveChatItem) return liveChatItem.continuation.reloadContinuationData.continuation;
  }
  return null;
}

function extractViewerCountFromInitialData(initialData) {
  const contents = initialData?.contents?.twoColumnWatchNextResults?.results?.results?.contents;
  if (!Array.isArray(contents)) return null;
  for (const c of contents) {
    const vcRenderer = c?.videoPrimaryInfoRenderer?.viewCount?.videoViewCountRenderer;
    if (!vcRenderer) continue;
    const raw = vcRenderer.originalViewCount || vcRenderer.viewCount?.runs?.[0]?.text || vcRenderer.viewCount?.simpleText || '';
    const s = String(raw || '').trim();
    if (!s) continue;
    const compact = s.match(/([\d.,]+)\s*([KMB])\b/i);
    if (compact) {
      const num = Number(compact[1].replace(/,/g, ''));
      if (Number.isFinite(num)) {
        const suffix = compact[2].toUpperCase();
        const mult = suffix === 'K' ? 1e3 : suffix === 'M' ? 1e6 : 1e9;
        return Math.round(num * mult);
      }
    }
    const digits = s.replace(/[^\d]/g, '');
    if (digits) return Number(digits);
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

function extractYtDlpHighFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  if (formats.length === 0) return { adaptiveFormats: [], highHlsFormats: [] };

  const audioOnly = formats
    .filter((f) => f && f.vcodec === 'none' && f.acodec !== 'none' && isSafeHttpsUrl(f.url))
    .sort((a, b) => {
      const brDiff = (Number(b?.abr) || Number(b?.tbr) || 0) - (Number(a?.abr) || Number(a?.tbr) || 0);
      if (brDiff !== 0) return brDiff;
      const highDiff = (/\bhigh\b/i.test(String(b?.format_note || '')) ? 1 : 0) - (/\bhigh\b/i.test(String(a?.format_note || '')) ? 1 : 0);
      if (highDiff !== 0) return highDiff;
      return (Number(b?.format_id) || 0) - (Number(a?.format_id) || 0);
    });

  const isM3u8Fmt = (f) => /m3u8/i.test(`${f?.protocol || ''} ${f?.ext || ''} ${f?.url || ''}`);
  const hlsAudio = audioOnly.find((f) => isM3u8Fmt(f)) || null;
  const adaptiveAudio = audioOnly.find((f) => !isM3u8Fmt(f)) || null;

  const adaptiveFormats = [];
  const highHlsFormats = [];

  for (const f of formats) {
    if (!f || f.vcodec === 'none' || !isSafeHttpsUrl(f.url)) continue;
    const height = Number(f.height) || 0;
    if (height < 1440) continue;
    const fps = Number(f.fps) || 30;
    const bitrate = Math.round((Number(f.vbr || f.tbr) || 0) * 1000);
    if (isM3u8Fmt(f)) {
      highHlsFormats.push({
        url: f.url,
        height,
        fps,
        bitrate,
        audioUrl: f.acodec === 'none' ? (hlsAudio?.url || adaptiveAudio?.url || null) : null,
      });
    } else {
      const ext = String(f.ext || '').toLowerCase();
      const container = ext === 'mp4' ? 'mp4' : 'webm';
      const vcodec = f.vcodec ? `; codecs="${f.vcodec}"` : '';
      const itag = Number.isFinite(Number(f.format_id)) ? Number(f.format_id) : (f.format_id ?? null);
      adaptiveFormats.push({
        url: f.url,
        mimeType: `video/${container}${vcodec}`,
        width: Number(f.width) || null,
        height,
        fps,
        bitrate,
        targetDurationSec: Number(f.targetDurationSec) || 5,
        itag,
        ytDlpSolved: true,
      });
    }
  }

  if (adaptiveFormats.length > 0 && adaptiveAudio) {
    const aExt = String(adaptiveAudio.ext || '').toLowerCase();
    const aMime = aExt === 'mp4' || aExt === 'm4a'
      ? 'audio/mp4; codecs="mp4a.40.2"'
      : `audio/${aExt === 'webm' ? 'webm' : 'mp4'}${adaptiveAudio.acodec ? `; codecs="${adaptiveAudio.acodec}"` : ''}`;
    const aItag = Number.isFinite(Number(adaptiveAudio.format_id)) ? Number(adaptiveAudio.format_id) : null;
    adaptiveFormats.push({
      url: adaptiveAudio.url,
      mimeType: aMime,
      bitrate: Math.round((Number(adaptiveAudio.abr || adaptiveAudio.tbr) || 0) * 1000),
      itag: aItag,
      ytDlpSolved: true,
    });
  }

  return { adaptiveFormats, highHlsFormats };
}

async function fetchViaYtDlp(channelUrl, { ytDlpExec, isAnon = true, cookie = '', videoPassword = '', extractorArgs = '' } = {}) {
  if (!channelUrl) return null;
  let parsedUrl;
  try { parsedUrl = new URL(channelUrl); } catch { return null; }
  if (parsedUrl.protocol !== 'https:' || !isAllowedYouTubeHost(parsedUrl.hostname)) return null;

  const runner = typeof ytDlpExec === 'function' ? ytDlpExec : defaultYtDlpExec;
  const bin = typeof ytDlpExec === 'function' ? 'yt-dlp' : resolveYtDlp();
  if (!bin) return null;

  const useAnon = Boolean(isAnon);
  const runWithCookies = (cookieFile) => {
    const args = [
      ...buildYtDlpBaseArgs({ isAnon: useAnon, cookieFile, platform: 'youtube', videoPassword, extractorArgs }),
      '-j',
      '--',
      channelUrl,
    ];
    return runner(bin, args);
  };

  const stdout = !useAnon && cookie
    ? await withTempCookieFile(cookie, '.youtube.com', runWithCookies)
    : await runWithCookies(null);
  const info = JSON.parse(String(stdout || '').trim().split(/\r?\n/)[0] || '{}');
  const hlsUrl = pickBestYtDlpHlsUrl(info);
  const { adaptiveFormats, highHlsFormats } = extractYtDlpHighFormats(info);

  return {
    isLive: Boolean(info.is_live && (hlsUrl || adaptiveFormats.length > 0 || highHlsFormats.length > 0)),
    hlsManifestUrl: hlsUrl,
    adaptiveFormats,
    highHlsFormats,
    videoId: info.id || null,
    title: info.title || null,
    author: info.uploader || info.channel || null,
    channelId: info.channel_id || null,
    viewerCount: (info.concurrent_view_count != null && info.concurrent_view_count !== '' && Number.isFinite(Number(info.concurrent_view_count)))
      ? Number(info.concurrent_view_count)
      : null,
    coverUrl: info.thumbnail || null,
    startedAtUnix: (info.release_timestamp != null && info.release_timestamp !== '' && Number.isFinite(Number(info.release_timestamp)) && Number(info.release_timestamp) > 0)
      ? Number(info.release_timestamp)
      : null,
  };
}

async function queryMobileInnerTubePlayer(
  videoId,
  {
    apiKey,
    visitorData = null,
    accountId = null,
    forceAnon = false,
    requester = defaultHttpRequest,
    requireHighAdaptive = false,
    needHls = false,
  } = {},
) {
  if (!videoId || !apiKey) return { hlsManifestUrl: null, adaptiveFormats: [] };
  const anon = shouldUseAnonymous('youtube', { accountId, forceAnon });
  const effectiveVisitorData = anon ? null : visitorData;
  const clientTries = [
    {
      ua: ANDROID_USER_AGENT,
      id: '3',
      ver: ANDROID_CLIENT_VERSION,
      client: {
        clientName: 'ANDROID',
        clientVersion: ANDROID_CLIENT_VERSION,
        androidSdkVersion: 34,
        hl: 'en',
        gl: 'US',
        ...(effectiveVisitorData ? { visitorData: effectiveVisitorData } : {}),
      },
    },
    {
      ua: IOS_USER_AGENT,
      id: '5',
      ver: IOS_CLIENT_VERSION,
      client: {
        clientName: 'IOS',
        clientVersion: IOS_CLIENT_VERSION,
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl: 'en',
        gl: 'US',
        ...(effectiveVisitorData ? { visitorData: effectiveVisitorData } : {}),
      },
    },
  ];
  let hlsManifestUrl = null;
  let adaptiveFormats = [];
  for (const ct of clientTries) {
    try {
      const playerRes = await requester(
        `${YOUTUBE_ORIGIN}/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`,
        {
          method: 'POST',
          accountId,
          forceAnon,
          mobileClient: true,
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': ct.ua,
            'X-YouTube-Client-Name': ct.id,
            'X-YouTube-Client-Version': ct.ver,
            ...(effectiveVisitorData ? { 'X-Goog-Visitor-Id': effectiveVisitorData } : {}),
          },
          body: JSON.stringify({
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
            context: { client: ct.client },
          }),
        },
      );
      if (playerRes?.ok && playerRes.text) {
        const pJson = JSON.parse(playerRes.text);
        if (!hlsManifestUrl && pJson?.streamingData?.hlsManifestUrl) {
          hlsManifestUrl = pJson.streamingData.hlsManifestUrl;
        }
        const pAdaptive = pJson?.streamingData?.adaptiveFormats;
        if (Array.isArray(pAdaptive) && pAdaptive.some((f) => isPlayableDirectAdaptiveUrl(f?.url))) {
          adaptiveFormats = pAdaptive;
        }
        const gotDirectHigh = adaptiveFormats.some(
          (f) => Number(f?.height) >= 1440 && isPlayableDirectAdaptiveUrl(f?.url),
        );
        if ((!needHls || hlsManifestUrl) && (!requireHighAdaptive || gotDirectHigh)) break;
      }
    } catch {
      // Try next InnerTube client
    }
  }
  return { hlsManifestUrl, adaptiveFormats };
}

async function fetchLiveStatus(rawUsername, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false, videoPassword = '', extractorArgs = '' } = {}) {
  const username = normalizeUsername(rawUsername);
  if (!username) throw new Error('invalid youtube username');

  const anon = shouldUseAnonymous('youtube', { accountId, forceAnon });
  const cacheCtx = anon ? 'a' : (accountId ? `u:${accountId}` : 'u');
  const cacheKey = `${cacheCtx}:${username}`;
  const hasSecretOrCustom = Boolean(videoPassword || extractorArgs);
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;
  const channelUrl = buildChannelUrl(username);

  const run = async () => {
    const ytCookie = getSafeYouTubeCookie({ accountId, forceAnon });
    let apiKey = null;
    let clientVersion = DEFAULT_CLIENT_VERSION;
    let videoId = null;
    let channelId = /^UC[A-Za-z0-9_-]{22}$/.test(username) ? username : null;
    let author = null;
    let title = null;
    let coverUrl = null;
    let avatarThumb = null;
    let startedAtUnix = null;
    let viewerCount = null;
    let isLiveFlag = false;
    let hlsManifestUrl = null;
    let adaptiveFormats = [];
    let hasAnyHighAdaptiveMeta = false;
    let ytdHighHlsFormats = [];
    let liveChatContinuation = null;

    let parsedYouTubePage = false;
    let primaryErr = null;

    try {
      const htmlRes = await requester(channelUrl, { method: 'GET', accountId, forceAnon });
      if (!htmlRes?.ok && Number(htmlRes?.status || 0) !== 404) {
        primaryErr = new Error(`YouTube HTTP ${htmlRes?.status || 0}`);
      }
      if (htmlRes?.ok && htmlRes.text) {
        const html = htmlRes.text;
        const keyM = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
        if (keyM) {
          apiKey = keyM[1];
          lastInnerTubeApiKey = apiKey;
        }
        const verM = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
        if (verM) clientVersion = verM[1];
        const visitorM = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/);
        const visitorData = visitorM ? visitorM[1] : null;

        const player = extractJsonObjectAfter(html, /(?:var\s+ytInitialPlayerResponse\s*=|"playerResponse"\s*:)/);
        const initialData = extractJsonObjectAfter(html, /(?:var\s+ytInitialData\s*=|window\["ytInitialData"\]\s*=)/);
        parsedYouTubePage = Boolean(player || initialData);

        const vd = player?.videoDetails || null;
        const micro = player?.microformat?.playerMicroformatRenderer || null;
        const playability = player?.playabilityStatus || null;
        const streaming = player?.streamingData || null;

        videoId = vd?.videoId || null;
        channelId = vd?.channelId || micro?.externalChannelId || channelId;
        author = vd?.author || micro?.ownerChannelName || initialData?.metadata?.channelMetadataRenderer?.title || null;
        title = vd?.title || micro?.title?.simpleText || null;

        const thumbs = vd?.thumbnail?.thumbnails || micro?.thumbnail?.thumbnails || [];
        if (Array.isArray(thumbs) && thumbs.length > 0) {
          coverUrl = thumbs[thumbs.length - 1]?.url || null;
        }
        const avatarList =
          initialData?.metadata?.channelMetadataRenderer?.avatar?.thumbnails ||
          initialData?.contents?.twoColumnWatchNextResults?.results?.results?.contents?.[1]
            ?.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer?.thumbnail?.thumbnails ||
          [];
        if (Array.isArray(avatarList) && avatarList.length > 0) {
          avatarThumb = avatarList[avatarList.length - 1]?.url || null;
        }

        const startDateStr = micro?.liveBroadcastDetails?.startTimestamp || micro?.publishDate || null;
        if (startDateStr) {
          const parsed = Math.floor(Date.parse(startDateStr) / 1000);
          if (Number.isFinite(parsed)) startedAtUnix = parsed;
        }

        viewerCount = extractViewerCountFromInitialData(initialData);
        if (viewerCount == null && vd?.viewCount && vd?.isLive) {
          const n = Number(String(vd.viewCount).replace(/[^\d]/g, ''));
          if (Number.isFinite(n)) viewerCount = n;
        }

        hlsManifestUrl = streaming?.hlsManifestUrl || null;
        adaptiveFormats = Array.isArray(streaming?.adaptiveFormats) ? streaming.adaptiveFormats : [];
        isLiveFlag = Boolean(
          vd?.isLive === true ||
          (vd?.isLive !== false && playability?.status === 'OK' && vd?.isLiveContent && hlsManifestUrl),
        );

        liveChatContinuation = extractChatContinuation(initialData);
        if (!liveChatContinuation) {
          const contM = html.match(/"liveChatRenderer"[\s\S]{0,1200}?"continuation"\s*:\s*"([^"]+)"/);
          if (contM) liveChatContinuation = contM[1];
        }

        const hasDirectHighAdaptive = adaptiveFormats.some(
          (f) => Number(f?.height) >= 1440 && isPlayableDirectAdaptiveUrl(f?.url),
        );
        hasAnyHighAdaptiveMeta = adaptiveFormats.some((f) => Number(f?.height) >= 1440);

        // Query ANDROID/IOS InnerTube player if web HTML omitted hlsManifestUrl or omitted playable 2K/4K adaptive URLs
        if (isLiveFlag && videoId && apiKey && (!hlsManifestUrl || (hasAnyHighAdaptiveMeta && !hasDirectHighAdaptive))) {
          const inner = await queryMobileInnerTubePlayer(videoId, {
            apiKey,
            visitorData,
            accountId,
            forceAnon,
            requester,
            requireHighAdaptive: hasAnyHighAdaptiveMeta,
            needHls: !hlsManifestUrl,
          });
          if (!hlsManifestUrl && inner.hlsManifestUrl) {
            hlsManifestUrl = inner.hlsManifestUrl;
          }
          if (inner.adaptiveFormats.length > 0) {
            adaptiveFormats = inner.adaptiveFormats;
          }
        }
      }
    } catch (e) {
      primaryErr = e;
      // Allow optional yt-dlp fallback below
    }

    const hasDirectHighAfterInnerTube = adaptiveFormats.some(
      (f) => Number(f?.height) >= 1440 && isPlayableDirectAdaptiveUrl(f?.url, f),
    );
    const needYtDlpForHigh = Boolean(
      isLiveFlag && hasAnyHighAdaptiveMeta && !hasDirectHighAfterInnerTube && (!fetchImpl || ytDlpExec),
    );

    if ((!parsedYouTubePage || (isLiveFlag && !hlsManifestUrl) || needYtDlpForHigh) && useYtDlpFallback) {
      try {
        const ytd = await fetchViaYtDlp(channelUrl, { ytDlpExec, isAnon: anon, cookie: ytCookie, videoPassword, extractorArgs });
        if (ytd) parsedYouTubePage = true;
        if (ytd && ytd.isLive) {
          isLiveFlag = true;
          if (!hlsManifestUrl && ytd.hlsManifestUrl) hlsManifestUrl = ytd.hlsManifestUrl;
          videoId = videoId || ytd.videoId;
          title = title || ytd.title;
          author = author || ytd.author;
          channelId = channelId || ytd.channelId;
          if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
          coverUrl = coverUrl || ytd.coverUrl;
          if (startedAtUnix == null && ytd.startedAtUnix != null) startedAtUnix = ytd.startedAtUnix;
          if (!hasDirectHighAfterInnerTube && Array.isArray(ytd.adaptiveFormats) && ytd.adaptiveFormats.length > 0) {
            adaptiveFormats = ytd.adaptiveFormats;
          }
          if (Array.isArray(ytd.highHlsFormats) && ytd.highHlsFormats.length > 0) {
            ytdHighHlsFormats = ytd.highHlsFormats;
          }
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!parsedYouTubePage && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    let streams = null;
    const hasAdaptiveUrls = adaptiveFormats.some((f) => isPlayableDirectAdaptiveUrl(f?.url, f));
    const hasHighHls = ytdHighHlsFormats.length > 0;
    if (isLiveFlag && (hlsManifestUrl || hasAdaptiveUrls || hasHighHls)) {
      if (hlsManifestUrl) {
        try {
          const m3u8Res = await requester(hlsManifestUrl, { method: 'GET', accountId, forceAnon });
          if (m3u8Res?.ok && m3u8Res.text) {
            streams = parseYouTubeMasterM3u8(m3u8Res.text, hlsManifestUrl);
          }
        } catch {
          // Surface master URL even if variant parsing fails
        }
      }
      if (!streams || (!hasStreamUrls(streams) && hlsManifestUrl)) {
        streams = {
          hls: hlsManifestUrl,
          hlsByQuality: hlsManifestUrl ? { origin: hlsManifestUrl } : {},
          audioByQuality: {},
          flv: {},
          cmaf: {},
          adaptive: {},
          hevc: { hls: {}, flv: {}, cmaf: {} },
          qualities: hlsManifestUrl ? [{ name: 'source', sdkKey: 'origin', level: 100 }] : [],
          hevcQualities: [],
        };
      }
      mergeAdaptiveFormats(streams, adaptiveFormats);
      if (ytdHighHlsFormats.length > 0) {
        const sortedHighHls = [...ytdHighHlsFormats].sort((a, b) => {
          const ka = classifyYouTubeVariant({ height: a.height, fps: a.fps });
          const kb = classifyYouTubeVariant({ height: b.height, fps: b.fps });
          if (kb.level !== ka.level) return kb.level - ka.level;
          return (b.bitrate || 0) - (a.bitrate || 0);
        });
        for (const hf of sortedHighHls) {
          const info = classifyYouTubeVariant({ height: hf.height, fps: hf.fps });
          if (!streams.hlsByQuality[info.sdkKey]) {
            streams.hlsByQuality[info.sdkKey] = hf.url;
            if (hf.audioUrl) {
              streams.audioByQuality[info.sdkKey] = hf.audioUrl;
            } else if (streams.audioByQuality[info.sdkKey] && streams.audioByQuality[info.sdkKey] === streams.adaptive?.[info.sdkKey]?.audioUrl) {
              delete streams.audioByQuality[info.sdkKey];
            }
            if (!streams.qualities.some((q) => q.sdkKey === info.sdkKey)) {
              streams.qualities.push({ name: info.label, sdkKey: info.sdkKey, level: info.level });
            }
          }
        }
        streams.qualities.sort((a, b) => (b.level ?? 0) - (a.level ?? 0));
      }
    }

    return {
      username,
      authenticated: !anon && Boolean(ytCookie),
      stealth: anon || !ytCookie,
      videoId,
      channelId,
      author,
      title,
      coverUrl,
      avatarThumb,
      startedAtUnix,
      viewerCount,
      isLive: Boolean(isLiveFlag),
      streams,
      masterHlsUrl: hlsManifestUrl,
      apiKey,
      clientVersion,
      liveChatContinuation,
    };
  };

  return cache.getOrFetch(cacheKey, run, {
    noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) || hasSecretOrCustom,
  });
}

async function refreshAdaptiveUrls({
  videoId,
  quality = null,
  videoItag = null,
  audioItag = null,
  accountId = null,
  forceAnon = false,
  fetchImpl,
} = {}) {
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return null;
  }
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;
  const anon = shouldUseAnonymous('youtube', { accountId, forceAnon });

  const fetchWatchMeta = async () => {
    try {
      const htmlRes = await requester(`${YOUTUBE_ORIGIN}/watch?v=${encodeURIComponent(videoId)}`, {
        method: 'GET',
        accountId,
        forceAnon,
      });
      if (htmlRes?.ok && htmlRes.text) {
        const keyM = htmlRes.text.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
        const visitorM = htmlRes.text.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/);
        const key = keyM ? keyM[1] : null;
        if (key) lastInnerTubeApiKey = key;
        return {
          apiKey: key,
          visitorData: visitorM ? visitorM[1] : null,
        };
      }
    } catch {}
    return { apiKey: null, visitorData: null };
  };

  let usedCachedKey = false;
  let apiKey = lastInnerTubeApiKey;
  let visitorData = null;
  if (!apiKey) {
    const meta = await fetchWatchMeta();
    apiKey = meta.apiKey;
    visitorData = meta.visitorData;
  } else {
    usedCachedKey = true;
  }
  if (!apiKey) return null;

  let inner = await queryMobileInnerTubePlayer(videoId, {
    apiKey,
    visitorData: anon ? null : visitorData,
    accountId,
    forceAnon,
    requester,
    requireHighAdaptive: true,
    needHls: false,
  });

  let freshAdaptive = (inner.adaptiveFormats || []).filter((f) => isPlayableDirectAdaptiveUrl(f?.url));
  if (freshAdaptive.length === 0 && usedCachedKey) {
    const meta = await fetchWatchMeta();
    if (meta.apiKey) {
      inner = await queryMobileInnerTubePlayer(videoId, {
        apiKey: meta.apiKey,
        visitorData: anon ? null : meta.visitorData,
        accountId,
        forceAnon,
        requester,
        requireHighAdaptive: true,
        needHls: false,
      });
      freshAdaptive = (inner.adaptiveFormats || []).filter((f) => isPlayableDirectAdaptiveUrl(f?.url, f));
    }
  }
  if (freshAdaptive.length === 0) return null;

  const merged = mergeAdaptiveFormats(
    { hls: null, hlsByQuality: {}, audioByQuality: {}, flv: {}, cmaf: {}, adaptive: {}, qualities: [] },
    freshAdaptive,
  );

  let videoEntry = null;
  const targetVItag = Number(videoItag);
  if (Number.isFinite(targetVItag) && targetVItag > 0) {
    const byItag = freshAdaptive.find(
      (f) => Number(f?.itag) === targetVItag && /^video\//i.test(String(f?.mimeType || '')),
    );
    if (byItag) {
      videoEntry = {
        url: byItag.url,
        mimeType: String(byItag.mimeType || 'video/webm'),
      };
    }
  }
  if (!videoEntry && quality && merged.adaptive[quality]?.url) {
    videoEntry = merged.adaptive[quality];
  }
  if (!videoEntry) {
    const priority = ['uhd4k_60', 'uhd4k', 'qhd_60', 'qhd'];
    for (const q of priority) {
      if (merged.adaptive[q]?.url) {
        videoEntry = merged.adaptive[q];
        break;
      }
    }
    if (!videoEntry) {
      const firstKey = Object.keys(merged.adaptive)[0];
      if (firstKey) videoEntry = merged.adaptive[firstKey];
    }
  }

  let audioEntry = null;
  const targetAItag = Number(audioItag);
  if (Number.isFinite(targetAItag) && targetAItag > 0) {
    const byAudioItag = freshAdaptive.find(
      (f) => Number(f?.itag) === targetAItag && /^audio\//i.test(String(f?.mimeType || '')),
    );
    if (byAudioItag) audioEntry = byAudioItag;
  }
  if (!audioEntry) {
    audioEntry = pickBestAdaptiveAudio(freshAdaptive);
  }

  const videoUrl = videoEntry?.url || null;
  const audioUrl = audioEntry?.url || null;
  if (!videoUrl && !audioUrl) return null;

  return {
    videoUrl,
    audioUrl,
    videoMime: videoEntry?.mimeType || 'video/webm',
    audioMime: audioEntry?.mimeType || 'audio/mp4',
  };
}

function extractStreamUrls(data) {
  return sharedExtractStreamUrls(data, { includeAudio: true, includeAdaptive: true });
}

function pickPreferredStream(streams) {
  if (!streams) return null;
  const priority = ['uhd4k_60', 'uhd4k', 'qhd_60', 'qhd', 'origin', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'];
  const withAudio = (q, obj) => {
    const audioUrl = streams.audioByQuality?.[q];
    return audioUrl ? { ...obj, audioUrl } : obj;
  };
  for (const q of priority) {
    if (streams.hlsByQuality?.[q]) return withAudio(q, { url: streams.hlsByQuality[q], kind: 'hls', quality: q });
    if (streams.adaptive?.[q]) return { ...streams.adaptive[q], kind: 'yt_adaptive', quality: q };
  }
  const entries = Object.entries(streams.hlsByQuality || {}).filter(([k, v]) => k !== 'ao' && Boolean(v));
  if (entries.length) return withAudio(entries[0][0], { url: entries[0][1], kind: 'hls', quality: entries[0][0] });
  if (streams.hls) return { url: streams.hls, kind: 'hls', quality: 'origin' };
  if (streams.hlsByQuality?.ao) return { url: streams.hlsByQuality.ao, kind: 'hls', quality: 'ao' };
  return null;
}

function hasStreamUrls(streams) {
  return !!(
    streams?.hls ||
    Object.keys(streams?.hlsByQuality || {}).length > 0 ||
    Object.keys(streams?.adaptive || {}).length > 0
  );
}

function buildSummary(username, data, streams) {
  const displayName = data?.author || username;
  return buildStandardSummary({
    platform: 'youtube',
    username,
    data,
    streams,
    roomId: data?.videoId || data?.channelId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: Number.isFinite(data?.startedAtUnix) ? data.startedAtUnix : null,
    viewerCount: data?.viewerCount ?? null,
    owner: (data?.author || data?.channelId || data?.avatarThumb)
      ? {
          nickname: displayName,
          uniqueId: username,
          verified: false,
          followers: null,
          avatarThumb: data?.avatarThumb || undefined,
        }
      : null,
  });
}

const YouTubeChatSession = createYouTubeChatSession({
  normalizeUsername,
  getSafeYouTubeCookie,
  defaultHttpRequest,
  fetchLiveStatus,
});

module.exports = {
  id: 'youtube',
  label: 'YouTube',
  referer: 'https://www.youtube.com/',
  aliases: ['yt'],
  hosts: ['youtube.com'],
  exactHosts: ['youtu.be'],
  capabilities: { chat: true },
  normalizeUsername,
  buildChannelUrl,
  buildYouTubeHeaders,
  defaultHttpRequest,
  extractJsonObjectAfter,
  extractViewerCountFromInitialData,
  classifyYouTubeVariant,
  isPlayableDirectAdaptiveUrl,
  extractVideoIdFromAdaptiveUrl,
  mergeAdaptiveFormats,
  refreshAdaptiveUrls,
  extractYtDlpHighFormats,
  parseYouTubeMasterM3u8,
  parseYouTubeChatAction,
  estimateSuperChatDiamonds,
  resolveYtDlp,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  YouTubeChatSession,
  ChatSession: YouTubeChatSession,
};
