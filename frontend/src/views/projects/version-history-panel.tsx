import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatDateTime } from '@/lib/format-date'
import {
  AlertTriangle, ArrowLeft, ChevronDown, ChevronRight, Loader2, MoreHorizontal, Plus, Trash2, X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  EmptyState, ErrorState, LoadingState, StateBlock, StatusBadge, type StatusTone,
} from '@/components/shared'
import { cn } from '@/lib/utils'
import { isFrontendApiError } from '@/services/errors'
import type { FileChange, FileChangeStatus, VersionSummary, VersionReason } from '@/services/version-api'
import { versionConflictReason, versionRestoreReason } from '@/services/version-api'
import {
  useCreateVersion, useDeleteVersion, useRestoreVersion, useVersionDiff, useVersionFiles, useVersionList,
} from '@/hooks/use-version-history'
import { useIsMobile, useIsWide } from '@/hooks/use-compact-layout'
import { VersionDiffView } from './version-diff-view'

export interface VersionHistoryPanelProps {
  projectId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 打开面板前的保存失败时，顶部提示条如实说明。 */
  saveFailed?: boolean
  /** 恢复成功后通知页面刷新编辑器（内容与文件列表已由 hook 失效）。 */
  onRestored?: (payload: { mode: 'all' | 'file'; filePath?: string }) => void
}

type MobileLevel = 'versions' | 'files' | 'diff'

const STATUS_TONE: Record<FileChangeStatus, StatusTone> = {
  added: 'success',
  modified: 'warning',
  removed: 'danger',
  unchanged: 'neutral',
}

const STATUS_COPY: Record<FileChangeStatus, string> = {
  added: 'versions.statusAdded',
  modified: 'versions.statusModified',
  removed: 'versions.statusRemoved',
  unchanged: 'versions.statusUnchanged',
}

const REASON_COPY: Record<Exclude<VersionReason, ''>, string> = {
  proposal_apply: 'versions.reasonProposalApply',
  sync_import: 'versions.reasonSyncImport',
  pre_restore: 'versions.reasonPreRestore',
  import: 'versions.reasonImport',
}

function sortVersions(items: VersionSummary[]) {
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'manual' ? -1 : 1
    return b.created_at.localeCompare(a.created_at)
  })
}

function basename(path: string) {
  return path.split('/').pop() ?? path
}

function directoryOf(path: string) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
}

function groupChangedFiles(files: FileChange[]) {
  const groups = new Map<string, FileChange[]>()
  const unchanged: FileChange[] = []
  for (const file of files) {
    if (file.status === 'unchanged') {
      unchanged.push(file)
      continue
    }
    const dir = directoryOf(file.file_path)
    const list = groups.get(dir) ?? []
    list.push(file)
    groups.set(dir, list)
  }
  return {
    groups: Array.from(groups, ([dir, items]) => ({
      dir,
      items: items.sort((a, b) => a.file_path.localeCompare(b.file_path)),
    })).sort((a, b) => a.dir.localeCompare(b.dir)),
    unchanged: unchanged.sort((a, b) => a.file_path.localeCompare(b.file_path)),
  }
}

export function VersionHistoryPanel({
  projectId,
  open,
  onOpenChange,
  saveFailed = false,
  onRestored,
}: VersionHistoryPanelProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const isWide = useIsWide()

  const [requestedVersionId, setRequestedVersionId] = useState<string | null>(null)
  const [against, setAgainst] = useState('current')
  const [requestedPath, setRequestedPath] = useState<string | null>(null)
  const [mobileLevel, setMobileLevel] = useState<MobileLevel>('versions')
  const [showUnchanged, setShowUnchanged] = useState(false)
  const [newVersionOpen, setNewVersionOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<VersionSummary | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<VersionSummary | null>(null)
  // null 表示整项目恢复；非 null 表示只恢复这个文件。
  const [restoreFilePath, setRestoreFilePath] = useState<string | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  const listQuery = useVersionList(projectId, open)
  const versions = useMemo(
    () => sortVersions(listQuery.data?.items ?? []),
    [listQuery.data],
  )

  // 默认选中最近一个确有改动的版本；列表刷新或删除后自动回落到仍存在的版本。
  const selectedVersion = useMemo(() => {
    if (requestedVersionId) {
      const requested = versions.find((version) => version.id === requestedVersionId)
      if (requested) return requested
    }
    return versions.find((version) => version.changed_file_count > 0) ?? versions[0] ?? null
  }, [requestedVersionId, versions])
  const selectedVersionId = selectedVersion?.id ?? null

  // 对比对象被删除或与当前版本重合时，回到「当前内容」，不留下无效值。
  const effectiveAgainst = against !== 'current'
    && against !== selectedVersionId
    && versions.some((version) => version.id === against)
    ? against
    : 'current'

  const filesQuery = useVersionFiles(projectId, selectedVersionId, effectiveAgainst, open)
  const files = filesQuery.data?.files

  // 当前文件被删除或切换对比对象后，回落到第一个有改动的文件。
  const selectedPath = useMemo(() => {
    if (requestedPath && files?.some((file) => file.file_path === requestedPath)) {
      return requestedPath
    }
    return files?.find((file) => file.status !== 'unchanged')?.file_path ?? null
  }, [files, requestedPath])

  const selectedFile = selectedPath
    ? files?.find((file) => file.file_path === selectedPath) ?? null
    : null
  const diffQuery = useVersionDiff(
    projectId,
    selectedVersionId,
    selectedPath,
    effectiveAgainst,
    open && !!selectedFile && selectedFile.status !== 'unchanged',
  )

  const createMutation = useCreateVersion(projectId)
  const deleteMutation = useDeleteVersion(projectId)
  const restoreMutation = useRestoreVersion(projectId)

  // 恢复弹窗的计数必须始终以「当前内容」为基准，与面板里选中的对比对象无关。
  const restoreFilesQuery = useVersionFiles(
    projectId,
    restoreTarget?.id ?? null,
    'current',
    open && restoreTarget !== null && restoreFilePath === null,
  )

  const versionLabel = useCallback((version: VersionSummary) => {
    if (version.kind === 'manual') return version.name ?? t('versions.manualSave')
    if (version.reason === '') return t('versions.autoSaved')
    return t(REASON_COPY[version.reason])
  }, [t])

  const counts = useMemo(() => {
    const result = { added: 0, modified: 0, removed: 0 }
    for (const file of files ?? []) {
      if (file.status === 'added') result.added += 1
      else if (file.status === 'modified') result.modified += 1
      else if (file.status === 'removed') result.removed += 1
    }
    return result
  }, [files])

  const grouped = useMemo(() => groupChangedFiles(files ?? []), [files])

  // 「版本 → 当前」方向：modified 会被改写，added 是当前多出来的（整项目恢复会删掉），
  // removed 是版本里有、现在缺失的（整项目恢复会找回）。
  const restoreCounts = useMemo(() => {
    const result = { added: 0, modified: 0, removed: 0 }
    for (const file of restoreFilesQuery.data?.files ?? []) {
      if (file.status === 'added') result.added += 1
      else if (file.status === 'modified') result.modified += 1
      else if (file.status === 'removed') result.removed += 1
    }
    return result
  }, [restoreFilesQuery.data])

  const restoreDescription = t('versions.restoreDescription', restoreCounts)
  const nothingToRestore = restoreCounts.added + restoreCounts.modified + restoreCounts.removed === 0

  const openRestoreAll = (version: VersionSummary) => {
    setRestoreError(null)
    setRestoreFilePath(null)
    setRestoreTarget(version)
  }

  const openRestoreFile = (version: VersionSummary, path: string) => {
    setRestoreError(null)
    setRestoreFilePath(path)
    setRestoreTarget(version)
  }

  const closeRestore = () => {
    setRestoreTarget(null)
    setRestoreFilePath(null)
    setRestoreError(null)
  }

  const restoreFailureText = (error: unknown) => {
    const reason = versionRestoreReason(error)
    if (reason === 'path_conflict') return t('versions.restorePathConflict')
    if (reason === 'content_unavailable') return t('versions.restoreContentUnavailable')
    if (reason === 'file_not_in_version') return t('versions.restoreFileMissing')
    if (reason === 'revision_conflict' || reason === 'revision_required') {
      return t('versions.restoreReloadFirst')
    }
    return t('versions.restoreFailed')
  }

  const submitRestore = async () => {
    if (!restoreTarget) return
    const mode = restoreFilePath ? 'file' : 'all'
    try {
      const result = await restoreMutation.mutateAsync({
        versionId: restoreTarget.id,
        input: mode === 'file'
          ? { mode, file_path: restoreFilePath ?? undefined }
          : { mode },
      })
      if (result.already_current) {
        toast.info(t('versions.restoreAlreadyCurrent'))
      } else {
        toast.success(restoreFilePath
          ? t('versions.restoreFileDone', { path: restoreFilePath })
          : t('versions.restoreDone'))
        onRestored?.(mode === 'file'
          ? { mode, filePath: restoreFilePath ?? undefined }
          : { mode })
      }
      closeRestore()
    } catch (error) {
      if (isFrontendApiError(error) && (error.status === 404 || error.code === 404)) {
        toast.error(t('versions.gone'))
        closeRestore()
        void listQuery.refetch()
        return
      }
      setRestoreError(restoreFailureText(error))
      throw error
    }
  }

  const selectVersion = (versionId: string) => {
    setRequestedVersionId(versionId)
    setAgainst('current')
    setRequestedPath(null)
    if (isMobile) setMobileLevel('files')
  }

  const selectAgainst = (value: string) => {
    setAgainst(value)
    setRequestedPath(null)
  }

  const openNewVersion = () => {
    setNewVersionOpen(true)
  }

  const renderVersionRows = () => (
    <ul className="space-y-1 p-2" aria-label={t('versions.title')}>
      {versions.map((version) => {
        const selected = version.id === selectedVersionId
        const summary = version.changed_file_count > 0
          ? t('versions.fileChangeSummary', {
            files: version.file_count,
            changes: version.changed_file_count,
          })
          : t('versions.sameAsCurrent')
        return (
          <li key={version.id}>
            <div
              className={cn(
                'flex items-start gap-1 rounded-lg border transition-colors',
                selected
                  ? 'border-primary/40 bg-primary/5'
                  : 'border-transparent hover:bg-muted/60',
              )}
            >
              <button
                type="button"
                className="min-w-0 flex-1 px-2 py-2 text-left"
                aria-current={selected ? 'true' : undefined}
                onClick={() => selectVersion(version.id)}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-body-sm font-medium text-foreground">
                    {versionLabel(version)}
                  </span>
                  {version.kind === 'manual' && (
                    <StatusBadge tone="neutral" className="shrink-0">
                      {t('versions.manualSave')}
                    </StatusBadge>
                  )}
                </span>
                <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                  {formatDateTime(version.created_at)}
                </span>
                <span className="mt-0.5 block text-caption text-muted-foreground">
                  {summary}
                </span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="mt-1 mr-1 shrink-0"
                    aria-label={t('versions.delete')}
                  >
                    <MoreHorizontal size={14} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={() => {
                      setDeleteError(null)
                      setDeleteTarget(version)
                    }}
                  >
                    <Trash2 size={13} />
                    {t('versions.delete')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </li>
        )
      })}
    </ul>
  )

  const openFile = (file: FileChange) => {
    setRequestedPath(file.file_path)
    if (isMobile) setMobileLevel('diff')
  }

  const renderFileRow = (file: FileChange) => (
    <li key={file.file_path}>
      <button
        type="button"
        onClick={() => openFile(file)}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/60',
          selectedPath === file.file_path && 'bg-primary/5',
        )}
        title={file.file_path}
      >
        <span className="min-w-0 flex-1 truncate text-foreground">{basename(file.file_path)}</span>
        <StatusBadge tone={STATUS_TONE[file.status]} className="shrink-0">
          {t(STATUS_COPY[file.status])}
        </StatusBadge>
      </button>
    </li>
  )

  const renderFilesContent = () => {
    if (filesQuery.isPending) {
      return <LoadingState compact className="p-4" variant="spinner" title={t('versions.loadingDiff')} />
    }
    if (filesQuery.isError) {
      return (
        <ErrorState
          compact
          className="p-4"
          title={t('versions.diffLoadFailed')}
          onRetry={() => void filesQuery.refetch()}
        />
      )
    }
    return (
      <div className="py-1">
        {grouped.groups.length === 0 && (
          <p className="px-3 py-4 text-center text-caption text-muted-foreground">
            {t('versions.identical')}
          </p>
        )}
        {grouped.groups.map((group) => (
          <div key={group.dir || '__root'}>
            {group.dir && (
              <p className="truncate px-3 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                {group.dir}
              </p>
            )}
            <ul className="px-1">{group.items.map(renderFileRow)}</ul>
          </div>
        ))}
        {grouped.unchanged.length > 0 && (
          <div className="mt-1 border-t border-border/60 pt-1">
            <button
              type="button"
              className="flex min-h-9 w-full items-center gap-1 px-2 text-left text-[11px] text-muted-foreground hover:text-foreground"
              aria-expanded={showUnchanged}
              onClick={() => setShowUnchanged((value) => !value)}
            >
              {showUnchanged ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('versions.unchangedFiles', { count: grouped.unchanged.length })}
            </button>
            {showUnchanged && <ul className="px-1">{grouped.unchanged.map(renderFileRow)}</ul>}
          </div>
        )}
      </div>
    )
  }

  const renderDiffPane = () => {
    if (filesQuery.isPending) {
      return <LoadingState className="h-full p-6" title={t('versions.loadingDiff')} rows={6} />
    }
    if (filesQuery.isError) {
      return (
        <ErrorState
          className="h-full"
          title={t('versions.diffLoadFailed')}
          onRetry={() => void filesQuery.refetch()}
        />
      )
    }
    if (!selectedFile) {
      return <StateBlock compact className="h-full" title={t('versions.identical')} />
    }
    return (
      <VersionDiffView
        file={selectedFile}
        diff={diffQuery.data}
        isLoading={diffQuery.isPending}
        isError={diffQuery.isError}
        onRetry={() => void diffQuery.refetch()}
        onRestoreFile={selectedVersion
          ? () => openRestoreFile(selectedVersion, selectedFile.file_path)
          : undefined}
      />
    )
  }

  const compareToolbar = (
    <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <span className="text-caption text-muted-foreground">{t('versions.compare')}</span>
      <Select value={effectiveAgainst} onValueChange={selectAgainst}>
        <SelectTrigger
          size="sm"
          aria-label={t('versions.compare')}
          className="h-8 min-w-[140px] max-w-[220px]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="current">{t('versions.currentContent')}</SelectItem>
          {versions
            .filter((version) => version.id !== selectedVersionId)
            .map((version) => (
              <SelectItem key={version.id} value={version.id}>
                {t('versions.versionOption', { versionName: versionLabel(version) })}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      {files && (
        <span className="text-caption text-muted-foreground">
          {t('versions.overview', counts)}
        </span>
      )}
      {selectedVersion && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-8 shrink-0"
          onClick={() => openRestoreAll(selectedVersion)}
        >
          {t('versions.restore')}
        </Button>
      )}
    </div>
  )

  const backBar = (label: string, onClick: () => void) => (
    <div className="flex flex-none items-center border-b border-border px-2 py-1">
      <Button
        variant="ghost"
        size="sm"
        className="min-h-11 gap-1.5 px-2 text-xs"
        onClick={onClick}
      >
        <ArrowLeft size={14} />
        {label}
      </Button>
    </div>
  )

  const renderMobileFlow = () => {
    if (mobileLevel === 'versions') {
      return <div className="min-h-0 flex-1 overflow-y-auto">{renderVersionRows()}</div>
    }
    if (mobileLevel === 'files') {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          {backBar(t('versions.backToVersions'), () => setMobileLevel('versions'))}
          {compareToolbar}
          <div className="min-h-0 flex-1 overflow-y-auto">{renderFilesContent()}</div>
        </div>
      )
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {backBar(t('versions.backToFiles'), () => setMobileLevel('files'))}
        {compareToolbar}
        <div className="min-h-0 flex-1">{renderDiffPane()}</div>
      </div>
    )
  }

  const renderDesktopFlow = () => (
    <>
      {!isWide && (
        <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <span className="text-caption text-muted-foreground">{t('versions.thisVersion')}</span>
          <Select value={selectedVersionId ?? undefined} onValueChange={selectVersion}>
            <SelectTrigger size="sm" aria-label={t('versions.title')} className="h-8 min-w-[180px] max-w-[260px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((version) => (
                <SelectItem key={version.id} value={version.id}>
                  {versionLabel(version)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-caption text-muted-foreground">
            {t('versions.count', { count: versions.length })}
          </span>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {isWide && (
          <aside className="flex w-[240px] flex-none flex-col border-r border-border">
            <div className="min-h-0 flex-1 overflow-y-auto">{renderVersionRows()}</div>
          </aside>
        )}
        <aside className="flex w-[260px] flex-none flex-col border-r border-border">
          <div className="flex-none border-b border-border px-3 py-2 text-body-sm font-medium">
            {t('versions.changedFiles')}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{renderFilesContent()}</div>
        </aside>
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          {compareToolbar}
          <div className="min-h-0 flex-1">{renderDiffPane()}</div>
        </section>
      </div>
    </>
  )

  const renderBody = () => {
    if (listQuery.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <LoadingState compact variant="spinner" title={t('versions.opening')} />
        </div>
      )
    }
    if (listQuery.isError) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <ErrorState
            compact
            title={t('versions.loadFailed')}
            description={t('versions.loadFailedDescription')}
            onRetry={() => void listQuery.refetch()}
          />
        </div>
      )
    }
    if (versions.length === 0) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <EmptyState
            compact
            title={t('versions.emptyTitle')}
            description={t('versions.emptyDescription')}
            action={(
              <Button onClick={openNewVersion}>
                <Plus size={14} />
                {t('versions.saveCurrent')}
              </Button>
            )}
          />
        </div>
      )
    }
    return isMobile ? renderMobileFlow() : renderDesktopFlow()
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          className={cn(
            'flex max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none',
            'max-lg:top-0 max-lg:left-0 max-lg:h-[100dvh] max-lg:w-screen max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:rounded-none',
            'lg:top-1/2 lg:left-1/2 lg:h-[min(86vh,900px)] lg:w-[calc(100vw-3rem)] lg:max-w-[1400px] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-xl',
          )}
        >
          <DialogHeader className="flex flex-none flex-row items-center gap-2 border-b border-border px-4 py-3">
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate text-base font-medium">
                {t('versions.title')}
              </DialogTitle>
              <DialogDescription className="truncate text-caption text-muted-foreground">
                {listQuery.isPending
                  ? t('versions.opening')
                  : t('versions.count', { count: versions.length })}
              </DialogDescription>
            </div>
            <Button
              size="sm"
              className="h-9 shrink-0 gap-1.5"
              aria-label={t('versions.saveCurrent')}
              onClick={openNewVersion}
            >
              <Plus size={14} />
              <span className="hidden sm:inline">{t('versions.saveCurrent')}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-9 shrink-0"
              aria-label={t('versions.close')}
              onClick={() => onOpenChange(false)}
            >
              <X size={16} />
            </Button>
          </DialogHeader>

          {saveFailed && (
            <div
              role="status"
              className="flex flex-none items-start gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-xs text-warning-strong"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{t('versions.saveWarning')}</span>
            </div>
          )}

          {renderBody()}
        </DialogContent>
      </Dialog>

      <NewVersionDialog
        open={newVersionOpen}
        onOpenChange={(next) => {
          setNewVersionOpen(next)
        }}
        isPending={createMutation.isPending}
        onSubmit={async ({ name, note }) => {
          await createMutation.mutateAsync({ name, note })
          toast.success(t('versions.savedToast', { name }))
          setNewVersionOpen(false)
        }}
        errorText={(error) => {
          const reason = versionConflictReason(error)
          if (reason === 'name_duplicate') return t('versions.duplicateName')
          if (reason === 'manual_limit') return t('versions.manualLimit')
          return error instanceof Error ? error.message : null
        }}
      />

      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(next) => {
          if (!next) closeRestore()
        }}
        title={restoreFilePath
          ? t('versions.restoreFileTitle')
          : t('versions.restoreTitle')}
        description={restoreFilePath
          ? t('versions.restoreFileDescription', { path: restoreFilePath })
          : nothingToRestore
            ? t('versions.restoreAlreadyCurrent')
            : restoreDescription}
        confirmText={t('versions.restoreConfirm')}
        cancelText={t('common.cancel')}
        isPending={restoreMutation.isPending}
        confirmDisabled={restoreFilePath === null && (restoreFilesQuery.isPending || nothingToRestore)}
        errorMessage={restoreError}
        onConfirm={submitRestore}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
        title={deleteTarget
          ? t('versions.deleteTitle', { name: versionLabel(deleteTarget) })
          : ''}
        description={t('versions.deleteDescription')}
        confirmText={t('versions.deleteConfirm')}
        cancelText={t('common.cancel')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        errorMessage={deleteError}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await deleteMutation.mutateAsync(deleteTarget.id)
            toast.success(t('versions.deletedToast'))
            setDeleteTarget(null)
          } catch (error) {
            if (isFrontendApiError(error) && (error.status === 404 || error.code === 404)) {
              toast.error(t('versions.gone'))
              setDeleteTarget(null)
              void listQuery.refetch()
              return
            }
            setDeleteError(error instanceof Error ? error.message : String(error))
            throw error
          }
        }}
      />
    </>
  )
}

interface NewVersionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  isPending: boolean
  onSubmit: (input: { name: string; note?: string }) => Promise<void>
  errorText: (error: unknown) => string | null
}

const NAME_MAX_LENGTH = 50

function NewVersionDialog({ open, onOpenChange, isPending, onSubmit, errorText }: NewVersionDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <NewVersionForm
          isPending={isPending}
          onSubmit={onSubmit}
          errorText={errorText}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

interface NewVersionFormProps {
  isPending: boolean
  onSubmit: (input: { name: string; note?: string }) => Promise<void>
  errorText: (error: unknown) => string | null
  onClose: () => void
}

// 表单状态放在 DialogContent 内部：关闭时随内容一起卸载，下次打开自然清空。
function NewVersionForm({ isPending, onSubmit, errorText, onClose }: NewVersionFormProps) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError(t('versions.nameRequired'))
      return
    }
    if (trimmed.length > NAME_MAX_LENGTH) {
      setError(t('versions.nameTooLong'))
      return
    }
    setError(null)
    try {
      await onSubmit({ name: trimmed, note: note.trim() || undefined })
    } catch (submitError) {
      setError(errorText(submitError) ?? t('versions.loadFailedDescription'))
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('versions.saveCurrent')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('versions.nameHint')}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="version-name">{t('versions.nameLabel')}</Label>
          <Input
            id="version-name"
            value={name}
            aria-invalid={error ? true : undefined}
            placeholder={t('versions.namePlaceholder')}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError(null)
            }}
          />
          <p className="text-caption text-muted-foreground">{t('versions.nameHint')}</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="version-note">{t('versions.noteLabel')}</Label>
          <Textarea
            id="version-note"
            rows={3}
            value={note}
            placeholder={t('versions.notePlaceholder')}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">{error}</p>
        )}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onClose} disabled={isPending}>
          {t('common.cancel')}
        </Button>
        <Button onClick={() => void submit()} disabled={isPending}>
          {isPending && <Loader2 size={14} className="animate-spin" />}
          {t('versions.save')}
        </Button>
      </DialogFooter>
    </>
  )
}
