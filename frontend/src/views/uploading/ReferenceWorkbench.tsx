/**
 * 文献工作台：结构化文献库 + DOI/arXiv 导入 + .bib 同步 + 绑定 PDF 资料。
 *
 * 导入先向服务端要预览（dryRun），确认后落库；.bib 由服务端 sync 写回，
 * 前端不再解析或拼接 BibTeX。冲突一律由用户逐条选，前端只把选择原样回传，
 * 预览与执行带同一份 resolve，因此预览里看到的动作就是执行时发生的事。
 */
import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BookMarked, Copy, RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { latexKeys } from '@/lib/query-keys'
import { friendlyErrorMessage, FrontendApiError } from '@/services/errors'
import { useDocuments } from '@/services/files-api'
import { createLatexFile } from '@/services/latex-api'
import {
  bindReferenceSource,
  conflictOptionLabel,
  conflictReasonCopy,
  confirmImport,
  confirmSync,
  previewImport,
  previewSync,
  referenceKeys,
  useReferences,
  type ImportResponse,
  type Reference,
  type ReferenceImportSource,
  type ReferenceResolution,
  type SyncAction,
} from '@/services/references-api'
import { reviewKeys } from '@/services/review-api'
import { useSessionStore } from '@/store'

const DOI_RE = /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/
const ARXIV_NEW_RE = /^\d{4}\.\d{4,5}(v\d+)?$/
const ARXIV_OLD_RE = /^[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?$/
const DEFAULT_BIB = 'references.bib'
// 服务端一定会返回 conflictOptions；万一缺失，按最常见的三选一兜底，不猜原因。
const FALLBACK_CONFLICT_OPTIONS = ['keep_db', 'use_file', 'skip']

const ACTION_LABEL: Record<string, string> = {
  create: '新文献，导入后会写进文献库',
  unchanged: '文献库里已有这一篇',
  update: '文献库里已有，会更新元数据',
  restore: '这条文献在回收站，导入后会恢复',
  skip: '这条文献已存在，不会重复导入',
  error: '这条文献暂时无法导入',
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

export function ReferenceWorkbench({
  open,
  onOpenChange,
  projectId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
}) {
  const isGuest = useSessionStore((state) => state.isGuest)
  const queryClient = useQueryClient()
  const references = useReferences(projectId, open)
  const { data: allDocuments = [] } = useDocuments(projectId, null, true)

  const [identifier, setIdentifier] = useState('')
  const [inputError, setInputError] = useState('')
  const [preview, setPreview] = useState<ImportResponse | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'preview' | 'save' | 'sync' | 'bind' | null>(null)
  const [search, setSearch] = useState('')
  const [target, setTarget] = useState('')
  const [conflicts, setConflicts] = useState<SyncAction[]>([])
  const [resolutions, setResolutions] = useState<ReferenceResolution>({})
  const [bindFor, setBindFor] = useState<string | null>(null)
  const [bindChoice, setBindChoice] = useState('')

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
  const bibOptions = useMemo(
    () => [...new Set(items.map((item) => item.bibPath).filter(Boolean))],
    [items],
  )
  const bibTarget = target || bibOptions[0] || DEFAULT_BIB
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

  const refreshCaches = async () => {
    await queryClient.invalidateQueries({ queryKey: referenceKeys.list(projectId) })
    await queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    await queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
    await queryClient.invalidateQueries({ queryKey: ['documents', projectId] })
    await queryClient.invalidateQueries({ queryKey: reviewKeys.options(projectId) })
  }

  /**
   * 预览 → 无冲突就执行。有冲突时只把冲突交给界面，什么都不写。
   * 预览与执行用同一份 resolve，保证「看到什么就写什么」。
   */
  const applySync = async (bibPath: string, resolve: ReferenceResolution): Promise<boolean> => {
    const plan = await previewSync(projectId, bibPath, resolve)
    const pending = plan.actions.filter((action) => action.action === 'conflict')
    if (pending.length > 0) {
      setConflicts(pending)
      setResolutions(resolve)
      return false
    }
    if (plan.planToken) await confirmSync(projectId, { bibPath, planToken: plan.planToken, resolve })
    setConflicts([])
    setResolutions({})
    return true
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
    try {
      if (entry.action !== 'unchanged') {
        await confirmImport(projectId, {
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
      const wrote = await applySync(bibTarget, {})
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
    try {
      if (await applySync(bibTarget, {})) {
        toast.success(`已把文献库同步到 ${bibTarget}。`)
        await refreshCaches()
      }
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
    try {
      if (!(await applySync(bibTarget, resolutions))) {
        setError('还有条目没决定怎么处理，请再核对一次。')
        return
      }
      toast.success(`已把文献库同步到 ${bibTarget}。`)
      await refreshCaches()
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

  const entry = preview?.entries[0]
  const resolved = preview?.resolved

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-full max-w-[calc(100vw-1rem)] flex-col gap-4 overflow-hidden p-4 sm:max-h-[80dvh] sm:max-w-[720px] sm:p-6 lg:max-w-[880px]">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <BookMarked className="size-4" /> 文献库
          </DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            从 DOI 或 arXiv 导入文献，也可以查看和同步已有文献。
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto lg:grid-cols-[400px_minmax(0,1fr)] lg:overflow-hidden">
          <section className="min-w-0 space-y-4 lg:overflow-y-auto lg:pr-1">
            <h3 className="text-sm font-semibold">导入文献</h3>

            {isGuest ? (
              <div className="rounded-lg border border-border/60 bg-muted/30 p-4 text-body-sm">
                <p className="text-muted-foreground">登录后可以从 DOI 或 arXiv 导入文献。</p>
                <Button asChild variant="outline" className="mt-3 min-h-11 w-full">
                  <Link to="/auth">去登录</Link>
                </Button>
              </div>
            ) : (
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
                      className="min-h-11"
                      autoFocus
                    />
                    <Button
                      type="button"
                      onClick={() => void handlePreview()}
                      disabled={busy !== null}
                      className="min-h-11 shrink-0"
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

                {error ? (
                  <div role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-caption text-destructive">
                    <p className="break-words">{error}</p>
                  </div>
                ) : null}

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
                        <SelectTrigger className="min-h-11 w-full"><SelectValue /></SelectTrigger>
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
                        className="min-h-11 flex-1"
                      >
                        {busy === 'save' ? '正在导入…' : entry.action === 'unchanged' ? '写入 .bib' : '导入并写入 .bib'}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => { setPreview(null); setError('') }}
                        disabled={busy !== null}
                        className="min-h-11"
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </section>

          <section className="min-w-0 space-y-2 lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">已有文献（{references.data?.total ?? 0}）</h3>
              <Button
                type="button"
                variant="outline"
                className="min-h-9 shrink-0 text-xs"
                onClick={() => void handleSync()}
                disabled={isGuest || busy !== null || items.length === 0}
              >
                {busy === 'sync' ? '正在同步…' : `同步到 ${bibTarget}`}
              </Button>
            </div>

            {conflicts.length > 0 ? (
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
                              className="min-h-10"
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
                    className="min-h-11"
                  >
                    {busy === 'sync' ? '正在执行…' : '执行'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => { setConflicts([]); setResolutions({}) }}
                    disabled={busy !== null}
                    className="min-h-11"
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

            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索引用键、标题或作者"
              className="min-h-10 shrink-0"
              aria-label="搜索引用键、标题或作者"
            />

            {references.isPending ? (
              <p className="text-caption text-muted-foreground">正在读取文献库…</p>
            ) : references.error ? (
              <div className="space-y-2">
                <p className="text-caption text-destructive">文献库没有读出来。</p>
                <Button type="button" variant="outline" className="min-h-9" onClick={() => void references.refetch()}>
                  <RotateCw className="mr-1.5 size-3.5" /> 重试
                </Button>
              </div>
            ) : items.length === 0 ? (
              <p className="text-caption text-muted-foreground">还没有文献。导入第一篇后，这里会显示它。</p>
            ) : filtered.length === 0 ? (
              <p className="text-caption text-muted-foreground">没有找到匹配的文献。</p>
            ) : (
              <ul className="min-h-0 divide-y divide-border/60 overflow-y-auto">
                {filtered.map((item) => (
                  <li key={item.id} className="space-y-1.5 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="line-clamp-2 break-words text-body-sm font-medium">{item.title}</p>
                        <p className="break-all font-mono text-[12px]">{item.citeKey}</p>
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

                    {isGuest ? null : (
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
                                  className="min-h-11 w-full"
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
                                  className="min-h-11"
                                >
                                  {busy === 'bind' ? '正在绑定…' : '绑定这份 PDF'}
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                onClick={() => { setBindFor(null); setBindChoice('') }}
                                disabled={busy !== null}
                                className="min-h-11"
                              >
                                取消
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-10 text-xs"
                            onClick={() => { setBindFor(item.id); setBindChoice('') }}
                            disabled={busy !== null}
                          >
                            {item.linkedSourceId ? '改绑 PDF' : '绑定 PDF'}
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <p className="shrink-0 text-caption text-muted-foreground">
          文献信息来自 Crossref 与 arXiv，导入前请自己核对标题、作者与年份。
        </p>
      </DialogContent>
    </Dialog>
  )
}
