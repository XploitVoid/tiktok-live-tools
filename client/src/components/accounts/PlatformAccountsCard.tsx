import {
  ShieldCheck,
  ShieldAlert,
  User,
  UserCheck,
  Plus,
  Trash2,
  Check,
  AlertTriangle,
  RefreshCw,
  Loader2,
  Save,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { ConfirmButton } from '@/components/ConfirmButton'
import { PlatformBadge, PlatformSwitch } from '@/components/PlatformBadge'
import type { AccountInfo, AccountsResponse } from '@/lib/api'
import type { Platform } from '@/lib/types'
import { useI18n, type TranslationKey } from '@/lib/i18n'

const TOKEN_PLACEHOLDER_KEYS: Record<Platform, TranslationKey> = {
  tiktok: 'accSessionPlaceholder',
  twitch: 'accTokenPlaceholderTwitch',
  youtube: 'accTokenPlaceholderYouTube',
  kick: 'accTokenPlaceholderKick',
  soop: 'accTokenPlaceholderSoop',
  chzzk: 'accTokenPlaceholderChzzk',
  bilibili: 'accTokenPlaceholderBilibili',
  twitcast: 'accTokenPlaceholderTwitcast',
  rumble: 'accTokenPlaceholderRumble',
  '17live': 'accTokenPlaceholder17Live',
  younow: 'accTokenPlaceholderYouNow',
  mixch: 'accTokenPlaceholderMixch',
  rutube: 'accTokenPlaceholderRutube',
  ytdlp: 'accTokenPlaceholderYtDlp',
}

interface Props {
  data: AccountsResponse | null
  anyStealth: boolean
  stealthSummaryText: string
  hasSession: boolean
  effectiveHasSession: boolean
  checkingAll: boolean
  checkingIds: Set<string>
  deletingIds: Set<string>
  accPlatform: Platform
  setAccPlatform: (p: Platform) => void
  label: string
  setLabel: (v: string) => void
  sessionId: string
  setSessionId: (v: string) => void
  ttTargetIdc: string
  setTtTargetIdc: (v: string) => void
  savingAccount: boolean
  onSwitch: (id?: string, platform?: Platform) => void
  onCheckAll: () => void
  onCheckOne: (id: string) => void
  onDelete: (id: string) => void
  onAddAccount: () => void
}

export function PlatformAccountsCard({
  data,
  anyStealth,
  stealthSummaryText,
  hasSession,
  effectiveHasSession,
  checkingAll,
  checkingIds,
  deletingIds,
  accPlatform,
  setAccPlatform,
  label,
  setLabel,
  sessionId,
  setSessionId,
  ttTargetIdc,
  setTtTargetIdc,
  savingAccount,
  onSwitch,
  onCheckAll,
  onCheckOne,
  onDelete,
  onAddAccount,
}: Props) {
  const { t } = useI18n()

  return (
    <Card className="border-border/80">
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm font-semibold">{t('accTitle')}</h2>
            {anyStealth && (
              <span className="inline-flex items-center gap-1 text-[11px] text-primary">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>{stealthSummaryText}</span>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant={!hasSession ? 'secondary' : 'outline'}
              size="xs"
              onClick={() => onSwitch(undefined)}
              className="h-7 px-2.5 text-xs gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <User className="w-3 h-3" />
              <span>{t('accAnonymousAll')}</span>
              {!hasSession && <Check className="w-3 h-3 text-emerald-500 dark:text-emerald-400" />}
            </Button>
            {!!data?.accounts.length && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={checkingAll || checkingIds.size > 0}
                onClick={onCheckAll}
                className="h-7 px-2.5 text-xs gap-1.5 whitespace-nowrap cursor-pointer"
              >
                {checkingAll
                  ? <Loader2 className="w-3 h-3 animate-spin" />
                  : <ShieldCheck className="w-3 h-3" />}
                <span>{t('accCheckAll')}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Saved accounts list */}
        {data?.accounts.length ? (
          <div className="space-y-2">
            {data.accounts.map((acc: AccountInfo) => {
              const plat = acc.platform || 'tiktok'
              const active = data.active.byPlatform
                ? data.active.byPlatform[plat] === acc.id
                : plat === 'tiktok' && data.active.id === acc.id
              const isCheckingThis = checkingIds.has(acc.id)
              const isDeletingThis = deletingIds.has(acc.id)
              return (
                <div
                  key={acc.id}
                  className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs transition-colors ${
                    active
                      ? 'bg-secondary/70 border-primary/35 text-foreground'
                      : 'bg-secondary/25 border-border/60 text-muted-foreground hover:bg-secondary/45'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                    <PlatformBadge platform={plat} />
                    <span className="font-medium text-foreground truncate">{acc.label}</span>
                    <span className="text-[11px] font-mono text-muted-foreground/80 tabular-nums">
                      {acc.sessionPreview}
                    </span>
                    {active && (
                      <Badge
                        variant="secondary"
                        className="h-5 px-1.5 text-[11px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30 gap-1"
                      >
                        <Check className="w-3 h-3" />
                        <span>{t('accActiveBadge')}</span>
                      </Badge>
                    )}
                    {acc.health && (
                      <>
                        {acc.health.status === 'valid' && (
                          <Badge
                            variant="secondary"
                            className="h-5 px-1.5 text-[11px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30 gap-1"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 shrink-0" />
                            <span>{t('accHealthValid')}</span>
                            {acc.health.username && (
                              <span className="font-mono">@{acc.health.username}</span>
                            )}
                          </Badge>
                        )}
                        {acc.health.status === 'expired' && (
                          <Badge
                            variant="destructive"
                            title={acc.health.reason || undefined}
                            className="h-5 px-1.5 text-[11px] gap-1"
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>{t('accHealthExpired')}</span>
                          </Badge>
                        )}
                        {acc.health.status === 'unknown' && (
                          <Badge
                            variant="secondary"
                            title={acc.health.reason || undefined}
                            className="h-5 px-1.5 text-[11px] text-muted-foreground"
                          >
                            {t('accHealthUnknown')}
                          </Badge>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant={active ? 'secondary' : 'outline'}
                      size="xs"
                      onClick={() => onSwitch(active ? undefined : acc.id, plat)}
                      className="h-7 px-2.5 text-xs gap-1 cursor-pointer"
                    >
                      {active ? <User className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                      <span>{active ? t('accDeactivateBtn') : t('accUseBtn')}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-xs"
                      disabled={checkingAll || isCheckingThis || isDeletingThis}
                      onClick={() => onCheckOne(acc.id)}
                      title={t('accCheck')}
                      aria-label={t('accCheck')}
                      className="h-7 w-7 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      {isCheckingThis
                        ? <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        : <ShieldCheck className="w-3.5 h-3.5" />}
                    </Button>
                    <ConfirmButton
                      onConfirm={() => onDelete(acc.id)}
                      disabled={isDeletingThis}
                      confirmLabel={t('confirm')}
                      cancelLabel={t('cancel')}
                      title={t('accDelete')}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </ConfirmButton>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border/70 px-4 py-5 text-center text-xs text-muted-foreground">
            {t('accEmptyList')}
          </div>
        )}

        {/* Add Account Sub-panel */}
        <div className="rounded-lg border border-border/70 bg-secondary/25 p-3.5 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Plus className="w-3.5 h-3.5" />
            <span>{t('accAdd')}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-2.5 items-center">
            <PlatformSwitch value={accPlatform} onChange={setAccPlatform} size="sm" />
            <Input
              placeholder={t('accNamePlaceholder')}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="h-8 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              type="password"
              autoComplete="off"
              placeholder={t(TOKEN_PLACEHOLDER_KEYS[accPlatform])}
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
              className={`h-8 text-xs font-mono ${accPlatform !== 'tiktok' ? 'sm:col-span-2' : ''}`}
            />
            {accPlatform === 'tiktok' && (
              <Input
                placeholder={t('accTargetIdcPlaceholder')}
                value={ttTargetIdc}
                onChange={(e) => setTtTargetIdc(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            )}
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[11px] text-muted-foreground">
              {effectiveHasSession ? t('accHintAuth') : t('accHintAnon')}
            </p>
            <Button
              type="button"
              size="xs"
              onClick={onAddAccount}
              disabled={savingAccount || !sessionId.trim()}
              className="h-8 px-4 cursor-pointer"
            >
              <Save className="w-3 h-3 mr-1.5" />
              <span>{savingAccount ? t('loading') : t('btnSave')}</span>
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
