import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDocument } from '@/types/files'
import { describeDocumentStatus } from '../constants'

const mocks = vi.hoisted(() => ({
  uploadMutateAsync: vi.fn(),
  confirmMutateAsync: vi.fn(),
  deleteMutate: vi.fn(),
  deleteFolderMutate: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('sonner', () => ({
  toast: {
    warning: mocks.toastWarning,
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}))
vi.mock('@/services/folders-api', () => ({
  useDeleteFolder: () => ({ mutate: mocks.deleteFolderMutate, isPending: false }),
}))
vi.mock('@/services/files-api', () => ({
  useUploadDocument: () => ({ mutateAsync: mocks.uploadMutateAsync, isPending: false }),
  useConfirmDocument: () => ({ mutateAsync: mocks.confirmMutateAsync, isPending: false }),
  useDeleteDocument: () => ({ mutate: mocks.deleteMutate, isPending: false }),
  fetchDocumentPreviewBlob: vi.fn(),
}))
vi.mock('react-pdf', () => ({
  Document: ({ onLoadSuccess, children }: { onLoadSuccess?: (info: { numPages: number }) => void; children?: React.ReactNode }) => {
    // 模拟加载完成并回传页数，验证页数提升到预览头部。
    return (
      <div data-testid="mock-pdf">
        <button type="button" onClick={() => onLoadSuccess?.({ numPages: 12 })}>load-pages</button>
        {children}
      </div>
    )
  },
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: {}, version: '4.0.0' },
}))

import { DocumentPreviewPanel } from '../DocumentPreviewPanel'
import { FolderTree } from '../FolderTree'
import { UploadDropzone } from '../UploadDropzone'
import { useUploadStore } from '@/store/upload-store'
import { setApiTarget, setDesktopLocalApiBaseUrl } from '@/lib/env'
import { createBackendEnvelopeError } from '@/services/errors'

describe('describeDocumentStatus', () => {
  it('不把 uploaded（有无 sourceId）标成可检索', () => {
    expect(describeDocumentStatus({ status: 'uploaded', sourceId: null }).label).toBe('已上传')
    expect(describeDocumentStatus({ status: 'uploaded', sourceId: null }).detail).toContain('尚未建立可检索索引')
    expect(describeDocumentStatus({ status: 'uploaded', sourceId: 'src-1' }).label).toBe('已上传')
    expect(describeDocumentStatus({ status: 'uploaded', sourceId: 'src-1' }).detail).toContain('不代表已建立检索索引')
    expect(describeDocumentStatus({ status: 'indexed' }).label).toBe('可检索')
    expect(describeDocumentStatus({ status: 'processing' }).label).toBe('解析中')
    expect(describeDocumentStatus({ status: 'failed' }).label).toBe('解析失败')
  })
})

describe('DocumentPreviewPanel header metadata', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} })
    setApiTarget('local')
    setDesktopLocalApiBaseUrl('http://127.0.0.1:9999')
  })

  it('呈现完整文件名、文件夹、资料状态和页数，并提供返回列表按钮', async () => {
    const onClose = vi.fn()
    const doc: ProjectDocument = {
      id: 'doc-long',
      name: '问卷汇总表_长期追踪样本与访谈整理核对版.pdf',
      type: 'application/pdf',
      size: 2048,
      status: 'uploaded',
      sourceId: 'src-1',
    }
    render(<DocumentPreviewPanel document={doc} folderLabel="问卷与访谈" onClose={onClose} />)

    expect(screen.getByRole('heading', { name: doc.name })).toBeInTheDocument()
    expect(screen.getByText('问卷与访谈')).toBeInTheDocument()
    expect(screen.getByText('已上传')).toBeInTheDocument()
    expect(screen.getByText(/不代表已建立检索索引/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'load-pages' }))
    expect(await screen.findByText('共 12 页')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '关闭预览并返回列表' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('UploadDropzone partial upload failure', () => {
  beforeEach(() => {
    mocks.uploadMutateAsync.mockReset()
    mocks.confirmMutateAsync.mockReset()
    mocks.deleteMutate.mockReset()
    mocks.toastWarning.mockReset()
    mocks.toastError.mockReset()
    mocks.toastSuccess.mockReset()
    useUploadStore.setState({ isUploading: false, uploadProgress: new Map() })
  })

  async function stageFiles(...ids: string[]) {
    const documents = new Map<string, string>()
    for (const id of ids) {
      mocks.uploadMutateAsync.mockImplementationOnce(async () => {
        documents.set(id, 'staged')
        return { id, status: 'staged' }
      })
    }
    mocks.deleteMutate.mockImplementation((id: string) => documents.delete(id))
    const onClose = vi.fn()
    const { container, unmount } = render(<UploadDropzone projectId="p1" folderId={null} onClose={onClose} />)
    const files = ids.map(id => new File([id], `${id}.pdf`, { type: 'application/pdf' }))
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } })
    const add = await screen.findByRole('button', { name: `添加 ${ids.length} 个` })
    return { documents, add, onClose, unmount }
  }

  function selectFiles(container: HTMLElement, ...names: string[]) {
    const files = names.map(name => new File([name], name, { type: 'text/plain' }))
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } })
  }

  function holdUpload() {
    let release!: (receipt: unknown) => void
    const response = new Promise(resolve => { release = resolve })
    mocks.uploadMutateAsync.mockReturnValueOnce(response)
    return (receipt: unknown) => act(async () => { release(receipt) })
  }

  it.each(['取消', '卸载'])('%s时停止已选队列，清理已就绪和迟到的暂存件', async (action) => {
    const documents = new Map([['original', 'uploaded'], ['ready', 'staged'], ['late', 'staged']])
    mocks.deleteMutate.mockImplementation((id: string) => documents.delete(id))
    mocks.uploadMutateAsync.mockResolvedValueOnce({ id: 'ready', status: 'staged' })
    const release = holdUpload()
    const onClose = vi.fn()
    const { container, unmount } = render(<UploadDropzone projectId="p1" folderId={null} onClose={onClose} />)
    selectFiles(container, '就绪.txt', '在途.txt', '排队.txt')
    expect(await screen.findByText('1 个已就绪 · 2 个上传中')).toBeVisible()
    if (action === '取消') {
      await userEvent.click(screen.getByRole('button', { name: '取消' }))
      expect(onClose).toHaveBeenCalledOnce()
    } else {
      unmount()
    }
    expect([...documents.keys()]).toEqual(['original', 'late'])
    await release({ id: 'late', status: 'staged' })
    if (action === '取消') unmount()
    expect(mocks.uploadMutateAsync).toHaveBeenCalledTimes(2)
    expect(mocks.confirmMutateAsync).not.toHaveBeenCalled()
    expect(mocks.deleteMutate.mock.calls).toEqual([['ready'], ['late']])
    expect([...documents]).toEqual([['original', 'uploaded']])
    expect(useUploadStore.getState().isUploading).toBe(false)
  })

  it('上一批单份迟到时不覆盖下一批同名文件的进度、入库和原件', async () => {
    const documents = new Map([['original', '原文'], ['late', '取消的内容'], ['next', '新内容']])
    mocks.deleteMutate.mockImplementation((id: string) => documents.delete(id))
    const finishFirst = holdUpload()
    const finishNext = holdUpload()
    const first = render(<UploadDropzone projectId="p1" folderId={null} onClose={vi.fn()} />)
    selectFiles(first.container, '笔记.txt')
    await waitFor(() => expect(mocks.uploadMutateAsync).toHaveBeenCalledOnce())
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    first.unmount()

    const onClose = vi.fn()
    const next = render(<UploadDropzone projectId="p1" folderId={null} onClose={onClose} />)
    selectFiles(next.container, '笔记.txt')
    await waitFor(() => expect(mocks.uploadMutateAsync).toHaveBeenCalledTimes(2))
    const [oldUpload, newUpload] = mocks.uploadMutateAsync.mock.calls
    act(() => {
      newUpload[0].onUploadProgress({ loaded: 1, total: 4 })
      oldUpload[0].onUploadProgress({ loaded: 4, total: 4 })
    })
    await finishFirst({ id: 'late', status: 'staged', duplicate: true })
    expect(useUploadStore.getState().isUploading).toBe(true)
    expect(useUploadStore.getState().uploadProgress.get('笔记.txt')).toBe(25)
    expect(screen.getByText('1 个上传中')).toBeVisible()
    await finishNext({ id: 'next', status: 'staged', duplicate: true })
    expect(screen.getByText('与已有文件重复')).toBeVisible()
    mocks.confirmMutateAsync.mockResolvedValueOnce({ id: 'next', status: 'uploaded' })
    await userEvent.click(screen.getByRole('button', { name: '添加 1 个' }))
    expect(onClose).toHaveBeenCalledOnce()
    next.unmount()
    expect(mocks.deleteMutate.mock.calls).toEqual([['late']])
    expect(mocks.confirmMutateAsync.mock.calls).toEqual([['next']])
    expect([...documents]).toEqual([['original', '原文'], ['next', '新内容']])
  })

  it.each([
    ['没有回执', undefined],
    ['无法识别的编号', { id: ' ', status: 'staged' }],
    ['原列表中的暂存件', { id: 'existing', status: 'staged' }],
    ['已入库', { id: 'old', status: 'uploaded' }],
    ['缺少暂存状态', { id: 'old' }],
    ['其他项目', { id: 'old', status: 'staged', projectId: 'p2' }],
    ['文件不符', { id: 'old', status: 'staged', name: '别的文件.txt' }],
  ])('取消后收到%s的响应时保留文件并提示核对', async (_, receipt) => {
    const release = holdUpload()
    const { container, unmount } = render(
      <UploadDropzone projectId="p1" folderId={null} existingDocuments={[{ id: 'existing' }]} onClose={vi.fn()} />,
    )
    selectFiles(container, '笔记.txt')
    await waitFor(() => expect(mocks.uploadMutateAsync).toHaveBeenCalledOnce())
    unmount()
    await release(receipt)
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(mocks.confirmMutateAsync).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastWarning).toHaveBeenCalledWith(expect.stringContaining('刷新资料库核对'))
  })

  it('取消后上传请求超时只提示核对，不重发、不继续排队', async () => {
    const release = holdUpload()
    const { container, unmount } = render(<UploadDropzone projectId="p1" folderId={null} onClose={vi.fn()} />)
    selectFiles(container, '笔记.txt', '排队.txt')
    await waitFor(() => expect(mocks.uploadMutateAsync).toHaveBeenCalledOnce())
    unmount()
    await release(Promise.reject(new Error('请求超时')))
    expect(mocks.uploadMutateAsync).toHaveBeenCalledOnce()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(mocks.confirmMutateAsync).not.toHaveBeenCalled()
    expect(mocks.toastWarning).toHaveBeenCalledWith(expect.stringContaining('刷新资料库核对'))
  })

  it('逐行移除在途和排队文件，不取消仍要添加的文件', async () => {
    const release = holdUpload()
    mocks.uploadMutateAsync.mockResolvedValueOnce({ id: 'keep', status: 'staged' })
    const { container } = render(<UploadDropzone projectId="p1" folderId={null} onClose={vi.fn()} />)
    selectFiles(container, '在途.txt', '跳过.txt', '保留.txt')
    await userEvent.click(await screen.findByRole('button', { name: '移除 在途.txt' }))
    await userEvent.click(screen.getByRole('button', { name: '移除 跳过.txt' }))
    await release({ id: 'late', status: 'staged' })
    expect(await screen.findByRole('button', { name: '添加 1 个' })).toBeEnabled()
    expect(mocks.uploadMutateAsync.mock.calls.map(([input]) => input.file.name)).toEqual(['在途.txt', '保留.txt'])
    expect(mocks.deleteMutate.mock.calls).toEqual([['late']])
    expect(screen.getByText('保留.txt')).toBeVisible()
  })

  it('确认已写入但响应丢失时，移除失败行只清除列表中的记录', async () => {
    const { documents, add, onClose, unmount } = await stageFiles('draft')
    mocks.confirmMutateAsync.mockImplementationOnce(async (id: string) => {
      documents.set(id, 'uploaded')
      throw new Error('网络中断')
    })
    await userEvent.click(add)
    expect(await screen.findByText(/网络中断/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '移除 draft.pdf' }))
    expect(screen.queryByText('draft.pdf')).not.toBeInTheDocument()
    unmount()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(documents.get('draft')).toBe('uploaded')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['冲突', () => Promise.reject(createBackendEnvelopeError({ code: 409, info: 'Document is not staged' }))],
    ['再次超时', () => Promise.reject(new Error('请求超时'))],
    ['空响应', () => Promise.resolve(undefined)],
    ['其他文件的响应', () => Promise.resolve({ id: 'other', status: 'uploaded' })],
    ['仍为暂存', () => Promise.resolve({ id: 'draft', status: 'staged' })],
  ] as const)('重试返回%s时保留原文件和核对提示，不重复上传或报成功', async (_, retryResponse) => {
    const { documents, add, onClose, unmount } = await stageFiles('draft')
    mocks.confirmMutateAsync.mockImplementationOnce(async (id: string) => {
      documents.set(id, 'uploaded')
      throw new Error('网络中断')
    }).mockImplementationOnce(retryResponse)
    await userEvent.click(add)
    await userEvent.click(await screen.findByRole('button', { name: '重试添加 draft.pdf' }))
    expect(await screen.findByText(/刷新资料库核对/)).toBeVisible()
    const remove = screen.getByRole('button', { name: '移除 draft.pdf' })
    expect(remove).toBeEnabled()
    expect(mocks.confirmMutateAsync.mock.calls).toEqual([['draft'], ['draft']])
    expect(mocks.uploadMutateAsync).toHaveBeenCalledOnce()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(remove)
    expect(screen.queryByText('draft.pdf')).not.toBeInTheDocument()
    unmount()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(documents.get('draft')).toBe('uploaded')
  })

  it('首次确认返回空响应时不报成功，关闭弹框也不删除已提交的文件', async () => {
    const { documents, add, onClose, unmount } = await stageFiles('draft')
    mocks.confirmMutateAsync.mockImplementationOnce(async (id: string) => {
      documents.set(id, 'uploaded')
      return undefined
    })
    await userEvent.click(add)
    expect(await screen.findByText(/未收到有效的入库确认/)).toBeVisible()
    expect(mocks.toastError).toHaveBeenCalledWith('1 个文件入库结果待核对，请刷新资料库查看')
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).toHaveBeenCalledOnce()
    unmount()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(documents.get('draft')).toBe('uploaded')
  })

  it('批量确认途中切页只清理未提交项，保留已成功和正在确认的文件', async () => {
    const { documents, add, unmount } = await stageFiles('done', 'pending', 'queued')
    let rejectPending!: (error: Error) => void
    const pending = new Promise((_, reject) => { rejectPending = reject })
    mocks.confirmMutateAsync.mockImplementation(async (id: string) => {
      documents.set(id, 'uploaded')
      return id === 'pending' ? pending : { id, status: 'uploaded' }
    })
    await userEvent.click(add)
    await waitFor(() => expect(documents.get('pending')).toBe('uploaded'))
    unmount()
    rejectPending(new Error('请求超时'))
    await waitFor(() => expect(useUploadStore.getState().isUploading).toBe(false))
    expect(mocks.deleteMutate.mock.calls).toEqual([['queued']])
    expect(mocks.confirmMutateAsync.mock.calls).toEqual([['done'], ['pending']])
    expect([...documents]).toEqual([['done', 'uploaded'], ['pending', 'uploaded']])
  })

  it('丢弃和取消仍分别清理尚未确认的暂存文件', async () => {
    const { documents, unmount } = await stageFiles('first', 'second')
    await userEvent.click(screen.getByRole('button', { name: '丢弃 first.pdf' }))
    expect([...documents]).toEqual([['second', 'staged']])
    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    unmount()
    expect(mocks.deleteMutate.mock.calls).toEqual([['first'], ['second']])
    expect(documents.size).toBe(0)
    expect(mocks.confirmMutateAsync).not.toHaveBeenCalled()
  })

  it('正常确认成功后自动关闭并保留资料', async () => {
    const { documents, add, onClose, unmount } = await stageFiles('draft')
    mocks.confirmMutateAsync.mockImplementationOnce(async (id: string) => {
      documents.set(id, 'uploaded')
      return { id, status: 'uploaded' }
    })
    await userEvent.click(add)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    unmount()
    expect(mocks.deleteMutate).not.toHaveBeenCalled()
    expect(documents.get('draft')).toBe('uploaded')
  })

  it('部分入库失败时保留失败项、给出警示提示，并允许直接重试入库而不重复上传', async () => {
    const onClose = vi.fn()
    mocks.uploadMutateAsync
      .mockResolvedValueOnce({ id: 'staged-1', status: 'staged', duplicate: false })
      .mockResolvedValueOnce({ id: 'staged-2', status: 'staged', duplicate: true })
    mocks.confirmMutateAsync
      .mockResolvedValueOnce({ id: 'staged-1', status: 'uploaded' })
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ id: 'staged-2', status: 'uploaded' })

    const { container } = render(<UploadDropzone projectId="p1" folderId={null} onClose={onClose} />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const f1 = new File(['a'], 'good.pdf', { type: 'application/pdf' })
    const f2 = new File(['b'], 'retry.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [f1, f2] } })

    expect(await screen.findByText('good.pdf')).toBeInTheDocument()
    expect(await screen.findByText('retry.pdf')).toBeInTheDocument()
    expect(await screen.findByText('与已有文件重复')).toBeInTheDocument()
    const dupNode = screen.getByText('与已有文件重复')
    expect(dupNode.className).toContain('text-warning-strong')

    await userEvent.click(screen.getByRole('button', { name: /添加 2 个/ }))

    await waitFor(() => expect(mocks.toastWarning).toHaveBeenCalledWith('已添加 1 个，1 个入库结果待核对'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText('good.pdf')).not.toBeInTheDocument()
    expect(screen.getByText('retry.pdf')).toBeInTheDocument()
    expect(screen.getByText(/网络中断/)).toBeInTheDocument()

    const retryBtn = screen.getByRole('button', { name: '重试添加 retry.pdf' })
    await userEvent.click(retryBtn)

    await waitFor(() => expect(mocks.confirmMutateAsync).toHaveBeenCalledTimes(3))
    expect(mocks.confirmMutateAsync.mock.calls).toEqual([['staged-1'], ['staged-2'], ['staged-2']])
    expect(mocks.uploadMutateAsync).toHaveBeenCalledTimes(2)
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已添加 retry.pdf')
  })
})

describe('FolderTree delete confirmation', () => {
  beforeEach(() => {
    mocks.deleteFolderMutate.mockReset()
  })

  it('点击删除文件夹先弹确认框，确认后才执行删除', async () => {
    const user = userEvent.setup()
    render(
      <FolderTree
        projectId="p1"
        folders={[{ id: 'fld-1', name: '问卷资料', parentId: null }]}
        onCreateFolder={vi.fn()}
      />,
    )

    await user.click(screen.getByRole('button', { name: '删除文件夹 问卷资料' }))
    expect(mocks.deleteFolderMutate).not.toHaveBeenCalled()
    expect(await screen.findByText('删除文件夹「问卷资料」？')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '删除' }))
    expect(mocks.deleteFolderMutate).toHaveBeenCalledWith('fld-1')
  })
})
