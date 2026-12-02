import { useEffect, useRef, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Checkbox } from '@/components/ui/checkbox'
import { Loader2, Circle, MessageSquare } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { getSettings, startRecord as apiStartRecord } from '@/lib/api'
import { isChatSupportedPlatform } from '@/lib/platformsCatalog'
import { formatDisplayHandle } from '@/lib/utils'
import type { CheckResult } from '@/lib/types'
import { ChatPanel } from './ChatPanel'
import { VideoPlayerBox } from './VideoPlayerBox'
import { useStreamPlayback } from './stream/useStreamPlayback'
import { DirectUrlsPanel, BlockedStreams } from './stream/StreamUrlsPanel'
import { toast } from 'sonner'

export { BlockedStreams }

interface Props {
  data: CheckResult
  checkOptions?: { videoPassword?: string; extractorArgs?: string }
  onRecordStarted?: () => void
}

export function StreamPlayer({ data, checkOptions, onRecordStarted }: Props) {
  const { t } = useI18n()
  const videoColRef = useRef<HTMLDivElement>(null)
  const [playerQuality, setPlayerQuality] = useState('auto')
  const [recordQuality, setRecordQuality] = useState('auto')
  const [recordAudioBitrate, setRecordAudioBitrate] = useState('default')
  const [recording, setRecording] = useState(false)
  const [recordMsg, setRecordMsg] = useState('')
  const [liveFromStart, setLiveFromStart] = useState(false)
  const [downloadSubtitles, setDownloadSubtitles] = useState(false)
  const [liveFromStartTouched, setLiveFromStartTouched] = useState(false)
  const [downloadSubtitlesTouched, setDownloadSubtitlesTouched] = useState(false)
  const liveFromStartTouchedRef = useRef(false)
  const downloadSubtitlesTouchedRef = useRef(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [downloadLiveChat, setDownloadLiveChat] = useState(false)
  const [chatHeight, setChatHeight] = useState<number | undefined>(undefined)
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches,
  )

  const s = data.streams!
  const { videoRef, playerInfo } = useStreamPlayback({
    streams: s,
    quality: playerQuality,
    platform: data.platform,
    roomId: data.roomId,
  })

  useEffect(() => {
    let active = true
    getSettings()
      .then((res) => {
        if (!active) return
        const cfg = res.settings
        if (typeof cfg?.ytdlpLiveFromStart === 'boolean') {
          setLiveFromStart((cur) => (liveFromStartTouchedRef.current ? cur : !!cfg.ytdlpLiveFromStart))
        }
        if (typeof cfg?.ytdlpDownloadSubtitles === 'boolean') {
          setDownloadSubtitles((cur) => (downloadSubtitlesTouchedRef.current ? cur : !!cfg.ytdlpDownloadSubtitles))
        }
        setSettingsLoaded(true)
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(min-width: 768px)')
    const fn = (e: MediaQueryListEvent) => setIsDesktop(e.matches)
    mq.addEventListener('change', fn)
    return () => mq.removeEventListener('change', fn)
  }, [])

  // Sync chat panel height with video column
  useEffect(() => {
    const el = videoColRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setChatHeight(entry.contentRect.height)
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isAudioOnly = (key: string, urlMap?: Record<string, string>) => {
    if (key === 'ao') return true
    const url = urlMap?.[key] || ''
    return /only_audio=1/i.test(url)
  }
  const h264Keys = [...new Set([
    ...Object.keys(s.flv || {}),
    ...Object.keys(s.hlsByQuality || {}),
    ...Object.keys(s.cmaf || {}),
  ])].filter(k => !isAudioOnly(k, s.flv) && !isAudioOnly(k, s.hlsByQuality) && !isAudioOnly(k, s.cmaf))

  const hevcKeys = [...new Set([
    ...Object.keys(s.hevc?.flv || {}),
    ...Object.keys(s.hevc?.hls || {}),
    ...Object.keys(s.hevc?.cmaf || {}),
  ])].filter(k => !isAudioOnly(k, s.hevc?.flv) && !isAudioOnly(k, s.hevc?.hls) && !isAudioOnly(k, s.hevc?.cmaf))

  const recordQualities: { value: string; label: string }[] = []
  const qs = s.qualities?.length
    ? s.qualities
    : (Object.keys(s.flv || {}).length
        ? Object.keys(s.flv || {})
        : Object.keys(s.hlsByQuality || {}).length
          ? Object.keys(s.hlsByQuality || {})
          : Object.keys(s.cmaf || {}))
        .map(k => ({ name: k, sdkKey: k }))
  for (const q of qs) {
    if (q.sdkKey === 'ao') continue
    recordQualities.push({ value: q.sdkKey, label: `${q.name} (${q.sdkKey})` })
  }
  const hevcQs = (s.hevcQualities || []).slice().sort((a, b) => (b.level ?? 0) - (a.level ?? 0))
  for (const q of hevcQs) {
    if (q.sdkKey === 'ao') continue
    recordQualities.push({ value: `hevc:${q.sdkKey}`, label: `${q.name} (${q.sdkKey}) · HEVC` })
  }
  if (s.flv?.ao || s.cmaf?.ao || s.hlsByQuality?.ao) {
    recordQualities.push({ value: 'ao', label: 'Audio Only (ao)' })
  } else {
    recordQualities.push({ value: 'ao', label: t('audioOnlyForce') })
  }

  const playerQualityItems: Record<string, string> = {
    auto: t('playerQualityAutoH264'),
  }
  for (const q of h264Keys) {
    const m = s.qualities?.find(x => x.sdkKey === q)
    playerQualityItems[`h264:${q}`] = m?.name ? `${m.name} (${q})` : q
  }
  for (const q of hevcKeys) {
    const m = s.hevcQualities?.find(x => x.sdkKey === q)
    playerQualityItems[`hevc:${q}`] = m?.name ? `${m.name} (${q})` : q
  }

  const recordQualityItems: Record<string, string> = { auto: t('qAuto') }
  for (const q of recordQualities) recordQualityItems[q.value] = q.label

  const audioBitrateItems = {
    default: `${t('audioBitrateLabel')}: Auto`,
    copy: t('audioBitrateCopy'),
    '64k': '64 kbps',
    '96k': '96 kbps',
    '128k': '128 kbps',
    '192k': '192 kbps',
  }

  const handleRecord = async () => {
    setRecording(true)
    setRecordMsg('')
    try {
      const q = recordQuality && recordQuality !== 'auto' ? recordQuality : undefined
      const abr = recordAudioBitrate !== 'default' ? (recordAudioBitrate === 'copy' ? null : recordAudioBitrate) : undefined
      const result = await apiStartRecord(data.username, q, {
        audioOnly: recordQuality === 'ao',
        audioBitrate: abr,
        platform: data.platform,
        liveFromStart: !data.isVod ? ((settingsLoaded || liveFromStartTouched) ? liveFromStart : undefined) : false,
        downloadSubtitles: (settingsLoaded || downloadSubtitlesTouched) ? downloadSubtitles : undefined,
        downloadLiveChat,
        videoPassword: checkOptions?.videoPassword,
        extractorArgs: checkOptions?.extractorArgs,
      })
      toast.success(result.reused ? t('playerAlreadyRecording') : `${t('playerRecordingStarted')} ${formatDisplayHandle(data.platform, data.username)}`, {
        description: result.file,
      })
      setRecordMsg(`→ ${result.file}`)
      onRecordStarted?.()
    } catch (e: unknown) {
      toast.error(t('playerRecordFailed'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      setRecording(false)
    }
  }

  const chatSupported = isChatSupportedPlatform(data.platform)

  const urlRows: { label: string; url: string }[] = []
  if (s.hls) urlRows.push({ label: 'hls/master', url: s.hls })
  for (const [q, u] of Object.entries(s.hlsByQuality || {})) urlRows.push({ label: `h264 hls/${q}`, url: u })
  for (const [q, u] of Object.entries(s.flv || {})) urlRows.push({ label: `h264 flv/${q}`, url: u })
  for (const [q, u] of Object.entries(s.cmaf || {})) urlRows.push({ label: `h264 mpd/${q}`, url: u })
  for (const [q, u] of Object.entries(s.hevc?.hls || {})) urlRows.push({ label: `hevc hls/${q}`, url: u })
  for (const [q, u] of Object.entries(s.hevc?.flv || {})) urlRows.push({ label: `hevc flv/${q}`, url: u })
  for (const [q, u] of Object.entries(s.hevc?.cmaf || {})) urlRows.push({ label: `hevc mpd/${q}`, url: u })

  return (
    <Card className="border-border/80">
      <CardContent className="space-y-4">
        {/* Player + Chat */}
        <div className={chatSupported ? 'grid md:grid-cols-3 gap-4 items-start' : 'space-y-4'}>
          <div ref={videoColRef} className={chatSupported ? 'md:col-span-2 flex flex-col' : 'flex flex-col'}>
            <div className="flex items-center justify-between mb-2 gap-2 flex-wrap shrink-0">
              <h2 className="font-semibold text-foreground">{t('previewTitle')}</h2>
              <Select items={playerQualityItems} value={playerQuality} onValueChange={(v) => v && setPlayerQuality(v)}>
                <SelectTrigger className="w-[200px] h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t('playerQualityAutoH264')}</SelectItem>
                  {h264Keys.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t('playerCodecH264')}</SelectLabel>
                      {h264Keys.map(q => {
                        const m = s.qualities?.find(x => x.sdkKey === q)
                        return <SelectItem key={q} value={`h264:${q}`}>{m?.name ? `${m.name} (${q})` : q}</SelectItem>
                      })}
                    </SelectGroup>
                  )}
                  {hevcKeys.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>{t('playerCodecHevc')}</SelectLabel>
                      {hevcKeys.map(q => {
                        const m = s.hevcQualities?.find(x => x.sdkKey === q)
                        return <SelectItem key={q} value={`hevc:${q}`}>{m?.name ? `${m.name} (${q})` : q}</SelectItem>
                      })}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
            </div>
            <VideoPlayerBox videoRef={videoRef} />
            <p className="text-xs text-muted-foreground mt-1">{playerInfo}</p>
          </div>
          {chatSupported && (
            <div className="overflow-hidden" style={isDesktop && chatHeight ? { height: chatHeight } : undefined}>
              <ChatPanel key={`${data.platform || 'tiktok'}:${data.username}`} username={data.username} platform={data.platform} />
            </div>
          )}
        </div>

        <Separator />

        {/* Record controls (directly accessible below preview) */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">{t('recordTitle')}</h2>
            {chatSupported && (
              <span className="text-xs text-muted-foreground flex items-center gap-1.5">
                <MessageSquare className="w-3 h-3" /> {t('chatRecHint')}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{t('recQualityLabel')}</span>
            <Select items={recordQualityItems} value={recordQuality} onValueChange={(v) => v !== null && setRecordQuality(v)}>
              <SelectTrigger className="w-[200px] h-8 text-xs">
                <SelectValue placeholder={t('qAuto')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{t('qAuto')}</SelectItem>
                {recordQualities.map(q => (
                  <SelectItem key={q.value} value={q.value}>{q.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select items={audioBitrateItems} value={recordAudioBitrate} onValueChange={(v) => v !== null && setRecordAudioBitrate(v)}>
              <SelectTrigger className="w-[150px] h-8 text-xs">
                <SelectValue placeholder={t('audioBitrateLabel')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t('audioBitrateLabel')}: Auto</SelectItem>
                <SelectItem value="copy">{t('audioBitrateCopy')}</SelectItem>
                <SelectItem value="64k">64 kbps</SelectItem>
                <SelectItem value="96k">96 kbps</SelectItem>
                <SelectItem value="128k">128 kbps</SelectItem>
                <SelectItem value="192k">192 kbps</SelectItem>
              </SelectContent>
            </Select>
            <Button
              onClick={handleRecord}
              disabled={recording}
              size="sm"
              className="bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
            >
              {recording ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <Circle className="w-3 h-3 mr-1.5 fill-current" />}
              {data.isVod ? t('btnDownloadVod') : t('btnStartRec')}
            </Button>
            {recordMsg && (
              <span className="text-xs font-mono text-emerald-400 truncate max-w-xs">{recordMsg}</span>
            )}
          </div>
          {(data.platform === 'youtube' || data.platform === 'ytdlp' || data.isVod) && (
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground pt-1">
              {!data.isVod && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <Checkbox checked={liveFromStart} onCheckedChange={(v) => { liveFromStartTouchedRef.current = true; setLiveFromStartTouched(true); setLiveFromStart(!!v) }} className="w-3.5 h-3.5" />
                  <span>{t('recLiveFromStart')}</span>
                </label>
              )}
              <label className="flex items-center gap-1.5 cursor-pointer">
                <Checkbox checked={downloadSubtitles} onCheckedChange={(v) => { downloadSubtitlesTouchedRef.current = true; setDownloadSubtitlesTouched(true); setDownloadSubtitles(!!v) }} className="w-3.5 h-3.5" />
                <span>{t('recDownloadSubs')}</span>
              </label>
              {(data.hasLiveChatReplay || data.isVod || data.platform === 'youtube') && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <Checkbox checked={downloadLiveChat} onCheckedChange={(v) => setDownloadLiveChat(!!v)} className="w-3.5 h-3.5" />
                  <span>{t('recDownloadLiveChat')}</span>
                </label>
              )}
            </div>
          )}
        </div>

        <DirectUrlsPanel urlRows={urlRows} />
      </CardContent>
    </Card>
  )
}
