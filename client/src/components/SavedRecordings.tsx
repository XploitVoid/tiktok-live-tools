import { useState, useEffect, useCallback, useMemo, useRef, forwardRef, useImperativeHandle } from 'react'
import { FolderOpen, Search } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { EmptyState, ListRowSkeleton } from '@/components/ui/empty-state'
import {
  RecordingsToolbar,
  type RecordingFilterMode,
  type RecordingSortMode,
} from '@/components/recordings/RecordingsToolbar'
import { RecordingItemCard } from '@/components/recordings/RecordingItemCard'
import { useI18n } from '@/lib/i18n'
import { fmtBytes } from '@/lib/format'
import { getRecordings, getSettings, deleteRecording, extractRecordingAudio, compressRecording, updateRecordingMeta, mergeRecordings, searchChatAll, ApiError, type ChatSearchResult } from '@/lib/api'
import { useEventStream } from '@/lib/useEventStream'
import type { DiskStatus, RecordingFile } from '@/lib/types'
import { toast } from 'sonner'

export interface SavedRecordingsRef {
  refresh: () => void
}

export const SavedRecordings = forwardRef<SavedRecordingsRef>(function SavedRecordings(_props, ref) {
  const { t } = useI18n()
  const [files, setFiles] = useState<RecordingFile[]>([])
  const [disk, setDisk] = useState<DiskStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [filterMode, setFilterMode] = useState<RecordingFilterMode>('all')
  const [sortMode, setSortMode] = useState<RecordingSortMode>('newest')
  const [extractingKeys, setExtractingKeys] = useState<Set<string>>(() => new Set())
  const [compressingNames, setCompressingNames] = useState<Set<string>>(() => new Set())
  const [editingName, setEditingName] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editNotes, setEditNotes] = useState('')
  const [mergeMode, setMergeMode] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState<string[]>([])
  const [deleteSources, setDeleteSources] = useState(false)
  const [merging, setMerging] = useState(false)
  const [chatSearchOpen, setChatSearchOpen] = useState(false)
  const [chatQuery, setChatQuery] = useState('')
  const [chatResults, setChatResults] = useState<ChatSearchResult[] | null>(null)
  const [chatSearching, setChatSearching] = useState(false)
  const [chatSearchTooShort, setChatSearchTooShort] = useState(false)
  const chatReqIdRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const refreshDisk = useCallback(() => {
    void getSettings()
      .then((res) => {
        if (mountedRef.current) setDisk(res.disk)
      })
      .catch(() => { /* ignore */ })
  }, [])

  const refresh = useCallback(async () => {
    refreshDisk()
    try {
      const data = await getRecordings()
      setFiles(data)
    } catch (e) {
      console.error('refreshFiles:', e)
    } finally {
      setLoading(false)
    }
  }, [refreshDisk])

  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  useEffect(() => {
    let active = true
    refreshDisk()
    getRecordings()
      .then((data) => { if (active) setFiles(data) })
      .catch((e) => console.error('refreshFiles:', e))
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [refreshDisk])

  const sseHandlers = useMemo(() => ({
    recordings: () => { void refresh() },
  }), [refresh])
  useEventStream('channels=jobs', sseHandlers, true)

  useEffect(() => {
    const onVis = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [refresh])

  const formatActionError = (e: unknown): string => {
    if (e instanceof ApiError) {
      if (e.status === 429 || e.code === 'BUSY') return t('errServerBusy')
      if (e.status === 507 || e.code === 'DISK_FULL') return t('errDiskFull')
    }
    return e instanceof Error ? e.message : String(e)
  }

  const handleDelete = async (name: string) => {
    try {
      await deleteRecording(name)
      toast.info(t('deleteSuccess'), { description: name })
      void refresh()
    } catch (e: unknown) {
      if (e instanceof ApiError && (e.status === 409 || /protected/i.test(e.message))) {
        toast.error(t('savedDeleteProtected'), { description: name })
        void refresh()
      } else {
        toast.error(t('deleteFailed'), { description: formatActionError(e) })
      }
    }
  }

  const handleExtractAudio = async (name: string, format: 'm4a' | 'mp3') => {
    const key = `${name}:${format}`
    setExtractingKeys((prev) => new Set(prev).add(key))
    try {
      const res = await extractRecordingAudio(name, format)
      toast.success(`${t('savedAudioReady')} (${format.toUpperCase()})`, { description: res.name })
      const a = document.createElement('a')
      a.href = res.url
      a.download = res.name
      document.body.appendChild(a)
      a.click()
      a.remove()
    } catch (e: unknown) {
      toast.error(t('savedExtractFailed'), { description: formatActionError(e) })
    } finally {
      setExtractingKeys((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  const handleCompress = async (name: string) => {
    setCompressingNames((prev) => new Set(prev).add(name))
    toast.info(t('savedCompressing'), { description: name })
    try {
      const res = await compressRecording(name, 'balanced')
      const pct = res.origBytes > 0 ? Math.round((1 - res.sizeBytes / res.origBytes) * 100) : 0
      toast.success(t('savedCompressed'), {
        description: `${res.name} (${fmtBytes(res.sizeBytes)}${pct > 0 ? `, -${pct}%` : ''})`,
      })
      void refresh()
    } catch (e: unknown) {
      toast.error(t('savedCompressFailed'), { description: formatActionError(e) })
    } finally {
      setCompressingNames((prev) => {
        const next = new Set(prev)
        next.delete(name)
        return next
      })
    }
  }

  const handleToggleProtect = async (f: RecordingFile) => {
    try {
      const next = !f.protected
      await updateRecordingMeta(f.name, { protected: next })
      toast.success(next ? t('savedProtect') : t('savedUnprotect'), { description: f.name })
      void refresh()
    } catch (e: unknown) {
      toast.error(t('updateFailed'), { description: e instanceof Error ? e.message : String(e) })
    }
  }

  const handleToggleEdit = (f: RecordingFile) => {
    if (editingName === f.name) {
      setEditingName(null)
      return
    }
    setEditingName(f.name)
    setEditTitle(f.displayTitle || '')
    setEditNotes(f.notes || '')
  }

  const saveEditMeta = async (name: string) => {
    try {
      await updateRecordingMeta(name, { displayTitle: editTitle.trim() || null, notes: editNotes.trim() })
      setEditingName(null)
      toast.success(t('settingsSaved'))
      void refresh()
    } catch (e: unknown) {
      toast.error(t('updateFailed'), { description: e instanceof Error ? e.message : String(e) })
    }
  }

  const exitMergeMode = () => {
    setMergeMode(false)
    setSelectedFiles([])
    setDeleteSources(false)
  }

  const toggleSelectFile = (name: string) => {
    setSelectedFiles((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    )
  }

  const orderedSelectedFiles = useMemo(() => {
    const parseKey = (fileName: string) => {
      const base = fileName.split(/[\\/]/).pop() || fileName
      let ts: number | null = null
      const compact = base.match(/(?:^|[_-])(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:[_-]|$|\.)/)
      const dashed = !compact && base.match(/(?:^|[_-])(\d{4})-(\d{2})-(\d{2})[_T-](\d{2})-(\d{2})-(\d{2})(?:[_-]|$|\.)/)
      const m = compact || dashed
      if (m) {
        const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
        if (Number.isFinite(ms)) ts = ms
      }
      const partMatch = base.match(/(?:^|[_-])p(\d+)(?:\D|$)/i)
      const part = partMatch ? Number(partMatch[1]) : 0
      return { ts, part }
    }
    const byName = new Map(files.map((f) => [f.name, f]))
    return [...selectedFiles]
      .filter((name) => byName.has(name))
      .sort((a, b) => {
        const ka = parseKey(a)
        const kb = parseKey(b)
        if (ka.ts !== null && kb.ts !== null && ka.ts !== kb.ts) {
          return ka.ts - kb.ts
        }
        if (ka.part !== kb.part) {
          return ka.part - kb.part
        }
        const diff = (byName.get(a)?.mtime || 0) - (byName.get(b)?.mtime || 0)
        return diff !== 0 ? diff : a.localeCompare(b)
      })
  }, [files, selectedFiles])

  const handleMerge = async () => {
    if (orderedSelectedFiles.length < 2) {
      toast.error(t('mergeNeedTwo'))
      return
    }
    setMerging(true)
    try {
      const res = await mergeRecordings(orderedSelectedFiles, deleteSources)
      toast.success(t('mergeSuccess'), {
        description: `${res.name} (${fmtBytes(res.sizeBytes)})`,
      })
      exitMergeMode()
      void refresh()
    } catch (e: unknown) {
      toast.error(t('mergeFail'), { description: formatActionError(e) })
    } finally {
      setMerging(false)
    }
  }

  const handleChatSearch = async () => {
    const q = chatQuery.trim()
    if (q.length < 2) {
      setChatSearchTooShort(true)
      setChatResults(null)
      return
    }
    setChatSearchTooShort(false)
    const reqId = ++chatReqIdRef.current
    setChatSearching(true)
    try {
      const res = await searchChatAll(q)
      if (!mountedRef.current || reqId !== chatReqIdRef.current) return
      setChatResults(res.results || [])
    } catch (e: unknown) {
      if (!mountedRef.current || reqId !== chatReqIdRef.current) return
      toast.error(t('searchFailed'), { description: e instanceof Error ? e.message : String(e) })
    } finally {
      if (mountedRef.current && reqId === chatReqIdRef.current) {
        setChatSearching(false)
      }
    }
  }

  const visibleFiles = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = files.filter((f) => {
      if (q) {
        const hay = `${f.name} ${f.displayTitle || ''} ${f.notes || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (filterMode === 'tiktok' && (f.platform || 'tiktok') !== 'tiktok') return false
      if (filterMode !== 'all' && filterMode !== 'tiktok' && filterMode !== 'chat' && filterMode !== 'highlights' && filterMode !== 'protected') {
        if (f.platform !== filterMode) return false
      }
      if (filterMode === 'chat' && !f.hasEvents) return false
      if (filterMode === 'highlights' && !(f.highlightCount && f.highlightCount > 0)) return false
      if (filterMode === 'protected' && !f.protected) return false
      return true
    })
    return [...filtered].sort((a, b) => {
      if (sortMode === 'largest') return (b.sizeBytes || 0) - (a.sizeBytes || 0)
      if (sortMode === 'longest') return (b.durationSec || 0) - (a.durationSec || 0)
      return (b.mtime || 0) - (a.mtime || 0)
    })
  }, [files, query, filterMode, sortMode])

  const filterItems = useMemo(() => ({
    all: t('savedFilterAll'),
    tiktok: t('platformTikTok'),
    twitch: t('platformTwitch'),
    youtube: t('platformYouTube'),
    kick: t('platformKick'),
    soop: t('platformSoop'),
    chzzk: t('platformChzzk'),
    bilibili: t('platformBilibili'),
    twitcast: t('platformTwitcast'),
    rumble: t('platformRumble'),
    '17live': t('platform17Live'),
    younow: t('platformYouNow'),
    mixch: t('platformMixch'),
    rutube: t('platformRutube'),
    ytdlp: t('platformYtDlp'),
    chat: t('fChat'),
    highlights: t('highlights'),
    protected: t('savedFilterProtected'),
  }), [t])

  const sortItems = useMemo(() => ({
    newest: t('savedSortNewest'),
    largest: t('savedSortLargest'),
    longest: t('savedSortLongest'),
  }), [t])

  return (
    <Card>
      <CardContent className="space-y-3">
        <RecordingsToolbar
          totalFiles={files.length}
          visibleCount={visibleFiles.length}
          disk={disk}
          chatSearchOpen={chatSearchOpen}
          onToggleChatSearch={() => setChatSearchOpen((v) => !v)}
          mergeMode={mergeMode}
          onToggleMergeMode={() => (mergeMode ? exitMergeMode() : setMergeMode(true))}
          merging={merging}
          onRefresh={() => void refresh()}
          chatQuery={chatQuery}
          setChatQuery={setChatQuery}
          chatSearchTooShort={chatSearchTooShort}
          setChatSearchTooShort={setChatSearchTooShort}
          chatSearching={chatSearching}
          chatResults={chatResults}
          onChatSearch={() => void handleChatSearch()}
          orderedSelectedCount={orderedSelectedFiles.length}
          deleteSources={deleteSources}
          setDeleteSources={setDeleteSources}
          onMerge={() => void handleMerge()}
          onExitMergeMode={exitMergeMode}
          query={query}
          setQuery={setQuery}
          filterMode={filterMode}
          setFilterMode={setFilterMode}
          filterItems={filterItems}
          sortMode={sortMode}
          setSortMode={setSortMode}
          sortItems={sortItems}
        />

        <div className="space-y-1.5 text-sm">
          {loading ? (
            <ListRowSkeleton rows={3} />
          ) : visibleFiles.length === 0 ? (
            files.length === 0 ? (
              <EmptyState
                icon={FolderOpen}
                title={t('savedEmptyTitle')}
                description={t('savedEmptyDesc')}
              />
            ) : (
              <EmptyState
                icon={Search}
                title={t('savedNoMatchTitle')}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setQuery('')
                      setFilterMode('all')
                    }}
                  >
                    {t('clearFilters')}
                  </Button>
                }
              />
            )
          ) : (
            visibleFiles.map((f) => (
              <RecordingItemCard
                key={f.name}
                file={f}
                mergeMode={mergeMode}
                merging={merging}
                isSelected={selectedFiles.includes(f.name)}
                isExtractingAudio={extractingKeys.has(`${f.name}:m4a`)}
                isCompressing={compressingNames.has(f.name)}
                isEditing={editingName === f.name}
                editTitle={editTitle}
                setEditTitle={setEditTitle}
                editNotes={editNotes}
                setEditNotes={setEditNotes}
                onToggleSelect={toggleSelectFile}
                onToggleEdit={handleToggleEdit}
                onCancelEdit={() => setEditingName(null)}
                onSaveEdit={(name) => void saveEditMeta(name)}
                onToggleProtect={(file) => void handleToggleProtect(file)}
                onExtractAudio={(name, fmt) => void handleExtractAudio(name, fmt)}
                onCompress={(name) => void handleCompress(name)}
                onDelete={(name) => void handleDelete(name)}
              />
            ))
          )}
        </div>
      </CardContent>
    </Card>
  )
})
