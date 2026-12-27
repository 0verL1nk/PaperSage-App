import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, FolderGit2, RotateCcw, Trash2 } from 'lucide-react'
import { formatDateTime } from '@/lib/format-date'

import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorState, LoadingState, PageContainer, PageHeader } from '@/components/shared'
import { useTrash, useRestoreProject, usePermanentDeleteProject } from '@/services/projects-api'
import type { TrashItem } from '@/services/projects-api'
import { friendlyErrorMessage } from '@/services/errors'

export function TrashPage() {
  const { data: items = [], isLoading, error } = useTrash()
  const restoreProject = useRestoreProject()
  const permanentDelete = usePermanentDeleteProject()
  const [deleteTarget, setDeleteTarget] = useState<TrashItem | null>(null)
  const [purgeError, setPurgeError] = useState<string | null>(null)

  const handleRestore = async (item: TrashItem) => {
    if (item.type === 'project') {
      await restoreProject.mutateAsync(item.id)
    }
  }

  const handlePermanentDelete = async () => {
    if (deleteTarget?.type !== 'project') return
    setPurgeError(null)
    try {
      await permanentDelete.mutateAsync(deleteTarget.id)
    } catch (error) {
      // 失败时把原因留在对话框内并保持打开（由 ConfirmDialog 捕获，允许重试或取消）。
      setPurgeError(friendlyErrorMessage(error))
      throw error
    }
    setDeleteTarget(null)
  }

  if (isLoading) {
    return (
      <PageContainer size="default">
        <LoadingState title="正在加载回收站" rows={3} />
      </PageContainer>
    )
  }

  if (error) {
    return (
      <PageContainer size="default">
        <ErrorState title="加载失败" description={error.message} />
      </PageContainer>
    )
  }

  return (
    <PageContainer size="default" className="space-y-8 pb-24">
      <PageHeader
        title="回收站"
        description={items.length === 0 ? undefined : '删除的项目会保留在这里，可随时恢复'}
        icon={Trash2}
        back={items.length === 0 ? undefined : (
          <Button variant="ghost" size="sm" asChild className="text-muted-foreground">
            <Link to="/app/projects">
              <ArrowLeft className="mr-1.5 size-4" />
              返回项目
            </Link>
          </Button>
        )}
      />

      {items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="relative h-[104px] w-[92px]" aria-hidden="true">
            <span className="absolute inset-x-2 top-0 h-full rotate-3 rounded-xl border border-border bg-card" />
            <span className="absolute inset-x-1 top-1 h-full -rotate-2 rounded-xl border border-border bg-card" />
            <img src="/art/book-1.webp" alt="" className="relative size-full rounded-xl object-cover shadow-sm ring-1 ring-black/5" />
          </div>
          <h2 className="mt-7 text-[22px] font-semibold tracking-[-0.02em] text-foreground">没有待恢复的项目</h2>
          <p className="mt-2 max-w-sm text-body-sm leading-6 text-muted-foreground">近期删除的项目会出现在这里。</p>
          <Button asChild className="mt-6 min-h-[44px] px-6">
            <Link to="/app/projects">返回项目</Link>
          </Button>
        </div>
      ) : (
        <div className="grid gap-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="group flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-4 transition-colors hover:border-border-strong"
            >
              <div className="flex min-w-0 flex-1 items-center gap-4">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <FolderGit2 className="size-5" strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-body font-medium text-foreground">{item.name}</h3>
                  <p className="mt-0.5 text-caption text-muted-foreground">
                    删除于: {formatDateTime(item.deleted_at)}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleRestore(item)}
                  disabled={restoreProject.isPending}
                  className="min-h-11 text-muted-foreground hover:text-primary"
                >
                  <RotateCcw className="mr-2 size-3.5" />
                  恢复
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPurgeError(null)
                    setDeleteTarget(item)
                  }}
                  disabled={permanentDelete.isPending}
                  className="min-h-11 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="mr-2 size-3.5" />
                  彻底删除
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (open) return
          setDeleteTarget(null)
          setPurgeError(null)
        }}
        title="永久删除"
        description={
          deleteTarget
            ? `确定要永久删除 "${deleteTarget.name}" 吗？此操作将无法撤销。`
            : ''
        }
        confirmText="永久删除"
        variant="destructive"
        onConfirm={handlePermanentDelete}
        isPending={permanentDelete.isPending}
        errorMessage={purgeError}
      />
    </PageContainer>
  )
}
