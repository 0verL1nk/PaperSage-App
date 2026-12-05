/**
 * 词级行内 diff：给审阅卡片渲染红绿对照。
 *
 * 中文用 `Intl.Segmenter` 分词，LaTeX 命令与标点按原样切块；超长文本直接返回
 * null，由调用方退回「原文 / 改为」两段式，避免 O(n·m) 的 LCS 卡住主线程。
 */

export type DiffKind = 'equal' | 'removed' | 'added'

export interface DiffSegment {
  kind: DiffKind
  text: string
}

/** LCS 的 DP 表上限：超过就退回两段式（约 144 万格）。 */
const MAX_DIFF_TOKENS = 1200

const FALLBACK_SPLIT = /(\s+|\\[a-zA-Z]+|\\.|[{}$&_^%~]|[^\s\\{}$&_^~])/

function tokenize(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
    return Array.from(segmenter.segment(text), (item) => item.segment)
  }
  return text.split(FALLBACK_SPLIT).filter((token) => token !== '')
}

function push(segments: DiffSegment[], kind: DiffKind, text: string) {
  if (!text) return
  const last = segments[segments.length - 1]
  if (last && last.kind === kind) {
    last.text += text
    return
  }
  segments.push({ kind, text })
}

/** 超过阈值返回 null；调用方据此降级，不静默截断。 */
export function inlineDiff(oldText: string, newText: string): DiffSegment[] | null {
  if (oldText === newText) return [{ kind: 'equal', text: oldText }]

  const a = tokenize(oldText)
  const b = tokenize(newText)
  if (a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) return null

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const segments: DiffSegment[] = []
  push(segments, 'equal', a.slice(0, start).join(''))

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const n = midA.length
  const m = midB.length
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = midA[i] === midB[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      push(segments, 'equal', midA[i])
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      push(segments, 'removed', midA[i])
      i++
    } else {
      push(segments, 'added', midB[j])
      j++
    }
  }
  for (; i < n; i++) push(segments, 'removed', midA[i])
  for (; j < m; j++) push(segments, 'added', midB[j])

  push(segments, 'equal', a.slice(endA).join(''))
  return segments
}
