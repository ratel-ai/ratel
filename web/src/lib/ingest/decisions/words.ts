import type { Decision } from "./decision";

/**
 * A decision in plain words, the same in the console and over MCP. What the trace does not say is
 * said to be missing, so a decision that timed out never reads as one that kept everything.
 */

/** "Decided book_relevance: removed 3 of 8", "Skipped book_relevance". */
export function decisionTitle(decision: Decision): string {
  const { name, outcome } = decision;
  if (outcome === "skipped") return `Skipped ${name}`;
  if (outcome === "timeout") return `Timed out deciding ${name}`;
  if (outcome === "error") return `Failed to decide ${name}`;
  const did = whatItDid(decision);
  return did ? `Decided ${name}: ${did}` : `Decided ${name}`;
}

/** What happened to the items, as one or two sentences. */
export function decisionResult(decision: Decision): string {
  const { outcome } = decision;
  if (outcome === "applied") return countsSentence(decision) ?? "The trace has no counts for it.";
  if (outcome === null)
    return `${countsSentence(decision) ?? ""} The trace does not say how it ended.`.trim();
  const removed = removedNothing(decision)
    ? "Nothing was removed."
    : decision.removed !== null
      ? countsSentence(decision)
      : "The trace does not say if anything was removed.";
  return `${ENDED[outcome]} ${removed}`;
}

/** "8 in · 3 removed · 5 kept (1 unsure)": only the counts that the trace has, or null. */
export function decisionCounts({ input, kept, removed, unsure }: Decision): string | null {
  const parts = [
    input === null ? null : `${n(input)} in`,
    removed === null ? null : `${n(removed)} removed`,
    kept === null ? null : `${n(kept)} kept${unsure ? ` (${n(unsure)} unsure)` : ""}`,
    kept === null && unsure ? `${n(unsure)} unsure` : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The numbers say that each item stayed. */
export function removedNothing({ input, kept, removed }: Decision): boolean {
  return removed === 0 || (removed === null && input !== null && kept === input);
}

const ENDED = {
  skipped: "It did not run.",
  timeout: "It ran out of time.",
  error: "It failed.",
} as const;

function whatItDid(decision: Decision): string | null {
  const { input, kept, removed } = decision;
  const of = input === null ? "" : ` of ${n(input)}`;
  if (removedNothing(decision)) return "removed nothing";
  if (removed !== null) return `removed ${n(removed)}${of}`;
  return kept === null ? null : `kept ${n(kept)}${of}`;
}

function countsSentence({ input, kept, removed, unsure }: Decision): string | null {
  const parts = [
    removed === null ? null : `${n(removed)} ${was(removed)} removed`,
    kept === null ? null : removed === null ? `${n(kept)} ${was(kept)} kept` : `${n(kept)} kept`,
  ].filter((part) => part !== null);
  if (parts.length === 0) return input === null ? null : `${n(input)} came in.`;
  const counts = `${input === null ? "" : `Of the ${n(input)} that came in, `}${parts.join(" and ")}.`;
  if (!unsure) return counts;
  return `${counts} ${n(unsure)}${kept === null ? "" : " of the kept ones"} ${was(unsure)} unsure.`;
}

function was(count: number): string {
  return count === 1 ? "was" : "were";
}

function n(value: number): string {
  return value.toLocaleString("en-US");
}
