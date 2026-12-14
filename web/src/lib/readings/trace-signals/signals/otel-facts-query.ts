import { and, asc, eq, gte, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import type { ReportedOutcome } from "@/lib/ingest/otlp/derive-agent-runs";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import {
  createOtelFactsBuilder,
  OTEL_FACT_TYPES,
  OTLP_MODEL_CALL_TYPE,
  type OtelFactRow,
  type OtelFacts,
  type OtelRootFact,
  rootFailed,
  type StartedBy,
} from "@/lib/readings/trace-signals/signals/otel-facts";

/**
 * The read behind {@link OtelFacts}: a project's OTLP-derived tool-call and
 * model-call rows around a run window, paged by event time.
 *
 * Index: `trace_events_project_type_time_idx` is `(project_id, type,
 * coalesce(occurred_at, received_at))`, so the read filters on exactly those
 * three (one pass per type) and adds `ingest_source = 'otlp'` as a filter. No
 * migration is needed. Only tool-call rows carrying a fact (an error, a
 * captured result or argument hash) come back; a plain successful call adds
 * nothing the ledger step does not already hold.
 *
 * Bounded: rows are paged, the payload is never read whole (only the fields
 * below), and the read stops at {@link MAX_OTEL_FACT_ROWS}, logging a warning,
 * so one runaway project cannot hold the job.
 */

const logger = getLogger("trace-signals/otel-facts");

export type OtelFactsDb = Pick<ReturnType<typeof getDb>, "select">;

/** Events of a turn ending inside the window may start a little before it. */
export const OTEL_FACTS_SLACK_MS = 60 * 60_000;
const PAGE_SIZE = 5_000;
export const MAX_OTEL_FACT_ROWS = getConfig().traceSignals.maxOtelRows;

const eventTime = sql<Date>`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;

interface Cursor {
  atRaw: string;
  id: string;
}

type RawRow = OtelFactRow & { atRaw: string };

async function readPage(
  projectId: string,
  type: (typeof OTEL_FACT_TYPES)[number],
  range: { from: Date; to: Date; after: Cursor | null },
  db: OtelFactsDb,
  emitterArgHash: boolean,
): Promise<RawRow[]> {
  // An emitter's own argument hash is project profiles' (RTL-410): off, only the hash of the sent
  // arguments counts, as before.
  const argHash = emitterArgHash
    ? sql`coalesce(${traceEvents.payload} ->> 'sent_arg_hash', ${traceEvents.payload} ->> 'arg_hash')`
    : sql`${traceEvents.payload} ->> 'arg_hash'`;
  const keyset = range.after
    ? sql`(${eventTime}, ${traceEvents.id}) > (${range.after.atRaw}::timestamptz, ${range.after.id}::uuid)`
    : undefined;
  const carriesFact =
    type === OTLP_MODEL_CALL_TYPE
      ? undefined
      : type === AGENT_RUN_EVENT_TYPE
        ? sql`jsonb_typeof(${traceEvents.payload} -> 'reported_outcome') = 'string'`
        : or(
            isNotNull(traceEvents.errorMessage),
            sql`jsonb_typeof(${traceEvents.payload} -> 'result_empty') = 'boolean'`,
            sql`${traceEvents.payload} ->> 'result_no_such_tool' = 'true'`,
            sql`${argHash} is not null`,
            sql`jsonb_typeof(${traceEvents.payload} -> 'agent') = 'string'`,
          );
  return db
    .select({
      id: traceEvents.id,
      type: traceEvents.type,
      traceId: traceEvents.traceId,
      errorType: traceEvents.errorMessage,
      resultEmpty: sql<
        boolean | null
      >`case jsonb_typeof(${traceEvents.payload} -> 'result_empty') when 'boolean' then (${traceEvents.payload} ->> 'result_empty')::boolean end`,
      resultNoSuchTool: sql<boolean>`coalesce(${traceEvents.payload} ->> 'result_no_such_tool' = 'true', false)`,
      argHash: sql<string | null>`${argHash}`,
      inputTokens: traceEvents.inputTokens,
      outputTokens: traceEvents.outputTokens,
      menu: sql<
        string[] | null
      >`case jsonb_typeof(${traceEvents.payload} -> 'menu') when 'array' then ${traceEvents.payload} -> 'menu' end`,
      agent: sql<string | null>`${traceEvents.payload} ->> 'agent'`,
      startedBy: sql<StartedBy | null>`case when ${traceEvents.payload} ->> 'started_by' = 'system' then 'system' when jsonb_typeof(${traceEvents.payload} -> 'prompt') = 'string' then 'person' end`,
      reportedOutcome: sql<ReportedOutcome | null>`case when ${traceEvents.payload} ->> 'reported_outcome' in ('completed', 'failed', 'stopped') then ${traceEvents.payload} ->> 'reported_outcome' end`,
      finishReason: sql<string | null>`${traceEvents.payload} ->> 'finish_reason'`,
      atRaw: sql<string>`${eventTime}::text`,
    })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        eq(traceEvents.type, type),
        gte(eventTime, range.from),
        lt(eventTime, range.to),
        eq(traceEvents.ingestSource, "otlp"),
        carriesFact,
        keyset,
      ),
    )
    .orderBy(asc(eventTime), asc(traceEvents.id))
    .limit(PAGE_SIZE);
}

function toFactRow(row: RawRow): OtelFactRow {
  return {
    id: row.id,
    type: row.type,
    traceId: row.traceId,
    errorType: row.errorType,
    resultEmpty: row.resultEmpty,
    resultNoSuchTool: row.resultNoSuchTool,
    argHash: row.argHash,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    menu: row.menu,
    agent: row.agent ?? null,
    startedBy: row.startedBy ?? null,
    ...(row.reportedOutcome ? { reportedOutcome: row.reportedOutcome } : {}),
    finishReason: row.finishReason ?? null,
  };
}

/** Pages one type's rows into `add`; returns how many it read. */
async function readType(
  projectId: string,
  type: (typeof OTEL_FACT_TYPES)[number],
  range: { from: Date; to: Date },
  budget: number,
  add: (row: OtelFactRow) => void,
  db: OtelFactsDb,
  emitterArgHash = false,
): Promise<number> {
  let read = 0;
  let after: Cursor | null = null;
  while (read < budget) {
    const rows = await readPage(projectId, type, { ...range, after }, db, emitterArgHash);
    for (const row of rows.slice(0, budget - read)) add(toFactRow(row));
    read += Math.min(rows.length, budget - read);
    const last = rows.at(-1);
    if (!last || rows.length < PAGE_SIZE) break;
    after = { atRaw: last.atRaw, id: last.id };
  }
  return read;
}

const RUN_ATTRS = sql`array['ratel.run.outcome', 'ratel.run.tool_calls', 'ratel.run.tool_errors', 'ratel.run.place']`;

/**
 * The window's root spans (RTL-410), paged by start time on
 * `otel_spans_project_roots_started_idx`: how each run ended, its release,
 * and whether it sent `ratel.run.*`. Bounded by the rows left in the budget.
 */
interface RootRow {
  id: string;
  traceId: string;
  statusCode: number;
  operation: string | null;
  outcome: string | null;
  version: string | null;
  runAttrs: boolean;
  atRaw: string;
}

async function readRoots(
  projectId: string,
  range: { from: Date; to: Date },
  budget: number,
  db: OtelFactsDb,
): Promise<Map<string, OtelRootFact>> {
  const roots = new Map<string, OtelRootFact>();
  let after: { atRaw: string; id: string } | null = null;
  while (roots.size < budget) {
    const keyset: ReturnType<typeof sql> | undefined = after
      ? sql`(${otelSpans.startedAt}, ${otelSpans.id}) > (${after.atRaw}::timestamptz, ${after.id}::uuid)`
      : undefined;
    const rows: RootRow[] = await db
      .select({
        id: otelSpans.id,
        traceId: otelSpans.traceId,
        statusCode: otelSpans.statusCode,
        operation: otelSpans.operationName,
        outcome: sql<string | null>`${otelSpans.attributes} ->> 'ratel.run.outcome'`,
        version: sql<string | null>`${otelSpans.attributes} ->> 'service.version'`,
        runAttrs: sql<boolean>`${otelSpans.attributes} ?| ${RUN_ATTRS}`,
        atRaw: sql<string>`${otelSpans.startedAt}::text`,
      })
      .from(otelSpans)
      .where(
        and(
          eq(otelSpans.projectId, projectId),
          isNull(otelSpans.parentSpanId),
          gte(otelSpans.startedAt, range.from),
          lt(otelSpans.startedAt, range.to),
          keyset,
        ),
      )
      .orderBy(asc(otelSpans.startedAt), asc(otelSpans.id))
      .limit(Math.min(PAGE_SIZE, budget - roots.size));
    for (const row of rows) {
      roots.set(row.traceId, {
        failed: rootFailed(row.statusCode, row.outcome),
        version: row.version?.trim() ? row.version.trim().slice(0, 64) : null,
        runAttrs: row.runAttrs === true,
        agentRun: row.operation === "invoke_agent",
      });
    }
    const last: RootRow | undefined = rows.at(-1);
    if (!last || rows.length < PAGE_SIZE) break;
    after = { atRaw: last.atRaw, id: last.id };
  }
  return roots;
}

/**
 * The predicates of `otel_spans_project_tools_started_idx` and
 * `otel_spans_project_unnamed_tools_started_idx`, as the schema states them.
 * They stay literals: a bound `'execute_tool'` hides the match from a generic
 * plan, and the read then opens `attributes` of every span in the window.
 */
const TOOL_SPAN = sql`${otelSpans.operationName} = 'execute_tool'`;
const UNNAMED_TOOL_SPAN = sql`${otelSpans.operationName} = 'execute_tool' and not (${otelSpans.attributes} ? 'gen_ai.agent.name')`;

async function countPerTrace(
  projectId: string,
  range: { from: Date; to: Date },
  predicate: ReturnType<typeof sql>,
  budget: number,
  db: OtelFactsDb,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ traceId: otelSpans.traceId, count: sql<number>`count(*)::int` })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        gte(otelSpans.startedAt, range.from),
        lt(otelSpans.startedAt, range.to),
        predicate,
      ),
    )
    .groupBy(otelSpans.traceId)
    .limit(budget);
  return new Map(rows.map((row) => [row.traceId, row.count]));
}

/**
 * Per trace, its `execute_tool` spans and those naming no
 * `gen_ai.agent.name` (RTL-410): a host whose callers do not say who they are
 * cannot tell one caller's misuse from another's. Two grouped reads, each an
 * index-only scan of its partial index, bounded.
 */
async function readToolNaming(
  projectId: string,
  range: { from: Date; to: Date },
  budget: number,
  db: OtelFactsDb,
): Promise<Map<string, { tools: number; unnamed: number }>> {
  if (budget <= 0) return new Map();
  const tools = await countPerTrace(projectId, range, TOOL_SPAN, budget, db);
  if (tools.size === 0) return new Map();
  const unnamed = await countPerTrace(projectId, range, UNNAMED_TOOL_SPAN, budget, db);
  return new Map(
    [...tools].map(([traceId, count]) => [
      traceId,
      { tools: count, unnamed: unnamed.get(traceId) ?? 0 },
    ]),
  );
}

/** A read of extra facts that may fail on its own: logged and reported, then empty. */
async function bestEffort<T>(
  projectId: string,
  what: "roots" | "tool_naming",
  read: () => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  try {
    return await read();
  } catch (err) {
    logger.error(
      { err, project_id: projectId, what },
      "otel root facts unreadable for trace signals",
    );
    reportServerException(err, "system:trace-signals", {
      project_id: projectId,
      operation: `trace_signals_load_otel_${what}`,
    });
    return new Map();
  }
}

/**
 * The OTel facts of a run window. Null when the read fails: the failure is
 * logged and reported, and the OTel signals are then simply not measured.
 */
export async function loadOtelFacts(
  projectId: string,
  window: { start: Date; end: Date },
  db: OtelFactsDb = getDb(),
  maxRows: number = MAX_OTEL_FACT_ROWS,
  /** Read the root spans and tool naming too (ADR-0020): the run-level issues and the shared failed-run rule. */
  {
    runFacts = false,
    emitterArgHash = false,
  }: {
    /** Read the root spans and tool naming too: project profiles' and the shared failed-run rule's. */
    runFacts?: boolean;
    /** Read an emitter's own argument hash (`sent_arg_hash`): project profiles' only. */
    emitterArgHash?: boolean;
  } = {},
): Promise<OtelFacts | null> {
  const range = {
    from: new Date(window.start.getTime() - OTEL_FACTS_SLACK_MS),
    to: new Date(window.end.getTime() + OTEL_FACTS_SLACK_MS),
  };
  try {
    const builder = createOtelFactsBuilder();
    let read = 0;
    for (const type of OTEL_FACT_TYPES) {
      read += await readType(
        projectId,
        type,
        range,
        maxRows - read,
        (row) => builder.add(row),
        db,
        emitterArgHash,
      );
    }
    if (!runFacts) return builder.finish();
    // Root spans are extra facts (RTL-410): a failed read drops them, never the facts above.
    const roots = await bestEffort(projectId, "roots", () =>
      readRoots(projectId, range, maxRows - read, db),
    );
    read += roots.size;
    const toolNaming = await bestEffort(projectId, "tool_naming", () =>
      readToolNaming(projectId, range, Math.max(0, maxRows - read), db),
    );
    read += toolNaming.size;
    if (read >= maxRows) {
      logger.warn(
        { project_id: projectId, max_rows: maxRows },
        "otel facts truncated for trace signals",
      );
    }
    return { ...builder.finish(), roots, toolNaming };
  } catch (err) {
    logger.error({ err, project_id: projectId }, "otel facts unreadable for trace signals");
    reportServerException(err, "system:trace-signals", {
      project_id: projectId,
      operation: "trace_signals_load_otel_facts",
    });
    return null;
  }
}
