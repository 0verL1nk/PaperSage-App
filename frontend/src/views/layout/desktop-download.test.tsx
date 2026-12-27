import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import '@/i18n'
import { DesktopDownload } from './desktop-download'

const native = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/lib/desktop', () => ({ isDesktop: native }))

it('keeps the native updater as the only desktop distribution path in the desktop shell', () => {
  native.mockReturnValue(true)
  const view = render(<><DesktopDownload /><DesktopDownload compact /></>)
  expect(view.container).toBeEmptyDOMElement()
  native.mockReturnValue(false)
})

it.each([true, false])('requires an explicit Windows choice and restores focus, compact=%s', async compact => {
  const user = userEvent.setup()
  render(<DesktopDownload compact={compact} />)
  expect(screen.queryByRole('link')).toBeNull()
  const trigger = screen.getByRole('button', { name: '下载桌面版' })
  await user.tab()
  expect(trigger).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('heading')).toHaveFocus()
  await user.tab()
  const install = screen.getByRole('link', {name:'下载 Windows 版（64 位）'})
  expect(install).toHaveFocus()
  expect(install).toHaveAttribute('href', 'https://github.com/0verL1nk/PaperSage-App/releases/latest/download/papersage-windows-amd64-installer.exe')
  const release = screen.getByRole('link', {name:'查看发布页'})
  expect(release).toHaveAttribute('href', 'https://github.com/0verL1nk/PaperSage-App/releases/latest')
  for (const link of [install, release]) {
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer')
  }
  await user.keyboard('{Escape}')
  await waitFor(() => expect(trigger).toHaveFocus())
})
