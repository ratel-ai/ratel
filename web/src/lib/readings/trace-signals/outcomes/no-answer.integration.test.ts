import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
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
  traceId: string,
  offsetMs: number,
  fields: { tokens: number | null; finishReason?: string; error?: string },
) {
  const at = new Date(AT + offsetMs);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: "ses-1",
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      outputTokens: fields.tokens,
      errorMessage: fields.error ?? null,
      payload: fields.finishReason ? { finish_reason: fields.finishReason } : {},
    },
  ]);
}

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    // trace-cut: asked for tools, then its last call reported nothing. trace-failed: the same, with an error on the run.
    for (const traceId of ["trace-cut", "trace-failed"]) {
      await modelCall(traceId, 0, { tokens: 40, finishReason: "tool-calls" });
      await modelCall(traceId, 9_000, { tokens: null });
    }
    await modelCall("trace-errored-call", 0, { tokens: null, error: "rate limited" });
    for (const [traceId, failed] of [
      ["trace-cut", false],
      ["trace-failed", true],
    ] as const)
      await seedTraceSummaries([
        {
          projectId: PROJECT_ID,
          traceId,
          startedAt: new Date(AT),
          durationMs: 9000,
          hasError: failed,
          inputTokens: 900,
          outputTokens: 40,
          costUsd: "0",
          sessionId: "ses-1",
          spansMaxReceivedAt: new Date(AT),
        },
      ]);
    return { client, db };
  })();
  return database;
}

test("each run comes back with its model calls in full and whether it holds an error; a run with no model call is absent", async () => {
  await seeded();
  const runs = await loadRunEndings(PROJECT_ID, [
    "trace-cut",
    "trace-failed",
    "trace-errored-call",
    "trace-none",
  ]);
  assert.deepEqual([...runs.keys()].sort(), ["trace-cut", "trace-errored-call", "trace-failed"]);
  const cut = runs.get("trace-cut")!;
  assert.equal(cut.failed, false);
  assert.deepEqual(
    [...cut.calls].sort((a, b) => a.at - b.at),
    [
      {
        at: AT,
        finishReason: "tool-calls",
        outputTokens: 40,
        failed: false,
        reasoningTokens: null,
        tookMs: null,
      },
      {
        at: AT + 9_000,
        finishReason: null,
        outputTokens: null,
        failed: false,
        reasoningTokens: null,
        tookMs: null,
      },
    ],
  );
  assert.equal(runs.get("trace-failed")!.failed, true);
  assert.equal(runs.get("trace-errored-call")!.calls[0]!.failed, true);
});

test("no_answer and answer_cut are written as a rule's cause; the false_success the fusion finds stays a model's", async () => {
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
  const limit = await turn();
  const claimed = await turn();
  await writeTurnResults(
    PROJECT_ID,
    [
      { turnId: cut, result: "failed", source: "rule", cause: "no_answer" },
      { turnId: limit, result: "failed", source: "rule", cause: "answer_cut" },
      { turnId: claimed, result: "failed", source: "model", cause: "false_success" },
    ],
    db,
  );
  const rows = await client.query<{ turn_id: string; cause: string; cause_source: string }>(
    `select turn_id, cause, cause_source from trace_turn_outcomes where turn_id = any($1::uuid[])`,
    [[cut, limit, claimed]],
  );
  const byTurn = new Map(rows.rows.map((row) => [row.turn_id, [row.cause, row.cause_source]]));
  assert.deepEqual(byTurn.get(cut), ["no_answer", "rule"]);
  assert.deepEqual(byTurn.get(limit), ["answer_cut", "rule"]);
  assert.deepEqual(byTurn.get(claimed), ["false_success", "model"]);
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
