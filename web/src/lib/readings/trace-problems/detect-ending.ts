import { continuedRuns } from "@/lib/readings/trace-signals/signals/continued";
import {
  hasFinishReason,
  type ReasonedModelCall,
  runEndedEmpty,
  runEndedOnPendingTool,
} from "@/lib/readings/trace-signals/signals/cut-off";
import { callsByRun, type RunCalls } from "./detect-run";
import type { WindowFindings } from "./detect-window";
import type {
  ModelCall,
  ProblemInstance,
  ProblemMetric,
  RunSummary,
  SessionTimeline,
} from "./types";

/**
 * Two ways a run ends OK and gives the person nothing, read by the rules task
 * completion fails a task with, so the issue and the cause name the same runs:
 *
 * - `tool_pending`: the last model call asked for a tool that never started
 *   (`runEndedOnPendingTool`). Read only where some run of the window has a
 *   tool call: an agent that sends its model calls alone would always look
 *   pending. A run the session went on from at once is left out (`continuedRuns`).
 * - `empty_answer`: the last model call ended its turn by itself with no
 *   visible text (`runEndedEmpty`). A call that sent no output count is never
 *   read.
 *
 * A run with an error span is a failure of its own, read by the error issues.
 * A run a time limit cut is told as that (`time_limit_cut`), as task completion
 * tells it. Both rules read the last call's finish reason, so where no model
 * call reports one nothing is read, and the telemetry gap says so
 * (`capabilities.ts`). Pure.
 */

/** The single subject of each kind: one issue a project. */
export const ENDING_SUBJECT = "runs";

type EndingKind = "tool_pending" | "empty_answer";

const round = (value: number): number => Math.round(value * 10_000) / 10_000;

/** A model call as the ending rules read it: an output count that was not sent is null, never 0. */
const endingOf = (model: ModelCall): ReasonedModelCall => ({
  at: model.at,
  tookMs: model.tookMs ?? null,
  finishReason: model.finishReason ?? null,
  outputTokens: model.outputReported === false ? null : model.outputTokens,
  failed: model.failed === true,
  reasoningTokens: model.reasoningTokens ?? null,
});

/** The calls of a run as the two rules read them; null where none is its ending. */
export function endingKindOf(entry: RunCalls): EndingKind | null {
  const calls = entry.models.map(endingOf);
  if (
    runEndedOnPendingTool(
      calls,
      entry.calls.map((call) => call.at),
    )
  )
    return "tool_pending";
  return runEndedEmpty(calls) ? "empty_answer" : null;
}

/** Runs that ended on a tool call that never started, or on an empty answer, one occurrence a run. */
export function detectRunEndings(
  runs: readonly RunSummary[],
  timelines: readonly SessionTimeline[],
  /** Runs another issue already tells the ending of (a time limit). */
  told: ReadonlySet<string> = new Set(),
): WindowFindings {
  const byRun = callsByRun(timelines);
  const read = runs.flatMap((run) => {
    const entry = byRun.get(run.traceId);
    return entry?.models.some((model) => hasFinishReason(endingOf(model))) ? [{ run, entry }] : [];
  });
  const sendsTools = read.some(({ entry }) => entry.calls.length > 0);
  const continued = continuedRuns(
    runs.flatMap((run) => {
      const sessionId = byRun.get(run.traceId)?.sessionId;
      return sessionId === undefined
        ? []
        : [{ runId: run.traceId, sessionId, at: run.at, endAt: run.at + run.durationMs }];
    }),
  );
  const found = read.flatMap(({ run, entry }) => {
    if (run.failed || told.has(run.traceId)) return [];
    const kind = endingKindOf(entry);
    if (kind === null) return [];
    if (kind === "tool_pending" && (!sendsTools || continued.has(run.traceId))) return [];
    return [{ run, entry, kind }];
  });

  const instances = found.map(({ run, entry, kind }): ProblemInstance => {
    const calls = [...entry.calls].sort((a, b) => a.at - b.at);
    return {
      kind,
      subjectKey: ENDING_SUBJECT,
      toolIds: [],
      sessionId: entry.sessionId,
      traceId: run.traceId,
      startAt: run.at,
      // Some agents close the run's own span at once and go on calling: it ends at its last call.
      endAt: Math.max(
        run.at + run.durationMs,
        ...entry.models.map((model) => model.at + (model.tookMs ?? 0)),
        ...calls.map((call) => call.at + (call.tookMs ?? 0)),
      ),
      calls: calls.length,
      toolMs: calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
      argsBytes: calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
      eventId: calls.at(-1)?.eventId ?? run.traceId,
      eventIds: calls.map((call) => call.eventId),
      costUsd: null,
      tokens: 0,
      metrics: { runMs: run.durationMs },
    };
  });

  const facts = new Map<string, Record<string, ProblemMetric>>();
  for (const kind of ["tool_pending", "empty_answer"] as const) {
    const own = found.filter((one) => one.kind === kind);
    if (own.length === 0) continue;
    const reasoned = own.filter(({ entry }) => lastOutput(entry) > 0).length;
    facts.set(`${kind}:${ENDING_SUBJECT}`, {
      runs: read.length,
      endedRuns: own.length,
      endedRate: round(own.length / read.length),
      lostMs: own.reduce((total, one) => total + one.run.durationMs, 0),
      scopeSessions: new Set(read.map((one) => one.entry.sessionId)).size,
      // Of the empty answers, those whose last call wrote only reasoning.
      ...(kind === "empty_answer" ? { reasoningOnlyRuns: reasoned } : {}),
    });
  }
  return { instances, facts };
}

const lastOutput = (entry: RunCalls): number =>
  [...entry.models].sort((a, b) => a.at - b.at).at(-1)?.outputTokens ?? 0;
