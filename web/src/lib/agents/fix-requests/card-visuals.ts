import type { EvalBadge } from "@/lib/views/eval-gate/types";
import { type FixCardVisual, fixCardVisual, LIVE_DAYS } from "@/lib/views/fix-requests/card-visual";
import { handoffOf } from "@/lib/views/fixes/copy";
import type { Fix } from "@/lib/views/fixes/types";
import type { FailedRun } from "@/lib/views/prompt-edits/domain/active";
import { failurePattern } from "@/lib/views/prompt-edits/domain/group";
import { readyDecisionOf } from "./stage";
import type { FixStageView } from "./view";

/**
 * The faces of the cards that ask about a fix (RTL-2306): for each card with a `fix` visual, its
 * fix's stage, live metric and eval results (`views/fix-requests/card-visual.ts`). One read of the
 * fixes, their stages, their simulations and the window's failed runs for the whole list, and only
 * when a card links a fix. A failed read costs the faces, never the cards: each card then shows its
 * text as before.
 */

/** The failed runs a live trend reads at most. */
export const MAX_FAILED_RUNS = 2_000;

export type CardVisualDeps = {
  enabled(projectId: string): Promise<boolean>;
  /** The project's open fixes. */
  fixes(projectId: string): Promise<readonly Fix[]>;
  stages(projectId: string, fixes: readonly Fix[]): Promise<Record<string, FixStageView>>;
  badges(projectId: string): Promise<Record<string, EvalBadge>>;
  failedRuns(projectId: string, since: Date, limit: number): Promise<FailedRun[]>;
  now(): Date;
  onError(err: unknown): void;
};

type CardLike = { visual: readonly { type: string; fixId?: string }[] | null };

/** Each linked fix's card face, by the fix id the card names. */
export async function fixCardVisuals(
  projectId: string,
  cards: readonly CardLike[],
  deps: CardVisualDeps,
): Promise<Map<string, FixCardVisual>> {
  const wanted = new Set(cards.flatMap(fixIdsOf));
  if (wanted.size === 0) return new Map();
  try {
    if (!(await deps.enabled(projectId))) return new Map();
    const open = await deps.fixes(projectId);
    const linked = new Map<string, Fix>();
    for (const id of wanted) {
      const fix = open.find((one) => one.id === id || one.aliases.includes(id));
      if (fix) linked.set(id, fix);
    }
    if (linked.size === 0) return new Map();
    const fixes = [...new Set(linked.values())];
    const now = deps.now();
    const hasPrompt = fixes.some((fix) => fix.detail.source === "prompt");
    const [stages, badges, runs] = await Promise.all([
      deps.stages(projectId, fixes),
      deps.badges(projectId),
      // A failed read of the runs costs the trends only: a zero would say that nothing failed.
      hasPrompt
        ? deps
            .failedRuns(
              projectId,
              new Date(now.getTime() - LIVE_DAYS * 86_400_000),
              MAX_FAILED_RUNS,
            )
            .catch((err: unknown) => {
              deps.onError(err);
              return null;
            })
        : Promise.resolve(null),
    ]);
    const out = new Map<string, FixCardVisual>();
    for (const [id, fix] of linked) {
      out.set(
        id,
        fixCardVisual({
          fix,
          stage: stages[fix.id] ?? null,
          badge: badges[fix.id] ?? null,
          failures: runs ? failuresOf(fix, runs) : null,
          // A fix that Ratel does not apply goes to the person's coding agent: the card copies it.
          handoff: readyDecisionOf(fix.source) === "handoff" ? handoffOf(fix, projectId) : null,
          now,
        }),
      );
    }
    return out;
  } catch (err) {
    deps.onError(err);
    return new Map();
  }
}

/** The fix ids a card links (its `fix` visuals). */
export function fixIdsOf(card: CardLike): string[] {
  return (card.visual ?? []).flatMap((visual) =>
    visual.type === "fix" && visual.fixId ? [visual.fixId] : [],
  );
}

/**
 * A prompt edit's live failures: the window's failed runs with its failure pattern, on its prompt
 * when the run named its prompts (one `ratel.prompt.read` span per read: the run counts when one of
 * them is the fix's prompt). Null for every other fix: it has no live series.
 */
export function failuresOf(fix: Fix, runs: readonly FailedRun[]): Date[] | null {
  const detail = fix.detail;
  if (detail.source !== "prompt") return null;
  return runs
    .filter(
      (run) =>
        failurePattern(run.error) === detail.pattern &&
        (run.prompts.length === 0 ||
          run.prompts.some((prompt) => prompt.name === detail.promptName)),
    )
    .map((run) => run.at);
}
