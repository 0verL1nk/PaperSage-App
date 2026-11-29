import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

const state = vi.hoisted(() => ({
  data: null as { files: { path: string; content: string }[]; roots: string[]; truncated: boolean; warnings: string[] } | null,
  isPending: false,
  error: null as Error | null,
  isFetching: false,
  refetch: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/hooks/use-project-snapshot', () => ({ useProjectSnapshot: () => state }))

import { ReviewPreflightCard } from './ReviewPreflightCard'

const text = String.raw

describe('ReviewPreflightCard', () => {
  beforeEach(() => {
    state.data = { files: [], roots: [], truncated: false, warnings: [] }
    state.isPending = false
    state.error = null
    state.isFetching = false
  })

  it('shows the loading state while the snapshot is pending', () => {
    state.isPending = true
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('正在读取项目文件…')).toBeInTheDocument()
  })

  it('shows an actionable error with retry', () => {
    state.error = new Error('boom')
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('项目文件没有读完，暂时无法检查。')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /重新读取/ }).length).toBeGreaterThan(0)
  })

  it('shows the empty-project state', () => {
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('项目里还没有 .tex 文件。')).toBeInTheDocument()
  })

  it('summarizes problems and keeps suggestions collapsed', () => {
    state.data = {
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\cite{missing}
\bibliography{refs}
\end{document}` },
        { path: 'refs.bib', content: '@book{unused, title={Unused}}' },
      ],
      roots: ['main.tex'], truncated: false, warnings: [],
    }
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('检查了 2 个文件：1 处需要处理，1 处建议确认。')).toBeInTheDocument()
    expect(screen.getByText('引用了不存在的文献键')).toBeInTheDocument()
    expect(screen.queryByText('文献没有被正文引用')).not.toBeInTheDocument()
    expect(screen.getByText('建议确认（1）')).toBeInTheDocument()
  })

  it('reports a clean project', () => {
    state.data = {
      files: [{ path: 'main.tex', content: text`\documentclass{article}
\begin{document}
正文
\end{document}` }],
      roots: ['main.tex'], truncated: false, warnings: [],
    }
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('没有发现结构和引用问题。')).toBeInTheDocument()
  })

  it('marks the card as rules, not AI', () => {
    render(<ReviewPreflightCard projectId="p1" />)
    expect(screen.getByText('规则 · 非 AI')).toBeInTheDocument()
  })
})
