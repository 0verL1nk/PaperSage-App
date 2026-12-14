import { parseBibEntries } from './bibtex'
import type { BibEntry } from './bibtex'
import type { ScenarioProfile } from '@/types/scenario'

/**
 * 全项目秒级确定性体检（纯函数，无模型）。
 *
 * 只做结构层面的硬检查：主文件识别、包含关系、悬空引用/文献键、
 * 重复标签、未引用图表、残留占位符。所有结论标注 source='rule'，
 * 界面必须显示「规则 · 非 AI」；语义判断一律交给真实模型。
 *
 * 扫描范围从主文件（当前编译入口）出发，按 \input / \include 依赖图谱递归；
 * 未被主文件引用的旧文件不参与统计，避免混入已废弃的章节。
 * 文献键同时认 .bib 与 .bbl 的 \bibitem：arXiv 等投稿包常只带 .bbl。
 */

/** 模板自带的占位文字（中英文骨架都算未替换）。 */
export const TEMPLATE_PLACEHOLDERS = [
  '论文标题',
  '作者姓名',
  '从这里开始撰写',
  'New Project',
  'Write your content here.',
]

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

export type PreflightFile = {
  path: string
  content: string
}

export type PreflightPlan = {
  status: string
  sections?: { id: string; title: string; filePath?: string }[]
}

export type PreflightInput = {
  files: PreflightFile[]
  /** 服务端识别的主文件；省略时按 \documentclass 自行识别（游客态）。 */
  roots?: string[]
  /**
   * 服务端结构识别给出的权威文件清单（含未进入快照的文件）。
   * 快照有大小上限，判断「文件是否存在」必须用它，不能只看快照。
   */
  filePaths?: string[]
  /** 当前项目的论文场景配置；缺省时跳过场景结构规则（配置未加载/读取失败）。 */
  profile?: ScenarioProfile | null
  /** 已采用的章节计划；没有时不做计划对齐。 */
  plan?: PreflightPlan | null
}

/** 场景结构检查的核对结果：即使通过也要在界面上可见，避免「看不见的检查」。 */
export type PreflightCheck = {
  id: string
  label: string
  /**
   * skipped：当前项目结构不适用（如旧单文件项目），不是通过也不是问题。
   * unchecked：没拿到场景档案（读取失败/未知场景），这一项没有执行，不能算通过。
   */
  status: 'pass' | 'issue' | 'skipped' | 'unchecked'
}

export type PreflightResult = {
  issues: PreflightIssue[]
  roots: string[]
  checkedFiles: number
  warnings: string[]
  /** 正文声明的 .bib 文件（已按声明文件目录解析、去重）。 */
  bibFiles: string[]
  /** 场景专属结构检查的核对结论；没有场景配置时含一条 unchecked，明确「没检查」而不是「通过」。 */
  checks: PreflightCheck[]
}

const DOCUMENTCLASS_RE = /\\documentclass(?:\[[^\]]*\])?\s*\{[^}]+\}/
const BEGIN_DOCUMENT_RE = /\\begin\s*\{document\}/
const END_DOCUMENT_RE = /\\end\s*\{document\}/
const LABEL_RE = /\\label\s*\{([^}]+)\}/g
const REF_RE = /\\(?:ref|eqref|autoref|pageref|cref|Cref)\s*\{([^}]+)\}/g
const CITE_COMMANDS =
  'citeyearpar|parencites|textcites|autocites|citeauthor|parencite|textcite|autocite|smartcite|supercite|fullcite|footcite|citealp|citealt|citeyear|nocite|citep|citet|cite|Cite|Citep|Citet'
const CITE_RE = new RegExp(String.raw`\\(?:${CITE_COMMANDS})\*?(?:\[[^\]]*\]){0,2}\s*\{([^}]+)\}`, 'g')
const CITE_TEST_RE = new RegExp(String.raw`\\(?:${CITE_COMMANDS})\*?(?:\[[^\]]*\]){0,2}\s*\{[^}]+\}`)
const BIBITEM_RE = /\\bibitem(?:\[[^\]]*\])?\s*\{([^}]+)\}/g
const BIBLIOGRAPHY_RE = /\\bibliography\s*\{([^}]+)\}/g
const ADDBIBRESOURCE_RE = /\\addbibresource\s*\{([^}]+)\}/g
const NOCITE_ALL_RE = /\\nocite\s*\{\s*\*\s*\}/
const INLINE_VERB_RE = /\\verb\*?([^A-Za-z\s])([^\n]*?)\1/g
const VERBATIM_ENV_RE = /\\begin\s*\{(verbatim\*?|Verbatim\*?|lstlisting\*?|minted|comment)\}(?:\s*\[[^\]]*\])?([\s\S]*?)\\end\s*\{\1\}/g
const INCLUDE_RE = /\\(?:input|include|subfile)\s*\{([^}]+)\}/g
const ENVIRONMENT_RE = /\\begin\{(figure|table)\*?\}([\s\S]*?)\\end\{\1\*?\}/g
const PLACEHOLDER_RE = /\b(?:TODO|FIXME|XXX)\b/g

/** 与后端 latex.StripLatexComments 相同规则：% 未被奇数个反斜杠转义时开始注释。 */
export function stripLatexComments(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] !== '%') continue
        let backslashes = 0
        for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++
        if (backslashes % 2 === 0) return line.slice(0, i)
      }
      return line
    })
    .join('\n')
}

/**
 * 把逐字环境与 \verb 内容清空（保留换行，行号不变）。
 * 先清 verbatim 再清注释：\verb|100%| 里的 % 不是注释。
 */
export function stripVerbatim(source: string): string {
  const blank = (text: string) => text.replace(/[^\n]/g, '')
  return source.replace(INLINE_VERB_RE, blank).replace(VERBATIM_ENV_RE, blank)
}

/** 扫描前的统一净化：逐字内容 → 注释。 */
function scanSource(source: string): string {
  return stripLatexComments(stripVerbatim(source))
}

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

/** 把声明中的相对路径按声明文件所在目录解析。 */
function relativeTo(filePath: string, raw: string): string {
  const slash = filePath.lastIndexOf('/')
  return normalizePreflightPath(slash < 0 ? raw : `${filePath.slice(0, slash)}/${raw}`)
}

function lineAt(content: string, index: number): number {
  return content.slice(0, index).split('\n').length
}

/** 正文声明的 .bib 文件：按声明文件所在目录解析，保留声明顺序。 */
export function bibDeclarations(filePath: string, content: string): { declared: string; line: number }[] {
  const scan = scanSource(content)
  const declarations: { declared: string; line: number }[] = []
  for (const match of scan.matchAll(BIBLIOGRAPHY_RE)) {
    const line = lineAt(scan, match.index ?? 0)
    for (const raw of match[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const name = /\.bib$/i.test(raw) ? raw : `${raw}.bib`
      declarations.push({ declared: relativeTo(filePath, name), line })
    }
  }
  for (const match of scan.matchAll(ADDBIBRESOURCE_RE)) {
    const raw = match[1].trim()
    if (!/\.bib$/i.test(raw)) continue
    declarations.push({ declared: relativeTo(filePath, raw), line: lineAt(scan, match.index ?? 0) })
  }
  return declarations
}

/** 按主文件的 \input/\include 顺序展开可读文件；缺失文件跳过。 */
function documentOrder(rootPaths: string[], byPath: Map<string, PreflightFile>): PreflightFile[] {
  const ordered: PreflightFile[] = []
  const seen = new Set<string>()
  const visit = (filePath: string) => {
    if (seen.has(filePath)) return
    seen.add(filePath)
    const file = byPath.get(filePath)
    if (!file) return
    ordered.push(file)
    for (const match of scanSource(file.content).matchAll(INCLUDE_RE)) visit(includePath(match[1]))
  }
  for (const root of rootPaths) visit(root)
  return ordered
}

const APPENDIX_RE = /\\appendix\b/

/**
 * 一级章节数只统计 \appendix 之前：附录里的 \section 不算正文体例。
 * 按文档顺序累计，遇到 \appendix 后不再看后续文件。
 */
function countTopLevelSections(ordered: PreflightFile[]): number {
  let count = 0
  for (const file of ordered) {
    const content = scanSource(file.content)
    const appendix = content.search(APPENDIX_RE)
    const body = appendix >= 0 ? content.slice(0, appendix) : content
    count += body.match(/\\section\*?\s*\{/g)?.length ?? 0
    if (appendix >= 0) break
  }
  return count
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

/**
 * 去掉注释、提示文字与章节命令后，判断文件里是否已有真实正文。
 * 只看「有没有内容」，不评价写得好不好。
 */
function hasBody(content: string, placeholders: string[]): boolean {
  let scan = stripLatexComments(stripVerbatim(content))
  for (const placeholder of placeholders) scan = scan.split(placeholder).join('')
  scan = scan
    .replace(/\\(?:sub)*section\*?\s*\{[^}]*\}/g, '')
    .replace(/\\(?:begin|end)\s*\{(?:abstract|document)\}/g, '')
    .replace(/\\(?:maketitle|tableofcontents|newpage|clearpage|noindent|textbf|bibliographystyle|bibliography)\s*(?:\{[^}]*\})?/g, '')
  return /[\p{L}\p{N}]/u.test(scan.replace(/[{}%]/g, ''))
}

/** 该 profile 会注册哪些场景规则；项目不适用时也要能说明「查过哪几条、为什么跳过」。 */
function applicableRules(profile: ScenarioProfile, plan: PreflightPlan | null | undefined): PreflightCheck[] {
  const rules: PreflightCheck[] = [{ id: 'scenario-required-file', label: '必需章节', status: 'pass' }]
  if ((profile.checks.deliveryChain ?? []).length) {
    rules.push({ id: 'scenario-delivery-chain', label: '设计—实现—测试交付链', status: 'pass' })
  }
  // 「小论文体例」只在小论文场景注册：本科没有一级章节数上限，这条规则不适用。
  if (profile.checks.maxTopLevelSections > 0) {
    rules.push({ id: 'scenario-format', label: '小论文体例', status: 'pass' })
  }
  if (plan?.status === 'adopted') {
    rules.push({ id: 'scenario-plan-align', label: '章节计划对齐', status: 'pass' })
  }
  return rules
}

/**
 * 场景结构检查：所有判据都来自 profile 数据，不写场景分支，也不产生语义结论。
 * 返回值既含问题，也含逐项核对结论，便于页面显示「查过哪几条」。
 *
 * knownPaths 是服务端给出的权威文件清单，byPath 只是文本快照：两者不一致说明
 * 快照被截断，此时只做路径级判断，不对没读到全文的文件下结论。
 */
function scenarioRules(
  texFiles: PreflightFile[],
  byPath: Map<string, PreflightFile>,
  knownPaths: Set<string>,
  profile: ScenarioProfile,
  plan: PreflightPlan | null | undefined,
  multiFile: boolean,
  sectionCount: number,
  hasBbl: boolean,
): { issues: PreflightIssue[]; checks: PreflightCheck[] } {
  const issues: PreflightIssue[] = []
  const checks: PreflightCheck[] = []
  const placeholders = [...new Set([...profile.placeholders, ...TEMPLATE_PLACEHOLDERS])]
  const required = profile.sections.filter((section) => section.required && section.filePath)
  const pathOf = (section: { filePath?: string }) => normalizePreflightPath(section.filePath ?? '')
  const unreadable = (paths: string[]) => paths.filter((path) => knownPaths.has(path) && !byPath.has(path))
  const applicable = applicableRules(profile, plan)

  // 旧项目由单文件骨架创建：按新骨架逐条报缺失只会刷屏，明确说明跳过。
  if (!multiFile) {
    return {
      issues: [issue(
        'scenario-skeleton',
        'suggestion',
        '当前项目是单文件结构',
        '项目没有按场景拆分章节文件，场景结构检查已跳过；通用检查与内容审阅不受影响。',
      )],
      checks: applicable.map((rule) => ({ ...rule, status: 'skipped' as const })),
    }
  }

  const missing = required.filter((section) => !knownPaths.has(pathOf(section)))
  if (missing.length) {
    issues.push(issue(
      'scenario-required-file',
      'serious',
      missing.length === 1 ? `缺少「${missing[0].title}」` : `缺少 ${missing.length} 个必需章节`,
      `章节结构里需要这些章节，但项目里没有：${missing.map((section) => `${section.title}（${section.filePath}）`).join('、')}。可以在写作页新建对应文件。`,
    ))
  }
  const empty = required.filter((section) => {
    const file = byPath.get(pathOf(section))
    return Boolean(file) && !hasBody(file!.content, placeholders)
  })
  if (empty.length) {
    issues.push(issue(
      'scenario-required-file',
      'suggestion',
      '章节还没有正文',
      `这些文件里只有标题或提示文字：${empty.map((section) => section.title).join('、')}。写完后重新检查即可。`,
      empty[0].filePath,
    ))
  }
  checks.push({ id: 'scenario-required-file', label: '必需章节', status: missing.length || empty.length ? 'issue' : 'pass' })

  const chain = profile.checks.deliveryChain ?? []
  if (chain.length) {
    const chainPaths = chain.map(normalizePreflightPath)
    if (unreadable(chainPaths).length) {
      checks.push({ id: 'scenario-delivery-chain', label: '设计—实现—测试交付链', status: 'skipped' })
    } else {
      const broken = chainPaths.filter((path) => {
        const file = byPath.get(path)
        return !file || !hasBody(file.content, placeholders)
      })
      if (broken.length) {
        issues.push(issue(
          'scenario-delivery-chain',
          'serious',
          '设计—实现—测试交付链',
          `这些章节文件缺失或还没有正文：${broken.join('、')}。三章要能互相对应：设计里提出的目标，实现里要有落地，测试里要有验证。`,
          broken[0],
        ))
      }
      checks.push({ id: 'scenario-delivery-chain', label: '设计—实现—测试交付链', status: broken.length ? 'issue' : 'pass' })
    }
  }

  const formatProblems: string[] = []
  const maxSections = profile.checks.maxTopLevelSections
  const formatReadable = unreadable([...knownPaths]).length === 0
  const formatApplies = applicable.some((rule) => rule.id === 'scenario-format')
  if (formatApplies && !formatReadable) {
    // 快照不完整时「缺摘要/缺参考文献」可能是误报，宁可标不适用。
    checks.push({ id: 'scenario-format', label: '小论文体例', status: 'skipped' })
  } else if (formatApplies) {
    if (maxSections > 0 && sectionCount > maxSections) {
      formatProblems.push(`当前有 ${sectionCount} 个一级章节，建议不超过 ${maxSections} 个。可以合并相近章节。`)
    }
    const joined = texFiles.map((file) => scanSource(file.content)).join('\n')
    if (profile.checks.requireAbstract && !joined.includes('\\begin{abstract}')) {
      formatProblems.push('没有找到摘要。摘要需要写清目的、方法、主要结果与结论。')
    }
    if (profile.checks.requireKeywords && !joined.includes('关键词')) {
      issues.push(issue('scenario-format', 'suggestion', '缺少关键词', '摘要后没有找到关键词。关键词用分号隔开，3–5 个即可。'))
      formatProblems.push('缺少关键词。')
    }
    if (profile.checks.requireBibliography && !hasBbl && !texFiles.some((file) => file.path.toLowerCase().endsWith('.bib'))
      && !joined.includes('\\bibitem') && !joined.includes('\\bibliography') && !joined.includes('\\addbibresource')) {
      formatProblems.push('项目里没有参考文献文件（.bib）或文献表。可以在 back/references.bib 中登记文献。')
    }
    if (formatProblems.length) {
      issues.push(issue('scenario-format', 'serious', '小论文体例', formatProblems.join(' ')))
    }
    checks.push({ id: 'scenario-format', label: '小论文体例', status: formatProblems.length ? 'issue' : 'pass' })
  }

  if (plan?.status === 'adopted') {
    const planSections = plan.sections ?? []
    const planPaths = new Set(planSections.map((section) => normalizePreflightPath(section.filePath ?? '')).filter(Boolean))
    const planTitles = new Set(planSections.map((section) => section.title))
    // 文献库不是稿件章节，章节计划里没有它是正常的。
    const manuscript = required.filter((section) => pathOf(section).toLowerCase().endsWith('.tex'))
    const missingInPlan = manuscript.filter((section) => !planPaths.has(pathOf(section)) && !planTitles.has(section.title))
    if (missingInPlan.length) {
      issues.push(issue(
        'scenario-plan-align',
        'suggestion',
        '章节计划与当前场景不一致',
        `章节计划里没有：${missingInPlan.map((section) => section.title).join('、')}。可以在准备页补充，不影响继续检查。`,
      ))
    }
    checks.push({ id: 'scenario-plan-align', label: '章节计划对齐', status: missingInPlan.length ? 'issue' : 'pass' })
  }

  return { issues, checks }
}

/** 对项目快照跑一遍确定性体检；不做任何语义判断。 */
export function runPreflight(input: PreflightInput): PreflightResult {
  const files = input.files.map((f) => ({ path: normalizePreflightPath(f.path), content: f.content }))
  const byPath = new Map(files.map((f) => [f.path, f]))
  const knownPaths = new Set(
    input.filePaths?.length ? input.filePaths.map(normalizePreflightPath) : files.map((f) => f.path),
  )
  const issues: PreflightIssue[] = []
  const warnings: string[] = []
  const checks: PreflightCheck[] = []
  const placeholderHits: { filePath: string; placeholder: string; line: number }[] = []

  const roots = input.roots?.length
    ? input.roots.map(normalizePreflightPath)
    : files.filter((f) => DOCUMENTCLASS_RE.test(scanSource(f.content))).map((f) => f.path).sort()
  const defaultRoot = roots[0]

  if (roots.length === 0) {
    issues.push(
      issue(
        'no-root',
        'blocking',
        '没有找到论文主文件',
        '项目中没有包含 \\documentclass 的 .tex 文件；请确认主文件已上传，或把它加入项目。',
      ),
    )
  } else if (roots.length > 1) {
    issues.push(
      issue('multiple-roots', 'suggestion', '存在多个主文件候选', `发现 ${roots.length} 个主文件，当前按 ${defaultRoot} 检查。`, defaultRoot),
    )
  }

  if (defaultRoot) {
    const rootContent = scanSource(byPath.get(defaultRoot)?.content ?? '')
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
  const reachable = new Set<string>()
  const walk = (filePath: string, trail: string[]) => {
    if (visited.has(filePath)) return
    visited.add(filePath)
    reachable.add(filePath)
    const file = byPath.get(filePath)
    if (!file) return
    const content = scanSource(file.content)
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
    for (const f of files) {
      if (!f.path.toLowerCase().endsWith('.tex')) continue
      for (const match of scanSource(f.content).matchAll(INCLUDE_RE)) included.add(includePath(match[1]))
    }
  }

  // 只统计主文件依赖图谱内的章节文件：孤立旧文件不算正文一部分。
  const allTex = files.filter((file) => file.path.toLowerCase().endsWith('.tex'))
  const scannedTex = roots.length ? allTex.filter((file) => reachable.has(file.path)) : allTex
  const bblFiles = files.filter((file) => file.path.toLowerCase().endsWith('.bbl'))

  // 标签与引用
  const labels = new Map<string, { filePath: string; line: number }[]>()
  for (const file of scannedTex) {
    const content = scanSource(file.content)
    for (const match of content.matchAll(LABEL_RE)) {
      const list = labels.get(match[1]) ?? []
      list.push({ filePath: file.path, line: lineAt(content, match.index ?? 0) })
      labels.set(match[1], list)
    }
  }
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
  for (const file of scannedTex) {
    const content = scanSource(file.content)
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
  for (const file of scannedTex) {
    const content = scanSource(file.content)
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

  // 文献条目、文献键与文献文件声明
  const bibEntries: BibEntry[] = []
  const bibKeys = new Set<string>()
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.bib')) continue
    const entries = parseBibEntries(file.path, file.content)
    bibEntries.push(...entries)
    for (const entry of entries) bibKeys.add(entry.key)
  }

  const bibItemPositions = new Map<string, { filePath: string; line: number }[]>()
  for (const file of scannedTex) {
    const content = scanSource(file.content)
    for (const match of content.matchAll(BIBITEM_RE)) {
      bibKeys.add(match[1])
      const list = bibItemPositions.get(match[1]) ?? []
      list.push({ filePath: file.path, line: lineAt(content, match.index ?? 0) })
      bibItemPositions.set(match[1], list)
    }
  }
  // .bbl 是 BibTeX 由 .bib 生成的成品文献表（投稿包常只带它）：只用来认「键存在」，
  // 不参与重复键判定，否则同一篇文献会被 .bib 与 .bbl 各算一次。
  for (const file of bblFiles) {
    for (const match of scanSource(file.content).matchAll(BIBITEM_RE)) bibKeys.add(match[1])
  }
  const hasBibSource =
    files.some((file) => file.path.toLowerCase().endsWith('.bib'))
    || bibItemPositions.size > 0
    || bblFiles.length > 0

  const declarations: { declared: string; filePath: string; line: number }[] = []
  for (const file of scannedTex) {
    for (const item of bibDeclarations(file.path, file.content)) {
      declarations.push({ ...item, filePath: file.path })
    }
  }
  const bibFiles = [...new Set(declarations.map((item) => item.declared))]
  const declaredFiles = new Set(bibFiles)
  const missingDeclared = new Set<string>()
  for (const item of declarations) {
    if (byPath.has(item.declared) || missingDeclared.has(item.declared)) continue
    missingDeclared.add(item.declared)
    issues.push(
      issue('missing-bib-file', 'serious', '参考文献文件不存在', `正文声明了 ${item.declared}，但项目里没有这个文件。`, item.filePath, item.line),
    )
  }

  const citeKeyPositions = new Map<string, { filePath: string; line: number }[]>()
  for (const entry of bibEntries) {
    const list = citeKeyPositions.get(entry.key) ?? []
    list.push({ filePath: entry.filePath, line: entry.line })
    citeKeyPositions.set(entry.key, list)
  }
  for (const [key, positions] of bibItemPositions) {
    const list = citeKeyPositions.get(key) ?? []
    list.push(...positions)
    citeKeyPositions.set(key, list)
  }
  for (const [key, positions] of citeKeyPositions) {
    if (positions.length < 2) continue
    const sorted = [...positions].sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line)
    issues.push(
      issue('duplicate-citekey', 'serious', '文献键重复', `${key} 在多处定义（${sorted.map((item) => `${item.filePath}:${item.line}`).join('、')}），编译时只会用其中一个。`, sorted[1].filePath, sorted[1].line),
    )
  }

  for (const entry of bibEntries) {
    if (!entry.broken) continue
    issues.push(
      issue('bib-parse-error', 'suggestion', '文献格式有问题', `${entry.filePath} 第 ${entry.line} 行的条目没能完整解析，导入或编译时可能出错。`, entry.filePath, entry.line),
    )
  }

  const citedKeys = new Set<string>()
  for (const file of scannedTex) {
    for (const match of scanSource(file.content).matchAll(CITE_RE)) {
      for (const key of match[1].split(',').map((s) => s.trim()).filter(Boolean)) citedKeys.add(key)
    }
  }

  const citesEverything = scannedTex.some((file) => NOCITE_ALL_RE.test(scanSource(file.content)))
  if (!citesEverything) {
    const targetFiles = bibFiles.length
      ? declaredFiles
      : new Set(files.filter((file) => file.path.toLowerCase().endsWith('.bib')).map((file) => file.path))
    for (const entry of bibEntries) {
      if (!targetFiles.has(entry.filePath) || citedKeys.has(entry.key)) continue
      issues.push(
        issue('uncited-entry', 'suggestion', '文献没有被正文引用', `${entry.filePath} 里的 ${entry.key} 没有在正文里出现。如果只是备用资料，可以在正文里加 \\nocite{${entry.key}}；否则请补上引用或删掉它。`, entry.filePath, entry.line),
      )
    }
  }

  if (!hasBibSource) {
    const citesWithoutBib = scannedTex.some((file) => CITE_TEST_RE.test(scanSource(file.content)))
    if (citesWithoutBib) {
      const first = scannedTex[0]
      issues.push(issue('no-bibliography', 'serious', '缺少参考文献入口', `${first?.path ?? '项目'} 使用了引用命令，但项目里没有 .bib 文件或文献表。`, first?.path))
    }
  } else {
    for (const file of scannedTex) {
      const content = scanSource(file.content)
      for (const match of content.matchAll(CITE_RE)) {
        if (/^\\nocite/.test(match[0])) continue
        for (const key of match[1].split(',').map((s) => s.trim()).filter(Boolean)) {
          if (!bibKeys.has(key)) {
            issues.push(
              issue('dangling-cite', 'serious', '引用了不存在的文献键', `\\cite{${key}} 在参考文献里找不到，编译后会出现「?」。`, file.path, lineAt(content, match.index ?? 0)),
            )
          }
        }
      }
    }
  }

  // 占位符与待办
  for (const file of scannedTex) {
    const content = scanSource(file.content)
    for (const match of content.matchAll(PLACEHOLDER_RE)) {
      issues.push(
        issue('todo-marker', 'suggestion', '残留待办标记', `${file.path} 里还有 ${match[0]}，交稿前请处理。`, file.path, lineAt(content, match.index ?? 0)),
      )
    }
    for (const placeholder of [...TEMPLATE_PLACEHOLDERS, ...(input.profile?.placeholders ?? [])]) {
      const index = content.indexOf(placeholder)
      if (index >= 0) {
        placeholderHits.push({ filePath: file.path, placeholder, line: lineAt(content, index) })
      }
    }
    if (!content.trim() && included.has(file.path)) {
      issues.push(issue('empty-included-file', 'suggestion', '章节文件为空', `${file.path} 被主文件引用，但内容为空。`, file.path))
    }
  }

  // 有场景配置时把占位文字聚合成一条，避免新项目一打开就被逐文件提醒刷屏。
  if (input.profile) {
    if (placeholderHits.length) {
      const filesWithPlaceholders = [...new Set(placeholderHits.map((hit) => hit.filePath))]
      issues.push(issue(
        'template-placeholder',
        'suggestion',
        '还有文件保留着提示文字',
        `共 ${filesWithPlaceholders.length} 个文件包含「请在此撰写」等提示，替换成真实内容后重新检查。`,
        filesWithPlaceholders[0],
      ))
    }
  } else {
    for (const hit of placeholderHits) {
      issues.push(issue(
        'template-placeholder',
        'suggestion',
        '残留模板占位文字',
        `${hit.filePath} 里还有「${hit.placeholder}」，请替换成真实内容。`,
        hit.filePath,
        hit.line,
      ))
    }
  }

  const truncated = [...knownPaths].some((path) => !byPath.has(path))
  if (truncated) {
    issues.push(issue(
      'snapshot-partial',
      'suggestion',
      '部分文件没有读到全文',
      `项目共 ${knownPaths.size} 个文件，本次读取了 ${files.length} 个；大文件的检查可能不完整。`,
    ))
  }

  if (input.profile) {
    const multiFile = [...included].some((path) => knownPaths.has(path))
      || input.profile.sections.some((section) => {
        const path = section.filePath ? normalizePreflightPath(section.filePath) : ''
        return Boolean(path) && knownPaths.has(path)
      })
    // 只有小论文场景有章节数上限；附录不计入正文一级章节。
    const sectionCount = input.profile.checks.maxTopLevelSections > 0
      ? countTopLevelSections(roots.length ? documentOrder(roots, byPath) : allTex)
      : 0
    const result = scenarioRules(
      scannedTex, byPath, knownPaths, input.profile, input.plan, multiFile, sectionCount, bblFiles.length > 0,
    )
    issues.push(...result.issues)
    checks.push(...result.checks)
  } else {
    // 没有场景档案时通用规则照跑，但必须明说场景结构没检查，避免「0 阻断」被读成通过。
    checks.push({ id: 'scenario-profile', label: '场景结构', status: 'unchecked' })
  }

  issues.sort((a, b) => (a.filePath ?? '').localeCompare(b.filePath ?? '') || (a.line ?? 0) - (b.line ?? 0))
  if (files.length === 0) warnings.push('项目里还没有 .tex 文件。')
  return { issues, roots, checkedFiles: files.length, warnings, bibFiles, checks }
}
