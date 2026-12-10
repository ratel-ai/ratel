import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";
import type { AgentOverride } from "../agents/domain/overrides";
import { TOPOLOGY_CACHE_LIFE, topologyCacheKey } from "./topology-cache";

const PROJECT = "11111111-1111-4111-8111-111111111111";

function weekAt(iso: string) {
  const { since, until } = resolveTraceRange({ range: "7d" }, new Date(iso));
  return { since, until };
}

function override(agentKey: string, change: Partial<AgentOverride> = {}): AgentOverride {
  return { agentKey, displayName: null, hidden: false, mergedInto: null, ...change };
}

test("two visits on the same day read the same entry", () => {
  const morning = topologyCacheKey(PROJECT, weekAt("2026-12-10T08:00:00Z"), []);
  const evening = topologyCacheKey(PROJECT, weekAt("2026-12-10T23:59:00Z"), []);
  assert.deepEqual(morning, evening);
  assert.deepEqual(morning, {
    projectId: PROJECT,
    since: "2026-12-04T00:00:00.000Z",
    until: "2026-12-11T00:00:00.000Z",
    environment: null,
    overrides: [],
  });
});

test("the next day, another project or another window is another entry", () => {
  const today = topologyCacheKey(PROJECT, weekAt("2026-12-10T08:00:00Z"), []);
  assert.notDeepEqual(topologyCacheKey(PROJECT, weekAt("2026-12-11T00:00:00Z"), []), today);
  assert.notDeepEqual(
    topologyCacheKey("22222222-2222-4222-8222-222222222222", weekAt("2026-12-10T08:00:00Z"), []),
    today,
  );
  const month = resolveTraceRange({ range: "30d" }, new Date("2026-12-10T08:00:00Z"));
  assert.notDeepEqual(topologyCacheKey(PROJECT, month, []), today);
  assert.notDeepEqual(
    topologyCacheKey(PROJECT, { ...weekAt("2026-12-10T08:00:00Z"), environment: "prod" }, []),
    today,
  );
});

test("hiding, renaming or merging an agent is another entry, on every server", () => {
  const window = weekAt("2026-12-10T08:00:00Z");
  const before = topologyCacheKey(PROJECT, window, [override("planner")]);
  for (const change of [
    { hidden: true },
    { displayName: "Planner" },
    { mergedInto: "router" },
  ] satisfies Partial<AgentOverride>[]) {
    assert.notDeepEqual(
      topologyCacheKey(PROJECT, window, [override("planner", change)]),
      before,
      JSON.stringify(change),
    );
  }
  assert.notDeepEqual(topologyCacheKey(PROJECT, window, []), before, "an override removed");
});

test("the overrides' order does not change the entry", () => {
  const window = weekAt("2026-12-10T08:00:00Z");
  const rows = [override("b", { hidden: true }), override("a", { displayName: "A" })];
  assert.deepEqual(
    topologyCacheKey(PROJECT, window, rows),
    topologyCacheKey(PROJECT, window, [...rows].reverse()),
  );
});

test("the key is plain values, so it survives serialization unchanged", () => {
  const key = topologyCacheKey(PROJECT, weekAt("2026-12-10T08:00:00Z"), [
    override("planner", { displayName: "Planner", hidden: true }),
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(key)), key);
});

test("the map is read again within minutes", () => {
  assert.ok(TOPOLOGY_CACHE_LIFE.revalidate <= 5 * 60);
  assert.ok(TOPOLOGY_CACHE_LIFE.expire <= 15 * 60);
  assert.ok(TOPOLOGY_CACHE_LIFE.revalidate < TOPOLOGY_CACHE_LIFE.expire);
});
