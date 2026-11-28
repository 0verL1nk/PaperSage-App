import { describe, expect, it } from 'vitest'
import { evaluateReviewChecks } from './review-checks'

const file = (file_path: string) => ({ id: file_path, file_path, content_type: 'text/x-tex', size_bytes: 0, last_saved_at: '' })

describe('evaluateReviewChecks', () => {
  it('reports a missing main file as an action', () => {
    expect(evaluateReviewChecks([], undefined)[0]).toMatchObject({ id: 'main-file', status: 'action' })
  })

  it('finds structure, leftover template text, missing references and missing included chapters', () => {
    const checks = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{ctexart}
\begin{document}
\title{论文标题} \cite{smith2025} \input{chapters/method}
从这里开始撰写。
\end{document}`)
    expect(checks.find((check) => check.id === 'document-structure')?.status).toBe('pass')
    expect(checks.find((check) => check.id === 'template-placeholders')?.status).toBe('warning')
    expect(checks.find((check) => check.id === 'references')?.status).toBe('warning')
    expect(checks.find((check) => check.id === 'included-files')?.detail).toContain('chapters/method')
  })

  it('flags the legacy English default template', () => {
    const checks = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{article}
\usepackage[utf8]{inputenc}
\title{New Project}
\author{}
\date{\today}
\begin{document}
\maketitle
\section{Introduction}
Write your content here.
\end{document}`)
    const check = checks.find((item) => item.id === 'template-placeholders')
    expect(check?.status).toBe('warning')
    expect(check?.detail).toContain('New Project')
    expect(check?.detail).toContain('Write your content here.')
  })

  it('passes once the Chinese skeleton placeholders are replaced', () => {
    const checks = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{ctexart}
\begin{document}
\title{基于大模型的写作辅助系统} \author{张三}
绪论正文。
\end{document}`)
    expect(checks.find((item) => item.id === 'template-placeholders')?.status).toBe('pass')
  })

  it('does not flag placeholders that only appear in comments', () => {
    const checks = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{ctexart}
\begin{document}
% \title{论文标题}
% Write your content here.
正文。
\end{document}`)
    expect(checks.find((item) => item.id === 'template-placeholders')?.status).toBe('pass')
  })

  it('recognizes existing bibliography and chapter files', () => {
    const checks = evaluateReviewChecks([file('main.tex'), file('refs.bib'), file('chapters/method.tex')], String.raw`\documentclass{article}
\begin{document}
\cite{smith2025} \bibliography{refs} \input{chapters/method}
\end{document}`)
    expect(checks.find((check) => check.id === 'references')?.status).toBe('pass')
    expect(checks.find((check) => check.id === 'included-files')?.status).toBe('pass')
  })

  it('ignores commented-out commands but keeps escaped percent lines', () => {
    const commented = evaluateReviewChecks([file('main.tex')], String.raw`% \documentclass{article}
% \begin{document}
% \end{document}
文字`)
    expect(commented.find((check) => check.id === 'document-structure')?.status).toBe('action')

    const escaped = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{article}
\begin{document}
50\% \cite{smith2025}
\end{document}`)
    expect(escaped.find((check) => check.id === 'references')?.status).toBe('warning')
  })

  it('flags a declared bibliography file that is absent from the project', () => {
    const checks = evaluateReviewChecks([file('main.tex')], String.raw`\documentclass{article}
\begin{document}
\cite{smith2025} \addbibresource{references/library.bib}
\end{document}`)
    expect(checks.find((check) => check.id === 'references')?.detail).toContain('references/library.bib')
  })
})
