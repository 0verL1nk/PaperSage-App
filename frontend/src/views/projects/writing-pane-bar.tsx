import { Eye, Files, MessageSquare, PenLine, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 手机端「单焦点工作台」的五个面板。 */
export type WritingPane = 'files' | 'editor' | 'preview' | 'ai' | 'comments'

const PANES = [
  { key: 'files', label: '文件', icon: Files },
  { key: 'editor', label: '编辑', icon: PenLine },
  { key: 'preview', label: '预览', icon: Eye },
  { key: 'ai', label: 'AI 助手', icon: Sparkles },
  { key: 'comments', label: '批注', icon: MessageSquare },
] as const satisfies ReadonlyArray<{ key: WritingPane; label: string; icon: typeof Eye }>

interface WritingPaneBarProps {
  value: WritingPane
  onChange: (pane: WritingPane) => void
  commentCount: number
  compiling: boolean
  compileFailed: boolean
}

export function WritingPaneBar({ value, onChange, commentCount, compiling, compileFailed }: WritingPaneBarProps) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const step = event.key === 'ArrowRight' ? 1 : -1
    const index = PANES.findIndex((pane) => pane.key === value)
    const next = PANES[(index + step + PANES.length) % PANES.length]
    onChange(next.key)
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-testid="writing-pane-${next.key}"]`)?.focus()
    })
  }

  return (
    <nav
      role="tablist"
      aria-label="写作视图"
      data-pane-bar
      onKeyDown={handleKeyDown}
      className="flex flex-none items-stretch border-t border-border/40 bg-background pb-safe"
    >
      {PANES.map((pane) => {
        const Icon = pane.icon
        const active = value === pane.key
        const badge = pane.key === 'comments' ? commentCount : 0
        return (
          <button
            key={pane.key}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`writing-pane-${pane.key}`}
            onClick={() => onChange(pane.key)}
            className={cn(
              'relative flex h-[52px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none',
              active ? 'text-primary' : 'text-muted-foreground',
            )}
          >
            <span className="relative">
              <Icon className="size-5" strokeWidth={active ? 2.2 : 1.8} />
              {badge > 0 && (
                <span className="absolute -right-2 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold leading-none text-primary-foreground">
                  {badge > 9 ? '9+' : badge}
                </span>
              )}
              {pane.key === 'preview' && compiling && (
                <span className="absolute -right-1 -top-0.5 size-1.5 animate-pulse rounded-full bg-primary" aria-hidden="true" />
              )}
              {pane.key === 'preview' && !compiling && compileFailed && (
                <span className="absolute -right-1 -top-0.5 size-1.5 rounded-full bg-destructive" aria-hidden="true" />
              )}
            </span>
            {/* button 上的字号类会被全局 button { font: inherit } 覆盖，字号写在 span 上 */}
            <span className="max-w-full truncate text-[11px] leading-none">{pane.key === 'preview' && compileFailed ? '预览·失败' : pane.label}</span>
            {pane.key === 'preview' && compiling && <span className="sr-only">（编译中，点此查看进度）</span>}
            {pane.key === 'preview' && !compiling && compileFailed && <span className="sr-only">（编译失败，点此查看原因）</span>}
          </button>
        )
      })}
    </nav>
  )
}
