import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { CLICKHOUSE_SKIP, testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { createEvalsDb, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { traceScorers } from "@/lib/views/scorers/schema";
import { loadAgentMap, type MapDeps, readTelemetry } from "../map-load";
import { seedPrompt, seedTurns } from "./test-support";

const NOW = new Date("2026-11-02T00:00:00Z");
const deps = (db: MapDeps["db"], over: Partial<MapDeps> = {}): MapDeps => ({
  db,
  now: () => NOW,
  telemetry: async () => ({
    traces: [
      { models: ["a", "b"], cost: 0.02, duration_ms: 1000 },
      { models: ["b"], cost: 0, duration_ms: 3000 },
      { models: [], cost: 0, duration_ms: 9 },
    ],
    scored: { passed: 1, runs: 2 },
  }),
  fixes: async () => null,
  ...over,
});

test("the facts come from the Catalog, the turns and the newest traces", async () => {
  const { db } = await createEvalsDb();
  const empty = await loadAgentMap(
    PROJECT_ID,
    { mayRead: true },
    deps(db, { telemetry: async () => ({ traces: [], scored: null }) }),
  );
  assert.equal(empty.hasTraces, false);

  await seedPrompt(db);
  await seedTurns(db, [
    { session: "s", minute: 1 },
    { session: "s", minute: 2 },
  ]);
  await db.insert(runtimeCatalogEntries).values(
    ["get_order", "refund"].map((name) => ({
      projectId: PROJECT_ID,
      kind: "tool",
      entryId: name,
      name,
      description: "",
      searchableDescription: "",
      searchableDescriptionOverridden: false,
      contentHash: name,
    })),
  );
  const map = await loadAgentMap(PROJECT_ID, { mayRead: true }, deps(db));
  const fact = (id: string) => map.parts.find((one) => one.id === id);
  assert.match(fact("prompt")?.fact ?? "", /^support, v\d+$/);
  assert.equal(fact("tools")?.fact, "2 tools");
  assert.equal(map.user, "2 tasks in 7 days");
  // The trace without a price does not pull the mean down.
  assert.equal(fact("llm")?.fact.replaceAll("\u00a0", " "), "$0.02, 2 s an answer");
  assert.equal(fact("llm")?.facts[0]?.value, "b, a");
  assert.equal(map.fixesComplete, false);

  const failing = deps(db, { telemetry: async () => Promise.reject(new Error("down")) });
  const unread = await loadAgentMap(PROJECT_ID, { mayRead: true }, failing);
  assert.match(unread.answer, /could not be read/);
});

test("a run passes when every enabled scorer passed it, and an old trace does not count", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const ch = testProcessClickHouse();
  assert.ok(ch);
  const { client } = ch;
  const { db } = await createEvalsDb();
  const [first, second, off] = [randomUUID(), randomUUID(), randomUUID()];
  await db.insert(traceScorers).values(
    [first, second, off].map((id) => ({
      id,
      projectId: PROJECT_ID,
      name: "One",
      kind: "check",
      config: { path: "duration_ms", op: "lte", value: 1 },
      enabled: id !== off,
      createdBy: "u",
      updatedBy: "u",
      updatedAt: new Date("2026-10-01T00:00:00Z"),
    })),
  );
  const at = "2026-11-01 00:00:00.000000";
  const score = (trace_id: string, scorer_id: string, passed: boolean) => ({
    project_id: PROJECT_ID,
    trace_started_at: at,
    scorer_id,
    trace_id,
    value: 1,
    passed,
    scored_at: at,
    version: 1,
  });
  const trace = (trace_id: string, started_at: string) => ({
    project_id: PROJECT_ID,
    trace_id,
    started_at,
    duration_ms: 5,
    has_error: false,
    input_tokens: 1,
    output_tokens: 1,
    cost_usd: "0.5",
    models: ["m"],
    updated_at: at,
    version: 1,
  });
  await client.insert({
    table: "scores",
    format: "JSONEachRow",
    values: [
      score("t1", first, true),
      score("t1", second, true),
      score("t2", first, true),
      score("t2", second, false),
      score("t2", off, false),
      score("t3", off, true),
    ],
  });
  await client.insert({
    table: "traces",
    format: "JSONEachRow",
    values: [trace("t1", at), trace("old", "2026-09-01 00:00:00.000000")],
  });
  const read = await readTelemetry(PROJECT_ID, new Date("2026-10-03T00:00:00Z"), { db, client });
  assert.deepEqual(read.scored, { runs: 2, passed: 1 });
  assert.deepEqual(
    read.traces.map(({ models, cost }) => [models, Number(cost)]),
    [[["m"], 0.5]],
  );
});
