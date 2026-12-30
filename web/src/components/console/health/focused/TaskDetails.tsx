import { StatRow } from "@ratel/design-system/stat-row";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  TaskEconomics,
  TaskEconomicsSkeleton,
} from "@/components/console/health/focused/TaskEconomics";
import { type StatusRowAverages, TaskStatusRows } from "@/components/console/health/v2/TaskStrip";
import { plural } from "@/components/console/sentiment/copy";
import { fmtCount } from "@/lib/platform/format";
import { windowPhrase } from "@/lib/readings/trace-signals/view";
import type { TaskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import {
  averageDailyTasks,
  type TaskEconomicsReport,
} from "@/lib/views/health/task-economics/model";
import { type EconomicsStat, economicsStats } from "@/lib/views/health/task-economics/stats";
import { economicsDays, economicsIntentRows } from "@/lib/views/health/task-economics/view";
import { formatUsd } from "@/lib/views/health/tiles";
import { NO_VALUE } from "@/lib/views/home/overview-model";
import type { TaskFilter } from "@/lib/views/traces/sentiment/page-paths";

/** How many numbers the panel shows, for the skeleton. */
const PANEL_STATS = 4;

/**
 * What a business owner reads first: how often a task succeeds, how many tasks there are, in total
 * and a day, and what a success costs (pure). The rate and the cost are the Overview's.
 */
export function panelStats(
  report: Pick<TaskEconomicsReport, "totals" | "change" | "days" | "windowDays">,
): Array<{ key: string; label: string; value: string }> {
  const shared = new Map(economicsStats(report).map((stat) => [stat.key, stat]));
  const daily = averageDailyTasks(report);
  const pick = (key: EconomicsStat["key"]) => {
    const stat = shared.get(key);
    return stat ? [{ key, label: stat.label, value: stat.value }] : [];
  };
  return [
    ...pick("successRate"),
    { key: "total", label: "Total tasks", value: fmtCount(report.totals.traffic) },
    {
      key: "daily",
      label: "Avg daily tasks",
      // Under 10 a day, the decimal is part of the answer.
      value:
        daily === null
          ? NO_VALUE
          : daily.toLocaleString("en-US", { maximumFractionDigits: daily < 10 ? 1 : 0 }),
    },
    ...pick("costPerSuccess"),
  ];
}

/** The averages of each status as the rows show them (pure). */
export function averageCells(
  report: Pick<TaskEconomicsReport, "averages">,
): Record<TaskFilter, StatusRowAverages> {
  return Object.fromEntries(
    report.averages.map(({ status, toolCalls, costUsd }) => [
      status,
      {
        toolCalls:
          toolCalls === null
            ? NO_VALUE
            : toolCalls.toLocaleString("en-US", {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              }),
        cost: costUsd === null ? NO_VALUE : formatUsd(costUsd),
      },
    ]),
  ) as Record<TaskFilter, StatusRowAverages>;
}

/** What the numbers rest on, in one line (pure): the sessions they cover, and whether a model checked the answers. */
export function basisLine(
  report: Pick<TaskEconomicsReport, "sessions" | "modelChecked">,
): string | null {
  const { sessions, modelChecked } = report;
  const parts = [
    ...(sessions
      ? [`Results for ${fmtCount(sessions.withResult)} of ${plural(sessions.seen, "session")}`]
      : []),
    ...(modelChecked === 0 ? ["Answers not checked by a model"] : []),
  ];
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * The top of Task details, over Root cause analysis: the economics numbers, the daily charts,
 * the intents and the status rows. Economics loads in its own Suspense, twice read
 * from one promise, so the rows show at once and the score on the page never waits.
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
      {economics ? (
        <Suspense fallback={<TaskEconomicsSkeleton />}>
          <Economics projectId={projectId} windowDays={card.windowDays} report={economics} />
        </Suspense>
      ) : null}
      {card.total > 0 ? (
        <div data-task-details-part="statuses">
          <p className="h-7 text-ui text-fg-muted">{`${plural(card.total, "task")} ${windowPhrase(card.windowDays)}`}</p>
          {economics ? (
            <Suspense fallback={<TaskStatusRows card={card} averages={{}} />}>
              <StatusRows card={card} report={economics} />
            </Suspense>
          ) : (
            <TaskStatusRows card={card} />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** A report with no task at all shows nothing. */
async function read(report: Promise<TaskEconomicsReport | null>) {
  const loaded = await report;
  return loaded && loaded.totals.traffic + loaded.totals.unknown > 0 ? loaded : null;
}

/** The status rows with what a task of each status took; the dash where there is nothing to average. */
async function StatusRows({
  card,
  report,
}: {
  card: TaskCompletionCard;
  report: Promise<TaskEconomicsReport | null>;
}) {
  const loaded = await read(report);
  return <TaskStatusRows card={card} averages={loaded && averageCells(loaded)} />;
}

async function Numbers({ report }: { report: Promise<TaskEconomicsReport | null> }) {
  const loaded = await read(report);
  if (!loaded) return null;
  const basis = basisLine(loaded);
  return (
    <div data-task-details-part="numbers" data-health-task-economics="">
      <StatRow
        stats={panelStats(loaded).map((stat) => ({
          label: stat.label,
          value: <span data-economics-stat={stat.key}>{stat.value}</span>,
        }))}
      />
      {basis ? (
        <p className="mt-2 text-xs text-fg-subtle" data-economics-basis="">
          {basis}
        </p>
      ) : null}
    </div>
  );
}

function NumbersSkeleton() {
  return (
    <div
      aria-hidden
      className="grid grid-cols-2 gap-px lg:grid-cols-4"
      data-health-task-economics="loading"
    >
      {Array.from({ length: PANEL_STATS }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders, never reordered
        <Skeleton key={i} className="h-16" />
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
        windowDays={loaded.windowDays}
        intents={economicsIntentRows(projectId, loaded, windowDays)}
        capped={loaded.capped}
      />
    </div>
  );
}
