import { cn } from '@/lib/utils'

const BRAND_TILE_STYLES: Record<string, string> = {
  tiktok: 'bg-rose-500/15 border-rose-500/35 text-rose-500 dark:text-rose-400',
  twitch: 'bg-purple-500/15 border-purple-500/35 text-purple-600 dark:text-purple-400',
  youtube: 'bg-red-500/15 border-red-500/35 text-red-600 dark:text-red-400',
  kick: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-400',
  soop: 'bg-sky-500/15 border-sky-500/35 text-sky-600 dark:text-sky-400',
  chzzk: 'bg-lime-500/15 border-lime-500/35 text-lime-600 dark:text-lime-400',
  bilibili: 'bg-pink-500/15 border-pink-500/35 text-pink-600 dark:text-pink-400',
  twitcast: 'bg-blue-500/15 border-blue-500/35 text-blue-600 dark:text-blue-400',
  rumble: 'bg-green-500/15 border-green-500/35 text-green-600 dark:text-green-400',
  '17live': 'bg-orange-500/15 border-orange-500/35 text-orange-600 dark:text-orange-400',
  younow: 'bg-teal-500/15 border-teal-500/35 text-teal-600 dark:text-teal-400',
  mixch: 'bg-amber-500/15 border-amber-500/35 text-amber-600 dark:text-amber-400',
  rutube: 'bg-cyan-500/15 border-cyan-500/35 text-cyan-600 dark:text-cyan-400',
  x: 'bg-zinc-500/15 border-zinc-400/35 text-zinc-700 dark:text-zinc-200',
  douyin: 'bg-cyan-500/15 border-rose-500/35 text-cyan-500 dark:text-cyan-300',
  douyu: 'bg-orange-500/15 border-orange-500/35 text-orange-600 dark:text-orange-400',
  huya: 'bg-amber-500/15 border-amber-500/35 text-amber-600 dark:text-amber-400',
  kwai: 'bg-orange-600/15 border-orange-500/35 text-orange-600 dark:text-orange-400',
  pandatv: 'bg-slate-500/15 border-slate-400/35 text-slate-700 dark:text-slate-200',
  flextv: 'bg-violet-500/15 border-violet-500/35 text-violet-600 dark:text-violet-400',
  popkon: 'bg-fuchsia-500/15 border-fuchsia-500/35 text-fuchsia-600 dark:text-fuchsia-400',
  rplay: 'bg-rose-500/15 border-rose-500/35 text-rose-600 dark:text-rose-400',
  ytdlp: 'bg-indigo-500/15 border-indigo-500/35 text-indigo-600 dark:text-indigo-400',
  'ytdlp-any': 'bg-indigo-500/15 border-indigo-500/35 text-indigo-600 dark:text-indigo-400',
}

const BRAND_TEXT_STYLES: Record<string, string> = {
  tiktok: 'text-rose-500',
  twitch: 'text-purple-500',
  youtube: 'text-red-500',
  kick: 'text-emerald-500',
  soop: 'text-sky-500',
  chzzk: 'text-lime-500',
  bilibili: 'text-pink-500',
  twitcast: 'text-blue-500',
  rumble: 'text-green-500',
  '17live': 'text-orange-500',
  younow: 'text-teal-500',
  mixch: 'text-amber-500',
  rutube: 'text-cyan-500',
  x: 'text-zinc-400',
  douyin: 'text-cyan-400',
  douyu: 'text-orange-500',
  huya: 'text-amber-500',
  kwai: 'text-orange-500',
  pandatv: 'text-slate-300',
  flextv: 'text-violet-500',
  popkon: 'text-fuchsia-500',
  rplay: 'text-rose-500',
  ytdlp: 'text-indigo-500',
  'ytdlp-any': 'text-indigo-500',
}

function renderBrandSvg(id: string, svgClass: string) {
  switch (id) {
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M16.75 5.6A4.75 4.75 0 0 0 20 7.2v3.15a7.8 7.8 0 0 1-3.25-.92v5.45a5.88 5.88 0 1 1-5.05-5.82v3.26a2.7 2.7 0 1 0 1.9 2.57V2.5h3.15a4.7 4.7 0 0 0 0 3.1Z" />
        </svg>
      )
    case 'twitch':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M4.2 3 2.5 7.2v12.3h4.8V22l2.6-2.5h3.9l5.7-5.7V3H4.2Zm13.4 9.9-2.8 2.8h-4.5l-2.4 2.4v-2.4H4.7V5.1h12.9v7.8Zm-3.6-4.7h-1.9v4.7H14V8.2Zm-4.2 0H7.9v4.7h1.9V8.2Z" />
        </svg>
      )
    case 'youtube':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M21.6 7.4a2.8 2.8 0 0 0-2-2C17.8 4.9 12 4.9 12 4.9s-5.8 0-7.6.5a2.8 2.8 0 0 0-2 2C1.9 9.2 1.9 12 1.9 12s0 2.8.5 4.6a2.8 2.8 0 0 0 2 2c1.8.5 7.6.5 7.6.5s5.8 0 7.6-.5a2.8 2.8 0 0 0 2-2c.5-1.8.5-4.6.5-4.6s0-2.8-.5-4.6ZM10 15.1V8.9l5.3 3.1L10 15.1Z" />
        </svg>
      )
    case 'kick':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M4 3h5.2v6.1L14.5 3H20l-6.1 6.8L20.3 21h-5.6l-4.9-7.1L9.2 15v6H4V3Z" />
        </svg>
      )
    case 'soop':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="M16.8 6.8c-1.8-1.4-4.7-1.6-7.2-.3-2.9 1.5-4.1 4.6-2.7 7 .9 1.5 2.7 2.2 4.9 2.3l2.1.1c2.1.1 3.7.8 4.3 2 1 1.9-.3 4.2-2.9 5-2.6.8-5.6.3-7.4-1.3" />
          <circle cx="18.2" cy="5.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'chzzk':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M14.3 2 5 13.4h6.1L9.7 22 19 10.6h-6.1L14.3 2Z" />
        </svg>
      )
    case 'bilibili':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="m7.5 3.5 3 3m6-3-3 3" />
          <rect x="3" y="6.5" width="18" height="13.5" rx="3.2" />
          <path d="M8.5 11.5v2.3m7-2.3v2.3" strokeWidth="2.3" />
        </svg>
      )
    case 'twitcast':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="M5 17.5a9.5 9.5 0 0 1 14-12" />
          <path d="M8.5 17.5a6 6 0 0 1 9-7.5" />
          <circle cx="13.5" cy="14.5" r="2.2" fill="currentColor" stroke="none" />
          <path d="m14.5 13 3.2-2.8" />
        </svg>
      )
    case 'rumble':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path fillRule="evenodd" clipRule="evenodd" d="M12 2.5C6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5 9.5-4.3 9.5-9.5S17.2 2.5 12 2.5Zm-1.8 5.8c-.7-.4-1.5.1-1.5.9v5.6c0 .8.8 1.3 1.5.9l5.1-2.8c.7-.4.7-1.4 0-1.8l-5.1-2.8Z" />
        </svg>
      )
    case '17live':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="M5.5 7.5 8 5.5v13" />
          <path d="M12.2 5.5h6.8l-4.2 13" />
        </svg>
      )
    case 'younow':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className={svgClass}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4.5" opacity="0.65" />
          <path d="M10.8 9.7v4.6l3.8-2.3-3.8-2.3Z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'mixch':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M3.5 19V5h3.3L12 12.6 17.2 5h3.3v14h-3.1v-8.2L12.7 17h-1.4L6.6 10.8V19H3.5Z" />
        </svg>
      )
    case 'rutube':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path fillRule="evenodd" clipRule="evenodd" d="M5 4.5h8.2a4.8 4.8 0 0 1 1.6 9.3L18.5 19.5h-3.6l-3.2-5.2H8.2v5.2H5V4.5Zm3.2 2.8v4.2h4.7a2.1 2.1 0 1 0 0-4.2H8.2Z" />
          <circle cx="19" cy="6" r="2" />
        </svg>
      )
    case 'x':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M18.2 3h3l-6.6 7.5L22.3 21h-6l-4.7-6.2L6.2 21h-3l7-8.1L2.7 3h6.2l4.2 5.6L18.2 3Zm-1 16.2h1.7L7.9 4.7H6.1l11.1 14.5Z" />
        </svg>
      )
    case 'douyin':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M16.5 5.4A4.5 4.5 0 0 0 19.8 7v3a7.2 7.2 0 0 1-3.3-.9v5.3a5.6 5.6 0 1 1-4.8-5.5v3.1a2.5 2.5 0 1 0 1.8 2.4V2.5h3v2.9Z" />
        </svg>
      )
    case 'douyu':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M19.5 12c0 4.3-3.6 7.5-8.1 7.5-2.7 0-5.1-1.1-6.7-2.9L2.5 18l1.2-3.4A6.9 6.9 0 0 1 3.3 12c0-4.3 3.6-7.5 8.1-7.5 4.5 0 8.1 3.2 8.1 7.5Zm-9.5-3v6l5-3-5-3Z" />
        </svg>
      )
    case 'huya':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="M5 9 4 4l4.5 2.2A9 9 0 0 1 12 5.5c1.2 0 2.4.2 3.5.7L20 4l-1 5c.6 1 .9 2.2.9 3.4 0 4.3-3.5 7.6-7.9 7.6s-7.9-3.3-7.9-7.6c0-1.2.3-2.4.9-3.4Z" />
          <path d="M9 12.2h1.5m3 0H15M10.5 15.8h3" strokeWidth="2.2" />
        </svg>
      )
    case 'kwai':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <circle cx="8" cy="7.5" r="2.6" />
          <circle cx="15.2" cy="7.5" r="2.6" />
          <rect x="4" y="10.5" width="13.5" height="9" rx="2.3" />
          <path d="m17.5 13.3 3.5-1.8v6.8l-3.5-1.8" />
        </svg>
      )
    case 'pandatv':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <circle cx="6.2" cy="6.2" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="17.8" cy="6.2" r="2.2" fill="currentColor" stroke="none" />
          <circle cx="12" cy="13.2" r="7.2" />
          <ellipse cx="9.2" cy="12" rx="1.5" ry="1.8" fill="currentColor" stroke="none" />
          <ellipse cx="14.8" cy="12" rx="1.5" ry="1.8" fill="currentColor" stroke="none" />
          <path d="M11.2 15.2h1.6l-.8 1-.8-1Z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'flextv':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path d="M6.5 4h12l-1.2 3.3H9.7l-.9 3h6.8l-1.2 3.2H7.7L5.6 20H2.3L6.5 4Z" />
          <path d="M18.2 11.5 15 16.2h2.7l-1 4.3 4.8-5.5h-2.8l-.5-3.5Z" />
        </svg>
      )
    case 'popkon':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <path d="M6.5 10.5 8 20h8l1.5-9.5h-11Z" />
          <path d="M8 10.2a2.5 2.5 0 0 1 1.6-4.4 2.7 2.7 0 0 1 4.8 0A2.5 2.5 0 0 1 16 10.2" />
          <path d="M10.5 14v3.5m3-3.5v3.5" />
        </svg>
      )
    case 'rplay':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={svgClass}>
          <path fillRule="evenodd" clipRule="evenodd" d="M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4Zm-2.5 5.4h3.2a2.9 2.9 0 0 1 1 5.6l1.8 2.8h-2.5l-1.5-2.4H11v2.4H9.5V8.2Zm1.5 1.8v2.4h1.6a1.2 1.2 0 1 0 0-2.4H11Z" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={svgClass}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.6 12h16.8M12 3.5a13 13 0 0 1 0 17M12 3.5a13 13 0 0 0 0 17" />
        </svg>
      )
  }
}

export function PlatformIcon({
  id,
  variant = 'glyph',
  colored = false,
  className,
}: {
  id: string
  variant?: 'glyph' | 'tile'
  colored?: boolean
  className?: string
}) {
  if (variant === 'tile') {
    const tileStyle = BRAND_TILE_STYLES[id] || BRAND_TILE_STYLES.ytdlp
    return (
      <div
        className={cn(
          'w-9 h-9 rounded-lg border flex items-center justify-center shrink-0',
          tileStyle,
          className,
        )}
      >
        {renderBrandSvg(id, 'w-5 h-5')}
      </div>
    )
  }

  return renderBrandSvg(
    id,
    cn('w-3.5 h-3.5 shrink-0', colored && (BRAND_TEXT_STYLES[id] || BRAND_TEXT_STYLES.ytdlp), className),
  )
}
