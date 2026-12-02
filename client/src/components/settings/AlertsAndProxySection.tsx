import { BellRing, Save } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/lib/i18n'
import type { AppSettings } from '@/lib/types'

interface Props {
  settings: AppSettings | null
  loaded: boolean
  saving: boolean
  testingWebhook: boolean
  discordWebhookUrl: string
  setDiscordWebhookUrl: (v: string) => void
  telegramBotToken: string
  setTelegramBotToken: (v: string) => void
  telegramChatId: string
  setTelegramChatId: (v: string) => void
  proxyUrl: string
  setProxyUrl: (v: string) => void
  onClearWebhook: (which: 'discord' | 'telegram') => void
  onClearProxy: () => void
  onTestWebhook: () => void
  onSave: () => void
}

export function AlertsAndProxySection({
  settings,
  loaded,
  saving,
  testingWebhook,
  discordWebhookUrl,
  setDiscordWebhookUrl,
  telegramBotToken,
  setTelegramBotToken,
  telegramChatId,
  setTelegramChatId,
  proxyUrl,
  setProxyUrl,
  onClearWebhook,
  onClearProxy,
  onTestWebhook,
  onSave,
}: Props) {
  const { t } = useI18n()

  return (
    <Card className="border-border/80">
      <CardContent className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t('settingsGroupAlertsProxy')}
        </div>
        <div className="grid sm:grid-cols-2 gap-2">
          <div className="flex items-center gap-1.5">
            <Input
              type="password"
              value={discordWebhookUrl}
              onChange={(e) => setDiscordWebhookUrl(e.target.value)}
              placeholder={settings?.hasDiscordWebhook ? `Discord: ${settings.discordWebhookPreview}` : t('settingsDiscordPlaceholder')}
              aria-label={t('settingsDiscordPlaceholder')}
              autoComplete="off"
              className="h-8 text-xs flex-1 font-mono"
            />
            {settings?.hasDiscordWebhook && (
              <Button size="xs" variant="outline" onClick={() => onClearWebhook('discord')} disabled={saving} className="h-8">
                {t('btnClear')}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              type="password"
              value={telegramBotToken}
              onChange={(e) => setTelegramBotToken(e.target.value)}
              placeholder={(settings?.hasTelegram || settings?.hasTelegramToken) ? `Telegram: ${settings.telegramBotPreview}` : t('settingsTelegramTokenPlaceholder')}
              aria-label={t('settingsTelegramTokenPlaceholder')}
              autoComplete="off"
              className="h-8 text-xs flex-1 font-mono"
            />
            <Input
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
              placeholder={t('settingsTelegramChatIdPlaceholder')}
              aria-label={t('settingsTelegramChatIdPlaceholder')}
              autoComplete="off"
              className="h-8 text-xs w-28 font-mono"
            />
            {(settings?.hasTelegram || settings?.hasTelegramToken) && (
              <Button size="xs" variant="outline" onClick={() => onClearWebhook('telegram')} disabled={saving} className="h-8">
                {t('btnClear')}
              </Button>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="password"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder={settings?.hasProxy ? `${t('settingsCurrentProxy')} ${settings.proxyPreview}` : `${t('settingsProxyPlaceholder')} ${t('settingsProxyFailoverHint')}`}
              aria-label={t('settingsProxyPlaceholder')}
              autoComplete="off"
              className="h-8 text-xs flex-1 min-w-[220px] font-mono"
            />
            {settings?.hasProxy && (
              <Button size="xs" variant="outline" onClick={onClearProxy} disabled={saving} className="h-8">
                {t('settingsClearProxy')}
              </Button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">{t('settingsProxyHint')}</p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/60">
          {(settings?.hasDiscordWebhook || settings?.hasTelegram) && (
            <Button size="xs" variant="outline" onClick={onTestWebhook} disabled={testingWebhook} className="h-8 cursor-pointer">
              <BellRing className="w-3 h-3 mr-1" /> {t('settingsTestWebhook')}
            </Button>
          )}
          <Button size="xs" onClick={onSave} disabled={saving || !loaded} className="h-8 cursor-pointer">
            <Save className="w-3 h-3 mr-1" /> {t('btnSave')}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
