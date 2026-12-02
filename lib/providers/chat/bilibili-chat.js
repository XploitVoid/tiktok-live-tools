// lib/providers/chat/bilibili-chat.js — BiliBili Danmaku binary protocol & WebSocket chat client.

const fs = require('fs');
const { EventEmitter } = require('node:events');
const zlib = require('zlib');
const WebSocket = require('ws');
const accounts = require('../../accounts');
const { shouldUseAnonymous } = require('../../stealth');
const { getProxyAgent } = require('../../proxy-config');
const { stripControlChars, safeError, MAX_HTTP_HEADER_SIZE } = require('../../utils/paths');

const RING_BUFFER_SIZE = 500;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;
const MAX_DECOMPRESS_BYTES = 2 * 1024 * 1024;
const VALID_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function isAllowedBilibiliHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'bilibili.com' ||
    h.endsWith('.bilibili.com') ||
    h === 'bilivideo.com' ||
    h.endsWith('.bilivideo.com') ||
    h === 'bilivideo.cn' ||
    h.endsWith('.bilivideo.cn') ||
    h === 'hdslb.com' ||
    h.endsWith('.hdslb.com') ||
    h === 'bilicdn1.com' ||
    h.endsWith('.bilicdn1.com')
  );
}

function normalizeBiliFaceUrl(raw) {
  if (typeof raw !== 'string') return undefined;
  let s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('//')) s = `https:${s}`;
  else if (s.startsWith('http://')) s = `https://${s.slice(7)}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return undefined;
    return isAllowedBilibiliHost(u.hostname) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function encodeBilibiliPacket(op, payload = '', protoVer = 1) {
  const body = Buffer.isBuffer(payload)
    ? payload
    : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
  const headerLen = 16;
  const totalLen = headerLen + body.length;
  const buf = Buffer.allocUnsafe(totalLen);
  buf.writeUInt32BE(totalLen, 0);
  buf.writeUInt16BE(headerLen, 4);
  buf.writeUInt16BE(protoVer, 6);
  buf.writeUInt32BE(op, 8);
  buf.writeUInt32BE(1, 12);
  body.copy(buf, headerLen);
  return buf;
}

function parseDanmakuJsonEvent(pkt) {
  if (!pkt || typeof pkt !== 'object') return [];
  const rawCmd = String(pkt.cmd || '');
  const baseCmd = rawCmd.split(':')[0];
  const events = [];

  if (baseCmd === 'DANMU_MSG') {
    const info = Array.isArray(pkt.info) ? pkt.info : [];
    const comment = stripControlChars(String(info[1] || ''), 500);
    const userArr = Array.isArray(info[2]) ? info[2] : [];
    const uid = userArr[0] != null ? String(userArr[0]) : '';
    const nickname = stripControlChars(String(userArr[1] || uid || 'Viewer'), 64) || 'Viewer';
    if (comment) {
      events.push({
        type: 'chat',
        user: { uniqueId: uid || nickname, nickname },
        comment,
      });
    }
  } else if (baseCmd === 'SEND_GIFT') {
    const d = pkt.data && typeof pkt.data === 'object' ? pkt.data : {};
    const uid = d.uid != null ? String(d.uid) : '';
    const nickname = stripControlChars(String(d.uname || uid || 'Viewer'), 64) || 'Viewer';
    const giftName = stripControlChars(String(d.giftName || 'Gift'), 64) || 'Gift';
    const repeatCount = Math.max(1, Math.floor(Number(d.num || 1)) || 1);
    const rawUnitPrice = Number(d.price);
    const rawTotalCoin = Number(d.total_coin);
    const unitCoin = Number.isFinite(rawUnitPrice) && rawUnitPrice > 0
      ? rawUnitPrice
      : (Number.isFinite(rawTotalCoin) && rawTotalCoin > 0 ? rawTotalCoin / repeatCount : 0);
    const diamondCount = d.coin_type === 'silver' || unitCoin <= 0
      ? 0
      : Math.max(1, Math.round(unitCoin / 100));
    events.push({
      type: 'gift',
      user: { uniqueId: uid || nickname, nickname },
      giftName,
      repeatCount,
      diamondCount,
    });
  } else if (baseCmd === 'SUPER_CHAT_MESSAGE') {
    const d = pkt.data && typeof pkt.data === 'object' ? pkt.data : {};
    const u = d.user_info && typeof d.user_info === 'object' ? d.user_info : {};
    const uid = d.uid != null ? String(d.uid) : '';
    const nickname = stripControlChars(String(u.uname || uid || 'Viewer'), 64) || 'Viewer';
    const face = normalizeBiliFaceUrl(u.face);
    const price = Number(d.price || 0) || 0;
    const comment = stripControlChars(String(d.message || ''), 500);
    events.push({
      type: 'gift',
      user: { uniqueId: uid || nickname, nickname, profilePictureUrl: face },
      giftName: 'Super Chat',
      repeatCount: 1,
      diamondCount: Math.max(1, Math.round(price * 10)),
      comment,
    });
  } else if (baseCmd === 'INTERACT_WORD') {
    const d = pkt.data && typeof pkt.data === 'object' ? pkt.data : {};
    const uid = d.uid != null ? String(d.uid) : '';
    const nickname = stripControlChars(String(d.uname || uid || 'Viewer'), 64) || 'Viewer';
    const evType = Number(d.msg_type) === 2 ? 'follow' : 'member';
    events.push({
      type: evType,
      user: { uniqueId: uid || nickname, nickname },
    });
  } else if (baseCmd === 'WATCHED_CHANGE') {
    const d = pkt.data && typeof pkt.data === 'object' ? pkt.data : {};
    if (d.num != null && Number.isFinite(Number(d.num))) {
      events.push({ type: 'roomUser', viewerCount: Number(d.num) });
    }
  }

  return events;
}

function decodeBilibiliPackets(rawBuf, depth = 0) {
  if (depth > 3) return [];
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || '');
  const events = [];
  let offset = 0;

  while (offset + 16 <= buf.length) {
    const totalLen = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const protoVer = buf.readUInt16BE(offset + 6);
    const op = buf.readUInt32BE(offset + 8);
    if (totalLen < 16 || headerLen < 16 || headerLen > totalLen || offset + totalLen > buf.length) {
      break;
    }

    const body = buf.subarray(offset + headerLen, offset + totalLen);
    if (op === 3 && body.length >= 4) {
      events.push({ type: 'roomUser', viewerCount: body.readUInt32BE(0) });
    } else if (op === 5) {
      if (protoVer === 0 || protoVer === 1) {
        try {
          const parsed = JSON.parse(body.toString('utf8'));
          events.push(...parseDanmakuJsonEvent(parsed));
        } catch {}
      } else if (protoVer === 2) {
        try {
          const inflated = zlib.inflateSync(body, { maxOutputLength: MAX_DECOMPRESS_BYTES });
          events.push(...decodeBilibiliPackets(inflated, depth + 1));
        } catch {}
      } else if (protoVer === 3) {
        try {
          const inflated = zlib.brotliDecompressSync(body, { maxOutputLength: MAX_DECOMPRESS_BYTES });
          events.push(...decodeBilibiliPackets(inflated, depth + 1));
        } catch {}
      }
    }

    offset += totalLen;
  }

  return events;
}

function parseBilibiliAuthAck(rawBuf) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || '');
  let offset = 0;
  while (offset + 16 <= buf.length) {
    const totalLen = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const op = buf.readUInt32BE(offset + 8);
    if (totalLen < 16 || headerLen < 16 || headerLen > totalLen || offset + totalLen > buf.length) {
      break;
    }
    if (op === 8) {
      const body = buf.subarray(offset + headerLen, offset + totalLen).toString('utf8').trim();
      if (!body) return { received: true, code: 0 };
      try {
        const parsed = JSON.parse(body);
        return { received: true, code: Number(parsed?.code ?? 0) || 0 };
      } catch {
        return { received: true, code: 0 };
      }
    }
    offset += totalLen;
  }
  return null;
}

function createBilibiliChatSession({ normalizeUsername, formatBilibiliCookie, defaultHttpRequest, fetchLiveStatus }) {
  return class BilibiliChatSession extends EventEmitter {
    constructor(username, { chatEvents, wsFactory, fetchImpl, chatMeta } = {}) {
      super();
      this.platform = 'bilibili';
      this.username = normalizeUsername(username) || String(username || '').trim();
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
        platform: 'bilibili',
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
        platform: 'bilibili',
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
        let realRoomId = this.chatMeta?.roomId || this.roomId || null;
        if (!realRoomId) {
          const status = await fetchLiveStatus(this.username, {
            noCache: true,
            fetchImpl: this.fetchImpl || undefined,
            useYtDlpFallback: false,
            accountId: this.accountId || null,
          });
          if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
          if (!status.isLive) {
            throw new Error('BiliBili stream is offline');
          }
          if (status.viewerCount != null) this.viewerCount = status.viewerCount;
          realRoomId = status.realRoomId || status.chatMeta?.roomId || this.username;
          this.roomId = String(realRoomId);
          this.chatMeta = { roomId: this.roomId };
        }

        const anon = shouldUseAnonymous('bilibili', { accountId: this.accountId });
        const rawCred = anon
          ? ''
          : (this.accountId ? accounts.getCredentialsById(this.accountId, 'bilibili')?.sessionId : accounts.getActivePlatformCredential('bilibili'));
        const cookie = formatBilibiliCookie(rawCred);
        this.usedAuth = Boolean(!anon && cookie);
        const danmuRes = await requester(
          `https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=${encodeURIComponent(realRoomId)}&type=0`,
          { method: 'GET', headers: cookie ? { Cookie: cookie } : {} },
        );
        if (this.manualClose || this._connectSeq !== seq) throw new Error('connection closed');
        if (!danmuRes?.ok || !danmuRes.text) {
          throw new Error(`BiliBili getDanmuInfo failed (HTTP ${danmuRes?.status || 0})`);
        }

        let parsedDanmu;
        try {
          parsedDanmu = JSON.parse(danmuRes.text);
        } catch {
          throw new Error('BiliBili getDanmuInfo returned invalid JSON');
        }
        if (parsedDanmu?.code !== undefined && Number(parsedDanmu.code) !== 0) {
          throw new Error(`BiliBili getDanmuInfo error (code ${parsedDanmu.code})`);
        }

        const danmuToken = String(parsedDanmu?.data?.token || '');
        let wsHost = 'broadcastlv.chat.bilibili.com';
        let wsPort = 443;
        const firstHost = Array.isArray(parsedDanmu?.data?.host_list) ? parsedDanmu.data.host_list[0] : null;
        if (firstHost?.host) {
          const candHost = String(firstHost.host).trim().toLowerCase();
          const candPort = Number(firstHost.wss_port || 443);
          if (VALID_HOSTNAME_RE.test(candHost) && isAllowedBilibiliHost(candHost) && Number.isInteger(candPort) && candPort > 0 && candPort <= 65535) {
            wsHost = candHost;
            wsPort = candPort;
          }
        }

        const rawWsUrl = `wss://${wsHost}:${wsPort}/sub`;
        let parsedWs;
        try { parsedWs = new URL(rawWsUrl); } catch {
          throw new Error('invalid BiliBili chat server host');
        }
        if (
          parsedWs.protocol !== 'wss:' ||
          parsedWs.username ||
          parsedWs.password ||
          !isAllowedBilibiliHost(parsedWs.hostname) ||
          (parsedWs.port || '443') !== String(wsPort)
        ) {
          throw new Error('invalid BiliBili chat server host');
        }
        const wsUrl = parsedWs.toString();
        const numericRoomId = Number(realRoomId);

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
                headers: { Origin: 'https://live.bilibili.com' },
              });
          this.ws = ws;

          this._connectTimer = setTimeout(() => {
            this._connectTimer = null;
            if (settled || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
            this._cleanupWs();
            const err = new Error('BiliBili chat connection timed out');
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
                try { ws.send(encodeBilibiliPacket(2, '[object Object]', 1)); } catch {}
              }
            }, 30_000);
            this._pingTimer.unref?.();
            this._emitState();
            this.push('connected', { roomId: String(realRoomId) });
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
              const uidM = cookie.match(/(?:^|;\s*)DedeUserID=(\d+)/i);
              const parsedUid = uidM ? Number(uidM[1]) : 0;
              const buvidM = cookie.match(/(?:^|;\s*)buvid3=([^;\s]+)/i);
              const buvid = buvidM ? buvidM[1] : '';
              const authPayload = {
                uid: Number.isSafeInteger(parsedUid) && parsedUid > 0 ? parsedUid : 0,
                roomid: numericRoomId,
                protover: 3,
                platform: 'web',
                type: 2,
                ...(buvid ? { buvid } : {}),
                key: danmuToken,
              };
              ws.send(encodeBilibiliPacket(7, authPayload, 1));
            } catch (err) {
              this._cleanupWs();
              this.error = safeError(err) || 'BiliBili chat handshake error';
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
              settleReject(err);
            }
          });

          ws.on('message', (rawData) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            if (!settled) {
              const ack = parseBilibiliAuthAck(rawData);
              if (ack) {
                if (ack.code !== 0) {
                  const err = new Error(`BiliBili chat auth rejected (code ${ack.code})`);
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
              }
            }
            const events = decodeBilibiliPackets(rawData);
            for (const ev of events) {
              if (ev.type === 'roomUser' && Number.isFinite(ev.viewerCount)) {
                this.viewerCount = ev.viewerCount;
              }
              const { type, ...rest } = ev;
              this.push(type, rest);
            }
          });

          ws.on('error', (err) => {
            if (this._connectSeq !== seq || this.ws !== ws) return;
            const msg = safeError(err) || 'BiliBili chat error';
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
            this._cleanupWs();
            if (!settled) {
              if (!this._reconnecting) {
                this.state = 'error';
                this._emitState();
              }
              settleReject(new Error('BiliBili chat closed'));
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
            this.error = safeError(err) || 'BiliBili chat connection failed';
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
        console.warn(`[chat] writer error for bilibili:${this.username}:`, safeError(e));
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
        platform: 'bilibili',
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
  isAllowedBilibiliHost,
  encodeBilibiliPacket,
  decodeBilibiliPackets,
  parseDanmakuJsonEvent,
  parseBilibiliAuthAck,
  createBilibiliChatSession,
};
