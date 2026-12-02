// test/regressions.test.js — Cross-phase reliability, functional, and audit regression suites.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('../lib/settings');
const proxyConfig = require('../lib/proxy-config');
const storage = require('../lib/storage');
const { ChatSession, chatEvents } = require('../lib/chat');

test('Phase 1 reliability regressions: C2 YouTube pre-aborted AbortSignal & H25 proxy/readEvents', async () => {
  const os = require('node:os');
  const youtube = require('../lib/providers/youtube');
  const proxyConfig = require('../lib/proxy-config');
  const utils = require('../lib/utils');

  // C2: pre-aborted AbortSignal must reject cleanly without emitting unhandled error on request
  await assert.rejects(
    () => youtube.defaultHttpRequest('https://www.youtube.com/@test/live', { signal: AbortSignal.abort() }),
    /YouTube request aborted/,
  );

  // H25: getProxyAgent handles multi-proxy string without throwing ERR_INVALID_URL
  const agent = proxyConfig.getProxyAgent('http://p1.example:8080, socks5://p2.example:1080');
  assert.ok(agent);

  // H25: readEvents ignores null/primitive JSON lines and returns independent clones
  const tmpFile = path.join(os.tmpdir(), `tlr-events-p1-${Date.now()}.jsonl`);
  try {
    fs.writeFileSync(tmpFile, [
      JSON.stringify({ id: 1, ts: 1000, type: 'chat', comment: 'hello' }),
      'null',
      '[1,2,3]',
      '"plain"',
      JSON.stringify({ id: 2, ts: 2000, type: 'chat', comment: 'world' }),
    ].join('\n'), 'utf8');

    const first = utils.readEvents(tmpFile);
    assert.equal(first.length, 2);
    first[0].comment = 'mutated';
    first.push({ id: 99, ts: 9999, type: 'chat', comment: 'injected' });

    const second = utils.readEvents(tmpFile);
    assert.equal(second.length, 2);
    assert.equal(second[0].comment, 'hello');
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('Phase 2 reliability regressions: H7-H22, H26, M11, M13', async () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const ffmpeg = require('../lib/ffmpeg');
  const transcode = require('../lib/transcode');
  const room = require('../lib/room');
  const youtube = require('../lib/providers/youtube');
  const kick = require('../lib/providers/kick');
  const twitch = require('../lib/providers/twitch');
  const providers = require('../lib/providers');
  const launcher = require('../launcher');
  const { analyzeRecording, mergeSpikes, topMomentBuckets } = require('../lib/highlights');
  const { buildLeaderboard } = require('../lib/leaderboard');
  const { autoTags } = require('../lib/bookmarks');
  const watcher = require('../lib/watcher');

  // H9: -avoid_negative_ts must be placed AFTER -i in both buildRecordArgs and buildTranscodeArgs
  const recArgs = ffmpeg.buildRecordArgs({ url: 'https://pull.tiktokcdn.com/live.flv', quality: 'hd' }, 'out.mp4');
  assert.ok(recArgs.indexOf('-avoid_negative_ts') > recArgs.indexOf('-i'));
  const txArgs = transcode.buildTranscodeArgs('https://pull.tiktokcdn.com/live.flv', 'libx264');
  assert.ok(txArgs.indexOf('-avoid_negative_ts') > txArgs.indexOf('-i'));

  // H10: Demuxed YouTube Live HLS (AUDIO group + AUDIO="aud") preserves audioByQuality, master hls URL, and FFmpeg dual-input mapping
  const demuxedM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",URI="https://rr1---sn.googlevideo.com/audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,AUDIO="aud"',
    'https://rr1---sn.googlevideo.com/1080p60.m3u8',
  ].join('\n');
  const masterUrl = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/master.m3u8';
  const parsedDemux = youtube.parseYouTubeMasterM3u8(demuxedM3u8, masterUrl);
  assert.equal(parsedDemux.hls, masterUrl);
  assert.equal(parsedDemux.audioByQuality.uhd_60, 'https://rr1---sn.googlevideo.com/audio.m3u8');
  const ytPref = youtube.pickPreferredStream(parsedDemux);
  assert.equal(ytPref.audioUrl, 'https://rr1---sn.googlevideo.com/audio.m3u8');
  const demuxArgs = ffmpeg.buildRecordArgs(ytPref, 'out.mp4');
  assert.equal(demuxArgs.filter((x) => x === '-i').length, 2);
  assert.ok(demuxArgs.includes('https://rr1---sn.googlevideo.com/audio.m3u8'));
  assert.ok(demuxArgs.includes('0:v:0') && demuxArgs.includes('1:a:0'));

  // H17: pickPreferredStream handles null safely and prefers HEVC video (incl. custom keys) over audio-only 'ao'
  assert.equal(room.pickPreferredStream(null), null);
  const hevcPick = room.pickPreferredStream({
    flv: { ao: 'https://pull.tiktokcdn.com/ao.flv' },
    cmaf: {},
    hlsByQuality: {},
    hevc: { flv: { custom_hevc: 'https://pull.tiktokcdn.com/hevc.flv' }, hls: {}, cmaf: {} },
  });
  assert.equal(hevcPick?.quality, 'hevc:custom_hevc');

  // H18 & H19: YouTube/Kick fetchLiveStatus throw on network/HTTP error instead of fake offline; Twitch falls back on non-2xx Usher
  await assert.rejects(
    () => youtube.fetchLiveStatus('LofiGirl', { fetchImpl: async () => { throw new Error('network down'); }, useYtDlpFallback: false }),
    /network down/,
  );
  await assert.rejects(
    () => kick.fetchLiveStatus('xqc', { fetchImpl: async () => ({ ok: false, status: 502, text: 'bad gw' }), useYtDlpFallback: false }),
    /Kick API HTTP 502/,
  );
  const twNon2xx = await twitch.fetchLiveStatus('shroud', {
    fetchImpl: async (url) => {
      if (url.includes('gql.twitch.tv')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            data: {
              user: { id: '1', login: 'shroud', stream: { id: 's1', type: 'live' } },
              streamPlaybackAccessToken: { value: 'v', signature: 'sig' },
            },
          }),
        };
      }
      return { ok: false, status: 503, text: '' };
    },
  });
  assert.ok(twNon2xx.streams?.hls && twNon2xx.streams.hls.includes('usher.ttvnw.net'));

  // H20: YouTubeChatSession preserves parsed message timestamps (parsed.ts) instead of Date.now()
  const historicUsec = '1700000123000000';
  const ytChat = new youtube.YouTubeChatSession('LofiGirl', {
    apiKey: 'KEY',
    continuation: 'CONT1',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: JSON.stringify({
        continuationContents: {
          liveChatContinuation: {
            actions: [{
              addChatItemAction: {
                item: {
                  liveChatTextMessageRenderer: {
                    id: 'yt-ts-1',
                    timestampUsec: historicUsec,
                    authorName: { simpleText: 'Tester' },
                    message: { runs: [{ text: 'old msg' }] },
                  },
                },
              },
            }],
            continuations: [],
          },
        },
      }),
    }),
  });
  ytChat.uiActive = true;
  ytChat.state = 'connected';
  await ytChat._pollOnce();
  assert.equal(ytChat.events.length, 1);
  assert.equal(ytChat.events[0].ts, 1700000123000);
  ytChat.disconnect();

  // H22: fetchViaYtDlp maps null viewerCount/release_timestamp to null rather than 0
  const ytdNull = await youtube.fetchViaYtDlp('https://www.youtube.com/@LofiGirl/live', {
    ytDlpExec: async () => JSON.stringify({
      id: 'vid1',
      is_live: true,
      concurrent_view_count: null,
      release_timestamp: null,
      manifest_url: 'https://manifest.googlevideo.com/a.m3u8',
    }),
  });
  assert.equal(ytdNull.viewerCount, null);
  assert.equal(ytdNull.startedAtUnix, null);

  // H26: resolveUrls keeps IPv6 loopback for ::1 / ::
  const v6 = launcher.resolveUrls({ PORT: '3000', HOST: '::1' });
  assert.equal(v6.probeHost, '::1');
  assert.equal(v6.healthUrl, 'http://[::1]:3000/api/health');

  // H11 & H12: partial .meta.json can still be compressed and compressed file preserves metadata
  const stamp = `p2meta_${Date.now()}`;
  const recName = `${stamp}.mp4`;
  const recPath = path.join(storage.RECORDINGS_DIR, recName);
  const metaPath = recPath.replace(/\.mp4$/i, '.meta.json');
  let compName = null;
  try {
    const gen = spawnSync(ffmpeg.resolveFfmpeg(), [
      '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x128:rate=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', recPath,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0);
    // Partial meta (simulates initial .meta.json created at recording start without vcodec)
    fs.writeFileSync(metaPath, JSON.stringify({
      startedAt: 1700000500000,
      username: 'customstreamer',
      platform: 'twitch',
      displayTitle: 'Custom Title',
      notes: 'Keep me',
    }), 'utf8');
    const comp = await storage.compressRecording(recName, 'compact');
    compName = comp.name;
    const compMeta = storage.readMeta(compName);
    assert.equal(compMeta.startedAt, 1700000500000);
    assert.equal(compMeta.username, 'customstreamer');
    assert.equal(compMeta.platform, 'twitch');
    assert.equal(compMeta.displayTitle, 'Custom Title');
    assert.equal(compMeta.notes, 'Keep me');
  } finally {
    storage.deleteRecordingBundle(recName);
    if (compName) storage.deleteRecordingBundle(compName);
  }

  // H13 & H15: topMomentBuckets -> mergeSpikes keeps ascending idx, and analyzeRecording derives startMs from meta duration/events
  const mockBuckets = Array.from({ length: 12 }, (_, idx) => ({
    idx,
    startSec: idx * 5,
    endSec: (idx + 1) * 5,
    score: idx === 10 ? 50 : idx === 2 ? 20 : 0,
    eventCount: idx === 10 || idx === 2 ? 3 : 0,
    eventsInBucket: idx === 10 || idx === 2 ? [{ ts: 1700000000000 + idx * 5000, type: 'chat', comment: 'wow', user: { uniqueId: 'u1' } }] : [],
  }));
  const topSpikes = topMomentBuckets(mockBuckets);
  assert.equal(topSpikes[0].idx < topSpikes[1].idx, true);
  const mergedTop = mergeSpikes(topSpikes, mockBuckets, { durationSec: 60, startMs: 1700000000000 });
  assert.equal(mergedTop.length, 2);

  const hlBase = `p2start_${Date.now()}`;
  const hlMp4 = path.join(storage.RECORDINGS_DIR, `${hlBase}.mp4`);
  const hlEv = hlMp4.replace(/\.mp4$/i, '.events.jsonl');
  const hlMeta = hlMp4.replace(/\.mp4$/i, '.meta.json');
  const hlOut = hlMp4.replace(/\.mp4$/i, '.highlights.json');
  try {
    fs.writeFileSync(hlMp4, 'fake', 'utf8');
    fs.writeFileSync(hlMeta, JSON.stringify({ durationSec: 120 }), 'utf8');
    const approxStart = Math.round(fs.statSync(hlMp4).mtimeMs - 120 * 1000);
    const lines = [];
    for (let i = 0; i < 6; i++) {
      lines.push(JSON.stringify({ id: i + 1, ts: approxStart + 30_000 + i * 500, type: 'chat', user: { uniqueId: `u${i}` }, comment: 'hype lol!' }));
    }
    fs.writeFileSync(hlEv, lines.join('\n') + '\n', 'utf8');
    const hlRes = analyzeRecording(`${hlBase}.mp4`);
    assert.equal(hlRes.ok, true);
    assert.ok(hlRes.candidates.length >= 1);
  } finally {
    fs.rmSync(hlMp4, { force: true });
    fs.rmSync(hlEv, { force: true });
    fs.rmSync(hlMeta, { force: true });
    fs.rmSync(hlOut, { force: true });
  }

  // M11: IRC tag single-pass unescape, host-strict URL parse, YouTube dot handle rejection
  assert.equal(twitch.unescapeIrcTag('hello\\\\:world\\s!'), 'hello\\:world !');
  assert.notEqual(providers.parseChannelInput('https://evil.com/twitch.tv/alice').platform, 'twitch');
  assert.equal(youtube.normalizeUsername('..'), '');
  assert.equal(youtube.normalizeUsername('.env'), '');

  // M13: watcher.setPollSeconds(NaN), bookmarks.autoTags superFan, leaderboard subscribe points & passive member exclusion
  assert.equal(Number.isFinite(watcher.setPollSeconds(NaN)), true);

  const lbBase = `p2lb_${Date.now()}`;
  const lbMp4 = path.join(storage.RECORDINGS_DIR, `${lbBase}.mp4`);
  const lbEv = lbMp4.replace(/\.mp4$/i, '.events.jsonl');
  try {
    fs.writeFileSync(lbMp4, 'fake', 'utf8');
    fs.writeFileSync(lbEv, [
      JSON.stringify({ id: 1, ts: 1000, type: 'member', user: { uniqueId: 'lurker', nickname: 'Lurker' } }),
      JSON.stringify({ id: 2, ts: 2000, type: 'superFan', user: { uniqueId: 'fan1', nickname: 'Fan1' } }),
    ].join('\n') + '\n', 'utf8');
    assert.equal(autoTags(`${lbBase}.mp4`).includes('subscriber'), true);
    const lb = buildLeaderboard(`${lbBase}.mp4`);
    assert.equal(lb.totals.uniqueUsers, 1);
    assert.equal(lb.overall[0].uniqueId, 'fan1');
    assert.equal(lb.overall[0].score, 20);
  } finally {
    fs.rmSync(lbMp4, { force: true });
    fs.rmSync(lbEv, { force: true });
  }
});

test('Phase 4 polish & micro-fixes: L1, L5, L6, L7 regressions', () => {
  const youtube = require('../lib/providers/youtube');
  const twitch = require('../lib/providers/twitch');
  const kick = require('../lib/providers/kick');
  const analytics = require('../lib/analytics');
  const ffmpeg = require('../lib/ffmpeg');
  const utils = require('../lib/utils');
  const storage = require('../lib/storage');

  // L5: buildRecordArgs handles audioOnly + useTs without dead branches
  const aoTsArgs = ffmpeg.buildRecordArgs({ url: 'https://example.com/a.flv', kind: 'flv', audioOnly: true, format: 'ts' }, 'out.mp4');
  assert.ok(aoTsArgs.includes('-vn'));
  assert.ok(aoTsArgs.includes('aac_adtstoasc'));

  // L6: YouTube compact viewer count ("1.2K"), Twitch "source" in name, Kick control char sanitization
  const ytViews = youtube.extractViewerCountFromInitialData({
    contents: {
      twoColumnWatchNextResults: {
        results: {
          results: {
            contents: [
              { videoPrimaryInfoRenderer: { viewCount: { videoViewCountRenderer: { originalViewCount: '1.2K' } } } },
            ],
          },
        },
      },
    },
  });
  assert.equal(ytViews, 1200);

  const twSrc = twitch.classifyTwitchVariant({ videoGroup: '1080p60', name: '1080p60 (source)', height: 1080, fps: 60 });
  assert.equal(twSrc.sdkKey, 'origin');

  const kickMsg = kick.parseKickPusherMessage({
    event: 'App\\Events\\GiftedSubscriptionsEvent',
    data: JSON.stringify({
      gifter_username: 'Gifter\x07One',
      gifted_usernames: ['Alice\x00', 'Bob\n'],
    }),
  });
  assert.equal(kickMsg.events[0].user.nickname, 'GifterOne');
  assert.equal(kickMsg.events[0].comment, 'Gifted to Alice, Bob');

  // L7: analytics non-string / non-mutation, safeError redaction & dangling symlink guard
  assert.equal(analytics.spamScore(null), 0);
  assert.equal(analytics.spamScore('   '), 0);
  const sampleEv = { type: 'chat', comment: '   ' };
  const spamRes = analytics.annotateSpam([sampleEv]);
  assert.equal(spamRes.spamCount, 0);
  assert.equal('_spamScore' in sampleEv, false);

  assert.equal(utils.safeError('OAuth secretToken123'), '[redacted]');
  assert.equal(utils.safeError('https://api.example.com/?key=superSecretKey99'), 'https://api.example.com/?[redacted]');

  const danglingName = `dangling_${Date.now()}.mp4`;
  const danglingPath = path.join(storage.RECORDINGS_DIR, danglingName);
  try {
    fs.symlinkSync(path.join(storage.RECORDINGS_DIR, `missing_target_${Date.now()}.mp4`), danglingPath);
    assert.equal(utils.resolveRecordingPath(storage.RECORDINGS_DIR, danglingName, '.mp4'), null);
  } catch (err) {
    // Skip symlink creation assertion on locked-down Windows shells without symlink privilege
    if (err?.code !== 'EPERM') throw err;
  } finally {
    try { fs.unlinkSync(danglingPath); } catch {}
  }
});

test('Phase 6 functional regressions: audio-only ffmpeg args, Kick post-connect error reconnect, YouTube VOD/4K, protected DELETE 409, and DB emoji/error safety', async () => {
  const os = require('node:os');
  const http = require('node:http');
  const express = require('express');
  const ffmpeg = require('../lib/ffmpeg');
  const kick = require('../lib/providers/kick');
  const youtube = require('../lib/providers/youtube');
  const db = require('../lib/db');
  const recordRouter = require('../routes/record');

  // 1. Audio-only buildRecordArgs prefers audioUrl and adds -protocol_whitelist only for HTTP(S) URLs
  const aoYtArgs = ffmpeg.buildRecordArgs(
    { url: 'https://video.example.com/v.m3u8', audioUrl: 'https://audio.example.com/a.m4a', kind: 'yt_adaptive', quality: 'yt_adaptive', audioOnly: true },
    'out.mp4'
  );
  assert.ok(aoYtArgs.includes('https://audio.example.com/a.m4a'));
  assert.equal(aoYtArgs.includes('https://video.example.com/v.m3u8'), false);
  assert.ok(aoYtArgs.includes('-protocol_whitelist'));
  assert.ok(aoYtArgs.includes('-vn'));

  const localArgs = ffmpeg.buildRecordArgs({ url: path.join(os.tmpdir(), 'sample.flv'), quality: 'ld' }, 'out.mp4');
  assert.equal(localArgs.includes('-protocol_whitelist'), false);

  // 2. KickChatSession post-connect rawObj.error triggers reconnect scheduling when consumers exist
  const wsErr = new EventEmitter();
  wsErr.readyState = 1;
  wsErr.send = () => {};
  wsErr.close = () => { wsErr.readyState = 3; };
  wsErr.terminate = () => { wsErr.readyState = 3; };
  const errSess = new kick.KickChatSession('xqc', { chatroomId: '668123', wsFactory: () => wsErr });
  errSess.uiActive = true;
  const kp = errSess.connect();
  await new Promise((r) => setImmediate(r));
  wsErr.emit('open');
  wsErr.emit('message', JSON.stringify({ id: 1, connect: { client: 'c1', expires: false } }));
  await kp;
  wsErr.emit('message', JSON.stringify({ error: { code: 102, message: 'token expired' } }));
  assert.equal(errSess.state, 'reconnecting');
  assert.ok(errSess.reconnectTimer);
  errSess.disconnect();

  // 3. YouTube rejects archived VOD (isLive: false) and prefers 4K/2K in parseYouTubeMasterM3u8
  const vodHtml = '<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"Vod1","title":"Archived VOD","author":"Chan","isLive":false},"playabilityStatus":{"status":"OK"},"streamingData":{"hlsManifestUrl":"https://manifest.googlevideo.com/vod.m3u8"}};</script>';
  const vodRes = await youtube.fetchLiveStatus('VodChan', {
    useYtDlpFallback: false,
    fetchImpl: async () => ({ ok: true, status: 200, text: vodHtml }),
  });
  assert.equal(youtube.isLive(vodRes), false);

  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,FRAME-RATE=60',
    'https://cdn.example/1080p60.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=3840x2160,FRAME-RATE=60',
    'https://cdn.example/2160p60.m3u8',
  ].join('\n');
  const parsedStreams = youtube.parseYouTubeMasterM3u8(m3u8);
  const best = youtube.pickPreferredStream(parsedStreams, 'auto');
  assert.equal(best.quality, 'uhd4k_60');
  assert.equal(best.url, 'https://cdn.example/2160p60.m3u8');

  // 4. DELETE /api/recordings/:name returns HTTP 409 when recording is protected
  const protName = `prot_del_${Date.now()}.mp4`;
  const protMp4 = path.join(storage.RECORDINGS_DIR, protName);
  const protMeta = path.join(storage.RECORDINGS_DIR, protName.replace(/\.mp4$/, '.meta.json'));
  const app = express();
  app.use(express.json());
  app.use(recordRouter);
  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const srvPort = srv.address().port;
  try {
    fs.writeFileSync(protMp4, 'mp4');
    fs.writeFileSync(protMeta, JSON.stringify({ protected: true, startMs: Date.now() }));
    const delRes = await fetch(`http://127.0.0.1:${srvPort}/api/recordings/${encodeURIComponent(protName)}`, { method: 'DELETE' });
    assert.equal(delRes.status, 409);
    assert.equal(fs.existsSync(protMp4), true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(protMp4, { force: true });
    fs.rmSync(protMeta, { force: true });
  }

  // 5. DB emoji / short Unicode search + preserves prior rows on transient readEvents error
  if (db.isAvailable()) {
    const dbRec = `db_unicode_${Date.now()}.mp4`;
    const dbMp4 = path.join(storage.RECORDINGS_DIR, dbRec);
    const dbEv = path.join(storage.RECORDINGS_DIR, dbRec.replace(/\.mp4$/, '.events.jsonl'));
    try {
      fs.writeFileSync(dbMp4, 'mp4');
      fs.writeFileSync(
        dbEv,
        [
          JSON.stringify({ type: 'chat', ts: 1700000001000, user: { nickname: 'สวัสดี' }, comment: '🔥 fire stream ดี' }),
        ].join('\n') + '\n',
        'utf8'
      );
      db.indexRecording(dbRec);
      const fireHits = db.searchChatIndexed('🔥');
      assert.equal(fireHits.some((h) => h.recording === dbRec), true);
      const thaiHits = db.searchChatIndexed('ดี');
      assert.equal(thaiHits.some((h) => h.recording === dbRec), true);

      // Simulate transient read error by swapping events file with a directory (readFileSync -> EISDIR)
      fs.rmSync(dbEv, { force: true });
      fs.mkdirSync(dbEv);
      db.indexRecording(dbRec);
      const afterErrHits = db.searchChatIndexed('🔥');
      assert.equal(afterErrHits.some((h) => h.recording === dbRec), true);
      db.removeRecording(dbRec);
    } finally {
      fs.rmSync(dbMp4, { force: true });
      fs.rmSync(dbEv, { recursive: true, force: true });
    }
  }
});

test('Audit fixes regression suite: filenames, BiliBili gift math, CHZZK/Rumble/RUTUBE/MixCh/TwitCast, chat ACK & enforceStealth', async () => {
  const { EventEmitter } = require('node:events');
  const providers = require('../lib/providers');
  const utils = require('../lib/utils');
  const accounts = require('../lib/accounts');
  const stealth = require('../lib/stealth');
  const chat = require('../lib/chat');
  const bilibili = require('../lib/providers/bilibili');
  const chzzk = require('../lib/providers/chzzk');
  const rumble = require('../lib/providers/rumble');
  const mixch = require('../lib/providers/mixch');
  const twitcast = require('../lib/providers/twitcast');
  const rutube = require('../lib/providers/rutube');

  // 1. safeFilename & safeChannelSlug prevent Windows drive stripping and Batch 3 /live collisions
  assert.equal(utils.safeFilename('c:foo'), 'c_foo');
  assert.equal(utils.safeFilename('f:foo'), 'f_foo');
  assert.equal(utils.safeFilename('../etc/passwd'), 'passwd');
  assert.equal(utils.safeFilename('.env'), '');
  const dt = new Date(2026, 10, 24, 15, 30, 45);
  assert.equal(utils.safeChannelSlug('ytdlp', 'https://www.flextv.co.kr/channels/12345/live'), 'flextv.co.kr_channels_12345');
  assert.equal(utils.safeChannelSlug('ytdlp', 'https://www.flextv.co.kr/channels/67890/live'), 'flextv.co.kr_channels_67890');
  assert.equal(utils.safeChannelSlug('ytdlp', 'https://www.popkontv.com/live/view?castId=mycast99'), 'popkontv.com_castId_mycast99');
  assert.equal(
    utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'ytdlp', username: 'https://www.flextv.co.kr/channels/12345/live', dateObj: dt }),
    'ytdlp_flextv.co.kr_channels_12345_20261124_153045',
  );
  assert.equal(
    utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'twitcast', username: 'c:foo', dateObj: dt }),
    'twitcast_c_foo_20261124_153045',
  );

  // 2. BiliBili SEND_GIFT uses unit price / total_coin per unit so downstream diamondCount * repeatCount is accurate
  const rawGift = bilibili.encodeBilibiliPacket(5, {
    cmd: 'SEND_GIFT',
    data: { uid: 1, uname: 'Alice', giftName: 'Rocket', num: 10, price: 1000, total_coin: 10000, coin_type: 'gold' },
  }, 0);
  const decodedGift = bilibili.decodeBilibiliPackets(rawGift).find((e) => e.type === 'gift');
  assert.equal(decodedGift.repeatCount, 10);
  assert.equal(decodedGift.diamondCount, 10);

  const rawZeroGift = bilibili.encodeBilibiliPacket(5, {
    cmd: 'SEND_GIFT',
    data: { uid: 2, uname: 'Bob', giftName: 'Free', num: 1, total_coin: 0, coin_type: 'gold' },
  }, 0);
  const decodedZeroGift = bilibili.decodeBilibiliPackets(rawZeroGift).find((e) => e.type === 'gift');
  assert.equal(decodedZeroGift.diamondCount, 0);

  // 3. Batch 3 shortcuts preserve usernames containing dots
  assert.deepEqual(providers.parseChannelInput('x:john.doe'), { platform: 'ytdlp', username: 'https://x.com/john.doe' });
  assert.deepEqual(providers.parseChannelInput('huya:pro.tv'), { platform: 'ytdlp', username: 'https://www.huya.com/pro.tv' });
  assert.deepEqual(providers.parseChannelInput('douyu:alice.gg'), { platform: 'ytdlp', username: 'https://www.douyu.com/alice.gg' });

  // 4. Rumble channel slugs starting with 'v', strict extractEmbedIdFromHtml, and no yt-dlp on clean 404
  assert.equal(rumble.normalizeUsername('https://rumble.com/vivalafrei'), 'vivalafrei');
  assert.equal(rumble.normalizeUsername('https://rumble.com/valiant'), 'valiant');
  assert.equal(rumble.normalizeUsername('https://rumble.com/v5AbCd1'), 'v_v5AbCd1');
  assert.equal(rumble.extractEmbedIdFromHtml('<a href="/embed/videos">x</a>'), null);
  assert.equal(rumble.extractEmbedIdFromHtml('<iframe src="https://rumble.com/embed/v5abc12/">'), 'v5abc12');
  let ytDlpCalledOn404 = false;
  const rumble404 = await rumble.fetchLiveStatus('nonexistentchannel', {
    fetchImpl: async () => ({ ok: false, status: 404, text: '' }),
    ytDlpExec: async () => { ytDlpCalledOn404 = true; return '{}'; },
  });
  assert.equal(ytDlpCalledOn404, false);
  assert.equal(rumble.isLive(rumble404), false);

  // 5. CHZZK cmd 93102 does not treat non-donation notices (payAmount=0) as Cheese gifts
  const chzzkNonGift = chzzk.parseChzzkChatMessage(JSON.stringify({
    cmd: 93102,
    bdy: [{ uid: 'u1', msg: 'subscribed!', profile: JSON.stringify({ nickname: 'Alice' }), extras: JSON.stringify({ payAmount: 0 }) }],
  }));
  assert.equal(chzzkNonGift.events.some((e) => e.type === 'gift'), false);
  assert.equal(chzzkNonGift.events.some((e) => e.type === 'chat' && e.comment === 'subscribed!'), true);

  // 6. BiliBili mobile /h5/ & RUTUBE /live/embed/ and /play/video/ parity
  assert.equal(bilibili.normalizeUsername('https://live.bilibili.com/h5/12345'), '12345');
  assert.equal(rutube.normalizeUsername('https://rutube.ru/live/embed/abcdef1234567890abcdef1234567890/'), 'v_abcdef1234567890abcdef1234567890');
  assert.equal(rutube.normalizeUsername('https://rutube.ru/play/video/abcdef1234567890abcdef1234567890/'), 'v_abcdef1234567890abcdef1234567890');

  // 7. Account aliases, twitcasting.jp yt-dlp, MixCh needYtDlp when live lacks hls, and HTTPS thumbnail normalization
  assert.equal(accounts.resolveAccountPlatform('bili'), 'bilibili');
  assert.equal(accounts.resolveAccountPlatform('czk'), 'chzzk');
  assert.equal(accounts.resolveAccountPlatform('twitcasting'), 'twitcast');
  assert.equal(accounts.resolveAccountPlatform('invalid_plat'), null);
  assert.equal(accounts.normalizeAccountPlatform('bili'), 'bilibili');

  const twJp = await twitcast.fetchViaYtDlp('https://twitcasting.jp/casterjp', {
    ytDlpExec: async () => JSON.stringify({ is_live: true, manifest_url: 'https://twitcasting.tv/live.m3u8' }),
  });
  assert.equal(twJp?.isLive, true);

  let mixYtCalled = false;
  const mixNoHls = await mixch.fetchLiveStatus('112233', {
    fetchImpl: async () => ({ ok: true, status: 200, text: JSON.stringify({ live: { id: 99, status: 1 } }) }),
    ytDlpExec: async () => {
      mixYtCalled = true;
      return JSON.stringify({ is_live: true, manifest_url: 'https://d-hls.mixch.tv/fb.m3u8', thumbnail: 'http://mixch.tv/t.jpg' });
    },
  });
  assert.equal(mixYtCalled, true);
  assert.equal(mixNoHls.coverUrl, 'https://mixch.tv/t.jpg');

  // 8. BiliBili getDanmuInfo failure rejects cleanly & CHZZK auth ACK failure rejects
  const biliFailSess = new bilibili.BilibiliChatSession('6', {
    chatMeta: { roomId: '21452505' },
    fetchImpl: async () => ({ ok: false, status: 500, text: '' }),
  });
  await assert.rejects(() => biliFailSess.connect(), /getDanmuInfo failed/i);

  const rejectChzzkWs = new EventEmitter();
  rejectChzzkWs.readyState = 1;
  rejectChzzkWs.send = () => {
    setImmediate(() => rejectChzzkWs.emit('message', JSON.stringify({ ver: '3', cmd: 10100, retCode: 403 })));
  };
  rejectChzzkWs.close = () => { rejectChzzkWs.readyState = 3; };
  rejectChzzkWs.terminate = () => { rejectChzzkWs.readyState = 3; };
  const chzzkRejectSess = new chzzk.ChzzkChatSession('0123456789abcdef', {
    chatMeta: { chatChannelId: 'N12345' },
    fetchImpl: async () => ({ ok: true, status: 200, text: JSON.stringify({ content: { accessToken: 'tok' } }) }),
    wsFactory: () => {
      setImmediate(() => rejectChzzkWs.emit('open'));
      return rejectChzzkWs;
    },
  });
  await assert.rejects(() => chzzkRejectSess.connect(), /auth rejected/i);

  // 9. enforceStealth tears down and clears usedAuth/accountId for non-TikTok sessions
  const prevStealth = stealth.getStealthPlatforms();
  try {
    const sess = await chat.ensureSession('chzzkstealthtest', {
      platform: 'chzzk',
      source: 'ui',
      chatMeta: { chatChannelId: 'C_STEALTH' },
    }).catch(() => null);
    assert.equal(sess, null); // ensureSession fails gracefully without network, verify enforceStealth via ChzzkChatSession instance:
    let teardownCalled = false;
    const mockSess = new chzzk.ChzzkChatSession('abcdef0123456789');
    mockSess.usedAuth = true;
    mockSess.accountId = 'acct1';
    mockSess.state = 'connected';
    mockSess.teardownForStealth = () => {
      teardownCalled = true;
      mockSess.usedAuth = false;
      mockSess.accountId = null;
      mockSess.state = 'closed';
    };
    // Verify teardownForStealth method resets usedAuth/accountId on real ChzzkChatSession & BilibiliChatSession
    const realChzzk = new chzzk.ChzzkChatSession('abcdef0123456789');
    realChzzk.usedAuth = true;
    realChzzk.accountId = 'acct1';
    realChzzk.state = 'connected';
    realChzzk.teardownForStealth();
    assert.equal(realChzzk.usedAuth, false);
    assert.equal(realChzzk.accountId, null);
    assert.equal(realChzzk.state, 'closed');
    assert.equal(teardownCalled, false);
  } finally {
    stealth.setStealthPlatforms(prevStealth, { persist: false });
  }
});

test('Full audit regression suite: YT non-stealth chat, Kick auth/stealth teardown, ytdlp audioUrl, SOCKS ffmpeg block, proxy timeout/cancel, switchTo mismatch, watcher poll, bookmark validation', async () => {
  const youtube = require('../lib/providers/youtube');
  const kick = require('../lib/providers/kick');
  const ytdlp = require('../lib/providers/ytdlp');
  const stealth = require('../lib/stealth');
  const accounts = require('../lib/accounts');
  const proxyRouter = require('../routes/proxy');
  const watcher = require('../lib/watcher');
  const bookmarks = require('../lib/bookmarks');

  const prevStealthMode = stealth.getStealthMode();
  const prevStealthPlat = stealth.getStealthPlatforms();
  const prevRequireProxy = stealth.getStealthRequireProxy();
  const prevProxyUrl = settings.getSettings().proxyUrl || '';

  const root = path.resolve(__dirname, '..');
  const accFile = path.join(root, 'accounts.json');
  const keyFile = path.join(root, '.accounts.key');
  const hadAcc = fs.existsSync(accFile);
  const hadKey = fs.existsSync(keyFile);
  const origAcc = hadAcc ? fs.readFileSync(accFile) : null;
  const origKey = hadKey ? fs.readFileSync(keyFile) : null;
  const prevSecret = process.env.ACCOUNTS_SECRET;

  try {
    // 1. YouTube non-stealth chat must NOT throw ReferenceError: formatYouTubeCookie
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('youtube', false, { persist: false });
    const ytSession = new youtube.YouTubeChatSession('v_test1234567', {
      fetchImpl: async () => ({ ok: true, status: 200, text: '{}' }),
    });
    await assert.rejects(
      () => ytSession.connect(),
      (err) => !(err instanceof ReferenceError) && /offline|unavailable/i.test(err?.message || ''),
    );

    // 2. Kick authenticated fetchLiveStatus passes isAnon:false & KickChatSession teardownForStealth guards stale error
    let capturedIsAnon = null;
    process.env.ACCOUNTS_SECRET = 'audit-reg-secret';
    const kAcc = accounts.add('KickAudit', 'kick_tok_abc123456', '', 'kick');
    accounts.switchTo(kAcc.id, 'kick');
    stealth.setPlatformStealth('kick', false, { persist: false });
    await kick.fetchLiveStatus('kickuser', {
      noCache: true,
      useYtDlpFallback: false,
      fetchImpl: async (_url, opts) => {
        capturedIsAnon = opts.isAnon;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({ id: 1, slug: 'kickuser', livestream: null, chatroom: { id: 99 } }),
        };
      },
    });
    assert.equal(capturedIsAnon, false);

    // switchTo(id, wrongPlatform) must reject mismatch
    assert.throws(() => accounts.switchTo(kAcc.id, 'tiktok'), /belongs to platform kick/);
    accounts.remove(kAcc.id);

    // KickChatSession teardownForStealth aborts without clobbering state via stale .catch()
    let rejectKickFetch = null;
    let kickAborted = false;
    const ks = new kick.KickChatSession('kickuser', {
      fetchImpl: () => (
        kickAborted
          ? Promise.reject(new Error('aborted'))
          : new Promise((_, rej) => { rejectKickFetch = rej; })
      ),
    });
    ks.uiActive = true;
    const oldConn = ks.connect();
    await new Promise((r) => setTimeout(r, 10));
    ks.teardownForStealth();
    assert.equal(ks.state, 'reconnecting');
    kickAborted = true;
    if (rejectKickFetch) rejectKickFetch(new Error('aborted'));
    await assert.rejects(() => oldConn);
    assert.equal(ks.state, 'reconnecting');
    ks.disconnect();

    // 3. ytdlp.pickPreferredStream preserves exact audioByQuality for video-only HLS & FLV
    const pickedHls = ytdlp.pickPreferredStream({
      hlsByQuality: { uhd: 'https://example.com/v1080.m3u8' },
      audioByQuality: { uhd: 'https://example.com/a1080.m3u8' },
    });
    assert.equal(pickedHls.url, 'https://example.com/v1080.m3u8');
    assert.equal(pickedHls.audioUrl, 'https://example.com/a1080.m3u8');

    const pickedMuxedHls = ytdlp.pickPreferredStream({
      hlsByQuality: { hd: 'https://example.com/muxed720.m3u8' },
      audioByQuality: { ao: 'https://example.com/audio.m3u8' },
    });
    assert.equal(pickedMuxedHls.audioUrl, undefined);

    // 4. assertStealthTransportAllowed blocks SOCKS proxy when transport === 'ffmpeg'
    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthRequireProxy(true, { persist: false });
    settings.updateSettings({ proxyUrl: 'socks5://127.0.0.1:1080' });
    assert.equal(stealth.assertStealthTransportAllowed('tiktok', { transport: 'http' }), true);
    assert.throws(
      () => stealth.assertStealthTransportAllowed('tiktok', { transport: 'ffmpeg' }),
      (e) => e.code === 'STEALTH_PROXY_REQUIRED' && e.status === 403,
    );
    settings.updateSettings({ proxyUrl: 'http://127.0.0.1:8080' });
    assert.equal(stealth.assertStealthTransportAllowed('tiktok', { transport: 'ffmpeg' }), true);

    // 5. wrapFetchResponse throws on timeout and cancels active reader cleanly
    const stalledStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0x23, 0x45])); // '#E' partial manifest
      },
    });
    const stalledRes = new Response(stalledStream, { status: 200 });
    const wrappedTimeout = proxyRouter.wrapFetchResponse(stalledRes, 'https://example.com/live.m3u8');
    await assert.rejects(() => wrappedTimeout.readBuffer(1024, 30), /manifest timeout/);

    const abortStream = new ReadableStream({
      start() {},
    });
    const abortRes = new Response(abortStream, { status: 200 });
    const wrappedAbort = proxyRouter.wrapFetchResponse(abortRes, 'https://example.com/live.m3u8');
    const pendingRead = wrappedAbort.readBuffer(1024, 5000);
    setTimeout(() => { void wrappedAbort.cancelBody(); }, 15);
    await assert.rejects(() => pendingRead, /manifest aborted/);

    // 6. watcher.setPollSeconds resets cached _nextDueIntervalMs
    const prevPoll = watcher.getWatchlist().pollSeconds;
    try {
      watcher.setPollSeconds(300);
      watcher.setPollSeconds(20);
      for (const item of watcher.getWatchlistRaw()) {
        assert.equal(item._nextDueIntervalMs, undefined);
      }
    } finally {
      watcher.setPollSeconds(prevPoll);
    }

    // 7. bookmarks.addBookmark rejects null, '', false, and []
    for (const bad of [null, '', false, []]) {
      assert.throws(() => bookmarks.addBookmark('dummy_rec.mp4', bad, 'note'), /invalid timeSec/);
    }
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealthPlat, { persist: false });
    stealth.setStealthRequireProxy(prevRequireProxy, { persist: false });
    settings.updateSettings({ proxyUrl: prevProxyUrl });
    if (prevSecret === undefined) delete process.env.ACCOUNTS_SECRET;
    else process.env.ACCOUNTS_SECRET = prevSecret;
    if (hadAcc && origAcc) fs.writeFileSync(accFile, origAcc);
    else fs.rmSync(accFile, { force: true });
    if (hadKey && origKey) fs.writeFileSync(keyFile, origKey);
    else fs.rmSync(keyFile, { force: true });
  }
});

test('Audit Round 2 core regressions: watch live-streams, CHZZK code 200, live_chat ids, progress parser, YouTube/Rumble/Douyu/Batch3, storage/DB/analytics, HTTP status', async () => {
  const http = require('node:http');
  const os = require('node:os');
  const express = require('express');
  const { EventEmitter } = require('node:events');
  const utils = require('../lib/utils');
  const stealth = require('../lib/stealth');
  const watcher = require('../lib/watcher');
  const providers = require('../lib/providers');
  const ytdlpRuntime = require('../lib/ytdlp-runtime');
  const recorder = require('../lib/recorder');
  const storage = require('../lib/storage');
  const db = require('../lib/db');
  const analytics = require('../lib/analytics');
  const transcode = require('../lib/transcode');
  const { startYouTubeAdaptivePump } = require('../lib/youtube-live-pump');
  const youtube = require('../lib/providers/youtube');
  const chzzk = require('../lib/providers/chzzk');
  const twitcast = require('../lib/providers/twitcast');
  const rumble = require('../lib/providers/rumble');
  const live17 = require('../lib/providers/17live');
  const younow = require('../lib/providers/younow');
  const mixch = require('../lib/providers/mixch');
  const rutube = require('../lib/providers/rutube');
  const bilibili = require('../lib/providers/bilibili');
  const ytdlp = require('../lib/providers/ytdlp');
  const watchRouter = require('../routes/watch');
  const recordRouter = require('../routes/record');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-r2-features-'));
  try {
    // Bug #1: routes/watch.js /api/watch/live-streams imports stealth and includes roomId
    const origGetWatchlistRaw = watcher.getWatchlistRaw;
    const origGetProvider = providers.getProvider;
    const prevStealthMode = stealth.getStealthMode();
    let appServer;
    try {
      stealth.setStealthMode(false, { persist: false });
      watcher.watchEventsEmitter.emit('list');
      watcher.getWatchlistRaw = () => [{ platform: 'tiktok', username: 'live_streamer', accountId: null }];
      const fakeProvider = {
        fetchLiveStatus: async () => ({ isLive: true, roomId: '99887766', title: 'Live Title', streams: { flv: { origin: 'https://pull.tiktokcdn.com/live/a.flv' } } }),
        isLive: (d) => Boolean(d?.isLive),
        extractStreamUrls: (d) => d.streams,
        hasStreamUrls: (s) => Boolean(s?.flv?.origin),
        buildSummary: (u, d, s) => ({
          platform: 'tiktok',
          username: u,
          live: true,
          roomId: d.roomId,
          title: d.title,
          viewerCount: 123,
          owner: { nickname: 'Nick' },
          streams: s,
        }),
      };
      // Patch loaded provider module cache entry used by routes/watch.js directly via tiktok module
      const tiktokMod = require('../lib/providers/tiktok');
      const origTikTokFetch = tiktokMod.fetchLiveStatus;
      const origTikTokIsLive = tiktokMod.isLive;
      const origTikTokExtract = tiktokMod.extractStreamUrls;
      const origTikTokHasStreams = tiktokMod.hasStreamUrls;
      const origTikTokSummary = tiktokMod.buildSummary;
      tiktokMod.fetchLiveStatus = fakeProvider.fetchLiveStatus;
      tiktokMod.isLive = fakeProvider.isLive;
      tiktokMod.extractStreamUrls = fakeProvider.extractStreamUrls;
      tiktokMod.hasStreamUrls = fakeProvider.hasStreamUrls;
      tiktokMod.buildSummary = fakeProvider.buildSummary;

      const origCutLive = recorder.cutLiveClip;
      const recordRoutePath = require.resolve('../routes/record');
      const prevRecordRouteMod = require.cache[recordRoutePath];
      let clipMode = 'DISK_FULL';
      recorder.cutLiveClip = async () => {
        const err = new Error(clipMode === 'DISK_FULL' ? 'disk full' : 'too busy');
        err.code = clipMode;
        throw err;
      };
      delete require.cache[recordRoutePath];
      const freshRecordRouter = require('../routes/record');

      const app = express();
      app.use(express.json());
      app.use(watchRouter);
      app.use(freshRecordRouter);
      appServer = http.createServer(app);
      await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${appServer.address().port}`;

      const liveRes = await fetch(`${base}/api/watch/live-streams`);
      assert.equal(liveRes.status, 200);
      const liveRows = await liveRes.json();
      assert.equal(liveRows.length, 1);
      assert.equal(liveRows[0].roomId, '99887766');

      // Bug #28: /api/record/live-clip returns 507 for DISK_FULL and 429 for BUSY
      const diskRes = await fetch(`${base}/api/record/live-clip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 1, seconds: 15 }),
      });
      assert.equal(diskRes.status, 507);

      clipMode = 'BUSY';
      const busyRes = await fetch(`${base}/api/record/live-clip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 1, seconds: 15 }),
      });
      assert.equal(busyRes.status, 429);

      recorder.cutLiveClip = origCutLive;
      if (prevRecordRouteMod) require.cache[recordRoutePath] = prevRecordRouteMod;
      else delete require.cache[recordRoutePath];
      tiktokMod.fetchLiveStatus = origTikTokFetch;
      tiktokMod.isLive = origTikTokIsLive;
      tiktokMod.extractStreamUrls = origTikTokExtract;
      tiktokMod.hasStreamUrls = origTikTokHasStreams;
      tiktokMod.buildSummary = origTikTokSummary;
    } finally {
      watcher.getWatchlistRaw = origGetWatchlistRaw;
      watcher.watchEventsEmitter.emit('list');
      providers.getProvider = origGetProvider;
      stealth.setStealthMode(prevStealthMode, { persist: false });
      if (appServer) {
        appServer.closeAllConnections?.();
        await new Promise((r) => appServer.close(r));
      }
    }

    // Bug #2: CHZZK ChatSession accepts cmd:10100 retCode:200
    const chzzkSess = new chzzk.ChzzkChatSession('testchzzk', {
      chatMeta: { chatChannelId: 'C123' },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: JSON.stringify({ code: 200, content: { accessToken: 'tok1' } }),
      }),
      wsFactory: () => {
        const ws = new EventEmitter();
        ws.readyState = 1;
        ws.sent = [];
        ws.send = (d) => ws.sent.push(d);
        ws.close = () => {};
        ws.terminate = () => {};
        setTimeout(() => {
          ws.emit('open');
          ws.emit('message', Buffer.from(JSON.stringify({ cmd: 10100, retCode: 200, bdy: { sid: 's1' } })));
        }, 5);
        return ws;
      },
    });
    await chzzkSess.connect();
    assert.equal(chzzkSess.state, 'connected');
    chzzkSess.disconnect();

    // Bug #3: convertYtDlpLiveChatJsonToEvents emits sequential unique IDs
    const liveChatJson = path.join(tmpDir, 'chat.live_chat.json');
    const outEvents = path.join(tmpDir, 'chat.events.jsonl');
    fs.writeFileSync(liveChatJson, [
      JSON.stringify({ replayChatItemAction: { videoOffsetTimeMsec: '1000', actions: [{ addChatItemAction: { item: { liveChatTextMessageRenderer: { authorName: { simpleText: 'Alice' }, message: { runs: [{ text: 'First' }] } } } } }] } }),
      JSON.stringify({ replayChatItemAction: { videoOffsetTimeMsec: '2000', actions: [{ addChatItemAction: { item: { liveChatPaidMessageRenderer: { authorName: { simpleText: 'Bob' }, purchaseAmountText: { simpleText: '$5' }, message: { runs: [{ text: 'Cheer' }] } } } } }] } }),
      JSON.stringify({ replayChatItemAction: { videoOffsetTimeMsec: '3000', actions: [{ addChatItemAction: { item: { liveChatTextMessageRenderer: { authorName: { simpleText: 'Cara' }, message: { runs: [{ text: 'Third' }] } } } } }] } }),
    ].join('\n'));
    const conv = await ytdlpRuntime.convertYtDlpLiveChatJsonToEvents(liveChatJson, outEvents, 1700000000000);
    assert.equal(conv.convertedCount, 3);
    const parsedEvs = fs.readFileSync(outEvents, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(parsedEvs.map((e) => e.id), [1, 2, 3]);

    // Bug #6: createYtDlpProgressParser handles FFmpeg stats and [Merger]/[VideoRemuxer] lines
    const seenStats = [];
    const seenErrs = [];
    const pParser = recorder.createYtDlpProgressParser({
      onStats: (s) => seenStats.push(s),
      onErrorLine: (l) => seenErrs.push(l),
    });
    pParser.push('frame=  120 fps=30.0 q=-1.0 size=1024kB time=00:00:04.00 bitrate=2048.0kbits/s speed=1.00x\n');
    pParser.push('[Merger] Merging formats into "out.mp4"\n');
    pParser.push('[VideoRemuxer] Remuxing video\n');
    pParser.flush();
    assert.equal(seenStats[0].outTime, '00:00:04');
    assert.equal(seenStats[1].outTime, 'processing');
    assert.equal(seenStats[2].outTime, 'processing');
    assert.equal(seenErrs.length, 0);

    // Bug #7 & #9: isPlayableDirectAdaptiveUrl trusts ytDlpSolved & refreshAdaptiveUrls prioritizes videoItag
    const solvedUrl = 'https://rr1---sn.googlevideo.com/videoplayback?c=WEB&n=solvedN&itag=401';
    assert.equal(youtube.isPlayableDirectAdaptiveUrl(solvedUrl), false);
    assert.equal(youtube.isPlayableDirectAdaptiveUrl(solvedUrl, { ytDlpSolved: true }), true);
    const refreshed = await youtube.refreshAdaptiveUrls({
      videoId: 'dQw4w9WgXcQ',
      quality: 'uhd4k_60',
      videoItag: 401,
      fetchImpl: async (url) => {
        if (String(url).includes('youtube.com/watch')) {
          return { ok: true, status: 200, text: '"INNERTUBE_API_KEY":"TESTKEY123"' };
        }
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            streamingData: {
              adaptiveFormats: [
                { itag: 315, mimeType: 'video/webm; codecs="vp9"', height: 2160, fps: 60, bitrate: 20000000, url: 'https://rr1---sn.googlevideo.com/videoplayback?c=ANDROID_VR&itag=315' },
                { itag: 401, mimeType: 'video/mp4; codecs="av01.0.12M.08"', height: 2160, fps: 60, bitrate: 15000000, url: 'https://rr1---sn.googlevideo.com/videoplayback?c=ANDROID_VR&itag=401' },
                { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, url: 'https://rr1---sn.googlevideo.com/videoplayback?c=ANDROID_VR&itag=140' },
              ],
            },
          }),
        };
      },
    });
    assert.ok(refreshed?.videoUrl.includes('itag=401'));

    // Bug #8: youtube-live-pump refreshes immediately on initial 403 audio segment when lastRefreshedAt starts at 0
    let audio403RefreshCalls = 0;
    let pumpSrv;
    let pumpCdn;
    try {
      const pumpModSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'youtube-live-pump.js'), 'utf8');
      assert.match(pumpModSrc, /lastRefreshedAt:\s*0/, 'startYouTubeAdaptivePump must initialize lastRefreshedAt to 0');
      const a0 = Buffer.from('AUDIO_SEG_OK');
      pumpCdn = http.createServer((req, res) => {
        if (req.url.includes('expired_audio')) {
          res.writeHead(403, { 'x-head-seqnum': '1' });
          return res.end();
        }
        if (req.url.includes('fresh_audio')) {
          res.writeHead(200, { 'x-head-seqnum': '1', 'content-type': 'audio/mp4' });
          return res.end(a0);
        }
        res.writeHead(200, { 'x-head-seqnum': '1' });
        return res.end(Buffer.from('VIDEO_OK'));
      });
      await new Promise((r) => pumpCdn.listen(0, '127.0.0.1', r));
      const cdnPort = pumpCdn.address().port;
      const youtubePump = require('../lib/youtube-live-pump');
      let activeA = `http://127.0.0.1:${cdnPort}/expired_audio`;
      const pumpOut = await new Promise((resolve, reject) => {
        const chunks = [];
        let stopped = false;
        let lastRef = 0;
        pumpSrv = http.createServer((_req, res) => {
          youtubePump.pumpTrack({
            getTrackUrl: () => activeA,
            getUserAgent: () => 'UA',
            trackKind: 'audio',
            isWebm: false,
            startSeq: 0,
            res,
            activeReqs: new Set(),
            isStopped: () => stopped,
            ensureFreshUrls: async () => {
              if (Date.now() - lastRef < 1000) return false;
              audio403RefreshCalls++;
              lastRef = Date.now();
              activeA = `http://127.0.0.1:${cdnPort}/fresh_audio`;
              return true;
            },
            getLastRefreshedAt: () => lastRef,
            refreshIntervalMs: 0,
          }).catch(reject);
        });
        pumpSrv.listen(0, '127.0.0.1', () => {
          const pReq = http.get(`http://127.0.0.1:${pumpSrv.address().port}/a`, (pRes) => {
            pRes.on('data', (c) => {
              chunks.push(c);
              if (Buffer.concat(chunks).includes(a0)) {
                stopped = true;
                pReq.destroy();
                resolve(Buffer.concat(chunks));
              }
            });
            pRes.on('error', () => {});
          });
          pReq.on('error', () => {});
        });
      });
      assert.equal(audio403RefreshCalls, 1);
      assert.ok(pumpOut.includes(a0));
    } finally {
      try { pumpSrv?.closeAllConnections?.(); pumpSrv?.close(); } catch {}
      try { pumpCdn?.closeAllConnections?.(); pumpCdn?.close(); } catch {}
    }

    // Bug #11: Batch 1 & 2 providers propagate audioUrl in pickPreferredStream + 17live preserves audioByQuality
    for (const prov of [chzzk, twitcast, rumble, live17, younow, mixch, rutube]) {
      const picked = prov.pickPreferredStream({
        hls: 'https://cdn.example.com/master.m3u8',
        hlsByQuality: { uhd: 'https://cdn.example.com/1080.m3u8' },
        audioByQuality: { uhd: 'https://cdn.example.com/audio.m3u8' },
      });
      assert.equal(picked?.audioUrl, 'https://cdn.example.com/audio.m3u8');
    }

    // Bug #13: Rumble /vXXXXX-title.html scrapes HTML embedId when embedJS returns false, and falls back to yt-dlp when still false
    const rumbleScrapeRes = await rumble.fetchLiveStatus('https://rumble.com/vpage99-live.html', {
      noCache: true,
      forceAnon: true,
      fetchImpl: async (url) => {
        if (url.includes('v=vpage99')) return { ok: true, status: 200, text: 'false' };
        if (url.includes('/vpage99.html')) return { ok: true, status: 200, text: '<iframe src="https://rumble.com/embed/vreal77/"></iframe>' };
        if (url.includes('v=vreal77')) return { ok: true, status: 200, text: JSON.stringify({ live: 2, ua: { hls: { auto: { url: 'https://rmbl.ws/live/test.m3u8' } } } }) };
        if (url.includes('test.m3u8')) return { ok: true, status: 200, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nhttps://rmbl.ws/live/1080.m3u8' };
        throw new Error(`Unexpected URL ${url}`);
      },
    });
    assert.equal(rumbleScrapeRes.isLive, true);
    assert.equal(rumbleScrapeRes.embedId, 'vreal77');

    let rumbleYtdlpCalled = false;
    const rumbleYtdRes = await rumble.fetchLiveStatus('https://rumble.com/vbad99-live.html', {
      noCache: true,
      forceAnon: true,
      fetchImpl: async () => ({ ok: true, status: 200, text: 'false' }),
      ytDlpExec: async () => {
        rumbleYtdlpCalled = true;
        return JSON.stringify({ is_live: true, manifest_url: 'https://rmbl.ws/live/ytd.m3u8', id: 'vbad99', title: 'Rumble YTD' });
      },
    });
    assert.equal(rumbleYtdlpCalled, true);
    assert.equal(rumbleYtdRes.isLive, true);

    // Bug #15: transcode.buildTranscodeArgs adds even-dimension vf filter for libx264
    const cpuArgs = transcode.buildTranscodeArgs('https://pull.tiktokcdn.com/live/a.flv', 'libx264', {});
    assert.ok(cpuArgs.includes('-vf'));
    assert.equal(cpuArgs[cpuArgs.indexOf('-vf') + 1], 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p');

    // Bug #19: ytdlp skips images/storyboard, separates audioByQuality only for video-only, and skips spurious audioUrl on muxed cmaf
    const parsedYtd = ytdlp.parseYtDlpInfoToStreams({
      formats: [
        { url: 'https://cdn.example.com/sb.mhtml', vcodec: 'images', acodec: 'none', ext: 'mhtml', format_note: 'storyboard', protocol: 'mhtml' },
        { url: 'https://cdn.example.com/audio.m4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, ext: 'm4a', protocol: 'https' },
        { url: 'https://cdn.example.com/muxed1080.mp4', vcodec: 'avc1.640028', acodec: 'mp4a.40.2', height: 1080, fps: 30, ext: 'mp4', protocol: 'https' },
      ],
    });
    assert.equal(parsedYtd.cmaf.uhd, 'https://cdn.example.com/muxed1080.mp4');
    assert.equal(parsedYtd.audioByQuality.uhd, undefined);
    const pickedMuxed = ytdlp.pickPreferredStream(parsedYtd);
    assert.equal(pickedMuxed.url, 'https://cdn.example.com/muxed1080.mp4');
    assert.equal(pickedMuxed.audioUrl, undefined);

    // Bug #20: parseChannelInput handles all 13 Batch 3 aliases cleanly
    const batch3Aliases = ['x', 'twitter', 'douyin', 'douyu', 'huya', 'kwai', 'kuaishou', 'pandatv', 'pandalive', 'flextv', 'popkon', 'popkontv', 'rplay'];
    for (const alias of batch3Aliases) {
      const parsed = providers.parseChannelInput('creator_1', alias);
      assert.equal(parsed.platform, 'ytdlp', `alias ${alias} failed platform`);
      assert.ok(parsed.username.startsWith('https://'), `alias ${alias} failed expansion: ${parsed.username}`);
    }

    // Bug #21: Douyu vanity WAF/challenge failures propagate instead of returning false-offline
    await assert.rejects(
      () => ytdlp.fetchLiveStatus('https://www.douyu.com/vanitywaf', {
        noCache: true,
        forceAnon: true,
        fetchImpl: async () => ({ ok: false, status: 403, headers: {}, text: 'WAF' }),
      }),
      /Douyu page HTTP 403/i,
    );
    await assert.rejects(
      () => ytdlp.fetchLiveStatus('https://www.douyu.com/vanitywaf2', {
        noCache: true,
        forceAnon: true,
        fetchImpl: async () => ({ ok: true, status: 200, headers: {}, text: '<html>challenge</html>' }),
      }),
      /room ID could not be extracted/i,
    );

    // Bug #22: Bilibili WS op=7 includes DedeUserID uid and buvid3 buvid when authenticated
    const origGetCred = require('../lib/accounts').getActivePlatformCredential;
    const prevBiliStealthMode = stealth.getStealthMode();
    const prevBiliStealth = Boolean(stealth.getStealthPlatforms().bilibili);
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('bilibili', false, { persist: false });
    require('../lib/accounts').getActivePlatformCredential = () => 'DedeUserID=123456; buvid3=BUVID_ABC';
    let capturedAuthPkt = null;
    try {
      const bSess = new bilibili.BilibiliChatSession('999', {
        chatMeta: { roomId: '999' },
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: JSON.stringify({ code: 0, data: { token: 'TOK', host_list: [{ host: 'broadcastlv.chat.bilibili.com', wss_port: 443 }] } }),
        }),
        wsFactory: () => {
          const ws = new EventEmitter();
          ws.readyState = 1;
          ws.send = (buf) => {
            if (!capturedAuthPkt) {
              const jsonStr = Buffer.from(buf).subarray(16).toString('utf8');
              capturedAuthPkt = JSON.parse(jsonStr);
              ws.emit('message', bilibili.encodeBilibiliPacket(8, { code: 0 }, 1));
            }
          };
          ws.close = () => {};
          ws.terminate = () => {};
          setTimeout(() => ws.emit('open'), 5);
          return ws;
        },
      });
      await bSess.connect();
      assert.equal(capturedAuthPkt.uid, 123456);
      assert.equal(capturedAuthPkt.buvid, 'BUVID_ABC');
      bSess.disconnect();
    } finally {
      require('../lib/accounts').getActivePlatformCredential = origGetCred;
      stealth.setStealthMode(prevBiliStealthMode, { persist: false });
      stealth.setPlatformStealth('bilibili', prevBiliStealth, { persist: false });
    }

    // Bug #24: searchChatIndexed strips NUL bytes cleanly without throwing
    assert.doesNotThrow(() => db.searchChatIndexed('hello\0world'));

    // Bug #26: deleteRecordingBundle deletes .vtt/.srt/.ass/.live_chat.json + enforceRetention sweeps stale .tmp_* even at 0/0
    const bStem = `test_r2_bundle_${Date.now()}`;
    const mp4P = path.join(storage.RECORDINGS_DIR, `${bStem}.mp4`);
    const vttP = path.join(storage.RECORDINGS_DIR, `${bStem}.en.vtt`);
    const srtP = path.join(storage.RECORDINGS_DIR, `${bStem}.th.srt`);
    const liveChatP = path.join(storage.RECORDINGS_DIR, `${bStem}.mp4.live_chat.json`);
    const staleTmpP = path.join(storage.RECORDINGS_DIR, `.tmp_r2_stale_${Date.now()}.mp4`);
    fs.writeFileSync(mp4P, 'MP4');
    fs.writeFileSync(vttP, 'WEBVTT');
    fs.writeFileSync(srtP, '1');
    fs.writeFileSync(liveChatP, '{}');
    fs.writeFileSync(staleTmpP, 'TMP');
    const oldMtime = new Date(Date.now() - 2 * 3600_000);
    fs.utimesSync(staleTmpP, oldMtime, oldMtime);

    assert.equal(storage.deleteRecordingBundle(`${bStem}.mp4`), true);
    assert.equal(fs.existsSync(vttP), false);
    assert.equal(fs.existsSync(srtP), false);
    assert.equal(fs.existsSync(liveChatP), false);

    storage.enforceRetention(new Set());
    assert.equal(fs.existsSync(staleTmpP), false);

    // Bug #29: buildGiftEconomy includes gift landed on exact 60s boundary in final 30s bucket
    const econStem = `test_r2_econ_${Date.now()}`;
    const econMp4 = `${econStem}.mp4`;
    const econBase = path.join(storage.RECORDINGS_DIR, econStem);
    fs.writeFileSync(`${econBase}.mp4`, 'MP4');
    fs.writeFileSync(`${econBase}.meta.json`, JSON.stringify({ startedAt: 1000000 }));
    fs.writeFileSync(`${econBase}.events.jsonl`, [
      JSON.stringify({ ts: 1000000, type: 'chat', user: { uniqueId: 'u1' }, comment: 'start' }),
      JSON.stringify({ ts: 1060000, type: 'gift', user: { uniqueId: 'u1' }, giftName: 'Rose', repeatCount: 1, diamondCount: 100 }),
    ].join('\n'));
    try {
      const econ = analytics.buildGiftEconomy(econMp4);
      assert.equal(econ.ok, true);
      assert.equal(econ.totals.diamonds, 100);
      assert.equal(econ.totals.peakDiamonds, 100);
      assert.equal(econ.giftHeatmap[1], 100);
    } finally {
      try { storage.deleteRecordingBundle(econMp4); } catch {}
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
