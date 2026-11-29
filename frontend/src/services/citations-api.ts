/** DOI / arXiv 元数据解析：服务端只回权威源字段，前端负责去重与落盘。 */
import { postJson } from '@/services'
import { CITATIONS } from '@/services/api-routes'

export type ResolvedEntry = {
  type: string
  key: string
  /** 已按 BibTeX 规则转义；doi/url/eprint 保持原样。 */
  fields: Record<string, string>
  bibtex: string
}

export type ResolveCitationResult = {
  kind: 'doi' | 'arxiv'
  value: string
  entry: ResolvedEntry
  warnings: string[]
}

/** 解析一个 DOI 或 arXiv 编号；失败抛 FrontendApiError（status 区分 404/429/502）。 */
export function resolveCitation(identifier: string) {
  return postJson<ResolveCitationResult, { identifier: string }>(
    CITATIONS.resolve,
    { identifier },
    { skipGlobalLoading: true },
  )
}
