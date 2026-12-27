/** Column definitions for the documents data table. */

import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/shared'
import { Eye, MoreHorizontal, FolderInput, Pencil, Trash2 } from 'lucide-react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ColumnDef } from '@tanstack/react-table'
import type { ProjectDocument } from '@/types/files'
import { formatDate } from '@/lib/format-date'
import { FileTypeIcon } from '../projects/file-tree-icons'
import { describeDocumentStatus, formatFileSize, getShortType } from './constants'

export interface DocumentActions {
  onMove: (doc: ProjectDocument) => void
  onRemark: (doc: ProjectDocument) => void
  onDelete: (doc: ProjectDocument) => void
  onPreview: (doc: ProjectDocument) => void
}

export interface ColumnContextMeta {
  folderNames: Map<string, string>
  duplicateNames: Set<string>
  compact?: boolean
}

const EMPTY_META: ColumnContextMeta = {
  folderNames: new Map(),
  duplicateNames: new Set(),
  compact: false,
}

export function createColumns(
  actions: DocumentActions,
  meta: ColumnContextMeta = EMPTY_META,
): ColumnDef<ProjectDocument>[] {
  const folderLabelOf = (doc: ProjectDocument) =>
    (doc.folderId ? meta.folderNames.get(doc.folderId) : undefined) ?? '根目录'

  return [
    {
      id: 'select',
      header: ({ table }) => (
        <label className="flex size-[44px] cursor-pointer items-center justify-center -mx-2">
          <Checkbox
            checked={table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() && 'indeterminate')}
            onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
            aria-label="全选本页资料"
          />
        </label>
      ),
      cell: ({ row }) => (
        <label className="flex size-[44px] cursor-pointer items-center justify-center -mx-2">
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label={`选择 ${row.original.name}`}
          />
        </label>
      ),
      enableSorting: false,
      enableHiding: false,
      size: 44,
    },
    {
      accessorKey: 'name',
      header: '名称',
      cell: ({ row }) => {
        const doc = row.original
        const statusMeta = describeDocumentStatus(doc)
        const folderLabel = folderLabelOf(doc)
        const isDuplicate = meta.duplicateNames.has(doc.name.trim().toLowerCase())
        const detail = doc.remark?.trim() || (doc.createdAt ? formatDate(new Date(doc.createdAt)) : '')
        return (
          <button
            type="button"
            className="flex min-h-[44px] w-full max-w-full items-start gap-2.5 rounded-lg px-1.5 -mx-1.5 py-1.5 text-left transition-colors motion-reduce:transition-none hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-preview-id={doc.id}
            title={doc.name}
            onClick={() => actions.onPreview(doc)}
          >
            <span className="mt-0.5 shrink-0">
              <FileTypeIcon name={doc.name} />
            </span>
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block break-words [overflow-wrap:anywhere] text-body-sm font-medium leading-relaxed text-foreground">
                {doc.name}
              </span>
              {isDuplicate && (
                <span className="block text-caption text-muted-foreground [overflow-wrap:anywhere]">
                  同名文件 · {folderLabel}{detail && ` · ${detail}`}
                </span>
              )}
              <span className={meta.compact
                ? 'flex flex-wrap items-center gap-x-2 gap-y-1 text-caption font-normal text-muted-foreground'
                : 'flex flex-wrap items-center gap-x-2 gap-y-1 text-caption font-normal text-muted-foreground lg:hidden'
              }>
                <span className={meta.compact ? 'lg:hidden' : undefined}>
                  <StatusBadge tone={statusMeta.tone} dot>{statusMeta.label}</StatusBadge>
                </span>
                {!isDuplicate && <span className="truncate">{folderLabel}</span>}
                <span className="tabular-nums">{formatFileSize(doc.size)}</span>
              </span>
            </span>
          </button>
        )
      },
      size: 260,
    },
    {
      id: 'folder',
      accessorFn: (row) => folderLabelOf(row),
      header: '来源 / 文件夹',
      cell: ({ row }) => {
        const folderLabel = folderLabelOf(row.original)
        return (
          <span className="block max-w-[120px] truncate text-body-sm text-muted-foreground" title={folderLabel}>
            {folderLabel}
          </span>
        )
      },
      size: 108,
    },
    {
      id: 'status',
      accessorFn: (row) => describeDocumentStatus(row).label,
      header: '状态',
      cell: ({ row }) => {
        const statusMeta = describeDocumentStatus(row.original)
        return (
          <span title={statusMeta.detail}>
            <StatusBadge tone={statusMeta.tone} dot>
              {statusMeta.label}
            </StatusBadge>
          </span>
        )
      },
      size: 94,
    },
    {
      accessorKey: 'type',
      header: '类型',
      cell: ({ row }) => {
        const short = getShortType(row.original.type)
        return (
          <span className="inline-flex items-center rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-caption font-medium uppercase text-muted-foreground">
            {short}
          </span>
        )
      },
      size: 62,
    },
    {
      accessorKey: 'size',
      header: '大小',
      cell: ({ row }) => <span className="text-body-sm tabular-nums text-muted-foreground">{formatFileSize(row.original.size)}</span>,
      size: 76,
    },
    {
      accessorKey: 'remark',
      header: '备注',
      cell: ({ row }) => (
        <span className="block max-w-[140px] truncate text-body-sm text-muted-foreground" title={row.original.remark ?? undefined}>
          {row.original.remark || '\u2014'}
        </span>
      ),
      size: 132,
    },
    {
      accessorKey: 'createdAt',
      header: '上传日期',
      cell: ({ row }) => {
        const raw = row.original.createdAt
        if (!raw) return <span className="text-muted-foreground">{'\u2014'}</span>
        return <span className="text-body-sm tabular-nums text-muted-foreground">{formatDate(new Date(raw))}</span>
      },
      size: 92,
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row }) => {
        const doc = row.original
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" className="size-[44px] text-muted-foreground hover:text-foreground" aria-label={`${doc.name} 的更多操作`}>
                <MoreHorizontal size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-[44px]" onClick={() => actions.onPreview(doc)}>
                <Eye size={14} className="mr-2" /> 预览
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-[44px]" onClick={() => actions.onMove(doc)}>
                <FolderInput size={14} className="mr-2" /> 移动
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-[44px]" onClick={() => actions.onRemark(doc)}>
                <Pencil size={14} className="mr-2" /> 备注
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="min-h-[44px] text-destructive" onClick={() => actions.onDelete(doc)}>
                <Trash2 size={14} className="mr-2" /> 删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )
      },
      size: 52,
      enableSorting: false,
    },
  ]
}
