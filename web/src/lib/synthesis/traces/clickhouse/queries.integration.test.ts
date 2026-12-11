import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import "@/lib/ingest/otlp/clickhouse-write";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import {
  countToolCalls,
  getSpanAggregates,
  getTraceAggregates,
  getTraceDailyAggregates,
  getTraceDailyAggregatesFromSummaries,
  getTraceFacets,
  getTraceKpis,
  getTraceKpisFromSummaries,
  getTraceSpansWithTruncation,
  getTracesIngestDiagnostics,
  type ListOperationsOptions,
  type ListSpansOptions,
  type ListTracesOptions,
  listOperations,
  listSpans,
  listTraceLifecycleEvents,
  listTraces,
  type TraceFacetOptions,
} from "@/lib/synthesis/traces/queries";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";

/**
 * The trace reads give the same answer from ClickHouse as from Postgres (ADR-0025, stage 5). One
 * seed goes to Postgres (PGlite) and, by the dual write, to ClickHouse; each read runs on both
 * stores with many options and the results must be equal. Against `TEST_CLICKHOUSE_URL`; without
 * it, only the switch tests run.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const SINCE = new Date(Date.UTC(2026, 11, 1));
const UNTIL = new Date(Date.UTC(2026, 11, 3));
const WINDOW = { since: SINCE, until: UNTIL };

type Db = ReturnType<typeof getDb>;

const skip = CLICKHOUSE_SKIP;
let ch: TestClickHouse;
let restore: () => Promise<void>;
let db: Db;
let pglite: { close(): Promise<void> };

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
  db = await setup();
  await seed(db);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  // An open PGlite keeps the test process running.
  await pglite.close();
});

test("the switch: Postgres without a ClickHouse URL, else CLICKHOUSE_READS", async () => {
  const saved = { url: process.env.CLICKHOUSE_URL, reads: process.env.CLICKHOUSE_READS };
  // A migrated ClickHouse: before that the reads stay on Postgres (read-store.test.ts).
  setClickHouseReadinessForTest(true);
  try {
    delete process.env.CLICKHOUSE_URL;
    resetConfigForTests();
    assert.equal(telemetryReadStore(), "postgres");
    assert.equal(
      withTelemetryReads("clickhouse", () => telemetryReadStore()),
      "postgres",
    );
    process.env.CLICKHOUSE_URL = "http://localhost:1";
    resetConfigForTests();
    assert.equal(telemetryReadStore(), "clickhouse");
    process.env.CLICKHOUSE_READS = "postgres";
    resetConfigForTests();
    assert.equal(telemetryReadStore(), "postgres");
    assert.equal(
      withTelemetryReads("clickhouse", () => telemetryReadStore()),
      "clickhouse",
    );
  } finally {
    for (const [name, value] of [
      ["CLICKHOUSE_URL", saved.url],
      ["CLICKHOUSE_READS", saved.reads],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetConfigForTests();
    setClickHouseReadinessForTest(!skip);
  }
});

test("the trace list is the same from both stores", { skip }, async () => {
  const cases: ListTracesOptions[] = [
    {},
    WINDOW,
    { ...WINDOW, sort: "duration" },
    { ...WINDOW, sort: "tokens" },
    { ...WINDOW, sort: "cost", direction: "asc" },
    { ...WINDOW, direction: "asc" },
    { ...WINDOW, limit: 2 },
    { ...WINDOW, rootName: "AGENT" },
    { ...WINDOW, spanName: "llm" },
    { ...WINDOW, model: "m-a" },
    { ...WINDOW, tool: "bash" },
    { ...WINDOW, conversation: "conv-1" },
    { ...WINDOW, conversation: "conv-mapped" },
    { ...WINDOW, errorOnly: true },
    { ...WINDOW, experiment: "exp", arm: "b" },
    { ...WINDOW, services: ["svc-a"] },
    { ...WINDOW, statuses: [2] },
    { ...WINDOW, kinds: [3] },
    { ...WINDOW, environments: ["prod"] },
    { ...WINDOW, minDurationMs: 150 },
    { ...WINDOW, minTokens: 10, maxCostUsd: 1 },
    { ...WINDOW, unifiedRunStatus: true, errorOnly: true },
    { ...WINDOW, unifiedRunStatus: true, minCostUsd: 0.01, tool: "git" },
    { ...WINDOW, unifiedRunStatus: true, maxDurationMs: 250, services: ["svc-a", "svc-b"] },
    { ...WINDOW, traces: { models: ["m-a"] } },
    { ...WINDOW, traces: { status: "failed" } },
    { ...WINDOW, traces: { services: ["svc-b"], without: ["user", "task"] } },
    { ...WINDOW, traces: { minTokens: 5, and: [{ tools: ["Bash:git"] }] } },
    { ...WINDOW, summaryWindow: true },
    { since: new Date(Date.UTC(2026, 11, 2)), until: UNTIL },
  ];
  for (const options of cases) {
    await same(`listTraces ${JSON.stringify(options)}`, () => listTraces(P, options, db));
  }
  // The mapped session id finds its trace on both stores (ADR-0026).
  const mapped = await same("listTraces conv-mapped", () =>
    listTraces(P, { ...WINDOW, conversation: "conv-mapped" }, db),
  );
  assert.deepEqual(
    mapped.items.map((item) => item.traceId),
    ["t2"],
  );
  // Every page of each sort, by its cursor.
  for (const sort of ["started", "duration", "tokens", "cost"] as const) {
    for (const direction of ["asc", "desc"] as const) {
      const options: ListTracesOptions = { ...WINDOW, sort, direction, limit: 2 };
      const pages = await same(`pages ${sort} ${direction}`, () => allTracePages(options));
      assert.ok(pages.length >= 3, `${sort} ${direction}: ${pages.length} pages`);
    }
  }
});

test("the span list, the facets and the aggregates are the same from both stores", {
  skip,
}, async () => {
  const spanCases: ListSpansOptions[] = [
    {},
    WINDOW,
    { ...WINDOW, scope: "root" },
    { ...WINDOW, sort: "duration" },
    { ...WINDOW, sort: "tokens", direction: "asc" },
    { ...WINDOW, sort: "cost" },
    { ...WINDOW, name: "TOOL", errorOnly: true },
    { ...WINDOW, tool: "github" },
    { ...WINDOW, models: ["m-b"], kinds: [3] },
    { ...WINDOW, task: "task-1" },
    { ...WINDOW, repo: "repo-x", server: "github" },
    { ...WINDOW, command: "git status" },
    { ...WINDOW, experiments: ["exp"], arms: ["a"] },
    { ...WINDOW, minCostUsd: 0.001, maxTokens: 100 },
  ];
  for (const options of spanCases) {
    await same(`listSpans ${JSON.stringify(options)}`, () => listSpans(P, options, db));
    await same(`getSpanAggregates ${JSON.stringify(options)}`, () =>
      getSpanAggregates(P, options, db),
    );
  }
  for (const sort of ["started", "duration", "tokens", "cost"] as const) {
    await same(`span pages ${sort}`, () => allSpanPages({ ...WINDOW, sort, limit: 3 }));
  }
  await same("hourly span volume", () =>
    getSpanAggregates(P, { ...WINDOW, volumeBucket: "hour" }, db),
  );

  const facetCases: TraceFacetOptions[] = [
    {},
    WINDOW,
    { ...WINDOW, services: ["svc-a"] },
    { ...WINDOW, services: ["svc-a"], statuses: [2], tool: "bash" },
    { ...WINDOW, scope: "root", environments: ["prod"] },
    { ...WINDOW, unifiedRunStatus: true },
    { ...WINDOW, unifiedRunStatus: true, models: ["m-a"], errorOnly: true },
    { ...WINDOW, task: "task-1" },
  ];
  for (const options of facetCases) {
    await same(`getTraceFacets ${JSON.stringify(options)}`, () => getTraceFacets(P, options, db));
  }

  const operationCases: ListOperationsOptions[] = [
    { ...WINDOW },
    ...(
      [
        "name",
        "model",
        "tool",
        "server",
        "command",
        "skill",
        "agent",
        "chat",
        "task",
        "repo",
      ] as const
    ).map((groupBy) => ({ ...WINDOW, groupBy })),
    ...(["key", "count", "errorRate", "p50", "p95", "p99", "cost", "tokens"] as const).map(
      (sort) => ({ ...WINDOW, sort, direction: "asc" as const }),
    ),
    { ...WINDOW, groupBy: "tool", scope: "root" },
  ];
  for (const options of operationCases) {
    await same(`listOperations ${JSON.stringify(options)}`, () => listOperations(P, options, db));
  }
  await same("countToolCalls", () => countToolCalls(P, SINCE, UNTIL, db));
  await same("countToolCalls open", () => countToolCalls(P, SINCE, undefined, db));
});

test("the trace aggregates and the KPIs are the same from both stores", { skip }, async () => {
  const cases: (ListTracesOptions & typeof WINDOW)[] = [
    WINDOW,
    { ...WINDOW, unifiedRunStatus: true },
    { ...WINDOW, rootName: "agent", services: ["svc-a", "svc-b"] },
    { ...WINDOW, traces: { status: "ok" } },
    { ...WINDOW, summaryWindow: true, unifiedRunStatus: true, errorOnly: true },
  ];
  for (const options of cases) {
    await same(`getTraceAggregates ${JSON.stringify(options)}`, () =>
      getTraceAggregates(P, options, db),
    );
    await same(`hourly ${JSON.stringify(options)}`, () =>
      getTraceAggregates(P, { ...options, volumeBucket: "hour" }, db),
    );
  }
  for (const window of [WINDOW, { since: UNTIL, until: new Date(Date.UTC(2026, 11, 4)) }]) {
    await same("getTraceKpis", () => getTraceKpis(P, window, db));
    await same("getTraceKpis unified", () =>
      getTraceKpis(P, { ...window, unifiedRunStatus: true }, db),
    );
    await same("getTraceDailyAggregates", () => getTraceDailyAggregates(P, window, db));
    await same("getTraceKpisFromSummaries", () => getTraceKpisFromSummaries(P, window, db));
    await same("getTraceDailyAggregatesFromSummaries", () =>
      getTraceDailyAggregatesFromSummaries(P, window, db),
    );
  }
  await same("getTracesIngestDiagnostics", () => getTracesIngestDiagnostics(P, db));
});

test("the trace page is the same from both stores", { skip }, async () => {
  for (const trace of ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "missing"]) {
    const spans = await same(`spans of ${trace}`, () => getTraceSpansWithTruncation(P, trace, db));
    if (trace !== "missing") assert.ok(spans.spans.length > 0, trace);
    await same(`lifecycle of ${trace}`, () => listTraceLifecycleEvents(P, trace, db));
  }
  const events = await withTelemetryReads("clickhouse", () =>
    listTraceLifecycleEvents(P, "t1", db),
  );
  assert.equal(events.length, 2);
});

test("a trace ClickHouse has not got yet reads Postgres", { skip }, async () => {
  // Written while the ClickHouse write fails: Postgres has it, ClickHouse not (until the reconcile).
  const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:1");
  try {
    await insertOtelSpans(P, [span(90, "late", { startedAt: at(1, 12) })], db);
  } finally {
    await back();
  }
  const fromCh = await withTelemetryReads("clickhouse", () =>
    getTraceSpansWithTruncation(P, "late", db),
  );
  assert.deepEqual(
    fromCh.spans.map((row) => row.spanId),
    [spanId(90)],
  );
});

// --- helpers ----------------------------------------------------------------------------------

/** Runs `read` on Postgres and on ClickHouse, asserts the two are equal and returns it. */
async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(pg), label);
  return pg;
}

/** Numbers to 9 significant digits, Maps as sorted entries: what may differ only by the float sum order. */
function normal(value: unknown): unknown {
  if (typeof value === "number") return Number(value.toPrecision(9));
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    return [...value.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))).map(normal);
  }
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, normal(item)]),
    );
  }
  return value;
}

async function allTracePages(options: ListTracesOptions) {
  const pages = [];
  let cursor: ListTracesOptions["cursor"];
  do {
    const page = await listTraces(P, { ...options, cursor }, db);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 20);
  return pages;
}

async function allSpanPages(options: ListSpansOptions) {
  const pages = [];
  let cursor: ListSpansOptions["cursor"];
  do {
    const page = await listSpans(P, { ...options, cursor }, db);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 30);
  return pages;
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  pglite = client;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  return drizzle(client, { schema }) as unknown as Db;
}

/**
 * Seven traces: roots with errors and run outcomes, model calls priced and not, tools with
 * commands and MCP servers, a trace with no root, one whose root is before the window, a blank
 * service, experiments and lifecycle logs.
 */
async function seed(target: Db): Promise<void> {
  const root = (n: number, trace: string, extra: Partial<NewOtelSpan> = {}) =>
    span(n, trace, { name: "agent.run", kind: 2, ...extra });
  const child = (n: number, trace: string, parent: number, extra: Partial<NewOtelSpan> = {}) =>
    span(n, trace, { parentSpanId: spanId(parent), ...extra });
  await insertOtelSpans(
    P,
    [
      root(1, "t1", {
        serviceName: "svc-a",
        startedAt: at(1, 10),
        durationMs: 300,
        experimentName: "exp",
        experimentArm: "a",
        attributes: {
          "deployment.environment.name": "prod",
          "ratel.run.task": "task-1",
          "ratel.run.repo": "repo-x",
          "gen_ai.conversation.id": "conv-1",
          "gen_ai.agent.name": "planner",
        },
      }),
      child(2, "t1", 1, {
        name: "llm.chat",
        spanClass: "llm_call",
        serviceName: "svc-a",
        startedAt: at(1, 10, 1),
        model: "m-a",
        inputTokens: 10,
        outputTokens: 5,
        costUsd: "0.012",
        kind: 3,
        attributes: { "gen_ai.conversation.id": "conv-1" },
      }),
      child(3, "t1", 1, {
        name: "tool.bash",
        serviceName: "svc-a",
        startedAt: at(1, 10, 2),
        durationMs: 120,
        attributes: {
          "gen_ai.tool.name": "Bash:git",
          "ratel.tool.command": "git status",
          "ratel.tool.base_name": "Bash",
          "ratel.wait.human_ms": "40",
          "ratel.skill.name": "release",
        },
      }),
      child(4, "t1", 1, {
        name: "tool.mcp",
        serviceName: "svc-a",
        startedAt: at(1, 10, 3),
        statusCode: 2,
        durationMs: 80,
        attributes: { "gen_ai.tool.name": "mcp__github__search" },
      }),
      root(5, "t2", {
        serviceName: "svc-a",
        // A session id that a key of the project's mapping gave (ADR-0026).
        sessionId: "conv-mapped",
        sessionKeyRank: 0,
        startedAt: at(1, 11),
        statusCode: 2,
        durationMs: 200,
        experimentName: "exp",
        experimentArm: "b",
      }),
      child(6, "t2", 5, {
        name: "llm.chat",
        spanClass: "llm_call",
        model: "m-b",
        inputTokens: 7,
        kind: 3,
        startedAt: at(1, 11, 1),
        experimentName: "exp",
        experimentArm: "b",
      }),
      root(7, "t3", {
        serviceName: "svc-b",
        startedAt: at(1, 12),
        durationMs: 250,
        attributes: { "ratel.run.outcome": "Failed ", "deployment.environment": "staging" },
      }),
      child(8, "t3", 7, {
        name: "llm.chat",
        spanClass: "llm_call",
        model: "m-a",
        inputTokens: 20,
        outputTokens: 4,
        costUsd: "0.02",
        startedAt: at(1, 12, 1),
      }),
      child(9, "t3", 7, {
        name: "llm.chat",
        spanClass: "llm_call",
        model: "m-a",
        inputTokens: 30,
        statusCode: 2,
        costUsd: "0.03",
        startedAt: at(1, 12, 2),
        durationMs: 500,
      }),
      // t4: no root anywhere.
      child(10, "t4", 99, { name: "orphan", serviceName: "svc-b", startedAt: at(1, 13) }),
      child(11, "t4", 99, { name: "orphan.child", startedAt: at(1, 13, 1), durationMs: 40 }),
      // t5: its root is before the window, a child inside it.
      root(12, "t5", { startedAt: new Date(Date.UTC(2026, 10, 30, 23)), serviceName: "svc-a" }),
      child(13, "t5", 12, { name: "late.child", startedAt: at(1, 0, 30) }),
      root(14, "t6", {
        serviceName: "svc-b",
        startedAt: at(2, 9),
        durationMs: 150,
        experimentName: "exp",
        experimentArm: "b",
        attributes: { "agent.turn.outcome": "error", "deployment.environment.name": "staging" },
      }),
      child(15, "t6", 14, {
        name: "llm.chat",
        spanClass: "llm_call",
        model: "m-b",
        inputTokens: 3,
        outputTokens: 3,
        costUsd: "0.001",
        startedAt: at(2, 9, 1),
      }),
      root(16, "t7", { serviceName: "  ", startedAt: at(2, 10), durationMs: 100 }),
    ],
    target,
  );
  await insertOtelLogs(
    P,
    [
      lifecycle(1, "t1", "ratel.experiment.results", at(1, 10, 5)),
      lifecycle(2, "t1", "ratel.experiment.outcome", at(1, 10, 6)),
      lifecycle(3, "t2", "experiment.selected", at(1, 11, 5)),
    ],
    target,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, target);
}

/** 2026-12-<day> at <hour>:00:<second>.250 UTC. */
function at(day: number, hour: number, second = 0): Date {
  return new Date(Date.UTC(2026, 11, day, hour, 0, second, 250));
}

function span(n: number, trace: string, overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  const startedAt = overrides.startedAt ?? at(1, 10, n);
  const durationMs = overrides.durationMs ?? 100;
  return {
    id: uuid(n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 11, 2, 23, 0, n)),
    traceId: trace,
    spanId: spanId(n),
    parentSpanId: null,
    name: "step",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + durationMs),
    durationMs,
    statusCode: 1,
    attributes: {},
    ...overrides,
  };
}

function lifecycle(n: number, trace: string, eventName: string, occurredAt: Date): NewOtelLog {
  return {
    id: uuid(200 + n),
    projectId: P,
    receivedAt: occurredAt,
    occurredAt,
    eventName,
    traceId: trace,
    spanId: spanId(1),
    experimentName: "exp",
    experimentArm: "a",
    experimentRole: "candidate",
    experimentSelectionId: `sel-${n}`,
    experimentAttrs: { score: n, nested: { ok: true } },
    attributes: { arm: "a" },
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}
