import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CompileTimings, ProjectCompileState } from '@/store/compile-store'

import { CompileProgress, CompileTimingSummary } from '../compile-progress'

function compileState(overrides: Partial<ProjectCompileState> = {}): ProjectCompileState {
  return {
    phase: 'compiling',
    projectName: '论文一',
    jobId: 'job-1',
    buildId: null,
    progressMessage: '正在编译（第 1/5 遍）',
    license: null,
    resources: {},
    pdf: null,
    synctex: null,
    error: null,
    logs: null,
    warning: null,
    issues: [],
    rootFile: null,
    compiler: null,
    pendingUpload: null,
    retryingUpload: false,
    diagnosticStatus: null,
    diagnosticId: null,
    stage: 'compile',
    startedAt: Date.now(),
    formatCacheHit: null,
    pass: null,
    lastCompileMs: null,
    timings: null,
    ...overrides,
  }
}

function compileTimings(overrides: Partial<CompileTimings> = {}): CompileTimings {
  return {
    totalMs: 754_000,
    prepareMs: 3_000,
    jobCreateMs: 1_000,
    engineMs: 2_000,
    formatMs: 492_000,
    formatCached: false,
    resourceMs: 185_000,
    resources: {
      format: { loaded: 120, cached: 0, bytes: 45 * 1024 * 1024, ms: 160_000 },
      document: { loaded: 50, cached: 30, bytes: 12 * 1024 * 1024, ms: 25_000 },
    },
    passes: [12_000, 11_000, 10_000, 11_000, 11_000],
    convertMs: 30_000,
    synctexMs: 1_000,
    uploadMs: 2_000,
    ...overrides,
  }
}

describe('CompileProgress', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the live stage, elapsed time and a working cancel action', () => {
    const onCancel = vi.fn()
    render(
      <CompileProgress
        state={compileState({ stage: 'compile', progressMessage: '正在编译（第 2/5 遍）' })}
        hasPreviousPdf={false}
        onCancel={onCancel}
      />,
    )

    expect(screen.getByText('正在编译（第 2/5 遍）')).toBeInTheDocument()
    expect(screen.getByText(/已用时/)).toBeInTheDocument()
    expect(screen.getByText('排版并生成 PDF')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(5)

    // 取消按钮必须排在阶段列表之前：320px 首屏要能直接看到带文字的操作。
    const cancelButton = screen.getByRole('button', { name: '取消编译' })
    const stageList = screen.getByRole('list', { name: '编译阶段' })
    expect(cancelButton.compareDocumentPosition(stageList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(cancelButton)

    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('ticks the elapsed time every second', () => {
    vi.useFakeTimers()
    const startedAt = Date.now()
    render(
      <CompileProgress state={compileState({ startedAt })} hasPreviousPdf={false} onCancel={vi.fn()} />,
    )

    expect(screen.getByText(/已用时/)).toHaveTextContent('已用时 0:00')

    act(() => {
      vi.advanceTimersByTime(65_000)
    })

    expect(screen.getByText(/已用时/)).toHaveTextContent('已用时 1:05')
  })

  it('explains the first cold compile honestly instead of promising minutes', () => {
    const { rerender } = render(
      <CompileProgress state={compileState({ formatCacheHit: false })} hasPreviousPdf={false} onCancel={vi.fn()} />,
    )

    expect(screen.getByText(/首次编译需要在本机准备 LaTeX 环境/)).toBeInTheDocument()
    expect(screen.getByText(/可能需要数分钟到十几分钟/)).toBeInTheDocument()
    expect(screen.queryByText(/1–3 分钟/)).not.toBeInTheDocument()
    expect(screen.queryByText(/几秒/)).not.toBeInTheDocument()

    rerender(
      <CompileProgress state={compileState({ formatCacheHit: true })} hasPreviousPdf={false} onCancel={vi.fn()} />,
    )

    expect(screen.getByText(/LaTeX 环境已就绪/)).toBeInTheDocument()
    expect(screen.queryByText(/首次编译需要在本机准备/)).not.toBeInTheDocument()
  })

  it('estimates the remaining time only from this device’s last compile', () => {
    const startedAt = Date.now() - 65_000
    render(
      <CompileProgress
        state={compileState({ startedAt, lastCompileMs: 600_000 })}
        hasPreviousPdf={false}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText(/按本机上次编译估算，预计还需约 8:55/)).toBeInTheDocument()
  })

  it('stops counting down once the previous total has been exceeded', () => {
    const startedAt = Date.now() - 90_000
    render(
      <CompileProgress
        state={compileState({ startedAt, lastCompileMs: 60_000 })}
        hasPreviousPdf={false}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText(/本次已超过本机上次的编译用时/)).toBeInTheDocument()
    expect(screen.queryByText(/预计还需约/)).not.toBeInTheDocument()
  })

  it('shows the current TeX pass', () => {
    render(
      <CompileProgress
        state={compileState({ stage: 'compile', pass: { index: 2, total: 5 } })}
        hasPreviousPdf={false}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText('排版第 2/5 遍')).toBeInTheDocument()
  })

  it('counts loaded resources with cache, network and byte totals', () => {
    render(
      <CompileProgress
        state={compileState({
          stage: 'resource',
          resources: {
            'package:ctex.sty': { name: 'ctex.sty', kind: 'package', state: 'loading' },
            'package:amsmath.sty': { name: 'amsmath.sty', kind: 'package', state: 'loaded', cached: true, bytes: 2048 },
            'font:FandolSong.otf': { name: 'FandolSong.otf', kind: 'font', state: 'loaded', bytes: 5 * 1024 * 1024 },
          },
        })}
        hasPreviousPdf={false}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText(/已加载 2 项宏包\/字体资源（本机缓存 1 项），网络下载 1 项/)).toBeInTheDocument()
    expect(screen.getByText(/共 5\.0 MB/)).toBeInTheDocument()
    expect(screen.getByText(/正在下载：ctex.sty/)).toBeInTheDocument()
  })

  it('marks the save step and tells the user the previous preview will be replaced', () => {
    render(
      <CompileProgress
        state={compileState({ phase: 'uploading', stage: 'upload', progressMessage: '正在上传 PDF' })}
        hasPreviousPdf
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText('保存编译结果')).toBeInTheDocument()
    expect(screen.getByText(/编译完成后会自动替换当前预览/)).toBeInTheDocument()
    // 上传阶段无法取消，不给出点了没反应的按钮。
    expect(screen.queryByRole('button', { name: '取消编译' })).not.toBeInTheDocument()
  })
})

describe('CompileTimingSummary', () => {
  it('shows the measured stage breakdown after a successful compile', () => {
    render(<CompileTimingSummary timings={compileTimings()} />)

    expect(screen.getByText(/本次编译耗时/)).toBeInTheDocument()
    expect(screen.getByText('12:34')).toBeInTheDocument()
    expect(screen.getByText('格式文件（首次生成）')).toBeInTheDocument()
    expect(screen.getByText('排版（5 遍）')).toBeInTheDocument()
    expect(screen.getByText(/格式阶段 120 项（45\.0 MB），文档阶段 50 项（12\.0 MB），本机缓存 30 项/)).toBeInTheDocument()
  })

  it('renders nothing without a successful timing record', () => {
    const { container } = render(<CompileTimingSummary timings={null} />)

    expect(container).toBeEmptyDOMElement()
  })
})
