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
      description="这份 PDF 没能显示在这里，通常是预览重新载入时出了问题。先点「重试加载」；还打不开再重新编译一次。"
      icon={FileWarning}
      className="mx-auto min-h-[480px] w-full max-w-[420px] justify-center"
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="min-h-[44px] gap-1.5 px-4" onClick={onReload}>
            <RotateCw size={13} />
            重试加载
          </Button>
          <Button variant="outline" className="min-h-[44px] gap-1.5 px-4" onClick={onRetryCompile}>
            <RefreshCw size={13} />
            重新编译
          </Button>
        </div>
      }
    />
  )
}
