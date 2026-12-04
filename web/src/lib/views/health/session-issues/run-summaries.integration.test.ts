import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  type Db,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { readProblemsPage } from "./page-load";
import { DEFAULT_PROBLEMS_QUERY } from "./paths";
import { readRunSummaries, runCompletionOf } from "./run-summaries";

/**
 * The runs the "Ended without an answer" rule reads, against a real schema:
 * each run with what task completion stored for its task, and the page that
 * leaves out a run whose task was completed anyway.
 */

const NOW = new Date(Date.UTC(2026, 10, 9, 12));
const HOUR = 3_600_000;
const RUNS = 80;
const LIMIT_MS = 45_000;

/** Every fourth run ends without an answer. Of those, every fourth had its task completed anyway, and every fourth was not read. */
const cut = (i: number) => i % 4 === 0;
const stored = (i: number): string | null => {
  if (!cut(i)) return "completed";
  if (i % 16 === 0) return "completed_after_friction";
  if (i % 16 === 4) return null;
  return i % 16 === 8 ? "unknown" : "not_completed";
};
const startOf = (i: number) => NOW.getTime() - (RUNS - i) * HOUR;
const durationOf = (i: number) => (cut(i) ? LIMIT_MS + (i % 3) * 40 : 6_000 + (i % 7) * 900);

let database: Promise<{ client: PGlite; db: Db }> | null = null;

function seeded(): Promise<{ client: PGlite; db: Db }> {
  database ??= (async () => {
    const { client, db } = await setupDb();
    for (let i = 0; i < RUNS; i += 1) {
      const traceId = `trace-${i}`;
      const sessionId = `ses-${i % 11}`;
      const at = new Date(startOf(i)).toISOString();
      const end = new Date(startOf(i) + durationOf(i)).toISOString();
      await client.query(
        `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, session_id, spans_max_received_at)
         values ($1, $2, $3, $4, false, 900, 40, 0, $5, $3)`,
        [PROJECT_ID, traceId, at, durationOf(i), sessionId],
      );
      const event = (
        type: string,
        offsetMs: number,
        toolId: string | null,
        tokens: number | null,
        payload: Record<string, unknown>,
      ) =>
        client.query(
          `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, tool_id, took_ms, trace_id, input_tokens, output_tokens, payload)
           values ($1, $2, $3, $4, $5, $5, $6, $7, 300, $8, $9, $9, $10::jsonb)`,
          [
            randomUUID(),
            PROJECT_ID,
            type,
            sessionId,
            new Date(startOf(i) + offsetMs).toISOString(),
            randomUUID(),
            toolId,
            traceId,
            tokens,
            JSON.stringify(payload),
          ],
        );
      await event("otlp_model_call", 0, null, 60, { model: "m", finish_reason: "tool-calls" });
      await event("invoke_end", 500, "read_file", null, {});
      await event("invoke_end", 1_500, "list_files", null, {});
      // The last model call answers, or reports nothing: it was cut off.
      await event(
        "otlp_model_call",
        durationOf(i) - 100,
        null,
        cut(i) ? null : 80,
        cut(i) ? { model: "m" } : { model: "m", finish_reason: "stop" },
      );
      const result = stored(i);
      if (result === null) continue;
      const turnId = randomUUID();
      await client.query(
        `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
         values ($1, $2, $3, $4, 'otlp', 'otlp', 'closed', $5, $6, $6)`,
        [turnId, PROJECT_ID, sessionId, `otlp:${traceId}`, at, end],
      );
      await client.query(
        `insert into trace_task_outcomes (project_id, task_id, session_id, turn_ids, started_at, ended_at, goal_source, tier, result, result_source, rule_version)
         values ($1, $2, $3, $4::uuid[], $5, $6, 'ask', 'rules', $7, 'rules', 1)`,
        [PROJECT_ID, turnId, sessionId, `{${turnId}}`, at, end, result],
      );
    }
    return { client, db };
  })();
  return database;
}

const window = { from: new Date(NOW.getTime() - 30 * 24 * HOUR), to: NOW };

test("a task's stored result reads as completed, not completed or unknown; no task reads as not read", () => {
  assert.equal(runCompletionOf("completed"), "completed");
  assert.equal(runCompletionOf("completed_after_friction"), "completed");
  assert.equal(runCompletionOf("not_completed"), "not_completed");
  assert.equal(runCompletionOf("unknown"), "unknown");
  assert.equal(runCompletionOf(null), null);
});

test("each run of the window comes back with how long it took and what task completion says of its task", async () => {
  const { db } = await seeded();
  const runs = await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, window);
  assert.equal(runs.length, RUNS);
  assert.equal(runs[0]!.traceId, `trace-${RUNS - 1}`, "newest first");
  for (const run of runs) {
    const i = Number(run.traceId.slice("trace-".length));
    assert.equal(run.at, startOf(i));
    assert.equal(run.durationMs, durationOf(i));
    assert.equal(run.completion, runCompletionOf(stored(i)), run.traceId);
  }
  const week = { from: new Date(NOW.getTime() - 10 * HOUR), to: NOW };
  assert.equal((await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, week)).length, 10);
  assert.equal(
    (await readRunSummaries(db as unknown as BoundReadDb, PROJECT_ID, window, 7)).length,
    7,
  );
});

test("the page counts a run without an answer only when its task was not completed, and says the split", async () => {
  const { db } = await seeded();
  const page = await readProblemsPage(db as unknown as BoundReadDb, {
    projectId: PROJECT_ID,
    query: { ...DEFAULT_PROBLEMS_QUERY, days: 30 },
    now: NOW,
  });
  const issue = page.list.rows.find((row) => row.kind === "run_no_answer");
  assert.ok(issue, "listed");
  const all = Array.from({ length: RUNS }, (_, i) => i).filter(cut);
  const completed = all.filter((i) => runCompletionOf(stored(i)) === "completed").length;
  assert.equal(issue.occurrences, all.length - completed);
  assert.equal(issue.metrics.noAnswerRuns, all.length);
  assert.equal(issue.metrics.completedAnyway, completed);
  assert.equal(issue.metrics.notCompleted, all.filter((i) => stored(i) === "not_completed").length);
  assert.equal(issue.metrics.completionUnknown, all.filter((i) => stored(i) === "unknown").length);
  assert.equal(issue.metrics.completionNotRead, all.filter((i) => stored(i) === null).length);
  assert.equal(issue.metrics.completionRead, true);
  assert.equal(issue.metrics.limitMs, LIMIT_MS);
  assert.equal(issue.group, "errors");
});

test.after(async () => {
  if (database) await (await database).client.close();
});
