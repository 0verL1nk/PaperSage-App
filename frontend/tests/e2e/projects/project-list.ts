import type { Page } from '@playwright/test'

// The single-project cover owns the action menu. With multiple projects only
// the list row owns it, even when that project also appears on the cover.
export function projectEntry(page: Page, name: string) {
  return page.getByRole('main').getByRole('article')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .filter({ has: page.getByRole('button', { name: name + ' 的更多操作', exact: true }) })
}
