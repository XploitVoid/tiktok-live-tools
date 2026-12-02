// test/providers-extended.test.js — Extended providers (CHZZK, BiliBili, TwitCasting, Rumble, 17LIVE, YouNow, MixCh, RUTUBE, Douyu, yt-dlp runtime) tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('../lib/settings');

test('Multi-platform Roadmap Phase 1: CHZZK, BiliBili, TwitCasting, and Rumble providers + chat', async () => {
  const { EventEmitter } = require('node:events');
  const zlib = require('zlib');
  const providers = require('../lib/providers');
  const chat = require('../lib/chat');
  const chzzk = require('../lib/providers/chzzk');
  const bilibili = require('../lib/providers/bilibili');
  const twitcast = require('../lib/providers/twitcast');
  const rumble = require('../lib/providers/rumble');

  // 1. Registry & URL/prefix parsing
  for (const id of ['chzzk', 'bilibili', 'twitcast', 'rumble']) {
    assert.ok(providers.SUPPORTED_PLATFORMS.includes(id), `missing provider ${id}`);
  }
  assert.equal(providers.normalizePlatform('czk'), 'chzzk');
  assert.equal(providers.normalizePlatform('bili'), 'bilibili');
  assert.equal(providers.normalizePlatform('twitcasting'), 'twitcast');

  assert.deepEqual(providers.parseChannelInput('czk:AbCd1234EfGh'), {
    platform: 'chzzk',
    username: 'abcd1234efgh',
  });
  assert.deepEqual(providers.parseChannelInput('https://chzzk.naver.com/live/0123456789abcdef0123456789abcdef'), {
    platform: 'chzzk',
    username: '0123456789abcdef0123456789abcdef',
  });
  assert.deepEqual(providers.parseChannelInput('bili:777888'), {
    platform: 'bilibili',
    username: '777888',
  });
  assert.deepEqual(providers.parseChannelInput('https://live.bilibili.com/blanc/123456?from=search'), {
    platform: 'bilibili',
    username: '123456',
  });
  assert.deepEqual(providers.parseChannelInput('twitcasting:c:MyCaster'), {
    platform: 'twitcast',
    username: 'c:mycaster',
  });
  assert.deepEqual(providers.parseChannelInput('https://twitcasting.tv/CasterOne/movie/9988'), {
    platform: 'twitcast',
    username: 'casterone',
  });
  assert.deepEqual(providers.parseChannelInput('https://rumble.com/c/MyChannel/live'), {
    platform: 'rumble',
    username: 'mychannel',
  });
  assert.deepEqual(providers.parseChannelInput('https://rumble.com/user/UserOne/live'), {
    platform: 'rumble',
    username: 'u_userone',
  });
  assert.deepEqual(providers.parseChannelInput('https://rumble.com/v5AbCdE-live-stream.html'), {
    platform: 'rumble',
    username: 'v_v5AbCdE',
  });

  assert.equal(providers.derivePlatformFromFilename('chzzk_chan/chzzk_chan_20260101.mp4', null, 'chzzk_chan'), 'chzzk');
  assert.equal(providers.stripPlatformPrefix('bilibili_12345'), '12345');
  assert.equal(providers.stripPlatformPrefix('twitcast_user1'), 'user1');
  assert.equal(providers.stripPlatformPrefix('rumble_mychan'), 'mychan');

  // 2. CHZZK live-detail + master m3u8 + Naver WS chat
  const chzzkStatus = await chzzk.fetchLiveStatus('https://chzzk.naver.com/live/0123456789abcdef', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('/live-detail')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            code: 200,
            content: {
              liveId: 9001,
              liveTitle: 'CHZZK Live Title',
              status: 'OPEN',
              liveImageUrl: 'https://livecloud-thumb.akamaized.net/img_{type}.jpg',
              concurrentUserCount: 1234,
              openDate: '2026-01-15 20:00:00',
              chatChannelId: 'N12345',
              liveCategoryValue: 'Just Chatting',
              channel: {
                channelId: '0123456789abcdef',
                channelName: 'ChzzkStreamer',
                channelImageUrl: 'https://nng-phinf.pstatic.net/avatar.jpg',
                verifiedMark: true,
                followerCount: 50000,
              },
              livePlaybackJson: JSON.stringify({
                media: [
                  { mediaId: 'LLHLS', protocol: 'LLHLS', path: 'https://livecloud.pstatic.net/llhls.m3u8' },
                  { mediaId: 'HLS', protocol: 'HLS', path: 'https://livecloud.pstatic.net/master.m3u8' },
                ],
              }),
            },
          }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://livecloud.pstatic.net/1080p60.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(chzzk.isLive(chzzkStatus), true);
  const chzzkStreams = chzzk.extractStreamUrls(chzzkStatus);
  assert.equal(chzzk.hasStreamUrls(chzzkStreams), true);
  assert.equal(chzzk.pickPreferredStream(chzzkStreams).url, 'https://livecloud.pstatic.net/1080p60.m3u8');
  const chzzkSummary = chzzk.buildSummary('0123456789abcdef', chzzkStatus, chzzkStreams);
  assert.equal(chzzkSummary.roomId, '9001');
  assert.equal(chzzkSummary.coverUrl, 'https://livecloud-thumb.akamaized.net/img_1080.jpg');
  assert.equal(chzzkSummary.startedAtUnix, Math.floor(Date.parse('2026-01-15T20:00:00+09:00') / 1000));

  const fakeChzzkWs = new EventEmitter();
  fakeChzzkWs.readyState = 1;
  fakeChzzkWs.sent = [];
  fakeChzzkWs.send = (d) => {
    const parsed = JSON.parse(d);
    fakeChzzkWs.sent.push(parsed);
    if (parsed.cmd === 100) {
      setImmediate(() => fakeChzzkWs.emit('message', JSON.stringify({ ver: '3', cmd: 10100, retCode: 0, bdy: { uuid: 'u' } })));
    }
  };
  fakeChzzkWs.close = () => { fakeChzzkWs.readyState = 3; fakeChzzkWs.emit('close'); };

  const chzzkSess = new chzzk.ChzzkChatSession('0123456789abcdef', {
    chatMeta: { chatChannelId: 'N12345' },
    fetchImpl: async (url) => {
      if (url.includes('chats/access-token')) {
        return { ok: true, status: 200, text: JSON.stringify({ content: { accessToken: 'chzzk_acc_tok' } }) };
      }
      return { ok: false, status: 404, text: '' };
    },
    wsFactory: () => {
      setImmediate(() => fakeChzzkWs.emit('open'));
      return fakeChzzkWs;
    },
  });
  chzzkSess.uiActive = true;
  await chzzkSess.connect();
  assert.equal(fakeChzzkWs.sent[0].cmd, 100);
  assert.equal(fakeChzzkWs.sent[0].bdy.accTkn, 'chzzk_acc_tok');
  fakeChzzkWs.emit('message', JSON.stringify({ ver: '3', cmd: 0 }));
  assert.equal(fakeChzzkWs.sent[1].cmd, 10000);
  fakeChzzkWs.emit('message', JSON.stringify({
    ver: '3',
    cmd: 93101,
    bdy: [{
      uid: 'u1',
      msg: 'hello chzzk',
      profile: JSON.stringify({ nickname: 'NaverUser', userIdHash: 'h1' }),
    }],
  }));
  fakeChzzkWs.emit('message', JSON.stringify({
    ver: '3',
    cmd: 93102,
    bdy: [{
      uid: 'u2',
      msg: 'cheese!',
      profile: JSON.stringify({ nickname: 'Donor', userIdHash: 'h2' }),
      extras: JSON.stringify({ payAmount: 5000 }),
    }],
  }));
  const chzzkEvs = chzzkSess.snapshot(0);
  assert.equal(chzzkEvs.some((e) => e.type === 'chat' && e.comment === 'hello chzzk' && e.user.nickname === 'NaverUser'), true);
  assert.equal(chzzkEvs.some((e) => e.type === 'gift' && e.giftName === 'Cheese' && e.diamondCount === 50), true);
  chzzkSess.disconnect();

  // 3. BiliBili Room/get_info + Master/info + getRoomPlayInfo + Danmaku binary WS
  const biliStatus = await bilibili.fetchLiveStatus('https://live.bilibili.com/6', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('Room/get_info')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            code: 0,
            data: {
              room_id: 21452505,
              short_id: 6,
              uid: 8899,
              live_status: 1,
              title: 'BiliBili Stream',
              online: 4321,
              user_cover: 'https://i0.hdslb.com/bfs/live/cover.jpg',
              live_time: '2026-01-15 19:00:00',
              area_name: 'Gaming',
            },
          }),
        };
      }
      if (url.includes('Master/info')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            code: 0,
            data: {
              info: { uname: 'BiliHost', face: 'https://i0.hdslb.com/bfs/face/avatar.jpg' },
              follower_num: 12000,
            },
          }),
        };
      }
      if (url.includes('getRoomPlayInfo')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            code: 0,
            data: {
              playurl_info: {
                playurl: {
                  stream: [
                    {
                      protocol_name: 'http_hls',
                      format: [{
                        format_name: 'ts',
                        codec: [{
                          codec_name: 'avc',
                          current_qn: 10000,
                          base_url: '/live-bvc/stream.m3u8',
                          url_info: [{ host: 'https://d1--cn-gotcha04.bilivideo.com', extra: '?token=abc' }],
                        }],
                      }],
                    },
                    {
                      protocol_name: 'http_stream',
                      format: [{
                        format_name: 'flv',
                        codec: [{
                          codec_name: 'hevc',
                          current_qn: 400,
                          base_url: '/live-bvc/hevc.flv',
                          url_info: [{ host: 'https://d1--cn-gotcha04.bilivideo.com', extra: '?token=def' }],
                        }],
                      }],
                    },
                  ],
                },
              },
            },
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(bilibili.isLive(biliStatus), true);
  const biliStreams = bilibili.extractStreamUrls(biliStatus);
  assert.equal(bilibili.hasStreamUrls(biliStreams), true);
  assert.equal(bilibili.pickPreferredStream(biliStreams).url, 'https://d1--cn-gotcha04.bilivideo.com/live-bvc/stream.m3u8?token=abc');
  assert.equal(biliStreams.hevc.flv.uhd, 'https://d1--cn-gotcha04.bilivideo.com/live-bvc/hevc.flv?token=def');
  const biliSummary = bilibili.buildSummary('6', biliStatus, biliStreams);
  assert.equal(biliSummary.roomId, '21452505');
  assert.equal(biliSummary.owner.nickname, 'BiliHost');

  // Danmaku binary decode (protoVer=0, zlib protoVer=2, brotli protoVer=3, op=3 popularity)
  const rawDanmu = bilibili.encodeBilibiliPacket(5, { cmd: 'DANMU_MSG', info: [[], 'ni hao', [101, 'BiliFan']] }, 0);
  const rawGift = bilibili.encodeBilibiliPacket(5, { cmd: 'SEND_GIFT', data: { uid: 202, uname: 'Gifter', giftName: 'Spicy Strip', num: 3, total_coin: 300, coin_type: 'gold' } }, 0);
  const rawSc = bilibili.encodeBilibiliPacket(5, { cmd: 'SUPER_CHAT_MESSAGE', data: { uid: 303, price: 30, message: 'GG!', user_info: { uname: 'SCUser' } } }, 0);
  const zlibWrapped = bilibili.encodeBilibiliPacket(5, zlib.deflateSync(Buffer.concat([rawDanmu, rawGift])), 2);
  const brotliWrapped = bilibili.encodeBilibiliPacket(5, zlib.brotliCompressSync(rawSc), 3);
  const popBuf = Buffer.alloc(4);
  popBuf.writeUInt32BE(9876, 0);
  const popPkt = bilibili.encodeBilibiliPacket(3, popBuf, 1);

  const decodedZlib = bilibili.decodeBilibiliPackets(zlibWrapped);
  assert.equal(decodedZlib.some((e) => e.type === 'chat' && e.comment === 'ni hao'), true);
  assert.equal(decodedZlib.some((e) => e.type === 'gift' && e.giftName === 'Spicy Strip' && e.repeatCount === 3), true);
  const decodedBrotli = bilibili.decodeBilibiliPackets(brotliWrapped);
  assert.equal(decodedBrotli.some((e) => e.type === 'gift' && e.giftName === 'Super Chat' && e.diamondCount === 300), true);

  const fakeBiliWs = new EventEmitter();
  fakeBiliWs.readyState = 1;
  fakeBiliWs.sent = [];
  fakeBiliWs.send = (d) => {
    fakeBiliWs.sent.push(d);
    if (Buffer.isBuffer(d) && d.length >= 16 && d.readUInt32BE(8) === 7) {
      setImmediate(() => fakeBiliWs.emit('message', bilibili.encodeBilibiliPacket(8, { code: 0 }, 1)));
    }
  };
  fakeBiliWs.close = () => { fakeBiliWs.readyState = 3; fakeBiliWs.emit('close'); };

  const biliSess = new bilibili.BilibiliChatSession('6', {
    chatMeta: { roomId: '21452505' },
    fetchImpl: async (url) => {
      if (url.includes('getDanmuInfo')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            code: 0,
            data: { token: 'bili_tok', host_list: [{ host: 'broadcastlv.chat.bilibili.com', wss_port: 443 }] },
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
    wsFactory: () => {
      setImmediate(() => fakeBiliWs.emit('open'));
      return fakeBiliWs;
    },
  });
  biliSess.uiActive = true;
  await biliSess.connect();
  assert.equal(fakeBiliWs.sent.length >= 1, true);
  fakeBiliWs.emit('message', popPkt);
  fakeBiliWs.emit('message', brotliWrapped);
  assert.equal(biliSess.viewerCount, 9876);
  assert.equal(biliSess.snapshot(0).some((e) => e.type === 'gift' && e.comment === 'GG!'), true);
  biliSess.disconnect();

  // 4. TwitCasting streamserver + latest-movie + yt-dlp fallback
  const twitStatus = await twitcast.fetchLiveStatus('https://twitcasting.tv/c:CasterJP', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('streamserver.php')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            movie: { id: 7890, live: true },
            hls: {
              streams: {
                high: 'https://twitcasting.tv/c:casterjp/metastream.m3u8?mode=high',
                medium: 'https://twitcasting.tv/c:casterjp/metastream.m3u8?mode=medium',
              },
            },
          }),
        };
      }
      if (url.includes('latest-movie')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            movie: { id: 7890, title: 'TwitCast Radio', current_view_count: 320, created: 1700000500, thumbnail_url: 'https://twitcasting.tv/thumb.jpg' },
            user: { name: 'Caster JP', image: 'https://twitcasting.tv/avatar.jpg' },
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(twitcast.isLive(twitStatus), true);
  const twitStreams = twitcast.extractStreamUrls(twitStatus);
  assert.equal(twitcast.pickPreferredStream(twitStreams).url, 'https://twitcasting.tv/c:casterjp/metastream.m3u8?mode=high');
  assert.equal(twitcast.buildSummary('c:casterjp', twitStatus, twitStreams).owner.nickname, 'Caster JP');

  const twitFallback = await twitcast.fetchLiveStatus('fallbackcaster', {
    fetchImpl: async () => ({ ok: false, status: 503, text: '' }),
    ytDlpExec: async () => JSON.stringify({
      is_live: true,
      id: '9911',
      title: 'TwitCast Fallback',
      uploader: 'FallbackUser',
      manifest_url: 'https://twitcasting.tv/fallback.m3u8',
    }),
  });
  assert.equal(twitcast.isLive(twitFallback), true);
  assert.equal(twitcast.extractStreamUrls(twitFallback).hls, 'https://twitcasting.tv/fallback.m3u8');

  // 5. Rumble HTML -> EmbedJS -> master m3u8 + yt-dlp fallback on 403
  const rumbleStatus = await rumble.fetchLiveStatus('https://rumble.com/c/MyRumbleChan/live', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('/c/myrumblechan/live')) {
        return {
          ok: true,
          status: 200,
          text: '<html><script>{"embedUrl":"https:\\/\\/rumble.com\\/embed\\/v5LiveId1\\/"}</script></html>',
        };
      }
      if (url.includes('/embedJS/u3/')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            live: 2,
            title: 'Rumble Live Show',
            i: 'https://sp.rmbl.ws/thumb.jpg',
            author: { name: 'Rumble Host' },
            watching_now: 2100,
            pubDate: '2026-01-15T18:00:00Z',
            ua: { hls: { auto: { url: 'https://hugh.cdn.rumble.cloud/live/master.m3u8' } } },
          }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhttps://hugh.cdn.rumble.cloud/live/1080.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(rumble.isLive(rumbleStatus), true);
  const rumbleStreams = rumble.extractStreamUrls(rumbleStatus);
  assert.equal(rumble.pickPreferredStream(rumbleStreams).url, 'https://hugh.cdn.rumble.cloud/live/1080.m3u8');
  assert.equal(rumble.buildSummary('myrumblechan', rumbleStatus, rumbleStreams).owner.nickname, 'Rumble Host');

  const rumbleFallback = await rumble.fetchLiveStatus('cfblocked', {
    fetchImpl: async () => ({ ok: false, status: 403, text: 'Cloudflare' }),
    ytDlpExec: async () => JSON.stringify({
      is_live: true,
      id: 'v5CfFallback',
      title: 'Rumble CF Fallback',
      uploader: 'CFChannel',
      manifest_url: 'https://1a-1791.com/live/cf.m3u8',
    }),
  });
  assert.equal(rumble.isLive(rumbleFallback), true);
  assert.equal(rumble.extractStreamUrls(rumbleFallback).hls, 'https://1a-1791.com/live/cf.m3u8');

  // 6. Unsupported chat guard
  assert.equal(chat.isChatSupported('chzzk'), true);
  assert.equal(chat.isChatSupported('bilibili'), true);
  assert.equal(chat.isChatSupported('twitcast'), false);
  assert.equal(chat.isChatSupported('rumble'), false);
  await assert.rejects(
    () => chat.ensureSession('testchan', { platform: 'rumble' }),
    /Live chat is not yet supported for rumble/i,
  );
  assert.equal(chat.getSession('testchan', 'rumble'), undefined);
});

test('Multi-platform Roadmap Phase 2: 17LIVE, YouNow, MixChannel, and RUTUBE providers', async () => {
  const providers = require('../lib/providers');
  const chat = require('../lib/chat');
  const live17 = require('../lib/providers/17live');
  const younow = require('../lib/providers/younow');
  const mixch = require('../lib/providers/mixch');
  const rutube = require('../lib/providers/rutube');

  // 1. Registry & URL/prefix parsing
  for (const id of ['17live', 'younow', 'mixch', 'rutube']) {
    assert.ok(providers.SUPPORTED_PLATFORMS.includes(id), `missing provider ${id}`);
    assert.equal(chat.isChatSupported(id), false, `chat should be false for ${id}`);
  }
  assert.equal(providers.normalizePlatform('live17'), '17live');
  assert.equal(providers.normalizePlatform('17'), '17live');
  assert.equal(providers.normalizePlatform('mixchannel'), 'mixch');
  assert.equal(providers.normalizePlatform('mikucha'), 'mixch');

  assert.deepEqual(providers.parseChannelInput('https://17.live/en/live/12345678'), {
    platform: '17live',
    username: '12345678',
  });
  assert.deepEqual(providers.parseChannelInput('17:StreamerHandle'), {
    platform: '17live',
    username: 'streamerhandle',
  });
  assert.deepEqual(providers.parseChannelInput('https://www.younow.com/CoolHost/123'), {
    platform: 'younow',
    username: 'coolhost',
  });
  assert.deepEqual(providers.parseChannelInput('mikucha:987654'), {
    platform: 'mixch',
    username: '987654',
  });
  assert.deepEqual(providers.parseChannelInput('https://mixch.tv/u/112233/live'), {
    platform: 'mixch',
    username: '112233',
  });
  assert.deepEqual(providers.parseChannelInput('https://rutube.ru/video/AbCd1234EfGh5678/'), {
    platform: 'rutube',
    username: 'v_abcd1234efgh5678',
  });
  assert.deepEqual(providers.parseChannelInput('https://rutube.ru/channel/445566/videos/'), {
    platform: 'rutube',
    username: 'c_445566',
  });
  assert.equal(providers.derivePlatformFromFilename('17live_1234/17live_1234_20260101.mp4', null, '17live_1234'), '17live');
  assert.equal(providers.stripPlatformPrefix('mixch_112233'), '112233');
  assert.equal(providers.stripPlatformPrefix('rutube_c_445566'), 'c_445566');

  // 2. 17LIVE live status + streams + summary
  const status17 = await live17.fetchLiveStatus('https://17.live/en/live/12345678', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('/api/v1/lives/12345678')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            liveStreamID: '99887766',
            caption: '17LIVE Music Night',
            status: 1,
            liveViewerCount: 540,
            beginTime: 1700001000,
            coverPhoto: 'cover123.jpg',
            userInfo: {
              displayName: 'Singer17',
              openID: 'singer17',
              picture: 'avatar17.png',
              followerCount: 8800,
            },
            rtmpUrls: [
              {
                urlHighQuality: 'https://live.17cdn.net/hls/high.m3u8',
                url: 'https://live.17cdn.net/hls/std.m3u8',
                urlLowQuality: 'https://live.17cdn.net/flv/low.flv',
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(live17.isLive(status17), true);
  const streams17 = live17.extractStreamUrls(status17);
  assert.equal(live17.hasStreamUrls(streams17), true);
  assert.equal(live17.pickPreferredStream(streams17).url, 'https://live.17cdn.net/hls/high.m3u8');
  const sum17 = live17.buildSummary('12345678', status17, streams17);
  assert.equal(sum17.roomId, '99887766');
  assert.equal(sum17.coverUrl, 'https://cdn.17app.co/cover123.jpg');
  assert.equal(sum17.owner.nickname, 'Singer17');

  // 3. YouNow live & offline
  const ynLive = await younow.fetchLiveStatus('https://www.younow.com/YnStar', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('broadcast/info/user=ynstar')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            errorCode: 0,
            broadcastId: '55443322',
            userId: '776655',
            username: 'YnStar',
            profile: 'ynstar',
            title: 'YouNow Chill',
            viewers: 215,
            fans: 3200,
            dateStarted: 1700002000,
            media: { hls: 'https://hls.younow.com/live/55443322/master.m3u8' },
          }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\nhttps://hls.younow.com/live/720p.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(younow.isLive(ynLive), true);
  const ynStreams = younow.extractStreamUrls(ynLive);
  assert.equal(younow.pickPreferredStream(ynStreams).url, 'https://hls.younow.com/live/720p.m3u8');
  assert.equal(younow.buildSummary('ynstar', ynLive, ynStreams).roomId, '55443322');

  const ynOff = await younow.fetchLiveStatus('ynstar', {
    useYtDlpFallback: false,
    fetchImpl: async () => ({ ok: true, status: 200, text: JSON.stringify({ errorCode: 206, errorMsg: 'Not live' }) }),
  });
  assert.equal(younow.isLive(ynOff), false);

  // 4. MixChannel live + yt-dlp fallback
  const mixStatus = await mixch.fetchLiveStatus('https://mixch.tv/u/112233/live', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('/api-web/users/112233/live')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            live: {
              id: 667788,
              title: 'Mixch Live!',
              hls: 'https://d-hls.mixch.tv/live/112233/master.m3u8',
              status: 1,
              started: 1700003000,
              viewer: 410,
            },
            broadcaster: {
              name: 'MixHost',
              profile_image_url: 'https://mixch.tv/img/avatar.jpg',
              fan_count: 1500,
            },
          }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhttps://d-hls.mixch.tv/live/1080p.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(mixch.isLive(mixStatus), true);
  const mixStreams = mixch.extractStreamUrls(mixStatus);
  assert.equal(mixch.pickPreferredStream(mixStreams).url, 'https://d-hls.mixch.tv/live/1080p.m3u8');
  assert.equal(mixch.buildSummary('112233', mixStatus, mixStreams).owner.nickname, 'MixHost');

  const mixFallback = await mixch.fetchLiveStatus('112233', {
    fetchImpl: async () => ({ ok: false, status: 503, text: '' }),
    ytDlpExec: async () => JSON.stringify({
      is_live: true,
      id: '667799',
      title: 'Mixch Fallback',
      uploader: 'MixUser',
      manifest_url: 'https://d-hls.mixch.tv/live/fallback.m3u8',
    }),
  });
  assert.equal(mixch.isLive(mixFallback), true);
  assert.equal(mixch.extractStreamUrls(mixFallback).hls, 'https://d-hls.mixch.tv/live/fallback.m3u8');

  // 5. RUTUBE channel -> play options -> master m3u8 + yt-dlp fallback
  const rtStatus = await rutube.fetchLiveStatus('https://rutube.ru/channel/445566/', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('/api/video/person/445566/')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            results: [{ id: 'abcd1234efgh5678', is_livestream: true }],
          }),
        };
      }
      if (url.includes('/api/play/options/abcd1234efgh5678/')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            title: 'RUTUBE News Live',
            thumbnail_url: 'https://pic.rutubelist.ru/video/thumb.jpg',
            watching_now: 950,
            publication_ts: '2026-01-15T15:00:00',
            author: { name: 'RutubeChannel', avatar_url: 'https://pic.rutubelist.ru/user/av.jpg' },
            live_streams: {
              hls: [{ url: 'https://video.rtbcdn.ru/live/master.m3u8' }],
            },
          }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhttps://video.rtbcdn.ru/live/1080p.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(rutube.isLive(rtStatus), true);
  const rtStreams = rutube.extractStreamUrls(rtStatus);
  assert.equal(rutube.pickPreferredStream(rtStreams).url, 'https://video.rtbcdn.ru/live/1080p.m3u8');
  const rtSum = rutube.buildSummary('c_445566', rtStatus, rtStreams);
  assert.equal(rtSum.roomId, 'abcd1234efgh5678');
  assert.equal(rtSum.owner.nickname, 'RutubeChannel');

  const rtFallback = await rutube.fetchLiveStatus('v_abcd1234efgh5678', {
    fetchImpl: async () => ({ ok: false, status: 503, text: '' }),
    ytDlpExec: async () => JSON.stringify({
      is_live: true,
      id: 'abcd1234efgh5678',
      title: 'RUTUBE Fallback',
      uploader: 'RTFallback',
      manifest_url: 'https://video.rtbcdn.ru/live/fb.m3u8',
    }),
  });
  assert.equal(rutube.isLive(rtFallback), true);
  assert.equal(rutube.extractStreamUrls(rtFallback).hls, 'https://video.rtbcdn.ru/live/fb.m3u8');
});

test('Multi-platform Roadmap Phase 3: Generic yt-dlp / Streamlink Adapter (Batch 3)', async () => {
  const providers = require('../lib/providers');
  const chat = require('../lib/chat');
  const ytdlp = require('../lib/providers/ytdlp');

  // 1. Registry, aliases, shortcut expansion, and URL detection for all 9 Batch 3 sites
  assert.ok(providers.SUPPORTED_PLATFORMS.includes('ytdlp'));
  assert.equal(chat.isChatSupported('ytdlp'), false);
  for (const alias of ['generic', 'streamlink', 'x', 'twitter', 'douyin', 'douyu', 'huya', 'kwai', 'kuaishou', 'pandatv', 'pandalive', 'flextv', 'popkon', 'popkontv', 'rplay']) {
    assert.equal(providers.normalizePlatform(alias), 'ytdlp', `alias failed: ${alias}`);
  }

  assert.deepEqual(providers.parseChannelInput('x:elonmusk'), { platform: 'ytdlp', username: 'https://x.com/elonmusk' });
  assert.deepEqual(providers.parseChannelInput('douyin:123456'), { platform: 'ytdlp', username: 'https://live.douyin.com/123456' });
  assert.deepEqual(providers.parseChannelInput('douyu:9999'), { platform: 'ytdlp', username: 'https://www.douyu.com/9999' });
  assert.deepEqual(providers.parseChannelInput('huya:lpl'), { platform: 'ytdlp', username: 'https://www.huya.com/lpl' });
  assert.deepEqual(providers.parseChannelInput('kwai:star1'), { platform: 'ytdlp', username: 'https://live.kuaishou.com/u/star1' });
  assert.deepEqual(providers.parseChannelInput('pandatv:bj1'), { platform: 'ytdlp', username: 'https://www.pandalive.co.kr/live/play/bj1' });
  assert.deepEqual(providers.parseChannelInput('flextv:ch1'), { platform: 'ytdlp', username: 'https://www.flextv.co.kr/channels/ch1/live' });
  assert.deepEqual(providers.parseChannelInput('popkon:cast9'), { platform: 'ytdlp', username: 'https://www.popkontv.com/live/view?castId=cast9' });
  assert.deepEqual(providers.parseChannelInput('rplay:creator1'), { platform: 'ytdlp', username: 'https://rplay.live/play/creator1' });

  for (const url of [
    'https://x.com/i/broadcasts/123',
    'https://live.douyin.com/123456',
    'https://www.douyu.com/100',
    'https://www.huya.com/lpl',
    'https://live.kuaishou.com/u/abc',
    'https://www.pandalive.co.kr/live/play/bj1',
    'https://www.flextv.co.kr/channels/123/live',
    'https://www.popkontv.com/live/view?castId=abc',
    'https://rplay.live/play/creator1',
  ]) {
    assert.deepEqual(providers.parseChannelInput(url), { platform: 'ytdlp', username: url });
  }
  assert.deepEqual(providers.parseChannelInput('ytdlp:https://example.org/live/stream1'), {
    platform: 'ytdlp',
    username: 'https://example.org/live/stream1',
  });
  assert.deepEqual(providers.parseChannelInput('https://example.org/live/stream1'), {
    platform: 'ytdlp',
    username: 'https://example.org/live/stream1',
  });
  assert.deepEqual(providers.parseChannelInput('https://127.0.0.1/live/secret'), {
    platform: 'ytdlp',
    username: '',
  });
  assert.deepEqual(providers.parseChannelInput('alice.smith/live'), {
    platform: 'tiktok',
    username: 'alice.smith',
  });

  // 2. deriveCookieDomain handles multi-part ccTLDs cleanly
  assert.equal(ytdlp.deriveCookieDomain('www.pandalive.co.kr'), '.pandalive.co.kr');
  assert.equal(ytdlp.deriveCookieDomain('www.flextv.co.kr'), '.flextv.co.kr');
  assert.equal(ytdlp.deriveCookieDomain('live.douyin.com'), '.douyin.com');

  // 3. fetchLiveStatus via ytDlpExec verifies CLI flags (`--` before URL) + HLS/FLV parsing + dynamic referer
  let seenArgs = null;
  const dyStatus = await ytdlp.fetchLiveStatus('https://live.douyin.com/123456', {
    ytDlpExec: async (_bin, args) => {
      seenArgs = args;
      return JSON.stringify({
        is_live: true,
        id: 'dy_9988',
        title: 'Douyin Live Room',
        uploader: 'DouyinHost',
        concurrent_view_count: 5400,
        release_timestamp: 1700004000,
        thumbnail: 'https://p3.douyinpic.com/thumb.jpg',
        extractor_key: 'Douyin',
        http_headers: { Referer: 'https://live.douyin.com/' },
        formats: [
          { url: 'https://pull-flv.douyincdn.com/live/720.flv', ext: 'flv', height: 720, protocol: 'http' },
          { url: 'https://pull-flv.douyincdn.com/live/1080.m3u8', ext: 'mp4', height: 1080, fps: 60, protocol: 'm3u8_native' },
        ],
      });
    },
  });
  assert.ok(seenArgs.includes('--no-warnings') && seenArgs.includes('--no-playlist') && seenArgs.includes('-j'));
  const dashIdx = seenArgs.indexOf('--');
  assert.ok(dashIdx >= 0 && seenArgs[dashIdx + 1] === 'https://live.douyin.com/123456');
  assert.equal(ytdlp.isLive(dyStatus), true);
  const dyStreams = ytdlp.extractStreamUrls(dyStatus);
  assert.equal(ytdlp.hasStreamUrls(dyStreams), true);
  assert.equal(ytdlp.pickPreferredStream(dyStreams).url, 'https://pull-flv.douyincdn.com/live/1080.m3u8');
  assert.equal(dyStreams.flv.hd, 'https://pull-flv.douyincdn.com/live/720.flv');
  const dySum = ytdlp.buildSummary('https://live.douyin.com/123456', dyStatus, dyStreams);
  assert.equal(dySum.liveRoomMode, 'Douyin');
  assert.equal(dySum.referer, 'https://live.douyin.com/');
  assert.equal(dySum.owner.nickname, 'DouyinHost');

  // 4. Anonymous Streamlink fallback works when yt-dlp fails, and does not run when cookie is passed
  let slCalled = false;
  const slRes = await ytdlp.fetchLiveStatus('https://www.huya.com/lpl', {
    forceAnon: true,
    ytDlpExec: async () => { throw new Error('yt-dlp failed'); },
    streamlinkExec: async (_bin, args) => {
      slCalled = true;
      assert.equal(args[args.indexOf('--') + 1], 'https://www.huya.com/lpl');
      return 'https://al.flv.huya.com/src/lpl.flv\n';
    },
  });
  assert.equal(slCalled, true);
  assert.equal(ytdlp.isLive(slRes), true);
  assert.equal(ytdlp.pickPreferredStream(ytdlp.extractStreamUrls(slRes)).url, 'https://al.flv.huya.com/src/lpl.flv');

  const slWithCookie = await ytdlp.fetchViaStreamlink('https://www.huya.com/lpl', {
    isAnon: false,
    streamlinkExec: async () => { throw new Error('must not be called with cookies'); },
  });
  assert.equal(slWithCookie, null);
});

test('resolveYtDlp respects YTDLP_PATH override and discovers project-local bin/yt-dlp', () => {
  const os = require('os');
  const { resolveYtDlp } = require('../lib/providers/youtube');
  const prevEnv = process.env.YTDLP_PATH;
  const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const expectedLocal = path.resolve(__dirname, '..', 'bin', binName);

  try {
    process.env.YTDLP_PATH = process.execPath;
    assert.equal(resolveYtDlp(), process.execPath);

    process.env.YTDLP_PATH = path.join(os.tmpdir(), `nonexistent-ytdlp-${Date.now()}-${Math.random()}`);
    assert.equal(resolveYtDlp(), null);

    delete process.env.YTDLP_PATH;
    if (fs.existsSync(expectedLocal)) {
      assert.equal(resolveYtDlp(), expectedLocal);
    }
  } finally {
    if (prevEnv === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prevEnv;
  }
});

test('Douyu native pure-MD5 resolver extracts room ID, computes auth, prevents cookie leaks, and handles offline rooms', async () => {
  const crypto = require('crypto');
  const ytdlp = require('../lib/providers/ytdlp');
  const accounts = require('../lib/accounts');
  const stealth = require('../lib/stealth');

  // 1. extractDouyuRealRidFromHtml handles desktop & mobile HTML patterns
  assert.equal(ytdlp.extractDouyuRealRidFromHtml('<script>var $ROOM = {}; $ROOM.room_id = 309763;</script>'), '309763');
  assert.equal(ytdlp.extractDouyuRealRidFromHtml('<script>roomID: 123456</script>'), '123456');
  assert.equal(ytdlp.extractDouyuRealRidFromHtml('{"rid":309763,"vipId":0}'), '309763');
  assert.equal(ytdlp.extractDouyuRealRidFromHtml('\\"room_id\\":998877'), '998877');
  assert.equal(ytdlp.extractDouyuRealRidFromHtml('<html>no room here</html>'), null);

  // 2. computeDouyuAuth matches pure-MD5 iterative spec for is_special=0 and is_special=1
  const md5Hex = (s) => crypto.createHash('md5').update(s).digest('hex');
  const encNormal = { rand_str: 'rnd', key: 'sec', enc_time: 2, is_special: 0 };
  const u2 = md5Hex(md5Hex('rndsec') + 'sec');
  assert.equal(ytdlp.computeDouyuAuth(encNormal, '309763', 1700000000), md5Hex(`${u2}sec3097631700000000`));

  const encSpecial = { rand_str: 'rnd', key: 'sec', enc_time: 1, is_special: 1 };
  const u1 = md5Hex('rndsec');
  assert.equal(ytdlp.computeDouyuAuth(encSpecial, '309763', 1700000000), md5Hex(`${u1}sec`));

  // 3. fetchLiveStatus mocked end-to-end: live FLV room + Date header + no Cookie leak to open.douyucdn.cn
  const prevStealthMode = stealth.getStealthMode();
  const prevStealth = stealth.getStealthPlatforms();
  const prevAcc = accounts.add('douyu-test', 'acf_did=abc123', '', 'ytdlp');
  try {
    stealth.setStealthMode(false, { persist: false });
    stealth.setStealthPlatforms({ ...prevStealth, ytdlp: false }, { persist: false });

    let capturedAuth = '';
    let capturedTt = '';
    let openApiCookieHeader;
    let douyuEncCookieHeader;
    const serverDate = 'Sat, 28 Nov 2026 01:00:00 GMT';
    const expectedTs = Math.floor(Date.parse(serverDate) / 1000);

    const liveResult = await ytdlp.fetchLiveStatus('https://www.douyu.com/7779?dyshid=0-abc', {
      noCache: true,
      accountId: prevAcc.id,
      fetchImpl: async (url, init = {}) => {
        const hdrs = init.headers || {};
        if (url.startsWith('https://www.douyu.com/7779')) {
          return { ok: true, status: 200, headers: {}, text: async () => '<script>room_id = 309763;</script>' };
        }
        if (url.startsWith('https://open.douyucdn.cn/api/RoomApi/room/309763')) {
          openApiCookieHeader = hdrs.Cookie ?? hdrs.cookie;
          return {
            ok: true,
            status: 200,
            headers: {},
            text: async () => JSON.stringify({
              error: 0,
              data: {
                room_id: '309763',
                room_name: 'Douyu Test Live',
                owner_name: 'Tester',
                room_status: '1',
                online: 12345,
                start_time: '2026-11-28 00:30:00',
                room_thumb: 'https://rpic.douyucdn.cn/live-cover/test.jpg',
              },
            }),
          };
        }
        if (url.startsWith('https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption')) {
          douyuEncCookieHeader = hdrs.Cookie ?? hdrs.cookie;
          return {
            ok: true,
            status: 200,
            headers: { date: serverDate },
            text: async () => JSON.stringify({
              error: 0,
              data: { rand_str: 'RND', key: 'KEY', enc_time: 1, is_special: 0, enc_data: 'ENC_BLOB' },
            }),
          };
        }
        if (url.startsWith('https://www.douyu.com/lapi/live/getH5PlayV1/309763')) {
          const params = new URLSearchParams(String(init.body || ''));
          capturedAuth = params.get('auth') || '';
          capturedTt = params.get('tt') || '';
          return {
            ok: true,
            status: 200,
            headers: {},
            text: async () => JSON.stringify({
              error: 0,
              data: {
                rate: 0,
                multirates: [{ name: '原画1080P60', rate: 0 }],
                rtmp_url: 'https://ws3a.douyucdn.cn/live',
                rtmp_live: '309763test.flv?wsAuth=abc',
              },
            }),
          };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    });

    assert.equal(openApiCookieHeader, undefined);
    assert.equal(douyuEncCookieHeader, 'acf_did=abc123');
    assert.equal(capturedTt, String(expectedTs));
    assert.equal(
      capturedAuth,
      ytdlp.computeDouyuAuth({ rand_str: 'RND', key: 'KEY', enc_time: 1, is_special: 0 }, '309763', expectedTs),
    );
    assert.equal(liveResult.isLive, true);
    assert.equal(liveResult.roomId, '309763');
    assert.equal(liveResult.extractor, 'DouyuNative');
    assert.equal(liveResult.title, 'Douyu Test Live');
    assert.equal(liveResult.uploader, 'Tester');
    assert.equal(liveResult.viewerCount, 12345);
    assert.equal(liveResult.streams.flv.origin, 'https://ws3a.douyucdn.cn/live/309763test.flv?wsAuth=abc');
    assert.equal(liveResult.streams.qualities[0].name, '原画1080P60');

    // 4. Cleanly offline room (room_status === '2') returns isLive: false without encryption/stream calls or yt-dlp
    let calledEncryptionOnOffline = false;
    const offlineResult = await ytdlp.fetchLiveStatus('https://www.douyu.com/7779?dyshid=0-abc', {
      noCache: true,
      forceAnon: true,
      fetchImpl: async (url) => {
        if (url.startsWith('https://www.douyu.com/7779')) {
          return { ok: true, status: 200, headers: {}, text: async () => '<script>room_id = 7779;</script>' };
        }
        if (url.startsWith('https://open.douyucdn.cn/api/RoomApi/room/7779')) {
          return {
            ok: true,
            status: 200,
            headers: {},
            text: async () => JSON.stringify({
              error: 0,
              data: { room_id: '7779', room_name: 'Offline Room', owner_name: 'Host', room_status: '2', online: 0 },
            }),
          };
        }
        if (url.includes('getEncryption')) {
          calledEncryptionOnOffline = true;
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    });
    assert.equal(calledEncryptionOnOffline, false);
    assert.equal(offlineResult.isLive, false);
    assert.equal(offlineResult.roomId, '7779');
    assert.equal(offlineResult.extractor, 'DouyuNative');
  } finally {
    accounts.remove(prevAcc.id);
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealth, { persist: false });
  }
});

test('yt-dlp runtime, DASH/HEVC/VOD parsing, live_chat converter, recorder args, and settings status', async () => {
  const os = require('os');
  const settings = require('../lib/settings');
  const ytdlpRuntime = require('../lib/ytdlp-runtime');
  const ytdlp = require('../lib/providers/ytdlp');
  const recorder = require('../lib/recorder');

  const prevSettings = settings.getPublicSettings();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-ytdlp-test-'));

  try {
    // 1. Settings validation & persistence for yt-dlp fields
    assert.throws(() => settings.updateSettings({ ytdlpImpersonate: 'invalid_browser' }), /invalid ytdlpImpersonate/i);
    assert.throws(() => settings.updateSettings({ ytdlpChannel: 'canary' }), /invalid ytdlpChannel/i);
    assert.throws(() => settings.updateSettings({ ytdlpCookiesFromBrowser: 'netscape' }), /invalid ytdlpCookiesFromBrowser/i);

    const updated = settings.updateSettings({
      ytdlpJsRuntime: true,
      ytdlpImpersonate: 'chrome',
      ytdlpChannel: 'nightly',
      ytdlpCookiesFromBrowser: 'firefox',
      ytdlpExtractorArgs: 'youtube:player_client=web; --bad-flag',
      ytdlpLiveFromStart: false,
      ytdlpAllowVod: true,
      ytdlpDownloadSubtitles: false,
    });
    assert.equal(updated.ytdlpChannel, 'nightly');
    assert.equal(updated.ytdlpImpersonate, 'chrome');
    assert.equal(updated.ytdlpCookiesFromBrowser, 'firefox');
    assert.equal(updated.ytdlpExtractorArgs, 'youtube:player_client=web');

    // 2. buildYtDlpBaseArgs includes JS runtime, impersonate, plugin-dirs, password, extractor-args, and respects anon/stealth for browser cookies
    const anonArgs = ytdlpRuntime.buildYtDlpBaseArgs({
      isAnon: true,
      platform: 'ytdlp',
      videoPassword: 'MySecret\r\nPwd',
      extractorArgs: 'douyin:impersonate=chrome',
    });
    assert.ok(anonArgs.includes('--js-runtimes'));
    assert.ok(anonArgs.some((a) => a.startsWith('node:')));
    assert.equal(anonArgs[anonArgs.indexOf('--impersonate') + 1], 'chrome');
    assert.equal(anonArgs[anonArgs.indexOf('--plugin-dirs') + 1], ytdlpRuntime.PLUGINS_DIR);
    assert.equal(anonArgs[anonArgs.indexOf('--video-password') + 1], 'MySecretPwd');
    assert.ok(anonArgs.includes('youtube:player_client=web'));
    assert.ok(anonArgs.includes('douyin:impersonate=chrome'));
    assert.equal(anonArgs.includes('--cookies-from-browser'), false, 'anon/stealth must not read browser cookies');

    const authedArgs = ytdlpRuntime.buildYtDlpBaseArgs({ isAnon: false, platform: 'ytdlp' });
    assert.equal(authedArgs[authedArgs.indexOf('--cookies-from-browser') + 1], 'firefox');

    // 3. parseYtDlpInfoToStreams parses DASH/CMAF, HEVC, and separate audio tracks
    const dashStreams = ytdlp.parseYtDlpInfoToStreams({
      manifest_url: 'https://cdn.example.com/live/stream.mpd',
      formats: [
        { url: 'https://cdn.example.com/audio.m4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, ext: 'm4a', protocol: 'https' },
        { url: 'https://cdn.example.com/video1080.mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 60, ext: 'mp4', protocol: 'https' },
        { url: 'https://cdn.example.com/hevc1080.m3u8', vcodec: 'hev1.1.6.L120', acodec: 'mp4a.40.2', height: 1080, fps: 60, ext: 'mp4', protocol: 'm3u8_native' },
      ],
    });
    assert.equal(dashStreams.cmaf.origin, 'https://cdn.example.com/live/stream.mpd');
    assert.equal(dashStreams.cmaf.uhd_60, 'https://cdn.example.com/video1080.mp4');
    assert.equal(dashStreams.audioByQuality.uhd_60, 'https://cdn.example.com/audio.m4a');
    assert.equal(dashStreams.hevc.hls.uhd_60, 'https://cdn.example.com/hevc1080.m3u8');
    const preferredDash = ytdlp.pickPreferredStream(dashStreams);
    assert.equal(preferredDash.kind, 'cmaf');
    assert.equal(preferredDash.audioUrl, 'https://cdn.example.com/audio.m4a');

    // 4. VOD detection vs clean offline {}
    const vodStatus = await ytdlp.fetchLiveStatus('https://example.org/watch?v=vod123', {
      allowVod: true,
      ytDlpExec: async () => JSON.stringify({
        id: 'vod123',
        is_live: false,
        title: 'VOD Replay',
        uploader: 'Creator',
        duration: 3600,
        extractor_key: 'Generic',
        subtitles: { live_chat: [{}], en: [{}] },
        formats: [{ url: 'https://cdn.example.com/vod/720.mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, ext: 'mp4', protocol: 'https' }],
      }),
    });
    assert.equal(vodStatus.isLive, true);
    assert.equal(vodStatus.isVod, true);
    assert.equal(vodStatus.durationSec, 3600);
    assert.equal(vodStatus.hasLiveChatReplay, true);
    assert.ok(vodStatus.subtitleLangs.includes('live_chat'));

    const offlineStatus = await ytdlp.fetchLiveStatus('https://example.org/live/off', {
      allowVod: true,
      ytDlpExec: async () => JSON.stringify({ is_live: false }),
    });
    assert.equal(offlineStatus.isLive, false);
    assert.equal(offlineStatus.isVod, false);

    // 5. buildYtDlpRecordArgs builds --live-from-start, --write-subs --sub-langs live_chat,th,en, --ffmpeg-location, --
    const recArgs = recorder.buildYtDlpRecordArgs({
      targetUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
      outFile: path.join(tmpDir, 'out.mp4'),
      ffmpegPath: process.execPath,
      quality: 'uhd_60',
      liveFromStart: true,
      downloadSubtitles: true,
      downloadLiveChat: true,
      videoPassword: 'pass',
      isAnon: true,
      platform: 'youtube',
    });
    assert.ok(recArgs.includes('--live-from-start'));
    assert.ok(recArgs.includes('--write-subs'));
    assert.equal(recArgs[recArgs.indexOf('--sub-langs') + 1], 'live_chat,th,en');
    assert.equal(recArgs[recArgs.indexOf('--ffmpeg-location') + 1], path.dirname(process.execPath));
    assert.equal(recArgs[recArgs.indexOf('--video-password') + 1], 'pass');
    assert.equal(recArgs[recArgs.indexOf('--') + 1], 'https://www.youtube.com/watch?v=abcdefghijk');

    // 6. convertYtDlpLiveChatJsonToEvents converts YouTube live_chat.json messages & Super Chats
    const liveChatJson = path.join(tmpDir, 'test.live_chat.json');
    const eventsOut = path.join(tmpDir, 'test.events.jsonl');
    const baseMs = 1700000000000;
    fs.writeFileSync(liveChatJson, [
      JSON.stringify({
        replayChatItemAction: {
          videoOffsetTimeMsec: '5000',
          actions: [{
            addChatItemAction: {
              item: {
                liveChatTextMessageRenderer: {
                  authorName: { simpleText: 'Alice' },
                  authorExternalChannelId: 'UC123',
                  message: { runs: [{ text: 'hello ' }, { emoji: { shortcuts: [':wave:'] } }] },
                },
              },
            },
          }],
        },
      }),
      JSON.stringify({
        replayChatItemAction: {
          videoOffsetTimeMsec: '12000',
          actions: [{
            addChatItemAction: {
              item: {
                liveChatPaidMessageRenderer: {
                  authorName: { simpleText: 'Bob' },
                  authorExternalChannelId: 'UC456',
                  purchaseAmountText: { simpleText: '$10.00' },
                  message: { runs: [{ text: 'GG!' }] },
                },
              },
            },
          }],
        },
      }),
    ].join('\n') + '\n', 'utf8');
    const conv = await ytdlpRuntime.convertYtDlpLiveChatJsonToEvents(liveChatJson, eventsOut, baseMs);
    assert.equal(conv.convertedCount, 2);
    const evLines = fs.readFileSync(eventsOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(evLines[0].type, 'chat');
    assert.equal(evLines[0].ts, baseMs + 5000);
    assert.equal(evLines[0].comment, 'hello :wave:');
    assert.equal(evLines[1].type, 'gift');
    assert.equal(evLines[1].ts, baseMs + 12000);
    assert.equal(evLines[1].diamondCount, 10);

    // 7. getYtDlpStatus returns structured status
    const status = ytdlpRuntime.getYtDlpStatus();
    assert.equal(typeof status.installed, 'boolean');
    assert.equal(status.channel, 'nightly');
    assert.equal(typeof status.pluginCount, 'number');

    // 8. transcode.buildTranscodeArgs muxes separate audioUrl and youtube.buildSummary exposes audioByQuality
    const transcode = require('../lib/transcode');
    const youtube = require('../lib/providers/youtube');
    const muxArgs = transcode.buildTranscodeArgs(
      'https://manifest.googlevideo.com/video.m3u8',
      'libx264',
      { audioUrl: 'https://manifest.googlevideo.com/audio.m3u8', platform: 'youtube' },
    );
    assert.equal(muxArgs.filter((a) => a === '-i').length, 2);
    assert.ok(muxArgs.includes('https://manifest.googlevideo.com/audio.m3u8'));
    assert.ok(muxArgs.includes('0:v:0') && muxArgs.includes('1:a:0?'));

    const ytSummary = youtube.buildSummary('tester', { isLive: true }, {
      hls: 'https://manifest.googlevideo.com/master.m3u8',
      hlsByQuality: { uhd: 'https://manifest.googlevideo.com/v1080.m3u8' },
      audioByQuality: { uhd: 'https://manifest.googlevideo.com/a128.m3u8' },
      qualities: [],
    });
    assert.equal(ytSummary.streams.audioByQuality.uhd, 'https://manifest.googlevideo.com/a128.m3u8');

    // 9. pickBestYtDlpHlsUrl / youtube.fetchViaYtDlp / parseYtDlpInfoToStreams prefer per-format master manifest_url & keep acodec-omitted audio
    const masterHls = 'https://manifest.googlevideo.com/api/manifest/hls_variant/master.m3u8';
    const audio233 = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/233/index.m3u8';
    const audio234 = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/234/index.m3u8';
    const video270 = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/itag/270/index.m3u8';
    const ytLiveSample = {
      id: 'live_aud_fix',
      is_live: true,
      formats: [
        { format_id: '233', vcodec: 'none', ext: 'mp4', protocol: 'm3u8_native', format_note: 'Default, low', manifest_url: masterHls, url: audio233 },
        { format_id: '234', vcodec: 'none', ext: 'mp4', protocol: 'm3u8_native', format_note: 'Default, high', manifest_url: masterHls, url: audio234 },
        { format_id: '270', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, ext: 'mp4', protocol: 'm3u8_native', manifest_url: masterHls, url: video270 },
      ],
    };
    assert.equal(ytdlpRuntime.pickBestYtDlpHlsUrl(ytLiveSample), masterHls);

    // Without manifest_url, pickBestYtDlpHlsUrl must prefer muxed HLS over video-only HLS
    assert.equal(
      ytdlpRuntime.pickBestYtDlpHlsUrl({
        formats: [
          { format_id: '270', vcodec: 'avc1.640028', acodec: 'none', height: 1080, protocol: 'm3u8_native', url: video270 },
          { format_id: '95', vcodec: 'avc1.4D401F', acodec: 'mp4a.40.2', height: 720, protocol: 'm3u8_native', url: 'https://manifest.googlevideo.com/muxed720.m3u8' },
        ],
      }),
      'https://manifest.googlevideo.com/muxed720.m3u8',
    );

    const ytdMaster = await youtube.fetchViaYtDlp('https://www.youtube.com/@LofiGirl/live', {
      ytDlpExec: async () => JSON.stringify(ytLiveSample),
    });
    assert.equal(ytdMaster.hlsManifestUrl, masterHls);

    const parsedYtLive = ytdlp.parseYtDlpInfoToStreams(ytLiveSample);
    assert.equal(parsedYtLive.hls, masterHls);
    assert.equal(parsedYtLive.audioByQuality.ao, audio234);
    assert.equal(parsedYtLive.audioByQuality.uhd, audio234);

    // Without manifest_url, video-only HLS still gets audioByQuality attached for /api/transcode muxing
    const parsedVideoOnlyHls = ytdlp.parseYtDlpInfoToStreams({
      is_live: true,
      formats: [
        { format_id: '233', vcodec: 'none', ext: 'mp4', protocol: 'm3u8_native', url: audio233 },
        { format_id: '234', vcodec: 'none', ext: 'mp4', protocol: 'm3u8_native', format_note: 'Default, high', url: audio234 },
        { format_id: '270', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, ext: 'mp4', protocol: 'm3u8_native', url: video270 },
      ],
    });
    assert.equal(parsedVideoOnlyHls.audioByQuality.uhd, audio234);

    // 10. YouTube Live 2K/4K adaptive URL detection & mergeAdaptiveFormats audioByQuality exposure
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&mime=video%2Fwebm&itag=308'), true);
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://rr2---sn-abc.googlevideo.com/videoplayback?source=yt_live_broadcast&itag=140'), true);
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://rr2---sn-abc.googlevideo.com/videoplayback?itag=308'), false);
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&sq=123'), false);
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://manifest.googlevideo.com/api/manifest/hls_variant/live/1/a.m3u8'), false);
    assert.equal(transcode.isYouTubeLiveAdaptiveUrl('https://cdn.example.com/videoplayback?live=1'), false);

    const merged2k = youtube.mergeAdaptiveFormats(
      { hls: null, hlsByQuality: {}, flv: {}, cmaf: {}, adaptive: {}, audioByQuality: {}, qualities: [] },
      [
        { url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=308', mimeType: 'video/webm; codecs="vp9"', height: 1440, fps: 60, itag: 308 },
        { url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, itag: 140 },
      ],
    );
    assert.equal(merged2k.cmaf.qhd_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=308');
    assert.equal(merged2k.audioByQuality.qhd_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140');
    const summary2k = youtube.buildSummary('vct_test', { isLive: true }, merged2k);
    assert.equal(summary2k.streams.audioByQuality.qhd_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140');

    const mergedWithHls = youtube.mergeAdaptiveFormats(
      {
        hls: 'https://manifest.googlevideo.com/master.m3u8',
        hlsByQuality: { qhd_60: 'https://manifest.googlevideo.com/qhd_60.m3u8' },
        flv: {},
        cmaf: {},
        adaptive: {},
        audioByQuality: {},
        qualities: [{ name: '1440p60 (2K)', sdkKey: 'qhd_60', level: 105 }],
      },
      [
        { url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=308', mimeType: 'video/webm; codecs="vp9"', height: 1440, fps: 60, itag: 308 },
        { url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140', mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000, itag: 140 },
      ],
    );
    assert.equal(mergedWithHls.audioByQuality.qhd_60, undefined);
    assert.equal(mergedWithHls.adaptive.qhd_60.audioUrl, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140');

    const pump = require('../lib/youtube-live-pump');
    await assert.rejects(
      () => pump.startYouTubeAdaptivePump({}),
      /missing adaptive stream URL/,
    );
    await assert.rejects(
      () => pump.startYouTubeAdaptivePump({ videoUrl: null, audioUrl: 'https://cdn.example.com/audio.mp4' }),
      /disallowed adaptive stream host/,
    );
    assert.match(pump.resolveAdaptiveUserAgent('https://rr1.googlevideo.com/videoplayback?c=ANDROID'), /Android/);
    assert.match(pump.resolveAdaptiveUserAgent('https://rr1.googlevideo.com/videoplayback?c=IOS'), /iPhone/);
    assert.match(pump.resolveAdaptiveUserAgent('https://rr1.googlevideo.com/videoplayback?c=WEB'), /Chrome\//);
    assert.match(pump.resolveAdaptiveUserAgent('https://rr1.googlevideo.com/videoplayback'), /Chrome\//);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    settings.updateSettings({
      ytdlpJsRuntime: prevSettings.ytdlpJsRuntime,
      ytdlpImpersonate: prevSettings.ytdlpImpersonate,
      ytdlpChannel: prevSettings.ytdlpChannel,
      ytdlpCookiesFromBrowser: prevSettings.ytdlpCookiesFromBrowser,
      ytdlpExtractorArgs: prevSettings.ytdlpExtractorArgs,
      ytdlpLiveFromStart: prevSettings.ytdlpLiveFromStart,
      ytdlpAllowVod: prevSettings.ytdlpAllowVod,
      ytdlpDownloadSubtitles: prevSettings.ytdlpDownloadSubtitles,
    });
  }
});
