/** Data table for documents with sorting, pagination, and row selection. */

import { useEffect, useMemo, useState, type RefObject } from 'react'
import {
  useReactTable, getCoreRowModel, getSortedRowModel, getPaginationRowModel,
  getFilteredRowModel, flexRender,
} from '@tanstack/react-table'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ChevronLeft, ChevronRight, Upload } from 'lucide-react'
import type { Folder, ProjectDocument } from '@/types/files'
import { ACCEPTED_FORMATS_LABEL } from './constants'
import { createColumns, type DocumentActions } from './columns'

interface DataTableProps {
  data: ProjectDocument[]
  folders?: Folder[]
  actions: DocumentActions
  /** 当前范围内（搜索/类型筛选前）的文档总数，用于区分空库与无匹配结果。 */
  totalCount: number
  folderSelected?: boolean
  compact?: boolean
  activePreviewId?: string | null
  scrollContainerRef?: RefObject<HTMLDivElement | null>
  onShowAll?: () => void
  onClearFilters: () => void
  /** 空库时的主操作：打开上传对话框（与顶栏「上传」同一入口）。 */
  onUpload: () => void
  /** Called when row selection changes with the array of selected row IDs. */
  onRowSelectionChange?: (selectedIds: string[]) => void
}

const PAGE_SIZE = 20

export function DataTable({
  data,
  folders = [],
  actions,
  totalCount,
  folderSelected,
  compact = false,
  activePreviewId = null,
  scrollContainerRef,
  onShowAll,
  onClearFilters,
  onUpload,
  onRowSelectionChange,
}: DataTableProps) {
  const [sorting, setSorting] = useState<{ id: string; desc: boolean }[]>([])
  const [rowSelection, setRowSelection] = useState<Record<string, boolean>>({})
  const mobile = useIsMobile()

  const columnMeta = useMemo(() => {
    const folderNames = new Map(folders.map((folder) => [folder.id, folder.name]))
    const counts = new Map<string, number>()
    for (const doc of data) {
      const key = doc.name.trim().toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const duplicateNames = new Set(
      [...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name),
    )
    return { folderNames, duplicateNames, compact }
  }, [compact, data, folders])

  const columns = createColumns(actions, columnMeta)

  // 行被删除/数据刷新后，清掉指向不存在文档的选中项并同步父级
  useEffect(() => {
    const live = new Set(data.map((d) => d.id))
    const stale = Object.entries(rowSelection).filter(([id, v]) => v && !live.has(id))
    if (stale.length > 0) {
      const pruned = Object.fromEntries(Object.entries(rowSelection).filter(([id, v]) => v && live.has(id)))
      setRowSelection(pruned)
      onRowSelectionChange?.(Object.keys(pruned))
    }
  }, [data]) // eslint-disable-line react-hooks/exhaustive-deps

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table cannot be safely memoized
  const table = useReactTable({
    data,
    columns,
    // 选中态以文档 ID 为 key（默认的行索引在删除/刷新后会让选中
    // 「漂移」到补位上来的新行——多选删除后误选后续文件的根源）
    getRowId: (row) => row.id,
    state: {
      sorting, rowSelection,
      columnVisibility: mobile
        ? { folder: false, status: false, size: false, type: false, remark: false, createdAt: false }
        : compact
          ? { folder: false, size: false, type: false, remark: false, createdAt: false }
          : {},
    },
    onSortingChange: setSorting,
    onRowSelectionChange: (updater) => {
      const newSelection = typeof updater === 'function' ? updater(rowSelection) : updater
      setRowSelection(newSelection)
      onRowSelectionChange?.(Object.keys(newSelection).filter((k) => newSelection[k]))
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    initialState: { pagination: { pageSize: PAGE_SIZE } },
    enableRowSelection: true,
  })

  if (!data.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-5 pb-12 text-center">
        {totalCount ? (
          <>
            <h3 className="text-h3">没有匹配的结果</h3>
            <p className="text-body-sm text-muted-foreground">保留当前列表条件，可一键恢复全部资料。</p>
            <Button variant="outline" className="min-h-[44px] px-5" onClick={onClearFilters}>清除搜索和筛选</Button>
          </>
        ) : (
          <>
            <h3 className="text-h3">{folderSelected ? '此文件夹暂无资料' : '暂无资料'}</h3>
            <p className="text-body-sm text-muted-foreground">支持 {ACCEPTED_FORMATS_LABEL}</p>
            <Button className="mt-1 min-h-[44px] px-5" onClick={onUpload}>
              <Upload className="size-4" />上传第一份资料
            </Button>
            {folderSelected && <Button variant="ghost" className="min-h-[44px] px-5" onClick={onShowAll}>返回全部资料</Button>}
          </>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full w-full">
      <div
        ref={scrollContainerRef}
        data-testid="documents-scroll-container"
        className="flex-1 overflow-y-auto overflow-x-auto"
      >
        <Table className={mobile || compact ? 'table-fixed' : undefined}>
          <TableHeader className="sticky top-0 z-10 bg-background/95 backdrop-blur-sm">
            {table.getHeaderGroups().map((hg) => (
              <TableRow key={hg.id} className="border-b border-border/60 hover:bg-transparent">
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort()
                  const sortDir = header.column.getIsSorted()
                  const label = header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())
                  return (
                    <TableHead
                      key={header.id}
                      style={{ width: (mobile || compact) && header.id === 'name' ? undefined : header.getSize() !== 150 ? header.getSize() : undefined }}
                      className={cn(
                        'h-10 select-none px-2 text-caption font-medium text-muted-foreground max-lg:px-1',
                        header.id === 'remark' && 'hidden xl:table-cell',
                        header.id === 'createdAt' && 'hidden xl:table-cell',
                      )}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center gap-1 rounded px-1 -mx-1 text-left transition-colors motion-reduce:transition-none hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span>{label}</span>
                          {sortDir === 'asc' ? '↑' : sortDir === 'desc' ? '↓' : ''}
                        </button>
                      ) : (
                        label
                      )}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row) => {
              const isSelected = row.getIsSelected()
              const isActivePreview = activePreviewId === row.original.id
              return (
                <TableRow
                  key={row.id}
                  data-state={isSelected ? 'selected' : undefined}
                  data-preview-active={isActivePreview ? 'true' : undefined}
                  className={cn(
                    'border-b border-border/40 transition-colors motion-reduce:transition-none',
                    isActivePreview && !isSelected && 'bg-accent/35',
                    isSelected && 'bg-muted/70',
                  )}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(
                        'px-2 py-1.5 align-middle max-lg:px-1',
                        cell.column.id === 'name' && 'whitespace-normal',
                        cell.column.id === 'remark' && 'hidden xl:table-cell',
                        cell.column.id === 'createdAt' && 'hidden xl:table-cell',
                      )}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      {table.getPageCount() > 1 && <div className="flex items-center justify-between px-4 py-2 border-t border-border/40">
        <span className="text-caption tabular-nums text-muted-foreground">
          {table.getFilteredRowModel().rows.length} 份资料
        </span>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline" size="sm"
            className="size-[44px] p-0 text-xs rounded-full border-border/60"
            aria-label="上一页"
            onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}
          >
            <ChevronLeft size={14} />
          </Button>
          <span className="text-caption text-muted-foreground tabular-nums px-1">
            第 {table.getState().pagination.pageIndex + 1} / {Math.max(table.getPageCount(), 1)} 页
          </span>
          <Button
            variant="outline" size="sm"
            className="size-[44px] p-0 text-xs rounded-full border-border/60"
            aria-label="下一页"
            onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}
          >
            <ChevronRight size={14} />
          </Button>
        </div>
      </div>}
    </div>
  )
}
