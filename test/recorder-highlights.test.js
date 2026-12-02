// test/recorder-highlights.test.js — Recorder args/parsers, live clips, Auto Highlights v2, proxy, SSE, and settings integration tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebcastEvent } = require('tiktok-live-connector');
const settings = require('../lib/settings');
const proxyConfig = require('../lib/proxy-config');
const storage = require('../lib/storage');
const { ChatSession, chatEvents } = require('../lib/chat');

test('settings and proxy-config validate, mask, and build HTTP/SOCKS5 agents', () => {
  assert.equal(settings.isValidProxyUrl('http://user:pass@1.2.3.4:8080'), true);
  assert.equal(settings.isValidProxyUrl('socks5://1.2.3.4:1080'), true);
  assert.equal(settings.isValidProxyUrl('ftp://1.2.3.4:21'), false);
  assert.equal(settings.isValidProxyUrl('not-a-url'), false);

  const masked = settings.maskProxyUrl('http://alice:supersecret@proxy.example.com:8080');
  assert.equal(masked.includes('supersecret'), false);
  assert.match(masked, /proxy\.example\.com:8080/);

  const httpAgent = proxyConfig.getProxyAgent('http://proxy.example.com:8080');
  assert.ok(httpAgent);
  const socksAgent = proxyConfig.getProxyAgent('socks5://proxy.example.com:1080');
  assert.ok(socksAgent);
});

test('SSE /api/events/stream and /api/settings HTTP integration', async () => {
  const port = 39124;
  const root = path.resolve(__dirname, '..');
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      QUIET_LOGS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true);

    // Settings GET & invalid proxy rejection
    const sRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(sRes.status, 200);
    const sJson = await sRes.json();
    assert.equal(typeof sJson.settings.minFreeGb, 'number');
    assert.equal(typeof sJson.disk.recordingsBytes, 'number');

    const badProxy = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxyUrl: 'javascript:alert(1)' }),
    });
    assert.equal(badProxy.status, 400);

    // SSE stream returns event: jobs and event: watch_list
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events/stream?channels=jobs,watch`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const reader = sseRes.body.getReader();
    let text = '';
    while (!text.includes('event: watch_list')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += Buffer.from(value).toString('utf8');
    }
    ac.abort();
    assert.match(text, /event: jobs/);
    assert.match(text, /event: watch_list/);
  } finally {
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} resolve(); }, 3000);
    });
  }
});

test('RealtimeHighlightDetector detects pkStart and multiplies gift repeatCount, and ChatSession filters ongoing streaks', () => {
  const { RealtimeHighlightDetector } = require('../lib/realtime-highlights');
  const det = new RealtimeHighlightDetector('tester');
  const baseTs = Date.now();

  det.onEvent({ id: 1, ts: baseTs, type: 'pkStart' });
  assert.equal(det.marks.length, 1);
  assert.equal(det.marks[0].reason, 'pk_start');

  det.onEvent({ id: 2, ts: baseTs + 35_000, type: 'gift', diamondCount: 20, repeatCount: 6 });
  assert.equal(det.marks.length, 2);
  assert.equal(det.marks[1].reason, 'big_gift');
  assert.equal(det.marks[1].score, 120);

  const session = new ChatSession('streak_tester');
  const fakeConn = new EventEmitter();
  fakeConn.disconnect = async () => {};
  session._bindEvents(fakeConn);

  fakeConn.emit(WebcastEvent.GIFT, { user: { displayId: 'u1' }, gift: { name: 'Rose', diamondCount: 1, type: 1 }, repeatCount: 1, repeatEnd: 0 });
  fakeConn.emit(WebcastEvent.GIFT, { user: { displayId: 'u1' }, gift: { name: 'Rose', diamondCount: 1, type: 1 }, repeatCount: 2, repeatEnd: 0 });
  fakeConn.emit(WebcastEvent.GIFT, { user: { displayId: 'u1' }, gift: { name: 'Rose', diamondCount: 1, type: 1 }, repeatCount: 3, repeatEnd: 1 });

  const gifts = session.events.filter((e) => e.type === 'gift');
  assert.equal(gifts.length, 1);
  assert.equal(gifts[0].repeatCount, 3);
});

test('buildRecordArgs handles H.264, HEVC, audio-only, and prevents mid-stream PK resolution corruption', () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');

  const h264Args = ffmpeg.buildRecordArgs({ url: 'https://example.com/live.flv', quality: 'ld' }, 'out.mp4', ['-http_proxy', 'http://p:1']);
  assert.ok(h264Args.includes('+genpts+discardcorrupt'));
  assert.ok(h264Args.includes('h264_mp4toannexb'));
  assert.ok(h264Args.includes('aac_adtstoasc'));
  assert.ok(h264Args.includes('-http_proxy'));

  const hevcArgs = ffmpeg.buildRecordArgs({ url: 'https://example.com/live.flv', quality: 'hevc:uhd' }, 'out.mp4');
  assert.ok(hevcArgs.includes('hevc_mp4toannexb'));
  assert.ok(hevcArgs.includes('aac_adtstoasc'));

  const aoArgs = ffmpeg.buildRecordArgs({ url: 'https://example.com/live.flv', quality: 'ao' }, 'out.mp4');
  assert.ok(aoArgs.includes('-vn'));
  assert.equal(aoArgs.includes('h264_mp4toannexb'), false);

  // Integration check: FLV switching from 360x640 -> 720x640 mid-stream (simulating PK battle at 360p)
  const ffBin = ffmpeg.resolveFfmpeg();
  const fpBin = ffmpeg.resolveFfprobe();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-res-test-'));
  try {
    const aFlv = path.join(dir, 'a.flv');
    const bFlv = path.join(dir, 'b.flv');
    const abFlv = path.join(dir, 'ab.flv');
    const outMp4 = path.join(dir, 'out.mp4');

    spawnSync(ffBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', aFlv]);
    spawnSync(ffBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=720x640:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', bFlv]);

    const a = fs.readFileSync(aFlv);
    const b = fs.readFileSync(bFlv);
    let pos = 13;
    const bTags = [];
    while (pos + 11 <= b.length) {
      const dataSize = (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3];
      const ts = ((b[pos + 7] << 24) | (b[pos + 4] << 16) | (b[pos + 5] << 8) | b[pos + 6]) >>> 0;
      const newTs = ts + 1050;
      const tagLen = 11 + dataSize + 4;
      if (pos + tagLen > b.length) break;
      const tag = Buffer.from(b.subarray(pos, pos + tagLen));
      tag[4] = (newTs >> 16) & 0xff;
      tag[5] = (newTs >> 8) & 0xff;
      tag[6] = newTs & 0xff;
      tag[7] = (newTs >> 24) & 0xff;
      bTags.push(tag);
      pos += tagLen;
    }
    fs.writeFileSync(abFlv, Buffer.concat([a, ...bTags]));

    const recArgs = ffmpeg.buildRecordArgs({ url: abFlv, quality: 'ld' }, outMp4)
      .filter((arg, i, arr) => arg !== '-user_agent' && arr[i - 1] !== '-user_agent' && arg !== '-headers' && arr[i - 1] !== '-headers');
    const recRes = spawnSync(ffBin, ['-y', ...recArgs], { encoding: 'utf8' });
    assert.equal(recRes.status, 0);

    const decRes = spawnSync(ffBin, ['-v', 'error', '-i', outMp4, '-f', 'null', '-'], { encoding: 'utf8' });
    assert.equal(decRes.status, 0);
    // Bundled ffmpeg-static 6.1.1 h264_mp4toannexb does not update SPS/PPS from
    // AV_PKT_DATA_NEW_EXTRADATA on stream-copy, so mid-stream resolution switch requires FFmpeg >= 7.
    if ((ffmpeg.getFfmpegMajorVersion() || 0) >= 7) {
      assert.equal(decRes.stderr.trim(), '');

      const framesOut = spawnSync(fpBin, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=width,height', '-of', 'csv=p=0', outMp4], { encoding: 'utf8' }).stdout;
      assert.match(framesOut, /360,640/);
      assert.match(framesOut, /720,640/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recorder.getNextRetryAttempt supports clean EOF recovery and resets after healthy runs', () => {
  const { getNextRetryAttempt } = require('../lib/recorder');
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: false, autoRetryRecord: true, ranMs: 1000, retryCount: 0 }), 0);
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: false, autoRetryRecord: true, ranMs: 5000, retryCount: 3 }), 3);
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: false, autoRetryRecord: true, ranMs: 5000, retryCount: 5 }), null);
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: false, autoRetryRecord: true, ranMs: 65_000, retryCount: 5 }), 0);
  assert.equal(getNextRetryAttempt({ manualStop: true, rollover: false, autoRetryRecord: true, ranMs: 1000, retryCount: 0 }), null);
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: true, autoRetryRecord: true, ranMs: 1000, retryCount: 0 }), null);
  assert.equal(getNextRetryAttempt({ manualStop: false, rollover: false, autoRetryRecord: false, ranMs: 1000, retryCount: 0 }), null);
});

test('highlights.cutClip supports full PK battle durations (> 90s up to 240s)', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const { cutClip, CLIPS_DIR } = require('../lib/highlights');

  const base = `pkcuttest_${Date.now()}`;
  const recName = `${base}.mp4`;
  const recPath = path.join(storage.RECORDINGS_DIR, recName);
  let clipPath = null;
  try {
    // Generate a tiny 115s silent/blank mp4 very quickly
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=1', '-t', '115',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', recPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const res = await cutClip(recName, 0, 110);
    clipPath = path.join(CLIPS_DIR, res.name);
    assert.match(res.name, /_110s\.mp4$/);
    assert.equal(fs.existsSync(clipPath), true);
  } finally {
    fs.rmSync(recPath, { force: true });
    if (clipPath) fs.rmSync(clipPath, { force: true });
  }
});

test('recorder.createStderrParser buffers split progress chunks and shouldExposeStderrOnExit filters clean exits', () => {
  const { createStderrParser, shouldExposeStderrOnExit } = require('../lib/recorder');

  const statsEvents = [];
  const errorLines = [];
  const parser = createStderrParser({
    onStats: (s) => statsEvents.push(s),
    onErrorLine: (line) => errorLines.push(line),
  });

  // Chunk-split FFmpeg progress line (exact split across tokens like Windows pipe reads)
  parser.push(Buffer.from('frame=20388 fps= 60 q=-1.'));
  parser.push(Buffer.from('0 size= 171008KiB t'));
  parser.push(Buffer.from('ime=00:05:40.18 bitrate=4120.5kbits/s speed=1.01x elapsed=0:05:39.50\r'));

  assert.equal(statsEvents.length, 1);
  assert.deepEqual(statsEvents[0], {
    outTime: '00:05:40',
    bitrate: '4120.5kbits/s',
    speed: '1.01x',
    fps: 60,
  });
  assert.deepEqual(errorLines, []);

  // Final muxing summary and trailing truncated progress fragment must not be flagged as errors
  parser.push('video:165000kB audio:6000kB subtitle:0kB other streams:0kB global headers:0kB muxing overhead: 0.12%\n');
  parser.push('frame=20758 fps= 60 q=-1.0');
  parser.flush();
  assert.deepEqual(errorLines, []);

  // Real FFmpeg errors (terminated by newline or flushed without trailing newline) ARE captured
  parser.push('Server returned 403 Forbidden\n');
  parser.push('Connection reset by peer');
  parser.flush();
  assert.deepEqual(errorLines, [
    'Server returned 403 Forbidden',
    'Connection reset by peer',
  ]);

  assert.equal(shouldExposeStderrOnExit({ code: 0, manualStop: false, errMsg: null }), false);
  assert.equal(shouldExposeStderrOnExit({ code: null, manualStop: true, errMsg: null }), false);
  assert.equal(shouldExposeStderrOnExit({ code: 1, manualStop: false, errMsg: null }), true);
  assert.equal(shouldExposeStderrOnExit({ code: -1, manualStop: false, errMsg: 'ENOENT' }), true);
});

test('cutLiveClipFromFile cuts fragmented MP4 and cutLiveClip rejects missing job', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const { cutLiveClip, cutLiveClipFromFile } = require('../lib/recorder');
  const { CLIPS_DIR } = require('../lib/highlights');

  await assert.rejects(() => cutLiveClip(999999, 30), { code: 'NOT_FOUND' });

  const base = `livecliptest_${Date.now()}`;
  const recPath = path.join(storage.RECORDINGS_DIR, `${base}.mp4`);
  let clipPath = null;
  try {
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-frag_duration', '1000000',
      recPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const res = await cutLiveClipFromFile(recPath, 5, 2);
    assert.equal(res.ok, true);
    assert.match(res.name, /_clip_\d+_\d+s_live\.mp4$/);
    clipPath = path.join(CLIPS_DIR, res.name);
    assert.equal(fs.existsSync(clipPath), true);
    assert.ok(res.sizeBytes > 0);
  } finally {
    fs.rmSync(recPath, { force: true });
    if (clipPath) fs.rmSync(clipPath, { force: true });
  }
});

test('proxy.wrapFetchResponse reads m3u8 manifest without locking ReadableStream', async () => {
  const proxyRouter = require('../routes/proxy');
  const m3u8Body = '#EXTM3U\n#EXTINF:2.0,\nhttps://b2f45bec2a55.j.cloudfront.hls.ttvnw.net/v1/segment/1.ts\n';
  const res1 = new Response(m3u8Body, {
    status: 200,
    headers: { 'content-type': 'application/vnd.apple.mpegurl' },
  });
  const wrapped1 = proxyRouter.wrapFetchResponse(res1, 'https://aps13.playlist.ttvnw.net/v1/playlist/master.m3u8');
  const buf = await wrapped1.readBuffer(1024 * 1024);
  assert.equal(buf.toString('utf8'), m3u8Body);

  const res2 = new Response(Buffer.from([0x47, 0x40, 0x00, 0x10]), {
    status: 200,
    headers: { 'content-type': 'binary/octet-stream' },
  });
  const wrapped2 = proxyRouter.wrapFetchResponse(res2, 'https://b2f45bec2a55.j.cloudfront.hls.ttvnw.net/v1/segment/1.ts');
  const stream = wrapped2.getNodeStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from([0x47, 0x40, 0x00, 0x10]));
});

test('Auto Highlights v2: MAD Z-score, Thai/EN hype & anti-spam, audio peak fusion, and RealtimeHighlightDetector v2', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const {
    analyzeRecording,
    analyzeRecordingAsync,
    analyzeAudioPeaks,
    classifyChatReaction,
    isBotOrCommand,
  } = require('../lib/highlights');
  const { RealtimeHighlightDetector } = require('../lib/realtime-highlights');

  // 1. Reaction classifier & bot filter
  const rFunny = classifyChatReaction('555555 KEKW ลั่นมาก');
  assert.equal(rFunny.mood, 'funny');
  assert.ok(rFunny.tokens.includes('555'));
  assert.ok(rFunny.tokens.includes('kekw'));

  const rCallout = classifyChatReaction('clip it! ตัดคลิปด่วน OMG!!');
  assert.equal(rCallout.clipCallout, true);
  assert.equal(rCallout.emphasis, true);

  assert.equal(isBotOrCommand({ type: 'chat', comment: '!socials', user: { uniqueId: 'u1' } }), true);
  assert.equal(isBotOrCommand({ type: 'chat', comment: 'hello!', user: { uniqueId: 'Nightbot' } }), true);
  assert.equal(isBotOrCommand({ type: 'chat', comment: '55555', user: { uniqueId: 'viewer1' } }), false);

  // 2. Smart analyzer: single spammer dampened below diverse crowd, sensitivity presets, sub_spike, quotes/keywords
  const stamp = `hlv2_${Date.now()}_20261124_120000`;
  const mp4Path = path.join(storage.RECORDINGS_DIR, `${stamp}.mp4`);
  const evPath = path.join(storage.RECORDINGS_DIR, `${stamp}.events.jsonl`);
  const hlPath = path.join(storage.RECORDINGS_DIR, `${stamp}.highlights.json`);
  const metaPath = path.join(storage.RECORDINGS_DIR, `${stamp}.meta.json`);
  const startMs = require('../lib/utils').parseStartTimeFromName(`${stamp}.mp4`);

  try {
    fs.writeFileSync(mp4Path, 'mp4');
    fs.writeFileSync(metaPath, JSON.stringify({ durationSec: 240, startedAt: startMs }));

    const evs = [];
    let eid = 1;
    // Steady quiet baseline across 240s (~1 chat every 15s)
    for (let s = 5; s < 240; s += 15) {
      evs.push({ id: eid++, ts: startMs + s * 1000, type: 'chat', user: { uniqueId: `base_${s}` }, comment: 'hi' });
    }
    // Single-user spam at 45s (10 identical repeats from 1 user + bot command — should score much lower)
    for (let k = 0; k < 10; k++) {
      evs.push({ id: eid++, ts: startMs + (45 + k * 0.2) * 1000, type: 'chat', user: { uniqueId: 'spammer' }, comment: 'spam spam' });
    }
    evs.push({ id: eid++, ts: startMs + 46_000, type: 'chat', user: { uniqueId: 'Nightbot' }, comment: 'Follow the channel!' });
    // Real diverse funny/hype crowd spike at 120s (8 unique users + clip callout)
    const crowdComments = ['55555 ลั่นมาก', 'KEKW ตัดคลิปด่วน!', 'OMG insane!!', '5555', 'POG clip it!', 'ฮ่าๆๆ โหดมาก', 'LMAO 💀', '555+ ตึงจัด'];
    for (let k = 0; k < crowdComments.length; k++) {
      evs.push({
        id: eid++,
        ts: startMs + (120 + k * 0.4) * 1000,
        type: 'chat',
        user: { uniqueId: `crowd_${k}`, nickname: `Crowd${k}` },
        comment: crowdComments[k],
      });
    }
    // Sub surge at 195s (3 subscribes)
    for (let k = 0; k < 3; k++) {
      evs.push({ id: eid++, ts: startMs + (195 + k) * 1000, type: 'subscribe', user: { uniqueId: `sub_${k}` }, label: 'Subbed' });
    }
    fs.writeFileSync(evPath, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');

    const balanced = analyzeRecording(`${stamp}.mp4`, { sensitivity: 'balanced' });
    assert.equal(balanced.ok, true);
    assert.equal(balanced.usedFallback, false);

    const crowdCand = balanced.candidates.find((c) => c.peakSec >= 115 && c.peakSec <= 130);
    assert.ok(crowdCand, 'crowd funny spike at ~120s must be detected');
    assert.equal(crowdCand.reason, 'chat_spike');
    assert.equal(crowdCand.mood, 'funny');
    assert.ok(crowdCand.confidence >= 60);
    assert.ok(crowdCand.summary.uniqueUsers >= 8);
    assert.ok(crowdCand.summary.topKeywords.length >= 1);
    assert.ok(crowdCand.summary.sampleQuotes.length >= 1);

    const spamCand = balanced.candidates.find((c) => c.peakSec >= 40 && c.peakSec <= 52);
    if (spamCand) {
      assert.ok(crowdCand.score > spamCand.score * 1.5, 'diverse crowd reaction must outscore 1-person spam');
    }

    const subCand = balanced.candidates.find((c) => c.reason === 'sub_spike');
    assert.ok(subCand, '3 subscribes should emit sub_spike');
    assert.equal(subCand.summary.subscribes, 3);

    const strict = analyzeRecording(`${stamp}.mp4`, { sensitivity: 'strict' });
    const sensitive = analyzeRecording(`${stamp}.mp4`, { sensitivity: 'sensitive' });
    assert.ok(sensitive.candidates.length >= strict.candidates.length);
  } finally {
    fs.rmSync(mp4Path, { force: true });
    fs.rmSync(evPath, { force: true });
    fs.rmSync(hlPath, { force: true });
    fs.rmSync(metaPath, { force: true });
  }

  // 3. Real FFmpeg analyzeAudioPeaks + audio-only fallback when NO .events.jsonl exists
  const aStamp = `hlaudio_${Date.now()}_20261124_120000`;
  const aMp4 = path.join(storage.RECORDINGS_DIR, `${aStamp}.mp4`);
  const aHl = path.join(storage.RECORDINGS_DIR, `${aStamp}.highlights.json`);
  try {
    // 25s synthetic clip: quiet (-40dB / volume 0.01) except loud burst (volume 0.9) at 14s..17s
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=5:duration=25',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=25',
      '-af', "volume='if(between(t,14,17),0.9,0.01)':eval=frame",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '48k',
      aMp4,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const rms = await analyzeAudioPeaks(aMp4);
    assert.ok(Array.isArray(rms) && rms.length >= 20);
    assert.ok(rms[15] > rms[5] + 15, `expected loud burst at 15s (${rms[15]}dB) >> baseline (${rms[5]}dB)`);

    const audioRes = await analyzeRecordingAsync(`${aStamp}.mp4`, { includeAudio: true });
    assert.equal(audioRes.ok, true);
    assert.equal(audioRes.audioOnly, true);
    assert.ok(audioRes.candidates.length >= 1);
    assert.equal(audioRes.candidates[0].reason, 'audio_spike');
    assert.equal(audioRes.candidates[0].hasAudioPeak, true);
    assert.ok(audioRes.candidates[0].peakSec >= 13 && audioRes.candidates[0].peakSec <= 18);
  } finally {
    fs.rmSync(aMp4, { force: true });
    fs.rmSync(aHl, { force: true });
  }

  // 4. RealtimeHighlightDetector v2: sub_bomb, clip_callout, and overlapping window merge
  const det = new RealtimeHighlightDetector('rt_v2');
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) {
    det.onEvent({ id: i + 1, ts: t0 + i * 500, type: 'subscribe', user: { uniqueId: `s${i}` } });
  }
  assert.equal(det.marks[0].reason, 'sub_bomb');

  for (let i = 0; i < 3; i++) {
    det.onEvent({ id: 10 + i, ts: t0 + 35_000 + i * 500, type: 'chat', user: { uniqueId: `u${i}` }, comment: 'ตัดคลิป!' });
  }
  assert.equal(det.marks[1].reason, 'clip_callout');

  const wins = det.getClipWindows(t0 - 10_000);
  assert.equal(wins.length, 2);
  assert.ok(wins[0].startSec >= 0);
});
