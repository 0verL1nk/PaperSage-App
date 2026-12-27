import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const frontend = resolve(fileURLToPath(import.meta.url), '../..')

// 调色板颜色（amber-500 一类）绕过 index.css 的语义 token，亮/暗主题与对比度会失守。
// 状态色只用 success / warning / info / destructive，口径见 docs/frontend/design-system.md §2。
const RAW_PALETTE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:amber|emerald|green|sky|blue|yellow|red|orange|purple|pink|teal|cyan|indigo|violet|lime|rose|slate|gray|grey|zinc|neutral|stone)-\d{2,3}\b/

// Do not pin line numbers. Each pre-existing exception permits exactly one
// occurrence of one complete literal, in one file. Moving to a token retires it.
const existing = [
  ['components/desktop/desktop-titlebar.tsx', 'hover:bg-[#c42b1c] hover:text-white'],
  ['views/projects/WritingPage.tsx', 'flex-1 select-text overflow-auto p-3 sm:p-8 bg-[#525659]/10 scrollbar-thin scrollbar-thumb-muted-foreground/20'],
  ['views/projects/WritingPage.tsx', 'absolute rounded-[2px] bg-primary/25 ring-1 ring-primary/60'],
  ['views/settings/AccountSettings.tsx', 'h-11 gap-2 rounded-[10px] px-5 text-[13px] font-semibold'],
]
const ARBITRARY_COLOR = /\b(?:bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|decoration|divide|shadow|accent|caret|placeholder|from|via|to|fill|stroke)-\[(?:color:)?(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|hwb|color)\([^\]]*\))\](?:\/[\d.]+)?/i
const FIXED_RADIUS = /\brounded(?:-[a-z]{1,2})?-\[(?:[\d.]+(?:px|r?em|%|v[wh])_?)+\]/i

/** @type {import('eslint').Rule.RuleModule} */
const noRawPaletteColor = {
  meta: {
    type: 'problem',
    docs: { description: '状态色只用 success / warning / info / destructive 语义 token' },
    schema: [],
    messages: {
      custom: '不要在页面单独指定「{{token}}」，请使用语义色、圆角阶梯或共享组件。',
      raw: '不要直接使用调色板颜色「{{token}}」，改用 success / warning / info / destructive 语义 token；口径见 docs/frontend/design-system.md。',
    },
  },
  create(context) {
    const file = relative(frontend, resolve(context.cwd, context.filename)).replaceAll('\\', '/')
    const allowed = new Set(existing.filter(([path]) => file === 'src/' + path).map(([,literal]) => literal))
    const check = (node, text) => {
      if (allowed.delete(text)) return
      const raw = text.match(ARBITRARY_COLOR) ?? text.match(FIXED_RADIUS)
      if (raw) context.report({ node, messageId: 'custom', data: { token: raw[0] } })
      const match = text.match(RAW_PALETTE)
      if (match) context.report({ node, messageId: 'raw', data: { token: match[0] } })
    }
    return {
      Literal(node) {
        if (!node.regex && typeof node.value === 'string') check(node, node.value)
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw)
      },
    }
  },
}

export default noRawPaletteColor
