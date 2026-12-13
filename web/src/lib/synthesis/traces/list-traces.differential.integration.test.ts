import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias, unionAll } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { type NewOtelSpan, otelSpans } from "@/lib/ingest/otlp/schema";
import { recordStatements, rowsScanned } from "@/lib/platform/db/plan-test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  type ListTracesOptions,
  listTraces,
  type TracePage,
  type TraceQueriesDb,
  type TraceSummary,
  traceMembershipSubqueries,
} from "./queries";
import { containsText } from "./query-text";
import { lastModelCallFailedSql, rootFailedSql } from "./run-status-sql";
import { refreshTraceSummaries } from "./summary-refresh";
import { traceFilterMatch } from "./trace-filters";

/**
 * The differential test of the Turns list (RTL-15): `listTraces` against `listBefore`, the query
 * as it was before the list walked the roots index for a page by start. Random runs from a fixed
 * seed, with every shape a run can have: one root, two roots, no root, a root before the window or
 * spans after it, failed roots and calls, unpriced calls, experiments and tied start times. Every
 * page of every sort, in both directions and with each filter, must be the same.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Near now: ingest stamps the receipt time, and the summary sweep reads by it. */
const T0 = Math.floor(Date.now() / DAY) * DAY - 3 * DAY;
const WINDOW = { since: new Date(T0 + DAY / 4), until: new Date(T0 + 2 * DAY) };
const ROOT_NAMES = ["invoke_agent support", "checkout flow", "search docs"];

type TestDb = TraceQueriesDb &
  NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  NonNullable<Parameters<typeof refreshTraceSummaries>[1]>;
let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: TestDb;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as TestDb;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  await insertOtelSpans(PROJECT_ID, randomRuns(PROJECT_ID, 70, 23), db);
  await insertOtelSpans(OTHER_PROJECT_ID, randomRuns(OTHER_PROJECT_ID, 20, 29), db);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
});

after(async () => {
  await client.close();
});

const BY_START: [string, ListTracesOptions][] = [
  ["no window", {}],
  ["the window", WINDOW],
  ["the window by the rollup's start", { ...WINDOW, summaryWindow: true }],
  ["a root name", { ...WINDOW, rootName: "checkout" }],
  ["failed only", { ...WINDOW, errorOnly: true }],
  ["failed only, by the run rule", { ...WINDOW, errorOnly: true, unifiedRunStatus: true }],
  ["a span name and a model", { ...WINDOW, spanName: "chat", model: "model-b" }],
  ["an experiment arm", { ...WINDOW, experiment: "exp", arm: "b" }],
  ["a status facet", { ...WINDOW, statuses: [2] }],
  ["a rollup property", { ...WINDOW, traces: { minCostUsd: 0.003 } }],
];

for (const [name, options] of BY_START) {
  test(`every page by start is the same as before: ${name}`, async () => {
    for (const direction of ["desc", "asc"] as const) {
      const listed = await assertSamePages({ ...options, sort: "started", direction });
      assert.ok(listed.length >= 2, `${listed.length} runs`);
    }
  });
}

test("every page by duration, tokens and cost is the same as before", async () => {
  for (const sort of ["duration", "tokens", "cost"] as const)
    for (const direction of ["desc", "asc"] as const)
      await assertSamePages({ ...WINDOW, sort, direction });
});

test("a project the planner's statistics do not know: a page by start reads about its own runs", async () => {
  // Its own database: the statistics know the other project only, as after a load that no
  // ANALYZE has seen. The planner then expects one row from each read of the project.
  const fresh = await createMigratedPGlite();
  const freshDb = drizzle(fresh, { schema }) as unknown as TestDb;
  await fresh.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  await insertOtelSpans(OTHER_PROJECT_ID, randomRuns(OTHER_PROJECT_ID, 200, 31), freshDb);
  await fresh.exec("vacuum analyze");
  const rows = randomRuns(PROJECT_ID, 1500, 37);
  await insertOtelSpans(PROJECT_ID, rows, freshDb);

  for (const options of [{}, WINDOW, { ...WINDOW, direction: "asc" as const }]) {
    const { result, statements } = await recordStatements(freshDb, (on) =>
      listTraces(PROJECT_ID, { ...options, limit: 20 }, on),
    );
    assert.equal(result.items.length, 20);
    for (const statement of statements) {
      const scanned = await rowsScanned(fresh, statement);
      assert.ok(scanned <= rows.length / 5, `${scanned} of ${rows.length} rows, ${statement.sql}`);
    }
  }
});

/** Pages through both reads with the same cursors; returns the runs listed. */
async function assertSamePages(options: ListTracesOptions): Promise<TraceSummary[]> {
  let cursor: ListTracesOptions["cursor"];
  const listed: TraceSummary[] = [];
  do {
    const page = { ...options, cursor, limit: 6 };
    const actual = await listTraces(PROJECT_ID, page, db);
    const expected = await listBefore(PROJECT_ID, page, db);
    assert.deepEqual(actual, expected, `${JSON.stringify(options)}, after ${listed.length} runs`);
    listed.push(...actual.items);
    cursor = actual.nextCursor ?? undefined;
  } while (cursor);
  return listed;
}

/**
 * `count` runs of `project` over three days, from the seed `seed`. Starts fall on whole minutes,
 * so runs tie. Most runs have one root; some have two, none, a root before the window start, or
 * spans after the window end.
 */
function randomRuns(project: string, count: number, seed: number): NewOtelSpan[] {
  const random = mulberry32(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const out: NewOtelSpan[] = [];
  const prefix = project === PROJECT_ID ? "a" : "b";
  for (let run = 0; run < count; run += 1) {
    const traceId = `${prefix}${run.toString(16).padStart(31, "0")}`;
    const at = T0 + Math.floor(random() * 3 * 24 * 60) * MINUTE;
    const shape = pick(["one", "one", "one", "one", "two", "none", "early", "late"]);
    const experiment = random() < 0.2 ? { name: "exp", arm: pick(["a", "b"]) } : null;
    let n = 0;
    const span = (
      overrides: Partial<NewOtelSpan> & { at: number; parent?: string | null },
    ): string => {
      const { at: start, parent, ...rest } = overrides;
      n += 1;
      const spanId = `${prefix}${(run * 16 + n).toString(16).padStart(15, "0")}`;
      out.push({
        id: `${prefix}0000000-0000-4000-8000-${(run * 16 + n).toString(16).padStart(12, "0")}`,
        projectId: project,
        traceId,
        spanId,
        parentSpanId: parent === undefined ? null : parent,
        name: "step",
        kind: 1,
        spanClass: "other",
        startedAt: new Date(start),
        endedAt: new Date(start + 1_000),
        durationMs: 1_000,
        statusCode: 1,
        serviceName: pick(["agent", "worker"]),
        scopeName: "fixture",
        operationName: null,
        providerName: null,
        model: null,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        reasoningTokens: null,
        costUsd: null,
        searchOrigin: null,
        searchTarget: null,
        searchQuery: null,
        searchTopK: null,
        searchHitCount: null,
        experimentName: null,
        experimentArm: null,
        experimentRole: null,
        experimentAttrs: {},
        attributes: {},
        attrsTruncated: false,
        ...rest,
      });
      return spanId;
    };
    const root = (start: number) =>
      span({
        at: start,
        name: pick(ROOT_NAMES),
        durationMs: pick([1_000, 5_000, 30_000]),
        statusCode: random() < 0.15 ? 2 : 1,
        attributes: random() < 0.1 ? { "ratel.run.outcome": "failed" } : {},
        ...(experiment && random() < 0.5
          ? { experimentName: experiment.name, experimentArm: experiment.arm }
          : {}),
      });
    const parent =
      shape === "none"
        ? `${prefix}fffffffffffffff`
        : shape === "early"
          ? root(Math.min(at, WINDOW.since.getTime() - MINUTE))
          : root(at);
    if (shape === "two") root(at + pick([0, MINUTE, 40 * MINUTE]));
    const children = 1 + Math.floor(random() * 4);
    for (let c = 0; c < children; c += 1) {
      const start =
        shape === "late" && c === children - 1
          ? WINDOW.until.getTime() + MINUTE
          : at + (c + 1) * pick([0, 1_000, MINUTE]);
      const call = random() < 0.6;
      span({
        at: start,
        parent,
        name: call ? "chat" : "execute_tool lookup",
        spanClass: call ? "llm_call" : "tool",
        statusCode: random() < 0.1 ? 2 : 1,
        ...(call
          ? {
              model: pick(["model-a", "model-b"]),
              inputTokens: Math.floor(random() * 300),
              outputTokens: Math.floor(random() * 50),
              costUsd: random() < 0.15 ? null : (random() * 0.004).toFixed(6),
            }
          : {}),
        ...(experiment && random() < 0.3
          ? { experimentName: experiment.name, experimentArm: pick(["a", "b"]) }
          : {}),
      });
    }
  }
  return out;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---- `listTraces` before RTL-15: `queries.ts` at db44a48f. ---- */

async function listBefore(
  projectId: string,
  options: ListTracesOptions,
  on: TraceQueriesDb,
): Promise<TracePage> {
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
  const {
    dimensionTraceIds,
    conversationTraceIds,
    errorTraceIds,
    experimentTraceIds,
    facetTraceIds,
    runTraceIds,
  } = traceMembershipSubqueries(projectId, options, on);
  const representativeColumns = {
    traceId: otelSpans.traceId,
    rootSpanId: otelSpans.spanId,
    rootName: otelSpans.name,
    startedAt: otelSpans.startedAt,
    endedAt: otelSpans.endedAt,
    durationMs: otelSpans.durationMs,
    statusCode: otelSpans.statusCode,
    serviceName: otelSpans.serviceName,
    experimentName: otelSpans.experimentName,
    experimentArm: otelSpans.experimentArm,
    rootFailed: rootFailedSql(otelSpans.statusCode, otelSpans.attributes).as("root_failed"),
  };
  const windowBounds = spanWindowBefore(projectId, options);
  const rootedTraces = on
    .selectDistinctOn([otelSpans.traceId], representativeColumns)
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), isNull(otelSpans.parentSpanId), windowBounds))
    .orderBy(asc(otelSpans.traceId), asc(otelSpans.startedAt), asc(otelSpans.spanId));
  const inWindowRootTraceIds = on
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), isNull(otelSpans.parentSpanId), windowBounds))
    .groupBy(otelSpans.traceId);
  const inWindowRootless = on
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), windowBounds))
    .groupBy(otelSpans.traceId)
    .having(notInArray(otelSpans.traceId, inWindowRootTraceIds))
    .as("in_window_rootless");
  const rootProbe = alias(otelSpans, "root_probe");
  const rootlessCandidates = on
    .select({ traceId: inWindowRootless.traceId })
    .from(inWindowRootless)
    .where(
      notExists(
        on
          .select({ present: sql`1` })
          .from(rootProbe)
          .where(
            and(
              eq(rootProbe.projectId, projectId),
              eq(rootProbe.traceId, inWindowRootless.traceId),
              isNull(rootProbe.parentSpanId),
            ),
          ),
      ),
    )
    .as("rootless_candidates");
  const rootlessRepresentative = on
    .select(representativeColumns)
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        windowBounds,
        eq(otelSpans.traceId, rootlessCandidates.traceId),
      ),
    )
    .orderBy(asc(otelSpans.startedAt), asc(otelSpans.spanId))
    .limit(1)
    .as("rootless_representative");
  const rootlessTraces = on
    .select({
      traceId: rootlessRepresentative.traceId,
      rootSpanId: rootlessRepresentative.rootSpanId,
      rootName: rootlessRepresentative.rootName,
      startedAt: rootlessRepresentative.startedAt,
      endedAt: rootlessRepresentative.endedAt,
      durationMs: rootlessRepresentative.durationMs,
      statusCode: rootlessRepresentative.statusCode,
      serviceName: rootlessRepresentative.serviceName,
      experimentName: rootlessRepresentative.experimentName,
      experimentArm: rootlessRepresentative.experimentArm,
      rootFailed: rootlessRepresentative.rootFailed,
    })
    .from(rootlessCandidates)
    .crossJoinLateral(rootlessRepresentative);
  const representatives = unionAll(rootedTraces, rootlessTraces).as("trace_representatives");
  const rootColumns = {
    traceId: representatives.traceId,
    rootSpanId: representatives.rootSpanId,
    rootName: representatives.rootName,
    startedAt: representatives.startedAt,
    endedAt: representatives.endedAt,
    durationMs: representatives.durationMs,
    statusCode: representatives.statusCode,
    serviceName: representatives.serviceName,
    experimentName: representatives.experimentName,
    experimentArm: representatives.experimentArm,
    rootFailed: representatives.rootFailed,
  };
  const sort = options.sort ?? "started";
  const direction = options.direction ?? "desc";
  const order = direction === "asc" ? asc : desc;
  const before = direction === "asc" ? gt : lt;
  const rootFilter = and(
    options.rootName !== undefined
      ? containsText(representatives.rootName, options.rootName)
      : undefined,
    errorTraceIds ? inArray(representatives.traceId, errorTraceIds) : undefined,
    experimentTraceIds ? inArray(representatives.traceId, experimentTraceIds) : undefined,
    dimensionTraceIds ? inArray(representatives.traceId, dimensionTraceIds) : undefined,
    conversationTraceIds ? inArray(representatives.traceId, conversationTraceIds) : undefined,
    facetTraceIds ? inArray(representatives.traceId, facetTraceIds) : undefined,
    ...runTraceIds.map((ids) => inArray(representatives.traceId, ids)),
    traceFilterMatch(projectId, options.traces, sql`${representatives.traceId}`) ?? undefined,
  );
  const roots =
    sort === "tokens" || sort === "cost"
      ? await (() => {
          const traceTotals = on
            .select({
              traceId: otelSpans.traceId,
              totalTokens:
                sql<number>`coalesce(sum(coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)), 0)::float8`.as(
                  "total_tokens",
                ),
              costUsd: sql<number>`coalesce(sum(${otelSpans.costUsd}), 0)::float8`.as("cost_usd"),
            })
            .from(otelSpans)
            .where(and(eq(otelSpans.projectId, projectId), windowBounds))
            .groupBy(otelSpans.traceId)
            .as("trace_totals");
          const metricSort = sort === "tokens" ? traceTotals.totalTokens : traceTotals.costUsd;
          const metricSortExpression = sql<number>`${metricSort}`;
          const cursorFilter = options.cursor
            ? options.cursor.sortValue === undefined
              ? sql`false`
              : or(
                  before(metricSortExpression, options.cursor.sortValue),
                  and(
                    eq(metricSortExpression, options.cursor.sortValue),
                    before(representatives.traceId, options.cursor.traceId),
                  ),
                )
            : undefined;
          return on
            .select(rootColumns)
            .from(representatives)
            .innerJoin(traceTotals, eq(traceTotals.traceId, representatives.traceId))
            .where(and(rootFilter, cursorFilter))
            .orderBy(order(metricSortExpression), order(representatives.traceId))
            .limit(limit + 1);
        })()
      : await (() => {
          const recordSort =
            sort === "started" ? representatives.startedAt : representatives.durationMs;
          const cursorFilter = options.cursor
            ? sort === "started"
              ? or(
                  before(recordSort, options.cursor.startedAt),
                  and(
                    eq(recordSort, options.cursor.startedAt),
                    before(representatives.traceId, options.cursor.traceId),
                  ),
                )
              : options.cursor.sortValue === undefined
                ? sql`false`
                : or(
                    before(recordSort, options.cursor.sortValue),
                    and(
                      eq(recordSort, options.cursor.sortValue),
                      before(representatives.traceId, options.cursor.traceId),
                    ),
                  )
            : undefined;
          return on
            .select(rootColumns)
            .from(representatives)
            .where(and(rootFilter, cursorFilter))
            .orderBy(order(recordSort), order(representatives.traceId))
            .limit(limit + 1);
        })();
  const hasMore = roots.length > limit;
  const pageRoots = roots.slice(0, limit);
  if (pageRoots.length === 0) return { items: [], hasMore: false, nextCursor: null };
  const pageTraceIds = pageRoots.map(({ traceId }) => traceId);
  const activeExperimentPairFilter = and(
    options.experiment !== undefined
      ? containsText(otelSpans.experimentName, options.experiment)
      : undefined,
    options.arm !== undefined ? containsText(otelSpans.experimentArm, options.arm) : undefined,
  );
  const experimentPairPriority =
    activeExperimentPairFilter === undefined
      ? sql<number>`0`
      : sql<number>`case when ${activeExperimentPairFilter} then 0 else 1 end`;
  const rankedExperimentPairs = on
    .select({
      traceId: otelSpans.traceId,
      experimentName: otelSpans.experimentName,
      experimentArm: otelSpans.experimentArm,
      pairRank:
        sql<number>`(row_number() over (partition by ${otelSpans.traceId} order by ${experimentPairPriority}, case when ${otelSpans.parentSpanId} is null then 0 else 1 end, ${otelSpans.startedAt}, ${otelSpans.spanId}))::int`.as(
          "pair_rank",
        ),
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        inArray(otelSpans.traceId, pageTraceIds),
        or(isNotNull(otelSpans.experimentName), isNotNull(otelSpans.experimentArm)),
      ),
    )
    .as("ranked_experiment_pairs");
  const unpricedCall = and(
    isNull(otelSpans.costUsd),
    isNotNull(otelSpans.model),
    or(isNotNull(otelSpans.inputTokens), isNotNull(otelSpans.outputTokens)),
  );
  const aggregates = await on
    .select({
      traceId: otelSpans.traceId,
      spanCount: sql<number>`count(*)::int`,
      errorCount: sql<number>`count(*) filter (where ${otelSpans.statusCode} = 2)::int`,
      inputTokens: windowBounds
        ? sql<number>`coalesce(sum(${otelSpans.inputTokens}) filter (where ${windowBounds}), 0)::float8`
        : sql<number>`coalesce(sum(${otelSpans.inputTokens}), 0)::float8`,
      outputTokens: windowBounds
        ? sql<number>`coalesce(sum(${otelSpans.outputTokens}) filter (where ${windowBounds}), 0)::float8`
        : sql<number>`coalesce(sum(${otelSpans.outputTokens}), 0)::float8`,
      costUsd: windowBounds
        ? sql<string>`coalesce(sum(${otelSpans.costUsd}) filter (where ${windowBounds}), 0)::text`
        : sql<string>`coalesce(sum(${otelSpans.costUsd}), 0)::text`,
      unpricedCalls: sql<number>`count(*) filter (where ${and(unpricedCall, windowBounds)})::int`,
      lastModelCallFailed: lastModelCallFailedSql(otelSpans),
      experimentName: rankedExperimentPairs.experimentName,
      experimentArm: rankedExperimentPairs.experimentArm,
    })
    .from(otelSpans)
    .leftJoin(
      rankedExperimentPairs,
      and(
        eq(rankedExperimentPairs.traceId, otelSpans.traceId),
        eq(rankedExperimentPairs.pairRank, 1),
      ),
    )
    .where(and(eq(otelSpans.projectId, projectId), inArray(otelSpans.traceId, pageTraceIds)))
    .groupBy(
      otelSpans.traceId,
      rankedExperimentPairs.experimentName,
      rankedExperimentPairs.experimentArm,
    );
  const aggregateByTrace = new Map(aggregates.map((aggregate) => [aggregate.traceId, aggregate]));
  const items = pageRoots.map((root): TraceSummary => {
    const aggregate = aggregateByTrace.get(root.traceId);
    const inputTokens = aggregate?.inputTokens ?? 0;
    const outputTokens = aggregate?.outputTokens ?? 0;
    return {
      ...root,
      spanCount: aggregate?.spanCount ?? 0,
      errorCount: aggregate?.errorCount ?? 0,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: Number(aggregate?.costUsd ?? 0),
      unpricedCalls: aggregate?.unpricedCalls ?? 0,
      experimentName: aggregate?.experimentName ?? null,
      experimentArm: aggregate?.experimentArm ?? null,
      lastModelCallFailed: aggregate?.lastModelCallFailed ?? false,
    };
  });
  const last = items.at(-1);
  return {
    items,
    hasMore,
    nextCursor:
      hasMore && last
        ? {
            startedAt: last.startedAt,
            traceId: last.traceId,
            ...(sort === "started"
              ? {}
              : {
                  sortValue:
                    sort === "duration"
                      ? last.durationMs
                      : sort === "tokens"
                        ? last.totalTokens
                        : last.costUsd,
                }),
          }
        : null,
  };
}

function spanWindowBefore(
  projectId: string,
  { since, until, summaryWindow }: Pick<ListTracesOptions, "since" | "until" | "summaryWindow">,
) {
  if (!summaryWindow || !since || !until)
    return and(
      since ? gte(otelSpans.startedAt, since) : undefined,
      until ? lt(otelSpans.startedAt, until) : undefined,
    );
  return sql`${otelSpans.traceId} in (select s.trace_id from otel_trace_summaries s
    where s.project_id = ${projectId}
      and s.started_at >= ${since.toISOString()}::timestamptz
      and s.started_at < ${until.toISOString()}::timestamptz)`;
}
