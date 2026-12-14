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

describe('SelfCheckCard 分组折叠', () => {
  function at(rule: string, severity: PreflightIssue['severity'], n: number): PreflightIssue[] {
    return Array.from({ length: n }, (_, index) => ({
      id: `${rule}-${index}`, rule, severity, title: '标题', detail: '说明', source: 'rule' as const,
    }))
  }

  it('结果较多时按规则类别分组并显示条数', () => {
    renderCard([
      ...at('dangling-cite', 'serious', 3),
      ...at('todo-marker', 'suggestion', 2),
      ...at('未知规则', 'suggestion', 1),
    ])

    expect(screen.getByText('引用核查')).toBeTruthy()
    expect(screen.getByText('3 条')).toBeTruthy()
    expect(screen.getByText('待办与占位')).toBeTruthy()
    expect(screen.getByText('2 条')).toBeTruthy()
    expect(screen.getByText('其他')).toBeTruthy()
    expect(screen.queryByText(/还有 \d+ 条/)).toBeNull()
  })

  it('结果较少时保持平铺，不出现分组标题', () => {
    renderCard(at('dangling-cite', 'serious', 2))

    expect(screen.queryByText('引用核查')).toBeNull()
    expect(screen.getAllByText('标题')).toHaveLength(2)
  })
})
