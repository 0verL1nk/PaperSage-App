// 调色板颜色（amber-500 一类）绕过 index.css 的语义 token，亮/暗主题与对比度会失守。
// 状态色只用 success / warning / info / destructive，口径见 docs/frontend/design-system.md §2。
const RAW_PALETTE =
  /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:amber|emerald|green|sky|blue|yellow|red|orange|purple|pink|teal|cyan|indigo|violet|lime|rose|slate|gray|grey|zinc|neutral|stone)-\d{2,3}\b/

/** @type {import('eslint').Rule.RuleModule} */
const noRawPaletteColor = {
  meta: {
    type: 'problem',
    docs: { description: '状态色只用 success / warning / info / destructive 语义 token' },
    schema: [],
    messages: {
      raw: '不要直接使用调色板颜色「{{token}}」，改用 success / warning / info / destructive 语义 token；口径见 docs/frontend/design-system.md。',
    },
  },
  create(context) {
    const check = (node, text) => {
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
