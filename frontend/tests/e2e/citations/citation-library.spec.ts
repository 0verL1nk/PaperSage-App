import { test, expect, type Page } from '@playwright/test'
import { e2eEnv, loginAs } from '../helpers'

const API_BASE = process.env.VITE_API_BASE_URL ?? 'http://localhost:5478'

async function openLibrary(page: Page, projectId: string) {
  await page.goto(`/project/${projectId}/uploading`)
  await page.getByRole('button', { name: '打开文献库' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

async function resolveAndWrite(page: Page, identifier: string, expectedTitle: string) {
  await page.getByLabel('DOI 或 arXiv 编号').fill(identifier)
  await page.getByRole('button', { name: '查找文献' }).click()
  await expect(page.getByText('确认要导入的文献')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(expectedTitle)).toBeVisible()
  await page.getByRole('button', { name: '写入文献库' }).click()
}

test.describe('文献库与基础检查', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page)
  })

  test('imports a DOI, writes it to the project .bib, and skips a duplicate', async ({ page }) => {
    test.setTimeout(120_000)
    const projectId = e2eEnv('E2E_PROJECT_ID')
    await openLibrary(page, projectId)

    await resolveAndWrite(page, '10.1000/xyz', 'A Large Study of Things')
    await expect(page.getByText(/已写入|已合并/)).toBeVisible({ timeout: 20_000 })

    // 再导入同一 DOI：出现冲突卡片，默认跳过且不写盘。
    await page.getByLabel('DOI 或 arXiv 编号').fill('10.1000/xyz')
    await page.getByRole('button', { name: '查找文献' }).click()
    await expect(page.getByText('这篇文献已经在你的文献库里')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('radio', { name: /跳过，不重复添加/ })).toBeChecked()
    await page.getByRole('button', { name: '写入文献库' }).click()
    await expect(page.getByText('没有改动文献库。')).toBeVisible({ timeout: 20_000 })
  })

  test('imports an arXiv id and shows the generated entry in the library list', async ({ page }) => {
    test.setTimeout(120_000)
    const projectId = e2eEnv('E2E_PROJECT_ID')
    await openLibrary(page, projectId)

    await resolveAndWrite(page, '2301.12345', 'A Quantum Study')
    await expect(page.getByText(/已写入|已合并/)).toBeVisible({ timeout: 20_000 })

    if (await page.getByRole('button', { name: '展开' }).isVisible().catch(() => false)) {
      await page.getByRole('button', { name: '展开' }).click()
    }
    await expect(page.getByText('zhang2023quantum')).toBeVisible({ timeout: 20_000 })
  })

  test('renders the preflight card and offers project citations in \\cite completion', async ({ page }) => {
    test.setTimeout(120_000)
    const projectId = e2eEnv('E2E_PROJECT_ID')

    // 直接写入一份已知 .bib，避免依赖上一个用例的执行顺序。
    const token = await page.evaluate(() => localStorage.getItem('papersage_access_token'))
    await page.request.put(`${API_BASE}/api/v1/projects/${projectId}/latex-files/refs.bib`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { content: '@article{zhang2023large,\n  author = {Zhang, San},\n  title = {A Large Study},\n  year = {2023}\n}\n' },
    })

    await page.goto(`/project/${projectId}/review`)
    await expect(page.getByText('基础检查')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('规则 · 非 AI')).toBeVisible()
    await expect(page.getByText(/检查了 \d+ 个文件/)).toBeVisible()

    await page.goto(`/project/${projectId}/writing`)
    const editor = page.locator('.monaco-editor').first()
    await expect(editor).toBeVisible({ timeout: 20_000 })
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\\cite{')
    await expect(page.locator('.suggest-widget').getByText('zhang2023large')).toBeVisible({ timeout: 20_000 })
  })
})
