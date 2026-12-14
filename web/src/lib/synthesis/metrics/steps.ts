import type { QueryFilters, StepFlowNode } from "@/lib/contracts/query";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { QueryScope } from "@/lib/synthesis/metrics/catalog";
import { type ChStepRow, pickTracesCh, spanStepsCh } from "@/lib/synthesis/metrics/clickhouse";
import type { MetricsDb } from "@/lib/synthesis/metrics/query";
import { withClause } from "@/lib/synthesis/traces/trace-filter-clauses";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";

/** What a trace did, in order: the tools, skills, agents, MCP servers and models it went through. */

export type StepKind = StepFlowNode;

export interface TraceStep {
  kind: StepKind;
  name: string;
  /** Its span ended in an error. */
  failed?: boolean;
  /** How long its span took. Null for a skill without a span. */
  durationMs?: number | null;
}

/** The traces a flow or a funnel was read from. */
export interface TraceSample {
  /** Traces in the window under the filters. */
  matched: number;
  /** The newest of them, up to the cap: the ones that were read. */
  read: number;
}

export interface SteppedTrace {
  traceId: string;
  startedAt: Date;
  steps: TraceStep[];
}

/** The traces one run reads: a result over more says it is a sample. */
export const TRACE_CAP = 2_000;
/** The steps read of one trace. */
export const STEPS_PER_TRACE = 200;

/**
 * The newest matching traces with their steps, from ClickHouse (ADR-0025). The spans are the
 * source (by start): every trace has them as it arrives, where the turn ledger waits for a turn to
 * close and holds only what the runtime lane saw. A skill the SDK loaded without a span is its
 * `skill_invoke` event of `trace_events` (RTL-2268). Each trace's steps are put in order by time,
 * then id, then kind. `_db` stays for the callers that pass one (`views/scorers/funnel`).
 */
export async function loadTraceSteps(
  projectId: string,
  filters: Omit<QueryFilters, "scorer">,
  scope: QueryScope,
  kinds: readonly StepKind[],
  _db: MetricsDb,
  cap = TRACE_CAP,
): Promise<{ sample: TraceSample; traces: SteppedTrace[] }> {
  const filter = withClause<TraceFilter>(filters, scope.filter);
  const client = await telemetryReadClient();
  const picked = await pickTracesCh(client, projectId, filter, scope, cap);
  const ids = picked.map(({ trace_id }) => trace_id);
  const fromSpans = await spanStepsCh(client, projectId, ids, kinds, STEPS_PER_TRACE);
  const fromEvents =
    kinds.includes("skill") && ids.length > 0
      ? await chRows<ChStepRow>(
          client,
          ch`SELECT assumeNotNull(trace_id) AS trace_id, toString(event_time) AS at, id AS tie,
              'skill' AS kind, trimBoth(assumeNotNull(skill_id)) AS name, false AS failed,
              CAST(NULL AS Nullable(Float64)) AS ms
            FROM trace_events FINAL
            WHERE project_id = ${projectId} AND type = 'skill_invoke'
              AND trimBoth(ifNull(skill_id, '')) <> '' AND trace_id IN ${ids}`,
        )
      : [];
  const byTrace = new Map<string, ChStepRow[]>();
  for (const row of [...fromSpans, ...fromEvents]) {
    const list = byTrace.get(row.trace_id) ?? [];
    byTrace.set(row.trace_id, list);
    list.push(row);
  }
  const order = (a: ChStepRow, b: ChStepRow) =>
    compare(a.at, b.at) || compare(a.tie, b.tie) || compare(a.kind, b.kind);
  return {
    sample: { matched: Number(picked[0]?.matched ?? 0), read: picked.length },
    traces: picked.map(({ trace_id, started_text }) => ({
      traceId: trace_id,
      startedAt: fromChDateTime(started_text),
      steps: (byTrace.get(trace_id) ?? [])
        .sort(order)
        .slice(0, STEPS_PER_TRACE)
        .map(({ kind, name, failed, ms }) => ({
          kind: kind as StepKind,
          name,
          failed: Boolean(failed),
          durationMs: ms === null ? null : Number(ms),
        })),
    })),
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
