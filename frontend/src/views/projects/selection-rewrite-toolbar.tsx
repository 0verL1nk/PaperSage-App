import { useEffect, useState } from 'react'
import { Loader2, Wand2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { RewriteMode } from '@/services/agent-api'

const MODES: Array<{ mode: RewriteMode; label: string }> = [
  { mode: 'polish', label: '学术润色' },
  { mode: 'expand', label: '逻辑扩写' },
  { mode: 'condense', label: '精简降冗' },
]

export interface SelectionRewriteToolbarProps {
  /** floating：贴着桌面端选区；sheet：手机端底部面板。 */
  variant: 'floating' | 'sheet'
  position?: { top: number; left: number }
  busy: boolean
  disabled?: boolean
  /** 游客没有模型权限：按钮置灰并给出登录入口，不能点了没反应。 */
  guest?: boolean
  onClose: () => void
  onRewrite: (mode: RewriteMode, instruction?: string) => void
}

/**
 * 选中文字后的改写入口。
 *
 * 只负责收集用户意图（模式 + 自定义要求），不生成任何文字——改写内容一律来自
 * 真实模型，前端不提供模板兜底。
 */
export function SelectionRewriteToolbar({
  variant, position, busy, disabled, guest, onClose, onRewrite,
}: SelectionRewriteToolbarProps) {
  const locked = busy || disabled || guest
  const [customOpen, setCustomOpen] = useState(false)
  const [instruction, setInstruction] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = (mode: RewriteMode, text?: string) => {
    onRewrite(mode, text)
    setCustomOpen(false)
    setInstruction('')
  }

  return (
    <div
      role="toolbar"
      aria-label="改写选中的文字"
      data-testid={`selection-rewrite-${variant}`}
      className={cn(
        'z-30 rounded-xl border border-border/60 bg-popover p-1.5 shadow-lg',
        variant === 'floating' ? 'absolute w-[260px]' : 'fixed inset-x-2 bottom-2',
      )}
      style={variant === 'floating' && position ? { top: position.top, left: position.left } : undefined}
    >
      <div className="flex flex-wrap items-center gap-1">
        {MODES.map((item) => (
          <Button
            key={item.mode}
            type="button"
            size="sm"
            variant="ghost"
            disabled={locked}
            className="min-h-[36px] rounded-lg px-2 text-[11px]"
            onClick={() => submit(item.mode)}
          >
            {item.label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={locked}
          aria-expanded={customOpen}
          className="min-h-[36px] rounded-lg px-2 text-[11px]"
          onClick={() => setCustomOpen((open) => !open)}
        >
          自定义改写
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="ml-auto size-9 rounded-md text-muted-foreground"
          aria-label="关闭改写菜单"
          onClick={onClose}
        >
          <X size={14} />
        </Button>
      </div>

      {guest && (
        <p className="mt-1.5 border-t border-border/40 pt-1.5 text-[11px] text-muted-foreground">
          改写需要登录账号。<a href="/auth" className="ml-1 font-medium text-primary hover:underline">去登录</a>
        </p>
      )}

      {customOpen && (
        <div className="mt-1.5 space-y-1.5 border-t border-border/40 pt-1.5">
          <input
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            maxLength={200}
            placeholder="想怎么改？例如：改得更简洁，保留引用"
            aria-label="改写要求"
            className="min-h-[40px] w-full rounded-lg border border-border/60 bg-background px-2.5 text-[11px] focus:outline-none focus:ring-2 focus:ring-primary/10"
          />
          <Button
            type="button"
            size="sm"
            className="min-h-[40px] w-full rounded-lg text-[11px]"
            disabled={locked || !instruction.trim()}
            onClick={() => submit('custom', instruction.trim())}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
            开始改写
          </Button>
        </div>
      )}

      {busy && (
        <p role="status" className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground">
          <Loader2 size={12} className="animate-spin" /> 正在生成改写建议…
        </p>
      )}
    </div>
  )
}
