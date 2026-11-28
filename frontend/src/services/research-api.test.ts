import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  post: vi.fn(),
  deleteFetch: vi.fn(),
  get: vi.fn(),
}))

vi.mock('@/services', () => ({
  post: api.post,
  get: api.get,
  deleteFetch: api.deleteFetch,
  PAGE_QUERY_TIMEOUT_MS: 15_000,
}))

vi.mock('@/store', () => ({
  useSessionStore: { getState: () => ({ isGuest: false }) },
}))

import {
  useAddResearchRevision,
  useAdoptResearchRevision,
  useCreateResearchArtifact,
  useDeleteResearchArtifact,
  useRejectResearchRevision,
} from './research-api'
import { RESEARCH } from './api-routes'

function renderMutation<T>(hook: () => T) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children)
  return renderHook(hook, { wrapper })
}

// 面板负责操作级失败提示，请求层必须关闭全局 toast，避免同一次失败弹两条。
const quiet = { skipGlobalLoading: true }

describe('科研产物写操作关闭全局 toast', () => {
  beforeEach(() => {
    api.post.mockReset().mockResolvedValue({ id: 'a1' })
    api.deleteFetch.mockReset().mockResolvedValue(undefined)
    api.get.mockReset().mockResolvedValue([])
  })

  it('创建章节计划', async () => {
    const { result } = renderMutation(() => useCreateResearchArtifact('p1'))
    await act(async () => {
      await result.current.mutateAsync({ kind: 'chapter_plan', payload: { sections: [] }, origin: 'user' })
    })
    expect(api.post).toHaveBeenCalledWith(RESEARCH.create('p1'), expect.anything(), quiet)
  })

  it('保存修订', async () => {
    const { result } = renderMutation(() => useAddResearchRevision('p1'))
    await act(async () => {
      await result.current.mutateAsync({
        artifactId: 'a1',
        input: { expectedRevision: 1, payload: { sections: [] }, origin: 'user' },
      })
    })
    expect(api.post).toHaveBeenCalledWith(RESEARCH.addRevision('a1'), expect.anything(), quiet)
  })

  it('采用修订', async () => {
    const { result } = renderMutation(() => useAdoptResearchRevision('p1'))
    await act(async () => {
      await result.current.mutateAsync({ artifactId: 'a1', revision: 2, expectedRevision: 2 })
    })
    expect(api.post).toHaveBeenCalledWith(RESEARCH.adopt('a1'), { revision: 2, expectedRevision: 2 }, quiet)
  })

  it('拒绝修订', async () => {
    const { result } = renderMutation(() => useRejectResearchRevision('p1'))
    await act(async () => {
      await result.current.mutateAsync({ artifactId: 'a1', revision: 2, expectedRevision: 2 })
    })
    expect(api.post).toHaveBeenCalledWith(RESEARCH.reject('a1'), { revision: 2, expectedRevision: 2 }, quiet)
  })

  it('删除产物', async () => {
    const { result } = renderMutation(() => useDeleteResearchArtifact('p1'))
    await act(async () => {
      await result.current.mutateAsync('a1')
    })
    expect(api.deleteFetch).toHaveBeenCalledWith(RESEARCH.delete('a1'), quiet)
  })
})
