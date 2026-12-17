import {
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { TraceSummary } from "@/lib/synthesis/traces/queries";
import { listRunAsks, listRunTools, type RunAsk } from "@/lib/synthesis/traces/run-details";
import { type RunRow, toRunRow } from "@/lib/synthesis/traces/v2/runs";
import { toTraceSummaryView } from "@/lib/synthesis/traces/view";

export interface RunRows {
  rows: RunRow[];
  /** The tools or the asks could not be read: the rows show their run names, or no tools. */
  detailsUnavailable: boolean;
}

/**
 * The rows of a page of turns, with the tools and the ask of each: for the Turns tab and for the
 * records of a query in Explore. Separate reads under separate timeouts: a slow one costs only
 * its own column. Server only.
 */
export async function loadRunRows(
  projectId: string,
  summaries: readonly TraceSummary[],
  /** The shared failed-run rule (`unifiedRunStatus`) decides each status. */
  unified: boolean,
): Promise<RunRows> {
  const traceIds = summaries.map(({ traceId }) => traceId);
  if (traceIds.length === 0) return { rows: [], detailsUnavailable: false };
  const bounded = { distinctId: `project:${projectId}`, fallback: null };
  const timeoutMs = supplementaryReadTimeoutMs();
  const [tools, asks] = await Promise.all([
    loadOrFallback<Map<string, string[]> | null>({
      ...bounded,
      operation: "trace_run_tools",
      load: () =>
        withStatementTimeout((db) => listRunTools(projectId, traceIds, db), {
          operation: "trace_run_tools",
          timeoutMs,
        }),
    }),
    loadOrFallback<Map<string, RunAsk> | null>({
      ...bounded,
      operation: "trace_run_asks",
      load: () =>
        withStatementTimeout((db) => listRunAsks(projectId, traceIds, db), {
          operation: "trace_run_asks",
          timeoutMs,
        }),
    }),
  ]);
  return {
    rows: summaries.map((summary) =>
      toRunRow(
        toTraceSummaryView(summary),
        {
          tools: tools?.get(summary.traceId) ?? [],
          prompt: asks?.get(summary.traceId)?.prompt ?? null,
          // Unknown when the read failed: then no run is called incomplete.
          hasRoot: asks?.get(summary.traceId)?.hasRoot,
        },
        unified,
      ),
    ),
    detailsUnavailable: tools === null || asks === null,
  };
}
