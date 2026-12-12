import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AxiosError, type AxiosAdapter } from 'axios'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { apiClient } from '@/services/client'
import { createQueryClient } from '@/app/query-client'
import type { ResearchArtifact } from '@/types/research'

import { ResearchArtifactsPanel } from './ResearchArtifactsPanel'

// client.ts → lib/desktop.ts 会 import Wails runtime；jsdom 里保持惰性。
vi.mock('@wailsio/runtime', () => ({ Call: { ByName: vi.fn() }, Events: { On: vi.fn() } }))
// services 链路会带进 react-pdf/pdfjs，jsdom 没有 DOMMatrix（同 PreparePage.test）。
vi.mock('react-pdf', () => ({
  pdfjs: {
    getDocument: vi.fn(),
    GlobalWorkerOptions: {},
    PDFDataRangeTransport: class PDFDataRangeTransport {},
    version: '5.4.296',
  },
}))

const artifact: ResearchArtifact = {
  id: 'a1', projectId: 'p1', kind: 'chapter_plan', state: 'active',
  currentRevision: 2, adoptedRevision: null, createdAt: '', updatedAt: '',
  current: {
    id: 'r2', revision: 2, status: 'candidate', origin: 'agent', createdAt: '',
    payload: { sections: [{ id: 's1', title: '引言', responsibility: '提出问题', order: 1 }] },
  },
  revisions: [],
}

function envelope(data: unknown) {
  return { code: 200, data, info: '' }
}

const originalAdapter = apiClient.defaults.adapter

describe('ResearchArtifactsPanel 失败提示不重复', () => {
  beforeEach(() => {
    // 列表查询正常返回；「拒绝」请求模拟真实断网（无 response）。
    apiClient.defaults.adapter = (async (config) => {
      const url = config.url ?? ''
      if (url.includes('/research-artifacts/a1/reject')) {
        throw new AxiosError('Network Error', 'ERR_NETWORK', config, {})
      }
      if (url.includes('/research-artifacts')) {
        return { config, data: envelope([artifact]), headers: {}, status: 200, statusText: 'OK' }
      }
      return { config, data: envelope([]), headers: {}, status: 200, statusText: 'OK' }
    }) as AxiosAdapter
  })

  afterEach(() => {
    apiClient.defaults.adapter = originalAdapter
    toast.dismiss()
    vi.restoreAllMocks()
  })

  it('一次网络失败只保留一条操作级中文 toast', async () => {
    const view = render(
      <QueryClientProvider client={createQueryClient()}>
        <ResearchArtifactsPanel projectId="p1" />
        <Toaster />
      </QueryClientProvider>,
    )

    fireEvent.click(await screen.findByText('章节计划（1 节）'))
    fireEvent.click(screen.getByRole('button', { name: '忽略' }))

    await waitFor(() => {
      expect(view.container.querySelectorAll('[data-sonner-toast]')).toHaveLength(1)
    })
    // 给全局 toast（若存在）留出落地时间，确认没有第二条。
    await new Promise((resolve) => setTimeout(resolve, 50))
    const toasts = view.container.querySelectorAll('[data-sonner-toast]')
    expect(toasts).toHaveLength(1)
    expect(toasts[0].textContent).toContain('忽略失败')
    expect(toasts[0].textContent).not.toContain('无法连接到服务器')
  })
})

// HELE-24 M4：新建会立刻生成候选 v1，所以先确认再落库。
describe('ResearchArtifactsPanel 新建章节计划先确认', () => {
  let createCalls = 0

  beforeEach(() => {
    createCalls = 0
    apiClient.defaults.adapter = (async (config) => {
      const url = config.url ?? ''
      if (config.method === 'post' && url.includes('/research-artifacts')) {
        createCalls += 1
        return { config, data: envelope({ ...artifact, id: 'a2' }), headers: {}, status: 200, statusText: 'OK' }
      }
      if (url.includes('/research-artifacts')) {
        return { config, data: envelope([artifact]), headers: {}, status: 200, statusText: 'OK' }
      }
      return { config, data: envelope([]), headers: {}, status: 200, statusText: 'OK' }
    }) as AxiosAdapter
  })

  afterEach(() => {
    apiClient.defaults.adapter = originalAdapter
    toast.dismiss()
  })

  function renderPanel() {
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <ResearchArtifactsPanel projectId="p1" />
        <Toaster />
      </QueryClientProvider>,
    )
  }

  it('第一次点击只弹确认，确认后才创建', async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: '新建章节计划' }))

    expect(await screen.findByText(/将新建第 1 版空白章节计划/)).toBeInTheDocument()
    expect(createCalls).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: '新建并编辑' }))
    await waitFor(() => expect(createCalls).toBe(1))
  })

  it('取消后不创建任何记录', async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: '新建章节计划' }))
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))

    await waitFor(() => expect(screen.queryByText(/将新建第 1 版空白章节计划/)).not.toBeInTheDocument())
    expect(createCalls).toBe(0)
  })
})
