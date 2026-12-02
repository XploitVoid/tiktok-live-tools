// lib/highlights/context.js — Shared highlights EventEmitter, process registry, and recording path helpers.

const { EventEmitter } = require('node:events');
const fs = require('fs');
const { getRecordingsDir } = require('../storage');
const { parseStartTimeFromName, assertPathInsideRealDir, resolveRecordingPath } = require('../utils');

const highlightsEvents = new EventEmitter();
highlightsEvents.setMaxListeners(100);

const MAX_ANALYSIS_DUR_SEC = 24 * 3600;
const cutProcs = new Set();

function shutdownCutProcs() {
  for (const proc of cutProcs) {
    try { proc.kill('SIGKILL'); } catch {}
  }
  cutProcs.clear();
}

function resolveRec(recordingName) {
  const resolved = resolveRecordingPath(getRecordingsDir(), recordingName, '.mp4');
  if (!resolved) throw new Error('invalid recording name');
  return resolved;
}

function highlightsJsonPath(recordingName) {
  return resolveRec(recordingName).full.replace(/\.mp4$/i, '.highlights.json');
}

function eventsJsonlPath(recordingName) {
  return resolveRec(recordingName).full.replace(/\.mp4$/i, '.events.jsonl');
}

function recordingPath(recordingName) {
  return resolveRec(recordingName).full;
}

function readRecordingStartMs(recordingName) {
  const parsed = parseStartTimeFromName(recordingName);
  if (parsed) return parsed;
  try {
    const metaFile = resolveRec(recordingName).full.replace(/\.mp4$/i, '.meta.json');
    if (assertPathInsideRealDir(getRecordingsDir(), metaFile) && fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (Number.isFinite(Number(meta?.startedAt)) && Number(meta.startedAt) > 0) return Number(meta.startedAt);
    }
  } catch {}
  return null;
}

module.exports = {
  highlightsEvents,
  cutProcs,
  shutdownCutProcs,
  MAX_ANALYSIS_DUR_SEC,
  resolveRec,
  highlightsJsonPath,
  eventsJsonlPath,
  recordingPath,
  readRecordingStartMs,
};
