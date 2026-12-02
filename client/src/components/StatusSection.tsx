import { useState } from 'react'
import { Users, Radio, CircleOff, Tv, EyeOff, UserCheck, User, Film, Clock } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { safeImageUrl, formatDisplayHandle } from '@/lib/utils'
import { fmtTimeSec } from '@/lib/format'
import { useI18n } from '@/lib/i18n'
import { PlatformBadge } from '@/components/PlatformBadge'
import type { CheckResult } from '@/lib/types'

interface Props {
  data: CheckResult
}

export function StatusSection({ data }: Props) {
  const { t } = useI18n()
  const owner = data.owner || {}
  const coverUrl = safeImageUrl(data.coverUrl)
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null)
  const showCover = !!coverUrl && failedCoverUrl !== coverUrl

  return (
    <Card className="border-border/80">
      <CardContent>
        <div className="flex items-center gap-4 flex-wrap sm:flex-nowrap">
          {showCover ? (
            <img
              src={coverUrl}
              referrerPolicy="no-referrer"
              width={80}
              height={80}
              decoding="async"
              onError={() => setFailedCoverUrl(coverUrl)}
              className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg object-cover border border-border/70 shrink-0"
              alt=""
            />
          ) : (
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg bg-secondary/70 border border-border/70 flex items-center justify-center text-muted-foreground shrink-0">
              <Tv className="w-6 h-6" />
            </div>
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap mb-1.5">
              {data.live ? (
                data.isVod ? (
                  <Badge className="bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/30 font-semibold px-2 py-0.5 text-[11px] gap-1.5">
                    <Film className="w-3 h-3" />
                    <span>{t('vodBadge')}</span>
                  </Badge>
                ) : (
                  <Badge className="bg-primary text-primary-foreground font-semibold px-2 py-0.5 text-[11px] gap-1.5">
                    <Radio className="w-3 h-3" />
                    <span>{t('liveBadge')}</span>
                  </Badge>
                )
              ) : (
                <Badge variant="secondary" className="text-muted-foreground font-medium px-2 py-0.5 text-[11px] gap-1.5">
                  <CircleOff className="w-3 h-3" />
                  <span>{t('offline')}</span>
                </Badge>
              )}

              <PlatformBadge platform={data.platform || 'tiktok'} />

              {(data.stealth !== undefined || data.authenticated !== undefined) && (
                data.stealth ? (
                  <Badge
                    variant="secondary"
                    className="text-[11px] px-1.5 py-0 font-medium shrink-0 gap-1 bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                  >
                    <EyeOff className="w-3 h-3" />
                    <span>{t('statusStealthBadge')}</span>
                  </Badge>
                ) : data.authenticated ? (
                  <Badge
                    variant="secondary"
                    className="text-[11px] px-1.5 py-0 font-medium shrink-0 gap-1 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  >
                    <UserCheck className="w-3 h-3" />
                    <span>{t('statusAuthBadge')}</span>
                  </Badge>
                ) : (
                  <Badge
                    variant="secondary"
                    className="text-[11px] px-1.5 py-0 font-medium shrink-0 gap-1 text-muted-foreground"
                  >
                    <User className="w-3 h-3" />
                    <span>{t('statusAnonBadge')}</span>
                  </Badge>
                )
              )}

              {data.live && data.liveRoomMode && !/^\d+$/.test(data.liveRoomMode) && (
                <Badge variant="outline" className="text-[11px] px-1.5 py-0 text-muted-foreground">
                  {data.liveRoomMode}
                </Badge>
              )}

              <span className="font-semibold text-base truncate">
                {owner.nickname || data.username}
              </span>
              <span className="text-muted-foreground text-xs font-mono">
                {formatDisplayHandle(data.platform, data.username)}
              </span>
            </div>

            <div className="text-sm text-muted-foreground line-clamp-2">
              {data.title || (data.live ? t('noTitle') : t('offline'))}
            </div>

            {data.live && (data.viewerCount != null || data.durationSec != null) && (
              <div className="flex items-center gap-3 flex-wrap text-xs text-muted-foreground mt-1.5 tabular-nums">
                {data.viewerCount != null && (
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    <span>{Number(data.viewerCount).toLocaleString()} {t('viewersLabel')}</span>
                  </span>
                )}
                {data.durationSec != null && data.durationSec > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{t('durationLabel')}: {fmtTimeSec(data.durationSec)}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

export function StatusSkeleton() {
  return (
    <Card className="border-border/80">
      <CardContent>
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg bg-secondary/80 animate-pulse shrink-0" />
          <div className="flex-1 space-y-2.5">
            <div className="h-5 w-48 rounded bg-secondary/80 animate-pulse" />
            <div className="h-4 w-72 max-w-full rounded bg-secondary/80 animate-pulse" />
            <div className="h-3 w-24 rounded bg-secondary/80 animate-pulse" />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
