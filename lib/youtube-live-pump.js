// lib/youtube-live-pump.js — Local loopback HTTP pump for YouTube Live 2K/4K adaptiveFormats (&sq=N).
// YouTube caps hlsManifestUrl at 1080p60 H.264; true 1440p/2160p streams are only
// exposed via adaptiveFormats (WebM VP9/AV1 video + fMP4 AAC/Opus audio).

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { getProxyAgent } = require('./proxy-config');
const { assertPublicDns, MAX_HTTP_HEADER_SIZE } = require('./utils');

const ANDROID_UA = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip';
const IOS_UA = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 3;
const PROBE_TIMEOUT_MS = 10_000;
const SEG_TIMEOUT_MS = 20_000;
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
const MAX_CONSECUTIVE_MISSES = 25;
const MAX_HEAD_LAG_SEGS = 10;
const DEFAULT_REFRESH_INTERVAL_MS = 20_000;
const REFRESH_COOLDOWN_MS = 3_000;
const MAX_CONSECUTIVE_AUTH_ERRORS = 4;

function resolveAdaptiveUserAgent(rawUrl) {
  try {
    const client = new URL(String(rawUrl || '')).searchParams.get('c') || '';
    if (/^ANDROID/i.test(client)) return ANDROID_UA;
    if (/^IOS/i.test(client)) return IOS_UA;
  } catch {}
  return WEB_UA;
}

async function assertSafeGoogleVideoUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('invalid adaptive stream URL');
  }
  if (u.protocol !== 'https:' || u.username || u.password) {
    throw new Error('disallowed adaptive stream protocol or credentials');
  }
  const host = u.hostname.toLowerCase();
  if (host !== 'googlevideo.com' && !host.endsWith('.googlevideo.com')) {
    throw new Error('disallowed adaptive stream host');
  }
  if (!getProxyAgent()) {
    await assertPublicDns(host);
  }
}

const WEBM_SEGMENT_ID = Buffer.from([0x18, 0x53, 0x80, 0x67]);
const WEBM_CLUSTER_ID = Buffer.from([0x1F, 0x43, 0xB6, 0x75]);

function prepareWebmSegment(buf, isFirst) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return buf;
  if (isFirst) {
    const out = Buffer.from(buf);
    const idx = out.indexOf(WEBM_SEGMENT_ID);
    if (idx !== -1 && idx + 5 <= out.length) {
      const firstByte = out[idx + 4];
      let vintLen = 1;
      let mask = 0x80;
      while (vintLen <= 8 && (firstByte & mask) === 0) {
        vintLen++;
        mask >>= 1;
      }
      if (vintLen <= 8 && idx + 4 + vintLen <= out.length) {
        out[idx + 4] = mask | (mask - 1);
        for (let k = 1; k < vintLen; k++) out[idx + 4 + k] = 0xFF;
      }
    }
    return out;
  }
  const cIdx = buf.indexOf(WEBM_CLUSTER_ID);
  return cIdx !== -1 ? buf.subarray(cIdx) : buf;
}

function prepareMp4Segment(buf, isFirst) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || isFirst) return buf;
  let off = 0;
  while (off + 8 <= buf.length) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'moof') return buf.subarray(off);
    if (size === 1 && off + 16 <= buf.length) {
      size = Number(buf.readBigUInt64BE(off + 8));
    } else if (size === 0) {
      break;
    }
    if (!Number.isFinite(size) || size < 8) break;
    off += size;
  }
  return buf;
}

function appendSqParam(baseUrl, paramName, value) {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}${paramName}=${encodeURIComponent(String(value))}`;
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isAuthErrorStatus(status) {
  return status === 401 || status === 403 || status === 410;
}

function probeOnce(targetUrl, userAgent, activeReqs, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const mod = parsed.protocol === 'http:' ? http : https;
    const agent = getProxyAgent();
    let settled = false;
    let redirecting = false;
    let wallTimer = null;
    let req = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (wallTimer) { clearTimeout(wallTimer); wallTimer = null; }
      if (req) activeReqs.delete(req);
      if (err) reject(err);
      else resolve(val);
    };
    req = mod.request(
      parsed,
      {
        method: 'GET',
        headers: { 'User-Agent': userAgent },
        ...(agent ? { agent } : {}),
        maxHeaderSize: MAX_HTTP_HEADER_SIZE,
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (isRedirectStatus(status) && loc && redirectsLeft > 0) {
          redirecting = true;
          if (wallTimer) { clearTimeout(wallTimer); wallTimer = null; }
          activeReqs.delete(req);
          res.on('error', () => {});
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(loc, parsed).toString();
          } catch {
            finish(new Error('invalid adaptive redirect URL'));
            return;
          }
          assertSafeGoogleVideoUrl(nextUrl)
            .then(() => probeOnce(nextUrl, userAgent, activeReqs, redirectsLeft - 1))
            .then((val) => finish(null, val), (err) => finish(err));
          return;
        }
        const headSeq = Number(res.headers['x-head-seqnum']) || 0;
        res.destroy();
        if (headSeq > 0 && !isAuthErrorStatus(status)) {
          finish(null, headSeq);
        } else {
          const err = new Error(`YouTube 4K head probe returned HTTP ${status} (seq=${headSeq})`);
          err.status = status;
          err.headSeq = headSeq;
          finish(err);
        }
      },
    );
    activeReqs.add(req);
    wallTimer = setTimeout(() => {
      try { req.destroy(new Error('YouTube 4K head probe timeout')); } catch {}
      finish(new Error('YouTube 4K head probe timeout'));
    }, PROBE_TIMEOUT_MS + 2000);
    wallTimer.unref?.();
    req.on('timeout', () => req.destroy(new Error('YouTube 4K head probe timeout')));
    req.on('error', (err) => { if (!redirecting) finish(err); });
    req.on('close', () => { if (!redirecting) finish(new Error('YouTube 4K head probe closed')); });
    req.end();
  });
}

async function probeHeadSeq(videoUrl, userAgent, activeReqs, _opts = {}) {
  try {
    return await probeOnce(appendSqParam(videoUrl, 'headm', '3'), userAgent, activeReqs, MAX_REDIRECTS);
  } catch (err) {
    if (err && (err.headSeq || 0) === 0 && !isAuthErrorStatus(err.status)) {
      return probeOnce(appendSqParam(videoUrl, 'headm', '1'), userAgent, activeReqs, MAX_REDIRECTS);
    }
    throw err;
  }
}

function fetchSegment(url, userAgent, activeReqs, trackReqs = null, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'http:' ? http : https;
    const agent = getProxyAgent();
    let settled = false;
    let redirecting = false;
    let wallTimer = null;
    let req = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (wallTimer) { clearTimeout(wallTimer); wallTimer = null; }
      if (req) {
        activeReqs.delete(req);
        trackReqs?.delete(req);
      }
      if (err) reject(err);
      else resolve(val);
    };
    req = mod.request(
      parsed,
      {
        method: 'GET',
        headers: { 'User-Agent': userAgent },
        ...(agent ? { agent } : {}),
        maxHeaderSize: MAX_HTTP_HEADER_SIZE,
        timeout: SEG_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (isRedirectStatus(status) && loc && redirectsLeft > 0) {
          redirecting = true;
          if (wallTimer) { clearTimeout(wallTimer); wallTimer = null; }
          activeReqs.delete(req);
          trackReqs?.delete(req);
          res.on('error', () => {});
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(loc, parsed).toString();
          } catch {
            finish(new Error('invalid adaptive segment redirect URL'));
            return;
          }
          assertSafeGoogleVideoUrl(nextUrl)
            .then(() => fetchSegment(nextUrl, userAgent, activeReqs, trackReqs, redirectsLeft - 1))
            .then((val) => finish(null, val), (err) => finish(err));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total > MAX_SEGMENT_BYTES) {
            try { res.destroy(); } catch {}
            try { req.destroy(new Error('YouTube 4K segment too large')); } catch {}
            finish(new Error('YouTube 4K segment too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          finish(null, {
            status,
            headSeq: Number(res.headers['x-head-seqnum']) || 0,
            buf: Buffer.concat(chunks),
          });
        });
        res.on('close', () => {
          if (!redirecting && !res.complete) finish(new Error('YouTube 4K segment stream closed early'));
        });
        res.on('error', (err) => { if (!redirecting) finish(err); });
      },
    );
    activeReqs.add(req);
    trackReqs?.add(req);
    wallTimer = setTimeout(() => {
      try { req.destroy(new Error('YouTube 4K segment timeout')); } catch {}
      finish(new Error('YouTube 4K segment timeout'));
    }, SEG_TIMEOUT_MS + 5000);
    wallTimer.unref?.();
    req.on('timeout', () => req.destroy(new Error('YouTube 4K segment timeout')));
    req.on('error', (err) => { if (!redirecting) finish(err); });
    req.on('close', () => { if (!redirecting) finish(new Error('YouTube 4K segment request closed')); });
    req.end();
  });
}

async function pumpTrack({
  trackUrl,
  getTrackUrl,
  getUserAgent,
  trackKind = 'video',
  isWebm,
  startSeq,
  userAgent,
  res,
  activeReqs,
  isStopped,
  ensureFreshUrls = null,
  getLastRefreshedAt = null,
  refreshIntervalMs = 0,
}) {
  const resolveUrl = typeof getTrackUrl === 'function' ? getTrackUrl : () => trackUrl;
  const resolveUa = typeof getUserAgent === 'function' ? getUserAgent : () => userAgent;
  const trackReqs = new Set();
  const abortTrackReqs = () => {
    for (const r of trackReqs) {
      try { r.destroy(new Error('client closed')); } catch {}
    }
    trackReqs.clear();
  };
  res.on('error', abortTrackReqs);
  res.on('close', abortTrackReqs);

  try {
    res.writeHead(200, {
      'Content-Type': isWebm ? 'video/webm' : 'audio/mp4',
      'Cache-Control': 'no-store',
    });
  } catch {
    abortTrackReqs();
    return;
  }

  let seq = startSeq;
  let first = true;
  let misses = 0;
  let authErrors = 0;

  while (!isStopped() && !res.destroyed && !res.writableEnded) {
    try {
      if (
        refreshIntervalMs > 0 &&
        typeof ensureFreshUrls === 'function' &&
        typeof getLastRefreshedAt === 'function' &&
        Date.now() - getLastRefreshedAt() >= refreshIntervalMs
      ) {
        await ensureFreshUrls({ force: false }).catch(() => false);
      }
      if (isStopped() || res.destroyed || res.writableEnded) break;

      const currentUrl = resolveUrl();
      const currentUa = resolveUa();
      if (!currentUrl) break;

      const seg = await fetchSegment(appendSqParam(currentUrl, 'sq', seq), currentUa, activeReqs, trackReqs);
      if (isStopped() || res.destroyed || res.writableEnded) break;

      if (seg.status === 200 && seg.buf.length > 0) {
        misses = 0;
        authErrors = 0;
        const payload = isWebm ? prepareWebmSegment(seg.buf, first) : prepareMp4Segment(seg.buf, first);
        first = false;

        if (seg.headSeq > 0 && seg.headSeq - seq > MAX_HEAD_LAG_SEGS) {
          seq = Math.max(seq + 1, seg.headSeq - 2);
        } else {
          seq++;
        }

        if (payload.length > 0 && !res.write(payload)) {
          await new Promise((resolve) => {
            const onDone = () => {
              res.removeListener('drain', onDone);
              res.removeListener('close', onDone);
              resolve();
            };
            res.once('drain', onDone);
            res.once('close', onDone);
          });
        }
        continue;
      }

      if (isAuthErrorStatus(seg.status)) {
        authErrors++;
        if (authErrors <= MAX_CONSECUTIVE_AUTH_ERRORS && typeof ensureFreshUrls === 'function') {
          let refreshed = await ensureFreshUrls({
            failedUrl: currentUrl,
            trackKind,
            force: true,
          }).catch(() => false);
          if (!refreshed && authErrors === 1 && !isStopped() && !res.destroyed && !res.writableEnded) {
            // If cooldown rejected the first track retry, wait briefly past 1s force-cooldown and retry once.
            await new Promise((r) => setTimeout(r, 1100).unref?.());
            if (!isStopped() && !res.destroyed && !res.writableEnded) {
              refreshed = await ensureFreshUrls({
                failedUrl: currentUrl,
                trackKind,
                force: true,
              }).catch(() => false);
            }
          }
          if (refreshed && !isStopped() && !res.destroyed && !res.writableEnded) {
            const nextUrl = trackKind === 'video' ? state.videoUrl : state.audioUrl;
            if (nextUrl && nextUrl !== currentUrl) authErrors = 0;
            continue;
          }
        }
        break;
      }

      if (seg.headSeq > 0 && (seq < seg.headSeq - MAX_HEAD_LAG_SEGS || seq > seg.headSeq + 1)) {
        seq = Math.max(0, seg.headSeq - 2);
      }

      misses++;
      if (misses >= MAX_CONSECUTIVE_MISSES) break;
      await new Promise((r) => setTimeout(r, 1000).unref?.());
    } catch {
      if (isStopped() || res.destroyed || res.writableEnded) break;
      misses++;
      if (misses >= MAX_CONSECUTIVE_MISSES) break;
      await new Promise((r) => setTimeout(r, 1000).unref?.());
    }
  }

  abortTrackReqs();
  try {
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch {}
}

async function startYouTubeAdaptivePump({
  videoUrl = null,
  audioUrl = null,
  videoMime = 'video/webm',
  audioMime = 'audio/mp4',
  userAgent = null,
  refreshUrls = null,
  refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
} = {}) {
  if (!videoUrl && !audioUrl) throw new Error('missing adaptive stream URL');
  if (videoUrl) await assertSafeGoogleVideoUrl(videoUrl);
  if (audioUrl) await assertSafeGoogleVideoUrl(audioUrl);

  const effectiveUa = userAgent || resolveAdaptiveUserAgent(videoUrl || audioUrl);
  const activeReqs = new Set();
  const sockets = new Set();
  let stopped = false;

  const state = {
    videoUrl,
    audioUrl,
    userAgent: effectiveUa,
    lastRefreshedAt: 0,
    refreshInFlight: null,
  };

  const ensureFreshUrls = async ({ failedUrl = null, trackKind = null, force = false, ignoreCooldown = false } = {}) => {
    if (stopped || typeof refreshUrls !== 'function') return false;
    if (failedUrl && trackKind === 'video' && state.videoUrl && state.videoUrl !== failedUrl) return true;
    if (failedUrl && trackKind === 'audio' && state.audioUrl && state.audioUrl !== failedUrl) return true;
    if (state.refreshInFlight) return state.refreshInFlight;

    const elapsed = Date.now() - state.lastRefreshedAt;
    if (!ignoreCooldown) {
      if (!force && elapsed < REFRESH_COOLDOWN_MS) return false;
      if (force && elapsed < 1_000) return false;
    }

    const p = (async () => {
      const next = await refreshUrls();
      if (!next || stopped) return false;
      if (next.videoUrl) await assertSafeGoogleVideoUrl(next.videoUrl);
      if (next.audioUrl) await assertSafeGoogleVideoUrl(next.audioUrl);
      if (stopped) return false;
      if (next.videoUrl) state.videoUrl = next.videoUrl;
      if (next.audioUrl) state.audioUrl = next.audioUrl;
      state.userAgent = next.userAgent || resolveAdaptiveUserAgent(state.videoUrl || state.audioUrl);
      state.lastRefreshedAt = Date.now();
      return Boolean(next.videoUrl || next.audioUrl);
    })()
      .catch(() => false)
      .finally(() => {
        if (state.refreshInFlight === p) state.refreshInFlight = null;
      });
    state.refreshInFlight = p;
    return p;
  };

  let headSeq;
  try {
    headSeq = await probeHeadSeq(state.videoUrl || state.audioUrl, state.userAgent, activeReqs);
  } catch (err) {
    if (isAuthErrorStatus(err?.status) && typeof refreshUrls === 'function' && !stopped) {
      const refreshed = await ensureFreshUrls({
        failedUrl: state.videoUrl || state.audioUrl,
        trackKind: state.videoUrl ? 'video' : 'audio',
        force: true,
        ignoreCooldown: true,
      });
      if (refreshed && !stopped) {
        headSeq = await probeHeadSeq(state.videoUrl || state.audioUrl, state.userAgent, activeReqs);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }
  const startSeq = Math.max(0, headSeq - 2);
  const token = crypto.randomBytes(16).toString('hex');
  const videoPath = `/${token}/video`;
  const audioPath = `/${token}/audio`;

  const server = http.createServer((req, res) => {
    if (stopped) {
      res.writeHead(503);
      res.end();
      return;
    }
    const urlPath = String(req.url || '').split('?')[0];
    if (urlPath === videoPath && state.videoUrl) {
      pumpTrack({
        getTrackUrl: () => state.videoUrl,
        getUserAgent: () => state.userAgent,
        trackKind: 'video',
        isWebm: /webm/i.test(videoMime),
        startSeq,
        res,
        activeReqs,
        isStopped: () => stopped,
        ensureFreshUrls,
        getLastRefreshedAt: () => state.lastRefreshedAt,
        refreshIntervalMs,
      }).catch(() => {});
      return;
    }
    if (urlPath === audioPath && state.audioUrl) {
      pumpTrack({
        getTrackUrl: () => state.audioUrl,
        getUserAgent: () => state.userAgent,
        trackKind: 'audio',
        isWebm: /webm/i.test(audioMime),
        startSeq,
        res,
        activeReqs,
        isStopped: () => stopped,
        ensureFreshUrls,
        getLastRefreshedAt: () => state.lastRefreshedAt,
        refreshIntervalMs,
      }).catch(() => {});
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const close = () => {
    if (stopped) return;
    stopped = true;
    for (const req of activeReqs) {
      try { req.destroy(new Error('pump closed')); } catch {}
    }
    activeReqs.clear();
    for (const socket of sockets) {
      try { socket.destroy(); } catch {}
    }
    sockets.clear();
    try { server.close(); } catch {}
  };

  return {
    startSeq,
    videoUrl: videoUrl ? `${baseUrl}${videoPath}` : null,
    audioUrl: audioUrl ? `${baseUrl}${audioPath}` : null,
    close,
  };
}

module.exports = {
  prepareWebmSegment,
  prepareMp4Segment,
  resolveAdaptiveUserAgent,
  probeHeadSeq,
  pumpTrack,
  startYouTubeAdaptivePump,
};
