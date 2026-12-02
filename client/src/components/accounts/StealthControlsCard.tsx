import {
  User,
  Check,
  EyeOff,
  Eye,
  AlertTriangle,
  RefreshCw,
  Lock,
  Save,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { PlatformBadge } from '@/components/PlatformBadge'
import { ALL_PLATFORMS } from '@/lib/utils'
import type { AccountsResponse, StealthLevel, StealthProfileSummary, StealthStatus } from '@/lib/api'
import type { AppSettings, Platform } from '@/lib/types'
import { useI18n, type TranslationKey } from '@/lib/i18n'

const STEALTH_LEVELS: Array<{
  level: StealthLevel
  labelKey: TranslationKey
  descKey: TranslationKey
  activeClass: string
}> = [
  {
    level: 'standard',
    labelKey: 'stealthLevelStandard',
    descKey: 'stealthLevelStandardDesc',
    activeClass: 'bg-secondary/80 text-foreground border-foreground/30',
  },
  {
    level: 'strict',
    labelKey: 'stealthLevelStrict',
    descKey: 'stealthLevelStrictDesc',
    activeClass: 'bg-primary/12 text-foreground border-primary/45',
  },
  {
    level: 'paranoid',
    labelKey: 'stealthLevelParanoid',
    descKey: 'stealthLevelParanoidDesc',
    activeClass: 'bg-primary/20 text-foreground border-primary/60',
  },
]

interface Props {
  data: AccountsResponse | null
  settings: AppSettings | null
  isStealth: boolean
  stealthPlatforms?: Partial<Record<Platform, boolean>>
  stealthLevel: StealthLevel
  stealthRequireProxy: boolean
  stealthStatus?: StealthStatus
  activeProfile?: StealthProfileSummary
  effectiveHasProxy: boolean
  stealthPending: boolean
  rotatingIdentity: boolean
  proxyUrl: string
  setProxyUrl: (v: string) => void
  savingProxy: boolean
  onToggleGlobalStealth: () => void
  onSetStealthLevel: (level: StealthLevel) => void
  onToggleKillSwitch: () => void
  onRotateIdentity: () => void
  onTogglePlatformStealth: (platform: Platform) => void
  onSaveProxy: () => void
  onClearProxy: () => void
  onSwitch: (id?: string, platform?: Platform) => void
}

export function StealthControlsCard({
  data,
  settings,
  isStealth,
  stealthPlatforms,
  stealthLevel,
  stealthRequireProxy,
  stealthStatus,
  activeProfile,
  effectiveHasProxy,
  stealthPending,
  rotatingIdentity,
  proxyUrl,
  setProxyUrl,
  savingProxy,
  onToggleGlobalStealth,
  onSetStealthLevel,
  onToggleKillSwitch,
  onRotateIdentity,
  onTogglePlatformStealth,
  onSaveProxy,
  onClearProxy,
  onSwitch,
}: Props) {
  const { t } = useI18n()
  const hasSessionByPlatform = data?.active.hasSessionByPlatform
  const effectiveAnonByPlatform = data?.effectiveAnonByPlatform

  return (
    <>
      {/* Stealth & Privacy Controls Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold">{t('accStealthSectionTitle')}</h2>
              {stealthRequireProxy && (
                <Badge
                  variant="secondary"
                  className="text-[11px] bg-primary/15 text-primary border-primary/35 gap-1 whitespace-nowrap"
                >
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>{t('stealthKillSwitchActive')}</span>
                </Badge>
              )}
            </div>
            <button
              type="button"
              onClick={onToggleGlobalStealth}
              disabled={stealthPending || !data}
              aria-pressed={isStealth}
              className={`inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-xs border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                isStealth
                  ? 'bg-primary/15 text-foreground border-primary/45 font-semibold hover:bg-primary/20'
                  : 'bg-secondary/70 border-border text-muted-foreground font-medium hover:text-foreground'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isStealth ? 'bg-primary' : 'bg-muted-foreground/40'
                }`}
              />
              {isStealth ? <EyeOff className="w-3.5 h-3.5 shrink-0 text-primary" /> : <Eye className="w-3.5 h-3.5 shrink-0" />}
              <span>
                {t('stealthGlobalLabel')} · {isStealth ? t('stealthPillOn') : t('stealthPillOff')}
              </span>
            </button>
          </div>

          {/* Stealth Level 3-column selector */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground/90">{t('stealthLevelLabel')}</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {STEALTH_LEVELS.map(({ level, labelKey, descKey, activeClass }) => {
                const active = stealthLevel === level
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => onSetStealthLevel(level)}
                    disabled={stealthPending || !data}
                    aria-pressed={active}
                    className={`rounded-lg border p-3 text-left transition-colors cursor-pointer disabled:opacity-60 space-y-1 ${
                      active
                        ? activeClass
                        : 'bg-secondary/35 border-border/70 text-muted-foreground hover:text-foreground hover:bg-secondary/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">{t(labelKey)}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0 text-primary" />}
                    </div>
                    <p className="text-[11px] leading-relaxed opacity-90">{t(descKey)}</p>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Active Identity row */}
          {activeProfile && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/30 px-3 py-2.5 text-xs">
              <div className="min-w-0 text-muted-foreground">
                <span className="font-medium text-foreground/90">{t('stealthProfileLabel')}: </span>
                <span className="font-mono text-foreground">{activeProfile.browser} / {activeProfile.os}</span>
                {stealthStatus && stealthStatus.rotationCount > 0 && (
                  <span className="ml-2 text-[11px] opacity-80">
                    ({t('stealthRotationsCount').replace('{count}', String(stealthStatus.rotationCount))})
                  </span>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onRotateIdentity}
                disabled={rotatingIdentity}
                className="h-7 px-2.5 text-xs gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${rotatingIdentity ? 'animate-spin' : ''}`} />
                <span>{t('stealthRotateBtn')}</span>
              </Button>
            </div>
          )}

          {/* Proxy Kill-Switch & Quick Proxy URL sub-panel */}
          <div className="rounded-lg border border-border/70 bg-secondary/25 p-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/95">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>{t('stealthKillSwitchLabel')}</span>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground">{t('stealthKillSwitchDesc')}</p>
              </div>
              <button
                type="button"
                onClick={onToggleKillSwitch}
                disabled={stealthPending || !data}
                aria-pressed={stealthRequireProxy}
                className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-xs border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  stealthRequireProxy
                    ? 'bg-primary/20 text-primary border-primary/45 font-semibold'
                    : 'bg-secondary/70 border-border text-muted-foreground font-medium hover:text-foreground'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    stealthRequireProxy ? 'bg-primary' : 'bg-muted-foreground/40'
                  }`}
                />
                <span>{stealthRequireProxy ? t('stealthPillOn') : t('stealthPillOff')}</span>
              </button>
            </div>

            {stealthRequireProxy && !effectiveHasProxy && (
              <div className="flex items-start gap-2 px-2.5 py-2 rounded-md bg-destructive/15 border border-destructive/30 text-xs text-destructive">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{t('stealthKillSwitchWarn')}</span>
              </div>
            )}

            <div className="space-y-1.5 pt-2 border-t border-border/60">
              <div className="text-[11px] font-medium text-muted-foreground">{t('settingsProxy')}</div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="password"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder={
                    settings?.hasProxy
                      ? `${t('settingsCurrentProxy')} ${settings.proxyPreview}`
                      : `${t('settingsProxyPlaceholder')} ${t('settingsProxyFailoverHint')}`
                  }
                  aria-label={t('settingsProxyPlaceholder')}
                  autoComplete="off"
                  className="h-8 text-xs flex-1 min-w-[220px] font-mono"
                />
                <Button
                  type="button"
                  size="xs"
                  onClick={onSaveProxy}
                  disabled={savingProxy || !proxyUrl.trim()}
                  className="h-8 px-3 cursor-pointer"
                >
                  <Save className="w-3 h-3 mr-1" />
                  <span>{t('btnSave')}</span>
                </Button>
                {settings?.hasProxy && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={onClearProxy}
                    disabled={savingProxy}
                    className="h-8 px-2.5 cursor-pointer"
                  >
                    {t('settingsClearProxy')}
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">{t('settingsProxyHint')}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Per-Platform Stealth & Anonymous Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold">{t('stealthPerPlatform')}</h2>
              <p className="text-xs text-muted-foreground">{t('accPerPlatformHint')}</p>
            </div>
            <button
              type="button"
              onClick={onToggleGlobalStealth}
              disabled={stealthPending || !data}
              aria-pressed={isStealth}
              className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11px] border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                isStealth
                  ? 'bg-primary/15 text-foreground border-primary/45 font-semibold hover:bg-primary/20'
                  : 'bg-secondary/70 border-border text-muted-foreground font-medium hover:text-foreground'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isStealth ? 'bg-primary' : 'bg-muted-foreground/40'
                }`}
              />
              {isStealth ? <EyeOff className="w-3 h-3 shrink-0 text-primary" /> : <Eye className="w-3 h-3 shrink-0" />}
              <span>
                {t('stealthGlobalLabel')} · {isStealth ? t('stealthPillOn') : t('stealthPillOff')}
              </span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {ALL_PLATFORMS.map((plat) => {
              const platStealth = isStealth || Boolean(stealthPlatforms?.[plat])
              const activeIdForPlat = data?.active.byPlatform
                ? data.active.byPlatform[plat]
                : plat === 'tiktok'
                  ? data?.active.id
                  : null
              const activeAccForPlat = activeIdForPlat
                ? data?.accounts.find((a) => a.id === activeIdForPlat)
                : undefined
              const platHasSession = hasSessionByPlatform
                ? Boolean(hasSessionByPlatform[plat])
                : Boolean(activeAccForPlat) || (plat === 'tiktok' && Boolean(data?.active.hasSession))
              const platEffectiveAnon = effectiveAnonByPlatform
                ? Boolean(effectiveAnonByPlatform[plat])
                : platStealth || !platHasSession

              return (
                <div
                  key={plat}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-border/60 bg-secondary/30 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <PlatformBadge platform={plat} />
                    {platStealth ? (
                      <span className="text-primary font-medium truncate">
                        {t('modeStealth')}
                      </span>
                    ) : platEffectiveAnon || !platHasSession ? (
                      <span className="text-muted-foreground truncate">{t('modeAnon')}</span>
                    ) : (
                      <span className="text-emerald-600 dark:text-emerald-300 font-medium truncate">
                        {activeAccForPlat ? activeAccForPlat.label : t('modeAuth')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!platStealth && platHasSession && (
                      <button
                        type="button"
                        onClick={() => onSwitch(undefined, plat)}
                        title={t('accClickToDeactivate')}
                        aria-label={t('accClickToDeactivate')}
                        className="inline-flex items-center justify-center h-6 w-6 rounded border border-border/70 bg-background/60 text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors cursor-pointer"
                      >
                        <User className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onTogglePlatformStealth(plat)}
                      disabled={stealthPending || !data}
                      aria-pressed={platStealth}
                      title={platStealth ? t('stealthTurnOffPlatform') : t('stealthTurnOnPlatform')}
                      aria-label={platStealth ? t('stealthTurnOffPlatform') : t('stealthTurnOnPlatform')}
                      className={`inline-flex items-center gap-1 h-6 px-2 rounded-full text-[11px] border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 ${
                        platStealth
                          ? 'bg-primary/15 text-primary border-primary/40 font-semibold hover:bg-primary/20'
                          : 'bg-background/60 border-border text-muted-foreground font-medium hover:text-foreground'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          platStealth ? 'bg-primary' : 'bg-muted-foreground/40'
                        }`}
                      />
                      {platStealth ? <EyeOff className="w-3 h-3 shrink-0" /> : <Eye className="w-3 h-3 shrink-0" />}
                      <span>{platStealth ? t('stealthPillOn') : t('stealthPillOff')}</span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </CardContent>
      </Card>
    </>
  )
}
