import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import zhCN from './locales/zh-CN.json'
import enUS from './locales/en-US.json'

// 版本历史对用户可见的术语门禁：i18n 值与新增组件里的中文都按同一份词表检查。
const FORBIDDEN_ZH = [
  '快照', '回滚', '版本树', '增量', '留存', '上限', '冲突', '接口', '字段', '数据库',
  '对象存储', 'S3', '缓存', '兜底', '降级', '防抖', '产物', '会话', '置信度', 'slug',
  '模型', '导师', '老师', '您',
]

const FORBIDDEN_EN = [
  /\bdiff\b/i,
  /\bsnapshot/i,
  /\brollback/i,
  /\bconflict/i,
  /\bdatabase/i,
  /\bcache\b/i,
]

const COMPONENT_FILES = [
  '../views/projects/version-history-panel.tsx',
  '../views/projects/version-diff-view.tsx',
]

function flattenStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(flattenStrings)
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).flatMap(flattenStrings)
  }
  return []
}

const zhVersions = (zhCN as Record<string, unknown>).versions as Record<string, string>
const enVersions = (enUS as Record<string, unknown>).versions as Record<string, string>

describe('version history copy', () => {
  it('keeps zh-CN and en-US key sets in sync', () => {
    expect(Object.keys(enVersions).sort()).toEqual(Object.keys(zhVersions).sort())
  })

  it('does not use internal terms in zh-CN values', () => {
    for (const [key, value] of Object.entries(zhVersions)) {
      for (const term of FORBIDDEN_ZH) {
        expect(value, `versions.${key} 含禁用词「${term}」`).not.toContain(term)
      }
    }
  })

  it('does not use internal terms in en-US values', () => {
    for (const [key, value] of Object.entries(enVersions)) {
      for (const pattern of FORBIDDEN_EN) {
        expect(value, `versions.${key} 命中 ${pattern}`).not.toMatch(pattern)
      }
    }
  })

  it('does not hardcode forbidden Chinese in the new components', () => {
    for (const relative of COMPONENT_FILES) {
      const source = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
      for (const term of FORBIDDEN_ZH) {
        expect(source, `${relative} 含禁用词「${term}」`).not.toContain(term)
      }
    }
  })

  it('covers the operations the panel renders', () => {
    expect(flattenStrings(zhVersions).length).toBeGreaterThan(40)
    expect(zhVersions.identical).toBe('这个版本和当前内容一样，没有改动。')
    expect(zhVersions.saveWarning).toBe('当前修改还没有保存成功')
    expect(zhVersions.deleteConfirm).toBe('删除')
  })
})
