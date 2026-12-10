import type { IssueFinding } from "./store";

/**
 * What of an issue judge's finding the list and the Panel may show (RC-2068). Pure, and safe in a
 * client bundle. Only a finding whose cause passed its check on the traces is shown: a Hypothesis,
 * an unclear verdict or a cause with no counts shows nothing written by a model.
 */

/** What the check of a cause found: answered and yes, with the issue and without it. */
export interface CheckCounts {
  withAnswered: number;
  withYes: number;
  withoutAnswered: number;
  withoutYes: number;
}

/** "true in 17 of 20 sessions with the issue, 2 of 20 without". */
export function checkSentence(counts: CheckCounts): string {
  return `true in ${counts.withYes} of ${counts.withAnswered} sessions with the issue, ${counts.withoutYes} of ${counts.withoutAnswered} without`;
}

/** The mark on every word a model wrote that the page shows. */
export const FINDING_MARK = "Written by Ratel's agent, checked on your traces";

/** A finding the page may show: a real issue whose cause passed its check. */
export interface ShownFinding {
  problem: string;
  cause: string;
  counts: CheckCounts;
  fix: { what: string; steps: string[] } | null;
}

const COUNT_KEYS = ["withAnswered", "withYes", "withoutAnswered", "withoutYes"] as const;

/** The stored counts, when all four are whole numbers. */
export function checkCountsOf(
  stored: Readonly<Record<string, number>> | null | undefined,
): CheckCounts | null {
  if (!stored) return null;
  const value = (key: (typeof COUNT_KEYS)[number]): number | null => {
    const one = stored[key];
    return typeof one === "number" && Number.isInteger(one) && one >= 0 ? one : null;
  };
  const [withAnswered, withYes, withoutAnswered, withoutYes] = COUNT_KEYS.map(value);
  if (withAnswered == null || withYes == null || withoutAnswered == null || withoutYes == null)
    return null;
  return { withAnswered, withYes, withoutAnswered, withoutYes };
}

/** The part of a finding the page may show; null for any finding that did not pass its check. */
export function shownFinding(
  finding: Pick<IssueFinding, "showCause" | "problem" | "cause" | "checkCounts" | "fix">,
): ShownFinding | null {
  if (!finding.showCause || !finding.cause) return null;
  const counts = checkCountsOf(finding.checkCounts);
  if (!counts) return null;
  return { problem: finding.problem, cause: finding.cause, counts, fix: finding.fix };
}

/** A row the rules list "To look at": a pattern held back for want of a cause, or a Hypothesis. */
export function isLookAtRow(row: {
  tier?: string;
  metrics?: Readonly<Record<string, unknown>>;
}): boolean {
  return row.tier === "hypothesis" || row.metrics?.lookAt === true;
}

/** The first `max` words of a text, with "…" when it was cut. */
export function clipWords(text: string, max: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return `${words
    .slice(0, Math.max(1, max))
    .join(" ")
    .replace(/[.,;:]$/, "")}…`;
}

/** The words of a text, as the Panel's word limit counts them. */
export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
