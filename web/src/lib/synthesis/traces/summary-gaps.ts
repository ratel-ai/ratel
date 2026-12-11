import { and, asc, eq, gte, isNull, lt, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { otelTraceSummaries, traceSummaryCursor } from "@/lib/synthesis/traces/schema";
import { TRACE_SUMMARY_CURSOR_ID } from "@/lib/synthesis/traces/summary-refresh";
import type { TraceQueriesDb, TraceWindow } from "./queries";

/**
 * Which traces a read must still take from `otel_spans`, so that a read of `otel_trace_summaries`
 * gives the same figures as a read of the spans. Both functions give null when there are too many:
 * the caller then reads every trace from its spans.
 */

/** Spans past the sweep's cursor, of every project. More: the sweep is far behind. */
const MAX_UNSWEPT_SPANS = 20_000;
/** Traces that started before a window and can reach into it, each tested with one index probe. */
const MAX_EARLIER_TRACES = 5_000;
/** Traces that the caller then reads from their spans. */
const MAX_GAPS = 2_000;
/** How far a sender's clock may run ahead of the receipt time. */
const CLOCK_SKEW_MS = 24 * 3_600_000;

/**
 * The traces whose summary cannot stand for them in a window, by the rule of `traceRollups`:
 * - spans that the sweep has not folded in;
 * - a summary without `root_error` (last written before migration 0041);
 * - a summary that starts before the window while the trace has a span in it. The rule then takes
 *   the trace's first root in the window, and a summary knows only the first root of all.
 */
export async function summaryGaps(
  projectId: string,
  { since, until }: TraceWindow,
  db: TraceQueriesDb,
): Promise<string[] | null> {
  const unswept = await unsweptTraces(projectId, db);
  if (!unswept) return null;

  const old = await db
    .select({ traceId: otelTraceSummaries.traceId })
    .from(otelTraceSummaries)
    .where(
      and(
        eq(otelTraceSummaries.projectId, projectId),
        gte(otelTraceSummaries.startedAt, since),
        lt(otelTraceSummaries.startedAt, until),
        isNull(otelTraceSummaries.rootError),
      ),
    )
    .limit(MAX_GAPS + 1);

  // A trace with a span in the window was received, and so summarized, after the window began.
  const reachedFrom = new Date(since.getTime() - CLOCK_SKEW_MS);
  const earlier = await db
    .select({
      traceId: otelTraceSummaries.traceId,
      // A scalar subquery stays one index probe per trace; `exists` can become a scan of the spans.
      // Names as text: Drizzle leaves the table out of a column here, and both tables have them.
      reaches: sql<boolean | null>`(select true from otel_spans s
        where s.project_id = ${projectId}
          and s.trace_id = otel_trace_summaries.trace_id
          and s.started_at >= ${since.toISOString()}::timestamptz
          and s.started_at < ${until.toISOString()}::timestamptz
        limit 1)`,
    })
    .from(otelTraceSummaries)
    .where(
      and(
        eq(otelTraceSummaries.projectId, projectId),
        lt(otelTraceSummaries.startedAt, since),
        // Implied by the next line. It is here for its (project_id, updated_at) index.
        gte(otelTraceSummaries.updatedAt, reachedFrom),
        gte(otelTraceSummaries.spansMaxReceivedAt, reachedFrom),
      ),
    )
    .limit(MAX_EARLIER_TRACES + 1);
  if (earlier.length > MAX_EARLIER_TRACES) return null;

  const gaps = new Set([
    ...unswept,
    ...old.map((row) => row.traceId),
    ...earlier.flatMap((row) => (row.reaches ? [row.traceId] : [])),
  ]);
  return gaps.size > MAX_GAPS ? null : [...gaps];
}

/** A project's traces with spans that the summary sweep has not folded in yet. */
export async function unsweptTraces(
  projectId: string,
  db: TraceQueriesDb,
): Promise<string[] | null> {
  const [cursor] = await db
    .select({ receivedAt: traceSummaryCursor.receivedAt, spanRowId: traceSummaryCursor.spanRowId })
    .from(traceSummaryCursor)
    .where(eq(traceSummaryCursor.id, TRACE_SUMMARY_CURSOR_ID));
  if (!cursor) return null;

  // cross-project: the sweep has one cursor for all projects; the limit bounds the scan.
  const spans = db
    .select({ projectId: otelSpans.projectId, traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(
      sql`(${otelSpans.receivedAt}, ${otelSpans.id}) > (${cursor.receivedAt}::timestamptz, ${cursor.spanRowId}::uuid)`,
    )
    .orderBy(asc(otelSpans.receivedAt), asc(otelSpans.id))
    .limit(MAX_UNSWEPT_SPANS + 1)
    .as("unswept_spans");
  const [unswept] = await db
    .select({
      spans: sql<number>`count(*)::int`,
      traceIds: sql<
        string[]
      >`coalesce(array_agg(distinct ${spans.traceId}) filter (where ${spans.projectId} = ${projectId}), '{}')`,
    })
    .from(spans);
  if (!unswept || unswept.spans > MAX_UNSWEPT_SPANS || unswept.traceIds.length > MAX_GAPS)
    return null;
  return unswept.traceIds;
}

/** `column` is one of these traces. One parameter, however many they are. */
export function isOneOf(column: SQLWrapper, traceIds: readonly string[]): SQL<boolean> {
  return sql<boolean>`${column} = any(${sql.param(traceIds)}::text[])`;
}
