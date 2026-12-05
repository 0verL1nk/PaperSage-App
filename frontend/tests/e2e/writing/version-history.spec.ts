import { test, expect } from '@playwright/test'

import { loginAs, e2eEnv } from '../helpers'

/**
 * 版本历史恢复 — 真实后端走查：保存版本 → 改稿并自动保存 → 在差异里
 * 只恢复这个文件 → 编辑器回到版本内容。
 *
 * 夹具隔离：版本名带时间戳，用例结束经真实 API 删除该版本，不污染种子
 * 项目；改稿在恢复后自然回到原内容，无需额外清理。
 */

const RESTORE_TOAST = '已恢复「main.tex」'

test.describe('Version history restore (real backend)', () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
  })

  test('save version, edit, then restore a single file from the diff', async ({ page }) => {
    test.setTimeout(180_000)
    const projectId = e2eEnv('E2E_PROJECT_ID')
    expect(projectId).not.toBe('')

    await loginAs(page)
    await page.goto(`/project/${projectId}/writing`)
    await expect(page.getByTestId('file-node').first()).toBeVisible({ timeout: 30_000 })

    // 先打开 main.tex，编辑器就绪后再保存版本。
    const mainFile = page.getByTestId('file-node').filter({ hasText: 'main.tex' }).first()
    await mainFile.click()
    await expect(mainFile).toHaveAttribute('data-active', 'true', { timeout: 5_000 })
    await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 60_000 })

    const versionName = `e2e-restore-${Date.now()}`
    let versionId = ''

    // 打开版本历史（打开前会先落盘），保存一个命名版本。
    await page.getByRole('button', { name: '版本历史' }).click()
    const panel = page.getByRole('dialog', { name: '版本历史' })
    await expect(panel).toBeVisible({ timeout: 30_000 })

    const createResponse = page.waitForResponse(
      (r) => r.url().endsWith('/version-snapshots') && r.request().method() === 'POST',
    )
    await panel.getByRole('button', { name: '保存当前版本' }).first().click()
    const saveDialog = page.getByRole('dialog', { name: '保存当前版本' })
    await saveDialog.getByLabel('版本名称').fill(versionName)
    await saveDialog.getByRole('button', { name: '保存' }).click()

    const created = await createResponse
    const createdBody = await created.json() as { data?: { id?: string } }
    versionId = createdBody.data?.id ?? ''
    expect(created.status()).toBe(200)
    expect(versionId).not.toBe('')

    await expect(panel.getByText(versionName)).toBeVisible({ timeout: 10_000 })
    await panel.getByRole('button', { name: '关闭版本历史' }).click()
    await expect(panel).not.toBeVisible()

    // 改稿并等待自动保存落库（PUT latex-files/main.tex）。
    const marker = `% e2e restore marker ${Date.now()}`
    const editor = page.locator('.monaco-editor').first()
    await editor.click()
    await page.keyboard.press('Control+End')
    const saveResponse = page.waitForResponse(
      (r) => r.url().includes('/latex-files/main.tex') && r.request().method() === 'PUT',
      { timeout: 30_000 },
    )
    await page.keyboard.type(`\n${marker}`)
    const saved = await saveResponse
    expect(saved.status()).toBe(200)
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText(marker)

    // 再次打开版本历史：保存的版本应显示改动，差异里可单独恢复这个文件。
    await page.getByRole('button', { name: '版本历史' }).click()
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await panel.getByText(versionName).click()
    await expect(panel.getByText('改动的文件', { exact: true })).toBeVisible()
    await expect(panel.getByTestId('version-diff-view')).toBeVisible({ timeout: 30_000 })

    await panel.getByRole('button', { name: '恢复这个文件' }).click()
    const confirm = page.getByRole('dialog', { name: '恢复这个文件？' })
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText('main.tex')

    const restoreResponse = page.waitForResponse(
      (r) => r.url().endsWith(`/version-snapshots/${versionId}/restore`) && r.request().method() === 'POST',
    )
    await confirm.getByRole('button', { name: '确认恢复' }).click()
    const restored = await restoreResponse
    expect(restored.status(), `恢复响应: ${await restored.text()}`).toBe(200)
    await expect(confirm).not.toBeVisible()
    await expect(page.getByText(RESTORE_TOAST)).toBeVisible({ timeout: 10_000 })

    // 编辑器换成恢复后的内容：刚才的标记消失。
    await panel.getByRole('button', { name: '关闭版本历史' }).click()
    await expect(panel).not.toBeVisible()
    await expect(page.locator('.monaco-editor .view-lines').first())
      .not.toContainText(marker, { timeout: 20_000 })

    // 收尾：删掉这个版本，保持种子项目干净。
    const token = await page.evaluate(() => localStorage.getItem('papersage_access_token') ?? '')
    await page.request.delete(`/api/v1/projects/${projectId}/version-snapshots/${versionId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  })
})
