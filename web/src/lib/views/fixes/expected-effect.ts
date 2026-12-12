import { type IssueTarget, issueEvidence } from "@/lib/readings/trace-problems/evidence";
import type { Problem } from "@/lib/readings/trace-problems/types";
import type { StoredWaste } from "./session-effect";
import { targetValue } from "./target-format";

/**
 * What a fix is expected to change, once it brings its issue's number to its
 * target (`evidence.ts`): the number itself, from now to the goal, and what
 * that saves of what the issue wastes today, in the same share. A fix whose
 * target is none of the issue (an error that should not happen at all) saves
 * all of it; one that brings a harness to the others' rate saves the failures
 * over that rate. An issue that wastes nothing of its own (its failed calls
 * are counted under their error) is given what its window detector measured
 * as excess: the failed calls over the control's rate, or the time waited
 * over the level before a change. Pure.
 */

export interface ExpectedEffect {
  /** The number the fix should move; null when the issue has no target (a stored row from before it was read). */
  target: IssueTarget | null;
  /** The part of today's waste the fix removes, in [0, 1]. */
  share: number;
  /** What it saves over the window; null when it saves nothing countable. */
  waste: StoredWaste | null;
  /**
   * Calls the fix would add if it were applied to every call and not only
   * where it is needed: a step run before the calls that work without it. Set
   * for a step-first fix; the saving above holds when the step is run only
   * before the calls that fail.
   */
  adds?: { calls: number; note: string };
}

/** The calls a step-first fix adds when the step is run before every call: those that worked without it. */
function stepAdds(problem: Problem): ExpectedEffect["adds"] {
  if (problem.kind !== "recovery_path") return undefined;
  const m = problem.metrics;
  const calls = Math.round(num(m.withoutStepCalls) * (1 - num(m.withoutStepRate)));
  if (!(calls > 0) || !(num(m.stepFirstCalls) > 0)) return undefined;
  const step =
    typeof m.siblings === "string" && m.siblings.length > 0
      ? m.siblings.split(", ")[0]!
      : (problem.toolIds[1] ?? "the step");
  return {
    calls,
    note: `Run before every call of ${problem.toolIds[0] ?? "the tool"} and not only the ones that need it, ${step} would add up to ${Math.round(calls).toLocaleString("en-US")} calls.`,
  };
}

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export { targetValue };

/** "Share of plan_gate's calls failing in codex: from 29% to 0%". */
export function targetText(target: IssueTarget): string {
  return `${target.measure}: from ${targetValue(target.now, target.unit)} to ${targetValue(target.goal, target.unit)}`;
}

/** The waste a window issue measured as excess, for the kinds whose waste sits under another issue. */
function excessWaste(problem: Problem, tokensMeasured: boolean): StoredWaste | null {
  const m = problem.metrics;
  const empty = {
    share: 0,
    calls: 0,
    failedCalls: 0,
    ms: 0,
    bytes: 0,
    tokens: 0,
    tokensMeasured,
    usd: null,
  };
  if (
    problem.kind === "segment_outlier" ||
    (problem.kind === "change_point" && m.measure === "failures")
  ) {
    const failed = Math.max(0, Math.round(num(m.excessFailures)));
    return failed > 0 ? { ...empty, calls: failed, failedCalls: failed } : null;
  }
  if (problem.kind === "change_point" && m.measure === "latency") {
    const ms = Math.max(0, num(m.excessMs));
    return ms > 0 ? { ...empty, ms } : null;
  }
  return null;
}

/** What the fix of `problem` is expected to change and save; `waste` is what the issue wastes today. */
export function expectedEffect(
  problem: Problem,
  waste: StoredWaste | null | undefined,
  tokensMeasured = waste?.tokensMeasured ?? false,
): ExpectedEffect {
  const effect = savedBy(problem, waste, tokensMeasured);
  const adds = stepAdds(problem);
  return adds ? { ...effect, adds } : effect;
}

function savedBy(
  problem: Problem,
  waste: StoredWaste | null | undefined,
  tokensMeasured: boolean,
): ExpectedEffect {
  const target = issueEvidence(problem)?.target ?? null;
  const excess = excessWaste(problem, tokensMeasured);
  // The excess is already what the target removes: brought to the control's level, all of it goes.
  if (excess) return { target, share: 1, waste: excess };
  if (!waste) return { target, share: 0, waste: null };
  // To four places: the share of a rate is said, not computed on.
  const share =
    target && target.now > 0
      ? Math.round(Math.min(1, Math.max(0, (target.now - target.goal) / target.now)) * 10_000) /
        10_000
      : 1;
  if (share >= 1) return { target, share: 1, waste };
  const part = (value: number) => value * share;
  return {
    target,
    share,
    waste: {
      ...waste,
      share: part(waste.share),
      calls: Math.round(part(waste.calls)),
      failedCalls: Math.round(part(waste.failedCalls)),
      ms: part(waste.ms),
      bytes: part(waste.bytes),
      tokens: Math.round(part(waste.tokens)),
      usd: waste.usd === null ? null : part(waste.usd),
    },
  };
}

/** The note under a fix's expected effect: the target it assumes, or that it assumes the issue ends. */
export function expectedEffectNote(
  effect: Pick<ExpectedEffect, "target">,
  fallback: string,
): string {
  return effect.target
    ? `if ${targetText(effect.target).replace(/^./, (letter) => letter.toLowerCase())}`
    : fallback;
}
