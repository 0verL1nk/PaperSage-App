import { QueryClient } from '@tanstack/react-query'

/**
 * 页面查询用 networkMode: 'always'。TanStack Query 默认的 'online' 会在断网时
 * 直接挂起查询：queryFn 和任何客户端超时都不会启动，页面就永远停在加载态，
 * 用户看不到错误与重试。让查询照常发起，传输层失败或超时后由页面错误态接管。
 *
 * 查询失败的全局 toast 只由 requestApi 弹（每个请求一条，按错误文案合并）；
 * QueryCache 不再重复弹，否则同一次失败会出现「请求失败」两条（HELE-22）。
 */
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: false,
        networkMode: 'always',
      },
      mutations: {
        retry: false,
      },
    },
  })
}
