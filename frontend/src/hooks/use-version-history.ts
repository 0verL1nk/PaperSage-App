import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createVersion,
  deleteVersion,
  getVersionDiff,
  getVersionFiles,
  listVersions,
  type CreateVersionInput,
  type VersionAgainst,
} from '@/services/version-api'
import { PAGE_QUERY_TIMEOUT_MS } from '@/services/client'

// Query keys（放在 hook 文件里；版本面板是唯一消费者，先不扩充全局键表）。
export const versionKeys = {
  all: (projectId: string) => ['version-snapshots', projectId] as const,
  files: (projectId: string, versionId: string, against: VersionAgainst) =>
    ['version-snapshots', projectId, 'files', versionId, against] as const,
  diff: (projectId: string, versionId: string, path: string, against: VersionAgainst) =>
    ['version-snapshots', projectId, 'diff', versionId, path, against] as const,
}

export function useVersionList(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: versionKeys.all(projectId),
    queryFn: () => listVersions(projectId, { limit: 50 }, {
      skipGlobalLoading: true,
      timeout: PAGE_QUERY_TIMEOUT_MS,
    }),
    enabled: !!projectId && enabled,
  })
}

export function useVersionFiles(
  projectId: string,
  versionId: string | null,
  against: VersionAgainst,
  enabled: boolean,
) {
  return useQuery({
    queryKey: versionKeys.files(projectId, versionId ?? '', against),
    queryFn: () => getVersionFiles(projectId, versionId!, against, {
      skipGlobalLoading: true,
      timeout: PAGE_QUERY_TIMEOUT_MS,
    }),
    enabled: !!projectId && !!versionId && enabled,
  })
}

export function useVersionDiff(
  projectId: string,
  versionId: string | null,
  path: string | null,
  against: VersionAgainst,
  enabled: boolean,
) {
  return useQuery({
    queryKey: versionKeys.diff(projectId, versionId ?? '', path ?? '', against),
    queryFn: () => getVersionDiff(projectId, versionId!, path!, against, {
      skipGlobalLoading: true,
      timeout: PAGE_QUERY_TIMEOUT_MS,
    }),
    enabled: !!projectId && !!versionId && !!path && enabled,
  })
}

export function useCreateVersion(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateVersionInput) => createVersion(projectId, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: versionKeys.all(projectId) })
    },
  })
}

export function useDeleteVersion(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (versionId: string) => deleteVersion(projectId, versionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: versionKeys.all(projectId) })
    },
  })
}
