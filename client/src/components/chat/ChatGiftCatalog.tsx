import { Gift, RefreshCw, X, Search, Gem } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { safeImageUrl } from '@/lib/utils'
import type { TikTokGiftItem } from '@/lib/types'

interface Props {
  gifts: TikTokGiftItem[] | null
  filteredGifts: TikTokGiftItem[]
  giftsSource: 'catalog' | 'live' | 'unavailable' | null
  giftsRequiresBusiness: boolean
  giftsLoading: boolean
  giftsError: string | null
  giftQuery: string
  setGiftQuery: (q: string) => void
  onReload: () => void
  onClose: () => void
}

export function ChatGiftCatalog({
  gifts,
  filteredGifts,
  giftsSource,
  giftsRequiresBusiness,
  giftsLoading,
  giftsError,
  giftQuery,
  setGiftQuery,
  onReload,
  onClose,
}: Props) {
  const { t } = useI18n()

  return (
    <div className="mb-2 rounded-lg border border-border/70 bg-secondary/60 p-2.5 text-xs space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground flex items-center gap-1.5">
          <Gift className="w-3.5 h-3.5 text-primary shrink-0" />
          <span>{t('chatGiftsTitle')}</span>
          {gifts && (
            <span className="px-1.5 py-0.5 rounded-full bg-background/70 border border-border/60 text-[10px] font-mono tabular-nums text-muted-foreground">
              {filteredGifts.length}{giftQuery.trim() ? `/${gifts.length}` : ''}
            </span>
          )}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onReload}
            disabled={giftsLoading}
            className="text-muted-foreground hover:text-foreground hover:bg-accent rounded p-1 transition-colors cursor-pointer"
            aria-label={t('chatGiftsTitle')}
          >
            <RefreshCw className={giftsLoading ? 'w-3 h-3 animate-spin' : 'w-3 h-3'} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground hover:bg-accent rounded p-1 transition-colors cursor-pointer"
            aria-label={t('btnCancel')}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>
      {gifts && gifts.length > 12 && (
        <div className="relative">
          <Search className="w-3 h-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={giftQuery}
            onChange={(e) => setGiftQuery(e.target.value)}
            placeholder={t('chatGiftsSearchPlaceholder')}
            aria-label={t('chatGiftsSearchPlaceholder')}
            className="w-full h-7 pl-6 pr-2 text-xs rounded-md bg-background/70 border border-border/70 text-foreground placeholder:text-muted-foreground outline-none focus:border-primary/50"
          />
        </div>
      )}
      {giftsLoading ? (
        <p className="text-[11px] text-muted-foreground">{t('chatGiftsLoading')}</p>
      ) : giftsError ? (
        <p className="text-[11px] text-destructive">{giftsError}</p>
      ) : !gifts || gifts.length === 0 ? (
        <p className="text-[11px] text-muted-foreground bg-background/50 border border-border/50 rounded-md px-2 py-1">
          {giftsRequiresBusiness ? t('chatGiftsBusinessPlanHint') : t('chatGiftsEmpty')}
        </p>
      ) : (
        <div className="space-y-1.5">
          {giftsSource === 'live' && (
            <p className="text-[11px] text-muted-foreground bg-background/50 border border-border/50 rounded-md px-2 py-1">
              {t('chatGiftsLiveFallbackHint')}
            </p>
          )}
          {filteredGifts.length === 0 ? (
            <p className="text-[11px] text-muted-foreground py-1">{t('chatGiftsEmpty')}</p>
          ) : (
            <div className="max-h-[180px] overflow-y-auto grid grid-cols-2 gap-1.5 pr-0.5">
              {filteredGifts.map((g) => {
                const iconUrl = safeImageUrl(g.imageUrl)
                return (
                  <div
                    key={g.id}
                    className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-md bg-background/60 hover:bg-accent/70 border border-border/50 transition-colors min-w-0"
                    title={g.describe || g.name}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {iconUrl && (
                        <img src={iconUrl} alt={g.name} className="w-4 h-4 shrink-0 object-contain" loading="lazy" referrerPolicy="no-referrer" />
                      )}
                      <span className="truncate text-[11px] text-foreground/90">{g.name}</span>
                    </div>
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-mono tabular-nums text-muted-foreground shrink-0">
                      {g.diamondCount.toLocaleString()}
                      <Gem className="w-2.5 h-2.5 text-primary/80" />
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
