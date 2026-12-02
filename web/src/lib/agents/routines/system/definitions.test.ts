import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "@/lib/agents/events/types";
import { matchesTrigger, planTriggeredRuns } from "../triggers";
import { routineFieldsSchema } from "../types";
import {
  GITHUB_SYSTEM_ROUTINES,
  proposalsNeedVisual,
  SYSTEM_ROUTINES,
  systemRoutine,
} from "./definitions";
import { systemRoutinesInstallStep } from "./install";

const event = (over: Partial<AgentEvent>): AgentEvent => ({
  id: "e",
  seq: 1,
  projectId: "p",
  organizationId: "o",
  source: "scorers",
  type: "scorer.definition.added",
  occurredAt: new Date(),
  createdAt: new Date(),
  subjects: [{ kind: "scorer", id: "s1", name: "Tone" }],
  payload: {},
  severity: "info",
  dedupeKey: "k",
  ...over,
});

const reacts = (key: string, e: AgentEvent) =>
  (systemRoutine(key)?.fields.triggers ?? []).some((trigger) => matchesTrigger(trigger, e));

test("each system routine is a valid routine", () => {
  for (const routine of [...SYSTEM_ROUTINES, ...GITHUB_SYSTEM_ROUTINES]) {
    assert.ok(routineFieldsSchema.safeParse(routine.fields).success, routine.key);
  }
});

test("the scorer watch reacts when a scorer is added, changed or removed, not to the first look", () => {
  for (const type of ["added", "changed", "removed"]) {
    assert.equal(reacts("scorer_watch", event({ type: `scorer.definition.${type}` })), true, type);
  }
  assert.equal(reacts("scorer_watch", event({ type: "scorer.definition.known" })), false);
  assert.equal(
    reacts("scorer_watch", event({ type: "scorer.window", payload: { passRate: 0.6 } })),
    true,
  );
  assert.equal(
    reacts("scorer_watch", event({ type: "scorer.window", payload: { passRate: 0.95 } })),
    false,
  );
});

test("the event triage reacts to a fired alert and a bad trace window", () => {
  assert.equal(reacts("event_triage", event({ source: "alerts", type: "alert.fired" })), true);
  assert.equal(reacts("event_triage", event({ source: "alerts", type: "alert.recovered" })), false);
  assert.equal(
    reacts("event_triage", event({ source: "traces", type: "traces.window", severity: "high" })),
    true,
  );
  assert.equal(
    reacts("event_triage", event({ source: "traces", type: "traces.window", severity: "info" })),
    false,
  );
});

test("only the system trace sweep needs a visual on each proposal", () => {
  assert.equal(proposalsNeedVisual(null), false, "a chat run");
  assert.equal(proposalsNeedVisual({ origin: "user", systemKey: null }), false, "a user routine");
  assert.equal(proposalsNeedVisual({ origin: "agent", systemKey: null }), false);
  assert.equal(proposalsNeedVisual({ origin: "system", systemKey: "event_triage" }), false);
  assert.equal(proposalsNeedVisual({ origin: "system", systemKey: "trace_sweep" }), true);
});

test("the code change watch reacts to a push to the default branch and to a finished deployment", () => {
  const push = (onDefaultBranch: boolean) =>
    event({ source: "github", type: "github.push", payload: { sha: "a", onDefaultBranch } });
  assert.equal(reacts("code_change_watch", push(true)), true);
  assert.equal(reacts("code_change_watch", push(false)), false, "a feature branch");
  const deployment = (conclusion: string) =>
    event({
      source: "github",
      type: "github.deployment_status",
      payload: { sha: "a", conclusion },
    });
  assert.equal(reacts("code_change_watch", deployment("success")), true);
  assert.equal(reacts("code_change_watch", deployment("failure")), true);
  assert.equal(reacts("code_change_watch", deployment("in_progress")), false);
  assert.equal(
    reacts("code_change_watch", event({ source: "github", type: "github.pull_request" })),
    false,
  );
  const settled = systemRoutine("code_change_watch")?.fields.triggers.find(
    (trigger) => trigger.type === "github.deployment_status",
  );
  assert.ok((settled?.settleMinutes ?? 0) > 0, "a deployment waits for data");
});

test("the code change watch is installed only where githubRepositories is on too", async () => {
  const installed: Array<{ keys: string[]; organizations: string[] }> = [];
  const step = systemRoutinesInstallStep({
    store: () => ({
      installSystem: async (routines, allowed) => {
        installed.push({
          keys: routines.map((routine) => routine.key),
          organizations: await allowed(["org-a", "org-b", "org-c"]),
        });
        return 0;
      },
    }),
    allowed: async (ids) => ids.filter((id) => id !== "org-c"),
    repositories: async (ids) => ids.filter((id) => id === "org-a" || id === "org-c"),
    now: () => new Date(),
  });
  await step.run();
  assert.deepEqual(installed, [
    { keys: ["trace_sweep", "scorer_watch", "event_triage"], organizations: ["org-a", "org-b"] },
    { keys: ["code_change_watch"], organizations: ["org-a"] },
  ]);
});

const codeChangeTriggers = () => systemRoutine("code_change_watch")?.fields.triggers ?? [];
const clock = (time: string) => new Date(`2026-11-30T${time}Z`);
const deploymentStatus = (
  seq: number,
  environment: string,
  conclusion: string,
  time: string,
): AgentEvent =>
  event({
    id: `d${seq}`,
    seq,
    source: "github",
    type: "github.deployment_status",
    occurredAt: clock(time),
    createdAt: clock(time),
    payload: {
      sha: "abc1234",
      environment,
      conclusion,
      deploymentKey: `${environment}:abc1234:${conclusion === "success" ? "ok" : "failed"}`,
    },
  });

test("a failed production deployment reaches the run after a staging success of the same commit", () => {
  const plan = planTriggeredRuns(
    codeChangeTriggers(),
    [
      deploymentStatus(1, "staging", "success", "10:00:10"),
      deploymentStatus(2, "production", "failure", "10:01:10"),
      deploymentStatus(3, "production", "failure", "10:02:10"),
      deploymentStatus(4, "production", "success", "10:03:10"),
    ],
    0,
    clock("10:30:00"),
  );
  assert.equal(plan.runs.length, 1);
  assert.deepEqual(
    plan.runs[0]?.events.map((e) => `${e.payload.environment}:${e.payload.conclusion}`),
    ["staging:success", "production:failure", "production:success"],
  );
});

test("a push 10 s before the window end is not planned before its settle time", () => {
  const push = event({
    source: "github",
    type: "github.push",
    occurredAt: clock("10:14:50"),
    createdAt: clock("10:14:50"),
    payload: { sha: "abc1234", onDefaultBranch: true },
  });
  assert.deepEqual(planTriggeredRuns(codeChangeTriggers(), [push], 0, clock("10:15:00")).runs, []);
  assert.deepEqual(planTriggeredRuns(codeChangeTriggers(), [push], 0, clock("10:29:00")).runs, []);
  assert.equal(
    planTriggeredRuns(codeChangeTriggers(), [push], 0, clock("10:30:00")).runs.length,
    1,
  );
});
