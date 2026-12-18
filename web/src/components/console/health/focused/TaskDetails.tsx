import { StatRow } from "@ratel/design-system/stat-row";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  TaskEconomics,
  TaskEconomicsSkeleton,
} from "@/components/console/health/focused/TaskEconomics";
import { TaskStatusRows } from "@/components/console/health/v2/TaskStrip";
import { plural } from "@/components/console/sentiment/copy";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { type EconomicsStat, economicsStats } from "@/lib/views/health/task-economics/stats";
import { economicsDays, economicsIntentRows } from "@/lib/views/health/task-economics/view";

/**
 * What a business owner optimizes, and only that: how often a task succeeds, what a success costs,
 * and how many there were. The task count stays in the status rows below.
 */
const STAT_ORDER: readonly EconomicsStat["key"][] = ["successRate", "costPerSuccess", "successful"];

/** The three numbers in the panel's order (pure). */
export function panelStats(stats: readonly EconomicsStat[]): EconomicsStat[] {
  return stats
    .filter((stat) => STAT_ORDER.includes(stat.key))
    .sort((a, b) => STAT_ORDER.indexOf(a.key) - STAT_ORDER.indexOf(b.key));
}

/**
 * The top of Task details, over Root cause analysis: the economics numbers, the status rows, the
 * daily charts and the intents. Economics loads in its own Suspense, twice read from one promise,
 * so the rows show at once and the score on the page never waits.
 */
export function TaskDetails({
  projectId,
  card,
  economics,
}: {
  projectId: string;
  card: TaskCompletionCard;
  /** Null when task economics is not read: no numbers, charts or intents. */
  economics: Promise<TaskEconomicsReport | null> | null;
}) {
  return (
    <div className="flex flex-col gap-8" data-task-details="">
      {economics ? (
        <Suspense fallback={<NumbersSkeleton />}>
          <Numbers report={economics} />
        </Suspense>
      ) : null}
      {card.total > 0 ? (
        <div data-task-details-part="statuses">
          <p className="h-7 text-ui text-fg-muted">{`${plural(card.total, "task")} ${windowPhrase(card.windowDays)}`}</p>
          <TaskStatusRows card={card} />
        </div>
      ) : null}
      {economics ? (
        <Suspense fallback={<TaskEconomicsSkeleton />}>
          <Economics projectId={projectId} windowDays={card.windowDays} report={economics} />
        </Suspense>
      ) : null}
    </div>
  );
}

/** A report with no task at all shows nothing. */
async function read(report: Promise<TaskEconomicsReport | null>) {
  const loaded = await report;
  return loaded && loaded.totals.traffic + loaded.totals.unknown > 0 ? loaded : null;
}

async function Numbers({ report }: { report: Promise<TaskEconomicsReport | null> }) {
  const loaded = await read(report);
  if (!loaded) return null;
  return (
    <div data-task-details-part="numbers" data-health-task-economics="">
      <StatRow
        className="lg:grid-cols-3"
        stats={panelStats(economicsStats(loaded)).map((stat) => ({
          label: stat.label,
          value: <span data-economics-stat={stat.key}>{stat.value}</span>,
          ...(stat.delta ? { delta: stat.delta } : {}),
          ...(stat.hint ? { hint: stat.hint } : {}),
        }))}
      />
    </div>
  );
}

function NumbersSkeleton() {
  return (
    <div aria-hidden className="grid grid-cols-3 gap-px" data-health-task-economics="loading">
      {STAT_ORDER.map((key) => (
        <Skeleton key={key} className="h-16" />
      ))}
    </div>
  );
}

async function Economics({
  projectId,
  windowDays,
  report,
}: {
  projectId: string;
  windowDays: TaskCompletionCard["windowDays"];
  report: Promise<TaskEconomicsReport | null>;
}) {
  const loaded = await read(report);
  if (!loaded) return null;
  return (
    <div className="flex flex-col gap-8" data-task-details-part="economics">
      <TaskEconomics
        days={economicsDays(loaded)}
        intents={economicsIntentRows(projectId, loaded, windowDays)}
        capped={loaded.capped}
      />
    </div>
  );
}
