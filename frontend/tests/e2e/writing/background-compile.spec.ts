import { expect, test, type Page } from '@playwright/test'

import {
  MOCK_PROJECT,
  TEST_PROJECT_ID,
  WRITING_URL,
  installBrowserCompile,
  mockWritingPageAPIs,
  seedAuthTokens,
} from '../helpers'

// Keep the engine busy through navigation, even on a slow machine. The
// product still owns cancellation, completion, notification and PDF restore.
async function installBackgroundJob(page: Page, target: 'switch' | 'list') {
  let finish!: () => void
  const destinationReady = new Promise<void>(resolve => { finish = resolve })
  await installBrowserCompile(page, {
    delayMs: 2_500, jobId: `bg-job-${target}`, buildId: `bg-build-${target}`, destinationReady,
  })
  return finish
}

test.describe('Background browser compile', () => {
  test('keeps compiling on the prepare page, toasts on finish, and restores the PDF on return', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    const finishCompile = await installBackgroundJob(page, 'switch')

    await page.goto(WRITING_URL)
    await page.getByTestId('compile-button').click()
    await expect(page.getByText('fixture engine running')).toBeVisible({ timeout: 15_000 })

    await page.getByRole('button', { name: '写作准备' }).click()
    await expect(page).toHaveURL(new RegExp(`/project/${TEST_PROJECT_ID}/prepare$`))
    await expect(page.getByRole('heading', { name: '梳理研究思路' })).toBeVisible()
    await expect(page.getByTestId('compile-button')).toHaveCount(0)
    finishCompile()
    await expect(page.getByText('《Test Project》PDF 编译完成')).toBeVisible({ timeout: 20_000 })

    await page.getByRole('button', { name: '论文撰写' }).click()
    await expect(page).toHaveURL(new RegExp(`/project/${TEST_PROJECT_ID}/writing$`))
    await expect(page.getByRole('button', { name: '下载 PDF' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('compile-button')).toBeEnabled()
  })

  test('keeps compiling on the project list and restores the PDF on return', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    await page.route('**/api/v1/projects/', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 200, data: [MOCK_PROJECT], info: '' }),
      })
    })
    const finishCompile = await installBackgroundJob(page, 'list')

    await page.goto(WRITING_URL)
    await page.getByTestId('compile-button').click()
    await expect(page.getByText('fixture engine running')).toBeVisible({ timeout: 15_000 })

    // Compact desktop opens the rail in a sheet. Wide windows have it inline.
    const back = { name: '返回项目列表', exact: true }
    if (await page.evaluate(() => window.innerWidth < 1024)) {
      await page.getByRole('button', back).click()
    } else {
      const rail = page.getByRole('complementary').getByRole('link', back)
      if (await rail.isVisible()) {
        await rail.click()
      } else {
        await page.getByRole('button', { name: '展开侧栏' }).click()
        await page.getByRole('dialog').getByRole('link', back).click()
      }
    }
    await expect(page).toHaveURL(/\/app\/projects$/)
    await expect(page.getByRole('main').getByRole('heading', { name: '所有项目' })).toBeVisible()
    await expect(page.getByTestId('compile-button')).toHaveCount(0)
    finishCompile()
    await expect(page.getByText('《Test Project》PDF 编译完成')).toBeVisible({ timeout: 20_000 })

    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/project/${TEST_PROJECT_ID}/writing$`))
    await expect(page.getByRole('button', { name: '下载 PDF' })).toBeVisible({ timeout: 15_000 })
  })

  test('only the explicit cancel button stops the compile', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    let cancelRequests = 0
    await installBrowserCompile(page, { delayMs: 60_000, jobId: 'bg-job-cancel' })
    await page.route((url) => url.pathname.endsWith(`/api/v1/projects/${TEST_PROJECT_ID}/latex/compile/`)
      && url.searchParams.get('job_id') === 'bg-job-cancel', async (route) => {
      if (route.request().method() !== 'DELETE') {
        await route.fallback()
        return
      }
      cancelRequests++
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 200, data: { cancelled: true, job_id: 'bg-job-cancel' } }),
      })
    })

    await page.goto(WRITING_URL)
    await page.getByTestId('compile-button').click()
    await expect(page.getByText('fixture engine running')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('cancel-browser-compile').click()

    await expect(page.getByTestId('cancel-browser-compile')).toHaveCount(0)
    await expect.poll(() => cancelRequests).toBe(1)
    await expect(page.getByText('编译错误')).toHaveCount(0)

    await page.getByRole('button', { name: '写作准备' }).click()
    await expect(page.getByText('《Test Project》编译失败')).toHaveCount(0)
  })
})
