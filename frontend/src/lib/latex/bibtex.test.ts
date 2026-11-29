import { describe, expect, it } from 'vitest'
import {
  bibEntryArxiv,
  bibEntryDoi,
  findBibDuplicate,
  isValidCiteKey,
  mergeBibEntry,
  normalizeBibTitle,
  parseBibEntries,
  suggestCiteKey,
} from './bibtex'

const text = String.raw

function one(content: string) {
  return parseBibEntries('refs.bib', content)[0]
}

describe('parseBibEntries', () => {
  it('parses nested braces and keeps inner braces', () => {
    const entry = one(text`@article{smith2020,
  title = {Proceedings of {ABC}},
  author = {M{\"u}ller},
}`)
    expect(entry.type).toBe('article')
    expect(entry.key).toBe('smith2020')
    expect(entry.fields.title).toBe('Proceedings of {ABC}')
    expect(entry.fields.author).toBe(text`M{\"u}ller`)
    expect(entry.broken).toBe(false)
  })

  it('parses quoted values and bare values', () => {
    const entry = one(text`@book{knuth,
  title = "The {TeX}book",
  year = 1984,
}`)
    expect(entry.fields.title).toBe('The {TeX}book')
    expect(entry.fields.year).toBe('1984')
  })

  it('splits fields on top-level commas only', () => {
    const entry = one(text`@article{k,
  title = {A, B},
  note = {C},
}`)
    expect(entry.fields.title).toBe('A, B')
    expect(entry.fields.note).toBe('C')
    expect(Object.keys(entry.fields)).toEqual(['title', 'note'])
  })

  it('skips @string, @comment and @preamble', () => {
    const entries = parseBibEntries(
      'refs.bib',
      text`@string{acm = "ACM"}
@comment{ignore @article{fake, title={X}}}
@preamble{"\newcommand{\noop}[1]{}"}
@article{real, title = {Real},
}`,
    )
    expect(entries).toHaveLength(1)
    expect(entries[0].key).toBe('real')
  })

  it('flags a broken entry but still parses its fields', () => {
    const content = '@article{broken, title={X}'
    const entries = parseBibEntries('refs.bib', content)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ key: 'broken', broken: true })
    expect(entries[0].fields.title).toBe('X')
    expect(entries[0].end).toBe(content.length)
  })

  it('skips entries without a usable key', () => {
    expect(parseBibEntries('refs.bib', '@article{, title={X}}')).toHaveLength(0)
    expect(parseBibEntries('refs.bib', '@article title={X}')).toHaveLength(0)
  })

  it('is CRLF safe and reports the right lines', () => {
    const content = '@article{a,\r\n  title = {A}\r\n}\r\n@article{b, title = {B}}'
    const entries = parseBibEntries('refs.bib', content)
    expect(entries).toHaveLength(2)
    expect(entries[1].key).toBe('b')
    expect(entries[1].line).toBe(4)
    expect(content.slice(entries[1].start, entries[1].end)).toBe('@article{b, title = {B}}')
  })

  it('keeps exact offsets and raw slices for multiple entries', () => {
    const content = text`@article{first,
  title = {One},
}

@book{second,
  title = {Two},
}`
    const entries = parseBibEntries('refs.bib', content)
    expect(entries.map((entry) => entry.key)).toEqual(['first', 'second'])
    expect(entries[0].line).toBe(1)
    expect(entries[1].line).toBe(5)
    for (const entry of entries) {
      expect(content.slice(entry.start, entry.end)).toBe(entry.raw)
      expect(entry.raw.startsWith('@')).toBe(true)
      expect(entry.raw.endsWith('}')).toBe(true)
    }
  })
})

describe('normalizeBibTitle', () => {
  it('strips braces, commands and punctuation', () => {
    expect(normalizeBibTitle(text`{Proceedings of {ABC}}`)).toBe('proceedings of abc')
    expect(normalizeBibTitle(text`A \LaTeX{} Guide`)).toBe('a guide')
    expect(normalizeBibTitle('Deep-Learning, 2020!')).toBe('deeplearning 2020')
    expect(normalizeBibTitle('基于大模型的 系统')).toBe('基于大模型的 系统')
    expect(normalizeBibTitle('  ')).toBe('')
  })
})

describe('bibEntryDoi / bibEntryArxiv', () => {
  it('normalizes DOI case and whitespace', () => {
    const entry = one('@article{k, doi = {  10.1000/ABC }}')
    expect(bibEntryDoi(entry)).toBe('10.1000/abc')
    expect(bibEntryDoi(one('@article{k, title={X}}'))).toBe('')
  })

  it('extracts arXiv ids from eprint and arXiv DOIs', () => {
    const entry = one(text`@article{k, eprint = {arXiv:2301.12345v2}}`)
    expect(bibEntryArxiv(entry)).toBe('2301.12345')
    expect(bibEntryArxiv(one('@article{k, doi = {arXiv:2301.12345v2}}'))).toBe('2301.12345')
    expect(bibEntryArxiv(one('@article{k, doi = {10.48550/arXiv.2301.12345}}'))).toBe('2301.12345')
    expect(bibEntryArxiv(one('@article{k, title={X}}'))).toBe('')
  })
})

describe('findBibDuplicate', () => {
  const entries = parseBibEntries(
    'refs.bib',
    text`@article{titleOnly, title = {Same Title}, doi = {10.1/x}}
@article{arxivOne, eprint = {2301.12345}}
@article{keyOne, title = {Other}}`,
  )

  it('prefers DOI, then arXiv, then normalized title, then key', () => {
    expect(findBibDuplicate(entries, { key: 'none', title: 'x', doi: '10.1/X' })).toMatchObject({
      reason: 'doi',
      entry: { key: 'titleOnly' },
    })
    expect(
      findBibDuplicate(entries, { key: 'none', title: 'x', doi: '10.1/none', arxiv: 'arXiv:2301.12345v2' }),
    ).toMatchObject({ reason: 'arxiv', entry: { key: 'arxivOne' } })
    expect(findBibDuplicate(entries, { key: 'none', title: '{Same   Title}' })).toMatchObject({
      reason: 'title',
      entry: { key: 'titleOnly' },
    })
    expect(findBibDuplicate(entries, { key: 'keyOne', title: 'Nope' })).toMatchObject({
      reason: 'key',
      entry: { key: 'keyOne' },
    })
  })

  it('returns null when nothing matches or the title is empty', () => {
    expect(findBibDuplicate(entries, { key: 'missing', title: '' })).toBeNull()
  })
})

describe('cite keys', () => {
  it('validates cite keys', () => {
    expect(isValidCiteKey('smith2020')).toBe(true)
    expect(isValidCiteKey('Smith:2020/a+b')).toBe(true)
    expect(isValidCiteKey('')).toBe(false)
    expect(isValidCiteKey('-bad')).toBe(false)
    expect(isValidCiteKey('has space')).toBe(false)
  })

  it('suggests collision-free keys', () => {
    expect(suggestCiteKey('smith2020', new Set())).toBe('smith2020')
    expect(suggestCiteKey('smith2020', new Set(['smith2020']))).toBe('smith2020a')
    expect(suggestCiteKey('smith2020', new Set(['smith2020', 'smith2020a']))).toBe('smith2020b')
    expect(suggestCiteKey('', new Set())).toBe('ref')
  })
})

describe('mergeBibEntry', () => {
  it('inserts only missing fields and leaves existing text untouched', () => {
    const content = text`@article{key,
  title = {A},
  author = {B}
}
`
    const entry = parseBibEntries('refs.bib', content)[0]
    const result = mergeBibEntry(content, entry, { title: 'NEW', doi: '10.1/x', author: '' })
    expect(result).not.toBeNull()
    expect(result?.added).toEqual(['doi'])
    expect(result?.content).toBe(text`@article{key,
  title = {A},
  author = {B},
  doi = {10.1/x}
}
`)
  })

  it('fills an existing empty field and preserves indentation', () => {
    const content = '@article{k,\n    title = {   },\n}'
    const entry = parseBibEntries('refs.bib', content)[0]
    const result = mergeBibEntry(content, entry, { title: 'X' })
    expect(result?.added).toEqual(['title'])
    expect(result?.content).toBe('@article{k,\n    title = {   },\n    title = {X}\n}')
  })

  it('adds a missing comma and keeps the detected indentation', () => {
    const content = '@article{k,\n\ttitle = {A}\n}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { doi: 'x' })?.content).toBe(
      '@article{k,\n\ttitle = {A},\n\tdoi = {x}\n}',
    )
  })

  it('does not duplicate an existing trailing comma', () => {
    const content = '@article{k,\n  title = {A},\n}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { doi: 'x' })?.content).toBe(
      '@article{k,\n  title = {A},\n  doi = {x}\n}',
    )
  })

  it('falls back to two spaces for single-line entries', () => {
    const content = '@article{k, title = {A}}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { doi: 'x' })?.content).toBe(
      '@article{k, title = {A},\n  doi = {x}}',
    )
  })

  it('keeps CRLF line endings', () => {
    const content = '@article{k,\r\n  title = {A}\r\n}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { doi: 'x' })?.content).toBe(
      '@article{k,\r\n  title = {A},\r\n  doi = {x}\r\n}',
    )
  })

  it('returns the content unchanged when nothing is added', () => {
    const content = '@article{k,\n  title = {A}\n}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { title: 'NEW' })).toEqual({ content, added: [] })
  })

  it('returns null for a broken entry or an unusable span', () => {
    const content = '@article{k, title={A}'
    const entry = parseBibEntries('refs.bib', content)[0]
    expect(mergeBibEntry(content, entry, { doi: 'x' })).toBeNull()

    const valid = parseBibEntries('refs.bib', '@article{k, title={A}}')[0]
    expect(mergeBibEntry('@article{k, title={A}}', { ...valid, end: 999 }, { doi: 'x' })).toBeNull()
  })
})
