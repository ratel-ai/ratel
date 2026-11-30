import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "@/lib/agents/events/types";
import { matchesTrigger } from "../triggers";
import { routineFieldsSchema } from "../types";
import { proposalsNeedVisual, SYSTEM_ROUTINES, systemRoutine } from "./definitions";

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
  for (const routine of SYSTEM_ROUTINES) {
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
