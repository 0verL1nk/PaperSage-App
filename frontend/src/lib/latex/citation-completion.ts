/**
 * 撰写页引用补全的纯函数：识别 \cite/\ref 上下文并构造候选。
 * 网络与快照由页面负责；这里不读文件、不请求后端。
 */

import type { BibEntry } from './bibtex'
import { scanTextLabels, type LabelOccurrence } from './labels'

export type CitationContext = {
  kind: 'cite' | 'ref'
  /** 光标前当前 key 的已输入前缀（用于测试与调试） */
  prefix: string
  /** 替换范围在行内的 0 基起始偏移 */
  replaceStart: number
}

export type CompletionCandidate = {
  label: string
  detail: string
  description: string
  filterText: string
  documentation?: string
}

const CITE_TRIGGER =
  /\\(?:cite|citep|citet|citealp|citealt|citeauthor|citeyear|citeyearpar|citenum|nocite|parencite|textcite|autocite|footcite|smartcite|supercite|fullcite|Cite|Citep|Citet|Autocite|Textcite|Parencite|parencites|textcites|autocites)\*?(?:\[[^\]]*\]\s*){0,2}\{([^}]*)$/
const REF_TRIGGER =
  /\\(?:ref|eqref|pageref|autoref|cref|Cref|vref|nameref|labelcref|subref|Vref)\*?\{([^}]*)$/

const KIND_LABEL: Record<string, string> = {
  figure: '图',
  table: '表',
  equation: '公式',
  section: '章节',
}

function hasComment(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '%') continue
    let backslashes = 0
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++
    if (backslashes % 2 === 0) return true
  }
  return false
}

function contextFrom(content: string, line: string, kind: 'cite' | 'ref'): CitationContext {
  const contentStart = line.length - content.length
  const lastComma = content.lastIndexOf(',')
  const raw = content.slice(lastComma + 1)
  const trimmed = raw.trimStart()
  return {
    kind,
    prefix: trimmed.trim(),
    replaceStart: contentStart + lastComma + 1 + (raw.length - trimmed.length),
  }
}

/** 识别光标所在的 \cite / \ref 补全上下文；注释行与 `\\cite` 不触发。 */
export function detectCitationContext(lineBeforeCursor: string): CitationContext | null {
  if (hasComment(lineBeforeCursor)) return null
  const cite = CITE_TRIGGER.exec(lineBeforeCursor)
  if (cite && lineBeforeCursor[cite.index - 1] !== '\\') {
    return contextFrom(cite[1] ?? '', lineBeforeCursor, 'cite')
  }
  const ref = REF_TRIGGER.exec(lineBeforeCursor)
  if (ref && lineBeforeCursor[ref.index - 1] !== '\\') {
    return contextFrom(ref[1] ?? '', lineBeforeCursor, 'ref')
  }
  return null
}

export function buildCiteCandidates(entries: BibEntry[]): CompletionCandidate[] {
  return entries.map((entry) => {
    const author = entry.authors[0] ?? ''
    const detail = [author, entry.year ? `(${entry.year})` : ''].filter(Boolean).join(' ')
    return {
      label: entry.key,
      detail,
      description: [entry.title, entry.venue].filter(Boolean).join(' · '),
      filterText: `${entry.key} ${entry.title} ${entry.authors.join(' ')}`,
    }
  })
}

export function buildRefCandidates(labels: LabelOccurrence[]): CompletionCandidate[] {
  return labels.map((label) => ({
    label: label.key,
    detail: `${KIND_LABEL[label.kind] ?? '标签'}${label.context ? ` · ${label.context}` : ''}`,
    description: `${label.filePath}:${label.line}`,
    filterText: `${label.key} ${label.context}`,
  }))
}

/** 项目标签与当前 buffer 合并；同 key 以当前 buffer 为准（刚写的 label 立即可用）。 */
export function mergeBufferLabels(labels: LabelOccurrence[], bufferText: string): LabelOccurrence[] {
  const byKey = new Map(labels.map((label) => [label.key, label]))
  for (const label of scanTextLabels(bufferText, '当前文件')) byKey.set(label.key, label)
  return [...byKey.values()]
}
