import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import config from '../eslint.config.js'
import { findBannedCopy } from './banned-copy.mjs'

const linter = new Linter()

/** 用真实 flat config 验证，确保 files/ignores 边界和规则一起生效。 */
function copyErrors(code, filename) {
  return linter
    .verify(code, config, { filename })
    .filter((message) => message.ruleId === 'local/no-banned-copy')
}

describe('local/no-banned-copy', () => {
  it('拦截页面里的用户可见文案与属性值', () => {
    expect(copyErrors('export function A() { return <p>继续这个会话</p> }', 'src/views/demo.tsx')).toHaveLength(1)
    expect(copyErrors('export const A = () => <input placeholder="请输入会话名称" />', 'src/components/demo.tsx')).toHaveLength(1)
  })

  it('拦截 errors.ts 里的字符串与模板字面量', () => {
    expect(copyErrors('export const a = "服务暂时降级"', 'src/services/errors.ts')).toHaveLength(1)
    expect(copyErrors('export const b = `标识 slug 自动生成`', 'src/services/errors.ts')).toHaveLength(1)
  })

  it('不误杀注释、正则字面量与合法文案', () => {
    const code = [
      '// 会话列表：注释不是用户文案',
      'const serverMessage = /不支持的产物类型/',
      'export const reviewHint = "依据较弱，请重点核对"',
      'export const mentorHint = "结合导师意见与原始文献人工确认"',
      'export const english = "A sluggishly rendered page"',
    ].join('\n')
    expect(copyErrors(code, 'src/views/demo.ts')).toHaveLength(0)
  })

  it('不扫描测试文件与 components/ui 原语', () => {
    expect(copyErrors('export const a = "会话"', 'src/views/demo.test.tsx')).toHaveLength(0)
    expect(copyErrors('export const a = "会话"', 'src/components/ui/demo.tsx')).toHaveLength(0)
  })

  it('文案规则没有按文件新增的豁免', () => {
    const blocks = config.filter((block) => block.rules?.['local/no-banned-copy'])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].ignores).toEqual(['src/components/ui/**', 'src/**/*.test.{ts,tsx}'])
  })
})

describe('findBannedCopy', () => {
  it('中文词按子串匹配，ASCII 词按整词匹配', () => {
    expect(findBannedCopy('本地确定性检查').map((hit) => hit.term)).toEqual(['确定性'])
    expect(findBannedCopy('slug 自动生成').map((hit) => hit.term)).toEqual(['slug'])
    expect(findBannedCopy('a sluggishly rendered page')).toHaveLength(0)
    expect(findBannedCopy('Slug 自动生成').map((hit) => hit.term)).toEqual(['slug'])
  })
})
