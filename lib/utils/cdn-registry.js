// lib/utils/cdn-registry.js — Bounded dynamic CDN host allowlist populated from verified stream summaries.

const net = require('net');
const {
  stripIpBrackets,
  isPrivateHostname,
  isValidStreamUrl,
  isAllowedCdnUrl,
  sanitizeDynamicReferer,
} = require('./network');

const DYNAMIC_CDN_MAX = 500;
const DYNAMIC_CDN_TTL_MS = 30 * 60 * 1000;
const dynamicCdnHosts = new Map(); // hostname -> { expiresAt, allowHttp, referer, platform }

function registerDynamicCdnUrl(urlStr, { referer = '', platform = '', ttlMs = DYNAMIC_CDN_TTL_MS } = {}) {
  if (!isValidStreamUrl(urlStr)) return false;
  try {
    const u = new URL(urlStr);
    const host = stripIpBrackets(u.hostname).replace(/\.+$/, '');
    if (!host || isPrivateHostname(host) || net.isIP(host)) return false;
    const now = Date.now();
    const safeTtl = Math.max(1000, Math.min(24 * 3600 * 1000, Number(ttlMs) || DYNAMIC_CDN_TTL_MS));
    const prev = dynamicCdnHosts.get(host);
    const prevActive = prev && prev.expiresAt > now ? prev : null;
    const safeRef = sanitizeDynamicReferer(referer) || prevActive?.referer || '';
    const cleanPlat = (typeof platform === 'string' && /^[a-z0-9_-]{1,32}$/i.test(platform.trim()))
      ? platform.trim().toLowerCase()
      : (prevActive?.platform || '');
    const entry = {
      expiresAt: now + safeTtl,
      allowHttp: (u.protocol === 'http:') || Boolean(prevActive && prevActive.allowHttp),
      referer: safeRef,
      platform: cleanPlat,
    };
    if (dynamicCdnHosts.has(host)) {
      dynamicCdnHosts.delete(host);
    } else if (dynamicCdnHosts.size >= DYNAMIC_CDN_MAX) {
      const oldestKey = dynamicCdnHosts.keys().next().value;
      if (oldestKey !== undefined) dynamicCdnHosts.delete(oldestKey);
    }
    dynamicCdnHosts.set(host, entry);
    return true;
  } catch {
    return false;
  }
}

function getActiveDynamicCdnEntry(host) {
  const h = stripIpBrackets(host).replace(/\.+$/, '');
  if (!h) return null;
  const entry = dynamicCdnHosts.get(h);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    dynamicCdnHosts.delete(h);
    return null;
  }
  return entry;
}

function isAuthorizedDynamicCdnUrl(urlStr) {
  if (!isValidStreamUrl(urlStr)) return false;
  try {
    const u = new URL(urlStr);
    const host = stripIpBrackets(u.hostname).replace(/\.+$/, '');
    if (!host || isPrivateHostname(host) || net.isIP(host)) return false;
    const entry = getActiveDynamicCdnEntry(host);
    if (!entry) return false;
    if (u.protocol === 'http:' && !entry.allowHttp) return false;
    return true;
  } catch {
    return false;
  }
}

function isAllowedProxyUrl(urlStr) {
  return isAllowedCdnUrl(urlStr) || isAuthorizedDynamicCdnUrl(urlStr);
}

function getDynamicCdnReferer(host) {
  const entry = getActiveDynamicCdnEntry(host);
  return entry?.referer || null;
}

function getDynamicCdnPlatform(host) {
  const entry = getActiveDynamicCdnEntry(host);
  return entry?.platform || null;
}

function registerSummaryStreamUrls(summary) {
  if (!summary || typeof summary !== 'object') return;
  const referer = typeof summary.referer === 'string' ? summary.referer : '';
  const platform = typeof summary.platform === 'string' ? summary.platform : '';
  const urls = [];
  if (summary.coverUrl) urls.push(summary.coverUrl);
  if (summary.owner?.avatarThumb) urls.push(summary.owner.avatarThumb);
  const s = summary.streams;
  if (s && typeof s === 'object') {
    if (s.hls) urls.push(s.hls);
    for (const map of [s.hlsByQuality, s.flv, s.cmaf, s.audioByQuality, s.hevc?.hls, s.hevc?.flv, s.hevc?.cmaf]) {
      if (map && typeof map === 'object') {
        for (const u of Object.values(map)) {
          if (typeof u === 'string') urls.push(u);
        }
      }
    }
  }
  for (const u of urls) {
    registerDynamicCdnUrl(u, { referer, platform });
  }
}

function clearDynamicCdnUrls() {
  dynamicCdnHosts.clear();
}

module.exports = {
  registerDynamicCdnUrl,
  isAuthorizedDynamicCdnUrl,
  isAllowedProxyUrl,
  getDynamicCdnReferer,
  getDynamicCdnPlatform,
  registerSummaryStreamUrls,
  clearDynamicCdnUrls,
};
