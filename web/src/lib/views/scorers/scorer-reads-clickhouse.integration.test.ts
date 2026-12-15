import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { scorersEventSource } from "@/lib/agents/events/sources/scorers";
import { tracesEventSource } from "@/lib/agents/events/sources/traces";
import { readSweepDigest, readTraceTotals } from "@/lib/agents/routines/system/sweep";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import { loadRunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { foldRunSteps } from "@/lib/readings/trace-signals/run-steps/fold";
import { loadStepSpans } from "@/lib/readings/trace-signals/run-steps/query";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";
import {
  ORG,
  PARITY_SCORERS,
  PARITY_WINDOW,
  PROJECT,
  seedMetricParity,
  traceDatabase,
} from "@/lib/synthesis/metrics/trace-fixture";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import "@/lib/views/scorers/clickhouse-write";
import { inSample } from "./sample";
import {
  createScorer,
  latestScores,
  scoredTraceIds,
  scorerSummaries,
  scorerTrend,
  scoresOfTrace,
} from "./store";
import { sweepScorers } from "./sweep";
import { checkDraft } from "./test-support";
import { countMatchingTraces, latestMatchingTraces, loadScorerTraces } from "./traces";
import type { ScorerTarget } from "./types";

/**
 * The scorers, the agents and the trace signals read the same from ClickHouse as from Postgres
 * (ADR-0025): the scorer reads, a scorer sweep (the same scores and cursors from either store),
 * the agents' event sources and sweep digest, and a trace-signal run's input and its fold. The
 * parity fixture is seeded in Postgres and reaches ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
type Db = ReturnType<typeof getDb>;
let database: Awaited<ReturnType<typeof traceDatabase>>;
let db: Db;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  database = await traceDatabase();
  db = database.db as unknown as Db;
  await seedMetricParity(database);
  // Failing calls of one tool on the last day: a cluster of the sweep digest.
  await database.seed(
    [1, 2, 3, 4].map((n) => ({
      id: `e${n}`,
      startedAt: `2026-11-03T1${n}:00:00Z`,
      spans: [{ tool: "search", statusCode: 2 }, { tool: "read" }],
    })),
  );
  await database.client.exec(`
    update otel_trace_summaries set updated_at = started_at + interval '5 minutes'
      where trace_id like 'e%'`);
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, database.db, [PROJECT]);
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await database.client.close();
});

const TARGETS: ScorerTarget[] = [
  { filter: {}, tasks: null },
  { filter: { models: ["model-a"] }, tasks: null },
  { filter: { status: "failed", environments: ["prod"] }, tasks: null },
  { filter: {}, tasks: [] },
  { filter: {}, tasks: ["no-such-task"] },
];

test("the traces a scorer reads are the same from both stores", { skip }, async () => {
  const traces = await same(() =>
    loadScorerTraces(PROJECT, ["t5", "t1", "t2", "e1", "gone", "t4"], db),
  );
  assert.equal(traces.length, 5);
  assert.ok(traces.some((trace) => Object.keys(trace.attributes).length > 0));
  for (const target of TARGETS) {
    await same(() => latestMatchingTraces(PROJECT, target, 3, db));
    await same(() => latestMatchingTraces(PROJECT, target, 100, db));
    await same(() => countMatchingTraces(PROJECT, target, PARITY_WINDOW.since, db));
  }
});

test("the stored results read the same from both stores", { skip }, async () => {
  const since = new Date("2026-10-01T00:00:00Z");
  const summaries = await same(async () => [...(await scorerSummaries(PROJECT, since, db))]);
  assert.equal(summaries.length, 2);
  await same(async () => [...(await scorerSummaries(PROJECT, since, db, "no-such-task"))]);
  for (const scorer of Object.values(PARITY_SCORERS)) {
    await same(() => scorerTrend(PROJECT, scorer, since, db));
    await same(() => latestScores(PROJECT, scorer, 3, db));
    await same(() => latestScores(PROJECT, scorer, 100, db));
    await same(async () => [...(await scoredTraceIds(scorer, ["t1", "t2", "t5", "x"], db))].sort());
  }
  for (const trace of ["t1", "t2", "gone", "x"])
    await same(() => scoresOfTrace(PROJECT, trace, db));
});

test("a scorer sweep gives the same scores and cursors from either store", { skip }, async () => {
  const pg = await sweepWith("postgres");
  const fromCh = await sweepWith("clickhouse");
  assert.ok(pg.scores.length > 10, `${pg.scores.length} scores`);
  assert.deepEqual(fromCh, pg);
});

test("the agents' event sources and sweep digest read the same", { skip }, async () => {
  const window = {
    projects: [{ projectId: PROJECT, organizationId: ORG }],
    since: new Date("2026-10-30T00:00:00Z"),
    now: new Date("2026-11-06T00:00:00Z"),
  };
  const traces = await same(async () =>
    sortByKey(await tracesEventSource(() => db).collect(window)),
  );
  assert.ok(traces.length > 0);
  const scores = await same(async () =>
    sortByKey(await scorersEventSource(() => db).collect(window)),
  );
  assert.ok(scores.length > 0);
  const digest = await same(() => readSweepDigest(db, PROJECT, new Date("2026-11-04T00:00:00Z")));
  assert.equal(digest.clusters[0]?.tool, "search");
  await same(() =>
    readTraceTotals(
      db,
      PROJECT,
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-02T00:00:00Z"),
    ),
  );
});

test("a trace-signal run reads the same input and folds the same steps", { skip }, async () => {
  const window = { start: PARITY_WINDOW.since, end: PARITY_WINDOW.until };
  await same(() =>
    loadOtelFacts(PROJECT, window, database.db as never, 50_000, { runFacts: true }),
  );
  const steps = await same(async () => {
    const page = await loadStepSpans(PROJECT, window, database.db as never);
    return { ...page, spans: [...page.spans].sort((a, b) => a.spanId.localeCompare(b.spanId)) };
  });
  const folded = await same(async () =>
    foldRunSteps((await loadStepSpans(PROJECT, window, database.db as never)).spans),
  );
  assert.ok(steps.spans.length > 0);
  assert.ok(folded);
  await same(async () => [
    ...(await loadRunEndings(PROJECT, ["t1", "t2", "t3", "e1", "x"], database.db as never)),
  ]);
});

/**
 * Four scorers made for one sweep with every read on `store`: their scores and cursors, by the
 * scorer's place in the list. They start before the fixture and are switched off after.
 */
async function sweepWith(store: "postgres" | "clickhouse") {
  const drafts = [
    checkDraft(),
    checkDraft({ filter: { models: ["model-a"] } }),
    checkDraft({
      config: { path: "attributes.deployment.environment.name", op: "eq", value: "prod" },
    }),
    checkDraft({ sampleRate: 50 }),
  ];
  const ids: string[] = [];
  for (const draft of drafts) ids.push(await createScorer(PROJECT, draft, "u1", db));
  const list = ids.map((id) => `'${id}'`).join(", ");
  await database.client.exec(`update trace_scorers
    set cursor_at = '2026-01-01T00:00:00Z', created_at = '2026-01-01T00:00:00Z' where id in (${list})`);
  const result = await withTelemetryReads(store, () =>
    sweepScorers({ batchSize: 3, judge: { engine: null } }, db),
  );
  assert.equal(result.failedScorers, 0);
  await database.client.exec(`update trace_scorers set enabled = false where id in (${list})`);
  const place = (id: string) => ids.indexOf(id);
  const scores = (
    await database.client.query<{
      scorer_id: string;
      trace_id: string;
      value: number;
      passed: boolean | null;
    }>(`select scorer_id, trace_id, value, passed from trace_scores where scorer_id in (${list})`)
  ).rows
    .map((row) => ({
      scorer: place(row.scorer_id),
      trace: row.trace_id,
      value: row.value,
      passed: row.passed,
    }))
    .sort((a, b) => a.scorer - b.scorer || a.trace.localeCompare(b.trace));
  const cursors = (
    await database.client.query<{ id: string; cursor_at: string; cursor_trace_id: string }>(
      `select id, to_char(cursor_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as cursor_at,
         cursor_trace_id from trace_scorers where id in (${list})`,
    )
  ).rows
    .map((row) => ({ scorer: place(row.id), at: row.cursor_at, trace: row.cursor_trace_id }))
    .sort((a, b) => a.scorer - b.scorer);
  // The sampled scorer samples by its id, which is new in each sweep (so it may take no trace at
  // all): it has to score exactly its sample of what the same check without sampling scored.
  const tracesOf = (scorer: number) =>
    scores.filter((row) => row.scorer === scorer).map((row) => row.trace);
  assert.deepEqual(
    tracesOf(3),
    tracesOf(0).filter((trace) => inSample(ids[3] ?? "", trace, 50)),
  );
  return {
    scores: scores.filter((row) => row.scorer !== 3),
    cursors,
    scanned: result.tracesScanned,
    written: result.scoresWritten - scores.filter((row) => row.scorer === 3).length,
  };
}

function sortByKey<T extends { dedupeKey: string; projectId: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    `${a.projectId}${a.dedupeKey}`.localeCompare(`${b.projectId}${b.dedupeKey}`),
  );
}

async function same<T>(read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(pg));
  return pg;
}

/** Floats to 9 significant digits: the stores add numbers in another order. */
function normal(value: unknown): unknown {
  if (typeof value === "number")
    return Number.isInteger(value) ? value : Number(value.toPrecision(9));
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) return normal([...value]);
  if (value instanceof Set) return normal([...value].sort());
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normal(item)]));
  return value;
}
