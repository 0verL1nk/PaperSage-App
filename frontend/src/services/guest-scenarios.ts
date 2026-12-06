/**
 * 游客离线可用的场景档案与文件骨架。
 *
 * 游客工作区的硬约束是零云调用，不能请求 /api/v1/scenarios；但切换场景、场景自检与
 * 新建项目的章节骨架又必须和账号一致。因此这里使用由 server/internal/scenario 生成的
 * 同源数据：`go test ./internal/scenario -run TestGuestScenarioBundle -update-guest-scenarios`
 * 重新生成，Go 侧测试会对漂移直接报错。
 */
import bundle from './guest-scenarios.generated.json'
import type { ScenarioProfile } from '@/types/scenario'

export interface GuestScenarioFile {
  path: string
  content: string
}

export interface GuestScenarioProfile extends ScenarioProfile {
  files: GuestScenarioFile[]
}

export const GUEST_SCENARIOS = bundle as unknown as GuestScenarioProfile[]

/** 按场景取新建项目要写入的文件；未知场景退回本科毕业论文。 */
export function guestScenarioFiles(scenario: string): GuestScenarioFile[] {
  const profiles = GUEST_SCENARIOS
  return (profiles.find((profile) => profile.key === scenario)
    ?? profiles.find((profile) => profile.key === 'undergraduate_thesis')
    ?? profiles[0])?.files ?? []
}
