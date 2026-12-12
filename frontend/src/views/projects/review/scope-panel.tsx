import { Play } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { SectionCard, StatusBadge } from '@/components/shared'
import type { ReviewDimensionKey } from '@/types/research'
import type { ReviewOptions } from '@/types/review'

function formatSize(bytes: number): string {
  if (!bytes) return '空文件'
  if (bytes < 1024) return `${bytes} 字`
  return `${(bytes / 1024).toFixed(1)} KB`
}

const PLAN_HINT: Record<ReviewOptions['plan']['status'], string> = {
  adopted: '将对照已采用的章节计划审阅',
  candidate: '未采用章节计划，仅按正文审阅',
  missing: '暂无章节计划，仅按正文审阅',
}

/**
 * 检查范围：章节 × 检查项。未勾选的部分不会出现在结果里，也不会被算作「没问题」。
 */
export function ScopePanel({
  options,
  unitIds,
  dimensionKeys,
  onUnitsChange,
  onDimensionsChange,
  incremental,
  onIncrementalChange,
  running,
  disabledReason,
  onStart,
  dimensionsAvailable = true,
}: {
  options: ReviewOptions
  unitIds: string[]
  dimensionKeys: ReviewDimensionKey[]
  onUnitsChange: (next: string[]) => void
  onDimensionsChange: (next: ReviewDimensionKey[]) => void
  incremental: boolean
  onIncrementalChange: (next: boolean) => void
  running: boolean
  disabledReason: string
  onStart: () => void
  /** 没有可用的模型时，逐章语义检查跑不了，勾选框要如实置灰。 */
  dimensionsAvailable?: boolean
}) {
  const selectableUnits = options.units.filter((unit) => !unit.empty)
  const chapterDimensions = options.dimensions.filter((dimension) => dimension.scope === 'chapter')
  const collectionDimensions = options.dimensions.filter((dimension) => dimension.scope === 'collection')

  const toggleUnit = (id: string, checked: boolean) => {
    onUnitsChange(checked ? [...unitIds, id] : unitIds.filter((item) => item !== id))
  }
  const toggleDimension = (key: ReviewDimensionKey, checked: boolean) => {
    onDimensionsChange(checked ? [...dimensionKeys, key] : dimensionKeys.filter((item) => item !== key))
  }

  return (
    <SectionCard
      title="检查范围"
      description={PLAN_HINT[options.plan.status]}
      actions={<StatusBadge tone="neutral">{options.scenarioLabel}</StatusBadge>}
      contentClassName="space-y-4"
    >
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-body-sm font-medium">章节（{unitIds.length}/{selectableUnits.length}）</p>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="xs" className="min-h-[44px]" onClick={() => onUnitsChange(selectableUnits.map((unit) => unit.id))}>
              全选
            </Button>
            <Button type="button" variant="ghost" size="xs" className="min-h-[44px]" onClick={() => onUnitsChange([])}>清空</Button>
          </div>
        </div>
        {options.units.length === 0 ? (
          <p className="rounded-md bg-muted/30 px-3 py-4 text-body-sm text-muted-foreground">
            暂无可检查章节，请先在写作页创建
          </p>
        ) : (
          <div className="max-h-60 space-y-0.5 overflow-y-auto pr-1">
            {options.units.map((unit) => (
              <label key={unit.id} className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-md px-1 py-1.5 hover:bg-muted/40">
                <Checkbox
                  id={`review-unit-${unit.id}`}
                  className="mt-0.5"
                  checked={unitIds.includes(unit.id)}
                  disabled={unit.empty}
                  onCheckedChange={(checked) => toggleUnit(unit.id, Boolean(checked))}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-body-sm font-medium">
                    {unit.title}
                    {unit.empty ? <StatusBadge tone="neutral">空文件</StatusBadge> : null}
                  </span>
                  <span className="block truncate text-caption text-muted-foreground">
                    {unit.filePaths.join('、')} · {formatSize(unit.sizeBytes)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div>
        <p className="mb-2 text-body-sm font-medium">检查项（{dimensionKeys.length}/{options.dimensions.length}）</p>
        {dimensionsAvailable ? null : (
          <p className="mb-2 rounded-md bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
            需配置 AI 模型后勾选运行
          </p>
        )}
        <div className="space-y-1">
          {[...chapterDimensions, ...collectionDimensions].map((dimension) => (
            <label key={dimension.key} className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-md px-1 py-1.5 hover:bg-muted/40">
              <Checkbox
                id={`review-dimension-${dimension.key}`}
                className="mt-0.5"
                disabled={!dimensionsAvailable}
                checked={dimensionKeys.includes(dimension.key)}
                onCheckedChange={(checked) => toggleDimension(dimension.key, Boolean(checked))}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5 text-body-sm font-medium">
                  {dimension.label}
                  <StatusBadge tone="neutral">{dimension.scope === 'chapter' ? '逐章' : '全书一次'}</StatusBadge>
                </span>
                <span className="block text-caption text-muted-foreground">{dimension.description}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {options.warnings.length > 0 ? (
        <ul className="space-y-1 rounded-md bg-muted/30 px-3 py-2 text-caption text-muted-foreground">
          {options.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      ) : null}

      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
        <label htmlFor="review-incremental" className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
          <Switch id="review-incremental" checked={incremental} onCheckedChange={onIncrementalChange} />
          内容没变的章节沿用上次结果
        </label>
      </div>

      <div className="space-y-2">
        <Button type="button" className="min-h-[44px] w-full" onClick={onStart} disabled={Boolean(disabledReason) || running}>
          <Play className="mr-2 size-4" />
          {running ? '正在检查…' : '开始检查'}
        </Button>
        {disabledReason ? <p className="text-caption text-muted-foreground">{disabledReason}</p> : null}
      </div>
    </SectionCard>
  )
}
