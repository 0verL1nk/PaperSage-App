import { FileText, Play } from 'lucide-react'

import { StateBlock } from '@/components/shared'
import { Button } from '@/components/ui/button'

/** 未编译时的预览空态：一个真正的「编译当前项目」按钮，而不是看得见点不动的图标。 */
export function EmptyPreview({ onCompile, disabled }: { onCompile: () => void; disabled: boolean }) {
  return (
    <StateBlock
      title="还没有生成预览"
      description="点下面的按钮编译当前项目。第一次编译需要在本机准备 LaTeX 环境并下载所需宏包与字体，耗时取决于文档复杂度、网络与设备；之后编译会使用本机缓存，快很多。"
      icon={FileText}
      className="mx-auto min-h-[480px] w-full max-w-[420px] justify-center"
      action={
        <Button className="h-[44px] gap-1.5 px-4 text-[13px] lg:h-8 lg:px-3 lg:text-sm" onClick={onCompile} disabled={disabled}>
          <Play size={13} className="fill-current" />
          编译当前项目
        </Button>
      }
    />
  )
}
