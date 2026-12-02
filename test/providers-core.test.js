// test/providers-core.test.js — Core multi-platform live providers (Twitch, YouTube 4K/2K/Chat, Kick, SOOP) tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('../lib/settings');
const { ChatSession, chatEvents } = require('../lib/chat');

test('Multi-platform Provider Registry and Twitch HLS/IRC/GQL adapter work cleanly', async () => {
  const providers = require('../lib/providers');
  const twitch = require('../lib/providers/twitch');
  const utils = require('../lib/utils');
  const ffmpeg = require('../lib/ffmpeg');
  const watcher = require('../lib/watcher');

  // 1. parseChannelInput & sessionKey
  assert.deepEqual(providers.parseChannelInput('https://www.twitch.tv/Shroud'), { platform: 'twitch', username: 'shroud' });
  assert.deepEqual(providers.parseChannelInput('twitch:TenZ'), { platform: 'twitch', username: 'tenz' });
  assert.deepEqual(providers.parseChannelInput('https://www.tiktok.com/@Alice/live'), { platform: 'tiktok', username: 'Alice' });
  assert.deepEqual(providers.parseChannelInput('shroud', 'twitch'), { platform: 'twitch', username: 'shroud' });
  assert.equal(providers.sessionKey('tiktok', 'alice'), 'alice');
  assert.equal(providers.sessionKey('twitch', 'shroud'), 'twitch:shroud');

  // 2. parseTwitchMasterM3u8
  const sampleM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO,URI="https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/ao.m3u8"',
    '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES',
    '#EXT-X-STREAM-INF:BANDWIDTH=6500000,RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"',
    'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/source.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="720p60"',
    'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/720p60.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=852x480,FRAME-RATE=30.000,VIDEO="480p30"',
    'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/480p30.m3u8',
  ].join('\n');
  const parsedM3u8 = twitch.parseTwitchMasterM3u8(sampleM3u8);
  assert.equal(parsedM3u8.hls, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/source.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.origin, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/source.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.hd_60, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/720p60.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.sd, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/480p30.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.ao, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/ao.m3u8');

  // 3. parseTwitchIrcLine
  const chatMsg = twitch.parseTwitchIrcLine('@badge-info=;bits=500;display-name=Alice;user-id=42 :alice!alice@alice.tmi.twitch.tv PRIVMSG #shroud :PogChamp hello!');
  assert.equal(chatMsg.events.length, 2);
  assert.equal(chatMsg.events[0].type, 'chat');
  assert.equal(chatMsg.events[0].comment, 'PogChamp hello!');
  assert.equal(chatMsg.events[0].user.uniqueId, 'alice');
  assert.equal(chatMsg.events[1].type, 'gift');
  assert.equal(chatMsg.events[1].giftName, 'Bits');
  assert.equal(chatMsg.events[1].diamondCount, 500);

  const subMsg = twitch.parseTwitchIrcLine('@display-name=Bob;msg-id=resub;system-msg=Bob\\ssubscribed\\sfor\\s3\\smonths!;user-id=99 :tmi.twitch.tv USERNOTICE #shroud :love the stream');
  assert.equal(subMsg.events.length, 1);
  assert.equal(subMsg.events[0].type, 'subscribe');
  assert.match(subMsg.events[0].label, /subscribed for 3 months/);
  assert.equal(subMsg.events[0].comment, 'love the stream');

  const pingMsg = twitch.parseTwitchIrcLine('PING :tmi.twitch.tv');
  assert.equal(pingMsg.command, 'PING');

  // 4. fetchLiveStatus + buildSummary with mocked fetchImpl
  const liveData = await twitch.fetchLiveStatus('shroud', {
    fetchImpl: async (url) => {
      if (url.includes('gql.twitch.tv')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            data: {
              user: {
                id: '100',
                login: 'shroud',
                displayName: 'shroud',
                profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/shroud.png',
                roles: { isPartner: true },
                followers: { totalCount: 1000000 },
                stream: {
                  id: '999',
                  title: 'Ranked FPS',
                  type: 'live',
                  viewersCount: 12345,
                  createdAt: '2026-11-24T10:00:00Z',
                  previewImageURL: 'https://static-cdn.jtvnw.net/previews-ttv/live_user_shroud-{width}x{height}.jpg',
                  game: { name: 'VALORANT' },
                },
              },
              streamPlaybackAccessToken: { value: '{"adblock":false}', signature: 'sig123' },
            },
          }),
        };
      }
      return { ok: true, status: 200, text: sampleM3u8 };
    },
  });
  assert.equal(twitch.isLive(liveData), true);
  const summary = twitch.buildSummary('shroud', liveData, twitch.extractStreamUrls(liveData));
  assert.equal(summary.platform, 'twitch');
  assert.equal(summary.viewerCount, 12345);
  assert.equal(summary.owner.verified, true);
  assert.equal(summary.streams.hlsByQuality.origin, 'https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/source.m3u8');

  // 5. CDN allowlist, filename prefix, and HLS FFmpeg args
  assert.equal(utils.isAllowedCdnUrl('https://usher.ttvnw.net/api/channel/hls/shroud.m3u8'), true);
  assert.equal(utils.isAllowedCdnUrl('https://video-weaver.sjc05.hls.ttvnw.net/v1/playlist/a.m3u8'), true);
  assert.equal(utils.isAllowedCdnUrl('https://127.0.0.1/a.m3u8'), false);
  const dt = new Date(2026, 10, 24, 15, 30, 45);
  assert.equal(utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'twitch', username: 'shroud', dateObj: dt }), 'twitch_shroud_20261124_153045');
  assert.equal(utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'tiktok', username: 'shroud', dateObj: dt }), 'shroud_20261124_153045');
  const hlsRecArgs = ffmpeg.buildRecordArgs({ url: 'https://video-weaver.sjc05.hls.ttvnw.net/a.m3u8', kind: 'hls', quality: 'origin', referer: 'https://www.twitch.tv/' }, 'out.mp4');
  assert.equal(hlsRecArgs.includes('h264_mp4toannexb'), false);
  assert.ok(hlsRecArgs.includes('aac_adtstoasc'));
  assert.ok(hlsRecArgs.some((a) => typeof a === 'string' && a.includes('Referer: https://www.twitch.tv/\r\n')));
  const hlsTsArgs = ffmpeg.buildRecordArgs({ url: 'https://video-weaver.sjc05.hls.ttvnw.net/a.m3u8', kind: 'hls', quality: 'origin', format: 'ts', referer: 'https://www.twitch.tv/' }, 'out.ts');
  assert.equal(hlsTsArgs.includes('aac_adtstoasc'), false);
  const hlsAoMp4Args = ffmpeg.buildRecordArgs({ url: 'https://video-weaver.sjc05.hls.ttvnw.net/ao.m3u8', kind: 'hls', quality: 'ao', audioOnly: true, format: 'mp4' }, 'out.mp4');
  assert.ok(hlsAoMp4Args.includes('aac_adtstoasc'));
  assert.equal(twitch.parseTwitchIrcLine(':tmi.twitch.tv RECONNECT').command, 'RECONNECT');

  // 6. Multi-platform Watchlist isolation
  const sharedName = `multi_${Date.now()}`;
  try {
    assert.equal(watcher.addToWatchlist(sharedName, { platform: 'tiktok', autoRecord: false }).ok, true);
    assert.equal(watcher.addToWatchlist(sharedName, { platform: 'twitch', autoRecord: false }).ok, true);
    assert.equal(watcher.addToWatchlist(sharedName, { platform: 'twitch', autoRecord: false }).status, 409);
    assert.equal(watcher.removeFromWatchlist(sharedName, 'twitch'), true);
    assert.ok(watcher.getWatchlist().list.some((e) => e.username === sharedName && e.platform === 'tiktok'));
  } finally {
    watcher.removeFromWatchlist(sharedName, 'tiktok');
    watcher.removeFromWatchlist(sharedName, 'twitch');
  }

  // 7. TwitchChatSession disconnect() mid-connect rejects cleanly without hanging or leaking timer
  const fakeWs = new EventEmitter();
  fakeWs.readyState = 0; // CONNECTING
  fakeWs.close = () => { fakeWs.readyState = 3; };
  fakeWs.terminate = () => { fakeWs.readyState = 3; };
  fakeWs.send = () => {};
  const ts = new twitch.TwitchChatSession('shroud', { wsFactory: () => fakeWs });
  ts.uiActive = true;
  const connectP = ts.connect();
  ts.disconnect();
  await assert.rejects(() => connectP, /connection closed/);
  assert.equal(ts.state, 'closed');
  assert.equal(ts._connectTimer, null);
  assert.equal(ts._pingTimer, null);

  // Open WS creates _pingTimer and clears it cleanly on disconnect
  const openWs = new EventEmitter();
  openWs.readyState = 1;
  openWs.close = () => { openWs.readyState = 3; };
  openWs.terminate = () => { openWs.readyState = 3; };
  openWs.send = () => {};
  const tsOpen = new twitch.TwitchChatSession('shroud', { wsFactory: () => openWs });
  tsOpen.uiActive = true;
  const openP = tsOpen.connect();
  openWs.emit('open');
  await openP;
  assert.ok(tsOpen._pingTimer);
  tsOpen.disconnect();
  assert.equal(tsOpen._pingTimer, null);

  // 8. Negative SSRF checks on Twitch domains & Referer header-injection stripping
  assert.equal(utils.isAllowedCdnUrl('http://usher.ttvnw.net/a.m3u8'), false);
  assert.equal(utils.isAllowedCdnUrl('https://user:pass@usher.ttvnw.net/a.m3u8'), false);
  assert.equal(utils.isAllowedCdnUrl('https://evilttvnw.net/a.m3u8'), false);
  const safeArgs = ffmpeg.buildRecordArgs({
    url: 'https://video-weaver.sjc05.hls.ttvnw.net/a.m3u8',
    kind: 'hls',
    quality: 'origin',
    referer: 'https://www.twitch.tv/\r\nX-Injected: 1',
  }, 'out.mp4');
  assert.ok(safeArgs.some((a) => typeof a === 'string' && a.includes('Referer: https://www.twitch.tv/X-Injected: 1\r\n')));
});

test('YouTube Live provider (URL parser, InnerTube/HTML HLS, Live Chat/Super Chat, yt-dlp fallback)', async () => {
  const providers = require('../lib/providers');
  const youtube = require('../lib/providers/youtube');
  const utils = require('../lib/utils');
  const ffmpeg = require('../lib/ffmpeg');
  const chat = require('../lib/chat');

  // 1. URL & handle normalization + parseChannelInput
  assert.deepEqual(providers.parseChannelInput('https://www.youtube.com/@Hololive/live'), { platform: 'youtube', username: 'hololive' });
  assert.deepEqual(providers.parseChannelInput('https://youtube.com/watch?v=dQw4w9WgXcQ'), { platform: 'youtube', username: 'v_dQw4w9WgXcQ' });
  assert.deepEqual(providers.parseChannelInput('https://youtu.be/dQw4w9WgXcQ'), { platform: 'youtube', username: 'v_dQw4w9WgXcQ' });
  assert.deepEqual(providers.parseChannelInput('https://www.youtube.com/live/AbCdEf12345'), { platform: 'youtube', username: 'v_AbCdEf12345' });
  assert.deepEqual(providers.parseChannelInput('https://www.youtube.com/channel/UCxxxxxxxxxxxxxxxxxxxxxx/live'), {
    platform: 'youtube',
    username: 'UCxxxxxxxxxxxxxxxxxxxxxx',
  });
  assert.deepEqual(providers.parseChannelInput('yt:@NewsTH'), { platform: 'youtube', username: 'newsth' });
  assert.equal(youtube.normalizeUsername('watch'), '');
  assert.equal(providers.sessionKey('youtube', 'hololive'), 'youtube:hololive');
  assert.equal(youtube.buildChannelUrl('v_dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(youtube.buildChannelUrl('hololive'), 'https://www.youtube.com/@hololive/live');

  // 2. Balanced JSON object extraction & HLS master playlist parsing
  const sampleHtml = [
    '<script>',
    'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"LiveVid1234","title":"Chilled {Beats}","channelId":"UC1234567890123456789012","author":"Lofi Girl","isLive":true,"thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/vi/LiveVid1234/maxresdefault.jpg"}]}},"playabilityStatus":{"status":"OK"},"streamingData":{"hlsManifestUrl":"https://manifest.googlevideo.com/api/manifest/hls_variant/id/LiveVid1234/master.m3u8"}};',
    'var ytInitialData = {"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[{"videoPrimaryInfoRenderer":{"viewCount":{"videoViewCountRenderer":{"originalViewCount":"24,500"}}}}]}},"conversationBar":{"liveChatRenderer":{"continuations":[{"reloadContinuationData":{"continuation":"CONT_INIT_1"}}]}}}},"metadata":{"channelMetadataRenderer":{"avatar":{"thumbnails":[{"url":"https://yt3.ggpht.com/avatar.jpg"}]}}}};</script>',
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"TEST_YT_KEY","INNERTUBE_CLIENT_VERSION":"2.20260101.00.00"});</script>',
  ].join('\n');

  const ytM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",URI="https://rr1---sn.googlevideo.com/audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60',
    'https://rr1---sn.googlevideo.com/1080p60.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,FRAME-RATE=30',
    'https://rr1---sn.googlevideo.com/720p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=30',
    'https://rr1---sn.googlevideo.com/360p.m3u8',
  ].join('\n');

  const parsedM3u8 = youtube.parseYouTubeMasterM3u8(ytM3u8);
  assert.equal(parsedM3u8.hlsByQuality.uhd_60, 'https://rr1---sn.googlevideo.com/1080p60.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.hd, 'https://rr1---sn.googlevideo.com/720p.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.ld, 'https://rr1---sn.googlevideo.com/360p.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.ao, 'https://rr1---sn.googlevideo.com/audio.m3u8');
  assert.equal(youtube.pickPreferredStream(parsedM3u8).quality, 'uhd_60');

  // 3. fetchLiveStatus via HTML/InnerTube + summary + InnerTube player fallback + yt-dlp fallback
  const statusFromHtml = await youtube.fetchLiveStatus('LofiGirl', {
    fetchImpl: async (url) => {
      if (url.includes('youtube.com/@lofigirl/live')) return { ok: true, status: 200, text: sampleHtml };
      if (url.includes('manifest.googlevideo.com')) return { ok: true, status: 200, text: ytM3u8 };
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(youtube.isLive(statusFromHtml), true);
  assert.equal(statusFromHtml.liveChatContinuation, 'CONT_INIT_1');
  const ytSummary = youtube.buildSummary('lofigirl', statusFromHtml, youtube.extractStreamUrls(statusFromHtml));
  assert.equal(ytSummary.platform, 'youtube');
  assert.equal(ytSummary.viewerCount, 24500);
  assert.equal(ytSummary.owner.nickname, 'Lofi Girl');
  assert.equal(ytSummary.streams.hlsByQuality.uhd_60, 'https://rr1---sn.googlevideo.com/1080p60.m3u8');

  // 3b. InnerTube ANDROID player fallback when web HTML omits hlsManifestUrl + prefer continuations[0] over subMenuItems
  const htmlNeedAndroid = [
    '<script>',
    'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"LiveVid1234","title":"Chilled Live","channelId":"UC1234567890123456789012","author":"Lofi Girl","isLive":true},"playabilityStatus":{"status":"OK"},"streamingData":{"adaptiveFormats":[]}};',
    'var ytInitialData = {"contents":{"twoColumnWatchNextResults":{"conversationBar":{"liveChatRenderer":{"header":{"liveChatHeaderRenderer":{"viewSelector":{"sortFilterSubMenuRenderer":{"subMenuItems":[{"continuation":{"reloadContinuationData":{"continuation":"SUBMENU_BAD_400"}}}]}}}},"continuations":[{"reloadContinuationData":{"continuation":"CONT_GOOD_200"}}]}}}}};',
    '</script>',
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"TEST_YT_KEY","VISITOR_DATA":"VISITOR_123"});</script>',
  ].join('\n');
  let playerClientUsed = null;
  const statusAndroidFallback = await youtube.fetchLiveStatus('LofiGirl', {
    fetchImpl: async (url, init) => {
      if (url.includes('youtube.com/@lofigirl/live')) return { ok: true, status: 200, text: htmlNeedAndroid };
      if (url.includes('/youtubei/v1/player')) {
        const body = JSON.parse(init.body);
        playerClientUsed = body?.context?.client?.clientName;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            streamingData: { hlsManifestUrl: 'https://manifest.googlevideo.com/android/master.m3u8' },
          }),
        };
      }
      if (url.includes('manifest.googlevideo.com')) return { ok: true, status: 200, text: ytM3u8 };
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(playerClientUsed, 'ANDROID');
  assert.equal(youtube.isLive(statusAndroidFallback), true);
  assert.equal(statusAndroidFallback.liveChatContinuation, 'CONT_GOOD_200');

  // yt-dlp fallback when web page yields no manifest
  const statusFromYtDlp = await youtube.fetchLiveStatus('fallbackchan', {
    fetchImpl: async () => ({ ok: true, status: 200, text: '<html>offline placeholder</html>' }),
    ytDlpExec: async (_bin, args) => {
      assert.ok(args.includes('https://www.youtube.com/@fallbackchan/live'));
      return JSON.stringify({
        id: 'YtDlp123456',
        is_live: true,
        title: 'Fallback Live',
        uploader: 'Fallback Creator',
        concurrent_view_count: 777,
        manifest_url: 'https://manifest.googlevideo.com/ytdlp/master.m3u8',
      });
    },
  });
  assert.equal(youtube.isLive(statusFromYtDlp), true);
  assert.equal(statusFromYtDlp.videoId, 'YtDlp123456');
  assert.equal(statusFromYtDlp.viewerCount, 777);

  // 4. parseYouTubeChatAction (chat, Super Chat, Super Sticker, Membership) + YouTubeChatSession polling
  const actions = [
    {
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'msg-1',
            timestampUsec: '1700000000000000',
            authorName: { simpleText: 'ViewerA' },
            authorExternalChannelId: 'UCviewerA',
            message: { runs: [{ text: 'Hello ' }, { emoji: { shortcuts: [':wave:'] } }] },
          },
        },
      },
    },
    {
      addChatItemAction: {
        item: {
          liveChatPaidMessageRenderer: {
            id: 'sc-1',
            timestampUsec: '1700000001000000',
            authorName: { simpleText: 'DonorB' },
            purchaseAmountText: { simpleText: '$5.00' },
            message: { runs: [{ text: 'Keep going!' }] },
          },
        },
      },
    },
    {
      addChatItemAction: {
        item: {
          liveChatPaidStickerRenderer: {
            id: 'st-1',
            timestampUsec: '1700000002000000',
            authorName: { simpleText: 'StickerC' },
            purchaseAmountText: { simpleText: '฿100.00' },
            sticker: { accessibility: { accessibilityData: { label: 'GG sticker' } } },
          },
        },
      },
    },
    {
      addChatItemAction: {
        item: {
          liveChatMembershipItemRenderer: {
            id: 'mem-1',
            timestampUsec: '1700000003000000',
            authorName: { simpleText: 'MemberD' },
            headerSubtext: { runs: [{ text: 'Welcome to Membership!' }] },
          },
        },
      },
    },
  ];
  const parsedActions = actions.map((a) => youtube.parseYouTubeChatAction(a));
  assert.equal(parsedActions[0].event.type, 'chat');
  assert.equal(parsedActions[0].event.comment, 'Hello :wave:');
  assert.equal(parsedActions[1].event.type, 'gift');
  assert.equal(parsedActions[1].event.giftName, 'Super Chat ($5.00)');
  assert.equal(parsedActions[1].event.diamondCount, 500);
  assert.equal(parsedActions[2].event.type, 'gift');
  assert.equal(parsedActions[2].event.diamondCount, 300);
  assert.equal(parsedActions[3].event.type, 'subscribe');
  assert.equal(parsedActions[3].event.label, 'Welcome to Membership!');

  const emitted = [];
  const chatBus = new EventEmitter();
  chatBus.on('event', (ev) => emitted.push(ev));
  let pollCalls = 0;
  const ytChat = new youtube.YouTubeChatSession('lofigirl', {
    chatEvents: chatBus,
    fetchImpl: async (url) => {
      if (url.includes('@lofigirl/live')) return { ok: true, status: 200, text: sampleHtml };
      if (url.includes('get_live_chat')) {
        pollCalls++;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            continuationContents: {
              liveChatContinuation: {
                actions: pollCalls === 1 ? actions : [],
                continuations: [{ timedContinuationData: { continuation: 'CONT_NEXT', timeoutMs: 3000 } }],
              },
            },
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  ytChat.uiActive = true;
  await ytChat.connect();
  assert.equal(ytChat.state, 'connected');
  // Poll loop is scheduled asynchronously at +50ms; trigger deterministically and wait for delivery
  await ytChat._pollOnce();
  // Deduplicate exact same action batch
  await ytChat._pollOnce();
  assert.equal(ytChat.events.length, 4);
  assert.equal(emitted.length, 4);
  assert.equal(emitted[0].platform, 'youtube');
  ytChat.disconnect();
  assert.equal(ytChat.state, 'closed');
  assert.equal(ytChat._pollTimer, null);

  // 5. CDN SSRF checks, filename prefix, and derivePlatformFromFilename
  assert.equal(utils.isAllowedCdnUrl('https://manifest.googlevideo.com/api/manifest/hls_variant/a.m3u8'), true);
  assert.equal(utils.isAllowedCdnUrl('https://i.ytimg.com/vi/abc/maxresdefault.jpg'), true);
  assert.equal(utils.isAllowedCdnUrl('https://evilgooglevideo.com/a.m3u8'), false);
  assert.equal(utils.isAllowedCdnUrl('http://manifest.googlevideo.com/a.m3u8'), false);
  const dt = new Date(2026, 10, 24, 15, 30, 45);
  assert.equal(utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'youtube', username: 'lofigirl', dateObj: dt }), 'youtube_lofigirl_20261124_153045');
  assert.equal(providers.derivePlatformFromFilename('youtube_lofigirl_20261124_153045.mp4'), 'youtube');
  assert.equal(providers.stripPlatformPrefix('youtube_lofigirl'), 'lofigirl');
  const ytArgs = ffmpeg.buildRecordArgs({ url: 'https://manifest.googlevideo.com/a.m3u8', kind: 'hls', quality: 'uhd_60', referer: 'https://www.youtube.com/' }, 'out.mp4');
  assert.equal(ytArgs.includes('h264_mp4toannexb'), false);
  assert.ok(ytArgs.some((a) => typeof a === 'string' && a.includes('Referer: https://www.youtube.com/\r\n')));
  assert.ok(chat.chatEvents);
});

test('Kick LIVE provider (HLS, Pusher WS chat, yt-dlp fallback) & multi-platform accounts work cleanly', async () => {
  const providers = require('../lib/providers');
  const kick = require('../lib/providers/kick');
  const utils = require('../lib/utils');
  const ffmpeg = require('../lib/ffmpeg');
  const accounts = require('../lib/accounts');

  // 1. parseChannelInput & kick.normalizeUsername
  assert.deepEqual(providers.parseChannelInput('https://kick.com/xQc'), { platform: 'kick', username: 'xqc' });
  assert.deepEqual(providers.parseChannelInput('kick:WestCOL'), { platform: 'kick', username: 'westcol' });
  assert.equal(kick.normalizeUsername('browse'), '');
  assert.equal(providers.sessionKey('kick', 'xqc'), 'kick:xqc');

  // 2. parseKickMasterM3u8 & fetchLiveStatus (v2 API + Cloudflare 403 -> yt-dlp fallback)
  const kickM3u8 = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60',
    'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/source.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,FRAME-RATE=30',
    'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/720p.m3u8',
  ].join('\n');
  const parsedM3u8 = kick.parseKickMasterM3u8(kickM3u8);
  assert.equal(parsedM3u8.hlsByQuality.uhd_60, 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/source.m3u8');
  assert.equal(parsedM3u8.hlsByQuality.hd, 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/720p.m3u8');
  assert.equal(kick.pickPreferredStream(parsedM3u8).quality, 'uhd_60');

  const liveData = await kick.fetchLiveStatus('xqc', {
    fetchImpl: async (url) => {
      if (url.includes('/api/v2/channels/xqc')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            id: 668,
            slug: 'xqc',
            verified: true,
            followers_count: 900000,
            playback_url: 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/master.m3u8',
            chatroom: { id: 668123 },
            user: { username: 'xQc', profile_pic: 'https://kick.com/avatar.jpg' },
            livestream: {
              id: 777111,
              session_title: 'Varieties & Chill',
              viewer_count: 32100,
              is_live: true,
              created_at: '2026-11-24T12:00:00Z',
              categories: [{ name: 'Just Chatting' }],
              thumbnail: { url: 'https://kick.com/thumb.jpg' },
            },
          }),
        };
      }
      return { ok: true, status: 200, text: kickM3u8 };
    },
  });
  assert.equal(kick.isLive(liveData), true);
  const summary = kick.buildSummary('xqc', liveData, kick.extractStreamUrls(liveData));
  assert.equal(summary.platform, 'kick');
  assert.equal(summary.viewerCount, 32100);
  assert.equal(summary.liveRoomMode, 'Just Chatting');
  assert.equal(summary.roomId, '668123');

  // Cloudflare 403 -> yt-dlp fallback
  const cfFallback = await kick.fetchLiveStatus('westcol', {
    fetchImpl: async (url) => {
      if (url.includes('kick.com/api/')) return { ok: false, status: 403, text: '<html>Just a moment...</html>' };
      return { ok: true, status: 200, text: kickM3u8 };
    },
    ytDlpExec: async (_bin, args) => {
      assert.ok(args.includes('https://kick.com/westcol'));
      return JSON.stringify({
        id: 'cf-1',
        is_live: true,
        title: 'CF Bypassed Stream',
        uploader: 'WestCOL',
        concurrent_view_count: 15000,
        manifest_url: 'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/master.m3u8',
      });
    },
  });
  assert.equal(kick.isLive(cfFallback), true);
  assert.equal(cfFallback.livestream.viewer_count, 15000);

  // 3. parseKickPusherMessage
  const chatFrame = kick.parseKickPusherMessage(JSON.stringify({
    event: 'App\\Events\\ChatMessageEvent',
    data: JSON.stringify({
      content: 'Hello [emote:12345:KEKW] world',
      sender: { id: 10, username: 'ChatterOne', slug: 'chatterone' },
    }),
  }));
  assert.equal(chatFrame.events[0].type, 'chat');
  assert.equal(chatFrame.events[0].comment, 'Hello :KEKW: world');
  assert.equal(chatFrame.events[0].user.uniqueId, 'chatterone');

  const subFrame = kick.parseKickPusherMessage(JSON.stringify({
    event: 'App\\Events\\SubscriptionEvent',
    data: JSON.stringify({ username: 'SubUser', months: 6 }),
  }));
  assert.equal(subFrame.events[0].type, 'subscribe');
  assert.match(subFrame.events[0].label, /6 months/);

  const giftFrame = kick.parseKickPusherMessage(JSON.stringify({
    event: 'App\\Events\\GiftedSubscriptionsEvent',
    data: JSON.stringify({ gifter_username: 'BigGifter', gifted_usernames: ['u1', 'u2'] }),
  }));
  assert.equal(giftFrame.events[0].type, 'gift');
  assert.equal(giftFrame.events[0].repeatCount, 2);
  assert.equal(giftFrame.events[0].diamondCount, 500);
  assert.equal(kick.parseKickPusherMessage(JSON.stringify({ event: 'pusher:ping' })).command, 'PING');

  // 4. KickChatSession Centrifugo connect, subscribe, message push, {} ping/pong, and clean mid-connect disconnect
  const sentFrames = [];
  const fakeWs = new EventEmitter();
  fakeWs.readyState = 1;
  fakeWs.send = (msg) => sentFrames.push(JSON.parse(msg));
  fakeWs.close = () => { fakeWs.readyState = 3; };
  fakeWs.terminate = () => { fakeWs.readyState = 3; };
  const bus = new EventEmitter();
  const busEvents = [];
  bus.on('event', (ev) => busEvents.push(ev));
  const ks = new kick.KickChatSession('xqc', { chatroomId: '668123', chatEvents: bus, wsFactory: () => fakeWs });
  ks.uiActive = true;
  const kp = ks.connect();
  await new Promise((r) => setImmediate(r));
  fakeWs.emit('open');
  assert.equal(sentFrames[0].connect.name, 'js');
  fakeWs.emit('message', JSON.stringify({ id: 1, connect: { client: 'c1', version: '6.9.7' } }));
  await kp;
  assert.equal(ks.state, 'connected');
  assert.equal(sentFrames[1].subscribe.channel, 'chatrooms.668123.v2');
  fakeWs.emit('message', '{}');
  assert.deepEqual(sentFrames[2], {});
  fakeWs.emit('message', JSON.stringify({
    push: {
      channel: 'chatrooms.668123.v2',
      pub: {
        data: {
          event: 'App\\Events\\ChatMessageEvent',
          data: JSON.stringify({ content: 'GGs', sender: { id: 1, username: 'Fan', slug: 'fan' } }),
        },
      },
    },
  }));
  assert.equal(ks.events.length, 1);
  assert.equal(busEvents[0].platform, 'kick');
  ks.disconnect();
  assert.equal(ks.state, 'closed');
  assert.equal(ks._pingTimer, null);

  // Mid-connect disconnect terminates safely without crashing on ws pre-open error
  const hangWs = new EventEmitter();
  hangWs.readyState = 0;
  hangWs.send = () => {};
  hangWs.close = () => { hangWs.readyState = 3; };
  hangWs.terminate = () => {
    hangWs.readyState = 3;
    hangWs.emit('error', new Error('WebSocket was closed before the connection was established'));
  };
  const ks2 = new kick.KickChatSession('xqc', { chatroomId: '668123', wsFactory: () => hangWs });
  ks2.uiActive = true;
  const kp2 = ks2.connect();
  await new Promise((r) => setImmediate(r));
  ks2.disconnect();
  await assert.rejects(() => kp2, /connection closed/);
  assert.equal(ks2._connectTimer, null);

  // 5. CDN SSRF checks, filename prefix & referer
  assert.equal(utils.isAllowedCdnUrl('https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/source.m3u8'), true);
  assert.equal(utils.isAllowedCdnUrl('https://kick.com/thumb.jpg'), true);
  assert.equal(utils.isAllowedCdnUrl('https://evilkick.com/a.m3u8'), false);
  const dt = new Date(2026, 10, 24, 15, 30, 45);
  assert.equal(utils.renderRecordingFilename('{username}_{date}_{time}', { platform: 'kick', username: 'xqc', dateObj: dt }), 'kick_xqc_20261124_153045');
  assert.equal(providers.derivePlatformFromFilename('kick_xqc_20261124_153045.mp4'), 'kick');
  const kickArgs = ffmpeg.buildRecordArgs({ url: 'https://playback.live-video.net/a.m3u8', kind: 'hls', quality: 'uhd_60', referer: 'https://kick.com/' }, 'out.mp4');
  assert.ok(kickArgs.some((a) => typeof a === 'string' && a.includes('Referer: https://kick.com/\r\n')));

  // 6. Multi-platform accounts save/switch + safe non-TikTok health check
  const root = path.resolve(__dirname, '..');
  const accFile = path.join(root, 'accounts.json');
  const keyFile = path.join(root, '.accounts.key');
  const hadAcc = fs.existsSync(accFile);
  const hadKey = fs.existsSync(keyFile);
  const origAcc = hadAcc ? fs.readFileSync(accFile) : null;
  const origKey = hadKey ? fs.readFileSync(keyFile) : null;
  const prevSecret = process.env.ACCOUNTS_SECRET;
  try {
    process.env.ACCOUNTS_SECRET = 'phase3-test-secret';
    const kAcc = accounts.add('KickMain', 'kick_secret_token_987654', '', 'kick');
    assert.equal(kAcc.platform, 'kick');
    accounts.switchTo(kAcc.id);
    assert.equal(accounts.getActivePlatformCredential('kick'), 'kick_secret_token_987654');
    assert.equal(accounts.getActiveByPlatform().kick, kAcc.id);
    const nonTtHealth = await accounts.checkAccountHealth(kAcc.id, {
      requestImpl: () => { throw new Error('must not call TikTok passport endpoint'); },
    });
    assert.equal(nonTtHealth.status, 'unknown');
    accounts.remove(kAcc.id);
    assert.equal(accounts.getActiveByPlatform().kick, null);
  } finally {
    if (prevSecret === undefined) delete process.env.ACCOUNTS_SECRET;
    else process.env.ACCOUNTS_SECRET = prevSecret;
    if (hadAcc && origAcc) fs.writeFileSync(accFile, origAcc);
    else fs.rmSync(accFile, { force: true });
    if (hadKey && origKey) fs.writeFileSync(keyFile, origKey);
    else fs.rmSync(keyFile, { force: true });
  }
});

test('Kick and YouTube Live regression fixes (offline yt-dlp skip, proxy header leak, followers coerce, token refresh, reconnect)', async () => {
  const { EventEmitter } = require('node:events');
  const kick = require('../lib/providers/kick');
  const youtube = require('../lib/providers/youtube');

  // 1. Kick cleanly offline channel skips yt-dlp fallback and coerces string followers_count
  let kickYtDlpCalls = 0;
  const kickOffline = await kick.fetchLiveStatus('xqc', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: JSON.stringify({
        id: 668,
        slug: 'xqc',
        followers_count: '1857578',
        livestream: null,
        chatroom: { id: 668123 },
        user: { username: 'xQc' },
      }),
    }),
    ytDlpExec: async () => {
      kickYtDlpCalls++;
      return '{}';
    },
  });
  assert.equal(kickYtDlpCalls, 0);
  assert.equal(kick.isLive(kickOffline), false);
  const kickOfflineSummary = kick.buildSummary('xqc', kickOffline, null);
  assert.strictEqual(kickOfflineSummary.owner.followers, 1857578);

  // 2. Kick proxy retry on 403 does not leak __retriedProxy into outbound headers
  const prevProxyUrl = settings.getSettings().proxyUrl || '';
  const seenHeaderKeys = [];
  let proxyTryCalls = 0;
  try {
    settings.updateSettings({ proxyUrl: 'http://127.0.0.1:8001,http://127.0.0.1:8002' });
    const proxyRes = await kick.fetchLiveStatus('xqc', {
      fetchImpl: async (_url, opts) => {
        proxyTryCalls++;
        seenHeaderKeys.push(...Object.keys(opts?.headers || {}));
        if (proxyTryCalls === 1) return { ok: false, status: 403, text: 'cf' };
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({ id: 1, slug: 'xqc', livestream: null, chatroom: { id: 1 } }),
        };
      },
    });
    assert.equal(proxyTryCalls, 2);
    assert.equal(proxyRes.channel?.id, 1);
    assert.equal(seenHeaderKeys.includes('__retriedProxy'), false);
  } finally {
    settings.updateSettings({ proxyUrl: prevProxyUrl });
  }

  // 3. KickChatSession sets state='error' on pre-WS failure (no chatroomId)
  const failKickChat = new kick.KickChatSession('offlinechan', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: JSON.stringify({ id: 2, slug: 'offlinechan', livestream: null }),
    }),
    useYtDlpFallback: false,
  });
  failKickChat.uiActive = true;
  await assert.rejects(() => failKickChat.connect(), /Kick chatroom unavailable/);
  assert.equal(failKickChat.state, 'error');
  assert.equal(failKickChat.health.errorsCount, 1);
  assert.match(failKickChat.error || '', /Kick chatroom unavailable/);

  // 4. KickChatSession arms _refreshTimer when connect grants expiring TTL and clears it on disconnect()
  const wsRefresh = new EventEmitter();
  wsRefresh.readyState = 1;
  wsRefresh.send = () => {};
  wsRefresh.close = () => { wsRefresh.readyState = 3; };
  wsRefresh.terminate = () => { wsRefresh.readyState = 3; };
  const refreshSession = new kick.KickChatSession('xqc', { chatroomId: '668123', wsFactory: () => wsRefresh });
  refreshSession.uiActive = true;
  const rp = refreshSession.connect();
  await new Promise((r) => setImmediate(r));
  wsRefresh.emit('open');
  wsRefresh.emit('message', JSON.stringify({ id: 1, connect: { client: 'c1', expires: true, ttl: 2699 } }));
  await rp;
  assert.ok(refreshSession._refreshTimer);
  refreshSession.disconnect();
  assert.equal(refreshSession._refreshTimer, null);

  // 5. YouTube offline page skips yt-dlp fallback and populates author from channelMetadataRenderer.title
  let ytDlpCalls = 0;
  const offlineYtHtml = [
    '<script>',
    'var ytInitialData = {"metadata":{"channelMetadataRenderer":{"title":"Veritasium","avatar":{"thumbnails":[{"url":"https://yt3.ggpht.com/v.jpg"}]}}}};',
    '</script>',
  ].join('\n');
  const ytOffline = await youtube.fetchLiveStatus('Veritasium', {
    fetchImpl: async () => ({ ok: true, status: 200, text: offlineYtHtml }),
    ytDlpExec: async () => {
      ytDlpCalls++;
      return '{}';
    },
  });
  assert.equal(ytDlpCalls, 0);
  assert.equal(youtube.isLive(ytOffline), false);
  assert.equal(ytOffline.author, 'Veritasium');
  assert.equal(youtube.buildSummary('veritasium', ytOffline, null).owner.nickname, 'Veritasium');

  // 6. YouTube parseYouTubeChatAction supports giftMessageViewModel & liveChatSponsorshipsGiftRedemptionAnnouncementRenderer
  const giftVm = youtube.parseYouTubeChatAction({
    addChatItemAction: {
      item: {
        giftMessageViewModel: {
          id: 'gvm-1',
          timestampUsec: '1700000005000000',
          authorName: { content: 'JewelSender' },
          authorPhoto: { image: { sources: [{ url: 'https://yt3.ggpht.com/j.jpg' }] } },
          text: { content: 'Sent 1x Galaxy' },
          jewelsCount: 250,
        },
      },
    },
  });
  assert.equal(giftVm.event.type, 'gift');
  assert.equal(giftVm.event.user.nickname, 'JewelSender');
  assert.equal(giftVm.event.giftName, 'Sent 1x Galaxy');
  assert.equal(giftVm.event.diamondCount, 250);

  const redeemed = youtube.parseYouTubeChatAction({
    addChatItemAction: {
      item: {
        liveChatSponsorshipsGiftRedemptionAnnouncementRenderer: {
          id: 'red-1',
          timestampUsec: '1700000006000000',
          authorName: { simpleText: 'LuckyViewer' },
          message: { runs: [{ text: 'was gifted a membership!' }] },
        },
      },
    },
  });
  assert.equal(redeemed.event.type, 'subscribe');
  assert.equal(redeemed.event.label, 'was gifted a membership!');

  // 7. YouTubeChatSession clears stale continuation on 5 consecutive poll errors before reconnect
  const staleChat = new youtube.YouTubeChatSession('lofigirl', {
    apiKey: 'KEY',
    continuation: 'STALE_CONT',
    fetchImpl: async () => ({ ok: false, status: 400, text: '{}' }),
  });
  staleChat.uiActive = true;
  await staleChat.connect();
  staleChat._clearPollTimer();
  for (let i = 0; i < 5; i++) {
    await staleChat._pollOnce();
  }
  assert.equal(staleChat.continuation, null);
  assert.equal(staleChat.state, 'reconnecting');
  staleChat.disconnect();
});

test('YouTube Live 4K/2K adaptiveFormats extraction, pump segment helpers, and FFmpeg args', async () => {
  const youtube = require('../lib/providers/youtube');
  const ffmpeg = require('../lib/ffmpeg');
  const utils = require('../lib/utils');
  const pump = require('../lib/youtube-live-pump');

  // 1. classifyYouTubeVariant maps 2160p/1440p distinctly
  assert.deepEqual(youtube.classifyYouTubeVariant({ height: 2160, fps: 60 }), {
    sdkKey: 'uhd4k_60',
    level: 120,
    label: '2160p60 (4K)',
  });
  assert.deepEqual(youtube.classifyYouTubeVariant({ height: 2160, fps: 30 }), {
    sdkKey: 'uhd4k',
    level: 115,
    label: '2160p (4K)',
  });
  assert.deepEqual(youtube.classifyYouTubeVariant({ height: 1440, fps: 60 }), {
    sdkKey: 'qhd_60',
    level: 105,
    label: '1440p60 (2K)',
  });
  assert.deepEqual(youtube.classifyYouTubeVariant({ height: 1440, fps: 30 }), {
    sdkKey: 'qhd',
    level: 100,
    label: '1440p (2K)',
  });

  // 2. QUALITY_RE / sanitizeQuality accepts 4K and 2K keys
  assert.equal(utils.sanitizeQuality('uhd4k_60'), 'uhd4k_60');
  assert.equal(utils.sanitizeQuality('uhd4k'), 'uhd4k');
  assert.equal(utils.sanitizeQuality('qhd_60'), 'qhd_60');
  assert.equal(utils.sanitizeQuality('qhd'), 'qhd');

  // 3. fetchLiveStatus queries ANDROID InnerTube when web adaptiveFormats lack direct .url,
  //    preserves H.264 1080p60 HLS for browser preview, and prefers uhd4k_60 (yt_adaptive) for recording
  const html4k = [
    '<script>',
    'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"Live4kVid01","title":"4K Live","channelId":"UC1234567890123456789012","author":"4K Chan","isLive":true},"playabilityStatus":{"status":"OK"},"streamingData":{"hlsManifestUrl":"https://manifest.googlevideo.com/web/master.m3u8","adaptiveFormats":[{"itag":315,"height":2160,"fps":60,"mimeType":"video/webm; codecs=\\"vp9\\""}]}};',
    'var ytInitialData = {};',
    '</script>',
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"TEST_4K_KEY"});</script>',
  ].join('\n');
  const hls1080 = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,FRAME-RATE=60',
    'https://rr1---sn.googlevideo.com/1080p60.m3u8',
  ].join('\n');

  const res4k = await youtube.fetchLiveStatus('v_Live4kVid01', {
    fetchImpl: async (url) => {
      if (url.includes('youtube.com/watch')) return { ok: true, status: 200, text: html4k };
      if (url.includes('/youtubei/v1/player')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            streamingData: {
              adaptiveFormats: [
                {
                  itag: 315,
                  width: 3840,
                  height: 2160,
                  fps: 60,
                  bitrate: 18000000,
                  targetDurationSec: 5,
                  mimeType: 'video/webm; codecs="vp9"',
                  url: 'https://rr4---sn.googlevideo.com/videoplayback?itag=315',
                },
                {
                  itag: 308,
                  width: 2560,
                  height: 1440,
                  fps: 60,
                  bitrate: 9000000,
                  targetDurationSec: 5,
                  mimeType: 'video/webm; codecs="vp9"',
                  url: 'https://rr4---sn.googlevideo.com/videoplayback?itag=308',
                },
                {
                  itag: 140,
                  bitrate: 144000,
                  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                  url: 'https://rr4---sn.googlevideo.com/videoplayback?itag=140',
                },
              ],
            },
          }),
        };
      }
      if (url.includes('manifest.googlevideo.com')) return { ok: true, status: 200, text: hls1080 };
      return { ok: false, status: 404, text: '' };
    },
  });

  const streams4k = youtube.extractStreamUrls(res4k);
  assert.equal(streams4k.qualities[0].sdkKey, 'uhd4k_60');
  assert.equal(streams4k.qualities[1].sdkKey, 'qhd_60');
  assert.equal(streams4k.hlsByQuality.uhd_60, 'https://rr1---sn.googlevideo.com/1080p60.m3u8');
  assert.equal(streams4k.hlsByQuality.uhd4k_60, undefined);

  const preferred = youtube.pickPreferredStream(streams4k);
  assert.equal(preferred.kind, 'yt_adaptive');
  assert.equal(preferred.quality, 'uhd4k_60');
  assert.equal(preferred.audioUrl, 'https://rr4---sn.googlevideo.com/videoplayback?itag=140');

  // 4. buildRecordArgs handles kind='yt_adaptive' cleanly without H.264/AAC bitstreams or MPEG-TS
  const adaptiveArgs = ffmpeg.buildRecordArgs(
    {
      url: 'http://127.0.0.1:12345/tok/video',
      audioUrl: 'http://127.0.0.1:12345/tok/audio',
      kind: 'yt_adaptive',
      quality: 'uhd4k_60',
      format: 'ts',
      referer: 'https://www.youtube.com/',
    },
    'out_4k.mp4',
    ['-http_proxy', 'http://127.0.0.1:8888'],
  );
  assert.equal(adaptiveArgs.includes('h264_mp4toannexb'), false);
  assert.equal(adaptiveArgs.includes('aac_adtstoasc'), false);
  assert.equal(adaptiveArgs.includes('mpegts'), false);
  assert.equal(adaptiveArgs.includes('-http_proxy'), false);
  assert.ok(adaptiveArgs.includes('-movflags'));

  // 5. prepareWebmSegment & prepareMp4Segment helpers (8-byte EBML VINT 0x01...)
  const webmBuf = Buffer.from([
    0x1A, 0x45, 0xDF, 0xA3, 0x01, 0x00,
    0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05,
    0x1F, 0x43, 0xB6, 0x75, 0xAA, 0xBB,
  ]);
  const webmFirst = pump.prepareWebmSegment(webmBuf, true);
  assert.deepEqual([...webmFirst.subarray(10, 18)], [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);
  assert.deepEqual(pump.prepareWebmSegment(webmBuf, false), Buffer.from([0x1F, 0x43, 0xB6, 0x75, 0xAA, 0xBB]));

  const mp4Buf = Buffer.alloc(24);
  mp4Buf.writeUInt32BE(8, 0);
  mp4Buf.write('ftyp', 4, 'ascii');
  mp4Buf.writeUInt32BE(8, 8);
  mp4Buf.write('moov', 12, 'ascii');
  mp4Buf.writeUInt32BE(8, 16);
  mp4Buf.write('moof', 20, 'ascii');
  assert.equal(pump.prepareMp4Segment(mp4Buf, true).length, 24);
  const mp4Next = pump.prepareMp4Segment(mp4Buf, false);
  assert.equal(mp4Next.toString('ascii', 4, 8), 'moof');
});

test('Multi-platform Phase 3: SOOP Live provider, registry, and watcher intervals', async () => {
  const providers = require('../lib/providers');
  const soop = require('../lib/providers/soop');
  const watcher = require('../lib/watcher');

  // 1. Registry & input parsing
  assert.ok(providers.SUPPORTED_PLATFORMS.includes('soop'));
  assert.equal(providers.SUPPORTED_PLATFORMS.includes('facebook'), false);
  assert.equal(providers.SUPPORTED_PLATFORMS.includes('instagram'), false);
  assert.equal(providers.normalizePlatform('sooplive'), 'soop');
  assert.equal(providers.normalizePlatform('afreecatv'), 'soop');

  assert.deepEqual(providers.parseChannelInput('https://play.sooplive.co.kr/testerkr/12345'), {
    platform: 'soop',
    username: 'kr_testerkr',
  });
  assert.deepEqual(providers.parseChannelInput('https://www.afreecatv.com/station/mybj'), {
    platform: 'soop',
    username: 'kr_mybj',
  });
  assert.deepEqual(providers.parseChannelInput('https://www.sooplive.com/GlobalStreamer'), {
    platform: 'soop',
    username: 'globalstreamer',
  });
  assert.deepEqual(providers.parseChannelInput('https://www.afreeca.tv/mybj2'), {
    platform: 'soop',
    username: 'kr_mybj2',
  });

  assert.equal(providers.derivePlatformFromFilename('soop_kr_bj/soop_kr_bj_20260101.mp4', null, 'soop_kr_bj'), 'soop');
  assert.equal(providers.stripPlatformPrefix('soop_kr_bj'), 'kr_bj');

  // 2. SOOP Korea fetchLiveStatus + packet parser + chat session
  const soopStatus = await soop.fetchLiveStatus('https://play.sooplive.co.kr/kobj', {
    useYtDlpFallback: false,
    fetchImpl: async (url, opts) => {
      if (url.includes('player_live_api.php') && String(opts?.body || '').includes('type=live')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            CHANNEL: {
              RESULT: 1,
              BNO: '998877',
              BJID: 'kobj',
              BJNICK: 'KO BJ',
              TITLE: 'SOOP KR Test',
              CATE: 'Talk',
              RMD: 'https://livestream-manager.sooplive.co.kr',
              CHDOMAIN: 'chat.sooplive.co.kr',
              CHPT: 8000,
              CHATNO: '998877',
              FTK: 'ftk123',
              VIEWPRESET: { total_cnt: 450 },
            },
          }),
        };
      }
      if (url.includes('player_live_api.php') && String(opts?.body || '').includes('type=aid')) {
        return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { AID: 'aid_tok_1' } }) };
      }
      if (url.includes('broad_stream_assign.html')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({ view_url: 'https://live-global-cdn-01.sooplive.co.kr/live/998877/master.m3u8' }),
        };
      }
      if (url.includes('master.m3u8')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://live-global-cdn-01.sooplive.co.kr/live/1080p60.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(soop.isLive(soopStatus), true);
  const soopStreams = soop.extractStreamUrls(soopStatus);
  assert.equal(soop.hasStreamUrls(soopStreams), true);
  assert.equal(soop.pickPreferredStream(soopStreams).url, 'https://live-global-cdn-01.sooplive.co.kr/live/1080p60.m3u8');
  assert.equal(soop.buildSummary('kr_kobj', soopStatus, soopStreams).roomId, '998877');

  const pktChat = soop.buildSoopPacket('0005', '\x0chello world\x0cviewer1\x0c0\x0c0\x0c0\x0cViewer One\x0c');
  const parsedPkt = soop.parseSoopKoreaPacket(pktChat);
  assert.equal(parsedPkt.events[0].type, 'chat');
  assert.equal(parsedPkt.events[0].comment, 'hello world');
  assert.equal(parsedPkt.events[0].user.nickname, 'Viewer One');

  const pktGift = soop.buildSoopPacket('0018', '\x0ckobj\x0cfan1\x0cSuper Fan\x0c5\x0c');
  const parsedGift = soop.parseSoopKoreaPacket(pktGift);
  assert.equal(parsedGift.events[0].type, 'gift');
  assert.equal(parsedGift.events[0].giftName, 'Star Balloon');
  assert.equal(parsedGift.events[0].repeatCount, 5);

  const fakeSoopWs = new EventEmitter();
  fakeSoopWs.readyState = 1;
  fakeSoopWs.sent = [];
  fakeSoopWs.send = (d) => fakeSoopWs.sent.push(d);
  fakeSoopWs.close = () => { fakeSoopWs.readyState = 3; fakeSoopWs.emit('close'); };
  fakeSoopWs.terminate = () => fakeSoopWs.close();
  const soopChat = new soop.SoopChatSession('kr_kobj', {
    chatMeta: soopStatus.chatMeta,
    wsFactory: () => fakeSoopWs,
  });
  soopChat.uiActive = true;
  const connectSoopP = soopChat.connect();
  fakeSoopWs.emit('open');
  await connectSoopP;
  fakeSoopWs.emit('message', pktChat);
  fakeSoopWs.emit('message', pktGift);
  assert.equal(soopChat.events.some((e) => e.type === 'chat' && e.comment === 'hello world'), true);
  assert.equal(soopChat.events.some((e) => e.type === 'gift' && e.repeatCount === 5), true);
  soopChat.disconnect();
  assert.equal(soopChat.state, 'closed');

  // 3. Watcher poll intervals for SOOP
  assert.equal(watcher.getEffectivePollIntervalMs({ platform: 'soop', priority: 'normal' }, 30), 30_000);
  assert.equal(watcher.getEffectivePollIntervalMs({ platform: 'soop', priority: 'high' }, 30), 15_000);

  // 4. Windows-unsafe / traversal inputs rejected or safely rendered
  const utils = require('../lib/utils');
  assert.equal(providers.parseChannelInput('soop:a:b').username, '');
  assert.equal(providers.parseChannelInput('soop:../etc/passwd').username, '');
  const renderedCon = utils.renderRecordingFilename('{username}_{date}', { platform: 'soop', username: 'con' });
  assert.ok(!renderedCon.includes(':'));

  // 5. SOOP bugfix regressions (C1-C3, H6, M1, L1)
  // C1: base64 tokens with trailing '=' / '==' are NOT treated as cookie headers
  assert.equal(soop.formatSoopCookie('Tok1='), 'AuthTicket=Tok1=');

  // C2: single-rendition media playlists still populate hlsByQuality.origin & qualities
  const mediaPlaylist = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg1.ts\n';
  const soopMedia = await soop.fetchLiveStatus('kr_single', {
    useYtDlpFallback: false,
    fetchImpl: async (url, opts) => {
      if (url.includes('player_live_api.php') && String(opts?.body || '').includes('type=live')) {
        return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { RESULT: 1, BNO: '111', CATE: '00040001', VIEWPRESET: [{ label: 'org' }] } }) };
      }
      if (url.includes('player_live_api.php')) return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { AID: 'a1' } }) };
      if (url.includes('broad_stream_assign.html')) {
        return { ok: true, status: 200, text: JSON.stringify({ view_url: 'https://cdn.sooplive.co.kr/live/auth_playlist.m3u8' }) };
      }
      if (url.includes('auth_playlist.m3u8')) return { ok: true, status: 200, text: mediaPlaylist };
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(soop.extractStreamUrls(soopMedia).hlsByQuality.origin, 'https://cdn.sooplive.co.kr/live/auth_playlist.m3u8?aid=a1');
  assert.equal(soop.buildSummary('kr_single', soopMedia).liveRoomMode, 'SOOP KR'); // L1 numeric CATE fallback & M1 VIEWPRESET array

  // C3: multi-packet SOOP Korea binary frames, non-00 status code, and ArrayBuffer input
  const pktMulti1 = soop.buildSoopPacket('0005', '\x0cfirst msg\x0cu1\x0c0\x0c0\x0c0\x0cUser1\x0c');
  const pktMulti2 = Buffer.from(soop.buildSoopPacket('0018', '\x0ckobj\x0cu2\x0cUser2\x0c3\x0c'));
  pktMulti2.write('01', 12, 'ascii'); // non-00 status code
  const combined = Buffer.concat([pktMulti1, pktMulti2]);
  const ab = combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);
  const parsedMulti = soop.parseSoopKoreaPacket(ab);
  assert.equal(parsedMulti.packets.length, 2);
  assert.equal(parsedMulti.events.length, 2);
  assert.equal(parsedMulti.events[0].comment, 'first msg');
  assert.equal(parsedMulti.events[1].type, 'gift');
  assert.equal(parsedMulti.events[1].repeatCount, 3);
  assert.equal(parsedMulti.events[1].diamondCount, 10);

  // SoopChatSession 0001 ACK triggers 0002 join immediately, and close clears chatMeta
  const fakeSoopWs2 = new EventEmitter();
  fakeSoopWs2.readyState = 1;
  fakeSoopWs2.sent = [];
  fakeSoopWs2.send = (d) => fakeSoopWs2.sent.push(Buffer.isBuffer(d) ? d.toString('utf8') : String(d));
  fakeSoopWs2.close = () => { fakeSoopWs2.readyState = 3; fakeSoopWs2.emit('close'); };
  fakeSoopWs2.terminate = () => fakeSoopWs2.close();
  const soopAckSession = new soop.SoopChatSession('kr_ack', {
    chatMeta: { chdomain: 'chat.sooplive.co.kr', chpt: 8000, chatno: '111', ftk: 'ftkA', bjId: 'ack' },
    wsFactory: () => fakeSoopWs2,
  });
  soopAckSession.uiActive = true;
  const pAck = soopAckSession.connect();
  fakeSoopWs2.emit('open');
  await pAck;
  assert.equal(fakeSoopWs2.sent.length, 1);
  assert.match(fakeSoopWs2.sent[0], /^\x1b\t0001/);
  fakeSoopWs2.emit('message', soop.buildSoopPacket('0001', '\x0c'));
  assert.equal(fakeSoopWs2.sent.length, 2);
  assert.match(fakeSoopWs2.sent[1], /^\x1b\t0002/);
  fakeSoopWs2.emit('close');
  assert.equal(soopAckSession.chatMeta, null);
  soopAckSession.disconnect();

  // H6: cleanly offline SOOP channels do NOT spawn yt-dlp
  let ytDlpCalled = false;
  await soop.fetchLiveStatus('kr_offline', {
    fetchImpl: async () => ({ ok: true, status: 200, text: JSON.stringify({ CHANNEL: { RESULT: 0 } }) }),
    ytDlpExec: async () => { ytDlpCalled = true; return '{}'; },
  });
  assert.equal(ytDlpCalled, false);

  // H6 & unified SOOP .com + chapi station enrichment + .co.kr fallback
  const soopComStation = await soop.fetchLiveStatus('phonics1', {
    useYtDlpFallback: false,
    fetchImpl: async (url, opts) => {
      if (url.includes('live.sooplive.com/afreeca/player_live_api.php') && String(opts?.body || '').includes('type=live')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            CHANNEL: {
              RESULT: 1,
              BNO: '298846493',
              BJID: 'phonics1',
              BJNICK: 'Minkyo',
              TITLE: 'SOOP Live Test',
              CATE: '40019',
              RMD: 'https://livestream-manager.sooplive.com',
              CHDOMAIN: 'chat-25.sooplive.com',
              CHPT: 9000,
              VIEWPRESET: [{ label: 'org' }],
            },
          }),
        };
      }
      if (url.includes('live.sooplive.com/afreeca/player_live_api.php')) {
        return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { AID: 'aid_com' } }) };
      }
      if (url.includes('chapi.sooplive.com/api/phonics1/station')) {
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            profile_image: '//profile.img.sooplive.com/LOGO/ph/phonics1/phonics1.jpg',
            station: {
              user_nick: 'MinkyoStation',
              broad_start: '2026-11-25 13:02:25',
              upd: { fan_cnt: 442197 },
            },
            broad: {
              broad_no: 298846493,
              broad_title: 'Station Title',
              current_sum_viewer: 24845,
            },
          }),
        };
      }
      if (url.includes('broad_stream_assign.html')) {
        return { ok: true, status: 200, text: JSON.stringify({ view_url: 'https://live-global-cdn-v02.sooplive.co.kr/live/master.m3u8' }) };
      }
      if (url.includes('master.m3u8')) return { ok: true, status: 200, text: mediaPlaylist };
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(soop.isLive(soopComStation), true);
  assert.equal(soopComStation.viewerCount, 24845);
  assert.equal(soopComStation.followers, 442197);
  assert.equal(soopComStation.avatarThumb, 'https://profile.img.sooplive.com/LOGO/ph/phonics1/phonics1.jpg');
  assert.equal(soopComStation.startedAtUnix, Math.floor(Date.parse('2026-11-25T13:02:25+09:00') / 1000));
  const soopComSummary = soop.buildSummary('phonics1', soopComStation);
  assert.equal(soopComSummary.owner.avatarThumb, 'https://profile.img.sooplive.com/LOGO/ph/phonics1/phonics1.jpg');
  assert.equal(soopComSummary.owner.followers, 442197);

  // Network fallback from live.sooplive.com to live.sooplive.co.kr
  const krFallback = await soop.fetchLiveStatus('fallbackuser', {
    useYtDlpFallback: false,
    fetchImpl: async (url) => {
      if (url.includes('live.sooplive.com')) throw new Error('COM timeout');
      if (url.includes('live.sooplive.co.kr/afreeca/player_live_api.php')) {
        return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { RESULT: 1, BNO: '555', RMD: 'https://livestream-manager.sooplive.co.kr' } }) };
      }
      if (url.includes('broad_stream_assign.html')) return { ok: true, status: 200, text: JSON.stringify({ view_url: 'https://cdn.sooplive.co.kr/555.m3u8' }) };
      return { ok: true, status: 200, text: mediaPlaylist };
    },
  });
  assert.equal(soop.isLive(krFallback), true);
});

test('YouTube Live recovers 2K/4K formats via yt-dlp fallback when InnerTube omits direct 1440p/2160p URLs', async () => {
  const youtube = require('../lib/providers/youtube');

  // 1. Direct unit check of extractYtDlpHighFormats (adaptive + HLS 4K/2K)
  const extracted = youtube.extractYtDlpHighFormats({
    is_live: true,
    formats: [
      { format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'm4a', abr: 128, url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=140' },
      { format_id: '308', vcodec: 'vp9', acodec: 'none', ext: 'webm', width: 2560, height: 1440, fps: 60, vbr: 9000, url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=308' },
      { format_id: '315', vcodec: 'vp9', acodec: 'none', ext: 'webm', width: 3840, height: 2160, fps: 60, vbr: 18000, url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=315' },
      { format_id: '234', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'mp4', protocol: 'm3u8_native', abr: 128, url: 'https://manifest.googlevideo.com/audio234.m3u8' },
      { format_id: '301', vcodec: 'avc1.640033', acodec: 'none', ext: 'mp4', protocol: 'm3u8_native', width: 3840, height: 2160, fps: 60, tbr: 20000, url: 'https://manifest.googlevideo.com/video4k.m3u8' },
    ],
  });
  assert.equal(extracted.adaptiveFormats.length, 3); // 2 video + 1 best audio
  assert.equal(extracted.highHlsFormats.length, 1);
  assert.equal(extracted.highHlsFormats[0].audioUrl, 'https://manifest.googlevideo.com/audio234.m3u8');

  // 2. fetchLiveStatus: WEB HTML has 1080p hlsManifestUrl + ciphered 4K/2K metadata (no direct URL),
  // InnerTube fails, and yt-dlp fallback recovers 4K & 2K streams.
  const webHtmlWithCiphered4k = [
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"YT_KEY_4K","INNERTUBE_CLIENT_VERSION":"2.20260101"});</script>',
    '<script>var ytInitialPlayerResponse = ' + JSON.stringify({
      videoDetails: { videoId: 'Live4kVid01', title: '4K Live Stream', author: '4KChan', isLive: true },
      playabilityStatus: { status: 'OK' },
      streamingData: {
        hlsManifestUrl: 'https://manifest.googlevideo.com/api/manifest/hls_variant/master.m3u8',
        adaptiveFormats: [
          { itag: 315, width: 3840, height: 2160, fps: 60, mimeType: 'video/webm; codecs="vp9"', signatureCipher: 's=abc' },
          { itag: 308, width: 2560, height: 1440, fps: 60, mimeType: 'video/webm; codecs="vp9"', signatureCipher: 's=def' },
        ],
      },
    }) + ';</script>',
  ].join('\n');

  let ytDlpCalled = false;
  const status = await youtube.fetchLiveStatus('4kchan', {
    noCache: true,
    fetchImpl: async (url) => {
      if (url.includes('youtube.com/@4kchan/live')) return { ok: true, status: 200, text: webHtmlWithCiphered4k };
      if (url.includes('/youtubei/v1/player')) return { ok: false, status: 403, text: '' };
      if (url.includes('manifest.googlevideo.com')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://rr1---sn.googlevideo.com/1080p60.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
    ytDlpExec: async () => {
      ytDlpCalled = true;
      return JSON.stringify({
        id: 'Live4kVid01',
        is_live: true,
        manifest_url: 'https://manifest.googlevideo.com/api/manifest/hls_variant/master.m3u8',
        formats: [
          { format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'm4a', abr: 128, url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140' },
          { format_id: '308', vcodec: 'vp9', acodec: 'none', ext: 'webm', width: 2560, height: 1440, fps: 60, vbr: 9000, url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=308' },
          { format_id: '315', vcodec: 'vp9', acodec: 'none', ext: 'webm', width: 3840, height: 2160, fps: 60, vbr: 18000, url: 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=315' },
        ],
      });
    },
  });

  assert.equal(ytDlpCalled, true);
  assert.equal(youtube.isLive(status), true);
  const streams = youtube.extractStreamUrls(status);
  assert.equal(streams.hlsByQuality.uhd_60, 'https://rr1---sn.googlevideo.com/1080p60.m3u8');
  assert.equal(streams.cmaf.uhd4k_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=315');
  assert.equal(streams.cmaf.qhd_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=308');
  assert.equal(streams.audioByQuality.uhd4k_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140');
  assert.equal(streams.audioByQuality.qhd_60, 'https://rr2---sn-abc.googlevideo.com/videoplayback?live=1&itag=140');
  assert.equal(streams.qualities[0].sdkKey, 'uhd4k_60');
  assert.equal(streams.qualities[1].sdkKey, 'qhd_60');
  const preferred = youtube.pickPreferredStream(streams);
  assert.equal(preferred.quality, 'uhd4k_60');
  assert.equal(preferred.kind, 'yt_adaptive');
});

test('YouTube Live 2K/4K URL filtering, mobile InnerTube headers, refreshAdaptiveUrls, and pump 403 auto-recovery', async () => {
  const http = require('node:http');
  const youtube = require('../lib/providers/youtube');
  const stealth = require('../lib/stealth');
  const pump = require('../lib/youtube-live-pump');

  // 1. isPlayableDirectAdaptiveUrl filters c=WEB/MWEB with unsolved `n` throttle param
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('https://rr3---sn.googlevideo.com/videoplayback?live=1&c=WEB&n=abc123&itag=313'),
    false,
  );
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('https://rr3---sn.googlevideo.com/videoplayback?live=1&c=MWEB&n=abc123&itag=308'),
    false,
  );
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('https://rr3---sn.googlevideo.com/videoplayback?live=1&n=abc123&itag=308'),
    false,
  );
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('https://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308'),
    true,
  );
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('https://rr3---sn.googlevideo.com/videoplayback?live=1&c=IOS&itag=313'),
    true,
  );
  assert.equal(
    youtube.isPlayableDirectAdaptiveUrl('http://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308'),
    false,
  );

  // 2. extractVideoIdFromAdaptiveUrl extracts 11-char videoId safely
  assert.equal(
    youtube.extractVideoIdFromAdaptiveUrl('https://rr3---sn-5fo.googlevideo.com/videoplayback?id=alM_xh_OVqI.1&itag=308'),
    'alM_xh_OVqI',
  );
  assert.equal(
    youtube.extractVideoIdFromAdaptiveUrl('https://rr3---sn-5fo.googlevideo.com/videoplayback?id=bad&itag=308'),
    null,
  );
  assert.equal(
    youtube.extractVideoIdFromAdaptiveUrl('https://example.com/videoplayback?id=alM_xh_OVqI.1'),
    null,
  );

  // 3. buildYouTubeHeaders omits desktop Sec-CH-UA headers when mobileClient: true
  const prevStealthYt = stealth.isPlatformStealth('youtube');
  stealth.setPlatformStealth('youtube', true, { persist: false });
  try {
    const mobileHdrs = youtube.buildYouTubeHeaders(
      { 'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip', 'X-YouTube-Client-Name': '3' },
      'www.youtube.com',
      { forceAnon: true, mobileClient: true },
    );
    assert.equal(mobileHdrs['Sec-CH-UA'], undefined);
    assert.equal(mobileHdrs['Sec-CH-UA-Platform'], undefined);
    assert.equal(mobileHdrs['User-Agent'], 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip');
    assert.equal(mobileHdrs.Cookie, 'CONSENT=YES+cb');
  } finally {
    stealth.setPlatformStealth('youtube', prevStealthYt, { persist: false });
  }

  // 4. fetchLiveStatus ignores c=WEB&n=... direct adaptive URLs and queries ANDROID InnerTube with mobileClient: true
  const webHtmlWithUnplayableWeb4k = [
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"YT_KEY_MOBILE_TEST","INNERTUBE_CLIENT_VERSION":"2.20260101"});</script>',
    '<script>var ytInitialPlayerResponse = ' + JSON.stringify({
      videoDetails: { videoId: 'AbCdEfGhIjK', title: 'Live 2K Test', author: 'TestChan', isLive: true },
      playabilityStatus: { status: 'OK' },
      streamingData: {
        hlsManifestUrl: 'https://manifest.googlevideo.com/api/manifest/hls_variant/master.m3u8',
        adaptiveFormats: [
          {
            itag: 308,
            width: 2560,
            height: 1440,
            fps: 60,
            mimeType: 'video/webm; codecs="vp9"',
            url: 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=WEB&n=unsolved_n&itag=308',
          },
          {
            itag: 140,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            url: 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=WEB&n=unsolved_n&itag=140',
          },
        ],
      },
    }) + ';</script>',
  ].join('\n');

  let innerTubeOpts = null;
  const st = await youtube.fetchLiveStatus('v_AbCdEfGhIjK', {
    noCache: true,
    useYtDlpFallback: false,
    fetchImpl: async (url, opts) => {
      if (url.includes('youtube.com/watch')) return { ok: true, status: 200, text: webHtmlWithUnplayableWeb4k };
      if (url.includes('/youtubei/v1/player')) {
        innerTubeOpts = opts;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            streamingData: {
              adaptiveFormats: [
                {
                  itag: 308,
                  width: 2560,
                  height: 1440,
                  fps: 60,
                  mimeType: 'video/webm; codecs="vp9"',
                  url: 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308',
                },
                {
                  itag: 140,
                  bitrate: 128000,
                  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                  url: 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=140',
                },
              ],
            },
          }),
        };
      }
      if (url.includes('manifest.googlevideo.com')) {
        return {
          ok: true,
          status: 200,
          text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,FRAME-RATE=60\nhttps://rr1---sn.googlevideo.com/1080p60.m3u8\n',
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(innerTubeOpts?.mobileClient, true);
  assert.equal(st.streams.cmaf.qhd_60, 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308');
  assert.equal(st.streams.audioByQuality.qhd_60, 'https://rr3---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=140');

  // 5. refreshAdaptiveUrls uses cached API key for fast single-POST refresh and filters out WEB+n URLs
  let watchFetches = 0;
  let playerPosts = 0;
  const refreshed = await youtube.refreshAdaptiveUrls({
    videoId: 'AbCdEfGhIjK',
    quality: 'qhd_60',
    audioItag: 140,
    forceAnon: true,
    fetchImpl: async (url) => {
      if (url.includes('youtube.com/watch')) {
        watchFetches++;
        return { ok: true, status: 200, text: webHtmlWithUnplayableWeb4k };
      }
      if (url.includes('/youtubei/v1/player')) {
        playerPosts++;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            streamingData: {
              adaptiveFormats: [
                {
                  itag: 308,
                  width: 2560,
                  height: 1440,
                  fps: 60,
                  mimeType: 'video/webm; codecs="vp9"',
                  url: 'https://rr4---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308&ei=FRESH',
                },
                {
                  itag: 140,
                  bitrate: 128000,
                  mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                  url: 'https://rr4---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=140&ei=FRESH',
                },
              ],
            },
          }),
        };
      }
      return { ok: false, status: 404, text: '' };
    },
  });
  assert.equal(watchFetches, 0);
  assert.equal(playerPosts, 1);
  assert.equal(refreshed?.videoUrl, 'https://rr4---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=308&ei=FRESH');
  assert.equal(refreshed?.audioUrl, 'https://rr4---sn.googlevideo.com/videoplayback?live=1&c=ANDROID&itag=140&ei=FRESH');

  // 6. pumpTrack seamlessly refreshes URL on HTTP 403 mid-stream and retries the same seq without dropping
  const seg100Payload = Buffer.from([0x18, 0x53, 0x80, 0x67, 0x85, 0x41, 0x42, 0x43]);
  const seg101Payload = Buffer.from([0x1F, 0x43, 0xB6, 0x75, 0x01, 0x02, 0x03, 0x04]);
  const mockCdn = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const tok = u.searchParams.get('tok');
    const sq = u.searchParams.get('sq');
    if (u.searchParams.get('headm') === '3') {
      if (tok === 'old') {
        res.writeHead(403, { 'x-head-seqnum': '3948' });
        res.end();
        return;
      }
      res.writeHead(200, { 'x-head-seqnum': '102' });
      res.end();
      return;
    }
    if (tok === 'old' && sq === '101') {
      res.writeHead(403, { 'x-head-seqnum': '103' });
      res.end();
      return;
    }
    if (sq === '100') {
      res.writeHead(200, { 'x-head-seqnum': '102', 'content-type': 'video/webm' });
      res.end(seg100Payload);
      return;
    }
    if (tok === 'fresh' && sq === '101') {
      res.writeHead(200, { 'x-head-seqnum': '103', 'content-type': 'video/webm' });
      res.end(seg101Payload);
      return;
    }
    res.writeHead(404, { 'x-head-seqnum': '103' });
    res.end();
  });
  await new Promise((resolve) => mockCdn.listen(0, '127.0.0.1', resolve));
  const cdnPort = mockCdn.address().port;
  const oldCdnUrl = `http://127.0.0.1:${cdnPort}/videoplayback?tok=old`;
  const freshCdnUrl = `http://127.0.0.1:${cdnPort}/videoplayback?tok=fresh`;

  let localPumpServer = null;
  try {
    // Verify probeHeadSeq reports status 403 on stale URL and succeeds on fresh URL
    const activeReqs = new Set();
    await assert.rejects(
      () => pump.probeHeadSeq(oldCdnUrl, 'UA', activeReqs),
      (err) => err?.status === 403 && err?.headSeq === 3948,
    );
    const probed = await pump.probeHeadSeq(freshCdnUrl, 'UA', activeReqs);
    assert.equal(probed, 102);

    // Verify pumpTrack swaps from oldCdnUrl (200 on sq=100, 403 on sq=101) to freshCdnUrl (200 on sq=101)
    let activeTrackUrl = oldCdnUrl;
    let stopped = false;
    let refreshCalls = 0;
    const chunks = [];
    await new Promise((resolve, reject) => {
      localPumpServer = http.createServer((_req, res) => {
        pump.pumpTrack({
          getTrackUrl: () => activeTrackUrl,
          getUserAgent: () => 'UA',
          trackKind: 'video',
          isWebm: true,
          startSeq: 100,
          res,
          activeReqs,
          isStopped: () => stopped,
          ensureFreshUrls: async ({ failedUrl }) => {
            refreshCalls++;
            assert.equal(failedUrl, oldCdnUrl);
            activeTrackUrl = freshCdnUrl;
            return true;
          },
          getLastRefreshedAt: () => Date.now(),
          refreshIntervalMs: 0,
        }).catch(reject);
      });
      localPumpServer.listen(0, '127.0.0.1', () => {
        const pPort = localPumpServer.address().port;
        const cReq = http.get(`http://127.0.0.1:${pPort}/stream`, (cRes) => {
          cRes.on('data', (d) => {
            chunks.push(d);
            const totalBuf = Buffer.concat(chunks);
            if (totalBuf.includes(seg101Payload)) {
              stopped = true;
              cReq.destroy();
              resolve();
            }
          });
          cRes.on('error', () => {});
        });
        cReq.on('error', () => {});
      });
    });

    assert.equal(refreshCalls, 1);
    const received = Buffer.concat(chunks);
    assert.ok(received.includes(seg101Payload), 'stream should seamlessly deliver sq=101 after 403 refresh');
  } finally {
    try { localPumpServer?.close(); } catch {}
    try { mockCdn.close(); } catch {}
  }
});
