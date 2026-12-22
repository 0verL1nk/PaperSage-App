import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState, type ReactNode } from 'react'

import { FrontendApiError } from '@/services/errors'
import { latexKeys } from '@/lib/query-keys'

const mocks = vi.hoisted(() => ({
  isGuest: false,
  useReferencesCalls: [] as unknown[][],
  list: {
    data: { items: [] as Array<Record<string, unknown>>, total: 0, page: 1, pageSize: 200 },
    isPending: false,
    error: null as Error | null,
    refetch: vi.fn(),
  },
  deleted: {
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
  fetchLatexFiles: vi.fn(),
  fetchLatexFileContent: vi.fn(),
  uploadDocument: vi.fn(),
  usage: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  reindex: vi.fn(),
  create: vi.fn(),
  previewBibtex: vi.fn(),
  confirmBibtex: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#">{children}</a>,
}))
vi.mock('@/services/references-api', async (importOriginal) => ({
  // 文案表用真实现，避免测试自己复制一份措辞。
  ...(await importOriginal<typeof import('@/services/references-api')>()),
  useReferences: (...args: unknown[]) => {
    mocks.useReferencesCalls.push(args)
    return mocks.list
  },
  previewImport: (...args: unknown[]) => mocks.previewImport(...args),
  confirmImport: (...args: unknown[]) => mocks.confirmImport(...args),
  previewSync: (...args: unknown[]) => mocks.previewSync(...args),
  confirmSync: (...args: unknown[]) => mocks.confirmSync(...args),
  bindReferenceSource: (...args: unknown[]) => mocks.bindSource(...args),
  useDeletedReferences: () => mocks.deleted,
  referenceUsage: (...args: unknown[]) => mocks.usage(...args),
  deleteReference: (...args: unknown[]) => mocks.remove(...args),
  restoreReference: (...args: unknown[]) => mocks.restore(...args),
  reindexReference: (...args: unknown[]) => mocks.reindex(...args),
  createReference: (...args: unknown[]) => mocks.create(...args),
  previewBibtexImport: (...args: unknown[]) => mocks.previewBibtex(...args),
  confirmBibtexImport: (...args: unknown[]) => mocks.confirmBibtex(...args),
}))
vi.mock('@/services/files-api', () => ({
  useDocuments: () => ({ data: mocks.documents }),
  useUploadDocument: () => ({ mutateAsync: (...args: unknown[]) => mocks.uploadDocument(...args) }),
}))
vi.mock('@/services/latex-api', () => ({
  createLatexFile: (...args: unknown[]) => mocks.createFile(...args),
  fetchLatexFiles: (...args: unknown[]) => mocks.fetchLatexFiles(...args),
  fetchLatexFileContent: (...args: unknown[]) => mocks.fetchLatexFileContent(...args),
}))
vi.mock('@/services/review-api', () => ({ reviewKeys: { options: () => ['review-options'] } }))
vi.mock('@/store', () => ({
  useSessionStore: (selector: (state: { isGuest: boolean }) => unknown) => selector({ isGuest: mocks.isGuest }),
}))
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}))

import { ReferenceWorkbench } from './ReferenceWorkbench'

/** 一路 Tab 到目标按钮：证明这条路径真的能纯键盘走通，而不是靠 query 直接点到。 */
async function tabTo(user: ReturnType<typeof userEvent.setup>, label: string, limit = 80) {
  for (let step = 0; step < limit; step += 1) {
    await user.tab()
    const active = document.activeElement as HTMLElement | null
    if (!active) continue
    if (active.getAttribute('aria-label') === label) return active
    if (active.textContent?.trim() === label) return active
  }
  throw new Error(`Tab 了 ${limit} 次也没走到「${label}」`)
}

/** 输入框没有可读文本，按 id 定位。 */
async function tabToId(user: ReturnType<typeof userEvent.setup>, id: string, limit = 80) {
  for (let step = 0; step < limit; step += 1) {
    await user.tab()
    const active = document.activeElement as HTMLElement | null
    if (active?.id === id) return active
  }
  throw new Error(`Tab 了 ${limit} 次也没走到 #${id}`)
}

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

const BIB_PREVIEW = {
  source: 'bibtex',
  dryRun: true,
  bibPath: 'references.bib',
  planToken: 'bib-plan-1',
  parseHash: 'bib-hash-1',
  summary: { created: 1, updated: 0, unchanged: 0, restored: 0, skipped: 0, errors: 0 },
  entries: [{ citeKey: 'new2024key', entryType: 'article', title: 'Bib Imported Paper', year: 2024, action: 'create' }],
}

let queryClient: QueryClient

// 同一个 client 贯穿 render/rerender，后面的用例改 mocks.list.data 再 rerender 就能验证状态迁移。
function BenchTree() {
  return (
    <QueryClientProvider client={queryClient}>
      <ReferenceWorkbench open onOpenChange={() => {}} projectId="project-1" />
    </QueryClientProvider>
  )
}

function renderWorkbench() {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<BenchTree />)
}

/** 模拟资料库页：触发按钮在弹窗外面，工作台通过 returnFocusRef 把焦点还回去。 */
function FocusHarness() {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <QueryClientProvider client={queryClient}>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        打开文献库
      </button>
      <ReferenceWorkbench
        open={open}
        onOpenChange={setOpen}
        projectId="project-1"
        returnFocusRef={triggerRef}
      />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  mocks.isGuest = false
  mocks.useReferencesCalls.length = 0
  mocks.list.data = { items: [EXISTING], total: 1, page: 1, pageSize: 200 }
  mocks.list.isPending = false
  mocks.list.error = null
  mocks.deleted.data = { items: [], total: 0, page: 1, pageSize: 200 }
  mocks.deleted.isPending = false
  mocks.deleted.error = null
  mocks.documents = [{ id: 'doc-1', name: 'my-paper.pdf', sourceId: 'src-1' }]
  mocks.previewImport.mockReset()
  mocks.confirmImport.mockReset()
  mocks.previewSync.mockReset()
  mocks.confirmSync.mockReset()
  mocks.bindSource.mockReset()
  mocks.createFile.mockReset()
  mocks.uploadDocument.mockReset()
  mocks.usage.mockReset()
  mocks.remove.mockReset()
  mocks.restore.mockReset()
  mocks.reindex.mockReset()
  mocks.create.mockReset()
  mocks.previewBibtex.mockReset()
  mocks.confirmBibtex.mockReset()
  mocks.toastSuccess.mockReset()
  mocks.toastError.mockReset()
  mocks.confirmImport.mockResolvedValue(PREVIEW)
  mocks.confirmSync.mockResolvedValue({ ...SYNC_PLAN, dryRun: false })
  mocks.fetchLatexFiles.mockReset()
  mocks.fetchLatexFiles.mockResolvedValue([{ file_path: 'references.bib', revision: 7 }])
  mocks.fetchLatexFileContent.mockReset()
  mocks.fetchLatexFileContent.mockResolvedValue({ path: 'main.tex', content: '' })
  mocks.bindSource.mockResolvedValue({})
  mocks.createFile.mockResolvedValue({})
  mocks.usage.mockResolvedValue({ cited: [], uncited: [], dangling: [] })
  mocks.remove.mockResolvedValue({})
  mocks.restore.mockResolvedValue({})
  mocks.reindex.mockResolvedValue({})
  mocks.create.mockResolvedValue({})
})

afterEach(() => {
  vi.useRealTimers()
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

  it('项目仅有 back/references.bib 时默认写入它，不新建根目录 references.bib', async () => {
    mocks.list.data = { items: [], total: 0, page: 1, pageSize: 200 }
    mocks.fetchLatexFiles.mockResolvedValue([{ file_path: 'back/references.bib', revision: 3 }])
    mocks.fetchLatexFileContent.mockResolvedValue({
      path: 'main.tex',
      content: '\\documentclass{article}\n\\bibliography{back/references}\n',
    })
    mocks.previewImport.mockResolvedValue({ ...PREVIEW, bibPath: 'back/references.bib' })
    mocks.previewSync.mockResolvedValue({ ...SYNC_PLAN, bibPath: 'back/references.bib' })
    renderWorkbench()

    // 文件列表先落地，默认目标才会指向项目里已有的 .bib。
    await waitFor(() => expect(queryClient.getQueryData(latexKeys.files('project-1'))).toEqual([
      { file_path: 'back/references.bib', revision: 3 },
    ]))

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    expect(mocks.previewImport).toHaveBeenCalledWith('project-1', expect.objectContaining({
      bibPath: 'back/references.bib',
    }))
    expect(screen.getByText('back/references.bib')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '导入并写入 .bib' }))

    await waitFor(() => expect(mocks.previewSync).toHaveBeenCalledWith('project-1', 'back/references.bib', {}))
    expect(mocks.createFile).toHaveBeenCalledWith('project-1', 'back/references.bib', '')
    expect(mocks.createFile).not.toHaveBeenCalledWith('project-1', 'references.bib', '')
  })

  it('多个 .bib 时优先主入口 \\bibliography 指向的那个', async () => {
    mocks.list.data = { items: [], total: 0, page: 1, pageSize: 200 }
    mocks.fetchLatexFiles.mockResolvedValue([
      { file_path: 'a-first.bib', revision: 1 },
      { file_path: 'back/references.bib', revision: 3 },
      { file_path: 'main.tex', revision: 2 },
    ])
    mocks.fetchLatexFileContent.mockResolvedValue({
      path: 'main.tex',
      content: '\\documentclass{article}\n\\bibliography{back/references}\n',
    })
    mocks.previewImport.mockResolvedValue({ ...PREVIEW, bibPath: 'back/references.bib' })
    mocks.previewSync.mockResolvedValue({ ...SYNC_PLAN, bibPath: 'back/references.bib' })
    renderWorkbench()

    await waitFor(() => expect(queryClient.getQueryData(latexKeys.content('project-1', 'main.tex'))).toBeTruthy())

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText('确认要导入的文献')).toBeInTheDocument()
    expect(mocks.previewImport).toHaveBeenCalledWith('project-1', expect.objectContaining({
      bibPath: 'back/references.bib',
    }))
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

  it('文献库读取失败时未知总数不显示成 0，并说明可以稍后重试', async () => {
    mocks.list.error = new Error('boom')
    mocks.list.data = undefined as unknown as typeof mocks.list.data
    renderWorkbench()

    expect(
      await screen.findByText(/文献库没有读出来。可能是网络或服务暂时不可用，请稍后重试。/),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '已有文献（—）' })).toBeInTheDocument()
    expect(screen.queryByText('已有文献（0）')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /重试/ })).toBeInTheDocument()
  })

  it('游客打开文献库不请求列表，右侧直接给登录门禁', async () => {
    mocks.isGuest = true
    // 即使 hook 被调用并返回失败态，游客也不该看到「网络或服务不可用」这条死路。
    mocks.list.error = new Error('401')
    mocks.list.data = undefined as unknown as typeof mocks.list.data
    renderWorkbench()

    expect(
      await screen.findByText('登录后这里会列出项目里的文献，并可一键同步到 .bib 文件。'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '已有文献' })).toBeInTheDocument()
    expect(screen.queryByText(/文献库没有读出来/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '最近删除' })).not.toBeInTheDocument()
    expect(mocks.useReferencesCalls).toContainEqual(['project-1', false])
    // 游客没有右侧文献列表：收窄弹窗并改单栏，避免右半边留白。
    expect(screen.getByTestId('reference-workbench-grid')).toHaveClass('lg:grid-cols-1')
    expect(screen.getByRole('dialog')).toHaveClass('sm:max-w-[560px]')
  })

  it('四个添加方式按 2×2 排列，不再有孤立折行的第 4 个按钮', () => {
    renderWorkbench()

    const group = screen.getByRole('group', { name: '添加文献的方式' })
    expect(group).toHaveClass('grid', 'grid-cols-2')
    expect(within(group).getAllByRole('button')).toHaveLength(4)
  })

  it('游客切换添加方式时，门禁文案跟着入口变', async () => {
    mocks.isGuest = true
    renderWorkbench()

    expect(await screen.findByText('登录后可以从 DOI 或 arXiv 导入文献。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '从 .bib 导入' }))
    expect(screen.getByText('登录后可以从 .bib 文件导入文献，并逐条处理与文献库的冲突。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新建文献' }))
    expect(screen.getByText('登录后可以手动新建文献条目，写清标题、作者和年份。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '上传 PDF 并绑定' }))
    expect(screen.getByText('登录后可以上传 PDF 并绑定到已有文献，自动建立页码索引。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '去登录' })).toBeInTheDocument()
  })

  it('Esc 关闭文献库后焦点回到「打开文献库」', async () => {
    const user = userEvent.setup()
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<FocusHarness />)

    const trigger = screen.getByRole('button', { name: '打开文献库' })
    await user.click(trigger)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(trigger)
  })

  it('空库时四种添加方式都能走通', async () => {
    const user = userEvent.setup()
    mocks.list.data = { items: [], total: 0, page: 1, pageSize: 200 }
    renderWorkbench()

    expect(await screen.findByText(/还没有文献。在左边选一种方式添加第一条/)).toBeInTheDocument()
    for (const entry of ['DOI / arXiv', '从 .bib 导入', '新建文献', '上传 PDF 并绑定']) {
      expect(screen.getByRole('button', { name: entry })).toBeInTheDocument()
    }

    await user.click(screen.getByRole('button', { name: '从 .bib 导入' }))
    expect(screen.getByLabelText('BibTeX 内容')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '新建文献' }))
    expect(screen.getByLabelText('引用键')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '上传 PDF 并绑定' }))
    expect(screen.getByText(/暂无可绑定的文献/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '去新建文献' })).toBeInTheDocument()
  })

  it('粘贴 .bib 条目先解析预览，确认后才导入', async () => {
    const user = userEvent.setup()
    mocks.previewBibtex.mockResolvedValue(BIB_PREVIEW)
    mocks.confirmBibtex.mockResolvedValue({ ...BIB_PREVIEW, dryRun: false })
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '从 .bib 导入' }))
    fireEvent.change(screen.getByLabelText('BibTeX 内容'), {
      target: { value: '@article{new2024key, title = {Bib Imported Paper}}' },
    })
    await user.click(screen.getByRole('button', { name: '解析并预览' }))

    expect(await screen.findByText(/将新建 1 条/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认导入' }))

    await waitFor(() => expect(mocks.confirmBibtex).toHaveBeenCalledWith('project-1', {
      content: '@article{new2024key, title = {Bib Imported Paper}}',
      bibPath: 'references.bib',
      planToken: 'bib-plan-1',
      parseHash: 'bib-hash-1',
    }))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已从 .bib 导入 1 条新文献，文献库已更新。')
    // 导入成功后给出汇总与逐条明细；粘贴内容不写 .bib 文件，不能声称已写入。
    expect(await screen.findByText('新建 1 · 更新 0 · 重复 0 · 冲突 0 · 失败 0')).toBeInTheDocument()
    expect(screen.getByText('逐条查看（1 条）')).toBeInTheDocument()
    expect(screen.queryByText(/已写入 references\.bib/)).not.toBeInTheDocument()
  })

  it('手动新建文献时引用键和标题缺一不可', async () => {
    const user = userEvent.setup()
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '新建文献' }))
    await user.click(screen.getByRole('button', { name: '创建这条文献' }))

    expect(await screen.findByText('引用键和标题都要填，才能新建文献。')).toBeInTheDocument()
    expect(mocks.create).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('引用键'), { target: { value: 'li2024draft' } })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'A Draft Paper' } })
    fireEvent.change(screen.getByLabelText('作者'), { target: { value: 'San Zhang; Si Li' } })
    await user.click(screen.getByRole('button', { name: '创建这条文献' }))

    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith('project-1', {
      citeKey: 'li2024draft',
      entryType: 'article',
      title: 'A Draft Paper',
      authors: [{ given: 'San', family: 'Zhang' }, { given: 'Si', family: 'Li' }],
      year: null,
      venue: '',
      bibPath: 'references.bib',
    }))
  })

  it('新建时引用键撞车，提示换一个键而不是说导入冲突', async () => {
    const user = userEvent.setup()
    mocks.create.mockRejectedValue(new FrontendApiError('冲突', { kind: 'backend', status: 409 }))
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '新建文献' }))
    fireEvent.change(screen.getByLabelText('引用键'), { target: { value: 'dupkey' } })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: 'Duplicated' } })
    await user.click(screen.getByRole('button', { name: '创建这条文献' }))

    expect(
      await screen.findByText('引用键 dupkey 已经被文献库里的另一条文献占用，换一个引用键再试。'),
    ).toBeInTheDocument()
  })

  it('上传 PDF 并绑定成功时提示索引会在稍后可用', async () => {
    const user = userEvent.setup()
    mocks.uploadDocument.mockResolvedValue({ id: 'doc-9', name: 'fresh.pdf', sourceId: 'src-9' })
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '上传 PDF 并绑定' }))
    const file = new File(['%PDF-1.4'], 'fresh.pdf', { type: 'application/pdf' })
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } })
    await user.click(screen.getByRole('combobox', { name: '绑定到哪条文献' }))
    await user.click(await screen.findByRole('option', { name: 'wang2020existing' }))
    await user.click(screen.getByRole('button', { name: '上传并绑定' }))

    await waitFor(() => expect(mocks.bindSource).toHaveBeenCalledWith('project-1', 'ref-1', 'src-9'))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已上传并绑定这份 PDF，页码会在索引完成后可用。')
  })

  it('索引进行中会自动刷新，就绪后文案改成页码可用', async () => {
    // 只伪造计时器与 Date：React 的调度器要靠真实的微任务/帧回调推进。
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    mocks.list.data = {
      items: [{ ...EXISTING, linkedSourceId: 'src-1', evidenceStatus: 'extracting' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    const view = renderWorkbench()

    expect(screen.getByText('索引中')).toBeInTheDocument()
    expect(screen.getByText(/正在建立页码索引；索引就绪后引用可带页码/)).toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(2_000) })
    expect(mocks.list.refetch).toHaveBeenCalled()

    mocks.list.data = {
      items: [{ ...EXISTING, linkedSourceId: 'src-1', evidenceStatus: 'ready' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    view.rerender(<BenchTree />)

    expect(screen.getByText('已绑定 《my-paper.pdf》，引用会带上页码。')).toBeInTheDocument()
    expect(screen.queryByText('索引中')).not.toBeInTheDocument()
  })

  it('索引超过两分钟只提示还在进行，不误报失败', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    mocks.list.data = {
      items: [{ ...EXISTING, linkedSourceId: 'src-1', evidenceStatus: 'extracting' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    renderWorkbench()

    act(() => { vi.advanceTimersByTime(120_000) })

    expect(screen.getByText(/页码索引仍在进行中（已超过两分钟）/)).toBeInTheDocument()
    expect(screen.getByText('索引中')).toBeInTheDocument()
  })

  it('索引失败时说清原因，并能重试建立索引', async () => {
    const user = userEvent.setup()
    mocks.list.data = {
      items: [{ ...EXISTING, linkedSourceId: 'src-1', evidenceStatus: 'failed', evidenceErrorCode: 'no_text' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    renderWorkbench()

    expect(screen.getByText('页码不可用')).toBeInTheDocument()
    expect(screen.getByText(/这份 PDF 没有可提取的文字，无法建立页码索引/)).toBeInTheDocument()
    expect(screen.getByText(/可改绑含文字的 PDF/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试建立索引' }))

    await waitFor(() => expect(mocks.reindex).toHaveBeenCalledWith('project-1', 'ref-1'))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已重新开始建立页码索引，稍后会自动更新。')
  })

  it('删除前先摆出正文引用位置，确认后带 force 删除', async () => {
    const user = userEvent.setup()
    mocks.usage.mockResolvedValue({
      cited: [{
        citeKey: 'wang2020existing',
        referenceId: 'ref-1',
        title: 'An Existing Paper',
        locations: [{ file: 'main.tex', line: 42 }],
      }],
      uncited: [],
      dangling: [],
    })
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '删除 wang2020existing' }))

    expect(await screen.findByText('删除《An Existing Paper》？')).toBeInTheDocument()
    expect(screen.getByText(/main\.tex:42/)).toBeInTheDocument()
    expect(mocks.remove).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '仍然删除' }))

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('project-1', 'ref-1', true))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已删除《An Existing Paper》。删除记录保留在「最近删除」里，可随时恢复。')
  })

  it('没被引用时删除是普通确认，不带 force', async () => {
    const user = userEvent.setup()
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '删除 wang2020existing' }))
    await user.click(await screen.findByRole('button', { name: '删除' }))

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('project-1', 'ref-1', false))
  })

  it('删除失败时留在确认框里说清原因', async () => {
    const user = userEvent.setup()
    mocks.remove.mockRejectedValue(new FrontendApiError('还在被引用', {
      kind: 'backend',
      status: 409,
      details: {
        code: 409,
        data: { code: 'reference_in_use', citations: [{ file: 'main.tex', line: 42 }] },
        info: '参考文献仍被正文引用',
      },
    }))
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '删除 wang2020existing' }))
    await user.click(await screen.findByRole('button', { name: '删除' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/刚刚又被正文引用/)
    expect(screen.getByText('删除《An Existing Paper》？')).toBeInTheDocument()
  })

  it('删除确认框按 Esc 关掉且不写盘', async () => {
    const user = userEvent.setup()
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '删除 wang2020existing' }))
    await screen.findByText('删除《An Existing Paper》？')

    await user.keyboard('{Escape}')

    await waitFor(() =>
      expect(screen.queryByText('删除《An Existing Paper》？')).not.toBeInTheDocument(),
    )
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('只用键盘就能删除并恢复', async () => {
    const user = userEvent.setup()
    mocks.deleted.data = {
      items: [{ ...EXISTING, state: 'deleted' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    renderWorkbench()

    await tabTo(user, '删除 wang2020existing')
    await user.keyboard('{Enter}')
    await screen.findByText('删除《An Existing Paper》？')
    await tabTo(user, '删除')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('project-1', 'ref-1', false))

    await tabTo(user, '最近删除')
    await user.keyboard('{Enter}')
    await tabTo(user, '恢复 wang2020existing')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(mocks.restore).toHaveBeenCalledWith('project-1', 'ref-1'))
  })

  it('最近删除里能看到删掉的文献并恢复', async () => {
    const user = userEvent.setup()
    mocks.deleted.data = {
      items: [{ ...EXISTING, state: 'deleted' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '最近删除' }))

    expect(await screen.findByText('An Existing Paper')).toBeInTheDocument()
    expect(screen.getByText(/删除记录保留在资料库中，可随时恢复/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '恢复 wang2020existing' }))

    await waitFor(() => expect(mocks.restore).toHaveBeenCalledWith('project-1', 'ref-1'))
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已恢复《An Existing Paper》。')
  })

  it('恢复撞上引用键占用时说清是谁占了', async () => {
    const user = userEvent.setup()
    mocks.deleted.data = {
      items: [{ ...EXISTING, state: 'deleted' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    // 服务端信封是 {code, data, info}：冲突细节在 data 里，前端必须按这个形状读。
    mocks.restore.mockRejectedValue(new FrontendApiError('引用键冲突', {
      kind: 'backend',
      status: 409,
      details: {
        code: 409,
        data: { code: 'cite_key_conflict', existing: { id: 'ref-9', citeKey: 'wang2020', title: 'Another Paper' } },
        info: '同一引用键已有有效文献，恢复会撞键',
      },
    }))
    renderWorkbench()

    await user.click(screen.getByRole('button', { name: '最近删除' }))
    await user.click(await screen.findByRole('button', { name: '恢复 wang2020existing' }))

    expect(await screen.findByText(/引用键 wang2020 已经被《Another Paper》占用/)).toBeInTheDocument()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('加载中显示等高骨架并播报，不白屏', () => {
    mocks.list.isPending = true
    renderWorkbench()

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('正在加载文献库')
    const busy = status.closest('[aria-busy="true"]')
    expect(busy).not.toBeNull()
    expect(busy?.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(3)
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
    expect(await screen.findByText('新建 1 · 更新 0 · 重复 0 · 冲突 0 · 失败 0')).toBeInTheDocument()
    expect(screen.getByText('已写入 references.bib（修订 7）。')).toBeInTheDocument()
  })

  it('绑定 PDF 资料后提示页码可用', async () => {
    const user = userEvent.setup()
    renderWorkbench()

    expect(screen.getByText('还没绑定 PDF 资料，暂不提供页码。')).toBeInTheDocument()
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
      await screen.findByText('项目暂无已上传的 PDF。请先在资料库上传 PDF，再返回绑定。'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '绑定这份 PDF' })).not.toBeInTheDocument()
  })

  it('慢请求超过两秒才提示正在解析 N 条，结果回来就收起', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    let resolvePreview: (value: unknown) => void = () => {}
    mocks.previewBibtex.mockImplementation(() => new Promise((resolve) => { resolvePreview = resolve }))
    renderWorkbench()

    fireEvent.click(screen.getByRole('button', { name: '从 .bib 导入' }))
    fireEvent.change(screen.getByLabelText('BibTeX 内容'), {
      target: { value: '@article{a, title={A}}\n@article{b, title={B}}' },
    })
    fireEvent.click(screen.getByRole('button', { name: '解析并预览' }))

    // 两秒内只保留按钮上的「正在解析…」，不闪额外提示。
    expect(screen.queryByText('正在解析 2 条…')).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(screen.getByText('正在解析 2 条…')).toBeInTheDocument()

    await act(async () => { resolvePreview(BIB_PREVIEW) })
    expect(screen.queryByText('正在解析 2 条…')).not.toBeInTheDocument()
  })

  it('导入成功后给出汇总、逐条明细和 .bib 修订号', async () => {
    mocks.previewImport.mockResolvedValue(PREVIEW)
    mocks.previewSync.mockResolvedValue(SYNC_PLAN)
    mocks.confirmImport.mockResolvedValue(PREVIEW)
    mocks.confirmSync.mockResolvedValue({ ...SYNC_PLAN, dryRun: false })
    mocks.fetchLatexFiles.mockResolvedValue([{ file_path: 'references.bib', revision: 7 }])
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))
    await screen.findByText('确认要导入的文献')
    fireEvent.click(screen.getByRole('button', { name: '导入并写入 .bib' }))

    expect(await screen.findByText('新建 1 · 更新 0 · 重复 0 · 冲突 0 · 失败 0')).toBeInTheDocument()
    expect(screen.getByText('已写入 references.bib（修订 7）。')).toBeInTheDocument()

    const details = screen.getByText('逐条查看（1 条）').closest('details')
    expect(details).not.toBeNull()
    expect(within(details as HTMLElement).getByText('zhang2023large')).toBeInTheDocument()
    expect(within(details as HTMLElement).getByText('新建')).toBeInTheDocument()
  })

  it('后端返回英文机器串时不透传到界面', async () => {
    mocks.previewImport.mockRejectedValue(new FrontendApiError('upstream_unavailable', {
      kind: 'backend',
      status: 502,
      details: { code: 502, data: null, info: 'upstream_unavailable' },
    }))
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/文献服务暂时不可用/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('upstream_unavailable')
  })

  it('只用键盘完成导入、处理冲突、删除与恢复', async () => {
    const user = userEvent.setup()
    mocks.deleted.data = {
      items: [{ ...EXISTING, state: 'deleted' }],
      total: 1,
      page: 1,
      pageSize: 200,
    }
    mocks.previewImport.mockResolvedValue(PREVIEW)
    mocks.previewSync
      .mockResolvedValueOnce({ ...SYNC_PLAN, actions: [BOTH_CHANGED] })
      .mockResolvedValueOnce({ ...SYNC_PLAN, actions: [] })
    renderWorkbench()

    // 打开导入 → 输入编号 → 提交
    await tabTo(user, 'DOI / arXiv')
    await user.keyboard('{Enter}')
    await tabToId(user, 'reference-identifier')
    await user.keyboard('10.1000/xyz123')
    await user.keyboard('{Enter}')
    await screen.findByText('确认要导入的文献')

    // 提交导入 → .bib 出现冲突 → 采用文件版本 → 执行
    await tabTo(user, '导入并写入 .bib')
    await user.keyboard('{Enter}')
    await screen.findByText('有 1 条需要你先决定怎么处理')
    await tabTo(user, '采用 .bib 版本')
    await user.keyboard('{Enter}')
    await tabTo(user, '执行')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(mocks.confirmSync).toHaveBeenCalled())

    // 删除并确认
    await tabTo(user, '删除 wang2020existing')
    await user.keyboard('{Enter}')
    await screen.findByText('删除《An Existing Paper》？')
    await tabTo(user, '删除')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('project-1', 'ref-1', false))

    // 最近删除 → 恢复
    await tabTo(user, '最近删除')
    await user.keyboard('{Enter}')
    await tabTo(user, '恢复 wang2020existing')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(mocks.restore).toHaveBeenCalledWith('project-1', 'ref-1'))
  })

  it('导入时断网：给中文提示、保留输入、按钮可重试且不报成功', async () => {
    mocks.previewImport.mockRejectedValue(new FrontendApiError('Network Error', { kind: 'network' }))
    renderWorkbench()

    fireEvent.change(screen.getByLabelText('DOI 或 arXiv 编号'), { target: { value: '10.1000/xyz123' } })
    fireEvent.click(screen.getByRole('button', { name: '查找文献' }))

    expect(await screen.findByText(/网络连接已断开/)).toBeInTheDocument()
    expect(screen.getByLabelText('DOI 或 arXiv 编号')).toHaveValue('10.1000/xyz123')
    expect(screen.getByRole('button', { name: '查找文献' })).toBeEnabled()
    expect(screen.queryByText('确认要导入的文献')).not.toBeInTheDocument()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('同步时断网：不谎报成功，重新进入时反映服务端状态', async () => {
    mocks.previewSync.mockRejectedValueOnce(new FrontendApiError('Network Error', { kind: 'network' }))
    const view = renderWorkbench()

    fireEvent.click(screen.getByRole('button', { name: '同步到 references.bib' }))

    expect(await screen.findByText(/网络连接已断开/)).toBeInTheDocument()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '同步到 references.bib' })).toBeEnabled()

    // 重新进入文献库：读到的是服务端最新列表，而不是这次失败操作留下的本地状态。
    view.unmount()
    mocks.list.data = {
      items: [EXISTING, { ...EXISTING, id: 'ref-2', citeKey: 'secondkey', title: 'Second Paper' }],
      total: 2,
      page: 1,
      pageSize: 200,
    }
    renderWorkbench()

    expect(await screen.findByText('Second Paper')).toBeInTheDocument()
  })
})
