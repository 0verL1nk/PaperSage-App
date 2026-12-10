import { test, expect, type Page } from '@playwright/test'
import {
  seedAuthTokens,
  mockWritingPageAPIs,
  API_LATEX_FILES,
  MOCK_LATEX_FILES,
  WRITING_URL,
} from '../helpers'

/**
 * HELE-125 S1 黑盒回归：文件列表首次请求 pending 期间必须显示骨架，
 * 不能把「还没加载完」渲染成「暂无文件」；只有成功返回空数组才显示空态。
 *
 * 用手动放行的 /latex-files/ 响应固定 pending 窗口，验收官可直接运行：
 * `E2E_SKIP_LOGIN=1 pnpm exec playwright test tests/e2e/writing/file-tree-loading.spec.ts`
 */

const EMPTY_FILES = { code: 200, data: { files: [] } }
// Vite 冷启动时首个懒加载路由块可能要几十秒；pending 由 holdFileList 固定，不靠 sleep 抢窗口。
const NAV_TIMEOUT_MS = 120_000
const SKELETON_TIMEOUT_MS = 120_000
const EMPTY_STATE_TEXT = '暂无文件，点击上方 + 或文件夹按钮开始'

/**
 * 后注册的 route 优先，覆盖 mockWritingPageAPIs 的即时响应。
 * 响应先挂起，直到测试主动 release()——这样断言与截图都在确定的 pending 窗口内，
 * 不会出现「响应已返回、截图还没落盘」的竞态。
 */
async function holdFileList(page: Page, body: unknown): Promise<() => void> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  await page.route(API_LATEX_FILES, async (route) => {
    await gate
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
  return release
}

/** 只在显式提供证据目录时落截图，避免 CI/日常跑产生游离文件。 */
async function evidence(page: Page, name: string) {
  const dir = process.env.HELE125_EVIDENCE_DIR
  if (!dir) return
  // 骨架是无限 pulse 动画，停掉动画才能稳定截到静态画面。
  await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled', timeout: 60_000 })
}

test.describe('File tree — 首屏加载态（HELE-125 S1）', () => {
  test.describe.configure({ timeout: 300_000 })

  test('慢请求期间显示骨架而不是「暂无文件」，返回后显示文件', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    const release = await holdFileList(page, MOCK_LATEX_FILES)

    await page.goto(WRITING_URL, { timeout: NAV_TIMEOUT_MS })

    const skeleton = page.getByRole('status', { name: '正在加载文件列表' })
    await expect(skeleton).toBeVisible({ timeout: SKELETON_TIMEOUT_MS })
    await expect(page.getByText(EMPTY_STATE_TEXT)).toHaveCount(0)
    await evidence(page, '1-loading-with-files')

    release()
    await expect(page.getByTestId('file-node').first()).toBeVisible({ timeout: 15_000 })
    await expect(skeleton).not.toBeVisible()
    await evidence(page, '2-loaded-files')
  })

  test('首次请求成功且为空数组时才显示「暂无文件」', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    const release = await holdFileList(page, EMPTY_FILES)

    await page.goto(WRITING_URL, { timeout: NAV_TIMEOUT_MS })

    const skeleton = page.getByRole('status', { name: '正在加载文件列表' })
    await expect(skeleton).toBeVisible({ timeout: SKELETON_TIMEOUT_MS })
    await expect(page.getByText(EMPTY_STATE_TEXT)).toHaveCount(0)
    await evidence(page, '3-loading-empty')

    release()
    await expect(page.getByText(EMPTY_STATE_TEXT)).toBeVisible({ timeout: 15_000 })
    await expect(skeleton).not.toBeVisible()
    await evidence(page, '4-loaded-empty')
  })
})
