/**
 * 全项目秒级基础检查（纯函数，无模型）。
 *
 * 只做结构层面的硬检查：主文件识别、包含关系、悬空引用/文献键、
 * 重复标签/文献键、未引用图表与文献、缺失参考文献文件、残留占位符。
 * 所有结论标注 source='rule'，界面必须显示「规则 · 非 AI」。
 */

import { collectBibEntries, type ProjectFile } from './bibtex'
import { collectLabels } from './labels'
import { sanitizeTex } from './tex-source'

export type PreflightSeverity = 'blocking' | 'serious' | 'suggestion'

export type PreflightIssue = {
  id: string
  rule: string
  severity: PreflightSeverity
  title: string
  detail: string
  filePath?: string
  line?: number
  source: 'rule'
}

export type PreflightFile = ProjectFile

export type PreflightInput = {
  files: PreflightFile[]
  /** 服务端识别的主文件；省略时按 \documentclass 自行识别（游客态）。 */
  roots?: string[]
}

export type PreflightResult = {
  issues: PreflightIssue[]
  roots: string[]
  checkedFiles: number
  warnings: string[]
}

/** 默认模板占位文字：中文骨架 + 历史英文模板（改动前创建的项目仍是英文骨架）。 */
export const TEMPLATE_PLACEHOLDERS = [
  '论文标题',
  '作者姓名',
  '从这里开始撰写',
  'New Project',
  'Write your content here.',
]

const DOCUMENTCLASS_RE = /\\documentclass(?:\[[^\]]*\])?\s*\{[^}]+\}/
const BEGIN_DOCUMENT_RE = /\\begin\s*\{document\}/
const END_DOCUMENT_RE = /\\end\s*\{document\}/
const LABEL_RE = /\\label\s*\{([^}]+)\}/g
const REF_RE = /\\(?:ref|eqref|autoref|pageref|cref|Cref)\s*\{([^}]+)\}/g
const CITE_RE =
  /\\(?:cite|citep|citet|citealp|citealt|citeauthor|citeyear|citeyearpar|citenum|nocite|parencite|textcite|autocite|footcite|smartcite|supercite|fullcite|Cite|Citep|Citet|Autocite|Textcite|Parencite|parencites|textcites|autocites)\*?(?:\[[^\]]*\]\s*){0,2}\{([^}]+)\}/g
const BIB_DECL_RE = /\\(addbibresource|bibliography)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g
const INCLUDE_RE = /\\(?:input|include|subfile)\s*\{([^}]+)\}/g
const ENVIRONMENT_RE = /\\begin\{(figure|table)\*?\}([\s\S]*?)\\end\{\1\*?\}/g
const PLACEHOLDER_RE = /\b(?:TODO|FIXME|XXX)\b/g

export function normalizePreflightPath(raw: string): string {
  let p = raw.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  while (p.startsWith('./')) p = p.slice(2)
  p = p.replace(/^\/+/, '')
  return p
}

function includePath(raw: string): string {
  const p = normalizePreflightPath(raw)
  return /\.[a-z0-9]+$/i.test(p) ? p : `${p}.tex`
}

function dirOf(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  return index < 0 ? '' : filePath.slice(0, index)
}

function resolveBibPath(fromFile: string, declared: string): string {
  const target = declared.trim().replace(/\\/g, '/')
  if (!target) return ''
  const normalized = target.startsWith('/') ? normalizePreflightPath(target) : normalizePreflightPath(`${dirOf(fromFile)}/${target}`)
  return normalized.toLowerCase().endsWith('.bib') ? normalized : `${normalized}.bib`
}

function declaredBibs(kind: string, raw: string): string[] {
  if (kind === 'bibliography') return raw.split(',').map((item) => item.trim()).filter(Boolean)
  return [raw.trim()].filter(Boolean)
}


/** 项目声明的 .bib 文件（相对项目根，已补 .bib 后缀）。 */
export function declaredBibFiles(files: PreflightFile[]): string[] {
  const declared = new Set<string>()
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    const content = sanitizeTex(file.content)
    for (const match of content.matchAll(BIB_DECL_RE)) {
      for (const raw of declaredBibs(match[1], match[2])) {
        const resolved = resolveBibPath(file.path, raw)
        if (resolved) declared.add(resolved)
      }
    }
  }
  return [...declared]
}

function lineAt(content: string, index: number): number {
  return content.slice(0, index).split('\n').length
}

function issue(
  rule: string,
  severity: PreflightSeverity,
  title: string,
  detail: string,
  filePath?: string,
  line?: number,
): PreflightIssue {
  return {
    id: `${rule}:${filePath ?? ''}:${line ?? 0}:${title}`,
    rule,
    severity,
    title,
    detail,
    filePath,
    line,
    source: 'rule',
  }
}

/** 对项目快照跑一遍基础检查；不做任何语义判断。 */
export function runPreflight(input: PreflightInput): PreflightResult {
  const files = input.files.map((f) => ({ path: normalizePreflightPath(f.path), content: f.content }))
  const byPath = new Map(files.map((f) => [f.path, f]))
  const issues: PreflightIssue[] = []
  const warnings: string[] = []
  const sanitizedByPath = new Map(files.map((f) => [f.path, sanitizeTex(f.content)]))

  const roots = input.roots?.length
    ? input.roots.map(normalizePreflightPath)
    : files.filter((f) => DOCUMENTCLASS_RE.test(sanitizedByPath.get(f.path) ?? '')).map((f) => f.path).sort()
  const defaultRoot = roots[0]

  if (roots.length === 0) {
    issues.push(
      issue('no-root', 'blocking', '没有找到论文主文件', '项目中没有包含 \\documentclass 的 .tex 文件；请确认主文件已上传，或把它加入项目。'),
    )
  } else if (roots.length > 1) {
    issues.push(
      issue('multiple-roots', 'suggestion', '存在多个主文件候选', `发现 ${roots.length} 个主文件，当前按 ${defaultRoot} 检查。`, defaultRoot),
    )
  }

  if (defaultRoot) {
    const rootContent = sanitizedByPath.get(defaultRoot) ?? ''
    if (!BEGIN_DOCUMENT_RE.test(rootContent) || !END_DOCUMENT_RE.test(rootContent)) {
      issues.push(
        issue(
          'document-structure',
          'blocking',
          '主文件缺少正文起止标记',
          `主文件 ${defaultRoot} 缺少 \\begin{document} 或 \\end{document}，编译会失败。`,
          defaultRoot,
        ),
      )
    }
  }

  // 包含关系：从主文件递归（无主文件时从全部 .tex 的声明里收集）。
  const included = new Set<string>()
  const visited = new Set<string>()
  const walk = (filePath: string, trail: string[]) => {
    if (visited.has(filePath)) return
    visited.add(filePath)
    const content = sanitizedByPath.get(filePath)
    if (content === undefined) return
    for (const match of content.matchAll(INCLUDE_RE)) {
      const target = includePath(match[1])
      included.add(target)
      const line = lineAt(content, match.index ?? 0)
      if (!byPath.has(target)) {
        issues.push(
          issue('missing-include', 'blocking', '引用的章节文件不存在', `${filePath} 第 ${line} 行引用了 ${target}，但项目里没有这个文件。`, filePath, line),
        )
        continue
      }
      if (trail.includes(target)) {
        issues.push(issue('include-cycle', 'serious', '章节文件循环引用', `${filePath} 与 ${target} 相互引用，检查与编译都可能异常。`, filePath, line))
        continue
      }
      walk(target, [...trail, target])
    }
  }
  if (roots.length) {
    for (const root of roots) walk(root, [root])
  } else {
    for (const file of files) {
      if (!file.path.toLowerCase().endsWith('.tex')) continue
      for (const match of (sanitizedByPath.get(file.path) ?? '').matchAll(INCLUDE_RE)) included.add(includePath(match[1]))
    }
  }

  // 标签与引用
  const labels = collectLabels(files)
  for (const [name, occurrences] of labels) {
    if (occurrences.length > 1) {
      issues.push(
        issue(
          'duplicate-label',
          'serious',
          '标签重复定义',
          `\\label{${name}} 在 ${occurrences.map((o) => `${o.filePath}:${o.line}`).join('、')} 重复出现，交叉引用会指向错误位置。`,
          occurrences[1].filePath,
          occurrences[1].line,
        ),
      )
    }
  }

  const referenced = new Set<string>()
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    const content = sanitizedByPath.get(file.path) ?? ''
    for (const match of content.matchAll(REF_RE)) {
      for (const name of match[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        referenced.add(name)
        if (!labels.has(name)) {
          issues.push(
            issue('dangling-ref', 'serious', '引用了不存在的标签', `\\ref{${name}} 找不到对应的 \\label，编译后会出现「??」。`, file.path, lineAt(content, match.index ?? 0)),
          )
        }
      }
    }
  }

  // 图表标签未被正文引用
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    const content = sanitizedByPath.get(file.path) ?? ''
    for (const env of content.matchAll(ENVIRONMENT_RE)) {
      for (const label of (env[2] ?? '').matchAll(LABEL_RE)) {
        if (!referenced.has(label[1])) {
          const inner = env[0].indexOf(label[0])
          const offset = (env.index ?? 0) + (inner >= 0 ? inner : 0)
          issues.push(
            issue('unreferenced-float', 'suggestion', '图表没有被正文引用', `${file.path} 中的 ${label[1]} 没有在正文里被 \\ref 引用，答辩时容易被问「这个图表说明了什么」。`, file.path, lineAt(content, offset)),
          )
        }
      }
    }
  }

  // 参考文献声明与条目
  const declared = new Set(declaredBibFiles(files))
  for (const declaredFile of declared) {
    if (!byPath.has(declaredFile)) {
      issues.push(issue('missing-bib-file', 'serious', '参考文献文件不存在', `正文声明了 ${declaredFile}，但项目里没有这个文件。`))
    }
  }

  const parsedBib = collectBibEntries(files)
  const bibEntries = parsedBib.entries
  const bibKeyPositions = new Map<string, string[]>()
  for (const entry of bibEntries) {
    const lower = entry.key.toLowerCase()
    const list = bibKeyPositions.get(lower) ?? []
    list.push(`${entry.filePath}:${entry.line}`)
    bibKeyPositions.set(lower, list)
  }
  for (const [, positions] of bibKeyPositions) {
    if (positions.length < 2) continue
    issues.push(issue('duplicate-citekey', 'serious', '文献键重复', `${positions.join('、')} 定义了同一个文献键，编译时只会用其中一个。`))
  }

  for (const error of parsedBib.errors) {
    issues.push(
      issue('bib-parse-error', 'suggestion', '文献格式有问题', `${error.filePath} 第 ${error.line} 行：${error.message}。这一条不会参与检查与合并。`, error.filePath, error.line),
    )
  }

  const citedKeys = new Set<string>()
  let nociteAll = false
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    const content = sanitizedByPath.get(file.path) ?? ''
    for (const match of content.matchAll(CITE_RE)) {
      for (const key of match[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        if (key === '*') {
          nociteAll = true
          continue
        }
        citedKeys.add(key)
      }
    }
  }

  const hasBibSource = bibEntries.length > 0 || files.some((file) => file.path.toLowerCase().endsWith('.bib'))
  if (!hasBibSource) {
    const citeProbe = new RegExp(CITE_RE.source)
    const citesWithoutBib = files.some((file) => file.path.toLowerCase().endsWith('.tex') && citeProbe.test(sanitizedByPath.get(file.path) ?? ''))
    if (citesWithoutBib) {
      const first = files.find((file) => file.path.toLowerCase().endsWith('.tex'))
      issues.push(issue('no-bibliography', 'serious', '缺少参考文献入口', `${first?.path ?? '项目'} 使用了引用命令，但项目里没有 .bib 文件或文献表。`, first?.path))
    }
  } else {
    for (const file of files) {
      if (!file.path.toLowerCase().endsWith('.tex')) continue
      const content = sanitizedByPath.get(file.path) ?? ''
      for (const match of content.matchAll(CITE_RE)) {
        for (const key of match[1].split(',').map((s) => s.trim()).filter(Boolean)) {
          if (key === '*') continue
          const known = bibEntries.some((entry) => entry.key === key)
          if (!known) {
            issues.push(
              issue('dangling-cite', 'serious', '引用了不存在的文献键', `\\cite{${key}} 在参考文献里找不到，编译后会出现「?」。`, file.path, lineAt(content, match.index ?? 0)),
            )
          }
        }
      }
    }

    if (!nociteAll && declared.size > 0) {
      for (const entry of bibEntries) {
        if (!declared.has(entry.filePath) || citedKeys.has(entry.key)) continue
        issues.push(
          issue(
            'uncited-entry',
            'suggestion',
            '文献没有被正文引用',
            `${entry.filePath} 里的 ${entry.key} 没有在正文里出现。如果只是备用资料，可以在正文里加 \\nocite{${entry.key}}；否则请补上引用或删掉它。`,
            entry.filePath,
            entry.line,
          ),
        )
      }
    }
  }

  // 占位符与待办
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.tex')) continue
    const content = sanitizedByPath.get(file.path) ?? ''
    for (const match of content.matchAll(PLACEHOLDER_RE)) {
      issues.push(
        issue('todo-marker', 'suggestion', '残留待办标记', `${file.path} 里还有 ${match[0]}，交稿前请处理。`, file.path, lineAt(content, match.index ?? 0)),
      )
    }
    for (const placeholder of TEMPLATE_PLACEHOLDERS) {
      const index = content.indexOf(placeholder)
      if (index >= 0) {
        issues.push(
          issue('template-placeholder', 'suggestion', '残留模板占位文字', `${file.path} 里还有「${placeholder}」，请替换成真实内容。`, file.path, lineAt(content, index)),
        )
      }
    }
    if (!content.trim() && included.has(file.path)) {
      issues.push(issue('empty-included-file', 'suggestion', '章节文件为空', `${file.path} 被主文件引用，但内容为空。`, file.path))
    }
  }

  issues.sort((a, b) => (a.filePath ?? '').localeCompare(b.filePath ?? '') || (a.line ?? 0) - (b.line ?? 0))
  if (files.length === 0) warnings.push('项目里还没有 .tex 文件。')
  return { issues, roots, checkedFiles: files.length, warnings }
}
