// lib/providers/soop.js — SOOP Live provider (Global sooplive.com + Korea sooplive.co.kr/afreecatv.com + WS chat + yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { isCookieHeaderString } = require('../utils/cookies');
const { createProviderHttpClient } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { createYtDlpFetcher } = require('./shared/ytdlp');
const { resolveHlsPlaylist } = require('./shared/hls');
const {
  stripCookieControlChars,
  isLive,
  extractStreamUrls,
  pickPreferredStream: sharedPickPreferredStream,
  hasStreamUrls,
  buildStandardSummary,
} = require('./shared/streams');
const {
  buildSoopPacket,
  parseSoopKoreaPacket,
  createSoopChatSession,
} = require('./chat/soop-chat');

const API_CACHE_TTL_MS = Number(process.env.SOOP_API_CACHE_MS) || 5000;

const RESERVED_SOOP_PATHS = new Set([
  'browse', 'categories', 'following', 'login', 'signup', 'search',
  'settings', 'terms', 'privacy', 'vod', 'clip', 'clips', 'api',
  'live', 'station', 'catch', 'afreeca',
]);

function isKoreaHost(host) {
  return (
    host === 'sooplive.co.kr' ||
    host.endsWith('.sooplive.co.kr') ||
    host === 'afreecatv.com' ||
    host.endsWith('.afreecatv.com') ||
    host === 'afreeca.tv' ||
    host.endsWith('.afreeca.tv')
  );
}

function isGlobalHost(host) {
  return (
    host === 'sooplive.com' ||
    host.endsWith('.sooplive.com') ||
    host === 'sooplive-cdn.com' ||
    host.endsWith('.sooplive-cdn.com')
  );
}

function isAllowedSoopHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return isKoreaHost(h) || isGlobalHost(h);
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  let forceKorea = false;

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*(?:sooplive\.co\.kr|sooplive\.com|afreecatv\.com|afreeca\.tv)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (!isAllowedSoopHost(host)) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      if (isKoreaHost(host)) {
        forceKorea = true;
        const idx = parts.findIndex((p) => !['station', 'catch', 'live', 'player'].includes(p.toLowerCase()));
        s = idx >= 0 ? parts[idx] : (parts[0] || '');
      } else {
        s = parts[0] || '';
      }
    } catch {
      return '';
    }
  }

  s = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim().toLowerCase();
  if (!s) return '';

  if (s.startsWith('kr_')) {
    const bj = s.slice(3);
    if (!/^[a-z0-9_-]{2,32}$/.test(bj)) return '';
    return `kr_${bj}`;
  }

  if (forceKorea) {
    if (!/^[a-z0-9_-]{2,32}$/.test(s) || RESERVED_SOOP_PATHS.has(s)) return '';
    return `kr_${s}`;
  }

  if (!/^[a-z0-9_.-]{2,40}$/.test(s)) return '';
  if (s.startsWith('.') || /^\.+$/.test(s) || s.includes('..')) return '';
  if (RESERVED_SOOP_PATHS.has(s)) return '';
  return s;
}

function formatSoopCookie(raw) {
  const cleaned = stripCookieControlChars(raw);
  if (!cleaned) return '';
  return isCookieHeaderString(cleaned) ? cleaned : `AuthTicket=${cleaned}`;
}

const defaultHttpRequest = createProviderHttpClient({
  platform: 'soop',
  label: 'SOOP',
  isAllowedHost: isAllowedSoopHost,
  includeScopeKey: true,
  getReferer: (parsed) => (isKoreaHost(parsed.hostname.toLowerCase()) ? 'https://play.sooplive.co.kr/' : 'https://play.sooplive.com/'),
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'soop',
  isAllowedHost: isAllowedSoopHost,
  defaultCookieDomain: '.sooplive.com',
});

function normalizeSoopAvatarUrl(raw) {
  if (typeof raw !== 'string') return undefined;
  let s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('//')) s = `https:${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || !isAllowedSoopHost(u.hostname)) {
      return undefined;
    }
    return u.toString();
  } catch {
    return undefined;
  }
}

function parseKstTimestampToUnix(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) return null;
  const ms = Date.parse(`${trimmed.replace(' ', 'T')}+09:00`);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

async function fetchSoopStation(bjId, requester) {
  try {
    const res = await requester(`https://chapi.sooplive.com/api/${encodeURIComponent(bjId)}/station`, {
      method: 'GET',
      headers: { Referer: 'https://www.sooplive.com/' },
    });
    if (!res?.ok || !res.text) return null;
    const json = JSON.parse(res.text);
    if (!json || typeof json !== 'object') return null;

    const rawViewers = json?.broad?.current_sum_viewer;
    const viewerCount = rawViewers != null && rawViewers !== '' && Number.isFinite(Number(rawViewers)) && Number(rawViewers) >= 0
      ? Number(rawViewers)
      : null;

    const rawFans = json?.station?.upd?.fan_cnt;
    const followers = rawFans != null && rawFans !== '' && Number.isFinite(Number(rawFans)) && Number(rawFans) >= 0
      ? Number(rawFans)
      : null;

    const nickname = typeof json?.station?.user_nick === 'string' && json.station.user_nick.trim()
      ? json.station.user_nick.trim()
      : null;
    const title = typeof json?.broad?.broad_title === 'string' && json.broad.broad_title.trim()
      ? json.broad.broad_title.trim()
      : null;
    const avatarThumb = normalizeSoopAvatarUrl(json?.profile_image);
    const startedAtUnix = json?.broad ? parseKstTimestampToUnix(json?.station?.broad_start) : null;

    return { viewerCount, followers, nickname, title, avatarThumb, startedAtUnix };
  } catch {
    return null;
  }
}

async function fetchKoreaLiveStatus(bjId, requester, headers, { isExplicitKr = false } = {}) {
  const comApiUrl = `https://live.sooplive.com/afreeca/player_live_api.php?bjid=${encodeURIComponent(bjId)}`;
  const krApiUrl = `https://live.sooplive.co.kr/afreeca/player_live_api.php?bjid=${encodeURIComponent(bjId)}`;
  const liveBody = new URLSearchParams({
    bid: bjId,
    bno: '',
    type: 'live',
    confirm_adult: 'true',
    player_type: 'html5',
    mode: 'landing',
    from_api: '0',
    pwd: '',
    stream_type: 'common',
    quality: 'HD',
  }).toString();

  let activeApiUrl = comApiUrl;
  let usedKrFallback = false;
  let liveRes;
  let comErr = null;
  try {
    liveRes = await requester(comApiUrl, {
      method: 'POST',
      headers: { ...headers, Referer: 'https://play.sooplive.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: liveBody,
    });
  } catch (e) {
    comErr = e;
  }
  if (!liveRes?.ok || !liveRes.text) {
    try {
      const krRes = await requester(krApiUrl, {
        method: 'POST',
        headers: { ...headers, Referer: 'https://play.sooplive.co.kr/', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: liveBody,
      });
      if (krRes?.ok && krRes.text) {
        liveRes = krRes;
        activeApiUrl = krApiUrl;
        usedKrFallback = true;
      } else if (!liveRes) {
        liveRes = krRes;
      }
    } catch (krErr) {
      if (!liveRes && comErr) throw comErr;
      if (!liveRes) throw krErr;
    }
  }

  if (!liveRes?.ok || !liveRes.text) {
    throw new Error(`SOOP API HTTP ${liveRes?.status || 0}`);
  }
  let liveJson;
  try { liveJson = JSON.parse(liveRes.text); } catch {
    throw new Error('SOOP API returned invalid JSON');
  }

  const ch = liveJson?.CHANNEL || null;
  const region = isExplicitKr ? 'kr' : 'global';
  if (!ch || Number(ch.RESULT) !== 1 || !ch.BNO) {
    const station = ch ? await fetchSoopStation(bjId, requester) : null;
    return {
      region,
      found: Boolean(ch),
      isLive: false,
      bjId,
      nickname: ch?.BJNICK || station?.nickname || bjId,
      title: ch?.TITLE || null,
      bno: null,
      avatarThumb: station?.avatarThumb,
      viewerCount: null,
      followers: station?.followers ?? null,
      startedAtUnix: null,
      chatMeta: null,
      streams: null,
    };
  }

  const bno = String(ch.BNO);
  const defaultRmd = usedKrFallback ? 'https://livestream-manager.sooplive.co.kr' : 'https://livestream-manager.sooplive.com';
  let rmd = defaultRmd;
  if (typeof ch.RMD === 'string' && ch.RMD.startsWith('https://')) {
    try {
      const rmdUrl = new URL(ch.RMD);
      if (!rmdUrl.username && !rmdUrl.password && isAllowedSoopHost(rmdUrl.hostname)) {
        rmd = rmdUrl.origin;
      }
    } catch {}
  }

  const formHeaders = {
    ...headers,
    Referer: usedKrFallback ? 'https://play.sooplive.co.kr/' : 'https://play.sooplive.com/',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const aidBody = new URLSearchParams({
    bid: bjId,
    bno,
    type: 'aid',
    quality: 'original',
    stream_type: 'common',
    player_type: 'html5',
    mode: 'landing',
    from_api: '0',
    pwd: '',
  }).toString();

  let aidToken = '';
  const stationPromise = fetchSoopStation(bjId, requester);
  try {
    const aidRes = await requester(activeApiUrl, { method: 'POST', headers: formHeaders, body: aidBody });
    if (aidRes?.ok && aidRes.text) {
      const aidJson = JSON.parse(aidRes.text);
      aidToken = aidJson?.CHANNEL?.AID || '';
    }
  } catch {}

  let playbackUrl = null;
  const corsOrigin = isKoreaHost(new URL(rmd).hostname.toLowerCase()) ? 'play.sooplive.co.kr' : 'play.sooplive.com';
  const assignUrl = `${rmd}/broad_stream_assign.html?return_type=gcp_cdn&use_cors=true&cors_origin_url=${corsOrigin}&broad_key=${encodeURIComponent(`${bno}-common-original-hls`)}`;
  try {
    const assignRes = await requester(assignUrl, { method: 'GET' });
    if (assignRes?.ok && assignRes.text) {
      const assignJson = JSON.parse(assignRes.text);
      const rawViewUrl = assignJson?.view_url || '';
      if (rawViewUrl) {
        playbackUrl = aidToken
          ? `${rawViewUrl}${rawViewUrl.includes('?') ? '&' : '?'}aid=${encodeURIComponent(aidToken)}`
          : rawViewUrl;
      }
    }
  } catch {}

  const [streams, station] = await Promise.all([
    playbackUrl ? resolveHlsPlaylist(playbackUrl, requester) : Promise.resolve(null),
    stationPromise,
  ]);
  const chatMeta = ch.CHDOMAIN && ch.CHPT
    ? {
        chdomain: String(ch.CHDOMAIN),
        chpt: Number(ch.CHPT),
        chatno: ch.CHATNO ? String(ch.CHATNO) : bno,
        ftk: ch.FTK ? String(ch.FTK) : '',
        bjId: ch.BJID ? String(ch.BJID) : bjId,
      }
    : null;

  const rawViewers =
    ch.VIEW_CNT ??
    ch.TOTAL_VIEW_CNT ??
    ch.CURRENT_SUM_VIEWER ??
    (!Array.isArray(ch.VIEWPRESET) ? ch.VIEWPRESET?.total_cnt : undefined);
  const chViewerCount = rawViewers != null && rawViewers !== '' && Number.isFinite(Number(rawViewers))
    ? Number(rawViewers)
    : null;
  const viewerCount = chViewerCount ?? station?.viewerCount ?? null;

  return {
    region,
    found: true,
    isLive: true,
    bjId: ch.BJID || bjId,
    nickname: ch.BJNICK || station?.nickname || bjId,
    title: ch.TITLE || station?.title || null,
    bno,
    category: ch.CATE ? String(ch.CATE) : null,
    coverUrl: `https://${usedKrFallback ? 'liveimg.sooplive.co.kr' : 'liveimg.sooplive.com'}/m/${encodeURIComponent(bno)}`,
    avatarThumb: station?.avatarThumb,
    viewerCount,
    followers: station?.followers ?? null,
    startedAtUnix: station?.startedAtUnix ?? null,
    chatMeta,
    playbackUrl,
    streams,
  };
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
  if (!username) throw new Error('invalid soop username');

  const anon = shouldUseAnonymous('soop', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${username}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'soop')?.sessionId : accounts.getActivePlatformCredential('soop'));
    const cookie = formatSoopCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    const isExplicitKr = username.startsWith('kr_');
    const cleanId = isExplicitKr ? username.slice(3) : username;

    let result = null;
    let primaryErr = null;

    try {
      result = await fetchKoreaLiveStatus(cleanId, requester, reqHeaders, { isExplicitKr });
    } catch (e) {
      primaryErr = e;
    }

    const needYtDlp = (!result && primaryErr) || (result?.isLive && !hasStreamUrls(result?.streams));
    if (needYtDlp && useYtDlpFallback) {
      const targetUrl = isExplicitKr
        ? `https://play.sooplive.co.kr/${encodeURIComponent(cleanId)}`
        : `https://play.sooplive.com/${encodeURIComponent(cleanId)}`;
      const cookieDomain = targetUrl.includes('sooplive.co.kr') ? '.sooplive.co.kr' : '.sooplive.com';
      try {
        const ytd = await fetchViaYtDlp(targetUrl, { ytDlpExec, cookie, cookieDomain, isAnon: anon });
        if (ytd && ytd.isLive && ytd.playbackUrl) {
          const streams = await resolveHlsPlaylist(ytd.playbackUrl, requester);
          result = {
            ...(result || {}),
            region: result?.region || (isExplicitKr ? 'kr' : 'global'),
            found: true,
            isLive: true,
            bjId: cleanId,
            nickname: ytd.uploader || result?.nickname || cleanId,
            title: ytd.title || result?.title || null,
            bno: ytd.id ? String(ytd.id) : (result?.bno || null),
            coverUrl: ytd.thumbnail || result?.coverUrl || null,
            viewerCount: ytd.viewerCount ?? result?.viewerCount ?? null,
            startedAtUnix: ytd.startedAtUnix ?? result?.startedAtUnix ?? null,
            playbackUrl: ytd.playbackUrl,
            streams,
          };
        }
      } catch (e) {
        if (!primaryErr) primaryErr = e;
      }
    }

    if (!result && primaryErr) {
      throw primaryErr;
    }

    return {
      username,
      region: result?.region || (isExplicitKr ? 'kr' : 'global'),
      isLive: Boolean(result?.isLive),
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      bjId: result?.bjId || cleanId,
      nickname: result?.nickname || cleanId,
      title: result?.title || null,
      bno: result?.bno || null,
      category: result?.category || null,
      coverUrl: result?.coverUrl || null,
      avatarThumb: result?.avatarThumb || undefined,
      viewerCount: result?.viewerCount ?? null,
      followers: result?.followers ?? null,
      startedAtUnix: result?.startedAtUnix ?? null,
      chatMeta: result?.chatMeta || null,
      playbackUrl: result?.playbackUrl || null,
      streams: result?.streams || null,
    };
  };

  return cache.getOrFetch(cacheKey, run, { noCache: noCache || Boolean(fetchImpl) || Boolean(ytDlpExec) });
}

function pickPreferredStream(streams) {
  return sharedPickPreferredStream(streams);
}

function buildSummary(username, data, streams) {
  const cat = data?.category && !/^\d+$/.test(String(data.category)) ? String(data.category) : null;
  return buildStandardSummary({
    platform: 'soop',
    username,
    data,
    streams,
    roomId: data?.bno || null,
    liveRoomMode: cat || (data?.region === 'kr' ? 'SOOP KR' : null),
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: data
      ? {
          nickname: data.nickname || data.bjId || username,
          uniqueId: data.bjId || username,
          verified: false,
          followers: data.followers ?? null,
          avatarThumb: data.avatarThumb || undefined,
        }
      : null,
  });
}

const SoopChatSession = createSoopChatSession({
  normalizeUsername,
  formatSoopCookie,
  isKoreaHost,
  isAllowedSoopHost,
  fetchLiveStatus,
});

module.exports = {
  id: 'soop',
  label: 'SOOP Live',
  referer: 'https://play.sooplive.com/',
  aliases: ['sooplive', 'afreeca', 'afreecatv'],
  hosts: ['sooplive.com', 'sooplive.co.kr', 'afreecatv.com', 'afreeca.tv'],
  capabilities: { chat: true },
  normalizeUsername,
  formatSoopCookie,
  buildSoopPacket,
  parseSoopKoreaPacket,
  fetchViaYtDlp,
  fetchSoopStation,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
  SoopChatSession,
  ChatSession: SoopChatSession,
};
