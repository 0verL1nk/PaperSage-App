import { BrandMark } from '@/components/shared/brand-mark'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { DesktopDownload } from './desktop-download'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { ShieldCheck, Search, ChevronRight,
  BookMarked,
  Trash2,
  User,
  FolderOpen,
  LogOut,
  Settings,
  Plus,
  Menu,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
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
import { RailNav, RailToggle, ShellRail, ThemeSwitch } from './shell'
import { useRailState } from './use-rail-state'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useMe } from '@/hooks/use-me'
import { logout } from '@/services/auth-api'
import { useGroups, useProjects } from '@/services/projects-api'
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


function avatarInitials(username: string | undefined) {
  const value = username?.trim()
  if (!value) return '·'
  const parts = value.split(/[\s._\-@]+/).filter(Boolean)
  if (parts.length > 1) return `${Array.from(parts[0])[0]}${Array.from(parts[1])[0]}`.toLocaleUpperCase()
  return Array.from(value).slice(0, 2).join('').toLocaleUpperCase()
}

/** 桌面侧栏与手机抽屉共用的「新建项目」入口：图标按钮必须有可读名称与 44px 触控目标。 */
function CreateProjectButton({ onSelect }: { onSelect: (button: HTMLButtonElement) => void }) {
  const { t } = useTranslation()
  const label = t('layout.newProject')
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      className="min-h-[44px] min-w-[44px] rounded-md"
      onClick={event => onSelect(event.currentTarget)}
    >
      <Plus className="size-4" />
    </Button>
  )
}

export function MainLayout({ children }: MainLayoutProps) {
  const isGuest = useSessionStore((session) => session.isGuest)
  const mobile = useIsMobile()
  const guestImportPending = useSessionStore((session) => session.guestImportPending)
  const { t } = useTranslation()
  const { data: me, isLoading: isMeLoading, isError: isMeError, refetch: refetchMe } = useMe()
  const showAdmin = !isGuest && !isMeLoading && !isMeError && me?.isSuperuser === true
  const navigation = showAdmin
    ? [...mainNavItems, { path: '/app/admin', labelKey: 'nav.admin', icon: ShieldCheck }]
    : mainNavItems
  const accountLabel = me?.username ?? t(isMeLoading ? 'account.loading' : 'account.unavailable')
  const location = useLocation()
  const navigate = useNavigate()
  const currentPath = location.pathname
  const onAdminPage = currentPath === '/app/admin' || currentPath.startsWith('/app/admin/')
  const currentPageLabel = onAdminPage && showAdmin
    ? 'Admin'
    : t(mainNavItems.find((item) => item.path === currentPath)?.labelKey
      ?? (currentPath.startsWith('/app/settings') ? 'nav.settings' : 'nav.projects'))
  const menuButton = useRef<HTMLButtonElement>(null)
  const createFrom = useRef<HTMLButtonElement>(null)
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

  const { data: projects = [], isLoading: loadingProjects, error: projectError, refetch } = useProjects()
  const { i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  const { collapsed, toggleRail, toggleRef } = useRailState(mobile)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchFrom = useRef<HTMLElement>(null)
  const desktopSearch = useRef<HTMLButtonElement>(null)
  const label = en ? 'Find a project' : '查找项目'
  const home = en ? 'My projects' : '我的项目'
  const ordered = [...projects].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  const matches = ordered.filter(item => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' ||
        document.querySelector('[role="dialog"]') ||
        (event.target instanceof Element && event.target.closest('textarea,input,[contenteditable=true]'))) return
      event.preventDefault()
      const from = document.activeElement
      searchFrom.current = from instanceof HTMLElement && from !== document.body
        ? from : desktopSearch.current?.offsetWidth ? desktopSearch.current : menuButton.current
      setSearchOpen(true)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  const closeMenu = () => setMobileMenuOpen(false)
  const rail = (drawer: boolean) => (
    <ShellRail guest={isGuest} settings={currentPath.startsWith('/app/settings')} onNavigate={closeMenu}
      toggleRef={drawer ? undefined : toggleRef} onCollapse={drawer ? undefined : toggleRail}>
      <button ref={drawer ? undefined : desktopSearch} className="mt-2 mb-6 [@media(max-height:600px)]:mt-0 [@media(max-height:600px)]:mb-1 flex min-h-[44px] w-full items-center gap-3 rounded-lg border bg-background px-3 text-body-sm text-muted-foreground shadow-xs hover:border-border-strong lg:min-h-10"
        aria-label={label} onClick={event => {
          searchFrom.current = drawer ? menuButton.current : event.currentTarget
          closeMenu()
          setSearchOpen(true)
        }}>
        <Search className="size-4" />{label}<kbd aria-hidden className="ml-auto font-sans text-caption max-lg:hidden">⌘ K</kbd>
      </button>
      <RailNav label={t('layout.library')}>
        {navigation.map(({ path, labelKey, icon: Icon }) => (
          <Link key={path} to={path} onClick={closeMenu}
            aria-current={(path === '/app/admin' ? onAdminPage : currentPath === path) ? 'page' : undefined}>
            <Icon />{path === '/app/projects' ? home : path === '/app/admin' ? 'Admin' : t(labelKey)}
          </Link>
        ))}
      </RailNav>
      <div className="mt-5 [@media(max-height:600px)]:mt-1 flex items-center justify-between pl-3 text-caption text-muted-foreground">
        {ordered.length ? (en ? 'Recently updated' : '最近更新') : t('layout.library')}
        <CreateProjectButton onSelect={button => {
          createFrom.current = drawer ? menuButton.current : button
          closeMenu()
          setCreateProjectOpen(true)
        }} />
      </div>
      {ordered.slice(0, 3).map((item, index) => (
        <Link key={item.id} to="/project/$projectId" params={{ projectId: item.id }} title={item.name}
          className="flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-body-sm hover:bg-border/50"
          onClick={closeMenu}>
          <img src={`/art/book-${index}.webp`} alt="" className="h-6 w-5 shrink-0 rounded-sm object-cover" />
          <span className="truncate">{item.name}</span>
        </Link>
      ))}
    </ShellRail>
  )

  return (
    <div className="flex h-full overflow-hidden bg-background">
      {!mobile && !collapsed && <aside className="w-[236px] shrink-0 border-r">{rail(false)}</aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="desktop-drag flex h-[55px] shrink-0 items-center gap-2 border-b px-3 lg:h-[61px] lg:px-6">
          <div className="desktop-no-drag flex min-w-0 items-center gap-2">
            <DesktopAppMenu />
            {!mobile && collapsed && <div className="max-lg:hidden"><RailToggle ref={toggleRef} expanded={false} onToggle={toggleRail} /></div>}
            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <Button ref={menuButton} variant="ghost" aria-label={t('layout.navigationMenu')} className="size-[44px] lg:hidden">
                  <Menu className="size-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-72 p-0" onCloseAutoFocus={event => {
                if (createProjectOpen || searchOpen) event.preventDefault()
              }}>
                <SheetTitle className="sr-only">{t('layout.navigationMenu')}</SheetTitle>
                {rail(true)}
              </SheetContent>
            </Sheet>
            {(mobile || collapsed) && <BrandMark className="size-6" />}
            <span className="hidden px-2 text-body-sm text-muted-foreground lg:block">{t('layout.library')}</span>
            <ChevronRight className="mr-1 hidden size-3.5 text-muted-foreground lg:block" />
            <span className="truncate text-body-sm font-medium">{currentPath === '/app/projects' ? home : currentPageLabel}</span>
          </div>
          <div className="desktop-no-drag ml-auto flex items-center gap-1">
          {isGuest ? (
            <GuestModeChip className="min-h-[44px] rounded-full" />
          ) : (
            <>
              <div className="hidden md:block"><ApiTargetToggle /></div>
              <div className="hidden md:mx-2 md:block h-4 w-px bg-border mx-1" />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button aria-label={`${t('account.menu')}: ${accountLabel}`} className="flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-full py-1 pl-1 pr-2 transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                    <div aria-hidden="true" className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground text-caption font-bold">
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
            {!mobile && collapsed && <div className="max-lg:hidden"><DesktopDownload compact /></div>}
            <ThemeSwitch />
            <WindowControls className="ml-1" />
          </div>
        </header>
        <main className="relative min-h-0 flex-1 overflow-y-auto">
          {!isGuest && guestImportPending && <div className="px-6 pt-6"><GuestSessionBadge /></div>}
          {children}
        </main>
        <nav aria-label={t('layout.library')} className="pb-safe flex shrink-0 border-t bg-background lg:hidden">
          {[...mainNavItems, { path: '/app/settings', icon: Settings, labelKey: 'nav.settings' }].map(({ path, labelKey, icon: Icon }) =>
            <Link key={path} to={path} aria-current={currentPath === path ? 'page' : undefined}
              className="flex min-h-[64px] min-w-0 flex-1 flex-col items-center justify-center gap-1 text-caption text-muted-foreground aria-current:font-semibold aria-current:text-primary">
              <Icon className="size-5" />{path === '/app/projects' ? home : t(labelKey)}
            </Link>)}
        </nav>
      </div>
      <Dialog open={searchOpen} onOpenChange={open => { setSearchOpen(open); if (!open) setQuery('') }}>
        <DialogContent className="max-h-[85dvh] gap-4 overflow-y-auto" onCloseAutoFocus={event => {
          if (searchFrom.current?.isConnected) { event.preventDefault(); searchFrom.current.focus() }
        }}>
          <DialogTitle>{label}</DialogTitle>
          <Input autoFocus aria-label={label} placeholder={label} value={query}
            onChange={event => setQuery(event.target.value)} className="min-h-[44px]" />
          {loadingProjects ? <p role="status">{en ? 'Loading…' : '正在读取项目…'}</p> : projectError ?
            <Button variant="outline" onClick={() => void refetch()}>{en ? 'Retry' : '重新读取项目'}</Button> :
            !matches.length ? <p role="status">{en ? 'No projects found' : '没有找到项目'}</p> :
              <div>{matches.map(item => <Link key={item.id} to="/project/$projectId" params={{ projectId: item.id }}
                onClick={() => { setSearchOpen(false); setQuery('') }}
                className="flex min-h-[44px] items-center rounded-lg p-2 hover:bg-muted [overflow-wrap:anywhere]">{item.name}</Link>)}</div>}
        </DialogContent>
      </Dialog>
      <CreateProjectDialog open={createProjectOpen} returnFocus={createFrom} onOpenChange={setCreateProjectOpen} groups={groups} />
    </div>
  )
}
