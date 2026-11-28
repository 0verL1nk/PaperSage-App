#!/usr/bin/env node
// 文案门禁中 ESLint 管不到的部分：i18n JSON 不能交给 ESLint 解析，用同一份词表检查。
// 同时校验两件事：ux-copy.md 覆盖所有禁用词；本组规则没有行内豁免（豁免只会让门禁失效）。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BANNED_COPY, findBannedCopy } from '../eslint-rules/banned-copy.mjs'

const frontendRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const problems = []

function checkJsonValue(value, path, file) {
  if (typeof value === 'string') {
    for (const hit of findBannedCopy(value)) {
      problems.push(`${file}: ${path} 命中「${hit.term}」→ 改用「${hit.use}」`)
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkJsonValue(item, `${path}[${index}]`, file))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      checkJsonValue(item, path ? `${path}.${key}` : key, file)
    }
  }
}

const localeDir = 'src/i18n/locales'
for (const name of readdirSync(join(frontendRoot, localeDir)).filter((file) => file.endsWith('.json')).sort()) {
  const rel = `${localeDir}/${name}`
  checkJsonValue(JSON.parse(readFileSync(join(frontendRoot, rel), 'utf8')), '', rel)
}

const docRel = 'docs/frontend/ux-copy.md'
const doc = readFileSync(join(repoRoot, docRel), 'utf8')
for (const { term } of BANNED_COPY) {
  if (!doc.includes(term)) {
    problems.push(`${docRel} 缺少禁用词「${term}」的说明（词表见 frontend/eslint-rules/banned-copy.mjs）`)
  }
}

// 架构守门人要求：文案/设计三类规则禁止行内豁免，确有技术文案时只允许 config 单点例外。
const GUARDED_RULES = ['local/no-banned-copy', 'local/no-raw-palette-color', 'local/no-native-form-control']
const DISABLE_DIRECTIVE = new RegExp(`eslint-disable[^\\n]*(?:${GUARDED_RULES.map((rule) => rule.replace('/', '\\/')).join('|')})`)
const SOURCE_ROOTS = ['src/views', 'src/components', 'src/services/errors.ts']

function scanFile(rel) {
  const lines = readFileSync(join(frontendRoot, rel), 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (DISABLE_DIRECTIVE.test(line)) {
      problems.push(`${rel}:${index + 1} 对文案/设计规则加了行内豁免；请改文案，或收敛到共享组件后在 eslint.config.js 单点例外`)
    }
  })
}

function walk(rel) {
  const abs = join(frontendRoot, rel)
  if (statSync(abs).isFile()) {
    if (/\.(ts|tsx)$/.test(rel)) scanFile(rel)
    return
  }
  for (const name of readdirSync(abs)) walk(`${rel}/${name}`)
}

for (const root of SOURCE_ROOTS) walk(root)

if (problems.length > 0) {
  console.error(`文案检查未通过（${problems.length} 项）：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log(`文案检查通过：${BANNED_COPY.length} 个禁用词；语言包、文档说明与豁免状态一致。`)
