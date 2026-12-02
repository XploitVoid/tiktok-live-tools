// lib/providers/chat/youtube-chat.js — YouTube Live Chat (youtubei/v1/live_chat/get_live_chat) poller & parser.

const fs = require('fs');
const { EventEmitter } = require('node:events');
const { stripControlChars, safeError } = require('../../utils/paths');

const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const DEFAULT_CLIENT_VERSION = '2.20250101.01.00';
const RING_BUFFER_SIZE = 500;
const SEEN_ID_MAX = 1000;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;

function runsToText(obj) {
  if (!obj) return '';
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (!Array.isArray(obj.runs)) return '';
  return obj.runs
    .map((r) => {
      if (!r) return '';
      if (typeof r.text === 'string') return r.text;
      if (r.emoji) {
        return r.emoji.shortcuts?.[0] || (r.emoji.isCustomEmoji ? `:${r.emoji.emojiId || 'emoji'}:` : r.emoji.emojiId) || '';
      }
      return '';
    })
    .join('');
}

function estimateSuperChatDiamonds(amountText) {
  const s = String(amountText || '').trim();
  if (!s) return 100;
  const isEuroDecimal = /,\d{2}(?:\s|$)/.test(s) && !/\.\d{2}(?:\s|$)/.test(s);
  const normalized = isEuroDecimal ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const numM = normalized.match(/(\d+(?:\.\d+)?)/);
  if (!numM) return 100;
  const val = Number(numM[1]);
  if (!Number.isFinite(val) || val <= 0) return 100;

  if (/^(?:US)?\$|USD|€|£|EUR|GBP|A\$|CA\$|SGD/i.test(s)) {
    return Math.max(10, Math.round(val * 100));
  }
  if (/฿|THB|NT\$|TWD|MX\$|₱|PHP/i.test(s)) {
    return Math.max(10, Math.round(val * 3));
  }
  if (/¥|￥|JPY|₩|KRW|₫|VND/i.test(s)) {
    return Math.max(10, Math.round(val * 0.7));
  }
  return Math.max(10, Math.round(val * 10));
}

function extractYouTubeAuthor(r) {
  const nickname = stripControlChars(runsToText(r?.authorName) || '', 80) || '?';
  const channelId = r?.authorExternalChannelId ? String(r.authorExternalChannelId) : undefined;
  const photos = r?.authorPhoto?.thumbnails;
  const avatar = Array.isArray(photos) && photos.length ? photos[photos.length - 1]?.url : undefined;
  return {
    uniqueId: nickname,
    nickname,
    userId: channelId,
    profilePictureUrl: avatar,
  };
}

function uSecToMs(uSec) {
  const n = Number(uSec);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  return Math.floor(n / 1000);
}

function parseYouTubeChatAction(action) {
  const item = action?.addChatItemAction?.item;
  if (!item || typeof item !== 'object') return null;

  if (item.liveChatTextMessageRenderer) {
    const r = item.liveChatTextMessageRenderer;
    const comment = stripControlChars(runsToText(r.message), 500);
    if (!comment) return null;
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'chat',
        user: extractYouTubeAuthor(r),
        comment,
      },
    };
  }

  if (item.liveChatPaidMessageRenderer) {
    const r = item.liveChatPaidMessageRenderer;
    const amount = stripControlChars(runsToText(r.purchaseAmountText), 40);
    const comment = stripControlChars(runsToText(r.message), 500);
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'gift',
        user: extractYouTubeAuthor(r),
        giftName: amount ? `Super Chat (${amount})` : 'Super Chat',
        repeatCount: 1,
        diamondCount: estimateSuperChatDiamonds(amount),
        comment,
      },
    };
  }

  if (item.liveChatPaidStickerRenderer) {
    const r = item.liveChatPaidStickerRenderer;
    const amount = stripControlChars(runsToText(r.purchaseAmountText), 40);
    const label = stripControlChars(r.sticker?.accessibility?.accessibilityData?.label || '', 120);
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'gift',
        user: extractYouTubeAuthor(r),
        giftName: amount ? `Super Sticker (${amount})` : 'Super Sticker',
        repeatCount: 1,
        diamondCount: estimateSuperChatDiamonds(amount),
        comment: label,
      },
    };
  }

  if (item.liveChatMembershipItemRenderer) {
    const r = item.liveChatMembershipItemRenderer;
    const subtext = stripControlChars(
      runsToText(r.headerSubtext) || runsToText(r.headerPrimaryText) || runsToText(r.message) || 'Member',
      160,
    );
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'subscribe',
        user: extractYouTubeAuthor(r),
        label: subtext,
      },
    };
  }

  if (item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer) {
    const r = item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer;
    const hdr = r.header?.liveChatSponsorshipsHeaderRenderer || {};
    const nickname = stripControlChars(runsToText(hdr.authorName) || 'Member', 80);
    const photos = hdr.authorPhoto?.thumbnails;
    const avatar = Array.isArray(photos) && photos.length ? photos[photos.length - 1]?.url : undefined;
    const label = stripControlChars(runsToText(hdr.primaryText) || 'Gifted Memberships', 160);
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'subscribe',
        user: {
          uniqueId: nickname,
          nickname,
          userId: r.authorExternalChannelId ? String(r.authorExternalChannelId) : undefined,
          profilePictureUrl: avatar,
        },
        label,
      },
    };
  }

  if (item.liveChatSponsorshipsGiftRedemptionAnnouncementRenderer) {
    const r = item.liveChatSponsorshipsGiftRedemptionAnnouncementRenderer;
    const label = stripControlChars(runsToText(r.message) || 'Received Gifted Membership', 160);
    return {
      msgId: r.id || null,
      ts: uSecToMs(r.timestampUsec),
      event: {
        type: 'subscribe',
        user: extractYouTubeAuthor(r),
        label,
      },
    };
  }

  if (item.giftMessageViewModel) {
    const g = item.giftMessageViewModel;
    const nickname = stripControlChars(
      g.authorName?.content || runsToText(g.authorName) || 'Viewer',
      80,
    );
    const thumbList = g.authorPhoto?.image?.sources || g.authorPhoto?.thumbnails || [];
    const avatar = Array.isArray(thumbList) && thumbList.length ? thumbList[thumbList.length - 1]?.url : undefined;
    const text = stripControlChars(
      g.text?.content || runsToText(g.text) || g.giftName?.content || 'YouTube Gift',
      80,
    );
    const jewels = Number(g.jewelsCount ?? g.amount ?? 0);
    return {
      msgId: g.id || null,
      ts: uSecToMs(g.timestampUsec),
      event: {
        type: 'gift',
        user: {
          uniqueId: nickname,
          nickname,
          userId: g.authorExternalChannelId ? String(g.authorExternalChannelId) : undefined,
          profilePictureUrl: avatar,
        },
        giftName: text || 'YouTube Gift',
        repeatCount: 1,
        diamondCount: Number.isFinite(jewels) && jewels > 0 ? jewels : 100,
      },
    };
  }

  return null;
}

function createYouTubeChatSession({
  normalizeUsername,
  getSafeYouTubeCookie,
  defaultHttpRequest,
  fetchLiveStatus,
}) {
  return class YouTubeChatSession extends EventEmitter {
    constructor(username, { chatEvents, fetchImpl, apiKey, continuation, clientVersion } = {}) {
      super();
      this.platform = 'youtube';
      this.username = normalizeUsername(username) || String(username || '').trim();
      this.chatEvents = chatEvents || null;
      this.fetchImpl = fetchImpl || null;
      this.apiKey = apiKey || null;
      this.continuation = continuation || null;
      this.clientVersion = clientVersion || DEFAULT_CLIENT_VERSION;
      this.events = [];
      this.nextId = 1;
      this.viewerCount = null;
      this.startedAt = null;
      this.state = 'idle';
      this.error = null;
      this.writers = new Set();
      this.listeners = new Set();
      this.manualClose = false;
      this.uiActive = false;
      this.recorderRefs = 0;
      this.accountId = null;
      this.usedAuth = false;
      this.roomId = null;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this._pollTimer = null;
      this._viewerTimer = null;
      this._abortCtrl = null;
      this._connectPromise = null;
      this._connectSeq = 0;
      this._consecutivePollErrors = 0;
      this._seenMsgIds = new Set();
      this.health = {
        reconnectCount: 0,
        lastConnectedAt: null,
        lastDisconnectedAt: null,
        totalEventsReceived: 0,
        errorsCount: 0,
        lastError: null,
        lastEventAt: null,
      };
    }

    _emitState() {
      this.chatEvents?.emit('state', {
        platform: 'youtube',
        username: this.username,
        session: this.info(),
      });
    }

    _clearPollTimer() {
      if (this._stabilityTimer) {
        clearTimeout(this._stabilityTimer);
        this._stabilityTimer = null;
      }
      if (this._pollTimer) {
        clearTimeout(this._pollTimer);
        this._pollTimer = null;
      }
      if (this._viewerTimer) {
        clearInterval(this._viewerTimer);
        this._viewerTimer = null;
      }
      if (this._abortCtrl) {
        try { this._abortCtrl.abort(); } catch {}
        this._abortCtrl = null;
      }
    }

    async _refreshViewerCount() {
      if (this.fetchImpl || this.manualClose || this.state !== 'connected') return;
      try {
        const data = await fetchLiveStatus(this.username, { noCache: true, useYtDlpFallback: false, accountId: this.accountId || null });
        if (this.manualClose || this.state !== 'connected') return;
        if (data?.viewerCount != null && data.viewerCount !== this.viewerCount) {
          this.viewerCount = data.viewerCount;
          this._emitState();
        }
      } catch {}
    }

    _trackSeenId(msgId) {
      if (!msgId) return true;
      if (this._seenMsgIds.has(msgId)) return false;
      if (this._seenMsgIds.size >= SEEN_ID_MAX) {
        this._seenMsgIds.delete(this._seenMsgIds.values().next().value);
      }
      this._seenMsgIds.add(msgId);
      return true;
    }

    _schedulePoll(delayMs = 3000) {
      if (this.manualClose || this.state !== 'connected' || !this.hasConsumers() || !this.continuation) return;
      if (this._pollTimer) clearTimeout(this._pollTimer);
      this._pollTimer = setTimeout(() => {
        this._pollTimer = null;
        this._pollOnce().catch(() => {});
      }, Math.max(200, delayMs));
      this._pollTimer.unref?.();
    }

    async _pollOnce() {
      if (this.manualClose || this.state !== 'connected' || !this.hasConsumers()) return;
      if (!this.apiKey || !this.continuation) return;

      const seq = this._connectSeq;
      const requester = typeof this.fetchImpl === 'function' ? this.fetchImpl : defaultHttpRequest;
      const ctrl = new AbortController();
      this._abortCtrl = ctrl;

      let nextDelay = 3000;
      try {
        const res = await requester(
          `${YOUTUBE_ORIGIN}/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(this.apiKey)}`,
          {
            method: 'POST',
            accountId: this.accountId || null,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              context: {
                client: {
                  clientName: 'WEB',
                  clientVersion: this.clientVersion || DEFAULT_CLIENT_VERSION,
                  hl: 'en',
                  gl: 'US',
                },
              },
              continuation: this.continuation,
            }),
            signal: ctrl.signal,
          },
        );
        if (this._abortCtrl === ctrl) this._abortCtrl = null;
        if (this.manualClose || this._connectSeq !== seq || this.state !== 'connected') return;
        if (!res?.ok || !res.text) {
          throw new Error(`YouTube live chat HTTP ${res?.status || 0}`);
        }

        const data = JSON.parse(res.text);
        const chatCont = data?.continuationContents?.liveChatContinuation;
        if (!chatCont) {
          this.continuation = null;
          this._clearPollTimer();
          this.state = 'closed';
          this._emitState();
          return;
        }

        const actions = Array.isArray(chatCont.actions) ? chatCont.actions : [];
        for (const action of actions) {
          const parsed = parseYouTubeChatAction(action);
          if (!parsed) continue;
          if (!this._trackSeenId(parsed.msgId)) continue;
          const { type, ...rest } = parsed.event;
          this.push(type, rest, parsed.ts);
        }

        const contList = Array.isArray(chatCont.continuations) ? chatCont.continuations : [];
        let nextCont = null;
        let rawTimeoutMs = 3000;
        for (const c of contList) {
          const obj = c?.invalidationContinuationData || c?.timedContinuationData || c?.reloadContinuationData;
          if (obj?.continuation) {
            nextCont = obj.continuation;
            if (obj.timeoutMs) rawTimeoutMs = Number(obj.timeoutMs);
            break;
          }
        }

        this.continuation = nextCont;
        this._consecutivePollErrors = 0;
        if (this.reconnectAttempts > 0 && this.health.lastConnectedAt && Date.now() - this.health.lastConnectedAt >= 30_000) {
          this.reconnectAttempts = 0;
        }
        nextDelay = Math.min(15_000, Math.max(1000, Number.isFinite(rawTimeoutMs) ? rawTimeoutMs : 3000));
      } catch (err) {
        if (this._abortCtrl === ctrl) this._abortCtrl = null;
        if (this.manualClose || this._connectSeq !== seq || this.state !== 'connected') return;
        this._consecutivePollErrors++;
        this.error = safeError(err) || 'YouTube chat poll failed';
        this.health.errorsCount++;
        this.health.lastError = { message: this.error, at: Date.now() };
        if (this._consecutivePollErrors >= 5) {
          this.continuation = null;
          this._clearPollTimer();
          this.health.lastDisconnectedAt = Date.now();
          if (this.hasConsumers()) {
            this.state = 'reconnecting';
            this._emitState();
            this._scheduleReconnect();
          } else {
            this.state = 'closed';
            this._emitState();
          }
          return;
        }
        nextDelay = 5000;
      }

      if (this.manualClose || this._connectSeq !== seq || this.state !== 'connected') return;

      if (!this.continuation) {
        this._clearPollTimer();
        this.state = 'closed';
        this._emitState();
        return;
      }

      this._schedulePoll(nextDelay);
    }

    _scheduleReconnect() {
      if (this.manualClose || !this.hasConsumers()) return;
      if (this.reconnectTimer) return;
      if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        this._clearPollTimer();
        this.state = 'error';
        this._emitState();
        return;
      }
      const idx = Math.min(this.reconnectAttempts, RECONNECT_DELAYS.length - 1);
      const delay = RECONNECT_DELAYS[idx];
      this.reconnectAttempts++;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.manualClose || !this.hasConsumers() || this.state === 'connected') return;
        this.state = 'reconnecting';
        this.connect().catch(() => {
          if (this.manualClose || !this.hasConsumers() || this.state === 'connected') return;
          this.state = 'reconnecting';
          this._emitState();
          this._scheduleReconnect();
        });
      }, delay);
      this.reconnectTimer.unref?.();
    }

    push(type, payload, customTs = null) {
      const ts = Number.isFinite(customTs) && customTs > 0 ? customTs : Date.now();
      const ev = { id: this.nextId++, ts, type, ...payload };
      this.events.push(ev);
      while (this.events.length > RING_BUFFER_SIZE) this.events.shift();
      for (const w of this.writers) {
        try { w.write(JSON.stringify(ev) + '\n'); } catch {}
      }
      for (const fn of this.listeners) {
        try { fn(ev); } catch {}
      }
      this.health.totalEventsReceived++;
      this.health.lastEventAt = ev.ts;
      this.chatEvents?.emit('event', {
        platform: 'youtube',
        username: this.username,
        event: ev,
        session: this.info(),
      });
    }

    teardownForStealth() {
      this._connectSeq++;
      this._connectPromise = null;
      this.manualClose = false;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this._clearPollTimer();
      this.usedAuth = false;
      this.accountId = null;
      this.continuation = null;
      this.apiKey = null;
      this.state = this.hasConsumers() ? 'reconnecting' : 'closed';
      this._emitState();
    }

    async connect() {
      if (this.state === 'connected') return;
      if (this._connectPromise) return this._connectPromise;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      const seq = ++this._connectSeq;
      this.manualClose = false;
      this.state = 'connecting';
      this.error = null;
      this._emitState();

      const p = (async () => {
        this.usedAuth = Boolean(getSafeYouTubeCookie({ accountId: this.accountId }));
        if (!this.continuation || !this.apiKey || this.reconnectAttempts > 0) {
          const status = await fetchLiveStatus(this.username, {
            noCache: true,
            fetchImpl: this.fetchImpl || undefined,
            useYtDlpFallback: false,
            accountId: this.accountId || null,
          });
          if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
          if (!status.isLive || !status.liveChatContinuation || !status.apiKey) {
            throw new Error('YouTube live chat unavailable or stream is offline');
          }
          this.apiKey = status.apiKey;
          this.continuation = status.liveChatContinuation;
          this.clientVersion = status.clientVersion || DEFAULT_CLIENT_VERSION;
          this.roomId = status.videoId || this.roomId;
          if (status.viewerCount != null) this.viewerCount = status.viewerCount;
        }

        if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');

        this._consecutivePollErrors = 0;
        this.state = 'connected';
        this.startedAt = this.startedAt || Date.now();
        if (this.reconnectAttempts > 0) this.health.reconnectCount++;
        this.health.lastConnectedAt = Date.now();
        if (this._stabilityTimer) clearTimeout(this._stabilityTimer);
        this._stabilityTimer = setTimeout(() => {
          this._stabilityTimer = null;
          if (!this.manualClose && this.state === 'connected' && this._connectSeq === seq) {
            this.reconnectAttempts = 0;
          }
        }, 30_000);
        this._stabilityTimer.unref?.();
        if (!this.fetchImpl) {
          if (this._viewerTimer) clearInterval(this._viewerTimer);
          this._viewerTimer = setInterval(() => { void this._refreshViewerCount(); }, 60_000);
          this._viewerTimer.unref?.();
        }
        this._emitState();

        this._schedulePoll(50);
      })()
        .catch((err) => {
          if (!this.manualClose && this._connectSeq === seq) {
            this.error = safeError(err) || 'YouTube live chat failed';
            this.state = 'error';
            this.health.errorsCount++;
            this.health.lastError = { message: this.error, at: Date.now() };
            this._emitState();
          }
          throw err;
        })
        .finally(() => {
          if (this._connectPromise === p) {
            this._connectPromise = null;
          }
        });

      this._connectPromise = p;
      return p;
    }

    attachFile(filePath) {
      const stream = fs.createWriteStream(filePath, { flags: 'a' });
      stream.on('error', (e) => {
        console.warn(`[chat] writer error for youtube:${this.username}:`, safeError(e));
        this.writers.delete(stream);
      });
      this.writers.add(stream);
      return stream;
    }

    detachFile(stream) {
      if (!stream) return;
      this.writers.delete(stream);
      try { stream.end(); } catch {}
    }

    hasConsumers() {
      return this.uiActive || this.recorderRefs > 0 || this.writers.size > 0 || this.listeners.size > 0;
    }

    disconnect() {
      this._connectSeq++;
      this.manualClose = true;
      this.uiActive = false;
      this.recorderRefs = 0;
      this._connectPromise = null;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this._clearPollTimer();
      for (const w of this.writers) { try { w.end(); } catch {} }
      this.writers.clear();
      this.listeners.clear();
      this.state = 'closed';
      this._emitState();
    }

    snapshot(sinceId = 0) {
      return sinceId ? this.events.filter((e) => e.id > sinceId) : [...this.events];
    }

    info() {
      return {
        platform: 'youtube',
        username: this.username,
        state: this.state,
        error: this.error,
        viewerCount: this.viewerCount,
        startedAt: this.startedAt,
        eventCount: this.events.length,
        lastEventId: this.nextId - 1,
        hasFileWriter: this.writers.size > 0,
        health: this.health,
      };
    }
  };
}

module.exports = {
  runsToText,
  estimateSuperChatDiamonds,
  extractYouTubeAuthor,
  uSecToMs,
  parseYouTubeChatAction,
  createYouTubeChatSession,
};
