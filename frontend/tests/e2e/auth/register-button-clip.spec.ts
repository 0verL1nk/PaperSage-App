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
test('submit button is never clipped by its card', async ({ page }) => {
  // 669px：事故报告的视口宽度
  await page.setViewportSize({ width: 669, height: 900 })
  await page.goto('/auth')
  await expect(page.getByRole('button', { name: '登录或注册' })).toBeVisible({ timeout: 15_000 })

  // 快速来回切换，制造「布局中途测量」的最坏时序
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
    await page.waitForTimeout(100)
    await page.getByRole('button', { name: '已有账号？返回登录' }).click()
    await page.waitForTimeout(100)
  }
  await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
  await page.waitForTimeout(500)

  const clipPx = await page.evaluate(() => {
    const card = document.querySelector('[data-slot="card"]') as HTMLElement | null
    const btn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('创建账号'),
    )
    if (!card || !btn) return null
    return Math.round(btn.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom)
  })
  expect(clipPx).not.toBeNull()
  expect(clipPx as number).toBeLessThanOrEqual(0, '按钮底边不得越过卡片底边（会被裁掉）')
})

test('card height follows the panel that is actually shown', async ({ page }) => {
  await page.setViewportSize({ width: 669, height: 900 })
  await page.goto('/auth')
  await expect(page.getByRole('button', { name: '登录或注册' })).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(500)
  const H = () =>
    page.evaluate(() => {
      const card = document.querySelector('[data-slot="card"]') as HTMLElement | null
      return card ? Math.round(card.getBoundingClientRect().height) : -1
    })

  const login = await H()
  await page.getByRole('button', { name: '还没有账号？使用邮箱注册' }).click()
  await page.waitForTimeout(500)
  const register = await H()
  await page.getByRole('button', { name: '已有账号？返回登录' }).click()
  await page.waitForTimeout(500)
  const back = await H()

  // 密码登录面板比注册面板矮/高都可能，关键是卡片高度必须跟着实际面板走：
  // 既不能焊死在历史最大值（只涨不缩），也不能在换面板时被裁。
  expect(login).toBeGreaterThan(0)
  expect(register).toBeGreaterThan(0)
  expect(Math.abs(back - login)).toBeLessThanOrEqual(1, '切回登录后卡片应回到原高度')
})
