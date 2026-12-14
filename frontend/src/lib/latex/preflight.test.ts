import { describe, expect, it } from 'vitest'
import { normalizePreflightPath, runPreflight, stripLatexComments } from './preflight'
import type { ScenarioProfile } from '@/types/scenario'

const text = String.raw

describe('runPreflight', () => {
  it('recognizes a multi-file thesis root and cross-file labels', () => {
    const result = runPreflight({
      files: [
        { path: 'thesis.tex', content: text`\documentclass{ctexart}
\begin{document}
\input{body/ch1}
\input{body/ch2}
\end{document}` },
        { path: 'body/ch1.tex', content: text`\chapter{绪论}
\label{sec:intro}
正文` },
        { path: 'body/ch2.tex', content: text`\chapter{方法}
参见第 \ref{sec:intro} 节。` },
      ],
    })
    expect(result.roots).toEqual(['thesis.tex'])
    expect(result.issues).toEqual([])
  })

  it('reports missing includes with file and line', () => {
    const result = runPreflight({
      files: [
        { path: 'thesis.tex', content: text`\documentclass{article}
\begin{document}
\input{body/missing}
\end{document}` },
      ],
    })
    const issue = result.issues.find((item) => item.rule === 'missing-include')
    expect(issue).toMatchObject({ severity: 'blocking', filePath: 'thesis.tex', line: 3, source: 'rule' })
  })

  it('ignores commands inside comments', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
% \ref{missing} \cite{missing} TODO
正文
\end{document}` },
      ],
    })
    expect(result.issues).toEqual([])
  })

  it('reports dangling refs, duplicate labels and unreferenced figures', () => {
    const result = runPreflight({
      files: [
        { path: 'ch1.tex', content: text`\section{一}
\label{fig:a}
\begin{figure}\label{fig:b}\end{figure}
\ref{fig:missing}` },
        { path: 'ch2.tex', content: text`\section{二}
\label{fig:a}` },
      ],
    })
    const rules = result.issues.map((item) => item.rule)
    expect(rules).toContain('dangling-ref')
    expect(rules).toContain('duplicate-label')
    expect(rules).toContain('unreferenced-float')
    expect(result.issues.find((item) => item.rule === 'dangling-ref')?.detail).toContain('fig:missing')
  })

  it('checks citation keys against bib entries', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\cite{known,missing}
\end{document}` },
        { path: 'refs.bib', content: '@article{known, title={A}}' },
      ],
    })
    const dangling = result.issues.filter((item) => item.rule === 'dangling-cite')
    expect(dangling).toHaveLength(1)
    expect(dangling[0].detail).toContain('missing')
  })

  it('flags missing bibliography when citations exist', () => {
    const result = runPreflight({
      files: [{ path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\cite{known}
\end{document}` }],
    })
    expect(result.issues.map((item) => item.rule)).toContain('no-bibliography')
  })

  it('flags missing root as blocking', () => {
    const result = runPreflight({ files: [{ path: 'chapter.tex', content: text`\section{没有主文件}` }] })
    expect(result.issues.find((item) => item.rule === 'no-root')).toMatchObject({ severity: 'blocking' })
  })

  it('flags TODO and leftover template text', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
论文标题 TODO
\end{document}` },
      ],
    })
    const rules = result.issues.map((item) => item.rule)
    expect(rules).toContain('todo-marker')
    expect(rules).toContain('template-placeholder')
  })

  it('flags the legacy English default placeholders', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\title{New Project}
Write your content here.
\end{document}` },
      ],
    })
    const details = result.issues
      .filter((item) => item.rule === 'template-placeholder')
      .map((item) => item.detail)
      .join('\n')
    expect(details).toContain('New Project')
    expect(details).toContain('Write your content here.')
  })

  it('tags every issue as a deterministic rule', () => {
    const result = runPreflight({ files: [] })
    expect(result.warnings).toContain('项目里还没有 .tex 文件。')
    for (const item of result.issues) expect(item.source).toBe('rule')
  })
})

describe('stripLatexComments', () => {
  it('keeps escaped percent signs', () => {
    expect(stripLatexComments(text`50\% 不是注释`)).toBe(text`50\% 不是注释`)
    expect(stripLatexComments('正文 % 注释\n下一行')).toBe('正文 \n下一行')
  })
})

describe('normalizePreflightPath', () => {
  it('normalizes windows separators and leading ./', () => {
    expect(normalizePreflightPath('./body\\ch1.tex')).toBe('body/ch1.tex')
  })
})

describe('runPreflight bibliography rules', () => {
  it('parses every extended cite command and skips nocite for dangling-cite', () => {
    const commandNames = [
      'nocite',
      'Cite',
      'Citep',
      'Citet',
      'parencites',
      'textcites',
      'autocites',
      'footcite',
      'smartcite',
      'supercite',
      'fullcite',
      'citealp',
      'citealt',
      'citeauthor',
      'citeyear',
      'citeyearpar',
    ]
    const citations = commandNames.map((name) => `${String.fromCharCode(92)}${name}{missing}`).join('\n')
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
${citations}
\end{document}`,
        },
        { path: 'refs.bib', content: '@article{known, title={A}}' },
      ],
    })
    const dangling = result.issues.filter((item) => item.rule === 'dangling-cite')
    expect(dangling).toHaveLength(commandNames.length - 1)
    expect(dangling[0].detail).toContain('missing')
  })

  it('skips verbatim environments and inline verb content', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\begin{verbatim}
\cite{in-verbatim} \ref{in-verbatim}
\end{verbatim}
\begin{lstlisting}[language=TeX]
\input{missing-listing}
\end{lstlisting}
\begin{minted}{latex}
\label{inside-minted}
\end{minted}
\begin{comment}
\cite{in-comment-env}
\end{comment}
\verb|\cite{inline-verb} \ref{inline-verb}|
\verb|100%| \cite{after-verb}
\end{document}`,
        },
        { path: 'refs.bib', content: '@article{known, title={A}}' },
      ],
    })
    const relevant = result.issues.filter((item) =>
      ['dangling-ref', 'missing-include', 'unreferenced-float'].includes(item.rule),
    )
    expect(relevant).toEqual([])
    const dangling = result.issues.filter((item) => item.rule === 'dangling-cite')
    const details = dangling.map((item) => item.detail).join('\n')
    expect(details).not.toContain('inline-verb')
    expect(details).toContain('after-verb')
  })

  it('resolves bibliography declarations relative to the declaring file', () => {
    const result = runPreflight({
      files: [
        {
          path: 'thesis.tex',
          content: text`\documentclass{article}
\begin{document}
\input{chapters/ch1}
\bibliography{refs, shared/extra}
\end{document}`,
        },
        { path: 'chapters/ch1.tex', content: text`\addbibresource{refs.bib}
\addbibresource{not-bib}` },
        { path: 'chapters/refs.bib', content: '@article{a, title={A}}' },
        { path: 'refs.bib', content: '@article{b, title={B}}' },
      ],
    })
    expect(result.bibFiles).toEqual(['refs.bib', 'shared/extra.bib', 'chapters/refs.bib'])
  })

  it('flags missing declared bibliography files', () => {
    const result = runPreflight({
      files: [{ path: 'chapters/ch1.tex', content: text`\section{一}
\addbibresource{refs.bib}` }],
    })
    const issue = result.issues.find((item) => item.rule === 'missing-bib-file')
    expect(issue).toMatchObject({ severity: 'serious', filePath: 'chapters/ch1.tex', line: 2 })
    expect(issue?.detail).toContain('chapters/refs.bib')
  })

  it('flags uncited entries but accepts nocite', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\cite{used}
\end{document}`,
        },
        { path: 'refs.bib', content: text`@article{used, title={U}}
@article{spare, title={S}}` },
      ],
    })
    const uncited = result.issues.filter((item) => item.rule === 'uncited-entry')
    expect(uncited).toHaveLength(1)
    expect(uncited[0]).toMatchObject({ severity: 'suggestion', filePath: 'refs.bib', line: 2 })
    expect(uncited[0].detail).toContain('spare')
    expect(uncited[0].detail).toContain(text`\nocite{spare}`)

    const withNocite = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\cite{used}
\nocite{spare}
\end{document}`,
        },
        { path: 'refs.bib', content: text`@article{used, title={U}}
@article{spare, title={S}}` },
      ],
    })
    expect(withNocite.issues.filter((item) => item.rule === 'uncited-entry')).toEqual([])
  })

  it('skips uncited-entry entirely when nocite{*} is present', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\nocite{*}
\end{document}`,
        },
        { path: 'refs.bib', content: '@article{spare, title={S}}' },
      ],
    })
    expect(result.issues.filter((item) => item.rule === 'uncited-entry')).toEqual([])
  })

  it('only checks declared bib files when declarations exist', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\cite{a}
\bibliography{refs}
\end{document}`,
        },
        { path: 'refs.bib', content: '@article{a, title={A}}' },
        { path: 'extra.bib', content: '@article{b, title={B}}' },
      ],
    })
    expect(result.issues.filter((item) => item.rule === 'uncited-entry')).toEqual([])
  })

  it('flags duplicate cite keys across bib files and bibitems', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\cite{dup}
\begin{thebibliography}{1}
\bibitem{dup} X
\end{thebibliography}
\end{document}`,
        },
        { path: 'a.bib', content: '@article{dup, title={A}}' },
        { path: 'b.bib', content: '@article{dup, title={B}}' },
      ],
    })
    const issue = result.issues.find((item) => item.rule === 'duplicate-citekey')
    expect(issue).toMatchObject({ severity: 'serious', title: '文献键重复' })
    expect(issue?.detail).toContain('a.bib:1')
    expect(issue?.detail).toContain('b.bib:1')
    expect(issue?.detail).toContain('main.tex:5')
  })

  it('flags broken bib entries without throwing', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\end{document}` },
        { path: 'refs.bib', content: '@article{broken, title={X}' },
      ],
    })
    const issue = result.issues.find((item) => item.rule === 'bib-parse-error')
    expect(issue).toMatchObject({ severity: 'suggestion', filePath: 'refs.bib', line: 1 })
    expect(issue?.detail).toContain('第 1 行')
  })

  it('still reports no-bibliography when the declared file is missing', () => {
    const result = runPreflight({
      files: [
        {
          path: 'main.tex',
          content: text`\documentclass{article}
\begin{document}
\cite{missing}
\bibliography{refs}
\end{document}`,
        },
      ],
    })
    const rules = result.issues.map((item) => item.rule)
    expect(rules).toContain('missing-bib-file')
    expect(rules).toContain('no-bibliography')
  })
})

describe('scenario structure rules', () => {
  const profile = (overrides: Partial<ScenarioProfile>): ScenarioProfile => ({
    key: 'undergraduate_thesis',
    version: 'test-v1',
    label: '本科毕业论文',
    summary: '',
    placeholders: ['请在此撰写'],
    sections: [],
    checks: {
      maxTopLevelSections: 0,
      requireAbstract: false,
      requireKeywords: false,
      requireBibliography: false,
    },
    recommendedNormPackKey: '',
    ...overrides,
  })

  const thesis = profile({
    sections: [
      { id: 'design', title: '设计', responsibility: '', filePath: 'sections/design.tex', required: true, order: 1 },
      { id: 'implementation', title: '实现', responsibility: '', filePath: 'sections/implementation.tex', required: true, order: 2 },
      { id: 'evaluation', title: '测试', responsibility: '', filePath: 'sections/evaluation.tex', required: true, order: 3 },
    ],
    checks: {
      deliveryChain: ['sections/design.tex', 'sections/implementation.tex', 'sections/evaluation.tex'],
      maxTopLevelSections: 0,
      requireAbstract: false,
      requireKeywords: false,
      requireBibliography: false,
    },
  })

  it('reports missing required sections and the thesis delivery chain', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
\input{sections/preface}
\end{document}` },
        { path: 'sections/preface.tex', content: text`\section{前言}
正文` },
      ],
      profile: thesis,
    })
    expect(result.issues.some((item) => item.rule === 'scenario-required-file' && item.severity === 'serious')).toBe(true)
    expect(result.issues.some((item) => item.rule === 'scenario-delivery-chain')).toBe(true)
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'scenario-delivery-chain', label: '设计—实现—测试交付链', status: 'issue' }),
    ]))
  })

  it('flags only the paper format rules for an intro paper profile', () => {
    const paper = profile({
      key: 'intro_paper',
      checks: {
        maxTopLevelSections: 1,
        requireAbstract: true,
        requireKeywords: true,
        requireBibliography: true,
      },
    })
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
\input{sections/one}
\input{sections/two}
\end{document}` },
        { path: 'sections/one.tex', content: text`\section{一}
正文` },
        { path: 'sections/two.tex', content: text`\section{二}
正文` },
      ],
      profile: paper,
    })
    const format = result.issues.find((item) => item.rule === 'scenario-format' && item.title === '小论文体例')
    expect(format?.detail).toContain('一级章节')
    expect(format?.detail).toContain('摘要')
    expect(format?.detail).toContain('参考文献')
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'scenario-format', label: '小论文体例', status: 'issue' }),
    ]))
  })

  it('does not register the paper format rule for a thesis profile without a section cap', () => {
    const thesisWithAbstract = profile({
      checks: {
        maxTopLevelSections: 0,
        requireAbstract: true,
        requireKeywords: true,
        requireBibliography: true,
      },
    })
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
\input{sections/one}
\end{document}` },
        { path: 'sections/one.tex', content: text`\section{一}
正文` },
      ],
      profile: thesisWithAbstract,
    })
    expect(result.checks.some((check) => check.id === 'scenario-format')).toBe(false)
    expect(result.issues.some((item) => item.rule === 'scenario-format')).toBe(false)
  })

  it('aggregates placeholder hits into one issue when a profile is present', () => {
    const result = runPreflight({
      files: [
        { path: 'a.tex', content: '请在此撰写「甲」的内容。' },
        { path: 'b.tex', content: '请在此撰写「乙」的内容。' },
      ],
      profile: profile({}),
    })
    const hits = result.issues.filter((item) => item.rule === 'template-placeholder')
    expect(hits).toHaveLength(1)
    expect(hits[0].detail).toContain('2 个文件')
  })

  it('reports adopted plan sections missing from the plan', () => {
    const result = runPreflight({
      files: [
        { path: 'sections/design.tex', content: text`\section{设计}
正文` },
        { path: 'sections/implementation.tex', content: text`\section{实现}
正文` },
        { path: 'sections/evaluation.tex', content: text`\section{测试}
正文` },
      ],
      profile: thesis,
      plan: { status: 'adopted', sections: [{ id: 'design', title: '设计', filePath: 'sections/design.tex' }] },
    })
    expect(result.issues.some((item) => item.rule === 'scenario-plan-align')).toBe(true)
  })

  it('does not require the bibliography file to appear in the chapter plan', () => {
    const withBib = profile({
      sections: [
        { id: 'design', title: '设计', responsibility: '', filePath: 'sections/design.tex', required: true, order: 1 },
        { id: 'references', title: '参考文献', responsibility: '', filePath: 'back/references.bib', required: true, order: 2 },
      ],
    })
    const result = runPreflight({
      files: [
        { path: 'sections/design.tex', content: text`\section{设计}
正文` },
        { path: 'back/references.bib', content: '@misc{a, title={A}}' },
      ],
      profile: withBib,
      plan: { status: 'adopted', sections: [{ id: 'design', title: '设计', filePath: 'sections/design.tex' }] },
    })
    expect(result.issues.some((item) => item.rule === 'scenario-plan-align')).toBe(false)
  })

  it('skips scenario rules for a legacy single-file project instead of reporting every chapter', () => {
    const result = runPreflight({
      files: [{ path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
\section{引言}
正文
\end{document}` }],
      profile: thesis,
    })
    expect(result.issues.some((item) => item.rule === 'scenario-required-file')).toBe(false)
    expect(result.issues.some((item) => item.rule === 'scenario-skeleton')).toBe(true)
    expect(result.checks.every((check) => check.status === 'skipped')).toBe(true)
  })

  it('checks existence against the server file list when the snapshot is truncated', () => {
    const result = runPreflight({
      files: [{ path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
\input{sections/design}
\end{document}` }],
      filePaths: ['main.tex', 'sections/design.tex', 'sections/implementation.tex', 'sections/evaluation.tex'],
      profile: thesis,
    })
    expect(result.issues.some((item) => item.rule === 'scenario-required-file')).toBe(false)
    expect(result.issues.some((item) => item.rule === 'snapshot-partial')).toBe(true)
    expect(result.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'scenario-delivery-chain', status: 'skipped' }),
    ]))
  })

  it('marks the scenario structure as unchecked when no profile is available', () => {
    const result = runPreflight({
      files: [{ path: 'main.tex', content: text`\documentclass{ctexart}
\begin{document}
正文
\end{document}` }],
    })
    expect(result.checks).toEqual([{ id: 'scenario-profile', label: '场景结构', status: 'unchecked' }])
  })
})

describe('编译入口依赖图谱扫描', () => {
  it('ignores orphan files that the root never includes', () => {
    const result = runPreflight({
      files: [
        { path: 'paper.tex', content: text`\documentclass{article}
\begin{document}
\input{sections/intro}
\end{document}` },
        { path: 'sections/intro.tex', content: text`\section{引言}
\cite{vaswani2017}` },
        // 导入真实论文后遗留的旧骨架：没有被主文件引用，不该混进统计。
        { path: 'sections/01-introduction.tex', content: text`\section{绪论}
TODO 补写
请在此撰写「绪论」的内容。` },
        { path: 'refs.bib', content: '@article{vaswani2017, title={Attention}}' },
      ],
    })
    expect(result.issues.filter((item) => item.filePath === 'sections/01-introduction.tex')).toEqual([])
    expect(result.issues.some((item) => item.rule === 'dangling-cite')).toBe(false)
  })

  it('counts top-level sections only before appendix', () => {
    const paper = {
      key: 'intro_paper' as const,
      version: 'test-v1',
      label: '入门级学术小论文',
      summary: '',
      placeholders: [],
      sections: [],
      checks: {
        maxTopLevelSections: 1,
        requireAbstract: false,
        requireKeywords: false,
        requireBibliography: false,
      },
      recommendedNormPackKey: '',
    }
    const build = (appendix: boolean) => runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\input{sections/body}
${appendix ? '\\appendix' : ''}
\input{sections/appendix}
\end{document}` },
        { path: 'sections/body.tex', content: text`\section{引言}
正文` },
        { path: 'sections/appendix.tex', content: text`\section{补充材料}
附录内容` },
      ],
      profile: paper,
    })
    expect(build(true).issues.some((item) => item.title === '小论文体例')).toBe(false)
    expect(build(false).issues.some((item) => item.title === '小论文体例')).toBe(true)
  })

  it('accepts citation keys that only exist in .bbl', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\cite{lewis2020rag}
\end{document}` },
        { path: 'main.bbl', content: text`\begin{thebibliography}{1}
\bibitem[Lewis et al.(2020)]{lewis2020rag}
Patrick Lewis. Retrieval-Augmented Generation.
\end{thebibliography}` },
      ],
    })
    expect(result.issues.some((item) => item.rule === 'dangling-cite')).toBe(false)
    expect(result.issues.some((item) => item.rule === 'no-bibliography')).toBe(false)
  })

  it('does not flag .bib and .bbl copies of the same key as duplicates', () => {
    const result = runPreflight({
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\cite{lewis2020rag}
\end{document}` },
        { path: 'refs.bib', content: '@article{lewis2020rag, title={RAG}}' },
        { path: 'main.bbl', content: text`\bibitem{lewis2020rag} RAG` },
      ],
    })
    expect(result.issues.some((item) => item.rule === 'duplicate-citekey')).toBe(false)
  })
})
