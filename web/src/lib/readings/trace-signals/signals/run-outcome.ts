/**
 * Whether a run's root span says the run failed (RTL-410). Pure and import-free, so browser
 * bundles (the trace Run timeline, the MCP Apps views) can use it without pulling in the
 * server modules that `otel-facts.ts` reads.
 */

/** The `ratel.run.outcome` values that mean the run failed. */
export const FAILED_RUN_OUTCOMES: ReadonlySet<string> = new Set([
  "error",
  "failed",
  "failure",
  "fail",
]);

/** Whether a root span says its run failed: an error status, or a failed outcome. */
export function rootFailed(statusCode: number, outcome: string | null | undefined): boolean {
  return statusCode === 2 || FAILED_RUN_OUTCOMES.has((outcome ?? "").trim().toLowerCase());
}
