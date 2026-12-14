import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import {
  insertEventsWithMetrics,
  insertOtelLogs,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import "@/lib/ingest/trace-events/clickhouse-write";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import "@/lib/ledger/turns/clickhouse-write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import "@/lib/views/scorers/clickhouse-write";
import { createScorer, insertTraceScores } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { buildQueuedAgentRuns, markedTraceDays, type RollupCursor } from "./agent-run-rollup";
import { backfillState, runBackfills, startBackfill, telemetryTables } from "./backfill";
import {
  claimRun,
  deleteExpired,
  deleteRemovedProjects,
  reconcile,
  reconcileDue,
} from "./reconcile";
import { copyRunCursor } from "./register";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { readVersion, selectRows, syncKeys } from "./write";

/**
 * The backfill, the reconcile and the deletes beside the dual write to ClickHouse (ADR-0025), with
 * every one of the ten tables, on Postgres (PGlite) and the ClickHouse of `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here. The seeds stand for history from before the dual write: they are
 * written with no ClickHouse URL, so only the backfill brings them to ClickHouse.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const Q = "33333333-3333-4333-8333-333333333333";
const R = "44444444-4444-4444-8444-444444444444";
const S = "55555555-5555-4555-8555-555555555555";
const T = "66666666-6666-4666-8666-666666666666";
const U = "77777777-7777-4777-8777-777777777777";
/** Each project's own ids in the seed: its place here. */
const TAGS = [P, Q, R, S, T, U];
/** "Today" of the tests: the backfill goes from here back to the oldest day. */
const NOW = Date.UTC(2026, 11, 4, 12);
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings, null);
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await restore();
  await ch.drop();
});

const skip = CLICKHOUSE_SKIP;

test("each of the ten tables is registered for the backfill", () => {
  assert.deepEqual(
    telemetryTables()
      .map((table) => table.copy.table)
      .sort(),
    [
      "logs",
      "model_calls",
      "scorers",
      "scores",
      "spans",
      "tool_calls",
      "trace_event_hits",
      "trace_events",
      "trace_tasks",
      "traces",
    ],
  );
});

test("the backfill of a project from an empty ClickHouse gives the rows of Postgres", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  await assertSame(db, P);
  assert.equal((await backfillState(db, P))?.nextDay, null);
});

test("the backfill repairs a wrong ClickHouse: missing, changed, extra and older rows", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  // Wrong: a span gone, a span changed, a trace that Postgres never had, a log on an older day.
  await ch.client.command({ query: `DELETE FROM spans WHERE span_id = '${spanId(2)}'` });
  await ch.client.command({
    query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, started_at, ended_at, model, version)
      SELECT project_id, trace_id, span_id, id, name, started_at, ended_at, 'wrong', version + 1
      FROM spans FINAL WHERE span_id = '${spanId(1)}'`,
  });
  await ch.client.insert({
    table: "traces",
    format: "JSONEachRow",
    values: [
      {
        project_id: P,
        trace_id: "ghost",
        started_at: "2026-12-02 00:00:00",
        updated_at: "2026-12-02 00:00:00",
        version: 1,
      },
    ],
  });
  await ch.client.insert({
    table: "logs",
    format: "JSONEachRow",
    values: [
      {
        project_id: P,
        occurred_at: "2026-11-20 00:00:00",
        trace_id: "",
        id: "old",
        event_name: "x",
        received_at: "2026-11-20 00:00:00",
        version: 1,
      },
    ],
  });
  await backfill(db, P);
  await assertSame(db, P);
});

test("a stopped backfill goes on from the day where it stopped, while new writes arrive", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  const state = await startBackfill(ch.client, db, P, NOW);
  assert.equal(state.newestDay, "2026-12-04");
  assert.equal(state.oldestDay, "2026-12-01");
  // A clock that runs out after the first day: the run stops there.
  let ticks = 0;
  await runBackfills(ch.client, db, { timeBudgetMs: 1, now: () => (ticks++ < 2 ? 0 : 1) });
  assert.equal((await backfillState(db, P))?.nextDay, "2026-12-03");

  // New spans arrive while it runs, and the dual write stores them in both.
  const back = await setClickHouseForWrites(ch.settings);
  try {
    await insertOtelSpans(P, [span(9, "t9", "2026-12-02T08:00:00Z")], db);
  } finally {
    await back();
  }
  const written = await ch.client.query({
    query: `SELECT count() AS n FROM spans FINAL WHERE id = '${uuid(9)}'`,
    format: "JSONEachRow",
  });
  assert.deepEqual(await written.json(), [{ n: 1 }], "the new span is in ClickHouse at once");

  await runBackfills(ch.client, db);
  assert.equal((await backfillState(db, P))?.nextDay, null);
  await assertSame(db, P);
});

test("the reconcile logs nothing for equal stores, and logs and repairs a day that differs", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  const logged: Record<string, unknown>[] = [];
  const log = (_: string, fields: Record<string, unknown>) => {
    logged.push(fields);
  };
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log };
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
  assert.deepEqual(logged, []);

  await ch.client.command({ query: `DELETE FROM scores WHERE trace_id = 't2'` });
  const found = await reconcile(ch.client, db, window);
  assert.deepEqual(logged, [
    { projectId: P, table: "scores", day: "2026-12-02", postgres: 1, clickhouse: 0 },
  ]);
  assert.equal(found.repaired, 1);
  await assertSame(db, P);
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

test("the backfill of trace events from an empty ClickHouse, while new events arrive, ends with the rows of Postgres", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await startBackfill(ch.client, db, P, NOW);
  // A clock that runs out after the first day (2026-12-04): the run stops there.
  let ticks = 0;
  await runBackfills(ch.client, db, { timeBudgetMs: 1, now: () => (ticks++ < 2 ? 0 : 1) });
  assert.equal((await backfillState(db, P))?.nextDay, "2026-12-03");

  // New events arrive through the dual write: on a day the backfill still has to do, on one it
  // did, and an OTLP row that the SDK's own event then supersedes (a delete).
  const back = await setClickHouseForWrites(ch.settings);
  try {
    const { valid } = parseTraceEvents([
      liveSearch("live-1", Date.UTC(2026, 11, 1, 15)),
      liveSearch("live-2", Date.UTC(2026, 11, 4, 8)),
    ]);
    await insertTraceEvents(
      P,
      valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
      db as never,
    );
    const otlp = parseTraceEvents([liveSearch("live-3", Date.UTC(2026, 11, 2, 15))]).valid;
    await insertTraceEvents(
      P,
      otlp.map((event) => ({
        ...event,
        ingestSource: "otlp" as const,
        clientEventId: `otlp:${event.clientEventId}`,
      })),
      db as never,
    );
    await insertTraceEvents(
      P,
      otlp.map((event) => ({ ...event, ingestSource: "runtime" as const })),
      db as never,
    );
  } finally {
    await back();
  }
  assert.equal(await chCount("trace_events", P), 3, "the new events are in ClickHouse at once");

  await runBackfills(ch.client, db);
  assert.equal((await backfillState(db, P))?.nextDay, null);
  await assertSame(db, P);
  assert.equal(await chCount("trace_events", P), 5);
  assert.equal(await chCount("trace_event_hits", P), 2 + 3 * 2);
});

test("the reconcile reports and repairs a missing day of trace events and their hits", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  const logged: Record<string, unknown>[] = [];
  const log = (_: string, fields: Record<string, unknown>) => {
    logged.push(fields);
  };
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log };
  for (const table of ["trace_events", "trace_event_hits"]) {
    await ch.client.command({
      query: `DELETE FROM ${table} WHERE toDate(event_time) = '2026-12-02'`,
    });
  }
  const found = await reconcile(ch.client, db, window);
  assert.deepEqual(logged, [
    { projectId: P, table: "trace_events", day: "2026-12-02", postgres: 1, clickhouse: 0 },
    { projectId: P, table: "trace_event_hits", day: "2026-12-02", postgres: 2, clickhouse: 0 },
  ]);
  assert.equal(found.repaired, 2);
  await assertSame(db, P);
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

/** A search with two hits, received when it happened (settled for the reconcile). */
function liveSearch(eventId: string, ts: number): Record<string, unknown> {
  return {
    v: 2,
    ts,
    session_id: "s",
    source_id: "live",
    event_id: eventId,
    type: "search",
    query: "q",
    hits: [{ tool_id: "a", score: 1 }, { tool_id: "b" }],
  };
}

/**
 * Staging, 2026-12-11 (RTL-2207): 256 model calls whose metrics' event time is past midnight of
 * their event's day. The copy writes the call on the day of the event time, and the reconcile
 * counted it on the day of the event: each such day differed, and the repair never ended it.
 */
test("the reconcile counts a model call on the day the copy writes it: its metrics' event time", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await insertEventsWithMetrics(
    P,
    [
      {
        event: {
          projectId: P,
          occurredAt: new Date("2026-12-02T23:59:50Z"),
          model: "gpt-4o",
          dedupeHash: `${P}-midnight`,
          traceId: "t2",
        },
        metric: {
          eventTime: new Date("2026-12-03T00:00:05Z"),
          tokensByCategory: {
            skills: 0,
            tools: 0,
            history: 1,
            memory: 0,
            user_input: 1,
            unattributed: 0,
          },
          splits: { history_cached: 0, history_uncached: 1, tools_used: 0, tools_unused: 0 },
          categorizerVersion: 1,
        },
      },
    ],
    db,
  );
  await backfill(db, P);
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log: () => {} };
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

/**
 * Production, 2026-12-11 (RTL-2227): the reconcile counted Postgres, then ClickHouse. A project
 * that sends spans all the time had 26 to 49 more spans in ClickHouse by then, and each hourly run
 * copied that day again. Here a span arrives (Postgres, then the dual write) right before and right
 * after each ClickHouse count.
 */
test("the reconcile reports no difference for a project that receives rows between the two counts", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  let arrived = 0;
  const arrive = async () => {
    arrived += 1;
    const now = new Date();
    const row = span(200 + arrived, "t-live", "2026-12-03T11:00:00Z", { receivedAt: now });
    await insertOtelSpans(P, [row], db);
    await syncKeys(ch.client, db, spansReader, P, [row.id], await readVersion(db));
  };
  const busy = withQueryHook(ch.client, async (query, run) => {
    if (!/count\(\) AS n/.test(query)) return run();
    await arrive();
    const result = await run();
    await arrive();
    return result;
  });
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log: () => {} };
  const result = await reconcile(busy, db, window);
  assert.ok(arrived > 0, "spans arrived during the reconcile");
  assert.deepEqual(result.differences, []);
  assert.equal(result.repaired, 0, "no day is copied again");
});

test("a day that differs only until the dual write lands is counted again and not repaired", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  // The score of t2 is in Postgres; its ClickHouse write lands right after the first count.
  await ch.client.command({ query: `DELETE FROM scores WHERE trace_id = 't2'` });
  let landed = false;
  const late = withQueryHook(ch.client, async (query, run) => {
    const result = await run();
    if (!landed && /FROM `scores`/.test(query) && /count\(\) AS n/.test(query)) {
      landed = true;
      const keys = await selectRows<{ k: string }>(
        db,
        sql`select scorer_id::text || ':' || trace_id as k from trace_scores where trace_id = 't2'`,
      );
      const scores = telemetryTables().find((table) => table.copy.table === "scores");
      assert.ok(scores);
      await syncKeys(
        ch.client,
        db,
        scores.copy,
        P,
        keys.map((row) => row.k),
        await readVersion(db),
      );
    }
    return result;
  });
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log: () => {} };
  const result = await reconcile(late, db, window);
  assert.ok(landed);
  assert.deepEqual(result.differences, []);
  assert.equal(result.repaired, 0);
});

test("the reconcile still finds and repairs a real missing span while rows arrive", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  await ch.client.command({ query: `DELETE FROM spans WHERE span_id = '${spanId(3)}'` });
  let arrived = 0;
  const busy = withQueryHook(ch.client, async (query, run) => {
    if (/count\(\) AS n/.test(query)) {
      arrived += 1;
      const row = span(300 + arrived, "t-live", "2026-12-02T11:00:00Z", { receivedAt: new Date() });
      await insertOtelSpans(P, [row], db);
      await syncKeys(ch.client, db, spansReader, P, [row.id], await readVersion(db));
    }
    return run();
  });
  const logged: Record<string, unknown>[] = [];
  const window = {
    from: "2026-11-01",
    to: "2026-12-05",
    projectIds: [P],
    log: (_: string, fields: Record<string, unknown>) => {
      logged.push(fields);
    },
  };
  const found = await reconcile(busy, db, window);
  assert.deepEqual(logged, [
    { projectId: P, table: "spans", day: "2026-12-02", postgres: 1, clickhouse: 0 },
  ]);
  assert.equal(found.repaired, 1);
  assert.equal(await chCount("spans", P), 4 + arrived, "the missing span is back");
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

/**
 * Production, 2026-12-12: the daily `reconcile_all` counted a large project's spans from 1970 in
 * one statement, and the hourly one its last two days, each reading every span row for its
 * `received_at`. Both passed the 115 s statement timeout. Now Postgres counts one day per
 * statement, only the days that have spans, and each count is an index-only scan.
 */
test("the reconcile counts Postgres spans one day per statement, only the days with spans", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  // Spans of another project, so that a count of P's days by its index is the cheap plan.
  await db.execute(sql`insert into otel_spans (id, project_id, trace_id, span_id, name, kind,
      span_class, started_at, ended_at, duration_ms, status_code, attributes, received_at)
    select gen_random_uuid(), ${Q}::uuid, 'tq' || i, lpad(to_hex(i), 16, '0'), 'x', 1, 'other',
      '2026-12-02T00:00:00Z'::timestamptz + i * interval '1 second',
      '2026-12-02T00:00:00Z'::timestamptz + i * interval '1 second', 0, 1, '{}'::jsonb,
      '2026-12-02T00:00:00Z'::timestamptz
    from generate_series(1, 4000) as i`);
  const client = (db as unknown as { $client: PGlite }).$client;
  await client.exec("vacuum analyze otel_spans");
  // A span with a start from a wrong clock, decades back, missing in ClickHouse.
  await insertOtelSpans(P, [span(400, "t-old", "1971-03-01T10:00:00Z")], db);
  const statements: { sql: string; params: unknown[] }[] = [];
  const watched = new Proxy(db, {
    get(target, name) {
      if (name === "execute") {
        return (query: SQL) => {
          const built = new PgDialect().sqlToQuery(query);
          if (/from otel_spans s/.test(built.sql)) statements.push(built);
          return target.execute(query);
        };
      }
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const logged: Record<string, unknown>[] = [];
  const found = await reconcile(ch.client, watched, {
    from: "1970-01-01",
    to: "2026-12-05",
    projectIds: [P],
    log: (_: string, fields: Record<string, unknown>) => {
      logged.push(fields);
    },
  });
  assert.deepEqual(logged, [
    { projectId: P, table: "spans", day: "1971-03-01", postgres: 1, clickhouse: 0 },
  ]);
  assert.equal(found.repaired, 1);

  const counts = statements.filter(({ sql }) => /count\(\*\)/.test(sql));
  const days = counts.map(({ params }) => {
    const [from, to] = params.map(String);
    assert.equal(Date.parse(to ?? "") - Date.parse(from ?? ""), 86_400_000, `${from} is one day`);
    return from?.slice(0, 10);
  });
  // The days with spans, then the second count of the day that differs.
  assert.deepEqual(days, ["1971-03-01", "2026-12-01", "2026-12-02", "2026-12-03", "1971-03-01"]);
  for (const statement of statements.filter((one) => !/delete|insert/i.test(one.sql))) {
    const { rows } = await client.query<{ "QUERY PLAN": string }>(
      `explain ${statement.sql}`,
      statement.params,
    );
    const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
    if (counts.includes(statement)) {
      assert.match(plan, /Index Only Scan using otel_spans_project_started_received_idx/, plan);
    } else {
      assert.doesNotMatch(plan, /Seq Scan/, plan);
    }
  }
});

/**
 * The ClickHouse client with `hook` around each read: `run` sends the read. The writes go through
 * as they are.
 */
function withQueryHook(
  client: TestClickHouse["client"],
  hook: (query: string, run: () => ReturnType<TestClickHouse["client"]["query"]>) => unknown,
): TestClickHouse["client"] {
  return new Proxy(client, {
    get(target, name) {
      if (name === "query") {
        return (params: Parameters<TestClickHouse["client"]["query"]>[0]) =>
          hook(params.query, () => target.query(params));
      }
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Staging, 2026-12-11: ClickHouse came on empty, backfills of 21 projects were started, and the
 * first daily `reconcile_all` repaired every missing day of every project inside one drain step,
 * with no time limit (about 20 s a day of 22k spans). No drain finished in 30 minutes, so the
 * backfill step never ran again. Here each ClickHouse insert costs 2 s of a mocked clock, and each
 * drain runs the copy steps in the order of `register.ts`.
 */
test("drains right after ClickHouse comes on stay in their budget, and the backfills of projects started at once all finish", {
  skip,
}, async () => {
  const db = await setup();
  const more = [R, S, T, U];
  await db.execute(
    sql.raw(`insert into projects (id, organization_id, name, slug) values
      ${more.map((id, n) => `('${id}', '${ORG}', 'More ${n}', 'more-${n}')`).join(", ")}`),
  );
  const all = [P, Q, ...more];
  for (const projectId of all) await seed(db, projectId);
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const slow = slowInserts(ch.client, 2_000);
    // Five backfills started at the same moment; U has none: the reconcile finds it.
    const started = all.filter((projectId) => projectId !== U);
    for (const projectId of started) await startBackfill(slow, db, projectId, Date.now());
    const budget = 20_000;
    let drains = 0;
    let stored = new Map<string, string | null>();
    while (drains < 60) {
      drains += 1;
      const begin = Date.now();
      await deleteRemovedProjects(slow, db);
      await runBackfills(slow, db);
      await reconcileDue(slow, db);
      // Each step may pass its budget by the one project-day it was in: 10 tables of 2 s.
      const took = Date.now() - begin;
      assert.ok(took <= 2 * (budget + 20_000), `drain ${drains} took ${took / 1000} s`);
      // A drain goes on from the day each backfill stored, never from its start again.
      const states = await Promise.all(all.map((projectId) => backfillState(db, projectId)));
      for (const state of states) {
        if (!state) continue;
        const before = stored.get(state.projectId);
        if (before) assert.ok(!state.nextDay || state.nextDay <= before, state.projectId);
      }
      stored = new Map(
        states.flatMap((state) => (state ? [[state.projectId, state.nextDay]] : [])),
      );
      if (states.every((state) => !state || state.finishedAt)) break;
      mock.timers.tick(60_000);
    }
    for (const projectId of started) {
      assert.ok((await backfillState(db, projectId))?.finishedAt, `${projectId} finished`);
    }
    for (const projectId of all) await assertSame(db, projectId);
  } finally {
    mock.timers.reset();
  }
});

test("a reconcile that is due runs in one process: the second claim at once is refused", {
  skip,
}, async () => {
  const db = await setup();
  assert.equal(await claimRun(db, "reconcile_all", 86_400_000, NOW), true);
  assert.equal(await claimRun(db, "reconcile_all", 86_400_000, NOW), false);
  assert.equal(await claimRun(db, "reconcile_all", 86_400_000, NOW + 86_400_000), true);
});

/** The client, with each insert taking `ms` of the mocked clock: the cost of a copy is its writes. */
function slowInserts(client: TestClickHouse["client"], ms: number): TestClickHouse["client"] {
  return new Proxy(client, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== "insert" || typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        mock.timers.tick(ms);
        return value.apply(target, args);
      };
    },
  });
}

test("the build of the agent run rollup keeps its place in telemetry_copy_runs", {
  skip,
}, async () => {
  const db = await setup();
  const cursor = copyRunCursor(db, "agent_run_rollup_build");
  assert.equal(await cursor.read(), null);
  await cursor.save(1_796_000_000_000_001);
  assert.equal(await cursor.read(), 1_796_000_000_000_001);
  await cursor.save(1_796_000_000_000_002);
  assert.equal(await cursor.read(), 1_796_000_000_000_002);
});

test("the retention deletes expired rows outside held projects; a deleted project loses its rows", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await seed(db, Q);
  await backfill(db, P);
  await backfill(db, Q);
  await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
  assert.equal(await builtRollupRows(P), 1);
  assert.equal(await builtRollupRows(Q), 1);
  // Q is on hold: its rows stay, however old.
  await db.execute(sql`insert into org_holds (project_id) values (${Q}::uuid)`);
  // Every seeded span was received on 2026-12-01..03; 30 days later they are past the retention.
  await deleteExpired(ch.client, db, Date.UTC(2027, 3, 1));
  // The rollup of P's expired agent span is marked, so it is read from the spans again.
  assert.equal(await builtRollupRows(P), 0);
  assert.equal(await builtRollupRows(Q), 1);
  assert.equal(await chCount("spans", P), 0);
  assert.equal(await chCount("logs", P), 0);
  assert.equal(await chCount("traces", P), 0);
  assert.ok((await chCount("spans", Q)) > 0);
  assert.ok((await chCount("traces", Q)) > 0);
  // A table Postgres keeps (scores) keeps its rows.
  assert.ok((await chCount("scores", P)) > 0);

  await db.execute(sql`insert into telemetry_project_deletes (project_id) values (${Q}::uuid)`);
  assert.equal(await deleteRemovedProjects(ch.client, db), 1);
  for (const table of telemetryTables()) {
    assert.equal(await chCount(table.copy.table, Q), 0, table.copy.table);
  }
  assert.equal(await chCount("agent_run_rollup", Q), 0);
  assert.equal(await chCount("agent_run_marks", Q), 0);
});

/** The trace-days of a project's agent run rollup that a read takes runs from (built, not marked). */
async function builtRollupRows(projectId: string): Promise<number> {
  const result = await ch.client.query({
    query: `SELECT count() AS n FROM agent_run_rollup FINAL
      WHERE project_id = {projectId:String} AND notEmpty(runs)
        AND (project_id, day, trace_id) NOT IN (${markedTraceDays("project_id = {projectId:String}")})`,
    query_params: { projectId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n);
}

function memoryCursor(): RollupCursor {
  let at: number | null = null;
  return {
    read: async () => at,
    save: async (next) => {
      at = next;
    },
  };
}

async function backfill(db: Db, projectId: string): Promise<void> {
  await startBackfill(ch.client, db, projectId, NOW);
  await runBackfills(ch.client, db, { projectId });
}

async function chCount(table: string, projectId: string): Promise<number> {
  const result = await ch.client.query({
    query: `SELECT count() AS n FROM ${table} FINAL WHERE project_id = '${projectId}'`,
    format: "JSONEachRow",
  });
  return Number(((await result.json()) as { n: string }[])[0]?.n);
}

/** What each table is compared on: its key and a column that changes, as text. */
const COMPARED: Record<string, { pg: (p: string) => string; ch: (p: string) => string }> = {
  spans: {
    pg: (p) =>
      `select id::text as k, coalesce(model, '') as a from otel_spans where project_id = '${p}'`,
    ch: (p) => `SELECT id AS k, ifNull(model, '') AS a FROM spans FINAL WHERE project_id = '${p}'`,
  },
  logs: {
    pg: (p) => `select id::text as k, event_name as a from otel_logs where project_id = '${p}'`,
    ch: (p) => `SELECT id AS k, event_name AS a FROM logs FINAL WHERE project_id = '${p}'`,
  },
  traces: {
    pg: (p) =>
      `select trace_id as k, input_tokens::text as a from otel_trace_summaries where project_id = '${p}'`,
    ch: (p) =>
      `SELECT trace_id AS k, toString(input_tokens) AS a FROM traces FINAL WHERE project_id = '${p}'`,
  },
  scores: {
    pg: (p) =>
      `select scorer_id::text || ':' || trace_id as k, value::text as a from trace_scores where project_id = '${p}'`,
    ch: (p) =>
      `SELECT concat(scorer_id, ':', trace_id) AS k, toString(value) AS a FROM scores FINAL WHERE project_id = '${p}'`,
  },
  scorers: {
    pg: (p) => `select id::text as k, name as a from trace_scorers where project_id = '${p}'`,
    ch: (p) => `SELECT scorer_id AS k, name AS a FROM scorers FINAL WHERE project_id = '${p}'`,
  },
  model_calls: {
    pg: (p) =>
      `select id::text as k, coalesce(model, '') as a from events where project_id = '${p}'`,
    ch: (p) =>
      `SELECT id AS k, ifNull(model, '') AS a FROM model_calls FINAL WHERE project_id = '${p}'`,
  },
  tool_calls: {
    pg: (p) => `select id::text as k, tool_id as a from trace_events where project_id = '${p}'
      and type in ('invoke_end', 'invoke_error') and tool_id is not null`,
    ch: (p) => `SELECT id AS k, tool AS a FROM tool_calls FINAL WHERE project_id = '${p}'`,
  },
  trace_events: {
    pg: (p) => `select id::text as k, type || ':' || to_char(received_at at time zone 'UTC',
        'YYYY-MM-DD HH24:MI:SS.US') as a from trace_events where project_id = '${p}'`,
    ch: (
      p,
    ) => `SELECT id AS k, concat(type, ':', toString(received_at)) AS a FROM trace_events FINAL
      WHERE project_id = '${p}'`,
  },
  trace_event_hits: {
    pg: (p) => `select trace_event_id::text || ':' || rank as k, target_id as a
      from trace_event_hits where project_id = '${p}'`,
    ch: (p) => `SELECT concat(trace_event_id, ':', toString(rank)) AS k, target_id AS a
      FROM trace_event_hits FINAL WHERE project_id = '${p}'`,
  },
  trace_tasks: {
    pg: (p) => `select substr(turn_key, 6) as k, workflow_id as a from trace_turns
      where project_id = '${p}' and workflow_id is not null`,
    ch: (p) => `SELECT trace_id AS k, arrayStringConcat(tasks, ',') AS a FROM trace_tasks FINAL
      WHERE project_id = '${p}'`,
  },
};

async function assertSame(db: Db, projectId: string): Promise<void> {
  for (const [table, query] of Object.entries(COMPARED)) {
    const pg = (await selectRows<{ k: string; a: string }>(db, sql.raw(query.pg(projectId))))
      .map((row) => `${row.k}=${row.a}`)
      .sort();
    const result = await ch.client.query({ query: query.ch(projectId), format: "JSONEachRow" });
    const inCh = ((await result.json()) as { k: string; a: string }[])
      .map((row) => `${row.k}=${row.a}`)
      .sort();
    assert.ok(pg.length > 0, `${table}: the fixture has rows`);
    assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the rows of Postgres`);
  }
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${P}', '${ORG}', 'Agent', 'agent'), ('${Q}', '${ORG}', 'Other', 'other');
  `);
  for (const table of [
    ...Object.keys(COMPARED),
    "agent_run_rollup",
    "agent_run_marks",
    "agent_run_rollup_queue",
  ]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

/** Three days of telemetry in every table, through the write paths and raw SQL (as RQL fixtures). */
async function seed(db: Db, projectId = P): Promise<void> {
  await insertOtelSpans(
    projectId,
    [
      span(1, "t1", "2026-12-01T10:00:00Z", { model: "m-a", inputTokens: 5, agentKey: "planner" }),
      span(2, "t1", "2026-12-01T10:00:01Z", { parentSpanId: spanId(1) }),
      span(3, "t2", "2026-12-02T10:00:00Z", { model: "m-b", inputTokens: 7 }),
      span(4, "t3", "2026-12-03T10:00:00Z"),
    ].map((row) => ({
      ...row,
      projectId,
      id: `${row.id.slice(0, -3)}${TAGS.indexOf(projectId).toString(16)}${row.id.slice(-2)}`,
    })),
    db,
  );
  await insertOtelLogs(
    projectId,
    [1, 2].map((n) => ({
      id: uuid(100 * (TAGS.indexOf(projectId) + 1) + n),
      projectId,
      receivedAt: new Date(Date.UTC(2026, 11, n, 11)),
      occurredAt: new Date(Date.UTC(2026, 11, n, 11)),
      eventName: "experiment.selected",
      traceId: `t${n}`,
      attributes: {},
    })),
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const scorer = await createScorer(projectId, checkDraft({ name: "Fast" }), "u1", db);
  // The fixture's own clock: the scorer was made on its first day.
  await db.execute(
    sql`update trace_scorers set created_at = '2026-12-01T09:00:00Z' where id = ${scorer}::uuid`,
  );
  await insertTraceScores(
    ["t1", "t2"].map((traceId, n) => ({
      scorerId: scorer,
      projectId,
      traceId,
      value: 1,
      passed: true,
      confidence: null,
      traceStartedAt: new Date(Date.UTC(2026, 11, n + 1, 10)),
    })),
    db,
  );
  const at = new Date(Date.UTC(2026, 11, 2, 9));
  await insertEventsWithMetrics(
    projectId,
    [
      {
        event: {
          projectId,
          occurredAt: at,
          // The fixture's own clock: received when it happened, long settled for the reconcile.
          receivedAt: at,
          model: "gpt-4o",
          dedupeHash: `${projectId}-h1`,
          traceId: "t2",
        },
        metric: {
          eventTime: at,
          tokensByCategory: {
            skills: 0,
            tools: 0,
            history: 3,
            memory: 0,
            user_input: 1,
            unattributed: 0,
          },
          splits: { history_cached: 0, history_uncached: 3, tools_used: 0, tools_unused: 0 },
          categorizerVersion: 1,
        },
      },
    ],
    db,
  );
  const { valid } = parseTraceEvents([
    {
      v: 2,
      ts: Date.UTC(2026, 11, 3, 9),
      session_id: "s",
      source_id: "w",
      event_id: `${projectId}-e1`,
      type: "invoke_end",
      tool_id: "search",
      trace_id: "t3",
    },
    {
      v: 2,
      ts: Date.UTC(2026, 11, 2, 9, 30),
      session_id: "s",
      source_id: "w",
      event_id: `${projectId}-e2`,
      type: "search",
      query: "find",
      hits: [{ tool_id: "search", score: 0.8 }, { tool_id: "fetch" }],
      trace_id: "t2",
    },
  ]);
  await insertTraceEvents(
    projectId,
    valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
    db as never,
  );
  // The fixture's own clock: received when it happened, long settled for the reconcile.
  await db.execute(
    sql`update trace_events set received_at = occurred_at where project_id = ${projectId}::uuid`,
  );
  await db.execute(sql`insert into trace_turns (project_id, session_id, turn_key, turn_source, lane,
      status, started_at, ended_at, last_received_at, workflow_id)
    values (${projectId}::uuid, 's1', 'otlp:t1', 'otlp', 'otlp', 'closed',
      '2026-12-01T10:00:00Z', '2026-12-01T10:01:00Z', now(), 'checkout')`);
}

function span(
  n: number,
  trace: string,
  start: string,
  overrides: Partial<NewOtelSpan> = {},
): NewOtelSpan {
  const startedAt = new Date(start);
  return {
    id: uuid(n),
    projectId: P,
    receivedAt: startedAt,
    traceId: trace,
    spanId: spanId(n),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: overrides.model ? "llm_call" : "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: {},
    ...overrides,
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}
