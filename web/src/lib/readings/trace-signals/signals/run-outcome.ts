/**
 * How a run ended: the one failed-run rule (RP-1797) and the root-span test it reads (RTL-410).
 * Pure and import-free at runtime, so browser bundles (the trace Run timeline, the MCP Apps
 * views) can use it without pulling in the server modules that `otel-facts.ts` reads.
 *
 * Every surface that counts failed runs decides with {@link runStatusOf} (FCI-40): the Overview,
 * list_traces, get_run_stats, the Runs page and its Failed filter, and Agent health. The SQL reads
 * (`synthesis/traces/run-status-sql.ts`) encode the same rule over `otel_spans`;
 * `run-status.integration.test.ts` pins the surfaces together.
 */

import type { ReportedOutcome } from "@/lib/ingest/otlp/reported-outcome";

/** What the rule reads about one run. */
export interface RunFacts {
  /** The run's top-level span arrived. Spans arrive as they end, so without it the run may still go. */
  hasRoot: boolean;
  /** The root span says the run failed ({@link rootFailed}). */
  rootFailed: boolean;
  /** How the customer's code said the run ended (`ratel.run.outcome`, `agent.turn.outcome`). */
  reported: ReportedOutcome | null;
  /**
   * The run's last step ended with an error status: the latest of its model calls and tool calls
   * (FCI-73). A step it recovered from, one that a later step followed, does not count.
   */
  lastStepFailed: boolean;
  /** The run's last model call was cut off (`modelCallCutOff`): the agent gave no answer. */
  lastModelCallCutOff: boolean;
}

/**
 * "stopped": the customer said so, neither completed nor failed. "aborted": the last model call
 * was cut off, so no answer. "incomplete": no top-level span yet.
 */
export type RunEnd = "completed" | "failed" | "stopped" | "aborted" | "incomplete";

/** The `ratel.run.outcome` values that mean the run failed. */
export const FAILED_RUN_OUTCOMES: ReadonlySet<string> = new Set([
  "error",
  "failed",
  "failure",
  "fail",
]);

/**
 * How a run ended. A run fails when its root span failed, the customer reported it failed, or
 * its last step (the latest model call or tool call) failed: an error is never outweighed. A
 * failed step the agent recovered from (one a later step followed) does not fail the run; `runsWithFailedSpan` counts
 * those apart. Then the customer's word wins (stopped, completed); a run with no top-level span
 * is incomplete; a run whose last model call was cut off is aborted.
 */
export function runStatusOf(facts: RunFacts): RunEnd {
  if (runFailed(facts)) return "failed";
  if (facts.reported === "stopped") return "stopped";
  if (!facts.hasRoot) return "incomplete";
  if (facts.reported === "completed") return "completed";
  return facts.lastModelCallCutOff ? "aborted" : "completed";
}

/** Whether the run failed under {@link runStatusOf}. */
export function runFailed(facts: RunFacts): boolean {
  return facts.rootFailed || facts.reported === "failed" || facts.lastStepFailed;
}

/** Whether a root span says its run failed: an error status, or a failed outcome. */
export function rootFailed(statusCode: number, outcome: string | null | undefined): boolean {
  return statusCode === 2 || FAILED_RUN_OUTCOMES.has((outcome ?? "").trim().toLowerCase());
}
