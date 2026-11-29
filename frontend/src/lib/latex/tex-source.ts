/**
 * LaTeX 源文本的「去噪」工具：注释、verbatim 环境、\verb。
 *
 * sanitizeTex 保持长度与换行位置不变，调用方的字节偏移仍能映射回原文行号。
 */

const VERBATIM_ENVIRONMENTS = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*',
  'lstlisting', 'minted', 'comment', 'VerbatimOut',
])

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

function blank(chars: string[], start: number, end: number) {
  for (let i = start; i < end && i < chars.length; i++) {
    if (chars[i] !== '\n') chars[i] = ' '
  }
}

function skipVerb(chars: string[], start: number): number | null {
  const prefix = '\\verb'
  if (chars.slice(start, start + prefix.length).join('') !== prefix) return null
  let i = start + prefix.length
  if (chars[i] === '*') i++
  const delimiter = chars[i]
  if (!delimiter || /[A-Za-z\s]/.test(delimiter)) return null
  for (let j = i + 1; j < chars.length; j++) {
    if (chars[j] === delimiter) {
      blank(chars, start, j + 1)
      return j + 1
    }
  }
  return null
}

function skipVerbatimEnvironment(chars: string[], start: number): number | null {
  const begin = '\\begin{'
  if (chars.slice(start, start + begin.length).join('') !== begin) return null
  const nameStart = start + begin.length
  let nameEnd = nameStart
  while (nameEnd < chars.length && chars[nameEnd] !== '}' && chars[nameEnd] !== '\n') nameEnd++
  if (chars[nameEnd] !== '}') return null
  const name = chars.slice(nameStart, nameEnd).join('')
  if (!VERBATIM_ENVIRONMENTS.has(name)) return null
  const source = chars.join('')
  const endTag = `\\end{${name}}`
  const found = source.indexOf(endTag, nameEnd + 1)
  if (found < 0) return null
  const end = found + endTag.length
  blank(chars, start, end)
  return end
}

/** 去掉注释与 verbatim/\verb 内容，保持长度与换行不变。 */
export function sanitizeTex(source: string): string {
  const chars = [...source]
  let i = 0
  while (i < chars.length) {
    const ch = chars[i]
    if (ch === '%') {
      let backslashes = 0
      for (let j = i - 1; j >= 0 && chars[j] === '\\'; j--) backslashes++
      if (backslashes % 2 === 1) {
        i++
        continue
      }
      while (i < chars.length && chars[i] !== '\n') {
        chars[i] = ' '
        i++
      }
      continue
    }
    if (ch === '\\') {
      const verbEnd = skipVerb(chars, i)
      if (verbEnd !== null) {
        i = verbEnd
        continue
      }
      const envEnd = skipVerbatimEnvironment(chars, i)
      if (envEnd !== null) {
        i = envEnd
        continue
      }
      i += 2
      continue
    }
    i++
  }
  return chars.join('')
}
