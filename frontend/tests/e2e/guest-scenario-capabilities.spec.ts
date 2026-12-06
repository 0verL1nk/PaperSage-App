import { expect, test } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] } })

// HELE-101：游客路径不允许「入口在、点了没反应」。全场 route-mock，不依赖真实后端。
test('游客项目拿到场景骨架、能切换场景、自检执行场景规则并明确改写需登录', async ({ page }) => {
  const scenarioRequests: string[] = []
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/api/v1/scenarios')) scenarioRequests.push(route.request().url())
    await route.abort()
  })

  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)

  const projectId = await page.evaluate(async () => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '游客场景验收', scenario: 'undergraduate_thesis' })
    return project.id
  })

  // 自检：场景规则真的执行了，而不是静默跳过（修复前没有「已核对：…」这一行）。
  await page.goto(`/project/${projectId}/review`)
  await expect(page.getByText(/已核对：必需章节/)).toBeVisible()
  await expect(page.getByText('已核对 10 个文件')).toBeVisible()

  // 切换场景：下拉有两个真实选项，切换后场景名同步更新（修复前下拉为空、按钮不可点）。
  await page.goto(`/project/${projectId}/prepare`)
  await page.getByRole('button', { name: '切换场景', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('切换论文场景')
  await dialog.getByRole('combobox', { name: '切换为' }).click()
  await expect(page.getByRole('option', { name: '本科毕业论文' })).toBeVisible()
  await page.getByRole('option', { name: '入门级学术小论文' }).click()
  await dialog.getByRole('button', { name: '切换场景' }).click()
  await expect(page.getByText(/已切换为「入门级学术小论文」/)).toBeVisible()

  // 选中改写：游客在按下按钮前就能看到「需要登录」，不是无反馈。
  await page.goto(`/project/${projectId}/writing`)
  const editor = page.locator('.monaco-editor').first()
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.press('Control+A')
  await expect(page.getByRole('toolbar', { name: '改写选中的文字' })).toBeVisible()
  await expect(page.getByText(/改写需要登录账号/)).toBeVisible()

  // 游客零云调用：场景档案随构建产物下发，不请求 /api/v1/scenarios。
  expect(scenarioRequests).toEqual([])
})
