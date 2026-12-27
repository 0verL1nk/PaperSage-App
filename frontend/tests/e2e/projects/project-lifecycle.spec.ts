import { test, expect, type Page } from '@playwright/test'

import { loginAs, e2eEnv } from '../helpers'
import { projectEntry } from './project-list'

async function createProject(page: Page, name: string) {
  await page.getByRole('main').getByRole('button', { name: /^(新建项目|创建第一个项目)$/ }).click()
  const dialog = page.getByRole('dialog', { name: '新建项目' })
  await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill(name)
  await dialog.getByRole('button', { name: '创建项目', exact: true }).click()

  await expect(page).toHaveURL(/\/project\/[^/]+\/prepare$/, { timeout: 10_000 })
  await expect(page.getByRole('button', { name: name + '，切换阶段', exact: true })).toBeVisible({ timeout: 10_000 })

  await page.goto('/app/projects')
  await expect(projectEntry(page, name)).toBeVisible({ timeout: 10_000 })
}

async function deleteProject(page: Page, name: string) {
  const card = projectEntry(page, name)
  await card.hover()
  await card.getByRole('button', { name: name + ' 的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除项目', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '删除项目' })
  await expect(confirm).toContainText(name)
  await confirm.getByRole('button', { name: '删除', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole('main').getByRole('heading', { name, exact: true })).toHaveCount(0)
  await expect(projectEntry(page, 'default-project')).toBeVisible()
}

test.describe('Project lifecycle (golden path)', () => {
  test('seeded default-project renders on the project list', async ({ page }) => {
    await loginAs(page)
    await expect(projectEntry(page, 'default-project')).toBeVisible({ timeout: 10_000 })
  })

  test('user can create a new project from the dialog', async ({ page }) => {
    await loginAs(page)
    await createProject(page, `e2e-lifecycle-${Date.now()}`)
  })

  test('seeded project link navigates to writing page', async ({ page }) => {
    const projectId = e2eEnv('E2E_PROJECT_ID')
    expect(projectId).not.toBe('')
    await loginAs(page)
    await projectEntry(page, 'default-project').getByRole('button', { name: '进入撰写' }).click()
    await expect(page).toHaveURL(new RegExp(`/project/${projectId}/writing$`))
    await expect(page.getByRole('heading', { name: '文件', exact: true })).toBeVisible({ timeout: 15_000 })
  })

  test('user can delete a project', async ({ page }) => {
    const name = `e2e-delete-${Date.now()}`
    await loginAs(page)
    await createProject(page, name)
    await deleteProject(page, name)
    await page.reload()
    await expect(projectEntry(page, 'default-project')).toBeVisible()
    await expect(projectEntry(page, name)).toHaveCount(0)
  })

  test('user can restore a project from trash', async ({ page }) => {
    const name = `e2e-restore-${Date.now()}`
    await loginAs(page)
    await createProject(page, name)
    await deleteProject(page, name)
    await page.getByRole('navigation').getByRole('link', { name: /回收站|Trash/i }).click()
    await expect(page).toHaveURL(/trash/, { timeout: 5_000 })

    const heading = page.getByRole('heading', { name, exact: true })
    const row = page.getByRole('main').locator('div.group').filter({ has: heading })
    const restoreButton = row.getByRole('button', { name: '恢复', exact: true })
    await restoreButton.click()
    await expect(restoreButton).not.toBeVisible({ timeout: 5_000 })
    await expect(heading).toHaveCount(0)
    await page.goto('/app/projects')
    await expect(projectEntry(page, name)).toBeVisible()
  })
})
