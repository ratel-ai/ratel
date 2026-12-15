import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import type { TraceSummaryRow } from "@/lib/synthesis/traces/clickhouse-write";
import { readProblemsPage } from "./page-load";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";
import { readRunSummaries } from "./run-summaries";

/**
 * The runs the "Ended without an answer" rule reads, against a real schema:
 * each run with how long it took and whether it ended on an error, and the
 * page that lists the runs cut off without an error.
 */

const NOW = new Date(Date.UTC(2026, 10, 9, 12));
const HOUR = 3_600_000;
const RUNS = 80;
const LIMIT_MS = 45_000;

/** Every fourth run ends without an answer; of those, every fourth also ended on an error. */
const cut = (i: number) => i % 4 === 0;
const failed = (i: number) => i % 16 === 0;
const taskOf = (i: number) => (i % 2 === 0 ? `task-${i % 3}` : null);
const startOf = (i: number) => NOW.getTime() - (RUNS - i) * HOUR;
const durationOf = (i: number) => (cut(i) ? LIMIT_MS + (i % 3) * 40 : 6_000 + (i % 7) * 900);

let database: Promise<{ client: PGlite; db: Db }> | null = null;

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    const summaries: TraceSummaryRow[] = [];
    const events: BuildableTraceEvent[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const traceId = `trace-${i}`;
      const sessionId = `ses-${i % 11}`;
      const at = new Date(startOf(i)).toISOString();
      summaries.push({
        projectId: PROJECT_ID,
        traceId,
        startedAt: new Date(at),
        durationMs: durationOf(i),
        hasError: failed(i),
        inputTokens: 900,
        outputTokens: 40,
        costUsd: "0",
        sessionId,
        spansMaxReceivedAt: new Date(at),
      });
      // Every other run is one of a task: its own turn says which.
      if (taskOf(i))
        await client.query(
          `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, started_at, ended_at, last_received_at, workflow_id)
           values ($1, $2, $3, 'otlp', 'otlp', $4, $4, $4, $5)`,
          [PROJECT_ID, sessionId, `otlp:${traceId}`, at, taskOf(i)],
        );
      const event = (
        type: string,
        offsetMs: number,
        toolId: string | null,
        tokens: number | null,
        payload: Record<string, unknown>,
      ) => {
        const time = new Date(startOf(i) + offsetMs);
        events.push({
          id: randomUUID(),
          projectId: PROJECT_ID,
          type,
          sessionId,
          occurredAt: time,
          receivedAt: time,
          clientEventId: randomUUID(),
          toolId,
          tookMs: 300,
          traceId,
          inputTokens: tokens,
          outputTokens: tokens,
          payload,
        });
      };
      event("otlp_model_call", 0, null, 60, { model: "m", finish_reason: "tool-calls" });
      event("invoke_end", 500, "read_file", null, {});
      event("invoke_end", 1_500, "list_files", null, {});
      // The last model call answers, or reports nothing: it was cut off.
      event(
        "otlp_model_call",
        durationOf(i) - 100,
        null,
        cut(i) ? null : 80,
        cut(i) ? { model: "m" } : { model: "m", finish_reason: "stop" },
      );
    }
    await seedTraceSummaries(summaries);
    await seedTraceEvents(events);
    return { client, db };
  })();
  return database;
}

const window = { from: new Date(NOW.getTime() - 30 * 24 * HOUR), to: NOW };

test("each run of the window comes back with how long it took, whether it ended on an error, and its task", async () => {
  const { db } = await seeded();
  const runs = await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, window);
  assert.equal(runs.length, RUNS);
  assert.equal(runs[0]!.traceId, `trace-${RUNS - 1}`, "newest first");
  for (const run of runs) {
    const i = Number(run.traceId.slice("trace-".length));
    assert.equal(run.at, startOf(i));
    assert.equal(run.durationMs, durationOf(i));
    assert.equal(run.failed, failed(i), run.traceId);
    assert.equal(run.task, taskOf(i), run.traceId);
  }
  const week = { from: new Date(NOW.getTime() - 10 * HOUR), to: NOW };
  assert.equal((await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, week)).length, 10);
  assert.equal(
    (await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, window, 7)).length,
    7,
  );
});

test("the page lists the runs cut off without an error", async () => {
  const { db } = await seeded();
  const page = await readProblemsPage(db as unknown as BoundReadDb, {
    projectId: PROJECT_ID,
    query: { ...DEFAULT_PROBLEMS_QUERY, days: 30 },
    now: NOW,
  });
  const issue = page.list.rows.find((row) => row.kind === "run_no_answer");
  assert.ok(issue, "listed");
  const counted = Array.from({ length: RUNS }, (_, i) => i).filter((i) => cut(i) && !failed(i));
  assert.equal(issue.occurrences, counted.length);
  assert.equal(issue.metrics.noAnswerRuns, counted.length);
  assert.equal(issue.metrics.endingsRead, "finish_reason");
  assert.equal(issue.metrics.limitMs, LIMIT_MS);
  assert.equal(issue.group, "errors");
});

// Opened in `before`, so the tests share it: a database a test opens is given back when that test ends.
test.before(() => seeded());

test.after(async () => {
  if (database) await (await database).client.close();
});
