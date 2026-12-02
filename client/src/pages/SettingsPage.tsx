import { useState, useEffect, useCallback, useRef, useId } from 'react'
import {
  HardDrive,
  Settings,
  Save,
  RefreshCw,
  AlertTriangle,
  Folder,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { FolderBrowserModal } from '@/components/FolderBrowserModal'
import { StorageAndRecordingSection } from '@/components/settings/StorageAndRecordingSection'
import { EnginesAndConnectorSection } from '@/components/settings/EnginesAndConnectorSection'
import { AlertsAndProxySection } from '@/components/settings/AlertsAndProxySection'
import {
  getSettings,
  saveSettings,
  runStorageCleanup,
  testWebhookSettings,
  getSearchIndexStatus,
  reindexSearchIndex,
  getYtDlpStatus,
  updateYtDlp,
  getTikTokRateLimits,
} from '@/lib/api'
import { fmtBytes } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import { useAccounts } from '@/lib/accountsContext'
import type { AppSettings, DiskStatus, SearchIndexStatus, YtDlpStatus, EulerRateLimitsResponse } from '@/lib/types'
import { toast } from 'sonner'

export function SettingsPage() {
  const { t } = useI18n()
  const { refresh: refreshAccounts } = useAccounts()
  const idPrefix = useId()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [disk, setDisk] = useState<DiskStatus | null>(null)
  const [recordingsDir, setRecordingsDir] = useState('')
  const [browserOpen, setBrowserOpen] = useState(false)
  const [minFreeGb, setMinFreeGb] = useState('2')
  const [maxRecordingsGb, setMaxRecordingsGb] = useState('0')
  const [retentionDays, setRetentionDays] = useState('0')
  const [segmentMinutes, setSegmentMinutes] = useState('0')
  const [autoRetryRecord, setAutoRetryRecord] = useState(true)
  const [autoMergeParts, setAutoMergeParts] = useState(true)
  const [stalledTimeoutSec, setStalledTimeoutSec] = useState('25')
  const [defaultAudioBitrate, setDefaultAudioBitrate] = useState('copy')
  const [organizeByCreator, setOrganizeByCreator] = useState(false)
  const [filenameTemplate, setFilenameTemplate] = useState('{username}_{date}_{time}')
  const [recordFormat, setRecordFormat] = useState<'mp4' | 'ts'>('mp4')
  const [searchIndex, setSearchIndex] = useState<SearchIndexStatus | null>(null)
  const [reindexing, setReindexing] = useState(false)
  const [ytdlpStatus, setYtdlpStatus] = useState<YtDlpStatus | null>(null)
  const [updatingYtdlp, setUpdatingYtdlp] = useState(false)
  const [ytdlpChannel, setYtdlpChannel] = useState<'stable' | 'nightly'>('stable')
  const [ytdlpJsRuntime, setYtdlpJsRuntime] = useState(true)
  const [ytdlpImpersonate, setYtdlpImpersonate] = useState('chrome')
  const [ytdlpCookiesFromBrowser, setYtdlpCookiesFromBrowser] = useState('off')
  const [ytdlpExtractorArgs, setYtdlpExtractorArgs] = useState('')
  const [ytdlpLiveFromStart, setYtdlpLiveFromStart] = useState(false)
  const [ytdlpAllowVod, setYtdlpAllowVod] = useState(true)
  const [ytdlpDownloadSubtitles, setYtdlpDownloadSubtitles] = useState(false)
  const [tiktokProcessInitialData, setTiktokProcessInitialData] = useState(false)
  const [tiktokExtendedGiftInfo, setTiktokExtendedGiftInfo] = useState(false)
  const [tiktokUseMobileWs, setTiktokUseMobileWs] = useState(false)
  const [notifyOnPkStart, setNotifyOnPkStart] = useState(false)
  const [notifyOnStreamSuspended, setNotifyOnStreamSuspended] = useState(true)
  const [notifyBigGiftDiamonds, setNotifyBigGiftDiamonds] = useState('0')
  const [eulerLimits, setEulerLimits] = useState<EulerRateLimitsResponse | null>(null)
  const [checkingEulerLimits, setCheckingEulerLimits] = useState(false)
  const [proxyUrl, setProxyUrl] = useState('')
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState('')
  const [telegramBotToken, setTelegramBotToken] = useState('')
  const [telegramChatId, setTelegramChatId] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [retryingLoad, setRetryingLoad] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [testingWebhook, setTestingWebhook] = useState(false)
  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)

  const applySettingsToForm = useCallback((s: AppSettings) => {
    setSettings(s)
    setRecordingsDir(s.recordingsDir || '')
    setMinFreeGb(String(s.minFreeGb))
    setMaxRecordingsGb(String(s.maxRecordingsGb))
    setRetentionDays(String(s.retentionDays))
    setSegmentMinutes(String(s.segmentMinutes))
    setAutoRetryRecord(s.autoRetryRecord)
    setAutoMergeParts(s.autoMergeParts ?? true)
    setStalledTimeoutSec(String(s.stalledTimeoutSec ?? 25))
    setDefaultAudioBitrate(s.defaultAudioBitrate || 'copy')
    setOrganizeByCreator(!!s.organizeByCreator)
    setFilenameTemplate(s.filenameTemplate || '{username}_{date}_{time}')
    setRecordFormat(s.recordFormat === 'ts' ? 'ts' : 'mp4')
    setTelegramChatId(s.telegramChatId || '')
    setYtdlpChannel(s.ytdlpChannel === 'nightly' ? 'nightly' : 'stable')
    setYtdlpJsRuntime(s.ytdlpJsRuntime !== false)
    setYtdlpImpersonate(s.ytdlpImpersonate || 'off')
    setYtdlpCookiesFromBrowser(s.ytdlpCookiesFromBrowser || 'off')
    setYtdlpExtractorArgs(s.ytdlpExtractorArgs || '')
    setYtdlpLiveFromStart(!!s.ytdlpLiveFromStart)
    setYtdlpAllowVod(s.ytdlpAllowVod !== false)
    setYtdlpDownloadSubtitles(!!s.ytdlpDownloadSubtitles)
    setTiktokProcessInitialData(!!s.tiktokProcessInitialData)
    setTiktokExtendedGiftInfo(!!s.tiktokExtendedGiftInfo)
    setTiktokUseMobileWs(!!s.tiktokUseMobileWs)
    setNotifyOnPkStart(!!s.notifyOnPkStart)
    setNotifyOnStreamSuspended(s.notifyOnStreamSuspended !== false)
    setNotifyBigGiftDiamonds(String(s.notifyBigGiftDiamonds ?? 0))
  }, [])

  const parseNumericField = (raw: string, fallback: number): number => {
    const trimmed = raw.trim()
    if (!trimmed) return fallback
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : fallback
  }

  const runSettingsFetch = useCallback(() => {
    const seq = ++loadSeqRef.current
    return getSettings()
      .then((res) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        setDisk(res.disk)
        applySettingsToForm(res.settings)
        setLoaded(true)
        setLoadError(null)
      })
      .catch((e: unknown) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        setLoadError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (mountedRef.current && seq === loadSeqRef.current) {
          setRetryingLoad(false)
        }
      })
  }, [applySettingsToForm])

  const handleRetryLoad = () => {
    setRetryingLoad(true)
    void runSettingsFetch()
  }

  useEffect(() => {
    mountedRef.current = true
    void runSettingsFetch()
    getSearchIndexStatus()
      .then((s) => { if (mountedRef.current) setSearchIndex(s) })
      .catch(() => { /* ignore */ })
    getYtDlpStatus()
      .then((s) => { if (mountedRef.current) setYtdlpStatus(s) })
      .catch(() => { /* ignore */ })
    return () => { mountedRef.current = false }
  }, [runSettingsFetch])

  const handleSave = async () => {
    if (!loaded || saving) return
    setSaving(true)
    try {
      const patch: Record<string, unknown> = {
        recordingsDir: recordingsDir.trim(),
        minFreeGb: parseNumericField(minFreeGb, settings?.minFreeGb ?? 2),
        maxRecordingsGb: parseNumericField(maxRecordingsGb, settings?.maxRecordingsGb ?? 0),
        retentionDays: parseNumericField(retentionDays, settings?.retentionDays ?? 0),
        segmentMinutes: parseNumericField(segmentMinutes, settings?.segmentMinutes ?? 0),
        autoRetryRecord,
        autoMergeParts,
        stalledTimeoutSec: parseNumericField(stalledTimeoutSec, settings?.stalledTimeoutSec ?? 25),
        defaultAudioBitrate: defaultAudioBitrate === 'copy' ? null : defaultAudioBitrate,
        organizeByCreator,
        filenameTemplate: filenameTemplate.trim() || '{username}_{date}_{time}',
        recordFormat,
        telegramChatId: telegramChatId.trim(),
        ytdlpChannel,
        ytdlpJsRuntime,
        ytdlpImpersonate: ytdlpImpersonate === 'off' ? '' : ytdlpImpersonate,
        ytdlpCookiesFromBrowser: ytdlpCookiesFromBrowser === 'off' ? '' : ytdlpCookiesFromBrowser,
        ytdlpExtractorArgs: ytdlpExtractorArgs.trim(),
        ytdlpLiveFromStart,
        ytdlpAllowVod,
        ytdlpDownloadSubtitles,
        tiktokProcessInitialData,
        tiktokExtendedGiftInfo,
        tiktokUseMobileWs,
        notifyOnPkStart,
        notifyOnStreamSuspended,
        notifyBigGiftDiamonds: parseNumericField(notifyBigGiftDiamonds, settings?.notifyBigGiftDiamonds ?? 0),
      }
      if (proxyUrl.trim()) patch.proxyUrl = proxyUrl.trim()
      if (discordWebhookUrl.trim()) patch.discordWebhookUrl = discordWebhookUrl.trim()
      if (telegramBotToken.trim()) patch.telegramBotToken = telegramBotToken.trim()
      const res = await saveSettings(patch)
      setDisk(res.disk)
      applySettingsToForm(res.settings)
      if (proxyUrl.trim()) void refreshAccounts()
      setProxyUrl('')
      setDiscordWebhookUrl('')
      setTelegramBotToken('')
      toast.success(t('settingsSaved'))
    } catch (e: unknown) {
      toast.error(t('settingsSaveFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  const handleClearWebhook = async (which: 'discord' | 'telegram') => {
    setSaving(true)
    try {
      const patch = which === 'discord'
        ? { discordWebhookUrl: '' }
        : { telegramBotToken: '', telegramChatId: '' }
      const res = await saveSettings(patch)
      setDisk(res.disk)
      applySettingsToForm(res.settings)
      if (which === 'discord') setDiscordWebhookUrl('')
      else { setTelegramBotToken(''); setTelegramChatId('') }
      toast.info(t('settingsSaved'))
    } catch (e: unknown) {
      toast.error(t('settingsSaveFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  const handleTestWebhook = async () => {
    setTestingWebhook(true)
    try {
      await testWebhookSettings()
      toast.success(t('settingsWebhookSent'))
    } catch (e: unknown) {
      toast.error(t('settingsWebhookFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setTestingWebhook(false)
    }
  }

  const handleClearProxy = async () => {
    setSaving(true)
    try {
      const res = await saveSettings({ proxyUrl: '' })
      setDisk(res.disk)
      applySettingsToForm(res.settings)
      setProxyUrl('')
      void refreshAccounts()
      toast.info(t('settingsSaved'))
    } catch (e: unknown) {
      toast.error(t('settingsSaveFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  const handleCleanup = async () => {
    if (cleaning) return
    setCleaning(true)
    try {
      const res = await runStorageCleanup()
      setDisk(res.disk)
      toast.success(`${t('settingsCleanupDone')} (${res.deleted.length})`)
    } catch (e: unknown) {
      toast.error(t('settingsSaveFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setCleaning(false)
    }
  }

  const handleReindex = async () => {
    setReindexing(true)
    try {
      const res = await reindexSearchIndex()
      setSearchIndex(res)
      toast.success(t('settingsReindexDone'), {
        description: `${res.recordingsIndexed} rec / ${res.chatMessagesIndexed.toLocaleString()} msg (+${res.synced}, -${res.pruned})`,
      })
    } catch (e: unknown) {
      toast.error(t('settingsSaveFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setReindexing(false)
    }
  }

  const handleUpdateYtDlp = async () => {
    if (updatingYtdlp) return
    setUpdatingYtdlp(true)
    try {
      const res = await updateYtDlp(ytdlpChannel)
      setYtdlpStatus(res.status)
      toast.success(t('settingsYtDlpUpdated'), {
        description: `${res.version} (${res.channel})`,
      })
    } catch (e: unknown) {
      toast.error(t('settingsYtDlpUpdateFail'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setUpdatingYtdlp(false)
    }
  }

  const handleCheckEulerLimits = async () => {
    if (checkingEulerLimits) return
    setCheckingEulerLimits(true)
    try {
      const res = await getTikTokRateLimits()
      setEulerLimits(res)
    } catch (e: unknown) {
      toast.error(t('settingsTikTokLimitsError'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setCheckingEulerLimits(false)
    }
  }

  const activeStoragePath = disk?.recordingsDir || settings?.effectiveRecordingsDir || ''
  const isDirDirty = loaded && recordingsDir.trim() !== (settings?.recordingsDir || '')

  return (
    <div className="space-y-5 pb-8 text-xs">
      {/* 1. Overview Header Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-lg font-semibold flex items-center gap-2">
                <Settings className="w-5 h-5 text-primary" />
                <span>{t('settingsTitle')}</span>
              </h1>
              <p className="text-xs text-muted-foreground">
                {t('settingsPageSubtitle')}
              </p>
            </div>
            <Button size="sm" onClick={handleSave} disabled={saving || !loaded} className="cursor-pointer shrink-0">
              <Save className="w-3.5 h-3.5 mr-1.5" />
              {t('btnSave')}
            </Button>
          </div>

          {(disk || settings) && (
            <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-border/60">
              {disk && (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums">
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  {fmtBytes(disk.recordingsBytes)}
                  {disk.freeBytes != null ? ` / ${t('settingsFreeLabel')} ${fmtBytes(disk.freeBytes)}` : ''}
                </span>
              )}
              {disk?.lowSpace && (
                <Badge variant="destructive" className="text-[11px]">{t('settingsLowDisk')}</Badge>
              )}
              {disk?.pathAccessible === false && (
                <Badge variant="destructive" className="text-[11px]">{t('settingsStorageDirUnavailable')}</Badge>
              )}
              {activeStoragePath && (
                <span
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-mono max-w-xs sm:max-w-md truncate"
                  title={activeStoragePath}
                >
                  <Folder className="w-3 h-3 shrink-0" />
                  <span className="truncate">{activeStoragePath}</span>
                </span>
              )}
              {disk?.isCustomDir && (
                <Badge variant="secondary" className="text-[11px] border border-border">
                  {t('settingsStorageDirCustomBadge')}
                </Badge>
              )}
              {settings?.hasProxy && (
                <Badge variant="secondary" className="text-[11px] border border-border">
                  {t('settingsProxyOn')}
                </Badge>
              )}
              {(settings?.hasDiscordWebhook || settings?.hasTelegram) && (
                <Badge variant="secondary" className="text-[11px] border border-border">
                  {t('settingsAlertsOn')}
                </Badge>
              )}
            </div>
          )}

          {loadError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('settingsLoadFailed')}: {loadError}</span>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={handleRetryLoad}
                disabled={retryingLoad}
                className="h-7 shrink-0"
              >
                <RefreshCw className={retryingLoad ? 'w-3 h-3 mr-1 animate-spin' : 'w-3 h-3 mr-1'} />
                {t('retry')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <StorageAndRecordingSection
        idPrefix={idPrefix}
        loaded={loaded}
        defaultRecordingsDir={settings?.defaultRecordingsDir}
        recordingsDir={recordingsDir}
        setRecordingsDir={setRecordingsDir}
        isDirDirty={isDirDirty}
        onOpenBrowser={() => setBrowserOpen(true)}
        minFreeGb={minFreeGb}
        setMinFreeGb={setMinFreeGb}
        maxRecordingsGb={maxRecordingsGb}
        setMaxRecordingsGb={setMaxRecordingsGb}
        retentionDays={retentionDays}
        setRetentionDays={setRetentionDays}
        segmentMinutes={segmentMinutes}
        setSegmentMinutes={setSegmentMinutes}
        cleaning={cleaning}
        onCleanup={handleCleanup}
        stalledTimeoutSec={stalledTimeoutSec}
        setStalledTimeoutSec={setStalledTimeoutSec}
        defaultAudioBitrate={defaultAudioBitrate}
        setDefaultAudioBitrate={setDefaultAudioBitrate}
        autoRetryRecord={autoRetryRecord}
        setAutoRetryRecord={setAutoRetryRecord}
        autoMergeParts={autoMergeParts}
        setAutoMergeParts={setAutoMergeParts}
        recordFormat={recordFormat}
        setRecordFormat={setRecordFormat}
        filenameTemplate={filenameTemplate}
        setFilenameTemplate={setFilenameTemplate}
        organizeByCreator={organizeByCreator}
        setOrganizeByCreator={setOrganizeByCreator}
        searchIndex={searchIndex}
        reindexing={reindexing}
        onReindex={handleReindex}
      />

      <EnginesAndConnectorSection
        idPrefix={idPrefix}
        ytdlpStatus={ytdlpStatus}
        updatingYtdlp={updatingYtdlp}
        onUpdateYtDlp={handleUpdateYtDlp}
        ytdlpChannel={ytdlpChannel}
        setYtdlpChannel={setYtdlpChannel}
        ytdlpJsRuntime={ytdlpJsRuntime}
        setYtdlpJsRuntime={setYtdlpJsRuntime}
        ytdlpImpersonate={ytdlpImpersonate}
        setYtdlpImpersonate={setYtdlpImpersonate}
        ytdlpCookiesFromBrowser={ytdlpCookiesFromBrowser}
        setYtdlpCookiesFromBrowser={setYtdlpCookiesFromBrowser}
        ytdlpExtractorArgs={ytdlpExtractorArgs}
        setYtdlpExtractorArgs={setYtdlpExtractorArgs}
        ytdlpLiveFromStart={ytdlpLiveFromStart}
        setYtdlpLiveFromStart={setYtdlpLiveFromStart}
        ytdlpAllowVod={ytdlpAllowVod}
        setYtdlpAllowVod={setYtdlpAllowVod}
        ytdlpDownloadSubtitles={ytdlpDownloadSubtitles}
        setYtdlpDownloadSubtitles={setYtdlpDownloadSubtitles}
        tiktokProcessInitialData={tiktokProcessInitialData}
        setTiktokProcessInitialData={setTiktokProcessInitialData}
        tiktokExtendedGiftInfo={tiktokExtendedGiftInfo}
        setTiktokExtendedGiftInfo={setTiktokExtendedGiftInfo}
        tiktokUseMobileWs={tiktokUseMobileWs}
        setTiktokUseMobileWs={setTiktokUseMobileWs}
        notifyOnPkStart={notifyOnPkStart}
        setNotifyOnPkStart={setNotifyOnPkStart}
        notifyOnStreamSuspended={notifyOnStreamSuspended}
        setNotifyOnStreamSuspended={setNotifyOnStreamSuspended}
        notifyBigGiftDiamonds={notifyBigGiftDiamonds}
        setNotifyBigGiftDiamonds={setNotifyBigGiftDiamonds}
        eulerLimits={eulerLimits}
        checkingEulerLimits={checkingEulerLimits}
        onCheckEulerLimits={handleCheckEulerLimits}
      />

      <AlertsAndProxySection
        settings={settings}
        loaded={loaded}
        saving={saving}
        testingWebhook={testingWebhook}
        discordWebhookUrl={discordWebhookUrl}
        setDiscordWebhookUrl={setDiscordWebhookUrl}
        telegramBotToken={telegramBotToken}
        setTelegramBotToken={setTelegramBotToken}
        telegramChatId={telegramChatId}
        setTelegramChatId={setTelegramChatId}
        proxyUrl={proxyUrl}
        setProxyUrl={setProxyUrl}
        onClearWebhook={handleClearWebhook}
        onClearProxy={handleClearProxy}
        onTestWebhook={handleTestWebhook}
        onSave={handleSave}
      />

      {browserOpen && (
        <FolderBrowserModal
          initialPath={recordingsDir.trim() || settings?.effectiveRecordingsDir}
          onClose={() => setBrowserOpen(false)}
          onSelect={(selectedPath) => {
            setRecordingsDir(selectedPath)
            setBrowserOpen(false)
          }}
        />
      )}
    </div>
  )
}
