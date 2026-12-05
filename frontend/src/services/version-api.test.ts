import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./client', () => ({
  getJson: vi.fn(),
  postJson: vi.fn(),
  deleteFetch: vi.fn(),
  downloadBlob: vi.fn(),
}))

import { deleteFetch, downloadBlob, getJson, postJson } from './client'
import {
  createAutoVersion,
  createVersion,
  deleteVersion,
  downloadVersionFile,
  getVersionDiff,
  getVersionFiles,
  listVersions,
  restoreVersion,
  versionConflictReason,
  versionRestoreReason,
  type VersionSummary,
} from './version-api'
import { FrontendApiError } from './errors'
import { GuestCapabilityError } from './guest-local-workspace'
import { useSessionStore } from '@/store'

const mockedGetJson = vi.mocked(getJson)
const mockedPostJson = vi.mocked(postJson)
const mockedDeleteFetch = vi.mocked(deleteFetch)
const mockedDownloadBlob = vi.mocked(downloadBlob)

const version: VersionSummary = {
  id: 'v1',
  name: '初稿完成',
  kind: 'manual',
  reason: '',
  note: null,
  file_count: 3,
  total_bytes: 1200,
  changed_file_count: 2,
  created_by: null,
  created_at: '2026-01-01T00:00:00Z',
}

describe('version-api', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSessionStore.setState({ isGuest: false })
  })

  afterEach(() => {
    useSessionStore.setState({ isGuest: false })
  })

  it('lists versions with the frozen query parameters', async () => {
    mockedGetJson.mockResolvedValue({ items: [version], next_cursor: 'cursor-2' })

    const result = await listVersions('p1', { limit: 20, before: 'cursor-1' })

    expect(mockedGetJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots?limit=20&before=cursor-1',
      undefined,
    )
    expect(result).toEqual({ items: [version], next_cursor: 'cursor-2' })
  })

  it('defaults the page size to 50', async () => {
    mockedGetJson.mockResolvedValue({ items: [], next_cursor: null })
    await listVersions('p1')
    expect(mockedGetJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots?limit=50',
      undefined,
    )
  })

  it('creates a manual version through POST', async () => {
    mockedPostJson.mockResolvedValue(version)
    const result = await createVersion('p1', { name: '初稿完成', note: '提交前' })
    expect(mockedPostJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots',
      { name: '初稿完成', note: '提交前' },
    )
    expect(result).toEqual(version)
  })

  it('creates an automatic version with only its trigger reason', async () => {
    mockedPostJson.mockResolvedValue({ ...version, kind: 'auto', reason: 'sync_import', name: null })
    await createAutoVersion('p1', 'sync_import')
    expect(mockedPostJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots/auto',
      { reason: 'sync_import' },
    )
  })

  it('deletes a version through DELETE', async () => {
    mockedDeleteFetch.mockResolvedValue(undefined as never)
    await deleteVersion('p1', 'v1')
    expect(mockedDeleteFetch).toHaveBeenCalledWith('/api/v1/projects/p1/version-snapshots/v1')
  })

  it('reads file changes against current or another version', async () => {
    mockedGetJson.mockResolvedValue({ snapshot: version, against: null, files: [] })

    await getVersionFiles('p1', 'v1', 'current')
    expect(mockedGetJson).toHaveBeenLastCalledWith(
      '/api/v1/projects/p1/version-snapshots/v1/files?against=current',
      undefined,
    )

    await getVersionFiles('p1', 'v1', 'v0')
    expect(mockedGetJson).toHaveBeenLastCalledWith(
      '/api/v1/projects/p1/version-snapshots/v1/files?against=v0',
      undefined,
    )
  })

  it('encodes the file path in the change request', async () => {
    mockedGetJson.mockResolvedValue({})

    await getVersionDiff('p1', 'v1', 'chapters/第 1 章.tex', 'current')

    expect(mockedGetJson).toHaveBeenCalledWith(
      `/api/v1/projects/p1/version-snapshots/v1/diff?path=${encodeURIComponent('chapters/第 1 章.tex')}&against=current`,
      undefined,
    )
  })

  it('downloads the raw file of a version', async () => {
    const blob = new Blob(['hello'])
    mockedDownloadBlob.mockResolvedValue(blob)

    const result = await downloadVersionFile('p1', 'v1', 'chapters/第 1 章.tex')

    expect(mockedDownloadBlob).toHaveBeenCalledWith(
      `/api/v1/projects/p1/version-snapshots/v1/raw?path=${encodeURIComponent('chapters/第 1 章.tex')}`,
    )
    expect(result).toBe(blob)
  })

  it('rejects every version call in guest mode without touching the network', async () => {
    useSessionStore.setState({ isGuest: true })

    // 游客检查发生在发请求之前，与 latex-api 一样同步抛出能力限制。
    expect(() => listVersions('p1')).toThrow(GuestCapabilityError)
    expect(() => createVersion('p1', { name: '初稿' })).toThrow(GuestCapabilityError)
    expect(() => createAutoVersion('p1', 'sync_import')).toThrow(GuestCapabilityError)
    expect(() => deleteVersion('p1', 'v1')).toThrow(GuestCapabilityError)
    expect(() => restoreVersion('p1', 'v1', { mode: 'all' })).toThrow(GuestCapabilityError)
    expect(() => getVersionFiles('p1', 'v1', 'current')).toThrow(GuestCapabilityError)
    expect(() => getVersionDiff('p1', 'v1', 'main.tex', 'current')).toThrow(GuestCapabilityError)
    expect(() => downloadVersionFile('p1', 'v1', 'main.tex')).toThrow(GuestCapabilityError)

    expect(mockedGetJson).not.toHaveBeenCalled()
    expect(mockedPostJson).not.toHaveBeenCalled()
    expect(mockedDeleteFetch).not.toHaveBeenCalled()
    expect(mockedDownloadBlob).not.toHaveBeenCalled()
  })

  it('restores a whole version with the frozen body', async () => {
    const result = {
      already_current: false,
      restored: 2,
      moved: 1,
      revived: 1,
      deleted: 1,
      pre_restore_snapshot_id: 'pre-1',
    }
    mockedPostJson.mockResolvedValue(result)

    await expect(restoreVersion('p1', 'v1', { mode: 'all' })).resolves.toEqual(result)
    expect(mockedPostJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots/v1/restore',
      { mode: 'all' },
    )
  })

  it('restores one file and keeps the path in the body', async () => {
    mockedPostJson.mockResolvedValue({})
    await restoreVersion('p1', 'v1', { mode: 'file', file_path: 'chapters/第 1 章.tex' })
    expect(mockedPostJson).toHaveBeenCalledWith(
      '/api/v1/projects/p1/version-snapshots/v1/restore',
      { mode: 'file', file_path: 'chapters/第 1 章.tex' },
    )
  })

  it('reads the restore reason from the envelope data', () => {
    const reason = (value: unknown) => versionRestoreReason(new FrontendApiError('请求失败', {
      kind: 'backend',
      status: 409,
      details: { code: 409, data: { reason: value }, info: 'conflict' },
    }))

    expect(reason('path_conflict')).toBe('path_conflict')
    expect(reason('content_unavailable')).toBe('content_unavailable')
    expect(reason('file_not_in_version')).toBe('file_not_in_version')
    expect(reason('revision_conflict')).toBe('revision_conflict')
    expect(reason('revision_required')).toBe('revision_required')
    expect(reason('unknown_reason')).toBeNull()
    expect(versionRestoreReason(new FrontendApiError('请求失败', { kind: 'backend', status: 500 })))
      .toBeNull()
    expect(versionRestoreReason(new Error('boom'))).toBeNull()
  })

  it('reads the conflict reason from the envelope data', () => {
    const duplicate = new FrontendApiError('请求失败', {
      kind: 'backend',
      status: 409,
      details: { code: 409, data: { reason: 'name_duplicate' }, info: 'conflict' },
    })
    expect(versionConflictReason(duplicate)).toBe('name_duplicate')

    const limit = new FrontendApiError('请求失败', {
      kind: 'backend',
      status: 409,
      details: { code: 409, data: { reason: 'manual_limit' }, info: 'conflict' },
    })
    expect(versionConflictReason(limit)).toBe('manual_limit')

    expect(versionConflictReason(new FrontendApiError('请求失败', { kind: 'backend', status: 500 })))
      .toBeNull()
    expect(versionConflictReason(new Error('boom'))).toBeNull()
  })
})
