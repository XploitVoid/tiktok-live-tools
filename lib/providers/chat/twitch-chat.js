// lib/providers/chat/twitch-chat.js — Twitch IRC WebSocket chat client & line parser.

const fs = require('fs');
const WebSocket = require('ws');
const { getProxyAgent } = require('../../proxy-config');
const { stripControlChars, safeError, MAX_HTTP_HEADER_SIZE } = require('../../utils/paths');

const TWITCH_IRC_WS_URL = 'wss://irc-ws.chat.twitch.tv:443';
const RING_BUFFER_SIZE = 500;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;

function unescapeIrcTag(val) {
  return String(val || '').replace(/\\([s:\\rn])/g, (_m, ch) => {
    if (ch === 's') return ' ';
    if (ch === ':') return ';';
    if (ch === '\\') return '\\';
    if (ch === 'r') return '\r';
    if (ch === 'n') return '\n';
    return ch;
  });
}

function parseTwitchIrcLine(raw) {
  const line = String(raw || '').replace(/\r?\n$/, '');
  if (!line) return null;

  let idx = 0;
  const tags = {};
  if (line[0] === '@') {
    const sp = line.indexOf(' ');
    if (sp < 0) return null;
    const rawTags = line.slice(1, sp);
    for (const part of rawTags.split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) tags[part] = '';
      else tags[part.slice(0, eq)] = unescapeIrcTag(part.slice(eq + 1));
    }
    idx = sp + 1;
    while (line[idx] === ' ') idx++;
  }

  let prefix = '';
  if (line[idx] === ':') {
    const sp = line.indexOf(' ', idx);
    if (sp < 0) return null;
    prefix = line.slice(idx + 1, sp);
    idx = sp + 1;
    while (line[idx] === ' ') idx++;
  }

  let trailing = '';
  const trIdx = line.indexOf(' :', idx);
  const head = trIdx >= 0 ? line.slice(idx, trIdx) : line.slice(idx);
  if (trIdx >= 0) trailing = line.slice(trIdx + 2);

  const parts = head.trim().split(/\s+/).filter(Boolean);
  const command = (parts[0] || '').toUpperCase();
  const params = parts.slice(1);
  if (!command) return null;

  const nickFromPrefix = prefix.split('!')[0] || undefined;
  const displayName = tags['display-name'] || nickFromPrefix;
  const uniqueId = (nickFromPrefix || tags['display-name'] || '').toLowerCase() || undefined;
  const user = {
    uniqueId,
    nickname: displayName || uniqueId,
    userId: tags['user-id'] ? String(tags['user-id']) : undefined,
  };

  if (command === 'PING') {
    return { command: 'PING', trailing, events: [] };
  }

  if (command === 'RECONNECT') {
    return { command: 'RECONNECT', events: [] };
  }

  if (command === 'PRIVMSG') {
    const comment = stripControlChars(trailing, 500);
    const events = [];
    if (comment) {
      events.push({ type: 'chat', user, comment });
    }
    const bits = Number(tags.bits) || 0;
    if (bits > 0) {
      events.push({
        type: 'gift',
        user,
        giftName: 'Bits',
        diamondCount: bits,
        repeatCount: 1,
      });
    }
    return { command, params, tags, events };
  }

  if (command === 'USERNOTICE') {
    const msgId = String(tags['msg-id'] || '').toLowerCase();
    const events = [];
    if (['sub', 'resub', 'subgift', 'submysterygift', 'anonsubgift'].includes(msgId)) {
      const label = stripControlChars(tags['system-msg'] || msgId, 200);
      const comment = stripControlChars(trailing, 500);
      events.push({
        type: 'subscribe',
        user,
        label,
        ...(comment ? { comment } : {}),
      });
    }
    return { command, params, tags, events };
  }

  return { command, params, tags, events: [] };
}

function createTwitchChatSession({ normalizeUsername, fetchLiveStatus }) {
  return class TwitchChatSession {
    constructor(username, { chatEvents = null, wsFactory = null } = {}) {
      this.platform = 'twitch';
      this.username = normalizeUsername(username) || String(username || '').replace(/[\r\n\s#]/g, '').toLowerCase();
      this.chatEvents = chatEvents;
      this.wsFactory = wsFactory;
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
      this._viewerTimer = null;
      this._connectTimer = null;
      this._connectReject = null;
      this._connectPromise = null;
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
        platform: 'twitch',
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
      if (!this.ws) return;
      try { this.ws.removeAllListeners?.(); } catch {}
      try { this.ws.on?.('error', () => {}); } catch {}
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.close();
        } else {
          this.ws.terminate?.();
        }
      } catch {}
      this.ws = null;
    }

    async _refreshViewerCount() {
      if (this.wsFactory || this.manualClose || this.state !== 'connected') return;
      try {
        const data = await fetchLiveStatus(this.username, { noCache: true, accountId: this.accountId || null });
        if (this.manualClose || this.state !== 'connected') return;
        const viewers = data?.stream?.viewersCount;
        if (viewers != null && viewers !== this.viewerCount) {
          this.viewerCount = viewers;
          this._emitState();
        }
      } catch {}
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
        platform: 'twitch',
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

      const p = new Promise((resolve, reject) => {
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
          ? this.wsFactory(TWITCH_IRC_WS_URL)
          : new WebSocket(TWITCH_IRC_WS_URL, { agent: agent || undefined, maxHeaderSize: MAX_HTTP_HEADER_SIZE });
        this.ws = ws;

        this._connectTimer = setTimeout(() => {
          this._connectTimer = null;
          if (settled || this.manualClose || this._connectSeq !== seq || this.ws !== ws) return;
          this._cleanupWs();
          const err = new Error('Twitch IRC connection timed out');
          this.state = 'error';
          this.error = err.message;
          this.health.errorsCount++;
          this.health.lastError = { message: err.message, at: Date.now() };
          this._emitState();
          settleReject(err);
        }, 15_000);
        this._connectTimer.unref?.();

        ws.on('open', () => {
          if (this.manualClose || this._connectSeq !== seq || this.ws !== ws) {
            try { ws.removeAllListeners?.(); ws.on?.('error', () => {}); ws.terminate?.(); } catch {}
            settleReject(new Error('connection closed'));
            return;
          }
          try {
            const nick = `justinfan${Math.floor(10000 + Math.random() * 89999)}`;
            ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
            ws.send('PASS SCHMOOPIIE');
            ws.send(`NICK ${nick}`);
            ws.send(`JOIN #${this.username}`);
          } catch (err) {
            this._cleanupWs();
            this.state = 'error';
            this.error = safeError(err) || 'Twitch IRC send error';
            this._emitState();
            settleReject(err);
            return;
          }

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
            if (ws.readyState === WebSocket.OPEN) {
              try { ws.send('PING :tmi.twitch.tv'); } catch {}
            }
          }, 4 * 60_000);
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
        });

        ws.on('message', (data) => {
          if (this._connectSeq !== seq || this.ws !== ws) return;
          const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
          for (const rawLine of text.split(/\r?\n/)) {
            const parsed = parseTwitchIrcLine(rawLine);
            if (!parsed) continue;
            if (parsed.command === 'PING') {
              try { ws.send(`PONG :${parsed.trailing || 'tmi.twitch.tv'}`); } catch {}
              continue;
            }
            if (parsed.command === 'RECONNECT') {
              this.health.lastDisconnectedAt = Date.now();
              this._cleanupWs();
              if (!this.manualClose && this.hasConsumers()) {
                this.state = 'reconnecting';
                this._emitState();
                this._scheduleReconnect();
              } else {
                this.state = 'closed';
                this._emitState();
              }
              return;
            }
            for (const ev of parsed.events) {
              const { type, ...rest } = ev;
              this.push(type, rest);
            }
          }
        });

        ws.on('error', (err) => {
          if (this._connectSeq !== seq || this.ws !== ws) return;
          const msg = safeError(err) || 'Twitch IRC error';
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
            settleReject(new Error('Twitch IRC closed'));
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
      }).finally(() => {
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
        console.warn(`[chat] writer error for twitch:${this.username}:`, safeError(e));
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
        platform: 'twitch',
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
  unescapeIrcTag,
  parseTwitchIrcLine,
  createTwitchChatSession,
};
