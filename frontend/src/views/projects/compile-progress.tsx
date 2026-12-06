import { useEffect, useState } from 'react'
import { Check, ExternalLink, Loader2, Square } from 'lucide-react'

import { StateBlock } from '@/components/shared'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { BrowserEngineLicense, CompileStage, CompileTimings, ProjectCompileState } from '@/store/compile-store'

/** 粗阶段：细粒度引擎事件映射到这里，避免资源事件让高亮来回跳。 */
const STEPS: ReadonlyArray<{ label: string; stages: readonly CompileStage[] }> = [
  { label: '准备项目文件', stages: ['prepare'] },
  { label: '启动引擎并准备格式', stages: ['engine', 'format'] },
  { label: '下载宏包与字体', stages: ['resource'] },
  { label: '排版并生成 PDF', stages: ['compile', 'convert'] },
  { label: '保存编译结果', stages: ['upload'] },
]

function stepIndex(stage: CompileStage): number {
  const index = STEPS.findIndex((step) => step.stages.includes(stage))
  return index === -1 ? 0 : index
}

function formatElapsed(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const paddedSeconds = String(seconds).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`
}

function formatDurationMs(ms: number): string {
  return ms < 1000 ? '不到 1 秒' : formatElapsed(Math.round(ms / 1000))
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** 引擎许可证链接：进度视图与上传横幅共用，满足第三方许可展示要求。 */
export function EngineLicenseLinks({ license }: { license: BrowserEngineLicense | null }) {
  if (!license) return null
  return (
    <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      <span>{license.name} · {license.spdx}</span>
      <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={license.licenseUrl} target="_blank" rel="noreferrer">
        引擎许可证 <ExternalLink size={11} />
      </a>
      <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={license.sourceUrl} target="_blank" rel="noreferrer">
        上游源码 <ExternalLink size={11} />
      </a>
      <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={license.thirdPartyNoticesUrl} target="_blank" rel="noreferrer">
        第三方许可 <ExternalLink size={11} />
      </a>
    </div>
  )
}

/**
 * 成功编译后的分阶段耗时。全部来自本次真实计时，用于判断首次准备的瓶颈
 * 和安排演示前的预热，不做任何推测。
 */
export function CompileTimingSummary({ timings, isMobile = false }: { timings: CompileTimings | null; isMobile?: boolean }) {
  if (!timings || timings.totalMs <= 0) return null
  const rows: Array<{ label: string; value: string }> = []
  const add = (label: string, ms: number) => {
    if (ms > 0) rows.push({ label, value: formatDurationMs(ms) })
  }
  add('准备项目文件', timings.prepareMs)
  add('创建编译任务', timings.jobCreateMs)
  add('启动引擎', timings.engineMs)
  add(`格式文件（${timings.formatCached ? '命中缓存' : '首次生成'}）`, timings.formatMs)
  add('资源下载', timings.resourceMs)
  if (timings.passes.length > 0) {
    rows.push({
      label: `排版（${timings.passes.length} 遍）`,
      value: formatDurationMs(timings.passes.reduce((total, pass) => total + pass, 0)),
    })
  }
  add('PDF 转换', timings.convertMs)
  add('读取定位数据', timings.synctexMs)
  add('上传保存', timings.uploadMs)

  const formatPhase = timings.resources.format
  const documentPhase = timings.resources.document
  const phaseText = (label: string, phase: { loaded: number; bytes: number }) =>
    phase.loaded > 0 ? `${label} ${phase.loaded} 项${phase.bytes > 0 ? `（${formatBytes(phase.bytes)}）` : ''}` : ''
  const resourceDetail = [
    phaseText('格式阶段', formatPhase),
    phaseText('文档阶段', documentPhase),
    formatPhase.cached + documentPhase.cached > 0 ? `本机缓存 ${formatPhase.cached + documentPhase.cached} 项` : '',
  ].filter(Boolean).join('，')

  return (
    <details
      data-testid="compile-timing-summary"
      className="mx-auto max-w-2xl rounded-lg border border-border/50 bg-background/90 px-3 py-2 text-sm shadow-sm backdrop-blur"
    >
      <summary className={cn(
        'cursor-pointer select-none text-xs text-muted-foreground transition-colors hover:text-foreground',
        isMobile && 'flex min-h-[44px] items-center',
      )}>
        本次编译耗时 <span className="font-medium tabular-nums text-foreground">{formatDurationMs(timings.totalMs)}</span>
      </summary>
      <dl className="mt-2 space-y-1 text-[11px]">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="tabular-nums text-foreground">{row.value}</dd>
          </div>
        ))}
        {resourceDetail && <div className="pt-1 text-muted-foreground">资源：{resourceDetail}</div>}
      </dl>
      <p className="mt-2 text-[10px] text-muted-foreground">数据来自本次编译的真实计时；演示前可据此预留预热时间。</p>
    </details>
  )
}

interface CompileProgressProps {
  state: ProjectCompileState
  /** 预览区已有旧版 PDF 时，明确告知会被本次结果替换。 */
  hasPreviousPdf: boolean
  onCancel: () => void
}

/** 编译中的预览区：真实阶段进度 + 已用时 + 本机历史估算 + 取消入口。 */
export function CompileProgress({ state, hasPreviousPdf, onCancel }: CompileProgressProps) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const elapsedSeconds = Math.max(0, Math.floor((now - state.startedAt) / 1000))
  const activeStep = stepIndex(state.stage)
  const resources = Object.values(state.resources)
  const loadedCount = resources.filter((resource) => resource.state === 'loaded' || resource.state === 'cacheWarning').length
  const cachedCount = resources.filter((resource) => resource.state === 'loaded' && resource.cached).length
  const networkCount = Math.max(0, loadedCount - cachedCount)
  const loadedBytes = resources.reduce((total, resource) => total + (resource.bytes ?? 0), 0)
  const loadingNames = resources.filter((resource) => resource.state === 'loading').map((resource) => resource.name)
  const lastCompileSeconds = state.lastCompileMs !== null && state.lastCompileMs > 0
    ? Math.round(state.lastCompileMs / 1000)
    : null
  const remainingSeconds = lastCompileSeconds !== null ? lastCompileSeconds - elapsedSeconds : null

  return (
    <StateBlock
      title="正在编译论文"
      description={state.progressMessage ?? '正在准备编译环境…'}
      icon={Loader2}
      className="mx-auto min-h-[480px] w-full max-w-[460px] px-4 py-8 sm:px-6 sm:py-10"
    >
      {/* 取消入口放在首屏：320px 下卡片其余内容可滚动，但带文字的按钮必须立刻可见。 */}
      <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-3">
        {state.phase !== 'uploading' && (
          <Button
            variant="outline"
            size="sm"
            data-testid="preview-cancel-compile"
            className="h-[44px] gap-2 px-5 text-sm"
            onClick={onCancel}
          >
            <Square size={13} className="fill-current" />
            取消编译
          </Button>
        )}
        <p className="text-xs text-muted-foreground" role="timer">
          已用时 <span className="font-medium tabular-nums text-foreground">{formatElapsed(elapsedSeconds)}</span>
        </p>
      </div>

      {state.formatCacheHit === false && (
        <p className="mt-4 w-full rounded-md border border-warning/25 bg-warning/5 px-3 py-2 text-left text-xs leading-5 text-warning-strong">
          首次编译需要在本机准备 LaTeX 环境（生成格式文件），并下载这份文档用到的宏包与字体。
          耗时取决于文档复杂度、网络与设备，可能需要数分钟到十几分钟；已下载的内容会保存在本机，之后再编译会快很多。
          {lastCompileSeconds !== null && ` 本机上次同类编译用时 ${formatElapsed(lastCompileSeconds)}，本次是首次准备环境，可能相近或更久。`}
        </p>
      )}
      {state.formatCacheHit === true && (
        <p className="mt-4 w-full rounded-md border border-success/25 bg-success/5 px-3 py-2 text-left text-xs leading-5 text-success">
          LaTeX 环境已就绪，本次只需加载新增的宏包、字体并排版。
          {lastCompileSeconds !== null && ` 本机上次编译用时 ${formatElapsed(lastCompileSeconds)}，本次预计相近。`}
        </p>
      )}

      {lastCompileSeconds !== null && (
        <p className="mt-2 w-full text-left text-[11px] text-muted-foreground" role="status">
          {remainingSeconds !== null && remainingSeconds > 0
            ? `按本机上次编译估算，预计还需约 ${formatElapsed(remainingSeconds)}（上次共用时 ${formatElapsed(lastCompileSeconds)}）。`
            : `本次已超过本机上次的编译用时（${formatElapsed(lastCompileSeconds)}），可能受网络或设备影响，剩余时间暂时无法准确预估。`}
        </p>
      )}

      <ol className="mt-5 w-full space-y-2 text-left" aria-label="编译阶段">
        {STEPS.map((step, index) => {
          const isDone = index < activeStep
          const isCurrent = index === activeStep
          return (
            <li key={step.label} className="flex items-center gap-2.5 text-xs">
              <span
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px]',
                  isDone ? 'border-success/40 bg-success/10 text-success'
                    : isCurrent ? 'border-primary/50 bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground',
                )}
              >
                {isDone ? <Check size={11} /> : isCurrent ? <Loader2 size={11} className="animate-spin" /> : index + 1}
              </span>
              <span className={cn(isCurrent ? 'font-medium text-foreground' : isDone ? 'text-muted-foreground' : 'text-muted-foreground/60')}>
                {step.label}
              </span>
              {isCurrent && <span className="ml-auto text-[10px] text-muted-foreground">进行中</span>}
            </li>
          )
        })}
      </ol>

      {state.pass && state.stage === 'compile' && (
        <p className="mt-3 w-full text-left text-[11px] text-muted-foreground">
          排版第 {state.pass.index}/{state.pass.total} 遍
        </p>
      )}

      {resources.length > 0 && (
        <div className="mt-4 w-full rounded-md bg-muted/40 px-3 py-2 text-left text-[11px] text-muted-foreground">
          <p>
            已加载 {loadedCount} 项宏包/字体资源
            {cachedCount > 0 ? `（本机缓存 ${cachedCount} 项）` : ''}
            {networkCount > 0 ? `，网络下载 ${networkCount} 项` : ''}
            {loadedBytes > 0 ? `，共 ${formatBytes(loadedBytes)}` : ''}
          </p>
          {loadingNames.length > 0 && (
            <p className="mt-1 truncate">
              正在下载：{loadingNames.slice(0, 3).join('、')}
              {loadingNames.length > 3 ? ` 等 ${loadingNames.length} 项` : ''}
            </p>
          )}
        </div>
      )}

      {hasPreviousPdf && (
        <p className="mt-4 text-[11px] text-muted-foreground">编译完成后会自动替换当前预览。</p>
      )}

      <EngineLicenseLinks license={state.license} />

      <p className="sr-only" role="status" aria-live="polite">当前阶段：{STEPS[activeStep].label}</p>
    </StateBlock>
  )
}
