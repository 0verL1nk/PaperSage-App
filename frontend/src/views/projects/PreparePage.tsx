import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { ArrowUpRight, Check, FileText, LoaderCircle, Sparkles, TriangleAlert } from 'lucide-react'

import { toast } from 'sonner'

import { AiPanel } from './ai-panel'
import { NormLibraryPanel } from '@/components/domain/NormLibraryPanel'
import { useUpdateProject } from '@/services/projects-api'
import { scenarioFallbackLabel, scenarioProfile, useScenarios } from '@/services/scenarios-api'
import type { ProjectScenario } from '@/types/projects'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Label } from '@/components/ui/label'
import { RecheckMarksPanel } from '@/components/domain/RecheckMarksPanel'
import { ResearchArtifactsPanel } from '@/components/domain/ResearchArtifactsPanel'
import { PageHeading } from '../PageHeading'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useDocuments } from '@/services/files-api'
import { formatDate } from '@/lib/format-date'
import { friendlyErrorMessage } from '@/services/errors'
import { useSaveWritingState, useWritingState } from '@/services/writing-state-api'
import type { WritingBrief } from '@/services/writing-state-api'
import { useSessionStore } from '@/store'
import { cn } from '@/lib/utils'

function briefSummary(brief: WritingBrief) {
  return [
    ['研究主题', brief.topic],
    ['研究背景', brief.background],
    ['核心问题', brief.questions.join('；')],
    ['研究目标', brief.goals.join('；')],
    ['研究对象与数据', brief.objects_and_data],
    ['研究方法', brief.methods],
    ['关键章节', brief.key_chapters.join('、')],
    ['范围边界', brief.scope_out.join('；')],
    ['时间节点', brief.milestones.join('；')],
    ['已知事实', brief.known_facts.join('；')],
    ['待验证假设', [...brief.assumptions, ...brief.unverified].join('；')],
  ].filter(([, value]) => value.trim())
}

export function PreparePage() {
  const { projectId = '' } = useParams({ strict: false })
  const [mobileView, setMobileView] = useState<'chat' | 'brief'>('chat')
  const isGuest = useSessionStore((session) => session.isGuest)
  const { data: state, isLoading, error, refetch } = useWritingState(projectId)
  const { data: documents = [] } = useDocuments(projectId, null, true)
  const save = useSaveWritingState(projectId).mutate
  const phaseSyncProject = useRef('')
  const scenariosQuery = useScenarios()
  const updateProject = useUpdateProject(projectId)
  const [switchOpen, setSwitchOpen] = useState(false)
  const [targetScenario, setTargetScenario] = useState<ProjectScenario>('undergraduate_thesis')

  // Entering this route records the user's current phase without changing any preparation content.
  useEffect(() => {
    if (!state || phaseSyncProject.current === state.project_id) return
    phaseSyncProject.current = state.project_id
    if (state.current_phase === 'prepare') return
    save({
      brief: state.brief,
      requirements: state.requirements,
      phases: state.phases,
      current_phase: 'prepare',
      revision: state.revision,
    })
  }, [state, save])

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div role="alert" className="w-full max-w-md rounded-2xl border border-border/60 bg-card p-6 text-center shadow-sm">
          <div className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
            <TriangleAlert className="size-5" />
          </div>
          <h2 className="mt-4 text-base font-semibold">暂时打不开这个项目的准备内容</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{friendlyErrorMessage(error)}</p>
          <div className="mt-5 mb-auto flex flex-wrap justify-center gap-2">
            <Button className="min-h-[44px]" onClick={() => void refetch()}>重试</Button>
            <Button variant="outline" className="min-h-[44px]" asChild><Link to="/app/projects">返回项目列表</Link></Button>
          </div>
        </div>
      </div>
    )
  }
  if (isLoading || !state) {
    return (
      <div role="status" className="flex h-full items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />正在加载研究计划…
      </div>
    )
  }

  const confirmedDocuments = documents.filter((document) => document.status === 'uploaded')
  const latestDocumentDate = confirmedDocuments
    .map((document) => document.updatedAt || document.createdAt)
    .filter((date): date is string => Boolean(date))
    .sort((a, b) => b.localeCompare(a))[0]
  const missing = [
    !state.brief.topic.trim() && '找到一个值得研究的问题',
    state.brief.questions.length === 0 && '把兴趣收敛成可回答的研究问题',
    state.brief.goals.length === 0 && '明确预期成果',
    !state.brief.methods.trim() && '讨论可行的方法与数据',
    state.requirements.length === 0 && '整理课题与写作要求',
    confirmedDocuments.length === 0 && '将任务书、论文或其他材料加入资料库',
  ].filter((item): item is string => Boolean(item))
  const summary = briefSummary(state.brief)
  const currentProfile = scenarioProfile(scenariosQuery.data, state.scenario)
  const currentLabel = currentProfile?.label ?? scenarioFallbackLabel(state.scenario)
  const targetLabel = scenarioProfile(scenariosQuery.data, targetScenario)?.label ?? scenarioFallbackLabel(targetScenario)
  const openSwitch = () => {
    // 只有两个场景：打开即预选另一个，省掉「打开 → 选场景」两次点击。
    const other = scenariosQuery.data?.find((profile) => profile.key !== state.scenario)?.key
    setTargetScenario(other ?? (state.scenario === 'undergraduate_thesis' ? 'intro_paper' : 'undergraduate_thesis'))
    setSwitchOpen(true)
  }
  const switchScenario = async () => {
    if (targetScenario === state.scenario) {
      setSwitchOpen(false)
      return
    }
    try {
      await updateProject.mutateAsync({ scenario: targetScenario })
      toast.success(`已切换为「${targetLabel}」。`)
      setSwitchOpen(false)
    } catch {
      toast.error('切换失败，请稍后重试。项目内容没有变化。')
    }
  }

  return (
    <div className={cn(
      'flex h-full min-h-0 flex-col gap-3 overflow-hidden p-4 sm:p-5 lg:grid lg:grid-rows-[minmax(0,1fr)] lg:gap-7 lg:px-8 lg:py-7',
      isGuest ? 'mx-auto max-w-6xl lg:grid-cols-[minmax(0,1.5fr)_minmax(300px,1fr)]'
        : 'lg:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.8fr)]',
    )}>
      <div role="tablist" aria-label="研究准备视图" className="flex flex-none gap-1 rounded-xl bg-muted p-1 lg:hidden">
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'chat'}
          onClick={() => setMobileView('chat')}
          className={cn(
            'flex h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm transition-colors',
            mobileView === 'chat' ? 'bg-background font-medium text-primary shadow-xs' : 'text-muted-foreground',
          )}
        >
          <Sparkles className="size-4" />AI 助手
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'brief'}
          onClick={() => setMobileView('brief')}
          className={cn(
            'flex h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm transition-colors',
            mobileView === 'brief' ? 'bg-background font-medium text-primary shadow-xs' : 'text-muted-foreground',
          )}
        >
          <FileText className="size-4" />研究蓝图
        </button>
      </div>
      <aside className={cn(
        'order-2 min-h-0 min-w-0 space-y-5 px-1 py-1 [overflow-wrap:anywhere] lg:order-1 lg:block lg:overflow-y-auto lg:pr-1 lg:scroll-visible',
        mobileView === 'brief' ? 'flex-1 overflow-y-auto' : 'hidden',
      )}>
        <PageHeading title="梳理研究思路" />
        <section className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-body-sm font-semibold">论文场景</h2>
              <p className="mt-1 text-sm">{currentLabel}</p>
            </div>
            <Button variant="outline" size="sm" className="min-h-[44px]" onClick={openSwitch}>切换场景</Button>
          </div>
          <p className="text-body-sm text-muted-foreground">
            影响默认章节和检查项，切换后保留已有内容。
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-h3">研究蓝图</h2>
          {summary.length ? (
            <dl className="space-y-3">
              {summary.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-caption font-medium text-muted-foreground">{label}</dt>
                  <dd className="mt-1 whitespace-pre-wrap text-body-sm leading-6">{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-body-sm leading-6 text-muted-foreground">
              {isGuest ? '暂无研究蓝图，可直接撰写。' : '暂无研究蓝图，可从 AI 助手对话开始。'}
            </p>
          )}
          {state.requirements.length > 0 && (
            <div>
              <h3 className="text-body-sm font-medium">已整理的课题要求</h3>
              <ul className="mt-2 space-y-2">
                {state.requirements.map((requirement) => (
                  <li key={requirement.id} className="text-body-sm leading-6">
                    {requirement.text}
                    {requirement.source && <span className="ml-1 text-caption text-muted-foreground">· {requirement.source}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="rounded-xl bg-muted/60 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-body-sm font-semibold">{isGuest ? '蓝图待补内容' : '接下来可以聊'}</h2>
            {missing.length > 0 && <span className="text-caption text-muted-foreground">可选 · {missing.length} 项</span>}
          </div>
          {missing.length ? (
            <ul className="mt-2 list-disc space-y-1.5 pl-4 text-body-sm text-secondary-text">
              {missing.map((item) => <li key={item}>{item}</li>)}
            </ul>
          ) : <p className="mt-2 flex items-center gap-2 text-body-sm text-success"><Check className="size-3.5" />已补充各项内容</p>}
        </section>

        {!isGuest && <NormLibraryPanel projectId={projectId} />}

        {!isGuest && <RecheckMarksPanel projectId={projectId} />}

        {!isGuest && <ResearchArtifactsPanel projectId={projectId} />}

        <Card className="gap-2 rounded-xl py-0 shadow-none">
          <CardContent className="flex items-center justify-between gap-3 p-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/5 text-primary"><FileText className="size-4" /></div>
              <div className="min-w-0"><p className="text-sm font-semibold">{confirmedDocuments.length} 份可用资料</p><p className="mt-1 text-xs text-muted-foreground">最近更新：{latestDocumentDate ? formatDate(latestDocumentDate) : '暂无材料'}</p></div>
            </div>
            <Button asChild variant="ghost" size="icon-sm" className="size-[44px] shrink-0" aria-label="进入资料库"><Link to="/project/$projectId/uploading" params={{ projectId }}><ArrowUpRight className="size-4" /></Link></Button>
          </CardContent>
        </Card>
      </aside>

      <section aria-label="研究准备对话" className={cn(
        'order-1 min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card lg:order-2 lg:flex lg:min-h-0',
        isGuest ? 'lg:max-h-full lg:self-start' : 'lg:h-full',
        mobileView === 'chat' ? 'flex flex-1 min-h-0' : 'hidden',
      )}>
        {isGuest ? (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 py-6 text-center sm:px-6">
            <Sparkles className="mt-auto size-8 shrink-0 text-primary" />
            <h2 className="mt-4 text-lg font-semibold">AI 助手需要登录后使用</h2>
            {/* break-keep 只在空格处断行；「AI 模型」整体不拆，避免断成「AI 模 / 型」。 */}
            <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground break-keep break-words">项目仅保存在本机。登录后配置 <span className="whitespace-nowrap">AI 模型</span>即可使用。</p>
            <div className="mt-5 mb-auto flex flex-wrap justify-center gap-2">
              <Button asChild className="min-h-[44px]">
                <Link to="/auth" search={{ redirect: `/project/${projectId}/prepare` }}>去登录</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/project/$projectId/writing" params={{ projectId }}>先去论文撰写</Link>
              </Button>
            </div>
          </div>
        ) : <AiPanel projectId={projectId} mode="preparation" />}
      </section>

      <Dialog open={switchOpen} onOpenChange={setSwitchOpen}>
        <DialogContent className="sm:[&>[data-slot=dialog-close]]:size-[44px] max-h-[90dvh] w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl border border-border/40 bg-background p-5 shadow-strong sm:max-w-[440px] sm:p-6">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold tracking-tight">切换论文场景</DialogTitle>
            <DialogDescription className="text-sm leading-6 text-muted-foreground">
              已有内容不受影响，检查项将按新场景执行。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">当前场景：{currentLabel}</p>
            <div className="space-y-2">
              <Label htmlFor="target-scenario" className="text-[13px] font-medium">切换为</Label>
              <Select value={targetScenario} onValueChange={(value) => setTargetScenario(value as ProjectScenario)}>
                <SelectTrigger id="target-scenario" aria-label="切换为" className="min-h-[44px] w-full rounded-lg border-border/40 bg-muted/40 px-3 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start" className="w-[var(--radix-select-trigger-width)]">
                  {scenariosQuery.data?.map((profile) => (
                    <SelectItem className="min-h-[44px]" key={profile.key} value={profile.key}>{profile.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter className="gap-2 pt-2 sm:justify-end">
            <Button variant="ghost" className="min-h-[44px]" onClick={() => setSwitchOpen(false)} disabled={updateProject.isPending}>
              保留当前场景
            </Button>
            <Button className="min-h-[44px]" onClick={() => void switchScenario()} disabled={updateProject.isPending || targetScenario === state.scenario}>
              {updateProject.isPending ? '正在切换…' : '切换场景'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
