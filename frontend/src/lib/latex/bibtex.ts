/**
 * 轻量 BibTeX 解析与合并（纯函数，无依赖）。
 *
 * 只服务于文献去重、补全和体检：解析容错优先，坏条目标记 broken 而不是抛错；
 * 真正的编译仍由 BibTeX 完成。
 */

export type BibEntry = {
  key: string
  type: string
  fields: Record<string, string>
  raw: string
  filePath: string
  line: number
  start: number
  end: number
  broken: boolean
}

const ENTRY_HEADER_RE = /@\s*([A-Za-z][A-Za-z0-9_-]*)\s*\{/y
const SKIPPED_TYPES = new Set(['string', 'comment', 'preamble'])

function lineAt(content: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++
  return line
}

/** 从 open（'{' 的位置）起找配对的 '}'；limit 之后视为未闭合。 */
function matchBrace(content: string, open: number, limit = content.length): number {
  let depth = 0
  for (let i = open; i < limit; i++) {
    if (content[i] === '{') depth++
    else if (content[i] === '}') {
      depth--
      if (depth === 0) return i
      if (depth < 0) return -1
    }
  }
  return -1
}

function findQuoteEnd(content: string, open: number, limit: number): number {
  for (let i = open + 1; i < limit; i++) {
    if (content[i] !== '"') continue
    let backslashes = 0
    for (let j = i - 1; j > open && content[j] === '\\'; j--) backslashes++
    if (backslashes % 2 === 0) return i
  }
  return -1
}

type ParsedBody = { key: string; fields: Record<string, string>; broken: boolean }

function parseEntryBody(content: string, from: number, to: number, unterminated: boolean): ParsedBody | null {
  let broken = unterminated
  let i = from
  while (i < to && /\s/.test(content[i])) i++
  const keyStart = i
  while (i < to && content[i] !== ',') i++
  const key = content.slice(keyStart, i).trim()
  if (!key || /[\s{},]/.test(key)) return null
  if (i >= to) return { key, fields: {}, broken }

  const fields: Record<string, string> = {}
  i++ // skip ','
  while (i < to) {
    while (i < to && /[\s,]/.test(content[i])) i++
    if (i >= to) break

    const nameStart = i
    while (i < to && content[i] !== '=' && content[i] !== ',' && content[i] !== '}') i++
    const name = content.slice(nameStart, i).trim().toLowerCase()
    if (content[i] !== '=') {
      broken = true
      if (i < to && content[i] === ',') i++
      continue
    }
    i++ // skip '='
    if (!name || !/^[a-z][a-z0-9_-]*$/i.test(name)) broken = true

    while (i < to && /\s/.test(content[i])) i++
    let value = ''
    if (content[i] === '{') {
      const close = matchBrace(content, i, to)
      if (close < 0) {
        broken = true
        value = content.slice(i + 1, to).trim()
        i = to
      } else {
        value = content.slice(i + 1, close)
        i = close + 1
      }
    } else if (content[i] === '"') {
      const close = findQuoteEnd(content, i, to)
      if (close < 0) {
        broken = true
        value = content.slice(i + 1, to).trim()
        i = to
      } else {
        value = content.slice(i + 1, close)
        i = close + 1
      }
    } else {
      const start = i
      while (i < to && content[i] !== ',') i++
      value = content.slice(start, i).trim()
    }

    if (name) fields[name] = value
    // 容忍值后面的少量杂项（如 # 拼接），统一推进到下一个顶层逗号。
    while (i < to && content[i] !== ',') i++
    if (i < to) i++
  }

  return { key, fields, broken }
}

export function parseBibEntries(filePath: string, content: string): BibEntry[] {
  const entries: BibEntry[] = []
  let i = 0

  while (i < content.length) {
    const at = content.indexOf('@', i)
    if (at < 0) break

    ENTRY_HEADER_RE.lastIndex = at
    const header = ENTRY_HEADER_RE.exec(content)
    if (!header) {
      i = at + 1
      continue
    }

    const open = at + header[0].length - 1
    const close = matchBrace(content, open)
    const type = header[1].toLowerCase()

    if (SKIPPED_TYPES.has(type)) {
      i = close < 0 ? content.length : close + 1
      continue
    }

    const end = close < 0 ? content.length : close + 1
    const body = parseEntryBody(content, open + 1, close < 0 ? content.length : close, close < 0)
    if (body) {
      entries.push({
        key: body.key,
        type,
        fields: body.fields,
        raw: content.slice(at, end),
        filePath,
        line: lineAt(content, at),
        start: at,
        end,
        broken: body.broken,
      })
    }
    i = end
  }

  return entries
}

/** 标题归一化：去花括号与 LaTeX 命令、小写、去标点、压缩空白。 */
export function normalizeBibTitle(title: string): string {
  return title
    .replace(/[{}]/g, '')
    .replace(/\\[A-Za-z]+/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function bibEntryDoi(entry: BibEntry): string {
  return (entry.fields.doi ?? '').trim().toLowerCase()
}

function cleanArxiv(value: string): string {
  return value.trim().replace(/^arxiv:/i, '').replace(/v\d+$/i, '').trim()
}

export function bibEntryArxiv(entry: BibEntry): string {
  const eprint = (entry.fields.eprint ?? '').trim()
  if (eprint) return cleanArxiv(eprint)

  const doi = bibEntryDoi(entry)
  if (doi.startsWith('arxiv:')) return cleanArxiv(doi)
  const pdfDoi = /^10\.48550\/arxiv\.(.+)$/.exec(doi)
  if (pdfDoi) return cleanArxiv(pdfDoi[1])
  return ''
}

export function isValidCiteKey(key: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_:.+/-]*$/.test(key)
}

export function suggestCiteKey(base: string, taken: Set<string>): string {
  const cleaned = base.replace(/[^A-Za-z0-9_:.+/-]/g, '').replace(/^[^A-Za-z0-9]+/, '')
  const stem = cleaned || 'ref'
  if (!taken.has(stem)) return stem
  for (let i = 0; i < 26; i++) {
    const candidate = `${stem}${String.fromCharCode(97 + i)}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem}z`
}

export function findBibDuplicate(
  entries: BibEntry[],
  candidate: { key: string; title: string; doi?: string; arxiv?: string },
): { entry: BibEntry; reason: 'doi' | 'arxiv' | 'title' | 'key' } | null {
  const doi = (candidate.doi ?? '').trim().toLowerCase()
  if (doi) {
    const entry = entries.find((item) => bibEntryDoi(item) === doi)
    if (entry) return { entry, reason: 'doi' }
  }

  const arxiv = cleanArxiv(candidate.arxiv ?? '').toLowerCase()
  if (arxiv) {
    const entry = entries.find((item) => bibEntryArxiv(item).toLowerCase() === arxiv)
    if (entry) return { entry, reason: 'arxiv' }
  }

  const title = normalizeBibTitle(candidate.title ?? '')
  if (title) {
    const entry = entries.find((item) => {
      const other = normalizeBibTitle(item.fields.title ?? '')
      return other !== '' && other === title
    })
    if (entry) return { entry, reason: 'title' }
  }

  const key = candidate.key.trim()
  if (key) {
    const entry = entries.find((item) => item.key === key)
    if (entry) return { entry, reason: 'key' }
  }

  return null
}

function detectIndent(raw: string): string {
  const lines = raw.split('\n').slice(1)
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('}')) continue
    return /^[ \t]*/.exec(line)?.[0] ?? '  '
  }
  return '  '
}

export function mergeBibEntry(
  content: string,
  entry: BibEntry,
  fields: Record<string, string>,
): { content: string; added: string[] } | null {
  if (entry.broken) return null
  if (entry.start < 0 || entry.end > content.length || entry.end <= entry.start) return null
  if (content[entry.start] !== '@' || content[entry.end - 1] !== '}') return null
  if (content.slice(entry.start, entry.end) !== entry.raw) return null

  const additions: [string, string][] = []
  for (const [rawName, value] of Object.entries(fields)) {
    const name = rawName.trim()
    if (!name) continue
    const existing = entry.fields[name.toLowerCase()]
    if (existing !== undefined && existing.trim() !== '') continue
    additions.push([name, value])
  }
  if (additions.length === 0) return { content, added: [] }

  const close = entry.end - 1
  let insertAt = close
  while (insertAt > entry.start && /\s/.test(content[insertAt - 1])) insertAt--

  const last = content[insertAt - 1]
  const comma = last === ',' || last === '{' ? '' : ','
  const eol = entry.raw.includes('\r\n') ? '\r\n' : '\n'
  const indent = detectIndent(entry.raw)
  const block = additions.map(([name, value]) => `${indent}${name} = {${value}}`).join(`,${eol}`)
  const next =
    content.slice(0, insertAt) +
    comma +
    eol +
    block +
    content.slice(insertAt, close) +
    content.slice(close)

  return { content: next, added: additions.map(([name]) => name) }
}
