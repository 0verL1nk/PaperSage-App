import { test, expect } from '@playwright/test'

import { loginAs, logout, e2eEnv, waitForEmailCode } from '../helpers'

/**
 * Auth flow — covers the real round-trip against a live backend.
 *
 * Each test uses a unique username (UUID-suffixed) so they can run
 * in parallel without colliding in the e2euser table.
 */
test.describe('Auth flow (real backend)', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('login page is a single-focus card without stacked tab groups', async ({ page }) => {
    await page.goto('/auth')
    await expect(page.getByRole('heading', { name: '登录 PaperSage' })).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(0)
    // 默认走邮箱验证码，密码登录只是轻文字切换。
    await expect(page.getByLabel('邮箱', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '登录或注册' })).toBeVisible()
    await expect(page.getByRole('button', { name: '还没有账号？使用邮箱注册' })).toBeVisible()

    await page.getByRole('button', { name: '使用密码登录' }).click()
    await expect(page.getByLabel('密码', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  })

  test('switching login methods and modes keeps the typed email', async ({ page }) => {
    const email = `e2e_keep_${Date.now()}@example.edu.cn`
    await page.goto('/auth')

    await page.getByLabel('邮箱', { exact: true }).fill(email)
    await page.getByRole('button', { name: '使用密码登录' }).click()
    await expect(page.getByLabel('邮箱或用户名', { exact: true })).toHaveValue(email)

    await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
    await expect(page.getByRole('heading', { name: '创建 PaperSage 账号' })).toBeVisible()
    await expect(page.getByLabel('邮箱', { exact: true })).toHaveValue(email)

    await page.getByRole('button', { name: '已有账号？返回登录' }).click()
    await expect(page.getByLabel('邮箱或用户名', { exact: true })).toHaveValue(email)
  })

  test('seeded user can log in and reach projects', async ({ page }) => {
    await loginAs(page)
    await expect(page).toHaveURL(/\/app\/projects/)
    // Sidebar or page header should mention project list
    await expect(page.getByRole('heading', { name: '所有项目' })).toBeVisible()
  })

  test('wrong password shows an error and stays on /auth', async ({ page }) => {
    await page.goto('/auth')
    // 登录页默认「邮箱验证码」，密码表单需要先点轻文字切换。
    await page.getByRole('button', { name: '使用密码登录' }).click()
    await expect(page.getByLabel('邮箱或用户名', { exact: true })).toBeVisible()
    await page.getByLabel('邮箱或用户名', { exact: true }).fill(e2eEnv('E2E_USER', 'e2euser'))
    await page.getByLabel('密码', { exact: true }).fill('wrong-password-1234')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    // Should NOT navigate away
    await expect(page).toHaveURL(/\/auth/)
    // The destructive alert should appear with some error text
    await expect(page.locator('[role="alert"]').first()).toBeVisible({
      timeout: 5_000,
    })
  })

  test('logout returns to /auth', async ({ page }) => {
    await loginAs(page)
    await expect(page).toHaveURL(/\/app\/projects/)
    await logout(page)
    await expect(page).toHaveURL(/\/auth/)
  })

  test('protected route bounces unauthenticated user to /auth', async ({ page }) => {
    // No login — just visit a protected page
    await page.goto('/app/projects')
    await page.waitForURL(/\/auth/, { timeout: 5000 })
  })

  test('registering with a code sets the password and the account works right away', async ({ page, request }) => {
    const email = `e2e_reg_${Date.now()}@example.edu.cn`
    const password = 'e2epass1'

    await page.goto('/auth')
    await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
    await page.getByLabel('邮箱', { exact: true }).fill(email)
    await page.getByRole('button', { name: '获取验证码' }).click()

    const code = await waitForEmailCode(request, email)
    await page.getByLabel('验证码', { exact: true }).fill(code)
    await page.getByLabel('设置密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '创建账号' }).click()

    // 验证码核销即建号并设密，注册完直接进工作区。
    await expect(page).toHaveURL(/\/app\/projects/, { timeout: 15_000 })

    await logout(page)
    await expect(page).toHaveURL(/\/auth/)
    await page.getByRole('button', { name: '使用密码登录' }).click()
    await page.getByLabel('邮箱或用户名', { exact: true }).fill(email)
    await page.getByLabel('密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect(page).toHaveURL(/\/app\/projects/, { timeout: 15_000 })
  })

  test('code login logs an existing account in instead of registering again', async ({ page, request }) => {
    // 用种子账号的邮箱：发码按邮箱 60s 冷却，同一用例连发两次拿不到第二个码，
    // 「已有账号」这条路只能在本次运行中只发一次码的邮箱上验证。
    const email = 'e2e@papersage.test'

    await page.goto('/auth')
    await page.getByLabel('邮箱', { exact: true }).fill(email)
    await page.getByRole('button', { name: '获取验证码' }).click()

    const code = await waitForEmailCode(request, email)
    await page.getByLabel('验证码', { exact: true }).fill(code)
    await page.getByRole('button', { name: '登录或注册' }).click()
    await expect(page).toHaveURL(/\/app\/projects/, { timeout: 15_000 })
  })
})
