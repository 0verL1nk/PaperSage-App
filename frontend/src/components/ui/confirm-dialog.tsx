"use client"

import { useState } from "react"
import { useTranslation } from "react-i18next"
import { AlertTriangle, Info } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: "default" | "destructive"
  /** 非破坏性确认（如新建）用 neutral：图标不再是红色警告三角。 */
  tone?: "destructive" | "neutral"
  onConfirm: () => void | Promise<void>
  isPending?: boolean
  /** 非空时在对话框内展示失败原因；弹窗保持打开，供用户重试或取消。 */
  errorMessage?: string | null
  /** 内容已一致等无需执行的情况：确认按钮置灰。 */
  confirmDisabled?: boolean
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmText,
  cancelText,
  variant = "default",
  tone = "destructive",
  onConfirm,
  isPending = false,
  errorMessage,
  confirmDisabled = false,
}: ConfirmDialogProps) {
  const { t } = useTranslation()
  const handleConfirm = async () => {
    try {
      await onConfirm()
      onOpenChange(false)
    } catch {
      // 失败时保持打开，由调用方通过 errorMessage 展示原因。
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <div className={cn("mx-auto rounded-full p-3", tone === "neutral" ? "bg-primary/10" : "bg-destructive/10")}>
            {tone === "neutral"
              ? <Info className="h-6 w-6 text-primary" />
              : <AlertTriangle className="h-6 w-6 text-destructive" />}
          </div>
          <DialogTitle className="text-center">{title}</DialogTitle>
          <DialogDescription className="text-center">
            {description}
          </DialogDescription>
        </DialogHeader>
        {errorMessage ? (
          <p role="alert" className="text-center text-sm text-destructive">
            {errorMessage}
          </p>
        ) : null}
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isPending}
          >
            {cancelText ?? t('common.cancel')}
          </Button>
          <Button
            variant={variant === "destructive" ? "destructive" : "default"}
            onClick={handleConfirm}
            disabled={isPending || confirmDisabled}
          >
            {isPending ? t('common.processing') : confirmText ?? t('common.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// Hook for easy usage
interface UseConfirmDialogOptions {
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: "default" | "destructive"
  onConfirm: () => void | Promise<void>
}

export function useConfirmDialog() {
  const [dialog, setDialog] = useState<{
    open: boolean
    options: UseConfirmDialogOptions | null
  }>({
    open: false,
    options: null,
  })

  const confirm = (options: UseConfirmDialogOptions) => {
    setDialog({ open: true, options })
  }

  const ConfirmDialogComponent = () => {
    if (!dialog.options) return null
    return (
      <ConfirmDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((prev) => ({ ...prev, open }))}
        {...dialog.options}
      />
    )
  }

  return { confirm, ConfirmDialog: ConfirmDialogComponent }
}
