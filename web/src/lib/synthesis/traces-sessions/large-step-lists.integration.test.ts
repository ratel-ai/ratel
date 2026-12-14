import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { type RecordedStatement, recordStatements } from "@/lib/platform/db/plan-test-support";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { MAX_IDS_PER_PARAM } from "@/lib/synthesis/traces/clickhouse/step-events";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import type { SessionsDb } from "./cursor";
import { getSessionsAggregate } from "./tab-aggregates";

/**
 * RTL-2286: on ClickHouse, the Sessions "Failed" filter and `getSessionsAggregate` join the turn
 * ledger (Postgres) with events and summaries from ClickHouse through lists of ids. With a window
 * of 50,000 runtime steps, no query parameter holds more than `MAX_IDS_PER_PARAM` ids, and both
 * reads give the same answer as on Postgres. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const SESSIONS = 500;
const STEPS_PER_TURN = 100;
const TRACES_PER_TURN = 5;
const STEPS = SESSIONS * STEPS_PER_TURN;
const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: SessionsDb;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = database.db as unknown as SessionsDb;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

/** The ids one parameter holds: a list, or the rows of a JSON array. */
function idsIn(param: unknown): number {
  if (Array.isArray(param)) return param.length;
  if (typeof param === "string" && param.startsWith("[")) {
    const parsed = JSON.parse(param) as unknown;
    return Array.isArray(parsed) ? parsed.length : 0;
  }
  return 0;
}

/** Runs a read on both stores; on ClickHouse it records the Postgres statements it sends. */
async function onBoth<T>(
  read: (on: SessionsDb) => Promise<T>,
): Promise<{ pg: T; ch: T; largest: number; statements: RecordedStatement[] }> {
  const pg = await withTelemetryReads("postgres", () => read(db));
  const recorded = await withTelemetryReads("clickhouse", () => recordStatements(db, read));
  const largest = Math.max(
    0,
    ...recorded.statements.flatMap((statement) => statement.params.map(idsIn)),
  );
  return { pg, ch: recorded.result, largest, statements: recorded.statements };
}

test(`the Failed filter on ${STEPS} runtime steps sends no parameter of more than ${MAX_IDS_PER_PARAM} ids`, {
  skip,
}, async () => {
  const failed = await onBoth((on) => listSessionList(PROJECT, { filter: "failed", now: NOW }, on));
  console.log(`Failed filter: the largest parameter holds ${failed.largest} ids`);
  assert.ok(failed.largest <= MAX_IDS_PER_PARAM, `${failed.largest} ids in one parameter`);
  assert.deepEqual(failed.ch, failed.pg);
  // Every 4th session failed (its last trace's root failed); a page holds 50.
  assert.equal(failed.pg.items.length, 50);
  assert.ok(failed.pg.items.every((row) => row.status === "failed"));
});

test(`getSessionsAggregate on ${STEPS} runtime steps sends no parameter of more than ${MAX_IDS_PER_PARAM} ids`, {
  skip,
}, async () => {
  const aggregate = await onBoth((on) =>
    getSessionsAggregate(PROJECT, { ...WINDOW, volumeBucket: "day" }, on),
  );
  console.log(`getSessionsAggregate: the largest parameter holds ${aggregate.largest} ids`);
  assert.ok(aggregate.largest <= MAX_IDS_PER_PARAM, `${aggregate.largest} ids in one parameter`);
  assert.deepEqual(aggregate.ch, aggregate.pg);
  assert.equal(aggregate.pg.count, SESSIONS);
  assert.equal(aggregate.pg.failed, SESSIONS / 4);
});

/**
 * 500 runtime-lane sessions, one turn each, of 100 steps; the steps' events carry 5 traces per
 * turn (2,500 traces). The last trace of every 4th turn has a failed root.
 */
async function seed(): Promise<void> {
  const traces = [];
  for (let s = 0; s < SESSIONS; s += 1) {
    for (let t = 0; t < TRACES_PER_TURN; t += 1) {
      const start = new Date(Date.UTC(2026, 10, 2, 0, 0, s * 10 + t));
      const fails = t === TRACES_PER_TURN - 1 && s % 4 === 0;
      traces.push({
        id: `t${s}-${t}`,
        startedAt: start.toISOString(),
        ...(fails ? { root: { statusCode: 2 } } : {}),
      });
    }
  }
  await database.seed(traces);
  const uuid = (prefix: string, n: string) => `'${prefix}' || lpad(to_hex(${n}), 12, '0')`;
  await database.client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status,
        ended_by, started_at, ended_at, last_received_at, abandoned, re_search_count)
      select (${uuid("33333333-3333-4333-8333-", "s")})::uuid, '${PROJECT}', 's' || s,
        'declared:' || s, 'declared', 'runtime', 'closed', 'next_turn',
        timestamptz '2026-11-02T00:00:00Z' + s * interval '10 seconds',
        timestamptz '2026-11-02T00:00:09Z' + s * interval '10 seconds',
        timestamptz '2026-11-02T00:00:09Z' + s * interval '10 seconds', false, 0
      from generate_series(0, ${SESSIONS - 1}) as s;
    insert into trace_events (id, project_id, type, client_event_id, trace_id, occurred_at,
        received_at, ingest_source, payload)
      select (${uuid("44444444-4444-4444-8444-", "n")})::uuid, '${PROJECT}', '${OTLP_MODEL_CALL}',
        'c-' || n, 't' || (n / ${STEPS_PER_TURN}) || '-' || ((n % ${STEPS_PER_TURN}) % ${TRACES_PER_TURN}),
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds',
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds',
        'runtime', '{}'
      from generate_series(0, ${STEPS - 1}) as n;
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id,
        occurred_at, received_at)
      select (${uuid("33333333-3333-4333-8333-", `(n / ${STEPS_PER_TURN})`)})::uuid, '${PROJECT}',
        n % ${STEPS_PER_TURN} + 1, 'model_call', '${OTLP_MODEL_CALL}',
        (${uuid("44444444-4444-4444-8444-", "n")})::uuid,
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds',
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds'
      from generate_series(0, ${STEPS - 1}) as n;
  `);
}
