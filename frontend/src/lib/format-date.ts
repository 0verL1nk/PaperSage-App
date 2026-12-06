/**
 * 全站统一的日期显示：日期 `2026/11/22`，日期时间 `2026/11/22 09:05`（本地时区、24 小时制）。
 * 不要直接调用 toLocaleString()：不传 locale 时跟随系统语言，同一页面会出现多种格式（HELE-24 M3）。
 */
type DateInput = string | number | Date

function toDate(value: DateInput): Date | null {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 解析失败返回空串，由调用方决定占位文案。 */
export function formatDate(value: DateInput): string {
  const date = toDate(value)
  if (!date) return ''
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
}

/** 解析失败返回空串，由调用方决定占位文案。 */
export function formatDateTime(value: DateInput): string {
  const date = toDate(value)
  if (!date) return ''
  return `${formatDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}