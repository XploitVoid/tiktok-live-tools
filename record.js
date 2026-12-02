// record.js — Record a live TikTok stream to an MP4 file via ffmpeg.
// Usage: node record.js <username> [outputDir]
//   e.g. node record.js tv_asahi_news ./recordings
//
// Requires ffmpeg installed and on PATH.
// Stop recording with Ctrl+C — ffmpeg will finalize the file cleanly.

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { spawn } = require('child_process');
const fs = require('fs');
const { getProvider, parseChannelInput } = require('./lib/providers');
const { resolveFfmpeg, buildRecordArgs } = require('./lib/ffmpeg');
const { safeChannelSlug, isValidStreamUrl, assertPublicDns, safeError } = require('./lib/utils');
const { getProxyAgent, getFfmpegProxyEnv } = require('./lib/proxy-config');
const stealth = require('./lib/stealth');
const { startYouTubeAdaptivePump } = require('./lib/youtube-live-pump');
const youtube = require('./lib/providers/youtube');

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function main() {
  const { platform, username } = parseChannelInput(process.argv[2], 'tiktok');
  const rawOutDir = process.argv[3] || './recordings';
  if (!username) {
    console.error('Usage: node record.js <channel_or_url> [outputDir]');
    process.exit(2);
  }
  if (rawOutDir.startsWith('-')) {
    console.error('Invalid output directory path');
    process.exit(2);
  }
  const outDir = path.resolve(rawOutDir);
  stealth.assertStealthTransportAllowed(platform);
  const provider = getProvider(platform);

  const apiData = await provider.fetchLiveStatus(username);
  if (!provider.isLive(apiData)) {
    console.error(`${platform}:${username} is not live right now.`);
    process.exit(1);
  }

  const streams = provider.extractStreamUrls(apiData);
  const pick = provider.pickPreferredStream(streams);
  if (!pick) {
    console.error('Could not extract a stream URL from API response.');
    process.exit(2);
  }
  if (!isValidStreamUrl(pick.url) || (pick.audioUrl && !isValidStreamUrl(pick.audioUrl))) {
    console.error('Stream URL has invalid protocol.');
    process.exit(2);
  }
  if (!getProxyAgent()) {
    try {
      await assertPublicDns(new URL(pick.url).hostname);
      if (pick.audioUrl) await assertPublicDns(new URL(pick.audioUrl).hostname);
    } catch {
      console.error('Stream host resolved to disallowed IP.');
      process.exit(2);
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const slug = safeChannelSlug(platform, username);
  const baseName = platform === 'tiktok' ? slug : `${platform}_${slug}`;
  const outFile = path.join(outDir, `${baseName}_${timestamp()}.mp4`);
  const summary = provider.buildSummary(username, apiData, streams);
  const ffmpegBin = resolveFfmpeg();
  let adaptivePump = null;
  if (pick.kind === 'yt_adaptive') {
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
      : youtube.extractVideoIdFromAdaptiveUrl(pick.url || pick.audioUrl);
    const videoItag = Number.isFinite(Number(pick.itag)) && Number(pick.itag) > 0
      ? Number(pick.itag)
      : parseItag(pick.url);
    const audioItag = Number.isFinite(Number(pick.audioItag)) && Number(pick.audioItag) > 0
      ? Number(pick.audioItag)
      : parseItag(pick.audioUrl);
    const refreshUrls = ytVideoId
      ? async () => youtube.refreshAdaptiveUrls({
          videoId: ytVideoId,
          quality: pick.quality || null,
          videoItag,
          audioItag,
        })
      : null;
    adaptivePump = await startYouTubeAdaptivePump({
      videoUrl: pick.url,
      audioUrl: pick.audioUrl || null,
      videoMime: pick.mimeType || 'video/webm',
      audioMime: pick.audioMimeType || 'audio/mp4',
      targetDurationSec: pick.targetDurationSec || 5,
      refreshUrls,
    });
  } else {
    stealth.assertStealthTransportAllowed(platform, { transport: 'ffmpeg' });
  }
  const closePump = () => {
    if (adaptivePump) {
      try { adaptivePump.close(); } catch {}
      adaptivePump = null;
    }
  };

  console.log(`▶ Recording ${platform}:${username} (${pick.kind}/${pick.quality})`);
  console.log(`  Title:  ${summary?.title || apiData?.liveRoom?.title || '(no title)'}`);
  console.log(`  Source: ${pick.url}`);
  console.log(`  Output: ${outFile}`);
  console.log(`  ffmpeg: ${ffmpegBin}`);
  console.log(`  Press Ctrl+C to stop.\n`);

  const args = buildRecordArgs({
    ...pick,
    url: adaptivePump?.videoUrl || pick.url,
    audioUrl: adaptivePump?.audioUrl ?? pick.audioUrl,
    referer: pick.referer || apiData?.referer || provider.referer || 'https://www.tiktok.com/',
    httpHeaders: pick.httpHeaders || null,
    platform,
  }, outFile, []);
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

  const ff = spawn(ffmpegBin, args, {
    stdio: ['pipe', 'inherit', 'inherit'],
    env: spawnEnv,
  });
  ff.stdin?.on('error', () => {});

  let stopping = false;
  const stop = () => {
    if (stopping || ff.killed) return;
    stopping = true;
    try {
      if (ff.stdin && !ff.stdin.destroyed && !ff.stdin.writableEnded) {
        ff.stdin.write('q');
        ff.stdin.end();
      }
    } catch {}
    // Force-kill only if ffmpeg doesn't finalize within 8s.
    setTimeout(() => { try { ff.kill('SIGKILL'); } catch {} }, 8000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  ff.on('exit', (code) => {
    closePump();
    console.log(`\nffmpeg exited with code ${code}. File: ${outFile}`);
    process.exit(code === null ? (stopping ? 0 : 1) : code);
  });
  ff.on('error', (err) => {
    closePump();
    console.error('Failed to start ffmpeg. Is it installed and on PATH?');
    console.error(err.message);
    process.exit(2);
  });
}

main().catch((e) => {
  console.error('Error:', safeError(e));
  process.exit(2);
});
