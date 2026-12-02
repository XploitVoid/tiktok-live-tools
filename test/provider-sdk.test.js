const test = require('node:test');
const assert = require('node:assert/strict');

const { createProviderCache } = require('../lib/providers/shared/cache');
const { stripCrossHostAuthHeaders, createProviderHttpClient } = require('../lib/providers/shared/http');
const {
  stripCookieControlChars,
  normalizeHttpsUrl,
  pickPreferredStream,
  hasStreamUrls,
  extractStreamUrls,
} = require('../lib/providers/shared/streams');
const { parseMasterM3u8, buildBasicHlsStreams, classifyHlsVariant } = require('../lib/providers/shared/hls');
const providers = require('../lib/providers');

test('shared/cache dedups inflight requests, respects epoch on invalidate, and evicts oldest', async () => {
  const cache = createProviderCache({
    ttlMs: 5000,
    maxSize: 2,
    normalizeKey: (u) => String(u || '').trim().toLowerCase(),
  });

  let calls = 0;
  const slowFetch = () => new Promise((resolve) => {
    calls++;
    setTimeout(() => resolve({ ok: true, calls }), 25);
  });

  const [r1, r2] = await Promise.all([
    cache.getOrFetch('a:alice', slowFetch),
    cache.getOrFetch('a:alice', slowFetch),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(r1, r2);

  // Cached hit avoids refetch
  const r3 = await cache.getOrFetch('a:alice', slowFetch);
  assert.equal(calls, 1);
  assert.equal(r3.calls, 1);

  // Invalidate mid-flight must prevent stale write-back
  let resolveInflight;
  const p = cache.getOrFetch('u:bob', () => new Promise((res) => { resolveInflight = res; }));
  cache.invalidate('bob');
  resolveInflight({ stale: true });
  const staleRes = await p;
  assert.deepEqual(staleRes, { stale: true });
  assert.equal(cache.get('u:bob'), undefined);

  // Max size eviction (maxSize = 2)
  cache.invalidate();
  cache.set('u:1', 1);
  cache.set('u:2', 2);
  cache.set('u:3', 3);
  assert.equal(cache.get('u:1'), undefined);
  assert.equal(cache.get('u:2'), 2);
  assert.equal(cache.get('u:3'), 3);
});

test('shared/http strips cross-host auth headers, rejects disallowed hosts, and honors aborted AbortSignal', async () => {
  const stripped = stripCrossHostAuthHeaders({
    Authorization: 'Bearer secret',
    Cookie: 'sid=123',
    'X-Custom': 'keep',
  });
  assert.deepEqual(stripped, { 'X-Custom': 'keep' });

  const client = createProviderHttpClient({
    platform: 'testplat',
    label: 'TestPlat',
    isAllowedHost: (h) => h === 'example.com' || h.endsWith('.example.com'),
  });

  await assert.rejects(
    () => client('https://evil.org/api'),
    /disallowed testplat request host/,
  );

  await assert.rejects(
    () => client('http://example.com/api'),
    /disallowed testplat request host/,
  );

  await assert.rejects(
    () => client('https://example.com/api', { signal: AbortSignal.abort() }),
    /TestPlat request aborted/,
  );
});

test('shared/streams & shared/hls normalize URLs, pick streams, and parse master m3u8 cleanly', () => {
  assert.equal(stripCookieControlChars('  a=1;\r\nb=2  '), 'a=1;b=2');
  assert.equal(normalizeHttpsUrl('//cdn.example.com/live.m3u8'), 'https://cdn.example.com/live.m3u8');
  assert.equal(normalizeHttpsUrl('http://cdn.example.com/live.m3u8'), 'https://cdn.example.com/live.m3u8');
  assert.equal(normalizeHttpsUrl('https://user:pass@cdn.example.com/live.m3u8'), null);

  const basic = buildBasicHlsStreams('https://cdn.example.com/master.m3u8');
  assert.equal(hasStreamUrls(basic), true);
  assert.equal(pickPreferredStream(basic)?.url, 'https://cdn.example.com/master.m3u8');

  const empty = extractStreamUrls(null);
  assert.equal(hasStreamUrls(empty), false);

  const m3u8 = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60',
    '1080p60.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,FRAME-RATE=30',
    '720p.m3u8',
  ].join('\n');
  const parsed = parseMasterM3u8(m3u8, 'https://cdn.example.com/live/master.m3u8');
  assert.equal(parsed.hlsByQuality.uhd_60, 'https://cdn.example.com/live/1080p60.m3u8');
  assert.equal(parsed.hlsByQuality.hd, 'https://cdn.example.com/live/720p.m3u8');
  assert.equal(classifyHlsVariant({ height: 2160, fps: 60 }).sdkKey, 'uhd4k_60');
});

test('manifest-driven provider registry exposes listProviders, getChatSupportedPlatforms, and exact/alias routing', () => {
  const list = providers.listProviders();
  assert.equal(list.length, providers.SUPPORTED_PLATFORMS.length);
  const ytMeta = list.find((p) => p.id === 'youtube');
  assert.ok(ytMeta);
  assert.ok(ytMeta.aliases.includes('yt'));
  assert.equal(ytMeta.capabilities.chat, true);

  const chatSet = providers.getChatSupportedPlatforms();
  assert.deepEqual(
    [...chatSet].sort(),
    ['bilibili', 'chzzk', 'kick', 'soop', 'tiktok', 'twitch', 'youtube'],
  );

  // Prefix & alias routing
  assert.deepEqual(providers.parseChannelInput('yt:@LofiGirl'), { platform: 'youtube', username: 'lofigirl' });
  assert.deepEqual(providers.parseChannelInput('bili:21452505'), { platform: 'bilibili', username: '21452505' });
  assert.deepEqual(providers.parseChannelInput('czk:abc123'), { platform: 'chzzk', username: 'abc123' });
  assert.deepEqual(providers.parseChannelInput('x:elonmusk'), { platform: 'ytdlp', username: 'https://x.com/elonmusk' });

  // exactHosts vs subdomain matching for youtu.be
  assert.equal(providers.parseChannelInput('https://youtu.be/dQw4w9WgXcQ').platform, 'youtube');
  assert.equal(providers.parseChannelInput('https://fake.youtu.be/dQw4w9WgXcQ').platform, 'ytdlp');
});
