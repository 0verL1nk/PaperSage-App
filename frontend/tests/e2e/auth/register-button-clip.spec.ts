import { test, expect } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] } })

/**
 * 提交按钮裁剪回归（2026-09 真实事故的收敛版）。
 *
 * 原事故来自 SmoothHeight 动画容器：inline-flex 按钮溢出行框基线下沿，
 * 容器 overflow-hidden 把按钮腰斩，而 toBeVisible 查不出（元素在 DOM 里
 * 「可见」）。HELE-100 移除了 Tabs 与 SmoothHeight，但「按钮底边不得被
 * 祖先裁掉」这条底线要留一个像素级断言。
 */
test('submit button is never clipped by its panel or ancestors', async ({ page }) => {
  // 669px：事故报告的视口宽度
  await page.setViewportSize({ width: 669, height: 900 })
  await page.goto('/auth')
  await expect(page.getByRole('button', { name: '登录或注册' })).toBeVisible({ timeout: 15_000 })

  // 快速来回切换，制造「布局中途测量」的最坏时序
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '用密码注册新账号' }).click()
    await page.waitForTimeout(100)
    await page.getByRole('button', { name: '已有账号？返回登录' }).click()
    await page.waitForTimeout(100)
  }
  await page.getByRole('button', { name: '用密码注册新账号' }).click()
  await page.waitForTimeout(500)

  const panel = page.getByRole('region', { name: '创建账号' })
  const submit = panel.locator('form').getByRole('button', { name: '创建账号', exact: true })
  await expect(submit).toBeEnabled()
  await submit.scrollIntoViewIfNeeded()
  await expect(submit).toBeInViewport({ ratio: 1 })
  const bounds = await submit.evaluate(button => {
    const rect = button.getBoundingClientRect()
    const panel = button.closest('section')
    if (!panel) return null
    const clipped: string[] = []
    for (let el = button.parentElement; el; el = el.parentElement) {
      const { overflowY, overflowX } = getComputedStyle(el)
      const box = el.getBoundingClientRect()
      const top = box.top + el.clientTop
      const left = box.left + el.clientLeft
      if ((overflowY !== 'visible' && (rect.top < top - 0.5 || rect.bottom > top + el.clientHeight + 0.5))
        || (overflowX !== 'visible' && (rect.left < left - 0.5 || rect.right > left + el.clientWidth + 0.5))) {
        clipped.push(el.tagName)
      }
    }
    return { bottom: rect.bottom - panel.getBoundingClientRect().bottom, clipped }
  })
  expect(bounds).not.toBeNull()
  expect(bounds!.bottom).toBeLessThanOrEqual(0)
  expect(bounds!.clipped).toEqual([])
  // An empty submit must reach validation without sending a registration.
  await submit.click()
  await expect(panel.getByLabel('邮箱', { exact: true })).toHaveAttribute('aria-invalid', 'true')
})

test('panel height follows the panel that is actually shown', async ({ page }) => {
  await page.setViewportSize({ width: 669, height: 900 })
  await page.goto('/auth')
  await expect(page.getByRole('button', { name: '登录或注册' })).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  const panelHeight = async (name: string) => {
    const panel = page.getByRole('region', { name, exact: true })
    await expect(panel.locator('form')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    return panel.evaluate(el => Math.round(el.getBoundingClientRect().height))
  }

  const login = await panelHeight('登录 PaperSage')
  await page.getByRole('button', { name: '用密码注册新账号' }).click()
  await page.waitForTimeout(500)
  const register = await panelHeight('创建账号')
  await page.getByRole('button', { name: '已有账号？返回登录' }).click()
  await page.waitForTimeout(500)
  const back = await panelHeight('登录 PaperSage')

  // 密码登录面板比注册面板矮/高都可能，关键是卡片高度必须跟着实际面板走：
  // 既不能焊死在历史最大值（只涨不缩），也不能在换面板时被裁。
  expect(login).toBeGreaterThan(0)
  expect(register).toBeGreaterThan(0)
  expect(Math.abs(register - login)).toBeGreaterThan(1)
  expect(Math.abs(back - login)).toBeLessThanOrEqual(1, '切回登录后卡片应回到原高度')
})
