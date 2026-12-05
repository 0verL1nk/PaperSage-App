import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'

vi.mock('@/services/version-api', () => ({
  listVersions: vi.fn(),
  getVersionFiles: vi.fn(),
  getVersionDiff: vi.fn(),
  createVersion: vi.fn(),
  deleteVersion: vi.fn(),
  restoreVersion: vi.fn(),
}))

import { useVersionFiles } from '../use-version-history'
import { getVersionFiles } from '@/services/version-api'

const mockedGetVersionFiles = vi.mocked(getVersionFiles)

const emptyFiles = {
  snapshot: {
    id: 'v1', name: 'v1', kind: 'manual' as const, reason: '' as const, note: null,
    file_count: 1, total_bytes: 10, changed_file_count: 1,
    created_by: null, created_at: '2026-01-01T00:00:00Z',
  },
  against: null,
  files: [],
}

// 面板关闭期间稿件会继续变，全局 30 秒新鲜期会让重新打开的面板沿用旧对比
// （编辑器里明明有改动，面板却显示「与当前内容相同」）。这里用应用的全局配置
// 复现：关闭再打开必须重新取数。
function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } },
  })
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children)
  }
}

describe('useVersionFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('refetches when the panel reopens inside the global stale window', async () => {
    mockedGetVersionFiles.mockResolvedValue(emptyFiles)
    const wrapper = createWrapper()

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useVersionFiles('proj-1', 'v1', 'current', enabled),
      { wrapper, initialProps: { enabled: true } },
    )

    await waitFor(() => expect(mockedGetVersionFiles).toHaveBeenCalledTimes(1))

    rerender({ enabled: false })
    rerender({ enabled: true })

    await waitFor(() => expect(mockedGetVersionFiles).toHaveBeenCalledTimes(2))
  })
})
