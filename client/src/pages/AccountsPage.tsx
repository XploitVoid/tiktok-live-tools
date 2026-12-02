import { useState, useEffect } from 'react'
import { Shield } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { StealthControlsCard } from '@/components/accounts/StealthControlsCard'
import { PlatformAccountsCard } from '@/components/accounts/PlatformAccountsCard'
import { ALL_PLATFORMS, PLATFORM_LABEL_KEYS } from '@/lib/utils'
import {
  addAccount,
  deleteAccount,
  switchAccount,
  toggleStealth,
  rotateStealthIdentity,
  checkAccountHealth,
  checkAllAccountsHealth,
  getSettings,
  saveSettings,
} from '@/lib/api'
import type { StealthLevel } from '@/lib/api'
import type { AppSettings, Platform } from '@/lib/types'
import { useAccounts, buildAllOffPlatforms, getAccountSummary } from '@/lib/accountsContext'
import { useI18n } from '@/lib/i18n'
import { toast } from 'sonner'

export function AccountsPage() {
  const { t } = useI18n()
  const { data, refresh } = useAccounts()

  const [accPlatform, setAccPlatform] = useState<Platform>('tiktok')
  const [label, setLabel] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [ttTargetIdc, setTtTargetIdc] = useState('')
  const [savingAccount, setSavingAccount] = useState(false)

  const [stealthPending, setStealthPending] = useState(false)
  const [rotatingIdentity, setRotatingIdentity] = useState(false)
  const [checkingIds, setCheckingIds] = useState<Set<string>>(() => new Set())
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set())
  const [checkingAll, setCheckingAll] = useState(false)

  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [proxyUrl, setProxyUrl] = useState('')
  const [savingProxy, setSavingProxy] = useState(false)

  useEffect(() => {
    let active = true
    getSettings()
      .then((res) => {
        if (active) setSettings(res.settings)
      })
      .catch(() => { /* ignore */ })
    return () => { active = false }
  }, [])

  const summary = getAccountSummary(data)
  const {
    isStealth,
    stealthPlatforms,
    partialCount,
    anyStealth,
    isPartialStealth,
    effectiveActiveAccounts,
    hasSession,
    effectiveHasSession,
    stealthLevel,
    stealthRequireProxy,
    stealthStatus,
    activeProfile,
    hasProxy,
  } = summary

  const effectiveHasProxy = Boolean(settings?.hasProxy ?? hasProxy)

  const stealthSummaryText = isStealth
    ? t('stealthPillOn')
    : isPartialStealth
      ? `${partialCount}/${ALL_PLATFORMS.length}`
      : t('stealthPillOff')

  const handleToggleGlobalStealth = async () => {
    if (!data || stealthPending) return
    setStealthPending(true)
    try {
      if (data.stealth) {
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

  const handleSetStealthLevel = async (nextLevel: StealthLevel) => {
    if (!data || stealthPending || nextLevel === stealthLevel) return
    setStealthPending(true)
    try {
      await toggleStealth({ stealthLevel: nextLevel })
      await refresh()
      const levelLabel = nextLevel === 'paranoid'
        ? t('stealthLevelParanoid')
        : nextLevel === 'strict'
          ? t('stealthLevelStrict')
          : t('stealthLevelStandard')
      toast(t('stealthLevelUpdated').replace('{level}', levelLabel))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setStealthPending(false)
    }
  }

  const handleToggleKillSwitch = async () => {
    if (!data || stealthPending) return
    const next = !stealthRequireProxy
    setStealthPending(true)
    try {
      await toggleStealth({ stealthRequireProxy: next })
      await refresh()
      toast(next ? t('stealthKillSwitchEnabled') : t('stealthKillSwitchDisabled'))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setStealthPending(false)
    }
  }

  const handleRotateIdentity = async () => {
    if (rotatingIdentity) return
    setRotatingIdentity(true)
    try {
      const res = await rotateStealthIdentity(true)
      await refresh()
      const profileName = `${res.activeProfile.browser} · ${res.activeProfile.os}`
      toast(t('stealthRotatedToast').replace('{profile}', profileName), {
        description: res.proxyCount > 1
          ? t('stealthRotatedProxyNote').replace('{count}', String(res.proxyCount))
          : undefined,
      })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRotatingIdentity(false)
    }
  }

  const handleTogglePlatformStealth = async (platform: Platform) => {
    if (!data || stealthPending) return
    const platLabel = t(PLATFORM_LABEL_KEYS[platform])
    setStealthPending(true)
    try {
      if (data.stealth) {
        const nextPlatforms: Partial<Record<Platform, boolean>> = {}
        for (const plat of ALL_PLATFORMS) {
          nextPlatforms[plat] = plat !== platform
        }
        await toggleStealth(false, undefined, nextPlatforms)
        await refresh()
        toast(t('accStealthPlatformDisabled').replace('{platform}', platLabel))
      } else {
        const next = !data.stealthPlatforms?.[platform]
        await toggleStealth(next, platform)
        await refresh()
        toast(
          (next ? t('accStealthPlatformEnabled') : t('accStealthPlatformDisabled')).replace(
            '{platform}',
            platLabel,
          ),
        )
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setStealthPending(false)
    }
  }

  const handleSaveProxy = async () => {
    const trimmed = proxyUrl.trim()
    if (!trimmed || savingProxy) return
    setSavingProxy(true)
    try {
      const res = await saveSettings({ proxyUrl: trimmed })
      setSettings(res.settings)
      setProxyUrl('')
      await refresh()
      toast.success(t('settingsSaved'))
    } catch (e) {
      toast.error(t('settingsSaveFail'), { description: (e as Error).message })
    } finally {
      setSavingProxy(false)
    }
  }

  const handleClearProxy = async () => {
    if (savingProxy) return
    setSavingProxy(true)
    try {
      const res = await saveSettings({ proxyUrl: '' })
      setSettings(res.settings)
      setProxyUrl('')
      await refresh()
      toast.info(t('settingsSaved'))
    } catch (e) {
      toast.error(t('settingsSaveFail'), { description: (e as Error).message })
    } finally {
      setSavingProxy(false)
    }
  }

  const handleSwitch = async (id?: string, platform?: Platform) => {
    try {
      await switchAccount(id, platform)
      await refresh()
      toast.success(id ? t('accSwitched') : t('accAnonSwitched'))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const handleAddAccount = async () => {
    if (!sessionId.trim()) {
      toast.error(t('accEnterSession'))
      return
    }
    setSavingAccount(true)
    try {
      await addAccount(
        label.trim() || 'Account',
        sessionId.trim(),
        accPlatform === 'tiktok' ? (ttTargetIdc.trim() || undefined) : undefined,
        accPlatform,
      )
      setLabel('')
      setSessionId('')
      setTtTargetIdc('')
      setAccPlatform('tiktok')
      await refresh()
      toast.success(t('accSaved'))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSavingAccount(false)
    }
  }

  const handleDelete = async (id: string) => {
    setDeletingIds((prev) => new Set(prev).add(id))
    try {
      await deleteAccount(id)
      await refresh()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleCheckOne = async (id: string) => {
    setCheckingIds((prev) => new Set(prev).add(id))
    try {
      const res = await checkAccountHealth(id)
      await refresh()
      const statusLabel =
        res.health.status === 'valid'
          ? t('accHealthValid')
          : res.health.status === 'expired'
            ? t('accHealthExpired')
            : t('accHealthUnknown')
      const detail = res.health.username ? `@${res.health.username}` : res.health.reason || undefined
      toast(t('accCheckDone'), {
        description: `${statusLabel}${detail ? ` · ${detail}` : ''}`,
      })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCheckingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleCheckAll = async () => {
    setCheckingAll(true)
    try {
      const res = await checkAllAccountsHealth()
      await refresh()
      const values = Object.values(res.results || {})
      const validCount = values.filter((h) => h.status === 'valid').length
      const expiredCount = values.filter((h) => h.status === 'expired').length
      toast.success(t('accCheckDone'), {
        description: `${t('accHealthValid')}: ${validCount}, ${t('accHealthExpired')}: ${expiredCount}`,
      })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCheckingAll(false)
    }
  }

  return (
    <div className="space-y-5 pb-8">
      {/* Overview Header Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-lg font-semibold flex items-center gap-2">
                <Shield className="w-5 h-5 text-primary" />
                <span>{t('accountsPageTitle')}</span>
              </h1>
              <p className="text-xs text-muted-foreground">
                {t('accountsPageSubtitle')}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center shrink-0">
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums">{data?.accounts.length ?? 0}</div>
                <div className="text-[11px] text-muted-foreground">{t('accStatSaved')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums text-emerald-500 dark:text-emerald-400">
                  {effectiveActiveAccounts.length}
                </div>
                <div className="text-[11px] text-muted-foreground">{t('accStatActive')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className={`text-sm font-semibold tabular-nums ${anyStealth ? 'text-primary' : ''}`}>
                  {stealthSummaryText}
                </div>
                <div className="text-[11px] text-muted-foreground">{t('accStatStealth')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className={`text-sm font-semibold ${effectiveHasProxy ? 'text-emerald-500 dark:text-emerald-400' : 'text-muted-foreground'}`}>
                  {effectiveHasProxy ? t('accProxyConfigured') : t('accProxyNotSet')}
                </div>
                <div className="text-[11px] text-muted-foreground">{t('accStatProxy')}</div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <StealthControlsCard
        data={data}
        settings={settings}
        isStealth={isStealth}
        stealthPlatforms={stealthPlatforms}
        stealthLevel={stealthLevel}
        stealthRequireProxy={stealthRequireProxy}
        stealthStatus={stealthStatus}
        activeProfile={activeProfile}
        effectiveHasProxy={effectiveHasProxy}
        stealthPending={stealthPending}
        rotatingIdentity={rotatingIdentity}
        proxyUrl={proxyUrl}
        setProxyUrl={setProxyUrl}
        savingProxy={savingProxy}
        onToggleGlobalStealth={handleToggleGlobalStealth}
        onSetStealthLevel={handleSetStealthLevel}
        onToggleKillSwitch={handleToggleKillSwitch}
        onRotateIdentity={handleRotateIdentity}
        onTogglePlatformStealth={handleTogglePlatformStealth}
        onSaveProxy={handleSaveProxy}
        onClearProxy={handleClearProxy}
        onSwitch={handleSwitch}
      />

      <PlatformAccountsCard
        data={data}
        anyStealth={anyStealth}
        stealthSummaryText={stealthSummaryText}
        hasSession={hasSession}
        effectiveHasSession={effectiveHasSession}
        checkingAll={checkingAll}
        checkingIds={checkingIds}
        deletingIds={deletingIds}
        accPlatform={accPlatform}
        setAccPlatform={setAccPlatform}
        label={label}
        setLabel={setLabel}
        sessionId={sessionId}
        setSessionId={setSessionId}
        ttTargetIdc={ttTargetIdc}
        setTtTargetIdc={setTtTargetIdc}
        savingAccount={savingAccount}
        onSwitch={handleSwitch}
        onCheckAll={handleCheckAll}
        onCheckOne={handleCheckOne}
        onDelete={handleDelete}
        onAddAccount={handleAddAccount}
      />
    </div>
  )
}
