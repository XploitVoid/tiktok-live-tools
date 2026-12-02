// lib/providers/ytdlp.js — Generic yt-dlp / Streamlink Adapter (Batch 3: X, Douyin, Douyu, Huya, Kwai, PandaTV, FLEXtv, Popkon TV, RPLAY, etc.).

const { execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const accounts = require('../accounts');
const { getSettings } = require('../settings');
const { dataPath } = require('../data-dir');
const { isPlatformStealth, shouldUseAnonymous, getStealthHeaders, getStealthStreamlinkArgs } = require('../stealth');
const { resolveYtDlp, buildYtDlpBaseArgs, sanitizeHttpHeaders, sanitizeVideoPassword } = require('../ytdlp-runtime');
const { getProxyAgent, getActiveProxyUrl } = require('../proxy-config');
const {
  isPrivateHostname,
  isValidStreamUrl,
  assertPublicDns,
  withTempCookieFile,
  safeError,
} = require('../utils');
const { stripCrossHostAuthHeaders } = require('./shared/http');
const { createProviderCache } = require('./shared/cache');
const { defaultYtDlpExec: sharedDefaultYtDlpExec } = require('./shared/ytdlp');
const { isLive, hasStreamUrls } = require('./shared/streams');

const YTDLP_TIMEOUT_MS = 20_000;
const STREAMLINK_TIMEOUT_MS = 15_000;
const DOUYU_TIMEOUT_MS = 12_000;
const DOUYU_MAX_BODY_BYTES = 2 * 1024 * 1024;
const API_CACHE_TTL_MS = Number(process.env.YTDLP_API_CACHE_MS) || 5000;

const muxedQualitiesByStreams = new WeakMap();

function md5(str) {
  return crypto.createHash('md5').update(String(str)).digest('hex');
}

function isDouyuUrl(targetUrl) {
  try {
    const h = new URL(targetUrl).hostname.toLowerCase().replace(/\.+$/, '');
    return h === 'douyu.com' || h.endsWith('.douyu.com');
  } catch {
    return false;
  }
}

function isAllowedDouyuApiHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  return h === 'douyu.com' || h.endsWith('.douyu.com') || h === 'open.douyucdn.cn';
}

function isDouyuCookieHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  return h === 'douyu.com' || h.endsWith('.douyu.com');
}

function lookupHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const target = String(name || '').toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v.join(', ') : (v ?? null);
    }
  }
  return null;
}

async function readLimitedResponseText(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = typeof res.text === 'function' ? await res.text() : String(res.text ?? '');
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Douyu response too large');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new Error('Douyu response too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function douyuHttpRequest(url, { method = 'GET', headers = {}, body = null, fetchImpl = null, hops = 0 } = {}) {
  if (hops > 3) throw new Error('Douyu request exceeded max redirects');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !isAllowedDouyuApiHost(parsed.hostname)) {
    throw new Error(`Disallowed Douyu API URL: ${parsed.hostname}`);
  }
  const reqHeaders = isDouyuCookieHost(parsed.hostname) ? { ...headers } : stripCrossHostAuthHeaders(headers);

  if (typeof fetchImpl === 'function') {
    const res = await fetchImpl(url, { method, headers: reqHeaders, body });
    const text = typeof res?.text === 'function' ? await res.text() : String(res?.text ?? '');
    return {
      ok: Boolean(res?.ok ?? (res?.status >= 200 && res?.status < 300)),
      status: Number(res?.status) || 0,
      text,
      getHeader: (name) => lookupHeader(res?.headers, name),
    };
  }

  const agent = getProxyAgent();
  if (agent) {
    const resp = await new Promise((resolve, reject) => {
      const req = https.request(
        parsed,
        { method, headers: reqHeaders, agent },
        (res) => {
          const chunks = [];
          let total = 0;
          let settled = false;
          const finish = (err, data) => {
            if (settled) return;
            settled = true;
            if (err) reject(err);
            else resolve(data);
          };
          res.on('data', (c) => {
            total += c.length;
            if (total > DOUYU_MAX_BODY_BYTES) {
              res.destroy();
              return finish(new Error('Douyu response too large'));
            }
            chunks.push(c);
          });
          res.on('end', () => {
            const status = res.statusCode || 502;
            finish(null, {
              status,
              ok: status >= 200 && status < 300,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
          res.on('error', (err) => finish(err));
        },
      );
      req.setTimeout(DOUYU_TIMEOUT_MS, () => req.destroy(new Error('Douyu request timeout')));
      req.on('error', reject);
      if (body != null) req.write(body);
      req.end();
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = lookupHeader(resp.headers, 'location');
      if (loc) {
        const nextUrl = new URL(loc, url).toString();
        const nextHost = new URL(nextUrl).hostname;
        const nextHeaders = isDouyuCookieHost(nextHost) ? reqHeaders : stripCrossHostAuthHeaders(reqHeaders);
        return douyuHttpRequest(nextUrl, { method: 'GET', headers: nextHeaders, body: null, hops: hops + 1 });
      }
    }
    return {
      ok: resp.ok,
      status: resp.status,
      text: resp.text,
      getHeader: (name) => lookupHeader(resp.headers, name),
    };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error('Douyu request timeout')), DOUYU_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body != null ? body : undefined,
      redirect: 'manual',
      signal: ac.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      try { await res.body?.cancel(); } catch {}
      if (loc) {
        const nextUrl = new URL(loc, url).toString();
        const nextHost = new URL(nextUrl).hostname;
        const nextHeaders = isDouyuCookieHost(nextHost) ? reqHeaders : stripCrossHostAuthHeaders(reqHeaders);
        return douyuHttpRequest(nextUrl, { method: 'GET', headers: nextHeaders, body: null, hops: hops + 1 });
      }
    }
    const text = await readLimitedResponseText(res, DOUYU_MAX_BODY_BYTES);
    return {
      ok: res.ok,
      status: res.status,
      text,
      getHeader: (name) => res.headers.get(name),
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractDouyuRawRoomKey(targetUrl) {
  try {
    const u = new URL(targetUrl);
    const qRid = (u.searchParams.get('rid') || '').trim();
    if (/^\d{1,12}$/.test(qRid)) return qRid;
    const segs = u.pathname.split('/').map((s) => s.trim()).filter(Boolean);
    if (segs.length === 0) return '';
    const first = segs[0].toLowerCase();
    if ((first === 'topic' || first === 'beta') && segs.length > 1) {
      const numSeg = segs.slice(1).find((s) => /^\d{1,12}$/.test(s));
      if (numSeg) return numSeg;
    }
    return segs[0].replace(/[^A-Za-z0-9._-]/g, '');
  } catch {
    return '';
  }
}

function extractDouyuRealRidFromHtml(html) {
  const s = String(html || '');
  if (!s) return null;
  const patterns = [
    /\$ROOM\.room_id\s*=\s*(\d{1,12})/,
    /\broom_id\s*=\s*(\d{1,12})/,
    /\broomID\s*:\s*(\d{1,12})/,
    /\\"room_id\\"\s*:\s*(\d{1,12})/,
    /\\"rid\\"\s*:\s*(\d{1,12})/,
    /"room_id"\s*:\s*(\d{1,12})/,
    /"rid"\s*:\s*(\d{1,12})/,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function computeDouyuAuth(enc, rid, ts) {
  let u = String(enc?.rand_str || '');
  const key = String(enc?.key || '');
  const rounds = Math.min(Math.max(Number(enc?.enc_time) || 0, 0), 100);
  for (let i = 0; i < rounds; i++) {
    u = md5(u + key);
  }
  return Number(enc?.is_special) === 1
    ? md5(u + key)
    : md5(u + key + String(rid) + String(ts));
}

function parseDouyuStartTime(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return null;
  const ms = Date.parse(`${s.replace(' ', 'T')}+08:00`);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.floor(ms / 1000);
}

async function fetchDouyuNative(targetUrl, { cookie = '', isAnon = true, fetchImpl = null } = {}) {
  const stealthUa = getStealthHeaders({
    isAnon,
    platform: 'ytdlp',
    referer: 'https://www.douyu.com/',
  })['User-Agent'];
  const ua = stealthUa || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const did = crypto.randomBytes(16).toString('hex');
  const cookieHeader = !isAnon && cookie ? { Cookie: cookie } : {};
  const offlineBase = {
    binMissing: false,
    isLive: false,
    id: null,
    title: null,
    uploader: null,
    viewerCount: null,
    coverUrl: null,
    startedAtUnix: null,
    extractor: 'DouyuNative',
    referer: 'https://www.douyu.com/',
    streams: null,
  };

  const rawKey = extractDouyuRawRoomKey(targetUrl);
  if (!rawKey) return offlineBase;

  let rid = null;
  let ridFetchErr = null;
  let sawHtmlPage = false;
  try {
    const desktopRes = await douyuHttpRequest(`https://www.douyu.com/${encodeURIComponent(rawKey)}`, {
      headers: { 'User-Agent': ua, ...cookieHeader },
      fetchImpl,
    });
    if (desktopRes.ok) {
      sawHtmlPage = true;
      rid = extractDouyuRealRidFromHtml(desktopRes.text);
    } else if (desktopRes.status && desktopRes.status !== 404) {
      ridFetchErr = new Error(`Douyu page HTTP ${desktopRes.status}`);
    }
  } catch (e) {
    ridFetchErr = e;
  }

  if (!rid) {
    try {
      const mobileRes = await douyuHttpRequest(`https://m.douyu.com/${encodeURIComponent(rawKey)}`, {
        headers: { 'User-Agent': ua, ...cookieHeader },
        fetchImpl,
      });
      if (mobileRes.ok) {
        sawHtmlPage = true;
        rid = extractDouyuRealRidFromHtml(mobileRes.text);
      } else if (!ridFetchErr && mobileRes.status && mobileRes.status !== 404) {
        ridFetchErr = new Error(`Douyu mobile page HTTP ${mobileRes.status}`);
      }
    } catch (e) {
      if (!ridFetchErr) ridFetchErr = e;
    }
  }

  if (!rid) {
    if (/^\d{1,12}$/.test(rawKey)) rid = rawKey;
    else if (ridFetchErr) throw ridFetchErr;
    else if (sawHtmlPage) throw new Error('Douyu room ID could not be extracted from page');
    else return offlineBase;
  }

  let title = null;
  let uploader = null;
  let coverUrl = null;
  let viewerCount = null;
  let startedAtUnix = null;

  try {
    const metaRes = await douyuHttpRequest(`https://open.douyucdn.cn/api/RoomApi/room/${encodeURIComponent(rid)}`, {
      headers: { 'User-Agent': ua },
      fetchImpl,
    });
    if (metaRes.ok && metaRes.text) {
      const roomJson = JSON.parse(metaRes.text);
      if (roomJson?.error === 0 && roomJson?.data) {
        const d = roomJson.data;
        title = d.room_name || null;
        uploader = d.owner_name || null;
        coverUrl = sanitizeSafeHttpsUrl(d.room_thumb);
        const onlineNum = Number(d.online);
        viewerCount = d.online != null && d.online !== '' && Number.isFinite(onlineNum) && onlineNum >= 0 ? onlineNum : null;
        startedAtUnix = parseDouyuStartTime(d.start_time);
        if (String(d.room_status) === '2') {
          return {
            ...offlineBase,
            id: rid,
            title,
            uploader,
            coverUrl,
          };
        }
      }
    }
  } catch {}

  const encRes = await douyuHttpRequest(`https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption?did=${encodeURIComponent(did)}`, {
    headers: {
      'User-Agent': ua,
      Referer: `https://www.douyu.com/${encodeURIComponent(rid)}`,
      ...cookieHeader,
    },
    fetchImpl,
  });
  if (!encRes.ok) {
    throw new Error(`Douyu encryption API HTTP ${encRes.status}`);
  }
  const dateHdr = encRes.getHeader('date');
  const parsedDate = dateHdr ? Math.floor(Date.parse(dateHdr) / 1000) : NaN;
  const ts = Number.isFinite(parsedDate) && parsedDate > 0 ? parsedDate : Math.floor(Date.now() / 1000);
  const encJson = JSON.parse(encRes.text || '{}');
  if (encJson?.error !== 0 || !encJson?.data?.enc_data || !encJson?.data?.key) {
    throw new Error(`Douyu encryption error: ${encJson?.msg || encJson?.error || 'invalid response'}`);
  }
  const auth = computeDouyuAuth(encJson.data, rid, ts);

  const formBody = new URLSearchParams({
    enc_data: encJson.data.enc_data,
    tt: String(ts),
    did,
    auth,
    cdn: '',
    rate: '0',
    hevc: '0',
    fa: '0',
    ive: '0',
    ver: 'Douyu_new',
  }).toString();

  const playRes = await douyuHttpRequest(`https://www.douyu.com/lapi/live/getH5PlayV1/${encodeURIComponent(rid)}`, {
    method: 'POST',
    headers: {
      'User-Agent': ua,
      Referer: `https://www.douyu.com/${encodeURIComponent(rid)}`,
      Origin: 'https://www.douyu.com',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...cookieHeader,
    },
    body: formBody,
    fetchImpl,
  });
  if (!playRes.ok) {
    throw new Error(`Douyu stream API HTTP ${playRes.status}`);
  }
  const playJson = JSON.parse(playRes.text || '{}');
  if (playJson?.error !== 0) {
    const errCode = String(playJson?.error ?? '');
    if (errCode === '-5' || errCode === '102' || errCode === '104' || errCode === '-1') {
      return {
        ...offlineBase,
        id: rid,
        title,
        uploader,
        coverUrl,
      };
    }
    throw new Error(`Douyu stream API error ${playJson?.error}: ${playJson?.msg || 'unknown'}`);
  }

  const rtmpUrl = String(playJson?.data?.rtmp_url || '').replace(/\/+$/, '');
  const rtmpLive = String(playJson?.data?.rtmp_live || '').replace(/^\/+/, '');
  const streamUrl = rtmpUrl && rtmpLive ? `${rtmpUrl}/${rtmpLive}` : '';

  let rateName = 'source';
  const multirates = Array.isArray(playJson?.data?.multirates) ? playJson.data.multirates : [];
  const selectedRate = multirates.find((m) => m && String(m.rate) === String(playJson?.data?.rate));
  if (selectedRate?.name) {
    rateName = String(selectedRate.name);
  }

  const streams = {
    hls: null,
    hlsByQuality: {},
    flv: {},
    cmaf: {},
    hevc: { hls: {}, flv: {}, cmaf: {} },
    qualities: [],
    hevcQualities: [],
  };

  if (streamUrl && isValidStreamUrl(streamUrl)) {
    if (/\.m3u8(\?|$)/i.test(streamUrl)) {
      streams.hls = streamUrl;
      streams.hlsByQuality.origin = streamUrl;
    } else {
      streams.flv.origin = streamUrl;
    }
    streams.qualities.push({ name: rateName, sdkKey: 'origin', level: 100 });
  }

  return {
    binMissing: false,
    isLive: hasStreamUrls(streams),
    id: rid,
    title,
    uploader,
    viewerCount,
    coverUrl,
    startedAtUnix,
    extractor: 'DouyuNative',
    referer: 'https://www.douyu.com/',
    streams,
  };
}

const MULTI_PART_TLDS = new Set([
  'co.kr', 'or.kr', 'ne.jp', 'co.jp', 'com.cn', 'net.cn', 'org.cn',
  'com.tw', 'co.uk', 'com.br', 'com.au', 'co.id',
]);

function deriveCookieDomain(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h) return '';
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return `.${h}`;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `.${parts.slice(-3).join('.')}`;
  }
  return `.${lastTwo}`;
}

function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s || s.length > 1024) return '';
  if (/[\x00-\x1f\x7f\s]/.test(s)) return '';
  if (s.startsWith('-')) return '';

  const schemeMatch = s.match(/^([a-z][a-z0-9+.-]*):/i);
  if (schemeMatch) {
    if (schemeMatch[1].toLowerCase() !== 'https') return '';
  } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/?#]|$)/i.test(s)) {
    s = `https://${s}`;
  } else {
    return '';
  }

  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password) return '';
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || !host.includes('.')) return '';
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) return '';
  if (isPrivateHostname(host)) return '';

  parsed.hash = '';
  return parsed.toString();
}

function expandBatch3Shortcut(prefix, rawTarget) {
  if (typeof rawTarget !== 'string') return '';
  const raw = rawTarget.trim();
  if (!raw || /[\x00-\x1f\x7f\s]/.test(raw) || raw.startsWith('-')) return '';
  if (/^https?:\/\//i.test(raw) || /^[a-z0-9.-]+\.[a-z]{2,}[/?#]/i.test(raw)) {
    return normalizeUsername(raw);
  }

  const clean = raw.replace(/^@/, '').replace(/^\/+|\/+$/g, '').trim();
  if (!clean) return '';
  const p = String(prefix || '').trim().toLowerCase();

  let candidate = '';
  if (p === 'x' || p === 'twitter') {
    candidate = `https://x.com/${encodeURIComponent(clean)}`;
  } else if (p === 'douyin') {
    candidate = `https://live.douyin.com/${encodeURIComponent(clean)}`;
  } else if (p === 'douyu') {
    candidate = `https://www.douyu.com/${encodeURIComponent(clean)}`;
  } else if (p === 'huya') {
    candidate = `https://www.huya.com/${encodeURIComponent(clean)}`;
  } else if (p === 'kwai' || p === 'kuaishou') {
    candidate = `https://live.kuaishou.com/u/${encodeURIComponent(clean)}`;
  } else if (p === 'pandatv' || p === 'pandalive') {
    candidate = `https://www.pandalive.co.kr/live/play/${encodeURIComponent(clean)}`;
  } else if (p === 'flextv') {
    candidate = `https://www.flextv.co.kr/channels/${encodeURIComponent(clean)}/live`;
  } else if (p === 'popkon' || p === 'popkontv') {
    candidate = `https://www.popkontv.com/live/view?castId=${encodeURIComponent(clean)}`;
  } else if (p === 'rplay') {
    candidate = `https://rplay.live/play/${encodeURIComponent(clean)}`;
  }
  return candidate ? normalizeUsername(candidate) : '';
}

function formatGenericCookie(raw) {
  return typeof raw === 'string' ? raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '';
}

let cachedStreamlinkPath;
function resolveStreamlink() {
  if (process.env.STREAMLINK_PATH) {
    const p = process.env.STREAMLINK_PATH.trim();
    return p && fs.existsSync(p) ? p : null;
  }
  const bin = process.platform === 'win32' ? 'streamlink.exe' : 'streamlink';
  const localBin = dataPath('bin', bin);
  if (fs.existsSync(localBin)) return localBin;
  const appBin = path.resolve(__dirname, '..', '..', 'bin', bin);
  if (appBin !== localBin && fs.existsSync(appBin)) return appBin;
  if (cachedStreamlinkPath !== undefined) return cachedStreamlinkPath;
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000 });
    cachedStreamlinkPath = bin;
  } catch {
    cachedStreamlinkPath = null;
  }
  return cachedStreamlinkPath;
}

function defaultYtDlpExec(bin, args) {
  return sharedDefaultYtDlpExec(bin, args, YTDLP_TIMEOUT_MS, 8 * 1024 * 1024);
}

function defaultStreamlinkExec(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: STREAMLINK_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(new Error(safeError(err)));
      resolve(stdout);
    });
  });
}

function mapHeightToQuality(height, fps) {
  const h = Number(height) || 0;
  const highFps = Number(fps) >= 50;
  if (h >= 2160) return { key: highFps ? 'uhd4k_60' : 'uhd4k', name: highFps ? '4K60' : '4K', level: highFps ? 220 : 210 };
  if (h >= 1440) return { key: highFps ? 'qhd_60' : 'qhd', name: highFps ? '1440p60' : '1440p', level: highFps ? 160 : 150 };
  if (h >= 1080) return { key: highFps ? 'uhd_60' : 'uhd', name: highFps ? '1080p60' : '1080p', level: highFps ? 120 : 100 };
  if (h >= 720) return { key: highFps ? 'hd_60' : 'hd', name: highFps ? '720p60' : '720p', level: highFps ? 75 : 65 };
  if (h >= 480) return { key: 'sd', name: '480p', level: 40 };
  if (h > 0) return { key: 'ld', name: `${h}p`, level: 20 };
  return { key: 'origin', name: 'source', level: 100 };
}

function sanitizeSafeHttpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('//')) s = `https:${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || isPrivateHostname(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function parseYtDlpInfoToStreams(info) {
  const hlsByQuality = {};
  const audioByQuality = {};
  const flv = {};
  const cmaf = {};
  const hevc = { hls: {}, flv: {}, cmaf: {} };
  const qualityMap = new Map();
  const hevcQualityMap = new Map();
  const muxedQualities = new Set();
  let hlsMaster = null;
  let hasRealHlsMaster = false;

  if (typeof info?.manifest_url === 'string' && isValidStreamUrl(info.manifest_url)) {
    if (/\.m3u8/i.test(info.manifest_url)) {
      hlsMaster = info.manifest_url;
      hasRealHlsMaster = true;
      hlsByQuality.origin = info.manifest_url;
      qualityMap.set('origin', { name: 'source', sdkKey: 'origin', level: 100 });
    } else if (/\.mpd/i.test(info.manifest_url)) {
      cmaf.origin = info.manifest_url;
      qualityMap.set('origin', { name: 'source', sdkKey: 'origin', level: 100 });
    }
  }

  let bestAudioUrl = null;
  if (Array.isArray(info?.formats)) {
    if (!hasRealHlsMaster) {
      const masterManifestFmt = info.formats
        .filter((f) => typeof f?.manifest_url === 'string' && /\.m3u8/i.test(f.manifest_url) && isValidStreamUrl(f.manifest_url))
        .sort((a, b) => {
          const vDiff = (b?.vcodec !== 'none' ? 1 : 0) - (a?.vcodec !== 'none' ? 1 : 0);
          if (vDiff !== 0) return vDiff;
          return (Number(b?.height) || 0) - (Number(a?.height) || 0);
        })[0];
      if (masterManifestFmt) {
        hlsMaster = masterManifestFmt.manifest_url;
        hasRealHlsMaster = true;
      }
    }

    const audioOnlyFormats = info.formats
      .filter((f) => f && f.vcodec === 'none' && f.acodec !== 'none' && typeof f.url === 'string' && isValidStreamUrl(f.url))
      .sort((a, b) => {
        const brDiff = (Number(b?.abr) || Number(b?.tbr) || 0) - (Number(a?.abr) || Number(a?.tbr) || 0);
        if (brDiff !== 0) return brDiff;
        const highDiff = (/\bhigh\b/i.test(String(b?.format_note || '')) ? 1 : 0) - (/\bhigh\b/i.test(String(a?.format_note || '')) ? 1 : 0);
        if (highDiff !== 0) return highDiff;
        return (Number(b?.format_id) || 0) - (Number(a?.format_id) || 0);
      });
    if (audioOnlyFormats.length > 0) {
      bestAudioUrl = audioOnlyFormats[0].url;
      audioByQuality.ao = bestAudioUrl;
    }

    const sorted = [...info.formats].sort((a, b) => {
      const hDiff = (Number(b?.height) || 0) - (Number(a?.height) || 0);
      if (hDiff !== 0) return hDiff;
      const bHasAudio = b?.acodec && b.acodec !== 'none' ? 1 : 0;
      const aHasAudio = a?.acodec && a.acodec !== 'none' ? 1 : 0;
      return bHasAudio - aHasAudio;
    });
    for (const f of sorted) {
      if (!f || typeof f.url !== 'string' || !isValidStreamUrl(f.url)) continue;
      if (
        f.vcodec === 'none' ||
        /^images?$/i.test(String(f.vcodec || '')) ||
        /^mhtml$/i.test(String(f.ext || '')) ||
        /storyboard/i.test(String(f.format_note || ''))
      ) {
        continue;
      }
      const isHevc = /^hev1|^hvc1|hevc|h265/i.test(String(f.vcodec || ''));
      const protoStr = `${f.protocol || ''} ${f.ext || ''} ${f.url}`;
      const q = mapHeightToQuality(f.height, f.fps);
      const hlsTarget = isHevc ? hevc.hls : hlsByQuality;
      const flvTarget = isHevc ? hevc.flv : flv;
      const cmafTarget = isHevc ? hevc.cmaf : cmaf;
      const qMapTarget = isHevc ? hevcQualityMap : qualityMap;
      const needsAudio = !f.acodec || f.acodec === 'none';

      if (/m3u8/i.test(protoStr)) {
        if (!hlsTarget[q.key]) {
          hlsTarget[q.key] = f.url;
          if (!isHevc && needsAudio && bestAudioUrl && !audioByQuality[q.key]) {
            audioByQuality[q.key] = bestAudioUrl;
          }
        }
        if (!isHevc && !hlsMaster) hlsMaster = f.url;
        if (!qMapTarget.has(q.key)) qMapTarget.set(q.key, { name: q.name, sdkKey: q.key, level: q.level });
      } else if (/flv/i.test(protoStr)) {
        if (!flvTarget[q.key]) {
          flvTarget[q.key] = f.url;
          if (!isHevc && needsAudio && bestAudioUrl && !audioByQuality[q.key]) {
            audioByQuality[q.key] = bestAudioUrl;
          }
        }
        if (!qMapTarget.has(q.key)) qMapTarget.set(q.key, { name: q.name, sdkKey: q.key, level: q.level });
      } else if (
        /mpd|dash/i.test(protoStr) ||
        /mp4|webm/i.test(String(f.ext || '')) ||
        /^https?$/i.test(String(f.protocol || ''))
      ) {
        if (!cmafTarget[q.key]) {
          cmafTarget[q.key] = f.url;
          if (needsAudio && bestAudioUrl && !audioByQuality[q.key]) {
            audioByQuality[q.key] = bestAudioUrl;
          } else if (!needsAudio) {
            muxedQualities.add(`${isHevc ? 'hevc:' : ''}cmaf:${q.key}`);
          }
        }
        if (!qMapTarget.has(q.key)) qMapTarget.set(q.key, { name: q.name, sdkKey: q.key, level: q.level });
      }
    }
  }

  const hasAny = Boolean(
    hlsMaster ||
    Object.keys(flv).length > 0 ||
    Object.keys(cmaf).length > 0 ||
    Object.keys(hevc.hls).length > 0 ||
    Object.keys(hevc.flv).length > 0 ||
    Object.keys(hevc.cmaf).length > 0,
  );
  if (!hasAny && typeof info?.url === 'string' && isValidStreamUrl(info.url)) {
    if (/\.flv(\?|$)/i.test(info.url) || /flv/i.test(String(info.ext || ''))) {
      flv.origin = info.url;
      qualityMap.set('origin', { name: 'source', sdkKey: 'origin', level: 100 });
    } else if (/\.mpd(\?|$)/i.test(info.url) || /mp4|webm/i.test(String(info.ext || ''))) {
      cmaf.origin = info.url;
      qualityMap.set('origin', { name: 'source', sdkKey: 'origin', level: 100 });
    } else {
      hlsMaster = info.url;
      hlsByQuality.origin = info.url;
      qualityMap.set('origin', { name: 'source', sdkKey: 'origin', level: 100 });
    }
  }

  const hls = (hasRealHlsMaster && hlsMaster)
    ? hlsMaster
    : (hlsByQuality.origin || hlsByQuality.uhd4k_60 || hlsByQuality.uhd4k || hlsByQuality.uhd_60 || hlsByQuality.uhd || hlsMaster || Object.values(hlsByQuality)[0] || null);
  const qualities = [...qualityMap.values()].sort((a, b) => (b.level || 0) - (a.level || 0));
  const hevcQualities = [...hevcQualityMap.values()].sort((a, b) => (b.level || 0) - (a.level || 0));

  const streamsOut = {
    hls,
    hlsByQuality,
    audioByQuality,
    flv,
    cmaf,
    hevc,
    qualities,
    hevcQualities,
  };
  if (muxedQualities.size > 0) muxedQualitiesByStreams.set(streamsOut, muxedQualities);
  return streamsOut;
}

async function fetchViaYtDlp(targetUrl, { ytDlpExec, cookie = '', isAnon = true, videoPassword = '', extractorArgs = '', allowVod } = {}) {
  const normUrl = normalizeUsername(targetUrl);
  if (!normUrl) return null;

  const runner = typeof ytDlpExec === 'function' ? ytDlpExec : defaultYtDlpExec;
  const bin = typeof ytDlpExec === 'function' ? 'yt-dlp' : resolveYtDlp();
  if (!bin) return { binMissing: true };

  const parsedTarget = new URL(normUrl);
  const cookieDomain = deriveCookieDomain(parsedTarget.hostname);
  const useAnon = Boolean(isAnon);

  const runWithCookies = (cookieFile) => {
    const args = [
      ...buildYtDlpBaseArgs({
        isAnon: useAnon,
        cookieFile,
        platform: 'ytdlp',
        videoPassword,
        extractorArgs,
      }),
      '-j',
      '--',
      normUrl,
    ];
    return runner(bin, args);
  };

  const stdout = !useAnon && cookie && cookieDomain
    ? await withTempCookieFile(cookie, cookieDomain, runWithCookies)
    : await runWithCookies(null);

  const firstLine = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) || '{}';
  const info = JSON.parse(firstLine);
  const streams = parseYtDlpInfoToStreams(info);
  const httpHeaders = sanitizeHttpHeaders(info?.http_headers);
  const isActuallyLive = Boolean(info.is_live === true || info.live_status === 'is_live');
  const vodAllowed = allowVod !== undefined ? Boolean(allowVod) : getSettings().ytdlpAllowVod !== false;
  const durationNum = Number(info.duration);
  const durationSec = Number.isFinite(durationNum) && durationNum > 0 ? Math.round(durationNum) : null;
  const hasVodMedia = Boolean(
    hasStreamUrls(streams) ||
    (info.id && (durationSec !== null || (typeof info.url === 'string' && isValidStreamUrl(info.url)))),
  );
  const isVod = !isActuallyLive && vodAllowed && hasVodMedia;
  const liveFlag = Boolean((isActuallyLive && hasStreamUrls(streams)) || isVod);
  const rawReferer = info?.http_headers?.Referer || info?.http_headers?.referer || '';
  const referer = httpHeaders.Referer || sanitizeSafeHttpsUrl(rawReferer) || `${parsedTarget.origin}/`;
  const rawTs = info.release_timestamp ?? info.timestamp;
  const startedAtUnix = rawTs != null && rawTs !== '' && Number.isFinite(Number(rawTs)) && Number(rawTs) > 0
    ? Math.floor(Number(rawTs))
    : null;
  const rawViewers = info.concurrent_view_count;
  const viewerCount = rawViewers != null && rawViewers !== '' && Number.isFinite(Number(rawViewers))
    ? Number(rawViewers)
    : null;

  const subSet = new Set();
  for (const map of [info?.subtitles, info?.automatic_captions]) {
    if (map && typeof map === 'object') {
      for (const lang of Object.keys(map)) {
        if (lang && subSet.size < 20) subSet.add(String(lang));
      }
    }
  }
  const subtitleLangs = [...subSet];
  const hasLiveChatReplay = subtitleLangs.includes('live_chat');

  return {
    binMissing: false,
    isLive: liveFlag,
    isVod,
    durationSec,
    hasLiveChatReplay,
    subtitleLangs,
    httpHeaders,
    id: info.id ? String(info.id) : null,
    title: info.title || null,
    uploader: info.uploader || info.channel || info.uploader_id || null,
    viewerCount,
    coverUrl: sanitizeSafeHttpsUrl(info.thumbnail),
    startedAtUnix,
    extractor: info.extractor_key || info.extractor || null,
    referer,
    streams,
  };
}

async function fetchViaStreamlink(targetUrl, { streamlinkExec, isAnon = true } = {}) {
  // Never pass secret cookies via Streamlink CLI arguments.
  if (!isAnon) return null;
  const normUrl = normalizeUsername(targetUrl);
  if (!normUrl) return null;

  const runner = typeof streamlinkExec === 'function' ? streamlinkExec : defaultStreamlinkExec;
  const bin = typeof streamlinkExec === 'function' ? 'streamlink' : resolveStreamlink();
  if (!bin) return { binMissing: true };

  const args = ['--stream-url', ...getStealthStreamlinkArgs(true)];
  const proxyUrl = getActiveProxyUrl();
  if (proxyUrl) args.push('--http-proxy', proxyUrl);
  args.push('--', normUrl, 'best');

  const stdout = await runner(bin, args);
  const streamUrl = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || '';
  if (!isValidStreamUrl(streamUrl)) return { binMissing: false, isLive: false, streams: null };

  const isFlv = /\.flv(\?|$)/i.test(streamUrl);
  const streams = {
    hls: isFlv ? null : streamUrl,
    hlsByQuality: isFlv ? {} : { origin: streamUrl },
    flv: isFlv ? { origin: streamUrl } : {},
    cmaf: {},
    hevc: { hls: {}, flv: {}, cmaf: {} },
    qualities: [{ name: 'source', sdkKey: 'origin', level: 100 }],
    hevcQualities: [],
  };

  return {
    binMissing: false,
    isLive: true,
    referer: `${new URL(normUrl).origin}/`,
    extractor: 'Streamlink',
    streams,
  };
}

const cache = createProviderCache({
  ttlMs: API_CACHE_TTL_MS,
  normalizeKey: normalizeUsername,
});

function invalidateCache(username) {
  cache.invalidate(username);
}

async function fetchLiveStatus(rawTarget, { noCache = false, ytDlpExec, streamlinkExec, fetchImpl, accountId = null, forceAnon = false, videoPassword = '', extractorArgs = '', allowVod } = {}) {
  const targetUrl = normalizeUsername(rawTarget);
  if (!targetUrl) throw new Error('invalid ytdlp stream URL');

  const anon = shouldUseAnonymous('ytdlp', { accountId, forceAnon });
  const cacheKey = `${anon ? 'a' : (accountId ? `u:${accountId}` : 'u')}:${targetUrl}`;
  const hasSecretOrCustom = Boolean(sanitizeVideoPassword(videoPassword) || extractorArgs);

  const run = async () => {
    if (!getProxyAgent() && !ytDlpExec && !streamlinkExec && !fetchImpl) {
      await assertPublicDns(new URL(targetUrl).hostname);
    }

    const rawCred = anon
      ? ''
      : (accountId ? accounts.getCredentialsById(accountId, 'ytdlp')?.sessionId : accounts.getActivePlatformCredential('ytdlp'));
    const cookie = formatGenericCookie(rawCred);
    const effectiveAnon = anon || !cookie;

    let result = null;
    let primaryErr = null;
    let ytDlpMissing = false;

    if (isDouyuUrl(targetUrl) && !ytDlpExec && !streamlinkExec) {
      try {
        result = await fetchDouyuNative(targetUrl, {
          cookie,
          isAnon: effectiveAnon,
          fetchImpl,
        });
      } catch (e) {
        primaryErr = e;
      }
    }

    if (!result && !fetchImpl) {
      try {
        const ytd = await fetchViaYtDlp(targetUrl, {
          ytDlpExec,
          cookie,
          isAnon: anon,
          videoPassword,
          extractorArgs,
          allowVod,
        });
        if (ytd?.binMissing) {
          ytDlpMissing = true;
        } else {
          result = ytd;
          primaryErr = null;
        }
      } catch (e) {
        primaryErr = e;
      }

      if ((!result || !result.isLive) && (ytDlpMissing || primaryErr || streamlinkExec) && effectiveAnon) {
        try {
          const sl = await fetchViaStreamlink(targetUrl, { streamlinkExec, isAnon: effectiveAnon });
          if (sl && !sl.binMissing && sl.isLive) {
            result = { ...(result || {}), ...sl };
            primaryErr = null;
          } else if (ytDlpMissing && sl?.binMissing) {
            throw new Error('yt-dlp is not installed on the server (set YTDLP_PATH or install yt-dlp)');
          }
        } catch (e) {
          if (ytDlpMissing && !primaryErr) primaryErr = e;
        }
      } else if (ytDlpMissing) {
        throw new Error('yt-dlp is not installed on the server (set YTDLP_PATH or install yt-dlp)');
      }
    }

    if (!result && primaryErr) {
      throw primaryErr;
    }

    const parsedTarget = new URL(targetUrl);
    return {
      username: targetUrl,
      authenticated: !anon && Boolean(cookie),
      stealth: anon || !cookie,
      isLive: Boolean(result?.isLive),
      isVod: Boolean(result?.isVod),
      durationSec: result?.durationSec ?? null,
      hasLiveChatReplay: Boolean(result?.hasLiveChatReplay),
      subtitleLangs: Array.isArray(result?.subtitleLangs) ? result.subtitleLangs : [],
      httpHeaders: result?.httpHeaders || {},
      roomId: result?.id || null,
      title: result?.title || null,
      coverUrl: result?.coverUrl || null,
      uploader: result?.uploader || parsedTarget.hostname,
      viewerCount: result?.viewerCount ?? null,
      startedAtUnix: result?.startedAtUnix ?? null,
      extractor: result?.extractor || null,
      referer: result?.referer || `${parsedTarget.origin}/`,
      streams: result?.streams || null,
    };
  };

  return cache.getOrFetch(cacheKey, run, {
    noCache: noCache || Boolean(ytDlpExec) || Boolean(streamlinkExec) || Boolean(fetchImpl) || hasSecretOrCustom,
  });
}

function extractStreamUrls(data) {
  if (!data?.streams) {
    return {
      hls: null,
      hlsByQuality: {},
      audioByQuality: {},
      flv: {},
      cmaf: {},
      hevc: { hls: {}, flv: {}, cmaf: {} },
      qualities: [],
      hevcQualities: [],
    };
  }
  return data.streams;
}

function pickPreferredStream(streams) {
  if (!streams) return null;
  const priority = ['uhd4k_60', 'uhd4k', 'qhd_60', 'qhd', 'origin', 'uhd_60', 'uhd', 'hd_60', 'hd', 'sd', 'ld', 'md'];
  const muxedSet = muxedQualitiesByStreams.get(streams);
  const withAudio = (muxKey, q, obj) => {
    if (muxedSet?.has(muxKey)) return obj;
    const audioUrl = streams.audioByQuality?.[q] || streams.audioByQuality?.ao;
    return audioUrl ? { ...obj, audioUrl } : obj;
  };
  const withExactAudio = (q, obj) => {
    const audioUrl = streams.audioByQuality?.[q];
    return audioUrl ? { ...obj, audioUrl } : obj;
  };
  for (const q of priority) {
    if (streams.hlsByQuality?.[q]) {
      return withExactAudio(q, { url: streams.hlsByQuality[q], kind: 'hls', quality: q });
    }
  }
  if (streams.hls) return { url: streams.hls, kind: 'hls', quality: 'origin' };
  const hlsEntries = Object.entries(streams.hlsByQuality || {});
  if (hlsEntries.length) {
    const [q, url] = hlsEntries[0];
    return withExactAudio(q, { url, kind: 'hls', quality: q });
  }
  for (const q of priority) {
    if (streams.flv?.[q]) {
      return withExactAudio(q, { url: streams.flv[q], kind: 'flv', quality: q });
    }
  }
  const flvEntries = Object.entries(streams.flv || {});
  if (flvEntries.length) {
    const [q, url] = flvEntries[0];
    return withExactAudio(q, { url, kind: 'flv', quality: q });
  }
  for (const q of priority) {
    if (streams.cmaf?.[q]) {
      return withAudio(`cmaf:${q}`, q, { url: streams.cmaf[q], kind: 'cmaf', quality: q });
    }
  }
  const cmafEntries = Object.entries(streams.cmaf || {});
  if (cmafEntries.length) {
    const [q, url] = cmafEntries[0];
    return withAudio(`cmaf:${q}`, q, { url, kind: 'cmaf', quality: q });
  }
  for (const q of priority) {
    if (streams.hevc?.hls?.[q]) return { url: streams.hevc.hls[q], kind: 'hls', quality: `hevc:${q}` };
    if (streams.hevc?.flv?.[q]) return { url: streams.hevc.flv[q], kind: 'flv', quality: `hevc:${q}` };
    if (streams.hevc?.cmaf?.[q]) return withAudio(`hevc:cmaf:${q}`, q, { url: streams.hevc.cmaf[q], kind: 'cmaf', quality: `hevc:${q}` });
  }
  return null;
}

function buildSummary(username, data, streams) {
  const fallbackAuthed = !isPlatformStealth('ytdlp') && !!accounts.getActivePlatformCredential('ytdlp');
  const authenticated = typeof data?.authenticated === 'boolean' ? data.authenticated : fallbackAuthed;
  const stealth = typeof data?.stealth === 'boolean' ? data.stealth : !authenticated;
  let hostLabel = username;
  try {
    const u = new URL(username);
    hostLabel = `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {}

  return {
    platform: 'ytdlp',
    username,
    live: isLive(data),
    isVod: Boolean(data?.isVod),
    durationSec: data?.durationSec ?? null,
    hasLiveChatReplay: Boolean(data?.hasLiveChatReplay),
    subtitleLangs: Array.isArray(data?.subtitleLangs) ? data.subtitleLangs : [],
    authenticated,
    stealth,
    roomId: data?.roomId || null,
    liveRoomMode: data?.extractor || null,
    title: data?.title || null,
    coverUrl: data?.coverUrl || null,
    startedAtUnix: data?.startedAtUnix ?? null,
    viewerCount: data?.viewerCount ?? null,
    totalEntered: null,
    referer: data?.referer || undefined,
    owner: {
      nickname: data?.uploader || hostLabel,
      uniqueId: hostLabel,
      verified: false,
      followers: null,
      avatarThumb: undefined,
    },
    streams: streams
      ? {
          hls: streams.hls,
          hlsByQuality: streams.hlsByQuality,
          audioByQuality: streams.audioByQuality || {},
          flv: streams.flv || {},
          cmaf: streams.cmaf || {},
          qualities: streams.qualities || [],
          hevc: streams.hevc || { hls: {}, flv: {}, cmaf: {} },
          hevcQualities: streams.hevcQualities || [],
        }
      : undefined,
  };
}

module.exports = {
  id: 'ytdlp',
  label: 'Generic (yt-dlp)',
  referer: '',
  aliases: ['generic', 'streamlink'],
  shortcutAliases: [
    'x', 'twitter', 'douyin', 'douyu', 'huya', 'kwai', 'kuaishou',
    'pandatv', 'pandalive', 'flextv', 'popkon', 'popkontv', 'rplay',
  ],
  expandShortcut: expandBatch3Shortcut,
  hosts: [
    'x.com', 'twitter.com', 'douyin.com', 'douyu.com', 'huya.com',
    'kwai.com', 'kuaishou.com', 'pandalive.co.kr', 'flextv.co.kr',
    'popkontv.com', 'rplay.live',
  ],
  capabilities: { chat: false },
  normalizeUsername,
  expandBatch3Shortcut,
  deriveCookieDomain,
  formatGenericCookie,
  parseYtDlpInfoToStreams,
  fetchViaYtDlp,
  fetchViaStreamlink,
  fetchDouyuNative,
  computeDouyuAuth,
  extractDouyuRealRidFromHtml,
  fetchLiveStatus,
  isLive,
  extractStreamUrls,
  pickPreferredStream,
  hasStreamUrls,
  buildSummary,
  invalidateCache,
};
