import { expect, test, type Page } from '@playwright/test'

import { TEST_PROJECT_ID, seedAuthTokens } from '../helpers'

/**
 * 文献工作台：DOI 导入（预览 → 确认 → .bib 同步）、去重、错误态与窄屏布局。
 *
 * 全部走 route mock，不依赖真实 Crossref / arXiv；服务端契约见
 * server/internal/references/routes.go（/projects/:id/references/import|sync）。
 */

const PROJECT_ID = TEST_PROJECT_ID
const UPLOADING_URL = `/project/${PROJECT_ID}/uploading`
const REFERENCES_URL = /\/api\/v1\/projects\/[^/]+\/references(?:\?.*)?$/
const IMPORT_URL = `**/api/v1/projects/${PROJECT_ID}/references/import`
const SYNC_URL = `**/api/v1/projects/${PROJECT_ID}/references/sync`

const RESOLVED = {
  entryType: 'article',
  citeKey: 'zhang2023large',
  title: 'A Large Study of Things',
  authors: [
    { family: 'Zhang', given: 'San' },
    { family: 'Li', given: 'Si' },
  ],
  year: 2023,
  venue: 'Journal of Testing',
  doi: '10.1000/xyz123',
  fields: { doi: '10.1000/xyz123' },
}

const NEW_REFERENCE = {
  id: 'ref-new',
  citeKey: 'zhang2023large',
  entryType: 'article',
  title: 'A Large Study of Things',
  authors: RESOLVED.authors,
  year: 2023,
  venue: 'Journal of Testing',
  doi: '10.1000/xyz123',
  arxivId: '',
  abstract: null,
  fields: {},
  bib: '@article{zhang2023large,\n  author = {Zhang, San and Li, Si},\n  title = {A Large Study of Things},\n  year = {2023},\n  journal = {Journal of Testing}\n}\n',
  bibPath: 'references.bib',
  revision: 1,
  importOrigin: 'doi',
  linkedSourceId: null,
  evidenceStatus: 'none',
  state: 'active',
  createdAt: '2026-12-13T00:00:00Z',
  updatedAt: '2026-12-13T00:00:00Z',
}

const EXISTING_REFERENCE = {
  ...NEW_REFERENCE,
  id: 'ref-existing',
  citeKey: 'wang2020existing',
  title: 'An Existing Paper',
  authors: [{ family: 'Wang', given: 'Wu' }],
  year: 2020,
  venue: 'Journal of Tests',
  doi: '10.2000/existing',
  bib: '@article{wang2020existing,\n  author = {Wang, Wu},\n  title = {An Existing Paper},\n  year = {2020}\n}\n',
}

const PDF_DOCUMENT = {
  id: 'doc-1',
  name: 'my-paper.pdf',
  type: 'pdf',
  size: 2048,
  status: 'uploaded',
  projectId: PROJECT_ID,
  folderId: null,
  remark: null,
  sourceId: 'src-1',
  createdAt: '2026-12-13T00:00:00Z',
  updatedAt: '2026-12-13T00:00:00Z',
}

const CONFLICT_KEY = 'zhang2023large'
const CONFLICT_ACTION = {
  citeKey: CONFLICT_KEY,
  action: 'conflict',
  reason: 'both_changed',
  conflictOptions: ['keep_db', 'use_file', 'skip'],
  db: {
    citeKey: CONFLICT_KEY,
    title: 'A Large Study of Things',
    revision: 4,
    bib: `@article{${CONFLICT_KEY},\n  author = {Zhang, San},\n  title = {A Large Study of Things},\n  year = {2023}\n}\n`,
  },
  file: {
    key: CONFLICT_KEY,
    line: 12,
    bib: `@article{${CONFLICT_KEY},\n  author = {Zhang, San},\n  title = {A Large Study, Revisited},\n  year = {2024}\n}\n`,
  },
}

type MockState = {
  bibContent: string
  references: typeof EXISTING_REFERENCE[]
  documents: Record<string, unknown>[]
  importCalls: number
  confirmCalls: number
  syncWrites: number
  bindCalls: number
  /** 打开后让 sync 预览先报一条冲突，模拟两侧都改过。 */
  syncConflict: boolean
  /** 记下预览/执行各自带的 resolve，用来断言「看到什么就写什么」。 */
  resolvePreview: Record<string, string> | null
  resolveExec: Record<string, string> | null
  failPreviewStatus?: number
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

async function mockUploadingPage(page: Page, state: MockState) {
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
    route.fulfill({ status: 200, contentType: 'application/json', body: envelope(state.documents) }),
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

  await page.route(REFERENCES_URL, (route) => {
    if (route.request().method() !== 'GET') {
      return route.fallback()
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ items: state.references, total: state.references.length, page: 1, pageSize: 200 }),
    })
  })

  await page.route(IMPORT_URL, async (route) => {
    state.importCalls += 1
    if (state.failPreviewStatus) {
      const status = state.failPreviewStatus
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({ code: status, info: status === 404 ? 'Citation not found' : 'Internal server error', data: null }),
      })
      return
    }
    const body = route.request().postDataJSON() as { dryRun?: boolean }
    const unchanged = state.references.some((item) => item.doi === RESOLVED.doi)
    if (!body.dryRun) {
      state.confirmCalls += 1
      if (!unchanged) state.references = [NEW_REFERENCE, ...state.references]
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        source: 'doi',
        dryRun: body.dryRun !== false,
        bibPath: 'references.bib',
        planToken: 'plan-1',
        snapshotHash: 'snap-1',
        resolved: RESOLVED,
        summary: { created: unchanged ? 0 : 1, updated: 0, unchanged: unchanged ? 1 : 0, restored: 0, skipped: 0, errors: 0 },
        entries: [{
          citeKey: RESOLVED.citeKey,
          entryType: RESOLVED.entryType,
          title: RESOLVED.title,
          year: RESOLVED.year,
          action: unchanged ? 'unchanged' : 'create',
        }],
      }),
    })
  })

  await page.route(SYNC_URL, async (route) => {
    const body = route.request().postDataJSON() as {
      dryRun?: boolean
      bibPath?: string
      resolve?: Record<string, string>
    }
    const resolve = body.resolve ?? {}
    if (body.dryRun) {
      // 与真实服务端一致：dryRun 不带决议时原样回冲突；带上决议就展开成动作。
      const unresolved = state.syncConflict && Object.keys(resolve).length === 0
      state.resolvePreview = resolve
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: envelope({
          strategy: 'push',
          bibPath: body.bibPath ?? 'references.bib',
          dryRun: true,
          planToken: 'sync-1',
          summary: { clean: 0, created: state.references.length, updated: 0, deleted: 0, restored: 0, skipped: 0, conflict: unresolved ? 1 : 0, error: 0 },
          actions: unresolved
            ? [CONFLICT_ACTION]
            : state.references.map((item) => ({ citeKey: item.citeKey, action: 'create' })),
        }),
      })
      return
    }
    state.syncWrites += 1
    state.resolveExec = resolve
    state.bibContent = state.references.map((item) => item.bib).join('\n')
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        strategy: 'push',
        bibPath: body.bibPath ?? 'references.bib',
        dryRun: false,
        summary: { clean: 0, created: state.references.length, updated: 0, deleted: 0, restored: 0, skipped: 0, conflict: 0, error: 0 },
        actions: [],
      }),
    })
  })

  await page.route(`**/api/v1/projects/${PROJECT_ID}/references/*/source`, async (route) => {
    state.bindCalls += 1
    const body = route.request().postDataJSON() as { sourceId?: string }
    const sourceId = body.sourceId ?? null
    const referenceId = route.request().url().split('/references/')[1].split('/')[0]
    state.references = state.references.map((item) =>
      item.id === referenceId
        ? { ...item, linkedSourceId: sourceId, evidenceStatus: sourceId ? 'ready' : 'none' }
        : item,
    )
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope(state.references.find((item) => item.id === referenceId) ?? null),
    })
  })

  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/`, (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { path?: string }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: envelope({ id: 'f2', file_path: body.path ?? 'references.bib', content_type: 'text/plain', size_bytes: 0, last_saved_at: '2026-12-13T00:00:00Z' }),
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        files: [
          { id: 'f1', file_path: 'main.tex', content_type: 'text/x-tex', size_bytes: 80, last_saved_at: '2026-12-13T00:00:00Z' },
          { id: 'f2', file_path: 'references.bib', content_type: 'text/plain', size_bytes: state.bibContent.length, last_saved_at: '2026-12-13T00:00:00Z' },
        ],
      }),
    })
  })
  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/**`, async (route) => {
    const request = route.request()
    const url = request.url()
    if (url.endsWith('/latex-files/')) {
      await route.fallback()
      return
    }
    const path = decodeURIComponent(url.split('/latex-files/')[1].split('?')[0])
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ path, content: path === 'references.bib' ? state.bibContent : '\\documentclass{article}\n\\begin{document}\n\\bibliography{references}\n\\end{document}\n' }),
    })
  })
}

function initialReferenceState(): MockState {
  return {
    bibContent: EXISTING_REFERENCE.bib,
    references: [EXISTING_REFERENCE],
    documents: [],
    importCalls: 0,
    confirmCalls: 0,
    syncWrites: 0,
    bindCalls: 0,
    syncConflict: false,
    resolvePreview: null,
    resolveExec: null,
  }
}

test.describe('文献库', () => {
  test('从 DOI 导入：先预览，确认后由服务端写入 .bib', async ({ page }) => {
    const state = initialReferenceState()
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await expect(page.getByRole('heading', { name: '文献库' })).toBeVisible()
    await expect(page.getByText('已有文献（1）')).toBeVisible()

    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz123')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByRole('heading', { name: '确认要导入的文献' })).toBeVisible()
    await expect(page.getByText('A Large Study of Things')).toBeVisible()
    await expect(page.getByText('zhang2023large')).toBeVisible()

    await page.getByRole('button', { name: '导入并写入 .bib' }).click()

    await expect(page.getByText('已导入 zhang2023large，并写入 references.bib。')).toBeVisible()
    await expect(page.getByText('已有文献（2）')).toBeVisible()
    expect(state.confirmCalls).toBe(1)
    expect(state.syncWrites).toBe(1)
    expect(state.bibContent).toContain('@article{zhang2023large')
  })

  test('文献库已有这篇时不重复导入，只补齐 .bib', async ({ page }) => {
    const state = initialReferenceState()
    // 库里已有同一篇（DOI 与引用键一致、bib 自洽），但 .bib 文件里还没写进去。
    // bib 必须与 citeKey 对应：sync 确认后 mock 会用 references 的 bib 重写 bibContent。
    state.references = [{ ...NEW_REFERENCE, id: 'ref-existing' }]
    state.bibContent = '% 尚未写入 .bib\n'
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz123')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText('文献库里已有这一篇')).toBeVisible()
    await page.getByRole('button', { name: '写入 .bib', exact: true }).click()

    await expect(page.getByText('zhang2023large 已在文献库，已写入 references.bib。')).toBeVisible()
    expect(state.confirmCalls).toBe(0)
    expect(state.syncWrites).toBe(1)
    expect(state.bibContent.match(/zhang2023large/g)).toHaveLength(1)
  })

  test('查无此文时明确报错，且不改动文献库', async ({ page }) => {
    const state = initialReferenceState()
    state.failPreviewStatus = 404
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/missing')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText(/没有查到这篇文献/)).toBeVisible()
    expect(state.importCalls).toBe(1)
    expect(state.confirmCalls).toBe(0)
    expect(state.syncWrites).toBe(0)
  })

  test('编号不完整时不发请求', async ({ page }) => {
    const state = initialReferenceState()
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await page.getByLabel('DOI 或 arXiv 编号').fill('abc')
    await page.getByRole('button', { name: '查找文献' }).click()

    await expect(page.getByText(/编号看起来不完整/)).toBeVisible()
    expect(state.importCalls).toBe(0)
  })

  test('绑定 PDF 资料并逐条处理 .bib 同步冲突', async ({ page }) => {
    const state = initialReferenceState()
    state.documents = [PDF_DOCUMENT]
    state.syncConflict = true
    await mockUploadingPage(page, state)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(UPLOADING_URL)

    await page.getByRole('button', { name: '打开文献库' }).click()
    await expect(page.getByRole('heading', { name: '文献库' })).toBeVisible()

    // 绑定 PDF 资料：选一份资料后状态从「带不上页码」变成「页码可用」。
    await expect(page.getByText('还没绑定 PDF 资料，这条引用暂时带不上页码。')).toBeVisible()
    await page.getByRole('button', { name: '绑定 PDF', exact: true }).click()
    await page.getByRole('combobox', { name: /绑定哪份 PDF/ }).click()
    await page.getByRole('option', { name: 'my-paper.pdf' }).click()
    await page.getByRole('button', { name: '绑定这份 PDF' }).click()

    await expect(page.getByText('已绑定这份 PDF，页码会在索引完成后可用。')).toBeVisible()
    await expect(page.getByText('已绑定 《my-paper.pdf》，引用会带上页码。')).toBeVisible()
    expect(state.bindCalls).toBe(1)
    expect(state.references[0].linkedSourceId).toBe('src-1')

    // 同步冲突：两版原文都要能看，且选之前不许写。
    await page.getByRole('button', { name: '同步到 references.bib' }).click()
    await expect(page.getByText('有 1 条需要你先决定怎么处理')).toBeVisible()
    await expect(page.getByText(/title = \{A Large Study of Things\}/)).toBeVisible()
    await expect(page.getByText(/title = \{A Large Study, Revisited\}/)).toBeVisible()
    await expect(page.getByRole('button', { name: '执行' })).toBeDisabled()
    expect(state.syncWrites).toBe(0)

    // 手机 320px：冲突区不横向滚动，选项按钮仍可点。
    await page.setViewportSize({ width: 320, height: 568 })
    await expect(page.getByRole('button', { name: '采用 .bib 版本' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, '320px must not overflow horizontally').toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1440, height: 900 })

    await page.getByRole('button', { name: '采用 .bib 版本' }).click()
    await page.getByRole('button', { name: '执行' }).click()

    await expect(page.getByText('已把文献库同步到 references.bib。')).toBeVisible()
    expect(state.syncWrites).toBe(1)
    // 预览与执行带同一份 resolve：看到什么就写什么。
    expect(state.resolvePreview).toEqual({ [CONFLICT_KEY]: 'use_file' })
    expect(state.resolveExec).toEqual({ [CONFLICT_KEY]: 'use_file' })
  })

  test('320px 与 390px 下对话框不横向滚动，导入表单可达', async ({ page }) => {
    const state = initialReferenceState()
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)
    await page.getByRole('button', { name: '打开文献库' }).click()

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await expect(page.getByLabel('DOI 或 arXiv 编号')).toBeVisible()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow, `${width}px must not overflow horizontally`).toBeLessThanOrEqual(0)
    }
  })
})