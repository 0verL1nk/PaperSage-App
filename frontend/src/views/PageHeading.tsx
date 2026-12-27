import type { ComponentProps } from 'react'
import { PageHeader } from '@/components/shared'

type Props = Pick<ComponentProps<typeof PageHeader>, 'title' | 'actions' | 'description'>

/** 短标题和页面操作在同一行，空间不足时整组换行。 */
export function PageHeading(props: Props) {
  return <PageHeader {...props} className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:items-center" />
}
