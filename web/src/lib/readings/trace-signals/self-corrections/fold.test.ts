import assert from "node:assert/strict";
import { test } from "node:test";
import { foldFailureCards } from "@/lib/readings/trace-signals/self-corrections/fold";
import {
  createIssueStats,
  type IssueEvent,
  type IssueTurn,
} from "@/lib/readings/trace-signals/self-corrections/issues";
import { detectHealth } from "@/lib/readings/trace-signals/signals/detect-health";
import {
  contextFor,
  fresh,
  signalTurns,
  statsOf,
  times,
} from "@/lib/readings/trace-signals/signals/test-fixtures";
import type { DetectedSignal } from "@/lib/readings/trace-signals/signals/types";
import { claimModel } from "@/lib/views/health/signals/claims-model";

const FLOORS = { minN: 20, minK: 5, minLow: 0.1 };
const TASK = "task-plan";
let counter = 0;

function issueTurn(tools: string[], events: IssueEvent[]): IssueTurn {
  counter += 1;
  return {
    turnId: `t-${counter}`,
    endedAt: new Date(Date.UTC(2026, 10, 1) + counter * 60_000),
    turnSource: "otlp",
    workflowId: TASK,
    topicId: null,
    tools,
    events,
  };
}

const failed = (tool: string, plain: IssueEvent["plain"]): IssueEvent => ({
  plain,
  tool,
  pattern: "failed",
  traceEventId: `ev-${tool}`,
});

/** The self-correcting cards of turns that all belong to one task. */
function corrections(turns: readonly IssueTurn[]): readonly DetectedSignal[] {
  const stats = createIssueStats();
  for (const turn of turns) stats.add(turn);
  return stats.finish({ tasks: new Map([[TASK, ["plan_gate", "write"]]]), floors: FLOORS }).signals;
}

/** error_loop on plan_gate: it fails twice in a turn in several turns. */
function errorLoopOn(tool: string): DetectedSignal[] {
  const loop = () => fresh().invoke(tool).error(tool).invoke(tool).error(tool);
  const ok = () => fresh().invoke(tool);
  const turns = signalTurns([...times(6, loop), ...times(10, ok)]);
  return detectHealth(statsOf(turns), contextFor(turns)).signals.filter(
    (s) => s.kind === "error_loop",
  );
}

test("a tool failing and being retried opens exactly one card, which carries the give-ups", () => {
  const turns = [
    ...times(12, () =>
      issueTurn(
        ["plan_gate", "write"],
        [failed("plan_gate", "retried"), failed("plan_gate", "gave_up")],
      ),
    ),
    ...times(28, () => issueTurn(["plan_gate", "write"], [])),
  ];
  const all = [...errorLoopOn("plan_gate"), ...corrections(turns)];
  assert.deepEqual(
    all.map((s) => `${s.kind}:${s.subjectKind}`).sort(),
    ["error_loop:tool", "self_correcting:tool", "self_correcting:workflow"],
    "without the fold: three cards for one failure",
  );
  const folded = foldFailureCards(all);
  assert.deepEqual(
    folded.map((s) => s.kind),
    ["error_loop"],
  );
  assert.equal(folded[0]?.metrics.gaveUp, 12);
  const loop = folded[0]!;
  const copy = claimModel(
    {
      id: "sig-1",
      kind: loop.kind,
      status: "open",
      tier: "deterministic",
      subjectKind: loop.subjectKind,
      subjectKey: loop.subjectKey,
      subjectIds: loop.subjectIds,
      entryKind: loop.entryKind,
      severity: loop.severity,
      impact: loop.impact,
      n: loop.n,
      metrics: loop.metrics,
      turnIds: [],
      traceEventIds: [],
      totalTurns: 0,
      turnSourceMix: loop.evidence.turnSourceMix,
      firstSeenAt: "2026-11-01T00:00:00.000Z",
      lastSeenAt: "2026-11-02T00:00:00.000Z",
    },
    new Map(),
    30,
  );
  assert.match(copy.cost, /gave up 12 times/);
});

test("a task where two tools fail keeps its task card", () => {
  const turns = [
    ...times(6, () => issueTurn(["plan_gate", "write"], [failed("plan_gate", "retried")])),
    ...times(6, () => issueTurn(["plan_gate", "write"], [failed("write", "retried")])),
    ...times(28, () => issueTurn(["plan_gate", "write"], [])),
  ];
  const folded = foldFailureCards([...errorLoopOn("plan_gate"), ...corrections(turns)]);
  assert.ok(
    folded.some((s) => s.kind === "self_correcting" && s.subjectKind === "workflow"),
    "half its self-corrections come from another tool",
  );
});

test("a tool's self-correcting card stays when it holds more than the error kinds", () => {
  const backtrack: IssueEvent = {
    plain: "backtracked",
    tool: "plan_gate",
    pattern: "backtrack",
    traceEventId: null,
  };
  const turns = [
    ...times(12, () =>
      issueTurn(["plan_gate", "write"], [failed("plan_gate", "retried"), backtrack]),
    ),
    ...times(28, () => issueTurn(["plan_gate", "write"], [])),
  ];
  const folded = foldFailureCards([...errorLoopOn("plan_gate"), ...corrections(turns)]);
  assert.ok(folded.some((s) => s.kind === "self_correcting" && s.subjectKind === "tool"));
});

test("without an error_loop, the tool's self-correcting card stays", () => {
  const turns = [
    ...times(12, () => issueTurn(["plan_gate"], [failed("plan_gate", "retried")])),
    ...times(28, () => issueTurn(["plan_gate"], [])),
  ];
  const cards = corrections(turns);
  const folded = foldFailureCards(cards);
  assert.ok(folded.some((s) => s.kind === "self_correcting" && s.subjectKind === "tool"));
  assert.equal(folded.length, cards.length - 1, "the task card repeats the tool card");
});
