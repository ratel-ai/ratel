import assert from "node:assert/strict";
import { test } from "node:test";
import { chTestRows, clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import type { ProblemAnalysis, ProblemEventRow } from "@/lib/readings/trace-problems/types";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoEventId,
  problemsDemoRows,
} from "./problems-demo";
import { insertProblemsDemo, problemsDemoTraceRows } from "./problems-demo-store";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const ANCHOR_MS = Date.UTC(2026, 10, 9, 12);
const WINDOW_MS = PROBLEMS_DEMO_DAYS * 86_400_000;

interface StoredRow {
  id: string;
  type: string;
  session_id: string | null;
  at_ms: string | number;
  invocation_id: string | null;
  tool_id: string | null;
  took_ms: string | number | null;
  error: string | null;
  args_bytes: string | number | null;
  arg_hash: string | null;
  requested_tool_id: string | null;
  model: string | null;
  input_tokens: string | number | null;
  output_tokens: string | number | null;
  cost_usd: string | number | null;
}

const number = (value: string | number | null) => (value === null ? null : Number(value));

/** What is left of a reading once the ids of the rows are taken out. */
function comparable(analysis: ProblemAnalysis) {
  return {
    totals: analysis.totals,
    problems: analysis.problems.map(
      ({
        id,
        severity,
        occurrences,
        calls,
        sessions,
        toolMs,
        argsBytes,
        costUsd,
        metrics,
        examples,
      }) => ({
        id,
        severity,
        occurrences,
        calls,
        sessions,
        toolMs,
        argsBytes,
        costUsd,
        metrics,
        examples: examples.map((example) => example.sessionId),
      }),
    ),
    errors: analysis.errors.map(
      ({ id, count, sessions, recovered, endedSession, toolMs, costUsd, sample, incidents }) => ({
        id,
        count,
        sessions,
        recovered,
        endedSession,
        toolMs,
        costUsd,
        sample,
        incidents: incidents.map((incident) => [incident.errors, incident.sessions]),
      }),
    ),
    sessions: analysis.sessions,
  };
}

test("the demo is stored as an SDK or OpenTelemetry export leaves it, and reads back to the same issues", async (t) => {
  // The unit files of a shard share one ClickHouse: start from empty tables, and leave them empty.
  await clearTraceTables();
  t.after(clearTraceTables);
  const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
  assert.equal(await insertProblemsDemo(PROJECT_ID, demo.events), demo.events.length);

  const lanes = await chTestRows<{ ingest_source: string; type: string; n: number }>(
    `SELECT ingest_source, type, toInt32(count()) AS n FROM trace_events FINAL
      WHERE project_id = '${PROJECT_ID}' AND is_deleted = 0 GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  const counted = (source: string, type: string) =>
    demo.events.filter((event) => event.ingestSource === source && event.type === type).length;
  assert.deepEqual(
    lanes.map((row) => [row.ingest_source, row.type, row.n]),
    [
      ["otlp", "invoke_end", counted("otlp", "invoke_end")],
      ["otlp", "otlp_model_call", counted("otlp", "otlp_model_call")],
      ["runtime", "invoke_end", counted("runtime", "invoke_end")],
      ["runtime", "invoke_error", counted("runtime", "invoke_error")],
      ["runtime", "invoke_start", counted("runtime", "invoke_start")],
      ["runtime", "search", counted("runtime", "search")],
    ],
  );

  // The fields the detectors read, as a reader of `trace_events` asks for them.
  const stored = await chTestRows<StoredRow>(
    `SELECT id, type, session_id,
        toUnixTimestamp64Milli(coalesce(occurred_at, received_at)) AS at_ms,
        invocation_id, tool_id, took_ms,
        coalesce(error_message, JSONExtract(payload, 'error', 'Nullable(String)')) AS error,
        JSONExtract(payload, 'args_size_bytes', 'Nullable(Int64)') AS args_bytes,
        JSONExtract(payload, 'arg_hash', 'Nullable(String)') AS arg_hash,
        JSONExtract(payload, 'requested_tool_id', 'Nullable(String)') AS requested_tool_id,
        JSONExtract(payload, 'model', 'Nullable(String)') AS model,
        input_tokens, output_tokens, toString(cost_usd) AS cost_usd
      FROM trace_events FINAL WHERE project_id = '${PROJECT_ID}' AND is_deleted = 0`,
  );
  const rows: ProblemEventRow[] = stored.map((row) => ({
    id: row.id,
    type: row.type,
    sessionId: row.session_id,
    at: Number(row.at_ms),
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    tookMs: number(row.took_ms),
    error: row.error,
    argsBytes: number(row.args_bytes),
    argHash: row.arg_hash,
    requestedToolId: row.requested_tool_id,
    model: row.model,
    inputTokens: number(row.input_tokens),
    outputTokens: number(row.output_tokens),
    costUsd: number(row.cost_usd),
  }));
  // The event key orders ties in memory and the row id orders them here, so the ids go in under the same names.
  const keyOf = new Map(
    demo.events.map((event) => [problemsDemoEventId(PROJECT_ID, event.key), event.key]),
  );
  const read = analyzeProblems(
    rows.map((row) => ({ ...row, id: keyOf.get(row.id)! })),
    { windowMs: WINDOW_MS },
  );
  const built = analyzeProblems(problemsDemoRows(demo.events), { windowMs: WINDOW_MS });
  assert.deepEqual(comparable(read), comparable(built));
  assert.ok(read.problems.length > 0 && read.totals.costUsd !== null);

  // A rerun writes the same ids: the rows are replaced, not doubled.
  assert.deepEqual(
    problemsDemoTraceRows(PROJECT_ID, demo.events),
    problemsDemoTraceRows(PROJECT_ID, buildProblemsDemo({ anchorMs: ANCHOR_MS }).events),
  );
  await insertProblemsDemo(PROJECT_ID, demo.events.slice(0, 1));
  const [total] = await chTestRows<{ n: number }>(
    `SELECT toInt32(count()) AS n FROM trace_events FINAL
      WHERE project_id = '${PROJECT_ID}' AND is_deleted = 0`,
  );
  assert.equal(total?.n, demo.events.length);
});
