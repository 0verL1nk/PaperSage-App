import { expect, test, type Page } from '@playwright/test'

import { TEST_PROJECT_ID, WRITING_URL, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

/**
 * 撰写页 \cite / \ref 补全：候选来自项目快照 + 当前编辑内容。
 */

const PROJECT_ID = TEST_PROJECT_ID

const MAIN_TEX = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{引言}\\label{sec:intro}',
  '\\begin{figure}',
  '\\caption{系统结构}\\label{fig:arch}',
  '\\end{figure}',
  '\\end{document}',
].join('\n')

const REFS_BIB = '@article{zhang2023large,\n  author = {Zhang, San},\n  title = {A Large Study of Things},\n  year = {2023}\n}\n'

const envelope = (data: unknown) => JSON.stringify({ code: 200, data, info: '' })

async function mockCompletion(page: Page) {
  await mockWritingPageAPIs(page)

  // 覆盖标准 mock：给检查/补全提供真实快照。
  await page.route(`**/api/v1/projects/${PROJECT_ID}/review/options`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        scenario: 'undergraduate_thesis',
        scenarioLabel: '本科毕设',
        roots: [{ path: 'main.tex', title: 'main', isDefault: true }],
        units: [],
        files: [],
        dimensions: [],
        plan: { status: 'missing' },
        limits: { maxFiles: 40, maxUnits: 12, maxSnapshotBytes: 2_097_152 },
        snapshot: [
          { path: 'main.tex', content: MAIN_TEX },
          { path: 'refs.bib', content: REFS_BIB },
        ],
        snapshotTruncated: false,
        warnings: [],
      }),
    }),
  )

  // 只接管 GET 文件内容；保存等其它方法回落到标准 mock。
  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/**`, async (route) => {
    const request = route.request()
    const url = request.url()
    if (request.method() !== 'GET' || url.endsWith('/latex-files/')) {
      await route.fallback()
      return
    }
    const path = decodeURIComponent(url.split('/latex-files/')[1].split('?')[0])
    const content = path === 'refs.bib' ? REFS_BIB : path === 'main.tex' ? MAIN_TEX : '\\documentclass{article}\n\\begin{document}\n\\end{document}\n'
    await route.fulfill({ status: 200, contentType: 'application/json', body: envelope({ path, content }) })
  })
}

test.describe('引用补全', () => {
  test.use({ navigationTimeout: 90_000 })

  test('\\cite{ 弹出文献候选，\\ref{ 弹出标签候选', async ({ page }) => {
    await seedAuthTokens(page)
    await mockCompletion(page)
    await page.goto(WRITING_URL)

    const editor = page.locator('.monaco-editor').first()
    await expect(editor).toBeVisible({ timeout: 30_000 })
    await editor.click()
    await page.keyboard.press('Control+End')

    await page.keyboard.type('\\cite{')
    const widget = page.locator('.suggest-widget')
    await expect(widget).toBeVisible()
    await expect(widget).toContainText('zhang2023large')
    await page.keyboard.press('Escape')

    await page.keyboard.press('End')
    await page.keyboard.type('\n\\ref{')
    await expect(widget).toBeVisible()
    await expect(widget).toContainText('sec:intro')
    await expect(widget).toContainText('fig:arch')
    await page.keyboard.press('Escape')
  })

  test('当前文件刚写的 \\label 立即可补全', async ({ page }) => {
    await seedAuthTokens(page)
    await mockCompletion(page)
    await page.goto(WRITING_URL)

    const editor = page.locator('.monaco-editor').first()
    await expect(editor).toBeVisible({ timeout: 30_000 })
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\\label{fig:fresh}')
    await page.keyboard.type('\n\\ref{')

    const widget = page.locator('.suggest-widget')
    await expect(widget).toBeVisible()
    await expect(widget).toContainText('fig:fresh')
    await page.keyboard.press('Escape')
  })
})
