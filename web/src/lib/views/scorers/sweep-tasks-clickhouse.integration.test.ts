import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { createScorer } from "./store";
import { sweepScorers } from "./sweep";
import { checkDraft } from "./test-support";

/**
 * A task-scoped scorer's sweep slice takes the traces of its tasks from ClickHouse's
 * `trace_tasks` on the ClickHouse branch (RTL-2285), and scores the same traces as on Postgres:
 * an OTLP turn's trace (its key), a runtime-lane turn's trace (only in its steps' events), and
 * not a trace of another task or of none. The ClickHouse sweep runs after the Postgres events are
 * deleted, so it reads none of them. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TRACES = ["otlp-a", "runtime-a", "otlp-b", "loose"];

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;
let chServer: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await seed();
  chServer = await createRqlTestClickHouse();
  await backfillToClickHouse(chServer, db, [PROJECT]);
  restore = await setClickHouseForWrites(chServer.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await chServer.drop();
  await client.close();
});

test("a task-scoped scorer's sweep scores the same traces from both stores", { skip }, async () => {
  const pg = await sweepWith("postgres");
  // Once ClickHouse is the only store, Postgres holds no event: the ClickHouse branch must not need it.
  await client.exec("delete from trace_events");
  const fromCh = await sweepWith("clickhouse");
  assert.deepEqual(fromCh, pg);
  assert.deepEqual(pg.scored, ["otlp-a", "runtime-a"]);
  assert.deepEqual(pg.other, ["otlp-b"]);
});

test("scorers with nothing to read do not use up the sweep's time", { skip }, async () => {
  const draft = checkDraft({});
  const ids: string[] = [];
  for (let n = 0; n < 12; n += 1) ids.push(await createScorer(PROJECT, draft, "u1", db));
  const [behind = "", ...caughtUp] = ids;
  const [last] = await chRows<{ at: string; id: string }>(
    chServer.telemetry.client,
    ch`SELECT toString(tupleElement(m, 1)) AS at, tupleElement(m, 2) AS id
      FROM (SELECT max((updated_at, trace_id)) AS m FROM traces)`,
  );
  assert.ok(last);
  // The caught-up ones come first in the sweep's order, as every scorer of an idle project does.
  await client.query(
    `update trace_scorers set cursor_at = $1::timestamptz, cursor_trace_id = $2 where id = any($3)`,
    [`${last.at}+00`, last.id, caughtUp],
  );
  await client.query(
    `update trace_scorers set cursor_at = $1::timestamptz, cursor_trace_id = '',
      created_at = now() - interval '1 day' where id = $2`,
    [`${last.at}+00`, behind],
  );
  let clock = 0;
  const result = await withTelemetryReads("clickhouse", () =>
    // Each look at the clock costs a second: there is time for three scorers, not for twelve.
    sweepScorers({ timeBudgetMs: 4_000, now: () => (clock += 1_000), judge: { engine: null } }, db),
  );
  await client.query("update trace_scorers set enabled = false where id = any($1)", [ids]);
  assert.equal(result.scorers, 12);
  assert.equal(result.caughtUp, true);
  assert.equal(result.tracesScanned, TRACES.length);
});

/** Two scorers (task-a, task-b) swept with every read on `store`: the traces each scored. */
async function sweepWith(store: "postgres" | "clickhouse") {
  const ids = [
    await createScorer(PROJECT, checkDraft({ tasks: ["task-a"] }), "u1", db),
    await createScorer(PROJECT, checkDraft({ tasks: ["task-b"] }), "u1", db),
  ];
  const list = ids.map((id) => `'${id}'`).join(", ");
  await client.exec(`update trace_scorers
    set cursor_at = now() - interval '1 day', created_at = now() - interval '1 day' where id in (${list})`);
  const result = await withTelemetryReads(store, () =>
    sweepScorers({ batchSize: 10, judge: { engine: null } }, db),
  );
  assert.equal(result.failedScorers, 0);
  await client.exec(`update trace_scorers set enabled = false where id in (${list})`);
  const scored = async (id: string) =>
    (
      await client.query<{ trace_id: string }>(
        `select trace_id from trace_scores where scorer_id = '${id}' order by trace_id`,
      )
    ).rows.map((row) => row.trace_id);
  return { scored: await scored(ids[0] ?? ""), other: await scored(ids[1] ?? "") };
}

/**
 * Four settled traces two hours old. Task a: the OTLP turn of `otlp-a` and a runtime-lane turn
 * whose step's event is on `runtime-a`. Task b: the OTLP turn of `otlp-b`. `loose` has no turn.
 * A completed signal run placed every turn's task.
 */
async function seed(): Promise<void> {
  const summary = (trace: string) =>
    `('${PROJECT}', '${trace}', now() - interval '2 hours', 500, false, 1, 1, 0, '{}', now() - interval '2 hours', now() - interval '2 hours')`;
  const turn = (id: number, key: string, lane: string, task: string) =>
    `('33333333-3333-4333-8333-33333333333${id}', '${PROJECT}', 's${id}', '${key}', '${lane}', '${lane}', 'closed', now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '${task}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error,
        input_tokens, output_tokens, cost_usd, models, spans_max_received_at, updated_at) values
      ${TRACES.map(summary).join(", ")};
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ${turn(1, "otlp:otlp-a", "otlp", "task-a")}, ${turn(2, "declared:2", "runtime", "task-a")},
      ${turn(3, "otlp:otlp-b", "otlp", "task-b")};
    insert into trace_events (id, project_id, client_event_id, type, occurred_at, trace_id, payload, ingest_source) values
      ('44444444-4444-4444-8444-444444444441', '${PROJECT}', 'c1', 'invoke_end', now() - interval '2 hours', 'runtime-a', '{}', 'runtime');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('33333333-3333-4333-8333-333333333332', '${PROJECT}', 1, 'invoke', 'invoke_end', '44444444-4444-4444-8444-444444444441', now() - interval '2 hours', now() - interval '2 hours');
    insert into trace_signal_runs (project_id, trigger, status, window_days, window_start, window_end, ledger_through)
      values ('${PROJECT}', 'scheduled', 'completed', 7, now() - interval '7 days', now(), now());
  `);
}
