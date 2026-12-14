import { expect, test, type Page } from '@playwright/test'

import {
  TEST_PROJECT_ID,
  WRITING_URL,
  installBrowserCompile,
  mockWritingPageAPIs,
  seedAuthTokens,
} from '../helpers'

/**
 * 文献工作台：DOI 导入（预览 → 确认 → .bib 同步）、去重、错误态与窄屏布局。
 *
 * 全部走 route mock，不依赖真实 Crossref / arXiv；服务端契约见
 * server/internal/references/routes.go（/projects/:id/references/import|sync）。
 */

// 资料库/写作页在本机 dev server 上首次渲染较慢（Monaco + 大列表），放宽动作等待；
// 与 tests/e2e/writing/suggestions.spec.ts 的同一口径。
test.use({ navigationTimeout: 90_000, actionTimeout: 30_000 })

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

      // 验收 #19：移动端触控目标 ≥44×44（四个添加入口、最近删除、同步、关闭）。
      for (const target of [
        page.getByRole('button', { name: 'DOI / arXiv' }),
        page.getByRole('button', { name: '从 .bib 导入' }),
        page.getByRole('button', { name: '新建文献' }),
        page.getByRole('button', { name: '上传 PDF 并绑定' }),
        page.getByRole('button', { name: '最近删除' }),
        page.getByRole('button', { name: /同步到 references\.bib/ }),
        page.getByRole('button', { name: '关闭' }),
      ]) {
        await expect
          .poll(async () => {
            const box = await target.boundingBox()
            return Math.min(box?.width ?? 0, box?.height ?? 0)
          })
          .toBeGreaterThanOrEqual(44)
      }
    }
  })

  test('列表加载失败：未知总数显示为 —，重试入口可点', async ({ page }) => {
    const state = initialReferenceState()
    await mockUploadingPage(page, state)
    // 覆盖列表路由：模拟后端不可用（生产 404/500 时同样进入失败态）。
    await page.route(REFERENCES_URL, (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ code: 500, info: 'Internal server error', data: null }),
      })
    })
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto(UPLOADING_URL)
    await page.getByRole('button', { name: '打开文献库' }).click()

    await expect(
      page.getByText(/文献库没有读出来。可能是网络或服务暂时不可用，请稍后重试。/),
    ).toBeVisible()
    await expect(page.getByRole('heading', { name: '已有文献（—）' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '已有文献（0）' })).toHaveCount(0)

    const retry = page.getByRole('button', { name: '重试' })
    await expect
      .poll(async () => {
        const box = await retry.boundingBox()
        return Math.min(box?.width ?? 0, box?.height ?? 0)
      })
      .toBeGreaterThanOrEqual(44)
  })

  test('Esc 关闭文献库后焦点回到「打开文献库」', async ({ page }) => {
    const state = initialReferenceState()
    await mockUploadingPage(page, state)
    await page.goto(UPLOADING_URL)

    const trigger = page.getByRole('button', { name: '打开文献库' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: '文献库' })).toBeVisible()

    await page.keyboard.press('Escape')

    await expect(page.getByRole('heading', { name: '文献库' })).toBeHidden()
    await expect(trigger).toBeFocused()
  })
})

/**
 * 验收 #7：一条链路跑完「导入 DOI → 绑定 PDF → 写入 .bib → 引言带页码引用 → 编译通过」。
 *
 * 编译用 fixture 浏览器引擎（`helpers.installBrowserCompile`）：CI 里 `LATEX_CLSI_ENABLED=false`，
 * 换掉引擎后仍能走到真实的成功终态（PDF 预览 + 下载 PDF），与 `writing-happy-path.spec.ts` 同一先例。
 */

const EVIDENCE_QUOTE = '人工智能在科研写作中的价值已有多项实证研究支持。'
const PAGE_NOTE_COPY = '页码由 PDF 文本抽取定位，复杂版面可能与版面页相差一页。'

const EVIDENCE_PROPOSAL = {
  id: 'proposal-1',
  filePath: 'main.tex',
  oldText: '引言段落原文。',
  newText: '引言段落原文。已有研究指出这一点，见引用。',
  reason: '这一段提出了论断却没有文献支撑，建议引用已绑定的资料并带上页码。',
  suggestionKind: 'citation',
  confidence: 'high',
  sectionPath: '绪论 / 引言',
  origin: 'manual',
  // 已应用的建议只在批注栏保留 24 小时（use-writing-suggestion.ts:74），固定日期会过期。
  createdAt: new Date().toISOString(),
  basis: [
    {
      type: 'evidence',
      stance: 'supports',
      citeKey: RESOLVED.citeKey,
      citeTitle: 'A Large Study of Things',
      citeAuthors: 'Zhang, San 等',
      citeYear: 2023,
      citeVenue: 'Journal of Testing',
      physicalPage: 7,
      sourceSegmentId: 'seg-1',
      quote: EVIDENCE_QUOTE,
    },
  ],
}

/** 写作页侧 mock：带页码证据的批注 + 采纳端点 + fixture 浏览器编译。 */
async function mockWritingLoop(page: Page) {
  let status = 'pending'
  await mockWritingPageAPIs(page)
  await installBrowserCompile(page, { delayMs: 300, jobId: 'loop-job', buildId: 'loop-build' })
  // 稿件正文必须含 oldText，批注才定位得到、「采纳」才可点（同 writing/suggestions.spec.ts）。
  await page.route(`**/api/v1/projects/${PROJECT_ID}/latex-files/main.tex`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 200,
        data: { path: 'main.tex', content: `${EVIDENCE_PROPOSAL.oldText}\n\n\\section{绪论}\n正文。\n` },
      }),
    }),
  )
  await page.route(`**/api/v1/projects/${PROJECT_ID}/agent/proposals**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope([{ ...EVIDENCE_PROPOSAL, status }]),
    }),
  )
  await page.route('**/api/v1/agent/change-proposals/proposal-1/apply', (route) => {
    status = 'applied'
    return route.fulfill({ status: 200, contentType: 'application/json', body: envelope({ status: 'applied' }) })
  })
}

/** 文献库侧：DOI 导入并写入 .bib，然后把已绑定的 PDF 接到这条引用上。 */
async function importAndBindDocument(page: Page, state: MockState) {
  // 弹窗一打开就会盖住这个触发器，命中检测会让普通 click 反复重试；这里用 force 跳过命中检测，
  // 真正的断言在后面：对话框标题与内容必须出现。
  await page.getByRole('button', { name: '打开文献库' }).click({ force: true })
  await expect(page.getByRole('heading', { name: '文献库' })).toBeVisible()

  await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz123')
  await page.getByRole('button', { name: '查找文献' }).click()
  await expect(page.getByRole('heading', { name: '确认要导入的文献' })).toBeVisible()
  await page.getByRole('button', { name: '导入并写入 .bib' }).click()
  await expect(page.getByText(`已导入 ${RESOLVED.citeKey}，并写入 references.bib。`)).toBeVisible()
  expect(state.bibContent).toContain(`@article{${RESOLVED.citeKey}`)

  await page.getByRole('button', { name: '绑定 PDF', exact: true }).click()
  await page.getByRole('combobox', { name: /绑定哪份 PDF/ }).click()
  await page.getByRole('option', { name: 'my-paper.pdf' }).click()
  await page.getByRole('button', { name: '绑定这份 PDF' }).click()
  await expect(page.getByText('已绑定 《my-paper.pdf》，引用会带上页码。')).toBeVisible()
  expect(state.bindCalls).toBe(1)
}

/** 写作页侧：批注卡展示标题/引用键/原句/第 7 页，并能展开页码局限说明。 */
async function expectPageCitedEvidence(page: Page, narrow: boolean) {
  const commentsTab = page.getByTestId('writing-pane-comments')
  if (narrow && (await commentsTab.count()) > 0) await commentsTab.click()

  await expect(page.getByText(EVIDENCE_PROPOSAL.reason)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('材料《A Large Study of Things》')).toBeVisible()

  // 依据详情默认折叠在「查看修改」之下（writing-comment-card.tsx:125）。
  await page.getByRole('button', { name: '查看修改' }).click()
  await page.getByRole('button', { name: '参考依据' }).click()
  await expect(page.getByText('引用键')).toBeVisible()
  await expect(page.getByText(RESOLVED.citeKey)).toBeVisible()
  await expect(page.getByText(EVIDENCE_QUOTE)).toBeVisible()
  await expect(page.getByText('第 7 页')).toBeVisible()

  await page.getByRole('button', { name: '页码说明' }).click()
  await expect(page.getByText(PAGE_NOTE_COPY)).toBeVisible()
}

/** 点编译，断言走到成功终态：不再停在「编译中」、没有失败提示、出现下载 PDF 入口。 */
async function compileAndExpectSuccess(page: Page) {
  const button = page.getByTestId('compile-button').first()
  await expect(button).toBeVisible({ timeout: 15_000 })
  await button.click()
  await expect.poll(() => button.getAttribute('aria-label'), { timeout: 60_000 }).toBe('编译')
  await expect(page.getByText('编译失败')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '下载 PDF' })).toBeVisible({ timeout: 60_000 })
}

/** 空库起步：导入后只剩一条引用，绑定按钮不会撞车。 */
function loopState(): MockState {
  const state = initialReferenceState()
  state.references = []
  state.bibContent = '% 尚未写入 .bib\n'
  state.documents = [PDF_DOCUMENT]
  return state
}

test.describe('验收 #7 文献回环', () => {
  test('桌面 1440×900：导入 DOI → 绑定 PDF → 写入 .bib → 引言带页码引用 → 编译通过', async ({ page }) => {
    test.setTimeout(180_000)
    const state = loopState()
    await mockUploadingPage(page, state)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(UPLOADING_URL)

    await importAndBindDocument(page, state)

    await mockWritingLoop(page)
    await page.goto(WRITING_URL)
    // 桌面端这里是 Monaco，本机加载常超过 30s（手机端是 CodeMirror，快得多）。
    await expect(page.getByRole('button', { name: '批注本段' })).toBeVisible({ timeout: 90_000 })
    await expectPageCitedEvidence(page, false)

    await page.getByRole('button', { name: '采纳' }).click()
    await expect(page.getByText('已采纳')).toBeVisible()

    await compileAndExpectSuccess(page)
  })

  test('手机 320×568：同一条链路可走通，且不横向溢出', async ({ page }) => {
    test.setTimeout(180_000)
    const state = loopState()
    await mockUploadingPage(page, state)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto(UPLOADING_URL)

    await importAndBindDocument(page, state)

    await mockWritingLoop(page)
    await page.goto(WRITING_URL)
    // 桌面端这里是 Monaco，本机加载常超过 30s（手机端是 CodeMirror，快得多）。
    await expect(page.getByRole('button', { name: '批注本段' })).toBeVisible({ timeout: 90_000 })
    await expectPageCitedEvidence(page, true)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, '320px must not overflow horizontally').toBeLessThanOrEqual(0)

    await page.getByRole('button', { name: '采纳' }).click()
    await expect(page.getByText('已采纳')).toBeVisible()

    await compileAndExpectSuccess(page)
  })
})