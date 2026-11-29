import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { StatusBadge } from '@/components/shared'
import type { ReviewFinding } from '@/types/research'
import {
  REVIEW_BASIS_LABEL,
  REVIEW_CLAIM_LABEL,
  REVIEW_DIMENSION_LABEL,
  REVIEW_SEVERITY_LABEL,
  REVIEW_SEVERITY_TONE,
  displayBasisRef,
  humanizeReviewText,
  reviewLocation,
} from '../cross-chapter-review'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5 border-t border-border/60 px-4 py-3 first:border-t-0">
      <h3 className="text-caption font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

/** 检查依据抽屉：逐字原文 + 对照依据 + 修改建议，不做自动改写。 */
export function ProvenanceSheet({
  finding,
  open,
  onOpenChange,
  projectId,
  titles,
}: {
  finding: ReviewFinding | null
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  titles: Map<string, string>
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-lg">
        {finding ? (
          <>
            <SheetHeader className="px-4 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={REVIEW_SEVERITY_TONE[finding.severity]}>
                  {REVIEW_SEVERITY_LABEL[finding.severity]}
                </StatusBadge>
                <StatusBadge tone="neutral">{REVIEW_DIMENSION_LABEL[finding.dimension] ?? finding.dimension}</StatusBadge>
                {finding.claimStatus ? (
                  <StatusBadge tone="info">{REVIEW_CLAIM_LABEL[finding.claimStatus]}</StatusBadge>
                ) : null}
              </div>
              <SheetTitle className="mt-2 text-body-sm leading-6">
                {humanizeReviewText(finding.problem, titles)}
              </SheetTitle>
              <SheetDescription>{reviewLocation(finding, titles)}</SheetDescription>
            </SheetHeader>

            {finding.quote ? (
              <Section title="原文">
                <blockquote className="whitespace-pre-wrap rounded-md border-l-2 border-primary/40 bg-muted/30 px-3 py-2 text-body-sm leading-6">
                  {finding.quote}
                </blockquote>
              </Section>
            ) : null}

            <Section title="检查依据">
              {finding.basis.length === 0 ? (
                <p className="text-body-sm text-muted-foreground">这一条没有附上可核对的依据，请结合原文自行判断。</p>
              ) : (
                <ul className="space-y-2">
                  {finding.basis.map((basis, index) => (
                    <li key={`${finding.id}-basis-${index}`} className="rounded-md bg-muted/30 px-3 py-2">
                      <p className="text-caption font-medium">
                        {REVIEW_BASIS_LABEL[basis.kind] ?? basis.kind}
                        <span className="font-normal text-muted-foreground">
                          {' · '}{displayBasisRef(basis, titles)}
                          {basis.lineStart
                            ? `（第 ${basis.lineStart}${basis.lineEnd && basis.lineEnd !== basis.lineStart ? `–${basis.lineEnd}` : ''} 行）`
                            : ''}
                        </span>
                      </p>
                      {basis.quote ? (
                        <p className="mt-1 whitespace-pre-wrap text-body-sm leading-6 text-muted-foreground">{basis.quote}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="修改建议">
              <p className="text-body-sm leading-6">{humanizeReviewText(finding.nextStep, titles)}</p>
            </Section>

            <div className="px-4 pb-5 pt-1">
              {finding.filePath ? (
                <Button asChild className="min-h-[44px] w-full">
                  <Link
                    to="/project/$projectId/writing"
                    params={{ projectId }}
                    search={{ file: finding.filePath, line: finding.lineStart }}
                  >
                    打开写作页定位到第 {finding.lineStart ?? 1} 行
                    <ArrowRight className="ml-2 size-4" />
                  </Link>
                </Button>
              ) : (
                <p className="text-caption text-muted-foreground">这一条没有定位到具体文件，请按原文自行搜索。</p>
              )}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
