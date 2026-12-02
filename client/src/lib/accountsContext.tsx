/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { getAccounts } from '@/lib/api'
import type { AccountsResponse, AccountInfo, StealthLevel, StealthProfileSummary, StealthStatus } from '@/lib/api'
import type { Platform } from '@/lib/types'
import { ALL_PLATFORMS } from '@/lib/utils'

interface AccountsContextValue {
  data: AccountsResponse | null
  loading: boolean
  refresh: () => Promise<void>
}

const noopRefresh = async () => {}

const AccountsContext = createContext<AccountsContextValue>({
  data: null,
  loading: false,
  refresh: noopRefresh,
})

export function AccountsProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AccountsResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const res = await getAccounts()
      setData(res)
    } catch {
      /* ignore */
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    getAccounts()
      .then((res) => {
        if (active) setData(res)
      })
      .catch(() => {
        /* ignore */
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <AccountsContext.Provider value={{ data, loading, refresh }}>
      {children}
    </AccountsContext.Provider>
  )
}

export function useAccounts() {
  return useContext(AccountsContext)
}

export function buildAllOffPlatforms(): Partial<Record<Platform, boolean>> {
  const nextPlatforms: Partial<Record<Platform, boolean>> = {}
  for (const plat of ALL_PLATFORMS) {
    nextPlatforms[plat] = false
  }
  return nextPlatforms
}

export interface AccountSummary {
  activeIds: Set<string>
  activeAccounts: AccountInfo[]
  isStealth: boolean
  stealthPlatforms: Record<Platform, boolean> | undefined
  partialCount: number
  anyStealth: boolean
  isPartialStealth: boolean
  effectiveActiveAccounts: AccountInfo[]
  primaryEffectiveAcc: AccountInfo | undefined
  hasSession: boolean
  effectiveHasSession: boolean
  activeExpired: boolean
  expiredAcc: AccountInfo | undefined
  stealthLevel: StealthLevel
  stealthRequireProxy: boolean
  stealthStatus: StealthStatus | undefined
  activeProfile: StealthProfileSummary | undefined
  hasProxy: boolean
  proxyCount: number
}

export function getAccountSummary(data: AccountsResponse | null): AccountSummary {
  const activeIds = new Set<string>()
  if (data?.active.id) activeIds.add(data.active.id)
  if (data?.active.byPlatform) {
    for (const val of Object.values(data.active.byPlatform)) {
      if (val) activeIds.add(val)
    }
  }
  const activeAccounts = data?.accounts.filter((a) => activeIds.has(a.id)) || []
  const isStealth = data?.stealth ?? false
  const stealthPlatforms = data?.stealthPlatforms
  const partialCount = ALL_PLATFORMS.filter((p) => Boolean(stealthPlatforms?.[p])).length
  const anyStealth = isStealth || partialCount > 0
  const isPartialStealth = !isStealth && partialCount > 0
  const hasSessionByPlatform = data?.active.hasSessionByPlatform
  const hasSession = activeAccounts.length > 0 || (data?.active.hasSession ?? false)
  const effectiveActiveAccounts = activeAccounts.filter((a) => {
    const plat = a.platform || 'tiktok'
    return !isStealth && !stealthPlatforms?.[plat]
  })
  const primaryEffectiveAcc =
    effectiveActiveAccounts.find((a) => (a.platform || 'tiktok') === 'tiktok') || effectiveActiveAccounts[0]
  const effectiveHasSession = isStealth
    ? false
    : hasSessionByPlatform
      ? ALL_PLATFORMS.some((p) => hasSessionByPlatform[p] && !stealthPlatforms?.[p])
      : hasSession
  const activeExpired = effectiveActiveAccounts.some((a) => a.health?.status === 'expired')
  const expiredAcc = effectiveActiveAccounts.find((a) => a.health?.status === 'expired')
  const stealthLevel: StealthLevel = data?.stealthLevel || data?.stealthStatus?.stealthLevel || 'standard'
  const stealthRequireProxy = Boolean(data?.stealthRequireProxy ?? data?.stealthStatus?.stealthRequireProxy)
  const stealthStatus = data?.stealthStatus
  const activeProfile = stealthStatus?.activeProfile
  const hasProxy = Boolean(data?.hasProxy ?? stealthStatus?.hasProxy)
  const proxyCount = data?.proxyCount ?? stealthStatus?.proxyCount ?? 0

  return {
    activeIds,
    activeAccounts,
    isStealth,
    stealthPlatforms,
    partialCount,
    anyStealth,
    isPartialStealth,
    effectiveActiveAccounts,
    primaryEffectiveAcc,
    hasSession,
    effectiveHasSession,
    activeExpired,
    expiredAcc,
    stealthLevel,
    stealthRequireProxy,
    stealthStatus,
    activeProfile,
    hasProxy,
    proxyCount,
  }
}
