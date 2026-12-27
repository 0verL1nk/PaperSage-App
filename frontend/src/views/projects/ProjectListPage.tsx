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
import { isDesktop } from '@/lib/desktop'

export function ProjectListPage() {
  const navigate = useNavigate()
  const { i18n } = useTranslation()
  const en = i18n?.language?.startsWith('en')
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
  const card = ({ project, artwork }: typeof entries[number], cover: boolean) =>
    <ProjectCard key={project.id} project={project} layout={cover ? 'cover' : grid ? 'grid' : 'row'}
      primary={cover} single={single} artwork={artwork}
      onClick={() => navigate({ to: '/project/$projectId', params: { projectId: project.id } })}
      onContinue={() => navigate({ to: '/project/$projectId/writing', params: { projectId: project.id } })} />
  const create = <Button ref={createButton} onClick={() => setIsCreateDialogOpen(true)}>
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
      {!!(projects.length || selectedGroupId) && <div className="mb-5 flex items-center justify-between gap-2 sm:mb-7">
        <h1 className="text-h1 font-bold">{en ? 'All projects' : '所有项目'}</h1>
        {create}
      </div>}
      {groups.length > 0 ? (
        <SegmentedControl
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
        {featured && <div className="mb-6 mt-4 sm:mb-10">{card(featured, true)}</div>}
        {single ? <ProjectMaterials projectId={featured.project.id} /> :
          <section className="mt-4">
            <div className="mb-2 flex flex-wrap items-center gap-1">
              <h2 className="mr-auto text-h3 font-semibold">{en ? 'Projects' : <>项目<span className="max-sm:sr-only">列表</span></>}
                <span className="ml-2 text-body-sm text-muted-foreground sm:ml-4">{projects.length}</span>
              </h2>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="gap-1 px-2 text-body-sm text-secondary-text">
                    {byName ? (en ? 'Name' : '项目名称') : (en ? 'Last updated' : '最近更新')}<ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setByName(false)}>{en ? 'Last updated' : '最近更新'}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setByName(true)}>{en ? 'Name' : '项目名称'}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <div className="flex rounded-lg border bg-muted p-0.5">
                {[List, LayoutGrid].map((Icon, index) => <Button key={index} variant="ghost" size="icon"
                  className="size-[44px] rounded-md text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm lg:size-8"
                  aria-label={index ? (en ? 'Cover view' : '封面视图') : (en ? 'List view' : '列表视图')}
                  aria-pressed={grid === !!index} onClick={() => setGrid(!!index)}><Icon /></Button>)}
              </div>
            </div>
            <div className={grid ? 'mt-5 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 lg:gap-6' : 'divide-y border-t'}>
              {(byName ? [...entries].sort((a,b) => a.project.name.localeCompare(b.project.name, i18n?.language)) : entries)
                .map(entry => card(entry, false))}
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
