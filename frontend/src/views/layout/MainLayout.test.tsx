import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

import '@/i18n'
import { MainLayout } from './MainLayout'
import { useSessionStore } from '@/store'
import { useSettingsStore } from '@/store/settings-store'
import { getSettings, type AllSettings } from '@/services/settings-api'

vi.mock('@/services/settings-api', () => ({ getSettings: vi.fn() }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: { children: ReactNode; to: string; [key: string]: unknown }) => <a href={to} {...props}>{children}</a>,
  useLocation: () => ({ pathname: '/app/projects' }),
  useNavigate: () => vi.fn(),
}))
vi.mock('@wailsio/runtime', () => ({ Events: { On: () => () => {} } }))
vi.mock('@/lib/desktop', () => ({ isDesktop: () => false }))
const account = vi.hoisted(() => ({
  data: null as { isSuperuser: boolean } | null, isLoading: false, isError: false, refetch: vi.fn(),
}))
vi.mock('@/hooks/use-me', () => ({ useMe: () => account }))
vi.mock('@/services/projects-api', () => ({ useProjects: () => ({ data: [] }), useGroups: () => ({ data: [] }) }))
vi.mock('@/services/auth-api', () => ({ logout: vi.fn() }))
vi.mock('@/components/desktop/desktop-titlebar', () => ({ DesktopAppMenu: () => null, WindowControls: () => null }))
vi.mock('@/components/domain/CreateProjectDialog', () => ({ CreateProjectDialog: () => null }))

function renderLayout() {
  return render(<MainLayout><div>页面内容</div></MainLayout>)
}

describe('MainLayout 顶栏', () => {
  beforeEach(() => {
    Object.assign(account, { data: null, isLoading: false, isError: false })
    useSessionStore.setState({ accessToken: '', refreshToken: '', isGuest: true, guestImportPending: false, tokenType: 'Bearer', restored: true })
  })

  it('游客只保留一个「游客模式 · 登录同步」入口，不再并排出现头像菜单的「本机游客」', () => {
    renderLayout()

    const entry = screen.getByRole('link', { name: '游客模式，登录后同步到云端' })
    expect(entry).toHaveAttribute('href', '/auth')
    expect(entry).toHaveTextContent('游客模式 · 登录同步')
    // 旧实现里头像菜单会再渲染一个「客 / 本机游客」，两个入口都指向登录，用户不知道点哪个。
    expect(screen.queryByRole('button', { name: /用户菜单/ })).not.toBeInTheDocument()
    expect(screen.queryByText('本机游客')).not.toBeInTheDocument()
  })

  it('登录页与应用壳用同一枚品牌图标，不再画纯黑「S」方块', () => {
    renderLayout()

    const logo = document.querySelector('img[src="/app-icon.png"]')
    expect(logo).not.toBeNull()
  })

  it('「新建项目」图标按钮有可读名称与 44px 触控目标（桌面侧栏与手机抽屉一致）', async () => {
    const user = userEvent.setup()
    renderLayout()

    const desktopEntry = screen.getByRole('button', { name: '新建项目' })
    expect(desktopEntry).toHaveClass('min-h-[44px]', 'min-w-[44px]')

    await user.click(screen.getByRole('button', { name: '导航菜单' }))
    const drawerEntry = within(await screen.findByRole('dialog')).getByRole('button', { name: '新建项目' })
    expect(drawerEntry).toHaveClass('min-h-[44px]', 'min-w-[44px]')
  })

  it('只让已确认的管理员从桌面和抽屉进入后台', async () => {
    const user = userEvent.setup()
    account.data = { isSuperuser: true }
    const view = renderLayout()
    const admin = () => screen.queryByRole('link', { name: 'Admin' })
    expect(admin()).toBeNull()
    view.unmount()
    useSessionStore.setState({ isGuest: false })
    account.isLoading = true
    const session = renderLayout()
    expect(admin()).toBeNull()
    account.isLoading = false
    account.isError = true
    session.rerender(<MainLayout><div>页面内容</div></MainLayout>)
    expect(admin()).toBeNull()
    account.isError = false
    session.rerender(<MainLayout><div>页面内容</div></MainLayout>)
    expect(admin()).toHaveAttribute('href', '/app/admin')
    await user.click(screen.getByRole('button', { name: '导航菜单' }))
    expect(within(await screen.findByRole('dialog')).getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/app/admin')
    account.data = { isSuperuser: false }
    session.rerender(<MainLayout><div>页面内容</div></MainLayout>)
    expect(screen.queryByRole('link', { name: 'Admin', hidden: true })).toBeNull()
  })

  it('登录用户仍然有账号菜单', () => {
    useSessionStore.setState({ accessToken: 'token', refreshToken: 'refresh', isGuest: false, guestImportPending: false, tokenType: 'Bearer', restored: true })
    renderLayout()

    expect(screen.getByRole('button', { name: /用户菜单/ })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '游客模式，登录后同步到云端' })).not.toBeInTheDocument()
  })
})

describe('桌面侧栏偏好', () => {
  it('设置较晚返回时，保留本次收放与键盘焦点，下次进入按已存偏好打开', async () => {
    const user = userEvent.setup()
    useSessionStore.setState({ isGuest: false })
    useSettingsStore.getState().clear()
    let resolve!: (settings: AllSettings) => void
    const pending = new Promise<AllSettings>(done => { resolve = done })
    vi.mocked(getSettings).mockReturnValueOnce(pending)
    const layout = renderLayout()
    const expand = () => screen.getByRole('button', { name: '展开侧栏' })
    const collapse = () => screen.getByRole('button', { name: '收起侧栏' })
    await user.click(collapse())
    expect(expand()).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(collapse()).toHaveFocus()

    await act(async () => {
      resolve({
        ui: { theme: 'system', language: 'zh-CN', sidebar_collapsed: true },
        editor: { font_size: 14, tab_size: 2, auto_save: true, auto_save_interval: 30, word_wrap: true },
        agent: {
          providers: [], active_provider_id: '', temperature: 0.7, writing_style: 'academic', memory_enabled: true,
        },
      })
    })
    expect(useSettingsStore.getState().settings?.ui.sidebar_collapsed).toBe(true)
    expect(collapse()).toHaveFocus()
    layout.unmount()
    renderLayout()
    expect(expand()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  })
})
