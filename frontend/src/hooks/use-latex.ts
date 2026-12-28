import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  fetchLatexFiles,
  fetchLatexFileContent,
  saveLatexFile,
  createLatexFile,
  uploadLatexFile,
  deleteLatexFile,
  deleteLatexFolder,
  renameLatexFile,
  renameLatexFolder,
  moveLatexFile,
  compileLatex,
  getPdfRangeSource,
  type CompileJobSubmitResponse,
  type LatexFileContent,
  type LatexFileItem,
  type PdfRangeSource,
} from '@/services/latex-api'
// Query keys（定义在 @/lib/query-keys，供 AI 面板等复用而不引入重依赖）
import { PAGE_QUERY_TIMEOUT_MS } from '@/services/client'
import { latexKeys } from '@/lib/query-keys'
import { pushFileToDisk } from '@/lib/folder-sync'
import { UserFacingError } from '@/services/errors'
import { committedGuestSource, GuestFileChangedError, saveGuestLatexFile, type GuestFileSource } from '@/services/guest-local-workspace'
import { useSessionStore } from '@/store/session-store'
import type { SaveInput } from './use-auto-save'
import { versionRestoreReason } from '@/services/version-api'
import i18n from '@/i18n'
export { latexKeys }

// --- Queries ---

export function useLatexFiles(projectId: string, enabled = true) {
  return useQuery({
    queryKey: latexKeys.files(projectId),
    queryFn: () => fetchLatexFiles(projectId, { skipGlobalLoading: true, timeout: PAGE_QUERY_TIMEOUT_MS }),
    enabled: !!projectId && enabled,
  })
}

export function useLatexFileContent(projectId: string, filePath: string | null, enabled = true) {
  return useQuery<LatexFileContent & { guestSource?: GuestFileSource }>({
    queryKey: latexKeys.content(projectId, filePath ?? ''),
    queryFn: () => fetchLatexFileContent(projectId, filePath!, { skipGlobalLoading: true, timeout: PAGE_QUERY_TIMEOUT_MS }),
    enabled: !!projectId && !!filePath && enabled,
  })
}

// --- Mutations ---

export function useSaveLatexFile(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ filePath, content, guestSource }: SaveInput) => {
      const guest = useSessionStore.getState().isGuest
      if (guest || guestSource) {
        // Editing requires the original row. Never fall back to a path-only upsert.
        if (!guest || !guestSource) throw new GuestFileChangedError()
        return saveGuestLatexFile(projectId, filePath, content, guestSource)
      }
      // 用文件列表缓存里的 revision 作为写入基准：别处已更新时后端会拒绝，
      // 避免静默覆盖。缓存里没有或为 0（存量文件尚未登记修订）就不带，
      // 交给后端判断——带 0 会让首次保存被判成冲突。
      const cachedRevision = queryClient
        .getQueryData<LatexFileItem[]>(latexKeys.files(projectId))
        ?.find((file) => file.file_path === filePath)?.revision
      const expectedRevision = cachedRevision && cachedRevision > 0 ? cachedRevision : undefined
      try {
        return await saveLatexFile(
          projectId,
          filePath,
          content,
          { skipGlobalLoading: true },
          expectedRevision,
        )
      } catch (error) {
        if (versionRestoreReason(error) === 'revision_conflict') {
          throw new UserFacingError(i18n.t('versions.revisionConflict'))
        }
        throw error
      }
    },
    onSuccess: async (saved, variables) => {
      // 服务端原样保存刚提交的正文：直接写缓存，避免保存后立刻回拉整份文件
      // （24 KB 正文 = 一次下行 + 一次跨域预检）。
      queryClient.setQueryData(
        latexKeys.content(projectId, variables.filePath),
        {
          path: variables.filePath, content: variables.content,
          ...(variables.guestSource && { guestSource: committedGuestSource(variables.guestSource, variables.content) }),
        },
      )
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
      // 把新 revision 写回文件列表缓存，下一次保存以它为准；否则连续保存会
      // 一直用打开文件时的旧值而被拒绝。
      if (typeof saved?.revision === 'number') {
        queryClient.setQueryData<LatexFileItem[]>(latexKeys.files(projectId), (files) =>
          files?.map((file) => (
            file.file_path === variables.filePath ? { ...file, revision: saved.revision } : file
          )),
        )
      }
      // .bib 改动会影响引用补全与文献库去重；.tex 由当前 buffer 兜底，不逐次失效。
      if (variables.filePath.toLowerCase().endsWith('.bib')) {
        queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
      }
      await pushFileToDisk(projectId, variables.filePath, variables.content)
    },
  })
}

export function useCreateLatexFile(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ path, content, file }: { path: string; content?: string; file?: File }) => {
      if (file) {
        return uploadLatexFile(projectId, path, file)
      }
      return createLatexFile(projectId, path, content)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
      queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
    },
  })
}

/**
 * 文件树变更类 mutation 的共享工厂：成功后失效文件列表缓存。
 * delete/rename/move 等操作都遵循同一失效语义，收敛在此避免重复。
 */
function useInvalidateFilesMutation<TVars>(
  projectId: string,
  mutationFn: (vars: TVars) => Promise<unknown>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
      queryClient.invalidateQueries({ queryKey: ['project-snapshot'] })
    },
  })
}

export function useDeleteLatexFile(projectId: string) {
  return useInvalidateFilesMutation(projectId, (filePath: string) =>
    deleteLatexFile(projectId, filePath),
  )
}

export function useDeleteLatexFolder(projectId: string) {
  return useInvalidateFilesMutation(projectId, (folderPath: string) =>
    deleteLatexFolder(projectId, folderPath),
  )
}

export function useRenameLatexFile(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ oldPath, newPath }: { oldPath: string; newPath: string }) =>
      renameLatexFile(projectId, oldPath, newPath),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    },
  })
}

export function useRenameLatexFolder(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ oldFolder, newFolder }: { oldFolder: string; newFolder: string }) =>
      renameLatexFolder(projectId, oldFolder, newFolder),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    },
  })
}

export function useMoveLatexFile(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ filePath, newDir }: { filePath: string; newDir: string }) =>
      moveLatexFile(projectId, filePath, newDir),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: latexKeys.files(projectId) })
    },
  })
}

export function useLatexCompile() {
  return useMutation<
    CompileJobSubmitResponse,
    Error,
    {
      projectId: string
      files: Array<{ path: string; content: string }>
      rootFile: string
      compiler: string
    }
  >({
    mutationFn: ({ projectId, files, rootFile, compiler }) =>
      compileLatex(projectId, files, rootFile, compiler),
  })
}

export function useLatexOutputPdf() {
  return useMutation<
    PdfRangeSource,
    Error,
    { projectId: string; buildId: string }
  >({
    mutationFn: ({ projectId, buildId }) => {
      return getPdfRangeSource(projectId, buildId)
    },
  })
}
