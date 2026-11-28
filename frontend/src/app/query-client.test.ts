import { onlineManager } from '@tanstack/react-query'
import { AxiosError, type AxiosAdapter } from 'axios'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { apiClient, getJson } from '@/services/client'
import { createQueryClient } from './query-client'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@wailsio/runtime', () => ({ Call: { ByName: vi.fn() }, Events: { On: vi.fn() } }))

const originalAdapter = apiClient.defaults.adapter

afterEach(() => {
  onlineManager.setOnline(true)
  apiClient.defaults.adapter = originalAdapter
  vi.mocked(toast.error).mockClear()
})

describe('createQueryClient', () => {
  it('runs page queries while offline instead of pausing them before the request starts', async () => {
    onlineManager.setOnline(false)
    const client = createQueryClient()
    const queryFn = vi.fn().mockResolvedValue('ok')

    const result = await Promise.race([
      client.fetchQuery({ queryKey: ['offline-page-query'], queryFn }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('query paused while offline')), 1000)),
    ])

    expect(result).toBe('ok')
    expect(queryFn).toHaveBeenCalledTimes(1)
  })

  it('does not add a second toast for a failed query', async () => {
    const client = createQueryClient()

    await expect(client.fetchQuery({
      queryKey: ['plain-failure'],
      queryFn: () => Promise.reject(new Error('boom')),
    })).rejects.toBeTruthy()

    expect(toast.error).not.toHaveBeenCalled()
  })

  // 回归「打开已删除项目出现两条相同 toast」：请求层弹一条，QueryCache 不再补一条。
  it('keeps exactly one toast for a failed request-backed query', async () => {
    apiClient.defaults.adapter = (async (config) => {
      throw new AxiosError('Not Found', 'ERR_BAD_REQUEST', config, {}, {
        config,
        data: { code: 404, data: null, info: 'Project not found' },
        headers: {},
        status: 404,
        statusText: 'Not Found',
      })
    }) as AxiosAdapter

    const client = createQueryClient()
    await expect(client.fetchQuery({
      queryKey: ['missing-project'],
      queryFn: () => getJson('/api/v1/projects/missing'),
    })).rejects.toBeTruthy()

    const calls = vi.mocked(toast.error).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('请求失败')
    expect(calls[0][1]).toMatchObject({
      id: 'api-error:项目不存在或已被删除',
      description: '项目不存在或已被删除',
    })
  })
})
