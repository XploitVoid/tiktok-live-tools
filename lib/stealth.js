// lib/stealth.js — Unified Stealth & Anonymous Fingerprint Engine v2 across all 14 platforms.
// Provides coherent desktop browser profiles (UA + Client Hints + Accept-Language),
// expanded identity/tracking-header stripping, persistent Stealth Levels (standard / strict / paranoid),
// Proxy Kill-Switch, cryptographic identity rotation, polling jitter, and yt-dlp/Streamlink/FFmpeg args.

const crypto = require('crypto');
const settings = require('./settings');

const ALL_PLATFORMS = [...settings.STEALTH_PLATFORMS_LIST];
const STEALTH_LEVELS = settings.STEALTH_LEVELS;

const STEALTH_BROWSER_PROFILES = [
  {
    id: 'chrome-136-win',
    browser: 'Chrome 136',
    os: 'Windows',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="136", "Google Chrome";v="136", "Not.A/Brand";v="99"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'chrome-135-win',
    browser: 'Chrome 135',
    os: 'Windows',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="135", "Not-A.Brand";v="8", "Chromium";v="135"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'chrome-134-win',
    browser: 'Chrome 134',
    os: 'Windows',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'chrome-136-mac',
    browser: 'Chrome 136',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="136", "Google Chrome";v="136", "Not.A/Brand";v="99"',
    secChUaMobile: '?0',
    secChUaPlatform: '"macOS"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'chrome-135-mac',
    browser: 'Chrome 135',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="135", "Not-A.Brand";v="8", "Chromium";v="135"',
    secChUaMobile: '?0',
    secChUaPlatform: '"macOS"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'chrome-135-linux',
    browser: 'Chrome 135',
    os: 'Linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="135", "Not-A.Brand";v="8", "Chromium";v="135"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Linux"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'edge-135-win',
    browser: 'Edge 135',
    os: 'Windows',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0',
    secChUa: '"Microsoft Edge";v="135", "Not-A.Brand";v="8", "Chromium";v="135"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'edge-134-mac',
    browser: 'Edge 134',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0',
    secChUa: '"Chromium";v="134", "Not:A-Brand";v="24", "Microsoft Edge";v="134"',
    secChUaMobile: '?0',
    secChUaPlatform: '"macOS"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'firefox-137-win',
    browser: 'Firefox 137',
    os: 'Windows',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:137.0) Gecko/20100101 Firefox/137.0',
    secChUa: null,
    secChUaMobile: null,
    secChUaPlatform: null,
    acceptLanguage: 'en-US,en;q=0.5',
  },
  {
    id: 'firefox-136-mac',
    browser: 'Firefox 136',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0',
    secChUa: null,
    secChUaMobile: null,
    secChUaPlatform: null,
    acceptLanguage: 'en-US,en;q=0.5',
  },
  {
    id: 'safari-18-4-mac',
    browser: 'Safari 18.4',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15',
    secChUa: null,
    secChUaMobile: null,
    secChUaPlatform: null,
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    id: 'safari-18-3-mac',
    browser: 'Safari 18.3',
    os: 'macOS',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15',
    secChUa: null,
    secChUaMobile: null,
    secChUaPlatform: null,
    acceptLanguage: 'en-US,en;q=0.9',
  },
];

const STEALTH_USER_AGENTS = STEALTH_BROWSER_PROFILES.map((p) => p.userAgent);
const DEFAULT_DESKTOP_UA = STEALTH_USER_AGENTS[0];

const IDENTITY_HEADER_NAMES = new Set([
  'cookie',
  'cookie2',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'x-csrf-token',
  'x-csrftoken',
  'x-xsrf-token',
  'x-auth-token',
  'x-access-token',
  'x-session-id',
  'x-sessionid',
  'x-device-id',
  'x-tt-token',
  'x-tt-trace-id',
  'x-tt-env',
  'x-secsdk-csrf-token',
  'x-goog-visitor-id',
  'x-goog-authuser',
  'x-goog-pageid',
  'x-youtube-identity-token',
  'x-client-data',
  'x-bili-aurora-eid',
  'x-bili-mid',
  'client-integrity',
  'x-forwarded-for',
  'forwarded',
  'x-real-ip',
  'via',
  'true-client-ip',
  'cf-connecting-ip',
]);

function normalizePlatform(raw) {
  const p = String(raw || 'tiktok').trim().toLowerCase();
  if (p === 'yt') return 'youtube';
  if (p === 'sooplive' || p === 'afreeca' || p === 'afreecatv') return 'soop';
  if (p === 'czk') return 'chzzk';
  if (p === 'bili') return 'bilibili';
  if (p === 'twitcasting') return 'twitcast';
  if (p === 'live17' || p === '17' || p === '17app') return '17live';
  if (p === 'mixchannel' || p === 'mikucha') return 'mixch';
  if (
    p === 'generic' || p === 'streamlink' ||
    p === 'x' || p === 'twitter' || p === 'douyin' || p === 'douyu' ||
    p === 'huya' || p === 'kwai' || p === 'kuaishou' || p === 'pandatv' ||
    p === 'pandalive' || p === 'flextv' || p === 'popkon' || p === 'popkontv' || p === 'rplay'
  ) {
    return 'ytdlp';
  }
  return ALL_PLATFORMS.includes(p) ? p : 'tiktok';
}

const initialSettings = settings.getSettings();
let stealthMode = Boolean(initialSettings.stealthMode);
let stealthLevel = settings.normalizeStealthLevel(initialSettings.stealthLevel, 'standard');
let stealthRequireProxy = Boolean(initialSettings.stealthRequireProxy);
let stealthPlatforms = settings.normalizeStealthPlatforms(initialSettings.stealthPlatforms);

function filterProfilesByImpersonate(profiles, impersonate) {
  const raw = String(impersonate || '').trim().toLowerCase();
  if (!raw) return profiles;
  let matched = [];
  if (raw.includes('firefox')) {
    matched = profiles.filter((p) => p.id.startsWith('firefox-'));
  } else if (raw.includes('safari')) {
    matched = profiles.filter((p) => p.id.startsWith('safari-'));
  } else if (raw.includes('edge')) {
    matched = profiles.filter((p) => p.id.startsWith('edge-'));
  } else if (raw.includes('chrome')) {
    matched = profiles.filter((p) => p.id.startsWith('chrome-'));
  }
  return matched.length > 0 ? matched : profiles;
}

function pickRandomProfile(excludeId = null, { impersonate = '' } = {}) {
  let pool = filterProfilesByImpersonate(STEALTH_BROWSER_PROFILES, impersonate);
  if (pool.length <= 1) return pool[0] || STEALTH_BROWSER_PROFILES[0];
  if (excludeId) {
    const filtered = pool.filter((p) => p.id !== excludeId);
    if (filtered.length > 0) pool = filtered;
  }
  const idx = crypto.randomInt(0, pool.length);
  return pool[idx];
}

let activeBaseProfile = pickRandomProfile();
let rotationCount = 0;
let lastRotatedAt = null;

const SESSION_PROFILE_TTL_MS = 5 * 60 * 1000;
const SESSION_PROFILE_MAX = 200;
const sessionProfiles = new Map(); // scopeKey -> { profile, expiresAt }

function syncFromSettings(s = settings.getSettings()) {
  stealthMode = Boolean(s?.stealthMode);
  stealthLevel = settings.normalizeStealthLevel(s?.stealthLevel, 'standard');
  stealthRequireProxy = Boolean(s?.stealthRequireProxy);
  stealthPlatforms = settings.normalizeStealthPlatforms(s?.stealthPlatforms);
}

function getStealthMode() {
  return stealthMode;
}

function getStealthLevel() {
  return stealthLevel;
}

function getStealthRequireProxy() {
  return stealthRequireProxy;
}

function getStealthPlatforms() {
  return { ...stealthPlatforms };
}

function setStealthMode(enabled, { persist = false } = {}) {
  stealthMode = Boolean(enabled);
  if (persist) {
    settings.updateSettings({ stealthMode });
  }
  return stealthMode;
}

function setStealthLevel(level, { persist = false } = {}) {
  const norm = settings.normalizeStealthLevel(level, null);
  if (!norm) {
    throw new Error('invalid stealthLevel (allowed: standard, strict, paranoid)');
  }
  stealthLevel = norm;
  if (persist) {
    settings.updateSettings({ stealthLevel });
  }
  return stealthLevel;
}

function setStealthRequireProxy(enabled, { persist = false } = {}) {
  stealthRequireProxy = Boolean(enabled);
  if (persist) {
    settings.updateSettings({ stealthRequireProxy });
  }
  return stealthRequireProxy;
}

function setPlatformStealth(platform, enabled, { persist = false } = {}) {
  const norm = normalizePlatform(platform);
  stealthPlatforms = {
    ...stealthPlatforms,
    [norm]: Boolean(enabled),
  };
  if (persist) {
    settings.updateSettings({ stealthPlatforms });
  }
  return getStealthPlatforms();
}

const ACCEPTED_STEALTH_ALIASES = new Set([
  'tiktok', 'twitch', 'youtube', 'yt', 'kick', 'soop', 'sooplive', 'afreeca', 'afreecatv',
  'chzzk', 'czk', 'bilibili', 'bili', 'twitcast', 'twitcasting', 'rumble',
  '17live', 'live17', '17', '17app', 'younow', 'mixch', 'mixchannel', 'mikucha', 'rutube',
  'ytdlp', 'generic', 'streamlink', 'x', 'twitter', 'douyin', 'douyu', 'huya',
  'kwai', 'kuaishou', 'pandatv', 'pandalive', 'flextv', 'popkon', 'popkontv', 'rplay',
]);

function setStealthPlatforms(map, { persist = false } = {}) {
  const src = map && typeof map === 'object' ? map : {};
  const merged = { ...stealthPlatforms };
  for (const [k, v] of Object.entries(src)) {
    const raw = String(k || '').trim().toLowerCase();
    if (!ACCEPTED_STEALTH_ALIASES.has(raw)) {
      continue;
    }
    merged[normalizePlatform(raw)] = Boolean(v);
  }
  stealthPlatforms = settings.normalizeStealthPlatforms(merged);
  if (persist) {
    settings.updateSettings({ stealthPlatforms });
  }
  return getStealthPlatforms();
}

function isPlatformStealth(platform) {
  const norm = normalizePlatform(platform);
  return Boolean(stealthMode || stealthPlatforms[norm]);
}

function shouldUseAnonymous(platform, { accountId = null, forceAnon = false } = {}) {
  return Boolean(forceAnon || accountId === 'anon' || isPlatformStealth(platform));
}

function getStealthProfile({ isAnon = true, platform = 'tiktok', scopeKey = '', forceFresh = false, impersonate = '' } = {}) {
  const imp = typeof impersonate === 'string' ? impersonate.trim() : '';
  if (!isAnon) {
    if (imp) {
      const impPool = filterProfilesByImpersonate(STEALTH_BROWSER_PROFILES, imp);
      return impPool[0] || STEALTH_BROWSER_PROFILES[0];
    }
    return STEALTH_BROWSER_PROFILES[0];
  }
  if (forceFresh || stealthLevel === 'strict' || stealthLevel === 'paranoid') {
    return pickRandomProfile(null, { impersonate: imp });
  }
  const cleanScope = typeof scopeKey === 'string' ? scopeKey.trim() : '';
  if (cleanScope) {
    const impSuffix = imp ? `:${imp.toLowerCase()}` : '';
    const key = `${normalizePlatform(platform)}:${cleanScope}${impSuffix}`;
    const now = Date.now();
    const hit = sessionProfiles.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.profile;
    }
    const chosen = pickRandomProfile(null, { impersonate: imp });
    if (sessionProfiles.has(key)) {
      sessionProfiles.delete(key);
    } else if (sessionProfiles.size >= SESSION_PROFILE_MAX) {
      const oldestKey = sessionProfiles.keys().next().value;
      if (oldestKey !== undefined) sessionProfiles.delete(oldestKey);
    }
    sessionProfiles.set(key, { profile: chosen, expiresAt: now + SESSION_PROFILE_TTL_MS });
    return chosen;
  }
  if (imp) {
    const impPool = filterProfilesByImpersonate(STEALTH_BROWSER_PROFILES, imp);
    if (activeBaseProfile && impPool.some((p) => p.id === activeBaseProfile.id)) {
      return activeBaseProfile;
    }
    return pickRandomProfile(null, { impersonate: imp });
  }
  return activeBaseProfile || pickRandomProfile();
}

function getStealthUserAgent(isStealthOrAnon = true, opts = {}) {
  return getStealthProfile({ isAnon: Boolean(isStealthOrAnon), ...opts }).userAgent;
}

function minimizeReferer(referer, isAnon = true) {
  if (typeof referer !== 'string') return '';
  const cleaned = referer.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  if (!cleaned) return '';
  if (!isAnon || stealthLevel === 'standard') return cleaned;
  try {
    const u = new URL(cleaned);
    return `${u.origin}/`;
  } catch {
    return cleaned;
  }
}

function stripIdentityHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [k, v] of Object.entries(headers)) {
    if (IDENTITY_HEADER_NAMES.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}

function getStealthHeaders({
  isAnon = true,
  platform = 'tiktok',
  scopeKey = '',
  referer = '',
  origin = '',
  accept = '',
  extraHeaders = {},
} = {}) {
  const profile = getStealthProfile({ isAnon, platform, scopeKey });
  const headers = {
    'User-Agent': profile.userAgent,
    'Accept-Language': profile.acceptLanguage,
  };
  if (profile.secChUa) {
    headers['Sec-CH-UA'] = profile.secChUa;
    headers['Sec-CH-UA-Mobile'] = profile.secChUaMobile || '?0';
    headers['Sec-CH-UA-Platform'] = profile.secChUaPlatform || '"Windows"';
  }
  if (accept) headers['Accept'] = accept;
  const minRef = minimizeReferer(referer, isAnon);
  if (minRef) headers['Referer'] = minRef;
  if (origin) {
    const cleanOrigin = String(origin).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
    if (cleanOrigin) headers['Origin'] = cleanOrigin;
  }
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) headers[k] = v;
    }
  }
  return isAnon ? stripIdentityHeaders(headers) : headers;
}

function formatFfmpegHeaders(headersObj) {
  if (!headersObj || typeof headersObj !== 'object') return '';
  const lines = [];
  for (const [k, v] of Object.entries(headersObj)) {
    if (v === undefined || v === null || v === '') continue;
    const cleanKey = String(k).replace(/[\r\n\x00-\x1f\x7f:]/g, '').trim();
    const cleanVal = String(v).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
    if (!cleanKey || !cleanVal) continue;
    lines.push(`${cleanKey}: ${cleanVal}`);
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}

function getStealthYtDlpArgs(isAnon = true, opts = {}) {
  if (!isAnon) return [];
  const profile = getStealthProfile({ isAnon: true, ...opts });
  const args = [
    '--no-cookies',
    '--user-agent',
    profile.userAgent,
    '--no-cache-dir',
    '--add-header',
    `Accept-Language:${profile.acceptLanguage}`,
  ];
  if (profile.secChUa) {
    args.push(
      '--add-header', `Sec-CH-UA:${profile.secChUa}`,
      '--add-header', `Sec-CH-UA-Mobile:${profile.secChUaMobile || '?0'}`,
      '--add-header', `Sec-CH-UA-Platform:${profile.secChUaPlatform || '"Windows"'}`,
    );
  }
  return args;
}

function getStealthStreamlinkArgs(isAnon = true, opts = {}) {
  if (!isAnon) return [];
  const profile = getStealthProfile({ isAnon: true, ...opts });
  const args = [
    '--http-header', `User-Agent=${profile.userAgent}`,
    '--http-header', `Accept-Language=${profile.acceptLanguage}`,
  ];
  if (profile.secChUa) {
    args.push(
      '--http-header', `Sec-CH-UA=${profile.secChUa}`,
      '--http-header', `Sec-CH-UA-Mobile=${profile.secChUaMobile || '?0'}`,
      '--http-header', `Sec-CH-UA-Platform=${profile.secChUaPlatform || '"Windows"'}`,
    );
  }
  return args;
}

function getStealthJitterMs(baseMs, platform = 'tiktok') {
  const base = Number(baseMs);
  if (!Number.isFinite(base) || base <= 0) return 10_000;
  if (!isPlatformStealth(platform)) return base;
  const spread = (stealthLevel === 'strict' || stealthLevel === 'paranoid') ? 0.5 : 0.24;
  const minFactor = (stealthLevel === 'strict' || stealthLevel === 'paranoid') ? 0.8 : 0.9;
  const rand = crypto.randomInt(0, 1001) / 1000;
  const factor = minFactor + rand * spread;
  return Math.max(10_000, Math.round(base * factor));
}

function shuffleStealthList(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function assertStealthTransportAllowed(platform, opts = {}) {
  if (!stealthRequireProxy) return true;
  if (!shouldUseAnonymous(platform, opts)) return true;
  const { getActiveProxyUrl } = require('./proxy-config');
  const activeProxy = getActiveProxyUrl();
  if (!activeProxy) {
    const err = new Error('Stealth Proxy Kill-Switch is active: configure an HTTP/SOCKS proxy in Settings before connecting in Stealth/Anonymous mode');
    err.code = 'STEALTH_PROXY_REQUIRED';
    err.status = 403;
    throw err;
  }
  if (opts.transport === 'ffmpeg') {
    let proto = '';
    try { proto = new URL(activeProxy).protocol.toLowerCase(); } catch {}
    if (proto !== 'http:' && proto !== 'https:') {
      const err = new Error('Stealth Proxy Kill-Switch requires an HTTP/HTTPS proxy for FFmpeg media transport (FFmpeg does not support SOCKS proxies natively)');
      err.code = 'STEALTH_PROXY_REQUIRED';
      err.status = 403;
      throw err;
    }
  }
  return true;
}

function getStealthStatus() {
  const { getActiveProxyUrl, getProxyList } = require('./proxy-config');
  return {
    stealthMode,
    stealthLevel,
    stealthRequireProxy,
    stealthPlatforms: getStealthPlatforms(),
    activeProfile: {
      id: activeBaseProfile.id,
      browser: activeBaseProfile.browser,
      os: activeBaseProfile.os,
    },
    rotationCount,
    lastRotatedAt,
    hasProxy: Boolean(getActiveProxyUrl()),
    proxyCount: getProxyList().length,
  };
}

function rotateStealthIdentity({ rotateFailoverProxy = true } = {}) {
  sessionProfiles.clear();
  activeBaseProfile = pickRandomProfile(activeBaseProfile?.id || null);
  rotationCount++;
  lastRotatedAt = Date.now();
  let proxyRotated = false;
  if (rotateFailoverProxy) {
    const { getProxyList, rotateProxy } = require('./proxy-config');
    if (getProxyList().length > 1) {
      rotateProxy();
      proxyRotated = true;
    }
  }
  return {
    ...getStealthStatus(),
    proxyRotated,
  };
}

module.exports = {
  ALL_PLATFORMS,
  STEALTH_LEVELS,
  STEALTH_BROWSER_PROFILES,
  DEFAULT_DESKTOP_UA,
  STEALTH_USER_AGENTS,
  normalizePlatform,
  getStealthMode,
  getStealthLevel,
  getStealthRequireProxy,
  getStealthPlatforms,
  setStealthMode,
  setStealthLevel,
  setStealthRequireProxy,
  setPlatformStealth,
  setStealthPlatforms,
  isPlatformStealth,
  shouldUseAnonymous,
  getStealthProfile,
  getStealthUserAgent,
  minimizeReferer,
  stripIdentityHeaders,
  getStealthHeaders,
  formatFfmpegHeaders,
  getStealthYtDlpArgs,
  getStealthStreamlinkArgs,
  getStealthJitterMs,
  shuffleStealthList,
  assertStealthTransportAllowed,
  getStealthStatus,
  rotateStealthIdentity,
  syncFromSettings,
};
