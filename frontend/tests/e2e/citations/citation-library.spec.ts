import { expect, test, type Page } from '@playwright/test'

import { TEST_PROJECT_ID, seedAuthTokens } from '../helpers'

/**
 * 文献库：DOI / arXiv 导入、去重、错误态与移动端布局。
 *
 * 全部走 route mock，不依赖真实 Crossref / arXiv；服务端契约见
 * server/internal/citations/routes.go（POST /api/v1/citations/resolve）。
 */

const PROJECT_ID = TEST_PROJECT_ID
const UPLOADING_URL = `/project/${PROJECT_ID}/uploading`
const RESOLVE_URL = '**/api/v1/citations/resolve'

const RESOLVED_DOI = {
  kind: 'doi',
  value: '10.1000/xyz123',
  entry: {
    type: 'article',
    key: 'zhang2023large',
    fields: {
      author: 'Zhang, San and Li, Si',
      title: 'A Large Study of Things',
      year: '2023',
      journal: 'Journal of Testing',
      doi: '10.1000/xyz123',
    },
    bibtex: '@article{zhang2023large,\n  author = {Zhang, San and Li, Si},\n  title = {A Large Study of Things},\n  year = {2023},\n  journal = {Journal of Testing},\n  doi = {10.1000/xyz123}\n}\n',
  },
  warnings: [],
}

const BIB_HEADER = '@article{existing2020,\n  author = {Wang, Wu},\n  title = {An Existing Paper},\n  year = {2020}\n}\n'

type MockState = {
  bibContent: string
  resolveCalls: number
  saveCalls: number
}

const envelope = (data: unknown) => JSON.stringify({ code: 200, data, info: '' })

function reviewOptions(snapshot: Array<{ path: string; content: string }>) {
  return {
    scenario: 'undergraduate_thesis',
    scenarioLabel: '本科毕设',
    roots: [{ path: 'main.tex', title: 'main', isDefault: true }],
    units: [],
    files: [],
    dimensions: [],
    plan: { status: 'missing' },
    limits: { maxFiles: 40, maxUnits: 12, maxSnapshotBytes: 2_097_152 },
    snapshot,
    snapshotTruncated: false,
    warnings: [],
  }
}

async function mockUploadingPage(page: Page, state: MockState, resolveStatus = 200) {
  await seedAuthTokens(page)
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope({ id: 'user-1', username: 'e2e', email: 'e2e@example.com' }) }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope({ id: PROJECT_ID, name: '论文项目' }) }),
  )
  await page.route(/\/api\/v1\/settings\/?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ settings: { ui: {}, editor: {}, agent: { providers: [], active_provider_id: '' } } }),
    }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/folders`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope([]) }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/documents**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope([]) }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/recheck-marks*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope([]) }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/norms`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope([]) }),
  )

  // 每次请求都按当前内容生成快照，模拟「写入后再打开」的真实状态。
  await page.route(`**/api/v1/projects/${PROJECT_ID}/review/options`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope(
        reviewOptions([
          { path: 'main.tex', content: '\\documentclass{article}\n\\begin{document}\n\\bibliography{references}\n\\end{document}\n' },
          { path: 'references.bib', content: state.bibContent },
        ]),
      ),
    }),
  )

  await page.route(RESOLVE_URL, async (route) => {
    state.resolveCalls += 1
    if (resolveStatus !== 200) {
      await route.fulfill({
        status: resolveStatus,
        contentType: 'application/json',
        body: JSON.stringify({ code: resolveStatus, info: 'Citation not found', data: null }),
      })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: envelope(RESOLVED_DOI) })
  })

  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        files: [
          { id: 'f1', file_path: 'main.tex', content_type: 'text/x-tex', size_bytes: 80, last_saved_at: '2026-01-01T00:00:00Z' },
          { id: 'f2', file_path: 'references.bib', content_type: 'text/plain', size_bytes: state.bibContent.length, last_saved_at: '2026-01-01T00:00:00Z' },
        ],
      }),
    }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/**`, async (route) => {
    const request = route.request()
    const url = request.url()
    if (url.endsWith('/latex-files/')) {
      await route.fallback()
      return
    }
    const path = decodeURIComponent(url.split('/latex-files/')[1].split('?')[0])
    if (request.method() === 'PUT') {
      state.saveCalls += 1
      const body = request.postDataJSON() as { content?: string }
      if (path === 'references.bib' && typeof body.content === 'string') state.bibContent = body.content
      await route.fulfill({ status: 200, contentType: 'application/json', body: envelope(null) })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ path, content: path === 'references.bib' ? state.bibContent : '\\documentclass{article}\n\\begin{document}\n\\bibliography{references}\n\\end{document}\n' }),
    })
  })
}

test.describe('文献库', () => {
  test('从 DOI 导入并写入 references.bib', async ({ page }) => {
    const state: MockState = { bibContent: BIB_HEADER, resolveCalls: 0, saveCalls: 0 }
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await expect(page.getByRole('heading', { name: '文献库' })).toBeVisible()
    await expect(page.getByText('已有文献（1）')).toBeVisible()

    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz123')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByRole('heading', { name: '确认要导入的文献' })).toBeVisible()
    await expect(page.getByText('A Large Study of Things')).toBeVisible()
    await expect(page.getByRole('textbox', { name: '引用键', exact: true })).toHaveValue('zhang2023large')

    await page.getByRole('button', { name: '写入文献库' }).click()

    await expect(page.getByText('已写入 references.bib。')).toBeVisible()
    expect(state.saveCalls).toBe(1)
    expect(state.bibContent).toContain('@article{zhang2023large')
    await expect(page.getByText('已有文献（2）')).toBeVisible()
  })

  test('重复 DOI 默认跳过，不写文件', async ({ page }) => {
    const state: MockState = {
      bibContent: `${BIB_HEADER}@article{zhang2023large,\n  author = {Zhang, San},\n  title = {A Large Study of Things},\n  year = {2023},\n  doi = {10.1000/xyz123}\n}\n`,
      resolveCalls: 0,
      saveCalls: 0,
    }
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz123')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText('这篇文献已经在你的文献库里')).toBeVisible()
    await expect(page.getByText('（DOI 相同）。')).toBeVisible()
    await page.getByRole('button', { name: '写入文献库' }).click()

    await expect(page.getByText('没有改动文献库。')).toBeVisible()
    expect(state.saveCalls).toBe(0)
    expect(state.bibContent.match(/zhang2023large/g)).toHaveLength(1)
  })

  test('查无此文时明确报错，且不改动文献库', async ({ page }) => {
    const state: MockState = { bibContent: BIB_HEADER, resolveCalls: 0, saveCalls: 0 }
    await mockUploadingPage(page, state, 404)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/missing')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText(/没有查到这篇文献/)).toBeVisible()
    expect(state.resolveCalls).toBe(1)
    expect(state.saveCalls).toBe(0)
  })

  test('编号不完整时不发请求', async ({ page }) => {
    const state: MockState = { bibContent: BIB_HEADER, resolveCalls: 0, saveCalls: 0 }
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('abc')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText(/编号看起来不完整/)).toBeVisible()
    expect(state.resolveCalls).toBe(0)
  })

  test('390px 下对话框不横向滚动，导入表单在首屏', async ({ page }) => {
    const state: MockState = { bibContent: BIB_HEADER, resolveCalls: 0, saveCalls: 0 }
    await mockUploadingPage(page, state)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await expect(page.getByLabel('DOI 或 arXiv 编号')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
