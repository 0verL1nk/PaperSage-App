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

/** 结果较多时按规则类别分组，避免几十上百条平铺成一堵墙。 */
const RULE_GROUPS: { label: string; rules: string[] }[] = [
  {
    label: '引用核查',
    rules: ['dangling-cite', 'missing-bib-file', 'duplicate-citekey', 'uncited-entry', 'no-bibliography', 'bib-parse-error'],
  },
  {
    label: '章节结构',
    rules: [
      'no-root', 'multiple-roots', 'document-structure', 'missing-include', 'include-cycle', 'empty-included-file',
      'scenario-required-file', 'scenario-skeleton', 'scenario-delivery-chain', 'scenario-format', 'scenario-plan-align',
    ],
  },
  { label: '交叉引用与图表', rules: ['duplicate-label', 'dangling-ref', 'unreferenced-float'] },
  { label: '待办与占位', rules: ['todo-marker', 'template-placeholder'] },
  { label: '其他', rules: [] },
]
const OTHER_GROUP = RULE_GROUPS.length - 1
const GROUP_THRESHOLD = 5
const SEVERITY_ORDER = { blocking: 0, serious: 1, suggestion: 2 }

function groupIssues(issues: PreflightIssue[]): { label: string; items: PreflightIssue[] }[] {
  const groups = RULE_GROUPS.map((group) => ({ label: group.label, items: [] as PreflightIssue[] }))
  const indexByRule = new Map<string, number>()
  RULE_GROUPS.forEach((group, index) => group.rules.forEach((rule) => indexByRule.set(rule, index)))
  for (const item of issues) groups[indexByRule.get(item.rule) ?? OTHER_GROUP].items.push(item)
  return groups.filter((group) => group.items.length > 0)
}

function IssueRow({ issue, projectId }: { issue: PreflightIssue; projectId: string }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <StatusBadge tone={SEVERITY_TONE[issue.severity]} className="mt-0.5 shrink-0">
        {SEVERITY_LABEL[issue.severity]}
      </StatusBadge>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="text-body-sm font-medium">{issue.title}</p>
        <p className="mt-1 text-caption leading-relaxed text-muted-foreground">{issue.detail}</p>
      </div>
      {issue.filePath ? (
        <Link
          to="/project/$projectId/writing"
          params={{ projectId }}
          search={{ file: issue.filePath, line: issue.line }}
          className="col-start-2 inline-flex min-h-[44px] items-center gap-1 justify-self-start text-body-sm sm:col-start-3 font-medium text-primary hover:underline"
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
  local = false,
}: {
  result: PreflightResult | null
  loading: boolean
  error: string
  onRetry: () => void
  projectId: string
  local?: boolean
}) {
  // 单篇稿件可能先返回场景说明。优先展示需要处理的问题，保留同级的原始顺序。
  const issues = local
    ? [...(result?.issues ?? [])].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    : result?.issues ?? []
  const count = (severity: PreflightIssue['severity']) => issues.filter((issue) => issue.severity === severity).length
  const blockingCount = count('blocking')
  const seriousCount = count('serious')
  // 少量结果直接平铺；条目一多就按规则类别分组折叠，先看有阻断/严重的那一组。
  const groups = issues.length > GROUP_THRESHOLD ? groupIssues(issues) : null
  const hasUnchecked = result?.checks?.some((check) => check.status === 'unchecked') ?? false

  return (
    <SectionCard
      title={<h2 className="text-h3">格式与结构自检</h2>}
      description={local ? '在本机核对文件与引用，不评价内容' : '按规则核对文件与引用，不评价内容'}
      contentClassName="space-y-3 [overflow-wrap:anywhere]"
    >
      {loading ? (
        <LoadingState title="正在读取项目文件…" compact variant="spinner" />
      ) : error ? (
        <ErrorState className="[&_button]:min-h-[44px]" title="文件没能读取" description={error} onRetry={onRetry} compact />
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
          ) : groups ? (
            <div className="space-y-1.5">
              {groups.map((group) => (
                <details
                  key={group.label}
                  open={group.items.some((item) => item.severity !== 'suggestion')}
                  className="rounded-md border border-border/60"
                >
                  <summary className="flex min-h-[44px] cursor-pointer items-center justify-between gap-2 px-3 text-caption font-medium">
                    <span>{group.label}</span>
                    <span className="text-muted-foreground">{group.items.length} 条</span>
                  </summary>
                  <ul className="divide-y divide-border/60 px-3 pb-1">
                    {group.items.map((item) => <IssueRow key={item.id} issue={item} projectId={projectId} />)}
                  </ul>
                </details>
              ))}
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {issues.map((item) => <IssueRow key={item.id} issue={item} projectId={projectId} />)}
            </ul>
          )}
        </>
      )}
    </SectionCard>
  )
}
