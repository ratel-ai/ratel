import { getConfig } from "@/config";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import {
  parsedJson,
  payloadIs,
  payloadJsonIf,
  payloadText,
  TRACE_EVENTS,
} from "@/lib/readings/trace-event-reads";
import {
  createOtelFactsBuilder,
  OTEL_FACT_TYPES,
  OTLP_MODEL_CALL_TYPE,
  type OtelFactRow,
  type OtelFacts,
  type OtelRootFact,
  rootFailed,
} from "@/lib/readings/trace-signals/signals/otel-facts";

/**
 * The read behind {@link OtelFacts}: a project's OTLP-derived tool-call and
 * model-call rows around a run window, in event order, read from ClickHouse (ADR-0025): one
 * read per type, `ingest_source = 'otlp'` only. Only tool-call rows carrying a fact (an error, a
 * captured result or argument hash) come back; a plain successful call adds
 * nothing the ledger step does not already hold.
 *
 * Bounded: the payload is never read whole (only the fields below), and the read stops at {@link MAX_OTEL_FACT_ROWS}, logging a warning,
 * so one runaway project cannot hold the job.
 */

const logger = getLogger("trace-signals/otel-facts");

export type OtelFactsDb = Pick<ReturnType<typeof getDb>, "select">;

/** Events of a turn ending inside the window may start a little before it. */
export const OTEL_FACTS_SLACK_MS = 60 * 60_000;
export const MAX_OTEL_FACT_ROWS = getConfig().traceSignals.maxOtelRows;

function toFactRow(row: OtelFactRow): OtelFactRow {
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

type ChFactRow = Omit<OtelFactRow, "menu" | "resultEmpty" | "resultNoSuchTool"> & {
  menu: string | null;
  resultEmpty: boolean | number | null;
  resultNoSuchTool: boolean | number;
};

/** One type's rows in event order, at most `budget`, in one read (ClickHouse, ADR-0025). */
async function readTypeRows(
  projectId: string,
  type: (typeof OTEL_FACT_TYPES)[number],
  range: { from: Date; to: Date },
  budget: number,
  emitterArgHash: boolean,
): Promise<OtelFactRow[]> {
  if (budget <= 0) return [];
  const argHash = emitterArgHash
    ? ch`coalesce(${payloadText("sent_arg_hash")}, ${payloadText("arg_hash")})`
    : payloadText("arg_hash");
  const carriesFact =
    type === OTLP_MODEL_CALL_TYPE
      ? raw("1")
      : type === AGENT_RUN_EVENT_TYPE
        ? payloadIs("string", "reported_outcome")
        : ch`error_message IS NOT NULL OR ${payloadIs("boolean", "result_empty")}
            OR ${payloadText("result_no_such_tool")} = 'true' OR ${argHash} IS NOT NULL
            OR ${payloadIs("string", "agent")}`;
  const rows = await chRows<ChFactRow>(
    await telemetryReadClient(),
    ch`SELECT id, type, trace_id AS traceId, error_message AS errorType,
        if(${payloadIs("boolean", "result_empty")}, JSONExtractBool(payload, 'result_empty'), NULL)
          AS resultEmpty,
        coalesce(${payloadText("result_no_such_tool")} = 'true', false) AS resultNoSuchTool,
        ${argHash} AS argHash, input_tokens AS inputTokens, output_tokens AS outputTokens,
        ${payloadJsonIf("array", "menu")} AS menu, ${payloadText("agent")} AS agent,
        multiIf(${payloadText("started_by")} = 'system', 'system',
          ${payloadIs("string", "prompt")}, 'person', NULL) AS startedBy,
        if(${payloadText("reported_outcome")} IN ('completed', 'failed', 'stopped'),
          ${payloadText("reported_outcome")}, NULL) AS reportedOutcome,
        ${payloadText("finish_reason")} AS finishReason
      FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND type = ${type}
        AND event_time >= ${range.from} AND event_time < ${range.to}
        AND ingest_source = 'otlp' AND (${carriesFact})
      ORDER BY event_time, id
      LIMIT ${raw(String(Math.trunc(budget)))}`,
  );
  return rows.map((row) => ({
    ...row,
    resultEmpty: row.resultEmpty === null ? null : Boolean(row.resultEmpty),
    resultNoSuchTool: Boolean(row.resultNoSuchTool),
    menu: parsedJson<string[]>(row.menu),
  }));
}

/** One type's rows into `add`; returns how many it read. */
async function readType(
  projectId: string,
  type: (typeof OTEL_FACT_TYPES)[number],
  range: { from: Date; to: Date },
  budget: number,
  add: (row: OtelFactRow) => void,
  emitterArgHash = false,
): Promise<number> {
  const rows = await readTypeRows(projectId, type, range, budget, emitterArgHash);
  for (const row of rows) add(toFactRow(row));
  return rows.length;
}

/**
 * The window's root spans (RTL-410), in start time order: how each run ended, its release,
 * and whether it sent `ratel.run.*`. Bounded by the rows left in the budget.
 */
async function readRoots(
  projectId: string,
  range: { from: Date; to: Date },
  budget: number,
): Promise<Map<string, OtelRootFact>> {
  const roots = new Map<string, OtelRootFact>();
  const rows = await chRows<{
    trace_id: string;
    status_code: number;
    operation: string | null;
    outcome: string | null;
    run_version: string | null;
    run_attrs: boolean;
  }>(
    await telemetryReadClient(),
    ch`SELECT trace_id, status_code, operation_name AS operation,
          if(mapContains(attributes, 'ratel.run.outcome'), attributes['ratel.run.outcome'], NULL) AS outcome,
          if(mapContains(attributes, 'service.version'), attributes['service.version'], NULL) AS run_version,
          hasAny(mapKeys(attributes), ['ratel.run.outcome', 'ratel.run.tool_calls',
            'ratel.run.tool_errors', 'ratel.run.place']) AS run_attrs
        FROM spans FINAL
        WHERE project_id = ${projectId} AND parent_span_id IS NULL
          AND started_at >= ${range.from} AND started_at < ${range.to}
        ORDER BY started_at, id
        LIMIT ${raw(String(Math.max(0, Math.trunc(budget))))}`,
  );
  for (const row of rows)
    roots.set(row.trace_id, {
      failed: rootFailed(row.status_code, row.outcome),
      version: row.run_version?.trim() ? row.run_version.trim().slice(0, 64) : null,
      runAttrs: Boolean(row.run_attrs),
      agentRun: row.operation === "invoke_agent",
    });
  return roots;
}

/**
 * Per trace, its `execute_tool` spans and those naming no
 * `gen_ai.agent.name` (RTL-410): a host whose callers do not say who they are
 * cannot tell one caller's misuse from another's. One grouped read, bounded.
 */
async function readToolNaming(
  projectId: string,
  range: { from: Date; to: Date },
  budget: number,
): Promise<Map<string, { tools: number; unnamed: number }>> {
  if (budget <= 0) return new Map();
  const rows = await chRows<{ trace_id: string; tools: number; unnamed: number }>(
    await telemetryReadClient(),
    ch`SELECT trace_id, count() AS tools,
          countIf(NOT mapContains(attributes, 'gen_ai.agent.name')) AS unnamed
        FROM spans FINAL
        WHERE project_id = ${projectId} AND operation_name = 'execute_tool'
          AND started_at >= ${range.from} AND started_at < ${range.to}
        GROUP BY trace_id
        LIMIT ${raw(String(Math.trunc(budget)))}`,
  );
  return new Map(
    rows.map((row) => [row.trace_id, { tools: Number(row.tools), unnamed: Number(row.unnamed) }]),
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
  /** Unused: the facts are read from ClickHouse. Callers outside the readings still pass one. */
  _db?: OtelFactsDb,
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
        emitterArgHash,
      );
    }
    if (!runFacts) return builder.finish();
    // Root spans are extra facts (RTL-410): a failed read drops them, never the facts above.
    const roots = await bestEffort(projectId, "roots", () =>
      readRoots(projectId, range, maxRows - read),
    );
    read += roots.size;
    const toolNaming = await bestEffort(projectId, "tool_naming", () =>
      readToolNaming(projectId, range, Math.max(0, maxRows - read)),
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
