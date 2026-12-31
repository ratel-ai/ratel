import type { SqlQuery } from "@/lib/contracts/query";
import { BASE_WINDOW_MS, type BaseSample, hasBase } from "./project-base";
import { readProjectBase } from "./read-project-base";
import {
  type AlertBaseline,
  queryOf,
  SPECS,
  type Spec,
  type SuggestedAlertId,
} from "./suggested-alerts";

export type AlertBaselineDeps = {
  /** The traces of the last week: whether the numbers mean something yet. */
  base(projectId: string): Promise<BaseSample>;
  /** The query's one number over the window; null with none. */
  measure(
    projectId: string,
    query: SqlQuery,
    window: { since: Date; until: Date },
  ): Promise<number | null>;
};

const defaultDeps: AlertBaselineDeps = {
  base: (projectId) => readProjectBase(projectId),
  measure: async (projectId, query, window) => {
    const { measureSqlValue } = await import("@/lib/views/alerts/sql-value");
    const measured = await measureSqlValue(projectId, query, {
      ...window,
      content: "withheld",
    });
    return "error" in measured ? null : measured.value;
  },
};

/**
 * What the project does over its last week, read only when it has a base; a read that fails stays
 * null.
 */
export async function loadAlertBaseline(
  projectId: string,
  deps: AlertBaselineDeps = defaultDeps,
  now: Date = new Date(),
): Promise<AlertBaseline> {
  const known = hasBase(await deps.base(projectId));
  const window = { since: new Date(now.getTime() - BASE_WINDOW_MS), until: now };
  const read = async (spec: Spec): Promise<[SuggestedAlertId, number | null]> => [
    spec.id,
    known ? await deps.measure(projectId, queryOf(spec), window).catch(() => null) : null,
  ];
  return Object.fromEntries(await Promise.all(SPECS.map(read))) as AlertBaseline;
}
