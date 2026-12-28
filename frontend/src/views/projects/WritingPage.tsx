import '@/lib/monaco-setup'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format-date'
import { placePopover } from '@/lib/popover-placement'
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useSaveWritingState, useWritingState } from '@/services/writing-state-api'
import {
  Play, Download, Sparkles, Loader2, Square, History, RefreshCw,
  Plus, Upload, Files, Monitor, ZoomIn, ZoomOut, Maximize, AlertCircle,
Check, Cloud, CloudUpload, FolderPlus, FolderSync, AlertTriangle,
  HardDrive, X, MessageSquare, ChevronLeft, ChevronRight, Crosshair, Wand2,
  Table2, Eye, Pin, PinOff, BookOpen, PenLine,
} from 'lucide-react'
import { getSynctexNavigation, type PdfLocation } from '@/lib/synctex/synctex-index'
import {
  clientPointToPdfPoint, pageSize, regionToCssBox, supportsPreciseNavigation, type PdfPageBox,
} from '@/lib/synctex/coordinates'
import { useWritingLayout } from './writing-layout'
import { useWritingEditorSession } from './writing-editor-session'
import { loadPlace, matchesPlace, trackGuestPlace } from './guest-writing-place'
import { EmptyPreview } from './empty-preview'
import { PdfPreviewError } from './pdf-preview-error'
import { CompileProgress, CompileTimingSummary, EngineLicenseLinks } from './compile-progress'
import { CompileFailurePanel, CompileWarningSummary } from './compile-failure-panel'
import { toast } from 'sonner'
import { Events } from '@wailsio/runtime'
import { Button } from '@/components/ui/button'
import { FileInput } from '@/components/ui/file-input'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import Editor, { useMonaco } from '@monaco-editor/react'
import type { editor as MonacoEditor } from 'monaco-editor'
import { paragraphAt } from '@/lib/latex/paragraph'
import { locateProposal } from '@/lib/latex/proposal-anchor'
import { paragraphRangeAt } from '@/lib/latex/paragraph'
import type { AgentChangeProposal, RewriteMode } from '@/services/agent-api'
import { useWritingSuggestion } from '@/hooks/use-writing-suggestion'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { WritingCommentRail } from './writing-comment-rail'
import { WritingCommentCard } from './writing-comment-card'
import { SelectionRewriteToolbar } from './selection-rewrite-toolbar'
import { Document, Page } from 'react-pdf'
import { pdfDocumentOptions } from '@/lib/pdf/pdf-js'
import * as Resizable from 'react-resizable-panels'
import { registerLatexLsp } from '@/lib/monaco-latex-lsp'
import { parseBibEntries } from '@/lib/latex/bibtex'
import { citeCandidatesFromEntries, collectLabelCandidates } from '@/lib/latex/citation-completion'
import { useProjectSnapshot } from '@/hooks/use-project-snapshot'
import { useTheme } from '@/app/theme-context'
import { resolveDark } from '@/app/theme-context'
import { useConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  useLatexFiles, useLatexFileContent, useSaveLatexFile,
  useCreateLatexFile, useDeleteLatexFile,
  useDeleteLatexFolder, useRenameLatexFile, useRenameLatexFolder,
  useMoveLatexFile, useLatexOutputPdf,
} from '@/hooks/use-latex'
import { useProjectCompile } from '@/hooks/use-project-compile'
import { useLatexEditor } from '@/hooks/use-latex-editor'
import type { CompileIssue } from '@/lib/latex/compile-log'
import { useAutoSave } from '@/hooks/use-auto-save'
import { PREPARE_UPDATE_EVENT } from '@/lib/update-prepare'
import { useFolderSyncStatus } from '@/hooks/use-folder-sync-status'
import type { PdfRangeSource, CompileJobListItem, LatexFileItem } from '@/services/latex-api'
import { getCompileHistory } from '@/services/latex-api'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LATEX } from '@/services/api-routes'
import { LoadingSpinner } from '@/components/shared/loading-spinner'
import { downloadBlob } from '@/services/client'
import { AiPanel } from './ai-panel'
import { AdoptedResearchSummary } from '@/components/domain/AdoptedResearchSummary'
import { useChatStore } from '@/store/chat-store'
import { useSessionStore } from '@/store'
import { LatexEnvironmentSetup } from '@/components/domain/latex-environment-setup'
import { FolderSyncDialog } from '@/components/domain/folder-sync-dialog'
import { classifyCompileFailure, isLatexAuxiliaryFile } from '@/lib/latex/compile-error'
import { createLatexFile, deleteLatexFile, fetchLatexFileBytes, fetchLatexFileContent, saveLatexFile, uploadLatexFile } from '@/services/latex-api'
// 实验表格对话框依赖 CSV 解析与十进制运算库，只在用户打开时才加载，避免撑大首屏入口包。
const ExperimentTableDialog = lazy(() =>
  import('./experiment-table-dialog').then((module) => ({ default: module.ExperimentTableDialog })),
)
import { cancelProjectCompile, retryBrowserUpload, startCompile } from '@/lib/compile-manager'
import { isCompileActive, useCompileStore, type ProjectCompileState } from '@/store/compile-store'
import {
  buildImportPlan,
  collectDroppedFiles,
  commonRelativePaths,
  filesFromInput,
  importEntries,
  skeletonCleanup,
  TEXT_FILE_EXTENSIONS,
  type SkeletonCleanup,
  type DroppedImportFile,
  type ImportEntry,
  type ImportFailure,
  type ImportPlan,
  type SkippedImportFile,
} from '@/lib/project-import'
import { guestScenarioFiles } from '@/services/guest-scenarios'
import { loadCompileRoot, saveCompileRoot } from '@/lib/compile-root'
import { base64File, getDesktopService, isDesktop, onDesktopFilesDropped } from '@/lib/desktop'
import { useProject } from '@/services/projects-api'

function downloadLocalBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

function toPdfFile(source: PdfRangeSource | Blob) {
  return source as Parameters<typeof Document>[0]['file']
}
import { WritingFileTree, type FileTreeHandle } from './writing-file-tree'
import { WritingPaneBar, type WritingPane } from './writing-pane-bar'
import { VersionHistoryPanel } from './version-history-panel'
import { useTranslation } from 'react-i18next'
import { useIsMobile, useIsWide } from '@/hooks/use-compact-layout'
import { WorkspaceTopBarAction, WorkspaceTopBarMenu } from '@/views/layout/workspace-chrome'
import { useWorkspaceChrome } from '@/views/layout/workspace-chrome-context'

import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import JSZip from 'jszip'

// --- Constants ---

const ZOOM_RENDER_DEBOUNCE_MS = 400
const ZOOM_MIN = 0.4
const ZOOM_MAX = 3.0
const ZOOM_STEP = 0.15
const ZOOM_WHEEL_FACTOR_UP = 1.08
const ZOOM_WHEEL_FACTOR_DOWN = 0.92

const COMPILER_OPTIONS = [
  { value: 'pdflatex', label: 'pdfLaTeX', supported: true },
  { value: 'xelatex', label: 'XeLaTeX', supported: true },
  { value: 'lualatex', label: 'LuaLaTeX', supported: false },
] as const

// 编译器下拉里的「初始化浏览器 LaTeX 环境」是动作不是引擎：选中它只打开设置面板。
const LATEX_SETUP_ITEM = '__latex-setup__'

const XELATEX_PACKAGES = ['ctex', 'fontspec', 'xeCJK', 'polyglossia']
const XELATEX_RE = new RegExp(`\\\\usepackage(?:\\[[^\\]]*\\])?\\{(?:${XELATEX_PACKAGES.join('|')})\\}`)
// 中文模板常用 ctex 文档类（ctexbook/ctexart…），未必再 \usepackage{ctex}。
const XELATEX_CLASS_RE = /\\documentclass(?:\[[^\]]*\])?\{(?:ctex|ctexart|ctexbook|ctexrep|ctexbeamer)\}/i
// % !TEX TS-program = xelatex  or  % !TEX program = xelatex
const TEX_MAGIC_RE = /^%\s*!TEX\s+(?:TS-)?program\s*=\s*(\S+)/mi

function detectCompiler(content: string): string {
  const magic = TEX_MAGIC_RE.exec(content)
  if (magic) {
    const prog = magic[1].toLowerCase()
    if (['pdflatex', 'xelatex', 'lualatex'].includes(prog)) return prog
  }
  return XELATEX_RE.test(content) || XELATEX_CLASS_RE.test(content) ? 'xelatex' : 'pdflatex'
}

function getLanguageByExt(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (['tex', 'cls', 'sty', 'bst', 'def', 'lof', 'lot', 'toc'].includes(ext)) return 'latex'
  if (ext === 'bib') return 'bibtex'
  if (ext === 'md') return 'markdown'
  return 'plaintext'
}

function isEditableFile(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return ['tex', 'bib', 'cls', 'sty', 'bst', 'txt', 'md', 'lof', 'lot', 'toc'].includes(ext)
}

function isImageFile(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)
}

function summarizeSkipped(skipped: SkippedImportFile[]): string {
  const counts = new Map<string, number>()
  for (const item of skipped) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
  const reasons = Array.from(counts, ([reason, count]) => `${count} 个${reason}`).join('；')
  const names = skipped.slice(0, 3).map((item) => item.path).join('、')
  return `已跳过 ${skipped.length} 个文件（${reasons}）：${names}${skipped.length > 3 ? ' 等' : ''}`
}

function summarizeFailures(failed: ImportFailure[]): string {
  const lines = failed.slice(0, 3).map((item) => `${item.path}：${item.message}`)
  if (failed.length > 3) lines.push(`等共 ${failed.length} 个文件失败`)
  return lines.join('；')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 导入模板时同名文件要用户拍板：覆盖会替换原内容，跳过则保留项目里的文件。 */
function importConflictDescription(conflicts: ImportEntry[]): string {
  const names = conflicts.slice(0, 5).map((entry) => entry.path).join('、')
  const suffix = conflicts.length > 5 ? ` 等 ${conflicts.length} 个文件` : ''
  return `模板里有 ${conflicts.length} 个文件与项目现有文件同名：${names}${suffix}。选择「覆盖同名文件」会用模板内容替换它们（推荐导入模板）；选择「跳过同名文件」则保留项目里的原文件。`
}

// 编译入口按项目记住：导入模板换过入口后，下次打开也不该再误编占位 main.tex。
// 读写放在 lib/compile-root，检查页的自检要跟写作页用同一个入口。

function isPdfFile(path: string): boolean {
  return path.toLowerCase().endsWith('.pdf')
}


const NO_RESOURCES: ProjectCompileState['resources'] = {}
const NO_ISSUES: CompileIssue[] = []

// --- Main Component ---

export function WritingPage() {
  const { projectId = '' } = useParams({ strict: false })
  return <WritingWorkspace key={projectId} projectId={projectId} />
}

function WritingWorkspace({ projectId }: { projectId: string }) {
  // 检查页的「定位到该行」通过 ?file=&line= 把人和光标一起带过来。
  const search = useSearch({ strict: false }) as { file?: string; line?: number }
  const navigate = useNavigate()
  const isGuest = useSessionStore((session) => session.isGuest)
  const { t } = useTranslation()
  const { data: writingState } = useWritingState(projectId)
  const saveWritingState = useSaveWritingState(projectId)
  const phaseSyncStarted = useRef(false)

  useEffect(() => {
    if (!writingState || phaseSyncStarted.current) return
    phaseSyncStarted.current = true
    if (writingState.current_phase === 'write') return
    saveWritingState.mutate({
      brief: writingState.brief,
      requirements: writingState.requirements,
      phases: writingState.phases,
      current_phase: 'write',
      revision: writingState.revision,
    })
  }, [writingState, saveWritingState])

  const isMobile = useIsMobile()
  const isWide = useIsWide()
  const compileState = useProjectCompile(projectId)
  const split = useWritingLayout(isMobile, isWide, !!compileState?.pdf || isCompileActive(compileState?.phase))
  const openTool = split.open
  const [reading, setReading] = useState(false)
  const [question, setQuestion] = useState('')
  const [mobileView, setMobileView] = useState<WritingPane>('editor')
  const [popover, setPopover] = useState<{ proposalId: string; x: number; y: number } | null>(null)
  // 浮层实际尺寸算出的落点；不能用「视口高 - 固定值」猜高度。
  const [popoverLayout, setPopoverLayout] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  // Monaco 在手机端切页签会卸载重挂；自增后让装饰 effect 重新落锚点。
  const [editorMountVersion, setEditorMountVersion] = useState(0)
  const [activeProposalId, setActiveProposalId] = useState<string | null>(null)
  const [flashProposalId, setFlashProposalId] = useState<string | null>(null)
  const [ariaAnnouncement, setAriaAnnouncement] = useState('')
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const popoverReturnFocus = useRef<HTMLElement | null>(null)
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [place, setPlace] = useState(() => isGuest && !search.file ? loadPlace(projectId) : undefined)
  const [openedGuestPath, setOpenedGuestPath] = useState<string | null>(null)
  const selectedPath = useRef<string | null>(null)
  const resumeOffset = useRef<number | null>(null)
  const focusMoved = useRef(false)
  useLayoutEffect(() => {
    if (!place) return
    const moved = () => { focusMoved.current = true }
    const events = ['focusin', 'pointerdown', 'keydown'] as const
    for (const event of events) document.addEventListener(event, moved, { capture: true, once: true })
    return () => {
      for (const event of events) document.removeEventListener(event, moved, true)
    }
  }, [place])
  // 编辑面板点「新建文件」：等文件面板挂载后再调 createLeaf。
  const pendingCreateRef = useRef(false)
  const [chosenCompiler, setCompiler] = useState(() => {
    const root = loadCompileRoot(projectId)
    return isGuest && !root ? undefined : root?.compiler === 'xelatex' ? 'xelatex' : 'pdflatex'
  })
  const [compileRoot, setCompileRoot] = useState<string | null>(() => loadCompileRoot(projectId)?.path ?? null)
  const [pendingImport, setPendingImport] = useState<{ plan: ImportPlan; toastId: string | number } | null>(null)
  const [pendingEntry, setPendingEntry] = useState<{
    path: string
    compiler: 'pdflatex' | 'xelatex'
    /** 可以顺手删掉的旧默认示例文件（只含未被改动过的模板原文）。 */
    cleanup: string[]
    /** 项目仍是未编辑的默认骨架时，删除选项默认勾选。 */
    cleanupByDefault: boolean
  } | null>(null)
  const [removeSkeleton, setRemoveSkeleton] = useState(false)
  // 每次弹出入口确认都按当前项目状态重置勾选，避免沿用上一次的选择。
  useEffect(() => {
    setRemoveSkeleton(pendingEntry?.cleanupByDefault ?? false)
  }, [pendingEntry])
  const [isApplyingImport, setIsApplyingImport] = useState(false)
  const [numPages, setNumPages] = useState(0)
  const [displayScale, setDisplayScale] = useState(0.9)
  const [renderScale, setRenderScale] = useState(0.9)
  const [editorContent, setEditorContent] = useState('')
  const [isLatexSetupOpen, setIsLatexSetupOpen] = useState(false)
  const [isFolderSyncOpen, setIsFolderSyncOpen] = useState(false)
const [isVersionHistoryOpen, setIsVersionHistoryOpen] = useState(false)
  const [versionSaveFailed, setVersionSaveFailed] = useState(false)
  const [isExperimentOpen, setIsExperimentOpen] = useState(false)
  const handleCompileRef = useRef<((rootFile?: string) => void) | null>(null)

  // Refs
  const fileTreeRef = useRef<FileTreeHandle>(null)
  const decorationsRef = useRef<MonacoEditor.IEditorDecorationsCollection | null>(null)
  const lineHighlightRef = useRef<MonacoEditor.IEditorDecorationsCollection | null>(null)
  const highlightedLineKeyRef = useRef('')
  const cursorOffsetRef = useRef(0)
  const previewContainerRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const renderDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeFilePathRef = useRef<string | null>(null)
  // SyncTeX 定位：PDF 页几何、当前高亮与提示。编辑器实例复用 latexEditor / editorRef。
  const pageWrapperRefs = useRef(new Map<number, HTMLDivElement>())
  const [pdfPageBoxes, setPdfPageBoxes] = useState<Record<number, PdfPageBox>>({})
  const [synctexHighlight, setSynctexHighlight] = useState<{ page: number; regions: PdfLocation[] } | null>(null)
  const [synctexNotice, setSynctexNotice] = useState<string | null>(null)
  const [isSynctexBusy, setIsSynctexBusy] = useState(false)
  const pendingRevealRef = useRef<{ filePath: string; line: number } | null>(null)
  const pendingRevealTimerRef = useRef<number | null>(null)
  const compileRootRef = useRef<string | null>(compileRoot)
  compileRootRef.current = compileRoot

  const monaco = useMonaco()
  // 编辑器主题跟随应用主题（Monaco 不吃 CSS token，需显式切换）
  const { theme } = useTheme()
  const [editorDark, setEditorDark] = useState(() => resolveDark(theme))
  useEffect(() => {
    setEditorDark(resolveDark(theme))
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => setEditorDark(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [theme])
  const { confirm, ConfirmDialog: DeleteConfirmDialog } = useConfirmDialog()
  const { closeOverflow } = useWorkspaceChrome()

  // Data hooks
  const { data: files = [], error: filesError, isPending: filesPending, refetch: refetchFiles } = useLatexFiles(projectId)
  // 引用补全的数据源：触发 \cite / \ref 时才解析快照与当前编辑内容。
  const completionSnapshot = useProjectSnapshot(projectId)
  // Reopening a chapter skips the main.tex editor. Keep detecting the engine
  // from the root in the existing guest snapshot, never from the chapter.
  const compiler = useMemo(() => chosenCompiler ?? detectCompiler(
    completionSnapshot.data?.files.find(file => file.path === 'main.tex')?.content ?? '',
  ), [chosenCompiler, completionSnapshot.data])
  const { refetch: refetchCompletionSnapshot } = completionSnapshot
  const snapshotFilesRef = useRef<Array<{ path: string; content: string }>>([])
  snapshotFilesRef.current = completionSnapshot.data?.files ?? []
  const [dismissedCompletionNotice, setDismissedCompletionNotice] = useState(false)
  useEffect(() => {
    if (!completionSnapshot.error) setDismissedCompletionNotice(false)
  }, [completionSnapshot.error])
  const textPath = activeFilePath && isEditableFile(activeFilePath) ? activeFilePath : null
  const contentQuery = useLatexFileContent(projectId, textPath)
  const { error: contentError, refetch: refetchFileContent, isFetchedAfterMount, isFetching } = contentQuery
  const openingGuestFile = isGuest && !!textPath && openedGuestPath !== textPath
  // A cache hit may predate a change in a different tab, even inside staleTime.
  useEffect(() => {
    if (openingGuestFile && !isFetchedAfterMount && !isFetching && !contentError) {
      void refetchFileContent()
    }
  }, [openingGuestFile, isFetchedAfterMount, isFetching, contentError, refetchFileContent])
  const fileContent = openingGuestFile && (!isFetchedAfterMount || contentError) ? undefined : contentQuery.data
  const isContentLoading = contentQuery.isPending || (openingGuestFile && !contentError)

  const saveMutation = useSaveLatexFile(projectId)
  const autoSave = useAutoSave(saveMutation)
  const activeConflict = autoSave.guestConflicts.find((failure) => failure.filePath === activeFilePath)
  const isEditable = !!textPath && (!openingGuestFile || !!activeConflict)
  const failedSave = activeConflict ?? (saveMutation.isError ? saveMutation.variables : autoSave.guestConflicts[0])
  const conflict = autoSave.guestConflicts.find((failure) => failure.filePath === failedSave?.filePath)
  const fileId = isGuest
    ? activeConflict?.guestSource?.fileId ?? fileContent?.guestSource?.fileId
    : files.find((file) => file.file_path === activeFilePath)?.id
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null)
  const session = useWritingEditorSession(
    editorRef, editorMountVersion,
    isEditable && fileId ? JSON.stringify([projectId, fileId, activeFilePath]) : null,
    !isMobile || mobileView === 'editor', editorContent,
  )
  const previewVisible = isMobile ? mobileView === 'preview' : split.right === 'preview'
  const openPreview = useCallback(() => {
    if (isMobile) setMobileView('preview')
    else openTool('preview')
  }, [isMobile, openTool])

  // 动态写作建议：只在登录、有可编辑文件时启用；默认手动触发。
  const getSuggestionFocus = useCallback(() => {
    const path = activeFilePathRef.current
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!path || !model) return null
    const position = editor?.getPosition()
    const offset = position ? model.getOffsetAt(position) : cursorOffsetRef.current
    const focus = paragraphAt(model.getValue(), offset)
    return focus ? { filePath: path, focus } : null
  }, [])
  // 采纳后把结果写回 Monaco 缓冲：有本地编辑时受控 value 不会自动刷新，
  // 直接覆盖 value 又会清空撤销栈；executeEdits 才能让 Ctrl+Z 正常回退。
  const applyProposalToEditor = useCallback((proposal: AgentChangeProposal) => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model || proposal.filePath !== activeFilePathRef.current) return
    const anchor = locateProposal(model.getValue(), proposal)
    if (!anchor.locatable) return
    const start = model.getPositionAt(anchor.start)
    const end = model.getPositionAt(anchor.end)
    editor.pushUndoStop()
    editor.executeEdits('writing-suggestion', [{
      range: {
        startLineNumber: start.lineNumber, startColumn: start.column,
        endLineNumber: end.lineNumber, endColumn: end.column,
      },
      text: proposal.newText,
      forceMoveMarkers: true,
    }])
    editor.pushUndoStop()
  }, [])

  const beforeApplyRef = useRef<(() => Promise<void>) | null>(null)
  const writingSuggestion = useWritingSuggestion(
    projectId,
    getSuggestionFocus,
    !isGuest && isEditable && !!activeFilePath,
    () => beforeApplyRef.current?.() ?? Promise.resolve(),
    applyProposalToEditor,
  )

  // 选区改写：桌面端把工具条贴在选区上方，手机端用底部面板（触屏选区不可靠）。
  const [selectionAnchor, setSelectionAnchor] = useState<{ top: number; left: number; text: string } | null>(null)
  const [rewriteSheetOpen, setRewriteSheetOpen] = useState(false)
  const updateSelectionAnchor = useCallback((editor: MonacoEditor.IStandaloneCodeEditor) => {
    const model = editor.getModel()
    const selection = editor.getSelection()
    if (!model || !selection || selection.isEmpty()) {
      setSelectionAnchor(null)
      return
    }
    const text = model.getValueInRange(selection)
    if (!text.trim()) {
      setSelectionAnchor(null)
      return
    }
    const position = editor.getScrolledVisiblePosition({
      lineNumber: selection.startLineNumber, column: selection.startColumn,
    })
    if (!position) {
      setSelectionAnchor(null)
      return
    }
    const width = editor.getLayoutInfo().width
    const next = {
      top: Math.max(4, position.top - 48),
      left: Math.min(Math.max(8, position.left), Math.max(8, width - 268)),
      text,
    }
    // 滚动会高频触发：位置没变就复用旧对象，避免整页重渲染。
    setSelectionAnchor((prev) => (
      prev && prev.top === next.top && prev.left === next.left && prev.text === next.text ? prev : next
    ))
  }, [])
  const updateSelectionAnchorRef = useRef(updateSelectionAnchor)
  updateSelectionAnchorRef.current = updateSelectionAnchor

  /** 触发改写后立刻把批注栏打开：工具条一收起，用户要能看到进度与结果。 */
  const handleRewriteSelection = useCallback((mode: RewriteMode, instruction?: string) => {
    const path = activeFilePathRef.current
    const target = selectionAnchor && path
      ? { filePath: path, focus: { paragraphText: selectionAnchor.text, sectionPath: getSuggestionFocus()?.focus.sectionPath ?? '' } }
      : undefined
    setSelectionAnchor(null)
    setRewriteSheetOpen(false)
    // 手机端没有选区：交给 hook 用「光标所在段落」。
    void writingSuggestion.rewriteSelection({ mode, instruction }, target)
    openCommentsRef.current()
  }, [getSuggestionFocus, selectionAnchor, writingSuggestion])
  // Monaco onMount 只跑一次；用 ref 拿最新回调，否则自动检查开关打开后
  // 光标回调仍捕获首次渲染时 autoCheck=false 的闭包。
  const notifyCursorMoveRef = useRef(writingSuggestion.notifyCursorMove)
  notifyCursorMoveRef.current = writingSuggestion.notifyCursorMove

  const anchorOf = useCallback(
    (proposal: AgentChangeProposal) => (
      proposal.filePath === activeFilePath
        ? locateProposal(editorContent, proposal, cursorOffsetRef.current)
        : { start: -1, end: -1, locatable: false }
    ),
    [activeFilePath, editorContent],
  )

  const openPopover = useCallback((id: string, point?: { x: number; y: number }) => {
    const editor = editorRef.current
    const model = editor?.getModel()
    const proposal = writingSuggestion.visible.find((item) => item.id === id)
    if (!editor || !model || !proposal) return
    let x = point?.x ?? 16
    let y = point?.y ?? 80
    if (!point) {
      const anchor = locateProposal(model.getValue(), proposal)
      const position = anchor.locatable ? model.getPositionAt(anchor.start) : null
      const viewport = position ? editor.getScrolledVisiblePosition(position) : null
      const rect = editor.getDomNode()?.getBoundingClientRect()
      if (viewport && rect) {
        x = rect.left + viewport.left + 16
        y = rect.top + viewport.top + viewport.height + 8
      }
    }
    setActiveProposalId(id)
    popoverReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPopover({ proposalId: id, x, y })
  }, [writingSuggestion.visible])
  const openPopoverRef = useRef(openPopover)
  openPopoverRef.current = openPopover

  const openComments = useCallback(() => {
    if (isMobile) setMobileView('comments')
    else openTool('comments')
  }, [isMobile, openTool])
  const openCommentsRef = useRef(openComments)
  openCommentsRef.current = openComments

  const closePopover = useCallback(() => {
    setPopover(null)
    window.requestAnimationFrame(() => popoverReturnFocus.current?.focus())
  }, [])

  // 打开后把焦点移入浮层，键盘用户不会被留在触发按钮上。
  useEffect(() => {
    if (!popover) return
    const frame = window.requestAnimationFrame(() => popoverRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [popover])

  // 窄屏浮层定位：优先放锚点下方，放不下就按实际高度向上翻转；
  // 两侧都不够时按可视空间限高、内部滚动，保证「采纳/忽略」始终可点。
  // 不能再用「视口高 - 固定值」猜高度：824×742 会把按钮推出屏幕（HELE-69）。
  useLayoutEffect(() => {
    if (!popover || isWide) {
      setPopoverLayout(null)
      return
    }
    const element = popoverRef.current
    if (!element) return
    // 量自然高度，避免上一轮 maxHeight 把这次测量夹小。
    const previousMaxHeight = element.style.maxHeight
    element.style.maxHeight = 'none'
    const rect = element.getBoundingClientRect()
    element.style.maxHeight = previousMaxHeight
    setPopoverLayout(placePopover({
      anchorX: popover.x,
      anchorY: popover.y,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }))
  }, [popover, isWide])

  // 窄屏批注浮层：点外 / Esc / 滚动关闭；切文件也关闭。
  useEffect(() => {
    if (!popover) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePopover()
    }
    const onPointer = (event: MouseEvent) => {
      const element = document.getElementById('writing-comment-popover')
      if (element && event.target instanceof Node && element.contains(event.target)) return
      closePopover()
    }
    const onScroll = (event: Event) => {
      // 限高后浮层内部会滚动，这不是「用户滚动了页面」。
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return
      closePopover()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onPointer, true)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onPointer, true)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [closePopover, popover])
  useEffect(() => { setPopover(null) }, [activeFilePath])
  // 换文件时收起改写入口：选区与模式都属于上一个文件。
  useEffect(() => { setSelectionAnchor(null); setRewriteSheetOpen(false) }, [activeFilePath])

  // 编辑器点击命中锚点：聚焦批注卡并展开批注栏（不改变光标选区）。
  const proposalHitAtOffset = useCallback((offset: number): string | null => {
    const path = activeFilePathRef.current
    const model = editorRef.current?.getModel()
    if (!path || !model) return null
    const content = model.getValue()
    for (const proposal of writingSuggestion.visible) {
      if (proposal.filePath !== path || proposal.status !== 'pending') continue
      const anchor = locateProposal(content, proposal)
      if (anchor.locatable && offset >= anchor.start && offset <= anchor.end) return proposal.id
    }
    return null
  }, [writingSuggestion.visible])
  const hitAtOffsetRef = useRef(proposalHitAtOffset)
  hitAtOffsetRef.current = proposalHitAtOffset

  const revealProposal = useCallback((id: string) => {
    setActiveProposalId(id)
    if (!isMobile) openTool('comments')
    const proposal = writingSuggestion.visible.find((item) => item.id === id)
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!proposal || !editor || !model) return
    const anchor = locateProposal(model.getValue(), proposal)
    if (!anchor.locatable) return
    const start = model.getPositionAt(anchor.start)
    const end = model.getPositionAt(anchor.end)
    editor.revealRangeInCenterIfOutsideViewport({
      startLineNumber: start.lineNumber, startColumn: start.column,
      endLineNumber: end.lineNumber, endColumn: end.column,
    })
    setFlashProposalId(id)
    window.setTimeout(() => setFlashProposalId((current) => (current === id ? null : current)), 1500)
    setAriaAnnouncement(`已定位到第 ${start.lineNumber} 行`)
  }, [isMobile, openTool, writingSuggestion.visible])

  // 行内锚点：只装饰当前文件、待处理且能确定性定位的批注。
  useEffect(() => {
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    if (!decorationsRef.current) decorationsRef.current = editor.createDecorationsCollection([])
    if (!activeFilePath || !isEditable) {
      decorationsRef.current.clear()
      return
    }
    const timer = window.setTimeout(() => {
      const content = model.getValue()
      const decorations: MonacoEditor.IModelDeltaDecoration[] = []
      for (const proposal of writingSuggestion.visible) {
        if (proposal.filePath !== activeFilePath || proposal.status !== 'pending') continue
        const anchor = locateProposal(content, proposal)
        if (!anchor.locatable) continue
        const start = model.getPositionAt(anchor.start)
        const end = model.getPositionAt(anchor.end)
        const range = {
          startLineNumber: start.lineNumber, startColumn: start.column,
          endLineNumber: end.lineNumber, endColumn: end.column,
        }
        // 受控 value 更新可能滞后：以编辑器实际文本再校验一次。
        if (model.getValueInRange(range) !== proposal.oldText) continue
        decorations.push({
          range,
          options: {
            inlineClassName: `writing-anchor writing-anchor--${proposal.suggestionKind ?? 'default'}${proposal.id === activeProposalId ? ' is-active' : ''}${proposal.id === flashProposalId ? ' is-flash' : ''}`,
            glyphMarginClassName: 'writing-glyph',
            glyphMarginHoverMessage: { value: '写作批注' },
            // NeverGrowsWhenTypingAtEdges：在锚点边缘输入时不扩张高亮。
            stickiness: 1,
          },
        })
      }
      decorationsRef.current?.set(decorations)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [activeFilePath, activeProposalId, editorContent, editorMountVersion, flashProposalId, isEditable, writingSuggestion.visible])

  const commentsRail = (onClose?: () => void) => (
    <WritingCommentRail
      proposals={writingSuggestion.visible}
      activeFilePath={activeFilePath}
      activeId={activeProposalId}
      anchorOf={anchorOf}
      notice={writingSuggestion.notice}
      checking={writingSuggestion.checking}
      isLoading={writingSuggestion.isLoading}
      isError={writingSuggestion.isError}
      onRetry={() => void writingSuggestion.refetch()}
      onActivate={revealProposal}
      onApply={writingSuggestion.applyComment}
      onReject={writingSuggestion.rejectComment}
      onUndo={writingSuggestion.undoComment}
      onRecheck={() => void writingSuggestion.checkNow()}
      onRegenerate={(proposal) => writingSuggestion.regenerate(proposal.id)}
      guest={isGuest}
      onClose={onClose}
    />
  )
  const popoverProposals: AgentChangeProposal[] = (() => {
    if (!popover) return []
    const model = editorRef.current?.getModel()
    const content = model?.getValue() ?? ''
    const current = writingSuggestion.visible.find((item) => item.id === popover.proposalId)
    if (!current) return []
    const anchor = locateProposal(content, current)
    const range = anchor.locatable ? paragraphRangeAt(content, anchor.start) : null
    const sameParagraph = writingSuggestion.visible.filter((item) => {
      if (item.status !== 'pending' || item.filePath !== current.filePath) return false
      if (!range) return item.id === current.id
      const located = locateProposal(content, item)
      return located.locatable && located.start >= range.start && located.end <= range.end
    })
    return sameParagraph.some((item) => item.id === current.id) ? sameParagraph : [current]
  })()
  const popoverIndex = Math.max(0, popoverProposals.findIndex((item) => item.id === popover?.proposalId))
  const popoverCurrent = popoverProposals[popoverIndex]

  useEffect(() => { beforeApplyRef.current = () => autoSave.saveNow() }, [autoSave])

  // 打开版本历史前先落盘；保存失败也打开，由面板顶部如实提示。
  const openVersionHistory = useCallback(async () => {
    try {
      await autoSave.saveNow()
      setVersionSaveFailed(false)
    } catch {
      setVersionSaveFailed(true)
    }
    setIsVersionHistoryOpen(true)
  }, [autoSave])

  const { saveNow: saveBeforeUpdate } = autoSave
  useEffect(() => {
    const prepare = (event: WindowEventMap[typeof PREPARE_UPDATE_EVENT]) => {
      event.detail.waitUntil(saveBeforeUpdate())
    }
    window.addEventListener(PREPARE_UPDATE_EVENT, prepare)
    return () => window.removeEventListener(PREPARE_UPDATE_EVENT, prepare)
  }, [saveBeforeUpdate])

  useFolderSyncStatus(projectId)
  const createMutation = useCreateLatexFile(projectId)
  const deleteMutation = useDeleteLatexFile(projectId)
  const deleteFolderMutation = useDeleteLatexFolder(projectId)
  const renameMutation = useRenameLatexFile(projectId)
  const renameFolderMutation = useRenameLatexFolder(projectId)
  const moveMutation = useMoveLatexFile(projectId)
  const outputPdfMutation = useLatexOutputPdf()

  // Browser compile state belongs to the module-level manager so it survives
  // leaving this page; the page only renders it.
  const isBrowserCompiling = compileState?.phase === 'preparing' || compileState?.phase === 'compiling'
  const isRetryingBrowserUpload = compileState?.retryingUpload ?? false
  const isCompiling = isCompileActive(compileState?.phase) || isRetryingBrowserUpload
  // 编译一开始就把预览区切到阶段进度视图，别让用户对着空态以为没点上。
  const showCompileProgress = isBrowserCompiling && Boolean(compileState)
  const pendingBrowserResult = compileState?.pendingUpload ?? null
  const browserProgressMessage = compileState?.progressMessage ?? null
  const browserThirdPartyLicense = compileState?.license ?? null
  const browserResources = compileState?.resources ?? NO_RESOURCES
  const compileIssues = compileState?.issues ?? NO_ISSUES
  const compileRootFile = compileState?.rootFile ?? null
  const compileCompiler = compileState?.compiler ?? null
  const latexEditor = useLatexEditor({ activeFilePath, issues: compileIssues })

  // Agent compile requests are handed to the browser compiler below.
  const pendingBrowserCompileRequest = useChatStore((s) => s.pendingBrowserCompileRequest)
  const consumeBrowserCompileRequest = useChatStore((s) => s.consumeBrowserCompileRequest)

  // Derived state
  // 内存 PDF 用 Blob 保存：pdfjs 解析时会把 data 的 ArrayBuffer transfer 给 worker（原 buffer 被
  // detach），移动端切「编辑/预览」会卸载重建预览区，直接复用已 detach 的 buffer 必然解析失败；
  // Blob 每次解析都会重新读出新的 ArrayBuffer。
  const [pdfFileSource, setPdfFileSource] = useState<PdfRangeSource | Blob | null>(null)
  // PDF 打不开时的「重试加载」：换 key 让 react-pdf 重新读一次源，而不是停在错误页。
  const [pdfReloadKey, setPdfReloadKey] = useState(0)
  const [pdfBuildId, setPdfBuildId] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false)
  const [isExportingProject, setIsExportingProject] = useState(false)
  const { data: project } = useProject(projectId)
  const [isCompileHistoryOpen, setIsCompileHistoryOpen] = useState(false)
  const [isCompileHistoryLoading, setIsCompileHistoryLoading] = useState(false)
  const [compileHistory, setCompileHistory] = useState<CompileJobListItem[]>([])
  const [compileHistoryTotal, setCompileHistoryTotal] = useState(0)
  const [compileHistoryError, setCompileHistoryError] = useState<string | null>(null)
  const compileError = compileState?.error ?? previewError
  const compileLogs = compileState?.logs ?? null
  const compileWarning = compileState?.warning ?? null
  const diagnosticStatus = compileState?.diagnosticStatus ?? null
  const diagnosticId = compileState?.diagnosticId ?? null

  // A compile that finished while the user was elsewhere becomes the preview
  // as soon as this page renders again.
  const storePdf = compileState?.pdf ?? null
  const storeBuildId = compileState?.buildId ?? null
  useEffect(() => {
    if (!storePdf) return
    setPreviewError(null)
    // slice() 复制一份：Blob 需要 ArrayBuffer 视图，同时避免 pdfjs 消费掉 store 里的原始字节。
    setPdfFileSource(new Blob([storePdf.slice()], { type: 'application/pdf' }))
    setPdfBuildId(storeBuildId)
    // 高亮属于某一份构建，换 PDF 时不能保留。
    setSynctexHighlight(null)
  }, [storePdf, storeBuildId])

  // Monaco LaTeX LSP：注册只做一次，文献与标签通过 getter 读取最新快照。
  useEffect(() => {
    if (!monaco) return
    registerLatexLsp(monaco, {
      citeCandidates: () =>
        citeCandidatesFromEntries(
          snapshotFilesRef.current
            .filter((file) => file.path.toLowerCase().endsWith('.bib'))
            .flatMap((file) => parseBibEntries(file.path, file.content)),
        ),
      labelCandidates: () => {
        const path = activeFilePathRef.current
        const editor = editorRef.current
        return collectLabelCandidates(
          snapshotFilesRef.current,
          path && editor ? { path, content: editor.getValue() } : undefined,
        )
      },
    })
  }, [monaco])

  // An explicit jump owns the first editor. Only a new workspace needs the default file.
  const initializedRef = useRef(false)
  useEffect(() => {
    if (!initializedRef.current && files.length > 0) {
      initializedRef.current = true
      if (isGuest && search.file) {
        if (!files.some(file => file.file_path === search.file)) setPlace(null)
        return
      }
      if (place === null) return
      if (place && (!isEditableFile(place.path)
        || !files.some(file => file.file_path === place.path && file.id === place.fileId))) {
        setPlace(null)
        return
      }
      const mainFile = files.find((f) => f.file_path === 'main.tex')
      const texFile = files.find((f) => f.file_path.toLowerCase().endsWith('.tex'))
      const target = place?.path ?? mainFile?.file_path ?? texFile?.file_path ?? files[0].file_path
      activeFilePathRef.current = target
      autoSave.setActiveFile(target)
      setActiveFilePath(target)
    }
  }, [files, autoSave, isGuest, place, search.file])

  // 编辑面板点「新建文件」时文件树还没挂载，先切面板，挂载后再触发创建。
  useEffect(() => {
    if ((isMobile ? mobileView : split.left) !== 'files' || !pendingCreateRef.current) return
    pendingCreateRef.current = false
    fileTreeRef.current?.createLeaf()
  }, [isMobile, mobileView, split.left])

  // Sync editor with loaded file content (skip if user has local edits)
  useEffect(() => {
    if (fileContent?.content !== undefined && fileContent.path === activeFilePathRef.current) {
      if (openingGuestFile) {
        const source = fileContent.guestSource
        if (!source || source.projectId !== projectId || source.path !== fileContent.path
          || source.baseContent !== fileContent.content || (place && !matchesPlace(place, source))) {
          activeFilePathRef.current = null
          autoSave.switchFile(null)
          setActiveFilePath(null)
          setPlace(null)
          return
        }
        resumeOffset.current = place?.offset ?? null
        setOpenedGuestPath(fileContent.path)
      }
      const applied = autoSave.applyServerContent(fileContent.content, false, fileContent.guestSource)
      if (applied) {
        // Mount Monaco with the actual text, never an editable empty placeholder.
        if (openingGuestFile) setEditorContent(fileContent.content)
        queueMicrotask(() => {
          if (fileContent.path !== activeFilePathRef.current || autoSave.getContent() !== fileContent.content) return
          if (!openingGuestFile) setEditorContent(fileContent.content)
          // 已经为模板指定了编译入口时，不让占位 main.tex 的内容覆盖入口的编译器。
          if (activeFilePathRef.current === 'main.tex' && !compileRootRef.current) {
            setCompiler(detectCompiler(fileContent.content))
          }
        })
      }
    }
  }, [fileContent, autoSave, openingGuestFile, projectId, place])

  // Debounced render scale sync
  useEffect(() => {
    if (renderDebounceRef.current) clearTimeout(renderDebounceRef.current)
    renderDebounceRef.current = setTimeout(() => setRenderScale(displayScale), ZOOM_RENDER_DEBOUNCE_MS)
    return () => { if (renderDebounceRef.current) clearTimeout(renderDebounceRef.current) }
  }, [displayScale])

  // Ctrl+Wheel zoom
  useEffect(() => {
    const container = previewContainerRef.current
    if (!container || !previewVisible) return
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const factor = -e.deltaY > 0 ? ZOOM_WHEEL_FACTOR_UP : ZOOM_WHEEL_FACTOR_DOWN
        setDisplayScale((prev) => Math.max(ZOOM_MIN, Math.min(prev * factor, ZOOM_MAX)))
      }
    }
    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [previewVisible])

  // Ctrl+S / Cmd+S interception
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault()
        void autoSave.saveNow().catch((error: unknown) => {
          toast.error('保存失败', { description: error instanceof Error ? error.message : String(error) })
        })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [autoSave])

  const handleEditorChange = (value: string | undefined) => {
    if (value === undefined) return
    // Keep the React copy in sync: the mobile pane switch unmounts Monaco and
    // remounts it from this value, and compile reads it for the active file.
    setEditorContent(value)
    autoSave.onChange(value)
    // 用户开始输入时，跳行高亮立即让位。
    lineHighlightRef.current?.clear()
    // 只有用户开启自动批注时才会真正排延迟检查。
    writingSuggestion.notifyActivity()
  }

  // 实验表格/分析插入：优先走 Monaco 编辑栈（保留 Ctrl+Z）；移动端编辑器
  // 未挂载时退回同一自动保存路径，不新增第二条写盘链路。
  const handleInsertExperiment = useCallback((text: string) => {
    const snippet = `\n\n${text}\n\n`
    const editor = editorRef.current
    try {
      const model = editor?.getModel()
      const position = editor?.getPosition()
      if (editor && model && position) {
        editor.executeEdits('experiment-table', [{
          range: {
            startLineNumber: position.lineNumber, startColumn: position.column,
            endLineNumber: position.lineNumber, endColumn: position.column,
          },
          text: snippet,
          forceMoveMarkers: true,
        }])
        editor.pushUndoStop()
        editor.focus()
      } else {
        const next = `${autoSave.getContent()}${snippet}`
        setEditorContent(next)
        autoSave.onChange(next)
      }
    } catch {
      const next = `${autoSave.getContent()}${snippet}`
      setEditorContent(next)
      autoSave.onChange(next)
    }
    toast.success('已插入当前文件', { description: '插入后可继续编辑，Ctrl+Z 可撤销。' })
  }, [autoSave])

  const handleSelectFile = useCallback((filePath: string | null) => {
    if (isGuest) {
      initializedRef.current = true
      resumeOffset.current = null
      setPlace(undefined)
      selectedPath.current = filePath
      if (filePath !== activeFilePathRef.current) setOpenedGuestPath(null)
    }
    // 手动切文件时取消尚未完成的报错跳行，避免稍后把用户强行拉回别的文件。
    pendingRevealRef.current = null
    if (pendingRevealTimerRef.current !== null) {
      window.clearTimeout(pendingRevealTimerRef.current)
      pendingRevealTimerRef.current = null
    }
    autoSave.switchFile(filePath)
    activeFilePathRef.current = filePath
    setActiveFilePath(filePath)
    setEditorContent(autoSave.getContent())
    if (isMobile) setMobileView('editor')
  }, [autoSave, isMobile, isGuest])

  // 恢复版本后以服务端内容为准：先丢弃本地草稿，避免自动保存把恢复前的内容
  // 写回去；再刷新文件列表，当前文件被删时切到 main.tex 或第一个文件。
  const handleRestored = useCallback(async (payload: { mode: 'all' | 'file'; filePath?: string }) => {
    autoSave.discardLocalEdits()
    const { data: nextFiles } = await refetchFiles()
    const list = nextFiles ?? files
    let target = activeFilePathRef.current
    if (!target || !list.some((file) => file.file_path === target)) {
      const fallback = list.find((file) => file.file_path === 'main.tex')?.file_path ?? list[0]?.file_path
      if (!fallback) return
      target = fallback
      handleSelectFile(fallback)
      toast.info(`当前文件已不在项目中，已切换到 ${fallback}`)
    }
    if (payload.mode === 'file' && payload.filePath !== target) return
    try {
      const fresh = await fetchLatexFileContent(projectId, target)
      autoSave.applyServerContent(fresh.content, true)
      setEditorContent(fresh.content)
    } catch {
      toast.error('恢复完成，但编辑器内容暂时没刷新，请重新打开这个文件。')
    }
  }, [autoSave, files, handleSelectFile, projectId, refetchFiles])

  /** 跳到项目内某个文件的某一行；文件不在本项目时返回 false。 */
  const navigateToLine = useCallback((filePath: string, line: number): boolean => {
    if (!files.some((file) => file.file_path === filePath)) return false
    if (line < 1 || !Number.isInteger(line)) return false
    if (filePath === activeFilePathRef.current && editorRef.current) {
      if (line > (editorRef.current.getModel()?.getLineCount() ?? 0)) {
        toast.error('行号超出当前文件范围，请重新编译后再定位。')
        return true
      }
      return latexEditor.reveal(line)
    }
    handleSelectFile(filePath)
    pendingRevealRef.current = { filePath, line }
    if (pendingRevealTimerRef.current !== null) window.clearTimeout(pendingRevealTimerRef.current)
    pendingRevealTimerRef.current = window.setTimeout(() => {
      pendingRevealTimerRef.current = null
      if (pendingRevealRef.current?.filePath !== filePath) return
      pendingRevealRef.current = null
      toast.error('文件内容加载超时，暂时无法跳转到目标行，请重试')
    }, 5000)
    return true
  }, [files, handleSelectFile, latexEditor])

  const openFileAtLine = useCallback((issue: CompileIssue) => {
    const filePath = issue.filePath
    if (!filePath || issue.line === null) return
    if (!navigateToLine(filePath, issue.line)) {
      toast.error('该文件不在当前项目中，无法跳转', {
        description: `${filePath} 可能在编译后被删除或重命名。`,
      })
    }
  }, [navigateToLine])

  // 跨文件跳行要等内容真正进入编辑器后再 reveal，否则会跳到旧文件。
  useEffect(() => {
    const pending = pendingRevealRef.current
    if (!pending || activeFilePath !== pending.filePath || fileContent?.path !== pending.filePath) return
    if (!editorRef.current || editorRef.current.getValue() !== editorContent) return
    const timer = window.setTimeout(() => {
      if (pendingRevealRef.current !== pending) return
      pendingRevealRef.current = null
      if (pendingRevealTimerRef.current !== null) {
        window.clearTimeout(pendingRevealTimerRef.current)
        pendingRevealTimerRef.current = null
      }
      if (pending.line > (editorRef.current?.getModel()?.getLineCount() ?? 0)) {
        toast.error('行号超出当前文件范围，请重新编译后再定位。')
      } else if (!latexEditor.reveal(pending.line)) toast.error('编辑器尚未准备好，无法跳转到报错行')
    }, 50)
    return () => window.clearTimeout(timer)
  }, [fileContent, activeFilePath, editorContent, latexEditor, editorMountVersion])

  // --- SyncTeX 双向定位 ---------------------------------------------------
  // 映射属于当前显示的那份 PDF：新编译换新数组，旧高亮绝不套到新 PDF 上。
  const synctexBytes = compileState?.synctex ?? null
  const projectFilePaths = useMemo(() => new Set(files.map((file) => file.file_path)), [files])

  useEffect(() => {
    if (!synctexHighlight || !previewVisible || !numPages) return
    const frame = requestAnimationFrame(() => {
      pageWrapperRefs.current.get(synctexHighlight.page)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [synctexHighlight, previewVisible, numPages])

  const handleLocateInPdf = useCallback(async () => {
    if (!isMobile) openPreview()
    setSynctexNotice(null)
    if (!synctexBytes) {
      setSynctexNotice('本次编译没有生成定位数据，暂时无法在 PDF 中定位。请重新编译后再试。')
      return
    }
    if (!isEditable) {
      setSynctexNotice('当前文件不是可编辑的 LaTeX 源码，无法定位到 PDF。')
      return
    }
    const line = editorRef.current?.getPosition()?.lineNumber
    if (!activeFilePath || !line) {
      setSynctexNotice('请先把光标放到源码的某一行，再定位到 PDF。')
      return
    }
    setIsSynctexBusy(true)
    try {
      const navigation = await getSynctexNavigation(synctexBytes)
      const outcome = navigation.forward(activeFilePath, line)
      if (outcome.kind === 'file-not-compiled') {
        setSynctexNotice(`「${activeFilePath}」没有参与本次编译，无法定位。请确认它被主文件引用后重新编译。`)
        return
      }
      if (outcome.kind === 'line-not-found') {
        setSynctexNotice(`第 ${line} 行在 PDF 中没有对应位置（可能是空行、注释或只含命令）。`)
        return
      }
      setSynctexHighlight({ page: outcome.page, regions: outcome.regions })
      if (isMobile) setMobileView('preview')
      if (outcome.matchedLine !== line) {
        setSynctexNotice(`第 ${line} 行没有直接位置，已定位到最近的第 ${outcome.matchedLine} 行。`)
      }
    } catch (error) {
      setSynctexNotice(`定位数据解析失败：${error instanceof Error ? error.message : String(error)}。可尝试重新编译。`)
    } finally {
      setIsSynctexBusy(false)
    }
  }, [synctexBytes, isEditable, activeFilePath, isMobile, openPreview])

  const handlePdfDoubleClick = useCallback(async (page: number, event: React.MouseEvent<HTMLDivElement>) => {
    setSynctexNotice(null)
    if (!synctexBytes) {
      setSynctexNotice('本次编译没有生成定位数据，暂时无法跳回源码。请重新编译后再试。')
      return
    }
    const box = pdfPageBoxes[page]
    if (!box) {
      setSynctexNotice('这一页还没有显示完成，请稍后再试。')
      return
    }
    if (!supportsPreciseNavigation(box)) {
      setSynctexNotice('该页面经过旋转或裁切，暂不支持精确定位。')
      return
    }
    const point = clientPointToPdfPoint(
      event.currentTarget.getBoundingClientRect(),
      { x: event.clientX, y: event.clientY },
      pageSize(box),
    )
    setIsSynctexBusy(true)
    try {
      const navigation = await getSynctexNavigation(synctexBytes)
      const outcome = navigation.inverse(page, point.x, point.y, (path) => projectFilePaths.has(path))
      if (outcome.kind === 'no-match') {
        setSynctexNotice('这个位置没有对应的源码（可能是图片、公式或页面留白）。')
        return
      }
      if (!navigateToLine(outcome.file, outcome.line)) {
        setSynctexNotice('定位到的文件已不在当前项目中，请重新编译后再试。')
      }
    } catch (error) {
      setSynctexNotice(`定位数据解析失败：${error instanceof Error ? error.message : String(error)}。可尝试重新编译。`)
    } finally {
      setIsSynctexBusy(false)
    }
  }, [synctexBytes, pdfPageBoxes, projectFilePaths, navigateToLine])

  // Ctrl/Cmd+Alt+J —— 把光标所在行定位到 PDF。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.key.toLowerCase() !== 'j') return
      event.preventDefault()
      void handleLocateInPdf()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [handleLocateInPdf])

  const handleFixApplied = useCallback((filePath: string) => {
    void refetchFiles()
    if (filePath === activeFilePathRef.current) void refetchFileContent()
  }, [refetchFiles, refetchFileContent])

  // 深度链接只在参数变化时应用一次，避免覆盖用户随后手动切换的文件。
  const deepLinkAppliedRef = useRef('')
  useEffect(() => {
    const target = search.file
    if (!target) {
      deepLinkAppliedRef.current = ''
      highlightedLineKeyRef.current = ''
      return
    }
    if (files.length === 0) return
    if (!files.some((file) => file.file_path === target)) return
    const key = `${target}#${search.line ?? 0}`
    if (deepLinkAppliedRef.current === key) return
    deepLinkAppliedRef.current = key
    if (activeFilePathRef.current !== target) handleSelectFile(target)
  }, [search.file, search.line, files, handleSelectFile])

  // 文件内容加载完、编辑器挂载后再定位行号。
  useEffect(() => {
    const target = search.file
    const line = search.line
    if (!target || !line || target !== activeFilePath) return
    const editor = editorRef.current
    const model = editor?.getModel()
    if (!editor || !model) return
    if (isContentLoading || !editorContent || highlightedLineKeyRef.current === `${target}#${line}`) return
    const lineNumber = Math.min(Math.max(1, line), model.getLineCount())
    editor.revealLineInCenter(lineNumber)
    editor.setPosition({ lineNumber, column: 1 })
    editor.focus()
    // 每个跳转目标只高亮一次；用户开始输入或 2.5 秒后自动消失。
    const key = `${target}#${line}`
    if (highlightedLineKeyRef.current !== key) {
      highlightedLineKeyRef.current = key
      lineHighlightRef.current?.clear()
      lineHighlightRef.current = editor.createDecorationsCollection([{
        range: { startLineNumber: lineNumber, startColumn: 1, endLineNumber: lineNumber, endColumn: 1 },
        options: { isWholeLine: true, className: 'citation-line-highlight' },
      }])
      window.setTimeout(() => {
        lineHighlightRef.current?.clear()
        lineHighlightRef.current = null
      }, 2500)
    }
  }, [search.file, search.line, activeFilePath, editorContent, editorMountVersion, isContentLoading])

  const filesRef = useRef(files)
  filesRef.current = files
  const isImportingRef = useRef(false)

  const applyImport = useCallback(async (plan: ImportPlan, mode: 'overwrite' | 'skip', toastId: string | number) => {
    setIsApplyingImport(true)
    try {
      const overwrite = mode === 'overwrite'
      const conflictPaths = new Set(plan.conflicts.map((entry) => entry.path))
      const entries = overwrite ? [...plan.entries, ...plan.conflicts] : plan.entries
      // 先把本地草稿落盘，避免「覆盖」后被旧草稿的自动保存写回去。
      if (overwrite) await autoSave.saveNow()
      const outcome = await importEntries(entries, async (entry) => {
        const replaces = overwrite && conflictPaths.has(entry.path)
        if (entry.isText) {
          const content = entry.content ?? await entry.file.text()
          if (replaces) await saveLatexFile(projectId, entry.path, content)
          else await createLatexFile(projectId, entry.path, content)
        } else {
          // 二进制文件没有原地更新接口：覆盖 = 删除后重新上传（用户已在对话框确认）。
          if (replaces) await deleteLatexFile(projectId, entry.path)
          await uploadLatexFile(projectId, entry.path, entry.file)
        }
      }, (done, total) => toast.loading('正在导入工程…', {
        id: toastId,
        description: `已写入 ${done} / ${total} 个文件`,
      }))
      await refetchFiles()
      if (overwrite && activeFilePath && conflictPaths.has(activeFilePath)) {
        // 编辑器可能还留着被覆盖前的旧内容；编译优先用这份内容，必须同步。
        const fresh = await refetchFileContent()
        if (fresh.data) setEditorContent(fresh.data.content)
      }

      const importedTex = outcome.imported.filter((entry) => entry.isText && /\.tex$/i.test(entry.path))
      const mainCandidate = importedTex.find((entry) => !entry.path.includes('/') && entry.content?.includes('\\documentclass'))
        ?? importedTex.find((entry) => !entry.path.includes('/'))
        ?? importedTex[0]
      if (mainCandidate) handleSelectFile(mainCandidate.path)

      const entryCandidate = importedTex.find((entry) => !entry.path.includes('/') && entry.content?.includes('\\documentclass'))
      const projectHasMain = filesRef.current.some((file) => file.file_path === 'main.tex')
        || entries.some((entry) => entry.path === 'main.tex')
      if (entryCandidate && entryCandidate.path !== 'main.tex' && projectHasMain) {
        // 模板入口不是 main.tex：一键把它设为编译入口并切到探测出的编译器。
        const detected = detectCompiler(entryCandidate.content ?? '')
        // 旧骨架文件和新论文混在一起会污染文件树与自检，能安全删的只有仍是模板原文的那批。
        // 快照有 60s 缓存：先落盘并重读一次，否则刚改过的文件会被当成模板原文。
        // 落盘或重读失败时不提供删除选项：宁可少删，也不拿旧快照误删已改过的文件。
        let cleanup: SkeletonCleanup = { removable: [], untouched: false }
        try {
          await autoSave.saveNow()
          const freshSnapshot = await refetchCompletionSnapshot()
          const freshFiles = freshSnapshot?.data?.files
          if (freshFiles) {
            cleanup = skeletonCleanup(
              freshFiles,
              guestScenarioFiles(project?.scenario ?? 'undergraduate_thesis'),
              new Set(entries.map((entry) => entry.path)),
            )
          }
        } catch {
          // 清理选项只是顺手整理，快照刷新失败不影响设置编译入口。
        }
        setPendingEntry({
          path: entryCandidate.path,
          compiler: detected === 'xelatex' ? 'xelatex' : 'pdflatex',
          cleanup: cleanup.removable,
          cleanupByDefault: cleanup.untouched,
        })
      }

      const details: string[] = []
      if (plan.skipped.length) details.push(summarizeSkipped(plan.skipped) + '。')
      if (plan.conflicts.length && !overwrite) {
        details.push(`已跳过 ${plan.conflicts.length} 个同名文件，项目里的原文件保持不变。`)
      }
      if (mainCandidate && !entryCandidate) details.push(`已打开 ${mainCandidate.path}。`)
      if (outcome.failed.length) details.push(summarizeFailures(outcome.failed) + '。')

      if (outcome.failed.length === 0) {
        toast.success(`已导入 ${outcome.imported.length} 个文件`, {
          id: toastId,
          description: details.join(' ') || undefined,
        })
      } else if (outcome.imported.length > 0) {
        toast.warning(`已导入 ${outcome.imported.length} 个文件，${outcome.failed.length} 个失败`, {
          id: toastId,
          description: details.join(' '),
        })
      } else {
        toast.error('导入失败', { id: toastId, description: details.join(' ') })
      }
    } finally {
      setIsApplyingImport(false)
    }
  }, [activeFilePath, autoSave, handleSelectFile, project, projectId, refetchCompletionSnapshot, refetchFileContent, refetchFiles])

  const importSources = useCallback(async (sources: DroppedImportFile[]) => {
    if (sources.length === 0) {
      toast.error('没有找到可导入的文件', { description: '请选择 LaTeX 工程文件、文件夹或 ZIP 压缩包。' })
      return
    }
    if (isImportingRef.current) {
      toast.info('正在导入，请等待当前导入完成。')
      return
    }
    isImportingRef.current = true
    const toastId = toast.loading('正在读取导入内容…')
    let deferred = false
    try {
      const existingPaths = new Set(filesRef.current.map((file) => file.file_path))
      const plan = await buildImportPlan(sources, existingPaths)
      if (plan.entries.length === 0 && plan.conflicts.length === 0) {
        toast.error('没有可导入的文件', {
          id: toastId,
          description: plan.skipped.length
            ? summarizeSkipped(plan.skipped)
            : '压缩包或文件夹里没有可导入的文件。请确认其中包含论文工程需要的 .tex、.bib 或图片文件。',
        })
        return
      }
      if (plan.conflicts.length > 0) {
        // 同名文件先问用户：静默跳过会让模板的 main.tex 丢失，编译仍是占位内容（HELE-63）。
        deferred = true
        toast.dismiss(toastId)
        setPendingImport({ plan, toastId })
        return
      }
      await applyImport(plan, 'skip', toastId)
    } catch (error) {
      toast.error('导入失败', {
        id: toastId,
        description: error instanceof Error
          ? error.message
          : '导入过程中出现未知错误，请重试；如果仍然失败，可以把压缩包解压后逐个上传文件。',
      })
    } finally {
      if (!deferred) isImportingRef.current = false
    }
  }, [applyImport])

  const resolveImport = useCallback(async (mode: 'overwrite' | 'skip') => {
    const pending = pendingImport
    if (!pending) return
    setPendingImport(null)
    try {
      await applyImport(pending.plan, mode, pending.toastId)
    } finally {
      isImportingRef.current = false
    }
  }, [applyImport, pendingImport])

  const confirmCompileEntry = useCallback(async () => {
    if (!pendingEntry) return
    const entry = pendingEntry
    setPendingEntry(null)
    setCompileRoot(entry.path)
    setCompiler(entry.compiler)
    saveCompileRoot(projectId, entry)
    handleSelectFile(entry.path)
    const label = COMPILER_OPTIONS.find((option) => option.value === entry.compiler)?.label ?? entry.compiler
    toast.success(`已把 ${entry.path} 设为编译入口`, {
      description: `编译器已切换为 ${label}，下次打开这个项目仍会用它。`,
    })
    if (!removeSkeleton || entry.cleanup.length === 0) return
    const results = await Promise.allSettled(entry.cleanup.map((path) => deleteLatexFile(projectId, path)))
    const failed = results.filter((result) => result.status === 'rejected').length
    await refetchFiles()
    if (failed > 0) {
      toast.error(`有 ${failed} 个旧示例文件没删掉`, {
        description: '可以在左侧文件树里右键删除它们，不影响已设置的编译入口。',
      })
    }
  }, [handleSelectFile, pendingEntry, projectId, refetchFiles, removeSkeleton])

  const importSourcesRef = useRef(importSources)
  importSourcesRef.current = importSources

  const handleDownloadPdf = useCallback(async () => {
    if (isDownloadingPdf) return
    // Guests have no persisted build; download the PDF held in memory instead.
    const inlinePdf = pdfFileSource instanceof Blob ? pdfFileSource : null
    if (!pdfBuildId && !inlinePdf) return
    setIsDownloadingPdf(true)
    try {
      let pdfBlob: Blob
      if (inlinePdf) {
        pdfBlob = inlinePdf
      } else {
        const blob = await downloadBlob(LATEX.outputZip(projectId, pdfBuildId!))
        const zip = await JSZip.loadAsync(blob)
        const pdfEntry = Object.values(zip.files).find(
          (f) => !f.dir && f.name.toLowerCase().endsWith('.pdf'),
        )
        if (!pdfEntry) {
          toast.error('未找到 PDF 文件')
          return
        }
        pdfBlob = await pdfEntry.async('blob')
      }
      downloadLocalBlob(pdfBlob, 'output.pdf')
    } catch {
      toast.error('下载失败')
    } finally {
      setIsDownloadingPdf(false)
    }
  }, [pdfBuildId, isDownloadingPdf, pdfFileSource, projectId])

  const handleExportProject = async () => {
    const service = getDesktopService()
    if (!service || isExportingProject) return
    setIsExportingProject(true)
    try {
      const zip = new JSZip()
      for (const file of files) {
        const extension = file.file_path.split('.').pop()?.toLowerCase() ?? ''
        const isText = file.content_type.startsWith('text/') || TEXT_FILE_EXTENSIONS.has(extension)
        if (isText) {
          const content = await fetchLatexFileContent(projectId, file.file_path, { skipGlobalLoading: true })
          zip.file(file.file_path, content.content)
        } else {
          zip.file(file.file_path, await fetchLatexFileBytes(projectId, file.file_path))
        }
      }
      const bytes = await zip.generateAsync({ type: 'uint8array' })
      const safeName = (project?.name ?? 'papersage').replace(/[\\/:*?"<>|]/g, '-')
      const saved = await service.saveFileBytes(`${safeName}.zip`, bytesToBase64(bytes))
      if (saved) {
        toast.success('项目已导出', {
          description: saved,
          action: { label: '在文件夹中显示', onClick: () => void service.revealInFolder(saved) },
        })
      }
    } catch (error) {
      toast.error('导出失败', { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setIsExportingProject(false)
    }
  }

  const exportRef = useRef(handleExportProject)
  exportRef.current = handleExportProject
  useEffect(() => {
    // In a plain browser @wailsio/runtime would POST /wails/runtime and 405.
    if (!isDesktop()) return
    return Events.On('menu:export-project', () => void exportRef.current())
  }, [])

  useEffect(() => onDesktopFilesDropped((paths, target) => {
    if (target !== 'writing' || paths.length === 0) return
    const service = getDesktopService()
    if (!service) return
    void (async () => {
      try {
        const dropped = await service.readFiles(paths)
        if (!dropped?.length) {
          toast.error('无法读取拖入的文件', {
            description: '文件可能过大、为空或没有读取权限；也可以把工程打成 ZIP 后拖入。',
          })
          return
        }
        const relative = commonRelativePaths(dropped.map((file) => file.path))
        await importSourcesRef.current(dropped.map((file) => ({
          file: base64File(file.name, file.data),
          path: relative.get(file.path) ?? file.name,
        })))
      } catch (error) {
        toast.error('读取拖入文件失败', {
          description: error instanceof Error ? error.message : String(error),
        })
      }
    })()
  }), [])

  const handleCompile = (requestedRootFile?: string) => {
    if (pendingBrowserResult) {
      if (requestedRootFile) {
        toast.error('先处理上一次 PDF 的上传，再启动新的编译')
        return
      }
      openPreview()
      void retryBrowserUpload(projectId)
      return
    }
    setPreviewError(null)
    const storedRoot = compileRoot && files.some((file) => file.file_path === compileRoot) ? compileRoot : null
    const rootFile = requestedRootFile
      || storedRoot
      || files.find((f) => f.file_path === 'main.tex')?.file_path
      || activeFilePath
      || files[0]?.file_path
    if (!rootFile) return
    const result = startCompile({
      projectId,
      projectName: project?.name ?? '论文',
      rootFile,
      compiler,
      isGuest,
      // Snapshot the files now; the manager keeps running after this page unmounts.
      prepare: async () => {
        try {
          await autoSave.saveNow()
        } catch (error) {
          // 子步骤写进消息：诊断能看出是保存草稿还是读取某个文件失败（生产 01a21d56）。
          throw new Error(`准备编译时保存当前文件失败：${errorText(error)}`, { cause: error })
        }
        return Promise.all(files.map(async (file) => {
          try {
            const extension = file.file_path.split('.').pop()?.toLowerCase() ?? ''
            if (file.content_type.startsWith('text/') || TEXT_FILE_EXTENSIONS.has(extension)) {
              const content = file.file_path === activeFilePath && isEditable
                ? editorContent
                : (await fetchLatexFileContent(projectId, file.file_path, { skipGlobalLoading: true })).content
              return { path: file.file_path, content }
            }
            return { path: file.file_path, content: await fetchLatexFileBytes(projectId, file.file_path) }
          } catch (error) {
            throw new Error(`准备编译时读取文件 ${file.file_path} 失败：${errorText(error)}`, { cause: error })
          }
        }))
      },
    })
    if (!result.ok) {
      const busyName = useCompileStore.getState().projects[result.busyProjectId]?.projectName
      toast.error('另一个项目的 PDF 正在编译', {
        description: busyName
          ? `《${busyName}》的编译尚未结束，请等它完成或先到那个项目取消。`
          : '请等当前编译结束或取消后再试。',
      })
      return
    }
    // 手机端编辑与预览分屏：编译开始后直接停在进度视图，避免用户以为没点上。
    openPreview()
  }

  handleCompileRef.current = handleCompile

  useEffect(() => {
    if (!pendingBrowserCompileRequest) return
    const request = consumeBrowserCompileRequest()
    if (request) handleCompileRef.current?.(request.rootFile)
  }, [pendingBrowserCompileRequest, consumeBrowserCompileRequest])

  const loadCompileHistory = async (limit?: number) => {
    if (isGuest) {
      // 游客没有服务端编译记录，这是空态而不是失败：走中性说明，不占用错误态。
      setCompileHistory([])
      setCompileHistoryTotal(0)
      setCompileHistoryError(null)
      return
    }
    setIsCompileHistoryLoading(true)
    setCompileHistoryError(null)
    try {
      const result = await getCompileHistory(projectId, limit)
      setCompileHistory(result.items)
      setCompileHistoryTotal(result.total)
    } catch (error) {
      setCompileHistoryError(error instanceof Error ? error.message : '编译历史加载失败')
    } finally {
      setIsCompileHistoryLoading(false)
    }
  }

  const handleSelectCompileHistory = (item: CompileJobListItem) => {
    if (item.status !== 'success' || !item.build_id) return
    useCompileStore.getState().patch(projectId, { error: null, logs: null, issues: [] })
    setPreviewError(null)
    setPdfBuildId(item.build_id)
    outputPdfMutation.mutate(
      { projectId, buildId: item.build_id },
      {
        onSuccess: (source) => setPdfFileSource(source),
        onError: (error) => setPreviewError(`无法载入此编译历史的 PDF：${error.message}`),
      },
    )
  }

  const handleTreeCreateFile = async (path: string, content?: string): Promise<LatexFileItem> => {
    const result: unknown = await createMutation.mutateAsync({ path, content: content ?? '' })
    if (isGuest) handleSelectFile(path)
    else setActiveFilePath(path)
    return result as LatexFileItem
  }

  const handleTreeRenameFile = async (oldPath: string, newPath: string) => {
    return renameMutation.mutateAsync({ oldPath, newPath })
  }

  const handleTreeRenameFolder = async (oldFolder: string, newFolder: string) => {
    return renameFolderMutation.mutateAsync({ oldFolder, newFolder })
  }

  const handleTreeMoveFile = async (filePath: string, newDir: string) => {
    return moveMutation.mutateAsync({ filePath, newDir })
  }

  const selectAfterDelete = (next: string | null) => {
    if (isGuest) {
      handleSelectFile(null)
      setPlace(null)
    } else {
      setActiveFilePath(next)
      activeFilePathRef.current = next
    }
  }

  const handleDeleteFile = (filePath: string) => {
    confirm({
      title: '删除文件',
      description: `确定删除 "${filePath}" 吗？此操作不可撤销。`,
      confirmText: '删除',
      variant: 'destructive',
      onConfirm: () => {
        deleteMutation.mutate(filePath, {
          onSuccess: () => {
            if (activeFilePath === filePath) {
              const dir = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : ''
              const sibling = files.find((f) => {
                if (f.file_path === filePath) return false
                if (!dir) return !f.file_path.includes('/')
                return f.file_path.startsWith(dir + '/') && !f.file_path.substring(dir.length + 1).includes('/')
              })
              const fallback = files.find((f) => f.file_path === 'main.tex' && f.file_path !== filePath)
              const next = sibling?.file_path ?? fallback?.file_path ?? null
              selectAfterDelete(next)
            }
          },
        })
      },
    })
  }

  const handleDeleteFolder = (folderPath: string) => {
    confirm({
      title: '删除文件夹',
      description: `确定删除文件夹 "${folderPath}" 吗？该文件夹下所有文件及子文件夹将被永久删除。`,
      confirmText: '删除',
      variant: 'destructive',
      onConfirm: () => {
        deleteFolderMutation.mutate(folderPath, {
          onSuccess: () => {
            if (activeFilePath?.startsWith(folderPath + '/') || activeFilePath === folderPath) {
              const fallback = files.find((f) => f.file_path === 'main.tex' && !f.file_path.startsWith(folderPath + '/'))
              const next = fallback?.file_path ?? null
              selectAfterDelete(next)
            }
          },
        })
      },
    })
  }

  const handleUploadClick = () => uploadInputRef.current?.click()
  const handleUploadChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) void importSources(filesFromInput(e.target.files))
    e.target.value = ''
  }

  const [isDragOver, setIsDragOver] = useState(false)
  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault(); setIsDragOver(true)
  }
  const handleDragLeave = () => setIsDragOver(false)
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    void collectDroppedFiles(e.dataTransfer).then(importSources)
  }

  const zoomIn = () => setDisplayScale((p) => Math.min(p + ZOOM_STEP, ZOOM_MAX))
  const zoomOut = () => setDisplayScale((p) => Math.max(p - ZOOM_STEP, ZOOM_MIN))
  const resetZoom = () => {
    if (previewContainerRef.current) {
      setDisplayScale((previewContainerRef.current.clientWidth - 100) / 600)
    }
  }
  // 还没有生成预览时，缩放/适应宽度/定位这些只对 PDF 生效的按钮必须显式禁用；
  // 灰掉的按钮自己说不清原因，所以补中文 title。
  const noPreviewHint = '编译生成 PDF 后可用'
  const hasPdfPreview = Boolean(pdfFileSource)

  const compilerLabel = COMPILER_OPTIONS.find((c) => c.value === compiler)?.label ?? compiler
  const compilerSupported = compiler === 'pdflatex' || compiler === 'xelatex'
  const resourceList = Object.values(browserResources)
  const loadedResourceCount = resourceList.filter((resource) => resource.state === 'loaded' || resource.state === 'cacheWarning').length
  const cachedResourceCount = resourceList.filter((resource) => resource.state === 'loaded' && resource.cached).length

  // 只有 5xx/网络/完整性失败才算资源故障；辅助文件 404 与 TeX 探测是正常流程（HELE-63）。
  const hasMissingResource = resourceList.some(
    (resource) => resource.state === 'failed' && !isLatexAuxiliaryFile(resource.name),
  )
  const compileFailureKind = classifyCompileFailure(compileError, compileLogs, hasMissingResource)
  const showCompileFailureBadge = Boolean(compileError) && !isCompiling && !previewVisible

  const compileToolbar = (
    <>
      <Select value={compiler} onValueChange={(value) => {
        if (value === LATEX_SETUP_ITEM) {
          setIsLatexSetupOpen(true)
          return
        }
        setCompiler(value)
        if (compileRoot) saveCompileRoot(projectId, { path: compileRoot, compiler: value })
      }}>
        <SelectTrigger
          aria-label="选择 LaTeX 编译器"
          className={cn(
            'h-7 w-[112px] border-transparent bg-transparent px-2 text-xs text-muted-foreground hover:border-border hover:bg-muted/60 focus-visible:border-ring',
          )}
        >
          <SelectValue>{compilerLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">
          {COMPILER_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={!option.supported}>
              <span className="flex items-center gap-2">
                {option.label}
                {!option.supported && <span className="text-xs text-muted-foreground">暂不可用</span>}
              </span>
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value={LATEX_SETUP_ITEM}>初始化浏览器 LaTeX 环境</SelectItem>
        </SelectContent>
      </Select>
      {compileRoot && compileRoot !== 'main.tex' && files.some((file) => file.file_path === compileRoot) && (
        <span
          className="hidden max-w-[140px] truncate text-[10px] text-muted-foreground sm:inline"
          title={`当前编译入口：${compileRoot}`}
        >
          入口 {compileRoot}
        </span>
      )}
      {isWide ? (
        // 宽屏才有位置放文字；再多两个字就会把文件名挤成 0 宽（1280px 下编辑器面板只有 ~486px）。
        <Button
          variant="ghost"
          size="sm"
          title="从实验数据生成 booktabs 表格与分析草稿"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setIsExperimentOpen(true)}
          disabled={!isEditable}
        >
          <Table2 size={13} />
          <span>实验表格</span>
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="实验数据表格与分析"
          title="从实验数据生成 booktabs 表格与分析草稿"
          className="rounded-md text-muted-foreground hover:text-foreground"
          onClick={() => setIsExperimentOpen(true)}
          disabled={!isEditable}
        >
          <Table2 size={14} />
        </Button>
      )}
      {isDesktop() && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="导出项目"
          title="导出项目为 ZIP"
          className="rounded-md text-muted-foreground hover:text-foreground"
          onClick={() => void handleExportProject()}
          disabled={isExportingProject}
        >
          {isExportingProject ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
        </Button>
      )}
      {isDesktop() && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="本地目录同步"
          title="本地目录同步"
          className="rounded-md text-muted-foreground hover:text-foreground"
          onClick={() => setIsFolderSyncOpen(true)}
        >
          <FolderSync size={14} />
        </Button>
      )}
      {!isGuest && (isWide ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => void openVersionHistory()}
        >
          <History size={13} />
          <span>{t('versions.title')}</span>
        </Button>
      ) : (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('versions.title')}
                className="rounded-md text-muted-foreground hover:text-foreground"
                onClick={() => void openVersionHistory()}
              >
                <History size={14} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('versions.title')}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ))}
      <Button
        variant="default"
        size="sm"
        data-testid="compile-button"
        aria-label={isCompiling ? '编译中' : '编译'}
        title={compilerSupported ? '编译当前项目' : '浏览器暂不支持 LuaLaTeX，请切换到 pdfLaTeX 或 XeLaTeX'}
        className="h-8 gap-1.5 px-2.5 text-xs"
        onClick={() => void handleCompile()}
        disabled={isCompiling || !compilerSupported}
      >
        {isCompiling ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} className="fill-current" />}
        <span>{isCompiling ? '编译中' : '编译'}</span>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        data-testid="locate-in-pdf"
        aria-label="在 PDF 中定位当前行"
        title={hasPdfPreview ? '在 PDF 中定位当前行（Ctrl+Alt+J）' : noPreviewHint}
        className="rounded-md text-muted-foreground hover:text-foreground"
        onClick={() => void handleLocateInPdf()}
        disabled={isSynctexBusy || !hasPdfPreview}
      >
        {isSynctexBusy ? <Loader2 size={14} className="animate-spin" /> : <Crosshair size={14} />}
      </Button>
      {isBrowserCompiling && (
        <Button
          variant="ghost"
          size="sm"
          data-testid="cancel-browser-compile"
          aria-label="取消浏览器编译"
          title="停止浏览器引擎并取消编译任务"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-destructive"
          onClick={() => void cancelProjectCompile(projectId)}
        >
          <Square size={12} className="fill-current" />
          <span className="hidden sm:inline">取消</span>
        </Button>
      )}
    </>
  )

  // 手机端顶栏只放「编译」一个主操作；编译器、排版组件等低频项进 ⋯ 面板。
  // 编译中主操作切换为「取消」：切到任何面板、离开再回来都能停掉浏览器编译。
  const mobileChrome = isMobile ? (
    <>
      <WorkspaceTopBarAction>
        {isBrowserCompiling ? (
          <Button
            variant="outline"
            data-topbar-control
            data-testid="cancel-browser-compile"
            aria-label="取消浏览器编译"
            title="停止浏览器引擎并取消编译任务"
            className="h-[44px] gap-1 rounded-lg px-2.5 text-xs"
            onClick={() => void cancelProjectCompile(projectId)}
          >
            <Square size={13} className="fill-current" />
            <span>取消</span>
          </Button>
        ) : (
          <Button
            variant="default"
            data-topbar-control
            data-testid="compile-button"
            aria-label={isCompiling ? '编译中' : '编译'}
            title={compilerSupported ? '编译当前项目' : '浏览器暂不支持 LuaLaTeX，请切换到 pdfLaTeX 或 XeLaTeX'}
            className="relative h-[44px] gap-1 rounded-lg px-2.5 text-xs"
            onClick={() => void handleCompile()}
            disabled={isCompiling || !compilerSupported}
          >
            {isCompiling ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} className="fill-current" />}
            <span>{isCompiling ? '编译中' : '编译'}</span>
          </Button>
        )}
      </WorkspaceTopBarAction>
      <WorkspaceTopBarMenu>
        <p className="px-3 pb-1 pt-2 text-[11px] font-semibold text-muted-foreground">编译器</p>
        {COMPILER_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            disabled={!option.supported}
            aria-pressed={compiler === option.value}
            onClick={() => {
              setCompiler(option.value)
              closeOverflow()
            }}
            className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm disabled:opacity-40"
          >
            <span className="flex-1 text-left">{option.label}</span>
            {!option.supported && <span className="text-xs text-muted-foreground">暂不可用</span>}
            {compiler === option.value && <Check className="size-4 text-primary" />}
          </button>
        ))}
        <div className="my-1 h-px bg-border/50" />
        <button
          type="button"
          onClick={() => {
            closeOverflow()
            void handleLocateInPdf()
          }}
          className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
        >
          <Crosshair className="size-4 shrink-0" />
          <span className="flex-1 text-left">在 PDF 中定位当前行</span>
        </button>
        <button
          type="button"
          onClick={() => {
            closeOverflow()
            setIsLatexSetupOpen(true)
          }}
          className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
        >
          <HardDrive className="size-4 shrink-0" />
          <span className="flex-1 text-left">准备排版组件</span>
        </button>
        <button
          type="button"
          onClick={() => {
            closeOverflow()
            setIsExperimentOpen(true)
          }}
          disabled={!isEditable}
          className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground disabled:opacity-40"
        >
          <Table2 className="size-4 shrink-0" />
          <span className="flex-1 text-left">实验数据表格与分析</span>
        </button>
        {isDesktop() && (
          <button
            type="button"
            onClick={() => {
              closeOverflow()
              void handleExportProject()
            }}
            disabled={isExportingProject}
            className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
          >
            <Download className="size-4 shrink-0" />
            <span className="flex-1 text-left">导出项目</span>
          </button>
        )}
        {isDesktop() && (
          <button
            type="button"
            onClick={() => {
              closeOverflow()
              setIsFolderSyncOpen(true)
            }}
            className="flex h-[52px] items-center gap-3 rounded-xl px-3 text-sm text-muted-foreground"
          >
            <FolderSync className="size-4 shrink-0" />
            <span className="flex-1 text-left">本地目录同步</span>
          </button>
        )}
      </WorkspaceTopBarMenu>
    </>
  ) : null

  const chooseManuscript = () => {
    void refetchFiles()
    if (isMobile) setMobileView('files')
    else openTool('files')
  }
  const sidebarBody = (isMobile ? mobileView : split.left) === 'files' ? (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden relative"
      data-file-drop-target="writing"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="absolute inset-0 z-10 bg-accent/10 border-2 border-dashed border-accent/40 rounded-lg flex items-center justify-center pointer-events-none">
          <p className="text-xs text-accent-foreground/70 font-medium">拖放文件、文件夹或 ZIP 工程到此处导入</p>
        </div>
      )}
      <div className="min-h-[44px] px-2 border-b border-border/40 flex items-center justify-between flex-none bg-card/50">
        <h3 aria-label="文件" className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">项目文件</h3>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-xs" className="size-[44px] rounded-md" title="新建文件" onClick={() => fileTreeRef.current?.createLeaf()}><Plus size={14} /></Button>
          <Button variant="ghost" size="icon-xs" className="size-[44px] rounded-md" title="新建文件夹" onClick={() => fileTreeRef.current?.createInternal()}><FolderPlus size={14} /></Button>
          <Button variant="ghost" size="icon-xs" className="size-[44px] rounded-md" aria-label="上传文件或导入 ZIP 工程" title="上传文件或导入 ZIP 工程" onClick={handleUploadClick}><Upload size={14} /></Button>
          <FileInput ref={uploadInputRef} multiple aria-label="上传文件或导入 ZIP 工程" onChange={handleUploadChange} />
        </div>
      </div>
      {filesError ? (
        <div role="alert" className="m-3 space-y-2 rounded-xl border border-destructive/20 bg-destructive/5 p-3 text-xs">
          <p className="font-medium text-destructive">文件列表加载失败</p>
          <p className="break-words text-muted-foreground">{filesError.message}</p>
          <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => void refetchFiles()}>
            重试
          </Button>
        </div>
      ) : (
        <WritingFileTree
          ref={fileTreeRef}
          files={files}
          isLoading={filesPending}
          activeFilePath={activeFilePath}
          onSelect={path => {
            handleSelectFile(path)
            // 手选后刷新不再重放之前的检查页跳转。
            if (isGuest && search.file) {
              void navigate({ to: '/project/$projectId/writing', params: { projectId }, search: {}, replace: true, resetScroll: false })
            }
          }}
          onDeleteFile={handleDeleteFile}
          onDeleteFolder={handleDeleteFolder}
          onCreateFile={handleTreeCreateFile}
          onRenameFile={handleTreeRenameFile}
          onRenameFolder={handleTreeRenameFolder}
          onMoveFile={handleTreeMoveFile}
          onExternalDrop={(fileList) => void importSources(filesFromInput(fileList))}
        />
      )}
    </div>
  ) : (
    <div className="flex h-full min-h-0 flex-col">
      <AdoptedResearchSummary projectId={projectId} />
      <div className="min-h-0 flex-1"><AiPanel projectId={projectId} draft={{ value: question, onChange: setQuestion }} /></div>
    </div>
  )

  return (
    <div className="relative flex h-full w-full bg-background overflow-hidden select-none font-sans">
      {mobileChrome}
      {!isMobile && (
        <nav aria-label="撰写工具" className="flex w-[68px] shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border/40 bg-muted/20 py-2">
          <TabButton testId="writing-tab-files" label="文件" icon={<Files size={18} />} active={split.left === 'files'} onClick={() => split.toggle('files')} />
          <TabButton testId="writing-tab-ai" label="AI 助手" icon={<Sparkles size={18} />} active={split.left === 'ai'} onClick={() => split.toggle('ai')} />
          <TabButton testId="writing-tab-comments" label="批注" icon={<MessageSquare size={18} />} active={split.right === 'comments'} onClick={() => split.toggle('comments')} badge={writingSuggestion.pendingCount} />
          <TabButton testId="writing-tab-preview" label="预览" icon={<Eye size={18} />} active={previewVisible} onClick={() => split.toggle('preview')}
            status={compileError && !isCompiling ? (pendingBrowserResult ? '上传失败' : '编译失败') : isCompiling ? '编译中' : null} />
          {(split.left || split.pinned) && (
            <TabButton testId="writing-pin" label={split.pinned ? '取消固定' : '固定左栏'} icon={split.pinned ? <PinOff size={16} /> : <Pin size={16} />} active={!!split.pinned} onClick={split.togglePin} />
          )}
        </nav>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {failedSave && (
          <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-2 bg-destructive/5 px-3 text-xs text-destructive">
            <span className="min-w-0 flex-1 basis-48 break-words py-1">
              {conflict && !activeConflict && `「${conflict.filePath}」`}
              {conflict ? conflict.error.message : <>保存失败，请保留此页，检查{isGuest ? '浏览器存储空间' : '网络连接'}后重试。</>}
            </span>
            <div className="flex items-center gap-2">
              {activeConflict && (
                <Button variant="ghost" className="min-h-[44px]" onClick={() => {
                  try {
                    downloadLocalBlob(new Blob([autoSave.getContent()], { type: 'text/plain;charset=utf-8' }), `草稿-${activeConflict.filePath.split('/').pop()}`)
                  } catch {
                    toast.error('未能下载草稿，请保留此页并复制正文。')
                  }
                }}>下载草稿</Button>
              )}
              <Button variant="ghost" className="min-h-[44px]" disabled={saveMutation.isPending && failedSave.filePath === activeFilePath} onClick={() => {
                if (failedSave.filePath !== activeFilePath) handleSelectFile(failedSave.filePath)
                else autoSave.retryFailedSave(failedSave)
              }}>{failedSave.filePath !== activeFilePath ? '回到原稿' : '重试保存'}</Button>
            </div>
          </div>
        )}
        <div className="flex-1 min-h-0" ref={split.container}>
        <Resizable.Group
          orientation="horizontal"
          id={isMobile ? 'writing-layout-mobile' : 'writing-layout-v9'}
          groupRef={split.group}
          defaultLayout={isMobile ? undefined : split.layout}
          onLayoutChanged={split.remember}
        >
          {!isMobile && split.left && (
            <>
              <Resizable.Panel id="sidebar" minSize={split.leftMin ?? undefined}>
                <aside className="h-full bg-card flex flex-col overflow-hidden">
                  {sidebarBody}
                </aside>
              </Resizable.Panel>
              <ResizeHandle onStart={split.beginResize} />
            </>
          )}

          {/* Editor Panel */}
          {isMobile && (mobileView === 'files' || mobileView === 'ai') && (
            <Resizable.Panel id="sidebar-pane" defaultSize={100} minSize={25}>
              <aside className="h-full bg-card flex flex-col overflow-hidden">{sidebarBody}</aside>
            </Resizable.Panel>
          )}

          {(!isMobile || mobileView === 'editor') && (
          <Resizable.Panel id="editor" minSize={isMobile ? 0 : 400}>
            <section className="h-full flex flex-col min-w-0 bg-background relative select-text border-r">
              <div className="flex min-h-[44px] flex-none flex-wrap items-center justify-between gap-x-2 border-b border-border/40 bg-muted/10 px-2">
                <div className="flex min-w-0 flex-auto items-center gap-2">
                  <span className="min-w-0 max-w-[200px] truncate text-xs font-medium" title={activeFilePath ?? undefined}>
                    {filesPending && !activeFilePath ? '加载中…' : activeFilePath || '无文件'}
                  </span>
                  {isEditable && !contentError && !isContentLoading && !saveMutation.isError && !activeConflict && (
                    <SavingStatus isSaving={saveMutation.isPending} dirty={!!fileContent && editorContent !== fileContent.content} saved={saveMutation.isSuccess && saveMutation.variables?.filePath === activeFilePath} />
                  )}
                  {isEditable && !contentError && (
                    <Button variant="ghost" size="sm" className="min-h-[44px] gap-1 px-2 text-xs" aria-pressed={reading} onClick={() => {
                      setReading(!reading)
                      editorRef.current?.focus()
                    }}>
                      {reading ? <PenLine size={14} /> : <BookOpen size={14} />}
                      {reading ? '编辑' : '阅读'}
                    </Button>
                  )}
                </div>
                {!isMobile && (
                  <div className="flex max-w-full flex-wrap items-center gap-1 [@media(pointer:coarse)]:[&_button]:min-h-[44px] [@media(pointer:coarse)]:[&_button]:min-w-11">
                    {compileToolbar}
                  </div>
                )}
              </div>
              {completionSnapshot.error && !dismissedCompletionNotice ? (
                <div role="status" className="flex flex-none items-center gap-2 border-b border-border/40 bg-warning/10 px-3 py-1.5 text-[11px] text-warning">
                  <span className="min-w-0 flex-1">文献和标签还没读进来，引用补全暂时不可用。</span>
                  <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-[11px]" onClick={() => void completionSnapshot.refetch()}>
                    重试
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="关闭提示" onClick={() => setDismissedCompletionNotice(true)}>
                    <X className="size-3.5" />
                  </Button>
                </div>
              ) : null}
              <div className="flex-1 relative overflow-hidden">
                {!activeFilePath && filesPending ? (
                  <LoadingSpinner text="正在加载文件…" className="h-full" />
                ) : !activeFilePath && isMobile && filesError ? (
                  <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm">
                    <p className="font-medium text-destructive">文件列表加载失败：{filesError.message}</p>
                    <Button type="button" size="sm" variant="outline" onClick={() => void refetchFiles()}>
                      重试
                    </Button>
                  </div>
                ) : !activeFilePath && !filesError && files.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                    <p className="text-sm text-muted-foreground">还没有文件</p>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          if (fileTreeRef.current) fileTreeRef.current.createLeaf()
                          else {
                            pendingCreateRef.current = true
                            if (isMobile) setMobileView('files')
                            else openTool('files')
                          }
                        }}
                      >
                        新建文件
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (isMobile) setMobileView('files')
                          else openTool('files')
                        }}
                      >
                        打开文件列表
                      </Button>
                    </div>
                  </div>
                ) : !activeFilePath && place === null ? (
                  <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-sm">
                    无法核对上次的原稿和位置。请从文件列表选择要继续写的文件。
                    <Button variant="outline" className="min-h-[44px]" onClick={chooseManuscript}>打开文件列表</Button>
                  </div>
                ) : !activeFilePath ? (
                  <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                    选择一个文件开始编辑
                  </div>
                ) : (textPath && isContentLoading && !activeConflict) ? (
                  <LoadingSpinner text="正在获取文件内容" className="h-full" />
                ) : textPath && contentError && !fileContent && !activeConflict ? (
                  <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-3 text-sm">
                    无法读取正文，请重试。
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void refetchFileContent()}>重新读取</Button>
                    {isGuest && <Button variant="outline" className="min-h-[44px]" onClick={chooseManuscript}>打开文件列表</Button>}
                  </div>
                ) : isEditable ? (
                  <Editor
                    key={session.props.path ?? activeFilePath}
                    {...session.props}
                    height="100%" language={getLanguageByExt(activeFilePath)} theme={editorDark ? 'vs-dark' : 'vs'}
                    value={editorContent} onChange={handleEditorChange}
                    onMount={(editor, api) => {
                      if (isGuest && activeFilePathRef.current !== activeFilePath) return
                      editorRef.current = editor
                      session.attach(editor)
                      if (isGuest && fileContent?.guestSource && !activeConflict) {
                        const offset = resumeOffset.current
                        resumeOffset.current = null
                        const model = editor.getModel()
                        if (model && offset !== null && !search.file && model.getValue() === fileContent.content) {
                          const point = model.getPositionAt(offset)
                          // Measure the visible pane now: Monaco was created behind its loader.
                          editor.layout()
                          editor.setPosition(point)
                          if (!focusMoved.current) editor.focus()
                          editor.revealPositionInCenter(point, api.editor.ScrollType.Immediate)
                        }
                        trackGuestPlace(editor, fileContent.guestSource, selectedPath.current === activeFilePath)
                        selectedPath.current = null
                      }
                      decorationsRef.current = editor.createDecorationsCollection([])
                      // 手机端切页签会重挂编辑器；通知装饰 effect 重新落锚点。
                      setEditorMountVersion((version) => version + 1)
                      const position = editor.getPosition()
                      if (position) cursorOffsetRef.current = editor.getModel()?.getOffsetAt(position) ?? 0
                      const subscription = editor.onDidChangeCursorPosition((event) => {
                        const model = editor.getModel()
                        const offset = model?.getOffsetAt(event.position) ?? 0
                        cursorOffsetRef.current = offset
                        notifyCursorMoveRef.current()
                        const hit = hitAtOffsetRef.current(offset)
                        if (hit) setActiveProposalId(hit)
                      })
                      // 点击行内批注/行旁气泡：聚焦对应批注卡并展开批注栏。
                      const mouseSubscription = editor.onMouseDown((event) => {
                        const position = event.target.position
                        const model = editor.getModel()
                        if (!position || !model) return
                        const hit = hitAtOffsetRef.current(model.getOffsetAt(position))
                        if (!hit) return
                        setActiveProposalId(hit)
                        if (window.innerWidth >= 1280) openCommentsRef.current()
                        else openPopoverRef.current(hit, { x: event.event.posx, y: event.event.posy + 12 })
                      })
                      // 选中文字即浮出改写工具条；滚动时跟着选区走。
                      const selectionSubscription = editor.onDidChangeCursorSelection(() => {
                        updateSelectionAnchorRef.current(editor)
                      })
                      const scrollSubscription = editor.onDidScrollChange(() => {
                        updateSelectionAnchorRef.current(editor)
                      })
                      editor.onDidDispose(() => {
                        subscription.dispose()
                        mouseSubscription.dispose()
                        selectionSubscription.dispose()
                        scrollSubscription.dispose()
                        decorationsRef.current = null
                        setSelectionAnchor(null)
                        if (editorRef.current === editor) editorRef.current = null
                      })
                      // 编译报错行内标记与跳行复用同一 Monaco 实例，不另建 editor ref。
                      latexEditor.onMount(editor)
                    }}
                    options={{ ariaLabel: '论文正文编辑器', readOnly: reading, lineNumbersMinChars: isMobile ? 2 : 3, lineDecorationsWidth: isMobile ? 4 : 8, minimap: { enabled: false }, fontSize: 14, lineHeight: 1.6, padding: { top: 20 }, wordWrap: 'on', automaticLayout: true, folding: true, lineNumbers: 'on', glyphMargin: true, scrollbar: { vertical: 'visible', useShadows: false } }}
                  />
                ) : (
                  <BinaryFilePlaceholder path={activeFilePath} projectId={projectId} />
                )}
                {isEditable && !isMobile && !reading && selectionAnchor && (
                  <SelectionRewriteToolbar
                    variant="floating"
                    position={selectionAnchor}
                    busy={writingSuggestion.checking}
                    guest={isGuest}
                    onClose={() => setSelectionAnchor(null)}
                    onRewrite={handleRewriteSelection}
                  />
                )}
              </div>

              {isMobile && isGuest ? (
                <Link
                  to="/auth"
                  className="flex min-h-[44px] flex-none items-center justify-center gap-1.5 border-t border-border/40 bg-muted/10 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <Sparkles size={14} />
                  登录后可用 AI 批注
                </Link>
              ) : isMobile && !activeFilePath ? null : (
              <div className={cn(
                'flex flex-none items-center border-t border-border/40 bg-muted/10',
                isMobile ? 'min-h-[44px] flex-wrap gap-1.5 px-2' : 'min-h-[44px] flex-wrap gap-x-2 gap-y-1 px-2 py-1',
              )}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-[44px] gap-1.5 px-2 text-[11px]"
                  title={isGuest ? '登录后可用 AI 批注' : undefined}
                  disabled={reading || !isEditable || isGuest || writingSuggestion.checking}
                  onClick={() => {
                    if (!isMobile) openComments()
                    void writingSuggestion.checkNow()
                  }}
                >
                  {writingSuggestion.checking ? <Loader2 size={14} className="animate-spin" /> : <MessageSquare size={14} />}
                  {writingSuggestion.checking ? '正在批注…' : '批注本段'}
                </Button>
                {/* 游客态下「批注本段」「自动批注」都是灰的，灰按钮自己说不清原因，这里给一句可点的说明。 */}
                {isGuest && (
                  <Link
                    to="/auth"
                    className="whitespace-nowrap text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    登录后可用 AI 批注
                  </Link>
                )}
                {isMobile && !isGuest && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-11 min-h-[44px] gap-1 px-2 text-[11px]"
                    onClick={() => void openVersionHistory()}
                  >
                    <History size={14} />
                    {t('versions.title')}
                  </Button>
                )}
                {isMobile && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-[44px] gap-1 px-2 text-[11px]"
                    title={isGuest ? '登录后可用 AI 批注' : undefined}
                    disabled={reading || !isEditable || isGuest || writingSuggestion.checking}
                    onClick={() => setRewriteSheetOpen(true)}
                  >
                    <Wand2 size={13} />
                    改写这段
                  </Button>
                )}
                <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className={cn('ml-auto flex items-center gap-1.5 text-[11px] text-muted-foreground', isMobile ? 'h-8' : 'min-h-[44px] sm:min-h-9')}>
                      <label htmlFor="writing-auto-comment" className="cursor-pointer">自动批注</label>
                      <Switch
                        id="writing-auto-comment"
                        checked={writingSuggestion.autoCheck}
                        onCheckedChange={writingSuggestion.setAutoCheck}
                        disabled={!isEditable || isGuest}
                        aria-label="自动批注"
                      />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{isGuest ? '登录后可用 AI 批注' : '写完段落后自动生成批注'}</TooltipContent>
                </Tooltip>
                </TooltipProvider>
                <span className="sr-only" aria-live="polite">{ariaAnnouncement}</span>
              </div>
              )}
            </section>
          </Resizable.Panel>
          )}

          {!isMobile && split.right && <ResizeHandle onStart={split.beginResize} />}

          {/* Preview Panel */}
          {isMobile && rewriteSheetOpen && (
            <SelectionRewriteToolbar
              variant="sheet"
              busy={writingSuggestion.checking}
              guest={isGuest}
              onClose={() => setRewriteSheetOpen(false)}
              onRewrite={handleRewriteSelection}
            />
          )}

          {(isMobile ? mobileView === 'comments' : split.right === 'comments') && (
            <Resizable.Panel id="comments" minSize={isMobile ? 0 : split.rightMin ?? undefined}>
              <aside className="h-full border-border/40">{commentsRail(isMobile ? undefined : () => split.toggle('comments'))}</aside>
            </Resizable.Panel>
          )}

          {previewVisible && (
          <Resizable.Panel id="preview" minSize={isMobile ? 0 : split.rightMin ?? undefined}>
            <aside className="h-full border-l border-border/40 bg-muted/20 flex flex-col relative min-w-0">
              <div className="min-h-[44px] border-b border-border/40 flex-none flex flex-wrap items-center justify-between px-2 bg-card/50">
                <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest">预览</span>
                <div className="flex items-center gap-1">
                  <DropdownMenu
                    open={isCompileHistoryOpen}
                    onOpenChange={(open) => {
                      setIsCompileHistoryOpen(open)
                      if (open) void loadCompileHistory()
                    }}
                  >
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" className="size-[44px] rounded-md text-muted-foreground lg:size-8 [@media(pointer:coarse)]:size-[44px]" aria-label="编译历史" title="编译历史">
                        <History size={14} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-80 max-h-96">
                      <DropdownMenuLabel className="flex items-center justify-between">
                        <span>编译历史</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="刷新编译历史"
                          onClick={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            void loadCompileHistory()
                          }}
                        >
                          <RefreshCw size={12} className={isCompileHistoryLoading ? 'animate-spin' : ''} />
                        </Button>
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      {isCompileHistoryLoading ? (
                        <DropdownMenuItem disabled>正在加载编译历史…</DropdownMenuItem>
                      ) : compileHistoryError ? (
                        <DropdownMenuItem disabled className="whitespace-normal text-destructive">加载失败：{compileHistoryError}</DropdownMenuItem>
                      ) : compileHistory.length === 0 ? (
                        <DropdownMenuItem disabled className="whitespace-normal">
                          {isGuest ? '游客模式的编译记录不会保存，登录后可查看历史编译' : '暂无编译记录'}
                        </DropdownMenuItem>
                      ) : compileHistory.map((item) => (
                        <DropdownMenuItem
                          key={item.job_id}
                          disabled={item.status !== 'success' || !item.build_id}
                          onSelect={() => handleSelectCompileHistory(item)}
                          className="flex-col items-start gap-0.5 py-2"
                        >
                          <span className="flex w-full items-center justify-between gap-3">
                            <span className="truncate font-medium">{item.root_file} · {item.compiler}</span>
                            <span className={item.status === 'success' ? 'shrink-0 text-success' : 'shrink-0 text-muted-foreground'}>
                              {item.status === 'success' ? '成功' : item.status === 'running' || item.status === 'pending' ? '进行中' : item.status === 'cancelled' ? '已取消' : '失败'}
                            </span>
                          </span>
                          <span className="text-[10px] text-muted-foreground">{formatDateTime(item.created_at)}</span>
                          {item.error && <span className="line-clamp-2 whitespace-normal text-[10px] text-destructive">{item.error}</span>}
                        </DropdownMenuItem>
                      ))}
                      {compileHistoryTotal > compileHistory.length && (
                        <DropdownMenuItem onSelect={(event) => { event.preventDefault(); void loadCompileHistory(compileHistory.length + 20) }}>
                          加载更多（共 {compileHistoryTotal} 条）
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button variant="ghost" className="size-[44px] rounded-md text-muted-foreground lg:size-8 [@media(pointer:coarse)]:size-[44px]" aria-label="缩小预览" title={hasPdfPreview ? '缩小预览' : noPreviewHint} disabled={!hasPdfPreview} onClick={zoomOut}><ZoomOut size={14} /></Button>
                  <span className="text-[10px] font-bold text-muted-foreground w-10 text-center">{hasPdfPreview ? `${Math.round(displayScale * 100)}%` : '—'}</span>
                  <Button variant="ghost" className="size-[44px] rounded-md text-muted-foreground lg:size-8 [@media(pointer:coarse)]:size-[44px]" aria-label="放大预览" title={hasPdfPreview ? '放大预览' : noPreviewHint} disabled={!hasPdfPreview} onClick={zoomIn}><ZoomIn size={14} /></Button>
                  <div className="w-px h-3 bg-border mx-1" />
                  <Button variant="ghost" className="size-[44px] rounded-md text-muted-foreground lg:size-8 [@media(pointer:coarse)]:size-[44px]" aria-label="适应宽度" title={hasPdfPreview ? '适应宽度' : noPreviewHint} disabled={!hasPdfPreview} onClick={resetZoom}><Maximize size={14} /></Button>
                  {(pdfBuildId || (isGuest && pdfFileSource instanceof Blob)) && (
                    <Button variant="ghost" className="size-[44px] rounded-md text-muted-foreground lg:size-8 [@media(pointer:coarse)]:size-[44px]" aria-label="下载 PDF" title="下载 PDF" onClick={handleDownloadPdf} disabled={isDownloadingPdf}>
                      {isDownloadingPdf ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    </Button>
                  )}
                </div>
              </div>

              <div ref={previewContainerRef} className="flex-1 select-text overflow-auto p-3 bg-muted/30 scrollbar-thin scrollbar-thumb-muted-foreground/20">
                {synctexNotice && (
                <div className="sticky top-0 z-10 mb-5">
                  <div role="status" className="mx-auto flex max-w-2xl items-start gap-2 rounded-lg border border-warning/25 bg-background/95 p-3 text-sm shadow-sm backdrop-blur">
                    <AlertCircle size={16} className="mt-0.5 shrink-0 text-warning" />
                    <p className="flex-1 text-xs text-muted-foreground">{synctexNotice}</p>
                    <button
                      type="button"
                      className={cn('shrink-0 rounded text-muted-foreground transition-colors hover:text-foreground', isMobile ? 'min-h-[44px] px-2' : 'p-1')}
                      aria-label="关闭提示"
                      onClick={() => setSynctexNotice(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                )}
                {!compileError && compileIssues.length > 0 && (
                  <div className="mb-3">
                    <CompileWarningSummary issues={compileIssues} onSelectIssue={openFileAtLine} />
                  </div>
                )}
                {!compileError && compileState?.phase === 'success' && compileState.timings && (
                  <div className="mb-3">
                    <CompileTimingSummary timings={compileState.timings} isMobile={isMobile} />
                  </div>
                )}
                {(compileWarning || (!compilerSupported && !compileError) || (isCompiling && browserProgressMessage) || (compileError && pendingBrowserResult)) && (
                <div className="sticky top-0 z-10 mb-5 space-y-3">
                {compileWarning && (
                  <div role="status" className="mx-auto flex max-w-2xl items-start gap-2 rounded-lg border border-warning/25 bg-background/95 p-3 text-sm shadow-sm backdrop-blur">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" />
                    <p className="text-xs text-muted-foreground">{compileWarning}</p>
                  </div>
                )}
                {!compilerSupported && !compileError && (
                  <div role="status" className="mx-auto flex max-w-2xl items-start gap-2 rounded-lg border border-warning/25 bg-background/95 p-3 text-sm shadow-sm backdrop-blur">
                    <AlertCircle size={16} className="mt-0.5 shrink-0 text-warning" />
                    <div>
                      <p className="font-medium">此项目指定了 LuaLaTeX</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">浏览器当前支持 pdfLaTeX 与 XeLaTeX。可在工具栏切换编译器；若模板依赖 LuaLaTeX，请保留当前设置并使用兼容的编译环境。</p>
                    </div>
                  </div>
                )}
                {isCompiling && !showCompileProgress && browserProgressMessage && !compileError && (
                  <div role="status" aria-live="polite" className="mx-auto max-w-2xl rounded-lg border bg-background/95 p-3 shadow-sm backdrop-blur">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Loader2 size={15} className="shrink-0 animate-spin text-primary" />
                      <span>{browserProgressMessage}</span>
                    </div>
                    <EngineLicenseLinks license={browserThirdPartyLicense} />
                    {resourceList.length > 0 && (
                      <div className="mt-2 text-xs text-muted-foreground">
                        已加载 {loadedResourceCount} 项宏包/字体资源，其中 {cachedResourceCount} 项来自浏览器缓存。
                        <div className="mt-1 max-h-24 overflow-y-auto font-mono">
                          {resourceList.slice(-8).map((resource) => (
                            <div key={`${resource.kind}:${resource.name}`} className="break-words">
                              <div>{resource.state === 'loading' ? '加载中' : resource.state === 'loaded' ? (resource.cacheSource === 'browser' ? '本机缓存' : resource.cacheSource === 'shared' ? '共享缓存' : '已下载') : resource.state === 'missing' ? '缺失' : resource.state === 'cacheWarning' ? '缓存未保存' : `失败${resource.status ? `（HTTP ${resource.status}）` : ''}`} · {resource.name}</div>
                              {resource.error && (resource.state === 'missing' || resource.state === 'failed' || resource.state === 'cacheWarning' || resource.state === 'loading') && (
                                <pre className="mt-1 whitespace-pre-wrap font-mono text-[10px] text-destructive/80 select-text">{resource.error}</pre>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {compileError && pendingBrowserResult && (
                  <div role="alert" className="mx-auto max-w-2xl rounded-lg border border-destructive/20 bg-background/95 p-3 shadow-sm backdrop-blur">
                    <p className="text-sm font-medium text-destructive">PDF 已生成并可在下方预览，但尚未保存到云端。</p>
                    <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{compileError}</pre>
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid="retry-browser-upload"
                      className={cn('mt-3 gap-2', isMobile ? 'h-[44px]' : 'h-8')}
                      onClick={() => void retryBrowserUpload(projectId)}
                      disabled={isRetryingBrowserUpload}
                    >
                      {isRetryingBrowserUpload && <Loader2 size={13} className="animate-spin" />}
                      {isRetryingBrowserUpload ? '正在重试上传' : '重试上传 PDF'}
                    </Button>
                  </div>
                )}
                </div>
                )}
                {compileError && !pendingBrowserResult ? (
                  <CompileFailurePanel
                    projectId={projectId}
                    error={compileError}
                    logs={compileLogs}
                    issues={compileIssues}
                    rootFile={compileRootFile}
                    compiler={compileCompiler}
                    failureKind={compileFailureKind}
                    diagnosticStatus={diagnosticStatus}
                    diagnosticId={diagnosticId}
                    isMobile={isMobile}
                    isCompiling={isCompiling}
                    isGuest={isGuest}
                    onRetryCompile={() => void handleCompile()}
                    onReinitResources={() => setIsLatexSetupOpen(true)}
                    onSelectIssue={openFileAtLine}
                    onBeforeApply={() => autoSave.saveNow()}
                    onApplied={handleFixApplied}
                  />
                ) : showCompileProgress && compileState ? (
                  <CompileProgress
                    state={compileState}
                    hasPreviousPdf={Boolean(pdfFileSource)}
                    onCancel={() => void cancelProjectCompile(projectId)}
                  />
                ) : pdfFileSource ? (
                  <div className="flex flex-col items-center gap-6 origin-top transition-transform duration-75 ease-out motion-reduce:transition-none" style={{ transform: `scale(${displayScale / renderScale})` }}>
                    <Document
                      key={pdfReloadKey}
                      file={pdfFileSource ? toPdfFile(pdfFileSource) : null}
                      options={pdfDocumentOptions}
                      onLoadSuccess={({ numPages }) => setNumPages(numPages)}
                      loading={<LoadingSpinner text="正在渲染预览…" />}
                      error={
                        <PdfPreviewError
                          onRetryCompile={() => void handleCompile()}
                          onReload={() => setPdfReloadKey((key) => key + 1)}
                        />
                      }
                      className="flex flex-col gap-6"
                    >
                      {Array.from({ length: numPages }, (_, i) => {
                        const pageNumber = i + 1
                        const highlight = synctexHighlight?.page === pageNumber ? synctexHighlight : null
                        return (
                          <div
                            key={`p_${pageNumber}`}
                            ref={(node) => {
                              if (node) pageWrapperRefs.current.set(pageNumber, node)
                              else pageWrapperRefs.current.delete(pageNumber)
                            }}
                            className="relative shadow-2xl rounded-sm bg-white overflow-hidden"
                            onDoubleClick={(event) => void handlePdfDoubleClick(pageNumber, event)}
                          >
                            <Page
                              pageNumber={pageNumber} scale={renderScale} renderTextLayer renderAnnotationLayer loading={null}
                              onLoadSuccess={(page) => {
                                setPdfPageBoxes((current) => current[pageNumber]
                                  ? current
                                  : { ...current, [pageNumber]: { rotate: page.rotate, view: page.view } })
                              }}
                            />
                            {highlight && (
                              <div className="pointer-events-none absolute inset-0" data-testid="synctex-highlight">
                                {highlight.regions.map((region, index) => (
                                  <div
                                    key={index}
                                    className="absolute rounded-[2px] bg-primary/25 ring-1 ring-primary/60"
                                    style={regionToCssBox(region, renderScale)}
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </Document>
                  </div>
                ) : (
                  <EmptyPreview
                    onCompile={() => void handleCompile()}
                    disabled={isCompiling || !compilerSupported}
                  />
                )}
              </div>
            </aside>
          </Resizable.Panel>
          )}
        </Resizable.Group>
        </div>
        {isMobile && (
          <WritingPaneBar
            value={mobileView}
            onChange={(pane) => {
              setMobileView(pane)
            }}
            commentCount={writingSuggestion.pendingCount}
            compiling={isBrowserCompiling}
            compileFailed={showCompileFailureBadge}
          />
        )}
      </div>
      {popover && !isWide && popoverCurrent && createPortal(
        <div
          id="writing-comment-popover"
          ref={popoverRef}
          role="dialog"
          aria-modal="false"
          aria-label="写作批注"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key !== 'Tab') return
            const nodes = popoverRef.current?.querySelectorAll<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])')
            if (!nodes?.length) return
            const first = nodes[0]
            const last = nodes[nodes.length - 1]
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault(); last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault(); first.focus()
            }
          }}
          className="fixed z-50 w-[320px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-border/60 bg-card shadow-xl"
          style={{
            left: popoverLayout?.left ?? popover.x,
            top: popoverLayout?.top ?? popover.y,
            maxHeight: popoverLayout?.maxHeight,
            visibility: popoverLayout ? 'visible' : 'hidden',
          }}
        >
          <div className="flex items-center justify-between border-b border-border/40 px-3 py-2">
            <span className="text-[11px] text-muted-foreground">写作批注</span>
            <div className="flex items-center gap-2">
              {popoverProposals.length > 1 && (
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <button
                    type="button"
                    aria-label="上一条批注"
                    className="flex size-[44px] items-center justify-center rounded-md"
                    onClick={() => setPopover({ ...popover, proposalId: popoverProposals[(popoverIndex - 1 + popoverProposals.length) % popoverProposals.length].id })}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  {popoverIndex + 1}/{popoverProposals.length}
                  <button
                    type="button"
                    aria-label="下一条批注"
                    className="flex size-[44px] items-center justify-center rounded-md"
                    onClick={() => setPopover({ ...popover, proposalId: popoverProposals[(popoverIndex + 1) % popoverProposals.length].id })}
                  >
                    <ChevronRight size={14} />
                  </button>
                </span>
              )}
              <button type="button" aria-label="关闭写作批注" className="flex size-[44px] items-center justify-center rounded-md" onClick={closePopover}>
                <X size={16} />
              </button>
            </div>
          </div>
          <WritingCommentCard
            proposal={popoverCurrent}
            active={false}
            locatable={anchorOf(popoverCurrent).locatable}
            onActivate={() => {}}
            onApply={() => writingSuggestion.applyComment(popoverCurrent)}
            onReject={(reason, note) => writingSuggestion.rejectComment(popoverCurrent, reason, note)}
            onUndo={() => writingSuggestion.undoComment(popoverCurrent)}
            onRecheck={() => void writingSuggestion.checkNow()}
          />
        </div>,
        document.body,
      )}
      <LatexEnvironmentSetup open={isLatexSetupOpen} onOpenChange={setIsLatexSetupOpen} disabled={isCompiling} />
      {isExperimentOpen && (
        <Suspense fallback={null}>
          <ExperimentTableDialog
            open
            onOpenChange={setIsExperimentOpen}
            projectId={projectId}
            activeFilePath={activeFilePath}
            canInsert={Boolean(activeFilePath && isEditable)}
            onInsert={handleInsertExperiment}
            onBeforeGenerate={() => autoSave.saveNow()}
          />
        </Suspense>
      )}
      {isFolderSyncOpen && (
        <FolderSyncDialog
          open
          onOpenChange={setIsFolderSyncOpen}
          projectId={projectId}
          files={files}
          onApplied={() => {
            void refetchFiles()
            void refetchFileContent()
          }}
        />
      )}
      {!isGuest && isVersionHistoryOpen && (
        <VersionHistoryPanel
          projectId={projectId}
          open={isVersionHistoryOpen}
          saveFailed={versionSaveFailed}
          onRestored={(payload) => void handleRestored(payload)}
          onOpenChange={(next) => {
            setIsVersionHistoryOpen(next)
            // 关闭后把焦点还给编辑器；面板本身不持有编辑器实例。
            if (!next) window.requestAnimationFrame(() => editorRef.current?.focus())
          }}
        />
      )}
      <Dialog open={pendingImport !== null} onOpenChange={(open) => { if (!open && !isApplyingImport) void resolveImport('skip') }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>导入的模板与项目现有文件重名</DialogTitle>
            <DialogDescription>
              {pendingImport ? importConflictDescription(pendingImport.plan.conflicts) : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => void resolveImport('skip')} disabled={isApplyingImport}>
              跳过同名文件
            </Button>
            <Button onClick={() => void resolveImport('overwrite')} disabled={isApplyingImport}>
              {isApplyingImport ? '正在覆盖导入…' : '覆盖同名文件（推荐导入模板）'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={pendingEntry !== null} onOpenChange={(open) => { if (!open) setPendingEntry(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>检测到模板的编译入口</DialogTitle>
            <DialogDescription>
              {pendingEntry
                ? `模板入口是 ${pendingEntry.path}，项目里的 main.tex 仍是占位内容，直接编译只会得到示例页。是否把 ${pendingEntry.path} 设为编译入口，并切换为 ${COMPILER_OPTIONS.find((option) => option.value === pendingEntry.compiler)?.label ?? pendingEntry.compiler}？`
                : ''}
            </DialogDescription>
          </DialogHeader>
          {pendingEntry && pendingEntry.cleanup.length > 0 ? (
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="remove-skeleton"
                className="mt-0.5"
                checked={removeSkeleton}
                onCheckedChange={(checked) => setRemoveSkeleton(checked === true)}
              />
              <div className="grid gap-1">
                <Label htmlFor="remove-skeleton" className="text-body-sm font-medium">
                  删除原有的默认示例文件（{pendingEntry.cleanup.length} 个）
                </Label>
                <p className="break-words text-caption text-muted-foreground">
                  {pendingEntry.cleanup.slice(0, 4).join('、')}
                  {pendingEntry.cleanup.length > 4 ? ` 等 ${pendingEntry.cleanup.length} 个` : ''}
                  。这些文件仍是模板原文、没有被改动过；改动过的文件不会出现在这里。
                </p>
              </div>
            </div>
          ) : null}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setPendingEntry(null)}>暂不切换</Button>
            <Button onClick={() => void confirmCompileEntry()}>用它编译</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DeleteConfirmDialog />
    </div>
  )
}

// --- Sub-components ---

function ResizeHandle({ onStart }: { onStart: () => void }) {
  return (
    <Resizable.Separator onPointerDownCapture={onStart} onKeyDownCapture={onStart} className="w-1 focus-visible:bg-ring bg-transparent hover:bg-primary/20 active:bg-primary/40 transition-colors relative z-50">
      <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-px bg-border/40" />
    </Resizable.Separator>
  )
}

function TabButton({ icon, active, onClick, testId, label, badge, status }: {
  icon: React.ReactNode
  active: boolean
  onClick: () => void
  testId: string
  label: string
  badge?: number
  status?: string | null
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      aria-label={badge === undefined ? undefined : `${label} ${badge} 条待处理`}
      onClick={onClick}
      className={cn('relative flex min-h-14 w-[60px] shrink-0 flex-col items-center justify-center gap-1 rounded-lg py-1 transition-colors focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none',
        active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
    >
      {icon}
      <span className="text-xs font-medium">{label}</span>
      {!!badge && <span className="absolute right-1 top-0 rounded-full bg-primary px-1 text-[11px] text-primary-foreground">{badge}</span>}
      {status && <span role="status" className={cn('text-[11px]', status !== '编译中' && 'text-destructive')}>{status}</span>}
    </button>
  )
}

function BinaryFilePlaceholder({ path, projectId }: { path: string, projectId: string }) {
  const isImg = isImageFile(path)
  const isPdf = isPdfFile(path)
  const [imgUrl, setImgUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(isImg)

  // Use the API client to fetch the file with Auth headers
  useEffect(() => {
    if (!isImg) return
    let objectUrl: string | null = null

    async function loadPreview() {
      try {
        const url = LATEX.fileContent(projectId, path) + '?raw=true'
        const blob = await downloadBlob(url)
        objectUrl = URL.createObjectURL(blob)
        setImgUrl(objectUrl)
      } catch {
        toast.error('图片预览加载失败')
      } finally {
        setLoading(false)
      }
    }

    loadPreview()
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [path, projectId, isImg])

  const handleDownload = async () => {
    try {
      toast.info('正在准备下载...')
      const url = LATEX.fileContent(projectId, path) + '?raw=true'
      const blob = await downloadBlob(url)
      const blobUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = blobUrl
      a.download = path.split('/').pop() || 'file'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(blobUrl)
    } catch {
      toast.error('下载失败', { description: '无法获取文件内容，请检查网络或权限' })
    }
  }

  return (
    <div className="flex flex-col items-center justify-center h-full p-12 bg-muted/5 text-center">
      <div className="w-20 h-20 rounded-3xl bg-background shadow-sm border border-border/40 flex items-center justify-center mb-6">
        {isImg ? <Monitor className="h-8 w-8 text-primary/60" /> : <Files size={32} className="text-muted-foreground/40" />}
      </div>
      <h3 className="text-sm font-bold mb-1 truncate max-w-xs">{path.split('/').pop()}</h3>
      <p className="text-xs text-muted-foreground mb-8">
        {isImg ? '图像预览' : isPdf ? 'PDF 文档 (编译输出)' : '该文件格式不支持在编辑器中直接查看'}
      </p>

      {isImg ? (
        <div className="max-w-md bg-white p-2 rounded-xl shadow-2xl border border-border/20 animate-in fade-in zoom-in duration-500 min-h-[100px] flex items-center justify-center">
          {loading ? (
            <Loader2 className="animate-spin text-muted-foreground/20" size={24} />
          ) : imgUrl ? (
            <img src={imgUrl} alt={path} className="max-h-[60vh] rounded-lg object-contain" />
          ) : (
            <div className="text-[10px] text-muted-foreground p-8">预览加载失败</div>
          )}
        </div>
      ) : (
        <Button variant="outline" size="sm" className="px-5" onClick={handleDownload}>
          下载文件
        </Button>
      )}
    </div>
  )
}

function SavingStatus({ isSaving, dirty, saved }: { isSaving: boolean; dirty: boolean; saved: boolean }) {
  const isGuest = useSessionStore((session) => session.isGuest)
  if (isSaving) {
    return (
      <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        {isGuest ? <HardDrive size={12} /> : <CloudUpload size={12} />}
        <span>{isGuest ? '正在保存到本机…' : '正在保存…'}</span>
      </div>
    )
  }

  if (dirty) return <span className="shrink-0 text-xs text-muted-foreground">尚未保存</span>
  if (saved) {
    return (
      <div className="flex shrink-0 items-center gap-1 text-xs text-success">
        <Check size={12} />
        <span>{isGuest ? '已保存到本机' : '已保存'}</span>
      </div>
    )
  }

  return (
    <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      {isGuest ? <HardDrive size={12} /> : <Cloud size={12} />}
      <span>{isGuest ? '仅保存在本机' : '已同步'}</span>
    </div>
  )
}
