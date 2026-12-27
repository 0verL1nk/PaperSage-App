import { QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from '@/components/ui/sonner'
import { useRouterState } from '@tanstack/react-router'
import { AppRouterProvider, router } from '@/app/router'
import { UpdateDialog } from '@/components/desktop/update-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TopProgressBar } from '@/components/shared'
import { restoreSessionState } from '@/store'
import { ThemeProvider } from '@/app/theme-provider'
import { createQueryClient } from '@/app/query-client'
import '@/i18n'

const queryClient = createQueryClient()

restoreSessionState()

// 设置页的横向页签和用量重试位于顶部，手机通知放在底部导航上方。
function Notifications() {
  const settings = useRouterState({ router, select: state => state.location.pathname === '/app/settings' })
  return <Toaster aboveBottomNav={settings} />
}

export function AppProviders() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <div className="h-[100dvh] overflow-hidden">
          <TooltipProvider delayDuration={120}>
            <AppRouterProvider queryClient={queryClient} />
            <UpdateDialog />
            <TopProgressBar />
          </TooltipProvider>
        </div>
        <Notifications />
      </ThemeProvider>
    </QueryClientProvider>
  )
}
