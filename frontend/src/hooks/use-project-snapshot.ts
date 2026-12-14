/**
 * 项目文本快照：检查、文献库与引用补全共用一份 `.tex` / `.bib` 内容。
 *
 * 登录态走 `GET /projects/:id/review/options`（服务端已限制 40 文件 / 2MB）；
 * 游客态直接读本地工作区。两种形态对调用方一致，roots 为空时由 preflight 自行识别。
 */
import { useQuery } from '@tanstack/react-query'

import { PAGE_QUERY_TIMEOUT_MS, get } from '@/services'
import { getGuestLatexFile, listGuestLatexFiles } from '@/services/guest-local-workspace'
import { REVIEW } from '@/services/api-routes'
import { useSessionStore } from '@/store'
import type { ReviewOptions } from '@/types/review'

export type ProjectSnapshot = {
  files: Array<{ path: string; content: string }>
  roots: string[]
  truncated: boolean
  warnings: string[]
}

export const snapshotKeys = {
  project: (projectId: string, guest: boolean) =>
    ['project-snapshot', guest ? 'guest' : 'cloud', projectId] as const,
}

// .bbl 是 BibTeX 生成的成品文献表，投稿包常只带它；自检要靠它认引文键。
const TEXT_FILE_RE = /\.(tex|bib|bbl)$/i

async function loadGuestSnapshot(projectId: string): Promise<ProjectSnapshot> {
  const files = (await listGuestLatexFiles(projectId)).filter((file) => TEXT_FILE_RE.test(file.file_path))
  const snapshot: ProjectSnapshot['files'] = []
  // 顺序读取：IndexedDB 并发开事务在部分浏览器上会互相阻塞。
  for (const file of files) {
    const content = await getGuestLatexFile(projectId, file.file_path)
    snapshot.push({ path: file.file_path, content: content.content })
  }
  return { files: snapshot, roots: [], truncated: false, warnings: [] }
}

export function useProjectSnapshot(projectId: string, options: { enabled?: boolean } = {}) {
  const isGuest = useSessionStore((state) => state.isGuest)
  return useQuery({
    queryKey: snapshotKeys.project(projectId, isGuest),
    enabled: Boolean(projectId) && (options.enabled ?? true),
    staleTime: 60_000,
    queryFn: async (): Promise<ProjectSnapshot> => {
      if (isGuest) return loadGuestSnapshot(projectId)
      const data = await get<ReviewOptions>(REVIEW.options(projectId), {
        timeout: PAGE_QUERY_TIMEOUT_MS,
        skipGlobalLoading: true,
      })
      return {
        files: data.snapshot ?? [],
        roots: (data.roots ?? []).map((root) => root.path),
        truncated: Boolean(data.snapshotTruncated),
        warnings: data.warnings ?? [],
      }
    },
  })
}
