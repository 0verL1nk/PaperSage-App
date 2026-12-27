import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionStore } from '@/store'
import { useDeleteDocument, useUploadDocument } from './files-api'
import { deleteGuestDocument, saveGuestDocument } from './guest-local-workspace'
import { deleteFetch } from './client'

vi.mock('./guest-local-workspace', () => ({ saveGuestDocument: vi.fn(), deleteGuestDocument: vi.fn() }))
vi.mock('./client', () => ({ deleteFetch: vi.fn() }))

function renderMutation<T>(hook: () => T) {
  const client = new QueryClient()
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
  })
}

describe('访客资料暂存', () => {
  beforeEach(() => {
    useSessionStore.setState({ isGuest: true })
  })

  afterEach(() => {
    vi.resetAllMocks()
    useSessionStore.setState({ isGuest: false })
  })

  it('仅待确认的上传在本机创建暂存件', async () => {
    const { result } = renderMutation(() => useUploadDocument('paper', null))
    const file = new File(['记录'], '笔记.txt')
    await act(async () => {
      await result.current.mutateAsync({ file, staged: true })
      await result.current.mutateAsync({ file })
    })
    expect(vi.mocked(saveGuestDocument).mock.calls).toEqual([
      ['paper', file, null, undefined, true],
      ['paper', file, null, undefined, undefined],
    ])
  })

  it('关闭后才发起清理也会限定暂存项目，失败仍能提示用户', async () => {
    const onError = vi.fn()
    const { result, unmount } = renderMutation(() => useDeleteDocument('paper', null, { stagedOnly: true, onError }))
    vi.mocked(deleteGuestDocument).mockRejectedValueOnce(new Error('清理失败'))
    const discard = result.current.mutate
    unmount()
    discard('late')
    await waitFor(() => expect(onError).toHaveBeenCalledOnce())
    expect(deleteGuestDocument).toHaveBeenCalledWith('late', 'paper')
    expect(deleteFetch).not.toHaveBeenCalled()
  })

  it('离开访客工作区后不把迟到的本机清理发往其他工作区', async () => {
    const onError = vi.fn()
    const { result, unmount } = renderMutation(() => useDeleteDocument('paper', null, { stagedOnly: true, onError }))
    const discard = result.current.mutate
    unmount()
    useSessionStore.setState({ isGuest: false })
    discard('late')
    await waitFor(() => expect(onError).toHaveBeenCalledOnce())
    expect(deleteGuestDocument).not.toHaveBeenCalled()
    expect(deleteFetch).not.toHaveBeenCalled()
  })
})
