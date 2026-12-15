import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import "@/lib/ingest/trace-events/clickhouse-write";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { runBackfills, startBackfill } from "@/lib/platform/clickhouse/backfill";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import type { CopyDb } from "@/lib/platform/clickhouse/write";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { listProjectsWithUnclusteredEvents } from "@/lib/readings/intent-engine/jobs";
import { type FoldJobDeps, foldProjectIntentGraph } from "@/lib/readings/intent-graph/fold-job";
import {
  advanceIntentGraphFoldCursor,
  enqueueFoldIntentGraphJob,
  getIntentGraph,
  getIntentGraphFoldCursor,
  type IntentGraphDb,
  listFoldableTraceEvents,
  listIntentGraphRuntimeStatus,
  listLastFoldedAsks,
  listProjectsWithUnfoldedEvents,
  listRecentLearningSources,
  listTraceEventHitsForEvents,
  putIntentGraph,
  syncIntentGraphLiveFromStatus,
  upsertIntentGraphShadowTurns,
} from "@/lib/readings/intent-graph/queries";
import { categorizeProjectQueries } from "@/lib/readings/query-intents/pipeline";
import {
  advanceQueryIntentsWatermark,
  enqueueDueQueryCategorizations,
  getQueryIntentsByNormalizedTexts,
  getQueryIntentsWatermark,
  listNewSearchQueryEvents,
  listQueryIntentsForMatching,
  recordQueryIntentOccurrences,
} from "@/lib/readings/query-intents/queries";
import { readRecentBursts } from "@/lib/readings/session-issues/bursts";
import {
  readProblemEvents,
  readSessionProblemEvents,
  readToolMedians,
} from "@/lib/readings/session-issues/queries";
import { errorMessagesFor } from "@/lib/readings/tool-explorer/ledger";
import { loadModelOnlyTraces } from "@/lib/readings/topics/queries";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";

/**
 * The intent graph, the query intents, the intent engine's safety net, topics, session issues
 * and the tool explorer read the same trace events from ClickHouse as from Postgres (ADR-0025,
 * RTL-2266): each moved query, an intent graph fold and a query-intents run. Two PGlite
 * databases hold the same events; the events of one reach ClickHouse through the backfill. The
 * second one's Postgres events are scrambled before its runs, so they can only match by reading
 * ClickHouse. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const BASE = Date.parse("2026-12-10T09:00:00Z");
const WINDOW = { from: new Date("2026-12-09T00:00:00Z"), to: new Date("2026-12-11T00:00:00Z") };

/** The fold's clock, an hour past the seed: every event is old enough to fold. */
const FOLD_NOW = new Date(Date.now() + 3_600_000);

type Db = IntentGraphDb & Parameters<typeof insertTraceEvents>[2];
type Seeded = { client: PGlite; db: Db };
let pg: Seeded;
let other: Seeded;
let clickHouse: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  pg = await seed();
  other = await seed();
  clickHouse = await createTestClickHouse();
  const copyDb = pg.db as unknown as CopyDb;
  await startBackfill(clickHouse.client, copyDb, PROJECT_ID);
  for (;;) {
    const run = await runBackfills(clickHouse.client, copyDb, { timeBudgetMs: 600_000 });
    if (run.days === 0) break;
  }
  restore = await setClickHouseForWrites(clickHouse.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await clickHouse.drop();
  await pg.client.close();
  await other.client.close();
});

/** SDK events of six sessions, each one or two declared turns, sent by two sources. */
function sdkEvents(): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let seq = 0;
  const event = (session: number, minute: number, body: Record<string, unknown>) => {
    seq += 1;
    out.push({
      v: 2,
      ts: BASE + session * 3_600_000 + minute * 60_000 + seq,
      session_id: `s${session}`,
      source_id: session % 2 === 0 ? "acme-app" : "other-app",
      event_id: `evt-${seq}`,
      ...body,
    });
  };
  const asks = ["why is the build broken", "send the weekly report", "find the flaky test"];
  for (let session = 0; session < 6; session += 1) {
    for (let n = 0; n < 2; n += 1) {
      const turnId = `turn-${session}-${n}`;
      const ask = asks[(session + n) % asks.length] as string;
      const tool = ["gh_run_list", "send_email", "ci_rerun"][(session + n) % 3] as string;
      event(session, n * 10, {
        type: "turn_start",
        turn_id: turnId,
        ...(session === 3 ? {} : { user_message: `please: ${ask}` }),
      });
      event(session, n * 10 + 1, {
        type: "search",
        query: ask,
        origin: "agent",
        top_k: 2,
        turn_id: turnId,
        hits: [
          { tool_id: "docker_build", score: 0.6 },
          { tool_id: tool, score: 0.5 },
        ],
        ...(session % 3 === 0
          ? { base_hits: [{ tool_id: tool }, { tool_id: "docker_build" }] }
          : {}),
      });
      event(session, n * 10 + 2, { type: "invoke_start", tool_id: tool, turn_id: turnId });
      event(
        session,
        n * 10 + 3,
        session % 2 === 0
          ? {
              type: "invoke_error",
              tool_id: tool,
              turn_id: turnId,
              took_ms: 40,
              error: "timeout after 30s",
            }
          : { type: "invoke_end", tool_id: tool, turn_id: turnId, took_ms: 20 + session * 10 },
      );
      event(session, n * 10 + 4, { type: "gateway_search", query: `${ask} again`, hits: 3 });
    }
  }
  return out;
}

async function seed(): Promise<Seeded> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as Db;
  const { valid, rejected } = parseTraceEvents(sdkEvents());
  assert.equal(rejected.length, 0);
  await insertTraceEvents(
    PROJECT_ID,
    valid.map((e) => ({ ...e, ingestSource: "runtime" })),
    db,
  );
  // Plain OTel traces, received earlier with microseconds: the OTLP lane.
  const otlp = (
    n: number,
    type: string,
    trace: string,
    minute: number,
    payload: Record<string, unknown>,
    tool?: string,
  ) =>
    client.query(
      `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at,
         client_event_id, trace_id, span_id, ingest_source, source_id, tool_id, took_ms, error_message, payload)
       values ($1::uuid, $2, $3, $4, $5::timestamptz, $6::timestamptz, $1::text, $4, $7, 'otlp', 'otel-agent',
         $8, $9, $10, $11::jsonb)`,
      [
        `99999999-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
        PROJECT_ID,
        type,
        trace,
        new Date(BASE - 3_600_000 + minute * 60_000).toISOString(),
        `2026-12-10 07:${String(minute).padStart(2, "0")}:00.12345${n % 10}+00`,
        `span-${n}`,
        tool ?? null,
        tool ? 15 * n : null,
        type === "invoke_error" ? "card declined" : null,
        JSON.stringify(payload),
      ],
    );
  let n = 0;
  for (let trace = 0; trace < 4; trace += 1) {
    const id = `otrace-${trace}`;
    await otlp(++n, "otlp_model_call", id, trace * 5, {
      prompt: `book a flight ${trace}`,
      model: "m",
    });
    await otlp(++n, "invoke_end", id, trace * 5 + 1, {}, "flights_search");
    await otlp(++n, trace % 2 ? "invoke_error" : "invoke_end", id, trace * 5 + 2, {}, "charge");
    await otlp(++n, "otlp_model_call", id, trace * 5 + 3, { prompt: `book a flight ${trace} now` });
    if (trace === 3) await otlp(++n, "otlp_model_call", id, trace * 5 + 4, { model: "silent" });
  }
  await otlp(++n, "otlp_model_call", "otrace-solo", 40, { prompt: "what is the weather" });
  return { client, db };
}

/** The second database's events, as a read of Postgres would no longer find them. */
async function scramble(client: PGlite): Promise<void> {
  await client.exec(`
    delete from trace_event_hits;
    update trace_events set type = 'scrambled', query = null, payload = '{}'::jsonb,
      error_message = null, session_id = null, trace_id = null;`);
}

async function same<T>(read: () => Promise<T>): Promise<T> {
  const fromPg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(fromPg));
  return fromPg;
}

function normal(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) return normal([...value].sort(byKey));
  if (value instanceof Set) return normal([...value].sort());
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normal(item)]));
  return value;
}

const byKey = (a: [unknown, unknown], b: [unknown, unknown]) =>
  String(a[0]).localeCompare(String(b[0]));

test("the fold's event reads give the same rows from both stores", { skip }, async () => {
  const page = await same(() => listFoldableTraceEvents(PROJECT_ID, new Date(0), pg.db, 5_000, 0));
  assert.ok(page.length > 40);
  assert.ok(page.some((row) => row.lane === "otlp") && page.some((row) => row.baseHitIds));
  // A small page ends inside one received time: the rest of that time is read too.
  const otlpCursor = page.find((row) => row.lane === "otlp")?.receivedAtRaw as string;
  const lastOtlp = page.filter((row) => row.lane === "otlp").at(-1)?.receivedAtRaw as string;
  const cut = await same(() => listFoldableTraceEvents(PROJECT_ID, lastOtlp, pg.db, 3, 0));
  assert.ok(cut.length > 3);
  assert.match(otlpCursor, /\.12345\d\+00$/);
  await same(() => listFoldableTraceEvents(PROJECT_ID, otlpCursor, pg.db, 5_000, 0));
  const withMessages = await same(() =>
    listFoldableTraceEvents(PROJECT_ID, new Date(0), pg.db, 5_000, 0, { userMessages: true }),
  );
  assert.ok(withMessages.length > page.length);
  const searches = page.filter((row) => row.type === "search").map((row) => row.id);
  const hits = await same(() => listTraceEventHitsForEvents(searches, pg.db, PROJECT_ID));
  assert.ok(hits.size > 0);
  await same(() => listTraceEventHitsForEvents(searches, pg.db));
  const traces = ["otrace-0", "otrace-1", "otrace-2", "otrace-3", "otrace-solo", "none"];
  const asks = await same(() => listLastFoldedAsks(PROJECT_ID, traces, otlpCursor, pg.db));
  assert.ok(asks.size > 0);
  await same(() => listLastFoldedAsks(PROJECT_ID, traces, new Date(), pg.db));
  const sources = await same(() => listRecentLearningSources(PROJECT_ID, new Date(0), pg.db));
  assert.deepEqual(new Set(sources.map((s) => s.lane)), new Set(["runtime", "otlp"]));
});

test("the safety nets find the same projects from both stores", { skip }, async () => {
  await enqueueFoldIntentGraphJob(PROJECT_ID, pg.db as never);
  await pg.client.exec(`update jobs set status = 'done', finished_at = now() - interval '2 hours'`);
  await pg.client.exec(`insert into intent_engine_state (project_id) values ('${PROJECT_ID}')`);
  const folds = await same(() =>
    listProjectsWithUnfoldedEvents(pg.db as never, { commitLagMs: 0, retentionDays: 3650 }),
  );
  assert.deepEqual(folds, [{ id: PROJECT_ID }]);
  const engine = await same(() =>
    listProjectsWithUnclusteredEvents(pg.db as never, { commitLagMs: 0, retentionDays: 3650 }),
  );
  assert.deepEqual(engine, [{ id: PROJECT_ID }]);
  await same(() => listProjectsWithUnfoldedEvents(pg.db as never, { retentionDays: 3650 }));
});

test("the query, topic, session-issue and explorer reads give the same rows", {
  skip,
}, async () => {
  const queries = await same(() => listNewSearchQueryEvents(PROJECT_ID, null, pg.db));
  assert.ok(queries.length > 10);
  await same(() => listNewSearchQueryEvents(PROJECT_ID, queries[5]?.occurredAt ?? null, pg.db));
  const traces = await same(() =>
    loadModelOnlyTraces(PROJECT_ID, WINDOW, new Date(), 10, pg.db as never),
  );
  assert.deepEqual(
    traces.map((trace) => trace.traceId),
    ["otrace-solo"],
    "the other traces have a tool step",
  );
  const problems = await same(() => readProblemEvents(pg.db as never, PROJECT_ID, WINDOW));
  assert.ok(problems.rows.length > 20 && problems.rows.some((row) => row.error));
  await same(() => readProblemEvents(pg.db as never, PROJECT_ID, WINDOW, 4));
  await same(() => readSessionProblemEvents(pg.db as never, PROJECT_ID, "s2", WINDOW));
  const medians = await same(() =>
    readToolMedians(pg.db as never, PROJECT_ID, ["gh_run_list", "send_email", "ci_rerun"], WINDOW, {
      ...DEFAULT_PROBLEM_THRESHOLDS,
      slowMinToolCalls: 1,
    }),
  );
  assert.ok(medians.size > 0);
  const errors = problems.rows.filter((row) => row.error).map((row) => row.id);
  const messages = await same(() =>
    errorMessagesFor(
      PROJECT_ID,
      [...errors, "99999999-0000-4000-8000-ffffffffffff"],
      pg.db as never,
    ),
  );
  assert.ok(messages.size > 0);
  const bursts = await same(() =>
    readRecentBursts(pg.db as never, {
      projectId: PROJECT_ID,
      now: new Date("2026-12-10T20:00:00Z"),
      thresholds: {
        ...DEFAULT_PROBLEM_THRESHOLDS,
        burstMinErrors: 2,
        burstMinSessions: 2,
        minIssueSessions: 1,
      },
    }),
  );
  assert.ok(Array.isArray(bursts));
});

test("an intent graph fold gives the same graph with the events only in ClickHouse", {
  skip,
}, async () => {
  const fromPg = await withTelemetryReads("postgres", () => fold(pg));
  await scramble(other.client);
  const fromCh = await withTelemetryReads("clickhouse", () => fold(other));
  assert.ok((fromPg.clusters ?? 0) > 0, "the fixture folds into clusters");
  assert.deepEqual(fromCh, fromPg);
});

test("a query-intents run gives the same intents with the events only in ClickHouse", {
  skip,
}, async () => {
  const fromPg = await withTelemetryReads("postgres", () => categorize(pg));
  const fromCh = await withTelemetryReads("clickhouse", () => categorize(other));
  assert.ok(fromPg.intents.length > 0);
  assert.deepEqual(fromCh, fromPg);
  const due = await withTelemetryReads("clickhouse", () =>
    enqueueDueQueryCategorizations(other.db as never, 1),
  );
  assert.equal(due.enqueued, 0, "the run read every search: none is past the watermark");
});

/** One fold of the project, and what it stored, without write times. */
async function fold(seeded: Seeded) {
  const { db, client } = seeded;
  const deps: Partial<FoldJobDeps> = {
    db: db as never,
    getCursor: (p, tx) => getIntentGraphFoldCursor(p, tx ?? db),
    advanceCursor: (p, t, tx) => advanceIntentGraphFoldCursor(p, t, tx ?? db),
    listEvents: (p, since, tx, limit, lag) =>
      listFoldableTraceEvents(p, since, tx ?? db, limit, lag),
    commitLagMs: 0,
    listHits: (ids, tx, projectId) => listTraceEventHitsForEvents(ids, tx ?? db, projectId),
    listLastFoldedAsks: (p, ids, cursor, tx) => listLastFoldedAsks(p, ids, cursor, tx ?? db),
    getIntentGraph: (p, k, tx) => getIntentGraph(p, k, tx ?? db),
    putIntentGraph: (input, tx) => putIntentGraph(input, tx ?? db),
    loadShadow: async () => null,
    upsertShadowTurns: (p, k, turns, liveAt, tx) =>
      upsertIntentGraphShadowTurns(p, k, turns, liveAt, tx ?? db),
    syncLive: (p, tx) => syncIntentGraphLiveFromStatus(p, tx ?? db),
    listRuntimeStatus: (p) => listIntentGraphRuntimeStatus(p, db),
    enqueueFoldIntentGraphJob: async () => null,
    trackServerEvent: async () => undefined,
    minBatch: 0,
    loadCatalogDriftFacts: async () => ({ catalogToolIds: new Set(), recentlyCalled: new Set() }),
    // One clock for both runs: the graph stamps its build with it.
    now: () => FOLD_NOW,
  };
  const result = await foldProjectIntentGraph(PROJECT_ID, deps);
  assert.equal(result.outcome, "folded");
  return withoutRunClock({
    folded: result.eventsFolded,
    clusters: result.clusterCount,
    cursor: await getIntentGraphFoldCursor(PROJECT_ID, db),
    graphs: await dump(
      client,
      `select graph_key, producer, cluster_count, document - 'built_at' as document, built_from_ts
         from intent_graphs order by graph_key`,
    ),
    clustersTable: await dump(
      client,
      `select to_jsonb(c) - array['id', 'created_at', 'updated_at'] as row
         from intent_graph_clusters c order by graph_key, cluster_id`,
    ),
    edges: await dump(
      client,
      `select to_jsonb(e) - array['id', 'created_at', 'updated_at'] as row
         from intent_graph_edges e order by graph_key, cluster_id, capability_id`,
    ),
  });
}

/** The fold stamps `last_ts` and the build time with its own clock (`compact.ts`): left out. */
function withoutRunClock<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, item) =>
      ["last_ts", "lastTs", "built_from_ts", "builtFromTs", "built_at"].includes(key)
        ? undefined
        : item,
    ),
  ) as T;
}

/** One query-intents run, and the intents and occurrences it stored. */
async function categorize(seeded: Seeded) {
  const db = seeded.db as never;
  const result = await categorizeProjectQueries(PROJECT_ID, {
    getWatermark: (p) => getQueryIntentsWatermark(p, db),
    listNewSearchEvents: (p, since) => listNewSearchQueryEvents(p, since, db),
    lookupExactCanonicals: (p, texts) => getQueryIntentsByNormalizedTexts(p, texts, db),
    listExistingCanonicals: (p) => listQueryIntentsForMatching(p, db),
    recordOccurrences: (p, occurrences) => recordQueryIntentOccurrences(p, occurrences, db),
    advanceWatermark: (p, through) => advanceQueryIntentsWatermark(p, through, db),
  });
  return {
    result,
    watermark: (await getQueryIntentsWatermark(PROJECT_ID, db))?.toISOString(),
    intents: await dump(
      seeded.client,
      `select normalized_text, text, occurrences, member_text
         from query_intents order by normalized_text`,
    ),
    occurrences: await dump(
      seeded.client,
      `select o.trace_event_id, o.intent_index, i.normalized_text
         from query_intent_occurrences o join query_intents i on i.id = o.query_intent_id
        order by o.trace_event_id, o.intent_index`,
    ),
  };
}

async function dump(client: PGlite, query: string): Promise<unknown[]> {
  const rows = (await client.query<Record<string, unknown>>(query)).rows;
  return rows.map((row) => ("row" in row && Object.keys(row).length === 1 ? row.row : row));
}
