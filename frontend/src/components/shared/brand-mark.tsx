import { cn } from '@/lib/utils'

/**
 * 登录页与应用壳共用同一枚品牌图标。
 * 以前 /auth 用 app-icon.png、/app 顶栏画一个「S」方块，两处视觉分裂；图标只在这里定义。
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src="/app-icon.png"
      alt=""
      className={cn('size-6 rounded-md ring-1 ring-black/5 dark:ring-white/10', className)}
    />
  )
}
