import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NormsPage } from './NormsPage'
import { useSessionStore } from '@/store'
import type { NormEntryPage, NormPack } from '@/types/norms'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode; className?: string }) => <a href={to} {...props}>{children}</a>,
}))

const builtinPack: NormPack = {
  id: 'p-builtin',
  key: 'cn-undergrad-thesis-general-2026',
  name: '本科毕业论文通用学术规范（2026 版）',
  authority: 'standard',
  edition: '2026',
  scenario: 'undergraduate_thesis',
  isBuiltin: true,
  state: 'active',
  entryCount: 15,
}

const ownPack: NormPack = {
  id: 'p-own',
  key: 'my-lab-rules',
  name: '实验室补充要求',
  authority: 'user',
  edition: '',
  scenario: 'undergraduate_thesis',
  isBuiltin: false,
  state: 'active',
  entryCount: 0,
}

const emptyPage: NormEntryPage = { items: [], total: 0, page: 1, pageSize: 50 }
const packs: { data: NormPack[]; isLoading: boolean; error: Error | null; refetch: () => void } = {
  data: [builtinPack, ownPack],
  isLoading: false,
  error: null,
  refetch: vi.fn(),
}
const entries: { data: NormEntryPage; isLoading: boolean; error: Error | null; refetch: () => void } = {
  data: emptyPage,
  isLoading: false,
  error: null,
  refetch: vi.fn(),
}

vi.mock('@/services/norms-api', () => ({
  useNormPacks: () => packs,
  useNormEntries: () => entries,
  useNormEntry: () => ({ data: undefined, isLoading: false, error: null, refetch: vi.fn() }),
  useCreateEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useUpdateEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDeleteEntry: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useCreatePack: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useDeletePack: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}))

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}

describe('NormsPage', () => {
  beforeEach(() => {
    packs.data = [builtinPack, ownPack]
    entries.data = emptyPage
    useSessionStore.setState({ isGuest: false })
  })

  it('游客只看到登录引导，不显示读取失败与重试', () => {
    useSessionStore.setState({ isGuest: true })
    render(wrap(<NormsPage />))

    expect(screen.getByRole('heading', { name: '登录后使用规范库' })).toBeInTheDocument()
    expect(screen.getByText('在不同项目中选择并复用写作规范。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '登录' })).toHaveAttribute('href', '/auth')
    // 整页已是登录引导，右上角再挂一个永远点不动的「新建规范包」只会被当成故障。
    expect(screen.queryByRole('button', { name: /新建规范包/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/读取失败/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
  })

  it('列出规范包并说明内置只读', () => {
    render(wrap(<NormsPage />))
    expect(screen.getByRole('heading', { name: '规范库' })).toBeInTheDocument()
    expect(screen.getByText('本科毕业论文通用学术规范（2026 版）')).toBeInTheDocument()
    expect(screen.getByText(/内置规范只读/)).toBeInTheDocument()
  })

  it('未选包时不能新增条目，并给出原因', () => {
    render(wrap(<NormsPage />))
    const addButton = screen.getByRole('button', { name: /新增条目/ })
    expect(addButton).toBeDisabled()
    expect(addButton).toHaveAttribute('title', expect.stringContaining('内置规范只读'))
  })

  it('选中自建包后可以打开新增条目表单', () => {
    render(wrap(<NormsPage />))
    fireEvent.click(screen.getByText('实验室补充要求'))
    const addButton = screen.getByRole('button', { name: /新增条目/ })
    expect(addButton).toBeEnabled()
    fireEvent.click(addButton)
    expect(screen.getByText('新增规范条目')).toBeInTheDocument()
    expect(screen.getByText('规则说明（必填）')).toBeInTheDocument()
  })

  it('空表单保存时逐个必填项内联报错，并聚焦第一个错误字段', () => {
    render(wrap(<NormsPage />))
    fireEvent.click(screen.getByText('实验室补充要求'))
    fireEvent.click(screen.getByRole('button', { name: /新增条目/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(screen.getByText('请填写条目标题')).toBeInTheDocument()
    expect(screen.getByText('请填写条目编号')).toBeInTheDocument()
    expect(screen.getByText('请写清这条规范要求什么')).toBeInTheDocument()
    expect(screen.getByText('请填写来源出处，方便日后核对')).toBeInTheDocument()
    expect(document.activeElement).toBe(document.getElementById('norm-entry-title'))
  })

  it('没有条目时给出空态而不是空白列表', () => {
    render(wrap(<NormsPage />))
    // 未选包、无筛选条件：库里就是空的，不要用「没有匹配」误导用户去改筛选。
    expect(screen.getByText('暂无规范条目')).toBeInTheDocument()
  })

  it('自建包为空时提示去新增条目，而不是让用户换筛选条件', () => {
    render(wrap(<NormsPage />))
    fireEvent.click(screen.getByText('实验室补充要求'))
    expect(screen.getByText(/暂无条目，点击「新增条目」添加/)).toBeInTheDocument()
  })
})
