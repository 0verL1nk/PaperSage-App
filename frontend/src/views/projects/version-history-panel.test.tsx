import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
import { FrontendApiError } from '@/services/errors'
import type { FileChange, VersionDiffResponse, VersionSummary } from '@/services/version-api'
import {
  useCreateVersion,
  useDeleteVersion,
  useRestoreVersion,
  useVersionDiff,
  useVersionFiles,
  useVersionList,
} from '@/hooks/use-version-history'

vi.mock('@monaco-editor/react', () => ({
  DiffEditor: (props: Record<string, unknown>) => (
    <div data-testid="monaco-diff" data-language={String(props.language)} />
  ),
  useMonaco: () => null,
}))

vi.mock('@/app/theme-context', () => ({
  useTheme: () => ({ theme: 'light', setTheme: vi.fn() }),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

vi.mock('@/hooks/use-version-history', () => ({
  useVersionList: vi.fn(),
  useVersionFiles: vi.fn(),
  useVersionDiff: vi.fn(),
  useCreateVersion: vi.fn(),
  useDeleteVersion: vi.fn(),
  useRestoreVersion: vi.fn(),
}))

import { toast } from 'sonner'
import { VersionHistoryPanel } from './version-history-panel'

const makeVersion = (overrides: Partial<VersionSummary>): VersionSummary => ({
  id: 'v1',
  name: null,
  kind: 'auto',
  reason: '',
  note: null,
  file_count: 3,
  total_bytes: 1000,
  changed_file_count: 0,
  created_by: null,
  created_at: '2026-01-01T00:00:00Z',
  ...overrides,
})

const makeFile = (overrides: Partial<FileChange>): FileChange => ({
  source_id: 's1',
  file_path: 'main.tex',
  snapshot_path: 'main.tex',
  against_path: 'main.tex',
  status: 'modified',
  content_type: 'text/x-tex',
  is_binary: false,
  old_revision: 1,
  new_revision: 2,
  old_size: 10,
  new_size: 12,
  ...overrides,
})

const makeDiff = (overrides: Partial<VersionDiffResponse>): VersionDiffResponse => ({
  file_path: 'main.tex',
  old_text: 'old',
  new_text: 'new',
  old_revision: 1,
  new_revision: 2,
  is_binary: false,
  too_large: false,
  old_size: 3,
  new_size: 3,
  old_download_url: '/api/v1/projects/p1/version-snapshots/v1/raw?path=main.tex',
  new_download_url: '/api/v1/projects/p1/latex-files/main.tex?raw=true',
  ...overrides,
})

function mockList(items: VersionSummary[]) {
  vi.mocked(useVersionList).mockReturnValue({
    data: { items, next_cursor: null },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  } as never)
}

function mockFiles(files: FileChange[] | undefined) {
  vi.mocked(useVersionFiles).mockReturnValue({
    data: files ? { snapshot: makeVersion({ id: 'v1' }), against: null, files } : undefined,
    isPending: files === undefined,
    isError: false,
    refetch: vi.fn(),
  } as never)
}

function mockDiff(diff: VersionDiffResponse | undefined) {
  vi.mocked(useVersionDiff).mockReturnValue({
    data: diff,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  } as never)
}

let createMutate: ReturnType<typeof vi.fn>
let deleteMutate: ReturnType<typeof vi.fn>
let restoreMutate: ReturnType<typeof vi.fn>

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  vi.clearAllMocks()
  window.innerWidth = 1440
  createMutate = vi.fn()
  deleteMutate = vi.fn()
  restoreMutate = vi.fn()
  vi.mocked(useCreateVersion).mockReturnValue({
    mutateAsync: createMutate,
    isPending: false,
  } as never)
  vi.mocked(useDeleteVersion).mockReturnValue({
    mutateAsync: deleteMutate,
    isPending: false,
  } as never)
  vi.mocked(useRestoreVersion).mockReturnValue({
    mutateAsync: restoreMutate,
    isPending: false,
  } as never)
  mockList([])
  mockFiles([])
  mockDiff(undefined)
})

function renderPanel(saveFailed = false, onRestored?: (payload: { mode: 'all' | 'file'; filePath?: string }) => void) {
  return render(
    <VersionHistoryPanel
      projectId="p1"
      open
      saveFailed={saveFailed}
      onOpenChange={() => {}}
      onRestored={onRestored}
    />,
  )
}

describe('VersionHistoryPanel', () => {
  it('shows the empty state with the save action', () => {
    renderPanel()

    expect(screen.getByText('还没有保存过版本')).toBeInTheDocument()
    expect(screen.getByText('保存一个版本后，之后每次改动都能回来对比和恢复。')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '保存当前版本' }).length).toBeGreaterThan(0)
  })

  it('renders manual versions first with the auto labels', () => {
    mockList([
      makeVersion({
        id: 'auto-sync',
        kind: 'auto',
        reason: 'sync_import',
        changed_file_count: 2,
        created_at: '2026-03-04T00:00:00Z',
      }),
      makeVersion({
        id: 'auto-rewrite',
        kind: 'auto',
        reason: 'proposal_apply',
        changed_file_count: 1,
        created_at: '2026-03-03T00:00:00Z',
      }),
      makeVersion({
        id: 'auto-restore',
        kind: 'auto',
        reason: 'pre_restore',
        changed_file_count: 1,
        created_at: '2026-03-02T00:00:00Z',
      }),
      makeVersion({
        id: 'auto-import',
        kind: 'auto',
        reason: 'import',
        changed_file_count: 0,
        created_at: '2026-03-01T00:00:00Z',
      }),
      makeVersion({
        id: 'manual-1',
        kind: 'manual',
        name: '初稿完成',
        changed_file_count: 3,
        created_at: '2026-02-01T00:00:00Z',
      }),
    ])

    renderPanel()

    expect(screen.getByText('AI 改写前')).toBeInTheDocument()
    expect(screen.getByText('本机同步前')).toBeInTheDocument()
    expect(screen.getByText('恢复前自动保存')).toBeInTheDocument()
    expect(screen.getByText('导入前自动保存')).toBeInTheDocument()
    expect(screen.getByText('初稿完成')).toBeInTheDocument()
    expect(screen.getByText('手动保存')).toBeInTheDocument()
    expect(screen.getByText('3 个文件 · 3 处改动')).toBeInTheDocument()
    expect(screen.getByText('与当前内容相同')).toBeInTheDocument()
  })

  it('selects the newest changed version and renders file statuses', async () => {
    mockList([
      makeVersion({
        id: 'v-newest',
        kind: 'manual',
        name: '最新但无改动',
        changed_file_count: 0,
        created_at: '2026-03-01T00:00:00Z',
      }),
      makeVersion({
        id: 'v-changed',
        kind: 'manual',
        name: '有改动',
        changed_file_count: 3,
        created_at: '2026-02-01T00:00:00Z',
      }),
    ])
    mockFiles([
      makeFile({ file_path: 'main.tex', status: 'added' }),
      makeFile({ file_path: 'chapters/intro.tex', status: 'modified' }),
      makeFile({ file_path: 'old.tex', status: 'removed' }),
      makeFile({ file_path: 'refs.bib', status: 'unchanged' }),
    ])
    mockDiff(makeDiff({ file_path: 'main.tex' }))

    renderPanel()

    expect(useVersionFiles).toHaveBeenCalledWith('p1', 'v-changed', 'current', true)
    expect(await screen.findByTestId('monaco-diff')).toBeInTheDocument()
    expect(screen.getByText('新增 1 · 修改 1 · 删除 1')).toBeInTheDocument()
    expect(screen.getByText('chapters')).toBeInTheDocument()
    expect(screen.getByText('新增')).toBeInTheDocument()
    expect(screen.getByText('修改')).toBeInTheDocument()
    expect(screen.getByText('删除')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '未改动的文件（1）' }))
    expect(screen.getByText('未变')).toBeInTheDocument()
  })

  it('validates the version name before saving', async () => {
    mockList([makeVersion({ id: 'v1', kind: 'manual', name: '初稿完成' })])
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByRole('button', { name: '保存当前版本' }))
    const dialog = await screen.findByRole('dialog', { name: '保存当前版本' })
    const nameInput = within(dialog).getByLabelText('版本名称')
    const save = within(dialog).getByRole('button', { name: '保存' })

    await user.click(save)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('请给这个版本起个名字')

    await user.type(nameInput, 'a'.repeat(51))
    await user.click(save)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('版本名称最多 50 个字')
    expect(createMutate).not.toHaveBeenCalled()
  })

  it('keeps the inputs when the name already exists', async () => {
    mockList([makeVersion({ id: 'v1', kind: 'manual', name: '初稿完成' })])
    createMutate.mockRejectedValue(new FrontendApiError('请求失败', {
      kind: 'backend',
      status: 409,
      details: { code: 409, data: { reason: 'name_duplicate' }, info: 'conflict' },
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByRole('button', { name: '保存当前版本' }))
    const dialog = await screen.findByRole('dialog', { name: '保存当前版本' })
    const nameInput = within(dialog).getByLabelText('版本名称')
    await user.type(nameInput, '初稿完成')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('已有同名版本，请换一个名字')
    expect(nameInput).toHaveValue('初稿完成')
  })

  it('offers delete for manual and auto versions and asks for confirmation', async () => {
    mockList([
      makeVersion({
        id: 'v-manual',
        kind: 'manual',
        name: '初稿完成',
        changed_file_count: 1,
        created_at: '2026-03-01T00:00:00Z',
      }),
      makeVersion({
        id: 'v-auto',
        kind: 'auto',
        reason: 'proposal_apply',
        changed_file_count: 1,
        created_at: '2026-02-01T00:00:00Z',
      }),
    ])
    deleteMutate.mockResolvedValue({ deleted: true })
    const user = userEvent.setup()
    renderPanel()

    const triggers = screen.getAllByRole('button', { name: '删除这个版本' })
    expect(triggers).toHaveLength(2)

    await user.click(triggers[0])
    await user.click(await screen.findByRole('menuitem', { name: '删除这个版本' }))

    const confirm = await screen.findByRole('dialog', { name: '删除「初稿完成」？' })
    expect(within(confirm).getByText('只删除这个版本记录，不会删除你的文件。')).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: '删除' }))

    expect(deleteMutate).toHaveBeenCalledWith('v-manual')
    expect(toast.success).toHaveBeenCalledWith('已删除版本')
  })

  it('restores a whole version after showing the counts against current', async () => {
    mockList([
      makeVersion({ id: 'v-restore', kind: 'manual', name: '初稿完成', changed_file_count: 3 }),
    ])
    mockFiles([
      makeFile({ file_path: 'main.tex', status: 'modified' }),
      makeFile({ file_path: 'extra.tex', status: 'added' }),
      makeFile({ file_path: 'gone.tex', status: 'removed' }),
      makeFile({ file_path: 'refs.bib', status: 'unchanged' }),
    ])
    mockDiff(makeDiff({ file_path: 'main.tex' }))
    restoreMutate.mockResolvedValue({
      already_current: false,
      restored: 1,
      moved: 0,
      revived: 1,
      deleted: 1,
      pre_restore_snapshot_id: 'pre-1',
    })
    const onRestored = vi.fn()
    const user = userEvent.setup()
    renderPanel(false, onRestored)

    await user.click(await screen.findByRole('button', { name: '恢复到这个版本' }))

    const confirm = await screen.findByRole('dialog', { name: '恢复到这个版本？' })
    expect(within(confirm).getByText(
      '将改写 1 个、删除 1 个、找回 1 个文件。恢复前会自动保存当前状态为保护版本。',
    )).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: '确认恢复' }))

    expect(restoreMutate).toHaveBeenCalledWith({ versionId: 'v-restore', input: { mode: 'all' } })
    expect(toast.success).toHaveBeenCalledWith('已恢复到这个版本')
    expect(onRestored).toHaveBeenCalledWith({ mode: 'all' })
  })

  it('says nothing changed when the version already matches current', async () => {
    mockList([
      makeVersion({ id: 'v-restore', kind: 'manual', name: '初稿完成', changed_file_count: 0 }),
    ])
    restoreMutate.mockResolvedValue({
      already_current: true,
      restored: 0,
      moved: 0,
      revived: 0,
      deleted: 0,
      pre_restore_snapshot_id: null,
    })
    const onRestored = vi.fn()
    const user = userEvent.setup()
    renderPanel(false, onRestored)

    await user.click(await screen.findByRole('button', { name: '恢复到这个版本' }))

    const confirm = await screen.findByRole('dialog', { name: '恢复到这个版本？' })
    expect(within(confirm).getByText('当前内容已经和这个版本一致，无需恢复。')).toBeInTheDocument()
    expect(within(confirm).getByRole('button', { name: '确认恢复' })).toBeDisabled()
    expect(restoreMutate).not.toHaveBeenCalled()
    expect(onRestored).not.toHaveBeenCalled()
  })

  it('keeps the restore dialog open and explains a path conflict', async () => {
    mockList([
      makeVersion({ id: 'v-restore', kind: 'manual', name: '初稿完成', changed_file_count: 1 }),
    ])
    mockFiles([makeFile({ file_path: 'main.tex', status: 'modified' })])
    mockDiff(makeDiff({ file_path: 'main.tex' }))
    restoreMutate.mockRejectedValue(new FrontendApiError('请求失败', {
      kind: 'backend',
      status: 409,
      details: { code: 409, data: { reason: 'path_conflict' }, info: 'conflict' },
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('button', { name: '恢复到这个版本' }))
    const confirm = await screen.findByRole('dialog', { name: '恢复到这个版本？' })
    await user.click(within(confirm).getByRole('button', { name: '确认恢复' }))

    expect(await within(confirm).findByRole('alert'))
      .toHaveTextContent('原来的位置已经有别的文件，请改用整项目恢复')
    expect(screen.getByRole('dialog', { name: '恢复到这个版本？' })).toBeInTheDocument()
  })

  it('restores a single file from the diff pane', async () => {
    mockList([
      makeVersion({ id: 'v-file', kind: 'manual', name: '初稿完成', changed_file_count: 1 }),
    ])
    mockFiles([makeFile({ file_path: 'chapters/intro.tex', status: 'modified' })])
    mockDiff(makeDiff({ file_path: 'chapters/intro.tex' }))
    restoreMutate.mockResolvedValue({
      already_current: false,
      restored: 1,
      moved: 0,
      revived: 0,
      deleted: 0,
      pre_restore_snapshot_id: 'pre-2',
    })
    const onRestored = vi.fn()
    const user = userEvent.setup()
    renderPanel(false, onRestored)

    await user.click(await screen.findByRole('button', { name: '恢复这个文件' }))

    const confirm = await screen.findByRole('dialog', { name: '恢复这个文件？' })
    expect(within(confirm).getByText(
      '将把「chapters/intro.tex」恢复为这个版本的内容；恢复前会自动保存当前状态为保护版本。',
    )).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: '确认恢复' }))

    expect(restoreMutate).toHaveBeenCalledWith({
      versionId: 'v-file',
      input: { mode: 'file', file_path: 'chapters/intro.tex' },
    })
    expect(toast.success).toHaveBeenCalledWith('已恢复「chapters/intro.tex」')
    expect(onRestored).toHaveBeenCalledWith({ mode: 'file', filePath: 'chapters/intro.tex' })
  })

  it('explains binary files and offers both downloads', async () => {
    mockList([
      makeVersion({
        id: 'v1',
        kind: 'manual',
        name: '初稿完成',
        changed_file_count: 1,
      }),
    ])
    mockFiles([
      makeFile({ file_path: 'figures/logo.png', status: 'modified', is_binary: true }),
    ])
    mockDiff(makeDiff({
      file_path: 'figures/logo.png',
      is_binary: true,
      old_text: '',
      new_text: '',
    }))

    renderPanel()

    expect(await screen.findByText('这是图片或 PDF，无法在页面内对比。你可以分别下载两个版本查看。'))
      .toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载此版本' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '下载当前版本' })).toBeEnabled()
    expect(screen.queryByTestId('monaco-diff')).not.toBeInTheDocument()
  })

  it('explains files over 2 MB', async () => {
    mockList([
      makeVersion({
        id: 'v1',
        kind: 'manual',
        name: '初稿完成',
        changed_file_count: 1,
      }),
    ])
    mockFiles([makeFile({ file_path: 'main.tex', status: 'modified' })])
    mockDiff(makeDiff({ too_large: true, old_text: '', new_text: '' }))

    renderPanel()

    expect(await screen.findByText('文件较大（超过 2 MB），无法在页面内对比。请下载后查看。'))
      .toBeInTheDocument()
  })

  it('shows the unsaved warning banner', () => {
    mockList([makeVersion({ id: 'v1', kind: 'manual', name: '初稿完成' })])
    renderPanel(true)

    expect(screen.getByText('当前修改还没有保存成功')).toBeInTheDocument()
  })
})
