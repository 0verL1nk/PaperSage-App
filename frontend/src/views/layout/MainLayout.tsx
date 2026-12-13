import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { ShieldCheck,
  BookMarked,
  Trash2,
  User,
  FolderOpen,
  LogOut,
  Settings,
  Plus,
  Menu,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'
import { isDesktop } from '@/lib/desktop'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from '@/components/ui/sheet'
import { ApiTargetToggle } from '@/components/shared/api-target-toggle'
import { BrandMark } from '@/components/shared/brand-mark'
import { cn } from '@/lib/utils'
import { logout } from '@/services/auth-api'
import { useGroups } from '@/services/projects-api'
import { CreateProjectDialog } from '@/components/domain/CreateProjectDialog'
import { GuestModeChip, GuestSessionBadge } from '@/components/domain/GuestSessionBadge'
import { DesktopAppMenu, WindowControls } from '@/components/desktop/desktop-titlebar'
import { useSessionStore } from '@/store'

interface MainLayoutProps {
  children: ReactNode
}

const mainNavItems = [
  { path: '/app/projects', labelKey: 'nav.projects', icon: FolderOpen },
  { path: '/app/norms', labelKey: 'nav.norms', icon: BookMarked },
  { path: '/app/trash', labelKey: 'nav.trash', icon: Trash2 },
]

import { useMe } from '@/hooks/use-me'

function avatarInitials(username: string | undefined) {
  const value = username?.trim()
  if (!value) return '·'
  const parts = value.split(/[\s._\-@]+/).filter(Boolean)
  if (parts.length > 1) return `${Array.from(parts[0])[0]}${Array.from(parts[1])[0]}`.toLocaleUpperCase()
  return Array.from(value).slice(0, 2).join('').toLocaleUpperCase()
}

/** 桌面侧栏与手机抽屉共用的「新建项目」入口：图标按钮必须有可读名称与 44px 触控目标。 */
function CreateProjectButton({ onSelect }: { onSelect: () => void }) {
  const { t } = useTranslation()
  const label = t('layout.newProject')
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      className="min-h-[44px] min-w-[44px] rounded-md"
      onClick={onSelect}
    >
      <Plus className="size-3" />
    </Button>
  )
}

export function MainLayout({ children }: MainLayoutProps) {
  const isGuest = useSessionStore((session) => session.isGuest)
  const guestImportPending = useSessionStore((session) => session.guestImportPending)
  const { t } = useTranslation()
  const { data: me, isLoading: isMeLoading, isError: isMeError, refetch: refetchMe } = useMe()
  const accountLabel = me?.username ?? t(isMeLoading ? 'account.loading' : 'account.unavailable')
  const location = useLocation()
  const navigate = useNavigate()
  const currentPath = location.pathname
  const currentPageLabel = currentPath.startsWith('/app/admin')
    ? 'Admin'
    : t(mainNavItems.find((item) => item.path === currentPath)?.labelKey
      ?? (currentPath.startsWith('/app/settings') ? 'nav.settings' : 'nav.projects'))
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const { data: groups = [] } = useGroups()

  useEffect(() => {
    if (!isDesktop()) return
    return Events.On('menu:new-project', () => {
      sessionStorage.setItem('papersage:open-create-project', '1')
      void navigate({ to: '/app/projects' })
    })
  }, [navigate])

  return (
    <div className="flex h-full flex-col bg-background font-sans tracking-tight overflow-hidden">
      {/* Header: Fixed height */}
      <header className="desktop-drag relative z-50 flex h-12 flex-none select-none items-center justify-between border-b border-border pl-4">
        {/* Left: Logo and Mobile Menu */}
        <div className="desktop-no-drag flex items-center lg:w-64">
          <DesktopAppMenu className="mr-1" />
          <div className="lg:hidden flex items-center mr-2">
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" aria-label={t('layout.navigationMenu')} className="size-[44px] rounded-md">
                  <Menu className="size-4" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="p-0 w-64 flex flex-col">
                <SheetTitle className="sr-only">{t('layout.navigationMenu')}</SheetTitle>
                {/* pr-14：给 Sheet 自带关闭按钮（top-3 right-3 绝对定位）留出位置，避免压住「新建项目」的 44px 触控区 */}
                <div className="p-4 pr-14 flex items-center justify-between flex-none border-b border-border">
                  <span className="px-2 text-xs font-bold text-muted-foreground uppercase tracking-widest">
                    {t('layout.library')}
                  </span>
                  <CreateProjectButton onSelect={() => { setMobileMenuOpen(false); setCreateProjectOpen(true) }} />
                </div>
                
                <nav className="flex-1 px-2 py-2 space-y-0.5 overflow-y-auto no-scrollbar">
                  {mainNavItems.map((item) => {
                    const isActive = currentPath === item.path
                    const Icon = item.icon
                    return (
                      <Link
                        key={item.path}
                        to={item.path}
                        onClick={() => setMobileMenuOpen(false)}
                        className={cn(
                          "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                          isActive
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                        )}
                      >
                        <Icon className={cn("size-4", isActive ? "text-primary" : "opacity-60")} />
                        {t(item.labelKey)}
                      </Link>
                    )
                  })}
                  {me?.isSuperuser && (
                    <Link
                      to="/app/admin"
                      className={cn(
                        "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                        location.pathname.startsWith('/app/admin')
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                    >
                      <ShieldCheck className="size-4 text-primary" />
                      Admin
                    </Link>
                  )}
                </nav>

                <div className="p-4 mt-auto border-t border-border flex-none">
                  <Link 
                    to="/app/settings" 
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center gap-3 px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <Settings className="size-4 opacity-60" />
                    <span>{t('layout.systemSettings')}</span>
                  </Link>
                </div>
              </SheetContent>
            </Sheet>
          </div>

          <Link to="/" aria-label={t('nav.backToProjects')} className="flex items-center gap-2 px-2 hover:opacity-70 transition-opacity">
            <BrandMark className="size-6" />
            <span className="text-sm font-semibold tracking-tight hidden sm:inline">PaperSage</span>
          </Link>
          {/* 手机端顶栏只留 菜单 / 页面名 / 头像，避免图标堆砌 */}
          <span className="ml-1 min-w-0 truncate text-sm font-semibold text-foreground md:hidden">
            {currentPageLabel}
          </span>
        </div>

        <div className="flex-1" />

        {/* Right: Actions */}
        <div className="desktop-no-drag flex items-center justify-end gap-1 lg:w-64">
          {/* 搜索与通知控件尚未接线，不放装饰性入口。
              游客只有一个入口「游客模式 · 登录同步」，不再同时出现头像菜单里的「本机游客」。 */}
          {isGuest ? (
            <GuestModeChip className="rounded-full" />
          ) : (
            <>
              <div className="hidden md:block"><ApiTargetToggle /></div>
              <div className="hidden md:mx-2 md:block h-4 w-px bg-border mx-1" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button aria-label={`${t('account.menu')}: ${accountLabel}`} className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-full py-1 pl-1 pr-2 transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                    <div aria-hidden="true" className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold">
                      {avatarInitials(me?.username)}
                    </div>
                    <span className="max-w-36 truncate text-sm font-medium hidden lg:inline">{accountLabel}</span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <div className="px-3 py-2">
                    <p className="truncate text-sm font-semibold">{accountLabel}</p>
                    <p className="truncate text-xs text-muted-foreground">{me?.email ?? (isMeLoading ? t('account.loading') : t('account.noEmail'))}</p>
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link to="/app/settings">
                      <User className="mr-2 h-4 w-4" />
                      <span>{t('account.profile')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/app/settings">
                      <Settings className="mr-2 h-4 w-4" />
                      <span>{t('account.settings')}</span>
                    </Link>
                  </DropdownMenuItem>
                  {isMeError && <DropdownMenuItem onSelect={() => void refetchMe()}>{t('account.retry')}</DropdownMenuItem>}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive cursor-pointer"
                    onClick={() => logout()}
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>{t('account.logout')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          <WindowControls className="ml-1" />
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar: Fixed, but internally scrollable if needed */}
        <aside className="hidden w-64 flex-none flex-col border-r border-border bg-muted/30 lg:flex overflow-hidden">
          <div className="p-4 flex items-center justify-between flex-none">
            <span className="px-2 text-xs font-bold text-muted-foreground uppercase tracking-widest">
              {t('layout.library')}
            </span>
            <CreateProjectButton onSelect={() => setCreateProjectOpen(true)} />
          </div>
          
          <nav className="flex-1 px-2 space-y-0.5 overflow-y-auto no-scrollbar">
            {mainNavItems.map((item) => {
              const isActive = currentPath === item.path
              const Icon = item.icon
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={cn(
                    "flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <Icon className={cn("size-4", isActive ? "text-primary" : "opacity-60")} />
                  {t(item.labelKey)}
                </Link>
              )
            })}
          </nav>

          <div className="p-4 mt-auto border-t border-border flex-none">
            <Link 
              to="/app/settings" 
              className="flex items-center gap-3 px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              <Settings className="size-4 opacity-60" />
              <span>{t('layout.systemSettings')}</span>
            </Link>
          </div>
        </aside>

        {/* Main Content: Only this part scrolls */}
        <main className="flex-1 bg-background overflow-y-auto relative">
          {!isGuest && guestImportPending && (
            <div className="px-8 pt-6 md:px-12">
              <GuestSessionBadge />
            </div>
          )}
          {children}
        </main>
      </div>

      <CreateProjectDialog
        open={createProjectOpen}
        onOpenChange={setCreateProjectOpen}
        groups={groups}
      />
    </div>
  )
}
