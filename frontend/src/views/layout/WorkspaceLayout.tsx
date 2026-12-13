import { useNavigate, useParams, Link, useLocation } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft, BookOpenCheck, FileUp, PenLine, ClipboardCheck, Settings, ChevronDown, Check, MoreHorizontal, HardDrive,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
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
import { BrandMark } from '@/components/shared/brand-mark'
import { UploadCloud } from 'lucide-react'
import { useSessionStore } from '@/store'
import { DesktopAppMenu, WindowControls } from '@/components/desktop/desktop-titlebar'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { WorkspaceChromeProvider } from './workspace-chrome'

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
  const { t } = useTranslation()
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

  // 写作页顶栏只保留 48px 一层（单焦点工作台）；其他工作区页再加 44px 阶段导航。
  // 两层合计 92px ≤ 96px 红线，任何状态下都不折行。
  return (
    <WorkspaceChromeProvider
      primary={primarySlot}
      overflow={overflowSlot}
      closeOverflow={() => setIsMoreMenuOpen(false)}
    >
      <div className="flex h-full flex-col bg-background overflow-hidden">
        <header data-mobile-chrome="topbar" className="desktop-drag relative z-50 flex h-[48px] flex-none select-none items-center gap-1 border-b border-border bg-background/80 pl-1 pr-1 backdrop-blur-xl lg:h-14 lg:gap-4 lg:pl-4">
          {/* Left: back + project name (mobile name opens the stage sheet) */}
          <div className="desktop-no-drag flex min-w-0 flex-1 items-center gap-1 lg:gap-3">
            <Button
              variant="ghost"
              data-topbar-control
              className="relative size-[44px] shrink-0 rounded-full text-muted-foreground transition-transform hover:scale-110 active:scale-95 lg:size-7"
              onClick={() => navigate({ to: '/app/projects' })}
              aria-label={t('nav.backToProjects')}
            >
              <ArrowLeft className="size-4" />
            </Button>

            <div className="mx-1 hidden h-4 w-px bg-border/50 lg:block" />

            <Link to="/" aria-label={t('nav.backToProjects')} className="hidden items-center gap-2 transition-all hover:scale-105 hover:opacity-70 active:scale-95 lg:flex">
              <BrandMark className="size-5 rounded-sm shadow-sm" />
            </Link>

            <span className="mx-1 hidden text-muted-foreground/30 lg:inline">/</span>

            {isLoading ? (
              <Skeleton className="h-4 w-24 rounded" />
            ) : projectFailed && !localGuestProject ? (
              // 读取失败时不要用「未知项目」冒充项目名：等页面自己的错误态给出重试入口。
              <span className="truncate text-body-sm text-muted-foreground">项目信息暂不可用</span>
            ) : isMobile ? (
              <button
                type="button"
                data-topbar-control
                onClick={() => setIsStageMenuOpen(true)}
                aria-label={`${projectName}，切换阶段`}
                className="flex h-[44px] min-w-0 items-center gap-1 rounded-lg px-2 text-foreground transition-colors hover:bg-muted/60"
              >
                <span className="max-w-[52vw] truncate text-body-sm font-medium">{projectName}</span>
                <ChevronDown className="size-3.5 shrink-0 opacity-50" />
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="max-w-[240px] truncate text-body-sm font-medium text-foreground">{projectName}</h2>
              </div>
            )}
          </div>

          {/* Center: Clean Pill Tabs with improved Hover（桌面端不动） */}
          <div className="desktop-no-drag hidden flex-none items-center rounded-full border border-border bg-muted p-1 shadow-sm lg:flex">
            {projectTabs.map((tab) => {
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
                    "group relative flex min-h-12 items-center gap-1.5 overflow-hidden rounded-full px-4 py-2 text-body-sm font-medium outline-none transition-all duration-300",
                    isActive
                      ? "bg-background text-primary shadow-sm ring-1 ring-border"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  <Icon className={cn(
                    "size-3.5 transition-all duration-300",
                    isActive ? "text-primary" : "opacity-60 group-hover:opacity-100"
                  )} />
                  <span className="relative z-10">{t(tab.labelKey)}</span>
                </button>
              )
            })}
          </div>

          {/* Right: desktop actions */}
          <div className="desktop-no-drag hidden min-w-0 flex-1 items-center justify-end gap-1 lg:flex">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('layout.systemSettings')}
              title={t('layout.systemSettings')}
              onClick={() => navigate({ to: '/app/settings' })}
              className="rounded-full text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <Settings className="size-4" />
            </Button>
            <GuestModeChip className="rounded-full" />
            <DesktopAppMenu />
            <WindowControls className="ml-1" />
          </div>

          {/* Right: mobile primary action slot + overflow */}
          <div className="desktop-no-drag flex flex-none items-center gap-1 lg:hidden">
            <div ref={setPrimarySlot} className="flex items-center" />
            <Button
              variant="ghost"
              data-topbar-control
              aria-label="更多"
              onClick={() => setIsMoreMenuOpen(true)}
              className="relative size-[44px] shrink-0 rounded-full text-muted-foreground"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </div>
        </header>

        {/* 手机端阶段导航：4 等分、44px、不横滚不换行。写作页不出现（单焦点）。 */}
        {activeTab !== 'writing' && (
          <nav
            aria-label="项目阶段"
            data-mobile-stage-nav
            data-mobile-chrome="stage-nav"
            className="flex flex-none border-b border-border bg-background/80 backdrop-blur-xl lg:hidden"
          >
            <div className="flex h-[44px] w-full items-stretch px-1">
              {projectTabs.map((tab) => {
                const isActive = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    aria-current={isActive ? 'page' : undefined}
                    onMouseEnter={() => prefetchProjectRoute(tab.key)}
                    onFocus={() => prefetchProjectRoute(tab.key)}
                    onClick={() => handleNavigate(tab.path)}
                    className={cn(
                      "relative min-w-0 flex-1 border-b-2 px-1 font-medium outline-none transition-colors",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {/* 根 CSS 的 button { font: inherit } 会盖掉 button 上的字号类，字号写在 span 上 */}
                    <span className="block truncate text-body-sm">{t(tab.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </nav>
        )}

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
      </div>

      {/* 阶段面板：点项目名展开，替代手机端第二层导航 */}
      <Sheet open={isStageMenuOpen} onOpenChange={setIsStageMenuOpen}>
        <SheetContent side="bottom" className="pb-safe">
          <SheetTitle className="px-1 text-sm">切换阶段</SheetTitle>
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
                    'flex h-14 items-center gap-3 rounded-xl px-3 text-sm',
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
        <SheetContent side="bottom" className="pb-safe">
          <SheetTitle className="px-1 text-sm">更多</SheetTitle>
          <div ref={setOverflowSlot} className="flex flex-col" />
          <div className="flex flex-col border-t border-border/40 pt-1">
            {isGuest ? (
              <Link
                to="/auth"
                onClick={() => setIsMoreMenuOpen(false)}
                className="flex h-14 items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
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
                className="flex h-14 items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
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
              className="flex h-14 items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
            >
              <Settings className="size-4 shrink-0" />
              <span className="flex-1 text-left">{t('layout.systemSettings')}</span>
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </WorkspaceChromeProvider>
  )
}
