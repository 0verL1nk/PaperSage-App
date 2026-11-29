/** 检查页项目快照：复用后端已有的只读 review/options。 */
import { get, PAGE_QUERY_TIMEOUT_MS } from '@/services'
import { REVIEW } from './api-routes'

export type ReviewRoot = { path: string; title?: string; isDefault?: boolean }
export type ReviewSnapshotFile = { path: string; content: string }

export type ReviewOptions = {
  roots: ReviewRoot[]
  snapshot: ReviewSnapshotFile[]
  snapshotTruncated: boolean
  warnings: string[]
}

export function fetchReviewOptions(projectId: string): Promise<ReviewOptions> {
  return get<ReviewOptions>(REVIEW.options(projectId), {
    timeout: PAGE_QUERY_TIMEOUT_MS,
    skipGlobalLoading: true,
  })
}
