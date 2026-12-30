import { formatPercent } from "@/lib/synthesis/traces/v2/format";
import { COST_WARNING } from "./plan";
import type { VariantScore } from "./types";

/** What one answer of the candidate costs beside one of the baseline (ADR-0039, decision 9). Pure. */

type Measured = Pick<VariantScore, "costUsd" | "inputTokens" | "outputTokens">;

/**
 * 0.1 is 10% more. The dollars decide when both arms have them, because an output token costs more than
 * an input token. Without a price, the tokens do. Null: not known.
 */
export function costChangeOf(before: Measured, after: Measured): number | null {
  return changeOf(before.costUsd, after.costUsd) ?? changeOf(tokensOf(before), tokensOf(after));
}

/** The warning of a run whose candidate costs much more. Null: there is none. */
export function costWarning(change: number | null): string | null {
  if (change === null || change <= COST_WARNING) return null;
  return `Each answer of the candidate costs about ${formatPercent(change)} more than an answer of the live version, on the same test cases.`;
}

function changeOf(before: number | null, after: number | null): number | null {
  return before && after !== null ? after / before - 1 : null;
}

function tokensOf({ inputTokens, outputTokens }: Measured): number | null {
  return inputTokens == null || outputTokens == null ? null : inputTokens + outputTokens;
}
