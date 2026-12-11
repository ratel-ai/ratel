import type { Decision, DecisionTiming, FoundDecision } from "@/lib/ingest/decisions/decision";

/**
 * One session as a replay timeline (RC-144): each turn, then its model calls,
 * searches and tool calls in the order they happened, numbered from 1 across
 * the session. Pure: `load.ts` reads the rows.
 *
 * Each step says how much of it can still be shown (`coverage`): `content`
 * when the model call before it carried message text, `tokens_only` when the
 * call carried only counts, and `expired` once the step's source event was
 * pruned (`trace_events` keeps 30 days). The timeline itself holds ids,
 * counts and codes only, never text.
 *
 * A decision (`ingest/decisions`) is a step too, read from its span and not from the ledger. One
 * with no time of its own has no `at`, and `placed` says how its position was chosen.
 */

export type Coverage = "content" | "tokens_only" | "expired";
/** `retry`: the same target again after it failed. `loop`: the same target a third time in a turn, or a search after a tool call. */
export type StepMark = "retry" | "loop" | "abandoned";

export interface TimelineTurn {
  id: string;
  startedAt: Date;
  endedAt: Date;
  endedBy: string | null;
  abandoned: boolean | null;
  detour: boolean;
  reSearchCount: number;
  steps: TimelineLedgerStep[];
}

export interface TimelineLedgerStep {
  ordinal: number;
  kind: "search" | "invoke";
  traceEventId: string;
  occurredAt: Date;
  /** The step's `trace_events` row still exists. */
  eventPresent: boolean;
  targetType: string | null;
  targetId: string | null;
  outcome: string | null;
  tookMs: number | null;
  searchType: string | null;
  hitCount: number | null;
  hitIds: string[] | null;
}

export interface TimelineModelCall {
  eventId: string;
  turnId: string;
  occurredAt: Date;
  model: string | null;
  finishReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  costUsd: number | null;
  latencyMs: number | null;
  /** The call's payload carried message or system text. The text itself never leaves the database. */
  hasContent: boolean;
}

export interface TimelineSelfCorrection {
  turnId: string;
  kind: string;
  stepOrdinal: number | null;
}

export interface TimelineDecision {
  turnId: string;
  found: FoundDecision;
}

/** Why a decision stands where it does in its turn. */
export type DecisionPlace =
  /** Its span has a start. */
  | { by: "time" }
  /** Its attributes were on the step before it. */
  | { by: "step" }
  /** After a call of the tool that the project named: the last of `calls`. */
  | { by: "tool"; tool: string; calls: number }
  /** Nothing says where: the end of the turn. `tool` is the named tool that the turn did not call. */
  | { by: "turn_end"; tool: string | null };

export interface TimelineInput {
  sessionId: string;
  turns: readonly TimelineTurn[];
  modelCalls: readonly TimelineModelCall[];
  selfCorrections: readonly TimelineSelfCorrection[];
  /** Absent, none. */
  decisions?: readonly TimelineDecision[];
}

interface StepBase {
  /** 1-based position in the session: "step N". */
  index: number;
  turnId: string;
  /** 1-based turn number in the session. */
  turnIndex: number;
  at: string;
  coverage: Coverage;
  marks: StepMark[];
}

export type TimelineStep =
  | (StepBase & {
      kind: "turn";
      endedBy: string | null;
      abandoned: boolean | null;
      detour: boolean;
      reSearchCount: number;
    })
  | (StepBase & {
      kind: "model_call";
      eventId: string;
      model: string | null;
      finishReason: string | null;
      inputTokens: number | null;
      outputTokens: number | null;
      cachedTokens: number | null;
      costUsd: number | null;
      latencyMs: number | null;
    })
  | (StepBase & {
      kind: "search";
      ordinal: number;
      traceEventId: string;
      searchType: string | null;
      hitCount: number | null;
      hitIds: string[];
    })
  | (StepBase & {
      kind: "tool_call";
      ordinal: number;
      traceEventId: string;
      targetType: string | null;
      targetId: string | null;
      outcome: string | null;
      tookMs: number | null;
    })
  | DecisionStep;

export type DecisionStep = Omit<StepBase, "at" | "coverage"> & {
  kind: "decision";
  /** Null when the trace does not give its start. */
  at: string | null;
  /** A decision has counts and no text to keep. */
  coverage: null;
  spanId: string;
  decision: Decision;
  timing: DecisionTiming;
  placed: DecisionPlace;
  tookMs: number | null;
};

export interface SessionTimeline {
  sessionId: string;
  turnCount: number;
  steps: TimelineStep[];
  coverage: Record<Coverage, number>;
}

const LOOP_REPEATS = 3;
const SELF_CORRECTION_MARKS: Readonly<Record<string, StepMark>> = {
  retry_after_error: "retry",
  searched_again: "loop",
};

export function buildSessionTimeline(input: TimelineInput): SessionTimeline {
  const turns = [...input.turns].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id),
  );
  const callsByTurn = groupBy(input.modelCalls, (call) => call.turnId);
  const correctionsByTurn = groupBy(input.selfCorrections, (row) => row.turnId);
  const decisionsByTurn = groupBy(input.decisions ?? [], (decision) => decision.turnId);
  const steps: TimelineStep[] = [];
  turns.forEach((turn, i) => {
    const turnIndex = i + 1;
    const calls = [...(callsByTurn.get(turn.id) ?? [])].sort(
      (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
    );
    steps.push({
      kind: "turn",
      index: 0,
      turnId: turn.id,
      turnIndex,
      at: turn.startedAt.toISOString(),
      coverage: turnCoverage(turn, calls),
      marks: turn.abandoned ? ["abandoned"] : [],
      endedBy: turn.endedBy,
      abandoned: turn.abandoned,
      detour: turn.detour,
      reSearchCount: turn.reSearchCount,
    });
    const inTurn = turnSteps(turn, turnIndex, calls, correctionsByTurn.get(turn.id) ?? []);
    for (const { found } of decisionsByTurn.get(turn.id) ?? [])
      insertDecision(inTurn, found, { turnId: turn.id, turnIndex });
    steps.push(...inTurn);
  });
  steps.forEach((step, i) => (step.index = i + 1));
  const coverage: Record<Coverage, number> = { content: 0, tokens_only: 0, expired: 0 };
  for (const step of steps) if (step.coverage) coverage[step.coverage] += 1;
  return { sessionId: input.sessionId, turnCount: turns.length, steps, coverage };
}

/** A turn's model calls and ledger steps by time; a call at the same instant as a step comes first. */
function turnSteps(
  turn: TimelineTurn,
  turnIndex: number,
  calls: readonly TimelineModelCall[],
  corrections: readonly TimelineSelfCorrection[],
): TimelineStep[] {
  const ledger = [...turn.steps].sort((a, b) => a.ordinal - b.ordinal);
  const marks = ledgerMarks(ledger, corrections);
  const out: TimelineStep[] = [];
  let lastCall: TimelineModelCall | null = null;
  let c = 0;
  const pushCall = (call: TimelineModelCall) => {
    lastCall = call;
    out.push({
      kind: "model_call",
      index: 0,
      turnId: turn.id,
      turnIndex,
      at: call.occurredAt.toISOString(),
      coverage: call.hasContent ? "content" : "tokens_only",
      marks: [],
      eventId: call.eventId,
      model: call.model,
      finishReason: call.finishReason,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
      cachedTokens: call.cachedTokens,
      costUsd: call.costUsd,
      latencyMs: call.latencyMs,
    });
  };
  for (const step of ledger) {
    while (c < calls.length && calls[c]!.occurredAt.getTime() <= step.occurredAt.getTime())
      pushCall(calls[c++]!);
    const before = lastCall as TimelineModelCall | null;
    const base = {
      index: 0,
      turnId: turn.id,
      turnIndex,
      at: step.occurredAt.toISOString(),
      coverage: (!step.eventPresent
        ? "expired"
        : before?.hasContent
          ? "content"
          : "tokens_only") as Coverage,
      marks: marks.get(step.ordinal) ?? [],
    };
    if (step.kind === "search") {
      out.push({
        ...base,
        kind: "search",
        ordinal: step.ordinal,
        traceEventId: step.traceEventId,
        searchType: step.searchType,
        hitCount: step.hitCount,
        hitIds: step.hitIds ?? [],
      });
    } else {
      out.push({
        ...base,
        kind: "tool_call",
        ordinal: step.ordinal,
        traceEventId: step.traceEventId,
        targetType: step.targetType,
        targetId: step.targetId,
        outcome: step.outcome,
        tookMs: step.tookMs,
      });
    }
  }
  while (c < calls.length) pushCall(calls[c++]!);
  return out;
}

/** Puts one decision in its turn's steps, in place. The decisions come in start order. */
function insertDecision(
  steps: TimelineStep[],
  { spanId, decision, timing }: FoundDecision,
  turn: { turnId: string; turnIndex: number },
): void {
  const { after, placed } = placeOf(steps, timing);
  // The decisions already there came first.
  let index = after + 1;
  while (steps[index]?.kind === "decision" && placed.by !== "time") index += 1;
  steps.splice(index, 0, {
    kind: "decision",
    index: 0,
    ...turn,
    at: timing.reported ? timing.startedAt.toISOString() : null,
    coverage: null,
    marks: [],
    spanId,
    decision,
    timing,
    placed,
    tookMs: timing.durationMs,
  });
}

/** The step a decision follows (-1: none), and why. */
function placeOf(
  steps: readonly TimelineStep[],
  timing: DecisionTiming,
): { after: number; placed: DecisionPlace } {
  const startedBy = (time: Date) =>
    steps.findLastIndex((step) => step.at !== null && Date.parse(step.at) <= time.getTime());
  if (timing.reported) return { after: startedBy(timing.startedAt), placed: { by: "time" } };
  if (timing.carrier === "step")
    return { after: startedBy(timing.carrierStartedAt), placed: { by: "step" } };
  const tool = timing.afterTool;
  const isCall = (step: TimelineStep) => step.kind === "tool_call" && step.targetId === tool;
  const calls = tool === null ? 0 : steps.filter(isCall).length;
  if (tool === null || calls === 0)
    return { after: steps.length - 1, placed: { by: "turn_end", tool } };
  return { after: steps.findLastIndex(isCall), placed: { by: "tool", tool, calls } };
}

/** Retry and loop marks per step ordinal, from the step order and the detectors' self-corrections. */
function ledgerMarks(
  ledger: readonly TimelineLedgerStep[],
  corrections: readonly TimelineSelfCorrection[],
): Map<number, StepMark[]> {
  const out = new Map<number, StepMark[]>();
  const add = (ordinal: number, mark: StepMark) => {
    const list = out.get(ordinal) ?? [];
    if (!list.includes(mark)) list.push(mark);
    out.set(ordinal, list);
  };
  const lastOutcome = new Map<string, string | null>();
  const seen = new Map<string, number>();
  let invoked = false;
  for (const step of ledger) {
    if (step.kind === "search") {
      if (invoked) add(step.ordinal, "loop");
      continue;
    }
    invoked = true;
    if (!step.targetId) continue;
    const key = `${step.targetType ?? ""}:${step.targetId}`;
    if (lastOutcome.get(key) === "error") add(step.ordinal, "retry");
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count >= LOOP_REPEATS) add(step.ordinal, "loop");
    lastOutcome.set(key, step.outcome);
  }
  for (const row of corrections) {
    const mark = SELF_CORRECTION_MARKS[row.kind];
    if (mark && row.stepOrdinal !== null) add(row.stepOrdinal, mark);
  }
  return out;
}

function turnCoverage(turn: TimelineTurn, calls: readonly TimelineModelCall[]): Coverage {
  if (calls.some((call) => call.hasContent)) return "content";
  if (calls.length > 0 || turn.steps.some((step) => step.eventPresent)) return "tokens_only";
  return "expired";
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) out.set(key(row), [...(out.get(key(row)) ?? []), row]);
  return out;
}
