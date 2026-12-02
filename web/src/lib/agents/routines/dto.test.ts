import assert from "node:assert/strict";
import { test } from "node:test";
import { routineRunDto, routineRunsSummary, routinesSummary } from "./dto";
import type { Routine, RoutineRun } from "./types";

const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "r1",
  projectId: "p1",
  organizationId: "o1",
  scope: "project",
  agent: "project",
  userId: null,
  name: "Trace sweep",
  description: "",
  instructions: "Sweep.",
  kind: "periodic",
  schedule: "0 */6 * * *",
  timeZone: "UTC",
  triggers: [],
  eventCursor: 0,
  toolClasses: ["read", "propose"],
  outputChannels: ["needs_you"],
  origin: "system",
  systemKey: "trace_sweep",
  ownerId: null,
  ownerName: null,
  enabled: true,
  budgetUsd: 0.5,
  nextRunAt: null,
  lastRunAt: null,
  createdAt: new Date("2026-11-30T00:00:00Z"),
  updatedAt: new Date("2026-11-30T00:00:00Z"),
  ...over,
});

const run = (over: Partial<RoutineRun> = {}): RoutineRun => ({
  id: "run1",
  routineId: "r1",
  trigger: "schedule",
  slot: null,
  requestedBy: null,
  events: [],
  jobId: "j1",
  threadId: "t1",
  status: "succeeded",
  steps: 3,
  modelCalls: 3,
  error: null,
  costUsd: 0.4375,
  cards: 1,
  traceId: "abc123",
  createdAt: new Date("2026-11-30T08:00:00Z"),
  startedAt: null,
  endedAt: null,
  ...over,
});

test("the routines' summary names each routine, its kind and whether it is on", () => {
  assert.equal(
    routinesSummary([
      routine(),
      routine({ name: "Event triage", kind: "triggered", schedule: null, enabled: false }),
    ]),
    "2 routines: Trace sweep (periodic 0 */6 * * *, on); Event triage (triggered, paused).",
  );
  assert.equal(routinesSummary([]), "No routine yet.");
});

test("the runs' summary gives the last run's status, cost and cards", () => {
  assert.equal(
    routineRunsSummary(routine(), [run(), run({ status: "failed", cards: 0 })]),
    "Trace sweep: 2 runs. The last one succeeded (schedule), cost $0.4375, made 1 card.",
  );
  assert.equal(routineRunsSummary(routine(), []), "Trace sweep: no run yet.");
});

test("a run links its trace in Ratel's own project when that project is named", () => {
  assert.equal(routineRunDto("p1", run(), "self").traceHref, "/project/self/traces/abc123");
  assert.equal(routineRunDto("p1", run(), undefined).traceHref, null);
  assert.equal(routineRunDto("p1", run({ traceId: null }), "self").traceHref, null);
});
