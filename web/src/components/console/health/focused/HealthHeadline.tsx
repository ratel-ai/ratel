import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { formatHallucinationRate } from "@/components/console/hallucinations/copy";
import { Calculating } from "@/components/console/health/v2/Calculating";
import { CoverageLine } from "@/components/console/health/v2/CoverageLine";
import { ScoreChange, ScoreRing } from "@/components/console/health/v2/HealthScore";
import { scoreCopy } from "@/components/console/health/v2/health-score-model";
import { percent, plural, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { RootCauseLink } from "@/components/console/sentiment/RootCausesHost";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import type { HealthScoreView } from "@/lib/readings/trace-signals/health-score";
import type { EarlyProgress } from "@/lib/readings/trace-signals/signals/early-reading";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import type { HallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import { TASK_FILTER_LABEL, TASK_FILTER_MEANING } from "@/lib/views/traces/sentiment/page-kinds";

/**
 * Gian's top of Agent health, as one panel. The score ring, a headline that
 * names what is open (`scoreHeadline`), where the top fixes take the score, and one primary
 * action, "Review the top fix"; on the right the `TaskStrip`, what this window's tasks came to.
 * A high score does not hide the open problems.
 */
export function HealthHeadline({
  score,
  early,
  progress,
  topFixHref,
  tasks = null,
  hallucinations = null,
  coverage = null,
  now,
}: {
  score: HealthScoreView;
  early: boolean;
  progress: EarlyProgress | null;
  /** The fix of the issue worth the most points (`topFix`); null hides the button. */
  topFixHref: string | null;
  tasks?: TaskCompletionCard | null;
  hallucinations?: HallucinationRateCard | null;
  /** How many of the window's runs the reading read; low, the headline says so in place of a verdict. */
  coverage?: ReadingCoverage | null;
  now?: Date | undefined;
}) {
  const copy = scoreCopy(score, coverage);
  const strip = tasks !== null || hallucinations !== null;
  return (
    <section
      aria-label="Health score"
      data-health-score={score.value}
      data-health-headline=""
      className="flex flex-col gap-6 rounded-lg border border-line bg-raised p-5 lg:flex-row lg:items-center lg:gap-0 lg:p-6"
    >
      <div className="flex min-w-0 flex-1 flex-col items-center gap-5 sm:flex-row sm:gap-8">
        <ScoreRing
          value={score.value}
          target={copy.target}
          tone={copy.tone}
          band={copy.band}
          calculating={early}
        />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
          {early ? <Calculating progress={progress} /> : null}
          <h2 className="text-xl font-semibold tracking-tight text-fg" data-score-headline="">
            {copy.headline}
          </h2>
          <CoverageLine coverage={coverage} {...(now ? { now } : {})} />
          <p className="text-ui text-fg-muted tabular-nums">{copy.goal}</p>
          {early || copy.change === null ? null : <ScoreChange change={copy.change} />}
          {topFixHref ? (
            <Link
              href={topFixHref}
              className={cn(buttonVariants({ variant: "primary" }), "mt-2")}
              data-top-fix=""
            >
              Review the top fix
            </Link>
          ) : null}
        </div>
      </div>
      {strip ? (
        <div className="flex min-w-0 flex-col border-line max-lg:border-t max-lg:pt-5 lg:w-[26rem] lg:border-l lg:pl-8">
          <TaskStrip tasks={tasks} hallucinations={hallucinations} />
        </div>
      ) : null}
    </section>
  );
}

/** A status's square: only the exceptions take color, completed stays grey. */
const STRIP_COLOR = {
  ...STATUS_COLOR,
  completed: { ...STATUS_COLOR.completed, bg: "bg-fg-subtle" },
} as const;

const ROW = "grid grid-cols-[1fr_3.5rem_3.5rem] items-center gap-3 py-1.5 text-ui";

/**
 * Gian's `TaskStrip`, in place of `TaskCompletionRow`: the window's tasks as one bar by status,
 * then each status with its count and share, then the turns with hallucinations. A status with
 * a list opens Root cause analysis narrowed to it.
 */
export function TaskStrip({
  tasks,
  hallucinations,
}: {
  tasks: TaskCompletionCard | null;
  hallucinations: HallucinationRateCard | null;
}) {
  return (
    <div className="flex flex-col gap-2" data-task-strip="">
      {tasks ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-ui text-fg-muted">
              {`${plural(tasks.total, "task")} ${windowPhrase(tasks.windowDays)}`}
            </span>
            <RootCauseLink
              href={tasks.href}
              className="inline-flex items-center gap-1 rounded-md text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              data-task-completion-open=""
            >
              See root causes
              <ArrowRight aria-hidden className="size-3.5" />
            </RootCauseLink>
          </div>
          {tasks.total === 0 ? (
            <p className="text-ui text-fg-subtle">
              No tasks read yet. They show up after the next reading of your agent&apos;s runs.
            </p>
          ) : (
            <>
              <span
                role="img"
                aria-label={tasks.statuses
                  .map((status) => `${TASK_FILTER_LABEL[status.filter]} ${percent(status.share)}`)
                  .join(", ")}
                className="flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full bg-hover"
              >
                {tasks.statuses
                  .filter((status) => status.tasks > 0)
                  .map((status) => (
                    <span
                      key={status.filter}
                      aria-hidden
                      className={cn("h-full min-w-[3px]", STRIP_COLOR[status.filter].bg)}
                      style={{ flexGrow: status.tasks, flexBasis: 0 }}
                    />
                  ))}
              </span>
              <ul className="flex flex-col divide-y divide-line" aria-label="Tasks by status">
                {tasks.statuses.map((status) => {
                  const cells = (
                    <>
                      <span className="flex min-w-0 items-center gap-2 text-fg">
                        <span
                          aria-hidden
                          className={cn(
                            "size-2.5 shrink-0 rounded-[2px]",
                            STRIP_COLOR[status.filter].bg,
                          )}
                        />
                        <span className="truncate">{TASK_FILTER_LABEL[status.filter]}</span>
                      </span>
                      <span className="text-right font-medium text-fg tabular-nums">
                        {formatCount(status.tasks)}
                      </span>
                      <span className="text-right text-fg-muted tabular-nums">
                        {percent(status.share)}
                      </span>
                    </>
                  );
                  return (
                    <li
                      key={status.filter}
                      title={TASK_FILTER_MEANING[status.filter]}
                      data-task-status={status.filter}
                    >
                      {status.href ? (
                        <RootCauseLink
                          href={status.href}
                          className={cn(
                            ROW,
                            "rounded-sm outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
                          )}
                        >
                          {cells}
                        </RootCauseLink>
                      ) : (
                        <div className={ROW}>{cells}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      ) : null}
      {hallucinations ? <HallucinationLine card={hallucinations} /> : null}
    </div>
  );
}

/** The turns with hallucinations, as the strip's last row, linking to the Hallucinations page. */
function HallucinationLine({ card }: { card: HallucinationRateCard }) {
  const checked = card.read && card.checked;
  return (
    <Link
      href={card.href}
      className="flex flex-col gap-0.5 rounded-sm border-t border-line pt-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
      data-health-hallucination-rate=""
    >
      <span className={ROW}>
        <span className="pl-4.5 text-fg">Turns with hallucinations</span>
        <span className="text-right font-medium text-fg tabular-nums">
          {checked ? formatCount(card.turnsAffected) : "–"}
        </span>
        <span className="text-right text-fg-muted tabular-nums">
          {checked ? formatHallucinationRate(card.rate) : ""}
        </span>
      </span>
      <span className="pl-4.5 text-xs text-fg-subtle tabular-nums">
        {!card.read
          ? "Not read yet"
          : !card.checked
            ? "Checks start when your agent sends error text or replies"
            : `${formatCount(card.turnsAffected)} of ${plural(card.turns, "turn")} had at least one`}
      </span>
    </Link>
  );
}
