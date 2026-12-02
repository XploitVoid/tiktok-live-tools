// routes/check.js — /api/check and /api/stream endpoints.

const { Router } = require('express');
const accounts = require('../lib/accounts');
const stealth = require('../lib/stealth');
const { sanitizeYtDlpExtractorArgs } = require('../lib/settings');
const { sanitizeVideoPassword } = require('../lib/ytdlp-runtime');
const { getProvider, parseChannelInput } = require('../lib/providers');
const { safeError, registerSummaryStreamUrls } = require('../lib/utils');

const router = Router();

router.get('/api/check', async (req, res) => {
  const { platform, username } = parseChannelInput(req.query.u, req.query.platform);
  if (!username) return res.status(400).json({ error: 'missing username' });
  const auth = accounts.resolveRequestAuthOptions(
    { accountId: req.query.accountId, anon: req.query.anon, forceAnon: req.query.forceAnon },
    platform,
  );
  if (!auth.ok) return res.status(400).json({ error: auth.error });
  const videoPassword = sanitizeVideoPassword(req.get('x-video-password'));
  const extractorArgs = sanitizeYtDlpExtractorArgs(req.query.extractorArgs);
  try {
    stealth.assertStealthTransportAllowed(platform, { accountId: auth.accountId, forceAnon: auth.forceAnon });
    const provider = getProvider(platform);
    const apiData = await provider.fetchLiveStatus(username, {
      accountId: auth.accountId,
      forceAnon: auth.forceAnon,
      videoPassword,
      extractorArgs,
    });
    const summary = provider.buildSummary(username, apiData);
    registerSummaryStreamUrls(summary);
    res.json(summary);
  } catch (e) {
    res.status(e?.code === 'STEALTH_PROXY_REQUIRED' ? 403 : 500).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.get('/api/stream', async (req, res) => {
  const { platform, username } = parseChannelInput(req.query.u, req.query.platform);
  if (!username) return res.status(400).json({ error: 'missing username' });
  const auth = accounts.resolveRequestAuthOptions(
    { accountId: req.query.accountId, anon: req.query.anon, forceAnon: req.query.forceAnon },
    platform,
  );
  if (!auth.ok) return res.status(400).json({ error: auth.error });
  const videoPassword = sanitizeVideoPassword(req.get('x-video-password'));
  const extractorArgs = sanitizeYtDlpExtractorArgs(req.query.extractorArgs);
  try {
    stealth.assertStealthTransportAllowed(platform, { accountId: auth.accountId, forceAnon: auth.forceAnon });
    const provider = getProvider(platform);
    const apiData = await provider.fetchLiveStatus(username, {
      accountId: auth.accountId,
      forceAnon: auth.forceAnon,
      videoPassword,
      extractorArgs,
    });
    if (!provider.isLive(apiData)) {
      return res.status(404).json({ ...provider.buildSummary(username, apiData), error: 'not live' });
    }
    const streams = provider.extractStreamUrls(apiData);
    const summary = provider.buildSummary(username, apiData, streams);
    registerSummaryStreamUrls(summary);
    summary.streamsAvailable = provider.hasStreamUrls(streams);
    if (!summary.streamsAvailable) {
      if (platform === 'tiktok') {
        summary.streamsBlockedReason =
          'TikTok did not return stream URLs for this room (likely region/login-restricted). ' +
          'Try setting TIKTOK_SESSIONID env var with your account cookie.';
      } else {
        summary.streamsBlockedReason = `${provider.label} did not return stream URLs for this channel.`;
      }
    }
    res.json(summary);
  } catch (e) {
    res.status(e?.code === 'STEALTH_PROXY_REQUIRED' ? 403 : 500).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

module.exports = router;
