import { expect, test } from '@playwright/test'

/**
 * HELE-47 acceptance: the shipped parser (`@/lib/synctex`) consumes real engine
 * output end to end.
 *
 * `synctex-engine.spec.ts` (HELE-56) proves the WASM engine emits SyncTeX; this
 * spec takes the same compile result and drives the production parser and query
 * API, so a regression in either the engine contract or the parser shows up here.
 */
const ENABLED = process.env.RUN_BROWSER_LATEX_E2E === '1'

test.skip(!ENABLED, '设置 RUN_BROWSER_LATEX_E2E=1 并指定 TeX 资源 API 后运行')

const SINGLE = String.raw`\documentclass{article}
\begin{document}
First paragraph.

Second paragraph.
\end{document}
`

const MULTI_MAIN = String.raw`\documentclass{article}
\begin{document}
Main paragraph.

\input{章节/绪论.tex}

Closing paragraph.
\end{document}
`

const MULTI_CHAPTER = String.raw`Chapter paragraph.

Second chapter paragraph.
`

async function compileInBrowser(
  page: import('@playwright/test').Page,
  files: Array<{ path: string; content: string }>,
) {
  const apiBaseUrl = process.env.BROWSER_LATEX_RESOURCE_API
  await page.goto('/')
  if (apiBaseUrl) {
    await page.evaluate((baseUrl) => {
      localStorage.setItem('papersage_custom_api_base_url', baseUrl)
      localStorage.setItem('papersage_api_target', 'custom')
    }, apiBaseUrl)
  }
  return page.evaluate(async (projectFiles) => {
    const compilerModule = '/src/lib/latex/swiftlatex-browser-compiler.ts'
    const indexModule = '/src/lib/synctex/synctex-index.ts'
    const { compileLatexInBrowser } = await import(compilerModule)
    const { getSynctexNavigation } = await import(indexModule)
    const result = await compileLatexInBrowser(projectFiles, 'main.tex', 'pdflatex')
    const summary: {
      pdfBytes: number
      synctexBytes: number | null
      gzip: boolean
      forward: unknown
      chapterInverse: unknown
    } = {
      pdfBytes: result.pdf.byteLength,
      synctexBytes: result.synctex ? result.synctex.byteLength : null,
      gzip: Boolean(result.synctex && result.synctex[0] === 0x1f && result.synctex[1] === 0x8b),
      forward: null,
      chapterInverse: null,
    }
    if (result.synctex) {
      const navigation = await getSynctexNavigation(result.synctex)
      const isProjectFile = (path: string) => projectFiles.some((file) => file.path === path)
      const mainForward = navigation.forward('main.tex', 1)
      if (mainForward.kind !== 'found') {
        // Line 1 is the preamble; use the first project line that does map.
        for (const file of projectFiles) {
          const candidate = navigation.forward(file.path, 3)
          if (candidate.kind === 'found') {
            summary.forward = candidate
            break
          }
        }
      } else {
        summary.forward = mainForward
      }
      for (const file of projectFiles) {
        if (file.path === 'main.tex') continue
        const forward = navigation.forward(file.path, 1)
        if (forward.kind === 'found') {
          summary.chapterInverse = navigation.inverse(
            forward.page,
            forward.regions[0].x + 1,
            forward.regions[0].y + 1,
            isProjectFile,
          )
          break
        }
      }
    }
    return summary
  }, files)
}

test('single-file project round-trips forward and inverse search', async ({ page }) => {
  test.setTimeout(10 * 60_000)

  const result = await compileInBrowser(page, [{ path: 'main.tex', content: SINGLE }])
  expect(result.pdfBytes).toBeGreaterThan(100)
  expect(result.synctexBytes).toBeGreaterThan(0)
  expect(result.gzip).toBe(true)
  expect(result.forward).toMatchObject({ kind: 'found', page: 1 })
})

test('multi-file \\input project resolves both directions across files', async ({ page }) => {
  test.setTimeout(10 * 60_000)

  const result = await compileInBrowser(page, [
    { path: 'main.tex', content: MULTI_MAIN },
    { path: '章节/绪论.tex', content: MULTI_CHAPTER },
  ])
  expect(result.pdfBytes).toBeGreaterThan(100)
  expect(result.synctexBytes).toBeGreaterThan(0)
  // The included file must be locatable, and a click on it must come back to it.
  expect(result.forward).toMatchObject({ kind: 'found' })
  expect(result.chapterInverse).toMatchObject({ kind: 'found', file: '章节/绪论.tex' })
})
