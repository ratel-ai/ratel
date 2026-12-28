import type { WindowDays } from "@/lib/readings/trace-signals/view";
import type { TaskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { rootCausesHref } from "@/lib/views/traces/sentiment/page-paths";

/**
 * Task economics as Agent health draws it under the score: the days for the two daily charts
 * and the intent table (ADR 0034). A day with no task, or with no priced success, is null: the
 * charts leave a gap there, never a 0.
 */

export interface EconomicsDay {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  traffic: number;
  successful: number;
  /** Null with no task that day. */
  successRate: number | null;
  /** Null with no priced success that day. */
  costPerSuccess: number | null;
}

export interface EconomicsIntentRow {
  /** Unique per row; `none` for No intent. */
  key: string;
  label: string;
  /** False for the No intent row. */
  named: boolean;
  traffic: number;
  successRate: number | null;
  costPerSuccess: number | null;
  /** Root cause analysis narrowed to this intent. */
  href: string;
}

export type IntentSortColumn = "label" | "traffic" | "successRate" | "costPerSuccess";
export interface IntentSort {
  id: IntentSortColumn;
  direction: "asc" | "desc";
}

/**
 * The last N days of an N-day window, today last (pure). The window touches N+1 UTC days, the
 * first only in part, so that one is not drawn; a one-day window keeps both.
 */
export function economicsDays(
  report: Pick<TaskEconomicsReport, "days" | "windowDays">,
): EconomicsDay[] {
  return report.days.slice(-Math.max(report.windowDays, 2)).map((day) => ({
    day: day.day,
    traffic: day.traffic,
    successful: day.successful,
    successRate: day.traffic > 0 ? day.successRate : null,
    costPerSuccess: day.costPerSuccess,
  }));
}

/** One row per intent, each opening Root cause analysis narrowed to it (pure). */
export function economicsIntentRows(
  projectId: string,
  report: Pick<TaskEconomicsReport, "intents">,
  /** The page's window, which the report was read over. */
  windowDays: WindowDays,
): EconomicsIntentRow[] {
  return report.intents.map((intent) => {
    // `none` is how Root cause analysis names the turns the engine placed in no intent.
    const filter = intent.id ?? "none";
    return {
      key: filter,
      label: intent.label,
      named: intent.id !== null,
      traffic: intent.traffic,
      successRate: intent.successRate,
      costPerSuccess: intent.costPerSuccess,
      href: rootCausesHref(projectId, {
        days: windowDays,
        filters: { intent: filter },
      }),
    };
  });
}

/**
 * The rows in a column's order. Without a sort: most tasks first and No intent last. A row with
 * no value in the sorted column goes last in either direction (pure).
 */
export function sortIntentRows(
  rows: readonly EconomicsIntentRow[],
  sort: IntentSort | null,
): EconomicsIntentRow[] {
  if (!sort)
    return [...rows].sort(
      (a, b) =>
        Number(b.named) - Number(a.named) ||
        b.traffic - a.traffic ||
        a.label.localeCompare(b.label),
    );
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (sort.id === "label") return sign * a.label.localeCompare(b.label);
    const left = a[sort.id];
    const right = b[sort.id];
    if (left === null || right === null)
      return left === right ? b.traffic - a.traffic : left === null ? 1 : -1;
    return sign * (left - right) || b.traffic - a.traffic || a.label.localeCompare(b.label);
  });
}
