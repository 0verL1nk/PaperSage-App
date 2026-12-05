/**
 * 改写/修订建议的确定性警示。
 *
 * 只做结构对比（引用命令、引用键、公式片段是否变化），不下任何语义结论——
 * 「改得好不好」只能由模型与用户判断。服务端 `latexIntegrityError` 已经硬拒绝
 * 删除引用与改动公式；这里再给用户一层可见提示，因为「新增引用键」是服务端
 * 无法判定真假的伪造风险点。
 */

const CITE_COMMAND = /\\(?:cite|citep|citet|citealp|citeauthor|citeyear)\*?(?:\[[^\]]*\])?\{([^}]*)\}/g
const REF_COMMAND = /\\(?:ref|eqref|autoref|pageref|label)\*?\{([^}]*)\}/g
// 不用后行断言：旧浏览器在解析阶段就会抛错，整个模块都加载不了。
const MATH_SEGMENT = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$]*\$/g
const ESCAPED_DOLLAR = /\\\$/g

function capture(text: string, pattern: RegExp): string[] {
  const out: string[] = []
  for (const match of text.matchAll(pattern)) {
    for (const key of match[1].split(',')) {
      const trimmed = key.trim()
      if (trimmed) out.push(trimmed)
    }
  }
  return out
}

function multiset(values: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

/** added 是 b 比 a 多出来的元素（按出现次数计）；removed 反之。 */
function delta(a: string[], b: string[]): { added: string[]; removed: string[] } {
  const left = multiset(a)
  const right = multiset(b)
  const added: string[] = []
  const removed: string[] = []
  for (const [value, count] of right) {
    const diff = count - (left.get(value) ?? 0)
    for (let i = 0; i < diff; i++) added.push(value)
  }
  for (const [value, count] of left) {
    const diff = count - (right.get(value) ?? 0)
    for (let i = 0; i < diff; i++) removed.push(value)
  }
  return { added, removed }
}

/** 返回给用户看的警示文案；空数组表示没有结构变化。 */
export function proposalWarnings(oldText: string, newText: string): string[] {
  const warnings: string[] = []

  const cites = delta(capture(oldText, CITE_COMMAND), capture(newText, CITE_COMMAND))
  if (cites.added.length) {
    warnings.push(`这条建议新增了引用 ${cites.added.join('、')}，请确认来源真实。`)
  }
  if (cites.removed.length) {
    warnings.push(`这条建议删除了引用 ${cites.removed.join('、')}，请确认。`)
  }

  const refs = delta(capture(oldText, REF_COMMAND), capture(newText, REF_COMMAND))
  if (refs.added.length) {
    warnings.push(`这条建议新增了交叉引用 ${refs.added.join('、')}，请确认对应位置存在。`)
  }
  if (refs.removed.length) {
    warnings.push(`这条建议删除了交叉引用 ${refs.removed.join('、')}，请确认。`)
  }

  const math = delta(
    oldText.replace(ESCAPED_DOLLAR, '').match(MATH_SEGMENT) ?? [],
    newText.replace(ESCAPED_DOLLAR, '').match(MATH_SEGMENT) ?? [],
  )
  if (math.added.length || math.removed.length) {
    warnings.push('公式内容有变化，请确认。')
  }
  return warnings
}
