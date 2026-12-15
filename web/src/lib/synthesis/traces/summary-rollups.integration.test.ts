import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  readTraceSummaries,
  receiveSpansAt,
  truncateTraceTables,
  updateClickHouse,
} from "@/lib/synthesis/traces/clickhouse-test-reads";
import { getTraceAggregates, type TraceAggregateSummary } from "@/lib/synthesis/traces/queries";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";

/**
 * The differential test of `getTraceAggregates`: the database's figures against `figuresOf`, the
 * same definition written over the plain span rows. The runs are random, from a fixed seed, with
 * every shape that a summary row and its spans can disagree on. Each state of the summaries in
 * ClickHouse (never swept, swept, swept with later spans, rows of an old version) must give the
 * same figures.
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
  // The sweep walks every project's spans.
  await truncateTraceTables();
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
  // The sweep reads a span once it is a minute old.
  await receiveSpansAt(new Date(Date.now() - 120_000));
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  assert.equal(
    (await readTraceSummaries(PROJECT_ID)).length,
    new Set(spans.map((row) => row.traceId)).size,
  );
  await assertFigures();
});

test("summaries of an old version, without the root's own status: the same figures", async () => {
  const old = (await readTraceSummaries(PROJECT_ID)).slice(0, 60).map((row) => `'${row.traceId}'`);
  await updateClickHouse(
    "traces",
    "root_error = NULL, run_failed = NULL",
    `project_id = '${PROJECT_ID}' AND trace_id IN (${old.join(", ")})`,
  );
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
