import { useEffect, useRef, useCallback, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { loadPlayers } from '@/lib/players'
import type { StreamData } from '@/lib/types'
import { toast } from 'sonner'

interface UseStreamPlaybackParams {
  streams: StreamData
  quality: string
  platform?: string
  roomId?: string | null
}

export function useStreamPlayback({ streams, quality, platform, roomId }: UseStreamPlaybackParams) {
  const { t } = useI18n()
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])

  const videoRef = useRef<HTMLVideoElement>(null)
  const playersRef = useRef<{ destroy: () => void }[]>([])
  const autoMutedRef = useRef(false)
  const [playerInfo, setPlayerInfo] = useState('')

  const tearDown = useCallback(() => {
    for (const p of playersRef.current) {
      try { p.destroy() } catch { /* ignore */ }
    }
    playersRef.current = []
    const video = videoRef.current
    if (video) {
      video.onerror = null
      try { video.pause() } catch { /* ignore */ }
      video.removeAttribute('src')
      try { video.load() } catch { /* ignore */ }
    }
  }, [])

  const playStream = useCallback((s: StreamData, qual: string, plat?: string, rId?: string | null) => {
    const video = videoRef.current
    if (!video) return
    tearDown()

    let codec = 'h264', key: string | null = null
    if (qual !== 'auto') {
      const [c, k] = qual.split(':')
      codec = c; key = k
    }

    const isAo = (u: string) => u && /only_audio=1/.test(u)
    const pickFromMap = (map?: Record<string, string>): { key: string | null; url: string | undefined } => {
      if (!map) return { key: null, url: undefined }
      for (const k of ['hd', 'origin', 'uhd', 'uhd_60', 'sd', 'ld']) {
        if (map[k] && !isAo(map[k])) return { key: k, url: map[k] }
      }
      for (const [k, u] of Object.entries(map)) {
        if (k !== 'ao' && u && !isAo(u)) return { key: k, url: u }
      }
      return { key: null, url: undefined }
    }
    let flvUrl: string | undefined, hlsUrl: string | undefined, cmafUrl: string | undefined
    let selectedKey: string | null

    if (qual === 'auto') {
      const flvPick = pickFromMap(s.flv)
      const hlsPick = pickFromMap(s.hlsByQuality)
      const cmafPick = pickFromMap(s.cmaf)
      flvUrl = flvPick.url
      hlsUrl = s.hls || hlsPick.url
      cmafUrl = cmafPick.url
      selectedKey = flvPick.key || (s.hls ? null : hlsPick.key) || cmafPick.key
      if (!flvUrl && !hlsUrl && !cmafUrl) {
        const hevcFlv = pickFromMap(s.hevc?.flv)
        const hevcHls = pickFromMap(s.hevc?.hls)
        const hevcCmaf = pickFromMap(s.hevc?.cmaf)
        if (hevcFlv.url || hevcHls.url || hevcCmaf.url) {
          codec = 'hevc'
          flvUrl = hevcFlv.url
          hlsUrl = hevcHls.url
          cmafUrl = hevcCmaf.url
          selectedKey = hevcFlv.key || hevcHls.key || hevcCmaf.key
        }
      }
    } else if (codec === 'hevc') {
      selectedKey = key
      flvUrl = s.hevc?.flv?.[key!]
      hlsUrl = s.hevc?.hls?.[key!]
      cmafUrl = s.hevc?.cmaf?.[key!]
    } else {
      selectedKey = key
      flvUrl = s.flv?.[key!]
      hlsUrl = s.hlsByQuality?.[key!] || (!s.flv?.[key!] && !s.cmaf?.[key!] ? s.hls : undefined)
      cmafUrl = s.cmaf?.[key!]
    }

    const matchingHlsKey = !selectedKey && hlsUrl
      ? (Object.entries(s.hlsByQuality || {}).find(([, u]) => u === hlsUrl)?.[0] ?? null)
      : null
    const effectiveSelectedKey = selectedKey || matchingHlsKey
    const separateAudioUrl = effectiveSelectedKey ? s.audioByQuality?.[effectiveSelectedKey] : undefined
    const isStreamsHlsVideoOnly = Boolean(
      s.hls &&
      Object.entries(s.hlsByQuality || {}).some(([k, u]) => u === s.hls && Boolean(s.audioByQuality?.[k])),
    )
    const hasDistinctHlsMaster = Boolean(s.hls && s.hls !== hlsUrl && !isStreamsHlsVideoOnly)

    const selectedAudioUrl =
      separateAudioUrl ||
      (cmafUrl && !flvUrl && !hlsUrl ? s.audioByQuality?.ao : undefined)

    const label = qual === 'auto' ? (codec === 'hevc' ? 'HEVC:auto' : 'auto') : `${codec.toUpperCase()}:${key}`

    const MAX_RETRIES = 3
    let retries = 0
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let nativeMetaHandler: (() => void) | null = null

    const onPlaying = () => {
      retries = 0
    }
    video.addEventListener('playing', onPlaying)

    if (autoMutedRef.current) {
      video.muted = false
      autoMutedRef.current = false
    }
    const onVolumeChange = () => {
      if (!video.muted) autoMutedRef.current = false
    }
    video.addEventListener('volumechange', onVolumeChange)

    const tryPlayWithSound = (playFn: () => Promise<void> | void) => {
      Promise.resolve(playFn()).catch((err: unknown) => {
        if (cancelled) return
        const name = (err as { name?: string } | null)?.name
        if (!video.muted && name === 'NotAllowedError') {
          video.muted = true
          autoMutedRef.current = true
          Promise.resolve(playFn()).catch(() => { /* ignore */ })
        }
      })
    }

    const scheduleRetry = (fn: () => void, giveUpMsg: string, onGiveUp?: () => void) => {
      if (cancelled || retryTimer !== null) return
      if (retries >= MAX_RETRIES) {
        setPlayerInfo(giveUpMsg)
        onGiveUp?.()
        return
      }
      retries++
      const delay = Math.min(10_000, 1500 * Math.pow(2, retries - 1))
      retryTimer = setTimeout(() => {
        retryTimer = null
        if (!cancelled) fn()
      }, delay)
    }

    const attachFlvErrorHandler = (p: FlvPlayer) => {
      const flvLib = window.flvjs
      if (!flvLib) return
      p.on(flvLib.Events.ERROR, () => {
        scheduleRetry(
          () => { try { p.unload(); p.load(); tryPlayWithSound(() => p.play()) } catch { /* ignore */ } },
          `${tRef.current('playerStreamError')} (gave up after retries)`,
          () => {
            try { p.destroy() } catch { /* ignore */ }
            playersRef.current = playersRef.current.filter((x) => x !== p)
          },
        )
      })
    }

    const attachHlsErrorHandler = (h: HlsInstance) => {
      const hlsLib = window.Hls
      if (!hlsLib) return
      h.on(hlsLib.Events.ERROR, (...args: unknown[]) => {
        const errData = args[1] as { fatal?: boolean; type?: string; details?: string } | undefined
        if (!errData?.fatal || cancelled) return
        scheduleRetry(
          () => {
            try {
              if (errData.type === hlsLib.ErrorTypes.NETWORK_ERROR) {
                h.startLoad()
              } else {
                h.recoverMediaError()
              }
            } catch { /* ignore */ }
          },
          `${tRef.current('playerStreamError')} (${errData.details || errData.type || 'gave up after retries'})`,
          () => {
            try { h.destroy() } catch { /* ignore */ }
            playersRef.current = playersRef.current.filter((x) => x !== h)
          },
        )
      })
    }

    const flvConfig = {
      enableStashBuffer: true,
      stashInitialSize: 512,
      autoCleanupSourceBuffer: true,
      autoCleanupMaxBackwardDuration: 20,
      autoCleanupMinBackwardDuration: 10,
      fixAudioTimestampGap: true,
      lazyLoad: false,
    }

    const flvLib = window.flvjs
    const hlsLib = window.Hls

    const attachTranscode = (candidates: { url: string; audioUrl?: string }[], errPrefix: string, infoText: string) => {
      if (candidates.length === 0) {
        video.removeEventListener('playing', onPlaying)
        setPlayerInfo(tRef.current('playerNoPlayable'))
        return
      }
      if (!flvLib || !flvLib.isSupported()) {
        video.removeEventListener('playing', onPlaying)
        setPlayerInfo(`flv.js required for ${errPrefix} transcoding`)
        return
      }

      const abortAndTearDown = () => {
        cancelled = true
        if (retryTimer !== null) {
          clearTimeout(retryTimer)
          retryTimer = null
        }
        tearDown()
      }

      let candidateIdx = 0
      const start = (idx: number) => {
        if (cancelled) return
        const cand = candidates[idx]
        const ytParams = plat === 'youtube'
          ? (rId && /^[A-Za-z0-9_-]{11}$/.test(rId) ? '&ytVideoId=' + encodeURIComponent(rId) : '') +
            (effectiveSelectedKey ? '&ytQuality=' + encodeURIComponent(effectiveSelectedKey) : '')
          : ''
        const transcodeUrl =
          '/api/transcode?url=' + encodeURIComponent(cand.url) +
          (cand.audioUrl ? '&audioUrl=' + encodeURIComponent(cand.audioUrl) : '') +
          ytParams
        const p = flvLib.createPlayer({
          type: 'flv',
          url: transcodeUrl,
          isLive: true,
          cors: true,
          hasAudio: true,
          hasVideo: true,
        }, flvConfig)
        p.attachMediaElement(video)
        p.load()
        tryPlayWithSound(() => p.play())
        p.on(flvLib.Events.ERROR, (_errType: unknown, _errDetail: unknown, info: unknown) => {
          if (cancelled || retryTimer !== null) return
          const code = (info as { code?: number } | undefined)?.code
          if (code === 503) {
            setPlayerInfo(`${errPrefix} transcode unavailable: ffmpeg is not installed on the server`)
            toast.error(tRef.current('ffmpegRequiredTitle'), { description: tRef.current('ffmpegRequiredDesc') })
            abortAndTearDown()
            return
          }
          if (candidateIdx + 1 < candidates.length) {
            candidateIdx++
            try { p.destroy() } catch { /* ignore */ }
            playersRef.current = playersRef.current.filter((x) => x !== p)
            start(candidateIdx)
            return
          }
          if (retries >= MAX_RETRIES) {
            setPlayerInfo(`${errPrefix} transcode failed (check server logs / ffmpeg)`)
            abortAndTearDown()
            return
          }
          scheduleRetry(
            () => { try { p.unload(); p.load(); tryPlayWithSound(() => p.play()) } catch { /* ignore */ } },
            `${errPrefix} transcode failed (check server logs / ffmpeg)`,
            abortAndTearDown,
          )
        })
        playersRef.current.push(p)
      }

      start(0)
      setPlayerInfo(infoText)
    }

    const targetHeightForKey = (k: string | null): number | null => {
      if (!k) return null
      const norm = k.toLowerCase()
      if (norm === 'uhd4k' || norm === 'uhd4k_60') return 2160
      if (norm === 'qhd' || norm === 'qhd_60') return 1440
      if (norm === 'uhd' || norm === 'uhd_60') return 1080
      if (norm === 'hd' || norm === 'hd_60') return 720
      if (norm === 'sd') return 480
      if (norm === 'ld') return 360
      return null
    }

    const needsSeparateHlsAudio = Boolean(separateAudioUrl)

    if (codec === 'hevc') {
      const candidates = [flvUrl, hlsUrl, cmafUrl]
        .filter((u): u is string => !!u)
        .map((url) => ({ url, audioUrl: selectedAudioUrl }))
      attachTranscode(candidates, 'HEVC', `Transcode H.264 ← ${label} · ⚠ CPU intensive`)
    } else if (flvUrl && separateAudioUrl) {
      attachTranscode(
        [{ url: flvUrl, audioUrl: separateAudioUrl }],
        'FLV',
        `Transcode FLV+Audio → FLV · ${label}`,
      )
    } else if (flvUrl && flvLib && flvLib.isSupported()) {
      const proxied = '/api/proxy?url=' + encodeURIComponent(flvUrl)
      const p = flvLib.createPlayer({ type: 'flv', url: proxied, isLive: true, cors: true }, flvConfig)
      p.attachMediaElement(video); p.load(); tryPlayWithSound(() => p.play())
      attachFlvErrorHandler(p)
      playersRef.current.push(p)
      setPlayerInfo(`FLV (flv.js) · ${label} · via local proxy`)
    } else if (hlsUrl && needsSeparateHlsAudio && !hasDistinctHlsMaster) {
      attachTranscode(
        [{ url: hlsUrl, audioUrl: separateAudioUrl }],
        'HLS',
        `Transcode HLS+Audio → FLV · ${label}`,
      )
    } else if (hlsUrl && hlsLib && hlsLib.isSupported()) {
      const effectiveHlsUrl = needsSeparateHlsAudio && hasDistinctHlsMaster && s.hls ? s.hls : hlsUrl
      const proxied = '/api/proxy?url=' + encodeURIComponent(effectiveHlsUrl)
      const h = new hlsLib({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 })
      h.loadSource(proxied); h.attachMedia(video)
      h.on(hlsLib.Events.MANIFEST_PARSED, () => {
        if (cancelled) return
        if (qual !== 'auto' && needsSeparateHlsAudio && Array.isArray(h.levels) && h.levels.length > 0) {
          const targetH = targetHeightForKey(effectiveSelectedKey)
          if (targetH != null) {
            let bestIdx = 0
            let bestDiff = Infinity
            for (let i = 0; i < h.levels.length; i++) {
              const lvlH = Number(h.levels[i]?.height || 0)
              if (lvlH <= 0) continue
              const diff = Math.abs(lvlH - targetH)
              if (diff < bestDiff) {
                bestDiff = diff
                bestIdx = i
              }
            }
            h.currentLevel = bestIdx
          }
        }
        tryPlayWithSound(() => video.play())
      })
      attachHlsErrorHandler(h)
      playersRef.current.push(h)
      setPlayerInfo(`HLS (hls.js) · ${label} · via local proxy`)
    } else if (hlsUrl && video.canPlayType('application/vnd.apple.mpegurl')) {
      const effectiveHlsUrl = needsSeparateHlsAudio && hasDistinctHlsMaster && s.hls ? s.hls : hlsUrl
      video.src = '/api/proxy?url=' + encodeURIComponent(effectiveHlsUrl)
      nativeMetaHandler = () => {
        if (!cancelled) tryPlayWithSound(() => video.play())
      }
      video.addEventListener('loadedmetadata', nativeMetaHandler)
      tryPlayWithSound(() => video.play())
      video.onerror = () => {
        scheduleRetry(
          () => { try { video.load(); tryPlayWithSound(() => video.play()) } catch { /* ignore */ } },
          `${tRef.current('playerStreamError')} (gave up after retries)`,
          () => {
            video.onerror = null
            if (nativeMetaHandler) video.removeEventListener('loadedmetadata', nativeMetaHandler)
            try { video.pause() } catch { /* ignore */ }
            video.removeAttribute('src')
            try { video.load() } catch { /* ignore */ }
          },
        )
      }
      setPlayerInfo(`HLS (native) · ${label} · via local proxy`)
    } else if (cmafUrl) {
      attachTranscode([{ url: cmafUrl, audioUrl: selectedAudioUrl }], 'DASH', `Transcode DASH → FLV · ${label}`)
    } else {
      setPlayerInfo(tRef.current('playerNoPlayable'))
    }

    return () => {
      cancelled = true
      if (retryTimer !== null) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      video.removeEventListener('playing', onPlaying)
      video.removeEventListener('volumechange', onVolumeChange)
      if (nativeMetaHandler) {
        video.removeEventListener('loadedmetadata', nativeMetaHandler)
      }
    }
  }, [tearDown])

  useEffect(() => {
    let cancelled = false
    let cleanupStream: (() => void) | undefined
    loadPlayers().then(() => {
      if (cancelled) return
      cleanupStream = playStream(streams, quality, platform, roomId)
    }).catch((e) => {
      console.error('player libs failed to load:', e)
      setPlayerInfo('Player library failed to load')
    })
    return () => { cancelled = true; cleanupStream?.(); tearDown() }
  }, [streams, quality, platform, roomId, playStream, tearDown])

  return { videoRef, playerInfo }
}
