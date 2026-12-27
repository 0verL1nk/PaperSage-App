import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { CompileIssue } from '@/lib/latex/compile-log'
import * as agentApi from '@/services/agent-api'
import { CompileFailurePanel, type CompileFailurePanelProps } from '../compile-failure-panel'

const ISSUES: CompileIssue[] = [
  {
    severity: 'error',
    filePath: 'chapters/intro.tex',
    line: 42,
    message: 'Undefined control sequence.',
    source: 'latex',
  },
  {
    severity: 'error',
    filePath: null,
    line: 7,
    message: "I couldn't open database file refs.bib",
    source: 'bibtex',
  },
  {
    severity: 'warning',
    filePath: 'main.tex',
    line: 3,
    message: 'Reference `fig:1` undefined on input line 3.',
    source: 'latex',
  },
]

function props(overrides: Partial<CompileFailurePanelProps> = {}): CompileFailurePanelProps {
  return {
    projectId: 'p1',
    error: '! Undefined control sequence.',
    logs: '--- pdflatex pass 1 ---\n(./chapters/intro.tex\n! Undefined control sequence.\nl.42 \\badcommand',
    issues: ISSUES,
    rootFile: 'main.tex',
    compiler: 'pdflatex',
    failureKind: 'latex',
    diagnosticStatus: null,
    diagnosticId: null,
    isMobile: false,
    isCompiling: false,
    isGuest: false,
    onRetryCompile: vi.fn(),
    onReinitResources: vi.fn(),
    onSelectIssue: vi.fn(),
    onBeforeApply: vi.fn().mockResolvedValue(undefined),
    onApplied: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('CompileFailurePanel', () => {
  it('leads with a navigable error and keeps the other diagnostics available', () => {
    render(<CompileFailurePanel {...props({ issues: [ISSUES[1], ISSUES[0]] })} />)
    expect(screen.getByText('chapters/intro.tex:42').closest('details')).toBeNull()
    const rest = screen.getByText('第 7 行').closest('details')
    expect(rest).not.toHaveAttribute('open')
    fireEvent.click(screen.getByText(/其余 1 处错误/))
    expect(rest).toHaveAttribute('open')
    expect(screen.getAllByRole('button', { name: /AI 诊断/ })).toHaveLength(2)
  })

  it('lists located errors and only makes navigable ones clickable', () => {
    const onSelect = vi.fn()
    render(<CompileFailurePanel {...props({ onSelectIssue: onSelect })} />)

    expect(screen.getByText('chapters/intro.tex:42')).toBeInTheDocument()
    expect(screen.getByText('Undefined control sequence.')).toBeInTheDocument()
    expect(screen.getByText(/参考文献处理失败（常见于正文还没有引用文献）/)).toBeInTheDocument()

    const navigate = screen.getByRole('button', { name: /chapters\/intro\.tex:42/ })
    expect(navigate).toHaveAttribute('title', '跳转到报错位置')
    expect(screen.getByText('第 7 行').closest('button')).toBeNull()
    fireEvent.click(navigate)
    expect(onSelect).toHaveBeenCalledWith(ISSUES[0])
  })

  it('keeps AI diagnosis disabled for guests and says why', () => {
    render(<CompileFailurePanel {...props({ isGuest: true })} />)
    fireEvent.click(screen.getByText(/其余 1 处错误/))
    const buttons = screen.getAllByRole('button', { name: /AI 诊断/ })
    expect(buttons).toHaveLength(2)
    buttons.forEach((button) => expect(button).toBeDisabled())
    expect(screen.getByText('登录后可使用 AI 诊断与修复建议。')).toBeInTheDocument()
  })

  it('shows the model root cause and applies the reviewed diff only after confirmation', async () => {
    const diagnose = vi.spyOn(agentApi, 'diagnoseCompileError').mockResolvedValue({
      rootCause: '未定义命令 \\badcommand，可能是拼写错误。',
      patch: {
        proposalId: 'prop-1',
        filePath: 'main.tex',
        oldText: '\\badcommand',
        newText: '\\textbf{badcommand}',
        note: '换成本文可用的命令。',
        status: 'pending',
      },
      notice: null,
    })
    const apply = vi.spyOn(agentApi, 'applyProposal').mockResolvedValue({ status: 'applied' })
    const onBeforeApply = vi.fn().mockResolvedValue(undefined)
    const onApplied = vi.fn()
    render(<CompileFailurePanel {...props({ onBeforeApply, onApplied })} />)

    fireEvent.click(screen.getAllByRole('button', { name: /AI 诊断/ })[0])
    expect(await screen.findByText(/未定义命令/)).toBeInTheDocument()
    expect(diagnose).toHaveBeenCalledWith('p1', expect.objectContaining({
      filePath: 'chapters/intro.tex',
      line: 42,
      errorMessage: 'Undefined control sequence.',
      compiler: 'pdflatex',
      rootFile: 'main.tex',
    }))
    expect(apply).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledWith('prop-1'))
    expect(onBeforeApply).toHaveBeenCalledTimes(1)
    expect(onApplied).toHaveBeenCalledWith('main.tex')
    expect(await screen.findByText(/修复已应用，请重新编译验证/)).toBeInTheDocument()
  })

  it('renders no fabricated suggestion when diagnosis fails', async () => {
    vi.spyOn(agentApi, 'diagnoseCompileError').mockRejectedValue(
      new Error('尚未配置 AI 模型或选择无效：请检查设置中的服务商和模型'),
    )
    render(<CompileFailurePanel {...props()} />)

    fireEvent.click(screen.getAllByRole('button', { name: /AI 诊断/ })[0])
    expect(await screen.findByText(/尚未配置 AI 模型/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /去设置中配置模型/ })).toHaveAttribute('href', '/settings')
    expect(screen.queryByRole('button', { name: '应用修复' })).not.toBeInTheDocument()
  })

  it('surfaces the notice and offers no apply button when the model gives no usable patch', async () => {
    vi.spyOn(agentApi, 'diagnoseCompileError').mockResolvedValue({
      rootCause: '导言区缺少宏包。',
      patch: null,
      notice: '模型给出的定位片段与当前稿件不一致，未生成可应用修改',
    })
    render(<CompileFailurePanel {...props()} />)

    fireEvent.click(screen.getAllByRole('button', { name: /AI 诊断/ })[0])
    expect(await screen.findByText(/不一致，未生成可应用修改/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '应用修复' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '忽略' })).not.toBeInTheDocument()
  })

  it('names what the log actually lacks instead of contradicting the shown line number', () => {
    render(<CompileFailurePanel {...props({
      issues: [
        { severity: 'error', filePath: null, line: 27, message: 'Undefined control sequence.', source: 'latex' },
        { severity: 'error', filePath: 'main.tex', line: null, message: 'Missing $ inserted.', source: 'latex' },
        { severity: 'error', filePath: null, line: null, message: 'Emergency stop.', source: 'latex' },
      ],
    })} />)

    expect(screen.getByText('第 27 行')).toBeInTheDocument()
    expect(screen.getByText('日志只给出行号、未给出文件路径，无法跳到源码')).toBeInTheDocument()
    expect(screen.getByText('日志只给出文件、未给出行号，无法跳到具体位置')).toBeInTheDocument()
    expect(screen.getByText('日志未给出可定位的文件与行号，无法跳转')).toBeInTheDocument()
  })

  it('explains the diagnostic number is for support, not for the student to decode', () => {
    render(<CompileFailurePanel {...props({
      diagnosticStatus: 'sent',
      diagnosticId: '01a24472-0000-0000-0000-000000000000',
    })} />)

    expect(screen.getByText(/错误编号（反馈时提供）：01a24472/)).toBeInTheDocument()
    expect(screen.getByText(/管理员用它查找本次错误记录/)).toBeInTheDocument()
  })

  it('keeps diagnosis single-flight while a request is running', async () => {
    let resolveDiagnosis!: (value: agentApi.CompileDiagnosis) => void
    const diagnose = vi.spyOn(agentApi, 'diagnoseCompileError').mockImplementation(
      () => new Promise((resolve) => { resolveDiagnosis = resolve }),
    )
    render(<CompileFailurePanel {...props()} />)

    fireEvent.click(screen.getAllByRole('button', { name: /AI 诊断/ })[0])
    await waitFor(() => expect(diagnose).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText(/其余 1 处错误/))
    const buttons = screen.getAllByRole('button', { name: /AI 诊断/ })
    buttons.forEach((button) => expect(button).toBeDisabled())
    fireEvent.click(buttons[1])
    expect(diagnose).toHaveBeenCalledTimes(1)

    resolveDiagnosis({ rootCause: '根因说明', patch: null, notice: null })
    expect(await screen.findByText('根因说明')).toBeInTheDocument()
  })
})
