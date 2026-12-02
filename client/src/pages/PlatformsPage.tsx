import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Search,
  MessageSquare,
  Video,
  KeyRound,
  ArrowRight,
  Copy,
  Check,
  Layers,
  Sparkles,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/ui/empty-state'
import { PlatformBadge } from '@/components/PlatformBadge'
import { PlatformIcon } from '@/components/PlatformIcon'
import { PLATFORMS_CATALOG, type PlatformCatalogCategory, type PlatformCatalogItem } from '@/lib/platformsCatalog'
import { copyTextToClipboard } from '@/lib/utils'
import { useI18n } from '@/lib/i18n'
import { toast } from 'sonner'

type FilterKey = 'all' | PlatformCatalogCategory | 'chat'

export function PlatformsPage() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const stats = useMemo(() => ({
    core: PLATFORMS_CATALOG.filter((p) => p.category === 'core').length,
    native: PLATFORMS_CATALOG.filter((p) => p.category === 'native').length,
    ytdlp: PLATFORMS_CATALOG.filter((p) => p.category === 'ytdlp' && p.id !== 'ytdlp-any').length,
    chat: PLATFORMS_CATALOG.filter((p) => p.liveChat).length,
  }), [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return PLATFORMS_CATALOG.filter((item) => {
      if (filter === 'chat' && !item.liveChat) return false
      if (filter !== 'all' && filter !== 'chat' && item.category !== filter) return false
      if (!q) return true
      const haystack = [
        item.name,
        item.domain,
        item.prefix,
        item.example,
        ...(item.aliases || []),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [query, filter])

  const sections = useMemo(() => ([
    {
      key: 'core' as const,
      titleKey: 'platformsSectionCore',
      subKey: 'platformsSectionCoreSub',
      items: filtered.filter((p) => p.category === 'core'),
    },
    {
      key: 'native' as const,
      titleKey: 'platformsSectionNative',
      subKey: 'platformsSectionNativeSub',
      items: filtered.filter((p) => p.category === 'native'),
    },
    {
      key: 'ytdlp' as const,
      titleKey: 'platformsSectionGeneric',
      subKey: 'platformsSectionGenericSub',
      items: filtered.filter((p) => p.category === 'ytdlp'),
    },
  ]).filter((s) => s.items.length > 0), [filtered])

  const handleCopyPrefix = async (item: PlatformCatalogItem) => {
    const ok = await copyTextToClipboard(item.prefix)
    if (ok) {
      setCopiedId(item.id)
      toast.success(t('platformsCopied'), { description: item.prefix })
      setTimeout(() => {
        setCopiedId((cur) => (cur === item.id ? null : cur))
      }, 1500)
    } else {
      toast.error(t('copyFailed'))
    }
  }

  const handleUseInRecorder = (item: PlatformCatalogItem) => {
    navigate(`/?prefill=${encodeURIComponent(item.prefix)}`)
  }

  const filterButtons: Array<{ key: FilterKey; labelKey: string }> = [
    { key: 'all', labelKey: 'platformsFilterAll' },
    { key: 'core', labelKey: 'platformsFilterCore' },
    { key: 'native', labelKey: 'platformsFilterNative' },
    { key: 'ytdlp', labelKey: 'platformsFilterGeneric' },
    { key: 'chat', labelKey: 'platformsFilterChat' },
  ]

  return (
    <div className="space-y-5 pb-8">
      <Card className="border-border/80">
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-lg font-semibold flex items-center gap-2">
                <Layers className="w-5 h-5 text-primary" />
                <span>{t('platformsPageTitle')}</span>
              </h1>
              <p className="text-xs text-muted-foreground">
                {t('platformsPageSubtitle')}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center shrink-0">
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums">{stats.core}</div>
                <div className="text-[11px] text-muted-foreground">{t('platformsStatCore')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums">{stats.native}</div>
                <div className="text-[11px] text-muted-foreground">{t('platformsStatNative')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums">{stats.ytdlp}+</div>
                <div className="text-[11px] text-muted-foreground">{t('platformsStatGeneric')}</div>
              </div>
              <div className="rounded-lg bg-secondary/70 border border-border/70 px-3 py-1.5">
                <div className="text-sm font-semibold tabular-nums text-emerald-400">{stats.chat}</div>
                <div className="text-[11px] text-muted-foreground">{t('platformsStatChat')}</div>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('platformsSearchPlaceholder')}
                className="pl-9 h-9 text-sm bg-background/70"
                autoComplete="off"
              />
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {filterButtons.map((btn) => {
                const active = filter === btn.key
                return (
                  <Button
                    key={btn.key}
                    type="button"
                    size="xs"
                    variant={active ? 'default' : 'outline'}
                    onClick={() => setFilter(btn.key)}
                    className="h-8 px-2.5 text-xs cursor-pointer"
                  >
                    {t(btn.labelKey)}
                  </Button>
                )
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {sections.length === 0 ? (
        <EmptyState
          icon={Search}
          title={t('platformsEmptySearch')}
          action={
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setQuery('')
                setFilter('all')
              }}
            >
              {t('clearFilters')}
            </Button>
          }
        />
      ) : (
        sections.map((section) => (
          <section key={section.key} className="space-y-3">
            <div className="flex items-baseline justify-between gap-2 flex-wrap px-0.5">
              <div>
                <h2 className="text-sm font-semibold flex items-center gap-2">
                  {section.key === 'ytdlp' && <Sparkles className="w-4 h-4 text-indigo-400" />}
                  <span>{t(section.titleKey)}</span>
                  <Badge variant="secondary" className="text-[11px] px-1.5 py-0">
                    {section.items.length}
                  </Badge>
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">{t(section.subKey)}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {section.items.map((item) => (
                <Card
                  key={item.id}
                  className="border-border/80 hover:border-primary/40 transition-colors flex flex-col"
                >
                  <CardContent className="flex-1 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <PlatformIcon id={item.id} variant="tile" />
                        <div className="min-w-0">
                          <div className="font-semibold text-sm truncate">{item.name}</div>
                          <div className="text-[11px] text-muted-foreground font-mono truncate mt-0.5">
                            {item.domain}
                          </div>
                        </div>
                      </div>
                      <PlatformBadge platform={item.provider} />
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Badge variant="secondary" className="text-[11px] gap-1 font-normal">
                        <Video className="w-3 h-3 text-muted-foreground" />
                        <span>{item.formats}</span>
                      </Badge>
                      <Badge
                        variant="secondary"
                        className={
                          item.liveChat
                            ? 'text-[11px] gap-1 font-normal bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : 'text-[11px] gap-1 font-normal text-muted-foreground'
                        }
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>{item.liveChat ? t('platformsLiveChatYes') : t('platformsRecordOnly')}</span>
                      </Badge>
                    </div>

                    <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground leading-relaxed">
                      <KeyRound className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-75" />
                      <span>{t(item.authHintKey)}</span>
                    </div>

                    <div className="mt-auto pt-2 border-t border-border/60 space-y-2">
                      <div className="flex items-center justify-between gap-2 bg-secondary/70 rounded-md px-2.5 py-1.5 border border-border/50">
                        <code className="text-[11px] font-mono text-foreground/90 truncate">
                          {item.example}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyPrefix(item)}
                          title={t('platformsCopyPrefix')}
                          aria-label={`${t('platformsCopyPrefix')} ${item.prefix}`}
                          className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0 p-0.5"
                        >
                          {copiedId === item.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      {item.aliases && item.aliases.length > 0 && (
                        <div className="text-[11px] text-muted-foreground font-mono truncate">
                          Aliases: {item.aliases.join(', ')}
                        </div>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => handleUseInRecorder(item)}
                        className="w-full h-7 text-xs justify-between cursor-pointer hover:border-primary/50"
                      >
                        <span>{t('platformsUseInRecorder')}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}
