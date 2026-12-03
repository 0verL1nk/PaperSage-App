export type CompileFailureKind = 'resource' | 'timeout' | 'service' | 'latex' | 'bibtex' | 'unknown'

const RESOURCE_RE = /NoSuchKey|HTTP\s*404|ResourceNotFound|资源不存在|catalog/i
const TIMEOUT_RE = /timeout|timed out|超时|超过\s*\d+\s*分钟/i
// 只认 HTTP/status 形式的 503，避免把 LaTeX 日志里的 "l.503" 行号误判成服务故障。
const SERVICE_RE = /HTTP\s*503|status(?:\s+code)?\s*503|503\s+Service|ECONNREFUSED|Failed to fetch|NetworkError/i
const LATEX_RE = /^\s*!|LaTeX Error|Undefined control sequence|Emergency stop|Fatal error|Runaway argument|File `[^']+' not found|LaTeX 引擎没有生成输出文件|Extra \}/im
// 只认 BibTeX 特有的失败签名；不要用裸 "BibTeX"——正常日志里也有 BibTeX 分段标题。
const BIBTEX_RE = /I found no \\citation commands|I couldn't open database file|I couldn't open style file|I was expecting|BibTeX error|---line \d+ of file/i

/**
 * TeX 每一遍编译都会探测项目内的辅助文件（首遍 main.aux 必然 404），
 * 这类探测是正常流程，不能当成编译资源缺失（HELE-63）。
 */
const AUXILIARY_FILE_RE = /\.(?:aux|toc|lof|lot|bbl|blg|out|nav|snm|vrb|fls|fdb_latexmk|xdv|idx|ind|ilg|bcf|synctex(?:\.gz)?)$/i

export function isLatexAuxiliaryFile(name: string): boolean {
  return AUXILIARY_FILE_RE.test(name)
}

/**
 * 把浏览器编译的原始报错归成可读原因。
 * `hasMissingResource` 来自编译过程中上报的资源事件：只有真正的加载失败
 * （5xx/网络/完整性校验）才应为 true；404 探测在引擎内部只标记 missing。
 */
export function classifyCompileFailure(
  raw: string | null | undefined,
  logs?: string | null,
  hasMissingResource = false,
): CompileFailureKind {
  const error = raw ?? ''
  // 资源/超时/服务判断只看抛出的错误：日志里出现 "catalog"、"timeout" 这类词
  // 往往只是宏包名或源码内容，不能据此把真实 LaTeX 错误归错类。
  if (RESOURCE_RE.test(error)) return 'resource'
  if (TIMEOUT_RE.test(error)) return 'timeout'
  if (SERVICE_RE.test(error)) return 'service'
  // 日志里已有真实 LaTeX 错误时优先按编译错误展示：可选文件 404 探测
  // 不能盖过 \undefinedcommandxyz 这类用户能自己修的错误（HELE-63）。
  if (LATEX_RE.test(error) || LATEX_RE.test(logs ?? '')) return 'latex'
  // 没有 LaTeX 语法错误、只剩 BibTeX 失败：给参考文献专属的可行动文案，
  // 而不是让用户去读一段英文日志（体验走查 S1）。
  if (BIBTEX_RE.test(error) || BIBTEX_RE.test(logs ?? '')) return 'bibtex'
  if (hasMissingResource) return 'resource'
  return 'unknown'
}

/**
 * 原始日志正文：失败原因常常已经包含在日志里（引擎初始化超时的 logs 就是 message），
 * 这里去重，并用中文分隔，避免同一句错误出现两遍。
 */
export function compileRawLogText(
  error: string | null | undefined,
  logs: string | null | undefined,
): string {
  const message = (error ?? '').trim()
  const full = (logs ?? '').trim()
  if (!full) return message
  if (!message || full.includes(message)) return full
  return `${message}\n\n—— 完整日志 ——\n${full}`
}

export function compileFailureMessage(kind: CompileFailureKind): string {
  switch (kind) {
    case 'resource':
      return '编译资源尚未准备好，请稍后重试或联系管理员'
    case 'timeout':
      return '编译超过预期时间仍未完成，已自动停止；请重试编译，若反复超时请检查网络或换用性能更好的设备'
    case 'service':
      return '编译服务暂时不可用，请稍后重试'
    case 'latex':
      return 'LaTeX 编译失败，请查看日志定位行号'
    case 'bibtex':
      return '参考文献处理失败：正文可能还没有引用文献（\\cite），或文献库文件无法读取；补上引用或检查参考文献文件后重新编译'
    default:
      return '编译失败，请查看日志定位问题'
  }
}
