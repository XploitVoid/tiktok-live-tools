import { Sparkles, X, Pin, Crown, Gem, Swords, Target, BarChart2 } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import type { ChatTopGifter } from '@/lib/types'

export interface ActivePkState {
  opponents: string[]
  teams: { teamId: string; score: number }[]
  totalDiamonds: number
  ended: boolean
}

export interface ActiveGoalState {
  description: string
  progress: number
  target: number
  contributor: string
}

export interface ActivePollState {
  title: string
  options: { text: string; votes: number }[]
  ended: boolean
}

interface Props {
  keywords: string[]
  kwInput: string
  setKwInput: (v: string) => void
  onAddKeyword: () => void
  onRemoveKeyword: (w: string) => void
  topGifters: ChatTopGifter[]
  pinnedMessage: { text: string; user: string } | null
  onDismissPin: () => void
  activePk: ActivePkState | null
  onDismissPk: () => void
  activeGoal: ActiveGoalState | null
  onDismissGoal: () => void
  activePoll: ActivePollState | null
  onDismissPoll: () => void
}

export function ChatOverlays({
  keywords,
  kwInput,
  setKwInput,
  onAddKeyword,
  onRemoveKeyword,
  topGifters,
  pinnedMessage,
  onDismissPin,
  activePk,
  onDismissPk,
  activeGoal,
  onDismissGoal,
  activePoll,
  onDismissPoll,
}: Props) {
  const { t } = useI18n()

  return (
    <>
      {/* Keyword highlight bar */}
      <div className="flex items-center gap-1 flex-wrap mb-1.5">
        <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-primary" /> {t('chatHighlight')}
        </span>
        {keywords.map((kw) => (
          <span key={kw} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] bg-primary/10 text-primary border border-primary/25">
            {kw}
            <button type="button" onClick={() => onRemoveKeyword(kw)} aria-label={`${t('removeKeyword')} ${kw}`} className="hover:text-destructive cursor-pointer"><X className="w-2.5 h-2.5" /></button>
          </span>
        ))}
        <input
          value={kwInput}
          onChange={(e) => setKwInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onAddKeyword()}
          placeholder={t('chatFilterPlaceholder')}
          aria-label={t('chatFilterPlaceholder')}
          className="h-6 px-2 text-[11px] bg-background/60 border border-border/70 rounded-full outline-none focus:border-primary/50 text-foreground placeholder:text-muted-foreground w-32"
        />
      </div>

      {/* Top Gifters bar */}
      {topGifters.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap px-2 py-1.5 bg-secondary/50 border border-border/60 rounded-lg text-[11px] mb-1.5">
          <Crown className="w-3.5 h-3.5 text-primary shrink-0" />
          <span className="text-muted-foreground font-medium">{t('chatTopGifters')}</span>
          {topGifters.slice(0, 3).map((g, idx) => (
            <span key={g.user.uniqueId || g.user.nickname || idx} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-background/70 border border-border/60 text-foreground/90 tabular-nums">
              <span className={idx === 0 ? 'text-primary font-semibold' : 'text-muted-foreground font-medium'}>#{g.rank || idx + 1}</span>
              <span className="truncate max-w-[90px]">{g.user.nickname || g.user.uniqueId}</span>
              {g.score > 0 && <span className="text-muted-foreground font-mono text-[10px]">{g.score.toLocaleString()}</span>}
            </span>
          ))}
        </div>
      )}

      {/* Pinned message sticky bar */}
      {pinnedMessage && (
        <div className="flex items-center gap-2 px-2 py-1.5 bg-secondary/50 border border-border/60 rounded-lg text-xs mb-1.5">
          <Pin className="w-3.5 h-3.5 text-primary shrink-0" />
          <span className="flex-1 min-w-0 truncate text-foreground/90">
            <strong className="text-foreground">{pinnedMessage.user}</strong>: {pinnedMessage.text}
          </span>
          <button
            type="button"
            onClick={onDismissPin}
            className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
            aria-label={t('chatDismissPin')}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Sticky Live PK Scoreboard */}
      {activePk && (() => {
        const t0 = activePk.teams[0]?.score ?? 0
        const t1 = activePk.teams[1]?.score ?? 0
        const sum = t0 + t1
        const pct0 = sum > 0 ? Math.round((t0 / sum) * 100) : 50
        return (
          <div className="px-2.5 py-1.5 bg-secondary/60 border border-border/70 rounded-lg text-[11px] mb-1.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 min-w-0 font-medium text-foreground">
                <Swords className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="truncate">
                  {activePk.opponents.length > 0 ? activePk.opponents.join(' vs ') : t('chatWidgetPk')}
                </span>
                {activePk.ended && (
                  <span className="px-1.5 py-0 rounded bg-background/70 border border-border/60 text-[10px] text-muted-foreground shrink-0">
                    {t('chatWidgetEnded')}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={onDismissPk}
                className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer shrink-0"
                aria-label={t('chatWidgetDismiss')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
            {activePk.teams.length >= 2 && (
              <div className="space-y-1">
                <div className="flex justify-between font-mono tabular-nums text-[11px]">
                  <span className="text-primary font-semibold">{t0.toLocaleString()}</span>
                  {activePk.totalDiamonds > 0 && (
                    <span className="text-muted-foreground inline-flex items-center gap-0.5 text-[10px]">
                      {activePk.totalDiamonds.toLocaleString()}
                      <Gem className="w-2.5 h-2.5" />
                    </span>
                  )}
                  <span className="text-sky-400 font-semibold">{t1.toLocaleString()}</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-sky-500/35 overflow-hidden flex">
                  <div className="h-full bg-primary transition-all duration-300" style={{ width: `${pct0}%` }} />
                </div>
              </div>
            )}
          </div>
        )
      })()}

      {/* Sticky Live Goal */}
      {activeGoal && (() => {
        const pct = activeGoal.target > 0
          ? Math.min(100, Math.round((activeGoal.progress / activeGoal.target) * 100))
          : 0
        return (
          <div className="px-2.5 py-1.5 bg-secondary/60 border border-border/70 rounded-lg text-[11px] mb-1.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 min-w-0 text-foreground">
                <Target className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="font-medium truncate">{activeGoal.description || t('chatWidgetGoal')}</span>
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono tabular-nums text-muted-foreground">
                  {activeGoal.progress.toLocaleString()}
                  {activeGoal.target > 0 ? ` / ${activeGoal.target.toLocaleString()}` : ''}
                </span>
                <button
                  type="button"
                  onClick={onDismissGoal}
                  className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                  aria-label={t('chatWidgetDismiss')}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
            {activeGoal.target > 0 && (
              <div className="h-1.5 w-full rounded-full bg-background/80 overflow-hidden">
                <div className="h-full bg-primary transition-all duration-300" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
        )
      })()}

      {/* Sticky Live Poll */}
      {activePoll && (() => {
        const totalVotes = activePoll.options.reduce((sum, o) => sum + (o.votes || 0), 0)
        return (
          <div className="px-2.5 py-1.5 bg-secondary/60 border border-border/70 rounded-lg text-[11px] mb-1.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 min-w-0 font-medium text-foreground">
                <BarChart2 className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="truncate">{activePoll.title || t('chatWidgetPoll')}</span>
                {activePoll.ended && (
                  <span className="px-1.5 py-0 rounded bg-background/70 border border-border/60 text-[10px] text-muted-foreground shrink-0">
                    {t('chatWidgetEnded')}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={onDismissPoll}
                className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer shrink-0"
                aria-label={t('chatWidgetDismiss')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
            {activePoll.options.length > 0 && (
              <div className="space-y-1">
                {activePoll.options.slice(0, 4).map((opt, idx) => {
                  const pct = totalVotes > 0 ? Math.round(((opt.votes || 0) / totalVotes) * 100) : 0
                  return (
                    <div key={`${opt.text}-${idx}`} className="space-y-0.5">
                      <div className="flex justify-between gap-2 text-[10px]">
                        <span className="truncate text-foreground/90">{opt.text || `#${idx + 1}`}</span>
                        <span className="font-mono tabular-nums text-muted-foreground shrink-0">
                          {(opt.votes || 0).toLocaleString()} ({pct}%)
                        </span>
                      </div>
                      <div className="h-1 w-full rounded-full bg-background/80 overflow-hidden">
                        <div className="h-full bg-primary/80 transition-all duration-300" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })()}
    </>
  )
}
