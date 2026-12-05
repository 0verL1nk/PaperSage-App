import { describe, expect, it } from 'vitest'
import { describeRunFailure, isModelUnavailableFailure } from './run-failure'

describe('isModelUnavailableFailure', () => {
  it('recognizes the server wording for exhausted model quota', () => {
    expect(isModelUnavailableFailure('所有检查单元都失败了（27 个）：模型调用达到限额，请稍后重试')).toBe(true)
    expect(isModelUnavailableFailure('模型调用达到限额，请稍后重试')).toBe(true)
  })

  it('recognizes a missing or broken model configuration', () => {
    expect(isModelUnavailableFailure('尚未配置可用的 AI 模型，请先在设置里配置模型后再运行检查')).toBe(true)
    expect(isModelUnavailableFailure('模型配置不可用，请重新配置后再运行检查')).toBe(true)
    expect(isModelUnavailableFailure('模型 API Key 无效或已过期')).toBe(true)
  })

  it('leaves content and infrastructure failures alone', () => {
    expect(isModelUnavailableFailure('本单元达到步数上限，未产出结论')).toBe(false)
    expect(isModelUnavailableFailure('读取项目材料失败：connection reset')).toBe(false)
    expect(isModelUnavailableFailure('')).toBe(false)
  })
})

describe('describeRunFailure', () => {
  it('points a shared-model user at configuring their own model', () => {
    const notice = describeRunFailure('模型调用达到限额，请稍后重试', { hasOwnProvider: false })
    expect(notice.isModelUnavailable).toBe(true)
    expect(notice.title).toBe('模型暂时不可用')
    expect(notice.detail).toContain('配置自己的模型')
    expect(notice.detail).not.toContain('请稍后重试')
  })

  it('tells a user with their own model that it was the model side, not their writing', () => {
    const notice = describeRunFailure('模型调用达到限额，请稍后重试', { hasOwnProvider: true })
    expect(notice.isModelUnavailable).toBe(true)
    expect(notice.detail).toContain('不是你写的章节')
  })

  it('passes other reasons through unchanged', () => {
    const notice = describeRunFailure('读取检查单元失败', { hasOwnProvider: true })
    expect(notice.isModelUnavailable).toBe(false)
    expect(notice.title).toBe('检查没能跑完')
    expect(notice.detail).toBe('读取检查单元失败')
  })

  it('never leaves an empty message', () => {
    const notice = describeRunFailure('', { hasOwnProvider: true })
    expect(notice.detail.length).toBeGreaterThan(0)
  })
})
