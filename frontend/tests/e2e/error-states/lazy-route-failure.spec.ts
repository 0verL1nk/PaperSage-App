import { expect, test } from '@playwright/test'
import { mockWritingPageAPIs, seedAuthTokens, TEST_PROJECT_ID } from '../helpers'

/**
 * 懒加载页面资源失败（HELE-112）：路由拆包后 chunk 请求失败（弱网、发布后
 * 旧 hash 404）不得落到 TanStack Router 默认英文错误页，必须有中文提示、
 * 重试与返回入口，且不把内部资源地址暴露给用户。
 */
test.describe('懒加载页面资源失败', () => {
  test.use({ storageState: { cookies: [], origins: [] } })
  test.describe.configure({ timeout: 60_000 })

  test('写作页 chunk 请求失败时给出中文提示并可重试', async ({ page }) => {
    await mockWritingPageAPIs(page)
    await seedAuthTokens(page)

    // 开发服务器按源码路径请求，生产构建按 hash 文件名请求。
    const chunk = /(\/src\/views\/projects\/WritingPage\.tsx|\/assets\/WritingPage-[^/]+\.js)/
    await page.route(chunk, (route) => route.abort())

    await page.goto(`/project/${TEST_PROJECT_ID}/writing`)

    const alert = page.getByRole('alert').filter({ hasText: '页面加载失败' })
    // 懒加载失败由 React 错误边界接管，Vite 冷启动下首次渲染可能晚于默认 5s。
    await expect(alert).toContainText('请检查网络连接后重试', { timeout: 15_000 })
    await expect(alert).not.toContainText('Failed to fetch')
    await expect(alert).not.toContainText('WritingPage-')

    const retry = page.getByRole('button', { name: '重新加载' })
    await expect(retry).toBeVisible()
    // 顶栏 Logo 的无障碍名也是「返回项目列表」（HELE-128），限定在错误卡片内避免 strict mode 命中两个。
    await expect(alert.getByRole('link', { name: '返回项目列表' })).toBeVisible()

    // 触控目标基线 44px（移动端 320px 起验）。
    const box = await retry.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)

    // 网络恢复后点「重新加载」应进入写作页，而不是停在错误态。
    await page.unroute(chunk)
    await retry.click()
    await expect(page.getByText('文件', { exact: true })).toBeVisible({ timeout: 30_000 })
  })
})