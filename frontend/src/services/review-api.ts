/**
 * 检查任务（review-runs）API：范围选项、创建、进度订阅、取消。
 *
 * 进度用 fetch + ReadableStream 订阅 SSE（EventSource 带不了 Authorization、
 * 也拿不到中止控制）。状态真相在服务端 DB，断线后重新 Get 即可恢复。
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getRequiredApiBaseUrl } from '@/lib/env'
import { get, PAGE_QUERY_TIMEOUT_MS, postJson } from '@/services'
import { REVIEW } from '@/services/api-routes'
import { GuestCapabilityError } from '@/services/guest-local-workspace'
import { getAccessToken, useSessionStore } from '@/store'
import type { CreateReviewRunInput, ReviewOptions, ReviewRunView } from '@/types/review'

const KEY = 'review-runs'

export const reviewKeys = {
  options: (projectId: string) => ['review-options', projectId] as const,
  runs: (projectId: string) => [KEY, projectId] as const,
}

function requireSignedIn() {
  if (useSessionStore.getState().isGuest) throw new GuestCapabilityError('提交前检查')
}

export function useReviewOptions(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: reviewKeys.options(projectId),
    enabled: enabled && Boolean(projectId),
    queryFn: async () => {
      requireSignedIn()
      return get<ReviewOptions>(REVIEW.options(projectId), {
        timeout: PAGE_QUERY_TIMEOUT_MS,
        skipGlobalLoading: true,
      })
    },
  })
}

export function useReviewRuns(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: reviewKeys.runs(projectId),
    enabled: enabled && Boolean(projectId),
    queryFn: async () => {
      requireSignedIn()
      return (await get<ReviewRunView[]>(REVIEW.runs(projectId), {
        timeout: PAGE_QUERY_TIMEOUT_MS,
        skipGlobalLoading: true,
      })) ?? []
    },
  })
}

export function useCreateReviewRun(projectId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateReviewRunInput) => {
      requireSignedIn()
      return postJson<ReviewRunView>(REVIEW.runs(projectId), input, { skipGlobalLoading: true })
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reviewKeys.runs(projectId) })
    },
  })
}

export function useCancelReviewRun(projectId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (runId: string) => {
      requireSignedIn()
      return postJson<ReviewRunView>(REVIEW.cancelRun(projectId, runId), {}, { skipGlobalLoading: true })
    },
    onSuccess: (run) => {
      qc.setQueryData<ReviewRunView[]>(reviewKeys.runs(projectId), (runs) =>
        runs?.map((item) => (item.id === run.id ? run : item)),
      )
    },
  })
}

/** 是否还需要订阅进度 */
export function isLiveRun(run: { status: string } | null | undefined): boolean {
  return run?.status === 'queued' || run?.status === 'running'
}

/**
 * 订阅一次检查的进度。服务端每秒推一份 RunDTO 快照，终态后推 done 并关流。
 * 只关闭本次订阅；不取消任务本身（取消要走 cancel 接口）。
 */
export async function streamReviewRun(
  projectId: string,
  runId: string,
  opts: {
    signal?: AbortSignal
    onSnapshot: (run: ReviewRunView) => void
    onDone?: (run: ReviewRunView | null) => void
  },
): Promise<void> {
  requireSignedIn()
  const baseUrl = getRequiredApiBaseUrl().replace(/\/$/, '')
  const res = await fetch(`${baseUrl}${REVIEW.runEvents(projectId, runId)}`, {
    headers: {
      Accept: 'text/event-stream',
      Authorization: `Bearer ${getAccessToken() ?? ''}`,
    },
    signal: opts.signal,
  })
  if (!res.ok || !res.body) throw new Error('检查进度读取失败，请刷新页面重试')
  if (res.headers.get('Content-Type')?.split(';')[0].trim() !== 'text/event-stream') {
    throw new Error('检查进度读取失败，请刷新页面重试')
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let last: ReviewRunView | null = null
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      let separator: RegExpExecArray | null
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const chunk = buffer.slice(0, separator.index)
        buffer = buffer.slice(separator.index + separator[0].length)
        const lines = chunk.split(/\r?\n/)
        let event = 'message'
        const data: string[] = []
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line === 'data') data.push('')
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (!data.length) continue
        const payload = data.join('\n')
        if (event === 'error') throw new Error('检查进度读取失败，请刷新页面重试')
        if (event === 'done') {
          opts.onDone?.(last)
          return
        }
        try {
          last = JSON.parse(payload) as ReviewRunView
          opts.onSnapshot(last)
        } catch {
          throw new Error('检查进度格式异常，请刷新页面重试')
        }
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
