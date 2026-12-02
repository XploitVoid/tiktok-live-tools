// lib/utils/network.js — SSRF IP/DNS guards, CDN allowlist, and public HLS manifest fetcher.

const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const net = require('net');
const { MAX_HTTP_HEADER_SIZE } = require('./paths');
const { getStealthHeaders } = require('../stealth');

function stripIpBrackets(host) {
  let h = String(host || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const zoneIdx = h.indexOf('%');
  if (zoneIdx !== -1) h = h.slice(0, zoneIdx);
  return h;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // treat malformed IP as unsafe
  }
  const [a, b, c] = parts;
  if (a === 0) return true;                                  // 0.0.0.0/8 ("this" network)
  if (a === 10) return true;                                 // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true;         // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true;                                // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true;                   // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;          // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true;          // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true;          // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true;                   // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true;      // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true;       // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true;        // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true;                                 // 224.0.0.0/4+ (multicast & reserved)
  return false;
}

function parseIpv6Hextets(ip) {
  let raw = String(ip || '').trim().toLowerCase();
  if (!raw) return null;

  // Handle IPv4-embedded suffix (e.g. ::ffff:127.0.0.1 or ::127.0.0.1)
  const lastColon = raw.lastIndexOf(':');
  if (lastColon !== -1 && raw.slice(lastColon + 1).includes('.')) {
    const v4Part = raw.slice(lastColon + 1);
    if (net.isIP(v4Part) !== 4) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    raw = `${raw.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblParts = raw.split('::');
  if (dblParts.length > 2) return null;

  let groups;
  if (dblParts.length === 2) {
    const left = dblParts[0] ? dblParts[0].split(':') : [];
    const right = dblParts[1] ? dblParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = raw.split(':');
  }

  if (groups.length !== 8) return null;
  const hextets = new Array(8);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    hextets[i] = parseInt(groups[i], 16);
  }
  return hextets;
}

function hextetsToIpv4(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = stripIpBrackets(rawIp);
  const ver = net.isIP(ip);
  if (ver === 4) return isPrivateIpv4(ip);
  if (ver !== 6) return false;

  const h = parseIpv6Hextets(ip);
  if (!h) return true;

  // ::/128, ::1/128, and ::/96 IPv4-compatible (e.g. ::127.0.0.1 / ::7f00:1 / 0:0:0:0:0:0:0:1)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return true;
  }

  // ::ffff:0:0/96 IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:127.0.0.1)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateIpv4(hextetsToIpv4(h[6], h[7]));
  }

  // ::ffff:0:0:0/96 SIIT IPv4-translated (e.g. ::ffff:0:127.0.0.1)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return true;
  }

  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 0x0001)) {
    return true;
  }

  // 100::/64 (Discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

  // 2001:db8::/32 (Documentation)
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true;

  // 2002::/16 (6to4 tunneling, can embed private IPv4 like 2002:7f00:1::1)
  if (h[0] === 0x2002) return true;

  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (Unique Local Address)
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (Link-local)
  if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 (Deprecated Site-local)
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 (Multicast)

  return false;
}

function isPrivateHostname(hostname) {
  const host = stripIpBrackets(hostname).replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIP(host)) return isPrivateOrReservedIp(host);
  return false;
}

function isValidStreamUrl(url) {
  try {
    if (typeof url !== 'string' || url.length > 4096) return false;
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (u.username || u.password) return false;
    if (isPrivateHostname(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

const ALLOWED_CDN_DOMAINS = [
  'tiktokcdn.com',          // Global (incl. SEA/JP/KR/VN edges)
  'tiktokcdn-eu.com',       // EU
  'tiktokcdn-us.com',       // Americas
  'tiktokv.com',            // API/static
  'byteoversea.com',        // International infra
  'bytefcdn-oversea.com',   // Newer overseas CDN
  'tiktokcdn-cgla.com',     // CG-line, sometimes used for Asia
  'ttvnw.net',              // Twitch Usher / Weaver HLS
  'jtvnw.net',              // Twitch static thumbnails/avatars
  'googlevideo.com',        // YouTube HLS & media segments
  'ytimg.com',              // YouTube thumbnails
  'ggpht.com',              // YouTube channel avatars
  'live-video.net',         // Kick / IVS HLS playlists & segments
  'kick.com',               // Kick media & thumbnails
  'sooplive.co.kr',         // SOOP Korea HLS & media
  'sooplive.com',           // SOOP Global HLS & media
  'sooplive-cdn.com',       // SOOP CDN
  'afreecatv.com',          // Legacy AfreecaTV / SOOP Korea CDN
  'afreeca.tv',             // Legacy AfreecaTV domain
  'chzzk.naver.com',        // CHZZK Live
  'pstatic.net',            // Naver CHZZK CDN & thumbnails
  'navercdn.com',           // Naver CDN
  'ncloudstorage.com',      // Naver Cloud Storage
  'livecloud-thumb.akamaized.net', // CHZZK live thumbnails
  'bilibili.com',           // BiliBili Live
  'bilivideo.com',          // BiliBili HLS/FLV CDN
  'bilivideo.cn',           // BiliBili CN CDN
  'hdslb.com',              // BiliBili static thumbnails/avatars
  'bilicdn1.com',           // BiliBili CDN
  'twitcasting.tv',         // TwitCasting HLS & media
  'twitcasting.jp',         // TwitCasting JP CDN
  'rumble.com',             // Rumble HLS & media
  'rumble.cloud',           // Rumble CDN
  'rmbl.ws',                // Rumble HLS/media CDN
  '1a-1791.com',            // Rumble CDN
  '17.live',                // 17LIVE
  '17app.co',               // 17LIVE API & CDN
  '17media.jp',             // 17LIVE JP CDN
  '17media.tw',             // 17LIVE TW CDN
  '17cdn.net',              // 17LIVE Media CDN
  'younow.com',             // YouNow HLS & assets
  'younow.tv',              // YouNow CDN
  'mixch.tv',               // MixChannel HLS & assets
  'mixch.jp',               // MixChannel CDN
  'rutube.ru',              // RUTUBE
  'rtbcdn.ru',              // RUTUBE Video CDN
  'rutubelist.ru',          // RUTUBE Media CDN
  'twimg.com',              // X (Twitter) media & HLS
  'pscp.tv',                // Periscope / X Live HLS
  'periscope.tv',           // Periscope / X Live
  'x.com',                  // X (Twitter)
  'twitter.com',            // Twitter
  'douyin.com',             // Douyin
  'douyincdn.com',          // Douyin stream CDN
  'douyinpic.com',          // Douyin thumbnails/avatars
  'douyinvod.com',          // Douyin VOD/stream CDN
  'bytecdn.cn',             // ByteDance China CDN
  'bytedance.com',          // ByteDance
  'douyu.com',              // Douyu
  'douyucdn.cn',            // Douyu stream CDN
  'douyucdn2.cn',           // Douyu stream CDN 2
  'douyuscdn.com',          // Douyu static/stream CDN
  'huya.com',               // Huya
  'msstatic.com',           // Huya static/stream CDN
  'hycdn.cn',               // Huya stream CDN
  'kwai.com',               // Kwai
  'kuaishou.com',           // Kuaishou
  'yximgs.com',             // Kuaishou media CDN
  'kwimgs.com',             // Kwai/Kuaishou media CDN
  'kwaicdn.com',            // Kwai stream CDN
  'pandalive.co.kr',        // PandaTV Korea
  'pandalive.tv',           // PandaTV
  'flextv.co.kr',           // FLEXtv Korea
  'flextv.tv',              // FLEXtv
  'popkontv.com',           // Popkon TV
  'popkon.com',             // Popkon TV
  'rplay.live',             // RPLAY
];

function isAllowedCdnUrl(urlStr) {
  try {
    if (typeof urlStr !== 'string' || urlStr.length > 4096) return false;
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    // Reject embedded credentials in the URL — `https://user:pass@host/...`
    if (u.username || u.password) return false;
    const host = stripIpBrackets(u.hostname).replace(/\.+$/, '');
    if (isPrivateHostname(host) || net.isIP(host)) return false;
    return ALLOWED_CDN_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

function sanitizeDynamicReferer(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const host = stripIpBrackets(u.hostname).replace(/\.+$/, '');
    if (isPrivateHostname(host) || net.isIP(host)) return '';
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * Resolve DNS for `hostname` and verify none of the resolved IPs are private/reserved.
 * Mitigates DNS rebinding SSRF attacks against allowlisted CDN domains.
 */
async function assertPublicDns(hostname) {
  const host = stripIpBrackets(hostname);
  if (isPrivateHostname(host)) {
    throw new Error('disallowed host');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error('disallowed IP');
    return;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('DNS lookup returned no addresses');
  }
  for (const r of records) {
    if (isPrivateOrReservedIp(r.address)) {
      throw new Error('DNS resolved to private IP');
    }
  }
}

async function fetchPublicHlsManifest(hlsUrl, { referer = '', agent = null, timeoutMs = 10_000, maxRedirects = 3, maxBytes = 1024 * 1024 } = {}) {
  if (!isValidStreamUrl(hlsUrl)) {
    throw new Error('invalid HLS manifest URL');
  }
  const parsed = new URL(hlsUrl);
  const host = stripIpBrackets(parsed.hostname).replace(/\.+$/, '');
  if (!host || isPrivateHostname(host) || net.isIP(host)) {
    throw new Error('disallowed HLS manifest host');
  }
  if (!agent) {
    await assertPublicDns(host);
  }
  return new Promise((resolve, reject) => {
    const mod = parsed.protocol === 'http:' ? http : https;
    const safeRef = sanitizeDynamicReferer(referer);
    const headers = getStealthHeaders({
      isAnon: true,
      scopeKey: host,
      referer: safeRef,
      accept: 'application/vnd.apple.mpegurl, application/x-mpegurl, text/plain, */*',
    });

    const req = mod.request(parsed, { method: 'GET', agent: agent || undefined, timeout: timeoutMs, maxHeaderSize: MAX_HTTP_HEADER_SIZE, headers }, (res) => {
      const status = res.statusCode || 0;
      const loc = res.headers.location;
      if (status >= 300 && status < 400 && loc && maxRedirects > 0) {
        res.on('error', () => {});
        res.resume();
        let nextUrl;
        try { nextUrl = new URL(loc, parsed).toString(); } catch {
          reject(new Error('invalid HLS redirect URL'));
          return;
        }
        fetchPublicHlsManifest(nextUrl, { referer, agent, timeoutMs, maxRedirects: maxRedirects - 1, maxBytes })
          .then(resolve, reject);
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
          try { req.destroy(new Error('HLS manifest exceeded size limit')); } catch {}
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        if (overflowed) return;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`HLS manifest timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

module.exports = {
  stripIpBrackets,
  isPrivateOrReservedIp,
  isPrivateHostname,
  isValidStreamUrl,
  isAllowedCdnUrl,
  sanitizeDynamicReferer,
  fetchPublicHlsManifest,
  assertPublicDns,
};
