// lib/providers/rumble.js — Rumble Live provider (HTML/EmbedJS + proxy rotation + yt-dlp fallback).

const accounts = require('../accounts');
const { shouldUseAnonymous } = require('../stealth');
const { getProxyList, rotateProxy } = require('../proxy-config');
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

const API_CACHE_TTL_MS = Number(process.env.RUMBLE_API_CACHE_MS) || 5000;

const RESERVED_RUMBLE_PATHS = new Set([
  'c', 'user', 'embed', 'embedjs', 'browse', 'search', 'login',
  'register', 'account', 'about', 'terms', 'privacy', 'api', 'videos', 'live',
]);

function isAllowedRumbleHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'rumble.com' ||
    h.endsWith('.rumble.com') ||
    h === 'rumble.cloud' ||
    h.endsWith('.rumble.cloud') ||
    h === 'rmbl.ws' ||
    h.endsWith('.rmbl.ws') ||
    h === '1a-1791.com' ||
    h.endsWith('.1a-1791.com')
  );
}

function isRumbleCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'rumble.com' || h.endsWith('.rumble.com');
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*rumble\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const host = url.hostname.toLowerCase();
      if (host !== 'rumble.com' && !host.endsWith('.rumble.com')) return '';
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      const first = (parts[0] || '').toLowerCase();
      if (first === 'c' && parts[1]) {
        s = parts[1];
      } else if (first === 'user' && parts[1]) {
        const u = parts[1].replace(/^@/, '').toLowerCase();
        return /^[a-z0-9._-]{2,60}$/.test(u) && !u.startsWith('.') && !u.includes('..') ? `u_${u}` : '';
      } else if (first === 'embed' && /^v[A-Za-z0-9]{4,16}$/.test(parts[1] || '')) {
        return `v_${parts[1]}`;
      } else if (parts[0]) {
        const vidM = parts[0].match(/^(v[A-Za-z0-9]{4,16})(?:-|\.html$)/);
        if (vidM) return `v_${vidM[1]}`;
        if (/^v(?=[A-Za-z0-9]{4,10}$)(?=.*\d)[A-Za-z0-9]+$/.test(parts[0])) return `v_${parts[0]}`;
        s = parts[0];
      } else {
        s = '';
      }
    } catch {
      return '';
    }
  }

  s = s.replace(/\/live(?:[/?#].*)?$/i, '').replace(/[?#].*$/, '').trim();
  if (/^v_v[A-Za-z0-9]{4,16}$/.test(s)) return s;
  if (/^u_[a-z0-9._-]{2,60}$/i.test(s)) {
    const u = s.slice(2).toLowerCase();
    return !u.startsWith('.') && !u.includes('..') ? `u_${u}` : '';
  }

  const slug = s.replace(/^@/, '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,60}$/.test(slug)) return '';
  if (slug.startsWith('.') || /^\.+$/.test(slug) || slug.includes('..')) return '';
  if (RESERVED_RUMBLE_PATHS.has(slug)) return '';
  return slug;
}

function buildTargetUrls(target) {
  if (/^v_(v[A-Za-z0-9]{4,16})$/.test(target)) {
    return [`https://rumble.com/${target.slice(2)}.html`];
  }
  if (/^u_(.+)$/.test(target)) {
    return [`https://rumble.com/user/${encodeURIComponent(target.slice(2))}/live`];
  }
  return [
    `https://rumble.com/c/${encodeURIComponent(target)}/live`,
    `https://rumble.com/user/${encodeURIComponent(target)}/live`,
  ];
}

const formatRumbleCookie = stripCookieControlChars;

const defaultHttpRequest = createProviderHttpClient({
  platform: 'rumble',
  label: 'Rumble',
  referer: 'https://rumble.com/',
  origin: 'https://rumble.com',
  accept: 'text/html, application/json, text/plain, */*',
  isAllowedHost: isAllowedRumbleHost,
  isCookieHost: isRumbleCookieHost,
  maxBytes: 4 * 1024 * 1024,
});

const fetchViaYtDlp = createYtDlpFetcher({
  platform: 'rumble',
  isAllowedHost: isRumbleCookieHost,
  defaultCookieDomain: '.rumble.com',
});

function extractEmbedIdFromHtml(html) {
  if (typeof html !== 'string' || !html) return null;
  const patterns = [
    /\/embed\/(v(?=[A-Za-z0-9]{4,16})(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,16})(?=["'?&#/\\\s]|$)/,
    /"embedUrl"\s*:\s*"https?:\\\/\\\/(?:[a-z0-9-]+\.)*rumble\.com\\\/embed\\\/(v(?=[A-Za-z0-9]{4,16})(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,16})/i,
    /"video"\s*:\s*"(v(?=[A-Za-z0-9]{4,16})(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,16})"/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function extractRumbleHlsFromEmbed(embed) {
  const candidates = [
    embed?.ua?.hls?.auto?.url,
    embed?.u?.hls?.url,
  ];
  if (embed?.ua?.hls && typeof embed.ua.hls === 'object') {
    for (const val of Object.values(embed.ua.hls)) {
      if (val && typeof val.url === 'string') candidates.push(val.url);
    }
  }
  if (embed?.u?.hls && typeof embed.u.hls === 'object') {
    for (const val of Object.values(embed.u.hls)) {
      if (typeof val === 'string') candidates.push(val);
      else if (val && typeof val.url === 'string') candidates.push(val.url);
    }
  }
  for (const raw of candidates) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const u = new URL(raw.trim());
      if (u.protocol === 'https:' && !u.username && !u.password && /\.m3u8/i.test(u.pathname + u.search)) {
        return u.toString();
      }
    } catch {}
  }
  return null;
}

async function fetchRumblePageWithProxyRotation(urls, requester, headers, retriedProxy = false) {
  let lastStatus = 0;
  let lastError = null;
  for (const url of urls) {
    let res;
    try {
      res = await requester(url, { method: 'GET', headers });
    } catch (e) {
      lastError = e;
      continue;
    }
    lastStatus = Number(res?.status || 0);
    if (res?.ok && res.text) {
      return { ok: true, html: res.text, url, status: lastStatus, error: null };
    }
    if (lastStatus === 403 && !retriedProxy && getProxyList().length > 1) {
      rotateProxy();
      return fetchRumblePageWithProxyRotation(urls, requester, headers, true);
    }
  }
  return { ok: false, html: '', url: urls[0], status: lastStatus, error: lastError };
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawTarget, { noCache = false, fetchImpl, ytDlpExec, useYtDlpFallback = true, accountId = null, forceAnon = false } = {}) {
  const target = normalizeUsername(rawTarget);
  if (!target) throw new Error('invalid rumble channel or video');

  const anon = shouldUseAnonymous('rumble', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${target}`;
  const requester = typeof fetchImpl === 'function' ? fetchImpl : defaultHttpRequest;

  const run = async () => {
    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'rumble')?.sessionId : accounts.getActivePlatformCredential('rumble'));
    const cookie = formatRumbleCookie(rawCred);
    const reqHeaders = cookie ? { Cookie: cookie } : {};

    const targetUrls = buildTargetUrls(target);
    const explicitVideoTarget = /^v_(v[A-Za-z0-9]{4,16})$/.test(target) ? target.slice(2) : null;
    let embedId = explicitVideoTarget;
    let resolvedPageUrl = targetUrls[0];
    let primaryErr = null;
    let pageResolved = false;

    const queryEmbed = async (eid) => {
      if (!eid) return null;
      const embedRes = await requester(`https://rumble.com/embedJS/u3/?request=video&ver=2&v=${encodeURIComponent(eid)}`, {
        method: 'GET',
        headers: reqHeaders,
      });
      if (embedRes?.ok && embedRes.text) {
        const parsed = JSON.parse(embedRes.text);
        if (parsed && typeof parsed === 'object') {
          return { ok: true, embed: parsed };
        }
        return { ok: false, emptyPayload: true };
      }
      if (Number(embedRes?.status || 0) !== 404) {
        primaryErr = new Error(`Rumble EmbedJS HTTP ${embedRes?.status || 0}`);
      }
      return { ok: false };
    };

    const scrapeHtmlForEmbedId = async () => {
      const pageRes = await fetchRumblePageWithProxyRotation(targetUrls, requester, reqHeaders);
      resolvedPageUrl = pageRes.url;
      if (pageRes.ok) {
        pageResolved = true;
        return extractEmbedIdFromHtml(pageRes.html);
      }
      if (pageRes.error) primaryErr = pageRes.error;
      else if (pageRes.status && pageRes.status !== 404) primaryErr = new Error(`Rumble HTTP ${pageRes.status}`);
      return null;
    };

    if (!embedId) {
      embedId = await scrapeHtmlForEmbedId();
    }

    let embed = null;
    if (embedId) {
      try {
        const firstTry = await queryEmbed(embedId);
        if (firstTry?.ok) {
          embed = firstTry.embed;
          pageResolved = true;
        } else if (explicitVideoTarget && !pageResolved) {
          const htmlEmbedId = await scrapeHtmlForEmbedId();
          if (htmlEmbedId && htmlEmbedId !== embedId) {
            embedId = htmlEmbedId;
            const secondTry = await queryEmbed(embedId);
            if (secondTry?.ok) {
              embed = secondTry.embed;
              pageResolved = true;
            } else if (secondTry?.emptyPayload) {
              pageResolved = false;
              primaryErr = primaryErr || new Error('Rumble embedJS returned non-object payload');
            }
          } else if (firstTry?.emptyPayload) {
            pageResolved = false;
            primaryErr = primaryErr || new Error('Rumble embedJS returned non-object payload');
          }
        } else if (firstTry?.emptyPayload) {
          pageResolved = false;
          primaryErr = primaryErr || new Error('Rumble embedJS returned non-object payload');
        }
      } catch (e) {
        primaryErr = e;
      }
    }

    let isLiveFlag = Boolean(embed && Number(embed.live) === 2);
    let title = embed?.title || null;
    let coverUrl = typeof embed?.i === 'string' && /^https:\/\//i.test(embed.i) ? embed.i : null;
    let author = embed?.author?.name || null;
    let viewerCount = embed?.watching_now != null && Number.isFinite(Number(embed.watching_now))
      ? Number(embed.watching_now)
      : null;
    let startedAtUnix = null;
    if (embed?.pubDate) {
      const ms = Date.parse(embed.pubDate);
      if (Number.isFinite(ms) && ms > 0) startedAtUnix = Math.floor(ms / 1000);
    }

    const usePublicM3u8 = typeof fetchImpl !== 'function';
    let playbackUrl = isLiveFlag ? extractRumbleHlsFromEmbed(embed) : null;
    let streams = null;
    if (isLiveFlag && playbackUrl) {
      streams = await resolveHlsPlaylist(playbackUrl, requester, { referer: 'https://rumble.com/', usePublicFetcher: usePublicM3u8 });
    }

    const needYtDlp = (!pageResolved && primaryErr) || (isLiveFlag && !hasStreamUrls(streams));
    let ytDlpResolved = false;
    if (needYtDlp && useYtDlpFallback) {
      const ytDlpCandidates = pageResolved ? [resolvedPageUrl] : targetUrls;
      for (const ytTargetUrl of ytDlpCandidates) {
        try {
          const ytd = await fetchViaYtDlp(ytTargetUrl, {
            ytDlpExec,
            cookie,
            isAnon: anon,
          });
          if (ytd) ytDlpResolved = true;
          if (ytd && ytd.isLive && ytd.playbackUrl) {
            isLiveFlag = true;
            playbackUrl = ytd.playbackUrl;
            streams = await resolveHlsPlaylist(ytd.playbackUrl, requester, { referer: 'https://rumble.com/', usePublicFetcher: usePublicM3u8 });
            if (!embedId && ytd.id) embedId = String(ytd.id);
            if (!title && ytd.title) title = ytd.title;
            if (!author && ytd.uploader) author = ytd.uploader;
            if (viewerCount == null && ytd.viewerCount != null) viewerCount = ytd.viewerCount;
            if (!coverUrl && ytd.thumbnail) coverUrl = normalizeHttpsUrl(ytd.thumbnail);
            if (!startedAtUnix && ytd.startedAtUnix) startedAtUnix = ytd.startedAtUnix;
            break;
          }
        } catch (e) {
          if (!primaryErr) primaryErr = e;
        }
      }
    }

    if (!pageResolved && !ytDlpResolved && !isLiveFlag && primaryErr) {
      throw primaryErr;
    }

    return {
      username: target,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(isLiveFlag),
      embedId,
      title,
      coverUrl,
      author,
      viewerCount,
      startedAtUnix,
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
  const cleanHandle = username.replace(/^(?:u_|v_)/, '');
  return buildStandardSummary({
    platform: 'rumble',
    username,
    data,
    streams,
    roomId: data?.embedId || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    owner: {
      nickname: data?.author || cleanHandle,
      uniqueId: cleanHandle,
      verified: false,
      followers: null,
      avatarThumb: undefined,
    },
  });
}

module.exports = {
  id: 'rumble',
  label: 'Rumble',
  referer: 'https://rumble.com/',
  aliases: [],
  hosts: ['rumble.com'],
  capabilities: { chat: false },
  normalizeUsername,
  formatRumbleCookie,
  extractEmbedIdFromHtml,
  extractRumbleHlsFromEmbed,
  fetchViaYtDlp,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
