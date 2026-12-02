// routes/transcode.js — Live HEVC/AV1/1080p -> H.264 FLV transcoding endpoint (/api/transcode).

const { Router } = require('express');
const { spawn } = require('child_process');
const { resolveFfmpeg, isFfmpegAvailable } = require('../lib/ffmpeg');
const { isAllowedProxyUrl, assertPublicDns, safeError, sanitizeQuality } = require('../lib/utils');
const { getProxyAgent, getFfmpegProxyEnv } = require('../lib/proxy-config');
const { getStealthMode, isPlatformStealth, assertStealthTransportAllowed } = require('../lib/stealth');
const {
  MAX_CONCURRENT_TRANSCODES,
  transcodeProcs,
  getEncoder,
  inferPlatformFromHost,
  isYouTubeLiveAdaptiveUrl,
  buildTranscodeArgs,
} = require('../lib/transcode');
const youtube = require('../lib/providers/youtube');
const { startYouTubeAdaptivePump } = require('../lib/youtube-live-pump');
const { resolveRefererForHost } = require('../lib/hls-proxy');

const router = Router();
const MAX_TRANSCODES_PER_IP = 3;
const transcodeCountByIp = new Map();
let pendingTranscodes = 0;

async function resolveSafeTranscodeTarget(initialUrl) {
  let cur = initialUrl;
  if (getProxyAgent()) return cur;
  for (let hop = 0; hop < 4; hop++) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 2000);
    t.unref?.();
    let res;
    try {
      res = await fetch(cur, { method: 'HEAD', redirect: 'manual', signal: ac.signal });
      res.body?.cancel?.().catch(() => {});
    } catch {
      return cur;
    } finally {
      clearTimeout(t);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return cur;
      let next;
      try { next = new URL(loc, cur).toString(); } catch { throw new Error('invalid redirect URL'); }
      if (!isAllowedProxyUrl(next)) throw new Error('redirect to disallowed host');
      await assertPublicDns(new URL(next).hostname);
      cur = next;
      continue;
    }
    return cur;
  }
  throw new Error('too many redirects');
}

router.get('/api/transcode', async (req, res) => {
  const target = req.query.url;
  const audioTarget = req.query.audioUrl;
  if (typeof target !== 'string' || !isAllowedProxyUrl(target)) {
    return res.status(400).send('invalid url');
  }
  if (audioTarget !== undefined && audioTarget !== '' && (typeof audioTarget !== 'string' || !isAllowedProxyUrl(audioTarget))) {
    return res.status(400).send('invalid audioUrl');
  }
  if (!isFfmpegAvailable()) {
    return res.status(503).json({ error: 'ffmpeg is not installed on the server (required for HEVC/1080p transcode)' });
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const ipActive = transcodeCountByIp.get(ip) || 0;
  if (ipActive >= MAX_TRANSCODES_PER_IP || (transcodeProcs.size + pendingTranscodes) >= MAX_CONCURRENT_TRANSCODES) {
    return res.status(429).send('max concurrent transcodes reached');
  }

  const isYtAdaptiveVideo = isYouTubeLiveAdaptiveUrl(target);
  const isYtAdaptiveAudio = typeof audioTarget === 'string' && Boolean(audioTarget) && isYouTubeLiveAdaptiveUrl(audioTarget);
  const allInputsPumped = isYtAdaptiveVideo && (!audioTarget || isYtAdaptiveAudio);
  const proxyActive = Boolean(getProxyAgent());
  let safeTarget = target;
  let safeAudioTarget = '';
  try {
    const plat = inferPlatformFromHost(target);
    const stealthActive = getStealthMode() || isPlatformStealth(plat);
    assertStealthTransportAllowed(plat, {
      forceAnon: stealthActive,
      transport: allInputsPumped ? 'http' : 'ffmpeg',
    });
    if (!proxyActive) {
      await assertPublicDns(new URL(target).hostname);
    }
    safeTarget = isYtAdaptiveVideo ? target : await resolveSafeTranscodeTarget(target);
    if (typeof audioTarget === 'string' && audioTarget) {
      if (!proxyActive) {
        await assertPublicDns(new URL(audioTarget).hostname);
      }
      safeAudioTarget = isYtAdaptiveAudio
        ? audioTarget
        : await resolveSafeTranscodeTarget(audioTarget);
    }
  } catch (e) {
    return res.status(e?.status || 400).send(safeError(e));
  }

  // Re-check limits and client socket after async DNS lookup to close race conditions
  if (res.destroyed || res.writableEnded) return;
  const ipActiveAfter = transcodeCountByIp.get(ip) || 0;
  if (ipActiveAfter >= MAX_TRANSCODES_PER_IP || (transcodeProcs.size + pendingTranscodes) >= MAX_CONCURRENT_TRANSCODES) {
    return res.status(429).send('max concurrent transcodes reached');
  }

  let proc;
  let adaptivePump = null;
  let cleaned = false;
  pendingTranscodes++;
  transcodeCountByIp.set(ip, ipActiveAfter + 1);
  let pendingReserved = true;
  let counted = true;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (pendingReserved) {
      pendingReserved = false;
      pendingTranscodes = Math.max(0, pendingTranscodes - 1);
    }
    if (proc && !proc.killed) {
      try { proc.kill('SIGKILL'); } catch {}
    }
    if (proc) transcodeProcs.delete(proc);
    if (adaptivePump) {
      try { adaptivePump.close(); } catch {}
      adaptivePump = null;
    }
    if (counted) {
      counted = false;
      const cur = transcodeCountByIp.get(ip) || 1;
      if (cur <= 1) transcodeCountByIp.delete(ip);
      else transcodeCountByIp.set(ip, cur - 1);
    }
    console.log(`[transcode] end (${transcodeProcs.size}/${MAX_CONCURRENT_TRANSCODES})`);
  };

  try {
    const ffmpegBin = resolveFfmpeg();
    const encoder = getEncoder();
    const plat = inferPlatformFromHost(safeTarget);
    const targetHost = new URL(safeTarget).hostname.toLowerCase();
    const referer = resolveRefererForHost(targetHost);
    if (isYtAdaptiveVideo || isYtAdaptiveAudio) {
      const videoMime = isYtAdaptiveVideo
        ? (new URL(safeTarget).searchParams.get('mime') || 'video/webm')
        : 'video/webm';
      const audioMime = isYtAdaptiveAudio
        ? (new URL(safeAudioTarget).searchParams.get('mime') || 'audio/mp4')
        : 'audio/mp4';
      const rawYtVid = typeof req.query.ytVideoId === 'string' ? req.query.ytVideoId.trim() : '';
      const ytVideoId = /^[A-Za-z0-9_-]{11}$/.test(rawYtVid)
        ? rawYtVid
        : youtube.extractVideoIdFromAdaptiveUrl(isYtAdaptiveVideo ? safeTarget : safeAudioTarget);
      const ytQuality = typeof req.query.ytQuality === 'string'
        ? sanitizeQuality(req.query.ytQuality, null)
        : null;
      const parseItag = (u) => {
        try {
          const n = Number(new URL(u).searchParams.get('itag'));
          return Number.isFinite(n) && n > 0 ? n : null;
        } catch {
          return null;
        }
      };
      const videoItag = isYtAdaptiveVideo ? parseItag(safeTarget) : null;
      const audioItag = isYtAdaptiveAudio ? parseItag(safeAudioTarget) : null;
      const ytForceAnon = getStealthMode() || isPlatformStealth('youtube');
      const refreshUrls = ytVideoId
        ? () => youtube.refreshAdaptiveUrls({
            videoId: ytVideoId,
            quality: ytQuality || null,
            videoItag,
            audioItag,
            forceAnon: ytForceAnon,
          })
        : null;
      adaptivePump = await startYouTubeAdaptivePump({
        videoUrl: isYtAdaptiveVideo ? safeTarget : null,
        audioUrl: isYtAdaptiveAudio ? safeAudioTarget : null,
        videoMime,
        audioMime,
        refreshUrls,
      });
      if (res.destroyed || res.writableEnded) {
        cleanup();
        return;
      }
    }
    const ffmpegTarget = (adaptivePump && adaptivePump.videoUrl) ? adaptivePump.videoUrl : safeTarget;
    const ffmpegAudioTarget = (adaptivePump && adaptivePump.audioUrl) ? adaptivePump.audioUrl : safeAudioTarget;
    const needsFfmpegProxy = !isYtAdaptiveVideo || (Boolean(safeAudioTarget) && !isYtAdaptiveAudio);
    const proxyEnv = needsFfmpegProxy ? getFfmpegProxyEnv() : {};
    const spawnEnv = Object.keys(proxyEnv).length > 0 ? { ...process.env, ...proxyEnv } : { ...process.env };
    if (adaptivePump && (!spawnEnv.no_proxy || !spawnEnv.no_proxy.includes('127.0.0.1'))) {
      const existing = String(spawnEnv.no_proxy || spawnEnv.NO_PROXY || '').trim();
      const parts = existing ? existing.split(',').map((s) => s.trim()).filter(Boolean) : [];
      for (const h of ['127.0.0.1', 'localhost', '::1']) {
        if (!parts.some((p) => p.toLowerCase() === h)) parts.push(h);
      }
      spawnEnv.no_proxy = parts.join(',');
      spawnEnv.NO_PROXY = spawnEnv.no_proxy;
    }

    let headersWritten = false;
    let totalBytes = 0;
    const ensureHeaders = () => {
      if (headersWritten || res.headersSent) return;
      headersWritten = true;
      res.setHeader('content-type', 'video/x-flv');
      res.setHeader('cache-control', 'no-store');
    };

    res.on('drain', () => {
      if (proc && !proc.killed) {
        try { proc.stdout.resume(); } catch {}
      }
    });
    res.on('close', cleanup);
    res.on('error', cleanup);

    const startFfmpeg = (activeEncoder, allowFallback) => {
      try {
        const args = buildTranscodeArgs(ffmpegTarget, activeEncoder, {
          referer,
          platform: plat,
          ...(ffmpegAudioTarget ? { audioUrl: ffmpegAudioTarget } : {}),
          useEnvProxy: needsFfmpegProxy,
        });
        const currentProc = spawn(ffmpegBin, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: spawnEnv,
        });
        proc = currentProc;
        transcodeProcs.add(currentProc);
        if (pendingReserved) {
          pendingReserved = false;
          pendingTranscodes = Math.max(0, pendingTranscodes - 1);
        }
        console.log(`[transcode] start enc=${activeEncoder} (${transcodeProcs.size}/${MAX_CONCURRENT_TRANSCODES})`);

        currentProc.stdout.on('data', (chunk) => {
          if (cleaned || currentProc !== proc || res.destroyed || res.writableEnded) return;
          ensureHeaders();
          totalBytes += chunk.length;
          if (!res.write(chunk)) {
            currentProc.stdout.pause();
          }
        });
        currentProc.stdout.on('error', () => {
          if (cleaned || currentProc !== proc) return;
          cleanup();
          if (!res.headersSent) res.status(502).type('text/plain').send('transcode failed');
          else if (!res.writableEnded) res.end();
        });

        let stderrTail = '';
        currentProc.stderr.on('data', (b) => { stderrTail = (stderrTail + b.toString()).slice(-1000); });

        let handledExit = false;
        const handleExitOrError = (isError, codeOrErr) => {
          if (handledExit || currentProc !== proc) return;
          handledExit = true;
          transcodeProcs.delete(currentProc);

          if (
            !cleaned &&
            !res.headersSent &&
            !res.destroyed &&
            !res.writableEnded &&
            totalBytes === 0 &&
            allowFallback &&
            activeEncoder !== 'libx264'
          ) {
            const reason = isError ? (codeOrErr?.message || codeOrErr) : `exit ${codeOrErr}`;
            console.warn(`[transcode] ${activeEncoder} failed (${reason}), falling back to libx264: ${stderrTail}`);
            startFfmpeg('libx264', false);
            return;
          }

          if (isError) {
            console.warn('[transcode] ffmpeg spawn error:', codeOrErr?.message || codeOrErr);
          } else if (!cleaned && codeOrErr !== 0 && codeOrErr !== null) {
            console.warn('[transcode] ffmpeg exit', codeOrErr, stderrTail);
          }

          cleanup();
          if (!res.headersSent) {
            if (!isError && codeOrErr === 0 && totalBytes > 0) {
              res.status(200).end();
            } else {
              res.status(502).type('text/plain').send('transcode failed');
            }
          } else if (!res.writableEnded) {
            res.end();
          }
        };

        currentProc.on('error', (err) => handleExitOrError(true, err));
        currentProc.on('close', (code) => handleExitOrError(false, code));
      } catch (e) {
        cleanup();
        if (!res.headersSent) res.status(502).type('text/plain').send(safeError(e));
        else if (!res.writableEnded) res.end();
      }
    };

    startFfmpeg(encoder, encoder !== 'libx264');
  } catch (e) {
    console.warn('[transcode] setup failed:', safeError(e));
    cleanup();
    if (!res.headersSent) res.status(502).send(safeError(e));
    else if (!res.writableEnded) res.end();
  }
});

module.exports = router;
