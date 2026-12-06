import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { clearSessionTokens, resetGlobalLoading } from '@/store'

afterEach(() => {
  cleanup()
  clearSessionTokens()
  resetGlobalLoading()
  window.localStorage.clear()
})

// jsdom 不实现 ResizeObserver；文档预览等组件依赖它。
// stub：observe 时异步回调一次（带目标元素），内容不变则不再触发。
const liveObservers = new Set<ResizeObserverStub>()

class ResizeObserverStub implements ResizeObserver {
  private targets = new Set<Element>()
  private callback: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb
    liveObservers.add(this)
  }
  observe(target: Element) {
    this.targets.add(target)
    queueMicrotask(() => {
      // 卸载/测试结束后队列里的回调仍会执行；目标若已不被观察就丢弃，
      // 否则会把上一个测试的 setState 带进下一个测试（跨测试泄漏）。
      if (!this.targets.has(target)) return
      this.callback(
        [{
          target,
          contentRect: target.getBoundingClientRect(),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      )
    })
  }
  unobserve(target: Element) { this.targets.delete(target) }
  disconnect() {
    this.targets.clear()
    liveObservers.delete(this)
  }
}
globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver

// 兜底：没有在组件卸载时 disconnect 的观察者不留到下一个测试。
afterEach(() => {
  for (const observer of liveObservers) observer.disconnect()
  liveObservers.clear()
})

// Radix Select uses pointer capture for mouse selection; jsdom does not implement it.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => undefined
  Element.prototype.releasePointerCapture = () => undefined
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined
