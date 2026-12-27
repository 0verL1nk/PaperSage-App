import { expect, type Page } from '@playwright/test'

import { e2eEnv, fixturePath } from '../helpers'

// 同名文件夹也可能叫「上传」或「文件夹」，只在资料区找工具按钮。
export function library(page: Page) {
  return page.locator('[data-file-drop-target="references"]')
}

function uploadButton(page: Page) {
  return library(page).getByRole('button', { name: /^(上传第一份资料|上传)$/ })
}

export async function openLibrary(page: Page) {
  const projectId = e2eEnv('E2E_PROJECT_ID')
  expect(projectId).not.toBe('')
  // 全局 setup 已通过登录页建立真实会话，直接核对受保护的资料列表。
  const { data } = await libraryAction(page, 'GET', `/projects/${projectId}/documents`, () =>
    page.goto(`/project/${projectId}/uploading`),
  )
  expect(data).toEqual(expect.any(Array))
  await expect(uploadButton(page)).toBeVisible({ timeout: 15_000 })
  await expect(uploadButton(page)).toHaveAccessibleName(data.length ? '上传' : '上传第一份资料')
  return projectId
}

export async function openUpload(page: Page) {
  await uploadButton(page).click()
  const dialog = page.getByRole('dialog', { name: '上传资料', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

// 仅观察界面发起的请求。限定方法，排除跨域预检。
export async function libraryAction(
  page: Page,
  method: 'POST' | 'PUT' | 'GET',
  path: string,
  action: () => Promise<unknown>,
) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname === `/api/v1${path}`),
    action(),
  ])
  expect(response.status(), path).toBe(200)
  const body = await response.json()
  expect(body.code, path).toBe(200)
  return { request: response.request(), data: body.data }
}

export async function uploadDocument(page: Page, name: string, type: 'PDF' | 'MD' | 'DOCX') {
  const dialog = await openUpload(page)
  const { data } = await libraryAction(page, 'POST', '/documents/upload', () =>
    dialog.locator('input[type="file"]').setInputFiles(fixturePath(name)),
  )
  expect(data).toMatchObject({ id: expect.stringMatching(/^[a-f0-9-]+$/i), name, status: 'staged' })
  const id: string = data.id
  await expect(dialog.getByText(/^1 个已就绪( · 1 个疑似重复)?$/)).toBeVisible({ timeout: 10_000 })
  const confirmed = await libraryAction(page, 'POST', `/documents/${id}/confirm`, () =>
    dialog.getByRole('button', { name: '添加 1 个', exact: true }).click(),
  )
  expect(confirmed.data).toMatchObject({ id, name, status: 'uploaded' })
  await expect(dialog).toHaveCount(0, { timeout: 10_000 })

  // 两个规格都会上传 sample.pdf，预览和移动始终跟随本次入库的 ID。
  const preview = page.locator(`button[data-preview-id="${id}"]`)
  const row = page.getByTestId('documents-scroll-container').getByRole('row').filter({ has: preview })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(preview.getByText(name, { exact: true })).toBeVisible()
  await expect(row.getByRole('cell', { name: type, exact: true })).toBeVisible()
  return { id, row, preview }
}
