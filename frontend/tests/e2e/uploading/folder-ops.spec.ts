import { randomBytes } from 'node:crypto'

import { test, expect, type Page } from '@playwright/test'

import { library, libraryAction, openLibrary, uploadDocument } from './library'

async function createFolder(page: Page, projectId: string) {
  // 首个文件夹创建前没有侧栏。桌面资料区的「文件夹」始终打开新建对话框。
  const name = `资料夹-${randomBytes(6).toString('hex')}`
  await library(page).getByRole('button', { name: '文件夹', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建文件夹', exact: true })
  await dialog.getByLabel('文件夹名称').fill(name)
  const { request, data } = await libraryAction(page, 'POST', '/folders', () =>
    dialog.getByRole('button', { name: '创建', exact: true }).click(),
  )
  expect(request.postDataJSON()).toMatchObject({ name, project_id: projectId, parent_id: null })
  expect(data).toMatchObject({ id: expect.any(String), name, projectId })
  await expect(dialog).toHaveCount(0)
  const button = page.getByRole('complementary').getByRole('button', { name, exact: true })
  await expect(button).toBeVisible()
  return { id: data.id as string, name, button }
}

test.describe('Uploading folder ops (real frontend payloads)', () => {
  test('creates a folder via the real dialog (snake_case payload)', async ({ page }) => {
    const projectId = await openLibrary(page)
    const folder = await createFolder(page, projectId)
    const { data } = await libraryAction(page, 'GET', `/projects/${projectId}/folders`, () => page.reload())
    expect(data).toContainEqual(expect.objectContaining({ id: folder.id, name: folder.name, projectId }))
    await expect(folder.button).toBeVisible()
  })

  test('uploads a file, then moves it into a folder via dialog (folder_id payload)', async ({ page }) => {
    const projectId = await openLibrary(page)
    const folder = await createFolder(page, projectId)
    const { id, row } = await uploadDocument(page, 'sample.pdf', 'PDF')

    await row.getByRole('button', { name: 'sample.pdf 的更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '移动', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '移动资料', exact: true })
    const target = dialog.getByRole('combobox')
    await target.click()
    await page.getByRole('listbox').getByRole('option', { name: folder.name, exact: true }).click()
    await expect(target).toHaveText(folder.name)
    const moved = await libraryAction(page, 'PUT', `/documents/${id}/move`, () =>
      dialog.getByRole('button', { name: '移动', exact: true }).click(),
    )
    expect(moved.request.postDataJSON()).toEqual({ folder_id: folder.id })
    const expected = { id, name: 'sample.pdf', folderId: folder.id }
    expect(moved.data).toMatchObject(expected)
    await expect(dialog).toHaveCount(0)

    // 全部资料也含移走的行，先验证目标文件夹的读回，再检查同一 ID 的行。
    const { data } = await libraryAction(page, 'GET', `/folders/${folder.id}/documents`, () => folder.button.click())
    expect(data).toEqual([expect.objectContaining(expected)])
    await expect(library(page).getByRole('heading', { name: folder.name, exact: true })).toBeVisible()
    await expect(row).toBeVisible({ timeout: 10_000 })
    await expect(row.getByRole('cell', { name: folder.name, exact: true })).toBeVisible()
  })
})
