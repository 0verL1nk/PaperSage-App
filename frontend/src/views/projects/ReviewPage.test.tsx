import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ChapterReviewPayload, ResearchArtifact } from '@/types/research'
import type { ReviewOptions, ReviewRunView } from '@/types/review'

type LinkProps = { children?: ReactNode; to?: string; search?: unknown; params?: unknown }

const mocks = vi.hoisted(() => ({
  optionsState: { data: null as ReviewOptions | null, isPending: false, error: null as Error | null, refetch: vi.fn() },
  runsState: { data: [] as ReviewRunView[], isPending: false, error: null as Error | null, refetch: vi.fn() },
  artifactsState: { data: [] as ResearchArtifact[], isPending: false, error: null as Error | null, refetch: vi.fn() },
  createMutate: vi.fn(),
  cancelMutate: vi.fn(),
  stream: vi.fn().mockResolvedValue(undefined),
  session: { isGuest: false },
  settings: { settings: { agent: { providers: [{ id: 'p' }] } } as { agent?: { providers: unknown[] } } | null, fetchSettings: vi.fn() },
}))

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ projectId: 'project-1' }),
  Link: ({ children, to, search, params }: LinkProps) => (
    <a
      href="#"
      data-to={to ?? ''}
      data-search={JSON.stringify(search ?? {})}
      data-params={JSON.stringify(params ?? {})}
    >
      {children}
    </a>
  ),
}))
vi.mock('@/services/review-api', () => ({
  useReviewOptions: () => mocks.optionsState,
  useReviewRuns: () => mocks.runsState,
  useCreateReviewRun: () => ({ mutate: mocks.createMutate, isPending: false }),
  useCancelReviewRun: () => ({ mutate: mocks.cancelMutate, isPending: false }),
  streamReviewRun: (...args: unknown[]) => mocks.stream(...args),
  isLiveRun: (run: { status: string } | null | undefined) => run?.status === 'queued' || run?.status === 'running',
  reviewKeys: { runs: (projectId: string) => ['review-runs', projectId] },
}))
vi.mock('@/services/research-api', () => ({ useResearchArtifacts: () => mocks.artifactsState }))
vi.mock('@/services/scenarios-api', () => ({
  useScenarios: () => ({ data: [], isPending: false }),
  scenarioProfile: () => null,
  scenarioFallbackLabel: () => '本科毕业论文',
}))
vi.mock('@/store/session-store', () => ({
  useSessionStore: (selector: (state: { isGuest: boolean }) => unknown) => selector(mocks.session),
}))
vi.mock('@/store/settings-store', () => ({
  useSettingsStore: (selector: (state: typeof mocks.settings) => unknown) => selector(mocks.settings),
}))

import { ReviewPage } from './ReviewPage'

const options: ReviewOptions = {
  scenario: 'undergraduate_thesis',
  scenarioLabel: '本科毕设',
  roots: [{ path: 'main.tex', title: 'main', isDefault: true }],
  units: [{
    id: 'u1', title: '研究方法', kind: 'chapter', filePaths: ['chapters/method.tex'],
    order: 1, sizeBytes: 1200, empty: false,
  }],
  files: [{ path: 'chapters/method.tex', sizeBytes: 1200, kind: 'tex', referenced: true, unitId: 'u1' }],
  dimensions: [
    { key: 'goal_conclusion', label: '章节目标与结论', scope: 'chapter', description: '目标与结论是否一致。' },
    { key: 'cross_section', label: '章节间重复/矛盾', scope: 'collection', description: '章节之间是否矛盾。' },
  ],
  plan: { status: 'missing' },
  limits: { maxFiles: 40, maxUnits: 12, maxSnapshotBytes: 2_000_000 },
  snapshot: [
    { path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n\\input{chapters/method}\n\\end{document}' },
    { path: 'chapters/method.tex', content: '方法\n\\ref{fig:missing}' },
  ],
  snapshotTruncated: false,
  warnings: [],
}

const payload: ChapterReviewPayload = {
  input: { planStatus: 'missing', normsAvailable: false },
  scope: {
    dimensions: ['goal_conclusion'],
    files: ['chapters/method.tex'],
    incremental: false,
  },
  dimensions: [{ key: 'goal_conclusion', status: 'findings' }],
  findings: [{
    id: 'u1-f1',
    dimension: 'goal_conclusion',
    severity: 'high',
    filePath: 'chapters/method.tex',
    lineStart: 12,
    lineEnd: 12,
    quote: '样本量 120 份',
    problem: '正文写 120 份，结论写 200 份',
    basis: [{ kind: 'text', ref: 'chapters/method.tex', filePath: 'chapters/method.tex', quote: '样本量 120 份', lineStart: 12 }],
    nextStep: '把结论里的样本量改成 120 份',
    anchorVerified: true,
  }],
  sourcesRead: [],
}

function artifact(): ResearchArtifact {
  return {
    id: 'a1',
    projectId: 'project-1',
    kind: 'chapter_review',
    state: 'active',
    currentRevision: 1,
    adoptedRevision: null,
    createdAt: '2026-11-29T10:00:00+08:00',
    updatedAt: '2026-11-29T10:00:00+08:00',
    current: {
      id: 'r1', revision: 1, status: 'candidate', origin: 'agent', payload, createdAt: '2026-11-29T10:00:00+08:00',
    },
  }
}

function runningRun(overrides: Partial<ReviewRunView> = {}): ReviewRunView {
  return {
    id: 'run-1',
    status: 'running',
    scope: { dimensions: ['goal_conclusion'], files: ['chapters/method.tex'], incremental: false },
    incremental: false,
    progress: { total: 2, finished: 1, reused: 0, failed: 0, current: ['研究方法'] },
    units: [{
      id: 'ru1', seq: 1, kind: 'chapter', label: '研究方法', filePaths: ['chapters/method.tex'],
      dimensions: ['goal_conclusion'], status: 'succeeded', reused: false, findings: 1,
    }],
    createdAt: '2026-11-29T10:00:00+08:00',
    elapsedMs: 65_000,
    ...overrides,
  }
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><ReviewPage /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.isGuest = false
  mocks.settings.settings = { agent: { providers: [{ id: 'p' }] } }
  mocks.optionsState.data = options
  mocks.optionsState.isPending = false
  mocks.optionsState.error = null
  mocks.runsState.data = []
  mocks.artifactsState.data = [artifact()]
  mocks.artifactsState.isPending = false
  mocks.artifactsState.error = null
})

describe('ReviewPage 检查工作台', () => {
  it('把格式自检、检查意见与原文依据分开呈现', () => {
    renderPage()

    expect(screen.getByText('格式与结构自检')).toBeTruthy()
    expect(screen.getByText('引用了不存在的标签')).toBeTruthy()
    expect(screen.getByText('检查意见')).toBeTruthy()
    expect(screen.getByText('正文写 120 份，结论写 200 份')).toBeTruthy()
    // 列表里直接给出「第 N 行」，不用先打开抽屉才能跳。
    const rowLink = screen.getByText('第 12 行').closest('a')
    expect(rowLink?.getAttribute('data-search')).toContain('"file":"chapters/method.tex"')
    expect(rowLink?.getAttribute('data-search')).toContain('"line":12')

    fireEvent.click(screen.getByText('正文写 120 份，结论写 200 份'))
    expect(screen.getByText('检查依据')).toBeTruthy()
    expect(screen.getByText('把结论里的样本量改成 120 份')).toBeTruthy()
    const link = screen.getByText(/打开写作页定位到第 12 行/).closest('a')
    expect(link?.getAttribute('data-search')).toContain('"file":"chapters/method.tex"')
    expect(link?.getAttribute('data-search')).toContain('"line":12')
  })

  it('按勾选的章节与检查项创建检查任务', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /开始检查/ }))

    expect(mocks.createMutate).toHaveBeenCalledTimes(1)
    const input = mocks.createMutate.mock.calls[0][0] as {
      clientRequestId: string
      scope: { filePaths: string[]; dimensions: string[]; incremental: boolean }
    }
    expect(input.clientRequestId).toBeTruthy()
    expect(input.scope.filePaths).toEqual(['chapters/method.tex'])
    expect(input.scope.dimensions).toEqual(['goal_conclusion', 'cross_section'])
  })

  it('订阅真实进度并可取消', () => {
    mocks.runsState.data = [runningRun()]
    renderPage()

    expect(screen.getByText('正在检查 1/2 项')).toBeTruthy()
    expect(mocks.stream).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /取消检查/ }))
    expect(mocks.cancelMutate).toHaveBeenCalledWith('run-1', expect.anything())
  })

  it('不把未覆盖说成通过，也不出现内部说法', () => {
    mocks.artifactsState.data = []
    renderPage()

    expect(screen.getByText('还没有检查结果')).toBeTruthy()
    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/置信度|确定性|产物|会话|导师/)
    expect(text).not.toMatch(/全部通过|已通过/)
  })

  it('游客先看到本机自检，仅 AI 审阅需要登录', () => {
    mocks.session.isGuest = true
    renderPage()

    const local = screen.getByRole('heading', { name: '格式与结构自检' })
    expect(screen.getByText(/在本机核对/)).toBeVisible()
    const gate = screen.getByRole('region', { name: 'AI 审阅' })
    expect(gate).toHaveTextContent('登录后可使用 AI 审阅')
    expect(local.compareDocumentPosition(gate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText('登录后使用提交前检查')).toBeNull()
    expect(screen.queryByRole('button', { name: /开始检查/ })).toBeNull()
    const loginLink = screen.getByRole('link', { name: '去登录' })
    expect(loginLink.getAttribute('data-to')).toBe('/auth')
    // 登录后回到当前检查页，而不是把所有游客都丢到项目列表。
    expect(loginLink.getAttribute('data-search')).toContain('"redirect":"/project/project-1/review"')
  })

  it('模型额度用尽时说清是模型不可用，并给出配置模型入口', () => {
    mocks.createMutate.mockImplementation(
      (_input: unknown, opts: { onSuccess: (run: ReviewRunView) => void }) =>
        opts.onSuccess(runningRun({
          id: 'run-failed',
          status: 'failed',
          error: '所有检查单元都失败了（27 个）：模型调用达到限额，请稍后重试',
        })),
    )
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: /开始检查/ }))

    expect(screen.getByText('模型暂时不可用')).toBeTruthy()
    expect(screen.getByText(/不是你写的章节/)).toBeTruthy()
    const configureLink = screen.getByRole('link', { name: '配置自己的模型' })
    expect(configureLink.getAttribute('data-to')).toBe('/app/settings')
    // 直达 AI 助手页签，别让学生停在「常规」页再找一次。
    expect(configureLink.getAttribute('data-search')).toContain('"tab":"agent"')
    // 不能只甩一句「请稍后重试」：那会让学生以为是网络问题而反复点重试。
    expect(screen.queryByText(/^检查没能跑完/)).toBeNull()
  })

  it('刷新后按服务端保存的失败记录恢复失败态，不改口说还没跑过', () => {
    mocks.artifactsState.data = []
    // 刷新后内存态（startedHere）已丢，只剩服务端返回的失败记录。
    mocks.runsState.data = [runningRun({
      id: 'run-failed-saved',
      status: 'failed',
      error: '所有检查单元都失败了（27 个）：模型调用达到限额，请稍后重试',
      progress: { total: 27, finished: 0, reused: 0, failed: 27, current: [] },
      units: [],
    })]
    renderPage()

    expect(screen.getByText('模型暂时不可用')).toBeTruthy()
    expect(screen.getByRole('link', { name: '配置自己的模型' })).toBeTruthy()
    // 「未覆盖」不能再写成「还没跑过检查」。
    expect(screen.getByText(/上次检查未完成/)).toBeTruthy()
    expect(screen.queryByText(/还没跑过检查/)).toBeNull()
  })

  it('最近一次检查成功时，不翻出更早的失败记录', () => {
    mocks.runsState.data = [
      runningRun({ id: 'run-ok', status: 'succeeded' }),
      runningRun({ id: 'run-old-failed', status: 'failed', error: '模型调用达到限额' }),
    ]
    renderPage()

    expect(screen.queryByText('模型暂时不可用')).toBeNull()
  })
})
