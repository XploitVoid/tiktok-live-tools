// lib/providers/chat/kick-chat.js — Kick Pusher / Centrifugo WebSocket chat client.

const fs = require('fs');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { getProxyAgent } = require('../../proxy-config');
const { stripControlChars, safeError, MAX_HTTP_HEADER_SIZE } = require('../../utils/paths');

const KICK_WS_URL =
  process.env.KICK_WS_URL ||
  process.env.KICK_PUSHER_URL ||
  'wss://realtime.us-east-1.platform.kick.com/connection/websocket';
const KICK_REALTIME_AUTH_URL = 'https://web.kick.com/api/v1/realtime/auth/connection';

const RING_BUFFER_SIZE = 500;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;

function formatKickEmotes(text) {
  return String(text || '').replace(/\[emote:\d+:([A-Za-z0-9_+-]+)\]/g, ':$1:');
}

function extractKickUser(sender) {
  const nick = stripControlChars(sender?.username || sender?.slug || '?', 80) || '?';
  const uid = stripControlChars(sender?.slug || sender?.username || nick, 80).toLowerCase() || '?';
  return {
    uniqueId: uid,
    nickname: nick,
    userId: sender?.id ? String(sender.id) : undefined,
  };
}

function parseKickPusherMessage(raw) {
  let frame;
  try {
    frame = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!frame || typeof frame !== 'object') return null;

  // Unwrap Centrifugo push envelope: { push: { channel, pub: { data: { event, data } } } }
  if (frame.push && frame.push.pub && frame.push.pub.data) {
    frame = frame.push.pub.data;
    if (typeof frame === 'string') {
      try { frame = JSON.parse(frame); } catch { return null; }
    }
  }
  if (!frame || typeof frame !== 'object' || !frame.event) return null;

  const eventName = String(frame.event);
  if (eventName === 'pusher:ping') {
    return { command: 'PING', events: [] };
  }

  let data = frame.data;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { return { command: eventName, events: [] }; }
  }
  if (!data || typeof data !== 'object') {
    return { command: eventName, events: [] };
  }

  const events = [];
  if (eventName === 'App\\Events\\ChatMessageEvent' || eventName.endsWith('\\ChatMessageEvent')) {
    const comment = stripControlChars(formatKickEmotes(data.content || ''), 500);
    if (comment) {
      events.push({
        type: 'chat',
        user: extractKickUser(data.sender),
        comment,
      });
    }
  } else if (eventName === 'App\\Events\\SubscriptionEvent' || eventName.endsWith('\\SubscriptionEvent')) {
    const months = Number(data.months) || 1;
    const uname = stripControlChars(data.username || 'Subscriber', 80);
    events.push({
      type: 'subscribe',
      user: { uniqueId: uname.toLowerCase(), nickname: uname },
      label: months > 1 ? `Subscribed (${months} months)` : 'Subscribed',
    });
  } else if (eventName === 'App\\Events\\GiftedSubscriptionsEvent' || eventName.endsWith('\\GiftedSubscriptionsEvent')) {
    const recipients = Array.isArray(data.gifted_usernames)
      ? data.gifted_usernames.map((u) => stripControlChars(String(u ?? ''), 80)).filter(Boolean)
      : [];
    const count = Math.max(1, recipients.length > 0 ? recipients.length : (Number(data.quantity) || 1));
    const gifter = stripControlChars(data.gifter_username || 'Anonymous', 80) || 'Anonymous';
    events.push({
      type: 'gift',
      user: { uniqueId: gifter.toLowerCase(), nickname: gifter },
      giftName: 'Gifted Subs',
      repeatCount: count,
      diamondCount: 500,
      comment: recipients.length
        ? `Gifted to ${recipients.slice(0, 3).join(', ')}${recipients.length > 3 ? '…' : ''}`
        : '',
    });
  } else if (eventName === 'App\\Events\\PinnedMessageCreatedEvent' || eventName.endsWith('\\PinnedMessageCreatedEvent')) {
    const msg = data.message || {};
    const pinnedText = stripControlChars(formatKickEmotes(msg.content || ''), 300);
    if (pinnedText) {
      events.push({
        type: 'roomPin',
        action: 'pin',
        pinnedText,
        pinnedUser: extractKickUser(msg.sender),
      });
    }
  }

  return { command: eventName, events };
}

function createKickChatSession({ normalizeUsername, defaultHttpRequest, fetchLiveStatus }) {
  return class KickChatSession extends EventEmitter {
    constructor(username, { chatEvents, wsFactory, fetchImpl, chatroomId } = {}) {
      super();
      this.platform = 'kick';
      this.username = normalizeUsername(username) || String(username || '').trim().toLowerCase();
      this.chatEvents = chatEvents || null;
      this.wsFactory = wsFactory || null;
      this.fetchImpl = fetchImpl || null;
      this.chatroomId = chatroomId ? String(chatroomId) : null;
      this.events = [];
      this.nextId = 1;
      this.viewerCount = null;
      this.startedAt = null;
      this.state = 'idle';
      this.error = null;
      this.writers = new Set();
      this.listeners = new Set();
      this.ws = null;
      this.manualClose = false;
      this.uiActive = false;
      this.recorderRefs = 0;
      this.accountId = null;
      this.usedAuth = false;
      this.roomId = this.chatroomId;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this._pingTimer = null;
      this._viewerTimer = null;
      this._refreshTimer = null;
      this._centrifugoCmdId = 10;
      this._connectTimer = null;
      this._connectReject = null;
      this._connectPromise = null;
      this._connectSeq = 0;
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
        platform: 'kick',
        username: this.username,
        session: this.info(),
      });
    }

    _cleanupWs() {
      if (this._stabilityTimer) {
        clearTimeout(this._stabilityTimer);
        this._stabilityTimer = null;
      }
      if (this._pingTimer) {
        clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
      if (this._viewerTimer) {
        clearInterval(this._viewerTimer);
        this._viewerTimer = null;
      }
      if (this._refreshTimer) {
        clearTimeout(this._refreshTimer);
        this._refreshTimer = null;
      }
      if (!this.ws) return;
      try { this.ws.removeAllListeners?.(); } catch {}
      try { this.ws.on?.('error', () => {}); } catch {}
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.close?.();
        } else {
          this.ws.terminate?.();
        }
      } catch {}
      this.ws = null;
    }

    async _refreshViewerCount() {
      if (this.wsFactory || this.manualClose || this.state !== 'connected') return;
      try {
        const data = await fetchLiveStatus(this.username, { noCache: true, useYtDlpFallback: false, accountId: this.accountId || null });
        if (this.manualClose || this.state !== 'connected') return;
        const viewers = data?.livestream?.viewer_count ?? data?.livestream?.viewers;
        if (viewers != null && viewers !== this.viewerCount) {
          this.viewerCount = viewers;
          this._emitState();
        }
      } catch {}
    }

    async _fetchRealtimeToken() {
      if (this.wsFactory && !this.fetchImpl) return '';
      const requester = typeof this.fetchImpl === 'function' ? this.fetchImpl : defaultHttpRequest;
      const res = await requester(KICK_REALTIME_AUTH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: 'web' }),
      });
      if (!res?.ok || !res.text) {
        throw new Error(`Kick realtime auth HTTP ${res?.status || 0}`);
      }
      const parsed = JSON.parse(res.text);
      const token = parsed?.data?.token || '';
      if (!token) throw new Error('Kick realtime auth returned no token');
      return token;
    }

    _scheduleTokenRefresh(ttlSec) {
      if (this.manualClose) return;
      const ttl = Number(ttlSec);
      if (!Number.isFinite(ttl) || ttl <= 0) return;
      if (this._refreshTimer) {
        clearTimeout(this._refreshTimer);
        this._refreshTimer = null;
      }
      const activeWs = this.ws;
      const activeSeq = this._connectSeq;
      const delayMs = ttl > 120
        ? Math.max(60_000, (ttl - 120) * 1000)
        : Math.max(5_000, Math.floor(ttl * 500));
      this._refreshTimer = setTimeout(async () => {
        this._refreshTimer = null;
        if (this.manualClose || this._connectSeq !== activeSeq || this.state !== 'connected' || !activeWs || this.ws !== activeWs || activeWs.readyState !== 1) return;
        try {
          const freshToken = await this._fetchRealtimeToken();
          if (this.manualClose || this._connectSeq !== activeSeq || this.state !== 'connected' || this.ws !== activeWs || activeWs.readyState !== 1) return;
          activeWs.send(JSON.stringify({ refresh: { token: freshToken }, id: this._centrifugoCmdId++ }));
        } catch (err) {
          if (this.manualClose || this._connectSeq !== activeSeq || this.ws !== activeWs) return;
          this.health.errorsCount++;
          this.health.lastError = { message: safeError(err) || 'Kick realtime token refresh failed', at: Date.now() };
          try { activeWs.close?.(); } catch {}
        }
      }, delayMs);
      this._refreshTimer.unref?.();
    }

    _scheduleReconnect() {
      if (this.manualClose || !this.hasConsumers()) return;
      if (this.reconnectTimer) return;
      if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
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

    push(type, payload) {
      const ev = { id: this.nextId++, ts: Date.now(), type, ...payload };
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
        platform: 'kick',
        username: this.username,
        event: ev,
        session: this.info(),
      });
    }

    teardownForStealth() {
      this._connectSeq = (this._connectSeq || 0) + 1;
      this._connectPromise = null;
      this.manualClose = false;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this._connectTimer) {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
      }
      const rejectPending = this._connectReject;
      this._connectReject = null;
      this._cleanupWs();
      this.usedAuth = false;
      this.accountId = null;
      this.state = this.hasConsumers() ? 'reconnecting' : 'closed';
      this._emitState();
      if (rejectPending) rejectPending(new Error('reconnecting in stealth mode'));
    }

    async connect() {
      if (this.state === 'connected') return;
      if (this._connectPromise) return this._connectPromise;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      const seq = (this._connectSeq = (this._connectSeq || 0) + 1);
      this.manualClose = false;
      this.state = 'connecting';
      this.error = null;
      this._emitState();

      const p = (async () => {
        if (!this.chatroomId) {
          const status = await fetchLiveStatus(this.username, {
            noCache: true,
            fetchImpl: this.fetchImpl || undefined,
            useYtDlpFallback: false,
            accountId: this.accountId || null,
          });
          if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
          this.usedAuth = Boolean(status.authenticated);
          if (!status.chatroomId) {
            throw new Error('Kick chatroom unavailable');
          }
          this.chatroomId = status.chatroomId;
          this.roomId = status.chatroomId;
          if (status.livestream?.viewer_count != null) {
            this.viewerCount = status.livestream.viewer_count;
          }
        }

        if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');

        const useLegacyPusher = /pusher\.com/i.test(KICK_WS_URL);
        const realtimeToken = useLegacyPusher ? '' : await this._fetchRealtimeToken();
        if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');

        await new Promise((resolve, reject) => {
          let settled = false;
          const settleReject = (err) => {
            if (settled) return;
            settled = true;
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            this._connectReject = null;
            reject(err);
          };
          this._connectReject = settleReject;

          const agent = getProxyAgent();
          const ws = this.wsFactory
            ? this.wsFactory(KICK_WS_URL)
            : new WebSocket(KICK_WS_URL, {
                agent: agent || undefined,
                maxHeaderSize: MAX_HTTP_HEADER_SIZE,
                headers: { Origin: 'https://kick.com' },
              });
          this.ws = ws;

          this._connectTimer = setTimeout(() => {
            this._connectTimer = null;
            if (settled || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
            this._cleanupWs();
            const err = new Error('Kick realtime connection timed out');
            this.state = 'error';
            this.error = err.message;
            this.health.errorsCount++;
            this.health.lastError = { message: err.message, at: Date.now() };
            this._emitState();
            settleReject(err);
          }, 15_000);
          this._connectTimer.unref?.();

          const markConnected = () => {
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            this._connectReject = null;
            this.state = 'connected';
            this.startedAt = this.startedAt || Date.now();
            if (this.reconnectAttempts > 0) this.health.reconnectCount++;
            this.health.lastConnectedAt = Date.now();
            if (this._stabilityTimer) clearTimeout(this._stabilityTimer);
            this._stabilityTimer = setTimeout(() => {
              this._stabilityTimer = null;
              if (!this.manualClose && this.state === 'connected' && this.ws === ws) {
                this.reconnectAttempts = 0;
              }
            }, 30_000);
            this._stabilityTimer.unref?.();
            if (this._pingTimer) clearInterval(this._pingTimer);
            this._pingTimer = setInterval(() => {
              if (ws.readyState === 1) {
                try {
                  ws.send(useLegacyPusher ? JSON.stringify({ event: 'pusher:ping', data: {} }) : '{}');
                } catch {}
              }
            }, 25_000);
            this._pingTimer.unref?.();
            if (!this.wsFactory) {
              void this._refreshViewerCount();
              if (this._viewerTimer) clearInterval(this._viewerTimer);
              this._viewerTimer = setInterval(() => { void this._refreshViewerCount(); }, 60_000);
              this._viewerTimer.unref?.();
            }
            this._emitState();
            if (!settled) {
              settled = true;
              resolve();
            }
          };

          ws.on('open', () => {
            if (this.manualClose || this._connectSeq !== seq || this.ws !== ws) {
              try { ws.removeAllListeners?.(); ws.on?.('error', () => {}); ws.terminate?.(); } catch {}
              settleReject(new Error('connection closed'));
              return;
            }
            try {
              if (useLegacyPusher) {
                ws.send(JSON.stringify({
                  event: 'pusher:subscribe',
                  data: { auth: '', channel: `chatrooms.${this.chatroomId}.v2` },
                }));
                markConnected();
              } else {
                ws.send(JSON.stringify({
                  connect: realtimeToken ? { token: realtimeToken, name: 'js' } : { name: 'js' },
                  id: 1,
                }));
              }
            } catch (err) {
              this._cleanupWs();
              this.state = 'error';
              this.error = safeError(err) || 'Kick realtime subscribe error';
              this.health.errorsCount++;
              this.health.lastError = { message: this.error, at: Date.now() };
              this._emitState();
              settleReject(err);
            }
          });

          ws.on('message', (rawData) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const text = Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData);
            for (const line of text.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              if (trimmed === '{}') {
                try { ws.send('{}'); } catch {}
                continue;
              }
              let rawObj = null;
              try { rawObj = JSON.parse(trimmed); } catch { continue; }
              if (!rawObj || typeof rawObj !== 'object') continue;

              // Centrifugo connect reply -> subscribe to chatroom channel and mark connected
              if (!useLegacyPusher && rawObj.id === 1 && rawObj.connect) {
                try {
                  ws.send(JSON.stringify({
                    subscribe: { channel: `chatrooms.${this.chatroomId}.v2` },
                    id: 2,
                  }));
                } catch (err) {
                  this._cleanupWs();
                  this.state = 'error';
                  this.error = safeError(err) || 'Kick Centrifugo subscribe error';
                  this.health.errorsCount++;
                  this.health.lastError = { message: this.error, at: Date.now() };
                  this._emitState();
                  settleReject(err);
                  return;
                }
                markConnected();
                if (rawObj.connect.expires && rawObj.connect.ttl) {
                  this._scheduleTokenRefresh(rawObj.connect.ttl);
                }
                continue;
              }
              if (!useLegacyPusher && rawObj.refresh) {
                if (rawObj.refresh.expires && rawObj.refresh.ttl) {
                  this._scheduleTokenRefresh(rawObj.refresh.ttl);
                }
                continue;
              }
              if (!useLegacyPusher && (rawObj.disconnect || rawObj.push?.disconnect)) {
                try { ws.close(); } catch {}
                continue;
              }
              if (!useLegacyPusher && rawObj.error) {
                const msg = safeError(rawObj.error.message || 'Kick Centrifugo error') || 'Kick Centrifugo error';
                const err = new Error(msg);
                this.error = msg;
                this.health.errorsCount++;
                this.health.lastError = { message: msg, at: Date.now() };
                this._cleanupWs();
                if (!settled) {
                  this.state = 'error';
                  this._emitState();
                  settleReject(err);
                } else if (!this.manualClose && this.hasConsumers()) {
                  this.health.lastDisconnectedAt = Date.now();
                  this.state = 'reconnecting';
                  this._emitState();
                  this._scheduleReconnect();
                } else {
                  this.state = 'closed';
                  this._emitState();
                }
                return;
              }

              const parsed = parseKickPusherMessage(rawObj);
              if (!parsed) continue;
              if (parsed.command === 'PING') {
                try { ws.send(JSON.stringify({ event: 'pusher:pong', data: {} })); } catch {}
                continue;
              }
              for (const ev of parsed.events) {
                const { type, ...rest } = ev;
                this.push(type, rest);
              }
            }
          });

          ws.on('error', (err) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const msg = safeError(err) || 'Kick realtime error';
            this.error = msg;
            this.health.errorsCount++;
            this.health.lastError = { message: msg, at: Date.now() };
            if (!settled) {
              this.state = 'error';
              this._cleanupWs();
              this._emitState();
              settleReject(err);
            }
          });

          ws.on('close', () => {
            if (this._connectSeq !== seq || (this.ws && this.ws !== ws)) {
              settleReject(new Error('connection closed'));
              return;
            }
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            if (this.manualClose) {
              if (this.ws === ws) this._cleanupWs();
              settleReject(new Error('connection closed'));
              return;
            }
            this.health.lastDisconnectedAt = Date.now();
            this._cleanupWs();
            if (!settled) {
              this.state = 'error';
              this._emitState();
              settleReject(new Error('Kick realtime closed'));
              return;
            }
            if (this.hasConsumers()) {
              this.state = 'reconnecting';
              this._emitState();
              this._scheduleReconnect();
            } else {
              this.state = 'closed';
              this._emitState();
            }
          });
        });
      })()
        .catch((err) => {
          if (!this.manualClose && this._connectSeq === seq && this.state !== 'error') {
            this.state = 'error';
            this.error = safeError(err) || 'Kick chat connection failed';
            this.health.errorsCount++;
            this.health.lastError = { message: this.error, at: Date.now() };
            this._emitState();
          }
          throw err;
        })
        .finally(() => {
          if (this._connectPromise === p) {
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            this._connectReject = null;
            this._connectPromise = null;
          }
        });

      this._connectPromise = p;
      return p;
    }

    attachFile(filePath) {
      const stream = fs.createWriteStream(filePath, { flags: 'a' });
      stream.on('error', (e) => {
        console.warn(`[chat] writer error for kick:${this.username}:`, safeError(e));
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
      this._connectSeq = (this._connectSeq || 0) + 1;
      this.manualClose = true;
      this.uiActive = false;
      this.recorderRefs = 0;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this._connectTimer) {
        clearTimeout(this._connectTimer);
        this._connectTimer = null;
      }
      const rejectPending = this._connectReject;
      this._connectReject = null;
      this._connectPromise = null;
      this._cleanupWs();
      for (const w of this.writers) { try { w.end(); } catch {} }
      this.writers.clear();
      this.listeners.clear();
      this.state = 'closed';
      this._emitState();
      if (rejectPending) rejectPending(new Error('connection closed'));
    }

    snapshot(sinceId = 0) {
      return sinceId ? this.events.filter((e) => e.id > sinceId) : [...this.events];
    }

    info() {
      return {
        platform: 'kick',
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
  parseKickPusherMessage,
  createKickChatSession,
};
