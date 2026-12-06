import { expect, test } from '@playwright/test'

import { WRITING_URL, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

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

/**
 * 路由 chunk 兜底：懒加载页面资源拉取失败（弱网 / 发版后旧 chunk 已删）时，
 * TanStack Router 的内置兜底是英文 "Something went wrong!"，既看不懂也没法重试。
 */
test.describe('路由 chunk 加载兜底', () => {
  test.use({ storageState: { cookies: [], origins: [] } })
  test.describe.configure({ timeout: 60_000 })

  test('页面 chunk 加载失败时给出中文错误态与重试', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    // dev 下懒加载模块是 /src/views/...，生产构建后是 /assets/WritingPage-<hash>.js。
    const chunk = /(\/src\/views\/projects\/WritingPage\.tsx|\/assets\/WritingPage-[^/]+\.js)$/
    await page.route(chunk, (route) => route.abort())

    await page.goto(WRITING_URL)

    await expect(page.getByText('页面加载失败')).toBeVisible({ timeout: 15_000 })
    // 英文内置兜底与原始报错都不该出现在界面上。
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
    await expect(page.getByText('Failed to fetch dynamically imported module')).toHaveCount(0)

    const retry = page.getByRole('button', { name: '重新加载' })
    await expect(retry).toBeVisible()

    // 网络恢复后重试应真正进入页面，而不是停在错误态。
    await page.unroute(chunk)
    await retry.click()
    await expect(page.getByTestId('compile-button')).toBeVisible({ timeout: 30_000 })
  })
})
