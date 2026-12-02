import { useEffect } from 'react'
import { Header } from '@/components/Header'
import { useI18n, type TranslationKey } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type WidthVariant = 'default' | 'wide' | 'fluid'

const WIDTH_CLASS: Record<WidthVariant, string> = {
  default: 'max-w-5xl',
  wide: 'max-w-6xl',
  fluid: 'max-w-[1600px]',
}

export function AppShell({
  children,
  width = 'default',
  showFooter = false,
  pageTitle,
  pageTitleKey,
}: {
  children: React.ReactNode
  width?: WidthVariant
  showFooter?: boolean
  pageTitle?: string
  pageTitleKey?: TranslationKey
}) {
  const { t } = useI18n()
  const resolvedTitle = pageTitle || (pageTitleKey ? t(pageTitleKey) : '')

  useEffect(() => {
    document.title = resolvedTitle ? `${resolvedTitle} · Live Stream Recorder` : 'Live Stream Recorder'
  }, [resolvedTitle])

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <div className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-4 md:px-6 py-2.5">
          <Header />
        </div>
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className={cn('w-full flex-1 mx-auto px-4 md:px-6 py-5 space-y-5 outline-none', WIDTH_CLASS[width])}
      >
        {children}
      </main>

      {showFooter && (
        <footer className="w-full max-w-[1600px] mx-auto px-4 md:px-6 py-4 text-center text-xs text-muted-foreground border-t border-border/50">
          {t('footerText')}
        </footer>
      )}
    </div>
  )
}
