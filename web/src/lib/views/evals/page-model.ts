import type { Trial } from "./domain/experiment";

/** What the pages of evals show. Plain data. */

/** The longest text of a cell of a table. The page of the item shows the full value. */
export const PREVIEW_CHARS = 160;

/** A trial as the trial panel shows it. */
export type TrialView = Omit<Trial, "experimentId">;

/** In place of the reason of a scorer that quotes captured text. */
const HIDDEN_REASON = "The reason is not shown: the project does not let Ratel read captured text.";

/**
 * A trial of a row from a trace, for a project that does not let Ratel read captured text. The
 * reason of a scorer quotes the output and the expected answer, and the reason of a failed trial is
 * the error text of the agent. The reasons of a missing result quote neither.
 */
export function withoutCapturedText(trial: Trial): Trial {
  return {
    ...trial,
    reason: trial.result === "invalid" ? trial.reason : null,
    scorers: trial.scorers.map((scorer) =>
      scorer.status === "not_scored" ? scorer : { ...scorer, reason: HIDDEN_REASON },
    ),
  };
}

/** A value as one line of text, cut to `PREVIEW_CHARS`. */
export function preview(value: unknown): string {
  const text = (typeof value === "string" ? value : JSON.stringify(value ?? null)).replace(
    /\s+/g,
    " ",
  );
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text;
}
