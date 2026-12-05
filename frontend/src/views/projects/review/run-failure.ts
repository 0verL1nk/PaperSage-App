/**
 * 检查任务失败原因归类。
 *
 * 服务端已经把人能看懂的原因写进 run.error（`server/internal/agent/service.go` 的
 * friendlyErr 与 `server/internal/review/orchestrator.go` 的 failRun）。这里只挑出其中一类：
 * 模型不可用。这类失败光说「重试」没用——用户需要的是配置自己的模型；
 * 其余原因原样展示，不做任何猜测。
 *
 * 判定依据是服务端固定文案里的片段。改服务端文案时同步这里：
 * 漏改只会退回「原样展示」，不会把普通失败误报成模型问题。
 */

const MODEL_UNAVAILABLE_MARKERS = [
  '模型调用达到限额', // 429：额度用尽或被限流
  '尚未配置可用的 AI 模型', // 创建检查时没有任何可用模型
  '模型配置不可用', // 起跑时解析模型失败
  '模型 API Key 无效', // 401：凭据失效
]

/** 这次失败是不是「模型这边不可用」，而不是项目内容或网络的问题。 */
export function isModelUnavailableFailure(errorText: string): boolean {
  const text = errorText.trim()
  if (!text) return false
  return MODEL_UNAVAILABLE_MARKERS.some((marker) => text.includes(marker))
}

export interface RunFailureNotice {
  isModelUnavailable: boolean
  title: string
  detail: string
}

/**
 * 把 run.error 转成页面上要展示的一句话。
 * hasOwnProvider = 用户在设置里配了自己的服务商；没有则说明用的是平台默认模型。
 */
export function describeRunFailure(errorText: string, options: { hasOwnProvider: boolean }): RunFailureNotice {
  const text = errorText.trim()
  if (!isModelUnavailableFailure(text)) {
    return { isModelUnavailable: false, title: '检查没能跑完', detail: text || '请稍后重试。' }
  }
  const detail = options.hasOwnProvider
    ? '刚才是模型这边没跑起来（多半是额度用完或被限流），不是你写的章节有问题。检查范围和章节选择都还在，可以直接重试，或换一个模型。'
    : '你现在用的是平台默认模型，它可能已经用完额度。配置自己的模型后就能继续检查，检查范围和章节选择都还在。'
  return { isModelUnavailable: true, title: '模型暂时不可用', detail }
}
