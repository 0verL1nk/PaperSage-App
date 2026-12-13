import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { FrontendApiError } from '@/services/errors'

const mocks = vi.hoisted(() => ({
  list: {
    data: { items: [] as Array<Record<string, unknown>>, total: 0, page: 1, pageSize: 200 },
    isPending: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  documents: [] as Array<Record<string, unknown>>,
  previewImport: vi.fn(),
  confirmImport: vi.fn(),
  previewSync: vi.fn(),
  confirmSync: vi.fn(),
  bindSource: vi.fn(),
  createFile: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/services/references-api', async (importOriginal) => ({
  // 文案表用真实现，避免测试自己复制一份措辞。
  ...(await importOriginal<typeof import('@/services/references-api')>()),
  useReferences: () => mocks.list,
  previewImport: (...args: unknown[]) => mocks.previewImport(...args),
  confirmImport: (...args: unknown[]) => mocks.confirmImport(...args),
  previewSync: (...args: unknown[]) => mocks.previewSync(...args),
  confirmSync: (...args: unknown[]) => mocks.confirmSync(...args),
  bindReferenceSource: (...args: unknown[]) => mocks.bindSource(...args),
}))
vi.mock('@/services/files-api', () => ({
  useDocuments: () => ({ data: mocks.documents }),
}))
vi.mock('@/services/latex-api', () => ({
  createLatexFile: (...args: unknown[]) => mocks.createFile(...args),
}))
vi.mock('@/services/review-api', () => ({ reviewKeys: { options: () => ['review-options'] } }))
vi.mock('@/store', () => ({
  useSessionStore: (selector: (state: { isGuest: boolean }) => unknown) => selector({ isGuest: false }),
}))
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}))

import { ReferenceWorkbench } from './ReferenceWorkbench'

const PREVIEW = {
  source: 'doi',
  dryRun: true,
  bibPath: 'references.bib',
  planToken: 'plan-1',
  snapshotHash: 'snap-1',
  resolved: {
    entryType: 'article',
    citeKey: 'zhang2023large',
    title: 'A Large Study of Things',
    authors: [{ family: 'Zhang', given: 'San' }],
    year: 2023,
    venue: 'Nature',
    doi: '10.1000/xyz123',
    fields: {},
  },
  summary: { created: 1, updated: 0, unchanged: 0, restored: 0, skipped: 0, errors: 0 },
  entries: [{ citeKey: 'zhang2023large', entryType: 'article', title: 'A Large Study of Things', year: 2023, action: 'create' }],
}

const SYNC_PLAN = {
  strategy: 'push',
  bibPath: 'references.bib',
  dryRun: true,
  planToken: 'sync-1',
  summary: { clean: 0, created: 1, updated: 0, deleted: 0, restored: 0, skipped: 0, conflict: 0, error: 0 },
  actions: [{ citeKey: 'zhang2023large', action: 'create' }],
}

const CONFLICT_KEY = 'conflict2022both'

// 服务端在冲突时会连两侧原文一起返回，界面必须原样展示给用户。
const BOTH_CHANGED = {
  citeKey: CONFLICT_KEY,
  action: 'conflict',
  reason: 'both_changed',
  conflictOptions: ['keep_db', 'use_file', 'skip'],
  db: {
    citeKey: CONFLICT_KEY,
    title: 'An Existing Paper',
    revision: 3,
    bib: `@article{${CONFLICT_KEY},\n  title = {An Existing Paper}\n}\n`,
  },
  file: {
    key: CONFLICT_KEY,
    line: 12,
    bib: `@article{${CONFLICT_KEY},\n  title = {A Different Title}\n}\n`,
  },
}

const EXISTING = {
  id: 'ref-1',
  citeKey: 'wang2020existing',
  entryType: 'article',
  title: 'An Existing Paper',
  authors: [{ family: 'Wang', given: 'Wu' }],
  year: 2020,
  venue: 'Journal of Tests',
  doi: '',
  arxivId: '',
  abstract: null,
  fields: {},
  bib: '',
  bibPath: 'references.bib',
  revision: 1,
  importOrigin: 'doi',
  linkedSourceId: null,
  evidenceStatus: 'none',
  state: 'active',
  createdAt: '2026-12-13T00:00:00Z',
  updatedAt: '2026-12-13T00:00:00Z',
}

function renderWorkbench() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ReferenceWorkbench open onOpenChange={() => {}} projectId="project-1" />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mocks.list.data = { items: [EXISTING], total: 1, page: 1, pageSize: 200 }
  mocks.list.isPending = false
  mocks.list.error = null
  mocks.documents = [{ id: 'doc-1', name: 'my-paper.pdf', sourceId: 'src-1' }]
  mocks.previewImport.mockReset()
  mocks.confirmImport.mockReset()
  mocks.previewSync.mockReset()
  mocks.confirmSync.mockReset()
  mocks.bindSource.mockReset()
  mocks.createFile.mockReset()
  mocks.toastSuccess.mockReset()
  mocks.toastError.mockReset()
  mocks.confirmImport.mockResolvedValue({})
  mocks.confirmSync.mockResolvedValue({})
  mocks.bindSource.mockResolvedValue({})
  mocks.createFile.mockResolvedValue({})
})

describe('ReferenceWorkbench', () => {
  it('预览后确认：先落库，再由服务端把 .bib 同步好', async () => {
    mocks.previewImport.mockResolvedValue(PREVIEW)
    mocks.previewSync.mockResolvedValue(SYNC_PLAN)
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    expect(screen.getByText('A Large Study of Things')).toBeInTheDocument()
    expect(screen.getByText('zhang2023large')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '导入并写入 .bib' }))

    await waitFor(() => expect(mocks.confirmSync).toHaveBeenCalledWith('project-1', {
      bibPath: 'references.bib',
      planToken: 'sync-1',
      resolve: {},
    }))
    expect(mocks.confirmImport).toHaveBeenCalledWith('project-1', expect.objectContaining({
      source: 'doi',
      identifier: '10.1000/xyz123',
      planToken: 'plan-1',
      snapshotHash: 'snap-1',
    }))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已导入 zhang2023large，并写入 references.bib。')
  })

  it('文献库已有这篇时不再重复导入，只把 .bib 补齐', async () => {
    mocks.previewImport.mockResolvedValue({
      ...PREVIEW,
      summary: { created: 0, updated: 0, unchanged: 1, restored: 0, skipped: 0, errors: 0 },
      entries: [{ ...PREVIEW.entries[0], action: 'unchanged' }],
    })
    mocks.previewSync.mockResolvedValue(SYNC_PLAN)
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    expect(await screen.findByText('文献库里已有这一篇')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '写入 .bib' }))

    await waitFor(() => expect(mocks.confirmSync).toHaveBeenCalled())
    expect(mocks.confirmImport).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith('zhang2023large 已在文献库，已写入 references.bib。')
  })

  it('查无此文时给出可行动的提示', async () => {
    mocks.previewImport.mockRejectedValue(new FrontendApiError('没有查到这篇文献', { kind: 'backend', status: 404 }))
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/missing' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/没有查到这篇文献/)).toBeInTheDocument()
    expect(screen.queryByText('确认要导入的文献')).not.toBeInTheDocument()
  })

  it('编号不完整时不发请求', async () => {
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/编号看起来不完整/)).toBeInTheDocument()
    expect(mocks.previewImport).not.toHaveBeenCalled()
  })

  it('文献库读取失败时可重试', async () => {
    mocks.list.error = new Error('boom')
    renderWorkbench()

    expect(await screen.findByText('文献库没有读出来。')).toBeInTheDocument()
  })

  it('空库时提示导入第一篇', async () => {
    mocks.list.data = { items: [], total: 0, page: 1, pageSize: 200 }
    renderWorkbench()

    expect(await screen.findByText('还没有文献。导入第一篇后，这里会显示它。')).toBeInTheDocument()
  })

  it('加载中显示中文占位，不白屏', () => {
    mocks.list.isPending = true
    renderWorkbench()

    expect(screen.getByText('正在读取文献库…')).toBeInTheDocument()
  })

  it('预览请求进行中时按钮禁用，重复点击不发第二次', async () => {
    let resolvePreview: (value: unknown) => void = () => {}
    mocks.previewImport.mockImplementation(() => new Promise((resolve) => { resolvePreview = resolve }))
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    const busyButton = await screen.findByRole('button', { name: '正在查找…' })
    expect(busyButton).toBeDisabled()
    fireEvent.click(busyButton)
    expect(mocks.previewImport).toHaveBeenCalledTimes(1)

    resolvePreview(PREVIEW)
    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
  })

  it('同步有冲突时列出两版，用户选完才执行，且选择原样回传', async () => {
    const user = userEvent.setup()
    mocks.previewSync
      .mockResolvedValueOnce({ ...SYNC_PLAN, actions: [BOTH_CHANGED] })
      .mockResolvedValueOnce({ ...SYNC_PLAN, actions: [] })
    renderWorkbench()

    fireEvent.click(screen.getByRole('button', { name: '同步到 references.bib' }))

    expect(await screen.findByText('有 1 条需要你先决定怎么处理')).toBeInTheDocument()
    expect(screen.getByText('应用里和 .bib 文件里都改过这一条，内容已经不一样了。')).toBeInTheDocument()
    expect(screen.getByText(/title = \{An Existing Paper\}/)).toBeInTheDocument()
    expect(screen.getByText(/title = \{A Different Title\}/)).toBeInTheDocument()

    // 默认不选：执行必须点不动，也不许写盘。
    expect(screen.getByRole('button', { name: '执行' })).toBeDisabled()
    expect(mocks.confirmSync).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '采用 .bib 版本' }))
    await user.click(screen.getByRole('button', { name: '执行' }))

    await waitFor(() => expect(mocks.confirmSync).toHaveBeenCalledWith('project-1', {
      bibPath: 'references.bib',
      planToken: 'sync-1',
      resolve: { [CONFLICT_KEY]: 'use_file' },
    }))
    // 预览与执行带同一份 resolve。
    expect(mocks.previewSync).toHaveBeenLastCalledWith('project-1', 'references.bib', {
      [CONFLICT_KEY]: 'use_file',
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已把文献库同步到 references.bib。')
  })

  it('绑定 PDF 资料后提示页码可用', async () => {
    const user = userEvent.setup()
    renderWorkbench()

    expect(screen.getByText('还没绑定 PDF 资料，这条引用暂时带不上页码。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '绑定 PDF' }))
    await user.click(screen.getByRole('combobox', { name: /绑定哪份 PDF/ }))
    await user.click(await screen.findByRole('option', { name: 'my-paper.pdf' }))
    await user.click(screen.getByRole('button', { name: '绑定这份 PDF' }))

    await waitFor(() => expect(mocks.bindSource).toHaveBeenCalledWith('project-1', 'ref-1', 'src-1'))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已绑定这份 PDF，页码会在索引完成后可用。')
  })

  it('项目里没有可绑定的资料时说明去哪上传', async () => {
    const user = userEvent.setup()
    mocks.documents = []
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '绑定 PDF' }))

    expect(
      await screen.findByText('项目里还没有上传的 PDF。先关掉这个窗口，在资料页上传 PDF，再回到这里绑定。'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '绑定这份 PDF' })).not.toBeInTheDocument()
  })
})
