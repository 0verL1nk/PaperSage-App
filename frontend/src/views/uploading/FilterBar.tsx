/** Filter bar with pill type tabs, folder selector, and search. */

import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { FILE_TYPE_LABELS } from './constants'

interface FilterBarProps {
  typeFilter: string
  onTypeFilterChange: (value: string) => void
  folderId: string | null
  folders: { id: string; name: string }[]
  onFolderChange: (id: string | null) => void
  searchQuery: string
  onSearchChange: (query: string) => void
}

export function FilterBar({
  typeFilter, onTypeFilterChange,
  folderId, folders, onFolderChange,
  searchQuery, onSearchChange,
}: FilterBarProps) {
  const hasFilter = typeFilter !== 'all' || searchQuery.trim().length > 0

  return (
    <div className="@container flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-border/40 bg-background px-4 pb-3 pt-1 lg:px-5">
      <div className="flex flex-wrap items-center gap-1">
        {FILE_TYPE_LABELS.map((ft) => (
          <Button
            key={ft.value}
            variant="ghost"
            size="sm"
            className={cn(
              'min-h-[44px] min-w-[44px] shrink-0 text-xs rounded-md px-2.5 font-medium transition-colors motion-reduce:transition-none',
              typeFilter === ft.value
                ? 'bg-muted text-foreground ring-1 ring-border/70'
                : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
            )}
            aria-pressed={typeFilter === ft.value}
            onClick={() => onTypeFilterChange(ft.value)}
          >
            {ft.label}
          </Button>
        ))}
      </div>

      <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-2 @3xl:basis-96 @3xl:justify-end">
        {folders.length > 0 && <Select
          value={folderId ?? '_all'}
          onValueChange={(v) => onFolderChange(v === '_all' ? null : v)}
        >
          <SelectTrigger aria-label="按文件夹筛选" className="min-h-[44px] w-full min-w-0 text-xs rounded-lg border-border/60 @md:w-36">
            <SelectValue placeholder="全部文件夹" />
          </SelectTrigger>
          <SelectContent className="max-w-[calc(100vw-2rem)] rounded-lg">
            <SelectItem value="_all" className="min-h-[44px] text-xs [overflow-wrap:anywhere]">全部文件夹</SelectItem>
            {folders.map((f) => (
              <SelectItem key={f.id} value={f.id} className="min-h-[44px] text-xs [overflow-wrap:anywhere]">{f.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>}

        <div className="relative min-w-0 flex-1 @3xl:max-w-sm">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="搜索资料"
            placeholder="搜索名称或备注"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="min-h-[44px] text-sm pl-9 pr-9 rounded-lg bg-muted/30 border-border/60 focus-visible:ring-ring/40"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清除搜索关键词"
              onClick={() => onSearchChange('')}
              className="absolute right-0 top-1/2 flex size-[44px] -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {hasFilter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-[44px] min-w-[44px] shrink-0 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => {
              onTypeFilterChange('all')
              onSearchChange('')
            }}
          >
            重置
          </Button>
        )}
      </div>
    </div>
  )
}
