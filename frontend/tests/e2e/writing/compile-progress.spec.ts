import { expect, test, type Page } from '@playwright/test'

import { TEST_PROJECT_ID, WRITING_URL, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

/**
 * Compile progress — the preview pane must switch to a live stage view the
 * moment a compile starts, instead of leaving the "还没有生成预览" empty state
 * up while a cold WASM compile downloads packages for minutes.
 */

function engineModule(cached: boolean): string {
  return `
    export async function compileLatexInBrowser(_files, _rootFile, _compiler, options = {}) {
      options.onProgress?.({ stage: 'engine', message: '正在启动 XeTeX WebAssembly 引擎' })
      options.onProgress?.({
        stage: 'format',
        message: ${JSON.stringify(cached ? '已从浏览器缓存载入 LaTeX 格式文件' : '正在首次生成 LaTeX 格式文件')},
        cached: ${cached},
      })
      options.onProgress?.({
        stage: 'resource',
        message: '正在加载 ctex.sty',
        resource: { name: 'ctex.sty', kind: 'package', state: 'loading' },
      })
      return await new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      })
    }
  `
}

async function installHangingCompile(page: Page, options: { cached: boolean }) {
  await page.route('**/src/lib/latex/swiftlatex-browser-compiler.ts*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: engineModule(options.cached),
    })
  })
  await page.route(`**/api/v1/projects/${TEST_PROJECT_ID}/latex/compile/browser`, async (route) => {
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: { job_id: 'progress-job', status: 'running' } }),
    })
  })
  await page.route(`**/api/v1/projects/${TEST_PROJECT_ID}/latex/compile/progress-job/status/`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: { job_id: 'progress-job', status: 'cancelled' } }),
    })
  })
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/projects/${TEST_PROJECT_ID}/latex/compile/`)
      && url.searchParams.get('job_id') === 'progress-job',
    async (route) => {
      if (route.request().method() !== 'DELETE') {
        await route.fallback()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 200, data: { cancelled: true, job_id: 'progress-job' } }),
      })
    },
  )
}

/** 冷启动时 Vite 首次转换 Monaco 会阻塞主线程：先拿到 DOM，再单独等按钮可用。 */
async function openWriting(page: Page) {
  await page.goto(WRITING_URL, { timeout: 90_000, waitUntil: 'domcontentloaded' })
}

/** 冷启动时 Monaco 首次编译会阻塞主线程，先等按钮真正可用再点，避免默认 10s 动作超时。 */
async function startCompile(page: Page) {
  const compileButton = page.getByTestId('compile-button')
  await expect(compileButton).toBeEnabled({ timeout: 60_000 })
  await compileButton.click()
}

test.describe('Compile progress view', () => {
  // 冷启动时 Vite 首次转换 Monaco 会阻塞主线程数十秒，单用例给到 3 分钟。
  test.setTimeout(180_000)

  test('switches the preview pane to live stages and cancels on demand (1440×900)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    await installHangingCompile(page, { cached: false })

    await openWriting(page)
    await startCompile(page)

    const cancel = page.getByTestId('preview-cancel-compile')
    await expect(cancel).toBeVisible({ timeout: 60_000 })
    await expect(cancel).toBeInViewport()
    await expect(page.getByText('还没有生成预览')).toHaveCount(0)
    await expect(page.getByText(/首次编译需要在本机准备 LaTeX 环境/)).toBeVisible()
    await expect(page.getByText('下载宏包与字体', { exact: true })).toBeVisible()
    await expect(page.getByText(/正在下载：ctex\.sty/)).toBeVisible()

    const timer = page.getByText(/已用时/)
    await expect(timer).toBeVisible()
    const firstReading = await timer.textContent()
    await expect
      .poll(async () => (await timer.textContent()) !== firstReading, { timeout: 4_000 })
      .toBe(true)

    await cancel.click()
    await expect(cancel).toHaveCount(0)
    await expect(page.getByText('还没有生成预览')).toBeVisible({ timeout: 10_000 })
  })

  test('tells the user when the browser format cache is hit', async ({ page }) => {
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    await installHangingCompile(page, { cached: true })

    await openWriting(page)
    await startCompile(page)

    await expect(page.getByText(/LaTeX 环境已就绪/)).toBeVisible({ timeout: 60_000 })
    await expect(page.getByText(/首次编译需要在本机准备 LaTeX 环境/)).toHaveCount(0)
    await page.getByTestId('preview-cancel-compile').click()
  })

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    test(`opens the progress pane with a reachable cancel button at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await seedAuthTokens(page)
      await mockWritingPageAPIs(page)
      await installHangingCompile(page, { cached: false })

      await openWriting(page)
      await startCompile(page)

      await expect(page.getByTestId('writing-pane-preview')).toHaveAttribute('aria-selected', 'true')
      const cancel = page.getByTestId('preview-cancel-compile')
      await expect(cancel).toBeVisible({ timeout: 60_000 })
      // 必须完整落在首屏内，而不是靠预览区滚动才能看到。
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await expect(cancel).toContainText('取消编译')
      await expect(page.getByText(/已用时/)).toBeVisible()

      const box = await cancel.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)

      await cancel.click()
      await expect(cancel).toHaveCount(0)
    })
  }

  test('keeps a 44px cancel action in the mobile top bar on any pane while compiling (320×640)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await seedAuthTokens(page)
    await mockWritingPageAPIs(page)
    await installHangingCompile(page, { cached: false })

    await openWriting(page)
    await startCompile(page)

    // 编译开始会先停在预览页；切回编辑继续写时，停止入口不能随预览面板下树。
    await expect(page.getByTestId('writing-pane-preview')).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('writing-pane-editor').click()
    await expect(page.getByTestId('writing-pane-editor')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('preview-cancel-compile')).toHaveCount(0)

    const cancel = page.getByTestId('cancel-browser-compile')
    await expect(cancel).toBeVisible()
    await expect(cancel).toBeInViewport({ ratio: 1 })
    await expect(cancel).toContainText('取消')

    const box = await cancel.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)

    await cancel.click()
    await expect(cancel).toHaveCount(0)
    const compileButton = page.getByTestId('compile-button')
    await expect(compileButton).toBeVisible()
    await expect(compileButton).toBeEnabled()
  })
})
