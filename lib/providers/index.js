// lib/providers/index.js — Manifest-driven multi-platform provider registry & channel parser.

const path = require('path');
const tiktok = require('./tiktok');
const twitch = require('./twitch');
const youtube = require('./youtube');
const kick = require('./kick');
const soop = require('./soop');
const chzzk = require('./chzzk');
const bilibili = require('./bilibili');
const twitcast = require('./twitcast');
const rumble = require('./rumble');
const live17 = require('./17live');
const younow = require('./younow');
const mixch = require('./mixch');
const rutube = require('./rutube');
const ytdlp = require('./ytdlp');

const PROVIDERS = {
  tiktok,
  twitch,
  youtube,
  kick,
  soop,
  chzzk,
  bilibili,
  twitcast,
  rumble,
  '17live': live17,
  younow,
  mixch,
  rutube,
  ytdlp,
};

const SUPPORTED_PLATFORMS = Object.keys(PROVIDERS);
const DEFAULT_PLATFORM = 'tiktok';
const PLATFORM_PREFIX_RE = new RegExp(
  `^(${SUPPORTED_PLATFORMS.filter((p) => p !== 'tiktok').join('|')})_`,
  'i',
);

const ALIAS_TO_PLATFORM = new Map();
const SHORTCUT_HANDLERS = new Map();
const HOST_ROUTES = [];

for (const [id, provider] of Object.entries(PROVIDERS)) {
  ALIAS_TO_PLATFORM.set(id, id);
  for (const alias of provider.aliases || []) {
    ALIAS_TO_PLATFORM.set(String(alias).toLowerCase(), id);
  }
  for (const shortcut of provider.shortcutAliases || []) {
    const key = String(shortcut).toLowerCase();
    ALIAS_TO_PLATFORM.set(key, id);
    if (typeof provider.expandShortcut === 'function') {
      SHORTCUT_HANDLERS.set(key, { platform: id, expand: provider.expandShortcut });
    }
  }
  if ((provider.hosts && provider.hosts.length) || (provider.exactHosts && provider.exactHosts.length)) {
    HOST_ROUTES.push({
      platform: id,
      provider,
      hosts: (provider.hosts || []).map((h) => String(h).toLowerCase()),
      exactHosts: (provider.exactHosts || []).map((h) => String(h).toLowerCase()),
    });
  }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PREFIX_RE = new RegExp(
  `^(${[...ALIAS_TO_PLATFORM.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')}):(.+)$`,
  'i',
);

function normalizePlatform(raw, fallback = DEFAULT_PLATFORM) {
  if (typeof raw !== 'string') return fallback;
  const p = raw.trim().toLowerCase();
  return ALIAS_TO_PLATFORM.get(p) || fallback;
}

function getProvider(platform) {
  return PROVIDERS[normalizePlatform(platform)] || PROVIDERS[DEFAULT_PLATFORM];
}

function matchHostRoute(hostname) {
  const h = String(hostname || '').toLowerCase();
  for (const route of HOST_ROUTES) {
    if (route.exactHosts.includes(h)) return route;
    if (route.hosts.some((d) => h === d || h.endsWith(`.${d}`))) return route;
  }
  return null;
}

function parseChannelInput(raw, explicitPlatform = null) {
  if (typeof raw !== 'string') {
    return { platform: normalizePlatform(explicitPlatform), username: '' };
  }
  const s = raw.trim();
  if (!s) {
    return { platform: normalizePlatform(explicitPlatform), username: '' };
  }

  const prefM = s.match(PREFIX_RE);
  if (prefM) {
    const rawPrefix = prefM[1].toLowerCase();
    const rest = prefM[2];
    const shortcut = SHORTCUT_HANDLERS.get(rawPrefix);
    if (shortcut) {
      return { platform: shortcut.platform, username: shortcut.expand(rawPrefix, rest) };
    }
    const platform = normalizePlatform(rawPrefix);
    return { platform, username: getProvider(platform).normalizeUsername(rest) };
  }

  if (/^https?:\/\//i.test(s) || /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(s)) {
    try {
      const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      const route = matchHostRoute(u.hostname);
      if (route) {
        return { platform: route.platform, username: route.provider.normalizeUsername(u.toString()) };
      }
      if (/^https:\/\//i.test(s)) {
        return { platform: 'ytdlp', username: ytdlp.normalizeUsername(u.toString()) };
      }
    } catch {}
  }

  const rawExplicit = typeof explicitPlatform === 'string' ? explicitPlatform.trim().toLowerCase() : '';
  const explicitShortcut = rawExplicit ? SHORTCUT_HANDLERS.get(rawExplicit) : null;
  if (explicitShortcut) {
    return { platform: explicitShortcut.platform, username: explicitShortcut.expand(rawExplicit, s) };
  }
  const platform = normalizePlatform(explicitPlatform);
  return { platform, username: getProvider(platform).normalizeUsername(s) };
}

function sessionKey(platform, username) {
  const p = normalizePlatform(platform);
  const u = String(username || '');
  return p === 'tiktok' ? u : `${p}:${u}`;
}

function derivePlatformFromFilename(relName, meta, folder) {
  if (typeof meta?.platform === 'string' && meta.platform) {
    const norm = normalizePlatform(meta.platform, null);
    if (norm) return norm;
  }
  const target = folder || path.basename(String(relName || ''));
  const m = target.match(PLATFORM_PREFIX_RE);
  if (m) return m[1].toLowerCase();
  return 'tiktok';
}

function stripPlatformPrefix(name) {
  return String(name || '').replace(PLATFORM_PREFIX_RE, '');
}

function invalidateAllProviderCaches(username) {
  for (const p of Object.values(PROVIDERS)) {
    try { p.invalidateCache?.(username); } catch {}
  }
}

function getChatSupportedPlatforms() {
  const set = new Set();
  for (const [id, p] of Object.entries(PROVIDERS)) {
    if (p.capabilities?.chat) set.add(id);
  }
  return set;
}

function listProviders() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({
    id,
    label: p.label,
    referer: p.referer,
    aliases: [...(p.aliases || [])],
    shortcutAliases: [...(p.shortcutAliases || [])],
    hosts: [...(p.hosts || [])],
    exactHosts: [...(p.exactHosts || [])],
    capabilities: { chat: Boolean(p.capabilities?.chat) },
  }));
}

module.exports = {
  SUPPORTED_PLATFORMS,
  DEFAULT_PLATFORM,
  PLATFORM_PREFIX_RE,
  normalizePlatform,
  getProvider,
  parseChannelInput,
  sessionKey,
  derivePlatformFromFilename,
  stripPlatformPrefix,
  invalidateAllProviderCaches,
  getChatSupportedPlatforms,
  listProviders,
};
