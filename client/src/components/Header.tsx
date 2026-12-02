import { Link, useLocation } from 'react-router-dom'
import { Radio, LayoutGrid, Activity, Disc, Globe, Layers, Shield, Settings } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useI18n, SUPPORTED_LANGS } from '@/lib/i18n'
import { StealthToggle } from './StealthToggle'

const NAV_ITEMS = [
  { to: '/', labelKey: 'navRecorder', icon: Disc },
  { to: '/grid', labelKey: 'navGrid', icon: LayoutGrid },
  { to: '/dashboard', labelKey: 'navDashboard', icon: Activity },
  { to: '/platforms', labelKey: 'navPlatforms', icon: Layers },
  { to: '/accounts', labelKey: 'navAccounts', icon: Shield },
] as const

export function Header() {
  const { lang, setLang, t } = useI18n()
  const { pathname } = useLocation()

  return (
    <header className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2.5">
      <div className="flex items-center gap-3.5 flex-wrap min-w-0">
        <Link to="/" className="flex items-center gap-2.5 group shrink-0">
          <div className="w-8 h-8 rounded-lg bg-primary/15 border border-primary/30 flex items-center justify-center text-primary group-hover:bg-primary/20 transition-colors shrink-0">
            <Radio className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight leading-tight">
              Live Stream Recorder
            </div>
            <div className="text-[11px] text-muted-foreground font-mono leading-tight">
              {t('localTag')}
            </div>
          </div>
        </Link>

        <nav
          aria-label="Primary navigation"
          className="inline-flex items-center rounded-lg bg-secondary/70 border border-border/70 p-0.5 gap-0.5 shrink-0"
        >
          {NAV_ITEMS.map(({ to, labelKey, icon: Icon }) => {
            const active = pathname === to
            return (
              <Link
                key={to}
                to={to}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'bg-background text-foreground shadow-xs border-border/80'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t(labelKey)}</span>
              </Link>
            )
          })}
        </nav>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <StealthToggle />

        <Select value={lang} onValueChange={(v) => setLang(v as typeof lang)}>
          <SelectTrigger
            aria-label={t('langSelectLabel')}
            className="w-auto px-2 gap-1 h-8 text-xs bg-secondary/70 border-border/80 shrink-0"
            size="sm"
          >
            <Globe className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
            <span>{lang.toUpperCase()}</span>
          </SelectTrigger>
          <SelectContent align="end">
            {SUPPORTED_LANGS.map((l) => (
              <SelectItem key={l.code} value={l.code}>
                {l.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to="/settings"
                aria-label={t('navSettings')}
                aria-current={pathname === '/settings' ? 'page' : undefined}
                className={`inline-flex items-center justify-center h-8 w-8 rounded-md border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  pathname === '/settings'
                    ? 'bg-primary/15 text-primary border-primary/45 shadow-xs'
                    : 'bg-secondary/70 border-border/80 text-muted-foreground hover:text-foreground hover:bg-secondary'
                }`}
              />
            }
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('settingsTitle')}</TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}
