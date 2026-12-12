import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { agentsOrganizationIds } from "@/lib/agents/gate";
import { routinesDueStep } from "./due";
import { checkSchedule, nextSlot } from "./schedule";
import type { RoutineStore, StartedRun } from "./store";

const NOW = new Date("2026-11-25T10:30:00Z"); // a Wednesday

test("the next slot of every Monday at 09:00 in a time zone", () => {
  assert.equal(
    nextSlot("0 9 * * 1", "Europe/Rome", NOW)?.toISOString(),
    "2026-11-30T08:00:00.000Z",
  );
  assert.equal(nextSlot("0 9 * * 1", "UTC", NOW)?.toISOString(), "2026-11-30T09:00:00.000Z");
});

test("the next slot is strictly after the given time", () => {
  const slot = new Date("2026-11-30T09:00:00Z");
  assert.equal(nextSlot("0 9 * * 1", "UTC", slot)?.toISOString(), "2026-12-07T09:00:00.000Z");
});

test("a valid schedule passes", () => {
  assert.deepEqual(checkSchedule("0 9 * * 1", "Europe/Rome", NOW), { ok: true });
  assert.deepEqual(checkSchedule("*/15 * * * *", "UTC", NOW), { ok: true });
});

test("a bad cron, a bad time zone and a too frequent schedule are refused", () => {
  assert.equal(checkSchedule("every monday", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("0 9 * * 1 *", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("61 9 * * 1", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("0 9 * * 1", "Mars/Olympus", NOW).ok, false);
  const frequent = checkSchedule("*/5 * * * *", "UTC", NOW);
  assert.deepEqual(frequent, { ok: false, error: "A routine runs at most every 15 minutes." });
});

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
