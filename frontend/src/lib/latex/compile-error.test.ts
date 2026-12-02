import { describe, expect, it } from 'vitest'
import { classifyCompileFailure, compileFailureMessage, compileRawLogText, isLatexAuxiliaryFile } from './compile-error'

describe('classifyCompileFailure', () => {
  it('把 catalog/S3 404 归为资源缺失', () => {
    expect(classifyCompileFailure('<Error><Code>NoSuchKey</Code></Error>')).toBe('resource')
    expect(classifyCompileFailure('资源加载失败：ctex.sty（HTTP 404）')).toBe('resource')
    expect(classifyCompileFailure('some engine error', null, true)).toBe('resource')
  })

  it('把 503 归为服务不可用', () => {
    expect(classifyCompileFailure('Request failed with status code 503')).toBe('service')
    expect(classifyCompileFailure('Failed to fetch')).toBe('service')
  })

  it('把超时/无回传归为超时，而不是服务故障', () => {
    expect(classifyCompileFailure('XeLaTeX 单步编译超过 10 分钟没有返回结果，已停止')).toBe('timeout')
    expect(classifyCompileFailure('浏览器编译超过 5 分钟没有回传结果，任务已自动结束')).toBe('timeout')
    expect(classifyCompileFailure('timeout of 60000ms exceeded')).toBe('timeout')
  })

  it('把 LaTeX 日志归为编译失败，且不把行号 503 当成服务故障', () => {
    expect(classifyCompileFailure('! Undefined control sequence.\nl.503 \\foo')).toBe('latex')
    expect(classifyCompileFailure('LaTeX Error: File `article.cls\' not found.')).toBe('latex')
  })

  it('把 BibTeX 失败归为参考文献问题，并给出可行动文案', () => {
    expect(classifyCompileFailure('I found no \\citation commands---while reading file main.aux')).toBe('bibtex')
    expect(classifyCompileFailure("BibTeX 没有生成 main.bbl\n\nBibTeX 日志：\nI couldn't open database file refs.bib")).toBe('bibtex')
    // 同时存在 LaTeX 语法错误时仍按 latex 展示，优先让用户修正文。
    expect(classifyCompileFailure('! Undefined control sequence.\nl.3 x', 'I found no \\citation commands')).toBe('latex')
  })

  it('未命中时返回 unknown', () => {
    expect(classifyCompileFailure('something odd happened')).toBe('unknown')
  })

  it('日志里的 catalog/timeout 字样不能把 LaTeX 错误误判为资源或服务问题', () => {
    expect(classifyCompileFailure('LaTeX Error: Undefined control sequence.', 'loading catalog timeout')).toBe('latex')
    expect(classifyCompileFailure('engine crashed', '! Emergency stop.')).toBe('latex')
  })

  it('可选文件 404 探测不能盖过真实的 LaTeX 语法错误（HELE-63）', () => {
    // 首遍编译 main.aux 必然 404，旧实现据此把 \undefinedcommandxyz 误报成资源未准备好。
    expect(classifyCompileFailure(
      '! Undefined control sequence.\nl.12 \\undefinedcommandxyz',
      '(./main.aux)',
      true,
    )).toBe('latex')
    expect(classifyCompileFailure('LaTeX 引擎没有生成输出文件', '! LaTeX Error: Environment foo undefined.', true)).toBe('latex')
  })

  it('真没有 LaTeX 错误签名时，资源故障标记才生效', () => {
    expect(classifyCompileFailure('engine crashed', '', true)).toBe('resource')
  })
})

describe('isLatexAuxiliaryFile', () => {
  it('识别 TeX 每遍编译会重新生成的辅助文件', () => {
    for (const name of ['main.aux', 'chapters/ch1.toc', 'thesis.lof', 'refs.bbl', 'main.fdb_latexmk', 'a.synctex.gz']) {
      expect(isLatexAuxiliaryFile(name)).toBe(true)
    }
  })

  it('宏包、字体和正文源码不算辅助文件', () => {
    for (const name of ['ctex.sty', 'main.tex', 'chapters/ch1.tex', 'sourcehan.otf', 'refs.bib']) {
      expect(isLatexAuxiliaryFile(name)).toBe(false)
    }
  })
})

describe('compileRawLogText', () => {
  it('错误与日志相同时只保留一份', () => {
    const message = 'pdfLaTeX 浏览器引擎初始化超时：超过 2 分钟仍未就绪'
    expect(compileRawLogText(message, message)).toBe(message)
    expect(compileRawLogText(message, `前置日志\n${message}`)).toBe(`前置日志\n${message}`)
  })

  it('日志不同时用中文分隔拼出完整内容', () => {
    expect(compileRawLogText('编译失败', '! Undefined control sequence.'))
      .toBe('编译失败\n\n—— 完整日志 ——\n! Undefined control sequence.')
  })

  it('缺一边时返回另一边', () => {
    expect(compileRawLogText(null, 'only log')).toBe('only log')
    expect(compileRawLogText('only error', null)).toBe('only error')
    expect(compileRawLogText(null, null)).toBe('')
  })
})

describe('compileFailureMessage', () => {
  it('每种原因都有固定的人话文案', () => {
    expect(compileFailureMessage('resource')).toBe('编译资源尚未准备好，请稍后重试或联系管理员')
    expect(compileFailureMessage('timeout')).toBe('编译超过预期时间仍未完成，已自动停止；请重试编译，若反复超时请检查网络或换用性能更好的设备')
    expect(compileFailureMessage('service')).toBe('编译服务暂时不可用，请稍后重试')
    expect(compileFailureMessage('latex')).toBe('LaTeX 编译失败，请查看日志定位行号')
    expect(compileFailureMessage('bibtex')).toBe('参考文献处理失败：正文可能还没有引用文献（\\cite），或文献库文件无法读取；补上引用或检查参考文献文件后重新编译')
    expect(compileFailureMessage('unknown')).toBe('编译失败，请查看日志定位问题')
  })
})
