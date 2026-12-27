/**
 * TrashPage tests
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

// Mock router
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string; [key: string]: unknown }) => (
    <a href={to} {...props}>{children}</a>
  ),
}))

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }))

// Mock the API hooks（ProjectDeleteDialog 用真实组件，验证失败态确实渲染在对话框内）
vi.mock('@/services/projects-api', () => ({
  useTrash: vi.fn(),
  useRestoreProject: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  usePermanentDeleteProject: vi.fn(() => ({
    mutateAsync,
    isPending: false,
  })),
}))

// Mock lucide icons
vi.mock('lucide-react', () => ({
  Trash2: () => <span>Trash2</span>,
  RotateCcw: () => <span>RotateCcw</span>,
  AlertTriangle: () => <span>AlertTriangle</span>,
  AlertCircle: () => <span>AlertCircle</span>,
  ArrowLeft: () => <span>ArrowLeft</span>,
  FolderGit2: () => <span>FolderGit2</span>,
  XIcon: () => <span>XIcon</span>,
  Inbox: () => <span>Inbox</span>,
  TriangleAlert: () => <span>TriangleAlert</span>,
  LoaderCircle: () => <span>LoaderCircle</span>,
}))

// 真实 ProjectDeleteDialog 依赖 useTranslation
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { useTrash } from '@/services/projects-api'
import { FrontendApiError } from '@/services/errors'
import { TrashPage } from './TrashPage'

// Test wrapper
function TestWrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

const deletedProject = {
  type: 'project',
  id: 'trash-1',
  name: '含资料项目',
  deleted_at: '2024-01-01T00:00:00Z',
}

function renderWithItems(items: unknown[]) {
  vi.mocked(useTrash).mockReturnValue({
    data: items,
    isLoading: false,
    error: null,
  } as never)
  return render(
    <TestWrapper>
      <TrashPage />
    </TestWrapper>
  )
}

async function openPurgeDialog() {
  fireEvent.click(await screen.findByRole('button', { name: /彻底删除/ }))
  fireEvent.click(await screen.findByRole('button', { name: '永久删除' }))
}

describe('TrashPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mutateAsync.mockReset()
  })

  it('should render trash page', () => {
    renderWithItems([])
    expect(screen.getByText('回收站')).toBeInTheDocument()
  })

  it('should display deleted items when loaded', async () => {
    renderWithItems([deletedProject])

    await waitFor(() => {
      expect(screen.getByText('含资料项目')).toBeInTheDocument()
    })
  })

  it('should show empty state when no items', async () => {
    renderWithItems([])

    await waitFor(() => {
      expect(screen.getByText('没有待恢复的项目')).toBeInTheDocument()
    })
    expect(screen.getByText('近期删除的项目会出现在这里。')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回项目' })).toHaveAttribute('href', '/app/projects')
  })

  it('shows the failure reason inside the dialog and stays open', async () => {
    mutateAsync.mockRejectedValue(new FrontendApiError('永久删除失败，请稍后重试。', {
      kind: 'backend',
      code: 500,
      info: 'Project purge failed',
    }))
    renderWithItems([deletedProject])

    await openPurgeDialog()

    expect(await screen.findByRole('alert')).toHaveTextContent('永久删除失败，请稍后重试。')
    expect(screen.getByText(/确定要永久删除/)).toBeInTheDocument()

    // 失败后仍可取消关闭，不是死路。
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    await waitFor(() => {
      expect(screen.queryByText(/确定要永久删除/)).not.toBeInTheDocument()
    })
  })

  it('closes the dialog after a successful permanent delete', async () => {
    mutateAsync.mockResolvedValue({ id: 'trash-1' })
    renderWithItems([deletedProject])

    await openPurgeDialog()

    await waitFor(() => {
      expect(screen.queryByText(/确定要永久删除/)).not.toBeInTheDocument()
    })
    expect(mutateAsync).toHaveBeenCalledWith('trash-1')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
