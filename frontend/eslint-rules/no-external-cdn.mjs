// 生产资源必须随构建产物自托管：这些公共 CDN 在国内常超时甚至不可达，
// 曾让写作页 PDF 预览一直转圈（HELE-94）。本地依赖用 ?url 导入，其余放 public/。
const BANNED_CDN_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com']

/** @type {import('eslint').Rule.RuleModule} */
const noExternalCdn = {
  meta: {
    type: 'problem',
    docs: { description: '前端不得从公共 CDN 加载资源，改用本地依赖 ?url 导入或 public/ 自托管' },
    schema: [],
    messages: {
      cdn: '不要从公共 CDN「{{host}}」加载资源：国内常超时并卡死页面。改用本地依赖 ?url 导入或 public/ 自托管。',
    },
  },
  create(context) {
    function check(node, value) {
      if (typeof value !== 'string') return
      const host = BANNED_CDN_HOSTS.find((candidate) => value.includes(candidate))
      if (host) context.report({ node, messageId: 'cdn', data: { host } })
    }
    return {
      Literal(node) {
        check(node, node.value)
      },
      TemplateLiteral(node) {
        for (const quasi of node.quasis) check(quasi, quasi.value.cooked ?? quasi.value.raw)
      },
    }
  },
}

export default noExternalCdn
