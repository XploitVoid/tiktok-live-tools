const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  TikTokLiveConnection,
  RouteConfig,
  WebcastEvent,
  ControlEvent,
} = require('tiktok-live-connector');

const room = require('../lib/room');
const { ChatSession } = require('../lib/chat');

test('TikTokLiveConnection constructs cleanly with anonymous and cookie session options', async () => {
  const anon = new TikTokLiveConnection('tv_asahi_news', {
    processInitialData: false,
    enableExtendedGiftInfo: false,
    fetchRoomInfoOnConnect: false,
    authenticateWs: false,
  });
  assert.ok(anon.webClient);
  assert.equal(await anon.webClient.cookieJar.getAnonymousCookieString(), '');

  const authed = new TikTokLiveConnection('tv_asahi_news', {
    processInitialData: false,
    enableExtendedGiftInfo: false,
    fetchRoomInfoOnConnect: false,
    authenticateWs: true,
    session: {
      cookie: {
        type: 'cookie',
        value: { sessionId: 'dummy_session_id_123456', ttTargetIdc: 'useast5' },
      },
    },
  });
  assert.ok(authed.webClient);
  const cookieStr = await authed.webClient.cookieJar.getCookieString();
  assert.match(cookieStr, /sessionid=dummy_session_id_123456/);
  assert.match(cookieStr, /tt-target-idc=useast5/);
});

test('room.fetchApiLive uses RouteConfig.fetchRoomInfoFromApiLive and falls back to anonymous on auth failure', async () => {
  const origRoute = RouteConfig.fetchRoomInfoFromApiLive;
  const accounts = require('../lib/accounts');
  const stealth = require('../lib/stealth');
  const origGetActive = accounts.getActiveCredentials;
  const prevStealthMode = stealth.getStealthMode();
  const prevStealthPlatforms = stealth.getStealthPlatforms();

  let calls = 0;
  try {
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('tiktok', false, { persist: false });
    accounts.getActiveCredentials = () => ({ sessionId: 'bad_cookie_1234567890', ttTargetIdc: 'useast5' });
    RouteConfig.fetchRoomInfoFromApiLive = async ({ uniqueId, webClient }) => {
      calls++;
      assert.equal(uniqueId, 'test_fallback_user');
      assert.ok(webClient);
      const cookieStr = await webClient.cookieJar.getCookieString();
      if (calls === 1) {
        assert.match(cookieStr, /sessionid=bad_cookie/);
        throw new Error('simulated auth failure');
      }
      assert.equal(cookieStr.includes('sessionid=bad_cookie'), false);
      return {
        data: {
          user: { roomId: '12345', nickname: 'Tester', uniqueId: 'test_fallback_user' },
          liveRoom: { status: 2, title: 'Live Test', liveRoomStats: { userCount: 42 } },
        },
      };
    };

    room.invalidateApiCache('test_fallback_user');
    const data = await room.fetchApiLive('test_fallback_user', { noCache: true });
    assert.equal(calls, 2);
    assert.equal(room.isLiveFromApi(data), true);
    assert.equal(data.liveRoom.title, 'Live Test');
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealthPlatforms, { persist: false });
    RouteConfig.fetchRoomInfoFromApiLive = origRoute;
    accounts.getActiveCredentials = origGetActive;
  }
});

test('ChatSession._bindEvents normalizes v3 TikTokLiveConnection events cleanly', () => {
  const session = new ChatSession('streamer');
  const fakeConn = new EventEmitter();
  fakeConn.disconnect = async () => {};
  session.conn = fakeConn;
  session._bindEvents(fakeConn);

  const sampleUser = {
    id: '9001',
    displayId: 'alice_id',
    nickname: 'Alice',
    avatarLarge: { urlList: ['https://p16.tiktokcdn.com/100x100.webp'] },
  };

  fakeConn.emit(WebcastEvent.CHAT, { user: sampleUser, content: 'hello v3' });
  fakeConn.emit(WebcastEvent.GIFT, {
    user: sampleUser,
    gift: { name: 'Rose', diamondCount: 1, type: 1 },
    repeatCount: 5,
  });
  fakeConn.emit(WebcastEvent.LIKE, { user: sampleUser, count: 15, total: '1500' });
  fakeConn.emit(WebcastEvent.MEMBER, { user: sampleUser });
  fakeConn.emit(WebcastEvent.SOCIAL, { user: sampleUser, common: { displayText: { defaultPattern: 'shared the LIVE' } } });
  fakeConn.emit(WebcastEvent.FOLLOW, { user: sampleUser });
  fakeConn.emit(WebcastEvent.SHARE, { user: sampleUser });
  fakeConn.emit(WebcastEvent.SUB_NOTIFY, { user: sampleUser });
  fakeConn.emit(WebcastEvent.QUESTION_NEW, { data: { user: sampleUser, content: 'How are you?' } });
  fakeConn.emit(WebcastEvent.LIVE_INTRO, { user: sampleUser, content: 'Welcome!' });
  fakeConn.emit(WebcastEvent.EMOTE, {
    user: sampleUser,
    emoteList: [{ emoteId: 'e1', image: { urlList: ['https://p16.tiktokcdn.com/emote.png'] } }],
  });
  fakeConn.emit(WebcastEvent.CAPTION_MESSAGE, {
    content: [{ lang: 'en', content: 'Testing captions' }],
    timestampMs: '1000',
    durationMs: '500',
    definite: true,
  });
  fakeConn.emit(WebcastEvent.ROOM_PIN, {
    action: 1,
    chatMessage: { user: sampleUser, content: 'Pinned msg' },
    pinMsgId: 'pin1',
    displayDuration: '30',
  });
  fakeConn.emit(WebcastEvent.RANK_UPDATE, {
    updates: [{ rankType: 1, ownRank: '3', showEntranceAnimation: true }],
  });
  fakeConn.emit(WebcastEvent.LINK_MIC_BATTLE, {
    battleId: 'b1',
    anchorsInfo: [{ key: '1', value: { user: { userId: '1', displayId: 'host1', nickName: 'Host 1' } } }],
  });
  fakeConn.emit(WebcastEvent.LINK_MIC_ARMIES, {
    battleId: 'b1',
    triggerReason: 1,
    totalDiamondCount: 200,
    teamArmies: [{ teamId: '1', teamTotalScore: '200', hostRank: '1' }],
  });
  fakeConn.emit(WebcastEvent.LINK_MIC_ARMIES, {
    battleId: 'b1',
    triggerReason: 2,
    totalDiamondCount: 500,
    teamArmies: [{ teamId: '1', teamTotalScore: '500', hostRank: '1' }],
  });
  fakeConn.emit(WebcastEvent.ROOM_USER, { total: '321' });
  fakeConn.emit(ControlEvent.ERROR, { info: 'Socket fail', exception: new Error('boom') });

  const byType = (t) => session.events.find((e) => e.type === t);

  assert.equal(byType('chat').comment, 'hello v3');
  assert.equal(byType('chat').user.uniqueId, 'alice_id');
  assert.equal(byType('chat').user.profilePictureUrl, 'https://p16.tiktokcdn.com/100x100.webp');
  assert.equal(byType('gift').giftName, 'Rose');
  assert.equal(byType('gift').diamondCount, 1);
  assert.equal(byType('gift').repeatCount, 5);
  assert.equal(byType('like').likeCount, 15);
  assert.equal(byType('like').totalLikeCount, 1500);
  assert.equal(byType('social').label, 'shared the LIVE');
  assert.equal(byType('subscribe').user.uniqueId, 'alice_id');
  assert.equal(byType('question').comment, 'How are you?');
  assert.equal(byType('liveIntro').introText, 'Welcome!');
  assert.equal(byType('liveIntro').host.uniqueId, 'alice_id');
  assert.equal(byType('emote').emotes[0].imageUrl, 'https://p16.tiktokcdn.com/emote.png');
  assert.equal(byType('caption').text, 'Testing captions');
  assert.equal(byType('roomPin').pinnedText, 'Pinned msg');
  assert.equal(byType('roomPin').pinnedUser.uniqueId, 'alice_id');
  assert.equal(byType('rankUpdate').updates[0].ownerRank, '3');
  assert.equal(byType('pkStart').battleUsers[0].nickname, 'Host 1');
  assert.equal(byType('pkUpdate').totalDiamondCount, 200);
  assert.equal(byType('pkEnd').totalDiamondCount, 500);
  assert.equal(session.viewerCount, 321);
  assert.equal(session.error, 'boom');
});

test('room.normalizeUsername extracts username from /live paths and TikTok URLs safely', () => {
  assert.equal(room.normalizeUsername('garenarovthailand'), 'garenarovthailand');
  assert.equal(room.normalizeUsername('@garenarovthailand'), 'garenarovthailand');
  assert.equal(room.normalizeUsername('garenarovthailand/live'), 'garenarovthailand');
  assert.equal(room.normalizeUsername('@garenarovthailand/live?foo=1'), 'garenarovthailand');
  assert.equal(room.normalizeUsername('https://www.tiktok.com/@garenarovthailand/live?enter_from=1'), 'garenarovthailand');
  assert.equal(room.normalizeUsername('tiktok.com/@garenarovthailand'), 'garenarovthailand');

  assert.equal(room.normalizeUsername('https://evil.com/@garenarovthailand/live'), '');
  assert.equal(room.normalizeUsername('..'), '');
  assert.equal(room.normalizeUsername('.'), '');
  assert.equal(room.normalizeUsername('bad/path'), '');
});

test('transcode args and 60fps quality validation', () => {
  const utils = require('../lib/utils');
  const transcode = require('../lib/transcode');

  assert.equal(utils.sanitizeQuality('hevc:uhd_60'), 'hevc:uhd_60');
  assert.equal(utils.sanitizeQuality('hd_60'), 'hd_60');
  assert.equal(utils.sanitizeQuality('invalid;rm -rf'), null);

  for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']) {
    const args = transcode.buildTranscodeArgs('https://pull-hls-f16-sg01.tiktokcdn.com/stream/index.m3u8', enc);
    const wlIdx = args.indexOf('-protocol_whitelist');
    assert.notEqual(wlIdx, -1);
    assert.equal(args[wlIdx + 1], 'https,http,httpproxy,tcp,tls,crypto');
    assert.ok(args.includes('-probesize'));
    assert.ok(args.includes('-bf'));
    assert.ok(args.includes('0'));
    assert.ok(args.includes('flv'));
  }
});

test('ChatSession passes roomId to connect() and falls back to anonymous + fresh presets + proxy failover on DEVICE_BLOCKED / auth errors', async () => {
  const accounts = require('../lib/accounts');
  const settings = require('../lib/settings');
  const stealth = require('../lib/stealth');
  const origGetActive = accounts.getActiveCredentials;
  const origSettings = settings.getSettings();
  const prevStealthMode = stealth.getStealthMode();
  const prevStealthPlatforms = stealth.getStealthPlatforms();

  try {
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('tiktok', false, { persist: false });
    // 1. Authenticated WS fails with DEVICE_BLOCKED -> retries anonymous with clientPresets & passes roomId
    accounts.getActiveCredentials = () => ({ sessionId: 'bad_ws_session_123456', ttTargetIdc: 'useast5' });
    const s1 = new ChatSession('ws_fallback_user');
    s1.roomId = '777888999';
    const seen = [];
    s1._createConnection = (opts) => {
      const conn = new EventEmitter();
      conn.disconnect = async () => {};
      conn.connect = async (rid) => {
        seen.push({
          authenticateWs: !!opts.authenticateWs,
          hasSession: !!opts.session,
          hasPresets: !!opts.clientPresets,
          roomId: rid,
        });
        if (seen.length === 1) {
          throw new Error('Error connecting to WebSocket with message: DEVICE_BLOCKED');
        }
        return { roomId: rid };
      };
      return conn;
    };

    await s1.connect();
    assert.equal(s1.state, 'connected');
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], { authenticateWs: true, hasSession: true, hasPresets: false, roomId: '777888999' });
    assert.deepEqual(seen[1], { authenticateWs: false, hasSession: false, hasPresets: true, roomId: '777888999' });
    s1.disconnect();

    // 2. Authenticated WS fails with AuthenticatedWebSocketConnectionError -> retries anonymous
    const s2 = new ChatSession('ws_auth_err_user');
    const seen2 = [];
    s2._createConnection = (opts) => {
      const conn = new EventEmitter();
      conn.disconnect = async () => {};
      conn.connect = async () => {
        seen2.push({ authenticateWs: !!opts.authenticateWs });
        if (seen2.length === 1) {
          const err = new Error('authenticate_websocket is true, but no whitelist host defined.');
          err.name = 'AuthenticatedWebSocketConnectionError';
          throw err;
        }
        return { roomId: '111' };
      };
      return conn;
    };
    await s2.connect();
    assert.equal(s2.state, 'connected');
    assert.deepEqual(seen2, [{ authenticateWs: true }, { authenticateWs: false }]);
    s2.disconnect();

    // 3. Anonymous WS fails with DEVICE_BLOCKED -> rotates proxy failover and retries with fresh presets
    accounts.getActiveCredentials = () => ({ sessionId: '', ttTargetIdc: '' });
    settings.updateSettings({ proxyUrl: 'http://p1.example:8080, http://p2.example:8080' });
    const proxyConfig = require('../lib/proxy-config');
    const firstProxy = proxyConfig.getActiveProxyUrl();
    const s3 = new ChatSession('ws_anon_blocked_user');
    let anonAttempts = 0;
    let proxyAfterRotate = null;
    s3._createConnection = (opts) => {
      const conn = new EventEmitter();
      conn.disconnect = async () => {};
      conn.connect = async () => {
        anonAttempts++;
        if (anonAttempts === 1) {
          throw new Error('Error connecting to WebSocket with message: DEVICE_BLOCKED');
        }
        proxyAfterRotate = proxyConfig.getActiveProxyUrl();
        assert.ok(opts.clientPresets?.device?.user_agent);
        return { roomId: '222' };
      };
      return conn;
    };
    await s3.connect();
    assert.equal(s3.state, 'connected');
    assert.equal(anonAttempts, 2);
    assert.notEqual(proxyAfterRotate, firstProxy);
    s3.disconnect();
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealthPlatforms, { persist: false });
    accounts.getActiveCredentials = origGetActive;
    settings.updateSettings({ proxyUrl: origSettings.proxyUrl || '' });
  }
});

test('ChatSession._buildConnectOpts sets maxHeaderSize >= 65536 without overwriting proxy options', () => {
  const settings = require('../lib/settings');
  const origSettings = settings.getSettings();
  try {
    settings.updateSettings({ proxyUrl: 'http://p1.example:8080' });
    const opts = new ChatSession('streamer')._buildConnectOpts({ forceAnon: true });
    assert.ok(opts.webClientOptions?.maxHeaderSize >= 65536);
    assert.ok(opts.wsClientOptions?.maxHeaderSize >= 65536);
    assert.ok(opts.webClientOptions?.agent?.https);
    assert.ok(opts.webClientOptions?.agent?.http);
    assert.ok(opts.wsClientOptions?.agent);
    const conn = new TikTokLiveConnection('streamer', opts);
    assert.ok(conn.webClient);
  } finally {
    settings.updateSettings({ proxyUrl: origSettings.proxyUrl || '' });
  }
});

test('room.fetchApiLive puts stealth headers in webClientOptions.headers and falls back to fetchRoomInfoFromHtml', async () => {
  const origApiLive = RouteConfig.fetchRoomInfoFromApiLive;
  const origHtml = RouteConfig.fetchRoomInfoFromHtml;
  const stealth = require('../lib/stealth');
  const prevStealthMode = stealth.getStealthMode();
  const prevStealthPlatforms = stealth.getStealthPlatforms();

  try {
    stealth.setStealthMode(true, { persist: false });
    let capturedClientHeaders = null;
    RouteConfig.fetchRoomInfoFromApiLive = async ({ webClient }) => {
      capturedClientHeaders = { ...webClient.clientHeaders };
      throw new Error('simulated apiLive block');
    };
    RouteConfig.fetchRoomInfoFromHtml = async ({ uniqueId, webClient }) => {
      assert.equal(uniqueId, 'html_fallback_user');
      assert.ok(webClient);
      return {
        user: { roomId: '987654', nickname: 'HtmlFallback', uniqueId: 'html_fallback_user' },
        liveRoom: { status: 2, title: 'HTML Live', liveRoomStats: { userCount: 77 } },
      };
    };

    room.invalidateApiCache('html_fallback_user');
    const data = await room.fetchApiLive('html_fallback_user', { forceAnon: true, noCache: true });
    assert.ok(capturedClientHeaders);
    assert.equal(capturedClientHeaders.Referer, 'https://www.tiktok.com/');
    assert.equal(capturedClientHeaders.Origin, 'https://www.tiktok.com');
    assert.ok(capturedClientHeaders['Accept-Language']);
    assert.equal(room.isLiveFromApi(data), true);
    assert.equal(data.user.roomId, '987654');
    assert.equal(data.liveRoom.title, 'HTML Live');
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealthPlatforms, { persist: false });
    RouteConfig.fetchRoomInfoFromApiLive = origApiLive;
    RouteConfig.fetchRoomInfoFromHtml = origHtml;
  }
});

test('ChatSession._bindEvents captures enriched v3 fields and new WebcastEvents without duplicates', () => {
  const session = new ChatSession('streamer');
  const fakeConn = new EventEmitter();
  fakeConn.disconnect = async () => {};
  session.conn = fakeConn;
  session._bindEvents(fakeConn);

  const sampleUser = { id: '101', displayId: 'bob_id', nickname: 'Bob' };
  const targetUser = { id: '202', displayId: 'guest_id', nickname: 'Guest' };

  fakeConn.emit(WebcastEvent.CHAT, {
    common: { msgId: 'm-123' },
    user: sampleUser,
    content: 'hi mod',
    userIdentity: { isModeratorOfAnchor: true, isSubscriberOfAnchor: true },
    atUser: targetUser,
  });
  fakeConn.emit(WebcastEvent.GIFT, {
    giftId: '5655',
    user: sampleUser,
    toUser: targetUser,
    gift: { id: '5655', name: 'Galaxy', diamondCount: 1000, type: 0, image: { urlList: ['https://p16.tiktokcdn.com/galaxy.png'] } },
    repeatCount: 1,
  });
  fakeConn.emit(WebcastEvent.ROOM_USER, {
    total: '500',
    totalUser: '1200',
    ranks: [{ user: sampleUser, score: '999', rank: '1' }],
  });
  fakeConn.emit(WebcastEvent.ROOM_PIN, {
    action: 1,
    operator: targetUser,
    method: 'pin',
    giftMessage: { user: sampleUser, gift: { name: 'Rose' }, repeatCount: 3 },
  });
  fakeConn.emit(WebcastEvent.GOAL_UPDATE, {
    goal: { description: '100 Roses', subGoals: [{ progress: 40, target: 100 }] },
    contributorDisplayId: 'bob_id',
  });
  fakeConn.emit(WebcastEvent.IM_DELETE, { deleteMsgIds: ['m-123'], deleteUserIds: ['101'] });
  fakeConn.emit(WebcastEvent.CONTROL_MESSAGE, { action: 1, tips: 'Paused' });
  fakeConn.emit(WebcastEvent.CONTROL_MESSAGE, { action: 2, tips: 'Resumed' });
  fakeConn.emit(WebcastEvent.CONTROL_MESSAGE, { action: 3 }); // must NOT emit streamControl (handled by STREAM_END)
  fakeConn.emit(WebcastEvent.LINK_MIC_BATTLE_TASK, { battleId: 'b1', taskMessageType: 1, taskUpdate: { taskProgress: 50 } });
  fakeConn.emit(WebcastEvent.LINK_MIC_BATTLE_PUNISH_FINISH, { battleId: 'b1', reason: 1 });
  fakeConn.emit(WebcastEvent.LINK_MIC_BATTLE_ITEM_CARD, { battleId: 'b1', msgType: 2 });
  fakeConn.emit(WebcastEvent.SUB_PIN_EVENT, { actionType: 1, card: { title: { defaultPattern: 'Sub Perk' } } });
  fakeConn.emit(WebcastEvent.BARRAGE, { content: { key: 'ttlive_superfan_join', defaultPattern: 'ignore me' }, user: sampleUser });
  fakeConn.emit(WebcastEvent.BARRAGE, { content: { key: 'ttlive_fan_level', defaultPattern: 'Level Up!' }, user: sampleUser });
  fakeConn.emit(WebcastEvent.RANK_TEXT, { ownerIdxBeforeUpdate: '5', ownerIdxAfterUpdate: '2' });
  fakeConn.emit(WebcastEvent.ROOM_NOTIFY, { content: 'Welcome notice' });
  fakeConn.emit(WebcastEvent.LINK_MIC_FAN_TICKET_METHOD, {
    fanTicketRoomNotice: { totalLinkMicFanTicket: '450', userFanTicketList: [{ userId: '1' }, { userId: '2' }] },
  });
  fakeConn.emit(WebcastEvent.ROOM_VERIFY, { content: 'Check room', closeRoom: false });
  fakeConn.emit(WebcastEvent.PERCEPTION, { toast: { defaultPattern: 'Warning toast' } });
  fakeConn.emit(WebcastEvent.STREAM_END, { action: 4 });

  const byType = (t) => session.events.filter((e) => e.type === t);

  assert.equal(byType('chat')[0].msgId, 'm-123');
  assert.equal(byType('chat')[0].roles.moderator, true);
  assert.equal(byType('chat')[0].roles.subscriber, true);
  assert.equal(byType('chat')[0].atUser.uniqueId, 'guest_id');
  assert.equal(byType('gift')[0].giftId, '5655');
  assert.equal(byType('gift')[0].giftImageUrl, 'https://p16.tiktokcdn.com/galaxy.png');
  assert.equal(byType('gift')[0].toUser.uniqueId, 'guest_id');
  assert.equal(session.topGifters.length, 1);
  assert.equal(session.topGifters[0].score, 999);
  assert.equal(byType('roomPin')[0].pinnedText, 'Rose x3');
  assert.equal(byType('roomPin')[0].operator.uniqueId, 'guest_id');
  assert.equal(byType('goalUpdate')[0].progress, 40);
  assert.equal(byType('goalUpdate')[0].target, 100);
  assert.deepEqual(byType('imDelete')[0].msgIds, ['m-123']);
  assert.equal(byType('streamControl').length, 2);
  assert.equal(byType('streamControl')[0].status, 'paused');
  assert.equal(byType('streamControl')[1].status, 'resumed');
  assert.equal(byType('pkTask')[0].progress, 50);
  assert.equal(byType('pkPunishEnd')[0].reason, 1);
  assert.equal(byType('pkItemCard')[0].msgType, 2);
  assert.equal(byType('subPin')[0].title, 'Sub Perk');
  assert.equal(byType('barrage').length, 1);
  assert.equal(byType('barrage')[0].text, 'Level Up!');
  assert.equal(byType('rankText')[0].after, '2');
  assert.equal(byType('roomNotice')[0].text, 'Welcome notice');
  assert.equal(byType('cohost')[0].totalFanTickets, 450);
  assert.equal(byType('moderation').length, 2);
  assert.equal(byType('streamEnd')[0].suspended, true);
});

test('ChatSession.sendMessage validates auth/key/connection and useMobile stays off when anonymous', async () => {
  const settings = require('../lib/settings');
  const stealth = require('../lib/stealth');
  const origSettings = settings.getSettings();
  const prevStealthMode = stealth.getStealthMode();
  const prevKey = process.env.EULER_API_KEY;

  try {
    settings.updateSettings({
      tiktokProcessInitialData: true,
      tiktokExtendedGiftInfo: true,
      tiktokUseMobileWs: true,
    });
    const updated = settings.getPublicSettings();
    assert.equal(updated.tiktokProcessInitialData, true);
    assert.equal(updated.tiktokExtendedGiftInfo, true);
    assert.equal(updated.tiktokUseMobileWs, true);

    stealth.setStealthMode(true, { persist: false });
    const anonOpts = new ChatSession('streamer')._buildConnectOpts({ forceAnon: true });
    assert.equal(anonOpts.processInitialData, true);
    assert.equal(anonOpts.enableExtendedGiftInfo, true);
    assert.equal(anonOpts.useMobile, undefined);

    const s = new ChatSession('streamer');
    await assert.rejects(() => s.sendMessage('hello'), { code: 'NOT_CONNECTED' });

    s.state = 'connected';
    s.conn = { sendMessage: async () => ({ ok: true }) };
    s.usedAuth = false;
    await assert.rejects(() => s.sendMessage('hello'), { code: 'AUTH_REQUIRED' });

    s.usedAuth = true;
    delete process.env.EULER_API_KEY;
    await assert.rejects(() => s.sendMessage('hello'), { code: 'EULER_KEY_REQUIRED' });

    process.env.EULER_API_KEY = 'dummy_euler_key';
    let sentContent = null;
    s.conn = {
      sendMessage: async (content) => {
        sentContent = content;
        return { data: { msgId: '1' } };
      },
    };
    const res = await s.sendMessage('hello live');
    assert.equal(res.ok, true);
    assert.equal(sentContent, 'hello live');
  } finally {
    if (prevKey === undefined) delete process.env.EULER_API_KEY;
    else process.env.EULER_API_KEY = prevKey;
    stealth.setStealthMode(prevStealthMode, { persist: false });
    settings.updateSettings({
      tiktokProcessInitialData: origSettings.tiktokProcessInitialData,
      tiktokExtendedGiftInfo: origSettings.tiktokExtendedGiftInfo,
      tiktokUseMobileWs: origSettings.tiktokUseMobileWs,
    });
  }
});

test('room.fetchTikTokRoomGifts enforces Stealth Proxy Kill-Switch when proxy is absent', async () => {
  const stealth = require('../lib/stealth');
  const settings = require('../lib/settings');
  const origSettings = settings.getSettings();
  const prevStealthMode = stealth.getStealthMode();
  const prevRequireProxy = stealth.getStealthRequireProxy();

  try {
    settings.updateSettings({ proxyUrl: '' });
    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthRequireProxy(true, { persist: false });
    await assert.rejects(
      () => room.fetchTikTokRoomGifts('streamer', { roomId: '123456' }),
      { code: 'STEALTH_PROXY_REQUIRED' }
    );
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthRequireProxy(prevRequireProxy, { persist: false });
    settings.updateSettings({ proxyUrl: origSettings.proxyUrl || '' });
  }
});

test('ChatSession.connect saves state.roomId and falls back from mobile WS to authenticated Web WS', async () => {
  const accounts = require('../lib/accounts');
  const settings = require('../lib/settings');
  const stealth = require('../lib/stealth');
  const origGetActive = accounts.getActiveCredentials;
  const origSettings = settings.getSettings();
  const prevStealthMode = stealth.getStealthMode();
  const prevStealthPlatforms = stealth.getStealthPlatforms();

  try {
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('tiktok', false, { persist: false });
    accounts.getActiveCredentials = () => ({ sessionId: 'mobile_fallback_session_1234', ttTargetIdc: 'useast5' });
    settings.updateSettings({ tiktokUseMobileWs: true });

    const s = new ChatSession('mobile_ws_user');
    const attempts = [];
    s._createConnection = (opts) => {
      const conn = new EventEmitter();
      conn.disconnect = async () => {};
      conn.connect = async () => {
        attempts.push({ authenticateWs: !!opts.authenticateWs, useMobile: !!opts.useMobile });
        if (attempts.length === 1) {
          throw new Error('mobile endpoint failed');
        }
        return { roomId: '555666777' };
      };
      return conn;
    };

    await s.connect();
    assert.equal(s.state, 'connected');
    assert.equal(s.roomId, '555666777');
    assert.deepEqual(attempts, [
      { authenticateWs: true, useMobile: true },
      { authenticateWs: true, useMobile: false },
    ]);
    s.disconnect();
  } finally {
    stealth.setStealthMode(prevStealthMode, { persist: false });
    stealth.setStealthPlatforms(prevStealthPlatforms, { persist: false });
    accounts.getActiveCredentials = origGetActive;
    settings.updateSettings({ tiktokUseMobileWs: origSettings.tiktokUseMobileWs });
  }
});

test('WebcastDeserializeConfig.skipMessageTypes skips unused noisy types without skipping bound events', () => {
  const { WebcastDeserializeConfig } = require('tiktok-live-connector');
  assert.ok(Array.isArray(WebcastDeserializeConfig.skipMessageTypes));
  assert.ok(WebcastDeserializeConfig.skipMessageTypes.length > 0);
  const requiredActive = [
    'WebcastChatMessage',
    'WebcastGiftMessage',
    'WebcastGoalUpdateMessage',
    'WebcastImDeleteMessage',
    'WebcastControlMessage',
    'WebcastBarrageMessage',
    'WebcastRoomPinMessage',
    'WebcastRoomUserSeqMessage',
  ];
  for (const name of requiredActive) {
    assert.equal(WebcastDeserializeConfig.skipMessageTypes.includes(name), false, `${name} must not be skipped`);
  }
});

test('ChatSession.getAvailableGifts falls back to observed live gifts when catalog requires Euler Business plan', async () => {
  const { WebcastHttpClient } = require('tiktok-live-connector');
  const origWebcastGet = WebcastHttpClient.prototype.getJsonObjectFromWebcastApi;
  const origSignedGifts = RouteConfig.fetchRoomGifts;
  const prevKey = process.env.EULER_API_KEY;

  try {
    delete process.env.EULER_API_KEY;
    WebcastHttpClient.prototype.getJsonObjectFromWebcastApi = async () => {
      throw new Error('unsigned gift/list blocked');
    };
    RouteConfig.fetchRoomGifts = async () => {
      throw new Error('should not call signed RouteConfig without EULER_API_KEY');
    };

    const s = new ChatSession('gift_fallback_user');
    s.roomId = '444555666';
    s.push('gift', {
      user: { uniqueId: 'donor', nickname: 'Donor' },
      giftId: '5655',
      giftName: 'Rose',
      diamondCount: 1,
      repeatCount: 2,
      giftType: 1,
      giftImageUrl: 'https://p16.tiktokcdn.com/rose.png',
    });

    const res = await s.getAvailableGifts();
    assert.equal(res.source, 'live');
    assert.equal(res.requiresBusinessPlan, true);
    assert.equal(res.gifts.length, 1);
    assert.equal(res.gifts[0].name, 'Rose');
    assert.equal(res.gifts[0].diamondCount, 1);
  } finally {
    if (prevKey === undefined) delete process.env.EULER_API_KEY;
    else process.env.EULER_API_KEY = prevKey;
    WebcastHttpClient.prototype.getJsonObjectFromWebcastApi = origWebcastGet;
    RouteConfig.fetchRoomGifts = origSignedGifts;
  }
});

test('room.fetchTikTokRoomGifts parses unsigned gift/list pages without Euler signing', async () => {
  const { WebcastHttpClient } = require('tiktok-live-connector');
  const origWebcastGet = WebcastHttpClient.prototype.getJsonObjectFromWebcastApi;

  try {
    let seenSignFlag = null;
    WebcastHttpClient.prototype.getJsonObjectFromWebcastApi = async (path, params, signRequest) => {
      seenSignFlag = signRequest;
      assert.equal(path, 'gift/list/');
      assert.equal(params.room_id, '888999000');
      return {
        data: {
          pages: [
            { gifts: [{ id: 101, name: 'TikTok', diamond_count: 1, type: 1 }] },
            { gifts: [{ id: 202, name: 'Lion', diamond_count: 29999, type: 0 }] },
          ],
        },
      };
    };

    const gifts = await room.fetchTikTokRoomGifts('unsigned_gift_user', { roomId: '888999000', forceAnon: true });
    assert.equal(seenSignFlag, false);
    assert.equal(gifts.length, 2);
    assert.equal(gifts[0].name, 'TikTok');
    assert.equal(gifts[1].diamondCount, 29999);
  } finally {
    WebcastHttpClient.prototype.getJsonObjectFromWebcastApi = origWebcastGet;
  }
});

test('utils.buildSubtitlesFromEvents produces valid VTT and SRT from caption events', () => {
  const { buildSubtitlesFromEvents } = require('../lib/utils');
  const base = 1_700_000_000_000;
  const events = [
    { type: 'caption', ts: base + 1000, text: 'partial ignored', definite: false },
    { type: 'caption', ts: base + 2000, text: 'hello --> world\nline2', durationMs: 2500, definite: true },
    { type: 'caption', ts: base + 2500, text: 'hello --> world\nline2', durationMs: 2500, definite: true }, // rapid duplicate
    { type: 'caption', ts: base + 6000, text: 'second line', durationMs: 2000, definite: true },
  ];

  const vtt = buildSubtitlesFromEvents(events, base, 'vtt');
  assert.equal(vtt.count, 2);
  assert.match(vtt.content, /^WEBVTT\n\n/);
  assert.match(vtt.content, /00:00:02\.000 --> 00:00:04\.500\nhello -> world line2/);
  assert.match(vtt.content, /00:00:06\.000 --> 00:00:08\.000\nsecond line/);

  const srt = buildSubtitlesFromEvents(events, base, 'srt');
  assert.equal(srt.count, 2);
  assert.match(srt.content, /^1\n00:00:02,000 --> 00:00:04,500\nhello -> world line2/);
  assert.match(srt.content, /\n2\n00:00:06,000 --> 00:00:08,000\nsecond line/);

  const empty = buildSubtitlesFromEvents([{ type: 'chat', ts: base, comment: 'hi' }], base, 'vtt');
  assert.equal(empty.count, 0);
  assert.equal(empty.content, '');
});

test('notifications.formatMessage, settings alert options, and ChatSession alert triggers work cleanly', async () => {
  const notifications = require('../lib/notifications');
  const settings = require('../lib/settings');
  const origSettings = settings.getSettings();
  const origFetch = global.fetch;

  try {
    const pkMsg = notifications.formatMessage('pk_started', { platform: 'tiktok', username: 'host', opponents: ['A', 'B'] });
    assert.match(pkMsg.title, /PK Battle started: @host/);
    assert.equal(pkMsg.body, 'A vs B');

    const giftMsg = notifications.formatMessage('big_gift', { platform: 'tiktok', username: 'host', sender: 'Whale', giftName: 'Universe', repeatCount: 2, totalDiamonds: 89998 });
    assert.match(giftMsg.title, /Big gift in @host/);
    assert.match(giftMsg.body, /89,998 diamonds/);

    const suspMsg = notifications.formatMessage('stream_suspended', { platform: 'tiktok', username: 'host' });
    assert.match(suspMsg.title, /Stream suspended: @host/);

    settings.updateSettings({
      notifyOnPkStart: true,
      notifyOnStreamSuspended: true,
      notifyBigGiftDiamonds: 500,
      discordWebhookUrl: 'https://discord.com/api/webhooks/123456789/dummy_webhook_token_abc',
    });
    const pub = settings.getPublicSettings();
    assert.equal(pub.notifyOnPkStart, true);
    assert.equal(pub.notifyOnStreamSuspended, true);
    assert.equal(pub.notifyBigGiftDiamonds, 500);

    const postedTitles = [];
    global.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      postedTitles.push(body.embeds?.[0]?.title || '');
      return { ok: true, status: 204, body: { cancel: async () => {} } };
    };

    const s = new ChatSession('alert_streamer');
    const fakeConn = new EventEmitter();
    fakeConn.disconnect = async () => {};
    s.conn = fakeConn;
    s._bindEvents(fakeConn);

    fakeConn.emit(WebcastEvent.LINK_MIC_BATTLE, {
      battleId: 'b1',
      anchorsInfo: [{ value: { user: { displayId: 'h1', nickName: 'H1' } } }],
    });
    fakeConn.emit(WebcastEvent.GIFT, {
      user: { displayId: 'small', nickname: 'Small' },
      gift: { name: 'Rose', diamondCount: 1, type: 0 },
      repeatCount: 5,
    });
    fakeConn.emit(WebcastEvent.GIFT, {
      user: { displayId: 'whale', nickname: 'Whale' },
      gift: { name: 'Lion', diamondCount: 500, type: 0 },
      repeatCount: 2,
    });
    fakeConn.emit(WebcastEvent.STREAM_END, { action: 4 });

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(postedTitles.length, 3);
    assert.match(postedTitles[0], /PK Battle started: @alert_streamer/);
    assert.match(postedTitles[1], /Big gift in @alert_streamer/);
    assert.match(postedTitles[2], /Stream suspended: @alert_streamer/);
  } finally {
    global.fetch = origFetch;
    settings.updateSettings({
      notifyOnPkStart: origSettings.notifyOnPkStart,
      notifyOnStreamSuspended: origSettings.notifyOnStreamSuspended,
      notifyBigGiftDiamonds: origSettings.notifyBigGiftDiamonds,
      discordWebhookUrl: origSettings.discordWebhookUrl || '',
    });
  }
});
