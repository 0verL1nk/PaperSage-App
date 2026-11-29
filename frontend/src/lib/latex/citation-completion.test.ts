import { describe, expect, it } from 'vitest'
import { parseBibEntries } from './bibtex'
import {
  citeCandidatesFromEntries,
  citeSuggestion,
  collectLabelCandidates,
  detectCitationContext,
  labelSuggestion,
} from './citation-completion'

const text = String.raw
const slash = String.fromCharCode(92)

describe('detectCitationContext', () => {
  it('detects a cite key after a comma with optional args', () => {
    const line = text`\citep[see][p.~3]{a,b`
    expect(detectCitationContext(line)).toEqual({
      kind: 'cite',
      replaceStart: line.lastIndexOf('b'),
      prefix: 'b',
    })
  })

  it('returns an empty prefix right after the brace', () => {
    expect(detectCitationContext(text`\cite{`)).toEqual({ kind: 'cite', replaceStart: 6, prefix: '' })
  })

  it('keeps whitespace after the comma inside the prefix', () => {
    const line = text`\cite{a, b`
    expect(detectCitationContext(line)).toEqual({
      kind: 'cite',
      replaceStart: line.lastIndexOf(',') + 1,
      prefix: ' b',
    })
  })

  it('returns null after the closing brace', () => {
    expect(detectCitationContext(text`\cite{a}`)).toBeNull()
    expect(detectCitationContext(text`\ref{fig:a} 后面`)).toBeNull()
  })

  it('ignores comments and honours escaped percent signs', () => {
    expect(detectCitationContext(text`% \cite{a`)).toBeNull()
    expect(detectCitationContext(text`正文 \cite{a % 注释`)).toBeNull()
    const escaped = text`50\% \cite{a`
    expect(detectCitationContext(escaped)).toMatchObject({ kind: 'cite', prefix: 'a' })
  })

  it('distinguishes ref commands from cite commands', () => {
    expect(detectCitationContext(text`\ref{fig:a`)).toMatchObject({ kind: 'ref', prefix: 'fig:a' })
    expect(detectCitationContext(text`\eqref{eq:a`)).toMatchObject({ kind: 'ref' })
    expect(detectCitationContext(text`\autoref{sec:a`)).toMatchObject({ kind: 'ref' })
    expect(detectCitationContext(text`\pageref{page`)).toMatchObject({ kind: 'ref' })
    expect(detectCitationContext(text`\cref{fig:a`)).toMatchObject({ kind: 'ref' })
    expect(detectCitationContext(text`\Cref{fig:a`)).toMatchObject({ kind: 'ref' })
  })

  it('recognises the biblatex variants, starred and capitalised forms', () => {
    const commands = [
      'cite',
      'citep',
      'citet',
      'textcite',
      'autocite',
      'parencite',
      'footcite',
      'smartcite',
      'supercite',
      'fullcite',
      'citealp',
      'citealt',
      'citeauthor',
      'citeyear',
      'citeyearpar',
      'Cite',
      'Citep',
      'Citet',
    ]
    for (const command of commands) {
      expect(detectCitationContext(slash + command + '{k')?.kind).toBe('cite')
      expect(detectCitationContext(slash + command + '*{k')?.kind).toBe('cite')
    }
  })

  it('uses the last unclosed command on the line', () => {
    const line = text`\cite{a} 又见 \ref{sec:b`
    expect(detectCitationContext(line)).toMatchObject({ kind: 'ref', prefix: 'sec:b' })
  })

  it('returns null without a command or an open brace', () => {
    expect(detectCitationContext('普通文本')).toBeNull()
    expect(detectCitationContext('{a')).toBeNull()
    expect(detectCitationContext(text`\cite`)).toBeNull()
  })
})

describe('collectLabelCandidates', () => {
  it('infers a figure label from the innermost float and its caption', () => {
    const candidates = collectLabelCandidates([
      {
        path: 'main.tex',
        content: text`\section{引言}
\begin{figure}
\caption{系统架构}
\label{fig:arch}
\end{figure}`,
      },
    ])
    expect(candidates).toEqual([
      { label: 'fig:arch', kind: 'figure', title: '系统架构', filePath: 'main.tex', line: 4 },
    ])
  })

  it('supports starred floats and captions with a short title', () => {
    const candidates = collectLabelCandidates([
      {
        path: 'main.tex',
        content: text`\begin{table*}
\caption[短标题]{结果对比}
\label{tab:res}
\end{table*}`,
      },
    ])
    expect(candidates[0]).toMatchObject({ kind: 'table', title: '结果对比' })
  })

  it('maps math environments to equation and falls back to the section title', () => {
    const candidates = collectLabelCandidates([
      {
        path: 'main.tex',
        content: text`\section{公式推导}
\begin{align}
a &= b
\label{eq:ab}
\end{align}`,
      },
    ])
    expect(candidates[0]).toMatchObject({ kind: 'equation', title: '公式推导', line: 4 })
  })

  it('classifies a label under a section as section', () => {
    const candidates = collectLabelCandidates([
      { path: 'main.tex', content: text`\section{方法}
\label{sec:method}` },
    ])
    expect(candidates[0]).toMatchObject({ kind: 'section', title: '方法', line: 2 })
  })

  it('falls back to other when there is neither env nor section', () => {
    const candidates = collectLabelCandidates([{ path: 'main.tex', content: text`\label{lonely}` }])
    expect(candidates[0]).toMatchObject({ kind: 'other', title: '' })
  })

  it('uses each float own caption and truncates to 80 chars', () => {
    const long = '长'.repeat(100)
    const candidates = collectLabelCandidates([
      {
        path: 'main.tex',
        content: text`\begin{figure}\caption{第一张}\label{fig:1}\end{figure}
\begin{figure}\caption{${long}}\label{fig:2}\end{figure}`,
      },
    ])
    expect(candidates.map((candidate) => candidate.title)).toEqual(['第一张', '长'.repeat(80)])
  })

  it('skips labels in comments and verbatim blocks', () => {
    const candidates = collectLabelCandidates([
      {
        path: 'main.tex',
        content: text`% \label{gone:comment}
\begin{verbatim}
\label{gone:verbatim}
\end{verbatim}
\label{kept}`,
      },
    ])
    expect(candidates.map((candidate) => candidate.label)).toEqual(['kept'])
  })

  it('puts the current buffer first and lets it win on duplicate labels', () => {
    const candidates = collectLabelCandidates(
      [
        { path: 'z.tex', content: text`\label{dup}
\label{z}` },
        { path: 'a.tex', content: text`\label{dup}
\label{a}` },
      ],
      { path: 'main.tex', content: text`\section{编辑中}
\label{dup}` },
    )
    expect(candidates.map((candidate) => candidate.label)).toEqual(['dup', 'a', 'z'])
    expect(candidates[0]).toMatchObject({ kind: 'section', title: '编辑中' })
  })
})

describe('citeCandidatesFromEntries', () => {
  it('maps bib fields to candidates', () => {
    const entries = parseBibEntries(
      'refs.bib',
      text`@article{smith2020,
  title = {Deep Learning},
  author = {LeCun},
  year = {2015},
}`,
    )
    expect(citeCandidatesFromEntries(entries)).toEqual([
      { key: 'smith2020', title: 'Deep Learning', author: 'LeCun', year: '2015', filePath: 'refs.bib', line: 1 },
    ])
  })
})

describe('suggestions', () => {
  const base = { key: 'smith2020', title: 'Deep Learning', author: 'LeCun', year: '2015', filePath: 'refs.bib', line: 1 }

  it('formats a cite suggestion', () => {
    expect(citeSuggestion(base)).toEqual({
      label: 'smith2020',
      detail: 'Deep Learning · LeCun (2015)',
      insertText: 'smith2020',
      filterText: 'smith2020 Deep Learning LeCun 2015',
      sortText: 'smith2020',
    })
  })

  it('omits empty author and year parts', () => {
    expect(citeSuggestion({ ...base, author: '', year: '' }).detail).toBe('Deep Learning')
    expect(citeSuggestion({ ...base, author: '', title: '' }).detail).toBe('(2015)')
    expect(citeSuggestion({ ...base, year: '' }).detail).toBe('Deep Learning · LeCun')
  })

  it('truncates the cite title to 72 chars', () => {
    const long = 'A'.repeat(100)
    const detail = citeSuggestion({ ...base, title: long }).detail
    expect(detail.startsWith('A'.repeat(72) + ' · LeCun (2015)')).toBe(true)
  })

  it('formats a label suggestion with the kind in Chinese', () => {
    expect(
      labelSuggestion({ label: 'fig:arch', kind: 'figure', title: '架构', filePath: 'main.tex', line: 4 }),
    ).toEqual({
      label: 'fig:arch',
      detail: '图 · 架构 · main.tex:4',
      insertText: 'fig:arch',
      filterText: 'fig:arch 架构 main.tex',
      sortText: 'fig:arch',
    })
    expect(labelSuggestion({ label: 'x', kind: 'table', title: '', filePath: 'a.tex', line: 1 }).detail).toBe('表 ·  · a.tex:1')
    expect(labelSuggestion({ label: 'x', kind: 'equation', title: '', filePath: 'a.tex', line: 1 }).detail).toContain('公式')
    expect(labelSuggestion({ label: 'x', kind: 'section', title: '', filePath: 'a.tex', line: 1 }).detail).toContain('章节')
    expect(labelSuggestion({ label: 'x', kind: 'other', title: '', filePath: 'a.tex', line: 1 }).detail).toContain('标签')
  })
})
