import { describe, expect, it } from 'vitest'
import { proposalWarnings } from './proposal-warnings'

describe('proposal warnings', () => {
  it('stays silent when only wording changes', () => {
    expect(proposalWarnings('该方法收敛较慢。', '该方法的收敛速度较慢。')).toEqual([])
  })

  it('flags a fabricated citation key', () => {
    const warnings = proposalWarnings(
      '已有研究表明（\\cite{zhang2024}）。',
      '已有研究表明（\\cite{zhang2024,li2025}）。',
    )
    expect(warnings).toEqual(['这条建议新增了引用 li2025，请确认来源真实。'])
  })

  it('flags a removed citation even though the server blocks it', () => {
    const warnings = proposalWarnings('见 \\cite{wang2023} 的结论。', '见相关研究的结论。')
    expect(warnings.some((item) => item.includes('删除了引用 wang2023'))).toBe(true)
  })

  it('flags formula changes', () => {
    const warnings = proposalWarnings('损失函数为 $L=\\sum x_i$。', '损失函数为 $L=\\sum x_i^2$。')
    expect(warnings).toContain('公式内容有变化，请确认。')
  })

  it('ignores cross references that did not change', () => {
    expect(proposalWarnings('见 \\ref{fig:1}。', '详见 \\ref{fig:1}。')).toEqual([])
  })
})
