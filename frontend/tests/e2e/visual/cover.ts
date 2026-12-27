import type { Page } from '@playwright/test'

// Measure rendered controls, including clipping inside the scroll container.
// A document with overflow:hidden can have the correct width and still hide a button.
export async function coverIssues(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const issues: string[] = []
    const cover = document.querySelector<HTMLElement>('[data-project-cover]')!
    const main = cover.closest('main')!
    const box = cover.getBoundingClientRect()
    const title = cover.querySelector<HTMLElement>('h2 button')!
    const action = cover.querySelector<HTMLElement>('[data-slot=button]')!
    const heading = main.querySelector<HTMLElement>('h1')!
    if (Math.abs(box.x - heading.getBoundingClientRect().x) > 2) issues.push('alignment')
    if (main.scrollWidth > main.clientWidth + 1 || box.right > innerWidth) issues.push('overflow')
    if (title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1) issues.push('title')
    if (title.getBoundingClientRect().bottom > action.getBoundingClientRect().top) issues.push('overlap')
    for (const el of [title, action]) {
      const r = el.getBoundingClientRect()
      if (r.left < box.left || r.right > box.right || r.bottom > box.bottom ||
        !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) issues.push('covered')
    }
    if (innerWidth <= 390 && action.getBoundingClientRect().height < 44) issues.push('touch')
    const rail = document.querySelector('aside')
    if (innerWidth === 1440 && Math.abs((rail?.clientWidth ?? 0) - 236) > 2) issues.push('rail')
    if (innerWidth <= 390 && rail?.clientWidth) issues.push('mobile-rail')
    return issues
  })
}
