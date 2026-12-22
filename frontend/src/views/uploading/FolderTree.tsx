/** Folder tree — hierarchical folder list for the uploading page. */

import { useMemo, useCallback } from 'react'
import { Folder, FolderOpen, FolderPlus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useConfirmDialog } from '@/components/ui/confirm-dialog'
import { useUploadStore } from '@/store/upload-store'
import { useDeleteFolder } from '@/services/folders-api'
import type { Folder as FolderType } from '@/types/files'

interface FolderTreeProps {
  projectId: string
  folders: FolderType[]
  onCreateFolder: () => void
}

/** Build a tree from a flat folder list using parentId. */
function buildTree(folders: FolderType[]): FolderType[] {
  const map = new Map<string, FolderType>()
  const roots: FolderType[] = []

  for (const f of folders) {
    map.set(f.id, { ...f, children: [] })
  }

  for (const f of folders) {
    const node = map.get(f.id)!
    if (f.parentId && map.has(f.parentId)) {
      map.get(f.parentId)!.children!.push(node)
    } else {
      roots.push(node)
    }
  }

  return roots
}

function FolderTreeNode({
  folder,
  depth,
  selectedFolderId,
  onSelect,
  onDelete,
}: {
  folder: FolderType
  depth: number
  selectedFolderId: string | null
  onSelect: (id: string | null) => void
  onDelete: (folder: FolderType) => void
}) {
  const isSelected = folder.id === selectedFolderId
  const hasChildren = folder.children && folder.children.length > 0

  return (
    <>
      <div className="group flex items-center gap-0.5 pr-1">
        <button
          type="button"
          className={`
            flex min-h-[36px] max-lg:min-h-[44px] min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-caption
            transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
            ${isSelected
              ? 'bg-muted font-medium text-foreground'
              : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
            }
          `}
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
          onClick={() => onSelect(folder.id)}
        >
          {isSelected
            ? <FolderOpen size={14} className="shrink-0 text-primary" />
            : <Folder size={14} className="shrink-0" />
          }
          <span className="truncate flex-1">{folder.name}</span>
        </button>
        <button
          type="button"
          aria-label={`删除文件夹 ${folder.name}`}
          title={`删除文件夹 ${folder.name}`}
          className="flex size-8 max-lg:size-[44px] shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-70 lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/10 hover:text-destructive transition-opacity motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onDelete(folder)}
        >
          <Trash2 size={13} />
        </button>
      </div>

      {hasChildren && folder.children!.map((child) => (
        <FolderTreeNode
          key={child.id}
          folder={child}
          depth={depth + 1}
          selectedFolderId={selectedFolderId}
          onSelect={onSelect}
          onDelete={onDelete}
        />
      ))}
    </>
  )
}

export function FolderTree({ projectId, folders, onCreateFolder }: FolderTreeProps) {
  const { selectedFolderId, setSelectedFolder } = useUploadStore()
  const deleteFolderMutation = useDeleteFolder(projectId)
  const { confirm, ConfirmDialog } = useConfirmDialog()

  const tree = useMemo(() => buildTree(folders), [folders])

  const handleDelete = useCallback((folder: FolderType) => {
    confirm({
      title: `删除文件夹「${folder.name}」？`,
      description: '删除后无法恢复，请先确认文件夹内的资料已妥善整理。',
      confirmText: '删除',
      variant: 'destructive',
      onConfirm: () => {
        deleteFolderMutation.mutate(folder.id)
        if (selectedFolderId === folder.id) {
          setSelectedFolder(null)
        }
      },
    })
  }, [confirm, deleteFolderMutation, selectedFolderId, setSelectedFolder])

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex min-h-12 items-center justify-between px-3 border-b border-border/40">
        <span className="text-caption font-semibold text-muted-foreground">
          文件夹
        </span>
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-9 max-lg:size-[44px] rounded-md text-muted-foreground hover:text-foreground"
          aria-label="新建文件夹"
          title="新建文件夹"
          onClick={onCreateFolder}
        >
          <FolderPlus size={15} />
        </Button>
      </div>

      {/* All documents option */}
      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        <button
          type="button"
          className={`
            flex min-h-[36px] max-lg:min-h-[44px] w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-caption
            transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
            ${selectedFolderId === null
              ? 'bg-muted font-medium text-foreground'
              : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
            }
          `}
          onClick={() => setSelectedFolder(null)}
        >
          <FolderOpen size={14} className="shrink-0" />
          <span className="truncate">全部资料</span>
        </button>

        {tree.map((folder) => (
          <FolderTreeNode
            key={folder.id}
            folder={folder}
            depth={0}
            selectedFolderId={selectedFolderId}
            onSelect={setSelectedFolder}
            onDelete={handleDelete}
          />
        ))}

        {tree.length === 0 && (
          <p className="text-caption text-muted-foreground px-3 py-4 text-center">
            暂无文件夹
          </p>
        )}
      </div>
      <ConfirmDialog />
    </div>
  )
}
