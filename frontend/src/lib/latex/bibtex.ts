/**
 * 项目 `.bib` / `\bibitem` 的容错解析与安全写入（纯函数）。
 *
 * 只服务两个界面决策：文献库的去重/合并，以及基础检查的引用规则。
 * 不调用模型；坏块只影响该条，不让整页崩。
 */

export type ProjectFile = { path: string; content: string }

export type BibEntry = {
  key: string
  type: string
  fields: Record<string, string>
  title: string
  authors: string[]
  year: string
  venue: string
  filePath: string
  line: number
  /** '@' 或 \bibitem 的起始偏移 */
  start: number
  /** 条目闭合分隔符之后的偏移 */
  end: number
}

export type BibParseError = { filePath: string; line: number; message: string }

export type BibConflictKind = 'doi' | 'arxiv' | 'title' | 'citekey'

export type BibConflict = {
  kind: BibConflictKind
  entry: BibEntry
}

const BIBITEM_RE = /\\bibitem(?:\[[^\]]*\])?\s*\{([^}]+)\}/g
const ARXIV_VERSION_RE = /v\d+$/i

function lineStarts(source: string): number[] {
  const starts = [0]
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') starts.push(i + 1)
  }
  return starts
}

function lineAt(starts: number[], offset: number): number {
  let low = 0
  let high = starts.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (starts[mid] > offset) high = mid
    else low = mid + 1
  }
  return Math.max(1, low)
}

/** 解析单个 .bib 文件；返回条目（含原文 span）与可恢复的坏块。 */
export function parseBibtex(source: string, filePath: string): { entries: BibEntry[]; errors: BibParseError[] } {
  const entries: BibEntry[] = []
  const errors: BibParseError[] = []
  const starts = lineStarts(source)
  const macros = new Map<string, string>()
  let i = 0

  const skipSpace = () => {
    while (i < source.length && /\s/.test(source[i])) i++
  }
  const readIdent = () => {
    const begin = i
    while (i < source.length && /[A-Za-z0-9]/.test(source[i])) i++
    return source.slice(begin, i)
  }
  const readFieldName = () => {
    const begin = i
    while (i < source.length && /[A-Za-z0-9_-]/.test(source[i])) i++
    return source.slice(begin, i)
  }
  const readBraced = (): string | null => {
    const begin = i + 1
    let depth = 0
    while (i < source.length) {
      const ch = source[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '{') depth++
      if (ch === '}') {
        depth--
        if (depth === 0) {
          const value = source.slice(begin, i)
          i++
          return value
        }
      }
      i++
    }
    return null
  }
  const readQuoted = (): string | null => {
    i++
    const begin = i
    let depth = 0
    while (i < source.length) {
      const ch = source[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '{') depth++
      if (ch === '}' && depth > 0) depth--
      if (ch === '"' && depth === 0) {
        const value = source.slice(begin, i)
        i++
        return value
      }
      i++
    }
    return null
  }
  const readValue = (close: string): string | null => {
    const parts: string[] = []
    for (;;) {
      skipSpace()
      if (i >= source.length) return null
      if (source[i] === '{') {
        const value = readBraced()
        if (value === null) return null
        parts.push(value)
      } else if (source[i] === '"') {
        const value = readQuoted()
        if (value === null) return null
        parts.push(value)
      } else {
        const begin = i
        while (i < source.length && !/[,#\s{}()]/.test(source[i]) && source[i] !== close) i++
        const token = source.slice(begin, i).trim()
        if (!token) return null
        parts.push(macros.get(token.toLowerCase()) ?? token)
      }
      skipSpace()
      if (source[i] === '#') {
        i++
        continue
      }
      return parts.join('')
    }
  }
  const skipToBoundary = (close: string) => {
    while (i < source.length) {
      const ch = source[i]
      if (ch === '{') {
        readBraced()
        continue
      }
      if (ch === ',') {
        i++
        return
      }
      if (ch === close) return
      i++
    }
  }

  while (i < source.length) {
    const at = source.indexOf('@', i)
    if (at < 0) break
    const entryStart = at
    i = at + 1
    const type = readIdent()
    if (!type) continue
    skipSpace()
    if (source[i] !== '{' && source[i] !== '(') {
      errors.push({ filePath, line: lineAt(starts, entryStart), message: '条目缺少左花括号' })
      continue
    }
    const close = source[i] === '(' ? ')' : '}'
    i++
    const lowerType = type.toLowerCase()
    if (lowerType === 'comment' || lowerType === 'preamble') {
      let depth = 1
      while (i < source.length && depth > 0) {
        if (source[i] === '{') depth++
        else if (source[i] === '}') depth--
        i++
      }
      continue
    }
    if (lowerType === 'string') {
      for (;;) {
        skipSpace()
        if (i >= source.length || source[i] === close) {
          i++
          break
        }
        if (source[i] === ',') {
          i++
          continue
        }
        const name = readFieldName()
        skipSpace()
        if (!name || source[i] !== '=') {
          skipToBoundary(close)
          continue
        }
        i++
        const value = readValue(close)
        if (value === null) {
          skipToBoundary(close)
          continue
        }
        macros.set(name.toLowerCase(), value)
      }
      continue
    }

    skipSpace()
    const keyBegin = i
    while (i < source.length && source[i] !== ',' && source[i] !== close && source[i] !== '\n') i++
    const key = source.slice(keyBegin, i).trim()
    if (!key) errors.push({ filePath, line: lineAt(starts, entryStart), message: '条目缺少引用键' })
    if (source[i] === ',') i++
    const fields: Record<string, string> = {}
    for (;;) {
      skipSpace()
      if (i >= source.length) {
        errors.push({ filePath, line: lineAt(starts, entryStart), message: '条目未闭合' })
        break
      }
      if (source[i] === close) {
        i++
        break
      }
      if (source[i] === ',') {
        i++
        continue
      }
      const fieldStart = i
      const name = readFieldName()
      skipSpace()
      if (!name || source[i] !== '=') {
        errors.push({ filePath, line: lineAt(starts, fieldStart), message: '字段格式不正确' })
        skipToBoundary(close)
        continue
      }
      i++
      const value = readValue(close)
      if (value === null) {
        errors.push({ filePath, line: lineAt(starts, fieldStart), message: `字段 ${name} 的值无法解析` })
        skipToBoundary(close)
        continue
      }
      fields[name.toLowerCase()] = value
    }
    entries.push(toEntry(key, lowerType, fields, filePath, lineAt(starts, entryStart), entryStart, i))
  }
  return { entries, errors }
}

function toEntry(
  key: string, type: string, fields: Record<string, string>,
  filePath: string, line: number, start: number, end: number,
): BibEntry {
  const authors = (fields.author ?? '')
    .split(/\s+and\s+/i)
    .map((author) => author.trim())
    .filter(Boolean)
  return {
    key,
    type,
    fields,
    title: stripMarkup(fields.title ?? ''),
    authors,
    year: (fields.year ?? '').trim(),
    venue: stripMarkup(fields.journal ?? fields.booktitle ?? fields.howpublished ?? fields.publisher ?? ''),
    filePath,
    line,
    start,
    end,
  }
}

/** 解析 .tex 中的 \bibitem（thebibliography 环境）。 */
export function parseBibitems(source: string, filePath: string): BibEntry[] {
  const starts = lineStarts(source)
  const entries: BibEntry[] = []
  for (const match of source.matchAll(BIBITEM_RE)) {
    const key = match[1].trim()
    if (!key) continue
    const start = match.index ?? 0
    entries.push(toEntry(key, 'bibitem', {}, filePath, lineAt(starts, start), start, start + match[0].length))
  }
  return entries
}

/** 收集项目全部 .bib 与 \bibitem 条目。 */
export function collectBibEntries(files: ProjectFile[]): { entries: BibEntry[]; errors: BibParseError[] } {
  const entries: BibEntry[] = []
  const errors: BibParseError[] = []
  for (const file of files) {
    if (file.path.toLowerCase().endsWith('.bib')) {
      const parsed = parseBibtex(file.content, file.path)
      entries.push(...parsed.entries)
      errors.push(...parsed.errors)
    } else if (file.path.toLowerCase().endsWith('.tex')) {
      entries.push(...parseBibitems(file.content, file.path))
    }
  }
  return { entries, errors }
}

const TAG_RE = /<[^>]*>/g

export function stripMarkup(value: string): string {
  return value
    .replace(TAG_RE, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** 用于去重的标题规范化：小写、去花括号与标点、压缩空白。 */
export function normalizeTitle(title: string): string {
  return stripMarkup(title)
    .toLowerCase()
    .replace(/[{}]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function arxivBaseId(value: string): string {
  return value.trim().replace(ARXIV_VERSION_RE, '')
}

export type ConflictCandidate = {
  doi?: string
  arxivId?: string
  title?: string
  key?: string
}

/** 在现有条目里查重复：DOI 小写、arXiv 去版本、标题规范化、引用键精确。 */
export function findBibConflicts(entries: BibEntry[], candidate: ConflictCandidate): BibConflict[] {
  const found = new Map<string, BibConflict>()
  const rank: Record<BibConflictKind, number> = { doi: 4, arxiv: 3, title: 2, citekey: 1 }
  const record = (entry: BibEntry, kind: BibConflictKind) => {
    const id = `${entry.filePath}:${entry.start}`
    const current = found.get(id)
    if (current && rank[current.kind] >= rank[kind]) return
    found.set(id, { kind, entry })
  }
  const wantedTitle = candidate.title ? normalizeTitle(candidate.title) : ''
  for (const entry of entries) {
    if (candidate.doi && entry.fields.doi && entry.fields.doi.trim().toLowerCase() === candidate.doi.trim().toLowerCase()) {
      record(entry, 'doi')
    } else if (candidate.arxivId && entry.fields.eprint && arxivBaseId(entry.fields.eprint) === arxivBaseId(candidate.arxivId)) {
      record(entry, 'arxiv')
    } else if (wantedTitle && entry.title && normalizeTitle(entry.title) === wantedTitle) {
      record(entry, 'title')
    } else if (candidate.key && entry.key.toLowerCase() === candidate.key.toLowerCase()) {
      record(entry, 'citekey')
    }
  }
  return [...found.values()]
}

/** 返回 base 或 base 加最小可用字母后缀（a…z, aa…）。 */
export function uniqueCiteKey(base: string, used: Set<string>): string {
  if (!used.has(base.toLowerCase())) return base
  for (let i = 1; ; i++) {
    let suffix = ''
    let n = i
    while (n > 0) {
      n--
      suffix = String.fromCharCode(97 + (n % 26)) + suffix
      n = Math.floor(n / 26)
    }
    const candidate = `${base}${suffix}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

/** 在目标条目闭合分隔符前插入缺失字段，保留用户原有格式；无法安全定位时返回 null。 */
export function insertMissingFields(source: string, entry: BibEntry, fields: Record<string, string>): string | null {
  if (entry.type === 'bibitem') return null
  if (entry.start < 0 || entry.end > source.length || entry.end <= entry.start) return null
  const raw = source.slice(entry.start, entry.end)
  const closeIndex = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(')'))
  if (closeIndex <= 0) return null
  const existing = new Set(Object.keys(entry.fields).map((name) => name.toLowerCase()))
  const additions = Object.entries(fields)
    .filter(([name, value]) => value.trim() !== '' && !existing.has(name.toLowerCase()))
    .map(([name, value]) => `  ${name} = {${value}}`)
  if (additions.length === 0) return source
  const insertAt = entry.start + closeIndex
  const needsComma = !/,\s*$/.test(source.slice(entry.start, insertAt))
  const prefix = needsComma ? ',\n' : '\n'
  return source.slice(0, insertAt) + prefix + additions.join(',\n') + '\n' + source.slice(insertAt)
}

/** 在文件末尾追加条目，保证空行分隔。 */
export function appendBibEntry(source: string, bibtex: string): string {
  const entry = bibtex.endsWith('\n') ? bibtex : `${bibtex}\n`
  if (!source.trim()) return entry
  return `${source.replace(/[ \t\r\n]+$/, '')}\n\n${entry}`
}

export function formatAuthors(authors: string[]): string {
  if (authors.length <= 3) return authors.join('、')
  return `${authors.slice(0, 3).join('、')} 等 ${authors.length} 人`
}
