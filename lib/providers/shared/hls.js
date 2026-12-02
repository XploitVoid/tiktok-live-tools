// lib/providers/shared/hls.js — Shared HLS master playlist parser and stream descriptor helpers.

const { getProxyAgent } = require('../../proxy-config');
const { fetchPublicHlsManifest } = require('../../utils/network');

function parseAttrList(raw) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return attrs;
}

function resolvePlaylistUri(uri, baseUrl) {
  const trimmed = String(uri || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!baseUrl) return trimmed;
  try { return new URL(trimmed, baseUrl).toString(); } catch { return trimmed; }
}

function isSafeHttpsUrl(u) {
  if (typeof u !== 'string' || !u) return false;
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

function classifyHlsVariant({ height, fps }) {
  const f = Number(fps) || 30;
  const fLabel = f >= 50 ? String(Math.round(f)) : '';
  if (height >= 2160) return { sdkKey: f >= 50 ? 'uhd4k_60' : 'uhd4k', level: f >= 50 ? 120 : 115, label: `${height}p${fLabel} (4K)` };
  if (height >= 1440) return { sdkKey: f >= 50 ? 'qhd_60' : 'qhd', level: f >= 50 ? 105 : 100, label: `${height}p${fLabel} (2K)` };
  if (height >= 1080) {
    const key = f >= 50 ? 'uhd_60' : 'uhd';
    return { sdkKey: key, level: f >= 50 ? 90 : 80, label: `${height}p${fLabel}` };
  }
  if (height >= 720) {
    const key = f >= 50 ? 'hd_60' : 'hd';
    return { sdkKey: key, level: f >= 50 ? 70 : 60, label: `${height}p${fLabel}` };
  }
  if (height >= 480) return { sdkKey: 'sd', level: 40, label: `${height}p` };
  if (height >= 360) return { sdkKey: 'ld', level: 30, label: `${height}p` };
  if (height > 0) return { sdkKey: 'md', level: 20, label: `${height}p` };
  return { sdkKey: 'sd', level: 35, label: 'auto' };
}

function parseMasterM3u8(m3u8Text, baseUrl = '') {
  const out = {
    hls: null,
    hlsByQuality: {},
    audioByQuality: {},
    flv: {},
    cmaf: {},
    adaptive: {},
    hevc: { hls: {}, flv: {}, cmaf: {} },
    qualities: [],
    hevcQualities: [],
  };
  if (typeof m3u8Text !== 'string' || !m3u8Text.trim()) return out;

  const variants = [];
  const audioGroups = new Map();
  const audioGroupRanks = new Map();
  let hasExternalAudio = false;
  const lines = m3u8Text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.TYPE === 'AUDIO' && attrs.URI) {
        const url = resolvePlaylistUri(attrs.URI, baseUrl);
        if (url) {
          const gid = attrs['GROUP-ID'];
          if (gid) {
            const rank = String(attrs.DEFAULT || '').toUpperCase() === 'YES'
              ? 2
              : (String(attrs.AUTOSELECT || '').toUpperCase() === 'YES' ? 1 : 0);
            if (!audioGroups.has(gid) || rank > (audioGroupRanks.get(gid) ?? -1)) {
              audioGroups.set(gid, url);
              audioGroupRanks.set(gid, rank);
            }
          }
          if (!variants.some((v) => v.sdkKey === 'ao')) {
            variants.push({ sdkKey: 'ao', level: 1, name: 'Audio Only', bandwidth: 0, url, audioGroup: '' });
          }
        }
      }
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttrList(line.slice('#EXT-X-STREAM-INF:'.length));
      let nextUrl = '';
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j].trim();
        if (!candidate) continue;
        if (!candidate.startsWith('#')) {
          nextUrl = resolvePlaylistUri(candidate, baseUrl);
          i = j;
        }
        break;
      }
      if (!nextUrl) continue;

      const resM = String(attrs.RESOLUTION || '').match(/(\d+)x(\d+)/);
      const height = resM ? Number(resM[2]) : 0;
      const fps = Number(attrs['FRAME-RATE']) || 30;
      const bandwidth = Number(attrs.BANDWIDTH) || 0;
      const info = classifyHlsVariant({ height, fps });
      variants.push({
        sdkKey: info.sdkKey,
        level: info.level,
        name: info.label,
        bandwidth,
        url: nextUrl,
        audioGroup: attrs.AUDIO || '',
      });
    }
  }

  variants.sort((a, b) => b.level - a.level || b.bandwidth - a.bandwidth);
  const seenKeys = new Set();
  for (const v of variants) {
    if (seenKeys.has(v.sdkKey)) continue;
    seenKeys.add(v.sdkKey);
    out.hlsByQuality[v.sdkKey] = v.url;
    if (v.audioGroup && audioGroups.has(v.audioGroup)) {
      out.audioByQuality[v.sdkKey] = audioGroups.get(v.audioGroup);
      hasExternalAudio = true;
    }
    out.qualities.push({ name: v.name, sdkKey: v.sdkKey, level: v.level });
  }

  if (hasExternalAudio && baseUrl) {
    out.hls = baseUrl;
  } else {
    const priority = ['uhd4k_60', 'uhd4k', 'qhd_60', 'qhd', 'origin', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'];
    for (const q of priority) {
      if (out.hlsByQuality[q]) {
        out.hls = out.hlsByQuality[q];
        break;
      }
    }
    if (!out.hls) {
      out.hls = Object.values(out.hlsByQuality).find(Boolean) || baseUrl || null;
    }
  }

  return out;
}

function buildBasicHlsStreams(hlsUrl) {
  return {
    hls: hlsUrl,
    hlsByQuality: { origin: hlsUrl },
    flv: {},
    cmaf: {},
    hevc: { hls: {}, flv: {}, cmaf: {} },
    qualities: [{ name: 'source', sdkKey: 'origin', level: 100 }],
    hevcQualities: [],
  };
}

async function resolveHlsPlaylist(hlsUrl, requester, { referer = '', usePublicFetcher = false } = {}) {
  if (!hlsUrl) return null;
  try {
    const m3u8Res = usePublicFetcher
      ? await fetchPublicHlsManifest(hlsUrl, { referer, agent: getProxyAgent() })
      : await requester(hlsUrl, { method: 'GET' });
    if (m3u8Res?.ok && m3u8Res.text && /#EXTM3U/i.test(m3u8Res.text)) {
      const parsed = parseMasterM3u8(m3u8Res.text, hlsUrl);
      if (Object.keys(parsed.hlsByQuality || {}).length > 0) return parsed;
    }
  } catch {
    // Surface direct master URL if variant fetch fails
  }
  return buildBasicHlsStreams(hlsUrl);
}

module.exports = {
  parseAttrList,
  resolvePlaylistUri,
  isSafeHttpsUrl,
  classifyHlsVariant,
  parseMasterM3u8,
  buildBasicHlsStreams,
  resolveHlsPlaylist,
};
