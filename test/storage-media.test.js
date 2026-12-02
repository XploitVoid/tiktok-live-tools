// test/storage-media.test.js — Storage, disk guard, FFmpeg/ffprobe, remux, merge, retention, FTS5, and custom directory tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('../lib/settings');
const storage = require('../lib/storage');
const { ChatSession, chatEvents } = require('../lib/chat');

test('storage getDiskStatus and deleteRecordingBundle clean up full bundle safely', () => {
  const disk = storage.getDiskStatus();
  assert.equal(typeof disk.recordingsBytes, 'number');
  assert.ok(disk.freeBytes === null || typeof disk.freeBytes === 'number');

  const base = `test_bundle_${Date.now()}`;
  const mp4 = `${base}.mp4`;
  const mp4Path = path.join(storage.RECORDINGS_DIR, mp4);
  const metaPath = path.join(storage.RECORDINGS_DIR, `${base}.meta.json`);
  const thumbPath = path.join(storage.THUMBS_DIR, `${base}.jpg`);
  const audioPath = path.join(storage.AUDIO_DIR, `${base}.m4a`);
  const clipPath = path.join(storage.CLIPS_DIR, `${base}_clip_0000_15s.mp4`);

  fs.writeFileSync(mp4Path, 'mp4');
  fs.writeFileSync(metaPath, '{}');
  fs.writeFileSync(thumbPath, 'jpg');
  fs.writeFileSync(audioPath, 'm4a');
  fs.writeFileSync(clipPath, 'clip');

  const ok = storage.deleteRecordingBundle(mp4);
  assert.equal(ok, true);
  assert.equal(fs.existsSync(mp4Path), false);
  assert.equal(fs.existsSync(metaPath), false);
  assert.equal(fs.existsSync(thumbPath), false);
  assert.equal(fs.existsSync(audioPath), false);
  assert.equal(fs.existsSync(clipPath), false);
});

test('ffmpeg and ffprobe resolve to runnable binaries (bundled fallback available)', () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const ffBin = ffmpeg.resolveFfmpeg();
  const fpBin = ffmpeg.resolveFfprobe();
  assert.ok(ffBin);
  assert.ok(fpBin);
  assert.equal(ffmpeg.isFfmpegAvailable(), true);
  const probeRes = spawnSync(fpBin, ['-version'], { stdio: 'ignore', timeout: 15000 });
  assert.equal(probeRes.status, 0);
});

test('parseStartTimeFromName supports segmented _pN.mp4 filenames and highlights/leaderboard count repeatCount', () => {
  const utils = require('../lib/utils');
  const { buildLeaderboard } = require('../lib/leaderboard');
  const { analyzeRecording } = require('../lib/highlights');

  const t1 = utils.parseStartTimeFromName('creator_20261117_120000.mp4');
  const t2 = utils.parseStartTimeFromName('creator_20261117_120000_p2.mp4');
  assert.ok(t1 && t1 > 0);
  assert.equal(t1, t2);

  const base = `segtest_20261117_120000_p2`;
  const mp4Path = path.join(storage.RECORDINGS_DIR, `${base}.mp4`);
  const evPath = path.join(storage.RECORDINGS_DIR, `${base}.events.jsonl`);
  const hlPath = path.join(storage.RECORDINGS_DIR, `${base}.highlights.json`);
  try {
    fs.writeFileSync(mp4Path, 'mp4');
    const evs = [
      { id: 1, ts: t2 + 1000, type: 'chat', user: { uniqueId: 'u1', nickname: 'U1' }, comment: 'hi' },
      { id: 2, ts: t2 + 2000, type: 'chat', user: { uniqueId: 'u2', nickname: 'U2' }, comment: 'hello' },
      { id: 3, ts: t2 + 3000, type: 'gift', user: { uniqueId: 'u1', nickname: 'U1' }, giftName: 'Rose', diamondCount: 5, repeatCount: 10 },
      { id: 4, ts: t2 + 4000, type: 'chat', user: { uniqueId: 'u2', nickname: 'U2' }, comment: 'wow' },
      { id: 5, ts: t2 + 5000, type: 'chat', user: { uniqueId: 'u3', nickname: 'U3' }, comment: 'gg' },
    ];
    fs.writeFileSync(evPath, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');

    const lb = buildLeaderboard(`${base}.mp4`);
    assert.equal(lb.ok, true);
    assert.equal(lb.totals.diamonds, 50);
    assert.equal(lb.totals.gifts, 10);

    const hl = analyzeRecording(`${base}.mp4`);
    assert.equal(hl.ok, true);
    assert.ok(hl.candidates.length >= 1);
    assert.equal(hl.candidates[0].summary.diamonds, 50);
  } finally {
    fs.rmSync(mp4Path, { force: true });
    fs.rmSync(evPath, { force: true });
    fs.rmSync(hlPath, { force: true });
  }
});

test('Stalled watchdog, audioBitrate args, webhook validation, and storage audio/compress', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const { isJobStalled } = require('../lib/recorder');
  const { formatMessage } = require('../lib/notifications');
  const utils = require('../lib/utils');

  // 1. Stalled watchdog
  const job = { exited: false, manualStop: false, rollover: false, stalled: false, startedAt: 1000, lastProgressAt: 1000, lastBytes: 100 };
  assert.equal(isJobStalled(job, 20_000, 25_000, 100), false);
  assert.equal(isJobStalled(job, 27_000, 25_000, 100), true);
  assert.equal(isJobStalled(job, 27_000, 25_000, 200), false); // bytes grew -> resets progress
  assert.equal(job.lastProgressAt, 27_000);
  assert.equal(isJobStalled({ ...job, manualStop: true }, 99_000, 25_000, 200), false);

  // 2. Audio-only & bitrate buildRecordArgs
  assert.equal(utils.sanitizeAudioBitrate('96k'), '96k');
  assert.equal(utils.sanitizeAudioBitrate('999k'), null);
  const aoReencode = ffmpeg.buildRecordArgs({ url: 'https://example.com/a.flv', quality: 'hd', audioOnly: true, audioBitrate: '96k' }, 'out.mp4');
  assert.ok(aoReencode.includes('-vn'));
  assert.ok(aoReencode.includes('-b:a'));
  assert.ok(aoReencode.includes('96k'));
  const vidAbr = ffmpeg.buildRecordArgs({ url: 'https://example.com/a.flv', quality: 'hd', audioOnly: false, audioBitrate: '128k' }, 'out.mp4');
  assert.ok(vidAbr.includes('-c:v'));
  assert.ok(vidAbr.includes('128k'));

  // 3. Webhook validators & formatter
  assert.equal(settings.isValidDiscordWebhookUrl('https://discord.com/api/webhooks/123456/abcdef_123'), true);
  assert.equal(settings.isValidDiscordWebhookUrl('http://127.0.0.1:8080/hook'), false);
  assert.equal(settings.isValidDiscordWebhookUrl('https://evil.example/api/webhooks/1/a'), false);
  assert.equal(settings.isValidTelegramBotToken(['123456789', 'AA' + 'x'.repeat(33)].join(':')), true);
  assert.equal(settings.isValidTelegramBotToken('bad-token'), false);
  assert.equal(settings.isValidTelegramChatId('-1001234567890'), true);
  assert.equal(settings.isValidTelegramChatId('bad chat id!'), false);

  const msg = formatMessage('went_live', { username: 'creator', viewerCount: 150, title: 'Hi' });
  assert.match(msg.title, /@creator/);
  assert.match(msg.body, /Hi/);

  // 4. extractAudio with bitrate + compressRecording + bundle cleanup
  const base = `compresstest_${Date.now()}`;
  const recName = `${base}.mp4`;
  const recPath = path.join(storage.RECORDINGS_DIR, recName);
  let compressedName = null;
  try {
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', recPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const audioRes = await storage.extractAudio(recName, 'm4a', '64k');
    assert.equal(audioRes.bitrate, '64k');
    assert.match(audioRes.name, /_64k\.m4a$/);
    assert.equal(fs.existsSync(path.join(storage.AUDIO_DIR, audioRes.name)), true);

    const compRes = await storage.compressRecording(recName, 'compact');
    compressedName = compRes.name;
    assert.match(compRes.name, /_compact\.mp4$/);
    assert.equal(fs.existsSync(path.join(storage.RECORDINGS_DIR, compRes.name)), true);
  } finally {
    storage.deleteRecordingBundle(recName);
    if (compressedName) storage.deleteRecordingBundle(compressedName);
  }
});

test('Pin/protect, notes/title, sprite sheet, faststart remux, pk-split 9:16, schedule, and proxy failover', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const { cutClip, CLIPS_DIR, highlightsEvents } = require('../lib/highlights');
  const watcher = require('../lib/watcher');
  const accounts = require('../lib/accounts');

  // 1. Proxy failover list parsing, validation, and masking
  assert.equal(settings.isValidProxyUrl('http://a:b@p1.example:8080, socks5://p2.example:1080'), true);
  assert.equal(settings.isValidProxyUrl('http://p1.example:8080, ftp://bad.example:21'), false);
  assert.equal(settings.parseProxyList('http://p1:80\nsocks5://p2:1080').length, 2);
  const maskedList = settings.maskProxyUrl('http://alice:secret@p1.example:8080, socks5://p2.example:1080');
  assert.equal(maskedList.includes('secret'), false);
  assert.match(maskedList, /p1\.example:8080/);
  assert.match(maskedList, /p2\.example:1080/);

  // 2. Schedule helper (daytime and overnight wrap)
  const d10 = new Date(2026, 10, 17, 10, 30);
  const d23 = new Date(2026, 10, 17, 23, 0);
  const d02 = new Date(2026, 10, 18, 2, 0);
  const d04 = new Date(2026, 10, 18, 4, 0);
  assert.equal(watcher.isWithinSchedule(d10, '09:00', '17:00'), true);
  assert.equal(watcher.isWithinSchedule(d23, '09:00', '17:00'), false);
  assert.equal(watcher.isWithinSchedule(d23, '18:00', '03:00'), true);
  assert.equal(watcher.isWithinSchedule(d02, '18:00', '03:00'), true);
  assert.equal(watcher.isWithinSchedule(d04, '18:00', '03:00'), false);

  // 3. Per-channel anonymous credentials lookup
  assert.deepEqual(accounts.getCredentialsById('anon'), { id: 'anon', sessionId: '', ttTargetIdc: '' });

  // 4. Meta protection, faststart remux, sprite sheet, and pk-split 9:16 cut + progress
  const base = `v2quick_${Date.now()}`;
  const recName = `${base}.mp4`;
  const recPath = path.join(storage.RECORDINGS_DIR, recName);
  let pkClipPath = null;
  try {
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', recPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const remuxOk = await storage.remuxFaststart(recName);
    assert.equal(remuxOk, true);

    const updated = storage.updateRecordingMeta(recName, {
      protected: true,
      displayTitle: 'My Special Live',
      notes: 'PK battle highlight',
    });
    assert.equal(updated.protected, true);
    assert.equal(updated.displayTitle, 'My Special Live');
    assert.equal(updated.notes, 'PK battle highlight');

    const metaAfter = await storage.ensureThumbnailAndMeta(recName, { force: true });
    assert.equal(metaAfter.protected, true);
    assert.equal(metaAfter.displayTitle, 'My Special Live');
    assert.ok(metaAfter.spriteUrl);
    assert.ok(metaAfter.spriteMeta && metaAfter.spriteMeta.cols === 8);

    // Retention cleanup must NOT delete protected file even if aged
    const oldMs = Date.now() - 100 * 24 * 60 * 60 * 1000;
    fs.utimesSync(recPath, oldMs / 1000, oldMs / 1000);
    const prevSettings = settings.getSettings();
    try {
      settings.updateSettings({ retentionDays: 1 });
      const clean = storage.enforceRetention(new Set());
      assert.equal(clean.deleted.includes(recName), false);
      assert.equal(fs.existsSync(recPath), true);
    } finally {
      settings.updateSettings({ retentionDays: prevSettings.retentionDays });
    }

    // pk-split 9:16 clip cut + progress events
    const progressEvents = [];
    const onProg = (ev) => { if (ev.recording === recName) progressEvents.push(ev.percent); };
    highlightsEvents.on('cut_progress', onProg);
    try {
      const pkRes = await cutClip(recName, 0, 2, { vertical: 'pk-split' });
      pkClipPath = path.join(CLIPS_DIR, pkRes.name);
      assert.match(pkRes.name, /_916pk\.mp4$/);
      assert.equal(fs.existsSync(pkClipPath), true);
      assert.ok(progressEvents.includes(100));

      const dimOut = spawnSync(ffmpeg.resolveFfprobe(), [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height', '-of', 'csv=p=0', pkClipPath,
      ], { encoding: 'utf8' }).stdout.trim();
      assert.equal(dimOut, '1080,1920');
    } finally {
      highlightsEvents.off('cut_progress', onProg);
    }
  } finally {
    storage.deleteRecordingBundle(recName);
    if (pkClipPath) fs.rmSync(pkClipPath, { force: true });
  }
});

test('Compressed _balanced/_compact recordings preserve startMs, highlights, and gift economy; ChatSession reconnect continues on failure', async () => {
  const utils = require('../lib/utils');
  const { analyzeRecording } = require('../lib/highlights');
  const { buildGiftEconomy } = require('../lib/analytics');

  const tBase = utils.parseStartTimeFromName('creator_20261117_120000.mp4');
  const tBal = utils.parseStartTimeFromName('creator_20261117_120000_balanced.mp4');
  const tComp = utils.parseStartTimeFromName('creator_20261117_120000_p2_compact.mp4');
  assert.ok(tBase && tBase > 0);
  assert.equal(tBal, tBase);
  assert.equal(tComp, tBase);

  const base = `compreplay${Date.now()}_20261117_120000_balanced`;
  const mp4Path = path.join(storage.RECORDINGS_DIR, `${base}.mp4`);
  const evPath = path.join(storage.RECORDINGS_DIR, `${base}.events.jsonl`);
  const hlPath = path.join(storage.RECORDINGS_DIR, `${base}.highlights.json`);
  try {
    fs.writeFileSync(mp4Path, 'mp4');
    const evs = [
      { id: 1, ts: tBase + 1000, type: 'chat', user: { uniqueId: 'u1' }, comment: 'one' },
      { id: 2, ts: tBase + 2000, type: 'chat', user: { uniqueId: 'u2' }, comment: 'two' },
      { id: 3, ts: tBase + 3000, type: 'gift', user: { uniqueId: 'u1' }, giftName: 'Rose', diamondCount: 10, repeatCount: 2 },
      { id: 4, ts: tBase + 4000, type: 'chat', user: { uniqueId: 'u3' }, comment: 'three' },
      { id: 5, ts: tBase + 5000, type: 'chat', user: { uniqueId: 'u4' }, comment: 'four' },
    ];
    fs.writeFileSync(evPath, evs.map((e) => JSON.stringify(e)).join('\n') + '\n');

    const hl = analyzeRecording(`${base}.mp4`);
    assert.equal(hl.ok, true);
    assert.ok(hl.candidates.length >= 1);

    const ge = buildGiftEconomy(`${base}.mp4`);
    assert.equal(ge.ok, true);
    assert.equal(ge.totals.diamonds, 20);
  } finally {
    fs.rmSync(mp4Path, { force: true });
    fs.rmSync(evPath, { force: true });
    fs.rmSync(hlPath, { force: true });
  }

  // ChatSession._scheduleReconnect retries after failed connect() when consumers exist
  const s = new ChatSession('retry_tester');
  s.uiActive = true;
  let attempts = 0;
  s.connect = async () => {
    attempts++;
    if (attempts < 2) throw new Error('temp network error');
    s.state = 'connected';
  };
  const origSetTimeout = global.setTimeout;
  try {
    global.setTimeout = (fn) => origSetTimeout(fn, 5);
    s._scheduleReconnect();
    await new Promise((r) => origSetTimeout(r, 60));
    assert.equal(attempts, 2);
    assert.equal(s.state, 'connected');
  } finally {
    global.setTimeout = origSetTimeout;
    s.disconnect();
  }
});

test('Env parsers, storage bundle isolation, meta race safety, analytics repeatCount, and ChatSession timer/manualClose fixes', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const utils = require('../lib/utils');
  const { buildGiftEconomy } = require('../lib/analytics');
  const { cutClip } = require('../lib/highlights');

  // 1. Env var parsing: '0' stays 0, DISABLE_AUTO_RETRY=0 keeps retry enabled
  assert.equal(settings.parseEnvNumber('0', 25), 0);
  assert.equal(settings.parseEnvNumber('', 25), 25);
  assert.equal(settings.parseEnvBoolFlag('0'), false);
  assert.equal(settings.parseEnvBoolFlag('false'), false);
  assert.equal(settings.parseEnvBoolFlag('1'), true);

  // 2. deleteRecordingBundle must NOT delete _balanced/_p2 audio, and compressRecording rejects double compression
  const base = `isoltest_${Date.now()}`;
  const origMp4 = `${base}.mp4`;
  const balMp4 = `${base}_balanced.mp4`;
  const origMp4Path = path.join(storage.RECORDINGS_DIR, origMp4);
  const balMp4Path = path.join(storage.RECORDINGS_DIR, balMp4);
  const balAudioPath = path.join(storage.AUDIO_DIR, `${base}_balanced.m4a`);
  try {
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', origMp4Path,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    await storage.compressRecording(origMp4, 'balanced');
    fs.writeFileSync(balAudioPath, 'm4a-balanced');

    // Re-compressing _balanced with compact produces _compact.mp4 AND _compact.events.jsonl (not _balanced_compact.events.jsonl)
    const balEvPath = path.join(storage.RECORDINGS_DIR, `${base}_balanced.events.jsonl`);
    const compMp4 = `${base}_compact.mp4`;
    const compEvPath = path.join(storage.RECORDINGS_DIR, `${base}_compact.events.jsonl`);
    const badCompEvPath = path.join(storage.RECORDINGS_DIR, `${base}_balanced_compact.events.jsonl`);
    fs.writeFileSync(balEvPath, '{"id":1,"ts":1000,"type":"chat","comment":"hi"}\n');
    try {
      const reComp = await storage.compressRecording(balMp4, 'compact');
      assert.equal(reComp.name, compMp4);
      assert.equal(fs.existsSync(compEvPath), true);
      assert.equal(fs.existsSync(badCompEvPath), false);
    } finally {
      try { storage.deleteRecordingBundle(compMp4); } catch {}
      try { fs.unlinkSync(balEvPath); } catch {}
      try { fs.unlinkSync(compEvPath); } catch {}
      try { fs.unlinkSync(badCompEvPath); } catch {}
    }

    // Compressing already-balanced with balanced rejects with ALREADY_COMPRESSED
    await assert.rejects(() => storage.compressRecording(balMp4, 'balanced'), { code: 'ALREADY_COMPRESSED' });

    // Deleting original must leave _balanced.m4a intact
    storage.deleteRecordingBundle(origMp4);
    assert.equal(fs.existsSync(balAudioPath), true);

    // Concurrent meta update during ensureThumbnailAndMeta is preserved
    const meta = await storage.ensureThumbnailAndMeta(balMp4, { force: true });
    assert.ok(meta?.hasMeta);
    storage.updateRecordingMeta(balMp4, { protected: true, displayTitle: 'Keep Me' });
    const meta2 = await storage.ensureThumbnailAndMeta(balMp4, { force: true });
    assert.equal(meta2.protected, true);
    assert.equal(meta2.displayTitle, 'Keep Me');
  } finally {
    try { storage.deleteRecordingBundle(origMp4); } catch {}
    try { storage.deleteRecordingBundle(balMp4); } catch {}
    try { fs.unlinkSync(balAudioPath); } catch {}
  }

  // 3. Analytics: malformed ts does not throw RangeError, totals.gifts sums repeatCount, cutClip rejects bad name asynchronously
  const abase = `anatest_20261117_120000`;
  const amp4 = `${abase}.mp4`;
  const amp4Path = path.join(storage.RECORDINGS_DIR, amp4);
  const aevPath = path.join(storage.RECORDINGS_DIR, `${abase}.events.jsonl`);
  const t0 = utils.parseStartTimeFromName(amp4);
  try {
    fs.writeFileSync(amp4Path, 'mp4');
    fs.writeFileSync(aevPath, [
      JSON.stringify({ id: 1, ts: t0 + 1000, type: 'gift', giftName: 'Rose', diamondCount: 2, repeatCount: 5 }),
      JSON.stringify({ id: 2, ts: 'bad-ts', type: 'chat', comment: 'oops' }),
    ].join('\n') + '\n');
    const ge = buildGiftEconomy(amp4);
    assert.equal(ge.ok, true);
    assert.equal(ge.totals.gifts, 5);
    assert.equal(ge.totals.diamonds, 10);
    await assert.rejects(() => cutClip('bad.txt', 0, 5), { code: 'BAD_NAME' });
    await assert.rejects(() => cutClip(amp4, -10, -5), { code: 'BAD_RANGE' });
  } finally {
    fs.rmSync(amp4Path, { force: true });
    fs.rmSync(aevPath, { force: true });
  }

  // 4. ChatSession clears stale reconnectTimer when fallback connect() succeeds, and respects manualClose
  const cs = new ChatSession('timer_test_user');
  cs.uiActive = true;
  let connectCount = 0;
  cs._createConnection = () => {
    const conn = new EventEmitter();
    conn.disconnect = async () => {};
    conn.connect = async () => {
      connectCount++;
      if (connectCount === 1) {
        conn.emit('disconnected'); // would arm reconnectTimer if not ignored/cleared
        throw new Error('Error connecting to WebSocket with message: DEVICE_BLOCKED');
      }
      return { roomId: '999' };
    };
    return conn;
  };
  await cs.connect();
  assert.equal(cs.state, 'connected');
  assert.equal(cs.reconnectTimer, null);
  cs.disconnect();

  const cs2 = new ChatSession('manual_close_test');
  cs2.uiActive = true;
  cs2._createConnection = () => {
    const conn = new EventEmitter();
    conn.disconnect = async () => {};
    conn.connect = async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { roomId: '123' };
    };
    return conn;
  };
  const p = cs2.connect();
  cs2.disconnect();
  await assert.rejects(() => p, /connection closed/);
  assert.equal(cs2.state, 'closed');
});

test('mergeRecordingParts combines mp4s, events.jsonl, protected flag, and deletes unprotected sources', async () => {
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const utils = require('../lib/utils');

  const stamp = `mergetest_${Date.now()}_20261124_120000`;
  const p1 = `${stamp}_p1.mp4`;
  const p2 = `${stamp}_p2.mp4`;
  const p1Path = path.join(storage.RECORDINGS_DIR, p1);
  const p2Path = path.join(storage.RECORDINGS_DIR, p2);
  const ev1Path = path.join(storage.RECORDINGS_DIR, `${stamp}_p1.events.jsonl`);
  const ev2Path = path.join(storage.RECORDINGS_DIR, `${stamp}_p2.events.jsonl`);
  let mergedName = null;

  try {
    const ffBin = ffmpeg.resolveFfmpeg();
    const fpBin = ffmpeg.resolveFfprobe();
    for (const out of [p1Path, p2Path]) {
      const gen = spawnSync(ffBin, [
        '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=10',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
        '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
      ], { encoding: 'utf8' });
      assert.equal(gen.status, 0);
    }

    const baseTs = utils.parseStartTimeFromName(p1);
    fs.writeFileSync(ev1Path, JSON.stringify({ id: 1, ts: baseTs + 500, type: 'chat', user: { uniqueId: 'u1' }, comment: 'p1' }) + '\n');
    fs.writeFileSync(ev2Path, [
      JSON.stringify({ id: 1, ts: baseTs + 500, type: 'chat', user: { uniqueId: 'u1' }, comment: 'p1' }),
      JSON.stringify({ id: 2, ts: baseTs + 1500, type: 'chat', user: { uniqueId: 'u2' }, comment: 'p2' }),
    ].join('\n') + '\n');

    storage.updateRecordingMeta(p1, { protected: true });

    await assert.rejects(() => storage.mergeRecordingParts(['../evil.mp4', p1]), { code: 'BAD_INPUT' });
    await assert.rejects(() => storage.mergeRecordingParts(['..\\evil.mp4', p1]), { code: 'BAD_INPUT' });
    await assert.rejects(() => storage.mergeRecordingParts([p1]), { code: 'BAD_INPUT' });
    await assert.rejects(() => storage.mergeRecordingParts([p1, p2], { activeFiles: new Set([p1Path]) }), { code: 'ACTIVE_RECORDING' });

    const res = await storage.mergeRecordingParts([p1, p2], { deleteSources: true });
    mergedName = res.name;
    assert.match(mergedName, /_merged\.mp4$/);
    assert.equal(res.hasEvents, true);
    assert.deepEqual(res.deletedSources, [p2]);
    assert.equal(fs.existsSync(p1Path), true);
    assert.equal(fs.existsSync(p2Path), false);

    assert.equal(utils.parseStartTimeFromName(mergedName), baseTs);
    assert.equal(utils.parseStartTimeFromName(`${stamp}_balanced_merged.mp4`), baseTs);
    assert.equal(storage.readMeta(mergedName)?.protected, true);

    const durOut = spawnSync(fpBin, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1',
      path.join(storage.RECORDINGS_DIR, mergedName),
    ], { encoding: 'utf8' }).stdout.trim();
    assert.ok(Number(durOut) >= 1.8 && Number(durOut) <= 2.5, `expected ~2s duration, got ${durOut}`);

    const mergedEvents = utils.readEvents(path.join(storage.RECORDINGS_DIR, mergedName.replace(/\.mp4$/i, '.events.jsonl')));
    assert.equal(mergedEvents.length, 2);
    assert.equal(mergedEvents[0].comment, 'p1');
    assert.equal(mergedEvents[1].comment, 'p2');
  } finally {
    try { storage.deleteRecordingBundle(p1); } catch {}
    try { storage.deleteRecordingBundle(p2); } catch {}
    if (mergedName) try { storage.deleteRecordingBundle(mergedName); } catch {}
  }
});

test('resolveRecordingPath, renderRecordingFilename, and TS capture + remuxTsToMp4 work safely', async () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const utils = require('../lib/utils');

  // 1. resolveRecordingPath accepts flat & 1-level creator folders, rejects traversal/reserved/nested
  const flat = utils.resolveRecordingPath(storage.RECORDINGS_DIR, 'alice_20261124_120000.mp4', '.mp4');
  assert.equal(flat?.name, 'alice_20261124_120000.mp4');
  assert.equal(flat?.folder, null);
  assert.equal(flat?.artifactStem, 'alice_20261124_120000');

  const sub = utils.resolveRecordingPath(storage.RECORDINGS_DIR, 'alice/alice_20261124_120000.mp4', '.mp4');
  assert.equal(sub?.name, 'alice/alice_20261124_120000.mp4');
  assert.equal(sub?.folder, 'alice');
  assert.equal(sub?.artifactStem, 'alice__alice_20261124_120000');

  for (const bad of [
    '../evil.mp4',
    '..\\evil.mp4',
    'alice\\file.mp4',
    'a/b/c.mp4',
    'thumbs/a.mp4',
    'audio/a.mp4',
    'highlights/a.mp4',
    '.hidden/a.mp4',
    'alice/.secret.mp4',
  ]) {
    assert.equal(utils.resolveRecordingPath(storage.RECORDINGS_DIR, bad, '.mp4'), null, `expected null for ${bad}`);
  }

  // 2. renderRecordingFilename + parseStartTimeFromName
  const dt = new Date(2026, 10, 24, 15, 30, 45);
  const f1 = utils.renderRecordingFilename('{username}_{date}_{time}_{title}', {
    username: 'alice',
    title: 'PK Night!! #1',
    dateObj: dt,
    part: 2,
  });
  assert.equal(f1, 'alice_20261124_153045_PK_Night_1_p2');
  assert.equal(utils.parseStartTimeFromName(`${f1}.mp4`), dt.getTime());

  const f2 = utils.renderRecordingFilename('{username}_{date_iso}_{time_hms}', {
    username: 'bob',
    dateObj: dt,
  });
  assert.equal(f2, 'bob_2026-11-24_15-30-45');
  assert.equal(utils.parseStartTimeFromName(`${f2}.mp4`), dt.getTime());

  // 3. buildRecordArgs({ format: 'ts' }) + remuxTsToMp4
  const tsArgs = ffmpeg.buildRecordArgs({ url: 'https://example.com/live.flv', quality: 'hd', format: 'ts' }, 'out.ts');
  assert.ok(tsArgs.includes('-f'));
  assert.ok(tsArgs.includes('mpegts'));
  assert.equal(tsArgs.includes('aac_adtstoasc'), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-remux-test-'));
  try {
    const ffBin = ffmpeg.resolveFfmpeg();
    const fpBin = ffmpeg.resolveFfprobe();
    const tsPath = path.join(dir, 'sample.ts');
    const mp4Path = path.join(dir, 'sample.mp4');
    const gen = spawnSync(ffBin, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-f', 'mpegts', tsPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const ok = await storage.remuxTsToMp4(tsPath, mp4Path);
    assert.equal(ok, true);
    assert.equal(fs.existsSync(tsPath), false);
    assert.equal(fs.existsSync(mp4Path), true);
    const probe = spawnSync(fpBin, ['-v', 'error', '-show_entries', 'format=format_name', '-of', 'default=noprint_wrappers=1:nokey=1', mp4Path], { encoding: 'utf8' });
    assert.equal(probe.status, 0);
    assert.match(probe.stdout, /mp4/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Subfolder recording lifecycle, SQLite FTS5 search index, settings v2, and watcher recordChat', async () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const db = require('../lib/db');
  const bookmarks = require('../lib/bookmarks');
  const watcher = require('../lib/watcher');

  const creator = `subtest_${Date.now()}`;
  const fileName = `${creator}_20261124_180000.mp4`;
  const relName = `${creator}/${fileName}`;
  const creatorDir = path.join(storage.RECORDINGS_DIR, creator);
  const mp4Path = path.join(creatorDir, fileName);
  const evPath = path.join(creatorDir, `${creator}_20261124_180000.events.jsonl`);
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-db-test-'));
  const prevDbEnv = process.env.RECORDER_DB_PATH;
  const prevSettings = settings.getSettings();

  try {
    fs.mkdirSync(creatorDir, { recursive: true });
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4Path,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);

    const baseTs = Date.now();
    fs.writeFileSync(evPath, [
      JSON.stringify({ id: 1, ts: baseTs + 1000, type: 'chat', user: { uniqueId: 'u1' }, comment: 'สวัสดีครับทุกคน' }),
      JSON.stringify({ id: 2, ts: baseTs + 2000, type: 'chat', user: { uniqueId: 'u2' }, comment: 'GG nice play' }),
      JSON.stringify({ id: 3, ts: baseTs + 3000, type: 'chat', user: { uniqueId: 'u3' }, comment: 'ok' }),
    ].join('\n') + '\n');

    assert.ok(storage.listRecordingFiles().includes(relName));
    storage.updateRecordingMeta(relName, { protected: true, displayTitle: 'Subfolder Live' });
    const meta = await storage.ensureThumbnailAndMeta(relName, { force: true });
    assert.equal(meta.protected, true);
    assert.equal(meta.displayTitle, 'Subfolder Live');
    assert.match(meta.thumbUrl || '', new RegExp(`${creator}__`));

    // SQLite FTS5 indexing & search
    if (db.isAvailable()) {
      process.env.RECORDER_DB_PATH = path.join(dbDir, 'test.db');
      db.closeDb();
      assert.equal(db.indexRecording(relName), true);
      const stats = db.getIndexStats();
      assert.equal(stats.available, true);
      assert.ok(stats.recordingsIndexed >= 1);
      assert.ok(stats.chatMessagesIndexed >= 3);

      const thaiHits = bookmarks.searchChat('สวัสดี');
      assert.ok(thaiHits.some((r) => r.recording === relName && r.comment.includes('สวัสดี')));

      const enHits = bookmarks.searchChat('nice');
      assert.ok(enHits.some((r) => r.recording === relName && r.user === 'u2'));

      const shortHits = bookmarks.searchChat('ok');
      assert.ok(shortHits.some((r) => r.recording === relName && r.comment === 'ok'));

      // Adversarial FTS5 / LIKE queries must not throw syntax errors
      for (const adv of ['"quoted"', 'a*b', 'OR AND NEAR', 'comment:foo', '50%', 'a_b']) {
        assert.ok(Array.isArray(db.searchChatIndexed(adv)));
      }

      db.removeRecording(relName);
      assert.equal(db.searchChatIndexed('สวัสดี').some((r) => r.recording === relName), false);
    }

    // mergeRecordingParts preserves startedAt & username from first source meta.json for dateless templates
    const m1 = `${creator}_title_one.mp4`;
    const m2 = `${creator}_title_two.mp4`;
    const m1Full = path.join(creatorDir, m1);
    const m2Full = path.join(creatorDir, m2);
    let mergedDateless = null;
    try {
      fs.copyFileSync(mp4Path, m1Full);
      fs.copyFileSync(mp4Path, m2Full);
      storage.updateRecordingMeta(`${creator}/${m1}`, { startedAt: baseTs, username: creator });
      const mRes = await storage.mergeRecordingParts([`${creator}/${m1}`, `${creator}/${m2}`], { deleteSources: true });
      mergedDateless = mRes.name;
      const mergedMeta = storage.readMeta(mergedDateless);
      assert.equal(mergedMeta.startedAt, baseTs);
      assert.equal(mergedMeta.username, creator);
    } finally {
      try { storage.deleteRecordingBundle(`${creator}/${m1}`); } catch {}
      try { storage.deleteRecordingBundle(`${creator}/${m2}`); } catch {}
      if (mergedDateless) try { storage.deleteRecordingBundle(mergedDateless); } catch {}
    }

    // Orphaned .ts cleanup in enforceRetention
    const orphanTs = path.join(creatorDir, `${creator}_orphan.ts`);
    fs.writeFileSync(orphanTs, 'ts-data');
    const oldTsMs = Date.now() - 10 * 24 * 60 * 60 * 1000;
    fs.utimesSync(orphanTs, oldTsMs / 1000, oldTsMs / 1000);
    const prevRet = settings.getSettings().retentionDays;
    try {
      settings.updateSettings({ retentionDays: 1 });
      const retRes = storage.enforceRetention(new Set());
      assert.ok(retRes.deletedTs.includes(`${creator}/${creator}_orphan.ts`));
      assert.equal(fs.existsSync(orphanTs), false);
    } finally {
      settings.updateSettings({ retentionDays: prevRet });
      try { fs.rmSync(orphanTs, { force: true }); } catch {}
    }

    // Delete removes bundle + empty creator folder
    assert.equal(storage.deleteRecordingBundle(relName), true);
    assert.equal(fs.existsSync(creatorDir), false);

    // Settings v2 persistence
    const updated = settings.updateSettings({
      organizeByCreator: true,
      filenameTemplate: '{username}_{date_iso}_{time_hms}',
      recordFormat: 'ts',
    });
    assert.equal(updated.organizeByCreator, true);
    assert.equal(updated.filenameTemplate, '{username}_{date_iso}_{time_hms}');
    assert.equal(updated.recordFormat, 'ts');

    // Watcher recordChat flag
    const wUser = `wchat_${Date.now()}`;
    const added = watcher.addToWatchlist(wUser, { autoRecord: false, recordChat: false });
    assert.equal(added.ok, true);
    assert.equal(watcher.getWatchlist().list.find((e) => e.username === wUser)?.recordChat, false);
    watcher.updateWatchEntry(wUser, { recordChat: true });
    assert.equal(watcher.getWatchlist().list.find((e) => e.username === wUser)?.recordChat, true);
    watcher.removeFromWatchlist(wUser);
  } finally {
    db.closeDb();
    if (prevDbEnv === undefined) delete process.env.RECORDER_DB_PATH;
    else process.env.RECORDER_DB_PATH = prevDbEnv;
    settings.updateSettings({
      organizeByCreator: prevSettings.organizeByCreator,
      filenameTemplate: prevSettings.filenameTemplate,
      recordFormat: prevSettings.recordFormat,
    });
    try { storage.deleteRecordingBundle(relName); } catch {}
    fs.rmSync(creatorDir, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
});

test('custom recordingsDir: validation, live folder switching, disk status, and folder browser', () => {
  const os = require('os');
  const settings = require('../lib/settings');
  const storage = require('../lib/storage');
  const highlights = require('../lib/highlights');
  const recorder = require('../lib/recorder');

  const prevDir = settings.getSettings().recordingsDir || '';
  const root = path.parse(os.tmpdir()).root;

  // Reject drive/filesystem root, UNC, relative, control chars, APP_ROOT and its parent
  assert.equal(settings.validateRecordingsDirPath(root).ok, false);
  assert.equal(settings.validateRecordingsDirPath('\\\\server\\share\\rec').ok, false);
  assert.equal(settings.validateRecordingsDirPath('//server/share/rec').ok, false);
  assert.equal(settings.validateRecordingsDirPath('relative/folder').ok, false);
  assert.equal(settings.validateRecordingsDirPath('bad\0path').ok, false);
  assert.equal(settings.validateRecordingsDirPath(settings.APP_ROOT).ok, false);
  assert.equal(settings.validateRecordingsDirPath(path.dirname(settings.APP_ROOT)).ok, false);
  assert.equal(settings.validateRecordingsDirPath(path.join(settings.APP_ROOT, 'lib')).ok, false);
  if (process.platform === 'win32') {
    assert.equal(settings.validateRecordingsDirPath('C:relative').ok, false);
    assert.equal(settings.validateRecordingsDirPath('C:\\Windows\\System32').ok, false);
  } else {
    assert.equal(settings.validateRecordingsDirPath('/etc').ok, false);
  }

  // Default recordings dir normalizes to empty string
  assert.deepEqual(settings.validateRecordingsDirPath(settings.DEFAULT_RECORDINGS_DIR), { ok: true, value: '' });
  assert.deepEqual(settings.validateRecordingsDirPath(''), { ok: true, value: '' });

  const customBase = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-custom-storage-'));
  const customDir = path.join(customBase, 'MyRecordings');
  try {
    const validCheck = settings.validateRecordingsDirPath(customDir);
    assert.equal(validCheck.ok, true);
    assert.equal(validCheck.value, path.resolve(customDir));

    // Switch recordingsDir live
    const pub = settings.updateSettings({ recordingsDir: customDir });
    assert.equal(pub.recordingsDir, path.resolve(customDir));
    assert.equal(pub.effectiveRecordingsDir, path.resolve(customDir));
    assert.equal(storage.getRecordingsDir(), path.resolve(customDir));
    assert.equal(storage.RECORDINGS_DIR, path.resolve(customDir));
    assert.equal(recorder.RECORDINGS_DIR, path.resolve(customDir));
    assert.equal(storage.getClipsDir(), path.join(path.resolve(customDir), 'highlights'));
    assert.equal(highlights.CLIPS_DIR, path.join(path.resolve(customDir), 'highlights'));

    for (const sub of ['thumbs', 'audio', 'highlights']) {
      assert.equal(fs.existsSync(path.join(customDir, sub)), true);
    }

    const disk = storage.getDiskStatus();
    assert.equal(disk.recordingsDir, path.resolve(customDir));
    assert.equal(disk.isCustomDir, true);
    assert.equal(disk.pathAccessible, true);

    // listRecordingFiles reads from active custom directory
    const dummyName = `custom_rec_${Date.now()}.mp4`;
    fs.writeFileSync(path.join(customDir, dummyName), 'MP4');
    assert.ok(storage.listRecordingFiles().includes(dummyName));

    // createStorageSubdir and browseStorageDir work on custom path
    const mk = storage.createStorageSubdir(customBase, 'SubFolderA');
    assert.equal(mk.ok, true);
    assert.equal(fs.existsSync(mk.path), true);
    assert.throws(() => storage.createStorageSubdir(customBase, 'SubFolderA'), /already exists/i);

    const browse = storage.browseStorageDir(customBase);
    assert.equal(browse.currentPath, path.resolve(customBase));
    assert.equal(browse.canSelectCurrent, true);
    assert.ok(browse.directories.some((d) => d.name === 'MyRecordings'));
    assert.ok(browse.directories.some((d) => d.name === 'SubFolderA'));

    const browseRoot = storage.browseStorageDir(root);
    assert.equal(browseRoot.canSelectCurrent, false);
    assert.equal(browseRoot.parentPath, null);
  } finally {
    try { settings.updateSettings({ recordingsDir: prevDir }); } catch {}
    fs.rmSync(customBase, { recursive: true, force: true });
  }
});
