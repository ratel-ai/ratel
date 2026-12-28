import type {
  EconomicsChange,
  EconomicsNumbers,
  TaskEconomicsReport,
} from "@/lib/views/health/task-economics/model";
import { formatUsd } from "@/lib/views/health/tiles";
import { compactCount, NO_VALUE } from "@/lib/views/home/overview-model";

/**
 * The four numbers of task economics as stats (DESIGN.md, Numbers): tasks, success rate,
 * successful tasks and cost per successful task, each with its change when both windows are
 * big enough. Agent health and the Overview draw these, so they never disagree (ADR 0038).
 */

export interface EconomicsStatDelta {
  /** Signed and formatted: "+12%", "-3 pts". */
  value: string;
  direction: "up" | "down" | "flat";
  /** Whether this direction is good for the reader; null keeps it neutral. */
  good: boolean | null;
  label: string;
}

export interface EconomicsStat {
  key: "traffic" | "successRate" | "successful" | "costPerSuccess";
  label: string;
  value: string;
  delta: EconomicsStatDelta | null;
  /** A quiet line under the value: what is left out, or why there is no value. */
  hint: string | null;
}

/** Never "100%" for less than all of them: 999 of 1,003 reads 99%. */
const share = (value: number) => `${value < 1 ? Math.min(99, Math.round(value * 100)) : 100}%`;
const count = (n: number, one: string) =>
  `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

function delta(
  change: number | null,
  unit: "relative" | "points",
  goodWhen: "up" | "down" | null,
  label: string,
): EconomicsStatDelta | null {
  if (change === null || !Number.isFinite(change)) return null;
  const whole = Math.round(change * 100);
  const suffix = unit === "points" ? " pts" : "%";
  const direction = whole === 0 ? "flat" : whole > 0 ? "up" : "down";
  return {
    value: `${whole > 0 ? "+" : ""}${whole}${suffix}`,
    direction,
    good: goodWhen === null || direction === "flat" ? null : direction === goodWhen,
    label,
  };
}

/** Why the cost per successful task is unknown; null when it is known. */
export function unknownCostReason(totals: EconomicsNumbers): string | null {
  if (totals.costPerSuccess !== null) return null;
  if (totals.traffic === 0) return "No tasks with a result";
  if (totals.pricedTasks === 0) return "No task has a price for every model call";
  return "No priced task succeeded";
}

/** The four stats of a report (pure). */
export function economicsStats(
  report: Pick<TaskEconomicsReport, "totals" | "change" | "windowDays">,
): EconomicsStat[] {
  const { totals, windowDays } = report;
  const change: EconomicsChange | null = report.change;
  const against = `vs previous ${windowDays} days`;
  const unpriced = totals.traffic - totals.pricedTasks;
  return [
    {
      key: "traffic",
      label: "Tasks",
      value: compactCount(totals.traffic),
      // More traffic is neither good nor bad.
      delta: delta(change?.traffic ?? null, "relative", null, against),
      hint: totals.unknown > 0 ? `${compactCount(totals.unknown)} with no result left out` : null,
    },
    {
      key: "successRate",
      label: "Success rate",
      value: totals.successRate === null ? NO_VALUE : share(totals.successRate),
      delta: delta(change?.successRate ?? null, "points", "up", against),
      hint: totals.friction > 0 ? `${compactCount(totals.friction)} after friction` : null,
    },
    {
      key: "successful",
      label: "Successful tasks",
      value: compactCount(totals.successful),
      delta: delta(change?.successful ?? null, "relative", "up", against),
      hint: totals.traffic > 0 ? `of ${count(totals.traffic, "task")}` : null,
    },
    {
      key: "costPerSuccess",
      label: "Cost per successful task",
      value: totals.costPerSuccess === null ? NO_VALUE : formatUsd(totals.costPerSuccess),
      delta: delta(change?.costPerSuccess ?? null, "relative", "down", against),
      hint:
        unknownCostReason(totals) ??
        (unpriced > 0 && totals.coverage !== null
          ? `Known for ${share(totals.coverage)} of tasks; ${compactCount(unpriced)} unpriced left out`
          : null),
    },
  ];
}
