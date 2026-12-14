import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { deterministicEventId } from "@/lib/ingest/trace-events/parse";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { listArmSearchSpans } from "@/lib/synthesis/traces/experiment-queries";
import { listCapturedAsks, loadPayloadContent } from "@/lib/synthesis/traces/payload-content";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import type { SessionsDb } from "@/lib/synthesis/traces-sessions/cursor";
import { getSessionsAggregate } from "@/lib/synthesis/traces-sessions/tab-aggregates";

/**
 * The synthesis reads of trace events give the same answer from ClickHouse as from Postgres
 * (RTL-2268): the Sessions list (all, Failed, a trace filter) and the Sessions tab summary, whose
 * runtime-lane turns find their traces through their steps' events; the derived asks; and the
 * search hits of an experiment's search spans. Rows are seeded in Postgres and reach ClickHouse
 * through the backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };
const EXPERIMENT = "ranker";
const TURN = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const EVENT = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;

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

test("the Sessions list finds runtime-lane traces through their steps' events", {
  skip,
}, async () => {
  const all = await same("all", () => listSessionList(PROJECT, { filter: "all", now: NOW }, db));
  assert.deepEqual(all.items.map((row) => row.id).sort(), ["s1", "s2"]);
  assert.ok(
    all.items.every((row) => row.traceIds.length > 0),
    "each session has its trace",
  );
  const failed = await same("failed", () =>
    listSessionList(PROJECT, { filter: "failed", now: NOW }, db),
  );
  assert.deepEqual(
    failed.items.map((row) => row.id),
    ["s2"],
  );
  const matched = await same("trace filter", () =>
    listSessionList(PROJECT, { filter: "all", traces: { status: "failed" }, now: NOW }, db),
  );
  assert.deepEqual(
    matched.items.map((row) => row.id),
    ["s2"],
  );
});

test("the Sessions tab summary", { skip }, async () => {
  const aggregate = await same("getSessionsAggregate", () =>
    getSessionsAggregate(PROJECT, { ...WINDOW, volumeBucket: "day" }, db),
  );
  assert.equal(aggregate.count, 2);
  assert.equal(aggregate.failed, 1);
});

test("the derived asks", { skip }, async () => {
  const asks = await same("listCapturedAsks", async () => [
    ...(await listCapturedAsks(PROJECT, ["t1", "t2", "t3"], database.db as never)).entries(),
  ]);
  assert.deepEqual(asks.sort(), [
    ["t1", "Book a flight"],
    ["t2", "42"],
  ]);
  const content = await same("loadPayloadContent", () =>
    loadPayloadContent(PROJECT, "t1", database.db as never),
  );
  assert.equal(content?.ask, "Book a flight");
});

test("the hits of an experiment's search spans", { skip }, async () => {
  const searches = await same("listArmSearchSpans", () =>
    listArmSearchSpans(PROJECT, EXPERIMENT, WINDOW, database.db as never),
  );
  const hits = searches.flatMap((search) => search.hits);
  assert.deepEqual(hits, [
    { type: "tool", id: "search_flights", rank: 0, score: 1.5 },
    { type: "skill", id: "travel", rank: 1, score: null },
  ]);
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

/**
 * Two runtime-lane sessions: s1's turn ran trace t1 (an experiment's search span with hits), s2's
 * turn trace t2, whose root failed. The model-call events carry derived prompts: t1's earliest is
 * " Book a flight " (a later one differs), t2's is a number; t3 has none.
 */
async function seed(): Promise<void> {
  await database.seed([
    {
      id: "t1",
      startedAt: "2026-11-02T09:00:00Z",
      root: { experimentName: EXPERIMENT, experimentArm: "control" },
      spans: [
        {
          name: "ratel.search",
          spanClass: "ratel_search",
          experimentName: EXPERIMENT,
          experimentArm: "control",
          searchHitCount: 2,
        },
      ],
    },
    { id: "t2", startedAt: "2026-11-02T10:00:00Z", root: { statusCode: 2 } },
    { id: "t3", startedAt: "2026-11-02T11:00:00Z" },
  ]);
  const hitEvent = deterministicEventId(PROJECT, "otlp:span:t1:t1-0");
  const turn = (n: number, session: string, at: string) =>
    `('${TURN(n)}', '${PROJECT}', '${session}', 'declared:${n}', 'declared', 'runtime', 'closed', 'next_turn', '${at}', '${at}', '${at}', false, 0)`;
  const event = (id: string, trace: string, at: string, prompt: string) =>
    `('${id}', '${PROJECT}', '${OTLP_MODEL_CALL}', 'c-${id}', '${trace}', '${at}', 'otlp', '{"prompt": ${prompt}}')`;
  await database.client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, ended_by, started_at, ended_at, last_received_at, abandoned, re_search_count) values
      ${turn(1, "s1", "2026-11-02T09:00:05Z")}, ${turn(2, "s2", "2026-11-02T10:00:05Z")};
    insert into trace_events (id, project_id, type, client_event_id, trace_id, occurred_at, ingest_source, payload) values
      ${event(EVENT(1), "t1", "2026-11-02T09:00:01Z", '" Book a flight "')},
      ${event(EVENT(2), "t1", "2026-11-02T09:00:03Z", '"Later"')},
      ${event(EVENT(3), "t2", "2026-11-02T10:00:01Z", "42")},
      ${event(EVENT(4), "t3", "2026-11-02T11:00:01Z", "null")},
      ('${hitEvent}', '${PROJECT}', 'search', 'c-hit', 't1', '2026-11-02T09:00:01Z', 'otlp', '{}');
    insert into trace_event_hits (project_id, trace_event_id, rank, target_type, target_id, score) values
      ('${PROJECT}', '${hitEvent}', 0, 'tool', 'search_flights', 1.5),
      ('${PROJECT}', '${hitEvent}', 1, 'skill', 'travel', null),
      ('${PROJECT}', '${hitEvent}', 2, 'other', 'x', 0.1);
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${TURN(1)}', '${PROJECT}', 1, 'model_call', '${OTLP_MODEL_CALL}', '${EVENT(1)}', '2026-11-02T09:00:01Z', '2026-11-02T09:00:01Z'),
      ('${TURN(2)}', '${PROJECT}', 1, 'model_call', '${OTLP_MODEL_CALL}', '${EVENT(3)}', '2026-11-02T10:00:01Z', '2026-11-02T10:00:01Z');
  `);
}
