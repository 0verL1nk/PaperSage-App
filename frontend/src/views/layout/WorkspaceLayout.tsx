import { DesktopDownload } from './desktop-download'
import { useNavigate, useParams, Link, useLocation } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft, BookOpenCheck, FileUp, PenLine, ClipboardCheck, Settings, FolderOpen, BookMarked, Trash2, ChevronRight, ChevronDown, Check, MoreHorizontal, HardDrive,
} from 'lucide-react'
import { useCallback, useEffect, useSyncExternalStore, useRef, useState, type ReactNode } from 'react'
import {
  prefetchProjectRoute,
  prefetchProjectRoutesOnIdle,
  type ProjectTabKey,
} from '@/app/project-route-chunks'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useProject } from '@/services/projects-api'
import { isFrontendApiError } from '@/services/errors'
import { getGuestProject } from '@/services/guest-local-workspace'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { GuestModeChip, GuestSessionBadge, OPEN_GUEST_IMPORT_EVENT } from '@/components/domain/GuestSessionBadge'
import { RailNav, RailToggle, ShellRail, ThemeSwitch } from './shell'
import { useRailState } from './use-rail-state'
import { UploadCloud } from 'lucide-react'
import { useSessionStore } from '@/store'
import { DesktopAppMenu, WindowControls } from '@/components/desktop/desktop-titlebar'
import { useIsMobile, useIsWide } from '@/hooks/use-compact-layout'
import { WorkspaceChromeProvider } from './workspace-chrome'

const editorSpace = '(min-width: 1400px)'
function watchEditorSpace(changed: () => void) {
  const query = window.matchMedia?.(editorSpace)
  query?.addEventListener('change', changed)
  return () => query?.removeEventListener('change', changed)
}

interface WorkspaceLayoutProps {
  children: ReactNode
}

const projectTabs = [
  { path: '/project/$projectId/prepare' as const, labelKey: 'nav.tabPrepare', icon: BookOpenCheck, key: 'prepare' satisfies ProjectTabKey },
  { path: '/project/$projectId/writing' as const, labelKey: 'nav.tabWriting', icon: PenLine, key: 'writing' satisfies ProjectTabKey },
  { path: '/project/$projectId/review' as const, labelKey: 'nav.tabReview', icon: ClipboardCheck, key: 'review' satisfies ProjectTabKey },
  { path: '/project/$projectId/uploading' as const, labelKey: 'nav.tabUploading', icon: FileUp, key: 'uploading' satisfies ProjectTabKey },
] as const

export function WorkspaceLayout({ children }: WorkspaceLayoutProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const { t, i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  const wide = useIsWide()
  const [drawer, setDrawer] = useState(false)
  const { projectId = 'default' } = useParams({ strict: false })
  const { data: project, isLoading, isError: projectFailed, error: projectError } = useProject(projectId)
  const isGuest = useSessionStore((state) => state.isGuest)
  const guestImportPending = useSessionStore((state) => state.guestImportPending)
  const missingOnServer = projectFailed && isFrontendApiError(projectError) && projectError.status === 404
  // 登录后打开尚未导入的游客项目：服务端返回 404，但本机 IndexedDB 里还在。
  // 显示「项目不存在」会让学生以为论文丢了，这里识别本机数据并给导入入口。
  const { data: localGuestProject } = useQuery({
    queryKey: ['guest-local-project', projectId],
    queryFn: () => getGuestProject(projectId),
    enabled: !isGuest && missingOnServer,
    retry: false,
  })
  const isMobile = useIsMobile()
  const [primarySlot, setPrimarySlot] = useState<HTMLDivElement | null>(null)
  const [overflowSlot, setOverflowSlot] = useState<HTMLDivElement | null>(null)
  const [isStageMenuOpen, setIsStageMenuOpen] = useState(false)
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false)

  const stageButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const closeOverflow = useCallback(() => setIsMoreMenuOpen(false), [])

  // Find active tab based on current path
  const activeTab = projectTabs.find((tab) => {
    const segments = location.pathname.split('/')
    const lastSegment = segments[segments.length - 1]
    return lastSegment === tab.key
  })?.key || ''

  // 空闲时预取前后相邻页签的路由分包，让下一步切换接近瞬开；失败不影响正常导航。
  useEffect(() => {
    const index = projectTabs.findIndex((tab) => tab.key === activeTab)
    if (index === -1) return
    const neighbours = projectTabs.filter((_, i) => Math.abs(i - index) === 1).map((tab) => tab.key)
    return prefetchProjectRoutesOnIdle(neighbours)
  }, [activeTab])

  const projectName = localGuestProject?.name ?? project?.name ?? '项目'

  const handleNavigate = (path: string) => {
    const targetPath = path.replace('$projectId', projectId)
    navigate({ to: targetPath })
  }

  // Keep the outlet in place as the available space changes. In a compact
  // window the rail opens over the workspace instead of squeezing its panes.
  const hasEditorSpace = useSyncExternalStore(watchEditorSpace, () => !!window.matchMedia?.(editorSpace).matches)
  const compact = !wide || (activeTab === 'writing' && !hasEditorSpace)
  const { collapsed, toggleRail, toggleRef } = useRailState(compact)
  const railVisible = !compact && !collapsed
  const stages = [projectTabs[0], projectTabs[1], projectTabs[3], projectTabs[2]]
  const activeLabel = t(projectTabs.find(tab => tab.key === activeTab)?.labelKey ?? 'nav.tabPrepare')
  const closeRail = () => setDrawer(false)
  const rail = (overlay: boolean) => <ShellRail guest={isGuest} onNavigate={closeRail}
    toggleRef={railVisible && !overlay ? toggleRef : undefined} onCollapse={overlay ? undefined : toggleRail}>
    {project && !projectFailed && <Link to="/app/projects" onClick={closeRail} title={project.name}
      className="mb-5 flex items-center gap-2 rounded-lg px-1 py-3 hover:bg-border/50">
      <img src="/art/book-0.webp" alt="" className="h-10 w-8 shrink-0 rounded-sm object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-sm font-semibold text-foreground">{project.name}</span>
        <span className="block truncate text-caption text-muted-foreground">{project.scenario === 'intro_paper'
          ? (en ? 'Research paper' : '学术小论文') : (en ? 'Undergraduate thesis' : '本科毕业论文')}</span>
      </span>
      <ChevronDown className="size-3.5" />
    </Link>}
    <RailNav label="项目阶段">
      {stages.map(({key, labelKey, path, icon: Icon}) =>
        <button key={key} aria-current={activeTab === key ? 'page' : undefined}
          onMouseEnter={() => prefetchProjectRoute(key)} onFocus={() => prefetchProjectRoute(key)}
          onClick={() => { closeRail(); handleNavigate(path) }}>
          <Icon />{t(labelKey)}
        </button>)}
    </RailNav>
    <h2 className="mt-7 mb-2 px-3 text-caption text-muted-foreground">{t('layout.library')}</h2>
    <RailNav label={t('layout.library')}>
      <Link to="/app/projects" onClick={closeRail}><FolderOpen />{en ? 'My projects' : '我的项目'}</Link>
      <Link to="/app/norms" onClick={closeRail}><BookMarked />{t('nav.norms')}</Link>
      <Link to="/app/trash" onClick={closeRail}><Trash2 />{t('nav.trash')}</Link>
    </RailNav>
  </ShellRail>

  return (
    <WorkspaceChromeProvider
      primary={primarySlot}
      overflow={overflowSlot}
      closeOverflow={closeOverflow}
    >
      <div className="flex h-full overflow-hidden bg-background">
        <aside className={cn('w-[236px] shrink-0 border-r', !railVisible && 'hidden')}>{rail(false)}</aside>
        <div className="flex min-w-0 flex-1 flex-col">
        <header data-mobile-chrome="topbar" className="desktop-drag relative z-50 flex h-[48px] flex-none select-none items-center gap-1 border-b border-border bg-background px-1 lg:h-[61px] lg:gap-3 lg:px-6">
          {/* Left: back + project name (mobile name opens the stage sheet) */}
          <div className="desktop-no-drag flex min-w-0 flex-1 items-center gap-1 lg:gap-2">
            <Button
              variant="ghost"
              data-topbar-control
              className="relative size-[44px] shrink-0 rounded-lg text-muted-foreground lg:hidden"
              onClick={() => navigate({ to: '/app/projects' })}
              aria-label={t('nav.backToProjects')}
            >
              <ArrowLeft className="size-4" />
            </Button>

            {!railVisible && <div className="hidden lg:block">
              <RailToggle ref={toggleRef} expanded={false} onToggle={() => compact ? setDrawer(true) : toggleRail()} />
            </div>}
            {isLoading ? (
              <Skeleton className="h-4 w-24 rounded" />
            ) : projectFailed && !localGuestProject ? (
              // 读取失败时不要用「未知项目」冒充项目名：等页面自己的错误态给出重试入口。
              <span className="truncate text-body-sm text-muted-foreground">项目信息暂不可用</span>
            ) : (
              <button
                type="button"
                ref={stageButton}
                aria-haspopup="dialog"
                aria-expanded={isStageMenuOpen}
                data-topbar-control
                onClick={() => setIsStageMenuOpen(true)}
                aria-label={`${projectName}，切换阶段`}
                className="flex h-[44px] min-w-0 items-center gap-1 rounded-lg px-1 text-foreground transition-colors hover:bg-muted lg:px-2"
              >
                <span className="min-w-0 text-left">
                  <span className="block truncate text-body-sm font-medium lg:font-normal lg:text-muted-foreground">{projectName}</span>
                  {isMobile && activeTab === 'writing' && (
                    <span className="block truncate text-caption text-muted-foreground">{t('nav.tabWriting')}</span>
                  )}
                </span>
                <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground lg:hidden" />
                <ChevronRight aria-hidden className="mx-2 hidden size-3.5 shrink-0 text-muted-foreground lg:block" />
                <span className="hidden shrink-0 text-body-sm font-medium lg:block">{activeLabel}</span>
              </button>
            )}
          </div>

          <div className="desktop-no-drag hidden shrink-0 items-center gap-1 lg:flex">
            {!railVisible && <nav aria-label="项目阶段" className="flex">
              {stages.map(({key, labelKey, path, icon: Icon}) => (
                <Button key={key} variant="ghost" size="icon" className="size-[44px] aria-current:bg-sidebar-accent aria-current:text-primary"
                  aria-label={t(labelKey)} title={t(labelKey)} aria-current={activeTab === key ? 'page' : undefined}
                  onFocus={() => prefetchProjectRoute(key)} onMouseEnter={() => prefetchProjectRoute(key)}
                  onClick={() => handleNavigate(path)}><Icon /></Button>
              ))}
            </nav>}
            <GuestModeChip className="rounded-full" />
            <ThemeSwitch />
            <DesktopAppMenu />
            <WindowControls className="ml-1" />
          </div>

          {/* Right: mobile primary action slot + overflow */}
          <div className="desktop-no-drag flex flex-none items-center gap-1 lg:hidden">
            <div ref={setPrimarySlot} className="flex items-center" />
            <Button
              variant="ghost"
              data-topbar-control
              ref={moreButton}
              aria-haspopup="dialog"
              aria-expanded={isMoreMenuOpen}
              aria-label="更多"
              onClick={() => setIsMoreMenuOpen(true)}
              className="relative size-[44px] shrink-0 rounded-full text-muted-foreground"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </div>
        </header>

        {/* Main Content Area: Now using flex-1 and overflow-hidden for 3-pane internal scroll */}
        <main className="relative flex flex-1 flex-col overflow-hidden bg-background">
          {!isGuest && guestImportPending && (
            <div className="flex-none border-b border-warning/20 bg-warning/5 px-4 py-2">
              <GuestSessionBadge compact />
            </div>
          )}
          {localGuestProject ? (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
              <div role="alert" className="w-full max-w-md rounded-2xl border border-warning/30 bg-card p-6 text-center shadow-sm">
                <div className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-warning/10 text-warning-strong">
                  <HardDrive className="size-5" />
                </div>
                <h2 className="mt-4 text-base font-semibold">这个项目还在这台设备上</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  它是在游客模式下创建的，登录后需要先导入本机数据才能继续编辑。你的内容没有丢失。
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button onClick={() => window.dispatchEvent(new CustomEvent(OPEN_GUEST_IMPORT_EVENT))}>导入到账号</Button>
                  <Button variant="outline" asChild><Link to="/app/projects">返回项目列表</Link></Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1">{children}</div>
          )}
        </main>
        {/* 手机底部导航独立于正文滚动。写作页不出现（单焦点）。 */}
        {activeTab !== 'writing' && (
          <nav
            aria-label="项目阶段"
            data-mobile-stage-nav
            data-mobile-chrome="stage-nav"
            className="pb-safe flex flex-none border-t bg-background lg:hidden"
          >
            <div className="flex min-h-[44px] w-full items-stretch px-1">
              {stages.map((tab) => {
                const Icon = tab.icon
                const isActive = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    aria-current={isActive ? 'page' : undefined}
                    onMouseEnter={() => prefetchProjectRoute(tab.key)}
                    onFocus={() => prefetchProjectRoute(tab.key)}
                    onClick={() => handleNavigate(tab.path)}
                    className={cn(
                      "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring transition-colors",
                      isActive
                        ? "text-primary"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-5" /><span className="block max-w-full truncate text-caption">{t(tab.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </nav>
        )}

        </div>
      </div>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="w-72 p-0"
          onCloseAutoFocus={event => {
            if (toggleRef.current) {
              event.preventDefault()
              toggleRef.current.focus({ preventScroll: true })
            }
          }}>
          <SheetTitle className="sr-only">{t('layout.navigationMenu')}</SheetTitle>
          {rail(true)}
        </SheetContent>
      </Sheet>

      {/* 阶段面板：点项目名展开，替代手机端第二层导航 */}
      <Sheet open={isStageMenuOpen} onOpenChange={setIsStageMenuOpen}>
        <SheetContent side="bottom" className="pb-safe mx-auto max-h-[90dvh] overflow-y-auto rounded-t-2xl p-4 sm:max-w-md"
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (!document.activeElement?.closest('.monaco-editor')) stageButton.current?.focus()
          }}>
          <SheetTitle className="min-h-[44px] px-3 pt-2 pr-12 text-body font-medium [overflow-wrap:anywhere]">
            {projectName}<span className="sr-only">，切换阶段</span>
          </SheetTitle>
          <div className="flex flex-col">
            {projectTabs.map((tab) => {
              const Icon = tab.icon
              const isActive = activeTab === tab.key
              return (
                <button
                  key={tab.key}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => {
                    setIsStageMenuOpen(false)
                    handleNavigate(tab.path)
                  }}
                  className={cn(
                    'flex min-h-[48px] items-center gap-3 rounded-lg px-3 text-body hover:bg-muted',
                    isActive ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground',
                  )}
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="flex-1 text-left">{t(tab.labelKey)}</span>
                  {isActive && <Check className="size-4 text-primary" />}
                </button>
              )
            })}
          </div>
        </SheetContent>
      </Sheet>

      {/* ⋯ 面板：系统设置常驻，页面可注入编译器/排版组件等低频项 */}
      <Sheet open={isMoreMenuOpen} onOpenChange={setIsMoreMenuOpen}>
        <SheetContent side="bottom" className="pb-safe max-h-[90dvh] overflow-y-auto rounded-t-2xl p-4"
          onCloseAutoFocus={event => { event.preventDefault(); moreButton.current?.focus() }}>
          <SheetTitle className="min-h-[44px] px-3 pt-2 text-body font-medium">更多</SheetTitle>
          <div ref={setOverflowSlot} className="flex flex-col" />
          <div className="flex flex-col border-t border-border/40 pt-1">
            {isGuest ? (
              <Link
                to="/auth"
                onClick={closeOverflow}
                className="flex min-h-[48px] items-center gap-3 rounded-lg px-3 text-body hover:bg-muted text-muted-foreground"
              >
                <UploadCloud className="size-4 shrink-0" />
                <span className="flex-1 text-left">登录并导入</span>
              </Link>
            ) : guestImportPending ? (
              <button
                type="button"
                onClick={() => {
                  setIsMoreMenuOpen(false)
                  window.dispatchEvent(new CustomEvent(OPEN_GUEST_IMPORT_EVENT))
                }}
                className="flex min-h-[48px] items-center gap-3 rounded-lg px-3 text-body hover:bg-muted text-muted-foreground"
              >
                <UploadCloud className="size-4 shrink-0" />
                <span className="flex-1 text-left">检查并导入本机数据</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setIsMoreMenuOpen(false)
                navigate({ to: '/app/settings' })
              }}
              className="flex min-h-[48px] items-center gap-3 rounded-lg px-3 text-body hover:bg-muted text-muted-foreground"
            >
              <Settings className="size-4 shrink-0" />
              <span className="flex-1 text-left">{t('layout.systemSettings')}</span>
            </button>
            <ThemeSwitch showLabel />
            <DesktopDownload />
          </div>
        </SheetContent>
      </Sheet>
    </WorkspaceChromeProvider>
  )
}
