import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { WritingCommentRail } from './writing-comment-rail'
import type { AgentChangeProposal } from '@/services/agent-api'

const base: AgentChangeProposal = {
  id: 'a', filePath: 'main.tex', oldText: '旧文', newText: '新文',
  reason: '补充研究问题的来源。', suggestionKind: 'logic_gap',
  sectionPath: '绪论 / 研究背景', status: 'pending',
  basis: [{ type: 'plan', stance: 'supports', sectionTitle: '研究背景', planRevision: 2 }],
}

function railProps(proposals: AgentChangeProposal[], activeFilePath = 'main.tex') {
  return {
    proposals,
    activeFilePath,
    activeId: null,
    anchorOf: (proposal: AgentChangeProposal) => ({
      start: proposal.id === 'a' ? 0 : 10,
      end: 5,
      // 模拟真实定位：只对当前文件正文定位，跨文件不得当作可定位。
      locatable: proposal.filePath === activeFilePath,
    }),
    notice: null,
    checking: false,
    isLoading: false,
    isError: false,
    onRetry: vi.fn(),
    onActivate: vi.fn(),
    onApply: vi.fn().mockResolvedValue(undefined),
    onReject: vi.fn().mockResolvedValue(undefined),
    onUndo: vi.fn().mockResolvedValue(undefined),
    onRecheck: vi.fn(),
    onRegenerate: vi.fn(),
    onClose: vi.fn(),
  }
}

describe('WritingCommentRail', () => {
  it('groups pending comments by section and shows processed separately', () => {
    render(
      <WritingCommentRail
        {...railProps([
          base,
          { ...base, id: 'b', sectionPath: '绪论 / 研究方法', reason: '方法部分需要补采样范围。' },
          { ...base, id: 'c', status: 'applied', reason: '已处理的一条。' },
        ])}
      />,
    )
    expect(screen.getByText('写作批注')).toBeInTheDocument()
    expect(screen.getByText('2 条待处理')).toBeInTheDocument()
    expect(screen.getByText('绪论 / 研究背景')).toBeInTheDocument()
    expect(screen.getByText('绪论 / 研究方法')).toBeInTheDocument()
    expect(screen.getByText('已处理')).toBeInTheDocument()
    expect(screen.getByText('已处理的一条。')).toBeInTheDocument()
  })

  it('activates a comment when its body is clicked', () => {
    const props = railProps([base])
    render(<WritingCommentRail {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /定位到这条批注/ }))
    expect(props.onActivate).toHaveBeenCalledWith('a')
  })

  it('shows the empty state and closes from the header', () => {
    const props = railProps([])
    render(<WritingCommentRail {...props} />)
    expect(screen.getByText('还没有写作批注')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '收起写作批注' }))
    expect(props.onClose).toHaveBeenCalled()
  })

  it('shows only the active file annotations when switching files without false stale warnings', () => {
    const other: AgentChangeProposal = {
      ...base,
      id: 'b',
      filePath: 'sections/intro.tex',
      sectionPath: '绪论 / 研究缺口',
      reason: '引言部分需要补充研究缺口。',
    }
    const { rerender } = render(<WritingCommentRail {...railProps([base, other], 'main.tex')} />)
    expect(screen.getByText('补充研究问题的来源。')).toBeInTheDocument()
    expect(screen.queryByText('引言部分需要补充研究缺口。')).not.toBeInTheDocument()
    expect(screen.getByText('其他文件还有 1 条待处理批注，切换到对应文件即可查看。')).toBeInTheDocument()
    expect(screen.queryByText('正文已变化，暂时无法定位。')).not.toBeInTheDocument()

    rerender(<WritingCommentRail {...railProps([base, other], 'sections/intro.tex')} />)
    expect(screen.getByText('引言部分需要补充研究缺口。')).toBeInTheDocument()
    expect(screen.queryByText('补充研究问题的来源。')).not.toBeInTheDocument()
    expect(screen.getByText('其他文件还有 1 条待处理批注，切换到对应文件即可查看。')).toBeInTheDocument()
    expect(screen.queryByText('正文已变化，暂时无法定位。')).not.toBeInTheDocument()
  })

  it('tells the user when only other files have pending annotations', () => {
    const other: AgentChangeProposal = {
      ...base, id: 'b', filePath: 'sections/intro.tex', reason: '引言部分需要补充研究缺口。',
    }
    render(<WritingCommentRail {...railProps([other], 'main.tex')} />)
    expect(screen.getByText('当前文件还没有写作批注')).toBeInTheDocument()
    expect(screen.getByText('其他文件还有 1 条待处理批注，切换到对应文件即可查看。')).toBeInTheDocument()
    expect(screen.queryByText('正文已变化，暂时无法定位。')).not.toBeInTheDocument()
  })

  it('still reports a stale location when the active file annotation no longer matches', () => {
    const props = railProps([base])
    props.anchorOf = () => ({ start: -1, end: -1, locatable: false })
    render(<WritingCommentRail {...props} />)
    expect(screen.getByText('正文已变化，暂时无法定位。')).toBeInTheDocument()
  })
})
