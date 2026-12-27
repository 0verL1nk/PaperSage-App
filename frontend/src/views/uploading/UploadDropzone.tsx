/**
 * Upload dropzone — 对齐 Google Drive 上传面板的交互结构：
 *
 * - 空态：大拖拽区（视觉引导）
 * - 有文件后：拖拽区收缩为一条「继续添加」窄带，文件列表成为主体
 *   （双行：文件名 + 大小·状态；上传中的行有细进度条）
 * - 页脚：左侧汇总（就绪/上传中/重复），右侧「取消」+「添加 N 个」
 * - 添加成功后自动关闭；关闭只清理尚未发起入库确认的暂存行
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useDropzone, type FileRejection } from 'react-dropzone'
import { toast } from 'sonner'
import { Upload, Loader2, Check, X, AlertTriangle, RotateCw, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { FileInput } from '@/components/ui/file-input'
import { useUploadDocument, useDeleteDocument, useConfirmDocument } from '@/services/files-api'
import { useUploadStore } from '@/store/upload-store'
import { ACCEPTED_FILE_TYPES, ACCEPTED_FORMATS_LABEL, MAX_FILE_SIZE_BYTES } from './constants'
import { FileTypeIcon } from '../projects/file-tree-icons'

interface UploadDropzoneProps {
  projectId: string
  folderId: string | null
  onClose: () => void
}

type ItemStatus = 'uploading' | 'staged' | 'error'

interface UploadItem {
  id: number
  file: File
  status: ItemStatus
  error?: string
  duplicate?: boolean
  documentId?: string
  needsConfirm?: boolean
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function UploadDropzone({ projectId, folderId, onClose }: UploadDropzoneProps) {
  const [items, setItems] = useState<UploadItem[]>([])
  const idRef = useRef(0)
  const uploadMutation = useUploadDocument(projectId, folderId)
  const { mutate: deleteDocument } = useDeleteDocument(projectId, folderId)
  const confirmMutation = useConfirmDocument(projectId, folderId)
  const cancellableIds = useRef(new Set<string>())
  const { setUploading } = useUploadStore()
  const progressMap = useUploadStore((s) => s.uploadProgress)

  const uploadFile = useCallback(
    async (file: File) => {
      try {
        const doc = await uploadMutation.mutateAsync({
          file,
          staged: true,
          onUploadProgress: (e) => {
            if (e.total) {
              useUploadStore.getState().setProgress(file.name, Math.round((e.loaded / e.total) * 100))
            }
          },
        })
        if (doc?.id) cancellableIds.current.add(doc.id)
        setItems((prev) =>
          prev.map((u) =>
            u.file === file && u.status === 'uploading'
              ? { ...u, status: 'staged', documentId: doc?.id, duplicate: doc?.duplicate === true }
              : u,
          ),
        )
      } catch (err) {
        setItems((prev) =>
          prev.map((u) =>
            u.file === file && u.status === 'uploading'
              ? { ...u, status: 'error', error: err instanceof Error ? err.message : '上传失败' }
              : u,
          ),
        )
      }
    },
    [uploadMutation],
  )

  const onDrop = useCallback(
    (acceptedFiles: File[], fileRejections: FileRejection[]) => {
      // 每个被拒文件单独提示，避免一次拖入多个时只看到笼统的汇总
      for (const { file, errors } of fileRejections) {
        const code = errors[0]?.code
        const reason = code === 'file-too-large'
          ? `文件过大，单个文件最大 ${fmtSize(MAX_FILE_SIZE_BYTES)}`
          : code === 'file-invalid-type'
            ? `不支持的文件类型，仅支持 ${ACCEPTED_FORMATS_LABEL}`
            : errors[0]?.message ?? '无法添加'
        toast.error(`未添加 ${file.name}`, { description: reason })
      }
      const batch = acceptedFiles.map((file) => ({ id: ++idRef.current, file, status: 'uploading' as const }))
      setItems((prev) => [...prev, ...batch])
      void (async () => {
        setUploading(true)
        for (const b of batch) {
          await uploadFile(b.file)
        }
        setUploading(false)
      })()
    },
    [setUploading, uploadFile],
  )

  const confirmItem = useCallback(async (itemId: number, documentId: string) => {
    try {
      const doc = await confirmMutation.mutateAsync(documentId)
      if (doc?.id !== documentId || doc.status !== 'uploaded') {
        throw new Error('未收到有效的入库确认')
      }
      setItems((prev) => prev.filter((u) => u.id !== itemId))
      return true
    } catch (err) {
      const error = err instanceof Error ? err.message : '未收到入库确认'
      setItems((prev) => prev.map((u) =>
        u.id === itemId ? { ...u, status: 'error', needsConfirm: true, error } : u,
      ))
      return false
    }
  }, [confirmMutation])

  const retry = useCallback(
    (item: UploadItem) => {
      setItems((prev) => prev.map((u) => (u.id === item.id ? { ...u, status: 'uploading', error: undefined } : u)))
      void (async () => {
        setUploading(true)
        if (item.needsConfirm && item.documentId) {
          if (await confirmItem(item.id, item.documentId)) toast.success(`已添加 ${item.file.name}`)
        } else {
          useUploadStore.getState().setProgress(item.file.name, 0)
          await uploadFile(item.file)
        }
        setUploading(false)
      })()
    },
    [confirmItem, setUploading, uploadFile],
  )

  const discard = useCallback(
    (item: UploadItem) => {
      if (item.documentId && cancellableIds.current.delete(item.documentId)) {
        deleteDocument(item.documentId)
      }
      setItems((prev) => prev.filter((u) => u.id !== item.id))
    },
    [deleteDocument],
  )

  useEffect(() => {
    const ids = cancellableIds.current
    return () => {
      for (const id of ids) deleteDocument(id)
      ids.clear()
    }
  }, [deleteDocument])

  const commitAll = useCallback(async () => {
    const staged = items.filter((u) => u.status === 'staged' && u.documentId)
    if (!staged.length) return
    let succeeded = 0
    let unconfirmed = 0
    setUploading(true)
    for (const u of staged) {
      // 确认可能已生效但响应丢失。发请求前就移出可清理集合，排队时已取消的跳过。
      if (!u.documentId || !cancellableIds.current.delete(u.documentId)) continue
      if (await confirmItem(u.id, u.documentId)) succeeded++
      else unconfirmed++
    }
    setUploading(false)
    if (unconfirmed === 0) {
      onClose()
      return
    }
    if (succeeded > 0) {
      toast.warning(`已添加 ${succeeded} 个，${unconfirmed} 个入库结果待核对`)
    } else {
      toast.error(`${unconfirmed} 个文件入库结果待核对，请刷新资料库查看`)
    }
  }, [items, setUploading, confirmItem, onClose])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: ACCEPTED_FILE_TYPES,
    maxSize: MAX_FILE_SIZE_BYTES,
    multiple: true,
  })

  const stagedItems = items.filter((u) => u.status === 'staged')
  const uploadingCount = items.filter((u) => u.status === 'uploading').length
  const errorCount = items.filter((u) => u.status === 'error' && !u.needsConfirm).length
  const unconfirmedCount = items.filter((u) => u.status === 'error' && u.needsConfirm).length
  const dupCount = stagedItems.filter((u) => u.duplicate).length
  const hasItems = items.length > 0

  // 页脚汇总：就绪 / 上传中 / 失败
  const summary: string[] = []
  if (stagedItems.length > 0) summary.push(`${stagedItems.length} 个已就绪`)
  if (uploadingCount > 0) summary.push(`${uploadingCount} 个上传中`)
  if (errorCount > 0) summary.push(`${errorCount} 个失败`)
  if (unconfirmedCount > 0) summary.push(`${unconfirmedCount} 个待核对`)
  if (dupCount > 0) summary.push(`${dupCount} 个疑似重复`)

  return (
    <div className="flex flex-col">
      {/* 拖拽区：空态大引导，有文件后收缩为窄带 */}
      <div
        {...getRootProps()}
        className={cn(
          'rounded-xl text-center cursor-pointer border-2 border-dashed transition-all',
          isDragActive ? 'border-accent bg-accent/5' : 'border-accent/20 hover:border-accent/40 hover:bg-accent/5',
          hasItems ? 'py-3' : 'py-10',
        )}
      >
        <FileInput {...getInputProps()} />
        {hasItems ? (
          <p className="text-xs text-muted-foreground flex items-center justify-center gap-1.5">
            <Plus size={13} />继续拖拽或点击添加文件
          </p>
        ) : (
          <div>
            <div className="w-12 h-12 rounded-2xl bg-accent/10 flex items-center justify-center mx-auto mb-3">
              <Upload size={22} className="text-accent-foreground/70" />
            </div>
            <p className="text-sm text-muted-foreground">
              {isDragActive ? '松开以上传文件...' : '拖拽文件到此处，或点击选择'}
            </p>
            <p className="text-caption text-muted-foreground mt-1.5">
              支持 {ACCEPTED_FORMATS_LABEL} — 最大 50 MB
            </p>
          </div>
        )}
      </div>

      {/* 文件列表（主体） */}
      {hasItems && (
        <div className="mt-4 -mx-1 max-h-[280px] overflow-y-auto px-1 divide-y divide-border/40">
          {items.map((u) => {
            const pct = u.status === 'uploading' ? (progressMap.get(u.file.name) ?? 0) : 0
            return (
              <div key={u.id} className="group flex items-center gap-3 py-2.5">
                <FileTypeIcon name={u.file.name} />
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-medium truncate leading-tight">{u.file.name}</p>
                  <p className="text-caption text-muted-foreground mt-0.5 flex items-center gap-1.5 min-w-0">
                    <span className="flex-none">{fmtSize(u.file.size)}</span>
                    {u.status === 'staged' && u.duplicate && (
                      <span
                        className="text-warning-strong flex items-center gap-0.5 flex-none"
                        title="项目中已有同名且同大小的文件"
                      >
                        <AlertTriangle size={11} />与已有文件重复
                      </span>
                    )}
                    {u.status === 'error' && (
                      <span className={cn('text-destructive', u.needsConfirm ? 'min-w-0 wrap-anywhere' : 'truncate')} title={u.error}>
                        · {u.error ?? '上传失败'}
                      </span>
                    )}
                  </p>
                  {u.status === 'uploading' && (
                    <div className="mt-1.5 h-[3px] rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full bg-primary rounded-full transition-[width] duration-150 motion-reduce:transition-none"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 flex-none">
                  {u.status === 'uploading' && (
                    <Loader2 size={14} className="animate-spin text-accent-foreground" />
                  )}
                  {u.status === 'staged' && (
                    <span className="w-5 h-5 rounded-full bg-success/10 flex items-center justify-center">
                      <Check size={12} className="text-success" />
                    </span>
                  )}
                  {u.status === 'error' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => retry(u)}
                      className="min-h-[44px] min-w-[44px] px-2.5 text-xs gap-1 rounded-lg"
                      aria-label={u.needsConfirm ? `重试添加 ${u.file.name}` : `重试上传 ${u.file.name}`}
                    >
                      <RotateCw size={12} />重试
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={() => discard(u)}
                    className="flex size-[44px] items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={u.status === 'staged' ? `丢弃 ${u.file.name}` : `移除 ${u.file.name}`}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {unconfirmedCount > 0 && (
        <p role="status" className="mt-3 text-xs leading-relaxed text-muted-foreground">
          请刷新资料库核对入库结果。待核对的文件重试时不会重复上传，移除也不会删除资料。
        </p>
      )}

      {/* 页脚：汇总 + 操作 */}
      {hasItems && (
        <div className="mt-4 pt-3 border-t border-border/40 flex items-center justify-between gap-3">
          <span className="text-caption text-muted-foreground truncate">
            {summary.join(' · ') || '全部完成'}
          </span>
          <div className="flex items-center gap-2 flex-none">
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={confirmMutation.isPending}
              className="min-h-[44px] px-3 text-xs rounded-lg"
            >
              取消
            </Button>
            <Button
              size="sm"
              onClick={commitAll}
              disabled={stagedItems.length === 0 || uploadingCount > 0 || confirmMutation.isPending}
              className="min-h-[44px] text-sm gap-1.5 rounded-lg px-4"
            >
              <Plus size={13} />
              {confirmMutation.isPending
                ? '添加中...'
                : stagedItems.length > 0
                  ? `添加 ${stagedItems.length} 个`
                  : '添加'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
