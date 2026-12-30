import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { seedSiteCopilot } from "@/lib/console/seed/site-copilot-seed";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import {
  closeIdleTraceTurns,
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/ledger/turns/clickhouse-write";
import { listAttributeKeys } from "@/lib/synthesis/traces/attribute-keys";
import { receiveSpansAt } from "@/lib/synthesis/traces/clickhouse-test-reads";
import { type EventCursor, listProjectEvents } from "@/lib/synthesis/traces/events-queries";
import { getPropertyFacets } from "@/lib/synthesis/traces/property-facets";
import { getTraceAggregates, listSpans, listTraces } from "@/lib/synthesis/traces/queries";
import { listRunAsks, listRunTools } from "@/lib/synthesis/traces/run-details";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { getTraceFilterFacets, type TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import { listSessionList, listSessionsById } from "@/lib/synthesis/traces/v2/sessions-list";
import {
  getLogsAggregate,
  getSessionsAggregate,
  getSpansAggregate,
} from "@/lib/synthesis/traces-sessions/tab-aggregates";
import type { SessionsFilter } from "@/lib/synthesis/traces-sessions/view";
import { clearTraceData, traceClickHouse } from "./test-support";

/**
 * The trace reads beyond `queries.ts` on ClickHouse (ADR-0025): the Logs tab, the runs list's
 * tools and asks, the attribute keys, the property and trace filter facets, the Sessions list, the
 * tab summaries, and the trace list and aggregates filtered by commit. The Site Copilot seed and a
 * few traces with properties and log records go to the test process's ClickHouse by the app's
 * writers; the commits and the turn ledger are in Postgres (PGlite).
 */

const ORG = LOCAL_ORGANIZATION_ID;
const ANCHOR = Date.UTC(2026, 11, 10, 12);
const NOW = new Date(ANCHOR + 3_600_000);
const WINDOW = { since: new Date(ANCHOR - 32 * 86_400_000), until: new Date(ANCHOR + 86_400_000) };
const LAST_DAYS = { since: new Date(ANCHOR - 3 * 86_400_000), until: WINDOW.until };
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

type Db = ReturnType<typeof getDb>;

let db: Db;
let pglite: { close(): Promise<void> };
let projectId: string;
let traceIds: string[];

before(async () => {
  await clearTraceData();
  const client = await createMigratedPGlite();
  pglite = client;
  await client.exec(`insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme')`);
  db = drizzle(client, { schema }) as unknown as Db;
  const seeded = await seedSiteCopilot(
    { organizationId: ORG, turns: 16, seed: 7, anchorMs: ANCHOR },
    db,
  );
  projectId = seeded.projectId;
  await seedExtras(projectId);
  // The sweep reads a span once it is a minute old: the seed's spans were received now.
  await receiveSpansAt(new Date(Date.now() - 120_000), projectId);
  for (let i = 0; i < 50; i += 1) {
    const refreshed = await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
    if (refreshed.caughtUp) break;
  }
  await buildTurns(projectId);
  traceIds = (
    await chRows<{ trace_id: string }>(
      traceClickHouse(),
      ch`SELECT DISTINCT trace_id FROM spans FINAL WHERE project_id = ${projectId} ORDER BY trace_id`,
    )
  ).map((row) => row.trace_id);
  // The commits of three traces: two of A (one named by a tag), one of B.
  await db.execute(sql`insert into trace_commits (project_id, trace_id, sha, source, confidence, ref)
    values (${projectId}, ${traceIds[0]}, ${SHA_A}, 'release_tag', 1, 'v1.0'),
      (${projectId}, ${traceIds[1]}, ${SHA_A}, 'resource', 1, null),
      (${projectId}, ${traceIds[2]}, ${SHA_B}, 'resource', 1, null)`);
});

after(async () => {
  // An open PGlite keeps the test process running.
  await pglite.close();
});

test("the seed is stored", async () => {
  assert.ok(traceIds.length >= 10, `${traceIds.length} traces`);
  const turns = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from trace_turns where project_id = ${projectId} and session_id is not null`,
  );
  assert.ok((turns.rows[0]?.n ?? 0) > 0, "the ledger has turns");
});

test("the Logs tab reads", async () => {
  const cases = [
    {},
    WINDOW,
    { ...WINDOW, eventName: "RATEL.exp" },
    { ...WINDOW, experiment: "checkout" },
    { ...WINDOW, tracelessOnly: true },
    { since: new Date(ANCHOR - 86_400_000), until: WINDOW.until },
  ];
  for (const options of cases) {
    const page = await read(`listProjectEvents ${JSON.stringify(options)}`, () =>
      listProjectEvents(projectId, options, db),
    );
    assert.ok(Object.keys(options).length > 0 || page.items.length >= 5, "the records are read");
  }
  // Every page, by its cursor.
  let cursor: EventCursor | undefined;
  let pages = 0;
  do {
    const page = await read(`listProjectEvents page ${pages}`, () =>
      listProjectEvents(projectId, { limit: 2, cursor }, db),
    );
    cursor = page.nextCursor ?? undefined;
    pages += 1;
  } while (cursor && pages < 20);
  assert.ok(pages >= 3, `${pages} pages`);
});

test("the runs list's tools and asks read", async () => {
  const tools = await read("listRunTools", () => listRunTools(projectId, traceIds, db));
  assert.ok(
    [...tools.values()].some((list) => list.length > 0),
    "a run called a tool",
  );
  await read("listRunAsks", () => listRunAsks(projectId, traceIds, db));
  await read("listRunTools none", () => listRunTools(projectId, ["no-such-trace"], db));
});

test("the attribute keys read", async () => {
  const keys = await read("listAttributeKeys", () => listAttributeKeys(projectId, WINDOW, db));
  assert.ok(keys.keys.length > 5, `${keys.keys.length} keys`);
  await read("listAttributeKeys 5", () => listAttributeKeys(projectId, WINDOW, db, { keys: 5 }));
  await read("listAttributeKeys empty window", () =>
    listAttributeKeys(projectId, { since: new Date(0), until: new Date(1) }, db),
  );
});

test("the property and trace filter facets read", async () => {
  const properties = await read("getPropertyFacets", () =>
    getPropertyFacets(projectId, ["release", "plan", "missing"], WINDOW, db),
  );
  assert.equal(properties.plan?.length, 2);
  await read("getPropertyFacets 1", () =>
    getPropertyFacets(projectId, ["plan"], { since: WINDOW.since }, db, 1),
  );
  for (const options of [
    {},
    { entities: true },
    { releases: true },
    { entities: true, releases: true },
  ]) {
    for (const window of [WINDOW, LAST_DAYS, {}]) {
      const facets = await read(`getTraceFilterFacets ${JSON.stringify({ options, window })}`, () =>
        getTraceFilterFacets(projectId, window, db, undefined, options),
      );
      assert.ok(facets.model.length > 0, "models");
      if (options.releases && window === WINDOW) {
        assert.deepEqual(
          new Set(facets.commit?.map((commit) => commit.label)),
          new Set(["v1.0", SHA_B.slice(0, 7)]),
        );
      }
    }
  }
  await read("getTraceFilterFacets 2", () => getTraceFilterFacets(projectId, WINDOW, db, 2));
});

test("the Sessions list reads", async () => {
  const facets = await getTraceFilterFacets(projectId, WINDOW, db);
  const cases: { filter: SessionsFilter; traces?: TraceFilter }[] = [
    { filter: "all" },
    { filter: "failed" },
    { filter: "all", traces: { status: "failed" } },
    { filter: "all", traces: { models: [facets.model[0]?.value ?? "none"] } },
    { filter: "failed", traces: { tools: [facets.tool[0]?.value ?? "none"] } },
    { filter: "all", traces: { minCostUsd: 0.001 } },
    { filter: "all", traces: { commits: [SHA_A] } },
    { filter: "all", traces: { properties: { plan: ["pro"] } } },
  ];
  let sessions = 0;
  for (const options of cases) {
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await read(`listSessionList ${JSON.stringify(options)} ${pages}`, () =>
        listSessionList(projectId, { ...options, cursor, limit: 4, now: NOW }, db),
      );
      if (options.filter === "all" && !options.traces) sessions += page.items.length;
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 30);
  }
  assert.ok(sessions >= 4, `${sessions} sessions`);
});

test("RTL-25: a time range gives the Sessions list and its summary", async () => {
  // Exact instants inside hours (the picker's exact and relative ranges), a day range, and a
  // range with nothing in it. A session is in a range by its last activity, on both stores.
  const ranges = [
    LAST_DAYS,
    {
      since: new Date(ANCHOR - 30 * 3_600_000 + 1_234),
      until: new Date(ANCHOR - 2 * 3_600_000 + 567),
    },
    { since: new Date(ANCHOR - 6 * 3_600_000), until: NOW },
    { since: new Date(ANCHOR - 40 * 86_400_000), until: new Date(ANCHOR - 39 * 86_400_000) },
  ];
  let inSome = 0;
  for (const range of ranges) {
    for (const filter of ["all", "failed"] as const) {
      const ids: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await read(`listSessionList ${filter} ${JSON.stringify(range)} ${pages}`, () =>
          listSessionList(projectId, { filter, ...range, cursor, limit: 2, now: NOW }, db),
        );
        ids.push(...page.items.map((row) => row.id));
        for (const row of page.items) {
          const last = Date.parse(row.lastActivityAt);
          assert.ok(
            last >= range.since.getTime() && last < range.until.getTime(),
            `${row.id} was last active in the range`,
          );
        }
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 30);
      assert.equal(new Set(ids).size, ids.length, "no session repeats across pages");
      if (filter === "all") {
        const summary = await read(`getSessionsAggregate ${JSON.stringify(range)}`, () =>
          getSessionsAggregate(projectId, { ...range, volumeBucket: "hour" }, db),
        );
        assert.equal(summary.count, ids.length, "the summary counts the listed sessions");
        inSome += ids.length;
      }
    }
    const turns = await read(`listTraces summaryWindow ${JSON.stringify(range)}`, () =>
      listTraces(projectId, { ...range, summaryWindow: true }, db),
    );
    await read(`getTraceAggregates summaryWindow ${JSON.stringify(range)}`, () =>
      getTraceAggregates(projectId, { ...range, summaryWindow: true }, db),
    );
    for (const row of turns.items) {
      const started = new Date(row.startedAt).getTime();
      assert.ok(
        started >= range.since.getTime() && started < range.until.getTime(),
        "turn in range",
      );
    }
    await read(`getSpansAggregate ${JSON.stringify(range)}`, () =>
      getSpansAggregate(projectId, { ...range, volumeBucket: "hour" }, db),
    );
    await read(`getLogsAggregate ${JSON.stringify(range)}`, () =>
      getLogsAggregate(projectId, { ...range, volumeBucket: "hour" }),
    );
    await read(`listProjectEvents ${JSON.stringify(range)}`, () =>
      listProjectEvents(projectId, range, db),
    );
  }
  assert.ok(inSome > 0, "some range holds sessions");
});

test("the tab summaries read", async () => {
  for (const window of [WINDOW, LAST_DAYS]) {
    for (const volumeBucket of ["day", "hour"] as const) {
      const options = { ...window, volumeBucket };
      const sessions = await read(`getSessionsAggregate ${JSON.stringify(options)}`, () =>
        getSessionsAggregate(projectId, options, db),
      );
      const spans = await read(`getSpansAggregate ${JSON.stringify(options)}`, () =>
        getSpansAggregate(projectId, options, db),
      );
      const logs = await read(`getLogsAggregate ${JSON.stringify(options)}`, () =>
        getLogsAggregate(projectId, options),
      );
      if (window === WINDOW) {
        assert.ok(sessions.count > 0 && spans.count > 0 && logs.count > 0, "each tab counts");
      }
    }
  }
});

test("the trace list and aggregates filter by commit", async () => {
  for (const traces of [
    { commits: [SHA_A] },
    { commits: [SHA_B, "c".repeat(40)] },
    { commits: ["d".repeat(40)] },
    { and: [{ commits: [SHA_A] }, { commits: [SHA_B] }] },
  ] satisfies TraceFilter[]) {
    const page = await read(`listTraces ${JSON.stringify(traces)}`, () =>
      listTraces(projectId, { ...WINDOW, traces }, db),
    );
    const expected = traces.commits?.includes(SHA_A) ? 2 : traces.commits?.includes(SHA_B) ? 1 : 0;
    assert.equal(page.items.length, expected, JSON.stringify(traces));
    await read(`getTraceAggregates ${JSON.stringify(traces)}`, () =>
      getTraceAggregates(projectId, { ...WINDOW, traces }, db),
    );
  }
});

test("named traces, spans and sessions read as the lists read them, of their project only", async () => {
  const other = "00000000-0000-4000-8000-0000000000ff";
  const byId = <T>(rows: readonly T[], id: (row: T) => string) =>
    Object.fromEntries(rows.map((row) => [id(row), row]));

  const traces = (await listTraces(projectId, { ...WINDOW, limit: 5 }, db)).items;
  const ids = traces.map(({ traceId }) => traceId);
  const named = await listTraces(projectId, { traceIds: [...ids, "no-such-trace"], limit: 6 }, db);
  assert.deepEqual(
    byId(named.items, ({ traceId }) => traceId),
    byId(traces, ({ traceId }) => traceId),
  );
  assert.deepEqual((await listTraces(other, { traceIds: ids }, db)).items, []);
  assert.deepEqual((await listTraces(projectId, { traceIds: [] }, db)).items, []);

  const spans = (await listSpans(projectId, { ...WINDOW, limit: 5 })).items;
  const spanKeys = spans.map(({ traceId, spanId }) => ({ traceId, spanId }));
  const namedSpans = await listSpans(projectId, {
    // A span id of another trace names no span.
    spanKeys: [...spanKeys, { traceId: "no-such-trace", spanId: spanKeys[0].spanId }],
    limit: 6,
  });
  assert.deepEqual(
    byId(namedSpans.items, ({ id }) => id),
    byId(spans, ({ id }) => id),
  );
  assert.deepEqual((await listSpans(other, { spanKeys })).items, []);
  assert.deepEqual((await listSpans(projectId, { spanKeys: [] })).items, []);

  const sessions = (await listSessionList(projectId, { filter: "all", limit: 3, now: NOW }, db))
    .items;
  const sessionIds = sessions.map(({ id }) => id);
  assert.deepEqual(
    byId(
      await listSessionsById(projectId, [...sessionIds, "no-such-session"], { now: NOW }, db),
      ({ id }) => id,
    ),
    byId(sessions, ({ id }) => id),
  );
  assert.deepEqual(await listSessionsById(other, sessionIds, { now: NOW }, db), []);
});

// --- helpers ----------------------------------------------------------------------------------

/** Runs `query`; a failing ClickHouse query fails the test with `label`. */
async function read<T>(label: string, query: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    throw new Error(label, { cause: error });
  }
}

/** The ledger build of the seed, run on the test database, then its idle turns closed. */
async function buildTurns(project: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    const result = await buildProjectTraceTurns(project, {
      getCursor: (id) => getTraceTurnsCursor(id, db),
      listEvents: (id, since, _db, limit) =>
        listTurnEventsPage(id, since, db, limit, { waitMs: 0 }),
      listHits: (ids) => listTurnEventHits(ids, db),
      loadTurns: (id, sessions, keys, reach) => loadReloadableTurns(id, sessions, keys, reach, db),
      loadRunTurns: (id, ids, runIds) => loadRunTraceTurns(id, ids, runIds, db),
      writePage: (input) => writeTurnPage(input, db),
      closeIdle: (id, idleBefore, now) => closeIdleTraceTurns(id, idleBefore, now, db),
      enqueueBuild: async () => null,
      enqueueReading: undefined,
      onBacklogDrained: undefined,
      onBacklogProgress: undefined,
      salt: "trace-readers-test",
      now: () => NOW,
      timeBudgetMs: 600_000,
    });
    if (!result.continued) break;
  }
}

/**
 * Traces with trace properties and an error root, and log records: with a trace and without, of
 * several severities, with attributes of each JSON type.
 */
async function seedExtras(project: string): Promise<void> {
  const at = (hours: number, ms = 0) => new Date(ANCHOR - hours * 3_600_000 + ms);
  const span = (n: number, trace: string, extra: Partial<NewOtelSpan>): NewOtelSpan => {
    const startedAt = extra.startedAt ?? at(n);
    const durationMs = extra.durationMs ?? 100;
    return {
      id: uuid(n),
      projectId: project,
      receivedAt: new Date(ANCHOR - 60_000 + n),
      traceId: trace,
      spanId: spanId(n),
      parentSpanId: null,
      name: "agent.run",
      kind: 2,
      spanClass: "other",
      startedAt,
      endedAt: new Date(startedAt.getTime() + durationMs),
      durationMs,
      statusCode: 1,
      attributes: {},
      ...extra,
    };
  };
  await insertOtelSpans(
    project,
    [
      span(1, "extra-1", { properties: { plan: "pro", release: "1.2.0" }, startedAt: at(5) }),
      span(2, "extra-1", {
        parentSpanId: spanId(1),
        name: "chat",
        spanClass: "llm_call",
        model: "m-extra",
        inputTokens: 12,
        outputTokens: 3,
        costUsd: "0.004",
        startedAt: at(5, 10),
        properties: { plan: "pro" },
        attributes: { "gen_ai.input.messages": "[]", "ratel.context.tokens": 12 },
      }),
      span(3, "extra-2", {
        properties: { plan: "free", release: "1.1.0" },
        statusCode: 2,
        startedAt: at(30),
      }),
      span(4, "extra-3", { properties: { plan: "pro" }, startedAt: at(50) }),
    ],
    db,
  );
  const log = (n: number, extra: Partial<NewOtelLog>): NewOtelLog => ({
    id: uuid(100 + n),
    projectId: project,
    receivedAt: at(n),
    occurredAt: at(n),
    eventName: "ratel.experiment.outcome",
    traceId: "extra-1",
    spanId: spanId(1),
    severityNumber: 9,
    experimentName: "checkout-flow",
    experimentArm: "b",
    experimentRole: "candidate",
    experimentAttrs: { score: n, nested: { ok: true } },
    attributes: { arm: "b", count: n, ok: n % 2 === 0, nested: { depth: [1, 2] }, none: null },
    body: { text: `record ${n}`, n },
    ...extra,
  });
  await insertOtelLogs(
    project,
    [
      log(1, {}),
      log(2, { severityNumber: 17, eventName: "app.error" }),
      log(3, { traceId: null, spanId: null, severityNumber: 21, body: null }),
      log(4, { traceId: null, spanId: null, experimentName: null, attributes: {} }),
      // Two records at one time: the id orders them.
      log(5, { occurredAt: at(30), id: uuid(201) }),
      log(6, { occurredAt: at(30), id: uuid(202), severityNumber: 13, body: "plain text" }),
      log(7, { occurredAt: at(80), severityNumber: 24 }),
    ],
    db,
  );
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return `e${value.toString(16).padStart(15, "0")}`;
}
