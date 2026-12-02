// routes/settings.js — /api/settings and /api/storage/* endpoints.

const { Router } = require('express');
const { DEFAULT_RECORDINGS_DIR, validateRecordingsDirPath, getPublicSettings, updateSettings } = require('../lib/settings');
const stealth = require('../lib/stealth');
const chat = require('../lib/chat');
const { testNotifications } = require('../lib/notifications');
const {
  getRecordingsDir,
  getDiskStatus,
  enforceRetention,
  invalidateDirBytesCache,
  browseStorageDir,
  createStorageSubdir,
} = require('../lib/storage');
const { getYtDlpStatus, updateYtDlpBinary } = require('../lib/ytdlp-runtime');
const { invalidateAllProviderCaches } = require('../lib/providers');
const { recorderEvents, activeFilePaths } = require('../lib/recorder');
const db = require('../lib/db');
const { invalidateRecordingsCache } = require('./record');
const { invalidateLiveStreamsCache } = require('./watch');
const room = require('../lib/room');
const { safeError } = require('../lib/utils');

const router = Router();

router.get('/api/settings', (_req, res) => {
  res.json({
    settings: getPublicSettings(),
    disk: getDiskStatus(),
  });
});

router.post('/api/settings', (req, res) => {
  try {
    const body = req.body || {};
    const prevHadProxy = getPublicSettings().hasProxy;
    const prevDir = getRecordingsDir();
    if (body.recordingsDir !== undefined) {
      const check = validateRecordingsDirPath(body.recordingsDir);
      const targetDir = check.ok ? (check.value || DEFAULT_RECORDINGS_DIR) : null;
      if (targetDir && targetDir !== prevDir && activeFilePaths().size > 0) {
        return res.status(409).json({
          error: 'Stop active recordings before changing the storage folder',
          code: 'ACTIVE_RECORDINGS',
        });
      }
    }
    const stealthChanged =
      body.stealthMode !== undefined ||
      body.stealthPlatforms !== undefined ||
      body.stealthLevel !== undefined ||
      body.stealthRequireProxy !== undefined;
    const ytdlpChanged = Object.keys(body).some((k) => k.startsWith('ytdlp'));
    const settings = updateSettings(body);
    if (stealthChanged) {
      stealth.syncFromSettings();
      try { chat.enforceStealth(); } catch {}
    }
    if (stealthChanged || ytdlpChanged || body.proxyUrl !== undefined || prevHadProxy !== settings.hasProxy) {
      invalidateAllProviderCaches();
      invalidateLiveStreamsCache();
    }
    if (getRecordingsDir() !== prevDir) {
      invalidateDirBytesCache();
      invalidateRecordingsCache();
      recorderEvents.emit('recordings');
      setImmediate(() => {
        try { db.syncAllRecordings({ force: true }); } catch {}
      });
    }
    res.json({ ok: true, settings, disk: getDiskStatus() });
  } catch (e) {
    res.status(400).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.post('/api/settings/test-webhook', async (_req, res) => {
  try {
    const results = await testNotifications();
    const failed = Object.entries(results).filter(([, r]) => !r.ok);
    const anyFail = failed.length > 0;
    const error = anyFail
      ? failed.map(([k, r]) => `${k}: ${r.error || 'failed'}`).join('; ')
      : undefined;
    res.status(anyFail ? 502 : 200).json({ ok: !anyFail, ...(error ? { error } : {}), results });
  } catch (e) {
    const status = e.code === 'NOT_CONFIGURED' ? 400 : 500;
    res.status(status).json({ error: safeError(e) });
  }
});

router.post('/api/storage/cleanup', (_req, res) => {
  try {
    const result = enforceRetention(activeFilePaths());
    if (result.deleted.length > 0) invalidateRecordingsCache();
    res.json({ ok: true, ...result, disk: getDiskStatus() });
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.get('/api/storage/browse', (req, res) => {
  try {
    const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(browseStorageDir(dirPath));
  } catch (e) {
    const status =
      e?.code === 'BAD_PATH' ? 400 :
      e?.code === 'NOT_FOUND' ? 404 :
      (e?.code === 'EACCES' || e?.code === 'EPERM') ? 403 : 500;
    res.status(status).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.post('/api/storage/mkdir', (req, res) => {
  try {
    const result = createStorageSubdir(req.body?.parentPath, req.body?.name);
    res.json(result);
  } catch (e) {
    const status =
      (e?.code === 'BAD_PATH' || e?.code === 'BAD_NAME') ? 400 :
      e?.code === 'ALREADY_EXISTS' ? 409 :
      (e?.code === 'EACCES' || e?.code === 'EPERM') ? 403 : 500;
    res.status(status).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.get('/api/settings/ytdlp', (_req, res) => {
  try {
    res.json(getYtDlpStatus());
  } catch (e) {
    res.status(500).json({ error: safeError(e) });
  }
});

router.post('/api/settings/ytdlp/update', async (req, res) => {
  try {
    const channel = req.body?.channel;
    const result = await updateYtDlpBinary({ channel });
    invalidateAllProviderCaches();
    invalidateLiveStreamsCache();
    res.json({
      ok: true,
      version: result.version,
      channel: result.channel,
      status: result.status,
    });
  } catch (e) {
    const status =
      e?.code === 'UPDATE_IN_PROGRESS' ? 409 :
      e?.code === 'INVALID_CHANNEL' ? 400 : 500;
    res.status(status).json({ error: safeError(e), ...(e?.code ? { code: e.code } : {}) });
  }
});

router.get('/api/settings/tiktok/rate-limits', async (_req, res) => {
  try {
    const data = await room.fetchEulerRateLimits();
    res.json({ ok: true, ...data });
  } catch (e) {
    res.status(502).json({ error: safeError(e) });
  }
});

module.exports = router;
