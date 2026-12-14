import { cn } from "@ratel/design-system/cn";
import { DotSpark } from "@ratel/design-system/dot-matrix";
import type { ReactNode } from "react";
import { Calculating } from "@/components/console/health/v2/Calculating";
import { CoverageLine } from "@/components/console/health/v2/CoverageLine";
import { ScoreChange, ScoreRing } from "@/components/console/health/v2/HealthScore";
import { scoreCopy } from "@/components/console/health/v2/health-score-model";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";

/** The column beside the score: a rule on its left, or above it when the columns stack. */
const SIDE =
  "flex min-w-0 flex-col justify-center border-line max-xl:border-t max-xl:pt-5 xl:border-l xl:pl-8";

/**
 * The Health score in one card: the ring, what it means and where it is going, and beside it
 * what the window's tasks came to. What costs points is below it.
 */
export function FocusedScore({
  score,
  early,
  progress,
  coverage = null,
  now,
  children,
}: {
  score: HealthScoreView;
  /** The reading is early: the score is provisional, so no change and no trend. */
  early: boolean;
  progress: EarlyProgress | null;
  /** How many of the window's runs the reading read; low, the card says so in place of a verdict. */
  coverage?: ReadingCoverage | null;
  now?: Date | undefined;
  /** What the window's tasks came to, beside the score. */
  children?: ReactNode;
}) {
  const copy = scoreCopy(score, coverage);
  return (
    <section
      aria-label="Health score"
      data-health-score={score.value}
      className="rounded-lg border border-line bg-raised shadow-card"
    >
      <div
        className={cn(
          "grid gap-x-8 gap-y-5 p-5 sm:p-6",
          children && "xl:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]",
        )}
      >
        <div className="flex min-w-0 flex-col gap-6 sm:flex-row sm:items-center sm:gap-8">
          <ScoreRing
            value={score.value}
            target={null}
            tone={copy.tone}
            band={copy.band}
            calculating={early}
          />
          <div className="flex min-w-0 flex-1 flex-col items-start gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">Health score</h2>
              {early ? <Calculating progress={progress} /> : null}
            </div>
            <div className="flex flex-col gap-1">
              <p className="text-xl font-semibold tracking-tight text-balance text-fg">
                {copy.headline}
              </p>
              <CoverageLine coverage={coverage} {...(now ? { now } : {})} />
            </div>
            {early ? null : (
              <div className="flex flex-wrap items-center gap-3">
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
        {children ? <div className={SIDE}>{children}</div> : null}
      </div>
    </section>
  );
}
