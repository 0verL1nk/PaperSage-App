/**
 * 跨章节检查的呈现逻辑：覆盖完整性、问题分组、历史对比。
 * 这里只做确定性派生，不产生语义结论——语义结论必须来自模型报告。
 */
import type {
  ChapterReviewPayload,
  ReviewBasis,
  ReviewBasisKind,
  ReviewDimension,
  ReviewDimensionKey,
  ReviewDimensionStatus,
  ReviewFinding,
  ReviewSeverity,
  ReviewSourceKind,
} from '@/types/research'

export const REVIEW_DIMENSION_ORDER: ReviewDimensionKey[] = [
  'goal_conclusion', 'evidence_support', 'cross_section', 'norm_compliance',
  'terminology_consistency', 'thesis_engineering_closure', 'paper_contribution_closure',
]

export const REVIEW_DIMENSION_LABEL: Record<ReviewDimensionKey, string> = {
  goal_conclusion: '章节目标与结论',
  evidence_support: '论断证据支撑',
  cross_section: '章节间重复/矛盾',
  norm_compliance: '学术规范符合度',
  terminology_consistency: '术语与符号统一',
  thesis_engineering_closure: '设计—实现—测试—结论闭环',
  paper_contribution_closure: '贡献—方法—结果—结论一致',
}

export const REVIEW_DIMENSION_HINT: Record<ReviewDimensionKey, string> = {
  goal_conclusion: '章节计划写的目标与正文实际结论是否一致。',
  evidence_support: '正文与计划中的论断是否有已读资料或原文证据支撑。',
  cross_section: '不同章节之间是否出现重复表述或相互矛盾。',
  norm_compliance: '是否符合项目已采用的学术规范条目。',
  terminology_consistency: '同一概念、符号、单位在不同章节的叫法与口径是否一致。',
  thesis_engineering_closure: '设计、实现、测试与结论是否形成闭环。',
  paper_contribution_closure: '声明的贡献、方法、实验结果与结论是否一致。',
}

/** 早期报告固定跑这四项，没有 scope 字段的历史记录按它核对。 */
const LEGACY_REVIEW_DIMENSIONS: ReviewDimensionKey[] = [
  'goal_conclusion', 'evidence_support', 'cross_section', 'norm_compliance',
]

/** 展示口径：不给通过/分数，只分处理优先级。 */
export const REVIEW_SEVERITY_TONE: Record<ReviewSeverity, 'danger' | 'warning' | 'neutral'> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
}

export const REVIEW_CLAIM_LABEL: Record<'overclaimed' | 'orphaned', string> = {
  overclaimed: '表述强于依据',
  orphaned: '找不到依据',
}

export const REVIEW_STATUS_LABEL: Record<ReviewDimensionStatus, string> = {
  checked: '已检查',
  findings: '发现问题',
  insufficient: '证据不足',
  not_checked: '未检查',
  failed: '检查失败',
}

/** 展示口径：不分「通过/不通过」，只按处理优先级叫阻断 / 严重 / 建议。 */
export const REVIEW_SEVERITY_LABEL: Record<ReviewSeverity, string> = {
  high: '阻断',
  medium: '严重',
  low: '建议',
}

export const REVIEW_BASIS_LABEL: Record<ReviewBasisKind, string> = {
  norm: '规范条目',
  plan: '章节计划',
  text: '章节原文',
  source: '资料证据',
}

export const REVIEW_SOURCE_LABEL: Record<ReviewSourceKind, string> = {
  latex: '章节文件',
  plan: '章节计划',
  document: '参考资料',
  source: '来源版本',
  norm: '学术规范',
}

export interface ReviewCoverage {
  complete: boolean
  covered: number
  reasons: string[]
}

/**
 * 覆盖情况以「本次实际请求的检查项」为准：用户只勾选两项时，
 * 不能因为另外几项没跑就把报告判成不完整。
 */
export function reviewCoverage(report: ChapterReviewPayload): ReviewCoverage {
  const reasons: string[] = []
  let covered = 0
  const keys = report.scope?.dimensions?.length
    ? report.scope.dimensions
    : LEGACY_REVIEW_DIMENSIONS
  for (const key of keys) {
    const dimension = report.dimensions?.find((item) => item.key === key)
    if (!dimension) {
      reasons.push(`${REVIEW_DIMENSION_LABEL[key] ?? key}：本次没有返回结果`)
      continue
    }
    if (dimension.status === 'checked' || dimension.status === 'findings') {
      covered += 1
      continue
    }
    reasons.push(`${REVIEW_DIMENSION_LABEL[key] ?? key}：${dimension.note?.trim() || REVIEW_STATUS_LABEL[dimension.status]}`)
  }
  return { complete: covered === keys.length, covered, reasons }
}

/**
 * 规范引用号，与后端 `norms.Entry.Cite()` 同一格式：
 * `N-<code>@v<version>`，缺 code/version 时退回条目 ID。
 */
export function normCite(norm: { id: string; code?: string; version?: number }): string {
  if (!norm.code) return `N-${norm.id}`
  if (!norm.version || norm.version <= 0) return `N-${norm.code}`
  return `N-${norm.code}@v${norm.version}`
}

export function dimensionOf(report: ChapterReviewPayload, key: ReviewDimensionKey): ReviewDimension | undefined {
  return report.dimensions?.find((item) => item.key === key)
}

/**
 * 旧报告一致性检查：修复前可能存下「维度标 findings 却没有问题条目」的记录。
 * 返回非空表示这份历史报告不可作为审查结果展示（前端隔离，不改写既有数据）。
 */
export function reviewReportProblems(report: ChapterReviewPayload): string[] {
  const problems: string[] = []
  const dimensions = report.dimensions ?? []
  const keys = new Set<string>()
  for (const dimension of dimensions) {
    if (keys.has(dimension.key)) {
      problems.push(`${REVIEW_DIMENSION_LABEL[dimension.key] ?? dimension.key}：检查项重复`)
    }
    keys.add(dimension.key)
  }
  // 打分范围是本次实际请求的检查项；报告没声明范围时按四维基线校验历史记录。
  const required = report.scope?.dimensions?.length
    ? report.scope.dimensions
    : LEGACY_REVIEW_DIMENSIONS
  for (const key of required) {
    if (!keys.has(key)) problems.push(`${REVIEW_DIMENSION_LABEL[key] ?? key}：缺少检查结果`)
  }
  const counts = new Map<string, number>()
  for (const finding of report.findings ?? []) {
    counts.set(finding.dimension, (counts.get(finding.dimension) ?? 0) + 1)
    if (!keys.has(finding.dimension)) {
      problems.push(`问题 ${finding.id} 的维度不在四维结果中`)
    }
  }
  for (const dimension of dimensions) {
    const count = counts.get(dimension.key) ?? 0
    const label = REVIEW_DIMENSION_LABEL[dimension.key] ?? dimension.key
    if (dimension.status === 'findings' && count === 0) {
      problems.push(`${label}：标记为发现问题，但没有问题条目`)
    }
    if (dimension.status === 'checked' && count > 0) {
      problems.push(`${label}：标记为已检查，但包含问题条目`)
    }
  }
  return problems
}

/** 问题按固定维度顺序分组；未知维度也保留，避免报告字段漂移时静默丢问题。 */
export function findingsByDimension(report: ChapterReviewPayload): Array<{ key: ReviewDimensionKey; label: string; findings: ReviewFinding[] }> {
  const groups = new Map<ReviewDimensionKey, ReviewFinding[]>()
  for (const key of REVIEW_DIMENSION_ORDER) groups.set(key, [])
  for (const finding of report.findings ?? []) {
    const list = groups.get(finding.dimension)
    if (list) list.push(finding)
    else groups.set(finding.dimension, [finding])
  }
  return [...groups.entries()]
    .filter(([, findings]) => findings.length > 0)
    .map(([key, findings]) => ({ key, label: REVIEW_DIMENSION_LABEL[key] ?? key, findings }))
}

export function findingKey(finding: ReviewFinding): string {
  const where = finding.sectionId ?? finding.filePath ?? ''
  const text = (finding.quote ?? finding.problem).replace(/\s+/g, ' ').trim()
  return `${finding.dimension}|${where}|${text}`
}

export interface ReviewComparison {
  added: ReviewFinding[]
  resolved: ReviewFinding[]
  persisting: ReviewFinding[]
}

/** 与上一次报告对比：按「维度 + 定位 + 引文/问题」判断新增、已消失、仍存在。 */
export function compareReviewReports(previous: ChapterReviewPayload, latest: ChapterReviewPayload): ReviewComparison {
  const previousKeys = new Set((previous.findings ?? []).map(findingKey))
  const latestKeys = new Set((latest.findings ?? []).map(findingKey))
  const added = (latest.findings ?? []).filter((finding) => !previousKeys.has(findingKey(finding)))
  const resolved = (previous.findings ?? []).filter((finding) => !latestKeys.has(findingKey(finding)))
  const persisting = (latest.findings ?? []).filter((finding) => previousKeys.has(findingKey(finding)))
  return { added, resolved, persisting }
}

export function formatReviewTime(value: string | undefined): string {
  if (!value) return '时间未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/**
 * 历史排序必须按解析后的时间比较。ISO 字符串带不同时区偏移时，
 * 直接 localeCompare 会把 +08:00 的旧记录误判为“最新”。
 */
export function sortReportsByUpdatedAt<T extends { updatedAt: string }>(reports: T[]): T[] {
  return [...reports].sort((a, b) => timeValue(b.updatedAt) - timeValue(a.updatedAt))
}

function timeValue(value: string | undefined): number {
  if (!value) return 0
  const time = Date.parse(value)
  return Number.isNaN(time) ? 0 : time
}

/** 章节 id → 标题映射，来源是工具写入的 planSections 与问题自身的章节标题。 */
export function planSectionTitles(report: ChapterReviewPayload): Map<string, string> {
  const titles = new Map<string, string>()
  for (const section of report.input?.planSections ?? []) {
    if (section.id && section.title) titles.set(section.id, section.title)
  }
  for (const finding of report.findings ?? []) {
    if (finding.sectionId && finding.sectionTitle) titles.set(finding.sectionId, finding.sectionTitle)
  }
  return titles
}

const REVIEW_TEXT_REPLACEMENTS: Array<[RegExp, string]> = [
  [/norms\.available\s*=\s*false/gi, '学术规范库尚未接入'],
  [/norms\.available\s*=\s*true/gi, '学术规范库已接入'],
  [/norms\.entries/gi, '已采用的规范'],
  [/get_chapter_review_context/gi, '检查上下文'],
  [/\bwarnings\b/gi, '材料提示'],
  [/status\s*=\s*adopted/gi, '章节计划已采用'],
  [/\brevision\s*[=:]?\s*(\d+)/gi, '第 $1 版'],
  [/\bnot_read\b/gi, '尚未核对'],
  [/\bnot_reported\b/gi, '未报告'],
  [/\bnot_checked\b/gi, '未检查'],
  [/\binsufficient\b/gi, '材料不足'],
  [/\breported\b/gi, '已报告'],
  [/\bchecked\b/gi, '已检查'],
  [/\bfailed\b/gi, '检查失败'],
  [/\bfindings\b/gi, '问题'],
  [/\bpayload\b/gi, '报告内容'],
  [/\bfinding\b/gi, '问题'],
  [/\bbasis\b/gi, '依据'],
  [/\bplan\b/gi, '章节计划'],
]

/**
 * 把模型 notes 里残留的内部字段/枚举/章节 id 换成学生能懂的中文。
 * 只用于展示；逐字引文（quote）不经过这里。
 */
export function humanizeReviewText(text: string, titles: Map<string, string>): string {
  if (!text) return text
  let out = text
  // 先处理带上下文的组合，避免替换后重复（项目要求 r1 → 课题要求 1；
  // s5「讨论」保持一份标题；上下文提示语顺成人话）。
  out = out.replace(/项目要求\s*r(\d+)/gi, '课题要求 $1')
  out = out.replace(/检查上下文\s*返回\s*/g, '')
  out = out.replace(/材料提示\s*亦?提示/g, '材料提示也说明')
  for (const [pattern, replacement] of REVIEW_TEXT_REPLACEMENTS) {
    out = out.replace(pattern, replacement)
  }
  out = out.replace(/s(\d+)\s*「([^」]+)」/gi, (_match, digits: string, title: string) => {
    return `「${titles.get(`s${digits}`) ?? title}」`
  })
  out = out.replace(/\bs(\d+)\b/gi, (_match, digits: string) => {
    const title = titles.get(`s${digits}`)
    return title ? `「${title}」` : '对应章节'
  })
  // 保留要求编号，方便多条要求时区分。
  out = out.replace(/\br(\d+)\b/gi, '要求 $1')
  // 去掉替换后残留的中文/引号之间空格，保留英文与数字之间的正常间隔。
  return out.replace(/([一-鿿「」])\s+(?=[一-鿿「」])/g, '$1')
}

export function displayBasisRef(basis: ReviewBasis, titles: Map<string, string>): string {
  if (basis.kind === 'plan') return titles.get(basis.ref) ?? '章节计划'
  if (basis.kind === 'text') return basis.filePath || basis.ref
  return basis.ref || '未命名依据'
}

export function reviewLocation(finding: ReviewFinding, titles?: Map<string, string>): string {
  const section = finding.sectionTitle || (finding.sectionId ? titles?.get(finding.sectionId) : undefined)
  const file = finding.filePath ?? ''
  // 跨章问题可能没有章节归属，此时只报文件，不写「未标注章节」这种空话。
  const head = section ?? file
  const rest = section && file ? ` · ${file}` : ''
  const lines = finding.lineStart
    ? ` · 第 ${finding.lineStart}${finding.lineEnd && finding.lineEnd !== finding.lineStart ? `–${finding.lineEnd}` : ''} 行`
    : ''
  return `${head}${rest}${lines}` || '未标注位置'
}
