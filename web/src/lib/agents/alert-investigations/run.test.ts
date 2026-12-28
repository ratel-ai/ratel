import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardStore } from "@/lib/agents/cards/store";
import type { RunEvent } from "@/lib/agents/routines/types";
import type { InvestigationEnd } from "@/lib/views/incidents/investigations";
import { type AlertRunDeps, alertInvestigationRun, NO_FINDING_TEXT } from "./run";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const THREAD = { id: "thread-1", projectId: PROJECT, organizationId: ORG };
const NOW = new Date("2026-12-21T10:00:00Z");
const FIRE: RunEvent = {
  id: "agent-event-1",
  seq: 1,
  source: "alerts",
  type: "alert.fired",
  occurredAt: NOW.toISOString(),
  severity: "high",
  subjects: [{ kind: "alert_rule", id: "rule-1", name: "Errors" }],
  payload: {},
};
const WINDOW: RunEvent = { ...FIRE, id: "agent-event-2", source: "traces", type: "traces.window" };

type Calls = { started: unknown[]; finished: [string, InvestigationEnd][] };

function fakeDeps(over: Partial<AlertRunDeps> = {}): { deps: AlertRunDeps; calls: Calls } {
  const calls: Calls = { started: [], finished: [] };
  return {
    calls,
    deps: {
      enabled: async () => true,
      alertEventIds: async (_, ids) => (ids.includes(FIRE.id) ? ["alert-event-1"] : []),
      incidentsFiredBy: async (_, ids) => (ids.includes("alert-event-1") ? ["incident-1"] : []),
      start: async (input) => {
        calls.started.push(input);
      },
      finish: async (threadId, end) => {
        calls.finished.push([threadId, end]);
        return [];
      },
      now: () => NOW,
      ...over,
    },
  };
}

function input(over: Partial<Parameters<typeof alertInvestigationRun>[0]> = {}) {
  return {
    systemKey: "event_triage",
    routineRunId: "run-1",
    thread: THREAD,
    events: [FIRE, WINDOW],
    ...over,
  };
}

test("with the flag off, a run of the event triage is as before: no hook, nothing written", async () => {
  let asked = 0;
  const { deps, calls } = fakeDeps({
    enabled: async () => false,
    alertEventIds: async () => {
      asked += 1;
      return [];
    },
  });
  assert.equal(await alertInvestigationRun(input(), deps), null);
  assert.deepEqual([calls.started, calls.finished, asked], [[], [], 0]);
});

test("only the event triage's run of an alert fire with an incident is tied to it", async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await alertInvestigationRun(input({ systemKey: "trace_sweep" }), deps), null);
  assert.equal(await alertInvestigationRun(input({ routineRunId: null }), deps), null);
  assert.equal(await alertInvestigationRun(input({ events: [WINDOW] }), deps), null);
  const noIncident = fakeDeps({ incidentsFiredBy: async () => [] });
  assert.equal(await alertInvestigationRun(input(), noIncident.deps), null);
  assert.deepEqual(calls.started, []);

  assert.ok(await alertInvestigationRun(input(), deps));
  assert.deepEqual(calls.started, [
    {
      projectId: PROJECT,
      incidentIds: ["incident-1"],
      routineRunId: "run-1",
      threadId: "thread-1",
    },
  ]);
});

test("the run's end is the finding: its answer, its cards, the triage's reason or its failure", async () => {
  const { deps, calls } = fakeDeps();
  const run = await alertInvestigationRun(input(), deps);
  assert.ok(run);
  const made: { outcome: string; card?: { id: string; kind: string; title: string } }[] = [
    { outcome: "created", card: { id: "c1", kind: "proposal", title: "Raise the timeout" } },
    { outcome: "updated", card: { id: "c1", kind: "proposal", title: "Raise the timeout!" } },
    { outcome: "refused" },
    { outcome: "unchanged", card: { id: "c2", kind: "notification", title: "Seen" } },
  ];
  const fake: Pick<CardStore, "recordFinding"> = {
    recordFinding: async () => made.shift() as never,
  };
  const store = run.cardStore(fake);
  for (let i = 0; i < 4; i += 1) await store.recordFinding({} as never, {} as never);
  await run.finish({ status: "idle", answer: "The **search** tool times out." });
  await run.finish({ status: "idle", answer: null });
  await run.finish({ status: "idle", answer: "A blip.", triaged: true });
  await run.finish({ status: "stopped", answer: null, error: "The run reached its budget." });
  await run.finish({ status: "failed", answer: null });
  assert.deepEqual(
    calls.finished.map(([, end]) => end),
    [
      {
        status: "done",
        summary: "The **search** tool times out.",
        cards: [{ id: "c1", kind: "proposal", title: "Raise the timeout!" }],
      },
      {
        status: "done",
        summary: NO_FINDING_TEXT,
        cards: [{ id: "c1", kind: "proposal", title: "Raise the timeout!" }],
      },
      {
        status: "skipped",
        skipReason: "triage_no_action",
        summary: "A blip.",
        cards: [{ id: "c1", kind: "proposal", title: "Raise the timeout!" }],
      },
      {
        status: "failed",
        error: "The run reached its budget.",
        cards: [{ id: "c1", kind: "proposal", title: "Raise the timeout!" }],
      },
      {
        status: "failed",
        error: "The run failed.",
        cards: [{ id: "c1", kind: "proposal", title: "Raise the timeout!" }],
      },
    ],
  );
  assert.ok(calls.finished.every(([threadId]) => threadId === "thread-1"));
});

test("a failed write never fails the run", async () => {
  const { deps } = fakeDeps({
    finish: async () => {
      throw new Error("db");
    },
  });
  const run = await alertInvestigationRun(input(), deps);
  await run?.finish({ status: "idle", answer: "x" });
  const broken = fakeDeps({
    start: async () => {
      throw new Error("db");
    },
  });
  assert.equal(await alertInvestigationRun(input(), broken.deps), null);
});
