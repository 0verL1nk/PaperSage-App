import { expect, test, type Page } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, reducedMotion: 'reduce' })

async function openGuestDraft(page: Page, source: string) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
    document.execCommand = () => false
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) && !url.pathname.startsWith('/api/')
      ? route.continue() : route.abort()
  })
  await page.goto('/guest')
  await page.waitForURL('**/app/projects')
  const id = await page.evaluate(async (content) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '观察日记', scenario: 'intro_paper' })
    await local.saveGuestLatexFile(project.id, 'main.tex', content)
    return project.id
  }, source)
  await page.goto(`/project/${id}/writing`)
  return id
}

test('guest writing keeps a usable split, restores drag preferences and preserves mobile undo', async ({ page }) => {
  test.setTimeout(180_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1706, height: 790 })
  const source = ['重复句。', '观察记录。'.repeat(35), '重复句。'].join('\n')
  const id = await openGuestDraft(page, source)
  const editor = page.locator('.monaco-editor').first()
  const tool = (name: string) => page.getByTestId('writing-tab-' + name)
  const pane = (name: string) => page.getByTestId('writing-pane-' + name)
  const width = () => editor.evaluate((node) => node.clientWidth)
  await expect(editor).toBeVisible({ timeout: 30_000 })
  for (const viewport of [1706, 1440]) {
    await page.setViewportSize({ width: viewport, height: 790 })
    for (const name of ['ai', 'comments']) {
      await tool(name).press('Enter')
      const side = page.locator(name === 'ai' ? '#sidebar' : '#comments')
      await expect.poll(() => side.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(280)
      await expect.poll(width).toBeGreaterThanOrEqual(viewport / 2)
      await expect(page.getByText('还没有生成预览')).toHaveCount(0)
    }
  }
  await tool('ai').click()
  await page.getByTestId('writing-pin').click()
  await tool('preview').click()
  await expect(page.getByText('还没有生成预览')).toBeVisible()
  await expect(page.locator('[data-panel]')).toHaveCount(3)
  await page.setViewportSize({ width: 1100, height: 790 })
  await expect(page.locator('[data-panel]')).toHaveCount(2)
  await page.setViewportSize({ width: 1440, height: 790 })
  await expect(page.locator('[data-panel]')).toHaveCount(3)
  await tool('preview').click()
  const separator = page.locator('[data-separator]').first()
  const start = await separator.boundingBox()
  expect(start).toBeTruthy()
  const sidebarWidth = () => page.locator('#sidebar').evaluate((el) => el.clientWidth)
  const initial = await sidebarWidth()
  await page.mouse.move(start!.x + 2, start!.y + 80)
  await page.mouse.down()
  await page.mouse.move(start!.x + 62, start!.y + 80, { steps: 6 })
  await page.mouse.up()
  await expect.poll(sidebarWidth).toBeGreaterThan(initial + 45)
  const resized = await sidebarWidth()
  await page.reload()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await expect.poll(sidebarWidth).toBeCloseTo(resized, 0)

  await page.setViewportSize({ width: 320, height: 640 })
  await expect(pane('editor')).toBeVisible()
  await expect.poll(width).toBeGreaterThan(300)
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Home')
  await pane('ai').click()
  await pane('editor').click()
  await expect.poll(() => editor.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.insertText('只改第二句。')
  await pane('comments').click()
  await pane('preview').click()
  await pane('editor').click()
  await expect.poll(() => editor.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  const read = () => page.evaluate(async (projectId) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    return (await local.getGuestLatexFile(projectId, 'main.tex')).content
  }, id)
  await page.keyboard.press('Control+s')
  await expect.poll(read).toBe(source.slice(0, -4) + '只改第二句。')
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+s')
  await expect.poll(read).toBe(source)
  await page.keyboard.press('Control+y')
  await page.keyboard.press('Control+s')
  await expect.poll(read).toBe(source.slice(0, -4) + '只改第二句。')
  await page.reload()
  await expect(editor).toContainText('只改第二句。', { timeout: 30_000 })
  expect(errors).toEqual([])
})

test.describe('mobile save recovery', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 640 }, colorScheme: 'dark' })

  test('guest writing retries the displayed failure on the first tap, even after changing panes', async ({ page }) => {
    test.setTimeout(120_000)
    await page.addInitScript(() => localStorage.setItem('papersage_theme', 'dark'))
    const repeated = '北侧样方有积水。'
    const prefix = repeated + '\n间隔两小时复测。\n'
    const replacement = '北侧样方的积水已经完全消退了。'
    const id = await openGuestDraft(page, prefix + repeated)
    const editor = page.locator('.monaco-editor').first()
    await expect(editor).toContainText(repeated, { timeout: 30_000 })
    const fault = await page.evaluateHandle(async (projectId) => {
      const local = await import('/src/services/guest-local-workspace.ts')
      await local.createGuestLatexFile(projectId, 'other.tex', '另一份记录。')
      const state = { blocked: true, attempts: [] as string[] }
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (file, key) {
        if (this.name === 'latexFiles' && file.projectId === projectId && file.file_path === 'main.tex') {
          state.attempts.push(file.content)
          if (state.blocked) throw new DOMException('full', 'QuotaExceededError')
        }
        return put.call(this, file, key)
      }
      return state
    }, id)
    const read = (path = 'main.tex') => page.evaluate(async ({ projectId, path }) => {
      const local = await import('/src/services/guest-local-workspace.ts')
      return (await local.getGuestLatexFile(projectId, path)).content
    }, { projectId: id, path })
    const attempts = () => fault.evaluate((state) => state.attempts)
    const retry = page.getByRole('button', { name: '重试保存' })
    const saved = page.getByText('已保存到本机')
    const pane = (name: string) => page.getByTestId('writing-pane-' + name)
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.insertText(replacement)
    for (const name of ['ai', 'preview', 'comments', 'editor']) {
      await pane(name).tap()
      await expect(retry).toBeVisible()
      await expect(saved).toHaveCount(0)
    }
    await expect(editor).toContainText(replacement)
    expect(await read()).toBe(prefix + repeated)
    expect(await attempts()).toEqual([prefix + replacement])

    await fault.evaluate((state) => { state.blocked = false })
    await retry.tap()
    await expect.poll(attempts).toEqual([prefix + replacement, prefix + replacement])
    await expect(saved).toBeVisible()
    await expect(retry).toHaveCount(0)
    await expect(page.getByText(/保存失败|修改仍未保存/)).toHaveCount(0)
    expect(await read()).toBe(prefix + replacement)

    // Another quota failure during undo must remain visible after an unsuccessful retry.
    await fault.evaluate((state) => { state.blocked = true })
    await editor.click()
    await page.keyboard.press('Control+z')
    await expect(retry).toBeVisible()
    await retry.tap()
    await expect.poll(attempts).toEqual([prefix + replacement, prefix + replacement, prefix + repeated, prefix + repeated])
    await expect(retry).toBeVisible()
    await expect(saved).toHaveCount(0)
    expect(await read()).toBe(prefix + replacement)
    await fault.evaluate((state) => { state.blocked = false })
    await retry.tap()
    await expect.poll(() => read()).toBe(prefix + repeated)
    await expect(saved).toBeVisible()
    await expect(page.getByText(/保存失败|修改仍未保存/)).toHaveCount(0)
    await editor.click()
    await page.keyboard.press('Control+y')
    await expect.poll(() => read()).toBe(prefix + replacement)
    await page.reload()
    await expect(editor).toContainText(replacement, { timeout: 30_000 })
    expect(await read()).toBe(prefix + replacement)
    expect(await read('other.tex')).toBe('另一份记录。')
  })
})
