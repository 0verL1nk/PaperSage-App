import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import userEvent from '@testing-library/user-event'
import type { ReactNode, Ref } from 'react'

const mocks = vi.hoisted(() => ({
  failedSave: false,
  failedFile: 'main.tex',
  pendingCount: 0,
  autoSave: {
    guestConflicts: [],
    setActiveFile: vi.fn(),
    applyServerContent: vi.fn(() => false),
    saveNow: vi.fn(async () => {}),
    retryFailedSave: vi.fn(),
    onChange: vi.fn(),
    switchFile: vi.fn(),
    getContent: vi.fn(() => ''),
  },
  saveWritingState: { mutate: vi.fn() },
  filesResult: { data: [] as unknown[], error: null as Error | null, isPending: false, refetch: vi.fn() },
  fileTree: { createLeaf: vi.fn(), createInternal: vi.fn() },
  createLatexFile: vi.fn(async () => ({})),
  uploadLatexFile: vi.fn(async () => ({})),
  saveLatexFile: vi.fn(async () => {}),
  deleteLatexFile: vi.fn(async () => {}),
  refetchFileContent: vi.fn(async () => ({ data: undefined as { content: string } | undefined })),
  cancelCompile: vi.fn(async () => {}),
  snapshotRefetch: vi.fn(async () => ({
    data: { files: [], roots: [], truncated: false, warnings: [] },
  })),
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ projectId: 'project-1' }),
  useSearch: () => ({}),
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode; [key: string]: unknown }) => <a href={to} {...props}>{children}</a>,
}))
vi.mock('@/services/projects-api', () => ({ useProject: () => ({ data: { name: 'project-1' } }) }))
vi.mock('@/services/writing-state-api', () => ({
  useWritingState: () => ({ data: undefined }),
  useSaveWritingState: () => mocks.saveWritingState,
}))
vi.mock('@/hooks/use-latex', () => {
  const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn() })
  return {
    useLatexFiles: () => mocks.filesResult,
    useLatexFileContent: () => ({ data: undefined, isPending: false, refetch: mocks.refetchFileContent }),
    useSaveLatexFile: () => ({
      ...mutation(), isError: mocks.failedSave, isSuccess: !mocks.failedSave,
      variables: { filePath: mocks.failedFile, content: 'draft' },
    }),
    useCreateLatexFile: mutation,
    useDeleteLatexFile: mutation,
    useDeleteLatexFolder: mutation,
    useRenameLatexFile: mutation,
    useRenameLatexFolder: mutation,
    useMoveLatexFile: mutation,
    useLatexOutputPdf: mutation,
  }
})
vi.mock('@/hooks/use-auto-save', () => ({ useAutoSave: () => mocks.autoSave }))
// 引用补全的快照 hook 需要 QueryClient；这些用例不测补全，给一个空快照。
vi.mock('@/hooks/use-project-snapshot', () => ({
  useProjectSnapshot: () => ({
    data: { files: [], roots: [], truncated: false, warnings: [] },
    isPending: false,
    error: null,
    refetch: mocks.snapshotRefetch,
  }),
}))
// 本用例只测移动端焦点；建议 hook 需要 QueryClient，给它一个无副作用的替身。
vi.mock('@/hooks/use-writing-suggestion', () => ({
  useWritingSuggestion: () => ({
    pending: [], visible: [], pendingCount: mocks.pendingCount, checking: false, notice: null,
    autoCheck: false, setAutoCheck: vi.fn(), checkNow: vi.fn(),
    notifyActivity: vi.fn(), notifyCursorMove: vi.fn(), refetch: vi.fn(),
    applyComment: vi.fn(), rejectComment: vi.fn(), undoComment: vi.fn(),
    isLoading: false, isError: false,
  }),
}))
vi.mock('@/lib/monaco-setup', () => ({}))
vi.mock('@monaco-editor/react', () => ({
  default: () => <div data-testid="monaco-editor" />,
  useMonaco: () => null,
}))
// 记录每次 <Document> 挂载时拿到的 PDF 字节数；用来验证重新挂载后传入的源仍然可读。
const pdfRenders = vi.hoisted(() => ({ sizes: [] as number[] }))
vi.mock('react-pdf', async () => {
  const { useEffect } = await import('react')
  return {
    Document: ({ file, children }: { file?: unknown; children?: ReactNode }) => {
      // 每次挂载解析一次，和 pdfjs 的 getDocument 一致：data 的底层 ArrayBuffer 会被
      // transfer 给 worker（原 buffer 被 detach），之后同一个 buffer 只能解析出空数据；
      // Blob 每次解析都会重新读出新的 ArrayBuffer。
      useEffect(() => {
        const data = (file as { data?: Uint8Array } | null)?.data
        if (data) {
          pdfRenders.sizes.push(data.byteLength)
          if (data.byteLength > 0) structuredClone(data, { transfer: [data.buffer] })
        } else if (file instanceof Blob) {
          pdfRenders.sizes.push(file.size)
        } else {
          pdfRenders.sizes.push(-1)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- 模拟一次挂载只解析一次
      }, [])
      return <div data-testid="pdf-document">{children}</div>
    },
    Page: () => null,
    pdfjs: { GlobalWorkerOptions: {}, version: '4.0.0' },
  }
})
vi.mock('@/lib/pdf/pdf-js', () => ({ pdfDocumentOptions: {} }))
vi.mock('@/lib/monaco-latex-lsp', () => ({ registerLatexLsp: vi.fn() }))
vi.mock('@/app/theme-context', () => ({
  useTheme: () => ({ theme: 'light' }),
  resolveDark: () => false,
}))
vi.mock('@/components/ui/confirm-dialog', () => ({
  useConfirmDialog: () => ({ confirm: vi.fn(), ConfirmDialog: () => null }),
}))
vi.mock('@/components/domain/latex-environment-setup', () => ({ LatexEnvironmentSetup: () => null }))
vi.mock('@/lib/latex/swiftlatex-browser-compiler', () => ({ compileLatexInBrowser: vi.fn() }))
vi.mock('@/store/chat-store', () => ({
  useChatStore: (selector: (state: { pendingBrowserCompileRequest: null; consumeBrowserCompileRequest: () => void }) => unknown) =>
    selector({ pendingBrowserCompileRequest: null, consumeBrowserCompileRequest: vi.fn() }),
}))
vi.mock('@/services/latex-api', () => ({
  BROWSER_COMPILE_HEARTBEAT_MS: 60_000,
  createLatexFile: mocks.createLatexFile,
  uploadLatexFile: mocks.uploadLatexFile,
  saveLatexFile: mocks.saveLatexFile,
  deleteLatexFile: mocks.deleteLatexFile,
  cancelCompile: mocks.cancelCompile,
  getCompileHistory: vi.fn(),
  createBrowserCompileJob: vi.fn(),
  fetchLatexFileBytes: vi.fn(),
  fetchLatexFileContent: vi.fn(),
  reportBrowserCompileFailure: vi.fn(),
  sendBrowserCompileHeartbeat: vi.fn(),
  uploadBrowserCompileResult: vi.fn(async () => ({ build_id: 'build-1', status: 'success' })),
}))
vi.mock('@/services/api-routes', () => ({
  LATEX: { outputZip: () => '/output.zip', fileContent: () => '/content' },
}))
vi.mock('@/services/client', () => ({ downloadBlob: vi.fn() }))
vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Separator: () => <div />,
  usePanelRef: () => ({ current: { expand: vi.fn() } }),
}))
vi.mock('../ai-panel', () => ({ AiPanel: () => <div data-testid="ai-panel" /> }))
// AI 面板顶部的研究摘要自带 QueryClient 依赖，与分栏切换无关。
vi.mock('@/components/domain/AdoptedResearchSummary', () => ({ AdoptedResearchSummary: () => null }))
vi.mock('../writing-file-tree', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    WritingFileTree: forwardRef(function MockWritingFileTree(
      { isLoading }: { isLoading?: boolean },
      ref: Ref<{ createLeaf: () => void; createInternal: () => void }>,
    ) {
      useImperativeHandle(ref, () => ({
        createLeaf: mocks.fileTree.createLeaf,
        createInternal: mocks.fileTree.createInternal,
      }))
      return (
        <div data-testid="file-tree" data-loading={String(!!isLoading)}>
          <button type="button">文件项</button>
          <input aria-label="重命名" />
        </div>
      )
    }),
  }
})

import { WritingPage } from '../WritingPage'
import { WorkspaceChromeProvider } from '@/views/layout/workspace-chrome'
import { prepareForUpdate } from '@/lib/update-prepare'
import { compileLatexInBrowser } from '@/lib/latex/swiftlatex-browser-compiler'
import { cancelCompile, createBrowserCompileJob, fetchLatexFileContent, reportBrowserCompileFailure } from '@/services/latex-api'
import { useCompileStore } from '@/store/compile-store'
import { useSessionStore } from '@/store/session-store'

// 手机端「编译」主操作挂在 WorkspaceLayout 的顶栏插槽里，单测需要自己提供插槽宿主。
function renderWritingPage() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  return render(
    <WorkspaceChromeProvider primary={host} overflow={null}>
      <WritingPage />
    </WorkspaceChromeProvider>,
  )
}

describe('WritingPage update preparation', () => {
  it('reports a Ctrl+S failure instead of leaving a rejected promise unhandled', async () => {
    mocks.autoSave.saveNow.mockClear().mockRejectedValueOnce(new Error('save failed'))
    const toastError = vi.spyOn(toast, 'error')
    const { unmount } = renderWritingPage()
    try {
      fireEvent.keyDown(window, { key: 's', ctrlKey: true })
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('保存失败', { description: 'save failed' }))
    } finally {
      toastError.mockRestore()
      unmount()
    }
  })

  it('propagates save failures through the update bridge', async () => {
    mocks.autoSave.saveNow.mockClear().mockRejectedValueOnce(new Error('save failed'))
    const { unmount } = renderWritingPage()

    await expect(prepareForUpdate()).rejects.toThrow('save failed')
    expect(mocks.autoSave.saveNow).toHaveBeenCalledTimes(1)
    unmount()
    await expect(prepareForUpdate()).resolves.toBeUndefined()
  })

  it('registers its save promise while mounted and unregisters on unmount', () => {
    const pending = new Promise<void>(() => {})
    mocks.autoSave.saveNow.mockClear().mockReturnValueOnce(pending)
    const { unmount } = renderWritingPage()
    const waitUntil = vi.fn()

    window.dispatchEvent(new CustomEvent('papersage:prepare-update', { detail: { waitUntil } }))

    expect(mocks.autoSave.saveNow).toHaveBeenCalledTimes(1)
    expect(waitUntil).toHaveBeenCalledWith(pending)

    unmount()
    window.dispatchEvent(new CustomEvent('papersage:prepare-update', { detail: { waitUntil } }))
    expect(mocks.autoSave.saveNow).toHaveBeenCalledTimes(1)
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })
})

describe('WritingPage mobile panes', () => {
  beforeEach(() => {
    window.innerWidth = 390
  })

  it('switches panes from the bottom bar and keeps one pane mounted at a time', async () => {
    const user = userEvent.setup()
    renderWritingPage()

    const bar = screen.getByRole('tablist', { name: '写作视图' })
    expect(bar).toBeInTheDocument()
    expect(screen.getByTestId('writing-pane-editor')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('file-tree')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('writing-pane-files'))
    expect(screen.getByTestId('writing-pane-files')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('file-tree')).toBeInTheDocument()

    await user.click(screen.getByTestId('writing-pane-ai'))
    expect(screen.getByTestId('writing-pane-ai')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('ai-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('file-tree')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('writing-pane-editor'))
    expect(screen.getByText('还没有文件')).toBeInTheDocument()
  })

  it('moves between panes with arrow keys', async () => {
    const user = userEvent.setup()
    renderWritingPage()

    screen.getByTestId('writing-pane-editor').focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByTestId('writing-pane-preview')).toHaveAttribute('aria-selected', 'true')

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByTestId('writing-pane-editor')).toHaveAttribute('aria-selected', 'true')
  })
})

describe('WritingPage 未编译态预览工具栏', () => {
  it('没有 PDF 时禁用缩放与定位，并用中文 title 说明原因', () => {
    window.innerWidth = 1440
    const { unmount } = renderWritingPage()
    try {
      expect(screen.queryByText('还没有生成预览')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('writing-tab-preview'))
      for (const name of ['缩小预览', '放大预览', '适应宽度']) {
        const button = screen.getByRole('button', { name })
        expect(button).toBeDisabled()
        expect(button).toHaveAttribute('title', '编译生成 PDF 后可用')
      }
      const locate = screen.getByTestId('locate-in-pdf')
      expect(locate).toBeDisabled()
      expect(locate).toHaveAttribute('title', '编译生成 PDF 后可用')
    } finally {
      unmount()
    }
  })
})

describe('WritingPage mobile PDF preview', () => {
  // %PDF-1.7；只用长度断言，避免读到被模拟 detach 后的 buffer。
  const PDF_SIZE = 8
  let pdfBytes: Uint8Array

  beforeEach(() => {
    window.innerWidth = 320
    pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55])
    pdfRenders.sizes.length = 0
    useCompileStore.getState().reset()
    useCompileStore.getState().begin('project-1', 'project-1')
    useCompileStore.getState().patch('project-1', {
      phase: 'success',
      pdf: pdfBytes,
      buildId: 'build-1',
    })
  })

  afterEach(() => {
    useCompileStore.getState().reset()
    pdfRenders.sizes.length = 0
  })

  it('reopens the same PDF after the preview pane is unmounted and rebuilt', async () => {
    const { unmount } = renderWritingPage()
    try {
      fireEvent.click(screen.getByTestId('writing-pane-preview'))
      expect(await screen.findByTestId('pdf-document')).toBeInTheDocument()
      expect(pdfRenders.sizes).toEqual([PDF_SIZE])

      fireEvent.click(screen.getByTestId('writing-pane-editor'))
      expect(screen.queryByTestId('pdf-document')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('writing-pane-preview'))
      expect(await screen.findByTestId('pdf-document')).toBeInTheDocument()
      // 重建后的预览必须拿到一份完整可读的 PDF；修复前这里会退化成 0（buffer 已被 pdfjs detach）。
      expect(pdfRenders.sizes).toEqual([PDF_SIZE, PDF_SIZE])
      // 内存里的原始字节也不能被 pdfjs 消费掉，否则换标签/重进页面都救不回来。
      expect(useCompileStore.getState().projects['project-1']?.pdf?.byteLength).toBe(PDF_SIZE)
    } finally {
      unmount()
    }
  })
})

describe('WritingPage compile recovery', () => {
  beforeEach(() => {
    window.innerWidth = 1024
    mocks.filesResult.data = [{
      id: 'file-1',
      file_path: 'main.tex',
      content_type: 'text/x-tex',
      size_bytes: 24,
      last_saved_at: '2026-01-01T00:00:00Z',
    }]
    vi.mocked(createBrowserCompileJob).mockResolvedValue({ job_id: 'job-1', status: 'running' })
    vi.mocked(fetchLatexFileContent).mockResolvedValue({ path: 'main.tex', content: '\\documentclass{article}' })
    vi.mocked(reportBrowserCompileFailure).mockResolvedValue({ job_id: 'job-1', status: 'failed' })
  })

  afterEach(() => {
    mocks.filesResult.data = []
    vi.mocked(createBrowserCompileJob).mockReset()
    vi.mocked(compileLatexInBrowser).mockReset()
    vi.mocked(reportBrowserCompileFailure).mockReset()
    vi.mocked(cancelCompile).mockReset()
    useCompileStore.getState().reset()
  })

  it('leaves 编译中 and offers a retry when the browser engine times out', async () => {
    vi.mocked(compileLatexInBrowser).mockRejectedValue(
      new Error('pdfLaTeX 浏览器引擎初始化超时：超过 2 分钟仍未就绪，已停止本次编译。'),
    )
    const { unmount } = renderWritingPage()

    fireEvent.click(screen.getByTestId('compile-button'))

    await waitFor(() => expect(screen.getByTestId('retry-browser-compile')).toBeInTheDocument())
    expect(screen.getByTestId('compile-button')).toBeEnabled()
    expect(screen.getByText(/编译超过预期时间仍未完成/)).toBeInTheDocument()
    await waitFor(() => expect(reportBrowserCompileFailure).toHaveBeenCalledWith(
      'project-1', 'job-1', expect.stringContaining('初始化超时'), expect.any(String),
    ))
    unmount()
  })

  it('手机端编译后自动切到预览进度，失败就地显示原因', async () => {
    window.innerWidth = 390
    vi.mocked(compileLatexInBrowser).mockRejectedValue(
      new Error('pdfLaTeX 浏览器引擎初始化超时：超过 2 分钟仍未就绪，已停止本次编译。'),
    )
    const toastError = vi.spyOn(toast, 'error')
    const { unmount } = renderWritingPage()
    try {
      await waitFor(() => expect(screen.getByTestId('writing-pane-preview')).toBeInTheDocument())
      fireEvent.click(screen.getByTestId('compile-button'))

      // 编译一开始就停在预览页，用户立即看到进度而不是留在编辑页猜。
      await waitFor(() => expect(screen.getByTestId('writing-pane-preview')).toHaveAttribute('aria-selected', 'true'))
      await waitFor(() => expect(screen.getByTestId('retry-browser-compile')).toBeInTheDocument())
      expect(screen.getByText(/编译超过预期时间仍未完成/)).toBeInTheDocument()
      // 失败卡片已在当前预览页可见，不再弹「查看原因」提示。
      expect(toastError).not.toHaveBeenCalledWith('编译失败', expect.anything())
    } finally {
      toastError.mockRestore()
      unmount()
    }
  })

  it('手机端编译中切到编辑面板，顶栏仍能取消浏览器编译', async () => {
    window.innerWidth = 390
    vi.mocked(compileLatexInBrowser).mockImplementation((_files, _rootFile, _compiler, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      }))
    const { unmount } = renderWritingPage()
    try {
      await waitFor(() => expect(screen.getByTestId('writing-pane-preview')).toBeInTheDocument())
      fireEvent.click(screen.getByTestId('compile-button'))
      await waitFor(() => expect(compileLatexInBrowser).toHaveBeenCalled())

      // 编译中先自动停在预览页；学生切回编辑继续写时，停止入口必须跟着顶栏走。
      fireEvent.click(screen.getByTestId('writing-pane-editor'))
      expect(screen.getByTestId('writing-pane-editor')).toHaveAttribute('aria-selected', 'true')
      const cancel = screen.getByTestId('cancel-browser-compile')
      expect(cancel).toHaveAccessibleName('取消浏览器编译')

      fireEvent.click(cancel)
      await waitFor(() => expect(cancelCompile).toHaveBeenCalledWith('project-1', 'job-1'))
      await waitFor(() => expect(screen.queryByTestId('cancel-browser-compile')).not.toBeInTheDocument())
      expect(screen.getByTestId('compile-button')).toBeEnabled()
    } finally {
      unmount()
    }
  })
})

describe('WritingPage LaTeX project import', () => {
  beforeEach(() => {
    useCompileStore.getState().reset()
    window.innerWidth = 1024
    window.localStorage.clear()
    mocks.createLatexFile.mockClear()
    mocks.uploadLatexFile.mockClear()
    mocks.saveLatexFile.mockClear()
    mocks.deleteLatexFile.mockClear()
    mocks.refetchFileContent.mockClear()
    mocks.filesResult.refetch.mockClear()
    mocks.snapshotRefetch.mockReset().mockResolvedValue({
      data: { files: [], roots: [], truncated: false, warnings: [] },
    })
  })

  afterEach(() => {
    mocks.filesResult.data = []
    window.localStorage.clear()
    useCompileStore.getState().reset()
  })

  async function importZip(zip: JSZip, name = 'thesis.zip') {
    const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], name, {
      type: 'application/zip',
    })
    renderWritingPage()
    fireEvent.change(screen.getByLabelText('上传文件或导入 ZIP 工程', { selector: 'input' }), {
      target: { files: [file] },
    })
  }

  it('unpacks an uploaded ZIP into nested project paths', async () => {
    const zip = new JSZip()
    zip.file('thesis.tex', '\\documentclass{book}')
    zip.file('body/ch1_intro.tex', 'chapter one')
    await importZip(zip, 'hithesis.zip')

    await waitFor(() => expect(mocks.filesResult.refetch).toHaveBeenCalled())
    expect(mocks.createLatexFile).toHaveBeenCalledWith('project-1', 'thesis.tex', '\\documentclass{book}')
    expect(mocks.createLatexFile).toHaveBeenCalledWith('project-1', 'body/ch1_intro.tex', 'chapter one')
    expect(mocks.createLatexFile).toHaveBeenCalledTimes(2)
    expect(mocks.uploadLatexFile).not.toHaveBeenCalled()
  })

  it('游客的批注入口置灰时说明原因并给出登录入口', () => {
    useSessionStore.setState({ isGuest: true })
    const { unmount } = renderWritingPage()
    try {
      const annotate = screen.getByRole('button', { name: /批注本段/ })
      expect(annotate).toBeDisabled()
      expect(annotate).toHaveAttribute('title', '登录后可用 AI 批注')
      expect(screen.getByRole('link', { name: '登录后可用 AI 批注' })).toHaveAttribute('href', '/auth')
    } finally {
      unmount()
      useSessionStore.setState({ isGuest: false })
    }
  })

  it('游客的编译历史是中性空态，不出现「加载失败」', async () => {
    useSessionStore.setState({ isGuest: true })
    const { unmount } = renderWritingPage()
    try {
      await userEvent.click(screen.getByTestId('writing-tab-preview'))
      await userEvent.click(screen.getByRole('button', { name: '编译历史' }))
      expect(await screen.findByText('游客模式的编译记录不会保存，登录后可查看历史编译')).toBeInTheDocument()
      expect(screen.queryByText(/加载失败/)).not.toBeInTheDocument()
    } finally {
      unmount()
      useSessionStore.setState({ isGuest: false })
    }
  })

  it('asks before replacing same-name files and overwrites the template main.tex on request', async () => {
    mocks.filesResult.data = [{
      id: 'file-main', file_path: 'main.tex', content_type: 'text/x-tex', size_bytes: 10, last_saved_at: '2026-01-01T00:00:00Z',
    }]
    const template = '\\documentclass{ctexbook}\n\\begin{document}模板正文\\end{document}'
    const zip = new JSZip()
    zip.file('main.tex', template)
    zip.file('body/ch1.tex', 'chapter one')
    await importZip(zip)

    expect(await screen.findByText('导入的模板与项目现有文件重名', undefined, { timeout: 5_000 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /覆盖同名文件/ }))

    await waitFor(() => expect(mocks.saveLatexFile).toHaveBeenCalledWith('project-1', 'main.tex', template))
    expect(mocks.createLatexFile).toHaveBeenCalledWith('project-1', 'body/ch1.tex', 'chapter one')
    expect(mocks.createLatexFile).not.toHaveBeenCalledWith('project-1', 'main.tex', expect.anything())
    // 模板入口就是 main.tex，不再追问编译入口。
    expect(screen.queryByText('检测到模板的编译入口')).not.toBeInTheDocument()
  })

  it('offers to make the template root the compile entry and compiles it with the detected engine', async () => {
    mocks.filesResult.data = [{
      id: 'file-main', file_path: 'main.tex', content_type: 'text/x-tex', size_bytes: 10, last_saved_at: '2026-01-01T00:00:00Z',
    }]
    const zip = new JSZip()
    zip.file('thesis.tex', '\\documentclass{ctexbook}\n\\begin{document}中文模板\\end{document}')
    zip.file('body/ch1.tex', 'chapter one')
    await importZip(zip)

    expect(await screen.findByText('检测到模板的编译入口', undefined, { timeout: 5_000 })).toBeInTheDocument()
    // refetchFiles 在真实环境会带回新导入的 thesis.tex；测试里手动补上列表。
    mocks.filesResult.data = [
      ...(mocks.filesResult.data as unknown[]),
      { id: 'file-thesis', file_path: 'thesis.tex', content_type: 'text/x-tex', size_bytes: 10, last_saved_at: '2026-01-01T00:00:00Z' },
    ]
    fireEvent.click(screen.getByRole('button', { name: '用它编译' }))

    expect(await screen.findByText('入口 thesis.tex', undefined, { timeout: 5_000 })).toBeInTheDocument()
    vi.mocked(fetchLatexFileContent).mockResolvedValue({ path: 'main.tex', content: '\\documentclass{article}' })
    vi.mocked(createBrowserCompileJob).mockResolvedValue({ job_id: 'job-1', status: 'running' })
    vi.mocked(compileLatexInBrowser).mockResolvedValue({
      pdf: new Uint8Array([37, 80, 68, 70]),
      log: 'ok',
      synctex: null,
      timings: {
        engineMs: 0, formatMs: 0, formatCached: false, resourceMs: 0,
        resources: { format: { loaded: 0, cached: 0, bytes: 0, ms: 0 }, document: { loaded: 0, cached: 0, bytes: 0, ms: 0 } },
        passes: [], convertMs: 0, synctexMs: 0,
      },
    })

    fireEvent.click(screen.getByTestId('compile-button'))

    await waitFor(() => expect(createBrowserCompileJob).toHaveBeenCalledWith('project-1', 'thesis.tex', 'xelatex'))
  })

  it('快照刷新失败时仍能设置编译入口，但不提供删除示例文件选项', async () => {
    mocks.filesResult.data = [{
      id: 'file-main', file_path: 'main.tex', content_type: 'text/x-tex', size_bytes: 10, last_saved_at: '2026-01-01T00:00:00Z',
    }]
    mocks.snapshotRefetch.mockRejectedValueOnce(new Error('snapshot unavailable'))
    const zip = new JSZip()
    zip.file('thesis.tex', '\\documentclass{ctexbook}\n\\begin{document}中文模板\\end{document}')
    await importZip(zip)

    expect(await screen.findByText('检测到模板的编译入口', undefined, { timeout: 5_000 })).toBeInTheDocument()
    expect(screen.queryByText(/删除原有的默认示例文件/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用它编译' })).toBeEnabled()
  })
})

describe('WritingPage 文件列表首屏加载', () => {
  beforeEach(() => {
    window.innerWidth = 1024
  })

  afterEach(() => {
    mocks.filesResult.isPending = false
  })

  it('把首屏请求的 pending 状态传给文件树，加载完成后才恢复正常状态', () => {
    mocks.filesResult.isPending = true
    const pending = renderWritingPage()
    expect(screen.getByTestId('file-tree')).toHaveAttribute('data-loading', 'true')
    pending.unmount()

    mocks.filesResult.isPending = false
    const loaded = renderWritingPage()
    expect(screen.getByTestId('file-tree')).toHaveAttribute('data-loading', 'false')
    loaded.unmount()
  })
})

describe('WritingPage 工具栏可发现性', () => {
  beforeEach(() => {
    window.innerWidth = 1440
  })

  afterEach(() => {
    window.innerWidth = 1024
  })

  it('宽屏下核心入口带文字，不再是光秃秃的图标', () => {
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByRole('button', { name: '实验表格' })).toHaveTextContent('实验表格')
    } finally {
      unmount()
    }
  })

  it('「初始化浏览器 LaTeX 环境」收进编译器下拉，工具栏不再单独占一个图标', async () => {
    const user = userEvent.setup()
    const { unmount } = renderWritingPage()
    try {
      expect(screen.queryByRole('button', { name: '初始化浏览器 LaTeX 环境' })).not.toBeInTheDocument()
      const trigger = screen.getByRole('combobox', { name: '选择 LaTeX 编译器' })
      const currentCompiler = trigger.textContent
      await user.click(trigger)
      await user.click(await screen.findByRole('option', { name: '初始化浏览器 LaTeX 环境' }))
      // 它是动作不是引擎：选中后编译器不能跟着变成这个字符串。
      expect(trigger.textContent).toBe(currentCompiler)
    } finally {
      unmount()
    }
  })
})

describe('WritingPage 移动端直开默认文件与底部工具条', () => {
  const fileItem = (filePath: string) => ({
    id: `id-${filePath}`,
    file_path: filePath,
    content_type: 'text/x-tex',
    size_bytes: 1,
    last_saved_at: '2026-01-01T00:00:00Z',
  })

  beforeEach(() => {
    window.innerWidth = 390
    window.localStorage.clear()
    useSessionStore.setState({ isGuest: false })
    mocks.filesResult.data = []
    mocks.filesResult.error = null
    mocks.filesResult.isPending = false
    mocks.filesResult.refetch.mockClear()
    mocks.fileTree.createLeaf.mockClear()
  })

  afterEach(() => {
    mocks.filesResult.data = []
    mocks.filesResult.error = null
    mocks.filesResult.isPending = false
    useSessionStore.setState({ isGuest: false })
    window.localStorage.clear()
    window.innerWidth = 1024
  })

  it('390×844 直开时默认选中 main.tex', () => {
    mocks.filesResult.data = [fileItem('sections/a.tex'), fileItem('main.tex'), fileItem('back/refs.bib')]
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('main.tex')).toBeInTheDocument()
      expect(screen.queryByText('无文件')).not.toBeInTheDocument()
      expect(screen.queryByText('选择一个文件开始编辑')).not.toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('没有 main.tex 时默认选中首个 .tex 文件', () => {
    mocks.filesResult.data = [fileItem('refs.bib'), fileItem('sections/a.tex')]
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('sections/a.tex')).toBeInTheDocument()
      expect(screen.queryByText('无文件')).not.toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('只有不可编辑文件时打开首个文件并显示占位说明', () => {
    // .bib 在 isEditableFile 里是可在编辑器打开的，这里用真正不可编辑的类型覆盖 files[0] 回退分支。
    mocks.filesResult.data = [fileItem('data/measurements.csv')]
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('data/measurements.csv')).toBeInTheDocument()
      expect(screen.getByText('该文件格式不支持在编辑器中直接查看')).toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('首屏文件列表加载中时显示加载提示而不是空态', () => {
    mocks.filesResult.isPending = true
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('正在加载文件…')).toBeInTheDocument()
      expect(screen.getByText('加载中…')).toBeInTheDocument()
      expect(screen.queryByText('选择一个文件开始编辑')).not.toBeInTheDocument()
      expect(screen.queryByText('无文件')).not.toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('文件列表加载失败时在编辑区显示原因并可重试', async () => {
    const user = userEvent.setup()
    mocks.filesResult.error = new Error('网络异常')
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByRole('alert')).toHaveTextContent('文件列表加载失败：网络异常')
      await user.click(screen.getByRole('button', { name: '重试' }))
      expect(mocks.filesResult.refetch).toHaveBeenCalledTimes(1)
    } finally {
      unmount()
    }
  })

  it('空项目在编辑区提供新建文件与打开文件列表入口', async () => {
    const user = userEvent.setup()
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('还没有文件')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: '打开文件列表' }))
      expect(screen.getByTestId('writing-pane-files')).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('file-tree')).toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('空项目点新建文件会切到文件面板并触发创建', async () => {
    const user = userEvent.setup()
    const { unmount } = renderWritingPage()
    try {
      await user.click(screen.getByRole('button', { name: '新建文件' }))
      await waitFor(() => expect(mocks.fileTree.createLeaf).toHaveBeenCalledTimes(1))
      expect(screen.getByTestId('writing-pane-files')).toHaveAttribute('aria-selected', 'true')
    } finally {
      unmount()
    }
  })

  it('游客移动端底部只保留一行登录提示', () => {
    useSessionStore.setState({ isGuest: true })
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByRole('link', { name: '登录后可用 AI 批注' })).toHaveAttribute('href', '/auth')
      expect(screen.queryByRole('button', { name: /批注本段/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /改写这段/ })).not.toBeInTheDocument()
      expect(screen.queryByText('自动批注')).not.toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('游客桌面端仍保留完整工具条', () => {
    window.innerWidth = 1440
    useSessionStore.setState({ isGuest: true })
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByRole('button', { name: /批注本段/ })).toBeDisabled()
      expect(screen.getByRole('link', { name: '登录后可用 AI 批注' })).toBeInTheDocument()
      expect(screen.getByText('自动批注')).toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('登录移动端有文件时保留完整工具条', () => {
    mocks.filesResult.data = [fileItem('main.tex')]
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByRole('button', { name: /批注本段/ })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /改写这段/ })).toBeInTheDocument()
      expect(screen.getByText('自动批注')).toBeInTheDocument()
    } finally {
      unmount()
    }
  })

  it('登录移动端空项目不渲染底部工具条', () => {
    const { unmount } = renderWritingPage()
    try {
      expect(screen.getByText('还没有文件')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /批注本段/ })).not.toBeInTheDocument()
      expect(screen.queryByText('自动批注')).not.toBeInTheDocument()
    } finally {
      unmount()
    }
  })
})


describe('WritingPage desktop tools', () => {
  beforeEach(() => {
    window.innerWidth = 1706
    window.localStorage.clear()
    mocks.filesResult.data = [{ file_path: 'main.tex' }]
    mocks.pendingCount = 1
  })
  afterEach(() => {
    mocks.failedSave = false
    mocks.failedFile = 'main.tex'
    mocks.pendingCount = 0
    mocks.filesResult.data = []
    window.localStorage.clear()
    useCompileStore.getState().reset()
  })

  it('keeps a failed save visible across panes without claiming success', async () => {
    mocks.failedSave = true
    window.innerWidth = 320
    renderWritingPage()
    for (const pane of ['editor', 'ai', 'preview', 'files', 'comments']) {
      fireEvent.click(screen.getByTestId('writing-pane-' + pane))
      expect(screen.getByText(/保存失败，请保留/)).toBeVisible()
      expect(screen.queryByText(/已同步|已保存/)).not.toBeInTheDocument()
    }
    mocks.autoSave.retryFailedSave.mockClear()
    mocks.autoSave.saveNow.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }))
    expect(mocks.autoSave.retryFailedSave).toHaveBeenCalledExactlyOnceWith({ filePath: 'main.tex', content: 'draft' })
    expect(mocks.autoSave.saveNow).not.toHaveBeenCalled()
  })

  it('returns to the failed file before offering a retry', () => {
    mocks.failedSave = true
    mocks.failedFile = 'other.tex'
    mocks.filesResult.data.push({ file_path: 'other.tex' })
    mocks.autoSave.retryFailedSave.mockClear()
    renderWritingPage()
    expect(screen.queryByRole('button', { name: '重试保存' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '回到原稿' }))
    expect(mocks.autoSave.switchFile).toHaveBeenCalledWith('other.tex')
    expect(mocks.autoSave.retryFailedSave).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '重试保存' })).toBeVisible()
  })

  it('shows pending work and a background failure without taking over the editor', async () => {
    const user = userEvent.setup()
    const store = useCompileStore.getState()
    store.begin('project-1', 'test')
    store.patch('project-1', { phase: 'failed', error: 'compile failed' })
    renderWritingPage()
    const editor = screen.getByTestId('monaco-editor')
    const ai = screen.getByTestId('writing-tab-ai')
    ai.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('ai-panel')).toBeInTheDocument()
    expect(screen.getByTestId('writing-tab-comments')).toHaveAccessibleName(/批注.*1/)
    expect(screen.getByTestId('writing-tab-preview')).toHaveTextContent('编译失败')
    expect(screen.queryByTestId('compile-failure-panel')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('writing-tab-comments'))
    expect(screen.queryByTestId('ai-panel')).not.toBeInTheDocument()
    expect(screen.getByText('写作批注')).toBeVisible()
    await user.click(screen.getByTestId('writing-tab-preview'))
    expect(screen.queryByText('写作批注')).not.toBeInTheDocument()
    expect(screen.getByTestId('compile-failure-panel')).toBeInTheDocument()
    await user.keyboard(' ')
    expect(screen.queryByTestId('compile-failure-panel')).not.toBeInTheDocument()
    expect(screen.getByTestId('monaco-editor')).toBe(editor)
  })
})
