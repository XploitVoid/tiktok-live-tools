import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { ShieldOff, MessageSquare, Send, Gift } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/lib/i18n'
import { startChat, stopChat, getChatEvents, sendChatMessage, getTikTokGifts } from '@/lib/api'
import { useEventStream } from '@/lib/useEventStream'
import { fmtTime } from '@/lib/format'
import { normalizePlatform } from '@/lib/utils'
import { getKeywords, addKeyword, removeKeyword } from '@/lib/chatHighlight'
import { ChatEventRow } from '@/components/ChatEventRow'
import { ChatGiftCatalog } from '@/components/chat/ChatGiftCatalog'
import {
  ChatOverlays,
  type ActiveGoalState,
  type ActivePkState,
  type ActivePollState,
} from '@/components/chat/ChatOverlays'
import type { ChatEvent, ChatPollResult, ChatTopGifter, TikTokGiftItem, Platform } from '@/lib/types'
import { toast } from 'sonner'

function isSpam(comment: string | undefined): boolean {
  if (!comment) return false
  let score = 0
  const len = comment.length
  if (len <= 3 && /^(.)\1+$/.test(comment)) score += 40
  const emojiMatches = comment.match(/\p{Extended_Pictographic}/gu) || []
  const emojiRatio = emojiMatches.length / Math.max(1, [...comment].length)
  if (emojiRatio > 0.7 && len > 4) score += 30
  if (/(.)\1{5,}/.test(comment)) score += 25
  if (len > 10 && comment === comment.toUpperCase() && /[A-Z]/.test(comment)) score += 15
  if (/https?:\/\//i.test(comment)) score += 50
  if (/\b(follow|subscribe|check|click|link|bio)\b/i.test(comment) && /https?:\/\//i.test(comment)) score += 30
  const words = comment.split(/\s+/)
  if (words.length >= 4) {
    const unique = new Set(words.map((w) => w.toLowerCase()))
    if (unique.size <= 2) score += 35
  }
  return score >= 40
}

interface Props {
  username: string
  platform?: Platform
}

export function ChatPanel({ username, platform }: Props) {
  const { t } = useI18n()
  const resolvedPlatform = normalizePlatform(platform)
  const [events, setEvents] = useState<ChatEvent[]>([])
  const [state, setState] = useState('')
  const [chatError, setChatError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [autoScroll, setAutoScroll] = useState(true)
  const [eventCount, setEventCount] = useState(0)
  const [keywords, setKeywords] = useState<string[]>(getKeywords())
  const [kwInput, setKwInput] = useState('')
  const [hideSpam, setHideSpam] = useState(false)
  const [pinnedMessage, setPinnedMessage] = useState<{ text: string; user: string } | null>(null)
  const [activePk, setActivePk] = useState<ActivePkState | null>(null)
  const [activeGoal, setActiveGoal] = useState<ActiveGoalState | null>(null)
  const [activePoll, setActivePoll] = useState<ActivePollState | null>(null)
  const [deletedMsgIds, setDeletedMsgIds] = useState<Set<string>>(() => new Set())
  const [deletedUserIds, setDeletedUserIds] = useState<Set<string>>(() => new Set())
  const [topGifters, setTopGifters] = useState<ChatTopGifter[]>([])
  const [canSend, setCanSend] = useState(false)
  const [sendText, setSendText] = useState('')
  const [sending, setSending] = useState(false)
  const [giftQuery, setGiftQuery] = useState('')
  const [giftsState, setGiftsState] = useState<{
    target: string
    open: boolean
    items: TikTokGiftItem[] | null
    source: 'catalog' | 'live' | 'unavailable' | null
    requiresBusinessPlan: boolean
    loading: boolean
    error: string | null
  }>({ target: '', open: false, items: null, source: null, requiresBusinessPlan: false, loading: false, error: null })
  const feedRef = useRef<HTMLDivElement>(null)
  const lastIdRef = useRef(0)
  const streamingRef = useRef(false)
  const actionSeqRef = useRef(0)
  const activeTargetRef = useRef<string | null>(`${resolvedPlatform}:${username}`)

  useEffect(() => {
    streamingRef.current = streaming
  }, [streaming])

  useEffect(() => {
    const targetKey = `${resolvedPlatform}:${username}`
    activeTargetRef.current = targetKey
    return () => {
      activeTargetRef.current = null
      if (streamingRef.current) {
        void stopChat(username, resolvedPlatform).catch(() => {})
      }
    }
  }, [username, resolvedPlatform])

  const refreshKeywords = useCallback(() => setKeywords(getKeywords()), [])

  const handleAddKeyword = () => {
    const tokens = kwInput.split(',').map((s) => s.trim()).filter(Boolean)
    if (!tokens.length) return
    for (const token of tokens) {
      addKeyword(token)
    }
    setKwInput('')
    refreshKeywords()
  }

  const handleRemoveKeyword = (w: string) => {
    removeKeyword(w)
    refreshKeywords()
  }

  const applyChatState = useCallback((nextState?: string | null, error?: string | null, viewerCount?: number, nextCanSend?: boolean, nextTopGifters?: ChatTopGifter[]) => {
    if (typeof nextCanSend === 'boolean') setCanSend(nextCanSend)
    if (Array.isArray(nextTopGifters) && nextTopGifters.length > 0) setTopGifters(nextTopGifters)
    if (!nextState) return
    const viewerPart = viewerCount != null ? ` · ${viewerCount.toLocaleString()}` : ''
    const errPart = error ? `: ${error}` : ''
    setState(`${nextState}${errPart}${viewerPart}`)
    if (error || nextState === 'error') {
      setChatError(error || nextState)
    } else {
      setChatError(null)
    }
    if (nextState === 'closed' || nextState === 'error' || nextState === 'stopped' || nextState === 'idle') {
      streamingRef.current = false
      setStreaming(false)
      setConnecting(false)
      setCanSend(false)
    } else if (nextState === 'connecting') {
      setConnecting(true)
    } else if (nextState === 'connected' || nextState === 'listening' || nextState === 'live') {
      setConnecting(false)
    }
  }, [])

  const ingestEvents = useCallback((
    incoming: ChatEvent[],
    nextState?: string | null,
    viewerCount?: number,
    error?: string | null,
    nextCanSend?: boolean,
    nextTopGifters?: ChatTopGifter[],
  ) => {
    applyChatState(nextState, error, viewerCount, nextCanSend, nextTopGifters)
    if (!incoming.length) return
    const fresh = incoming.filter((ev) => ev.id > lastIdRef.current)
    if (!fresh.length) return
    const newDelMsgs: string[] = []
    const newDelUsers: string[] = []
    for (const ev of fresh) {
      lastIdRef.current = Math.max(lastIdRef.current, ev.id)
      if (ev.type === 'roomPin') {
        if (ev.action === 'unpin') {
          setPinnedMessage(null)
        } else if (ev.pinnedText) {
          setPinnedMessage({
            text: ev.pinnedText,
            user: ev.pinnedUser?.nickname || ev.pinnedUser?.uniqueId || '?',
          })
        }
      } else if (ev.type === 'roomUser' && Array.isArray(ev.topGifters) && ev.topGifters.length > 0) {
        setTopGifters(ev.topGifters)
      } else if (ev.type === 'imDelete') {
        if (Array.isArray(ev.msgIds)) newDelMsgs.push(...ev.msgIds)
        if (Array.isArray(ev.userIds)) newDelUsers.push(...ev.userIds)
      } else if (ev.type === 'pkStart') {
        const opponents = (ev.battleUsers || []).map((u) => u.nickname || u.uniqueId).filter((s): s is string => Boolean(s))
        setActivePk({ opponents, teams: [], totalDiamonds: 0, ended: false })
      } else if (ev.type === 'pkUpdate' || ev.type === 'pkEnd') {
        const ended = ev.type === 'pkEnd'
        setActivePk((prev) => ({
          opponents: prev?.opponents || [],
          teams: (ev.teams || []).map((tm) => ({ teamId: tm.teamId, score: tm.score })),
          totalDiamonds: ev.totalDiamondCount ?? prev?.totalDiamonds ?? 0,
          ended,
        }))
      } else if (ev.type === 'goalUpdate') {
        setActiveGoal({
          description: ev.description || '',
          progress: ev.progress ?? 0,
          target: ev.target ?? 0,
          contributor: ev.contributor || '',
        })
      } else if (ev.type === 'poll') {
        setActivePoll({
          title: ev.title || 'Live Poll',
          options: ev.options || [],
          ended: !!ev.ended,
        })
      }
    }
    if (newDelMsgs.length > 0) {
      setDeletedMsgIds((prev) => new Set([...prev, ...newDelMsgs].slice(-500)))
    }
    if (newDelUsers.length > 0) {
      setDeletedUserIds((prev) => new Set([...prev, ...newDelUsers].slice(-500)))
    }
    setEvents((prev) => [...prev, ...fresh].slice(-300))
    setEventCount((prev) => prev + fresh.length)
  }, [applyChatState])

  useEffect(() => {
    const targetKey = `${resolvedPlatform}:${username}`
    const onVis = () => {
      if (document.hidden || !streamingRef.current) return
      getChatEvents(username, lastIdRef.current, resolvedPlatform)
        .then((res) => {
          if (activeTargetRef.current !== targetKey || !res) return
          ingestEvents(res.events || [], res.state, res.viewerCount, res.error, res.canSend, res.topGifters)
        })
        .catch(() => { /* ignore catch-up errors */ })
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [username, resolvedPlatform, ingestEvents])

  const sseQuery = streaming
    ? `chat=${encodeURIComponent(username)}&platform=${resolvedPlatform}&sinceId=0`
    : null
  const sseHandlers = useMemo(() => ({
    chat_snapshot: (raw: unknown) => {
      const snap = raw as ChatPollResult
      ingestEvents(snap.events || [], snap.state, snap.viewerCount, snap.error, snap.canSend, snap.topGifters)
    },
    chat_event: (raw: unknown) => {
      const msg = raw as { event?: ChatEvent; state?: string; error?: string | null; viewerCount?: number; canSend?: boolean; topGifters?: ChatTopGifter[] }
      if (msg?.event) ingestEvents([msg.event], msg.state, msg.viewerCount, msg.error, msg.canSend, msg.topGifters)
      else if (msg?.state) applyChatState(msg.state, msg.error, msg.viewerCount, msg.canSend, msg.topGifters)
    },
    chat_state: (raw: unknown) => {
      const msg = raw as { state?: string; error?: string | null; viewerCount?: number; canSend?: boolean; topGifters?: ChatTopGifter[] }
      applyChatState(msg?.state, msg?.error, msg?.viewerCount, msg?.canSend, msg?.topGifters)
    },
  }), [ingestEvents, applyChatState])

  useEventStream(sseQuery, sseHandlers, streaming)

  useEffect(() => {
    if (autoScroll && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight
    }
  }, [events, autoScroll])

  const handleStart = async () => {
    if (streaming || connecting) return
    const seq = ++actionSeqRef.current
    const targetUser = username
    const targetPlatform = resolvedPlatform
    const targetKey = `${targetPlatform}:${targetUser}`
    setConnecting(true)
    setChatError(null)
    lastIdRef.current = 0
    setEventCount(0)
    setEvents([])
    setPinnedMessage(null)
    setActivePk(null)
    setActiveGoal(null)
    setActivePoll(null)
    setDeletedMsgIds(new Set())
    setDeletedUserIds(new Set())
    setTopGifters([])
    setCanSend(false)
    setState(t('chatConnecting'))
    try {
      await startChat(targetUser, targetPlatform)
      if (activeTargetRef.current !== targetKey || actionSeqRef.current !== seq) {
        if (activeTargetRef.current !== targetKey) {
          void stopChat(targetUser, targetPlatform).catch(() => {})
        }
        return
      }
      streamingRef.current = true
      setStreaming(true)
    } catch (e: unknown) {
      if (activeTargetRef.current === targetKey && actionSeqRef.current === seq) {
        applyChatState('error', e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (activeTargetRef.current === targetKey && actionSeqRef.current === seq) {
        setConnecting(false)
      }
    }
  }

  const handleStop = async () => {
    const seq = ++actionSeqRef.current
    const targetKey = `${resolvedPlatform}:${username}`
    streamingRef.current = false
    setStreaming(false)
    setConnecting(false)
    setChatError(null)
    setState(t('chatStopping'))
    try { await stopChat(username, resolvedPlatform) } catch { /* ignore */ }
    if (activeTargetRef.current === targetKey && actionSeqRef.current === seq) {
      setState(t('chatStopped'))
      setCanSend(false)
    }
  }

  const handleSend = async () => {
    const content = sendText.trim()
    if (!content || sending || !canSend || resolvedPlatform !== 'tiktok') return
    setSending(true)
    try {
      await sendChatMessage(username, content, 'tiktok')
      setSendText('')
    } catch (e: unknown) {
      toast.error(t('chatSendFailed'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setSending(false)
    }
  }

  const targetKey = `${resolvedPlatform}:${username}`
  const isCurrentGiftTarget = giftsState.target === targetKey
  const giftsOpen = isCurrentGiftTarget && giftsState.open
  const gifts = isCurrentGiftTarget ? giftsState.items : null
  const giftsSource = isCurrentGiftTarget ? giftsState.source : null
  const giftsRequiresBusiness = isCurrentGiftTarget ? giftsState.requiresBusinessPlan : false
  const giftsLoading = isCurrentGiftTarget && giftsState.loading
  const giftsError = isCurrentGiftTarget ? giftsState.error : null
  const filteredGifts = useMemo(() => {
    if (!gifts) return []
    const q = giftQuery.trim().toLowerCase()
    if (!q) return gifts
    return gifts.filter((g) => g.name.toLowerCase().includes(q) || String(g.diamondCount) === q)
  }, [gifts, giftQuery])

  const loadGifts = useCallback(async () => {
    if (resolvedPlatform !== 'tiktok') return
    const key = `${resolvedPlatform}:${username}`
    setGiftsState((prev) => ({
      target: key,
      open: true,
      items: prev.target === key ? prev.items : null,
      source: prev.target === key ? prev.source : null,
      requiresBusinessPlan: prev.target === key ? prev.requiresBusinessPlan : false,
      loading: true,
      error: null,
    }))
    try {
      const res = await getTikTokGifts(username)
      if (activeTargetRef.current !== key) return
      const sorted = [...(res.gifts || [])].sort((a, b) => a.diamondCount - b.diamondCount)
      setGiftsState({
        target: key,
        open: true,
        items: sorted,
        source: res.source || 'catalog',
        requiresBusinessPlan: !!res.requiresBusinessPlan,
        loading: false,
        error: null,
      })
    } catch (e: unknown) {
      if (activeTargetRef.current !== key) return
      setGiftsState((prev) => ({
        target: key,
        open: prev.target === key ? prev.open : true,
        items: prev.target === key ? prev.items : null,
        source: prev.target === key ? prev.source : null,
        requiresBusinessPlan: prev.target === key ? prev.requiresBusinessPlan : false,
        loading: false,
        error: e instanceof Error ? e.message : t('chatGiftsError'),
      }))
    }
  }, [username, resolvedPlatform, t])

  const handleToggleGifts = () => {
    if (giftsOpen) {
      setGiftsState((prev) => ({ ...prev, open: false }))
      return
    }
    if (gifts === null && !giftsLoading) {
      void loadGifts()
    } else {
      setGiftsState((prev) => ({ ...prev, target: targetKey, open: true }))
    }
  }

  return (
    <div className="flex flex-col h-full min-h-[300px] overflow-hidden">
      <div className="flex items-center justify-between gap-1.5 flex-wrap mb-2">
        <h2 className="font-semibold text-foreground flex items-center gap-1.5 text-sm min-w-0 flex-1">
          <MessageSquare className="w-4 h-4 text-muted-foreground shrink-0" />
          <span className="shrink-0">{t('chatTitle')}</span>
          {state && (
            <span
              className={`text-xs font-normal font-mono tabular-nums truncate ${chatError ? 'text-destructive' : 'text-muted-foreground'}`}
              title={state}
            >
              · {state}
            </span>
          )}
        </h2>
        <div className="flex items-center gap-1 shrink-0">
          {resolvedPlatform === 'tiktok' && (
            <Button
              size="xs"
              variant={giftsOpen ? 'default' : 'outline'}
              onClick={handleToggleGifts}
              className="cursor-pointer px-1.5"
              title={t('chatGiftsTitle')}
              aria-label={t('chatGiftsTitle')}
            >
              <Gift className="w-3.5 h-3.5" />
            </Button>
          )}
          <Button size="xs" onClick={handleStart} disabled={streaming || connecting} className="cursor-pointer">
            {t('chatStart')}
          </Button>
          <Button size="xs" variant="secondary" onClick={handleStop} disabled={!streaming} className="cursor-pointer">
            {t('chatStop')}
          </Button>
        </div>
      </div>

      {resolvedPlatform === 'tiktok' && giftsOpen && (
        <ChatGiftCatalog
          gifts={gifts}
          filteredGifts={filteredGifts}
          giftsSource={giftsSource}
          giftsRequiresBusiness={giftsRequiresBusiness}
          giftsLoading={giftsLoading}
          giftsError={giftsError}
          giftQuery={giftQuery}
          setGiftQuery={setGiftQuery}
          onReload={() => void loadGifts()}
          onClose={() => { setGiftsState((prev) => ({ ...prev, open: false })); setGiftQuery('') }}
        />
      )}

      <ChatOverlays
        keywords={keywords}
        kwInput={kwInput}
        setKwInput={setKwInput}
        onAddKeyword={handleAddKeyword}
        onRemoveKeyword={handleRemoveKeyword}
        topGifters={topGifters}
        pinnedMessage={pinnedMessage}
        onDismissPin={() => setPinnedMessage(null)}
        activePk={activePk}
        onDismissPk={() => setActivePk(null)}
        activeGoal={activeGoal}
        onDismissGoal={() => setActiveGoal(null)}
        activePoll={activePoll}
        onDismissPoll={() => setActivePoll(null)}
      />

      <div ref={feedRef} role="log" aria-live="polite" className="chat-feed flex-1 min-h-0 bg-secondary/70 border border-border/50 rounded-lg p-2 overflow-y-auto text-xs space-y-1">
        {events.length === 0 ? (
          <p className="text-muted-foreground">{t('chatEmptyHint').replace('{action}', t('chatStart'))}</p>
        ) : (
          events
            .filter((ev) => !hideSpam || ev.type !== 'chat' || !isSpam(ev.comment))
            .map((ev) => {
              const isDeleted = ev.type === 'chat' && Boolean(
                (ev.msgId && deletedMsgIds.has(ev.msgId)) ||
                (ev.user?.userId && deletedUserIds.has(ev.user.userId)),
              )
              return <ChatEventRow key={ev.id} event={ev} timeText={fmtTime(ev.ts)} keywords={keywords} deleted={isDeleted} />
            })
        )}
      </div>
      {resolvedPlatform === 'tiktok' && streaming && (
        <div className="flex items-center gap-1.5 mt-1.5" title={!canSend ? t('chatSendDisabledHint') : undefined}>
          <Input
            value={sendText}
            onChange={(e) => setSendText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleSend() }}
            placeholder={canSend ? t('chatSendPlaceholder') : t('chatSendDisabledHint')}
            disabled={!canSend || sending}
            maxLength={300}
            className="h-7 text-xs flex-1"
          />
          <Button
            size="xs"
            onClick={() => void handleSend()}
            disabled={!canSend || sending || !sendText.trim()}
            className="h-7 cursor-pointer shrink-0"
          >
            <Send className="w-3 h-3 mr-1" />
            {t('chatSendBtn')}
          </Button>
        </div>
      )}
      <div className="text-xs text-muted-foreground mt-1 flex justify-between items-center">
        <span className="font-mono tabular-nums">{eventCount} {t('chatEventsCount')}</span>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <Checkbox
              checked={hideSpam}
              onCheckedChange={(v) => setHideSpam(!!v)}
              className="w-3.5 h-3.5"
            />
            <ShieldOff className="w-3 h-3" />
            {t('spamHide')}
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <Checkbox
              checked={autoScroll}
              onCheckedChange={(v) => setAutoScroll(!!v)}
              className="w-3.5 h-3.5"
            />
            {t('autoScroll')}
          </label>
        </div>
      </div>
    </div>
  )
}
