import { expect, test, type Page } from '@playwright/test'
import { coverIssues } from './cover'

test.use({ hasTouch: true, storageState: { cookies: [], origins: [] } })

test.beforeEach(async ({ context, baseURL }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {value:{
    readText: async () => '', writeText: async () => {}, read: async () => [], write: async () => {},
  }}))
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return baseURL && url.origin === new URL(baseURL).origin && !/^\/(api|texlive|health)(\/|$)/.test(url.pathname)
      ? route.continue() : route.abort()
  })
  await context.routeWebSocket('**/*', socket => socket.close())
})

test('guest project has a readable cover and a reachable action at all three widths', async ({page}) => {
  await page.goto('/guest')
  await page.getByRole('main').getByRole('button', { name: '创建第一个项目' }).click()
  const dialog = page.getByRole('dialog')
  const title = '城市公共空间的开放与使用——午间人流与林荫步道观察记录CampusFieldStudy2026'
  await dialog.getByLabel('项目名称', { exact: true }).fill(title)
  await dialog.getByRole('button', {name:'创建项目'}).click()
  await expect(page).toHaveURL(/\/prepare$/)
  await page.goto('/app/projects')
  const cover = page.locator('[data-project-cover]')
  await expect(cover.getByRole('button', { name: title, exact: true })).toBeVisible()
  await expect(cover.getByRole('button', {name:'进入撰写'})).toBeVisible()
  await expect(cover.getByText(/第\s*\d+\s*行/)).toHaveCount(0)
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await page.emulateMedia({colorScheme: width === 390 ? 'dark' : 'light', reducedMotion:'reduce'})
    await page.evaluate(() => document.fonts.ready)
    await expect.poll(() => coverIssues(page)).toEqual([])
    console.log('layout', width, await coverIssues(page))
    const path = test.info().outputPath('cover-' + width + '.png')
    await page.screenshot({path})
    await test.info().attach('cover-' + width, { path, contentType: 'image/png' })
  }
  // Negative control on a disposable test page. Never update a visual baseline here.
  const style = await page.addStyleTag({content:'[data-project-cover] h2 { transform: translateY(120px) }'})
  try {
    const issues = await coverIssues(page)
    console.log('negative control', issues)
    expect(issues).toContain('overlap')
  } finally {
    await style.evaluate(node => node.remove())
  }
})

for (const [width, height] of [[320, 640], [360, 640], [375, 667], [390, 844]]) {
  test(`offline usage allows retry and first tap on general settings at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    let attempts = 0
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/v1/ai-usage') attempts++
    })
    await page.goto('/guest')
    await expect(page).toHaveURL(/\/app\/projects$/)
    await page.goto('/app/settings?tab=aiUsage')
    const retry = page.getByRole('button', { name: '重新加载', exact: true })
    const general = page.getByRole('tab', { name: '常规' })
    await expect(retry).toBeVisible()
    const toast = page.locator('[data-sonner-toast]')
    await expect(toast).toBeVisible()
    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('AI 用量加载失败')
    expect(attempts).toBe(1)
    const targets = await Promise.all([retry, general].map(control => control.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      return { x, y, height: rect.height, clear: el.contains(document.elementFromPoint(x, y)) }
    })))
    for (const target of targets) {
      expect(target.height).toBeGreaterThanOrEqual(44)
      expect(target.clear).toBe(true)
    }
    const [reload, tab] = targets
    const failed = page.waitForEvent('requestfailed', request => request.url().includes('/ai-usage'))
    await page.touchscreen.tap(reload.x, reload.y)
    await failed
    await expect(retry).toBeVisible()
    await expect(page.getByRole('tabpanel').getByRole('alert')).toContainText('AI 用量加载失败')
    expect(attempts).toBe(2)
    await page.touchscreen.tap(tab.x, tab.y)
    await expect(general).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('radiogroup')).toBeVisible()
    const preference = page.getByRole('checkbox', { name: '默认收起侧边栏' })
    await expect(preference).not.toBeChecked()
    await expect(toast).toBeVisible()
    const hit = await preference.evaluate(el => {
      const r = el.getBoundingClientRect()
      const x = r.left + r.width / 2, y = r.top + r.height / 2
      return { x, y, clear: el.contains(document.elementFromPoint(x, y)) }
    })
    expect(hit.clear).toBe(true)
    // A raw tap must reach the checkbox immediately. Locator.click would retry
    // until the toast expired and silently miss this regression.
    await page.touchscreen.tap(hit.x, hit.y)
    await expect(preference).toBeChecked()
    await expect(toast).toBeVisible()
    expect(attempts).toBe(2)
  })
}

test('desktop preference survives a reload and manual rail toggles stay local', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const preference = page.getByRole('checkbox', { name: '默认收起侧边栏' })
  await preference.check()
  await page.reload()
  await expect(preference).toBeChecked()
  const open = page.getByRole('button', { name: '展开侧栏' })
  const close = page.getByRole('button', { name: '收起侧栏' })
  await page.goto('/app/projects')
  await expect(open).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('aside')).toBeHidden()
  await open.click()
  await expect(close).toBeFocused()
  await expect(page.getByRole('link', { name: '我的项目', exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(open).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(close).toBeFocused()
  await page.setViewportSize({ width: 320, height: 640 })
  await page.getByRole('button', { name: '导航菜单' }).click()
  await expect(page.getByRole('dialog').getByRole('link', { name: '设置', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '导航菜单' })).toBeFocused()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(close).toBeVisible()

  await page.getByRole('main').getByRole('button', { name: '创建第一个项目' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('项目名称', { exact: true }).fill('沿河步道观察')
  await dialog.getByRole('button', { name: '创建项目' }).click()
  await expect(page).toHaveURL(/\/prepare$/)
  await expect(open).toBeVisible()
  await open.click()
  await expect(close).toBeFocused()
  await page.getByRole('button', { name: '论文撰写', exact: true }).click()
  await expect(page).toHaveURL(/\/writing$/)
  await expect(close).toBeVisible()
  await page.reload()
  await expect(open).toBeVisible()
  await expect(page.locator('aside').filter({ has: page.getByRole('link', { name: '我的项目' }) })).toBeHidden()
})

const projectTitle = '沿河桥梁的步行可达性与通勤线路变化——' + 'PedestrianRouteArchive'.repeat(2)

test('narrow project lists keep every action and show the first title once', async ({ page }) => {
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  const download = page.getByRole('button', { name: '下载桌面版' })
  await download.click()
  const windows = page.getByRole('link', { name: /下载 Windows/ })
  await expect(windows).toHaveAttribute('href', /installer\.exe$/)
  await page.keyboard.press('Escape')
  await expect(download).toBeFocused()
  const titles = ['公园', '交通', projectTitle]
  await page.evaluate(async names => {
    const local = await import('/src/services/guest-local-workspace.ts')
    for (const name of names) await local.createGuestProject({ name })
  }, titles)
  await page.reload()
  const main = page.getByRole('main')
  await expect(main.getByRole('region', { name: '项目列表' }).getByRole('article')).toHaveCount(titles.length)
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    for (const view of ['列表视图', '封面视图']) {
      await main.getByRole('button', { name: view }).click()
      for (const title of titles) {
        const open = main.getByRole('button', { name: title, exact: true })
        await expect(open).toHaveCount(1)
        await expect(open).toBeVisible()
        expect(await open.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
        await expect(main.getByRole('button', { name: title + ' 的更多操作' })).toBeVisible()
      }
      await expect(main.getByRole('button', { name: '进入撰写' })).toHaveCount(titles.length)
      expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    }
  }
  await main.getByRole('button', { name: projectTitle + ' 的更多操作' }).click()
  await page.getByRole('menuitem', { name: '删除项目' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(projectTitle)
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('long-name-confirmation.png') })
  await page.keyboard.press('Escape')
  await main.getByRole('button', { name: projectTitle, exact: true }).click()
  await expect(page).toHaveURL(/\/prepare$/)
})

test('a single local manuscript can be checked and opened before AI sign-in', async ({ page }) => {
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  const plan = 'ObservationSchedule'.repeat(5)
  const file = '走访记录.tex'
  const id = await page.evaluate(async ({ plan, file }) => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name: '走访记录', scenario: 'intro_paper' })
    const state = await local.getGuestWritingState(project.id)
    await local.saveGuestWritingState(project.id, {
      brief: { ...state.brief, methods: plan }, requirements: state.requirements,
      phases: state.phases, current_phase: 'prepare', revision: state.revision,
    })
    for (const item of await local.listGuestLatexFiles(project.id)) {
      await local.deleteGuestLatexFile(project.id, item.file_path)
    }
    await local.createGuestLatexFile(project.id, file, '\\documentclass{article}\n\\begin{document}\n见图\\ref{fig:map}。\n\\end{document}')
    return project.id
  }, { plan, file })
  await page.goto(`/project/${id}/prepare`)
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 390 ? 844 : 640 })
    if (width < 1024) await page.getByRole('tab', { name: '研究蓝图' }).click()
    const method = page.getByText(plan, { exact: true })
    await expect(method).toBeVisible()
    expect(await method.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)).toBe(true)
  }
  await page.getByRole('button', { name: '检查完善', exact: true }).click()
  await expect(page.getByText('已核对 1 个文件')).toBeVisible()
  const locate = page.getByRole('link', { name: '定位到该行' }).first()
  const login = page.getByRole('link', { name: '去登录', exact: true })
  await expect(login).toBeVisible()
  await expect(locate).toBeInViewport({ ratio: 1 })
  expect((await locate.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect((await locate.boundingBox())!.y).toBeLessThan((await login.boundingBox())!.y)
  await page.getByRole('link', { name: '打开论文撰写' }).press('Tab')
  await expect(locate).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/writing\?/)
  const query = new URL(page.url()).searchParams
  expect(query.get('file')).toBe(file)
  expect(query.get('line')).toBe('3')
  await expect(page.locator('.monaco-editor').first()).toBeVisible()
  await page.getByRole('button', { name: '走访记录，切换阶段' }).click()
  await page.getByRole('dialog').getByRole('button', { name: '写作准备', exact: true }).click()
  await expect(page).toHaveURL(/\/prepare$/)
})

async function uploadDuplicateNotes(page: Page) {
  const previewRequests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (/^https?:$/.test(url.protocol) && (url.pathname.includes('/blob:') || url.pathname.includes('/api/v1/documents/'))) {
      previewRequests.push(url.pathname)
    }
  })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  const name = '观察日记-' + 'LongObservationSheet'.repeat(3) + '.txt'
  const id = await page.evaluate(async () => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const { router } = await import('/src/app/router.tsx')
    const project = await local.createGuestProject({ name: '资料列表' })
    await router.navigate({ to: '/project/$projectId/uploading', params: { projectId: project.id } })
    return project.id
  })
  await expect(page).toHaveURL(`/project/${id}/uploading`)
  const rows = page.locator('[data-preview-id]')
  for (const [index, note] of ['南门', '北门另一次'].entries()) {
    await page.getByRole('button', { name: index ? '上传' : '上传第一份资料', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '上传资料' })
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(note) })
    await dialog.getByRole('button', { name: '添加 1 个' }).click()
    await expect(dialog).toBeHidden()
    await expect(rows).toHaveCount(index + 1)
  }
  const notes = await page.evaluate(async id => {
    const local = await import('/src/services/guest-local-workspace.ts')
    return Promise.all((await local.listGuestDocuments(id)).map(async doc => ({
      id: doc.id, text: await (await local.getGuestDocumentBlob(doc.id)).text(),
    })))
  }, id)
  expect(notes.map(note => note.text).sort()).toEqual(['北门另一次', '南门'])
  const search = page.getByLabel('搜索资料', { exact: true })
  await search.fill('日记')
  await page.getByRole('button', { name: 'TXT', exact: true }).click()
  return { rows, notes, search, name, previewRequests }
}

for (const width of [1440, 390, 320]) {
  test(`duplicate uploads keep their identity, filter and focus when leaving preview at ${width}px`, async ({ page }) => {
    const { rows, notes, search, name, previewRequests } = await uploadDuplicateNotes(page)
    await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 390 ? 844 : 640 })
    await expect(rows.filter({ hasText: '同名文件' })).toHaveCount(2)
    for (const note of notes) {
      const row = page.locator(`[data-preview-id="${note.id}"]`)
      const title = row.getByText(name, { exact: true })
      expect(await title.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      await row.click()
      await expect(page.getByText(note.text, { exact: true })).toBeVisible()
      expect(previewRequests).toEqual([])
      await expect(page.getByText('暂无文件夹', { exact: true })).toHaveCount(0)
      const back = page.getByRole('button', { name: '关闭预览并返回列表' })
      expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await back.click()
      await expect(row).toBeFocused()
      await expect(row).toBeInViewport()
      await expect(search).toHaveValue('日记')
      await expect(page.getByRole('button', { name: 'TXT', exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    expect(previewRequests).toEqual([])
  })
}

test('duplicate uploads switch in place and keep folder selection available', async ({ page }) => {
  const { rows, notes, previewRequests } = await uploadDuplicateNotes(page)
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(rows.filter({ hasText: '同名文件' })).toHaveCount(2)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByRole('main').getByRole('button', { name: '上传', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '文件夹', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新建文件夹' })
  const close = create.getByRole('button', { name: '关闭', exact: true })
  await expect(close).toBeVisible()
  await expect.poll(async () => (await close.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  await create.getByLabel('文件夹名称').fill('现场记录')
  await create.getByRole('button', { name: '创建', exact: true }).click()
  const folder = page.getByRole('button', { name: '现场记录', exact: true })
  await expect(folder).toBeVisible()
  // 桌面预览保持打开时直接切换同名资料，逐份核对实际正文。
  for (const row of [rows.last(), rows.first()]) {
    const id = await row.getAttribute('data-preview-id')
    const note = notes.find(item => item.id === id)!
    await row.click()
    await expect(page.locator('pre')).toHaveText(note.text)
  }
  await expect(folder).toBeHidden()
  await page.getByRole('combobox', { name: '按文件夹筛选' }).click()
  await expect(page.getByRole('option', { name: '现场记录' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '关闭预览并返回列表' }).click()
  await expect(folder).toBeVisible()
  await expect(rows.first()).toBeFocused()
  expect(previewRequests).toEqual([])
})

test('trash actions and settings tabs remain reachable on a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/guest')
  await expect(page).toHaveURL(/\/app\/projects$/)
  await page.evaluate(async name => {
    const local = await import('/src/services/guest-local-workspace.ts')
    const project = await local.createGuestProject({ name })
    await local.deleteGuestProject(project.id)
  }, projectTitle)
  await page.goto('/app/trash')
  await expect(page.getByRole('heading', { name: projectTitle })).toBeVisible()
  for (const name of ['恢复', '彻底删除']) {
    const action = page.getByRole('button', { name, exact: true })
    await expect(action).toBeInViewport({ ratio: 1 })
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await page.getByRole('button', { name: '彻底删除' }).click()
  const purge = page.getByRole('dialog', { name: '永久删除' })
  await expect(purge).toContainText(projectTitle)
  expect(await purge.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(page.getByText('没有待恢复的项目')).toBeVisible()
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const tabs = page.getByRole('tab')
  await expect(tabs).toHaveCount(6)
  await tabs.first().click()
  await page.keyboard.press('End')
  await expect(tabs.last()).toBeFocused()
  await expect(tabs.last()).toBeInViewport({ ratio: 1 })
  expect(await tabs.last().evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).boxShadow !== 'none')).toBe(true)
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 640 })
    expect(await tabs.evaluateAll(items => items.every(item => {
      const r = item.getBoundingClientRect()
      return r.width >= 44 && r.height >= 44 && item.scrollWidth <= item.clientWidth + 1
    }))).toBe(true)
  }
})
