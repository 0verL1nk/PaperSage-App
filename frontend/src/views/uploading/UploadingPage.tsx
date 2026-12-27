/** Uploading page — reference document management with on-demand preview. */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useParams } from '@tanstack/react-router'
import * as Resizable from 'react-resizable-panels'
import { Upload, FolderPlus, FolderOpen, BookMarked, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { LoadingState, StateBlock } from '@/components/shared'
import { friendlyErrorMessage } from '@/services/errors'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useUploadStore } from '@/store/upload-store'
import { Events } from '@wailsio/runtime'
import { useDocuments, useDeleteDocument, useUploadDocument } from '@/services/files-api'
import { useProjectFolders } from '@/services/folders-api'
import { base64File, getDesktopService, isDesktop, onDesktopFilesDropped, type DroppedFile } from '@/lib/desktop'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { WorkspaceTopBarAction } from '@/views/layout/workspace-chrome'
import type { ProjectDocument } from '@/types/files'
import { PANEL_SIZES } from './constants'
import { FolderTree } from './FolderTree'
import { DataTable } from './DataTable'
import { FilterBar } from './FilterBar'
import { BatchActionsBar } from './BatchActionsBar'
import { UploadDropzone } from './UploadDropzone'
import { DocumentPreviewPanel } from './DocumentPreviewPanel'
import { MoveDocumentDialog } from './MoveDocumentDialog'
import { EditRemarkDialog } from './EditRemarkDialog'
import { CreateFolderDialog } from './CreateFolderDialog'
import { ReferenceWorkbench } from './ReferenceWorkbench'

export function UploadingPage() {
  const { projectId = '' } = useParams({ strict: false })
  const isMobile = useIsMobile()

  const [typeFilter, setTypeFilter] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')

  const {
    selectedFolderId, selectedFileIds,
    setSelectedFolder, clearSelection, selectAllFiles,
  } = useUploadStore()

  const [previewDoc, setPreviewDoc] = useState<ProjectDocument | null>(null)
  const [activePreviewId, setActivePreviewId] = useState<string | null>(null)

  const [uploadOpen, setUploadOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [remarkOpen, setRemarkOpen] = useState(false)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const [referenceWorkbenchOpen, setReferenceWorkbenchOpen] = useState(false)
  const referenceTriggerRef = useRef<HTMLButtonElement>(null)
  const [folderSheetOpen, setFolderSheetOpen] = useState(false)
  const [moveDocIds, setMoveDocIds] = useState<string[]>([])
  const [remarkDocs, setRemarkDocs] = useState<ProjectDocument[]>([])
  const { confirm, ConfirmDialog } = useConfirmDialog()

  const { data: documents = [], isPending, error, refetch } = useDocuments(projectId, selectedFolderId, !selectedFolderId)
  const showTools = !isPending && !error && documents.length > 0
  const tableRegion = useRef<HTMLDivElement>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const previewId = useRef<string | null>(null)
  const savedScrollTopRef = useRef<number>(0)
  const uploadTrigger = useRef<HTMLElement | null>(null)
  const openUpload = () => {
    uploadTrigger.current = document.activeElement as HTMLElement | null
    setUploadOpen(true)
  }
  const { data: folders = [] } = useProjectFolders(projectId)
  const deleteMutation = useDeleteDocument(projectId, selectedFolderId)
  const uploadMutation = useUploadDocument(projectId, selectedFolderId)
  const [importing, setImporting] = useState(false)

  const importFiles = useCallback(async (files: DroppedFile[]) => {
    if (files.length === 0) {
      toast.error('未找到可导入的文件')
      return
    }
    setImporting(true)
    let imported = 0
    let failed = 0
    for (const file of files) {
      try {
        // Document names are flat; keep the basename for folder imports.
        const name = file.name.split('/').pop() || file.name
        await uploadMutation.mutateAsync({ file: base64File(name, file.data) })
        imported += 1
      } catch {
        failed += 1
      }
    }
    setImporting(false)
    const summary = failed > 0
      ? `已导入 ${imported} 个文件，${failed} 个失败`
      : `已导入 ${imported} 个文件`
    if (imported > 0) toast.success(summary)
    else toast.error(summary)
  }, [uploadMutation])

  const handleImportFolder = useCallback(async () => {
    const service = getDesktopService()
    if (!service) return
    try {
      const root = await service.pickFolder('选择要导入的文件夹')
      if (!root) return
      const files = await service.readFolder(root)
      if (!files) throw new Error('读取文件夹失败')
      await importFiles(files)
    } catch (error) {
      toast.error('导入文件夹失败', {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }, [importFiles])

  useEffect(() => {
    if (!isDesktop()) return
    return Events.On('menu:import-folder', () => void handleImportFolder())
  }, [handleImportFolder])

  const importRef = useRef(importFiles)
  importRef.current = importFiles
  useEffect(() => {
    if (!isDesktop()) return
    return onDesktopFilesDropped((paths, target) => {
      if (target !== 'references' || paths.length === 0) return
      const service = getDesktopService()
      if (!service) return
      void service.readFiles(paths)
        .then((files) => { if (files) return importRef.current(files) })
        .catch((error: unknown) => {
          toast.error('读取拖入文件失败', {
            description: error instanceof Error ? error.message : String(error),
          })
        })
    })
  }, [])

  const normalizedSearch = searchQuery.trim().toLowerCase()
  const filteredDocs = useMemo(() => documents.filter((doc) => {
    if (typeFilter !== 'all' && doc.type !== typeFilter) return false
    if (!normalizedSearch) return true
    return doc.name.toLowerCase().includes(normalizedSearch)
      || (doc.remark ?? '').toLowerCase().includes(normalizedSearch)
  }), [documents, typeFilter, normalizedSearch])

  const clearFilters = useCallback(() => {
    setTypeFilter('all')
    setSearchQuery('')
  }, [])

  // 筛选后已不在结果中的文档不再占据预览区
  const visiblePreviewDoc = previewDoc && filteredDocs.some((d) => d.id === previewDoc.id)
    ? previewDoc
    : null

  const restorePreviewReturn = useCallback(() => {
    const id = previewId.current
    const scroller = scrollContainerRef.current
    if (scroller) scroller.scrollTop = savedScrollTopRef.current
    const table = tableRegion.current
    if (!id || !table) return
    const trigger = table.querySelector<HTMLButtonElement>(`[data-preview-id="${CSS.escape(id)}"]`)
    if (trigger) {
      trigger.focus({ preventScroll: true })
      trigger.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const fallback = table.querySelector<HTMLElement>('input,button')
    fallback?.focus({ preventScroll: true })
  }, [])

  const handlePreview = useCallback((doc: ProjectDocument) => {
    previewId.current = doc.id
    savedScrollTopRef.current = scrollContainerRef.current?.scrollTop ?? 0
    setActivePreviewId(doc.id)
    setPreviewDoc(doc)
  }, [])

  const handleClosePreview = useCallback(() => {
    setPreviewDoc(null)
    if (!isMobile) {
      window.requestAnimationFrame(() => restorePreviewReturn())
    }
  }, [isMobile, restorePreviewReturn])

  const openMoveDialog = useCallback((ids: string[]) => {
    setMoveDocIds(ids)
    setMoveOpen(true)
  }, [])

  const handleMove = useCallback((doc: ProjectDocument) => {
    openMoveDialog([doc.id])
  }, [openMoveDialog])

  const openRemarkDialog = useCallback((docs: ProjectDocument[]) => {
    setRemarkDocs(docs)
    setRemarkOpen(true)
  }, [])

  const handleRemark = useCallback((doc: ProjectDocument) => {
    openRemarkDialog([doc])
  }, [openRemarkDialog])

  const handleDelete = useCallback((doc: ProjectDocument) => {
    confirm({
      title: `删除「${doc.name}」？`,
      description: '删除后无法恢复；若已被文献引用，相关页码绑定也会失效。',
      confirmText: '删除',
      variant: 'destructive',
      onConfirm: () => {
        deleteMutation.mutate(doc.id)
        if (previewDoc?.id === doc.id) setPreviewDoc(null)
        if (activePreviewId === doc.id) setActivePreviewId(null)
      },
    })
  }, [activePreviewId, confirm, deleteMutation, previewDoc])

  const handleBatchDelete = useCallback(() => {
    if (selectedFileIds.length === 0) return
    confirm({
      title: `删除已选的 ${selectedFileIds.length} 份资料？`,
      description: '删除后无法恢复，请确认已选中的文件。',
      confirmText: '删除',
      variant: 'destructive',
      onConfirm: () => {
        for (const id of selectedFileIds) {
          deleteMutation.mutate(id)
        }
        if (previewDoc && selectedFileIds.includes(previewDoc.id)) setPreviewDoc(null)
        if (activePreviewId && selectedFileIds.includes(activePreviewId)) setActivePreviewId(null)
        clearSelection()
      },
    })
  }, [activePreviewId, clearSelection, confirm, deleteMutation, previewDoc, selectedFileIds])

  const handleBatchMove = useCallback(() => {
    openMoveDialog(selectedFileIds)
  }, [selectedFileIds, openMoveDialog])

  const handleBatchRemark = useCallback(() => {
    const selected = documents.filter((d) => selectedFileIds.includes(d.id))
    openRemarkDialog(selected)
  }, [selectedFileIds, documents, openRemarkDialog])

  /** Sync DataTable row selection changes to Zustand store. */
  const handleRowSelectionChange = useCallback(
    (selectedIds: string[]) => selectAllFiles(selectedIds),
    [selectAllFiles],
  )

  const actions = {
    onMove: handleMove,
    onRemark: handleRemark,
    onDelete: handleDelete,
    onPreview: handlePreview,
  }

  const folderTreePanel = (
    <aside className="h-full border-r border-border bg-sidebar">
      <FolderTree
        projectId={projectId}
        folders={folders}
        onCreateFolder={() => setCreateFolderOpen(true)}
      />
    </aside>
  )

  const tableContent = (
    <div className="flex flex-col h-full w-full" data-file-drop-target="references" data-drop-target="references">
      {/* Header — 统一对齐线（48px）：文件夹与文献库保持清楚入口，上传在手机端收到工作区顶栏 */}
      <div className="flex min-h-[48px] shrink-0 items-center justify-between gap-2 border-b border-border/40 px-4 lg:px-5 bg-background">
        <h2 className="min-w-0 truncate text-body-sm font-semibold">{folders.find(folder => folder.id === selectedFolderId)?.name ?? (showTools ? `资料 · ${documents.length}` : '资料库')}</h2>
        <div className="flex shrink-0 items-center gap-1.5">
          {isDesktop() && (
            <Button
              size="sm"
              variant="ghost"
              className="min-h-[44px] lg:min-h-[36px] text-xs gap-1.5"
              onClick={() => void handleImportFolder()}
              disabled={importing}
            >
              <FolderOpen size={14} /> {importing ? '导入中…' : '导入文件夹'}
            </Button>
          )}
          <Button
            ref={referenceTriggerRef}
            size="sm"
            variant="ghost"
            className="min-h-[44px] lg:min-h-[36px] gap-1.5 text-sm"
            aria-label="打开文献库"
            onClick={() => setReferenceWorkbenchOpen(true)}
          >
            <BookMarked size={14} /> 文献库
          </Button>
          {isMobile ? (
            <Button size="sm" variant="ghost" className="min-h-[44px] text-sm gap-1.5" onClick={() => setFolderSheetOpen(true)}>
              <FolderOpen size={14} /> 文件夹
            </Button>
          ) : (
            <Button size="sm" variant="ghost" className="min-h-[36px] text-sm gap-1.5" onClick={() => setCreateFolderOpen(true)}>
              <FolderPlus size={14} /> 文件夹
            </Button>
          )}
          {!isMobile && showTools && (
            <Button size="sm" className="min-h-[36px] text-sm gap-1.5 rounded-lg" onClick={openUpload}>
              <Upload size={14} /> 上传
            </Button>
          )}
        </div>
      </div>

      {showTools && <FilterBar
        typeFilter={typeFilter}
        onTypeFilterChange={setTypeFilter}
        folderId={selectedFolderId}
        folders={folders}
        onFolderChange={setSelectedFolder}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
      />}

      <div className="flex-1 min-h-0">
        {isPending ? (
          <LoadingState title="正在加载资料" rows={3} />
        ) : error ? (
          <StateBlock
            compact
            className="h-full"
            icon={TriangleAlert}
            title="资料加载失败"
            description={friendlyErrorMessage(error)}
            action={(
              <Button variant="outline" className="min-h-[44px] min-w-[88px] px-5" onClick={() => void refetch()}>
                重试
              </Button>
            )}
          />
        ) : (
          <DataTable
            folderSelected={!!selectedFolderId}
            compact={!isMobile && !!visiblePreviewDoc}
            onShowAll={() => setSelectedFolder(null)}
            data={filteredDocs}
            folders={folders}
            activePreviewId={activePreviewId}
            scrollContainerRef={scrollContainerRef}
            actions={actions}
            totalCount={documents.length}
            onClearFilters={clearFilters}
            onUpload={openUpload}
            onRowSelectionChange={handleRowSelectionChange}
          />
        )}
      </div>

      {showTools && <BatchActionsBar
        selectedCount={selectedFileIds.length}
        onBatchMove={handleBatchMove}
        onBatchRemark={handleBatchRemark}
        onBatchDelete={handleBatchDelete}
        onClearSelection={clearSelection}
      />}
    </div>
  )

  const previewFolderLabel = visiblePreviewDoc
    ? ((visiblePreviewDoc.folderId ? folders.find((f) => f.id === visiblePreviewDoc.folderId)?.name : undefined) ?? '根目录')
    : undefined

  const previewPanel = visiblePreviewDoc ? (
    <aside className="h-full border-l border-border bg-card">
      <DocumentPreviewPanel
        document={visiblePreviewDoc}
        folderLabel={previewFolderLabel}
        onClose={handleClosePreview}
      />
    </aside>
  ) : null

  return (
    <div className="flex h-full w-full bg-background overflow-hidden">
      {isMobile ? (
        /* Mobile: table first; folder tree lives in a left sheet */
        <div className="flex flex-col h-full w-full">
          <div ref={tableRegion} className="flex-1 min-h-0">{tableContent}</div>
          <Sheet open={!!visiblePreviewDoc} onOpenChange={open => { if (!open) handleClosePreview() }}>
            <SheetContent
              showCloseButton={false}
              aria-describedby={undefined}
              className="gap-0 p-0"
              onCloseAutoFocus={event => {
                event.preventDefault()
                window.requestAnimationFrame(() => restorePreviewReturn())
              }}
            >
              <SheetTitle className="sr-only">资料预览</SheetTitle>
              {previewPanel}
            </SheetContent>
          </Sheet>
        </div>
      ) : !folders.length && !selectedFolderId && !previewPanel ? (
        <div ref={tableRegion} className="flex-1 min-w-0 h-full">{tableContent}</div>
      ) : previewPanel ? (
        /* Desktop with preview: three-pane resizable */
        <Resizable.Group orientation="horizontal" id="uploading-layout-3">
          <Resizable.Panel defaultSize={PANEL_SIZES.folder} minSize={PANEL_SIZES.minFolder}>
            {folderTreePanel}
          </Resizable.Panel>
          <Resizable.Separator className="w-px bg-border/40 hover:bg-accent/30 transition-colors" />
          <Resizable.Panel defaultSize={PANEL_SIZES.table} minSize={PANEL_SIZES.minTable}>
            <div ref={tableRegion} className="h-full">{tableContent}</div>
          </Resizable.Panel>
          <Resizable.Separator className="w-px bg-border/40 hover:bg-accent/30 transition-colors" />
          <Resizable.Panel defaultSize={PANEL_SIZES.preview} minSize={PANEL_SIZES.minPreview}>
            {previewPanel}
          </Resizable.Panel>
        </Resizable.Group>
      ) : (
        /* Desktop without preview: two-pane (folder tree + table) */
        <Resizable.Group orientation="horizontal" id="uploading-layout-2">
          <Resizable.Panel defaultSize={PANEL_SIZES.folder} minSize={PANEL_SIZES.minFolder}>
            {folderTreePanel}
          </Resizable.Panel>
          <Resizable.Separator className="w-px bg-border/40 hover:bg-accent/30 transition-colors" />
          <Resizable.Panel defaultSize={100 - PANEL_SIZES.folder} minSize={PANEL_SIZES.minTable}>
            <div ref={tableRegion} className="h-full">{tableContent}</div>
          </Resizable.Panel>
        </Resizable.Group>
      )}

      {isMobile && (
        <>
          {showTools && !visiblePreviewDoc && <WorkspaceTopBarAction>
            <Button
              variant="default"
              data-topbar-control
              aria-label="上传"
              className="h-[44px] gap-1 rounded-lg px-2.5 text-xs"
              onClick={openUpload}
            >
              <Upload size={13} />
              <span>上传</span>
            </Button>
          </WorkspaceTopBarAction>}

          <Sheet open={folderSheetOpen} onOpenChange={setFolderSheetOpen}>
            <SheetContent side="left" className="gap-0 p-0">
              <SheetTitle className="sr-only">文件夹</SheetTitle>
              <div className="min-h-0 flex-1 pt-10">{folderTreePanel}</div>
            </SheetContent>
          </Sheet>
        </>
      )}

      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent
          className="sm:max-w-md"
          aria-describedby={undefined}
          onCloseAutoFocus={event => {
            event.preventDefault()
            uploadTrigger.current?.focus({ preventScroll: true })
          }}
        >
          <DialogTitle>上传资料</DialogTitle>
          {/* 关闭时立即结束队列，不等弹框的退出动画。 */}
          {uploadOpen && (
            <UploadDropzone
              key={`${projectId}:${selectedFolderId}`}
              projectId={projectId}
              folderId={selectedFolderId}
              existingDocuments={documents}
              onClose={() => setUploadOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>

      <MoveDocumentDialog
        open={moveOpen}
        onOpenChange={setMoveOpen}
        projectId={projectId}
        currentFolderId={selectedFolderId}
        documentIds={moveDocIds}
        folders={folders}
      />
      <EditRemarkDialog
        open={remarkOpen}
        onOpenChange={setRemarkOpen}
        projectId={projectId}
        folderId={selectedFolderId}
        documents={remarkDocs}
      />
      <CreateFolderDialog
        open={createFolderOpen}
        onOpenChange={setCreateFolderOpen}
        projectId={projectId}
        parentId={selectedFolderId}
      />
      <ReferenceWorkbench
        open={referenceWorkbenchOpen}
        onOpenChange={setReferenceWorkbenchOpen}
        projectId={projectId}
        returnFocusRef={referenceTriggerRef}
      />
      <ConfirmDialog />
    </div>
  )
}
