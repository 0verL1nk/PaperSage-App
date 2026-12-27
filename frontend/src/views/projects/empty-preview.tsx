import { FileText, Play } from 'lucide-react'

import { StateBlock } from '@/components/shared'
import { Button } from '@/components/ui/button'

/** 未编译时的预览空态：一个真正的「编译当前项目」按钮，而不是看得见点不动的图标。 */
export function EmptyPreview({ onCompile, disabled }: { onCompile: () => void; disabled: boolean }) {
  return (
    <StateBlock
      compact
      title="还没有生成预览"
      description="首次编译会加载排版环境，后续自动缓存加速"
      icon={FileText}
      className="mx-auto min-h-full w-full max-w-[420px] justify-center"
      action={
        <Button variant="outline" className="min-h-[44px] gap-1.5 px-4 text-sm" onClick={onCompile} disabled={disabled}>
          <Play size={13} className="fill-current" />
          编译当前项目
        </Button>
      }
    />
  )
}
