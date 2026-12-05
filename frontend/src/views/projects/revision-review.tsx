import { useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'

import { inlineDiff } from '@/lib/latex/inline-diff'
import { proposalWarnings } from '@/lib/latex/proposal-warnings'
import { cn } from '@/lib/utils'
import type { ProposalBasis } from '@/services/agent-api'
import { formatBasisSummary, suggestionKindLabel } from './suggestion-display'

/**
 * 批注与聊天建议共用的展示原子。
 *
 * 只做静态枚举映射与排版，不生成/改写任何评语——评语始终是模型 reason 原文，
 * 避免前端模板冒充模型口吻。
 */

export function SuggestionTypeLabel({ kind, className }: { kind?: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground', className)}>
      <span className="size-1.5 rounded-full bg-primary/70" aria-hidden />
      {suggestionKindLabel(kind)}
    </span>
  )
}

/** 修订对比：行内红绿 diff；超长文本退回「原文 / 改为」两段式。 */
export function RevisionDiff({ oldText, newText }: { oldText: string; newText: string }) {
  const segments = inlineDiff(oldText, newText)
  if (!segments) {
    return (
      <div className="space-y-1.5 text-[12px] leading-5" data-testid="revision-diff-stacked">
        <div>
          <p className="mb-0.5 text-[10px] text-muted-foreground">原文</p>
          <p className="whitespace-pre-wrap break-words rounded-md border-l-2 border-border bg-muted/30 px-2 py-1.5 font-mono">
            {oldText}
          </p>
        </div>
        <div>
          <p className="mb-0.5 text-[10px] text-muted-foreground">改为</p>
          <p className="whitespace-pre-wrap break-words rounded-md border-l-2 border-primary/40 bg-primary/5 px-2 py-1.5 font-mono">
            {newText}
          </p>
        </div>
      </div>
    )
  }
  return (
    <p
      className="whitespace-pre-wrap break-words rounded-md border border-border/40 bg-muted/20 px-2 py-1.5 font-mono text-[12px] leading-5"
      data-testid="revision-diff-inline"
    >
      {segments.map((segment, index) =>
        segment.kind === 'equal' ? (
          <span key={index}>{segment.text}</span>
        ) : segment.kind === 'removed' ? (
          <del key={index} className="rounded-sm bg-destructive/15 text-destructive decoration-destructive/60">
            {segment.text}
          </del>
        ) : (
          <ins key={index} className="rounded-sm bg-success/20 text-foreground no-underline">
            {segment.text}
          </ins>
        ),
      )}
    </p>
  )
}

/** 引用/公式变化的确定性警示：只做结构对比，不提语义判断。 */
export function RevisionWarnings({ oldText, newText }: { oldText: string; newText: string }) {
  const warnings = proposalWarnings(oldText, newText)
  if (!warnings.length) return null
  return (
    <ul className="space-y-1" data-testid="revision-warnings">
      {warnings.map((warning) => (
        <li key={warning} className="flex items-start gap-1 text-[11px] leading-4 text-warning-strong">
          <AlertTriangle size={12} className="mt-0.5 flex-none" aria-hidden />
          <span>{warning}</span>
        </li>
      ))}
    </ul>
  )
}

/** 依据摘要：始终可见的一行，防止自动化偏见。 */
export function BasisSummary({ basis }: { basis?: ProposalBasis[] }) {
  return <p className="truncate text-[11px] text-muted-foreground">依据：{formatBasisSummary(basis)}</p>
}

/** 依据详情：默认折叠；只有 uncertain 才显示「依据存疑」。 */
export function BasisDetails({ basis }: { basis?: ProposalBasis[] }) {
  const [open, setOpen] = useState(false)
  if (!basis?.length) return null
  return (
    <div className="rounded-md border border-border/40">
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-1 px-2 py-1.5 text-left text-[11px] text-muted-foreground hover:text-foreground sm:min-h-8"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        参考依据
      </button>
      {open && (
        <ul className="space-y-1.5 border-t border-border/40 px-2 py-2">
          {basis.map((item, index) => (
            <li key={`${item.type}-${index}`} className="space-y-1 text-[11px] leading-5 text-muted-foreground">
              <p className="font-medium text-foreground">
                {item.type === 'plan'
                  ? `章节计划 · ${item.sectionTitle ?? item.sectionId ?? ''}`
                  : item.type === 'evidence'
                    ? `材料 · ${item.sourceName || '项目资料'}`
                    : item.type === 'paragraph'
                      ? '段落原文'
                      : `规范 · [${item.cite}] ${item.normTitle ?? ''}`}
                {item.stance === 'uncertain' && (
                  <span className="ml-1.5 rounded bg-warning/10 px-1 py-0.5 text-[10px] text-warning-strong">依据存疑</span>
                )}
              </p>
              {item.note && <p>{item.note}</p>}
              {item.quote && (
                <blockquote className="whitespace-pre-wrap break-words border-l-2 border-primary/30 pl-2">{item.quote}</blockquote>
              )}
              {item.type === 'norm' && item.normRule && <p>{item.normRule}</p>}
              {item.type === 'plan' && item.gap && <p>计划缺口：{item.gap}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** 只在非 high 时提示存疑；high 不额外贴标签。 */
export function ConfidenceNote({ confidence, reason }: { confidence?: string; reason?: string }) {
  if (!confidence || confidence === 'high') return null
  return (
    <p className="text-[11px] text-warning-strong">
      依据存疑{reason ? `：${reason}` : ''}
    </p>
  )
}
