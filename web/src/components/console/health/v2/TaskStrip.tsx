import { cn } from "@ratel/design-system/cn";
import { StatRow } from "@ratel/design-system/stat-row";
import { Skeleton } from "@ratel/design-system/states";
import { ArrowRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import {
  formatHallucinationRate,
  GROUP_COLOR,
  GROUP_SHORT,
} from "@/components/console/hallucinations/copy";
import { percent, plural, STATUS_COLOR } from "@/components/console/sentiment/copy";
import { RootCauseLink } from "@/components/console/sentiment/RootCausesHost";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import { NONE_FOUND, TRUSTWORTHY } from "@/lib/views/health/hallucinations/clean";
import type { HallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { economicsStats } from "@/lib/views/health/task-economics/stats";
import { TASK_FILTER_LABEL, TASK_FILTER_MEANING } from "@/lib/views/traces/sentiment/page-kinds";

const LINK =
  "rounded-sm underline-offset-4 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

const ROW = "flex h-8 items-center gap-2 text-ui";

/**
 * What the window's tasks came to, beside the score: a bar where only what went wrong has a
 * color, the count of each status, and the hallucinations when detection is on. The statuses that
 * need explaining open Root cause analysis, a panel, narrowed to them.
 */
export function TaskStrip({
  card,
  economics = null,
  hallucinations,
  windowDays,
}: {
  /** `sentimentAnalysis`; null when it is off. */
  card: TaskCompletionCard | null;
  /**
   * `sentimentAnalysis`: tasks, success rate, successful tasks and cost per successful task, read
   * on their own so the score never waits for them. Null or a null result shows nothing.
   */
  economics?: Promise<TaskEconomicsReport | null> | null;
  /** `hallucinationDetection`; null when it is off. */
  hallucinations: HallucinationRateCard | null;
  windowDays: TaskCompletionCard["windowDays"];
}) {
  return (
    <div>
      {card && economics ? (
        <Suspense fallback={<EconomicsSkeleton />}>
          <Economics report={economics} />
        </Suspense>
      ) : null}
      {card ? <Tasks card={card} /> : null}
      {hallucinations ? (
        <Hallucinations card={hallucinations} windowDays={windowDays} ruled={card !== null} />
      ) : null}
    </div>
  );
}

/** Two by two: the column beside the score is narrow at every width. */
const ECONOMICS_GRID = "mb-4 shadow-none lg:grid-cols-2";

/** The four numbers above the statuses, each with its change when both windows are big enough. */
async function Economics({ report }: { report: Promise<TaskEconomicsReport | null> }) {
  const loaded = await report;
  if (!loaded || loaded.totals.traffic + loaded.totals.unknown === 0) return null;
  const stats = economicsStats(loaded);
  return (
    <div data-health-task-economics="">
      <StatRow
        className={ECONOMICS_GRID}
        stats={stats.map((stat) => ({
          label: stat.label,
          value: <span data-economics-stat={stat.key}>{stat.value}</span>,
          ...(stat.delta ? { delta: stat.delta } : {}),
          ...(stat.hint ? { hint: stat.hint } : {}),
        }))}
      />
    </div>
  );
}

function EconomicsSkeleton() {
  return (
    <div aria-hidden className="mb-4 grid grid-cols-2 gap-px" data-health-task-economics="loading">
      {["traffic", "successRate", "successful", "costPerSuccess"].map((key) => (
        <Skeleton key={key} className="h-16" />
      ))}
    </div>
  );
}

function Tasks({ card }: { card: TaskCompletionCard }) {
  if (card.total === 0)
    return (
      <p className="text-ui text-fg-muted" data-health-task-completion="none">
        No tasks read {windowPhrase(card.windowDays)}. They show up after the next reading of your
        agent&apos;s runs.
      </p>
    );
  return (
    <div data-health-task-completion="ready">
      <div className="flex h-7 items-center justify-between gap-3 text-ui text-fg-muted">
        <span>{`${plural(card.total, "task")} ${windowPhrase(card.windowDays)}`}</span>
        <RootCauseLink
          href={card.href}
          className={cn(LINK, "inline-flex items-center gap-1")}
          data-task-completion-open=""
        >
          See root causes
          <ArrowRight aria-hidden className="size-3" />
        </RootCauseLink>
      </div>
      <span
        role="img"
        aria-label={`Tasks by status: ${card.statuses.map((status) => `${TASK_FILTER_LABEL[status.filter]} ${percent(status.share)}`).join(", ")}`}
        // In the label's own line, so these rows sit level with the column beside them.
        className="mt-1 mb-2 flex h-1.5 w-full gap-px overflow-hidden rounded-full"
      >
        {card.statuses.map((status) =>
          status.tasks > 0 ? (
            <span
              key={status.filter}
              className={cn("h-full min-w-0.5", swatch(status.filter))}
              style={{ flexGrow: status.tasks, flexBasis: 0 }}
            />
          ) : null,
        )}
      </span>
      <ul aria-label="Tasks by status" className="divide-y divide-line">
        {card.statuses.map((status) => {
          const cells = (
            <>
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-[2px]", swatch(status.filter))}
              />
              <span className="min-w-0 flex-1 truncate">{TASK_FILTER_LABEL[status.filter]}</span>
              <span className="font-medium text-fg tabular-nums">{formatCount(status.tasks)}</span>
              <span className="w-10 text-right text-fg-subtle tabular-nums">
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
                <RootCauseLink href={status.href} className={cn(ROW, LINK, "text-fg-muted")}>
                  {cells}
                </RootCauseLink>
              ) : (
                <div className={cn(ROW, "text-fg-muted")}>{cells}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Normal is silent: a completed task is gray. */
function swatch(filter: TaskCompletionCard["statuses"][number]["filter"]): string {
  return filter === "completed" ? "bg-mark" : STATUS_COLOR[filter].bg;
}

/** Hallucinations in words: the turns with one and their share, then what kind they were. */
function Hallucinations({
  card,
  windowDays,
  ruled,
}: {
  card: HallucinationRateCard;
  windowDays: TaskCompletionCard["windowDays"];
  /** Under the task rows: a rule above it. */
  ruled: boolean;
}) {
  const measured = card.read && card.checked && card.turns > 0;
  const hint = !card.read
    ? "Not read yet"
    : !card.checked
      ? "Checks start when your agent sends error text or replies"
      : card.turns === 0
        ? `No turns ${windowPhrase(windowDays)}`
        : `${formatCount(card.turnsAffected)} of ${plural(card.turns, "turn")} had at least one`;
  // Only what was checked: a group the traces carry nothing for says nothing here.
  const groups = card.groups.filter((group) => group.checked);
  const clean = measured && card.occurrences === 0;
  return (
    <div className={cn(ruled && "border-t border-line")} data-health-hallucination-rate="">
      <Link
        href={card.href}
        className={cn(ROW, LINK, "text-fg-muted")}
        data-health-hallucination-open=""
      >
        <span aria-hidden className="size-2 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Turns with hallucinations</span>
        {measured ? (
          <>
            <span className="font-medium text-fg tabular-nums">
              {formatCount(card.turnsAffected)}
            </span>
            <span className="w-10 text-right text-fg-subtle tabular-nums">
              {formatHallucinationRate(card.rate)}
            </span>
          </>
        ) : (
          <span aria-hidden className="text-fg-faint">
            –
          </span>
        )}
      </Link>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4 text-xs text-fg-subtle">
        {clean ? (
          <span className="inline-flex items-center gap-1.5" data-health-hallucination-clean="">
            <CircleCheck aria-hidden className="size-3.5 text-success" />
            {card.byNameOnly ? NONE_FOUND : TRUSTWORTHY}
          </span>
        ) : (
          <span>{hint}</span>
        )}
        {measured && !clean ? (
          <span
            className="inline-flex flex-wrap gap-x-3 gap-y-0.5"
            data-health-hallucination-groups=""
          >
            {groups.map((group) => (
              <span key={group.group} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn("size-1.5 rounded-[1px]", GROUP_COLOR[group.group])}
                />
                {GROUP_SHORT[group.group]}
                <span className="tabular-nums">{formatCount(group.occurrences)}</span>
              </span>
            ))}
          </span>
        ) : null}
      </p>
    </div>
  );
}
