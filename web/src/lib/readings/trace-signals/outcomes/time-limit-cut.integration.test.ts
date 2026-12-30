import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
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
 * `time_limit_cut` against a real schema: each run's span (start, length, last
 * activity, an open tool call counted as working to the end) loaded with its
 * model calls, the window rule run over them, and the cause written as a rule's.
 */

const AT = Date.parse("2026-09-01T09:00:00Z");
const LIMIT = 600_000;
const SESSION = "ses-limit";

let database: Promise<{ client: PGlite; db: Db }> | null = null;

const USUAL = Array.from({ length: 50 }, (_, i) => `trace-usual-${i}`);
/** Cut while a tool call they started had not ended. */
const CUT = Array.from({ length: 12 }, (_, i) => `trace-cut-${i}`);
/** At the limit, but idle for its last five minutes. */
const IDLE = "trace-idle";

const startOf = (i: number) => AT + i * 1_000_000;

function event(traceId: string, at: number, fields: Record<string, unknown>) {
  return {
    id: randomUUID(),
    projectId: PROJECT_ID,
    sessionId: SESSION,
    occurredAt: new Date(at),
    receivedAt: new Date(at),
    clientEventId: randomUUID(),
    traceId,
    ...fields,
  } as Parameters<typeof seedTraceEvents>[0][number];
}

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    const runs = [...USUAL, ...CUT, IDLE];
    const events = runs.flatMap((traceId, i) => {
      const start = startOf(i);
      if (traceId.startsWith("trace-usual")) {
        const invocationId = randomUUID();
        return [
          event(traceId, start + 1_000, { type: "invoke_start", toolId: "browse", invocationId }),
          event(traceId, start + 1_000, {
            type: "invoke_end",
            toolId: "browse",
            invocationId,
            tookMs: 4_000,
          }),
          event(traceId, start + 15_000, {
            type: "otlp_model_call",
            outputTokens: 60,
            payload: { finish_reason: "stop" },
          }),
        ];
      }
      // Their last model call sent no output count: the limit stopped it before it answered.
      const model = event(traceId, start + 1_000, {
        type: "otlp_model_call",
        outputTokens: null,
        payload: {},
      });
      // The cut runs start a call two minutes before the limit that never ends; the idle run's last ends five minutes before it.
      const call =
        traceId === IDLE
          ? event(traceId, start + LIMIT - 310_000, {
              type: "invoke_end",
              toolId: "browse",
              invocationId: randomUUID(),
              tookMs: 10_000,
            })
          : event(traceId, start + LIMIT - 120_000, {
              type: "invoke_start",
              toolId: "browse",
              invocationId: randomUUID(),
            });
      return [model, call];
    });
    await seedTraceEvents(events);
    await seedTraceSummaries(
      runs.map((traceId, i) => ({
        projectId: PROJECT_ID,
        traceId,
        startedAt: new Date(startOf(i)),
        durationMs: traceId.startsWith("trace-usual") ? 20_000 : LIMIT,
        hasError: false,
        inputTokens: 900,
        outputTokens: 60,
        costUsd: "0",
        sessionId: SESSION,
        spansMaxReceivedAt: new Date(startOf(i)),
      })),
    );
    return { client, db };
  })();
  return database;
}

test("each run's span: an open tool call is working to the run's end, a closed one ends with its time", async () => {
  await seeded();
  const runs = await loadRunEndings(PROJECT_ID, [CUT[0]!, IDLE, USUAL[0]!]);
  const cutIndex = USUAL.length;
  assert.deepEqual(runs.get(CUT[0]!)?.span, {
    at: startOf(cutIndex),
    durationMs: LIMIT,
    lastActiveAt: startOf(cutIndex) + LIMIT,
  });
  const idleIndex = USUAL.length + CUT.length;
  assert.equal(runs.get(IDLE)?.span?.lastActiveAt, startOf(idleIndex) + LIMIT - 300_000);
  assert.equal(runs.get(USUAL[0]!)?.span?.lastActiveAt, startOf(0) + 15_000);
});

test("the runs cut at the limit are time_limit_cut, written as a rule's cause; the idle run and the usual runs are not", async () => {
  const { client, db } = await seeded();
  const ids = [...USUAL, ...CUT, IDLE];
  const runs = await loadRunEndings(PROJECT_ID, ids);
  const endingsRead = endingsReadOf([...runs.values()].map((run) => run.calls));
  const turns = ids.map((runId) => ({ turnId: randomUUID(), sessionId: SESSION, runId }));
  const read = await readEndings(turns, { projectId: PROJECT_ID, runs, endingsRead });
  const cutTurns = turns.filter((turn) => read.byTurn.get(turn.turnId) === "time_limit_cut");
  assert.deepEqual(cutTurns.map((turn) => turn.runId).sort(), [...CUT].sort());
  assert.equal(read.turns.time_limit_cut, 12);

  const turnId = cutTurns[0]!.turnId;
  const at = new Date(AT).toISOString();
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
     values ($1, $2, $3, $4, 'otlp', 'otlp', 'closed', $5, $5, $5)`,
    [turnId, PROJECT_ID, SESSION, `otlp:${cutTurns[0]!.runId}`, at],
  );
  await client.query(
    `insert into trace_turn_outcomes (turn_id, project_id, session_id, started_at, ended_at, rule_version)
     values ($1, $2, $3, $4, $4, 1)`,
    [turnId, PROJECT_ID, SESSION, at],
  );
  await writeTurnResults(
    PROJECT_ID,
    [{ turnId, result: "failed", source: "rule", cause: "time_limit_cut" }],
    db,
  );
  const row = await client.query<{ result: string; cause: string; cause_source: string }>(
    `select result, cause, cause_source from trace_turn_outcomes where turn_id = $1`,
    [turnId],
  );
  assert.deepEqual(row.rows[0], {
    result: "failed",
    cause: "time_limit_cut",
    cause_source: "rule",
  });
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
