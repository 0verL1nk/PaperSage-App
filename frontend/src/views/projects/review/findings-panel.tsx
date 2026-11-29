import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'

import { EmptyState, SectionCard, StatusBadge } from '@/components/shared'
import type { StatusTone } from '@/components/shared'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type {
  ChapterReviewPayload,
  ResearchArtifact,
  ReviewDimensionStatus,
  ReviewFinding,
  ReviewSeverity,
} from '@/types/research'
import {
  REVIEW_CLAIM_LABEL,
  REVIEW_DIMENSION_LABEL,
  REVIEW_SEVERITY_LABEL,
  REVIEW_SEVERITY_TONE,
  REVIEW_STATUS_LABEL,
  compareReviewReports,
  formatReviewTime,
  humanizeReviewText,
  planSectionTitles,
  reviewCoverage,
  reviewLocation,
} from '../cross-chapter-review'

const ALL = 'all'
const SEVERITY_RANK: Record<ReviewSeverity, number> = { high: 0, medium: 1, low: 2 }
const STATUS_TONE: Record<ReviewDimensionStatus, StatusTone> = {
  checked: 'success',
  findings: 'warning',
  insufficient: 'warning',
  not_checked: 'neutral',
  failed: 'danger',
}

function Filter({ label, value, onChange, options }: {
  label: string
  value: string
  onChange: (next: string) => void
  options: Array<{ value: string; label: string }>
}) {
  return (
    <label className="flex items-center gap-1.5 text-caption text-muted-foreground">
      {label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-9 w-[132px]" size="sm" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}

function FindingRow({ finding, titles, chapter, projectId, onOpen }: {
  finding: ReviewFinding
  titles: Map<string, string>
  chapter: string
  projectId: string
  onOpen: () => void
}) {
  return (
    <li className="flex items-stretch gap-1 border-b border-border/60 last:border-b-0">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-2 px-1 py-3 text-left sm:gap-3 hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
      >
        <StatusBadge tone={REVIEW_SEVERITY_TONE[finding.severity]} className="mt-0.5 shrink-0">
          {REVIEW_SEVERITY_LABEL[finding.severity]}
        </StatusBadge>
        <span className="min-w-0 flex-1">
          <span className="block text-body-sm font-medium leading-6">
            {humanizeReviewText(finding.problem, titles)}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
            <span>{REVIEW_DIMENSION_LABEL[finding.dimension] ?? finding.dimension}</span>
            <span>·</span>
            <span className="truncate">{chapter || reviewLocation(finding, titles)}</span>
            {finding.claimStatus ? (
              <StatusBadge tone="info">{REVIEW_CLAIM_LABEL[finding.claimStatus]}</StatusBadge>
            ) : null}
          </span>
        </span>
        <ChevronRight className="mt-1 hidden size-4 shrink-0 text-muted-foreground sm:block" />
      </button>
      {finding.filePath ? (
        <Link
          to="/project/$projectId/writing"
          params={{ projectId }}
          search={{ file: finding.filePath, line: finding.lineStart }}
          className="my-2 inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-md px-1.5 text-caption font-medium text-primary hover:bg-muted/40 sm:px-2"
        >
          第 {finding.lineStart ?? 1} 行
        </Link>
      ) : null}
    </li>
  )
}

/**
 * 检查意见：按章节/检查项/优先级筛选，点开看依据与修改建议。
 * 这里只呈现模型结论；规则自检在左侧单独成卡，两者不混。
 */
export function FindingsPanel({
  reports,
  selectedReportId,
  onSelectReport,
  payload,
  previous,
  unitTitleByFile,
  projectId,
  onOpenFinding,
}: {
  reports: ResearchArtifact[]
  selectedReportId: string | null
  onSelectReport: (id: string) => void
  payload: ChapterReviewPayload | null
  previous: ChapterReviewPayload | null
  unitTitleByFile: Map<string, string>
  projectId: string
  onOpenFinding: (finding: ReviewFinding) => void
}) {
  const [view, setView] = useState<'findings' | 'dimensions' | 'changes'>('findings')
  const [chapter, setChapter] = useState(ALL)
  const [dimension, setDimension] = useState(ALL)
  const [severity, setSeverity] = useState(ALL)

  const titles = useMemo(() => (payload ? planSectionTitles(payload) : new Map<string, string>()), [payload])
  const findings = useMemo(() => payload?.findings ?? [], [payload])

  const chapters = useMemo(() => {
    const seen = new Map<string, string>()
    for (const finding of findings) {
      const title = (finding.filePath && unitTitleByFile.get(finding.filePath)) || finding.sectionTitle || ''
      if (title) seen.set(title, title)
    }
    return [...seen.keys()]
  }, [findings, unitTitleByFile])

  const filtered = useMemo(() => {
    return findings
      .filter((finding) => {
        if (severity !== ALL && finding.severity !== severity) return false
        if (dimension !== ALL && finding.dimension !== dimension) return false
        if (chapter !== ALL) {
          const title = (finding.filePath && unitTitleByFile.get(finding.filePath)) || finding.sectionTitle || ''
          if (title !== chapter) return false
        }
        return true
      })
      .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
        || (a.filePath ?? '').localeCompare(b.filePath ?? '')
        || (a.lineStart ?? 0) - (b.lineStart ?? 0))
  }, [findings, severity, dimension, chapter, unitTitleByFile])

  const comparison = useMemo(
    () => (payload && previous ? compareReviewReports(previous, payload) : null),
    [payload, previous],
  )
  const coverage = payload ? reviewCoverage(payload) : null

  const actions = reports.length > 1 ? (
    <Select value={selectedReportId ?? reports[0]?.id ?? ''} onValueChange={onSelectReport}>
      <SelectTrigger className="h-9 w-[180px]" size="sm" aria-label="查看历史检查">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {reports.map((report, index) => (
          <SelectItem key={report.id} value={report.id}>
            {formatReviewTime(report.updatedAt)}{index === 0 ? '（最新）' : ''}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null

  return (
    <SectionCard
      title="检查意见"
      description={payload ? `${formatReviewTime(reports.find((r) => r.id === selectedReportId)?.updatedAt ?? reports[0]?.updatedAt)} 的检查。点开一条可以看原文依据和修改建议。` : '还没有检查结果。'}
      actions={actions}
      contentClassName="space-y-3"
    >
      {!payload ? (
        <EmptyState
          title="还没有检查结果"
          description="在左边勾选章节和检查项，点「开始检查」。跑完的结果会留在这里，方便对照。"
          compact
        />
      ) : (
        <>
          <Tabs value={view} onValueChange={(value) => setView(value as typeof view)}>
            <TabsList variant="line" className="h-auto max-w-full flex-wrap justify-start">
              <TabsTrigger value="findings">问题清单（{findings.length}）</TabsTrigger>
              <TabsTrigger value="dimensions">检查项（{payload.dimensions.length}）</TabsTrigger>
              <TabsTrigger value="changes" disabled={!comparison}>与上次对比</TabsTrigger>
            </TabsList>
          </Tabs>

          {coverage && !coverage.complete ? (
            <p role="status" className="rounded-md bg-warning/10 px-3 py-2 text-caption text-warning">
              有 {coverage.reasons.length} 项没能完成检查，未覆盖不等于没问题。原因见「检查项」。
            </p>
          ) : null}

          {view === 'findings' ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Filter
                  label="章节"
                  value={chapter}
                  onChange={setChapter}
                  options={[{ value: ALL, label: '全部章节' }, ...chapters.map((title) => ({ value: title, label: title }))]}
                />
                <Filter
                  label="检查项"
                  value={dimension}
                  onChange={setDimension}
                  options={[
                    { value: ALL, label: '全部检查项' },
                    ...payload.dimensions.map((item) => ({
                      value: item.key,
                      label: REVIEW_DIMENSION_LABEL[item.key] ?? item.key,
                    })),
                  ]}
                />
                <Filter
                  label="优先级"
                  value={severity}
                  onChange={setSeverity}
                  options={[
                    { value: ALL, label: '全部优先级' },
                    { value: 'high', label: '阻断' },
                    { value: 'medium', label: '严重' },
                    { value: 'low', label: '建议' },
                  ]}
                />
              </div>

              {filtered.length === 0 ? (
                <EmptyState
                  title={findings.length === 0 ? '这次没发现需要处理的问题' : '当前筛选下没有问题'}
                  description={findings.length === 0
                    ? `所选范围与检查项已经跑完。这不构成通过或录用判定，交稿前仍建议自己通读一遍。`
                    : '换个筛选条件看看。'}
                  compact
                />
              ) : (
                <ul className="rounded-lg border border-border/60 px-3">
                  {filtered.map((finding) => (
                    <FindingRow
                      key={finding.id}
                      finding={finding}
                      titles={titles}
                      chapter={(finding.filePath && unitTitleByFile.get(finding.filePath)) || finding.sectionTitle || ''}
                      projectId={projectId}
                      onOpen={() => onOpenFinding(finding)}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : null}

          {view === 'dimensions' ? (
            <ul className="grid gap-2 sm:grid-cols-2">
              {payload.dimensions.map((item) => (
                <li key={item.key} className="rounded-lg border border-border/60 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body-sm font-medium">{REVIEW_DIMENSION_LABEL[item.key] ?? item.key}</span>
                    <StatusBadge tone={STATUS_TONE[item.status]}>{REVIEW_STATUS_LABEL[item.status]}</StatusBadge>
                  </div>
                  {item.note ? (
                    <p className="mt-1 text-caption leading-5 text-muted-foreground">{humanizeReviewText(item.note, titles)}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          {view === 'changes' && comparison ? (
            <div className="space-y-3 text-body-sm">
              <p className="text-caption text-muted-foreground">
                和上一次检查相比：新增 {comparison.added.length} 条，已消除 {comparison.resolved.length} 条，仍存在 {comparison.persisting.length} 条。
              </p>
              {[
                { title: '新增', items: comparison.added },
                { title: '仍存在', items: comparison.persisting },
                { title: '已消除', items: comparison.resolved },
              ].filter((group) => group.items.length > 0).map((group) => (
                <div key={group.title}>
                  <p className="text-caption font-medium text-muted-foreground">{group.title}（{group.items.length}）</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {group.items.slice(0, 10).map((finding) => (
                      <li key={finding.id}>{humanizeReviewText(finding.problem, titles)}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </SectionCard>
  )
}
