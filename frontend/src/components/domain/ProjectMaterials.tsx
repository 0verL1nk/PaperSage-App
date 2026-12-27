import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Layers } from 'lucide-react'
import { useDocuments } from '@/services/files-api'
import { Button } from '@/components/ui/button'
import type { ProjectDocument } from '@/types/files'

export function MaterialList({ items }: { items: ProjectDocument[] }) {
  return <ul className="divide-y">
    {items.map(doc => {
      const format = doc.name.includes('.') ? doc.name.split('.').at(-1)?.toUpperCase() : undefined
      const size = doc.size < 1024 ? doc.size + ' B' : doc.size < 1048576
        ? Math.ceil(doc.size / 1024) + ' KB' : (doc.size / 1048576).toFixed(1) + ' MB'
      const date = doc.updatedAt || doc.createdAt
      return <li className="flex min-h-[66px] items-center gap-3 py-3 text-body-sm" key={doc.id}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-accent text-caption font-semibold text-accent-foreground">
          {format && format.length <= 4 ? format : 'FILE'}
        </span>
        <div className="min-w-0 [overflow-wrap:anywhere]"><span>{doc.name}</span>
          <p className="text-caption text-muted-foreground">
            {date && Number.isFinite(Date.parse(date)) && new Date(date).toLocaleDateString() + ' · '}{size}
          </p>
        </div>
      </li>
    })}
  </ul>
}

export function ProjectMaterials({ projectId, review = false }: { projectId: string; review?: boolean }) {
  const { i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  const query = useDocuments(projectId, null, true)
  const items = query.data?.filter(doc => doc.projectId === projectId).slice(0, 3) ?? []
  if (review && !items.length && !query.error) return null
  return <section className="min-w-0">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
      <h2 className={review ? 'text-body font-semibold' : 'text-h3'}>{en ? 'Project materials' : '项目资料'}</h2>
      <Link className="inline-flex min-h-[44px] items-center gap-2 text-body-sm text-primary hover:underline"
        to="/project/$projectId/uploading" params={{ projectId }}><Layers className="size-4" />{en ? 'Open library' : '查看资料库'}</Link>
    </div>
    {query.error ? <Button variant="outline" onClick={() => void query.refetch()}>{en ? 'Retry loading materials' : '重新读取资料'}</Button> :
      query.isPending ? <p role="status">{en ? 'Loading…' : '正在读取资料…'}</p> :
      items.length ? <div className="border-t"><MaterialList items={items} /></div> :
      <p className="text-body-sm text-muted-foreground">{en ? 'No materials yet.' : '暂无资料，可从资料库添加。'}</p>}
  </section>
}
