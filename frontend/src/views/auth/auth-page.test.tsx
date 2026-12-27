import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loginWithPassword, sendEmailCode, setPassword, verifyEmailCode } from '@/services/auth-api'
import { FrontendApiError } from '@/services/errors'
import { initializeGuestWorkspace } from '@/services/guest-local-workspace'
import { AuthPage } from '@/views/auth/auth-page'
import { setSessionTokens, useSessionStore } from '@/store'

const navigateMock = vi.fn()
const searchState: { current: { redirect?: unknown } } = { current: {} }
const toastSuccessMock = vi.fn()
const toastWarningMock = vi.fn()

vi.mock('@/services/auth-api', () => ({
  loginWithPassword: vi.fn(),
  sendEmailCode: vi.fn(),
  verifyEmailCode: vi.fn(),
  setPassword: vi.fn(),
  getEmailDomains: vi.fn().mockResolvedValue([]),
  resendVerification: vi.fn(),
}))
vi.mock('@/services/guest-local-workspace', () => ({ initializeGuestWorkspace: vi.fn() }))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    warning: (...args: unknown[]) => toastWarningMock(...args),
    error: vi.fn(),
  },
}))

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')

  return {
    ...actual,
    useNavigate: () => navigateMock,
    useSearch: () => searchState.current,
    Link: ({ to, children, ...props }: { to: string; children: React.ReactNode; className?: string }) => (
      <a href={to} {...props}>{children}</a>
    ),
  }
})

function renderAuthPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthPage />
    </QueryClientProvider>,
  )
}

describe('AuthPage', () => {
  beforeEach(() => {
    navigateMock.mockReset()
    searchState.current = {}
    toastSuccessMock.mockReset()
    toastWarningMock.mockReset()
    vi.mocked(loginWithPassword).mockReset()
    vi.mocked(sendEmailCode).mockReset()
    vi.mocked(verifyEmailCode).mockReset()
    vi.mocked(setPassword).mockReset()
    vi.mocked(initializeGuestWorkspace).mockReset().mockResolvedValue(undefined)
    localStorage.removeItem('papersage_api_target')
    useSessionStore.setState({
      accessToken: '',
      refreshToken: '',
      restored: true,
    })
  })

  it('is a single-focus layout: default code login, no stacked tab groups', () => {
    renderAuthPage()

    expect(screen.getByRole('heading', { name: '登录 PaperSage' })).toBeVisible()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(screen.queryByText('账号登录')).not.toBeInTheDocument()
    expect(screen.queryByText('注册新账号')).not.toBeInTheDocument()
    expect(screen.getByLabelText('邮箱')).toHaveAttribute('autocomplete', 'email')
    expect(screen.getByLabelText('验证码')).toHaveAttribute('autocomplete', 'one-time-code')
    expect(screen.getByRole('button', { name: '获取验证码' })).toBeVisible()
    expect(screen.getByRole('button', { name: '登录或注册' })).toBeVisible()
  })

  it('keeps one brand mention in the card and no redundant session note or fake links', () => {
    renderAuthPage()

    expect(screen.getAllByText('PaperSage')).toHaveLength(1)
    expect(screen.queryByText(/登录状态保存在本机浏览器/)).not.toBeInTheDocument()
    expect(screen.queryByText(/服务条款|隐私政策/)).not.toBeInTheDocument()
  })

  it('switches to password login through a light text link only', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '使用密码登录' }))

    expect(screen.getByLabelText('邮箱或用户名')).toHaveAttribute('autocomplete', 'username')
    expect(screen.getByLabelText('密码')).toHaveAttribute('autocomplete', 'current-password')
    expect(screen.getByRole('button', { name: '登录' })).toBeVisible()
    expect(screen.getByRole('link', { name: '忘记密码？' })).toHaveAttribute('href', '/auth/forgot-password')
    expect(screen.queryByLabelText('验证码')).not.toBeInTheDocument()
  })

  it('keeps the typed email when switching login methods', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.click(screen.getByRole('button', { name: '使用密码登录' }))
    expect(screen.getByLabelText('邮箱或用户名')).toHaveValue('student@example.edu.cn')

    await user.click(screen.getByRole('button', { name: '使用邮箱验证码登录' }))
    expect(screen.getByLabelText('邮箱')).toHaveValue('student@example.edu.cn')
  })

  it('carries the typed email between login and register', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.click(screen.getByRole('button', { name: '用密码注册新账号' }))

    expect(screen.getByRole('heading', { name: '创建账号' })).toBeVisible()
    expect(screen.getByLabelText('邮箱')).toHaveValue('student@example.edu.cn')
    expect(screen.getByLabelText('设置密码')).toBeVisible()
    expect(screen.queryByLabelText('确认密码')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '已有账号？返回登录' }))
    expect(screen.getByRole('heading', { name: '登录 PaperSage' })).toBeVisible()
    expect(screen.getByLabelText('邮箱')).toHaveValue('student@example.edu.cn')
  })

  it('sends a code and starts the 60s countdown', async () => {
    const user = userEvent.setup()
    vi.mocked(sendEmailCode).mockResolvedValue({ message: '验证码已发送，请查收邮件。' })
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.click(screen.getByRole('button', { name: '获取验证码' }))

    await waitFor(() => expect(sendEmailCode).toHaveBeenCalledWith('student@example.edu.cn', expect.anything()))
    expect(await screen.findByRole('button', { name: /重新发送 \d+s/ })).toBeDisabled()
  })

  it('clears the stale email error after a successful send', async () => {
    const user = userEvent.setup()
    vi.mocked(sendEmailCode).mockResolvedValue({ message: '验证码已发送，请查收邮件。' })
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '获取验证码' }))
    expect(await screen.findByText('请输入邮箱')).toBeVisible()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.click(screen.getByRole('button', { name: '获取验证码' }))

    await waitFor(() => expect(sendEmailCode).toHaveBeenCalledWith('student@example.edu.cn', expect.anything()))
    await waitFor(() => expect(screen.queryByText('请输入邮箱')).not.toBeInTheDocument())
  })

  it('accepts only digits in the verification code field', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    const codeInput = screen.getByLabelText('验证码')
    await user.type(codeInput, '12ab56cd')

    expect(codeInput).toHaveValue('1256')
  })

  it('verifies the code, stores tokens and navigates to projects', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      isNewUser: false,
    })
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录或注册' }))

    await waitFor(() => {
      expect(verifyEmailCode).toHaveBeenCalledWith('student@example.edu.cn', '123456')
    })
    expect(useSessionStore.getState().accessToken).toBe('access-token')
    expect(useSessionStore.getState().refreshToken).toBe('refresh-token')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/app/projects' })
    expect(toastSuccessMock).toHaveBeenCalledWith('登录成功', expect.anything())
  })

  it('tells a first-time user the account was created', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      isNewUser: true,
    })
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'new@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录或注册' }))

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith(
      '账号已创建',
      expect.objectContaining({ description: expect.stringContaining('账号与安全') }),
    ))
  })

  it('shows wrong-code errors inside the form and stays on the page', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockRejectedValue(new Error('验证码错误或已过期，请重新获取。'))
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '000000')
    await user.click(screen.getByRole('button', { name: '登录或注册' }))

    expect(await screen.findByText('验证码错误或已过期，请重新获取。')).toBeVisible()
    expect(useSessionStore.getState().accessToken).toBe('')
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('never reports a broken network when the code service is down', async () => {
    const user = userEvent.setup()
    vi.mocked(sendEmailCode).mockRejectedValue(
      new FrontendApiError('Login code email could not be sent. Please try again shortly.', {
        kind: 'backend',
        status: 503,
      }),
    )
    renderAuthPage()

    await user.type(screen.getByLabelText('邮箱'), 'student@example.edu.cn')
    await user.click(screen.getByRole('button', { name: '获取验证码' }))

    expect(await screen.findByText('验证码服务暂时不可用，请改用密码登录或稍后重试。')).toBeVisible()
    expect(screen.queryByText(/网络/)).not.toBeInTheDocument()
  })

  it('registers with code + password and saves the password', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      isNewUser: true,
    })
    vi.mocked(setPassword).mockResolvedValue({ message: '密码已保存，之后可用密码登录。', hasPassword: true })
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '用密码注册新账号' }))
    await user.type(screen.getByLabelText('邮箱'), 'new@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.type(screen.getByLabelText('设置密码'), 'PaperSage123')
    await user.click(screen.getByRole('button', { name: '创建账号' }))

    await waitFor(() => expect(setPassword).toHaveBeenCalledWith({ newPassword: 'PaperSage123' }, expect.anything()))
    expect(toastSuccessMock).toHaveBeenCalledWith(
      '账号已创建',
      expect.objectContaining({ description: expect.stringContaining('邮箱和密码') }),
    )
    expect(navigateMock).toHaveBeenCalledWith({ to: '/app/projects' })
  })

  it('still logs in when the email already has a password', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      isNewUser: false,
    })
    vi.mocked(setPassword).mockRejectedValue(
      new FrontendApiError('Current password is incorrect', { kind: 'backend', status: 400 }),
    )
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '用密码注册新账号' }))
    await user.type(screen.getByLabelText('邮箱'), 'old@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '123456')
    await user.type(screen.getByLabelText('设置密码'), 'PaperSage123')
    await user.click(screen.getByRole('button', { name: '创建账号' }))

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith(
      '已登录',
      expect.objectContaining({ description: '该邮箱已有账号，密码保持不变。' }),
    ))
    expect(useSessionStore.getState().accessToken).toBe('access-token')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/app/projects' })
  })

  it('shows registration code failures in the register form', async () => {
    const user = userEvent.setup()
    vi.mocked(verifyEmailCode).mockRejectedValue(new Error('验证码错误或已过期，请重新获取。'))
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '用密码注册新账号' }))
    await user.type(screen.getByLabelText('邮箱'), 'new@example.edu.cn')
    await user.type(screen.getByLabelText('验证码'), '000000')
    await user.type(screen.getByLabelText('设置密码'), 'PaperSage123')
    await user.click(screen.getByRole('button', { name: '创建账号' }))

    expect(await screen.findByText('验证码错误或已过期，请重新获取。')).toBeVisible()
    expect(setPassword).not.toHaveBeenCalled()
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('stores tokens after a successful password login', async () => {
    const user = userEvent.setup()

    vi.mocked(loginWithPassword).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    })

    renderAuthPage()
    await user.click(screen.getByRole('button', { name: '使用密码登录' }))

    await user.type(screen.getByLabelText('邮箱或用户名'), 'alice')
    await user.type(screen.getByLabelText('密码'), 'Pass1234')
    await user.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => {
      expect(vi.mocked(loginWithPassword).mock.calls[0]?.[0]).toEqual({
        username: 'alice',
        password: 'Pass1234',
      })
    })

    expect(useSessionStore.getState().accessToken).toBe('access-token')
    expect(useSessionStore.getState().refreshToken).toBe('refresh-token')
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/app/projects',
    })
  })

  it('returns to the page that asked for login', async () => {
    const user = userEvent.setup()
    searchState.current = { redirect: '/project/p1/review' }
    vi.mocked(loginWithPassword).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    })

    renderAuthPage()
    await user.click(screen.getByRole('button', { name: '使用密码登录' }))
    await user.type(screen.getByLabelText('邮箱或用户名'), 'alice')
    await user.type(screen.getByLabelText('密码'), 'Pass1234')
    await user.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({ to: '/project/p1/review' }))
    expect(navigateMock).not.toHaveBeenCalledWith({ to: '/app/projects' })
  })

  it('ignores redirect targets outside the site', async () => {
    const user = userEvent.setup()
    searchState.current = { redirect: '//evil.example.com' }
    vi.mocked(loginWithPassword).mockResolvedValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    })

    renderAuthPage()
    await user.click(screen.getByRole('button', { name: '使用密码登录' }))
    await user.type(screen.getByLabelText('邮箱或用户名'), 'alice')
    await user.type(screen.getByLabelText('密码'), 'Pass1234')
    await user.click(screen.getByRole('button', { name: '登录' }))

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({ to: '/app/projects' }))
  })

  it('toggles password visibility with a labeled control', async () => {
    const user = userEvent.setup()
    renderAuthPage()

    await user.click(screen.getByRole('button', { name: '使用密码登录' }))
    await user.type(screen.getByLabelText('密码'), 'Pass1234')
    expect(screen.getByLabelText('密码')).toHaveAttribute('type', 'password')

    await user.click(screen.getByRole('button', { name: '显示密码' }))
    expect(screen.getByLabelText('密码')).toHaveAttribute('type', 'text')

    await user.click(screen.getByRole('button', { name: '隐藏密码' }))
    expect(screen.getByLabelText('密码')).toHaveAttribute('type', 'password')
  })

  it('redirects away from /auth when a session already exists', async () => {
    setSessionTokens({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    })

    renderAuthPage()

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({
        to: '/app/projects',
      })
    })
  })

  it('offers guest mode as a clearly labeled secondary action below the divider', async () => {
    renderAuthPage()

    expect(screen.getByText('或')).toBeVisible()
    const guestButton = screen.getByRole('button', { name: '以游客身份免注册体验' })
    expect(guestButton).toHaveTextContent('免注册体验')
    expect(screen.getByText(/项目仅保存在此设备/)).toBeInTheDocument()
    await userEvent.click(guestButton)

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({ to: '/app/projects' }))
    expect(initializeGuestWorkspace).toHaveBeenCalledOnce()
    expect(useSessionStore.getState()).toMatchObject({ isGuest: true, accessToken: '' })
  })

  it('shows the backend selector on the public auth page', () => {
    renderAuthPage()
    expect(screen.getByRole('button', { name: /切换服务器，当前：在线/ })).toBeVisible()
  })

  it('hides the SMTP-dependent paths when the local backend is selected', () => {
    localStorage.setItem('papersage_api_target', 'local')
    renderAuthPage()

    expect(screen.getByLabelText('邮箱或用户名')).toHaveAttribute('autocomplete', 'username')
    expect(screen.queryByLabelText('验证码')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '使用邮箱验证码登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '用密码注册新账号' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '登录' })).toBeVisible()
    expect(screen.getByRole('button', { name: '以游客身份免注册体验' })).toBeVisible()
  })
})
