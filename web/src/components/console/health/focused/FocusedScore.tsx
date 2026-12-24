import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { DotSpark } from "@ratel/design-system/dot-matrix";
import Link from "next/link";
import type { ReactNode } from "react";
import { Calculating } from "@/components/console/health/v2/Calculating";
import { CoverageLine } from "@/components/console/health/v2/CoverageLine";
import { ScoreChange, ScoreRing } from "@/components/console/health/v2/HealthScore";
import {
  type LeadCategory,
  scoreCopy,
  scoreLead,
} from "@/components/console/health/v2/health-score-model";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";

/** The column beside the score: a rule on its left, or above it when the columns stack. */
const SIDE =
  "flex min-w-0 flex-col justify-center border-line max-xl:border-t max-xl:pt-5 xl:border-l xl:pl-8";

/**
 * The Health score in one card: the score's lead (below), and beside it what the window's tasks
 * came to. What costs points is below it.
 */
export function FocusedScore({
  children,
  ...lead
}: ScoreLeadProps & {
  /** What the window's tasks came to, beside the score. */
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="Health score"
      data-health-score={lead.score.value}
      className="rounded-lg border border-line bg-raised shadow-card"
    >
      <div
        className={cn(
          "grid gap-x-8 gap-y-5 p-5 sm:p-6",
          children && "xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]",
        )}
      >
        <ScoreLead {...lead} />
        {children ? (
          <section aria-label="Task outcomes" className={SIDE}>
            {children}
          </section>
        ) : null}
      </div>
    </section>
  );
}

interface ScoreLeadProps {
  score: HealthScoreView;
  /** The issue list's categories, in its order: the first fix among their rows is the lead's button. */
  categories?: readonly LeadCategory[];
  /** The issues the list says to fix first (`sessionIssues`): the first one leads when it opens a fix. */
  fixFirst?: readonly string[];
  /** The reading is early: the score is provisional, so no change and no trend. */
  early: boolean;
  progress: EarlyProgress | null;
  /** How many of the window's runs the reading read; low, the lead says so in place of a verdict. */
  coverage?: ReadingCoverage | null;
  now?: Date | undefined;
}

/**
 * The score's lead, without a frame: the ring, what it means, what fixing the top issues would
 * reach and the first fix, and where it is going. The page frames it in its card; a view that has
 * its own card (the MCP `show` block) draws it alone.
 */
export function ScoreLead({
  score,
  categories = [],
  fixFirst = [],
  early,
  progress,
  coverage = null,
  now,
}: ScoreLeadProps) {
  const copy = scoreCopy(score, coverage);
  const { goal, topFix } = scoreLead(copy, categories, fixFirst);
  return (
    <div className="flex min-w-0 flex-col gap-6 sm:flex-row sm:items-center sm:gap-8">
      <ScoreRing
        value={score.value}
        target={null}
        tone={copy.tone}
        band={copy.band}
        calculating={early}
        pixel
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-fg">Health score</h2>
          {early ? <Calculating progress={progress} /> : null}
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-base font-semibold tracking-tight text-balance text-fg sm:text-xl">
            {copy.headline}
          </p>
          <CoverageLine coverage={coverage} {...(now ? { now } : {})} />
          {goal ? (
            <p className="text-ui text-fg-muted" data-health-goal={goal.target}>
              {goal.lead} <span className="font-semibold text-fg tabular-nums">{goal.target}</span>.
            </p>
          ) : null}
        </div>
        {early ? null : (
          <div className="flex flex-wrap items-center gap-3">
            {topFix ? (
              <Link
                href={topFix.href}
                className={buttonVariants({ variant: "primary" })}
                data-health-top-fix=""
              >
                Review the top fix
                <span className="sr-only">: {topFix.title}</span>
              </Link>
            ) : null}
            <ScoreChange change={copy.change} />
            {/* A trend needs a few readings; two would read as a glitch. */}
            {score.trend.length >= 3 ? (
              <DotSpark
                values={score.trend}
                rows={6}
                label={`Health score over the last ${score.trend.length} readings`}
              />
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
