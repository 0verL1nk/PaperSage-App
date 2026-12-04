import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getSynctexNavigation, normalizeProjectPath } from './synctex-index'

/**
 * Fixtures are real `.synctex` output from PDFTeX, not hand-written shapes.
 * Provenance and the one path rewrite are documented in `__fixtures__/README.md`.
 */
function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(process.cwd(), 'src/lib/synctex/__fixtures__', name)))
}

const MAIN = 'main.tex'
const CHAPTER = '章节/绪论.tex'

describe('normalizeProjectPath', () => {
  it('normalizes separators and a leading ./', () => {
    expect(normalizeProjectPath('.\\章节\\绪论.tex')).toBe('章节/绪论.tex')
    expect(normalizeProjectPath('main.tex')).toBe('main.tex')
  })
})

describe('SyncTeX navigation on a single-file document', () => {
  it('parses the uncompressed .synctex form', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    expect(nav.forward(MAIN, 3)).toMatchObject({ kind: 'found', page: 1 })
  })

  it('maps successive source lines to distinct, ordered PDF regions', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    const tops = [3, 5, 7].map((line) => {
      const outcome = nav.forward(MAIN, line)
      if (outcome.kind !== 'found') throw new Error(`line ${line} did not map`)
      return { line, matchedLine: outcome.matchedLine, y: outcome.regions[0].y }
    })
    expect(tops.map((entry) => entry.matchedLine)).toEqual([3, 5, 7])
    expect(tops[0].y).toBeLessThan(tops[1].y)
    expect(tops[1].y).toBeLessThan(tops[2].y)
  })

  it('reports a line with no SyncTeX record instead of guessing one', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    expect(nav.forward(MAIN, 9999)).toEqual({ kind: 'line-not-found' })
  })

  it('reports a project file that never took part in the compile', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    expect(nav.forward('notes/unused.tex', 1)).toEqual({ kind: 'file-not-compiled' })
  })

  it('maps a click back to the source line under it', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    const isProjectFile = (path: string) => path === MAIN
    expect(nav.inverse(1, 200, 128, isProjectFile)).toMatchObject({ kind: 'found', file: MAIN, line: 3 })
    expect(nav.inverse(1, 200, 148, isProjectFile)).toMatchObject({ kind: 'found', file: MAIN, line: 5 })
    expect(nav.inverse(1, 200, 158, isProjectFile)).toMatchObject({ kind: 'found', file: MAIN, line: 7 })
  })

  it('returns no match for a page the document does not have', async () => {
    const nav = await getSynctexNavigation(fixture('single.synctex'))
    expect(nav.inverse(9, 200, 150, () => true)).toEqual({ kind: 'no-match' })
  })
})

describe('SyncTeX navigation across \\input files', () => {
  const isProjectFile = (path: string) => path === MAIN || path === CHAPTER

  it('parses the gzip form written by the engine', async () => {
    const nav = await getSynctexNavigation(fixture('multi.synctex.gz'))
    expect(nav.forward(CHAPTER, 1)).toMatchObject({ kind: 'found', page: 1 })
  })

  it('forward-locates a line from an included file (Chinese directory name)', async () => {
    const nav = await getSynctexNavigation(fixture('multi.synctex.gz'))
    const main = nav.forward(MAIN, 3)
    const chapter = nav.forward(CHAPTER, 1)
    if (main.kind !== 'found' || chapter.kind !== 'found') throw new Error('expected both files to map')
    expect(main.regions[0].y).not.toBeCloseTo(chapter.regions[0].y, 1)
  })

  it('inverse-locates a click to the included file, not the main file', async () => {
    const nav = await getSynctexNavigation(fixture('multi.synctex.gz'))
    expect(nav.inverse(1, 200, 148, isProjectFile)).toMatchObject({ kind: 'found', file: CHAPTER, line: 1 })
    expect(nav.inverse(1, 200, 158, isProjectFile)).toMatchObject({ kind: 'found', file: CHAPTER, line: 3 })
    expect(nav.inverse(1, 200, 168, isProjectFile)).toMatchObject({ kind: 'found', file: MAIN, line: 7 })
  })

  it('never navigates into a package file', async () => {
    const nav = await getSynctexNavigation(fixture('multi.synctex.gz'))
    for (const y of [128, 148, 158, 168, 700]) {
      const outcome = nav.inverse(1, 200, y, isProjectFile)
      if (outcome.kind === 'found') expect([MAIN, CHAPTER]).toContain(outcome.file)
    }
  })

  it('skips an excluded project file and stays on an accepted one', async () => {
    const nav = await getSynctexNavigation(fixture('multi.synctex.gz'))
    const outcome = nav.inverse(1, 200, 148, (path) => path === MAIN)
    if (outcome.kind === 'found') expect(outcome.file).toBe(MAIN)
    else expect(outcome).toEqual({ kind: 'no-match' })
  })
})

describe('parse cache', () => {
  it('parses a given compile once and reuses it', async () => {
    const bytes = fixture('single.synctex')
    const first = getSynctexNavigation(bytes)
    const second = getSynctexNavigation(bytes)
    expect(second).toBe(first)
    await expect(first).resolves.toBeDefined()
  })
})
