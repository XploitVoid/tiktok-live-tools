import { RefreshCw, Wrench, Download, Radio } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SettingsField } from './SettingsField'
import { useI18n } from '@/lib/i18n'
import type { YtDlpStatus, EulerRateLimitsResponse } from '@/lib/types'

function extractEulerBuckets(limitsObj: Record<string, unknown> | null | undefined) {
  if (!limitsObj || typeof limitsObj !== 'object') return []
  const candidates: Record<string, unknown>[] = [limitsObj]
  if (limitsObj.limits && typeof limitsObj.limits === 'object') candidates.push(limitsObj.limits as Record<string, unknown>)
  if (limitsObj.data && typeof limitsObj.data === 'object') candidates.push(limitsObj.data as Record<string, unknown>)

  const keys: ('day' | 'hour' | 'minute')[] = ['day', 'hour', 'minute']
  const out: { key: 'day' | 'hour' | 'minute'; remaining: number; max: number }[] = []
  for (const src of candidates) {
    for (const k of keys) {
      const b = src[k] as Record<string, unknown> | undefined
      if (b && typeof b === 'object') {
        const remaining = Number(b.remaining)
        const max = Number(b.max ?? b.limit)
        if (Number.isFinite(remaining) && Number.isFinite(max)) {
          out.push({ key: k, remaining, max })
        }
      }
    }
    if (out.length > 0) break
  }
  return out
}

interface Props {
  idPrefix: string
  ytdlpStatus: YtDlpStatus | null
  updatingYtdlp: boolean
  onUpdateYtDlp: () => void
  ytdlpChannel: 'stable' | 'nightly'
  setYtdlpChannel: (v: 'stable' | 'nightly') => void
  ytdlpJsRuntime: boolean
  setYtdlpJsRuntime: (v: boolean) => void
  ytdlpImpersonate: string
  setYtdlpImpersonate: (v: string) => void
  ytdlpCookiesFromBrowser: string
  setYtdlpCookiesFromBrowser: (v: string) => void
  ytdlpExtractorArgs: string
  setYtdlpExtractorArgs: (v: string) => void
  ytdlpLiveFromStart: boolean
  setYtdlpLiveFromStart: (v: boolean) => void
  ytdlpAllowVod: boolean
  setYtdlpAllowVod: (v: boolean) => void
  ytdlpDownloadSubtitles: boolean
  setYtdlpDownloadSubtitles: (v: boolean) => void
  tiktokProcessInitialData: boolean
  setTiktokProcessInitialData: (v: boolean) => void
  tiktokExtendedGiftInfo: boolean
  setTiktokExtendedGiftInfo: (v: boolean) => void
  tiktokUseMobileWs: boolean
  setTiktokUseMobileWs: (v: boolean) => void
  notifyOnPkStart: boolean
  setNotifyOnPkStart: (v: boolean) => void
  notifyOnStreamSuspended: boolean
  setNotifyOnStreamSuspended: (v: boolean) => void
  notifyBigGiftDiamonds: string
  setNotifyBigGiftDiamonds: (v: string) => void
  eulerLimits: EulerRateLimitsResponse | null
  checkingEulerLimits: boolean
  onCheckEulerLimits: () => void
}

export function EnginesAndConnectorSection({
  idPrefix,
  ytdlpStatus,
  updatingYtdlp,
  onUpdateYtDlp,
  ytdlpChannel,
  setYtdlpChannel,
  ytdlpJsRuntime,
  setYtdlpJsRuntime,
  ytdlpImpersonate,
  setYtdlpImpersonate,
  ytdlpCookiesFromBrowser,
  setYtdlpCookiesFromBrowser,
  ytdlpExtractorArgs,
  setYtdlpExtractorArgs,
  ytdlpLiveFromStart,
  setYtdlpLiveFromStart,
  ytdlpAllowVod,
  setYtdlpAllowVod,
  ytdlpDownloadSubtitles,
  setYtdlpDownloadSubtitles,
  tiktokProcessInitialData,
  setTiktokProcessInitialData,
  tiktokExtendedGiftInfo,
  setTiktokExtendedGiftInfo,
  tiktokUseMobileWs,
  setTiktokUseMobileWs,
  notifyOnPkStart,
  setNotifyOnPkStart,
  notifyOnStreamSuspended,
  setNotifyOnStreamSuspended,
  notifyBigGiftDiamonds,
  setNotifyBigGiftDiamonds,
  eulerLimits,
  checkingEulerLimits,
  onCheckEulerLimits,
}: Props) {
  const { t } = useI18n()

  const ytdlpChannelItems = {
    stable: t('settingsYtDlpChannelStable'),
    nightly: t('settingsYtDlpChannelNightly'),
  }

  const ytdlpImpersonateItems = {
    off: t('settingsYtDlpImpersonateOff'),
    chrome: 'Chrome',
    firefox: 'Firefox',
    safari: 'Safari',
    edge: 'Edge',
  }

  const ytdlpBrowserItems = {
    off: t('settingsYtDlpCookiesBrowserOff'),
    chrome: 'Chrome',
    edge: 'Edge',
    firefox: 'Firefox',
    brave: 'Brave',
    opera: 'Opera',
    vivaldi: 'Vivaldi',
    safari: 'Safari',
  }

  return (
    <>
      {/* 5. yt-dlp Engine Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Wrench className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="font-medium text-foreground">{t('settingsYtDlpTitle')}</span>
              {ytdlpStatus ? (
                ytdlpStatus.installed ? (
                  <Badge variant="secondary" className="text-[11px] font-mono tabular-nums bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                    {t('settingsYtDlpInstalled')} · {ytdlpStatus.version}
                  </Badge>
                ) : (
                  <Badge variant="destructive" className="text-[11px]">
                    {t('settingsYtDlpMissing')}
                  </Badge>
                )
              ) : null}
              {ytdlpStatus && (
                <Badge variant="outline" className="text-[11px] font-mono tabular-nums">
                  {ytdlpStatus.pluginCount} {t('settingsYtDlpPlugins')}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Select items={ytdlpChannelItems} value={ytdlpChannel} onValueChange={(v) => v && setYtdlpChannel(v as 'stable' | 'nightly')}>
                <SelectTrigger className="h-7 w-24 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="stable">{t('settingsYtDlpChannelStable')}</SelectItem>
                  <SelectItem value="nightly">{t('settingsYtDlpChannelNightly')}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                size="xs"
                variant="outline"
                onClick={onUpdateYtDlp}
                disabled={updatingYtdlp}
                className="h-7 cursor-pointer"
              >
                {updatingYtdlp ? <RefreshCw className="w-3 h-3 mr-1 animate-spin" /> : <Download className="w-3 h-3 mr-1" />}
                {updatingYtdlp ? t('settingsYtDlpUpdating') : t('settingsYtDlpUpdateBtn')}
              </Button>
            </div>
          </div>

          <div className="grid sm:grid-cols-3 gap-2.5">
            <SettingsField id={`${idPrefix}-ytdlp-impersonate`} label={t('settingsYtDlpImpersonate')}>
              <Select items={ytdlpImpersonateItems} value={ytdlpImpersonate} onValueChange={(v) => v && setYtdlpImpersonate(v)}>
                <SelectTrigger id={`${idPrefix}-ytdlp-impersonate`} className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">{t('settingsYtDlpImpersonateOff')}</SelectItem>
                  <SelectItem value="chrome">Chrome</SelectItem>
                  <SelectItem value="firefox">Firefox</SelectItem>
                  <SelectItem value="safari">Safari</SelectItem>
                  <SelectItem value="edge">Edge</SelectItem>
                </SelectContent>
              </Select>
            </SettingsField>
            <SettingsField id={`${idPrefix}-ytdlp-browser`} label={t('settingsYtDlpCookiesBrowser')}>
              <Select items={ytdlpBrowserItems} value={ytdlpCookiesFromBrowser} onValueChange={(v) => v && setYtdlpCookiesFromBrowser(v)}>
                <SelectTrigger id={`${idPrefix}-ytdlp-browser`} className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">{t('settingsYtDlpCookiesBrowserOff')}</SelectItem>
                  <SelectItem value="chrome">Chrome</SelectItem>
                  <SelectItem value="edge">Edge</SelectItem>
                  <SelectItem value="firefox">Firefox</SelectItem>
                  <SelectItem value="brave">Brave</SelectItem>
                  <SelectItem value="opera">Opera</SelectItem>
                  <SelectItem value="vivaldi">Vivaldi</SelectItem>
                  <SelectItem value="safari">Safari</SelectItem>
                </SelectContent>
              </Select>
            </SettingsField>
            <SettingsField id={`${idPrefix}-ytdlp-args`} label={t('settingsYtDlpExtractorArgs')}>
              <Input
                id={`${idPrefix}-ytdlp-args`}
                value={ytdlpExtractorArgs}
                onChange={(e) => setYtdlpExtractorArgs(e.target.value)}
                placeholder={t('settingsYtDlpExtractorArgsPlaceholder')}
                className="h-8 text-xs font-mono"
              />
            </SettingsField>
          </div>

          <div className="grid sm:grid-cols-2 gap-1.5 pt-0.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={ytdlpJsRuntime} onCheckedChange={(v) => setYtdlpJsRuntime(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsYtDlpJsRuntime')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={ytdlpAllowVod} onCheckedChange={(v) => setYtdlpAllowVod(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsYtDlpAllowVod')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={ytdlpLiveFromStart} onCheckedChange={(v) => setYtdlpLiveFromStart(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsYtDlpLiveFromStart')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={ytdlpDownloadSubtitles} onCheckedChange={(v) => setYtdlpDownloadSubtitles(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsYtDlpDownloadSubtitles')}</span>
            </label>
          </div>
          <p className="text-[11px] text-muted-foreground">{t('settingsYtDlpCookiesBrowserHint')}</p>
        </CardContent>
      </Card>

      {/* 5b. TikTok LIVE Connector Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Radio className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="font-medium text-foreground">{t('settingsTikTokTitle')}</span>
              {eulerLimits && (
                <Badge variant={eulerLimits.configured ? 'secondary' : 'outline'} className="text-[11px]">
                  {eulerLimits.configured ? t('settingsTikTokKeyConfigured') : t('settingsTikTokKeyMissing')}
                </Badge>
              )}
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={onCheckEulerLimits}
              disabled={checkingEulerLimits}
              className="h-7 cursor-pointer"
            >
              <RefreshCw className={checkingEulerLimits ? 'w-3 h-3 mr-1 animate-spin' : 'w-3 h-3 mr-1'} />
              {checkingEulerLimits ? t('settingsTikTokCheckingLimits') : t('settingsTikTokCheckLimits')}
            </Button>
          </div>
          <div className="grid sm:grid-cols-2 gap-1.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={tiktokProcessInitialData} onCheckedChange={(v) => setTiktokProcessInitialData(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsTikTokProcessInitial')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={tiktokExtendedGiftInfo} onCheckedChange={(v) => setTiktokExtendedGiftInfo(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsTikTokExtendedGifts')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer sm:col-span-2">
              <Checkbox checked={tiktokUseMobileWs} onCheckedChange={(v) => setTiktokUseMobileWs(!!v)} className="w-3.5 h-3.5" />
              <span>{t('settingsTikTokUseMobileWs')}</span>
            </label>
          </div>
          <div className="border-t border-border/60 pt-2.5 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('settingsTikTokAlertsTitle')}
            </div>
            <div className="grid sm:grid-cols-2 gap-1.5">
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={notifyOnPkStart} onCheckedChange={(v) => setNotifyOnPkStart(!!v)} className="w-3.5 h-3.5" />
                <span>{t('settingsTikTokNotifyPk')}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={notifyOnStreamSuspended} onCheckedChange={(v) => setNotifyOnStreamSuspended(!!v)} className="w-3.5 h-3.5" />
                <span>{t('settingsTikTokNotifySuspended')}</span>
              </label>
            </div>
            <SettingsField
              id={`${idPrefix}-notify-big-gift`}
              label={t('settingsTikTokNotifyBigGift')}
              hint={t('settingsTikTokNotifyBigGiftHint')}
              className="max-w-xs"
            >
              <Input
                id={`${idPrefix}-notify-big-gift`}
                type="number"
                min={0}
                max={1000000}
                value={notifyBigGiftDiamonds}
                onChange={(e) => setNotifyBigGiftDiamonds(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </SettingsField>
          </div>
          {eulerLimits?.limits && (() => {
            const buckets = extractEulerBuckets(eulerLimits.limits)
            if (buckets.length > 0) {
              const labels = {
                day: t('settingsTikTokRateDay'),
                hour: t('settingsTikTokRateHour'),
                minute: t('settingsTikTokRateMinute'),
              }
              return (
                <div className="flex flex-wrap gap-2">
                  {buckets.map((b) => (
                    <Badge key={b.key} variant="secondary" className="text-[11px] font-mono tabular-nums">
                      {labels[b.key]}: {b.remaining.toLocaleString()} / {b.max.toLocaleString()}
                    </Badge>
                  ))}
                </div>
              )
            }
            return (
              <pre className="text-[11px] font-mono bg-secondary/70 border border-border/60 rounded p-2 overflow-x-auto text-muted-foreground">
                {JSON.stringify(eulerLimits.limits, null, 2)}
              </pre>
            )
          })()}
        </CardContent>
      </Card>
    </>
  )
}
