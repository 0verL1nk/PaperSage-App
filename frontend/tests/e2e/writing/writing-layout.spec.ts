import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test.use({ storageState: { cookies: [], origins: [] }, reducedMotion: 'reduce' })

async function startGuest(page: Page) {
  await page.context().addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
    document.execCommand = () => false
  })
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) && !url.pathname.startsWith('/api/')
      ? route.continue() : route.abort()
  })
  await page.goto('/guest')
  await page.waitForURL('**/app/projects')
}

async function openGuestDraft(page: Page, source: string, additional: Record<string, string> = {}) {
  await startGuest(page)
  const id = await page.evaluate(async ({ content, additional }) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '观察日记', scenario: 'intro_paper' })
    await local.saveGuestLatexFile(project.id, 'main.tex', content)
    for (const [path, text] of Object.entries(additional)) await local.createGuestLatexFile(project.id, path, text)
    return project.id
  }, { content: source, additional })
  await page.goto(`/project/${id}/writing`)
  return id
}

async function blockGuestWrites(page: Page, id: string, path: string) {
  return page.evaluateHandle(({ projectId, path }) => {
    const state = { blocked: true, attempts: [] as string[] }
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (file, key) {
      if (this.name === 'latexFiles' && file.projectId === projectId && file.file_path === path) {
        state.attempts.push(file.content)
        if (state.blocked) throw new DOMException('full', 'QuotaExceededError')
      }
      return put.call(this, file, key)
    }
    return state
  }, { projectId: id, path })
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
    const id = await openGuestDraft(page, prefix + repeated, { 'other.tex': '另一份记录。' })
    const editor = page.locator('.monaco-editor').first()
    await expect(editor).toContainText(repeated, { timeout: 30_000 })
    const fault = await blockGuestWrites(page, id, 'main.tex')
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

test('guest writing keeps a failed draft separate from a replaced file in another tab', async ({ page, context }) => {
  test.setTimeout(180_000)
  const source = '结果相同。\n第二次测量。\n结果相同。'
  const id = await openGuestDraft(page, source, { 'notes.tex': '记录。', 'other.tex': '独立对照。' })
  const original = await page.evaluate(async (id) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const files = await local.listGuestLatexFiles(id)
    const other = files.find((f) => f.file_path === 'other.tex')!
    const main = files.find((f) => f.file_path === 'main.tex')!
    return { main: main.id, other: other.id }
  }, id)
  expect(original.main).not.toBe(original.other)
  await expect(page.locator('[data-file-path="main.tex"]')).toBeVisible({ timeout: 30_000 })
  const editor = page.locator('.monaco-editor').first()
  await expect(editor).toContainText('第二次测量。', { timeout: 30_000 })
  const fault = await blockGuestWrites(page, id, 'main.tex')
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.press('Shift+Home')
  await page.keyboard.insertText('结果不同。')
  const draft = '结果相同。\n第二次测量。\n结果不同。'
  const retry = page.getByRole('button', { name: '重试保存' })
  await expect(retry).toBeVisible()
  expect(await fault.evaluate((s) => s.attempts)).toEqual([draft])

  const second = await context.newPage()
  await second.goto(page.url())
  await expect(second.locator('[data-file-path="main.tex"]')).toBeVisible({ timeout: 30_000 })
  const row = (path: string) => second.locator(`[data-file-path="${path}"]`)
  await row('notes.tex').click()
  await expect(second.locator('.monaco-editor').first()).toContainText('记录。', { timeout: 30_000 })
  async function rename(from: string, to: string) {
    await row(from).click({ button: 'right' })
    await second.getByRole('menuitem', { name: '重命名' }).click()
    const input = second.getByTestId('inline-rename-input')
    await input.fill(to)
    await input.press('Enter')
    await expect(row(to)).toBeVisible()
    await expect(row(from)).toHaveCount(0)
  }
  await rename('main.tex', 'previous.tex')
  await rename('other.tex', 'main.tex')
  const readBoth = () => second.evaluate(async (id) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const files = await local.listGuestLatexFiles(id)
    return Promise.all(['previous.tex', 'main.tex'].map(async (path) => ({
      id: files.find((f) => f.file_path === path)?.id,
      text: (await local.getGuestLatexFile(id, path)).content,
    })))
  }, id)
  const unchanged = [{ id: original.main, text: source }, { id: original.other, text: '独立对照。' }]
  expect(await readBoth()).toEqual(unchanged)
  await page.bringToFront()
  await fault.evaluate((s) => { s.blocked = false })
  await retry.click()
  const warning = page.getByRole('alert').filter({ hasText: /原文件.*同名文件/ })
  await expect(warning.or(page.getByText('已保存到本机'))).toBeVisible()
  expect(await readBoth()).toEqual(unchanged)
  await expect(warning).toBeVisible()
  await expect(page.getByText('已保存到本机')).toHaveCount(0)
  await retry.click()
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('待核对。')
  await page.keyboard.press('Control+s')
  await page.locator('[data-file-path="notes.tex"]').click()
  await expect(editor).toContainText('记录。')
  await page.getByRole('button', { name: '回到原稿' }).click()
  await expect(editor).toContainText('待核对。')
  await expect(warning).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载草稿' }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe(draft + '待核对。')
  expect(await fault.evaluate((s) => s.attempts)).toEqual([draft])
  expect(await readBoth()).toEqual(unchanged)
})

test('guest identity rejects missing paths, identical replacements and another project', async ({ page }) => {
  test.setTimeout(90_000)
  await startGuest(page)
  const result = await page.evaluate(async () => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const a = await local.createGuestProject({ name: '记录甲', scenario: 'intro_paper' })
    const b = await local.createGuestProject({ name: '记录乙', scenario: 'intro_paper' })
    const path = 'chapter.tex'
    await local.createGuestLatexFile(a.id, path, 'same')
    await local.createGuestLatexFile(b.id, path, 'same')
    const { guestSource } = await local.getGuestLatexFile(a.id, path)
    const attempt = async (project: string, target: string) => {
      try {
        await local.saveGuestLatexFile(project, target, 'draft', guestSource)
        return 'written'
      } catch (error) {
        return error instanceof local.GuestFileChangedError ? 'refused' : 'unexpected'
      }
    }
    await local.renameGuestLatexFile(a.id, path, 'backup.tex')
    const missing = await attempt(a.id, path)
    const recreated = (await local.listGuestLatexFiles(a.id)).some((row) => row.file_path === path)
    if (!recreated) await local.createGuestLatexFile(a.id, path, 'same')
    return {
      missing, recreated, replaced: await attempt(a.id, path),
      renamed: await attempt(a.id, 'backup.tex'), project: await attempt(b.id, path),
      current: (await local.getGuestLatexFile(a.id, path)).content,
      backup: (await local.getGuestLatexFile(a.id, 'backup.tex')).content,
      other: (await local.getGuestLatexFile(b.id, path)).content,
    }
  })
  expect(result).toEqual({
    missing: 'refused', recreated: false, replaced: 'refused', renamed: 'refused', project: 'refused',
    current: 'same', backup: 'same', other: 'same',
  })
})

test('a stale guest editor preserves both the other tab’s saved text and its own complete draft', async ({ page, context }) => {
  test.setTimeout(180_000)
  const initial = '潮位未变。\n记录时间不同。\n潮位未变。'
  const id = await openGuestDraft(page, initial, { 'extra.tex': '附加记录。' })
  const read = (path: string) => page.evaluate(async ({ id, path }) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const file = await local.getGuestLatexFile(id, path)
    return { id: file.guestSource.fileId, content: file.content }
  }, { id, path })
  const original = await read('main.tex')
  const extra = await read('extra.tex')
  const editor = page.locator('.monaco-editor').first()
  await expect(page.locator('[data-file-path="main.tex"]')).toBeVisible({ timeout: 30_000 })
  await expect(editor).toContainText('记录时间不同。', { timeout: 30_000 })
  const other = await context.newPage()
  await other.goto(page.url())
  const otherEditor = other.locator('.monaco-editor').first()
  await expect(other.locator('[data-file-path="main.tex"]')).toBeVisible({ timeout: 30_000 })
  await expect(otherEditor).toContainText('记录时间不同。', { timeout: 30_000 })
  await otherEditor.click()
  await other.keyboard.press('Control+Home')
  await other.keyboard.insertText('第一组。')
  await expect(other.getByText('已保存到本机')).toBeVisible()
  const committed = { ...original, content: '第一组。' + initial }
  expect(await read('main.tex')).toEqual(committed)

  await page.bringToFront()
  await editor.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('第二组。')
  const warning = page.getByRole('alert').filter({ hasText: '其他页面' })
  await expect(warning).toBeVisible()
  await expect(page.getByText('已保存到本机')).toHaveCount(0)
  expect(await editor.evaluate((e) => e.contains(document.activeElement))).toBe(true)
  expect(await read('main.tex')).toEqual(committed)
  await page.keyboard.insertText('待校对。')
  await page.keyboard.press('Control+s')
  await page.locator('[data-file-path="extra.tex"]').click()
  await expect(editor).toContainText('附加记录。')
  await page.getByRole('button', { name: '回到原稿' }).click()
  await expect(editor).toContainText('第二组。待校对。')
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(warning).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载草稿' }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe(initial + '第二组。待校对。')
  expect(await read('main.tex')).toEqual(committed)
  expect(await read('extra.tex')).toEqual(extra)
})

test('guest writes compare the original text inside the write transaction and allow identical resubmission', async ({ page }) => {
  test.setTimeout(90_000)
  await startGuest(page)
  const result = await page.evaluate(async () => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '并行记录', scenario: 'intro_paper' })
    const path = 'log.tex'
    await local.createGuestLatexFile(project.id, path, '')
    const initial = await local.getGuestLatexFile(project.id, path)
    const save = (text: string) => local.saveGuestLatexFile(project.id, path, text, initial.guestSource)
    const results = await Promise.allSettled([save('north'), save('south')])
    const current = await local.getGuestLatexFile(project.id, path)
    const repeated = await save(current.content)
    return {
      fulfilled: results.filter((r) => r.status === 'fulfilled').length,
      refused: results.filter((r) => r.status === 'rejected' && r.reason instanceof local.GuestFileChangedError).length,
      winner: current.content,
      sameFile: repeated.id === initial.guestSource.fileId,
      unchanged: (await local.getGuestLatexFile(project.id, path)).content === current.content,
    }
  })
  expect(result).toEqual({ fulfilled: 1, refused: 1, winner: expect.stringMatching(/^(north|south)$/), sameFile: true, unchanged: true })
})
