import { ch, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { countMatchingTracesCh, scorerTracesCh, targetConditionCh } from "./clickhouse-reads";
import type { ScorerDb } from "./store";
import type { ScorerTarget, ScorerTrace } from "./types";

/** These traces as a scorer reads them, in the order of their ids. Unknown ids are left out. */
export async function loadScorerTraces(
  projectId: string,
  traceIds: readonly string[],
  _db?: Pick<ScorerDb, "execute">,
): Promise<ScorerTrace[]> {
  if (traceIds.length === 0) return [];
  return scorerTracesCh(
    await telemetryReadClient(),
    projectId,
    ch`trace_id IN ${[...traceIds]}`,
    raw("ORDER BY trace_id"),
  );
}

/** The newest traces a scorer takes, newest first. */
export async function latestMatchingTraces(
  projectId: string,
  target: ScorerTarget,
  limit: number,
  _db?: Pick<ScorerDb, "execute">,
): Promise<ScorerTrace[]> {
  return scorerTracesCh(
    await telemetryReadClient(),
    projectId,
    targetConditionCh(projectId, target),
    ch`ORDER BY started_at DESC, trace_id LIMIT ${raw(String(Math.trunc(limit)))}`,
  );
}

/** How many traces that started at or after `since` a scorer takes. */
export async function countMatchingTraces(
  projectId: string,
  target: ScorerTarget,
  since: Date,
  _db?: Pick<ScorerDb, "execute">,
): Promise<number> {
  return countMatchingTracesCh(await telemetryReadClient(), projectId, target, since);
}

export function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? result) as T[];
}
