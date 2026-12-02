import { useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useI18n } from '@/lib/i18n'
import { PlatformIcon } from './PlatformIcon'
import {
  ALL_PLATFORMS,
  CORE_PLATFORMS,
  GENERIC_PLATFORMS,
  MORE_PLATFORMS,
  PLATFORM_LABEL_KEYS,
  cn,
  normalizePlatform,
} from '@/lib/utils'
import type { Platform } from '@/lib/types'

const BADGE_STYLES: Record<Platform, string> = {
  tiktok: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  twitch: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  youtube: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30',
  kick: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  soop: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  chzzk: 'bg-lime-500/15 text-lime-700 dark:text-lime-300 border-lime-500/30',
  bilibili: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30',
  twitcast: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  rumble: 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/30',
  '17live': 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
  younow: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
  mixch: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  rutube: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30',
  ytdlp: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
}

const ACTIVE_SWITCH_STYLES: Record<Platform, string> = {
  tiktok: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35 hover:bg-rose-500/20',
  twitch: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/35 hover:bg-purple-500/20',
  youtube: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/35 hover:bg-red-500/20',
  kick: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/20',
  soop: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35 hover:bg-sky-500/20',
  chzzk: 'bg-lime-500/15 text-lime-700 dark:text-lime-300 border-lime-500/35 hover:bg-lime-500/20',
  bilibili: 'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/35 hover:bg-pink-500/20',
  twitcast: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35 hover:bg-blue-500/20',
  rumble: 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/35 hover:bg-green-500/20',
  '17live': 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35 hover:bg-orange-500/20',
  younow: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/35 hover:bg-teal-500/20',
  mixch: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35 hover:bg-amber-500/20',
  rutube: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35 hover:bg-cyan-500/20',
  ytdlp: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35 hover:bg-indigo-500/20',
}

export function PlatformBadge({
  platform = 'tiktok',
  className,
}: {
  platform?: Platform
  className?: string
}) {
  const { t } = useI18n()
  const plat = normalizePlatform(platform)
  return (
    <Badge
      variant="secondary"
      className={cn('text-[11px] px-1.5 py-0 font-medium gap-1 shrink-0', BADGE_STYLES[plat], className)}
    >
      <PlatformIcon id={plat} variant="glyph" className="w-3 h-3" />
      <span>{t(PLATFORM_LABEL_KEYS[plat])}</span>
    </Badge>
  )
}

export function PlatformSwitch({
  value,
  onChange,
  size = 'md',
}: {
  value: Platform
  onChange: (platform: Platform) => void
  size?: 'sm' | 'md'
}) {
  const { t } = useI18n()
  const active = normalizePlatform(value)

  const items = useMemo(() => {
    const map: Record<string, string> = {}
    for (const p of ALL_PLATFORMS) {
      map[p] = t(PLATFORM_LABEL_KEYS[p])
    }
    return map
  }, [t])

  return (
    <Select
      items={items}
      value={active}
      onValueChange={(v) => {
        if (v) onChange(normalizePlatform(v))
      }}
    >
      <SelectTrigger
        size={size === 'sm' ? 'sm' : 'default'}
        aria-label="Platform"
        className={cn(
          'font-medium cursor-pointer transition-colors shrink-0',
          size === 'sm' ? 'h-8 min-w-[122px] text-xs data-[size=sm]:h-8' : 'h-10 min-w-[138px] text-xs data-[size=default]:h-10',
          ACTIVE_SWITCH_STYLES[active],
        )}
      >
        <PlatformIcon id={active} variant="glyph" className="w-3.5 h-3.5" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="w-[310px] sm:w-[330px] max-w-[calc(100vw-2rem)] p-1.5"
      >
        <SelectGroup className="p-0.5">
          <SelectLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            {t('platformGroupCore')}
          </SelectLabel>
          <div className="grid grid-cols-2 gap-0.5">
            {CORE_PLATFORMS.map((p) => (
              <SelectItem key={p} value={p} className="text-xs py-1.5 pl-2 pr-7 cursor-pointer">
                <PlatformIcon id={p} variant="glyph" colored className="w-3.5 h-3.5" />
                <span>{t(PLATFORM_LABEL_KEYS[p])}</span>
              </SelectItem>
            ))}
          </div>
        </SelectGroup>
        <SelectSeparator className="my-1.5" />
        <SelectGroup className="p-0.5">
          <SelectLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            {t('platformGroupMore')}
          </SelectLabel>
          <div className="grid grid-cols-2 gap-0.5">
            {MORE_PLATFORMS.map((p) => (
              <SelectItem key={p} value={p} className="text-xs py-1.5 pl-2 pr-7 cursor-pointer">
                <PlatformIcon id={p} variant="glyph" colored className="w-3.5 h-3.5" />
                <span>{t(PLATFORM_LABEL_KEYS[p])}</span>
              </SelectItem>
            ))}
          </div>
        </SelectGroup>
        <SelectSeparator className="my-1.5" />
        <SelectGroup className="p-0.5">
          <SelectLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            {t('platformGroupGeneric')}
          </SelectLabel>
          <div className="grid grid-cols-1 gap-0.5">
            {GENERIC_PLATFORMS.map((p) => (
              <SelectItem key={p} value={p} className="text-xs py-1.5 pl-2 pr-7 cursor-pointer">
                <PlatformIcon id={p} variant="glyph" colored className="w-3.5 h-3.5" />
                <span>{t(PLATFORM_LABEL_KEYS[p])}</span>
              </SelectItem>
            ))}
          </div>
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
