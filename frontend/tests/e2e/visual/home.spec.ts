import { expect, test } from '@playwright/test'
import { coverIssues } from './cover'

test.use({ hasTouch: true, storageState: { cookies: [], origins: [] } })

test.beforeEach(async ({ context, baseURL }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {value:{
    readText: async () => '', writeText: async () => {}, read: async () => [], write: async () => {},
  }}))
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return baseURL && url.origin === new URL(baseURL).origin && !/^\/(api|texlive|health)(\/|$)/.test(url.pathname)
      ? route.continue() : route.abort()
  })
  await context.routeWebSocket('**/*', socket => socket.close())
})

test('guest project has a readable cover and a reachable action at all three widths', async ({page}) => {
  await page.goto('/guest')
  await page.getByRole('main').getByRole('button', { name: '创建第一个项目' }).click()
  const dialog = page.getByRole('dialog')
  const title = '城市公共空间的开放与使用——午间人流与林荫步道观察记录CampusFieldStudy2026'
  await dialog.getByLabel('项目名称', { exact: true }).fill(title)
  await dialog.getByRole('button', {name:'创建项目'}).click()
  await expect(page).toHaveURL(/\/prepare$/)
  await page.goto('/app/projects')
  const cover = page.locator('[data-project-cover]')
  await expect(cover.getByRole('button', { name: title, exact: true })).toBeVisible()
  await expect(cover.getByRole('button', {name:'进入撰写'})).toBeVisible()
  await expect(cover.getByText(/第\s*\d+\s*行/)).toHaveCount(0)
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await page.emulateMedia({colorScheme: width === 390 ? 'dark' : 'light', reducedMotion:'reduce'})
    await page.evaluate(() => document.fonts.ready)
    await expect.poll(() => coverIssues(page)).toEqual([])
    console.log('layout', width, await coverIssues(page))
    const path = test.info().outputPath('cover-' + width + '.png')
    await page.screenshot({path})
    await test.info().attach('cover-' + width, { path, contentType: 'image/png' })
  }
  // Negative control on a disposable test page. Never update a visual baseline here.
  const style = await page.addStyleTag({content:'[data-project-cover] h2 { transform: translateY(120px) }'})
  try {
    const issues = await coverIssues(page)
    console.log('negative control', issues)
    expect(issues).toContain('overlap')
  } finally {
    await style.evaluate(node => node.remove())
  }
})

for (const width of [320, 390]) {
  test(`offline usage allows retry and first tap on general settings at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    await page.goto('/guest')
    await expect(page).toHaveURL(/\/app\/projects$/)
    await page.goto('/app/settings?tab=aiUsage')
    const retry = page.getByRole('button', { name: '重新加载', exact: true })
    const general = page.getByRole('tab', { name: '常规' })
    await expect(retry).toBeVisible()
    await expect(page.locator('[data-sonner-toast]').first()).toBeVisible()
    const targets = await Promise.all([retry, general].map(control => control.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      return { x, y, height: rect.height, clear: el.contains(document.elementFromPoint(x, y)) }
    })))
    for (const target of targets) {
      expect(target.height).toBeGreaterThanOrEqual(44)
      expect(target.clear).toBe(true)
    }
    const [reload, tab] = targets
    const failed = page.waitForEvent('requestfailed', request => request.url().includes('/ai-usage'))
    await page.touchscreen.tap(reload.x, reload.y)
    await failed
    await expect(retry).toBeVisible()
    await page.touchscreen.tap(tab.x, tab.y)
    await expect(general).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('radiogroup')).toBeVisible()
  })
}
