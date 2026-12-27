import { expect, test } from '@playwright/test'
import { TEST_PROJECT_ID, mockWritingPageAPIs, seedAuthTokens } from '../helpers'

/**
 * 科研组织产物：准备页采用章节计划 → 撰写侧栏读取已采用版本。
 * 全部走 mock，验证前端状态机与接口契约，不代表真实模型验收。
 */

const PLAN = {
  id: 'a1', projectId: TEST_PROJECT_ID, kind: 'chapter_plan', state: 'active',
  currentRevision: 1, adoptedRevision: null as number | null, createdAt: '', updatedAt: '',
  current: {
    id: 'r1', revision: 1, status: 'candidate', origin: 'agent', createdAt: '',
    payload: { sections: [{ id: 's1', title: '引言', responsibility: '提出研究问题', order: 1 }] },
  },
}

test('采用章节计划后，撰写侧栏只显示已采用版本', async ({ page }) => {
  await page.goto('/')
  await seedAuthTokens(page)
  await mockWritingPageAPIs(page)

  let adopted = false

  await page.route('**/api/v1/projects/*/research-artifacts**', (route) => {
    const artifact = adopted
      ? {
        ...PLAN, adoptedRevision: 1,
        current: { ...PLAN.current, status: 'adopted' },
        adopted: { ...PLAN.current, status: 'adopted' },
      }
      : PLAN
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [artifact], info: '' }),
    })
  })

  await page.route('**/api/v1/research-artifacts/*/adopt', (route) => {
    adopted = true
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        code: 200, info: '',
        data: { ...PLAN, adoptedRevision: 1, current: { ...PLAN.current, status: 'adopted' } },
      }),
    })
  })

  await page.goto(`/project/${TEST_PROJECT_ID}/prepare`)
  await page.getByText('章节计划（1 节）').click()
  await page.getByRole('button', { name: '采用' }).click()
  await expect(page.getByText(/上次更新：/)).toBeVisible()
  await expect(page.getByText('已采用', { exact: true })).toBeVisible()

  await page.goto(`/project/${TEST_PROJECT_ID}/writing`)
  await page.getByTestId('writing-tab-ai').click()
  await expect(page.getByText('已采用的写作计划')).toBeVisible()
  await page.getByRole('button', { name: /已采用的写作计划/ }).click()
  await expect(page.getByText(/引言/)).toBeVisible()
})

test('忽略章节计划后可以恢复为待确认', async ({ page }) => {
  await page.goto('/')
  await seedAuthTokens(page)
  await mockWritingPageAPIs(page)

  let status: 'candidate' | 'rejected' = 'candidate'
  const artifact = () => ({ ...PLAN, current: { ...PLAN.current, status } })

  await page.route('**/api/v1/projects/*/research-artifacts**', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [artifact()], info: '' }),
    }))
  await page.route('**/api/v1/research-artifacts/*/reject', (route) => {
    status = 'rejected'
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: artifact(), info: '' }),
    })
  })
  await page.route('**/api/v1/research-artifacts/*/restore', (route) => {
    status = 'candidate'
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: artifact(), info: '' }),
    })
  })

  await page.goto(`/project/${TEST_PROJECT_ID}/prepare`)
  await page.getByText('章节计划（1 节）').click()
  await page.getByRole('button', { name: '忽略' }).click()
  await expect(page.getByText('已忽略', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: '恢复为待确认' }).click()
  await expect(page.getByRole('button', { name: '采用' })).toBeVisible()
  await expect(page.getByText('已忽略', { exact: true })).toHaveCount(0)
})

test('章节计划编辑器在 1280 桌面宽度下不横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/')
  await seedAuthTokens(page)
  await mockWritingPageAPIs(page)
  await page.route('**/api/v1/projects/*/research-artifacts**', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [PLAN], info: '' }),
    }))

  await page.goto(`/project/${TEST_PROJECT_ID}/prepare`)
  await page.getByText('章节计划（1 节）').click()
  await page.getByRole('button', { name: '编辑计划' }).click()

  const duty = page.getByLabel('章节 1 职责')
  await expect(duty).toBeVisible()
  // 断言几何关系而不是固定像素：字体度量不同也不误报。
  const metrics = await duty.evaluate((el) => {
    const card = el.closest('[data-slot="card"]') as HTMLElement
    const dutyBox = el.getBoundingClientRect()
    const cardBox = card.getBoundingClientRect()
    return {
      cardOverflow: card.scrollWidth - card.clientWidth,
      dutyOverflowRight: Math.round(dutyBox.right - cardBox.right),
    }
  })
  expect(metrics.cardOverflow, '卡片内容不得横向溢出').toBeLessThanOrEqual(1)
  expect(metrics.dutyOverflowRight, '「职责」输入框不得被卡片裁掉').toBeLessThanOrEqual(1)
})
