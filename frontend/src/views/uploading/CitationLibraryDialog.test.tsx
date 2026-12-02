import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { FrontendApiError } from '@/services/errors'

const mocks = vi.hoisted(() => ({
  snapshot: {
    data: { files: [] as Array<{ path: string; content: string }>, roots: [] as string[], truncated: false, warnings: [] as string[] },
    isPending: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  resolve: vi.fn(),
  fetchContent: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/hooks/use-project-snapshot', () => ({
  useProjectSnapshot: () => mocks.snapshot,
  snapshotKeys: { project: (projectId: string) => ['project-snapshot', projectId] },
}))
vi.mock('@/hooks/use-compact-layout', () => ({ useIsMobile: () => false }))
vi.mock('@/services/citations-api', () => ({ resolveCitation: (...args: unknown[]) => mocks.resolve(...args) }))
vi.mock('@/services/latex-api', () => ({
  fetchLatexFileContent: (...args: unknown[]) => mocks.fetchContent(...args),
  saveLatexFile: (...args: unknown[]) => mocks.save(...args),
  createLatexFile: (...args: unknown[]) => mocks.create(...args),
}))
vi.mock('@/services/review-api', () => ({ reviewKeys: { options: () => ['review-options'] } }))
vi.mock('@/store', () => ({
  useSessionStore: (selector: (state: { isGuest: boolean }) => unknown) => selector({ isGuest: false }),
}))
vi.mock('sonner', () => ({ toast: { success: (...args: unknown[]) => mocks.toastSuccess(...args), error: (...args: unknown[]) => mocks.toastError(...args) } }))

import { CitationLibraryDialog } from './CitationLibraryDialog'

const RESOLVED = {
  kind: 'doi' as const,
  value: '10.1000/xyz123',
  entry: {
    type: 'article',
    key: 'zhang2023large',
    fields: {
      author: 'Zhang, San',
      title: 'A Large Study of Things',
      year: '2023',
      doi: '10.1000/xyz123',
    },
    bibtex: '@article{zhang2023large,\n  author = {Zhang, San},\n  title = {A Large Study of Things},\n  year = {2023},\n  doi = {10.1000/xyz123}\n}\n',
  },
  warnings: [],
}

const EXISTING = '@article{existing2020,\n  author = {Wang, Wu},\n  title = {An Existing Paper},\n  year = {2020}\n}\n'

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CitationLibraryDialog open onOpenChange={() => {}} projectId="project-1" />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mocks.snapshot.data = {
    files: [
      { path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n\\bibliography{references}\n\\end{document}\n' },
      { path: 'references.bib', content: EXISTING },
    ],
    roots: ['main.tex'],
    truncated: false,
    warnings: [],
  }
  mocks.snapshot.isPending = false
  mocks.snapshot.error = null
  mocks.resolve.mockReset()
  mocks.fetchContent.mockReset()
  mocks.save.mockReset()
  mocks.create.mockReset()
  mocks.toastSuccess.mockReset()
  mocks.toastError.mockReset()
  mocks.fetchContent.mockResolvedValue({ path: 'references.bib', content: EXISTING })
})

describe('CitationLibraryDialog', () => {
  it('解析成功后可写入目标 .bib', async () => {
    mocks.resolve.mockResolvedValue(RESOLVED)
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    expect(screen.getByText('A Large Study of Things')).toBeInTheDocument()
    expect(screen.getByLabelText('引用键')).toHaveValue('zhang2023large')

    fireEvent.click(screen.getByRole('button', { name: '写入文献库' }))

    await waitFor(() => expect(mocks.save).toHaveBeenCalled())
    const [projectId, path, content] = mocks.save.mock.calls[0] as [string, string, string]
    expect(projectId).toBe('project-1')
    expect(path).toBe('references.bib')
    expect(content).toContain(EXISTING.trim())
    expect(content).toContain('@article{zhang2023large')
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已写入 references.bib。')
  })

  it('重复 DOI 默认跳过，不写文件', async () => {
    mocks.snapshot.data = {
      ...mocks.snapshot.data,
      files: [
        { path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n\\bibliography{references}\n\\end{document}\n' },
        { path: 'references.bib', content: `${EXISTING}@article{zhang2023large,\n  author = {Zhang, San},\n  title = {A Large Study of Things},\n  year = {2023},\n  doi = {10.1000/xyz123}\n}\n` },
      ],
    }
    mocks.resolve.mockResolvedValue(RESOLVED)
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText('这篇文献已经在你的文献库里')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '写入文献库' }))

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('没有改动文献库。'))
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('查无此文时显示明确错误', async () => {
    mocks.resolve.mockRejectedValue(new FrontendApiError('没有查到这篇文献', { kind: 'backend', status: 404 }))
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/missing' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/没有查到这篇文献/)).toBeInTheDocument()
    expect(screen.queryByText('确认要导入的文献')).not.toBeInTheDocument()
  })

  it('上游故障显示「文献服务暂时不可用」，不误导成断网', async () => {
    mocks.resolve.mockRejectedValue(new FrontendApiError('Citation metadata unavailable', { kind: 'backend', status: 424 }))
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '2301.12345' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/文献服务暂时不可用/)).toBeInTheDocument()
    expect(screen.queryByText(/网络好像断开了/)).not.toBeInTheDocument()
  })

  it('新一轮查找会清掉上一轮的错误提示', async () => {
    mocks.resolve.mockRejectedValue(new FrontendApiError('Citation metadata unavailable', { kind: 'backend', status: 424 }))
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '2301.12345' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    expect(await screen.findByText(/文献服务暂时不可用/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/编号看起来不完整/)).toBeInTheDocument()
    expect(screen.queryByText(/文献服务暂时不可用/)).not.toBeInTheDocument()
  })

  it('首次新建 .bib 且 main.tex 无声明时默认勾选插入声明', async () => {
    mocks.snapshot.data = {
      files: [{ path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n正文\n\\end{document}\n' }],
      roots: ['main.tex'], truncated: false, warnings: [],
    }
    mocks.fetchContent.mockRejectedValue(new Error('not found'))
    mocks.create.mockResolvedValue({ file_path: 'references.bib' })
    mocks.resolve.mockResolvedValue(RESOLVED)
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '写入文献库' }))

    expect(await screen.findByText(/已新建 references\.bib/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('编号不完整时不发请求', async () => {
    renderDialog()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/编号看起来不完整/)).toBeInTheDocument()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})
