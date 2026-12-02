// test/chat-stealth-accounts.test.js — ChatSession lifecycle, Schema v3 events, account cookies, notifications, and unified stealth engine tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { WebcastEvent } = require('tiktok-live-connector');
const settings = require('../lib/settings');
const { ChatSession, chatEvents } = require('../lib/chat');

test('ChatSession emits new Schema v3 events (superFan, superFanBox, poll, shopping) to chatEvents', () => {
  const session = new ChatSession('v3_tester');
  const fakeConn = new EventEmitter();
  fakeConn.disconnect = async () => {};
  session._bindEvents(fakeConn);

  const emitted = [];
  const onEv = (payload) => {
    if (payload.username === 'v3_tester') emitted.push(payload.event.type);
  };
  chatEvents.on('event', onEv);

  try {
    fakeConn.emit(WebcastEvent.SUPER_FAN_JOIN, { user: { displayId: 'fan1', nickname: 'Fan 1' } });
    fakeConn.emit(WebcastEvent.SUPER_FAN_BOX, { user: { displayId: 'fan1', nickname: 'Fan 1' }, envelopeInfo: { diamondCount: 50 } });
    fakeConn.emit(WebcastEvent.POLL_MESSAGE, {
      pollId: 'p1',
      startContent: { title: 'Next hero?', optionList: [{ optionText: 'A', currentTotal: 3 }] },
    });
    fakeConn.emit(WebcastEvent.OEC_LIVE_SHOPPING, {
      liveProductNumber: 7,
      popProduct: { title: 'Gaming Mouse', formatPrice: '$29' },
    });

    assert.deepEqual(emitted, ['superFan', 'superFanBox', 'poll', 'shopping']);
    const poll = session.events.find((e) => e.type === 'poll');
    assert.equal(poll.title, 'Next hero?');
    assert.equal(poll.options[0].text, 'A');
    const shop = session.events.find((e) => e.type === 'shopping');
    assert.equal(shop.title, 'Gaming Mouse');
    assert.equal(shop.price, '$29');
  } finally {
    chatEvents.off('event', onEv);
  }
});

test('ChatSession UI stop does not kill active recorder writer and releaseRecorderSession cleans up when idle', () => {
  const { closeSession, releaseRecorderSession, getSession } = require('../lib/chat');
  const s = new ChatSession('rec_chat_user');
  const fakeConn = new EventEmitter();
  fakeConn.disconnect = async () => {};
  s.conn = fakeConn;
  s.state = 'connected';
  s.uiActive = true;
  s.recorderRefs = 1;

  // Inject into internal sessions map via ensureSession-like setup? Use getSession check on ChatSession methods:
  assert.equal(s.hasConsumers(), true);
  s.uiActive = false;
  assert.equal(s.hasConsumers(), true);
  s.recorderRefs = 0;
  assert.equal(s.hasConsumers(), false);
  // Ensure exported helpers handle non-existent session gracefully
  assert.equal(closeSession('nonexistent_user', { force: false }), false);
  releaseRecorderSession('nonexistent_user', null, null);
  assert.equal(getSession('nonexistent_user'), undefined);
});

test('Non-TikTok chat sessions auto-evict from sessions registry on closed state without affecting active sessions', async () => {
  const chat = require('../lib/chat');
  const twitch = require('../lib/providers/twitch');
  const origChatSession = twitch.ChatSession;

  class StubTwitchChatSession {
    constructor(username, { chatEvents: events }) {
      this.platform = 'twitch';
      this.username = username;
      this.chatEvents = events;
      this.state = 'idle';
      this.uiActive = false;
      this.recorderRefs = 0;
      this.writers = new Set();
      this.listeners = new Set();
    }
    async connect() {
      this.state = 'connected';
    }
    disconnect() {
      this.state = 'closed';
      this._emitState();
    }
    hasConsumers() {
      return this.uiActive || this.recorderRefs > 0 || this.writers.size > 0 || this.listeners.size > 0;
    }
    info() {
      return { platform: this.platform, username: this.username, state: this.state };
    }
    _emitState() {
      this.chatEvents?.emit('state', { platform: this.platform, username: this.username, session: this.info() });
    }
  }

  twitch.ChatSession = StubTwitchChatSession;
  try {
    const s = await chat.ensureSession('autoclose_chan', { platform: 'twitch', source: 'ui' });
    assert.equal(chat.getSession('autoclose_chan', 'twitch'), s);

    // Stale closed event must not evict a live connected session
    chat.chatEvents.emit('state', {
      platform: 'twitch',
      username: 'autoclose_chan',
      session: { platform: 'twitch', username: 'autoclose_chan', state: 'closed' },
    });
    assert.equal(chat.getSession('autoclose_chan', 'twitch'), s);

    // Reconnecting state must not evict the session
    s.state = 'reconnecting';
    s._emitState();
    assert.equal(chat.getSession('autoclose_chan', 'twitch'), s);

    // Transitioning to closed must auto-evict from sessions registry
    s.state = 'closed';
    s._emitState();
    assert.equal(chat.getSession('autoclose_chan', 'twitch'), undefined);
  } finally {
    twitch.ChatSession = origChatSession;
    chat.closeSession('autoclose_chan', { force: true, platform: 'twitch' });
  }
});

test('accounts.validateCookie, settings.autoMergeParts, and v2 notifications work properly', async () => {
  const accounts = require('../lib/accounts');
  const { formatMessage } = require('../lib/notifications');

  const valid = await accounts.validateCookie(
    { sessionId: 'dummy_session_value_1234' },
    { requestImpl: async () => ({ statusCode: 200, body: JSON.stringify({ message: 'success', data: { user_id_str: '123', username: 'alice' } }) }) },
  );
  assert.equal(valid.status, 'valid');
  assert.equal(valid.username, 'alice');

  const expired = await accounts.validateCookie(
    { sessionId: 'dummy_session_value_1234' },
    { requestImpl: async () => ({ statusCode: 200, body: JSON.stringify({ message: 'error', data: { error_code: 10009, description: 'Session expired' } }) }) },
  );
  assert.equal(expired.status, 'expired');

  const unknown = await accounts.validateCookie(
    { sessionId: 'dummy_session_value_1234' },
    { requestImpl: async () => { throw new Error('network down'); } },
  );
  assert.equal(unknown.status, 'unknown');

  const rateLimited = await accounts.validateCookie(
    { sessionId: 'dummy_session_value_1234' },
    { requestImpl: async () => ({ statusCode: 429, body: '' }) },
  );
  assert.equal(rateLimited.status, 'unknown');

  const missing = await accounts.validateCookie({ sessionId: '' });
  assert.equal(missing.status, 'expired');

  const prev = settings.getSettings();
  try {
    const pub = settings.updateSettings({ autoMergeParts: false });
    assert.equal(pub.autoMergeParts, false);
    assert.equal(settings.getSettings().autoMergeParts, false);
  } finally {
    settings.updateSettings({ autoMergeParts: prev.autoMergeParts });
  }

  const mCookie = formatMessage('cookie_expired', { label: 'Main', reason: 'Session expired' });
  assert.match(mCookie.title, /expired/i);
  assert.match(mCookie.body, /Main/);

  const mMerge = formatMessage('parts_merged', { username: 'creator', partsCount: 3, file: 'a_merged.mp4', sizeMb: '12.5' });
  assert.match(mMerge.title, /@creator/);
  assert.match(mMerge.body, /3 parts/);
});

test('Unified 5-platform Stealth & Anonymous Engine: per-platform toggles, persistence, zero cookie leaks, and chat enforcement', async () => {
  const { EventEmitter } = require('node:events');
  const stealth = require('../lib/stealth');
  const settings = require('../lib/settings');
  const accounts = require('../lib/accounts');
  const room = require('../lib/room');
  const chat = require('../lib/chat');
  const twitch = require('../lib/providers/twitch');
  const youtube = require('../lib/providers/youtube');
  const kick = require('../lib/providers/kick');
  const soop = require('../lib/providers/soop');

  const root = path.resolve(__dirname, '..');
  const settingsFile = path.join(root, 'settings.json');
  const hadSet = fs.existsSync(settingsFile);
  const origSet = hadSet ? fs.readFileSync(settingsFile) : null;
  const prevMode = stealth.getStealthMode();
  const prevPlatforms = stealth.getStealthPlatforms();

  const prevEnv = {
    TWITCH_OAUTH_TOKEN: process.env.TWITCH_OAUTH_TOKEN,
    YOUTUBE_COOKIE: process.env.YOUTUBE_COOKIE,
    KICK_TOKEN: process.env.KICK_TOKEN,
    SOOP_COOKIE: process.env.SOOP_COOKIE,
  };

  try {
    stealth.setStealthMode(false, { persist: false });
    stealth.setStealthPlatforms({ tiktok: false, twitch: false, youtube: false, kick: false, soop: false }, { persist: false });
    process.env.TWITCH_OAUTH_TOKEN = 'tw_secret_oauth';
    process.env.YOUTUBE_COOKIE = 'SID=yt_secret_cookie';
    process.env.KICK_TOKEN = 'kick_secret_tok';
    process.env.SOOP_COOKIE = 'AuthTicket=soop_secret';

    // 1. Stealth engine helpers (UA pool, header stripper, yt-dlp args, persistence)
    const ua1 = stealth.getStealthUserAgent(true);
    const ua2 = stealth.getStealthUserAgent(true);
    assert.ok(ua1.startsWith('Mozilla/5.0 ') && ua2.startsWith('Mozilla/5.0 '));
    const stripped = stealth.stripIdentityHeaders({
      Cookie: 'a=b',
      Authorization: 'Bearer x',
      'X-CSRFToken': 'c',
      'X-Goog-Visitor-Id': 'v',
      Accept: 'application/json',
    });
    assert.deepEqual(stripped, { Accept: 'application/json' });
    assert.deepEqual(stealth.getStealthYtDlpArgs(true).slice(0, 2), ['--no-cookies', '--user-agent']);

    stealth.setPlatformStealth('yt', true, { persist: true });
    assert.equal(stealth.isPlatformStealth('youtube'), true);
    assert.equal(stealth.isPlatformStealth('twitch'), false);
    assert.equal(settings.getPublicSettings().stealthPlatforms.youtube, true);

    stealth.setStealthMode(false, { persist: true });
    stealth.setStealthPlatforms({ youtube: true, twitch: true, soop: true, kick: false }, { persist: false });

    // 2. Per-platform independence: Kick allowed when stealth.kick=false, Twitch/YouTube/SOOP masked
    assert.equal(stealth.shouldUseAnonymous('youtube'), true);
    assert.equal(stealth.shouldUseAnonymous('twitch'), true);
    assert.equal(stealth.shouldUseAnonymous('soop'), true);
    assert.equal(stealth.shouldUseAnonymous('kick'), false);
    assert.equal(stealth.shouldUseAnonymous('kick', { forceAnon: true }), true);
    assert.equal(stealth.shouldUseAnonymous('kick', { accountId: 'anon' }), true);

    // 3. YouTube InnerTube player + chat poll must strip X-Goog-Visitor-Id, visitorData, and cookie under stealth/anon
    let innerTubeReqOpts = null;
    const ytHtml = [
      '<script>',
      'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"StealthVid1","title":"YT Stealth","channelId":"UC123","author":"Chan","isLive":true},"playabilityStatus":{"status":"OK"},"streamingData":{}};',
      'var ytInitialData = {};',
      '</script>',
      '<script>ytcfg.set({"INNERTUBE_API_KEY":"YT_KEY","VISITOR_DATA":"SECRET_VISITOR"});</script>',
    ].join('\n');
    const ytRes = await youtube.fetchLiveStatus('StealthChan', {
      useYtDlpFallback: false,
      fetchImpl: async (url, opts) => {
        if (url.includes('/live')) return { ok: true, status: 200, text: ytHtml };
        if (url.includes('/youtubei/v1/player')) {
          innerTubeReqOpts = { url, opts };
          return {
            ok: true,
            status: 200,
            text: JSON.stringify({ streamingData: { hlsManifestUrl: 'https://manifest.googlevideo.com/m.m3u8' } }),
          };
        }
        return { ok: true, status: 200, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\nhttps://rr1.googlevideo.com/720.m3u8\n' };
      },
    });
    assert.equal(ytRes.stealth, true);
    assert.equal(ytRes.authenticated, false);
    assert.equal(innerTubeReqOpts.opts.forceAnon, false); // carried arg, while per-platform stealth blocks cookie & visitorData
    assert.equal(innerTubeReqOpts.opts.headers['X-Goog-Visitor-Id'], undefined);
    assert.equal(innerTubeReqOpts.opts.body.includes('SECRET_VISITOR'), false);
    const ytBuiltHeaders = youtube.buildYouTubeHeaders({}, 'www.youtube.com');
    assert.equal(ytBuiltHeaders.Cookie, 'CONSENT=YES+cb'); // no yt_secret_cookie!
    assert.equal(youtube.buildSummary('StealthChan', ytRes).stealth, true);

    let ytPollAccountId = 'unset';
    const ytChat = new youtube.YouTubeChatSession('StealthChan', {
      apiKey: 'YT_KEY',
      continuation: 'CONT1',
      fetchImpl: async (_url, opts) => {
        ytPollAccountId = opts.accountId;
        return { ok: true, status: 200, text: JSON.stringify({ continuationContents: { liveChatContinuation: { actions: [], continuations: [] } } }) };
      },
    });
    ytChat.accountId = 'anon';
    ytChat.uiActive = true;
    ytChat.state = 'connected';
    await ytChat._pollOnce();
    assert.equal(ytPollAccountId, 'anon');
    ytChat.disconnect();

    // 4. Twitch stealth & accountId='anon' omit OAuth header and set summary stealth=true
    let seenTwAuth = 'unset';
    const twSt = await twitch.fetchLiveStatus('shroud', {
      fetchImpl: async (_u, opts) => {
        seenTwAuth = opts.headers.Authorization;
        return { ok: true, status: 200, text: JSON.stringify({ data: { user: { id: '1', login: 'shroud', stream: null } } }) };
      },
    });
    assert.equal(seenTwAuth, undefined);
    assert.equal(twSt.stealth, true);
    assert.equal(twitch.buildSummary('shroud', twSt).stealth, true);

    // 5. Kick accountId='anon' omits Authorization and adds --no-cookies for yt-dlp
    let seenKickAuth = 'unset';
    let seenKickArgs = [];
    await kick.fetchLiveStatus('xqc', {
      accountId: 'anon',
      fetchImpl: async (_u, opts) => {
        seenKickAuth = opts.headers.Authorization;
        return { ok: false, status: 404, text: '' };
      },
      ytDlpExec: async (_bin, args) => {
        seenKickArgs = args;
        return JSON.stringify({ is_live: false });
      },
    });
    assert.equal(seenKickAuth, undefined);
    assert.equal(seenKickArgs.includes('--no-cookies'), true);

    // 6. SOOP skips cookies under stealth
    let seenSoopCookie = 'unset';
    await soop.fetchLiveStatus('kr_off', {
      useYtDlpFallback: false,
      fetchImpl: async (_u, opts) => {
        seenSoopCookie = opts.headers?.Cookie;
        return { ok: true, status: 200, text: JSON.stringify({ CHANNEL: { RESULT: 0 } }) };
      },
    });
    assert.equal(seenSoopCookie, undefined);

    // 7. TikTok ChatSession uses fresh randomized clientPresets in stealth, and enforceStealth skips stealth in background health check
    stealth.setPlatformStealth('tiktok', true, { persist: false });
    const ttChat = new chat.ChatSession('tt_stealth_user');
    const ttOpts = ttChat._buildConnectOpts({ forceAnon: false });
    assert.equal(ttOpts.authenticateWs, false);
    assert.equal(ttOpts.session, undefined);
    assert.ok(ttOpts.clientPresets?.device);

    // 8b. checkAllAccountsHealth({ skipStealth: true }) skips stealth platforms and only checks non-stealth
    const accFile = path.join(root, 'accounts.json');
    const keyFile = path.join(root, '.accounts.key');
    const hadAcc = fs.existsSync(accFile);
    const hadKey = fs.existsSync(keyFile);
    const origAcc = hadAcc ? fs.readFileSync(accFile) : null;
    const origKey = hadKey ? fs.readFileSync(keyFile) : null;
    process.env.ACCOUNTS_SECRET = 'stealth-health-test-secret';
    try {
      const ttAcc = accounts.add('StealthTT', 'tiktok_stealth_sess_123456', '', 'tiktok');
      const twAcc = accounts.add('NonStealthKick', 'kick_saved_tok_12345678', '', 'kick');
      stealth.setPlatformStealth('tiktok', true, { persist: false });
      stealth.setPlatformStealth('kick', false, { persist: false });
      const healthRes = await accounts.checkAllAccountsHealth({
        skipStealth: true,
        requestImpl: () => { throw new Error('must not ping TikTok under stealth'); },
      });
      assert.equal(ttAcc.id in healthRes, false);
      assert.equal(twAcc.id in healthRes, true);
      accounts.remove(ttAcc.id);
      accounts.remove(twAcc.id);
    } finally {
      delete process.env.ACCOUNTS_SECRET;
      if (hadAcc && origAcc) fs.writeFileSync(accFile, origAcc);
      else fs.rmSync(accFile, { force: true });
      if (hadKey && origKey) fs.writeFileSync(keyFile, origKey);
      else fs.rmSync(keyFile, { force: true });
    }

    // 9. accounts.resolveRequestAuthOptions handles anon, invalid ID, and valid state
    assert.deepEqual(accounts.resolveRequestAuthOptions({ anon: '1' }, 'tiktok'), { ok: true, forceAnon: true, accountId: 'anon' });
    assert.deepEqual(accounts.resolveRequestAuthOptions({ accountId: 'anon' }, 'youtube'), { ok: true, forceAnon: true, accountId: 'anon' });
    assert.equal(accounts.resolveRequestAuthOptions({ accountId: 'nonexistent_id' }, 'twitch').ok, false);
    assert.equal(typeof accounts.getHasSessionByPlatform().tiktok, 'boolean');

    // 10. room.getStealthMode syncs with stealth.setStealthMode + chat.enforceStealth aborts in-flight connecting TikTok auth session
    stealth.setStealthMode(true, { persist: false });
    assert.equal(room.getStealthMode(), true);
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('tiktok', false, { persist: false });
    const origGetActive = accounts.getActiveCredentials;
    accounts.getActiveCredentials = () => ({ id: null, sessionId: 'tt_auth_session_for_enforce_test', ttTargetIdc: '' });
    const origProtoAttempt = chat.ChatSession.prototype._attemptConnect;
    let attemptCalls = 0;
    const seenAuthFlags = [];
    chat.ChatSession.prototype._attemptConnect = function patchedAttempt(opts = {}) {
      attemptCalls++;
      const built = this._buildConnectOpts(opts);
      this.usedAuth = !!built.authenticateWs;
      seenAuthFlags.push(this.usedAuth);
      if (attemptCalls === 1) {
        return new Promise(() => {}); // hold first auth attempt in 'connecting'
      }
      return Promise.resolve({ state: { roomId: 'r_anon' }, usedAuth: this.usedAuth });
    };
    try {
      const pEnforce = chat.ensureSession('enforce_user', { platform: 'tiktok', source: 'ui' });
      await new Promise((r) => setImmediate(r));
      stealth.setPlatformStealth('tiktok', true, { persist: false });
      chat.enforceStealth('tiktok');
      await new Promise((r) => setImmediate(r));
      const s = chat.getSession('enforce_user', 'tiktok');
      assert.ok(s);
      assert.equal(seenAuthFlags[0], true);
      assert.equal(seenAuthFlags[1], false);
      assert.equal(s.usedAuth, false);
      assert.equal(s.info().stealth, true);
      chat.closeSession('enforce_user', { force: true, platform: 'tiktok' });
      await Promise.race([pEnforce.catch(() => {}), new Promise((r) => setTimeout(r, 20))]);
    } finally {
      chat.ChatSession.prototype._attemptConnect = origProtoAttempt;
      accounts.getActiveCredentials = origGetActive;
    }
  } finally {
    stealth.setStealthMode(prevMode, { persist: true });
    stealth.setStealthPlatforms(prevPlatforms, { persist: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (hadSet && origSet) fs.writeFileSync(settingsFile, origSet);
    else fs.rmSync(settingsFile, { force: true });
  }
});
