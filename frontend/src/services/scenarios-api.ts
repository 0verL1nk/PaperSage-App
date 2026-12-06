/** 论文场景配置（公开只读）。前端不复制骨架定义，统一从这里取。 */
import { useQuery } from '@tanstack/react-query'

import { get } from '@/services'
import { useSessionStore } from '@/store'
import type { ProjectScenario } from '@/types/projects'
import type { ScenarioProfile } from '@/types/scenario'
import { SCENARIOS } from './api-routes'
import { GUEST_SCENARIOS } from './guest-scenarios'

export const scenarioKeys = {
  all: (isGuest: boolean) => ['scenarios', isGuest ? 'guest' : 'account'] as const,
}

export function useScenarios() {
  // 游客工作区的硬约束是零云调用：场景档案与骨架随构建产物下发，不发公开配置请求。
  const isGuest = useSessionStore((state) => state.isGuest)
  return useQuery({
    queryKey: scenarioKeys.all(isGuest),
    queryFn: async () => isGuest
      ? GUEST_SCENARIOS
      : (await get<ScenarioProfile[]>(SCENARIOS.list)) ?? [],
    staleTime: Infinity,
  })
}

/** 按项目场景取配置；配置尚未加载或未知时返回 null，调用方跳过场景规则。 */
export function scenarioProfile(
  profiles: ScenarioProfile[] | undefined,
  key: ProjectScenario | string | undefined,
): ScenarioProfile | null {
  if (!profiles || !key) return null
  return profiles.find((profile) => profile.key === key) ?? null
}

/** 场景配置读取失败时的中文名，避免把内部 key 直接显示给用户。 */
export function scenarioFallbackLabel(key: ProjectScenario | string): string {
  if (key === 'intro_paper') return '入门级学术小论文'
  if (key === 'undergraduate_thesis') return '本科毕业论文'
  return '当前场景'
}
