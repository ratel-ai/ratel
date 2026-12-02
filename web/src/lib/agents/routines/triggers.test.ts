import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent } from "@/lib/agents/events/types";
import {
  eventRunKey,
  formatConditions,
  matchesTrigger,
  parseConditions,
  planTriggeredRuns,
  type Trigger,
  triggerSchema,
} from "./triggers";

const at = (time: string) => new Date(`2026-11-30T${time}Z`);
let seq = 0;

function event(over: Partial<AgentEvent> = {}): AgentEvent {
  seq += 1;
  return {
    id: `e${seq}`,
    seq,
    projectId: "p",
    organizationId: "o",
    source: "alerts",
    type: "alert.fired",
    occurredAt: at("09:00:00"),
    createdAt: at("09:00:30"),
    subjects: [{ kind: "alert_rule", id: "rule-1", name: "Error rate" }],
    payload: { value: 0.05 },
    severity: "high",
    dedupeKey: `k${seq}`,
    ...over,
  };
}

const trigger = (over: Partial<Trigger> = {}): Trigger =>
  triggerSchema.parse({ source: "alerts", type: "alert.fired", windowMinutes: 5, ...over });

test("a trigger matches its source and type, exact or by prefix", () => {
  assert.equal(matchesTrigger(trigger(), event()), true);
  assert.equal(
    matchesTrigger(trigger({ type: "alert.*" }), event({ type: "alert.recovered" })),
    true,
  );
  assert.equal(matchesTrigger(trigger(), event({ type: "alert.recovered" })), false);
  assert.equal(matchesTrigger(trigger(), event({ source: "traces" })), false);
});

test("the filter: every condition holds, on payload fields, subjects and severity", () => {
  const t = trigger({
    filter: [
      { field: "payload.value", op: "gte", value: 0.05 },
      { field: "subjects.id", op: "eq", value: "rule-1" },
      { field: "severity", op: "gte", value: "medium" },
    ],
  });
  assert.equal(matchesTrigger(t, event()), true);
  assert.equal(matchesTrigger(t, event({ payload: { value: 0.01 } })), false);
  assert.equal(matchesTrigger(t, event({ severity: "low" })), false);
  assert.equal(
    matchesTrigger(t, event({ subjects: [{ kind: "alert_rule", id: "rule-2" }] })),
    false,
  );
  const inList = trigger({ filter: [{ field: "type", op: "in", value: ["alert.fired", "x"] }] });
  assert.equal(matchesTrigger(inList, event()), true);
});

test("many matching events in one window start one run that receives all of them", () => {
  const events = [
    event({ createdAt: at("09:00:10") }),
    event({ createdAt: at("09:02:00") }),
    event({ createdAt: at("09:04:59") }),
    event({ createdAt: at("09:03:00"), type: "alert.recovered" }),
  ];
  const plan = planTriggeredRuns([trigger()], events, 0, at("09:06:00"));
  assert.equal(plan.runs.length, 1);
  assert.equal(plan.runs[0].events.length, 3);
  assert.equal(plan.runs[0].windowStart.toISOString(), "2026-11-30T09:00:00.000Z");
  assert.equal(plan.cursor, events[3].seq);
  assert.equal(eventRunKey(plan.runs[0]), "event:0:2026-11-30T09:00:00.000Z");
});

test("two windows give two runs", () => {
  const events = [event({ createdAt: at("09:01:00") }), event({ createdAt: at("09:06:00") })];
  const plan = planTriggeredRuns([trigger()], events, 0, at("09:20:00"));
  assert.deepEqual(
    plan.runs.map((run) => run.windowStart.toISOString()),
    ["2026-11-30T09:00:00.000Z", "2026-11-30T09:05:00.000Z"],
  );
});

test("an event in an open window waits: no run, the cursor stops before it", () => {
  const closed = event({ createdAt: at("09:01:00") });
  const open = event({ createdAt: at("09:05:30") });
  const after = event({ createdAt: at("09:05:40"), source: "traces", type: "traces.window" });
  const plan = planTriggeredRuns([trigger()], [closed, open, after], 0, at("09:06:00"));
  assert.equal(plan.runs.length, 1);
  assert.equal(plan.cursor, closed.seq);
  const later = planTriggeredRuns([trigger()], [open, after], plan.cursor, at("09:10:00"));
  assert.equal(later.runs.length, 1);
  assert.equal(later.cursor, after.seq);
});

test("non-matching events move the cursor and start nothing", () => {
  const events = [event({ source: "traces", type: "traces.window" })];
  const plan = planTriggeredRuns([trigger()], events, 0, at("09:06:00"));
  assert.deepEqual(plan.runs, []);
  assert.equal(plan.cursor, events[0].seq);
});

test("dedupe: events with the same dedupe field count once in a run's input", () => {
  const events = [
    event({ createdAt: at("09:00:10") }),
    event({ createdAt: at("09:01:00") }),
    event({ createdAt: at("09:02:00"), subjects: [{ kind: "alert_rule", id: "rule-2" }] }),
  ];
  const plan = planTriggeredRuns(
    [trigger({ dedupeField: "subjects.id" })],
    events,
    0,
    at("09:06:00"),
  );
  assert.equal(plan.runs.length, 1);
  assert.deepEqual(
    plan.runs[0].events.map((e) => e.subjects[0].id),
    ["rule-1", "rule-2"],
  );
});

test("conditions from one line and back", () => {
  const parsed = parseConditions(
    "payload.errorRate gte 0.05; severity gte high; type in alert.fired,alert.recovered",
  );
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.conditions, [
    { field: "payload.errorRate", op: "gte", value: 0.05 },
    { field: "severity", op: "gte", value: "high" },
    { field: "type", op: "in", value: ["alert.fired", "alert.recovered"] },
  ]);
  assert.equal(
    formatConditions(parsed.conditions),
    "payload.errorRate gte 0.05; severity gte high; type in alert.fired,alert.recovered",
  );
  assert.deepEqual(parseConditions(""), { ok: true, conditions: [] });
  assert.equal(parseConditions("payload.x ~ 3").ok, false);
});

test("a settle time holds an event until that many minutes after it reached the outbox", () => {
  const settled = trigger({ windowMinutes: 5, settleMinutes: 15 });
  const deploy = event({ createdAt: at("09:01:00") });
  // The window 09:00 to 09:05 is closed at 09:06, but the settle time ends at 09:16.
  assert.deepEqual(planTriggeredRuns([settled], [deploy], 0, at("09:06:00")), {
    runs: [],
    cursor: 0,
  });
  const plan = planTriggeredRuns([settled], [deploy], 0, at("09:16:00"));
  assert.equal(plan.runs.length, 1);
  assert.equal(plan.cursor, deploy.seq);
  assert.equal(trigger().settleMinutes, undefined, "no settle time by default");
  assert.equal(triggerSchema.safeParse({ ...settled, settleMinutes: 121 }).success, false);
});

test("dedupe: an event without the dedupe field is never dropped as a duplicate", () => {
  const events = [
    event({ createdAt: at("09:00:10"), payload: {} }),
    event({ createdAt: at("09:01:00"), payload: {} }),
  ];
  const plan = planTriggeredRuns(
    [trigger({ dedupeField: "payload.deploymentKey" })],
    events,
    0,
    at("09:06:00"),
  );
  assert.equal(plan.runs[0]?.events.length, 2);
});

test("a settle time holds the whole window, so its events start one run together", () => {
  const settled = trigger({ windowMinutes: 5, settleMinutes: 15 });
  const events = [event({ createdAt: at("09:00:10") }), event({ createdAt: at("09:04:50") })];
  // 09:15:30: the first event settled, the second did not. A run now would leave the second out,
  // and its window can start one run only.
  assert.deepEqual(planTriggeredRuns([settled], events, 0, at("09:15:30")), {
    runs: [],
    cursor: 0,
  });
  const plan = planTriggeredRuns([settled], events, 0, at("09:20:00"));
  assert.equal(plan.runs.length, 1);
  assert.equal(plan.runs[0]?.events.length, 2);
  assert.equal(plan.cursor, events[1]?.seq);
});
