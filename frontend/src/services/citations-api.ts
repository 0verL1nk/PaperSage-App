/** DOI / arXiv 元数据解析（后端只解析，不写文件）。 */
import { post } from '@/services'
import { FrontendApiError } from '@/services/errors'
import { CITATIONS } from './api-routes'

export type CitationKind = 'doi' | 'arxiv'

export type CitationResolveEntry = {
  type: string
  key: string
  fields: Record<string, string>
  bibtex: string
}

export type CitationResolveResult = {
  kind: CitationKind
  value: string
  entry: CitationResolveEntry
  warnings: string[]
}

export function resolveCitation(identifier: string): Promise<CitationResolveResult> {
  return post<CitationResolveResult>(CITATIONS.resolve, { identifier }, { skipGlobalLoading: true })
}

/** 把 resolve 失败映射成界面文案；429 额外返回限流标记。 */
export function citationErrorMessage(error: unknown): { message: string; rateLimited: boolean } {
  if (error instanceof FrontendApiError) {
    if (error.status === 429 || error.code === 429) {
      return { message: '试得有点频繁，请等一分钟再试。', rateLimited: true }
    }
    if (error.status === 404 || error.code === 404) {
      return { message: '没有查到这篇文献。请确认编号是否完整，或换一个编号再试。', rateLimited: false }
    }
    if (error.kind === 'network') {
      return { message: '网络好像断开了。检查网络后再试；你的文献库没有被改动。', rateLimited: false }
    }
    if (error.status === 502 || error.code === 502 || error.status === 500) {
      return { message: '文献服务暂时没有响应。请稍后再试；你的文献库没有被改动。', rateLimited: false }
    }
    return { message: error.info || error.message || '文献服务出了点问题，暂时查不到这篇。请稍后再试。', rateLimited: false }
  }
  return { message: '文献服务出了点问题，暂时查不到这篇。请稍后再试。', rateLimited: false }
}
