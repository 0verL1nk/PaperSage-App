// 面向用户的文案禁用词表：唯一的机器可读来源。
// ESLint 规则（no-banned-copy.mjs）与 scripts/check-i18n-copy.mjs 共用本数组；
// docs/frontend/ux-copy.md 是解释文档，check-i18n-copy.mjs 会校验它覆盖每一个词。
// 新增词：先加到这里，再补 docs/frontend/ux-copy.md 的说明，否则 pnpm lint 失败。
export const BANNED_COPY = [
  { term: '产物', use: '整理记录 / 阅读记录 / 文献比较 / 章节计划 / 章节摘要' },
  { term: '会话', use: '对话' },
  { term: '确定性', use: '格式与结构自检 / 按固定清单自动核对' },
  { term: '置信度', use: '依据较弱，请重点核对' },
  { term: '工具调用', use: '执行步骤 / 检查过程' },
  { term: 'slug', use: '用户只填名称，标识自动生成' },
  { term: '兜底', use: '默认模型 / 备用方案，并说清实际情况' },
  { term: '降级', use: '暂时不可用 / 简化运行，并说明能怎么办' },
  { term: '服务端默认', use: '默认模型' },
  { term: '即将上线', use: '暂不可用，并说明何时可用' },
  { term: '您', use: '你' },
  { term: '研究顾问', use: 'AI 助手' },
  { term: '导师批注', use: '检查意见 / 修改建议 / 写作批注' },
  { term: '导师正在看', use: '正在检查' },
  { term: '请导师', use: '请核对 / 提交检查' },
  { term: '老师批注', use: '检查意见 / 修改建议 / 写作批注' },
  { term: '点下面的按钮', use: '直接写操作对象，不写方位指路' },
  { term: '点击右上角', use: '直接写操作对象，不写方位指路' },
  { term: '在左边勾选', use: '直接写操作对象，不写方位指路' },
  { term: '不会限制你的写法', use: '直接删去这句防守式解释' },
  { term: '不需要逐项填写表格', use: '直接删去这句防守式解释' },
  { term: '可随时退出', use: '直接删去这句常识性说明' },
]

// 纯 ASCII 词按整词匹配（避免 sluggish 之类误伤），中文词按子串匹配。
const MATCHERS = BANNED_COPY.map((entry) => {
  if (/^[a-z]+$/i.test(entry.term)) {
    const word = new RegExp(`\\b${entry.term}\\b`, 'i')
    return { entry, test: (text) => word.test(text) }
  }
  return { entry, test: (text) => text.includes(entry.term) }
})

/** 返回 text 命中的词表项；未命中返回空数组。 */
export function findBannedCopy(text) {
  return MATCHERS.filter(({ test }) => test(text)).map(({ entry }) => entry)
}
