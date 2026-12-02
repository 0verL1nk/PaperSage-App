import { mkdir, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import { chromium, expect, test as base, type Page } from '@playwright/test'
import { scopeVercelAccessToOrigin } from './helpers/vercel-origin-auth'

/**
 * Real-engine proof that the browser pdfTeX / XeTeX builds emit SyncTeX.
 * Runs only with RUN_BROWSER_LATEX_E2E=1 because the cold path downloads the
 * format and macro packages. BROWSER_LATEX_PROFILE_DIR keeps that cache
 * between budget-sized runs, and BROWSER_LATEX_SYNCTEX_DIR writes the raw
 * artifacts out for the HELE-47 parser fixtures.
 */
const profileDir = process.env.BROWSER_LATEX_PROFILE_DIR
const test = profileDir
  ? base.extend<{ page: Page }>({
      page: async ({ baseURL }, provide) => {
        const context = await chromium.launchPersistentContext(profileDir, {
          baseURL: baseURL ?? 'http://127.0.0.1:5188',
          viewport: { width: 1280, height: 720 },
        })
        const page = context.pages()[0] ?? (await context.newPage())
        await provide(page)
        await context.close()
      },
    })
  : base

const enabled = process.env.RUN_BROWSER_LATEX_E2E === '1'
const apiBaseUrl = process.env.BROWSER_LATEX_RESOURCE_API
const SYNCTEX_UNIT = 65781.76 // sp per bp
const ANCHOR = 'PaperSageSyncAnchor'

interface SynctexCase {
  name: string
  compiler: 'pdflatex' | 'xelatex'
  rootFile: string
  /** 1-based line in rootFile that contains ANCHOR. */
  anchorLine: number
  inputs: string[]
  files: Array<{ path: string; content: string }>
}

const singleSource = (engine: string) => `\\documentclass{article}
\\begin{document}
Line one has no anchor.

${ANCHOR} marks the checked line for ${engine}.
\\newpage
Second page has no anchor.
\\end{document}
`

const cases: SynctexCase[] = [
  {
    name: 'pdftex-single',
    compiler: 'pdflatex',
    rootFile: 'main.tex',
    anchorLine: 5,
    inputs: ['main.tex'],
    files: [{ path: 'main.tex', content: singleSource('pdfTeX') }],
  },
  {
    name: 'xetex-single',
    compiler: 'xelatex',
    rootFile: 'main.tex',
    anchorLine: 5,
    inputs: ['main.tex'],
    files: [{ path: 'main.tex', content: singleSource('XeTeX') }],
  },
  {
    name: 'pdftex-multi-input',
    compiler: 'pdflatex',
    rootFile: 'main.tex',
    anchorLine: 3,
    inputs: ['main.tex', 'sections/chapter1.tex', 'sections/chapter2.tex'],
    files: [
      {
        path: 'main.tex',
        content: `\\documentclass{article}
\\begin{document}
Main file line with ${ANCHOR}.
\\input{sections/chapter1}
\\input{sections/chapter2}
\\end{document}
`,
      },
      { path: 'sections/chapter1.tex', content: `Chapter one ${ANCHOR} text.\n` },
      { path: 'sections/chapter2.tex', content: `Chapter two ${ANCHOR} text.\n` },
    ],
  },
  {
    name: 'xetex-multi-input-cjk-dir',
    compiler: 'xelatex',
    rootFile: 'main.tex',
    anchorLine: 3,
    inputs: ['main.tex', '章节/第一章.tex', '章节/第二章.tex'],
    files: [
      {
        path: 'main.tex',
        content: `\\documentclass{article}
\\begin{document}
Main file line with ${ANCHOR}.
\\input{章节/第一章}
\\input{章节/第二章}
\\end{document}
`,
      },
      { path: '章节/第一章.tex', content: `Chapter one ${ANCHOR} text.\n` },
      { path: '章节/第二章.tex', content: `Chapter two ${ANCHOR} text.\n` },
    ],
  },
]

test.skip(!enabled, '设置 RUN_BROWSER_LATEX_E2E=1 后运行真实浏览器 SyncTeX 编译')

interface SynctexRecord {
  tag: number
  line: number
  h: number
  v: number
  width: number
  height: number
  depth: number
}

/** Reads the hbox/vbox records this acceptance check needs; HELE-47 owns the full parser. */
function parseSynctex(text: string): {
  inputs: Map<number, string>
  xOffset: number
  yOffset: number
  pageOf: (record: SynctexRecord) => number
  records: SynctexRecord[]
  /** tag/line pairs from every record form, including kern/glue/current lines. */
  lineRefs: Array<{ tag: number; line: number }>
} {
  const inputs = new Map<number, string>()
  const records: SynctexRecord[] = []
  const lineRefs: Array<{ tag: number; line: number }> = []
  const pageByRecord = new Map<SynctexRecord, number>()
  let xOffset = 0
  let yOffset = 0
  let page = 0
  let previousV = 0
  for (const line of text.split('\n')) {
    const input = /^Input:(\d+):(.+)$/.exec(line)
    if (input) {
      inputs.set(Number(input[1]), input[2])
      continue
    }
    const xOffsetMatch = /^X Offset:(-?\d+)$/.exec(line)
    if (xOffsetMatch) {
      xOffset = Number(xOffsetMatch[1])
      continue
    }
    const yOffsetMatch = /^Y Offset:(-?\d+)$/.exec(line)
    if (yOffsetMatch) {
      yOffset = Number(yOffsetMatch[1])
      continue
    }
    const pageMarker = /^\{(\d+)$/.exec(line)
    if (pageMarker) {
      page = Number(pageMarker[1])
      previousV = 0
      continue
    }
    // A record is a type character ("[" vertical list, "h" hbox, "v" void
    // vbox, "k" kern, "x" current, ...) followed by tag,line:...
    // The compressed form replaces the vertical position with "=".
    const ref = /^(?:[hvkgx$(]|\[)(\d+),(\d+):/.exec(line)
    if (ref) lineRefs.push({ tag: Number(ref[1]), line: Number(ref[2]) })
    const record = /^(?:[hvkgx$(]|\[)(\d+),(\d+):(-?\d+),(-?\d+|=):(-?\d+),(-?\d+),(-?\d+)$/.exec(line)
    if (record) {
      const v = record[4] === '=' ? previousV : Number(record[4])
      previousV = v
      const parsed = {
        tag: Number(record[1]),
        line: Number(record[2]),
        h: Number(record[3]),
        v,
        width: Number(record[5]),
        height: Number(record[6]),
        depth: Number(record[7]),
      }
      records.push(parsed)
      pageByRecord.set(parsed, page)
    }
  }
  return { inputs, xOffset, yOffset, records, lineRefs, pageOf: (record) => pageByRecord.get(record) ?? 0 }
}

for (const testCase of cases) {
  test(`${testCase.name} produces parseable SyncTeX that matches the PDF`, async ({ page }) => {
    test.setTimeout(45 * 60_000)
    await scopeVercelAccessToOrigin(page, apiBaseUrl)
    const workerLogs: string[] = []
    page.on('worker', (worker) => worker.on('console', (message) => workerLogs.push(message.text())))
    await page.goto('/')
    if (apiBaseUrl) {
      await page.evaluate((url) => {
        localStorage.setItem('papersage_custom_api_base_url', url)
        localStorage.setItem('papersage_api_target', 'custom')
      }, apiBaseUrl)
    }

    const result = await page.evaluate(async ({ files, rootFile, compiler }) => {
      const toBase64 = (bytes: Uint8Array) => {
        let binary = ''
        for (let index = 0; index < bytes.length; index += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
        }
        return btoa(binary)
      }
      try {
        const { compileLatexInBrowser } = await import('/src/lib/latex/swiftlatex-browser-compiler.ts')
        const compiled = await compileLatexInBrowser(files, rootFile, compiler)
        return {
          pdfBase64: toBase64(compiled.pdf),
          synctexBase64: compiled.synctex ? toBase64(compiled.synctex) : null,
          log: compiled.log,
        }
      } catch (error) {
        return { error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error) }
      }
    }, { files: testCase.files, rootFile: testCase.rootFile, compiler: testCase.compiler })

    expect(result.error, `编译失败\n${result.error ?? ''}\nWorker 日志:\n${workerLogs.slice(-40).join('\n')}`).toBeUndefined()
    expect(result.synctexBase64, '引擎没有返回 SyncTeX 数据').not.toBeNull()
    const synctexBytes = Buffer.from(result.synctexBase64 ?? '', 'base64')
    expect(synctexBytes.byteLength, 'SyncTeX 数据为空').toBeGreaterThan(0)
    expect([...synctexBytes.subarray(0, 2)], 'SyncTeX 产物不是 gzip').toEqual([0x1f, 0x8b])
    const synctexText = gunzipSync(synctexBytes).toString('utf8')
    expect(synctexText.startsWith('SyncTeX Version:1'), synctexText.slice(0, 120)).toBe(true)
    expect(synctexText).toMatch(new RegExp(`Output:${testCase.compiler === 'xelatex' ? 'xdv' : 'pdf'}`))
    const parsed = parseSynctex(synctexText)
    const outputDirectory = process.env.BROWSER_LATEX_SYNCTEX_DIR
    if (outputDirectory) {
      await mkdir(outputDirectory, { recursive: true })
      await writeFile(path.join(outputDirectory, `${testCase.name}.synctex.gz`), synctexBytes)
      await writeFile(path.join(outputDirectory, `${testCase.name}.synctex`), synctexText)
      await writeFile(
        path.join(outputDirectory, `${testCase.name}.diagnostics.json`),
        JSON.stringify({
          inputs: [...parsed.inputs],
          xOffset: parsed.xOffset,
          yOffset: parsed.yOffset,
          records: parsed.records.slice(0, 40),
        }, null, 2),
      )
      for (const file of testCase.files) {
        const target = path.join(outputDirectory, `${testCase.name}-source`, file.path)
        await mkdir(path.dirname(target), { recursive: true })
        await writeFile(target, file.content)
      }
    }
    const normalizedInputs = [...parsed.inputs.values()].map((value) => value.replace(/^\.\//, ''))
    for (const input of testCase.inputs) {
      expect(
        normalizedInputs.some((value) => value === input || value.endsWith(`/${input}`)),
        `Input: 缺少 ${input}，实际 ${normalizedInputs.join(', ')}`,
      ).toBe(true)
    }
    expect(parsed.records.length, 'SyncTeX 没有任何记录').toBeGreaterThan(0)
    // Multi-file coverage: every \input target must own at least one line
    // reference. Short children only emit kern/current records, so count all
    // record forms rather than only the box records used for coordinates.
    const sourceOf = (tag: number) => (parsed.inputs.get(tag) ?? '').replace(/^\.\//, '')
    for (const input of testCase.inputs.filter((value) => value !== testCase.rootFile)) {
      const tags = [...parsed.inputs].filter(([, name]) => {
        const source = name.replace(/^\.\//, '')
        return source === input || source.endsWith(`/${input}`)
      }).map(([tag]) => tag)
      expect(tags.length, `Input: 里没有 ${input}`).toBeGreaterThan(0)
      expect(
        parsed.lineRefs.some((ref) => tags.includes(ref.tag)),
        `${input} 没有任何 SyncTeX 行引用；inputs=${JSON.stringify([...parsed.inputs])}`,
      ).toBe(true)
    }

    const pdfValidation = await page.evaluate(async ({ pdfBase64, anchor }) => {
      const { PDFJS, pdfDocumentOptions } = await import('/src/lib/pdf/pdf-js.ts')
      const binary = atob(pdfBase64)
      const data = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) data[index] = binary.charCodeAt(index)
      const task = PDFJS.getDocument({ data, isEvalSupported: false, enableXfa: false, ...pdfDocumentOptions })
      try {
        const document = await task.promise
        const firstPage = await document.getPage(1)
        const viewport = firstPage.getViewport({ scale: 1 })
        const content = await firstPage.getTextContent()
        const items = content.items.flatMap((item) => {
          if (!('str' in item) || !item.str.includes(anchor)) return []
          const transform = PDFJS.Util.transform(viewport.transform, item.transform)
          return [{ x: transform[4], y: transform[5] }]
        })
        return {
          pageWidth: viewport.width,
          pageHeight: viewport.height,
          matches: items,
        }
      } finally {
        await task.destroy()
      }
    }, { pdfBase64: result.pdfBase64 ?? '', anchor: ANCHOR })

    expect(pdfValidation.pageWidth).toBeGreaterThan(0)
    expect(pdfValidation.matches.length, `PDF 第 1 页找不到锚点文字 ${ANCHOR}`).toBeGreaterThan(0)
    const match = pdfValidation.matches[0]
    const tolerance = 2
    // XeTeX records XDV coordinates; its header carries the 1in page offset
    // that the reference parser adds before comparing with PDF points.
    const boxOf = (record: SynctexRecord) => ({
      x1: (record.h + parsed.xOffset) / SYNCTEX_UNIT,
      x2: (record.h + record.width + parsed.xOffset) / SYNCTEX_UNIT,
      y1: (record.v - record.height + parsed.yOffset) / SYNCTEX_UNIT,
      y2: (record.v + record.depth + parsed.yOffset) / SYNCTEX_UNIT,
    })
    const contains = (box: { x1: number; x2: number; y1: number; y2: number }) =>
      match.x >= box.x1 - tolerance && match.x <= box.x2 + tolerance &&
      match.y >= box.y1 - tolerance && match.y <= box.y2 + tolerance

    // Reverse lookup: the PDF anchor point must fall inside a box owned by the
    // root source file. SyncTeX records the paragraph-completion line, so the
    // exact forward line match is the HELE-47 parser's job; here we check the
    // box is tied to the anchor's line region.
    const containing = parsed.records
      .filter((record) => parsed.pageOf(record) === 1 && contains(boxOf(record)))
      .sort((left, right) => {
        const leftBox = boxOf(left)
        const rightBox = boxOf(right)
        return (leftBox.x2 - leftBox.x1) * (leftBox.y2 - leftBox.y1) -
          (rightBox.x2 - rightBox.x1) * (rightBox.y2 - rightBox.y1)
      })
    expect(containing.length, 'PDF 锚点坐标反查不到任何 SyncTeX 记录').toBeGreaterThan(0)
    const inverse = containing.find((record) => {
      const source = (parsed.inputs.get(record.tag) ?? '').replace(/^\.\//, '')
      return source === testCase.rootFile || source.endsWith(`/${testCase.rootFile}`)
    })
    expect(
      inverse,
      `反查到的框都不属于 ${testCase.rootFile}：${JSON.stringify(containing.slice(0, 5).map((record) => ({
        ...record,
        source: parsed.inputs.get(record.tag),
        box: boxOf(record),
      })))}`,
    ).toBeDefined()
    expect(
      Math.abs((inverse?.line ?? 0) - testCase.anchorLine),
      `反查行 ${inverse?.line} 与锚点行 ${testCase.anchorLine} 相距过远；框=${JSON.stringify(boxOf(inverse!))}，锚点=${JSON.stringify(match)}`,
    ).toBeLessThanOrEqual(4)

    console.log(
      `${testCase.name}: ${synctexBytes.byteLength} bytes gz, ${parsed.records.length} records, ` +
      `reverse line ${inverse?.line} (anchor ${testCase.anchorLine}) box ${JSON.stringify(boxOf(inverse!))}, PDF anchor ${JSON.stringify(match)}`,
    )
  })
}
