/**
 * 项目 `.tex/.bib` 快照：登录走 review/options，游客走本地 IndexedDB。
 * 基础检查与引用补全共用；只读，不触发任何写盘。
 */
import { useQuery } from '@tanstack/react-query'

import { fetchLatexFileContent, fetchLatexFiles } from '@/services/latex-api'
import { fetchReviewOptions } from '@/services/review-api'
import { useSessionStore } from '@/store'

export type ProjectSnapshotFile = { path: string; content: string }

export type ProjectSnapshot = {
  files: ProjectSnapshotFile[]
  roots: string[]
  truncated: boolean
  warnings: string[]
}

export const projectSnapshotKey = (projectId: string) => ['project-snapshot', projectId] as const

const TEXT_FILE_RE = /\.(tex|bib)$/i

export function useProjectSnapshot(projectId: string, options?: { refetchOnMount?: 'always' }) {
  const isGuest = useSessionStore((state) => state.isGuest)
  return useQuery({
    queryKey: projectSnapshotKey(projectId),
    enabled: Boolean(projectId),
    staleTime: 60_000,
    refetchOnMount: options?.refetchOnMount,
    queryFn: async (): Promise<ProjectSnapshot> => {
      if (isGuest) {
        const files = (await fetchLatexFiles(projectId)).filter((file) => TEXT_FILE_RE.test(file.file_path))
        const withContent = await Promise.all(files.map(async (file) => {
          const content = await fetchLatexFileContent(projectId, file.file_path)
          return { path: file.file_path, content: content.content }
        }))
        return { files: withContent, roots: [], truncated: false, warnings: [] }
      }
      const options = await fetchReviewOptions(projectId)
      return {
        files: options.snapshot ?? [],
        roots: (options.roots ?? []).map((root) => root.path),
        truncated: Boolean(options.snapshotTruncated),
        warnings: options.warnings ?? [],
      }
    },
  })
}
