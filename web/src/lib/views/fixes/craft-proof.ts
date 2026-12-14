import { CRAFT_FIX_KIND, type FixKind, type ResolvableIssue, resolvesIssue } from "./kinds";
import type { DraftFixInput } from "./seams";

/**
 * Which drafted changes (Tool Craft) Fixes lists when it shows only changes
 * that can be stated without the customer's code (`sessionIssues`): a
 * rewrite of a tool's searchable description, when replaying the project's
 * stored searches finds the tool better, breaks no search for another tool,
 * and an open issue says the tool is not found. The draft then is that issue's
 * fix, never a fix of its own. A replay stored before broken searches were
 * counted is read as before.
 *
 * And a merge, a fold or a combined chain of two tools, when a session issue
 * shows the two calls chained with its proof (`readings/trace-problems/
 * fixed-steps.ts`): the second call follows the first through one model call,
 * nearly every time. The draft then is that issue's fix.
 *
 * The rest is not offered. Any other merged, composed, split, wrapped or new
 * tool, a richer response or pre-loaded context is written in code Ratel does
 * not see. A tighter schema needs the tool's validator (only the customer's
 * validator knows the real constraints). Nothing in the
 * traces shows two calls running at once, or a tool being safe to retire, and
 * a prerequisite pair is a correlation. They are still drafted and still read
 * over MCP. Pure.
 *
 * Owned (ADR-0004): upstream reads the crafter's card and its backtest; here a
 * draft arrives already told as a `DraftFixInput`, whose `detail.replay` is that
 * backtest's verdict.
 */
/** The drafted fixes that make two chained calls one: what a "Two calls with a fixed step between" issue asks for. */
export const CHAIN_DRAFT_FIXES: ReadonlySet<FixKind> = new Set(["merge", "fold", "combine"]);

export function craftOffered(
  draft: Pick<DraftFixInput, "kind" | "toolIds" | "detail" | "searches">,
  issues: readonly ResolvableIssue[],
  /** The pairs of tools a session issue shows chained, with its proof. */
  chainedPairs: readonly (readonly string[])[] = [],
): boolean {
  if (CHAIN_DRAFT_FIXES.has(CRAFT_FIX_KIND[draft.kind]))
    return (
      draft.toolIds.length === 2 &&
      chainedPairs.some(
        (pair) => pair.length === 2 && pair.every((toolId) => draft.toolIds.includes(toolId)),
      )
    );
  if (draft.kind !== "rewrite_tool" || draft.detail.replay?.verdict !== "better") return false;
  // Found better for its own tool, by pulling searches away from another: not offered.
  if ((draft.searches?.brokenOther ?? 0) > 0) return false;
  return issues.some((issue) =>
    resolvesIssue({ kind: "rewrite", toolIds: draft.toolIds, taskIds: [] }, issue),
  );
}

/** What the replay did to the stored searches, as a fact on the fix: shown with proven fixes only. */
export function searchesFact(searches: NonNullable<DraftFixInput["searches"]>): {
  label: string;
  value: string;
} {
  return {
    label: "Stored searches",
    value: `${searches.fixed.toLocaleString("en-US")} fixed, ${searches.broken.toLocaleString("en-US")} broken, of ${searches.of.toLocaleString("en-US")} replayed`,
  };
}
