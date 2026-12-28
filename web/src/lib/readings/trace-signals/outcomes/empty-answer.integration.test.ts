import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { seedSpans, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import {
  loadRunEndings,
  writeTurnResults,
} from "@/lib/readings/trace-signals/outcomes/run-queries";
import { endingsReadOf } from "@/lib/readings/trace-signals/signals/cut-off";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * `empty_answer` against a real schema: each model call loaded with the
 * reasoning tokens its span reported, the readers run over the turns, and the
 * cause written as a rule's.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");
const SESSION = "ses-empty";

let database: Promise<{ client: PGlite; db: Db }> | null = null;

/** An earlier model call of a run, with output: it shows that the export counts its tokens. */
async function earlierCall(traceId: string) {
  const at = new Date(AT - 5_000);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: SESSION,
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      spanId: `span-earlier-${traceId}`,
      outputTokens: 40,
      errorMessage: null,
      payload: { finish_reason: "tool_calls" },
    },
  ]);
}

/** A run's last model call, ended with `stop`, and its span with the reasoning tokens it reported. */
async function lastCall(traceId: string, outputTokens: number | null, reasoning: number | null) {
  const spanId = `span-${traceId}`;
  const at = new Date(AT);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: SESSION,
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      spanId,
      outputTokens,
      errorMessage: null,
      payload: { finish_reason: "stop" },
    },
  ]);
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      traceId,
      spanId,
      parentSpanId: null,
      name: "chat",
      kind: 3,
      spanClass: "llm",
      startedAt: at,
      endedAt: at,
      durationMs: 0,
      statusCode: 0,
      attributes: {},
      outputTokens,
      reasoningTokens: reasoning,
    },
  ]);
}

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    await earlierCall("trace-empty");
    await lastCall("trace-empty", 0, null);
    await lastCall("trace-zeros", 0, null);
    await lastCall("trace-reasoned", 512, 512);
    await lastCall("trace-answered", 700, 512);
    await lastCall("trace-no-usage", null, null);
    return { client, db };
  })();
  return database;
}

const RUNS = ["trace-empty", "trace-zeros", "trace-reasoned", "trace-answered", "trace-no-usage"];

test("each model call comes back with the reasoning tokens its span reported", async () => {
  await seeded();
  const runs = await loadRunEndings(PROJECT_ID, RUNS);
  assert.equal(runs.get("trace-reasoned")?.calls[0]?.reasoningTokens, 512);
  assert.equal(runs.get("trace-empty")?.calls[0]?.reasoningTokens, null);
});

test("an empty or all-reasoning answer is empty_answer, written as a rule's cause; a visible answer or no usage is not", async () => {
  const { client, db } = await seeded();
  const runs = await loadRunEndings(PROJECT_ID, RUNS);
  const endingsRead = endingsReadOf([...runs.values()].map((run) => run.calls));
  const turns = RUNS.map((runId) => ({ turnId: randomUUID(), sessionId: SESSION, runId }));
  const read = await readEndings(turns, { projectId: PROJECT_ID, runs, endingsRead });
  const causeOf = new Map(turns.map((turn) => [turn.runId, read.byTurn.get(turn.turnId)]));
  assert.equal(causeOf.get("trace-empty"), "empty_answer");
  assert.equal(causeOf.get("trace-reasoned"), "empty_answer");
  // No call of the run counts output: the export may write 0 for no usage.
  assert.equal(causeOf.get("trace-zeros"), undefined);
  assert.equal(read.doubts.get(turns[1]!.turnId), "empty_answer");
  assert.equal(causeOf.get("trace-answered"), undefined);
  assert.equal(causeOf.get("trace-no-usage"), undefined);

  const turnId = turns[0]!.turnId;
  const at = new Date(AT).toISOString();
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
     values ($1, $2, $3, 'otlp:trace-empty', 'otlp', 'otlp', 'closed', $4, $4, $4)`,
    [turnId, PROJECT_ID, SESSION, at],
  );
  await client.query(
    `insert into trace_turn_outcomes (turn_id, project_id, session_id, started_at, ended_at, rule_version)
     values ($1, $2, $3, $4, $4, 1)`,
    [turnId, PROJECT_ID, SESSION, at],
  );
  await writeTurnResults(
    PROJECT_ID,
    [{ turnId, result: "failed", source: "rule", cause: "empty_answer" }],
    db,
  );
  const row = await client.query<{ result: string; cause: string; cause_source: string }>(
    `select result, cause, cause_source from trace_turn_outcomes where turn_id = $1`,
    [turnId],
  );
  assert.deepEqual(row.rows[0], { result: "failed", cause: "empty_answer", cause_source: "rule" });
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
