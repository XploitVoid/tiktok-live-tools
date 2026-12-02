import { FolderOpen, HardDrive, RefreshCw, MessageSquare, Search, Loader2, Layers } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useI18n } from '@/lib/i18n'
import { fmtBytes } from '@/lib/format'
import type { ChatSearchResult } from '@/lib/api'
import type { DiskStatus } from '@/lib/types'
import { Link } from 'react-router-dom'
import { ALL_PLATFORMS, PLATFORM_LABEL_KEYS } from '@/lib/utils'

export type RecordingFilterMode =
  | 'all' | 'tiktok' | 'twitch' | 'youtube' | 'kick' | 'soop'
  | 'chzzk' | 'bilibili' | 'twitcast' | 'rumble' | '17live'
  | 'younow' | 'mixch' | 'rutube' | 'ytdlp' | 'chat' | 'highlights' | 'protected'

export type RecordingSortMode = 'newest' | 'largest' | 'longest'

interface Props {
  totalFiles: number
  visibleCount: number
  disk: DiskStatus | null
  chatSearchOpen: boolean
  onToggleChatSearch: () => void
  mergeMode: boolean
  onToggleMergeMode: () => void
  merging: boolean
  onRefresh: () => void
  chatQuery: string
  setChatQuery: (v: string) => void
  chatSearchTooShort: boolean
  setChatSearchTooShort: (v: boolean) => void
  chatSearching: boolean
  chatResults: ChatSearchResult[] | null
  onChatSearch: () => void
  orderedSelectedCount: number
  deleteSources: boolean
  setDeleteSources: (v: boolean) => void
  onMerge: () => void
  onExitMergeMode: () => void
  query: string
  setQuery: (v: string) => void
  filterMode: RecordingFilterMode
  setFilterMode: (v: RecordingFilterMode) => void
  filterItems: Record<string, string>
  sortMode: RecordingSortMode
  setSortMode: (v: RecordingSortMode) => void
  sortItems: Record<string, string>
}

export function RecordingsToolbar({
  totalFiles,
  visibleCount,
  disk,
  chatSearchOpen,
  onToggleChatSearch,
  mergeMode,
  onToggleMergeMode,
  merging,
  onRefresh,
  chatQuery,
  setChatQuery,
  chatSearchTooShort,
  setChatSearchTooShort,
  chatSearching,
  chatResults,
  onChatSearch,
  orderedSelectedCount,
  deleteSources,
  setDeleteSources,
  onMerge,
  onExitMergeMode,
  query,
  setQuery,
  filterMode,
  setFilterMode,
  filterItems,
  sortMode,
  setSortMode,
  sortItems,
}: Props) {
  const { t } = useI18n()

  return (
    <>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <h2 className="font-semibold flex items-center gap-2 text-foreground">
            <FolderOpen className="w-4 h-4 text-indigo-400" />
            {t('savedRec')}
            <span className="text-xs text-muted-foreground font-normal">({visibleCount})</span>
          </h2>
          {disk && (
            <Link
              to="/settings"
              title={t('settingsTitle')}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-mono tabular-nums transition-colors ${
                disk.lowSpace
                  ? 'border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/15'
                  : 'border-border/70 bg-secondary/50 text-muted-foreground hover:text-foreground hover:bg-secondary'
              }`}
            >
              <HardDrive className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>
                {fmtBytes(disk.recordingsBytes)}
                {disk.freeBytes != null ? ` / ${t('settingsFreeLabel')} ${fmtBytes(disk.freeBytes)}` : ''}
                {disk.lowSpace ? ` · ${t('settingsLowDisk')}` : ''}
              </span>
            </Link>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant={chatSearchOpen ? 'secondary' : 'outline'}
            size="xs"
            onClick={onToggleChatSearch}
          >
            <MessageSquare className="w-3 h-3 mr-1" /> {t('chatSearchToggle')}
          </Button>
          {totalFiles >= 2 && (
            <Button
              variant={mergeMode ? 'secondary' : 'outline'}
              size="xs"
              onClick={onToggleMergeMode}
              disabled={merging}
            >
              <Layers className="w-3 h-3 mr-1" /> {t('mergeMode')}
            </Button>
          )}
          <Button variant="ghost" size="xs" onClick={onRefresh}>
            <RefreshCw className="w-3 h-3 mr-1" /> {t('btnRefresh')}
          </Button>
        </div>
      </div>

      {chatSearchOpen && (
        <div className="rounded-lg border border-border bg-secondary/40 p-2.5 space-y-2 text-xs animate-in fade-in-0 slide-in-from-top-1 duration-150">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={chatQuery}
                onChange={(e) => {
                  const v = e.target.value
                  setChatQuery(v)
                  if (v.trim().length >= 2) setChatSearchTooShort(false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onChatSearch()
                }}
                placeholder={t('chatSearchPlaceholder')}
                aria-label={t('chatSearchPlaceholder')}
                className="h-7 pl-8 text-xs"
              />
            </div>
            <Button size="xs" onClick={onChatSearch} disabled={chatSearching} className="h-7">
              {chatSearching ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Search className="w-3 h-3 mr-1" />}
              {t('chatSearchToggle')}
            </Button>
          </div>
          {(chatSearchTooShort || (chatQuery.trim().length > 0 && chatQuery.trim().length < 2)) && (
            <p className="text-[11px] text-muted-foreground">{t('chatSearchMinChars')}</p>
          )}
          {chatResults !== null && (
            chatResults.length === 0 ? (
              <p className="text-muted-foreground text-xs">{t('chatSearchEmpty')}</p>
            ) : (
              <div className="max-h-60 overflow-y-auto space-y-1 pr-1">
                {chatResults.map((r, idx) => (
                  <Link
                    key={`${r.recording}:${r.ts}:${idx}`}
                    to={`/replay?file=${encodeURIComponent(r.recording)}`}
                    className="block rounded-md border border-border/60 bg-background/70 hover:bg-muted/80 px-2.5 py-1.5 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-medium text-foreground truncate">{r.user || 'unknown'}</span>
                      <div className="flex items-center gap-2 text-[11px] text-muted-foreground font-mono shrink-0">
                        <span className="truncate max-w-[200px]">{r.recording}</span>
                        {r.ts > 0 && <span>{new Date(r.ts).toLocaleString()}</span>}
                      </div>
                    </div>
                    <p className="text-xs text-foreground/90 break-words mt-0.5">{r.comment}</p>
                  </Link>
                ))}
              </div>
            )
          )}
        </div>
      )}

      {mergeMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/60 px-2.5 py-2 text-xs animate-in fade-in-0 slide-in-from-top-1 duration-150">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant="secondary" className="font-mono text-[11px]">
              {orderedSelectedCount}
            </Badge>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <Checkbox
                checked={deleteSources}
                onCheckedChange={(v) => setDeleteSources(!!v)}
                disabled={merging}
                className="w-3.5 h-3.5"
              />
              <span>{t('mergeDeleteOriginals')}</span>
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              onClick={onMerge}
              disabled={merging || orderedSelectedCount < 2}
            >
              {merging
                ? <Loader2 className="w-3 h-3 animate-spin mr-1" />
                : <Layers className="w-3 h-3 mr-1" />}
              {t('mergeSelected')} ({orderedSelectedCount})
            </Button>
            <Button size="xs" variant="ghost" onClick={onExitMergeMode} disabled={merging}>
              {t('btnCancel')}
            </Button>
          </div>
        </div>
      )}

      {/* Search / Filter / Sort */}
      {totalFiles > 0 && (
        <div className="flex flex-wrap gap-2 items-center">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('savedSearchPlaceholder')}
              aria-label={t('savedSearchPlaceholder')}
              className="h-7 pl-8 text-xs"
            />
          </div>
          <Select items={filterItems} value={filterMode} onValueChange={(v) => v && setFilterMode(v as RecordingFilterMode)}>
            <SelectTrigger className="w-[130px] h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('savedFilterAll')}</SelectItem>
              {ALL_PLATFORMS.map((p) => (
                <SelectItem key={p} value={p}>{t(PLATFORM_LABEL_KEYS[p])}</SelectItem>
              ))}
              <SelectItem value="chat">{t('fChat')}</SelectItem>
              <SelectItem value="highlights">{t('highlights')}</SelectItem>
              <SelectItem value="protected">{t('savedFilterProtected')}</SelectItem>
            </SelectContent>
          </Select>
          <Select items={sortItems} value={sortMode} onValueChange={(v) => v && setSortMode(v as RecordingSortMode)}>
            <SelectTrigger className="w-[115px] h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">{t('savedSortNewest')}</SelectItem>
              <SelectItem value="largest">{t('savedSortLargest')}</SelectItem>
              <SelectItem value="longest">{t('savedSortLongest')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </>
  )
}
