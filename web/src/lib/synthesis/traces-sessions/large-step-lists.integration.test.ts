import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { recordStatements } from "@/lib/platform/db/plan-test-support";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { MAX_IDS_PER_PARAM } from "@/lib/synthesis/traces/clickhouse/step-events";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import type { SessionsDb } from "./cursor";
import { getSessionsAggregate } from "./tab-aggregates";

/**
 * RTL-2286: the Sessions "Failed" filter and `getSessionsAggregate` join the turn ledger
 * (Postgres) with events and summaries from ClickHouse through lists of ids. With a window of
 * 50,000 runtime steps, no query parameter holds more than `MAX_IDS_PER_PARAM` ids.
 */

const SESSIONS = 500;
const STEPS_PER_TURN = 100;
const TRACES_PER_TURN = 5;
const STEPS = SESSIONS * STEPS_PER_TURN;
const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: SessionsDb;

before(async () => {
  database = await traceDatabase();
  db = database.db as unknown as SessionsDb;
  await seed();
});

after(async () => {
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

/** Runs a read, recording the Postgres statements it sends; `largest` is their largest parameter. */
async function recorded<T>(read: (on: SessionsDb) => Promise<T>): Promise<T & { largest: number }> {
  const { result, statements } = await recordStatements(db, read);
  const largest = Math.max(0, ...statements.flatMap((statement) => statement.params.map(idsIn)));
  return { ...result, largest };
}

test(`the Failed filter on ${STEPS} runtime steps sends no parameter of more than ${MAX_IDS_PER_PARAM} ids`, async () => {
  const failed = await recorded((on) =>
    listSessionList(PROJECT, { filter: "failed", now: NOW }, on),
  );
  console.log(`Failed filter: the largest parameter holds ${failed.largest} ids`);
  assert.ok(failed.largest <= MAX_IDS_PER_PARAM, `${failed.largest} ids in one parameter`);
  // Every 4th session failed (its last trace's root failed); a page holds 50.
  assert.equal(failed.items.length, 50);
  assert.ok(failed.items.every((row) => row.status === "failed"));
});

test(`getSessionsAggregate on ${STEPS} runtime steps sends no parameter of more than ${MAX_IDS_PER_PARAM} ids`, async () => {
  const aggregate = await recorded((on) =>
    getSessionsAggregate(PROJECT, { ...WINDOW, volumeBucket: "day" }, on),
  );
  console.log(`getSessionsAggregate: the largest parameter holds ${aggregate.largest} ids`);
  assert.ok(aggregate.largest <= MAX_IDS_PER_PARAM, `${aggregate.largest} ids in one parameter`);
  assert.equal(aggregate.count, SESSIONS);
  assert.equal(aggregate.failed, SESSIONS / 4);
});

/**
 * 500 runtime-lane sessions, one turn each, of 100 steps; the steps' events carry 5 traces per
 * turn (2,500 traces). The last trace of every 4th turn has a failed root. The traces and the
 * steps' events are in ClickHouse, the turns and their steps in Postgres.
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
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id,
        occurred_at, received_at)
      select (${uuid("33333333-3333-4333-8333-", `(n / ${STEPS_PER_TURN})`)})::uuid, '${PROJECT}',
        n % ${STEPS_PER_TURN} + 1, 'model_call', '${OTLP_MODEL_CALL}',
        (${uuid("44444444-4444-4444-8444-", "n")})::uuid,
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds',
        timestamptz '2026-11-02T00:00:00Z' + (n / ${STEPS_PER_TURN}) * interval '10 seconds'
      from generate_series(0, ${STEPS - 1}) as n;
  `);
  const hex = (prefix: string, n: number) => `${prefix}${n.toString(16).padStart(12, "0")}`;
  await seedTraceEvents(
    Array.from({ length: STEPS }, (_, n) => {
      const turn = Math.floor(n / STEPS_PER_TURN);
      const at = new Date(Date.parse("2026-11-02T00:00:00Z") + turn * 10_000);
      return {
        id: hex("44444444-4444-4444-8444-", n),
        projectId: PROJECT,
        type: OTLP_MODEL_CALL,
        clientEventId: `c-${n}`,
        traceId: `t${turn}-${(n % STEPS_PER_TURN) % TRACES_PER_TURN}`,
        occurredAt: at,
        receivedAt: at,
        ingestSource: "runtime",
        payload: {},
      };
    }),
  );
}
