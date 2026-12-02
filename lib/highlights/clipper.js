// lib/highlights/clipper.js — Highlight clip cutting (stream copy, 9:16 vertical, burned SRT subtitles), listing, and deletion.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { resolveFfmpeg } = require('../ffmpeg');
const { getEncoder } = require('../transcode');
const {
  getRecordingsDir,
  getClipsDir,
  getDiskStatus,
  invalidateDirBytesCache,
  acquireHeavyMediaSlot,
  releaseHeavyMediaSlot,
} = require('../storage');
const {
  assertPathInsideRealDir,
  resolveInsideDir,
  readEvents,
} = require('../utils');
const {
  highlightsEvents,
  cutProcs,
  resolveRec,
  eventsJsonlPath,
  recordingPath,
  readRecordingStartMs,
} = require('./context');
const { MAX_CUT_SEC } = require('./scoring');

const inflightCuts = new Map();
const CUT_TIMEOUT_MS = 10 * 60_000;

function clipFilename(recordingName, startSec, endSec, opts = {}) {
  const base = resolveRec(recordingName).artifactStem;
  const dur = Math.max(1, Math.round(endSec - startSec));
  const startInt = Math.floor(startSec);
  const mm = String(Math.floor(startInt / 60)).padStart(3, '0');
  const ss = String(startInt % 60).padStart(2, '0');
  const vTag = opts.vertical === 'crop'
    ? '_916crop'
    : opts.vertical === 'blur'
      ? '_916blur'
      : opts.vertical === 'pk-split'
        ? '_916pk'
        : '';
  const sTag = opts.burnSubtitles ? '_sub' : '';
  return `${base}_clip_${mm}${ss}_${dur}s${vTag}${sTag}.mp4`;
}

function fmtSrtTime(sec) {
  const s = Math.max(0, sec);
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(Math.floor(s % 60)).padStart(2, '0');
  const ms = String(Math.floor((s % 1) * 1000)).padStart(3, '0');
  return `${hh}:${mm}:${ss},${ms}`;
}

function sanitizeSrtText(raw, maxLen = 100) {
  return String(raw ?? '')
    .replace(/-->/g, ' ')
    .replace(/[\x00-\x1f\x7f<>]+/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\\[nNh]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function buildSrtForWindow(recordingName, startSec, dur) {
  const startMs = readRecordingStartMs(recordingName);
  const evFile = eventsJsonlPath(recordingName);
  if (!startMs || !assertPathInsideRealDir(getRecordingsDir(), evFile) || !fs.existsSync(evFile)) return null;

  let events = [];
  try { events = readEvents(evFile); } catch { return null; }

  const winStartMs = startMs + startSec * 1000;
  const winEndMs = winStartMs + dur * 1000;
  const captions = events.filter((ev) => ev.type === 'caption' && ev.text && ev.ts >= winStartMs && ev.ts <= winEndMs);
  const source = captions.length > 0
    ? captions.map((ev) => ({
        t: (ev.ts - winStartMs) / 1000,
        d: Math.min(4, Math.max(1.5, (ev.durationMs || 2500) / 1000)),
        text: sanitizeSrtText(ev.text, 100),
      }))
    : events
        .filter((ev) => ev.type === 'chat' && ev.comment && ev.ts >= winStartMs && ev.ts <= winEndMs)
        .slice(0, 40)
        .map((ev) => {
          const u = sanitizeSrtText(ev.user?.nickname || ev.user?.uniqueId || '', 40);
          const msg = sanitizeSrtText(ev.comment, 80);
          return { t: (ev.ts - winStartMs) / 1000, d: 2.5, text: u ? `${u}: ${msg}` : msg };
        });

  const filtered = source.filter((item) => item.text);
  if (filtered.length === 0) return null;
  const lines = [];
  for (let i = 0; i < filtered.length; i++) {
    const cur = filtered[i];
    const nextStart = i + 1 < filtered.length ? filtered[i + 1].t : dur;
    const endT = Math.min(dur, Math.max(cur.t + 0.8, Math.min(cur.t + cur.d, nextStart - 0.05)));
    if (endT <= cur.t) continue;
    lines.push(`${lines.length + 1}\n${fmtSrtTime(cur.t)} --> ${fmtSrtTime(endT)}\n${cur.text}\n`);
  }
  return lines.length > 0 ? lines.join('\n') : null;
}

function encodeArgsFor(encoder) {
  if (encoder === 'h264_nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'h264_qsv') {
    return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23', '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'h264_amf') {
    return ['-c:v', 'h264_amf', '-quality', 'balanced', '-pix_fmt', 'yuv420p'];
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p'];
}

function cutClip(recordingName, rawStartSec, rawEndSec, opts = {}) {
  const vertical = ['crop', 'blur', 'pk-split'].includes(opts.vertical) ? opts.vertical : 'none';
  const burnSubtitles = !!opts.burnSubtitles;

  let recPath;
  try {
    recPath = recordingPath(recordingName);
  } catch (err) {
    err.code = 'BAD_NAME';
    return Promise.reject(err);
  }
  if (!fs.existsSync(recPath)) {
    const e = new Error('recording not found');
    e.code = 'NOT_FOUND'; return Promise.reject(e);
  }
  const startSec = Number.isFinite(rawStartSec) ? Math.max(0, rawStartSec) : NaN;
  const endSec = Number.isFinite(rawEndSec) ? rawEndSec : NaN;
  if (!(endSec > startSec)) {
    const e = new Error('endSec must be > startSec');
    e.code = 'BAD_RANGE'; return Promise.reject(e);
  }
  const dur = Math.min(MAX_CUT_SEC, endSec - startSec);
  const clipsDir = getClipsDir();
  const srtContent = burnSubtitles ? buildSrtForWindow(recordingName, startSec, dur) : null;
  const effectiveBurnSubtitles = Boolean(burnSubtitles && srtContent);
  const outName = clipFilename(recordingName, startSec, startSec + dur, { vertical, burnSubtitles: effectiveBurnSubtitles });
  const outPath = path.join(clipsDir, outName);

  if (fs.existsSync(outPath)) {
    const st = fs.statSync(outPath);
    if (st.size > 0) {
      return Promise.resolve({ name: outName, sizeBytes: st.size, reused: true });
    }
    try { fs.unlinkSync(outPath); } catch {}
  }
  if (inflightCuts.has(outName)) {
    return inflightCuts.get(outName);
  }
  if (getDiskStatus().lowSpace) {
    const e = new Error('low disk space');
    e.code = 'DISK_FULL';
    return Promise.reject(e);
  }

  const p = (async () => {
    await acquireHeavyMediaSlot();
    try {
      return await new Promise((resolve, reject) => {
        const ffmpegBin = resolveFfmpeg();
        const needsEncode = vertical !== 'none' || effectiveBurnSubtitles;
        let srtBasename = null;
        let srtFullPath = null;

        if (effectiveBurnSubtitles && srtContent) {
          srtBasename = `${outName.replace(/\.mp4$/i, '')}_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.srt`;
          srtFullPath = path.join(clipsDir, srtBasename);
          try { fs.writeFileSync(srtFullPath, srtContent, 'utf8'); } catch { srtBasename = null; srtFullPath = null; }
        }

        const tmpOutPath = path.join(clipsDir, `.tmp_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}_${outName}`);
        const args = [
          '-hide_banner', '-loglevel', 'warning', '-y',
          '-progress', 'pipe:1',
          '-ss', String(startSec),
          '-i', recPath,
          '-t', String(dur),
        ];

        if (!needsEncode || (vertical === 'none' && !srtBasename)) {
          args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', tmpOutPath);
        } else {
          const subFilter = srtBasename
            ? `subtitles=${srtBasename}:force_style='FontSize=14,Outline=2,Shadow=1'`
            : null;
          if (vertical === 'crop') {
            const chain = ['scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920', subFilter].filter(Boolean).join(',');
            args.push('-vf', chain);
          } else if (vertical === 'blur') {
            const bgFg = 'split[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:5[b];[fg]scale=1080:1920:force_original_aspect_ratio=decrease[f];[b][f]overlay=(W-w)/2:(H-h)/2';
            const chain = subFilter ? `${bgFg},${subFilter}` : bgFg;
            args.push('-filter_complex', chain);
          } else if (vertical === 'pk-split') {
            const pkFilter = 'split[l][r];[l]crop=iw/2:ih:0:0,scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960[top];[r]crop=iw/2:ih:iw/2:0,scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960[bot];[top][bot]vstack=inputs=2';
            const chain = subFilter ? `${pkFilter},${subFilter}` : pkFilter;
            args.push('-filter_complex', chain);
          } else if (subFilter) {
            args.push('-vf', subFilter);
          }
          args.push(
            ...encodeArgsFor(getEncoder()),
            '-c:a', 'aac', '-b:a', '128k',
            '-movflags', '+faststart',
            tmpOutPath,
          );
        }

        const cleanupTmp = () => {
          if (srtFullPath) { try { fs.unlinkSync(srtFullPath); } catch {} }
        };

        let stderr = '';
        let lastPct = -1;
        const totalUs = Math.max(1, dur * 1_000_000);
        const emitPct = (pct) => {
          const clamped = Math.max(0, Math.min(100, pct));
          if (clamped !== lastPct) {
            lastPct = clamped;
            highlightsEvents.emit('cut_progress', { recording: recordingName, outName, percent: clamped, done: clamped >= 100 });
          }
        };
        emitPct(0);

        const proc = spawn(ffmpegBin, args, {
          cwd: clipsDir,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        cutProcs.add(proc);
        let settled = false;
        const killTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cutProcs.delete(proc);
          proc.once('close', () => {
            cleanupTmp();
            try { fs.unlinkSync(tmpOutPath); } catch {}
          });
          try { proc.kill('SIGKILL'); } catch {}
          cleanupTmp();
          try { fs.unlinkSync(tmpOutPath); } catch {}
          const msg = 'clip cut timed out';
          highlightsEvents.emit('cut_progress', { recording: recordingName, outName, percent: 0, done: true, error: msg });
          const e = new Error(msg);
          e.code = 'FFMPEG_TIMEOUT';
          reject(e);
        }, CUT_TIMEOUT_MS);
        killTimer.unref?.();

        proc.stdout.on('data', (b) => {
          const lines = b.toString().split(/[\r\n]+/);
          for (const line of lines) {
            const m = line.match(/^out_time_us=(\d+)/);
            if (m) {
              const pct = Math.floor((Number(m[1]) / totalUs) * 100);
              emitPct(Math.min(99, pct));
            } else if (line === 'progress=end') {
              emitPct(99);
            }
          }
        });
        proc.stderr.on('data', (b) => { stderr = (stderr + b.toString()).slice(-4096); });
        proc.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          cutProcs.delete(proc);
          cleanupTmp();
          try { fs.unlinkSync(tmpOutPath); } catch {}
          highlightsEvents.emit('cut_progress', { recording: recordingName, outName, percent: 0, done: true, error: err.message });
          reject(err);
        });
        proc.on('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          cutProcs.delete(proc);
          cleanupTmp();
          let outSize = 0;
          try { outSize = fs.existsSync(tmpOutPath) ? fs.statSync(tmpOutPath).size : 0; } catch {}
          if (code === 0 && outSize > 0) {
            try {
              fs.renameSync(tmpOutPath, outPath);
              const st = fs.statSync(outPath);
              invalidateDirBytesCache();
              emitPct(100);
              resolve({ name: outName, sizeBytes: st.size, reused: false });
            } catch (err) {
              try { fs.unlinkSync(tmpOutPath); } catch {}
              highlightsEvents.emit('cut_progress', { recording: recordingName, outName, percent: 0, done: true, error: err.message });
              reject(err);
            }
          } else {
            try { fs.unlinkSync(tmpOutPath); } catch {}
            const msg = code === 0 ? 'clip output file was empty' : `ffmpeg exited ${code}: ${stderr.slice(-300)}`;
            highlightsEvents.emit('cut_progress', { recording: recordingName, outName, percent: 0, done: true, error: msg });
            const e = new Error(msg);
            e.code = 'FFMPEG_FAIL';
            reject(e);
          }
        });
      });
    } finally {
      releaseHeavyMediaSlot();
    }
  })().finally(() => {
    inflightCuts.delete(outName);
  });

  inflightCuts.set(outName, p);
  return p;
}

function listClipsFor(recordingName) {
  const clipsDir = getClipsDir();
  const base = resolveRec(recordingName).artifactStem;
  const prefix = `${base}_clip_`;
  let files;
  try { files = fs.readdirSync(clipsDir); } catch { return []; }
  return files
    .filter((f) => f.startsWith(prefix) && f.endsWith('.mp4'))
    .map((f) => {
      let st;
      try { st = fs.statSync(path.join(clipsDir, f)); } catch { return null; }
      const m = f.match(/_clip_(\d+)_(\d+)s(?:_[^.]+)?\.mp4$/);
      let startSec = null, durSec = null;
      if (m) {
        const mm = m[1];
        const sec = Number(mm.slice(-2));
        const min = Number(mm.slice(0, -2) || '0');
        startSec = min * 60 + sec;
        durSec = Number(m[2]);
      }
      return { name: f, sizeBytes: st.size, mtime: st.mtimeMs, startSec, durSec };
    })
    .filter(Boolean)
    .sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
}

function deleteClip(clipName) {
  const resolved = resolveInsideDir(getClipsDir(), clipName, '.mp4');
  if (!resolved) throw new Error('bad name');
  fs.unlinkSync(resolved.full);
  invalidateDirBytesCache();
  return true;
}

module.exports = {
  sanitizeSrtText,
  buildSrtForWindow,
  cutClip,
  listClipsFor,
  deleteClip,
};
