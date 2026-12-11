import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { RqlPool } from "../adapters/pg-executor";
import { compileRql, RQL_LIMITS } from "../compile";
import { createRqlGate, runRql } from "../run";
import { testRqlExecutor } from "./clickhouse-backfill-fixture";
import { pglitePoolOf } from "./test-support";

/**
 * A FROM subquery on Postgres (PGlite): per run inside, across runs outside, over more runs than
 * `maxLimit`; the inner query reads the caller's project only; lead and lag run.
 *
 * Project A has 2,000 runs. Run i has 1 + (i % 3) LLM spans: the first on model m-a, the others on
 * m-b, one second apart. Its first span failed when i % 5 = 0. Project B has 50 runs of 10 failed
 * spans each, on model secret: none of them may reach a query of A.
 */

const NOW = new Date();
const A = randomUUID();
const B = randomUUID();
const RUNS = 2_000;

let pglite: PGlite;
let pool: RqlPool & { end(): Promise<void> };
let engine: Awaited<ReturnType<typeof testRqlExecutor>>;

before(async () => {
  pglite = await createMigratedPGlite();
  pool = pglitePoolOf(pglite);
  const client = await pool.connect();
  const q = (text: string, values: unknown[]) => client.query({ text, values });
  try {
    for (const project of [A, B]) {
      await q("insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)", [
        project,
        randomUUID(),
        `p-${project.slice(0, 8)}`,
      ]);
    }
    const start = new Date(NOW.getTime() - 3_600_000).toISOString();
    await q(
      `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at,
         ended_at, duration_ms, status_code, model, attributes)
       select gen_random_uuid(), $1, 'a-' || i, 'a-' || i || '-' || j, 'chat', 3, 'llm_call',
         $2::timestamptz + make_interval(secs => j), $2::timestamptz + make_interval(secs => j),
         10, case when j = 1 and i % 5 = 0 then 2 else 1 end,
         case when j = 1 then 'm-a' else 'm-b' end, '{}'::jsonb
       from generate_series(0, $3::int - 1) as i, generate_series(1, 3) as j
       where j <= 1 + i % 3`,
      [A, start, RUNS],
    );
    await q(
      `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at,
         ended_at, duration_ms, status_code, model, attributes)
       select gen_random_uuid(), $1, 'b-' || i, 'b-' || i || '-' || j, 'chat', 3, 'llm_call', $2, $2, 10, 2, 'secret',
         '{}'::jsonb
       from generate_series(1, 50) as i, generate_series(1, 10) as j`,
      [B, start],
    );
  } finally {
    client.release();
  }
  // The engine of `TEST_RQL_ENGINE`: on ClickHouse, the seed arrives through the backfill.
  engine = await testRqlExecutor(pglite, pool, [A, B]);
});
after(async () => {
  await engine.close();
  await pool.end();
});

test("per run inside, across runs outside: 2,000 runs, none cut at maxLimit", async () => {
  assert.ok(RUNS > RQL_LIMITS.maxLimit);
  const result = await run(
    A,
    "select count(*) as runs, sum(errors) as errors, avg(spans) as avg_spans, rate(errors > 0) as failed_share from (select trace_id, count_if(status = 'error') as errors, count(*) as spans from events group by trace_id) as per_run",
  );
  // Spans: 667 runs of 1, 667 of 2 and 666 of 3 = 3,999.
  assert.deepEqual(result.rows, [[RUNS, RUNS / 5, 3_999 / RUNS, 0.2]]);
});

test("the first model of each run, counted across runs", async () => {
  const result = await run(
    A,
    "select first_model, count(*) as runs from (select trace_id, first(model) as first_model, last(model) as last_model from events group by trace_id) as per_run group by first_model order by first_model",
  );
  assert.deepEqual(result.rows, [["m-a", RUNS]]);
});

test("the inner query reads the caller's project only", async () => {
  const leaked = await run(
    A,
    "select count(*) as runs, count_if(model = 'secret') as secret from (select trace_id, model from events where model = 'secret' or trace_id like 'b-%') as s",
  );
  assert.deepEqual(leaked.rows, [[0, 0]]);
  const own = await run(
    B,
    "select count(*) as runs, max(errors) as errors from (select trace_id, count_if(status = 'error') as errors from events group by trace_id) as per_run",
  );
  assert.deepEqual(own.rows, [[50, 10]]);
});

test("lag over time within a run: the model switches of each run", async () => {
  const result = await run(
    A,
    "select count_if(model <> previous) as switches, count(*) as spans from (select trace_id, model, lag(model) over (partition by trace_id order by started_at) as previous from events) as s",
  );
  // Each run of 2 or 3 spans switches once, from m-a to m-b: the runs with i % 3 > 0.
  assert.deepEqual(result.rows, [[1_333, 3_999]]);
});

test("lead gives the next span of the run, null after the last one", async () => {
  const result = await run(
    A,
    "select span_id, lead(span_id) over (partition by trace_id order by started_at) as next_span, lag(model, 2) over (partition by trace_id order by started_at) as two_back from events where trace_id = 'a-2' order by started_at",
  );
  assert.deepEqual(result.rows, [
    ["a-2-1", "a-2-2", null],
    ["a-2-2", "a-2-3", null],
    ["a-2-3", null, "m-a"],
  ]);
});

async function run(project: string, query: string): Promise<{ rows: unknown[][] }> {
  const compiled = await compileRql(query, { now: NOW });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: project },
    { executor: engine.executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}
