import { useCallback, useEffect, useState } from 'react'

/**
 * 横向可滚动容器的「右侧还有内容」提示。
 * 元素可能在数据加载后才挂载；滚动、容器尺寸变化（含首帧 observe）都会重算。
 */
export function useOverflowHint(element: HTMLElement | null): {
  hasOverflow: boolean
  syncHint: () => void
} {
  const [hasOverflow, setHasOverflow] = useState(false)

  const syncHint = useCallback(() => {
    if (!element) return
    setHasOverflow(element.scrollWidth - element.clientWidth - element.scrollLeft > 1)
  }, [element])

  useEffect(() => {
    if (!element) return
    // 窗口 resize 会改变容器宽度但不触发 scroll，必须显式重算。
    window.addEventListener('resize', syncHint)
    // 首帧由 ResizeObserver 的初次回调补上，不在 effect 里同步 setState。
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncHint)
    observer?.observe(element)
    return () => {
      window.removeEventListener('resize', syncHint)
      observer?.disconnect()
    }
  }, [element, syncHint])

  return { hasOverflow, syncHint }
}
