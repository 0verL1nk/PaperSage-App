import { useTranslation } from 'react-i18next'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface ProjectDeleteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  permanent?: boolean
  onConfirm: () => Promise<void>
  isPending: boolean
  errorMessage?: string | null
}

// 项目名可能是连续的长字符串。确认前可滚动查看全名，操作区始终保留在弹窗内。
export function ProjectDeleteDialog({
  open, onOpenChange, name, permanent, onConfirm, isPending, errorMessage,
}: ProjectDeleteDialogProps) {
  const { t } = useTranslation()
  const confirm = async () => {
    try {
      await onConfirm()
      onOpenChange(false)
    } catch {
      // 保留弹窗和调用方提供的失败提示，允许重试。
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:[&>[data-slot=dialog-close]]:size-[44px] max-h-[90dvh] grid-cols-1 grid-rows-[minmax(0,1fr)_auto] sm:max-w-sm">
        <DialogHeader className="min-w-0 overflow-y-auto text-center [overflow-wrap:anywhere]">
          <div className="mx-auto rounded-full bg-destructive/10 p-3 text-destructive">
            <AlertTriangle className="size-6" aria-hidden />
          </div>
          <DialogTitle>{permanent ? '永久删除' : '删除项目'}</DialogTitle>
          <DialogDescription>
            {permanent ? `确定要永久删除 "${name}" 吗？此操作将无法撤销。` : `确定要删除 "${name}" 吗？删除后可从回收站恢复。`}
          </DialogDescription>
          {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={() => onOpenChange(false)} disabled={isPending}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" className="min-h-[44px]" onClick={confirm} disabled={isPending}>
            {isPending ? t('common.processing') : permanent ? '永久删除' : '删除'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
