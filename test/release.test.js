const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { resolveUrls, isPortAvailable, findAvailablePort, findRunningInstance } = require('../launcher');
const { APP_ROOT, getDataDir, dataPath } = require('../lib/data-dir');
const {
  normalizeVersion,
  normalizeNodeVersion,
  parseArgs,
  getTargetName,
  isUnixExecutablePath,
  assertNoSecretsInDir,
  pruneFfprobeStatic,
  generateChecksumsAndSource,
  createUnixTarGz,
  findCscPath,
  compilePortableStub,
  packPortableExe,
  TARGETS,
  stageAndVerifyYtDlpBinary,
} = require('../scripts/package-release');
const {
  extractChangelogSection,
  buildReleaseNotes,
  classifyAsset,
} = require('../scripts/extract-release-notes');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-release-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('launcher.resolveUrls handles default, wildcard, LAN host, and invalid port', () => {
  const def = resolveUrls({});
  assert.equal(def.port, 3000);
  assert.equal(def.probeHost, '127.0.0.1');
  assert.equal(def.healthUrl, 'http://127.0.0.1:3000/api/health');
  assert.equal(def.openUrl, 'http://localhost:3000');

  const wildcard = resolveUrls({ PORT: '4567', HOST: '0.0.0.0' });
  assert.equal(wildcard.port, 4567);
  assert.equal(wildcard.probeHost, '127.0.0.1');
  assert.equal(wildcard.healthUrl, 'http://127.0.0.1:4567/api/health');
  assert.equal(wildcard.openUrl, 'http://localhost:4567');

  const lan = resolveUrls({ PORT: '8080', HOST: '192.168.1.50' });
  assert.equal(lan.probeHost, '192.168.1.50');
  assert.equal(lan.healthUrl, 'http://192.168.1.50:8080/api/health');
  assert.equal(lan.openUrl, 'http://192.168.1.50:8080');

  const invalid = resolveUrls({ PORT: 'not-a-port' });
  assert.equal(invalid.port, 3000);

  const outOfRange = resolveUrls({ PORT: '70000' });
  assert.equal(outOfRange.port, 3000);
});

test('package-release.normalizeVersion and getTargetName normalize inputs', () => {
  assert.equal(normalizeVersion('v1.5.0'), '1.5.0');
  assert.equal(normalizeVersion('1.4.3-rc.1'), '1.4.3-rc.1');
  assert.throws(() => normalizeVersion(''), /Invalid version/);
  assert.throws(() => normalizeVersion('1.0.0;rm -rf'), /Invalid version/);

  assert.equal(getTargetName('win32', 'x64'), 'windows-x64');
  assert.equal(getTargetName('linux', 'x64'), 'linux-x64');
  assert.equal(getTargetName('darwin', 'arm64'), 'macos-arm64');
  assert.equal(getTargetName('darwin', 'x64'), 'macos-x64');
});

test('package-release.assertNoSecretsInDir passes clean dir and rejects forbidden files', () => {
  withTempDir((dir) => {
    fs.mkdirSync(path.join(dir, 'app', 'node_modules', 'dummy'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app', '.env.example'), 'PORT=3000\n');
    fs.writeFileSync(path.join(dir, 'app', 'server.js'), '// ok\n');
    // node_modules should be skipped cleanly
    fs.writeFileSync(path.join(dir, 'app', 'node_modules', 'dummy', 'test.key'), 'ignored');
    assert.doesNotThrow(() => assertNoSecretsInDir(dir));

    for (const badName of ['.env', '.env.production', 'accounts.json', '.accounts.key', 'watchlist.json', 'settings.json', 'custom.key']) {
      const badPath = path.join(dir, 'app', badName);
      fs.writeFileSync(badPath, 'secret');
      assert.throws(() => assertNoSecretsInDir(dir), /Forbidden secret/);
      fs.unlinkSync(badPath);
    }
  });
});

test('package-release.pruneFfprobeStatic removes non-target platforms and architectures', () => {
  withTempDir((dir) => {
    const nm = path.join(dir, 'node_modules');
    const targets = [
      ['win32', 'x64', 'ffprobe.exe'],
      ['win32', 'ia32', 'ffprobe.exe'],
      ['linux', 'x64', 'ffprobe'],
      ['darwin', 'arm64', 'ffprobe'],
    ];
    for (const [plat, arch, bin] of targets) {
      const p = path.join(nm, 'ffprobe-static', 'bin', plat, arch);
      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, bin), Buffer.alloc(1024, 1));
    }

    const res = pruneFfprobeStatic(nm, 'win32', 'x64');
    assert.equal(res.savedBytes, 3072);
    assert.equal(fs.existsSync(path.join(nm, 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe')), true);
    assert.equal(fs.existsSync(path.join(nm, 'ffprobe-static', 'bin', 'win32', 'ia32')), false);
    assert.equal(fs.existsSync(path.join(nm, 'ffprobe-static', 'bin', 'linux')), false);
    assert.equal(fs.existsSync(path.join(nm, 'ffprobe-static', 'bin', 'darwin')), false);
  });
});

test('package-release.generateChecksumsAndSource writes sorted SHA256SUMS.txt and SOURCE.txt', () => {
  withTempDir((dir) => {
    const bPath = path.join(dir, 'b-app.zip');
    const aPath = path.join(dir, 'a-app-setup.exe');
    fs.writeFileSync(bPath, 'zip-content');
    fs.writeFileSync(aPath, 'exe-content');
    fs.writeFileSync(path.join(dir, 'ignore.txt'), 'not-an-asset');

    const res = generateChecksumsAndSource(dir, { version: 'v1.5.0', commitSha: 'abc1234' });
    assert.deepEqual(res.files, ['a-app-setup.exe', 'b-app.zip']);

    const sums = fs.readFileSync(res.checksumsPath, 'utf8').trim().split('\n');
    assert.equal(sums.length, 2);

    const hashA = crypto.createHash('sha256').update('exe-content').digest('hex');
    const hashB = crypto.createHash('sha256').update('zip-content').digest('hex');
    assert.equal(sums[0], `${hashA}  a-app-setup.exe`);
    assert.equal(sums[1], `${hashB}  b-app.zip`);

    const sourceText = fs.readFileSync(res.sourcePath, 'utf8');
    assert.match(sourceText, /^Repository: https:\/\/github\.com\/XploitVoid\/live-stream-recorder$/m);
    assert.match(sourceText, /^Version: v1\.5\.0$/m);
    assert.match(sourceText, /^Commit: abc1234$/m);
    assert.match(sourceText, /^Built-At: \d{4}-\d{2}-\d{2}T/m);
  });
});

test('extract-release-notes parses exact version, falls back to Unreleased, and builds Markdown', () => {
  const sampleChangelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '### Added',
    '- New release pipeline',
    '',
    '## [1.4.2]',
    '',
    '### Fixed',
    '- DEVICE_BLOCKED fallback',
  ].join('\n');

  const exact = extractChangelogSection(sampleChangelog, 'v1.4.2');
  assert.match(exact, /DEVICE_BLOCKED fallback/);
  assert.doesNotMatch(exact, /New release pipeline/);

  const fallback = extractChangelogSection(sampleChangelog, '9.9.9');
  assert.match(fallback, /New release pipeline/);

  const empty = extractChangelogSection('', '1.0.0');
  assert.match(empty, /See the commit log/);

  const notes = buildReleaseNotes({
    version: '1.5.0',
    changelogBody: fallback,
    assets: [
      { name: 'tiktok-live-recorder-v1.5.0-windows-x64-setup.exe', size: 70 * 1024 * 1024 },
      { name: 'tiktok-live-recorder-v1.5.0-linux-x64.tar.gz', size: 60 * 1024 * 1024 },
      { name: 'SHA256SUMS.txt', size: 200 },
    ],
  });

  assert.match(notes, /### Added/);
  assert.match(notes, /New release pipeline/);
  assert.doesNotMatch(notes, /# TikTok LIVE Recorder/);
  assert.doesNotMatch(notes, /## Downloads/);
  assert.doesNotMatch(notes, /## Quick Start/);
  assert.doesNotMatch(notes, /## Verify Checksums/);
});

test('package-release.createUnixTarGz preserves 0755 executable bits and writes PAX headers for long paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-tar-test-'));
  try {
    const bundle = 'bundle-v1.5.0';
    const base = path.join(dir, bundle);
    fs.mkdirSync(path.join(base, 'runtime', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(base, 'app', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(base, 'app', 'node_modules', 'ffmpeg-static'), { recursive: true });
    fs.mkdirSync(path.join(base, 'app', 'node_modules', 'ffprobe-static', 'bin', 'linux', 'x64'), { recursive: true });
    const longSubDir = path.join(base, 'app', 'a'.repeat(50), 'b'.repeat(50));
    fs.mkdirSync(longSubDir, { recursive: true });

    fs.writeFileSync(path.join(base, 'start.sh'), '#!/usr/bin/env bash\necho ok\n');
    fs.writeFileSync(path.join(base, 'Start TikTok LIVE Recorder.command'), '#!/usr/bin/env bash\necho ok\n');
    fs.writeFileSync(path.join(base, 'runtime', 'bin', 'node'), 'fake-node');
    fs.writeFileSync(path.join(base, 'app', 'bin', 'yt-dlp'), 'fake-ytdlp');
    fs.writeFileSync(path.join(base, 'app', 'node_modules', 'ffmpeg-static', 'ffmpeg'), 'fake-ff');
    fs.writeFileSync(path.join(base, 'app', 'node_modules', 'ffprobe-static', 'bin', 'linux', 'x64', 'ffprobe'), 'fake-fp');
    fs.writeFileSync(path.join(base, 'app', 'server.js'), '// server');
    fs.writeFileSync(path.join(longSubDir, 'long-file-name.txt'), 'long-path-content');

    const outTar = path.join(dir, 'out.tar.gz');
    await createUnixTarGz(dir, bundle, outTar, isUnixExecutablePath);
    assert.equal(fs.existsSync(outTar), true);

    const tarCmd = process.platform === 'win32' ? 'tar.exe' : 'tar';
    const listRes = spawnSync(tarCmd, ['-tvzf', outTar], { encoding: 'utf8' });
    assert.equal(listRes.status, 0, listRes.stderr);

    const lines = listRes.stdout.split(/\r?\n/);
    const findLine = (needle) => lines.find((l) => l.includes(needle));

    for (const execRel of [
      'start.sh',
      'Start TikTok LIVE Recorder.command',
      'runtime/bin/node',
      'app/bin/yt-dlp',
      'app/node_modules/ffmpeg-static/ffmpeg',
      'app/node_modules/ffprobe-static/bin/linux/x64/ffprobe',
    ]) {
      const line = findLine(execRel);
      assert.ok(line, `Missing entry in tar: ${execRel}`);
      assert.match(line, /^-rwxr-xr-x/, `Expected 0755 for ${execRel}, got: ${line}`);
    }

    const serverLine = findLine('app/server.js');
    assert.ok(serverLine);
    assert.match(serverLine, /^-rw-r--r--/, `Expected 0644 for server.js, got: ${serverLine}`);

    const longLine = findLine('long-file-name.txt');
    assert.ok(longLine, 'Long PAX path entry missing from tar listing');
    assert.match(longLine, /a{50}\/b{50}\/long-file-name\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('package-release Phase 5 regressions: node version validation, strict parseArgs, secret extensions, and escaping symlinks', async () => {
  assert.equal(normalizeNodeVersion('local'), 'local');
  assert.equal(normalizeNodeVersion('v22.23.5'), 'v22.23.5');
  assert.equal(normalizeNodeVersion('22.23.5'), 'v22.23.5');
  assert.throws(() => normalizeNodeVersion('../evil'), /Invalid --node-version/i);
  assert.throws(() => normalizeNodeVersion('v22/foo'), /Invalid --node-version/i);

  assert.throws(() => parseArgs(['--version']), /Missing value for --version/i);
  assert.throws(() => parseArgs(['--node-version']), /Missing value for --node-version/i);
  assert.throws(() => parseArgs(['--node-version', '../bad']), /Invalid --node-version/i);
  assert.equal(parseArgs(['--node-version', '22.23.5']).nodeVersion, 'v22.23.5');

  for (const secretName of ['temp.tmp', 'cert.pem', 'bundle.p12', 'win.pfx']) {
    withTempDir((dir) => {
      fs.writeFileSync(path.join(dir, secretName), 'secret');
      assert.throws(() => assertNoSecretsInDir(dir), /Forbidden secret/);
    });
  }

  // Symlink containment check in createUnixTarGz (skip on Windows EPERM)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-tar-sym-'));
  try {
    const bundle = 'bundle-v1.6.0';
    const base = path.join(dir, bundle);
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(dir, 'outside-secret.txt'), 'secret');
    let symCreated = false;
    try {
      fs.symlinkSync('../outside-secret.txt', path.join(base, 'escape-link.txt'));
      symCreated = true;
    } catch (e) {
      if (e?.code !== 'EPERM' && e?.code !== 'EACCES') throw e;
    }
    if (symCreated) {
      await assert.rejects(
        () => createUnixTarGz(dir, bundle, path.join(dir, 'out.tar.gz'), isUnixExecutablePath),
        /escaping symlink/i
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit Round 2 release regressions: package-release copies scripts/install-ytdlp.js and installer enforces fetch timeouts', () => {
  const pkgSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'package-release.js'), 'utf8');
  assert.ok(pkgSrc.includes("'install-ytdlp.js'") || pkgSrc.includes('"install-ytdlp.js"'), 'package-release must stage scripts/install-ytdlp.js');
  const instSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'install-ytdlp.js'), 'utf8');
  assert.ok(instSrc.includes('AbortSignal.timeout'), 'install-ytdlp must timeout metadata fetches');
  assert.ok(instSrc.includes('AbortController'), 'install-ytdlp must guard binary download against stalls');
});

test('data-dir resolves APP_ROOT by default and honors TLR_DATA_DIR override', () => {
  const prev = process.env.TLR_DATA_DIR;
  try {
    delete process.env.TLR_DATA_DIR;
    assert.equal(getDataDir(), APP_ROOT);
    assert.equal(dataPath('settings.json'), path.join(APP_ROOT, 'settings.json'));

    const custom = path.resolve(os.tmpdir(), 'tlr-custom-data-dir');
    process.env.TLR_DATA_DIR = custom;
    assert.equal(getDataDir(), custom);
    assert.equal(dataPath('recordings', 'clip.mp4'), path.join(custom, 'recordings', 'clip.mp4'));
  } finally {
    if (prev === undefined) delete process.env.TLR_DATA_DIR;
    else process.env.TLR_DATA_DIR = prev;
  }

  assert.deepEqual(classifyAsset('tiktok-live-recorder-v2.1.0-windows-x64-portable.exe'), {
    platform: 'Windows (x64)',
    format: 'Portable Single-File (`.exe`)',
  });
});

test('settings honors TLR_DATA_DIR for DEFAULT_RECORDINGS_DIR and storage path validation', () => {
  withTempDir((tmpData) => {
    const script = [
      "const path = require('path');",
      "const s = require('./lib/settings');",
      'const rootCheck = s.validateRecordingsDirPath(process.env.TLR_DATA_DIR);',
      "const subCheck = s.validateRecordingsDirPath(path.join(process.env.TLR_DATA_DIR, 'clips'));",
      'console.log(JSON.stringify({ def: s.DEFAULT_RECORDINGS_DIR, rootCheck, subCheck }));',
    ].join(' ');
    const res = spawnSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, TLR_DATA_DIR: tmpData },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.def, path.join(tmpData, 'recordings'));
    assert.equal(parsed.rootCheck.ok, false);
    assert.equal(parsed.rootCheck.code, 'BAD_STORAGE_PATH');
    assert.equal(parsed.subCheck.ok, true);
    assert.equal(parsed.subCheck.value, path.join(tmpData, 'clips'));
  });
});

test('Windows portable single-file .exe extracts once, caches, passes TLR_DATA_DIR, and rejects corruption', async (t) => {
  const cscPath = process.platform === 'win32' ? findCscPath() : null;
  if (!cscPath) {
    t.skip('Windows csc.exe (.NET Framework 4.x) not available on this host');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tlr-portable-e2e-'));
  try {
    const bundleDir = path.join(dir, 'bundle');
    const runtimeDir = path.join(bundleDir, 'runtime');
    const appDir = path.join(bundleDir, 'app');
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'launcher.js'), '// mock launcher\n', 'utf8');

    const mockNodeCs = path.join(dir, 'mock-node.cs');
    const mockNodeExe = path.join(runtimeDir, 'node.exe');
    fs.writeFileSync(
      mockNodeCs,
      [
        'using System;',
        'class MockNode {',
        '  static int Main(string[] args) {',
        '    Console.WriteLine("TLR_DATA_DIR=" + (Environment.GetEnvironmentVariable("TLR_DATA_DIR") ?? ""));',
        '    Console.WriteLine("CWD=" + Environment.CurrentDirectory);',
        '    Console.WriteLine("ARGS=" + string.Join("|", args));',
        '    return 0;',
        '  }',
        '}',
        '',
      ].join('\n'),
      'utf8'
    );
    const mockCompile = spawnSync(cscPath, ['/nologo', '/target:exe', `/out:${mockNodeExe}`, mockNodeCs], { encoding: 'utf8' });
    assert.equal(mockCompile.status, 0, mockCompile.stdout + mockCompile.stderr);

    const payloadZip = path.join(dir, 'payload.zip');
    const zipRes = spawnSync('tar.exe', ['-a', '-cf', payloadZip, '-C', bundleDir, 'app', 'runtime'], { encoding: 'utf8' });
    assert.equal(zipRes.status, 0, zipRes.stderr);

    const stubExe = path.join(dir, 'stub.exe');
    compilePortableStub({ outStubExe: stubExe, version: '2.1.0', cscPath });

    const portableRunDir = path.join(dir, 'portable-bin');
    fs.mkdirSync(portableRunDir, { recursive: true });
    const portableExe = path.join(portableRunDir, 'mock-portable.exe');
    const packed = await packPortableExe({ stubExePath: stubExe, payloadZipPath: payloadZip, outExePath: portableExe });
    assert.ok(packed.payloadOffset > 0 && packed.payloadLength > 0);

    const cacheBase = path.join(dir, 'cache');
    const runEnv = {
      ...process.env,
      TLR_CACHE_DIR: cacheBase,
      TLR_NO_PAUSE: '1',
      TLR_DATA_DIR: '',
    };
    delete runEnv.TLR_DATA_DIR;

    const expectedDataDir = path.join(portableRunDir, 'TikTokLiveRecorder-Data');
    const firstRun = spawnSync(portableExe, ['--flag', 'hello world'], { env: runEnv, encoding: 'utf8' });
    assert.equal(firstRun.status, 0, firstRun.stdout + firstRun.stderr);
    assert.match(firstRun.stdout, /First-time setup/);
    assert.ok(firstRun.stdout.includes(`TLR_DATA_DIR=${expectedDataDir}`), firstRun.stdout);
    assert.equal(fs.existsSync(expectedDataDir), true);
    assert.deepEqual(fs.readdirSync(portableRunDir).sort(), ['TikTokLiveRecorder-Data', 'mock-portable.exe']);
    assert.ok(firstRun.stdout.includes(`CWD=${path.join(cacheBase, `r-${packed.payloadSha256.slice(0, 16)}`, 'app')}`), firstRun.stdout);
    assert.ok(firstRun.stdout.includes('ARGS=--max-http-header-size=65536|'), firstRun.stdout);
    assert.ok(firstRun.stdout.includes('launcher.js|--flag|hello world'), firstRun.stdout);

    const readyMarker = path.join(cacheBase, `r-${packed.payloadSha256.slice(0, 16)}`, '.ready');
    assert.equal(fs.existsSync(readyMarker), true);
    assert.equal(fs.readFileSync(readyMarker, 'utf8').trim(), packed.payloadSha256);

    const secondRun = spawnSync(portableExe, ['--second'], { env: runEnv, encoding: 'utf8' });
    assert.equal(secondRun.status, 0, secondRun.stdout + secondRun.stderr);
    assert.doesNotMatch(secondRun.stdout, /First-time setup/);
    assert.ok(secondRun.stdout.includes('launcher.js|--second'), secondRun.stdout);

    // Corrupt 1 byte inside the ZIP payload and verify SHA-256 check rejects it
    const corruptExe = path.join(dir, 'corrupt-portable.exe');
    fs.copyFileSync(portableExe, corruptExe);
    const fd = fs.openSync(corruptExe, 'r+');
    try {
      const byteBuf = Buffer.alloc(1);
      const flipPos = packed.payloadOffset + Math.min(16, Math.floor(packed.payloadLength / 2));
      fs.readSync(fd, byteBuf, 0, 1, flipPos);
      byteBuf[0] ^= 0xff;
      fs.writeSync(fd, byteBuf, 0, 1, flipPos);
    } finally {
      fs.closeSync(fd);
    }

    const corruptCache = path.join(dir, 'corrupt-cache');
    const corruptRun = spawnSync(corruptExe, [], {
      env: { ...runEnv, TLR_CACHE_DIR: corruptCache },
      encoding: 'utf8',
    });
    assert.notEqual(corruptRun.status, 0);
    assert.match(corruptRun.stderr, /integrity/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('launcher.isPortAvailable and findAvailablePort skip occupied TCP ports', async () => {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const busyPort = srv.address().port;
    assert.equal(await isPortAvailable(busyPort, '127.0.0.1'), false);
    const freePort = await findAvailablePort(busyPort, '127.0.0.1', 20);
    assert.ok(Number.isInteger(freePort) && freePort > busyPort, `Expected port > ${busyPort}, got ${freePort}`);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('launcher.findRunningInstance detects healthy TLR instance on fallback port', async () => {
  let basePort = null;
  for (let p = 41000; p < 41200; p++) {
    if ((await isPortAvailable(p, '127.0.0.1')) && (await isPortAvailable(p + 1, '127.0.0.1'))) {
      basePort = p;
      break;
    }
  }
  assert.ok(basePort, 'Expected two consecutive free ports');

  const dummy = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('other app');
  });
  const tlrMock = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => dummy.listen(basePort, '127.0.0.1', resolve));
  await new Promise((resolve) => tlrMock.listen(basePort + 1, '127.0.0.1', resolve));
  try {
    const noScan = await findRunningInstance({ PORT: String(basePort), HOST: '127.0.0.1' }, { scanFallbackPorts: false });
    assert.equal(noScan, null);

    const found = await findRunningInstance({ PORT: String(basePort), HOST: '127.0.0.1' }, { scanFallbackPorts: true, maxOffset: 5 });
    assert.ok(found, 'Expected findRunningInstance to locate fallback instance');
    assert.equal(found.port, basePort + 1);
  } finally {
    await new Promise((resolve) => dummy.close(resolve));
    await new Promise((resolve) => tlrMock.close(resolve));
  }
});

test('ffmpeg.resolveFfmpeg and resolveFfprobe prefer bundled static binaries when TLR_PORTABLE_EXE is set', () => {
  const script = [
    "const path = require('path');",
    "const ff = require('./lib/ffmpeg');",
    'console.log(JSON.stringify({ ffmpeg: ff.resolveFfmpeg(), ffprobe: ff.resolveFfprobe() }));',
  ].join(' ');
  const env = { ...process.env, TLR_PORTABLE_EXE: 'C:\\portable\\app.exe' };
  delete env.FFMPEG_PATH;
  delete env.FFPROBE_PATH;

  const res = spawnSync(process.execPath, ['-e', script], {
    cwd: path.resolve(__dirname, '..'),
    env,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(path.resolve(parsed.ffmpeg), path.resolve(require('ffmpeg-static')));
  assert.equal(path.resolve(parsed.ffprobe), path.resolve(require('ffprobe-static').path));
});

test('package-release yt-dlp helpers handle --no-ytdlp, unix exec bits, and staging validation', () => {
  assert.equal(isUnixExecutablePath('app/bin/yt-dlp'), true);
  assert.equal(parseArgs([]).skipYtDlp, false);
  assert.equal(parseArgs(['--no-ytdlp']).skipYtDlp, true);

  withTempDir((dir) => {
    const stagingApp = path.join(dir, 'app');
    fs.mkdirSync(stagingApp, { recursive: true });
    const nonHostSpec = process.platform === 'linux' && process.arch === 'x64'
      ? TARGETS['windows-x64']
      : TARGETS['linux-x64'];
    const destName = nonHostSpec.isWindows ? 'yt-dlp.exe' : 'yt-dlp';

    assert.throws(
      () => stageAndVerifyYtDlpBinary(stagingApp, nonHostSpec, { binPath: path.join(dir, 'missing-bin'), destName }),
      /missing/i
    );

    const tinyBin = path.join(dir, 'tiny-ytdlp');
    fs.writeFileSync(tinyBin, Buffer.alloc(1024, 1));
    assert.throws(
      () => stageAndVerifyYtDlpBinary(stagingApp, nonHostSpec, { binPath: tinyBin, destName }),
      /invalid/i
    );

    const validBin = path.join(dir, 'valid-ytdlp');
    fs.writeFileSync(validBin, Buffer.alloc(6 * 1024 * 1024, 1));
    const staged = stageAndVerifyYtDlpBinary(stagingApp, nonHostSpec, { binPath: validBin, destName });
    assert.equal(staged, path.join(stagingApp, 'bin', destName));
    assert.equal(fs.existsSync(staged), true);
    assert.equal(fs.statSync(staged).size, 6 * 1024 * 1024);
  });
});

test('ytdlp-runtime resolves bundled APP_ROOT/bin when TLR_DATA_DIR/bin is empty and prioritizes TLR_DATA_DIR/bin', () => {
  const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const appBin = path.join(APP_ROOT, 'bin', binName);

  withTempDir((tmpData) => {
    const dataBinDir = path.join(tmpData, 'bin');
    fs.mkdirSync(dataBinDir, { recursive: true });
    const dataBin = path.join(dataBinDir, binName);
    fs.writeFileSync(dataBin, 'override-bin');

    const prioScript = [
      "const rt = require('./lib/ytdlp-runtime');",
      'console.log(JSON.stringify({ resolved: rt.resolveYtDlp() }));',
    ].join(' ');
    const prioEnv = { ...process.env, TLR_DATA_DIR: tmpData };
    delete prioEnv.YTDLP_PATH;
    const prioRes = spawnSync(process.execPath, ['-e', prioScript], {
      cwd: APP_ROOT,
      env: prioEnv,
      encoding: 'utf8',
    });
    assert.equal(prioRes.status, 0, prioRes.stderr);
    const prioParsed = JSON.parse(prioRes.stdout.trim());
    assert.equal(path.resolve(prioParsed.resolved), path.resolve(dataBin));
  });

  if (fs.existsSync(appBin)) {
    withTempDir((emptyData) => {
      const fallbackScript = [
        "const rt = require('./lib/ytdlp-runtime');",
        'console.log(JSON.stringify({ resolved: rt.resolveYtDlp(), status: rt.getYtDlpStatus() }));',
      ].join(' ');
      const fallbackEnv = { ...process.env, TLR_DATA_DIR: emptyData };
      delete fallbackEnv.YTDLP_PATH;
      const fallbackRes = spawnSync(process.execPath, ['-e', fallbackScript], {
        cwd: APP_ROOT,
        env: fallbackEnv,
        encoding: 'utf8',
      });
      assert.equal(fallbackRes.status, 0, fallbackRes.stderr);
      const parsed = JSON.parse(fallbackRes.stdout.trim());
      assert.equal(path.resolve(parsed.resolved), path.resolve(appBin));
      assert.equal(parsed.status.installed, true);
      assert.equal(parsed.status.isProjectLocal, true);
      assert.ok(parsed.status.version);
    });
  }
});
