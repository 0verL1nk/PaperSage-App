import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BookMarked, Copy, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { projectSnapshotKey, useProjectSnapshot } from '@/hooks/use-project-snapshot'
import { latexKeys } from '@/lib/query-keys'
import {
  appendBibEntry, collectBibEntries, findBibConflicts, formatAuthors,
  insertMissingFields, parseBibtex, uniqueCiteKey, type BibConflict,
} from '@/lib/latex/bibtex'
import { declaredBibFiles } from '@/lib/latex/preflight'
import { citationErrorMessage, resolveCitation, type CitationResolveResult } from '@/services/citations-api'
import { createLatexFile, fetchLatexFileContent, saveLatexFile } from '@/services/latex-api'
import { useSessionStore } from '@/store'
import { cn } from '@/lib/utils'

type Strategy = 'skip' | 'merge' | 'rename'

const CITE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_:.\-+/]{0,63}$/

const CONFLICT_REASON: Record<string, string> = {
  doi: 'DOI 相同',
  arxiv: 'arXiv 编号相同',
  title: '标题相同',
  citekey: '引用键相同',
}

function conflictSignature(conflicts: BibConflict[]): string {
  return conflicts
    .map((conflict) => `${conflict.kind}:${conflict.entry.filePath}:${conflict.entry.start}`)
    .sort()
    .join('|')
}

function invalidateAfterWrite(queryClient: ReturnType<typeof useQueryClient>, projectId: string, target: string) {
  void queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
  void queryClient.invalidateQueries({ queryKey: latexKeys.content(projectId, target) })
  void queryClient.invalidateQueries({ queryKey: projectSnapshotKey(projectId) })
}

export function CitationLibraryDialog({
  open, onOpenChange, projectId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
}) {
  const isGuest = useSessionStore((state) => state.isGuest)
  const queryClient = useQueryClient()
  const snapshot = useProjectSnapshot(projectId)
  const files = useMemo(() => snapshot.data?.files ?? [], [snapshot.data])
  const bibEntries = useMemo(() => collectBibEntries(files).entries, [files])
  const bibFiles = useMemo(
    () => [...new Set(files.filter((file) => file.path.toLowerCase().endsWith('.bib')).map((file) => file.path))],
    [files],
  )
  const declared = useMemo(() => declaredBibFiles(files), [files])
  const mainFile = files.find((file) => file.path === 'main.tex')
  const mainHasDeclaration = declared.length > 0

  const [identifier, setIdentifier] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [cooldownUntil, setCooldownUntil] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [preview, setPreview] = useState<CitationResolveResult | null>(null)
  const [citeKey, setCiteKey] = useState('')
  const [target, setTarget] = useState('')
  const [strategy, setStrategy] = useState<Strategy>('skip')
  const [changedNotice, setChangedNotice] = useState(false)
  const [writeError, setWriteError] = useState('')
  const [writing, setWriting] = useState(false)
  const [insertBibliography, setInsertBibliography] = useState(false)
  const [search, setSearch] = useState('')
  const [listExpanded, setListExpanded] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const freshRef = useRef<{ target: string; content: string; exists: boolean } | null>(null)

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [cooldownUntil])
  const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - nowTick) / 1000))

  useEffect(() => {
    if (!open) {
      setPreview(null)
      setIdentifier('')
      setError('')
      setWriteError('')
      setChangedNotice(false)
      freshRef.current = null
      return
    }
    setTarget((current) => current || declared[0] || bibFiles[0] || 'references.bib')
  }, [open, declared, bibFiles])

  const targetOptions = useMemo(() => {
    const options = [...declared, ...bibFiles]
    if (target) options.push(target)
    if (options.length === 0) options.push('references.bib')
    return [...new Set(options)]
  }, [declared, bibFiles, target])

  const candidate = useMemo(() => preview ? {
    doi: preview.kind === 'doi' ? preview.value : undefined,
    arxivId: preview.kind === 'arxiv' ? preview.value : undefined,
    title: preview.entry.fields.title,
    key: citeKey,
  } : null, [preview, citeKey])
  const conflicts = useMemo(() => candidate ? findBibConflicts(bibEntries, candidate) : [], [bibEntries, candidate])
  const targetConflict = conflicts.find((conflict) => conflict.entry.filePath === target)
  const canMerge = Boolean(targetConflict)
  const targetIsNew = Boolean(target) && !bibFiles.includes(target)
  const keyTaken = Boolean(citeKey) && bibEntries.some((entry) => entry.key.toLowerCase() === citeKey.toLowerCase())
  const citeKeyValid = CITE_KEY_RE.test(citeKey)
  const suggestedKey = keyTaken ? uniqueCiteKey(citeKey, new Set(bibEntries.map((entry) => entry.key.toLowerCase()))) : citeKey

  useEffect(() => {
    if (strategy === 'merge' && !canMerge) setStrategy('skip')
  }, [strategy, canMerge])

  const normalizedSearch = search.trim().toLowerCase()
  const filteredEntries = normalizedSearch
    ? bibEntries.filter((entry) => `${entry.key} ${entry.title} ${entry.authors.join(' ')}`.toLowerCase().includes(normalizedSearch))
    : bibEntries

  async function handleResolve() {
    if (isGuest) return
    const trimmed = identifier.trim()
    if (!trimmed) {
      setError('请输入 DOI 或 arXiv 编号。')
      return
    }
    setLoading(true)
    setError('')
    setWriteError('')
    setChangedNotice(false)
    freshRef.current = null
    try {
      const result = await resolveCitation(trimmed)
      setPreview(result)
      setCiteKey(result.entry.key)
      setStrategy('skip')
      setTarget((current) => current || declared[0] || bibFiles[0] || 'references.bib')
    } catch (resolveError) {
      const mapped = citationErrorMessage(resolveError)
      setError(mapped.message)
      if (mapped.rateLimited) setCooldownUntil(Date.now() + 60_000)
    } finally {
      setLoading(false)
    }
  }

  async function handleWrite() {
    if (!preview || !target) return
    if (!citeKeyValid) {
      setWriteError('引用键只能用字母、数字和 _ : . - + /，并以字母或数字开头。')
      return
    }
    setWriting(true)
    setWriteError('')
    try {
      let fresh = freshRef.current
      if (!changedNotice || !fresh || fresh.target !== target) {
        let content = ''
        let exists = true
        try {
          content = (await fetchLatexFileContent(projectId, target)).content
        } catch {
          exists = false
        }
        fresh = { target, content, exists }
        freshRef.current = fresh
        const freshEntries = exists ? parseBibtex(content, target).entries : []
        const allEntries = [...bibEntries.filter((entry) => entry.filePath !== target), ...freshEntries]
        const freshConflicts = findBibConflicts(allEntries, candidate ?? {})
        if (exists && conflictSignature(freshConflicts) !== conflictSignature(conflicts)) {
          setChangedNotice(true)
          setWriteError('这个文件刚刚在别处更新过，我已按最新内容重新合并，请再确认一次。')
          return
        }
      }
      if (!fresh) {
        setWriteError('没有保存成功，请重试；你的文献库没有被改动。')
        return
      }

      const freshParsed = fresh.exists ? parseBibtex(fresh.content, target) : { entries: [] }
      const allEntries = [...bibEntries.filter((entry) => entry.filePath !== target), ...freshParsed.entries]
      const freshConflicts = findBibConflicts(allEntries, candidate ?? {})
      const freshTargetConflict = freshConflicts.find((conflict) => conflict.entry.filePath === target)

      if (freshConflicts.length > 0 && strategy === 'skip') {
        toast.info('没有改动文献库。')
        return
      }

      let nextContent = fresh.content
      let resultKey = citeKey
      let merged = false
      if (strategy === 'merge') {
        if (!freshTargetConflict) {
          setWriteError('这条文献在另一个文件里，不能直接合并。可以跳过，或换个引用键另存一条。')
          return
        }
        const mergedContent = insertMissingFields(fresh.content, freshTargetConflict.entry, preview.entry.fields)
        if (mergedContent === null) {
          setWriteError('这条文献的格式比较特殊，没法安全合并。可以换个引用键另存一条。')
          return
        }
        nextContent = mergedContent
        resultKey = freshTargetConflict.entry.key
        merged = true
      } else {
        const used = new Set(allEntries.map((entry) => entry.key.toLowerCase()))
        resultKey = uniqueCiteKey(citeKey || preview.entry.key, used)
        const entryText = preview.entry.bibtex.replace(`{${preview.entry.key},`, `{${resultKey},`)
        nextContent = appendBibEntry(fresh.content, entryText)
      }

      if (fresh.exists) {
        await saveLatexFile(projectId, target, nextContent)
      } else {
        try {
          await createLatexFile(projectId, target, nextContent)
        } catch {
          await saveLatexFile(projectId, target, nextContent)
        }
      }

      let inserted = false
      if (insertBibliography && mainFile && !mainHasDeclaration) {
        try {
          const main = await fetchLatexFileContent(projectId, mainFile.path)
          const end = main.content.lastIndexOf('\\end{document}')
          if (end >= 0) {
            const style = main.content.includes('\\bibliographystyle') ? '' : '\\bibliographystyle{plain}\n'
            const stem = target.replace(/\.bib$/i, '')
            await saveLatexFile(projectId, mainFile.path, `${main.content.slice(0, end)}${style}\\bibliography{${stem}}\n${main.content.slice(end)}`)
            inserted = true
          }
        } catch {
          toast.error('main.tex 没有改成，请手动加上 \\bibliography{references}。')
        }
      }

      invalidateAfterWrite(queryClient, projectId, target)
      void snapshot.refetch()
      toast.success(merged ? `已合并到 ${resultKey}，只补了空着的字段。` : `已写入 ${target}。`)
      if (inserted) toast.success('已加到 main.tex。')
      setPreview(null)
      setIdentifier('')
      setChangedNotice(false)
      setInsertBibliography(false)
      freshRef.current = null
    } catch {
      setWriteError('没有保存成功，请重试；你的文献库没有被改动。')
    } finally {
      setWriting(false)
    }
  }

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key)
      toast.success(`已复制 ${key}。`)
    } catch {
      toast.error('复制没有成功，请手动选中引用键。')
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!writing) onOpenChange(next) }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-[880px] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base"><BookMarked className="size-4" />文献库</DialogTitle>
          <DialogDescription>从 DOI 或 arXiv 导入文献，也可以查看项目里已有的文献。</DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
          <section className="min-w-0 space-y-3">
            <h2 className="text-sm font-semibold">导入文献</h2>
            {isGuest ? (
              <div className="rounded-xl border border-border/60 bg-muted/30 p-4 text-sm text-muted-foreground">
                <p>登录后可以从 DOI 或 arXiv 导入文献。</p>
                <Button asChild className="mt-3 min-h-[44px]">
                  <a href="/auth">去登录</a>
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="citation-identifier">DOI 或 arXiv 编号</Label>
                <Input
                  id="citation-identifier"
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  placeholder="例如 10.1000/xyz123 或 2301.12345"
                  aria-invalid={Boolean(error)}
                  onKeyDown={(event) => { if (event.key === 'Enter') void handleResolve() }}
                />
                <p className="text-xs leading-5 text-muted-foreground">支持期刊论文、会议论文和预印本。粘贴编号即可，不用带网址。</p>
                {error ? <p role="alert" className="rounded-lg bg-destructive/5 px-2 py-1.5 text-xs text-destructive">{error}</p> : null}
                {cooldownLeft > 0 ? <p className="text-xs text-muted-foreground">请等 {cooldownLeft} 秒再试。</p> : null}
                <Button type="button" className="min-h-[44px] w-full" onClick={() => void handleResolve()} disabled={loading || cooldownLeft > 0}>
                  {loading ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : <Search className="mr-2 size-4" />}
                  {loading ? '正在查找…' : '查找文献'}
                </Button>
              </div>
            )}

            {preview ? (
              <div className="space-y-3 rounded-xl border border-border/60 p-3">
                <h3 className="text-sm font-semibold" tabIndex={-1}>确认要导入的文献</h3>
                <dl className="space-y-1.5 text-xs">
                  <div><dt className="text-muted-foreground">标题</dt><dd className="break-words">{preview.entry.fields.title}</dd></div>
                  <div><dt className="text-muted-foreground">作者</dt><dd className="break-words">{formatAuthors((preview.entry.fields.author ?? '').split(/\s+and\s+/).filter(Boolean))}</dd></div>
                  <div className="flex gap-4">
                    <div><dt className="text-muted-foreground">年份</dt><dd>{preview.entry.fields.year ?? '—'}</dd></div>
                    <div className="min-w-0"><dt className="text-muted-foreground">期刊 / 会议</dt><dd className="break-words">{preview.entry.fields.journal ?? preview.entry.fields.booktitle ?? preview.entry.fields.howpublished ?? '—'}</dd></div>
                  </div>
                </dl>

                <div className="space-y-1">
                  <Label htmlFor="citation-key">引用键</Label>
                  <Input id="citation-key" value={citeKey} onChange={(event) => setCiteKey(event.target.value)} aria-invalid={!citeKeyValid || keyTaken} />
                  <p className="text-xs leading-5 text-muted-foreground">正文里用 \cite{'{引用键}'} 引用它。可以改成你习惯的写法。</p>
                  {!citeKeyValid ? <p role="alert" className="text-xs text-destructive">引用键只能用字母、数字和 _ : . - + /，并以字母或数字开头。</p> : null}
                  {citeKeyValid && keyTaken ? <p role="alert" className="text-xs text-destructive">这个引用键已经被占用了，换一个吧。可以用 {suggestedKey}。</p> : null}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="citation-target">保存到</Label>
                  <select
                    id="citation-target"
                    value={target}
                    onChange={(event) => { setTarget(event.target.value); setChangedNotice(false); freshRef.current = null }}
                    className="min-h-[44px] w-full rounded-lg border border-border/60 bg-background px-2 text-sm"
                  >
                    {targetOptions.map((option) => (
                      <option key={option} value={option}>{bibFiles.includes(option) ? option : `新建 ${option}`}</option>
                    ))}
                  </select>
                  {targetOptions.length > 1 ? <p className="text-xs text-muted-foreground">项目里有多个参考文献文件，请选择要保存到哪一个。</p> : null}
                </div>

                {conflicts.length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                    <p className="text-xs font-semibold">这篇文献已经在你的文献库里</p>
                    {conflicts.map((conflict) => (
                      <p key={`${conflict.entry.filePath}:${conflict.entry.start}`} className="break-words text-xs text-muted-foreground">
                        在 {conflict.entry.filePath} 第 {conflict.entry.line} 行找到了同一篇文献（{CONFLICT_REASON[conflict.kind] ?? conflict.kind}）。
                      </p>
                    ))}
                    <div className="space-y-1.5 text-xs">
                      <label className="flex min-h-[32px] items-center gap-2"><input type="radio" name="strategy" checked={strategy === 'skip'} onChange={() => setStrategy('skip')} />跳过，不重复添加</label>
                      <label className={cn('flex min-h-[32px] items-center gap-2', !canMerge && 'opacity-50')}>
                        <input type="radio" name="strategy" disabled={!canMerge} checked={strategy === 'merge'} onChange={() => setStrategy('merge')} />
                        合并信息，保留原来的引用键，只补空着的字段
                      </label>
                      <label className="flex min-h-[32px] items-center gap-2"><input type="radio" name="strategy" checked={strategy === 'rename'} onChange={() => setStrategy('rename')} />换个引用键，另存一条</label>
                      {!canMerge ? <p className="text-muted-foreground">这条文献在另一个文件里，不能直接合并。可以跳过，或换个引用键另存一条。</p> : null}
                    </div>
                  </div>
                ) : null}

                {targetIsNew && mainFile && !mainHasDeclaration ? (
                  <div className="space-y-1 rounded-lg bg-muted/30 p-3 text-xs">
                    <label className="flex min-h-[44px] items-start gap-2">
                      <Checkbox checked={insertBibliography} onCheckedChange={(value) => setInsertBibliography(value === true)} />
                      <span>同时把 \bibliography{target.replace(/\.bib$/i, '')} 加到 main.tex</span>
                    </label>
                    {insertBibliography ? (
                      <div className="whitespace-pre-wrap rounded bg-background/60 p-2 font-mono text-[11px] leading-5">
                        {`会在 \\end{document} 之前插入：\n${mainFile.content.includes('\\bibliographystyle') ? '' : '\\bibliographystyle{plain}\n'}\\bibliography{${target.replace(/\.bib$/i, '')}}`}
                      </div>
                    ) : null}
                    <p className="text-muted-foreground">已新建 {target}。main.tex 里还没有参考文献声明，编译时不会显示文献列表。</p>
                  </div>
                ) : null}

                {changedNotice ? <p role="status" className="rounded-lg bg-amber-500/10 px-2 py-1.5 text-xs text-amber-800 dark:text-amber-200">这个文件刚刚在别处更新过，我已按最新内容重新合并，请再确认一次。</p> : null}
                {writeError ? <p role="alert" className="rounded-lg bg-destructive/5 px-2 py-1.5 text-xs text-destructive">{writeError}</p> : null}

                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" className="min-h-[44px] flex-1" onClick={() => void handleWrite()} disabled={writing || !citeKeyValid}>
                    {writing ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : null}
                    {writing ? '正在写入…' : '写入文献库'}
                  </Button>
                  <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setPreview(null)} disabled={writing}>取消</Button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="min-w-0 space-y-2 border-t border-border/40 pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
            <button
              type="button"
              className="flex min-h-[44px] w-full items-center justify-between text-left text-sm font-semibold lg:pointer-events-none"
              onClick={() => setListExpanded((value) => !value)}
              aria-expanded={listExpanded}
            >
              <span>已有文献（{bibEntries.length}）</span>
              <span className="text-xs text-primary lg:hidden">{listExpanded ? '收起' : '展开'}</span>
            </button>
            <div className={cn('space-y-2', listExpanded ? 'block' : 'hidden', 'lg:block')}>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索引用键、标题或作者" className="pl-7" />
              </div>
              {snapshot.isPending ? (
                <p className="flex items-center gap-2 py-4 text-xs text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />正在读取文献…</p>
              ) : snapshot.error ? (
                <div role="alert" className="space-y-2 rounded-lg bg-destructive/5 p-3 text-xs text-destructive">
                  <p>文献列表没有读出来。</p>
                  <Button type="button" variant="outline" size="sm" className="min-h-[44px]" onClick={() => void snapshot.refetch()}><RefreshCw className="mr-1.5 size-3.5" />重试</Button>
                </div>
              ) : bibEntries.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground">还没有文献。导入第一篇后，这里会显示它。</p>
              ) : filteredEntries.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">没有找到匹配的文献。</p>
              ) : (
                <ul className="max-h-[38dvh] space-y-1 overflow-y-auto pr-1">
                  {filteredEntries.map((entry) => {
                    const selected = selectedKey === `${entry.filePath}:${entry.start}`
                    return (
                      <li key={`${entry.filePath}:${entry.start}`} className="rounded-lg border border-border/40">
                        <button
                          type="button"
                          className="flex min-h-[44px] w-full flex-col items-start gap-0.5 px-2.5 py-2 text-left"
                          onClick={() => setSelectedKey(selected ? null : `${entry.filePath}:${entry.start}`)}
                        >
                          <span className="flex w-full items-center gap-2">
                            <span className="truncate font-mono text-xs font-semibold">{entry.key}</span>
                            {entry.year ? <Badge variant="secondary" className="font-normal">{entry.year}</Badge> : null}
                          </span>
                          <span className="line-clamp-2 break-words text-xs text-muted-foreground">{entry.title || '（没有标题）'}</span>
                          <span className="text-[11px] text-muted-foreground">{entry.filePath}:{entry.line}</span>
                        </button>
                        {selected ? (
                          <div className="flex flex-wrap gap-1 border-t border-border/40 px-2 py-1">
                            <Button type="button" variant="ghost" size="sm" className="h-9 gap-1 text-xs" onClick={() => void copyKey(entry.key)}><Copy className="size-3" />复制引用键</Button>
                            <Button asChild variant="ghost" size="sm" className="h-9 text-xs">
                              <Link to="/project/$projectId/writing" params={{ projectId }} search={{ file: entry.filePath, line: entry.line }} onClick={() => onOpenChange(false)}>在撰写页打开</Link>
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
              {snapshot.data?.truncated ? (
                <p className="text-[11px] leading-5 text-muted-foreground">项目较大，文献库只读取了前 {files.length} 个文件，可能漏掉重复文献。</p>
              ) : null}
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
