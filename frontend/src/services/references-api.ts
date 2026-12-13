/** 结构化文献库：列表、DOI/arXiv 导入（先预览后确认）与 .bib 同步。 */
import { useQuery } from '@tanstack/react-query'

import { get, PAGE_QUERY_TIMEOUT_MS, post, put } from '@/services'
import { REFERENCES } from '@/services/api-routes'

export type ReferenceAuthor = {
  family?: string
  given?: string
  literal?: string
}

export type Reference = {
  id: string
  citeKey: string
  entryType: string
  title: string
  authors: ReferenceAuthor[]
  year: number | null
  venue: string
  doi: string
  arxivId: string
  abstract: string | null
  fields: Record<string, string>
  bib: string
  bibPath: string
  revision: number
  importOrigin: string
  linkedSourceId: string | null
  evidenceStatus: string
  evidenceErrorCode?: string
  state: string
  createdAt: string
  updatedAt: string
}

export type ReferenceList = {
  items: Reference[]
  total: number
  page: number
  pageSize: number
}

export type ReferenceImportSource = 'doi' | 'arxiv'

/** 上游元数据的规范化快照；确认导入时原样回放，服务端会校验快照未被改动。 */
export type ResolvedReference = {
  entryType: string
  citeKey: string
  title: string
  authors: ReferenceAuthor[]
  year: number | null
  venue: string
  doi?: string
  arxivId?: string
  abstract?: string
  fields: Record<string, string>
}

export type ImportEntry = {
  citeKey: string
  entryType: string
  title: string
  year: number | null
  action: string
  reason?: string
  message?: string
}

export type ImportResponse = {
  source: string
  dryRun: boolean
  bibPath?: string
  planToken?: string
  snapshotHash?: string
  resolved?: ResolvedReference
  summary: {
    created: number
    updated: number
    unchanged: number
    restored: number
    skipped: number
    errors: number
  }
  entries: ImportEntry[]
}

/** 冲突的两种可选处理；取值与文案由服务端返回的 conflictOptions 决定。 */
export type ReferenceConflictOption = 'keep_db' | 'use_file' | 'skip' | 'rename_db_to_file'

/** 冲突两侧的原样 BibTeX；应用内版本用 citeKey，文件版本用 key。 */
export type ReferenceConflictSide = {
  citeKey?: string
  key?: string
  title?: string
  year?: number | null
  revision?: number
  line?: number
  bib: string
}

export type SyncAction = {
  citeKey: string
  action: string
  reason?: string
  conflictOptions?: string[]
  db?: ReferenceConflictSide
  file?: ReferenceConflictSide
}

export type ReferenceResolution = Record<string, string>

/** 选项文案只由选项值决定，与冲突原因无关，所以原因再多也不会漏文案。 */
export const CONFLICT_OPTION_LABEL: Record<string, string> = {
  keep_db: '保留应用内版本',
  use_file: '采用 .bib 版本',
  rename_db_to_file: '跟随文件改引用键',
  skip: '暂不处理',
}

/** 说明「为什么会冲突」；未知原因不猜，交给更通用的兜底文案。 */
export const CONFLICT_REASON_COPY: Record<string, string> = {
  both_changed: '应用里和 .bib 文件里都改过这一条，内容已经不一样了。',
  file_changed: '只有 .bib 文件改过这一条，应用里还是原样。',
  deleted_in_file: '.bib 文件里删掉了这一条，应用里还在。',
  deleted_in_db: '应用里删除过这一条，但 .bib 文件里还在。',
  cite_key_renamed: '.bib 文件里这一条换了引用键。',
}

export function conflictOptionLabel(option: string): string {
  return CONFLICT_OPTION_LABEL[option] ?? option
}

export function conflictReasonCopy(reason?: string): string {
  if (!reason) return '这一条在应用里和 .bib 文件里不一样。'
  return CONFLICT_REASON_COPY[reason] ?? '这一条在应用里和 .bib 文件里不一样。'
}

export type SyncResponse = {
  strategy: string
  bibPath: string
  dryRun: boolean
  planToken?: string
  summary: {
    clean: number
    created: number
    updated: number
    deleted: number
    restored: number
    skipped: number
    conflict: number
    error: number
  }
  actions: SyncAction[]
}

// 页面自带加载/错误态，关掉全局 toast，避免同一次失败弹两条。
const CONFIG = { skipGlobalLoading: true } as const

export const referenceKeys = {
  list: (projectId: string) => ['references', projectId] as const,
}

export function useReferences(projectId: string, enabled = true) {
  return useQuery({
    queryKey: referenceKeys.list(projectId),
    // 工作台对话框未打开时不请求，避免资料库页面无谓打接口。
    enabled: Boolean(projectId) && enabled,
    queryFn: async () => {
      // shortcut: 一次取前 200 条由前端过滤；文献库超过 200 条后改用服务端 q + 分页。
      return get<ReferenceList>(`${REFERENCES.list(projectId)}?pageSize=200`, {
        timeout: PAGE_QUERY_TIMEOUT_MS,
      })
    },
  })
}

export function previewImport(
  projectId: string,
  input: { source: ReferenceImportSource; identifier: string; bibPath: string },
) {
  return post<ImportResponse>(REFERENCES.import(projectId), { ...input, dryRun: true }, CONFIG)
}

export function confirmImport(
  projectId: string,
  input: {
    source: ReferenceImportSource
    identifier: string
    bibPath: string
    planToken: string
    snapshotHash: string
    resolved: ResolvedReference
  },
) {
  return post<ImportResponse>(REFERENCES.import(projectId), { ...input, dryRun: false }, CONFIG)
}

// 预览与执行带同一份 resolve，服务端才会把同一条冲突展开成同一个动作。
export function previewSync(projectId: string, bibPath: string, resolve: ReferenceResolution = {}) {
  // push：把文献库里的条目推到 .bib，不改库里已有的元数据。
  return post<SyncResponse>(
    REFERENCES.sync(projectId),
    { bibPath, strategy: 'push', dryRun: true, resolve },
    CONFIG,
  )
}

export function confirmSync(
  projectId: string,
  input: { bibPath: string; planToken: string; resolve?: ReferenceResolution },
) {
  return post<SyncResponse>(
    REFERENCES.sync(projectId),
    { ...input, strategy: 'push', dryRun: false },
    CONFIG,
  )
}

/** 把一条文献绑定到项目里某份资料的索引来源，之后引用就能带页码。 */
export function bindReferenceSource(projectId: string, referenceId: string, sourceId: string) {
  return put<Reference>(REFERENCES.source(projectId, referenceId), { sourceId }, CONFIG)
}
