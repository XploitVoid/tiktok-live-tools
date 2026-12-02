// lib/highlights/analyzer.js — Recording highlight analysis orchestration, audio peak RMS scanning, and persistence.

const fs = require('fs');
const { spawn } = require('child_process');
const { resolveFfmpeg } = require('../ffmpeg');
const { getRecordingsDir, acquireHeavyMediaSlot, releaseHeavyMediaSlot } = require('../storage');
const { assertPathInsideRealDir, readEvents, atomicWriteFileSync } = require('../utils');
const {
  cutProcs,
  MAX_ANALYSIS_DUR_SEC,
  highlightsJsonPath,
  eventsJsonlPath,
  recordingPath,
  readRecordingStartMs,
} = require('./context');
const {
  getSensitivityPreset,
  bucketize,
  findSpikeBuckets,
  topMomentBuckets,
  computeAudioStats,
  mergeSpikes,
  findPkWindows,
  dedupeSpikesAgainstPks,
  findAudioOnlyCandidates,
} = require('./scoring');

const inflightAnalyses = new Map();

function saveHighlights(recordingName, candidates, stats) {
  const out = {
    version: 2,
    analyzedAt: Date.now(),
    recordingName,
    candidates,
    stats: stats || null,
  };
  const file = highlightsJsonPath(recordingName);
  try {
    atomicWriteFileSync(file, JSON.stringify(out, null, 2));
  } catch (e) {
    console.warn('[highlights] save failed:', e.message);
  }
}

function readHighlights(recordingName) {
  const file = highlightsJsonPath(recordingName);
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function analyzeRecording(recordingName, opts = {}) {
  const preset = getSensitivityPreset(opts.sensitivity);
  const audioRmsBySec = Array.isArray(opts.audioRmsBySec) ? opts.audioRmsBySec : null;

  const recordingsDir = getRecordingsDir();
  const recPath = recordingPath(recordingName);
  const eventsFile = eventsJsonlPath(recordingName);
  const hasEventsFile = assertPathInsideRealDir(recordingsDir, eventsFile) && fs.existsSync(eventsFile);
  if (!hasEventsFile && (!audioRmsBySec || audioRmsBySec.length < 5)) {
    return { ok: false, error: 'no events sidecar' };
  }

  let st;
  try {
    st = fs.statSync(recPath);
  } catch {
    return { ok: false, error: 'recording file missing' };
  }

  let metaDurSec = 0;
  try {
    const metaFile = recPath.replace(/\.mp4$/i, '.meta.json');
    if (assertPathInsideRealDir(recordingsDir, metaFile) && fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (Number.isFinite(meta?.durationSec) && meta.durationSec > 0) metaDurSec = meta.durationSec;
    }
  } catch {}

  const events = hasEventsFile ? readEvents(eventsFile) : [];
  let firstEventTs = 0;
  for (let i = 0; i < events.length; i++) {
    if (typeof events[i]?.ts === 'number' && Number.isFinite(events[i].ts) && events[i].ts > 0) {
      firstEventTs = events[i].ts;
      break;
    }
  }

  let startMs = readRecordingStartMs(recordingName);
  if (!startMs) {
    if (metaDurSec > 0) {
      startMs = Math.round(st.mtimeMs - metaDurSec * 1000);
    } else if (firstEventTs > 0) {
      startMs = firstEventTs;
    } else {
      startMs = Math.round(st.mtimeMs);
    }
  }

  let mtimeDurSec = 0;
  const rawMtimeDur = (st.mtimeMs - startMs) / 1000;
  if (Number.isFinite(rawMtimeDur) && rawMtimeDur > 0) {
    mtimeDurSec = Math.min(MAX_ANALYSIS_DUR_SEC, rawMtimeDur);
  }

  let lastEventTs = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (typeof events[i]?.ts === 'number' && Number.isFinite(events[i].ts)) {
      lastEventTs = events[i].ts;
      break;
    }
  }
  const lastEventSec = lastEventTs > startMs ? Math.min(MAX_ANALYSIS_DUR_SEC, (lastEventTs - startMs) / 1000) : 0;
  const audioDurSec = audioRmsBySec?.length ? audioRmsBySec.length : 0;
  const baseDur = metaDurSec > 0
    ? metaDurSec
    : (audioDurSec > 0 ? audioDurSec : Math.max(60, mtimeDurSec));
  const durationSec = Math.min(MAX_ANALYSIS_DUR_SEC, Math.max(audioDurSec, baseDur, lastEventSec));

  const audioStats = computeAudioStats(audioRmsBySec);
  if (events.length < 5) {
    const audioCandidates = audioRmsBySec
      ? findAudioOnlyCandidates(audioRmsBySec, [], durationSec, preset, audioStats)
      : [];
    if (audioCandidates.length > 0) {
      const sortedAudio = [...audioCandidates].sort((a, b) => a.startSec - b.startSec);
      const stats = {
        totalEvents: events.length,
        durationSec: Math.round(durationSec),
        bucketCount: 0,
        spikeBuckets: 0,
        pkWindows: 0,
        audioPeaksCount: sortedAudio.length,
        audioAnalyzed: true,
        sensitivity: preset.name,
        usedFallback: false,
      };
      saveHighlights(recordingName, sortedAudio, stats);
      return { ok: true, candidates: sortedAudio, usedFallback: false, audioOnly: true, stats };
    }
    saveHighlights(recordingName, [], { totalEvents: events.length, durationSec, sensitivity: preset.name, audioAnalyzed: !!audioRmsBySec });
    return { ok: true, candidates: [], reason: 'too few events' };
  }

  const buckets = bucketize(events, startMs, durationSec);
  let spikes = findSpikeBuckets(buckets, preset);
  let usedFallback = false;
  if (spikes.length === 0) {
    spikes = topMomentBuckets(buckets);
    usedFallback = spikes.length > 0;
  }
  const spikeCandidates = mergeSpikes(spikes, buckets, { durationSec, startMs, preset, audioRmsBySec, audioStats });

  const pkCandidates = findPkWindows(events, startMs, audioRmsBySec, preset, audioStats, durationSec);
  const dedupedSpikes = dedupeSpikesAgainstPks(spikeCandidates, pkCandidates);
  const baseCandidates = [...pkCandidates, ...dedupedSpikes];
  const audioCandidates = audioRmsBySec
    ? findAudioOnlyCandidates(audioRmsBySec, baseCandidates, durationSec, preset, audioStats)
    : [];

  const rawCandidates = [...baseCandidates, ...audioCandidates]
    .sort((a, b) => a.startSec - b.startSec);
  const seenIds = new Set();
  const candidates = rawCandidates.map((c) => {
    let id = c.id;
    let n = 2;
    while (seenIds.has(id)) {
      id = `${c.id}_${n++}`;
    }
    seenIds.add(id);
    return id === c.id ? c : { ...c, id };
  });

  const stats = {
    totalEvents: events.length,
    durationSec: Math.round(durationSec),
    bucketCount: buckets.length,
    spikeBuckets: spikes.length,
    pkWindows: pkCandidates.length,
    audioPeaksCount: audioCandidates.length,
    audioAnalyzed: !!audioRmsBySec,
    sensitivity: preset.name,
    usedFallback,
  };
  saveHighlights(recordingName, candidates, stats);

  return { ok: true, candidates, usedFallback, stats };
}

function analyzeAudioPeaks(recPath, { timeoutMs = 45_000 } = {}) {
  return new Promise((resolve) => {
    if (!recPath || !fs.existsSync(recPath)) {
      resolve(null);
      return;
    }
    const ffmpegBin = resolveFfmpeg();
    const args = [
      '-hide_banner', '-nostats', '-vn',
      '-i', recPath,
      '-af', 'asetpts=PTS-STARTPTS,aresample=16000,asetnsamples=16000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
      '-f', 'null', '-',
    ];

    let proc;
    try {
      proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(null);
      return;
    }

    cutProcs.add(proc);
    let settled = false;
    let stdout = '';
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cutProcs.delete(proc);
      resolve(val);
    };

    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    proc.stdout.on('data', (chunk) => {
      if (stdout.length < 2 * 1024 * 1024) stdout += chunk.toString('utf8');
    });
    proc.on('error', () => finish(null));
    proc.on('close', (code) => {
      if (code !== 0 || !stdout) {
        finish(null);
        return;
      }
      const rmsBySec = [];
      let curSec = -1;
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        const ptsMatch = line.match(/pts_time:(\d+(?:\.\d+)?)/);
        if (ptsMatch) {
          const rawSec = Math.floor(Number(ptsMatch[1]));
          curSec = Number.isFinite(rawSec) ? Math.min(MAX_ANALYSIS_DUR_SEC, Math.max(0, rawSec)) : -1;
          continue;
        }
        const rmsMatch = line.match(/lavfi\.astats\.Overall\.RMS_level=([^\s]+)/);
        if (rmsMatch) {
          const val = rmsMatch[1] === '-inf' ? -90 : Number(rmsMatch[1]);
          const db = Number.isFinite(val) ? val : -90;
          const idx = curSec >= 0 ? curSec : rmsBySec.length;
          if (idx <= MAX_ANALYSIS_DUR_SEC) {
            while (rmsBySec.length < idx) rmsBySec.push(-90);
            rmsBySec[idx] = db;
          }
          curSec = -1;
        }
      }
      finish(rmsBySec.length > 0 ? rmsBySec : null);
    });
  });
}

async function analyzeRecordingAsync(recordingName, opts = {}) {
  const key = `${recordingName}:${opts?.sensitivity || 'balanced'}:${opts?.includeAudio !== false}`;
  if (inflightAnalyses.has(key)) {
    return inflightAnalyses.get(key);
  }
  const p = (async () => {
    const includeAudio = opts.includeAudio !== false;
    let audioRmsBySec = Array.isArray(opts.audioRmsBySec) ? opts.audioRmsBySec : null;
    if (includeAudio && !audioRmsBySec) {
      await acquireHeavyMediaSlot();
      try {
        const recPath = recordingPath(recordingName);
        audioRmsBySec = await analyzeAudioPeaks(recPath).catch(() => null);
      } catch {
        audioRmsBySec = null;
      } finally {
        releaseHeavyMediaSlot();
      }
    }
    return analyzeRecording(recordingName, { ...opts, audioRmsBySec });
  })().finally(() => {
    inflightAnalyses.delete(key);
  });
  inflightAnalyses.set(key, p);
  return p;
}

module.exports = {
  analyzeRecording,
  analyzeRecordingAsync,
  analyzeAudioPeaks,
  readHighlights,
  saveHighlights,
};
