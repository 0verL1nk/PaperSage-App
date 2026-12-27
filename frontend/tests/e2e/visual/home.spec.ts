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

for (const [width, height] of [[320, 640], [360, 640], [375, 667], [390, 844]]) {
  test(`offline usage allows retry and first tap on general settings at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    let attempts = 0
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/ai-usage') attempts++
    })
    await page.goto('/guest')
    await expect(page).toHaveURL(/\/app\/projects$/)
    await page.goto('/app/settings?tab=aiUsage')
    const retry = page.getByRole('button', { name: '重新加载', exact: true })
    const general = page.getByRole('tab', { name: '常规' })
    await expect(retry).toBeVisible()
    const toast = page.locator('[data-sonner-toast]')
    await expect(toast).toBeVisible()
    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('AI 用量加载失败')
    expect(attempts).toBe(1)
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
    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('AI 用量加载失败')
    expect(attempts).toBe(2)
    await page.touchscreen.tap(tab.x, tab.y)
    await expect(general).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('radiogroup')).toBeVisible()
    const preference = page.getByRole('checkbox', { name: '默认收起侧边栏' })
    await expect(preference).not.toBeChecked()
    await expect(toast).toBeVisible()
    const hit = await preference.evaluate(el => {
      const r = el.getBoundingClientRect()
      const x = r.left + r.width / 2, y = r.top + r.height / 2
      return { x, y, clear: el.contains(document.elementFromPoint(x, y)) }
    })
    expect(hit.clear).toBe(true)
    // A raw tap must reach the checkbox immediately. Locator.click would retry
    // until the toast expired and silently miss this regression.
    await page.touchscreen.tap(hit.x, hit.y)
    await expect(preference).toBeChecked()
    await expect(toast).toBeVisible()
    expect(attempts).toBe(2)
  })
}

test('desktop preference survives a reload and manual rail toggles stay local', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const preference = page.getByRole('checkbox', { name: '默认收起侧边栏' })
  await preference.check()
  await page.reload()
  await expect(preference).toBeChecked()
  const open = page.getByRole('button', { name: '展开侧栏' })
  const close = page.getByRole('button', { name: '收起侧栏' })
  await page.goto('/app/projects')
  await expect(open).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('aside')).toBeHidden()
  await open.click()
  await expect(close).toBeFocused()
  await expect(page.getByRole('link', { name: '我的项目', exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(open).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(close).toBeFocused()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.getByRole('button', { name: '导航菜单' }).click()
  await expect(page.getByRole('dialog').getByRole('link', { name: '设置', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '导航菜单' })).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(close).toBeVisible()

  await page.getByRole('main').getByRole('button', { name: '创建第一个项目' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('项目名称', { exact: true }).fill('沿河步道观察')
  await dialog.getByRole('button', { name: '创建项目' }).click()
  await expect(page).toHaveURL(/\/prepare$/)
  await expect(open).toBeVisible()
  await open.click()
  await expect(close).toBeFocused()
  await page.getByRole('button', { name: '论文撰写', exact: true }).click()
  await expect(page).toHaveURL(/\/writing$/)
  await expect(close).toBeVisible()
  await page.reload()
  await expect(open).toBeVisible()
  await expect(page.locator('aside').filter({ has: page.getByRole('link', { name: '我的项目' }) })).toBeHidden()
})
