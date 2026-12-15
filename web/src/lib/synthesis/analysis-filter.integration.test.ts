import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { composition } from "@/lib/composition/ports";
import type { AnalysisFilterPort } from "@/lib/contracts/analysis-filter";
import { buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import {
  getTraceTurnsCursor,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import { seedSpans, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { projects } from "@/lib/platform/projects/schema";
import { loadInferredToolShare } from "@/lib/readings/trace-signals/inferred-tools-query";
import { loadPartialFacts } from "@/lib/readings/trace-signals/partial-reading-query";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import {
  countCapturedSearches,
  countCapturedSearchesPerWindow,
  listSearchTelemetryProjects,
  loadSearchSelections,
} from "@/lib/synthesis/match-quality/search-source";

/**
 * Every analysis query, with the edition filtering the trace "skipped" and without a filter: the
 * traces "kept" and "skipped", and a search of no trace. The trace data is in ClickHouse (the test
 * preload gives this process its own database), where the reads leave out the trace ids the filter
 * names (`skippedTraceIds`); the turn ledger applies the SQL condition in Postgres (PGlite).
 */

const NOW = new Date();
const AT = new Date(NOW.getTime() - 3_600_000);
const WINDOW = { since: new Date(NOW.getTime() - 86_400_000), until: NOW };

const skipping: AnalysisFilterPort = {
  // Correlated on the project, as an edition's lookup is: it also proves both project forms.
  analyzedTraceCondition: async (projectId, traceId) => {
    const project = typeof projectId === "string" ? sql`${projectId}::uuid` : projectId;
    return sql`not exists (
      select 1 from projects p where p.id = ${project} and ${traceId} = 'skipped'
    )`;
  },
  skippedTraceIds: async () => ["skipped"],
};

async function withFilter<T>(filter: AnalysisFilterPort, run: () => Promise<T>): Promise<T> {
  const before = composition.analysisFilter;
  composition.analysisFilter = filter;
  try {
    return await run();
  } finally {
    composition.analysisFilter = before;
  }
}

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function searchEvent(n: number, traceId: string | null, projectId = PROJECT_ID) {
  return {
    id: id(n),
    projectId,
    type: "search",
    clientEventId: `e${n}`,
    sessionId: `s${n}`,
    traceId,
    query: "refund an order",
    occurredAt: AT,
    receivedAt: new Date(AT.getTime() + n),
    payload: {},
  };
}

async function seed() {
  const { client, db } = await setupDb();
  await seedTraceEvents([searchEvent(1, "kept"), searchEvent(2, null), searchEvent(3, "skipped")]);
  const span = (n: number, traceId: string) => ({
    id: id(n),
    projectId: PROJECT_ID,
    traceId,
    spanId: `sp${n}`,
    name: "run",
    kind: 1,
    spanClass: "tool",
    startedAt: AT,
    endedAt: AT,
    durationMs: 10,
    statusCode: 1,
    operationName: "execute_tool",
    attributes: {},
  });
  await seedSpans([span(4, "kept"), span(5, "skipped")]);
  return { client, db };
}

type Db = Awaited<ReturnType<typeof seed>>["db"];

async function read(db: Db) {
  const options = { now: NOW, windowDays: 7 } as const;
  return {
    inferred: (await loadInferredToolShare(PROJECT_ID, options)).toolSpans,
    partial: (await loadPartialFacts(PROJECT_ID, options)).runs,
    searches: await countCapturedSearches(PROJECT_ID, WINDOW),
    perWindow: (await countCapturedSearchesPerWindow(PROJECT_ID, [7])).counts.get(7),
    projects: (await listSearchTelemetryProjects(WINDOW, db)).length,
    selections: (await loadSearchSelections(PROJECT_ID, WINDOW, db)).selections.length,
    page: (await listTurnEventsPage(PROJECT_ID, new Date(0), db)).map((row) => [
      row.traceId,
      row.analysisSkipped,
    ]),
  };
}

test("the default filter reads every trace", async () => {
  const { client, db } = await seed();
  assert.deepEqual(await read(db), {
    inferred: 2,
    partial: 2,
    searches: 3,
    perWindow: 3,
    projects: 1,
    selections: 3,
    page: [
      ["kept", false],
      [null, false],
      ["skipped", false],
    ],
  });
  await client.close();
});

test("an edition's filter keeps every query off a skipped trace", async () => {
  const { client, db } = await seed();
  assert.deepEqual(await withFilter(skipping, () => read(db)), {
    inferred: 1,
    partial: 1,
    searches: 2,
    perWindow: 2,
    projects: 1,
    selections: 2,
    page: [
      ["kept", false],
      [null, false],
      ["skipped", true],
    ],
  });
  // A project whose only search is on a skipped trace is no candidate.
  const only = "11111111-1111-4111-8111-111111111112";
  const [project] = await db.select().from(projects);
  assert.ok(project);
  await db.insert(projects).values({
    id: only,
    organizationId: project.organizationId,
    name: "Only skipped",
    slug: "only-skipped",
  });
  await seedTraceEvents([searchEvent(6, "skipped", only)]);
  assert.deepEqual(await withFilter(skipping, () => listSearchTelemetryProjects(WINDOW, db)), [
    PROJECT_ID,
  ]);
  await client.close();
});

test("the turn build skips the trace and still moves its cursor past it", async () => {
  const { client, db } = await seed();
  const result = await withFilter(skipping, () =>
    buildProjectTraceTurns(PROJECT_ID, {
      getCursor: (p) => getTraceTurnsCursor(p, db),
      listEvents: (p, since, _db, limit) => listTurnEventsPage(p, since, db, limit),
      listHits: (ids) => listTurnEventHits(ids, db),
      loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
      loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
      writePage: (input) => writeTurnPage(input, db),
      closeIdle: async () => 0,
      enqueueBuild: async () => null,
      observability: { trackSystemEvent: async () => {} },
      salt: "test-salt",
    }),
  );
  assert.equal(result.events, 2);
  assert.equal(result.turnsWritten, 2);
  const last = new Date(AT.getTime() + 3);
  assert.equal((await getTraceTurnsCursor(PROJECT_ID, db))?.at.getTime(), last.getTime());
  await client.close();
});
