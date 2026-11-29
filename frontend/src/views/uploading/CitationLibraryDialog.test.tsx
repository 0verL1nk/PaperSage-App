import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const state = vi.hoisted(() => ({
  isGuest: false,
  snapshot: { files: [] as { path: string; content: string }[], roots: ['main.tex'], truncated: false, warnings: [] },
  resolve: vi.fn(),
  fetchContent: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  refetch: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/store', () => ({ useSessionStore: (selector: (value: { isGuest: boolean }) => unknown) => selector({ isGuest: state.isGuest }) }))
vi.mock('@/hooks/use-project-snapshot', () => ({
  useProjectSnapshot: () => ({ data: state.snapshot, isPending: false, error: null, isFetching: false, refetch: state.refetch }),
  projectSnapshotKey: (projectId: string) => ['project-snapshot', projectId],
}))
vi.mock('@/services/citations-api', () => ({
  resolveCitation: state.resolve,
  citationErrorMessage: () => ({ message: '查不到', rateLimited: false }),
}))
vi.mock('@/services/latex-api', () => ({
  fetchLatexFileContent: state.fetchContent,
  saveLatexFile: state.save,
  createLatexFile: state.create,
}))

import { CitationLibraryDialog } from './CitationLibraryDialog'

const text = String.raw

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CitationLibraryDialog open onOpenChange={() => {}} projectId="p1" />
    </QueryClientProvider>,
  )
}

const resolved = {
  kind: 'doi' as const,
  value: '10.2000/new',
  entry: {
    type: 'article',
    key: 'li2024another',
    fields: { title: 'Another Paper', author: 'Li, Si', year: '2024', journal: 'New Journal' },
    bibtex: '@article{li2024another,\n  author = {Li, Si},\n  title = {Another Paper},\n  journal = {New Journal},\n  year = {2024}\n}\n',
  },
  warnings: [],
}

describe('CitationLibraryDialog', () => {
  beforeEach(() => {
    state.isGuest = false
    state.snapshot = {
      files: [
        { path: 'main.tex', content: text`\documentclass{article}
\begin{document}
\bibliography{refs}
\end{document}` },
        { path: 'refs.bib', content: '' },
      ],
      roots: ['main.tex'], truncated: false, warnings: [],
    }
    state.resolve.mockReset()
    state.fetchContent.mockReset().mockResolvedValue({ path: 'refs.bib', content: '' })
    state.save.mockReset().mockResolvedValue(undefined)
    state.create.mockReset().mockResolvedValue({})
    state.refetch.mockReset()
  })

  it('tells guests to sign in instead of faking an import', () => {
    state.isGuest = true
    renderDialog()
    expect(screen.getByText('登录后可以从 DOI 或 arXiv 导入文献。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '去登录' })).toBeInTheDocument()
  })

  it('resolves a DOI, previews the entry and appends it to the target .bib', async () => {
    state.resolve.mockResolvedValue(resolved)
    renderDialog()
    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.2000/new' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    expect(screen.getByDisplayValue('li2024another')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '写入文献库' }))
    await waitFor(() => expect(state.save).toHaveBeenCalled())
    const [, filePath, content] = state.save.mock.calls[0]
    expect(filePath).toBe('refs.bib')
    expect(content).toContain('@article{li2024another')
    expect(content).toContain('title = {Another Paper}')
  })

  it('defaults to skip when the same DOI is already in the library', async () => {
    state.snapshot.files[1] = {
      path: 'refs.bib',
      content: '@article{zhang2023, title={A Large Study}, doi={10.1000/xyz}}\n',
    }
    state.resolve.mockResolvedValue({
      ...resolved,
      value: '10.1000/xyz',
      entry: { ...resolved.entry, key: 'zhang2023a', fields: { ...resolved.entry.fields, doi: '10.1000/xyz' } },
    })
    renderDialog()
    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    expect(await screen.findByText('这篇文献已经在你的文献库里')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /跳过，不重复添加/ })).toBeChecked()

    state.fetchContent.mockResolvedValue({ path: 'refs.bib', content: state.snapshot.files[1].content })
    fireEvent.click(screen.getByRole('button', { name: '写入文献库' }))
    await waitFor(() => expect(state.fetchContent).toHaveBeenCalled())
    expect(state.save).not.toHaveBeenCalled()
  })
})
