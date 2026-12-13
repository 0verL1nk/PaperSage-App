import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { ReviewDimension, ReviewFinding } from '@/types/research'
import { ReadinessOverview } from './readiness-overview'

const dimensions: ReviewDimension[] = [{ key: 'goal_conclusion', status: 'checked' }]

function finding(severity: ReviewFinding['severity']): ReviewFinding {
  return { id: severity, dimension: 'goal_conclusion', severity, problem: '问题', basis: [], nextStep: '下一步' }
}

describe('ReadinessOverview 计数配色', () => {
  it('有结果但 0 个阻断/严重时不显示红黄色', () => {
    render(<ReadinessOverview findings={[]} dimensions={dimensions} />)

    expect(screen.getByText('阻断').parentElement?.querySelector('.text-destructive')).toBeNull()
    expect(screen.getByText('严重').parentElement?.querySelector('.text-warning')).toBeNull()
  })

  it('出现阻断或严重问题时用告警色', () => {
    render(<ReadinessOverview findings={[finding('high'), finding('medium')]} dimensions={dimensions} />)

    expect(screen.getByText('阻断').parentElement?.querySelector('.text-destructive')).not.toBeNull()
    expect(screen.getByText('严重').parentElement?.querySelector('.text-warning')).not.toBeNull()
  })
})
