import { cn } from '@/lib/utils'

export function BrandMark({ className }: { className?: string }) {
  return (
    <picture className="inline-flex shrink-0">
      <source type="image/svg+xml" srcSet="/art/book.svg" />
      <img src="/app-icon.png" alt="" className={cn('size-6', className)} />
    </picture>
  )
}
