import { test, expect, type Page } from '@playwright/test'
import { mockWritingPageAPIs, seedAuthTokens } from '../helpers'

test.use({ storageState: { cookies: [], origins: [] } })

/** 应用壳与规范库所需的最小 mock；其余请求由用例断言必须被显式 mock。 */
async function mockAppShell(page: Page) {
  await page.route('**/api/v1/settings**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 200,
        data: {
          settings: {
            ui: {},
            editor: {},
            agent: { providers: [], active_provider_id: '', server_fallback: { configured: true, model: 'test-default' } },
          },
        },
      }),
    }))
  await page.route('**/api/v1/norms/packs**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [], info: '' }) }))
  await page.route('**/api/v1/norms/entries**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: { items: [], total: 0, page: 1, pageSize: 20 }, info: '' }),
    }))
  await page.route('**/api/v1/projects/groups**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [], info: '' }) }))
  await page.route((url) => url.pathname === '/api/v1/projects/' && !url.search, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { code: 200, data: [], info: '' } })
      : route.fallback())
}

test('规范库手机端卡片不溢出，场景筛选可在卡片内横滑', async ({ page }) => {
  test.setTimeout(180_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })
  await mockWritingPageAPIs(page)
  await mockAppShell(page)
  await seedAuthTokens(page)

  for (const width of [320, 360, 375, 414]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/app/norms')
    const addButton = page.getByRole('button', { name: '新增条目' })
    await expect(addButton).toBeVisible()

    const geometry = await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes('新增条目'))
      const card = button?.closest('[data-slot="card"]')
      const row = document.querySelector<HTMLElement>('[aria-label="按场景筛选"]')
      const buttonRect = button?.getBoundingClientRect()
      const cardRect = card?.getBoundingClientRect()
      const rowRect = row?.getBoundingClientRect()
      return {
        buttonRight: buttonRect?.right ?? 0,
        cardRight: cardRect?.right ?? 0,
        rowRight: rowRect?.right ?? 0,
        rowClientWidth: row?.clientWidth ?? 0,
        rowScrollWidth: row?.scrollWidth ?? 0,
      }
    })

    // N1 回归：卡片头不能被横滚筛选行的 max-content 撑出卡片
    expect(geometry.buttonRight, `新增条目 must stay inside the card at ${width}px`).toBeLessThanOrEqual(geometry.cardRight + 1)
    expect(geometry.buttonRight, `新增条目 must stay inside the viewport at ${width}px`).toBeLessThanOrEqual(width + 1)
    expect(geometry.rowRight, `场景筛选行 must stay inside the card at ${width}px`).toBeLessThanOrEqual(geometry.cardRight + 1)
    if (width <= 375) {
      // 「通用」在后面：行必须真的能横滑，而不是被撑宽后裁掉
      expect(geometry.rowScrollWidth, `场景筛选 at ${width}px should be horizontally scrollable`).toBeGreaterThan(geometry.rowClientWidth)
    }

    const documentOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(documentOverflow, `no window-level horizontal overflow at ${width}px`).toBe(false)
  }
  expect(unmockedApiRequests, 'every API request must use an explicit test mock').toEqual([])
})

test('主应用手机头部导航与账号入口 ≥44px 且有可读名称', async ({ page }) => {
  test.setTimeout(120_000)
  await page.route('**/api/**', (route) => route.abort())
  await mockWritingPageAPIs(page)
  await mockAppShell(page)
  await seedAuthTokens(page)

  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/app/projects')

  const menu = page.getByRole('button', { name: '导航菜单' })
  await expect(menu).toBeVisible()
  const menuBox = await menu.boundingBox()
  expect(menuBox?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect(menuBox?.height ?? 0).toBeGreaterThanOrEqual(44)

  const account = page.getByRole('button', { name: /^用户菜单/ })
  await expect(account).toBeVisible()
  const accountBox = await account.boundingBox()
  expect(accountBox?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect(accountBox?.height ?? 0).toBeGreaterThanOrEqual(44)
})
