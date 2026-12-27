import type { ReactNode } from 'react'

import { BrandMark } from '@/components/shared/brand-mark'
import lakeTall from './assets/lake-tall.webp'

/**
 * 登录/注册/找回/重置/验证共用版式：窄屏顶部短图，宽屏左侧完整竖图，表单列独立。
 * 图片只做装饰，品牌标识仍复用共享 BrandMark。
 */
export function AuthShell({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="h-[100dvh] w-full overflow-y-auto overscroll-contain bg-background p-3 font-sans lg:grid lg:grid-cols-[minmax(0,48fr)_minmax(0,52fr)] lg:gap-[25px] lg:p-[18px]">
      <div
        aria-hidden="true"
        className="relative h-[clamp(76px,16dvh,160px)] w-full overflow-hidden rounded-2xl bg-muted lg:h-auto lg:min-h-[calc(100dvh-36px)]"
      >
        <img
          data-testid="auth-art"
          src={lakeTall}
          alt=""
          className="absolute inset-0 size-full object-cover object-[50%_39%] lg:object-center"
        />
        <div className="absolute left-5 top-5 flex items-center gap-2 rounded-lg bg-cover-paper/95 px-2.5 py-1.5 shadow-sm backdrop-blur-sm lg:left-[50px] lg:top-[50px]">
          <BrandMark className="size-6 rounded-md" />
          <span className="text-[19px] font-bold tracking-[-0.04em] text-cover-ink">PaperSage</span>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-col px-1.5 py-5 sm:px-4 lg:justify-center lg:px-8 lg:py-[50px]">
        <div className="mx-auto w-full max-w-[362px]">{children}</div>
        {footer ? <div className="mx-auto mt-6 flex w-full max-w-[362px] justify-center">{footer}</div> : null}
      </div>
    </main>
  )
}
