/** 章节计划的场景骨架：只生成候选，采用与否仍由用户决定。 */
import type { ChapterSection } from '@/types/research'
import type { ScenarioProfile } from '@/types/scenario'

/** 新建计划时的建议章节。 */
export function skeletonSections(profile: ScenarioProfile): ChapterSection[] {
  return profile.sections.map((section, index) => ({
    id: section.id,
    title: section.title,
    responsibility: section.responsibility,
    filePath: section.filePath,
    order: index + 1,
  }))
}

/**
 * 保留已有章节原样，只追加当前场景缺少的必需章节。
 * 按 filePath → 标题 → id 依次匹配，避免把用户改过名的章节重复加回来。
 */
export function mergeSkeleton(existing: ChapterSection[], profile: ScenarioProfile): ChapterSection[] {
  const paths = new Set(existing.map((section) => section.filePath).filter(Boolean))
  const titles = new Set(existing.map((section) => section.title))
  const ids = new Set(existing.map((section) => section.id))
  const missing = profile.sections.filter((section) =>
    !paths.has(section.filePath) && !titles.has(section.title) && !ids.has(section.id))
  return [
    ...existing,
    ...missing.map((section, index) => ({
      id: section.id,
      title: section.title,
      responsibility: section.responsibility,
      filePath: section.filePath,
      order: existing.length + index + 1,
    })),
  ]
}
