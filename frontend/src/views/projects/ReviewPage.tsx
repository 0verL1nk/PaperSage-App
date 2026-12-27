import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CircleAlert, RefreshCw, ShieldCheck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ErrorState, LoadingState, PageContainer, PageHeader, SectionCard, StatusBadge } from '@/components/shared'
import { friendlyErrorMessage } from '@/services/errors'
import { useResearchArtifacts } from '@/services/research-api'
import {
  isLiveRun,
  reviewKeys,
  streamReviewRun,
  useCancelReviewRun,
  useCreateReviewRun,
  useReviewOptions,
  useReviewRuns,
} from '@/services/review-api'
import { useProjectSnapshot } from '@/hooks/use-project-snapshot'
import { useProject } from '@/services/projects-api'
import { scenarioProfile, useScenarios } from '@/services/scenarios-api'
import { useSessionStore } from '@/store/session-store'
import { useSettingsStore } from '@/store/settings-store'
import type { ChapterReviewPayload, ResearchArtifact, ReviewDimensionKey, ReviewFinding } from '@/types/research'
import type { ReviewRunView } from '@/types/review'
import {
  planSectionTitles,
  reviewReportProblems,
  sortReportsByUpdatedAt,
} from './cross-chapter-review'
import { FindingsPanel } from './review/findings-panel'
import { ProvenanceSheet } from './review/provenance-sheet'
import { ReadinessOverview } from './review/readiness-overview'
import { runPreflight } from '@/lib/latex/preflight'
import { loadCompileRoot } from '@/lib/compile-root'
import { describeRunFailure } from './review/run-failure'
import { RunProgress } from './review/run-progress'
import { ScopePanel } from './review/scope-panel'
import { SelfCheckCard } from './review/self-check-card'

function reviewPayload(artifact: ResearchArtifact | undefined): ChapterReviewPayload | null {
  const payload = artifact?.current?.payload as unknown
  if (!payload || typeof payload !== 'object') return null
  const candidate = payload as Partial<ChapterReviewPayload>
  return Array.isArray(candidate.dimensions) ? (candidate as ChapterReviewPayload) : null
}

function newClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function ReviewPage() {
  const { projectId = '' } = useParams({ strict: false })
  const isGuest = useSessionStore((state) => state.isGuest)
  const signedIn = !isGuest && Boolean(projectId)
  const queryClient = useQueryClient()

  const agentSettings = useSettingsStore((state) => state.settings?.agent)
  const fetchSettings = useSettingsStore((state) => state.fetchSettings)
  useEffect(() => {
    if (!agentSettings && !isGuest) void fetchSettings().catch(() => {})
  }, [agentSettings, fetchSettings, isGuest])
  const settingsPending = !isGuest && !agentSettings
  const hasOwnProvider = Boolean(agentSettings?.providers?.length)
  // server_fallback 只是「服务端配了默认模型」，不代表一定有额度，所以启动前无法判定可用性；
  // 真的不可用时要靠失败原因兜住用户。
  const modelReady = Boolean(hasOwnProvider || agentSettings?.server_fallback?.configured)

  const optionsQuery = useReviewOptions(projectId, signedIn)
  const runsQuery = useReviewRuns(projectId, signedIn)
  const artifactsQuery = useResearchArtifacts(isGuest ? undefined : projectId, 'chapter_review', { silent: true })
  const createRun = useCreateReviewRun(projectId)
  const cancelRun = useCancelReviewRun(projectId)

  const [unitSelection, setUnitSelection] = useState<string[] | null>(null)
  const [dimensionSelection, setDimensionSelection] = useState<ReviewDimensionKey[] | null>(null)
  const [incremental, setIncremental] = useState(true)
  const [activeRun, setActiveRun] = useState<ReviewRunView | null>(null)
  const [explicitStreamRunId, setExplicitStreamRunId] = useState<string | null>(null)
  const [runError, setRunError] = useState('')
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null)
  const [drawerFinding, setDrawerFinding] = useState<ReviewFinding | null>(null)

  const options = optionsQuery.data
  const reportsQuery = artifactsQuery

  // 默认全选；用户一旦改动就按他的选择走（null 表示还没动过）。
  const unitIds = useMemo(
    () => unitSelection ?? options?.units.filter((unit) => !unit.empty).map((unit) => unit.id) ?? [],
    [unitSelection, options],
  )
  const dimensionKeys = useMemo(
    () => dimensionSelection ?? options?.dimensions.map((dimension) => dimension.key) ?? [],
    [dimensionSelection, options],
  )

  // 刷新页面后接管仍在跑的检查，不要让学生以为任务丢了。
  // 已经订阅到终态的 run 不再从列表里「恢复」，否则会在列表刷新前重复订阅。
  const [finishedRunIds, setFinishedRunIds] = useState<string[]>([])
  const restoredRun = runsQuery.data?.find((item) => isLiveRun(item) && !finishedRunIds.includes(item.id)) ?? null
  // 列表按创建时间倒序。刷新后内存态会归零，失败记录仍在服务端；
  // 最近一次检查失败时要恢复失败态，不能改口说「还没跑过」。
  const latestRun = runsQuery.data?.[0] ?? null
  const restoredFailureRun = !activeRun && !restoredRun && latestRun?.status === 'failed'
    ? latestRun
    : null
  const run = activeRun ?? restoredRun ?? restoredFailureRun
  const streamRunId = explicitStreamRunId ?? restoredRun?.id ?? null
  const runIsLive = isLiveRun(run)
  // 订阅生命周期只看 run id：终态快照会先于 done 到达，不能因状态变化提前断开。
  useEffect(() => {
    if (!streamRunId || isGuest) return
    const controller = new AbortController()
    let settled = false
    const finish = () => {
      settled = true
      setFinishedRunIds((ids) => (ids.includes(streamRunId) ? ids : [...ids, streamRunId]))
      setExplicitStreamRunId(null)
      void queryClient.invalidateQueries({ queryKey: reviewKeys.runs(projectId) })
      void queryClient.invalidateQueries({ queryKey: ['research-artifacts', projectId] })
    }
    void streamReviewRun(projectId, streamRunId, {
      signal: controller.signal,
      onSnapshot: (snapshot) => setActiveRun(snapshot),
      onDone: finish,
    }).then(() => {
      if (controller.signal.aborted || settled) return
      finish()
    }).catch((error) => {
      if (controller.signal.aborted || settled) return
      setRunError(friendlyErrorMessage(error))
      setExplicitStreamRunId(null)
      void queryClient.invalidateQueries({ queryKey: reviewKeys.runs(projectId) })
    })
    return () => controller.abort()
  }, [streamRunId, isGuest, projectId, queryClient])

  const scenariosQuery = useScenarios()
  const guestProjectQuery = useProject(projectId, { enabled: isGuest })
  // 写作页选过的编译入口才是「当前活动入口」：自检必须扫用户真正编译的那份文档。
  const activeCompileRoot = useMemo(() => loadCompileRoot(projectId)?.path ?? null, [projectId])
  // 场景档案没加载完就先算，会把「暂时没有档案」误报成场景结构未检查。
  const scenariosSettled = !scenariosQuery.isPending
  const preflight = useMemo(
    () => (options && scenariosSettled ? runPreflight({
      files: options.snapshot,
      roots: activeCompileRoot && options.files.some((file) => file.path === activeCompileRoot)
        ? [activeCompileRoot]
        : options.roots.map((root) => root.path),
      // 快照有大小上限：文件是否存在以服务端结构识别结果为准。
      filePaths: options.files.map((file) => file.path),
      profile: scenarioProfile(scenariosQuery.data, options.scenario),
      plan: options.plan,
    }) : null),
    [activeCompileRoot, options, scenariosQuery.data, scenariosSettled],
  )

  // 游客同样能跑格式与结构自检：内容来自本地工作区，不需要登录。
  const guestSnapshot = useProjectSnapshot(projectId, { enabled: isGuest })
  const guestPreflight = useMemo(
    () => (guestSnapshot.data && guestProjectQuery.data && scenariosSettled ? runPreflight({
      files: guestSnapshot.data.files,
      roots: activeCompileRoot && guestSnapshot.data.files.some((file) => file.path === activeCompileRoot)
        ? [activeCompileRoot]
        : guestSnapshot.data.roots,
      profile: scenarioProfile(scenariosQuery.data, guestProjectQuery.data.scenario),
    }) : null),
    [activeCompileRoot, guestSnapshot.data, scenariosQuery.data, guestProjectQuery.data, scenariosSettled],
  )

  const unitTitleByFile = useMemo(() => {
    const map = new Map<string, string>()
    for (const unit of options?.units ?? []) {
      for (const filePath of unit.filePaths) map.set(filePath, unit.title)
    }
    return map
  }, [options])

  const parsedReports = useMemo(
    () => sortReportsByUpdatedAt(reportsQuery.data ?? []).map((report) => {
      const payload = reviewPayload(report)
      return { report, payload, problems: payload ? reviewReportProblems(payload) : ['内容无法读取'] }
    }),
    [reportsQuery.data],
  )
  const validReports = useMemo(() => parsedReports.filter((item) => item.problems.length === 0), [parsedReports])
  const skippedReports = parsedReports.length - validReports.length
  const selectedIndex = Math.max(0, validReports.findIndex((item) => item.report.id === selectedReportId))
  const selected = validReports[selectedIndex]
  const previous = validReports[selectedIndex + 1]
  const payload = selected?.payload ?? null

const startReview = () => {
    if (!options || runIsLive) return
    const byId = new Map(options.units.map((unit) => [unit.id, unit]))
    const filePaths = [...new Set(unitIds.flatMap((id) => byId.get(id)?.filePaths ?? []))]
    if (filePaths.length === 0 || dimensionKeys.length === 0) return
    setRunError('')
    setSelectedReportId(null)
    createRun.mutate(
      { clientRequestId: newClientRequestId(), scope: { filePaths, dimensions: dimensionKeys, incremental } },
      {
        onSuccess: (created) => {
          setActiveRun(created)
          setExplicitStreamRunId(created.id)
        },
        onError: (error) => setRunError(friendlyErrorMessage(error)),
      },
    )
  }

  const disabledReason = isGuest
    ? '登录后才能运行检查。'
    : settingsPending
      ? '正在确认模型配置…'
      : !modelReady
        ? '还没有可用的模型，先去设置里配置。'
        : !options
          ? '正在读取项目结构…'
          : runIsLive
            ? '正在检查，等这一轮结束再开新的。'
            : unitIds.length === 0
              ? '至少勾选一个章节。'
              : dimensionKeys.length === 0
                ? '至少勾选一个检查项。'
                : ''

  // 模型不可用（额度用尽 / 凭据失效）时页面上必须有配置模型的入口，否则用户只会反复点「重新检查」。
  const runFailureText = runError
    || (!runIsLive && run && run.status !== 'succeeded'
      ? run.status === 'cancelled'
        ? '这一轮检查已取消，没有生成结果。'
        : run.status === 'partial'
          ? `部分检查失败：${run.error || '未覆盖的范围已在结果里标出。'}`
          : `检查没能跑完：${run.error || '请稍后重试。'}`
      : '')
  const runFailure = describeRunFailure(runFailureText, { hasOwnProvider })

  const findings = payload?.findings ?? []
  const dimensions = payload?.dimensions ?? []
  const selectedUpdatedAt = selected?.report.updatedAt
  const titles = useMemo(
    () => (payload ? planSectionTitles(payload) : new Map<string, string>()),
    [payload],
  )

  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <PageContainer size="wide" className="max-w-6xl space-y-5 py-5 sm:space-y-7 sm:py-8">
        <PageHeader
          eyebrow="检查完善"
          icon={ShieldCheck}
          title="提交前检查"
          description="格式结构自检与 AI 逐章审阅"
          actions={(
            <Button asChild className="min-h-[44px]">
              <Link to="/project/$projectId/writing" params={{ projectId }}>
                打开论文撰写 <ArrowRight className="ml-2 size-4" />
              </Link>
            </Button>
          )}
        />

        {isGuest ? (
          <>
            <SectionCard title="登录后使用提交前检查">
              <p className="text-body-sm leading-relaxed text-secondary-text">
                登录后开启 AI 审阅；下方格式自检本地可用
              </p>
              <Button asChild className="mt-3 min-h-[44px]">
                <Link to="/auth" search={{ redirect: `/project/${projectId}/review` }}>去登录</Link>
              </Button>
            </SectionCard>
            <SelfCheckCard
              result={guestPreflight}
              loading={guestSnapshot.isPending}
              error={guestSnapshot.error ? friendlyErrorMessage(guestSnapshot.error) : ''}
              onRetry={() => void guestSnapshot.refetch()}
              projectId={projectId}
            />
          </>
        ) : (
          <>
            <ReadinessOverview
              findings={findings}
              dimensions={dimensions}
              updatedAt={selectedUpdatedAt}
              lastRunStatus={run?.status}
            />

            {run && runIsLive ? (
              <RunProgress
                run={run}
                cancelling={cancelRun.isPending}
                onCancel={() => {
                  cancelRun.mutate(run.id, {
                    onSuccess: (cancelled) => setActiveRun(cancelled),
                    onError: (error) => setRunError(friendlyErrorMessage(error)),
                  })
                }}
              />
            ) : null}

            {runFailureText ? (
              runFailure.isModelUnavailable ? (
                <SectionCard title={runFailure.title}>
                  <p className="text-body-sm leading-relaxed text-secondary-text">{runFailure.detail}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button asChild className="min-h-[44px]">
                      <Link to="/app/settings" search={{ tab: 'agent' }}>配置自己的模型</Link>
                    </Button>
                    <Button type="button" variant="outline" className="min-h-[44px]" onClick={startReview} disabled={Boolean(disabledReason)}>
                      <RefreshCw className="mr-2 size-4" />重新检查
                    </Button>
                  </div>
                </SectionCard>
              ) : (
                <div role="alert" className="flex flex-col gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-body-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    <span className="break-words">{runFailureText}</span>
                  </div>
                  <Button type="button" variant="outline" className="min-h-[44px] shrink-0" onClick={startReview} disabled={Boolean(disabledReason)}>
                    <RefreshCw className="mr-2 size-4" />重新检查
                  </Button>
                </div>
              )
            ) : null}

            <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(280px,32%)_minmax(0,1fr)]">
              <div className="min-w-0 space-y-4">
                {optionsQuery.isPending ? (
                  <SectionCard title="检查范围">
                    <LoadingState title="正在读取项目结构…" variant="skeleton" rows={3} compact />
                  </SectionCard>
                ) : optionsQuery.error ? (
                  <SectionCard title="检查范围">
                    <ErrorState
                      title="项目结构没能读取"
                      description={friendlyErrorMessage(optionsQuery.error)}
                      onRetry={() => void optionsQuery.refetch()}
                      compact
                    />
                  </SectionCard>
                ) : options ? (
                  <ScopePanel
                    options={options}
                    unitIds={unitIds}
                    dimensionKeys={dimensionKeys}
                    onUnitsChange={setUnitSelection}
                    onDimensionsChange={setDimensionSelection}
                    incremental={incremental}
                    onIncrementalChange={setIncremental}
                    running={runIsLive || createRun.isPending}
                    disabledReason={createRun.isPending ? '正在创建检查任务…' : disabledReason}
                    onStart={startReview}
                    dimensionsAvailable={modelReady}
                  />
                ) : null}

                <SelfCheckCard
                  result={preflight}
                  loading={optionsQuery.isPending}
                  error={optionsQuery.error ? friendlyErrorMessage(optionsQuery.error) : ''}
                  onRetry={() => void optionsQuery.refetch()}
                  projectId={projectId}
                />

                {!modelReady && !settingsPending ? (
                  <SectionCard title="还差一个模型">
                    <p className="text-body-sm leading-relaxed text-secondary-text">需配置 AI 模型后运行审阅</p>
                    <Button asChild variant="outline" className="mt-3 min-h-[44px] w-full">
                      <Link to="/app/settings" search={{ tab: 'agent' }}>去设置模型</Link>
                    </Button>
                  </SectionCard>
                ) : null}
              </div>

              <div className="min-w-0 space-y-3">
                {reportsQuery.error ? (
                  <SectionCard title="检查意见">
                    <ErrorState
                      title="历史检查没能读取"
                      description={friendlyErrorMessage(reportsQuery.error)}
                      onRetry={() => void reportsQuery.refetch()}
                      compact
                    />
                  </SectionCard>
                ) : reportsQuery.isPending ? (
                  <SectionCard title="检查意见">
                    <LoadingState title="正在读取检查记录…" variant="skeleton" rows={4} compact />
                  </SectionCard>
                ) : (
                  <>
                    <FindingsPanel
                      reports={validReports.map((item) => item.report)}
                      selectedReportId={selected?.report.id ?? null}
                      onSelectReport={setSelectedReportId}
                      payload={payload}
                      previous={previous?.payload ?? null}
                      unitTitleByFile={unitTitleByFile}
                      projectId={projectId}
                      onOpenFinding={setDrawerFinding}
                    />
                    {skippedReports > 0 ? (
                      <p className="px-1 text-caption text-muted-foreground">
                        另有 {skippedReports} 份旧检查记录内容不完整，已跳过。
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </>
        )}

        <p className="flex items-start gap-2 px-1 pb-2 text-caption leading-5 text-muted-foreground">
          <StatusBadge tone="neutral" className="mt-0.5 shrink-0">提示</StatusBadge>
          AI 检查意见仅供参考，请结合原文核对
        </p>

        <ProvenanceSheet
          finding={drawerFinding}
          open={Boolean(drawerFinding)}
          onOpenChange={(open) => { if (!open) setDrawerFinding(null) }}
          projectId={projectId}
          titles={titles}
        />
      </PageContainer>
    </div>
  )
}
