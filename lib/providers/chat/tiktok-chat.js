// lib/providers/chat/tiktok-chat.js — TikTok LIVE WebSocket chat session (tiktok-live-connector v2.5+).

const fs = require('fs');
const {
  TikTokLiveConnection,
  WebcastEvent,
  ControlEvent,
  ControlAction,
  WebcastDeserializeConfig,
  Devices,
  Locations,
  Screens,
  getRandomPresets,
} = require('tiktok-live-connector');

const { shouldUseAnonymous, assertStealthTransportAllowed, getStealthHeaders } = require('../../stealth');
const { getTikTokClientProxyOptions, getProxyList, getActiveProxyUrl, rotateProxy } = require('../../proxy-config');
const { configureEulerSign, fetchTikTokRoomGifts, normalizeGiftList, isEulerBusinessError } = require('../../room');
const { getSettings } = require('../../settings');
const { notifyEvent } = require('../../notifications');
const { safeError, MAX_HTTP_HEADER_SIZE } = require('../../utils');

const SKIPPED_WEBCAST_MESSAGES = [
  'WebcastSystemMessage',
  'WebcastLinkMicMethod',
  'WebcastUnauthorizedMemberMessage',
  'WebcastMsgDetectMessage',
  'WebcastLinkMessage',
  'WebcastLinkLayerMessage',
  'WebcastAccessControlMessage',
  'WebcastAccessRecallMessage',
  'WebcastBoostCardMessage',
  'WebcastBottomMessage',
  'WebcastCapsuleMessage',
  'WebcastGameRankNotifyMessage',
  'WebcastGiftBroadcastMessage',
  'WebcastGiftDynamicRestrictionMessage',
  'WebcastGiftPanelUpdateMessage',
  'WebcastGiftPromptMessage',
  'WebcastGuideMessage',
  'WebcastLinkMicLayoutStateMessage',
  'WebcastLiveGameIntroMessage',
  'WebcastMarqueeAnnouncementMessage',
  'WebcastPartnershipDropsUpdateMessage',
  'WebcastPartnershipGameOfflineMessage',
  'WebcastPartnershipPunishMessage',
  'WebcastSpeakerMessage',
  'WebcastViewerPicksUpdateMessage',
];
if (WebcastDeserializeConfig && (!Array.isArray(WebcastDeserializeConfig.skipMessageTypes) || WebcastDeserializeConfig.skipMessageTypes.length === 0)) {
  WebcastDeserializeConfig.skipMessageTypes = SKIPPED_WEBCAST_MESSAGES;
}

const RING_BUFFER_SIZE = 500;
const RECONNECT_DELAYS = [2000, 5000, 10000, 20000, 30000];
const MAX_RECONNECT_ATTEMPTS = 12;

function pickFreshClientPresets() {
  if (
    Array.isArray(Devices) && Devices.length > 0 &&
    Array.isArray(Locations) && Locations.length > 0 &&
    Array.isArray(Screens) && Screens.length > 0
  ) {
    return {
      device: Devices[Math.floor(Math.random() * Devices.length)],
      location: Locations[Math.floor(Math.random() * Locations.length)],
      screen: Screens[Math.floor(Math.random() * Screens.length)],
    };
  }
  return typeof getRandomPresets === 'function' ? getRandomPresets() : undefined;
}

function isDeviceBlockedError(err) {
  return /DEVICE_BLOCKED/i.test(err?.message || '');
}

function isAuthWsError(err) {
  return (
    err?.name === 'AuthenticatedWebSocketConnectionError' ||
    /authenticate_websocket|WHITELIST_AUTHENTICATED_SESSION_ID_HOST|session cookies found/i.test(err?.message || '')
  );
}

function extractAvatar(u) {
  if (!u) return undefined;
  if (typeof u.profilePictureUrl === 'string' && u.profilePictureUrl) return u.profilePictureUrl;
  const list = u.avatarLarge?.urlList || u.avatarMedium?.urlList || u.avatarThumb?.urlList;
  if (Array.isArray(list) && list.length > 0) {
    return (
      list.find((x) => typeof x === 'string' && x.includes('100x100') && x.includes('.webp')) ||
      list.find((x) => typeof x === 'string' && x.includes('100x100') && x.includes('.jpeg')) ||
      list.find((x) => typeof x === 'string' && !x.includes('shrink')) ||
      list[0]
    );
  }
  return undefined;
}

function extractUser(u) {
  if (!u) return { uniqueId: undefined, nickname: undefined, userId: undefined, profilePictureUrl: undefined };
  return {
    uniqueId: u.displayId || u.uniqueId || undefined,
    nickname: u.nickname || u.nickName || undefined,
    userId: u.id ? String(u.id) : (u.userId ? String(u.userId) : undefined),
    profilePictureUrl: extractAvatar(u),
  };
}

function createTikTokChatSession({ chatEvents, onAutoClose } = {}) {
  class ChatSession {
    constructor(username) {
      this.username = username;
      this.events = []; // ring buffer of recent events
      this.nextId = 1;
      this.viewerCount = null;
      this.startedAt = null;
      this.state = 'idle'; // idle | connecting | connected | error | closed
      this.error = null;
      this.writers = new Set(); // fs WriteStreams that also receive events
      this.listeners = new Set(); // external event listener callbacks
      this.conn = null;
      this.manualClose = false;  // true when user-initiated disconnect
      this.uiActive = false;     // true when opened by UI (/api/chat/start)
      this.recorderRefs = 0;     // active recording jobs attached or connecting
      this.accountId = null;     // optional per-channel account override
      this.roomId = null;        // optional pre-resolved roomId to skip HTML scrape
      this.topGifters = [];      // latest top contributors from roomUser
      this.availableGifts = null;
      this._lastAlertAt = new Map();
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
      this._connectPromise = null;
      // ── Health metrics ──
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

    _cleanupConn() {
      if (this._stabilityTimer) {
        clearTimeout(this._stabilityTimer);
        this._stabilityTimer = null;
      }
      if (!this.conn) return;
      try { this.conn.removeAllListeners?.(); } catch {}
      try { Promise.resolve(this.conn.disconnect()).catch(() => {}); } catch {}
      this.conn = null;
    }

    _scheduleReconnect() {
      if (this.manualClose || !this.hasConsumers()) return;
      if (this.reconnectTimer) return;
      if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        console.warn(`[chat] @${this.username} gave up reconnecting after ${MAX_RECONNECT_ATTEMPTS} attempts`);
        this.state = 'error';
        chatEvents?.emit('state', { username: this.username, session: this.info() });
        return;
      }
      const idx = Math.min(this.reconnectAttempts, RECONNECT_DELAYS.length - 1);
      const delay = RECONNECT_DELAYS[idx];
      this.reconnectAttempts++;
      console.log(`[chat] @${this.username} scheduling reconnect in ${delay}ms (attempt #${this.reconnectAttempts})`);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.manualClose || !this.hasConsumers() || this.state === 'connected') return;
        this.state = 'reconnecting';
        this.connect().catch((e) => {
          if (this.manualClose || !this.hasConsumers() || this.state === 'connected') return;
          console.warn(`[chat] @${this.username} reconnect failed:`, safeError(e));
          this.state = 'reconnecting';
          chatEvents?.emit('state', { username: this.username, session: this.info() });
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
      // Notify external listeners (e.g. realtime highlight detector)
      for (const fn of this.listeners) {
        try { fn(ev); } catch {}
      }
      // Health tracking
      this.health.totalEventsReceived++;
      this.health.lastEventAt = ev.ts;
      chatEvents?.emit('event', { username: this.username, event: ev, session: this.info() });
      return ev;
    }

    attachFile(filePath) {
      try {
        const w = fs.createWriteStream(filePath, { flags: 'a' });
        w.on('error', (err) => {
          this.writers.delete(w);
          try { w.destroy(); } catch {}
          console.warn(`[chat] @${this.username} writer error:`, err?.message || err);
        });
        this.writers.add(w);
        return w;
      } catch {
        return null;
      }
    }

    detachFile(w) {
      if (!w) return;
      this.writers.delete(w);
      try { w.end(); } catch {}
    }

    _notifyThrottled(key, cooldownMs, type, payload) {
      const now = Date.now();
      const prev = this._lastAlertAt.get(key) || 0;
      if (now - prev < cooldownMs) return false;
      this._lastAlertAt.set(key, now);
      Promise.resolve(notifyEvent(type, payload)).catch(() => {});
      return true;
    }

    _bindEvents(conn) {
      const pushNotice = (source, rawText, user = null) => {
        const text = typeof rawText === 'string' ? rawText.replace(/[\r\n]+/g, ' ').trim() : '';
        if (!text) return;
        this.push('roomNotice', {
          source,
          text: text.slice(0, 200),
          ...(user ? { user } : {}),
        });
      };

      conn.on(WebcastEvent.CHAT, (e) => {
        const id = e?.userIdentity;
        const roles = id && (id.isAnchor || id.isModeratorOfAnchor || id.isSubscriberOfAnchor || id.isFollowerOfAnchor || id.isGiftGiverOfAnchor)
          ? {
              anchor: !!id.isAnchor,
              moderator: !!id.isModeratorOfAnchor,
              subscriber: !!id.isSubscriberOfAnchor,
              follower: !!id.isFollowerOfAnchor,
              giftGiver: !!id.isGiftGiverOfAnchor,
            }
          : undefined;
        const rawEmotes = Array.isArray(e?.emotes) ? e.emotes : [];
        const emotes = rawEmotes.length > 0
          ? rawEmotes.map((em) => ({
              emoteId: em?.emote?.emoteId || em?.emoteId || null,
              imageUrl: em?.emote?.image?.urlList?.[0] || em?.emote?.image?.url?.[0] || em?.image?.urlList?.[0] || null,
            }))
          : undefined;
        this.push('chat', {
          user: extractUser(e?.user || e),
          comment: e?.content ?? e?.comment ?? '',
          ...(e?.common?.msgId ? { msgId: String(e.common.msgId) } : {}),
          ...(roles ? { roles } : {}),
          ...(e?.atUser ? { atUser: extractUser(e.atUser) } : {}),
          ...(emotes ? { emotes } : {}),
        });
      });

      conn.on(WebcastEvent.GIFT, (e) => {
        const giftType = e?.gift?.type ?? e?.extendedGiftInfo?.type ?? e?.giftType ?? 0;
        // Streakable gifts (giftType === 1) emit intermediate ticks with repeatEnd === 0/false
        // while the combo is ongoing; wait for the final repeatEnd event to avoid double-counting.
        if (giftType === 1 && (e?.repeatEnd === 0 || e?.repeatEnd === false)) return;
        const giftId = e?.giftId ? String(e.giftId) : (e?.gift?.id ? String(e.gift.id) : undefined);
        const giftImageUrl =
          e?.gift?.image?.urlList?.[0] ||
          e?.gift?.image?.url?.[0] ||
          e?.extendedGiftInfo?.image?.url_list?.[0] ||
          e?.extendedGiftInfo?.image?.urlList?.[0] ||
          undefined;
        const senderId = e?.user?.id ? String(e.user.id) : (e?.user?.userId ? String(e.user.userId) : null);
        const targetId = e?.toUser?.id ? String(e.toUser.id) : (e?.toUser?.userId ? String(e.toUser.userId) : null);
        const toUser = e?.toUser && (!senderId || !targetId || targetId !== senderId) ? extractUser(e.toUser) : undefined;
        const senderUser = extractUser(e?.user || e);
        const giftName = e?.gift?.name ?? e?.extendedGiftInfo?.name ?? e?.giftName ?? '';
        const diamondCount = Number(e?.gift?.diamondCount ?? e?.extendedGiftInfo?.diamond_count ?? e?.diamondCount ?? 0) || 0;
        const repeatCount = Number(e?.repeatCount ?? 1) || 1;
        this.push('gift', {
          user: senderUser,
          giftName,
          diamondCount,
          repeatCount,
          giftType,
          ...(giftId ? { giftId } : {}),
          ...(giftImageUrl ? { giftImageUrl } : {}),
          ...(toUser ? { toUser } : {}),
        });
        const totalDiamonds = diamondCount * repeatCount;
        const minDiamonds = Number(getSettings().notifyBigGiftDiamonds) || 0;
        if (minDiamonds > 0 && totalDiamonds >= minDiamonds) {
          this._notifyThrottled('big_gift', 15_000, 'big_gift', {
            platform: 'tiktok',
            username: this.username,
            sender: senderUser.nickname || senderUser.uniqueId || 'Viewer',
            giftName,
            repeatCount,
            totalDiamonds,
          });
        }
      });

      conn.on(WebcastEvent.LIKE, (e) => this.push('like', {
        user: extractUser(e?.user || e),
        likeCount: Number(e?.count ?? e?.likeCount ?? 1) || 1,
        totalLikeCount: Number(e?.total ?? e?.totalLikeCount ?? 0) || 0,
      }));

      conn.on(WebcastEvent.MEMBER, (e) => this.push('member', {
        user: extractUser(e?.user || e),
      }));

      conn.on(WebcastEvent.SOCIAL, (e) => this.push('social', {
        user: extractUser(e?.user || e),
        label: e?.common?.displayText?.defaultPattern ?? e?.label ?? '',
      }));

      conn.on(WebcastEvent.FOLLOW, (e) => this.push('follow', {
        user: extractUser(e?.user || e),
      }));

      conn.on(WebcastEvent.SHARE, (e) => this.push('share', {
        user: extractUser(e?.user || e),
      }));

      // ── PK / link-mic battle ──
      conn.on(WebcastEvent.LINK_MIC_BATTLE, (e) => {
        let users = [];
        if (Array.isArray(e?.anchorsInfo)) {
          users = e.anchorsInfo
            .map((a) => a?.value?.user || a?.user)
            .filter(Boolean)
            .map((u) => extractUser(u));
        } else if (Array.isArray(e?.battleUsers)) {
          users = e.battleUsers.map((u) => extractUser(u));
        }
        this.push('pkStart', {
          battleUsers: users,
          battleId: e?.battleId ? String(e.battleId) : undefined,
        });
        if (getSettings().notifyOnPkStart) {
          this._notifyThrottled('pk_started', 60_000, 'pk_started', {
            platform: 'tiktok',
            username: this.username,
            opponents: users.map((u) => u.nickname || u.uniqueId).filter(Boolean),
          });
        }
      });

      conn.on(WebcastEvent.LINK_MIC_ARMIES, (e) => {
        const teams = Array.isArray(e?.teamArmies)
          ? e.teamArmies.map((t) => ({
              teamId: String(t?.teamId || ''),
              score: Number(t?.teamTotalScore) || 0,
              hostRank: Number(t?.hostRank) || 0,
            }))
          : [];
        const bs = e?.triggerReason ?? e?.battleStatus;
        const ended =
          bs === 2 ||
          bs === 'BATTLE_END' ||
          bs === 'TRIGGER_REASON_BATTLE_END';
        this.push(ended ? 'pkEnd' : 'pkUpdate', {
          teams,
          totalDiamondCount: Number(e?.totalDiamondCount) || 0,
          battleId: e?.battleId ? String(e.battleId) : undefined,
        });
      });

      // ── Subscribe (paid monthly subscriber) ──
      conn.on(WebcastEvent.SUB_NOTIFY, (e) => this.push('subscribe', {
        user: extractUser(e?.user || e),
      }));

      // ── Envelope (treasure box / red envelope) ──
      conn.on(WebcastEvent.ENVELOPE, (e) => {
        const dispKey = String(e?.common?.displayText?.key || '').toLowerCase();
        if (dispKey.includes('ttlive_superfanbox') || e?.envelopeInfo?.businessType === 9) return;
        this.push('envelope', {
          treasureBoxData: e?.treasureBoxData || null,
          envelopeInfo: e?.envelopeInfo || null,
        });
      });

      // ── Question (Q&A mode) ──
      conn.on(WebcastEvent.QUESTION_NEW, (e) => {
        const q = e?.data || e;
        this.push('question', {
          user: extractUser(q?.user || e),
          comment: q?.content || e?.questionText || e?.comment || '',
        });
      });

      // ── Live Intro (host intro message at stream start) ──
      conn.on(WebcastEvent.LIVE_INTRO, (e) => {
        const host = e?.user || e?.host;
        this.push('liveIntro', {
          introText: e?.content || e?.introText || '',
          host: host ? extractUser(host) : null,
        });
      });

      // ── Emote (sticker-only messages) ──
      conn.on(WebcastEvent.EMOTE, (e) => {
        const rawEmotes = Array.isArray(e?.emoteList)
          ? e.emoteList
          : Array.isArray(e?.emotes)
            ? e.emotes
            : [];
        const emotes = rawEmotes.map((em) => ({
          emoteId: em?.emoteId,
          imageUrl: em?.emoteImageUrl || em?.image?.urlList?.[0] || em?.image?.url?.[0] || null,
        }));
        this.push('emote', {
          user: extractUser(e?.user || e),
          emotes,
        });
      });

      // ── Caption / Subtitle (auto-generated by TikTok) ──
      conn.on(WebcastEvent.CAPTION_MESSAGE, (e) => {
        const contents = Array.isArray(e?.content) ? e.content : [];
        const text = contents.map((c) => c?.content || '').filter(Boolean).join(' ');
        if (!text) return;
        this.push('caption', {
          text,
          lang: contents[0]?.lang || null,
          timestampMs: e?.timestampMs ? Number(e.timestampMs) : null,
          durationMs: e?.durationMs ? Number(e.durationMs) : null,
          definite: !!e?.definite,
        });
      });

      // ── Room Pin (host pins a message) ──
      conn.on(WebcastEvent.ROOM_PIN, (e) => {
        const action = e?.action === 2 ? 'unpin' : 'pin';
        let pinnedText = null;
        let pinnedUser = null;
        if (e?.chatMessage) {
          pinnedText = e.chatMessage.content || e.chatMessage.comment || null;
          pinnedUser = extractUser(e.chatMessage.user || e.chatMessage);
        } else if (e?.giftMessage) {
          const gName = e.giftMessage.gift?.name || e.giftMessage.giftDetails?.giftName || 'Gift';
          pinnedText = `${gName}${e.giftMessage.repeatCount > 1 ? ` x${e.giftMessage.repeatCount}` : ''}`;
          pinnedUser = extractUser(e.giftMessage.user || e.giftMessage);
        } else if (e?.socialMessage) {
          pinnedText = e.socialMessage.common?.displayText?.defaultPattern || e.socialMessage.label || 'Social';
          pinnedUser = extractUser(e.socialMessage.user || e.socialMessage);
        } else if (e?.memberMessage) {
          pinnedText = e.memberMessage.common?.displayText?.defaultPattern || 'Joined';
          pinnedUser = extractUser(e.memberMessage.user || e.memberMessage);
        } else if (e?.likeMessage) {
          pinnedText = `Liked x${e.likeMessage.count ?? e.likeMessage.likeCount ?? 1}`;
          pinnedUser = extractUser(e.likeMessage.user || e.likeMessage);
        }
        this.push('roomPin', {
          action,
          pinnedText,
          pinnedUser,
          operator: e?.operator ? extractUser(e.operator) : null,
          method: e?.method || null,
          pinId: e?.pinMsgId || e?.pinId || null,
          displayDuration: e?.displayDuration ? Number(e.displayDuration) : null,
        });
      });

      // ── Rank Update (viewer rank / top gifter changes) ──
      conn.on(WebcastEvent.RANK_UPDATE, (e) => {
        const raw = Array.isArray(e?.updates) ? e.updates : (Array.isArray(e?.updatesList) ? e.updatesList : []);
        const updates = raw.map((u) => ({
          rankType: u?.rankType ?? null,
          ownerRank: u?.ownRank ?? u?.ownerRank ?? null,
          showAnimation: !!u?.showEntranceAnimation,
        }));
        if (updates.length === 0) return;
        this.push('rankUpdate', { updates });
      });

      conn.on(WebcastEvent.ROOM_USER, (e) => {
        const vc = e?.total != null
          ? Number(e.total)
          : (e?.viewerCount != null ? Number(e.viewerCount) : null);
        if (Number.isFinite(vc)) this.viewerCount = vc;
        const rawRanks = Array.isArray(e?.ranks) ? e.ranks : (Array.isArray(e?.ranksList) ? e.ranksList : []);
        const topGifters = rawRanks
          .slice(0, 5)
          .map((r, idx) => ({
            user: extractUser(r?.user),
            score: Number(r?.score ?? r?.coinCount ?? 0) || 0,
            rank: Number(r?.rank ?? (idx + 1)) || (idx + 1),
          }))
          .filter((r) => r.user.uniqueId || r.user.nickname);
        if (topGifters.length > 0) this.topGifters = topGifters;
        this.push('roomUser', {
          viewerCount: vc,
          ...(topGifters.length > 0 ? { topGifters } : {}),
          ...(e?.totalUser != null ? { totalUser: Number(e.totalUser) } : {}),
        });
      });

      // ── New Schema v3 Events (tiktok-live-connector 2.5.0) ──
      conn.on(WebcastEvent.SUPER_FAN, (e) => this.push('superFan', {
        user: extractUser(e?.user || e),
        joined: false,
      }));

      conn.on(WebcastEvent.SUPER_FAN_JOIN, (e) => this.push('superFan', {
        user: extractUser(e?.user || e),
        joined: true,
      }));

      conn.on(WebcastEvent.SUPER_FAN_BOX, (e) => this.push('superFanBox', {
        user: extractUser(e?.user || e),
        envelopeInfo: e?.envelopeInfo || null,
      }));

      conn.on(WebcastEvent.POLL_MESSAGE, (e) => {
        const info = e?.startContent || e?.endContent || e?.updateVotesContent || e?.pollBasicInfo || {};
        const options = Array.isArray(info?.optionList)
          ? info.optionList.map((o) => ({
              text: o?.optionText || o?.text || '',
              votes: Number(o?.currentTotal || o?.votes || 0) || 0,
            }))
          : [];
        this.push('poll', {
          pollId: e?.pollId ? String(e.pollId) : null,
          title: info?.title || info?.pollTitle || 'Live Poll',
          ended: !!e?.endContent,
          options,
        });
      });

      conn.on(WebcastEvent.OEC_LIVE_SHOPPING, (e) => {
        const prod = e?.popProduct || e?.productSnapShot || {};
        const title = prod?.title || prod?.productTitle || '';
        const price = prod?.price || prod?.formatPrice || '';
        if (!title && !e?.liveProductNumber) return;
        this.push('shopping', {
          actionType: e?.actionType ?? null,
          productNumber: e?.liveProductNumber ?? null,
          title: String(title || '').slice(0, 120),
          price: String(price || '').slice(0, 40),
        });
      });

      // ── Goal Update ──
      conn.on(WebcastEvent.GOAL_UPDATE, (e) => {
        const sub = Array.isArray(e?.goal?.subGoals) ? e.goal.subGoals[0] : e?.contributeSubgoal;
        const description = e?.goal?.description || '';
        const contributor = e?.contributorDisplayId || e?.contributorIdStr || (e?.contributorId ? String(e.contributorId) : '');
        const progress = Number(sub?.progress ?? e?.contributeCount ?? 0) || 0;
        const target = Number(sub?.target ?? 0) || 0;
        if (!description && !contributor && !progress && !target) return;
        this.push('goalUpdate', {
          description: String(description).slice(0, 150),
          contributor: String(contributor),
          progress,
          target,
          contributeCount: Number(e?.contributeCount || 0) || 0,
          contributeScore: Number(e?.contributeScore || 0) || 0,
        });
      });

      // ── Message Delete (moderation) ──
      conn.on(WebcastEvent.IM_DELETE, (e) => {
        const rawMsgs = Array.isArray(e?.deleteMsgIds) ? e.deleteMsgIds : (Array.isArray(e?.deleteMsgIdsList) ? e.deleteMsgIdsList : []);
        const rawUsers = Array.isArray(e?.deleteUserIds) ? e.deleteUserIds : (Array.isArray(e?.deleteUserIdsList) ? e.deleteUserIdsList : []);
        const msgIds = rawMsgs.map(String).filter(Boolean);
        const userIds = rawUsers.map(String).filter(Boolean);
        if (msgIds.length === 0 && userIds.length === 0) return;
        this.push('imDelete', { msgIds, userIds });
      });

      // ── Stream Control (pause / unpause) ──
      conn.on(WebcastEvent.CONTROL_MESSAGE, (e) => {
        const action = e?.action;
        if (action === ControlAction?.CONTROL_ACTION_STREAM_PAUSED || action === 1) {
          this.push('streamControl', { status: 'paused', action, tips: e?.tips || '' });
        } else if (action === ControlAction?.CONTROL_ACTION_STREAM_UNPAUSED || action === 2) {
          this.push('streamControl', { status: 'resumed', action, tips: e?.tips || '' });
        }
      });

      // ── Extended PK Battle Events ──
      conn.on(WebcastEvent.LINK_MIC_BATTLE_TASK, (e) => {
        this.push('pkTask', {
          battleId: e?.battleId ? String(e.battleId) : undefined,
          taskType: e?.taskMessageType ?? e?.battleTaskMessageType ?? null,
          progress: e?.taskUpdate?.taskProgress != null ? Number(e.taskUpdate.taskProgress) : null,
          result: e?.taskSettle?.taskResult ?? null,
        });
      });

      conn.on(WebcastEvent.LINK_MIC_BATTLE_PUNISH_FINISH, (e) => {
        this.push('pkPunishEnd', {
          battleId: e?.battleId ? String(e.battleId) : undefined,
          reason: e?.reason ?? null,
        });
      });

      conn.on(WebcastEvent.LINK_MIC_BATTLE_ITEM_CARD, (e) => {
        this.push('pkItemCard', {
          battleId: e?.battleId ? String(e.battleId) : undefined,
          msgType: e?.msgType ?? null,
        });
      });

      // ── Subscription Pin ──
      conn.on(WebcastEvent.SUB_PIN_EVENT, (e) => {
        const title = e?.card?.title?.defaultPattern || e?.card?.desc?.defaultPattern || '';
        this.push('subPin', {
          actionType: e?.actionType ?? null,
          title: String(title).slice(0, 150),
        });
      });

      // ── Barrage (skip superFan duplicates already handled above) ──
      conn.on(WebcastEvent.BARRAGE, (e) => {
        const keys = [e?.content?.key, e?.commonBarrageContent?.key]
          .filter((v) => typeof v === 'string' && v.length > 0)
          .map((v) => v.toLowerCase());
        if (keys.some((k) => k.includes('ttlive_superfan'))) return;
        const text = e?.content?.defaultPattern || e?.commonBarrageContent?.defaultPattern || '';
        const user = e?.user ? extractUser(e.user) : null;
        if (!text && !user) return;
        this.push('barrage', {
          user,
          text: String(text).slice(0, 200),
          scene: e?.scene || null,
        });
      });

      // ── Rank Text & Hourly Rank ──
      conn.on(WebcastEvent.RANK_TEXT, (e) => {
        const before = e?.ownerIdxBeforeUpdate ? String(e.ownerIdxBeforeUpdate) : '';
        const after = e?.ownerIdxAfterUpdate ? String(e.ownerIdxAfterUpdate) : '';
        const text = e?.content?.defaultPattern || e?.selfGetBadgeMsg?.defaultPattern || e?.otherGetBadgeMsg?.defaultPattern || '';
        if (!before && !after && !text) return;
        this.push('rankText', {
          before,
          after,
          text: String(text).slice(0, 200),
        });
      });

      conn.on(WebcastEvent.HOURLY_RANK, (e) => {
        if (!Array.isArray(e?.winners) || e.winners.length === 0) return;
        this.push('rankText', {
          before: '',
          after: '',
          text: `Hourly rank winners (${e.winners.length})`,
        });
      });

      // ── Room Notices / Banners / Toast ──
      conn.on(WebcastEvent.ROOM_NOTIFY, (e) => {
        pushNotice('notify', e?.content || e?.common?.displayText?.defaultPattern, e?.user ? extractUser(e.user) : null);
      });
      conn.on(WebcastEvent.ROOM_MESSAGE, (e) => {
        pushNotice('room', e?.content || e?.common?.displayText?.defaultPattern);
      });
      conn.on(WebcastEvent.NOTICE, (e) => {
        pushNotice('notice', e?.content || e?.noticeContent?.defaultPattern || e?.displayText?.defaultPattern || e?.title?.defaultPattern);
      });
      conn.on(WebcastEvent.TOAST, (e) => {
        pushNotice('toast', e?.common?.displayText?.defaultPattern);
      });
      conn.on(WebcastEvent.IN_ROOM_BANNER, (e) => {
        pushNotice('banner', e?.common?.displayText?.defaultPattern);
      });

      // ── Co-host / Multi-guest ──
      conn.on(WebcastEvent.LINK_MIC_FAN_TICKET_METHOD, (e) => {
        const notice = e?.fanTicketRoomNotice || e?.FanTicketRoomNotice;
        const totalFanTickets = Number(notice?.totalLinkMicFanTicket ?? notice?.TotalLinkMicFanTicket ?? 0) || 0;
        const list = notice?.userFanTicketList || notice?.UserFanTicketList;
        const guestCount = Array.isArray(list) ? list.length : 0;
        if (guestCount === 0 && totalFanTickets === 0) return;
        this.push('cohost', { kind: 'fanTicket', totalFanTickets, guestCount });
      });

      conn.on(WebcastEvent.LINK_STATE, (e) => {
        const guestCount = Array.isArray(e?.userStates) ? e.userStates.length : 0;
        if (guestCount === 0) return;
        this.push('cohost', { kind: 'state', guestCount });
      });

      // ── Moderation / Perception ──
      conn.on(WebcastEvent.ROOM_VERIFY, (e) => {
        if (!e?.content && !e?.closeRoom) return;
        this.push('moderation', {
          kind: 'verify',
          text: String(e?.content || '').slice(0, 200),
          closeRoom: !!e?.closeRoom,
        });
      });

      conn.on(WebcastEvent.PERCEPTION, (e) => {
        const text = e?.toast?.defaultPattern || e?.floatText?.defaultPattern || e?.dialog?.title?.defaultPattern || '';
        if (!text && !e?.showViolationWarning) return;
        this.push('moderation', {
          kind: 'warning',
          text: String(text).slice(0, 200),
          closeRoom: false,
        });
      });

      conn.on(WebcastEvent.STREAM_END, (e) => {
        if (this.conn !== conn) return;
        const action = e?.action ?? null;
        const suspended = action === ControlAction?.CONTROL_ACTION_STREAM_SUSPENDED || action === 4;
        this.push('streamEnd', { action, suspended });
        if (suspended && getSettings().notifyOnStreamSuspended) {
          this._notifyThrottled('stream_suspended', 60_000, 'stream_suspended', {
            platform: 'tiktok',
            username: this.username,
          });
        }
        this.disconnect(); // streamEnd is final — no auto-reconnect
        if (typeof onAutoClose === 'function') onAutoClose(this);
      });

      conn.on(ControlEvent.DISCONNECTED, () => {
        // Ignore stale disconnect events from replaced fallback attempts or while connect() is still falling back
        if (this.conn !== conn) return;
        if (this.state === 'connecting') return;
        this._cleanupConn();
        if (this.manualClose || !this.hasConsumers()) {
          this.state = 'closed';
          chatEvents?.emit('state', { username: this.username, session: this.info() });
          return;
        }
        console.warn(`[chat] @${this.username} disconnected unexpectedly`);
        this.state = 'reconnecting';
        this.health.lastDisconnectedAt = Date.now();
        this.health.reconnectCount++;
        chatEvents?.emit('state', { username: this.username, session: this.info() });
        this._scheduleReconnect();
      });

      conn.on(ControlEvent.ERROR, (err) => {
        if (this.conn && this.conn !== conn) return;
        const msg = safeError(err?.exception?.message || err?.message || err?.info || String(err));
        this.error = msg;
        this.health.errorsCount++;
        this.health.lastError = { message: msg, at: Date.now() };
      });
    }

    _buildConnectOpts({ forceAnon = false, clientPresets = null, forceWeb = false } = {}) {
      configureEulerSign();
      const s = getSettings();
      const anon = shouldUseAnonymous('tiktok', { accountId: this.accountId, forceAnon });
      const proxyOpts = getTikTokClientProxyOptions();
      const baseWebClientOpts = {
        maxHeaderSize: MAX_HTTP_HEADER_SIZE,
        ...(proxyOpts.webClientOptions || {}),
      };
      const opts = {
        processInitialData: !!s.tiktokProcessInitialData,
        enableExtendedGiftInfo: !!s.tiktokExtendedGiftInfo,
        fetchRoomInfoOnConnect: false, // we already fetched it via API
        authenticateWs: false,
        ...proxyOpts,
        webClientOptions: baseWebClientOpts,
        wsClientOptions: {
          maxHeaderSize: MAX_HTTP_HEADER_SIZE,
          ...(proxyOpts.wsClientOptions || {}),
        },
      };
      if (clientPresets) {
        opts.clientPresets = clientPresets;
      } else if (anon) {
        const fresh = pickFreshClientPresets();
        if (fresh) opts.clientPresets = fresh;
      }
      if (anon) {
        baseWebClientOpts.headers = {
          ...(baseWebClientOpts.headers || {}),
          ...getStealthHeaders({ isAnon: true, platform: 'tiktok' }),
        };
      } else {
        // Snapshot credentials so a switchTo() during connect() doesn't leak.
        const { getActiveCredentials, getCredentialsById } = require('../../accounts');
        const creds = this.accountId ? getCredentialsById(this.accountId) : getActiveCredentials();
        if (creds.sessionId) {
          opts.session = {
            cookie: {
              type: 'cookie',
              value: {
                sessionId: creds.sessionId,
                ttTargetIdc: creds.ttTargetIdc || '',
              },
            },
          };
          opts.authenticateWs = true;
          if (s.tiktokUseMobileWs && !forceWeb) {
            opts.useMobile = true;
          }
        }
      }
      if (process.env.EULER_API_KEY) opts.signApiKey = process.env.EULER_API_KEY;
      return opts;
    }

    _createConnection(opts) {
      return new TikTokLiveConnection(this.username, opts);
    }

    async _attemptConnect({ forceAnon = false, clientPresets = null, forceWeb = false } = {}) {
      this._cleanupConn();
      assertStealthTransportAllowed('tiktok', { accountId: this.accountId, forceAnon });
      const opts = this._buildConnectOpts({ forceAnon, clientPresets, forceWeb });
      this.usedAuth = !!opts.authenticateWs;
      const conn = this._createConnection(opts);
      this.conn = conn;
      this._bindEvents(conn);
      const state = await conn.connect(this.roomId || undefined);
      if (this.manualClose || this.conn !== conn) {
        try { conn.removeAllListeners?.(); } catch {}
        try { Promise.resolve(conn.disconnect()).catch(() => {}); } catch {}
        throw new Error('connection closed');
      }
      return { state, usedAuth: !!opts.authenticateWs };
    }

    async connect() {
      if (this.state === 'connecting' && this._connectPromise) return this._connectPromise;
      if (this.state === 'connected') return;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this._cleanupConn();
      const seq = (this._connectSeq = (this._connectSeq || 0) + 1);
      this.manualClose = false;
      this.state = 'connecting';
      this.error = null;

      const p = (async () => {
        const initialOpts = this._buildConnectOpts({ forceAnon: false });
        const usedAuthInitially = !!initialOpts.authenticateWs;
        const usedMobileInitially = !!initialOpts.useMobile;
        let result;
        try {
          result = await this._attemptConnect({ forceAnon: false });
          if (this.manualClose || this._connectSeq !== seq) {
            throw new Error('connection closed');
          }
        } catch (firstErr) {
          if (this.manualClose || this._connectSeq !== seq) throw firstErr;
          let activeErr = firstErr;
          if (usedMobileInitially) {
            console.warn(`[chat] @${this.username} mobile WebSocket failed, retrying authenticated Web WS:`, safeError(firstErr));
            try {
              result = await this._attemptConnect({ forceAnon: false, forceWeb: true });
              if (this.manualClose || this._connectSeq !== seq) {
                throw new Error('connection closed');
              }
            } catch (webErr) {
              if (this.manualClose || this._connectSeq !== seq) throw webErr;
              activeErr = webErr;
            }
          }

          const blocked = isDeviceBlockedError(activeErr);
          const authErr = isAuthWsError(activeErr);

          let fallbackErr = activeErr;
          if (!result && ((usedAuthInitially && (blocked || authErr)) || (!usedAuthInitially && blocked))) {
            const hasFailoverProxy = getProxyList().length > 1;
            const usedProxy = getActiveProxyUrl();
            if (!usedAuthInitially && hasFailoverProxy) rotateProxy(usedProxy);
            console.warn(
              `[chat] @${this.username} WebSocket ${blocked ? 'DEVICE_BLOCKED' : 'auth error'}, ` +
              `retrying ${usedAuthInitially ? 'anonymous + ' : ''}fresh device preset` +
              `${!usedAuthInitially && hasFailoverProxy ? ' + failover proxy' : ''}`
            );
            try {
              result = await this._attemptConnect({
                forceAnon: true,
                clientPresets: pickFreshClientPresets(),
              });
            } catch (secondErr) {
              fallbackErr = secondErr;
              if (!this.manualClose && this._connectSeq === seq && usedAuthInitially && isDeviceBlockedError(secondErr) && hasFailoverProxy) {
                rotateProxy(usedProxy);
                console.warn(`[chat] @${this.username} anonymous retry DEVICE_BLOCKED, rotating proxy`);
                try {
                  result = await this._attemptConnect({
                    forceAnon: true,
                    clientPresets: pickFreshClientPresets(),
                  });
                } catch (thirdErr) {
                  fallbackErr = thirdErr;
                }
              }
            }
          }

          if (this.manualClose || this._connectSeq !== seq) {
            throw fallbackErr;
          }

          if (!result) {
            this._cleanupConn();
            this.state = 'error';
            let msg = safeError(fallbackErr) || 'TikTok WebSocket connection failed';
            if (/Unexpected server response: 200/i.test(msg) || /SignatureRateLimitError/i.test(msg)) {
              msg += ' — Euler Stream signing rate-limited. Sign up free at https://www.eulerstream.com and set EULER_API_KEY in .env';
            } else if (isDeviceBlockedError(fallbackErr)) {
              msg += ' — TikTok WebSocket rejected device/IP (try Stealth Mode, another proxy, or EULER_API_KEY)';
            }
            this.error = msg;
            this.push('error', { error: msg });
            throw fallbackErr;
          }
        }

        if (this.manualClose || this._connectSeq !== seq) {
          return;
        }

        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        const { state, usedAuth } = result;
        if (state?.roomId) this.roomId = String(state.roomId);
        this.usedAuth = !!usedAuth;
        this.state = 'connected';
        this.startedAt = this.startedAt || Date.now();
        this.health.lastConnectedAt = Date.now();
        if (this._stabilityTimer) clearTimeout(this._stabilityTimer);
        this._stabilityTimer = setTimeout(() => {
          this._stabilityTimer = null;
          if (!this.manualClose && this.state === 'connected' && this._connectSeq === seq) {
            this.reconnectAttempts = 0;
          }
        }, 30_000);
        this._stabilityTimer.unref?.();
        this.push('connected', { roomId: state?.roomId ?? this.roomId ?? null });
      })().finally(() => {
        if (this._connectPromise === p) {
          this._connectPromise = null;
        }
      });
      this._connectPromise = p;
      return p;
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
      this._cleanupConn();
      for (const w of this.writers) { try { w.end(); } catch {} }
      this.writers.clear();
      this.listeners.clear();
      this.state = 'closed';
      chatEvents?.emit('state', { username: this.username, session: this.info() });
    }

    async sendMessage(content) {
      const cleaned = typeof content === 'string'
        ? content.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim().slice(0, 300)
        : '';
      if (!cleaned) {
        const err = new Error('Message content is empty');
        err.code = 'INVALID_CONTENT';
        throw err;
      }
      if (this.state !== 'connected' || !this.conn) {
        const err = new Error('Chat session is not connected');
        err.code = 'NOT_CONNECTED';
        throw err;
      }
      if (!this.usedAuth) {
        const err = new Error('Sending TikTok chat requires an authenticated TikTok session (disable Stealth Mode)');
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
      if (!process.env.EULER_API_KEY) {
        const err = new Error('Sending TikTok chat requires EULER_API_KEY in .env');
        err.code = 'EULER_KEY_REQUIRED';
        throw err;
      }
      try {
        const res = await this.conn.sendMessage(cleaned, this.roomId || undefined);
        return { ok: true, response: res ?? null };
      } catch (e) {
        if (e?.name === 'PremiumFeatureError') {
          const err = new Error(e.message || 'Euler Stream premium plan required for sending chat');
          err.code = 'EULER_PREMIUM_REQUIRED';
          throw err;
        }
        throw e;
      }
    }

    extractObservedGifts() {
      const byKey = new Map();
      for (const ev of this.events) {
        if (ev.type !== 'gift') continue;
        const key = ev.giftId || ev.giftName;
        if (!key) continue;
        if (!byKey.has(key)) {
          byKey.set(key, {
            id: ev.giftId ? String(ev.giftId) : String(ev.giftName),
            name: ev.giftName || `Gift #${key}`,
            diamondCount: Number(ev.diamondCount) || 0,
            type: Number(ev.giftType) || 0,
            describe: '',
            imageUrl: ev.giftImageUrl || null,
          });
        }
      }
      return [...byKey.values()];
    }

    async getAvailableGifts() {
      if (Array.isArray(this.availableGifts) && this.availableGifts.length > 0) {
        return { gifts: this.availableGifts, source: 'catalog', requiresBusinessPlan: false };
      }
      if (Array.isArray(this.conn?.availableGifts) && this.conn.availableGifts.length > 0) {
        this.availableGifts = normalizeGiftList(this.conn.availableGifts);
        if (this.availableGifts.length > 0) {
          return { gifts: this.availableGifts, source: 'catalog', requiresBusinessPlan: false };
        }
      }
      try {
        const gifts = await fetchTikTokRoomGifts(this.username, {
          roomId: this.roomId,
          accountId: this.accountId,
        });
        if (gifts.length > 0) {
          this.availableGifts = gifts;
          return { gifts, source: 'catalog', requiresBusinessPlan: false };
        }
      } catch (e) {
        if (e?.code === 'STEALTH_PROXY_REQUIRED') throw e;
        const observed = this.extractObservedGifts();
        return {
          gifts: observed,
          source: observed.length > 0 ? 'live' : 'unavailable',
          requiresBusinessPlan: e?.code === 'EULER_BUSINESS_REQUIRED' || isEulerBusinessError(e),
        };
      }
      const observed = this.extractObservedGifts();
      return {
        gifts: observed,
        source: observed.length > 0 ? 'live' : 'unavailable',
        requiresBusinessPlan: false,
      };
    }

    snapshot(sinceId = 0) {
      return this.events.filter((e) => e.id > sinceId);
    }

    info() {
      return {
        platform: this.platform || 'tiktok',
        username: this.username,
        state: this.state,
        error: this.error,
        stealth: !this.usedAuth,
        startedAt: this.startedAt,
        viewerCount: this.viewerCount,
        topGifters: this.topGifters || [],
        canSend: this.state === 'connected' && !!this.usedAuth && !!process.env.EULER_API_KEY,
        eventCount: this.events.length,
        lastEventId: this.nextId - 1,
        hasFileWriter: this.writers.size > 0,
        health: this.health,
      };
    }
  }

  return ChatSession;
}

module.exports = {
  createTikTokChatSession,
  SKIPPED_WEBCAST_MESSAGES,
  pickFreshClientPresets,
  isDeviceBlockedError,
  isAuthWsError,
  extractAvatar,
  extractUser,
};
