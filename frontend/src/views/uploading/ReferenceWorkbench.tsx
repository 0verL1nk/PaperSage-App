/**
 * 文献工作台：结构化文献库 + DOI/arXiv 导入 + .bib 同步 + 绑定 PDF 资料。
 *
 * 导入先向服务端要预览（dryRun），确认后落库；.bib 由服务端 sync 写回，
 * 前端不再解析或拼接 BibTeX。冲突一律由用户逐条选，前端只把选择原样回传，
 * 预览与执行带同一份 resolve，因此预览里看到的动作就是执行时发生的事。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BookMarked, Copy, RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FileInput } from '@/components/ui/file-input'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useLatexFileContent, useLatexFiles } from '@/hooks/use-latex'
import { loadCompileRoot } from '@/lib/compile-root'
import { cn } from '@/lib/utils'
import { latexKeys } from '@/lib/query-keys'
import { bibDeclarations } from '@/lib/latex/preflight'
import { PAGE_QUERY_TIMEOUT_MS } from '@/services'
import { friendlyErrorMessage, FrontendApiError } from '@/services/errors'
import { useDocuments, useUploadDocument } from '@/services/files-api'
import { createLatexFile, fetchLatexFiles } from '@/services/latex-api'
import {
  bindReferenceSource,
  confirmBibtexImport,
  confirmImport,
  confirmSync,
  conflictOptionLabel,
  conflictReasonCopy,
  createReference,
  deleteReference,
  previewBibtexImport,
  previewImport,
  previewSync,
  referenceKeys,
  referenceUsage,
  reindexReference,
  restoreReference,
  useDeletedReferences,
  useReferences,
  type CiteLocation,
  type ImportResponse,
  type Reference,
  type ReferenceImportSource,
  type ReferenceResolution,
  type SyncAction,
  type SyncResponse,
} from '@/services/references-api'
import { reviewKeys } from '@/services/review-api'
import { useSessionStore } from '@/store'

const DOI_RE = /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/
const ARXIV_NEW_RE = /^\d{4}\.\d{4,5}(v\d+)?$/
const ARXIV_OLD_RE = /^[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?$/
const DEFAULT_BIB = 'references.bib'
// 服务端一定会返回 conflictOptions；万一缺失，按最常见的三选一兜底，不猜原因。
const FALLBACK_CONFLICT_OPTIONS = ['keep_db', 'use_file', 'skip']

// 页码索引：每 2 秒问一次状态，最多等 2 分钟。超时只提示「还在进行」，不判失败。
const INDEX_POLL_INTERVAL_MS = 2_000
const INDEX_POLL_LIMIT_MS = 120_000

type EntryPanel = 'doi' | 'bibtex' | 'create' | 'pdf'

// 游客点哪个入口，就说清登录后那个入口能做什么；四条都写同一句会让人以为别的入口不可用。
const GUEST_PANEL_COPY: Record<EntryPanel, string> = {
  doi: '登录后可以从 DOI 或 arXiv 导入文献。',
  bibtex: '登录后可以从 .bib 文件导入文献，并逐条处理与文献库的冲突。',
  create: '登录后可以手动新建文献条目，写清标题、作者和年份。',
  pdf: '登录后可以上传 PDF 并绑定到已有文献，自动建立页码索引。',
}

const ACTION_LABEL: Record<string, string> = {
  create: '新文献，导入后会写进文献库',
  unchanged: '文献库里已有这一篇',
  update: '文献库里已有，会更新元数据',
  restore: '这条文献在回收站，导入后会恢复',
  skip: '这条文献已存在，不会重复导入',
  error: '这条文献暂时无法导入',
}

/** 结果汇总里的逐条状态；与预览用的 ACTION_LABEL 分开，避免「会导入」的时态出现在结果里。 */
const OUTCOME_ACTION_LABEL: Record<string, string> = {
  create: '新建',
  update: '更新',
  unchanged: '重复，未改动',
  restore: '恢复',
  skip: '跳过',
  error: '失败',
  clean: '一致',
  delete: '已从 .bib 移除',
  conflict: '未解决',
}

// 请求超过 2 秒还没回来，才补一条进度说明，短请求不闪烁。
const SLOW_PROGRESS_DELAY_MS = 2_000
const BIB_ENTRY_LINE_RE = /^\s*@[A-Za-z]+\s*[{(]/

type OutcomeEntry = { citeKey: string; action: string; message?: string }

/** 一次导入/同步走完后给用户看的结果；wrote 为 false 时不能声称 .bib 已写入。 */
type ReferenceOutcome = {
  created: number
  updated: number
  unchanged: number
  conflict: number
  failed: number
  restored: number
  deleted: number
  wrote: boolean
  revision: number | null
  bibPath: string
  entries: OutcomeEntry[]
}

type ApplySyncResult =
  | { status: 'applied'; response: SyncResponse; wrote: boolean }
  | { status: 'conflict'; count: number }

function countBibEntries(text: string): number {
  return text.split(/\r?\n/).filter((line) => BIB_ENTRY_LINE_RE.test(line)).length
}

function importOutcome(result: ImportResponse, bibPath: string): ReferenceOutcome {
  return {
    created: result.summary.created,
    updated: result.summary.updated,
    unchanged: result.summary.unchanged + result.summary.skipped,
    conflict: 0,
    failed: result.summary.errors,
    restored: result.summary.restored,
    deleted: 0,
    wrote: false,
    revision: null,
    bibPath,
    entries: result.entries.map((entry) => ({
      citeKey: entry.citeKey,
      action: entry.action,
      message: entry.message,
    })),
  }
}

function syncOutcome(result: SyncResponse, bibPath: string): ReferenceOutcome {
  return {
    created: result.summary.created,
    updated: result.summary.updated,
    unchanged: result.summary.clean + result.summary.skipped,
    conflict: result.summary.conflict,
    failed: result.summary.error,
    restored: result.summary.restored,
    deleted: result.summary.deleted,
    wrote: false,
    revision: null,
    bibPath,
    // clean 只说明本来就一致，逐条列出会淹没真正变化或需要关注的条目。
    entries: result.actions
      .filter((action) => action.action !== 'clean')
      .map((action) => ({ citeKey: action.citeKey, action: action.action })),
  }
}

function classifyIdentifier(raw: string): { kind: ReferenceImportSource; value: string } | null {
  let value = raw.trim()
  if (!value) return null
  value = value
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/^abs\//i, '')
    .replace(/\.pdf$/i, '')
  if (DOI_RE.test(value)) return { kind: 'doi', value }
  if (ARXIV_NEW_RE.test(value) || ARXIV_OLD_RE.test(value)) {
    return { kind: 'arxiv', value: value.replace(/v\d+$/, '') }
  }
  return null
}

function authorLine(authors: { family?: string; given?: string; literal?: string }[]): string {
  return authors
    .map((author) => author.literal || [author.given, author.family].filter(Boolean).join(' '))
    .filter(Boolean)
    .join(', ')
}

/** 绑定状态说人话：用户只关心「这条引用能不能带页码」。 */
function evidenceCopy(item: Reference, documentName?: string): string {
  const name = documentName ? `《${documentName}》` : '这份 PDF'
  switch (item.evidenceStatus) {
    case 'ready':
      return `已绑定 ${name}，引用会带上页码。`
    case 'extracting':
      return `已绑定 ${name}，正在建立页码索引，稍后引用就能带页码。`
    case 'failed':
      return item.evidenceErrorCode === 'no_text'
        ? `已绑定 ${name}，但这份 PDF 里没有可抽取的文字，引用带不上页码。`
        : `已绑定 ${name}，但页码索引失败，引用暂时带不上页码。`
    default:
      return item.linkedSourceId
        ? `已绑定 ${name}。`
        : '还没绑定 PDF 资料，这条引用暂时带不上页码。'
  }
}

function importErrorCopy(error: unknown): string {
  if (error instanceof FrontendApiError) {
    if (error.status === 404) return '没有查到这篇文献。请确认编号是否完整，或换一个编号再试。'
    if (error.status === 429) return '试得有点频繁，请等一分钟再试。'
    if (error.status === 400) {
      return '编号看起来不完整。DOI 一般以 10. 开头；arXiv 编号形如 2301.12345 或 hep-th/9901001。'
    }
    if (error.status === 424 || (error.status ?? 0) >= 500) {
      return '文献服务暂时不可用。请稍后再试；你的文献库没有被改动。'
    }
    if (error.kind === 'network') return '网络好像断开了。检查网络后再试；你的文献库没有被改动。'
    if (error.status === 409) return '这篇文献和文献库里已有的条目冲突，请先到撰写页核对后再导入。'
    return '文献服务出了点问题，请稍后再试；你的文献库没有被改动。'
  }
  return friendlyErrorMessage(error)
}

/** 恢复撞键时服务端会带出占用者；说清楚是谁占了，别让用户猜。 */
function restoreErrorCopy(error: unknown): string {
  if (error instanceof FrontendApiError && error.status === 409) {
    // 信封形如 {code, data:{code, existing}, info}：冲突细节在 data 里。
    const details = error.details as
      | { data?: { code?: string; existing?: { citeKey?: string; title?: string } } }
      | undefined
    if (details?.data?.code === 'cite_key_conflict') {
      const owner = details.data.existing?.title ? `《${details.data.existing.title}》` : '另一条文献'
      return `引用键 ${details.data.existing?.citeKey ?? ''} 已经被${owner}占用。先改掉其中一条的引用键，再恢复。`
    }
    return '这条文献现在恢复不了：引用键可能已被占用，请刷新后再试。'
  }
  return importErrorCopy(error)
}

/** 删除时的 409 只有一种：确认之后正文引用又变了。不能复用导入的冲突文案。 */
function deleteErrorCopy(error: unknown): string {
  if (error instanceof FrontendApiError && error.status === 409) {
    return '这篇文献可能刚刚又被正文引用了。关掉窗口重新打开文献库，看清引用位置后再删。'
  }
  return importErrorCopy(error)
}

/** 「San Zhang; Si Li」→ [{given:'San',family:'Zhang'}]，只有一段时当作姓氏。 */
function parseAuthors(raw: string): { given?: string; family?: string }[] {
  return raw
    .split(/[;；]/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const parts = chunk.split(/\s+/)
      if (parts.length === 1) return { family: parts[0] }
      return { given: parts.slice(0, -1).join(' '), family: parts[parts.length - 1] }
    })
}

export function ReferenceWorkbench({
  open,
  onOpenChange,
  projectId,
  returnFocusRef,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  /** 「打开文献库」按钮：受控弹窗没有 DialogTrigger，关闭后手动把焦点还给它。 */
  returnFocusRef?: RefObject<HTMLElement | null>
}) {
  const isGuest = useSessionStore((state) => state.isGuest)
  const queryClient = useQueryClient()
  // 游客没有会话，文献库请求只会拿到 401：不请求，直接把右侧换成登录门禁。
  const references = useReferences(projectId, open && !isGuest)
  const { data: allDocuments = [] } = useDocuments(projectId, null, true)
  const uploadDocument = useUploadDocument(projectId, null)
  // 默认写入哪个 .bib：项目已有 .bib 时不能另建根目录 references.bib。
  const { data: latexFiles = [] } = useLatexFiles(projectId, open)
  const projectBibFiles = useMemo(
    () => latexFiles.map((file) => file.file_path).filter((path) => /\.bib$/i.test(path)).sort(),
    [latexFiles],
  )
  const compileRootPath = loadCompileRoot(projectId)?.path ?? 'main.tex'
  // 只有一个 .bib 时它必然是目标，不必再读主入口；主入口缺失也不请求不存在的文件。
  const readDeclarations =
    open && projectBibFiles.length > 1 && latexFiles.some((file) => file.file_path === compileRootPath)
  const { data: compileRootFile } = useLatexFileContent(
    projectId,
    readDeclarations ? compileRootPath : null,
  )

  const [panel, setPanel] = useState<EntryPanel>('doi')
  const [identifier, setIdentifier] = useState('')
  const [inputError, setInputError] = useState('')
  const [preview, setPreview] = useState<ImportResponse | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<
    'preview' | 'save' | 'sync' | 'bind' | 'bibtex' | 'create' | 'pdf' | 'usage' | 'delete' | 'restore' | 'reindex' | null
  >(null)
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState('')
  const [conflicts, setConflicts] = useState<SyncAction[]>([])
  const [resolutions, setResolutions] = useState<ReferenceResolution>({})
  const [bindFor, setBindFor] = useState<string | null>(null)
  const [bindChoice, setBindChoice] = useState('')
  // 从 .bib 导入
  const [bibtex, setBibtex] = useState('')
  const [bibPreview, setBibPreview] = useState<ImportResponse | null>(null)
  // 新建文献
  const [draft, setDraft] = useState({ citeKey: '', title: '', authors: '', year: '', venue: '' })
  // 上传 PDF 并绑定
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [pdfTarget, setPdfTarget] = useState('')
  const pdfInputRef = useRef<HTMLInputElement>(null)
  // 删除 / 最近删除
  const [deleting, setDeleting] = useState<Reference | null>(null)
  const [deleteCitations, setDeleteCitations] = useState<CiteLocation[]>([])
  const [deleteError, setDeleteError] = useState('')
  const [showDeleted, setShowDeleted] = useState(false)
  const [restoreError, setRestoreError] = useState('')
  // 索引轮询到 2 分钟仍未终态：只提示，不再继续打接口。
  const [indexTimedOut, setIndexTimedOut] = useState(false)
  // 导入/同步完成后的结果汇总与逐条明细。
  const [outcome, setOutcome] = useState<ReferenceOutcome | null>(null)
  // 慢请求超过 2 秒才显示的进度说明；短请求不闪。
  const [slowBusy, setSlowBusy] = useState(false)
  const deletedReferences = useDeletedReferences(projectId, open && showDeleted)

  // ?? [] 每次渲染都是新数组，会让下面两个 useMemo 的依赖每轮都变。
  const items = useMemo(() => references.data?.items ?? [], [references.data])
  // 只有拿到来源 id 的资料才能当引用页码的出处；纯挂载失败的空列表在 UI 里提示上传。
  const bindableDocuments = useMemo(
    () => allDocuments.filter((doc) => Boolean(doc.sourceId)),
    [allDocuments],
  )
  const documentName = (sourceId: string | null) =>
    allDocuments.find((doc) => doc.sourceId === sourceId)?.name
  const unresolved = conflicts.filter((action) => !resolutions[action.citeKey])
  // 主入口声明的 .bib 优先；只有确实存在于项目里才算，缺文件时不指向不存在的路径。
  const declaredBibPath = useMemo(() => {
    if (!compileRootFile?.content) return undefined
    return bibDeclarations(compileRootPath, compileRootFile.content)
      .map((item) => item.declared)
      .find((path) => projectBibFiles.includes(path))
  }, [compileRootPath, compileRootFile, projectBibFiles])
  const bibOptions = useMemo(
    () => [...new Set([...projectBibFiles, ...items.map((item) => item.bibPath).filter(Boolean)])],
    [projectBibFiles, items],
  )
  // 已有 .bib 就写进去：声明的 → 唯一的（排序后首个）→ 才回退根目录 references.bib。
  const bibTarget = target || declaredBibPath || projectBibFiles[0] || bibOptions[0] || DEFAULT_BIB
  // 慢请求的进度条数：同步按库里的条数，.bib 解析按行首 @ 条数粗估（真实结果以服务端预览为准）。
  const slowCount =
    busy === 'sync'
      ? Math.max(1, items.length)
      : busy === 'bibtex'
        ? Math.max(1, bibPreview?.entries.length ?? countBibEntries(bibtex))
        : busy === 'preview' || busy === 'save'
          ? 1
          : null

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return items
    return items.filter((item) =>
      [item.citeKey, item.title, authorLine(item.authors), item.venue]
        .join(' ')
        .toLowerCase()
        .includes(query),
    )
  }, [items, search])

  const extracting = items.some((item) => item.evidenceStatus === 'extracting')
  const refetchReferences = references.refetch

  // 绑定后页码索引是异步的：每 2 秒问一次，直到 ready/failed；2 分钟还没终态就只提示。
  useEffect(() => {
    if (!extracting) {
      setIndexTimedOut(false)
      return
    }
    if (indexTimedOut) return
    const startedAt = Date.now()
    const timer = setInterval(() => {
      if (Date.now() - startedAt >= INDEX_POLL_LIMIT_MS) {
        setIndexTimedOut(true)
        return
      }
      void refetchReferences()
    }, INDEX_POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [extracting, indexTimedOut, refetchReferences])

  // 慢请求（DOI 查询、.bib 解析、同步）超过 2 秒才补进度，避免一闪而过。
  useEffect(() => {
    if (busy !== 'preview' && busy !== 'save' && busy !== 'bibtex' && busy !== 'sync') {
      setSlowBusy(false)
      return
    }
    const timer = setTimeout(() => setSlowBusy(true), SLOW_PROGRESS_DELAY_MS)
    return () => clearTimeout(timer)
  }, [busy])

  const refreshCaches = async () => {
    await queryClient.invalidateQueries({ queryKey: referenceKeys.list(projectId) })
    await queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    await queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
    await queryClient.invalidateQueries({ queryKey: ['documents', projectId] })
    await queryClient.invalidateQueries({ queryKey: reviewKeys.options(projectId) })
  }

  /** .bib 的修订号只是补充信息：读不到就不显示，不能因此把导入判失败。 */
  const currentBibRevision = async (bibPath: string): Promise<number | null> => {
    try {
      const files = await queryClient.fetchQuery({
        queryKey: latexKeys.files(projectId),
        queryFn: () => fetchLatexFiles(projectId, { skipGlobalLoading: true, timeout: PAGE_QUERY_TIMEOUT_MS }),
      })
      return files.find((file) => file.file_path === bibPath)?.revision ?? null
    } catch {
      return null
    }
  }

  /**
   * 预览 → 无冲突就执行。有冲突时只把冲突交给界面，什么都不写。
   * 预览与执行用同一份 resolve，保证「看到什么就写什么」。
   */
  const applySync = async (
    bibPath: string,
    resolve: ReferenceResolution,
  ): Promise<ApplySyncResult> => {
    const plan = await previewSync(projectId, bibPath, resolve)
    const pending = plan.actions.filter((action) => action.action === 'conflict')
    if (pending.length > 0) {
      setConflicts(pending)
      setResolutions(resolve)
      return { status: 'conflict', count: pending.length }
    }
    setConflicts([])
    setResolutions({})
    if (!plan.planToken) return { status: 'applied', response: plan, wrote: false }
    const response = await confirmSync(projectId, { bibPath, planToken: plan.planToken, resolve })
    return { status: 'applied', response, wrote: true }
  }

  const handlePreview = async () => {
    if (busy) return
    setInputError('')
    setError('')
    setPreview(null)
    const parsed = classifyIdentifier(identifier)
    if (!parsed) {
      setInputError('编号看起来不完整。DOI 一般以 10. 开头；arXiv 编号形如 2301.12345 或 hep-th/9901001。')
      return
    }
    setBusy('preview')
    try {
      setPreview(await previewImport(projectId, { source: parsed.kind, identifier: parsed.value, bibPath: bibTarget }))
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleConfirm = async () => {
    const entry = preview?.entries[0]
    if (!preview?.resolved || !preview.planToken || !preview.snapshotHash || !entry || busy) return
    if (entry.action === 'error') return
    setBusy('save')
    setError('')
    setOutcome(null)
    try {
      // 无变化时服务端不会重复落库，汇总沿用预览结果；有变化时以确认的返回为准。
      let applied = preview
      if (entry.action !== 'unchanged') {
        applied = await confirmImport(projectId, {
          source: preview.source as ReferenceImportSource,
          identifier: preview.resolved.doi || preview.resolved.arxivId || '',
          bibPath: bibTarget,
          planToken: preview.planToken,
          snapshotHash: preview.snapshotHash,
          resolved: preview.resolved,
        })
      }
      // sync 要求 .bib 已存在；已存在时创建会失败，直接忽略交给 sync。
      await createLatexFile(projectId, bibTarget, '').catch(() => undefined)
      const synced = await applySync(bibTarget, {})
      const wrote = synced.status === 'applied' && synced.wrote
      setPreview(null)
      setIdentifier('')
      toast.success(
        wrote
          ? entry.action === 'unchanged'
            ? `${entry.citeKey} 已在文献库，已写入 ${bibTarget}。`
            : `已导入 ${entry.citeKey}，并写入 ${bibTarget}。`
          : `已导入 ${entry.citeKey}；${bibTarget} 里有需要你先决定的冲突。`,
      )
      await refreshCaches()
      setOutcome({
        ...importOutcome(applied, bibTarget),
        conflict: synced.status === 'conflict' ? synced.count : 0,
        wrote,
        revision: wrote ? await currentBibRevision(bibTarget) : null,
      })
    } catch (err) {
      setError(`${importErrorCopy(err)}；文献库没有被重复写入。`)
    } finally {
      setBusy(null)
    }
  }

  const handleSync = async () => {
    if (busy) return
    setBusy('sync')
    setError('')
    setOutcome(null)
    try {
      const synced = await applySync(bibTarget, {})
      if (synced.status === 'conflict') return
      toast.success(`已把文献库同步到 ${bibTarget}。`)
      await refreshCaches()
      setOutcome({
        ...syncOutcome(synced.response, bibTarget),
        wrote: synced.wrote,
        revision: synced.wrote ? await currentBibRevision(bibTarget) : null,
      })
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleResolveSync = async () => {
    if (busy || unresolved.length > 0) return
    setBusy('sync')
    setError('')
    setOutcome(null)
    try {
      const synced = await applySync(bibTarget, resolutions)
      if (synced.status === 'conflict') {
        setError('还有条目没决定怎么处理，请再核对一次。')
        return
      }
      toast.success(`已把文献库同步到 ${bibTarget}。`)
      await refreshCaches()
      setOutcome({
        ...syncOutcome(synced.response, bibTarget),
        wrote: synced.wrote,
        revision: synced.wrote ? await currentBibRevision(bibTarget) : null,
      })
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleBind = async (referenceId: string) => {
    if (busy || !bindChoice) return
    setBusy('bind')
    setError('')
    try {
      await bindReferenceSource(projectId, referenceId, bindChoice)
      toast.success('已绑定这份 PDF，页码会在索引完成后可用。')
      setBindFor(null)
      setBindChoice('')
      await refreshCaches()
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleCopy = async (key: string) => {
    try {
      await navigator.clipboard.writeText(key)
      toast.success(`已复制 ${key}。`)
    } catch {
      toast.error('复制没有成功，请手动选中引用键。')
    }
  }

  const handleBibPreview = async () => {
    if (busy || !bibtex.trim()) return
    setBusy('bibtex')
    setError('')
    setBibPreview(null)
    try {
      setBibPreview(await previewBibtexImport(projectId, bibtex, bibTarget))
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleBibConfirm = async () => {
    if (busy || !bibPreview?.planToken || !bibPreview.parseHash) return
    setBusy('bibtex')
    setError('')
    setOutcome(null)
    try {
      const applied = await confirmBibtexImport(projectId, {
        content: bibtex,
        bibPath: bibTarget,
        planToken: bibPreview.planToken,
        parseHash: bibPreview.parseHash,
      })
      toast.success(`已从 .bib 导入 ${applied.summary.created} 条新文献，文献库已更新。`)
      setBibPreview(null)
      setBibtex('')
      await refreshCaches()
      // 粘贴内容导入只落库，不改 .bib 文件，所以没有「已写入」那一行。
      setOutcome(importOutcome(applied, bibTarget))
    } catch (err) {
      setError(`导入没有完成：${importErrorCopy(err)}`)
    } finally {
      setBusy(null)
    }
  }

  const handleCreate = async () => {
    if (busy) return
    setError('')
    const citeKey = draft.citeKey.trim()
    const title = draft.title.trim()
    if (!citeKey || !title) {
      setError('引用键和标题都要填，才能新建文献。')
      return
    }
    setBusy('create')
    try {
      await createReference(projectId, {
        citeKey,
        entryType: 'article',
        title,
        authors: parseAuthors(draft.authors),
        year: draft.year.trim() ? Number(draft.year) : null,
        venue: draft.venue.trim(),
        bibPath: bibTarget,
      })
      toast.success(`已新建 ${citeKey}。`)
      setDraft({ citeKey: '', title: '', authors: '', year: '', venue: '' })
      await refreshCaches()
    } catch (err) {
      // 新建只会因为引用键撞车返回 409；导入的冲突文案在新建场景里会误导。
      setError(
        err instanceof FrontendApiError && err.status === 409
          ? `引用键 ${citeKey} 已经被文献库里的另一条文献占用，换一个引用键再试。`
          : importErrorCopy(err),
      )
    } finally {
      setBusy(null)
    }
  }

  const handlePdfUpload = async () => {
    if (busy || !pdfFile || !pdfTarget) return
    setBusy('pdf')
    setError('')
    try {
      const document = await uploadDocument.mutateAsync({ file: pdfFile })
      if (document.sourceId) {
        await bindReferenceSource(projectId, pdfTarget, document.sourceId)
        toast.success('已上传并绑定这份 PDF，页码会在索引完成后可用。')
      } else {
        // 索引来源是异步建的：上传成功但暂时拿不到 sourceId，不能假装已经绑定。
        toast.success('PDF 已上传。等页码索引建好后，回到文献库点「绑定 PDF」即可。')
      }
      setPdfFile(null)
      setPdfTarget('')
      await refreshCaches()
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const askDelete = async (item: Reference) => {
    if (busy) return
    setBusy('usage')
    setError('')
    setDeleteError('')
    try {
      // 删除前先查正文引用：被引用时先把位置摆给用户看，再二次确认。
      const usage = await referenceUsage(projectId, item.id)
      setDeleteCitations(usage.cited.flatMap((entry) => entry.locations))
      setDeleting(item)
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleDelete = async () => {
    if (!deleting) return
    setBusy('delete')
    setDeleteError('')
    try {
      await deleteReference(projectId, deleting.id, deleteCitations.length > 0)
      toast.success(`已删除《${deleting.title}》。删除记录保留在「最近删除」里，可随时恢复。`)
      setDeleting(null)
      setDeleteCitations([])
      await refreshCaches()
    } catch (err) {
      setDeleteError(deleteErrorCopy(err))
      throw err // 让确认框保持打开并展示原因。
    } finally {
      setBusy(null)
    }
  }

  const handleRestore = async (item: Reference) => {
    if (busy) return
    setBusy('restore')
    setRestoreError('')
    try {
      await restoreReference(projectId, item.id)
      toast.success(`已恢复《${item.title}》。`)
      await refreshCaches()
      await deletedReferences.refetch()
    } catch (err) {
      setRestoreError(restoreErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const handleReindex = async (item: Reference) => {
    if (busy) return
    setBusy('reindex')
    setError('')
    try {
      await reindexReference(projectId, item.id)
      setIndexTimedOut(false)
      toast.success('已重新开始建立页码索引，稍后会自动更新。')
      await refreshCaches()
    } catch (err) {
      setError(importErrorCopy(err))
    } finally {
      setBusy(null)
    }
  }

  const entry = preview?.entries[0]
  const resolved = preview?.resolved

  // 删除是不可逆动作里最容易误伤的一步：被正文引用时先把位置摆出来，再让用户决定。
  const deleteDescription = deleting
    ? [
        `引用键 ${deleting.citeKey}。删除后，正文里已经写好的引用不会自动改掉；文献的删除记录会保留在「最近删除」里，可随时恢复。`,
        deleteCitations.length > 0
          ? `这篇文献还在正文里被引用（${deleteCitations.map((location) => `${location.file}:${location.line}`).join('、')}）。继续删除会让这些引用指向不存在的条目，编译时可能报错。`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          // Radix 只在有 DialogTrigger 时才归还焦点；这里是受控弹窗，手动还原。
          const target = returnFocusRef?.current
          if (!target) return
          event.preventDefault()
          target.focus()
        }}
        className={cn(
          'flex max-h-[90dvh] w-full max-w-[calc(100vw-1rem)] flex-col gap-4 overflow-hidden p-4 sm:max-h-[80dvh] sm:p-6',
          // 游客没有右侧文献列表，收窄弹窗并改单栏，避免右半边留白。
          isGuest ? 'sm:max-w-[560px]' : 'sm:max-w-[720px] lg:max-w-[880px]',
        )}
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <BookMarked className="size-4" /> 文献库
          </DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            从 DOI 或 arXiv 导入文献，也可以查看和同步已有文献。
          </DialogDescription>
        </DialogHeader>

        <div
          data-testid="reference-workbench-grid"
          className={cn(
            'grid min-h-0 flex-1 gap-4 overflow-y-auto lg:overflow-hidden',
            isGuest ? 'lg:grid-cols-1' : 'lg:grid-cols-[400px_minmax(0,1fr)]',
          )}
        >
          <section className="min-w-0 space-y-4 lg:overflow-y-auto lg:pr-1">
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">添加文献</h3>
              <div role="group" aria-label="添加文献的方式" className="grid grid-cols-2 gap-2">
                <Button type="button" size="sm" variant={panel === 'doi' ? 'default' : 'outline'} className="min-h-12 w-full text-xs sm:min-h-10" onClick={() => setPanel('doi')}>DOI / arXiv</Button>
                <Button type="button" size="sm" variant={panel === 'bibtex' ? 'default' : 'outline'} className="min-h-12 w-full text-xs sm:min-h-10" onClick={() => setPanel('bibtex')}>从 .bib 导入</Button>
                <Button type="button" size="sm" variant={panel === 'create' ? 'default' : 'outline'} className="min-h-12 w-full text-xs sm:min-h-10" onClick={() => setPanel('create')}>新建文献</Button>
                <Button type="button" size="sm" variant={panel === 'pdf' ? 'default' : 'outline'} className="min-h-12 w-full text-xs sm:min-h-10" onClick={() => setPanel('pdf')}>上传 PDF 并绑定</Button>
              </div>
            </div>

            {isGuest ? (
              <div className="rounded-lg border border-border/60 bg-muted/30 p-4 text-body-sm">
                <p className="text-muted-foreground">{GUEST_PANEL_COPY[panel]}</p>
                <Button asChild variant="outline" className="mt-3 min-h-12 sm:min-h-11 w-full">
                  <Link to="/auth">去登录</Link>
                </Button>
              </div>
            ) : (
              <>
                {error ? (
                  <div role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-caption text-destructive">
                    <p className="break-words">{error}</p>
                  </div>
                ) : null}

                {slowBusy && slowCount !== null ? (
                  <p role="status" aria-live="polite" className="text-caption text-muted-foreground">
                    {busy === 'sync' ? `正在同步 ${slowCount} 条文献…` : `正在解析 ${slowCount} 条…`}
                  </p>
                ) : null}

                {panel === 'doi' ? (
                  <>
                <div className="space-y-1.5">
                  <Label htmlFor="reference-identifier" className="text-caption">DOI 或 arXiv 编号</Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="reference-identifier"
                      value={identifier}
                      onChange={(event) => { setIdentifier(event.target.value); setInputError('') }}
                      onKeyDown={(event) => { if (event.key === 'Enter') void handlePreview() }}
                      placeholder="例如 10.1000/xyz123 或 2301.12345"
                      aria-invalid={Boolean(inputError)}
                      aria-describedby={inputError ? 'reference-identifier-error' : 'reference-identifier-help'}
                      className="min-h-12 sm:min-h-11"
                      autoFocus
                    />
                    <Button
                      type="button"
                      onClick={() => void handlePreview()}
                      disabled={busy !== null}
                      className="min-h-12 sm:min-h-11 shrink-0"
                    >
                      {busy === 'preview' ? '正在查找…' : '查找文献'}
                    </Button>
                  </div>
                  {inputError ? (
                    <p id="reference-identifier-error" role="alert" className="text-caption text-destructive">{inputError}</p>
                  ) : (
                    <p id="reference-identifier-help" className="text-caption text-muted-foreground">
                      支持期刊论文、会议论文和预印本。粘贴编号即可，不用带网址。
                    </p>
                  )}
                </div>

                {resolved && entry ? (
                  <div className="space-y-3 rounded-lg border border-border/60 p-3">
                    <h4 className="text-sm font-semibold">确认要导入的文献</h4>
                    <p className="text-caption text-muted-foreground">{ACTION_LABEL[entry.action] ?? '导入前请先核对'}</p>
                    <dl className="space-y-1.5 text-caption">
                      <div><dt className="text-muted-foreground">标题</dt><dd className="break-words font-medium">{resolved.title}</dd></div>
                      <div><dt className="text-muted-foreground">作者</dt><dd className="break-words">{authorLine(resolved.authors)}</dd></div>
                      <div><dt className="text-muted-foreground">年份</dt><dd>{resolved.year ?? '未知'}</dd></div>
                      {resolved.venue ? <div><dt className="text-muted-foreground">期刊 / 会议</dt><dd className="break-words">{resolved.venue}</dd></div> : null}
                      <div><dt className="text-muted-foreground">引用键</dt><dd className="break-all font-mono text-[12px]">{resolved.citeKey}</dd></div>
                    </dl>

                    <div className="space-y-1.5">
                      <Label className="text-caption">写入文件</Label>
                      <Select value={bibTarget} onValueChange={setTarget}>
                        <SelectTrigger className="min-h-12 sm:min-h-11 w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[...new Set([...bibOptions, DEFAULT_BIB])].map((file) => (
                            <SelectItem key={file} value={file}>{file}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="sticky bottom-0 z-10 -mx-3 flex flex-col gap-2 border-t border-border/60 bg-background/95 px-3 py-2 backdrop-blur sm:flex-row">
                      <Button
                        type="button"
                        onClick={() => void handleConfirm()}
                        disabled={busy !== null || entry.action === 'error'}
                        className="min-h-12 sm:min-h-11 flex-1"
                      >
                        {busy === 'save' ? '正在导入…' : entry.action === 'unchanged' ? '写入 .bib' : '导入并写入 .bib'}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => { setPreview(null); setError('') }}
                        disabled={busy !== null}
                        className="min-h-12 sm:min-h-11"
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}
                  </>
                ) : null}

                {panel === 'bibtex' ? (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="bibtex-content" className="text-caption">BibTeX 内容</Label>
                      <Textarea
                        id="bibtex-content"
                        value={bibtex}
                        onChange={(event) => { setBibtex(event.target.value); setBibPreview(null) }}
                        placeholder={'@article{key,\n  title = {标题},\n  author = {作者},\n  year = {2024}\n}'}
                        className="min-h-32 font-mono text-[12px]"
                      />
                      <p className="text-caption text-muted-foreground">
                        把 .bib 文件里的条目粘贴进来，解析后可以先核对再写入。
                      </p>
                    </div>
                    <Button
                      type="button"
                      onClick={() => void handleBibPreview()}
                      disabled={busy !== null || !bibtex.trim()}
                      className="min-h-12 sm:min-h-11"
                    >
                      {busy === 'bibtex' ? '正在解析…' : '解析并预览'}
                    </Button>

                    {bibPreview ? (
                      <div className="space-y-2 rounded-lg border border-border/60 p-3">
                        <p className="text-caption">
                          将新建 {bibPreview.summary.created} 条 · 更新 {bibPreview.summary.updated} 条 · 跳过 {bibPreview.summary.skipped} 条 · 失败 {bibPreview.summary.errors} 条
                        </p>
                        <ul className="max-h-40 space-y-1 overflow-y-auto">
                          {bibPreview.entries.map((item) => (
                            <li key={item.citeKey} className="text-caption">
                              <span className="break-all font-mono">{item.citeKey}</span>
                              <span className="text-muted-foreground"> — {ACTION_LABEL[item.action] ?? '导入前请先核对'}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            onClick={() => void handleBibConfirm()}
                            disabled={busy !== null || !bibPreview.planToken || !bibPreview.parseHash}
                            className="min-h-12 sm:min-h-11"
                          >
                            {busy === 'bibtex' ? '正在导入…' : '确认导入'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setBibPreview(null)}
                            disabled={busy !== null}
                            className="min-h-12 sm:min-h-11"
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {panel === 'create' ? (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="draft-citeKey" className="text-caption">引用键</Label>
                      <Input
                        id="draft-citeKey"
                        value={draft.citeKey}
                        onChange={(event) => setDraft({ ...draft, citeKey: event.target.value })}
                        placeholder="例如 zhang2024study"
                        className="min-h-12 sm:min-h-11"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="draft-title" className="text-caption">标题</Label>
                      <Input
                        id="draft-title"
                        value={draft.title}
                        onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                        className="min-h-12 sm:min-h-11"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="draft-authors" className="text-caption">作者</Label>
                      <Input
                        id="draft-authors"
                        value={draft.authors}
                        onChange={(event) => setDraft({ ...draft, authors: event.target.value })}
                        placeholder="多位作者用分号分隔，如 San Zhang; Si Li"
                        className="min-h-12 sm:min-h-11"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="draft-year" className="text-caption">年份</Label>
                        <Input
                          id="draft-year"
                          inputMode="numeric"
                          value={draft.year}
                          onChange={(event) => setDraft({ ...draft, year: event.target.value.replace(/\D/g, '') })}
                          className="min-h-12 sm:min-h-11"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="draft-venue" className="text-caption">期刊 / 会议</Label>
                        <Input
                          id="draft-venue"
                          value={draft.venue}
                          onChange={(event) => setDraft({ ...draft, venue: event.target.value })}
                          className="min-h-12 sm:min-h-11"
                        />
                      </div>
                    </div>
                    <Button
                      type="button"
                      onClick={() => void handleCreate()}
                      disabled={busy !== null}
                      className="min-h-12 sm:min-h-11"
                    >
                      {busy === 'create' ? '正在新建…' : '创建这条文献'}
                    </Button>
                  </div>
                ) : null}

                {panel === 'pdf' ? (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <Label className="text-caption">PDF 文件</Label>
                      <FileInput
                        ref={pdfInputRef}
                        accept="application/pdf"
                        onChange={(event) => setPdfFile(event.target.files?.[0] ?? null)}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-12 sm:min-h-11"
                          onClick={() => pdfInputRef.current?.click()}
                        >
                          {pdfFile ? '重新选择 PDF' : '选择 PDF'}
                        </Button>
                        <span className="min-w-0 break-all text-caption text-muted-foreground">
                          {pdfFile ? pdfFile.name : '还没有选择文件'}
                        </span>
                      </div>
                    </div>
                    {items.length === 0 ? (
                      <div className="space-y-2">
                        <p className="text-caption text-muted-foreground">
                          还没有可绑定的文献。先新建一条，再回来把 PDF 绑上去。
                        </p>
                        <Button type="button" variant="outline" className="min-h-12 sm:min-h-11" onClick={() => setPanel('create')}>
                          去新建文献
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1.5">
                          <Label className="text-caption">绑定到哪条文献</Label>
                          <Select value={pdfTarget} onValueChange={setPdfTarget}>
                            <SelectTrigger className="min-h-12 sm:min-h-11 w-full" aria-label="绑定到哪条文献">
                              <SelectValue placeholder="选择一条文献" />
                            </SelectTrigger>
                            <SelectContent>
                              {items.map((item) => (
                                <SelectItem key={item.id} value={item.id}>{item.citeKey}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <Button
                          type="button"
                          onClick={() => void handlePdfUpload()}
                          disabled={busy !== null || !pdfFile || !pdfTarget}
                          className="min-h-12 sm:min-h-11"
                        >
                          {busy === 'pdf' ? '正在上传…' : '上传并绑定'}
                        </Button>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            )}
          </section>

          <section className="min-w-0 space-y-2 lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {isGuest
                  ? '已有文献'
                  : showDeleted
                    ? '最近删除'
                    : `已有文献（${references.isPending || references.error ? '—' : references.data?.total ?? 0}）`}
              </h3>
              <div className="flex flex-wrap gap-2">
                {isGuest ? null : (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-12 shrink-0 text-xs sm:min-h-9"
                      onClick={() => { setShowDeleted((value) => !value); setRestoreError('') }}
                    >
                      {showDeleted ? '返回文献列表' : '最近删除'}
                    </Button>
                    {showDeleted ? null : (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-12 shrink-0 text-xs sm:min-h-9"
                        onClick={() => void handleSync()}
                        disabled={busy !== null || items.length === 0}
                      >
                        {busy === 'sync' ? '正在同步…' : `同步到 ${bibTarget}`}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>

            {!showDeleted && outcome ? (
              <div
                role="status"
                aria-live="polite"
                className="shrink-0 space-y-1.5 rounded-lg border border-border/60 bg-muted/30 p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="text-caption font-medium text-foreground">
                    {[
                      `新建 ${outcome.created}`,
                      `更新 ${outcome.updated}`,
                      `重复 ${outcome.unchanged}`,
                      `冲突 ${outcome.conflict}`,
                      `失败 ${outcome.failed}`,
                      ...(outcome.restored > 0 ? [`恢复 ${outcome.restored}`] : []),
                      ...(outcome.deleted > 0 ? [`移除 ${outcome.deleted}`] : []),
                    ].join(' · ')}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-12 text-xs sm:min-h-9"
                    onClick={() => setOutcome(null)}
                  >
                    知道了
                  </Button>
                </div>
                {outcome.wrote ? (
                  <p className="text-caption text-muted-foreground">
                    已写入 {outcome.bibPath}
                    {outcome.revision !== null ? `（修订 ${outcome.revision}）` : ''}。
                  </p>
                ) : null}
                {outcome.entries.length > 0 ? (
                  <details className="text-caption">
                    <summary className="min-h-12 sm:min-h-11 cursor-pointer py-2 text-muted-foreground">
                      逐条查看（{outcome.entries.length} 条）
                    </summary>
                    <ul className="max-h-[30dvh] space-y-1 overflow-y-auto pt-1">
                      {outcome.entries.map((entry) => (
                        <li key={entry.citeKey} className="flex flex-wrap items-baseline gap-x-2">
                          <span className="break-all font-mono text-[12px]">{entry.citeKey}</span>
                          <span className="text-muted-foreground">
                            {OUTCOME_ACTION_LABEL[entry.action] ?? '已处理'}
                          </span>
                          {entry.message ? (
                            <span className="text-muted-foreground">{entry.message}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </div>
            ) : null}

            {!showDeleted && conflicts.length > 0 ? (
              <div className="shrink-0 space-y-2 rounded-lg border border-border/60 bg-muted/30 p-3">
                <h4 className="text-sm font-semibold">
                  有 {conflicts.length} 条需要你先决定怎么处理
                </h4>
                <p className="text-caption text-muted-foreground">
                  {bibTarget} 里这几条和文献库里的不一样。逐条选好后点「执行」；选「暂不处理」的条目这次不动，其余照常同步。在你点「执行」之前，文件和文献库都不会被改动。
                </p>
                <ul className="max-h-[38dvh] space-y-3 overflow-y-auto">
                  {conflicts.map((action) => {
                    const options = action.conflictOptions ?? FALLBACK_CONFLICT_OPTIONS
                    return (
                      <li
                        key={action.citeKey}
                        className="space-y-2 rounded-md border border-border/60 bg-background p-2"
                      >
                        <p className="break-all font-mono text-[12px] font-medium">{action.citeKey}</p>
                        <p className="text-caption text-muted-foreground">
                          {conflictReasonCopy(action.reason)}
                        </p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div className="min-w-0 space-y-1">
                            <p className="text-caption text-muted-foreground">应用内版本</p>
                            <pre className="max-h-28 overflow-auto rounded border border-border/60 bg-muted/40 p-2 text-[11px] leading-relaxed">
                              {action.db?.bib || '（应用里没有这一条）'}
                            </pre>
                          </div>
                          <div className="min-w-0 space-y-1">
                            <p className="text-caption text-muted-foreground">.bib 文件版本</p>
                            <pre className="max-h-28 overflow-auto rounded border border-border/60 bg-muted/40 p-2 text-[11px] leading-relaxed">
                              {action.file?.bib || '（.bib 里没有这一条）'}
                            </pre>
                          </div>
                        </div>
                        <div
                          role="group"
                          aria-label={`${action.citeKey} 怎么处理`}
                          className="flex flex-wrap gap-2"
                        >
                          {options.map((option) => (
                            <Button
                              key={option}
                              type="button"
                              size="sm"
                              variant={resolutions[action.citeKey] === option ? 'default' : 'outline'}
                              aria-pressed={resolutions[action.citeKey] === option}
                              className="min-h-12 sm:min-h-10"
                              disabled={busy !== null}
                              onClick={() =>
                                setResolutions((prev) => ({ ...prev, [action.citeKey]: option }))
                              }
                            >
                              {conflictOptionLabel(option)}
                            </Button>
                          ))}
                        </div>
                      </li>
                    )
                  })}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    onClick={() => void handleResolveSync()}
                    disabled={busy !== null || unresolved.length > 0}
                    className="min-h-12 sm:min-h-11"
                  >
                    {busy === 'sync' ? '正在执行…' : '执行'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => { setConflicts([]); setResolutions({}) }}
                    disabled={busy !== null}
                    className="min-h-12 sm:min-h-11"
                  >
                    这次先不同步
                  </Button>
                </div>
                {unresolved.length > 0 ? (
                  <p className="text-caption text-muted-foreground">
                    还有 {unresolved.length} 条没选怎么处理。
                  </p>
                ) : null}
              </div>
            ) : null}

            {isGuest ? (
              <p className="text-caption text-muted-foreground">
                登录后这里会列出项目里的文献，并可一键同步到 .bib 文件。
              </p>
            ) : showDeleted ? (
              <div className="space-y-2">
                <p className="text-caption text-muted-foreground">
                  文献的删除记录保留在资料库中，可随时恢复。
                </p>
                {restoreError ? (
                  <p role="alert" className="text-caption text-destructive">{restoreError}</p>
                ) : null}
                {deletedReferences.isPending ? (
                  <p role="status" aria-live="polite" className="text-caption text-muted-foreground">
                    正在读取最近删除…
                  </p>
                ) : (deletedReferences.data?.items.length ?? 0) === 0 ? (
                  <p className="text-caption text-muted-foreground">
                    最近删除是空的。删除的文献会先放在这里，可以随时恢复。
                  </p>
                ) : (
                  <ul className="min-h-0 divide-y divide-border/60 overflow-y-auto">
                    {deletedReferences.data?.items.map((item) => (
                      <li key={item.id} className="space-y-1.5 py-2">
                        <p className="line-clamp-2 break-words text-body-sm font-medium">{item.title}</p>
                        <p className="break-all font-mono text-[12px]">{item.citeKey}</p>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-12 text-xs sm:min-h-10"
                          aria-label={`恢复 ${item.citeKey}`}
                          onClick={() => void handleRestore(item)}
                          disabled={busy !== null}
                        >
                          {busy === 'restore' ? '正在恢复…' : '恢复'}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <>
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索引用键、标题或作者"
              className="min-h-12 shrink-0 sm:min-h-10"
              aria-label="搜索引用键、标题或作者"
            />

            {extracting && indexTimedOut ? (
              <p className="text-caption text-muted-foreground">
                页码索引还在进行中，已经等了两分钟。文献现在就能编辑和引用，稍后回到文献库再看一眼状态即可。
              </p>
            ) : null}

            {references.isPending ? (
              // 骨架行高与真实列表一致，读屏通过 role=status 播报；aria-busy 放在外层，避免压住播报。
              <div aria-busy="true">
                <div role="status" aria-live="polite">
                  <span className="sr-only">正在加载文献库…</span>
                </div>
                <div aria-hidden="true" className="divide-y divide-border/60">
                  {[0, 1, 2, 3].map((row) => (
                    <div key={row} className="space-y-1.5 py-2">
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-3 w-1/3" />
                      <Skeleton className="h-3 w-1/2" />
                    </div>
                  ))}
                </div>
              </div>
            ) : references.error ? (
              <div className="space-y-2">
                <p className="text-caption text-destructive">
                  文献库没有读出来。可能是网络或服务暂时不可用，请稍后重试。
                </p>
                <Button type="button" variant="outline" className="min-h-12 sm:min-h-9" onClick={() => void references.refetch()}>
                  <RotateCw className="mr-1.5 size-3.5" /> 重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <p className="text-caption text-muted-foreground">
                还没有文献。在左边选一种方式添加第一条：粘贴 DOI / arXiv 编号、导入 .bib 条目、手动新建，或上传 PDF 并绑定。
              </p>
            ) : filtered.length === 0 ? (
              <p className="text-caption text-muted-foreground">没有找到匹配的文献。</p>
            ) : (
              <ul className="min-h-0 divide-y divide-border/60 overflow-y-auto">
                {filtered.map((item) => (
                  <li key={item.id} className="space-y-1.5 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="line-clamp-2 break-words text-body-sm font-medium">{item.title}</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="break-all font-mono text-[12px]">{item.citeKey}</p>
                          {item.evidenceStatus === 'extracting' ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">索引中</span>
                          ) : null}
                          {item.evidenceStatus === 'failed' ? (
                            <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning-strong">页码不可用</span>
                          ) : null}
                        </div>
                        <p className="truncate text-caption text-muted-foreground">
                          {[authorLine(item.authors), item.year, item.venue].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`复制引用键 ${item.citeKey}`}
                        onClick={() => void handleCopy(item.citeKey)}
                      >
                        <Copy className="size-3.5" />
                      </Button>
                    </div>

                    <div className="space-y-1.5">
                        <p className="text-caption text-muted-foreground">
                          {evidenceCopy(item, documentName(item.linkedSourceId))}
                        </p>
                        {bindFor === item.id ? (
                          <div className="space-y-1.5">
                            {bindableDocuments.length === 0 ? (
                              <p className="text-caption text-muted-foreground">
                                项目里还没有上传的 PDF。先关掉这个窗口，在资料页上传 PDF，再回到这里绑定。
                              </p>
                            ) : (
                              <Select value={bindChoice} onValueChange={setBindChoice}>
                                <SelectTrigger
                                  className="min-h-12 sm:min-h-11 w-full"
                                  aria-label={`给 ${item.citeKey} 绑定哪份 PDF`}
                                >
                                  <SelectValue placeholder="选择要绑定的 PDF" />
                                </SelectTrigger>
                                <SelectContent>
                                  {bindableDocuments.map((doc) => (
                                    <SelectItem key={doc.id} value={doc.sourceId as string}>
                                      {doc.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                            <div className="flex flex-wrap gap-2">
                              {bindableDocuments.length > 0 ? (
                                <Button
                                  type="button"
                                  onClick={() => void handleBind(item.id)}
                                  disabled={busy !== null || !bindChoice}
                                  className="min-h-12 sm:min-h-11"
                                >
                                  {busy === 'bind' ? '正在绑定…' : '绑定这份 PDF'}
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                onClick={() => { setBindFor(null); setBindChoice('') }}
                                disabled={busy !== null}
                                className="min-h-12 sm:min-h-11"
                              >
                                取消
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-12 text-xs sm:min-h-10"
                              onClick={() => { setBindFor(item.id); setBindChoice('') }}
                              disabled={busy !== null}
                            >
                              {item.linkedSourceId ? '改绑 PDF' : '绑定 PDF'}
                            </Button>
                            {item.evidenceStatus === 'failed' ? (
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-12 text-xs sm:min-h-10"
                                onClick={() => void handleReindex(item)}
                                disabled={busy !== null}
                              >
                                {busy === 'reindex' ? '正在重试…' : '重试建立索引'}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="ghost"
                              className="min-h-12 text-xs sm:min-h-10 text-destructive"
                              aria-label={`删除 ${item.citeKey}`}
                              onClick={() => void askDelete(item)}
                              disabled={busy !== null}
                            >
                              删除
                            </Button>
                          </div>
                        )}
                      </div>
                  </li>
                ))}
              </ul>
            )}
              </>
            )}
          </section>
        </div>

        <p className="shrink-0 text-caption text-muted-foreground">
          文献信息来自 Crossref 与 arXiv，导入前请自己核对标题、作者与年份。
        </p>

        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(next) => { if (!next) { setDeleting(null); setDeleteCitations([]); setDeleteError('') } }}
          title={deleting ? `删除《${deleting.title}》？` : '删除这条文献？'}
          description={deleteDescription}
          confirmText={deleteCitations.length > 0 ? '仍然删除' : '删除'}
          cancelText="先不删"
          onConfirm={handleDelete}
          isPending={busy === 'delete'}
          errorMessage={deleteError}
        />
      </DialogContent>
    </Dialog>
  )
}
