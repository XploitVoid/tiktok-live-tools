import { useState } from 'react'
import { EyeOff, Eye, Lock } from 'lucide-react'
import { ALL_PLATFORMS } from '@/lib/utils'
import { toggleStealth } from '@/lib/api'
import { useAccounts, buildAllOffPlatforms, getAccountSummary } from '@/lib/accountsContext'
import { useI18n } from '@/lib/i18n'
import { toast } from 'sonner'

export function StealthToggle() {
  const { t } = useI18n()
  const { data, refresh } = useAccounts()
  const [stealthPending, setStealthPending] = useState(false)

  const {
    isStealth,
    partialCount,
    anyStealth,
    isPartialStealth,
    stealthLevel,
    stealthRequireProxy,
  } = getAccountSummary(data)

  const stealthTierTag = anyStealth && stealthLevel !== 'standard'
    ? stealthLevel === 'paranoid'
      ? t('stealthLevelParanoid')
      : t('stealthLevelStrict')
    : null

  const handleToggleStealth = async () => {
    if (!data || stealthPending) return
    setStealthPending(true)
    try {
      if (anyStealth) {
        await toggleStealth(false, undefined, buildAllOffPlatforms())
        await refresh()
        toast(t('accStealthDisabled'))
      } else {
        await toggleStealth(true)
        await refresh()
        toast(t('accStealthEnabled'), {
          description: t('accStealthToastNote'),
        })
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setStealthPending(false)
    }
  }

  return (
    <button
      type="button"
      onClick={handleToggleStealth}
      disabled={stealthPending}
      aria-pressed={isStealth ? true : isPartialStealth ? 'mixed' : false}
      title={
        isStealth
          ? t('stealthOnDesc')
          : isPartialStealth
            ? t('stealthPartialDesc')
                .replace('{count}', String(partialCount))
                .replace('{total}', String(ALL_PLATFORMS.length))
            : t('stealthOffDesc')
      }
      className={`inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-xs font-medium whitespace-nowrap shrink-0 border transition-colors cursor-pointer disabled:opacity-60 ${
        isStealth
          ? 'bg-primary/15 text-foreground border-primary/45 hover:bg-primary/20'
          : isPartialStealth
            ? 'bg-primary/10 text-foreground/90 border-dashed border-primary/40 hover:bg-primary/15'
            : 'bg-secondary/60 border-border/80 text-muted-foreground hover:text-foreground hover:bg-secondary/90'
      }`}
    >
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          isStealth
            ? 'bg-primary shadow-[0_0_6px_color-mix(in_oklab,var(--primary)_60%,transparent)]'
            : isPartialStealth
              ? 'border-[1.5px] border-primary bg-primary/25'
              : 'bg-muted-foreground/40'
        }`}
      />
      {anyStealth ? (
        <EyeOff className={`w-3.5 h-3.5 shrink-0 text-primary ${isPartialStealth ? 'opacity-85' : ''}`} />
      ) : (
        <Eye className="w-3.5 h-3.5 shrink-0 opacity-75" />
      )}
      <span>{t('statusStealthBadge')}</span>
      {isStealth ? (
        <span className="px-1.5 py-0.5 rounded text-[11px] leading-none font-semibold uppercase tracking-wide bg-primary/20 text-primary border border-primary/35">
          {t('stealthPillOn')}
        </span>
      ) : isPartialStealth ? (
        <span className="px-1.5 py-0.5 rounded text-[11px] leading-none font-semibold tabular-nums bg-primary/15 border border-primary/35 text-primary">
          {partialCount}/{ALL_PLATFORMS.length}
        </span>
      ) : (
        <span className="px-1.5 py-0.5 rounded text-[11px] leading-none font-semibold uppercase tracking-wide bg-muted text-muted-foreground border border-border/80">
          {t('stealthPillOff')}
        </span>
      )}
      {stealthTierTag && (
        <span className="text-[11px] text-muted-foreground">· {stealthTierTag}</span>
      )}
      {stealthRequireProxy && (
        <Lock className="w-3 h-3 shrink-0 text-primary" />
      )}
    </button>
  )
}
