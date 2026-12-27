import { test, expect } from '@playwright/test'
import { mockWritingPageAPIs, seedAuthTokens, TEST_PROJECT_ID } from '../helpers'

test.use({ storageState: { cookies: [], origins: [] } })

const writingState = {
  project_id: TEST_PROJECT_ID,
  scenario: 'undergraduate_thesis',
  brief: {
    topic: '响应式工作台验收', background: '', questions: [], goals: [], scope_out: [],
    objects_and_data: '', methods: '', key_chapters: [], milestones: [], constraints: [],
    known_facts: [], assumptions: [], unverified: [],
  },
  requirements: [],
  phases: { prepare: 'in_progress', write: 'not_started', review: 'not_started' },
  current_phase: 'review',
  revision: 1,
}
let persistedWritingState = { ...writingState }

test('project workspace stages, writing editor, and reference library fit phone/tablet/desktop viewports', async ({ page }) => {
  // 4 页 × 5 视口 + 每档写作页面板切换与触控实测，120s 不够。
  test.setTimeout(300_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })
  await mockWritingPageAPIs(page)
  // 场景配置是公开只读接口；显式 mock，保持 unmockedApiRequests 门禁有效（HELE-54）。
  await page.route('**/api/v1/scenarios', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [] }) })
  })
  await page.route(`**/api/v1/projects/${TEST_PROJECT_ID}/writing-state`, async (route) => {
    const isPut = route.request().method() === 'PUT'
    if (isPut) {
      const update = route.request().postDataJSON()
      persistedWritingState = { ...persistedWritingState, ...update, revision: persistedWritingState.revision + 1 }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: persistedWritingState }),
    })
  })
  await page.route(`**/api/v1/projects/${TEST_PROJECT_ID}/documents**`, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [] }) })
  })
  await page.route(`**/api/v1/projects/${TEST_PROJECT_ID}/folders`, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [] }) })
  })
  await page.route('**/api/v1/settings', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      // 服务端兜底已配置：与生产一致，AI 面板才会渲染建议胶囊（S1 回归断言依赖它）
      body: JSON.stringify({ code: 200, data: { settings: { ui: {}, editor: {}, agent: { providers: [], active_provider_id: '', server_fallback: { configured: true, model: 'test-default' } } } } }),
    })
  })
  await seedAuthTokens(page)

  await page.goto(`/project/${TEST_PROJECT_ID}`)
  await expect(page).toHaveURL(new RegExp(`/project/${TEST_PROJECT_ID}/prepare$`))
  await page.goto(`/project/${TEST_PROJECT_ID}/logic-chain`)
  await expect(page).toHaveURL(new RegExp(`/project/${TEST_PROJECT_ID}/prepare$`))

  await expect(page.getByText('响应式工作台验收')).toBeVisible()

  const viewports = [
    { name: 'small phone', width: 320, height: 640 },
    { name: 'phone', width: 390, height: 844 },
    { name: 'tablet portrait', width: 768, height: 1024 },
    { name: 'tablet landscape', width: 1024, height: 768 },
    { name: 'desktop', width: 1440, height: 900 },
  ]
  const pages = [
    { path: 'prepare', heading: '梳理研究思路', stage: '写作准备' },
    { path: 'review', heading: '提交前检查', stage: '检查完善' },
    { path: 'uploading', heading: '资料库', stage: '资料库' },
    { path: 'writing', heading: '文件', stage: '论文撰写' },
  ]

  for (const route of pages) {
    await page.goto(`/project/${TEST_PROJECT_ID}/${route.path}`)
    if (route.path === 'writing') await expect(page.getByText(route.heading, { exact: true })).toBeVisible({ timeout: 15_000 })
    else await expect(page.getByRole(route.path === 'uploading' ? 'heading' : 'heading', { name: route.heading }).first()).toBeVisible({ timeout: 10_000 })

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await expect.poll(async () => page.evaluate(() => document.fonts.ready.then(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), {
        message: `${route.path} must not overflow horizontally at ${viewport.name} (${viewport.width}px)`,
      }).toBe(true)

      const geometry = await page.evaluate(() => {
        const header = document.querySelector('header')?.getBoundingClientRect()
        const nav = document.querySelector('[data-mobile-stage-nav]')?.getBoundingClientRect()
        const main = document.querySelector('main')?.getBoundingClientRect()
        const editor = document.querySelector('.monaco-editor')?.getBoundingClientRect()
        // 顶部固定区只统计真正绘制的层（display:none 的不算）
        const chrome = [...document.querySelectorAll('[data-mobile-chrome]')]
          .filter((element) => element.getClientRects().length)
          .map((element) => Number(element.getBoundingClientRect().height.toFixed(1)))
        const controls = [...document.querySelectorAll('[data-topbar-control]')]
          .filter((element) => element.getClientRects().length)
          .map((element) => Number(element.getBoundingClientRect().height.toFixed(1)))
        return {
          headerBottom: header?.bottom ?? 0,
          navTop: nav?.height ? nav.top : window.innerHeight,
          mainBottom: main?.bottom ?? 0,
          mainTop: main?.top ?? 0,
          editorRight: editor?.right ?? 0,
          editorExists: Boolean(editor),
          chromeTotal: Number(chrome.reduce((sum, value) => sum + value, 0).toFixed(1)),
          controlHeights: [...new Set(controls)],
        }
      })
      expect(geometry.mainTop, `${route.path} main should start below fixed workspace chrome at ${viewport.name}`).toBeGreaterThanOrEqual(geometry.headerBottom)
      expect(geometry.mainBottom, `${route.path} content must clear bottom navigation at ${viewport.name}`).toBeLessThanOrEqual(geometry.navTop + 1)
      if (route.path === 'writing' && geometry.editorExists) {
        expect(geometry.editorRight, `editor should stay within viewport at ${viewport.name}`).toBeLessThanOrEqual(viewport.width + 1)
      }
      if (viewport.width < 1024) {
        // HELE-79 硬红线：手机端顶部固定区 ≤ 96px，同行控件视觉等高。
        expect(geometry.chromeTotal, `${route.path} mobile chrome must stay within 96px at ${viewport.name}`).toBeLessThanOrEqual(96)
        expect(geometry.controlHeights.length, `${route.path} top bar controls must share one visual height at ${viewport.name}`).toBe(1)
        // 体验走查：顶栏控件必须同时是 ≥44px 的触控目标（伪元素扩热区不算）
        expect(Math.min(...geometry.controlHeights), `${route.path} top bar touch targets at ${viewport.name}`).toBeGreaterThanOrEqual(44)
      }
      if (route.path === 'prepare' && viewport.width < 1024) {
        const tablist = page.getByRole('tablist', { name: '研究准备视图' })
        await expect(tablist).toBeVisible()
        await expect(page.getByRole('tab', { name: 'AI 助手' })).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByRole('region', { name: '研究准备对话' })).toBeVisible()
        await page.getByRole('tab', { name: '研究蓝图' }).click()
        await expect(page.getByRole('region', { name: '研究准备对话' })).toBeHidden()
        await page.getByRole('tab', { name: 'AI 助手' }).click()
      }
      if (viewport.width < 1024 && route.path === 'writing') {
        // 写作页改为单焦点工作台：没有第二层阶段导航，底部五分栏常驻。
        await expect(page.locator('[data-mobile-stage-nav]')).toHaveCount(0)
        const paneBar = page.locator('[data-pane-bar]')
        await expect(paneBar).toBeVisible()
        await expect(page.getByRole('tablist', { name: '写作视图' })).toBeVisible()
        // 52px 是按钮视觉高度；1px 上边框让整条栏为 53px（安全区另计）。
        expect(await page.getByTestId('writing-pane-editor').evaluate((element) => element.getBoundingClientRect().height)).toBe(52)
        expect(await paneBar.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThanOrEqual(53)
        await expect(page.getByTestId('writing-pane-editor')).toHaveAttribute('aria-selected', 'true')
        await page.getByTestId('writing-pane-preview').click()
        await expect(page.getByTestId('writing-pane-preview')).toHaveAttribute('aria-selected', 'true')
        if (viewport.width === 320) {
          // 体验走查：预览空态主按钮与工具条图标必须 ≥44px 触控目标（最窄视口实测一次）
          const emptyCompile = page.getByRole('button', { name: '编译当前项目' })
          await expect(emptyCompile).toBeVisible()
          expect(await emptyCompile.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
          for (const label of ['编译历史', '缩小预览', '放大预览', '适应宽度']) {
            const control = page.getByRole('button', { name: label })
            await expect(control).toBeVisible()
            expect(
              await control.evaluate((element) => element.getBoundingClientRect().height),
              `${label} touch target at ${viewport.name}`,
            ).toBeGreaterThanOrEqual(44)
          }
        }
        await page.getByTestId('writing-pane-editor').click()
        if (viewport.width === 320) {
          for (const pane of ['files', 'editor', 'preview', 'ai', 'comments']) {
            const tab = page.getByTestId(`writing-pane-${pane}`)
            await expect(tab).toBeVisible()
            expect(
              await tab.evaluate((element) => element.getBoundingClientRect().right),
              `${pane} pane must fit within the 320px viewport`,
            ).toBeLessThanOrEqual(320)
          }
        }
      }
      if (viewport.width < 1024 && route.path !== 'writing') {
        const stageNav = page.locator('[data-mobile-stage-nav]')
        const activeTab = stageNav.getByRole('button', { name: route.stage })
        await expect(activeTab).toBeVisible()
        await expect(activeTab).toHaveAttribute('aria-current', 'page')
        expect(await activeTab.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
        if (viewport.width === 320) {
          // 四个阶段入口必须在 320px 一屏内全部可见，且不横滚（HELE-66 / HELE-79）
          for (const label of ['写作准备', '论文撰写', '检查完善', '资料库']) {
            const tab = stageNav.getByRole('button', { name: label })
            await expect(tab).toBeVisible()
            expect(
              await tab.evaluate((element) => element.getBoundingClientRect().right),
              `${label} must fit within the 320px viewport`,
            ).toBeLessThanOrEqual(320)
          }
        }
        if (route.path === 'prepare' && viewport.width === 320) {
          await activeTab.focus()
          await page.keyboard.press('Enter')
          await expect(activeTab).toHaveAttribute('aria-current', 'page')
          await page.keyboard.press('Tab')
          expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON')

          // S1 回归：建议胶囊必须整体落在卡片内，不能按 max-content 撑出后被 overflow:hidden 裁掉
          const suggestion = page.getByRole('button', { name: /我有一个初步想法/ })
          await expect(suggestion).toBeVisible()
          const suggestionGeometry = await suggestion.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            const parent = element.parentElement?.getBoundingClientRect()
            return { right: rect.right, parentRight: parent?.right ?? 0, viewport: window.innerWidth }
          })
          expect(
            suggestionGeometry.right,
            `AI suggestion must stay inside its card at 320px (right=${suggestionGeometry.right}, card=${suggestionGeometry.parentRight})`,
          ).toBeLessThanOrEqual(Math.min(suggestionGeometry.parentRight, suggestionGeometry.viewport) + 1)
        }
      }
    }
  }
  expect(unmockedApiRequests, 'every API request must use an explicit test mock').toEqual([])
})

test('browser-local guest can create and save a real project across mobile, tablet, and desktop', async ({ page }) => {
  test.setTimeout(120_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })

  const viewports = [
    { name: 'small phone', width: 320, height: 640 },
    { name: 'phone', width: 390, height: 844 },
    { name: 'tablet portrait', width: 768, height: 1024 },
    { name: 'tablet landscape', width: 1024, height: 768 },
    { name: 'desktop', width: 1440, height: 900 },
  ]
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  await expect(page.getByRole('link', { name: '游客模式，登录后同步到云端' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '所有项目' })).toBeVisible()
  // Browser-local guest workspaces never call an API, so the backend selector
  // is intentionally omitted from the guest shell.
  await expect(page.getByRole('button', { name: /切换后端/ })).toHaveCount(0)

  await page.getByRole('button', { name: '创建第一个项目' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const nameInput = page.getByLabel('项目名称')
  await expect(nameInput).toBeVisible()
  await expect.poll(() => nameInput.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  const createButton = dialog.getByRole('button', { name: '创建项目' })
  await expect.poll(() => createButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  const dialogGeometry = await dialog.evaluate((element) => ({ width: element.clientWidth, scrollWidth: element.scrollWidth, height: element.clientHeight, scrollHeight: element.scrollHeight }))
  expect(dialogGeometry.scrollWidth).toBeLessThanOrEqual(dialogGeometry.width + 1)
  await nameInput.fill('Local Guest Research')
  await createButton.click()
  // 创建成功直接进工作台，不再回列表点卡片
  await expect(page).toHaveURL(/\/project\/[^/]+\/prepare$/)
  await expect(page.getByText('AI 助手需要登录后使用')).toBeVisible()
  const projectId = new URL(page.url()).pathname.split('/')[2]

  // 项目仍持久化在列表中
  await page.goto('/app/projects')
  const projectCard = page.getByRole('button', { name: 'Local Guest Research', exact: true })
  await expect(projectCard).toBeVisible()
  await projectCard.click()
  await expect(page).toHaveURL(/\/project\/.+\/prepare$/)
  await page.evaluate(async (id) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const state = await local.getGuestWritingState(id)
    state.brief.topic = '本机游客工作区持久化验收'
    await local.saveGuestWritingState(id, {
      brief: state.brief,
      requirements: state.requirements,
      phases: state.phases,
      current_phase: 'prepare',
      revision: state.revision,
    })
  }, projectId)
  await page.reload()
  const briefTab = page.getByRole('tab', { name: '研究蓝图' })
  await expect(briefTab).toBeVisible()
  await briefTab.click()
  await expect(page.getByText('本机游客工作区持久化验收')).toBeVisible()

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), {
      message: `local guest project workspace must not overflow at ${viewport.name}`,
    }).toBe(true)
    const activeStage = page.getByRole('button', { name: '写作准备' })
    await expect(activeStage).toBeVisible()
    expect(await activeStage.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    if (viewport.width < 1024) {
      await expect(briefTab).toBeVisible()
      await briefTab.click()
    }
    await expect(page.getByText('本机游客工作区持久化验收')).toBeVisible()
    if (viewport.width >= 1024) {
      // 桌面端双栏同屏时校验游客提示：「AI 模型」不得在词组中间折行（曾断成「AI 模 / 型后」）。
      const modelOnOneLine = await page.getByText('AI 模型', { exact: true }).evaluate(
        (element) => element.getClientRects().length === 1,
      )
      expect(modelOnOneLine, `「AI 模型」不得跨行 at ${viewport.name}`).toBe(true)
    }
  }
  expect(unmockedApiRequests, 'browser-local guest reads and writes must not call cloud APIs').toEqual([])
})
