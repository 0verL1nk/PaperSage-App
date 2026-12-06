import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mutateAsync = vi.fn()
const navigate = vi.fn()
vi.mock('@/services/projects-api', () => ({ useCreateProject: () => ({ mutateAsync, isPending: false }) }))
vi.mock('@/services/scenarios-api', () => ({
  useScenarios: () => ({ data: [], isLoading: false, isError: false }),
  scenarioProfile: () => null,
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import { CreateProjectDialog } from './CreateProjectDialog'

describe('CreateProjectDialog scenario selection', () => {
  beforeEach(() => {
    mutateAsync.mockReset().mockResolvedValue({ id: 'project-1' })
    navigate.mockReset()
  })

  it('submits the selected research scenario with the project', async () => {
    const user = userEvent.setup()
    render(<CreateProjectDialog open onOpenChange={vi.fn()} groups={[]} />)
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '入门论文项目' } })
    await user.click(screen.getByRole('combobox', { name: '论文场景' }))
    await user.click(screen.getByRole('option', { name: '入门级学术小论文' }))
    await user.click(screen.getByRole('button', { name: '创建项目' }))

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      name: '入门论文项目', description: undefined, group_id: undefined, scenario: 'intro_paper',
    }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({
      to: '/project/$projectId/prepare', params: { projectId: 'project-1' },
    }))
  })

  it('uses academic writing examples and full-width brackets', () => {
    render(<CreateProjectDialog open onOpenChange={vi.fn()} groups={[]} />)

    expect(screen.getByLabelText('项目名称')).toHaveAttribute(
      'placeholder',
      '例如：基于大模型的科研论文写作辅助系统设计与实现',
    )
    expect(screen.getByLabelText(/描述/)).toHaveAttribute(
      'placeholder',
      '例如：研究大模型如何辅助本科论文的选题与论证',
    )
    expect(screen.getByText('（可选）')).toBeInTheDocument()
  })
})
