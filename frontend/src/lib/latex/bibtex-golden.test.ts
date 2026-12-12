import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { parseBibEntries } from './bibtex'

/**
 * 与 Go 后端共用同一批 golden fixture（server/internal/references/testdata/bib）。
 * 两端解析结果必须逐字段一致，否则「前端预览看到的条目」和「后端实际入库的条目」
 * 会悄悄分叉。
 * jsdom 环境下 import.meta.url 不是 file: 协议，按 vitest 的 cwd（frontend/）定位。
 */
const FIXTURE_DIR = resolve(process.cwd(), '../server/internal/references/testdata/bib')

type GoldenEntry = {
  key: string
  type: string
  fields: Record<string, string>
  line: number
  broken: boolean
}

type GoldenFixture = {
  file: string
  bib: string
  entries: GoldenEntry[]
}

const fixtureFiles = readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.json'))

describe('BibTeX golden fixtures（与后端共用）', () => {
  it('fixture 目录非空', () => {
    expect(fixtureFiles.length).toBeGreaterThan(0)
  })

  for (const name of fixtureFiles) {
    const fixture: GoldenFixture = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8'))

    it(`${fixture.file} 与后端解析一致`, () => {
      const parsed = parseBibEntries(fixture.file, fixture.bib)
      expect(parsed).toHaveLength(fixture.entries.length)
      parsed.forEach((got, index) => {
        const want = fixture.entries[index]
        expect(got.key).toBe(want.key)
        expect(got.type).toBe(want.type)
        expect(got.line).toBe(want.line)
        expect(got.broken).toBe(want.broken)
        expect(got.fields).toEqual(want.fields)
      })
    })
  }
})
