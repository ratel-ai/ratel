import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createFreshPGlite, createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  type EventsDb,
  type EventWithMetric,
  getDailyAggregates,
  getToolMetrics,
  hasProjectIngestedEvents,
  insertEventsWithMetrics,
} from "./queries";

/**
 * The event reads behind the project overview and the cost tools, against the real
 * migrations in PGlite: event presence, the per-day metric sums and the per-tool maps.
 */
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";

type Db = ReturnType<typeof drizzle<typeof schema>>;

async function setup(open = createMigratedPGlite): Promise<{ client: PGlite; db: Db }> {
  const client = await open();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values
       ('${PROJECT_ID}', '${ORG_ID}', 'P', 'p'),
       ('${OTHER_PROJECT_ID}', '${ORG_ID}', 'O', 'o');`,
  );
  return { client, db: drizzle(client, { schema }) };
}

let sequence = 0;
function uuid(): string {
  sequence += 1;
  return `00000000-0000-8000-8000-${sequence.toString(16).padStart(12, "0")}`;
}

type RunMetric = {
  spend?: Partial<Record<"skills" | "tools" | "history" | "memory" | "user_input", number>>;
  splits?: Partial<
    Record<"history_cached" | "history_uncached" | "tools_used" | "tools_unused", number>
  >;
  toolsByName?: Record<string, { calls: number; tokens: number }>;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** Absent: the call did not report its cache use. */
  cachedTokens?: number;
  latencyMs?: number;
  /** null: the model had no price. */
  costUsd?: number | null;
  /** The OTLP trace the event came from; absent for an SDK event. */
  traceId?: string;
};

/** One stored run: an `events` row and its derived `event_metrics` row at `eventTime`. */
async function storeRun(
  client: PGlite,
  projectId: string,
  eventTime: string,
  metric: RunMetric = {},
): Promise<void> {
  const eventId = uuid();
  const spend = { skills: 0, tools: 0, history: 0, memory: 0, user_input: 0, ...metric.spend };
  const splits = {
    history_cached: 0,
    history_uncached: 0,
    tools_used: 0,
    tools_unused: 0,
    ...metric.splits,
  };
  await client.query(
    `insert into events (id, project_id, received_at, occurred_at, trace_id, cached_tokens)
     values ($1, $2, $3, $3, $4, $5)`,
    [eventId, projectId, eventTime, metric.traceId ?? null, metric.cachedTokens ?? null],
  );
  await client.query(
    `insert into event_metrics
       (event_id, project_id, event_time, tokens_by_category, splits, tools_by_name,
        output_tokens, latency_ms, cost_usd, categorizer_version, input_tokens)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $10)`,
    [
      eventId,
      projectId,
      eventTime,
      JSON.stringify(spend),
      JSON.stringify(splits),
      JSON.stringify(metric.toolsByName ?? {}),
      metric.outputTokens === undefined ? 0 : metric.outputTokens,
      metric.latencyMs ?? 0,
      metric.costUsd === undefined ? 0 : metric.costUsd,
      metric.inputTokens === undefined ? 100 : metric.inputTokens,
    ],
  );
}

test("a project has ingested events once one row is stored, and another project's rows do not count", async () => {
  const { client, db } = await setup();

  assert.equal(await hasProjectIngestedEvents(PROJECT_ID, db), false);

  await client.exec(`
    insert into events (project_id, received_at, occurred_at)
    values ('${OTHER_PROJECT_ID}', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z');
  `);
  assert.equal(await hasProjectIngestedEvents(PROJECT_ID, db), false);

  await client.exec(`
    insert into events (project_id, received_at, occurred_at)
    values ('${PROJECT_ID}', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z');
  `);
  assert.equal(await hasProjectIngestedEvents(PROJECT_ID, db), true);
});

test("daily aggregates sum each source and split per UTC day inside [since, until)", async () => {
  const { client, db } = await setup();
  await storeRun(client, PROJECT_ID, "2026-07-01T10:00:00Z", {
    spend: { skills: 10, tools: 20, history: 30 },
    splits: { history_cached: 5, tools_used: 7 },
    outputTokens: 100,
    latencyMs: 800,
    costUsd: 0.5,
  });
  await storeRun(client, PROJECT_ID, "2026-07-01T23:30:00Z", {
    spend: { skills: 1, memory: 4, user_input: 6 },
    splits: { history_uncached: 2, tools_unused: 3 },
    outputTokens: 50,
    latencyMs: 200,
    costUsd: 0.25,
  });
  await storeRun(client, PROJECT_ID, "2026-07-02T00:00:00Z", { spend: { tools: 9 } });
  // Outside the window and in another project: never summed.
  await storeRun(client, PROJECT_ID, "2026-07-03T00:00:00Z", { spend: { tools: 999 } });
  await storeRun(client, PROJECT_ID, "2026-06-30T23:59:59Z", { spend: { tools: 999 } });
  await storeRun(client, OTHER_PROJECT_ID, "2026-07-01T12:00:00Z", { spend: { tools: 999 } });

  const rows = await getDailyAggregates(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-03T00:00:00Z"),
    db,
  );

  assert.deepEqual(rows, [
    {
      day: "2026-07-01",
      spend: { skills: 11, tools: 20, history: 30, memory: 4, user_input: 6, unattributed: 0 },
      splits: { history_cached: 5, history_uncached: 2, tools_used: 7, tools_unused: 3 },
      historyUncachedReported: 0,
      inputTokens: 200,
      outputTokens: 150,
      latencyMs: 1000,
      costUsd: 0.75,
      runs: 2,
    },
    {
      day: "2026-07-02",
      spend: { skills: 0, tools: 9, history: 0, memory: 0, user_input: 0, unattributed: 0 },
      splits: { history_cached: 0, history_uncached: 0, tools_used: 0, tools_unused: 0 },
      historyUncachedReported: 0,
      inputTokens: 100,
      outputTokens: 0,
      latencyMs: 0,
      costUsd: 0,
      runs: 1,
    },
  ]);
});

test("uncached history counts as reported only on calls that sent their cache use, 0 included", async () => {
  const { client, db } = await setup();
  const at = "2026-07-01T10:00:00Z";
  await storeRun(client, PROJECT_ID, at, { splits: { history_uncached: 700 } });
  await storeRun(client, PROJECT_ID, at, { splits: { history_uncached: 40 }, cachedTokens: 0 });
  await storeRun(client, PROJECT_ID, at, {
    splits: { history_cached: 50, history_uncached: 5 },
    cachedTokens: 50,
  });
  for (const accurate of [false, true]) {
    const [day] = await getDailyAggregates(
      PROJECT_ID,
      new Date("2026-07-01T00:00:00Z"),
      undefined,
      db,
      { accurate },
    );
    assert.equal(day.splits.history_uncached, 745);
    assert.equal(day.historyUncachedReported, 45);
    // The Overview reads it. get_cost_by_day sends its days as they are, so it stays out there.
    assert.equal("inputTokens" in day, !accurate);
  }
});

test("with accurate figures, runs counts distinct traces and modelCalls counts every model call", async () => {
  const { client, db } = await setup();
  // One run (trace) with 3 model calls, a second run with 1, and an SDK event with no trace.
  for (const hour of ["10", "11", "12"]) {
    await storeRun(client, PROJECT_ID, `2026-07-01T${hour}:00:00Z`, { traceId: "trace-a" });
  }
  await storeRun(client, PROJECT_ID, "2026-07-01T13:00:00Z", { traceId: "trace-b" });
  await storeRun(client, PROJECT_ID, "2026-07-01T14:00:00Z");

  const since = new Date("2026-07-01T00:00:00Z");
  const until = new Date("2026-07-02T00:00:00Z");
  const [counted] = await getDailyAggregates(PROJECT_ID, since, until, db, { accurate: true });
  assert.equal(counted?.modelCalls, 5);
  assert.equal(counted?.runs, 3, "trace-a, trace-b and the trace-less SDK event");

  const [legacy] = await getDailyAggregates(PROJECT_ID, since, until, db);
  assert.equal(legacy?.runs, 5, "without accurate figures, runs stays the model-call count");
  assert.equal("modelCalls" in (legacy ?? {}), false);
});

test("with accurate figures, one seeded trace with 3 model calls is 1 run", async () => {
  const { client, db } = await setup();
  for (const hour of ["10", "11", "12"]) {
    await storeRun(client, PROJECT_ID, `2026-07-01T${hour}:00:00Z`, { traceId: "trace-a" });
  }
  const [row] = await getDailyAggregates(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-02T00:00:00Z"),
    db,
    { accurate: true },
  );
  assert.equal(row?.runs, 1);
  assert.equal(row?.modelCalls, 3);
});

test("with accurate figures, unpriced and token-less model calls make the day a lower bound", async () => {
  const { client, db } = await setup();
  await storeRun(client, PROJECT_ID, "2026-07-01T10:00:00Z", { costUsd: 0.5 });
  // Tokens but no price: unpriced.
  await storeRun(client, PROJECT_ID, "2026-07-01T11:00:00Z", { costUsd: null });
  // An aborted call: no tokens, so neither priced nor unpriced.
  await storeRun(client, PROJECT_ID, "2026-07-01T12:00:00Z", {
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  });
  await storeRun(client, PROJECT_ID, "2026-07-02T10:00:00Z", { costUsd: 0.25 });

  const rows = await getDailyAggregates(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-03T00:00:00Z"),
    db,
    { accurate: true },
  );
  assert.deepEqual(
    rows.map((r) => [r.day, r.unpricedCalls, r.tokenlessCalls, r.isLowerBound]),
    [
      ["2026-07-01", 1, 1, true],
      ["2026-07-02", 0, 0, false],
    ],
  );
});

test("without an upper bound the daily aggregates run to the newest event", async () => {
  const { client, db } = await setup();
  await storeRun(client, PROJECT_ID, "2026-07-01T10:00:00Z");
  await storeRun(client, PROJECT_ID, "2026-07-09T10:00:00Z");

  const rows = await getDailyAggregates(
    PROJECT_ID,
    new Date("2026-07-05T00:00:00Z"),
    undefined,
    db,
  );

  assert.deepEqual(
    rows.map((row) => row.day),
    ["2026-07-09"],
  );
});

test("tool metrics return every run's per-tool footprint inside the window", async () => {
  const { client, db } = await setup();
  await storeRun(client, PROJECT_ID, "2026-07-01T10:00:00Z", {
    toolsByName: { "git.push": { calls: 2, tokens: 40 } },
  });
  await storeRun(client, PROJECT_ID, "2026-07-02T10:00:00Z", {
    toolsByName: { "git.push": { calls: 1, tokens: 20 }, "npm.install": { calls: 1, tokens: 8 } },
  });
  await storeRun(client, PROJECT_ID, "2026-07-04T10:00:00Z", {
    toolsByName: { "old.tool": { calls: 1, tokens: 1 } },
  });
  await storeRun(client, OTHER_PROJECT_ID, "2026-07-01T10:00:00Z", {
    toolsByName: { "other.tool": { calls: 1, tokens: 1 } },
  });

  const rows = await getToolMetrics(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-03T00:00:00Z"),
    db,
  );

  assert.deepEqual(
    rows.sort((a, b) => Object.keys(a).length - Object.keys(b).length),
    [
      { "git.push": { calls: 2, tokens: 40 } },
      { "git.push": { calls: 1, tokens: 20 }, "npm.install": { calls: 1, tokens: 8 } },
    ],
  );
});

// Upstream's case from its query hub test: the storage options its migration 0026 sets, which
// migration 0031 sets here. Drizzle's schema cannot express them, so the migrated database is
// the only place to check them.
test("a failed metrics insert rolls back events and allows an idempotent retry", async () => {
  const { client, db } = await setup(createFreshPGlite);
  const writeDb = db as unknown as EventsDb;
  try {
    const eventTime = new Date("2026-07-01T10:00:00Z");
    const row: EventWithMetric = {
      event: {
        projectId: PROJECT_ID,
        dedupeHash: "atomic-ingest-regression",
        occurredAt: eventTime,
      },
      metric: {
        eventTime,
        tokensByCategory: {
          skills: 0,
          tools: 0,
          history: 0,
          memory: 0,
          user_input: 100,
          unattributed: 0,
        },
        splits: {
          history_cached: 0,
          history_uncached: 0,
          tools_used: 0,
          tools_unused: 0,
        },
        outputTokens: 50,
        costUsd: "0.010000",
        categorizerVersion: 1,
      },
    };

    await client.exec(`
      create function fail_metric_insert() returns trigger
      language plpgsql as $$
      begin
        raise exception 'injected metrics insert failure';
      end;
      $$;

      create trigger fail_metric_insert
      before insert on event_metrics
      for each row execute function fail_metric_insert();
    `);

    await assert.rejects(
      insertEventsWithMetrics(PROJECT_ID, [row], writeDb),
      (error: unknown) =>
        error instanceof Error &&
        (error.message.includes("injected metrics insert failure") ||
          (error.cause instanceof Error &&
            error.cause.message.includes("injected metrics insert failure"))),
    );

    const counts = async () => {
      const result = await client.query<{
        events: number;
        metrics: number;
      }>(`
        select
          (select count(*)::int from events) as events,
          (select count(*)::int from event_metrics) as metrics
      `);
      return result.rows[0];
    };

    assert.deepEqual(await counts(), { events: 0, metrics: 0 });

    await client.exec(`
      drop trigger fail_metric_insert on event_metrics;
      drop function fail_metric_insert();
    `);

    assert.equal(
      await writeDb.transaction((tx) => insertEventsWithMetrics(PROJECT_ID, [row], tx)),
      1,
    );
    assert.deepEqual(await counts(), { events: 1, metrics: 1 });

    assert.equal(await insertEventsWithMetrics(PROJECT_ID, [row], writeDb), 0);
    assert.deepEqual(await counts(), { events: 1, metrics: 1 });
  } finally {
    await client.close();
  }
});
