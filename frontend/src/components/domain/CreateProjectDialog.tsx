import { useState, type RefObject } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useCreateProject } from '@/services/projects-api'
import { scenarioProfile, useScenarios } from '@/services/scenarios-api'
import type { ProjectGroup } from '@/types/projects'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ProjectScenario } from '@/types/projects'

interface CreateProjectDialogProps {
  /** Whether the dialog is open */
  open: boolean
  returnFocus?: RefObject<HTMLButtonElement | null>
  /** Callback when open state changes */
  onOpenChange: (open: boolean) => void
  /** Available groups */
  groups: ProjectGroup[]
}

const NO_GROUP = '__no_group__'
const projectControl = 'min-h-[44px] w-full rounded-lg border-border-strong bg-background px-3 text-base shadow-none focus-visible:border-primary md:text-base dark:bg-background'

export function CreateProjectDialog({ open, onOpenChange, groups, returnFocus }: CreateProjectDialogProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [groupId, setGroupId] = useState<string | null>(null)
  const [scenario, setScenario] = useState<ProjectScenario>('undergraduate_thesis')
  const [error, setError] = useState<string | null>(null)
  const [showSections, setShowSections] = useState(false)

  const scenariosQuery = useScenarios()
  const profile = scenarioProfile(scenariosQuery.data, scenario)
  const createProject = useCreateProject()
  const isPending = createProject.isPending
  const navigate = useNavigate()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return

    setError(null)

    try {
      const project = await createProject.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        group_id: groupId ?? undefined,
        scenario,
      })
      // Reset form
      setName('')
      setDescription('')
      setGroupId(null)
      setScenario('undergraduate_thesis')
      setShowSections(false)
      onOpenChange(false)
      // 建完直接进工作台，省掉回列表再找卡片这一步。
      void navigate({ to: '/project/$projectId/prepare', params: { projectId: project.id } })
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建项目失败')
    }
  }

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) {
      // Reset form when closing
      setName('')
      setDescription('')
      setGroupId(null)
      setScenario('undergraduate_thesis')
      setShowSections(false)
      setError(null)
    }
    onOpenChange(isOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onCloseAutoFocus={event => {
          if (returnFocus?.current?.isConnected) {
            event.preventDefault()
            returnFocus.current.focus()
          }
        }}
        className="sm:[&>[data-slot=dialog-close]]:size-[44px] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[468px]">
        <DialogHeader className="px-5 pt-5 pr-14 pb-3 sm:px-8 sm:pt-8">
          <DialogTitle className="text-xl font-semibold">新建项目</DialogTitle>
          <DialogDescription className="sr-only">新建论文项目</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-col">
          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 py-2 sm:px-8">
            {error && (
              <div role="alert" className="p-3 rounded-lg bg-destructive/10 text-destructive text-body-sm font-medium">
                {error}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="name" className="text-body-sm font-medium text-foreground">
                项目名称
              </Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：基于大模型的科研论文写作辅助系统设计与实现"
                className={projectControl}
                required
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="scenario" className="text-body-sm font-medium text-foreground">论文场景</Label>
              <Select value={scenario} onValueChange={(value) => {
                setScenario(value as ProjectScenario)
              }}>
                <SelectTrigger id="scenario" aria-label="论文场景" className={projectControl}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start" className="w-[var(--radix-select-trigger-width)]">
                  <SelectItem value="undergraduate_thesis">本科毕业论文</SelectItem>
                  <SelectItem value="intro_paper">入门级学术小论文</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-0 space-y-2">
              {scenariosQuery.isLoading && <p role="status">正在读取章节结构…</p>}
              {profile ? (
                <div className="min-w-0">
                  <button
                    type="button"
                    aria-expanded={showSections}
                    onClick={() => setShowSections((open) => !open)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-2 text-body-sm font-medium text-foreground"
                  >
                    {showSections ? '收起章节结构' : '查看章节结构'}
                    <ChevronDown className={cn('size-3.5 transition-transform', showSections && 'rotate-180')} />
                  </button>
                  {showSections ? (
                    <div className="pb-2">
                      <p className="mb-3 text-body-sm text-muted-foreground">{profile?.summary}</p>
                      <ol className="space-y-2 text-body-sm text-muted-foreground">
                        {profile.sections.map((section) => (
                          <li key={section.id} className="flex flex-wrap gap-x-2">
                            <span className="text-foreground">{section.title}</span>
                            <span className="text-caption [overflow-wrap:anywhere]">{section.filePath}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {scenariosQuery.isError ? (
                <p className="text-body-sm text-muted-foreground">
                  暂时无法预览，将使用默认章节。
                  <Button type="button" variant="link" className="min-h-[44px]" onClick={() => void scenariosQuery.refetch()}>重试</Button>
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor="description" className="text-body-sm font-medium text-foreground">
                描述 <span className="text-muted-foreground font-normal">（可选）</span>
              </Label>
              <Textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="例如：研究大模型如何辅助本科论文的选题与论证"
                className="min-h-16 resize-y text-base focus-visible:ring-2 focus-visible:ring-ring/25"
              />
            </div>

            {groups.length > 0 && (
              <div className="space-y-2">
                <Label htmlFor="group" className="text-body-sm font-medium text-foreground">
                  分组
                </Label>
                <Select value={groupId ?? NO_GROUP} onValueChange={(value) => setGroupId(value === NO_GROUP ? null : value)}>
                  <SelectTrigger id="group" aria-label="分组" className={projectControl}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start" className="w-[var(--radix-select-trigger-width)]">
                    <SelectItem value={NO_GROUP}>无分组</SelectItem>
                    {groups.map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

          </div>
          <DialogFooter className="mx-0 mb-0 flex-none flex-row justify-end gap-2 border-0 bg-popover p-5 pt-3 sm:p-6 sm:pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={isPending}
              className="min-h-[44px] text-base"
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={isPending || !name.trim()}
              aria-busy={isPending}
              className="min-h-[44px] min-w-[8rem] text-base px-6"
            >
              {isPending ? '创建中...' : '创建项目'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
