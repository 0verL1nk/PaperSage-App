import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it } from 'vitest'

import {
  createBackendEnvelopeError,
  friendlyErrorMessage,
  NETWORK_ERROR_MESSAGE,
  normalizeApiError,
  translateBackendInfo,
} from './errors'

function httpError(status: number, data: unknown) {
  const config = {} as InternalAxiosRequestConfig
  return new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, {}, {
    config, data, headers: {}, status, statusText: '',
  })
}

describe('translateBackendInfo', () => {
  it.each([
    ['Project not found', '项目不存在或已被删除'],
    ['Source version not found', '这份资料的版本不存在或已被删除'],
    ['Revision not found', '这个版本不存在，请刷新后重试'],
    ['Artifact not found', '这条整理记录不存在或已被删除'],
    ['Norm pack not found', '规范包不存在或已被删除'],
    ['Norm entry not found', '规范条目不存在或已被删除'],
    ['Adopted norm not found', '该规范尚未被采用或已移除'],
    ['Resource not found', '请求的内容不存在或已被删除'],
    ['Username already exists', '该账号已被注册，请换一个账号名'],
    // 浏览器编译结果上传失败（latex/compile.go 的 503 info）：E2E 断言的就是这条中文
    ['Unable to save the browser PDF to object storage; retry the upload', '编译结果保存失败，请重试'],
  ] as const)('translates %s', (raw, zh) => {
    expect(translateBackendInfo(raw)).toBe(zh)
  })

  it('passes through Chinese messages unchanged', () => {
    expect(translateBackendInfo('请求参数验证失败，请检查输入')).toBe('请求参数验证失败，请检查输入')
  })

  // 机器串/英文栈信息一律不外泄：任意未登记的字符串都必须换成中文兜底。
  it.each([
    'field validation failed',
    'plan_stale',
    'expected_revision_conflict',
    'dangling_anchor',
    'upstream_unavailable',
    'internal_error',
    'reference_in_use',
    'cite_key_conflict',
    "KeyError: 'items'",
    'sql: no rows in result set',
    'ECONNREFUSED 127.0.0.1:5432',
  ])('never renders unmapped machine string %s', (raw) => {
    const zh = translateBackendInfo(raw)
    expect(zh).toBe('操作失败，请稍后重试。')
    expect(zh).toMatch(/[一-鿿]/)
  })
})

describe('normalizeApiError', () => {
  it('uses a Chinese message for transport failures', () => {
    const config = {} as InternalAxiosRequestConfig
    const error = new AxiosError('Network Error', 'ERR_NETWORK', config, {})
    expect(normalizeApiError(error)).toMatchObject({ kind: 'network', message: NETWORK_ERROR_MESSAGE })
  })

  it('translates backend envelope info', () => {
    expect(normalizeApiError(httpError(404, { code: 404, info: 'Source version not found' }))).toMatchObject({
      kind: 'http', status: 404, message: '这份资料的版本不存在或已被删除',
    })
  })

  it('translates FastAPI-style route-level detail', () => {
    expect(normalizeApiError(httpError(404, { detail: 'Not Found' }))).toMatchObject({
      message: '请求的内容不存在，请刷新页面后重试',
    })
  })

  it('falls back to a Chinese status message when the body has no info', () => {
    expect(normalizeApiError(httpError(500, {}))).toMatchObject({
      message: '服务开小差了，请稍后重试。',
    })
    expect(normalizeApiError(httpError(429, undefined))).toMatchObject({
      message: '操作过于频繁，请稍后再试。',
    })
  })
})

describe('createBackendEnvelopeError', () => {
  it('never falls back to English', () => {
    expect(createBackendEnvelopeError({ code: 500 }).message).toBe('请求失败，请稍后重试。')
  })
})

describe('friendlyErrorMessage', () => {
  it('turns English transport messages into actionable Chinese', () => {
    expect(friendlyErrorMessage(new Error('Network request failed.'))).toBe('网络连接失败，请检查网络后重试。')
  })

  it('uses a Chinese fallback for unmapped English errors', () => {
    expect(friendlyErrorMessage(new Error('Something exploded'))).toBe('操作失败，请稍后重试。')
  })
})
