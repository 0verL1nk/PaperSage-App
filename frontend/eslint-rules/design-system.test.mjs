import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import config from '../eslint.config.js'

const linter = new Linter()
const RULES = ['local/no-raw-palette-color', 'local/no-native-form-control']
const ALLOWED_IGNORES = [
  'src/components/ui/**',
  'src/**/*.test.{ts,tsx}',
  'src/views/projects/file-tree-icons.tsx',
]

/** 用真实 flat config 验证，确保 files/ignores 边界和规则一起生效。 */
function ruleErrors(code, filename, ruleId) {
  return linter.verify(code, config, { filename }).filter((message) => message.ruleId === ruleId)
}

describe('local/no-raw-palette-color', () => {
  it('拦截页面与业务组件里的调色板颜色（含 dark: 变体与模板字面量）', () => {
    expect(ruleErrors('export const a = <p className="bg-amber-500/10" />', 'src/views/demo.tsx', RULES[0])).toHaveLength(1)
    expect(ruleErrors('export const b = <p className="text-emerald-700 dark:text-emerald-400" />', 'src/components/domain/demo.tsx', RULES[0])).toHaveLength(1)
    expect(ruleErrors('export const c = `border-sky-500/25 text-xs`', 'src/views/demo.tsx', RULES[0])).toHaveLength(1)
    expect(ruleErrors("export const d = 'text-green-600'", 'src/views/demo.tsx', RULES[0])).toHaveLength(1)
  })

  it('放行语义 token 与非颜色类名', () => {
    const code = [
      'export const a = <p className="text-success bg-warning/10 border-info/20" />',
      'export const b = <p className="text-warning-strong text-destructive border-border/60 bg-background" />',
      'export const c = "text-muted-foreground rounded-lg"',
    ].join('\n')
    expect(ruleErrors(code, 'src/views/demo.tsx', RULES[0])).toHaveLength(0)
  })

  it('只豁免文档化的文件类型色板与 ui 原语、测试文件', () => {
    const code = 'export const a = <p className="text-amber-500" />'
    expect(ruleErrors(code, 'src/views/projects/file-tree-icons.tsx', RULES[0])).toHaveLength(0)
    expect(ruleErrors(code, 'src/views/projects/__tests__/file-tree-icons.test.tsx', RULES[0])).toHaveLength(0)
    expect(ruleErrors(code, 'src/components/ui/demo.tsx', RULES[0])).toHaveLength(0)
    expect(ruleErrors(code, 'src/views/demo.test.tsx', RULES[0])).toHaveLength(0)
  })

  it('config 里只有一处声明，豁免名单固定', () => {
    const blocks = config.filter((block) => block.rules?.[RULES[0]])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].ignores).toEqual(ALLOWED_IGNORES)
  })
})

describe('local/no-native-form-control', () => {
  it('拦截手写 select / textarea / checkbox / radio / file', () => {
    expect(ruleErrors('export const a = <select aria-label="x" />', 'src/views/demo.tsx', RULES[1])).toHaveLength(1)
    expect(ruleErrors('export const b = <textarea />', 'src/components/domain/demo.tsx', RULES[1])).toHaveLength(1)
    expect(ruleErrors('export const c = <input type="checkbox" />', 'src/views/demo.tsx', RULES[1])).toHaveLength(1)
    expect(ruleErrors('export const d = <input type="radio" />', 'src/views/demo.tsx', RULES[1])).toHaveLength(1)
    expect(ruleErrors('export const e = <input type="file" />', 'src/views/demo.tsx', RULES[1])).toHaveLength(1)
    expect(ruleErrors("export const f = <input type={'file'} />", 'src/views/demo.tsx', RULES[1])).toHaveLength(1)
  })

  it('放行文本输入、无 type 输入与 ui 原语', () => {
    const code = [
      'export const a = <input type="text" />',
      'export const b = <input />',
      'export const c = <input type={kind} />',
      'export const d = <Textarea />',
      'export const e = <Select />',
    ].join('\n')
    expect(ruleErrors(code, 'src/views/demo.tsx', RULES[1])).toHaveLength(0)
    expect(ruleErrors('export const f = <select />', 'src/components/ui/demo.tsx', RULES[1])).toHaveLength(0)
    expect(ruleErrors('export const g = <select />', 'src/views/demo.test.tsx', RULES[1])).toHaveLength(0)
  })

  it('config 里只有一处声明，豁免名单固定', () => {
    const blocks = config.filter((block) => block.rules?.[RULES[1]])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].ignores).toEqual(ALLOWED_IGNORES)
  })
})

describe('设计系统门禁没有行内豁免', () => {
  it('src 下不存在针对这两条规则的 eslint-disable', () => {
    const hits = []
    const walk = (dir) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.(ts|tsx)$/.test(entry)) {
          readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
            if (/eslint-disable[^\n]*(no-raw-palette-color|no-native-form-control)/.test(line)) {
              hits.push(`${path}:${index + 1}`)
            }
          })
        }
      }
    }
    walk('src')
    expect(hits).toEqual([])
  })
})

describe('新增颜色与圆角不得绕开主题', () => {
  it.each(['bg-[#525659]/10', 'rounded-[10px]', 'sm:rounded-tr-[2rem]', 'hover:bg-[rgb(4_8_2)]',
    'dark:border-t-[#ABC]', 'text-[color:#11223344]', 'from-[oklch(0.4_0.2_128)]'])('拒绝 %s', token => {
    const code = 'export const x = `inline-flex ' + token + ' ${state}`'
    expect(ruleErrors(code, 'src/views/projects/demo.tsx', RULES[0])).toHaveLength(1)
  })

  it.each(['w-[236px] top-[10px] rotate-[12deg]', 'rounded-[inherit] rounded-xl bg-cover-paper',
    'text-[length:var(--text-h3)] border-[3px] ring-[var(--ring)]', 'fill-current stroke-[1.5]'])('允许 %s', token => {
    expect(ruleErrors('export const x = "' + token + '"', 'src/components/shared/demo.tsx', RULES[0])).toHaveLength(0)
  })

  it('同文件第二处、同名目录、不同字符串均不能复用历史特例', () => {
    const literal = "'hover:bg-[#c42b1c] hover:text-white'"
    const file = 'src/components/desktop/desktop-titlebar.tsx'
    expect(ruleErrors(literal, file, RULES[0])).toHaveLength(0)
    expect(ruleErrors(literal + ';' + literal, file, RULES[0])).toHaveLength(1)
    expect(ruleErrors(literal, 'src/views/desktop/desktop-titlebar.tsx', RULES[0])).toHaveLength(1)
    expect(ruleErrors("'bg-[#c42b1c]'", file, RULES[0])).toHaveLength(1)
  })
})
