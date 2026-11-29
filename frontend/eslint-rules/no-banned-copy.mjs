import { findBannedCopy } from './banned-copy.mjs'

// 只扫可能渲染给用户的文本：JSX 文本、字符串字面量（含 JSX 属性值）、模板字面量。
// 注释不产生节点；正则字面量是待匹配的服务端原文（如 /不支持的产物类型/），不渲染给用户。
/** @type {import('eslint').Rule.RuleModule} */
const noBannedCopy = {
  meta: {
    type: 'problem',
    docs: { description: '界面文案不得出现内部术语、拟人化表述或半成品占位词' },
    schema: [],
    messages: {
      banned: '界面文案避免「{{term}}」，改用「{{use}}」；口径见 docs/frontend/ux-copy.md。',
    },
  },
  create(context) {
    const check = (node, text) => {
      for (const hit of findBannedCopy(text)) {
        context.report({
          node,
          messageId: 'banned',
          data: { term: hit.term, use: hit.use },
        })
      }
    }
    return {
      JSXText(node) {
        check(node, node.value)
      },
      Literal(node) {
        if (!node.regex && typeof node.value === 'string') check(node, node.value)
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw)
      },
    }
  },
}

export default noBannedCopy
