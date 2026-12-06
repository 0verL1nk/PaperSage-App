import { expect, test } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] } })

const viewports = [
  { name: 'small phone', width: 320, height: 640 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet portrait', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
]

test('登录页与应用壳共用品牌图标，游客顶栏只留一个登录入口', async ({ page }) => {
  test.setTimeout(180_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })

  await page.goto('/auth')
  await expect(page.locator('img[src="/app-icon.png"]')).toBeVisible()

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await page.goto('/guest')
    await expect(page).toHaveURL(/\/app\/projects$/)

    // 品牌图标与登录页同源；不能退回顶栏自绘的字母方块。
    await expect(page.locator('img[src="/app-icon.png"]')).toBeVisible()

    // 游客只有这一个入口：以前顶栏同时有「本机」按钮和头像菜单里的「本机游客」。
    await expect(page.getByRole('link', { name: '游客模式，登录后同步到云端' })).toHaveCount(1)
    await expect(page.getByRole('button', { name: /用户菜单/ })).toHaveCount(0)
    await expect(page.getByText('本机游客')).toHaveCount(0)

    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), {
      message: `guest chrome must not overflow horizontally at ${viewport.name}`,
    }).toBe(true)
  }

  // 规范库游客态：整页已是登录引导，不再挂一个永远点不动的「新建规范包」。
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/app/norms')
  await expect(page.getByRole('heading', { name: '登录后使用学术规范库' })).toBeVisible()
  await expect(page.getByRole('button', { name: /新建规范包/ })).toHaveCount(0)

  expect(unmockedApiRequests, 'guest chrome must not call the API').toEqual([])
})
