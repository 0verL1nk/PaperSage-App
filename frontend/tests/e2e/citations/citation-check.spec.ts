import { expect, test, type Page } from '@playwright/test'

import { TEST_PROJECT_ID, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

/**
 * 检查页的引用一致性：悬空 \ref、未被引用的文献、点击定位到行。
 */

const PROJECT_ID = TEST_PROJECT_ID
const REVIEW_URL = `/project/${PROJECT_ID}/review`

const MAIN_TEX = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{引言}',
  '正文引用了图 \\ref{fig:missing}，但没有对应标签。',
  '\\bibliography{refs}',
  '\\end{document}',
].join('\n')

const REFS_BIB = '@article{unused2021,\n  author = {Li, Si},\n  title = {Unused Paper},\n  year = {2021}\n}\n'

const envelope = (data: unknown) => JSON.stringify({ code: 200, data, info: '' })

async function mockReviewWithCitations(page: Page) {
  await mockWritingPageAPIs(page)

  // 覆盖标准 mock：给检查页一个含悬空引用与未引用文献的快照。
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

  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/**`, async (route) => {
    const request = route.request()
    const url = request.url()
    if (request.method() !== 'GET' || url.endsWith('/latex-files/')) {
      await route.fallback()
      return
    }
    const path = decodeURIComponent(url.split('/latex-files/')[1].split('?')[0])
    const content = path === 'refs.bib' ? REFS_BIB : MAIN_TEX
    await route.fulfill({ status: 200, contentType: 'application/json', body: envelope({ path, content }) })
  })
}

test.describe('引用一致性检查', () => {
  test.use({ navigationTimeout: 90_000 })

  test('列出悬空引用与未被引用的文献', async ({ page }) => {
    await seedAuthTokens(page)
    await mockReviewWithCitations(page)
    await page.goto(REVIEW_URL)

    await expect(page.getByText('格式与结构自检')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('引用了不存在的标签')).toBeVisible()
    await expect(page.getByText('文献没有被正文引用')).toBeVisible()
    await expect(page.getByText(/unused2021/)).toBeVisible()
  })

  test('点击定位跳到写作页对应行', async ({ page }) => {
    await seedAuthTokens(page)
    await mockReviewWithCitations(page)
    await page.goto(REVIEW_URL)

    await expect(page.getByText('引用了不存在的标签')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('link', { name: /定位到该行/ }).first().click()

    await expect(page).toHaveURL(new RegExp(`/project/${PROJECT_ID}/writing\\?.*file=main\\.tex`))
    await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 30_000 })
  })
})
