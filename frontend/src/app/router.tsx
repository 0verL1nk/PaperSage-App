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
  type ErrorComponentProps,
} from '@tanstack/react-router'
import { useEffect } from 'react'
import { FileQuestion } from 'lucide-react'
import { saveLastRoute } from '@/lib/last-route'
import { getDesktopService, onDesktopDeepLink } from '@/lib/desktop'
import { GuestImportGate } from '@/components/domain/GuestImportGate'
import { ErrorState } from '@/components/shared/state-block'
import { hasSessionToken, hasWorkspaceSession } from '@/store/session-store'

// 路由级懒加载：Monaco / PDF / DOCX 等重型页面不再进首屏入口包。
// 首屏直接可达的登录页与项目列表保持同步引入，避免首屏多一次 chunk 往返。
import { AuthPage } from '@/views/auth/auth-page'
import { ProjectListPage } from '@/views/projects/ProjectListPage'
import { MainLayout } from '@/views/layout/MainLayout'
import { WorkspaceLayout } from '@/views/layout/WorkspaceLayout'
const VerifyEmailPage = lazyRouteComponent(() => import('@/views/auth/verify-email-page'), 'VerifyEmailPage')
const ForgotPasswordPage = lazyRouteComponent(() => import('@/views/auth/forgot-password-page'), 'ForgotPasswordPage')
const ResetPasswordPage = lazyRouteComponent(() => import('@/views/auth/reset-password-page'), 'ResetPasswordPage')
const GuestWorkspacePage = lazyRouteComponent(() => import('@/views/auth/guest-workspace-page'), 'GuestWorkspacePage')
const AdminLayout = lazyRouteComponent(() => import('@/views/admin/AdminLayout'), 'AdminLayout')
const AdminPage = lazyRouteComponent(() => import('@/views/admin/AdminPage'), 'AdminPage')
const CompileDiagnosticsPage = lazyRouteComponent(() => import('@/views/admin/CompileDiagnosticsPage'), 'CompileDiagnosticsPage')
const AiUsagePage = lazyRouteComponent(() => import('@/views/admin/AiUsagePage'), 'AiUsagePage')
const NormsPage = lazyRouteComponent(() => import('@/views/norms/NormsPage'), 'NormsPage')
const PreparePage = lazyRouteComponent(() => import('@/views/projects/PreparePage'), 'PreparePage')
const WritingPage = lazyRouteComponent(() => import('@/views/projects/WritingPage'), 'WritingPage')
const ReviewPage = lazyRouteComponent(() => import('@/views/projects/ReviewPage'), 'ReviewPage')
const UploadingPage = lazyRouteComponent(() => import('@/views/uploading/UploadingPage'), 'UploadingPage')
const TrashPage = lazyRouteComponent(() => import('@/views/trash/TrashPage'), 'TrashPage')
const SettingsPage = lazyRouteComponent(() => import('@/views/settings/SettingsPage'), 'SettingsPage')

export type AppRouterContext = {
  queryClient: QueryClient
}

// 懒加载路由 chunk 下载期间的就地占位；没有它，懒组件挂起时路由会缺少 Suspense 边界。
function RoutePending() {
  return (
    <div
      className="flex min-h-[40vh] w-full items-center justify-center gap-3 text-sm text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      <span
        className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
        aria-hidden="true"
      />
      正在加载页面…
    </div>
  )
}

// 懒加载 chunk 拉取失败（弱网、或发版后旧 chunk 已被删除）时，默认兜底是英文
// "Something went wrong!"，用户既看不懂也找不到重试入口。
function RouteError({ error }: ErrorComponentProps) {
  return (
    <ErrorState
      title="页面加载失败"
      description="网络中断或版本已更新，导致页面资源没有加载成功。请检查网络后重新加载。"
      details={error instanceof Error ? error.message : String(error)}
      retryLabel="重新加载"
      onRetry={() => window.location.reload()}
      className="m-8"
    />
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
  beforeLoad: () => {
    if (hasSessionToken()) {
      throw redirect({ to: '/app/projects' })
    }
  },
  component: AuthPage,
})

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
const routeTree = rootRoute.addChildren([
  indexRoute,
  authVerifyRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  authRoute,
  guestRoute,
appLayoutRoute.addChildren([projectsRoute, normsRoute, trashRoute, settingsRoute, profileRoute, adminLayoutRoute.addChildren([adminSettingsRoute, adminCompileDiagnosticsRoute, adminAiUsageRoute])]),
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
  // 懒加载 chunk 的等待与失败兜底：不设这两个组件时，Suspense 的 fallback 为 null，
  // 弱网下切换路由 / 发版后旧 chunk 失效都会回到「白屏」。
  defaultPendingComponent: RoutePending,
  defaultErrorComponent: RouteError,
  defaultPendingMs: 200,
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
