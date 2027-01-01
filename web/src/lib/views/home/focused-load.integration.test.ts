import assert from "node:assert/strict";
import { test } from "node:test";
import { focusedStats } from "@/components/console/home/overview-stats";
import { insertEventsWithMetrics, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { costFor } from "@/lib/ingest/pricing";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defaultOverviewDeps, overviewOperations } from "@/lib/mcp/operations/overview";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { loadHealthPageModel } from "@/lib/views/health/page-model";
import {
  healthCard,
  loadFocusedOverview,
  withoutLowConfidence,
} from "@/lib/views/home/focused-load";
import { firstTryTile } from "@/lib/views/home/load";
import { readHealth } from "@/lib/views/home/overview-reads";
import { WIDGET_CATALOG } from "@/lib/views/overview-layout/domain/layout";

/** The Overview's numbers and rows, over one seeded project. */

const NOW = new Date("2026-09-02T12:00:00Z");
const ORGANIZATION = { id: ORGANIZATION_ID, name: "Acme", slug: "acme" };
const PROJECT = { id: PROJECT_ID, name: "Agent", slug: "agent", isDemo: false };
const hex = (value: number, width: number) => value.toString(16).padStart(width, "0");

/** 40 runs over five days, and 25 in the window before; each tenth failed. */
function spans(): NewOtelSpan[] {
  return Array.from({ length: 65 }, (_, index) => {
    const daysAgo = index < 40 ? index % 5 : 8 + (index % 4);
    const startedAt = new Date(NOW.getTime() - daysAgo * 86_400_000 - (index + 1) * 60_000);
    return {
      id: `00000000-0000-4000-8000-${hex(index + 1, 12)}`,
      projectId: PROJECT_ID,
      receivedAt: startedAt,
      traceId: hex(index + 1, 32),
      spanId: hex(index + 1, 16),
      name: "invoke_agent main",
      kind: 1,
      spanClass: "other",
      experimentAttrs: {},
      attributes: {},
      attrsTruncated: false,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 500 + index * 10),
      durationMs: 500 + index * 10,
      statusCode: index % 5 === 0 ? 2 : 1,
      costUsd: "0.010000",
    } as NewOtelSpan;
  });
}

async function seeded(): Promise<Db> {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    ...times(130, () =>
      fresh()
        .search(["create_task", "search_tasks"], { query: "find my open tasks" })
        .invoke("search_tasks"),
    ),
    ...times(25, () =>
      fresh()
        .search(["find_task"])
        .invoke("find_task")
        .search(["assign_task"])
        .invoke("assign_task"),
    ),
    ...times(6, () =>
      fresh()
        .search(["bulk_update"])
        .invoke("bulk_update")
        .error("bulk_update")
        .invoke("bulk_update")
        .error("bulk_update"),
    ),
  ]);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  await insertOtelSpans(PROJECT_ID, spans(), db as never);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db as never);
  return db;
}

test("the four values and the attention rows, for both windows", async () => {
  const db = await seeded();
  for (const [window, runs] of [
    [7, "40"],
    [30, "65"],
  ] as const) {
    const input = {
      content: "allowed" as const,
      project: PROJECT,
      organization: ORGANIZATION,
      window,
      now: NOW,
      db,
    };
    const { metrics, attention } = await loadFocusedOverview(input);
    assert.ok(metrics && metrics !== "failed" && attention);
    const stats = focusedStats(metrics);
    assert.deepEqual(
      stats.map(({ label }) => label),
      ["Runs", "Failed runs", "Median duration", "Spend"],
    );
    assert.equal(stats[0]!.value, runs);
    assert.equal(stats[1]!.value, "20%");
    assert.equal(stats[3]!.value, window === 7 ? "$0.40" : "$0.65");
    assert.equal(attention.items[0]!.key, "errors");
    assert.ok(attention.items.some(({ key }) => key.startsWith("issue:")));
    assert.equal(attention.healthLock, null);
    assert.equal(attention.partial, false);
  }
});

/** 24 turns: below the old threshold, at or above the low-confidence floor. `runs`: traces too, else SDK events only. */
async function small(runs: boolean): Promise<Db> {
  const { client, db } = await setupDb();
  await seedLedger(client, db, [
    ...times(18, () =>
      fresh()
        .search(["create_task", "search_tasks"], { query: "find my open tasks" })
        .invoke("search_tasks"),
    ),
    ...times(6, () =>
      fresh()
        .search(["bulk_update"])
        .invoke("bulk_update")
        .error("bulk_update")
        .invoke("bulk_update")
        .error("bulk_update"),
    ),
  ]);
  await computeProjectTraceSignals(PROJECT_ID, { trigger: "manual" }, jobDeps(db, NOW));
  if (runs) {
    await insertOtelSpans(PROJECT_ID, spans(), db as never);
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db as never);
  }
  return db;
}

test("a small project: Agent health and its Needs attention rows open at the low-confidence floor", async () => {
  for (const runs of [true, false]) {
    const db = await small(runs);
    for (const window of [7, 30] as const) {
      const input = {
        content: "allowed" as const,
        project: PROJECT,
        organization: ORGANIZATION,
        window,
        now: NOW,
        db,
      };
      const page = await loadFocusedOverview(input);
      assert.ok(page.metrics && page.metrics !== "failed");
      assert.ok(page.attention?.items.some(({ key }) => key.startsWith("issue:")));
      assert.equal(page.attention?.healthLock, null);
      assert.equal(page.health?.card.kind, "score");
    }
  }
});

test("a small project: the gauge is Agent health's reading, and the numbers' reading is the one without the floor", async () => {
  const db = await small(true);
  for (const windowDays of [7, 30] as const) {
    const scope = {
      content: "allowed" as const,
      projectId: PROJECT_ID,
      organization: ORGANIZATION,
      current: { since: NOW, until: NOW },
      before: { since: NOW, until: NOW },
      now: NOW,
      db,
    };
    const limits = getAgentHealthLimits(ORGANIZATION);
    const early = await readHealth(scope, windowDays, limits);
    const usual = await loadHealthPageModel({ projectId: PROJECT_ID, windowDays }, "test", {
      db,
      now: () => NOW,
      getLimits: async () => ({ ...limits, agentHealthEvidenceTurns: 0 }),
    });
    assert.ok(early.lowConfidence && !usual.lowConfidence);
    const derived = withoutLowConfidence(early);
    for (const key of ["signals", "lockedCount", "turns", "floor", "score"] as const)
      assert.deepEqual(derived[key], usual[key], key);
    assert.equal(firstTryTile(derived), firstTryTile(usual));

    const page = await loadFocusedOverview({
      content: "allowed",
      project: PROJECT,
      organization: ORGANIZATION,
      window: windowDays,
      now: NOW,
      db,
    });
    assert.deepEqual(page.health?.card, healthCard(early));
  }
});

test("get_overview has the attention rows of the web loader for a small project", async () => {
  const db = await small(true);
  for (const [range, window] of [
    ["7d", 7],
    ["30d", 30],
  ] as const) {
    const page = await loadFocusedOverview({
      content: "allowed",
      project: PROJECT,
      organization: ORGANIZATION,
      window,
      now: NOW,
      db,
    });
    const [getOverview] = overviewOperations({
      ...defaultOverviewDeps,
      getProject: (async () => PROJECT) as never,
      getOrganization: async () => ORGANIZATION,
      offeredWidgets: async () => WIDGET_CATALOG,
      loadOverview: (input) => loadFocusedOverview({ ...input, db }),
      now: () => NOW,
    });
    const { data } = await getOverview.execute(
      {
        auth: { kind: "api-key" } as McpAuthContext,
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        logger: undefined as never,
      },
      { range },
    );
    const { attention } = data as {
      attention: { rows: { key: string; title: string; figure: string }[]; moreIssues: number };
    };
    assert.equal(attention.moreIssues, page.attention?.moreIssues);
    assert.deepEqual(
      attention.rows.map(({ key, title, figure }) => [key, title, figure]),
      page.attention?.items.map(({ key, title, figure }) => [
        key,
        title,
        `${figure.value} ${figure.caption}`,
      ]),
    );
  }
});

/** One model call as ingest stores it: its span, and its `model_calls` row with the cache writes. */
async function storeCall(
  db: Db,
  call: {
    id: number;
    trace: number;
    parent?: number;
    minutesAgo: number;
    model: string;
    input: number;
    output: number;
    cached?: number;
    written?: number;
  },
) {
  const startedAt = new Date(NOW.getTime() - call.minutesAgo * 60_000);
  const usage = {
    input_tokens: call.input,
    output_tokens: call.output,
    cached_tokens: call.cached ?? null,
    cache_write_tokens: call.written ?? null,
  };
  const cost = costFor(call.model, usage, undefined, startedAt)?.toFixed(6) ?? null;
  const ids = { traceId: hex(call.trace, 32), spanId: hex(call.id, 16) };
  const tokens = {
    model: call.model,
    inputTokens: call.input,
    outputTokens: call.output,
    costUsd: cost,
  };
  await insertOtelSpans(
    PROJECT_ID,
    [
      {
        ...ids,
        ...tokens,
        id: `00000000-0000-4000-9000-${hex(call.id, 12)}`,
        projectId: PROJECT_ID,
        receivedAt: startedAt,
        parentSpanId: call.parent === undefined ? null : hex(call.parent, 16),
        name: "chat",
        kind: 3,
        spanClass: "llm_call",
        cachedTokens: call.cached ?? null,
        attributes: {},
        startedAt,
        endedAt: new Date(startedAt.getTime() + 1_000),
        durationMs: 1_000,
        statusCode: 1,
      },
    ],
    db as never,
  );
  await insertEventsWithMetrics(
    PROJECT_ID,
    [
      {
        event: {
          ...ids,
          ...tokens,
          projectId: PROJECT_ID,
          dedupeHash: `call-${call.id}`,
          occurredAt: startedAt,
          cachedTokens: call.cached ?? null,
          cacheWriteTokens: call.written ?? null,
        },
        metric: {
          inputTokens: call.input,
          outputTokens: call.output,
          costUsd: cost,
          eventTime: startedAt,
          tokensByCategory: {} as never,
          splits: {} as never,
          categorizerVersion: 1,
        },
      },
    ],
    db as never,
  );
}

test("get_overview splits the spend of the same runs, and counts the calls with no price", async () => {
  const { db } = await setupDb();
  const read = async (range: "7d" | "30d") => {
    const [getOverview] = overviewOperations({
      ...defaultOverviewDeps,
      getProject: (async () => PROJECT) as never,
      getOrganization: async () => ORGANIZATION,
      offeredWidgets: async () => WIDGET_CATALOG,
      loadOverview: (input) => loadFocusedOverview({ ...input, db }),
      now: () => NOW,
    });
    const { data, hint } = await getOverview.execute(
      {
        auth: { kind: "api-key" } as McpAuthContext,
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        logger: undefined as never,
      },
      { widget: "metrics", range },
    );
    assert.match(hint ?? "", /leaves out 1 model calls with no price/);
    return (data as { metrics: Record<string, unknown> }).metrics as {
      spendUsd: number;
      unpricedCalls: number;
      costSplit: Record<string, number | null>;
    };
  };
  const near = (actual: number | null | undefined, expected: number, what: string) =>
    assert.ok(Math.abs((actual ?? Number.NaN) - expected) < 1e-6, `${what}: ${actual}`);
  const total = (split: Record<string, number | null>) =>
    Object.values(split).reduce<number>((sum, part) => sum + (part ?? 0), 0);

  const day = 24 * 60;
  // On NOW: input 2, output 10, cache read 0.2, cache write 2.5 ($/Mtok). Its cache read got cheaper
  // later, so the split must use the prices of the day of the call.
  const sonnet = "claude-sonnet-5-5";
  // Only a model with no price: no spend to split, and no cache reported.
  await storeCall(db, {
    id: 900,
    trace: 900,
    minutesAgo: 60,
    model: "mystery-9",
    input: 10,
    output: 1,
  });
  const unpriced = await read("7d");
  assert.equal(unpriced.spendUsd, 0);
  assert.equal(unpriced.unpricedCalls, 1);
  assert.equal(unpriced.costSplit.cacheReadCost, null, "not reported, not 0");
  assert.equal(unpriced.costSplit.cacheWriteCost, null, "not reported, not 0");

  await storeCall(db, {
    id: 901,
    trace: 901,
    minutesAgo: 50,
    model: sonnet,
    input: 1_000_000,
    output: 100_000,
    cached: 600_000,
    written: 300_000,
  });
  await storeCall(db, {
    id: 902,
    trace: 902,
    minutesAgo: 40,
    model: sonnet,
    input: 500_000,
    output: 0,
  });
  // A run from before the 7 days with a call inside them: the Spend stat leaves the run out.
  await storeCall(db, {
    id: 903,
    trace: 903,
    minutesAgo: 7 * day + 5,
    model: sonnet,
    input: 1_000_000,
    output: 0,
  });
  await storeCall(db, {
    id: 904,
    trace: 903,
    parent: 903,
    minutesAgo: 7 * day - 5,
    model: sonnet,
    input: 1_000_000,
    output: 0,
  });

  const week = await read("7d");
  assert.equal(week.unpricedCalls, 1);
  near(week.costSplit.cacheReadCost, 0.12, "cache reads");
  near(week.costSplit.cacheWriteCost, 0.75, "cache writes");
  near(week.costSplit.uncachedInputCost, 1.2, "uncached input");
  near(week.costSplit.outputCost, 1, "output");
  near(total(week.costSplit), week.spendUsd, "the parts add up to the spend");
  const month = await read("30d");
  near(month.spendUsd, week.spendUsd + 4, "30 days hold the older run");
  near(total(month.costSplit), month.spendUsd, "the parts add up to the spend");
});
