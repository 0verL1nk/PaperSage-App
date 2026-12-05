import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const generateExperimentAnalysis = vi.fn()
const useResearchArtifacts = vi.fn()
vi.mock('@/services/experiment-api', () => ({ generateExperimentAnalysis: (...args: unknown[]) => generateExperimentAnalysis(...args) }))
vi.mock('@/services/research-api', () => ({ useResearchArtifacts: () => useResearchArtifacts() }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { ExperimentAnalysisPanel } from './experiment-analysis-panel'
import { useSettingsStore } from '@/store/settings-store'
import { useSessionStore } from '@/store/session-store'
import type { AllSettings } from '@/services/settings-api'

const settingsWithModel: AllSettings = {
  ui: { theme: 'system', language: 'zh-CN', sidebar_collapsed: false },
  editor: { font_size: 14, tab_size: 2, auto_save: true, auto_save_interval: 30, word_wrap: true },
  agent: {
    active_provider_id: 'p', temperature: 0.7, writing_style: 'academic', memory_enabled: true,
    providers: [{
      id: 'p', name: 'Provider', type: 'openai_compatible',
      base_url: 'https://example.invalid', api_key: 'secret', models: ['A'], active_model: 'A',
    }],
  },
}

const planArtifact = {
  id: 'plan-1', projectId: 'project-1', kind: 'chapter_plan', state: 'adopted',
  currentRevision: 2, adoptedRevision: 2, createdAt: '', updatedAt: '',
  adopted: {
    id: 'rev-2', revision: 2, status: 'adopted', origin: 'user', createdAt: '',
    payload: {
      sections: [
        { id: 's4', title: '实验与结果分析', responsibility: '报告实验结果并解释差异', order: 4, filePath: 'chapters/exp.tex' },
        { id: 's5', title: '总结与展望', responsibility: '总结贡献', order: 5, filePath: 'chapters/conclusion.tex' },
      ],
    },
  },
}

const table = {
  headers: ['方法', '准确率'],
  rows: [['Baseline', '88.1'], ['Ours', '92.5']],
}

function renderPanel(activeFilePath: string | null = 'chapters/exp.tex') {
  render(
    <ExperimentAnalysisPanel
      projectId="project-1"
      activeFilePath={activeFilePath}
      table={table}
      bold={['none', 'max']}
      caption="实验结果对比"
      label="tab:results"
      onInsert={vi.fn()}
      onBeforeGenerate={vi.fn().mockResolvedValue(undefined)}
    />,
  )
}

beforeEach(() => {
  generateExperimentAnalysis.mockReset()
  useResearchArtifacts.mockReset()
  useResearchArtifacts.mockReturnValue({ data: [planArtifact] })
  useSessionStore.setState({ isGuest: false } as never)
  useSettingsStore.setState({ settings: structuredClone(settingsWithModel), error: null })
})

describe('ExperimentAnalysisPanel 目标章节', () => {
  it('按当前文件预选章节，并把 sectionId 带进请求', async () => {
    generateExperimentAnalysis.mockResolvedValue({
      paragraphs: [{ text: '本文方法准确率达到 92.5%。', citations: [{ row: 1, column: 1, value: '92.5', rowLabel: 'Ours', columnLabel: '准确率' }] }],
      normRefs: [],
      context: { normsCount: 0, planStatus: 'adopted', sectionId: 's4', sectionTitle: '实验与结果分析', warnings: [] },
      model: { name: 'Provider', source: 'user-settings' },
    })
    const user = userEvent.setup()
    renderPanel()

    // 章节计划中的 filePath 与当前文件一致，应预选该节。
    expect(screen.getByText('4. 实验与结果分析')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /基于这张表生成分析草稿/ }))

    await waitFor(() => expect(generateExperimentAnalysis).toHaveBeenCalledTimes(1))
    expect(generateExperimentAnalysis.mock.calls[0][1]).toMatchObject({ sectionId: 's4' })
    expect(await screen.findByText(/目标章节：实验与结果分析/)).toBeInTheDocument()
  })

  it('当前文件匹配不到章节时按整份计划发送，不传 sectionId', async () => {
    generateExperimentAnalysis.mockResolvedValue({
      paragraphs: [{ text: '本文方法准确率更高。', citations: [{ row: 1, column: 1, value: '92.5', rowLabel: 'Ours', columnLabel: '准确率' }] }],
      normRefs: [],
      context: { normsCount: 0, planStatus: 'adopted', warnings: [] },
      model: { name: 'Provider', source: 'user-settings' },
    })
    const user = userEvent.setup()
    renderPanel('chapters/unknown.tex')

    expect(screen.getByText('整份计划（不指定章节）')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /基于这张表生成分析草稿/ }))

    await waitFor(() => expect(generateExperimentAnalysis).toHaveBeenCalledTimes(1))
    expect(generateExperimentAnalysis.mock.calls[0][1].sectionId).toBeUndefined()
  })

  it('没有已采用计划时隐藏章节选择器', () => {
    useResearchArtifacts.mockReturnValue({ data: [] })
    renderPanel()
    expect(screen.queryByLabelText('目标章节（可选）')).not.toBeInTheDocument()
  })
})