// lib/highlights/scoring.js — Pure highlight event scoring, reaction classification, bucketization, spike/PK/audio merging.

const { MAX_ANALYSIS_DUR_SEC } = require('./context');

// ── Tunables ──
const BUCKET_SEC = 5;              // fine-grained 5-second buckets for accurate onset
const CONTEXT_RADIUS_BUCKETS = 24; // ±2 min centered sliding baseline window
const EXCLUDE_RADIUS_BUCKETS = 2;  // exclude ±10s around candidate so spikes don't mask themselves
const SPIKE_RATIO = 2.0;           // balanced default ratio threshold
const ABSOLUTE_FLOOR = 3;          // balanced hard minimum score
const MIN_BUCKET_EVENTS = 2;       // require ≥N events so a single fluke doesn't count
const MERGE_GAP_SEC = 18;          // merge spikes within 18s of each other
const MIN_CLIP_SEC = 15;
const MAX_CLIP_SEC = 90;
const MAX_HIGHLIGHTS = 30;         // cap candidates per recording
const FALLBACK_TOP_N = 5;          // if primary detection finds nothing, take top-N busiest buckets

const SENSITIVITY_PRESETS = {
  strict: {
    name: 'strict',
    spikeRatio: 2.6,
    zThreshold: 3.2,
    absoluteFloor: 5,
    minEvents: 3,
    audioDbDelta: 7.5,
    audioZ: 3.0,
  },
  balanced: {
    name: 'balanced',
    spikeRatio: SPIKE_RATIO,
    zThreshold: 2.1,
    absoluteFloor: ABSOLUTE_FLOOR,
    minEvents: MIN_BUCKET_EVENTS,
    audioDbDelta: 5.5,
    audioZ: 2.3,
  },
  sensitive: {
    name: 'sensitive',
    spikeRatio: 1.55,
    zThreshold: 1.4,
    absoluteFloor: 2.5,
    minEvents: MIN_BUCKET_EVENTS,
    audioDbDelta: 4.0,
    audioZ: 1.7,
  },
};

function getSensitivityPreset(name) {
  return SENSITIVITY_PRESETS[name] || SENSITIVITY_PRESETS.balanced;
}

// Score weights per event.
const W_CHAT = 1;
const W_GIFT_BASE = 8;
const W_DIAMOND = 0.5;
const W_LIKE = 0.1;             // likeCount is per-batch (often 5-15)
const W_FOLLOW = 3;
const W_SHARE = 2;
const W_SUBSCRIBE = 20;         // paid subscriber — very high value
const W_ENVELOPE = 15;          // treasure box / red envelope — high engagement moment
const W_QUESTION = 2;           // Q&A / poll / shopping signal
const W_CLIP_CALLOUT = 3.0;     // explicit "clip it / ตัดคลิป" viewer callout
const W_REACTION_BONUS = 0.6;   // funny / hype / shock / love reaction signal
const W_EMPHASIS_BONUS = 0.25;  // !!!, ???, ALLCAPS shouting, 55555+

const KNOWN_BOTS = new Set([
  'nightbot', 'streamelements', 'moobot', 'fossabot',
  'streamlabs', 'kickbot', 'botrix', 'wizebot', 'sery_bot',
]);

const REACTION_RULES = [
  { mood: 'funny', re: /(555+|ฮ่า+|ก๊าก|ขำ|ลั่น|ปั่น|ฮา+|lmao|lmfao|rofl|kekw|lulw?|omegalul|icant|pepelaugh|\bxd+\b|[😂🤣💀])/giu },
  { mood: 'hype', re: /(โหด|ตึง|สุดยอด|เทพ|ปัง|จีจี|ชนะแล้ว|เก่งมาก|\bpog(?:gers|champ)?\b|\bclutch\b|\binsane\b|\bgoat\b|let'?s\s*go|\bgg\b|\bez\b|\bholy\b|[🔥🐐👑⚡🎉💪])/giu },
  { mood: 'shock', re: /(เห้ย|เฮ้ย|ช็อก|ว้าย|อ้าว|จริงดิ|ไม่จริง|ฉิบหาย|ชิบหาย|บ้าไปแล้ว|\bwtf\b|\bomg\b|no\s*way|bro\s+what|\bbruh\b|[😱🤯😳])/giu },
  { mood: 'love', re: /(น่ารัก|ซึ้ง|ร้องไห้|รักมาก|สวยมาก|หล่อมาก|\baww+\b|\bwholesome\b|peepolove|biblethump|[❤️🥺💖])/giu },
];
const CLIP_CALLOUT_RE = /(clip\s*(?:it|that|this)|\bclipped\b|ตัดคลิป|เก็บคลิป|ไฮไลท์|\bhighlight\b)/iu;
const EMPHASIS_RE = /([!?]{2,}|5{4,}|\b[A-Z]{3,}\b)/u;
const CUSTOM_EMOTE_RE = /:([a-z0-9_]{2,24}):/gi;

// PK / link-mic battle padding
const PK_PRE_PAD_SEC = 5;
const PK_POST_PAD_SEC = 8;
const PK_MIN_DUR_SEC = 30;
const PK_MAX_DUR_SEC = 240;
const MAX_CUT_SEC = Math.max(MAX_CLIP_SEC, PK_MAX_DUR_SEC);
const MAX_ANALYSIS_BUCKETS = Math.ceil(MAX_ANALYSIS_DUR_SEC / BUCKET_SEC);

function isBotOrCommand(ev) {
  if (!ev || ev.type !== 'chat') return false;
  const text = typeof ev.comment === 'string' ? ev.comment.trim() : '';
  if (text.startsWith('!') && /^![a-z0-9_]+/i.test(text)) return true;
  const uid = String(ev.user?.uniqueId || '').trim().toLowerCase();
  const nick = String(ev.user?.nickname || '').trim().toLowerCase();
  return KNOWN_BOTS.has(uid) || KNOWN_BOTS.has(nick);
}

function classifyChatReaction(comment) {
  const text = typeof comment === 'string' ? comment.trim() : '';
  if (!text) return { mood: null, clipCallout: false, emphasis: false, tokens: [] };

  let bestMood = null;
  let bestHits = 0;
  const tokenSet = new Set();

  for (const rule of REACTION_RULES) {
    const matches = text.match(rule.re);
    if (matches && matches.length > 0) {
      if (matches.length > bestHits) {
        bestHits = matches.length;
        bestMood = rule.mood;
      }
      for (const m of matches.slice(0, 2)) {
        const clean = m.trim().toLowerCase();
        if (clean.length <= 24) {
          tokenSet.add(/^5+$/.test(clean) ? '555' : clean);
        }
      }
    }
  }

  let mEmote;
  CUSTOM_EMOTE_RE.lastIndex = 0;
  while ((mEmote = CUSTOM_EMOTE_RE.exec(text)) !== null) {
    tokenSet.add(mEmote[1].toLowerCase());
    if (tokenSet.size >= 4) break;
  }

  const clipCallout = CLIP_CALLOUT_RE.test(text);
  if (clipCallout) tokenSet.add('clip');
  const emphasis = EMPHASIS_RE.test(text);

  return {
    mood: bestMood,
    clipCallout,
    emphasis,
    tokens: [...tokenSet].slice(0, 4),
  };
}

function nonNegNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function eventScore(ev) {
  switch (ev.type) {
    case 'chat':        return W_CHAT;
    case 'gift':        return W_GIFT_BASE + nonNegNum(ev.diamondCount, 0) * Math.max(1, nonNegNum(ev.repeatCount, 1)) * W_DIAMOND;
    case 'like':        return Math.max(1, nonNegNum(ev.likeCount, 1)) * W_LIKE;
    case 'follow':      return W_FOLLOW;
    case 'social':      return W_FOLLOW;
    case 'share':       return W_SHARE;
    case 'subscribe':   return W_SUBSCRIBE;
    case 'superFan':    return W_SUBSCRIBE;
    case 'superFanBox': return W_ENVELOPE;
    case 'envelope':    return W_ENVELOPE;
    case 'question':    return W_QUESTION;
    case 'poll':        return W_QUESTION;
    case 'shopping':    return W_QUESTION;
    case 'goalUpdate':  return 10;
    case 'pkTask':
    case 'pkItemCard':  return 6;
    default:            return 0;
  }
}

function userDiminishingMultiplier(countInBucket) {
  if (countInBucket <= 1) return 1.0;
  if (countInBucket === 2) return 0.65;
  if (countInBucket === 3) return 0.35;
  return 0.15;
}

function bucketize(events, startMs, durationSec) {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? Math.min(MAX_ANALYSIS_DUR_SEC, durationSec) : 60;
  const bucketCount = Math.max(1, Math.min(MAX_ANALYSIS_BUCKETS, Math.ceil(safeDur / BUCKET_SEC)));
  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    buckets.push({
      startSec: i * BUCKET_SEC,
      endSec: (i + 1) * BUCKET_SEC,
      score: 0,
      rawScore: 0,
      chats: 0, gifts: 0, likes: 0, diamonds: 0, follows: 0, shares: 0, subscribes: 0,
      eventCount: 0,
      clipCallouts: 0,
      moodCounts: { funny: 0, hype: 0, shock: 0, love: 0 },
      keywordCounts: new Map(),
      uniqueUsers: new Set(),
      userChatCounts: new Map(),
      userLastText: new Map(),
      eventsInBucket: [],
    });
  }

  for (const ev of events) {
    if (!ev.ts) continue;
    const tSec = (ev.ts - startMs) / 1000;
    if (tSec < 0 || tSec >= bucketCount * BUCKET_SEC) continue;
    const idx = Math.floor(tSec / BUCKET_SEC);
    const b = buckets[idx];
    if (!b) continue;

    if (ev.type === 'chat' && isBotOrCommand(ev)) continue;

    const baseScore = eventScore(ev);
    if (baseScore <= 0) continue;

    const uname = ev.user?.uniqueId || ev.user?.nickname || null;
    if (uname) b.uniqueUsers.add(uname);

    let effectiveScore = baseScore;
    let reaction = null;

    if (ev.type === 'chat') {
      const comment = typeof ev.comment === 'string' ? ev.comment.trim() : '';
      reaction = classifyChatReaction(comment);

      let mult = 1.0;
      if (uname) {
        const count = (b.userChatCounts.get(uname) || 0) + 1;
        b.userChatCounts.set(uname, count);
        mult = userDiminishingMultiplier(count);
        const normText = comment.toLowerCase();
        if (normText && b.userLastText.get(uname) === normText) {
          mult *= 0.1;
        }
        if (normText) b.userLastText.set(uname, normText);
      }

      const reactionBonus =
        (reaction.mood ? W_REACTION_BONUS : 0) +
        (reaction.emphasis ? W_EMPHASIS_BONUS : 0) +
        (reaction.clipCallout ? W_CLIP_CALLOUT : 0);

      effectiveScore = (baseScore + reactionBonus) * mult;

      if (mult >= 0.35) {
        if (reaction.mood) b.moodCounts[reaction.mood] = (b.moodCounts[reaction.mood] || 0) + 1;
        if (reaction.clipCallout) b.clipCallouts++;
        for (const tok of reaction.tokens) {
          b.keywordCounts.set(tok, (b.keywordCounts.get(tok) || 0) + 1);
        }
      }
      b.chats++;
    } else if (ev.type === 'gift') {
      b.gifts++;
      b.diamonds += nonNegNum(ev.diamondCount, 0) * Math.max(1, nonNegNum(ev.repeatCount, 1));
    } else if (ev.type === 'like') {
      b.likes += Math.max(1, nonNegNum(ev.likeCount, 1));
    } else if (ev.type === 'follow' || ev.type === 'social') {
      b.follows++;
    } else if (ev.type === 'share') {
      b.shares++;
    } else if (ev.type === 'subscribe' || ev.type === 'superFan') {
      b.subscribes++;
    }

    b.rawScore += baseScore;
    b.score += effectiveScore;
    b.eventCount++;

    const wrapped = reaction ? { ...ev, _reaction: reaction, _effScore: effectiveScore } : { ...ev, _effScore: effectiveScore };
    if (b.eventsInBucket.length < 400) {
      b.eventsInBucket.push(wrapped);
    } else if (ev.type === 'gift' || ev.type === 'subscribe' || ev.type === 'superFan' || reaction?.clipCallout) {
      b.eventsInBucket.push(wrapped);
    }
  }

  for (const b of buckets) {
    if (b.chats > 0 && b.gifts === 0 && b.subscribes === 0) {
      const uniq = b.uniqueUsers.size;
      if (uniq <= 1 && b.chats >= 3) {
        b.score *= 0.75;
      } else if (uniq >= 3) {
        b.score *= 1 + Math.min(0.65, Math.log2(uniq) * 0.16);
      }
    }
  }

  return buckets;
}

function findSpikeBuckets(buckets, preset = SENSITIVITY_PRESETS.balanced) {
  const n = buckets.length;
  const smoothed = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const s = buckets[i].score;
    if (s <= 0) continue;
    const prev = i > 0 ? buckets[i - 1].score : 0;
    const next = i + 1 < n ? buckets[i + 1].score : 0;
    smoothed[i] = s + prev * 0.35 + next * 0.35;
  }

  const activeSmoothed = smoothed.filter((s) => s > 0);
  const globalMedian = median(activeSmoothed);
  const globalMad = median(activeSmoothed.map((s) => Math.abs(s - globalMedian)));

  const spikes = [];
  for (let i = 0; i < n; i++) {
    const b = buckets[i];
    if (b.score < preset.absoluteFloor) continue;
    if (b.eventCount < 1) continue;
    const neighborEvents = b.eventCount + (i + 1 < n ? buckets[i + 1].eventCount : 0);
    if (b.eventCount < preset.minEvents && neighborEvents < preset.minEvents) continue;

    const ctx = [];
    const leftStart = Math.max(0, i - CONTEXT_RADIUS_BUCKETS);
    const leftEnd = i - EXCLUDE_RADIUS_BUCKETS;
    for (let j = leftStart; j < leftEnd; j++) ctx.push(smoothed[j]);
    const rightStart = i + EXCLUDE_RADIUS_BUCKETS + 1;
    const rightEnd = Math.min(n - 1, i + CONTEXT_RADIUS_BUCKETS);
    for (let j = rightStart; j <= rightEnd; j++) ctx.push(smoothed[j]);

    const localMedian = median(ctx);
    const localMad = median(ctx.map((x) => Math.abs(x - localMedian)));
    const baselineEff = Math.max(
      localMedian,
      globalMedian * 0.5,
      preset.absoluteFloor / preset.spikeRatio,
    );
    const ratio = smoothed[i] / baselineEff;
    const madEff = Math.max(localMad, globalMad * 0.5, 1.5);
    const zScore = (0.6745 * (smoothed[i] - localMedian)) / madEff;

    const passesBalanced = ratio >= preset.spikeRatio && zScore >= preset.zThreshold;
    const passesExtreme = ratio >= preset.spikeRatio * 1.45 && b.score >= preset.absoluteFloor * 2;
    if (!passesBalanced && !passesExtreme) continue;

    spikes.push({
      idx: i,
      score: b.score,
      smoothedScore: smoothed[i],
      baseline: localMedian,
      ratio,
      zScore,
    });
  }
  return spikes;
}

function topMomentBuckets(buckets) {
  const eligible = buckets
    .map((b, idx) => ({ idx, score: b.score, eventCount: b.eventCount }))
    .filter((x) => x.score > 0 && x.eventCount >= MIN_BUCKET_EVENTS);
  eligible.sort((a, b) => b.score - a.score);
  return eligible
    .slice(0, FALLBACK_TOP_N)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => ({
      idx: x.idx,
      score: x.score,
      smoothedScore: x.score,
      baseline: 0,
      ratio: 1,
      zScore: 0,
    }));
}

function summarizeEventsForWindow(eventsList) {
  let chats = 0, gifts = 0, likes = 0, diamonds = 0, follows = 0, shares = 0, subscribes = 0;
  let totalScore = 0;
  let clipCallouts = 0;
  const moodCounts = { funny: 0, hype: 0, shock: 0, love: 0 };
  const keywordCounts = new Map();
  const giftCounts = new Map();
  const userScores = new Map();
  const userAvatars = new Map();
  const uniqueUsers = new Set();
  const quoteCandidates = [];
  const seenQuotes = new Set();

  for (const ev of eventsList) {
    if (ev.type === 'chat' && isBotOrCommand(ev)) continue;
    const score = Number.isFinite(ev._effScore) ? ev._effScore : eventScore(ev);
    totalScore += score;

    if (ev.type === 'chat') {
      chats++;
      const reaction = ev._reaction || classifyChatReaction(ev.comment);
      if (reaction.mood) moodCounts[reaction.mood] = (moodCounts[reaction.mood] || 0) + 1;
      if (reaction.clipCallout) clipCallouts++;
      for (const tok of reaction.tokens) {
        keywordCounts.set(tok, (keywordCounts.get(tok) || 0) + 1);
      }
      const rawText = typeof ev.comment === 'string' ? ev.comment.trim() : '';
      const normText = rawText.toLowerCase();
      if (rawText.length >= 2 && !seenQuotes.has(normText)) {
        seenQuotes.add(normText);
        const priority = (reaction.clipCallout ? 3 : 0) + (reaction.mood ? 2 : 0) + (reaction.emphasis ? 1 : 0);
        const userLabel = ev.user?.nickname || ev.user?.uniqueId || 'viewer';
        quoteCandidates.push({ priority, user: userLabel, text: rawText.slice(0, 80), len: rawText.length });
      }
    } else if (ev.type === 'gift') {
      const cnt = Math.max(1, nonNegNum(ev.repeatCount, 1));
      gifts++;
      diamonds += nonNegNum(ev.diamondCount, 0) * cnt;
      if (ev.giftName) {
        giftCounts.set(ev.giftName, (giftCounts.get(ev.giftName) || 0) + cnt);
      }
    } else if (ev.type === 'like') {
      likes += Math.max(1, nonNegNum(ev.likeCount, 1));
    } else if (ev.type === 'follow' || ev.type === 'social') {
      follows++;
    } else if (ev.type === 'share') {
      shares++;
    } else if (ev.type === 'subscribe' || ev.type === 'superFan') {
      subscribes++;
    }

    const uname = ev.user?.uniqueId || ev.user?.nickname;
    if (uname) {
      uniqueUsers.add(uname);
      userScores.set(uname, (userScores.get(uname) || 0) + score);
      if (ev.user?.profilePictureUrl && !userAvatars.has(uname)) {
        userAvatars.set(uname, ev.user.profilePictureUrl);
      }
    }
  }

  const topGift = [...giftCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const topUser = [...userScores.entries()].sort((a, b) => b[1] - a[1])[0];
  const topKeywords = [...keywordCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);

  quoteCandidates.sort((a, b) => b.priority - a.priority || b.len - a.len);
  const sampleQuotes = quoteCandidates.slice(0, 2).map(({ user, text }) => ({ user, text }));

  return {
    chats, gifts, likes, diamonds, follows, shares, subscribes,
    uniqueUsers: uniqueUsers.size,
    totalScore,
    clipCallouts,
    moodCounts,
    topGift: topGift ? { name: topGift[0], count: topGift[1] } : null,
    topUser: topUser ? {
      name: topUser[0],
      score: Math.round(topUser[1] * 10) / 10,
      avatar: userAvatars.get(topUser[0]) || null,
    } : null,
    topKeywords,
    sampleQuotes,
  };
}

function computeAudioStats(audioRmsBySec) {
  if (!Array.isArray(audioRmsBySec) || audioRmsBySec.length === 0) return null;
  const active = audioRmsBySec.filter((db) => Number.isFinite(db) && db > -70);
  if (active.length < 5) return null;
  const med = median(active);
  const mad = Math.max(median(active.map((db) => Math.abs(db - med))), 1.2);
  return { med, mad, activeCount: active.length };
}

function findAudioPeakInWindow(audioRmsBySec, fromSec, toSec, preset, precomputedStats = null) {
  if (!Array.isArray(audioRmsBySec) || audioRmsBySec.length === 0) return null;
  const stats = precomputedStats || computeAudioStats(audioRmsBySec);
  if (!stats) return null;
  const { med, mad } = stats;

  const start = Math.max(0, Math.floor(fromSec));
  const end = Math.min(audioRmsBySec.length - 1, Math.ceil(toSec));
  let bestSec = -1;
  let bestDb = -Infinity;
  for (let s = start; s <= end; s++) {
    const db = audioRmsBySec[s];
    if (!Number.isFinite(db) || db <= -26) continue;
    const z = (0.6745 * (db - med)) / mad;
    if (db >= med + preset.audioDbDelta && z >= preset.audioZ && db > bestDb) {
      bestDb = db;
      bestSec = s;
    }
  }
  return bestSec >= 0 ? { sec: bestSec, db: bestDb } : null;
}

function mergeSpikes(spikeBuckets, buckets, opts = {}) {
  if (!spikeBuckets.length) return [];
  const durationSec = Number.isFinite(opts.durationSec) && opts.durationSec > 0 ? opts.durationSec : MAX_ANALYSIS_DUR_SEC;
  const startMs = opts.startMs || 0;
  const preset = opts.preset || SENSITIVITY_PRESETS.balanced;
  const audioRmsBySec = opts.audioRmsBySec || null;
  const audioStats = opts.audioStats || computeAudioStats(audioRmsBySec);

  const sortedSpikes = [...spikeBuckets].sort((a, b) => a.idx - b.idx);
  const groups = [];
  let cur = null;
  const gapBuckets = Math.ceil(MERGE_GAP_SEC / BUCKET_SEC);
  for (const s of sortedSpikes) {
    if (!cur || s.idx - cur.lastIdx > gapBuckets) {
      cur = { firstIdx: s.idx, lastIdx: s.idx, members: [s] };
      groups.push(cur);
    } else {
      cur.lastIdx = Math.max(cur.lastIdx, s.idx);
      cur.members.push(s);
    }
  }

  return groups.map((g) => {
    const windowEvents = [];
    for (let idx = g.firstIdx; idx <= g.lastIdx; idx++) {
      for (const ev of buckets[idx].eventsInBucket) {
        windowEvents.push(ev);
      }
    }

    const stats = summarizeEventsForWindow(windowEvents);

    const minSec = Math.floor(buckets[g.firstIdx].startSec);
    const maxSec = Math.ceil(buckets[g.lastIdx].endSec);
    const spanLen = Math.max(1, maxSec - minSec);
    const secScores = new Array(spanLen).fill(0);
    for (const ev of windowEvents) {
      if (!ev.ts || !startMs) continue;
      const rel = Math.floor((ev.ts - startMs) / 1000) - minSec;
      if (rel >= 0 && rel < spanLen) {
        secScores[rel] += Number.isFinite(ev._effScore) ? ev._effScore : eventScore(ev);
      }
    }

    let bestRoll = -1;
    let bestOffset = 0;
    let maxSingleSecScore = 0;
    for (let s = 0; s < spanLen; s++) {
      if (secScores[s] > maxSingleSecScore) maxSingleSecScore = secScores[s];
      const roll = (secScores[s - 1] || 0) + secScores[s] + (secScores[s + 1] || 0);
      if (roll > bestRoll) {
        bestRoll = roll;
        bestOffset = s;
      }
    }

    let onsetSec = buckets[g.firstIdx].startSec;
    let tailSec = buckets[g.lastIdx].endSec;
    let peakSec = minSec + bestOffset;

    if (maxSingleSecScore > 0) {
      const activeThresh = maxSingleSecScore * 0.25;
      const firstActive = secScores.findIndex((v) => v >= activeThresh);
      if (firstActive >= 0) onsetSec = minSec + firstActive;
      let lastActive = spanLen - 1;
      while (lastActive > 0 && secScores[lastActive] === 0) lastActive--;
      tailSec = minSec + lastActive + 1;
    } else {
      const peakMember = g.members.reduce((p, c) => (c.score > p.score ? c : p), g.members[0]);
      peakSec = Math.round((buckets[peakMember.idx].startSec + buckets[peakMember.idx].endSec) / 2);
    }

    const peak = g.members.reduce((p, c) => (c.score > p.score ? c : p), g.members[0]);
    const peakBaseline = peak.baseline;
    const peakRatio = peak.ratio;
    const peakZ = peak.zScore || 0;

    const giftScore = stats.gifts * W_GIFT_BASE + stats.diamonds * W_DIAMOND;
    const subScore = stats.subscribes * W_SUBSCRIBE;
    const chatScore = stats.chats * W_CHAT;
    const totalMoodHits = Object.values(stats.moodCounts).reduce((a, b) => a + b, 0);

    let reason;
    if (giftScore > stats.totalScore * 0.45) reason = 'gift_spike';
    else if (subScore > stats.totalScore * 0.45 || stats.subscribes >= 3) reason = 'sub_spike';
    else if (chatScore >= stats.totalScore * 0.4 || totalMoodHits >= 3) reason = 'chat_spike';
    else reason = 'activity_spike';

    let mood = 'activity';
    if (reason === 'gift_spike') mood = 'gift';
    else if (reason === 'sub_spike') mood = 'sub';
    else {
      const topMood = Object.entries(stats.moodCounts).sort((a, b) => b[1] - a[1])[0];
      if (topMood && topMood[1] >= 2) mood = topMood[0];
    }

    const audioMatch = findAudioPeakInWindow(audioRmsBySec, onsetSec - 10, peakSec + 2, preset, audioStats);
    const hasAudioPeak = !!audioMatch;
    if (audioMatch) {
      onsetSec = Math.min(onsetSec, audioMatch.sec);
    }

    const prePad = reason === 'chat_spike' ? 9 : (reason === 'gift_spike' || reason === 'sub_spike' ? 6 : 7);
    const postPad = reason === 'chat_spike' ? 11 : 13;

    let startSec = Math.max(0, onsetSec - prePad);
    let rawEnd = Math.min(durationSec, tailSec + postPad);
    if (rawEnd - startSec > MAX_CLIP_SEC) {
      if (peakSec > startSec + MAX_CLIP_SEC - 5) {
        startSec = Math.max(0, Math.min(peakSec - Math.floor(MAX_CLIP_SEC * 0.65), rawEnd - MAX_CLIP_SEC));
      }
      rawEnd = Math.min(durationSec, startSec + MAX_CLIP_SEC);
    }
    let endSec = Math.min(durationSec, Math.max(startSec + MIN_CLIP_SEC, rawEnd));
    if (endSec - startSec < MIN_CLIP_SEC && durationSec >= MIN_CLIP_SEC) {
      startSec = Math.max(0, endSec - MIN_CLIP_SEC);
    }

    const confidence = Math.min(
      99,
      Math.round(
        25 +
        Math.min(35, peakRatio * 7) +
        Math.min(20, Math.max(0, peakZ) * 4) +
        Math.min(12, stats.uniqueUsers * 1.5) +
        (hasAudioPeak ? 12 : 0) +
        (stats.clipCallouts > 0 ? 10 : 0),
      ),
    );

    return {
      id: `h_${Math.floor(startSec)}`,
      startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(endSec * 10) / 10,
      peakSec: Math.round(peakSec * 10) / 10,
      score: Math.round(stats.totalScore * 10) / 10,
      peakScore: Math.round(peak.score * 10) / 10,
      baseline: Math.round(peakBaseline * 10) / 10,
      ratio: Math.round(peakRatio * 10) / 10,
      confidence,
      reason,
      mood,
      hasAudioPeak,
      summary: {
        chats: stats.chats,
        gifts: stats.gifts,
        likes: stats.likes,
        diamonds: stats.diamonds,
        follows: stats.follows,
        shares: stats.shares,
        subscribes: stats.subscribes,
        uniqueUsers: stats.uniqueUsers,
        topGift: stats.topGift,
        topUser: stats.topUser,
        topKeywords: stats.topKeywords,
        sampleQuotes: stats.sampleQuotes,
      },
    };
  })
  .sort((a, b) => b.score - a.score)
  .slice(0, MAX_HIGHLIGHTS)
  .sort((a, b) => a.startSec - b.startSec);
}

function findPkWindows(events, startMs, audioRmsBySec = null, preset = SENSITIVITY_PRESETS.balanced, audioStats = null, durationSec = MAX_ANALYSIS_DUR_SEC) {
  const opens = [];
  const windows = [];

  const closeWindow = (open, endTs, opts) => {
    const duration = (endTs - open.ts) / 1000;
    if (!Number.isFinite(duration) || duration <= 0) return;
    windows.push({
      startTs: open.ts,
      endTs,
      battleId: open.battleId,
      battleUsers: open.battleUsers || [],
      durationSec: duration,
      explicitEnd: !!opts?.explicitEnd,
    });
  };

  for (const ev of events) {
    if (!ev.ts) continue;
    if (ev.type === 'pkStart') {
      opens.push({
        ts: ev.ts,
        battleId: ev.battleId || null,
        battleUsers: Array.isArray(ev.battleUsers) ? ev.battleUsers : [],
      });
    } else if (ev.type === 'pkEnd') {
      let matchIdx = -1;
      if (ev.battleId) {
        matchIdx = opens.findIndex((o) => o.battleId === ev.battleId);
      }
      if (matchIdx === -1 && opens.length > 0) matchIdx = opens.length - 1;
      if (matchIdx >= 0) {
        const open = opens.splice(matchIdx, 1)[0];
        closeWindow(open, ev.ts, { explicitEnd: true });
      }
    }
  }
  if (opens.length > 0) {
    const lastTs = events[events.length - 1]?.ts || Date.now();
    for (const open of opens) closeWindow(open, lastTs, { explicitEnd: false });
  }

  const candidates = [];
  for (const w of windows) {
    const startSecRaw = (w.startTs - startMs) / 1000;
    const endSecRaw = (w.endTs - startMs) / 1000;
    if (!Number.isFinite(startSecRaw) || !Number.isFinite(endSecRaw)) continue;

    const padStart = Math.max(0, startSecRaw - PK_PRE_PAD_SEC);
    let padEnd = Math.min(durationSec, endSecRaw + PK_POST_PAD_SEC);
    const dur = padEnd - padStart;
    if (dur < PK_MIN_DUR_SEC) continue;
    if (dur > PK_MAX_DUR_SEC) padEnd = padStart + PK_MAX_DUR_SEC;

    const winEvents = events.filter((ev) => ev.ts && ev.ts >= w.startTs && ev.ts <= w.endTs);
    const stats = summarizeEventsForWindow(winEvents);
    const opponents = (w.battleUsers || [])
      .map((u) => u?.nickname || u?.uniqueId)
      .filter(Boolean);
    const audioMatch = findAudioPeakInWindow(audioRmsBySec, padStart, padEnd, preset, audioStats);

    candidates.push({
      id: `pk_${Math.floor(padStart)}`,
      startSec: Math.round(padStart * 10) / 10,
      endSec: Math.round(padEnd * 10) / 10,
      peakSec: Math.round(((padStart + padEnd) / 2) * 10) / 10,
      score: Math.round(stats.totalScore * 10) / 10,
      peakScore: Math.round(stats.totalScore * 10) / 10,
      baseline: 0,
      ratio: 0,
      confidence: Math.min(99, Math.round(70 + Math.min(20, Math.sqrt(stats.totalScore) * 1.5) + (audioMatch ? 8 : 0))),
      reason: 'pk_battle',
      mood: 'pk',
      hasAudioPeak: !!audioMatch,
      pk: {
        battleId: w.battleId,
        opponents,
        durationSec: Math.round(w.durationSec * 10) / 10,
        explicitEnd: w.explicitEnd,
      },
      summary: {
        chats: stats.chats,
        gifts: stats.gifts,
        likes: stats.likes,
        diamonds: stats.diamonds,
        follows: stats.follows,
        shares: stats.shares,
        subscribes: stats.subscribes,
        uniqueUsers: stats.uniqueUsers,
        topGift: stats.topGift,
        topUser: stats.topUser,
        topKeywords: stats.topKeywords,
        sampleQuotes: stats.sampleQuotes,
      },
    });
  }
  return candidates;
}

function dedupeSpikesAgainstPks(spikeCandidates, pkCandidates) {
  if (pkCandidates.length === 0) return spikeCandidates;
  return spikeCandidates.filter((s) => {
    return !pkCandidates.some((p) => s.startSec >= p.startSec && s.endSec <= p.endSec);
  });
}

function findAudioOnlyCandidates(audioRmsBySec, existingCandidates, durationSec, preset = SENSITIVITY_PRESETS.balanced, precomputedStats = null) {
  const stats = precomputedStats || computeAudioStats(audioRmsBySec);
  if (!stats || stats.activeCount < 10) return [];

  const { med, mad } = stats;
  const thresholdDb = med + preset.audioDbDelta;

  const loudSecs = [];
  for (let s = 0; s < audioRmsBySec.length; s++) {
    const db = audioRmsBySec[s];
    if (!Number.isFinite(db) || db <= -26) continue;
    const z = (0.6745 * (db - med)) / mad;
    if (db >= thresholdDb && z >= preset.audioZ) {
      loudSecs.push({ sec: s, db, delta: db - med, z });
    }
  }
  if (loudSecs.length === 0) return [];

  const clusters = [];
  let cur = null;
  for (const item of loudSecs) {
    if (!cur || item.sec - cur.lastSec > 15) {
      cur = { firstSec: item.sec, lastSec: item.sec, items: [item] };
      clusters.push(cur);
    } else {
      cur.lastSec = item.sec;
      cur.items.push(item);
    }
  }

  const out = [];
  for (const cl of clusters) {
    const peak = cl.items.reduce((p, c) => (c.db > p.db ? c : p), cl.items[0]);
    let startSec = Math.max(0, cl.firstSec - 5);
    let rawEnd = Math.min(durationSec, cl.lastSec + 10);
    if (rawEnd - startSec > MAX_CLIP_SEC) {
      if (peak.sec > startSec + MAX_CLIP_SEC - 5) {
        startSec = Math.max(0, Math.min(peak.sec - Math.floor(MAX_CLIP_SEC * 0.65), rawEnd - MAX_CLIP_SEC));
      }
      rawEnd = Math.min(durationSec, startSec + MAX_CLIP_SEC);
    }
    let endSec = Math.min(durationSec, Math.max(startSec + MIN_CLIP_SEC, rawEnd));
    if (endSec - startSec < MIN_CLIP_SEC && durationSec >= MIN_CLIP_SEC) {
      startSec = Math.max(0, endSec - MIN_CLIP_SEC);
    }

    const overlapsExisting = existingCandidates.some((c) => {
      const ov = Math.min(endSec, c.endSec) - Math.max(startSec, c.startSec);
      return ov >= 5;
    });
    if (overlapsExisting) continue;

    const score = Math.round(peak.delta * 3 + cl.items.length * 2);
    const ratio = Math.round((peak.delta / Math.max(2, preset.audioDbDelta)) * 10) / 10;
    const confidence = Math.min(95, Math.round(45 + peak.delta * 3.5 + Math.min(18, peak.z * 3)));

    out.push({
      id: `a_${Math.floor(startSec)}`,
      startSec: Math.round(startSec * 10) / 10,
      endSec: Math.round(endSec * 10) / 10,
      peakSec: peak.sec,
      score,
      peakScore: Math.round(peak.delta * 10) / 10,
      baseline: Math.round(med * 10) / 10,
      ratio: Math.max(1.5, ratio),
      confidence,
      reason: 'audio_spike',
      mood: 'audio',
      hasAudioPeak: true,
      summary: {
        chats: 0, gifts: 0, likes: 0, diamonds: 0, follows: 0, shares: 0, subscribes: 0,
        uniqueUsers: 0,
        topGift: null,
        topUser: null,
        topKeywords: [`+${Math.round(peak.delta * 10) / 10}dB`],
        sampleQuotes: [],
      },
    });
  }

  return out.sort((a, b) => b.score - a.score).slice(0, 8);
}

module.exports = {
  SENSITIVITY_PRESETS,
  getSensitivityPreset,
  MAX_CUT_SEC,
  isBotOrCommand,
  classifyChatReaction,
  nonNegNum,
  median,
  eventScore,
  bucketize,
  findSpikeBuckets,
  topMomentBuckets,
  summarizeEventsForWindow,
  computeAudioStats,
  findAudioPeakInWindow,
  mergeSpikes,
  findPkWindows,
  dedupeSpikesAgainstPks,
  findAudioOnlyCandidates,
};
