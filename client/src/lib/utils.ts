import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export {
  CORE_PLATFORMS,
  MORE_PLATFORMS,
  GENERIC_PLATFORMS,
  ALL_PLATFORMS,
  PLATFORM_LABEL_KEYS,
  normalizePlatform,
  cleanUsernameInput,
  expandBatch3Shortcut,
  formatChannelUrl,
  hasExplicitPlatformHint,
  formatChannelInputValue,
  parseChannelInput,
  formatDisplayHandle,
} from './platforms'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fall back to execCommand on non-HTTPS / restricted contexts
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

/**
 * Only allow https: URLs for untrusted remote media (avatars, covers, emotes)
 * to avoid mixed-content or non-HTTP scheme injection.
 */
export function safeImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'https:' ? u.toString() : undefined
  } catch {
    return undefined
  }
}
