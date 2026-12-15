import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
} from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { deleteModelPrice, listSeenModels, loadPriceOverrides, saveModelPrice } from "./store";

/** RC-482: a project's own model prices, and the models its traces used. */

const ORG = "22222222-2222-4222-8222-222222222221";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111112";

type Db = ReturnType<typeof getDb>;

async function setup(): Promise<{ client: PGlite; db: Db }> {
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER}', '${ORG}', 'B', 'b');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

test("a saved price is the project's override, and a reset removes it", async () => {
  const { client, db } = await setup();
  try {
    assert.deepEqual(await loadPriceOverrides(PROJECT, db), {});
    await saveModelPrice(PROJECT, "gpt-4o", { input: 2, output: 8, cachedInput: 1 }, "user_1", db);
    await saveModelPrice(OTHER, "gpt-4o", { input: 9, output: 9 }, "user_1", db);
    assert.deepEqual(await loadPriceOverrides(PROJECT, db), {
      "gpt-4o": { input: 2, output: 8, cachedInput: 1 },
    });

    // Saving again changes the same row.
    await saveModelPrice(PROJECT, "gpt-4o", { input: 3, output: 9, cacheWrite: 4 }, "user_1", db);
    assert.deepEqual(await loadPriceOverrides(PROJECT, db), {
      "gpt-4o": { input: 3, output: 9, cacheWrite: 4 },
    });

    assert.equal(await deleteModelPrice(PROJECT, "gpt-4o", db), true);
    assert.equal(await deleteModelPrice(PROJECT, "gpt-4o", db), false);
    assert.deepEqual(await loadPriceOverrides(PROJECT, db), {});
    assert.deepEqual(await loadPriceOverrides(OTHER, db), { "gpt-4o": { input: 9, output: 9 } });
  } finally {
    await client.close();
  }
});

test("seen models are the project's recent model calls, with how many have no cost", async () => {
  const { client, db } = await setup();
  try {
    const now = new Date();
    const old = new Date(now.getTime() - 60 * 86_400_000);
    const span = (
      n: number,
      projectId: string,
      startedAt: Date,
      model: string | null,
      more: { spanClass?: string; costUsd?: string | null } = {},
    ) => ({
      id: `a0000000-0000-4000-8000-00000000000${n}`,
      projectId,
      traceId: projectId === PROJECT ? "t1" : "t2",
      spanId: `s${n}`,
      name: model ? "chat" : "tool",
      kind: 1,
      spanClass: more.spanClass ?? "llm_call",
      startedAt,
      endedAt: startedAt,
      durationMs: 1,
      statusCode: 0,
      model,
      inputTokens: model ? 10 : null,
      outputTokens: model ? 5 : null,
      costUsd: more.costUsd ?? null,
      attributes: {},
    });
    await seedSpans([
      span(1, PROJECT, now, "gpt-4o"),
      span(2, PROJECT, now, "gpt-4o"),
      span(3, PROJECT, now, "claude-sonnet-5-5", { costUsd: "0.1" }),
      span(4, PROJECT, now, null, { spanClass: "tool" }),
      span(5, PROJECT, old, "old-model"),
      span(6, OTHER, now, "other-project-model"),
    ]);
    await client.query(
      `insert into events (project_id, occurred_at, model, input_tokens, output_tokens, cost_usd)
       values ($1, $2, 'mistral-small-2603', 10, 5, null)`,
      [PROJECT, now.toISOString()],
    );

    const seen = await listSeenModels(PROJECT, db, { now });
    assert.deepEqual(seen, [
      { model: "gpt-4o", calls: 2, unpricedCalls: 2 },
      { model: "claude-sonnet-5-5", calls: 1, unpricedCalls: 0 },
      { model: "mistral-small-2603", calls: 1, unpricedCalls: 1 },
    ]);
  } finally {
    await client.close();
  }
});

test("seen models read the ClickHouse copy of the spans, one call per live span", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const { client, db } = await setup();
  const ch = await createTestClickHouse();
  const restore = await setClickHouseForWrites(ch.settings);
  try {
    const now = new Date();
    await ch.client.insert({
      table: "spans",
      format: "JSONEachRow",
      values: [
        // A re-price wrote s1 again with a cost: the newer version counts, so s1 is priced.
        chSpan("s1", now, {}),
        chSpan("s1", now, { cost_usd: 0.1, version: 2 }),
        chSpan("s2", now, {}),
        // s3 moved to another day: its old row is deleted, its new row is live.
        chSpan("s3", now, { model: "claude-sonnet-5-5", cost_usd: 0.1, daysAgo: 3 }),
        chSpan("s3", now, {
          model: "claude-sonnet-5-5",
          cost_usd: 0.1,
          daysAgo: 3,
          version: 2,
          is_deleted: 1,
        }),
        chSpan("s3", now, { model: "claude-sonnet-5-5", cost_usd: 0.1, daysAgo: 2, version: 2 }),
        // A deleted span, an old span, a span with no model and another project's span.
        chSpan("s4", now, { model: "deleted-model" }),
        chSpan("s4", now, { model: "deleted-model", version: 2, is_deleted: 1 }),
        chSpan("s5", now, { model: "old-model", daysAgo: 60 }),
        chSpan("s6", now, { model: null, span_class: "tool" }),
        chSpan("s7", now, { model: "other-project-model", project_id: OTHER }),
      ],
    });
    // An OTLP call is in events too: its model keeps the span counts.
    await client.query(
      `insert into events (project_id, occurred_at, model, input_tokens, output_tokens, cost_usd)
         values ($1, $2, 'gpt-4o', 10, 5, null), ($1, $2, 'mistral-small-2603', 10, 5, null)`,
      [PROJECT, now.toISOString()],
    );

    assert.deepEqual(await listSeenModels(PROJECT, db, { now }), [
      { model: "gpt-4o", calls: 2, unpricedCalls: 1 },
      { model: "claude-sonnet-5-5", calls: 1, unpricedCalls: 0 },
      { model: "mistral-small-2603", calls: 1, unpricedCalls: 1 },
    ]);
  } finally {
    await restore();
    await ch.drop();
    await client.close();
  }
});

/** A ClickHouse `spans` row of a model call; columns left out take their defaults. */
function chSpan(
  spanId: string,
  now: Date,
  { daysAgo = 0, ...fields }: { daysAgo?: number } & Record<string, unknown>,
): Record<string, unknown> {
  const at = new Date(now.getTime() - daysAgo * 86_400_000)
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
  const model = fields.model === undefined ? "gpt-4o" : fields.model;
  return {
    project_id: PROJECT,
    trace_id: "t1",
    span_id: spanId,
    id: spanId,
    name: "chat",
    span_class: "llm_call",
    started_at: at,
    ended_at: at,
    received_at: at,
    model,
    input_tokens: model === null ? null : 10,
    output_tokens: model === null ? null : 5,
    cost_usd: null,
    version: 1,
    ...fields,
  };
}
