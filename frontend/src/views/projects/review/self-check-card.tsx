import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'

import { ErrorState, LoadingState, SectionCard, StatusBadge } from '@/components/shared'
import type { StatusTone } from '@/components/shared'
import type { PreflightCheck, PreflightIssue, PreflightResult } from '@/lib/latex/preflight'

const SEVERITY_TONE: Record<PreflightIssue['severity'], StatusTone> = {
  blocking: 'danger',
  serious: 'warning',
  suggestion: 'neutral',
}

const SEVERITY_LABEL: Record<PreflightIssue['severity'], string> = {
  blocking: '阻断',
  serious: '严重',
  suggestion: '建议',
}

const CHECK_STATUS_LABEL: Record<PreflightCheck['status'], string> = {
  pass: '通过',
  issue: '需处理',
  skipped: '不适用',
  unchecked: '未检查',
}

function IssueRow({ issue, projectId }: { issue: PreflightIssue; projectId: string }) {
  return (
    <li className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start">
      <StatusBadge tone={SEVERITY_TONE[issue.severity]} className="mt-0.5 shrink-0">
        {SEVERITY_LABEL[issue.severity]}
      </StatusBadge>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm font-medium">{issue.title}</p>
        <p className="mt-0.5 break-words text-caption text-muted-foreground">{issue.detail}</p>
      </div>
      {issue.filePath ? (
        <Link
          to="/project/$projectId/writing"
          params={{ projectId }}
          search={{ file: issue.filePath, line: issue.line }}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 text-caption font-medium text-primary hover:underline"
        >
          定位到该行<ArrowRight className="size-3.5" />
        </Link>
      ) : null}
    </li>
  )
}

/**
 * 格式与结构自检：按固定清单核对文件与引用，不评价内容，也不冒充模型结论。
 */
export function SelfCheckCard({
  result,
  loading,
  error,
  onRetry,
  projectId,
}: {
  result: PreflightResult | null
  loading: boolean
  error: string
  onRetry: () => void
  projectId: string
}) {
  const issues = result?.issues ?? []
  const count = (severity: PreflightIssue['severity']) => issues.filter((issue) => issue.severity === severity).length
  const blockingCount = count('blocking')
  const seriousCount = count('serious')
  const preview = issues.slice(0, 5)
  const hasUnchecked = result?.checks?.some((check) => check.status === 'unchecked') ?? false

  return (
    <SectionCard
      title="格式与结构自检"
      description="仅核对格式与结构，非 AI 评价"
      actions={result ? <StatusBadge tone="neutral">规则核对</StatusBadge> : null}
      contentClassName="space-y-3"
    >
      {loading ? (
        <LoadingState title="正在读取项目文件…" compact variant="spinner" />
      ) : error ? (
        <ErrorState title="文件没能读取" description={error} onRetry={onRetry} compact />
      ) : !result ? null : (
        <>
          {issues.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-caption">
              <StatusBadge tone={blockingCount > 0 ? 'danger' : 'neutral'}>{blockingCount} 个阻断</StatusBadge>
              <StatusBadge tone={seriousCount > 0 ? 'warning' : 'neutral'}>{seriousCount} 个严重</StatusBadge>
              <StatusBadge tone="neutral">{count('suggestion')} 个建议</StatusBadge>
              <span className="text-muted-foreground">已核对 {result.checkedFiles} 个文件</span>
            </div>
          ) : null}
          {result.checks?.length ? (
            <p className={hasUnchecked ? 'rounded-md bg-muted/50 px-3 py-2 text-caption text-muted-foreground' : 'text-caption text-muted-foreground'}>
              {hasUnchecked ? '场景规则' : '已核对'}：{result.checks.map((check) => `${check.label}（${CHECK_STATUS_LABEL[check.status]}）`).join('、')}
            </p>
          ) : null}
          {issues.length === 0 ? (
            <p className={hasUnchecked
              ? 'rounded-md bg-muted/50 px-3 py-3 text-body-sm text-muted-foreground'
              : 'rounded-md bg-success/10 px-3 py-3 text-body-sm text-success'}
            >
              {hasUnchecked
                ? '通用结构无异常；场景结构未检查'
                : '格式与结构无异常'}
            </p>
          ) : (
            <>
              <ul className="divide-y divide-border/60">
                {preview.map((issue) => <IssueRow key={issue.id} issue={issue} projectId={projectId} />)}
              </ul>
              {issues.length > preview.length ? (
                <details className="text-caption">
                  <summary className="flex min-h-11 cursor-pointer items-center font-medium text-primary">
                    还有 {issues.length - preview.length} 条，展开查看
                  </summary>
                  <ul className="mt-1 divide-y divide-border/60">
                    {issues.slice(preview.length).map((issue) => (
                      <IssueRow key={issue.id} issue={issue} projectId={projectId} />
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </>
      )}
    </SectionCard>
  )
}
