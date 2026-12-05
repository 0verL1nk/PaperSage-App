import { describe, expect, it } from 'vitest'
import { inlineDiff } from './inline-diff'

function text(segments: NonNullable<ReturnType<typeof inlineDiff>>): string {
  return segments.map((segment) => segment.text).join('')
}

describe('inline diff', () => {
  it('marks only the rewritten words', () => {
    const segments = inlineDiff('本文采用分阶段训练策略。', '本文采用分阶段训练方案。')
    expect(segments).not.toBeNull()
    expect(segments!.some((segment) => segment.kind === 'removed' && segment.text.includes('策略'))).toBe(true)
    expect(segments!.some((segment) => segment.kind === 'added' && segment.text.includes('方案'))).toBe(true)
    expect(segments!.some((segment) => segment.kind === 'equal' && segment.text.includes('本文采用分阶段训练'))).toBe(true)
  })

  it('keeps the full text on both sides', () => {
    const segments = inlineDiff('ABC DEF', 'ABC XYZ DEF')
    expect(text(segments!)).toBe('ABC XYZ DEF')
    expect(segments!.filter((segment) => segment.kind === 'removed')).toEqual([])
  })

  it('returns a single equal segment for identical text', () => {
    expect(inlineDiff('不变', '不变')).toEqual([{ kind: 'equal', text: '不变' }])
  })

  it('degrades to null when the text is too long to diff', () => {
    expect(inlineDiff('甲'.repeat(3000), '乙'.repeat(3000))).toBeNull()
  })
})
