import { useSyncExternalStore } from 'react'

/**
 * 布局断点的唯一真源：手机 <1024，四栏宽屏 ≥1280。
 * 首帧就按真实视口求值（不经过 effect），避免先画桌面布局再跳成手机布局的闪烁。
 */
export const MOBILE_BREAKPOINT = 1024
export const WIDE_BREAKPOINT = 1280

function subscribeViewport(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

function useViewportWidth() {
  return useSyncExternalStore(
    subscribeViewport,
    () => window.innerWidth,
    () => MOBILE_BREAKPOINT,
  )
}

export function useIsMobile() {
  return useViewportWidth() < MOBILE_BREAKPOINT
}

export function useIsWide() {
  return useViewportWidth() >= WIDE_BREAKPOINT
}
