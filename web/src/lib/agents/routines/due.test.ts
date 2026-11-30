import assert from "node:assert/strict";
import { test } from "node:test";
import { routinesDueStep } from "./due";
import type { RoutineStore, StartedRun } from "./store";

/** The step asks the store for the due routines and counts the runs it started. */
function fakeStore(organizations: string[]): Pick<RoutineStore, "enqueueDue"> {
  return {
    async enqueueDue() {
      return organizations.map((id): StartedRun => ({ runId: id, jobId: id, threadId: id }));
    },
  };
}

test("the step enqueues the due runs", async () => {
  const step = routinesDueStep({
    store: () => fakeStore(["org-1", "org-2"]),
    now: () => new Date("2026-11-30T09:00:00Z"),
  });
  assert.deepEqual(await step.run(), { agentRoutineRunsEnqueued: 2 });
});

test("the step runs before the drain runs the jobs", () => {
  const step = routinesDueStep();
  assert.equal(step.phase, "before");
  assert.equal(step.name, "agent_routines_due");
});
