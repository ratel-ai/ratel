import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { writeTurnTracesToClickHouse } from "@/lib/ledger/turns/clickhouse-write";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { seedTraceEvents, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createScorer, latestScores } from "./store";
import { sweepScorers } from "./sweep";
import { checkDraft } from "./test-support";

/**
 * A task-scoped scorer's sweep slice takes the traces of its tasks from ClickHouse's
 * `trace_tasks` (RTL-2285): an OTLP turn's trace (its key), a runtime-lane turn's trace (only in
 * its steps' events, which only ClickHouse holds), and not a trace of another task or of none.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TRACES = ["otlp-a", "runtime-a", "otlp-b", "loose"];
const TURNS = [1, 2, 3].map((n) => `33333333-3333-4333-8333-33333333333${n}`);

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await seed();
});

after(async () => {
  await client.close();
});

test("a task-scoped scorer's sweep scores the traces of its task only", async () => {
  const ids = [
    await createScorer(PROJECT, checkDraft({ tasks: ["task-a"] }), "u1", db),
    await createScorer(PROJECT, checkDraft({ tasks: ["task-b"] }), "u1", db),
  ];
  const list = ids.map((id) => `'${id}'`).join(", ");
  await client.exec(`update trace_scorers
    set cursor_at = now() - interval '1 day', created_at = now() - interval '1 day' where id in (${list})`);
  const result = await sweepScorers({ batchSize: 10, judge: { engine: null } }, db);
  await client.exec(`update trace_scorers set enabled = false where id in (${list})`);
  assert.equal(result.failedScorers, 0);
  const scored = async (id: string) =>
    (await latestScores(PROJECT, id, 100, db)).map((row) => row.traceId).sort();
  assert.deepEqual(await scored(ids[0] ?? ""), ["otlp-a", "runtime-a"]);
  assert.deepEqual(await scored(ids[1] ?? ""), ["otlp-b"]);
});

test("scorers with nothing to read do not use up the sweep's time", async () => {
  const draft = checkDraft({});
  const ids: string[] = [];
  for (let n = 0; n < 12; n += 1) ids.push(await createScorer(PROJECT, draft, "u1", db));
  const [behind = "", ...caughtUp] = ids;
  const [last] = await chRows<{ at: string; id: string }>(
    await telemetryReadClient(),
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
  const result = await sweepScorers(
    // Each look at the clock costs a second: there is time for three scorers, not for twelve.
    { timeBudgetMs: 4_000, now: () => (clock += 1_000), judge: { engine: null } },
    db,
  );
  await client.query("update trace_scorers set enabled = false where id = any($1)", [ids]);
  assert.equal(result.scorers, 12);
  assert.equal(result.caughtUp, true);
  assert.equal(result.tracesScanned, TRACES.length);
});

/**
 * Four settled traces two hours old. Task a: the OTLP turn of `otlp-a` and a runtime-lane turn
 * whose step's event is on `runtime-a`. Task b: the OTLP turn of `otlp-b`. `loose` has no turn.
 * A completed signal run placed every turn's task.
 */
async function seed(): Promise<void> {
  const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
  const turn = (n: number, key: string, lane: string, task: string) =>
    `('${TURNS[n - 1]}', '${PROJECT}', 's${n}', '${key}', '${lane}', '${lane}', 'closed', now() - interval '2 hours', now() - interval '2 hours', now() - interval '2 hours', '${task}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, workflow_id) values
      ${turn(1, "otlp:otlp-a", "otlp", "task-a")}, ${turn(2, "declared:2", "runtime", "task-a")},
      ${turn(3, "otlp:otlp-b", "otlp", "task-b")};
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${TURNS[1]}', '${PROJECT}', 1, 'invoke', 'invoke_end', '44444444-4444-4444-8444-444444444441', now() - interval '2 hours', now() - interval '2 hours');
    insert into trace_signal_runs (project_id, trigger, status, window_days, window_start, window_end, ledger_through)
      values ('${PROJECT}', 'scheduled', 'completed', 7, now() - interval '7 days', now(), now());
  `);
  await seedTraceSummaries(
    TRACES.map((traceId) => ({
      projectId: PROJECT,
      traceId,
      startedAt: twoHoursAgo,
      durationMs: 500,
      hasError: false,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0",
      models: [],
      spansMaxReceivedAt: twoHoursAgo,
      updatedAt: twoHoursAgo,
    })),
  );
  await seedTraceEvents([
    {
      id: "44444444-4444-4444-8444-444444444441",
      projectId: PROJECT,
      clientEventId: "c1",
      type: "invoke_end",
      occurredAt: twoHoursAgo,
      traceId: "runtime-a",
      payload: {},
      ingestSource: "runtime",
    },
  ]);
  await writeTurnTracesToClickHouse(db, PROJECT, TURNS);
}
