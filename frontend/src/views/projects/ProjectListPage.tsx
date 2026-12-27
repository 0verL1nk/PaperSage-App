import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { LayoutGrid, List, Plus, ChevronDown } from 'lucide-react'
import { Events } from '@wailsio/runtime'

import { useTranslation } from 'react-i18next'
import { ProjectMaterials } from '@/components/domain/ProjectMaterials'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ProjectCard } from '@/components/domain/ProjectCard'
import { CreateProjectDialog } from '@/components/domain/CreateProjectDialog'
import { Button } from '@/components/ui/button'
import {
  ErrorState,
  LoadingState,
  PageContainer,
  SegmentedControl,
} from '@/components/shared'
import { friendlyErrorMessage } from '@/services/errors'
import { useProjects, useGroups } from '@/services/projects-api'
import { useSessionStore } from '@/store/session-store'
import { useIsMobile } from '@/hooks/use-compact-layout'
import { PageHeading } from '../PageHeading'
import { isDesktop } from '@/lib/desktop'

export function ProjectListPage() {
  const navigate = useNavigate()
  const { i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
  const mobile = useIsMobile()
  const [grid, setGrid] = useState(false)
  const [byName, setByName] = useState(false)
  const guest = useSessionStore(state => state.isGuest)
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false)

  const { data: projects = [], isLoading, error, refetch } = useProjects(selectedGroupId ?? undefined)
  const { data: groups = [] } = useGroups()

  useEffect(() => {
    const open = () => {
      sessionStorage.removeItem('papersage:open-create-project')
      setIsCreateDialogOpen(true)
    }
    if (sessionStorage.getItem('papersage:open-create-project')) open()
    if (!isDesktop()) return
    return Events.On('menu:new-project', open)
  }, [])

  // 项目更新时间只用于排列项目，不能代表上一次编辑的稿件或位置。
  const entries = [...projects]
    .sort((a, b) => (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0))
    .map((project, artwork) => ({ project, artwork }))
  const single = entries.length === 1
  const featured = entries[0]
  const ordered = byName
    ? [...entries].sort((a, b) => a.project.name.localeCompare(b.project.name, i18n?.language))
    : entries
  const card = ({ project, artwork }: typeof entries[number], cover: boolean) =>
    <ProjectCard key={project.id} project={project} layout={cover ? 'cover' : grid ? 'grid' : 'row'}
      primary={cover} single={single} showCoverMenu={single || mobile} artwork={artwork}
      onClick={() => navigate({ to: '/project/$projectId', params: { projectId: project.id } })}
      onContinue={() => navigate({ to: '/project/$projectId/writing', params: { projectId: project.id } })} />
  const create = <Button ref={createButton} className="min-h-[44px]" onClick={() => setIsCreateDialogOpen(true)}>
    <Plus aria-hidden />{en ? 'New project' : projects.length || selectedGroupId ? '新建项目' : '创建第一个项目'}
  </Button>

  if (isLoading) {
    return (
      <PageContainer size="wide" className="max-w-4xl">
        <LoadingState title="正在加载项目" rows={4} />
      </PageContainer>
    )
  }

  if (error) {
    return (
      <PageContainer size="wide" className="max-w-4xl">
        <ErrorState
          className="[&_button]:min-h-[44px]"
          title="项目加载失败"
          description={friendlyErrorMessage(error)}
          onRetry={() => void refetch()}
        />
      </PageContainer>
    )
  }

  return (
    <div className="project-page">
      {!projects.length && !selectedGroupId && <h1 className="sr-only">{en ? 'All projects' : '所有项目'}</h1>}
      {!!(projects.length || selectedGroupId) && <div className="mb-4 sm:mb-6">
        <PageHeading title={en ? 'All projects' : '所有项目'} actions={create} />
      </div>}
      {groups.length > 0 ? (
        <SegmentedControl
          className="[&>button]:min-h-[44px] [&>button]:min-w-[44px]"
          ariaLabel="按分组筛选项目"
          value={selectedGroupId ?? 'all'}
          onValueChange={(value) => setSelectedGroupId(value === 'all' ? null : value)}
          items={[
            { value: 'all', label: '全部' },
            ...groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
        />
      ) : null}

      {!projects.length ? (
        <section className="flex min-h-[63dvh] flex-col items-center justify-center gap-4 text-center">
          <div aria-hidden className="relative isolate mb-4 h-[106px] w-[84px]">
            <div className="absolute inset-0 -rotate-12 rounded-md border border-border-strong" />
            <div className="absolute inset-0 rotate-12 rounded-md border border-border-strong" />
            <img src="/art/book-0.webp" className="relative size-full rounded-md shadow-sm" alt="" />
          </div>
          <h2 className="text-h2 font-bold">{selectedGroupId ? '此分组暂无项目' : en ? 'Create your first project' : '新建第一个项目'}</h2>
          <p className="text-body-sm text-secondary-text">
            <span className="sr-only">{en ? 'No projects' : '暂无项目'}</span>
            {selectedGroupId ? '切回全部项目，或从新项目开始。' : guest
              ? en ? 'Your manuscripts and files are saved on this device.' : '创建项目后，稿件和资料会保存在本机。'
              : en ? 'Start with a title and add your notes later.' : '从一个题目开始，随时补充想法和资料。'}
          </p>
          {!selectedGroupId && create}
        </section>
      ) : <>
        {featured && (single || !mobile) && <div className="mb-6 mt-4">{card(featured, true)}</div>}
        {single ? <ProjectMaterials projectId={featured.project.id} /> :
          <section className="mt-4" aria-label={en ? 'Project list' : '项目列表'}>
            <div className="mb-3 flex flex-wrap items-center gap-1">
              <span className="mr-auto text-body-sm font-medium text-secondary-text">
                {en ? `${projects.length} projects` : `共 ${projects.length} 项`}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="min-h-[44px] gap-1 px-2 text-body-sm text-secondary-text">
                    {byName ? (en ? 'Name' : '项目名称') : (en ? 'Last updated' : '最近更新')}<ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="min-h-[44px]" onSelect={() => setByName(false)}>{en ? 'Last updated' : '最近更新'}</DropdownMenuItem>
                  <DropdownMenuItem className="min-h-[44px]" onSelect={() => setByName(true)}>{en ? 'Name' : '项目名称'}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <div className="flex rounded-lg border bg-muted p-0.5">
                {[List, LayoutGrid].map((Icon, index) => <Button key={index} variant="ghost" size="icon"
                  className="size-[44px] rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                  aria-label={index ? (en ? 'Cover view' : '封面视图') : (en ? 'List view' : '列表视图')}
                  aria-pressed={grid === !!index} onClick={() => setGrid(!!index)}><Icon /></Button>)}
              </div>
            </div>
            {/* 窄屏封面就是该项目在排序中的一项，保留列表和网格的全部操作。 */}
            <div className={grid ? 'grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 lg:gap-6' : 'divide-y'}>
              {ordered.map(entry => card(entry, mobile && entry === featured))}
            </div>
          </section>}
      </>}

      <CreateProjectDialog
        open={isCreateDialogOpen}
        returnFocus={createButton}
        onOpenChange={setIsCreateDialogOpen}
        groups={groups}
      />
    </div>
  )
}
