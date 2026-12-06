import { describe, expect, it } from 'vitest'

import { formatDate, formatDateTime } from './format-date'

describe('formatDate / formatDateTime', () => {
  it('统一为 YYYY/MM/DD 与 YYYY/MM/DD HH:mm，不随系统 locale 变化', () => {
    const value = new Date(2026, 10, 22, 9, 5)
    expect(formatDate(value)).toBe('2026/11/22')
    expect(formatDateTime(value)).toBe('2026/11/22 09:05')
  })

  it('接受 ISO 字符串与时间戳（本地时区）', () => {
    const date = new Date(2026, 0, 3, 14, 30)
    expect(formatDateTime(date.toISOString())).toBe('2026/01/03 14:30')
    expect(formatDateTime(date.getTime())).toBe('2026/01/03 14:30')
  })

  it('无效输入返回空串，由调用方给占位文案', () => {
    expect(formatDate('not-a-date')).toBe('')
    expect(formatDateTime('not-a-date')).toBe('')
  })
})