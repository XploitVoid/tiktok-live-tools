// launcher.js — Smart cross-platform launcher for Live Stream Recorder.
// Starts the server if not already running and opens the UI in the default browser.

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { dataPath } = require('./lib/data-dir');

function resolveUrls(env = process.env) {
  const rawPort = Number(env.PORT);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 3000;
  const host = String(env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const isV6Local = host === '::' || host === '::1';
  const isLocalBind = isV6Local || host === '0.0.0.0' || host === '127.0.0.1' || host === 'localhost';
  const probeHost = isV6Local ? '::1' : (isLocalBind ? '127.0.0.1' : host);
  const formattedHost = probeHost.includes(':') && !probeHost.startsWith('[') ? `[${probeHost}]` : probeHost;
  const displayHost = isLocalBind ? 'localhost' : formattedHost;
  return {
    port,
    host,
    probeHost,
    healthUrl: `http://${formattedHost}:${port}/api/health`,
    openUrl: `http://${displayHost}:${port}`,
  };
}

async function checkHealth(healthUrl, timeoutMs = 800) {
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return false;
    }
    const data = await res.json();
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  }
}

function openBrowser(url, platform = process.platform, spawnImpl = spawn) {
  if (typeof url !== 'string' || /[\r\n\0]/.test(url)) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const safeHref = parsed.href;
  try {
    let child;
    if (platform === 'win32') {
      child = spawnImpl('rundll32.exe', ['url.dll,FileProtocolHandler', safeHref], {
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
    } else if (platform === 'darwin') {
      child = spawnImpl('open', [safeHref], {
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
    } else {
      child = spawnImpl('xdg-open', [safeHref], {
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => {
      resolve(false);
    });
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findAvailablePort(startPort, host = '127.0.0.1', maxOffset = 20) {
  const base = Number.isInteger(startPort) && startPort >= 1 ? startPort : 3000;
  const limit = Math.min(65535, base + Math.max(0, maxOffset));
  for (let p = base; p <= limit; p++) {
    if (await isPortAvailable(p, host)) {
      return p;
    }
  }
  return null;
}

async function findRunningInstance(baseEnv = process.env, { scanFallbackPorts = false, maxOffset = 20 } = {}) {
  const first = resolveUrls(baseEnv);
  if (await checkHealth(first.healthUrl, 800)) {
    return first;
  }
  if (!scanFallbackPorts) {
    return null;
  }
  const limit = Math.min(65535, first.port + Math.max(0, maxOffset));
  for (let p = first.port + 1; p <= limit; p++) {
    if (await isPortAvailable(p, first.host)) {
      continue;
    }
    const cand = resolveUrls({ ...baseEnv, PORT: String(p) });
    if (await checkHealth(cand.healthUrl, 500)) {
      return cand;
    }
  }
  return null;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function tryAcquireStartupLock(lockPath) {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  } catch {}

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        return false;
      }
      let stale = false;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const st = fs.statSync(lockPath);
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch {}
        const ageMs = Date.now() - st.mtimeMs;
        if (ageMs > 15_000 || !parsed || !isPidAlive(parsed.pid)) {
          stale = true;
        }
      } catch {
        stale = true;
      }
      if (stale && attempt === 0) {
        try { fs.unlinkSync(lockPath); } catch {}
        continue;
      }
      return false;
    }
  }
  return false;
}

function releaseStartupLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid === process.pid) {
      fs.unlinkSync(lockPath);
    }
  } catch {}
}

async function waitForStartupLockOrAcquire(lockPath, timeoutMs = 8000) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (true) {
    if (tryAcquireStartupLock(lockPath)) {
      return { acquired: true };
    }
    if (Date.now() >= deadline) {
      return { acquired: false };
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
  }
}

async function waitForHealthAndOpen(healthUrl, openUrl, { noBrowser = false, onReady = null } = {}) {
  const maxAttempts = 60;
  for (let i = 0; i < maxAttempts; i++) {
    if (await checkHealth(healthUrl, 800)) {
      if (typeof onReady === 'function') {
        try { onReady(); } catch {}
      }
      if (!noBrowser) {
        console.log(`[launcher] Opening browser: ${openUrl}`);
        openBrowser(openUrl);
      }
      return true;
    }
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 250);
      if (typeof t.unref === 'function') t.unref();
    });
  }
  if (typeof onReady === 'function') {
    try { onReady(); } catch {}
  }
  return false;
}

async function main() {
  require('dotenv').config({ path: dataPath('.env'), quiet: true });
  const explicitPort = Boolean(String(process.env.PORT || '').trim());
  const noBrowser = process.env.NO_BROWSER === '1';

  const existing = await findRunningInstance(process.env, { scanFallbackPorts: !explicitPort });
  if (existing) {
    console.log(`Live Stream Recorder is already running at ${existing.openUrl}`);
    if (!noBrowser) openBrowser(existing.openUrl);
    return;
  }

  const lockPath = dataPath('.launcher-starting.lock');
  const lock = await waitForStartupLockOrAcquire(lockPath, 8000);
  if (lock.acquired) {
    process.once('exit', () => releaseStartupLock(lockPath));
  }

  const afterLock = await findRunningInstance(process.env, { scanFallbackPorts: !explicitPort });
  if (afterLock) {
    if (lock.acquired) releaseStartupLock(lockPath);
    console.log(`Live Stream Recorder is already running at ${afterLock.openUrl}`);
    if (!noBrowser) openBrowser(afterLock.openUrl);
    return;
  }

  let { port, host, healthUrl, openUrl } = resolveUrls(process.env);
  if (!explicitPort && !(await isPortAvailable(port, host))) {
    const busyPort = port;
    const fallbackPort = await findAvailablePort(port + 1, host, 20);
    if (fallbackPort) {
      process.env.PORT = String(fallbackPort);
      ({ port, host, healthUrl, openUrl } = resolveUrls(process.env));
      console.log(`[launcher] Port ${busyPort} is busy; switching to ${openUrl}`);
    }
  }

  const releaseOnce = () => {
    if (lock.acquired) releaseStartupLock(lockPath);
  };
  const fallbackReleaseTimer = setTimeout(releaseOnce, 10_000);
  if (typeof fallbackReleaseTimer.unref === 'function') fallbackReleaseTimer.unref();

  try {
    require('./server.js');
  } catch (err) {
    clearTimeout(fallbackReleaseTimer);
    releaseOnce();
    throw err;
  }

  console.log('Keep this window open while using the app. Close this window (or press Ctrl+C) to stop.');

  waitForHealthAndOpen(healthUrl, openUrl, {
    noBrowser,
    onReady: () => {
      clearTimeout(fallbackReleaseTimer);
      releaseOnce();
    },
  }).catch(() => {
    clearTimeout(fallbackReleaseTimer);
    releaseOnce();
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[launcher] failed:', err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  resolveUrls,
  checkHealth,
  openBrowser,
  isPortAvailable,
  findAvailablePort,
  findRunningInstance,
};
