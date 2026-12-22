/** Floating batch actions bar shown when documents are selected. */

import { FolderInput, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface BatchActionsBarProps {
  selectedCount: number
  onBatchMove: () => void
  onBatchRemark: () => void
  onBatchDelete: () => void
  onClearSelection: () => void
}

export function BatchActionsBar({
  selectedCount, onBatchMove, onBatchRemark, onBatchDelete, onClearSelection,
}: BatchActionsBarProps) {
  if (selectedCount === 0) return null

  return (
    <div
      role="region"
      aria-label="批量操作"
      className="flex flex-wrap items-center gap-2 px-4 lg:px-5 py-2 bg-muted/40 border-t border-border/50"
    >
      <span className="text-caption font-medium text-foreground tabular-nums">
        已选 {selectedCount} 项
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="sm" className="min-h-[44px] lg:min-h-[36px] text-xs gap-1.5 rounded-lg border-border/60" onClick={onBatchMove}>
          <FolderInput size={14} /> 移动
        </Button>
        <Button variant="outline" size="sm" className="min-h-[44px] lg:min-h-[36px] text-xs gap-1.5 rounded-lg border-border/60" onClick={onBatchRemark}>
          <Pencil size={14} /> 备注
        </Button>
        <Button variant="outline" size="sm" className="min-h-[44px] lg:min-h-[36px] text-xs gap-1.5 rounded-lg border-border/60 text-destructive hover:text-destructive" onClick={onBatchDelete}>
          <Trash2 size={14} /> 删除
        </Button>
      </div>
      <Button variant="ghost" size="sm" className="min-h-[44px] lg:min-h-[36px] text-xs ml-auto rounded-lg" onClick={onClearSelection}>
        取消选择
      </Button>
    </div>
  )
}
