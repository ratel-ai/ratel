import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { StepDraft } from "@/lib/ledger/types";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { readEndings } from "@/lib/readings/trace-signals/outcomes/endings";
import { loopOfSteps } from "@/lib/readings/trace-signals/outcomes/endings/looped-out";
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
 * `looped_out` against a real schema: the runs' model calls loaded as the
 * reading loads them, every reader run over the turns, and the cause written
 * as a rule's. A run capped inside its loop is read; a run that left the loop
 * and a run that answered after it are not.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");

let database: Promise<{ client: PGlite; db: Db }> | null = null;

async function modelCall(traceId: string, offsetMs: number, finishReason: string) {
  const at = new Date(AT + offsetMs);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: "ses-loop",
      occurredAt: at,
      receivedAt: at,
      clientEventId: randomUUID(),
      traceId,
      outputTokens: 30,
      errorMessage: null,
      payload: { finish_reason: finishReason },
    },
  ]);
}

const RUNS = ["trace-capped", "trace-left", "trace-answered"];

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    for (const traceId of RUNS) {
      // Asked for a tool before each of the six calls (a second apart, from 0 s).
      for (let i = 0; i < 6; i += 1) await modelCall(traceId, i * 1_000 - 500, "tool_calls");
      await seedTraceSummaries([
        {
          projectId: PROJECT_ID,
          traceId,
          startedAt: new Date(AT),
          durationMs: 9000,
          hasError: false,
          inputTokens: 900,
          outputTokens: 180,
          costUsd: "0",
          sessionId: "ses-loop",
          spansMaxReceivedAt: new Date(AT),
        },
      ]);
    }
    // trace-answered: the model answered after the loop's last call.
    await modelCall("trace-answered", 8_000, "stop");
    // trace-left: one more ask, for the call that took it out of the loop.
    await modelCall("trace-left", 5_500, "tool_calls");
    return { client, db };
  })();
  return database;
}

const step = (ordinal: number, toolId: string): StepDraft =>
  ({
    ordinal,
    kind: "invoke",
    targetId: toolId,
    targetType: "tool",
    occurredAt: new Date(AT + ordinal * 1_000),
    outcome: "ok",
    tookMs: 100,
  }) as StepDraft;

const LOOP = ["plan", "search", "search", "search", "search", "search"].map((tool, i) =>
  step(i, tool),
);

test("a run capped inside its loop is looped_out, written as a rule's cause; a loop left or answered is not read", async () => {
  const { client, db } = await seeded();
  const turns = [
    { turnId: randomUUID(), runId: "trace-capped", steps: LOOP },
    { turnId: randomUUID(), runId: "trace-left", steps: [...LOOP, step(6, "save")] },
    { turnId: randomUUID(), runId: "trace-answered", steps: LOOP },
  ];
  const runs = await loadRunEndings(PROJECT_ID, RUNS);
  const endingsRead = endingsReadOf([...runs.values()].map((run) => run.calls));
  const read = await readEndings(
    turns.map(({ turnId, runId, steps }) => ({
      turnId,
      sessionId: "ses-loop",
      runId,
      loop: loopOfSteps(steps),
    })),
    { projectId: PROJECT_ID, runs, endingsRead },
  );
  const [capped, left, answered] = turns.map((turn) => turn.turnId);
  assert.equal(read.byTurn.get(capped!), "looped_out");
  assert.equal(read.byTurn.has(left!), false);
  assert.equal(read.byTurn.has(answered!), false);
  assert.equal(read.turns.looped_out, 1);

  const at = new Date(AT).toISOString();
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
     values ($1, $2, 'ses-loop', 'otlp:trace-capped', 'otlp', 'otlp', 'closed', $3, $3, $3)`,
    [capped, PROJECT_ID, at],
  );
  await client.query(
    `insert into trace_turn_outcomes (turn_id, project_id, session_id, started_at, ended_at, rule_version)
     values ($1, $2, 'ses-loop', $3, $3, 1)`,
    [capped, PROJECT_ID, at],
  );
  await writeTurnResults(
    PROJECT_ID,
    [{ turnId: capped!, result: "failed", source: "rule", cause: "looped_out" }],
    db,
  );
  const row = await client.query<{ result: string; cause: string; cause_source: string }>(
    `select result, cause, cause_source from trace_turn_outcomes where turn_id = $1`,
    [capped],
  );
  assert.deepEqual(row.rows[0], { result: "failed", cause: "looped_out", cause_source: "rule" });
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
