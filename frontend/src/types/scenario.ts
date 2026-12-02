/** 论文场景配置（GET /api/v1/scenarios 的只读契约，模板正文不由接口返回）。 */
import type { ProjectScenario } from './projects'

export interface ScenarioSection {
  id: string
  title: string
  responsibility: string
  filePath?: string
  required: boolean
  order: number
}

export interface ScenarioChecks {
  deliveryChain?: string[]
  maxTopLevelSections: number
  requireAbstract: boolean
  requireKeywords: boolean
  requireBibliography: boolean
}

export interface ScenarioProfile {
  key: ProjectScenario
  version: string
  label: string
  summary: string
  placeholders: string[]
  sections: ScenarioSection[]
  checks: ScenarioChecks
  recommendedNormPackKey: string
}
