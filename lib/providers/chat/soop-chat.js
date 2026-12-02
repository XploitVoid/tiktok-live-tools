// lib/providers/chat/soop-chat.js — SOOP Korea WebSocket chat client & binary packet parser.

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

const SOOP_ESC = '\x1b\t';
const SOOP_SEP = '\x0c';

function buildSoopPacket(serviceCode, payload = '') {
  const body = String(payload || '');
  const byteLen = Buffer.byteLength(body, 'utf8');
  const lenStr = String(byteLen).padStart(6, '0');
  return Buffer.from(`${SOOP_ESC}${serviceCode}${lenStr}00${body}`, 'utf8');
}

function toBuffer(rawData) {
  if (Buffer.isBuffer(rawData)) return rawData;
  if (Array.isArray(rawData)) return Buffer.concat(rawData.map((c) => toBuffer(c)));
  if (rawData instanceof ArrayBuffer) return Buffer.from(rawData);
  if (ArrayBuffer.isView(rawData)) return Buffer.from(rawData.buffer, rawData.byteOffset, rawData.byteLength);
  return Buffer.from(String(rawData || ''), 'utf8');
}

function parseSoopKoreaPacket(rawData) {
  const buf = toBuffer(rawData);
  if (buf.length < 14 || buf[0] !== 0x1b || buf[1] !== 0x09) return null;

  const packets = [];
  const allEvents = [];
  let offset = 0;

  while (offset + 14 <= buf.length && buf[offset] === 0x1b && buf[offset + 1] === 0x09) {
    const serviceCode = buf.toString('ascii', offset + 2, offset + 6);
    const lenRaw = buf.toString('ascii', offset + 6, offset + 12);
    const parsedLen = /^\d{6}$/.test(lenRaw) ? parseInt(lenRaw, 10) : -1;
    const bodyStart = offset + 14;
    const bodyEnd = parsedLen >= 0 && bodyStart + parsedLen <= buf.length
      ? bodyStart + parsedLen
      : buf.length;

    const body = buf.subarray(bodyStart, bodyEnd).toString('utf8');
    const rawParts = body.startsWith(SOOP_SEP) ? body.slice(1).split(SOOP_SEP) : body.split(SOOP_SEP);
    const events = [];

    if (serviceCode === '0005') {
      const comment = stripControlChars(rawParts[0] || '', 500);
      const uid = stripControlChars(rawParts[1] || '', 80).toLowerCase();
      const nickname = stripControlChars(rawParts[5] || rawParts[1] || '?', 80) || '?';
      if (comment) {
        events.push({
          type: 'chat',
          user: {
            uniqueId: uid || undefined,
            nickname,
          },
          comment,
        });
      }
    } else if (serviceCode === '0018' || serviceCode === '0033') {
      // Star Balloon gift: [bjId, senderId, senderNick, count, ...]
      const uid = stripControlChars(rawParts[1] || rawParts[0] || '', 80).toLowerCase();
      const nickname = stripControlChars(rawParts[2] || rawParts[1] || 'Fan', 80) || 'Fan';
      const count = Math.max(1, Number(rawParts[3]) || 1);
      events.push({
        type: 'gift',
        user: {
          uniqueId: uid || undefined,
          nickname,
        },
        giftName: 'Star Balloon',
        repeatCount: count,
        diamondCount: 10,
      });
    }

    packets.push({ serviceCode, parts: rawParts, events });
    allEvents.push(...events);
    if (bodyEnd <= offset) break;
    offset = bodyEnd;
  }

  if (packets.length === 0) return null;
  return {
    serviceCode: packets[0].serviceCode,
    parts: packets[0].parts,
    events: allEvents,
    packets,
  };
}

function createSoopChatSession({
  normalizeUsername,
  formatSoopCookie,
  isKoreaHost,
  isAllowedSoopHost,
  fetchLiveStatus,
}) {
  return class SoopChatSession extends EventEmitter {
    constructor(username, { chatEvents, wsFactory, fetchImpl, chatMeta } = {}) {
      super();
      this.platform = 'soop';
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
      this._joinFallbackTimer = null;
      this._joined = false;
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
        platform: 'soop',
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
      if (this._joinFallbackTimer) {
        clearTimeout(this._joinFallbackTimer);
        this._joinFallbackTimer = null;
      }
      this._joined = false;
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
        platform: 'soop',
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
        let meta = this.chatMeta;
        const anon = shouldUseAnonymous('soop', { accountId: this.accountId });
        const rawCred = anon
          ? ''
          : (this.accountId ? accounts.getCredentialsById(this.accountId, 'soop')?.sessionId : accounts.getActivePlatformCredential('soop'));
        this.usedAuth = Boolean(!anon && formatSoopCookie(rawCred));
        if (!meta) {
          const status = await fetchLiveStatus(this.username, {
            noCache: true,
            fetchImpl: this.fetchImpl || undefined,
            useYtDlpFallback: false,
            accountId: this.accountId || null,
          });
          if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
          if (!status.isLive) {
            throw new Error('SOOP stream is offline');
          }
          if (status.bno) this.roomId = status.bno;
          if (status.viewerCount != null) this.viewerCount = status.viewerCount;
          meta = status.chatMeta;
          this.chatMeta = meta;
        }

        if (!meta || !meta.chdomain || !meta.chpt) {
          throw new Error('SOOP live chat is not available for this channel');
        }

        const wsPort = Number(meta.chpt) + 1;
        const rawHost = String(meta.chdomain || '').trim();
        const validHostnameRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
        if (!Number.isInteger(wsPort) || wsPort <= 0 || wsPort > 65535 || !validHostnameRe.test(rawHost) || !isAllowedSoopHost(rawHost)) {
          throw new Error('invalid SOOP chat server host');
        }
        const wsUrl = `wss://${rawHost}:${wsPort}/Websocket/${encodeURIComponent(meta.bjId || this.username.replace(/^kr_/, ''))}`;
        let parsedWs;
        try { parsedWs = new URL(wsUrl); } catch {
          throw new Error('invalid SOOP chat server host');
        }
        if (
          parsedWs.protocol !== 'wss:' ||
          parsedWs.username ||
          parsedWs.password ||
          !isAllowedSoopHost(parsedWs.hostname) ||
          (parsedWs.port || '443') !== String(wsPort)
        ) {
          throw new Error('invalid SOOP chat server host');
        }
        const wsOrigin = isKoreaHost(parsedWs.hostname.toLowerCase())
          ? 'https://play.sooplive.co.kr'
          : 'https://play.sooplive.com';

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
            : new WebSocket(wsUrl, ['chat'], {
                agent: agent || undefined,
                maxHeaderSize: MAX_HTTP_HEADER_SIZE,
                headers: { Origin: wsOrigin },
              });
          this.ws = ws;

          this._connectTimer = setTimeout(() => {
            this._connectTimer = null;
            if (settled || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
            this._cleanupWs();
            const err = new Error('SOOP chat connection timed out');
            this.state = 'error';
            this.error = err.message;
            this.health.errorsCount++;
            this.health.lastError = { message: err.message, at: Date.now() };
            this._emitState();
            settleReject(err);
          }, 15_000);
          this._connectTimer.unref?.();

          const sendJoin = () => {
            if (this._joined || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
            this._joined = true;
            if (this._joinFallbackTimer) {
              clearTimeout(this._joinFallbackTimer);
              this._joinFallbackTimer = null;
            }
            try {
              ws.send(buildSoopPacket('0002', `${SOOP_SEP}${meta.chatno || ''}${SOOP_SEP}${meta.ftk || ''}${SOOP_SEP}0${SOOP_SEP}${SOOP_SEP}log${SOOP_SEP}`));
            } catch {}
          };

          ws.on('open', () => {
            if (this.manualClose || this._connectSeq !== seq || this.ws !== ws) {
              try { ws.removeAllListeners?.(); ws.on?.('error', () => {}); ws.terminate?.(); } catch {}
              settleReject(new Error('connection closed'));
              return;
            }
            try {
              // Handshake 0001 first; send 0002 on 0001 ACK (or short fallback for mock/legacy servers)
              this._joined = false;
              ws.send(buildSoopPacket('0001', `${SOOP_SEP}${SOOP_SEP}${SOOP_SEP}16${SOOP_SEP}`));
              this._joinFallbackTimer = setTimeout(sendJoin, 150);
              this._joinFallbackTimer.unref?.();
            } catch (err) {
              this._cleanupWs();
              this.error = safeError(err) || 'SOOP chat handshake error';
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
              settleReject(err);
              return;
            }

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
                try { ws.send(buildSoopPacket('0000', SOOP_SEP)); } catch {}
              }
            }, 60_000);
            this._pingTimer.unref?.();
            this._emitState();
            this.push('connected', { roomId: this.roomId || meta.chatno || null });
            if (!settled) {
              settled = true;
              resolve();
            }
          });

          ws.on('message', (rawData) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const parsed = parseSoopKoreaPacket(rawData);
            if (!parsed) return;
            if (!this._joined && parsed.packets?.some((pkt) => pkt.serviceCode === '0001')) {
              sendJoin();
            }
            for (const ev of parsed.events) {
              const { type, ...rest } = ev;
              this.push(type, rest);
            }
          });

          ws.on('error', (err) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const msg = safeError(err) || 'SOOP chat error';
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
              settleReject(new Error('SOOP chat closed'));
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
            this.error = safeError(err) || 'SOOP chat connection failed';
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
        console.warn(`[chat] writer error for soop:${this.username}:`, safeError(e));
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
        platform: 'soop',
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
  buildSoopPacket,
  parseSoopKoreaPacket,
  createSoopChatSession,
};
