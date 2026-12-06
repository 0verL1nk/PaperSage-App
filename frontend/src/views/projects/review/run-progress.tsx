import { LoaderCircle, Square } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { SectionCard, StatusBadge } from '@/components/shared'
import type { StatusTone } from '@/components/shared'
import type { ReviewRunView, ReviewUnitView } from '@/types/review'
import { REVIEW_DIMENSION_LABEL } from '../cross-chapter-review'

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const UNIT_TONE: Record<ReviewUnitView['status'], StatusTone> = {
  pending: 'neutral',
  running: 'info',
  succeeded: 'success',
  reused: 'success',
  failed: 'danger',
  cancelled: 'neutral',
}

const UNIT_LABEL: Record<ReviewUnitView['status'], string> = {
  pending: '等待中',
  running: '检查中',
  succeeded: '已完成',
  reused: '沿用上次',
  failed: '失败',
  cancelled: '已取消',
}

/**
 * 真实进度：数字来自服务端的单元状态，不是定时动画。
 * 每个单元 = 一个章节 × 一个检查项。
 */
export function RunProgress({
  run,
  cancelling,
  onCancel,
}: {
  run: ReviewRunView
  cancelling: boolean
  onCancel: () => void
}) {
  const live = run.status === 'queued' || run.status === 'running'
  const { total, finished, reused, failed, current } = run.progress
  const percent = total ? Math.round((finished / total) * 100) : 0

  const summary = {
    queued: '正在准备检查…',
    running: `正在检查 ${finished}/${total} 项`,
    succeeded: `检查完成：${total} 项`,
    partial: `${failed} 项检查失败，其余结果已保留`,
    failed: run.error || '检查没能跑完',
    cancelled: '已取消，本次不生成结果',
  }[run.status]

  return (
    <SectionCard
      title="检查进度"
      description="只统计真实跑完的检查项；失败的范围会在结果里标出来，不会当成没问题。"
      actions={live ? (
        <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={onCancel} disabled={cancelling}>
          <Square className="mr-1.5 size-3.5" />{cancelling ? '正在取消…' : '取消检查'}
        </Button>
      ) : null}
      contentClassName="space-y-3"
    >
      <div role="status" aria-live="polite" className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm">
          {live ? <LoaderCircle className="size-4 animate-spin text-primary" /> : null}
          <span className="font-medium">{summary}</span>
          <span className="text-caption text-muted-foreground">
            已用时 {formatElapsed(run.elapsedMs)}
            {reused > 0 ? ` · 沿用 ${reused} 个` : ''}
          </span>
        </div>
        <progress className="h-1.5 w-full accent-primary" max={Math.max(total, 1)} value={finished} aria-label={`已完成 ${percent}%`} />
        {current.length > 0 ? (
          <p className="text-caption text-muted-foreground">正在看：{current.join('、')}</p>
        ) : null}
      </div>

      {run.units.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {run.units.map((unit) => (
            <li key={unit.id}>
              <StatusBadge tone={UNIT_TONE[unit.status]} dot>
                {unit.label} · {unit.dimensions.map((key) => REVIEW_DIMENSION_LABEL[key] ?? key).join('、')} · {UNIT_LABEL[unit.status]}
              </StatusBadge>
            </li>
          ))}
        </ul>
      ) : null}

      {run.status === 'partial' && run.error ? (
        <p className="text-caption text-warning">{run.error}</p>
      ) : null}
      {run.status === 'failed' && run.error ? (
        <p className="text-caption text-destructive">{run.error}</p>
      ) : null}
    </SectionCard>
  )
}
