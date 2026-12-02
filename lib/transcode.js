// lib/transcode.js — H.264 encoder detection and ffmpeg transcode arguments.
// Hardware-accelerated paths drop CPU usage from ~40% to ~5% per stream.

const { spawnSync } = require('child_process');
const { resolveFfmpeg } = require('./ffmpeg');
const { getFfmpegProxyArgs } = require('./proxy-config');
const { isPlatformStealth, getStealthUserAgent, getStealthProfile, formatFfmpegHeaders } = require('./stealth');
const { getDynamicCdnPlatform } = require('./utils');

const MAX_CONCURRENT_TRANSCODES = 5;
const transcodeProcs = new Set();

let h264Encoder = null;

// Detect best available H.264 encoder once at startup without invoking a shell.
function detectH264Encoder() {
  try {
    const ffmpegBin = resolveFfmpeg();
    const probe = spawnSync(ffmpegBin, ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    if (probe.status !== 0 || !probe.stdout) return 'libx264';
    const out = probe.stdout;
    // Probe order: NVIDIA NVENC > Intel QSV > AMD AMF > CPU libx264
    for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
      if (new RegExp(`\\b${enc}\\b`).test(out)) {
        // Verify it actually runs (e.g. NVENC requires NVIDIA driver loaded)
        const test = spawnSync(
          ffmpegBin,
          [
            '-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'color=size=128x128:rate=1',
            '-frames:v', '1', '-c:v', enc, '-f', 'null', '-',
          ],
          { stdio: 'ignore', timeout: 5000 }
        );
        if (test.status === 0) return enc;
      }
    }
  } catch { /* fall through to libx264 */ }
  return 'libx264';
}

function getEncoder() {
  if (!h264Encoder) h264Encoder = detectH264Encoder();
  return h264Encoder;
}

function inferPlatformFromHost(target) {
  try {
    const h = new URL(String(target || '')).hostname.toLowerCase();
    if (h === 'ttvnw.net' || h.endsWith('.ttvnw.net') || h === 'jtvnw.net' || h.endsWith('.jtvnw.net')) return 'twitch';
    if (h === 'googlevideo.com' || h.endsWith('.googlevideo.com') || h === 'ytimg.com' || h.endsWith('.ytimg.com') || h === 'ggpht.com' || h.endsWith('.ggpht.com')) return 'youtube';
    if (h === 'live-video.net' || h.endsWith('.live-video.net') || h === 'kick.com' || h.endsWith('.kick.com')) return 'kick';
    if (h === 'sooplive.co.kr' || h.endsWith('.sooplive.co.kr') || h === 'afreecatv.com' || h.endsWith('.afreecatv.com') || h === 'afreeca.tv' || h.endsWith('.afreeca.tv') || h === 'sooplive.com' || h.endsWith('.sooplive.com') || h === 'sooplive-cdn.com' || h.endsWith('.sooplive-cdn.com')) return 'soop';
    if (h === 'chzzk.naver.com' || h.endsWith('.chzzk.naver.com') || h === 'pstatic.net' || h.endsWith('.pstatic.net') || h === 'navercdn.com' || h.endsWith('.navercdn.com') || h === 'ncloudstorage.com' || h.endsWith('.ncloudstorage.com') || h === 'livecloud-thumb.akamaized.net') return 'chzzk';
    if (h === 'bilibili.com' || h.endsWith('.bilibili.com') || h === 'bilivideo.com' || h.endsWith('.bilivideo.com') || h === 'bilivideo.cn' || h.endsWith('.bilivideo.cn') || h === 'hdslb.com' || h.endsWith('.hdslb.com') || h === 'bilicdn1.com' || h.endsWith('.bilicdn1.com')) return 'bilibili';
    if (h === 'twitcasting.tv' || h.endsWith('.twitcasting.tv') || h === 'twitcasting.jp' || h.endsWith('.twitcasting.jp')) return 'twitcast';
    if (h === 'rumble.com' || h.endsWith('.rumble.com') || h === 'rumble.cloud' || h.endsWith('.rumble.cloud') || h === 'rmbl.ws' || h.endsWith('.rmbl.ws') || h === '1a-1791.com' || h.endsWith('.1a-1791.com')) return 'rumble';
    if (h === '17.live' || h.endsWith('.17.live') || h === '17app.co' || h.endsWith('.17app.co') || h === '17media.jp' || h.endsWith('.17media.jp') || h === '17media.tw' || h.endsWith('.17media.tw') || h === '17cdn.net' || h.endsWith('.17cdn.net')) return '17live';
    if (h === 'younow.com' || h.endsWith('.younow.com') || h === 'younow.tv' || h.endsWith('.younow.tv')) return 'younow';
    if (h === 'mixch.tv' || h.endsWith('.mixch.tv') || h === 'mixch.jp' || h.endsWith('.mixch.jp')) return 'mixch';
    if (h === 'rutube.ru' || h.endsWith('.rutube.ru') || h === 'rtbcdn.ru' || h.endsWith('.rtbcdn.ru') || h === 'rutubelist.ru' || h.endsWith('.rutubelist.ru')) return 'rutube';
    if (
      h === 'x.com' || h.endsWith('.x.com') || h === 'twitter.com' || h.endsWith('.twitter.com') ||
      h === 'twimg.com' || h.endsWith('.twimg.com') || h === 'pscp.tv' || h.endsWith('.pscp.tv') || h === 'periscope.tv' || h.endsWith('.periscope.tv') ||
      h === 'douyin.com' || h.endsWith('.douyin.com') || h === 'douyincdn.com' || h.endsWith('.douyincdn.com') || h === 'douyinpic.com' || h.endsWith('.douyinpic.com') || h === 'douyinvod.com' || h.endsWith('.douyinvod.com') || h === 'bytecdn.cn' || h.endsWith('.bytecdn.cn') || h === 'bytedance.com' || h.endsWith('.bytedance.com') ||
      h === 'douyu.com' || h.endsWith('.douyu.com') || h === 'douyucdn.cn' || h.endsWith('.douyucdn.cn') || h === 'douyucdn2.cn' || h.endsWith('.douyucdn2.cn') || h === 'douyuscdn.com' || h.endsWith('.douyuscdn.com') ||
      h === 'huya.com' || h.endsWith('.huya.com') || h === 'msstatic.com' || h.endsWith('.msstatic.com') || h === 'hycdn.cn' || h.endsWith('.hycdn.cn') ||
      h === 'kwai.com' || h.endsWith('.kwai.com') || h === 'kuaishou.com' || h.endsWith('.kuaishou.com') || h === 'yximgs.com' || h.endsWith('.yximgs.com') || h === 'kwimgs.com' || h.endsWith('.kwimgs.com') || h === 'kwaicdn.com' || h.endsWith('.kwaicdn.com') ||
      h === 'pandalive.co.kr' || h.endsWith('.pandalive.co.kr') || h === 'pandalive.tv' || h.endsWith('.pandalive.tv') ||
      h === 'flextv.co.kr' || h.endsWith('.flextv.co.kr') || h === 'flextv.tv' || h.endsWith('.flextv.tv') ||
      h === 'popkontv.com' || h.endsWith('.popkontv.com') || h === 'popkon.com' || h.endsWith('.popkon.com') ||
      h === 'rplay.live' || h.endsWith('.rplay.live')
    ) return 'ytdlp';
    if (
      h === 'tiktok.com' || h.endsWith('.tiktok.com') ||
      h === 'tiktokv.com' || h.endsWith('.tiktokv.com') ||
      h === 'tiktokcdn.com' || h.endsWith('.tiktokcdn.com') ||
      h === 'tiktokcdn-us.com' || h.endsWith('.tiktokcdn-us.com') ||
      h === 'tiktokcdn-eu.com' || h.endsWith('.tiktokcdn-eu.com') ||
      h === 'tiktokcdn-in.com' || h.endsWith('.tiktokcdn-in.com') ||
      h === 'ttlivecdn.com' || h.endsWith('.ttlivecdn.com') ||
      h === 'ibytedtos.com' || h.endsWith('.ibytedtos.com') ||
      h === 'ibyteimg.com' || h.endsWith('.ibyteimg.com') ||
      h === 'muscdn.com' || h.endsWith('.muscdn.com') ||
      h === 'musical.ly' || h.endsWith('.musical.ly') ||
      h === 'byteoversea.com' || h.endsWith('.byteoversea.com')
    ) return 'tiktok';
    const dynPlatform = getDynamicCdnPlatform(h);
    if (dynPlatform) return dynPlatform;
  } catch {}
  return 'tiktok';
}

function buildTranscodeArgs(target, encoder, opts = {}) {
  let referer = typeof opts?.referer === 'string' && opts.referer.trim()
    ? opts.referer.replace(/[\r\n]/g, '').trim()
    : 'https://www.tiktok.com/';
  if (!opts?.referer) {
    try {
      const h = new URL(String(target || '')).hostname.toLowerCase();
      if (h === 'ttvnw.net' || h.endsWith('.ttvnw.net') || h === 'jtvnw.net' || h.endsWith('.jtvnw.net')) {
        referer = 'https://www.twitch.tv/';
      } else if (
        h === 'googlevideo.com' || h.endsWith('.googlevideo.com') ||
        h === 'ytimg.com' || h.endsWith('.ytimg.com') ||
        h === 'ggpht.com' || h.endsWith('.ggpht.com')
      ) {
        referer = 'https://www.youtube.com/';
      } else if (
        h === 'live-video.net' || h.endsWith('.live-video.net') ||
        h === 'kick.com' || h.endsWith('.kick.com')
      ) {
        referer = 'https://kick.com/';
      } else if (
        h === 'sooplive.co.kr' || h.endsWith('.sooplive.co.kr') ||
        h === 'afreecatv.com' || h.endsWith('.afreecatv.com') ||
        h === 'afreeca.tv' || h.endsWith('.afreeca.tv')
      ) {
        referer = 'https://play.sooplive.co.kr/';
      } else if (
        h === 'sooplive.com' || h.endsWith('.sooplive.com') ||
        h === 'sooplive-cdn.com' || h.endsWith('.sooplive-cdn.com')
      ) {
        referer = 'https://play.sooplive.com/';
      } else if (
        h === 'chzzk.naver.com' || h.endsWith('.chzzk.naver.com') ||
        h === 'pstatic.net' || h.endsWith('.pstatic.net') ||
        h === 'navercdn.com' || h.endsWith('.navercdn.com') ||
        h === 'ncloudstorage.com' || h.endsWith('.ncloudstorage.com') ||
        h === 'livecloud-thumb.akamaized.net'
      ) {
        referer = 'https://chzzk.naver.com/';
      } else if (
        h === 'bilibili.com' || h.endsWith('.bilibili.com') ||
        h === 'bilivideo.com' || h.endsWith('.bilivideo.com') ||
        h === 'bilivideo.cn' || h.endsWith('.bilivideo.cn') ||
        h === 'hdslb.com' || h.endsWith('.hdslb.com') ||
        h === 'bilicdn1.com' || h.endsWith('.bilicdn1.com')
      ) {
        referer = 'https://live.bilibili.com/';
      } else if (
        h === 'twitcasting.tv' || h.endsWith('.twitcasting.tv') ||
        h === 'twitcasting.jp' || h.endsWith('.twitcasting.jp')
      ) {
        referer = 'https://twitcasting.tv/';
      } else if (
        h === 'rumble.com' || h.endsWith('.rumble.com') ||
        h === 'rumble.cloud' || h.endsWith('.rumble.cloud') ||
        h === 'rmbl.ws' || h.endsWith('.rmbl.ws') ||
        h === '1a-1791.com' || h.endsWith('.1a-1791.com')
      ) {
        referer = 'https://rumble.com/';
      } else if (
        h === '17.live' || h.endsWith('.17.live') ||
        h === '17app.co' || h.endsWith('.17app.co') ||
        h === '17media.jp' || h.endsWith('.17media.jp') ||
        h === '17media.tw' || h.endsWith('.17media.tw') ||
        h === '17cdn.net' || h.endsWith('.17cdn.net')
      ) {
        referer = 'https://17.live/';
      } else if (
        h === 'younow.com' || h.endsWith('.younow.com') ||
        h === 'younow.tv' || h.endsWith('.younow.tv')
      ) {
        referer = 'https://www.younow.com/';
      } else if (
        h === 'mixch.tv' || h.endsWith('.mixch.tv') ||
        h === 'mixch.jp' || h.endsWith('.mixch.jp')
      ) {
        referer = 'https://mixch.tv/';
      } else if (
        h === 'rutube.ru' || h.endsWith('.rutube.ru') ||
        h === 'rtbcdn.ru' || h.endsWith('.rtbcdn.ru') ||
        h === 'rutubelist.ru' || h.endsWith('.rutubelist.ru')
      ) {
        referer = 'https://rutube.ru/';
      } else if (
        h === 'x.com' || h.endsWith('.x.com') || h === 'twitter.com' || h.endsWith('.twitter.com') ||
        h === 'twimg.com' || h.endsWith('.twimg.com') || h === 'pscp.tv' || h.endsWith('.pscp.tv') || h === 'periscope.tv' || h.endsWith('.periscope.tv')
      ) {
        referer = 'https://x.com/';
      } else if (
        h === 'douyin.com' || h.endsWith('.douyin.com') || h === 'douyincdn.com' || h.endsWith('.douyincdn.com') ||
        h === 'douyinpic.com' || h.endsWith('.douyinpic.com') || h === 'douyinvod.com' || h.endsWith('.douyinvod.com') ||
        h === 'bytecdn.cn' || h.endsWith('.bytecdn.cn') || h === 'bytedance.com' || h.endsWith('.bytedance.com')
      ) {
        referer = 'https://live.douyin.com/';
      } else if (
        h === 'douyu.com' || h.endsWith('.douyu.com') || h === 'douyucdn.cn' || h.endsWith('.douyucdn.cn') ||
        h === 'douyucdn2.cn' || h.endsWith('.douyucdn2.cn') || h === 'douyuscdn.com' || h.endsWith('.douyuscdn.com')
      ) {
        referer = 'https://www.douyu.com/';
      } else if (
        h === 'huya.com' || h.endsWith('.huya.com') || h === 'msstatic.com' || h.endsWith('.msstatic.com') || h === 'hycdn.cn' || h.endsWith('.hycdn.cn')
      ) {
        referer = 'https://www.huya.com/';
      } else if (
        h === 'kwai.com' || h.endsWith('.kwai.com') || h === 'kuaishou.com' || h.endsWith('.kuaishou.com') ||
        h === 'yximgs.com' || h.endsWith('.yximgs.com') || h === 'kwimgs.com' || h.endsWith('.kwimgs.com') || h === 'kwaicdn.com' || h.endsWith('.kwaicdn.com')
      ) {
        referer = 'https://live.kuaishou.com/';
      } else if (h === 'pandalive.co.kr' || h.endsWith('.pandalive.co.kr') || h === 'pandalive.tv' || h.endsWith('.pandalive.tv')) {
        referer = 'https://www.pandalive.co.kr/';
      } else if (h === 'flextv.co.kr' || h.endsWith('.flextv.co.kr') || h === 'flextv.tv' || h.endsWith('.flextv.tv')) {
        referer = 'https://www.flextv.co.kr/';
      } else if (h === 'popkontv.com' || h.endsWith('.popkontv.com') || h === 'popkon.com' || h.endsWith('.popkon.com')) {
        referer = 'https://www.popkontv.com/';
      } else if (h === 'rplay.live' || h.endsWith('.rplay.live')) {
        referer = 'https://rplay.live/';
      }
    } catch {}
  }
  const platform = opts?.platform || inferPlatformFromHost(target);
  const proxyArgs = opts?.useEnvProxy ? [] : getFfmpegProxyArgs();
  const stealthOn = isPlatformStealth(platform);
  const profile = stealthOn ? getStealthProfile({ isAnon: true, platform, scopeKey: String(target || '') }) : null;
  const headersStr = profile
    ? formatFfmpegHeaders({
        Referer: referer,
        'Accept-Language': profile.acceptLanguage,
        ...(profile.secChUa ? {
          'Sec-CH-UA': profile.secChUa,
          'Sec-CH-UA-Mobile': profile.secChUaMobile || '?0',
          'Sec-CH-UA-Platform': profile.secChUaPlatform || '"Windows"',
        } : {}),
      })
    : `Referer: ${referer}\r\n`;
  const audioUrl = typeof opts?.audioUrl === 'string' && opts.audioUrl.trim() ? opts.audioUrl.trim() : '';
  const buildInputOpts = (inputTarget) => {
    const isHttp = /^https?:\/\//i.test(String(inputTarget || ''));
    const isLoopback = /^http:\/\/127\.0\.0\.1:/i.test(String(inputTarget || ''));
    return [
      ...(isHttp ? ['-protocol_whitelist', 'https,http,httpproxy,tcp,tls,crypto'] : []),
      '-user_agent', profile ? profile.userAgent : getStealthUserAgent(false),
      '-headers', headersStr,
      ...(isLoopback ? [] : proxyArgs),
      '-probesize', isLoopback ? '5M' : '1M',
      '-analyzeduration', isLoopback ? '5000000' : '2000000',
      '-fflags', '+genpts+discardcorrupt',
    ];
  };
  const common = [
    '-hide_banner', '-loglevel', 'error',
    ...buildInputOpts(target),
    '-i', target,
    ...(audioUrl ? [...buildInputOpts(audioUrl), '-i', audioUrl, '-map', '0:v:0', '-map', '1:a:0?'] : []),
  ];
  const audio = ['-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '128k', '-ar', '44100'];
  const output = ['-avoid_negative_ts', 'make_zero', '-f', 'flv', '-flvflags', 'no_duration_filesize', 'pipe:1'];

  if (encoder === 'h264_nvenc') {
    return [...common,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',  // ensure even dims + NVENC-compatible 8-bit 4:2:0 format
      '-c:v', 'h264_nvenc',
      '-preset', 'p2',          // fast low-latency preset
      '-tune', 'll',            // low-latency
      '-bf', '0',               // no B-frames for smooth MSE / flv.js playback
      '-rc', 'vbr',
      '-b:v', '4M', '-maxrate', '6M', '-bufsize', '8M',
      '-profile:v', 'high',
      '-g', '30',
      ...audio, ...output];
  }
  if (encoder === 'h264_qsv') {
    return [...common,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'h264_qsv',
      '-preset', 'veryfast',
      '-global_quality', '23',
      '-look_ahead', '0',
      '-bf', '0',
      '-profile:v', 'high', '-level', '52',
      '-g', '30',
      ...audio, ...output];
  }
  if (encoder === 'h264_amf') {
    return [...common,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'h264_amf',
      '-quality', 'speed',
      '-rc', 'cqp', '-qp_i', '23', '-qp_p', '25',
      '-bf', '0',
      '-profile:v', 'high', '-level', '5.2',
      '-g', '30',
      ...audio, ...output];
  }
  // libx264 fallback (CPU)
  return [...common,
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-profile:v', 'main', '-level', '5.2',
    '-pix_fmt', 'yuv420p',
    '-bf', '0',
    '-g', '30',
    ...audio, ...output];
}

function isYouTubeLiveAdaptiveUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host !== 'googlevideo.com' && !host.endsWith('.googlevideo.com')) return false;
    if (!/\/videoplayback\b/i.test(u.pathname) || /\.m3u8(\?|$)/i.test(u.pathname)) return false;
    const isLive = u.searchParams.get('live') === '1' || u.searchParams.get('source') === 'yt_live_broadcast';
    return isLive && !u.searchParams.has('sq');
  } catch {
    return false;
  }
}

const ENCODER_LABELS = {
  h264_nvenc: 'NVIDIA NVENC (GPU)',
  h264_qsv: 'Intel Quick Sync (iGPU)',
  h264_amf: 'AMD AMF (GPU)',
  libx264: 'libx264 (CPU)',
};

function shutdownTranscodes() {
  for (const proc of transcodeProcs) {
    try { proc.kill('SIGKILL'); } catch {}
  }
  transcodeProcs.clear();
}

module.exports = {
  MAX_CONCURRENT_TRANSCODES,
  transcodeProcs,
  getEncoder,
  inferPlatformFromHost,
  isYouTubeLiveAdaptiveUrl,
  buildTranscodeArgs,
  ENCODER_LABELS,
  shutdownTranscodes,
};
