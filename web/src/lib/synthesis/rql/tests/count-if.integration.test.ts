import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { compileRql } from "../compile";
import { createRqlGate, runRql } from "../run";
import { createProcessRqlClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * A count of the rows that match a condition is exact, and a HAVING filter keeps every row that
 * the result shows as a match. Each session has `failed` traces with an error out of `traces`.
 */

const NOW = new Date();
const PROJECT = randomUUID();
const SESSIONS = [
  { session: "s-4-of-6", failed: 4, traces: 6 },
  { session: "s-5-of-6", failed: 5, traces: 6 },
  { session: "s-5-of-7", failed: 5, traces: 7 },
  { session: "s-5-of-49", failed: 5, traces: 49 },
  { session: "s-6-of-6", failed: 6, traces: 6 },
];
const FIVE_OR_MORE = [
  ["s-5-of-49", 5],
  ["s-5-of-6", 5],
  ["s-5-of-7", 5],
  ["s-6-of-6", 6],
];

let ch: RqlTestClickHouse;

before(async () => {
  await seed();
  ch = await createProcessRqlClickHouse();
});
after(() => ch.drop());

test("rate(condition) * count(*) is the exact count, so HAVING loses no group", async () => {
  for (const product of ["rate(has_error) * count(*)", "count(*) * rate(has_error)"]) {
    const result = await run(
      `select session_id, ${product} as failed from traces group by session_id having failed >= 5 order by session_id`,
    );
    assert.deepEqual(result.rows, FIVE_OR_MORE, product);
    assert.deepEqual(result.columns, [
      { name: "session_id", type: "text" },
      { name: "failed", type: "integer" },
    ]);
  }
});

test("count_if(condition) counts the rows where the condition is true", async () => {
  const result = await run(
    "select session_id, count_if(has_error) as failed from traces group by session_id having failed >= 5 order by session_id",
  );
  assert.deepEqual(result.rows, FIVE_OR_MORE);
  const none = await run("select count_if(has_error) from traces where session_id = 'no-session'");
  assert.deepEqual(none.rows, [[0]]);
});

test("HAVING compares the value of rate that the result shows", async () => {
  const shown = await run(
    "select session_id, rate(has_error) * 6 as failed from traces group by session_id order by session_id",
  );
  const kept = await run(
    "select session_id, rate(has_error) * 6 as failed from traces group by session_id having failed >= 5 order by session_id",
  );
  assert.deepEqual(
    kept.rows,
    shown.rows.filter(([, failed]) => (failed as number) >= 5),
  );
  assert.ok(kept.rows.some(([session]) => session === "s-5-of-6"));
});

async function run(query: string): Promise<{ columns: unknown; rows: unknown[][] }> {
  const compiled = await compileRql(query, { now: NOW, content: "allowed" });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: PROJECT },
    { executor: ch.executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}

async function seed(): Promise<void> {
  const startedAt = new Date(NOW.getTime() - 3_600_000);
  await seedTraceSummaries(
    SESSIONS.flatMap(({ session, failed, traces }) =>
      Array.from({ length: traces }, (_, i) => ({
        projectId: PROJECT,
        traceId: `${session}-${i + 1}`,
        startedAt,
        durationMs: 100,
        hasError: i + 1 <= failed,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: "0.5",
        models: [],
        sessionId: session,
        spansMaxReceivedAt: new Date(),
      })),
    ),
  );
}
