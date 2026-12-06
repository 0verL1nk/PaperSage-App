import { expect, test } from '@playwright/test'

import { TEST_PROJECT_ID, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

/**
 * 检查页的失败态在刷新后仍按服务端保存的记录恢复（HELE-35 回归）。
 * 全部走 mock：验证前端状态机与入口，不代表真实模型额度场景。
 */

const PROJECT_ID = TEST_PROJECT_ID

const FAILED_RUN = {
  id: 'run-failed-saved',
  status: 'failed',
  error: '所有检查单元都失败了（27 个）：模型调用达到限额，请稍后重试',
  scope: { files: ['chapters/intro.tex'], dimensions: ['goal_conclusion'], incremental: false },
  incremental: false,
  progress: { total: 27, finished: 0, reused: 0, failed: 27, current: [] },
  units: [],
  createdAt: '2026-12-06T02:00:00Z',
  elapsedMs: 12_000,
}

test('刷新检查页后不丢失败态与配置模型入口', async ({ page }) => {
  await page.goto('/')
  await seedAuthTokens(page)
  await mockWritingPageAPIs(page)

  await page.route(`**/api/v1/projects/${PROJECT_ID}/review-runs**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [FAILED_RUN], info: '' }),
    }))

  await page.goto(`/project/${PROJECT_ID}/review`)
  await expect(page.getByText('模型暂时不可用')).toBeVisible()
  await expect(page.getByRole('link', { name: '配置自己的模型' })).toHaveAttribute('href', /tab=agent/)

  await page.reload()
  await expect(page.getByText('模型暂时不可用')).toBeVisible()
  await expect(page.getByRole('link', { name: '配置自己的模型' })).toHaveAttribute('href', /tab=agent/)
  // 不能把「失败过」说成「还没跑过」。
  await expect(page.getByText(/上次检查没有生成结果/)).toBeVisible()
  await expect(page.getByText(/还没跑过检查/)).toHaveCount(0)
})
