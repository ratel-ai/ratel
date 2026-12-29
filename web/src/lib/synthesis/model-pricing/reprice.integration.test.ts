import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { deleteModelPrice, saveModelPrice } from "@/lib/ingest/model-pricing/store";
import { and, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createFreshPGlite, createMigratedPGlite } from "@/lib/platform/db/test-support";
import { traceFilterCondition } from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { eventCalls, spanCalls } from "./calls";
import { repriceCalls, repriceProjectModel, repriceStored, repriceUnpriced } from "./reprice";

/**
 * RC-482: stored rows keep the cost they were ingested with. A price added
 * later (built-in or the project's own) reaches them only through a re-price.
 * The spans and summaries are in ClickHouse (ADR-0025); the events stay in Postgres.
 */

const ORG = "22222222-2222-4222-8222-222222222221";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
// Owned (ADR-0004): organizations are the edition's, so a change names its organization by id.
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";
const ELSEWHERE = "11111111-1111-4111-8111-111111111113";

type Db = ReturnType<typeof getDb>;

const clickHouse = () => {
  const test = testProcessClickHouse();
  if (!test) throw new Error("ClickHouse is required: set TEST_CLICKHOUSE_URL");
  return test.client;
};

async function setup(open = createMigratedPGlite): Promise<{ client: PGlite; db: Db }> {
  // The runs without a project read every project's spans: each test starts with none.
  for (const table of ["spans", "traces", "model_calls"])
    await clickHouse().command({ query: `TRUNCATE TABLE ${table}` });
  const client = await open();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org'), ('${OTHER_ORG}', 'Other', 'other');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER}', '${ORG}', 'B', 'b'), ('${ELSEWHERE}', '${OTHER_ORG}', 'C', 'c');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

let spanSeq = 0;
async function span(
  _client: PGlite,
  projectId: string,
  model: string | null,
  usage: { input: number | null; output: number | null; cached?: number; written?: number },
  costUsd: string | null = null,
  extraAttributes: Record<string, unknown> = {},
  startedAt = new Date(),
): Promise<string> {
  spanSeq += 1;
  const id = `b0000000-0000-4000-8000-${String(spanSeq).padStart(12, "0")}`;
  const attributes = {
    ...(usage.written ? { "gen_ai.usage.cache_creation.input_tokens": usage.written } : {}),
    ...extraAttributes,
  };
  const now = new Date();
  await seedSpans([
    {
      id,
      projectId,
      traceId: "trace",
      spanId: `span${spanSeq}`,
      name: "chat",
      kind: 1,
      spanClass: "llm_call",
      startedAt,
      endedAt: startedAt,
      durationMs: 1,
      statusCode: 0,
      model,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cachedTokens: usage.cached ?? null,
      costUsd,
      attributes,
      // Received before the summary sweep's least lag, so a sweep sees it.
      receivedAt: new Date(now.getTime() - 120_000),
    },
  ]);
  return id;
}

async function event(
  client: PGlite,
  projectId: string,
  model: string,
  input: number,
  output: number,
  spanId: string | null = null,
  costUsd: string | null = null,
  occurredAt: Date | null = new Date(),
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into events (project_id, occurred_at, model, input_tokens, output_tokens, cost_usd, trace_id, span_id)
     values ($1, $8, $2, $3, $4, $7, $5, $6) returning id`,
    [projectId, model, input, output, spanId ? "trace" : null, spanId, costUsd, occurredAt],
  );
  const id = rows[0]!.id;
  await client.query(
    `insert into event_metrics (event_id, project_id, event_time, tokens_by_category, splits, input_tokens, output_tokens, cost_usd, categorizer_version)
     values ($1, $2, now(), '{}', '{}', $3, $4, $5, 1)`,
    [id, projectId, input, output, costUsd],
  );
  return id;
}

/** The cost of a span in ClickHouse, as Postgres printed `numeric(12,6)`. */
async function spanCost(_client: PGlite, id: string): Promise<string | null> {
  const [row] = await chRows<{ cost: string | null }>(
    clickHouse(),
    ch`SELECT toString(cost_usd) AS cost FROM spans FINAL WHERE id = ${id}`,
  );
  return fixed(row!.cost);
}

const fixed = (value: string | null): string | null =>
  value === null ? null : Number(value).toFixed(6);

async function eventCosts(client: PGlite, id: string): Promise<[string | null, string | null]> {
  const { rows } = await client.query<{ event: string | null; metric: string | null }>(
    `select e.cost_usd::text as event, m.cost_usd::text as metric from events e join event_metrics m on m.event_id = e.id where e.id = $1`,
    [id],
  );
  return [rows[0]!.event, rows[0]!.metric];
}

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

const DAY_MS = 86_400_000;
let rowSeq = 0;
/** A model call (or a tool span, with no model) of `trace`; `gpt-4o` costs $2.50 per 1M input. */
function call(
  traceId: string,
  startedAt: Date,
  over: Partial<Parameters<typeof seedSpans>[0][number]> = {},
): Parameters<typeof seedSpans>[0][number] {
  rowSeq += 1;
  return {
    id: `c0000000-0000-4000-8000-${String(rowSeq).padStart(12, "0")}`,
    projectId: PROJECT,
    traceId,
    spanId: `s${rowSeq}`,
    name: "chat",
    kind: 1,
    spanClass: "llm_call",
    startedAt,
    endedAt: startedAt,
    durationMs: 1,
    statusCode: 0,
    model: "gpt-4o",
    inputTokens: 1_000_000,
    outputTokens: 0,
    costUsd: null,
    attributes: {},
    receivedAt: new Date(startedAt.getTime() + 1_000),
    ...over,
  };
}

type Summary = { cost: number; input: number; updatedAt: string; startedAt: string };
async function summaryOf(traceId: string): Promise<Summary> {
  const [row] = await chRows<Summary>(
    clickHouse(),
    ch`SELECT cost_usd AS cost, input_tokens AS input, toString(updated_at) AS updatedAt,
        toString(started_at) AS startedAt
      FROM traces FINAL WHERE project_id = ${PROJECT} AND trace_id = ${traceId}`,
  );
  assert.ok(row, traceId);
  return row;
}

/** Sweeps the summaries of every stored span, also of the spans received just now. */
const sweep = (db: Db) => refreshTraceSummaries({ visibilityLagMs: 0 }, db);

/** Another process: outside the open ClickHouse writes of the run that is tested. */
const elsewhere = AsyncLocalStorage.snapshot();

/** `db`, with `during` run at each transaction: before it starts, or once it is committed. */
function around(
  db: Db,
  when: "before" | "after",
  during: (transaction: number) => Promise<void>,
): Db {
  let transaction = 0;
  return new Proxy(db, {
    get(target, name) {
      if (name !== "transaction") return Reflect.get(target, name);
      return async (work: Parameters<Db["transaction"]>[0]) => {
        transaction += 1;
        if (when === "before") await elsewhere(during, transaction);
        const result = await target.transaction(work);
        if (when === "after") await elsewhere(during, transaction);
        return result;
      };
    },
  });
}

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

test("each call is read once, whatever the size of a batch and the year of its clock", async () => {
  const { client, db } = await setup();
  try {
    const days = ["1969-05-01", "2026-11-01", "2026-11-02", "2026-11-03", "2200-01-01"];
    const calls = Array.from({ length: 40 }, (_, n) =>
      call(`t${(n * 7) % 13}`, new Date(`${days[n % 9] ?? days[2]}T10:00:00Z`)),
    );
    await seedSpans(calls);
    for (const { traceId, spanId, startedAt } of calls)
      await client.query(
        `insert into events (project_id, occurred_at, model, input_tokens, trace_id, span_id) values ($1, $2, 'gpt-4o', 1, $3, $4)`,
        [PROJECT, startedAt, traceId === "t0" ? null : traceId, spanId],
      );
    const every = calls.map((row) => row.spanId).sort();
    for (const size of [...Array.from({ length: 36 }, (_, n) => n + 1), 1_000]) {
      const spans: string[] = [];
      for await (const batch of spanCalls(clickHouse(), PROJECT, ch`cost_usd IS NULL`, size))
        spans.push(...batch.map((row) => row.spanId));
      assert.deepEqual(spans.sort(), every, `spans, ${size} at once`);
      const found: (string | null | undefined)[] = [];
      for await (const batch of eventCalls(clickHouse(), db, PROJECT, undefined, size))
        found.push(...batch.map((row) => row.spanId));
      assert.deepEqual(found.sort(), every, `events, ${size} at once`);
    }
    assert.equal((await repriceUnpriced(db)).spans, calls.length);
    const [stored] = await chRows<{ input: number }>(
      clickHouse(),
      ch`SELECT sum(input_tokens) AS input FROM traces FINAL WHERE project_id = ${PROJECT}`,
    );
    assert.equal(stored?.input, calls.length * 1_000_000);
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

test("a run reads whole projects a fixed number of times; every other read of the spans has its days", async () => {
  const { client, db } = await setup();
  try {
    const PAGES = 3;
    const calls = Array.from({ length: PAGES * 1_000 }, (_, n) =>
      call(`t${n}`, new Date(Date.UTC(2026, 10, 1 + (n % 2))), {
        spanId: `r${n}`,
        inputTokens: 1_000,
      }),
    );
    await seedSpans(calls);
    for (const { spanId } of calls.slice(0, 3))
      await event(
        client,
        PROJECT,
        "gpt-4o",
        1_000,
        0,
        spanId,
        null,
        new Date(Date.UTC(2026, 10, 1)),
      );
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.deepEqual(await repriceUnpriced(db, { projectId: PROJECT }), {
      spans: calls.length,
      events: 3,
    });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const reads = await chRows<{ query: string }>(
      clickHouse(),
      ch`SELECT query FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND event_time_microseconds >= ${start!.at}`,
    );
    assert.ok(reads.length > PAGES);
    for (const { query } of reads) assert.match(query, /project_id = /);
    // The days that hold a call, the traces over more than one day, and the broken clocks.
    const whole = reads.filter(({ query }) => !query.includes("started_at >= "));
    assert.equal(whole.length, 3);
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

test("the traces of a page share its reads: one long trace is one page, and traces over many days one read", async () => {
  const { client, db } = await setup();
  try {
    const day = (n: number) => new Date(Date.UTC(2026, 9, n));
    await seedSpans([
      ...Array.from({ length: 1_500 }, () => call("long", day(1), { inputTokens: 1_000 })),
      ...Array.from({ length: 20 }, (_, n) => [
        call(`w${n}`, day(1)),
        call(`w${n}`, day(2 + n), { model: null }),
      ]).flat(),
    ]);
    let pages = 0;
    const counted = around(db, "after", async () => {
      pages += 1;
    });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.equal((await repriceUnpriced(counted)).spans, 1_520);
    assert.equal(pages, 2);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [stage] = await chRows<{ reads: number }>(
      clickHouse(),
      ch`SELECT count() AS reads FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%EXCEPT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    assert.equal(stage?.reads, 2);
    assert.equal((await summaryOf("w7")).input, 2_000_000);
  } finally {
    await client.close();
  }
});

test("a page holds little content at once, also when large traces follow small ones", async () => {
  const { client, db } = await setup();
  try {
    const at = new Date("2026-11-05T10:00:00Z");
    const small = Array.from({ length: 100 }, (_, n) => call(`a${n}`, at));
    const LARGE = 1024 * 1024;
    const large = Array.from({ length: 80 }, (_, n) =>
      call(`b${n}`, at, { attributes: { note: "x".repeat(LARGE) } }),
    );
    await seedSpans(small);
    for (let n = 0; n < large.length; n += 20) await seedSpans(large.slice(n, n + 20));
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.equal((await repriceUnpriced(db)).spans, 180);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [read] = await chRows<{ bytes: number }>(
      clickHouse(),
      ch`SELECT max(result_bytes) AS bytes FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%EXCEPT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    // 32 MB of content, and what ClickHouse adds to it. All of it is 80 MB.
    assert.ok(read!.bytes > LARGE && read!.bytes < 48 * LARGE, `${read!.bytes} bytes at once`);
  } finally {
    await client.close();
  }
});

test("the batches of one large day read it about once, not from each batch to its end", async () => {
  const { client } = await setup();
  try {
    const CALLS = 200_000;
    // In four parts, as ingest leaves them.
    for (let part = 0; part < 4; part += 1)
      await clickHouse().command({
        query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, kind, span_class, started_at,
            ended_at, duration_ms, status_code, model, input_tokens, attributes, attributes_json,
            attrs_truncated, properties, received_at, version)
          SELECT '${PROJECT}', lower(hex(sipHash128(number))), 's', toString(number), 'chat', 1, 'llm_call',
            toDateTime64('2026-11-05 10:00:00', 6, 'UTC') AS at, at, 1, 0, 'gpt-4o', 1, map(), '{}',
            false, map(), at, 1
          FROM numbers(${(part * CALLS) / 4}, ${CALLS / 4})`,
      });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    let calls = 0;
    for await (const batch of spanCalls(clickHouse(), PROJECT, ch`cost_usd IS NULL`))
      calls += batch.length;
    assert.equal(calls, CALLS);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [batches] = await chRows<{ rows: number }>(
      clickHouse(),
      ch`SELECT sum(read_rows) AS rows FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%LIMIT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    // Each batch of 20,000 also reads a few index granules of 8,192 rows in each part.
    assert.ok(batches!.rows < 6 * CALLS, `${batches!.rows} rows read of ${CALLS}`);
  } finally {
    await client.close();
  }
});

test("an event reads the cache writes of its span, also when the clock of the span is broken", async () => {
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
