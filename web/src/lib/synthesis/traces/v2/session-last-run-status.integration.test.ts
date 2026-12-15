import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { SessionsDb } from "@/lib/synthesis/traces-sessions/cursor";
import { getSessionsAggregate } from "@/lib/synthesis/traces-sessions/tab-aggregates";
import { listSessionList } from "./sessions-list";

/**
 * RAT-2130: a session's failure follows its last run, not any error inside it. Seeded, all closed and quiet by NOW:
 * - recovered: run 1 failed, then run 2 completed (both have an error span): Completed.
 * - ends-failed: run 3 completed, then run 4 failed: Failed.
 * - legacy-root: its run's summary predates run_failed, its root span failed: Failed.
 * - legacy-clean: predates run_failed, root fine, an error span inside: Completed.
 * - no-trace-failed: no trace; its last turn has error steps: Failed.
 * - no-trace-recovered: no trace; an earlier turn had error steps, the last none: Completed.
 * - step-trace: a runtime-lane turn whose step's event carries failed run 7: Failed.
 * The summaries and the event are in ClickHouse, the turns in Postgres.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-11-02T09:00:00.000Z");
const NOW = new Date(T0 + 3_600_000);
const WINDOW = { since: new Date(T0 - 3_600_000), until: new Date(T0 + 3_600_000) };

const FAILED_BY_LAST_RUN = ["ends-failed", "legacy-root", "no-trace-failed", "step-trace"];

test("a session is Failed only when its last run failed", async () => {
  const { client, db } = await seeded();
  try {
    const { items } = await listSessionList(PROJECT_ID, { filter: "all", now: NOW }, db);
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

test("the Failed filter and the summary count follow the same rule", async () => {
  const { client, db } = await seeded();
  try {
    const failed = await listSessionList(PROJECT_ID, { filter: "failed", now: NOW }, db);
    assert.deepEqual(failed.items.map((row) => row.id).sort(), [...FAILED_BY_LAST_RUN].sort());
    const aggregate = await getSessionsAggregate(
      PROJECT_ID,
      { ...WINDOW, volumeBucket: "day" },
      db,
    );
    assert.equal(aggregate.count, 7);
    assert.equal(aggregate.failed, FAILED_BY_LAST_RUN.length);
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
  ) => ({
    projectId: PROJECT_ID,
    traceId: traceId(trace),
    startedAt: new Date(T0 + start),
    durationMs: 100,
    hasError,
    rootError,
    runFailed,
    inputTokens: 1,
    outputTokens: 1,
    costUsd: "0.001",
    spansMaxReceivedAt: new Date(T0 + start),
  });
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
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${turn(11)}', '${PROJECT_ID}', 1, 'search', 'search', '44444444-4444-4444-8444-444444444441', '${iso(100_010)}', '${iso(100_010)}');
  `);
  await seedTraceSummaries([
    summary(1, 0, true, true, true),
    summary(2, 10_000, true, false, false),
    summary(3, 20_000, false, false, false),
    summary(4, 30_000, true, false, true),
    summary(5, 40_000, true, true, null),
    summary(6, 50_000, true, null, null),
    summary(7, 100_000, false, false, true),
  ]);
  await seedTraceEvents([
    {
      id: "44444444-4444-4444-8444-444444444441",
      projectId: PROJECT_ID,
      type: "search",
      clientEventId: "c1",
      traceId: traceId(7),
      occurredAt: new Date(T0 + 100_010),
      payload: {},
    },
  ]);
  return { client, db };
}

function iso(offset: number): string {
  return new Date(T0 + offset).toISOString();
}

function traceId(n: number): string {
  return n.toString(16).padStart(32, "0");
}
