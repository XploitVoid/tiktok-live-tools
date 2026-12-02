// lib/chat.js — Multi-platform live chat session manager (TikTok + registry-driven provider chat clients).

const { EventEmitter } = require('node:events');
const { isPlatformStealth, assertStealthTransportAllowed } = require('./stealth');
const { getProvider, normalizePlatform, sessionKey, getChatSupportedPlatforms } = require('./providers');
const { createTikTokChatSession } = require('./providers/chat/tiktok-chat');

const CHAT_SUPPORTED_PLATFORMS = getChatSupportedPlatforms();

function isChatSupported(platform = 'tiktok') {
  return CHAT_SUPPORTED_PLATFORMS.has(normalizePlatform(platform, null));
}

const chatEvents = new EventEmitter();
chatEvents.setMaxListeners(100);

const sessions = new Map(); // sessionKey(platform, username) -> ChatSession

const ChatSession = createTikTokChatSession({
  chatEvents,
  onAutoClose: (s) => {
    const k = sessionKey(s.platform || 'tiktok', s.username);
    if (sessions.get(k) === s) sessions.delete(k);
  },
});

function normalizeSessionTarget(username, platform = 'tiktok') {
  const normPlatform = normalizePlatform(platform);
  const normUser = getProvider(normPlatform).normalizeUsername(username) || String(username || '').trim();
  return { normPlatform, normUser, key: sessionKey(normPlatform, normUser) };
}

// Auto-evict any session (TikTok or multi-platform) once it transitions to 'closed'
// so ended/abandoned chats do not linger in the sessions registry.
chatEvents.on('state', (payload) => {
  if (payload?.session?.state !== 'closed') return;
  const plat = payload.platform || payload.session?.platform || 'tiktok';
  const user = payload.username || payload.session?.username;
  if (!user) return;
  const { key } = normalizeSessionTarget(user, plat);
  const current = sessions.get(key);
  if (current && current.state === 'closed') {
    sessions.delete(key);
  }
});

async function ensureSession(username, { platform = 'tiktok', source = 'ui', accountId = null, roomId = null, chatMeta = null, recorderRef = null } = {}) {
  const { normPlatform, normUser, key } = normalizeSessionTarget(username, platform);
  if (!isChatSupported(normPlatform)) {
    throw new Error(`Live chat is not yet supported for ${normPlatform}`);
  }
  let s = sessions.get(key);
  if (!s) {
    const provider = getProvider(normPlatform);
    if (normPlatform !== 'tiktok' && typeof provider.ChatSession === 'function') {
      s = new provider.ChatSession(normUser, { chatEvents, chatMeta });
    } else {
      s = new ChatSession(normUser);
    }
    sessions.set(key, s);
  }
  if (accountId !== null && accountId !== undefined) {
    s.accountId = accountId || null;
  }
  if (roomId) {
    s.roomId = String(roomId);
  }
  if (chatMeta && !s.chatMeta) {
    s.chatMeta = chatMeta;
  }
  if (source === 'ui') s.uiActive = true;
  else if (source === 'recorder') {
    if (!recorderRef || !recorderRef.released) s.recorderRefs++;
  }

  // 'reconnecting' state means a reconnect is already scheduled — don't double-trigger.
  if (s.state !== 'connected' && s.state !== 'reconnecting') {
    try {
      if (s.state === 'connecting' && s._connectPromise) {
        await s._connectPromise;
      } else if (s.state !== 'connecting') {
        await s.connect();
      }
    } catch (e) {
      if (source === 'recorder') {
        if (!recorderRef || !recorderRef.released) {
          if (recorderRef) recorderRef.released = true;
          s.recorderRefs = Math.max(0, s.recorderRefs - 1);
        }
      } else if (source === 'ui') {
        s.uiActive = false;
      }
      if (!s.hasConsumers() && sessions.get(key) === s) {
        s.disconnect();
        sessions.delete(key);
      }
      throw e;
    }
  }
  return s;
}

function getSession(username, platform = 'tiktok') {
  const { key } = normalizeSessionTarget(username, platform);
  return sessions.get(key);
}

function closeSession(username, { force = true, platform = 'tiktok' } = {}) {
  const { key } = normalizeSessionTarget(username, platform);
  const s = sessions.get(key);
  if (!s) return false;
  if (!force) {
    s.uiActive = false;
    if (s.recorderRefs > 0 || s.writers.size > 0 || s.listeners.size > 0) {
      return false;
    }
  }
  s.disconnect();
  sessions.delete(key);
  return true;
}

function releaseRecorderSession(username, writer, listener, recorderRef = null, platform = 'tiktok') {
  const { key } = normalizeSessionTarget(username, platform);
  const s = sessions.get(key);
  if (writer) {
    if (s) s.detachFile(writer);
    else { try { writer.end(); } catch {} }
  }
  if (s) {
    if (listener) s.listeners.delete(listener);
    let shouldDec = true;
    if (recorderRef) {
      if (recorderRef.released) shouldDec = false;
      else recorderRef.released = true;
    }
    if (shouldDec) {
      s.recorderRefs = Math.max(0, s.recorderRefs - 1);
    }
    if (!s.hasConsumers()) {
      s.disconnect();
      sessions.delete(key);
    }
  } else if (recorderRef) {
    recorderRef.released = true;
  }
}

function listSessions() {
  return [...sessions.values()].map((s) => s.info());
}

function closeAll() {
  for (const s of sessions.values()) s.disconnect();
  sessions.clear();
}

function enforceStealth(targetPlatform = null) {
  const filterPlat = targetPlatform ? normalizePlatform(targetPlatform, null) : null;
  if (targetPlatform && !filterPlat) return;
  for (const [key, s] of [...sessions.entries()]) {
    const plat = normalizePlatform(s.platform || 'tiktok');
    if (filterPlat && plat !== filterPlat) continue;
    if (!isPlatformStealth(plat)) continue;

    const hadAuth = Boolean(s.usedAuth || s.accountId);
    if (s.accountId) {
      s.accountId = null;
    }

    let transportBlocked = false;
    try {
      assertStealthTransportAllowed(plat, { accountId: s.accountId });
    } catch {
      transportBlocked = true;
    }

    if (hadAuth || s.state === 'connecting' || transportBlocked) {
      if (typeof s.teardownForStealth === 'function') {
        s.teardownForStealth();
      } else if (plat === 'tiktok') {
        s._connectSeq = (s._connectSeq || 0) + 1;
        s._connectPromise = null;
        if (s.reconnectTimer) {
          clearTimeout(s.reconnectTimer);
          s.reconnectTimer = null;
        }
        s._cleanupConn();
        s.usedAuth = false;
        s.state = s.hasConsumers() && !transportBlocked ? 'reconnecting' : 'closed';
        chatEvents.emit('state', { username: s.username, session: s.info() });
      } else if (transportBlocked) {
        s.disconnect();
        sessions.delete(key);
        continue;
      } else {
        continue;
      }

      if (transportBlocked) {
        s.disconnect();
        sessions.delete(key);
      } else if (s.hasConsumers()) {
        s.connect().catch(() => {
          if (!s.manualClose && s.hasConsumers() && s.state !== 'connected') {
            s.state = 'reconnecting';
            if (typeof s._emitState === 'function') s._emitState();
            else chatEvents.emit('state', { username: s.username, session: s.info() });
            s._scheduleReconnect?.();
          }
        });
      } else {
        s.disconnect();
        sessions.delete(key);
      }
    }
  }
}

module.exports = {
  CHAT_SUPPORTED_PLATFORMS,
  isChatSupported,
  ensureSession,
  getSession,
  closeSession,
  releaseRecorderSession,
  listSessions,
  closeAll,
  enforceStealth,
  ChatSession,
  chatEvents,
};
