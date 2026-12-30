import type { ProblemThresholds } from "./thresholds";
import type { Problem, ProblemKind, ProblemMetric } from "./types";

/**
 * Whether an issue is worth a row. An issue with evidence can still be small:
 * six failed calls in a tool called two thousand times. Each kind has its own
 * floor, measured inside the issue's own scope (the sessions that called the
 * tool; for a harness issue, that harness's), so a rare tool with a real
 * problem counts and a busy tool's noise does not. What falls below is not
 * lost: the analysis counts it as a smaller issue. Pure.
 */

/** Repeats of calls that had already answered, taking this long in all, are worth a row however few they are. */
export const COSTLY_REPEATS_MS = 10 * 60_000;

const num = (value: ProblemMetric | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** The part of the scope's sessions the issue was seen in; 1 when the scope is not known. */
export function issueReach(problem: Pick<Problem, "sessions" | "metrics">): number {
  const scope = num(problem.metrics.scopeSessions);
  return scope > 0 ? Math.min(1, problem.sessions / scope) : 1;
}

export function isImportant(
  problem: Pick<Problem, "kind" | "sessions" | "calls" | "occurrences" | "metrics">,
  t: ProblemThresholds,
): boolean {
  const m = problem.metrics;
  switch (problem.kind) {
    case "error_group":
    case "retry_while_failing":
    case "ended_on_failure":
      return issueReach(problem) >= t.importantReach && problem.calls >= t.importantMinCalls;
    case "recovery_path":
      return (
        problem.occurrences >= t.importantMinCalls &&
        num(m.afterFailureShare) >= t.importantDetourShare
      );
    case "segment_outlier":
      return (
        num(m.segmentFailures) >= t.importantMinCalls &&
        num(m.rate) - num(m.otherRate) >= t.importantGap &&
        num(m.rate) >= t.importantSegmentRatio * num(m.otherRate)
      );
    case "change_point":
      // A slowdown is already held to its own floor and to the days around it; a rise in failures to a clear gap.
      return m.measure === "latency" || num(m.after) - num(m.before) >= t.importantGap;
    case "large_arguments":
      return num(m.resent) >= t.importantMinCalls;
    case "repeated_call":
      // With coverage, also a costly call sent again after it answered: the time is the cost, not the count.
      return (
        num(m.duplicates) >= t.importantMinCalls ||
        (num(m.sameArgsAfterAnswer) > 0 && num(m.repeatedMs) >= COSTLY_REPEATS_MS)
      );
    case "guessed_tool":
      return num(m.failed) >= t.importantMinCalls;
    case "error_burst":
      return num(m.maxSessions) >= t.importantBurstSessions;
    case "run_no_answer":
    case "context_growth":
    case "hidden_error":
    case "fixed_call":
    case "chained_calls":
    case "costlier_model":
    case "time_limit_cut":
    case "tool_pending":
    case "empty_answer":
      return problem.occurrences >= t.importantMinCalls;
    case "never_works":
      // Every call failed: already held to its own floors (`never-works.ts`).
      return true;
    case "answer_truncated":
      return num(m.truncatedCalls) >= t.importantMinCalls;
    // Never shown with evidence required; listed as before without it.
    case "slow_call":
    case "call_circle":
    case "search_run":
      return true;
  }
}

/** Issues with evidence that are too small for a row, counted by kind. */
export interface MinorCount {
  kind: ProblemKind;
  issues: number;
  sessions: number;
}
