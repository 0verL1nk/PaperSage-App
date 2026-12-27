import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { BookMarked, LoaderCircle, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { friendlyErrorMessage, isFrontendApiError } from '@/services/errors'
import {
  useCreateEntry,
  useCreatePack,
  useDeleteEntry,
  useDeletePack,
  useNormEntries,
  useNormEntry,
  useNormPacks,
  useUpdateEntry,
} from '@/services/norms-api'
import {
  bindingLabel,
  scenarioLabel,
  type NormBinding,
  type NormEntryDetail,
  type NormEntryInput,
  type NormPack,
  type NormScenario,
} from '@/types/norms'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { useSessionStore } from '@/store'

const SCENARIOS: NormScenario[] = ['undergraduate_thesis', 'intro_paper', 'all']
const BINDINGS: NormBinding[] = ['must', 'should', 'recommended']

// 与后端 entryCodePattern 保持一致；前端先拦一次，避免提交后才看到唯一一条错误。
const ENTRY_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,59}$/
const REQUIRED_ENTRY_FIELDS = ['title', 'code', 'category', 'ruleText', 'sourceRef'] as const

function validateEntryDraft(draft: NormEntryInput): Partial<Record<(typeof REQUIRED_ENTRY_FIELDS)[number], string>> {
  const errors: Partial<Record<(typeof REQUIRED_ENTRY_FIELDS)[number], string>> = {}
  if (!draft.title.trim()) errors.title = '请填写条目标题'
  if (!draft.code.trim()) errors.code = '请填写条目编号'
  else if (!ENTRY_CODE_PATTERN.test(draft.code.trim())) {
    errors.code = '条目编号只能用字母、数字、点、下划线和连字符，2—60 位且以字母或数字开头'
  }
  if (!draft.category.trim()) errors.category = '请填写分类'
  if (!draft.ruleText.trim()) errors.ruleText = '请写清这条规范要求什么'
  if (!draft.sourceRef.trim()) errors.sourceRef = '请填写来源出处，方便日后核对'
  return errors
}

const emptyDraft = (packId: string, scenario: NormScenario): NormEntryInput => ({
  packId,
  code: '',
  category: '格式排版',
  ruleKind: 'user',
  binding: 'should',
  scenario,
  tags: [],
  title: '',
  ruleText: '',
  applicableSections: [],
  sourceRef: '',
  sourceQuote: '',
})

/** 游客不挂载规范查询：规范库是账号能力，未登录时只给登录引导。 */
export function NormsPage() {
  const isGuest = useSessionStore((state) => state.isGuest)
  return isGuest ? <GuestNormsGate /> : <NormsLibrary />
}

function GuestNormsGate() {
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-[12px] p-[16px] sm:gap-4 sm:p-5">
      {/* 整页已经是登录引导，右上角再放一个置灰的「新建规范包」只会让人以为坏了。 */}
      <NormsPageHeader />

      <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
        <div className="relative h-[104px] w-[92px]" aria-hidden="true">
          <span className="absolute inset-x-2 top-0 h-full rotate-3 rounded-xl border border-border bg-card" />
          <span className="absolute inset-x-1 top-1 h-full -rotate-2 rounded-xl border border-border bg-card" />
          <img src="/art/book-5.webp" alt="" className="relative size-full rounded-xl object-cover shadow-sm ring-1 ring-black/5" />
        </div>
        <h2 className="mt-7 text-[22px] font-semibold tracking-[-0.02em] text-foreground">登录后使用规范库</h2>
        <p className="mt-2 max-w-sm text-body-sm leading-6 text-muted-foreground">
          在不同项目中选择并复用写作规范。
        </p>
        <Button asChild className="mt-6 min-h-[44px] px-6">
          <Link to="/auth">登录</Link>
        </Button>
      </div>
    </div>
  )
}

function NormsPageHeader({ action }: { action?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">学术规范</p>
        <h1 className="mt-1 text-xl font-semibold tracking-tight sm:text-2xl">规范库</h1>
        <p className="mt-1 text-sm text-muted-foreground">管理内置与自建学术规范</p>
      </div>
      {action}
    </header>
  )
}

/** 规范包标识只用于内部唯一性，学生不需要理解；随机生成并保证符合后端 3–80 位规则。 */
function newPackKey() {
  return `pack-${crypto.randomUUID().slice(0, 8)}`
}

function NormsLibrary() {
  const isMobile = useIsMobile()
  const packs = useNormPacks()
  const [packId, setPackId] = useState('')
  const [keyword, setKeyword] = useState('')
  const [scenario, setScenario] = useState<NormScenario | ''>('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ entryId?: string; value: NormEntryInput; expectedVersion?: number } | null>(null)
  const [packDraft, setPackDraft] = useState<{ key: string; name: string; scenario: NormScenario } | null>(null)

  const entries = useNormEntries({
    packId: packId || undefined,
    q: keyword.trim() || undefined,
    scenario: scenario || undefined,
    pageSize: 50,
  })
  const createEntry = useCreateEntry()
  const updateEntry = useUpdateEntry()
  const deleteEntry = useDeleteEntry()
  const createPack = useCreatePack()
  const deletePack = useDeletePack()

  const selectedPack: NormPack | undefined = (packs.data ?? []).find((pack) => pack.id === packId)
  const editablePack = Boolean(selectedPack && !selectedPack.isBuiltin)
  const mutationError = createEntry.error ?? updateEntry.error ?? deleteEntry.error ?? createPack.error ?? deletePack.error

  const startCreate = () => {
    if (!selectedPack || selectedPack.isBuiltin) return
    setDraft({ value: emptyDraft(selectedPack.id, selectedPack.scenario) })
  }

  const startEdit = (entry: NormEntryDetail) => {
    setDetailId(null)
    setDraft({
      entryId: entry.id,
      expectedVersion: entry.version,
      value: {
        packId: entry.packId,
        code: entry.code,
        category: entry.category,
        ruleKind: entry.ruleKind,
        binding: entry.binding,
        scenario: entry.scenario,
        sortOrder: entry.sortOrder,
        tags: entry.tags,
        title: entry.title,
        ruleText: entry.ruleText,
        rationale: entry.rationale,
        applicableSections: entry.applicableSections,
        sourceRef: entry.sourceRef,
        sourceQuote: entry.sourceQuote,
        sourceUrl: entry.sourceUrl,
      },
    })
  }

  const submitDraft = () => {
    if (!draft) return
    const done = () => setDraft(null)
    if (draft.entryId) {
      updateEntry.mutate(
        { entryId: draft.entryId, expectedVersion: draft.expectedVersion ?? 1, ...draft.value },
        { onSuccess: done },
      )
    } else {
      createEntry.mutate(draft.value, { onSuccess: done })
    }
  }

  // 标识是隐藏字段，碰撞时用户无法自行修改，所以命中唯一冲突就换一个重试一次。
  const submitPack = (value: { key: string; name: string; scenario: NormScenario }, retried = false) => {
    createPack.mutate(
      { key: value.key, name: value.name.trim(), scenario: value.scenario },
      {
        onSuccess: (created) => {
          setPackDraft(null)
          // 建完立刻切到新包：否则停在「全部规范包」，「新增条目」仍是禁用的，
          // 用户会以为刚建的包不能加条目。
          setPackId(created.id)
        },
        onError: (error) => {
          if (!retried && isFrontendApiError(error) && error.status === 409) {
            submitPack({ ...value, key: newPackKey() }, true)
          }
        },
      },
    )
  }

  // 手机端用一行横向 pill 替代 240px 高的规范包卡片；两种布局共用同一份列表内容。
  const packOptions = packs.isLoading ? (
    <p role="status" className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
      <LoaderCircle className="size-3.5 animate-spin" />正在读取…
    </p>
  ) : packs.error ? (
    <div role="alert" className="space-y-2 px-2 py-3 text-xs text-muted-foreground">
      <p>读取失败：{friendlyErrorMessage(packs.error)}</p>
      <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => void packs.refetch()}>重试</Button>
    </div>
  ) : (
    <>
      <PackButton compact={isMobile} active={packId === ''} onClick={() => setPackId('')} name="全部规范包" meta="内置与自建" />
      {(packs.data ?? []).map((pack) => (
        <PackButton
          key={pack.id}
          compact={isMobile}
          active={packId === pack.id}
          onClick={() => setPackId(pack.id)}
          name={pack.name}
          meta={`${pack.isBuiltin ? '内置' : '自建'} · ${pack.entryCount} 条 · ${scenarioLabel(pack.scenario)}`}
        />
      ))}
    </>
  )

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-[12px] overflow-y-auto p-[16px] sm:gap-4 sm:p-5 lg:h-full lg:min-h-0 lg:overflow-hidden">
      <NormsPageHeader
        action={
          <Button className="min-h-[44px]" onClick={() => setPackDraft({ key: newPackKey(), name: '', scenario: 'undergraduate_thesis' })}>
            <Plus className="size-4" />新建规范包
          </Button>
        }
      />

      {mutationError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {friendlyErrorMessage(mutationError)}
        </p>
      )}

      <div className="grid gap-[12px] sm:gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[260px_minmax(0,1fr)]">
        {isMobile ? (
          <div role="group" aria-label="规范包" className="-mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto no-scrollbar px-1">
            {packOptions}
          </div>
        ) : (
          <Card className="max-h-64 overflow-y-auto rounded-2xl border-border/50 shadow-sm lg:max-h-none lg:min-h-0">
            <CardHeader className="px-4 pb-2 pt-4">
              <CardTitle className="flex items-center gap-2 text-sm"><BookMarked className="size-4 text-primary" />规范包</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 px-2 pb-4">
              {packOptions}
            </CardContent>
          </Card>
        )}

        <Card className="flex flex-col rounded-2xl border-border/50 shadow-sm lg:min-h-0">
          {/* 单列显式 minmax(0,1fr)：否则横滚筛选行的 max-content 会把整列撑出卡片 */}
          <CardHeader className="grid-cols-[minmax(0,1fr)] gap-3 px-4 pb-2 pt-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm">{selectedPack ? selectedPack.name : '全部条目'}</CardTitle>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  className="min-h-[44px]"
                  disabled={!editablePack}
                  title={editablePack ? undefined : '内置规范只读；先新建自己的规范包再添加条目'}
                  onClick={startCreate}
                >
                  <Plus className="size-4" />新增条目
                </Button>
                {selectedPack && !selectedPack.isBuiltin && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-[44px]"
                    disabled={deletePack.isPending}
                    onClick={() => {
                      if (window.confirm(`删除规范包「${selectedPack.name}」？包内条目会一并删除；已被项目采用的包不能删除。`)) {
                        deletePack.mutate(selectedPack.id, { onSuccess: () => setPackId('') })
                      }
                    }}
                  >
                    <Trash2 className="size-4" />删除规范包
                  </Button>
                )}
              </div>
            </div>
            <CardDescription>
              {editablePack ? '自建包可编辑条目' : '内置规范只读，点击查看详情'}
            </CardDescription>
            <div className="flex min-w-0 flex-col gap-2">
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜标题、编号或出处"
                aria-label="搜索规范条目"
                className="min-h-[44px]"
              />
              <div className="flex w-full min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar" role="group" aria-label="按场景筛选">
                <Button size="sm" variant={scenario === '' ? 'default' : 'outline'} className="min-h-[44px]" onClick={() => setScenario('')}>全部场景</Button>
                {SCENARIOS.map((item) => (
                  <Button key={item} size="sm" variant={scenario === item ? 'default' : 'outline'} className="min-h-[44px]" onClick={() => setScenario(item)}>
                    {scenarioLabel(item)}
                  </Button>
                ))}
              </div>
            </div>
          </CardHeader>

          <CardContent className="px-4 pb-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
            {entries.isLoading ? (
              <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />正在读取规范条目…
              </p>
            ) : entries.error ? (
              <div role="alert" className="space-y-2 py-6 text-sm text-muted-foreground">
                <p className="flex items-center gap-2"><TriangleAlert className="size-4" />读取失败：{friendlyErrorMessage(entries.error)}</p>
                <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => void entries.refetch()}>
                  <RefreshCw className="size-4" />重试
                </Button>
              </div>
            ) : (entries.data?.items.length ?? 0) === 0 ? (
              <p className="py-8 text-center text-sm leading-6 text-muted-foreground">
                {keyword.trim() || scenario
                  ? '无匹配条目，请调整筛选条件'
                  : selectedPack
                    ? '暂无条目，点击「新增条目」添加'
                    : '暂无规范条目'}
              </p>
            ) : (
              <ul className="space-y-2">
                {(entries.data?.items ?? []).map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => setDetailId(entry.id)}
                      className="min-h-[44px] w-full rounded-xl border border-border/60 p-3 text-left transition-colors hover:bg-muted/40"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium leading-5">{entry.title}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {entry.packName} · {entry.category}
                          </p>
                        </div>
                        <Badge variant={entry.binding === 'must' ? 'default' : 'outline'} className="font-normal">
                          {bindingLabel(entry.binding)}
                        </Badge>
                      </div>
                      <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">{entry.ruleText}</p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <EntryDetailSheet
        entryId={detailId}
        onClose={() => setDetailId(null)}
        onEdit={startEdit}
        onDelete={(entryId) => {
          if (window.confirm('删除这条规范？删除后无法恢复。')) {
            deleteEntry.mutate(entryId, { onSuccess: () => setDetailId(null) })
          }
        }}
        busy={deleteEntry.isPending}
      />

      {draft && (
        <EntryEditor
          draft={draft.value}
          editing={Boolean(draft.entryId)}
          busy={createEntry.isPending || updateEntry.isPending}
          error={createEntry.error ?? updateEntry.error}
          onChange={(value) => setDraft({ ...draft, value })}
          onCancel={() => setDraft(null)}
          onSubmit={submitDraft}
        />
      )}

      {packDraft && (
        <PackEditor
          draft={packDraft}
          busy={createPack.isPending}
          error={createPack.error}
          onChange={(value) => setPackDraft({ ...packDraft, ...value })}
          onCancel={() => setPackDraft(null)}
          onSubmit={() => submitPack(packDraft)}
        />
      )}
    </div>
  )
}

function PackButton({ active, name, meta, onClick, compact = false }: { active: boolean; name: string; meta: string; onClick: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={compact ? active : undefined}
      className={cn(
        compact
          ? 'h-[44px] shrink-0 whitespace-nowrap rounded-full border px-3 text-sm transition-colors'
          : 'min-h-[44px] w-full rounded-lg px-3 py-2 text-left transition-colors',
        active ? 'bg-primary/10 text-primary' : 'hover:bg-muted/60',
        compact && (active ? 'border-primary/30' : 'border-border/50'),
      )}
    >
      <span className={compact ? 'font-medium' : 'block truncate text-sm font-medium'}>{name}</span>
      {!compact && <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{meta}</span>}
    </button>
  )
}

function EntryDetailSheet({
  entryId,
  onClose,
  onEdit,
  onDelete,
  busy,
}: {
  entryId: string | null
  onClose: () => void
  onEdit: (entry: NormEntryDetail) => void
  onDelete: (entryId: string) => void
  busy: boolean
}) {
  const detail = useNormEntry(entryId ?? undefined)
  const entry = detail.data

  return (
    <Sheet open={Boolean(entryId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-3 overflow-y-auto p-4 sm:max-w-lg">
        <SheetHeader className="p-0">
          <SheetTitle>{entry?.title ?? '规范条目'}</SheetTitle>
        </SheetHeader>
        {detail.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />正在读取…
          </p>
        ) : detail.error ? (
          <div role="alert" className="space-y-2 text-sm text-muted-foreground">
            <p>读取失败：{friendlyErrorMessage(detail.error)}</p>
            <Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => void detail.refetch()}>重试</Button>
          </div>
        ) : entry ? (
          <>
            <p className="text-xs text-muted-foreground">
              {entry.packName} · {entry.category} · {bindingLabel(entry.binding)}
            </p>
            <p className="whitespace-pre-wrap text-sm leading-6">{entry.ruleText}</p>
            {entry.rationale && <p className="text-xs leading-5 text-muted-foreground">为什么：{entry.rationale}</p>}
            <div className="rounded-xl bg-muted/40 p-3 text-xs leading-5">
              <p className="font-semibold">出处</p>
              <p className="mt-1">{entry.sourceRef}</p>
              {entry.sourceQuote && <p className="mt-1 text-muted-foreground">原文：{entry.sourceQuote}</p>}
              {entry.applicableSections.length > 0 && (
                <p className="mt-1 text-muted-foreground">适用：{entry.applicableSections.join('、')}</p>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold">版本历史</p>
              <ul className="mt-1 space-y-1">
                {entry.versions.map((version) => (
                  <li key={version.version} className="text-xs text-muted-foreground">
                    v{version.version} · {version.title}
                  </li>
                ))}
              </ul>
            </div>
            {!entry.isBuiltin && (
              <div className="flex flex-wrap gap-2 pt-2">
                <Button size="sm" className="min-h-[44px]" onClick={() => onEdit(entry)}>
                  <Pencil className="size-4" />编辑
                </Button>
                <Button size="sm" variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => onDelete(entry.id)}>
                  <Trash2 className="size-4" />删除
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">这条规范不存在或已被删除。</p>
        )}
      </SheetContent>
    </Sheet>
  )
}

interface FieldProps {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  textarea?: boolean
  required?: boolean
  id?: string
  error?: string
}

function Field({ label, value, onChange, placeholder, textarea, required, id, error }: FieldProps) {
  return (
    <label className="block text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}{required ? '（必填）' : ''}</span>
      {textarea ? (
        <Textarea
          id={id}
          className="mt-1 min-h-24"
          value={value}
          placeholder={placeholder}
          aria-invalid={Boolean(error)}
          aria-describedby={error && id ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          id={id}
          className="mt-1 min-h-[44px]"
          value={value}
          placeholder={placeholder}
          aria-invalid={Boolean(error)}
          aria-describedby={error && id ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {error ? <p id={id ? `${id}-error` : undefined} role="alert" className="mt-1 text-xs text-destructive">{error}</p> : null}
    </label>
  )
}

function EntryEditor({
  draft,
  editing,
  busy,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: NormEntryInput
  editing: boolean
  busy: boolean
  error: unknown
  onChange: (value: NormEntryInput) => void
  onCancel: () => void
  onSubmit: () => void
}) {
  const [errors, setErrors] = useState<Partial<Record<(typeof REQUIRED_ENTRY_FIELDS)[number], string>>>({})
  const set = <K extends keyof NormEntryInput>(key: K, value: NormEntryInput[K]) => {
    onChange({ ...draft, [key]: value })
    if (errors[key as (typeof REQUIRED_ENTRY_FIELDS)[number]]) {
      setErrors((prev) => {
        const next = { ...prev }
        delete next[key as (typeof REQUIRED_ENTRY_FIELDS)[number]]
        return next
      })
    }
  }
  const submit = () => {
    const next = validateEntryDraft(draft)
    setErrors(next)
    const first = REQUIRED_ENTRY_FIELDS.find((key) => next[key])
    if (first) {
      document.getElementById(`norm-entry-${first}`)?.focus()
      return
    }
    onSubmit()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑规范条目' : '新增规范条目'}</DialogTitle>
          <DialogDescription>保存将生成新版本，不影响已采用项目</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field id="norm-entry-title" error={errors.title} label="标题" required value={draft.title} onChange={(value) => set('title', value)} />
          <Field id="norm-entry-code" error={errors.code} label="条目编号" required value={draft.code} placeholder="例如 MY-LAB-001" onChange={(value) => set('code', value)} />
          <Field id="norm-entry-category" error={errors.category} label="分类" required value={draft.category} placeholder="格式排版 / 参考文献 / 图表公式…" onChange={(value) => set('category', value)} />
          <div>
            <span className="text-xs font-medium text-muted-foreground">强制程度</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {BINDINGS.map((binding) => (
                <Button
                  key={binding}
                  size="sm"
                  variant={draft.binding === binding ? 'default' : 'outline'}
                  className="min-h-[44px]"
                  onClick={() => set('binding', binding)}
                >
                  {bindingLabel(binding)}
                </Button>
              ))}
            </div>
          </div>
          <Field id="norm-entry-ruleText" error={errors.ruleText} label="规则说明" required textarea value={draft.ruleText} onChange={(value) => set('ruleText', value)} />
          <Field id="norm-entry-sourceRef" error={errors.sourceRef} label="来源出处" required value={draft.sourceRef} placeholder="例如 GB/T 7714—2015 第 8 章" onChange={(value) => set('sourceRef', value)} />
          <Field label="原文摘录" textarea value={draft.sourceQuote ?? ''} onChange={(value) => set('sourceQuote', value)} />
          <Field
            label="标签"
            value={draft.tags.join('、')}
            placeholder="用顿号或逗号分隔"
            onChange={(value) => set('tags', value.split(/[、,，]/).map((item) => item.trim()).filter(Boolean))}
          />
          <Field
            label="适用章节"
            value={draft.applicableSections.join('、')}
            placeholder="例如 摘要、参考文献"
            onChange={(value) => set('applicableSections', value.split(/[、,，]/).map((item) => item.trim()).filter(Boolean))}
          />
          {Boolean(error) && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {friendlyErrorMessage(error)}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={onCancel}>取消</Button>
          <Button className="min-h-[44px]" disabled={busy} onClick={submit}>{busy ? '保存中…' : '保存'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PackEditor({
  draft,
  busy,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: { name: string; scenario: NormScenario }
  busy: boolean
  error: unknown
  onChange: (value: { name: string; scenario: NormScenario }) => void
  onCancel: () => void
  onSubmit: () => void
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建规范包</DialogTitle>
          <DialogDescription>仅自己可见，可存放补充规范</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="名称" required value={draft.name} onChange={(value) => onChange({ ...draft, name: value })} />
          <div>
            <span className="text-xs font-medium text-muted-foreground">适用场景</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {SCENARIOS.map((item) => (
                <Button
                  key={item}
                  size="sm"
                  variant={draft.scenario === item ? 'default' : 'outline'}
                  className="min-h-[44px]"
                  onClick={() => onChange({ ...draft, scenario: item })}
                >
                  {scenarioLabel(item)}
                </Button>
              ))}
            </div>
          </div>
          {Boolean(error) && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {friendlyErrorMessage(error)}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={onCancel}>取消</Button>
          <Button className="min-h-[44px]" disabled={busy || !draft.name.trim()} onClick={onSubmit}>
            {busy ? '创建中…' : '创建'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
