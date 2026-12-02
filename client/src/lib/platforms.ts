import type { Platform } from './types'

export const CORE_PLATFORMS: Platform[] = ['tiktok', 'twitch', 'youtube', 'kick', 'soop']
export const MORE_PLATFORMS: Platform[] = ['chzzk', 'bilibili', 'twitcast', 'rumble', '17live', 'younow', 'mixch', 'rutube']
export const GENERIC_PLATFORMS: Platform[] = ['ytdlp']
export const ALL_PLATFORMS: Platform[] = [...CORE_PLATFORMS, ...MORE_PLATFORMS, ...GENERIC_PLATFORMS]

export const PLATFORM_LABEL_KEYS = {
  tiktok: 'platformTikTok',
  twitch: 'platformTwitch',
  youtube: 'platformYouTube',
  kick: 'platformKick',
  soop: 'platformSoop',
  chzzk: 'platformChzzk',
  bilibili: 'platformBilibili',
  twitcast: 'platformTwitcast',
  rumble: 'platformRumble',
  '17live': 'platform17Live',
  younow: 'platformYouNow',
  mixch: 'platformMixch',
  rutube: 'platformRutube',
  ytdlp: 'platformYtDlp',
} as const satisfies Record<Platform, string>

const ALIAS_TO_PLATFORM: Record<string, Platform> = {
  tiktok: 'tiktok',
  twitch: 'twitch',
  youtube: 'youtube',
  yt: 'youtube',
  kick: 'kick',
  soop: 'soop',
  sooplive: 'soop',
  afreeca: 'soop',
  afreecatv: 'soop',
  chzzk: 'chzzk',
  czk: 'chzzk',
  bilibili: 'bilibili',
  bili: 'bilibili',
  twitcast: 'twitcast',
  twitcasting: 'twitcast',
  rumble: 'rumble',
  '17live': '17live',
  live17: '17live',
  '17': '17live',
  '17app': '17live',
  younow: 'younow',
  mixch: 'mixch',
  mixchannel: 'mixch',
  mikucha: 'mixch',
  rutube: 'rutube',
  ytdlp: 'ytdlp',
  generic: 'ytdlp',
  streamlink: 'ytdlp',
  x: 'ytdlp',
  twitter: 'ytdlp',
  douyin: 'ytdlp',
  douyu: 'ytdlp',
  huya: 'ytdlp',
  kwai: 'ytdlp',
  kuaishou: 'ytdlp',
  pandatv: 'ytdlp',
  pandalive: 'ytdlp',
  flextv: 'ytdlp',
  popkon: 'ytdlp',
  popkontv: 'ytdlp',
  rplay: 'ytdlp',
}

export function normalizePlatform(raw?: unknown, fallback: Platform = 'tiktok'): Platform {
  if (typeof raw !== 'string') return fallback
  const p = raw.trim().toLowerCase()
  return ALIAS_TO_PLATFORM[p] ?? fallback
}

/**
 * Normalize a username or pasted TikTok live URL (e.g. "user/live" or
 * "https://www.tiktok.com/@user/live") into a clean username.
 */
export function cleanUsernameInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:www\.|m\.)?tiktok\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const host = url.hostname.toLowerCase()
      if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
        const m = url.pathname.match(/^\/@?([^/]+)/)
        s = m ? m[1] : ''
      }
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/\/live(?:[/?#].*)?$/i, '')
  }
  return s.replace(/^@/, '').trim()
}

function cleanSimplePathSlug(raw: string, hostPattern: RegExp, lowercase = true): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || hostPattern.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const m = url.pathname.match(/^\/([^/]+)/)
      s = m ? m[1] : ''
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/[/?#].*$/, '')
  }
  const out = s.replace(/^@/, '').trim()
  return lowercase ? out.toLowerCase() : out
}

const cleanKickSlug = (raw: string) => cleanSimplePathSlug(raw, /^(?:www\.|m\.)?kick\.com\//i)
const cleanTwitchLogin = (raw: string) => cleanSimplePathSlug(raw, /^(?:www\.|m\.)?twitch\.tv\//i)
const cleanTwitcastInput = (raw: string) => cleanSimplePathSlug(raw, /^(?:[a-z0-9-]+\.)*(?:twitcasting\.tv|twitcasting\.jp)\//i)
const cleanYouNowInput = (raw: string) => cleanSimplePathSlug(raw, /^(?:[a-z0-9-]+\.)*younow\.com\//i)

function cleanYouTubeInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:www\.|m\.|music\.|gaming\.)?(?:youtube\.com|youtu\.be)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const host = url.hostname.toLowerCase()
      if (host === 'youtu.be') {
        const seg = url.pathname.replace(/^\/+/, '').split('/')[0] || ''
        return /^[A-Za-z0-9_-]{11}$/.test(seg) ? `v_${seg}` : ''
      }
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      const first = parts[0] || ''
      if (first === 'watch') {
        const vid = url.searchParams.get('v') || ''
        return /^[A-Za-z0-9_-]{11}$/.test(vid) ? `v_${vid}` : ''
      }
      if ((first === 'live' || first === 'embed' || first === 'shorts') && /^[A-Za-z0-9_-]{11}$/.test(parts[1] || '')) {
        return `v_${parts[1]}`
      }
      if (first === 'channel' && /^UC[A-Za-z0-9_-]{22}$/.test(parts[1] || '')) {
        return parts[1]
      }
      s = (first === 'c' || first === 'user') && parts[1] ? parts[1] : first
    } catch {
      // fall through
    }
  }
  s = s.replace(/\/(?:live|streams|featured|videos|about)(?:[/?#].*)?$/i, '').replace(/[?#].*$/, '').trim()
  if (/^v_[A-Za-z0-9_-]{11}$/.test(s) || /^UC[A-Za-z0-9_-]{22}$/.test(s)) {
    return s
  }
  return s.replace(/^@/, '').trim().toLowerCase()
}

function cleanSoopInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:www\.|m\.|play\.|ch\.|bj\.)?(?:sooplive\.co\.kr|sooplive\.com|afreecatv\.com|afreeca\.tv)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const host = url.hostname.toLowerCase()
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      if (host === 'sooplive.co.kr' || host.endsWith('.sooplive.co.kr') || host === 'afreecatv.com' || host.endsWith('.afreecatv.com') || host === 'afreeca.tv' || host.endsWith('.afreeca.tv')) {
        const seg = parts.find((p) => !/^(?:station|catch|live|player)$/i.test(p)) || ''
        const id = seg.replace(/^@/, '').replace(/^kr_/i, '').trim().toLowerCase()
        return id ? `kr_${id}` : ''
      }
      if (host === 'sooplive.com' || host.endsWith('.sooplive.com')) {
        const seg = parts[0] || ''
        return seg.replace(/^@/, '').trim().toLowerCase()
      }
    } catch {
      // fall through
    }
  }
  s = s.replace(/[?#].*$/, '').replace(/^@/, '').trim()
  if (/^kr_/i.test(s)) {
    const id = s.slice(3).replace(/[/?#].*$/, '').trim().toLowerCase()
    return id ? `kr_${id}` : ''
  }
  return s.replace(/[/?#].*$/, '').trim().toLowerCase()
}

function cleanChzzkInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*chzzk\.naver\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      s = parts[0]?.toLowerCase() === 'live' && parts[1] ? parts[1] : (parts[0] || '')
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/[/?#].*$/, '')
  }
  return s.replace(/^@/, '').trim().toLowerCase()
}

function cleanBilibiliInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*bilibili\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      const firstPart = (parts[0] || '').toLowerCase()
      s = (firstPart === 'blanc' || firstPart === 'h5') && parts[1] ? parts[1] : (parts[0] || '')
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/[/?#].*$/, '')
  }
  return s.replace(/^@/, '').trim()
}

function cleanRumbleInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*rumble\.com\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      const first = (parts[0] || '').toLowerCase()
      if (first === 'c' && parts[1]) {
        s = parts[1]
      } else if (first === 'user' && parts[1]) {
        return `u_${parts[1].replace(/^@/, '').toLowerCase()}`
      } else if (first === 'embed' && /^v[A-Za-z0-9]{4,16}$/.test(parts[1] || '')) {
        return `v_${parts[1]}`
      } else if (parts[0]) {
        const vidM = parts[0].match(/^(v[A-Za-z0-9]{4,16})(?:-|\.html$)/)
        if (vidM) return `v_${vidM[1]}`
        if (/^v(?=[A-Za-z0-9]{4,10}$)(?=.*\d)[A-Za-z0-9]+$/.test(parts[0])) return `v_${parts[0]}`
        s = parts[0]
      } else {
        s = ''
      }
    } catch {
      // fall through
    }
  }
  s = s.replace(/\/live(?:[/?#].*)?$/i, '').replace(/[?#].*$/, '').trim()
  if (/^v_v[A-Za-z0-9]{4,16}$/.test(s)) return s
  if (/^u_[a-z0-9._-]{2,60}$/i.test(s)) return `u_${s.slice(2).toLowerCase()}`
  return s.replace(/^@/, '').trim().toLowerCase()
}

function clean17LiveInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*17\.live\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      const liveIdx = parts.findIndex((p) => p.toLowerCase() === 'live')
      if (liveIdx >= 0 && parts[liveIdx + 1]) {
        s = parts[liveIdx + 1]
      } else {
        const profIdx = parts.findIndex((p) => p.toLowerCase() === 'profile')
        if (profIdx >= 0 && (parts[profIdx + 1] === 'r' || parts[profIdx + 1] === 'u') && parts[profIdx + 2]) {
          s = parts[profIdx + 2]
        } else {
          s = parts.find((p) => !/^(?:live|en|ja|th|ko|zh-hant|zh-hans|profile|explore|search|login|about|api)$/i.test(p)) || ''
        }
      }
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/[/?#].*$/, '')
  }
  return s.replace(/^@/, '').trim().toLowerCase()
}

function cleanMixchInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*(?:mixch\.tv|mixch\.jp)\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      s = parts[0]?.toLowerCase() === 'u' && parts[1] ? parts[1] : (parts[0] || '')
    } catch {
      // fall through
    }
  } else {
    s = s.replace(/^@/, '').replace(/[/?#].*$/, '')
  }
  return s.replace(/^@/, '').trim()
}

function cleanRutubeInput(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s) || /^(?:[a-z0-9-]+\.)*rutube\.ru\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.replace(/^\/+/, '').split('/').filter(Boolean)
      const first = (parts[0] || '').toLowerCase()
      const second = (parts[1] || '').toLowerCase()
      if (first === 'video' && /^[a-z0-9]{8,40}$/i.test(parts[1] || '')) return `v_${parts[1].toLowerCase()}`
      if ((first === 'live' || first === 'play') && (second === 'video' || second === 'embed') && /^[a-z0-9]{8,40}$/i.test(parts[2] || '')) {
        return `v_${parts[2].toLowerCase()}`
      }
      if (first === 'channel' && /^[1-9]\d{0,15}$/.test(parts[1] || '')) return `c_${parts[1]}`
      if (first === 'u' && parts[1]) return `u_${parts[1].replace(/^@/, '').toLowerCase()}`
      return ''
    } catch {
      // fall through
    }
  }
  s = s.replace(/^@/, '').replace(/[/?#].*$/, '').trim()
  if (/^v_[a-z0-9]{8,40}$/i.test(s)) return `v_${s.slice(2).toLowerCase()}`
  if (/^c_[1-9]\d{0,15}$/.test(s)) return s
  if (/^u_[a-z0-9._-]{2,60}$/i.test(s)) return `u_${s.slice(2).toLowerCase()}`
  if (/^[a-f0-9]{32}$/i.test(s)) return `v_${s.toLowerCase()}`
  if (/^[1-9]\d{0,15}$/.test(s)) return `c_${s}`
  return s ? `u_${s.toLowerCase()}` : ''
}

function hasControlOrWhitespace(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || /\s/.test(str[i])) return true
  }
  return false
}

function cleanYtDlpInput(raw: string): string {
  let s = raw.trim()
  if (!s || hasControlOrWhitespace(s) || s.startsWith('-')) return ''
  const schemeMatch = s.match(/^([a-z][a-z0-9+.-]*):/i)
  if (schemeMatch) {
    if (schemeMatch[1].toLowerCase() !== 'https') return ''
  } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/?#]|$)/i.test(s)) {
    s = `https://${s}`
  } else {
    return ''
  }
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return ''
    u.hash = ''
    return u.toString()
  } catch {
    return ''
  }
}

const PLATFORM_CLEANERS: Record<Platform, (raw: string) => string> = {
  tiktok: cleanUsernameInput,
  twitch: cleanTwitchLogin,
  youtube: cleanYouTubeInput,
  kick: cleanKickSlug,
  soop: cleanSoopInput,
  chzzk: cleanChzzkInput,
  bilibili: cleanBilibiliInput,
  twitcast: cleanTwitcastInput,
  rumble: cleanRumbleInput,
  '17live': clean17LiveInput,
  younow: cleanYouNowInput,
  mixch: cleanMixchInput,
  rutube: cleanRutubeInput,
  ytdlp: cleanYtDlpInput,
}

const HOST_PLATFORM_RULES: Array<{ platform: Platform; hosts: string[]; exactHosts?: string[] }> = [
  { platform: 'twitch', hosts: ['twitch.tv'] },
  { platform: 'youtube', hosts: ['youtube.com'], exactHosts: ['youtu.be'] },
  { platform: 'kick', hosts: ['kick.com'] },
  { platform: 'soop', hosts: ['sooplive.com', 'sooplive.co.kr', 'afreecatv.com', 'afreeca.tv'] },
  { platform: 'chzzk', hosts: ['chzzk.naver.com'] },
  { platform: 'bilibili', hosts: ['bilibili.com'] },
  { platform: 'twitcast', hosts: ['twitcasting.tv', 'twitcasting.jp'] },
  { platform: 'rumble', hosts: ['rumble.com'] },
  { platform: '17live', hosts: ['17.live'] },
  { platform: 'younow', hosts: ['younow.com'] },
  { platform: 'mixch', hosts: ['mixch.tv', 'mixch.jp'] },
  { platform: 'rutube', hosts: ['rutube.ru'] },
  {
    platform: 'ytdlp',
    hosts: ['x.com', 'twitter.com', 'douyin.com', 'douyu.com', 'huya.com', 'kwai.com', 'kuaishou.com', 'pandalive.co.kr', 'flextv.co.kr', 'popkontv.com', 'rplay.live'],
  },
  { platform: 'tiktok', hosts: ['tiktok.com'] },
]

function matchPlatformByHost(host: string): Platform | null {
  for (const rule of HOST_PLATFORM_RULES) {
    if (rule.exactHosts?.includes(host)) return rule.platform
    if (rule.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return rule.platform
  }
  return null
}

const BATCH3_SHORTCUT_BUILDERS: Record<string, (clean: string) => string> = {
  x: (c) => `https://x.com/${c}`,
  twitter: (c) => `https://x.com/${c}`,
  douyin: (c) => `https://live.douyin.com/${c}`,
  douyu: (c) => `https://www.douyu.com/${c}`,
  huya: (c) => `https://www.huya.com/${c}`,
  kwai: (c) => `https://live.kuaishou.com/u/${c}`,
  kuaishou: (c) => `https://live.kuaishou.com/u/${c}`,
  pandatv: (c) => `https://www.pandalive.co.kr/live/play/${c}`,
  pandalive: (c) => `https://www.pandalive.co.kr/live/play/${c}`,
  flextv: (c) => `https://www.flextv.co.kr/channels/${c}/live`,
  popkon: (c) => `https://www.popkontv.com/live/view?castId=${c}`,
  popkontv: (c) => `https://www.popkontv.com/live/view?castId=${c}`,
  rplay: (c) => `https://rplay.live/play/${c}`,
}

export function expandBatch3Shortcut(prefix: string, rawTarget: string): string {
  const raw = rawTarget.trim()
  if (!raw || hasControlOrWhitespace(raw) || raw.startsWith('-')) return ''
  if (/^https?:\/\//i.test(raw) || /^[a-z0-9.-]+\.[a-z]{2,}[/?#]/i.test(raw)) {
    return cleanYtDlpInput(raw)
  }
  const clean = raw.replace(/^@/, '').replace(/^\/+|\/+$/g, '').trim()
  if (!clean) return ''
  const builder = BATCH3_SHORTCUT_BUILDERS[prefix.trim().toLowerCase()]
  return builder ? cleanYtDlpInput(builder(encodeURIComponent(clean))) : ''
}

export function formatChannelUrl(platform: Platform | undefined, username: string): string {
  const plat = normalizePlatform(platform)
  const enc = encodeURIComponent(username)
  switch (plat) {
    case 'twitch': return `https://www.twitch.tv/${enc}`
    case 'kick': return `https://kick.com/${enc}`
    case 'youtube': {
      const vidMatch = username.match(/^v_([A-Za-z0-9_-]{11})$/)
      if (vidMatch) return `https://www.youtube.com/watch?v=${encodeURIComponent(vidMatch[1])}`
      if (/^UC[A-Za-z0-9_-]{22}$/.test(username)) return `https://www.youtube.com/channel/${enc}/live`
      return `https://www.youtube.com/@${enc}/live`
    }
    case 'soop':
      return username.startsWith('kr_')
        ? `https://play.sooplive.co.kr/${encodeURIComponent(username.slice(3))}`
        : `https://www.sooplive.com/${enc}`
    case 'chzzk': return `https://chzzk.naver.com/live/${enc}`
    case 'bilibili': return `https://live.bilibili.com/${enc}`
    case 'twitcast': return `https://twitcasting.tv/${enc}`
    case 'rumble': {
      if (/^v_(v[A-Za-z0-9]{4,16})$/.test(username)) return `https://rumble.com/${encodeURIComponent(username.slice(2))}.html`
      if (username.startsWith('u_')) return `https://rumble.com/user/${encodeURIComponent(username.slice(2))}/live`
      return `https://rumble.com/c/${enc}/live`
    }
    case '17live': return `https://17.live/en/live/${enc}`
    case 'younow': return `https://www.younow.com/${enc}`
    case 'mixch': return `https://mixch.tv/u/${enc}/live`
    case 'rutube': {
      if (username.startsWith('v_')) return `https://rutube.ru/video/${encodeURIComponent(username.slice(2))}/`
      if (username.startsWith('c_')) return `https://rutube.ru/channel/${encodeURIComponent(username.slice(2))}/`
      if (username.startsWith('u_')) return `https://rutube.ru/u/${encodeURIComponent(username.slice(2))}/`
      return `https://rutube.ru/u/${enc}/`
    }
    case 'ytdlp': return cleanYtDlpInput(username) || 'https://x.com/'
    default: return `https://www.tiktok.com/@${enc}/live`
  }
}

const EXPLICIT_PLATFORM_PREFIX_RE = /^(twitch|tiktok|youtube|yt|kick|soop|sooplive|afreeca|afreecatv|chzzk|czk|bilibili|bili|twitcast|twitcasting|rumble|17live|live17|17|17app|younow|mixch|mixchannel|mikucha|rutube|ytdlp|generic|streamlink|x|twitter|douyin|douyu|huya|kwai|kuaishou|pandatv|pandalive|flextv|popkon|popkontv|rplay):(.*)$/i
const EXPLICIT_PLATFORM_HOST_RE = /(?:twitch\.tv|tiktok\.com|youtube\.com|youtu\.be|kick\.com|sooplive\.com|sooplive\.co\.kr|afreecatv\.com|afreeca\.tv|chzzk\.naver\.com|live\.bilibili\.com|bilibili\.com|twitcasting\.tv|twitcasting\.jp|rumble\.com|17\.live|younow\.com|mixch\.tv|mixch\.jp|rutube\.ru|x\.com|twitter\.com|douyin\.com|douyu\.com|huya\.com|kwai\.com|kuaishou\.com|pandalive\.co\.kr|flextv\.co\.kr|popkontv\.com|rplay\.live)\//i

export function hasExplicitPlatformHint(raw: string): boolean {
  const trimmed = raw.trim()
  return EXPLICIT_PLATFORM_PREFIX_RE.test(trimmed) || EXPLICIT_PLATFORM_HOST_RE.test(trimmed) || /^https:\/\//i.test(trimmed)
}

export function formatChannelInputValue(platform: Platform, username: string): string {
  const clean = username.trim()
  if (!clean) return ''
  if (platform === 'tiktok' || platform === 'ytdlp') return clean
  return `${platform}:${clean}`
}

/**
 * Parse a username, explicit platform prefix ("twitch:name", "douyin:id", "ytdlp:https://...", etc.),
 * or channel URL into { platform, username }.
 */
export function parseChannelInput(
  raw: string,
  fallback: Platform = 'tiktok',
): { platform: Platform; username: string } {
  const s = raw.trim()
  if (!s) return { platform: fallback, username: '' }

  const prefixMatch = s.match(EXPLICIT_PLATFORM_PREFIX_RE)
  if (prefixMatch) {
    const rawPrefix = prefixMatch[1].toLowerCase()
    const rest = prefixMatch[2].trim()
    if (rawPrefix in BATCH3_SHORTCUT_BUILDERS) {
      return { platform: 'ytdlp', username: expandBatch3Shortcut(rawPrefix, rest) }
    }
    const plat = normalizePlatform(rawPrefix)
    return { platform: plat, username: PLATFORM_CLEANERS[plat](rest) }
  }

  if (/^https?:\/\//i.test(s) || /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(s)) {
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const matched = matchPlatformByHost(url.hostname.toLowerCase())
      if (matched) {
        return { platform: matched, username: PLATFORM_CLEANERS[matched](s) }
      }
      if (/^https:\/\//i.test(s) || fallback === 'ytdlp') {
        return { platform: 'ytdlp', username: cleanYtDlpInput(s) }
      }
    } catch {
      // fall through
    }
  }

  const cleaner = PLATFORM_CLEANERS[fallback] || cleanUsernameInput
  return { platform: fallback, username: cleaner(s) }
}

export function formatDisplayHandle(platform: Platform | undefined, username: string): string {
  const plat = normalizePlatform(platform)
  if (plat === 'youtube') {
    if (/^v_[A-Za-z0-9_-]{11}$/.test(username)) return `watch?v=${username.slice(2)}`
    if (/^UC[A-Za-z0-9_-]{22}$/.test(username)) return username
  }
  if (plat === 'soop' && username.startsWith('kr_')) {
    return `KR · ${username.slice(3)}`
  }
  if (plat === 'bilibili') {
    return `Room #${username}`
  }
  if (plat === 'rumble') {
    if (/^v_/.test(username)) return username.slice(2)
    if (username.startsWith('u_')) return `user/${username.slice(2)}`
    return `c/${username}`
  }
  if (plat === 'chzzk' && username.length >= 24) {
    return `${username.slice(0, 8)}…${username.slice(-4)}`
  }
  if (plat === '17live') {
    return /^\d+$/.test(username) ? `Live #${username}` : `@${username}`
  }
  if (plat === 'mixch') {
    return `u/${username}`
  }
  if (plat === 'rutube') {
    if (username.startsWith('c_')) return `c/${username.slice(2)}`
    if (username.startsWith('u_')) return `u/${username.slice(2)}`
    if (username.startsWith('v_')) {
      const vid = username.slice(2)
      return vid.length > 14 ? `${vid.slice(0, 8)}…${vid.slice(-4)}` : vid
    }
  }
  if (plat === 'ytdlp' || /^https?:\/\//i.test(username)) {
    try {
      const u = new URL(username)
      const path = u.pathname === '/' ? '' : u.pathname
      return `${u.hostname}${path}${u.search}`
    } catch {
      return username
    }
  }
  return `@${username}`
}
