/**
 * \label 扫描：类型（图/表/公式/章节）与上下文（最近 caption 或标题）。
 * 基础检查与撰写页补全共用，避免两套规则漂移。
 */

import type { ProjectFile } from './bibtex'
import { sanitizeTex } from './tex-source'

export type LabelKind = 'figure' | 'table' | 'equation' | 'section'

export type LabelOccurrence = {
  key: string
  kind: LabelKind
  context: string
  filePath: string
  line: number
}

const SCAN_RE =
  /\\(begin|end)\s*\{([^}]*)\}|\\(label|ref|eqref|pageref|autoref|cref|Cref|vref|nameref|labelcref|subref|Vref)\*?\{([^}]*)\}|\\(caption|part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]*)\}/g

const HEADING_COMMANDS = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph'])

function lineAt(content: string, index: number): number {
  return content.slice(0, index).split('\n').length
}

function labelKind(envStack: string[]): LabelKind {
  for (let i = envStack.length - 1; i >= 0; i--) {
    switch (envStack[i]) {
      case 'figure':
      case 'figure*':
        return 'figure'
      case 'table':
      case 'table*':
        return 'table'
      case 'equation':
      case 'equation*':
      case 'align':
      case 'align*':
      case 'gather':
      case 'gather*':
      case 'multline':
      case 'multline*':
      case 'eqnarray':
      case 'eqnarray*':
      case 'displaymath':
      case 'math':
        return 'equation'
    }
  }
  return 'section'
}

function truncate(value: string, limit: number): string {
  const runes = [...value]
  return runes.length <= limit ? value : `${runes.slice(0, limit).join('')}…`
}

/** 扫描一段 .tex 里的 \label，带环境类型与最近标题/caption 上下文。 */
export function scanTextLabels(content: string, filePath: string): LabelOccurrence[] {
  const sanitized = sanitizeTex(content)
  const labels: LabelOccurrence[] = []
  const envStack: string[] = []
  let lastCaption = ''
  let lastHeading = ''
  for (const match of sanitized.matchAll(SCAN_RE)) {
    if (match[1]) {
      const action = match[1]
      const env = match[2] ?? ''
      if (action === 'begin') {
        envStack.push(env)
        if (env === 'figure' || env === 'figure*' || env === 'table' || env === 'table*') lastCaption = ''
      } else {
        for (let i = envStack.length - 1; i >= 0; i--) {
          if (envStack[i] === env) {
            envStack.length = i
            break
          }
        }
      }
      continue
    }
    if (match[3]) {
      if (match[3] !== 'label') continue
      const key = (match[4] ?? '').trim()
      if (!key) continue
      const kind = labelKind(envStack)
      const context = (kind === 'figure' || kind === 'table') && lastCaption ? lastCaption : lastHeading
      labels.push({
        key,
        kind,
        context: truncate(context.replace(/<[^>]*>/g, ''), 80),
        filePath,
        line: lineAt(sanitized, match.index ?? 0),
      })
      continue
    }
    if (match[5]) {
      const command = match[5]
      const title = (match[6] ?? '').trim()
      if (command === 'caption') lastCaption = title
      else if (HEADING_COMMANDS.has(command)) lastHeading = title
    }
  }
  return labels
}

/** 收集项目全部标签，按 key 分组（同 key 可能定义多次）。 */
export function collectLabels(files: ProjectFile[]): Map<string, LabelOccurrence[]> {
  const byKey = new Map<string, LabelOccurrence[]>()
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    for (const label of scanTextLabels(file.content, file.path)) {
      const list = byKey.get(label.key) ?? []
      list.push(label)
      byKey.set(label.key, list)
    }
  }
  return byKey
}
