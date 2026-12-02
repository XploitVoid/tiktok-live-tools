// lib/utils/events.js — JSONL chat event sidecar reader (with bounded LRU cache) and VTT/SRT subtitle builder.

const fs = require('fs');

const MAX_EVENTS_FILE_BYTES = Number(process.env.MAX_EVENTS_FILE_BYTES) || 50 * 1024 * 1024; // 50 MB safety cap
const EVENTS_CACHE_MAX = 4;
const EVENTS_CACHE_TTL_MS = 60_000;
const eventsCache = new Map(); // path -> { size, mtimeMs, cachedAt, sorted, unsorted }

function getCachedEvents(eventsFile, st, sort) {
  const entry = eventsCache.get(eventsFile);
  if (!entry) return null;
  if (entry.size !== st.size || entry.mtimeMs !== st.mtimeMs || Date.now() - entry.cachedAt > EVENTS_CACHE_TTL_MS) {
    eventsCache.delete(eventsFile);
    return null;
  }
  if (sort && entry.sorted) return entry.sorted;
  if (!sort && entry.unsorted) return entry.unsorted;
  return null;
}

function cloneEvents(arr) {
  return arr.map((e) => ({ ...e }));
}

/**
 * Shared reader for `.events.jsonl` sidecars with a size cap to prevent OOM DoS
 * and a short-lived LRU cache so concurrent Replay panels don't re-parse the same file 4x.
 */
function readEvents(eventsFile, { sort = true, maxBytes = MAX_EVENTS_FILE_BYTES } = {}) {
  let st;
  try {
    st = fs.statSync(eventsFile);
  } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw e;
  }
  if (st.size > maxBytes) {
    throw new Error(`events file exceeds safety limit (${maxBytes} bytes)`);
  }

  const cached = getCachedEvents(eventsFile, st, sort);
  if (cached) return cloneEvents(cached);

  const out = [];
  const raw = fs.readFileSync(eventsFile, 'utf8');
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed);
      }
    } catch {}
  }

  const entry = eventsCache.get(eventsFile);
  const record = (entry && entry.size === st.size && entry.mtimeMs === st.mtimeMs)
    ? entry
    : { size: st.size, mtimeMs: st.mtimeMs, cachedAt: Date.now(), sorted: null, unsorted: null };
  record.cachedAt = Date.now();
  if (sort) {
    out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    record.sorted = out;
  } else {
    record.unsorted = out;
  }
  if (!eventsCache.has(eventsFile) && eventsCache.size >= EVENTS_CACHE_MAX) {
    const oldestKey = eventsCache.keys().next().value;
    eventsCache.delete(oldestKey);
  }
  eventsCache.set(eventsFile, record);
  return cloneEvents(out);
}

function formatSubtitleTs(totalSec, sep = '.') {
  const safe = Math.max(0, Number.isFinite(totalSec) ? totalSec : 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalWhole = Math.floor(totalMs / 1000);
  const s = totalWhole % 60;
  const m = Math.floor(totalWhole / 60) % 60;
  const h = Math.floor(totalWhole / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

function buildSubtitlesFromEvents(events, startMs = null, format = 'vtt') {
  if (!Array.isArray(events) || events.length === 0) return { content: '', count: 0 };
  const allCaptions = events.filter((ev) => ev && ev.type === 'caption' && typeof ev.text === 'string' && ev.text.trim() && Number.isFinite(Number(ev.ts)));
  if (allCaptions.length === 0) return { content: '', count: 0 };

  const hasDefinite = allCaptions.some((ev) => ev.definite === true);
  const source = hasDefinite ? allCaptions.filter((ev) => ev.definite === true) : allCaptions;

  let baseStartMs = Number(startMs);
  if (!Number.isFinite(baseStartMs) || baseStartMs <= 0) {
    baseStartMs = Math.min(...events.map((e) => Number(e?.ts)).filter((t) => Number.isFinite(t) && t > 0));
  }
  if (!Number.isFinite(baseStartMs)) return { content: '', count: 0 };

  const cues = [];
  let prevText = '';
  let prevStartSec = -999;
  for (const ev of source) {
    const clean = ev.text.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').replace(/-->/g, '->').trim().slice(0, 240);
    if (!clean) continue;
    const startSec = Math.max(0, (Number(ev.ts) - baseStartMs) / 1000);
    const norm = clean.toLowerCase();
    if (norm === prevText && startSec - prevStartSec < 1.5) continue;
    prevText = norm;
    prevStartSec = startSec;
    const rawDur = Number(ev.durationMs);
    const durSec = Math.min(8, Math.max(1.5, (Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 3000) / 1000));
    cues.push({ startSec, endSec: startSec + durSec, text: clean });
  }
  if (cues.length === 0) return { content: '', count: 0 };

  for (let i = 0; i < cues.length - 1; i++) {
    const nextStart = cues[i + 1].startSec;
    if (cues[i].endSec > nextStart) {
      cues[i].endSec = Math.max(cues[i].startSec + 0.4, nextStart - 0.05);
    }
  }

  const isSrt = String(format).toLowerCase() === 'srt';
  const sep = isSrt ? ',' : '.';
  const lines = isSrt ? [] : ['WEBVTT', ''];
  cues.forEach((c, idx) => {
    if (isSrt) lines.push(String(idx + 1));
    lines.push(`${formatSubtitleTs(c.startSec, sep)} --> ${formatSubtitleTs(c.endSec, sep)}`);
    lines.push(c.text);
    lines.push('');
  });
  return { content: lines.join('\n'), count: cues.length };
}

module.exports = {
  MAX_EVENTS_FILE_BYTES,
  readEvents,
  buildSubtitlesFromEvents,
};
