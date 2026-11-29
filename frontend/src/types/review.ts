/** 检查页与服务端 review-runs 契约（server/internal/review）。 */

import type { ReviewDimensionKey, ReviewScope } from '@/types/research'

export type ReviewRunStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'
export type ReviewUnitStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'reused' | 'cancelled'

export interface ReviewRootOption {
  path: string
  title: string
  isDefault: boolean
}

export interface ReviewUnitOption {
  id: string
  title: string
  kind: string
  filePaths: string[]
  sectionIds?: string[]
  order: number
  sizeBytes: number
  empty: boolean
}

export interface ReviewFileOption {
  path: string
  sizeBytes: number
  kind: 'tex' | 'bib'
  referenced: boolean
  unitId?: string
}

export interface ReviewDimensionOption {
  key: ReviewDimensionKey
  label: string
  scope: 'chapter' | 'collection'
  description: string
}

export interface ReviewPlanOption {
  status: 'adopted' | 'candidate' | 'missing'
  artifactId?: string
  revision?: number
  sections?: Array<{ id: string; title: string; filePath?: string }>
}

export interface ReviewOptions {
  scenario: string
  scenarioLabel: string
  roots: ReviewRootOption[]
  units: ReviewUnitOption[]
  files: ReviewFileOption[]
  dimensions: ReviewDimensionOption[]
  plan: ReviewPlanOption
  limits: { maxFiles: number; maxUnits: number; maxSnapshotBytes: number }
  snapshot: Array<{ path: string; content: string }>
  snapshotTruncated: boolean
  warnings: string[]
}

export interface ReviewUnitView {
  id: string
  seq: number
  kind: string
  label: string
  filePaths: string[]
  sectionIds?: string[]
  dimensions: ReviewDimensionKey[]
  status: ReviewUnitStatus
  error?: string
  agentRunId?: string
  reused: boolean
  findings: number
  startedAt?: string
  completedAt?: string
}

export interface ReviewProgress {
  total: number
  finished: number
  reused: number
  failed: number
  current: string[]
}

export interface ReviewRunView {
  id: string
  status: ReviewRunStatus
  error?: string
  scope: ReviewScope
  incremental: boolean
  modelName?: string
  artifactId?: string
  artifactRevision?: number
  progress: ReviewProgress
  units: ReviewUnitView[]
  startedAt?: string
  completedAt?: string
  createdAt: string
  elapsedMs: number
}

export interface CreateReviewRunInput {
  clientRequestId: string
  scope: {
    filePaths: string[]
    dimensions: ReviewDimensionKey[]
    incremental: boolean
  }
}
