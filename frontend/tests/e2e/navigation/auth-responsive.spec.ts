import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] } })

test('auth and browser-local guest entry remain usable on narrow phones through desktop', async ({ page }) => {
  // This acceptance checks five full flows (login, registration, guest start)
  // across five viewports. CI is slower than a local browser, so give it a
  // realistic test-level budget instead of failing at the generic 30s limit.
  test.setTimeout(120_000)
  const unmockedApiRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/api/v1/auth/email-domains')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 200, data: { domains: [] } }),
      })
      return
    }
    unmockedApiRequests.push(route.request().url())
    await route.abort()
  })
  // 场景配置是公开只读接口；登录后应用壳会读取，显式 mock 以满足零未 mock 调用门禁。
  await page.route('**/api/v1/scenarios', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [], info: '' }),
    })
  })

  const viewports = [
    { name: 'small phone', width: 320, height: 640 },
    { name: 'phone', width: 390, height: 844 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'tablet landscape', width: 1024, height: 768 },
    { name: 'desktop', width: 1440, height: 900 },
  ]

  for (const [index, viewport] of viewports.entries()) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    // Guest activation persists the session in localStorage. Reset it between
    // viewports, then open the public route in the clean session.
    if (index > 0) {
      await page.evaluate(() => window.localStorage.clear())
      await page.reload({ waitUntil: 'domcontentloaded' })
    }
    await page.goto('/auth', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: '登录 PaperSage' })).toBeVisible()
    // 单焦点：三组堆叠分段控件必须彻底消失。
    await expect(page.getByRole('tab')).toHaveCount(0)
    const backendToggle = page.getByRole('button', { name: /切换服务器，当前：在线/ })
    await expect(backendToggle).toBeVisible()
    expect(await backendToggle.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), {
      message: `auth must not overflow horizontally at ${viewport.name}`,
    }).toBe(true)

    // 默认是邮箱验证码；表单控件与主按钮都要能在窄屏落到视口内。
    const codeLoginButton = page.getByRole('button', { name: '登录或注册' })
    const codeInput = page.getByLabel('验证码', { exact: true })
    await expect(codeInput).toBeVisible()
    await codeLoginButton.scrollIntoViewIfNeeded()
    await expect(codeLoginButton).toBeInViewport()
    expect(await codeLoginButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    const codeSendButton = page.getByRole('button', { name: '获取验证码' })
    expect(await codeSendButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    expect(await codeInput.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)

    // 密码登录：控件与触控尺寸同样要在窄屏可用。
    await page.getByRole('button', { name: '使用密码登录' }).click()
    const loginButton = page.getByRole('button', { name: '登录', exact: true })
    await loginButton.scrollIntoViewIfNeeded()
    await expect(loginButton).toBeInViewport()
    expect(await loginButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)

    // 注册：只需邮箱、验证码、密码三项，CTA 可见且不溢出。
    await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
    const registerButton = page.getByRole('button', { name: '创建账号' })
    await registerButton.scrollIntoViewIfNeeded()
    await expect(page.getByLabel('设置密码', { exact: true })).toBeVisible()
    await expect(registerButton).toBeInViewport()
    expect(await registerButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), {
      message: `register panel must not overflow horizontally at ${viewport.name}`,
    }).toBe(true)

    // 游客入口只在登录态出现。
    await page.getByRole('button', { name: '已有账号？返回登录' }).click()
    const guestButton = page.getByRole('button', { name: '以游客身份体验 PaperSage' })
    await expect(guestButton).toBeVisible()
    expect(await guestButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await guestButton.click()
    await expect(page).toHaveURL(/\/app\/projects$/)
    await expect(page.getByRole('heading', { name: '所有项目' })).toBeVisible()
    const guestBadge = page.locator('a[aria-label="本机游客，登录并导入"]:visible, span:has-text("本机游客 · 未同步"):visible')
    await expect(guestBadge.first()).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), {
      message: `guest project dashboard must not overflow horizontally at ${viewport.name}`,
    }).toBe(true)
  }

  expect(unmockedApiRequests, 'auth and local guest entry must not make unmocked API calls').toEqual([])
})

test('auth aurora is animated by default and quiet for reduced-motion preference', async ({ page }) => {
  await page.goto('/auth', { waitUntil: 'domcontentloaded' })
  const orb = page.getByTestId('auth-background-orb')
  await expect(orb).toBeVisible()
  expect(await orb.evaluate((element) => getComputedStyle(element).animationName)).toContain('auth-mesh-drift')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await orb.evaluate((element) => getComputedStyle(element).animationName)).toBe('none')
})
