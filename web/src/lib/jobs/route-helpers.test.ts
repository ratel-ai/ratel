import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultBackgroundObservabilityDeps } from "@/lib/jobs/observability";
import { type ScheduleProjectDrainDeps, scheduleProjectDrains } from "./route-helpers";

/** The scheduler with its `after` run at once, and a drain that answers from a list. */
function harness(results: { done: number; failed: number }[], runsJobs = true) {
  const drained: string[] = [];
  let pending: Promise<void> = Promise.resolve();
  const deps: ScheduleProjectDrainDeps = {
    after: (callback) => {
      pending = Promise.resolve(callback());
    },
    drainProjectJobs: async (projectId) => {
      drained.push(projectId ?? "");
      return results[drained.length - 1] ?? { done: 0, failed: 0 };
    },
    observability: defaultBackgroundObservabilityDeps,
    runsJobs: () => runsJobs,
  };
  return { deps, drained, settled: () => pending };
}

test("drains in rounds, one after the other, while a round still finds work", async () => {
  const h = harness([
    { done: 3, failed: 0 },
    { done: 1, failed: 0 },
    { done: 0, failed: 0 },
  ]);
  scheduleProjectDrains("p-1", 5, h.deps);
  await h.settled();
  assert.deepEqual(h.drained, ["p-1", "p-1", "p-1"], "the round that found nothing is the last");
});

test("stops at the number of rounds, also when each round finds work", async () => {
  const h = harness(Array.from({ length: 10 }, () => ({ done: 1, failed: 0 })));
  scheduleProjectDrains("p-1", 3, h.deps);
  await h.settled();
  assert.equal(h.drained.length, 3);
});

test("a round whose jobs all failed still counts as work: the next round runs", async () => {
  const h = harness([
    { done: 0, failed: 1 },
    { done: 0, failed: 0 },
  ]);
  scheduleProjectDrains("p-1", 3, h.deps);
  await h.settled();
  assert.equal(h.drained.length, 2);
});

test("a process that only queues drains nothing", async () => {
  const h = harness([{ done: 1, failed: 0 }], false);
  scheduleProjectDrains("p-1", 3, h.deps);
  await h.settled();
  assert.deepEqual(h.drained, []);
});
