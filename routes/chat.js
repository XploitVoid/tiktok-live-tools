// routes/chat.js — /api/chat/* endpoints.

const { Router } = require('express');
const accounts = require('../lib/accounts');
const stealth = require('../lib/stealth');
const { parseChannelInput } = require('../lib/providers');
const { safeError } = require('../lib/utils');
const chat = require('../lib/chat');
const room = require('../lib/room');

const router = Router();

function buildDashboardData() {
  const sessions = chat.listSessions();
  const connected = sessions.filter((s) => s.state === 'connected');
  let totalViewers = 0;
  let totalEvents = 0;
  const streams = [];

  for (const s of connected) {
    const platform = s.platform || 'tiktok';
    totalViewers += s.viewerCount || 0;
    totalEvents += s.eventCount || 0;
    const session = chat.getSession(s.username, platform);
    const recentEvents = session ? session.snapshot(Math.max(0, session.nextId - 50)) : [];
    let recentDiamonds = 0;
    for (const ev of recentEvents) {
      if (ev.type === 'gift') recentDiamonds += (Number(ev.diamondCount) || 0) * (Number(ev.repeatCount) || 1);
    }

    streams.push({
      platform,
      username: s.username,
      viewerCount: s.viewerCount || 0,
      eventCount: s.eventCount,
      startedAt: s.startedAt,
      recentDiamonds,
      health: s.health || null,
    });
  }

  const allEvents = [];
  for (const s of connected) {
    const platform = s.platform || 'tiktok';
    const session = chat.getSession(s.username, platform);
    if (!session) continue;
    const events = session.snapshot(Math.max(0, session.nextId - 30));
    for (const ev of events) {
      allEvents.push({ ...ev, _platform: platform, _username: s.username });
    }
  }
  allEvents.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const unifiedFeed = allEvents.slice(-100);

  return {
    totalStreams: connected.length,
    totalViewers,
    totalEvents,
    streams: streams.sort((a, b) => (b.viewerCount || 0) - (a.viewerCount || 0)),
    unifiedFeed,
  };
}

router.post('/api/chat/start', async (req, res) => {
  const { platform, username } = parseChannelInput(req.body?.username, req.body?.platform || 'tiktok');
  if (!chat.isChatSupported(platform)) {
    return res.status(400).json({ error: `Live chat is not yet supported for ${platform}` });
  }
  if (!username) return res.status(400).json({ error: 'missing username' });
  const auth = accounts.resolveRequestAuthOptions(
    { accountId: req.body?.accountId, anon: req.body?.anon, forceAnon: req.body?.forceAnon },
    platform,
  );
  if (!auth.ok) return res.status(400).json({ error: auth.error });
  try {
    stealth.assertStealthTransportAllowed(platform, { accountId: auth.accountId, forceAnon: auth.forceAnon });
    const s = await chat.ensureSession(username, {
      platform,
      source: 'ui',
      accountId: auth.forceAnon ? 'anon' : auth.accountId,
    });
    res.json(s.info());
  } catch (e) {
    res.status(e?.code === 'STEALTH_PROXY_REQUIRED' ? 403 : 500).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.post('/api/chat/stop', (req, res) => {
  const { platform, username } = parseChannelInput(req.body?.username, req.body?.platform || 'tiktok');
  if (!username) return res.status(400).json({ error: 'missing username' });
  const closed = chat.closeSession(username, { force: false, platform });
  res.json({ ok: true, closed, recordingActive: !closed && !!chat.getSession(username, platform) });
});

router.get('/api/chat/sessions', (_req, res) => {
  res.json(chat.listSessions());
});

router.get('/api/chat/dashboard', (_req, res) => {
  res.json(buildDashboardData());
});

router.get('/api/chat/events', (req, res) => {
  const { platform, username } = parseChannelInput(req.query.username, req.query.platform || 'tiktok');
  if (!username) return res.status(400).json({ error: 'missing username' });
  const sinceId = Number(req.query.sinceId) || 0;
  const s = chat.getSession(username, platform);
  if (!s) return res.json({ platform, state: 'idle', events: [], lastEventId: 0 });
  const info = s.info();
  res.json({
    platform,
    state: s.state,
    error: s.error,
    viewerCount: s.viewerCount,
    topGifters: s.topGifters || [],
    canSend: !!info.canSend,
    events: s.snapshot(sinceId),
    lastEventId: s.nextId - 1,
  });
});

router.post('/api/chat/send', async (req, res) => {
  const { platform, username } = parseChannelInput(req.body?.username, req.body?.platform || 'tiktok');
  if (platform !== 'tiktok') {
    return res.status(400).json({ error: 'Sending chat messages is currently supported for TikTok LIVE only' });
  }
  if (!username) return res.status(400).json({ error: 'missing username' });
  const s = chat.getSession(username, 'tiktok');
  if (!s) {
    return res.status(409).json({ error: 'Chat session is not connected', code: 'NOT_CONNECTED' });
  }
  try {
    await s.sendMessage(req.body?.content);
    res.json({ ok: true });
  } catch (e) {
    const code = e?.code;
    const status =
      (code === 'INVALID_CONTENT' || code === 'EULER_KEY_REQUIRED') ? 400 :
      code === 'AUTH_REQUIRED' ? 403 :
      code === 'EULER_PREMIUM_REQUIRED' ? 402 :
      code === 'NOT_CONNECTED' ? 409 : 500;
    res.status(status).json({ error: safeError(e), ...(code ? { code } : {}) });
  }
});

router.get('/api/chat/gifts', async (req, res) => {
  const { platform, username } = parseChannelInput(req.query.username, req.query.platform || 'tiktok');
  if (platform !== 'tiktok') {
    return res.status(400).json({ error: 'Gift list is currently supported for TikTok LIVE only' });
  }
  if (!username) return res.status(400).json({ error: 'missing username' });
  const rawRoomId = typeof req.query.roomId === 'string' ? req.query.roomId.trim() : '';
  if (rawRoomId && !/^\d{1,30}$/.test(rawRoomId)) {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  const roomId = rawRoomId || null;
  try {
    const s = chat.getSession(username, 'tiktok');
    if (s) {
      const result = await s.getAvailableGifts();
      return res.json({
        ok: true,
        username,
        gifts: result.gifts,
        source: result.source,
        requiresBusinessPlan: !!result.requiresBusinessPlan,
      });
    }
    const gifts = await room.fetchTikTokRoomGifts(username, { roomId });
    return res.json({ ok: true, username, gifts, source: 'catalog', requiresBusinessPlan: false });
  } catch (e) {
    if (e?.code === 'EULER_BUSINESS_REQUIRED' || room.isEulerBusinessError?.(e)) {
      return res.json({
        ok: true,
        username,
        gifts: [],
        source: 'unavailable',
        requiresBusinessPlan: true,
      });
    }
    const status = e?.code === 'STEALTH_PROXY_REQUIRED' ? 403 : 502;
    res.status(status).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

module.exports = router;
module.exports.buildDashboardData = buildDashboardData;
