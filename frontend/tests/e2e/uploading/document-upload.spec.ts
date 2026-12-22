import { existsSync, statSync } from 'node:fs'

import { test, expect } from '@playwright/test'

import { e2eEnv, fixturePath } from '../helpers'
import { openLibrary, openUpload, uploadDocument } from './library'

/** 真实 multipart 上传、暂存、确认和列表读回，CI 使用仓库的 S3 测试服务。 */
test.describe('Document upload (real S3)', () => {
  test('upload dialog opens and accepts a PDF fixture', async ({ page }) => {
    await openLibrary(page)
    await uploadDocument(page, 'sample.pdf', 'PDF')
  })

  test('upload dialog accepts a Markdown fixture and labels it MD', async ({ page }) => {
    await openLibrary(page)
    await uploadDocument(page, 'sample.md', 'MD')
  })

  test('unsupported file types are rejected with a visible Chinese reason', async ({ page }) => {
    await openLibrary(page)
    const dialog = await openUpload(page)
    await dialog.locator('input[type="file"]').setInputFiles(fixturePath('unsupported.png'))

    const toast = page.locator('[data-sonner-toast]').filter({ hasText: '未添加 unsupported.png' })
    await expect(toast.getByText('未添加 unsupported.png', { exact: true })).toBeVisible({ timeout: 10_000 })
    await expect(toast.getByText('不支持的文件类型，仅支持 PDF、DOCX、TXT、MD', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '添加 1 个', exact: true })).toHaveCount(0)
  })

  test('upload fixtures resolve to real files', () => {
    // 冒烟：fixturePath 必须解析到 Playwright 可读的真实文件。
    // 纯 Node 侧校验即可——浏览器里找 input[type=file] 与本用例无关
    // （auth 页根本没有文件输入框）。
    for (const name of ['sample.pdf', 'sample.docx', 'rich.docx', 'main.tex', 'sample.md', 'unsupported.png']) {
      const p = fixturePath(name)
      expect(existsSync(p), `${name} -> ${p}`).toBe(true)
      expect(statSync(p).size, name).toBeGreaterThan(0)
    }
    expect(e2eEnv('E2E_USER')).toBeTruthy()
  })
})
