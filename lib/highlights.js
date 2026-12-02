// lib/highlights.js — Backward-compatible facade over modular highlights scoring, analyzer, clipper, and context.

const { getClipsDir } = require('./storage');
const context = require('./highlights/context');
const scoring = require('./highlights/scoring');
const analyzer = require('./highlights/analyzer');
const clipper = require('./highlights/clipper');

module.exports = {
  getClipsDir,
  highlightsEvents: context.highlightsEvents,
  analyzeRecording: analyzer.analyzeRecording,
  analyzeRecordingAsync: analyzer.analyzeRecordingAsync,
  analyzeAudioPeaks: analyzer.analyzeAudioPeaks,
  topMomentBuckets: scoring.topMomentBuckets,
  mergeSpikes: scoring.mergeSpikes,
  classifyChatReaction: scoring.classifyChatReaction,
  isBotOrCommand: scoring.isBotOrCommand,
  sanitizeSrtText: clipper.sanitizeSrtText,
  buildSrtForWindow: clipper.buildSrtForWindow,
  readHighlights: analyzer.readHighlights,
  saveHighlights: analyzer.saveHighlights,
  cutClip: clipper.cutClip,
  listClipsFor: clipper.listClipsFor,
  deleteClip: clipper.deleteClip,
  shutdownCutProcs: context.shutdownCutProcs,
};

Object.defineProperty(module.exports, 'CLIPS_DIR', {
  enumerable: true,
  get: getClipsDir,
});
