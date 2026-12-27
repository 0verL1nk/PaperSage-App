import { test, expect, type Page } from '@playwright/test'

import { mockWritingPageAPIs, seedAuthTokens } from '../helpers'

test.use({ storageState: { cookies: [], origins: [] } })

const MOCK_SETTINGS = {
  ui: { theme: 'system', language: 'zh-CN', sidebar_collapsed: false },
  editor: { font_size: 14, tab_size: 2, auto_save: true, auto_save_interval: 30, word_wrap: true },
  agent: {
    providers: [],
    active_provider_id: '',
    temperature: 0.7,
    writing_style: 'academic',
    memory_enabled: true,
    server_fallback: { configured: true, model: 'test-default' },
  },
}

const EMPTY_USAGE_BUCKET = {
  calls: 0,
  success: 0,
  error: 0,
  timeout: 0,
  cancelled: 0,
  success_rate: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  usage_missing_calls: 0,
  latency_p50_ms: null,
  latency_p95_ms: null,
  first_token_p50_ms: null,
}

/** 设置页 + 应用壳所需的最小 mock；其余请求由用例断言必须被显式 mock。 */
async function mockSettingsPageAPIs(page: Page) {
  await page.route('**/api/v1/settings**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        route.request().method() === 'GET'
          ? { code: 200, data: { settings: MOCK_SETTINGS }, info: '' }
          : { code: 200, data: {}, info: '' },
      ),
    }))
  await page.route('**/api/v1/projects/groups**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [], info: '' }) }))
  await page.route((url) => url.pathname === '/api/v1/projects/' && !url.search, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { code: 200, data: [], info: '' } })
      : route.fallback())
  // 「AI 用量」页签点开会拉个人用量；返回空报告即可。
  await page.route('**/api/v1/ai-usage**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 200,
        data: {
          from: '2026-01-01',
          to: '2026-01-02',
          timezone: 'UTC',
          totals: EMPTY_USAGE_BUCKET,
          by_day: [],
          by_model: [],
          by_feature: [],
          by_error: [],
        },
        info: '',
      }),
    }))
}

test('设置页窄屏六页签不挤压不溢出，主题预览等宽且语言下拉框可用', async ({ page }) => {
  test.setTimeout(180_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })
  await mockWritingPageAPIs(page)
  await mockSettingsPageAPIs(page)
  await seedAuthTokens(page)

  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await page.goto('/app/settings')
    await expect(page.getByRole('tab', { name: '常规' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('radiogroup')).toBeVisible()

    const geometry = await page.evaluate(() => {
      const list = document.querySelector<HTMLElement>('[role="tablist"]')!
      const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')]
      const themeGroup = document.querySelector<HTMLElement>('[role="radiogroup"]')!
      const themeRects = [...themeGroup.querySelectorAll<HTMLElement>('[role="radio"]')].map(
        (item) => item.getBoundingClientRect(),
      )
      const language = document.querySelector<HTMLElement>('#language')!
      const languageRect = language.getBoundingClientRect()
      const tabRects = tabs.map((tab) => tab.getBoundingClientRect())
      const hint = document.querySelector<HTMLElement>('[data-testid="tab-scroll-hint"]')!
      return {
        tabCount: tabs.length,
        minTabHeight: Math.min(...tabs.map((tab) => tab.getBoundingClientRect().height)),
        clippedTabs: tabs
          .filter((tab) => tab.scrollWidth > tab.clientWidth + 1)
          .map((tab) => tab.textContent),
        listScrollable: list.scrollWidth > list.clientWidth + 1,
        listRight: list.getBoundingClientRect().right,
        listWidth: list.getBoundingClientRect().width,
        listContentWidth:
          Math.max(...tabRects.map((rect) => rect.right)) -
          Math.min(...tabRects.map((rect) => rect.left)),
        hintOpacity: Number(getComputedStyle(hint).opacity),
        themeCount: themeRects.length,
        themeMinWidth: Math.min(...themeRects.map((rect) => rect.width)),
        themeMaxWidth: Math.max(...themeRects.map((rect) => rect.width)),
        themeRight: Math.max(...themeRects.map((rect) => rect.right)),
        themeGroupLeft: themeGroup.getBoundingClientRect().left,
        languageWidth: languageRect.width,
        documentOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    })

    expect(geometry.tabCount, `六个页签 at ${width}px`).toBe(6)
    expect(geometry.clippedTabs, `页签文字不得被截断 at ${width}px`).toEqual([])
    expect(geometry.listRight, `页签行不得超出视口 at ${width}px`).toBeLessThanOrEqual(width + 1)
    expect(geometry.themeCount, `三张主题预览 at ${width}px`).toBe(3)
    expect(geometry.themeGroupLeft, `主题预览不得超出左缘 at ${width}px`).toBeGreaterThanOrEqual(0)
    expect(geometry.themeRight, `主题预览不得超出视口 at ${width}px`).toBeLessThanOrEqual(width + 1)
    expect(
      geometry.themeMaxWidth - geometry.themeMinWidth,
      `三张主题预览必须等宽 at ${width}px`,
    ).toBeLessThanOrEqual(1)
    expect(geometry.languageWidth, `语言下拉框可见 at ${width}px`).toBeGreaterThan(0)
    expect(geometry.documentOverflow, `设置页不得整页横向溢出 at ${width}px`).toBe(false)

    if (width < 640) {
      expect(geometry.minTabHeight, `页签触控高度 ≥44px at ${width}px`).toBeGreaterThanOrEqual(44)
      // 页签放不下、需要横滑时必须有右缘渐变提示，而不是只剩被截断的字。
      expect(
        geometry.hintOpacity,
        `页签右缘渐变可见性应与可横滑状态一致 at ${width}px`,
      ).toBe(geometry.listScrollable ? 1 : 0)
    }
    if (width >= 640) {
      // 胶囊只包住页签内容，不再撑满整张卡片留出大块空带。
      expect(
        geometry.listWidth - geometry.listContentWidth,
        `桌面端页签胶囊贴合内容宽度 at ${width}px`,
      ).toBeLessThanOrEqual(10)
      expect(geometry.hintOpacity, `桌面端页签不横滑时无渐变 at ${width}px`).toBe(0)
    }
    if (width === 320) {
      // 6 个页签放不下时应横滑，而不是压缩或截断。
      expect(geometry.listScrollable, '320px 下页签行应可横向滚动').toBe(true)

      await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('[role="tablist"]')!
        list.scrollLeft = list.scrollWidth
      })
      await expect
        .poll(() =>
          page.evaluate(() => Number(
            getComputedStyle(document.querySelector<HTMLElement>('[data-testid="tab-scroll-hint"]')!).opacity,
          )), { message: '320px 滑到最右后右缘渐变应自动隐藏' })
        .toBe(0)

      const lastTab = page.getByRole('tab', { name: '关于' })
      await lastTab.click()
      await expect(lastTab).toHaveAttribute('aria-selected', 'true')
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
        '点击末尾页签后仍不得整页横向溢出',
      ).toBe(false)
    }
  }

  expect(unmockedApiRequests, 'every API request must use an explicit test mock').toEqual([])
})