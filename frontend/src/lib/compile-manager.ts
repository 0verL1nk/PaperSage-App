import { toast } from 'sonner'

import { isDesktop, notifyWhenBackground } from '@/lib/desktop'
import browserEngineManifest from '@/lib/latex/browser-engine-manifest.json'
import { classifyCompileFailure, isLatexAuxiliaryFile } from '@/lib/latex/compile-error'
import { parseLatexLog, type CompileIssue } from '@/lib/latex/compile-log'
import { MAX_DIAGNOSTIC_MESSAGE_CHARS } from '@/lib/latex/diagnostic-redaction'
import { redactDiagnosticLog, redactDiagnosticMessage } from '@/lib/latex/diagnostic-redaction'
import { compileHistoryKey, readCompileHistory, saveCompileHistory } from '@/lib/latex/compile-history'
import { compileLatexInBrowser } from '@/lib/latex/swiftlatex-browser-compiler'
import type {
  BrowserCompileTimings,
  BrowserLatexFile,
  BrowserLatexProgress,
} from '@/lib/latex/swiftlatex-browser-compiler'
import {
  BROWSER_COMPILE_HEARTBEAT_MS,
  cancelCompile,
  createBrowserCompileJob,
  reportBrowserCompileFailure,
  sendBrowserCompileHeartbeat,
  uploadBrowserCompileResult,
} from '@/services/latex-api'
import {
  reportCompileDiagnostic,
  type CompileDiagnosticPayload,
  type DiagnosticFailureStage,
} from '@/services/diagnostics-api'
import { FrontendApiError } from '@/services/errors'
import {
  hasUnfinishedCompile,
  useCompileStore,
  type CompileTimings,
  type PendingBrowserUpload,
  type ProjectCompileState,
} from '@/store/compile-store'

/**
 * Module-level owner of the browser compile. It lives outside React so that
 * routing away from the writing page never aborts the Web Worker or drops the
 * progress/result; only `cancelProjectCompile` stops a running compile.
 */

export interface StartCompileOptions {
  projectId: string
  projectName: string
  rootFile: string
  compiler: string
  isGuest: boolean
  /** Saves pending edits and snapshots every project file; may outlive the page. */
  prepare: (signal: AbortSignal) => Promise<BrowserLatexFile[]>
}

export type StartCompileResult =
  | { ok: true; done: Promise<void> }
  | { ok: false; reason: 'busy'; busyProjectId: string }

/** One browser compile at a time: two engines on a student laptop is an OOM risk. */
let running: { projectId: string; controller: AbortController } | null = null

function patch(projectId: string, value: Partial<ProjectCompileState>): void {
  useCompileStore.getState().patch(projectId, value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** 解析失败不得影响编译结果展示：退化为空列表，原始日志仍然可看。 */
function parseIssues(logs: string | null, projectFiles: string[], rootFile: string): CompileIssue[] {
  if (!logs) return []
  try {
    return parseLatexLog({ log: logs, projectFiles, rootFile })
  } catch {
    return []
  }
}

function waitForAbortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('编译已取消', 'AbortError'))
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      cleanup()
      reject(new DOMException('编译已取消', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      (value) => { cleanup(); resolve(value) },
      (error: unknown) => { cleanup(); reject(error) },
    )
  })
}

/** Cross-page notice; the writing page of this project shows the inline state instead. */
function notifyAway(projectId: string, kind: 'success' | 'error', title: string, description?: string): void {
  const state = useCompileStore.getState()
  if (state.activeWritingProjectId === projectId) return
  const name = state.projects[projectId]?.projectName ?? '论文'
  const text = `《${name}》${title}`
  if (kind === 'success') toast.success(text, description ? { description } : undefined)
  else toast.error(text, description ? { description } : undefined)
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/** 引擎结果缺失时的兜底，保证界面统计字段永远齐全。 */
const EMPTY_ENGINE_TIMINGS: BrowserCompileTimings = {
  engineMs: 0,
  formatMs: 0,
  formatCached: false,
  resourceMs: 0,
  resources: {
    format: { loaded: 0, cached: 0, bytes: 0, ms: 0 },
    document: { loaded: 0, cached: 0, bytes: 0, ms: 0 },
  },
  passes: [],
  convertMs: 0,
  synctexMs: 0,
}

function collectClientEnv(): CompileDiagnosticPayload['client_env'] {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const deviceMemory = (nav as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory
  return {
    user_agent: nav?.userAgent ?? '',
    platform: nav?.platform ?? '',
    language: nav?.language ?? '',
    hardware_concurrency: nav?.hardwareConcurrency ?? 0,
    device_memory_gb: typeof deviceMemory === 'number' ? Math.round(deviceMemory) : 0,
    online: nav?.onLine !== false,
  }
}

interface DiagnosticContext {
  projectId: string
  stage: DiagnosticFailureStage
  startedAt: number
  resourceProfile: string | null
  projectFiles: string[]
  isGuest: boolean
  compiler: string
  error: unknown
  message: string
}

/** 失败子步骤会把原因包一层（如「准备编译时读取文件 X 失败」）；诊断要拿回原始错误。 */
function diagnosticOrigin(error: unknown): unknown {
  let current: unknown = error
  let apiError: FrontendApiError | null = null
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof FrontendApiError && !apiError) apiError = current
    if (!current.cause || current.cause === current) break
    current = current.cause
  }
  return apiError ?? current
}

function diagnosticHttpStatus(error: unknown): number | null {
  const origin = diagnosticOrigin(error)
  return origin instanceof FrontendApiError ? origin.status ?? null : null
}

/** 面向用户的兜底文案会丢掉后端原因；诊断保留原始 info、返回码与 HTTP 状态（HELE-63）。 */
function diagnosticErrorMessage(
  kind: ReturnType<typeof classifyCompileFailure>,
  message: string,
  error: unknown,
): string {
  const base = redactDiagnosticMessage(kind, message)
  const origin = diagnosticOrigin(error)
  if (!(origin instanceof FrontendApiError)) return base
  const details = [
    origin.info,
    origin.kind === 'backend' && typeof origin.code === 'number' ? `后端返回码 ${origin.code}` : '',
    typeof origin.status === 'number' ? `HTTP ${origin.status}` : '',
  ].filter(Boolean).join('；')
  if (!details || base.includes(details)) return base
  return Array.from(`${base}（原始错误：${details}）`).slice(0, MAX_DIAGNOSTIC_MESSAGE_CHARS).join('')
}

/** 5xx / 后端返回码 ≥500 属于服务不可用，比 unknown 更能指导排查。 */
function isServerFailure(error: unknown): boolean {
  const origin = diagnosticOrigin(error)
  if (!(origin instanceof FrontendApiError)) return false
  return (origin.status ?? 0) >= 500 || (origin.kind === 'backend' && (origin.code ?? 0) >= 500)
}

/**
 * 异步上报脱敏诊断：不 await、失败静默，绝不干扰主编译错误展示。
 * 用户主动取消不算故障，调用方不会走到这里。
 */
async function reportFailureDiagnostic(context: DiagnosticContext): Promise<void> {
  const { projectId } = context
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    patch(projectId, { diagnosticStatus: 'failed', diagnosticId: null })
    return
  }
  patch(projectId, { diagnosticStatus: 'pending', diagnosticId: null })

  const state = useCompileStore.getState().projects[projectId]
  // 404/缺失只说明 TeX 探测了可选文件，辅助文件每遍都会重新生成：都不算资源故障（HELE-63）。
  const resources = Object.values(state?.resources ?? {})
    .filter((resource) => resource.state === 'failed' || resource.state === 'cacheWarning')
    .filter((resource) => !isLatexAuxiliaryFile(resource.name))
    .slice(0, 20)
    .map((resource) => ({
      kind: resource.kind,
      name: resource.name,
      state: resource.state,
      status: resource.status,
      error: resource.error,
    }))
  const hasBlockingResourceFailure = resources.some((resource) => resource.state === 'failed')
  let failureKind = classifyCompileFailure(context.message, context.message, hasBlockingResourceFailure)
  if (failureKind === 'unknown' && isServerFailure(context.error)) failureKind = 'service'
  // 后端诊断枚举没有 bibtex；对上报按 latex 归类，界面仍用更精确的 bibtex 文案。
  const diagnosticKind: CompileDiagnosticPayload['failure_kind'] =
    failureKind === 'bibtex' ? 'latex' : failureKind
  const payload: CompileDiagnosticPayload = {
    compile_job_id: state?.jobId ?? undefined,
    project_id: context.isGuest ? undefined : projectId,
    client_kind: isDesktop() ? 'desktop' : 'web',
    engine: context.compiler,
    engine_version: browserEngineManifest.engineVersion,
    resource_profile: context.resourceProfile ?? undefined,
    failure_kind: diagnosticKind,
    failure_stage: context.stage,
    duration_ms: Math.max(0, Math.round(nowMs() - context.startedAt)),
    http_status: diagnosticHttpStatus(context.error),
    error_message: diagnosticErrorMessage(diagnosticKind, context.message, context.error),
    log_excerpt: diagnosticKind === 'latex' ? redactDiagnosticLog(context.message, context.projectFiles) : '',
    failed_resources: resources,
    client_env: collectClientEnv(),
  }
  try {
    const created = await reportCompileDiagnostic(payload)
    patch(projectId, { diagnosticStatus: 'sent', diagnosticId: created.id })
  } catch {
    patch(projectId, { diagnosticStatus: 'failed' })
  }
}

async function runCompile(options: StartCompileOptions, controller: AbortController): Promise<void> {
  const { projectId, rootFile, compiler, isGuest } = options
  let jobId: string | null = null
  let compiled: PendingBrowserUpload | null = null
  let heartbeat: number | null = null
  const startedAt = nowMs()
  let stage: DiagnosticFailureStage = 'prepare'
  let resourceProfile: string | null = null
  let projectFiles: string[] = []
  let prepareMs = 0
  let jobCreateMs = 0
  const buildTimings = (engineTimings: BrowserCompileTimings | undefined, uploadMs: number): CompileTimings => ({
    ...(engineTimings ?? EMPTY_ENGINE_TIMINGS),
    totalMs: Math.max(0, Math.round(nowMs() - startedAt)),
    prepareMs: Math.round(prepareMs),
    jobCreateMs: Math.round(jobCreateMs),
    uploadMs: Math.round(uploadMs),
  })
  const recordHistory = (timings: CompileTimings): void => {
    if (!resourceProfile) return
    saveCompileHistory(compileHistoryKey(projectId, compiler, resourceProfile), timings.totalMs)
  }
  try {
    const prepareStartedAt = nowMs()
    const files = await waitForAbortable(options.prepare(controller.signal), controller.signal)
    prepareMs = nowMs() - prepareStartedAt
    projectFiles = files.map((file) => file.path)
    if (controller.signal.aborted) throw new DOMException('编译已取消', 'AbortError')

    if (!isGuest) {
      stage = 'job_create'
      const jobStartedAt = nowMs()
      const request = createBrowserCompileJob(projectId, rootFile, compiler)
      let created: { job_id: string }
      try {
        created = await waitForAbortable(request, controller.signal)
      } catch (error) {
        if (controller.signal.aborted) {
          void request
            .then((job) => cancelCompile(projectId, job.job_id))
            .catch((cancelError: unknown) => {
              toast.error('浏览器编译已停止，但服务端任务取消失败', {
                description: errorMessage(cancelError),
              })
            })
        }
        throw error
      }
      jobId = created.job_id
      jobCreateMs = nowMs() - jobStartedAt
      patch(projectId, { jobId })
      // Tell the server the tab is still alive so a long compile is not
      // mistaken for an abandoned job.
      heartbeat = window.setInterval(() => {
        void sendBrowserCompileHeartbeat(projectId, jobId!).catch(() => {
          // Liveness only: a missed beat must not interrupt a running compile.
        })
      }, BROWSER_COMPILE_HEARTBEAT_MS)
    }

    patch(projectId, { phase: 'compiling', stage: 'engine' })
    stage = 'compile'

    const result = await compileLatexInBrowser(files, rootFile, compiler, {
      signal: controller.signal,
      onDiagnosticContext: (context) => {
        resourceProfile = context.resourceProfile
        // 估算只用本机真实历史；profile 变了说明资源环境变了，旧数字不再可用。
        const history = readCompileHistory(compileHistoryKey(projectId, compiler, context.resourceProfile))
        patch(projectId, { lastCompileMs: history?.totalMs ?? null })
      },
      onProgress: (progress: BrowserLatexProgress) => {
        const next: Partial<ProjectCompileState> = { progressMessage: progress.message, stage: progress.stage }
        if (progress.stage === 'format') next.formatCacheHit = progress.cached
        if (progress.stage === 'compile') next.pass = { index: progress.pass, total: progress.totalPasses }
        if (progress.stage === 'convert' && progress.license) next.license = progress.license
        patch(projectId, next)
        if (progress.stage === 'resource') {
          const resources = useCompileStore.getState().projects[projectId]?.resources ?? {}
          patch(projectId, {
            resources: { ...resources, [`${progress.resource.kind}:${progress.resource.name}`]: progress.resource },
          })
        }
      },
    })

    patch(projectId, {
      pdf: result.pdf,
      synctex: result.synctex,
      logs: result.log,
      issues: parseIssues(result.log, projectFiles, rootFile),
      warning: result.log.includes('did not stabilize')
        ? '编译已达到既有多遍上限，参考文献或交叉引用可能尚未稳定；请检查 PDF 中的引用编号。'
        : null,
    })

    if (!jobId) {
      const timings = buildTimings(result.timings, 0)
      recordHistory(timings)
      patch(projectId, {
        phase: 'success',
        progressMessage: 'PDF 已生成（游客模式，仅保留在当前浏览器）',
        timings,
      })
      void notifyWhenBackground('编译完成', 'PDF 已生成')
      notifyAway(projectId, 'success', 'PDF 编译完成', '打开撰写页即可查看和下载。')
      return
    }

    compiled = { jobId, pdf: result.pdf, logs: result.log }
    patch(projectId, {
      phase: 'uploading',
      stage: 'upload',
      pendingUpload: compiled,
      progressMessage: 'PDF 已生成，正在上传到对象存储并保存编译记录',
    })
    if (controller.signal.aborted) throw new DOMException('编译已取消', 'AbortError')
    stage = 'upload'
    const uploadStartedAt = nowMs()
    const uploaded = await uploadBrowserCompileResult(projectId, jobId, result.pdf, result.log)
    const timings = buildTimings(result.timings, nowMs() - uploadStartedAt)
    recordHistory(timings)
    patch(projectId, {
      phase: 'success',
      pendingUpload: null,
      buildId: uploaded.build_id,
      progressMessage: 'PDF 已保存',
      timings,
    })
    void notifyWhenBackground('编译完成', 'PDF 已生成')
    notifyAway(projectId, 'success', 'PDF 编译完成', '打开撰写页即可查看和下载。')
  } catch (error) {
    if (controller.signal.aborted || isAbort(error)) {
      patch(projectId, {
        phase: 'cancelled',
        progressMessage: '编译已取消',
        error: null,
        logs: null,
        issues: [],
        pendingUpload: null,
      })
      return
    }
    const message = errorMessage(error) || '浏览器编译失败'
    const failureLogs = compiled?.logs ?? message
    patch(projectId, {
      phase: 'failed',
      error: compiled
        ? `PDF 已在浏览器生成，但上传或保存编译记录失败：${message}`
        : message,
      logs: failureLogs,
      issues: parseIssues(failureLogs, projectFiles, rootFile),
    })
    if (jobId && !compiled) {
      try {
        await reportBrowserCompileFailure(projectId, jobId, message, message)
      } catch (reportError) {
        patch(projectId, {
          error: `${message}\n\n保存失败记录时也发生错误：${errorMessage(reportError)}`,
        })
      }
    }
    void reportFailureDiagnostic({
      projectId, stage, startedAt, resourceProfile, projectFiles, isGuest, compiler, error, message,
    })
    void notifyWhenBackground('编译失败', message)
    notifyAway(projectId, 'error', '编译失败', message)
  } finally {
    if (heartbeat !== null) window.clearInterval(heartbeat)
    if (running?.controller === controller) running = null
  }
}

export function startCompile(options: StartCompileOptions): StartCompileResult {
  if (running) return { ok: false, reason: 'busy', busyProjectId: running.projectId }
  const controller = new AbortController()
  running = { projectId: options.projectId, controller }
  useCompileStore.getState().begin(options.projectId, options.projectName)
  // AI 诊断要带上「编译当时」的入口与编译器：用户随后切换下拉框不应改变请求含义。
  patch(options.projectId, { rootFile: options.rootFile, compiler: options.compiler })
  return { ok: true, done: runCompile(options, controller) }
}

export async function cancelProjectCompile(projectId: string): Promise<void> {
  if (!running || running.projectId !== projectId) return
  const state = useCompileStore.getState().projects[projectId]
  if (!state || state.phase === 'uploading') return
  running.controller.abort()
  patch(projectId, { progressMessage: '正在停止浏览器引擎并取消编译任务' })
  if (!state.jobId) return
  try {
    await cancelCompile(projectId, state.jobId)
  } catch (error) {
    patch(projectId, { error: `本地编译已停止，但未能同步取消服务端任务：${errorMessage(error)}` })
  }
}

export async function retryBrowserUpload(projectId: string): Promise<void> {
  const state = useCompileStore.getState().projects[projectId]
  const pending = state?.pendingUpload
  if (!pending || state.retryingUpload) return
  patch(projectId, { retryingUpload: true, error: null, progressMessage: '正在重试上传已生成的 PDF' })
  try {
    const uploaded = await uploadBrowserCompileResult(projectId, pending.jobId, pending.pdf, pending.logs)
    patch(projectId, {
      phase: 'success',
      pendingUpload: null,
      buildId: uploaded.build_id,
      progressMessage: 'PDF 已保存',
      retryingUpload: false,
      // issues 在生成 PDF 那一步已按同一份日志解析过，重试上传不改变结果。
    })
    void notifyWhenBackground('编译完成', 'PDF 已生成')
    notifyAway(projectId, 'success', 'PDF 编译完成', '打开撰写页即可查看和下载。')
  } catch (error) {
    patch(projectId, {
      retryingUpload: false,
      error: `PDF 已生成，但上传仍未成功；可以重试上传，无需重新编译：${errorMessage(error)}`,
      logs: pending.logs,
    })
  }
}

// Background tabs throttle timers; catch up on the heartbeat as soon as the tab
// is visible again so the server never judges a live compile abandoned.
function heartbeatNow(): void {
  if (!running) return
  const { projectId } = running
  const jobId = useCompileStore.getState().projects[projectId]?.jobId
  if (jobId) void sendBrowserCompileHeartbeat(projectId, jobId).catch(() => undefined)
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') heartbeatNow()
  })
}

// Warn before closing the tab while a compile runs or a PDF has not been saved yet.
let unloadGuardBound = false
function onBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault()
  event.returnValue = '编译仍在进行中，离开页面会丢失进度。'
}
useCompileStore.subscribe((state) => {
  const needed = hasUnfinishedCompile(state)
  if (needed === unloadGuardBound) return
  unloadGuardBound = needed
  if (needed) window.addEventListener('beforeunload', onBeforeUnload)
  else window.removeEventListener('beforeunload', onBeforeUnload)
})
