#!/usr/bin/env node
// scripts/install-ytdlp.js — Download and SHA-256-verify the official standalone yt-dlp binary into bin/.

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { finished } = require('stream/promises');

const ROOT_DIR = path.resolve(__dirname, '..');
const BIN_DIR = path.join(ROOT_DIR, 'bin');
const FETCH_METADATA_TIMEOUT_MS = 20_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 45_000;

const RELEASE_CHANNELS = {
  stable: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest',
  nightly: 'https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest',
};

function normalizeChannel(raw) {
  const c = String(raw || 'stable').trim().toLowerCase();
  if (c !== 'stable' && c !== 'nightly') {
    throw new Error(`Invalid yt-dlp channel "${raw}" (allowed: stable, nightly)`);
  }
  return c;
}

function getTargetAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') {
    return {
      assetName: arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe',
      destName: 'yt-dlp.exe',
      isWindows: true,
    };
  }
  if (platform === 'darwin') {
    return {
      assetName: 'yt-dlp_macos',
      destName: 'yt-dlp',
      isWindows: false,
    };
  }
  return {
    assetName: arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux',
    destName: 'yt-dlp',
    isWindows: false,
  };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function parseSha256Sums(text, assetName) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(trimmed);
    if (m && m[2].trim() === assetName) {
      return m[1].toLowerCase();
    }
  }
  return null;
}

function verifyBinaryVersion(binPath) {
  return execFileSync(binPath, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim();
}

async function installYtDlp({ channel = 'stable', force = false } = {}) {
  const normChannel = normalizeChannel(channel);
  const releaseUrl = RELEASE_CHANNELS[normChannel];
  const target = getTargetAsset();
  const destPath = path.join(BIN_DIR, target.destName);

  if (!force && fs.existsSync(destPath)) {
    const version = verifyBinaryVersion(destPath);
    return {
      path: destPath,
      version,
      channel: normChannel,
      tag: version,
      alreadyInstalled: true,
    };
  }

  console.log(`[setup:ytdlp] Fetching ${normChannel} yt-dlp release metadata (${target.assetName})...`);
  const releaseRes = await fetch(releaseUrl, {
    headers: {
      'User-Agent': 'live-stream-recorder',
      Accept: 'application/vnd.github+json',
    },
    signal: AbortSignal.timeout(FETCH_METADATA_TIMEOUT_MS),
  });
  if (!releaseRes.ok) {
    throw new Error(`GitHub API HTTP ${releaseRes.status} fetching ${releaseUrl}`);
  }
  const release = await releaseRes.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const binAsset = assets.find((a) => a && a.name === target.assetName);
  const sumsAsset = assets.find((a) => a && a.name === 'SHA2-256SUMS');

  if (!binAsset || !binAsset.browser_download_url) {
    throw new Error(`Release asset "${target.assetName}" not found in ${release.tag_name || normChannel}`);
  }
  if (!sumsAsset || !sumsAsset.browser_download_url) {
    throw new Error(`Release asset "SHA2-256SUMS" not found in ${release.tag_name || normChannel}`);
  }

  const sumsRes = await fetch(sumsAsset.browser_download_url, {
    headers: { 'User-Agent': 'live-stream-recorder' },
    signal: AbortSignal.timeout(FETCH_METADATA_TIMEOUT_MS),
  });
  if (!sumsRes.ok) {
    throw new Error(`HTTP ${sumsRes.status} downloading SHA2-256SUMS`);
  }
  const expectedSha = parseSha256Sums(await sumsRes.text(), target.assetName);
  if (!expectedSha) {
    throw new Error(`SHA-256 checksum for "${target.assetName}" not found in SHA2-256SUMS`);
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const tmpPath = path.join(BIN_DIR, `${target.destName}.tmp-${process.pid}-${Date.now()}`);

  console.log(`[setup:ytdlp] Downloading ${normChannel} ${release.tag_name || 'latest'} (${target.assetName})...`);
  const downloadAbort = new AbortController();
  let idleTimer = null;
  const resetDownloadTimer = (reason = 'Download stalled (timed out waiting for data)') => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      downloadAbort.abort(new Error(reason));
    }, DOWNLOAD_IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  };
  try {
    resetDownloadTimer(`Timed out connecting to download ${target.assetName}`);
    const binRes = await fetch(binAsset.browser_download_url, {
      headers: { 'User-Agent': 'live-stream-recorder' },
      signal: downloadAbort.signal,
    });
    if (!binRes.ok || !binRes.body) {
      throw new Error(`HTTP ${binRes.status} downloading ${binAsset.browser_download_url}`);
    }
    resetDownloadTimer();
    const out = fs.createWriteStream(tmpPath);
    const bodyStream = Readable.fromWeb(binRes.body);
    bodyStream.on('data', () => resetDownloadTimer());
    await finished(bodyStream.pipe(out));
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }

    const actualSha = sha256File(tmpPath);
    if (actualSha !== expectedSha) {
      throw new Error(`SHA-256 mismatch for ${target.assetName}: expected ${expectedSha}, got ${actualSha}`);
    }

    if (fs.existsSync(destPath)) {
      fs.rmSync(destPath, { force: true });
    }
    fs.renameSync(tmpPath, destPath);
    if (!target.isWindows) {
      fs.chmodSync(destPath, 0o755);
    }
  } catch (err) {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }

  const version = verifyBinaryVersion(destPath);
  console.log(`[setup:ytdlp] Installed yt-dlp ${version} (${normChannel}) to ${destPath} (SHA-256 verified)`);
  return {
    path: destPath,
    version,
    channel: normChannel,
    tag: release.tag_name || version,
    alreadyInstalled: false,
  };
}

function parseCliArgs(argv) {
  let force = false;
  let channel = 'stable';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') {
      force = true;
    } else if (arg === '--channel') {
      channel = argv[++i] || '';
    } else if (arg.startsWith('--channel=')) {
      channel = arg.slice('--channel='.length);
    }
  }
  return { force, channel };
}

if (require.main === module) {
  const { force, channel } = parseCliArgs(process.argv.slice(2));
  installYtDlp({ channel, force })
    .then((res) => {
      if (res.alreadyInstalled) {
        console.log(`[setup:ytdlp] Already installed at ${res.path} (version ${res.version}). Use --force to reinstall.`);
      }
    })
    .catch((err) => {
      console.error(`[setup:ytdlp] ERROR: ${err && err.message ? err.message : err}`);
      process.exit(1);
    });
}

module.exports = {
  installYtDlp,
  normalizeChannel,
  getTargetAsset,
  parseSha256Sums,
};
