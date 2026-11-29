import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import config from '../eslint.config.js'

const linter = new Linter()

/** 用真实 flat config 验证，确保 files/ignores 边界和规则一起生效。 */
function cdnErrors(code, filename) {
  return linter
    .verify(code, config, { filename })
    .filter((message) => message.ruleId === 'local/no-external-cdn')
}

describe('local/no-external-cdn', () => {
  it('拦截公共 CDN 的字符串、模板字面量与 JSX 属性', () => {
    expect(cdnErrors(
      'export const a = "https://unpkg.com/pdfjs-dist@5.4.296/build/pdf.worker.min.mjs"',
      'src/lib/demo.ts',
    )).toHaveLength(1)
    expect(cdnErrors(
      'export const b = `https://cdn.jsdelivr.net/npm/x@${version}/y.js`',
      'src/lib/demo.ts',
    )).toHaveLength(1)
    expect(cdnErrors(
      'export const c = <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/x.css" />',
      'src/views/demo.tsx',
    )).toHaveLength(1)
  })

  it('放行本地打包资源、自托管路径与业务接口地址', () => {
    const code = [
      "import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'",
      "export const cmaps = '/pdfjs/cmaps/'",
      "export const api = 'https://api-papersage.example.com/api/v1'",
      '// 注释里提到 unpkg.com 不算硬编码',
    ].join('\n')
    expect(cdnErrors(code, 'src/lib/demo.ts')).toHaveLength(0)
  })

  it('不扫描测试文件', () => {
    expect(cdnErrors('export const a = "https://unpkg.com/x"', 'src/lib/demo.test.ts')).toHaveLength(0)
  })

  it('CDN 规则没有按文件新增的豁免', () => {
    const blocks = config.filter((block) => block.rules?.['local/no-external-cdn'])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].ignores).toEqual(['src/**/*.test.{ts,tsx}'])
  })
})
