// lib/recorder/parsers.js — Pure FFmpeg / yt-dlp stderr/progress parsers, target URL builders, and retry/stall helpers.

const path = require('path');
const { normalizePlatform } = require('../providers');
const { buildYtDlpBaseArgs } = require('../ytdlp-runtime');

const RETRY_DELAYS_MS = [5000, 10000, 20000, 30000, 30000];

// Stalled stream watchdog: detect frozen ffmpeg processes whose outTime and file size stop advancing.
function isJobStalled(job, now, timeoutMs, currentBytes) {
  if (!job || job.exited || job.manualStop || job.rollover || job.stalled) return false;
  if (!timeoutMs || timeoutMs <= 0) return false;
  if (typeof currentBytes === 'number' && currentBytes > (job.lastBytes || 0)) {
    job.lastBytes = currentBytes;
    job.lastProgressAt = now;
    return false;
  }
  return now - (job.lastProgressAt || job.startedAt) >= timeoutMs;
}

function parseStatsLine(line) {
  const timeM = line.match(/time=(\d{2,}:\d{2}:\d{2}(?:\.\d+)?)/);
  const bitrateM = line.match(/bitrate=\s*([^\s]+)/);
  const speedM = line.match(/speed=\s*([^\s]+)/);
  const fpsM = line.match(/fps=\s*([\d.]+)/);
  if (!timeM && !bitrateM && !speedM) return null;
  return {
    outTime: timeM ? timeM[1].split('.')[0] : null,
    bitrate: bitrateM && bitrateM[1] !== 'N/A' ? bitrateM[1] : null,
    speed: speedM && speedM[1] !== 'N/A' ? speedM[1] : null,
    fps: fpsM ? Number(fpsM[1]) : null,
  };
}

function isStatsOrSummaryLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return true;
  if (/^(?:frame|size)=\s*\d/i.test(trimmed)) return true;
  if (/^(?:\[[^\]]+\]\s*)?video:\d+/i.test(trimmed)) return true;
  if (/muxing overhead:/i.test(trimmed)) return true;
  return false;
}

/**
 * Buffer FFmpeg stderr chunks into complete CR/LF-delimited lines so
 * single-line progress updates split across pipe reads are not misclassified as errors.
 */
function createStderrParser({ onStats, onErrorLine } = {}) {
  let buf = '';
  const handleLine = (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const stats = parseStatsLine(trimmed);
    if (stats) {
      onStats?.(stats);
    } else if (!isStatsOrSummaryLine(trimmed)) {
      onErrorLine?.(trimmed);
    }
  };
  return {
    push(chunk) {
      if (chunk == null) return;
      buf += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let start = 0;
      for (let i = 0; i < buf.length; i++) {
        const ch = buf.charCodeAt(i);
        if (ch === 10 || ch === 13) {
          handleLine(buf.slice(start, i));
          start = i + 1;
        }
      }
      buf = start > 0 ? buf.slice(start) : buf;
      if (buf.length > 8192) buf = buf.slice(-4096);
    },
    flush() {
      if (!buf) return;
      const rem = buf;
      buf = '';
      handleLine(rem);
    },
  };
}

function buildCanonicalTargetUrl(platform, username) {
  const plat = normalizePlatform(platform);
  const u = String(username || '').trim();
  if (!u) return '';
  if (plat === 'ytdlp') return u;
  if (plat === 'youtube') {
    const vidM = u.match(/^v_([A-Za-z0-9_-]{11})$/);
    if (vidM) return `https://www.youtube.com/watch?v=${encodeURIComponent(vidM[1])}`;
    if (/^UC[A-Za-z0-9_-]{22}$/.test(u)) return `https://www.youtube.com/channel/${encodeURIComponent(u)}/live`;
    return `https://www.youtube.com/@${encodeURIComponent(u)}/live`;
  }
  if (plat === 'twitch') return `https://www.twitch.tv/${encodeURIComponent(u)}`;
  if (plat === 'kick') return `https://kick.com/${encodeURIComponent(u)}`;
  if (plat === 'soop') {
    return u.startsWith('kr_')
      ? `https://play.sooplive.co.kr/${encodeURIComponent(u.slice(3))}`
      : `https://www.sooplive.com/${encodeURIComponent(u)}`;
  }
  if (plat === 'chzzk') return `https://chzzk.naver.com/live/${encodeURIComponent(u)}`;
  if (plat === 'bilibili') return `https://live.bilibili.com/${encodeURIComponent(u)}`;
  if (plat === 'twitcast') return `https://twitcasting.tv/${encodeURIComponent(u)}`;
  if (plat === 'rumble') {
    if (/^v_(v[A-Za-z0-9]{4,16})$/.test(u)) return `https://rumble.com/${encodeURIComponent(u.slice(2))}.html`;
    if (u.startsWith('u_')) return `https://rumble.com/user/${encodeURIComponent(u.slice(2))}/live`;
    return `https://rumble.com/c/${encodeURIComponent(u)}/live`;
  }
  if (plat === '17live') return `https://17.live/en/live/${encodeURIComponent(u)}`;
  if (plat === 'younow') return `https://www.younow.com/${encodeURIComponent(u)}`;
  if (plat === 'mixch') return `https://mixch.tv/u/${encodeURIComponent(u)}/live`;
  if (plat === 'rutube') {
    if (u.startsWith('v_')) return `https://rutube.ru/video/${encodeURIComponent(u.slice(2))}/`;
    if (u.startsWith('c_')) return `https://rutube.ru/channel/${encodeURIComponent(u.slice(2))}/`;
    if (u.startsWith('u_')) return `https://rutube.ru/u/${encodeURIComponent(u.slice(2))}/`;
    return `https://rutube.ru/u/${encodeURIComponent(u)}/`;
  }
  return `https://www.tiktok.com/@${encodeURIComponent(u)}/live`;
}

function resolveYtDlpFormatSelector(quality, audioOnly) {
  if (audioOnly || quality === 'ao') return 'bestaudio[ext=m4a]/bestaudio/best';
  const q = String(quality || '').replace(/^hevc:/i, '').toLowerCase();
  if (q === 'uhd4k' || q === 'uhd4k_60') return 'bestvideo[height<=2160]+bestaudio/best[height<=2160]/best';
  if (q === 'qhd' || q === 'qhd_60') return 'bestvideo[height<=1440]+bestaudio/best[height<=1440]/best';
  if (q === 'uhd' || q === 'uhd_60') return 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';
  if (q === 'hd' || q === 'hd_60') return 'bestvideo[height<=720]+bestaudio/best[height<=720]/best';
  if (q === 'sd') return 'bestvideo[height<=480]+bestaudio/best[height<=480]/best';
  if (q === 'ld') return 'bestvideo[height<=360]+bestaudio/best[height<=360]/best';
  return 'bestvideo+bestaudio/best';
}

function buildYtDlpRecordArgs({
  targetUrl,
  outFile,
  ffmpegPath = '',
  quality = null,
  audioOnly = false,
  liveFromStart = false,
  downloadSubtitles = false,
  downloadLiveChat = false,
  videoPassword = '',
  extractorArgs = '',
  isAnon = true,
  cookieFile = null,
  platform = 'ytdlp',
} = {}) {
  const args = buildYtDlpBaseArgs({
    isAnon,
    cookieFile,
    platform,
    videoPassword,
    extractorArgs,
  });

  if (ffmpegPath) {
    const loc = path.isAbsolute(ffmpegPath) ? path.dirname(ffmpegPath) : ffmpegPath;
    args.push('--ffmpeg-location', loc);
  }
  args.push('--newline', '--progress', '--merge-output-format', 'mp4', '--remux-video', 'mp4');
  args.push('-f', resolveYtDlpFormatSelector(quality, audioOnly));

  if (liveFromStart) {
    args.push('--live-from-start');
  }
  if (downloadSubtitles || downloadLiveChat) {
    const subLangs = [];
    if (downloadLiveChat) subLangs.push('live_chat');
    if (downloadSubtitles) subLangs.push('th', 'en');
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', subLangs.join(','));
  }

  args.push('-o', outFile, '--', targetUrl);
  return args;
}

function createYtDlpProgressParser({ onStats, onErrorLine } = {}) {
  let buf = '';
  const handleLine = (raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[download]')) {
      const pctM = trimmed.match(/\b(\d{1,3}(?:\.\d+)?)%/);
      const speedM = trimmed.match(/\bat\s+([^\s]+(?:\/s|iB\/s|B\/s))/i);
      const timeM = trimmed.match(/\b(\d{2,}:\d{2}:\d{2})\b/);
      const outTime = timeM ? timeM[1] : (pctM ? `${pctM[1]}%` : 'downloading');
      onStats?.({
        outTime,
        bitrate: speedM ? speedM[1] : null,
        speed: pctM ? `${pctM[1]}%` : null,
        fps: null,
      });
      return;
    }
    const ffStats = parseStatsLine(trimmed);
    if (ffStats) {
      onStats?.(ffStats);
      return;
    }
    if (/^\[(?:Merger|VideoRemuxer|ExtractAudio|Fixup\w+)\]/i.test(trimmed)) {
      onStats?.({ outTime: 'processing', bitrate: null, speed: null, fps: null });
      return;
    }
    if (/^ERROR:/i.test(trimmed)) {
      onErrorLine?.(trimmed);
      return;
    }
    if (!/^\[(?:info|youtube|Metadata|Subtitles|[A-Za-z0-9_]+)\]/i.test(trimmed)) {
      onErrorLine?.(trimmed);
    }
  };
  return {
    push(chunk) {
      if (chunk == null) return;
      buf += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let start = 0;
      for (let i = 0; i < buf.length; i++) {
        const ch = buf.charCodeAt(i);
        if (ch === 10 || ch === 13) {
          handleLine(buf.slice(start, i));
          start = i + 1;
        }
      }
      buf = start > 0 ? buf.slice(start) : buf;
      if (buf.length > 8192) buf = buf.slice(-4096);
    },
    flush() {
      if (!buf) return;
      const rem = buf;
      buf = '';
      handleLine(rem);
    },
  };
}

function shouldExposeStderrOnExit({ code, manualStop, errMsg }) {
  return Boolean(errMsg) || (code !== 0 && !manualStop);
}

function getNextRetryAttempt({ manualStop, rollover, autoRetryRecord, ranMs, retryCount }) {
  if (manualStop || rollover || !autoRetryRecord) return null;
  const attempt = ranMs >= 60_000 ? 0 : (Number(retryCount) || 0);
  return attempt < RETRY_DELAYS_MS.length ? attempt : null;
}

function parseHmsToSec(hms) {
  if (typeof hms !== 'string') return null;
  const m = hms.trim().match(/^(\d+):(\d{2}):(\d{2})(?:\.\d+)?$/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

module.exports = {
  RETRY_DELAYS_MS,
  isJobStalled,
  parseStatsLine,
  isStatsOrSummaryLine,
  createStderrParser,
  buildCanonicalTargetUrl,
  resolveYtDlpFormatSelector,
  buildYtDlpRecordArgs,
  createYtDlpProgressParser,
  shouldExposeStderrOnExit,
  getNextRetryAttempt,
  parseHmsToSec,
};
