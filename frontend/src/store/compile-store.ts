import { create } from 'zustand'

import type { CompileIssue } from '@/lib/latex/compile-log'
import type {
  BrowserCompileTimings,
  BrowserLatexProgress,
  BrowserLatexResourceEvent,
} from '@/lib/latex/swiftlatex-browser-compiler'

/** Where a project's browser compile stands. success/failed/cancelled are terminal. */
export type CompilePhase = 'preparing' | 'compiling' | 'uploading' | 'success' | 'failed' | 'cancelled'

/** 粒度更细的阶段：进度视图据此高亮步骤；prepare/upload 由管理器写入，其余来自引擎事件。 */
export type CompileStage = 'prepare' | BrowserLatexProgress['stage'] | 'upload'

/** 失败诊断的异步上报状态；null = 本次编译没有触发上报（成功/取消）。 */
export type DiagnosticStatus = 'pending' | 'sent' | 'failed'

export type BrowserEngineLicense = NonNullable<Extract<BrowserLatexProgress, { stage: 'convert' }>['license']>

/** 完整耗时 = 引擎侧分阶段耗时 + 管理器侧的准备、任务创建与上传。 */
export interface CompileTimings extends BrowserCompileTimings {
  totalMs: number
  prepareMs: number
  jobCreateMs: number
  uploadMs: number
}

/** A finished PDF whose server upload failed; kept so retry does not recompile. */
export interface PendingBrowserUpload {
  jobId: string
  pdf: Uint8Array
  logs: string
}

export interface ProjectCompileState {
  phase: CompilePhase
  projectName: string
  jobId: string | null
  buildId: string | null
  progressMessage: string | null
  /** 当前阶段（进度视图高亮用）与编译开始时间（实时耗时）。 */
  stage: CompileStage
  startedAt: number
  /** null=尚未走到格式阶段；false=首次冷编译；true=命中浏览器格式缓存。 */
  formatCacheHit: boolean | null
  /** 当前排版遍数；只在 compile 阶段的引擎事件里设置。 */
  pass: { index: number; total: number } | null
  /** 本机上次同类编译的总耗时；仅用于「按上次估算」，没有历史时为 null。 */
  lastCompileMs: number | null
  /** 成功的编译才写入，供预览区折叠展示。 */
  timings: CompileTimings | null
  license: BrowserEngineLicense | null
  resources: Record<string, BrowserLatexResourceEvent>
  /** Latest PDF compiled in this session, so the preview survives leaving the page. */
  pdf: Uint8Array | null
  /** Mapping that belongs to `pdf`; null when this build produced none. */
  synctex: Uint8Array | null
  error: string | null
  logs: string | null
  warning: string | null
  /** 解析出的错误/警告（只定位，不解读）；解析失败时为空数组。 */
  issues: CompileIssue[]
  /** 本次编译的入口文件与编译器；AI 诊断必须带上编译当时的取值。 */
  rootFile: string | null
  compiler: string | null
  pendingUpload: PendingBrowserUpload | null
  retryingUpload: boolean
  diagnosticStatus: DiagnosticStatus | null
  /** 服务端返回的诊断编号；上报成功后展示给用户便于反馈。 */
  diagnosticId: string | null
}

const ACTIVE_PHASES: ReadonlySet<CompilePhase> = new Set(['preparing', 'compiling', 'uploading'])

export function isCompileActive(phase: CompilePhase | undefined): boolean {
  return phase !== undefined && ACTIVE_PHASES.has(phase)
}

function freshCompileState(projectName: string): ProjectCompileState {
  return {
    phase: 'preparing',
    projectName,
    jobId: null,
    buildId: null,
    progressMessage: '正在保存并读取项目文件',
    stage: 'prepare',
    startedAt: Date.now(),
    formatCacheHit: null,
    pass: null,
    lastCompileMs: null,
    timings: null,
    license: null,
    resources: {},
    pdf: null,
    synctex: null,
    error: null,
    logs: null,
    warning: null,
    issues: [],
    rootFile: null,
    compiler: null,
    pendingUpload: null,
    retryingUpload: false,
    diagnosticStatus: null,
    diagnosticId: null,
  }
}

interface CompileStoreState {
  /** Compile state per project; the manager owns writes, the page reads. */
  projects: Record<string, ProjectCompileState>
  /** The writing page currently on screen — decides whether a finish needs a toast. */
  activeWritingProjectId: string | null
  begin: (projectId: string, projectName: string) => void
  patch: (projectId: string, patch: Partial<ProjectCompileState>) => void
  setActiveWritingProject: (projectId: string | null) => void
  reset: () => void
}

export const useCompileStore = create<CompileStoreState>()((set) => ({
  projects: {},
  activeWritingProjectId: null,
  begin: (projectId, projectName) => set((state) => ({
    projects: { ...state.projects, [projectId]: freshCompileState(projectName) },
  })),
  patch: (projectId, patch) => set((state) => {
    const current = state.projects[projectId]
    if (!current) return state
    return { projects: { ...state.projects, [projectId]: { ...current, ...patch } } }
  }),
  setActiveWritingProject: (projectId) => set({ activeWritingProjectId: projectId }),
  reset: () => set({ projects: {}, activeWritingProjectId: null }),
}))

/** True while leaving the page would lose a running compile or an unsaved PDF. */
export function hasUnfinishedCompile(state: Pick<CompileStoreState, 'projects'>): boolean {
  return Object.values(state.projects).some((project) =>
    isCompileActive(project.phase) || project.pendingUpload !== null)
}
