import { expect, test } from '@playwright/test'

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 } })

test('访客刷新后首键落在原句中，撤销可保存，同文换件后必须手选', async ({ page }) => {
  test.setTimeout(240_000)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { read: async () => [], readText: async () => '', write: async () => {}, writeText: async () => {} },
    })
  })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  const { project, path, text } = await page.evaluate(async () => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '手记', scenario: 'intro_paper' })
    const path = '随笔.tex'
    const text = Array(100).fill('再次观察。').join('\n')
    await local.createGuestLatexFile(project.id, path, text)
    return { project: project.id, path, text }
  })
  const read = () => page.evaluate(async ({ project, path }) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    return (await local.getGuestLatexFile(project, path)).content
  }, { project, path })
  const save = async (expected: string) => {
    await page.keyboard.press('Control+s')
    await expect.poll(read).toBe(expected)
  }

  await page.goto(`/project/${project}/writing`)
  const editor = page.locator('.monaco-editor').first()
  await expect(editor).toBeVisible()
  await page.getByTestId('writing-pane-files').click()
  await page.getByText(path, { exact: true }).click()
  await editor.click({ position: { x: 105, y: 40 } })
  await page.keyboard.press('Control+End')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('a')
  await save(text.slice(0, -1) + 'a。')
  await page.keyboard.press('Control+z')
  await save(text)

  await page.reload()
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor')))).toBe(true)
  const activeLine = editor.locator('.active-line-number')
  await expect(activeLine).toHaveText('100')
  await expect(activeLine).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('x')
  await save(text.slice(0, -1) + 'x。')
  await page.keyboard.press('Control+z')
  await save(text)

  await page.evaluate(async ({ project, path, text }) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    await local.deleteGuestLatexFile(project, path)
    await local.createGuestLatexFile(project, path, text)
  }, { project, path, text })
  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: '无法核对' })).toBeVisible()
  await expect(editor).toHaveCount(0)
  await page.keyboard.press('y')
  await save(text)
  await page.getByRole('button', { name: '打开文件列表' }).click()
  await page.getByText(path, { exact: true }).click()
  await expect(editor).toBeVisible()
})
