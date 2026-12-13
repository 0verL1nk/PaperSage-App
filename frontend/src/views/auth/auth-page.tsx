import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { CircleAlert, Eye, EyeOff, HardDrive } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'

import { useQuery } from '@tanstack/react-query'
import {
  useLoginMutation,
  useSendEmailCodeMutation,
  useSetPasswordMutation,
  useVerifyEmailCodeMutation,
} from '@/hooks/auth-hooks'
import { FrontendApiError } from '@/services'
import { getEmailDomains, resendVerification } from '@/services/auth-api'
import { initializeGuestWorkspace } from '@/services/guest-local-workspace'
import { ApiTargetToggle } from '@/components/shared/api-target-toggle'
import { BrandMark } from '@/components/shared/brand-mark'
import { isDesktop } from '@/lib/desktop'
import { DesktopAppMenu, WindowControls } from '@/components/desktop/desktop-titlebar'
import { getApiTarget } from '@/lib/env'
import { cn } from '@/lib/utils'
import {
  emailCodeLoginSchema,
  loginSchema,
  registerSchema,
  type EmailCodeLoginFormValues,
  type LoginFormValues,
  type RegisterFormValues,
} from '@/types/auth'
import { activateLocalGuestSession, setSessionTokens, useSessionStore } from '@/store'

type AuthMode = 'login' | 'register'
type LoginMethod = 'code' | 'password'

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message
  }
  return '操作失败，请稍后重试。'
}

function isRateLimited(error: unknown): boolean {
  return error instanceof FrontendApiError && (error.status === 429 || error.code === 429)
}

/** 邮件服务不可用（5xx）：不是「网络断开了」，要引导用户改走密码登录。 */
function isServiceUnavailable(error: unknown): boolean {
  if (!(error instanceof FrontendApiError)) return false
  return (error.status ?? error.code ?? 0) >= 500
}

/** 后端 403 "Please verify your email" → 登录被验证门槛拦截 */
function isVerifyRequired(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes('verify your email') ||
      error.message.includes('完成邮箱验证'))
  )
}

/** 重发验证邮件按钮：60s 实时倒计时（服务端冷却同窗口） */
function ResendButton({ email, className }: { email: string; className?: string }) {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const t = setInterval(() => setLeft((n) => n - 1), 1000)
    return () => clearInterval(t)
  }, [left])

  const send = () => {
    resendVerification(email)
      .then(() => {
        toast.success('已重新发送', { description: '若该邮箱已注册且未验证，验证邮件已重新发送。' })
        setLeft(60)
      })
      .catch(() => toast.error('发送失败，请稍后再试'))
  }

  return (
    <button
      type="button"
      disabled={left > 0}
      className={cn('text-primary hover:underline disabled:opacity-60 disabled:no-underline', className)}
      onClick={send}
    >
      {left > 0 ? `重新发送（${left}s）` : '没收到？重新发送'}
    </button>
  )
}

/** 注册页展示当前允许的邮箱域（公开端点；空 = 不限制时隐藏） */
function AllowedDomainsHint() {
  const { data } = useQuery({
    queryKey: ['auth-email-domains'],
    queryFn: getEmailDomains,
    staleTime: 5 * 60_000,
  })
  if (!data || data.length === 0) return null
  return (
    <p className="text-caption text-muted-foreground/80">
      目前支持：{data.join('、')}
    </p>
  )
}

/**
 * 表单控件共用样式：输入框统一 44px 高、8px 圆角（primitive 自带 rounded-lg），
 * 字段间距由容器统一给。
 * 高度写死 px：本仓 html 字号是 15px，h-11 只有 41.25px、够不到 44px 触控门槛。
 */
const fieldInputClass = 'h-[44px] px-3'
const fieldLabelClass = 'text-body-sm font-medium text-foreground/80'
/** 轻文字切换：绝不用大块分段控件表达模式切换。 */
const textSwitchClass = 'h-auto px-0 text-body-sm font-normal text-muted-foreground hover:text-foreground hover:underline'

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null
  return (
    <p id={id} className="text-caption font-medium text-destructive">
      {message}
    </p>
  )
}

function FormError({ message }: { message: string }) {
  if (!message) return null
  return (
    <Alert variant="destructive" className="rounded-lg bg-destructive/5 px-3 py-2.5">
      <CircleAlert aria-hidden />
      <AlertDescription className="text-body-sm font-medium leading-snug">{message}</AlertDescription>
    </Alert>
  )
}

function Field({
  label,
  htmlFor,
  hint,
  error,
  errorId,
  children,
}: {
  label: ReactNode
  htmlFor: string
  hint?: ReactNode
  error?: string
  errorId: string
  children: ReactNode
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={htmlFor} className={fieldLabelClass}>{label}</Label>
        {hint}
      </div>
      {children}
      <FieldError id={errorId} message={error} />
    </div>
  )
}

export function AuthPage() {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { redirect?: unknown }
  // 只接受站内路径，避免登录后被带去外部地址。
  const afterAuthPath = typeof search.redirect === 'string'
    && search.redirect.startsWith('/')
    && !search.redirect.startsWith('//')
    ? search.redirect
    : '/app/projects'
  const accessToken = useSessionStore((state) => state.accessToken)
  const loginMutation = useLoginMutation()
  const sendCodeMutation = useSendEmailCodeMutation()
  const verifyCodeMutation = useVerifyEmailCodeMutation()
  const setPasswordMutation = useSetPasswordMutation()
  // 本机/离线后端通常没配 SMTP，摆一个必然失败的验证码入口是坏体验。
  const codeLoginAvailable = getApiTarget() !== 'local'
  const [mode, setMode] = useState<AuthMode>('login')
  const [loginMethod, setLoginMethod] = useState<LoginMethod>(codeLoginAvailable ? 'code' : 'password')
  const [formError, setFormError] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [needsVerify, setNeedsVerify] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [guestStarting, setGuestStarting] = useState(false)
  const [guestError, setGuestError] = useState('')
  // 注册要先用验证码换到会话、再设置密码；期间不能让「已登录」跳转把页面
  // 提前卸载，否则设密请求会跟着表单一起被丢掉。
  const [savingPassword, setSavingPassword] = useState(false)

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setInterval(() => setCooldown((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(timer)
  }, [cooldown])

  const codeForm = useForm<EmailCodeLoginFormValues>({
    resolver: zodResolver(emailCodeLoginSchema),
    defaultValues: { email: '', code: '' },
  })

  useEffect(() => {
    if (accessToken && !savingPassword) {
      navigate({ to: afterAuthPath })
    }
  }, [accessToken, savingPassword, navigate, afterAuthPath])

  const loginForm = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '' },
  })

  const registerForm = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { email: '', code: '', password: '' },
  })

  const handleLoginSubmit = loginForm.handleSubmit(async (values) => {
    setFormError('')
    setNeedsVerify(false)
    try {
      const tokens = await loginMutation.mutateAsync(values)
      setSessionTokens(tokens)
      toast.success('登录成功', { description: '欢迎回来。' })
      await navigate({ to: afterAuthPath })
    } catch (error) {
      setFormError(getErrorMessage(error))
      setNeedsVerify(isVerifyRequired(error))
    }
  })

  const handleCodeSubmit = codeForm.handleSubmit(async (values) => {
    setFormError('')
    try {
      const result = await verifyCodeMutation.mutateAsync({
        email: values.email.trim(),
        code: values.code,
      })
      setSessionTokens({ accessToken: result.accessToken, refreshToken: result.refreshToken })
      toast.success(result.isNewUser ? '账号已创建' : '登录成功', {
        description: result.isNewUser
          ? '已为你创建 PaperSage 账号。可随时在「设置 → 账号与安全」中设置登录密码。'
          : '欢迎回来。',
      })
      await navigate({ to: afterAuthPath })
    } catch (error) {
      setFormError(getErrorMessage(error))
    }
  })

  /**
   * 注册 = 验证码核销建号 + 立即设置登录密码（复用 HELE-41 的两个端点，后端零改动）。
   * 密码没保存成功不拦登录：账号已由验证码核销建立，提示稍后在设置里补。
   */
  const handleRegisterSubmit = registerForm.handleSubmit(async (values) => {
    setFormError('')
    try {
      const result = await verifyCodeMutation.mutateAsync({
        email: values.email.trim(),
        code: values.code,
      })
      setSavingPassword(true)
      setSessionTokens({ accessToken: result.accessToken, refreshToken: result.refreshToken })
      try {
        await setPasswordMutation.mutateAsync({ newPassword: values.password })
        toast.success(result.isNewUser ? '账号已创建' : '登录成功', {
          description: '之后可以使用邮箱和密码登录。',
        })
      } catch (error) {
        // 400 = 该邮箱已有密码：保持不变，不覆盖别人的密码。
        if (error instanceof FrontendApiError && (error.status === 400 || error.code === 400)) {
          toast.success('已登录', { description: '该邮箱已有账号，密码保持不变。' })
        } else {
          toast.warning('已登录', { description: '密码未能保存，可稍后在「设置 → 账号与安全」中设置。' })
        }
      } finally {
        setSavingPassword(false)
      }
      await navigate({ to: afterAuthPath })
    } catch (error) {
      setFormError(getErrorMessage(error))
    }
  })

  const requestCode = async (
    rawEmail: string,
    setEmailError: (message: string) => void,
    clearEmailError: () => void,
  ) => {
    setFormError('')
    const parsed = emailCodeLoginSchema.shape.email.safeParse(rawEmail)
    if (!parsed.success) {
      setEmailError(parsed.error.issues[0]?.message ?? '邮箱格式不正确')
      return
    }
    try {
      await sendCodeMutation.mutateAsync(parsed.data)
      // 发送成功说明邮箱已合法，清掉上一次「请输入邮箱」的红字，避免误导。
      clearEmailError()
      toast.success('验证码已发送', { description: '请查收邮件，验证码 5 分钟内有效。' })
      setCooldown(60)
    } catch (error) {
      setFormError(
        isServiceUnavailable(error)
          ? '验证码服务暂时不可用，请改用密码登录或稍后重试。'
          : getErrorMessage(error),
      )
      // 服务端冷却同样是 60s；本地同步倒计时，避免用户反复点击。
      if (isRateLimited(error)) setCooldown(60)
    }
  }

  const handleSendLoginCode = () =>
    requestCode(
      codeForm.getValues('email'),
      (message) => codeForm.setError('email', { message }),
      () => codeForm.clearErrors('email'),
    )

  const handleSendRegisterCode = () =>
    requestCode(
      registerForm.getValues('email'),
      (message) => registerForm.setError('email', { message }),
      () => registerForm.clearErrors('email'),
    )

  /** 切换登录/注册：把刚输入的邮箱带过去，不清空用户输入。 */
  const switchMode = (next: AuthMode) => {
    if (next === mode) return
    setFormError('')
    setNeedsVerify(false)
    const email = mode === 'login'
      ? (loginMethod === 'code' ? codeForm.getValues('email') : loginForm.getValues('username'))
      : registerForm.getValues('email')
    if (next === 'register') {
      if (email.trim()) registerForm.setValue('email', email)
      registerForm.clearErrors()
    } else {
      if (email.trim()) {
        if (loginMethod === 'code') codeForm.setValue('email', email)
        else loginForm.setValue('username', email)
      }
      ;(loginMethod === 'code' ? codeForm : loginForm).clearErrors()
    }
    setMode(next)
  }

  /** 切换验证码/密码：同上，邮箱跟随当前输入。 */
  const switchLoginMethod = (method: LoginMethod) => {
    if (method === loginMethod) return
    const email = loginMethod === 'code' ? codeForm.getValues('email') : loginForm.getValues('username')
    if (email.trim()) {
      if (method === 'code') codeForm.setValue('email', email)
      else loginForm.setValue('username', email)
    }
    ;(method === 'code' ? codeForm : loginForm).clearErrors()
    setFormError('')
    setNeedsVerify(false)
    setLoginMethod(method)
  }

  const handleGuestStart = async () => {
    if (guestStarting) return
    setGuestError('')
    setGuestStarting(true)
    try {
      await initializeGuestWorkspace()
      activateLocalGuestSession()
      await navigate({ to: '/app/projects' })
    } catch (cause) {
      setGuestError(cause instanceof Error ? cause.message : '无法开启本机游客工作区，请检查浏览器存储设置后重试。')
    } finally {
      setGuestStarting(false)
    }
  }

  const register = mode === 'register'
  const title = register ? '创建账号' : '登录'
  const subtitle = register
    ? '邮箱验证并设置密码'
    : getApiTarget() === 'online'
      ? '同步文献、稿件与写作进度'
      : '稿件仅保存在本机'

  const sendDisabled = cooldown > 0 || sendCodeMutation.isPending
  const sendLabel = cooldown > 0 ? `重新发送 ${cooldown}s` : '获取验证码'

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden bg-background font-sans">
      {/* 银灰色系 Mesh 背景 (适配明暗主题) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <div data-testid="auth-background-orb" className="auth-aurora auth-mesh absolute -left-[22%] -top-[25%] h-[78%] w-[86%] rounded-full opacity-60 blur-[96px]" />
        <div className="auth-aurora-warm auth-mesh-reverse absolute -bottom-[20%] -right-[20%] h-[72%] w-[78%] rounded-full opacity-50 blur-[100px]" />
        <div className="auth-aurora-cool auth-mesh absolute right-[4%] top-[12%] h-[52%] w-[54%] rounded-full opacity-40 blur-[90px] [animation-delay:-11s]" />

        <div className="auth-grid absolute inset-0 opacity-70" />

        {/* 微弱噪点层提升质感 */}
        <div className="absolute inset-0 bg-noise opacity-[0.03] mix-blend-overlay dark:opacity-[0.05]" />
      </div>

      <div className="relative z-10 flex h-full min-h-0 w-full flex-col overflow-y-auto overscroll-contain">
        <div className="auth-page-content mx-auto my-auto w-full max-w-[400px] px-4 py-10 sm:px-0">
          {/* 品牌：轻量 lockup，宽度与卡片对齐 */}
          <div className="mb-6 flex items-center justify-center gap-2.5">
            <BrandMark className="size-9 rounded-[10px] shadow-sm" />
            <span className="text-h3 tracking-[-0.02em] text-foreground">PaperSage</span>
          </div>

          <Card className="gap-0 py-0 shadow-sm">
            <CardContent className="p-6 sm:p-8">
              <header className="space-y-2">
                <h1 className="text-h2 text-foreground">{title}</h1>
                <p className="text-body-sm text-muted-foreground">{subtitle}</p>
              </header>

              {register ? (
                <form noValidate onSubmit={handleRegisterSubmit} className="mt-6 space-y-4">
                  <FormError message={formError} />
                  <Field
                    label="邮箱"
                    htmlFor="register-email"
                    error={registerForm.formState.errors.email?.message}
                    errorId="register-email-error"
                  >
                    <Input
                      id="register-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={Boolean(registerForm.formState.errors.email)}
                      aria-describedby={registerForm.formState.errors.email ? 'register-email-error' : undefined}
                      {...registerForm.register('email')}
                      placeholder="例如：xiaoming@school.edu.cn"
                      className={fieldInputClass}
                    />
                    <AllowedDomainsHint />
                  </Field>

                  <Field
                    label="验证码"
                    htmlFor="register-code"
                    error={registerForm.formState.errors.code?.message}
                    errorId="register-code-error"
                  >
                    <div className="flex gap-2">
                      <Input
                        id="register-code"
                        inputMode="numeric"
                        maxLength={6}
                        autoComplete="one-time-code"
                        aria-invalid={Boolean(registerForm.formState.errors.code)}
                        aria-describedby={registerForm.formState.errors.code ? 'register-code-error' : undefined}
                        {...registerForm.register('code', {
                          onChange: (event: ChangeEvent<HTMLInputElement>) => {
                            event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6)
                          },
                        })}
                        placeholder="6 位数字"
                        className={cn(fieldInputClass, 'min-w-0 flex-1')}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleSendRegisterCode}
                        disabled={sendDisabled}
                        loading={sendCodeMutation.isPending}
                        className="h-[44px] w-[104px] shrink-0 px-2.5"
                      >
                        {sendLabel}
                      </Button>
                    </div>
                  </Field>

                  <Field
                    label="设置密码"
                    htmlFor="register-password"
                    error={registerForm.formState.errors.password?.message}
                    errorId="register-password-error"
                  >
                    <PasswordInput
                      id="register-password"
                      autoComplete="new-password"
                      placeholder="至少 8 位"
                      show={showPassword}
                      onToggle={() => setShowPassword((v) => !v)}
                      invalid={Boolean(registerForm.formState.errors.password)}
                      describedBy={registerForm.formState.errors.password ? 'register-password-error' : undefined}
                      registration={registerForm.register('password')}
                    />
                  </Field>

                  <Button
                    type="submit"
                    loading={verifyCodeMutation.isPending || setPasswordMutation.isPending}
                    className="h-[44px] w-full"
                  >
                    创建账号
                  </Button>

                  <p className="text-center">
                    <Button
                      type="button"
                      variant="link"
                      onClick={() => switchMode('login')}
                      className={textSwitchClass}
                    >
                      已有账号？返回登录
                    </Button>
                  </p>
                </form>
              ) : (
                <>
                  {loginMethod === 'password' ? (
                    <form noValidate onSubmit={handleLoginSubmit} className="mt-6 space-y-4">
                      <FormError message={formError} />
                      <Field
                        label="邮箱或用户名"
                        htmlFor="login-username"
                        error={loginForm.formState.errors.username?.message}
                        errorId="login-username-error"
                      >
                        <Input
                          id="login-username"
                          autoComplete="username"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-invalid={Boolean(loginForm.formState.errors.username)}
                          aria-describedby={loginForm.formState.errors.username ? 'login-username-error' : undefined}
                          {...loginForm.register('username')}
                          placeholder="请输入账号或邮箱"
                          className={fieldInputClass}
                        />
                      </Field>

                      <Field
                        label="密码"
                        htmlFor="login-password"
                        error={loginForm.formState.errors.password?.message}
                        errorId="login-password-error"
                        hint={
                          <Link
                            to="/auth/forgot-password"
                            className="text-caption font-medium text-muted-foreground transition-colors hover:text-foreground hover:underline"
                          >
                            忘记密码？
                          </Link>
                        }
                      >
                        <PasswordInput
                          id="login-password"
                          autoComplete="current-password"
                          placeholder="请输入密码"
                          show={showPassword}
                          onToggle={() => setShowPassword((v) => !v)}
                          invalid={Boolean(loginForm.formState.errors.password)}
                          describedBy={loginForm.formState.errors.password ? 'login-password-error' : undefined}
                          registration={loginForm.register('password')}
                        />
                      </Field>

                      <Button
                        type="submit"
                        loading={loginMutation.isPending}
                        className="h-[44px] w-full"
                      >
                        登录
                      </Button>

                      {needsVerify && loginForm.getValues('username') && (
                        <p className="text-caption text-muted-foreground">
                          该邮箱还没有完成验证，
                          <ResendButton email={loginForm.getValues('username')} className="ml-1 font-medium" />
                        </p>
                      )}

                      {codeLoginAvailable && (
                        <p className="text-center">
                          <Button
                            type="button"
                            variant="link"
                            onClick={() => switchLoginMethod('code')}
                            className={textSwitchClass}
                          >
                            使用邮箱验证码登录
                          </Button>
                        </p>
                      )}
                    </form>
                  ) : (
                    <form noValidate onSubmit={handleCodeSubmit} className="mt-6 space-y-4">
                      <FormError message={formError} />
                      <Field
                        label="邮箱"
                        htmlFor="login-email"
                        error={codeForm.formState.errors.email?.message}
                        errorId="login-email-error"
                      >
                        <Input
                          id="login-email"
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-invalid={Boolean(codeForm.formState.errors.email)}
                          aria-describedby={codeForm.formState.errors.email ? 'login-email-error' : undefined}
                          {...codeForm.register('email')}
                          placeholder="例如：xiaoming@school.edu.cn"
                          className={fieldInputClass}
                        />
                      </Field>

                      <Field
                        label="验证码"
                        htmlFor="login-code"
                        error={codeForm.formState.errors.code?.message}
                        errorId="login-code-error"
                      >
                        <div className="flex gap-2">
                          <Input
                            id="login-code"
                            inputMode="numeric"
                            maxLength={6}
                            autoComplete="one-time-code"
                            aria-invalid={Boolean(codeForm.formState.errors.code)}
                            aria-describedby={codeForm.formState.errors.code ? 'login-code-error' : 'login-code-hint'}
                            {...codeForm.register('code', {
                              onChange: (event: ChangeEvent<HTMLInputElement>) => {
                                event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6)
                              },
                            })}
                            placeholder="6 位数字"
                            className={cn(fieldInputClass, 'min-w-0 flex-1')}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            onClick={handleSendLoginCode}
                            disabled={sendDisabled}
                            loading={sendCodeMutation.isPending}
                            className="h-[44px] w-[104px] shrink-0 px-2.5"
                          >
                            {sendLabel}
                          </Button>
                        </div>
                        <p id="login-code-hint" className="text-caption text-muted-foreground">
                          未注册邮箱验证后自动建号
                        </p>
                      </Field>

                      <Button
                        type="submit"
                        loading={verifyCodeMutation.isPending}
                        className="h-[44px] w-full"
                      >
                        登录或注册
                      </Button>

                      {codeLoginAvailable && (
                        <p className="text-center">
                          <Button
                            type="button"
                            variant="link"
                            onClick={() => switchLoginMethod('password')}
                            className={textSwitchClass}
                          >
                            使用密码登录
                          </Button>
                        </p>
                      )}
                    </form>
                  )}

                  <div className="relative my-6" aria-hidden="true">
                    <Separator />
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="bg-card px-2.5 text-caption text-muted-foreground">或</span>
                    </span>
                  </div>

                  {guestError && (
                    <Alert variant="destructive" className="mb-3 rounded-lg px-3 py-2">
                      <CircleAlert aria-hidden />
                      <AlertDescription className="text-body-sm">{guestError}</AlertDescription>
                    </Alert>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleGuestStart}
                    disabled={guestStarting}
                    loading={guestStarting}
                    aria-label="以游客身份免注册体验"
                    className="h-[44px] w-full gap-2"
                  >
                    <HardDrive aria-hidden />
                    免注册体验
                  </Button>
                  <p className="mt-2 text-center text-caption text-muted-foreground">
                    项目仅保存在此设备，可稍后导入账号
                  </p>
                </>
              )}

              {!register && codeLoginAvailable && (
                <div className="mt-6 border-t border-border/60 pt-4 text-center">
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => switchMode('register')}
                    className={textSwitchClass}
                  >
                    用密码注册新账号
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {!isDesktop() && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
              <ApiTargetToggle prominent />
            </div>
          )}
        </div>
      </div>

      {isDesktop() && (
        <>
          <div className="desktop-drag absolute inset-x-0 top-0 z-30 h-9" aria-hidden="true" />
          <DesktopAppMenu className="absolute left-3 top-2.5 z-40" />
          <WindowControls className="absolute right-0 top-0 z-40 h-9" />
        </>
      )}
    </div>
  )
}

/** 密码输入框：统一 44px 高，右侧显隐切换（aria-pressed + 中文 aria-label）。 */
function PasswordInput({
  id,
  autoComplete,
  placeholder,
  show,
  onToggle,
  invalid,
  describedBy,
  registration,
}: {
  id: string
  autoComplete: string
  placeholder: string
  show: boolean
  onToggle: () => void
  invalid: boolean
  describedBy?: string
  registration: ReturnType<ReturnType<typeof useForm<{ password: string }>>['register']>
}) {
  return (
    <div className="relative">
      <Input
        id={id}
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        {...registration}
        placeholder={placeholder}
        className={cn(fieldInputClass, 'pr-11')}
      />
      <button
        type="button"
        onClick={onToggle}
        aria-label={show ? '隐藏密码' : '显示密码'}
        aria-pressed={show}
        className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {show ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
      </button>
    </div>
  )
}
