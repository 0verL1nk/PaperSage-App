import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, ArrowRight, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useProjectSnapshot } from '@/hooks/use-project-snapshot'
import { runPreflight, type PreflightIssue } from '@/lib/latex/preflight'
import { friendlyErrorMessage } from '@/services/errors'

const INITIAL_VISIBLE = 3

function IssueRow({ issue, projectId }: { issue: PreflightIssue; projectId: string }) {
  const [expanded, setExpanded] = useState(false)
  const isLong = issue.detail.length > 60
  const severe = issue.severity !== 'suggestion'
  const Icon = severe ? CircleAlert : AlertTriangle
  const tone = severe ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'
  const location = issue.filePath ? `${issue.filePath}${issue.line ? ` 第 ${issue.line} 行` : ''}` : ''
  return (
    <div className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:gap-3">
      <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold">{issue.title}</h3>
        <p className={`mt-1 break-words text-xs leading-5 text-muted-foreground ${expanded ? '' : 'line-clamp-2'}`}>
          {issue.detail}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {location ? <span className="font-mono">{location}</span> : null}
          {isLong ? (
            <button
              type="button"
              className="min-h-[44px] text-left text-primary underline-offset-2 hover:underline sm:min-h-0"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : '展开'}
            </button>
          ) : null}
        </div>
      </div>
      {issue.filePath ? (
        <Button asChild variant="ghost" className="min-h-[44px] shrink-0 justify-start px-2 sm:justify-center">
          <Link to="/project/$projectId/writing" params={{ projectId }} search={{ file: issue.filePath, line: issue.line }}>
            去修改 <ArrowRight className="ml-1 size-3.5" />
          </Link>
        </Button>
      ) : null}
    </div>
  )
}

export function ReviewPreflightCard({ projectId }: { projectId: string }) {
  const snapshot = useProjectSnapshot(projectId, { refetchOnMount: 'always' })
  const [showAllMust, setShowAllMust] = useState(false)
  const [showSuggestions, setShowSuggestions] = useState(false)

  const result = useMemo(() => {
    if (!snapshot.data) return null
    return runPreflight({ files: snapshot.data.files, roots: snapshot.data.roots })
  }, [snapshot.data])

  const must = result?.issues.filter((issue) => issue.severity !== 'suggestion') ?? []
  const suggestions = result?.issues.filter((issue) => issue.severity === 'suggestion') ?? []
  const visibleMust = showAllMust ? must : must.slice(0, INITIAL_VISIBLE)
  const empty = result !== null && result.issues.length === 0

  return (
    <Card className="rounded-2xl border-border/50 shadow-sm">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">基础检查</CardTitle>
          <Badge variant="secondary" className="font-normal">规则 · 非 AI</Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto min-h-[44px] gap-1.5"
            onClick={() => void snapshot.refetch()}
            disabled={snapshot.isFetching}
          >
            <RefreshCw className={`size-3.5 ${snapshot.isFetching ? 'animate-spin' : ''}`} />
            {snapshot.isFetching ? '正在读取…' : '重新读取'}
          </Button>
        </div>
        <CardDescription>按固定规则逐项比对项目里的文件，不调用 AI，也不会改动你的稿件。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {snapshot.isPending ? (
          <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取项目文件…
          </div>
        ) : snapshot.error ? (
          <div role="alert" className="flex flex-col gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2 text-sm text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0">
                <p>项目文件没有读完，暂时无法检查。</p>
                <p className="mt-1 break-words text-xs text-muted-foreground">{friendlyErrorMessage(snapshot.error)}</p>
              </div>
            </div>
            <Button type="button" variant="outline" className="min-h-[44px] shrink-0" onClick={() => void snapshot.refetch()}>
              <RefreshCw className="mr-2 size-4" />重新读取
            </Button>
          </div>
        ) : snapshot.data && snapshot.data.files.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/60 bg-muted/20 p-4 text-sm text-muted-foreground">
            项目里还没有 .tex 文件。
          </p>
        ) : result ? (
          <>
            {snapshot.data?.truncated ? (
              <p className="rounded-xl bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
                项目较大，本次只读取了前 {result.checkedFiles} 个文件；没读到的文件没有参与检查。
              </p>
            ) : null}
            <p className="text-sm text-muted-foreground" aria-live="polite">
              检查了 {result.checkedFiles} 个文件：{must.length} 处需要处理，{suggestions.length} 处建议确认。
            </p>

            {empty ? (
              <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 text-sm text-emerald-800 dark:text-emerald-300">
                没有发现结构和引用问题。
              </p>
            ) : (
              <>
                {must.length > 0 ? (
                  <section aria-label="需要处理">
                    <h2 className="text-xs font-semibold text-muted-foreground">需要处理</h2>
                    <div className="mt-1 divide-y divide-border/40">
                      {visibleMust.map((issue) => <IssueRow key={issue.id} issue={issue} projectId={projectId} />)}
                    </div>
                    {must.length > INITIAL_VISIBLE ? (
                      <Button type="button" variant="ghost" className="mt-1 min-h-[44px] px-2 text-xs" onClick={() => setShowAllMust((value) => !value)}>
                        {showAllMust ? '收起' : `展开全部（${must.length}）`}
                      </Button>
                    ) : null}
                  </section>
                ) : null}

                {suggestions.length > 0 ? (
                  <section aria-label="建议确认">
                    <button
                      type="button"
                      className="flex min-h-[44px] w-full items-center justify-between text-left text-xs font-semibold text-muted-foreground"
                      onClick={() => setShowSuggestions((value) => !value)}
                      aria-expanded={showSuggestions}
                    >
                      <span>建议确认（{suggestions.length}）</span>
                      <span className="text-primary">{showSuggestions ? '收起' : '展开'}</span>
                    </button>
                    {showSuggestions ? (
                      <div className="divide-y divide-border/40">
                        {suggestions.map((issue) => <IssueRow key={issue.id} issue={issue} projectId={projectId} />)}
                      </div>
                    ) : null}
                  </section>
                ) : null}
              </>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  )
}
