import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { seedSiteCopilot } from "@/lib/console/seed/site-copilot-seed";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { calibrationOperations } from "@/lib/mcp/operations/calibration";
import { buildRegistry } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createCalibrationQueries } from "@/lib/synthesis/experiments/calibration-queries";
import { createCalibrationService } from "@/lib/synthesis/experiments/calibration-service";
import type { ComparisonFilterSelection } from "@/lib/synthesis/experiments/calibration-types";
import { createExperimentService } from "@/lib/synthesis/experiments/service";
import {
  countExperimentComparisons,
  countRankingComparisons,
  getRankingComparisonSummary,
  getSelectionDetail,
  listComparedQueries,
  listRankingComparisons,
} from "@/lib/synthesis/traces/experiment-calibration-queries";
import {
  getExperimentConversionMetrics,
  getExperimentLifecycleDiagnostics,
  listExperimentLifecycleArmMetrics,
} from "@/lib/synthesis/traces/experiment-lifecycle-queries";
import {
  createExperimentQueries,
  getArmMetricAggregates,
  listArmSearchSpans,
  listExperimentDetectionAggregates,
} from "@/lib/synthesis/traces/experiment-queries";

/**
 * The experiment and calibration reads on ClickHouse (ADR-0025). The Site Copilot seed plus one
 * experiment with two arms (`control` serves, `candidate` shadows) go to ClickHouse through the
 * app's writers: tagged spans (roots, model calls, searches, a trace with both arms, a trace whose
 * root is out of the window) and the lifecycle log records (results, comparisons, skips,
 * fallbacks, drops, outcomes, invocations). The project is in PGlite.
 */

const ORG = LOCAL_ORGANIZATION_ID;
const ANCHOR = Date.UTC(2026, 11, 10, 12);
const WINDOW = { since: new Date(ANCHOR - 2 * 86_400_000), until: new Date(ANCHOR + 86_400_000) };
const EXPERIMENT = "ranker-v2";
const KEY = "ratel.experiment.";

type Db = ReturnType<typeof getDb>;

let db: Db;
let pglite: { close(): Promise<void> };
let projectId: string;

before(async () => {
  const client = await createMigratedPGlite();
  pglite = client;
  await client.exec(`insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme')`);
  db = drizzle(client, { schema }) as unknown as Db;
  const seeded = await seedSiteCopilot(
    { organizationId: ORG, turns: 8, seed: 11, anchorMs: ANCHOR },
    db,
  );
  projectId = seeded.projectId;
  await seedExperiment(projectId);
});

after(async () => {
  // An open PGlite keeps the test process running.
  await pglite.close();
});

test("the experiment's arms and metrics", async () => {
  const detection = await listExperimentDetectionAggregates(projectId, WINDOW);
  const arms = detection.armAggregates.filter((arm) => arm.experimentName === EXPERIMENT);
  assert.deepEqual(arms.map((arm) => arm.arm).sort(), ["candidate", "control"]);
  assert.equal(detection.multiArmCounts.length, 1, "one trace ran both arms");

  const metrics = await getArmMetricAggregates(projectId, EXPERIMENT, WINDOW);
  assert.equal(metrics.length, 2);
  assert.equal(
    metrics.find((arm) => arm.arm === "candidate")?.averageSearchHitCount,
    null,
    "a search with no hit count makes the arm's average unknown",
  );

  const searches = await listArmSearchSpans(projectId, EXPERIMENT, WINDOW);
  assert.ok(searches.length >= 4, `${searches.length} searches`);

  assert.deepEqual(await getArmMetricAggregates(projectId, "no-such-experiment", WINDOW), []);
  assert.deepEqual(
    await listExperimentDetectionAggregates(projectId, { since: new Date(0), until: new Date(1) }),
    { armAggregates: [], multiArmCounts: [] },
  );
});

test("the experiment lifecycle", async () => {
  const lifecycle = await listExperimentLifecycleArmMetrics(projectId, EXPERIMENT, WINDOW);
  assert.equal(lifecycle[0]?.arm, "candidate");
  assert.deepEqual(lifecycle[0]?.dropsByReason, { queue_full: 1, unknown: 1 });
  assert.equal(lifecycle[0]?.agreementK, null, "two k values: no single k");

  const conversion = await getExperimentConversionMetrics(projectId, EXPERIMENT, WINDOW);
  assert.ok(conversion.arms.length >= 2, "outcomes of both arms");
  assert.equal(conversion.unresolvedOutcomeCount, 1);
  assert.equal(conversion.attributedInvocationCount, 2);

  assert.equal(
    (await getExperimentLifecycleDiagnostics(projectId, WINDOW)).hasLifecycleEvents,
    true,
  );
  const before = await getExperimentLifecycleDiagnostics(projectId, {
    since: new Date(0),
    until: new Date(1),
  });
  assert.equal(before.hasLifecycleEvents, false);
  assert.ok(before.latestLogAt, "the project's latest lifecycle record, outside the window");
  const experiments = await createExperimentService(createExperimentQueries()).listExperiments(
    projectId,
    WINDOW,
  );
  assert.match(JSON.stringify(experiments), /ranker-v2/);
});

test("the calibration reads", async () => {
  const counts = await countExperimentComparisons(projectId, [EXPERIMENT, "missing"], WINDOW);
  assert.deepEqual(counts, [{ experimentName: EXPERIMENT, comparisonCount: 5, mismatchCount: 3 }]);

  const summary = await getRankingComparisonSummary(projectId, EXPERIMENT, WINDOW);
  assert.equal(summary.length, 1);
  assert.equal(summary[0]?.jaccardByK.length, 2);

  const selections: ComparisonFilterSelection[] = [
    { scope: "all", facets: [], match: "any" },
    { scope: "mismatch", facets: [], match: "any" },
    { scope: "all", facets: ["order"], match: "any" },
    { scope: "all", facets: ["top1"], match: "any" },
    { scope: "all", facets: ["missing", "added"], match: "any" },
    { scope: "all", facets: ["missing", "added"], match: "all" },
    { scope: "mismatch", facets: ["outcome", "order"], match: "any" },
  ];
  const sizes: number[] = [];
  for (const selection of selections) {
    const count = await countRankingComparisons(projectId, EXPERIMENT, WINDOW, { selection });
    sizes.push(count);
    const rows = await listRankingComparisons(projectId, EXPERIMENT, WINDOW, { selection });
    assert.equal(rows.length, count, JSON.stringify(selection));
  }
  assert.deepEqual(sizes.slice(0, 3), [5, 3, 2], "all, mismatch, reordered");
  const page = await listRankingComparisons(projectId, EXPERIMENT, WINDOW, { limit: 2, offset: 1 });
  assert.equal(page.length, 2);

  const detail = await getSelectionDetail(projectId, "sel-1");
  assert.equal(detail?.traceHasSpans, true);
  const traceless = await getSelectionDetail(projectId, "sel-4");
  assert.equal(traceless?.traceId, null);
  const outcomeOnly = await getSelectionDetail(projectId, "sel-none");
  assert.deepEqual(
    outcomeOnly?.records.map((record) => record.eventName),
    ["ratel.experiment.outcome"],
  );
  assert.equal(await getSelectionDetail(projectId, "sel-unknown"), null);

  const queries = await listComparedQueries(projectId, WINDOW, 20);
  assert.equal(queries[0]?.mismatchSelectionId, "sel-2");
  assert.equal(queries.find((row) => row.query === "query sel-1")?.mismatchSelectionId, null);
});

test("the MCP calibration operations", async () => {
  const operations = calibrationOperations({
    listExperiments: (...args) =>
      createExperimentService(createExperimentQueries()).listExperiments(...args),
    resolveCalibrationSummaries: (...args) =>
      createCalibrationService(createCalibrationQueries()).resolveCalibrationSummaries(...args),
    getRankingCalibration: (...args) =>
      createCalibrationService(createCalibrationQueries()).getRankingCalibration(...args),
    listComparisonPage: (...args) =>
      createCalibrationService(createCalibrationQueries()).listComparisonPage(...args),
  });
  const auth: McpAuthContext = {
    kind: "api-key",
    projectId,
    apiKeyId: "key-1",
    scopes: ["*"],
    organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
  };
  const window = { since: WINDOW.since.toISOString(), until: WINDOW.until.toISOString() };
  const run = (id: string, params: Record<string, unknown>) =>
    dispatchOperation(
      id,
      { ...window, ...params },
      { contentOptIn: async () => true, registry: buildRegistry(operations), auth },
    );

  const list = await run("list_calibrations", {});
  assert.match(JSON.stringify(list), /ranker-v2/);
  const detail = await run("get_calibration", { experimentName: EXPERIMENT });
  assert.match(JSON.stringify(detail), /candidate/);
  const mismatches = await run("list_calibration_mismatches", { experimentName: EXPERIMENT });
  assert.match(JSON.stringify(mismatches), /sel-2/);
  const reordered = await run("list_calibration_mismatches", {
    experimentName: EXPERIMENT,
    facets: ["order"],
    includeAgreements: true,
  });
  assert.match(JSON.stringify(reordered), /sel-2/);
});

async function seedExperiment(project: string): Promise<void> {
  const at = (hours: number, ms = 0) => new Date(ANCHOR - hours * 3_600_000 + ms);
  let n = 0;
  const span = (trace: string, extra: Partial<NewOtelSpan>): NewOtelSpan => {
    n += 1;
    const startedAt = extra.startedAt ?? at(1);
    const durationMs = extra.durationMs ?? 100 + n * 7;
    return {
      id: uuid(1000 + n),
      projectId: project,
      receivedAt: new Date(ANCHOR - 60_000 + n),
      traceId: trace,
      spanId: spanId(1000 + n),
      parentSpanId: null,
      name: "agent.run",
      kind: 2,
      spanClass: "other",
      startedAt,
      endedAt: new Date(startedAt.getTime() + durationMs),
      durationMs,
      statusCode: 1,
      attributes: {},
      experimentName: EXPERIMENT,
      ...extra,
    };
  };
  const run = (
    trace: string,
    arm: string,
    hours: number,
    hits: (number | null)[],
    error = false,
  ) => {
    const root = span(trace, {
      experimentArm: arm,
      startedAt: at(hours),
      statusCode: error ? 2 : 1,
    });
    return [
      root,
      span(trace, {
        parentSpanId: root.spanId,
        name: "chat",
        spanClass: "llm_call",
        experimentArm: arm,
        inputTokens: 100 + hours,
        outputTokens: 10 + hours,
        costUsd: `0.00${hours}`,
        startedAt: at(hours, 10),
      }),
      ...hits.map((hit, index) =>
        span(trace, {
          parentSpanId: root.spanId,
          name: "ratel.search",
          spanClass: "ratel_search",
          experimentArm: arm,
          searchHitCount: hit,
          startedAt: at(hours, 20 + index),
        }),
      ),
    ];
  };
  const both = span("exp-both", { experimentArm: "control", startedAt: at(3) });
  await insertOtelSpans(
    project,
    [
      ...run("exp-1", "control", 2, [3, 5]),
      ...run("exp-2", "control", 4, [2], true),
      ...run("exp-3", "candidate", 5, [4]),
      ...run("exp-4", "candidate", 6, [null, 1]),
      both,
      span("exp-both", {
        parentSpanId: both.spanId,
        experimentArm: "candidate",
        spanClass: "ratel_search",
        searchHitCount: 6,
        startedAt: at(3, 50),
      }),
      // A blank arm is not an arm.
      span("exp-blank", { experimentArm: "  ", startedAt: at(7) }),
      // The root started before the window: the trace is left out.
      span("exp-early", { experimentArm: "control", startedAt: at(60) }),
      span("exp-early", {
        parentSpanId: spanId(1000 + n),
        experimentArm: "control",
        spanClass: "ratel_search",
        searchHitCount: 1,
        startedAt: at(8),
      }),
    ],
    db,
  );

  let m = 0;
  const log = (
    eventName: string,
    selection: string | null,
    arm: string | null,
    role: string | null,
    attrs: Record<string, unknown>,
    minutes: number,
    traceId: string | null = "exp-1",
  ): NewOtelLog => {
    m += 1;
    return {
      id: uuid(5000 + m),
      projectId: project,
      receivedAt: at(1, minutes * 60_000),
      occurredAt: at(1, minutes * 60_000),
      eventName,
      traceId,
      spanId: null,
      severityNumber: 9,
      experimentName: EXPERIMENT,
      experimentArm: arm,
      experimentRole: role,
      experimentSelectionId: selection,
      experimentAttrs: attrs,
      attributes: {},
      body: null,
    };
  };
  const results = (selection: string, arm: string, role: string, ids: unknown[], at: number) =>
    log(`${KEY}results`, selection, arm, role, { [`${KEY}result_ids`]: ids }, at);
  const comparison = (
    selection: string,
    at: number,
    attrs: Record<string, unknown>,
    traceId: string | null = "exp-1",
  ) =>
    log(
      `${KEY}comparison`,
      selection,
      "candidate",
      "shadow",
      {
        [`${KEY}served.arm`]: "control",
        [`${KEY}query`]: `query ${selection}`,
        [`${KEY}served.outcome`]: "ok",
        [`${KEY}shadow.outcome`]: "ok",
        [`${KEY}served.duration_ms`]: 40 + at,
        [`${KEY}shadow.duration_ms`]: 55 + at * 2,
        [`${KEY}agreement.k`]: 5,
        ...attrs,
      },
      at,
      traceId,
    );
  await insertOtelLogs(
    project,
    [
      // sel-1: agreed.
      results("sel-1", "control", "serving", ["a", "b", "c"], 1),
      results("sel-1", "candidate", "shadow", ["a", "b", "c"], 2),
      comparison("sel-1", 3, {
        [`${KEY}agreement.top1`]: true,
        [`${KEY}agreement.exact_order`]: true,
        [`${KEY}agreement.overlap_count`]: 3,
        [`${KEY}served.hit_count`]: 3,
        [`${KEY}shadow.hit_count`]: 3,
        [`${KEY}agreement.jaccard_at_k`]: 1,
      }),
      // sel-2: reordered (b and a swap).
      results("sel-2", "control", "serving", ["a", "b", "c"], 4),
      results("sel-2", "candidate", "shadow", ["b", "a", "c"], 5),
      comparison("sel-2", 6, {
        [`${KEY}agreement.top1`]: false,
        [`${KEY}agreement.exact_order`]: false,
        [`${KEY}agreement.overlap_count`]: 3,
        [`${KEY}served.hit_count`]: 3,
        [`${KEY}shadow.hit_count`]: 3,
        [`${KEY}agreement.jaccard_at_k`]: 1,
      }),
      // sel-3: the shadow drops c and adds d, and times out.
      results("sel-3", "control", "serving", ["a", "b", "c"], 7),
      results("sel-3", "candidate", "shadow", ["a", "b", "d"], 8),
      comparison("sel-3", 9, {
        [`${KEY}agreement.top1`]: true,
        [`${KEY}agreement.exact_order`]: false,
        [`${KEY}agreement.overlap_count`]: 2,
        [`${KEY}served.hit_count`]: 3,
        [`${KEY}shadow.hit_count`]: 3,
        [`${KEY}agreement.jaccard_at_k`]: 0.5,
        [`${KEY}shadow.outcome`]: "timeout",
      }),
      // sel-4: no rankings exported, a reorder by the counts; no trace.
      comparison(
        "sel-4",
        10,
        {
          [`${KEY}agreement.top1`]: true,
          [`${KEY}agreement.exact_order`]: false,
          [`${KEY}agreement.overlap_count`]: 2,
          [`${KEY}served.hit_count`]: 2,
          [`${KEY}shadow.hit_count`]: 2,
          [`${KEY}agreement.jaccard_at_k`]: 1,
          [`${KEY}agreement.k`]: 3,
          [`${KEY}shadow.outcome`]: null,
        },
        null,
      ),
      // sel-5: agreement attributes of the wrong JSON types.
      comparison("sel-5", 11, {
        [`${KEY}agreement.top1`]: "yes",
        [`${KEY}agreement.exact_order`]: true,
        [`${KEY}agreement.jaccard_at_k`]: "1",
        [`${KEY}query`]: "query sel-1",
      }),
      log(`${KEY}skip`, "sel-6", "candidate", "shadow", {}, 12),
      log(
        `${KEY}fallback`,
        "sel-6",
        "candidate",
        "shadow",
        {
          [`${KEY}fallback.effective_arm`]: "candidate",
        },
        13,
      ),
      log(
        `${KEY}drop`,
        "sel-7",
        "candidate",
        "shadow",
        { [`${KEY}drop.reason`]: "queue_full" },
        14,
      ),
      log(`${KEY}drop`, "sel-8", "candidate", "shadow", {}, 15),
      // Outcomes: by the serving arm, by a fallback, and one with no arm.
      log(
        `${KEY}outcome`,
        "sel-1",
        null,
        null,
        {
          [`${KEY}outcome.label`]: "resolved",
          [`${KEY}outcome.score`]: 0.9,
        },
        16,
      ),
      log(`${KEY}outcome`, "sel-2", null, null, { [`${KEY}outcome.label`]: " " }, 17),
      log(
        `${KEY}outcome`,
        "sel-6",
        null,
        null,
        {
          [`${KEY}outcome.label`]: "escalated",
          [`${KEY}outcome.score`]: 0.2,
        },
        18,
      ),
      log(`${KEY}outcome`, "sel-none", null, null, {}, 19),
      // Invocations: two attributed, one not.
      log(
        `${KEY}invocation`,
        "sel-1",
        null,
        null,
        {
          [`${KEY}invocation.attributed`]: true,
          [`${KEY}effective_arm`]: "control",
          [`${KEY}invocation.rank`]: 0,
          [`${KEY}invocation.age_ms`]: 1200,
        },
        20,
      ),
      log(
        `${KEY}invocation`,
        "sel-2",
        null,
        null,
        {
          [`${KEY}invocation.attributed`]: true,
          [`${KEY}effective_arm`]: "control",
          [`${KEY}invocation.rank`]: -1,
          [`${KEY}invocation.age_ms`]: 800,
        },
        21,
      ),
      log(`${KEY}invocation`, "sel-3", null, null, { [`${KEY}invocation.attributed`]: false }, 22),
    ],
    db,
  );
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return `f${value.toString(16).padStart(15, "0")}`;
}
