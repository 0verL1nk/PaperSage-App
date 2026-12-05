import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { RevisionDiff, RevisionWarnings } from './revision-review'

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
