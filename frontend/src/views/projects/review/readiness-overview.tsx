import type { ReviewDimension, ReviewFinding } from '@/types/research'
import { SectionCard, StatusBadge } from '@/components/shared'
import { cn } from '@/lib/utils'
import { formatReviewTime } from '../cross-chapter-review'

const TONE_CLASS = {
  danger: 'text-destructive',
  warning: 'text-warning',
  neutral: 'text-foreground',
} as const

function Stat({ label, value, hint, tone }: {
  label: string
  value: number | string
  hint: string
  tone: keyof typeof TONE_CLASS
}) {
  return (
    <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
      <p className="text-caption text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-h2 font-semibold tabular-nums', TONE_CLASS[tone])}>{value}</p>
      <p className="mt-0.5 text-caption text-muted-foreground">{hint}</p>
    </div>
  )
}

/**
 * 交稿就绪总览：只报「还剩多少要处理」，不给通过、分数或录用判定。
 */
export function ReadinessOverview({
  findings,
  dimensions,
  updatedAt,
  lastRunStatus,
}: {
  findings: ReviewFinding[]
  dimensions: ReviewDimension[]
  updatedAt?: string
  lastRunStatus?: string
}) {
  const count = (severity: ReviewFinding['severity']) =>
    findings.filter((finding) => finding.severity === severity).length
  const high = count('high')
  const medium = count('medium')
  const low = count('low')
  const uncovered = dimensions.filter(
    (dimension) => dimension.status !== 'checked' && dimension.status !== 'findings',
  ).length
  // 没有成功结果时不能用 0 呈现，否则会被误读成「检查过且没问题」。
  const hasResult = dimensions.length > 0
  const value = (n: number) => (hasResult ? n : '—')
  const uncoveredHint = hasResult
    ? `本次共 ${dimensions.length} 个检查项`
    : lastRunStatus === 'failed'
      ? '没跑完的部分没有结论'
      : lastRunStatus === 'cancelled'
        ? '上次检查已取消'
        : lastRunStatus
          ? '检查进行中'
          : '还没跑过检查'
  const description = hasResult && updatedAt
    ? `更新于 ${formatReviewTime(updatedAt)}`
    : lastRunStatus === 'failed'
      ? '上次检查未完成，可重新运行'
      : lastRunStatus === 'cancelled'
        ? '上次检查已取消'
        : '暂无检查结果'

  return (
    <SectionCard
      title="交稿就绪"
      description={description}
      actions={<StatusBadge tone="neutral">不作通过判定</StatusBadge>}
      contentClassName="grid grid-cols-2 gap-3 xl:grid-cols-4"
    >
      <Stat label="阻断" value={value(high)} hint="会让评审直接卡住的问题" tone={hasResult && high > 0 ? 'danger' : 'neutral'} />
      <Stat label="严重" value={value(medium)} hint="结论或依据站不住" tone={hasResult && medium > 0 ? 'warning' : 'neutral'} />
      <Stat label="建议" value={value(low)} hint="能改更好，不改也能交" tone="neutral" />
      <Stat label="未覆盖" value={hasResult ? uncovered : '—'} hint={uncoveredHint} tone="neutral" />
    </SectionCard>
  )
}
