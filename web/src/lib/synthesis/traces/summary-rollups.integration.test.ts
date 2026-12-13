import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  getTraceAggregates,
  getTraceDailyAggregates,
  getTraceKpis,
  type TraceAggregateSummary,
} from "@/lib/synthesis/traces/queries";
import { summaryGaps } from "@/lib/synthesis/traces/summary-gaps";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";

/**
 * The differential test of `getTraceAggregates`: the database's figures against `figuresOf`, the
 * same definition written over the plain span rows. The runs are random, from a fixed seed, with
 * every shape that a summary row and its spans can disagree on. Each state of the summaries (never
 * swept, swept, swept with later spans, rows of an old version) must give the same figures.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Near now: ingest stamps the receipt time, and a run is received after it ends. */
const TODAY = Math.floor(Date.now() / DAY) * DAY;
const WINDOWS = [
  { since: new Date(TODAY - 2 * DAY), until: new Date(TODAY - DAY) },
  { since: new Date(TODAY - 4 * DAY), until: new Date(TODAY - 2 * DAY) },
  { since: new Date(TODAY - 2 * DAY + 5 * HOUR), until: new Date(TODAY - 2 * DAY + 9 * HOUR) },
  { since: new Date(TODAY - 5 * DAY), until: new Date(TODAY) },
];

type TestDb = ReturnType<typeof getDb>;
let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: TestDb;
let spans: NewOtelSpan[];

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as TestDb;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  spans = randomRuns(240, 7);
  await insertOtelSpans(PROJECT_ID, spans, db);
  await insertOtelSpans(OTHER_PROJECT_ID, randomRuns(40, 11), db);
});
after(() => client.close());

// The tests run in this order on one database: each moves the summaries one state further.

test("no summary is written yet: the figures come from the spans", async () => {
  await assertFigures();
});

test("every summary is written: the same figures", async () => {
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  await assertFigures();
});

test("a run with a summary is read from it, not from its spans", async () => {
  const [window] = WINDOWS;
  const [run] = runsIn(spans, window);
  const tokens = async () => (await getTraceAggregates(PROJECT_ID, window, db)).totalTokens;
  const was = await tokens();
  const add = (n: number) =>
    db.execute(sql`update otel_trace_summaries set input_tokens = input_tokens + ${n}
      where project_id = ${PROJECT_ID} and trace_id = ${run.traceId}`);
  await add(1_000_000);
  assert.equal(await tokens(), was + 1_000_000);
  await add(-1_000_000);
});

test("with every summary written, only the runs that cross into the window are gaps", async () => {
  for (const window of WINDOWS) {
    const crossing = [...Map.groupBy(spans, (row) => row.traceId)].filter(([, all]) => {
      const roots = all.filter((row) => row.parentSpanId === null);
      const first = Math.min(...(roots.length > 0 ? roots : all).map((row) => +row.startedAt));
      const inWindow = (row: NewOtelSpan) =>
        row.startedAt >= window.since && row.startedAt < window.until;
      return first < +window.since && all.some(inWindow);
    });
    const gaps = await summaryGaps(PROJECT_ID, window, db);
    assert.deepEqual(gaps?.sort(), crossing.map(([traceId]) => traceId).sort());
  }
});

test("summaries of an old version, without the root's own status: the same figures", async () => {
  await db.execute(sql`update otel_trace_summaries set root_error = null, run_failed = null
    where trace_id in (select trace_id from otel_trace_summaries order by trace_id limit 60)`);
  await assertFigures();
});

test("spans that came after the last sweep count at once", async () => {
  const late = [
    // A new run, a late failed root with a new first place, and late tokens of a summarized run.
    span(9_001, { traceId: hex(9_001, 32), at: TODAY - 1.5 * DAY, statusCode: 2 }),
    span(9_002, { traceId: spans[0].traceId, at: TODAY - 2 * DAY + 1, statusCode: 2 }),
    span(9_003, { traceId: spans.at(-1)!.traceId, at: TODAY - 1.2 * DAY, inputTokens: 77 }),
  ];
  await insertOtelSpans(PROJECT_ID, late, db);
  spans = [...spans, ...late];
  await assertFigures();
});

test("a window of more runs than the id limit: the same figures, from a scan of the window", async () => {
  // A long history far before every window: the read must not scan it.
  const history = randomRuns(3_000, 13).map((row) => ({
    ...row,
    startedAt: new Date(+row.startedAt - 40 * DAY),
    endedAt: new Date(+row.startedAt - 40 * DAY),
  }));
  await insertOtelSpans(PROJECT_ID, history, db);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  // Received and swept long ago, as a project's history is.
  await client.exec(`
    update otel_spans set received_at = started_at + interval '1 minute'
      where started_at < '${new Date(TODAY - 30 * DAY).toISOString()}';
    update otel_trace_summaries
      set spans_max_received_at = started_at + interval '3 days', updated_at = started_at + interval '3 days'
      where started_at < '${new Date(TODAY - 30 * DAY).toISOString()}';
    analyze;
  `);
  const limits = { maxWindowTraceIds: 3 };
  for (const window of WINDOWS) {
    assert.ok(runsIn(spans, window).length > limits.maxWindowTraceIds);
    assert.deepEqual(
      await getTraceKpis(PROJECT_ID, window, db, limits),
      await getTraceKpis(PROJECT_ID, window, db),
      window.since.toISOString(),
    );
    assert.deepEqual(
      await getTraceKpis(PROJECT_ID, { ...window, unifiedRunStatus: true }, db, limits),
      await getTraceKpis(PROJECT_ID, { ...window, unifiedRunStatus: true }, db),
    );
    assert.deepEqual(
      await getTraceDailyAggregates(PROJECT_ID, window, db, limits),
      await getTraceDailyAggregates(PROJECT_ID, window, db),
    );
    assert.equal(
      (await getTraceKpis(PROJECT_ID, window, db, limits)).traceCount,
      runsIn(spans, window).length,
    );
  }
  const window = WINDOWS[3];
  const { statements } = await recorded(db, (logged) =>
    getTraceKpis(PROJECT_ID, window, logged, limits),
  );
  for (const statement of statements) {
    const scanned = await rowsScanned(client, statement);
    assert.ok(scanned < history.length, `${scanned} rows: ${statement.sql}`);
  }
});

test("a project the planner's statistics do not know: no step runs one time per span", async () => {
  // Its own database: the statistics are of the other project only, as after a load that no
  // ANALYZE has seen. The planner then expects one row from each scan of the project.
  const fresh = await createMigratedPGlite();
  try {
    const freshDb = drizzle(fresh, { schema }) as unknown as TestDb;
    await fresh.exec(`
      insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
      insert into projects (id, organization_id, name, slug) values
        ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
        ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
    `);
    await insertOtelSpans(OTHER_PROJECT_ID, randomRuns(240, 11), freshDb);
    await refreshTraceSummaries({ visibilityLagMs: 0 }, freshDb);
    await fresh.exec("vacuum analyze");
    const rows = randomRuns(240, 7);
    await insertOtelSpans(PROJECT_ID, rows, freshDb);

    const window = { since: new Date(TODAY - 5 * DAY), until: new Date(TODAY) };
    for (const state of ["not swept", "swept"]) {
      const { result, statements } = await recorded(freshDb, (db) =>
        getTraceAggregates(PROJECT_ID, window, db),
      );
      assert.equal(result.count, runsIn(rows, window).length);
      for (const statement of statements) {
        const scanned = await rowsScanned(fresh, statement);
        assert.ok(scanned <= 3 * rows.length, `${state}: ${scanned} rows, ${statement.sql}`);
      }
      await refreshTraceSummaries({ visibilityLagMs: 0 }, freshDb);
    }
  } finally {
    await fresh.close();
  }
});

async function assertFigures() {
  for (const window of WINDOWS) {
    const actual = await getTraceAggregates(PROJECT_ID, { ...window, volumeBucket: "hour" }, db);
    const expected = figuresOf(spans, window);
    assert.ok(expected.count > 3 && expected.errorCount > 0, "the window has runs of both kinds");
    for (const key of ["p50DurationMs", "p95DurationMs", "p99DurationMs", "costUsd"] as const)
      assert.ok(
        Math.abs((actual[key] ?? 0) - (expected[key] ?? 0)) < 1e-6,
        `${key}: ${actual[key]} and ${expected[key]}`,
      );
    const rest = ({ count, errorCount, totalTokens, volume }: TraceAggregateSummary) => ({
      count,
      errorCount,
      totalTokens,
      volume,
    });
    assert.deepEqual(rest(actual), rest(expected), window.since.toISOString());
  }
}

type Statement = { sql: string; params: unknown[] };

/** The statements that `read` sends. */
async function recorded<T>(on: TestDb, read: (db: TestDb) => Promise<T>) {
  const statements: Statement[] = [];
  const client = (on as unknown as { $client: Parameters<typeof drizzle>[0] }).$client;
  const logged = drizzle(client as never, {
    schema,
    logger: { logQuery: (sql, params) => statements.push({ sql, params }) },
  }) as unknown as TestDb;
  return { result: await read(logged), statements };
}

interface PlanNode {
  "Node Type": string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
}

/** The rows that the scans of a statement read, over all of their loops. */
async function rowsScanned(on: typeof client, { sql: text, params }: Statement) {
  const { rows } = await on.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
    `explain (analyze, format json) ${text}`,
    params as never[],
  );
  const walk = (node: PlanNode): number =>
    (node["Node Type"].includes("Scan") && node["Node Type"] !== "Subquery Scan"
      ? (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"]
      : 0) + (node.Plans ?? []).reduce((total, child) => total + walk(child), 0);
  return walk(rows[0]["QUERY PLAN"][0].Plan);
}

/**
 * One entry per run of the window. Its span is the earliest root that started in the window; a run
 * without any root takes its earliest span there. A run whose roots are all outside is not in it.
 */
function runsIn(rows: readonly NewOtelSpan[], { since, until }: (typeof WINDOWS)[number]) {
  return [...Map.groupBy(rows, (row) => row.traceId)].flatMap(([traceId, all]) => {
    const roots = all.filter((row) => row.parentSpanId === null);
    const [head] = (roots.length > 0 ? roots : all)
      .filter((row) => row.startedAt >= since && row.startedAt < until)
      .sort((a, b) => +a.startedAt - +b.startedAt || (a.spanId < b.spanId ? -1 : 1));
    return head ? [{ traceId, head, all }] : [];
  });
}

function figuresOf(rows: readonly NewOtelSpan[], window: (typeof WINDOWS)[number]) {
  const runs = runsIn(rows, window);
  const sum = (of: (row: NewOtelSpan) => number) =>
    runs.reduce((total, run) => total + run.all.reduce((t, row) => t + of(row), 0), 0);
  const durations = runs.map((run) => run.head.durationMs).sort((a, b) => a - b);
  const percentile = (p: number) => {
    const at = p * (durations.length - 1);
    const low = durations[Math.floor(at)];
    return low + (durations[Math.ceil(at)] - low) * (at % 1);
  };
  const failed = runs.filter((run) => run.head.statusCode === 2).length;
  const hours = Map.groupBy(runs, (run) => run.head.startedAt.toISOString().slice(0, 13));
  return {
    count: runs.length,
    errorCount: failed,
    errorRate: failed / runs.length,
    p50DurationMs: percentile(0.5),
    p95DurationMs: percentile(0.95),
    p99DurationMs: percentile(0.99),
    costUsd: sum((row) => Number(row.costUsd ?? 0)),
    totalTokens: sum((row) => (row.inputTokens ?? 0) + (row.outputTokens ?? 0)),
    volume: [...hours]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([hour, of]) => ({
        day: hour.slice(0, 10),
        hour: Number(hour.slice(11)),
        count: of.length,
        errorCount: of.filter((run) => run.head.statusCode === 2).length,
      })),
  };
}

/**
 * Runs of 1 to 6 spans over five days: failed roots, failed inner spans, reported outcomes, no
 * root, two roots, a child that starts before its root, and spans hours or days after the first.
 */
function randomRuns(count: number, seed: number): NewOtelSpan[] {
  const random = randomOf(seed);
  let index = seed * 100_000;
  return Array.from({ length: count }, (_, run) => {
    const start = TODAY - 5 * DAY + random() * 4.9 * DAY;
    const reach = [60_000, 60_000, 6 * HOUR, 2 * DAY][Math.floor(random() * 4)];
    const rootless = random() < 0.2;
    const traceId = hex(seed * 1_000 + run, 32);
    const rootId = index + 1;
    return Array.from({ length: 1 + Math.floor(random() * 6) }, (_, step) => {
      index += 1;
      const isRoot = !rootless && (step === 0 || random() < 0.15);
      return span(index, {
        traceId,
        parentSpanId: isRoot ? null : hex(rootless ? 999_999 : rootId, 16),
        at: Math.min(start + (step === 0 ? random() * 10 : random() * reach), TODAY - 1_000),
        durationMs: Math.round(random() * 90_000) / 8,
        statusCode: random() < 0.25 ? 2 : 1,
        inputTokens: random() < 0.6 ? Math.floor(random() * 5_000) : null,
        outputTokens: random() < 0.6 ? Math.floor(random() * 500) : null,
        costUsd: random() < 0.6 ? (random() / 10).toFixed(6) : null,
        attributes: random() < 0.2 ? { "ratel.run.outcome": "failed" } : {},
      });
    });
  }).flat();
}

function span(index: number, overrides: Partial<NewOtelSpan> & { at: number }): NewOtelSpan {
  const { at, ...rest } = overrides;
  // Whole ms: a Date keeps no more.
  const startedAt = new Date(Math.floor(at));
  return {
    id: `00000000-0000-8000-8000-${hex(index, 12)}`,
    projectId: PROJECT_ID,
    traceId: hex(index, 32),
    spanId: hex(index, 16),
    parentSpanId: null,
    name: "invoke_agent support-agent",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: startedAt,
    durationMs: 100,
    statusCode: 1,
    attributes: {},
    ...rest,
  };
}

function hex(value: number, length: number): string {
  return value.toString(16).padStart(length, "0");
}

/** mulberry32. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
