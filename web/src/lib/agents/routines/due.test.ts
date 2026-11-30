import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { agentsOrganizationIds } from "@/lib/agents/gate";
import { routinesDueStep } from "./due";
import type { RoutineStore, StartedRun } from "./store";

/** The step asks the store for due routines in the organizations with the flag on only (off: `flag-off.test.ts`). */
function fakeStore(organizations: string[]): Pick<RoutineStore, "enqueueDue"> {
  return {
    async enqueueDue(_now, allowed) {
      const kept = await allowed(organizations);
      return kept.map((id): StartedRun => ({ runId: id, jobId: id, threadId: id }));
    },
  };
}

const run = (flag: boolean) =>
  routinesDueStep({
    store: () => fakeStore(["org-1", "org-2"]),
    allowed: (ids) =>
      agentsOrganizationIds(
        ids.map((id) => ({ id })),
        { config: resolveConfig({ env: flag ? { FF_AGENTS: "1" } : {} }), port: undefined },
      ),
    now: () => new Date("2026-11-30T09:00:00Z"),
  }).run();

test("with the flag on, the step enqueues the due runs", async () => {
  assert.deepEqual(await run(true), { agentRoutineRunsEnqueued: 2 });
});

test("the step runs before the drain runs the jobs", () => {
  const step = routinesDueStep();
  assert.equal(step.phase, "before");
  assert.equal(step.name, "agent_routines_due");
});
