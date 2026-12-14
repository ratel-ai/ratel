import assert from "node:assert/strict";
import { test } from "node:test";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import type { ProblemAnalysis, ProblemEventRow } from "@/lib/readings/trace-problems/types";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  problemsDemoEventId,
  problemsDemoRows,
} from "./problems-demo";
import { insertProblemsDemo, problemsDemoTraceRows } from "./problems-demo-store";

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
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
  took_ms: number | null;
  error: string | null;
  args_bytes: string | number | null;
  arg_hash: string | null;
  requested_tool_id: string | null;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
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

test("the demo is stored as an SDK or OpenTelemetry export leaves it, and reads back to the same issues", async () => {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug, is_demo)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Harbor Desk', 'problems-demo', true);
  `);
  const demo = buildProblemsDemo({ anchorMs: ANCHOR_MS });
  assert.equal(await insertProblemsDemo(client, PROJECT_ID, demo.events), demo.events.length);

  const lanes = await client.query<{ ingest_source: string; type: string; n: number }>(
    `select ingest_source, type, count(*)::int as n from trace_events where project_id = $1 group by 1, 2 order by 1, 2`,
    [PROJECT_ID],
  );
  const counted = (source: string, type: string) =>
    demo.events.filter((event) => event.ingestSource === source && event.type === type).length;
  assert.deepEqual(
    lanes.rows.map((row) => [row.ingest_source, row.type, row.n]),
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
  const stored = await client.query<StoredRow>(
    `select id::text as id, type, session_id,
            (extract(epoch from coalesce(occurred_at, received_at)) * 1000)::bigint as at_ms,
            invocation_id, tool_id, took_ms,
            coalesce(error_message, payload->>'error') as error,
            (payload->>'args_size_bytes')::bigint as args_bytes,
            payload->>'arg_hash' as arg_hash,
            payload->>'requested_tool_id' as requested_tool_id,
            payload->>'model' as model,
            input_tokens, output_tokens, cost_usd
       from trace_events where project_id = $1`,
    [PROJECT_ID],
  );
  const rows: ProblemEventRow[] = stored.rows.map((row) => ({
    id: row.id,
    type: row.type,
    sessionId: row.session_id,
    at: Number(row.at_ms),
    invocationId: row.invocation_id,
    toolId: row.tool_id,
    tookMs: row.took_ms,
    error: row.error,
    argsBytes: number(row.args_bytes),
    argHash: row.arg_hash,
    requestedToolId: row.requested_tool_id,
    model: row.model,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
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

  // A rerun writes the same ids: the second insert collides instead of doubling the rows.
  assert.deepEqual(
    problemsDemoTraceRows(PROJECT_ID, demo.events),
    problemsDemoTraceRows(PROJECT_ID, buildProblemsDemo({ anchorMs: ANCHOR_MS }).events),
  );
  await assert.rejects(insertProblemsDemo(client, PROJECT_ID, demo.events.slice(0, 1)));
  await client.close();
});
