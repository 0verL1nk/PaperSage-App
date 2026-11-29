import { afterEach, describe, expect, it, vi } from 'vitest'

import { streamReviewRun } from '@/services/review-api'
import type { ReviewRunView } from '@/types/review'
import * as env from '@/lib/env'

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function snapshot(status: ReviewRunView['status']): string {
  return JSON.stringify({
    id: 'run-1', status, scope: { dimensions: [], files: [], incremental: false },
    incremental: false, progress: { total: 1, finished: 0, reused: 0, failed: 0, current: [] },
    units: [], createdAt: '2026-11-29T10:00:00+08:00', elapsedMs: 0,
  })
}

function collect(chunks: string[]) {
  vi.stubGlobal('fetch', vi.fn(async () => sseResponse(chunks)))
  const seen: string[] = []
  let done = 0
  return streamReviewRun('project-1', 'run-1', {
    onSnapshot: (run) => seen.push(run.status),
    onDone: () => { done += 1 },
  }).then(() => ({ seen, done }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('streamReviewRun', () => {
  it('跨分片解析快照，done 后结束', async () => {
    vi.spyOn(env, 'getRequiredApiBaseUrl').mockReturnValue('https://api.example.com/')
    const result = await collect([
      `event: snapshot\r\ndata: ${snapshot('running')}\r\n\r\n: ping\n\nevent: snapshot\ndata: ${snapshot('succeeded').slice(0, 20)}`,
      `${snapshot('succeeded').slice(20)}\n\nevent: done\ndata: {}\n\n`,
    ])

    expect(result.seen).toEqual(['running', 'succeeded'])
    expect(result.done).toBe(1)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/projects/project-1/review-runs/run-1/events',
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'text/event-stream' }) }),
    )
  })

  it('error 事件转成可读错误', async () => {
    vi.spyOn(env, 'getRequiredApiBaseUrl').mockReturnValue('https://api.example.com')
    await expect(collect(['event: error\ndata: {"info":"读取检查进度失败"}\n\n']))
      .rejects.toThrow('检查进度读取失败')
  })

  it('200 HTML 回退不能被当成空进度', async () => {
    vi.spyOn(env, 'getRequiredApiBaseUrl').mockReturnValue('https://api.example.com')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })))
    await expect(streamReviewRun('project-1', 'run-1', { onSnapshot: () => {} }))
      .rejects.toThrow('检查进度读取失败')
  })
})
