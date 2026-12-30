import assert from "node:assert/strict";
import { test } from "node:test";
import type { TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import { createEvalsDb, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { type CostDeps, loadRoundCost } from "../round-cost";

async function setup() {
  const { db } = await createEvalsDb();
  const costs = new Map<string, TurnCost>();
  const deps: CostDeps = { db, costs: async () => costs };
  return { deps, costs, cost: () => loadRoundCost(PROJECT_ID, deps) };
}

test("the most that a run costs is the mean of the priced turns, and unknown is never 0", async () => {
  const t = await setup();
  const none = await t.cost();
  assert.equal(none.maxCostUsd, null);
  assert.match(none.cost, /not known/);
  assert.match(none.measureCost, /not known/);
  const cost = (costUsd: number | null, priced = true): TurnCost => ({
    costUsd,
    tokens: 1,
    priced,
    source: "events",
  });
  t.costs.set("a", cost(null)).set("b", cost(5, false)).set("c", cost(0));
  assert.equal((await t.cost()).maxCostUsd, null, "a partial cost is not a cost");
  t.costs.set("d", cost(0.01)).set("e", cost(0.03));
  const known = await t.cost();
  assert.equal(known.maxCostUsd?.toFixed(2), "3.60");
  assert.match(known.cost, /about \$3\.60 at most: 180 answers at \$0\.02/);
  // A measurement scores four versions, so its dialog has a number of its own.
  assert.match(known.measureCost, /about \$4\.80 at most: 240 answers at \$0\.02/);
  assert.doesNotMatch(known.measureCost, /180/);
  t.deps.costs = async () => {
    throw new Error("the store is down");
  };
  assert.match((await t.cost()).cost, /not known: the trace costs could not be read/);
});
