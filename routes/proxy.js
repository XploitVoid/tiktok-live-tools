// routes/proxy.js — /api/proxy (HLS/CDN CORS & m3u8 manifest rewrite proxy endpoint).

const { Router } = require('express');
const {
  isAllowedProxyUrl,
  registerDynamicCdnUrl,
  isValidStreamUrl,
  safeError,
} = require('../lib/utils');
const { getStealthMode, isPlatformStealth, getStealthHeaders, assertStealthTransportAllowed } = require('../lib/stealth');
const { inferPlatformFromHost } = require('../lib/transcode');
const {
  MAX_MANIFEST_BYTES,
  SAFE_RESPONSE_HEADERS,
  BLOCKED_CONTENT_TYPES,
  wrapFetchResponse,
  safeFetch,
  checkProxyRate,
  resolveRefererForHost,
} = require('../lib/hls-proxy');

const router = Router();

router.get('/api/proxy', async (req, res) => {
  const target = req.query.url;
  if (typeof target !== 'string' || !isAllowedProxyUrl(target)) {
    return res.status(400).send('invalid url');
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (!checkProxyRate(ip)) {
    return res.status(429).send('proxy rate limit exceeded');
  }

  try {
    const targetHost = new URL(target).hostname.toLowerCase();
    const plat = inferPlatformFromHost(target);
    const stealthActive = getStealthMode() || isPlatformStealth(plat);
    assertStealthTransportAllowed(plat, { forceAnon: stealthActive });
    const referer = resolveRefererForHost(targetHost);
    const upstream = await safeFetch(target, {
      headers: getStealthHeaders({
        isAnon: stealthActive,
        platform: plat,
        scopeKey: targetHost,
        referer,
      }),
    });

    const ct = upstream.headers.get('content-type') || '';
    if (BLOCKED_CONTENT_TYPES.test(ct)) {
      await upstream.cancelBody();
      return res.status(502).type('text/plain').send('disallowed upstream content-type');
    }

    // Rewrite m3u8 manifests so segments also go through this proxy.
    const effectiveUrl = upstream.finalUrl || target;
    if (upstream.status >= 200 && upstream.status < 300 && (/mpegurl|m3u8/i.test(ct) || /\.m3u8(\?|$)/i.test(effectiveUrl))) {
      const contentLen = Number(upstream.headers.get('content-length') || 0);
      if (contentLen > MAX_MANIFEST_BYTES) {
        await upstream.cancelBody();
        return res.status(502).type('text/plain').send('manifest too large');
      }
      const onCloseManifest = () => {
        try { Promise.resolve(upstream.cancelBody()).catch(() => {}); } catch {}
      };
      res.on('close', onCloseManifest);
      let buf;
      try {
        buf = await upstream.readBuffer(MAX_MANIFEST_BYTES);
      } finally {
        res.off('close', onCloseManifest);
      }
      if (res.writableEnded || res.destroyed) return;
      const text = buf.toString('utf8');
      const baseUrl = new URL(effectiveUrl);
      const rewriteProxyUri = (rawUri) => {
        const abs = new URL(rawUri, baseUrl).toString();
        if (!isAllowedProxyUrl(abs)) {
          if (!isValidStreamUrl(abs)) return null;
          registerDynamicCdnUrl(abs, { referer, platform: inferPlatformFromHost(effectiveUrl) });
          if (!isAllowedProxyUrl(abs)) return null;
        }
        return `/api/proxy?url=${encodeURIComponent(abs)}`;
      };
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) {
            // Rewrite URI="..." inside tags too
            return line.replace(/URI="([^"]+)"/g, (full, u) => {
              try {
                const proxied = rewriteProxyUri(u);
                return proxied ? `URI="${proxied}"` : full;
              } catch { return full; }
            });
          }
          try {
            const proxied = rewriteProxyUri(trimmed);
            return proxied || '# disallowed segment skipped';
          } catch { return line; }
        })
        .join('\n');
      res.status(upstream.status);
      upstream.headers.forEach((v, k) => {
        const lk = k.toLowerCase();
        if (SAFE_RESPONSE_HEADERS.has(lk)) {
          res.setHeader(lk, v);
        }
      });
      res.setHeader('content-type', 'application/vnd.apple.mpegurl');
      res.setHeader('cache-control', 'no-store');
      return res.send(rewritten);
    }

    res.status(upstream.status);
    upstream.headers.forEach((v, k) => {
      const lk = k.toLowerCase();
      if (SAFE_RESPONSE_HEADERS.has(lk)) {
        res.setHeader(lk, v);
      }
    });

    const nodeStream = upstream.getNodeStream();
    if (nodeStream) {
      let idleTimer = null;
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (!nodeStream.destroyed) nodeStream.destroy(new Error('upstream idle timeout'));
        }, 30_000);
        idleTimer.unref?.();
      };
      const clearIdle = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      };
      resetIdle();
      nodeStream.on('data', resetIdle);
      nodeStream.on('end', clearIdle);
      nodeStream.on('error', () => {
        clearIdle();
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      res.on('close', () => {
        clearIdle();
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (e) {
    if (!res.headersSent) {
      const status = e?.code === 'STEALTH_PROXY_REQUIRED' ? 403 : 502;
      res.status(status).type('text/plain').send(safeError(e));
    }
  }
});

router.wrapFetchResponse = wrapFetchResponse;

module.exports = router;
