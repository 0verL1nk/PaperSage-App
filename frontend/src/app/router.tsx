import { VerifyEmailPage } from '@/views/auth/verify-email-page'
import { ForgotPasswordPage } from '@/views/auth/forgot-password-page'
import { ResetPasswordPage } from '@/views/auth/reset-password-page'
import { AdminLayout } from '@/views/admin/AdminLayout'
import { AdminPage } from '@/views/admin/AdminPage'
import { CompileDiagnosticsPage } from '@/views/admin/CompileDiagnosticsPage'
import { AiUsagePage } from '@/views/admin/AiUsagePage'
import type { QueryClient } from '@tanstack/react-query'
import {
  Link,
  Outlet,
  RouterProvider,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { useEffect } from 'react'
import { FileQuestion, TriangleAlert } from 'lucide-react'
import { StateBlock } from '@/components/shared'
import { Button } from '@/components/ui/button'
import { saveLastRoute } from '@/lib/last-route'
import { getDesktopService, onDesktopDeepLink } from '@/lib/desktop'
import { AuthPage } from '@/views/auth/auth-page'
import { GuestWorkspacePage } from '@/views/auth/guest-workspace-page'
import { GuestImportGate } from '@/components/domain/GuestImportGate'
import { MainLayout } from '@/views/layout/MainLayout'
import { WorkspaceLayout } from '@/views/layout/WorkspaceLayout'
import { hasSessionToken, hasWorkspaceSession } from '@/store/session-store'
import { NormsPage } from '@/views/norms/NormsPage'
import { ProjectListPage } from '@/views/projects/ProjectListPage'
import { Skeleton } from '@/components/ui/skeleton'
import { projectRouteChunkImporters } from './project-route-chunks'
// 写作 / 上传 / 准备 / 检查四页依赖 Monaco、react-pdf 等重包；按路由拆包，
// 不让它们进入登录页与项目列表共享的首屏依赖图（HELE-112）。
// importer 与工作台页签预取共用（HELE-115），别在这里另写 import()。
const WritingPage = lazyRouteComponent(projectRouteChunkImporters.writing, 'WritingPage')
const PreparePage = lazyRouteComponent(projectRouteChunkImporters.prepare, 'PreparePage')
const ReviewPage = lazyRouteComponent(projectRouteChunkImporters.review, 'ReviewPage')
const UploadingPage = lazyRouteComponent(projectRouteChunkImporters.uploading, 'UploadingPage')
import { TrashPage } from '@/views/trash/TrashPage'
import { SettingsPage } from '@/views/settings/SettingsPage'

export type AppRouterContext = {
  queryClient: QueryClient
}

// 懒加载路由 chunk 下载期间的就地占位：按工作台「标题栏 + 主栏/侧栏」结构画骨架，
// 让用户在弱网等待里先看到页面形状，而不是一行居中文字（HELE-115）。
// 读屏仍从 role=status 的隐藏文案得知正在加载。
function RoutePending() {
  return (
    <div
      className="flex min-h-[60vh] w-full flex-col gap-4 p-3 sm:p-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">正在加载页面…</span>
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 shrink-0 rounded-2xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-4 w-40 max-w-[60%]" />
          <Skeleton className="h-3 w-24 max-w-[40%]" />
        </div>
        <Skeleton className="h-9 w-24 shrink-0 rounded-lg" />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-3 rounded-xl border border-border/60 p-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-11/12" />
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="mt-6 h-28 w-full rounded-lg sm:h-40" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-10/12" />
        </div>
        <div className="hidden space-y-3 rounded-xl border border-border/60 p-4 lg:block">
          <Skeleton className="h-4 w-1/2" />
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <Skeleton className="size-8 shrink-0 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// 懒加载 chunk 失败（弱网，或发布后旧 hash 地址失效）时不能再落到默认英文错误页，
// 这里给出中文恢复入口；不展示底层报错，避免暴露内部资源地址（HELE-112）。
function RouteError() {
  return (
    <div role="alert" className="flex min-h-[60vh] w-full items-center justify-center px-4 py-10">
      <StateBlock
        icon={TriangleAlert}
        title="页面加载失败"
        description="可能是网络断开，或页面资源暂时没有下载成功。请检查网络连接后重试。"
        action={
          <div className="flex flex-wrap items-center justify-center gap-3">
            {/* 本仓 html 字号 15px，h-11 只有 41.25px；触控目标写死 44px。 */}
            <Button className="h-[44px] px-5" onClick={() => window.location.reload()}>
              重新加载
            </Button>
            <Button asChild variant="outline" className="h-[44px] px-5">
              <Link to="/app/projects">返回项目列表</Link>
            </Button>
          </div>
        }
      />
    </div>
  )
}

// Auth guard function
function requireAuth() {
  if (!hasWorkspaceSession()) {
    throw redirect({
      to: '/auth',
      search: {
        redirect: window.location.pathname,
      },
    })
  }
}

// Root route - entry point
const rootRoute = createRootRouteWithContext<AppRouterContext>()({
  component: () => <><Outlet /><GuestImportGate /><RememberRoute /><DeepLinkRouter /></>,
  notFoundComponent: NotFoundPage,
  beforeLoad: () => {
    // Check session restoration on app load
  },
})

function DeepLinkRouter() {
  const navigate = useNavigate()
  useEffect(() => {
    let alive = true
    const open = (path: string) => {
      const match = /^\/project\/([^/]+)\/(prepare|writing|review)$/.exec(path)
      if (!match) return
      const [, projectId, stage] = match
      const to = stage === 'writing'
        ? '/project/$projectId/writing'
        : stage === 'review' ? '/project/$projectId/review' : '/project/$projectId/prepare'
      void navigate({ to, params: { projectId } })
    }
    void getDesktopService()?.consumeDeepLink().then((path) => {
      if (alive && path) open(path)
    })
    const off = onDesktopDeepLink(open)
    return () => {
      alive = false
      off()
    }
  }, [navigate])
  return null
}

function RememberRoute() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  useEffect(() => {
    saveLastRoute(pathname)
  }, [pathname])
  return null
}

function NotFoundPage() {
  return (
    <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="flex size-16 items-center justify-center rounded-3xl bg-muted">
        <FileQuestion className="size-7 text-muted-foreground" />
      </div>
      <div className="space-y-1">
        <h1 className="text-lg font-semibold text-foreground">页面不存在</h1>
        <p className="text-sm text-muted-foreground">链接可能已失效，或该页面已被移动。</p>
      </div>
      <Link
        to="/app/projects"
        className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
      >
        返回项目列表
      </Link>
    </div>
  )
}

// Index/home route - redirect to projects or auth
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    // Redirect to projects if logged in, otherwise go to auth
    if (hasWorkspaceSession()) {
      throw redirect({ to: '/app/projects' })
    } else {
      throw redirect({ to: '/auth' })
    }
  },
})

// 管理后台：二级导航（系统设置 / 编译错误日志），权限由接口 403 兜底。
const adminLayoutRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/admin',
  component: AdminLayout,
})

const adminSettingsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/',
  component: AdminPage,
})

const adminCompileDiagnosticsRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/compile-diagnostics',
  component: CompileDiagnosticsPage,
})

const adminAiUsageRoute = createRoute({
  getParentRoute: () => adminLayoutRoute,
  path: '/ai-usage',
  component: AiUsagePage,
})

const authVerifyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/verify',
  component: VerifyEmailPage,
})

const authRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth',
  // 登录后回跳：只接受站内路径，AuthPage 会再校验一次。
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  beforeLoad: () => {
    if (hasSessionToken()) {
      throw redirect({ to: '/app/projects' })
    }
  },
  component: AuthPage,
})

// /login、/register 是外部文档与老链接里的旧入口：转到 /auth，并把 ?redirect= 一并带上。
const legacyAuthAliasRoute = (path: '/login' | '/register') =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    beforeLoad: () => {
      throw redirect({ to: '/auth', search: true })
    },
  })

const loginAliasRoute = legacyAuthAliasRoute('/login')
const registerAliasRoute = legacyAuthAliasRoute('/register')

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/forgot-password',
  component: ForgotPasswordPage,
})

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/reset-password',
  component: ResetPasswordPage,
})

// Public entry that activates the browser-local guest workspace.
const guestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/guest',
  beforeLoad: () => {
    if (hasSessionToken()) {
      throw redirect({ to: '/app/projects' })
    }
  },
  component: GuestWorkspacePage,
})

// App layout wrapper for protected routes
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app-layout',
  component: function AppLayout() {
    return (
      <MainLayout>
        <Outlet />
      </MainLayout>
    )
  },
  beforeLoad: () => {
    requireAuth()
  },
})

// /app/projects route
const projectsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/projects',
  component: function Projects() {
    return <ProjectListPage />
  },
})

// /app/norms route - 学术规范库管理
const normsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/norms',
  component: NormsPage,
})

// /app/standards 是历史文档里的旧入口，重定向到真实路径，别让老链接 404。
const standardsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/standards',
  beforeLoad: () => {
    throw redirect({ to: '/app/norms' })
  },
})

// /app/trash route
const trashRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/trash',
  component: function Trash() {
    return <TrashPage />
  },
})

// /app/settings route — ?tab=agent 用于从检查页的「配置自己的模型」直达 AI 助手页签。
const settingsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/settings',
  validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
    tab: typeof search.tab === 'string' && search.tab.trim() ? search.tab.trim() : undefined,
  }),
  component: SettingsPage,
})

// /app/profile redirect to settings
const profileRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/app/profile',
  beforeLoad: () => {
    throw redirect({ to: '/app/settings' })
  },
})

// Project layout wrapper
const projectLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'project-layout',
  component: function ProjectLayout() {
    return (
      <WorkspaceLayout>
        <Outlet />
      </WorkspaceLayout>
    )
  },
  beforeLoad: () => {
    requireAuth()
  },
})

// Project root route — start with research preparation.
const projectRootRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/project/$projectId/prepare', params })
  },
})

// Project uploading route
const projectUploadingRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/uploading',
  component: UploadingPage,
})

// Project writing route
// 检查页的「定位到该行」用 ?file=&line= 打开对应文件；参数非法时按普通打开处理。
const projectWritingRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/writing',
  validateSearch: (search: Record<string, unknown>): { file?: string; line?: number } => {
    const file = typeof search.file === 'string' && search.file.trim() ? search.file : undefined
    const raw = typeof search.line === 'string' ? Number(search.line) : search.line
    const line = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : undefined
    return { file, line }
  },
  component: WritingPage,
})

const projectPrepareRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/prepare',
  component: PreparePage,
})

const projectReviewRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/review',
  component: ReviewPage,
})

// Redirect old planned URLs into the current three-stage workflow.
const projectClassifyingRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/classifying',
  beforeLoad: ({ params }) => { throw redirect({ to: '/project/$projectId/prepare', params }) },
})

const projectLogicChainRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/logic-chain',
  beforeLoad: ({ params }) => { throw redirect({ to: '/project/$projectId/prepare', params }) },
})

const projectGeneratingRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/project/$projectId/generating',
  beforeLoad: ({ params }) => { throw redirect({ to: '/project/$projectId/prepare', params }) },
})

// Build route tree
export const routeTree = rootRoute.addChildren([
  indexRoute,
  authVerifyRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  authRoute,
  loginAliasRoute,
  registerAliasRoute,
  guestRoute,
appLayoutRoute.addChildren([projectsRoute, normsRoute, standardsRoute, trashRoute, settingsRoute, profileRoute, adminLayoutRoute.addChildren([adminSettingsRoute, adminCompileDiagnosticsRoute, adminAiUsageRoute])]),
  projectLayoutRoute.addChildren([
    projectRootRoute,
    projectPrepareRoute,
    projectUploadingRoute,
    projectWritingRoute,
    projectReviewRoute,
    projectClassifyingRoute,
    projectLogicChainRoute,
    projectGeneratingRoute,
  ]),
])

export const router = createRouter({
  routeTree,
  context: {
    queryClient: undefined as never,
  },
  defaultPreload: 'intent',
  defaultPendingComponent: RoutePending,
  defaultErrorComponent: RouteError,
  // Global not found handler
  notFoundMode: 'root',
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

export function AppRouterProvider({ queryClient }: AppRouterContext) {
  return <RouterProvider router={router} context={{ queryClient }} />
}

export function getPlannedRouteGroups() {
  return {
    public: ['/', '/auth'],
    main: ['/app/norms', '/app/trash', '/app/profile', '/app/settings'],
    project: [
      '/project/:projectId',
      '/project/:projectId/prepare',
      '/project/:projectId/uploading',
      '/project/:projectId/writing',
      '/project/:projectId/review',
    ],
  } as const
}
