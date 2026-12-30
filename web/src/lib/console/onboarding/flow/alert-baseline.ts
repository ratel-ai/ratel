import type { SqlQuery } from "@/lib/contracts/query";
import { type AlertBaseline, type AlertStarter, queryOf, SPECS, type Spec } from "./alert-starters";
import { BASE_WINDOW_MS, hasBase, type ProjectBase } from "./project-base";
import { readProjectBase } from "./read-project-base";

export type AlertStarterDeps = {
  /** The project's last week: which measures have a base. */
  base(projectId: string): Promise<ProjectBase>;
  /** The query's one number over the window; null with none. */
  measure(
    projectId: string,
    query: SqlQuery,
    window: { since: Date; until: Date },
  ): Promise<number | null>;
};

const defaultDeps: AlertStarterDeps = {
  base: (projectId) => readProjectBase(projectId),
  measure: async (projectId, query, window) => {
    const { measureSqlValue } = await import("@/lib/views/alerts/sql-value");
    const measured = await measureSqlValue(projectId, query, {
      ...window,
      content: "unattended",
    });
    return "error" in measured ? null : measured.value;
  },
};

/**
 * What the project does over its last week, read only for the measures with a base (every trace
 * for error rate and latency, the traces with a cost for cost); a read that fails stays null.
 */
export async function loadAlertBaseline(
  projectId: string,
  deps: AlertStarterDeps = defaultDeps,
  now: Date = new Date(),
  /** Only these measures; the rest stay null. */
  only?: readonly AlertStarter["id"][],
): Promise<AlertBaseline> {
  const base = await deps.base(projectId);
  const window = { since: new Date(now.getTime() - BASE_WINDOW_MS), until: now };
  const read = (spec: Spec) => {
    const sample = spec.id === "cost" ? base.costed : base.traces;
    if ((only && !only.includes(spec.id)) || !hasBase(sample)) return Promise.resolve(null);
    return deps.measure(projectId, queryOf(spec), window).catch(() => null);
  };
  const [errorRate, weekCost, p95Ms] = await Promise.all(SPECS.map(read));
  return {
    errorRate,
    // A day's cost over the days the project ran with a cost: a project two days old spends its
    // week's cost in two days, and dividing by seven would set the line below what it spends.
    dailyCost: weekCost === null ? null : weekCost / Math.max(1, base.costed.days),
    p95Ms,
  };
}
