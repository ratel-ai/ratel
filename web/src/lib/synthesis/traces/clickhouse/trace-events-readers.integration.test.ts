import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { deterministicEventId } from "@/lib/ingest/trace-events/parse";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { PROJECT, traceDatabase } from "@/lib/synthesis/metrics/trace-fixture";
import { listArmSearchSpans } from "@/lib/synthesis/traces/experiment-queries";
import { listCapturedAsks, loadPayloadContent } from "@/lib/synthesis/traces/payload-content";
import { listSessionList } from "@/lib/synthesis/traces/v2/sessions-list";
import type { SessionsDb } from "@/lib/synthesis/traces-sessions/cursor";
import { getSessionsAggregate } from "@/lib/synthesis/traces-sessions/tab-aggregates";
import { clearTraceData } from "./test-support";

/**
 * The synthesis reads of trace events from ClickHouse (RTL-2268): the Sessions list (all, Failed,
 * a trace filter) and the Sessions tab summary, whose runtime-lane turns (Postgres) find their
 * traces through their steps' events; the derived asks; and the search hits of an experiment's
 * search spans. The spans, summaries and events are seeded in ClickHouse, the turns in Postgres.
 */

const NOW = new Date("2026-11-05T00:00:00Z");
const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-04T00:00:00Z") };
const EXPERIMENT = "ranker";
const TURN = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const EVENT = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;

let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: SessionsDb;

before(async () => {
  await clearTraceData();
  database = await traceDatabase();
  db = database.db as unknown as SessionsDb;
  await seed();
});

after(async () => {
  await database.client.close();
});

test("the Sessions list finds runtime-lane traces through their steps' events", async () => {
  const all = await read("all", () => listSessionList(PROJECT, { filter: "all", now: NOW }, db));
  assert.deepEqual(all.items.map((row) => row.id).sort(), ["s1", "s2"]);
  assert.ok(
    all.items.every((row) => row.traceIds.length > 0),
    "each session has its trace",
  );
  const failed = await read("failed", () =>
    listSessionList(PROJECT, { filter: "failed", now: NOW }, db),
  );
  assert.deepEqual(
    failed.items.map((row) => row.id),
    ["s2"],
  );
  const matched = await read("trace filter", () =>
    listSessionList(PROJECT, { filter: "all", traces: { status: "failed" }, now: NOW }, db),
  );
  assert.deepEqual(
    matched.items.map((row) => row.id),
    ["s2"],
  );
});

test("the Sessions tab summary", async () => {
  const aggregate = await read("getSessionsAggregate", () =>
    getSessionsAggregate(PROJECT, { ...WINDOW, volumeBucket: "day" }, db),
  );
  assert.equal(aggregate.count, 2);
  assert.equal(aggregate.failed, 1);
});

test("the derived asks", async () => {
  const asks = await read("listCapturedAsks", async () => [
    ...(await listCapturedAsks(PROJECT, ["t1", "t2", "t3"], database.db as never)).entries(),
  ]);
  assert.deepEqual(asks.sort(), [
    ["t1", "Book a flight"],
    ["t2", "42"],
  ]);
  const content = await read("loadPayloadContent", () =>
    loadPayloadContent(PROJECT, "t1", database.db as never),
  );
  assert.equal(content?.ask, "Book a flight");
});

test("the hits of an experiment's search spans", async () => {
  const searches = await read("listArmSearchSpans", () =>
    listArmSearchSpans(PROJECT, EXPERIMENT, WINDOW),
  );
  const hits = searches.flatMap((search) => search.hits);
  assert.deepEqual(hits, [
    { type: "tool", id: "search_flights", rank: 0, score: 1.5 },
    { type: "skill", id: "travel", rank: 1, score: null },
  ]);
});

/** Runs `query`; a failing read fails the test with `label`. */
async function read<T>(label: string, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    throw new Error(label, { cause: error });
  }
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
  const event = (id: string, trace: string, at: string, prompt: unknown) => ({
    id,
    projectId: PROJECT,
    type: OTLP_MODEL_CALL,
    clientEventId: `c-${id}`,
    traceId: trace,
    occurredAt: new Date(at),
    ingestSource: "otlp",
    payload: { prompt },
  });
  await seedTraceEvents([
    event(EVENT(1), "t1", "2026-11-02T09:00:01Z", " Book a flight "),
    event(EVENT(2), "t1", "2026-11-02T09:00:03Z", "Later"),
    event(EVENT(3), "t2", "2026-11-02T10:00:01Z", 42),
    event(EVENT(4), "t3", "2026-11-02T11:00:01Z", null),
    {
      ...event(hitEvent, "t1", "2026-11-02T09:00:01Z", undefined),
      type: "search",
      clientEventId: "c-hit",
      payload: {},
      hits: [
        { rank: 0, targetType: "tool", targetId: "search_flights", score: 1.5 },
        { rank: 1, targetType: "skill", targetId: "travel", score: null },
        { rank: 2, targetType: "other", targetId: "x", score: 0.1 },
      ],
    },
  ]);
  await database.client.exec(`
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, ended_by, started_at, ended_at, last_received_at, abandoned, re_search_count) values
      ${turn(1, "s1", "2026-11-02T09:00:05Z")}, ${turn(2, "s2", "2026-11-02T10:00:05Z")};
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${TURN(1)}', '${PROJECT}', 1, 'model_call', '${OTLP_MODEL_CALL}', '${EVENT(1)}', '2026-11-02T09:00:01Z', '2026-11-02T09:00:01Z'),
      ('${TURN(2)}', '${PROJECT}', 1, 'model_call', '${OTLP_MODEL_CALL}', '${EVENT(3)}', '2026-11-02T10:00:01Z', '2026-11-02T10:00:01Z');
  `);
  await database.copyToClickHouse();
}
