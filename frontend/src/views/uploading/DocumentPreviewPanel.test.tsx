import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { appEnv, setApiTarget, setCustomApiBaseUrl, setDesktopLocalApiBaseUrl, setDesktopLocalBackendError } from '@/lib/env'
import { apiClient } from '@/services/client'
import { GuestStorageError } from '@/services/guest-local-workspace'
import { useSessionStore } from '@/store'
import type { ProjectDocument } from '@/types/files'
import { DocumentPreviewPanel } from './DocumentPreviewPanel'

const { pdfDocument, fetchGuestPreview, renderDocx, reportError } = vi.hoisted(() => ({
  pdfDocument: vi.fn(),
  fetchGuestPreview: vi.fn(),
  renderDocx: vi.fn(),
  reportError: vi.fn(),
}))

vi.mock('docx-preview', () => ({ renderAsync: renderDocx }))
vi.mock('sonner', () => ({ toast: { error: reportError } }))
vi.mock('react-pdf', () => ({
  Document: ({ file }: { file: { url: string } }) => {
    pdfDocument(file.url)
    return <div data-testid="pdf-preview" />
  },
  Page: () => null,
  pdfjs: { GlobalWorkerOptions: {}, version: '4.0.0' },
}))
vi.mock(import('@/services/guest-local-workspace'), async importOriginal => ({
  ...await importOriginal(),
  getGuestDocumentBlob: fetchGuestPreview,
}))

const pdf: ProjectDocument = {
  id: 'doc-1', name: 'paper.pdf', type: 'application/pdf', size: 10, status: 'ready',
}
const backendError = '本地后端版本不匹配'
const textFile = { ...pdf, type: 'text/plain', name: 'notes.txt' }
const wordFile = { ...pdf, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'notes.docx' }

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

describe('document preview backend selection', () => {
  beforeEach(() => {
    localStorage.clear()
    useSessionStore.setState({ isGuest: false })
    pdfDocument.mockClear()
    fetchGuestPreview.mockReset()
    reportError.mockClear()
    renderDocx.mockReset()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  })

  afterEach(() => {
    setDesktopLocalApiBaseUrl(appEnv.localApiBaseUrl)
    setDesktopLocalApiBaseUrl('')
    useSessionStore.setState({ isGuest: false })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows the local failure instead of constructing a PDF request', () => {
    setApiTarget('local')
    setDesktopLocalBackendError(backendError)

    render(<DocumentPreviewPanel document={pdf} onClose={() => {}} />)

    expect(pdfDocument).not.toHaveBeenCalled()
    expect(screen.getByText(`预览暂时不可用：${backendError}`)).toBeInTheDocument()
    expect(screen.queryByText('读取文件中')).not.toBeInTheDocument()
  })

  it.each([
    'text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ])('does not start a %s preview when the local backend failed', (type) => {
    setApiTarget('local')
    setDesktopLocalBackendError(backendError)
    const request = vi.spyOn(apiClient, 'get')

    render(<DocumentPreviewPanel document={{ ...pdf, type }} onClose={() => {}} />)

    expect(request).not.toHaveBeenCalled()
    expect(screen.getByText(`预览暂时不可用：${backendError}`)).toBeInTheDocument()
  })

  it('still uses the same-origin URL for the explicit online target', () => {
    setDesktopLocalBackendError(backendError)
    setApiTarget('online')

    render(<DocumentPreviewPanel document={pdf} onClose={() => {}} />)

    expect(pdfDocument).toHaveBeenCalledWith(`${appEnv.apiBaseUrl}/api/v1/documents/doc-1/preview`)
  })

  it('still uses the explicit custom target after a local failure', () => {
    setDesktopLocalBackendError(backendError)
    setCustomApiBaseUrl('https://custom.example.test/')
    setApiTarget('custom')

    render(<DocumentPreviewPanel document={pdf} onClose={() => {}} />)

    expect(pdfDocument).toHaveBeenCalledWith('https://custom.example.test/api/v1/documents/doc-1/preview')
  })

  it('keeps the browser-local development URL', () => {
    setApiTarget('local')

    render(<DocumentPreviewPanel document={pdf} onClose={() => {}} />)

    expect(pdfDocument).toHaveBeenCalledWith(`${appEnv.localApiBaseUrl}/api/v1/documents/doc-1/preview`)
  })

  it('keeps browser-local guest previews available after a native failure', async () => {
    setApiTarget('local')
    setDesktopLocalBackendError(backendError)
    useSessionStore.setState({ isGuest: true })
    fetchGuestPreview.mockResolvedValue(new Blob(['pdf']))
    const OriginalURL = URL
    vi.stubGlobal('URL', class extends OriginalURL {
      static createObjectURL = () => 'blob:guest-document'
      static revokeObjectURL = () => {}
    })

    render(<DocumentPreviewPanel document={pdf} onClose={() => {}} />)

    expect(await screen.findByTestId('pdf-preview')).toBeInTheDocument()
    expect(pdfDocument).toHaveBeenCalledWith('blob:guest-document')
    expect(screen.queryByText(backendError)).not.toBeInTheDocument()
  })

  it.each([textFile, wordFile])('uses the authenticated preview endpoint for $type', async doc => {
    setApiTarget('online')
    const isText = doc.type === 'text/plain'
    const data = isText ? '正文' : new Blob(['word'])
    const request = vi.spyOn(apiClient, 'get').mockResolvedValue({ data })
    render(<DocumentPreviewPanel document={doc} onClose={vi.fn()} />)
    if (isText) expect(await screen.findByText('正文')).toBeVisible()
    else await waitFor(() => expect(renderDocx.mock.calls[0]?.[0]).toBe(data))
    expect(fetchGuestPreview).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledWith(`${appEnv.apiBaseUrl}/api/v1/documents/${doc.id}/preview`,
      expect.objectContaining({ responseType: isText ? 'text' : 'blob' }))
  })

  describe('guest originals', () => {
    beforeEach(() => {
      setApiTarget('local')
      useSessionStore.setState({ isGuest: true })
      vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('unexpected request'))
    })

    afterEach(() => {
      expect(apiClient.get).not.toHaveBeenCalled()
    })

    it.each(['text/plain', 'text/markdown'])('reads %s from the stored file without a URL', async type => {
      fetchGuestPreview.mockResolvedValue(new Blob(['# 河岸记录'], { type }))
      render(<DocumentPreviewPanel document={{ ...textFile, type }} onClose={vi.fn()} />)
      expect(await screen.findByText('# 河岸记录')).toBeVisible()
      expect(fetchGuestPreview).toHaveBeenCalledWith(textFile.id)
    })

    it('distinguishes a failed file lookup and text read from loading, then retries the same ID', async () => {
      const first = pending<Blob>()
      const damaged = new Blob()
      vi.spyOn(damaged, 'text').mockRejectedValue(new Error(''))
      fetchGuestPreview.mockReturnValueOnce(first.promise).mockResolvedValueOnce(damaged).mockResolvedValueOnce(new Blob(['已恢复']))
      render(<DocumentPreviewPanel document={textFile} onClose={vi.fn()} />)
      expect(screen.getByText('读取文件中')).toBeVisible()
      await act(async () => first.reject(new GuestStorageError('读取失败', { cause: new Error('找不到该资料。') })))
      expect(screen.getByText('找不到该资料。')).toBeVisible()
      expect(screen.queryByText('读取文件中')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '重试' }))
      expect(await screen.findByText(/无法读取本机文件/)).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: '重试' }))
      expect(await screen.findByText('已恢复')).toBeVisible()
      expect(fetchGuestPreview.mock.calls).toEqual([[textFile.id], [textFile.id], [textFile.id]])
      expect(reportError).toHaveBeenCalledTimes(2)
    })

    it('ignores a late text read and a late failure after changing IDs, even on return to the first ID', async () => {
      const read = pending<string>()
      const lookup = pending<Blob>()
      const old = new Blob()
      const text = vi.spyOn(old, 'text').mockReturnValue(read.promise)
      fetchGuestPreview.mockResolvedValueOnce(old).mockReturnValueOnce(lookup.promise).mockResolvedValueOnce(new Blob(['新内容']))
      const panel = (id: string) => <DocumentPreviewPanel document={{ ...textFile, id }} onClose={vi.fn()} />
      const view = render(panel('a'))
      await waitFor(() => expect(text).toHaveBeenCalled())
      view.rerender(panel('b'))
      view.rerender(panel('a'))
      expect(await screen.findByText('新内容')).toBeVisible()
      await act(async () => {
        read.resolve('旧内容')
        lookup.reject(new Error('过期的错误'))
      })
      expect(screen.queryByText('旧内容')).not.toBeInTheDocument()
      expect(screen.getByText('新内容')).toBeVisible()
      expect(reportError).not.toHaveBeenCalled()
    })

    it('passes the original Blob to DOCX and isolates unfinished rendering from the next file', async () => {
      const original = new Blob(['one'])
      const other = new Blob(['two'])
      const late = pending<void>()
      const secondRender = pending<void>()
      fetchGuestPreview.mockResolvedValueOnce(original).mockResolvedValueOnce(other)
      renderDocx.mockImplementationOnce(async (_, el) => {
        await late.promise
        el.textContent = '第一份'
      })
        .mockImplementationOnce((_, el) => {
          el.textContent = '第二份'
          return secondRender.promise
        })
      const view = render(<DocumentPreviewPanel document={wordFile} onClose={vi.fn()} />)
      await waitFor(() => expect(renderDocx.mock.calls[0]?.[0]).toBe(original))
      view.rerender(<DocumentPreviewPanel document={{ ...wordFile, id: 'doc-2' }} onClose={vi.fn()} />)

      // 渲染器已写入 DOM，组件要等解析完成才显示正文。
      const second = await screen.findByText('第二份')
      expect(renderDocx.mock.calls[1][0]).toBe(other)
      expect(screen.getByText('解析文档中')).toBeVisible()
      expect(second).not.toBeVisible()

      await act(async () => secondRender.resolve())
      expect(screen.queryByText('解析文档中')).not.toBeInTheDocument()
      expect(second).toBeVisible()

      await act(async () => late.resolve())
      expect(screen.queryByText('第一份')).not.toBeInTheDocument()
      expect(screen.getByText('第二份')).toBeVisible()
    })

    it('re-reads a DOCX after a render failure', async () => {
      fetchGuestPreview.mockResolvedValue(new Blob(['word']))
      renderDocx.mockRejectedValueOnce(new Error('文档解析失败')).mockImplementationOnce(async (_, el) => {
        el.textContent = '文档已恢复'
      })
      render(<DocumentPreviewPanel document={wordFile} onClose={vi.fn()} />)
      expect(await screen.findByText('文档解析失败')).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: '重试' }))
      expect(await screen.findByText('文档已恢复')).toBeVisible()
      expect(fetchGuestPreview.mock.calls).toEqual([[wordFile.id], [wordFile.id]])
    })

    it('revokes PDF URLs on switch and close, and creates none for a late result', async () => {
      const create = vi.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:last')
      const revoke = vi.fn()
      vi.stubGlobal('URL', class extends URL {
        static createObjectURL = create
        static revokeObjectURL = revoke
      })
      const late = pending<Blob>()
      fetchGuestPreview.mockResolvedValueOnce(new Blob()).mockReturnValueOnce(late.promise).mockResolvedValueOnce(new Blob())
      const panel = (id: string) => <DocumentPreviewPanel document={{ ...pdf, id }} onClose={vi.fn()} />
      const view = render(panel('a'))
      await screen.findByTestId('pdf-preview')
      view.rerender(panel('b'))
      expect(revoke).toHaveBeenCalledWith('blob:first')
      expect(screen.queryByTestId('pdf-preview')).not.toBeInTheDocument()
      view.rerender(panel('a'))
      await screen.findByTestId('pdf-preview')
      expect(pdfDocument).toHaveBeenLastCalledWith('blob:last')
      view.unmount()
      await act(async () => late.resolve(new Blob()))
      expect(create).toHaveBeenCalledTimes(2)
      expect(revoke.mock.calls).toEqual([['blob:first'], ['blob:last']])
    })
  })
})
