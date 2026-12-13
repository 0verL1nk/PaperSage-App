/** Uploading page — reference document management with on-demand preview. */

import { useState, useCallback, useEffect, useRef } from 'react'
import { useParams } from '@tanstack/react-router'
import * as Resizable from 'react-resizable-panels'
import { Upload, FolderPlus, FolderOpen, BookMarked, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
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

  const [uploadOpen, setUploadOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [remarkOpen, setRemarkOpen] = useState(false)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const [referenceWorkbenchOpen, setReferenceWorkbenchOpen] = useState(false)
  const referenceTriggerRef = useRef<HTMLButtonElement>(null)
  const [folderSheetOpen, setFolderSheetOpen] = useState(false)
  const [moveDocIds, setMoveDocIds] = useState<string[]>([])
  const [remarkDocs, setRemarkDocs] = useState<ProjectDocument[]>([])

  const { data: documents = [] } = useDocuments(projectId, selectedFolderId)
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
  const filteredDocs = documents.filter((doc) => {
    if (typeFilter !== 'all' && doc.type !== typeFilter) return false
    if (!normalizedSearch) return true
    return doc.name.toLowerCase().includes(normalizedSearch)
      || (doc.remark ?? '').toLowerCase().includes(normalizedSearch)
  })

  const clearFilters = useCallback(() => {
    setTypeFilter('all')
    setSearchQuery('')
  }, [])

  // 筛选后已不在结果中的文档不再占据预览区
  const visiblePreviewDoc = previewDoc && filteredDocs.some((d) => d.id === previewDoc.id)
    ? previewDoc
    : null

  const handlePreview = useCallback((doc: ProjectDocument) => {
    setPreviewDoc(doc)
  }, [])

  const handleClosePreview = useCallback(() => {
    setPreviewDoc(null)
  }, [])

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
    deleteMutation.mutate(doc.id)
    if (previewDoc?.id === doc.id) setPreviewDoc(null)
  }, [deleteMutation, previewDoc])

  const handleBatchDelete = useCallback(() => {
    for (const id of selectedFileIds) {
      deleteMutation.mutate(id)
    }
    clearSelection()
  }, [selectedFileIds, deleteMutation, clearSelection])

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
    <aside className="h-full border-r border-border/30 bg-muted/5">
      <FolderTree
        projectId={projectId}
        folders={folders}
        onCreateFolder={() => setCreateFolderOpen(true)}
      />
    </aside>
  )

  const tableContent = (
    <div className="flex flex-col h-full w-full" data-file-drop-target="references" data-drop-target="references">
      {/* Header — 手机端单行 48px：文件夹入口留在行内，上传收到工作区顶栏 */}
      <div className="flex h-[48px] shrink-0 items-center justify-between gap-2 border-b border-border/40 px-[16px] backdrop-blur-xl bg-background/80 lg:h-auto lg:px-5 lg:py-3">
        <h2 className="min-w-0 truncate text-sm font-semibold text-foreground/90">资料库</h2>
        <div className="flex shrink-0 items-center gap-2">
          {isDesktop() && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs gap-1.5"
              onClick={() => void handleImportFolder()}
              disabled={importing}
            >
              <FolderOpen size={13} /> {importing ? '导入中…' : '导入文件夹'}
            </Button>
          )}
          <Button
            ref={referenceTriggerRef}
            size="sm"
            variant="ghost"
            className={isMobile ? 'h-12 gap-1.5 text-xs' : 'h-8 gap-1.5 text-xs'}
            aria-label="打开文献库"
            onClick={() => setReferenceWorkbenchOpen(true)}
          >
            <BookMarked size={13} /> 文献库
          </Button>
          {isMobile ? (
            <Button size="sm" variant="ghost" className="h-12 text-xs gap-1.5" onClick={() => setFolderSheetOpen(true)}>
              <FolderOpen size={13} /> 文件夹
            </Button>
          ) : (
            <Button size="sm" variant="ghost" className="h-7 text-xs gap-1.5 text-warning-strong" onClick={() => setCreateFolderOpen(true)}>
              <FolderPlus size={13} /> 文件夹
            </Button>
          )}
          {!isMobile && (
            <Button size="sm" className="h-8 text-xs gap-1.5 rounded-full" onClick={() => setUploadOpen(true)}>
              <Upload size={13} /> 上传
            </Button>
          )}
        </div>
      </div>

      <FilterBar
        typeFilter={typeFilter}
        onTypeFilterChange={setTypeFilter}
        folderId={selectedFolderId}
        folders={folders}
        onFolderChange={setSelectedFolder}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
      />

      <div className="flex-1 min-h-0">
        <DataTable
          data={filteredDocs}
          actions={actions}
          totalCount={documents.length}
          onClearFilters={clearFilters}
          onUpload={() => setUploadOpen(true)}
          onRowSelectionChange={handleRowSelectionChange}
        />
      </div>

      <BatchActionsBar
        selectedCount={selectedFileIds.length}
        onBatchMove={handleBatchMove}
        onBatchRemark={handleBatchRemark}
        onBatchDelete={handleBatchDelete}
        onClearSelection={clearSelection}
      />
    </div>
  )

  const previewPanel = visiblePreviewDoc ? (
    <aside className="h-full border-l border-border/30 bg-muted/10">
      <DocumentPreviewPanel document={visiblePreviewDoc} onClose={handleClosePreview} />
    </aside>
  ) : null

  return (
    <div className="flex h-full w-full bg-background overflow-hidden">
      {isMobile ? (
        /* Mobile: table first; folder tree lives in a left sheet */
        <div className="flex flex-col h-full w-full">
          <div className="flex-1 min-h-0">{tableContent}</div>
          {previewPanel && <div className="h-96 shrink-0 border-t border-border/30">{previewPanel}</div>}
        </div>
      ) : previewPanel ? (
        /* Desktop with preview: three-pane resizable */
        <Resizable.Group orientation="horizontal" id="uploading-layout-3">
          <Resizable.Panel defaultSize={PANEL_SIZES.folder} minSize={PANEL_SIZES.minFolder}>
            {folderTreePanel}
          </Resizable.Panel>
          <Resizable.Separator className="w-px bg-border/40 hover:bg-accent/30 transition-colors" />
          <Resizable.Panel defaultSize={PANEL_SIZES.table} minSize={PANEL_SIZES.minTable}>
            {tableContent}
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
            {tableContent}
          </Resizable.Panel>
        </Resizable.Group>
      )}

      {isMobile && (
        <>
          <WorkspaceTopBarAction>
            <Button
              variant="default"
              data-topbar-control
              aria-label="上传"
              className="h-[44px] gap-1 rounded-lg px-2.5 text-xs"
              onClick={() => setUploadOpen(true)}
            >
              <Upload size={13} />
              <span>上传</span>
            </Button>
          </WorkspaceTopBarAction>

          <Sheet open={folderSheetOpen} onOpenChange={setFolderSheetOpen}>
            <SheetContent side="left" className="gap-0 p-0">
              <SheetTitle className="sr-only">文件夹</SheetTitle>
              <div className="min-h-0 flex-1 pt-10">{folderTreePanel}</div>
            </SheetContent>
          </Sheet>
        </>
      )}

      {uploadOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm"
          onClick={() => {
            // 上传进行中不允许误触关闭（丢进度）；完成后任意处点击可关
            if (!useUploadStore.getState().isUploading) setUploadOpen(false)
          }}
        >
          <div
            className="w-full max-w-md bg-background rounded-2xl border border-border/40 shadow-strong overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-border/40">
              <h3 className="text-sm font-semibold">上传资料</h3>
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="text-muted-foreground/60 hover:text-foreground transition-colors p-1 rounded-lg hover:bg-muted/50"
                aria-label="关闭上传对话框"
              >
                <X size={16} />
              </button>
            </div>
            <div className="px-5 py-4">
              <UploadDropzone projectId={projectId} folderId={selectedFolderId} onClose={() => setUploadOpen(false)} />
            </div>
          </div>
        </div>
      )}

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
    </div>
  )
}
