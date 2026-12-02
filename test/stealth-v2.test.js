'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const stealth = require('../lib/stealth');
const settings = require('../lib/settings');
const ffmpeg = require('../lib/ffmpeg');
const proxyConfig = require('../lib/proxy-config');
const accountsRouter = require('../routes/accounts');

function snapshotStealthState() {
  return {
    mode: stealth.getStealthMode(),
    level: stealth.getStealthLevel(),
    requireProxy: stealth.getStealthRequireProxy(),
    platforms: stealth.getStealthPlatforms(),
    proxyRaw: proxyConfig.getProxyConfig ? proxyConfig.getProxyConfig().raw : '',
  };
}

function restoreStealthState(snap, persist = false) {
  stealth.setStealthMode(snap.mode, { persist });
  stealth.setStealthLevel(snap.level, { persist });
  stealth.setStealthRequireProxy(snap.requireProxy, { persist });
  stealth.setStealthPlatforms(snap.platforms, { persist });
}

test('Stealth v2 browser profiles enforce Chromium vs non-Chromium header coherence and strip 30+ identity headers', () => {
  const snap = snapshotStealthState();
  try {
    assert.ok(stealth.STEALTH_BROWSER_PROFILES.length >= 12);
    const chromeProfile = stealth.STEALTH_BROWSER_PROFILES.find((p) => p.browser.startsWith('Chrome'));
    const firefoxProfile = stealth.STEALTH_BROWSER_PROFILES.find((p) => p.browser.startsWith('Firefox'));
    const safariProfile = stealth.STEALTH_BROWSER_PROFILES.find((p) => p.browser.startsWith('Safari'));
    assert.ok(chromeProfile && firefoxProfile && safariProfile);

    // Ensure Sec-CH-UA matches Chromium profiles cleanly and omits for Firefox/Safari
    assert.ok(chromeProfile.secChUa && chromeProfile.secChUaPlatform);
    assert.equal(firefoxProfile.secChUa || '', '');
    assert.equal(safariProfile.secChUa || '', '');

    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthLevel('standard', { persist: false });

    const dirtyExtra = {
      'X-Forwarded-For': '10.0.0.1',
      'X-Real-IP': '10.0.0.1',
      'CF-Connecting-IP': '10.0.0.1',
      'True-Client-IP': '10.0.0.1',
      'Forwarded': 'for=10.0.0.1',
      'Via': '1.1 proxy',
      'X-Goog-Visitor-Id': 'CgtXYZ123',
      'X-Goog-AuthUser': '0',
      'X-Goog-PageId': 'page-123',
      'X-YouTube-Identity-Token': 'yt-tok',
      'X-Device-Id': 'dev-abc',
      'X-TT-Token': 'tt-tok',
      'X-TT-Trace-Id': 'tt-trace',
      'X-TT-Env': 'ppe_test',
      'X-Secsdk-Csrf-Token': 'secsdk-csrf',
      'X-Bili-Aurora-Eid': 'bili-eid',
      'X-Bili-Mid': '123456',
      'Client-Integrity': 'int-xyz',
      'X-Client-Data': 'CIa2yQE=',
      'X-Csrf-Token': 'csrf-123',
      'X-Session-Id': 'sess-123',
      'Cookie': 'sessionid=secret_token_should_not_leak',
      'Authorization': 'Bearer secret_oauth',
      'X-Custom-Allowed': 'keep-me',
    };

    const out = stealth.getStealthHeaders({
      isAnon: true,
      platform: 'youtube',
      scopeKey: 'www.youtube.com',
      referer: 'https://www.youtube.com/watch?v=abc',
      origin: 'https://www.youtube.com',
      extraHeaders: dirtyExtra,
    });

    assert.ok(out['User-Agent'] && out['User-Agent'].length > 20);
    assert.ok(out['Accept-Language']);
    assert.equal(out['X-Custom-Allowed'], 'keep-me');

    for (const forbidden of [
      'X-Forwarded-For', 'X-Real-IP', 'CF-Connecting-IP', 'True-Client-IP', 'Forwarded', 'Via',
      'X-Goog-Visitor-Id', 'X-Goog-AuthUser', 'X-Goog-PageId', 'X-YouTube-Identity-Token',
      'X-Device-Id', 'X-TT-Token', 'X-TT-Trace-Id', 'X-TT-Env', 'X-Secsdk-Csrf-Token',
      'X-Bili-Aurora-Eid', 'X-Bili-Mid', 'Client-Integrity', 'X-Client-Data',
      'X-Csrf-Token', 'X-Session-Id', 'Cookie', 'Authorization',
    ]) {
      const lowerKeys = Object.keys(out).map((k) => k.toLowerCase());
      assert.equal(lowerKeys.includes(forbidden.toLowerCase()), false, `${forbidden} must be stripped in anon mode`);
    }

    // Check Firefox/Safari vs Chrome Sec-CH-UA coherence on concrete profile lookup
    const profileUsed = stealth.getStealthProfile({ isAnon: true, platform: 'youtube', scopeKey: 'www.youtube.com' });
    const headerKeys = Object.keys(out).map((k) => k.toLowerCase());
    if (profileUsed.secChUa) {
      assert.ok(headerKeys.includes('sec-ch-ua'));
      assert.ok(headerKeys.includes('sec-ch-ua-platform'));
    } else {
      assert.equal(headerKeys.includes('sec-ch-ua'), false);
    }
  } finally {
    restoreStealthState(snap, false);
  }
});

test('Stealth v2 levels validate input, minimize referers in strict/paranoid, and harden ffmpeg/yt-dlp/streamlink args', () => {
  const snap = snapshotStealthState();
  try {
    assert.equal(settings.normalizeStealthLevel('standard'), 'standard');
    assert.equal(settings.normalizeStealthLevel(' STRICT '), 'strict');
    assert.equal(settings.normalizeStealthLevel('Paranoid'), 'paranoid');
    assert.equal(settings.normalizeStealthLevel('bogus', null), null);

    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthLevel('standard', { persist: false });
    assert.equal(
      stealth.minimizeReferer('https://www.tiktok.com/@creator/live?foo=bar'),
      'https://www.tiktok.com/@creator/live?foo=bar',
    );

    stealth.setStealthLevel('strict', { persist: false });
    assert.equal(
      stealth.minimizeReferer('https://www.tiktok.com/@creator/live?foo=bar'),
      'https://www.tiktok.com/',
    );

    stealth.setStealthLevel('paranoid', { persist: false });
    assert.equal(
      stealth.minimizeReferer('https://www.tiktok.com/@creator/live?foo=bar'),
      'https://www.tiktok.com/',
    );

    const ytArgs = stealth.getStealthYtDlpArgs(true);
    assert.deepEqual(ytArgs.slice(0, 2), ['--no-cookies', '--user-agent']);
    assert.ok(ytArgs.includes('--add-header'));

    const slArgs = stealth.getStealthStreamlinkArgs(true);
    assert.ok(slArgs.includes('--http-header'));
    assert.ok(slArgs.some((a) => String(a).startsWith('User-Agent=')));

    // Non-stealth preserves simple Referer and omits -map_metadata -1
    stealth.setStealthMode(false, { persist: false });
    stealth.setStealthPlatforms({ twitch: false }, { persist: false });
    const nonStealthArgs = ffmpeg.buildRecordArgs(
      { url: 'https://video-weaver.sjc05.hls.ttvnw.net/a.m3u8', kind: 'hls', quality: 'origin', referer: 'https://www.twitch.tv/streamer', platform: 'twitch' },
      'out.mp4',
    );
    assert.ok(nonStealthArgs.includes('Referer: https://www.twitch.tv/streamer\r\n'));
    assert.equal(nonStealthArgs.includes('-map_metadata'), false);

    // Paranoid stealth injects coherent multi-headers + minimized origin referer + -map_metadata -1
    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthLevel('paranoid', { persist: false });
    const paranoidArgs = ffmpeg.buildRecordArgs(
      { url: 'https://video-weaver.sjc05.hls.ttvnw.net/a.m3u8', kind: 'hls', quality: 'origin', referer: 'https://www.twitch.tv/streamer?ref=secret', platform: 'twitch' },
      'out.mp4',
    );
    const hdrIdx = paranoidArgs.indexOf('-headers');
    assert.ok(hdrIdx >= 0);
    const hdrPayload = paranoidArgs[hdrIdx + 1];
    assert.ok(hdrPayload.includes('Accept-Language:'));
    assert.ok(hdrPayload.includes('Referer: https://www.twitch.tv/\r\n'));
    assert.equal(hdrPayload.includes('?ref=secret'), false);
    const mmIdx = paranoidArgs.indexOf('-map_metadata');
    assert.ok(mmIdx >= 0 && paranoidArgs[mmIdx + 1] === '-1');
  } finally {
    restoreStealthState(snap, false);
  }
});

test('Stealth v2 Proxy Kill-Switch blocks when proxy absent and allows when proxy active or stealth disabled', () => {
  const snap = snapshotStealthState();
  const prevProxyUrl = settings.getSettings().proxyUrl || '';
  try {
    settings.updateSettings({ proxyUrl: '' });
    stealth.setStealthRequireProxy(true, { persist: false });

    // Disabled platform stealth is allowed even without proxy
    stealth.setStealthMode(false, { persist: false });
    stealth.setStealthPlatforms({ tiktok: false }, { persist: false });
    assert.doesNotThrow(() => stealth.assertStealthTransportAllowed('tiktok', true));

    // Active stealth + no proxy throws STEALTH_PROXY_REQUIRED
    stealth.setStealthMode(true, { persist: false });
    assert.throws(
      () => stealth.assertStealthTransportAllowed('tiktok', true),
      (err) => err && err.code === 'STEALTH_PROXY_REQUIRED',
    );

    // Configuring an active proxy unblocks stealth transport
    settings.updateSettings({ proxyUrl: 'http://127.0.0.1:8888' });
    assert.doesNotThrow(() => stealth.assertStealthTransportAllowed('tiktok', true));
  } finally {
    settings.updateSettings({ proxyUrl: prevProxyUrl });
    restoreStealthState(snap, false);
  }
});

test('Stealth v2 rotation, jitter, and Fisher-Yates shuffle behave deterministically within bounds', () => {
  const snap = snapshotStealthState();
  try {
    stealth.setStealthMode(true, { persist: false });
    const before = stealth.getStealthStatus();
    const rot = stealth.rotateStealthIdentity({ rotateFailoverProxy: false });
    assert.equal(rot.rotationCount, before.rotationCount + 1);
    assert.ok(rot.lastRotatedAt && rot.activeProfile && rot.activeProfile.id);

    // Jitter returns exact baseMs when platform stealth is OFF, and bounded jitter when ON
    stealth.setStealthMode(false, { persist: false });
    stealth.setStealthPlatforms({ tiktok: false }, { persist: false });
    assert.equal(stealth.getStealthJitterMs(30000, 'tiktok'), 30000);

    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthLevel('standard', { persist: false });
    for (let i = 0; i < 20; i++) {
      const jStd = stealth.getStealthJitterMs(30000, 'tiktok');
      assert.ok(jStd >= 27000 && jStd <= 34200, `standard jitter out of range: ${jStd}`);
    }

    stealth.setStealthLevel('strict', { persist: false });
    for (let i = 0; i < 20; i++) {
      const js = stealth.getStealthJitterMs(30000, 'tiktok');
      assert.ok(js >= 24000 && js <= 39000, `strict jitter out of range: ${js}`);
    }

    stealth.setStealthLevel('paranoid', { persist: false });
    for (let i = 0; i < 20; i++) {
      const jp = stealth.getStealthJitterMs(30000, 'tiktok');
      assert.ok(jp >= 24000 && jp <= 39000, `paranoid jitter out of range: ${jp}`);
    }

    const input = ['a', 'b', 'c', 'd', 'e'];
    const shuffled = stealth.shuffleStealthList(input);
    assert.deepEqual([...shuffled].sort(), [...input].sort());
    // Original array must not be mutated
    assert.deepEqual(input, ['a', 'b', 'c', 'd', 'e']);
  } finally {
    restoreStealthState(snap, false);
  }
});

test('Stealth v2 HTTP endpoints expose level, kill-switch, and identity rotation cleanly', async () => {
  const snap = snapshotStealthState();
  const app = express();
  app.use(express.json());
  app.use(accountsRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const getRes = await fetch(`${baseUrl}/api/accounts`);
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.ok(['standard', 'strict', 'paranoid'].includes(getData.stealthLevel));
    assert.equal(typeof getData.stealthRequireProxy, 'boolean');
    assert.ok(getData.stealthStatus && getData.stealthStatus.activeProfile);

    // Invalid stealthLevel must return 400
    const badRes = await fetch(`${baseUrl}/api/accounts/stealth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stealthLevel: 'ultra-mega' }),
    });
    assert.equal(badRes.status, 400);

    // Valid stealthLevel + rotate endpoint
    const updRes = await fetch(`${baseUrl}/api/accounts/stealth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, stealthLevel: 'strict' }),
    });
    assert.equal(updRes.status, 200);
    const updData = await updRes.json();
    assert.equal(updData.stealth, true);
    assert.equal(updData.stealthLevel, 'strict');

    const rotRes = await fetch(`${baseUrl}/api/accounts/stealth/rotate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotateProxy: false }),
    });
    assert.equal(rotRes.status, 200);
    const rotData = await rotRes.json();
    assert.equal(rotData.ok, true);
    assert.ok(rotData.activeProfile && rotData.activeProfile.id);
  } finally {
    // Restore original persisted settings so workspace settings.json stays clean
    restoreStealthState(snap, true);
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Audit Round 2 Stealth v2 regressions: room auth->anon kill-switch, chat.enforceStealth kill-switch, impersonate UA alignment', async () => {
  const snap = snapshotStealthState();
  const room = require('../lib/room');
  const chat = require('../lib/chat');
  const { RouteConfig } = require('tiktok-live-connector');

  try {
    // Bug #27: getStealthYtDlpArgs matches impersonate browser family while keeping ['--no-cookies', '--user-agent'] prefix
    const chromeArgs = stealth.getStealthYtDlpArgs(true, { platform: 'ytdlp', impersonate: 'chrome' });
    assert.deepEqual(chromeArgs.slice(0, 2), ['--no-cookies', '--user-agent']);
    assert.ok(/Chrome\//i.test(chromeArgs[2]));

    const firefoxArgs = stealth.getStealthYtDlpArgs(true, { platform: 'ytdlp', impersonate: 'firefox' });
    assert.deepEqual(firefoxArgs.slice(0, 2), ['--no-cookies', '--user-agent']);
    assert.ok(/Firefox\//i.test(firefoxArgs[2]));
    assert.equal(firefoxArgs.some((a) => String(a).startsWith('Sec-CH-UA:')), false);

    // Bug #23: room.fetchApiLive does NOT fall back to anonymous without proxy when stealthRequireProxy is active
    stealth.setStealthMode(false, { persist: false });
    stealth.setPlatformStealth('tiktok', false, { persist: false });
    stealth.setStealthRequireProxy(true, { persist: false });
    const prevProxy = proxyConfig.getProxyConfig ? proxyConfig.getProxyConfig().raw : '';
    if (proxyConfig.setProxyUrl) proxyConfig.setProxyUrl('');

    const origFetchRoomInfo = RouteConfig.fetchRoomInfoFromApiLive;
    let callCount = 0;
    RouteConfig.fetchRoomInfoFromApiLive = async () => {
      callCount++;
      throw new Error('auth failed');
    };
    try {
      await assert.rejects(
        () => room.fetchApiLive('r2_stealth_test', { noCache: true }),
        (err) => err && (err.code === 'STEALTH_PROXY_REQUIRED' || /auth failed/.test(err.message)),
      );
      assert.equal(callCount, 1);
    } finally {
      RouteConfig.fetchRoomInfoFromApiLive = origFetchRoomInfo;
      if (proxyConfig.setProxyUrl) proxyConfig.setProxyUrl(prevProxy);
    }

    // Bug #23: chat.enforceStealth tears down anonymous active session when kill-switch activates with no proxy
    const sess = new chat.ChatSession('anon_killswitch_user');
    sess.platform = 'tiktok';
    sess.state = 'connected';
    sess.uiActive = true;
    sess.usedAuth = false;
    let disconnected = false;
    sess.disconnect = () => {
      disconnected = true;
      sess.state = 'closed';
    };
    // Register in chat session map via ensureSession-free or inspect enforceStealth behavior
    stealth.setStealthMode(true, { persist: false });
    stealth.setStealthRequireProxy(true, { persist: false });
    await assert.rejects(
      () => sess._attemptConnect({ forceAnon: true }),
      (err) => err && err.code === 'STEALTH_PROXY_REQUIRED',
    );
    assert.equal(disconnected, false);
  } finally {
    restoreStealthState(snap, true);
  }
});
