import { afterEach, describe, expect, it, vi } from 'vitest'

// 记录哪些分包被真正动态加载，避免在单测里拉起 Monaco/react-pdf 真包。
const { loaded } = vi.hoisted(() => ({ loaded: [] as string[] }))

vi.mock('@/views/projects/PreparePage', () => {
  loaded.push('prepare')
  return { PreparePage: () => null }
})
vi.mock('@/views/projects/WritingPage', () => {
  loaded.push('writing')
  return { WritingPage: () => null }
})
vi.mock('@/views/projects/ReviewPage', () => {
  loaded.push('review')
  return { ReviewPage: () => null }
})
vi.mock('@/views/uploading/UploadingPage', () => {
  loaded.push('uploading')
  return { UploadingPage: () => null }
})

import { prefetchProjectRoute, prefetchProjectRoutesOnIdle } from './project-route-chunks'

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'connection')
})

describe('工作台路由分包预取', () => {
  it('按页签加载对应的路由分包', async () => {
    prefetchProjectRoute('writing')

    await vi.waitFor(() => expect(loaded).toContain('writing'))
  })

  it('空闲时预取传入的相邻页签，取消后不再触发', async () => {
    let idleCallback: IdleRequestCallback | undefined
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      idleCallback = callback
      return 1
    })
    const cancelIdle = vi.fn()
    vi.stubGlobal('cancelIdleCallback', cancelIdle)

    const cancel = prefetchProjectRoutesOnIdle(['prepare'])
    expect(loaded).not.toContain('prepare')

    idleCallback?.({ didTimeout: false, timeRemaining: () => 50 })
    await vi.waitFor(() => expect(loaded).toContain('prepare'))

    cancel()
    expect(cancelIdle).toHaveBeenCalledWith(1)
  })

  it('开启省流量的设备不后台预取', () => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true })
    const requestIdle = vi.fn()
    vi.stubGlobal('requestIdleCallback', requestIdle)

    prefetchProjectRoutesOnIdle(['review'])()

    expect(requestIdle).not.toHaveBeenCalled()
    expect(loaded).not.toContain('review')
  })
})