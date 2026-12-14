import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'

import { routeTree } from './router'

// 老文档与外部链接仍在用 /login、/register；它们必须落到 /auth，而不是 404。
describe('旧鉴权入口重定向', () => {
  it.each(['/login', '/register'])('%s 转到 /auth 并保留 redirect 参数', async (path) => {
    const router = createRouter({
      routeTree,
      context: { queryClient: undefined as never },
      history: createMemoryHistory({ initialEntries: [`${path}?redirect=%2Fproject%2Fp1%2Fwriting`] }),
    })

    await router.load()

    expect(router.state.location.pathname).toBe('/auth')
    expect(router.state.location.search).toEqual({ redirect: '/project/p1/writing' })
  })
})
