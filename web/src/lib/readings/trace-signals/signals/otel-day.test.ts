import assert from "node:assert/strict";
import { test } from "node:test";
import { reportedOutcomeOf } from "@/lib/ingest/otlp/derive-agent-runs";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import type { StepDraft } from "@/lib/ledger/types";
import {
  addOtelDays,
  NO_OTEL_EXTRAS,
  otelDayOf,
  otelTurnExtras,
} from "@/lib/readings/trace-signals/signals/otel-day";
import { buildOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts";
import { call, otelWorld, trace } from "@/lib/readings/trace-signals/signals/otel-test-fixtures";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { readOtelTile } from "@/lib/views/health/signals/otel-metrics";

/** One OTLP turn with these calls, plus its `invoke_agent` root as an agent step when `run` is set. */
function runTurn(calls: Parameters<typeof trace>[0], run?: StepDraft["outcome"]): SignalTurn {
  const [turn] = otelWorld([trace(calls)]).turns;
  if (!turn || run === undefined) return turn!;
  const first = turn.steps[0]!;
  const agent: StepDraft = {
    ...first,
    ordinal: 0,
    kind: "agent",
    eventType: AGENT_RUN_EVENT_TYPE,
    targetType: null,
    targetId: "support-agent",
    outcome: run,
  };
  return { ...turn, steps: [agent, ...turn.steps] };
}

test("a run whose root span failed is not completed, even when every tool call worked", () => {
  const day = otelDayOf(runTurn([call("search"), call("reply")], "error"));
  assert.equal(day.completed, 0);
  assert.equal(otelDayOf(runTurn([call("search"), call("reply")], "ok")).completed, 1);
});

test("a run the customer reported as completed is completed, even when a tool call failed last", () => {
  const turn = runTurn([call("search"), call("reply", { error: "timeout" })], "ok");
  assert.equal(otelDayOf(turn).completed, 0, "without a report the failed last call decides");
  const reported = otelDayOf(turn, { ...NO_OTEL_EXTRAS, reportedOutcome: "completed" });
  assert.equal(reported.completed, 1);
  const failed = otelDayOf(runTurn([call("search")], "ok"), {
    ...NO_OTEL_EXTRAS,
    reportedOutcome: "failed",
  });
  assert.equal(failed.completed, 0, "a reported failure wins over calls that all worked");
});

test("a run reported as stopped is neither completed nor failed, and leaves the tile's base", () => {
  const stopped = otelDayOf(runTurn([call("search")], "ok"), {
    ...NO_OTEL_EXTRAS,
    reportedOutcome: "stopped",
  });
  assert.equal(stopped.completed, 0);
  assert.equal(stopped.stopped, 1);
  const done = otelDayOf(runTurn([call("search")], "ok"));
  const day = addOtelDays(stopped, done)!;
  assert.equal(day.turns, 2);
  assert.equal(day.stopped, 1);
  const tile = readOtelTile("completed", { otel: day } as Parameters<typeof readOtelTile>[1]);
  assert.equal(tile.value, 1, "1 of the 1 run that ended completed");
  assert.equal(tile.n, 1);
});

test("the reported outcome reaches the turn's extras from its agent run row", () => {
  const [turn] = otelWorld([trace([call("search")])]).turns;
  const traceId = turn!.turnKey!.slice("otlp:".length);
  const facts = buildOtelFacts([
    {
      id: "run-1",
      type: AGENT_RUN_EVENT_TYPE,
      traceId,
      errorType: null,
      resultEmpty: null,
      argHash: null,
      inputTokens: null,
      outputTokens: null,
      menu: null,
      reportedOutcome: "stopped",
    },
  ]);
  assert.equal(otelTurnExtras(turn!, facts).reportedOutcome, "stopped");
  assert.equal(otelTurnExtras(turn!, facts).roundTrips, null, "a run row is no model call");
});

test("the reported outcome is read from ratel.run.outcome, then agent.turn.outcome", () => {
  const span = (attributes: Record<string, string>) => ({ attributes });
  assert.equal(reportedOutcomeOf(span({ "ratel.run.outcome": "Completed" })), "completed");
  assert.equal(reportedOutcomeOf(span({ "agent.turn.outcome": "failed" })), "failed");
  assert.equal(reportedOutcomeOf(span({ "ratel.run.outcome": "cancelled" })), "stopped");
  assert.equal(
    reportedOutcomeOf(span({ "ratel.run.outcome": "error", "agent.turn.outcome": "completed" })),
    "failed",
  );
  assert.equal(reportedOutcomeOf(span({ "ratel.run.outcome": "maybe" })), null);
  assert.equal(reportedOutcomeOf(span({})), null);
});

test("a cut-off run is aborted unless the customer reported how it ended", () => {
  const turn = runTurn([call("search")], "ok");
  const cut = otelDayOf(turn, { ...NO_OTEL_EXTRAS, aborted: true });
  assert.equal(cut.completed, 0);
  assert.equal(cut.aborted, 1);
  const reported = otelDayOf(turn, {
    ...NO_OTEL_EXTRAS,
    aborted: true,
    reportedOutcome: "completed",
  });
  assert.equal(reported.completed, 1, "the customer's word wins");
  assert.equal(reported.aborted, 0);
});

test("unifiedRunStatus: a failed last tool call the run recovered from no longer fails it", () => {
  const turn = runTurn([call("search"), call("reply", { error: "timeout" })], "ok");
  const unified = { ...NO_OTEL_EXTRAS, unifiedRunStatus: true };
  assert.equal(otelDayOf(turn).completed, 0, "off: the failed last tool call fails the run");
  assert.equal(otelDayOf(turn, unified).completed, 1);
});

test("unifiedRunStatus: a failed last model call or a failed root fails the run", () => {
  const turn = runTurn([call("search"), call("reply")]);
  const unified = { ...NO_OTEL_EXTRAS, unifiedRunStatus: true };
  assert.equal(otelDayOf(turn, unified).completed, 1);
  assert.equal(otelDayOf(turn, { ...unified, lastModelCallFailed: true }).completed, 0);
  assert.equal(otelDayOf(turn, { ...unified, runFailed: true }).completed, 0);
  assert.equal(
    otelDayOf(turn, { ...NO_OTEL_EXTRAS, lastModelCallFailed: true }).completed,
    1,
    "off",
  );
});

test("unifiedRunStatus: an aborted run stays aborted, a stopped one stopped", () => {
  const turn = runTurn([call("search")]);
  const unified = { ...NO_OTEL_EXTRAS, unifiedRunStatus: true };
  assert.equal(otelDayOf(turn, { ...unified, aborted: true }).aborted, 1);
  assert.equal(otelDayOf(turn, { ...unified, reportedOutcome: "stopped" }).stopped, 1);
});

test("the last model call's failure reaches the turn's extras from the facts", () => {
  const [turn] = otelWorld([trace([call("search")])]).turns;
  const traceId = turn!.turnKey!.slice("otlp:".length);
  const row = (id: string, errorType: string | null) => ({
    id,
    type: "otlp_model_call",
    traceId,
    errorType,
    resultEmpty: null,
    argHash: null,
    inputTokens: 10,
    outputTokens: 5,
    menu: null,
    finishReason: "stop",
  });
  const failedLast = buildOtelFacts([row("m1", null), row("m2", "rate_limit")]);
  assert.equal(otelTurnExtras(turn!, failedLast).lastModelCallFailed, true);
  const retried = buildOtelFacts([row("m1", "rate_limit"), row("m2", null)]);
  assert.equal(otelTurnExtras(turn!, retried).lastModelCallFailed, undefined);
});
