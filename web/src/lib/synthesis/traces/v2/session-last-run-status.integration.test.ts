import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { SessionsDb } from "@/lib/synthesis/traces-sessions/cursor";
import { getSessionsAggregate } from "@/lib/synthesis/traces-sessions/tab-aggregates";
import { listSessionList } from "./sessions-list";

/**
 * RAT-2125: under `unifiedRunStatus` a session's failure follows its last run, not any error
 * inside it. Seeded, all closed and quiet by NOW:
 * - recovered: run 1 failed, then run 2 completed (both have an error span): Completed.
 * - ends-failed: run 3 completed, then run 4 failed: Failed.
 * - legacy-root: its run's summary predates run_failed, its root span failed: Failed.
 * - legacy-clean: predates run_failed, root fine, an error span inside: Completed.
 * - no-trace-failed: no trace; its last turn has error steps: Failed.
 * - no-trace-recovered: no trace; an earlier turn had error steps, the last none: Completed.
 * - step-trace: a runtime-lane turn whose step's event carries failed run 7: Failed.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-11-02T09:00:00.000Z");
const NOW = new Date(T0 + 3_600_000);
const WINDOW = { since: new Date(T0 - 3_600_000), until: new Date(T0 + 3_600_000) };

const FAILED_BY_LAST_RUN = ["ends-failed", "legacy-root", "no-trace-failed", "step-trace"];

test("with the switch, a session is Failed only when its last run failed", async () => {
  const { client, db } = await seeded();
  try {
    const { items } = await listSessionList(
      PROJECT_ID,
      { filter: "all", now: NOW, unifiedRunStatus: true },
      db,
    );
    assert.deepEqual(Object.fromEntries(items.map((row) => [row.id, row.status])), {
      recovered: "completed",
      "ends-failed": "failed",
      "legacy-root": "failed",
      "legacy-clean": "completed",
      "no-trace-failed": "failed",
      "no-trace-recovered": "completed",
      "step-trace": "failed",
    });
  } finally {
    await client.close();
  }
});

test("with the switch, the Failed filter and the summary count follow the same rule", async () => {
  const { client, db } = await seeded();
  try {
    const failed = await listSessionList(
      PROJECT_ID,
      { filter: "failed", now: NOW, unifiedRunStatus: true },
      db,
    );
    assert.deepEqual(failed.items.map((row) => row.id).sort(), [...FAILED_BY_LAST_RUN].sort());
    const aggregate = await getSessionsAggregate(
      PROJECT_ID,
      { ...WINDOW, volumeBucket: "day", unifiedRunStatus: true },
      db,
    );
    assert.equal(aggregate.count, 7);
    assert.equal(aggregate.failed, FAILED_BY_LAST_RUN.length);
  } finally {
    await client.close();
  }
});

test("without the switch, any error step or error span still fails the session", async () => {
  const { client, db } = await seeded();
  try {
    const { items } = await listSessionList(PROJECT_ID, { filter: "all", now: NOW }, db);
    assert.deepEqual(Object.fromEntries(items.map((row) => [row.id, row.status])), {
      recovered: "failed",
      "ends-failed": "failed",
      "legacy-root": "failed",
      "legacy-clean": "failed",
      "no-trace-failed": "failed",
      "no-trace-recovered": "failed",
      "step-trace": "completed",
    });
  } finally {
    await client.close();
  }
});

async function seeded(): Promise<{
  client: Awaited<ReturnType<typeof createMigratedPGlite>>;
  db: SessionsDb;
}> {
  const client = await createMigratedPGlite();
  const db = drizzle(client, { schema }) as unknown as SessionsDb;
  const turn = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const row = (id: number, session: string, key: string, start: number, errors = 0) => {
    const otlp = key.startsWith("otlp:");
    return `('${turn(id)}', '${PROJECT_ID}', '${session}', '${key}', '${otlp ? "otlp" : "declared"}', '${otlp ? "otlp" : "runtime"}', 'closed', '${iso(start)}', '${iso(start + 100)}', '${iso(start + 100)}', ${errors})`;
  };
  const summary = (
    trace: number,
    start: number,
    hasError: boolean,
    rootError: boolean | null,
    runFailed: boolean | null,
  ) =>
    `('${PROJECT_ID}', '${traceId(trace)}', '${iso(start)}', 100, ${hasError}, ${rootError}, ${runFailed}, 1, 1, 0.001, '${iso(start)}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, error_count) values
      ${[
        row(1, "recovered", `otlp:${traceId(1)}`, 0),
        row(2, "recovered", `otlp:${traceId(2)}`, 10_000),
        row(3, "ends-failed", `otlp:${traceId(3)}`, 20_000),
        row(4, "ends-failed", `otlp:${traceId(4)}`, 30_000),
        row(5, "legacy-root", `otlp:${traceId(5)}`, 40_000),
        row(6, "legacy-clean", `otlp:${traceId(6)}`, 50_000),
        row(7, "no-trace-failed", "declared:a", 60_000),
        row(8, "no-trace-failed", "declared:b", 70_000, 2),
        row(9, "no-trace-recovered", "declared:c", 80_000, 3),
        row(10, "no-trace-recovered", "declared:d", 90_000),
        row(11, "step-trace", "declared:e", 100_000),
      ].join(",\n      ")};
    insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error, root_error, run_failed, input_tokens, output_tokens, cost_usd, spans_max_received_at) values
      ${[
        summary(1, 0, true, true, true),
        summary(2, 10_000, true, false, false),
        summary(3, 20_000, false, false, false),
        summary(4, 30_000, true, false, true),
        summary(5, 40_000, true, true, null),
        summary(6, 50_000, true, null, null),
        summary(7, 100_000, false, false, true),
      ].join(",\n      ")};
    insert into trace_events (id, project_id, type, client_event_id, trace_id, occurred_at, payload) values
      ('44444444-4444-4444-8444-444444444441', '${PROJECT_ID}', 'search', 'c1', '${traceId(7)}', '${iso(100_010)}', '{}');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${turn(11)}', '${PROJECT_ID}', 1, 'search', 'search', '44444444-4444-4444-8444-444444444441', '${iso(100_010)}', '${iso(100_010)}');
  `);
  return { client, db };
}

function iso(offset: number): string {
  return new Date(T0 + offset).toISOString();
}

function traceId(n: number): string {
  return n.toString(16).padStart(32, "0");
}
