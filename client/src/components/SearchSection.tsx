import { useState, useCallback, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { Search, Loader2, Star, Clock, X, Trash2, ArrowRight, ChevronDown, ChevronRight, Lock } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/lib/i18n'
import { checkStream } from '@/lib/api'
import { parseChannelInput, normalizePlatform, formatChannelInputValue, formatDisplayHandle } from '@/lib/utils'
import { PlatformBadge } from '@/components/PlatformBadge'
import {
  getHistory, addHistory, removeHistory, clearHistory,
  getFavorites, addFavorite, removeFavorite, isFavorite,
} from '@/lib/history'
import type { CheckResult, Platform } from '@/lib/types'

interface Props {
  onLoading?: () => void
  onResult?: (data: CheckResult, opts?: { videoPassword?: string; extractorArgs?: string }) => void
  onError?: (msg: string) => void
  initialUsername?: string
  initialPlatform?: Platform
  prefill?: string
  onPrefillConsumed?: () => void
}

export function SearchSection({
  onLoading,
  onResult,
  onError,
  initialUsername,
  initialPlatform,
  prefill,
  onPrefillConsumed,
}: Props) {
  const { t } = useI18n()
  const [username, setUsername] = useState(
    () => (initialUsername ? formatChannelInputValue(normalizePlatform(initialPlatform), initialUsername) : ''),
  )
  const [checking, setChecking] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [videoPassword, setVideoPassword] = useState('')
  const [extractorArgs, setExtractorArgs] = useState('')
  const [history, setHistory] = useState(getHistory())
  const [favorites, setFavorites] = useState(getFavorites())
  const lastInitialRef = useRef<string | null>(null)
  const lastCheckedRef = useRef<string | null>(null)
  const reqIdRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const refreshLists = useCallback(() => {
    setHistory(getHistory())
    setFavorites(getFavorites())
  }, [])

  const runCheck = useCallback(async (rawInput: string, overridePlatform?: Platform) => {
    const raw = rawInput.trim()
    if (!raw) return
    const parsed = parseChannelInput(raw, overridePlatform ?? 'tiktok')
    if (!parsed.username) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const reqId = ++reqIdRef.current
    lastCheckedRef.current = `${parsed.platform}:${parsed.username}`
    setUsername(formatChannelInputValue(parsed.platform, parsed.username))
    setChecking(true)
    onLoading?.()
    try {
      const checkOpts = {
        ...(videoPassword.trim() ? { videoPassword: videoPassword.trim() } : {}),
        ...(extractorArgs.trim() ? { extractorArgs: extractorArgs.trim() } : {}),
      }
      const data = await checkStream(parsed.username, parsed.platform, controller.signal, checkOpts)
      if (controller.signal.aborted || !mountedRef.current || reqId !== reqIdRef.current) return
      addHistory(parsed.username, parsed.platform)
      refreshLists()
      onResult?.(data, checkOpts)
    } catch (e) {
      if (controller.signal.aborted || !mountedRef.current || reqId !== reqIdRef.current) return
      onError?.((e as Error).message)
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setChecking(false)
      }
    }
  }, [onLoading, onResult, onError, refreshLists, videoPassword, extractorArgs])

  const handleCheck = useCallback(() => {
    void runCheck(username)
  }, [runCheck, username])

  const runCheckRef = useRef(runCheck)
  useEffect(() => {
    runCheckRef.current = runCheck
  }, [runCheck])

  useEffect(() => {
    if (!prefill) return
    let cancelled = false
    Promise.resolve().then(() => {
      if (cancelled || !mountedRef.current) return
      setUsername(prefill)
      onPrefillConsumed?.()
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (el) {
          el.focus()
          el.setSelectionRange(prefill.length, prefill.length)
        }
      })
    })
    return () => {
      cancelled = true
    }
  }, [prefill, onPrefillConsumed])

  useEffect(() => {
    const targetPlat = normalizePlatform(initialPlatform)
    const parsed = initialUsername ? parseChannelInput(initialUsername, targetPlat) : null
    const normalized = parsed?.username || null
    const initialKey = normalized ? `${parsed!.platform}:${normalized}` : null
    if (!initialKey || !normalized) {
      abortRef.current?.abort()
      const seq = ++reqIdRef.current
      lastInitialRef.current = null
      lastCheckedRef.current = null
      let cancelled = false
      Promise.resolve().then(() => {
        if (!cancelled && mountedRef.current && reqIdRef.current === seq) {
          setChecking(false)
        }
      })
      return () => {
        cancelled = true
      }
    }
    if (lastInitialRef.current === initialKey) return
    if (lastCheckedRef.current === initialKey) {
      lastInitialRef.current = initialKey
      return
    }
    let cancelled = false
    Promise.resolve().then(() => {
      if (cancelled) return
      lastInitialRef.current = initialKey
      void runCheckRef.current(normalized, parsed!.platform)
    })
    return () => {
      cancelled = true
    }
  }, [initialUsername, initialPlatform])

  const handleToggleFav = useCallback((user: string, overridePlatform?: Platform) => {
    const parsed = parseChannelInput(user, overridePlatform ?? 'tiktok')
    if (!parsed.username) return
    if (isFavorite(parsed.username, parsed.platform)) {
      removeFavorite(parsed.username, parsed.platform)
    } else {
      addFavorite(parsed.username, parsed.platform)
    }
    refreshLists()
  }, [refreshLists])

  const handleClearHistory = useCallback(() => {
    clearHistory()
    refreshLists()
  }, [refreshLists])

  const handleRemoveHistory = useCallback((user: string, plat: Platform) => {
    removeHistory(user, plat)
    refreshLists()
  }, [refreshLists])

  const parsedInput = parseChannelInput(username, 'tiktok')
  const detectedPlatform = parsedInput.platform
  const cleanedInput = parsedInput.username
  const inputIsFav = !!cleanedInput && isFavorite(cleanedInput, detectedPlatform)
  const normEntryKey = (p: Platform, u: string) => {
    if (
      p === 'twitch' || p === 'kick' || p === 'soop' || p === 'chzzk' ||
      p === 'twitcast' || p === '17live' || p === 'younow' || p === 'rutube'
    ) {
      return `${p}:${u.toLowerCase()}`
    }
    if (p === 'youtube') return `youtube:${/^v_|^UC/.test(u) ? u : u.toLowerCase()}`
    if (p === 'rumble') return `rumble:${/^v_v[A-Za-z0-9]{4,16}$/.test(u) ? u : u.toLowerCase()}`
    return `${p}:${u}`
  }
  const favKeys = new Set(favorites.map((f) => normEntryKey(f.platform, f.username)))
  const filteredHistory = history.filter((e) => !favKeys.has(normEntryKey(e.platform, e.username)))

  return (
    <Card className="border-border/80">
      <CardContent className="space-y-3.5">
        <Label
          htmlFor="uInput"
          className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground block"
        >
          {detectedPlatform !== 'tiktok' ? t('usernameLabelMulti') : t('usernameLabel')}
        </Label>

        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
          <div className="relative flex-1 min-w-[240px] flex items-center rounded-md border border-border bg-background/70 focus-within:border-primary/60 transition-colors">
            {username.trim() ? (
              <PlatformBadge
                platform={detectedPlatform}
                className="ml-2.5 text-[11px] px-2 py-0.5 select-none"
              />
            ) : (
              <span className="ml-2.5 px-1.5 py-0.5 rounded bg-secondary text-[11px] font-medium text-muted-foreground select-none shrink-0">
                {t('autoDetectBadge')}
              </span>
            )}
            <Input
              ref={inputRef}
              id="uInput"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCheck()}
              placeholder={t('searchPlaceholderMulti')}
              autoComplete="off"
              className="border-0 bg-transparent dark:bg-transparent rounded-none shadow-none focus-visible:ring-0 h-10 text-sm font-mono flex-1 min-w-0 px-2.5"
            />
            <div className="flex items-center gap-0.5 pr-2 shrink-0">
              {username && (
                <button
                  type="button"
                  onClick={() => {
                    setUsername('')
                    inputRef.current?.focus()
                  }}
                  className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer p-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={t('clearInput')}
                  aria-label={t('clearInput')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {cleanedInput && (
                <button
                  type="button"
                  onClick={() => handleToggleFav(username, detectedPlatform)}
                  className="text-muted-foreground hover:text-amber-400 transition-colors cursor-pointer p-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={inputIsFav ? t('favRemove') : t('favAdd')}
                  aria-label={inputIsFav ? t('favRemove') : t('favAdd')}
                >
                  <Star className={`w-4 h-4 ${inputIsFav ? 'fill-amber-400 text-amber-400' : ''}`} />
                </button>
              )}
            </div>
          </div>
          <Button
            onClick={handleCheck}
            disabled={checking || !cleanedInput}
            className="h-10 px-5 font-medium shrink-0 cursor-pointer"
          >
            {checking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            <span>{t('btnCheck')}</span>
          </Button>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {showAdvanced ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            <Lock className="w-3 h-3" />
            <span>{t('searchAdvancedToggle')}</span>
          </button>
          {showAdvanced && (
            <div className="grid sm:grid-cols-2 gap-2 mt-2 animate-in fade-in-0 slide-in-from-top-1 duration-150">
              <Input
                type="password"
                value={videoPassword}
                onChange={(e) => setVideoPassword(e.target.value)}
                placeholder={t('searchVideoPasswordPlaceholder')}
                aria-label={t('searchVideoPasswordPlaceholder')}
                autoComplete="off"
                className="h-8 text-xs font-mono"
              />
              <Input
                value={extractorArgs}
                onChange={(e) => setExtractorArgs(e.target.value)}
                placeholder={t('searchExtractorArgsPlaceholder')}
                aria-label={t('searchExtractorArgsPlaceholder')}
                autoComplete="off"
                className="h-8 text-xs font-mono"
              />
            </div>
          )}
        </div>

        {favorites.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400/90 mr-1">
              <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
              <span>{t('favorites')}</span>
            </span>
            {favorites.map((fav) => (
              <div
                key={`fav-${fav.platform}:${fav.username}`}
                className="inline-flex items-center rounded-md text-xs font-medium bg-amber-500/10 text-amber-200 border border-amber-500/25 hover:border-amber-500/45 transition-colors overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => void runCheck(fav.username, fav.platform)}
                  className="inline-flex items-center gap-1 px-2 py-1 hover:bg-amber-500/15 transition-colors cursor-pointer font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {fav.platform !== 'tiktok' && <PlatformBadge platform={fav.platform} className="text-[11px] px-1 py-0" />}
                  <span>{formatDisplayHandle(fav.platform, fav.username)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleFav(fav.username, fav.platform)}
                  aria-label={`Remove ${fav.username} from favorites`}
                  className="px-1.5 py-1 text-amber-300/85 hover:text-destructive hover:bg-amber-500/15 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {filteredHistory.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground mr-1">
              <Clock className="w-3 h-3" />
              <span>{t('recentSearch')}</span>
            </span>
            {filteredHistory.slice(0, 8).map((entry) => (
              <div
                key={`hist-${entry.platform}:${entry.username}`}
                className="inline-flex items-center rounded-md text-xs bg-secondary/70 text-foreground/85 border border-border/70 hover:border-border transition-colors overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => void runCheck(entry.username, entry.platform)}
                  className="inline-flex items-center gap-1 px-2 py-1 hover:bg-secondary transition-colors cursor-pointer font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {entry.platform !== 'tiktok' && <PlatformBadge platform={entry.platform} className="text-[11px] px-1 py-0" />}
                  <span>{formatDisplayHandle(entry.platform, entry.username)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleFav(entry.username, entry.platform)}
                  title={t('favPin')}
                  aria-label={`${t('favPin')} ${entry.username}`}
                  className="p-1 text-muted-foreground hover:text-amber-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <Star className={`w-3 h-3 ${isFavorite(entry.username, entry.platform) ? 'fill-amber-400 text-amber-400' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => handleRemoveHistory(entry.username, entry.platform)}
                  aria-label={`Remove ${entry.username} from history`}
                  className="pr-1.5 pl-0.5 py-1 text-muted-foreground hover:text-destructive transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={handleClearHistory}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive ml-1 transition-colors cursor-pointer rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Trash2 className="w-3 h-3" />
              <span>{t('clearHistory')}</span>
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          {favorites.length === 0 && history.length === 0 ? (
            <p>{t('hintText')}</p>
          ) : (
            <span />
          )}
          <Link
            to="/platforms"
            className="inline-flex items-center gap-1 text-xs text-primary/90 hover:text-primary font-medium transition-colors"
          >
            <span>{t('supportedPlatformsLink')}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </CardContent>
    </Card>
  )
}
