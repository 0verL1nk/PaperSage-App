import { deleteFetch, downloadBlob, getJson, postJson, type ApiRequestConfig } from './client'
import { VERSIONS } from './api-routes'
import { FrontendApiError } from './errors'
import { useSessionStore } from '@/store'
import { GuestCapabilityError } from './guest-local-workspace'

// --- Types ---

export type VersionKind = 'manual' | 'auto'

export type VersionReason = '' | 'proposal_apply' | 'sync_import' | 'pre_restore' | 'import'

export interface VersionSummary {
  id: string
  name: string | null
  kind: VersionKind
  reason: VersionReason
  note: string | null
  file_count: number
  total_bytes: number
  changed_file_count: number
  created_by: string | null
  created_at: string
}

export type FileChangeStatus = 'added' | 'modified' | 'removed' | 'unchanged'

export interface FileChange {
  source_id: string
  file_path: string
  snapshot_path: string
  against_path: string
  status: FileChangeStatus
  content_type: string | null
  is_binary: boolean
  old_revision: number
  new_revision: number
  old_size: number
  new_size: number
}

export interface VersionListResponse {
  items: VersionSummary[]
  next_cursor: string | null
}

export interface VersionFilesResponse {
  snapshot: VersionSummary
  against: VersionSummary | null
  files: FileChange[]
}

export interface VersionDiffResponse {
  file_path: string
  old_text: string
  new_text: string
  old_revision: number
  new_revision: number
  is_binary: boolean
  too_large: boolean
  old_size: number
  new_size: number
  old_download_url: string | null
  new_download_url: string | null
}

export type VersionConflictReason = 'name_duplicate' | 'manual_limit'

/** 恢复失败的 reason：决定用户下一步该做什么。 */
export type VersionRestoreReason =
  | 'path_conflict'
  | 'content_unavailable'
  | 'file_not_in_version'
  | 'restore_mode_invalid'
  | 'revision_conflict'
  | 'revision_required'

export interface RestoreVersionInput {
  mode: 'all' | 'file'
  file_path?: string
}

export interface RestoreVersionResult {
  already_current: boolean
  restored: number
  moved: number
  revived: number
  deleted: number
  pre_restore_snapshot_id: string | null
}

export interface CreateVersionInput {
  name: string
  note?: string
}

export type AutoVersionReason = 'sync_import' | 'import'

/** `current` 表示与项目当前内容比较，其余值是另一个版本 id。 */
export type VersionAgainst = string

// --- Helpers ---

function requireCloudVersions() {
  if (useSessionStore.getState().isGuest) throw new GuestCapabilityError('版本历史')
}

/** 409 的 reason 决定用户下一步：换名字 / 删旧版本。 */
export function versionConflictReason(error: unknown): VersionConflictReason | null {
  if (!(error instanceof FrontendApiError)) return null
  const details = error.details as { data?: { reason?: unknown } } | null | undefined
  const reason = details?.data?.reason
  return reason === 'name_duplicate' || reason === 'manual_limit' ? reason : null
}

const RESTORE_REASONS: readonly VersionRestoreReason[] = [
  'path_conflict', 'content_unavailable', 'file_not_in_version',
  'restore_mode_invalid', 'revision_conflict', 'revision_required',
]

export function versionRestoreReason(error: unknown): VersionRestoreReason | null {
  if (!(error instanceof FrontendApiError)) return null
  const details = error.details as { data?: { reason?: unknown } } | null | undefined
  const reason = details?.data?.reason
  return RESTORE_REASONS.find((candidate) => candidate === reason) ?? null
}

function againstQuery(against: VersionAgainst) {
  return encodeURIComponent(against)
}

// --- API Functions ---

export function listVersions(
  projectId: string,
  options: { limit?: number; before?: string | null } = {},
  config?: ApiRequestConfig,
) {
  requireCloudVersions()
  const params = new URLSearchParams()
  params.set('limit', String(options.limit ?? 50))
  if (options.before) params.set('before', options.before)
  return getJson<VersionListResponse>(`${VERSIONS.list(projectId)}?${params.toString()}`, config)
}

export function createVersion(projectId: string, input: CreateVersionInput) {
  requireCloudVersions()
  return postJson<VersionSummary, CreateVersionInput>(VERSIONS.create(projectId), input)
}

export function createAutoVersion(projectId: string, reason: AutoVersionReason) {
  requireCloudVersions()
  return postJson<VersionSummary, { reason: AutoVersionReason }>(VERSIONS.auto(projectId), { reason })
}

export function deleteVersion(projectId: string, versionId: string) {
  requireCloudVersions()
  return deleteFetch<{ deleted: true }>(VERSIONS.remove(projectId, versionId))
}

export function restoreVersion(
  projectId: string,
  versionId: string,
  input: RestoreVersionInput,
) {
  requireCloudVersions()
  return postJson<RestoreVersionResult, RestoreVersionInput>(
    VERSIONS.restore(projectId, versionId),
    input,
  )
}

export function getVersionFiles(
  projectId: string,
  versionId: string,
  against: VersionAgainst,
  config?: ApiRequestConfig,
) {
  requireCloudVersions()
  return getJson<VersionFilesResponse>(
    `${VERSIONS.files(projectId, versionId)}?against=${againstQuery(against)}`,
    config,
  )
}

export function getVersionDiff(
  projectId: string,
  versionId: string,
  path: string,
  against: VersionAgainst,
  config?: ApiRequestConfig,
) {
  requireCloudVersions()
  return getJson<VersionDiffResponse>(
    `${VERSIONS.diff(projectId, versionId)}?path=${encodeURIComponent(path)}&against=${againstQuery(against)}`,
    config,
  )
}

export function downloadVersionFile(projectId: string, versionId: string, path: string) {
  requireCloudVersions()
  return downloadBlob(`${VERSIONS.raw(projectId, versionId)}?path=${encodeURIComponent(path)}`)
}
