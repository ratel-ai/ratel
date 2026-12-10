import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { RqlPool } from "../adapters/pg-executor";
import { compileRql } from "../compile";
import { createRqlGate, runRql } from "../run";
import { testRqlExecutor } from "./clickhouse-backfill-fixture";
import { pglitePoolOf } from "./test-support";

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

let pglite: PGlite;
let pool: RqlPool & { end(): Promise<void> };
let engine: Awaited<ReturnType<typeof testRqlExecutor>>;

before(async () => {
  pglite = await createMigratedPGlite();
  pool = pglitePoolOf(pglite);
  await seed(pool);
  // The engine of `TEST_RQL_ENGINE`: on ClickHouse, the seed arrives through the backfill.
  engine = await testRqlExecutor(pglite, pool, [PROJECT]);
});
after(async () => {
  await engine.close();
  await pool.end();
});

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
  const compiled = await compileRql(query, { now: NOW });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: PROJECT },
    { executor: engine.executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}

async function seed(target: RqlPool): Promise<void> {
  const client = await target.connect();
  const q = (text: string, values: unknown[]) => client.query({ text, values });
  try {
    await q("insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)", [
      PROJECT,
      randomUUID(),
      `p-${PROJECT.slice(0, 8)}`,
    ]);
    for (const { session, failed, traces } of SESSIONS) {
      await q(
        `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error,
           input_tokens, output_tokens, cost_usd, models, session_id, spans_max_received_at)
         select $1, $2 || '-' || n, $3, 100, n <= $4, 10, 5, 0.5, '{}', $2, now()
         from generate_series(1, $5::int) as n`,
        [PROJECT, session, new Date(NOW.getTime() - 3_600_000).toISOString(), failed, traces],
      );
    }
  } finally {
    client.release();
  }
}
