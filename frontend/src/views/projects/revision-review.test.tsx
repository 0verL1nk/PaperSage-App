import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { BasisDetails, RevisionDiff, RevisionWarnings, VerificationNote } from './revision-review'

describe('RevisionDiff', () => {
  it('renders an inline red/green diff for a rewrite', () => {
    const { container } = render(
      <RevisionDiff oldText="本文采用分阶段训练策略。" newText="本文采用分阶段训练方案。" />,
    )
    expect(screen.getByTestId('revision-diff-inline')).toBeInTheDocument()
    expect(container.querySelector('del')?.textContent).toContain('策略')
    expect(container.querySelector('ins')?.textContent).toContain('方案')
  })

  it('falls back to the stacked view for very long text', () => {
    render(<RevisionDiff oldText={'甲'.repeat(3000)} newText={'乙'.repeat(3000)} />)
    expect(screen.getByTestId('revision-diff-stacked')).toBeInTheDocument()
    expect(screen.getByText('原文')).toBeInTheDocument()
  })
})

describe('BasisDetails', () => {
  const EVIDENCE_BASIS = [{
    type: 'evidence' as const,
    stance: 'supports' as const,
    citeKey: 'zhang2023large',
    citeTitle: 'A Large Study of Things',
    citeAuthors: 'Zhang, San',
    citeYear: 2023,
    citeVenue: 'Journal of Testing',
    physicalPage: 7,
    quote: 'Large models improve retrieval quality.',
  }]

  it('标题优先显示，引用键等宽，页码说明可展开', () => {
    render(<BasisDetails basis={EVIDENCE_BASIS} />)
    fireEvent.click(screen.getByRole('button', { name: '参考依据' }))

    expect(screen.getByText('A Large Study of Things')).toBeInTheDocument()
    expect(screen.getByText('（Zhang, San，2023）')).toBeInTheDocument()
    expect(screen.getByText('· Journal of Testing')).toBeInTheDocument()
    const key = screen.getByText('zhang2023large')
    expect(key.tagName).toBe('CODE')
    expect(key).toHaveClass('font-mono')
    expect(screen.getByText('第 7 页')).toBeInTheDocument()

    const note = screen.getByRole('button', { name: '页码说明' })
    expect(note).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(note)
    expect(note).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('页码由 PDF 文本抽取定位，复杂版面可能与版面页相差一页。')).toBeInTheDocument()
  })
})

describe('RevisionWarnings', () => {
  it('renders nothing when only wording changes', () => {
    const { container } = render(<RevisionWarnings oldText="收敛较慢。" newText="收敛速度较慢。" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('warns about a newly added citation key', () => {
    render(<RevisionWarnings oldText={'见 \\cite{a}。'} newText={'见 \\cite{a,b}。'} />)
    expect(screen.getByTestId('revision-warnings')).toHaveTextContent('新增了引用 b')
  })
})

describe('VerificationNote', () => {
  it('没有核查结论时整段不显示（用户主动要求的改写不跑核查）', () => {
    const { container } = render(<VerificationNote />)
    expect(container).toBeEmptyDOMElement()
  })

  it('unverified 显示服务端给出的「证据核查不可用」原因', () => {
    render(<VerificationNote verification="unverified" reason="证据核查不可用：模型未配置。" />)
    expect(screen.getByText('证据核查不可用：模型未配置。')).toBeInTheDocument()
  })

  it('unverified 缺原因时也要显式提示不可用，不留空白', () => {
    render(<VerificationNote verification="unverified" />)
    expect(screen.getByText('证据核查不可用')).toBeInTheDocument()
  })

  it('四个真模型结论各显示中文标签与理由', () => {
    const cases = [
      ['supported', '依据核查：支持'],
      ['partial', '依据核查：部分支持'],
      ['unsupported', '依据核查：与依据不符'],
      ['insufficient', '依据核查：依据不足'],
    ] as const
    for (const [verification, label] of cases) {
      const { unmount } = render(<VerificationNote verification={verification} reason="依据里没有这句。" />)
      expect(screen.getByText(`${label}（依据里没有这句。）`)).toBeInTheDocument()
      unmount()
    }
  })
})
