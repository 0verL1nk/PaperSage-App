import { describe, expect, it } from 'vitest'
import {
  appendBibEntry, findBibConflicts, formatAuthors, insertMissingFields,
  normalizeTitle, parseBibitems, parseBibtex, uniqueCiteKey,
} from './bibtex'

const text = String.raw

describe('parseBibtex', () => {
  it('reads braced, quoted and bare values with line numbers', () => {
    const source = text`@article{zhang2023,
  title = {A {Nested} Title},
  author = "Zhang, San and Li, Si",
  year = 2023
}`
    const { entries, errors } = parseBibtex(source, 'refs.bib')
    expect(errors).toEqual([])
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      key: 'zhang2023', type: 'article', title: 'A {Nested} Title',
      year: '2023', filePath: 'refs.bib', line: 1,
    })
    expect(entries[0].authors).toEqual(['Zhang, San', 'Li, Si'])
  })

  it('resolves @string macros and # concatenation', () => {
    const source = text`@string{acm = "ACM Press"}
@inproceedings{lee2020,
  title = "Learning " # {Things},
  publisher = acm
}`
    const { entries, errors } = parseBibtex(source, 'refs.bib')
    expect(errors).toEqual([])
    expect(entries[0].title).toBe('Learning Things')
    expect(entries[0].fields.publisher).toBe('ACM Press')
  })

  it('keeps following entries after a broken block', () => {
    const source = text`@article{broken,
  title {missing equals}
}
@book{good,
  title = {Good}
}`
    const { entries, errors } = parseBibtex(source, 'refs.bib')
    expect(errors.length).toBeGreaterThan(0)
    expect(entries.map((entry) => entry.key)).toEqual(['broken', 'good'])
    expect(entries[1].line).toBe(4)
  })
})

describe('parseBibitems', () => {
  it('collects \\bibitem keys with line numbers', () => {
    const source = text`\begin{thebibliography}{9}
\bibitem{alpha} Alpha.
\bibitem[Li(2020)]{beta} Beta.
\end{thebibliography}`
    const entries = parseBibitems(source, 'main.tex')
    expect(entries.map((entry) => entry.key)).toEqual(['alpha', 'beta'])
    expect(entries[0].line).toBe(2)
  })
})

describe('insertMissingFields', () => {
  it('adds only fields that are empty or missing, before the closing brace', () => {
    const source = text`@article{zhang2023,
  title = {My Title},
  year = {2023}
}
`
    const { entries } = parseBibtex(source, 'refs.bib')
    const merged = insertMissingFields(source, entries[0], {
      title: 'API Title', author: 'Zhang, San', doi: '10.1000/xyz',
    })
    expect(merged).toContain('title = {My Title}')
    expect(merged).not.toContain('API Title')
    expect(merged).toContain('author = {Zhang, San}')
    expect(merged).toContain('doi = {10.1000/xyz}')
    expect(merged).toContain('\n}')
  })

  it('returns null for a \\bibitem entry', () => {
    const { entries } = parseBibtex('@misc{k, title={T}}', 'a.bib')
    expect(insertMissingFields('@misc{k, title={T}}', { ...entries[0], type: 'bibitem' }, { doi: 'x' })).toBeNull()
  })
})

describe('appendBibEntry', () => {
  it('separates entries with one blank line', () => {
    expect(appendBibEntry('', '@misc{k,}\n')).toBe('@misc{k,}\n')
    expect(appendBibEntry('@misc{old,}\n', '@misc{new,}\n')).toBe('@misc{old,}\n\n@misc{new,}\n')
  })
})

describe('findBibConflicts', () => {
  const source = text`@article{zhang2023,
  title = {A Large Study},
  doi = {10.1000/XYZ},
  eprint = {2301.12345v2}
}`
  const { entries } = parseBibtex(source, 'refs.bib')

  it('matches DOI case-insensitively', () => {
    expect(findBibConflicts(entries, { doi: '10.1000/xyz' })[0]).toMatchObject({ kind: 'doi' })
  })

  it('matches arXiv base id and normalized title', () => {
    expect(findBibConflicts(entries, { arxivId: '2301.12345v9' })[0]).toMatchObject({ kind: 'arxiv' })
    expect(findBibConflicts(entries, { title: 'a large {study}!' })[0]).toMatchObject({ kind: 'title' })
  })

  it('matches citekey exact case-insensitively', () => {
    expect(findBibConflicts(entries, { key: 'Zhang2023' })[0]).toMatchObject({ kind: 'citekey' })
  })
})

describe('helpers', () => {
  it('normalizes titles for comparison', () => {
    expect(normalizeTitle('A Large {Study}: of Things!')).toBe('a large study of things')
  })

  it('picks the smallest free citekey suffix', () => {
    expect(uniqueCiteKey('zhang2023', new Set())).toBe('zhang2023')
    expect(uniqueCiteKey('zhang2023', new Set(['zhang2023']))).toBe('zhang2023a')
    expect(uniqueCiteKey('zhang2023', new Set(['zhang2023', 'zhang2023a']))).toBe('zhang2023b')
  })

  it('formats long author lists', () => {
    expect(formatAuthors(['A', 'B'])).toBe('A、B')
    expect(formatAuthors(['A', 'B', 'C', 'D'])).toBe('A、B、C 等 4 人')
  })
})
