// lib/hls-proxy.js — HLS/CDN upstream fetch, DNS-rebinding & SSRF guard, per-IP rate limiting, and host Referer mapping.

const http = require('http');
const https = require('https');
const { Readable } = require('stream');
const {
  isAllowedProxyUrl,
  getDynamicCdnReferer,
  assertPublicDns,
  MAX_HTTP_HEADER_SIZE,
} = require('./utils');
const { getProxyAgent } = require('./proxy-config');

const proxyHitsByIp = new Map(); // ip -> { count, resetAt }
const PROXY_RATE_WINDOW = 10_000; // 10 seconds
const PROXY_RATE_LIMIT = 800;     // max requests per IP per window
const MAX_PROXY_IPS = 10_000;
const UPSTREAM_TIMEOUT_MS = 15_000;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024; // 2 MB cap for m3u8 playlists

setInterval(() => {
  const now = Date.now();
  for (const [ip, b] of proxyHitsByIp) {
    if (b.resetAt < now) proxyHitsByIp.delete(ip);
  }
}, 60_000).unref();

const SAFE_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
]);

const BLOCKED_CONTENT_TYPES = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|application\/javascript|text\/javascript|application\/x-javascript)/i;

function requestViaAgent(target, headers, agent, timeoutMs) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(target);
    const mod = parsed.protocol === 'http:' ? http : https;
    const req = mod.request(parsed, { method: 'GET', headers, agent, maxHeaderSize: MAX_HTTP_HEADER_SIZE }, (res) => {
      req.setTimeout(0);
      const hdrs = {
        get: (name) => {
          const v = res.headers[name.toLowerCase()];
          return Array.isArray(v) ? v.join(', ') : (v ?? null);
        },
        forEach: (cb) => {
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) cb(Array.isArray(v) ? v.join(', ') : String(v), k);
          }
        },
      };
      resolve({
        status: res.statusCode || 502,
        finalUrl: target,
        headers: hdrs,
        getNodeStream: () => res,
        cancelBody: () => { try { res.destroy(); } catch {} },
        readBuffer: (maxBytes, bufTimeoutMs = UPSTREAM_TIMEOUT_MS) => new Promise((resBuf, rejBuf) => {
          const chunks = [];
          let total = 0;
          let ended = false;
          const finish = (err, buf) => {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            if (err) rejBuf(err);
            else resBuf(buf);
          };
          const timer = setTimeout(() => {
            try { res.destroy(); } catch {}
            finish(new Error('manifest timeout'));
          }, bufTimeoutMs);
          timer.unref?.();
          res.on('data', (c) => {
            total += c.length;
            if (total > maxBytes) {
              try { res.destroy(); } catch {}
              return finish(new Error('manifest too large'));
            }
            chunks.push(c);
          });
          res.on('end', () => finish(null, Buffer.concat(chunks)));
          res.on('close', () => {
            if (!ended) finish(new Error('upstream closed early'));
          });
          res.on('error', (err) => finish(err));
        }),
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('upstream timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

function wrapFetchResponse(res, target) {
  let cachedNodeStream = null;
  let activeReader = null;
  let cancelled = false;
  return {
    status: res.status,
    finalUrl: target,
    headers: res.headers,
    getNodeStream: () => {
      if (!res.body) return null;
      if (!cachedNodeStream) cachedNodeStream = Readable.fromWeb(res.body);
      return cachedNodeStream;
    },
    cancelBody: async () => {
      cancelled = true;
      try {
        if (cachedNodeStream) {
          cachedNodeStream.destroy();
        } else if (activeReader) {
          await activeReader.cancel(new Error('manifest aborted'));
        } else if (res.body && !res.body.locked) {
          await res.body.cancel();
        }
      } catch {}
    },
    readBuffer: async (maxBytes, bufTimeoutMs = UPSTREAM_TIMEOUT_MS) => {
      if (!res.body) return Buffer.alloc(0);
      const reader = res.body.getReader();
      activeReader = reader;
      const chunks = [];
      let total = 0;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { reader.cancel(new Error('manifest timeout')).catch(() => {}); } catch {}
      }, bufTimeoutMs);
      timer.unref?.();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (timedOut) throw new Error('manifest timeout');
          if (cancelled) throw new Error('manifest aborted');
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            try { await reader.cancel(); } catch {}
            throw new Error('manifest too large');
          }
          chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks);
      } finally {
        clearTimeout(timer);
        if (activeReader === reader) activeReader = null;
      }
    },
  };
}

// Manually follow redirects so each hop is re-validated against the CDN
// allowlist AND DNS-resolved to public IPs (defending against DNS rebinding).
async function safeFetch(target, init = {}, hops = 0) {
  if (hops > 4) throw new Error('too many redirects');
  if (!isAllowedProxyUrl(target)) throw new Error('redirect to disallowed host');
  const parsed = new URL(target);
  const agent = getProxyAgent();
  if (!agent) {
    await assertPublicDns(parsed.hostname);
  }
  let upstream;
  if (agent) {
    upstream = await requestViaAgent(target, init.headers || {}, agent, UPSTREAM_TIMEOUT_MS);
  } else {
    // Only apply UPSTREAM_TIMEOUT_MS to connecting & receiving response headers;
    // do not kill long-lived FLV live streams after 15s while data is flowing.
    const ac = new AbortController();
    const headerTimer = setTimeout(() => ac.abort(new Error('upstream timeout')), UPSTREAM_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(target, {
        ...init,
        redirect: 'manual',
        signal: ac.signal,
      });
    } finally {
      clearTimeout(headerTimer);
    }
    upstream = wrapFetchResponse(res, target);
  }

  // Manual redirect handling — surface 3xx + Location to validate.
  if (upstream.status >= 300 && upstream.status < 400) {
    const loc = upstream.headers.get('location');
    if (!loc) return upstream;
    let next;
    try { next = new URL(loc, target).toString(); } catch { return upstream; }
    await upstream.cancelBody();
    return safeFetch(next, init, hops + 1);
  }
  return upstream;
}

function checkProxyRate(ip) {
  const now = Date.now();
  let bucket = proxyHitsByIp.get(ip);
  if (!bucket || bucket.resetAt < now) {
    if (!bucket && proxyHitsByIp.size >= MAX_PROXY_IPS) {
      const oldestKey = proxyHitsByIp.keys().next().value;
      if (oldestKey !== undefined) proxyHitsByIp.delete(oldestKey);
    }
    bucket = { count: 0, resetAt: now + PROXY_RATE_WINDOW };
    proxyHitsByIp.set(ip, bucket);
  }
  bucket.count++;
  return bucket.count <= PROXY_RATE_LIMIT;
}

function resolveRefererForHost(host) {
  const h = String(host || '').toLowerCase();
  if (h.endsWith('.ttvnw.net') || h === 'ttvnw.net' || h.endsWith('.jtvnw.net') || h === 'jtvnw.net') {
    return 'https://www.twitch.tv/';
  }
  if (
    h.endsWith('.googlevideo.com') || h === 'googlevideo.com' ||
    h.endsWith('.ytimg.com') || h === 'ytimg.com' ||
    h.endsWith('.ggpht.com') || h === 'ggpht.com'
  ) {
    return 'https://www.youtube.com/';
  }
  if (h.endsWith('.live-video.net') || h === 'live-video.net' || h.endsWith('.kick.com') || h === 'kick.com') {
    return 'https://kick.com/';
  }
  if (
    h.endsWith('.sooplive.co.kr') || h === 'sooplive.co.kr' ||
    h.endsWith('.afreecatv.com') || h === 'afreecatv.com' ||
    h.endsWith('.afreeca.tv') || h === 'afreeca.tv'
  ) {
    return 'https://play.sooplive.co.kr/';
  }
  if (h.endsWith('.sooplive.com') || h === 'sooplive.com' || h.endsWith('.sooplive-cdn.com') || h === 'sooplive-cdn.com') {
    return 'https://play.sooplive.com/';
  }
  if (
    h === 'chzzk.naver.com' || h.endsWith('.chzzk.naver.com') ||
    h === 'pstatic.net' || h.endsWith('.pstatic.net') ||
    h === 'navercdn.com' || h.endsWith('.navercdn.com') ||
    h === 'ncloudstorage.com' || h.endsWith('.ncloudstorage.com') ||
    h === 'livecloud-thumb.akamaized.net'
  ) {
    return 'https://chzzk.naver.com/';
  }
  if (
    h === 'bilibili.com' || h.endsWith('.bilibili.com') ||
    h === 'bilivideo.com' || h.endsWith('.bilivideo.com') ||
    h === 'bilivideo.cn' || h.endsWith('.bilivideo.cn') ||
    h === 'hdslb.com' || h.endsWith('.hdslb.com') ||
    h === 'bilicdn1.com' || h.endsWith('.bilicdn1.com')
  ) {
    return 'https://live.bilibili.com/';
  }
  if (
    h === 'twitcasting.tv' || h.endsWith('.twitcasting.tv') ||
    h === 'twitcasting.jp' || h.endsWith('.twitcasting.jp')
  ) {
    return 'https://twitcasting.tv/';
  }
  if (
    h === 'rumble.com' || h.endsWith('.rumble.com') ||
    h === 'rumble.cloud' || h.endsWith('.rumble.cloud') ||
    h === 'rmbl.ws' || h.endsWith('.rmbl.ws') ||
    h === '1a-1791.com' || h.endsWith('.1a-1791.com')
  ) {
    return 'https://rumble.com/';
  }
  if (
    h === '17.live' || h.endsWith('.17.live') ||
    h === '17app.co' || h.endsWith('.17app.co') ||
    h === '17media.jp' || h.endsWith('.17media.jp') ||
    h === '17media.tw' || h.endsWith('.17media.tw') ||
    h === '17cdn.net' || h.endsWith('.17cdn.net')
  ) {
    return 'https://17.live/';
  }
  if (
    h === 'younow.com' || h.endsWith('.younow.com') ||
    h === 'younow.tv' || h.endsWith('.younow.tv')
  ) {
    return 'https://www.younow.com/';
  }
  if (
    h === 'mixch.tv' || h.endsWith('.mixch.tv') ||
    h === 'mixch.jp' || h.endsWith('.mixch.jp')
  ) {
    return 'https://mixch.tv/';
  }
  if (
    h === 'rutube.ru' || h.endsWith('.rutube.ru') ||
    h === 'rtbcdn.ru' || h.endsWith('.rtbcdn.ru') ||
    h === 'rutubelist.ru' || h.endsWith('.rutubelist.ru')
  ) {
    return 'https://rutube.ru/';
  }
  if (
    h === 'x.com' || h.endsWith('.x.com') || h === 'twitter.com' || h.endsWith('.twitter.com') ||
    h === 'twimg.com' || h.endsWith('.twimg.com') || h === 'pscp.tv' || h.endsWith('.pscp.tv') || h === 'periscope.tv' || h.endsWith('.periscope.tv')
  ) {
    return 'https://x.com/';
  }
  if (
    h === 'douyin.com' || h.endsWith('.douyin.com') || h === 'douyincdn.com' || h.endsWith('.douyincdn.com') ||
    h === 'douyinpic.com' || h.endsWith('.douyinpic.com') || h === 'douyinvod.com' || h.endsWith('.douyinvod.com') ||
    h === 'bytecdn.cn' || h.endsWith('.bytecdn.cn') || h === 'bytedance.com' || h.endsWith('.bytedance.com')
  ) {
    return 'https://live.douyin.com/';
  }
  if (
    h === 'douyu.com' || h.endsWith('.douyu.com') || h === 'douyucdn.cn' || h.endsWith('.douyucdn.cn') ||
    h === 'douyucdn2.cn' || h.endsWith('.douyucdn2.cn') || h === 'douyuscdn.com' || h.endsWith('.douyuscdn.com')
  ) {
    return 'https://www.douyu.com/';
  }
  if (
    h === 'huya.com' || h.endsWith('.huya.com') || h === 'msstatic.com' || h.endsWith('.msstatic.com') || h === 'hycdn.cn' || h.endsWith('.hycdn.cn')
  ) {
    return 'https://www.huya.com/';
  }
  if (
    h === 'kwai.com' || h.endsWith('.kwai.com') || h === 'kuaishou.com' || h.endsWith('.kuaishou.com') ||
    h === 'yximgs.com' || h.endsWith('.yximgs.com') || h === 'kwimgs.com' || h.endsWith('.kwimgs.com') || h === 'kwaicdn.com' || h.endsWith('.kwaicdn.com')
  ) {
    return 'https://live.kuaishou.com/';
  }
  if (h === 'pandalive.co.kr' || h.endsWith('.pandalive.co.kr') || h === 'pandalive.tv' || h.endsWith('.pandalive.tv')) {
    return 'https://www.pandalive.co.kr/';
  }
  if (h === 'flextv.co.kr' || h.endsWith('.flextv.co.kr') || h === 'flextv.tv' || h.endsWith('.flextv.tv')) {
    return 'https://www.flextv.co.kr/';
  }
  if (h === 'popkontv.com' || h.endsWith('.popkontv.com') || h === 'popkon.com' || h.endsWith('.popkon.com')) {
    return 'https://www.popkontv.com/';
  }
  if (h === 'rplay.live' || h.endsWith('.rplay.live')) {
    return 'https://rplay.live/';
  }
  const dynRef = getDynamicCdnReferer(h);
  if (dynRef) return dynRef;
  return 'https://www.tiktok.com/';
}

module.exports = {
  UPSTREAM_TIMEOUT_MS,
  MAX_MANIFEST_BYTES,
  SAFE_RESPONSE_HEADERS,
  BLOCKED_CONTENT_TYPES,
  requestViaAgent,
  wrapFetchResponse,
  safeFetch,
  checkProxyRate,
  resolveRefererForHost,
};
