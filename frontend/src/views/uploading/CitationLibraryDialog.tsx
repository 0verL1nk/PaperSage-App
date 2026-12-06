/**
 * 文献库：从 DOI / arXiv 导入规范 BibTeX，并在写入前做去重与合并。
 *
 * 元数据只来自 Crossref / arXiv（服务端解析），失败显式报错，不生成本地条目。
 * 目标 `.bib` 是唯一真源：写入前重读，冲突按最新内容重算。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BookMarked, Check, Copy, ExternalLink, RotateCw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { SegmentedControl } from '@/components/shared'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { useProjectSnapshot } from '@/hooks/use-project-snapshot'
import { latexKeys } from '@/lib/query-keys'
import {
  findBibDuplicate,
  isValidCiteKey,
  mergeBibEntry,
  parseBibEntries,
  suggestCiteKey,
  type BibEntry,
} from '@/lib/latex/bibtex'
import { runPreflight } from '@/lib/latex/preflight'
import { resolveCitation, type ResolveCitationResult } from '@/services/citations-api'
import { friendlyErrorMessage } from '@/services/errors'
import { FrontendApiError } from '@/services/errors'
import { fetchLatexFileContent, createLatexFile, saveLatexFile } from '@/services/latex-api'
import { reviewKeys } from '@/services/review-api'
import { useSessionStore } from '@/store'

const DOI_RE = /^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/
const ARXIV_NEW_RE = /^\d{4}\.\d{4,5}(v\d+)?$/
const ARXIV_OLD_RE = /^[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?$/
const NEW_BIB_FILE = 'references.bib'

type Strategy = 'skip' | 'merge' | 'rename'

function classifyIdentifier(raw: string): { kind: 'doi' | 'arxiv'; value: string } | null {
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

function withCiteKey(bibtex: string, key: string): string {
  return bibtex.replace(/^(\s*@\w+\s*\{)\s*[^,\s]+/, `$1${key}`)
}

function appendEntry(content: string, entryText: string): string {
  if (!content.trim()) return entryText
  return `${content}${content.endsWith('\n') ? '\n' : '\n\n'}${entryText}`
}

function authorList(entry: BibEntry): string {
  return entry.fields.author ?? ''
}

/** 服务端字段已按 BibTeX 转义；预览时还原成可读文字，写盘仍用原值。 */
function displayField(value: string | undefined): string {
  return (value ?? '').replace(/\\([\\{}%&$#_^~])/g, '$1')
}

export function CitationLibraryDialog({
  open,
  onOpenChange,
  projectId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
}) {
  const isGuest = useSessionStore((state) => state.isGuest)
  const isMobile = useIsMobile()
  const queryClient = useQueryClient()
  const snapshot = useProjectSnapshot(projectId, { enabled: open })

  const [identifier, setIdentifier] = useState('')
  const [inputError, setInputError] = useState('')
  const [resolving, setResolving] = useState(false)
  const [resolved, setResolved] = useState<ResolveCitationResult | null>(null)
  const [resolveError, setResolveError] = useState('')
  const [citeKey, setCiteKey] = useState('')
  const [target, setTarget] = useState('')
  const [strategy, setStrategy] = useState<Strategy>('skip')
  const [writing, setWriting] = useState(false)
  const [writeError, setWriteError] = useState('')
  const [staleNotice, setStaleNotice] = useState('')
  const [freshOverride, setFreshOverride] = useState<{ path: string; content: string } | null>(null)
  const [createdBib, setCreatedBib] = useState('')
  const [insertBibliography, setInsertBibliography] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [search, setSearch] = useState('')
  const [listOpen, setListOpen] = useState(!isMobile)
  const previewTitleRef = useRef<HTMLHeadingElement | null>(null)

  const files = useMemo(() => {
    const base = snapshot.data?.files ?? []
    if (!freshOverride) return base
    return base.some((file) => file.path === freshOverride.path)
      ? base.map((file) => (file.path === freshOverride.path ? freshOverride : file))
      : [...base, freshOverride]
  }, [snapshot.data, freshOverride])

  const entries = useMemo(
    () => files.filter((file) => file.path.toLowerCase().endsWith('.bib')).flatMap((file) => parseBibEntries(file.path, file.content)),
    [files],
  )
  const bibFilePaths = useMemo(() => files.filter((file) => file.path.toLowerCase().endsWith('.bib')).map((file) => file.path), [files])
  const declaredBibFiles = useMemo(
    () => runPreflight({ files, roots: snapshot.data?.roots ?? [] }).bibFiles,
    [files, snapshot.data],
  )
  const targetOptions = useMemo(
    () => [...new Set([...declaredBibFiles, ...bibFilePaths])],
    [declaredBibFiles, bibFilePaths],
  )
  const hasMainBibliography = useMemo(
    () => files.some((file) => file.path.toLowerCase().endsWith('.tex') && /\\(bibliography|addbibresource)\s*\{/.test(file.content)),
    [files],
  )
  const takenKeys = useMemo(() => new Set(entries.map((entry) => entry.key)), [entries])

  const duplicate = useMemo(() => {
    if (!resolved) return null
    return findBibDuplicate(entries, {
      key: citeKey.trim(),
      title: resolved.entry.fields.title ?? '',
      doi: (resolved.entry.fields.doi ?? '').toLowerCase(),
      arxiv: resolved.entry.fields.eprint ?? '',
    })
  }, [entries, resolved, citeKey])

  const mergeAvailable = Boolean(
    duplicate && duplicate.entry.filePath === target && !duplicate.entry.broken,
  )
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    const list = query
      ? entries.filter((entry) =>
          [entry.key, entry.fields.title ?? '', authorList(entry)].join(' ').toLowerCase().includes(query),
        )
      : entries
    return [...list].sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line)
  }, [entries, search])

  // 打开时选一个合理的目标文件；已有声明优先，其次任意 .bib，最后新建。
  useEffect(() => {
    if (!open || target || snapshot.isPending) return
    const preferred = declaredBibFiles.find((file) => bibFilePaths.includes(file)) ?? bibFilePaths[0] ?? NEW_BIB_FILE
    setTarget(preferred)
  }, [open, target, snapshot.isPending, declaredBibFiles, bibFilePaths])

  // 冲突出现时回到最安全的「跳过」，用户改选后才合并或另存。
  const duplicateKey = duplicate?.entry.key ?? ''
  const duplicateReason = duplicate?.reason ?? ''
  useEffect(() => {
    if (duplicateKey) setStrategy('skip')
  }, [duplicateKey, duplicateReason])

  // 目标文件换到别处时，「合并」不再可用，退回跳过。
  useEffect(() => {
    if (strategy === 'merge' && !mergeAvailable) setStrategy('skip')
  }, [strategy, mergeAvailable])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  useEffect(() => {
    if (!open) {
      setIdentifier('')
      setInputError('')
      setResolved(null)
      setResolveError('')
      setWriteError('')
      setStaleNotice('')
      setFreshOverride(null)
      setCreatedBib('')
      setInsertBibliography(false)
      setSearch('')
      setTarget('')
    }
  }, [open])

  const citationErrorCopy = (error: unknown): string => {
    if (error instanceof FrontendApiError) {
      if (error.status === 404) return '没有查到这篇文献。请确认编号是否完整，或换一个编号再试。'
      if (error.status === 429) {
        setCooldown(60)
        return '试得有点频繁，请等一分钟再试。'
      }
      if (error.status === 400) {
        return '编号看起来不完整。DOI 一般以 10. 开头；arXiv 编号形如 2301.12345 或 hep-th/9901001。'
      }
      // 424/5xx 是服务端或上游故障；别让用户以为是自己断网。
      if (error.status === 424 || (error.status ?? 0) >= 500) {
        return '文献服务暂时不可用。请稍后再试；你的文献库没有被改动。'
      }
      if (error.kind === 'network') return '网络好像断开了。检查网络后再试；你的文献库没有被改动。'
      return '文献服务出了点问题，暂时查不到这篇。请稍后再试。'
    }
    return '文献服务出了点问题，暂时查不到这篇。请稍后再试。'
  }

  const handleResolve = async () => {
    if (resolving || writing || cooldown > 0) return
    // 新一轮查找先清掉上一轮的错误与预览，避免新旧提示同时出现。
    setInputError('')
    setResolveError('')
    setWriteError('')
    setStaleNotice('')
    setFreshOverride(null)
    setCreatedBib('')
    setResolved(null)
    const parsed = classifyIdentifier(identifier)
    if (!parsed) {
      setInputError('编号看起来不完整。DOI 一般以 10. 开头；arXiv 编号形如 2301.12345 或 hep-th/9901001。')
      return
    }
    setResolving(true)
    try {
      const result = await resolveCitation(parsed.value)
      setResolved(result)
      setCiteKey(result.entry.key)
      setStrategy('skip')
      requestAnimationFrame(() => previewTitleRef.current?.focus())
    } catch (error) {
      setResolved(null)
      setResolveError(citationErrorCopy(error))
    } finally {
      setResolving(false)
    }
  }

  const refreshCaches = async (path: string) => {
    await queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    await queryClient.invalidateQueries({ queryKey: latexKeys.content(projectId, path) })
    await queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
    await queryClient.invalidateQueries({ queryKey: reviewKeys.options(projectId) })
    await snapshot.refetch()
  }

  const handleWrite = async () => {
    if (!resolved || writing) return
    const key = citeKey.trim()
    if (!isValidCiteKey(key)) {
      setWriteError('引用键只能用字母、数字和 _ : . - + /，并以字母或数字开头。')
      return
    }
    setWriting(true)
    setWriteError('')
    setStaleNotice('')
    // 没有冲突时不存在「跳过」，一律按新增写入。
    const effectiveStrategy: Strategy = duplicate ? strategy : 'rename'
    try {
      if (effectiveStrategy === 'skip') {
        toast.success('没有改动文献库。')
        setResolved(null)
        setIdentifier('')
        setWriteError('')
        setStaleNotice('')
        return
      }

      const exists = bibFilePaths.includes(target)
      let freshContent = ''
      if (exists) {
        const fresh = await fetchLatexFileContent(projectId, target)
        freshContent = fresh.content
        const known = files.find((file) => file.path === target)?.content ?? ''
        if (freshContent !== known) {
          // 文件在预览后被改过：按最新内容重算，要求用户再确认一次。
          setFreshOverride({ path: target, content: freshContent })
          setStaleNotice('这个文件刚刚在别处更新过，我已按最新内容重新合并，请再确认一次。')
          setStrategy('skip')
          return
        }
      }

      const freshEntries = exists ? parseBibEntries(target, freshContent) : []
      const otherFiles = files.filter((file) => file.path !== target && file.path.toLowerCase().endsWith('.bib'))
      const allEntries = [...otherFiles.flatMap((file) => parseBibEntries(file.path, file.content)), ...freshEntries]
      const freshDuplicate = findBibDuplicate(allEntries, {
        key,
        title: resolved.entry.fields.title ?? '',
        doi: (resolved.entry.fields.doi ?? '').toLowerCase(),
        arxiv: resolved.entry.fields.eprint ?? '',
      })

      let nextContent = freshContent
      let created = false
      if (effectiveStrategy === 'merge') {
        const mergeTarget = freshDuplicate ? freshEntries.find((entry) => entry.key === freshDuplicate.entry.key) : null
        const merged = mergeTarget ? mergeBibEntry(freshContent, mergeTarget, resolved.entry.fields) : null
        if (!merged) {
          setStrategy('rename')
          setWriteError('这条文献的格式比较特殊，没法安全合并。可以换个引用键另存一条。')
          return
        }
        nextContent = merged.content
      } else {
        if (allEntries.some((entry) => entry.key === key)) {
          setWriteError('这个引用键已经被占用了，换一个吧。')
          return
        }
        nextContent = appendEntry(freshContent, withCiteKey(resolved.entry.bibtex, key))
      }

      if (exists) {
        await saveLatexFile(projectId, target, nextContent)
      } else {
        try {
          await createLatexFile(projectId, target, nextContent)
          created = true
        } catch {
          // 并发下同名文件刚被建：回退为更新，避免覆盖别人的内容。
          const fresh = await fetchLatexFileContent(projectId, target)
          await saveLatexFile(projectId, target, appendEntry(fresh.content, withCiteKey(resolved.entry.bibtex, key)))
        }
      }

      toast.success(
        effectiveStrategy === 'merge'
          ? `已合并到 ${key}，只补了空着的字段。`
          : created
            ? `已新建 ${target}。`
            : `已写入 ${target}。`,
      )
      await refreshCaches(target)
      setResolved(null)
      setIdentifier('')
      setFreshOverride(null)
      if (created && !hasMainBibliography) {
        setCreatedBib(target)
        // 首次导入且 main.tex 没有声明时默认勾选，避免用户编译后看到「?」。
        setInsertBibliography(true)
      }
    } catch (error) {
      setWriteError(`${friendlyErrorMessage(error)}；你的文献库没有被改动。`)
    } finally {
      setWriting(false)
    }
  }

  const handleInsertBibliography = async () => {
    const targetBib = createdBib
    const main = files.find((file) => file.path === 'main.tex')
      ?? files.find((file) => file.path.toLowerCase().endsWith('.tex') && /\\documentclass/.test(file.content))
    if (!main || !targetBib) {
      toast.error('main.tex 没有改成，请手动加上 \\bibliography{references}。')
      return
    }
    try {
      const fresh = await fetchLatexFileContent(projectId, main.path)
      const name = targetBib.replace(/\.bib$/i, '')
      const lines = [
        ...(/\\(bibliographystyle|biblatex)\b/.test(fresh.content) ? [] : ['\\bibliographystyle{plain}']),
        `\\bibliography{${name}}`,
      ]
      const block = `${lines.join('\n')}\n`
      const endIndex = fresh.content.lastIndexOf('\\end{document}')
      const content = endIndex >= 0
        ? `${fresh.content.slice(0, endIndex)}${block}${fresh.content.slice(endIndex)}`
        : `${fresh.content}${fresh.content.endsWith('\n') ? '' : '\n'}${block}`
      await saveLatexFile(projectId, main.path, content)
      await refreshCaches(main.path)
      toast.success('已加到 main.tex。')
      setCreatedBib('')
      setInsertBibliography(false)
    } catch {
      toast.error('main.tex 没有改成，请手动加上 \\bibliography{references}。')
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

  const journal = resolved?.entry.fields.journal ?? resolved?.entry.fields.booktitle ?? ''
  const conflictReason = duplicate
    ? { doi: 'DOI 相同', arxiv: 'arXiv 编号相同', title: '标题相同', key: '引用键相同' }[duplicate.reason]
    : ''
  // 「引用键被占用」只在真的要另存一条时才提示；跳过/合并时原引用键本来就存在。
  const keyTakenElsewhere = strategy === 'rename' && takenKeys.has(citeKey.trim())

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!writing) onOpenChange(next) }}>
      <DialogContent
        showCloseButton={!writing}
        onEscapeKeyDown={(event) => { if (writing) event.preventDefault() }}
        onInteractOutside={(event) => { if (writing) event.preventDefault() }}
        className="flex max-h-[90dvh] w-full max-w-[calc(100vw-1rem)] flex-col gap-4 overflow-hidden p-4 sm:max-h-[80dvh] sm:max-w-[720px] sm:p-6 lg:max-w-[880px]"
      >
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <BookMarked className="size-4" /> 文献库
          </DialogTitle>
          <DialogDescription className="text-caption text-muted-foreground">
            从 DOI 或 arXiv 导入文献，也可以查看项目里已有的文献。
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
                  <Label htmlFor="citation-identifier" className="text-caption">DOI 或 arXiv 编号</Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="citation-identifier"
                      value={identifier}
                      onChange={(event) => { setIdentifier(event.target.value); setInputError('') }}
                      onKeyDown={(event) => { if (event.key === 'Enter') void handleResolve() }}
                      placeholder="例如 10.1000/xyz123 或 2301.12345"
                      aria-invalid={Boolean(inputError)}
                      aria-describedby={inputError ? 'citation-identifier-error' : 'citation-identifier-help'}
                      className="min-h-11"
                      autoFocus
                    />
                    <Button
                      type="button"
                      onClick={() => void handleResolve()}
                      disabled={resolving || writing || cooldown > 0}
                      className="min-h-11 shrink-0"
                    >
                      {resolving ? '正在查找…' : cooldown > 0 ? `请等待 ${cooldown} 秒` : '查找文献'}
                    </Button>
                  </div>
                  {inputError ? (
                    <p id="citation-identifier-error" role="alert" className="text-caption text-destructive">{inputError}</p>
                  ) : (
                    <p id="citation-identifier-help" className="text-caption text-muted-foreground">
                      支持期刊论文、会议论文和预印本。粘贴编号即可，不用带网址。
                    </p>
                  )}
                </div>

                {resolveError ? (
                  <div role="alert" className="space-y-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-caption text-destructive">
                    <p className="break-words">{resolveError}</p>
                    <Button type="button" variant="outline" className="min-h-9" onClick={() => void handleResolve()} disabled={cooldown > 0}>
                      <RotateCw className="mr-1.5 size-3.5" /> 重试
                    </Button>
                  </div>
                ) : null}

                {resolved ? (
                  <div className="space-y-3 rounded-lg border border-border/60 p-3">
                    <h4 ref={previewTitleRef} tabIndex={-1} className="text-sm font-semibold outline-none">
                      确认要导入的文献
                    </h4>

                    {duplicate ? (
                      <div className="space-y-2 rounded-md bg-warning/10 p-3">
                        <p className="text-body-sm font-medium text-warning">这篇文献已经在你的文献库里</p>
                        <p className="break-words text-caption text-muted-foreground">
                          在 {duplicate.entry.filePath} 第 {duplicate.entry.line} 行找到了同一篇文献（{conflictReason}）。
                        </p>
                        <SegmentedControl
                          ariaLabel="重复文献的处理方式"
                          size="sm"
                          value={strategy}
                          onValueChange={setStrategy}
                          items={[
                            { value: 'skip', label: '跳过' },
                            ...(mergeAvailable ? [{ value: 'merge' as const, label: '合并' }] : []),
                            { value: 'rename', label: '另存' },
                          ]}
                        />
                        <p className="text-caption text-muted-foreground">
                          {strategy === 'skip'
                            ? '跳过，不重复添加。'
                            : strategy === 'merge'
                              ? '合并信息，保留原来的引用键，只补空着的字段。'
                              : '换个引用键，另存一条。'}
                        </p>
                        {!mergeAvailable && duplicate.entry.filePath !== target ? (
                          <p className="text-caption text-muted-foreground">这条文献在另一个文件里，不能直接合并。可以跳过，或换个引用键另存一条。</p>
                        ) : null}
                      </div>
                    ) : null}

                    <dl className="space-y-1.5 text-caption">
                      <div><dt className="text-muted-foreground">标题</dt><dd className="break-words font-medium">{displayField(resolved.entry.fields.title)}</dd></div>
                      <div><dt className="text-muted-foreground">作者</dt><dd className="break-words">{displayField(resolved.entry.fields.author)}</dd></div>
                      <div><dt className="text-muted-foreground">年份</dt><dd>{displayField(resolved.entry.fields.year)}</dd></div>
                      {journal ? <div><dt className="text-muted-foreground">期刊 / 会议</dt><dd className="break-words">{displayField(journal)}</dd></div> : null}
                    </dl>

                    <div className="space-y-1.5">
                      <Label htmlFor="citation-key" className="text-caption">引用键</Label>
                      <Input
                        id="citation-key"
                        value={citeKey}
                        onChange={(event) => { setCiteKey(event.target.value); setWriteError('') }}
                        onBlur={() => {
                          if (!isValidCiteKey(citeKey.trim())) setWriteError('引用键只能用字母、数字和 _ : . - + /，并以字母或数字开头。')
                          else if ((!duplicate || strategy === 'rename') && takenKeys.has(citeKey.trim())) {
                            setWriteError(`这个引用键已经被占用了，换一个吧。可以试试 ${suggestCiteKey(citeKey.trim(), takenKeys)}。`)
                          }
                        }}
                        aria-invalid={Boolean(writeError)}
                        aria-describedby="citation-key-help"
                        className="min-h-11 font-mono text-[13px]"
                      />
                      <p id="citation-key-help" className="text-caption text-muted-foreground">
                        正文里用 \cite{'{引用键}'} 引用它。可以改成你习惯的写法。
                      </p>
                      {keyTakenElsewhere ? (
                        <p className="text-caption text-destructive">
                          这个引用键已经被占用了，换一个吧。可以试试 {suggestCiteKey(citeKey.trim(), takenKeys)}。
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-caption">保存到</Label>
                      {targetOptions.length > 1 ? (
                        <p className="text-caption text-muted-foreground">项目里有多个参考文献文件，请选择要保存到哪一个。</p>
                      ) : null}
                      <Select value={target} onValueChange={setTarget}>
                        <SelectTrigger className="min-h-11 w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {targetOptions.map((file) => (
                            <SelectItem key={file} value={file}>{file}</SelectItem>
                          ))}
                          {targetOptions.includes(NEW_BIB_FILE) ? null : (
                            <SelectItem value={NEW_BIB_FILE}>新建 {NEW_BIB_FILE}</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    {staleNotice ? (
                      <p role="status" className="rounded-md bg-warning/10 p-2 text-caption text-warning">{staleNotice}</p>
                    ) : null}
                    {writeError ? <p role="alert" className="break-words text-caption text-destructive">{writeError}</p> : null}

                    {/* sticky：预览内容较长时主按钮固定在滚动区底部，不必先手动内滚才点得到。 */}
                    <div className="sticky bottom-0 z-10 -mx-3 flex flex-col gap-2 border-t border-border/60 bg-background/95 px-3 py-2 backdrop-blur sm:flex-row">
                      <Button type="button" onClick={() => void handleWrite()} disabled={writing} className="min-h-11 flex-1">
                        {writing ? '正在写入…' : '写入文献库'}
                      </Button>
                      <Button type="button" variant="ghost" onClick={() => { setResolved(null); setWriteError(''); setStaleNotice('') }} disabled={writing} className="min-h-11">
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}

                {createdBib ? (
                  <div className="space-y-2 rounded-lg border border-border/60 p-3 text-caption">
                    <p className="text-muted-foreground">已新建 {createdBib}。main.tex 里还没有参考文献声明，编译时不会显示文献列表。</p>
                    <label className="flex items-start gap-2">
                      <Checkbox checked={insertBibliography} onCheckedChange={(value) => setInsertBibliography(value === true)} className="mt-0.5" />
                      <span>同时把 \bibliography{'{'}{createdBib.replace(/\.bib$/i, '')}{'}'} 加到 main.tex</span>
                    </label>
                    {insertBibliography ? (
                      <div className="space-y-2">
                        <p className="text-muted-foreground">{'会在 \\end{document} 之前插入：'}</p>
                        <pre className="overflow-x-auto rounded bg-muted/40 p-2 text-[12px]">{hasMainBibliography ? '' : '\\bibliographystyle{plain}\n'}{`\\bibliography{${createdBib.replace(/\.bib$/i, '')}}`}</pre>
                        <Button type="button" className="min-h-11" onClick={() => void handleInsertBibliography()}>确认插入</Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </section>

          <section className="min-w-0 space-y-2 lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 text-left lg:pointer-events-none"
              onClick={() => setListOpen((value) => !value)}
              aria-expanded={listOpen}
            >
              <h3 className="text-sm font-semibold">已有文献（{entries.length}）</h3>
              <span className="text-caption text-muted-foreground lg:hidden">{listOpen ? '收起' : '展开'}</span>
            </button>

            {snapshot.isPending ? (
              <p className="text-caption text-muted-foreground">正在读取项目文件…</p>
            ) : snapshot.error ? (
              <div className="space-y-2">
                <p className="text-caption text-destructive">文献列表没有读出来。</p>
                <Button type="button" variant="outline" className="min-h-9" onClick={() => void snapshot.refetch()}>重试</Button>
              </div>
            ) : (
              <div className={listOpen ? 'space-y-2 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col' : 'hidden lg:flex lg:min-h-0 lg:flex-1 lg:flex-col'}>
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="搜索引用键、标题或作者"
                  className="min-h-10 shrink-0"
                  aria-label="搜索引用键、标题或作者"
                />
                {snapshot.data?.truncated ? (
                  <p className="text-caption text-muted-foreground">
                    项目较大，文献库只读取了前 {snapshot.data.files.length} 个文件，可能漏掉重复文献。
                  </p>
                ) : null}
                {entries.length === 0 ? (
                  isGuest ? (
                    <p className="text-caption text-muted-foreground">登录后可以导入文献；现在还没有可显示的文献。</p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-caption text-muted-foreground">还没有文献。导入第一篇后，这里会显示它。</p>
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-9"
                        onClick={() => document.getElementById('citation-identifier')?.focus()}
                      >
                        导入第一篇文献
                      </Button>
                    </div>
                  )
                ) : filtered.length === 0 ? (
                  <p className="text-caption text-muted-foreground">没有找到匹配的文献。</p>
                ) : (
                  <ul className="min-h-0 divide-y divide-border/60 overflow-y-auto">
                    {filtered.map((entry) => (
                      <li key={`${entry.filePath}:${entry.start}`} className="space-y-1 py-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="break-all font-mono text-[12px] font-medium">{entry.key}</p>
                            <p className="line-clamp-2 break-words text-body-sm">{entry.fields.title ?? ''}</p>
                            <p className="truncate text-caption text-muted-foreground">
                              {[entry.fields.author, entry.fields.year].filter(Boolean).join(' · ')}
                            </p>
                            <p className="break-all text-caption text-muted-foreground">{entry.filePath} 第 {entry.line} 行</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button type="button" variant="ghost" size="icon-sm" aria-label={`复制引用键 ${entry.key}`} onClick={() => void handleCopy(entry.key)}>
                              <Copy className="size-3.5" />
                            </Button>
                            <Button asChild variant="ghost" size="icon-sm">
                              <Link
                                to="/project/$projectId/writing"
                                params={{ projectId }}
                                search={{ file: entry.filePath, line: entry.line }}
                                aria-label={`在撰写页打开 ${entry.key}`}
                                onClick={() => onOpenChange(false)}
                              >
                                <ExternalLink className="size-3.5" />
                              </Link>
                            </Button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        </div>

        <p className="shrink-0 text-caption text-muted-foreground">
          <Check className="mr-1 inline size-3" />
          文献信息来自 Crossref 与 arXiv，导入前请自己核对标题、作者与年份。
        </p>
      </DialogContent>
    </Dialog>
  )
}
