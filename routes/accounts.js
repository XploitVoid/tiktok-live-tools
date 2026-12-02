// routes/accounts.js — API routes for multi-account management.
const { Router } = require('express');
const accounts = require('../lib/accounts');
const settings = require('../lib/settings');
const stealth = require('../lib/stealth');
const proxyConfig = require('../lib/proxy-config');
const chat = require('../lib/chat');
const { invalidateAllProviderCaches } = require('../lib/providers');
const { invalidateLiveStreamsCache } = require('./watch');
const { safeError, stripControlChars } = require('../lib/utils');
const router = Router();

function buildEffectiveAnonByPlatform(hasSessionByPlatform = accounts.getHasSessionByPlatform()) {
  const out = {};
  for (const p of stealth.ALL_PLATFORMS) {
    out[p] = stealth.isPlatformStealth(p) || !hasSessionByPlatform[p];
  }
  return out;
}

function maskSession(sessionId) {
  if (!sessionId) return '';
  return sessionId.length > 4 ? `••••${sessionId.slice(-4)}` : '••••';
}

// List all saved accounts (masks sessionId for security)
router.get('/api/accounts', (_req, res) => {
  const list = accounts.getAll().map((a) => ({
    id: a.id,
    label: a.label,
    platform: a.platform || 'tiktok',
    hasSession: !!a.sessionId,
    sessionPreview: maskSession(a.sessionId),
    health: accounts.getAccountHealth(a.id),
  }));
  const active = accounts.getActive();
  const byPlatform = accounts.getActiveByPlatform();
  const hasSessionByPlatform = accounts.getHasSessionByPlatform();
  const hasAnySession = Object.values(hasSessionByPlatform).some(Boolean);
  res.json({
    accounts: list,
    active: {
      id: active.id || null,
      sessionPreview: maskSession(active.sessionId),
      hasSession: hasAnySession,
      byPlatform,
      hasSessionByPlatform,
    },
    stealth: stealth.getStealthMode(),
    stealthLevel: stealth.getStealthLevel(),
    stealthRequireProxy: stealth.getStealthRequireProxy(),
    stealthStatus: stealth.getStealthStatus(),
    stealthPlatforms: stealth.getStealthPlatforms(),
    effectiveAnonByPlatform: buildEffectiveAnonByPlatform(hasSessionByPlatform),
    hasProxy: Boolean(proxyConfig.getActiveProxyUrl()),
    proxyCount: proxyConfig.getProxyList().length,
  });
});

// Add a new account
router.post('/api/accounts', (req, res) => {
  const { label, sessionId, ttTargetIdc, platform } = req.body || {};
  const rawPlat = platform === undefined || platform === null || platform === ''
    ? 'tiktok'
    : accounts.resolveAccountPlatform(platform);
  if (!rawPlat) {
    return res.status(400).json({ error: 'unsupported account platform' });
  }
  if (rawPlat === 'tiktok') {
    if (typeof sessionId !== 'string' || sessionId.length < 16 || sessionId.length > 256) {
      return res.status(400).json({ error: 'sessionId must be a string between 16 and 256 chars' });
    }
    if (!/^[A-Za-z0-9_.-]+$/.test(sessionId)) {
      return res.status(400).json({ error: 'sessionId contains invalid characters' });
    }
    if (ttTargetIdc !== undefined && (typeof ttTargetIdc !== 'string' || ttTargetIdc.length > 64 || !/^[A-Za-z0-9_-]*$/.test(ttTargetIdc))) {
      return res.status(400).json({ error: 'ttTargetIdc invalid' });
    }
  } else {
    if (typeof sessionId !== 'string' || sessionId.trim().length < 8 || sessionId.length > 8192 || /[\x00-\x1f\x7f]/.test(sessionId)) {
      return res.status(400).json({ error: 'token/cookie must be between 8 and 8192 valid characters' });
    }
  }
  const safeLabel = stripControlChars(label, 64);
  try {
    const account = accounts.add(safeLabel, sessionId.trim(), ttTargetIdc || '', rawPlat);
    res.json({ ok: true, id: account.id, label: account.label, platform: account.platform });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// Check health of all saved accounts (must be registered before :id route)
router.post('/api/accounts/check-all', async (_req, res) => {
  try {
    const results = await accounts.checkAllAccountsHealth();
    res.json({ ok: true, results });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// Check health of a single saved account
router.post('/api/accounts/:id/check', async (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9]+$/.test(id) || id.length > 32) {
    return res.status(400).json({ error: 'invalid id' });
  }
  try {
    const health = await accounts.checkAccountHealth(id);
    if (!health) return res.status(404).json({ error: 'account not found' });
    res.json({ ok: true, id, health });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// Delete an account
router.delete('/api/accounts/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!/^[A-Za-z0-9]+$/.test(id) || id.length > 32) {
    return res.status(400).json({ error: 'invalid id' });
  }
  try {
    accounts.remove(id);
    invalidateAllProviderCaches();
    invalidateLiveStreamsCache();
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

// Switch active account
router.post('/api/accounts/switch', (req, res) => {
  try {
    const { id, platform } = req.body || {};
    if (id !== undefined && id !== null && id !== '' && (typeof id !== 'string' || !/^[A-Za-z0-9]+$/.test(id) || id.length > 32)) {
      return res.status(400).json({ error: 'invalid id' });
    }
    let normPlatform = null;
    if (platform !== undefined && platform !== null && platform !== '') {
      normPlatform = accounts.resolveAccountPlatform(platform);
      if (!normPlatform) {
        return res.status(400).json({ error: 'unsupported account platform' });
      }
    }
    const result = accounts.switchTo(id || null, normPlatform);
    invalidateAllProviderCaches();
    invalidateLiveStreamsCache();
    res.json({ ok: true, hasSession: !!result.sessionId, platform: result.platform });
  } catch (e) {
    res.status(400).json({ error: safeError(e) });
  }
});

// Toggle stealth (anonymous) mode — global, single platform, bulk platform map, level, or proxy kill-switch
router.post('/api/accounts/stealth', (req, res) => {
  const { enabled, platform, stealthPlatforms, stealthLevel, stealthRequireProxy } = req.body || {};
  let targetPlatform = null;
  let normLevel = null;
  let normPlat = null;

  if (stealthLevel !== undefined) {
    normLevel = settings.normalizeStealthLevel(stealthLevel, null);
    if (!normLevel) {
      return res.status(400).json({ error: 'invalid stealthLevel (allowed: standard, strict, paranoid)' });
    }
  }

  if (platform !== undefined && platform !== null && platform !== '') {
    normPlat = accounts.resolveAccountPlatform(platform);
    if (!normPlat) {
      return res.status(400).json({ error: 'unsupported account platform' });
    }
  } else if (stealthPlatforms !== undefined) {
    if (!stealthPlatforms || typeof stealthPlatforms !== 'object' || Array.isArray(stealthPlatforms)) {
      return res.status(400).json({ error: 'invalid stealthPlatforms map' });
    }
  }

  if (normLevel) {
    stealth.setStealthLevel(normLevel, { persist: true });
    console.log(`[accounts] stealth level set to ${normLevel}`);
  }

  if (typeof stealthRequireProxy === 'boolean') {
    stealth.setStealthRequireProxy(stealthRequireProxy, { persist: true });
    console.log(`[accounts] stealth proxy kill-switch ${stealthRequireProxy ? 'ON' : 'OFF'}`);
  }

  if (normPlat) {
    stealth.setPlatformStealth(normPlat, !!enabled, { persist: true });
    targetPlatform = normPlat;
    console.log(`[accounts] stealth mode [${normPlat}] ${enabled ? 'ON' : 'OFF'}`);
  } else if (stealthPlatforms !== undefined) {
    if (typeof enabled === 'boolean') {
      stealth.setStealthMode(enabled, { persist: true });
    }
    stealth.setStealthPlatforms(stealthPlatforms, { persist: true });
    console.log(`[accounts] updated per-platform stealth map (global=${stealth.getStealthMode() ? 'ON' : 'OFF'})`);
  } else if (typeof enabled === 'boolean') {
    stealth.setStealthMode(enabled, { persist: true });
    console.log(`[accounts] stealth mode ${enabled ? 'ON' : 'OFF'}`);
  }

  invalidateAllProviderCaches();
  invalidateLiveStreamsCache();
  try { chat.enforceStealth(targetPlatform); } catch {}
  res.json({
    ok: true,
    stealth: stealth.getStealthMode(),
    stealthLevel: stealth.getStealthLevel(),
    stealthRequireProxy: stealth.getStealthRequireProxy(),
    stealthStatus: stealth.getStealthStatus(),
    stealthPlatforms: stealth.getStealthPlatforms(),
    effectiveAnonByPlatform: buildEffectiveAnonByPlatform(),
  });
});

// Immediately rotate stealth fingerprint profile (and failover proxy if multiple are configured)
router.post('/api/accounts/stealth/rotate', (req, res) => {
  const rotateProxyFlag = req.body?.rotateProxy !== false;
  const rotated = stealth.rotateStealthIdentity({ rotateFailoverProxy: rotateProxyFlag });
  invalidateAllProviderCaches();
  invalidateLiveStreamsCache();
  try { chat.enforceStealth(); } catch {}
  console.log(`[accounts] rotated stealth identity -> ${rotated.activeProfile.id} (rotations=${rotated.rotationCount})`);
  res.json({
    ok: true,
    ...rotated,
  });
});

module.exports = router;
