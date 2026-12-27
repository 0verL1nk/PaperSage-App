import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { useDeleteProject } from '@/services/projects-api'
import type { Project } from '@/types/projects'
import { Button } from '@/components/ui/button'
import { ProjectDeleteDialog } from './ProjectDeleteDialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ArrowRight, MoreHorizontal, Trash2 } from 'lucide-react'

interface ProjectCardProps {
  /** The project to display */
  project: Project
  primary?: boolean
  single?: boolean
  showCoverMenu?: boolean
  layout?: 'cover' | 'row' | 'grid'
  artwork?: number
  /** Callback when clicked */
  onClick?: () => void
  /** 快捷直达写作页；未传时不渲染，避免调用方被路由依赖污染。 */
  onContinue?: () => void
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000)
  if (days <= 0) return '今天更新'
  if (days === 1) return '昨天更新'
  if (days < 7) return `${days} 天前更新`
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日更新`
}

export function ProjectCard({ project, onClick, onContinue, primary, single, showCoverMenu = single, layout, artwork = 0 }: ProjectCardProps) {
  const deleteProject = useDeleteProject(project.id)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  const handleDelete = async () => {
    await deleteProject.mutateAsync()
  }

  const { i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  const cover = layout === 'cover' || single
  const grid = layout === 'grid'
  const scenarioLabel = en ? (project.scenario === 'intro_paper' ? 'Research paper' : 'Undergraduate thesis') : project.scenario === 'intro_paper' ? '学术小论文' : '本科毕业论文'
  const updatedLabel = en && Number.isFinite(Date.parse(project.updated_at))
    ? new Date(project.updated_at).toLocaleDateString() : formatUpdatedAt(project.updated_at)
  const metadata = [scenarioLabel, project.group?.name].filter(Boolean).join(' · ')
  const action = onContinue ? (en ? 'Open editor' : '进入撰写') : (en ? 'Open project' : '打开项目')

  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label={en ? `More actions for ${project.name}` : `${project.name} 的更多操作`}
          className="size-[44px] text-muted-foreground"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" className="min-h-[44px]" onSelect={() => setShowDeleteConfirm(true)}>
          <Trash2 className="size-3.5" />{en ? 'Delete project' : '删除项目'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const actions = <>
    {onContinue && <Button variant={primary ? 'default' : 'ghost'} onClick={onContinue} aria-label={action}
      className="size-[44px] p-0"><ArrowRight /></Button>}
    {more}
  </>
  return (
    <>
      {cover ? <article data-project-cover className={cn('project-cover relative col-span-full flex min-h-[198px] flex-col items-start justify-center overflow-hidden rounded-2xl p-5',
        single ? 'sm:min-h-[296px] sm:p-11' : 'sm:min-h-[230px] sm:px-9 sm:py-7')}>
        <img src={single ? '/art/lake-single.webp' : '/art/lake.webp'} alt=""
          className="absolute inset-0 -z-10 size-full object-cover object-right" />
        <div className="max-w-full pr-10 text-body-sm [overflow-wrap:anywhere]">
          {metadata}
        </div>
        <h2 className={cn('mt-3 w-full text-h1 font-manuscript font-semibold sm:w-[54%]', single ? 'sm:mt-6 sm:text-display' : 'sm:text-h1')}>
          <button type="button" onClick={onClick} title={project.name}
            className="block min-h-[44px] min-w-[44px] max-w-full rounded text-left text-balance leading-snug max-sm:break-all [overflow-wrap:anywhere] hover:underline">
            {project.name}
          </button>
        </h2>
        <p className="mt-1 max-w-full text-body-sm [overflow-wrap:anywhere] sm:max-w-[52%]">
          {updatedLabel}
        </p>
        <Button className="mt-6 min-h-[44px] bg-cover-action text-cover-paper hover:bg-cover-action/90 active:bg-cover-action/90"
          aria-label={action} onClick={onContinue ?? onClick}>{action}<ArrowRight aria-hidden /></Button>
        {showCoverMenu && <div className="absolute right-2 top-2 rounded-lg bg-cover-paper/90">{more}</div>}
      </article> : <article className={cn('relative flex min-w-0 gap-x-2 sm:gap-x-4', grid ? 'flex-col' : 'min-h-[80px] items-center py-3 max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto]')}>
        <img alt="" loading="lazy" src={`/art/${grid ? 'wide' : 'book'}-${artwork % 6}.webp`}
          className={cn('shrink-0 object-cover', grid ? 'mb-3 aspect-video w-full rounded-xl' : 'row-span-2 h-[50px] w-10 self-start rounded-md sm:self-center')} />
        <div className={cn('min-w-0 flex-1', !grid && 'max-sm:contents')}>
          <h3 className="col-span-2 min-w-0 text-body font-semibold">
            <button type="button" onClick={onClick} title={project.name}
              className="block w-full rounded text-left leading-relaxed [overflow-wrap:anywhere] after:absolute after:inset-0 hover:text-primary">
              {project.name}
            </button>
          </h3>
          <div className={cn('flex min-w-0 items-center', grid ? 'flex-wrap gap-x-1' : 'sm:mt-1')}>
            <p className="min-w-0 grow text-body-sm text-muted-foreground [overflow-wrap:anywhere]">
              {metadata}{!grid && updatedLabel && <span className="sm:hidden"> · {updatedLabel}</span>}
            </p>
            {grid && <div className="ml-auto flex">{actions}</div>}
          </div>
        </div>
        {!grid && <>
          <span className="hidden shrink-0 text-body-sm text-muted-foreground sm:inline">{updatedLabel}</span>
          <div className="flex justify-end gap-1">{actions}</div>
        </>}
      </article>}

      <ProjectDeleteDialog
        open={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        name={project.name}
        onConfirm={handleDelete}
        isPending={deleteProject.isPending}
      />
    </>
  )
}
