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
}: {
  findings: ReviewFinding[]
  dimensions: ReviewDimension[]
  updatedAt?: string
}) {
  const count = (severity: ReviewFinding['severity']) =>
    findings.filter((finding) => finding.severity === severity).length
  const uncovered = dimensions.filter(
    (dimension) => dimension.status !== 'checked' && dimension.status !== 'findings',
  ).length

  return (
    <SectionCard
      title="交稿就绪"
      description={updatedAt ? `${formatReviewTime(updatedAt)} 的检查结果，只统计还没处理的问题。` : '还没有检查结果。先选范围跑一次。'}
      actions={<StatusBadge tone="neutral">不作通过判定</StatusBadge>}
      contentClassName="grid grid-cols-2 gap-3 xl:grid-cols-4"
    >
      <Stat label="阻断" value={count('high')} hint="会让评审直接卡住的问题" tone="danger" />
      <Stat label="严重" value={count('medium')} hint="结论或依据站不住" tone="warning" />
      <Stat label="建议" value={count('low')} hint="能改更好，不改也能交" tone="neutral" />
      <Stat
        label="未覆盖"
        value={dimensions.length ? uncovered : '—'}
        hint={dimensions.length ? `本次共 ${dimensions.length} 个检查项` : '还没跑过检查'}
        tone="neutral"
      />
    </SectionCard>
  )
}
