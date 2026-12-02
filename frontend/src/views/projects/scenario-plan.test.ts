import { describe, expect, it } from 'vitest'

import type { ScenarioProfile } from '@/types/scenario'
import { mergeSkeleton, skeletonSections } from './scenario-plan'

const profile: ScenarioProfile = {
  key: 'undergraduate_thesis',
  version: 'test-v1',
  label: '本科毕业论文',
  summary: '',
  placeholders: [],
  sections: [
    { id: 'design', title: '第 3 章 系统设计', responsibility: '总体设计', filePath: 'sections/03-design.tex', required: true, order: 1 },
    { id: 'implementation', title: '第 4 章 系统实现', responsibility: '关键实现', filePath: 'sections/04-implementation.tex', required: true, order: 2 },
  ],
  checks: { maxTopLevelSections: 0, requireAbstract: false, requireKeywords: false, requireBibliography: false },
  recommendedNormPackKey: '',
}

describe('scenario-plan', () => {
  it('creates the plan sections from the scenario profile', () => {
    expect(skeletonSections(profile)).toEqual([
      { id: 'design', title: '第 3 章 系统设计', responsibility: '总体设计', filePath: 'sections/03-design.tex', order: 1 },
      { id: 'implementation', title: '第 4 章 系统实现', responsibility: '关键实现', filePath: 'sections/04-implementation.tex', order: 2 },
    ])
  })

  it('keeps existing sections untouched and only appends missing ones', () => {
    const existing = [{
      id: 'custom', title: '我自己的设计章', responsibility: '保留我的写法', order: 1,
      filePath: 'sections/03-design.tex',
    }]
    const merged = mergeSkeleton(existing, profile)
    expect(merged[0]).toEqual(existing[0])
    expect(merged).toHaveLength(2)
    expect(merged[1]).toMatchObject({ id: 'implementation', filePath: 'sections/04-implementation.tex', order: 2 })
  })

  it('adds nothing when every required section already exists', () => {
    const existing = skeletonSections(profile)
    expect(mergeSkeleton(existing, profile)).toEqual(existing)
  })
})
