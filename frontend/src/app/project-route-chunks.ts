/**
 * 项目工作台四个页签的重型路由分包入口。
 *
 * 路由注册（router.tsx）与页签预取（WorkspaceLayout）共用这一份 importer：
 * 两处各写一次 `import()` 会让预取落到另一个 chunk 上，等于白预取（HELE-115）。
 *
 * 预取只是提前跑一次动态 import。浏览器自身按模块去重，重复调用不会重复下载；
 * 失败时静默丢弃，用户真正切换页签时照常走路由自己的加载/错误态。
 */
export const projectRouteChunkImporters = {
  prepare: () => import('@/views/projects/PreparePage'),
  writing: () => import('@/views/projects/WritingPage'),
  review: () => import('@/views/projects/ReviewPage'),
  uploading: () => import('@/views/uploading/UploadingPage'),
} as const

export type ProjectTabKey = keyof typeof projectRouteChunkImporters

export function prefetchProjectRoute(key: ProjectTabKey): void {
  void projectRouteChunkImporters[key]().catch(() => {
    // 弱网或发布后旧 hash 失效时会失败；不打扰用户，切换时由路由错误态兜底。
  })
}

function canPrefetchInBackground(): boolean {
  return !('connection' in navigator) || !(navigator.connection as { saveData?: boolean }).saveData
}

/**
 * 浏览器空闲时预取相邻页签。返回取消函数，切换页签或卸载时调用。
 * 开了「省流量」的设备不后台下载，避免替用户烧流量。
 */
export function prefetchProjectRoutesOnIdle(keys: readonly ProjectTabKey[]): () => void {
  if (keys.length === 0 || !canPrefetchInBackground()) return () => {}
  const run = () => keys.forEach((key) => prefetchProjectRoute(key))
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(run, { timeout: 2000 })
    return () => window.cancelIdleCallback(handle)
  }
  // Safari 17 之前没有 requestIdleCallback；退化成一次宏任务，别和首屏抢带宽。
  const handle = window.setTimeout(run, 2000)
  return () => window.clearTimeout(handle)
}