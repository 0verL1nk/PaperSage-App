import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('部分入库失败时保留失败项、给出警示提示，并允许直接重试入库而不重复上传', async () => {
    const onClose = vi.fn()
    mocks.uploadMutateAsync
      .mockResolvedValueOnce({ id: 'staged-1', duplicate: false })
      .mockResolvedValueOnce({ id: 'staged-2', duplicate: true })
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

    await waitFor(() => expect(mocks.toastWarning).toHaveBeenCalledWith('已添加 1 个，1 个入库失败，请重试失败项'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText('good.pdf')).not.toBeInTheDocument()
    expect(screen.getByText('retry.pdf')).toBeInTheDocument()
    expect(screen.getByText(/网络中断/)).toBeInTheDocument()

    const retryBtn = screen.getByRole('button', { name: '重试添加 retry.pdf' })
    await userEvent.click(retryBtn)

    await waitFor(() => expect(mocks.confirmMutateAsync).toHaveBeenCalledTimes(3))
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
