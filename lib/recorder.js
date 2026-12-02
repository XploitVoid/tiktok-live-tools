// lib/recorder.js — Recording job management.
// Manages ffmpeg recording processes, live stats, disk guard, segment rollover,
// auto-retry on network drops, and post-recording media metadata/retention.

const { EventEmitter } = require('node:events');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { getProvider, normalizePlatform, sessionKey } = require('./providers');
const { resolveFfmpeg, isFfmpegAvailable, buildRecordArgs } = require('./ffmpeg');
const { isYouTubeLiveAdaptiveUrl } = require('./transcode');
const { startYouTubeAdaptivePump } = require('./youtube-live-pump');
const accounts = require('./accounts');
const { shouldUseAnonymous, assertStealthTransportAllowed } = require('./stealth');
const { extractVideoIdFromAdaptiveUrl, refreshAdaptiveUrls } = require('./providers/youtube');
const { deriveCookieDomain, formatGenericCookie } = require('./providers/ytdlp');
const { resolveYtDlp, convertYtDlpLiveChatJsonToEvents, sanitizeVideoPassword } = require('./ytdlp-runtime');
const chat = require('./chat');
const { timestamp, safeFilename, safeChannelSlug, isValidStreamUrl, assertPublicDns, safeError, sanitizeAudioBitrate, renderRecordingFilename, atomicWriteFileSync, createTempNetscapeCookieFile, RESERVED_RECORDING_SUBDIRS } = require('./utils');
const { analyzeRecordingAsync } = require('./highlights');
const realtimeHl = require('./realtime-highlights');
const { getSettings, parseEnvBoolFlag } = require('./settings');
const { getProxyAgent, getFfmpegProxyEnv } = require('./proxy-config');
const { notifyEvent } = require('./notifications');
const db = require('./db');
const {
  getRecordingsDir,
  getDiskStatus,
  invalidateDirBytesCache,
  enforceRetention,
  ensureThumbnailAndMeta,
  remuxFaststart,
  remuxTsToMp4,
  mergeRecordingParts,
} = require('./storage');
const {
  RETRY_DELAYS_MS,
  isJobStalled,
  createStderrParser,
  buildCanonicalTargetUrl,
  buildYtDlpRecordArgs,
  createYtDlpProgressParser,
  shouldExposeStderrOnExit,
  getNextRetryAttempt,
} = require('./recorder/parsers');
const {
  createLiveClipManager,
  shutdownLiveClipProcs,
} = require('./recorder/clip');

const MAX_CONCURRENT_JOBS = 10;
const FINISHED_JOB_TTL = 60 * 60 * 1000; // keep exited jobs for 1 hour
const CRITICAL_FREE_BYTES = 512 * 1024 * 1024; // 512 MB hard stop floor

const recorderEvents = new EventEmitter();
recorderEvents.setMaxListeners(100);

// id -> { id, username, quality, kind, file, startedAt, proc, stats, ... }
const jobs = new Map();
const pendingRetries = new Map(); // username -> timeoutId
const postProcessingFiles = new Set(); // files currently running remux/meta/highlights
const postProcessingPromises = new Map(); // file -> Promise
const mergedSessionKeys = new Set();
let nextId = 1;
let lastStatsEmit = 0;
let shuttingDown = false;

const { cutLiveClipFromFile, cutLiveClip } = createLiveClipManager({
  jobs,
  onClipSaved: () => recorderEvents.emit('recordings'),
});

function emitJobs(force = false) {
  const now = Date.now();
  if (!force && now - lastStatsEmit < 1000) return;
  lastStatsEmit = now;
  recorderEvents.emit('jobs', getJobsList());
}

// Periodically purge long-finished jobs to prevent memory leak.
setInterval(() => {
  const cutoff = Date.now() - FINISHED_JOB_TTL;
  for (const [id, j] of jobs) {
    if (j.exited && j.exitedAt && j.exitedAt < cutoff) jobs.delete(id);
  }
}, 10 * 60 * 1000).unref();

function safeWriteQuit(proc) {
  try {
    if (proc?.stdin && !proc.stdin.destroyed && !proc.stdin.writableEnded) {
      proc.stdin.write('q');
      proc.stdin.end();
    }
  } catch {}
}

function stopJobProcess(job) {
  if (!job?.proc) return;
  if (job.engine === 'ytdlp') {
    try {
      if (!job.proc.kill('SIGINT')) job.proc.kill();
    } catch {
      try { job.proc.kill(); } catch {}
    }
    return;
  }
  safeWriteQuit(job.proc);
}

function gracefulStopJob(job, killAfterMs = 6000) {
  if (!job || job.exited || job.stopping) return;
  job.stopping = true;
  stopJobProcess(job);
  const killTimer = setTimeout(() => {
    if (!job.exited) {
      try { job.proc.kill('SIGKILL'); } catch {}
    }
  }, killAfterMs);
  killTimer.unref();
}

// Periodic disk space safety check while recordings are active.
setInterval(() => {
  if (countActiveJobs() === 0) return;
  const disk = getDiskStatus();
  if (disk.freeBytes !== null && disk.freeBytes < CRITICAL_FREE_BYTES) {
    console.error('[recorder] CRITICAL: less than 512 MB disk space left — stopping active recordings!');
    notifyEvent('disk_low', { error: 'Less than 512 MB disk space left — active recordings stopped' }).catch(() => {});
    for (const j of jobs.values()) {
      if (!j.exited && !j.stopping) {
        j.manualStop = true;
        j.lastErr = 'Stopped: disk space critically low (<512 MB)';
        gracefulStopJob(j, 5000);
      }
    }
  }
}, 20_000).unref();

setInterval(() => {
  const { stalledTimeoutSec } = getSettings();
  const timeoutMs = (Number(stalledTimeoutSec) || 0) * 1000;
  if (timeoutMs <= 0) return;
  const now = Date.now();
  for (const j of jobs.values()) {
    if (j.exited || j.manualStop || j.rollover || j.stalled) continue;
    let size = null;
    const targetPath = j.captureFile || j.file;
    try { size = fs.statSync(targetPath).size; } catch {}
    if (j.engine === 'ytdlp') {
      let partBytes = 0;
      try {
        partBytes += fs.statSync(`${targetPath}.part`).size;
      } catch {}
      try {
        const dir = path.dirname(targetPath);
        const stem = path.basename(targetPath, path.extname(targetPath));
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.startsWith(stem) && entry.name.endsWith('.part')) {
            const pFull = path.join(dir, entry.name);
            if (pFull !== `${targetPath}.part`) {
              try { partBytes += fs.statSync(pFull).size; } catch {}
            }
          }
        }
      } catch {}
      if (partBytes > 0) size = Math.max(size || 0, partBytes);
    }
    if (isJobStalled(j, now, timeoutMs, size)) {
      const willRetry = !j.isVod && getNextRetryAttempt({
        manualStop: j.manualStop,
        rollover: j.rollover,
        autoRetryRecord: getSettings().autoRetryRecord,
        ranMs: now - j.startedAt,
        retryCount: j.retryCount,
      }) !== null;
      const actionLabel = willRetry ? 'reconnecting' : 'stopped';
      console.warn(`[recorder] @${j.username} stream stalled (no progress for ${stalledTimeoutSec}s) — ${actionLabel}`);
      j.stalled = true;
      j.lastErr = `Stream stalled (no progress for ${stalledTimeoutSec}s) — ${actionLabel}`;
      notifyEvent('record_stalled', { platform: j.platform || 'tiktok', username: j.username, error: j.lastErr }).catch(() => {});
      gracefulStopJob(j, 5000);
    }
  }
}, 10_000).unref();

function hasActiveJobFor(username, platform = 'tiktok') {
  const normPlatform = normalizePlatform(platform);
  for (const j of jobs.values()) {
    if (!j.exited && j.username === username && (j.platform || 'tiktok') === normPlatform) return j;
  }
  return null;
}

function countActiveJobs() {
  let n = 0;
  for (const j of jobs.values()) if (!j.exited) n++;
  return n;
}

function activeFilePaths() {
  const set = new Set(postProcessingFiles);
  for (const j of jobs.values()) {
    if (!j.exited) {
      if (j.file) set.add(j.file);
      if (j.captureFile) set.add(j.captureFile);
    }
  }
  return set;
}

function cancelPendingRetry(username, platform = 'tiktok') {
  const key = sessionKey(platform, username);
  const t = pendingRetries.get(key);
  if (t) {
    clearTimeout(t);
    pendingRetries.delete(key);
  }
}

async function maybeAutoMergeSessionParts(username, sessionParts, platform = 'tiktok', { excludeFile = null } = {}) {
  if (shuttingDown || !getSettings().autoMergeParts) return null;
  if (!Array.isArray(sessionParts) || sessionParts.length < 2) return null;
  const key = sessionParts.join('|');
  if (mergedSessionKeys.has(key)) return null;

  // Wait for any in-flight post-processing (e.g. remuxFaststart) on session parts before merging
  const recordingsDir = getRecordingsDir();
  const waiters = [];
  const normExclude = excludeFile ? path.resolve(excludeFile) : null;
  for (const name of sessionParts) {
    const full = path.resolve(recordingsDir, ...String(name || '').split('/').filter(Boolean));
    if (normExclude && full === normExclude) continue;
    const p = postProcessingPromises.get(full);
    if (p) waiters.push(p.catch(() => {}));
  }
  if (waiters.length > 0) await Promise.all(waiters);
  if (shuttingDown || mergedSessionKeys.has(key)) return null;

  const active = activeFilePaths();
  const validEntries = [];
  for (const name of sessionParts) {
    const full = path.resolve(recordingsDir, ...String(name || '').split('/').filter(Boolean));
    if (active.has(full)) continue;
    try {
      if (fs.statSync(full).size > 0) validEntries.push({ name, full });
    } catch {}
  }
  if (validEntries.length < 2) return null;
  const validParts = validEntries.map((x) => x.name);

  mergedSessionKeys.add(key);
  if (mergedSessionKeys.size > 200) {
    mergedSessionKeys.delete(mergedSessionKeys.values().next().value);
  }
  const lockedPaths = [];
  for (const { full } of validEntries) {
    if (!postProcessingFiles.has(full)) {
      postProcessingFiles.add(full);
      lockedPaths.push(full);
    }
  }
  try {
    const merged = await mergeRecordingParts(validParts, { deleteSources: false, activeFiles: active });
    if (!shuttingDown && merged.hasEvents && !parseEnvBoolFlag(process.env.DISABLE_AUTO_HIGHLIGHTS)) {
      await analyzeRecordingAsync(merged.name, { includeAudio: true }).catch(() => {});
    }
    if (!shuttingDown) {
      try { db.indexRecording(merged.name); } catch {}
      recorderEvents.emit('recordings');
      const sizeMb = merged.sizeBytes ? (merged.sizeBytes / (1024 * 1024)).toFixed(1) : null;
      notifyEvent('parts_merged', { platform, username, partsCount: validParts.length, file: merged.name, sizeMb }).catch(() => {});
    }
    console.log(`[recorder] @${username} auto-merged ${validParts.length} parts -> ${merged.name}`);
    return merged;
  } catch (e) {
    mergedSessionKeys.delete(key);
    console.warn(`[recorder] @${username} auto-merge failed:`, e?.message || e);
    return null;
  } finally {
    for (const full of lockedPaths) postProcessingFiles.delete(full);
  }
}

async function notifyFinalOutcome(username, { platform = 'tiktok', file, exitCode, stalled, lastErr, sessionParts }) {
  const pendingPp = file ? postProcessingPromises.get(file) : null;
  if (pendingPp) await pendingPp.catch(() => {});
  let sizeBytes = 0;
  try { sizeBytes = fs.statSync(file).size; } catch {}
  const sizeMb = sizeBytes > 0 ? (sizeBytes / (1024 * 1024)).toFixed(1) : null;
  if ((exitCode !== 0 && !(stalled && sizeBytes > 0)) || (stalled && sizeBytes <= 0)) {
    notifyEvent('record_failed', { platform, username, error: lastErr || `ffmpeg exited ${exitCode}` }).catch(() => {});
  } else {
    notifyEvent('record_finished', { platform, username, file: path.basename(file), sizeMb }).catch(() => {});
  }
  if (Array.isArray(sessionParts) && sessionParts.length >= 2) {
    setImmediate(() => {
      maybeAutoMergeSessionParts(username, sessionParts, platform).catch(() => {});
    });
  }
}

function scheduleRetryAttempt(username, quality, part, idx, retryOpts = {}) {
  const platform = normalizePlatform(retryOpts.platform);
  const key = sessionKey(platform, username);
  cancelPendingRetry(username, platform);
  if (shuttingDown || idx >= RETRY_DELAYS_MS.length) {
    if (!shuttingDown && retryOpts.file) {
      notifyFinalOutcome(username, retryOpts).catch(() => {});
    }
    return;
  }
  const delay = RETRY_DELAYS_MS[idx];
  console.log(`[recorder] [${platform}] @${username} checking live for auto-retry #${idx + 1} in ${delay}ms`);
  const t = setTimeout(async () => {
    pendingRetries.delete(key);
    if (shuttingDown || hasActiveJobFor(username, platform)) return;
    try {
      const provider = getProvider(platform);
      const effectiveRetryAccountId = retryOpts.forceAnon ? 'anon' : (retryOpts.accountId || null);
      const check = await provider.fetchLiveStatus(username, {
        noCache: true,
        accountId: effectiveRetryAccountId,
        forceAnon: !!retryOpts.forceAnon,
      });
      if (shuttingDown || hasActiveJobFor(username, platform)) return;
      if (provider.isLive(check)) {
        await startRecording(username, quality, {
          ...retryOpts,
          platform,
          noCache: true,
          retryCount: idx + 1,
          part: part + 1,
        });
      } else if ((retryOpts.exitCode !== 0 || retryOpts.stalled) && idx === 0) {
        // Give one extra retry when the process died abnormally in case upstream API status lagged.
        scheduleRetryAttempt(username, quality, part, idx + 1, retryOpts);
      } else if (retryOpts.file) {
        notifyFinalOutcome(username, retryOpts).catch(() => {});
      }
    } catch (e) {
      console.warn(`[recorder] [${platform}] @${username} auto-retry #${idx + 1} failed:`, safeError(e));
      if (e?.code === 'NOT_LIVE') {
        if (retryOpts.file) notifyFinalOutcome(username, retryOpts).catch(() => {});
        return;
      }
      if (e?.code === 'DISK_FULL' || e?.code === 'NO_FFMPEG') {
        notifyEvent('record_failed', { platform, username, error: e.message }).catch(() => {});
        if (!shuttingDown && Array.isArray(retryOpts.sessionParts) && retryOpts.sessionParts.length >= 2) {
          setImmediate(() => {
            maybeAutoMergeSessionParts(username, retryOpts.sessionParts, platform).catch(() => {});
          });
        }
        return;
      }
      scheduleRetryAttempt(username, quality, part, idx + 1, retryOpts);
    }
  }, delay);
  t.unref();
  pendingRetries.set(key, t);
}

// Tracks in-flight startRecording calls per channel key to dedupe races and reserve concurrency slots.
const startingPromises = new Map();
let startingSlots = 0;

function startRecording(username, quality, opts = {}) {
  const platform = normalizePlatform(opts.platform);
  const key = sessionKey(platform, username);
  cancelPendingRetry(username, platform);
  const existing = hasActiveJobFor(username, platform);
  if (existing) {
    return Promise.resolve({ reused: true, id: existing.id, platform, file: existing.relName || path.basename(existing.file) });
  }
  const inFlight = startingPromises.get(key);
  if (inFlight) return inFlight.then((r) => ({ ...r, reused: true }));

  const p = _startRecordingInner(username, quality, { ...opts, platform }).finally(() => {
    startingPromises.delete(key);
  });
  startingPromises.set(key, p);
  return p;
}

async function _startRecordingInner(username, quality, opts = {}) {
  const platform = normalizePlatform(opts.platform);
  const provider = getProvider(platform);
  if (shuttingDown) {
    const err = new Error('server shutting down');
    err.code = 'SHUTTING_DOWN';
    throw err;
  }
  const existing = hasActiveJobFor(username, platform);
  if (existing) {
    return { reused: true, id: existing.id, platform, file: existing.relName || path.basename(existing.file) };
  }
  if (countActiveJobs() + startingSlots >= MAX_CONCURRENT_JOBS) {
    const err = new Error(`max concurrent recordings (${MAX_CONCURRENT_JOBS}) reached`);
    err.code = 'LIMIT';
    throw err;
  }
  startingSlots++;
  try {
    return await _startRecordingWithSlot(username, quality, opts, platform, provider);
  } finally {
    startingSlots = Math.max(0, startingSlots - 1);
  }
}

async function _startRecordingWithSlot(username, quality, opts, platform, provider) {
  if (!isFfmpegAvailable()) {
    const err = new Error('ffmpeg is not installed on the server');
    err.code = 'NO_FFMPEG';
    throw err;
  }

  const disk = getDiskStatus();
  if (!disk.pathAccessible) {
    const err = new Error(`storage directory is unavailable: ${disk.recordingsDir}`);
    err.code = 'STORAGE_UNAVAILABLE';
    throw err;
  }
  if (disk.lowSpace) {
    const freeGb = disk.freeBytes != null ? (disk.freeBytes / 1024 ** 3).toFixed(2) : '?';
    const err = new Error(`low disk space (${freeGb} GB free)`);
    err.code = 'DISK_FULL';
    throw err;
  }

  const effectiveAccountId = opts.forceAnon ? 'anon' : (opts.accountId || null);
  const apiData = await provider.fetchLiveStatus(username, {
    noCache: !!opts.noCache,
    accountId: effectiveAccountId,
    forceAnon: !!opts.forceAnon,
    videoPassword: opts.videoPassword || '',
    extractorArgs: opts.extractorArgs || '',
  });
  if (shuttingDown) {
    const err = new Error('server shutting down');
    err.code = 'SHUTTING_DOWN';
    throw err;
  }
  if (!provider.isLive(apiData)) {
    const err = new Error('user not live');
    err.code = 'NOT_LIVE';
    throw err;
  }

  const settings = getSettings();
  const isVod = Boolean(apiData?.isVod);
  const wantLiveFromStart = Boolean((opts.liveFromStart !== undefined ? opts.liveFromStart : settings.ytdlpLiveFromStart) && !isVod);
  const wantSubtitles = Boolean(opts.downloadSubtitles !== undefined ? opts.downloadSubtitles : settings.ytdlpDownloadSubtitles);
  const wantLiveChat = Boolean(opts.downloadLiveChat);
  const hasPwdOrArgs = Boolean(sanitizeVideoPassword(opts.videoPassword) || opts.extractorArgs);
  const useYtDlpEngine = Boolean(
    (isVod || wantLiveFromStart || wantSubtitles || wantLiveChat || hasPwdOrArgs) &&
    (platform === 'ytdlp' || platform === 'youtube' || isVod),
  );

  const streams = provider.extractStreamUrls(apiData);
  const audioOnly = !!opts.audioOnly || quality === 'ao';
  const audioBitrate = sanitizeAudioBitrate(
    opts.audioBitrate !== undefined ? opts.audioBitrate : settings.defaultAudioBitrate,
    null,
  );
  let codec = 'h264', qKey = quality;
  if (typeof quality === 'string' && quality.includes(':')) {
    const [c, k] = quality.split(':');
    codec = c; qKey = k;
  }
  let pick = null;
  if (audioOnly && (!qKey || qKey === 'ao')) {
    const firstAudioTrack = streams.audioByQuality ? Object.values(streams.audioByQuality).find(Boolean) : null;
    const firstAdaptive = streams.adaptive ? Object.values(streams.adaptive).find(Boolean) : null;
    if (streams.flv?.ao) pick = { url: streams.flv.ao, kind: 'flv', quality: 'ao' };
    else if (streams.cmaf?.ao) {
      pick = isYouTubeLiveAdaptiveUrl(streams.cmaf.ao)
        ? { url: streams.cmaf.ao, audioUrl: streams.cmaf.ao, audioMimeType: firstAdaptive?.audioMimeType || 'audio/mp4', targetDurationSec: firstAdaptive?.targetDurationSec || 5, kind: 'yt_adaptive', quality: 'ao' }
        : { url: streams.cmaf.ao, kind: 'cmaf', quality: 'ao' };
    } else if (streams.hlsByQuality?.ao) pick = { url: streams.hlsByQuality.ao, kind: 'hls', quality: 'ao' };
    else if (firstAudioTrack) {
      pick = isYouTubeLiveAdaptiveUrl(firstAudioTrack)
        ? { url: firstAudioTrack, audioUrl: firstAudioTrack, audioMimeType: firstAdaptive?.audioMimeType || 'audio/mp4', targetDurationSec: firstAdaptive?.targetDurationSec || 5, kind: 'yt_adaptive', quality: 'ao' }
        : { url: firstAudioTrack, kind: 'hls', quality: 'ao' };
    } else if (firstAdaptive?.audioUrl || isYouTubeLiveAdaptiveUrl(firstAdaptive?.url)) {
      const aUrl = firstAdaptive.audioUrl || firstAdaptive.url;
      pick = {
        url: aUrl,
        audioUrl: aUrl,
        audioMimeType: firstAdaptive.audioMimeType || 'audio/mp4',
        targetDurationSec: firstAdaptive.targetDurationSec || 5,
        kind: 'yt_adaptive',
        quality: 'ao',
      };
    } else if (streams.flv?.ld) pick = { url: streams.flv.ld, kind: 'flv', quality: 'ld' };
    else if (streams.flv?.sd) pick = { url: streams.flv.sd, kind: 'flv', quality: 'sd' };
    else if (streams.hlsByQuality?.md) pick = { url: streams.hlsByQuality.md, kind: 'hls', quality: 'md' };
    else if (streams.hlsByQuality?.ld) pick = { url: streams.hlsByQuality.ld, kind: 'hls', quality: 'ld' };
    else if (streams.hlsByQuality?.sd) pick = { url: streams.hlsByQuality.sd, kind: 'hls', quality: 'sd' };
  }
  if (!pick) {
    if (codec === 'hevc' && qKey && streams.hevc?.flv?.[qKey]) {
      pick = { url: streams.hevc.flv[qKey], kind: 'flv', quality: `hevc:${qKey}` };
    } else if (codec === 'hevc' && qKey && streams.hevc?.cmaf?.[qKey]) {
      const audioUrl = streams.audioByQuality?.[qKey];
      pick = audioUrl
        ? { url: streams.hevc.cmaf[qKey], audioUrl, kind: 'cmaf', quality: `hevc:${qKey}` }
        : { url: streams.hevc.cmaf[qKey], kind: 'cmaf', quality: `hevc:${qKey}` };
    } else if (codec === 'hevc' && qKey && streams.hevc?.hls?.[qKey]) {
      pick = { url: streams.hevc.hls[qKey], kind: 'hls', quality: `hevc:${qKey}` };
    } else if (!audioOnly && qKey && streams.adaptive?.[qKey]) {
      pick = { ...streams.adaptive[qKey], kind: 'yt_adaptive', quality: qKey };
    } else if (qKey && streams.flv?.[qKey]) {
      pick = { url: streams.flv[qKey], kind: 'flv', quality: qKey };
    } else if (qKey && streams.hlsByQuality?.[qKey]) {
      const audioUrl = streams.audioByQuality?.[qKey];
      pick = audioUrl
        ? { url: streams.hlsByQuality[qKey], audioUrl, kind: 'hls', quality: qKey }
        : { url: streams.hlsByQuality[qKey], kind: 'hls', quality: qKey };
    } else if (qKey && streams.cmaf?.[qKey]) {
      const audioUrl = streams.audioByQuality?.[qKey];
      if (isYouTubeLiveAdaptiveUrl(streams.cmaf[qKey])) {
        const meta = streams.adaptive?.[qKey] || {};
        pick = {
          ...meta,
          url: streams.cmaf[qKey],
          ...(audioUrl ? { audioUrl } : {}),
          kind: 'yt_adaptive',
          quality: qKey,
        };
      } else {
        pick = audioUrl
          ? { url: streams.cmaf[qKey], audioUrl, kind: 'cmaf', quality: qKey }
          : { url: streams.cmaf[qKey], kind: 'cmaf', quality: qKey };
      }
    } else {
      pick = provider.pickPreferredStream(streams);
    }
  }
  let ytdlpBin = null;
  let canonicalUrl = '';
  if (useYtDlpEngine) {
    ytdlpBin = resolveYtDlp();
    if (!ytdlpBin) {
      const err = new Error('yt-dlp is not installed on the server (set YTDLP_PATH or install yt-dlp)');
      err.code = 'NO_YTDLP';
      throw err;
    }
    canonicalUrl = buildCanonicalTargetUrl(platform, username);
    if (!isValidStreamUrl(canonicalUrl)) {
      const err = new Error('target URL has invalid protocol');
      err.code = 'BAD_URL';
      throw err;
    }
    if (!getProxyAgent()) {
      try {
        await assertPublicDns(new URL(canonicalUrl).hostname);
      } catch {
        const err = new Error('target host resolved to disallowed IP');
        err.code = 'BAD_URL';
        throw err;
      }
    }
  } else {
    if (!pick) {
      const err = new Error('no stream URL available');
      err.code = 'NO_STREAM';
      throw err;
    }
    if (!isValidStreamUrl(pick.url) || (pick.audioUrl && !isValidStreamUrl(pick.audioUrl))) {
      const err = new Error('stream URL has invalid protocol');
      err.code = 'BAD_URL';
      throw err;
    }
    if (!getProxyAgent()) {
      try {
        await assertPublicDns(new URL(pick.url).hostname);
        if (pick.audioUrl) await assertPublicDns(new URL(pick.audioUrl).hostname);
      } catch {
        const err = new Error('stream host resolved to disallowed IP');
        err.code = 'BAD_URL';
        throw err;
      }
    }
    if (pick.kind !== 'yt_adaptive') {
      assertStealthTransportAllowed(platform, {
        accountId: effectiveAccountId,
        forceAnon: !!opts.forceAnon,
        transport: 'ffmpeg',
      });
    }
  }
  if (countActiveJobs() >= MAX_CONCURRENT_JOBS) {
    const err = new Error(`max concurrent recordings (${MAX_CONCURRENT_JOBS}) reached`);
    err.code = 'LIMIT';
    throw err;
  }

  let adaptivePump = null;
  let tempCookieCleanup = null;
  let proc;
  let file;
  let relName;
  let artifactStem;
  let captureFormat;
  let captureFile;
  const recordChat = !isVod && opts.recordChat !== false;
  const startedAt = Date.now();
  let liveTitle = null;
  const effectiveKind = useYtDlpEngine ? (isVod ? 'ytdlp_vod' : 'ytdlp') : pick.kind;
  const effectiveQuality = audioOnly ? 'ao' : (quality || pick?.quality || 'origin');

  try {
    if (!useYtDlpEngine && pick.kind === 'yt_adaptive') {
      const parseItag = (u) => {
        try {
          const n = Number(new URL(u).searchParams.get('itag'));
          return Number.isFinite(n) && n > 0 ? n : null;
        } catch {
          return null;
        }
      };
      const ytVideoId = (apiData?.videoId && /^[A-Za-z0-9_-]{11}$/.test(apiData.videoId))
        ? apiData.videoId
        : extractVideoIdFromAdaptiveUrl(pick.url || pick.audioUrl);
      const videoItag = Number.isFinite(Number(pick.itag)) && Number(pick.itag) > 0
        ? Number(pick.itag)
        : parseItag(pick.url);
      const audioItag = Number.isFinite(Number(pick.audioItag)) && Number(pick.audioItag) > 0
        ? Number(pick.audioItag)
        : parseItag(pick.audioUrl);
      const refreshUrls = ytVideoId
        ? async () => {
            const fresh = await refreshAdaptiveUrls({
              videoId: ytVideoId,
              quality: pick.quality || quality || null,
              videoItag,
              audioItag,
              accountId: opts.accountId || null,
              forceAnon: Boolean(opts.forceAnon),
            });
            if (!fresh) return null;
            return audioOnly
              ? { videoUrl: fresh.audioUrl || fresh.videoUrl, audioUrl: null }
              : { videoUrl: fresh.videoUrl, audioUrl: fresh.audioUrl };
          }
        : null;
      if (audioOnly) {
        const audioTrackUrl = pick.audioUrl || pick.url;
        adaptivePump = await startYouTubeAdaptivePump({
          videoUrl: audioTrackUrl,
          audioUrl: null,
          videoMime: pick.audioMimeType || 'audio/mp4',
          targetDurationSec: pick.targetDurationSec || 5,
          refreshUrls,
        });
      } else {
        adaptivePump = await startYouTubeAdaptivePump({
          videoUrl: pick.url,
          audioUrl: pick.audioUrl || null,
          videoMime: pick.mimeType || 'video/webm',
          audioMime: pick.audioMimeType || 'audio/mp4',
          targetDurationSec: pick.targetDurationSec || 5,
          refreshUrls,
        });
      }
    }
    if (shuttingDown) {
      throw new Error('recorder shutting down');
    }

    const avoidWindowsReservedName = (name) => {
      const s = String(name || '');
      return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s) ? `_${s}` : s;
    };
    const summary = provider.buildSummary(username, apiData);
    const safeUser = (safeChannelSlug(platform, username) || 'live').replace(/[. ]+$/, '') || 'live';
    const baseCreator = avoidWindowsReservedName(
      RESERVED_RECORDING_SUBDIRS.has(safeUser.toLowerCase()) ? `_${safeUser}` : safeUser,
    );
    const creatorFolder = platform === 'tiktok' ? baseCreator : `${platform}_${baseCreator}`;
    liveTitle = summary?.title || apiData?.liveRoom?.title || apiData?.stream?.title || null;
    const baseStem = avoidWindowsReservedName(renderRecordingFilename(settings.filenameTemplate, {
      platform,
      username,
      title: liveTitle,
      part: opts.part,
    }));
    const recordingsDir = getRecordingsDir();
    const targetDir = settings.organizeByCreator ? path.join(recordingsDir, creatorFolder) : recordingsDir;
    fs.mkdirSync(targetDir, { recursive: true });
    file = path.join(targetDir, `${baseStem}.mp4`);
    let suffix = 2;
    while ((fs.existsSync(file) || fs.existsSync(file.replace(/\.mp4$/i, '.ts'))) && suffix < 100) {
      file = path.join(targetDir, `${baseStem}_${suffix}.mp4`);
      suffix++;
    }
    if (fs.existsSync(file) || fs.existsSync(file.replace(/\.mp4$/i, '.ts'))) {
      file = path.join(targetDir, `${baseStem}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`);
    }
    const fileName = path.basename(file);
    relName = settings.organizeByCreator ? `${creatorFolder}/${fileName}` : fileName;
    artifactStem = (settings.organizeByCreator ? `${creatorFolder}__${fileName}` : fileName).replace(/\.mp4$/i, '');
    captureFormat = useYtDlpEngine
      ? 'mp4'
      : ((settings.recordFormat === 'ts' && !audioOnly && pick.kind !== 'yt_adaptive' && pick.kind !== 'cmaf') ? 'ts' : 'mp4');
    captureFile = captureFormat === 'ts' ? file.replace(/\.mp4$/i, '.ts') : file;

    const ffmpegBin = resolveFfmpeg();
    try {
      atomicWriteFileSync(
        file.replace(/\.mp4$/i, '.meta.json'),
        JSON.stringify({ startedAt, username, platform }, null, 2),
      );
    } catch {}

    if (useYtDlpEngine) {
      const ytdlpAnon = shouldUseAnonymous(platform, { accountId: effectiveAccountId, forceAnon: !!opts.forceAnon });
      let cookieFile = null;
      if (!ytdlpAnon) {
        const rawCred = effectiveAccountId
          ? accounts.getCredentialsById(effectiveAccountId, platform)?.sessionId
          : accounts.getActivePlatformCredential(platform);
        const cookieStr = platform === 'ytdlp' ? formatGenericCookie(rawCred) : String(rawCred || '').trim();
        if (cookieStr) {
          const cookieDomain = platform === 'youtube'
            ? '.youtube.com'
            : deriveCookieDomain(new URL(canonicalUrl).hostname);
          const tempCookie = createTempNetscapeCookieFile(cookieStr, cookieDomain);
          if (tempCookie) {
            cookieFile = tempCookie.filePath;
            tempCookieCleanup = tempCookie.cleanup;
          }
        }
      }
      const args = buildYtDlpRecordArgs({
        targetUrl: canonicalUrl,
        outFile: captureFile,
        ffmpegPath: ffmpegBin,
        quality: effectiveQuality,
        audioOnly,
        liveFromStart: wantLiveFromStart,
        downloadSubtitles: wantSubtitles,
        downloadLiveChat: wantLiveChat,
        videoPassword: opts.videoPassword || '',
        extractorArgs: opts.extractorArgs || '',
        isAnon: ytdlpAnon,
        cookieFile,
        platform,
      });
      proc = spawn(ytdlpBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } else {
      const ffmpegPick = adaptivePump
        ? { ...pick, url: adaptivePump.videoUrl, audioUrl: audioOnly ? null : adaptivePump.audioUrl }
        : pick;
      const args = buildRecordArgs(
        {
          ...ffmpegPick,
          audioOnly,
          audioBitrate,
          format: captureFormat,
          referer: ffmpegPick.referer || apiData?.referer || provider.referer || 'https://www.tiktok.com/',
          platform,
          httpHeaders: apiData?.httpHeaders || null,
        },
        captureFile,
        [],
      );
      const proxyEnv = adaptivePump ? {} : getFfmpegProxyEnv();
      const spawnEnv = Object.keys(proxyEnv).length > 0 ? { ...process.env, ...proxyEnv } : { ...process.env };
      if (adaptivePump) {
        const existing = String(spawnEnv.no_proxy || spawnEnv.NO_PROXY || '').trim();
        const parts = existing ? existing.split(',').map((s) => s.trim()).filter(Boolean) : [];
        for (const h of ['127.0.0.1', 'localhost', '::1']) {
          if (!parts.some((p) => p.toLowerCase() === h)) parts.push(h);
        }
        spawnEnv.no_proxy = parts.join(',');
        spawnEnv.NO_PROXY = spawnEnv.no_proxy;
      }
      proc = spawn(ffmpegBin, args, {
        stdio: ['pipe', 'ignore', 'pipe'],
        env: spawnEnv,
      });
    }
  } catch (err) {
    if (tempCookieCleanup) {
      try { tempCookieCleanup(); } catch {}
      tempCookieCleanup = null;
    }
    if (adaptivePump) {
      try { adaptivePump.close(); } catch {}
    }
    throw err;
  }
  const summary = provider.buildSummary(username, apiData);
  proc.stdin?.on('error', () => {});

  // Best-effort: open chat capture (when recordChat !== false), write events to <file>.events.jsonl
  const eventsFile = file.replace(/\.mp4$/i, '.events.jsonl');
  let chatWriter = null;
  let chatListener = null;
  const chatRef = { released: false };
  let procExited = false;
  const detector = new realtimeHl.RealtimeHighlightDetector(username);
  const roomId = summary?.roomId || apiData?.user?.roomId || apiData?.liveRoom?.roomId || apiData?.stream?.id || null;
  if (recordChat && chat.isChatSupported(platform)) {
    chat.ensureSession(username, {
      platform,
      source: 'recorder',
      accountId: effectiveAccountId,
      roomId,
      chatMeta: apiData?.chatMeta || null,
      recorderRef: chatRef,
    })
      .then((session) => {
        if (procExited || chatRef.released) {
          chat.releaseRecorderSession(username, null, null, chatRef, platform);
          return;
        }
        chatWriter = session.attachFile(eventsFile);
        chatListener = (ev) => detector.onEvent(ev);
        session.listeners.add(chatListener);
      })
      .catch((e) => {
        chat.releaseRecorderSession(username, null, null, chatRef, platform);
        console.warn(`[chat] failed for ${platform}:${username}:`, e?.message || e);
      });
  }

  const id = nextId++;
  const job = {
    id,
    platform,
    username,
    engine: useYtDlpEngine ? 'ytdlp' : 'ffmpeg',
    isVod,
    kind: effectiveKind,
    quality: effectiveQuality,
    requestedQuality: quality,
    audioOnly,
    audioBitrate,
    recordChat,
    captureFormat,
    captureFile,
    accountId: effectiveAccountId,
    forceAnon: !!opts.forceAnon,
    videoPassword: opts.videoPassword || '',
    extractorArgs: opts.extractorArgs || '',
    downloadSubtitles: wantSubtitles,
    downloadLiveChat: wantLiveChat,
    file,
    relName,
    artifactStem,
    eventsFile,
    startedAt,
    lastProgressAt: startedAt,
    lastOutTime: null,
    lastBytes: 0,
    exitedAt: null,
    proc,
    exited: false,
    manualStop: false,
    rollover: false,
    stalled: false,
    stopping: false,
    retryCount: Number(opts.retryCount || 0),
    part: Number(opts.part || 1),
    sessionParts: Array.isArray(opts.sessionParts) ? [...opts.sessionParts, relName] : [relName],
    stats: null,
    lastErr: '',
    segmentTimer: null,
  };

  // Optional segment rollover timer (skip for VOD downloads)
  if (settings.segmentMinutes > 0 && !isVod) {
    job.segmentTimer = setTimeout(() => {
      if (job.exited || job.manualStop) return;
      console.log(`[recorder] @${username} segment limit (${settings.segmentMinutes}m) reached — rolling over`);
      job.rollover = true;
      gracefulStopJob(job, 6000);
    }, settings.segmentMinutes * 60_000);
    job.segmentTimer.unref();
  }

  let lastErr = '';
  const makeYtDlpParser = () => createYtDlpProgressParser({
    onStats(stats) {
      job.stats = stats;
      if (stats.outTime) job.lastOutTime = stats.outTime;
      job.lastProgressAt = Date.now();
      emitJobs(false);
    },
    onErrorLine(line) {
      lastErr = (lastErr + '\n' + line).slice(-500);
    },
  });
  const stdoutParser = useYtDlpEngine ? makeYtDlpParser() : null;
  const stderrParser = useYtDlpEngine
    ? makeYtDlpParser()
    : createStderrParser({
        onStats(stats) {
          job.stats = stats;
          if (stats.outTime && stats.outTime !== job.lastOutTime) {
            job.lastOutTime = stats.outTime;
            job.lastProgressAt = Date.now();
          }
          emitJobs(false);
        },
        onErrorLine(line) {
          lastErr = (lastErr + '\n' + line).slice(-500);
        },
      });

  const markExited = (code, errMsg) => {
    if (procExited) return;
    procExited = true;
    stdoutParser?.flush();
    stderrParser.flush();
    if (tempCookieCleanup) {
      try { tempCookieCleanup(); } catch {}
      tempCookieCleanup = null;
    }
    if (job.segmentTimer) {
      clearTimeout(job.segmentTimer);
      job.segmentTimer = null;
    }
    if (adaptivePump) {
      try { adaptivePump.close(); } catch {}
      adaptivePump = null;
    }
    if (errMsg) lastErr = (lastErr + '\n' + errMsg).slice(-500);
    job.exited = true;
    job.exitCode = code;
    job.exitedAt = Date.now();
    try { job.finalSizeBytes = fs.statSync(job.captureFile || job.file).size; } catch { job.finalSizeBytes = null; }
    if (!job.lastErr && shouldExposeStderrOnExit({ code, manualStop: job.manualStop, errMsg })) {
      job.lastErr = lastErr.trim();
    }
    if (job.file) postProcessingFiles.add(job.file);
    if (job.captureFile) postProcessingFiles.add(job.captureFile);

    if (job.recordChat) {
      chat.releaseRecorderSession(username, chatWriter, chatListener, chatRef, platform);
    }
    chatWriter = null;
    chatListener = null;

    emitJobs(true);

    const retryOpts = {
      platform,
      audioOnly: job.audioOnly,
      audioBitrate: job.audioBitrate,
      recordChat: job.recordChat,
      accountId: job.accountId,
      forceAnon: !!job.forceAnon,
      videoPassword: job.videoPassword || '',
      extractorArgs: job.extractorArgs || '',
      downloadSubtitles: !!job.downloadSubtitles,
      downloadLiveChat: !!job.downloadLiveChat,
      liveFromStart: false,
      file: job.file,
      exitCode: code,
      stalled: job.stalled,
      lastErr: job.lastErr,
      sessionParts: job.sessionParts,
    };
    let scheduledRecovery = false;
    // Rollover to next part if segment split triggered
    if (job.rollover && !job.manualStop) {
      setImmediate(() => {
        startRecording(username, quality, { ...retryOpts, platform, noCache: true, part: job.part + 1, retryCount: 0 })
          .catch((e) => {
            console.warn(`[recorder] @${username} rollover failed:`, e?.message || e);
            if (job.sessionParts?.length >= 2) {
              maybeAutoMergeSessionParts(username, job.sessionParts, platform).catch(() => {});
            }
          });
      });
    } else {
      const attempt = isVod
        ? null
        : getNextRetryAttempt({
            manualStop: job.manualStop,
            rollover: job.rollover,
            autoRetryRecord: getSettings().autoRetryRecord,
            ranMs: Date.now() - job.startedAt,
            retryCount: job.retryCount,
          });
      if (attempt !== null) {
        scheduledRecovery = true;
        console.log(`[recorder] @${username} exited (${code}) — scheduling recovery`);
        scheduleRetryAttempt(username, quality, job.part, attempt, retryOpts);
      } else if (!job.rollover) {
        if ((code !== 0 || job.stalled) && !job.manualStop) {
          notifyEvent('record_failed', { platform, username, error: job.lastErr || `${job.engine} exited ${code}` }).catch(() => {});
        } else {
          let sizeMb = null;
          if (job.finalSizeBytes != null) sizeMb = (job.finalSizeBytes / (1024 * 1024)).toFixed(1);
          notifyEvent('record_finished', { platform, username, file: path.basename(job.file), sizeMb }).catch(() => {});
        }
      }
    }

    // Post-process: convert live_chat.json, remux (.ts -> .mp4 or +faststart), thumbnail/sprite + ffprobe metadata, highlights, SQLite index, retention cleanup
    const ppPromise = (async () => {
      const recordingName = job.relName;
      try {
        if (shuttingDown) return;
        if (useYtDlpEngine) {
          const chatCandidates = [
            `${job.file}.live_chat.json`,
            job.file.replace(/\.mp4$/i, '.live_chat.json'),
          ];
          const chatJsonPath = chatCandidates.find((p) => fs.existsSync(p));
          if (chatJsonPath && !fs.existsSync(eventsFile)) {
            await convertYtDlpLiveChatJsonToEvents(chatJsonPath, eventsFile, job.startedAt).catch(() => {});
          }
        }
        if (job.captureFormat === 'ts' && fs.existsSync(job.captureFile)) {
          const okTs = await remuxTsToMp4(job.captureFile, job.file).catch(() => false);
          if (okTs) {
            try { job.finalSizeBytes = fs.statSync(job.file).size; } catch {}
          }
        } else if (!job.stalled && code === 0 && !useYtDlpEngine) {
          await remuxFaststart(recordingName).catch(() => {});
          try { job.finalSizeBytes = fs.statSync(job.file).size; } catch {}
        }

        const hasNonZeroFile = (p) => {
          if (!p) return false;
          try {
            const st = fs.statSync(p);
            return st.isFile() && st.size > 0;
          } catch {
            return false;
          }
        };
        if (!hasNonZeroFile(job.file) && !(job.captureFormat === 'ts' && hasNonZeroFile(job.captureFile))) {
          for (const emptyCandidate of [job.file, job.captureFile]) {
            if (!emptyCandidate) continue;
            try {
              if (fs.existsSync(emptyCandidate) && fs.statSync(emptyCandidate).size === 0) {
                fs.unlinkSync(emptyCandidate);
              }
            } catch {}
          }
          if (job.file) {
            try { fs.unlinkSync(job.file.replace(/\.mp4$/i, '.meta.json')); } catch {}
          }
          if (eventsFile) {
            try {
              if (fs.existsSync(eventsFile) && fs.statSync(eventsFile).size === 0) {
                fs.unlinkSync(eventsFile);
              }
            } catch {}
          }
          if (job.file && settings.organizeByCreator) {
            try { fs.rmdirSync(path.dirname(job.file)); } catch {}
          }
          return;
        }
        if (shuttingDown || !fs.existsSync(job.file)) return;
        await ensureThumbnailAndMeta(recordingName, { force: true }).catch(() => {});

        if (!shuttingDown && !parseEnvBoolFlag(process.env.DISABLE_AUTO_HIGHLIGHTS) && job?.file && (job.finalSizeBytes || 0) > 0) {
          try {
            const result = await analyzeRecordingAsync(recordingName, { includeAudio: true });
            if (result.ok) {
              console.log(`[highlights] @${username} → ${result.candidates.length} candidate(s) in ${recordingName}`);
            }
          } catch (e) {
            console.warn(`[highlights] analysis failed:`, e?.message || e);
          }
          if (!shuttingDown && detector.marks.length > 0) {
            try {
              const results = await detector.autoCut(recordingName, job.startedAt);
              const ok = results.filter((r) => r.ok).length;
              if (ok > 0) console.log(`[realtime-hl] @${username} auto-cut ${ok} clip(s)`);
            } catch (e) {
              console.warn(`[realtime-hl] auto-cut error:`, e?.message || e);
            }
          }
        }
        if (!shuttingDown && fs.existsSync(job.file)) {
          try { db.indexRecording(recordingName); } catch {}
        }
      } finally {
        if (job.file) {
          postProcessingFiles.delete(job.file);
          if (postProcessingPromises.get(job.file) === ppPromise) {
            postProcessingPromises.delete(job.file);
          }
        }
        if (job.captureFile) postProcessingFiles.delete(job.captureFile);
        if (!shuttingDown && !job.rollover && !scheduledRecovery && !pendingRetries.has(sessionKey(platform, username)) && job.sessionParts?.length >= 2) {
          await maybeAutoMergeSessionParts(username, job.sessionParts, platform, { excludeFile: job.file }).catch(() => {});
        }
        if (!shuttingDown) {
          try { enforceRetention(activeFilePaths()); } catch {}
          recorderEvents.emit('recordings');
        }
      }
    })();
    if (job.file) {
      postProcessingPromises.set(job.file, ppPromise);
      ppPromise.finally(() => {
        if (postProcessingPromises.get(job.file) === ppPromise) {
          postProcessingPromises.delete(job.file);
        }
      });
    }
  };

  if (stdoutParser) {
    proc.stdout?.on('data', (b) => stdoutParser.push(b));
    proc.stdout?.on('end', () => stdoutParser.flush());
  }
  proc.stderr?.on('data', (b) => stderrParser.push(b));
  proc.stderr?.on('end', () => stderrParser.flush());
  proc.on('error', (err) => {
    console.warn(`[recorder] @${username} ${job.engine} error:`, err?.message || err);
    markExited(-1, err?.message || String(err));
  });
  proc.on('close', (code) => markExited(code));

  jobs.set(id, job);
  emitJobs(true);

  return {
    id, platform, username, kind: effectiveKind, quality: effectiveQuality,
    audioOnly, audioBitrate, recordChat, format: captureFormat,
    file: relName, eventsFile: (recordChat || wantLiveChat) ? path.basename(eventsFile) : null,
    title: liveTitle,
    reused: false,
  };
}

async function stopJob(id) {
  const job = jobs.get(id);
  if (!job) return null;
  cancelPendingRetry(job.username, job.platform);
  job.manualStop = true;
  if (job.exited) return { ok: true, alreadyExited: true, username: job.username };

  job.stopping = true;
  stopJobProcess(job);

  const finished = await new Promise((resolve) => {
    let done = false;
    let timer;
    const finish = (graceful) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(graceful);
    };
    job.proc.once('exit', () => finish(true));
    job.proc.once('error', () => finish(true));
    timer = setTimeout(() => finish(false), 8000);
    timer.unref?.();
  });

  if (!finished && !job.exited) {
    try { job.proc.kill('SIGKILL'); } catch {}
    await new Promise((resolve) => {
      if (job.exited) return resolve();
      let done = false;
      const doneFn = () => { if (!done) { done = true; clearTimeout(t); resolve(); } };
      job.proc.once('close', doneFn);
      job.proc.once('exit', doneFn);
      const t = setTimeout(doneFn, 1500);
      t.unref?.();
    });
  }

  let size = null;
  try { size = fs.statSync(job.captureFile || job.file).size; } catch {}
  emitJobs(true);
  return {
    ok: true, graceful: finished,
    file: job.relName || path.basename(job.file), sizeBytes: size,
    username: job.username,
  };
}

function getJobsList() {
  const out = [];
  const sizeCache = new Map();
  for (const j of jobs.values()) {
    const activeTarget = j.captureFile || j.file;
    let size;
    if (j.exited && j.finalSizeBytes !== undefined) {
      size = j.finalSizeBytes;
    } else {
      size = sizeCache.get(activeTarget);
      if (size === undefined) {
        try { size = fs.statSync(activeTarget).size; } catch { size = null; }
        sizeCache.set(activeTarget, size);
      }
    }
    out.push({
      id: j.id,
      platform: j.platform || 'tiktok',
      username: j.username,
      kind: j.kind,
      quality: j.quality,
      recordChat: j.recordChat !== false,
      format: j.captureFormat || 'mp4',
      file: j.relName || path.basename(j.file),
      startedAt: j.startedAt,
      exitedAt: j.exitedAt ?? null,
      exited: j.exited,
      exitCode: j.exitCode ?? null,
      sizeBytes: size,
      retryCount: j.retryCount || 0,
      part: j.part || 1,
      stats: !j.exited ? j.stats : null,
      lastErr: j.exited ? j.lastErr || null : null,
    });
  }
  out.sort((a, b) => b.startedAt - a.startedAt);
  return out;
}

async function shutdownAll() {
  shuttingDown = true;
  for (const t of pendingRetries.values()) clearTimeout(t);
  pendingRetries.clear();
  shutdownLiveClipProcs();
  const waiters = [];
  for (const j of jobs.values()) {
    j.manualStop = true;
    if (!j.exited) {
      j.stopping = true;
      stopJobProcess(j);
      waiters.push(new Promise((resolve) => {
        let done = false;
        let timer;
        const finish = (kill) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (kill && !j.exited) {
            try { j.proc.kill('SIGKILL'); } catch {}
            const killDone = () => resolve();
            j.proc.once('close', killDone);
            j.proc.once('exit', killDone);
            const kt = setTimeout(killDone, 1000);
            kt.unref?.();
            return;
          }
          resolve();
        };
        j.proc.once('exit', () => finish(false));
        j.proc.once('error', () => finish(false));
        timer = setTimeout(() => finish(true), 6000);
        timer.unref?.();
      }));
    }
  }
  await Promise.all(waiters);
}

module.exports = {
  getRecordingsDir,
  MAX_CONCURRENT_JOBS,
  recorderEvents,
  startRecording,
  stopJob,
  cutLiveClip,
  cutLiveClipFromFile,
  getJobsList,
  hasActiveJobFor,
  activeFilePaths,
  shutdownAll,
  getNextRetryAttempt,
  isJobStalled,
  createStderrParser,
  createYtDlpProgressParser,
  buildCanonicalTargetUrl,
  buildYtDlpRecordArgs,
  shouldExposeStderrOnExit,
};

Object.defineProperty(module.exports, 'RECORDINGS_DIR', {
  enumerable: true,
  get: getRecordingsDir,
});
