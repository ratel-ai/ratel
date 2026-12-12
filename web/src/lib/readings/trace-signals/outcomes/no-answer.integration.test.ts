import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  loadRunEndings,
  writeTurnResults,
} from "@/lib/readings/trace-signals/outcomes/run-queries";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The no-answer reading against a real schema: each run's model calls with
 * how they ended and whether the run's summary holds an error, and the
 * `no_answer` cause kept as a rule's cause, so the next reading replaces it.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");

let database: Promise<{ client: PGlite; db: Db }> | null = null;

async function modelCall(
  client: PGlite,
  traceId: string,
  offsetMs: number,
  fields: { tokens: number | null; finishReason?: string; error?: string },
) {
  await client.query(
    `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, trace_id, output_tokens, error_message, payload)
     values ($1, $2, 'otlp_model_call', 'ses-1', $3, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      randomUUID(),
      PROJECT_ID,
      new Date(AT + offsetMs).toISOString(),
      randomUUID(),
      traceId,
      fields.tokens,
      fields.error ?? null,
      JSON.stringify(fields.finishReason ? { finish_reason: fields.finishReason } : {}),
    ],
  );
}

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    // trace-cut: asked for tools, then its last call reported nothing. trace-failed: the same, with an error on the run.
    for (const traceId of ["trace-cut", "trace-failed"]) {
      await modelCall(client, traceId, 0, { tokens: 40, finishReason: "tool-calls" });
      await modelCall(client, traceId, 9_000, { tokens: null });
    }
    await modelCall(client, "trace-errored-call", 0, { tokens: null, error: "rate limited" });
    for (const [traceId, failed] of [
      ["trace-cut", false],
      ["trace-failed", true],
    ] as const)
      await client.query(
        `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, session_id, spans_max_received_at)
         values ($1, $2, $3, 9000, $4, 900, 40, 0, 'ses-1', $3)`,
        [PROJECT_ID, traceId, new Date(AT).toISOString(), failed],
      );
    return { client, db };
  })();
  return database;
}

test("each run comes back with its model calls in full and whether it holds an error; a run with no model call is absent", async () => {
  const { db } = await seeded();
  const runs = await loadRunEndings(
    PROJECT_ID,
    ["trace-cut", "trace-failed", "trace-errored-call", "trace-none"],
    db,
  );
  assert.deepEqual([...runs.keys()].sort(), ["trace-cut", "trace-errored-call", "trace-failed"]);
  const cut = runs.get("trace-cut")!;
  assert.equal(cut.failed, false);
  assert.deepEqual(
    [...cut.calls].sort((a, b) => a.at - b.at),
    [
      { at: AT, finishReason: "tool-calls", outputTokens: 40, failed: false },
      { at: AT + 9_000, finishReason: null, outputTokens: null, failed: false },
    ],
  );
  assert.equal(runs.get("trace-failed")!.failed, true);
  assert.equal(runs.get("trace-errored-call")!.calls[0]!.failed, true);
});

test("no_answer is written as a rule's cause; the false_success the fusion finds stays a model's", async () => {
  const { client, db } = await seeded();
  const turn = async () => {
    const id = randomUUID();
    const at = new Date(AT).toISOString();
    await client.query(
      `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
       values ($1, $2, 'ses-1', $3, 'otlp', 'otlp', 'closed', $4, $4, $4)`,
      [id, PROJECT_ID, `otlp:${id}`, at],
    );
    await client.query(
      `insert into trace_turn_outcomes (turn_id, project_id, session_id, started_at, ended_at, rule_version)
       values ($1, $2, 'ses-1', $3, $3, 1)`,
      [id, PROJECT_ID, at],
    );
    return id;
  };
  const cut = await turn();
  const claimed = await turn();
  await writeTurnResults(
    PROJECT_ID,
    [
      { turnId: cut, result: "failed", source: "rule", cause: "no_answer" },
      { turnId: claimed, result: "failed", source: "model", cause: "false_success" },
    ],
    db,
  );
  const rows = await client.query<{ turn_id: string; cause: string; cause_source: string }>(
    `select turn_id, cause, cause_source from trace_turn_outcomes where turn_id = any($1::uuid[])`,
    [[cut, claimed]],
  );
  const byTurn = new Map(rows.rows.map((row) => [row.turn_id, [row.cause, row.cause_source]]));
  assert.deepEqual(byTurn.get(cut), ["no_answer", "rule"]);
  assert.deepEqual(byTurn.get(claimed), ["false_success", "model"]);
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
