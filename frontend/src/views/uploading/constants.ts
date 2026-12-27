/** Constants for the uploading module. */

export const ACCEPTED_FILE_TYPES: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'text/plain': ['.txt'],
  'text/markdown': ['.md'],
}

export const ACCEPTED_EXTENSIONS = Object.values(ACCEPTED_FILE_TYPES).flat()

/** 上传区提示与拒绝文案共用的格式清单，避免加格式时漏改一处。 */
export const ACCEPTED_FORMATS_LABEL = 'PDF、DOCX、TXT、MD'

export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024 // 50 MB

export const MOBILE_BREAKPOINT = 1024

export const PANEL_SIZES = {
  /** Three-pane layout: folder tree | table + filters | preview */
  folder: 18,
  table: 44,
  preview: 38,
  /** Minimum panel sizes */
  minFolder: 12,
  minTable: 30,
  minPreview: 20,
} as const

export const FILE_TYPE_LABELS = [
  { value: 'all', label: '全部' },
  { value: 'application/pdf', label: 'PDF' },
  { value: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'DOCX' },
  { value: 'text/plain', label: 'TXT' },
  { value: 'text/markdown', label: 'MD' },
] as const

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function getShortType(mimeType: string): string {
  if (mimeType === 'application/pdf') return 'PDF'
  if (mimeType.includes('wordprocessingml')) return 'DOCX'
  if (mimeType === 'text/plain') return 'TXT'
  if (mimeType === 'text/markdown') return 'MD'
  return mimeType.split('/').pop()?.toUpperCase() ?? 'Unknown'
}

export type DocumentStatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export interface DocumentStatusMeta {
  label: string
  tone: DocumentStatusTone
  detail: string
}

/** 资料状态单一真源：严格区分「已上传」与「可检索」，不得虚报未完成索引。 */
export function describeDocumentStatus(doc: { status: string; sourceId?: string | null }): DocumentStatusMeta {
  switch (doc.status) {
    case 'staged':
      return {
        label: '待确认',
        tone: 'warning',
        detail: '尚未入库，确认添加后才会保存到资料库。',
      }
    case 'uploaded':
      return {
        label: '已上传',
        tone: 'neutral',
        detail: doc.sourceId
          ? '已关联来源，可前往文献库绑定；不代表已建立检索索引。'
          : '已完成文件上传，尚未建立可检索索引。',
      }
    case 'processing':
    case 'extracting':
    case 'indexing':
      return {
        label: '解析中',
        tone: 'info',
        detail: '正在解析文本或建立索引，尚未完成。',
      }
    case 'indexed':
      return {
        label: '可检索',
        tone: 'success',
        detail: '已完成文本解析与检索索引。',
      }
    case 'ready':
      return {
        label: '已就绪',
        tone: 'success',
        detail: '资料已就绪，可用于阅读与核对。',
      }
    case 'failed':
      return {
        label: '解析失败',
        tone: 'danger',
        detail: '文本解析未完成，仍可预览原文件或重新上传。',
      }
    default:
      return {
        label: doc.status || '状态未知',
        tone: 'neutral',
        detail: '当前状态暂无法确认。',
      }
  }
}
