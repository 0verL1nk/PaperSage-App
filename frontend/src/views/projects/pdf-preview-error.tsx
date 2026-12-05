import { FileWarning, RefreshCw, RotateCw } from 'lucide-react'

import { StateBlock } from '@/components/shared'
import { Button } from '@/components/ui/button'

/**
 * PDF 预览加载失败时的补救入口。
 * react-pdf 默认会甩一句英文 “Failed to load PDF file.”——中文界面里既看不懂也没下一步，这里换掉。
 */
export function PdfPreviewError({ onRetryCompile, onReload }: {
  onRetryCompile: () => void
  onReload: () => void
}) {
  return (
    <StateBlock
      title="预览没能打开"
      description="这次生成的 PDF 没能显示在这里。多半是这次编译的结果不完整，重新编译一次通常就能看到；也可以先重试加载。"
      icon={FileWarning}
      className="mx-auto min-h-[480px] w-full max-w-[420px] justify-center"
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="min-h-[44px] gap-1.5 px-4" onClick={onRetryCompile}>
            <RefreshCw size={13} />
            重新编译
          </Button>
          <Button variant="outline" className="min-h-[44px] gap-1.5 px-4" onClick={onReload}>
            <RotateCw size={13} />
            重试加载
          </Button>
        </div>
      }
    />
  )
}
