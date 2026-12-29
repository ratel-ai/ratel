import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { deleteModelPrice, saveModelPrice } from "@/lib/ingest/model-pricing/store";
import { and, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { createFreshPGlite, createMigratedPGlite } from "@/lib/platform/db/test-support";
import { traceFilterCondition } from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { repriceCalls, repriceProjectModel, repriceStored, repriceUnpriced } from "./reprice";
import {
  around,
  call,
  clickHouse,
  DAY_MS,
  type Db,
  ELSEWHERE,
  event,
  eventCosts,
  fixed,
  ORG,
  OTHER,
  OTHER_ORG,
  PROJECT,
  type Summary,
  setup,
  span,
  spanCost,
  summaryOf,
  sweep,
} from "./test-support";

/**
 * RC-482: stored rows keep the cost they were ingested with. A price added
 * later (built-in or the project's own) reaches them only through a re-price.
 * The spans and summaries are in ClickHouse (ADR-0025); the events stay in Postgres.
 */

test("re-pricing unpriced rows fills the cost of every model that has a current price", async () => {
  const { client, db } = await setup();
  try {
    // claude-sonnet-5-5: $2 in, $10 out. gpt-4o: $2.50 in, $10 out.
    const sonnet = await span(client, PROJECT, "claude-sonnet-5-5", {
      input: 1_000_000,
      output: 100_000,
    });
    const gpt4o = await span(client, PROJECT, "gpt-4o-2024-08-06", { input: 1_000_000, output: 0 });
    const unknown = await span(client, PROJECT, "my-own-model", { input: 1_000, output: 1_000 });
    const noUsage = await span(client, PROJECT, "gpt-4o", { input: null, output: null });
    const priced = await span(
      client,
      PROJECT,
      "gpt-4o",
      { input: 1_000_000, output: 0 },
      "9.000000",
    );
    const otherProject = await span(client, OTHER, "gpt-4o", { input: 1_000_000, output: 0 });
    const sonnetEvent = await event(client, PROJECT, "claude-sonnet-5-5", 1_000_000, 100_000);

    const result = await repriceUnpriced(db, { projectId: PROJECT });

    assert.equal(await spanCost(client, sonnet), "3.000000");
    assert.equal(await spanCost(client, gpt4o), "2.500000");
    assert.equal(await spanCost(client, unknown), null);
    assert.equal(await spanCost(client, noUsage), null);
    assert.equal(await spanCost(client, priced), "9.000000");
    assert.equal(await spanCost(client, otherProject), null);
    assert.deepEqual(await eventCosts(client, sonnetEvent), ["3.000000", "3.000000"]);
    assert.deepEqual(result, { spans: 2, events: 1 });

    // Every project when none is named.
    await repriceUnpriced(db);
    assert.equal(await spanCost(client, otherProject), "2.500000");
  } finally {
    await client.close();
  }
});

test("re-pricing unpriced rows uses the project's own prices", async () => {
  const { client, db } = await setup();
  try {
    const own = await span(client, PROJECT, "my-own-model", {
      input: 1_000_000,
      output: 1_000_000,
    });
    await saveModelPrice(PROJECT, "my-own-model", { input: 1, output: 2 }, "user_1", db);
    await repriceUnpriced(db, { projectId: PROJECT });
    assert.equal(await spanCost(client, own), "3.000000");
  } finally {
    await client.close();
  }
});

test("re-pricing a saved model restates only the rows its key prices, dated ids and cache writes included", async () => {
  const { client, db } = await setup();
  try {
    const plain = await span(
      client,
      PROJECT,
      "gpt-4o",
      { input: 1_000_000, output: 0 },
      "2.500000",
    );
    const dated = await span(
      client,
      PROJECT,
      "gpt-4o-2024-08-06",
      { input: 2_000_000, output: 0, cached: 1_000_000, written: 500_000 },
      "5.000000",
    );
    // A wrong stored cost on a sibling model shows whether its rows were touched.
    const mini = await span(
      client,
      PROJECT,
      "gpt-4o-mini",
      { input: 1_000_000, output: 0 },
      "9.000000",
    );
    const otherProject = await span(
      client,
      OTHER,
      "gpt-4o",
      { input: 1_000_000, output: 0 },
      "2.500000",
    );
    const datedEvent = await event(client, PROJECT, "gpt-4o-2024-08-06", 1_000_000, 0);

    const version = await saveModelPrice(
      PROJECT,
      "gpt-4o",
      { input: 1, output: 4, cachedInput: 0.5, cacheWrite: 2 },
      "user_1",
      db,
    );
    const result = await repriceProjectModel(PROJECT, "gpt-4o", version, db);

    assert.equal(await spanCost(client, plain), "1.000000");
    // 500k uncached at $1 + 1M cached at $0.50 + 500k written at $2.
    assert.equal(await spanCost(client, dated), "2.000000");
    assert.equal(await spanCost(client, mini), "9.000000");
    assert.equal(await spanCost(client, otherProject), "2.500000");
    assert.deepEqual(await eventCosts(client, datedEvent), ["1.000000", "1.000000"]);
    assert.deepEqual(result, { spans: 2, events: 1, stale: false });

    // A second run finds every row at its price and writes nothing.
    assert.deepEqual(await repriceProjectModel(PROJECT, "gpt-4o", version, db), {
      spans: 0,
      events: 0,
      stale: false,
    });

    // A reset puts the rows back on the built-in price.
    await deleteModelPrice(PROJECT, "gpt-4o", db);
    await repriceProjectModel(PROJECT, "gpt-4o", null, db);
    assert.equal(await spanCost(client, plain), "2.500000");
  } finally {
    await client.close();
  }
});

test("a saved price restates the calls that name the model another way, and its reset restores them", async () => {
  const { client, db } = await setup();
  try {
    const usage = { input: 1_000_000, output: 0 };
    const profile = "eu.anthropic.claude-haiku-4-5-20251001-v1:0";
    const bedrock = await span(client, PROJECT, profile, usage, "1.100000");
    const gateway = await span(client, PROJECT, "anthropic/claude-haiku-4-5", usage, "1.000000");
    const other = await span(client, PROJECT, "eu.anthropic.claude-sonnet-5-5", usage, "2.200000");
    const costs = () => Promise.all([bedrock, gateway, other].map((id) => spanCost(client, id)));

    // The price of the model prices every way to name it.
    let version = await saveModelPrice(
      PROJECT,
      "claude-haiku-4-5",
      { input: 7, output: 0 },
      "u",
      db,
    );
    await repriceProjectModel(PROJECT, "claude-haiku-4-5", version, db);
    assert.deepEqual(await costs(), ["7.000000", "7.000000", "2.200000"]);
    await deleteModelPrice(PROJECT, "claude-haiku-4-5", db);
    await repriceProjectModel(PROJECT, "claude-haiku-4-5", null, db);
    assert.deepEqual(await costs(), ["1.100000", "1.000000", "2.200000"]);

    // The price of a Bedrock name prices that name only.
    version = await saveModelPrice(PROJECT, profile, { input: 9, output: 0 }, "u", db);
    await repriceProjectModel(PROJECT, profile, version, db);
    assert.deepEqual(await costs(), ["9.000000", "1.000000", "2.200000"]);
    await deleteModelPrice(PROJECT, profile, db);
    await repriceProjectModel(PROJECT, profile, null, db);
    assert.deepEqual(await costs(), ["1.100000", "1.000000", "2.200000"]);
  } finally {
    await client.close();
  }
});

test("a saved price restates the calls that name the model by its alias", async () => {
  const { client, db } = await setup();
  try {
    const usage = { input: 1_000_000, output: 0 };
    const alias = await span(client, PROJECT, "opus", usage, "4.000000");
    const aliasEvent = await event(client, PROJECT, "opus", 1_000_000, 0);
    const version = await saveModelPrice(
      PROJECT,
      "claude-opus-5-6",
      { input: 7, output: 0 },
      "u",
      db,
    );
    await repriceProjectModel(PROJECT, "claude-opus-5-6", version, db);
    assert.equal(await spanCost(client, alias), "7.000000");
    assert.deepEqual(await eventCosts(client, aliasEvent), ["7.000000", "7.000000"]);
  } finally {
    await client.close();
  }
});

test("a re-price for an older save stops and leaves the rows to the newest save", async () => {
  const { client, db } = await setup();
  try {
    const row = await span(client, PROJECT, "my-own-model", { input: 1_000_000, output: 0 });
    const older = await saveModelPrice(
      PROJECT,
      "my-own-model",
      { input: 1, output: 1 },
      "user_1",
      db,
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await saveModelPrice(
      PROJECT,
      "my-own-model",
      { input: 2, output: 2 },
      "user_1",
      db,
    );

    assert.deepEqual(await repriceProjectModel(PROJECT, "my-own-model", older, db), {
      spans: 0,
      events: 0,
      stale: true,
    });
    assert.equal(await spanCost(client, row), null);
    assert.deepEqual(await repriceProjectModel(PROJECT, "my-own-model", newer, db), {
      spans: 1,
      events: 0,
      stale: false,
    });
    assert.equal(await spanCost(client, row), "2.000000");
  } finally {
    await client.close();
  }
});

test("a run for gpt-4o never overwrites the rows a dated key saved meanwhile prices", async () => {
  const { client, db } = await setup();
  try {
    const dated = await span(
      client,
      PROJECT,
      "gpt-4o-2024-08-06",
      { input: 1_000_000, output: 0 },
      "2.500000",
    );
    const version = await saveModelPrice(PROJECT, "gpt-4o", { input: 1, output: 1 }, "user_1", db);
    // While the gpt-4o run reads its rows, an admin prices the dated id on its own.
    const result = await repriceProjectModel(PROJECT, "gpt-4o", version, db, {
      beforeWrite: async () => {
        await saveModelPrice(PROJECT, "gpt-4o-2024-08-06", { input: 7, output: 7 }, "user_2", db);
      },
    });
    // The dated rows belong to the newer, more specific key: the gpt-4o run leaves them.
    assert.equal(await spanCost(client, dated), "2.500000");
    assert.deepEqual(result, { spans: 0, events: 0, stale: false });
  } finally {
    await client.close();
  }
});

test("re-pricing stored costs restates rows that have a cost at the current prices, once", async () => {
  const { client, db } = await setup();
  try {
    // gpt-5.5: stored at the old $2.50 in, now $5 in. 100k in.
    const old = await span(client, PROJECT, "gpt-5.5", { input: 100_000, output: 0 }, "0.250000");
    const current = await span(
      client,
      PROJECT,
      "gpt-5.5",
      { input: 100_000, output: 0 },
      "0.500000",
    );
    const unpriced = await span(client, PROJECT, "gpt-5.5", { input: 100_000, output: 0 });
    // The old lookup priced any suffix; the current one prices only a date.
    const variant = await span(
      client,
      PROJECT,
      "gpt-5.5-turbo",
      { input: 100_000, output: 0 },
      "0.250000",
    );
    const oldEvent = await event(client, PROJECT, "gpt-5.5", 100_000, 0, null, "0.250000");
    const own = await span(
      client,
      PROJECT,
      "my-own-model",
      { input: 1_000_000, output: 1_000_000 },
      "9.000000",
    );
    await saveModelPrice(PROJECT, "my-own-model", { input: 1, output: 2 }, "user_1", db);

    const result = await repriceStored(db, { projectId: PROJECT });

    assert.equal(await spanCost(client, old), "0.500000");
    assert.equal(await spanCost(client, current), "0.500000");
    assert.equal(await spanCost(client, unpriced), null);
    assert.equal(await spanCost(client, variant), null);
    assert.equal(await spanCost(client, own), "3.000000");
    assert.deepEqual(await eventCosts(client, oldEvent), ["0.500000", "0.500000"]);
    assert.deepEqual([result.spans, result.events], [3, 1]);

    // A second run finds every row at its price and writes nothing.
    const again = await repriceStored(db, { projectId: PROJECT });
    assert.deepEqual([again.spans, again.events], [0, 0]);
  } finally {
    await client.close();
  }
});

test("a re-price keeps the promotional price of a November call and corrects a December one", async () => {
  const { client, db } = await setup();
  try {
    // gpt-5.6-sol: $4 per 1M input through 2026-11-30, $5 from 2026-12-01. 100k in, all stored at $4.
    const usage = { input: 100_000, output: 0 };
    const [november, december] = [
      new Date("2026-11-30T23:59:59Z"),
      new Date("2026-12-01T00:00:00Z"),
    ];
    const SOL = "gpt-5.6-sol";
    const spanOn = (at: Date, cost: string | null = "0.400000") =>
      span(client, PROJECT, SOL, usage, cost, {}, at);
    const eventOn = (at: Date | null) =>
      event(client, PROJECT, SOL, 100_000, 0, null, "0.400000", at);
    const spans = [await spanOn(november), await spanOn(december)];
    const events = [await eventOn(november), await eventOn(december)];
    // No plausible time of its own: the day it arrived.
    const clockless = [await spanOn(new Date(0)), await eventOn(null)] as const;

    const result = await repriceStored(db, { projectId: PROJECT });
    assert.deepEqual([result.spans, result.events], [2, 2]);
    const spanCosts = () => Promise.all(spans.map((id) => spanCost(client, id)));
    const both = (cost: string) => [cost, cost];
    assert.deepEqual(await spanCosts(), ["0.400000", "0.500000"]);
    assert.deepEqual(await eventCosts(client, events[0]!), both("0.400000"));
    assert.deepEqual(await eventCosts(client, events[1]!), both("0.500000"));
    assert.equal(await spanCost(client, clockless[0]), "0.500000");
    assert.deepEqual(await eventCosts(client, clockless[1]), both("0.500000"));

    // The first cost of an old call has the price of its day too.
    const unpriced = [await spanOn(november, null), await spanOn(december, null)];
    await repriceUnpriced(db, { projectId: PROJECT });
    assert.equal(await spanCost(client, unpriced[0]!), "0.400000");
    assert.equal(await spanCost(client, unpriced[1]!), "0.500000");

    // A project's own price has no date; its reset gives each call the price of its day again.
    const version = await saveModelPrice(PROJECT, SOL, { input: 1, output: 1 }, "user_1", db);
    await repriceProjectModel(PROJECT, SOL, version, db);
    assert.deepEqual(await spanCosts(), ["0.100000", "0.100000"]);
    await deleteModelPrice(PROJECT, SOL, db);
    await repriceProjectModel(PROJECT, SOL, null, db);
    assert.deepEqual(await spanCosts(), ["0.400000", "0.500000"]);
  } finally {
    await client.close();
  }
});

test("a dry run writes nothing and totals the changes by organization and model", async () => {
  const { client, db } = await setup();
  try {
    const a = await span(client, PROJECT, "gpt-5.5", { input: 100_000, output: 0 }, "0.250000");
    await span(client, OTHER, "gpt-5.5", { input: 200_000, output: 0 }, "0.500000");
    await span(client, PROJECT, "gpt-5.5-turbo", { input: 100_000, output: 0 }, "0.250000");
    await span(client, ELSEWHERE, "gpt-5-mini", { input: 1_000_000, output: 0 }, "0.600000");
    await event(client, ELSEWHERE, "gpt-5-mini", 1_000_000, 0, null, "0.600000");

    const result = await repriceStored(db, { dryRun: true });

    assert.equal(await spanCost(client, a), "0.250000");
    assert.deepEqual([result.spans, result.events], [4, 1]);
    assert.deepEqual(result.changes, [
      {
        organizationId: ORG,
        organizationSlug: ORG,
        model: "gpt-5.5",
        table: "spans",
        rows: 2,
        unpricedNow: 0,
        oldUsd: 0.75,
        newUsd: 1.5,
      },
      {
        organizationId: ORG,
        organizationSlug: ORG,
        model: "gpt-5.5-turbo",
        table: "spans",
        rows: 1,
        unpricedNow: 1,
        oldUsd: 0.25,
        newUsd: 0,
      },
      {
        organizationId: OTHER_ORG,
        organizationSlug: OTHER_ORG,
        model: "gpt-5-mini",
        table: "events",
        rows: 1,
        unpricedNow: 0,
        oldUsd: 0.6,
        newUsd: 0.25,
      },
      {
        organizationId: OTHER_ORG,
        organizationSlug: OTHER_ORG,
        model: "gpt-5-mini",
        table: "spans",
        rows: 1,
        unpricedNow: 0,
        oldUsd: 0.6,
        newUsd: 0.25,
      },
    ]);
  } finally {
    await client.close();
  }
});

test("re-pricing stored costs leaves an excluded organization alone", async () => {
  const { client, db } = await setup();
  try {
    const kept = await span(client, PROJECT, "gpt-5.5", { input: 100_000, output: 0 }, "0.250000");
    const repriced = await span(
      client,
      ELSEWHERE,
      "gpt-5.5",
      { input: 100_000, output: 0 },
      "0.250000",
    );

    const result = await repriceStored(db, { excludeOrganizationIds: [ORG] });

    assert.equal(await spanCost(client, kept), "0.250000");
    assert.equal(await spanCost(client, repriced), "0.500000");
    assert.deepEqual([result.spans, result.events], [1, 0]);
  } finally {
    await client.close();
  }
});

test("re-pricing stored costs refuses an excluded organization that does not exist and writes nothing", async () => {
  const { client, db } = await setup();
  try {
    const row = await span(client, PROJECT, "gpt-5.5", { input: 100_000, output: 0 }, "0.250000");
    const missing = "22222222-2222-4222-8222-999999999999";

    await assert.rejects(
      repriceStored(db, { excludeOrganizationIds: [ORG, missing, "not-a-uuid"] }),
      (err: Error) =>
        err.message.includes(missing) &&
        err.message.includes("not-a-uuid") &&
        !err.message.includes(ORG),
    );
    assert.equal(await spanCost(client, row), "0.250000");
  } finally {
    await client.close();
  }
});

test("re-pricing stored costs repairs an event whose metric cost differs, in every mode", async () => {
  const { client, db } = await setup();
  try {
    // The event is at its current price; its metric was left behind.
    const stored = await event(client, PROJECT, "gpt-5.5", 100_000, 0, null, "0.500000");
    await client.query(`update event_metrics set cost_usd = 0.25 where event_id = $1`, [stored]);
    const unpriced = await event(client, PROJECT, "my-own-model", 100_000, 0);
    await client.query(`update event_metrics set cost_usd = 0.25 where event_id = $1`, [unpriced]);

    const result = await repriceStored(db, { projectId: PROJECT });
    assert.deepEqual(await eventCosts(client, stored), ["0.500000", "0.500000"]);
    assert.equal(result.events, 1);

    await repriceUnpriced(db, { projectId: PROJECT });
    assert.deepEqual(await eventCosts(client, unpriced), [null, null]);

    const again = await repriceStored(db, { projectId: PROJECT });
    assert.equal(again.events, 0);
  } finally {
    await client.close();
  }
});

test("re-pricing writes an event and its metric together or not at all", async () => {
  const { client, db } = await setup(createFreshPGlite);
  try {
    const row = await event(client, PROJECT, "gpt-5.5", 100_000, 0, null, "0.250000");
    // The metric write fails after the event write.
    await client.exec(`
      create function fail_metric() returns trigger language plpgsql as $$ begin raise exception 'metric write failed'; end $$;
      create trigger fail_metric before update on event_metrics for each row execute function fail_metric();
    `);

    await assert.rejects(repriceStored(db, { projectId: PROJECT }), (err: Error) =>
      String(err.cause).includes("metric write failed"),
    );
    assert.deepEqual(await eventCosts(client, row), ["0.250000", "0.250000"]);
  } finally {
    await client.close();
  }
});

test("a re-price restates the summaries of the re-priced traces, so the min-cost filter sees the new cost", async () => {
  const { client, db } = await setup();
  try {
    // claude-sonnet-5-5: $2 per 1M input tokens. Both traces are stored unpriced.
    await span(client, PROJECT, "claude-sonnet-5-5", { input: 1_000_000, output: 0 });
    await span(client, OTHER, "claude-sonnet-5-5", { input: 1_000_000, output: 0 });
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
    const otherBefore = await summary(client, OTHER);
    assert.equal(otherBefore.cost, "0.000000");

    await repriceUnpriced(db, { projectId: PROJECT });
    assert.equal((await summary(client, PROJECT)).cost, "2.000000");
    assert.deepEqual(await overOneDollar(db, PROJECT), ["trace"]);
    // The other project's trace was not re-priced, so its summary is untouched.
    assert.deepEqual(await summary(client, OTHER), otherBefore);

    // A price that goes down restates the summary too.
    const version = await saveModelPrice(
      PROJECT,
      "claude-sonnet-5-5",
      { input: 0.5, output: 0 },
      "user_1",
      db,
    );
    await repriceProjectModel(PROJECT, "claude-sonnet-5-5", version, db);
    assert.equal((await summary(client, PROJECT)).cost, "0.500000");
    assert.deepEqual(await overOneDollar(db, PROJECT), []);
  } finally {
    await client.close();
  }
});

async function summary(
  _client: PGlite,
  projectId: string,
): Promise<{ cost: string; updatedAt: string }> {
  const [row] = await chRows<{ cost: string; updatedAt: string }>(
    clickHouse(),
    ch`SELECT toString(cost_usd) AS cost, toString(updated_at) AS updatedAt FROM traces FINAL
      WHERE project_id = ${projectId} AND trace_id = 'trace'`,
  );
  return { ...row!, cost: fixed(row!.cost)! };
}

async function overOneDollar(_db: Db, projectId: string): Promise<string[]> {
  const rows = await chRows<{ trace_id: string }>(
    clickHouse(),
    ch`SELECT trace_id FROM traces FINAL WHERE ${and(
      ch`project_id = ${projectId}`,
      traceFilterCondition(projectId, { minCostUsd: 1 }) ?? undefined,
    )}`,
  );
  return rows.map((row) => row.trace_id);
}

test("a stored call with no book price keeps, or gets, the cost its emitter sent (AOBS-3)", async () => {
  const { client, db } = await setup();
  try {
    const usage = { input: 100_000, output: 0 };
    const stored = await span(client, PROJECT, "my-own-model", usage, "0.420000", {
      "ratel.usage.cost_usd": 0.42,
    });
    // As ingest: a first key that holds no amount gives way to the next one.
    const missing = await span(client, PROJECT, "my-own-model", usage, null, {
      "ratel.usage.cost_usd": "n/a",
      "gen_ai.usage.cost": "0.07",
    });
    // The book wins over the emitter: gpt-5.5 at $5 per 1M input.
    const priced = await span(client, PROJECT, "gpt-5.5", usage, "9.000000", {
      "ratel.usage.cost_usd": 9,
    });
    // opus prices as claude-opus-5-6: $4 per 1M input.
    const alias = await span(client, PROJECT, "opus", usage);

    await repriceStored(db, { projectId: PROJECT });
    assert.equal(await spanCost(client, stored), "0.420000");
    assert.equal(await spanCost(client, priced), "0.500000");

    await repriceUnpriced(db, { projectId: PROJECT });
    assert.equal(await spanCost(client, missing), "0.070000");
    assert.equal(await spanCost(client, alias), "0.400000");
  } finally {
    await client.close();
  }
});

test("a re-price keeps the time of the summary, so no reader takes the trace for a new one", async () => {
  const { client, db } = await setup();
  try {
    await seedSpans([call("t", new Date(Date.now() - 30 * DAY_MS))]);
    await sweep(db);
    const before = await summaryOf("t");
    await repriceUnpriced(db);
    assert.deepEqual(await summaryOf("t"), { ...before, cost: 2.5 });
    const version = await saveModelPrice(PROJECT, "gpt-4o", { input: 1, output: 1 }, "u", db);
    await repriceProjectModel(PROJECT, "gpt-4o", version, db);
    assert.deepEqual(await summaryOf("t"), { ...before, cost: 1 });
    await deleteModelPrice(PROJECT, "gpt-4o", db);
    await repriceStored(db);
    assert.deepEqual(await summaryOf("t"), { ...before, cost: 2.5 });
  } finally {
    await client.close();
  }
});

for (const when of ["before", "after"] as const)
  test(`the summary sweep writes the trace of a page ${when} its transaction: the new time and the new spans stay`, async () => {
    const { client, db } = await setup();
    try {
      const old = new Date(Date.now() - 30 * DAY_MS);
      await seedSpans([call("t", old)]);
      await sweep(db);
      const before = await summaryOf("t");

      let swept: Summary | undefined;
      const late = async () => {
        if (swept) return;
        // On another day than the call, so a page that reads the day of the call only misses it.
        await seedSpans([
          call("t", new Date(old.getTime() + 3 * DAY_MS), {
            inputTokens: 7,
            costUsd: "0.000018",
            receivedAt: new Date(Date.now() - 120_000),
          }),
        ]);
        await sweep(db);
        swept = await summaryOf("t");
      };
      await repriceUnpriced(around(db, when, late));

      assert.ok(swept && swept.updatedAt > before.updatedAt);
      assert.deepEqual(await summaryOf("t"), { ...swept, input: 1_000_007, cost: 2.500018 });
    } finally {
      await client.close();
    }
  });

test("a trace that grew over midnight in one batch, after the run read its days, keeps every span", async () => {
  const { client, db } = await setup();
  try {
    const day = new Date("2026-11-10T12:00:00Z");
    await seedSpans([call("t", day)]);
    await sweep(db);
    const receivedAt = new Date(Date.now() - 120_000);
    const grow = async (transaction: number) => {
      if (transaction > 1) return;
      // One receipt time for the batch: the new span of the known day says nothing of the other one.
      const priced = { inputTokens: 7, costUsd: "0.000018", receivedAt };
      await seedSpans([
        call("t", day, priced),
        call("t", new Date("2026-11-11T01:00:00Z"), priced),
      ]);
      await sweep(db);
    };
    await repriceUnpriced(around(db, "before", grow));
    const { input, cost } = await summaryOf("t");
    assert.deepEqual([input, cost], [1_000_014, 2.500036]);
  } finally {
    await client.close();
  }
});

test("a trace that goes over midnight keeps every span in its summary", async () => {
  const { client, db } = await setup();
  try {
    const night = new Date("2026-11-10T23:59:00Z");
    await seedSpans([
      call("night", night),
      call("night", new Date("2026-11-11T00:01:00Z")),
      call("night", new Date("2026-11-14T09:00:00Z"), {
        model: null,
        spanClass: "tool",
        inputTokens: 5,
      }),
      call("day", new Date("2026-11-11T12:00:00Z")),
    ]);
    await sweep(db);
    const before = await summaryOf("night");
    const { spans } = await repriceUnpriced(db);
    assert.equal(spans, 3);
    assert.deepEqual(await summaryOf("night"), { ...before, input: 2_000_005, cost: 5 });
    assert.equal((await summaryOf("day")).cost, 2.5);
  } finally {
    await client.close();
  }
});

test("a run that stopped between two pages goes on with the rest", async () => {
  const { client, db } = await setup();
  try {
    const day = new Date("2026-11-05T10:00:00Z");
    await seedSpans(Array.from({ length: 2_500 }, (_, n) => call(`t${n}`, day)));
    const stopped = around(db, "before", async (transaction) => {
      if (transaction === 2) throw new Error("stopped");
    });
    await assert.rejects(repriceUnpriced(stopped), /stopped/);
    assert.equal((await repriceUnpriced(db)).spans, 1_500);
    assert.equal((await repriceUnpriced(db)).spans, 0);
    assert.equal((await repriceStored(db)).spans, 0);
  } finally {
    await client.close();
  }
});

for (const table of ["traces", "spans"])
  test(`a run whose write of the ${table} failed leaves nothing that the next run does not repair`, async () => {
    const { client, db } = await setup();
    const alter = (change: string) =>
      clickHouse().command({ query: `ALTER TABLE ${table} ${change}` });
    try {
      await seedSpans([call("t", new Date("2026-11-05T10:00:00Z"))]);
      await sweep(db);
      await alter("ADD CONSTRAINT stop CHECK coalesce(cost_usd, 0) = 0");
      await assert.rejects(repriceUnpriced(db), /stop/);
      await alter("DROP CONSTRAINT stop");
      assert.equal((await repriceUnpriced(db)).spans, 1);
      assert.equal((await summaryOf("t")).cost, 2.5);
    } finally {
      await alter("DROP CONSTRAINT IF EXISTS stop");
      await client.close();
    }
  });

test("a sweep that writes the old cost during the run after a stopped one does not win", async () => {
  const { client, db } = await setup();
  const alter = (change: string) => clickHouse().command({ query: `ALTER TABLE spans ${change}` });
  try {
    const at = new Date("2026-11-05T10:00:00Z");
    await seedSpans([call("t", at)]);
    await sweep(db);
    await alter("ADD CONSTRAINT stop CHECK coalesce(cost_usd, 0) = 0");
    await assert.rejects(repriceUnpriced(db), /stop/);
    await alter("DROP CONSTRAINT stop");
    // The summary is right now and the span is not. The sweep reads the span before it is written.
    const late = async (transaction: number) => {
      if (transaction > 1) return;
      const receivedAt = new Date(Date.now() - 120_000);
      await seedSpans([call("t", at, { inputTokens: 7, costUsd: "0.000018", receivedAt })]);
      await sweep(db);
      assert.equal((await summaryOf("t")).cost, 0.000018);
    };
    await repriceUnpriced(around(db, "after", late));
    assert.equal((await summaryOf("t")).cost, 2.500018);
  } finally {
    await alter("DROP CONSTRAINT IF EXISTS stop");
    await client.close();
  }
});

test("an event reads the cache writes of its span, also when the span is not on its day", async () => {
  const { client, db } = await setup();
  try {
    // claude-sonnet-5-5: $2 per 1M input, $2.50 per 1M cache write.
    const attributes = { "gen_ai.usage.cache_creation.input_tokens": 1_000_000 };
    const at = new Date("2026-11-05T10:00:00Z");
    const ids: string[] = [];
    // The last one was sent again with a start on the next day.
    const starts = [
      at,
      new Date(0),
      new Date("2027-11-05T10:00:00Z"),
      new Date("2026-11-06T00:00:01Z"),
    ];
    for (const [n, startedAt] of starts.entries()) {
      const row = call("trace", startedAt, {
        model: "claude-sonnet-5-5",
        attributes,
        receivedAt: at,
        spanId: `clock${n}`,
      });
      await seedSpans([row]);
      ids.push(
        await event(client, PROJECT, "claude-sonnet-5-5", 1_000_000, 0, row.spanId, null, at),
      );
    }
    await repriceUnpriced(db);
    for (const id of ids) assert.deepEqual(await eventCosts(client, id), ["2.500000", "2.500000"]);
  } finally {
    await client.close();
  }
});

test("a dry run of the calls with no cost counts those that get one, and writes nothing", async () => {
  const { client, db } = await setup();
  try {
    const row = await span(client, PROJECT, "gpt-4o", { input: 1_000_000, output: 0 });
    await span(client, PROJECT, "my-own-model", { input: 1_000_000, output: 0 });
    const stored = await event(client, PROJECT, "gpt-4o", 1_000_000, 0);
    const change = {
      organizationId: ORG,
      organizationSlug: ORG,
      model: "gpt-4o",
      rows: 1,
      unpricedNow: 0,
      oldUsd: 0,
      newUsd: 2.5,
    };
    const expected = {
      spans: 1,
      events: 1,
      changes: [
        { ...change, table: "events" },
        { ...change, table: "spans" },
      ],
    };
    assert.deepEqual(await repriceCalls(db, { calls: "unpriced", dryRun: true }), expected);
    assert.equal(await spanCost(client, row), null);
    assert.deepEqual(await eventCosts(client, stored), [null, null]);
    assert.deepEqual(await repriceCalls(db, { calls: "unpriced" }), expected);
    assert.equal(await spanCost(client, row), "2.500000");
  } finally {
    await client.close();
  }
});

test("with keepUnpriced a call whose model has no price now keeps its cost, and its metric follows it", async () => {
  const { client, db } = await setup();
  try {
    const usage = { input: 100_000, output: 0 };
    const kept = await span(client, PROJECT, "gpt-5.5-turbo", usage, "0.250000");
    const old = await span(client, PROJECT, "gpt-5.5", usage, "0.250000");
    const metric = await event(client, PROJECT, "gpt-5.5-turbo", 100_000, 0, null, "0.250000");
    await client.query("update event_metrics set cost_usd = 0.1 where event_id = $1", [metric]);

    const result = await repriceStored(db, { keepUnpriced: true });
    assert.deepEqual([result.spans, result.events], [1, 1]);
    assert.equal(await spanCost(client, kept), "0.250000");
    assert.equal(await spanCost(client, old), "0.500000");
    assert.deepEqual(await eventCosts(client, metric), ["0.250000", "0.250000"]);

    // The default stays: the call loses its cost.
    await repriceStored(db);
    assert.equal(await spanCost(client, kept), null);
  } finally {
    await client.close();
  }
});
