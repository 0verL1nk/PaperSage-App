// 手写原生控件不会继承 shadcn 原语的键盘、焦点与主题行为；
// 页面统一用 components/ui 的 Checkbox / RadioGroup / Select / Textarea / FileInput。
const BANNED_INPUT_TYPES = new Set(['checkbox', 'radio', 'file'])

/** 取 JSX 属性的字符串值：type="file" 与 type={'file'} 都算。 */
function literalValue(attribute) {
  const value = attribute?.value
  if (!value) return null
  if (value.type === 'Literal') return value.value
  if (value.type === 'JSXExpressionContainer' && value.expression.type === 'Literal') {
    return value.expression.value
  }
  return null
}

/** @type {import('eslint').Rule.RuleModule} */
const noNativeFormControl = {
  meta: {
    type: 'problem',
    docs: { description: '页面不得手写原生表单控件，改用 components/ui 原语' },
    schema: [],
    messages: {
      element: '不要手写原生 <{{name}}>，改用 @/components/ui 的 {{use}}。',
      input: '不要手写原生 <input type="{{type}}">，改用 @/components/ui 的 {{use}}。',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier') return
        const name = node.name.name
        if (name === 'select' || name === 'textarea') {
          context.report({
            node,
            messageId: 'element',
            data: { name, use: name === 'select' ? 'Select' : 'Textarea' },
          })
          return
        }
        if (name !== 'input') return
        // 只认字面量 type：spread 进来的 type（如 react-dropzone 的 getInputProps）静态不可知，
        // 这类隐藏文件框统一收敛到 components/ui/file-input.tsx，靠评审补位。
        const typeAttribute = node.attributes.find(
          (attribute) => attribute.type === 'JSXAttribute' && attribute.name.name === 'type',
        )
        const type = literalValue(typeAttribute)
        if (typeof type === 'string' && BANNED_INPUT_TYPES.has(type)) {
          context.report({
            node,
            messageId: 'input',
            data: {
              type,
              use: type === 'file' ? 'FileInput' : type === 'radio' ? 'RadioGroup' : 'Checkbox',
            },
          })
        }
      },
    }
  },
}

export default noNativeFormControl
