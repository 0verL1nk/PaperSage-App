import { describe, expect, it } from 'vitest'

import { guestMainTemplate } from './guest-local-workspace'

describe('guestMainTemplate', () => {
  it('gives each scenario a Chinese skeleton with detectable placeholders', () => {
    const thesis = guestMainTemplate('undergraduate_thesis')
    const paper = guestMainTemplate('intro_paper')

    expect(thesis).toContain('\\documentclass[UTF8,a4paper,12pt]{ctexart}')
    expect(thesis).toContain('\\section{绪论}')
    expect(paper).toContain('\\section{引言}')
    expect(paper).not.toBe(thesis)
    for (const content of [thesis, paper]) {
      expect(content).toContain('论文标题')
      expect(content).toContain('作者姓名')
      expect(content).toContain('从这里开始撰写')
      expect(content).not.toContain('New Project')
    }
  })
})
