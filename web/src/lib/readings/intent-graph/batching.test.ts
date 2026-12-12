import assert from "node:assert/strict";
import { test } from "node:test";
import { FOLD_MIN_INTERVAL_MS } from "@/lib/ingest/trace-events/fold-schedule";
import { enqueueDueIntentEngineRuns } from "@/lib/readings/intent-engine/jobs";
import { eventsToWaitFor } from "@/lib/readings/intent-graph/batching";
import { enqueueDueIntentGraphFolds } from "@/lib/readings/intent-graph/fold-job";

const NOW = Date.parse("2026-11-04T10:00:00Z");
const at = (minutesAgo: number) => ({ receivedAt: new Date(NOW - minutesAgo * 60_000) });
const policy = { minBatch: 4, maxWaitMs: 15 * 60_000 };

test("a few fresh events wait; none, a full batch, an old one or batching off run now", () => {
  assert.equal(eventsToWaitFor([at(2), at(1)], policy, NOW), 2);
  assert.equal(eventsToWaitFor([], policy, NOW), 0, "nothing to read: the run is cheap anyway");
  assert.equal(eventsToWaitFor([at(3), at(2), at(1), at(0)], policy, NOW), 0, "a full batch");
  assert.equal(
    eventsToWaitFor([at(16), at(1)], policy, NOW),
    0,
    "the oldest has waited long enough",
  );
  assert.equal(eventsToWaitFor([at(1)], { ...policy, minBatch: 0 }, NOW), 0);
});

test("runs are batched five minutes apart", () => {
  assert.equal(FOLD_MIN_INTERVAL_MS, 5 * 60_000);
});

test("the cron safety nets pace their enqueues like ingest does", async () => {
  const folds: unknown[] = [];
  await enqueueDueIntentGraphFolds({
    listProjectsWithUnfoldedEvents: async () => [{ id: "p1" }, { id: "p2" }],
    enqueueFoldIntentGraphJob: async (_projectId, _db, options) => {
      folds.push(options);
      return null;
    },
  });
  assert.deepEqual(folds, [
    { minIntervalMs: FOLD_MIN_INTERVAL_MS },
    { minIntervalMs: FOLD_MIN_INTERVAL_MS },
  ]);

  const runs: unknown[] = [];
  await enqueueDueIntentEngineRuns({
    listProjectsWithUnclusteredEvents: async () => [{ id: "p1" }],
    enqueueClusterIntentsJob: async (_projectId, _db, options) => {
      runs.push(options);
      return { id: "job" };
    },
  });
  assert.deepEqual(runs, [{ minIntervalMs: FOLD_MIN_INTERVAL_MS }]);
});
