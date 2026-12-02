import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { I18nProvider, useI18n } from '@/lib/i18n'
import { AccountsProvider } from '@/lib/accountsContext'
import { AuthGate } from '@/components/AuthGate'
import { AppShell } from '@/components/AppShell'
import { HomePage } from '@/pages/HomePage'

// Code-split the heavier pages so the initial Home bundle stays small.
// Grid, Replay, and Dashboard each pull in their own panel components and
// (for Grid/Replay) chart-style rendering — none of which the Home page needs.
const GridPage = lazy(() => import('@/pages/GridPage').then((m) => ({ default: m.GridPage })))
const ReplayPage = lazy(() => import('@/pages/ReplayPage').then((m) => ({ default: m.ReplayPage })))
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })))
const PlatformsPage = lazy(() => import('@/pages/PlatformsPage').then((m) => ({ default: m.PlatformsPage })))
const AccountsPage = lazy(() => import('@/pages/AccountsPage').then((m) => ({ default: m.AccountsPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })))

function SkipToContentLink() {
  const { t } = useI18n()
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-primary-foreground focus:shadow-lg"
    >
      {t('skipToContent')}
    </a>
  )
}

function PageFallback() {
  const { t } = useI18n()
  return (
    <div className="max-w-5xl mx-auto p-6">
      <div className="animate-pulse text-sm text-muted-foreground">{t('loading')}</div>
    </div>
  )
}

function App() {
  return (
    <BrowserRouter>
      <I18nProvider>
        <TooltipProvider>
          <div className="min-h-screen bg-background text-foreground">
            <SkipToContentLink />
            <AuthGate>
              <AccountsProvider>
                <Suspense fallback={<PageFallback />}>
                  <Routes>
                    <Route path="/" element={<AppShell width="default" showFooter><HomePage /></AppShell>} />
                    <Route path="/grid" element={<GridPage />} />
                    <Route path="/replay" element={<ReplayPage />} />
                    <Route path="/dashboard" element={<DashboardPage />} />
                    <Route path="/platforms" element={<AppShell width="default" pageTitleKey="navPlatforms"><PlatformsPage /></AppShell>} />
                    <Route path="/accounts" element={<AppShell width="default" pageTitleKey="navAccounts"><AccountsPage /></AppShell>} />
                    <Route path="/settings" element={<AppShell width="default" pageTitleKey="navSettings"><SettingsPage /></AppShell>} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </AccountsProvider>
            </AuthGate>
            <Toaster position="bottom-right" richColors closeButton />
          </div>
        </TooltipProvider>
      </I18nProvider>
    </BrowserRouter>
  )
}

export default App
