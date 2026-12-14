import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { isInvokeSpan } from "@/lib/ingest/otlp/agent-run-span";
import { promptOf } from "@/lib/ingest/otlp/prompt-text";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import type { AttrMap } from "@/lib/ingest/otlp/types";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { projectParam } from "@/lib/platform/db/project-param";
import type { RunAskSpans } from "./clickhouse/readers";
import * as fromClickHouse from "./clickhouse/readers";
import { listCapturedAsks } from "./payload-content";
import type { TraceQueriesDb } from "./queries";
import { toolNameFromSpanName } from "./v2/span-kind";

/**
 * What the v2 Runs list shows for one page of runs beyond their summary rows,
 * in reads bounded by the `(project_id, trace_id)` index. The page runs each
 * read under its own timeout, so a slow one costs the page only its own
 * column. The project is a `projectParam`: the page's keys pick the index, also
 * in a project that the planner's statistics do not know.
 */

/** The ask, when the customer captures message content, and whether the run has ended. */
export interface RunAsk {
  prompt: string | null;
  /**
   * The run's top-level span has arrived. Spans are sent as they end and the
   * top-level one ends last, so a run without it is still going, or its end
   * was never sent.
   */
  hasRoot: boolean;
}

/**
 * Tools each run called, in the order it first called each.
 *
 * OpenTelemetry names a tool span `execute_tool <tool>`, so the name is read
 * from the span name; only spans named otherwise open their attributes for
 * `gen_ai.tool.name`. A run with thousands of tool calls never decodes
 * thousands of argument payloads.
 */
export async function listRunTools(
  projectId: string,
  traceIds: readonly string[],
  db: TraceQueriesDb = getDb(),
): Promise<Map<string, string[]>> {
  const ids = [...new Set(traceIds)];
  if (ids.length === 0) return new Map();

  const clickHouse = await telemetryReadClient();
  const rows = clickHouse
    ? await fromClickHouse.listRunToolRows(clickHouse, projectId, ids)
    : await postgresRunTools(projectId, ids, db);

  // Rows arrive per run in first-call order; the span-name cleanup can merge
  // two raw names into one tool, which keeps its first place.
  return new Map(
    ids.map((id) => [
      id,
      unique(
        rows
          .filter((row) => row.traceId === id)
          .map((row) => toolNameFromSpanName(row.tool))
          .filter(Boolean),
      ),
    ]),
  );
}

/** The runs' tool rows from `otel_spans`, per run in first-call order. */
function postgresRunTools(
  projectId: string,
  ids: readonly string[],
  db: TraceQueriesDb,
): Promise<{ traceId: string; tool: string }[]> {
  const toolName = sql<string>`case when left(${otelSpans.name}, 13) = 'execute_tool ' then ${otelSpans.name} else coalesce(nullif(btrim(${otelSpans.attributes} ->> 'gen_ai.tool.name'), ''), ${otelSpans.name}) end`;
  return db
    .select({ traceId: otelSpans.traceId, tool: toolName })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectParam(projectId)),
        inArray(otelSpans.traceId, [...ids]),
        eq(otelSpans.spanClass, "tool"),
      ),
    )
    .groupBy(otelSpans.traceId, toolName)
    .orderBy(otelSpans.traceId, sql`min(${otelSpans.startedAt})`, toolName);
}

/**
 * Each run's ask and whether its top-level span has arrived.
 *
 * The ask comes from the run's first model call (the last user message going
 * into it) or, failing that, its top-level span. Both are picked by id alone,
 * then only the picked rows' attributes are read: the cost stays a few rows
 * per run however many model calls it made. Content-capture-off projects have
 * no message attributes and get `null`.
 *
 * OTLP ingest keeps message content out of the spans, so a run whose spans
 * have no ask takes it from its `events.payload`, else from the prompt ingest
 * derived (`listCapturedAsks`, RC-393).
 */
export async function listRunAsks(
  projectId: string,
  traceIds: readonly string[],
  db: TraceQueriesDb = getDb(),
): Promise<Map<string, RunAsk>> {
  const ids = [...new Set(traceIds)];
  if (ids.length === 0) return new Map();

  const clickHouse = await telemetryReadClient();
  const { modelCalls, roots } = clickHouse
    ? await fromClickHouse.listRunAskSpans(clickHouse, projectId, ids)
    : await postgresRunAskSpans(projectId, ids, db);
  const askOf = (attributes: Record<string, unknown> | undefined): string | null =>
    attributes ? promptOf(attributes as AttrMap)?.trim() || null : null;

  // The first model call wins; the top-level span is the fallback. An
  // agent or workflow root's own ask (invoke_*) wins over both (RC-740).
  const fromSpans = new Map(
    ids.map((id) => [
      id,
      isInvokeSpan(roots.get(id))
        ? (askOf(roots.get(id)) ?? askOf(modelCalls.get(id)))
        : (askOf(modelCalls.get(id)) ?? askOf(roots.get(id))),
    ]),
  );
  const withoutAsk = ids.filter((id) => fromSpans.get(id) === null);
  const captured =
    withoutAsk.length > 0
      ? await listCapturedAsks(projectId, withoutAsk, db)
      : new Map<string, string>();
  return new Map(
    ids.map((id) => [
      id,
      { prompt: fromSpans.get(id) ?? captured.get(id) ?? null, hasRoot: roots.has(id) },
    ]),
  );
}

/**
 * The attributes of each run's first model call and first root from `otel_spans`: both picked by
 * id alone, then only the picked rows' attributes are read.
 */
async function postgresRunAskSpans(
  projectId: string,
  ids: readonly string[],
  db: TraceQueriesDb,
): Promise<RunAskSpans> {
  const inRuns = and(
    eq(otelSpans.projectId, projectParam(projectId)),
    inArray(otelSpans.traceId, [...ids]),
  );
  const firstPerRun = (where: ReturnType<typeof and>) =>
    db
      .selectDistinctOn([otelSpans.traceId], { traceId: otelSpans.traceId, id: otelSpans.id })
      .from(otelSpans)
      .where(where)
      .orderBy(otelSpans.traceId, otelSpans.startedAt, otelSpans.spanId);
  const [modelCalls, roots] = await Promise.all([
    firstPerRun(and(inRuns, eq(otelSpans.spanClass, "llm_call"))),
    firstPerRun(and(inRuns, isNull(otelSpans.parentSpanId))),
  ]);

  const picked = [...modelCalls, ...roots];
  const attributeRows =
    picked.length > 0
      ? await db
          .select({ id: otelSpans.id, attributes: otelSpans.attributes })
          .from(otelSpans)
          .where(
            and(
              eq(otelSpans.projectId, projectParam(projectId)),
              inArray(
                otelSpans.id,
                picked.map((row) => row.id),
              ),
            ),
          )
      : [];
  const attributesById = new Map(
    attributeRows.map((row) => [row.id, row.attributes as Record<string, unknown>]),
  );
  const byRun = (rows: readonly { traceId: string; id: string }[]) =>
    new Map(
      rows.flatMap((row): [string, Record<string, unknown>][] => {
        const attributes = attributesById.get(row.id);
        return attributes ? [[row.traceId, attributes]] : [];
      }),
    );
  return { modelCalls: byRun(modelCalls), roots: byRun(roots) };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
