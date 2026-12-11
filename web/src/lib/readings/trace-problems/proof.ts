import { causeFromMetrics, withoutCauseSentence } from "./cause-copy";
import type { Cause } from "./contrast";
import { routeModels, runCost } from "./copy";
import { CHAIN_MIN_CALLS, CHAIN_MIN_SHARE, SAME_ARGS_MIN_RUNS } from "./fixed-steps";
import {
  ROUTE_ERRORS_MARGIN,
  ROUTE_MIN_RUNS,
  ROUTE_MIN_SAVING_SHARE,
  ROUTE_RATE_MARGIN,
  stepsMargin,
} from "./model-route";
import type { Problem, ProblemMetric } from "./types";

/**
 * Whether a fix can be shown: only a fix whose result the traces can prove.
 * Two things must hold, both read from the project's own traces:
 *
 * - before: the fixed state already exists there and works. The same tool in
 *   another harness doing the same share of the work, the same tool before the
 *   day it changed, its calls in sessions where the agent did the step first,
 *   its calls that kept to the limit its error names, or the next call after
 *   the error, with the arguments corrected, the units without the cause a
 *   contrast found (`contrast.ts`), a failure the tool does mark as one, or a
 *   model call whose decision is the same every time (`fixed-steps.ts`), or
 *   the same task already running on the other model (`model-route.ts`);
 * - after: a number the fix moves, read again once it ships (the issue's target).
 *
 * A fix without both is not shown as a fix: its issue is listed to investigate.
 * Pure, from the issue's stored metrics, so the page, Fixes and the stored
 * issues decide the same way.
 */

export const PROOF_KINDS = [
  "other_segment",
  "before_change",
  "step_first",
  "limit_kept",
  "corrected_call",
  "first_answer",
  "without_cause",
  "marked_failure",
  "fixed_decision",
  "same_task_other_model",
  "never_worked",
] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

export interface FixProof {
  kind: ProofKind;
  /** Where the fixed state already works, with its numbers. */
  text: string;
}

/** The least units a contrast's control needs: the side without the cause. */
export const CONTROL_MIN_RUNS = 20;
/** Without the cause, the issue happens at most this fraction as often as with it. */
export const CONTROL_MAX_RATE_SHARE = 1 / 3;
/** A marked failure is retried at least this many times as often as a hidden one. */
export const MARKED_RETRY_FACTOR = 2;
/** The least calls a control needs to stand on. */
export const PROOF_MIN_CALLS = 10;
/** A segment's control is the same work only while the tool's share of each side's calls is within this factor. */
export const SAME_WORK_FACTOR = 2;
/** A segment without tools that make up more than this share of the others' calls does other work with the ones it has. */
export const MISSING_TOOLS_SHARE = 0.1;
/** Most failures turned down at once, and most followed by a call that worked: the error corrects the arguments. */
const MOSTLY = 0.5;

const num = (value: ProblemMetric | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const has = (value: ProblemMetric | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const pct = (share: number): string => {
  const value = share * 100;
  return value > 0 && value < 1
    ? `${(Math.round(value * 10) / 10).toLocaleString("en-US")}%`
    : `${Math.round(value)}%`;
};
const size = (bytes: number): string =>
  bytes >= 1_000_000
    ? `${(Math.round(bytes / 100_000) / 10).toLocaleString("en-US")} MB`
    : bytes >= 1_000
      ? `${count(bytes / 1_000)} KB`
      : `${count(bytes)} bytes`;
const day = (at: number): string =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Whether two shares of work are near enough to be the same kind of work. */
function sameWork(a: number, b: number): boolean {
  if (a <= 0 || b <= 0) return false;
  return Math.max(a, b) / Math.min(a, b) <= SAME_WORK_FACTOR;
}

/**
 * The control of a cause found by contrast: the units without the cause, where
 * the issue is rare. The fix takes the cause away, so they are the fixed state.
 */
function withoutCause(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics">,
  cause: Cause,
): FixProof | null {
  if (!controlHolds(cause)) return null;
  return { kind: "without_cause", text: withoutCauseSentence(problem, cause) };
}

/** Whether a cause's control can stand as the fixed state: enough units without the cause, where the issue is rare. */
export function controlHolds(cause: Cause): boolean {
  const { with: withIt, without } = cause;
  if (without.runs < CONTROL_MIN_RUNS || withIt.runs <= 0 || withIt.hit <= 0) return false;
  return without.hit / without.runs <= (CONTROL_MAX_RATE_SHARE * withIt.hit) / withIt.runs;
}

/**
 * A Hypothesis, or an error listed to look at: nothing names its cause, so nothing proves a fix,
 * whatever counts it carries. A stored issue keeps its tier in its metrics.
 */
function unproven(problem: Pick<Problem, "metrics"> & Partial<Pick<Problem, "tier">>): boolean {
  return (
    (problem.tier ?? problem.metrics.tier) === "hypothesis" || problem.metrics.lookAt === true
  );
}

/**
 * The proof of a fix named from an issue's cause (`views/fixes/cause-fixes.ts`):
 * the control of the contrast that found the cause, or, for an error hidden in
 * an ok result, what the agent does after a failure that is marked as one.
 * "Ended without an answer" is read here only: its Panel shows what it showed.
 */
export function causeProof(
  problem: Pick<Problem, "kind" | "toolIds" | "metrics"> & Partial<Pick<Problem, "cause" | "tier">>,
): FixProof | null {
  if (unproven(problem)) return null;
  const m = problem.metrics;
  const tool = problem.toolIds[0] ?? "the tool";
  switch (problem.kind) {
    case "answer_truncated":
    case "context_growth":
    case "run_no_answer": {
      // Named from a cause: the units without it are where the issue does not happen.
      const cause =
        (problem.kind === "run_no_answer" ? null : problem.cause?.cause) ??
        causeFromMetrics(problem.kind, m);
      return cause ? withoutCause(problem, cause) : null;
    }
    case "hidden_error": {
      // A failure marked as one is seen: the agent calls again. The tool's own marked failures, else the project's.
      const own = num(m.markedFailures) >= PROOF_MIN_CALLS;
      const failures = own ? num(m.markedFailures) : num(m.projectMarkedFailures);
      const retried = own ? num(m.markedRetried) : num(m.projectMarkedRetried);
      const hidden = num(m.hiddenCalls);
      if (failures < PROOF_MIN_CALLS || hidden <= 0 || retried <= 0) return null;
      if (!(retried / failures >= (MARKED_RETRY_FACTOR * num(m.retried)) / hidden)) return null;
      return {
        kind: "marked_failure",
        text: `When ${own ? tool : "a tool of this project"} reports a failure as an error, the agent calls it again at once ${count(retried)} of ${count(failures)} times; after an error hidden in an ok result, ${count(num(m.retried))} of ${count(hidden)}.`,
      };
    }
    case "costlier_model": {
      // The fixed state is the task on the cheaper model: enough runs, cheaper, and no worse at the upper end of each range.
      const { model, cheaper } = routeModels(m);
      if (num(m.cheaperRuns) < ROUTE_MIN_RUNS || num(m.modelRuns) < ROUTE_MIN_RUNS) return null;
      if (!(num(m.savingShare) >= ROUTE_MIN_SAVING_SHARE)) return null;
      if (![m.failedUpper, m.noAnswerUpper, m.toolErrorsUpper, m.stepsUpper].every(has))
        return null;
      if (num(m.failedUpper) > ROUTE_RATE_MARGIN || num(m.noAnswerUpper) > ROUTE_RATE_MARGIN)
        return null;
      if (num(m.toolErrorsUpper) > ROUTE_ERRORS_MARGIN) return null;
      if (num(m.stepsUpper) > stepsMargin(num(m.stepsPerRun))) return null;
      return {
        kind: "same_task_other_model",
        text: `The same task ran ${count(num(m.cheaperRuns))} times on ${cheaper} at ${runCost(num(m.cheaperCostPerRun))} a run, against ${runCost(num(m.costPerRun))}: ${count(num(m.cheaperFailedRuns))} failed and ${count(num(m.cheaperNoAnswerRuns))} ended without an answer (${model}: ${count(num(m.failedRuns))} and ${count(num(m.noAnswerRuns))} of ${count(num(m.modelRuns))}), with ${num(m.cheaperToolErrorsPerRun)} tool errors and ${num(m.cheaperStepsPerRun)} model calls a run (${num(m.toolErrorsPerRun)} and ${num(m.stepsPerRun)}).`,
      };
    }
    case "fixed_call": {
      // The model chooses neither the runs nor the arguments: the call it makes is already fixed.
      if (m.fixedDecision !== true || num(m.scopeFixedRuns) < SAME_ARGS_MIN_RUNS) return null;
      const scope = typeof m.scopeSegment === "string" ? `In ${m.scopeSegment}` : "In this project";
      return {
        kind: "fixed_decision",
        text: `${scope}, ${count(num(m.scopeFixedRuns))} of ${count(num(m.scopeRuns))} runs make this one call of ${tool}, and ${count(num(m.sameArgsRuns))} of ${count(num(m.hashedRuns))} send it the same arguments.`,
      };
    }
    case "chained_calls": {
      // The call after the first tool is the same nearly every time, in both halves of the window.
      const second = problem.toolIds[1];
      if (!second || num(m.firstCalls) < CHAIN_MIN_CALLS) return null;
      if (
        [m.chainedShare, m.firstHalfShare, m.secondHalfShare].some(
          (share) => num(share) < CHAIN_MIN_SHARE,
        )
      )
        return null;
      const args =
        m.secondFixedArgs === true
          ? ` ${second} was sent the same arguments ${count(num(m.secondSameArgs))} of ${count(num(m.secondHashed))} times.`
          : "";
      return {
        kind: "fixed_decision",
        text: `After ${tool} worked, the next call was ${second} in ${count(num(m.chainedCalls))} of ${count(num(m.firstCalls))} calls, with one model call between them: ${pct(num(m.firstHalfShare))} in the first half of the window, ${pct(num(m.secondHalfShare))} in the second.${args}`,
      };
    }
    case "repeated_call":
      // Read with coverage: a call sent again after the same call had returned. The agent already had the result.
      return num(m.sameArgsAfterAnswer) > 0 && has(m.laterRunRepeats)
        ? { kind: "first_answer", text: firstAnswerText(m) }
        : null;
    case "never_works": {
      // The waste is proven by itself: no call of the tool did what it was called for.
      const failures = num(m.failures);
      if (failures <= 0 || num(m.toolCalls) !== failures) return null;
      return {
        kind: "never_worked",
        text: `No call of ${tool} worked: 0 of ${count(failures)} calls, over ${count(num(m.failedDays))} ${num(m.failedDays) === 1 ? "day" : "days"}. Removing it loses nothing the agent got from it.`,
      };
    }
    default:
      return null;
  }
}

/**
 * Where the first call had answered. Read with coverage, the repeats say
 * whether they came in the same run or a later run of the session; without
 * it, as before.
 */
function firstAnswerText(m: Readonly<Record<string, ProblemMetric>>): string {
  if (typeof m.laterRunRepeats !== "number" || typeof m.sameArgsAfterAnswer !== "number")
    return "The first call with the same arguments had already returned, in the same run.";
  const after = m.sameArgsAfterAnswer;
  const later = m.laterRunRepeats;
  const where =
    later === 0
      ? "in the same run"
      : later >= after
        ? "in an earlier run of the same session"
        : `in the same run, or in an earlier run of the session for ${count(later)} of them`;
  return `${count(after)} ${after === 1 ? "call was" : "calls were"} sent with the same arguments after the first call had returned, ${where}.`;
}

/** The proof of a fix's result in the traces, or null: then it is not shown as a fix. */
export function fixProof(
  problem: Pick<Problem, "kind" | "toolIds" | "calls" | "metrics" | "hint" | "error"> &
    Partial<Pick<Problem, "cause" | "tier">>,
): FixProof | null {
  if (unproven(problem)) return null;
  const m = problem.metrics;
  const tool = problem.toolIds[0] ?? "the tool";
  switch (problem.kind) {
    case "segment_outlier": {
      const segment = String(m.segment);
      // Its failed calls turned down at once, and its next call worked: the corrected arguments work in this very harness.
      const failures = num(m.segmentFailures);
      if (
        failures >= PROOF_MIN_CALLS &&
        num(m.fastRejectShare) >= MOSTLY &&
        num(m.nextWorked) >= MOSTLY * failures
      ) {
        return {
          kind: "corrected_call",
          text: `In ${segment}, ${pct(num(m.fastRejectShare))} of ${tool}'s failures were turned down at once, and its next call worked ${count(num(m.nextWorked))} of ${count(failures)} times: the corrected arguments work.`,
        };
      }
      // Another harness is a control only for the same work: the same tools, and the tool's share of them alike.
      if (
        num(m.otherCalls) < PROOF_MIN_CALLS ||
        num(m.missingToolsShare) > MISSING_TOOLS_SHARE ||
        !sameWork(num(m.toolShare), num(m.otherToolShare))
      )
        return null;
      return {
        kind: "other_segment",
        text: `In ${String(m.otherSegments)}, with the same tools, ${tool} fails ${pct(num(m.otherRate))} of ${count(num(m.otherCalls))} calls.`,
      };
    }
    case "change_point":
      if (num(m.beforeCalls) < PROOF_MIN_CALLS) return null;
      return m.measure === "latency"
        ? {
            kind: "before_change",
            text: `Before ${day(num(m.since))}, the session waited ${count(num(m.before))} ms on ${tool} at the median, over ${count(num(m.beforeCalls))} calls.`,
          }
        : {
            kind: "before_change",
            text: `Before ${day(num(m.since))}, ${tool} failed ${pct(num(m.before))} of ${count(num(m.beforeCalls))} calls.`,
          };
    case "recovery_path": {
      // Sessions where the agent did the step first: the fix, already happening.
      const withCalls = num(m.stepFirstCalls);
      if (withCalls < PROOF_MIN_CALLS || num(m.withoutStepCalls) < PROOF_MIN_CALLS) return null;
      if (!(num(m.stepFirstRate) <= num(m.withoutStepRate) / 2)) return null;
      const step = String(m.siblings || problem.toolIds.slice(1).join(", "));
      return {
        kind: "step_first",
        text: `When ${step} had already run in the session, ${tool} failed ${pct(num(m.stepFirstRate))} of ${count(withCalls)} calls, against ${pct(num(m.withoutStepRate))} of ${count(num(m.withoutStepCalls))} otherwise.`,
      };
    }
    case "error_group": {
      // A limit the error names, kept by the calls that worked.
      const limit = problem.hint?.limit;
      if (
        limit &&
        has(m.workedArgsBytes) &&
        has(m.failedArgsBytes) &&
        m.workedArgsBytes < m.failedArgsBytes
      ) {
        return {
          kind: "limit_kept",
          text: `${tool}'s calls that worked sent ${size(m.workedArgsBytes)} of arguments at the median; the ones that failed, ${size(m.failedArgsBytes)}.`,
        };
      }
      // Arguments turned down at once, and the next call worked: the corrected arguments are the fix.
      if (
        num(m.rejectedAtOnceShare) >= MOSTLY &&
        num(m.recovered) >= MOSTLY * problem.calls &&
        problem.calls >= PROOF_MIN_CALLS
      ) {
        return {
          kind: "corrected_call",
          text: `${pct(num(m.rejectedAtOnceShare))} of these failures were turned down at once, and the agent's next call worked ${count(num(m.recovered))} of ${count(problem.calls)} times: the corrected arguments work.`,
        };
      }
      return null;
    }
    case "answer_truncated":
    case "context_growth":
    case "hidden_error":
    case "fixed_call":
    case "chained_calls":
    case "costlier_model":
      return causeProof(problem);
    case "repeated_call":
      // Read with coverage, only the repeats sent after the first call returned prove it.
      if (typeof m.sameArgsAfterAnswer === "number" && m.sameArgsAfterAnswer === 0) return null;
      return num(m.duplicates) > 0 ? { kind: "first_answer", text: firstAnswerText(m) } : null;
    default:
      return null;
  }
}
