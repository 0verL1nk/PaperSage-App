import { test, expect } from '@playwright/test'

import { openLibrary, uploadDocument } from './library'

test('rich docx renders with document formatting intact', async ({ page }) => {
  await openLibrary(page)
  const { preview } = await uploadDocument(page, 'rich.docx', 'DOCX')
  await preview.click()

  const paper = page.locator('section.docx')
  await expect(paper).toBeVisible()
  // docx-preview 生成纸张后，面板还要根据测得的自然宽度缩放。
  await expect(async () => {
    const info = await paper.evaluate(sec => {
      const scroll = sec.closest('.overflow-y-auto')
      const fonts = [...sec.querySelectorAll('span')]
        .map(span => parseFloat(getComputedStyle(span).fontSize))
        .filter(Number.isFinite)
      return {
        width: Math.round(sec.getBoundingClientRect().width),
        panelW: scroll?.clientWidth ?? 0,
        tableRows: sec.querySelectorAll('table tr').length,
        // docx-preview 的项目符号在 ::before 伪元素里。
        bullets: [...sec.querySelectorAll('p')].filter(p => getComputedStyle(p, '::before').content !== 'none').length,
        maxFont: Math.max(...fonts, 0),
        minFont: Math.min(...fonts, Infinity),
      }
    })
    expect(info.width, '缩放后仍有可读宽度').toBeGreaterThan(200)
    expect(info.width, '不得超出面板宽度').toBeLessThanOrEqual(info.panelW + 1)
    expect(info.tableRows).toBe(4)
    expect(info.bullets).toBe(3)
    expect(info.maxFont).toBeGreaterThan(info.minFont * 1.15)
  }).toPass({ timeout: 5_000 })
})
