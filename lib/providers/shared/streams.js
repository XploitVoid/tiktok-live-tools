// lib/providers/shared/streams.js — Shared stream descriptor, quality selection, URL normalization, and summary builders.

const accounts = require('../../accounts');
const { isPlatformStealth } = require('../../stealth');

const DEFAULT_QUALITY_ORDER = [
  'uhd4k_60', 'uhd4k', 'qhd_60', 'qhd', 'origin',
  'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md',
];

function stripCookieControlChars(raw) {
  return typeof raw === 'string' ? raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '';
}

function normalizeHttpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('//')) s = `https:${s}`;
  else if (s.startsWith('http://')) s = `https://${s.slice(7)}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isLive(data) {
  return Boolean(data?.isLive);
}

function extractStreamUrls(data, { includeAudio = false, includeAdaptive = false } = {}) {
  if (!data?.streams) {
    return {
      hls: null,
      hlsByQuality: {},
      ...(includeAudio ? { audioByQuality: {} } : {}),
      flv: {},
      cmaf: {},
      ...(includeAdaptive ? { adaptive: {} } : {}),
      hevc: { hls: {}, flv: {}, cmaf: {} },
      qualities: [],
      hevcQualities: [],
    };
  }
  return data.streams;
}

function hasStreamUrls(streams) {
  if (!streams) return false;
  return Boolean(
    streams.hls ||
    Object.keys(streams.hlsByQuality || {}).length > 0 ||
    Object.keys(streams.flv || {}).length > 0 ||
    Object.keys(streams.cmaf || {}).length > 0 ||
    Object.keys(streams.adaptive || {}).length > 0 ||
    Object.keys(streams.hevc?.hls || {}).length > 0 ||
    Object.keys(streams.hevc?.flv || {}).length > 0 ||
    Object.keys(streams.hevc?.cmaf || {}).length > 0
  );
}

function pickPreferredStream(streams, {
  priority = DEFAULT_QUALITY_ORDER,
  attachAudio = true,
  fallbackAudioOnHls = false,
  includeFlv = false,
  includeHevc = false,
} = {}) {
  if (!streams) return null;

  const withAudio = (entry, qualityKey) => {
    if (!attachAudio) return entry;
    const audioUrl = streams.audioByQuality?.[qualityKey] || null;
    return audioUrl ? { ...entry, audioUrl } : entry;
  };

  for (const q of priority) {
    if (streams.hlsByQuality?.[q]) {
      return withAudio({ url: streams.hlsByQuality[q], kind: 'hls', quality: q }, q);
    }
  }
  if (streams.hls) {
    if (fallbackAudioOnHls) {
      const fallbackAudio = streams.audioByQuality?.origin || Object.values(streams.audioByQuality || {}).find(Boolean) || null;
      return fallbackAudio
        ? { url: streams.hls, audioUrl: fallbackAudio, kind: 'hls', quality: 'origin' }
        : { url: streams.hls, kind: 'hls', quality: 'origin' };
    }
    return { url: streams.hls, kind: 'hls', quality: 'origin' };
  }
  const hlsEntries = Object.entries(streams.hlsByQuality || {});
  if (hlsEntries.length) {
    const [q, url] = hlsEntries[0];
    return withAudio({ url, kind: 'hls', quality: q }, q);
  }

  if (includeFlv) {
    for (const q of priority) {
      if (streams.flv?.[q]) {
        return { url: streams.flv[q], kind: 'flv', quality: q };
      }
    }
    const flvEntries = Object.entries(streams.flv || {});
    if (flvEntries.length) {
      const [q, url] = flvEntries[0];
      return { url, kind: 'flv', quality: q };
    }
  }

  if (includeHevc) {
    for (const q of priority) {
      if (streams.hevc?.hls?.[q]) {
        return { url: streams.hevc.hls[q], kind: 'hls', quality: `hevc:${q}` };
      }
    }
    for (const q of priority) {
      if (streams.hevc?.flv?.[q]) {
        return { url: streams.hevc.flv[q], kind: 'flv', quality: `hevc:${q}` };
      }
    }
  }

  return null;
}

function buildStandardSummary({
  platform,
  username,
  data,
  streams,
  roomId = null,
  liveRoomMode = null,
  title = null,
  coverUrl = null,
  startedAtUnix = null,
  viewerCount = null,
  owner = undefined,
  includeAudioByQuality = true,
  includeAdaptive = false,
}) {
  const fallbackAuthed = !isPlatformStealth(platform) && !!accounts.getActivePlatformCredential(platform);
  const authenticated = typeof data?.authenticated === 'boolean' ? data.authenticated : fallbackAuthed;
  const stealth = typeof data?.stealth === 'boolean' ? data.stealth : !authenticated;

  const resolvedOwner = owner === undefined
    ? {
        nickname: data?.nickname || username,
        uniqueId: username,
        verified: false,
        followers: data?.followers ?? null,
        avatarThumb: data?.avatarThumb || undefined,
      }
    : owner;

  return {
    platform,
    username,
    live: isLive(data),
    authenticated,
    stealth,
    roomId,
    liveRoomMode,
    title,
    coverUrl,
    startedAtUnix,
    viewerCount,
    totalEntered: null,
    owner: resolvedOwner,
    streams: streams
      ? {
          hls: streams.hls,
          hlsByQuality: streams.hlsByQuality,
          ...(includeAudioByQuality ? { audioByQuality: streams.audioByQuality || {} } : {}),
          flv: streams.flv || {},
          cmaf: streams.cmaf || {},
          ...(includeAdaptive ? { adaptive: streams.adaptive || {} } : {}),
          qualities: streams.qualities || [],
          hevc: streams.hevc || { hls: {}, flv: {}, cmaf: {} },
          hevcQualities: streams.hevcQualities || [],
        }
      : undefined,
  };
}

module.exports = {
  DEFAULT_QUALITY_ORDER,
  stripCookieControlChars,
  normalizeHttpsUrl,
  isLive,
  extractStreamUrls,
  hasStreamUrls,
  pickPreferredStream,
  buildStandardSummary,
};
