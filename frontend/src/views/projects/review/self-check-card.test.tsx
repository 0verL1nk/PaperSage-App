import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { PreflightIssue, PreflightResult } from '@/lib/latex/preflight'
import { SelfCheckCard } from './self-check-card'

function issue(severity: PreflightIssue['severity']): PreflightIssue {
  return { id: severity, rule: 'rule', severity, title: '标题', detail: '说明', source: 'rule' }
}

function result(issues: PreflightIssue[]): PreflightResult {
  return { issues, roots: ['main.tex'], checkedFiles: 1, warnings: [], bibFiles: [], checks: [] }
}

function renderCard(issues: PreflightIssue[]) {
  render(<SelfCheckCard result={result(issues)} loading={false} error="" onRetry={() => {}} projectId="project-1" />)
}

describe('SelfCheckCard 统计徽章', () => {
  it('数量为 0 时使用中性色，不呈现告警视觉', () => {
    renderCard([issue('suggestion')])

    const blocking = screen.getByText('0 个阻断')
    const serious = screen.getByText('0 个严重')
    expect(blocking.className).toContain('bg-muted')
    expect(blocking.className).not.toContain('text-destructive')
    expect(serious.className).not.toContain('text-warning')
  })

  it('数量大于 0 时才使用红黄告警色', () => {
    renderCard([issue('blocking'), issue('serious')])

    expect(screen.getByText('1 个阻断').className).toContain('text-destructive')
    expect(screen.getByText('1 个严重').className).toContain('text-warning')
  })
})
