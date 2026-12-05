import type { Problem, ProblemMetric } from "./types";

/**
 * Whether a fix can be shown: only a fix whose result the traces can prove.
 * Two things must hold, both read from the project's own traces:
 *
 * - before: the fixed state already exists there and works. The same tool in
 *   another harness doing the same share of the work, the same tool before the
 *   day it changed, its calls in sessions where the agent did the step first,
 *   its calls that kept to the limit its error names, or the next call after
 *   the error, with the arguments corrected;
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
] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

export interface FixProof {
  kind: ProofKind;
  /** Where the fixed state already works, with its numbers. */
  text: string;
}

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

/** The proof of a fix's result in the traces, or null: then it is not shown as a fix. */
export function fixProof(
  problem: Pick<Problem, "kind" | "toolIds" | "calls" | "metrics" | "hint" | "error">,
): FixProof | null {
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
    case "repeated_call":
      return num(m.duplicates) > 0
        ? {
            kind: "first_answer",
            text: `The first call with the same arguments had already returned, in the same run.`,
          }
        : null;
    default:
      return null;
  }
}
