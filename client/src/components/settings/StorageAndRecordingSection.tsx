import { Trash2, Database, RefreshCw, FolderOpen, RotateCcw } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SettingsField } from './SettingsField'
import { fmtBytes } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import type { SearchIndexStatus } from '@/lib/types'

interface Props {
  idPrefix: string
  loaded: boolean
  defaultRecordingsDir?: string
  recordingsDir: string
  setRecordingsDir: (v: string) => void
  isDirDirty: boolean
  onOpenBrowser: () => void
  minFreeGb: string
  setMinFreeGb: (v: string) => void
  maxRecordingsGb: string
  setMaxRecordingsGb: (v: string) => void
  retentionDays: string
  setRetentionDays: (v: string) => void
  segmentMinutes: string
  setSegmentMinutes: (v: string) => void
  cleaning: boolean
  onCleanup: () => void
  stalledTimeoutSec: string
  setStalledTimeoutSec: (v: string) => void
  defaultAudioBitrate: string
  setDefaultAudioBitrate: (v: string) => void
  autoRetryRecord: boolean
  setAutoRetryRecord: (v: boolean) => void
  autoMergeParts: boolean
  setAutoMergeParts: (v: boolean) => void
  recordFormat: 'mp4' | 'ts'
  setRecordFormat: (v: 'mp4' | 'ts') => void
  filenameTemplate: string
  setFilenameTemplate: (v: string) => void
  organizeByCreator: boolean
  setOrganizeByCreator: (v: boolean) => void
  searchIndex: SearchIndexStatus | null
  reindexing: boolean
  onReindex: () => void
}

export function StorageAndRecordingSection({
  idPrefix,
  loaded,
  defaultRecordingsDir,
  recordingsDir,
  setRecordingsDir,
  isDirDirty,
  onOpenBrowser,
  minFreeGb,
  setMinFreeGb,
  maxRecordingsGb,
  setMaxRecordingsGb,
  retentionDays,
  setRetentionDays,
  segmentMinutes,
  setSegmentMinutes,
  cleaning,
  onCleanup,
  stalledTimeoutSec,
  setStalledTimeoutSec,
  defaultAudioBitrate,
  setDefaultAudioBitrate,
  autoRetryRecord,
  setAutoRetryRecord,
  autoMergeParts,
  setAutoMergeParts,
  recordFormat,
  setRecordFormat,
  filenameTemplate,
  setFilenameTemplate,
  organizeByCreator,
  setOrganizeByCreator,
  searchIndex,
  reindexing,
  onReindex,
}: Props) {
  const { t } = useI18n()

  const audioBitrateItems = {
    copy: t('audioBitrateCopy'),
    '64k': '64 kbps',
    '96k': '96 kbps',
    '128k': '128 kbps',
    '192k': '192 kbps',
  }

  const recordFormatItems = {
    mp4: t('settingsFormatMp4'),
    ts: t('settingsFormatTs'),
  }

  return (
    <>
      {/* 2. Storage & Cleanup Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('settingsGroupStorage')}
            </div>
            <Button size="xs" variant="outline" onClick={onCleanup} disabled={cleaning} className="h-7 cursor-pointer">
              {cleaning ? <RefreshCw className="w-3 h-3 mr-1 animate-spin" /> : <Trash2 className="w-3 h-3 mr-1" />}
              {t('settingsRunCleanup')}
            </Button>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-storage-dir`} className="text-[11px] font-medium text-muted-foreground block">
              {t('settingsStorageDir')}
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                id={`${idPrefix}-storage-dir`}
                value={recordingsDir}
                onChange={(e) => setRecordingsDir(e.target.value)}
                placeholder={t('settingsStorageDirPlaceholder').replace('{path}', defaultRecordingsDir || 'recordings')}
                className="h-8 text-xs font-mono flex-1 min-w-[220px]"
              />
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={onOpenBrowser}
                disabled={!loaded}
                className="h-8 cursor-pointer shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5 mr-1" />
                {t('settingsStorageDirBrowse')}
              </Button>
              {recordingsDir.trim() !== '' && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setRecordingsDir('')}
                  className="h-8 cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3 h-3 mr-1" />
                  {t('settingsStorageDirReset')}
                </Button>
              )}
            </div>
            {isDirDirty && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {t('settingsStorageDirUnsaved')}
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">{t('settingsStorageDirHint')}</p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <SettingsField id={`${idPrefix}-min-free`} label={t('settingsMinFreeGb')}>
              <Input id={`${idPrefix}-min-free`} type="number" min={0} step={0.5} value={minFreeGb} onChange={(e) => setMinFreeGb(e.target.value)} className="h-8 text-xs tabular-nums" />
            </SettingsField>
            <SettingsField id={`${idPrefix}-max-quota`} label={t('settingsMaxQuotaGb')}>
              <Input id={`${idPrefix}-max-quota`} type="number" min={0} step={1} value={maxRecordingsGb} onChange={(e) => setMaxRecordingsGb(e.target.value)} className="h-8 text-xs tabular-nums" />
            </SettingsField>
            <SettingsField id={`${idPrefix}-retention`} label={t('settingsRetentionDays')}>
              <Input id={`${idPrefix}-retention`} type="number" min={0} step={1} value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} className="h-8 text-xs tabular-nums" />
            </SettingsField>
            <SettingsField id={`${idPrefix}-segment`} label={t('settingsSegmentMinutes')}>
              <Input id={`${idPrefix}-segment`} type="number" min={0} step={5} value={segmentMinutes} onChange={(e) => setSegmentMinutes(e.target.value)} className="h-8 text-xs tabular-nums" />
            </SettingsField>
          </div>
        </CardContent>
      </Card>

      {/* 3. Recording & File Naming Card */}
      <Card className="border-border/80">
        <CardContent className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t('settingsGroupRecording')}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <SettingsField id={`${idPrefix}-stalled`} label={t('settingsStalledSec')}>
              <Input id={`${idPrefix}-stalled`} type="number" min={0} max={600} step={5} value={stalledTimeoutSec} onChange={(e) => setStalledTimeoutSec(e.target.value)} className="h-8 text-xs tabular-nums" />
            </SettingsField>
            <SettingsField id={`${idPrefix}-audio-bitrate`} label={t('settingsDefaultAudioBitrate')}>
              <Select items={audioBitrateItems} value={defaultAudioBitrate} onValueChange={(v) => v && setDefaultAudioBitrate(v)}>
                <SelectTrigger id={`${idPrefix}-audio-bitrate`} className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="copy">{t('audioBitrateCopy')}</SelectItem>
                  <SelectItem value="64k">64 kbps</SelectItem>
                  <SelectItem value="96k">96 kbps</SelectItem>
                  <SelectItem value="128k">128 kbps</SelectItem>
                  <SelectItem value="192k">192 kbps</SelectItem>
                </SelectContent>
              </Select>
            </SettingsField>
            <div className="flex flex-col justify-end gap-1.5 pb-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={autoRetryRecord} onCheckedChange={(v) => setAutoRetryRecord(!!v)} className="w-3.5 h-3.5" />
                <span>{t('settingsRetry')}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={autoMergeParts} onCheckedChange={(v) => setAutoMergeParts(!!v)} className="w-3.5 h-3.5" />
                <span>{t('settingsAutoMerge')}</span>
              </label>
            </div>
          </div>

          <div className="grid sm:grid-cols-3 gap-3 items-start pt-0.5">
            <SettingsField id={`${idPrefix}-record-format`} label={t('settingsRecordFormat')}>
              <Select items={recordFormatItems} value={recordFormat} onValueChange={(v) => v && setRecordFormat(v as 'mp4' | 'ts')}>
                <SelectTrigger id={`${idPrefix}-record-format`} className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="mp4">{t('settingsFormatMp4')}</SelectItem>
                  <SelectItem value="ts">{t('settingsFormatTs')}</SelectItem>
                </SelectContent>
              </Select>
            </SettingsField>
            <div className="sm:col-span-2 space-y-1.5">
              <SettingsField id={`${idPrefix}-filename`} label={t('settingsFilenameTemplate')} hint={t('settingsFilenameHint')}>
                <Input
                  id={`${idPrefix}-filename`}
                  value={filenameTemplate}
                  onChange={(e) => setFilenameTemplate(e.target.value)}
                  placeholder="{username}_{date}_{time}"
                  className="h-8 text-xs font-mono"
                />
              </SettingsField>
              <label className="flex items-center gap-2 cursor-pointer pt-0.5">
                <Checkbox checked={organizeByCreator} onCheckedChange={(v) => setOrganizeByCreator(!!v)} className="w-3.5 h-3.5" />
                <span>{t('settingsOrganizeByCreator')}</span>
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 4. Search Index Card */}
      <Card className="border-border/80">
        <CardContent>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Database className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="font-medium text-foreground">{t('settingsSearchIndex')}</span>
              {searchIndex && (
                searchIndex.available ? (
                  <span className="text-muted-foreground font-mono tabular-nums">
                    {searchIndex.recordingsIndexed} rec / {searchIndex.chatMessagesIndexed.toLocaleString()} msg ({fmtBytes(searchIndex.dbBytes)})
                  </span>
                ) : (
                  <Badge variant="secondary" className="text-[11px]">N/A</Badge>
                )
              )}
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={onReindex}
              disabled={reindexing || searchIndex?.available === false}
              className="h-7 cursor-pointer"
            >
              <RefreshCw className={reindexing ? 'w-3 h-3 mr-1 animate-spin' : 'w-3 h-3 mr-1'} />
              {t('settingsReindex')}
            </Button>
          </div>
        </CardContent>
      </Card>
    </>
  )
}
