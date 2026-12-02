import { Trash2, Download, Play, MessageSquare, Sparkles, Scissors, Music, FileArchive, Loader2, Lock, Unlock, Pencil, Check, X, MoreHorizontal } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ConfirmButton } from '@/components/ConfirmButton'
import { PlatformBadge } from '@/components/PlatformBadge'
import { useI18n } from '@/lib/i18n'
import { fmtBytes, fmtTimeSec, recordingFileUrl } from '@/lib/format'
import type { RecordingFile } from '@/lib/types'
import { Link } from 'react-router-dom'

interface Props {
  file: RecordingFile
  mergeMode: boolean
  merging: boolean
  isSelected: boolean
  isExtractingAudio: boolean
  isCompressing: boolean
  isEditing: boolean
  editTitle: string
  setEditTitle: (v: string) => void
  editNotes: string
  setEditNotes: (v: string) => void
  onToggleSelect: (name: string) => void
  onToggleEdit: (file: RecordingFile) => void
  onCancelEdit: () => void
  onSaveEdit: (name: string) => void
  onToggleProtect: (file: RecordingFile) => void
  onExtractAudio: (name: string, format: 'm4a' | 'mp3') => void
  onCompress: (name: string) => void
  onDelete: (name: string) => void
}

export function RecordingItemCard({
  file: f,
  mergeMode,
  merging,
  isSelected,
  isExtractingAudio,
  isCompressing,
  isEditing,
  editTitle,
  setEditTitle,
  editNotes,
  setEditNotes,
  onToggleSelect,
  onToggleEdit,
  onCancelEdit,
  onSaveEdit,
  onToggleProtect,
  onExtractAudio,
  onCompress,
  onDelete,
}: Props) {
  const { t } = useI18n()
  const isAudioOnly = f.vcodec === null && f.durationSec != null
  const isMp4 = f.name.toLowerCase().endsWith('.mp4')
  const isBusy = isExtractingAudio || isCompressing

  return (
    <div className="bg-secondary/60 border border-border/50 hover:border-border transition-colors rounded-lg px-2.5 py-2 space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
        {mergeMode && (
          <Checkbox
            checked={isSelected}
            disabled={merging || !isMp4}
            onCheckedChange={() => onToggleSelect(f.name)}
            aria-label={f.name}
            className="shrink-0"
          />
        )}
        {f.thumbUrl ? (
          <img
            src={f.thumbUrl}
            alt=""
            width={48}
            height={28}
            loading="lazy"
            decoding="async"
            className="w-12 h-7 rounded object-cover bg-black shrink-0 border border-border"
          />
        ) : (
          <div className="w-12 h-7 rounded bg-muted border border-border flex items-center justify-center text-[11px] text-muted-foreground shrink-0">
            {isAudioOnly ? t('savedAudioBadge') : 'MP4'}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="text-xs text-foreground/90 truncate font-medium">
            {f.displayTitle ? (
              <>
                <span>{f.displayTitle}</span>{' '}
                <span className="font-mono text-[11px] text-muted-foreground">({f.name})</span>
              </>
            ) : (
              <span className="font-mono">{f.name}</span>
            )}
          </div>
          {f.notes && (
            <div className="text-[11px] text-muted-foreground truncate">{f.notes}</div>
          )}
          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
            {f.platform && f.platform !== 'tiktok' && <PlatformBadge platform={f.platform} />}
            {f.protected && (
              <Badge variant="secondary" className="text-[11px] px-1 py-0 bg-emerald-700/30 text-emerald-200 border-emerald-700/40">
                <Lock className="w-2.5 h-2.5 mr-0.5" /> {t('savedFilterProtected')}
              </Badge>
            )}
            {f.durationSec != null && (
              <span className="text-[11px] font-mono tabular-nums text-emerald-300/90">{fmtTimeSec(f.durationSec)}</span>
            )}
            {f.height != null && (
              <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                {f.height}p{f.fps && f.fps >= 50 ? f.fps : ''}
              </span>
            )}
            <span className="text-[11px] font-mono tabular-nums text-muted-foreground">{fmtBytes(f.sizeBytes)}</span>
            {f.hasEvents && (
              <Badge variant="secondary" className="text-[11px] px-1 py-0 bg-pink-700/30 text-pink-200 border-pink-700/40">
                <MessageSquare className="w-2.5 h-2.5 mr-0.5" /> {t('savedChatBadge')}
              </Badge>
            )}
            {!!f.highlightCount && f.highlightCount > 0 && (
              <Badge variant="secondary" className="text-[11px] px-1 py-0 bg-amber-700/30 text-amber-200 border-amber-700/40" title={`${f.highlightCount} ${t('savedHighlightsTooltip')}`}>
                <Sparkles className="w-2.5 h-2.5 mr-0.5" /> {f.highlightCount}
              </Badge>
            )}
            {!!f.clipCount && f.clipCount > 0 && (
              <Badge variant="secondary" className="text-[11px] px-1 py-0 bg-indigo-700/30 text-indigo-200 border-indigo-700/40" title={`${f.clipCount} ${t('savedClipsTooltip')}`}>
                <Scissors className="w-2.5 h-2.5 mr-0.5" /> {f.clipCount}
              </Badge>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Link
            to={`/replay?file=${encodeURIComponent(f.name)}`}
            className={buttonVariants({ variant: 'default', size: 'xs' })}
          >
            <Play className="w-3 h-3" /> {t('btnReplay')}
          </Link>
          <a
            href={recordingFileUrl(f.name)}
            download
            className={buttonVariants({ variant: 'outline', size: 'xs' })}
          >
            <Download className="w-3 h-3" /> {t('btnDownload')}
          </a>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={t('savedMoreActions')}
                  aria-label={`${t('savedMoreActions')} ${f.name}`}
                  className="text-muted-foreground hover:text-foreground"
                />
              }
            >
              {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MoreHorizontal className="w-3.5 h-3.5" />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onToggleEdit(f)}>
                <Pencil />
                <span>{t('savedEditMeta')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onToggleProtect(f)}>
                {f.protected ? <Unlock className="text-emerald-400" /> : <Lock />}
                <span>{f.protected ? t('savedUnprotect') : t('savedProtect')}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={isExtractingAudio}
                onClick={() => onExtractAudio(f.name, 'm4a')}
              >
                <Music />
                <span>{t('savedExtractAudio')} (M4A)</span>
              </DropdownMenuItem>
              {!isAudioOnly && !/_(balanced|compact)\.mp4$/i.test(f.name) && (
                <DropdownMenuItem
                  disabled={isCompressing}
                  onClick={() => onCompress(f.name)}
                >
                  <FileArchive />
                  <span>{t('savedCompress')} (720p)</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <ConfirmButton
            onConfirm={() => onDelete(f.name)}
            confirmLabel={t('confirm')}
            cancelLabel={t('cancel')}
            title={t('savedDelete')}
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </ConfirmButton>
        </div>
      </div>
      {isEditing && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border/50 animate-in fade-in-0 slide-in-from-top-1 duration-150">
          <Input
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            placeholder={t('savedTitlePlaceholder')}
            className="h-7 text-xs flex-1 min-w-[140px]"
          />
          <Input
            value={editNotes}
            onChange={(e) => setEditNotes(e.target.value)}
            placeholder={t('savedNotesPlaceholder')}
            className="h-7 text-xs flex-1 min-w-[160px]"
          />
          <Button size="xs" onClick={() => onSaveEdit(f.name)} className="h-7 px-2">
            <Check className="w-3 h-3 mr-1" /> {t('btnSave')}
          </Button>
          <Button size="xs" variant="ghost" onClick={onCancelEdit} aria-label={t('btnCancel')} title={t('btnCancel')} className="h-7 px-2">
            <X className="w-3 h-3" />
          </Button>
        </div>
      )}
    </div>
  )
}
