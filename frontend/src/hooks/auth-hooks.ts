import { useMutation } from '@tanstack/react-query'
import {
  loginWithPassword,
  sendEmailCode,
  setPassword,
  verifyEmailCode,
} from '@/services/auth-api'

export function useLoginMutation() {
  return useMutation({
    mutationFn: loginWithPassword,
  })
}

// 链接式注册（registerWithEmail）不再有 UI 入口：注册改走「邮箱验证码 +
// 设置密码」，后端 POST /auth/register 保留给历史未验证账号与 API 调用方。

export function useSendEmailCodeMutation() {
  return useMutation({
    mutationFn: sendEmailCode,
  })
}

export function useVerifyEmailCodeMutation() {
  return useMutation({
    mutationFn: ({ email, code }: { email: string; code: string }) =>
      verifyEmailCode(email, code),
  })
}

export function useSetPasswordMutation() {
  return useMutation({
    mutationFn: setPassword,
  })
}
