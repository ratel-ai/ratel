import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { getDailyCostSplit } from "./cost-split";
import { costFor } from "./pricing";

/**
 * The daily cost split (RP-1795) against the real migrations in PGlite: the
 * stored `cache_write_tokens` column, one day per UTC day, parts that add up to
 * the day's stored cost, and cache figures that read null when no call reported them.
 */
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const MODEL = "claude-sonnet-5"; // input 2, output 10, cachedInput 0.2, cacheWrite 2.5 ($/Mtok)

type Call = {
  at: string;
  input: number;
  output: number;
  cached?: number | null;
  written?: number | null;
  model?: string;
  cost?: number | null;
};

async function setup(calls: Call[]) {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values ('${PROJECT_ID}', '${ORG_ID}', 'P', 'p');`,
  );
  for (const call of calls) {
    const model = call.model ?? MODEL;
    const cost =
      call.cost !== undefined
        ? call.cost
        : costFor(model, {
            input_tokens: call.input,
            output_tokens: call.output,
            cached_tokens: call.cached,
            cache_write_tokens: call.written,
          });
    await client.query(
      `insert into events (project_id, received_at, occurred_at, model, input_tokens, output_tokens,
         cached_tokens, cache_write_tokens, cost_usd)
       values ($1, $2, $2, $3, $4, $5, $6, $7, $8)`,
      [
        PROJECT_ID,
        call.at,
        model,
        call.input,
        call.output,
        call.cached ?? null,
        call.written ?? null,
        cost,
      ],
    );
  }
  return drizzle(client, { schema });
}

test("a day splits at the prices of that day", async () => {
  // gpt-5.6-sol, 1:1 tokens: $4/$20 in November, $5/$30 in December.
  const call = { model: "gpt-5.6-sol", input: 100_000, output: 100_000 };
  const db = await setup([
    { ...call, at: "2026-11-30T23:00:00Z", cost: 2.4 },
    { ...call, at: "2026-12-01T01:00:00Z", cost: 3.5 },
  ]);
  const days = await getDailyCostSplit(PROJECT_ID, new Date("2026-11-01"), undefined, db as never);
  const parts = (day: string) => {
    const split = days.get(day);
    return [split?.uncachedInputCost.toFixed(6), split?.outputCost.toFixed(6)];
  };
  assert.deepEqual(parts("2026-11-30"), ["0.400000", "2.000000"]);
  assert.deepEqual(parts("2026-12-01"), ["0.500000", "3.000000"]);
});

test("each day's parts add up to its cost; cache reads null on a day no call reported them", async () => {
  const db = await setup([
    // Day 1: one cached call and one that reported no cache fields.
    {
      at: "2026-07-01T10:00:00Z",
      input: 1_000_000,
      output: 100_000,
      cached: 600_000,
      written: 100_000,
    },
    { at: "2026-07-01T11:00:00Z", input: 500_000, output: 0 },
    // Day 2: no call reported cache fields.
    { at: "2026-07-02T10:00:00Z", input: 1_000_000, output: 100_000 },
    // Unpriced: not in the split (get_cost_by_day counts it in unpricedCalls).
    { at: "2026-07-02T11:00:00Z", input: 1_000, output: 1, model: "mystery-model-9", cost: null },
  ]);

  const split = await getDailyCostSplit(
    PROJECT_ID,
    new Date("2026-07-01T00:00:00Z"),
    new Date("2026-07-03T00:00:00Z"),
    db,
  );

  const day1 = split.get("2026-07-01");
  assert.ok(day1);
  assert.ok(Math.abs((day1.cacheReadCost ?? 0) - 0.12) < 1e-9);
  assert.ok(Math.abs((day1.cacheWriteCost ?? 0) - 0.25) < 1e-9);
  assert.ok(Math.abs(day1.uncachedInputCost - (0.6 + 1)) < 1e-9);
  assert.ok(Math.abs(day1.outputCost - 1) < 1e-9);

  const day2 = split.get("2026-07-02");
  assert.ok(day2);
  assert.equal(day2.cacheReadCost, null, "not reported, not 0");
  assert.equal(day2.cacheWriteCost, null, "not reported, not 0");
  assert.ok(Math.abs(day2.uncachedInputCost + day2.outputCost - 3) < 1e-9);
  assert.equal(day2.unsplitCost, 0);
});
