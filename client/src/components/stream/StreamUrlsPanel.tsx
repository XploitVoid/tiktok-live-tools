import { useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Copy, Check, AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { copyTextToClipboard, formatDisplayHandle } from '@/lib/utils'
import type { CheckResult } from '@/lib/types'
import { toast } from 'sonner'

function UrlRow({ label, url }: { label: string; url: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    const ok = await copyTextToClipboard(url)
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } else {
      toast.error(t('copyFailed'))
    }
  }

  return (
    <div className="flex items-center gap-2 bg-secondary rounded-lg px-2 py-1">
      <Badge variant="secondary" className="font-mono text-[11px] w-32 justify-center shrink-0">{label}</Badge>
      <Input readOnly value={url} className="flex-1 bg-transparent dark:bg-transparent rounded-none text-xs font-mono border-0 shadow-none h-7 focus-visible:ring-0" />
      <Button variant="ghost" size="icon-xs" onClick={copy} title={t('btnCopyUrl')} aria-label={`${t('btnCopyUrl')} ${label}`}>
        {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      </Button>
    </div>
  )
}

export function DirectUrlsPanel({ urlRows }: { urlRows: { label: string; url: string }[] }) {
  const { t } = useI18n()
  const [showUrls, setShowUrls] = useState(false)

  if (urlRows.length === 0) return null

  return (
    <div className="pt-1 border-t border-border/60">
      <button
        type="button"
        onClick={() => setShowUrls((v) => !v)}
        aria-expanded={showUrls}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors py-1 cursor-pointer"
      >
        {showUrls ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <span>{showUrls ? t('streamUrlsHide') : t('streamUrlsShow')}</span>
        <Badge variant="secondary" className="text-[11px] font-mono tabular-nums px-1.5 py-0">
          {urlRows.length}
        </Badge>
      </button>
      {showUrls && (
        <div className="space-y-1.5 mt-2 animate-in fade-in-0 slide-in-from-top-1 duration-150">
          {urlRows.map((row) => (
            <UrlRow key={row.label} label={row.label} url={row.url} />
          ))}
        </div>
      )}
    </div>
  )
}

export function BlockedStreams({ data }: { data: CheckResult }) {
  const { t } = useI18n()
  const isTikTok = (data.platform || 'tiktok') === 'tiktok'
  return (
    <Card className="border-amber-700/50">
      <CardContent>
        <div className="p-4 bg-amber-900/20 border border-amber-700/40 rounded-lg">
          <h2 className="font-semibold text-amber-300 mb-1 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> {t('noStreamsTitle')}
          </h2>
          <p className="text-sm text-amber-100/80">
            {t('noStreamsDesc')} <code className="bg-secondary px-1.5 rounded text-xs">{formatDisplayHandle(data.platform, data.username)}</code>
            {data.liveRoomMode && <> (mode: <code className="bg-secondary px-1.5 rounded text-xs">{data.liveRoomMode}</code>)</>}
          </p>
          <p className="text-xs text-muted-foreground mt-2">
            {isTikTok ? t('noStreamsFix') : (data.streamsBlockedReason || '')}
          </p>
        </div>
      </CardContent>
    </Card>
  )
}
