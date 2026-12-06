import { describe, expect, it } from 'vitest'

import { GUEST_SCENARIOS, guestScenarioFiles } from './guest-scenarios'

describe('guestScenarioFiles', () => {
  it('gives each scenario the same multi-file skeleton as the account path', () => {
    const thesis = guestScenarioFiles('undergraduate_thesis')
    const paper = guestScenarioFiles('intro_paper')

    expect(thesis).toHaveLength(10)
    expect(paper).toHaveLength(7)
    expect(thesis.map((file) => file.path)).toContain('sections/01-introduction.tex')
    expect(paper.map((file) => file.path)).toContain('sections/03-results-discussion.tex')
    expect(thesis.find((file) => file.path === 'main.tex')?.content)
      .toContain('\\input{sections/01-introduction}')
    expect(thesis).not.toEqual(paper)
    for (const file of [...thesis, ...paper]) {
      expect(file.content.trim()).not.toBe('')
    }
  })

  it('falls back to the undergraduate thesis for an unknown scenario', () => {
    expect(guestScenarioFiles('unknown').map((file) => file.path))
      .toEqual(guestScenarioFiles('undergraduate_thesis').map((file) => file.path))
  })

  it('keeps every required chapter present in its skeleton', () => {
    for (const profile of GUEST_SCENARIOS) {
      const paths = new Set(profile.files.map((file) => file.path))
      for (const section of profile.sections.filter((item) => item.required && item.filePath)) {
        expect(paths.has(section.filePath!)).toBe(true)
      }
    }
  })
})
