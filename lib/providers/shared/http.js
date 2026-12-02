// lib/providers/shared/http.js — Shared HTTPS request client for live platform providers.
// Enforces HTTPS-only, host allowlists, redirect validation, cross-host auth header stripping,
// size caps, timeouts, AbortSignal cancellation, and Stealth v2 headers.

const https = require('https');
const { getProxyAgent } = require('../../proxy-config');
const { getStealthHeaders } = require('../../stealth');
const { MAX_HTTP_HEADER_SIZE } = require('../../utils/paths');

function stripCrossHostAuthHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === 'authorization' || lk === 'cookie') continue;
    out[k] = v;
  }
  return out;
}

function createProviderHttpClient({
  platform,
  label = platform,
  referer = undefined,
  origin = undefined,
  accept = 'application/json, text/plain, */*',
  isAllowedHost,
  isCookieHost = null,
  getReferer = null,
  buildHeaders = null,
  maxBytes = 2 * 1024 * 1024,
  defaultTimeoutMs = 15_000,
  includeScopeKey = false,
}) {
  if (typeof isAllowedHost !== 'function') {
    throw new Error(`createProviderHttpClient(${platform}): isAllowedHost is required`);
  }

  return function httpRequest(url, options = {}) {
    const {
      method = 'GET',
      headers = {},
      body = null,
      timeoutMs = defaultTimeoutMs,
      maxRedirects = 3,
      signal = null,
      isAnon,
      ...extraOpts
    } = options;

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error(`${label} request aborted`));
        return;
      }

      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        reject(new Error(`invalid ${platform} request URL`));
        return;
      }

      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !isAllowedHost(parsed.hostname)) {
        reject(new Error(`disallowed ${platform} request host`));
        return;
      }

      const reqHeaders = typeof isCookieHost === 'function' && !isCookieHost(parsed.hostname)
        ? stripCrossHostAuthHeaders(headers)
        : headers;

      const resolvedHeaders = typeof buildHeaders === 'function'
        ? buildHeaders({ parsed, headers: reqHeaders, isAnon, extraOpts })
        : getStealthHeaders({
            isAnon: typeof isAnon === 'boolean' ? isAnon : (!reqHeaders.Cookie && !reqHeaders.cookie),
            platform,
            ...(includeScopeKey ? { scopeKey: parsed.hostname } : {}),
            ...(accept !== undefined ? { accept } : {}),
            ...(typeof getReferer === 'function'
              ? { referer: getReferer(parsed) }
              : (referer !== undefined ? { referer } : {})),
            ...(origin !== undefined ? { origin } : {}),
            extraHeaders: reqHeaders,
          });

      const agent = getProxyAgent();
      const req = https.request(
        parsed,
        {
          method,
          agent: agent || undefined,
          timeout: timeoutMs,
          maxHeaderSize: MAX_HTTP_HEADER_SIZE,
          headers: resolvedHeaders,
        },
        (res) => {
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc && maxRedirects > 0) {
            res.on('error', () => {});
            res.resume();
            let nextParsed;
            try {
              nextParsed = new URL(loc, parsed);
            } catch {
              reject(new Error(`invalid ${platform} redirect URL`));
              return;
            }
            if (nextParsed.protocol !== 'https:' || nextParsed.username || nextParsed.password || !isAllowedHost(nextParsed.hostname)) {
              reject(new Error(`disallowed ${platform} redirect host`));
              return;
            }
            const sameHost = nextParsed.hostname.toLowerCase() === parsed.hostname.toLowerCase();
            const nextHeaders = sameHost ? headers : stripCrossHostAuthHeaders(headers);
            httpRequest(nextParsed.toString(), {
              ...options,
              method: 'GET',
              body: null,
              headers: nextHeaders,
              maxRedirects: maxRedirects - 1,
              ...(typeof isAnon === 'boolean' ? { isAnon: sameHost ? isAnon : true } : {}),
            }).then(resolve, reject);
            return;
          }

          const chunks = [];
          let total = 0;
          let overflowed = false;
          res.on('data', (c) => {
            total += c.length;
            if (total > maxBytes) {
              overflowed = true;
              try { res.destroy(); } catch {}
              try { req.destroy(new Error(`${label} response exceeded size limit`)); } catch {}
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            if (overflowed) return;
            resolve({
              status,
              ok: status >= 200 && status < 300,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
          res.on('error', reject);
        },
      );

      req.on('timeout', () => req.destroy(new Error(`${label} API timeout after ${timeoutMs}ms`)));
      req.on('error', reject);

      if (signal) {
        const onAbort = () => req.destroy(new Error(`${label} request aborted`));
        signal.addEventListener('abort', onAbort, { once: true });
        req.once('close', () => signal.removeEventListener('abort', onAbort));
      }

      if (body) req.write(body);
      req.end();
    });
  };
}

module.exports = {
  stripCrossHostAuthHeaders,
  createProviderHttpClient,
};
