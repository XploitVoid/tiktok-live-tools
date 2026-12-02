import { useState, useEffect, useCallback, useId } from 'react'
import {
  Folder,
  FolderPlus,
  HardDrive,
  ArrowUp,
  X,
  RefreshCw,
  AlertTriangle,
  Check,
  ChevronRight,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { browseStorage, createStorageFolder } from '@/lib/api'
import { fmtBytes } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import type { StorageBrowseResult } from '@/lib/types'
import { toast } from 'sonner'

interface FolderBrowserModalProps {
  initialPath?: string
  onClose: () => void
  onSelect: (selectedPath: string) => void
}

export function FolderBrowserModal({ initialPath, onClose, onSelect }: FolderBrowserModalProps) {
  const { t } = useI18n()
  const titleId = useId()
  const [data, setData] = useState<StorageBrowseResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const [creating, setCreating] = useState(false)

  const loadDir = useCallback(async (dirPath?: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await browseStorage(dirPath)
      setData(res)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await browseStorage(initialPath || undefined)
        if (!cancelled) {
          setData(res)
          setError(null)
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [initialPath])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = newFolderName.trim()
    if (!trimmed || !data?.currentPath || creating) return
    setCreating(true)
    setError(null)
    try {
      const res = await createStorageFolder(data.currentPath, trimmed)
      setNewFolderName('')
      toast.success(t('storageBrowserCreated'), { description: res.path })
      await loadDir(res.path)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const isDriveActive = (drivePath: string) => {
    if (!data?.currentPath) return false
    const cur = data.platform === 'win32' ? data.currentPath.toLowerCase() : data.currentPath
    const drv = data.platform === 'win32' ? drivePath.toLowerCase() : drivePath
    if (drv === '/') return cur === '/'
    return cur === drv || cur.startsWith(drv.endsWith('\\') || drv.endsWith('/') ? drv : `${drv}/`)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <Card className="w-full max-w-2xl border-border shadow-xl bg-card">
        <CardContent className="space-y-3 text-xs">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
            <div className="flex items-center gap-2 min-w-0">
              <Folder className="w-4 h-4 text-primary shrink-0" />
              <h2 id={titleId} className="text-sm font-semibold truncate">{t('storageBrowserTitle')}</h2>
            </div>
            <Button size="icon-xs" variant="ghost" onClick={onClose} aria-label="Close" className="cursor-pointer shrink-0">
              <X className="w-4 h-4" />
            </Button>
          </div>

          {/* Drives bar */}
          {data && data.drives.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">{t('storageBrowserDrives')}</div>
              <div className="flex flex-wrap gap-1.5">
                {data.drives.map((d) => {
                  const active = isDriveActive(d.path)
                  return (
                    <Button
                      key={d.path}
                      type="button"
                      size="xs"
                      variant={active ? 'default' : 'outline'}
                      onClick={() => void loadDir(d.path)}
                      disabled={loading}
                      className="h-7 cursor-pointer font-mono tabular-nums gap-1.5"
                    >
                      <HardDrive className="w-3 h-3 shrink-0" />
                      <span>{d.label}</span>
                      {d.freeBytes != null && (
                        <span className={active ? 'opacity-85 text-[10px]' : 'text-muted-foreground text-[10px]'}>
                          · {t('settingsFreeLabel')} {fmtBytes(d.freeBytes)}
                        </span>
                      )}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Current path & Up button */}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => data?.parentPath && void loadDir(data.parentPath)}
              disabled={loading || !data?.parentPath}
              className="h-8 shrink-0 cursor-pointer"
              title={t('storageBrowserUp')}
            >
              <ArrowUp className="w-3.5 h-3.5 mr-1" />
              {t('storageBrowserUp')}
            </Button>
            <div
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md border border-border bg-muted/40 flex items-center font-mono text-xs truncate"
              title={data?.currentPath || ''}
            >
              {data?.currentPath || (loading ? t('storageBrowserLoading') : '')}
            </div>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              onClick={() => void loadDir(data?.currentPath)}
              disabled={loading}
              className="h-8 w-8 shrink-0 cursor-pointer"
              aria-label="Refresh"
            >
              <RefreshCw className={loading ? 'w-3.5 h-3.5 animate-spin' : 'w-3.5 h-3.5'} />
            </Button>
          </div>

          {/* Error banner */}
          {error && (
            <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{error}</span>
            </div>
          )}

          {/* Subfolders list */}
          <div className="border border-border/80 rounded-md bg-background/50 h-60 overflow-y-auto divide-y divide-border/40">
            {loading && !data ? (
              <div className="h-full flex items-center justify-center text-muted-foreground gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>{t('storageBrowserLoading')}</span>
              </div>
            ) : data && data.directories.length === 0 ? (
              <div className="h-full flex items-center justify-center text-muted-foreground">
                {t('storageBrowserEmpty')}
              </div>
            ) : (
              data?.directories.map((dir) => (
                <button
                  key={dir.path}
                  type="button"
                  onClick={() => void loadDir(dir.path)}
                  disabled={loading}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-accent/60 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Folder className="w-3.5 h-3.5 text-amber-500/90 shrink-0" />
                    <span className="truncate font-medium">{dir.name}</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                </button>
              ))
            )}
          </div>

          {/* Create new subfolder */}
          <form onSubmit={handleCreateFolder} className="flex items-center gap-1.5">
            <Input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t('storageBrowserNewFolderPlaceholder')}
              aria-label={t('storageBrowserNewFolder')}
              disabled={creating || !data?.currentPath}
              className="h-8 text-xs flex-1"
            />
            <Button
              type="submit"
              size="xs"
              variant="outline"
              disabled={creating || !newFolderName.trim() || !data?.currentPath}
              className="h-8 cursor-pointer shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5 mr-1" />
              {t('storageBrowserCreate')}
            </Button>
          </form>

          {/* Selection warning if drive root or blocked path */}
          {data && !data.canSelectCurrent && (
            <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{data.selectBlockedReason || t('storageBrowserRootBlocked')}</span>
            </div>
          )}

          {/* Footer actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
            <Button type="button" size="xs" variant="outline" onClick={onClose} className="h-8 cursor-pointer">
              {t('btnCancel')}
            </Button>
            <Button
              type="button"
              size="xs"
              onClick={() => data?.currentPath && onSelect(data.currentPath)}
              disabled={!data?.currentPath || !data.canSelectCurrent || loading}
              className="h-8 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5 mr-1" />
              {t('storageBrowserSelect')}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
