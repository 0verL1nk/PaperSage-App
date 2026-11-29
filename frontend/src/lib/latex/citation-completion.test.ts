import { describe, expect, it } from 'vitest'
import {
  buildCiteCandidates, buildRefCandidates, detectCitationContext, mergeBufferLabels,
} from './citation-completion'
import type { BibEntry } from './bibtex'

const text = String.raw

describe('detectCitationContext', () => {
  it('detects \\cite and replaces from the opening brace', () => {
    expect(detectCitationContext(text`见 \cite{zha`)).toMatchObject({ kind: 'cite', prefix: 'zha', replaceStart: 8 })
  })

  it('supports optional arguments and replaces only the last key', () => {
    const context = detectCitationContext(text`\citep[see][p.~3]{alpha, be`)
    expect(context?.kind).toBe('cite')
    expect(context?.prefix).toBe('be')
    expect(context?.replaceStart).toBe(text`\citep[see][p.~3]{alpha, `.length)
  })

  it('detects \\ref and \\eqref', () => {
    expect(detectCitationContext(text`\ref{fig:`)).toMatchObject({ kind: 'ref', prefix: 'fig:' })
    expect(detectCitationContext(text`\eqref{eq:`)).toMatchObject({ kind: 'ref', prefix: 'eq:' })
  })

  it('does not trigger in comments or unknown commands', () => {
    expect(detectCitationContext(text`% \cite{a`)).toBeNull()
    expect(detectCitationContext(text`\citetext{a`)).toBeNull()
    expect(detectCitationContext('plain text')).toBeNull()
  })
})

describe('buildCiteCandidates', () => {
  const entry: BibEntry = {
    key: 'zhang2023large', type: 'article',
    fields: { title: 'A Large Study', author: 'Zhang, San', year: '2023' },
    title: 'A Large Study', authors: ['Zhang, San'], year: '2023',
    venue: 'Journal of Things', filePath: 'refs.bib', line: 1, start: 0, end: 10,
  }

  it('shows citekey, author/year and title/venue and supports search by author/title', () => {
    const [candidate] = buildCiteCandidates([entry])
    expect(candidate.label).toBe('zhang2023large')
    expect(candidate.detail).toBe('Zhang, San (2023)')
    expect(candidate.description).toBe('A Large Study · Journal of Things')
    expect(candidate.filterText).toContain('Zhang, San')
    expect(candidate.filterText).toContain('A Large Study')
  })
})

describe('buildRefCandidates', () => {
  it('shows kind, context and file:line', () => {
    const [candidate] = buildRefCandidates([
      { key: 'fig:arch', kind: 'figure', context: '系统架构', filePath: 'ch3.tex', line: 42 },
    ])
    expect(candidate.label).toBe('fig:arch')
    expect(candidate.detail).toBe('图 · 系统架构')
    expect(candidate.description).toBe('ch3.tex:42')
  })
})

describe('mergeBufferLabels', () => {
  it('lets the current buffer override project labels with the same key', () => {
    const merged = mergeBufferLabels(
      [{ key: 'fig:a', kind: 'figure', context: '旧标题', filePath: 'ch1.tex', line: 1 }],
      text`\section{新章节}
\label{fig:a}
\label{fig:new}`,
    )
    expect(merged.find((label) => label.key === 'fig:a')).toMatchObject({ filePath: '当前文件', kind: 'section' })
    expect(merged.some((label) => label.key === 'fig:new')).toBe(true)
  })
})
