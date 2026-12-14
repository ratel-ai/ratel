import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { BARE_TRACE, ingestSessionUserExport, TRACE } from "@/lib/ingest/otlp/test-support";
import { setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import {
  readSpans,
  readTraceSummaries,
  receiveSpansAt,
  truncateTraceTables,
  updateClickHouse,
} from "./clickhouse-test-reads";
import {
  backfillSessionUserIds,
  sessionUserBackfillOptionsFromArgs,
} from "./session-user-backfill";

/**
 * The backfill against a real schema: spans and summaries stored before
 * migration 0056 (no session or end-user value) get the values ingest and the
 * sweep give the same export, read from ClickHouse's `trace_events` by trace id.
 */

/** The stored spans and summaries, from ClickHouse. */
async function snapshot(_client?: PGlite): Promise<{ spans: unknown[]; summaries: unknown[] }> {
  const spans = (await readSpans()).map((row) => ({
    span_id: row.spanId,
    session_id: row.sessionId,
    end_user_id: row.endUserId,
    received_at: row.receivedAt,
  }));
  const summaries = (await readTraceSummaries()).map((row) => ({
    trace_id: row.traceId,
    session_id: row.sessionId,
    end_user_id: row.endUserId,
    updated_at: row.updatedAt,
  }));
  return { spans, summaries };
}

/** The rows as they were before migration 0056. */
async function forgetIds(): Promise<void> {
  await updateClickHouse("spans", "session_id = NULL, end_user_id = NULL");
  await updateClickHouse("traces", "session_id = NULL, end_user_id = NULL");
}

/** A database with the export ingested and swept, and no other project's trace data. */
async function setup() {
  await truncateTraceTables();
  const { client, db } = await setupDb();
  await ingestSessionUserExport(db);
  // The sweep reads a span once it is a minute old.
  await receiveSpansAt(new Date(Date.now() - 120_000));
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  return { client, db };
}

test("the backfill gives old spans and summaries the ingest values, and a second run changes nothing", async () => {
  const { client, db } = await setup();
  const atIngest = await snapshot(client);
  assert.deepEqual(
    (atIngest.summaries as Array<Record<string, unknown>>).map((row) => [
      row.trace_id,
      row.session_id,
      row.end_user_id,
    ]),
    [
      [TRACE, "conv-42", "user-7"],
      [BARE_TRACE, null, null],
    ],
  );
  await forgetIds();
  const forgotten = await snapshot(client);

  const dryRun = await backfillSessionUserIds(db, { batchSize: 1 });
  assert.deepEqual(dryRun, { traces: 1, spans: 2, summaries: 1, batches: 1 });
  assert.deepEqual(await snapshot(client), forgotten, "a dry run writes nothing");

  const batches: number[] = [];
  const first = await backfillSessionUserIds(db, {
    apply: true,
    batchSize: 1,
    onBatch: (progress) => batches.push(progress.traces),
  });
  assert.deepEqual(first, { traces: 1, spans: 2, summaries: 1, batches: 1 });
  assert.deepEqual(batches, [1]);
  // The same values, and received_at and updated_at kept: neither sweep runs again.
  assert.deepEqual(await snapshot(client), atIngest);

  const second = await backfillSessionUserIds(db, { apply: true, batchSize: 1 });
  assert.deepEqual(second, { traces: 1, spans: 0, summaries: 0, batches: 1 });
  assert.deepEqual(await snapshot(client), atIngest);
  await client.close();
});

test("the backfill keeps a value ingest wrote and stays in its project", async () => {
  const { client, db } = await setup();
  await updateClickHouse("spans", "end_user_id = NULL");
  await updateClickHouse("spans", "session_id = 'kept'", "parent_span_id IS NULL");
  await updateClickHouse("traces", "end_user_id = NULL");

  const other = await backfillSessionUserIds(db, {
    apply: true,
    projectId: "33333333-3333-4333-8333-333333333333",
  });
  assert.deepEqual(other, { traces: 0, spans: 0, summaries: 0, batches: 0 });

  await backfillSessionUserIds(db, { apply: true });
  const rows = (await readSpans())
    .filter((row) => row.traceId === TRACE)
    .map((row) => ({
      root: row.parentSpanId === null,
      session_id: row.sessionId,
      end_user_id: row.endUserId,
    }))
    .sort((a, b) => Number(b.root) - Number(a.root));
  assert.deepEqual(rows, [
    { root: true, session_id: "kept", end_user_id: "user-7" },
    { root: false, session_id: "conv-42", end_user_id: "user-7" },
  ]);
  const summary = (await readTraceSummaries())
    .filter((row) => row.traceId === TRACE)
    .map((row) => ({ session_id: row.sessionId, end_user_id: row.endUserId }));
  assert.deepEqual(summary, [{ session_id: "conv-42", end_user_id: "user-7" }]);
  await client.close();
});

test("the arguments: a dry run by default, --apply to write", () => {
  assert.deepEqual(sessionUserBackfillOptionsFromArgs([]), { apply: false, batchSize: 500 });
  assert.deepEqual(
    sessionUserBackfillOptionsFromArgs(["--apply", "--project", "p-1", "--batch-size", "10"]),
    { apply: true, batchSize: 10, projectId: "p-1" },
  );
  assert.throws(() => sessionUserBackfillOptionsFromArgs(["--apply", "--dry-run"]));
  assert.throws(() => sessionUserBackfillOptionsFromArgs(["--batch-size", "0"]));
  assert.throws(() => sessionUserBackfillOptionsFromArgs(["--project"]));
});
