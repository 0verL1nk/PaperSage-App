/**
 * 编辑器里的 \cite / \ref 补全（纯函数，无 React 依赖）。
 *
 * 输入是光标所在的当前行前缀与项目快照，输出 Monaco 可直接消费的建议。
 */

import type { BibEntry } from './bibtex'
import { stripLatexComments, stripVerbatim } from './preflight'

export type CitationContext = {
  kind: 'cite' | 'ref'
  replaceStart: number
  prefix: string
}

const REF_LOWER = new Set(['ref', 'eqref', 'autoref', 'pageref', 'cref'])

// 长度降序，保证 \citeyearpar 不会先被 \citeyear 吃掉；首字母大写变体即 biblatex 的 \Cite 系列。
const COMMAND_RE =
  /\\(citeyearpar|Citeyearpar|citeauthor|Citeauthor|citeyear|Citeyear|parencite|Parencite|textcite|Textcite|autocite|Autocite|footcite|Footcite|smartcite|Smartcite|supercite|Supercite|fullcite|Fullcite|citealp|Citealp|citealt|Citealt|autoref|pageref|citep|Citep|citet|Citet|eqref|cref|Cref|cite|Cite|ref)\*?(?:\s*\[[^\]]*\]){0,2}\s*$/

function commentStart(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '%') continue
    let backslashes = 0
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++
    if (backslashes % 2 === 0) return i
  }
  return -1
}

export function detectCitationContext(lineBeforeCursor: string): CitationContext | null {
  if (commentStart(lineBeforeCursor) >= 0) return null

  const open = lineBeforeCursor.lastIndexOf('{')
  if (open < 0) return null
  if (lineBeforeCursor.indexOf('}', open) >= 0) return null

  const command = COMMAND_RE.exec(lineBeforeCursor.slice(0, open))
  if (!command) return null

  const argStart = open + 1
  const comma = lineBeforeCursor.lastIndexOf(',')
  const replaceStart = comma >= argStart ? comma + 1 : argStart

  return {
    kind: REF_LOWER.has(command[1].toLowerCase()) ? 'ref' : 'cite',
    replaceStart,
    prefix: lineBeforeCursor.slice(replaceStart),
  }
}

export type CiteCandidate = {
  key: string
  title: string
  author: string
  year: string
  filePath: string
  line: number
}

export type LabelCandidate = {
  label: string
  kind: 'figure' | 'table' | 'equation' | 'section' | 'other'
  title: string
  filePath: string
  line: number
}

export function citeCandidatesFromEntries(entries: BibEntry[]): CiteCandidate[] {
  return entries.map((entry) => ({
    key: entry.key,
    title: entry.fields.title ?? '',
    author: entry.fields.author ?? '',
    year: entry.fields.year ?? '',
    filePath: entry.filePath,
    line: entry.line,
  }))
}

const ENV_KIND: Record<string, LabelCandidate['kind']> = {
  figure: 'figure',
  'figure*': 'figure',
  table: 'table',
  'table*': 'table',
  equation: 'equation',
  'equation*': 'equation',
  align: 'equation',
  'align*': 'equation',
  gather: 'equation',
  'gather*': 'equation',
  multline: 'equation',
  'multline*': 'equation',
}

const TOKEN_RE = /\\(begin|end)\s*\{([^}]+)\}|\\label\s*\{([^}]+)\}/g
const CAPTION_RE = /\\caption\*?(?:\s*\[[^\]]*\])?\s*\{/g
const SECTION_RE = /\\(?:subsubsection|subsection|section|chapter)\*?(?:\s*\[[^\]]*\])?\s*\{/g

function lineAt(content: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++
  return line
}

function matchBrace(content: string, open: number): number {
  let depth = 0
  for (let i = open; i < content.length; i++) {
    if (content[i] === '{') depth++
    else if (content[i] === '}') {
      depth--
      if (depth === 0) return i
      if (depth < 0) return -1
    }
  }
  return -1
}

/** 取 [from, before) 内最后一个匹配命令的 {...} 内容。 */
function lastGroup(content: string, re: RegExp, from: number, before: number): string | null {
  let result: string | null = null
  for (const match of content.matchAll(re)) {
    const index = match.index ?? 0
    if (index < from || index >= before) continue
    const open = index + match[0].length - 1
    const close = matchBrace(content, open)
    if (close < 0) continue
    result = content.slice(open + 1, close)
  }
  return result
}

function labelsIn(filePath: string, raw: string): LabelCandidate[] {
  const content = stripLatexComments(stripVerbatim(raw))
  const stack: { name: string; begin: number }[] = []
  const out: LabelCandidate[] = []

  for (const token of content.matchAll(TOKEN_RE)) {
    const index = token.index ?? 0
    if (token[1] === 'begin') {
      stack.push({ name: token[2], begin: index })
      continue
    }
    if (token[1] === 'end') {
      const at = stack.map((frame) => frame.name).lastIndexOf(token[2])
      if (at >= 0) stack.splice(at)
      continue
    }

    const label = token[3]
    if (!label) continue

    let kind: LabelCandidate['kind'] = 'other'
    let floatBegin = -1
    for (let i = stack.length - 1; i >= 0; i--) {
      const envKind = ENV_KIND[stack[i].name]
      if (envKind) {
        kind = envKind
        floatBegin = stack[i].begin
        break
      }
    }

    let title = ''
    if (floatBegin >= 0) {
      const caption = lastGroup(content, CAPTION_RE, floatBegin, index)
      if (caption !== null) title = caption.trim().slice(0, 80)
    }
    if (!title) {
      const section = lastGroup(content, SECTION_RE, 0, index)
      if (section !== null) {
        title = section.trim().slice(0, 80)
        if (kind === 'other') kind = 'section'
      }
    }

    out.push({ label, kind, title, filePath, line: lineAt(content, index) })
  }

  return out
}

export function collectLabelCandidates(
  files: Array<{ path: string; content: string }>,
  current?: { path: string; content: string },
): LabelCandidate[] {
  const out: LabelCandidate[] = []
  const seen = new Set<string>()

  if (current) {
    for (const candidate of labelsIn(current.path, current.content)) {
      if (seen.has(candidate.label)) continue
      seen.add(candidate.label)
      out.push(candidate)
    }
  }

  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))
  for (const file of sorted) {
    for (const candidate of labelsIn(file.path, file.content)) {
      if (seen.has(candidate.label)) continue
      seen.add(candidate.label)
      out.push(candidate)
    }
  }

  return out
}

const KIND_ZH: Record<LabelCandidate['kind'], string> = {
  figure: '图',
  table: '表',
  equation: '公式',
  section: '章节',
  other: '标签',
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

export function citeSuggestion(c: CiteCandidate): {
  label: string
  detail: string
  insertText: string
  filterText: string
  sortText: string
} {
  const parts: string[] = []
  const title = truncate(c.title.trim(), 72)
  if (title) parts.push(title)

  const author = c.author.trim()
  const year = c.year.trim()
  if (author && year) parts.push(`${author} (${year})`)
  else if (author) parts.push(author)
  else if (year) parts.push(`(${year})`)

  return {
    label: c.key,
    detail: parts.join(' · '),
    insertText: c.key,
    filterText: `${c.key} ${c.title} ${c.author} ${c.year}`,
    sortText: c.key.toLowerCase(),
  }
}

export function labelSuggestion(l: LabelCandidate): {
  label: string
  detail: string
  insertText: string
  filterText: string
  sortText: string
} {
  return {
    label: l.label,
    detail: `${KIND_ZH[l.kind]} · ${l.title} · ${l.filePath}:${l.line}`,
    insertText: l.label,
    filterText: `${l.label} ${l.title} ${l.filePath}`,
    sortText: l.label.toLowerCase(),
  }
}
