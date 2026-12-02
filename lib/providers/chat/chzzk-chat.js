// lib/providers/chat/chzzk-chat.js — Naver CHZZK WebSocket chat client & message parser.

const fs = require('fs');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const accounts = require('../../accounts');
const { shouldUseAnonymous } = require('../../stealth');
const { getProxyAgent } = require('../../proxy-config');
const { stripControlChars, safeError, MAX_HTTP_HEADER_SIZE } = require('../../utils/paths');

const RING_BUFFER_SIZE = 500;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;

function computeChzzkServerId(chatChannelId) {
  const s = String(chatChannelId || '');
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
  return (sum % 9) + 1;
}

function parseProfileJson(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return {}; }
}

function parseChzzkChatMessage(rawData) {
  const text = Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData || '');
  if (!text.trim()) return null;
  let pkt;
  try { pkt = JSON.parse(text); } catch { return null; }
  if (!pkt || typeof pkt !== 'object') return null;

  const cmd = Number(pkt.cmd);
  if (cmd === 0) {
    return { isPing: true, isAuthAck: false, retCode: null, cmd, events: [] };
  }
  const retCode = pkt.retCode != null ? Number(pkt.retCode) : (pkt.bdy?.retCode != null ? Number(pkt.bdy.retCode) : null);

  const events = [];
  if (cmd === 93101 || cmd === 93102) {
    const items = Array.isArray(pkt.bdy) ? pkt.bdy : [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const profile = parseProfileJson(item.profile);
      const extras = parseProfileJson(item.extras);
      const nickname = stripControlChars(String(profile.nickname || item.uid || 'Viewer'), 64) || 'Viewer';
      const uniqueId = stripControlChars(String(profile.userIdHash || item.uid || nickname), 64);
      const profilePictureUrl = typeof profile.profileImageUrl === 'string' && /^https:\/\//i.test(profile.profileImageUrl)
        ? profile.profileImageUrl
        : undefined;
      const comment = stripControlChars(String(item.msg || ''), 500);

      if (cmd === 93102) {
        const payAmount = Number(extras?.payAmount || 0);
        if (Number.isFinite(payAmount) && payAmount > 0) {
          const diamondCount = Math.max(1, Math.round(payAmount / 100));
          events.push({
            type: 'gift',
            user: { uniqueId, nickname, profilePictureUrl },
            giftName: 'Cheese',
            diamondCount,
            repeatCount: 1,
            comment,
          });
        } else if (extras?.month != null || extras?.tierNo != null || extras?.subscriptionTier != null) {
          events.push({
            type: 'subscribe',
            user: { uniqueId, nickname, profilePictureUrl },
            comment,
          });
        } else if (comment) {
          events.push({
            type: 'chat',
            user: { uniqueId, nickname, profilePictureUrl },
            comment,
          });
        }
      } else if (comment) {
        events.push({
          type: 'chat',
          user: { uniqueId, nickname, profilePictureUrl },
          comment,
        });
      }
    }
  }

  return { isPing: false, isAuthAck: cmd === 10100, retCode, cmd, events };
}

function createChzzkChatSession({ normalizeUsername, formatChzzkCookie, defaultHttpRequest, fetchLiveStatus }) {
  return class ChzzkChatSession extends EventEmitter {
    constructor(username, { chatEvents, wsFactory, fetchImpl, chatMeta } = {}) {
      super();
      this.platform = 'chzzk';
      this.username = normalizeUsername(username) || String(username || '').trim().toLowerCase();
      this.chatEvents = chatEvents || null;
      this.wsFactory = wsFactory || null;
      this.fetchImpl = fetchImpl || null;
      this.chatMeta = chatMeta || null;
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
      this.roomId = null;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this._pingTimer = null;
      this._reconnecting = false;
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
        platform: 'chzzk',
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
        this._reconnecting = true;
        this.state = 'reconnecting';
        this.connect().catch(() => {
          if (this.manualClose || !this.hasConsumers() || this.state === 'connected') return;
          this.state = 'reconnecting';
          this._emitState();
          this._scheduleReconnect();
        }).finally(() => {
          this._reconnecting = false;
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
        platform: 'chzzk',
        username: this.username,
        event: ev,
        session: this.info(),
      });
    }

    teardownForStealth() {
      this._connectSeq = (this._connectSeq || 0) + 1;
      this._connectPromise = null;
      this._reconnecting = false;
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
      this.chatMeta = null;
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
      if (!this._reconnecting) {
        this.state = 'connecting';
        this.error = null;
        this._emitState();
      }

      const p = (async () => {
        const requester = typeof this.fetchImpl === 'function' ? this.fetchImpl : defaultHttpRequest;
        let chatChannelId = this.chatMeta?.chatChannelId || null;
        if (!chatChannelId) {
          const status = await fetchLiveStatus(this.username, {
            noCache: true,
            fetchImpl: this.fetchImpl || undefined,
            useYtDlpFallback: false,
            accountId: this.accountId || null,
          });
          if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
          if (!status.isLive) {
            throw new Error('CHZZK stream is offline');
          }
          if (status.liveId) this.roomId = status.liveId;
          if (status.viewerCount != null) this.viewerCount = status.viewerCount;
          chatChannelId = status.chatChannelId || status.chatMeta?.chatChannelId || null;
          if (chatChannelId) this.chatMeta = { chatChannelId };
        }
        if (!chatChannelId) {
          throw new Error('CHZZK chatChannelId unavailable');
        }

        const tokenUrl = `https://comm-api.game.naver.com/nng_main/v1/chats/access-token?channelId=${encodeURIComponent(chatChannelId)}&chatType=STREAMING`;
        const anon = shouldUseAnonymous('chzzk', { accountId: this.accountId });
        const rawCred = anon
          ? ''
          : (this.accountId ? accounts.getCredentialsById(this.accountId, 'chzzk')?.sessionId : accounts.getActivePlatformCredential('chzzk'));
        const cookie = formatChzzkCookie(rawCred);
        this.usedAuth = Boolean(!anon && cookie);
        const tokenRes = await requester(tokenUrl, {
          method: 'GET',
          headers: cookie ? { Cookie: cookie } : {},
        });
        if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
        let accessToken = '';
        if (tokenRes?.ok && tokenRes.text) {
          try {
            const parsedTok = JSON.parse(tokenRes.text);
            accessToken = String(parsedTok?.content?.accessToken || '');
          } catch {}
        }
        if (!accessToken) {
          throw new Error('CHZZK chat access token unavailable');
        }

        const serverId = computeChzzkServerId(chatChannelId);
        const wsUrl = `wss://kr-ss${serverId}.chat.naver.com/chat`;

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
            ? this.wsFactory(wsUrl)
            : new WebSocket(wsUrl, {
                agent: agent || undefined,
                maxHeaderSize: MAX_HTTP_HEADER_SIZE,
                headers: { Origin: 'https://chzzk.naver.com' },
              });
          this.ws = ws;

          this._connectTimer = setTimeout(() => {
            this._connectTimer = null;
            if (settled || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
            this._cleanupWs();
            const err = new Error('CHZZK chat connection timed out');
            this.state = 'error';
            this.error = err.message;
            this.health.errorsCount++;
            this.health.lastError = { message: err.message, at: Date.now() };
            this._emitState();
            settleReject(err);
          }, 15_000);
          this._connectTimer.unref?.();

          const markConnected = () => {
            if (settled) return;
            if (this._connectTimer) {
              clearTimeout(this._connectTimer);
              this._connectTimer = null;
            }
            this._connectReject = null;
            this._reconnecting = false;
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
                try { ws.send(JSON.stringify({ ver: '3', cmd: 0 })); } catch {}
              }
            }, 20_000);
            this._pingTimer.unref?.();
            this._emitState();
            this.push('connected', { roomId: this.roomId || chatChannelId });
            settled = true;
            resolve();
          };

          ws.on('open', () => {
            if (this.manualClose || this._connectSeq !== seq || this.ws !== ws) {
              try { ws.removeAllListeners?.(); ws.on?.('error', () => {}); ws.terminate?.(); } catch {}
              settleReject(new Error('connection closed'));
              return;
            }
            try {
              ws.send(JSON.stringify({
                ver: '3',
                cmd: 100,
                svcid: 'game',
                cid: chatChannelId,
                tid: 1,
                bdy: {
                  uid: null,
                  devType: 2001,
                  accTkn: accessToken,
                  auth: 'READ',
                },
              }));
            } catch (err) {
              this._cleanupWs();
              this.error = safeError(err) || 'CHZZK chat handshake error';
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
              settleReject(err);
            }
          });

          ws.on('message', (rawData) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const parsed = parseChzzkChatMessage(rawData);
            if (!parsed) return;
            if (parsed.isPing) {
              try { ws.send(JSON.stringify({ ver: '3', cmd: 10000 })); } catch {}
              return;
            }
            if (parsed.isAuthAck && !settled) {
              const retCode = parsed.retCode != null ? Number(parsed.retCode) : 0;
              if (parsed.retCode != null && retCode !== 0 && retCode !== 200) {
                const err = new Error(`CHZZK chat auth rejected (code ${parsed.retCode})`);
                this._cleanupWs();
                this.error = err.message;
                this.health.errorsCount++;
                this.health.lastError = { message: err.message, at: Date.now() };
                if (!this._reconnecting) {
                  this.state = 'error';
                  this._emitState();
                }
                settleReject(err);
                return;
              }
              markConnected();
              return;
            }
            for (const ev of parsed.events) {
              const { type, ...rest } = ev;
              this.push(type, rest);
            }
          });

          ws.on('error', (err) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const msg = safeError(err) || 'CHZZK chat error';
            this.error = msg;
            this.health.errorsCount++;
            this.health.lastError = { message: msg, at: Date.now() };
            if (!settled) {
              this._cleanupWs();
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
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
            this.chatMeta = null;
            this._cleanupWs();
            if (!settled) {
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
              settleReject(new Error('CHZZK chat closed'));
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
          if (!this.manualClose && this._connectSeq === seq && !this._reconnecting && this.state !== 'error') {
            this.state = 'error';
            this.error = safeError(err) || 'CHZZK chat connection failed';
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
        console.warn(`[chat] writer error for chzzk:${this.username}:`, safeError(e));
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
      this._reconnecting = false;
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
        platform: 'chzzk',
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
  computeChzzkServerId,
  parseChzzkChatMessage,
  createChzzkChatSession,
};
