/**
 * How the customer's own code said a run ended (`ratel.run.outcome`, `agent.turn.outcome` on the
 * run's root span). Pure and import-free, so the console's browser bundles and the failed-run
 * rule (`run-outcome.ts`, `run-status-sql.ts`) read the same words as ingest.
 */

export type ReportedOutcome = "completed" | "failed" | "stopped";

/** Attributes a customer sets on the run's root span to say how it ended, first wins. */
export const REPORTED_OUTCOME_KEYS = ["ratel.run.outcome", "agent.turn.outcome"] as const;

/** The words each of those attributes may hold, lowercased, and what they mean. */
export const REPORTED_OUTCOME_WORDS: ReadonlyMap<string, ReportedOutcome> = new Map([
  ["completed", "completed"],
  ["complete", "completed"],
  ["success", "completed"],
  ["succeeded", "completed"],
  ["ok", "completed"],
  ["failed", "failed"],
  ["failure", "failed"],
  ["error", "failed"],
  ["errored", "failed"],
  ["stopped", "stopped"],
  ["cancelled", "stopped"],
  ["canceled", "stopped"],
  ["aborted", "stopped"],
  ["interrupted", "stopped"],
]);

/** The run's reported outcome, or null when none (or an unknown word) was sent. */
export function reportedOutcomeOf(span: {
  attributes: Readonly<Record<string, unknown>>;
}): ReportedOutcome | null {
  for (const key of REPORTED_OUTCOME_KEYS) {
    const raw = span.attributes[key];
    const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    const outcome = value ? REPORTED_OUTCOME_WORDS.get(value) : undefined;
    if (outcome) return outcome;
  }
  return null;
}
