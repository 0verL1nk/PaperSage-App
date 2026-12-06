import { expect, test } from '@playwright/test'

/**
 * 首屏启动兜底（HELE-112）：入口脚本下载期间必须有可见占位，
 * 加载失败时必须有可读提示与「重新加载」，而不是永久纯白。
 */
test.describe('首屏启动兜底', () => {
  // 全局 storage state 在 CI 是已登录态，/auth 会跳走，登录按钮并不存在；
  // 本组用例验证启动兜底，固定从登出态开始，保证断言目标与登录态无关。
  test.use({ storageState: { cookies: [], origins: [] } })
  // 本地首次运行需要等 Vite 冷编译入口依赖图，给足整体超时。
  test.describe.configure({ timeout: 60_000 })
  test('入口脚本下载期间显示加载占位', async ({ page }) => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(/\/src\/main\.tsx$/, async (route) => {
      await blocked
      await route.continue()
    })

    await page.goto('/auth', { waitUntil: 'commit' })

    const splash = page.getByRole('status')
    await expect(splash).toContainText('正在加载 PaperSage')
    await expect(splash).toBeVisible()

    release()
    // Vite 首次按需编译入口依赖图可能超过默认的 5s 断言超时。
    await expect(page.getByRole('button', { name: '使用密码登录' })).toBeVisible({ timeout: 30_000 })
  })

  test('入口脚本加载失败时给出可重试的错误提示', async ({ page }) => {
    const entryScript = /(\/src\/main\.tsx|\/assets\/index-[^/]+\.js)$/
    await page.route(entryScript, (route) => route.abort())
    await page.goto('/auth')

    const alert = page.getByRole('alert')
    await expect(alert).toContainText('页面没有加载成功')
    await expect(alert).toContainText('请检查网络连接后重试')

    const retry = page.getByRole('button', { name: '重新加载' })
    await expect(retry).toBeVisible()

    // 网络恢复后点「重新加载」应进入登录页，而不是继续停在错误态。
    await page.unroute(entryScript)
    await retry.click()
    await expect(page.getByRole('button', { name: '使用密码登录' })).toBeVisible({ timeout: 15_000 })
  })
})