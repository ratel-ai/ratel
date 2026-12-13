import type { ReportedOutcome } from "@/lib/ingest/otlp/derive-agent-runs";
import {
  type OtelFacts,
  type OtelTraceFact,
  otelTraceIdOf,
} from "@/lib/readings/trace-signals/signals/otel-facts";
import { runStatusOf } from "@/lib/readings/trace-signals/signals/run-outcome";
import {
  classifyOtelTurnShape,
  isInvoke,
  turnWaste,
} from "@/lib/readings/trace-signals/signals/turn-facts";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { OTEL_TURN_SHAPE_KINDS, type OtelTurnShapeKind } from "@/lib/readings/trace-signals/view";

/**
 * The daily counts behind the OpenTelemetry band and shapes, kept beside a
 * day's SDK counts (`DayBucket.otel`) and only on days that had such turns,
 * so an SDK project's stored buckets are exactly what they were. A turn
 * counts here when it is told in the OpenTelemetry vocabulary
 * (`usesOtelShapes`): an OTLP-lane turn that called a tool and never searched.
 * Counts only; no ids, no text.
 */

export type OtelShapeCounts = Record<OtelTurnShapeKind, number>;

export interface OtelDay {
  /** Runs that called a tool. */
  turns: number;
  /** ...that completed ({@link completedOf}). */
  completed: number;
  /**
   * ...that the customer reported as stopped: neither completed nor failed,
   * so out of the Completed tile's base. Absent on days stored before it.
   */
  stopped?: number;
  /**
   * ...whose last model call was cut off (`modelCallCutOff`), so the agent
   * gave no answer, and the customer reported no outcome. Absent on days
   * stored before it was counted.
   */
  aborted?: number;
  calls: number;
  failedCalls: number;
  /** Repeats and retries of the same tool (the "Wasted calls" tile). */
  wasted: number;
  /** Runs whose model calls were sent, and how many model calls they made. */
  roundTripTurns: number;
  roundTrips: number;
  shapes: OtelShapeCounts;
  /** Runs whose tool results were captured (content capture on). */
  resultTurns: number;
  /** Runs whose model calls carried the tool menu (tool definitions on). */
  menuTurns: number;
  /** Runs that carried a conversation id of their own, not just the trace id. */
  sessionTurns: number;
}

/**
 * The day's runs with no tool call (`isToollessRun`): an agent or a workflow of model calls and
 * plain steps. Kept beside {@link OtelDay}, which counts the runs that called a tool, so no
 * figure of those runs changes. Stored with every reading; the pages read it only with the
 * `toollessRunHealth` switch on (`toolless-run-health.ts`). Counts only; no ids, no text.
 */
export interface ToollessDay {
  runs: number;
  /** ...that completed ({@link completedOf}, the rule of the runs with tool calls). */
  completed: number;
  /** ...that the customer reported as stopped: out of the Completed tile's base. */
  stopped: number;
  /** ...whose last model call was cut off, with no reported outcome. */
  aborted: number;
}

/** What OpenTelemetry recorded about one turn beyond its steps. */
export interface OtelTurnExtras {
  /** Model calls in the turn's trace; null when none were sent. */
  roundTrips: number | null;
  resultsCaptured: boolean;
  menuCaptured: boolean;
  hasSession: boolean;
  /** How the customer's code said the run ended, when it said (`OtelTraceFact.reportedOutcome`). */
  reportedOutcome?: ReportedOutcome | null;
  /** The turn's last model call was cut off; false when its model calls were not sent. */
  aborted: boolean;
  /** The run's root span errored, or its `ratel.run.outcome` says it failed. Optional: absent reads as false. */
  runFailed?: boolean;
  /**
   * The turn's last step failed (`lastStepFailedOf`): the latest of its model calls and tool
   * calls. Optional: absent reads as false.
   */
  lastStepFailed?: boolean;
}

export const NO_OTEL_EXTRAS: OtelTurnExtras = Object.freeze({
  roundTrips: null,
  resultsCaptured: false,
  menuCaptured: false,
  hasSession: false,
  aborted: false,
});

/**
 * How a run ended for the Completed tile, by the one failed-run rule (`runStatusOf`, RP-1797,
 * FCI-40, FCI-73): the run failed when its root span failed, the customer reported it failed, or
 * its last step (the latest model call or tool call) failed. A failed step the agent recovered
 * from leaves the run completed. `stopped` is neither completed nor failed; a cut-off
 * last model call is `aborted` (no answer, so not completed).
 */
export function completedOf(
  reported: ReportedOutcome | null | undefined,
  aborted = false,
  /**
   * The trace's root span errored or its `ratel.run.outcome` said it failed, read from
   * `otel_spans` (RTL-410).
   */
  rootFailed = false,
  /** The run's last step ended with an error status (`lastStepFailedOf`). */
  lastStepFailed = false,
): "completed" | "failed" | "stopped" | "aborted" {
  const end = runStatusOf({
    hasRoot: true,
    rootFailed,
    reported: reported ?? null,
    lastStepFailed,
    lastModelCallCutOff: aborted,
  });
  return end === "incomplete" ? "completed" : end;
}

export function emptyOtelShapes(): OtelShapeCounts {
  return {
    otel_direct: 0,
    otel_chain: 0,
    otel_retry: 0,
    otel_switched: 0,
    otel_failed: 0,
    otel_aborted: 0,
  };
}

export function emptyOtelDay(): OtelDay {
  return {
    turns: 0,
    completed: 0,
    aborted: 0,
    calls: 0,
    failedCalls: 0,
    wasted: 0,
    roundTripTurns: 0,
    roundTrips: 0,
    shapes: emptyOtelShapes(),
    resultTurns: 0,
    menuTurns: 0,
    sessionTurns: 0,
  };
}

/** The extras of one turn, read from the facts ingest recorded beside the ledger. */
export function otelTurnExtras(
  turn: Pick<SignalTurn, "steps" | "lane" | "turnKey" | "sessionId">,
  facts: OtelFacts | null,
): OtelTurnExtras {
  const traceId = otelTraceIdOf(turn);
  const hasSession = traceId !== null && turn.sessionId !== traceId;
  if (!facts) {
    return lastStepFailedOf(turn, undefined)
      ? { ...NO_OTEL_EXTRAS, hasSession, lastStepFailed: true }
      : { ...NO_OTEL_EXTRAS, hasSession };
  }
  const trace = traceId ? facts.traces.get(traceId) : undefined;
  const resultsCaptured = turn.steps
    .filter(isInvoke)
    .some((step) => (facts.stepFacts.get(step.traceEventId)?.resultEmpty ?? null) !== null);
  const runFailed = traceId ? (facts.roots?.get(traceId)?.failed ?? false) : false;
  return {
    ...(lastStepFailedOf(turn, trace) ? { lastStepFailed: true } : {}),
    roundTrips: trace && trace.modelCalls > 0 ? trace.modelCalls : null,
    resultsCaptured,
    menuCaptured: (trace?.menuCalls ?? 0) > 0,
    hasSession,
    ...(trace?.reportedOutcome ? { reportedOutcome: trace.reportedOutcome } : {}),
    aborted: trace?.aborted ?? false,
    ...(runFailed ? { runFailed } : {}),
  };
}

/** How a turn's run ended, from its steps and the facts ingest recorded beside them. */
function endOf(extras: OtelTurnExtras) {
  return completedOf(
    extras.reportedOutcome,
    extras.aborted,
    extras.runFailed,
    extras.lastStepFailed,
  );
}

/**
 * Whether a turn's last step failed (FCI-73): the latest of its tool calls (the ledger's steps)
 * and its model calls (the facts). When the facts do not say when the last model call was, the
 * model call counts as last: an agent's run ends on its answer. With no model call, the last tool
 * call decides, so an OpenTelemetry run of tool spans alone fails when its last tool call failed.
 */
export function lastStepFailedOf(
  turn: Pick<SignalTurn, "steps">,
  trace:
    | Partial<Pick<OtelTraceFact, "modelCalls" | "lastModelCallFailed" | "lastModelCallAt">>
    | undefined,
): boolean {
  const lastCall = turn.steps.filter(isInvoke).at(-1);
  const modelLast =
    trace !== undefined &&
    (trace.modelCalls ?? 0) > 0 &&
    (lastCall === undefined ||
      trace.lastModelCallAt === undefined ||
      trace.lastModelCallAt >= lastCall.occurredAt.getTime());
  if (modelLast) return trace?.lastModelCallFailed ?? false;
  return lastCall?.outcome === "error";
}

/** One run with no tool call (`isToollessRun`), as its day counts it. */
export function toollessDayOf(
  turn: Pick<SignalTurn, "steps">,
  extras: OtelTurnExtras = NO_OTEL_EXTRAS,
): ToollessDay {
  const ended = endOf(extras);
  return {
    runs: 1,
    completed: ended === "completed" ? 1 : 0,
    stopped: ended === "stopped" ? 1 : 0,
    aborted: ended === "aborted" ? 1 : 0,
  };
}

/** One turn's contribution, for a turn told in the OpenTelemetry vocabulary. */
export function otelDayOf(
  turn: Pick<SignalTurn, "steps">,
  extras: OtelTurnExtras = NO_OTEL_EXTRAS,
): OtelDay {
  const calls = turn.steps.filter(isInvoke);
  const shape = classifyOtelTurnShape(turn, extras.aborted);
  const waste = turnWaste(turn, 0);
  const failed = calls.filter((call) => call.outcome === "error").length;
  const ended = endOf(extras);
  return {
    turns: 1,
    completed: ended === "completed" ? 1 : 0,
    ...(ended === "stopped" ? { stopped: 1 } : {}),
    aborted: ended === "aborted" ? 1 : 0,
    calls: calls.length,
    failedCalls: failed,
    wasted: waste.repeats + waste.retries,
    roundTripTurns: extras.roundTrips === null ? 0 : 1,
    roundTrips: extras.roundTrips ?? 0,
    shapes: shape === null ? emptyOtelShapes() : { ...emptyOtelShapes(), [shape]: 1 },
    resultTurns: extras.resultsCaptured ? 1 : 0,
    menuTurns: extras.menuCaptured ? 1 : 0,
    sessionTurns: extras.hasSession ? 1 : 0,
  };
}

/** Two days added together; absent on both sides stays absent. */
export function addOtelDays(
  left: OtelDay | undefined,
  right: OtelDay | undefined,
): OtelDay | undefined {
  if (!left) return right ? { ...right, shapes: { ...right.shapes } } : undefined;
  if (!right) return { ...left, shapes: { ...left.shapes } };
  const shapes = Object.fromEntries(
    OTEL_TURN_SHAPE_KINDS.map((kind) => [
      kind,
      (left.shapes[kind] ?? 0) + (right.shapes[kind] ?? 0),
    ]),
  ) as OtelShapeCounts;
  return {
    turns: left.turns + right.turns,
    completed: left.completed + right.completed,
    ...((left.stopped ?? 0) + (right.stopped ?? 0) > 0
      ? { stopped: (left.stopped ?? 0) + (right.stopped ?? 0) }
      : {}),
    aborted: (left.aborted ?? 0) + (right.aborted ?? 0),
    calls: left.calls + right.calls,
    failedCalls: left.failedCalls + right.failedCalls,
    wasted: left.wasted + right.wasted,
    roundTripTurns: left.roundTripTurns + right.roundTripTurns,
    roundTrips: left.roundTrips + right.roundTrips,
    shapes,
    resultTurns: left.resultTurns + right.resultTurns,
    menuTurns: left.menuTurns + right.menuTurns,
    sessionTurns: left.sessionTurns + right.sessionTurns,
  };
}

/** Two days of runs with no tool call added together; absent on both sides stays absent. */
export function addToollessDays(
  left: ToollessDay | undefined,
  right: ToollessDay | undefined,
): ToollessDay | undefined {
  if (!left || !right) return left ?? right;
  return {
    runs: left.runs + right.runs,
    completed: left.completed + right.completed,
    stopped: left.stopped + right.stopped,
    aborted: left.aborted + right.aborted,
  };
}
